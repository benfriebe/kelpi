/**
 * The `ChatTransport` over a host's runtime: the ONE file that speaks the transcript wire
 * (CHAT-VIEW.md §3.2 to §3.4, as task T4 built it: `@kelpi/protocol` `transcript.ts` and
 * socket-handlers.md §15 on `chat/t4-verbs`). Everything else in the Chat view talks to
 * `transport.ts`.
 *
 *   | Request                                                   | Reply                                                     |
 *   | --------------------------------------------------------- | --------------------------------------------------------- |
 *   | `transcript-window {pane_id, thread?, before?, limit?}`   | `{ok, pane_id, thread, agent, title, items, older, newer, pending}` |
 *   | `transcript-follow {pane_id, thread?, after}`             | `{ok, pane_id, thread, items, removed, newer, pending}`   |
 *   | `transcript-unfollow {pane_id, thread?}`                  | `{ok, pane_id, thread}`                                   |
 *   | `transcript-item {pane_id, thread?, item_id, part}`       | `{ok, …, text, truncated}`, or `{ok, …, diff}` for `diff` |
 *
 *   Events, only to the connection that follows: `transcript-appended {paneID, thread, items,
 *   removed, newer, pending}` and `transcript-reset {paneID, thread, reason}` (the follow is over).
 *
 *   Refusals: `{ok: false, error, code}`, the code one of `TranscriptErrorCode` below.
 *
 *   Images: `GET /transcript-assets/c/<credential>/<paneID>/<thread>/<ref>?size=thumb|full` on the
 *   host the runtime dials; the credential is the image pane's (`content/asset-credential.ts`,
 *   `sha256(token)` in base64url), never the token. Anything wrong is a plain 404.
 *
 * The commands go through the runtime's command channel (`commands.raw`, which every WS-only verb
 * uses, `connection/commands.ts`), so a paired host's pane is read through that host's own
 * connection. A daemon from before Chat answers `unknown command`: `unsupported` here, "Chat needs
 * a newer Kelpi on this Mac" on the phone (§3.7).
 *
 * A second follow of the same pane and thread replaces the first on the daemon, and closing the
 * socket unfollows everything. One page may still follow a pane from more than one place (a chat
 * now; the Inbox's Finished card, T8, later), so follows are counted here per pane and thread and
 * the daemon is told `transcript-unfollow` when the last one stops; every follower hears every
 * event. A dropped link forgets them all, and each view follows again from its own cursor.
 */

import type { ChatItem, Diff, TranscriptAgent, TranscriptWindow } from '@kelpi/core/transcript';

import { assetCredentialFor } from '../../content/asset-credential';
import { CommandDisconnectedError, CommandTimeoutError, isOkReply, replyError, type CommandReply } from '../../connection/commands';
import type { KelpiRuntime } from '../../state';
import { ChatTransportError, MAIN_THREAD, type ChatAppended, type ChatFollow, type ChatFollowEvents, type ChatItemPart, type ChatResetReason, type ChatTransport, type ChatTransportErrorCode } from './transport';

// ── T4's wire, copied ──────────────────────────────────────────────────────────────────
//
// REPLACE AT INTEGRATION with `@kelpi/protocol`'s `transcript.ts` (T4, `chat/t4-verbs`):
// `TRANSCRIPT_COMMANDS`, `TRANSCRIPT_APPENDED_MESSAGE`, `TRANSCRIPT_RESET_MESSAGE`,
// `TRANSCRIPT_ASSETS_PREFIX`, `transcriptAssetPath`, `TranscriptErrorCode`,
// `TranscriptWindowReply<ChatItem>`, `TranscriptFollowReply<ChatItem>`, `TranscriptItemReply<Diff>`,
// `TranscriptAppendedMessage<ChatItem>`, `TranscriptResetMessage`. Only the shapes this file reads
// are copied, minimal, field for field.

/** The verbs and events, by name. */
export const TRANSCRIPT_WIRE = {
    window: 'transcript-window',
    follow: 'transcript-follow',
    unfollow: 'transcript-unfollow',
    item: 'transcript-item',
    appended: 'transcript-appended',
    reset: 'transcript-reset',
    assets: '/transcript-assets'
} as const;

/** T4's refusal codes (`TranscriptErrorCode`). */
export type WireErrorCode = 'bad-request' | 'not-allowed' | 'no-transcript' | 'bad-cursor' | 'replaced' | 'stale' | 'unknown-item' | 'no-detail' | 'too-many' | 'failed';

/** `TranscriptWindowReply<ChatItem>`. */
interface WireWindowReply {
    readonly ok: true;
    readonly pane_id: string;
    readonly thread: string;
    readonly agent: 'claude' | 'codex';
    readonly title: string | null;
    readonly items: readonly ChatItem[];
    readonly older: string | null;
    readonly newer: string;
    readonly pending: string | null;
}

/** `TranscriptFollowReply<ChatItem>`, and the same fields on `TranscriptAppendedMessage<ChatItem>`. */
interface WireDelta {
    readonly items: readonly ChatItem[];
    readonly removed: readonly string[];
    readonly newer: string;
    readonly pending: string | null;
}

/** `TranscriptItemReply<Diff>`, the part this file reads. */
type WireItemReply = { readonly text: string; readonly truncated: boolean } | { readonly diff: Diff };

/** `transcriptAssetPath`. */
function wireAssetPath(credential: string, paneID: string, thread: string, ref: string, size: 'thumb' | 'full'): string {
    const segment = (value: string): string => encodeURIComponent(value);
    return `${TRANSCRIPT_WIRE.assets}/c/${segment(credential)}/${segment(paneID)}/${segment(thread)}/${segment(ref)}?size=${size}`;
}

// ── reading the wire ───────────────────────────────────────────────────────────────────

type WireRuntime = Pick<KelpiRuntime, 'commands' | 'connection'>;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A refusal in the view's words. T4's `code` decides; the sentence only splits `no-transcript`
 * ("no transcript yet": the file is not there yet, so the view waits for it, §3.1) and, with no
 * code at all, finds a daemon from before Chat (`unknown command`).
 */
export function wireErrorCode(code: unknown, error: string): ChatTransportErrorCode {
    switch (code as WireErrorCode | undefined) {
        case 'no-transcript':
            return /\byet\b/i.test(error) ? 'missing' : 'no-transcript';
        case 'replaced':
            return 'replaced';
        case 'stale':
        case 'bad-cursor':
            return 'stale';
        case 'bad-request':
        case 'not-allowed':
        case 'unknown-item':
        case 'no-detail':
        case 'too-many':
        case 'failed':
            return 'refused';
        default:
            return /unknown command/i.test(error) ? 'unsupported' : 'refused';
    }
}

function failure(error: unknown, command: string): ChatTransportError {
    if (error instanceof ChatTransportError) return error;
    if (error instanceof CommandTimeoutError) return new ChatTransportError('timeout', `${command} got no answer`);
    if (error instanceof CommandDisconnectedError) return new ChatTransportError('disconnected', 'Not connected to the host');
    return new ChatTransportError('refused', error instanceof Error ? error.message : String(error));
}

function itemsOf(value: unknown): readonly ChatItem[] {
    return Array.isArray(value) ? (value.filter(isRecord) as unknown as ChatItem[]) : [];
}

function stringsOf(value: unknown): readonly string[] {
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

function cursorOf(value: unknown): string | null {
    return typeof value === 'string' && value.length > 0 ? value : null;
}

/** A `transcript-window` reply as T1's `TranscriptWindow`. */
export function readWindow(reply: CommandReply): TranscriptWindow {
    const wire = reply as unknown as Partial<WireWindowReply>;
    const newer = cursorOf(wire.newer);
    if (newer === null) throw new ChatTransportError('refused', 'The host sent a window with no cursor');
    return {
        agent: (wire.agent === 'codex' ? 'codex' : 'claude') as TranscriptAgent,
        title: typeof wire.title === 'string' ? wire.title : null,
        items: itemsOf(wire.items),
        older: cursorOf(wire.older),
        newer,
        pending: typeof wire.pending === 'string' ? wire.pending : null
    };
}

/** A follow's reply, or a `transcript-appended` event, as a delta. */
export function readAppended(message: Record<string, unknown>): ChatAppended {
    const wire = message as unknown as Partial<WireDelta>;
    const newer = cursorOf(wire.newer);
    if (newer === null) throw new ChatTransportError('refused', 'The host sent a change with no cursor');
    return { items: itemsOf(wire.items), removed: stringsOf(wire.removed), newer, pending: typeof wire.pending === 'string' ? wire.pending : null };
}

function readReason(value: unknown): ChatResetReason {
    return value === 'gone' || value === 'replaced' ? value : 'new-session';
}

interface Listener {
    readonly events: ChatFollowEvents;
    /** Events that arrived before the follow's own reply was handed over. */
    held: Array<() => void> | null;
}

/** The transport for one host's runtime. Use `chatTransportFor`, which keeps one per runtime. */
export function createWsChatTransport(runtime: WireRuntime): ChatTransport {
    const listeners = new Map<string, Set<Listener>>();
    const connectionListeners = new Set<(connected: boolean) => void>();
    const key = (paneID: string, thread: string): string => `${paneID}#${thread}`;
    let wired = false;

    const send = async (command: string, fields: Record<string, string | number | undefined>): Promise<CommandReply> => {
        if (!runtime.connection.isConnected) throw new ChatTransportError('disconnected', 'Not connected to the host');
        const payload: Record<string, string | number> = { command };
        for (const [name, value] of Object.entries(fields)) if (value !== undefined) payload[name] = value;
        let reply: CommandReply;
        try {
            reply = await runtime.commands.raw(payload);
        } catch (error) {
            throw failure(error, command);
        }
        if (!isOkReply(reply)) {
            const words = replyError(reply);
            throw new ChatTransportError(wireErrorCode(reply['code'], words), words);
        }
        return reply;
    };

    const deliver = (listener: Listener, run: () => void): void => {
        if (listener.held !== null) listener.held.push(run);
        else run();
    };

    /** The session's JSON stream and its status, heard once, on first use. */
    const wire = (): void => {
        if (wired) return;
        wired = true;
        runtime.connection.on('message', (message) => {
            const type = message['type'];
            if (type !== TRANSCRIPT_WIRE.appended && type !== TRANSCRIPT_WIRE.reset) return;
            const paneID = message['paneID'];
            if (typeof paneID !== 'string') return;
            const thread = typeof message['thread'] === 'string' ? message['thread'] : MAIN_THREAD;
            const set = listeners.get(key(paneID, thread));
            if (set === undefined) return;
            if (type === TRANSCRIPT_WIRE.reset) {
                // The follow is over on the daemon; each view opens again from a fresh window.
                listeners.delete(key(paneID, thread));
                const reason = readReason(message['reason']);
                for (const listener of set) deliver(listener, () => listener.events.reset(reason));
                return;
            }
            let delta: ChatAppended;
            try {
                delta = readAppended(message);
            } catch {
                return;
            }
            for (const listener of set) deliver(listener, () => listener.events.appended(delta));
        });
        runtime.connection.on('status', (status) => {
            const up = status === 'connected';
            // Closing the socket unfollowed everything on the daemon's side.
            if (!up) listeners.clear();
            for (const listener of [...connectionListeners]) listener(up);
        });
    };

    return {
        async window(request) {
            wire();
            const reply = await send(TRANSCRIPT_WIRE.window, { pane_id: request.paneID, thread: request.thread ?? MAIN_THREAD, before: request.before, limit: request.limit });
            return readWindow(reply);
        },
        async follow(request, events) {
            wire();
            const thread = request.thread ?? MAIN_THREAD;
            const id = key(request.paneID, thread);
            // Listening before the request goes out, so nothing sent right after the reply is lost.
            const listener: Listener = { events, held: [] };
            const set = listeners.get(id) ?? new Set<Listener>();
            set.add(listener);
            listeners.set(id, set);
            const stop = (): void => {
                const current = listeners.get(id);
                if (current === undefined || !current.delete(listener)) return;
                if (current.size > 0) return;
                listeners.delete(id);
                void send(TRANSCRIPT_WIRE.unfollow, { pane_id: request.paneID, thread }).catch(() => undefined);
            };
            let reply: CommandReply;
            try {
                reply = await send(TRANSCRIPT_WIRE.follow, { pane_id: request.paneID, thread, after: request.after });
            } catch (error) {
                listeners.get(id)?.delete(listener);
                if (listeners.get(id)?.size === 0) listeners.delete(id);
                throw error;
            }
            const gap = readAppended(reply);
            // The reply is the caller's to apply first (in its `await`'s continuation); what
            // arrived meanwhile is let go a task later, in order, after it.
            setTimeout(() => {
                const held = listener.held ?? [];
                listener.held = null;
                for (const run of held) run();
            }, 0);
            const handle: ChatFollow = { ...gap, unfollow: stop };
            return handle;
        },
        async item(request) {
            wire();
            const reply = (await send(TRANSCRIPT_WIRE.item, { pane_id: request.paneID, thread: request.thread ?? MAIN_THREAD, item_id: request.itemID, part: request.part })) as unknown as Partial<WireItemReply> & Record<string, unknown>;
            if (isRecord(reply['diff'])) return { kind: 'diff', diff: reply['diff'] as unknown as Diff } satisfies ChatItemPart;
            const text = reply['text'];
            if (typeof text !== 'string') throw new ChatTransportError('refused', 'The host sent nothing to show');
            return { kind: 'text', text, truncated: reply['truncated'] === true };
        },
        imageURL(paneID, thread, image, size) {
            const target = (runtime.connection as { readonly target?: string }).target;
            if (target === undefined) return null;
            let url: URL;
            try {
                url = new URL(target, globalThis.location?.href ?? 'http://localhost/');
            } catch {
                return null;
            }
            const protocol = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol;
            if (protocol !== 'http:' && protocol !== 'https:') return null;
            const token = url.searchParams.get('token');
            // The route takes only the credentialed form; a host reached without a token has none.
            if (token === null || token.length === 0) return null;
            // The daemon's routes hang off whatever prefix its `/ws` does.
            const root = url.pathname.replace(/\/ws\/?$/, '').replace(/\/$/, '');
            return `${protocol}//${url.host}${root}${wireAssetPath(assetCredentialFor(token), paneID, thread, image.ref, size)}`;
        },
        connected: () => runtime.connection.isConnected,
        onConnection(listener) {
            wire();
            connectionListeners.add(listener);
            return () => {
                connectionListeners.delete(listener);
            };
        }
    };
}

const transports = new WeakMap<object, ChatTransport>();

/** The one transport for a host's runtime (the origin's, or a paired daemon's). */
export function chatTransportFor(runtime: WireRuntime): ChatTransport {
    let transport = transports.get(runtime);
    if (transport === undefined) {
        transport = createWsChatTransport(runtime);
        transports.set(runtime, transport);
    }
    return transport;
}
