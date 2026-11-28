/**
 * #472: whether a plain browser tab's window has focus, the signal `./activation.ts` ▸
 * `reportedWindowFocus` reports to the daemon outside the Electron shell (inside it the OS window
 * focus arrives as `shell-activation`, and this is not used).
 *
 * `focus` / `blur` on the window, read back through `document.hasFocus()`. The read is deferred one
 * task after a `blur`, because during the event the next focus owner is not settled yet. The one
 * case that needs more is focus moving into a frame of this page (a plugin view's iframe): the
 * page hears `blur`, but `hasFocus()` is still true, because the focused frame is inside it, and
 * the user has not left. When they then leave the app the page hears nothing more, since it
 * already blurred, so while focus sits in a frame `hasFocus()` is polled until it turns false or
 * the page's own `focus` comes back. Visibility changes are read back too.
 */

export interface FocusWindowLike {
    addEventListener(type: 'focus' | 'blur', listener: () => void): void;
    removeEventListener(type: 'focus' | 'blur', listener: () => void): void;
}

export interface FocusDocumentLike {
    hasFocus(): boolean;
    addEventListener(type: 'visibilitychange', listener: () => void): void;
    removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/** How often focus inside one of the page's frames is checked for the user having left. */
export const FRAME_FOCUS_POLL_MS = 1000;

export interface WatchDocumentFocusOptions {
    readonly pollMs?: number | undefined;
    readonly setTimeout?: ((callback: () => void, ms: number) => unknown) | undefined;
    readonly clearTimeout?: ((handle: unknown) => void) | undefined;
    readonly setInterval?: ((callback: () => void, ms: number) => unknown) | undefined;
    readonly clearInterval?: ((handle: unknown) => void) | undefined;
}

/** Report the window's focus now and on every change. Returns the unsubscribe. */
export function watchDocumentFocus(
    win: FocusWindowLike,
    doc: FocusDocumentLike,
    onChange: (focused: boolean) => void,
    options: WatchDocumentFocusOptions = {}
): () => void {
    const later = options.setTimeout ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
    const cancel = options.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    const every = options.setInterval ?? ((callback: () => void, ms: number) => setInterval(callback, ms));
    const stop = options.clearInterval ?? ((handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>));
    const pollMs = options.pollMs ?? FRAME_FOCUS_POLL_MS;
    let settle: unknown = null;
    let poll: unknown = null;

    const stopPolling = (): void => {
        if (poll !== null) stop(poll);
        poll = null;
    };
    const afterBlur = (): void => {
        settle = null;
        const focused = doc.hasFocus();
        onChange(focused);
        // Still focused after a blur: the focus went into one of this page's frames.
        if (!focused || poll !== null) return;
        poll = every(() => {
            if (doc.hasFocus()) return;
            stopPolling();
            onChange(false);
        }, pollMs);
    };
    const onFocus = (): void => {
        if (settle !== null) cancel(settle);
        settle = null;
        stopPolling();
        onChange(true);
    };
    const onBlur = (): void => {
        if (settle !== null) cancel(settle);
        settle = later(afterBlur, 0);
    };
    const onVisibility = (): void => onChange(doc.hasFocus());

    win.addEventListener('focus', onFocus);
    win.addEventListener('blur', onBlur);
    doc.addEventListener('visibilitychange', onVisibility);
    onChange(doc.hasFocus());
    return () => {
        win.removeEventListener('focus', onFocus);
        win.removeEventListener('blur', onBlur);
        doc.removeEventListener('visibilitychange', onVisibility);
        if (settle !== null) cancel(settle);
        settle = null;
        stopPolling();
    };
}
