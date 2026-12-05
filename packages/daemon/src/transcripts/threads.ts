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
 *
 *     A subagent that is still RUNNING has no agent id in the parent's file yet: the Agent call's
 *     result names it only when the subagent ends. Beside each subagent's file Claude Code writes
 *     `agent-<agent id>.meta.json`, whose `toolUseId` is the parent's Agent call (929 of 938 such
 *     files on the machine surveyed, structure only). So a thread may also be named by that call
 *     id (`toolu_…`, T8: a running Agent row opens its chat while it works): the meta files of
 *     THIS session's `subagents` folder are read (64 KiB each at most, one listing cached by the
 *     folder's mtime), the one naming the call gives the agent id, and that agent's file is then
 *     checked exactly as above. A call id no meta file names is no transcript.
 *   - (Codex, continued) an older child names its parent only in
 *     `source.subagent.thread_spawn.parent_thread_id`, which counts the same.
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

/** A meta file is a few hundred bytes; anything past this is not one. */
const META_FILE_BYTES = 64 * 1024;
/** A session with more subagents than this is read no further for a call id. */
const META_FILES_MAX = 4000;
const AGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Each subagents folder's call-id-to-agent map, as of the folder's mtime. */
const toolUseMaps = new Map<string, { readonly mtimeMs: number; readonly byToolUse: ReadonlyMap<string, string> }>();

/** The agent id whose `.meta.json` names `toolUseID` as its parent call, in `folder`, or null. */
function agentForToolUse(folder: string, toolUseID: string): string | null {
    let mtimeMs: number;
    let names: string[];
    try {
        mtimeMs = fs.statSync(folder).mtimeMs;
        const held = toolUseMaps.get(folder);
        if (held !== undefined && held.mtimeMs === mtimeMs) return held.byToolUse.get(toolUseID) ?? null;
        names = fs.readdirSync(folder);
    } catch {
        return null;
    }
    const byToolUse = new Map<string, string>();
    let read = 0;
    for (const name of names) {
        if (!name.startsWith('agent-') || !name.endsWith('.meta.json')) continue;
        const agentID = name.slice('agent-'.length, -'.meta.json'.length);
        if (!AGENT_ID.test(agentID)) continue;
        if ((read += 1) > META_FILES_MAX) break;
        const opened = openRegular(join(folder, name));
        if (opened === null) continue;
        try {
            if (opened.stat.size > META_FILE_BYTES) continue;
            const buffer = Buffer.alloc(opened.stat.size);
            fs.readSync(opened.fd, buffer, 0, buffer.length, 0);
            const meta: unknown = JSON.parse(buffer.toString('utf8'));
            const toolUse = isRecord(meta) ? meta['toolUseId'] : undefined;
            if (typeof toolUse === 'string' && toolUse !== '') byToolUse.set(toolUse, agentID);
        } catch {
            // Not a meta file this reader understands: skipped.
        } finally {
            fs.closeSync(opened.fd);
        }
    }
    toolUseMaps.set(folder, { mtimeMs, byToolUse });
    if (toolUseMaps.size > 64) {
        const oldest = toolUseMaps.keys().next().value;
        if (oldest !== undefined) toolUseMaps.delete(oldest);
    }
    return byToolUse.get(toolUseID) ?? null;
}

function claudeThread(main: PaneTranscript, requested: string): PaneTranscript | null {
    const folder = join(dirname(main.path), main.sessionID, 'subagents');
    let thread = requested;
    if (!fs.existsSync(join(folder, `agent-${thread}.jsonl`))) {
        // A running subagent, named by the parent's Agent call (see the file comment).
        let folderReal: string;
        try {
            folderReal = fs.realpathSync(folder);
        } catch {
            return null;
        }
        const agentID = agentForToolUse(folderReal, requested);
        if (agentID === null) return null;
        thread = agentID;
    }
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
        // Older children (before about 0.140, T8's survey) carry neither: their parent is only in
        // `source.subagent.thread_spawn.parent_thread_id`.
        const source = payload['source'];
        const spawn = isRecord(source) && isRecord(source['subagent']) ? source['subagent']['thread_spawn'] : undefined;
        const spawnedBy = isRecord(spawn) ? spawn['parent_thread_id'] : undefined;
        const linked = payload['session_id'] === main.sessionID || payload['parent_thread_id'] === main.sessionID || spawnedBy === main.sessionID;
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
