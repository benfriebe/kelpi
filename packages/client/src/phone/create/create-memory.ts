/**
 * What the New sheet remembers on the phone (`kelpi.phone.new`): the host it last started work
 * on, the repository, the place and the profile it last used on each host, and the prompt being
 * written.
 *
 * **An owner-directed divergence from the shipped Swift app**, like every phone rule in this
 * program (there is no Swift phone UI; `chrome/form-factor.ts` says so once for all of it).
 *
 *   - **Last used** is what the Host, Group, Repo and Profile chips open on when nothing on screen
 *     says better (DESIGN.md §3.7: "host (the last used)", "repo: … else the last used"). The
 *     place and the profile were added in device round 3: the owner thinks in groups ("I couldn't
 *     find the playground group"), so the next New opens where the last start went; and a
 *     `default` profile whose login has expired made every agent the phone started come up "Not
 *     logged in", so the profile picked once is the one the next start gets.
 *   - **The draft** is the composer's rule for text (phone/session's composer, "never lose
 *     text"): the prompt is written down as it is typed, so a sheet swiped away, a reload or an
 *     app kill does not cost it; it is forgotten once a start has taken it, and written back when
 *     the prompt could not be delivered, so the next New opens with it.
 *
 * Through the same storage seam as the host list (`hosts.ts`), because a host key here names a
 * host in that list. A blocked or corrupt store reads as nothing remembered, and a field this
 * version does not know (or an older copy without the newer fields) reads as empty, never as an
 * error: the memory is a convenience, and a phone carrying an older one keeps working.
 */

import { defaultStorage, type StorageLike } from '../../app/config';

export const PHONE_NEW_KEY = 'kelpi.phone.new';

export interface PhoneNewMemory {
    /** The host key of the last start, or null. */
    readonly host: string | null;
    /** The repository id last used, per host key. */
    readonly repos: Readonly<Record<string, string>>;
    /**
     * Where the last new workspace went, per host key, as `new-workspace.ts`'s `placementValue`
     * (`top`, `group:<id>`, `parent:<id>`). The reader checks it still names something.
     */
    readonly places: Readonly<Record<string, string>>;
    /** The profile the last create used, per host key; `default` is a choice like any other. */
    readonly profiles: Readonly<Record<string, string>>;
    /** The prompt being written; empty when there is none. */
    readonly draft: string;
}

const EMPTY: PhoneNewMemory = { host: null, repos: {}, places: {}, profiles: {}, draft: '' };

/** A `{ host key: text }` map, keeping only the entries that are non-empty text. */
function textMap(raw: unknown): Record<string, string> {
    const map: Record<string, string> = {};
    if (typeof raw !== 'object' || raw === null) return map;
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) if (typeof value === 'string' && value.length > 0) map[key] = value;
    return map;
}

export function readNewMemory(storage: StorageLike | null = defaultStorage()): PhoneNewMemory {
    try {
        const raw = storage?.getItem(PHONE_NEW_KEY);
        if (raw === null || raw === undefined || raw.length === 0) return EMPTY;
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null) return EMPTY;
        const record = parsed as Record<string, unknown>;
        return {
            host: typeof record['host'] === 'string' && record['host'].length > 0 ? record['host'] : null,
            repos: textMap(record['repos']),
            places: textMap(record['places']),
            profiles: textMap(record['profiles']),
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

/** One host's entry in a per-host map: set to `value`, or left as it was for null. */
function withEntry(map: Readonly<Record<string, string>>, host: string, value: string | null | undefined): Readonly<Record<string, string>> {
    return value === null || value === undefined || value.length === 0 ? map : { ...map, [host]: value };
}

/**
 * A start took the prompt: remember where it went, and forget the draft. `place` and `profile`
 * are left out by a start that did not choose them (an agent in a new tab of an existing
 * workspace runs under that workspace's place and profile), so they keep the last real choice.
 */
export function rememberStart(
    start: {
        readonly host: string;
        readonly repoID: string | null;
        readonly place?: string | null | undefined;
        readonly profile?: string | null | undefined;
    },
    storage: StorageLike | null = defaultStorage()
): void {
    const memory = readNewMemory(storage);
    write(
        {
            host: start.host,
            repos: withEntry(memory.repos, start.host, start.repoID),
            places: withEntry(memory.places, start.host, start.place),
            profiles: withEntry(memory.profiles, start.host, start.profile),
            draft: ''
        },
        storage
    );
}

/**
 * The Workspace kind made a workspace with this profile: the next create on that host opens on
 * it too. Nothing else is touched: that kind has no prompt, and its place has its own rule
 * (§SET-011's inherited group).
 */
export function rememberProfile(host: string, profile: string, storage: StorageLike | null = defaultStorage()): void {
    const memory = readNewMemory(storage);
    if (memory.profiles[host] === profile) return;
    write({ ...memory, profiles: withEntry(memory.profiles, host, profile) }, storage);
}
