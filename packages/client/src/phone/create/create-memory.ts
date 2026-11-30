/**
 * What the New sheet remembers on the phone (`kelpi.phone.new`): the host it last started work
 * on, the repository it last used on each host, and the prompt being written.
 *
 * **An owner-directed divergence from the shipped Swift app**, like every phone rule in this
 * program (there is no Swift phone UI; `chrome/form-factor.ts` says so once for all of it).
 *
 *   - **Last used** is what the Host and Repo chips open on when nothing on screen says better
 *     (DESIGN.md §3.7: "host (the last used)", "repo: … else the last used").
 *   - **The draft** is the composer's rule for text (phone/session's composer, "never lose
 *     text"): the prompt is written down as it is typed, so a sheet swiped away, a reload or an
 *     app kill does not cost it; it is forgotten once a start has taken it, and written back when
 *     the prompt could not be delivered, so the next New opens with it.
 *
 * Through the same storage seam as the host list (`hosts.ts`), because a host key here names a
 * host in that list. A blocked or corrupt store reads as nothing remembered.
 */

import { defaultStorage, type StorageLike } from '../../app/config';

export const PHONE_NEW_KEY = 'kelpi.phone.new';

export interface PhoneNewMemory {
    /** The host key of the last start, or null. */
    readonly host: string | null;
    /** The repository id last used, per host key. */
    readonly repos: Readonly<Record<string, string>>;
    /** The prompt being written; empty when there is none. */
    readonly draft: string;
}

const EMPTY: PhoneNewMemory = { host: null, repos: {}, draft: '' };

export function readNewMemory(storage: StorageLike | null = defaultStorage()): PhoneNewMemory {
    try {
        const raw = storage?.getItem(PHONE_NEW_KEY);
        if (raw === null || raw === undefined || raw.length === 0) return EMPTY;
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null) return EMPTY;
        const record = parsed as Record<string, unknown>;
        const repos: Record<string, string> = {};
        const rawRepos = record['repos'];
        if (typeof rawRepos === 'object' && rawRepos !== null) {
            for (const [key, value] of Object.entries(rawRepos as Record<string, unknown>)) if (typeof value === 'string') repos[key] = value;
        }
        return {
            host: typeof record['host'] === 'string' && record['host'].length > 0 ? record['host'] : null,
            repos,
            draft: typeof record['draft'] === 'string' ? record['draft'] : ''
        };
    } catch {
        return EMPTY;
    }
}

function write(memory: PhoneNewMemory, storage: StorageLike | null): void {
    try {
        storage?.setItem(PHONE_NEW_KEY, JSON.stringify(memory));
    } catch {
        // Convenience only.
    }
}

/** Remember the prompt being written (on every change). */
export function writeNewDraft(draft: string, storage: StorageLike | null = defaultStorage()): void {
    const memory = readNewMemory(storage);
    if (memory.draft === draft) return;
    write({ ...memory, draft }, storage);
}

/**
 * Put an undelivered prompt back, so the next New opens with it. Something written since (a newer
 * draft) is never overwritten: that is text too, and the person typed it later.
 */
export function restoreNewDraft(prompt: string, storage: StorageLike | null = defaultStorage()): void {
    const memory = readNewMemory(storage);
    if (memory.draft.trim().length > 0) return;
    write({ ...memory, draft: prompt }, storage);
}

/** A start took the prompt: remember where it went, and forget the draft. */
export function rememberStart(start: { readonly host: string; readonly repoID: string | null }, storage: StorageLike | null = defaultStorage()): void {
    const memory = readNewMemory(storage);
    write(
        {
            host: start.host,
            repos: start.repoID === null ? memory.repos : { ...memory.repos, [start.host]: start.repoID },
            draft: ''
        },
        storage
    );
}
