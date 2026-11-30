/**
 * The session's composer: a real text field for talking to an agent or a shell, where
 * autocorrect and dictation work and nothing reaches the pane until Send (DESIGN.md 2.6 and 3.4).
 *
 * NOT MOUNTED YET. Task B2 mounts it in the session dock; until then `lab/` renders it at phone
 * size against a real daemon. It is host-agnostic: everything it says to a pane goes through the
 * `runtime` it is given (the origin's or a paired host's), and everything it reads about the pane
 * (status, agent kind) comes from that runtime's store.
 *
 * The rules live in plain modules beside it, each with its own tests:
 *
 *   - `composer-send.ts`: the placeholder, which buttons show, and the send sequence (paste, then
 *     Enter as its own key; Steer is Esc, a wait of up to 1.5 s, then the send);
 *   - `composer-memory.ts`: the draft per pane across reloads and app kills, a send in flight
 *     written down before it leaves the field, and the last twenty messages sent;
 *   - `composer-history.ts`: ↑ and ↓ through those messages, never over text the person typed.
 *
 * Never lose text: a send the host refused, or one that got no answer, puts the text back in the
 * field (in front of anything typed meanwhile) with the reason under it.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactElement } from 'react';
import { useStore } from 'zustand';

import { tokens } from '../../chrome/tokens';
import { isOkReply, replyError } from '../../connection';
import { selectPane, type KelpiRuntime } from '../../state';
import { phoneStyle } from '../style';
import { canRecall, recallStep, type RecallCursor } from './composer-history';
import { composerKey, restoreInto, sharedComposerMemory, type ComposerMemory } from './composer-memory';
import {
    agentName,
    composerAgent,
    composerLayout,
    deliver,
    outgoingText,
    placeholderFor,
    stopKeyFor,
    type ComposerAgent,
    type ComposerPaneStatus,
    type DeliveryPhase,
    type DeliveryPorts,
    type SendMode
} from './composer-send';
import { SessionGlyph } from './glyphs';
import { mix, STOP_RED } from './palette';

/** Shift-Tab as a terminal sends it (CSI Z, "back tab"). */
export const SHIFT_TAB_BYTES = '\u001b[Z';

/** Six lines of 16 px text at a 1.4 line height, plus the field's padding (DESIGN.md 3.4). */
const FIELD_LINE_PX = 22.4;
const FIELD_MAX_LINES = 6;
const FIELD_PAD_Y = 10;

/** How long a notice after a successful send stays up. */
const NOTICE_MS = 4000;

export interface PhoneComposerSent {
    readonly text: string;
    readonly mode: SendMode;
}

export interface PhoneComposerProps {
    /** The runtime of the host the pane lives on: the origin's, or a paired host's. */
    readonly runtime: KelpiRuntime;
    /**
     * The host's key (`origin`, `configured:<name>`, `phone:<id>`, as `phone/model.ts` has them):
     * drafts and history are kept per host and pane, so two hosts' panes never share one.
     */
    readonly hostKey: string;
    readonly paneID: string;
    /** The agent in the pane. Read from the runtime's store when left out (the normal case). */
    readonly agentKind?: string | null | undefined;
    /** The pane's status. Read from the runtime's store when left out (the normal case). */
    readonly status?: ComposerPaneStatus | undefined;
    /** Focus the field on mount: "Reply to Claude" on an Inbox card opens the session this way. */
    readonly autoFocus?: boolean | undefined;
    /** Told once the host has taken a message (its paste and its Enter). */
    readonly onSent?: ((sent: PhoneComposerSent) => void) | undefined;
    /** Told when the field gains or loses focus, so the shell can step its toolbar aside. */
    readonly onFocusChange?: ((focused: boolean) => void) | undefined;
    /**
     * Writes raw bytes to the pane's terminal, for ⇧⇥ (no `pane-send-key` name exists for it).
     * Returns false when it cannot. Defaults to this client's PTY stream for the pane, which only
     * works while something on the page (the Terminal view) has the pane attached.
     */
    readonly writeRaw?: ((bytes: string) => boolean) | undefined;
    /** Seam: the memory (defaults to the page's one, over `localStorage`). */
    readonly memory?: ComposerMemory | undefined;
    /** Seam: how the send waits (the Enter gap and Steer's timeout). */
    readonly sleep?: ((ms: number) => Promise<void>) | undefined;
}

type Busy = { readonly mode: SendMode; readonly phase: DeliveryPhase } | { readonly mode: 'stop'; readonly phase: 'stopping' } | null;

interface Notice {
    readonly tone: 'info' | 'error';
    readonly text: string;
    /** A failed Enter: the text is in the pane, and this presses Enter for it. */
    readonly pressEnter?: boolean;
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function phaseText(busy: Busy, name: string): string {
    if (busy === null) return '';
    switch (busy.phase) {
        case 'stopping':
        case 'interrupting':
            return `Stopping ${name}…`;
        case 'waiting':
            return `Waiting for ${name} to stop…`;
        case 'pasting':
        case 'submitting':
            return 'Sending…';
    }
}

/**
 * The composer for one pane. Keyed by host and pane, so moving to another pane starts from that
 * pane's own draft rather than carrying this one's text across.
 */
export function PhoneComposer(props: PhoneComposerProps): ReactElement {
    return <ComposerBody key={composerKey(props.hostKey, props.paneID)} {...props} />;
}

function ComposerBody(props: PhoneComposerProps): ReactElement {
    const { runtime, paneID } = props;
    const memory = props.memory ?? sharedComposerMemory();
    const sleep = props.sleep ?? realSleep;
    const key = composerKey(props.hostKey, paneID);

    const pane = useStore(runtime.store, (state) => selectPane(state, paneID));
    const agent: ComposerAgent = composerAgent(props.agentKind !== undefined ? props.agentKind : (pane?.agentKind ?? null));
    const status: ComposerPaneStatus = props.status ?? pane?.status ?? 'idle';
    const name = agentName(agent);

    // The field, seeded from this pane's draft. A send left in flight by a page that died goes
    // back in front of the draft, with a note: it may or may not have reached the pane.
    const [initial] = useState(() => {
        const remembered = memory.get(key);
        if (remembered.sending === null) return { text: remembered.draft, recovered: false, notice: null as Notice | null };
        return {
            text: restoreInto(remembered.draft, remembered.sending),
            recovered: true,
            notice: { tone: 'error', text: 'Kelpi closed while this was sending. Check the pane before sending it again.' } as Notice
        };
    });
    // Written back once mounted (the initializer stays pure): the leftover is now the draft.
    useEffect(() => {
        if (initial.recovered) memory.sendFailed(key, initial.text);
        // Mount only, on purpose: running it again would put the old text back over a newer draft.
    }, []);
    const [value, setValue] = useState(initial.text);
    const [notice, setNotice] = useState<Notice | null>(initial.notice);
    const [busy, setBusy] = useState<Busy>(null);
    const [focused, setFocused] = useState(false);
    const [history, setHistory] = useState(() => memory.get(key).sent);
    const cursor = useRef<RecallCursor>(null);
    const valueRef = useRef(value);
    valueRef.current = value;
    const field = useRef<HTMLTextAreaElement | null>(null);
    const caret = useRef<number | null>(null);
    const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const layout = composerLayout(status, value);
    const sending = busy !== null && busy.mode !== 'stop';

    const showNotice = useCallback((next: Notice | null, fade = false) => {
        if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
        noticeTimer.current = null;
        setNotice(next);
        if (fade && next !== null) noticeTimer.current = setTimeout(() => setNotice((current) => (current === next ? null : current)), NOTICE_MS);
    }, []);
    useEffect(() => () => {
        if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
    }, []);

    // Every change is written down at once: iOS kills a backgrounded app without a `pagehide`.
    const change = useCallback(
        (next: string) => {
            setValue(next);
            memory.setDraft(key, next);
            if (cursor.current !== null && history[cursor.current] !== next) cursor.current = null;
        },
        [history, key, memory]
    );

    // Grow from one line to six, then scroll inside the field.
    useLayoutEffect(() => {
        const element = field.current;
        if (element === null) return;
        element.style.height = 'auto';
        const max = FIELD_LINE_PX * FIELD_MAX_LINES + FIELD_PAD_Y * 2;
        const height = Math.min(element.scrollHeight, max);
        element.style.height = `${String(Math.max(height, FIELD_LINE_PX + FIELD_PAD_Y * 2))}px`;
        element.style.overflowY = element.scrollHeight > max ? 'auto' : 'hidden';
        if (caret.current !== null) {
            element.setSelectionRange(caret.current, caret.current);
            caret.current = null;
        }
    }, [value]);

    useEffect(() => {
        if (props.autoFocus === true) field.current?.focus();
    }, [props.autoFocus]);

    const ports = useCallback(
        (onPhase: (phase: DeliveryPhase) => void): DeliveryPorts => ({
            paste: (text) => runtime.commands.sendText({ target: paneID, text, bare: true }),
            key: (name) => runtime.commands.sendKey({ target: paneID, key: name }),
            delay: sleep,
            waitUntilNotRunning: (ms) =>
                new Promise<boolean>((resolve) => {
                    const left = (): boolean => selectPane(runtime.store.getState(), paneID)?.status !== 'running';
                    if (left()) {
                        resolve(true);
                        return;
                    }
                    let done = false;
                    const finish = (result: boolean): void => {
                        if (done) return;
                        done = true;
                        off();
                        resolve(result);
                    };
                    const off = runtime.store.subscribe(() => {
                        if (left()) finish(true);
                    });
                    void sleep(ms).then(() => finish(false));
                }),
            onPhase
        }),
        [paneID, runtime, sleep]
    );

    const submit = useCallback(
        async (mode: SendMode) => {
            const text = outgoingText(valueRef.current);
            if (text === '' || busy !== null) return;
            // Written down before the field empties: a page that dies from here on comes back
            // with this text in the field.
            memory.beginSend(key, text);
            cursor.current = null;
            setValue('');
            showNotice(null);
            setBusy({ mode, phase: mode === 'steer' ? 'interrupting' : 'pasting' });
            const outcome = await deliver(mode, text, agent, ports((phase) => setBusy({ mode, phase })));
            setBusy(null);
            if (outcome.ok) {
                memory.sendSucceeded(key, text);
                setHistory(memory.get(key).sent);
                if (mode === 'queue') showNotice({ tone: 'info', text: `Queued for ${name}` }, true);
                props.onSent?.({ text, mode });
                return;
            }
            if (outcome.reach === 'typed') {
                // In the pane's input, unsent: not back in the field (it would be typed twice),
                // but in the history, so ↑ still has it.
                memory.sendSucceeded(key, text);
                setHistory(memory.get(key).sent);
                showNotice({ tone: 'error', text: outcome.message, pressEnter: true });
                return;
            }
            const restored = restoreInto(valueRef.current, text);
            setValue(restored);
            memory.sendFailed(key, restored);
            showNotice({ tone: 'error', text: outcome.message });
        },
        [agent, busy, key, memory, name, ports, props, showNotice]
    );

    const stop = useCallback(async () => {
        if (busy !== null) return;
        setBusy({ mode: 'stop', phase: 'stopping' });
        showNotice(null);
        try {
            const reply = await runtime.commands.sendKey({ target: paneID, key: stopKeyFor(agent) });
            if (!isOkReply(reply)) showNotice({ tone: 'error', text: `Couldn't stop ${name}: ${replyError(reply)}.` });
        } catch {
            showNotice({ tone: 'error', text: `No answer from the host while stopping ${name}.` });
        } finally {
            setBusy(null);
        }
    }, [agent, busy, name, paneID, runtime, showNotice]);

    const pressKey = useCallback(
        async (keyName: string, label: string) => {
            try {
                const reply = await runtime.commands.sendKey({ target: paneID, key: keyName });
                if (!isOkReply(reply)) showNotice({ tone: 'error', text: `${label} did not go through: ${replyError(reply)}.` });
                else if (keyName === 'enter') showNotice(null);
            } catch {
                showNotice({ tone: 'error', text: `No answer from the host for ${label}.` });
            }
        },
        [paneID, runtime, showNotice]
    );

    const shiftTab = useCallback(() => {
        const write =
            props.writeRaw ??
            ((bytes: string): boolean => {
                if (runtime.pty.stats(paneID)?.attached !== true) return false;
                runtime.pty.write(paneID, bytes);
                return true;
            });
        if (!write(SHIFT_TAB_BYTES)) showNotice({ tone: 'error', text: 'Open the Terminal view to send ⇧⇥.' }, true);
    }, [paneID, props.writeRaw, runtime, showNotice]);

    const insert = useCallback(
        (text: string) => {
            const element = field.current;
            const current = valueRef.current;
            const start = element?.selectionStart ?? current.length;
            const end = element?.selectionEnd ?? current.length;
            caret.current = start + text.length;
            change(current.slice(0, start) + text + current.slice(end));
        },
        [change]
    );

    const recall = useCallback(
        (direction: 'older' | 'newer'): boolean => {
            if (!canRecall(valueRef.current, history, cursor.current)) return false;
            const step = recallStep(history, cursor.current, direction);
            if (step === null) return false;
            caret.current = step.text.length;
            setValue(step.text);
            memory.setDraft(key, step.text);
            cursor.current = step.cursor;
            return true;
        },
        [history, key, memory]
    );

    const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
        // A hardware keyboard: ⌘↩ or ⌃↩ sends (Return alone is a newline, as on the glass).
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void submit(status === 'running' ? 'queue' : 'send');
            return;
        }
        const element = event.currentTarget;
        const onFirstLine = !element.value.slice(0, element.selectionStart).includes('\n');
        const onLastLine = !element.value.slice(element.selectionEnd).includes('\n');
        if (event.key === 'ArrowUp' && onFirstLine && recall('older')) event.preventDefault();
        else if (event.key === 'ArrowDown' && onLastLine && cursor.current !== null && recall('newer')) event.preventDefault();
    };

    const hasText = outgoingText(value) !== '';
    const recallable = canRecall(value, history, cursor.current);
    const fieldStyle: CSSProperties = {
        fontSize: 16,
        lineHeight: `${String(FIELD_LINE_PX)}px`,
        padding: layout === 'send' ? `${String(FIELD_PAD_Y)}px 14px` : `${String(FIELD_PAD_Y + 1)}px 16px`,
        borderRadius: layout === 'send' ? 20 : 22,
        background: phoneStyle.card,
        color: tokens.textPrimary,
        border: `1px solid ${focused ? phoneStyle.accentFill : mix(tokens.textPrimary, 19, tokens.windowBackground)}`,
        resize: 'none',
        outline: 'none',
        fontFamily: 'inherit'
    };

    return (
        <div
            data-testid="phone-composer"
            data-layout={layout}
            className="flex flex-col"
            style={{ background: phoneStyle.sunken, borderTop: `1px solid ${tokens.divider}` }}
            onFocus={() => {
                setFocused(true);
                props.onFocusChange?.(true);
            }}
            onBlur={(event) => {
                // Focus moving between the field and the composer's own buttons is not a blur.
                if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                setFocused(false);
                props.onFocusChange?.(false);
            }}
        >
            {focused ? (
                <AccessoryRow
                    recallable={recallable}
                    onEsc={() => void pressKey('escape', 'Esc')}
                    onCtrlC={() => void pressKey('ctrl-c', '⌃C')}
                    onShiftTab={shiftTab}
                    onInsert={insert}
                    onRecall={() => {
                        recall('older');
                        field.current?.focus();
                    }}
                />
            ) : null}
            {notice !== null || busy !== null ? (
                <div
                    role="status"
                    aria-live="polite"
                    data-testid="phone-composer-notice"
                    data-tone={busy !== null ? 'info' : notice?.tone}
                    className="flex min-h-[28px] items-center gap-2 px-[14px] pt-[6px] text-[13px] leading-[17px]"
                    style={{ color: busy === null && notice?.tone === 'error' ? mix(STOP_RED, 72, tokens.textPrimary) : tokens.textSecondary }}
                >
                    <span className="min-w-0 flex-1">{busy !== null ? phaseText(busy, name) : notice?.text}</span>
                    {busy === null && notice?.pressEnter === true ? (
                        <button
                            type="button"
                            data-testid="phone-composer-press-enter"
                            className="h-[32px] shrink-0 rounded-[10px] px-3 text-[13px] font-semibold"
                            style={{ background: phoneStyle.well, color: tokens.textPrimary, border: `1px solid ${phoneStyle.cardBorder}` }}
                            onClick={() => void pressKey('enter', 'Enter')}
                        >
                            Press Enter
                        </button>
                    ) : null}
                </div>
            ) : null}
            <div className={`flex items-end gap-2 ${layout === 'send' ? 'px-2 pt-[6px] pb-2' : 'px-2 pt-2'} ${layout === 'stop' ? 'pb-[6px]' : ''}`}>
                <textarea
                    ref={field}
                    data-testid="phone-composer-field"
                    aria-label={`Message to ${name}`}
                    rows={1}
                    value={value}
                    placeholder={placeholderFor(agent)}
                    // Return inserts a newline and Send sends, so the key says "return", not "send".
                    enterKeyHint="enter"
                    inputMode="text"
                    // Prose for an agent wants the keyboard's help; a command does not.
                    autoCapitalize={agent === null ? 'off' : 'sentences'}
                    autoCorrect={agent === null ? 'off' : 'on'}
                    spellCheck={agent !== null}
                    autoComplete="off"
                    className="min-w-0 flex-1 placeholder:opacity-60"
                    style={fieldStyle}
                    onChange={(event) => change(event.target.value)}
                    onKeyDown={onKeyDown}
                />
                {layout === 'send' ? (
                    <button
                        type="button"
                        data-testid="phone-composer-send"
                        aria-label={`Send to ${name}`}
                        disabled={!hasText || sending}
                        className="mb-[2px] flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-full"
                        style={{ background: phoneStyle.accentFill, color: phoneStyle.onAccent, opacity: !hasText || sending ? 0.4 : 1 }}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => void submit('send')}
                    >
                        <SessionGlyph name="send" size={20} weight={2.6} />
                    </button>
                ) : (
                    <button
                        type="button"
                        data-testid="phone-composer-stop"
                        aria-label={`Stop ${name} (${agent === null ? '⌃C' : 'Esc'})`}
                        disabled={busy !== null}
                        className="flex h-[44px] shrink-0 items-center gap-2 rounded-full px-4 text-[15px] font-semibold"
                        style={{
                            background: mix(STOP_RED, 14, tokens.windowBackground),
                            border: `1px solid ${mix(STOP_RED, 42, tokens.windowBackground)}`,
                            color: mix(STOP_RED, 70, tokens.textPrimary),
                            opacity: busy !== null ? 0.6 : 1
                        }}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => void stop()}
                    >
                        <SessionGlyph name="stop" size={14} filled />
                        Stop
                    </button>
                )}
            </div>
            {layout === 'steer-or-queue' ? (
                <div className="grid grid-cols-2 gap-2 px-2 pt-2 pb-[6px]">
                    <button
                        type="button"
                        data-testid="phone-composer-steer"
                        disabled={sending}
                        className="flex h-[42px] items-center justify-center rounded-[12px] text-[14px] font-semibold"
                        style={{ background: phoneStyle.well, border: `1px solid ${mix(tokens.textPrimary, 19, tokens.windowBackground)}`, color: tokens.textPrimary, opacity: sending ? 0.5 : 1 }}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => void submit('steer')}
                    >
                        Steer now
                    </button>
                    <button
                        type="button"
                        data-testid="phone-composer-queue"
                        disabled={sending}
                        className="flex h-[42px] items-center justify-center rounded-[12px] text-[14px] font-semibold"
                        style={{ background: phoneStyle.accentFill, color: phoneStyle.onAccent, opacity: sending ? 0.5 : 1 }}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => void submit('queue')}
                    >
                        Queue for next turn
                    </button>
                </div>
            ) : null}
        </div>
    );
}

/**
 * Esc, ⌃C, ⇧⇥, `/`, `@` and ↑, above the keyboard while the field has focus (DESIGN.md 3.4). The
 * keys go to the pane at once; `/` and `@` go into the draft (an agent's commands and file
 * mentions start with them, and they are a symbol-page away on a phone keyboard); ↑ recalls.
 *
 * Every button keeps the field focused (`pointerdown` is cancelled), so a tap does not drop the
 * keyboard. Each button is the full row's height, with the key drawn smaller inside it, so the
 * target is 48 px tall while the row looks like the prototype's.
 */
function AccessoryRow(props: {
    readonly recallable: boolean;
    readonly onEsc: () => void;
    readonly onCtrlC: () => void;
    readonly onShiftTab: () => void;
    readonly onInsert: (text: string) => void;
    readonly onRecall: () => void;
}): ReactElement {
    const keys: { id: string; label: string; aria: string; onPress: () => void; disabled?: boolean }[] = [
        { id: 'esc', label: 'Esc', aria: 'Esc', onPress: props.onEsc },
        { id: 'ctrl-c', label: '⌃C', aria: 'Control C', onPress: props.onCtrlC },
        { id: 'shift-tab', label: '⇧⇥', aria: 'Shift Tab', onPress: props.onShiftTab },
        { id: 'slash', label: '/', aria: 'Type a slash', onPress: () => props.onInsert('/') },
        { id: 'at', label: '@', aria: 'Type an at sign', onPress: () => props.onInsert('@') },
        { id: 'recall', label: '↑', aria: 'Edit the last message', onPress: props.onRecall, disabled: !props.recallable }
    ];
    return (
        <div
            role="toolbar"
            aria-label="Keys for the pane"
            data-testid="phone-composer-accessory"
            className="flex items-center gap-[6px] overflow-x-auto px-2"
            style={{ borderBottom: `1px solid ${tokens.divider}`, scrollbarWidth: 'none' }}
        >
            {keys.map((key) => (
                <button
                    key={key.id}
                    type="button"
                    tabIndex={-1}
                    data-testid={`phone-composer-key-${key.id}`}
                    aria-label={key.aria}
                    disabled={key.disabled === true}
                    className="flex h-[48px] shrink-0 items-center"
                    onPointerDown={(event) => event.preventDefault()}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={key.onPress}
                >
                    <span
                        className="flex h-[36px] min-w-[44px] items-center justify-center rounded-[9px] px-[11px] text-[14px] font-medium"
                        style={{
                            background: phoneStyle.well,
                            border: `1px solid ${mix(tokens.textPrimary, 16, tokens.windowBackground)}`,
                            color: tokens.textPrimary,
                            opacity: key.disabled === true ? 0.4 : 1
                        }}
                    >
                        {key.label}
                    </span>
                </button>
            ))}
        </div>
    );
}
