/**
 * The phone's back gesture goes back one step (DESIGN.md §2.2: "Back always goes back").
 *
 * **An owner-directed divergence from the shipped Swift app**, like every phone rule in this
 * program (there is no Swift phone UI; `chrome/form-factor.ts` says so once for all of it).
 *
 * On the owner's phone (Android Chrome, installed, 2026-09-08) a swipe from the screen's edge is
 * the system's back gesture, and iOS's edge swipe in a Home Screen app is the same thing: both go
 * back through the browser's history, and at the start of it they close the app. So every entry of
 * the phone's stack (`nav.ts`: a pushed screen, the layout grid, a sheet) owns ONE history entry,
 * and the history is kept exactly as deep as the stack:
 *
 *   - the stack grows: an entry is pushed per new level, marked with its depth;
 *   - the stack shrinks from the UI (a Back button, a sheet's Close, a row that closes its sheet):
 *     the stack changes at once, and the history is taken back by the difference with `go()`,
 *     whose popstate is then recognised as ours;
 *   - the person goes back (the gesture, the hardware key): the popstate lands on an entry whose
 *     depth says how many levels are left, and the stack is cut to that;
 *   - the stack changes at the same depth (one sheet replacing another, a sheet giving way to the
 *     screen it opened): the history is already right, because an entry is only its depth.
 *
 * Only the depth is written into an entry, never what the level was, so the history can never
 * disagree with the stack about anything but how deep it is, and that is what this keeps equal.
 * An entry deeper than the stack (left by a reload, or a browser's Forward) is walked back over.
 *
 * Pure over an injected history-shaped object, so the rules are testable in jsdom.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

/** The key an entry's depth is written under in `history.state`. */
export const PHONE_NAV_HISTORY_STATE = 'kelpi.phone.nav';

/** How long a `go()` of ours may take to report back before the history is read as it stands. */
const TRAVEL_TIMEOUT_MS = 1000;
/** How many times that wait is renewed while the entry has not moved at all. */
const TRAVEL_WAITS = 4;

export interface PhoneHistoryLike {
    readonly state: unknown;
    pushState(data: unknown, unused: string): void;
    go(delta: number): void;
    addEventListener(type: 'popstate', listener: () => void): void;
    removeEventListener(type: 'popstate', listener: () => void): void;
}

/** `window.history` plus the window's popstate, as one object; null where there is no window. */
export function defaultPhoneHistory(): PhoneHistoryLike | null {
    const win = (globalThis as { window?: Window }).window;
    if (win === undefined || typeof win.history?.pushState !== 'function') return null;
    return {
        get state() {
            return win.history.state;
        },
        pushState: (data, unused) => win.history.pushState(data, unused),
        go: (delta) => win.history.go(delta),
        addEventListener: (type, listener) => win.addEventListener(type, listener),
        removeEventListener: (type, listener) => win.removeEventListener(type, listener)
    };
}

/** The depth an entry was pushed at; 0 for the page's own entry and anything not ours. */
export function navHistoryDepth(state: unknown): number {
    if (typeof state !== 'object' || state === null) return 0;
    const depth = (state as Record<string, unknown>)[PHONE_NAV_HISTORY_STATE];
    return typeof depth === 'number' && Number.isInteger(depth) && depth > 0 ? depth : 0;
}

export function navHistoryState(depth: number): Record<string, number> {
    return { [PHONE_NAV_HISTORY_STATE]: depth };
}

export interface UsePhoneNavHistoryOptions {
    /** False on a desktop: the hook touches no history and ignores every popstate. */
    readonly enabled: boolean;
    /** How deep the phone's stack is: the history is kept this many entries above the page's own. */
    readonly depth: number;
    /** The person went back: keep the first `depth` levels of the stack. */
    readonly onBack: (depth: number) => void;
    /** The history to own; `undefined` is the window's, `null` owns none (the stack still works). */
    readonly history?: PhoneHistoryLike | null | undefined;
}

export function usePhoneNavHistory(options: UsePhoneNavHistoryOptions): void {
    /*
     * The window's history, wrapped ONCE: a fresh wrapper per render would hand every effect below
     * a new dependency, and re-subscribing mid-traversal forgets the traversal is ours, so its
     * popstate would be taken for the person going back and the stack would lose a second level.
     */
    const [windowHistory] = useState(defaultPhoneHistory);
    const target = options.history === undefined ? windowHistory : options.history;
    const { enabled, depth } = options;
    /** The depth the browser is on, as far as this page knows. */
    const at = useRef(0);
    /** A `go()` of ours is in flight: its popstate is a landing, not the person going back. */
    const travelling = useRef<ReturnType<typeof setTimeout> | null>(null);
    const wanted = useRef(depth);
    wanted.current = depth;
    const enabledRef = useRef(enabled);
    enabledRef.current = enabled;
    const onBackRef = useRef(options.onBack);
    onBackRef.current = options.onBack;

    const reconcile = useCallback((): void => {
        if (target === null || !enabledRef.current || travelling.current !== null) return;
        const want = wanted.current;
        if (want > at.current) {
            for (let next = at.current + 1; next <= want; next += 1) {
                try {
                    target.pushState(navHistoryState(next), '');
                    at.current = next;
                } catch {
                    // A browser that refuses (too many entries, a sandboxed frame): the stack
                    // still works, the gesture just reaches fewer levels.
                    return;
                }
            }
            return;
        }
        if (want < at.current) {
            const from = at.current;
            let waits = 0;
            /*
             * No popstate yet. A traversal still on its way (a loaded phone, a slow tab) leaves
             * the entry where it was, and giving up on it then would read its late popstate as
             * the person going back; so the wait is renewed while the entry has not moved, and
             * only a traversal that never happens (a browser that refused it) is let go of.
             */
            const settle = (): void => {
                const now = navHistoryDepth(target.state);
                if (now === from && waits < TRAVEL_WAITS) {
                    waits += 1;
                    travelling.current = setTimeout(settle, TRAVEL_TIMEOUT_MS);
                    return;
                }
                travelling.current = null;
                at.current = now;
                reconcile();
            };
            travelling.current = setTimeout(settle, TRAVEL_TIMEOUT_MS);
            target.go(want - from);
        }
    }, [target]);

    // The page's entry is wherever the browser is when the phone shell appears: a reload or a
    // second phone mount in the same page may already be deep in entries of ours.
    useEffect(() => {
        if (target === null || !enabled) return;
        at.current = navHistoryDepth(target.state);
        reconcile();
        // Only the edge: `depth` changes are the effect below.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [target, enabled]);

    useEffect(() => {
        reconcile();
    }, [depth, reconcile]);

    useEffect(() => {
        if (target === null) return;
        const onPop = (): void => {
            if (!enabledRef.current) return;
            const landed = navHistoryDepth(target.state);
            if (travelling.current !== null) {
                clearTimeout(travelling.current);
                travelling.current = null;
                at.current = landed;
                // The stack may have moved again while the history was on its way.
                reconcile();
                return;
            }
            at.current = landed;
            if (landed < wanted.current) {
                onBackRef.current(landed);
                return;
            }
            // Deeper than the stack: an entry a reload left behind, or a browser's Forward.
            if (landed > wanted.current) reconcile();
        };
        target.addEventListener('popstate', onPop);
        // A re-subscription keeps a traversal in flight: forgetting it here is how a popstate of
        // ours would be read as the person going back.
        return () => target.removeEventListener('popstate', onPop);
    }, [target, reconcile]);

    useEffect(
        () => () => {
            if (travelling.current !== null) clearTimeout(travelling.current);
            travelling.current = null;
        },
        []
    );
}
