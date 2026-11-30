/**
 * Is a hardware keyboard in use on this phone? (Phone UI rebuild B3, DESIGN.md §4.1.)
 *
 * **Owner-directed divergence from the shipped Swift app**, like every phone rule in this program
 * (`chrome/form-factor.ts` says so once for all of it).
 *
 * The key bar is there for the keys a SOFTWARE keyboard lacks. A person who has paired a keyboard
 * (a Bluetooth keyboard on an Android, a keyboard case on an iPhone) has Esc, Ctrl and the arrows
 * under their fingers, and the bar is 50 px of terminal they do not get back. So the bar steps
 * aside while a hardware keyboard is in use, and comes back the moment a software one is.
 *
 * ## How it is detected
 *
 * There is no API that says "a keyboard is attached" (`navigator.keyboard` is Chromium-only and
 * says nothing about attachment), and `maxTouchPoints` is no signal at all (Zellij #5890). What a
 * page CAN see is a key event, and the signal is the one key event a phone's software keyboard
 * never raises: **a modifier key pressed on its own** - a trusted `keydown` whose `key` is Shift,
 * Control, Alt or Meta and whose `code` names the physical key (`ShiftLeft`, `ControlRight`,
 * `MetaLeft`). A software keyboard's Shift is internal to the keyboard (the letter arrives
 * already capitalised, measured on the owner's Android as a keyCode 229 placeholder and a
 * `beforeinput`; see `KeyBar.tsx`'s header), and it has no Ctrl, Alt or Cmd at all. A hardware
 * keyboard raises one the first time the person types a capital, a `|`, a `~`, or any chord.
 *
 * Why not "a letter that arrives with its physical key in `code`", which a hardware keyboard also
 * does and a soft one does not? Because it is not the only thing that does: the UI audit's phone
 * lane types its commands as trusted CDP key events with a real `code` (`cdp.mjs`
 * `typedKeyEvents`), which is a desktop keyboard by construction, and a rule that read those as a
 * paired keyboard would take the bar away in the middle of every step that types and then taps a
 * key. A bare modifier is never sent by the harness's typing, by a phone's software keyboard or by
 * this bar (whose keys are synthesized, so untrusted), and is sent by every hardware keyboard.
 *
 * The cost, stated: a person typing only lowercase letters, digits and spaces on a paired keyboard
 * keeps the bar until their first Shift, Ctrl, Alt or Cmd. In a terminal that is rarely more than
 * a few keys (`|`, `~`, `_`, `"`, `>` and a capital all take a Shift).
 *
 * ## When it stops being in use
 *
 * When a software keyboard shows up: C7's `data-keyboard-viewport` reads anything but `none` (a
 * software keyboard is measurably taking space), or a software keystroke arrives (`keyCode` 229,
 * or an empty `code`). A person who unpairs their keyboard and taps the terminal gets the software
 * keyboard and, with it, the bar.
 *
 * And a modifier pressed while a software keyboard is measurably up does not hide the bar: a
 * person with both is using the software one.
 */

import { readKeyboardViewportMode, watchKeyboardViewportMode } from '../chrome/keyboard-viewport';

/** The key-event fields the detector reads. Structural, so a test can pass a plain object. */
export interface KeyEventLike {
    readonly isTrusted: boolean;
    readonly key: string;
    readonly code: string;
    readonly keyCode: number;
    readonly isComposing: boolean;
}

/** The modifier keys, by `key`, and the physical keys they come from, by `code`. */
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph']);
const MODIFIER_CODE = /^(Shift|Control|Alt|Meta|OS)(Left|Right)$/;

/** A keydown only a hardware keyboard produces: a modifier, on its own. See the header. */
export function isPhysicalKeyEvent(event: KeyEventLike): boolean {
    if (!event.isTrusted || event.isComposing || event.keyCode === 229) return false;
    return MODIFIER_KEYS.has(event.key) && MODIFIER_CODE.test(event.code);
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
