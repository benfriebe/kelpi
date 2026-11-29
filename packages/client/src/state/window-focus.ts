/**
 * #472: whether a plain browser tab's window has focus, the signal `./activation.ts` ▸
 * `reportedWindowFocus` reports to the daemon outside the Electron shell (inside it the OS window
 * focus arrives as `shell-activation`, and this is not used).
 *
 * `focus` / `blur` on the window, read back through `document.hasFocus()`. The read is deferred one
 * task after a `blur`, because during the event the next focus owner is not settled yet. Events
 * alone are not enough once focus moves into a frame of this page (a plugin view's iframe): the
 * page hears `blur` but `hasFocus()` stays true, and from then on the page hears nothing, neither
 * when the user leaves the app from inside the frame nor when they come back straight into it.
 * So between the page's own `blur` and its next `focus`, while the page is visible, `hasFocus()` is
 * polled. Hidden, the poll stops (the visibility report says enough), and it starts again when the
 * page is shown. Only changes are reported.
 */

export interface FocusWindowLike {
    addEventListener(type: 'focus' | 'blur', listener: () => void): void;
    removeEventListener(type: 'focus' | 'blur', listener: () => void): void;
}

export interface FocusDocumentLike {
    hasFocus(): boolean;
    /** Absent reads as visible. */
    readonly visibilityState?: string | undefined;
    addEventListener(type: 'visibilitychange', listener: () => void): void;
    removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/** How often focus is checked while the page has lost its own focus but is still on screen. */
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
    let last: boolean | null = null;
    /** The page's own window focus, as its `focus` / `blur` events last said. */
    let own = doc.hasFocus();

    const report = (focused: boolean): void => {
        if (focused === last) return;
        last = focused;
        onChange(focused);
    };
    const visible = (): boolean => doc.visibilityState !== 'hidden';
    const stopPolling = (): void => {
        if (poll !== null) stop(poll);
        poll = null;
    };
    /** Poll exactly while the page is on screen without its own focus. */
    const updatePolling = (): void => {
        if (own || !visible()) {
            stopPolling();
            return;
        }
        if (poll === null) poll = every(() => report(doc.hasFocus()), pollMs);
    };
    const afterBlur = (): void => {
        settle = null;
        report(doc.hasFocus());
        updatePolling();
    };
    const onFocus = (): void => {
        if (settle !== null) cancel(settle);
        settle = null;
        own = true;
        report(true);
        updatePolling();
    };
    const onBlur = (): void => {
        own = false;
        if (settle !== null) cancel(settle);
        settle = later(afterBlur, 0);
    };
    const onVisibility = (): void => {
        report(doc.hasFocus());
        updatePolling();
    };

    win.addEventListener('focus', onFocus);
    win.addEventListener('blur', onBlur);
    doc.addEventListener('visibilitychange', onVisibility);
    report(own);
    updatePolling();
    return () => {
        win.removeEventListener('focus', onFocus);
        win.removeEventListener('blur', onBlur);
        doc.removeEventListener('visibilitychange', onVisibility);
        if (settle !== null) cancel(settle);
        settle = null;
        stopPolling();
    };
}
