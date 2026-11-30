/**
 * Room above the software keyboard, for the two phone surfaces whose field sits at the BOTTOM of
 * the screen: Search (its field) and New (its chips and Start).
 *
 * iOS raises its keyboard OVER an unchanged window (it ignores `interactive-widget`), so a field
 * pinned to the window's bottom edge would be under it. The visual viewport says how much of the
 * window the keyboard covers (`readSoftKeyboardInset`: the layout viewport's height less the
 * visual viewport's height and its scroll), and these surfaces pad their bottom by exactly that,
 * so the field rides the keyboard. Under Chrome's `resizes-content` the window itself shrinks, the
 * inset stays zero and nothing is padded.
 *
 * The home indicator's inset is under the keyboard while the keyboard is up, so a surface that
 * already pads by the safe area takes it back off (`useSafeAreaBottomPx`).
 */

import { useLayoutEffect, useState } from 'react';

import { defaultFormFactorWindow, useSoftKeyboardInset, type FormFactorWindow } from '../../chrome/form-factor';

/** The keyboard's height over the window, in CSS px; zero when there is none. */
export function useKeyboardInset(win: FormFactorWindow | undefined): number {
    return useSoftKeyboardInset(win ?? defaultFormFactorWindow());
}

/** `env(safe-area-inset-bottom)` in CSS px, measured once with a probe (zero off a notched phone). */
export function useSafeAreaBottomPx(): number {
    const [px, setPx] = useState(0);
    useLayoutEffect(() => {
        if (typeof document === 'undefined' || document.body === null) return;
        const probe = document.createElement('div');
        probe.setAttribute('aria-hidden', 'true');
        probe.style.cssText = 'position:fixed;left:0;bottom:0;width:0;visibility:hidden;pointer-events:none;height:env(safe-area-inset-bottom)';
        document.body.appendChild(probe);
        const measured = probe.getBoundingClientRect().height;
        probe.remove();
        if (Number.isFinite(measured) && measured > 0) setPx(measured);
    }, []);
    return px;
}
