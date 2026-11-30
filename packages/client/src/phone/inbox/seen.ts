/**
 * Finished cards the person swiped away: "seen", remembered on this phone (DESIGN.md §3.2).
 *
 * A mark hides one Finished card until that pane's status changes again. It is stored with the
 * pane's TURN (`agentStartedAt`, set each time the agent starts a run), so it outlives a reload,
 * and an agent that runs again is a different turn whose finish is news: the mark no longer
 * matches and the card comes back. While the page is open the phone also drops a mark as soon as
 * it sees the pane leave its finished wait (it ran, it was answered, it went idle), which covers a
 * turn the phone never saw start.
 *
 * Seen is a phone convenience, never daemon state: the desktop's Kelpi and other phones still
 * show the pane as waiting. And it only hides: a swipe never answers an agent.
 */

import { useCallback, useEffect, useState } from 'react';

import { defaultStorage, type StorageLike } from '../../app/config';
import type { PhoneAttention, PhoneAttentionItem } from '../attention';

export const PHONE_INBOX_SEEN_KEY = 'kelpi.phone.inbox-seen';

type SeenMarks = Readonly<Record<string, string>>;

/** The turn a mark is good for. */
export function seenTurn(item: Pick<PhoneAttentionItem, 'agentStartedAt'>): string {
    return item.agentStartedAt === null ? 'none' : String(item.agentStartedAt);
}

export function readSeen(storage: StorageLike | null): SeenMarks {
    try {
        const raw = storage?.getItem(PHONE_INBOX_SEEN_KEY);
        if (raw === null || raw === undefined) return {};
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
        return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    } catch {
        return {};
    }
}

function writeSeen(storage: StorageLike | null, marks: SeenMarks): void {
    try {
        if (Object.keys(marks).length === 0) storage?.removeItem(PHONE_INBOX_SEEN_KEY);
        else storage?.setItem(PHONE_INBOX_SEEN_KEY, JSON.stringify(marks));
    } catch {
        // Private mode or a full quota: the mark lasts for this page instead.
    }
}

/**
 * The marks to keep, given what the phone can see now: a mark goes when its pane is on a settled
 * host (connected, with its snapshot landed) and is no longer a finished wait in the turn it was
 * marked in. A pane whose wait is still being read keeps its mark, and so does one on a host the
 * phone cannot reach or has not heard from yet (a reload sees every host connect before its
 * snapshot, and an empty mirror says nothing about the marks).
 */
export function prunedSeen(marks: SeenMarks, attention: PhoneAttention, connectedHosts: ReadonlySet<string>): SeenMarks {
    const finished = new Map(attention.finished.map((item) => [item.key, item]));
    const pending = new Set(attention.pending.map((item) => item.key));
    const kept: Record<string, string> = {};
    for (const [key, turn] of Object.entries(marks)) {
        const host = key.slice(0, key.lastIndexOf('/'));
        const item = finished.get(key);
        const keep = !connectedHosts.has(host) || pending.has(key) || (item !== undefined && seenTurn(item) === turn);
        if (keep) kept[key] = turn;
    }
    return kept;
}

export interface InboxSeen {
    readonly isSeen: (item: PhoneAttentionItem) => boolean;
    readonly markSeen: (item: PhoneAttentionItem) => void;
    readonly unmark: (item: PhoneAttentionItem) => void;
}

/** The seen marks, kept in step with what the Inbox shows and written through to the phone's storage. */
export function useInboxSeen(storage: StorageLike | null | undefined, attention: PhoneAttention, connectedHosts: ReadonlySet<string>): InboxSeen {
    const store = storage === undefined ? defaultStorage() : storage;
    const [marks, setMarks] = useState<SeenMarks>(() => readSeen(store));
    useEffect(() => {
        setMarks((current) => {
            const next = prunedSeen(current, attention, connectedHosts);
            if (Object.keys(next).length === Object.keys(current).length) return current;
            writeSeen(store, next);
            return next;
        });
    }, [attention, connectedHosts, store]);
    const isSeen = useCallback((item: PhoneAttentionItem): boolean => marks[item.key] === seenTurn(item), [marks]);
    const markSeen = useCallback(
        (item: PhoneAttentionItem): void => {
            setMarks((current) => {
                const next = { ...current, [item.key]: seenTurn(item) };
                writeSeen(store, next);
                return next;
            });
        },
        [store]
    );
    const unmark = useCallback(
        (item: PhoneAttentionItem): void => {
            setMarks((current) => {
                if (!(item.key in current)) return current;
                const next = { ...current };
                delete next[item.key];
                writeSeen(store, next);
                return next;
            });
        },
        [store]
    );
    return { isSeen, markSeen, unmark };
}
