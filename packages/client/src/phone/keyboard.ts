/**
 * The keyboard and the session's bottom chrome (the dock and the toolbar, which sit below
 * the content row).
 *
 * A keyboard reaches the page in one of two ways, and the shell answers each differently:
 *
 *   - as an INSET (iOS, and Chrome's default): the visual viewport is shorter than the layout one,
 *     the keyboard rises over the bottom of an unchanged window, and the chrome is simply under it.
 *     The key bar pads the content row by the part of the keyboard ABOVE the chrome
 *     (`PhoneKeyBar`'s `belowPx`), so nothing moves but the row's bottom edge and the bar sits on
 *     the keyboard. Nothing here is needed for that;
 *   - as a SHORTER WINDOW, under `interactive-widget=resizes-content` (`index.html`, Chrome on
 *     Android): the layout viewport shrinks with the keyboard, the inset stays zero, and the chrome
 *     would ride up above the keyboard and take 120 px of a terminal the person is typing into.
 *     The browser is resizing the whole layout at that moment anyway, so the shell takes the chrome
 *     away in the same change and puts it back when the window grows again.
 *
 * The second is read as the window losing a keyboard's worth of height against the tallest it has
 * been at this width, so a rotation (a new width) starts a new baseline rather than reading as a
 * keyboard.
 */

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { readSoftKeyboardInset, watchSoftKeyboardInset, type FormFactorWindow } from '../chrome/form-factor';
import { watchSoftKeyboardMotion } from '../terminal';

/** Less than this is a browser toolbar sliding, not a keyboard. */
const KEYBOARD_MIN_PX = 120;

/** True while a keyboard has shrunk the WINDOW (resizes-content), not just the visual viewport. */
export function useWindowKeyboard(win: FormFactorWindow, enabled: boolean): boolean {
    const [up, setUp] = useState(false);

    useEffect(() => {
        if (!enabled) {
            setUp(false);
            return;
        }
        let width = win.innerWidth;
        let tallest = win.innerHeight;
        const read = (): void => {
            if (win.innerWidth !== width) {
                width = win.innerWidth;
                tallest = win.innerHeight;
            }
            tallest = Math.max(tallest, win.innerHeight);
            setUp(tallest - win.innerHeight >= KEYBOARD_MIN_PX);
        };
        const motion = watchSoftKeyboardMotion(win, { onMove: read, onSettle: read });
        read();
        return () => motion.dispose();
    }, [win, enabled]);

    return up;
}

/**
 * True while a keyboard covers the bottom of an UNCHANGED window (iOS, which ignores
 * `interactive-widget`, and Chrome's `resizes-visual`): the visual viewport's inset
 * (`readSoftKeyboardInset`) is at least a keyboard's worth. A boolean snapshot, so the caller
 * re-renders when the keyboard comes or goes, not on every frame of its animation.
 */
export function useInsetKeyboard(win: FormFactorWindow, enabled: boolean): boolean {
    const subscribe = useCallback((onChange: () => void) => (enabled ? watchSoftKeyboardInset(win, onChange) : () => undefined), [win, enabled]);
    return useSyncExternalStore(
        subscribe,
        () => enabled && readSoftKeyboardInset(win) >= KEYBOARD_MIN_PX,
        () => false
    );
}

/**
 * Device round 1: is a SOFTWARE keyboard actually up, however it reached the page? Either it shrank
 * the window (`useWindowKeyboard`, Android's `resizes-content`, passed in because the shell reads
 * it anyway) or it covers an unchanged one (`useInsetKeyboard`, iOS).
 *
 * Focus alone says nothing about the keyboard: Android's back puts the keyboard away and leaves the
 * composer focused. So the session steps its toolbar aside for a field in its chrome, and the
 * composer shows its accessory row, only while this is true, and the shell lets go of a field whose
 * keyboard went away (`PhoneShell.tsx`).
 */
export function useSoftKeyboardUp(win: FormFactorWindow, windowKeyboard: boolean): boolean {
    const inset = useInsetKeyboard(win, true);
    return windowKeyboard || inset;
}
