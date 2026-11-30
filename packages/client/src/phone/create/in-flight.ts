/**
 * The agent start the New sheet has under way, for the page's life.
 *
 * A start outlives the sheet that made it: a worktree create runs on (fetching, adding the
 * worktree) after Cancel, and an agent in a new tab is delivered its prompt after the sheet has
 * given its place to the session. The prompt stays the sheet's draft until it is delivered (so it
 * survives the page dying meanwhile), which means a sheet opened again in that time would offer
 * the same prompt with Start enabled, and a second tap would start the same work twice. So the
 * start is noted here, and every Agent panel reads it: while one is under way, Start waits.
 */

import { useSyncExternalStore } from 'react';

export interface PhoneStartInFlight {
    /** What it is doing, in words: "Starting Claude Code in a new worktree". */
    readonly label: string;
}

let current: PhoneStartInFlight | null = null;
const listeners = new Set<() => void>();

function notify(): void {
    for (const listener of [...listeners]) listener();
}

/** Note a start; the returned function ends it (once). */
export function beginStart(start: PhoneStartInFlight): () => void {
    current = start;
    notify();
    let ended = false;
    return () => {
        if (ended) return;
        ended = true;
        if (current === start) current = null;
        notify();
    };
}

export function startInFlight(): PhoneStartInFlight | null {
    return current;
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** The start under way, or null; re-renders when one begins or ends. */
export function useStartInFlight(): PhoneStartInFlight | null {
    return useSyncExternalStore(subscribe, startInFlight, startInFlight);
}

/** Test seam: forget any start. */
export function resetStartInFlight(): void {
    current = null;
    notify();
}
