/**
 * The daemon side of the phone's Chat (CHAT-VIEW.md §3.2 to §3.6, §4): the `transcript-*` verbs
 * behind the WS hub (`ws/sync.ts`), and the image lookup behind `/transcript-assets/`
 * (`./assets.ts`).
 *
 *   window(request)        a window of the pane's transcript, newest turns or `before` a cursor
 *   follow(request, sink)  the gap since `after`, then every append, until closed or reset
 *   item(request)          one item's whole output, input, text or diff
 *   image(pane, thread, ref)  the decoded bytes of one picture in the transcript
 *
 * ## Which file, every time
 *
 * Every call names a pane (and a thread), never a path (§4 rule 1). The file is the pane's
 * `agentTranscriptPath`, which the locator re-checks on every call (`TranscriptLocator.resolve`:
 * symlinks resolved, inside the profile's transcript folder, named for the session, a regular
 * file whose first record is the agent's). It is then opened without following a link and
 * compared by device and inode to what was checked, so nothing can be swapped in between. A
 * subagent thread is found beside it (`./threads.ts`). A cursor names a file only by identity,
 * so a cursor from another file is refused (`replaced`).
 *
 * ## Followers
 *
 * One `Follower` per pane and thread, shared by every connection following it (`./follower.ts`),
 * from the first `follow` until the last connection lets go. It ends early, telling its
 * listeners with `transcript-reset`, when:
 *
 *   - the hooks name another file for the pane (`new-session`: a `/clear`, a resume);
 *   - the file at the path changes identity or shrinks (`replaced`), or goes (`gone`);
 *   - the pane closes (`gone`);
 *   - the pane's agent ends and does not come back within 30 s (`gone`): the agent may still
 *     write its last records after the hook that ended it.
 *
 * ## What never leaves
 *
 * Items are the normaliser's (`@kelpi/core/transcript`), which never carry a path the phone could
 * ask for, base64, or an Edit's `originalFile`; `transcript-item` reads the same lines again and
 * builds its answer field by field (`itemDetail`). Plugins never get here: the hub refuses their
 * sessions before calling in (§4 rule 2).
 */

import type { Profile } from '@kelpi/core/config';
import {
    TRANSCRIPT_LIMITS,
    base64ByteLength,
    decodeCursor,
    fileIdentity,
    itemDetail,
    locateImage,
    parseImageRef,
    sniffImage,
    type ImageMediaType,
    type NormaliserOptions,
    type TranscriptAgent
} from '@kelpi/core/transcript';
import { readRecordAt, readWindowFromHandle } from '@kelpi/core/transcript/file';
import {
    TRANSCRIPT_WIRE_LIMITS,
    type JsonObject,
    type TranscriptErrorCode,
    type TranscriptFileReply,
    type TranscriptFileRequest,
    type TranscriptFollowRequest,
    type TranscriptItemRequest,
    type TranscriptWindowRequest
} from '@kelpi/protocol';
import { createHash } from 'node:crypto';
import { watch as fsWatch } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';

import type { DomainEvent, KelpiStore, Pane, WorkspaceState } from '../store/index.js';
import { findPaneAnywhere, workspaceByID } from '../store/index.js';
import { checkDiffTarget, checkOpenFile, checkViewerFile, isPlainAbsolutePath, type DiffTargetCheck, type OpenFileCheck, type SecretRules } from './file-rules.js';
import { DEFAULT_FOLLOW_TIMING, Follower, openChecked, type FollowListener, type FollowTiming, type FollowerHost, type WatchFile } from './follower.js';
import { ItemIndex, type IndexedItem } from './item-index.js';
import type { PaneTranscript, TranscriptLocator } from './locator.js';
import { createTranscriptLookup, type TranscriptLookup } from './lookup.js';
import { rootFor, transcriptRoots } from './roots.js';
import { resolveThread } from './threads.js';
import { viewerPaneType, type ViewerPanes } from './viewers.js';

export type TranscriptServiceStore = Pick<KelpiStore, 'getState' | 'dispatch' | 'subscribe'>;

export interface TranscriptServiceOptions {
    readonly store: TranscriptServiceStore;
    readonly locator: TranscriptLocator;
    /** For a Codex subagent's root, as the locator works it out (`./roots.ts`). */
    readonly home: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly profiles: () => readonly Profile[];
    /** Agent prose to inert HTML: the daemon passes `renderChatMarkdown` (§5.2). */
    readonly renderMarkdown?: ((markdown: string) => string) | undefined;
    readonly lookup?: TranscriptLookup | undefined;
    readonly log?: ((line: string) => void) | undefined;
    readonly timing?: Partial<FollowTiming> | undefined;
    /** Watching files; null leaves followers on the poll alone. Default `fs.watch`. */
    readonly watch?: WatchFile | null | undefined;
    readonly index?: ItemIndex | undefined;
    /**
     * Phone Chat T6: the viewer panes `transcript-file` opens (`./viewers.ts`). Absent, the verb
     * answers that file viewers are not available.
     */
    readonly viewers?: ViewerPanes | undefined;
    /** Kelpi's own folders (the data and run folders), never shown to a phone (`./file-rules.ts`). */
    readonly kelpiDirs?: readonly string[] | undefined;
}

/** Where a follow's reply and events go. The reply always comes first, then events, in order. */
export interface TranscriptFollowSink {
    reply(reply: JsonObject): void;
    event(message: JsonObject): void;
}

export interface TranscriptFollowHandle {
    /** Stops the events. Idempotent. */
    close(): void;
}

/** One picture from a transcript, decoded and checked. */
export interface TranscriptImage {
    readonly bytes: Buffer;
    /** From the bytes' own magic number, never from the record. */
    readonly mediaType: ImageMediaType;
    readonly width: number | null;
    readonly height: number | null;
    /** sha256 of the bytes, hex: the ETag, and the thumbnail cache's key. */
    readonly hash: string;
}

export interface TranscriptChannel {
    window(request: TranscriptWindowRequest): Promise<JsonObject>;
    /** Calls `sink.reply` exactly once; returns a handle only when it replied `ok`. */
    follow(request: TranscriptFollowRequest, sink: TranscriptFollowSink): Promise<TranscriptFollowHandle | null>;
    item(request: TranscriptItemRequest): Promise<JsonObject>;
    /**
     * `transcript-file` (phone Chat T6): a file the session named, or one in the pane's workspace,
     * checked (`./file-rules.ts`) and opened in a viewer pane that `owner` (the connection's
     * client id) holds; or a picture of the transcript, copied, in an image viewer pane.
     */
    file(request: TranscriptFileRequest, owner: string): Promise<JsonObject>;
    /**
     * May a paired device's `open` put `path` on the Mac (socket-handlers.md §8.1.1)? The same
     * rules as `file` (`checkOpenFile`), judged against `paneID` (its session's names in `thread`,
     * its working directory) and the workspace's roots, or a picture the viewer copied out of a
     * transcript. Answers the real path the Mac should open.
     */
    checkOpen(request: OpenCheckRequest): Promise<OpenFileCheck>;
    /**
     * May a paired device's `diff` open a diff pane on `repoPath` (socket-handlers.md §8.2.1)?
     * `checkDiffTarget`, judged against the workspace's roots and `paneID`'s working directory.
     * Answers the real repository folder and the scope the pane should be opened with.
     */
    checkDiff(request: DiffCheckRequest): Promise<DiffTargetCheck>;
}

/** What `diff` from a paired device is judged against (`TranscriptChannel.checkDiff`). */
export interface DiffCheckRequest {
    /** The workspace the diff pane lands in. */
    readonly workspaceID: string;
    /** The pane it is judged by: the caller's, else the workspace's focused pane; null for none. */
    readonly paneID: string | null;
    /** As the handler resolves it (`resolveDiffTarget`). */
    readonly repoPath: string;
    readonly targetPath?: string | undefined;
}

/** What `open` from a paired device is judged against (`TranscriptChannel.checkOpen`). */
export interface OpenCheckRequest {
    /** The workspace the open lands in. */
    readonly workspaceID: string;
    /** The pane it is judged by: the caller's, else the workspace's focused pane; null for none. */
    readonly paneID: string | null;
    /** Absolute once the caller's pane resolved a relative one (`resolveOpenTarget`). */
    readonly path: string;
    /** Which of the pane's threads named it: `main` or a subagent's id (already checked). */
    readonly thread: string;
}

export interface TranscriptService extends TranscriptChannel {
    image(paneID: string, thread: string, ref: string): Promise<TranscriptImage | null>;
    /** Followers running (tests, logs). */
    readonly followers: number;
    dispose(): void;
}

/** Paging back to find an item the index forgot stops after this many pages. */
const ITEM_SEARCH_PAGES = 64;

export function transcriptFailure(code: TranscriptErrorCode, error: string): JsonObject {
    return { ok: false, error, code };
}

type Resolved =
    | { readonly ok: true; readonly file: PaneTranscript; readonly sessionID: string; readonly root: string | null }
    | { readonly ok: false; readonly reply: JsonObject };

/** The repository or worktree the pane works in, for `FileRef.display`; null leaves it to the session's own directory. */
function workspaceRoot(workspace: WorkspaceState | null, pane: Pane): string | null {
    let best: string | null = null;
    for (const association of workspace?.repoAssociations ?? []) {
        const root = association.worktreePath.replace(/\/+$/, '');
        if (root === '') continue;
        const inside = pane.workingDirectory === root || pane.workingDirectory.startsWith(`${root}/`);
        if (inside && (best === null || root.length > best.length)) best = root;
    }
    return best;
}

/**
 * The folders a phone may open any file in (`transcript-file`, CHAT-VIEW.md §4 rule 4): the
 * workspace's repositories and worktrees, and the directory the pane works in.
 */
function workspaceRootsOf(workspace: WorkspaceState | null, pane: Pane | null): string[] {
    const roots: string[] = [];
    for (const association of workspace?.repoAssociations ?? []) {
        if (association.worktreePath !== '') roots.push(association.worktreePath);
    }
    if (pane !== null && pane.workingDirectory !== '') roots.push(pane.workingDirectory);
    return roots;
}

/** `file` relative to the first root holding it ("docs/rotation.md"), else as it is. */
function displayOf(file: string, roots: readonly string[]): string {
    for (const root of roots) {
        const base = root.replace(/\/+$/, '');
        if (base !== '' && file.startsWith(`${base}/`)) return file.slice(base.length + 1);
    }
    return file;
}

const IMAGE_EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' } as const;

const defaultWatch: WatchFile = (path, changed) => {
    const watcher = fsWatch(path, { persistent: false }, () => changed());
    // A watch that fails (the file went, too many watches) leaves the poll to do the work.
    watcher.on('error', () => watcher.close());
    return () => watcher.close();
};

export function createTranscriptService(options: TranscriptServiceOptions): TranscriptService {
    const { store, locator } = options;
    const log = options.log ?? (() => {});
    const lookup = options.lookup ?? createTranscriptLookup();
    const index = options.index ?? new ItemIndex();
    const timing: FollowTiming = { ...DEFAULT_FOLLOW_TIMING, ...options.timing };
    const followers = new Map<string, Follower>();
    /** Followers being started, by key and inode, so two follows at once share one. */
    const starting = new Map<string, Promise<Follower | null>>();
    let disposed = false;

    const normaliserFor = (root: string | null): NormaliserOptions => ({
        ...(options.renderMarkdown !== undefined ? { renderMarkdown: options.renderMarkdown } : {}),
        root
    });

    const resolve = async (paneID: string, thread: string): Promise<Resolved> => {
        const state = store.getState();
        const location = findPaneAnywhere(state, paneID);
        if (location === null) return { ok: false, reply: transcriptFailure('no-transcript', `pane not found: ${paneID}`) };
        const pane = location.pane;
        if (pane.type !== 'shell' || pane.agentKind === null || pane.agentSessionID === null) {
            return { ok: false, reply: transcriptFailure('no-transcript', `pane '${paneID}' is not running an agent`) };
        }
        const main = locator.resolve(store, paneID);
        if (main === null) return { ok: false, reply: transcriptFailure('no-transcript', `pane '${paneID}' has no transcript yet`) };
        const workspace = workspaceByID(state, location.workspaceID);
        const root = workspaceRoot(workspace, pane);
        if (thread === 'main') return { ok: true, file: main, sessionID: main.sessionID, root };
        const codexRoot = rootFor(
            transcriptRoots({ home: options.home, env: options.env, profiles: options.profiles(), profileName: pane.agentProfileName ?? workspace?.profileName ?? null }),
            'codex'
        );
        const file = await resolveThread(main, thread, codexRoot, lookup);
        if (file === null) return { ok: false, reply: transcriptFailure('no-transcript', `pane '${paneID}' has no subagent '${thread}'`) };
        return { ok: true, file, sessionID: main.sessionID, root };
    };

    /** Runs `use` on the resolved file, opened and checked; the handle is closed after. */
    const withFile = async <T>(
        paneID: string,
        thread: string,
        use: (handle: FileHandle, file: PaneTranscript, root: string | null) => Promise<T>
    ): Promise<T | JsonObject> => {
        const resolved = await resolve(paneID, thread);
        if (!resolved.ok) return resolved.reply;
        const handle = await openChecked(resolved.file);
        if (handle === null) return transcriptFailure('no-transcript', `the transcript of pane '${paneID}' changed while it was opened; try again`);
        try {
            return await use(handle, resolved.file, resolved.root);
        } finally {
            await handle.close();
        }
    };

    const host: FollowerHost = {
        index,
        timing,
        watch: options.watch === undefined ? defaultWatch : options.watch,
        normaliser: normaliserFor(null),
        log,
        released(follower) {
            if (followers.get(follower.key) === follower) followers.delete(follower.key);
        }
    };

    const followerFor = async (key: string, paneID: string, thread: string, resolved: Extract<Resolved, { ok: true }>): Promise<Follower | null> => {
        const existing = followers.get(key);
        if (existing !== undefined && !existing.disposed) {
            if (existing.file.path === resolved.file.path && existing.file.dev === resolved.file.dev && existing.file.ino === resolved.file.ino) return existing;
            // The pane's transcript is another file now: whoever followed the old one starts over.
            existing.reset(existing.file.path === resolved.file.path ? 'replaced' : 'new-session');
        }
        const startKey = `${key}\0${resolved.file.dev}:${resolved.file.ino}`;
        let pending = starting.get(startKey);
        if (pending === undefined) {
            const file = { agent: resolved.file.agent as TranscriptAgent, path: resolved.file.path, dev: resolved.file.dev, ino: resolved.file.ino };
            pending = Follower.start(key, paneID, thread, resolved.sessionID, file, { ...host, normaliser: normaliserFor(resolved.root) }).then(
                (follower) => {
                    if (follower !== null) {
                        if (disposed) follower.dispose();
                        else followers.set(key, follower);
                    }
                    return follower;
                },
                (error: unknown) => {
                    log(`transcript: could not start following pane ${paneID} (${thread}): ${error instanceof Error ? error.message : String(error)}`);
                    return null;
                }
            );
            starting.set(startKey, pending);
            void pending.then(() => starting.delete(startKey));
        }
        return pending;
    };

    /** Is the follower still reading the pane's transcript? Reset or let it linger when not. */
    const check = (follower: Follower): void => {
        if (follower.disposed) return;
        const location = findPaneAnywhere(store.getState(), follower.paneID);
        if (location === null) {
            follower.reset('gone');
            return;
        }
        const pane = location.pane;
        const current = follower.thread === 'main' ? pane.agentTranscriptPath : pane.agentSessionID;
        const mine = follower.thread === 'main' ? follower.file.path : follower.sessionID;
        if (current === mine) {
            follower.stopLinger();
            return;
        }
        if (current === null) {
            follower.lingerThen(() => {
                const again = findPaneAnywhere(store.getState(), follower.paneID)?.pane;
                const now = again === undefined ? null : follower.thread === 'main' ? again.agentTranscriptPath : again.agentSessionID;
                if (now === mine) return;
                follower.reset(now === null ? 'gone' : 'new-session');
            });
            return;
        }
        follower.reset('new-session');
    };

    const unsubscribe = store.subscribe((events: readonly DomainEvent[]) => {
        if (followers.size === 0) return;
        const touched = new Set<string>();
        let removal = false;
        for (const event of events) {
            if (event.kind === 'pane-upserted' || event.kind === 'agent-status-changed') touched.add(event.paneID);
            else if (event.kind === 'pane-removed' || event.kind === 'workspace-removed') removal = true;
        }
        for (const follower of [...followers.values()]) {
            if (removal || touched.has(follower.paneID)) check(follower);
        }
    });

    /** An item's index entry: the index, else the shared reducer, else paging back for it. */
    const findItem = async (handle: FileHandle, file: PaneTranscript, root: string | null, identity: string, key: string, id: string): Promise<IndexedItem | null> => {
        const known = index.get(identity, id);
        if (known !== undefined) return known;
        const follower = followers.get(key);
        if (follower !== undefined && follower.identity === identity) {
            const held = follower.normaliser.items().find((item) => item.id === id);
            if (held !== undefined) {
                index.record(identity, follower.normaliser, [held]);
                return index.get(identity, id) ?? null;
            }
        }
        let before: string | null = null;
        let scanned = 0;
        for (let page = 0; page < ITEM_SEARCH_PAGES && scanned < TRANSCRIPT_LIMITS.scanBytes; page += 1) {
            const read = await readWindowFromHandle(handle, file.agent, { ...normaliserFor(root), before });
            if (!read.ok) return null;
            scanned += Math.max(1, read.end - read.start);
            index.record(identity, read.normaliser, read.window.items);
            const found = index.get(identity, id);
            if (found !== undefined) return found;
            if (read.window.older === null) return null;
            before = read.window.older;
        }
        return null;
    };

    /**
     * One picture of the transcript open on `handle`, decoded and checked: one line, at a line
     * start, inside the file, at most 8 MB (`readRecordAt`), and a path through it that can only
     * end on an image block of that record (§4 rule 3).
     */
    const pictureAt = async (handle: FileHandle, agent: TranscriptAgent, ref: string): Promise<TranscriptImage | null> => {
        const parsed = parseImageRef(ref);
        if (parsed === null) return null;
        const record = await readRecordAt(handle, parsed.offset);
        if (record === null) return null;
        const located = locateImage(agent, record, parsed.steps);
        // A Codex `local_images` path names a file outside the transcript: not served here.
        if (located === null || located.kind !== 'inline') return null;
        if (base64ByteLength(located.base64) > TRANSCRIPT_WIRE_LIMITS.imageBytes) return null;
        const bytes = Buffer.from(located.base64, 'base64');
        if (bytes.length === 0 || bytes.length > TRANSCRIPT_WIRE_LIMITS.imageBytes) return null;
        const info = sniffImage(bytes.subarray(0, 64 * 1024));
        if (info === null || info.mediaType !== located.mediaType) return null;
        return {
            bytes,
            mediaType: info.mediaType,
            width: info.width,
            height: info.height,
            hash: createHash('sha256').update(bytes).digest('hex')
        };
    };

    /**
     * What a phone may never be shown (`./file-rules.ts`): the home folder's secrets, every agent
     * config folder this host's profiles name (outside their transcripts), Kelpi's own folders.
     */
    const secretRules = (pane: Pane | null, workspace: WorkspaceState | null): SecretRules => {
        const agentConfigDirs = new Set<string>();
        const profiles = options.profiles();
        const names: (string | null)[] = [null, pane?.agentProfileName ?? null, workspace?.profileName ?? null, ...profiles.map((profile) => profile.name)];
        for (const profileName of names) {
            const roots = transcriptRoots({ home: options.home, env: options.env, profiles, profileName });
            if (roots.claude !== null) agentConfigDirs.add(path.dirname(roots.claude));
            if (roots.codex !== null) agentConfigDirs.add(path.dirname(roots.codex));
        }
        return { home: options.home, agentConfigDirs: [...agentConfigDirs], kelpiDirs: options.kelpiDirs ?? [] };
    };

    /**
     * "Did this thread's session name `candidate`?" over its opened file: the index, the live
     * follower, else paging back for it within the scan cap, as an item is.
     */
    const namedIn = (key: string, handle: FileHandle, file: PaneTranscript, root: string | null, identity: string) => async (candidate: string): Promise<boolean> => {
        if (index.names(identity, candidate)) return true;
        const follower = followers.get(key);
        if (follower !== undefined && follower.identity === identity && follower.normaliser.paths.has(candidate)) return true;
        // Forgotten (a restart, a long session): page back for it, as an item is.
        let before: string | null = null;
        let scanned = 0;
        for (let page = 0; page < ITEM_SEARCH_PAGES && scanned < TRANSCRIPT_LIMITS.scanBytes; page += 1) {
            const read = await readWindowFromHandle(handle, file.agent, { ...normaliserFor(root), before });
            if (!read.ok) return false;
            scanned += Math.max(1, read.end - read.start);
            index.notePaths(identity, read.normaliser.paths);
            if (read.normaliser.paths.has(candidate)) return true;
            if (read.window.older === null) return false;
            before = read.window.older;
        }
        return false;
    };

    return {
        async window(request) {
            const result = await withFile(request.paneID, request.thread, async (handle, file, root) => {
                const read = await readWindowFromHandle(handle, file.agent, { ...normaliserFor(root), before: request.before, turns: request.turns, windowItems: TRANSCRIPT_WIRE_LIMITS.windowItems });
                if (!read.ok) {
                    return read.reason === 'replaced'
                        ? transcriptFailure('replaced', 'the cursor names another transcript file; take a fresh window')
                        : transcriptFailure('bad-cursor', 'before is not a cursor of this transcript');
                }
                index.record(read.identity, read.normaliser, read.window.items);
                const window = read.window;
                return {
                    ok: true,
                    pane_id: request.paneID,
                    thread: request.thread,
                    agent: window.agent,
                    title: window.title,
                    items: window.items as unknown as JsonObject[],
                    older: window.older,
                    newer: window.newer,
                    pending: window.pending
                } satisfies JsonObject;
            });
            return result;
        },

        async follow(request, sink) {
            const cursor = decodeCursor(request.after);
            if (cursor === null) {
                sink.reply(transcriptFailure('bad-cursor', 'after is not a cursor of this transcript'));
                return null;
            }
            const resolved = await resolve(request.paneID, request.thread);
            if (!resolved.ok) {
                sink.reply(resolved.reply);
                return null;
            }
            const key = `${request.paneID}\0${request.thread}`;
            const follower = await followerFor(key, request.paneID, request.thread, resolved);
            if (follower === null || disposed) {
                sink.reply(transcriptFailure('no-transcript', `the transcript of pane '${request.paneID}' could not be read`));
                return null;
            }
            const handle = await follower.exclusive(async (): Promise<TranscriptFollowHandle | null> => {
                if (!follower.disposed) await follower.read();
                if (follower.disposed) {
                    sink.reply(transcriptFailure('replaced', 'the transcript changed while following began; take a fresh window'));
                    return null;
                }
                if (cursor.identity !== follower.identity) {
                    sink.reply(transcriptFailure('replaced', 'the cursor names another transcript file; take a fresh window'));
                    return null;
                }
                const caught = await follower.catchUp(cursor.offset);
                if (caught.kind === 'refused') {
                    sink.reply(
                        caught.reason === 'stale'
                            ? transcriptFailure('stale', 'the cursor is too far behind to catch up from; take a fresh window')
                            : caught.reason === 'replaced'
                              ? transcriptFailure('replaced', 'the cursor names another transcript file; take a fresh window')
                              : transcriptFailure('bad-cursor', 'after is not a cursor of this transcript')
                    );
                    return null;
                }
                sink.reply({
                    ok: true,
                    pane_id: request.paneID,
                    thread: request.thread,
                    items: caught.items as unknown as JsonObject[],
                    removed: caught.removed,
                    newer: follower.newer,
                    pending: follower.normaliser.pending
                });
                const listener: FollowListener = (message) => sink.event(message);
                follower.listeners.add(listener);
                // A pane whose agent already ended lingers from the start.
                check(follower);
                let closed = false;
                return {
                    close() {
                        if (closed) return;
                        closed = true;
                        follower.remove(listener);
                    }
                };
            });
            // A follower started for a follow that was refused has nobody to read for.
            if (handle === null && follower.listeners.size === 0) follower.dispose();
            return handle;
        },

        async item(request) {
            const key = `${request.paneID}\0${request.thread}`;
            return withFile(request.paneID, request.thread, async (handle, file, root) => {
                const identity = fileIdentity(await handle.stat());
                const entry = await findItem(handle, file, root, identity, key, request.itemID);
                if (entry === null) return transcriptFailure('unknown-item', `no item '${request.itemID}' in this transcript`);
                const records: { offset: number; record: unknown }[] = [];
                for (const offset of entry.sources) {
                    const record = await readRecordAt(handle, offset);
                    if (record !== null) records.push({ offset, record });
                }
                const detail = itemDetail(file.agent, entry.subject, records, request.part);
                if (detail === null) return transcriptFailure('no-detail', `item '${request.itemID}' has no ${request.part}`);
                const base = { ok: true, pane_id: request.paneID, thread: request.thread, item_id: request.itemID };
                return 'diff' in detail
                    ? { ...base, part: 'diff', diff: detail.diff as unknown as JsonObject }
                    : { ...base, part: request.part, text: detail.text, truncated: detail.truncated };
            });
        },

        async image(paneID, thread, ref) {
            const parsed = parseImageRef(ref);
            if (parsed === null) return null;
            const result = await withFile(paneID, thread, async (handle, file) => pictureAt(handle, file.agent, ref));
            return result !== null && 'bytes' in result ? (result as TranscriptImage) : null;
        },

        async file(request, owner) {
            const viewers = options.viewers;
            if (viewers === undefined) return transcriptFailure('failed', 'file viewers are not available');
            const key = `${request.paneID}\0${request.thread}`;
            return withFile(request.paneID, request.thread, async (handle, file, root): Promise<JsonObject> => {
                const state = store.getState();
                const location = findPaneAnywhere(state, request.paneID);
                if (location === null) return transcriptFailure('no-transcript', `pane not found: ${request.paneID}`);
                const workspace = workspaceByID(state, location.workspaceID);
                const roots = workspaceRootsOf(workspace, location.pane);
                const answer = (fields: Omit<TranscriptFileReply, 'ok' | 'pane_id' | 'thread'>): JsonObject =>
                    ({ ok: true, pane_id: request.paneID, thread: request.thread, ...fields }) as unknown as JsonObject;

                if (request.source.kind === 'image') {
                    // The image viewer's "Image pane": the picture's bytes, exactly as the image
                    // route would serve them, copied once to a file the image pane can show.
                    const picture = await pictureAt(handle, file.agent, request.source.ref);
                    if (picture === null) return transcriptFailure('no-file', 'That picture is not in this transcript.');
                    const extension = IMAGE_EXTENSIONS[picture.mediaType];
                    const copy = await viewers.storeImage(picture.bytes, picture.hash, extension);
                    const viewer = viewers.open({ owner, sourcePaneID: request.paneID, workspaceID: location.workspaceID, viewer: 'image', file: copy });
                    return answer({
                        path: copy.real,
                        name: path.basename(copy.real),
                        display: path.basename(copy.real),
                        viewer: 'image',
                        size: copy.size,
                        mtime: copy.mtimeMs,
                        viewer_pane: { pane_id: viewer.pane.id, type: 'image', file_path: copy.real }
                    });
                }

                const named = namedIn(key, handle, file, root, fileIdentity(await handle.stat()));
                const checked = await checkViewerFile({ path: request.source.path, named, roots, rules: secretRules(location.pane, workspace) });
                if (!checked.ok) return transcriptFailure(checked.code, checked.error);
                const fields = {
                    path: checked.real,
                    name: path.basename(request.source.path),
                    display: displayOf(request.source.path, roots),
                    viewer: checked.viewer,
                    size: checked.size,
                    mtime: checked.mtimeMs
                };
                if (checked.viewer === 'none') return answer({ ...fields, viewer_pane: null });
                const viewer = viewers.open({
                    owner,
                    sourcePaneID: request.paneID,
                    workspaceID: location.workspaceID,
                    viewer: checked.viewer,
                    file: { real: checked.real, dev: checked.dev, ino: checked.ino }
                });
                return answer({ ...fields, viewer_pane: { pane_id: viewer.pane.id, type: viewerPaneType(checked.viewer), file_path: checked.real } });
            });
        },

        async checkOpen(request) {
            // The image viewer's "Image pane": its copy of a transcript's picture, in Kelpi's own
            // data folder, which the secret list would refuse. Only that exact file, never a link.
            if (isPlainAbsolutePath(request.path) && options.viewers !== undefined && (await options.viewers.isCachedPicture(request.path))) {
                return { ok: true, real: request.path };
            }
            const state = store.getState();
            const workspace = workspaceByID(state, request.workspaceID);
            const location = request.paneID === null ? null : findPaneAnywhere(state, request.paneID);
            const pane = location !== null && location.workspaceID === request.workspaceID ? location.pane : null;
            const check = (named: (file: string) => Promise<boolean>): Promise<OpenFileCheck> =>
                checkOpenFile({ path: request.path, named, roots: workspaceRootsOf(workspace, pane), rules: secretRules(pane, workspace) });
            const unnamed = async (): Promise<boolean> => false;
            // A pane with no agent, or no transcript (yet), names nothing: the workspace rule alone.
            if (pane === null || pane.type !== 'shell' || pane.agentKind === null || pane.agentSessionID === null) return check(unnamed);
            const resolved = await resolve(pane.id, request.thread);
            if (!resolved.ok) return check(unnamed);
            const handle = await openChecked(resolved.file);
            if (handle === null) return check(unnamed);
            try {
                return await check(namedIn(`${pane.id}\0${request.thread}`, handle, resolved.file, resolved.root, fileIdentity(await handle.stat())));
            } finally {
                await handle.close();
            }
        },

        async checkDiff(request) {
            const state = store.getState();
            const workspace = workspaceByID(state, request.workspaceID);
            const location = request.paneID === null ? null : findPaneAnywhere(state, request.paneID);
            const pane = location !== null && location.workspaceID === request.workspaceID ? location.pane : null;
            return checkDiffTarget({
                repoPath: request.repoPath,
                ...(request.targetPath !== undefined ? { targetPath: request.targetPath } : {}),
                roots: workspaceRootsOf(workspace, pane),
                rules: secretRules(pane, workspace)
            });
        },

        get followers() {
            return followers.size;
        },

        dispose() {
            disposed = true;
            unsubscribe();
            for (const follower of [...followers.values()]) follower.dispose();
            followers.clear();
        }
    };
}
