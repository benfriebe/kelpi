/**
 * "Open this pane with the composer focused": the Inbox's Finished card says "Reply to Claude", and
 * a reply starts with the keyboard up in the session's composer (DESIGN.md §3.2), not with a tap on
 * a field the person has to find first.
 *
 * The card cannot focus a composer that is not mounted yet (the session is pushed by the tap, and
 * its dock mounts after), so the tap leaves a REQUEST here, keyed like an attention item
 * (`host/pane`), and the session's composer takes it when it mounts for that pane:
 *
 *   - `requestComposerFocus(key)`  the shell's `openItem(item, { autoFocusComposer: true })` calls it
 *   - `takeComposerFocus(key)`     the composer (task B2's dock) calls it once on mount, and focuses
 *                                  itself when it returns true; the request is spent either way
 *
 * A request nobody takes (the session showed another pane, or no composer is mounted yet because
 * B2 has not landed) expires after a few seconds, so a later visit to the pane does not pop the
 * keyboard up out of nowhere. Module state: a hand-off between two mounts, owned by neither.
 */

/** How long a request waits for its composer: a push and a mount, with room for a slow phone. */
export const COMPOSER_FOCUS_TTL_MS = 5_000;

let pending: { readonly key: string; readonly at: number } | null = null;

/** Ask the next composer mounted for this pane to take focus. */
export function requestComposerFocus(key: string, now: number = Date.now()): void {
    pending = { key, at: now };
}

/** True once for the pane a fresh request names; the request is spent by the first caller. */
export function takeComposerFocus(key: string, now: number = Date.now()): boolean {
    const request = pending;
    if (request === null) return false;
    if (now - request.at > COMPOSER_FOCUS_TTL_MS) {
        pending = null;
        return false;
    }
    if (request.key !== key) return false;
    pending = null;
    return true;
}

/** The pane a live request names, without spending it (for a test or a dev overlay). */
export function pendingComposerFocus(now: number = Date.now()): string | null {
    if (pending === null || now - pending.at > COMPOSER_FOCUS_TTL_MS) return null;
    return pending.key;
}

/** Test seam. */
export function resetComposerFocus(): void {
    pending = null;
}
