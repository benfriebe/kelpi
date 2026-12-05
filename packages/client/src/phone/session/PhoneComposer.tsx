/**
 * The session's composer: a real text field for talking to an agent or a shell, where
 * autocorrect and dictation work and nothing reaches the pane until Send (DESIGN.md 2.6 and 3.4).
 *
 * Mounted by the session dock (`PhoneDock.tsx`) for every terminal pane, agent or shell; `lab/`
 * also renders it at phone size against a real daemon. It is host-agnostic: everything it says to a
 * pane goes through the `runtime` it is given (the origin's or a paired host's), and everything it
 * reads about the pane (status, agent kind) comes from that runtime's store.
 *
 * The rules live in plain modules beside it, each with its own tests:
 *
 *   - `composer-send.ts`: the placeholder, which buttons show, and the send sequence (paste, then
 *     Enter as its own key; Steer is Esc, a wait of up to 1.5 s, then the send);
 *   - `composer-memory.ts`: the draft per pane across reloads and app kills, a send in flight
 *     written down before it leaves the field, and the last twenty messages sent;
 *   - `composer-history.ts`: ↑ and ↓ through those messages, never over text the person typed;
 *   - `../attach/`: attachments for an agent pane (CHAT-VIEW.md §5.5, task T9): the `+` (Photos or
 *     Files, a small sheet of the app's own), a pasted image, the chips over the field, each photo
 *     prepared on the phone and each file read as it is, uploaded at once, and the paths going in
 *     ahead of the text when the message is sent.
 *
 * Never lose text: a send the host refused, or one that got no answer, puts the text back in the
 * field (in front of anything typed meanwhile) with the reason under it.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type CSSProperties, type FocusEvent, type KeyboardEvent, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from 'zustand';

import { tokens } from '../../chrome/tokens';
import { isOkReply, replyError, replyText } from '../../connection';
import { selectPane, type KelpiRuntime } from '../../state';
import { AttachChips } from '../attach/AttachChips';
import { attachmentSet, runtimeUploader, useAttachments, type Attachment, type AttachRoute } from '../attach/attachments';
import { PhoneGlyph } from '../glyphs';
import { PickerSheet, usePickerState } from '../kit';
import { phoneStyle } from '../style';
import { canRecall, recallStep, type RecallCursor } from './composer-history';
import { composerKey, restoreInto, sharedComposerMemory, type ComposerMemory, type StoredAttachment } from './composer-memory';
import {
    ATTACH_SETTLE_MAX_MS,
    agentName,
    attachableAgent,
    countImagePlaceholders,
    composerAgent,
    composerLayout,
    deliver,
    outgoingText,
    placeholderFor,
    stopKeyFor,
    type ComposerAgent,
    type ComposerPaneStatus,
    type DeliveryOutcome,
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

const NOT_CONNECTED = 'Not connected to the host. Nothing was sent.';

/**
 * What Queue promises, under its button. Not "next turn": Claude Code consumes a queued prompt
 * mid-turn (`absorbed_mid_turn`), so it can read the message at its next tool round. Codex gets
 * the same sentence; it was not checked against a running Codex. A shell's running command gets
 * the text on its input.
 */
export function queueHelp(agent: ComposerAgent): string {
    if (agent === null) return 'The running command gets it';
    return `${agentName(agent)} reads it at its next step`;
}

export interface PhoneComposerSent {
    readonly text: string;
    readonly mode: SendMode;
}

/** A photo that went with a message: its thumbnail (a data URL, maybe empty) and size. */
export interface PhoneComposerPhoto {
    readonly thumb: string;
    readonly width: number;
    readonly height: number;
    /** Where the host wrote it. */
    readonly path: string;
}

/** A file that went with a message (task T9): its name, size and type, and where the host wrote it. */
export interface PhoneComposerFile {
    readonly name: string;
    readonly bytes: number;
    readonly mime: string;
    readonly path: string;
}

/** One send, from its start to its settling: `id` is this page's, unique per send. */
export interface PhoneComposerSending extends PhoneComposerSent {
    readonly id: number;
    /** The photos that went ahead of the text (§5.5), for the chat's bubble. */
    readonly photos: readonly PhoneComposerPhoto[];
    /** The files that went ahead of the text (T9), for the chat's bubble. */
    readonly files: readonly PhoneComposerFile[];
}

/** The `+`'s two choices (T9): what each opens, in the sheet's words. */
export const ATTACH_CHOICES = [
    { value: 'photos', label: 'Photos', detail: 'From the gallery or the camera. Sent upright and smaller, with no location.' },
    { value: 'files', label: 'Files', detail: 'Any file, as it is: a PDF, a text file, a zip.' }
] as const;

/** How often the send looks for the agent to show a message's photos, and the wait with no screen to look at. */
const ATTACH_POLL_MS = 120;
const ATTACH_BLIND_MS = 800;

let sendSeq = 0;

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
    /**
     * Phase 2 Chat (CHAT-VIEW.md §5.4, C2): told as a send starts, the moment the field empties, and
     * again as it settles (`ok` when the host took the paste and its Enter), so the Chat view can
     * draw the message at once as "Sending…", then "Sent", and drop it when the send failed (the
     * text is then back in the field, by the rules below).
     */
    readonly onSendStart?: ((send: PhoneComposerSending) => void) | undefined;
    readonly onSendSettled?: ((send: PhoneComposerSending, ok: boolean) => void) | undefined;
    /** Told when the field gains or loses focus, so the shell can step its toolbar aside. */
    readonly onFocusChange?: ((focused: boolean) => void) | undefined;
    /**
     * Writes raw bytes to the pane's terminal: ⇧⇥'s fallback for a host whose daemon does not know
     * the `shift-tab` key yet (it answers "unknown key"). Returns false when it cannot. Defaults to
     * this client's PTY stream for the pane, which only works while something on the page (the
     * Terminal view) has the pane attached.
     */
    readonly writeRaw?: ((bytes: string) => boolean) | undefined;
    /**
     * Hold every send (Send, Queue, Steer, ⌘↩) and say why, while the field stays usable. The dock
     * sets it right after "No, and tell Claude what to do": the field is focused at once, inside
     * the tap, but nothing may be sent until the agent has left its menu, because text typed into
     * a permission menu answers it.
     */
    readonly holdSend?: string | null | undefined;
    /**
     * Device round 1: the field row's leading ⌨ ("Type into the terminal"), the way into raw
     * typing. The shell swaps the composer for the key bar and puts the caret on the pane's engine
     * inside the tap, so the keyboard comes up (iOS raises it only inside a tap). Left out, the row
     * has no ⌨.
     */
    readonly onKeys?: (() => void) | undefined;
    /**
     * Whether the accessory row may show while the field has focus: the dock passes whether a
     * software keyboard is up, since the row rides the keyboard and a field Android's back left
     * focused has none. Defaults to true (the row follows focus alone).
     */
    readonly accessory?: boolean | undefined;
    /** Seam: the memory (defaults to the page's one, over `localStorage`). */
    readonly memory?: ComposerMemory | undefined;
    /** Seam: how the send waits (the Enter gap and Steer's timeout). */
    readonly sleep?: ((ms: number) => Promise<void>) | undefined;
    /** The host's name, for the line under the photos ("Sent to Studio · Claude gets the paths"). */
    readonly hostName?: string | undefined;
}

type Busy = { readonly mode: SendMode; readonly phase: DeliveryPhase } | { readonly mode: 'stop'; readonly phase: 'stopping' } | null;

interface Notice {
    readonly tone: 'info' | 'error';
    readonly text: string;
    /** A failed Enter: the text is in the pane, and this presses Enter for it. */
    readonly pressEnter?: boolean;
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The sends this page has in flight, by composer key, each settling once the memory says how it
 * ended. Module state because a send outlives the component that started it: the shell may swap
 * views and mount a new composer for the same pane mid-send, and that composer must wait on the
 * send rather than read its `sending` record as a page that died (and offer the text again).
 */
const inFlight = new Map<string, Promise<DeliveryOutcome>>();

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

    /*
     * Photos and files (§5.5, T9), for an agent pane only: a shell gets no `+`. The set outlives
     * this body (an upload keeps going while the person is elsewhere) and is bound to this pane's
     * own host, which starts anything waiting, a reload's unfinished uploads included.
     */
    const attachable = attachableAgent(agent);
    const photos = attachable ? attachmentSet(key, memory) : null;
    const chips = useAttachments(photos);
    useEffect(() => {
        photos?.bind(runtimeUploader(runtime, paneID));
    }, [photos, runtime, paneID]);
    const photoInput = useRef<HTMLInputElement | null>(null);
    const fileInput = useRef<HTMLInputElement | null>(null);
    // The `+`'s sheet: a level of the phone's stack, so Back closes it.
    const attachMenu = usePickerState();

    // The field, seeded from this pane's draft. A `sending` record is one of two things: a send
    // this page still has in flight (the shell remounted the composer mid-send), which this body
    // waits on; or one left by a page that died, which goes back in front of the draft with a
    // note, because it may or may not have reached the pane. A notice left by a send whose
    // composer has gone (the person moved to another pane) is shown here.
    const [initial] = useState(() => {
        const remembered = memory.get(key);
        if (remembered.sending === null || inFlight.has(key)) {
            const left = remembered.notice;
            return {
                text: remembered.draft,
                recovered: false,
                waiting: remembered.sending !== null,
                notice: left === null ? null : ({ tone: 'error', text: left.text, pressEnter: left.pressEnter } as Notice)
            };
        }
        return {
            text: restoreInto(remembered.draft, remembered.sending),
            recovered: true,
            waiting: false,
            notice: { tone: 'error', text: 'Kelpi closed while this was sending. Check the pane before sending it again.' } as Notice
        };
    });
    const [value, setValue] = useState(initial.text);
    const [notice, setNotice] = useState<Notice | null>(initial.notice);
    const [busy, setBusy] = useState<Busy>(initial.waiting ? { mode: 'send', phase: 'pasting' } : null);
    const [focused, setFocused] = useState(false);
    const [history, setHistory] = useState(() => memory.get(key).sent);
    const cursor = useRef<RecallCursor>(null);
    const valueRef = useRef(value);
    valueRef.current = value;
    // Read at send time: the hold lifts while a tap's closure is still the old one.
    const heldRef = useRef(false);
    heldRef.current = props.holdSend !== undefined && props.holdSend !== null;
    const field = useRef<HTMLTextAreaElement | null>(null);
    const caret = useRef<number | null>(null);
    const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const stopping = useRef(false);

    const layout = composerLayout(status, value, chips.length);
    const sending = busy !== null && busy.mode !== 'stop';
    const held = props.holdSend !== undefined && props.holdSend !== null;
    const photosReady = chips.every((chip) => chip.state === 'uploaded');

    const showNotice = useCallback((next: Notice | null, fade = false) => {
        if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
        noticeTimer.current = null;
        setNotice(next);
        if (fade && next !== null) noticeTimer.current = setTimeout(() => setNotice((current) => (current === next ? null : current)), NOTICE_MS);
    }, []);
    useEffect(() => () => {
        if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
    }, []);

    // Whether this body is still on screen when its send settles; if not, the send's notice stays
    // in the memory for the next composer to mount for this pane.
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    // The field and the notice as the memory has them once a send settled: what the sending
    // body wrote down, and its notice if it ended badly (taken, so it is shown once).
    const settleFromMemory = useCallback(() => {
        setBusy(null);
        const remembered = memory.get(key);
        valueRef.current = remembered.draft;
        setValue(remembered.draft);
        setHistory(remembered.sent);
        const left = memory.takeNotice(key);
        showNotice(left === null ? null : { tone: 'error', text: left.text, pressEnter: left.pressEnter });
    }, [key, memory, showNotice]);

    // Mount only, on purpose (running any of it again would put old text over a newer draft).
    // A recovered leftover is now the draft and a left notice is taken; a send still in flight is
    // shown as such until it settles. If it settled between the render and this effect, there is
    // nothing to wait on and the memory already says how it ended.
    useEffect(() => {
        if (initial.recovered) {
            // The photos that went with it come back with it.
            const lost = memory.get(key).sendingAttachments;
            memory.sendFailed(key, initial.text);
            photos?.restore(lost);
        } else if (!initial.waiting && initial.notice !== null) memory.takeNotice(key);
        if (!initial.waiting) return;
        const pending = inFlight.get(key);
        if (pending === undefined) {
            settleFromMemory();
            return;
        }
        let live = true;
        void pending.then(() => {
            if (live) settleFromMemory();
        });
        return () => {
            live = false;
        };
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
            onPhase,
            countAttachments: async () => {
                try {
                    const reply = await runtime.commands.capturePane({ target: paneID });
                    return isOkReply(reply) ? countImagePlaceholders(replyText(reply, 'text') ?? '') : null;
                } catch {
                    return null;
                }
            },
            settleAttachments: async (baseline, count) => {
                if (baseline === null) {
                    await sleep(ATTACH_BLIND_MS);
                    return;
                }
                for (let waited = 0; waited < ATTACH_SETTLE_MAX_MS; waited += ATTACH_POLL_MS) {
                    await sleep(ATTACH_POLL_MS);
                    try {
                        const reply = await runtime.commands.capturePane({ target: paneID });
                        if (isOkReply(reply) && countImagePlaceholders(replyText(reply, 'text') ?? '') >= baseline + count) return;
                    } catch {
                        // Looked at again next time round, until the wait is up.
                    }
                }
            }
        }),
        [paneID, runtime, sleep]
    );

    const submit = useCallback(
        async (mode: SendMode) => {
            const text = outgoingText(valueRef.current);
            const attached = photos?.list() ?? [];
            // `inFlight` and the refs are set before anything awaits, so a second tap that lands
            // before React re-renders finds the send already under way and an empty field.
            if ((text === '' && attached.length === 0) || inFlight.has(key) || stopping.current || heldRef.current) return;
            // An upload still on its way, or one that failed, holds the send: it would go without it.
            if (!attached.every((chip) => chip.state === 'uploaded')) {
                const failed = attached.find((chip) => chip.state === 'failed');
                showNotice({
                    tone: 'error',
                    text: failed !== undefined ? `A ${failed.kind === 'file' ? 'file' : 'photo'} did not upload. Retry it or remove it first.` : `Wait for the ${attachedWords(attached)} to upload.`
                });
                return;
            }
            // Not while the link is down. A command sent now is queued by the connection and
            // flushed when the link returns, even after this send has timed out and handed the
            // text back, so a second Send would type it twice. Nothing has left the field yet.
            if (!runtime.connection.isConnected) {
                showNotice({ tone: 'error', text: NOT_CONNECTED });
                return;
            }
            // Written down before the field empties: a page that dies from here on comes back
            // with this text in the field, and these attachments over it.
            const sent: readonly StoredAttachment[] = attached.length === 0 ? [] : (photos?.take() ?? []);
            // In the chips' order, photos and files alike (`composer-send.ts` says why).
            const paths = sent.map((entry) => entry.path ?? '').filter((path) => path !== '');
            memory.beginSend(key, text, sent);
            sendSeq += 1;
            const sending: PhoneComposerSending = {
                id: sendSeq,
                text,
                mode,
                photos: sent.filter((entry) => entry.kind === 'photo').map((photo) => ({ thumb: photo.thumb, width: photo.width, height: photo.height, path: photo.path ?? '' })),
                files: sent.filter((entry) => entry.kind === 'file').map((file) => ({ name: file.name, bytes: file.bytes, mime: file.mime, path: file.path ?? '' }))
            };
            props.onSendStart?.(sending);
            cursor.current = null;
            valueRef.current = '';
            setValue('');
            showNotice(null);
            setBusy({ mode, phase: mode === 'steer' ? 'interrupting' : 'pasting' });
            // The memory is brought up to date, notice and all, BEFORE the send counts as
            // settled, so a body that mounted for this pane meanwhile reads the outcome from it.
            // A failed send is put back in front of the memory's draft, which every keystroke in
            // any body has written.
            const run: Promise<DeliveryOutcome> = deliver(mode, text, agent, ports((phase) => setBusy({ mode, phase })), paths)
                .then((outcome) => {
                    if (outcome.ok) memory.sendSucceeded(key, text);
                    else if (outcome.reach === 'typed') memory.sendSucceeded(key, text, { text: outcome.message, pressEnter: true });
                    else {
                        memory.sendFailed(key, restoreInto(memory.get(key).draft, text), { text: outcome.message, pressEnter: false });
                        photos?.restore(sent);
                    }
                    return outcome;
                })
                .finally(() => {
                    if (inFlight.get(key) === run) inFlight.delete(key);
                });
            inFlight.set(key, run);
            let outcome: DeliveryOutcome;
            let ok = false;
            try {
                outcome = await run;
                ok = outcome.ok;
            } finally {
                if (mounted.current) setBusy(null);
                props.onSendSettled?.(sending, ok);
            }
            // Gone from the screen: the notice waits in the memory for this pane's next composer.
            if (!mounted.current) {
                if (outcome.ok) props.onSent?.({ text, mode });
                return;
            }
            // A typed-but-unsent message stays out of the field (it would be typed twice) and in
            // the history, so ↑ still has it; a failed one is back in the field.
            settleFromMemory();
            if (outcome.ok) {
                if (mode === 'queue') showNotice({ tone: 'info', text: `Queued for ${name}` }, true);
                props.onSent?.({ text, mode });
            }
        },
        [agent, key, memory, name, photos, ports, props, runtime, settleFromMemory, showNotice]
    );

    /**
     * Photos or files picked, or an image pasted: each a chip, uploading at once. Photos (the `+`'s
     * Photos, a paste) are images only, each prepared as a photo; Files takes anything, an image
     * prepared as a photo when it decodes and sent as it is when it does not (`attachments.ts`).
     */
    const attach = useCallback(
        (files: readonly Blob[], route: AttachRoute = 'photo') => {
            if (photos === null) return;
            const taken = route === 'photo' ? files.filter((file) => file.type === '' || file.type.startsWith('image/')) : files;
            if (taken.length === 0) return;
            const over = photos.add(taken, route);
            if (over !== null) showNotice({ tone: 'info', text: over }, true);
        },
        [photos, showNotice]
    );

    /*
     * A system Paste of an image into the field arrives as a `paste` event with files (§5.5). Only
     * when the clipboard holds no text: copying from a web page carries a picture beside the words,
     * and the words are what the person meant to paste.
     */
    const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
        if (photos === null) return;
        const data = event.clipboardData;
        const files = Array.from(data.files).filter((file) => file.type.startsWith('image/'));
        if (files.length === 0 || data.getData('text/plain') !== '') return;
        event.preventDefault();
        attach(files);
    };

    const stop = useCallback(async () => {
        if (stopping.current || inFlight.has(key)) return;
        if (!runtime.connection.isConnected) {
            showNotice({ tone: 'error', text: NOT_CONNECTED });
            return;
        }
        stopping.current = true;
        setBusy({ mode: 'stop', phase: 'stopping' });
        showNotice(null);
        try {
            const reply = await runtime.commands.sendKey({ target: paneID, key: stopKeyFor(agent) });
            if (!isOkReply(reply)) showNotice({ tone: 'error', text: `Couldn't stop ${name}: ${replyError(reply)}.` });
        } catch {
            showNotice({ tone: 'error', text: `No answer from the host while stopping ${name}.` });
        } finally {
            stopping.current = false;
            setBusy(null);
        }
    }, [agent, key, name, paneID, runtime, showNotice]);

    const pressKey = useCallback(
        async (keyName: string, label: string) => {
            // Held: the pane may be showing a menu, where Esc, ⌃C or Enter would answer it.
            if (heldRef.current) return;
            // A key queued while the link is down would land whenever it came back: an Esc
            // minutes later interrupts whatever the agent is doing then.
            if (!runtime.connection.isConnected) {
                showNotice({ tone: 'error', text: NOT_CONNECTED });
                return;
            }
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

    /*
     * ⇧⇥ is the daemon's `shift-tab` key (ESC [ Z, wire-protocol.md §5.6), so it reaches the pane
     * with the Text view on and no terminal attached. A daemon from before that key answers
     * "unknown key", and only then are the bytes written to this page's PTY stream for the pane,
     * which needs the Terminal view to have it attached.
     */
    const shiftTab = useCallback(async () => {
        // Held as the other pane keys are: in Claude Code's edit menu ⇧⇥ allows every edit.
        if (heldRef.current) return;
        const writeRaw = (): void => {
            const write =
                props.writeRaw ??
                ((bytes: string): boolean => {
                    if (runtime.pty.stats(paneID)?.attached !== true) return false;
                    runtime.pty.write(paneID, bytes);
                    return true;
                });
            if (!write(SHIFT_TAB_BYTES)) showNotice({ tone: 'error', text: 'Open the Terminal view to send ⇧⇥.' }, true);
        };
        if (!runtime.connection.isConnected) {
            showNotice({ tone: 'error', text: NOT_CONNECTED });
            return;
        }
        try {
            const reply = await runtime.commands.sendKey({ target: paneID, key: 'shift-tab' });
            if (isOkReply(reply)) return;
            const reason = replyError(reply);
            if (/unknown key/i.test(reason)) writeRaw();
            else showNotice({ tone: 'error', text: `⇧⇥ did not go through: ${reason}.` });
        } catch {
            showNotice({ tone: 'error', text: 'No answer from the host for ⇧⇥.' });
        }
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
        // Keys inside an IME composition (dictation, Japanese input) belong to the IME.
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        // A hardware keyboard: ⌘↩ or ⌃↩ sends (Return alone is a newline, as on the glass).
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            if (!held) void submit(status === 'running' ? 'queue' : 'send');
            return;
        }
        const element = event.currentTarget;
        const onFirstLine = !element.value.slice(0, element.selectionStart).includes('\n');
        const onLastLine = !element.value.slice(element.selectionEnd).includes('\n');
        if (event.key === 'ArrowUp' && onFirstLine && recall('older')) event.preventDefault();
        else if (event.key === 'ArrowDown' && onLastLine && cursor.current !== null && recall('newer')) event.preventDefault();
    };

    // Something to send: words, or photos on their own.
    const hasText = outgoingText(value) !== '' || chips.length > 0;
    const inset = 8 + (props.onKeys === undefined ? 0 : 48) + 48;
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
                // Nor is the WINDOW losing focus (a system shade pulled down, an emulated resize):
                // the field is still the active element and the keyboard is still its, so the dock
                // must not take the composer away under it.
                const active = event.currentTarget.ownerDocument.activeElement;
                if (active !== null && event.currentTarget.contains(active)) return;
                setFocused(false);
                props.onFocusChange?.(false);
            }}
        >
            {focused && props.accessory !== false ? (
                <AccessoryRow
                    recallable={recallable}
                    held={held}
                    onEsc={() => void pressKey('escape', 'Esc')}
                    onCtrlC={() => void pressKey('ctrl-c', '⌃C')}
                    onShiftTab={() => void shiftTab()}
                    onInsert={insert}
                    onRecall={() => {
                        recall('older');
                        field.current?.focus();
                    }}
                />
            ) : null}
            {notice !== null || busy !== null || held ? (
                <div
                    role="status"
                    aria-live="polite"
                    data-testid="phone-composer-notice"
                    data-tone={busy !== null || notice === null ? 'info' : notice.tone}
                    className="flex min-h-[28px] items-center gap-2 px-[14px] pt-[6px] text-[13px] leading-[17px]"
                    style={{ color: busy === null && notice !== null && notice.tone === 'error' ? mix(STOP_RED, 72, tokens.textPrimary) : tokens.textSecondary }}
                >
                    <span className="min-w-0 flex-1">{busy !== null ? phaseText(busy, name) : (notice?.text ?? props.holdSend)}</span>
                    {busy === null && notice?.pressEnter === true ? (
                        <button
                            type="button"
                            data-testid="phone-composer-press-enter"
                            disabled={held}
                            className="h-[32px] shrink-0 rounded-[10px] px-3 text-[13px] font-semibold"
                            style={{ background: phoneStyle.well, color: tokens.textPrimary, border: `1px solid ${phoneStyle.cardBorder}`, opacity: held ? 0.5 : 1 }}
                            // Never takes the focus: a focused button that unmounts once its key is
                            // sent would leave the shell thinking the composer still has it.
                            onPointerDown={(event) => event.preventDefault()}
                            onClick={() => void pressKey('enter', 'Enter')}
                        >
                            Press Enter
                        </button>
                    ) : null}
                </div>
            ) : null}
            {photos === null ? null : <AttachChips chips={chips} inset={inset} onRemove={(id) => photos.remove(id)} onRetry={(id) => photos.retry(id)} />}
            <div className={`flex items-end gap-2 ${layout === 'send' ? 'px-2 pt-[6px] pb-2' : 'px-2 pt-2'} ${layout === 'stop' ? 'pb-[6px]' : ''}`}>
                {props.onKeys === undefined ? null : (
                    <button
                        type="button"
                        data-testid="phone-composer-keys"
                        aria-label="Type into the terminal"
                        title="Type into the terminal: keys go straight to the pane"
                        className="mb-[2px] flex h-[44px] w-[40px] shrink-0 items-center justify-center rounded-[12px]"
                        style={{ color: tokens.textSecondary }}
                        // Never takes the focus itself: the shell hands the caret to the engine
                        // inside this tap, so the keyboard stays up (or comes up) for the terminal.
                        onPointerDown={(event) => event.preventDefault()}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={props.onKeys}
                    >
                        <SessionGlyph name="keyboard" size={22} />
                    </button>
                )}
                {photos === null ? null : (
                    <>
                        <button
                            type="button"
                            data-testid="phone-composer-attach"
                            aria-label="Attach photos or files"
                            aria-haspopup="dialog"
                            aria-expanded={attachMenu.open}
                            title="Attach photos or files: they go to the host now, and the agent gets their paths"
                            className="mb-[2px] flex h-[44px] w-[40px] shrink-0 items-center justify-center"
                            // Never takes the focus: the sheet takes it, and gives nothing back to a field.
                            onPointerDown={(event) => event.preventDefault()}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={attachMenu.show}
                        >
                            <span
                                aria-hidden
                                className="flex h-[36px] w-[36px] items-center justify-center rounded-full"
                                style={{
                                    background: chips.length > 0 ? mix(tokens.accent, 22, tokens.windowBackground) : phoneStyle.well,
                                    border: `1px solid ${chips.length > 0 ? mix(tokens.accent, 40, tokens.windowBackground) : phoneStyle.raisedBorder}`,
                                    color: chips.length > 0 ? mix(tokens.accent, 45, tokens.textPrimary) : tokens.textSecondary
                                }}
                            >
                                <SessionGlyph name="plus" size={18} weight={2.2} />
                            </span>
                        </button>
                        {/* The system's own pickers, opened from the +'s sheet (§5.5, T9). Photos: on an
                            iPhone the system's menu offers Photo Library, Take Photo and Choose File; on
                            Android, the photo picker. Files: no `accept`, so Android's file picker can
                            choose anything. */}
                        <input
                            ref={photoInput}
                            type="file"
                            accept="image/*"
                            multiple
                            tabIndex={-1}
                            aria-hidden
                            data-testid="phone-composer-file"
                            style={{ position: 'absolute', width: 1, height: 1, opacity: 0, pointerEvents: 'none', overflow: 'hidden' }}
                            onChange={(event) => {
                                const picked = Array.from(event.currentTarget.files ?? []);
                                // Cleared, so picking the same photo again is a change too.
                                event.currentTarget.value = '';
                                attach(picked, 'photo');
                            }}
                        />
                        <input
                            ref={fileInput}
                            type="file"
                            multiple
                            tabIndex={-1}
                            aria-hidden
                            data-testid="phone-composer-any-file"
                            style={{ position: 'absolute', width: 1, height: 1, opacity: 0, pointerEvents: 'none', overflow: 'hidden' }}
                            onChange={(event) => {
                                const picked = Array.from(event.currentTarget.files ?? []);
                                event.currentTarget.value = '';
                                attach(picked, 'any');
                            }}
                        />
                        {attachMenu.open ? (
                            <AttachMenu
                                onPick={(value) => {
                                    // Inside the tap: a file picker opens only on a person's gesture.
                                    (value === 'photos' ? photoInput : fileInput).current?.click();
                                    attachMenu.hide();
                                }}
                                onClose={attachMenu.hide}
                            />
                        ) : null}
                    </>
                )}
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
                    onPaste={onPaste}
                />
                {layout === 'send' ? (
                    <button
                        type="button"
                        data-testid="phone-composer-send"
                        aria-label={`Send to ${name}`}
                        disabled={!hasText || sending || held || !photosReady}
                        className="mb-[2px] flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-full"
                        style={{ background: phoneStyle.accentFill, color: phoneStyle.onAccent, opacity: !hasText || sending || held || !photosReady ? 0.4 : 1 }}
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
            {chips.length === 0 ? null : <AttachHint chips={chips} hostName={props.hostName} agent={name} inset={inset} />}
            {layout === 'steer-or-queue' ? (
                <div className="grid grid-cols-2 gap-x-2 px-2 pt-2 pb-[6px]">
                    <button
                        type="button"
                        data-testid="phone-composer-steer"
                        disabled={sending || held || !photosReady}
                        className="flex h-[42px] items-center justify-center rounded-[12px] text-[14px] font-semibold"
                        style={{ background: phoneStyle.well, border: `1px solid ${mix(tokens.textPrimary, 19, tokens.windowBackground)}`, color: tokens.textPrimary, opacity: sending || held ? 0.5 : 1 }}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => void submit('steer')}
                    >
                        Steer now
                    </button>
                    <button
                        type="button"
                        data-testid="phone-composer-queue"
                        aria-describedby={`phone-composer-queue-help-${paneID}`}
                        disabled={sending || held || !photosReady}
                        className="flex h-[42px] items-center justify-center rounded-[12px] text-[14px] font-semibold"
                        style={{ background: phoneStyle.accentFill, color: phoneStyle.onAccent, opacity: sending || held ? 0.5 : 1 }}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => void submit('queue')}
                    >
                        Queue
                    </button>
                    <span
                        id={`phone-composer-queue-help-${paneID}`}
                        data-testid="phone-composer-queue-help"
                        className="col-start-2 pt-[5px] text-center text-[12px] leading-[15px]"
                        style={{ color: tokens.textSecondary }}
                    >
                        {queueHelp(agent)}
                    </span>
                </div>
            ) : null}
        </div>
    );
}

/**
 * The `+`'s sheet (T9): Photos or Files, as the kit's picker. Drawn in `document.body`, so it sits
 * over the whole screen whatever the dock is doing, and so focus moving into it is a real blur of
 * the field: the composer is not focused while the sheet is up, and the shell brings its toolbar
 * back. React passes a portal's focus events up its own tree all the same, so they stop here
 * rather than tell the composer it gained the focus.
 */
function AttachMenu(props: { readonly onPick: (value: string) => void; readonly onClose: () => void }): ReactElement {
    const stop = (event: FocusEvent): void => event.stopPropagation();
    const sheet = (
        <div className="contents" onFocus={stop} onBlur={stop}>
            <PickerSheet
                open
                title="Attach"
                testID="phone-attach-menu"
                value=""
                options={ATTACH_CHOICES.map((choice) => ({
                    value: choice.value,
                    label: choice.label,
                    detail: choice.detail,
                    mark: <PhoneGlyph name={choice.value === 'photos' ? 'image' : 'doc'} size={22} weight={1.9} />
                }))}
                onPick={props.onPick}
                onClose={props.onClose}
            />
        </div>
    );
    return typeof document === 'undefined' ? sheet : createPortal(sheet, document.body);
}

/** "photos", "files" or "photos and files": what a message carries, in a sentence. */
function attachedWords(chips: readonly Pick<Attachment, 'kind'>[]): string {
    const files = chips.filter((chip) => chip.kind === 'file').length;
    return files === 0 ? 'photos' : files === chips.length ? 'files' : 'photos and files';
}

/**
 * The line under a message's photos and files (mockup 07): where they went and what the agent
 * gets, or what is holding the send.
 */
function AttachHint(props: { readonly chips: readonly Attachment[]; readonly hostName: string | undefined; readonly agent: string; readonly inset: number }): ReactElement {
    const failed = props.chips.find((chip) => chip.state === 'failed');
    const where = props.hostName === undefined || props.hostName === '' ? 'the host' : props.hostName;
    const words =
        failed !== undefined
            ? `A ${failed.kind === 'file' ? 'file' : 'photo'} didn't upload: ${failed.error ?? 'no reason given'}`
            : props.chips.some((chip) => chip.state !== 'uploaded')
              ? `Uploading to ${where}…`
              : `Sent to ${where} · ${props.agent} gets the paths`;
    return (
        <div
            role="status"
            aria-live="polite"
            data-testid="phone-attach-hint"
            data-tone={failed !== undefined ? 'error' : 'info'}
            // A reason wraps (it is what the person has to act on); the routine line stays one line.
            className={`pr-3 pb-[6px] text-[12.5px] leading-[16px] ${failed !== undefined ? 'break-words' : 'truncate'}`}
            style={{ paddingLeft: props.inset, color: failed !== undefined ? mix(STOP_RED, 72, tokens.textPrimary) : tokens.textSecondary }}
        >
            {words}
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
    /** The send is held: the keys that go to the pane (Esc, ⌃C, ⇧⇥) are too. */
    readonly held: boolean;
    readonly onEsc: () => void;
    readonly onCtrlC: () => void;
    readonly onShiftTab: () => void;
    readonly onInsert: (text: string) => void;
    readonly onRecall: () => void;
}): ReactElement {
    const keys: { id: string; label: string; aria: string; onPress: () => void; disabled?: boolean; trailing?: boolean }[] = [
        { id: 'esc', label: 'Esc', aria: 'Esc', onPress: props.onEsc, disabled: props.held },
        { id: 'ctrl-c', label: '⌃C', aria: 'Control C', onPress: props.onCtrlC, disabled: props.held },
        { id: 'shift-tab', label: '⇧⇥', aria: 'Shift Tab', onPress: props.onShiftTab, disabled: props.held },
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
                    className={`flex h-[48px] shrink-0 items-center ${key.trailing === true ? 'ml-auto' : ''}`}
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
