/**
 * Reading transcripts from disk (CHAT-VIEW.md §3.3): a window from the end, paging back, and
 * following what is appended. Node only (`node:fs`), so it is its own subpath,
 * `@kelpi/core/transcript/file`, and the browser-safe model never drags it into a bundle.
 *
 * ## Never read a whole file
 *
 * Transcripts run to 143 MB (Claude) and 581 MB (Codex) on the machine surveyed, with single
 * lines of 5 MB. A window is found from the end:
 *
 *   1. **Backwards.** Read 256 KB chunks from the cursor (or the end) towards the start,
 *      splitting lines as they come, and look at each line's first 512 bytes only (the prefix
 *      classifier). A line that may start a turn (a Claude `user` record that is not a tool
 *      result, a Codex `task_started`) is parsed to be sure, with the reducer's own test, so
 *      the finder and the reducer cannot disagree about where turns begin. Stop at the start of
 *      the `turns`th turn, after `scanBytes`, or at the start of the file.
 *   2. **Forwards.** Feed the lines from there to the cursor into a fresh reducer, the same
 *      one a follower uses. Noise lines are skipped on their prefix without being decoded.
 *   3. **Trim** to `windowItems`, starting later at a cut that keeps calls with their results.
 *
 * A turn longer than `scanBytes` is entered at a safe cut (before a new Claude message, before
 * a Codex item), and the finder keeps walking back with the prefix test alone (`turnSearchBytes`)
 * to learn which turn that is, so the window's items carry the turn id the older page will.
 *
 * ## Following
 *
 * `TranscriptTail` holds the reducer a window left behind and reads `[offset, size)` whenever
 * asked: whole lines are fed, a partial last line (caught mid-write) waits for the next read,
 * a new file identity or a smaller size is a reset. The daemon (T4) owns the watching and the
 * timers; this owns the bytes.
 */

import { open, stat, type FileHandle } from 'node:fs/promises';

import { claudeTurnStart } from './claude.js';
import { classifyClaudeLine, classifyCodexLine, claudeMessageId, linePrefix } from './classify.js';
import { codexTurnStart } from './codex.js';
import { createNormaliser } from './create.js';
import { decodeCursor, encodeCursor, fileIdentity } from './cursor.js';
import { TRANSCRIPT_LIMITS } from './limits.js';
import type { NormaliserOptions, TranscriptNormaliser } from './normaliser.js';
import type { ChatDelta, ChatItem, Cursor, TranscriptAgent, TranscriptWindow } from './types.js';

export { createNormaliser };

const NEWLINE = 10;

async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
    const buffer = Buffer.allocUnsafe(length);
    let filled = 0;
    while (filled < length) {
        const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled);
        if (bytesRead === 0) break;
        filled += bytesRead;
    }
    return filled === length ? buffer : buffer.subarray(0, filled);
}

// ── forwards ────────────────────────────────────────────────────────────────────────

/**
 * Splits a byte stream into lines and feeds them to a reducer, deciding each line's fate from
 * its first bytes: a skipped line is never buffered, a `light` one keeps only its head, and a
 * line past `lineBytes` stops being buffered the moment it gets there.
 */
class ForwardScanner {
    private lineStart: number;
    private length = 0;
    private parts: Buffer[] = [];
    private partsLength = 0;
    private mode: 'head' | 'collect' | 'skip' | 'light' | 'big' = 'head';
    private prefix = '';
    /** The offset just past the last whole line fed. */
    consumed: number;

    constructor(
        private readonly target: TranscriptNormaliser,
        start: number
    ) {
        this.lineStart = start;
        this.consumed = start;
    }

    push(chunk: Buffer, chunkOffset: number): void {
        let i = 0;
        while (i < chunk.length) {
            const nl = chunk.indexOf(NEWLINE, i);
            const end = nl === -1 ? chunk.length : nl;
            if (end > i) this.append(chunk.subarray(i, end));
            if (nl === -1) return;
            this.finish();
            i = nl + 1;
            this.lineStart = chunkOffset + i;
            this.consumed = this.lineStart;
        }
    }

    private append(piece: Buffer): void {
        this.length += piece.length;
        switch (this.mode) {
            case 'head':
                this.parts.push(piece);
                this.partsLength += piece.length;
                if (this.partsLength >= TRANSCRIPT_LIMITS.prefixBytes) this.decide();
                return;
            case 'collect':
                if (this.length > TRANSCRIPT_LIMITS.lineBytes) {
                    this.mode = 'big';
                    this.parts = [];
                    this.partsLength = 0;
                    return;
                }
                this.parts.push(piece);
                this.partsLength += piece.length;
                return;
            case 'light': {
                const room = TRANSCRIPT_LIMITS.compactedPrefixBytes - this.partsLength;
                if (room > 0) {
                    const take = piece.subarray(0, room);
                    this.parts.push(take);
                    this.partsLength += take.length;
                }
                return;
            }
            default:
                return;
        }
    }

    private decide(): void {
        const head = this.parts.length === 1 ? (this.parts[0] as Buffer) : Buffer.concat(this.parts, this.partsLength);
        this.parts = [head];
        this.prefix = linePrefix(head, 0, head.length);
        const action = this.target.lineAction(this.prefix);
        if (action === 'skip') {
            this.mode = 'skip';
            this.parts = [];
            this.partsLength = 0;
        } else if (action === 'light') {
            this.mode = 'light';
            if (this.partsLength > TRANSCRIPT_LIMITS.compactedPrefixBytes) {
                this.parts = [head.subarray(0, TRANSCRIPT_LIMITS.compactedPrefixBytes)];
                this.partsLength = TRANSCRIPT_LIMITS.compactedPrefixBytes;
            }
        } else {
            this.mode = this.length > TRANSCRIPT_LIMITS.lineBytes ? 'big' : 'collect';
        }
    }

    private finish(): void {
        if (this.length > 0) {
            if (this.mode === 'head') this.decide();
            const bytes = (): Buffer => (this.parts.length === 1 ? (this.parts[0] as Buffer) : Buffer.concat(this.parts, this.partsLength));
            switch (this.mode) {
                case 'collect': {
                    const line = bytes();
                    this.target.feedBytes(line, 0, line.length, this.lineStart);
                    break;
                }
                case 'light': {
                    const head = bytes();
                    this.target.feedOversized(head.toString('utf8'), this.lineStart, this.length);
                    break;
                }
                case 'big':
                    this.target.feedOversized(this.prefix, this.lineStart, this.length);
                    break;
                default:
                    break;
            }
        }
        this.length = 0;
        this.parts = [];
        this.partsLength = 0;
        this.mode = 'head';
        this.prefix = '';
    }
}

/**
 * Feeds the whole lines of `[from, to)` to `target`. Returns the offset just past the last
 * whole line: a line still being written at `to` is left for the next read.
 */
export async function feedRange(handle: FileHandle, target: TranscriptNormaliser, from: number, to: number): Promise<number> {
    const scanner = new ForwardScanner(target, from);
    let position = from;
    while (position < to) {
        const length = Math.min(TRANSCRIPT_LIMITS.chunkBytes, to - position);
        const chunk = await readAt(handle, position, length);
        if (chunk.length === 0) break;
        scanner.push(chunk, position);
        position += chunk.length;
    }
    return scanner.consumed;
}

// ── backwards ───────────────────────────────────────────────────────────────────────

interface BackLine {
    readonly start: number;
    readonly end: number;
    readonly prefix: string;
    /** The whole line, supplied on a second visit when the visitor asked for it. */
    readonly text?: string;
}

type BackVerdict = 'continue' | 'stop' | 'need-text';

/**
 * Visits the whole lines of `[0, end)` newest first, until the visitor says stop or `limit`
 * bytes have been read. Each line is seen by its prefix; a visitor that answers `need-text` is
 * called again with the decoded line (lines over `lineBytes` never get text). Returns how far
 * back it got: the start of the earliest line visited, and whether that was the file's start.
 */
async function scanBackward(
    handle: FileHandle,
    end: number,
    limit: number,
    visit: (line: BackLine) => BackVerdict
): Promise<{ readonly earliest: number; readonly reachedStart: boolean; readonly read: number }> {
    const prefixBytes = TRANSCRIPT_LIMITS.prefixBytes;
    let position = end;
    let lineEnd = end;
    let right: Buffer = Buffer.alloc(0);
    let earliest = end;
    let read = 0;

    const call = async (start: number, stop: number, view: Buffer, viewStart: number): Promise<BackVerdict> => {
        const index = start - viewStart;
        const prefix = linePrefix(view, index, Math.min(view.length, index + (stop - start)));
        const line: BackLine = { start, end: stop, prefix };
        let verdict = visit(line);
        if (verdict === 'need-text') {
            if (stop - start > TRANSCRIPT_LIMITS.lineBytes) return 'continue';
            const text =
                index + (stop - start) <= view.length
                    ? view.toString('utf8', index, index + (stop - start))
                    : (await readAt(handle, start, stop - start)).toString('utf8');
            verdict = visit({ ...line, text });
            if (verdict === 'need-text') verdict = 'continue';
        }
        return verdict;
    };

    while (position > 0) {
        if (read >= limit) return { earliest, reachedStart: false, read };
        const readStart = Math.max(0, position - TRANSCRIPT_LIMITS.chunkBytes);
        const chunk = await readAt(handle, readStart, position - readStart);
        read += chunk.length;
        const view = right.length > 0 ? Buffer.concat([chunk, right]) : chunk;
        let searchFrom = chunk.length;
        for (;;) {
            const nl = searchFrom > 0 ? chunk.lastIndexOf(NEWLINE, searchFrom - 1) : -1;
            if (nl === -1) {
                if (readStart === 0 && lineEnd > 0) {
                    earliest = 0;
                    if ((await call(0, lineEnd, view, 0)) === 'stop') return { earliest, reachedStart: true, read };
                }
                break;
            }
            const start = readStart + nl + 1;
            if (start < lineEnd) {
                earliest = start;
                if ((await call(start, lineEnd, view, readStart)) === 'stop') return { earliest, reachedStart: false, read };
            }
            lineEnd = readStart + nl;
            searchFrom = nl;
        }
        right = Buffer.from(chunk.subarray(0, Math.min(prefixBytes, chunk.length)));
        position = readStart;
    }
    return { earliest: 0, reachedStart: true, read };
}

interface StartFound {
    /** Where the window starts. */
    readonly start: number;
    /** The id of the turn the window starts inside, when it does not start at a turn's start. */
    readonly seed: string | null;
    /** Bytes read walking back, the turn search included. */
    readonly scanned: number;
    /** The newest Claude title line seen, when the window itself may not hold one. */
    readonly titleLine: string | null;
}

function parse(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/** Finds where a window ending at `end` starts (§3.3 steps 1 to 3). */
async function findWindowStart(handle: FileHandle, agent: TranscriptAgent, end: number, turns: number, budget: number): Promise<StartFound> {
    const starts: number[] = [];
    let earliestCut = -1;
    let runId: string | null = null;
    let runStart = -1;
    let titleLine: string | null = null;
    let titleWanted = agent === 'claude';

    const scan = await scanBackward(handle, end, budget, (line) => {
        if (agent === 'claude') {
            const kind = classifyClaudeLine(line.prefix);
            if (kind === 'user') {
                if (line.text === undefined) return 'need-text';
                if (claudeTurnStart(parse(line.text)) !== null) {
                    starts.push(line.start);
                    earliestCut = line.start;
                }
            } else if (kind === 'assistant') {
                const id = claudeMessageId(line.prefix) ?? `@${line.start}`;
                if (id !== runId) {
                    if (runStart !== -1) earliestCut = runStart;
                    runId = id;
                }
                runStart = line.start;
            } else if (kind === 'title' && titleWanted) {
                if (line.text === undefined) return 'need-text';
                titleLine = line.text;
                titleWanted = false;
            }
        } else {
            const kind = classifyCodexLine(line.prefix);
            if (kind === 'turn-start') {
                if (line.text === undefined) return 'need-text';
                if (codexTurnStart(parse(line.text)) !== null) {
                    starts.push(line.start);
                    earliestCut = line.start;
                }
            } else if (kind === 'item') {
                earliestCut = line.start;
            }
        }
        return starts.length >= turns ? 'stop' : 'continue';
    });

    if (starts.length >= turns) return { start: starts[turns - 1] as number, seed: null, scanned: scan.read, titleLine };
    if (scan.reachedStart) return { start: 0, seed: null, scanned: scan.read, titleLine };
    const earliestStart = starts[starts.length - 1];
    if (earliestStart !== undefined) return { start: earliestStart, seed: null, scanned: scan.read, titleLine };

    // The newest turn alone is longer than the budget: enter it at a safe cut, and learn
    // which turn it is by walking further back on prefixes alone.
    const start = earliestCut !== -1 ? earliestCut : scan.earliest;
    if (agent === 'codex') return { start, seed: null, scanned: scan.read, titleLine };
    let seed: string | null = null;
    const search = await scanBackward(handle, start, TRANSCRIPT_LIMITS.turnSearchBytes, (line) => {
        if (classifyClaudeLine(line.prefix) !== 'user') return 'continue';
        if (line.text === undefined) return 'need-text';
        seed = claudeTurnStart(parse(line.text));
        return seed !== null ? 'stop' : 'continue';
    });
    if (seed === null) seed = search.reachedStart ? '' : `~${start}`;
    return { start, seed, scanned: scan.read + search.read, titleLine };
}

// ── windows ─────────────────────────────────────────────────────────────────────────

export interface WindowOptions extends NormaliserOptions {
    /** Page back from here (a window's `older`); omitted or null for the end of the file. */
    readonly before?: Cursor | null;
    /** Turns to show (default 2, §3.2 `limit`). */
    readonly turns?: number;
    /** Items at most (default 200). */
    readonly windowItems?: number;
    /** Bytes scanned back at most (default 16 MB). */
    readonly scanBytes?: number;
}

export interface WindowRead {
    readonly ok: true;
    readonly window: TranscriptWindow;
    /**
     * The reducer that built the window, positioned at `window.newer`. A follower continues
     * with it (`TranscriptTail.fromWindow`), so following can never disagree with the window.
     */
    readonly normaliser: TranscriptNormaliser;
    readonly identity: string;
    /** Byte range the window covers. */
    readonly start: number;
    readonly end: number;
    /** Bytes read walking back. */
    readonly scanned: number;
}

export interface WindowRefused {
    readonly ok: false;
    /** `replaced`: the cursor names another file, or a size the file no longer has. */
    readonly reason: 'replaced' | 'bad-cursor';
}

/** True when `offset` starts a line: the file's start, or just after a newline. */
async function startsLine(handle: FileHandle, offset: number): Promise<boolean> {
    if (offset === 0) return true;
    const byte = await readAt(handle, offset - 1, 1);
    return byte[0] === NEWLINE;
}

/** True when the line at `offset` starts a turn, by the reducer's own test. */
async function turnStartsAt(handle: FileHandle, agent: TranscriptAgent, offset: number): Promise<boolean> {
    const head = await readAt(handle, offset, TRANSCRIPT_LIMITS.prefixBytes);
    const prefix = linePrefix(head, 0, head.length);
    const candidate = agent === 'claude' ? classifyClaudeLine(prefix) === 'user' : classifyCodexLine(prefix) === 'turn-start';
    if (!candidate) return false;
    const record = await readRecordAt(handle, offset);
    return agent === 'claude' ? claudeTurnStart(record) !== null : codexTurnStart(record) !== null;
}

/**
 * Claude Code writes an `ai-title` every turn or two, so a window nearly always holds one.
 * When a live window does not, the header still wants a name: look a little further back, on
 * prefixes alone.
 */
const TITLE_SEARCH_BYTES = 2 * 1024 * 1024;

async function findTitleBefore(handle: FileHandle, end: number): Promise<string | null> {
    let found: string | null = null;
    await scanBackward(handle, end, TITLE_SEARCH_BYTES, (line) => {
        if (classifyClaudeLine(line.prefix) !== 'title' || !line.prefix.startsWith('{"type":"ai-title"')) return 'continue';
        if (line.text === undefined) return 'need-text';
        found = line.text;
        return 'stop';
    });
    return found;
}

/** A window of the transcript at `path` (§3.3). */
export async function readTranscriptWindow(path: string, agent: TranscriptAgent, options: WindowOptions = {}): Promise<WindowRead | WindowRefused> {
    const handle = await open(path, 'r');
    try {
        return await readWindowFromHandle(handle, agent, options);
    } finally {
        await handle.close();
    }
}

/** A window of an open transcript. The caller owns the handle (and has checked the path, §3.1). */
export async function readWindowFromHandle(handle: FileHandle, agent: TranscriptAgent, options: WindowOptions = {}): Promise<WindowRead | WindowRefused> {
    const info = await handle.stat();
    const identity = fileIdentity(info);
    const size = info.size;

    let end = size;
    if (options.before !== undefined && options.before !== null) {
        const cursor = decodeCursor(options.before);
        if (cursor === null) return { ok: false, reason: 'bad-cursor' };
        if (cursor.identity !== identity || cursor.offset > size) return { ok: false, reason: 'replaced' };
        if (!(await startsLine(handle, cursor.offset))) return { ok: false, reason: 'bad-cursor' };
        end = cursor.offset;
    }

    const turns = Math.max(1, options.turns ?? TRANSCRIPT_LIMITS.windowTurns);
    const maxItems = Math.max(1, options.windowItems ?? TRANSCRIPT_LIMITS.windowItems);
    const found = await findWindowStart(handle, agent, end, turns, options.scanBytes ?? TRANSCRIPT_LIMITS.scanBytes);

    const normaliser = createNormaliser(agent, options);
    if (found.seed !== null) normaliser.seedTurn(found.seed);
    const consumed = await feedRange(handle, normaliser, found.start, end);

    // The window reaches the live edge when nothing whole lies past what it read.
    const atEnd = end === size;
    if (!atEnd && (await turnStartsAt(handle, agent, end))) normaliser.closeTurnBefore(end);
    if (normaliser.title === null && agent === 'claude') {
        const titleLine = found.titleLine ?? (atEnd ? await findTitleBefore(handle, found.start) : null);
        if (titleLine !== null) normaliser.record(parse(titleLine), 0);
    }
    let start = found.start;
    let items: ChatItem[] = normaliser.items();
    if (!atEnd) items = items.filter((item) => !(item.kind === 'prompt' && item.queued === 'waiting'));
    if (items.length > maxItems) {
        const first = items[items.length - maxItems] as ChatItem;
        const firstOffset = normaliser.createdAt(first.id) ?? start;
        start = normaliser.windowCuts.find((cut) => cut >= firstOffset) ?? firstOffset;
        normaliser.forgetBefore(start);
        items = items.filter((item) => (normaliser.createdAt(item.id) ?? -1) >= start).slice(-maxItems);
    }
    normaliser.take();

    const pending = atEnd ? normaliser.pending : null;
    const window: TranscriptWindow = {
        agent,
        title: normaliser.title,
        items,
        older: start > 0 ? encodeCursor(identity, start) : null,
        newer: encodeCursor(identity, consumed),
        pending: pending !== null && items.some((item) => item.id === pending) ? pending : null
    };
    return { ok: true, window, normaliser, identity, start, end: consumed, scanned: found.scanned };
}

// ── following ───────────────────────────────────────────────────────────────────────

export type TailRead =
    | { readonly kind: 'appended'; readonly delta: ChatDelta; readonly newer: Cursor }
    | { readonly kind: 'reset'; readonly reason: 'replaced' | 'gone' };

/**
 * Follows one transcript file from a position, feeding appended lines to a reducer. Call
 * `read()` whenever the file may have changed (a watch event, a poll); it is cheap when it
 * has not: one `stat`.
 */
export class TranscriptTail {
    private constructor(
        readonly path: string,
        readonly normaliser: TranscriptNormaliser,
        private readonly identity: string,
        private offset: number
    ) {}

    /** Continues from a window, with the reducer that built it. */
    static fromWindow(path: string, read: WindowRead): TranscriptTail {
        return new TranscriptTail(path, read.normaliser, read.identity, read.end);
    }

    /** Follows `path` from `offset` (default the start) with a fresh reducer. */
    static async open(path: string, agent: TranscriptAgent, options: NormaliserOptions = {}, offset = 0): Promise<TranscriptTail> {
        const info = await stat(path);
        return new TranscriptTail(path, createNormaliser(agent, options), fileIdentity(info), offset);
    }

    /** Where the next read starts. */
    get newer(): Cursor {
        return encodeCursor(this.identity, this.offset);
    }

    async read(): Promise<TailRead> {
        let handle: FileHandle;
        try {
            handle = await open(this.path, 'r');
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'reset', reason: 'gone' };
            throw error;
        }
        try {
            const info = await handle.stat();
            if (fileIdentity(info) !== this.identity || info.size < this.offset) return { kind: 'reset', reason: 'replaced' };
            if (info.size > this.offset) this.offset = await feedRange(handle, this.normaliser, this.offset, info.size);
            return { kind: 'appended', delta: this.normaliser.take(), newer: this.newer };
        } finally {
            await handle.close();
        }
    }
}

// ── one record ──────────────────────────────────────────────────────────────────────

/**
 * The record whose line starts at `offset`, parsed, or null when `offset` does not start a
 * line, the line is longer than `maxBytes`, or it does not parse. This is the read behind an
 * image ref (§3.4 step 3) and a `transcript-item` request: one line, checked, bounded.
 */
export async function readRecordAt(handle: FileHandle, offset: number, maxBytes: number = TRANSCRIPT_LIMITS.lineBytes): Promise<unknown> {
    const info = await handle.stat();
    if (!Number.isInteger(offset) || offset < 0 || offset >= info.size) return null;
    if (!(await startsLine(handle, offset))) return null;
    const parts: Buffer[] = [];
    let total = 0;
    let position = offset;
    while (position < info.size) {
        const chunk = await readAt(handle, position, Math.min(TRANSCRIPT_LIMITS.chunkBytes, info.size - position));
        if (chunk.length === 0) return null;
        const nl = chunk.indexOf(NEWLINE);
        const piece = nl === -1 ? chunk : chunk.subarray(0, nl);
        total += piece.length;
        if (total > maxBytes) return null;
        parts.push(piece);
        if (nl !== -1) return parse(Buffer.concat(parts, total).toString('utf8')) ?? null;
        position += chunk.length;
    }
    return null; // the line has no end yet
}
