/**
 * ⌨ from Chat raises the keyboard on iOS (phase 2, T8; T5 flagged it).
 *
 * The composer's ⌨ (and the tray's Keys) is raw mode: the caret goes to the terminal's engine
 * INSIDE THE TAP, because iOS raises a software keyboard only for a focus made inside a user
 * gesture. From the terminal that works: the engine is mounted and its textarea is there to take
 * the caret. From Chat it cannot: Chat mounts no terminal at all (C6), so the tap that asks for raw
 * keys mounts the pane's renderer, and the engine's textarea arrives a moment later (the WASM
 * engine opens asynchronously), outside the gesture. Android raises its keyboard for that late
 * focus; iOS does not.
 *
 * The cure is the usual one for a web view: a hidden text field of the shell's own takes the caret
 * inside the tap (so iOS raises the keyboard for it), and hands the caret to the engine's textarea
 * as soon as the pane's renderer registers (`terminal/pane-registry.ts`). iOS keeps a keyboard up
 * while focus moves from one text field to another, so the keyboard stays and the engine has it.
 * Anything typed into the field meanwhile follows into the pane as a paste, so no key is lost.
 * If no engine comes within a few seconds (the pane went, the link dropped), the field lets go and
 * the keyboard goes down with it, as a tap that did nothing would leave it.
 *
 * Nothing here runs on the terminal's own way in, where the engine is already there: `handOff`
 * is only asked when the tap found no engine to focus.
 */

import { useCallback, useEffect, useMemo, useRef, type ReactElement, type RefObject } from 'react';

import { paneHandle, subscribeTerminalPanes } from '../../terminal';

/** How long the field waits for the engine before letting go. */
export const KEYBOARD_PROXY_WAIT_MS = 4000;

/** The engine's own text input inside a pane's root, once its renderer has opened. */
function engineTextarea(paneID: string): HTMLTextAreaElement | null {
    return paneHandle(paneID)?.root()?.querySelector('textarea') ?? null;
}

export interface KeyboardProxy {
    readonly ref: RefObject<HTMLTextAreaElement | null>;
    /**
     * Raise the keyboard for `paneID` from inside a tap: the engine's input when it is there, else
     * the hidden field now and the engine's input as soon as it comes. True when it went straight
     * to the engine.
     */
    raise(paneID: string): boolean;
    /** Let go of a hand-off still waiting (raw keys ended, another pane). */
    cancel(): void;
}

export function useKeyboardProxy(waitMs: number = KEYBOARD_PROXY_WAIT_MS): KeyboardProxy {
    const ref = useRef<HTMLTextAreaElement | null>(null);
    const waiting = useRef<{ readonly paneID: string; readonly timer: ReturnType<typeof setTimeout> } | null>(null);

    const finish = useCallback((): void => {
        const held = waiting.current;
        if (held === null) return;
        clearTimeout(held.timer);
        waiting.current = null;
    }, []);

    const handOff = useCallback((): void => {
        const held = waiting.current;
        if (held === null) return;
        const handle = paneHandle(held.paneID);
        if (handle === null || engineTextarea(held.paneID) === null) return;
        finish();
        const field = ref.current;
        const typed = field?.value ?? '';
        if (field !== null) field.value = '';
        handle.showKeyboard();
        if (typed !== '') handle.pasteText(typed);
    }, [finish]);

    const cancel = useCallback((): void => {
        if (waiting.current === null) return;
        finish();
        const field = ref.current;
        if (field !== null && field.ownerDocument.activeElement === field) field.blur();
    }, [finish]);

    const raise = useCallback(
        (paneID: string): boolean => {
            finish();
            const handle = paneHandle(paneID);
            if (handle !== null && engineTextarea(paneID) !== null) {
                handle.showKeyboard();
                return true;
            }
            ref.current?.focus({ preventScroll: true });
            waiting.current = {
                paneID,
                timer: setTimeout(() => {
                    // A last look, then let go: a field holding a keyboard for nothing is worse. A
                    // renderer that opened no textarea of its own gets the plain request.
                    handOff();
                    if (waiting.current !== null) paneHandle(paneID)?.showKeyboard();
                    cancel();
                }, waitMs)
            };
            return false;
        },
        [finish, handOff, cancel, waitMs]
    );

    // The engine's renderer registers its handle once it is live; a short poll covers a textarea
    // that opens a frame after that.
    useEffect(() => {
        const off = subscribeTerminalPanes(handOff);
        const poll = setInterval(() => {
            if (waiting.current !== null) handOff();
        }, 100);
        return () => {
            off();
            clearInterval(poll);
            finish();
        };
    }, [handOff, finish]);

    return useMemo(() => ({ ref, raise, cancel }), [raise, cancel]);
}

/**
 * The hidden field: a text input the page can focus inside a tap, invisible and out of the way. 16
 * px so iOS does not zoom the page in for it; no autocorrect, so a word typed before the hand-off
 * arrives as typed.
 */
export function KeyboardProxyField(props: { readonly proxy: KeyboardProxy }): ReactElement {
    return (
        <textarea
            ref={props.proxy.ref}
            aria-hidden
            tabIndex={-1}
            data-testid="phone-keyboard-proxy"
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            className="pointer-events-none fixed bottom-0 left-0 h-px w-px resize-none border-0 p-0 opacity-0"
            style={{ fontSize: 16, caretColor: 'transparent' }}
        />
    );
}
