/**
 * Following one transcript (CHAT-VIEW.md §3.3 "Following"): the daemon's one reader of a file
 * while any connection follows it, shared by every follower.
 *
 * A follower starts from a window of the file's newest turns, so it holds the same reducer a
 * window would (`readWindowFromHandle`), and from then on reads only what is appended:
 *
 *   - a watch on the file (kqueue on macOS), coalesced for 150 ms, because Claude appends a few
 *     records per tool call and a busy turn would otherwise read once per record;
 *   - a 2 s poll as well, because a watch can be lost (an editor's atomic replace, a full disk);
 *   - each read is one open (no symlink followed, never blocking on a FIFO), one `fstat` and,
 *     when the file grew, one read of `[offset, size)`. A line caught mid-write waits for the next
 *     read. A new identity or a smaller size is `transcript-reset replaced`, a missing file
 *     `gone`; either ends the follower.
 *
 * Reads, catch-ups and new listeners take turns (`exclusive`), so a connection that starts
 * following is answered with everything since its cursor and then hears every later read, never
 * one twice and never one missed.
 *
 * **Catching up** a new listener from its cursor (`after`) needs no read of the past: every item
 * the reducer holds knows the offsets of the lines that built it, so the gap is exactly the items
 * with a line at or after `after` (a tool whose result landed after it, a turn closed by a prompt
 * after it), in list order, plus the ids removed by reads that ended after it. That holds while
 * `after` lies inside what the reducer covers; a cursor from before (a phone back after a long
 * sleep) is caught up by a one-off reducer from the window ending at `after`, as long as the gap
 * is within one window's scan budget, and is told `stale` past that.
 */

import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';

import { TRANSCRIPT_APPENDED_MESSAGE, TRANSCRIPT_RESET_MESSAGE, type JsonObject, type TranscriptResetReason } from '@kelpi/protocol';
import { TRANSCRIPT_LIMITS, encodeCursor, fileIdentity, type ChatItem, type NormaliserOptions, type TranscriptAgent, type TranscriptNormaliser } from '@kelpi/core/transcript';
import { feedRange, readWindowFromHandle } from '@kelpi/core/transcript/file';

import type { ItemIndex } from './item-index.js';

/** A checked file: where it is and which inode it was when checked. */
export interface FollowedFile {
    readonly agent: TranscriptAgent;
    readonly path: string;
    readonly dev: number;
    readonly ino: number;
}

export interface FollowTiming {
    /** Watch events within this window are one read (§3.6: 150 ms). */
    readonly coalesceMs: number;
    /** The safety poll (§3.6: 2 s). */
    readonly pollMs: number;
    /** How long a follower outlives its pane's agent (§3.6: 30 s). */
    readonly lingerMs: number;
}

export const DEFAULT_FOLLOW_TIMING: FollowTiming = { coalesceMs: 150, pollMs: 2000, lingerMs: 30_000 };

/** Watches `path`, calling `changed` on any change; returns the stop function, or null when it cannot. */
export type WatchFile = (path: string, changed: () => void) => (() => void) | null;

export type FollowListener = (message: JsonObject) => void;

export interface FollowerHost {
    readonly index: ItemIndex;
    readonly timing: FollowTiming;
    readonly watch: WatchFile | null;
    readonly normaliser: NormaliserOptions;
    readonly log: (line: string) => void;
    /** The follower ended (reset, or its last listener left): forget it. */
    released(follower: Follower): void;
}

/** Removal reads remembered for catching a listener up. Older gaps are caught up another way. */
const REMOVALS_KEPT = 256;
/** Consecutive failed reads (an I/O error, not a reset) before a follower gives up as `gone`. */
const FAILURES_TOLERATED = 3;

/** Opens `file` read-only, no link followed, never blocking; null unless it is still that inode. */
export async function openChecked(file: Pick<FollowedFile, 'path' | 'dev' | 'ino'>): Promise<FileHandle | null> {
    let handle: FileHandle;
    try {
        handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch {
        return null;
    }
    try {
        const info = await handle.stat();
        if (info.isFile() && info.dev === file.dev && info.ino === file.ino) return handle;
    } catch {
        // closed below
    }
    await handle.close();
    return null;
}

export type CatchUp =
    | { readonly kind: 'items'; readonly items: readonly ChatItem[]; readonly removed: readonly string[] }
    | { readonly kind: 'refused'; readonly reason: 'replaced' | 'bad-cursor' | 'stale' };

export class Follower {
    readonly listeners = new Set<FollowListener>();
    disposed = false;

    private chain: Promise<unknown> = Promise.resolve();
    private queued = false;
    private failures = 0;
    private stopWatch: (() => void) | null = null;
    private poll: ReturnType<typeof setInterval> | null = null;
    private coalesce: ReturnType<typeof setTimeout> | null = null;
    private linger: ReturnType<typeof setTimeout> | null = null;
    private readonly removals: { readonly end: number; readonly ids: readonly string[] }[] = [];

    private constructor(
        readonly key: string,
        readonly paneID: string,
        readonly thread: string,
        /** The pane's session when the follower started: a subagent thread ends with it. */
        readonly sessionID: string,
        readonly file: FollowedFile,
        readonly identity: string,
        readonly normaliser: TranscriptNormaliser,
        /** Where the reducer's items start: a listener from before this is caught up another way. */
        private readonly coverage: number,
        private offset: number,
        private readonly host: FollowerHost
    ) {}

    /**
     * A follower for `file`, holding the reducer of its newest window. Null when the file is no
     * longer the checked inode, or its window cannot be read.
     */
    static async start(
        key: string,
        paneID: string,
        thread: string,
        sessionID: string,
        file: FollowedFile,
        host: FollowerHost
    ): Promise<Follower | null> {
        const handle = await openChecked(file);
        if (handle === null) return null;
        try {
            const read = await readWindowFromHandle(handle, file.agent, host.normaliser);
            if (!read.ok) return null;
            host.index.record(read.identity, read.normaliser, read.window.items);
            const follower = new Follower(key, paneID, thread, sessionID, file, read.identity, read.normaliser, read.start, read.end, host);
            follower.arm();
            return follower;
        } finally {
            await handle.close();
        }
    }

    /** Where the next read starts, as a cursor. */
    get newer(): string {
        return encodeCursor(this.identity, this.offset);
    }

    /** The bytes read so far (tests). */
    get position(): number {
        return this.offset;
    }

    private arm(): void {
        if (this.host.watch !== null) {
            try {
                this.stopWatch = this.host.watch(this.file.path, () => this.schedule());
            } catch {
                this.stopWatch = null;
            }
        }
        this.poll = setInterval(() => this.schedule(0), this.host.timing.pollMs);
        this.poll.unref?.();
    }

    /** Runs `task` after every read and task queued before it. */
    exclusive<T>(task: () => Promise<T>): Promise<T> {
        const run = this.chain.then(task, task);
        this.chain = run.then(
            () => undefined,
            () => undefined
        );
        return run;
    }

    /** A read soon: coalesced with any other asked for within `delay`. */
    schedule(delay = this.host.timing.coalesceMs): void {
        if (this.disposed || this.coalesce !== null) return;
        this.coalesce = setTimeout(() => {
            this.coalesce = null;
            this.pump();
        }, delay);
        this.coalesce.unref?.();
    }

    private pump(): void {
        if (this.disposed || this.queued) return;
        this.queued = true;
        this.exclusive(async () => {
            this.queued = false;
            await this.read();
        }).catch((error: unknown) => this.failed(error));
    }

    /**
     * Reads what was appended and tells every listener. Call inside `exclusive`. A reset ends the
     * follower; an I/O error is retried by the next poll a few times, then ends it as `gone`.
     */
    async read(): Promise<void> {
        if (this.disposed) return;
        let handle: FileHandle;
        try {
            handle = await open(this.file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ENOENT' || code === 'ENOTDIR') this.reset('gone');
            else if (code === 'ELOOP') this.reset('replaced');
            else this.failed(error);
            return;
        }
        try {
            const info = await handle.stat();
            if (!info.isFile() || fileIdentity(info) !== this.identity || info.size < this.offset) {
                this.reset('replaced');
                return;
            }
            if (info.size > this.offset) this.offset = await feedRange(handle, this.normaliser, this.offset, info.size);
            this.failures = 0;
        } catch (error) {
            this.failed(error);
            return;
        } finally {
            await handle.close();
        }
        const { items, removed } = this.normaliser.take();
        if (items.length === 0 && removed.length === 0) return;
        this.host.index.record(this.identity, this.normaliser, items);
        if (removed.length > 0) {
            this.removals.push({ end: this.offset, ids: removed });
            if (this.removals.length > REMOVALS_KEPT) this.removals.shift();
        }
        this.emit({
            type: TRANSCRIPT_APPENDED_MESSAGE,
            paneID: this.paneID,
            thread: this.thread,
            items: items as unknown as JsonObject[],
            removed,
            newer: this.newer,
            pending: this.normaliser.pending
        });
    }

    private failed(error: unknown): void {
        this.failures += 1;
        this.host.log(`transcript: read of pane ${this.paneID} (${this.thread}) failed: ${error instanceof Error ? error.message : String(error)}`);
        if (this.failures >= FAILURES_TOLERATED) this.reset('gone');
    }

    private emit(message: JsonObject): void {
        for (const listener of [...this.listeners]) {
            try {
                listener(message);
            } catch (error) {
                this.host.log(`transcript: a follower's listener threw: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    }

    /**
     * What a listener whose cursor is at `after` has not seen. Call inside `exclusive`, after a
     * `read()`, so it is everything up to `newer`.
     */
    async catchUp(after: number): Promise<CatchUp> {
        if (after > this.offset) return { kind: 'refused', reason: 'bad-cursor' };
        if (after >= this.covered()) {
            const items = this.normaliser.items().filter((item) => this.normaliser.sourcesOf(item.id).some((offset) => offset >= after));
            const removed = new Set<string>();
            for (const removal of this.removals) if (removal.end > after) for (const id of removal.ids) removed.add(id);
            return { kind: 'items', items, removed: [...removed] };
        }
        if (this.offset - after > TRANSCRIPT_LIMITS.scanBytes) return { kind: 'refused', reason: 'stale' };
        // Before what the shared reducer holds: a reducer of its own, from the window that ends
        // at `after`, fed up to where the shared one is, so the events go on from there.
        const handle = await openChecked(this.file);
        if (handle === null) return { kind: 'refused', reason: 'stale' };
        try {
            const back = await readWindowFromHandle(handle, this.file.agent, { ...this.host.normaliser, before: encodeCursor(this.identity, after), turns: 1 });
            if (!back.ok) return { kind: 'refused', reason: back.reason };
            await feedRange(handle, back.normaliser, after, this.offset);
            const { removed } = back.normaliser.take();
            const items = back.normaliser.items().filter((item) => back.normaliser.sourcesOf(item.id).some((offset) => offset >= after));
            this.host.index.record(this.identity, back.normaliser, items);
            return { kind: 'items', items, removed };
        } finally {
            await handle.close();
        }
    }

    /**
     * The earliest offset the shared reducer still holds every item from: the window it started
     * from, or later once it began forgetting its oldest items.
     */
    private covered(): number {
        const items = this.normaliser.items();
        const first = items[0];
        if (first === undefined || items.length < TRANSCRIPT_LIMITS.reducerItems) return this.coverage;
        return Math.max(this.coverage, (this.normaliser.createdAt(first.id) ?? this.coverage) + 1);
    }

    /** The pane's agent ended: keep reading for the grace, then let it go unless it came back. */
    lingerThen(check: () => void): void {
        if (this.disposed || this.linger !== null) return;
        this.linger = setTimeout(() => {
            this.linger = null;
            check();
        }, this.host.timing.lingerMs);
        this.linger.unref?.();
    }

    stopLinger(): void {
        if (this.linger === null) return;
        clearTimeout(this.linger);
        this.linger = null;
    }

    get lingering(): boolean {
        return this.linger !== null;
    }

    /** Tells every listener the file is gone or another one, and ends. */
    reset(reason: TranscriptResetReason): void {
        if (this.disposed) return;
        this.emit({ type: TRANSCRIPT_RESET_MESSAGE, paneID: this.paneID, thread: this.thread, reason });
        this.dispose();
    }

    remove(listener: FollowListener): void {
        this.listeners.delete(listener);
        if (this.listeners.size === 0) this.dispose();
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.listeners.clear();
        try {
            this.stopWatch?.();
        } catch {
            // a watcher already closed
        }
        this.stopWatch = null;
        if (this.poll !== null) clearInterval(this.poll);
        if (this.coalesce !== null) clearTimeout(this.coalesce);
        this.stopLinger();
        this.poll = null;
        this.coalesce = null;
        this.host.released(this);
    }
}
