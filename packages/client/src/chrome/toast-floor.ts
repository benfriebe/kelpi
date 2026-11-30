/**
 * Where the corner toast stack sits on a phone (the integration of the phone UI rebuild).
 *
 * On a desktop the stack is in the window's bottom-right corner, over nothing that matters. On a
 * phone the bottom of the screen is where the thumbs work: the roots' bottom bar and the Inbox's
 * Undo snackbar, and in a session the toolbar, the dock (the composer, the prompt tray) and the
 * terminal's key bar. A toast there covers the very control the person is reaching for (B4: a tap
 * on New copied the undelivered prompt instead of opening New).
 *
 * So the phone's bottom chrome marks itself with {@link TOAST_FLOOR_ATTR}, and the stack, on a
 * phone, sits above the highest of them. The attribute is a plain mark rather than a measurement
 * the shell pushes, because the elements come and go (the snackbar lives five seconds, the key bar
 * follows the caret) and the stack is the one thing that needs to know, only while it shows.
 */

/** On an element the phone's toast stack must not cover: the stack sits above the highest. */
export const TOAST_FLOOR_ATTR = 'data-toast-floor';

/** Pixels from the window's bottom edge to the top of the highest floor element, or 0 for none. */
export function toastFloorPx(doc: Document): number {
    const height = doc.defaultView?.innerHeight ?? 0;
    let top = height;
    for (const element of doc.querySelectorAll(`[${TOAST_FLOOR_ATTR}]`)) {
        const rect = element.getBoundingClientRect();
        if (rect.height <= 0 || rect.width <= 0) continue;
        if (rect.top < top) top = rect.top;
    }
    return Math.max(0, Math.round(height - top));
}
