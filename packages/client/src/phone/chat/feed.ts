/**
 * What the Chat view holds of a transcript, and how each thing the transport says changes it
 * (CHAT-VIEW.md §5.3), as pure functions, so the rules are tested without a socket or a DOM.
 *
 *   - **A window** (`feedWindow`) is where a view starts: its items, `older` to page back with,
 *     `newer` to follow from, and the call awaiting permission when the file shows one.
 *   - **An append** (`feedAppended`) applies in place: an item whose id the view holds replaces it
 *     where it is (a tool's result landing changes one row, never the list's order), a new id goes
 *     on the end, and `removed` ids go (a queued prompt Claude took).
 *   - **A page back** (`feedPaged`) goes in front, without a second copy of anything already held.
 *   - **A reset** (`feedWindow` with the reason) keeps what was read above a divider ("New
 *     conversation") and starts the new file below it (§5.3, "the old items kept above a
 *     divider"). Only the new file's part pages back, and new items go on its end; what is above
 *     the divider is history (an item it holds that comes back, as from a `replaced` file with the
 *     same records, is updated where it is rather than drawn twice). `boundary` is where the new
 *     file's part starts.
 *
 * The feed keeps every item it has been sent. The list mounts at most 1,000 rows of them at once
 * (`mount.ts`), which is §5.7's bound on the page; dropping items from the feed itself would need
 * cursors back into the middle of the file, and a 5,000-item session is a few megabytes of plain
 * objects, so it does not.
 */

import type { ChatCursor, ChatItem, ImageRef, NoticeItem, TranscriptAgent, TranscriptWindow } from '@kelpi/core/transcript';

import type { ChatAppended, ChatResetReason, ChatTransportErrorCode } from './transport';

/**
 * Where the view is:
 *
 *   - `loading`        the first window is on its way
 *   - `ready`          a window arrived (its items may be none: "No messages yet")
 *   - `missing`        the daemon knows the transcript but the file is not there yet (§3.1)
 *   - `gone`           the transcript went away (`transcript-reset` `gone`); what was read stays
 *   - `unsupported`    the host is from before Chat (§3.7): Terminal only
 *   - `no-transcript`  the daemon has no transcript for this pane
 *   - `error`          anything else, with the host's words
 */
export type ChatFeedStatus = 'loading' | 'ready' | 'missing' | 'gone' | 'unsupported' | 'no-transcript' | 'error';

export interface ChatFeed {
    readonly status: ChatFeedStatus;
    readonly message: string | null;
    readonly agent: TranscriptAgent | null;
    readonly title: string | null;
    /** In file order: the kept history and its divider first (up to `boundary`), then this file's. */
    readonly items: readonly ChatItem[];
    /** How many leading items belong to transcripts before a reset (the divider included). */
    readonly boundary: number;
    /** This file's page back; null at its start. */
    readonly older: ChatCursor | null;
    /** Where following resumes. Null before the first window. */
    readonly newer: ChatCursor | null;
    /** The window's hint for the call awaiting permission (§2.1). */
    readonly pending: string | null;
    /** A page back in flight, or the last one failed. */
    readonly paging: 'idle' | 'loading' | 'error';
    /** Resets this view has lived through: names each divider. */
    readonly resets: number;
}

export const EMPTY_FEED: ChatFeed = {
    status: 'loading',
    message: null,
    agent: null,
    title: null,
    items: [],
    boundary: 0,
    older: null,
    newer: null,
    pending: null,
    paging: 'idle',
    resets: 0
};

const DIVIDER_WORDS: Readonly<Record<Exclude<ChatResetReason, 'gone'>, string>> = {
    'new-session': 'New conversation',
    replaced: 'The transcript started again'
};

/** The first window, or the one after a reset (the old items kept above a divider). */
export function feedWindow(feed: ChatFeed, window: TranscriptWindow, reset: Exclude<ChatResetReason, 'gone'> | null = null): ChatFeed {
    const base = { status: 'ready' as const, message: null, agent: window.agent, title: window.title, older: window.older, newer: window.newer, pending: window.pending, paging: 'idle' as const };
    if (reset === null || feed.items.length === 0) return { ...feed, ...base, items: window.items, boundary: 0, resets: reset === null ? feed.resets : feed.resets + 1 };
    const resets = feed.resets + 1;
    const at = window.items[0]?.at ?? feed.items.at(-1)?.at ?? 0;
    const divider: NoticeItem = { id: `chat-reset:${String(resets)}`, turn: `chat-reset:${String(resets)}`, at, kind: 'notice', notice: 'new-session', text: DIVIDER_WORDS[reset] };
    const kept = feed.items;
    const fresh = window.items.filter((item) => !kept.some((old) => old.id === item.id));
    return { ...feed, ...base, items: [...kept, divider, ...fresh], boundary: kept.length + 1, resets };
}

/** `transcript-appended` (and a follow's reply): in place, on the end, or gone. */
export function feedAppended(feed: ChatFeed, delta: ChatAppended): ChatFeed {
    // T4 sends the file's candidate for the call awaiting permission with every change.
    const pending = delta.pending === undefined ? feed.pending : delta.pending;
    if (delta.items.length === 0 && delta.removed.length === 0) return delta.newer === feed.newer && pending === feed.pending ? feed : { ...feed, newer: delta.newer, pending };
    const head = feed.items.slice(0, feed.boundary);
    let tail = feed.items.slice(feed.boundary);
    if (delta.removed.length > 0) {
        const gone = new Set(delta.removed);
        tail = tail.filter((item) => !gone.has(item.id));
    }
    const at = new Map<string, number>();
    tail.forEach((item, index) => at.set(item.id, index));
    // An id the kept history holds (a `replaced` file that came back with the same records) is
    // that item again: it is updated where it is, never drawn twice.
    const kept = new Map<string, number>();
    head.forEach((item, index) => kept.set(item.id, index));
    const added: ChatItem[] = [];
    for (const item of delta.items) {
        const index = at.get(item.id);
        const old = kept.get(item.id);
        if (index === undefined && old !== undefined) {
            head[old] = item;
        } else if (index === undefined) {
            at.set(item.id, tail.length + added.length);
            added.push(item);
        } else if (index < tail.length) {
            tail[index] = item;
        } else {
            added[index - tail.length] = item;
        }
    }
    return { ...feed, items: [...head, ...tail, ...added], newer: delta.newer, pending };
}

/** A page back (`transcript-window` with `before`): in front of this file's items. */
export function feedPaged(feed: ChatFeed, window: TranscriptWindow): ChatFeed {
    const held = new Set(feed.items.map((item) => item.id));
    const earlier = window.items.filter((item) => !held.has(item.id));
    return {
        ...feed,
        items: [...feed.items.slice(0, feed.boundary), ...earlier, ...feed.items.slice(feed.boundary)],
        older: window.older,
        paging: 'idle'
    };
}

export function feedPaging(feed: ChatFeed, paging: ChatFeed['paging']): ChatFeed {
    return feed.paging === paging ? feed : { ...feed, paging };
}

/** A request failed: what the view says depends on why. Items already read stay. */
export function feedFailed(feed: ChatFeed, code: ChatTransportErrorCode, message: string): ChatFeed {
    const status: ChatFeedStatus =
        code === 'unsupported' ? 'unsupported' : code === 'missing' ? 'missing' : code === 'no-transcript' ? (feed.items.length > 0 ? 'gone' : 'no-transcript') : 'error';
    return { ...feed, status, message, paging: 'idle' };
}

/** `transcript-reset` `gone`: nothing more will come; what was read stays on screen. */
export function feedGone(feed: ChatFeed): ChatFeed {
    return { ...feed, status: 'gone', message: null, pending: null, paging: 'idle' };
}

/** A reset is being answered with a fresh window: loading, with everything read still shown. */
export function feedResetting(feed: ChatFeed): ChatFeed {
    return { ...feed, status: 'loading', message: null, pending: null, paging: 'idle' };
}

/**
 * The call awaiting permission (§5.4), while the pane waits: the window's hint when that call is
 * still unanswered, else the newest call of the current turn that has no result. A call is in
 * the file before its permission prompt (§1.5 point 6), so the file alone never says a call
 * waits; the pane's status does.
 */
export function pendingCall(items: readonly ChatItem[], hint: string | null, waiting: boolean): string | null {
    if (!waiting) return null;
    const unanswered = (item: ChatItem | undefined): boolean => item?.kind === 'tool' && (item.status === 'running' || item.status === 'pending-permission');
    if (hint !== null && unanswered(items.find((item) => item.id === hint))) return hint;
    for (let at = items.length - 1; at >= 0; at -= 1) {
        const item = items[at] as ChatItem;
        if (item.kind === 'turn-end') return null;
        if (item.kind === 'prompt' && item.origin === 'typed' && item.queued === undefined) return null;
        if (item.kind === 'tool') return unanswered(item) ? item.id : null;
    }
    return null;
}

/** The agent's last reply, for the pane's Copy last output while Chat shows (§5.1). */
export function lastReply(items: readonly ChatItem[]): string | null {
    for (let at = items.length - 1; at >= 0; at -= 1) {
        const item = items[at] as ChatItem;
        if (item.kind === 'agent-text' && item.markdown.trim() !== '') return item.markdown;
    }
    return null;
}

/** An image in the viewer, with when its item was written (the caption's time). */
export interface LightboxImage {
    readonly image: ImageRef;
    readonly at: number;
}

/**
 * The images of one turn, in order, for the image viewer (§5.2): your pasted pictures and every
 * picture a tool returned, so a swipe moves through what that turn showed.
 */
export function turnImages(items: readonly ChatItem[], turn: string): readonly LightboxImage[] {
    const images: LightboxImage[] = [];
    const seen = new Set<string>();
    for (const item of items) {
        if (item.turn !== turn) continue;
        const own = item.kind === 'prompt' || item.kind === 'tool' ? item.images : [];
        for (const image of own) {
            if (seen.has(image.ref)) continue;
            seen.add(image.ref);
            images.push({ image, at: item.at });
        }
    }
    return images;
}

/** The turn an image belongs to (the first item that holds it), or null. */
export function imageTurn(items: readonly ChatItem[], ref: string): string | null {
    for (const item of items) {
        if ((item.kind === 'prompt' || item.kind === 'tool') && item.images.some((image) => image.ref === ref)) return item.turn;
    }
    return null;
}
