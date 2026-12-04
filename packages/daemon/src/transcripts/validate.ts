/**
 * Is this file the transcript of that agent session? (CHAT-VIEW.md §3.1 "Validation", §4.)
 *
 * The daemon hears a transcript path from a hook (`kelpi event`'s `transcript_path`, #387), and a
 * hook is a line on the control socket that any local process can write. So a path is checked
 * before it is kept on a pane and again before anything reads it, and a path that fails is never
 * opened for its content beyond the first record's check below:
 *
 *   1. it is an absolute path ending in `.jsonl`, with no NUL and no `..` segment, at most 4 KiB;
 *   2. it is named after the session the same hook reported: `<session id>.jsonl` for Claude
 *      Code, `rollout-<time>-<thread id>.jsonl` for Codex. The name is checked as given and again
 *      after symlinks are resolved, so a link named for this session cannot point at another
 *      session's file;
 *   3. with symlinks resolved (`realpath`) it lies inside the agent's transcript folder for the
 *      pane's profile (`./roots.ts`): `<config dir>/projects` or `<CODEX_HOME>/sessions`, that
 *      folder's own symlinks resolved too. A link that escapes the folder, a `/etc/...` path and a
 *      path into another profile's config dir all fail here;
 *   4. it is a regular file: opened without following a symlink and without blocking (a FIFO
 *      would otherwise hang the daemon on open), then `fstat`ed, so the file checked is the file
 *      that was opened;
 *   5. its first record is the agent's: for Claude Code a JSON object with a string `type` whose
 *      `sessionId`, when present, is this session (every transcript surveyed starts with a small
 *      `mode`, `session-owner` or title record carrying it); for Codex a `session_meta` whose
 *      `payload.id` is this thread. An empty file passes: the agent has just created it.
 *
 * A path that is right by name and place but has no file yet (an agent writes its transcript
 * lazily: Codex only from the first prompt) is `missing`, not refused: the caller waits for it
 * (`./locator.ts`). Everything here is synchronous and bounded (a handful of `lstat`s for the
 * realpath, one open, one 64 KiB read), because the hook handlers that call it are.
 */

import * as fs from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';

import type { AgentKind } from '@kelpi/core/agent';

export type TranscriptRefusal =
    /** The pane's profile gives this agent no usable transcript folder (`./roots.ts`). */
    | 'no-root'
    /** The session id could not name a file (empty, too long, a character outside `[A-Za-z0-9._-]`). */
    | 'bad-session-id'
    /** Rule 1. */
    | 'malformed'
    /** Rule 2. */
    | 'wrong-name'
    /** Rule 3. */
    | 'outside-root'
    /** Rules 1 to 3 hold but there is no file (yet). Not a refusal: the caller waits for it. */
    | 'missing'
    /** Rule 4. */
    | 'not-a-file'
    /** Rule 5. */
    | 'not-a-transcript';

export type TranscriptCheck =
    | {
          readonly ok: true;
          /** The file with every symlink resolved: what the pane keeps and what a reader opens. */
          readonly path: string;
          /** The checked file's identity, for a reader that must not read a swapped-in file. */
          readonly dev: number;
          readonly ino: number;
          readonly size: number;
      }
    | { readonly ok: false; readonly reason: TranscriptRefusal };

export interface TranscriptCheckInput {
    readonly path: string;
    readonly agent: AgentKind;
    readonly sessionID: string;
    /** `rootFor(transcriptRoots(...), agent)`; null refuses with `no-root`. */
    readonly root: string | null;
    /** Rule 5. Default true; a caller that re-checks a path it already checked may skip it. */
    readonly content?: boolean | undefined;
}

/** Longest path accepted; a transcript path is well under 300 bytes. */
export const MAX_TRANSCRIPT_PATH_LENGTH = 4096;

/** How much of the file's start rule 5 reads at most; Codex's `session_meta` line runs to about 27 KiB. */
export const FIRST_RECORD_READ_BYTES = 64 * 1024;
/** What rule 5 reads first, which holds every Claude Code first record surveyed (at most 200 bytes). */
const FIRST_RECORD_PEEK_BYTES = 4 * 1024;

/**
 * A session id that can name a file: the resume allowlist (`isSafeSessionID`, agent-lifecycle.md
 * §1.2) less a leading dot, so `.` and `..` can never become part of a name.
 */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isTranscriptSessionID(sessionID: string): boolean {
    return SESSION_ID.test(sessionID);
}

/** Rule 2 on a bare file name. */
export function isTranscriptFileName(agent: AgentKind, sessionID: string, name: string): boolean {
    if (agent === 'claude') return name === `${sessionID}.jsonl`;
    const prefix = 'rollout-';
    const suffix = `-${sessionID}.jsonl`;
    return name.length > prefix.length + suffix.length && name.startsWith(prefix) && name.endsWith(suffix);
}

/** `child` is strictly inside `parent` (both absolute and free of `..`). */
export function isInside(parent: string, child: string): boolean {
    const rel = relative(parent, child);
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function errorCode(error: unknown): string | undefined {
    return typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
}

/**
 * `path` with every symlink resolved, also for a path that does not exist yet: the nearest
 * existing ancestor is resolved and the rest appended (it has no symlinks, being absent). Null
 * when not even `/` resolves, which only a broken file system does.
 */
export function canonicalPath(path: string): string | null {
    let existing = path;
    const rest: string[] = [];
    for (let depth = 0; depth < 256; depth += 1) {
        try {
            const real = fs.realpathSync(existing);
            return rest.length === 0 ? real : join(real, ...rest.reverse());
        } catch (error) {
            const code = errorCode(error);
            if (code !== 'ENOENT' && code !== 'ENOTDIR') return null;
            const parent = dirname(existing);
            if (parent === existing) return null;
            rest.push(basename(existing));
            existing = parent;
        }
    }
    return null;
}

/** Rule 1. */
function wellFormed(path: string): boolean {
    if (path.length === 0 || path.length > MAX_TRANSCRIPT_PATH_LENGTH) return false;
    if (path.includes('\0')) return false;
    if (!isAbsolute(path) || !path.endsWith('.jsonl')) return false;
    // `..` is refused outright rather than resolved: a hook never sends one, so one is a probe.
    return !path.split(sep).includes('..');
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Rule 5 on a complete first line. */
function firstRecordMatches(agent: AgentKind, sessionID: string, line: string): boolean {
    let record: unknown;
    try {
        record = JSON.parse(line);
    } catch {
        return false;
    }
    if (!isRecord(record)) return false;
    if (agent === 'claude') {
        if (typeof record['type'] !== 'string') return false;
        const named = record['sessionId'];
        return named === undefined || named === sessionID;
    }
    if (record['type'] !== 'session_meta') return false;
    const payload = record['payload'];
    if (!isRecord(payload)) return false;
    const id = payload['id'];
    return id === undefined || id === sessionID;
}

/**
 * Rule 5 on a first line that is longer than the read, or still being written: the record's
 * start is enough to say whose format it is. Codex puts `type` second, after `timestamp`; Claude
 * Code puts it in the first few keys of every record type surveyed.
 */
function firstRecordPrefixMatches(agent: AgentKind, head: string): boolean {
    const start = head.trimStart();
    if (!start.startsWith('{')) return false;
    const window = start.slice(0, 300);
    return agent === 'claude' ? /"type"\s*:\s*"/.test(window) : /"type"\s*:\s*"session_meta"/.test(window);
}

/** Rules 4 and 5 on an opened file. */
function checkOpened(
    fd: number,
    agent: AgentKind,
    sessionID: string,
    content: boolean
): { readonly ok: true; readonly stat: fs.Stats } | { readonly ok: false; readonly reason: TranscriptRefusal } {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { ok: false, reason: 'not-a-file' };
    if (!content || stat.size === 0) return { ok: true, stat };
    // A Claude Code first record is under 300 bytes, so the first read is small; only a longer
    // first line (Codex's `session_meta`, about 20 KiB) reads on, up to the cap.
    const readHead = (bytes: number): Buffer => {
        const buffer = Buffer.alloc(Math.min(bytes, stat.size));
        return buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, 0));
    };
    let head = readHead(FIRST_RECORD_PEEK_BYTES);
    if (head.indexOf(0x0a) < 0 && head.length < stat.size) head = readHead(FIRST_RECORD_READ_BYTES);
    const newline = head.indexOf(0x0a);
    const matches =
        newline >= 0
            ? firstRecordMatches(agent, sessionID, head.subarray(0, newline).toString('utf8'))
            : firstRecordPrefixMatches(agent, head.toString('utf8'));
    return matches ? { ok: true, stat } : { ok: false, reason: 'not-a-transcript' };
}

/**
 * All five rules. Never throws: a path that cannot be resolved for another reason than being
 * absent (a symlink loop, a folder it may not enter) is `not-a-file`, and an error once the file
 * is open reads as the file being absent, so it is tried again later rather than kept.
 */
export function checkTranscriptPath(input: TranscriptCheckInput): TranscriptCheck {
    const { agent, sessionID, root } = input;
    if (root === null) return { ok: false, reason: 'no-root' };
    if (!isTranscriptSessionID(sessionID)) return { ok: false, reason: 'bad-session-id' };
    if (typeof input.path !== 'string' || !wellFormed(input.path)) return { ok: false, reason: 'malformed' };
    const path = normalize(input.path);
    if (!isTranscriptFileName(agent, sessionID, basename(path))) return { ok: false, reason: 'wrong-name' };

    const rootReal = canonicalPath(root);
    if (rootReal === null) return { ok: false, reason: 'missing' };

    let real: string;
    try {
        real = fs.realpathSync(path);
    } catch (error) {
        const code = errorCode(error);
        // A symlink loop, a folder it may not enter: nothing a wait would fix.
        if (code !== 'ENOENT' && code !== 'ENOTDIR') return { ok: false, reason: 'not-a-file' };
        // No file: where it WOULD be decides between waiting for it and refusing it.
        const future = canonicalPath(path);
        return future !== null && isInside(rootReal, future)
            ? { ok: false, reason: 'missing' }
            : { ok: false, reason: 'outside-root' };
    }
    if (!isInside(rootReal, real)) return { ok: false, reason: 'outside-root' };
    if (!isTranscriptFileName(agent, sessionID, basename(real))) return { ok: false, reason: 'wrong-name' };

    let fd: number;
    try {
        // O_NOFOLLOW: `real` has no symlink left, so one here was swapped in after the realpath.
        // O_NONBLOCK: a FIFO named like a transcript must not hang the daemon on open.
        fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    } catch (error) {
        const code = errorCode(error);
        if (code === 'ENOENT') return { ok: false, reason: 'missing' };
        if (code === 'ELOOP' || code === 'EISDIR' || code === 'ENXIO') return { ok: false, reason: 'not-a-file' };
        return { ok: false, reason: 'missing' };
    }
    try {
        const opened = checkOpened(fd, agent, sessionID, input.content ?? true);
        if (!opened.ok) return opened;
        return { ok: true, path: real, dev: opened.stat.dev, ino: opened.stat.ino, size: opened.stat.size };
    } catch {
        return { ok: false, reason: 'missing' };
    } finally {
        fs.closeSync(fd);
    }
}
