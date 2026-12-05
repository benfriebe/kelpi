/**
 * A transcript in memory behind the `ChatTransport` interface (`transport.ts`): what the tests,
 * the chat lab and the dev sandbox's screenshots talk to while the daemon's verbs (T4) are built.
 *
 * It behaves as §3.2 says the daemon does, closely enough to drive every rule the view has:
 *
 *   - **A window** is the newest `limit` turns (2 by default, at most 200 items), or the turns
 *     before a cursor; `older` is null at the start of the conversation.
 *   - **Following** replies with everything since the cursor, then sends each change as it is
 *     made: `append` (a new item), `update` (an item the phone holds, replaced in place: a tool's
 *     result landing), `remove` (a queued prompt taken). Changes are logged, so a follow from an
 *     older cursor (a reconnect) gets exactly the gap.
 *   - **A reset** (`reset`) replaces the conversation, tells every follower and drops them, as a
 *     `/clear` does; `gone` leaves nothing to read.
 *   - **The link** can be dropped and brought back (`setConnected`): a drop ends every follow.
 *   - **Faults**: a host from before Chat (`unsupported`), a file not there yet (`missing`), a
 *     request that fails or is held until a test lets it go (`failNext`, `hold`).
 *
 * The items are whatever it is given: `chat/fixtures.ts`'s scenes, or T1's own synthetic
 * transcripts run through T1's normaliser (`fixtures-t1.ts`). Cursors are opaque strings, as the
 * daemon's are (§2.6): `o:<index>` pages back, `n:<seq>` is a point in the change log.
 */

import type { ChatItem, ImageRef, TranscriptAgent, TranscriptWindow } from '@kelpi/core/transcript';

import {
    ChatTransportError,
    MAIN_THREAD,
    type ChatAppended,
    type ChatFollow,
    type ChatFollowEvents,
    type ChatFollowRequest,
    type ChatItemPart,
    type ChatItemRequest,
    type ChatResetReason,
    type ChatThread,
    type ChatTransport,
    type ChatTransportErrorCode,
    type ChatWindowRequest
} from './transport';

/** §3.6: a window holds at most this many items. */
export const FAKE_WINDOW_ITEM_CAP = 200;

export interface FakeTranscriptInit {
    readonly agent: TranscriptAgent;
    readonly title?: string | null;
    readonly items: readonly ChatItem[];
    /** The window's `pending` (the call awaiting permission), when the file shows one. */
    readonly pending?: string | null;
}

interface Change {
    readonly seq: number;
    readonly items: readonly ChatItem[];
    readonly removed: readonly string[];
}

interface Follower {
    readonly key: string;
    readonly events: ChatFollowEvents;
    live: boolean;
}

interface Transcript {
    agent: TranscriptAgent;
    title: string | null;
    items: ChatItem[];
    pending: string | null;
    epoch: number;
    log: Change[];
    seq: number;
    state: 'ready' | 'missing' | 'gone';
    /** Full text a `transcript-item` answers with, by item id and part. */
    parts: Map<string, ChatItemPart>;
}

type Method = 'window' | 'follow' | 'item';

export interface FakeRequest {
    readonly method: Method | 'unfollow';
    readonly paneID: string;
    readonly thread: ChatThread;
    readonly before?: string | undefined;
    readonly after?: string | undefined;
    readonly itemID?: string | undefined;
    readonly part?: string | undefined;
}

export interface FakeChatTransport extends ChatTransport {
    /** Every request, in order. */
    readonly requests: FakeRequest[];
    /** Put a transcript behind a pane (replacing any, without telling followers). */
    set(paneID: string, init: FakeTranscriptInit, thread?: ChatThread): void;
    append(paneID: string, items: readonly ChatItem[], thread?: ChatThread): void;
    update(paneID: string, item: ChatItem, thread?: ChatThread): void;
    remove(paneID: string, ids: readonly string[], thread?: ChatThread): void;
    setPending(paneID: string, pending: string | null, thread?: ChatThread): void;
    /** A new conversation (`new-session`, `replaced`) or none at all (`gone`); followers are told and dropped. */
    reset(paneID: string, reason: ChatResetReason, next?: FakeTranscriptInit, thread?: ChatThread): void;
    /** The transcript is known but its file is not there yet (§3.1). */
    setMissing(paneID: string, thread?: ChatThread): void;
    /** What `transcript-item` answers for an item's part. */
    setPart(paneID: string, itemID: string, part: string, value: ChatItemPart, thread?: ChatThread): void;
    /** Drop the link (every follow ends) or bring it back. */
    setConnected(connected: boolean): void;
    /** The next request of `method` fails with `code`. */
    failNext(method: Method, code: ChatTransportErrorCode, message?: string): void;
    /** Hold every request of `method` until the returned function lets them go. */
    hold(method: Method): () => void;
    /** Followers listening now, for a pane. */
    followers(paneID: string, thread?: ChatThread): number;
    /** The items a pane's transcript holds now. */
    items(paneID: string, thread?: ChatThread): readonly ChatItem[];
}

export interface FakeChatTransportOptions {
    /** A host from before Chat: every verb answers `unknown command`. */
    readonly unsupported?: boolean;
    /** How an image ref becomes an address (the lab's pictures); null by default. */
    readonly imageURL?: (image: ImageRef, size: 'thumb' | 'full', paneID: string) => string | null;
    /** Answer on a microtask, as a socket would (default), or at once (`sync`). */
    readonly timing?: 'microtask' | 'sync';
}

function key(paneID: string, thread: ChatThread | undefined): string {
    return `${paneID}#${thread ?? MAIN_THREAD}`;
}

/** The index of the first item of the `limit`th turn that starts before `end`. */
function windowStart(items: readonly ChatItem[], end: number, limit: number): number {
    let turns = 0;
    let current: string | null = null;
    let start = end;
    for (let at = end - 1; at >= 0; at -= 1) {
        const turn = (items[at] as ChatItem).turn;
        if (turn !== current) {
            if (turns === limit) break;
            turns += 1;
            current = turn;
        }
        start = at;
        if (end - start >= FAKE_WINDOW_ITEM_CAP) break;
    }
    return start;
}

function parseCursor(cursor: string, prefix: 'o' | 'n'): { readonly epoch: number; readonly value: number } | null {
    const match = new RegExp(`^${prefix}:(\\d+):(\\d+)$`).exec(cursor);
    return match === null ? null : { epoch: Number(match[1]), value: Number(match[2]) };
}

export function createFakeChatTransport(options: FakeChatTransportOptions = {}): FakeChatTransport {
    const transcripts = new Map<string, Transcript>();
    const followers = new Map<string, Set<Follower>>();
    const connectionListeners = new Set<(connected: boolean) => void>();
    const failures = new Map<Method, { code: ChatTransportErrorCode; message: string }>();
    const holds = new Map<Method, Array<() => void>>();
    const requests: FakeRequest[] = [];
    let connected = true;

    const later = <T>(method: Method, run: () => T): Promise<T> => {
        const go = (resolve: (value: T) => void, reject: (error: unknown) => void): void => {
            try {
                if (!connected) throw new ChatTransportError('disconnected', 'Not connected to the host');
                if (options.unsupported === true) throw new ChatTransportError('unsupported', `unknown command: transcript-${method}`);
                const failure = failures.get(method);
                if (failure !== undefined) {
                    failures.delete(method);
                    throw new ChatTransportError(failure.code, failure.message);
                }
                resolve(run());
            } catch (error) {
                reject(error);
            }
        };
        return new Promise<T>((resolve, reject) => {
            const held = holds.get(method);
            if (held !== undefined) {
                held.push(() => go(resolve, reject));
                return;
            }
            if (options.timing === 'sync') go(resolve, reject);
            else queueMicrotask(() => go(resolve, reject));
        });
    };

    const transcriptFor = (paneID: string, thread: ChatThread | undefined): Transcript => {
        const found = transcripts.get(key(paneID, thread));
        if (found === undefined) throw new ChatTransportError('no-transcript', 'This pane has no transcript');
        if (found.state === 'missing') throw new ChatTransportError('missing', 'The transcript is not there yet');
        if (found.state === 'gone') throw new ChatTransportError('no-transcript', 'This pane has no transcript');
        return found;
    };

    const emit = (paneID: string, thread: ChatThread | undefined, change: Change): void => {
        const transcript = transcripts.get(key(paneID, thread));
        if (transcript === undefined) return;
        const event: ChatAppended = { items: change.items, removed: change.removed, newer: `n:${String(transcript.epoch)}:${String(change.seq)}`, pending: transcript.pending };
        for (const follower of [...(followers.get(key(paneID, thread)) ?? [])]) {
            if (follower.live) follower.events.appended(event);
        }
    };

    const record = (paneID: string, thread: ChatThread | undefined, items: readonly ChatItem[], removed: readonly string[]): void => {
        const transcript = transcripts.get(key(paneID, thread));
        if (transcript === undefined) throw new Error(`no fake transcript for ${paneID}`);
        transcript.seq += 1;
        const change: Change = { seq: transcript.seq, items, removed };
        transcript.log.push(change);
        emit(paneID, thread, change);
    };

    const fresh = (init: FakeTranscriptInit, epoch: number): Transcript => ({
        agent: init.agent,
        title: init.title ?? null,
        items: [...init.items],
        pending: init.pending ?? null,
        epoch,
        log: [],
        seq: 0,
        state: 'ready',
        parts: new Map()
    });

    const dropFollowers = (paneID: string, thread: ChatThread | undefined, reason: ChatResetReason | null): void => {
        const set = followers.get(key(paneID, thread));
        if (set === undefined) return;
        followers.delete(key(paneID, thread));
        for (const follower of set) {
            if (!follower.live) continue;
            follower.live = false;
            if (reason !== null) follower.events.reset(reason);
        }
    };

    const transport: FakeChatTransport = {
        requests,
        window(request: ChatWindowRequest): Promise<TranscriptWindow> {
            const thread = request.thread ?? MAIN_THREAD;
            requests.push({ method: 'window', paneID: request.paneID, thread, before: request.before });
            return later('window', () => {
                const transcript = transcriptFor(request.paneID, thread);
                let end = transcript.items.length;
                if (request.before !== undefined) {
                    const cursor = parseCursor(request.before, 'o');
                    if (cursor === null || cursor.epoch !== transcript.epoch) throw new ChatTransportError('replaced', 'That cursor is for another file');
                    end = Math.min(end, cursor.value);
                }
                const start = windowStart(transcript.items, end, request.limit ?? 2);
                const items = transcript.items.slice(start, end);
                const atEnd = end === transcript.items.length;
                return {
                    agent: transcript.agent,
                    title: transcript.title,
                    items,
                    older: start === 0 ? null : `o:${String(transcript.epoch)}:${String(start)}`,
                    newer: `n:${String(transcript.epoch)}:${String(transcript.seq)}`,
                    pending: atEnd && transcript.pending !== null && items.some((item) => item.id === transcript.pending) ? transcript.pending : null
                };
            });
        },
        follow(request: ChatFollowRequest, events: ChatFollowEvents): Promise<ChatFollow> {
            const thread = request.thread ?? MAIN_THREAD;
            const followerKey = key(request.paneID, thread);
            requests.push({ method: 'follow', paneID: request.paneID, thread, after: request.after });
            // Live before the reply, as the real adapter's listener is.
            const follower: Follower = { key: followerKey, events, live: false };
            return later('follow', () => {
                const transcript = transcriptFor(request.paneID, thread);
                const cursor = parseCursor(request.after, 'n');
                if (cursor === null) throw new ChatTransportError('stale', 'That cursor is not one the daemon wrote');
                if (cursor.epoch !== transcript.epoch) throw new ChatTransportError('replaced', 'That cursor is for another file');
                // The gap: every change after the cursor, folded into one delta (the latest copy of each item).
                const byID = new Map<string, ChatItem>();
                const removed = new Set<string>();
                for (const change of transcript.log) {
                    if (change.seq <= cursor.value) continue;
                    for (const item of change.items) {
                        byID.delete(item.id);
                        byID.set(item.id, item);
                        removed.delete(item.id);
                    }
                    for (const id of change.removed) {
                        byID.delete(id);
                        removed.add(id);
                    }
                }
                follower.live = true;
                const set = followers.get(followerKey) ?? new Set<Follower>();
                set.add(follower);
                followers.set(followerKey, set);
                return {
                    items: [...byID.values()],
                    removed: [...removed],
                    newer: `n:${String(transcript.epoch)}:${String(transcript.seq)}`,
                    pending: transcript.pending,
                    unfollow: () => {
                        if (!follower.live) return;
                        follower.live = false;
                        followers.get(followerKey)?.delete(follower);
                        requests.push({ method: 'unfollow', paneID: request.paneID, thread });
                    }
                };
            });
        },
        item(request: ChatItemRequest): Promise<ChatItemPart> {
            const thread = request.thread ?? MAIN_THREAD;
            requests.push({ method: 'item', paneID: request.paneID, thread, itemID: request.itemID, part: request.part });
            return later('item', () => {
                const transcript = transcriptFor(request.paneID, thread);
                const part = transcript.parts.get(`${request.itemID}:${request.part}`);
                if (part !== undefined) return part;
                const item = transcript.items.find((candidate) => candidate.id === request.itemID);
                if (item === undefined) throw new ChatTransportError('refused', 'No such item');
                // Without a part set by the test, what the item itself holds stands in for the rest.
                if (request.part === 'diff' && item.kind === 'tool' && item.diff !== undefined) return { kind: 'diff', diff: { ...item.diff, more: false } };
                if (request.part === 'text' && item.kind === 'agent-text') return { kind: 'text', text: item.markdown, truncated: false };
                if (item.kind === 'tool' && item.output !== undefined) return { kind: 'text', text: [item.output.head, item.output.tail ?? ''].filter((part) => part !== '').join('\n'), truncated: false };
                throw new ChatTransportError('refused', 'Nothing more to show');
            });
        },
        imageURL(paneID, _thread, image, size) {
            return options.imageURL?.(image, size, paneID) ?? null;
        },
        connected: () => connected,
        onConnection(listener) {
            connectionListeners.add(listener);
            return () => {
                connectionListeners.delete(listener);
            };
        },
        set(paneID, init, thread) {
            const previous = transcripts.get(key(paneID, thread));
            transcripts.set(key(paneID, thread), fresh(init, (previous?.epoch ?? 0) + 1));
        },
        append(paneID, items, thread) {
            const transcript = transcripts.get(key(paneID, thread));
            if (transcript === undefined) throw new Error(`no fake transcript for ${paneID}`);
            transcript.items.push(...items);
            record(paneID, thread, items, []);
        },
        update(paneID, item, thread) {
            const transcript = transcripts.get(key(paneID, thread));
            if (transcript === undefined) throw new Error(`no fake transcript for ${paneID}`);
            const at = transcript.items.findIndex((candidate) => candidate.id === item.id);
            if (at < 0) throw new Error(`no item ${item.id}`);
            transcript.items[at] = item;
            record(paneID, thread, [item], []);
        },
        remove(paneID, ids, thread) {
            const transcript = transcripts.get(key(paneID, thread));
            if (transcript === undefined) throw new Error(`no fake transcript for ${paneID}`);
            transcript.items = transcript.items.filter((item) => !ids.includes(item.id));
            record(paneID, thread, [], ids);
        },
        setPending(paneID, pending, thread) {
            const transcript = transcripts.get(key(paneID, thread));
            if (transcript !== undefined) transcript.pending = pending;
        },
        reset(paneID, reason, next, thread) {
            const previous = transcripts.get(key(paneID, thread));
            const epoch = (previous?.epoch ?? 0) + 1;
            if (reason === 'gone' || next === undefined) {
                transcripts.set(key(paneID, thread), { ...fresh({ agent: previous?.agent ?? 'claude', items: [] }, epoch), state: 'gone' });
            } else {
                transcripts.set(key(paneID, thread), fresh(next, epoch));
            }
            dropFollowers(paneID, thread, reason);
        },
        setMissing(paneID, thread) {
            const previous = transcripts.get(key(paneID, thread));
            transcripts.set(key(paneID, thread), { ...fresh({ agent: previous?.agent ?? 'claude', items: [] }, (previous?.epoch ?? 0) + 1), state: 'missing' });
        },
        setPart(paneID, itemID, part, value, thread) {
            transcripts.get(key(paneID, thread))?.parts.set(`${itemID}:${part}`, value);
        },
        setConnected(next) {
            if (connected === next) return;
            connected = next;
            if (!next) {
                for (const [followerKey, set] of [...followers]) {
                    followers.delete(followerKey);
                    for (const follower of set) follower.live = false;
                }
            }
            for (const listener of [...connectionListeners]) listener(next);
        },
        failNext(method, code, message) {
            failures.set(method, { code, message: message ?? code });
        },
        hold(method) {
            const queue: Array<() => void> = [];
            holds.set(method, queue);
            return () => {
                holds.delete(method);
                for (const release of queue.splice(0)) release();
            };
        },
        followers(paneID, thread) {
            return [...(followers.get(key(paneID, thread)) ?? [])].filter((follower) => follower.live).length;
        },
        items(paneID, thread) {
            return transcripts.get(key(paneID, thread))?.items ?? [];
        }
    };
    return transport;
}
