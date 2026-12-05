/**
 * How the Chat view reaches a transcript: the client's side of CHAT-VIEW.md §3.2 to §3.4, as one
 * small interface.
 *
 * The daemon's half (task T4: the WS verbs `transcript-window`, `transcript-follow` and
 * `transcript-unfollow` with their `transcript-appended` and `transcript-reset` events,
 * `transcript-item`, and the `/transcript-assets/` image route) is built in parallel with the view
 * (T5), so the view is written against this interface and nothing else:
 *
 *   - `ws-transport.ts` is the ONE file that speaks the wire (the runtime's command channel and its
 *     message events), and is where the two halves meet at integration;
 *   - `fake-transport.ts` serves invented transcripts from memory, for the tests, the chat lab and
 *     the dev sandbox's screenshots.
 *
 * Every shape here is §3.2's, with T1's types (`@kelpi/core/transcript`) for what travels: a window
 * is a `TranscriptWindow`, an append is a `ChatDelta` with the cursor the file now ends at. Nothing
 * here names a file or a path (§4 rule 1): a request names a pane and a thread, and the daemon
 * finds the file from its own state.
 */

import type { ChatCursor, ChatDelta, Diff, ImageRef, TranscriptWindow } from '@kelpi/core/transcript';
import { TRANSCRIPT_MAIN_THREAD, type TranscriptItemPart, type TranscriptResetReason } from '@kelpi/protocol';

import type { ShowAllPart } from './actions';

/** `main`, or a subagent's id (`^[A-Za-z0-9_-]{1,64}$`), resolved by the daemon beside the transcript. */
export type ChatThread = string;

export const MAIN_THREAD: ChatThread = TRANSCRIPT_MAIN_THREAD;

/** `transcript-window` (§3.2): the newest window, or the one that ends where `before` starts. */
export interface ChatWindowRequest {
    readonly paneID: string;
    readonly thread?: ChatThread | undefined;
    /** A window's `older`: page back. Left out, the newest window. */
    readonly before?: ChatCursor | undefined;
    /** Turns, 2 by default (the daemon caps a window at 200 items). */
    readonly limit?: number | undefined;
}

/** `transcript-follow` (§3.2): everything after `after`, then the events until unfollowed. */
export interface ChatFollowRequest {
    readonly paneID: string;
    readonly thread?: ChatThread | undefined;
    readonly after: ChatCursor;
}

/**
 * `transcript-appended {paneID, thread, items, removed, newer, pending}` (§3.2, T4): new items and
 * updated ones in list order (an id the phone holds replaces that item in place), ids that are
 * gone (a queued prompt withdrawn or delivered), where the file now ends, and the file's
 * candidate for the call awaiting permission (shown as one only while the pane waits; the daemon
 * never clears it, and leaves it out of nothing it sends, but a fake may).
 */
export interface ChatAppended extends ChatDelta {
    readonly newer: ChatCursor;
    readonly pending?: string | null | undefined;
}

/**
 * `transcript-reset {reason}` (§3.2): `new-session` (the hooks named a new file: a `/clear`, a
 * resume, a fork), `replaced` (the file's identity changed, or it shrank), `gone` (no transcript
 * any more). The phone fetches a fresh window for the first two.
 */
export type ChatResetReason = TranscriptResetReason;

export interface ChatFollowEvents {
    appended(event: ChatAppended): void;
    reset(reason: ChatResetReason): void;
}

/** A follow under way: the `transcript-follow` reply (anything after `after`), and how to stop it. */
export interface ChatFollow extends ChatAppended {
    /** `transcript-unfollow`. Idempotent; after it no event reaches the listener. */
    unfollow(): void;
}

/** `transcript-item` (§3.2): one item's full detail, on demand ("Show all"). */
export interface ChatItemRequest {
    readonly paneID: string;
    readonly thread?: ChatThread | undefined;
    readonly itemID: string;
    /** "Show all"'s parts are the wire's `transcript-item` parts, both ways (else `never`, and nothing compiles). */
    readonly part: [ShowAllPart] extends [TranscriptItemPart] ? ([TranscriptItemPart] extends [ShowAllPart] ? ShowAllPart : never) : never;
}

/** `{ok, text}` capped at 256 KB (`truncated` past it), or `{ok, diff}` for part `diff`. */
export type ChatItemPart = { readonly kind: 'text'; readonly text: string; readonly truncated: boolean } | { readonly kind: 'diff'; readonly diff: Diff };

/**
 * Why a request failed, in the words the view acts on:
 *
 *   - `unsupported`   the host answers `unknown command` (a daemon from before Chat, §3.7): Terminal only
 *   - `no-transcript` the daemon has no transcript for the pane (refused, §3.2)
 *   - `missing`       it knows the file but the file is not there yet (§3.1: "Waiting for the transcript")
 *   - `replaced`      the cursor names another file (a new session): a fresh window, below a divider
 *   - `stale`         the cursor is no good any more (too far behind, or not one this daemon wrote):
 *                     a fresh window of the same conversation
 *   - `disconnected`  the link is down; the view resumes when it is back
 *   - `timeout`       no answer
 *   - `refused`       anything else the daemon said no to, with its words
 */
export type ChatTransportErrorCode = 'unsupported' | 'no-transcript' | 'missing' | 'replaced' | 'stale' | 'disconnected' | 'timeout' | 'refused';

export class ChatTransportError extends Error {
    constructor(
        readonly code: ChatTransportErrorCode,
        message: string
    ) {
        super(message);
        this.name = 'ChatTransportError';
    }
}

/** The error code of anything a transport threw (a plain error is `refused`). */
export function chatErrorCode(error: unknown): ChatTransportErrorCode {
    return error instanceof ChatTransportError ? error.code : 'refused';
}

export interface ChatTransport {
    /** `transcript-window`. Rejects with a `ChatTransportError`. */
    window(request: ChatWindowRequest): Promise<TranscriptWindow>;
    /**
     * `transcript-follow`. The listener is live before the request goes out, so no event sent
     * right after the reply is missed. Rejects with a `ChatTransportError`.
     */
    follow(request: ChatFollowRequest, events: ChatFollowEvents): Promise<ChatFollow>;
    /** `transcript-item`. Rejects with a `ChatTransportError`. */
    item(request: ChatItemRequest): Promise<ChatItemPart>;
    /**
     * An image's address (§3.4): `GET /transcript-assets/c/<credential>/<pane>/<thread>/<ref>
     * ?size=thumb|full`, on the pane's own host. Null when the host has no address the page can
     * load (the tile then draws its empty frame at the image's size).
     */
    imageURL(paneID: string, thread: ChatThread, image: ImageRef, size: 'thumb' | 'full'): string | null;
    /** Whether the host's link is up. A follow does not survive a dropped link (§3.2). */
    connected(): boolean;
    /** Told when the link goes down or comes back, so the view resumes from its last cursor (§5.3). */
    onConnection(listener: (connected: boolean) => void): () => void;
}
