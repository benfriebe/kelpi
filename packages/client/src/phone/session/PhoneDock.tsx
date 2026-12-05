/**
 * The session's dock: the one row between the content and the toolbar that changes with state
 * (DESIGN.md §3.4: "At the bottom, one dock that changes with state, then one toolbar").
 *
 * For every terminal pane, agent or shell, the dock is the COMPOSER (`PhoneComposer.tsx`): a real
 * text field where nothing reaches the pane until Send. When the pane waits on a prompt
 * `prompts.ts` can answer, the PROMPT TRAY (`PhoneTray.tsx`) rises over it: every answer, word for
 * word, each a keypress guarded by the screen revision the prompt was read at
 * (`prompt-capture.ts`). Other panes (a markdown preview, a web card) have no dock.
 *
 * ## Two rules that shape it
 *
 *   - **Typing into a permission menu is never offered.** While the tray is up the composer is
 *     hidden and inert, so no text can be typed or sent into the menu (a menu acts on keys: a `y`
 *     typed there answers it). After an answer that fails with no reply, the tray stays with its
 *     notice and no buttons for the rest of the wait (`prompt-capture.ts`'s never-offer-twice
 *     rule), and so does the hidden composer.
 *   - **The tray moves nothing.** It is drawn OVER the content box, rising from the dock's bottom
 *     edge, and the composer under it keeps the height it had (`visibility: hidden`, its last
 *     height held). Answers appearing in a row that was not there would shrink the terminal under
 *     the prompt; a phone that owns the pane's size would resize its PTY, the agent would redraw,
 *     and the first tap would be refused as `SCREEN_CHANGED`. That is also why the composer stays
 *     mounted under the tray rather than coming and going: the row's height never depends on
 *     whether something is asked.
 *
 * "No, and tell Claude what to do" sends its key and, in the same tap, gives the composer the
 * focus (iOS raises the keyboard only inside a tap). The composer holds its Send until the agent has
 * left its menu: until the answer's prompt entry stops sending, which is when the pane stops
 * waiting or the prompt read again is not a menu.
 *
 * Everything it needs arrives as props, read once by the shell (the prompt in particular is read
 * once per wait and shared with the header, which names its kind from it).
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';

import { TOAST_FLOOR_ATTR } from '../../chrome/toast-floor';
import type { PaneModel } from '../../grid';
import type { KelpiRuntime } from '../../state';
import type { PhoneStatusKind } from '../kit';
import type { PhonePromptEntry } from '../prompt-capture';
import { PhoneComposer, type PhoneComposerSending } from './PhoneComposer';
import { agentName, composerAgent } from './composer-send';
import { grantPlace } from './prompt-tray';
import { PhoneTray } from './PhoneTray';
import type { PhoneSessionViewMode } from './session-view';

export interface PhoneDockProps {
    /** The pane the session shows; null for an empty workspace or before one is known. */
    readonly pane: PaneModel | null;
    /** The host the pane lives on: its key in the phone's host list, and its runtime. */
    readonly hostKey: string | null;
    readonly runtime: KelpiRuntime | null;
    /** What the pane is doing, in the kit's kinds (`kit/status.tsx`). */
    readonly status: PhoneStatusKind;
    /** While the pane waits (and its workspace is not muted): its attention item's key. */
    readonly waitingKey: string | null;
    /** Its prompt, as `prompt-capture.ts` read it for this wait; undefined while it does not wait. */
    readonly prompt: PhonePromptEntry | undefined;
    /**
     * The software keyboard is up and has shrunk the window (`keyboard.ts`). The dock stays while
     * the keyboard is the composer's, and steps aside while it is the terminal's.
     */
    readonly keyboardUp: boolean;
    /**
     * A software keyboard is up at all, either way it reaches the page (`keyboard.ts`
     * `useSoftKeyboardUp`). The composer's accessory row rides it: a focused field with the
     * keyboard down (Android's back leaves the focus) shows no keys. Left out, the row follows focus.
     */
    readonly softKeyboard?: boolean | undefined;
    /** How the session draws the pane (`session-view.ts`); the dock is the same in every view. */
    readonly viewMode: PhoneSessionViewMode;
    /** The workspace's name: where a grant applies when the pane's folder says nothing. */
    readonly workspaceName?: string | null | undefined;
    /** The host's home folder, for the same rule. */
    readonly home?: string | null | undefined;
    /**
     * Focus the composer as the session opens: the Inbox card's "Reply to Claude" (task B1) opens
     * the session with it (`PhoneShell.tsx` `openItem(item, { autoFocusComposer: true })`). Spent
     * once the dock has offered it, whether or not the composer could take it (a tray up over a
     * prompt that appeared meanwhile keeps the field hidden).
     */
    readonly autoFocusComposer?: boolean | undefined;
    readonly onAutoFocusComposerDone?: (() => void) | undefined;
    /** Told when the composer gains or loses focus: the shell steps the toolbar and key bar aside. */
    readonly onComposerFocusChange?: ((focused: boolean) => void) | undefined;
    /**
     * Device round 1: raw typing (the composer's ⌨, or the tray's Keys). The shell swaps the
     * composer for the key bar and puts the caret on the pane's terminal inside the tap.
     */
    readonly onKeys?: (() => void) | undefined;
    /**
     * Device round 1: the pane is in RAW mode (`typing-mode.ts`). The dock steps aside altogether,
     * the composer and the tray with it: the key bar answers a menu with arrows and Enter, and the
     * tray is back when Done returns to the composer while the prompt still waits.
     */
    readonly raw?: boolean | undefined;
    /** Phase 2 Chat (§5.4): the composer's sends as they start and settle, for the chat's bubbles. */
    readonly onSendStart?: ((send: PhoneComposerSending) => void) | undefined;
    readonly onSendSettled?: ((send: PhoneComposerSending, ok: boolean) => void) | undefined;
    /**
     * Phase 2 Chat (§5.4): how far the prompt tray rises above the dock's own top edge, in px, as
     * it changes (0 when no tray is up). The tray is drawn over the content box, so Chat leaves that
     * much room at its end and the pending card sits just above the tray.
     */
    readonly onTrayCover?: ((px: number) => void) | undefined;
    /** The host's name, for the line under a message's photos (§5.5, mockup 07). */
    readonly hostName?: string | undefined;
}

export function PhoneDock(props: PhoneDockProps): ReactElement | null {
    const { pane, runtime, hostKey, waitingKey } = props;
    const terminal = pane !== null && pane.type === 'shell' && runtime !== null && hostKey !== null;

    const [focused, setFocused] = useState(false);
    const focusedRef = useRef(false);
    const report = useRef(props.onComposerFocusChange);
    report.current = props.onComposerFocusChange;
    const setComposerFocus = (next: boolean): void => {
        if (focusedRef.current === next) return;
        focusedRef.current = next;
        setFocused(next);
        report.current?.(next);
    };

    /*
     * "Tell Claude what to do" was tapped for this wait: the composer is on, holding its Send,
     * until the answer has settled. That is through the prompt's re-read too: a re-read shows the
     * OLD prompt while it reads (`prompt-capture.ts` keeps it so the buttons do not flicker), and
     * a tray flashing back for that moment would take the composer's focus and drop the keyboard.
     */
    const [tell, setTell] = useState<string | null>(null);
    const entry = props.prompt;
    // A re-read that carries a notice is the answer having been REFUSED (the screen moved): the
    // menu may well still be up, so the hand-off ends and the tray comes back.
    const tellLive = tell !== null && tell === waitingKey && (entry?.sending === true || (entry?.state === 'reading' && entry.notice === null));
    // Spent once the answer has settled (it was live and is not now), or when the wait is another.
    const tellWasLive = useRef(false);
    useEffect(() => {
        if (tellLive) {
            tellWasLive.current = true;
            return;
        }
        if (tell !== null && (tellWasLive.current || tell !== waitingKey)) {
            tellWasLive.current = false;
            setTell(null);
        }
    }, [tell, tellLive, waitingKey]);

    const target = useMemo(
        () => (waitingKey === null || runtime === null || pane === null ? null : { key: waitingKey, runtime, paneID: pane.id }),
        [waitingKey, runtime, pane?.id]
    );
    const choices = entry?.prompt?.choices.length ?? 0;
    // An answer that got no reply at all: nothing is offered again for this wait, the composer
    // included, because the menu may still be up.
    const answerLost = entry?.state === 'failed' && entry.notice !== null;
    const showTray = terminal && target !== null && entry !== undefined && (choices > 0 || answerLost) && !tellLive;
    /*
     * While the pane waits, the composer may send only once its screen has been READ and is not a
     * menu: before the first reading lands (a saved draft could otherwise go at once), while it is
     * read again, and after a reading failed, the screen may be a permission menu, where a pasted
     * digit or the Enter after it answers. The field stays usable; Send waits.
     */
    const screenUnknown = target !== null && !showTray && !tellLive && (entry === undefined || entry.state !== 'ready');
    const hold = tellLive
        ? `Waiting for ${agentName(composerAgent(pane?.agentKind ?? null))} to leave the prompt…`
        : screenUnknown
          ? entry?.state === 'failed'
              ? "Couldn't read the screen, so nothing is sent from here. Type into the terminal with ⌨."
              : 'Reading the screen before anything is sent…'
          : null;

    // The composer's height while it is on screen, held while the tray covers it (see the header).
    const composerBox = useRef<HTMLDivElement | null>(null);
    const dockBox = useRef<HTMLDivElement | null>(null);
    const trayBox = useRef<HTMLDivElement | null>(null);
    const coverReport = useRef(props.onTrayCover);
    coverReport.current = props.onTrayCover;
    const lastCover = useRef(0);
    const heldHeight = useRef<number | null>(null);
    useLayoutEffect(() => {
        if (!showTray && composerBox.current !== null) heldHeight.current = composerBox.current.offsetHeight;
    });

    /*
     * Phase 2 Chat: how far the tray rises over the content box. Measured after every layout and
     * whenever the tray's own size changes (its answers wrap, "Sent" replaces the buttons), and
     * told only when it moves, so Chat's room under its pending card follows the tray exactly.
     */
    useLayoutEffect(() => {
        const measure = (): void => {
            const tray = trayBox.current;
            const dock = dockBox.current;
            const cover = tray === null || dock === null ? 0 : Math.max(0, Math.round(tray.getBoundingClientRect().height - dock.getBoundingClientRect().height));
            if (cover === lastCover.current) return;
            lastCover.current = cover;
            coverReport.current?.(cover);
        };
        measure();
        const Observer = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
        const tray = trayBox.current;
        if (Observer === undefined || tray === null) return;
        const observer = new Observer(measure);
        observer.observe(tray);
        return () => observer.disconnect();
    });
    // Gone with the dock: nothing covers the content any more.
    useEffect(
        () => () => {
            if (lastCover.current !== 0) coverReport.current?.(0);
            lastCover.current = 0;
        },
        []
    );

    // A tray rising over a focused composer takes the focus away: say so, since an element made
    // inert loses focus without a blur.
    useLayoutEffect(() => {
        if (!showTray || !focusedRef.current) return;
        const active = document.activeElement;
        if (active instanceof HTMLElement && composerBox.current?.contains(active)) active.blur();
        setComposerFocus(false);
    });

    // A pane change (or the dock going) drops the field without a blur too.
    const paneKey = `${hostKey ?? ''}/${pane?.id ?? ''}`;
    useEffect(() => () => setComposerFocus(false), [paneKey]);
    // …and so does raw mode taking the composer away (a removed field may raise no blur).
    useLayoutEffect(() => {
        if (props.raw === true) setComposerFocus(false);
    }, [props.raw]);

    const autoFocus = (props.autoFocusComposer === true && !showTray) || tellLive;
    const autoFocusDone = useRef(props.onAutoFocusComposerDone);
    autoFocusDone.current = props.onAutoFocusComposerDone;
    useEffect(() => {
        // After the composer's own effect, which is the one that focuses (children run first).
        if (props.autoFocusComposer === true) autoFocusDone.current?.();
    }, [props.autoFocusComposer]);

    if (!terminal) return null;
    // Raw typing: the key bar is the dock (device round 1).
    if (props.raw === true) return null;
    // Under a keyboard that shrank the window for the TERMINAL, the dock steps aside with the
    // toolbar; under one that is the composer's own, it is what the keyboard is for.
    if (props.keyboardUp && !focused && !tellLive) return null;

    const agent = composerAgent(pane.agentKind);
    const name = agentName(agent);
    const asker = agent === null ? 'The shell' : name;
    const place = grantPlace(pane.workingDirectory, props.home, props.workspaceName ?? null);

    return (
        <div ref={dockBox} data-testid="phone-dock" {...{ [TOAST_FLOOR_ATTR]: '' }} data-dock={showTray ? 'tray' : 'composer'} data-status-kind={props.status} data-view={props.viewMode} className="relative shrink-0">
            <div
                ref={composerBox}
                data-testid="phone-dock-composer"
                inert={showTray}
                aria-hidden={showTray ? true : undefined}
                style={showTray ? { visibility: 'hidden', height: heldHeight.current ?? undefined, overflow: 'hidden' } : undefined}
            >
                <PhoneComposer
                    runtime={runtime}
                    hostKey={hostKey}
                    paneID={pane.id}
                    autoFocus={autoFocus}
                    holdSend={hold}
                    onFocusChange={setComposerFocus}
                    accessory={props.softKeyboard ?? true}
                    onKeys={props.onKeys}
                    onSendStart={props.onSendStart}
                    onSendSettled={props.onSendSettled}
                    hostName={props.hostName}
                />
            </div>
            {showTray && target !== null && entry !== undefined ? (
                <div ref={trayBox} className="absolute right-0 bottom-0 left-0 z-20">
                    {/* Keyed by the wait: an armed grant or a chosen answer never carries to another pane. */}
                    <PhoneTray key={target.key} target={target} entry={entry} asker={asker} place={place} onTell={() => setTell(target.key)} onKeys={props.onKeys} />
                </div>
            ) : null}
        </div>
    );
}
