/**
 * A subagent's transcript, by thread id (CHAT-VIEW.md §3.2 `thread`, §4 rule 1).
 *
 * A phone names a thread, never a path: `main` is the pane's own session, anything else is the id
 * of a subagent that session ran, already checked against `^[A-Za-z0-9_-]{1,64}$` by the
 * protocol. The daemon finds the file from the main transcript it already trusts:
 *
 *   - **Claude Code** keeps a session's subagents beside it, one file each:
 *     `<project folder>/<session id>/subagents/agent-<agent id>.jsonl` (§1.2 "Subagents"). The
 *     path is built, never searched, and then held to the same rules as a hook's path: with
 *     symlinks resolved it is inside that `subagents` folder and still named for the thread, it
 *     is a regular file opened without following a link, and its first record is a Claude record
 *     of that agent (`agentId`) and session (`sessionId`) wherever it says.
 *   - **Codex** writes each subagent thread to a rollout of its own, found by its id under the
 *     pane's profile's `sessions` folder by the same lookup the locator uses (every result has
 *     passed `checkTranscriptPath`). Being a Codex session is not enough: its `session_meta` must
 *     name this pane's session as its root (`session_id`) or its parent (`parent_thread_id`), so
 *     a phone cannot read some other session's rollout by guessing a thread id.
 *
 * Anything that fails is null: the verbs answer `no-transcript`, and nothing says why to the
 * phone, so a probe learns nothing about the disk.
 */

import * as fs from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { readRecordAt } from '@kelpi/core/transcript/file';

import type { PaneTranscript } from './locator.js';
import type { TranscriptLookup } from './lookup.js';
import { FIRST_RECORD_READ_BYTES, isInside, isTranscriptSessionID } from './validate.js';

/** The first record of a subagent file is small; a Codex `session_meta` runs to about 27 KiB. */
const META_READ_BYTES = 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Opens `path` for reading without following a link or blocking on a FIFO; null when not a regular file. */
function openRegular(path: string): { readonly fd: number; readonly stat: fs.Stats } | null {
    let fd: number;
    try {
        fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    } catch {
        return null;
    }
    try {
        const stat = fs.fstatSync(fd);
        if (stat.isFile()) return { fd, stat };
    } catch {
        // fall through to close
    }
    fs.closeSync(fd);
    return null;
}

/** The first line of an open file, parsed; undefined for an empty file, null when it does not parse. */
function firstRecord(fd: number, size: number): unknown {
    if (size === 0) return undefined;
    const buffer = Buffer.alloc(Math.min(size, FIRST_RECORD_READ_BYTES));
    const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const head = buffer.subarray(0, read);
    const newline = head.indexOf(0x0a);
    if (newline < 0) return null;
    try {
        return JSON.parse(head.subarray(0, newline).toString('utf8'));
    } catch {
        return null;
    }
}

function claudeThread(main: PaneTranscript, thread: string): PaneTranscript | null {
    const folder = join(dirname(main.path), main.sessionID, 'subagents');
    const name = `agent-${thread}.jsonl`;
    let folderReal: string;
    let real: string;
    try {
        folderReal = fs.realpathSync(folder);
        real = fs.realpathSync(join(folder, name));
    } catch {
        return null;
    }
    if (!isInside(folderReal, real) || basename(real) !== name) return null;
    const opened = openRegular(real);
    if (opened === null) return null;
    try {
        const record = firstRecord(opened.fd, opened.stat.size);
        if (record !== undefined) {
            if (!isRecord(record) || typeof record['type'] !== 'string') return null;
            const agentID = record['agentId'];
            const sessionID = record['sessionId'];
            if (agentID !== undefined && agentID !== thread) return null;
            if (sessionID !== undefined && sessionID !== main.sessionID) return null;
        }
        return { agent: 'claude', sessionID: thread, path: real, dev: opened.stat.dev, ino: opened.stat.ino, size: opened.stat.size };
    } finally {
        fs.closeSync(opened.fd);
    }
}

async function codexThread(main: PaneTranscript, thread: string, root: string | null, lookup: TranscriptLookup): Promise<PaneTranscript | null> {
    if (root === null || !isTranscriptSessionID(thread)) return null;
    const found = await lookup.find({ agent: 'codex', sessionID: thread, root });
    if (found === null) return null;
    let handle;
    try {
        handle = await open(found.path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    } catch {
        return null;
    }
    try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.dev !== found.dev || stat.ino !== found.ino) return null;
        const record = await readRecordAt(handle, 0, META_READ_BYTES);
        const payload = isRecord(record) ? record['payload'] : undefined;
        if (!isRecord(record) || record['type'] !== 'session_meta' || !isRecord(payload)) return null;
        const linked = payload['session_id'] === main.sessionID || payload['parent_thread_id'] === main.sessionID;
        if (!linked || payload['id'] === main.sessionID) return null;
        return { agent: 'codex', sessionID: thread, path: found.path, dev: stat.dev, ino: stat.ino, size: stat.size };
    } finally {
        await handle.close();
    }
}

/**
 * The transcript of `thread` in the session whose main transcript is `main`, checked, or null.
 * `codexRoot` is the pane's profile's `<CODEX_HOME>/sessions` (null when it has none).
 */
export async function resolveThread(
    main: PaneTranscript,
    thread: string,
    codexRoot: string | null,
    lookup: TranscriptLookup
): Promise<PaneTranscript | null> {
    if (thread === 'main') return main;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(thread) || thread === main.sessionID) return null;
    return main.agent === 'claude' ? claudeThread(main, thread) : codexThread(main, thread, codexRoot, lookup);
}
