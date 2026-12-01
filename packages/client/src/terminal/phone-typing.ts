/**
 * What a tap on a phone's terminal does with the caret (device round 1, the owner's "Composer only,
 * Keys toggle", and his 2026-12-01 answer to what a tap should do in it: "Switch to raw keys";
 * `phone/session/typing-mode.ts` holds the mode).
 *
 * **Owner-directed divergence from the shipped Swift app**, like every phone rule in this program
 * (there is no Swift phone UI; `chrome/form-factor.ts` says so once for all of it).
 *
 * The phone shell marks the session's content box with {@link PHONE_TYPING_ATTR}: `compose` while
 * the shown pane is typed into through the composer, `raw` after its ⌨. Outside a marked box (the
 * layout grid, a desktop window) nothing here applies.
 *
 * ## A tap is how a person asks to type, in both modes
 *
 *   - **compose**: a plain tap on the terminal does what the composer's ⌨ does. The pane asks the
 *     shell for raw mode with {@link requestPhoneTyping}; the shell commits it (remembered per
 *     pane, as ⌨'s is) and puts the caret on the engine INSIDE the tap, which is the only way an
 *     Android or iOS keyboard comes up for it. The engine's own `touchend` focus never sees the tap
 *     (it would take the caret without the mode), the engine's grab as it opens is still undone,
 *     and C9's hand-over still does not fire: only the tap asks.
 *   - **raw**: a tap types into a terminal whose keyboard is up, and brings back a keyboard the
 *     person put away (Android's back leaves the textarea holding the caret with no keyboard, so
 *     it is let go and taken again inside the tap; after the bar's Hide the engine's own
 *     `touchend` focus does it).
 *
 * ## What is never a tap
 *
 * The owner, 2026-12-01, raw mode with the keyboard put away: *"after any time you scroll it brings
 * back the keyboard"*. Every one of these is answered by the gesture machine before a tap is ever
 * considered (`touch-scroll.ts`), and none of them switches a mode or raises a keyboard: a drag
 * past the slop, its momentum, the touch that STOPS a fling (the one that did it: it used to end
 * as a tap), a long press and its selection, a double tap's word, the pinch, and a tap reported as
 * a click to a TUI that asked for the mouse (the application asked; the click is its).
 *
 * The one gesture that cannot be told from a tap when it lands is a double tap's FIRST half: a
 * tap is a tap the moment it lifts, and waiting 300 ms to find out would put the focus outside the
 * gesture, where no phone raises a keyboard. So the first tap acts, and the second, which selects
 * the word, puts back what it did (compose again, or the keyboard down again): the end state of a
 * double tap is the word on the Copy pill and the mode it started in.
 *
 * A DOM attribute and a DOM event rather than a registry because the answer is about WHERE the
 * pane is drawn: the same body is moved between one pane and the grid (B8), and the grid has no
 * composer.
 */

/** On the phone session's content box: `compose` or `raw`. */
export const PHONE_TYPING_ATTR = 'data-phone-typing';

/** True when `element` sits in a phone session that types through its composer. */
export function phoneComposeOnly(element: Element | null): boolean {
    return element?.closest(`[${PHONE_TYPING_ATTR}="compose"]`) != null;
}

/** True when `element` sits in a phone session in RAW mode: keys go straight to the terminal. */
export function phoneRawTyping(element: Element | null): boolean {
    return element?.closest(`[${PHONE_TYPING_ATTR}="raw"]`) != null;
}

/**
 * The event a terminal raises on itself to ask the phone shell for a typing mode. It bubbles to the
 * content box, where `PhoneShell` answers it (and cancels it, to say it did).
 */
export const PHONE_TYPING_REQUEST_EVENT = 'kelpi:phone-typing-request';

export interface PhoneTypingRequestDetail {
    /** `raw`: as the composer's ⌨. `compose`: as the key bar's Done. */
    readonly mode: 'raw' | 'compose';
}

/**
 * Ask the shell around `from` for a typing mode. True when a shell took the request.
 *
 * Synchronous on purpose: `dispatchEvent` runs the shell's listener before it returns, so the
 * focus the shell makes for raw mode lands inside the caller's gesture, which is what raises a
 * phone's keyboard.
 */
export function requestPhoneTyping(from: Element, mode: PhoneTypingRequestDetail['mode']): boolean {
    const view = from.ownerDocument.defaultView;
    if (view === null) return false;
    const event = new view.CustomEvent<PhoneTypingRequestDetail>(PHONE_TYPING_REQUEST_EVENT, {
        bubbles: true,
        cancelable: true,
        detail: { mode }
    });
    from.dispatchEvent(event);
    return event.defaultPrevented;
}
