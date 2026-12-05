/**
 * Finding a session's transcript by its id when no hook has named it (CHAT-VIEW.md §3.1 "When the
 * hooks have not said"): after a daemon restart (the path is never persisted), under an older CLI
 * that does not forward `transcript_path`, for a session that started before the hooks were
 * installed, and for Codex, whose SessionStart can say `transcript_path: null` before its rollout
 * exists ("not materialized yet ... before first user message").
 *
 * Both agents name the file after the id, so the search only has to find the folder:
 *
 *   - **Claude Code**: `<projects>/<project folder>/<session id>.jsonl`. The folder is the agent's
 *     working directory with every character outside `[A-Za-z0-9]` turned into `-`, so the pane's
 *     own directory is tried first, one `stat`. Failing that, one probe per project folder (a few
 *     hundred on a well-used Mac, run 32 at a time): a `stat` per folder is cheaper than a
 *     `readdir` of each, and the folder list itself is cached until `projects` changes.
 *   - **Codex**: `<sessions>/YYYY/MM/DD/rollout-<local time>-<thread id>.jsonl`. Thread ids are
 *     UUIDv7 (1,007 of 1,007 on the surveyed Mac), so the id carries its creation time and the
 *     folder is that day in local time (1,005 of 1,007; the other 2 were the next day, written
 *     just after midnight): three `readdir`s at most. Failing that (an id from another clock, a
 *     future format), a walk of the date folders, newest first, stopping at the first match.
 *
 * Nothing is walked twice for nothing: every directory listing is cached and reused while the
 * directory's mtime is unchanged (a new file or folder changes it), and a found path is kept per
 * (agent, root, session) and re-checked with `checkTranscriptPath` before it is handed out again.
 * What is NOT cached is a miss: the caller (`./locator.ts`) decides when to look again, with a
 * backoff, and a new session id is a new key, so nothing about an old session can answer for it.
 *
 * Every result has passed `checkTranscriptPath`, the same rules a hook's path meets.
 */

import { promises as fsp } from 'node:fs';
import { join } from 'node:path';

import type { AgentKind } from '@kelpi/core/agent';

import { checkTranscriptPath, isTranscriptFileName, isTranscriptSessionID, type TranscriptCheck } from './validate.js';

export type FoundTranscript = Extract<TranscriptCheck, { readonly ok: true }>;

export interface TranscriptLookupRequest {
    readonly agent: AgentKind;
    readonly sessionID: string;
    /** `rootFor(transcriptRoots(...), agent)`. */
    readonly root: string;
    /** Claude only: working directories to try first (the pane's, as reported and resolved). */
    readonly cwds?: readonly string[] | undefined;
}

export interface TranscriptLookup {
    /** The session's transcript, checked, or null when it is not there (yet). */
    find(request: TranscriptLookupRequest): Promise<FoundTranscript | null>;
    /** What one search cost, for tests and the log: directories listed and files probed. */
    readonly stats: { readonly listings: number; readonly probes: number };
}

/** Kept per (agent, root, session); old entries go first past this. */
const MAX_FOUND = 1024;
/** Directory listings kept; old entries go first past this. */
const MAX_LISTINGS = 4096;
/** Project folders probed at once on a Claude miss. */
const PROBE_BATCH = 32;

/** Claude Code's project folder name for a working directory. */
export function claudeProjectFolder(cwd: string): string {
    return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

const UUID_V7 = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The creation time a UUIDv7 thread id carries (its first 48 bits), or null for any other id. */
export function uuidV7Millis(id: string): number | null {
    const match = UUID_V7.exec(id);
    if (match === null) return null;
    const millis = Number.parseInt(`${match[1] ?? ''}${match[2] ?? ''}`, 16);
    return Number.isFinite(millis) ? millis : null;
}

/** `YYYY/MM/DD` of `millis` in the daemon host's local time, as Codex names its folders. */
export function codexDayFolder(millis: number): readonly [string, string, string] {
    const date = new Date(millis);
    return [
        String(date.getFullYear()).padStart(4, '0'),
        String(date.getMonth() + 1).padStart(2, '0'),
        String(date.getDate()).padStart(2, '0')
    ];
}

const DAY_MS = 24 * 60 * 60 * 1000;

function remember<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
    map.delete(key);
    map.set(key, value);
    while (map.size > max) {
        const oldest = map.keys().next();
        if (oldest.done === true) break;
        map.delete(oldest.value);
    }
}

export function createTranscriptLookup(): TranscriptLookup {
    const found = new Map<string, string>();
    const listings = new Map<string, { readonly mtimeMs: number; readonly names: readonly string[] }>();
    const stats = { listings: 0, probes: 0 };

    /** A directory's entries, re-read only when its mtime moved; a missing directory is empty. */
    const list = async (dir: string): Promise<readonly string[]> => {
        let mtimeMs: number;
        try {
            const stat = await fsp.stat(dir);
            if (!stat.isDirectory()) return [];
            mtimeMs = stat.mtimeMs;
        } catch {
            listings.delete(dir);
            return [];
        }
        const cached = listings.get(dir);
        if (cached !== undefined && cached.mtimeMs === mtimeMs) return cached.names;
        let names: string[];
        try {
            names = await fsp.readdir(dir);
        } catch {
            return [];
        }
        stats.listings += 1;
        remember(listings, dir, { mtimeMs, names }, MAX_LISTINGS);
        return names;
    };

    const check = (request: TranscriptLookupRequest, path: string): FoundTranscript | null => {
        const result = checkTranscriptPath({ path, agent: request.agent, sessionID: request.sessionID, root: request.root });
        return result.ok ? result : null;
    };

    const findClaude = async (request: TranscriptLookupRequest): Promise<FoundTranscript | null> => {
        const fileName = `${request.sessionID}.jsonl`;
        const tried = new Set<string>();
        for (const cwd of request.cwds ?? []) {
            const folder = claudeProjectFolder(cwd);
            if (folder.length === 0 || folder.length > 255 || tried.has(folder)) continue;
            tried.add(folder);
            stats.probes += 1;
            const hit = check(request, join(request.root, folder, fileName));
            if (hit !== null) return hit;
        }
        const folders = (await list(request.root)).filter((name) => !name.startsWith('.') && !tried.has(name));
        for (let start = 0; start < folders.length; start += PROBE_BATCH) {
            const batch = folders.slice(start, start + PROBE_BATCH);
            const present = await Promise.all(
                batch.map(async (folder) => {
                    stats.probes += 1;
                    const candidate = join(request.root, folder, fileName);
                    try {
                        await fsp.lstat(candidate);
                        return candidate;
                    } catch {
                        return null;
                    }
                })
            );
            for (const candidate of present) {
                if (candidate === null) continue;
                const hit = check(request, candidate);
                if (hit !== null) return hit;
            }
        }
        return null;
    };

    const findInDay = async (request: TranscriptLookupRequest, day: string): Promise<FoundTranscript | null> => {
        for (const name of await list(day)) {
            if (!isTranscriptFileName('codex', request.sessionID, name)) continue;
            const hit = check(request, join(day, name));
            if (hit !== null) return hit;
        }
        return null;
    };

    const numericDesc = (names: readonly string[], digits: number): string[] =>
        names.filter((name) => name.length === digits && /^\d+$/.test(name)).sort().reverse();

    const findCodex = async (request: TranscriptLookupRequest): Promise<FoundTranscript | null> => {
        const tried = new Set<string>();
        const millis = uuidV7Millis(request.sessionID);
        if (millis !== null) {
            // The day it was made, then either side of it: a folder is named in local time when the
            // rollout is written, which can be a midnight (or a time zone) away from the id's clock.
            for (const offset of [0, DAY_MS, -DAY_MS]) {
                const day = join(request.root, ...codexDayFolder(millis + offset));
                if (tried.has(day)) continue;
                tried.add(day);
                const hit = await findInDay(request, day);
                if (hit !== null) return hit;
            }
        }
        for (const year of numericDesc(await list(request.root), 4)) {
            const yearDir = join(request.root, year);
            for (const month of numericDesc(await list(yearDir), 2)) {
                const monthDir = join(yearDir, month);
                for (const dayName of numericDesc(await list(monthDir), 2)) {
                    const day = join(monthDir, dayName);
                    if (tried.has(day)) continue;
                    const hit = await findInDay(request, day);
                    if (hit !== null) return hit;
                }
            }
        }
        return null;
    };

    return {
        async find(request) {
            if (!isTranscriptSessionID(request.sessionID)) return null;
            const key = `${request.agent}\0${request.root}\0${request.sessionID}`;
            const known = found.get(key);
            if (known !== undefined) {
                const still = check(request, known);
                if (still !== null) return still;
                found.delete(key);
            }
            const hit = request.agent === 'claude' ? await findClaude(request) : await findCodex(request);
            if (hit !== null) remember(found, key, hit.path, MAX_FOUND);
            return hit;
        },
        stats
    };
}
