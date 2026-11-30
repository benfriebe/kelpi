/**
 * Whether a tap on a phone's terminal may take the caret (device round 1, the owner's "Composer
 * only, Keys toggle"; `phone/session/typing-mode.ts` holds the mode and the rule).
 *
 * **Owner-directed divergence from the shipped Swift app**, like every phone rule in this program
 * (there is no Swift phone UI; `chrome/form-factor.ts` says so once for all of it).
 *
 * The phone shell marks the session's content box with {@link PHONE_TYPING_ATTR}: `compose` while
 * the shown pane is typed into through the composer, `raw` after its ⌨. A terminal inside a
 * `compose` box takes no caret: not from a plain tap (the engine's own `touchend` focus is
 * consumed), not from its engine opening (the §N35 grab is undone), and not from C9's hand-over.
 * Scrolling, selection, the Copy pill, the pinch and a tap reported as a click to a TUI that asked
 * for the mouse are untouched. Outside a marked box (the layout grid, a desktop window) nothing
 * changes.
 *
 * A DOM attribute rather than a registry because the answer is about WHERE the pane is drawn: the
 * same body is moved between one pane and the grid (B8), and the grid has no composer.
 */

/** On the phone session's content box: `compose` or `raw`. */
export const PHONE_TYPING_ATTR = 'data-phone-typing';

/** True when `element` sits in a phone session that types through its composer. */
export function phoneComposeOnly(element: Element | null): boolean {
    return element?.closest(`[${PHONE_TYPING_ATTR}="compose"]`) != null;
}

/** True when `element` sits in a phone session in RAW mode: a tap types, and raises the keyboard. */
export function phoneRawTyping(element: Element | null): boolean {
    return element?.closest(`[${PHONE_TYPING_ATTR}="raw"]`) != null;
}
