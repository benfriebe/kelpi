/**
 * Where the phone was when it was last put down (B7, owner request 2026-09-08 after driving the
 * B1 shell on a real Android phone: "the last host and workspace, so a reopen lands where the
 * person was"), in the terms of the rebuilt shell's two roots and its pushed session (`nav.ts`).
 *
 * **An owner-directed divergence from the shipped Swift app**, like every phone rule in this
 * program (there is no Swift phone UI; `chrome/form-factor.ts` says so once for all of it).
 *
 * Two values in `localStorage`, beside the phone's host list (`kelpi.phone.hosts`), and written
 * through the SAME storage seam as the host list, because the place NAMES a host in that list: two
 * facts that reference each other belong in one store, or a test that fakes one and not the other
 * reads a place whose host cannot exist.
 *
 *   `kelpi.phone.last-place`  `{host, workspaceID}` while a session is open, and nothing while the
 *                             phone is on a root
 *   `kelpi.phone.root`        the root last chosen on the bottom bar (Inbox or Workspaces)
 *
 * Two rules, both stated here because they are the whole of the feature:
 *
 *   1. **A remembered place means "open the session"; nothing remembered means "open the root".**
 *      Going back to a root clears the place (`view.ts`), because a root is a place too: a phone
 *      put down on the Inbox reopens on the Inbox. A session reopens with its root beneath it, so
 *      Back from a restored session goes to the list the person came from, not out of the app.
 *   2. **The place decides the SCREEN, never the daemon.** For a remote host the pair is a
 *      client-local selection and restoring it moves nothing anywhere. For the origin the pair only
 *      says "the person was on the origin": the shell then shows the origin's own active workspace,
 *      whatever the daemon says that is now, and sends no `workspace-activate`. The origin's active
 *      workspace has ONE owner (the daemon) for the same reason the shown pane does
 *      (MOBILE-PLAN.md §7), and a phone that re-activated its remembered workspace on every reopen
 *      would move the Mac's sidebar under the owner's hands from a pocket.
 */

import { defaultStorage, type StorageLike } from '../app/config';
import { DEFAULT_PHONE_ROOT, isPhoneRoot, type PhoneRoot } from './nav';

/** Where the last place is remembered. */
export const PHONE_PLACE_KEY = 'kelpi.phone.last-place';

/** Where the last root is remembered. */
export const PHONE_ROOT_KEY = 'kelpi.phone.root';

export interface PhonePlace {
    /** A host key from `phone/model.ts`: `origin`, `configured:<name>` or `phone:<id>`. */
    readonly host: string;
    /** The workspace on screen at the time; the origin's is advisory (see the header). */
    readonly workspaceID: string;
}

export function isPhonePlace(value: unknown): value is PhonePlace {
    if (typeof value !== 'object' || value === null) return false;
    const record = value as Record<string, unknown>;
    return typeof record['host'] === 'string' && record['host'].length > 0 && typeof record['workspaceID'] === 'string';
}

/** The remembered place, or null when nothing is remembered or the store is blocked. */
export function readStoredPlace(storage: StorageLike | null = defaultStorage()): PhonePlace | null {
    try {
        const raw = storage?.getItem(PHONE_PLACE_KEY);
        if (raw === null || raw === undefined || raw.length === 0) return null;
        const parsed: unknown = JSON.parse(raw);
        return isPhonePlace(parsed) ? { host: parsed.host, workspaceID: parsed.workspaceID } : null;
    } catch {
        return null;
    }
}

/** Remember a place, or forget it (null) - which is what "open the root next time" is. */
export function writeStoredPlace(place: PhonePlace | null, storage: StorageLike | null = defaultStorage()): void {
    try {
        if (place === null) storage?.removeItem(PHONE_PLACE_KEY);
        else storage?.setItem(PHONE_PLACE_KEY, JSON.stringify(place));
    } catch {
        // Convenience only; the screen still holds for this page's life.
    }
}

/** The root last chosen, or the Inbox when none was or the store is blocked. */
export function readStoredRoot(storage: StorageLike | null = defaultStorage()): PhoneRoot {
    try {
        const value = storage?.getItem(PHONE_ROOT_KEY);
        return isPhoneRoot(value) ? value : DEFAULT_PHONE_ROOT;
    } catch {
        return DEFAULT_PHONE_ROOT;
    }
}

export function writeStoredRoot(root: PhoneRoot, storage: StorageLike | null = defaultStorage()): void {
    try {
        storage?.setItem(PHONE_ROOT_KEY, root);
    } catch {
        // Convenience only.
    }
}
