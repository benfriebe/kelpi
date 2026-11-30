/**
 * What the composer remembers on this phone, per pane: the draft, a message that was on its way
 * when the page went away, and the last twenty messages sent.
 *
 * DESIGN.md 3.4: "A draft is kept per pane across reloads and app kills". iOS kills a Home Screen
 * app in the background without warning, so the draft is written on every change rather than on
 * blur or `pagehide`, and a send writes the text down as `sending` BEFORE it leaves the field: a
 * page that dies mid-send comes back with the text in the field and a note to check the pane,
 * instead of with nothing (research/agent-clients.md 3.4 item 8, "never lose a message").
 *
 * Keyed by host key and pane id (`origin/<pane>`, `phone:<id>/<pane>`), because a pane id is only
 * unique on its own host and the composer serves every host the phone can reach.
 *
 * One `localStorage` entry holds every pane's record, capped at `MAX_PANES` by last use, so the
 * drafts of panes closed long ago cannot grow without bound. Storage can be missing or full
 * (private browsing, quota): every read and write is guarded, and the records live in memory as
 * well, so the composer keeps working for the life of the page and only persistence is lost.
 */

import { HISTORY_LIMIT, pushSent } from './composer-history';

export const COMPOSER_STORAGE_KEY = 'kelpi.phone.composer';
/** Panes remembered before the least recently used is forgotten. */
export const MAX_PANES = 100;

export interface ComposerStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

export interface PaneMemory {
    /** What is in the field, as the person left it. */
    readonly draft: string;
    /**
     * Text handed to the host whose answer has not come back. Normally cleared within a round
     * trip; still set on load means the page died mid-send, and the text may or may not have
     * reached the pane.
     */
    readonly sending: string | null;
    /** Messages sent to this pane, oldest first, at most `HISTORY_LIMIT`. */
    readonly sent: readonly string[];
    /** Last change, epoch ms, for the least-recently-used cap. */
    readonly at: number;
}

const EMPTY: PaneMemory = { draft: '', sending: null, sent: [], at: 0 };

/** The record key for one pane on one host. */
export function composerKey(hostKey: string, paneID: string): string {
    return `${hostKey}/${paneID}`;
}

function defaultStorage(): ComposerStorage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        // Safari throws on touching `localStorage` with storage blocked.
        return null;
    }
}

function parseRecord(value: unknown): PaneMemory | null {
    if (value === null || typeof value !== 'object') return null;
    const raw = value as Record<string, unknown>;
    const draft = typeof raw['draft'] === 'string' ? raw['draft'] : '';
    const sending = typeof raw['sending'] === 'string' ? raw['sending'] : null;
    const sent = Array.isArray(raw['sent']) ? raw['sent'].filter((entry): entry is string => typeof entry === 'string').slice(-HISTORY_LIMIT) : [];
    const at = typeof raw['at'] === 'number' && Number.isFinite(raw['at']) ? raw['at'] : 0;
    return { draft, sending, sent, at };
}

function isEmpty(memory: PaneMemory): boolean {
    return memory.draft === '' && memory.sending === null && memory.sent.length === 0;
}

export interface ComposerMemory {
    get(key: string): PaneMemory;
    setDraft(key: string, draft: string): void;
    /** The text leaves the field for the host: written down as `sending`, the draft emptied. */
    beginSend(key: string, text: string): void;
    /** The host took it: `sending` cleared, the text added to the history. */
    sendSucceeded(key: string, text: string): void;
    /** The host did not take it: `sending` cleared and the draft set to what goes back in the field. */
    sendFailed(key: string, draft: string): void;
    /** A leftover `sending` from a page that died has been dealt with (put back in the field). */
    clearSending(key: string): void;
}

/**
 * The memory over a storage. `storage` defaults to `localStorage`; pass `null` for memory only.
 * `now` is a seam for the least-recently-used order in tests.
 */
export function createComposerMemory(options: { storage?: ComposerStorage | null; now?: () => number } = {}): ComposerMemory {
    const storage = options.storage === undefined ? defaultStorage() : options.storage;
    const now = options.now ?? Date.now;
    let records: Map<string, PaneMemory> | null = null;

    const load = (): Map<string, PaneMemory> => {
        if (records !== null) return records;
        records = new Map();
        try {
            const raw = storage?.getItem(COMPOSER_STORAGE_KEY);
            const parsed = raw === null || raw === undefined ? null : (JSON.parse(raw) as unknown);
            if (parsed !== null && typeof parsed === 'object') {
                for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
                    const record = parseRecord(value);
                    if (record !== null) records.set(key, record);
                }
            }
        } catch {
            // Unreadable or corrupt: start empty rather than refuse to compose.
        }
        return records;
    };

    const save = (): void => {
        const all = load();
        if (all.size > MAX_PANES) {
            const oldest = [...all.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, all.size - MAX_PANES);
            for (const [key] of oldest) all.delete(key);
        }
        try {
            storage?.setItem(COMPOSER_STORAGE_KEY, JSON.stringify(Object.fromEntries(all)));
        } catch {
            // Full or blocked: the in-memory copy still serves this page.
        }
    };

    const update = (key: string, change: (memory: PaneMemory) => Omit<PaneMemory, 'at'>): void => {
        const all = load();
        const next = { ...change(all.get(key) ?? EMPTY), at: now() };
        if (isEmpty(next)) all.delete(key);
        else all.set(key, next);
        save();
    };

    return {
        get: (key) => load().get(key) ?? EMPTY,
        setDraft: (key, draft) => {
            if ((load().get(key) ?? EMPTY).draft === draft) return;
            update(key, (memory) => ({ ...memory, draft }));
        },
        beginSend: (key, text) => update(key, (memory) => ({ ...memory, draft: '', sending: text })),
        sendSucceeded: (key, text) => update(key, (memory) => ({ ...memory, sending: null, sent: pushSent(memory.sent, text) })),
        sendFailed: (key, draft) => update(key, (memory) => ({ ...memory, sending: null, draft })),
        clearSending: (key) => update(key, (memory) => ({ ...memory, sending: null }))
    };
}

let shared: ComposerMemory | null = null;

/** The page's one memory over `localStorage`, shared by every composer on the page. */
export function sharedComposerMemory(): ComposerMemory {
    shared ??= createComposerMemory();
    return shared;
}

/** Test seam: forget the shared memory so the next use reads storage afresh. */
export function resetSharedComposerMemory(): void {
    shared = null;
}

/**
 * Put text back in a field that may have gained new text since it was emptied: the returned text
 * goes first, then whatever the person typed meanwhile, so neither is lost.
 */
export function restoreInto(current: string, returned: string): string {
    if (current.trim() === '') return returned;
    if (returned.trim() === '') return current;
    return `${returned}\n\n${current}`;
}
