/**
 * The phone's file viewer, as one small interface (CHAT-VIEW.md §3.4, §5.2, C5; phone Chat T6),
 * and the ONE file that speaks its wire:
 *
 *   | Request                                              | Reply                                                     |
 *   | ---------------------------------------------------- | --------------------------------------------------------- |
 *   | `transcript-file {pane_id, thread?, path}`           | `{ok, path, name, display, viewer, size, mtime, viewer_pane}` |
 *   | `transcript-file {pane_id, thread?, image}`          | the same, for a picture of the transcript (an image pane) |
 *   | `viewer-seen {pane_id}`                              | `{ok}`, or `code: 'closed'` once the daemon let it go     |
 *   | `viewer-close {pane_id}`                             | `{ok, closed}`                                            |
 *
 *   Refusals: `{ok: false, error, code}`; `not-allowed` (not a file the session named or one in
 *   its workspace, or a secret), `no-file`, `too-large`, `bad-request`, `no-transcript`.
 *
 * `viewer_pane` is a pane the daemon opened for THIS connection outside every layout: the Mac
 * never shows it. The viewer screen draws it with the existing bodies (the markdown preview, the
 * image pane, the csv grid, the editor's read-only view) over the existing `content-*` and `csv-*`
 * verbs, and closes it when it goes. A dropped link closes it on the daemon, so the screen asks
 * again when the link is back.
 *
 * "Open on the Mac" is the existing `open` verb, beside the agent's pane in the background: it DOES
 * put the file on the Mac, which is what the person asked for. It names the path as the transcript
 * does and the thread it came from: a paired device's `open` is held to the viewer's own rules
 * (socket-handlers.md §8.1.1), so it opens every file the viewer could, and nothing else. A
 * refusal is `{ok: false, error, code}` in the same codes.
 */

import { TRANSCRIPT_MAIN_THREAD, VIEWER_KINDS, type JsonObject, type TranscriptFileReply, type ViewerKind } from '@kelpi/protocol';

import { CommandDisconnectedError, CommandTimeoutError, isOkReply, replyError, type CommandReply } from '../../connection/commands';
import type { KelpiRuntime } from '../../state';

export type ViewerSource = { readonly kind: 'path'; readonly path: string } | { readonly kind: 'image'; readonly ref: string };

export interface ViewerOpenRequest {
    /** The agent pane whose chat the file came from. */
    readonly paneID: string;
    readonly thread?: string | undefined;
    readonly source: ViewerSource;
}

/** The pane the daemon opened for the viewer, and what it shows. */
export interface ViewerPaneRef {
    readonly paneID: string;
    readonly type: 'markdown' | 'image' | 'csv';
    readonly filePath: string;
}

export interface ViewerOpened {
    readonly path: string;
    readonly name: string;
    readonly display: string;
    readonly viewer: ViewerKind;
    readonly size: number;
    readonly mtime: number;
    /** Null for a file shown as `none` (binary). */
    readonly pane: ViewerPaneRef | null;
}

/**
 * Why a file did not open, in the words the screen acts on: `not-allowed` and `too-large` say why
 * and offer the Mac; `missing` is gone; `unsupported` is a host from before viewers (the Mac is
 * the way); `disconnected` waits for the link; `refused` is anything else, with its sentence.
 */
export type ViewerErrorCode = 'not-allowed' | 'too-large' | 'missing' | 'unsupported' | 'disconnected' | 'refused';

export class ViewerError extends Error {
    constructor(
        readonly code: ViewerErrorCode,
        message: string
    ) {
        super(message);
        this.name = 'ViewerError';
    }
}

export interface ViewerHost {
    /** The host's runtime: the content and csv verbs, the asset route, the `open` verb. */
    readonly runtime: KelpiRuntime;
    /** `transcript-file`. Rejects with a `ViewerError`. */
    open(request: ViewerOpenRequest): Promise<ViewerOpened>;
    /** `viewer-seen`: false once the daemon has closed it (reaped, or the link dropped). */
    seen(viewerPaneID: string): Promise<boolean>;
    /** `viewer-close`. Fire and forget: a pane already gone is fine. */
    close(viewerPaneID: string): void;
    /**
     * "Open on the Mac": the `open` verb, beside the agent pane, without moving the Mac's focus.
     * `path` as the transcript names it (or the picture's copy), `thread` the one it came from.
     */
    openOnMac(path: string, agentPaneID: string, thread?: string): Promise<void>;
}

type WireRuntime = Pick<KelpiRuntime, 'commands' | 'connection'>;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorOf(reply: CommandReply): ViewerError {
    const message = replyError(reply);
    const code = (reply as { readonly code?: unknown }).code;
    switch (code) {
        case 'not-allowed':
            return new ViewerError('not-allowed', message);
        case 'too-large':
            return new ViewerError('too-large', message);
        case 'no-file':
            return new ViewerError('missing', message);
        default:
            if (code === undefined && /unknown command/i.test(message)) return new ViewerError('unsupported', 'This Mac runs a Kelpi from before file viewers.');
            return new ViewerError('refused', message);
    }
}

function failure(error: unknown): ViewerError {
    if (error instanceof ViewerError) return error;
    if (error instanceof CommandDisconnectedError) return new ViewerError('disconnected', 'Not connected to the host');
    if (error instanceof CommandTimeoutError) return new ViewerError('refused', 'The host did not answer');
    return new ViewerError('refused', error instanceof Error ? error.message : String(error));
}

/** A `transcript-file` reply as the screen's `ViewerOpened`. */
export function readOpened(reply: CommandReply): ViewerOpened {
    const wire = reply as unknown as Partial<TranscriptFileReply>;
    const viewer = (VIEWER_KINDS as readonly string[]).includes(String(wire.viewer)) ? (wire.viewer as ViewerKind) : 'none';
    const pane = isRecord(wire.viewer_pane) ? wire.viewer_pane : null;
    const type = pane?.['type'];
    const paneID = pane?.['pane_id'];
    const filePath = pane?.['file_path'];
    return {
        path: typeof wire.path === 'string' ? wire.path : '',
        name: typeof wire.name === 'string' ? wire.name : '',
        display: typeof wire.display === 'string' ? wire.display : '',
        viewer,
        size: typeof wire.size === 'number' ? wire.size : 0,
        mtime: typeof wire.mtime === 'number' ? wire.mtime : 0,
        pane:
            typeof paneID === 'string' && typeof filePath === 'string' && (type === 'markdown' || type === 'image' || type === 'csv') && viewer !== 'none'
                ? { paneID, type, filePath }
                : null
    };
}

export function viewerHostFor(runtime: KelpiRuntime): ViewerHost {
    const wire: WireRuntime = runtime;
    const raw = (payload: JsonObject): Promise<CommandReply> => wire.commands.raw(payload);
    return {
        runtime,
        async open(request) {
            const payload: JsonObject = {
                command: 'transcript-file',
                pane_id: request.paneID,
                thread: request.thread ?? TRANSCRIPT_MAIN_THREAD,
                ...(request.source.kind === 'path' ? { path: request.source.path } : { image: request.source.ref })
            };
            let reply: CommandReply;
            try {
                reply = await raw(payload);
            } catch (error) {
                throw failure(error);
            }
            if (!isOkReply(reply)) throw errorOf(reply);
            return readOpened(reply);
        },
        async seen(viewerPaneID) {
            try {
                const reply = await raw({ command: 'viewer-seen', pane_id: viewerPaneID });
                return isOkReply(reply);
            } catch {
                // A dropped link closed it on the daemon too.
                return false;
            }
        },
        close(viewerPaneID) {
            void raw({ command: 'viewer-close', pane_id: viewerPaneID }).catch(() => undefined);
        },
        async openOnMac(path, agentPaneID, thread) {
            let reply: CommandReply;
            try {
                reply = await wire.commands.openFile({ path, paneID: agentPaneID, focus: false, ...(thread === undefined || thread === TRANSCRIPT_MAIN_THREAD ? {} : { thread }) });
            } catch (error) {
                throw failure(error);
            }
            if (!isOkReply(reply)) throw errorOf(reply);
        }
    };
}
