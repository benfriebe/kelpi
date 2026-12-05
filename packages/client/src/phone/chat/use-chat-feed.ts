/**
 * The Chat view's connection to a transcript (CHAT-VIEW.md §5.3): open, follow, page back, resume,
 * reset, and fetch the rest of an item, over a `ChatTransport`, into a `ChatFeed` (`feed.ts`).
 *
 *   - **On open**: `transcript-window`, then `transcript-follow` from its `newer`. Every append
 *     applies in place.
 *   - **Coming back to a pane** (Next, the switcher, a pill flip, Terminal and back): the last
 *     window of the last few panes is kept in this page (`CHAT_FEED_CACHE_SIZE`), so the chat is
 *     on screen at once, and the follow starts from where it was left, which brings the gap.
 *   - **A dropped link**: the daemon drops the follow with the session, so when the link is back
 *     the view follows again from its last `newer` and gets the gap (§5.3, "Reconnects"). A
 *     cursor the daemon no longer recognises (the file was replaced meanwhile) starts afresh.
 *   - **`transcript-reset`**: `gone` keeps what was read and says so; `new-session` and
 *     `replaced` fetch a fresh window, kept below a divider under the old items.
 *   - **A file not there yet** (`missing`, §3.1: Codex creates its rollout lazily): "Waiting for
 *     the transcript", and the window is asked for again every few seconds.
 *   - **Paging back** (`loadEarlier`): one page at a time, ignored while one is on its way.
 *   - **Show all** (`showAll`): `transcript-item`, its result kept per item and part for the life
 *     of the view (`fullParts`).
 *
 * Every response is checked against a generation that moves on each (re)open, so an answer that
 * arrives after the view moved on (a reset, a reconnect, an unmount) is dropped, and a follow that
 * resolves late is unfollowed at once.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { TRANSCRIPT_WIRE_LIMITS } from '@kelpi/protocol';

import { fullPartKey, type FullPart, type ShowAllItem, type ShowAllPart } from './actions';
import { EMPTY_FEED, feedAppended, feedFailed, feedGone, feedPaged, feedPaging, feedResetting, feedWindow, type ChatFeed } from './feed';
import { MAIN_THREAD, chatErrorCode, type ChatFollow, type ChatThread, type ChatTransport } from './transport';

/** §5.3: "the phone keeps the last window of the last few panes so going back is instant". */
export const CHAT_FEED_CACHE_SIZE = 4;

/** How often a transcript that is not there yet is looked for again. */
export const CHAT_MISSING_RETRY_MS = 4_000;

/**
 * Turns asked for per page back (T8's performance pass): the wire's most (`TRANSCRIPT_WIRE_LIMITS
 * .maxTurns`), with the daemon still capping a page at 200 items. The first window stays §3.2's two
 * turns, so a pane opens on as little as it can. Paging two turns at a time made a conversation of
 * short turns (a peer's message is a turn of its own) one round trip per handful of rows: 5,200
 * items took some 400 pages and 36 s to read back at 4x CPU throttling. Twenty turns fill a page
 * of short turns and change nothing for long ones, which reach the 200-item cap first.
 */
export const CHAT_PAGE_TURNS = TRANSCRIPT_WIRE_LIMITS.maxTurns;

const cache = new Map<string, ChatFeed>();
/** Who reads a kept feed as it changes (`useCachedChatFeed`), per key. */
const watchers = new Map<string, Set<() => void>>();

function remember(key: string, feed: ChatFeed): void {
    cache.delete(key);
    cache.set(key, feed);
    while (cache.size > CHAT_FEED_CACHE_SIZE) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
    }
    for (const watcher of [...(watchers.get(key) ?? [])]) watcher();
}

/** The feed this page last held for a pane (`host/pane`, with `#thread` past `main`), if any. */
export function cachedChatFeed(key: string): ChatFeed | undefined {
    return cache.get(key);
}

/** Told whenever the feed kept under `key` changes. */
export function watchChatFeed(key: string, watcher: () => void): () => void {
    let set = watchers.get(key);
    if (set === undefined) {
        set = new Set();
        watchers.set(key, set);
    }
    set.add(watcher);
    return () => {
        const held = watchers.get(key);
        held?.delete(watcher);
        if (held?.size === 0) watchers.delete(key);
    };
}

/**
 * The feed kept under `key`, as it changes, for a screen that shows something of a chat it does not
 * draw: a subagent's chat reads its parent's Agent row from the pane's chat mounted under it (T8).
 * Undefined while no view has held one.
 */
export function useCachedChatFeed(key: string | null): ChatFeed | undefined {
    const subscribe = useCallback((onChange: () => void) => (key === null ? () => undefined : watchChatFeed(key, onChange)), [key]);
    return useSyncExternalStore(
        subscribe,
        () => (key === null ? undefined : cache.get(key)),
        () => undefined
    );
}

/** Forget every kept feed (tests). */
export function resetChatFeedCache(): void {
    cache.clear();
}

export interface UseChatFeedOptions {
    readonly transport: ChatTransport;
    readonly paneID: string;
    readonly thread?: ChatThread | undefined;
    /** Where this pane's feed is kept between views: `host/pane`. */
    readonly cacheKey: string;
    readonly retryMs?: number | undefined;
}

export interface ChatFeedHandle {
    readonly feed: ChatFeed;
    /** The host's link, as the transport reports it. */
    readonly connected: boolean;
    /** Ask for the page before (§5.3). Does nothing at the start, or while one is on its way. */
    loadEarlier(): void;
    /** Open again from scratch (after an error). */
    retry(): void;
    /** "Show all": the rest of an item's part (`transcript-item`). */
    showAll(item: ShowAllItem, part: ShowAllPart): void;
    readonly fullParts: ReadonlyMap<string, FullPart>;
}

export function useChatFeed(options: UseChatFeedOptions): ChatFeedHandle {
    const { transport, paneID, cacheKey } = options;
    const thread = options.thread ?? MAIN_THREAD;
    const retryMs = options.retryMs ?? CHAT_MISSING_RETRY_MS;
    const [feed, setFeedState] = useState<ChatFeed>(() => cache.get(cacheKey) ?? EMPTY_FEED);
    const feedRef = useRef(feed);
    const [connected, setConnected] = useState(() => transport.connected());
    const [attempt, setAttempt] = useState(0);
    const live = useRef(true);

    const setFeed = useCallback(
        (update: (current: ChatFeed) => ChatFeed): void => {
            const next = update(feedRef.current);
            if (next === feedRef.current) return;
            feedRef.current = next;
            remember(cacheKey, next);
            if (live.current) setFeedState(next);
        },
        [cacheKey]
    );

    useEffect(() => {
        live.current = true;
        let mounted = true;
        let follow: ChatFollow | null = null;
        let generation = 0;
        let retryTimer: ReturnType<typeof setTimeout> | null = null;
        const current = (gen: number): boolean => mounted && gen === generation;

        const stopFollowing = (): void => {
            follow?.unfollow();
            follow = null;
        };

        /** Fresh windows asked for in a row because a cursor was refused; reset by a follow that held. */
        let restarts = 0;
        const fail = (gen: number, error: unknown): void => {
            if (!current(gen)) return;
            const code = chatErrorCode(error);
            // The link is down: nothing to say, the view resumes when it is back.
            if (code === 'disconnected') return;
            // T4: the cursor names another file (`replaced`) or is no good any more (`stale`,
            // `bad-cursor`): take a fresh window, a few times at most, so a daemon that keeps
            // refusing ends in an error rather than a loop.
            if ((code === 'replaced' || code === 'stale') && restarts < 3) {
                restarts += 1;
                void open(code === 'replaced' ? 'replaced' : null);
                return;
            }
            setFeed((feed) => feedFailed(feed, code, error instanceof Error ? error.message : String(error)));
            if (code === 'missing') {
                retryTimer = setTimeout(() => {
                    retryTimer = null;
                    void open(null);
                }, retryMs);
            }
        };

        const followFrom = async (gen: number, after: string): Promise<void> => {
            const handle = await transport.follow(
                { paneID, thread, after },
                {
                    appended: (event) => {
                        if (current(gen)) setFeed((feed) => feedAppended(feed, event));
                    },
                    reset: (reason) => {
                        if (!current(gen)) return;
                        follow = null;
                        if (reason === 'gone') {
                            generation += 1;
                            setFeed(feedGone);
                        } else {
                            void open(reason);
                        }
                    }
                }
            );
            if (!current(gen)) {
                handle.unfollow();
                return;
            }
            restarts = 0;
            follow = handle;
            setFeed((feed) => feedAppended(feed, handle));
        };

        const open = async (reset: 'new-session' | 'replaced' | null): Promise<void> => {
            generation += 1;
            const gen = generation;
            stopFollowing();
            if (reset !== null) setFeed(feedResetting);
            try {
                const window = await transport.window({ paneID, thread });
                if (!current(gen)) return;
                setFeed((feed) => feedWindow(feed, window, reset));
                await followFrom(gen, window.newer);
            } catch (error) {
                fail(gen, error);
            }
        };

        /** Follow from where this view (or the last one for this pane) left off; else open afresh. */
        const resume = async (): Promise<void> => {
            const held = feedRef.current;
            if (held.status !== 'ready' || held.newer === null) {
                await open(null);
                return;
            }
            generation += 1;
            const gen = generation;
            stopFollowing();
            try {
                await followFrom(gen, held.newer);
            } catch (error) {
                // The cursor was refused (the file was replaced while the view was away, or it fell
                // too far behind): `fail` takes a fresh window. Anything else is said as it is.
                fail(gen, error);
            }
        };

        const offConnection = transport.onConnection((up) => {
            if (!mounted) return;
            setConnected(up);
            if (!up) {
                // The daemon dropped the follow with the session; anything in flight is stale.
                generation += 1;
                follow = null;
                return;
            }
            void resume();
        });

        setConnected(transport.connected());
        if (transport.connected()) void resume();
        return () => {
            mounted = false;
            live.current = false;
            offConnection();
            stopFollowing();
            if (retryTimer !== null) clearTimeout(retryTimer);
        };
    }, [transport, paneID, thread, retryMs, setFeed, attempt]);

    const loadEarlier = useCallback((): void => {
        const held = feedRef.current;
        if (held.status !== 'ready' || held.older === null || held.paging === 'loading') return;
        const before = held.older;
        setFeed((feed) => feedPaging(feed, 'loading'));
        transport.window({ paneID, thread, before, limit: CHAT_PAGE_TURNS }).then(
            (window) => {
                // A reset or a newer page since: this page is not the one before any more.
                if (feedRef.current.older !== before) return;
                setFeed((feed) => feedPaged(feed, window));
            },
            () => {
                if (feedRef.current.older === before) setFeed((feed) => feedPaging(feed, 'error'));
            }
        );
    }, [transport, paneID, thread, setFeed]);

    const retry = useCallback((): void => {
        feedRef.current = EMPTY_FEED;
        cache.delete(cacheKey);
        setFeedState(EMPTY_FEED);
        setAttempt((value) => value + 1);
    }, [cacheKey]);

    const [fullParts, setFullParts] = useState<ReadonlyMap<string, FullPart>>(() => new Map());
    const showAll = useCallback(
        (item: ShowAllItem, part: ShowAllPart): void => {
            const key = fullPartKey(item.id, part);
            const put = (value: FullPart): void => {
                if (!live.current) return;
                setFullParts((parts) => new Map(parts).set(key, value));
            };
            put({ state: 'loading' });
            transport.item({ paneID, thread, itemID: item.id, part }).then(
                (result) => put(result.kind === 'text' ? { state: 'text', text: result.text, truncated: result.truncated } : { state: 'diff', diff: result.diff }),
                (error: unknown) => put({ state: 'error', message: error instanceof Error ? error.message : String(error) })
            );
        },
        [transport, paneID, thread]
    );

    return { feed, connected, loadEarlier, retry, showAll, fullParts };
}
