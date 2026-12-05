/**
 * The Chat verbs (phone UI phase 2, CHAT-VIEW.md §3.2 to §3.6, docs/socket-handlers.md §15).
 *
 * A phone's Chat view reads an agent pane's transcript through four WebSocket verbs and two
 * events, and fetches the pictures in it over one HTTP route. They are WS-only, as the
 * `content-*` and `csv-*` verbs are: the control socket's vocabulary (wire-protocol.md) does not
 * change, and the CLI needs nothing new. This module is the one place their names, payloads,
 * replies, error codes and limits live, so the daemon's hub and the phone's transport validate
 * the same way and a phone can be written against these types alone.
 *
 *   transcript-window    `pane_id`, `thread?`, `before?`, `limit?`  → a window of items
 *   transcript-follow    `pane_id`, `thread?`, `after`              → the gap since `after`, then events
 *   transcript-unfollow  `pane_id`, `thread?`                       → `{ok}`, events stop
 *   transcript-item      `pane_id`, `thread?`, `item_id`, `part`    → one item's whole output, input, text or diff
 *   transcript-file      `pane_id`, `thread?`, `path` or `image`    → a file the session named, checked, in a viewer pane
 *
 *   viewer-seen          `pane_id` (a viewer pane's)                → `{ok}`, the viewer is still on screen
 *   viewer-close         `pane_id` (a viewer pane's)                → `{ok, closed}`, the viewer pane is gone
 *
 *   transcript-appended  `{paneID, thread, items, removed, newer, pending}`  to followers only
 *   transcript-reset     `{paneID, thread, reason}`                          to followers only
 *
 *   GET /transcript-assets/c/<credential>/<paneID>/<thread>/<ref>?size=thumb|full
 *
 * **Every request names a pane, never a path.** The daemon finds the file from its own state
 * (the pane's `agentTranscriptPath`, checked again on every read) and a thread id is a name the
 * daemon resolves beside that file. A cursor is opaque and names a file only by its identity, so
 * a cursor from one file is refused on another.
 *
 * **The items are `@kelpi/core/transcript`'s `ChatItem`s**, which this package cannot import
 * (core depends on protocol), so the reply and event types below are generic over the item and
 * the diff. A client instantiates them: `TranscriptWindowReply<ChatItem>`.
 */

export const TRANSCRIPT_COMMANDS = ['transcript-window', 'transcript-follow', 'transcript-unfollow', 'transcript-item', 'transcript-file'] as const;
export type TranscriptCommand = (typeof TRANSCRIPT_COMMANDS)[number];

export function isTranscriptCommand(command: string): command is TranscriptCommand {
    return (TRANSCRIPT_COMMANDS as readonly string[]).includes(command);
}

/** New and changed items after a follower's cursor. */
export const TRANSCRIPT_APPENDED_MESSAGE = 'transcript-appended';
/** The file a follower read is not the pane's transcript any more: fetch a fresh window. */
export const TRANSCRIPT_RESET_MESSAGE = 'transcript-reset';

/** The pane's own session. Anything else names a subagent of it. */
export const TRANSCRIPT_MAIN_THREAD = 'main';

const THREAD = /^[A-Za-z0-9_-]{1,64}$/;

/** `main`, or a subagent's id: letters, digits, `_` and `-`, at most 64. Never a path. */
export function isTranscriptThread(value: string): boolean {
    return THREAD.test(value);
}

/**
 * What `transcript-item` can return. `output` is a tool's whole output, `input` its whole input
 * (a shell command, the call's arguments), `diff` an edit's whole diff, `text` an agent reply,
 * thinking or notice cut in the window.
 */
export const TRANSCRIPT_ITEM_PARTS = ['output', 'diff', 'input', 'text'] as const;
export type TranscriptItemPart = (typeof TRANSCRIPT_ITEM_PARTS)[number];

/**
 * Why a follower's file is no longer the one it read: the hooks named a new file for the pane
 * (`/clear`, a resume), the file at the path changed identity or shrank, or it is gone (deleted,
 * the pane closed, or the agent ended and the 30 s grace ran out).
 */
export const TRANSCRIPT_RESET_REASONS = ['new-session', 'replaced', 'gone'] as const;
export type TranscriptResetReason = (typeof TRANSCRIPT_RESET_REASONS)[number];

/**
 * The `code` of every refusal, so a client acts on the code and shows the sentence:
 *
 *   bad-request   a field is missing or malformed (the sentence says which)
 *   not-allowed   this connection may not read transcripts (a plugin's session)
 *   no-transcript the pane is not there, is not an agent pane, or has no transcript (yet), or
 *                 the thread names no subagent of it
 *   bad-cursor    the cursor is not one the daemon wrote, or not at a line start
 *   replaced      the cursor names another file (a new session, a replaced file): take a fresh window
 *   stale         the follow cursor is too far behind to catch up from: take a fresh window
 *   unknown-item  no item with that id in this transcript (within what the daemon searched)
 *   no-detail     the item has no such part
 *   too-many      this connection follows too many transcripts already, or holds too many viewers
 *   no-file       `transcript-file`: the file is not there, is not a regular file, or changed while
 *                 it was opened
 *   too-large     `transcript-file`: the file is over its viewer's cap (`TRANSCRIPT_WIRE_LIMITS.viewerBytes`)
 *   closed        `viewer-seen`: the viewer pane is gone (closed, or reaped); open the file again
 *   failed        anything else (an I/O error); the sentence says what
 */
export const TRANSCRIPT_ERROR_CODES = [
    'bad-request',
    'not-allowed',
    'no-transcript',
    'bad-cursor',
    'replaced',
    'stale',
    'unknown-item',
    'no-detail',
    'too-many',
    'no-file',
    'too-large',
    'closed',
    'failed'
] as const;
export type TranscriptErrorCode = (typeof TRANSCRIPT_ERROR_CODES)[number];

const KIB = 1024;
const MIB = 1024 * KIB;

/**
 * The limits a client can see on the wire (CHAT-VIEW.md §3.6). The reading caps (16 MB scanned
 * per window, 8 MB per line, 64 KB of agent text per item, the output preview) are
 * `TRANSCRIPT_LIMITS` in `@kelpi/core/transcript`, where the reader enforces them.
 */
export const TRANSCRIPT_WIRE_LIMITS = {
    /** `transcript-window`'s `limit` (turns) when none is given. */
    defaultTurns: 2,
    /** The largest `limit` accepted; a larger one is clamped, never refused. */
    maxTurns: 20,
    /** Items in one window. Past it the window starts later and `older` continues. */
    windowItems: 200,
    /** `transcript-item` text (output, input, text), in UTF-8 bytes. Past it: `truncated: true`. */
    itemTextBytes: 256 * KIB,
    /** `transcript-item` diff lines. Past it: the diff's `more: true`. */
    itemDiffLines: 5000,
    /** An image the assets route serves, decoded. A larger one is a 404. */
    imageBytes: 20 * MIB,
    /** A thumbnail's long edge, in pixels. */
    thumbEdge: 640,
    /** Transcripts one connection may follow at once. */
    followsPerConnection: 32,
    /** An `item_id` longer than this is refused. Ids are uuids, `tool_use` ids and the like. */
    itemIDLength: 256,
    /** A cursor longer than this is refused. */
    cursorLength: 128,
    /** A `transcript-file` path longer than this is refused (macOS's `PATH_MAX` is 1024). */
    filePathLength: 4096,
    /** Viewer panes one connection holds at once; opening one more closes its oldest. */
    viewersPerConnection: 8,
    /** A viewer pane nobody has said is on screen for this long is closed (CHAT-VIEW.md C5). */
    viewerUnseenMs: 10 * 60 * 1000,
    /** How often a phone says its viewer is still on screen (`viewer-seen`). */
    viewerSeenEveryMs: 60 * 1000,
    /** The largest file each viewer shows. Over it: `too-large`. */
    viewerBytes: {
        markdown: 2 * MIB,
        text: 2 * MIB,
        image: 20 * MIB,
        csv: 64 * MIB
    }
} as const;

// ── the image route (§3.4) ──────────────────────────────────────────────────────────

/** The HTTP route images in a transcript are served from. */
export const TRANSCRIPT_ASSETS_PREFIX = '/transcript-assets';

export type TranscriptImageSize = 'thumb' | 'full';

/**
 * The URL path of one image: `/transcript-assets/c/<credential>/<paneID>/<thread>/<ref>?size=…`.
 * `credential` is the asset credential the image pane uses (`sha256(token)`, base64url,
 * `client/src/content/asset-credential.ts`), never the token. `ref` is an `ImageRef.ref`.
 */
export function transcriptAssetPath(credential: string, paneID: string, thread: string, ref: string, size: TranscriptImageSize): string {
    const segment = (value: string): string => encodeURIComponent(value);
    return `${TRANSCRIPT_ASSETS_PREFIX}/c/${segment(credential)}/${segment(paneID)}/${segment(thread)}/${segment(ref)}?size=${size}`;
}

export interface TranscriptAssetRequest {
    readonly credential: string;
    readonly paneID: string;
    readonly thread: string;
    readonly ref: string;
}

/**
 * The parts of a `/transcript-assets/c/…` pathname, or null for anything not exactly that shape.
 * Percent-decoding happens per segment, so an encoded `/` cannot add a segment, and a segment
 * that decodes to a separator, a NUL or nothing is refused.
 */
export function parseTranscriptAssetPath(pathname: string): TranscriptAssetRequest | null {
    const prefix = `${TRANSCRIPT_ASSETS_PREFIX}/c/`;
    if (!pathname.startsWith(prefix)) return null;
    const parts = pathname.slice(prefix.length).split('/');
    if (parts.length !== 4) return null;
    const decoded: string[] = [];
    for (const part of parts) {
        let value: string;
        try {
            value = decodeURIComponent(part);
        } catch {
            return null;
        }
        if (value === '' || value.length > 512 || /[/\\\0]/.test(value)) return null;
        decoded.push(value);
    }
    const [credential, paneID, thread, ref] = decoded as [string, string, string, string];
    if (!isTranscriptThread(thread)) return null;
    return { credential, paneID, thread, ref };
}

// ── requests ────────────────────────────────────────────────────────────────────────

export type TranscriptDecoded<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

export interface TranscriptWindowRequest {
    readonly paneID: string;
    readonly thread: string;
    /** A window's `older`: the page before it. Null for the newest turns. */
    readonly before: string | null;
    /** Turns, 1 to `maxTurns`. */
    readonly turns: number;
}

export interface TranscriptFollowRequest {
    readonly paneID: string;
    readonly thread: string;
    /** A window's (or the last event's) `newer`. */
    readonly after: string;
}

export interface TranscriptUnfollowRequest {
    readonly paneID: string;
    readonly thread: string;
}

export interface TranscriptItemRequest {
    readonly paneID: string;
    readonly thread: string;
    readonly itemID: string;
    readonly part: TranscriptItemPart;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const refuse = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** `pane_id` and `thread` (default `main`), shared by every verb. */
function decodeTarget(command: TranscriptCommand, payload: unknown): TranscriptDecoded<{ paneID: string; thread: string }> {
    if (!isRecord(payload)) return refuse(`${command} requires pane_id`);
    const paneID = payload['pane_id'];
    if (typeof paneID !== 'string' || paneID === '') return refuse(`${command} requires pane_id`);
    if (paneID.length > 128 || /[/\\\0]/.test(paneID)) return refuse(`${command}: pane_id is not a pane id`);
    const rawThread = payload['thread'];
    if (rawThread !== undefined && rawThread !== null && typeof rawThread !== 'string') return refuse(`${command}: thread must be a string`);
    const thread = typeof rawThread === 'string' && rawThread !== '' ? rawThread : TRANSCRIPT_MAIN_THREAD;
    if (!isTranscriptThread(thread)) return refuse(`${command}: thread must be 'main' or a subagent id`);
    return { ok: true, value: { paneID, thread } };
}

function decodeCursorField(command: TranscriptCommand, field: string, value: unknown): TranscriptDecoded<string | null> {
    if (value === undefined || value === null) return { ok: true, value: null };
    if (typeof value !== 'string' || value === '' || value.length > TRANSCRIPT_WIRE_LIMITS.cursorLength) {
        return refuse(`${command}: ${field} must be a cursor from an earlier reply`);
    }
    return { ok: true, value };
}

export function decodeTranscriptWindowRequest(payload: unknown): TranscriptDecoded<TranscriptWindowRequest> {
    const target = decodeTarget('transcript-window', payload);
    if (!target.ok) return target;
    const record = payload as Record<string, unknown>;
    const before = decodeCursorField('transcript-window', 'before', record['before']);
    if (!before.ok) return before;
    const rawLimit = record['limit'];
    let turns: number = TRANSCRIPT_WIRE_LIMITS.defaultTurns;
    if (rawLimit !== undefined && rawLimit !== null) {
        if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 1) {
            return refuse('transcript-window: limit must be a whole number of turns, 1 or more');
        }
        turns = Math.min(rawLimit, TRANSCRIPT_WIRE_LIMITS.maxTurns);
    }
    return { ok: true, value: { ...target.value, before: before.value, turns } };
}

export function decodeTranscriptFollowRequest(payload: unknown): TranscriptDecoded<TranscriptFollowRequest> {
    const target = decodeTarget('transcript-follow', payload);
    if (!target.ok) return target;
    const after = decodeCursorField('transcript-follow', 'after', (payload as Record<string, unknown>)['after']);
    if (!after.ok) return after;
    if (after.value === null) return refuse("transcript-follow requires after (a window's newer)");
    return { ok: true, value: { ...target.value, after: after.value } };
}

export function decodeTranscriptUnfollowRequest(payload: unknown): TranscriptDecoded<TranscriptUnfollowRequest> {
    return decodeTarget('transcript-unfollow', payload);
}

export function decodeTranscriptItemRequest(payload: unknown): TranscriptDecoded<TranscriptItemRequest> {
    const target = decodeTarget('transcript-item', payload);
    if (!target.ok) return target;
    const record = payload as Record<string, unknown>;
    const itemID = record['item_id'];
    if (typeof itemID !== 'string' || itemID === '') return refuse('transcript-item requires item_id');
    if (itemID.length > TRANSCRIPT_WIRE_LIMITS.itemIDLength || itemID.includes('\0')) return refuse('transcript-item: item_id is not an item id');
    const part = record['part'];
    if (typeof part !== 'string' || !(TRANSCRIPT_ITEM_PARTS as readonly string[]).includes(part)) {
        return refuse(`transcript-item: part must be one of ${TRANSCRIPT_ITEM_PARTS.join(', ')}`);
    }
    return { ok: true, value: { ...target.value, itemID, part: part as TranscriptItemPart } };
}

/**
 * What `transcript-file` opens: a file by `path`, which must be one the pane's session named (a
 * Read, Write or Edit, a Codex file change or image view) or one inside the pane's workspace; or a
 * picture inside the transcript by its `ImageRef.ref`, for the image viewer's "Image pane".
 */
export type TranscriptFileSource =
    | { readonly kind: 'path'; readonly path: string }
    | { readonly kind: 'image'; readonly ref: string };

export interface TranscriptFileRequest {
    readonly paneID: string;
    readonly thread: string;
    readonly source: TranscriptFileSource;
}

/** An `ImageRef.ref`: a line's byte offset, then one to four steps (`18843201.c2.i0`). */
const IMAGE_REF = /^[0-9]{1,16}(\.[a-z][0-9]{1,6}){1,4}$/;

export function decodeTranscriptFileRequest(payload: unknown): TranscriptDecoded<TranscriptFileRequest> {
    const target = decodeTarget('transcript-file', payload);
    if (!target.ok) return target;
    const record = payload as Record<string, unknown>;
    const path = record['path'];
    const image = record['image'];
    const hasPath = path !== undefined && path !== null;
    const hasImage = image !== undefined && image !== null;
    if (hasPath === hasImage) return refuse('transcript-file requires path or image (one of them)');
    if (hasPath) {
        if (typeof path !== 'string' || path === '') return refuse('transcript-file: path must be a string');
        if (path.length > TRANSCRIPT_WIRE_LIMITS.filePathLength || path.includes('\0')) return refuse('transcript-file: path is not a path');
        if (!path.startsWith('/')) return refuse('transcript-file: path must be absolute, as the transcript names it');
        return { ok: true, value: { ...target.value, source: { kind: 'path', path } } };
    }
    if (typeof image !== 'string' || !IMAGE_REF.test(image)) return refuse("transcript-file: image must be an image's ref");
    return { ok: true, value: { ...target.value, source: { kind: 'image', ref: image } } };
}

/**
 * The viewer pane verbs (CHAT-VIEW.md C5). A viewer pane is opened by `transcript-file` for the
 * connection that asked, outside every layout, and belongs to that connection alone: these name
 * one of its own viewer panes, and any other id is answered as a pane that does not exist.
 *
 *   viewer-seen    `pane_id` → `{ok, pane_id}`, or `closed` when it is gone (reaped, or closed)
 *   viewer-close   `pane_id` → `{ok, pane_id, closed}`; idempotent, `closed` says whether it was open
 */
export const VIEWER_COMMANDS = ['viewer-seen', 'viewer-close'] as const;
export type ViewerCommand = (typeof VIEWER_COMMANDS)[number];

export function isViewerCommand(command: string): command is ViewerCommand {
    return (VIEWER_COMMANDS as readonly string[]).includes(command);
}

export function decodeViewerRequest(command: ViewerCommand, payload: unknown): TranscriptDecoded<{ readonly paneID: string }> {
    if (!isRecord(payload)) return refuse(`${command} requires pane_id`);
    const paneID = payload['pane_id'];
    if (typeof paneID !== 'string' || paneID === '') return refuse(`${command} requires pane_id`);
    if (paneID.length > 128 || /[/\\\0]/.test(paneID)) return refuse(`${command}: pane_id is not a pane id`);
    return { ok: true, value: { paneID } };
}

// ── replies and events ──────────────────────────────────────────────────────────────

export interface TranscriptFailure {
    readonly ok: false;
    readonly error: string;
    readonly code: TranscriptErrorCode;
}

/**
 * `transcript-window`'s answer: the newest `limit` turns (or those before `before`), newest last.
 * `older` pages back (null at the file's start); `newer` is where a follow starts. `pending` is
 * the tool item the file shows as the agent's newest unanswered call, at the live edge only: a
 * call is written before its permission prompt, so the client shows it as awaiting permission
 * only while the pane's `status` is `waitingForInput` (the daemon does not rewrite the item).
 */
export interface TranscriptWindowReply<Item = unknown> {
    readonly ok: true;
    readonly pane_id: string;
    readonly thread: string;
    readonly agent: 'claude' | 'codex';
    readonly title: string | null;
    readonly items: readonly Item[];
    readonly older: string | null;
    readonly newer: string;
    readonly pending: string | null;
}

/**
 * `transcript-follow`'s answer: every item new or changed since `after` (an item whose id the
 * client holds replaces it), the ids removed since (a queued message taken), the cursor the
 * events continue from, and `pending` as in a window. Events follow only after this reply.
 */
export interface TranscriptFollowReply<Item = unknown> {
    readonly ok: true;
    readonly pane_id: string;
    readonly thread: string;
    readonly items: readonly Item[];
    readonly removed: readonly string[];
    readonly newer: string;
    readonly pending: string | null;
}

export interface TranscriptUnfollowReply {
    readonly ok: true;
    readonly pane_id: string;
    readonly thread: string;
}

/**
 * `transcript-item`'s answer: `text` (with `truncated` when cut at `itemTextBytes`) for
 * `output`, `input` and `text`; `diff` (a `Diff`, `more` when cut at `itemDiffLines`) for `diff`.
 */
export type TranscriptItemReply<DiffShape = unknown> =
    | {
          readonly ok: true;
          readonly pane_id: string;
          readonly thread: string;
          readonly item_id: string;
          readonly part: Exclude<TranscriptItemPart, 'diff'>;
          readonly text: string;
          readonly truncated: boolean;
      }
    | {
          readonly ok: true;
          readonly pane_id: string;
          readonly thread: string;
          readonly item_id: string;
          readonly part: 'diff';
          readonly diff: DiffShape;
      };

/** Sent only to connections following that pane and thread. Empty reads send nothing. */
export interface TranscriptAppendedMessage<Item = unknown> {
    readonly type: typeof TRANSCRIPT_APPENDED_MESSAGE;
    readonly paneID: string;
    readonly thread: string;
    readonly items: readonly Item[];
    readonly removed: readonly string[];
    readonly newer: string;
    readonly pending: string | null;
}

/**
 * How a file is shown: the markdown preview, the image pane, the csv grid, a read-only text view
 * (code and plain text), or `none` (binary: the phone says so and offers the Mac).
 */
export const VIEWER_KINDS = ['markdown', 'image', 'csv', 'text', 'none'] as const;
export type ViewerKind = (typeof VIEWER_KINDS)[number];

/**
 * The viewer pane `transcript-file` opened: a pane outside every layout, owned by the connection
 * that asked, shown with the existing components. `type` is the pane type the content verbs see:
 * `markdown` for the markdown preview AND the text view (whose text is the content state's
 * `text`, never rendered), `image` for the image pane, `csv` for the grid. Read only.
 */
export interface TranscriptViewerPane {
    readonly pane_id: string;
    readonly type: 'markdown' | 'image' | 'csv';
    /** The file the pane shows: the checked real path, or a picture's cached copy. */
    readonly file_path: string;
}

/**
 * `transcript-file`'s answer. `path` is the real path that was checked, `name` the name to show,
 * `display` where it sits (relative to the workspace when inside it), `viewer` how it shows,
 * `size` in bytes and `mtime` in epoch ms. `viewer_pane` is null exactly for `viewer: 'none'`.
 */
export interface TranscriptFileReply {
    readonly ok: true;
    readonly pane_id: string;
    readonly thread: string;
    readonly path: string;
    readonly name: string;
    readonly display: string;
    readonly viewer: ViewerKind;
    readonly size: number;
    readonly mtime: number;
    readonly viewer_pane: TranscriptViewerPane | null;
}

export interface ViewerSeenReply {
    readonly ok: true;
    readonly pane_id: string;
}

export interface ViewerCloseReply {
    readonly ok: true;
    readonly pane_id: string;
    readonly closed: boolean;
}

/** Sent only to followers; the follow is over, and the client takes a fresh window. */
export interface TranscriptResetMessage {
    readonly type: typeof TRANSCRIPT_RESET_MESSAGE;
    readonly paneID: string;
    readonly thread: string;
    readonly reason: TranscriptResetReason;
}
