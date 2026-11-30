/**
 * Is a hardware keyboard in use on this phone? (Phone UI rebuild B3, DESIGN.md §4.1.)
 *
 * **Owner-directed divergence from the shipped Swift app**, like every phone rule in this program
 * (`chrome/form-factor.ts` says so once for all of it).
 *
 * The key bar is there for the keys a SOFTWARE keyboard lacks. A person who has paired a keyboard
 * (an iPad-style folio on a phone, a Bluetooth keyboard on an Android) has Esc, Ctrl and the arrows
 * under their fingers, and the bar is 50 px of terminal they do not get back. So the bar steps
 * aside while a hardware keyboard is in use, and comes back the moment a software one is.
 *
 * ## How it is detected
 *
 * There is no API that says "a keyboard is attached" (`navigator.keyboard` is Chromium-only and
 * says nothing about attachment), and `maxTouchPoints` is no signal at all (Zellij #5890). What a
 * page CAN see is the shape of a key event, and the two kinds of keyboard produce different ones
 * (measured for the software side on the owner's Android in device round 2, `KeyBar.tsx`'s header):
 *
 *   - a software keyboard's letter arrives as `keyCode` 229 with an EMPTY `code` on Android
 *     (the letter itself comes in a later `beforeinput`), and with an empty `code` on iOS;
 *   - a hardware keyboard's letter arrives with its physical key in `code` (`KeyA`, `Digit7`),
 *     the same event a desktop gets.
 *
 * So {@link isPhysicalKeyEvent} answers yes for a TRUSTED keydown (the bar's own synthesized keys
 * are untrusted and never count) whose `code` names a letter, a digit or the space bar, and that is
 * not part of an IME composition. Letters, digits and space only, on purpose: a software keyboard's
 * Backspace was measured arriving WITH a `code` (its textarea is empty, so Chrome sends a genuine
 * key event for it), and a few software keyboards send real key events for Enter or the arrows, so
 * those keys prove nothing either way.
 *
 * ## When it stops being in use
 *
 * When a software keyboard shows up: C7's `data-keyboard-viewport` reads anything but `none`
 * (a software keyboard is measurably taking space), or a software keystroke arrives (`keyCode` 229,
 * or an empty `code`). A person who unpairs their keyboard and taps the terminal gets the software
 * keyboard and, with it, the bar.
 *
 * And a hardware key event that arrives while a software keyboard is measurably up does not hide
 * the bar: a person with both is using the software one.
 */

import { readKeyboardViewportMode, watchKeyboardViewportMode } from '../chrome/keyboard-viewport';

/** The key-event fields the detector reads. Structural, so a test can pass a plain object. */
export interface KeyEventLike {
    readonly isTrusted: boolean;
    readonly code: string;
    readonly keyCode: number;
    readonly isComposing: boolean;
}

/** A keydown only a hardware keyboard produces. See the header for the rule and its reasons. */
export function isPhysicalKeyEvent(event: KeyEventLike): boolean {
    if (!event.isTrusted || event.isComposing || event.keyCode === 229) return false;
    return /^(Key[A-Z]|Digit[0-9]|Space)$/.test(event.code);
}

/** A keydown only a software keyboard produces: the placeholder, or a key with no physical position. */
export function isSoftKeyEvent(event: KeyEventLike): boolean {
    if (!event.isTrusted) return false;
    return event.keyCode === 229 || event.code === '';
}

export interface HardwareKeyboardWatch {
    /** Whether a hardware keyboard is in use right now. */
    readonly active: () => boolean;
    readonly dispose: () => void;
}

/**
 * Watch `doc` for the signals above and call `onChange` when the answer flips.
 *
 * `isPhysical` and `isSoft` are seams for jsdom, whose events are never trusted.
 */
export function watchHardwareKeyboard(
    doc: Document,
    onChange: (active: boolean) => void,
    seams: { readonly isPhysical?: (event: KeyboardEvent) => boolean; readonly isSoft?: (event: KeyboardEvent) => boolean } = {}
): HardwareKeyboardWatch {
    const isPhysical = seams.isPhysical ?? isPhysicalKeyEvent;
    const isSoft = seams.isSoft ?? isSoftKeyEvent;
    let active = false;
    const set = (next: boolean): void => {
        if (next === active) return;
        active = next;
        onChange(next);
    };
    const softKeyboardUp = (): boolean => {
        const mode = readKeyboardViewportMode(doc);
        return mode !== null && mode !== 'none';
    };
    const onKeyDown = (event: KeyboardEvent): void => {
        if (isPhysical(event)) {
            if (!softKeyboardUp()) set(true);
            return;
        }
        if (isSoft(event)) set(false);
    };
    const view = doc.defaultView;
    // Capture on the window: the first place a key event goes, so nothing below can hide it. The
    // listener only reads the event; it never cancels or stops one.
    view?.addEventListener('keydown', onKeyDown, true);
    const stopWatchingViewport = watchKeyboardViewportMode(doc, () => {
        if (softKeyboardUp()) set(false);
    });
    return {
        active: () => active,
        dispose: () => {
            view?.removeEventListener('keydown', onKeyDown, true);
            stopWatchingViewport();
        }
    };
}
