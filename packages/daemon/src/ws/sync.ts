import { pluginObject, type PluginContext, type WsOldTerminalHostsMessage, type WsRunningServicesMessage, type WsRunningStatsMessage } from '@kelpi/protocol';
import type { PluginChannel } from '../plugins/service.js';
/**
 * The state-sync half of the client socket (WP2.7).
 *
 * Per connection: `hello` → `welcome` → one `snapshot` → an ordered `delta` stream, plus
 * client→daemon commands (the control-protocol verbs), focus/visibility reports, and the
 * daemon→client notification fan-out.
 *
 * Design rules taken from PLAN.md / ARCHITECTURE.md:
 *   - **Clients are views.** They mirror `DaemonState` and apply `DomainEvent`s; no domain
 *     logic runs client-side, so the deltas are the store's own events (serialized by
 *     `./serialize.ts`, which strips the server-only fields).
 *   - **Active workspace is per client**, workspace focus is daemon-canonical: a
 *     `focus-report` moves the workspace's `focusedPaneID` (last report from any client
 *     wins) so `layout select main-*` and friends keep their CLI semantics, while each
 *     connection's own active workspace lives here and only nudges the daemon's persisted
 *     `lastActiveWorkspaceID`.
 *   - **Notifications are decided by the daemon and broadcast**; a client that has the
 *     pane focused and visible reports it, and that report suppresses delivery to that
 *     client (agent-lifecycle.md §7 + Port note 2: with nothing attached, "app active" is
 *     false, so headless operation still notifies).
 *   - **Commands** ride the same decode path as the control socket, dual-fire included, so
 *     a WS client and the `kelpi` CLI cannot drift.
 *   - **This is where authentication happens.** The `/ws` upgrade classifies a connection
 *     (authenticated / anonymous) but no longer refuses one, because a refused upgrade reaches
 *     a browser as an anonymous close 1006 that it can only retry. The handshake can instead
 *     answer `rejected` with a reason the user can act on, then close with a coded frame. An
 *     un-helloed connection is closed after `DEFAULT_HELLO_TIMEOUT_MS`, and nothing at all —
 *     JSON or binary — is accepted before `welcome`.
 */

import { randomUUID } from 'node:crypto';

import {
    CHOOSE_FOLDER_CAPABILITY,
    CLIPBOARD_FILES_TIMEOUT_MS,
    CHOOSE_FOLDER_DIALOG_ACTION,
    CHOOSE_FOLDER_TIMEOUT_MS,
    CSV_UPDATED_MESSAGE,
    DROPPED_FILES_TIMEOUT_MS,
    MAX_DROPPED_FILES,
    RESOLVE_CLIPBOARD_FILES_ACTION,
    RESOLVE_CLIPBOARD_FILES_CAPABILITY,
    RESOLVE_DROPPED_FILES_ACTION,
    RESOLVE_DROPPED_FILES_CAPABILITY,
    UPDATE_ACTION_SHELL_ACTION,
    UPDATE_SURFACE_CAPABILITY,
    WS_UPDATE_STATE_MESSAGE,
    normalizeUpdateView,
    updateSeq,
    WS_CHOOSE_FOLDER_ANSWER_MESSAGE,
    WS_CHOOSE_FOLDER_RESULT_MESSAGE,
    WS_DROPPED_FILES_ANSWER_MESSAGE,
    WS_DROPPED_FILES_RESULT_MESSAGE,
    WS_CLIENT_KINDS,
    WS_COMMAND_PROGRESS_MESSAGE,
    WS_HOTKEY_STATUS_MESSAGE,
    WS_PROTOCOL_VERSION,
    WS_SHELL_ACTIVATION_MESSAGE,
    WS_WORKSPACE_SELECTION_MESSAGE,
    WS_WINDOW_CHROME_MESSAGE,
    WS_WINDOW_TABS_MESSAGE,
    WS_SETTINGS_CHANGED_MESSAGE,
    WS_SETTINGS_COMMANDS,
    TRANSCRIPT_MAIN_THREAD,
    TRANSCRIPT_RESET_MESSAGE,
    TRANSCRIPT_WIRE_LIMITS,
    decodeTranscriptFileRequest,
    decodeTranscriptFollowRequest,
    decodeTranscriptItemRequest,
    decodeTranscriptUnfollowRequest,
    decodeTranscriptWindowRequest,
    isTranscriptCommand,
    isTranscriptThread,
    isUploadCommand,
    isViewerCommand,
    decodeViewerRequest,
    decodeCsvEditOps,
    decodeCsvFindQuery,
    decodeCsvFindStep,
    decodeCsvRowsRequest,
    decodeCsvSort,
    decodeWireObject,
    dispatchSequence,
    errorReply,
    isCsvCommand,
    isWsSettingsCommand,
    parseWorkspaceColor,
    type CsvCommand,
    type CsvPaneState,
    type TranscriptCommand,
    type UploadCommand,
    type ViewerCommand,
    type JsonObject,
    type DiffMessage,
    type OpenMessage,
    type WireDecodeSuccess,
    type WsClientInfo,
    type WsClientKind,
    type WsProfile,
    type WsRemoteDaemon,
    type WsRejectionCode,
    type WsRejectionReason,
    type WsSettingsCommand,
    type WsSettingsSnapshot,
    type WsTransportStatus
} from '@kelpi/protocol';

import { formatIconString, iconRefusal, newUUID, parseIconString } from '@kelpi/core/codec';
import { ratioAtPath } from '@kelpi/core/layout';

import type { ContentMode, ContentPaneState, ContentSubscription } from '../content/index.js';
import type { TranscriptChannel, TranscriptFollowHandle } from '../transcripts/service.js';
import type { ViewerPanes } from '../transcripts/viewers.js';
import type { UploadChannel } from './upload.js';
import { VIEWER_READ_ONLY } from '../content/viewer-source.js';
import type { CsvChannel, CsvSubscription } from '../content/csv/channel.js';
import { renderReleaseNotes } from '../content/markdown.js';
import { dualFireMessage } from '../control/server.js';
import { dispatchAgentEvent, type AgentTurns } from '../handlers/app/agent-turns.js';
import { resolveDiffTarget, resolveOpenTarget } from '../handlers/app/files.js';
import { promoteRepo } from '../git/registry.js';
import type { BroadcastOptions, ControlDispatchItem, ControlDispatcher, DomainStore, ReplyHandle } from '../seams.js';
import {
    findPaneAnywhere,
    groupByID,
    groupIDForWorkspace,
    nestingRefusal,
    parentIDForWorkspace,
    workspaceByID,
    workspaceContainingVisiblePane
} from '../store/derived.js';
import { activeTabIDOf, isPaneOnScreen } from '../store/tabs.js';
import type { DaemonState, DomainAction, DomainEvent, LabelColor, WorkspaceColor } from '../store/types.js';
import {
    isAnsweredShellAction,
    isDesktopCommand,
    MAX_SHELL_ANSWER_REQUEST_ID_LENGTH,
    type AnsweredShellAction,
    type DesktopChannel,
    type DesktopCommand
} from './desktop.js';
import {
    isPaneLifecycleCommand,
    type PaneLifecycleChannel,
    type PaneLifecycleCommand
} from './panes.js';
import { DEVICE_TOKEN_PREFIX, credentialFingerprint } from '../lifecycle/devices.js';
import { isPushCommand, type PushCommand, type PushNotice, type PushService } from '../push/service.js';
import { pushWords } from '../push/words.js';
import { isRemoteCommand, type RemoteChannel, type RemoteCommand } from './remote.js';
import { handleRepoCommand, isOwnerOnlyRepoCommand, isRepoCommand, type RepoChannel, type RepoCommand } from './repos.js';
import {
    FAVOURITE_COMMANDS,
    HISTORY_COMMANDS,
    WEB_BATCH_MESSAGE,
    WEB_FAVOURITES_MESSAGE,
    WEB_HISTORY_TYPED_MESSAGE,
    WEB_NAV_STATE_MESSAGE,
    WEB_VIEW_FOCUS_MESSAGE,
    favouritesCommand,
    historyCommand,
    webPaneGuiCommand
} from './web-ui.js';
import {
    handleGraftUiCommand,
    isGraftUiCommand,
    type GraftChannel,
    type GraftUiCommand
} from './graft.js';
import { isTerminalSearchCommand, type TerminalSearchChannel } from './search.js';
import { parseGeometryRect } from '../webpane/geometry.js';
import type { HostRegistration } from '../webpane/host.js';
import type { WebPaneService } from '../webpane/service.js';
import { HOST_TIMEOUT_POSTER_MS } from '../webpane/verbs.js';
import { serializeDomainEvents, serializeLabelPreset, serializeState } from './serialize.js';

export type KelpiDomainStore = DomainStore<DaemonState, DomainAction, DomainEvent>;

/** WS close codes for the rejection reasons (4000-4999 is the app-defined range). */
export const WS_CLOSE_CODES = {
    protocolMismatch: 4001,
    unauthorized: 4003,
    serverError: 4500
} as const;

/**
 * How long a connection may sit open without completing a handshake before the daemon closes
 * it. The upgrade no longer authenticates (`ws/http.ts` `authorizeUpgrade`), so this bounds
 * what an anonymous socket can hold: a real client sends `hello` in the same tick it opens.
 */
export const DEFAULT_HELLO_TIMEOUT_MS = 10_000;

/** The message a client sees when its hello carries no usable token. */
export const BAD_TOKEN_MESSAGE = "invalid or missing daemon token - open the client via 'kelpid url'";

/** The message an OPEN session sees when the paired device it authenticated as is revoked. */
export const REVOKED_MESSAGE =
    "this device's access was revoked - ask the daemon's owner for a new pairing ('kelpid pair')";

export interface SyncTransport {
    sendJson(message: JsonObject): void;
    close(code?: number, reason?: string): void;
}

/** What a connection's PTY streams need from the sync channel (see `./streams.ts`). */
export interface SyncPaneBridge {
    attach(paneID: string, size?: { cols: number; rows: number } | undefined): void | Promise<void>;
    detach(paneID: string): void;
    resize(paneID: string, cols: number, rows: number): void;
    /** Reconcile only this viewer after a local resize that cannot change the PTY's size. */
    requestReplay?(paneID: string): void;
    close(): void;
}

export interface SyncSession {
    readonly clientID: string;
    /** True once the handshake succeeded (snapshot sent, deltas flowing). */
    readonly ready: boolean;
    readonly client: WsClientInfo | null;
    /** This connection's active workspace (per-client, PLAN decision). */
    readonly activeWorkspaceID: string | null;
    readonly focusedPaneID: string | null;
    readonly visiblePaneIDs: ReadonlySet<string>;
    readonly documentVisible: boolean;
    /**
     * #472: the window focus the client last reported; null when its reports carry none (an
     * older client, a phone). Only `false` makes `attends` refuse.
     */
    readonly windowFocused: boolean | null;
    /** One text frame from the client. */
    handleMessage(raw: string): void;
    /** Peer went away (or we are shutting down): release everything this connection held. */
    close(): void;
}

export interface SyncHubOptions {
    readonly plugins?: PluginChannel | undefined;
    readonly store: KelpiDomainStore;
    /** Where client `command` messages go — the same dispatcher the control socket uses. */
    readonly dispatcher: ControlDispatcher;
    readonly daemon: { readonly version: string; readonly build: string; readonly pid?: number | undefined };
    /**
     * §SET-021: control-listener state for `welcome.transport`. A getter, not a value, because
     * `restart-control-server` can re-bind while clients are attached and the next handshake has
     * to report what is true THEN. Absent = nothing to say (a handler-level test).
     */
    readonly transport?: (() => WsTransportStatus) | undefined;
    /** Defaults to the protocol's compiled-in version. */
    readonly protocolVersion?: number | undefined;
    /** M5 content panes; absent = the `content-*` verbs answer "not available". */
    readonly content?: ContentChannel | undefined;
    /** #324 csv panes (`csv-*` verbs, docs/csv-pane.md); absent = they answer "not available". */
    readonly csv?: CsvChannel | undefined;
    /**
     * Phone Chat (`transcript-*` verbs, CHAT-VIEW.md §3.2, socket-handlers.md §15): an agent
     * pane's transcript as chat items. Absent = they answer "transcripts are not available".
     */
    readonly transcripts?: TranscriptChannel | undefined;
    /**
     * Phone Chat T6 (CHAT-VIEW.md C5): the viewer panes `transcript-file` opens. Each belongs to
     * the connection that opened it: only it may subscribe to it, say it is seen, or close it, and
     * they close with it. Absent = `viewer-*` answer "file viewers are not available".
     */
    readonly viewers?: Pick<ViewerPanes, 'ownerOf' | 'seen' | 'close' | 'closeOwnedBy' | 'touch'> | undefined;
    /**
     * Phone T9 (`upload-file`, socket-handlers.md §15.7a): a file the phone's composer attaches,
     * written to the temp folder. Absent = it answers "uploads are not available".
     */
    readonly uploads?: UploadChannel | undefined;
    /**
     * M6 web panes. This is where the Electron shell claims the host role and where its RPC
     * replies + console/page events arrive, so it MUST be the same service instance the
     * `web-*` command handlers got. Absent = no connection can become a host.
     */
    readonly webPanes?: WebPaneChannel | undefined;
    /** The pane header's restart button; absent = `restart-pane-agent` says "not available". */
    readonly agents?: AgentChannel | undefined;
    /** Settings ▸ Remote: pair/revoke/delete/status (`ws/remote.ts`). Absent = "not available". */
    readonly remote?: RemoteChannel | undefined;
    /**
     * Phone push (`push/service.ts`): the `push-*` verbs, and the fan-out every `notification`
     * broadcast also takes to the phones not looking at Kelpi. Absent = the verbs answer "not
     * available" and nothing is pushed.
     */
    readonly push?: Pick<PushService, 'subscribe' | 'unsubscribe' | 'deliver' | 'test'> | undefined;
    /**
     * M9 workspace inspector: the repo registry + association verbs (`ws/repos.ts`). Absent =
     * they answer "repo commands are not available", which is what a daemon booted without a
     * git service should say rather than pretending an association was written.
     */
    readonly repos?: RepoChannel | undefined;
    /**
     * The inspector's graft verbs (`ws/graft.ts`): the per-association toggle, the typed
     * `alreadyActive` rejection the swap prompt reads, and orphan recover/dismiss. Absent =
     * they answer "graft is not available", which is honest for a daemon composed without the
     * graft engine.
     */
    readonly graftUi?: GraftChannel | undefined;
    /**
     * #372: the older terminal hosts still draining (`docs/terminal-host.md` §11), replayed to
     * each client after its snapshot (an empty list included, so a client that was away while
     * the host retired drops its notice). Absent = this daemon never drains anything.
     */
    readonly oldTerminalHosts?: (() => WsOldTerminalHostsMessage) | undefined;
    /**
     * Running services (docs/running-services.md): the last scanned list, replayed after each
     * snapshot like the draining hosts, so a client that attaches between scans has one.
     * Absent = this daemon does not scan.
     */
    readonly runningServices?: (() => WsRunningServicesMessage) | undefined;
    /** Their latest numbers (`running-stats`, phase 4), replayed right after the list. */
    readonly runningStats?: (() => WsRunningStatsMessage) | undefined;
    /**
     * Terminal scrollback search (`ws/search.ts`) — the daemon side of ⌘F over a shell pane.
     * Absent = `terminal-search` answers "terminal search is not available".
     */
    readonly search?: TerminalSearchChannel | undefined;
    /**
     * Reopen-closed-pane, create-scratchpad and reveal-path (`ws/panes.ts`). Absent = those
     * three verbs answer "not available", which is what a daemon composed without a pane
     * handler context should say rather than silently dropping the gesture.
     */
    readonly panes?: PaneLifecycleChannel | undefined;
    /**
     * The desktop gestures (`ws/desktop.ts`): the ⌘O picker relay, ⌘-click path opening, the
     * external `$EDITOR` host and `restart-control-server`. Absent = those verbs answer
     * "not available".
     */
    readonly desktop?: DesktopChannel | undefined;
    /**
     * M8 settings sync. Supplies the `welcome.settings` payload and backs the three
     * `settings-*` mutation verbs; absent = `welcome` carries no settings and the verbs answer
     * "not available" (which is what a daemon booted without a settings service should say
     * rather than silently pretending the write happened).
     */
    readonly settings?: SettingsChannel | undefined;
    /**
     * The token check. The upgrade no longer refuses a bad token (it cannot say why to a
     * browser), so for an anonymous connection this IS the gate. Absent = accept whatever
     * upgraded (a tokenless / `allowAnonymous` daemon).
     */
    readonly validateToken?: ((token: string) => boolean) | undefined;
    /** Handshake deadline; defaults to `DEFAULT_HELLO_TIMEOUT_MS`. `0` disables it. */
    readonly helloTimeoutMs?: number | undefined;
    readonly now?: (() => number) | undefined;
    /**
     * The per-pane turn memory the hook handlers keep (`handlers/app/agent-turns.ts`), so
     * `set-pane-status` can disarm a resume (agent-lifecycle.md §5.11). Boot passes the same
     * instance it gives `createAppHandlers`; absent = the override clears nothing.
     */
    readonly agentTurns?: AgentTurns | undefined;
    readonly newClientID?: (() => string) | undefined;
    readonly onError?: ((error: Error, context: string) => void) | undefined;
}

export interface SyncPresence {
    readonly clients: number;
    /** Clients whose document is visible — the port's "app is active" (agent-lifecycle §7). */
    readonly visibleClients: number;
    readonly anyVisible: boolean;
}

export interface SessionOptions {
    /**
     * True when the HTTP upgrade already presented a valid token (`?token=` or a bearer
     * header). Such a connection may omit the token from its `hello` — which is what the
     * Electron shell's status and web-host sockets would do if they ever stopped sending one.
     * Default false: the hello must authenticate itself.
     */
    readonly authenticated?: boolean | undefined;
}

export interface SyncHub {
    /** Execute against the same services without registering a UI, a PTY owner or a host. */
    executeCommand(payload: JsonObject, context: PluginContext, signal: AbortSignal): Promise<JsonObject>;
    createSession(
        transport: SyncTransport,
        panes?: SyncPaneBridge | undefined,
        options?: SessionOptions | undefined
    ): SyncSession;
    /**
     * The `HandlerContext.broadcast` seam: fan a daemon event out to attached clients. A
     * `notification` also goes to the phones not looking at Kelpi, in the words `options.push`
     * gives it (`push/words.ts`) when there are any; the clients get `event` either way.
     */
    broadcast(event: Record<string, unknown>, options?: BroadcastOptions): void;
    /**
     * One message to one session, by its client id: today the `agent-launch` frame of a create
     * that session sent (`ReplyHandle.originClientID`, wire-protocol.md §6.3). False when no such
     * session is open and ready (it disconnected, never finished its hello, or the hub has
     * closed), so the caller can fall back to a broadcast.
     */
    sendToClient(clientID: string, message: JsonObject): boolean;
    /**
     * Re-check every open session's credential against the hello validator and CUT the ones
     * it no longer accepts (`kelpid devices revoke` while a session is connected — the device
     * registry watcher in `boot/compose.ts` calls this on every registry change). Returns how
     * many sessions were cut. A no-op on a daemon with no token gate.
     */
    revalidateSessions(): number;
    readonly sessions: readonly SyncSession[];
    /** Deltas emitted so far; the anchor a snapshot is taken at. */
    readonly seq: number;
    presence(): SyncPresence;
    /** True when some visible client shows that pane as its focused pane (§7 suppression). */
    isPaneAttended(workspaceID: string, paneID: string): boolean;
    close(): void;
}

function toError(value: unknown): Error {
    return value instanceof Error ? value : new Error(String(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** The non-empty strings of an array; anything else reads as absent. */
function stringList(value: unknown): readonly string[] | undefined {
    if (!Array.isArray(value)) return undefined;
    return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
}

function count(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseClientInfo(value: unknown): WsClientInfo {
    const fallback: WsClientInfo = { kind: 'browser' };
    if (!isRecord(value)) return fallback;
    const kind = value['kind'];
    const known = WS_CLIENT_KINDS.includes(kind as WsClientKind) ? (kind as WsClientKind) : 'browser';
    const name = text(value['name']);
    const version = text(value['version']);
    const rawCapabilities = value['capabilities'];
    const capabilities = Array.isArray(rawCapabilities)
        ? rawCapabilities.filter((entry): entry is string => typeof entry === 'string')
        : undefined;
    const windowID = text(value['windowID']);
    return {
        kind: known,
        ...(name !== undefined ? { name } : {}),
        ...(version !== undefined ? { version } : {}),
        ...(capabilities !== undefined ? { capabilities } : {}),
        ...(windowID !== undefined ? { windowID } : {})
    };
}

// ── WS-only commands (WP3.6) ────────────────────────────────────────────────────────

/**
 * Store mutations the GUI needs that the **control protocol has no verb for** — the CLI never
 * grew one because they are direct-manipulation gestures (a zoom button, a disclosure triangle,
 * an inline rename field).
 *
 * They are deliberately NOT added to `@kelpi/protocol`'s `WIRE_COMMANDS`: a new CLI verb is a
 * compatibility surface we would owe the Swift CLI forever, and `kelpi` has no way to send these.
 * So they are handled here, *before* `decodeWireObject` (which would reject an unknown command),
 * and each one simply dispatches the store action that already exists. Field names follow the
 * wire's snake_case convention so a client speaks one dialect for both kinds of command.
 *
 *   toggle-zoom          `pane_id`                       → focus-pane (if needed) + toggle-zoom
 *   set-split-ratio      `workspace_id`, `split_path`, `ratio`, optional `tab_id` → update-split-ratio
 *   set-group-collapsed  `group_id`, `collapsed`         → set-group-collapsed
 *   rename-workspace     `workspace_id`, `name`          → rename-workspace (the CLI's own
 *                        spelling, `workspace-rename`, came later with #266: a name-or-id
 *                        verb in `WIRE_COMMANDS`; the GUI keeps this id-addressed one)
 *   set-workspace-icon   `workspace_id`, `icon`          → set-workspace-icon (the CLI's own
 *                        spelling, `workspace-icon`, came later: a name-or-id verb in
 *                        `WIRE_COMMANDS`; the GUI keeps this id-addressed one)
 *   set-group-icon       `group_id`, `icon`              → set-group-icon
 *   set-group-color      `group_id`, `color?`            → set-group-color
 *   move-workspaces      `workspace_ids`, `group_id?`, `index?` → move-workspaces-to-group
 *   nest-workspaces      `workspace_ids`, `parent_id`, `index?` → nest-workspaces (§2.9)
 *   set-workspace-children-collapsed `workspace_id`, `collapsed` → the same action (§2.9)
 *   clear-pane-status    `pane_id`                       → pane-agent-event(clearPaneStatus)
 *   set-pane-status      `pane_id`, `status`             → pane-agent-event(setPaneStatus)
 *   set-workspace-status `workspace_id`, `status`        → set-workspace-status (agent-lifecycle §5.10)
 *   clear-workspace-status `workspace_id`                → clear-workspace-status (§5.10)
 *   add-label-preset     `name`, `color?`, `text_color?` → add-label-preset (+ text colour)
 *   update-label-preset  `id`, `name?`, `color`, `text_color?` → update-label-preset (+ text colour)
 *   remove-label-preset  `id`                            → remove-label-preset
 *   move-label-preset    `id`, `index`                   → move-label-preset
 *
 * The three label-preset verbs are Settings ▸ Labels (app-state-core.md §6.4). The CLI's
 * `workspace label` back-fill already dispatches `addLabelPreset` daemon-side, but nothing
 * could RECOLOR or delete a preset over the wire — that is a Settings-window gesture, so it
 * lands here rather than in `WIRE_COMMANDS`. `color` is the serialized `LabelColor` string the
 * DB stores: a `WorkspaceColor` raw value (`"blue"`) or a `#rrggbb` hex (§6.2's one-string
 * encoding), absent = gray. Every rule the reducer enforces (empty/duplicate name is a silent
 * no-op, a rename into another preset's name is refused, deleting never touches a workspace's
 * `labels`) is left where it is; this is pure routing.
 *
 * `icon` is the flat prefix string the DB stores (`"emoji:🔥"` / `"system:star"`), decoded by
 * `@kelpi/core/codec`'s `parseIconString`; `null` (or anything unparseable) clears the icon back
 * to the letter avatar. An SF Symbol name is therefore an OPAQUE token end to end — a legacy DB
 * value the client cannot draw still round-trips through a client that never touches it. An
 * `emoji:` payload is the one thing NOT taken on trust: it is re-validated against §WS-073's
 * heuristic here (§WS-074), so no frame can store a letter as an icon.
 */
export const WS_ONLY_COMMANDS = [
    'toggle-zoom',
    // §LAY-061: the GUI divider drag, addressed the way the LAYOUT MODEL addresses a resize —
    // by split path. `pane-resize` can only name a pane, and `enclosingSplitPath` only ever
    // resolves the split whose direct child is that pane's leaf, so a divider whose BOTH
    // children are splits (the root divider of a 2×2 `tiled` layout) had no spelling on the
    // wire at all: the grid previewed the drag and the daemon never heard about it. Swift's
    // GUI dispatches `updateSplitRatio(splitPath:ratio:)` directly, which is what this is.
    'set-split-ratio',
    'set-group-collapsed',
    'rename-workspace',
    'set-workspace-icon',
    'set-group-icon',
    // §WS-065: a group's colour is optional and only `group create --color` could ever set it,
    // so a group created any other way was stuck grey for life. The reducer action has always
    // existed; this is the verb the sidebar's "Color ▸" submenu needed.
    'set-group-color',
    'move-workspaces',
    'nest-workspaces',
    'set-workspace-children-collapsed',
    'create-group-for-workspaces',
    'set-bulk-color',
    'set-bulk-label',
    'clear-pane-status',
    'set-pane-status',
    'set-workspace-status',
    'clear-workspace-status',
    'add-label-preset',
    'update-label-preset',
    'remove-label-preset',
    'move-label-preset'
] as const;
export type WsOnlyCommand = (typeof WS_ONLY_COMMANDS)[number];

/**
 * §WS-156 / §APP-067 — the GUI's workspace delete, which may reach ZERO workspaces.
 *
 * WS-only like the list above, but it is not IN the list: `handleWsOnlyCommand` answers from the
 * store alone, and a delete has to tear down PTYs and persist. It is routed straight into the
 * app dispatcher instead (`guiDeleteWorkspace`), which is why it carries its own constant.
 */
export const GUI_DELETE_WORKSPACE_COMMAND = 'delete-workspace';

/**
 * Issue #294 (graft-git.md §8.5.2): cancel a running `workspace-create --worktree`.
 *
 * WS-only, and not in `WS_ONLY_COMMANDS` for the same reason `delete-workspace` is not: it
 * answers from the SESSION, not the store. A `workspace-create` sent over WS may carry a
 * `request_id` (the client mints it); the session remembers that id against the command's reply
 * handle until the reply goes out, and `{command:'workspace-create-cancel', request_id}` aborts
 * that handle's signal. The id is looked up in the asking session only, so one connection can
 * never cancel another's create, and an unknown or finished id is `{ok:true, cancelled:false}`
 * rather than an error (the create simply won the race). `request_id` never reaches the wire
 * decoder: it is not a control-socket field, and the CLI has no way to send it.
 */
export const WORKSPACE_CREATE_CANCEL_COMMAND = 'workspace-create-cancel';

/** A `request_id` is a client-minted UUID; anything this long is not one. */
const MAX_CREATE_REQUEST_ID_LENGTH = 128;

export function isWsOnlyCommand(command: string): command is WsOnlyCommand {
    return (WS_ONLY_COMMANDS as readonly string[]).includes(command);
}

function failure(error: string): JsonObject {
    return { ok: false, error };
}

/**
 * How long a connection may stay silent and still count as a phone LOOKING at Kelpi, for the
 * push fan-out. A visible phone repeats `push-presence` every 20 s (`client/src/phone/push-hosts.ts`;
 * the socket's own ping is skipped while the daemon keeps sending, so it cannot be the signal), so
 * a socket quiet for this long belongs to a page the OS suspended before its "hidden" report got
 * out: iOS keeps the TCP connection of a backgrounded web app open with nothing behind it.
 */
const PUSH_WATCH_SILENCE_MS = 45_000;
/**
 * A phone skipped because it counted as looking gets the push after all if none of its
 * connections has spoken this long after the notification: the page was frozen with its "hidden"
 * report unsent (lock the phone right after sending a prompt). A page that really was on screen
 * repeats its presence every 20 s, so it speaks well inside this window.
 */
const PUSH_RECHECK_MS = 30_000;

/**
 * How long the size owner must render no pane at all before size control moves on
 * (terminal-surface.md §5.1, "an owner that renders nothing lets go"). Only the LABEL waits: the
 * panes themselves go back to their other renderers' grids at once (`paneSizer`), so all this
 * delays is the `size-control` broadcast and the chip it clears.
 *
 * Why 2 s. Below the window sit the machine-speed gaps that are not "rendering nothing": a
 * workspace switch detaches the old panes and attaches the new ones in one commit, a pane can
 * attach before its first measurement lands (the client's 100 ms resize debounce plus layout),
 * and a phone remounts its terminal engine on the way back to Terminal. Inside it sits a person's
 * quick look: Terminal → Chat → Terminal is two taps on the place toggle with a glance between
 * them, under a second when it is a peek, and that must cost no broadcast either way (the owner
 * renders again before the deadline, so it never let go). Above it, the Mac's chip is gone before
 * anyone has turned from the phone to the Mac. And it bounds the churn: an owner lets go at most
 * once per window, and every claim after that is a person opening a terminal.
 */
export const SIZE_RELEASE_GRACE_MS = 2000;

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * §6.2's one-string `LabelColor` encoding: a `WorkspaceColor` raw value (`"blue"`) or a
 * `#rrggbb` hex. Absent / unrecognized → gray, which is exactly what the CLI back-fill and a
 * malformed custom hex already render as (§6.2: "never crashes").
 */
export function decodeLabelColorToken(raw: unknown): LabelColor {
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        const named = parseWorkspaceColor(trimmed);
        if (named !== undefined) return { kind: 'named', color: named };
        if (HEX_COLOR.test(trimmed)) return { kind: 'custom', hex: trimmed.toLowerCase() };
    }
    return { kind: 'named', color: 'gray' };
}

/**
 * §6.2's `textColor` slot (SET-062): the same one-string encoding as `color`, plus two meanings
 * `color` does not have.
 *
 *   absent (`undefined`)  → leave the stored text colour alone
 *   `null` / `"auto"`     → AUTO: black or white by the background's luminance
 *   a colour token        → an explicit override
 *
 * Returned as a discriminated result rather than `LabelColor | null` because "leave it alone"
 * and "set it to auto" are different instructions and both have to survive the trip.
 */
export function decodeLabelTextColorToken(
    raw: unknown
): { readonly present: false } | { readonly present: true; readonly value: LabelColor | null } {
    if (raw === undefined) return { present: false };
    if (raw === null) return { present: true, value: null };
    if (typeof raw === 'string') {
        const trimmed = raw.trim().toLowerCase();
        if (trimmed === '' || trimmed === 'auto') return { present: true, value: null };
        const named = parseWorkspaceColor(raw.trim());
        if (named !== undefined) return { present: true, value: { kind: 'named', color: named } };
        if (HEX_COLOR.test(raw.trim())) {
            return { present: true, value: { kind: 'custom', hex: raw.trim().toLowerCase() } };
        }
    }
    // Anything else is not a colour Kelpi can store; treat it as "auto" rather than refusing the
    // whole command, which is what `decodeLabelColorToken` does for the background.
    return { present: true, value: null };
}

/** The reply shape all three preset verbs share: the post-mutation list, wire-serialized. */
function presetsReply(store: KelpiDomainStore, extra: JsonObject): JsonObject {
    return {
        ok: true,
        ...extra,
        label_presets: store.getState().labelPresets.map(serializeLabelPreset)
    };
}

/**
 * Executes one WS-only command against the store and returns the reply object. Pure routing +
 * dispatch: every mutation is an existing `DomainAction`, so the delta stream, persistence and
 * the CLI's view of the world all stay identical to a GUI-driven change.
 */
export interface WsOnlyCommandOptions {
    /** Epoch-ms clock for the actions that stamp one (`clear-pane-status`). */
    readonly now?: (() => number) | undefined;
    /**
     * The daemon's per-pane turn memory (agent-lifecycle.md §5.11), shared with the hook
     * handlers, so `set-pane-status` disarms a resume a permission prompt armed. Absent = the
     * override still applies and simply has no memory to clear.
     */
    readonly agentTurns?: AgentTurns | undefined;
    /** Id source for the verbs that mint one (`create-group-for-workspaces`); tests inject. */
    readonly uuid?: (() => string) | undefined;
}

export function handleWsOnlyCommand(
    store: KelpiDomainStore,
    command: WsOnlyCommand,
    payload: Record<string, unknown>,
    options: WsOnlyCommandOptions = {}
): JsonObject {
    const state = store.getState();

    if (command === 'set-workspace-icon' || command === 'set-group-icon') {
        const workspaceScoped = command === 'set-workspace-icon';
        const id = text(payload[workspaceScoped ? 'workspace_id' : 'group_id']);
        if (id === undefined) {
            return failure(`${command} requires ${workspaceScoped ? 'workspace_id' : 'group_id'}`);
        }
        const exists = workspaceScoped ? workspaceByID(state, id) !== null : groupByID(state, id) !== null;
        if (!exists) return failure(`no ${workspaceScoped ? 'workspace' : 'group'} matches '${id}'`);
        // Anything that is not a well-formed icon string clears the icon; that is the
        // "Reset to Letter" menu item and the only way back to the avatar.
        const raw = payload['icon'];
        const icon = typeof raw === 'string' ? parseIconString(raw) : null;
        // §WS-074: an `emoji:` payload is RE-VALIDATED here against the same heuristic the
        // sheet uses (§WS-073). The client already refuses a letter, but a hand-written frame
        // would otherwise store `emoji:a` and every client would render a letter that cannot
        // be told from the avatar it replaced. A refusal leaves the icon untouched, which is
        // the reducer's "clears the prompt without changing the icon".
        const refusal = icon === null ? null : iconRefusal(icon);
        if (refusal !== null) return failure(refusal);
        store.dispatch(
            workspaceScoped
                ? { type: 'set-workspace-icon', id, icon }
                : { type: 'set-group-icon', id, icon }
        );
        return {
            ok: true,
            ...(workspaceScoped ? { workspace_id: id } : { group_id: id }),
            icon: icon === null ? null : formatIconString(icon)
        };
    }

    if (command === 'set-group-color') {
        // §WS-065. Unlike a workspace, a group's colour is OPTIONAL: the submenu leads with
        // "None", so a missing/`null`/empty `color` clears it back to the theme's divider
        // tint rather than being an error. An unrecognised name IS an error — silently
        // clearing on a typo would look like the menu had picked "None".
        const id = text(payload['group_id']);
        if (id === undefined) return failure('set-group-color requires group_id');
        if (groupByID(state, id) === null) return failure(`no group matches '${id}'`);
        const raw = payload['color'];
        let color: WorkspaceColor | null = null;
        if (typeof raw === 'string' && raw.trim() !== '') {
            const parsed = parseWorkspaceColor(raw.trim());
            if (parsed === undefined) return failure(`'${raw}' is not a known color`);
            color = parsed;
        }
        store.dispatch({ type: 'set-group-color', id, color });
        return { ok: true, group_id: id, color };
    }

    if (command === 'add-label-preset') {
        const name = typeof payload['name'] === 'string' ? payload['name'].trim() : '';
        if (name === '') return failure('add-label-preset requires name');
        // §6.4: a duplicate is a SILENT no-op in the reducer (that is what makes the CLI
        // back-fill safe), so the caller is told plainly rather than being left to diff lists.
        if (state.labelPresets.some((preset) => preset.name === name)) {
            return failure(`label preset '${name}' already exists`);
        }
        store.dispatch({ type: 'add-label-preset', name, color: decodeLabelColorToken(payload['color']) });
        // SET-059: the chosen text colour is applied only when the add ACTUALLY created a
        // preset — the duplicate case returned above, so reaching here means it did. The
        // reducer normalizes the name (trim + clamp), so the id to address is the normalized
        // one, which is the name the new preset now carries.
        const textColor = decodeLabelTextColorToken(payload['text_color']);
        if (textColor.present) {
            const created = store.getState().labelPresets.at(-1);
            if (created !== undefined) {
                store.dispatch({
                    type: 'set-label-preset-text-color',
                    id: created.name,
                    textColor: textColor.value
                });
            }
        }
        return presetsReply(store, { name });
    }

    if (command === 'update-label-preset') {
        const id = text(payload['id']);
        if (id === undefined) return failure('update-label-preset requires id');
        const preset = state.labelPresets.find((candidate) => candidate.name === id);
        if (preset === undefined) return failure(`no label preset matches '${id}'`);
        // Recolor-only is the common call: `name` absent keeps the current one.
        const name = typeof payload['name'] === 'string' ? payload['name'].trim() : preset.name;
        if (name === '') return failure('update-label-preset requires a non-empty name');
        if (name !== id && state.labelPresets.some((candidate) => candidate.name === name)) {
            return failure(`label preset '${name}' already exists`);
        }
        const color =
            payload['color'] === undefined ? preset.color : decodeLabelColorToken(payload['color']);
        store.dispatch({ type: 'update-label-preset', id, name, color });
        // AFTER the rename: a preset's identity is its name, so the text colour has to be
        // addressed by the name the preset now has, not the one it arrived with.
        const textColor = decodeLabelTextColorToken(payload['text_color']);
        if (textColor.present) {
            store.dispatch({ type: 'set-label-preset-text-color', id: name, textColor: textColor.value });
        }
        return presetsReply(store, { id, name });
    }

    if (command === 'remove-label-preset') {
        const id = text(payload['id']);
        if (id === undefined) return failure('remove-label-preset requires id');
        if (!state.labelPresets.some((preset) => preset.name === id)) {
            return failure(`no label preset matches '${id}'`);
        }
        // §6.4: removal never touches a workspace's `labels` — the string keeps existing and
        // its chip simply renders neutral. That is why no workspace is inspected here.
        store.dispatch({ type: 'remove-label-preset', id });
        return presetsReply(store, { id });
    }

    if (command === 'move-label-preset') {
        // SET-065's reorder. The wire carries the preset's NAME and a target index rather than
        // a from/to pair: the client's index can be one delta stale, the name cannot, so the
        // source position is computed here from the authoritative list.
        const id = text(payload['id']);
        if (id === undefined) return failure('move-label-preset requires id');
        const from = state.labelPresets.findIndex((preset) => preset.name === id);
        if (from < 0) return failure(`no label preset matches '${id}'`);
        const raw = payload['index'];
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
            return failure('move-label-preset requires a numeric index');
        }
        // Clamped rather than refused: "move the last one down" is a no-op, not an error, and
        // that is what an ↑/↓ button at the end of the list sends.
        const to = Math.min(state.labelPresets.length - 1, Math.max(0, Math.round(raw)));
        store.dispatch({ type: 'move-label-preset', from, to });
        return presetsReply(store, { id, index: to });
    }

    if (command === 'move-workspaces') {
        const raw = payload['workspace_ids'];
        const ids = Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : [];
        if (ids.length === 0) return failure('move-workspaces requires workspace_ids');
        const unknown = ids.find((id) => workspaceByID(state, id) === null);
        if (unknown !== undefined) return failure(`no workspace matches '${unknown}'`);
        const groupID = text(payload['group_id']) ?? null;
        if (groupID !== null && groupByID(state, groupID) === null) {
            return failure(`no group matches '${groupID}'`);
        }
        const index = count(payload['index']);
        // ONE dispatch for the whole selection: a multi-row sidebar drag must land as a single
        // atomic move, not N moves each of which the next one re-indexes (shell-ui.md §5.5).
        store.dispatch({
            type: 'move-workspaces-to-group',
            ids,
            groupID,
            ...(index === undefined ? {} : { index })
        });
        return { ok: true, workspace_ids: ids, group_id: groupID, index: index ?? null };
    }

    if (command === 'nest-workspaces') {
        // §2.9: the sidebar's drag onto a workspace row and its "Nest Under" menu. Every reason
        // the reducer would refuse is answered here with words, so the GUI can say why.
        const raw = payload['workspace_ids'];
        const ids = Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : [];
        if (ids.length === 0) return failure('nest-workspaces requires workspace_ids');
        const parentID = text(payload['parent_id']);
        if (parentID === undefined) return failure('nest-workspaces requires parent_id');
        const refusal = nestingRefusal(state, ids, parentID);
        if (refusal !== null) return failure(refusal);
        const index = count(payload['index']);
        store.dispatch({ type: 'nest-workspaces', ids, parentID, ...(index === undefined ? {} : { index }) });
        return { ok: true, workspace_ids: ids, parent_id: parentID, index: index ?? null };
    }

    if (command === 'set-workspace-children-collapsed') {
        const workspaceID = text(payload['workspace_id']);
        if (workspaceID === undefined) return failure('set-workspace-children-collapsed requires workspace_id');
        if (workspaceByID(state, workspaceID) === null) return failure(`no workspace matches '${workspaceID}'`);
        const collapsed = payload['collapsed'] === true;
        store.dispatch({ type: 'set-workspace-children-collapsed', id: workspaceID, collapsed });
        return { ok: true, workspace_id: workspaceID, collapsed };
    }

    if (command === 'create-group-for-workspaces') {
        // §5.6 bulk "Group N Workspaces…" (WS-058). The wire's `group-create` cannot carry
        // members — it is fire-and-forget and adding a field to it would be a CLI compatibility
        // surface forever — so the GUI path is this verb, which dispatches the SAME
        // `create-group` action with its `initialWorkspaceIDs` so the group and its membership
        // land in one atomic change (never create-then-move, which the sidebar would render
        // as two jumps).
        const name = typeof payload['name'] === 'string' ? payload['name'].trim() : '';
        if (name === '') return failure('create-group-for-workspaces requires a non-empty name');
        const raw = payload['workspace_ids'];
        const requested = Array.isArray(raw)
            ? raw.filter((entry): entry is string => typeof entry === 'string')
            : [];
        /*
         * §WS-123 — an EMPTY member list is legal, and it is the ⌘⇧G path.
         *
         * The chord mints a placeholder name and drops into inline rename on the new header,
         * which needs the id back; `group-create` is fire-and-forget and its ack carries
         * nothing, so ⌘⇧G created a group and then silently did neither the rename nor the
         * reveal (caught live by the `workspace-edges` audit flow, which timed out waiting for
         * a rename field that never opened). This verb already answers with `group_id`, and a
         * group created around no workspaces is the same `create-group` action with an empty
         * `initialWorkspaceIDs` — so the guard that used to reject it is gone and unknown ids
         * are still refused below.
         */
        const unknown = requested.find((id) => workspaceByID(state, id) === null);
        if (unknown !== undefined) return failure(`no workspace matches '${unknown}'`);
        const color =
            typeof payload['color'] === 'string' ? parseWorkspaceColor(payload['color'].trim()) : undefined;
        /*
         * app-state-core.md §5.5: the New Group sheet's optional repository and worktree
         * switch, carried here so the group lands with them in one change (never create, then
         * set, which the sidebar would render as a group without its repo for a frame). The
         * sheet picks from the registry, so a repo id the registry does not hold is refused
         * rather than silently dropped by the reducer.
         */
        const repoID = text(payload['repo_id']);
        const adopted = repoID === undefined ? undefined : state.repos.find((repo) => repo.id === repoID);
        if (repoID !== undefined && adopted === undefined) {
            return failure(`no repo matches '${repoID}'`);
        }
        // A group depends on its repo now, so an auto-discovered row is promoted to manual
        // (§GIT-068): §GIT-081's GC would otherwise collect it once its last auto association
        // lapsed, and the `remove-repo` cascade would clear the group's repo without a word.
        if (adopted !== undefined) promoteRepo(store, adopted);
        const createWorktree = repoID !== undefined && payload['create_worktree'] === true;
        const id = (options.uuid ?? newUUID)();
        store.dispatch({
            type: 'create-group',
            id,
            name,
            now: (options.now ?? Date.now)(),
            initialWorkspaceIDs: requested,
            // `keep_emoji`: the name as given, a leading emoji left in it (socket-handlers.md §6.8).
            ...(payload['keep_emoji'] === true ? { keepEmoji: true } : {}),
            ...(color === undefined ? {} : { color }),
            ...(repoID === undefined ? {} : { repoID, createWorktree })
        });
        const created = groupByID(store.getState(), id);
        return {
            ok: true,
            group_id: id,
            // As stored: the reducer lifts a leading emoji out of the name into the icon.
            name: created?.name ?? name,
            workspace_ids: created?.childOrder ?? requested,
            repo_id: created?.repoID ?? null,
            create_worktree: created?.createWorktree ?? false
        };
    }

    if (command === 'set-bulk-color' || command === 'set-bulk-label') {
        // The multi-select context menu (§5.6 bulk variant, WS-056/WS-057). ONE dispatch for
        // the whole selection so N rows recolour/relabel in a single delta, exactly as the
        // Swift `setBulkColor` / `setBulkLabel` reducers do.
        const raw = payload['workspace_ids'];
        const ids = Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : [];
        if (ids.length === 0) return failure(`${command} requires workspace_ids`);
        const unknown = ids.find((id) => workspaceByID(state, id) === null);
        if (unknown !== undefined) return failure(`no workspace matches '${unknown}'`);
        if (command === 'set-bulk-color') {
            const color = parseWorkspaceColor(typeof payload['color'] === 'string' ? payload['color'].trim() : '');
            if (color === undefined) return failure('set-bulk-color requires a known color');
            store.dispatch({ type: 'set-bulk-color', ids, color });
            return { ok: true, workspace_ids: ids, color };
        }
        const label = typeof payload['label'] === 'string' ? payload['label'].trim() : '';
        if (label === '') return failure('set-bulk-label requires label');
        // Tri-state menus send the state they want, never a per-row toggle: `apply` is what
        // every selected workspace ends up at.
        const apply = payload['apply'] === true;
        store.dispatch({ type: 'set-bulk-label', ids, label, apply });
        return { ok: true, workspace_ids: ids, label, apply };
    }

    if (command === 'clear-pane-status') {
        const paneID = text(payload['pane_id']);
        if (paneID === undefined) return failure('clear-pane-status requires pane_id');
        const found = findPaneAnywhere(state, paneID);
        if (found === null) return failure(`no pane matches '${paneID}'`);
        // The 600 ms focus-dwell acknowledgment (agent-lifecycle.md §5.8): the timer is a
        // client concern, the mutation is not, so the client reports and the daemon decides.
        // It leaves the turn memory alone on purpose (§5.11): clicking into the pane is how the
        // user answers a permission prompt, and the resume that prompt armed must survive it.
        store.dispatch({
            type: 'pane-agent-event',
            paneID,
            event: { type: 'clearPaneStatus' },
            now: (options.now ?? Date.now)(),
            workspaceID: found.workspaceID
        });
        const after = findPaneAnywhere(store.getState(), paneID);
        return {
            ok: true,
            pane_id: paneID,
            workspace_id: found.workspaceID,
            status: after?.pane.status ?? 'idle'
        };
    }

    if (command === 'set-pane-status') {
        const paneID = text(payload['pane_id']);
        if (paneID === undefined) return failure('set-pane-status requires pane_id');
        const status = text(payload['status']);
        if (status !== 'idle' && status !== 'running' && status !== 'waitingForInput') {
            return failure("set-pane-status requires status 'idle', 'running' or 'waitingForInput'");
        }
        const found = findPaneAnywhere(state, paneID);
        if (found === null) return failure(`no pane matches '${paneID}'`);
        // The pane header's Status submenu (agent-lifecycle.md §5.7 / TERM-107). The whole
        // rule — shell-only, the elapsed clock arms only on a FRESH transition into running,
        // and the background count is zeroed so no stale "N running" lingers — lives in
        // `core/src/agent/machine.ts`; this is pure routing, and a non-shell pane is a complete
        // no-op there rather than an error here. The machine also disarms a pending resume
        // (§5.11): a tool result landing after the user picked a status must not undo it.
        const event = { type: 'setPaneStatus', status } as const;
        const now = (options.now ?? Date.now)();
        if (options.agentTurns !== undefined) {
            dispatchAgentEvent(store, options.agentTurns, paneID, event, now, found.workspaceID);
        } else {
            store.dispatch({ type: 'pane-agent-event', paneID, event, now, workspaceID: found.workspaceID });
        }
        const after = findPaneAnywhere(store.getState(), paneID);
        return {
            ok: true,
            pane_id: paneID,
            workspace_id: found.workspaceID,
            status: after?.pane.status ?? 'idle'
        };
    }

    if (command === 'set-workspace-status' || command === 'clear-workspace-status') {
        // The sidebar row's Status submenu and its visit acknowledgment (agent-lifecycle.md
        // §5.10): the pane pair above, addressed to a workspace. The clear's only-`waitingForInput`
        // rule lives in the reducer, as the pane's lives in the state machine.
        const workspaceID = text(payload['workspace_id']);
        if (workspaceID === undefined) return failure(`${command} requires workspace_id`);
        if (workspaceByID(state, workspaceID) === null) return failure(`no workspace matches '${workspaceID}'`);
        if (command === 'set-workspace-status') {
            const status = text(payload['status']);
            if (status !== 'idle' && status !== 'running' && status !== 'waitingForInput') {
                return failure("set-workspace-status requires status 'idle', 'running' or 'waitingForInput'");
            }
            store.dispatch({ type: 'set-workspace-status', id: workspaceID, status });
        } else {
            store.dispatch({ type: 'clear-workspace-status', id: workspaceID });
        }
        return {
            ok: true,
            workspace_id: workspaceID,
            status: workspaceByID(store.getState(), workspaceID)?.status ?? 'idle'
        };
    }

    if (command === 'toggle-zoom') {
        const paneID = text(payload['pane_id']);
        if (paneID === undefined) return failure('toggle-zoom requires pane_id');
        const workspace = workspaceContainingVisiblePane(state, paneID);
        if (workspace === null) return failure(`no pane matches '${paneID}'`);
        // The reducer zooms the workspace's FOCUSED pane, so a zoom raised on another pane has
        // to move focus first — which is what clicking that pane's zoom button does anyway.
        if (workspace.zoomedPaneID === null && workspace.focusedPaneID !== paneID) {
            store.dispatch({ type: 'focus-pane', workspaceID: workspace.id, paneID });
        }
        store.dispatch({ type: 'toggle-zoom', workspaceID: workspace.id });
        const after = workspaceByID(store.getState(), workspace.id);
        return {
            ok: true,
            pane_id: paneID,
            workspace_id: workspace.id,
            zoomed_pane_id: after?.zoomedPaneID ?? null
        };
    }

    if (command === 'set-split-ratio') {
        const workspaceID = text(payload['workspace_id']);
        if (workspaceID === undefined) return failure('set-split-ratio requires workspace_id');
        const workspace = workspaceByID(state, workspaceID);
        if (workspace === null) return failure(`no workspace matches '${workspaceID}'`);
        const splitPath = text(payload['split_path']);
        if (splitPath === undefined) return failure('set-split-ratio requires split_path');
        const ratio = payload['ratio'];
        if (typeof ratio !== 'number' || !Number.isFinite(ratio)) {
            return failure('set-split-ratio requires a numeric ratio');
        }
        // workspace-feature.md §12.6: a path only means something in the tree it was read off.
        // A window names the tab it drew the divider in; if another client switched tabs before
        // the drag landed, the same path may name a split of the tab now on screen, which is not
        // the divider anybody moved. Without `tab_id` (a plugin) it is the tab on screen.
        const tabID = text(payload['tab_id']);
        if (tabID !== undefined && tabID.toUpperCase() !== activeTabIDOf(workspace).toUpperCase()) {
            return failure(`tab '${tabID}' is no longer on screen`);
        }
        // A stale path is a no-op in the model (§9.1: "never an error"), which over a wire
        // would look like a silent success. Refuse it here instead: the client has just
        // previewed a drag against a tree it can now be told it no longer shares.
        if (ratioAtPath(workspace.layout, splitPath) === null) {
            return failure(`no split at path '${splitPath}'`);
        }
        store.dispatch({ type: 'update-split-ratio', workspaceID, splitPath, ratio });
        const after = workspaceByID(store.getState(), workspaceID);
        return {
            ok: true,
            workspace_id: workspaceID,
            split_path: splitPath,
            // The STORED ratio, post-clamp — the drag can ask for 0.02 and get 0.1 back.
            ratio: after === null ? ratio : (ratioAtPath(after.layout, splitPath) ?? ratio)
        };
    }

    if (command === 'set-group-collapsed') {
        const groupID = text(payload['group_id']);
        if (groupID === undefined) return failure('set-group-collapsed requires group_id');
        if (groupByID(state, groupID) === null) return failure(`no group matches '${groupID}'`);
        const collapsed = payload['collapsed'] === true;
        store.dispatch({ type: 'set-group-collapsed', id: groupID, collapsed });
        return { ok: true, group_id: groupID, collapsed };
    }

    const workspaceID = text(payload['workspace_id']);
    if (workspaceID === undefined) return failure('rename-workspace requires workspace_id');
    const name = typeof payload['name'] === 'string' ? payload['name'].trim() : '';
    if (name.length === 0) return failure('rename-workspace requires a non-empty name');
    if (workspaceByID(state, workspaceID) === null) return failure(`no workspace matches '${workspaceID}'`);
    store.dispatch({
        type: 'rename-workspace',
        id: workspaceID,
        name,
        ...(payload['keep_emoji'] === true ? { keepEmoji: true } : {})
    });
    // The reducer lifts a leading emoji out of the name into the icon (unless `keep_emoji` said
    // not to), so the name stored can be shorter than the one sent: report that one.
    return { ok: true, workspace_id: workspaceID, name: workspaceByID(store.getState(), workspaceID)?.name ?? name };
}

// ── content-pane commands (M5) ──────────────────────────────────────────────────────

/**
 * The content-pane verbs. Same reasoning as `WS_ONLY_COMMANDS` (no CLI equivalent, so they are
 * matched before `decodeWireObject`), with one difference: they are **asynchronous** — reading a
 * file or running `git diff` cannot answer inside the message handler — so they answer through
 * `command-reply` when the promise settles rather than returning a reply object.
 *
 *   content-subscribe    `pane_id`          → `{ok, pane_id, state}` + `content-updated` events
 *   content-unsubscribe  `pane_id`          → `{ok, pane_id}` (stops this client's events)
 *   markdown-set-mode    `pane_id`, `mode`  → `{ok, pane_id, state}` ("view" | "edit")
 *   content-set-text     `pane_id`, `text`  → `{ok, pane_id, state}` (the edit buffer)
 *   diff-refresh         `pane_id`          → `{ok, pane_id, state}` (re-runs git)
 *   markdown-save        `pane_id`          → `{ok, pane_id, state}` (flush the debounce)
 *   content-set-font-size `pane_id`, `size` → `{ok, pane_id, state}` (§3.16, re-render only)
 *   content-set-wrap     `pane_id`, `wrap`  → `{ok, pane_id, state}` (a scratchpad's wrap toggle, §7)
 *
 * `content-updated` (`{type, paneID, state}`) goes ONLY to sessions subscribed to that pane.
 */
export const CONTENT_COMMANDS = [
    'content-subscribe',
    'content-unsubscribe',
    'markdown-set-mode',
    'content-set-text',
    'diff-refresh',
    'markdown-save',
    'content-set-font-size',
    'content-set-wrap'
] as const;
export type ContentCommand = (typeof CONTENT_COMMANDS)[number];

export function isContentCommand(command: string): command is ContentCommand {
    return (CONTENT_COMMANDS as readonly string[]).includes(command);
}

/** The message type carrying a content change to a subscribed client. */
export const CONTENT_UPDATED_MESSAGE = 'content-updated';

/** The slice of `ContentService` the sync hub uses (so tests can stub it). */
export interface ContentChannel {
    subscribe(
        paneID: string,
        listener: (state: ContentPaneState) => void
    ): Promise<ContentSubscription>;
    setMode(paneID: string, mode: ContentMode): Promise<ContentPaneState>;
    setText(paneID: string, text: string): Promise<ContentPaneState>;
    save(paneID: string): Promise<ContentPaneState>;
    refresh(paneID: string): Promise<ContentPaneState>;
    setFontSize(paneID: string, size: number): Promise<ContentPaneState>;
    setWrap(paneID: string, on: boolean): Promise<ContentPaneState>;
    /**
     * §AGNT-114's step 1, moved to the side that owns the buffers.
     *
     * The Swift `applicationShouldTerminate` flushed pending markdown autosaves before showing
     * the quit dialog, because quitting killed the app that held them. Here the daemon holds
     * them and outlives the shell — but the shell can still ASK, and it does, so a ⌘Q taken
     * mid-keystroke has the file on disk *before* the dialog appears rather than 500 ms later.
     * Synchronous, idempotent, and a no-op with nothing dirty. Structurally the same
     * `flushSync` the daemon's own SIGTERM path calls, so boot passes the service unchanged.
     */
    flushSync?(): void;
}

/**
 * `flush-saves-request` → `flush-saves-result`: the quit gate's pre-flight (§AGNT-114).
 *
 * Its own message pair rather than a `command` verb for the same reason `reveal-request` is: the
 * Electron main process's status socket is a near-read-only connection with no command/reply
 * plumbing, and adding some for one synchronous "write the dirty buffers" would be more
 * machinery than the thing it carries. `id` is echoed so the shell can await exactly its own
 * answer, and the shell never blocks on it for more than its own timeout — a quit that hangs on
 * a flush would be worse than a quit that loses the last 500 ms of typing.
 */
export const FLUSH_SAVES_REQUEST_MESSAGE = 'flush-saves-request';
export const FLUSH_SAVES_RESULT_MESSAGE = 'flush-saves-result';

// ── agent restart (WS-only) ─────────────────────────────────────────────────────────

/**
 * `restart-pane-agent` — the pane header's restart button.
 *
 * It is WS-only for the usual reason (a direct-manipulation gesture the CLI never grew a verb
 * for) and lives on its own channel rather than in `handleWsOnlyCommand` because, unlike every
 * other WS-only verb, it is not a store mutation: it types `claude --resume <id>` /
 * `codex resume <id>` into the pane's PTY through `TerminalInput`, with the session id passed
 * through `isSafeSessionID` first — the same allowlist the boot-time resume applies, for the
 * same reason (the id came off a local socket and is about to reach a shell).
 */
export const AGENT_COMMANDS = ['restart-pane-agent'] as const;
export type AgentCommand = (typeof AGENT_COMMANDS)[number];

export function isAgentCommand(command: string): command is AgentCommand {
    return (AGENT_COMMANDS as readonly string[]).includes(command);
}

export interface AgentRestartResult {
    readonly ok: boolean;
    readonly error?: string | undefined;
    readonly paneID?: string | undefined;
    readonly workspaceID?: string | undefined;
    readonly agent?: string | undefined;
    readonly command?: string | undefined;
}

export interface AgentChannel {
    restart(paneID: string): AgentRestartResult;
}

// ── web panes (M6) ──────────────────────────────────────────────────────────────────

/**
 * The web-pane host channel and the client-side console subscription.
 *
 * Two different roles share this socket type:
 *   - a **host** (the Electron shell) sends `host-register`, then answers `host-rpc` with
 *     `host-rpc-reply` and pushes `host-event`s (console lines, URL/title changes, picked
 *     elements). Exactly one host is active; a second registration takes over and the previous
 *     host is told with `host-revoked`. Dropping the connection releases the slot.
 *   - any **client** (the web UI) can subscribe to a pane's console with
 *     `web-console-subscribe` and receive `web-console-line` messages — the WS twin of the
 *     control socket's `kelpi web console --follow`, reading the same daemon ring buffer.
 *
 * Contract for the host side: `daemon/src/webpane/HOST_PROTOCOL.md`.
 */
export type WebPaneChannel = Pick<
    WebPaneService,
    | 'registerHost'
    | 'settleHostReply'
    | 'handleHostEvent'
    | 'subscribeConsole'
    | 'console'
    | 'notifyGeometry'
    | 'call'
    // The GUI-only halves (§10 find, §4.2 zoom, §12 batch pickup, §14 favourites): no CLI verb
    // exists for any of them, so the client drives them straight over this channel.
    | 'runFind'
    | 'retargetFind'
    | 'find'
    | 'batch'
    // Batch hide disarms the picker in daemon state as well as on the page (§12.1, issue #50).
    | 'inspect'
    | 'armBatch'
    | 'publishBatch'
    | 'focusBatchItem'
    | 'sendBatch'
    | 'cancelBatch'
    | 'favourites'
    // #375: the URL bar's prefill set and suggestions. GUI-only like favourites, and refused to
    // plugins: nothing an agent can reach may read the user's browsing.
    | 'history'
>;

/** #375: a plugin's command, with the marks only the user's own gestures may carry removed. */
function withoutUserMarks(payload: Record<string, unknown>): Record<string, unknown> {
    const { gesture: _gesture, typed: _typed, ...rest } = payload;
    return rest;
}

/**
 * `web-devtools` joins the console pair for the same reason they are here: it is a GUI gesture
 * (the chrome's `</>` button, web-pane.md §16.5) with no CLI equivalent, so giving it a wire
 * verb would mean owing the Swift CLI a command it will never send. It forwards straight to the
 * host — the only process with a `webContents` to open dev tools on.
 */
export const WEB_COMMANDS = [
    'web-console-subscribe',
    'web-console-unsubscribe',
    'web-devtools',
    // §10 find-in-page and §4.2 page zoom. The host has always answered `find` and `zoom` as
    // RPCs; these are the verbs that finally reach them, and both are GUI-only in the Swift app
    // too (⌘F and the ⌘= / ⌘- / ⌘0 layer — there is no `kelpi web find`).
    'web-find',
    'web-zoom',
    // WEB-016's tab drag-reorder, WEB-032's stop glyph and WEB-043's focus handoff: three more
    // GUI gestures with no CLI verb (in the Swift app they were a SwiftUI drag, an NSButton
    // that called `stopLoading()`, and `makeFirstResponder`).
    'web-tab-reorder',
    'web-stop',
    'web-focus-view',
    // …and its inverse (issue #33): the client's ring left every web pane, so the window's
    // keyboard has to come back out of the page. GUI-only for the same reason `web-focus-view`
    // is - it is a statement about where the user is looking, which no CLI can make.
    'web-blur-view',
    // Issue #12's still frame. GUI-only for the plainest of reasons: it exists to paint a hole
    // in a window, and a CLI has no hole (`kelpi web capture` is the automation read).
    'web-poster',
    // §12 batch "element pickup". All pane-scoped, all direct manipulation.
    'web-batch-state',
    'web-batch-toggle',
    'web-batch-cancel',
    'web-batch-send',
    'web-batch-remove',
    'web-batch-comment',
    'web-batch-focus',
    // §13.2's write half — the storage panel's add/edit form.
    'web-cookie-set',
    // §14 favourites. The only web verbs with NO pane: they are a global list, so they are
    // matched before the `pane_id` guard.
    'web-favourites-list',
    'web-favourite-toggle',
    'web-favourite-remove',
    'web-favourite-rename',
    'web-favourite-move',
    // #375 browsing history. Pane-less like favourites.
    'web-history-query',
    'web-history-remove',
    'web-history-clear',
    'web-history-typed-list'
] as const;
export type WebCommand = (typeof WEB_COMMANDS)[number];

export function isWebCommand(command: string): command is WebCommand {
    return (WEB_COMMANDS as readonly string[]).includes(command);
}

/**
 * The GUI-only web verbs' bodies live in `./web-ui.ts` — find, zoom, batch pickup, favourites
 * and the cookie write are a feature's vocabulary rather than the hub's, and keeping them out of
 * here is what stops this file growing a second time the size of the protocol it serves.
 */
export {
    FAVOURITE_COMMANDS,
    HISTORY_COMMANDS,
    WEB_BATCH_MESSAGE,
    WEB_FAVOURITES_MESSAGE,
    WEB_HISTORY_TYPED_MESSAGE,
    WEB_NAV_STATE_MESSAGE,
    WEB_VIEW_FOCUS_MESSAGE,
    favouritesCommand,
    historyCommand,
    webPaneGuiCommand
};

/** The client → daemon report that carries an embedded web pane's page-area rect. */
export const WEB_GEOMETRY_REPORT_MESSAGE = 'web-geometry-report';

/**
 * Daemon → client: "say where your web panes are again" (issue #34).
 *
 * Sent when a web-pane host registers. The daemon keeps no geometry - that is the property
 * `webpane/HOST_PROTOCOL.md` §3.5 protects - so a fresh host has no placements and there is
 * nothing here to hand it. Only the clients know where the holes are, and a client cannot see
 * a host come or go, so it has to be asked. Without this, every report made while the host
 * slot was empty was simply dropped (`webpane/service.ts` `notifyGeometry`) and the pages
 * stayed in the holder for ever: an empty hole with the pane's chrome still drawn round it.
 *
 * `windowID` carries the host's own window when it declared one, and the scoping is the
 * CLIENT's check for the same reason `reveal-pane`'s is - it is the party that knows which
 * window it renders into.
 */
export const WEB_GEOMETRY_RESYNC_MESSAGE = 'web-geometry-resync';

/**
 * Host → daemon: "broadcast the message above, now" (issue #75).
 *
 * The daemon sends `web-geometry-resync` by itself on host registration, because that is the
 * moment only IT can see. This is the other moment, and only the host can see it: the shell
 * parked a view for a reason no client ever heard about (its window had no metrics for an
 * instant, or was hidden and came back) and is holding a placement it cannot honour from its own
 * books. Nothing about geometry is stored here either way - the daemon still only knows when to
 * ask, and this is a second party allowed to say when.
 *
 * Accepted only from the connection that currently HOLDS the host role. An ordinary client
 * asking would be a client making every other client re-send, which is a fan-out any attached
 * browser could trigger.
 */
export const WEB_GEOMETRY_RESYNC_REQUEST_MESSAGE = 'web-geometry-resync-request';

/** Client → daemon "take the user to this pane", and the daemon's fan-out of it. */
export const REVEAL_REQUEST_MESSAGE = 'reveal-request';
export const REVEAL_PANE_MESSAGE = 'reveal-pane';

/**
 * Shell → daemon → client: a native menu item whose behaviour the CLIENT owns (⌘O's picker
 * entry point, "Kelpi Help"). The mirror image of `reveal-request`, for the same reason — the
 * Electron shell has no preload, so the daemon is the only channel between the main process and
 * the page (`ws/desktop.ts` documents both directions).
 */
export const MENU_REQUEST_MESSAGE = 'menu-request';
export const MENU_COMMAND_MESSAGE = 'menu-command';

/**
 * #283 / #288: how many answered shell requests (folder panels, dropped-file lookups) may be
 * outstanding at once, across every client. A person has one panel up at a time per window, and a
 * drop is answered in milliseconds; this only bounds a client that asks and never waits.
 */
export const MAX_PENDING_SHELL_ANSWERS = 32;

/** #288: the longest dropped path relayed (macOS `PATH_MAX` is 1024; this is generous). */
const MAX_DROPPED_PATH_LENGTH = 4096;
/** #288: a shell's error reason is a sentence for a toast, not a log dump. */
const MAX_DROPPED_ERROR_LENGTH = 300;

/** The `hello` capability a shell must declare to answer each action. */
const SHELL_ANSWER_CAPABILITY: Readonly<Record<AnsweredShellAction, string>> = {
    [CHOOSE_FOLDER_DIALOG_ACTION]: CHOOSE_FOLDER_CAPABILITY,
    [RESOLVE_DROPPED_FILES_ACTION]: RESOLVE_DROPPED_FILES_CAPABILITY,
    [RESOLVE_CLIPBOARD_FILES_ACTION]: RESOLVE_CLIPBOARD_FILES_CAPABILITY
};

/**
 * How long each action may stay pending: minutes for a person at a panel, seconds for a drop, and
 * a few seconds for a pasteboard read (#382), whose late answer would type into whatever came next.
 */
const SHELL_ANSWER_TIMEOUT_MS: Readonly<Record<AnsweredShellAction, number>> = {
    [CHOOSE_FOLDER_DIALOG_ACTION]: CHOOSE_FOLDER_TIMEOUT_MS,
    [RESOLVE_DROPPED_FILES_ACTION]: DROPPED_FILES_TIMEOUT_MS,
    [RESOLVE_CLIPBOARD_FILES_ACTION]: CLIPBOARD_FILES_TIMEOUT_MS
};

/** The actions a `dropped-files-answer` answers: a drop's paths, and (#382) the pasteboard's. */
const FILE_ANSWER_ACTIONS: readonly AnsweredShellAction[] = [RESOLVE_DROPPED_FILES_ACTION, RESOLVE_CLIPBOARD_FILES_ACTION];

/** Why a request was refused because no shell able to answer it is attached for the window. */
const NO_ANSWERING_SHELL: Readonly<Record<AnsweredShellAction, string>> = {
    [CHOOSE_FOLDER_DIALOG_ACTION]: 'that can show a folder panel',
    [RESOLVE_DROPPED_FILES_ACTION]: "that can read a dropped file's path",
    [RESOLVE_CLIPBOARD_FILES_ACTION]: "that can read a copied file's path"
};

/** A shell's answer, decoded; which one it is follows from the pending request's action. */
type ShellAnswer =
    | { readonly kind: typeof CHOOSE_FOLDER_DIALOG_ACTION; readonly path: string | null }
    | {
          readonly kind: typeof RESOLVE_DROPPED_FILES_ACTION | typeof RESOLVE_CLIPBOARD_FILES_ACTION;
          readonly paths: readonly string[];
          readonly unresolved: number;
          readonly error?: string | undefined;
      };

/** The message type carrying one streamed console line to a subscribed client. */
export const WEB_CONSOLE_LINE_MESSAGE = 'web-console-line';

/** Capability token a `hello` can carry to claim the host role without a second message. */
export const WEB_HOST_CAPABILITY = 'web-pane-host';

// ── settings (M8) ───────────────────────────────────────────────────────────────────

/**
 * The settings verbs. Same reasoning as `WS_ONLY_COMMANDS` (direct-manipulation gestures the
 * CLI has no vocabulary for, matched before `decodeWireObject`), with one rule of their own:
 * **they write through the config file**. Nothing is kept in memory here — the service applies
 * a `@kelpi/core/config` writer to the file's current contents, re-reads it, and the reply
 * carries the re-read snapshot. That is why a hand-edit and a UI edit cannot disagree.
 *
 *   set-keybinding       `action`, `trigger` (config string, or null to unbind the action)
 *   reset-keybindings    `action` (or null / absent for the whole map)
 *   set-general-setting  `key`, `value`
 *
 * Every reply is `{ok:true, settings}` so a client can apply the result without waiting for
 * the `settings-changed` broadcast that follows.
 */
export { WS_SETTINGS_COMMANDS, isWsSettingsCommand, type WsSettingsCommand };

/** The message type carrying a settings change to every attached client. */
export { WS_SETTINGS_CHANGED_MESSAGE, type WsSettingsSnapshot };

/** The slice of `SettingsService` the sync hub uses (so tests can stub it). */
export interface SettingsChannel {
    readonly snapshot: WsSettingsSnapshot;
    setKeybinding(action: string, trigger: string | null): WsSettingsSnapshot;
    resetKeybindings(action: string | null): WsSettingsSnapshot;
    setGeneralSetting(key: string, value: string): WsSettingsSnapshot;
    setProfiles(profiles: readonly WsProfile[]): WsSettingsSnapshot;
    /** The GHOSTTY file's writer (`WS_WRITABLE_GHOSTTY_KEYS`); `null` removes the key. */
    setGhosttySetting(key: string, value: string | null): WsSettingsSnapshot;
    /** §1.7's registry, full-replacement like `setProfiles`. */
    setRemoteDaemons(daemons: readonly WsRemoteDaemon[]): WsSettingsSnapshot;
}

/**
 * `set-remote-daemons`'s payload → the writer's input, with `decodeProfilesPayload`'s rule:
 * a half-understood payload is rejected, never coerced — the write replaces the registry.
 */
export function decodeRemoteDaemonsPayload(raw: unknown): readonly WsRemoteDaemon[] | null {
    if (!Array.isArray(raw)) return null;
    const daemons: WsRemoteDaemon[] = [];
    for (const entry of raw) {
        if (!isRecord(entry)) return null;
        const name = entry['name'];
        const url = entry['url'];
        if (typeof name !== 'string' || typeof url !== 'string') return null;
        const trusted = entry['trustedForNavigation'];
        if (trusted !== undefined && typeof trusted !== 'boolean') return null;
        daemons.push({ name, url, ...(trusted === true ? { trustedForNavigation: true } : {}) });
    }
    return daemons;
}

/**
 * `set-profiles`'s payload → the writer's input. Anything that is not a `{name, env}` object of
 * strings is REJECTED rather than coerced: the write replaces the file's whole profile section,
 * so a half-understood payload would silently delete a user's definitions.
 */
export function decodeProfilesPayload(raw: unknown): readonly WsProfile[] | null {
    if (!Array.isArray(raw)) return null;
    const profiles: WsProfile[] = [];
    for (const entry of raw) {
        if (!isRecord(entry)) return null;
        const name = entry['name'];
        if (typeof name !== 'string') return null;
        const rawEnv = entry['env'];
        const env: Record<string, string> = {};
        if (rawEnv !== undefined && rawEnv !== null) {
            if (!isRecord(rawEnv)) return null;
            for (const [key, value] of Object.entries(rawEnv)) {
                if (typeof value !== 'string') return null;
                env[key] = value;
            }
        }
        profiles.push({ name, env });
    }
    return profiles;
}

/**
 * Executes one settings verb and returns the reply object. Errors from the service (unknown
 * action, unparseable trigger, unwritable key, a failed write) become `{ok:false,error}` with
 * the service's own wording — these are user-fixable mistakes, not daemon faults.
 */
export function handleSettingsCommand(
    settings: SettingsChannel,
    command: WsSettingsCommand,
    payload: Record<string, unknown>
): JsonObject {
    const optionalText = (value: unknown): string | null =>
        typeof value === 'string' && value.length > 0 ? value : null;

    try {
        if (command === 'set-keybinding') {
            const action = text(payload['action']);
            if (action === undefined) return failure('set-keybinding requires action');
            const next = settings.setKeybinding(action, optionalText(payload['trigger']));
            return { ok: true, settings: next as unknown as JsonObject };
        }
        if (command === 'reset-keybindings') {
            const next = settings.resetKeybindings(optionalText(payload['action']));
            return { ok: true, settings: next as unknown as JsonObject };
        }
        if (command === 'set-profiles') {
            const profiles = decodeProfilesPayload(payload['profiles']);
            if (profiles === null) return failure('set-profiles requires profiles: [{name, env}]');
            return { ok: true, settings: settings.setProfiles(profiles) as unknown as JsonObject };
        }
        if (command === 'set-remote-daemons') {
            const daemons = decodeRemoteDaemonsPayload(payload['daemons']);
            if (daemons === null) return failure('set-remote-daemons requires daemons: [{name, url}]');
            return { ok: true, settings: settings.setRemoteDaemons(daemons) as unknown as JsonObject };
        }
        if (command === 'set-ghostty-setting') {
            const ghosttyKey = text(payload['key']);
            if (ghosttyKey === undefined) return failure('set-ghostty-setting requires key');
            // `null` is MEANINGFUL here (remove the key), so it is not folded into the
            // "requires value" guard the way it is for `set-general-setting`; only an absent
            // field or a non-scalar is an error.
            const rawValue = payload['value'];
            if (rawValue === undefined) return failure('set-ghostty-setting requires value');
            const ghosttyValue =
                rawValue === null
                    ? null
                    : typeof rawValue === 'string'
                      ? rawValue
                      : typeof rawValue === 'number' || typeof rawValue === 'boolean'
                        ? String(rawValue)
                        : undefined;
            if (ghosttyValue === undefined) return failure('set-ghostty-setting requires value');
            return {
                ok: true,
                settings: settings.setGhosttySetting(ghosttyKey, ghosttyValue) as unknown as JsonObject
            };
        }
        const key = text(payload['key']);
        if (key === undefined) return failure('set-general-setting requires key');
        const raw = payload['value'];
        const value =
            typeof raw === 'string'
                ? raw
                : typeof raw === 'number' || typeof raw === 'boolean'
                  ? String(raw)
                  : undefined;
        if (value === undefined) return failure('set-general-setting requires value');
        return { ok: true, settings: settings.setGeneralSetting(key, value) as unknown as JsonObject };
    } catch (error) {
        return failure(toError(error).message);
    }
}

/** A `ReplyHandle` whose lines ride the WS channel as `command-reply` messages. */
class WsReplyHandle implements ReplyHandle {
    private sends = 0;
    private dead = false;
    private callbacks: (() => void)[] = [];
    /** #294: `workspace-create-cancel` aborts this; the handler reads it as `reply.signal`. */
    private readonly cancel = new AbortController();
    private cancellable = true;

    /**
     * @param originClientID the session that should hear what becomes of this request after
     *   its reply (`ReplyHandle.originClientID`): the requesting session's id, or for a plugin
     *   view's request (an internal session) the id of the window session hosting that view.
     */
    constructor(
        private readonly transport: SyncTransport,
        private readonly id: string,
        private readonly release: (handle: WsReplyHandle) => void,
        readonly originClientID: string
    ) {}

    send(payload: Record<string, unknown>): void {
        if (this.dead) return;
        this.sends += 1;
        this.transport.sendJson({
            type: 'command-reply',
            id: this.id,
            reply: payload as JsonObject
        });
    }

    /**
     * #294: an interim `command-progress` frame for THIS command id, on this connection only.
     * The client routes it to the pending command's `onProgress`; a client that predates it
     * ignores an unknown frame type. Nothing is sent once the reply has gone out.
     */
    progress(payload: Record<string, unknown>): void {
        if (this.dead) return;
        this.transport.sendJson({
            type: WS_COMMAND_PROGRESS_MESSAGE,
            id: this.id,
            progress: payload as JsonObject
        });
    }

    get signal(): AbortSignal {
        return this.cancel.signal;
    }

    /** #294: the handler found no way to cancel this request (a plugin git provider). */
    uncancellable(): void {
        this.cancellable = false;
    }

    /**
     * True when this call aborted a live request; false when it had already answered, or cannot
     * be cancelled at all.
     */
    abort(): boolean {
        if (this.dead || !this.cancellable || this.cancel.signal.aborted) return false;
        this.cancel.abort();
        return true;
    }

    close(): void {
        if (this.dead) return;
        // A handler that answers nothing would hang the client's RPC; the control socket can
        // afford silence (EOF ends the read) but a multiplexed socket cannot.
        if (this.sends === 0) this.send({ ...errorReply('daemon produced no reply') });
        this.finish();
    }

    get closed(): boolean {
        return this.dead;
    }

    onDisconnect(callback: () => void): void {
        if (this.dead) {
            callback();
            return;
        }
        this.callbacks.push(callback);
    }

    /** Peer vanished: fire the disconnect callbacks without writing anything. */
    peerGone(): void {
        this.finish();
    }

    private finish(): void {
        if (this.dead) return;
        this.dead = true;
        const pending = this.callbacks;
        this.callbacks = [];
        for (const callback of pending) callback();
        this.release(this);
    }
}

export function createSyncHub(options: SyncHubOptions): SyncHub {
    const { store, dispatcher } = options;
    const protocolVersion = options.protocolVersion ?? WS_PROTOCOL_VERSION;
    const helloTimeoutMs = options.helloTimeoutMs ?? DEFAULT_HELLO_TIMEOUT_MS;
    const now = options.now ?? (() => Date.now());
    const newClientID = options.newClientID ?? (() => randomUUID());
    const sessions = new Set<SessionImpl>();
    let seq = 0;
    let closed = false;
    /** Pending `PUSH_RECHECK_MS` looks at phones a push skipped. */
    const pushRechecks = new Set<ReturnType<typeof setTimeout>>();
    /** The latest notification per dedupe tag, by sequence: a late push never follows a newer one for its pane. */
    const latestPushNotice = new Map<string, number>();
    let pushNoticeSeq = 0;
    /**
     * Size control (terminal-surface.md §5.1): PTY geometry follows exactly ONE client — two
     * attached UIs with different windows must not fight over cols/rows. Ownership is claimed
     * by a connection's FIRST `attach-pane` (so a newly opened UI sizes the panes, the
     * behaviour users already know), taken explicitly with `take-size-control`, and handed to
     * the most recent remaining UI when the owner disconnects. Non-owner geometry reports are
     * CACHED, never applied — a takeover applies the taker's cache in one step.
     *
     * The owner sizes the panes it RENDERS (has a cached geometry for). A pane the owner does not
     * render follows the most recent other ready client that does (`paneSizer`), so a pane is
     * never held at the grid of a window that is not showing it. Phone Chat (C6) is the case that
     * made this a rule: a phone that took the pane for Terminal and went back to Chat detaches it,
     * and the pane goes back to the Mac's grid at once instead of keeping the phone's.
     *
     * An owner that renders NO pane lets go (`reviewSizeOwner`): after `SIZE_RELEASE_GRACE_MS` of
     * rendering nothing, ownership passes to the most recent other ready client that renders any
     * pane (null when none does), and the released client's next attach claims again as a first
     * one does. So a phone back in Chat stops showing the Mac a "Take size control" chip.
     */
    let sizeOwnerID: string | null = null;
    const broadcastSizeControl = (): void => {
        for (const session of sessions) {
            if (session.ready) session.send({ type: 'size-control', ownerClientID: sizeOwnerID });
        }
    };
    /** The session whose geometry a pane follows: the owner while it renders the pane, else the most recent other ready session that does. */
    const paneSizer = (paneID: string): SessionImpl | null => {
        let latest: SessionImpl | null = null;
        for (const session of sessions) {
            if (!session.ready || !session.rendersPane(paneID)) continue;
            if (session.clientID === sizeOwnerID) return session;
            latest = session;
        }
        return latest;
    };
    /** Every pane some ready session renders, with the session it follows. */
    const paneSizers = (): Map<string, SessionImpl> => {
        const sizers = new Map<string, SessionImpl>();
        for (const session of sessions) {
            if (!session.ready) continue;
            for (const paneID of session.renderedPanes()) {
                if (sizers.has(paneID)) continue;
                const sizer = paneSizer(paneID);
                if (sizer !== null) sizers.set(paneID, sizer);
            }
        }
        return sizers;
    };
    /**
     * Run a change to who owns sizing or who renders what, then put every pane whose sizer
     * changed at its new sizer's cached geometry. `applied` names a session the change already
     * applied in full (a takeover's `applyCachedSizes`, an attach that carries its own size).
     */
    const handOffSizes = (change: () => SessionImpl | null | void): void => {
        const before = paneSizers();
        applyChangedSizers(before, change() ?? null);
    };
    const applyChangedSizers = (before: ReadonlyMap<string, SessionImpl>, applied: SessionImpl | null): void => {
        for (const [paneID, sizer] of paneSizers()) {
            if (sizer === before.get(paneID) || sizer === applied) continue;
            sizer.applyCachedSize(paneID);
        }
    };
    /**
     * The pending release of an owner that renders nothing: whose, and its deadline. At most one,
     * because there is one owner.
     */
    let sizeRelease: { readonly ownerID: string; readonly timer: ReturnType<typeof setTimeout> } | null = null;
    const cancelSizeRelease = (): void => {
        if (sizeRelease === null) return;
        clearTimeout(sizeRelease.timer);
        sizeRelease = null;
    };
    const sizeOwnerSession = (): SessionImpl | null => {
        if (sizeOwnerID === null) return null;
        for (const session of sessions) {
            if (session.clientID === sizeOwnerID) return session;
        }
        return null;
    };
    /**
     * Arm or disarm the owner's release, after anything that changes who owns sizing or what the
     * owner renders (an attach, a detach, a geometry report, a take, a departure). The release is
     * a debounce on the owner's "renders nothing" state: it starts when the owner STOPS rendering
     * (a later detach or geometry-less attach does not push it back), and any rendered pane, or
     * ownership moving any other way, cancels it. That is the no-flapping rule: a phone that goes
     * Terminal → Chat → Terminal inside `SIZE_RELEASE_GRACE_MS` never lets go, so nothing is
     * broadcast; only one that stays away for the whole window hands the chip back.
     */
    const reviewSizeOwner = (): void => {
        const owner = closed ? null : sizeOwnerSession();
        if (owner === null || owner.rendersAnyPane()) {
            cancelSizeRelease();
            return;
        }
        if (sizeRelease?.ownerID === owner.clientID) return;
        cancelSizeRelease();
        const timer = setTimeout(() => {
            sizeRelease = null;
            releaseSizeControl(owner);
        }, SIZE_RELEASE_GRACE_MS);
        // Never hold the daemon's event loop open for a label.
        timer.unref?.();
        sizeRelease = { ownerID: owner.clientID, timer };
    };
    /**
     * The owner rendered nothing for the whole grace: size control returns to the most recent
     * other ready client that renders any pane, the same "most recent renderer" `paneSizer` already
     * gave every pane, so no PTY changes size here (the hand-off below finds nothing to apply).
     * With no such client the owner is null: no chip anywhere, and the next claim takes it. The
     * released client's next attach claims again, by the first-attach rule.
     */
    const releaseSizeControl = (owner: SessionImpl): void => {
        // Every change cancels the timer, so this is the deadline re-asking, not a second rule.
        if (closed || sizeOwnerID !== owner.clientID || owner.rendersAnyPane()) return;
        handOffSizes(() => {
            let successor: SessionImpl | null = null;
            for (const session of sessions) {
                if (session !== owner && session.ready && session.rendersAnyPane()) successor = session;
            }
            sizeOwnerID = successor === null ? null : successor.clientID;
            owner.rearmSizeClaim();
            broadcastSizeControl();
        });
    };
    /**
     * Issue #34: ask every client to re-state its web-pane placements, because the host that
     * held them is new and holds nothing. Unfiltered, like `revealPane` - the window check
     * belongs to the client, and a client with nothing placed answers with nothing.
     */
    const broadcastGeometryResync = (windowID: string | null): void => {
        if (closed) return;
        for (const session of sessions) {
            if (!session.ready) continue;
            session.send({
                type: WEB_GEOMETRY_RESYNC_MESSAGE,
                ...(windowID === null ? {} : { windowID })
            });
        }
    };
    /**
     * Is some OTHER live client still drawing a hole for this pane in the same shell window?
     *
     * Asked by `releaseGeometry` before it parks a view on a departing connection's behalf.
     * The window matters: two UIs in DIFFERENT windows can both claim the same pane, but only
     * the one matching the host's own window actually places anything (§3.5's `ownWindow`), so
     * a claim from elsewhere is no reason to leave a view on screen.
     *
     * The case this exists for is a client that reconnected: `resync()` closes and redials at
     * once, so the new session's first reports can in principle reach the daemon before the
     * old socket's close does - and the old session's release would then park exactly what the
     * new one had just placed, which is the dead state of issue #34 by another route.
     */
    const panePlacedElsewhere = (paneID: string, windowID: string | null, except: SessionImpl): boolean => {
        for (const session of sessions) {
            if (session === except || !session.ready) continue;
            if (session.hasPlaced(paneID, windowID)) return true;
        }
        return false;
    };
    /**
     * §SET-200/§SET-201: the last `hotkey-status` the shell reported, replayed to every client
     * that attaches afterwards. Null until a shell has registered anything — a browser-only
     * daemon has no registrar, so there is nothing to say and Settings shows no warning.
     */
    let lastHotkeyStatus: JsonObject | null = null;
    /**
     * #283 / #288: every answered shell action a client has asked for and not yet heard back
     * about, by the `request_id` it minted: a folder panel (`choose-folder-dialog`) or the paths
     * of a drop (`resolve-dropped-files`). The one relay here that is NOT a fan-out: the answer is
     * a path on this machine, meaningful only to the surface that asked, so it goes to the session
     * that sent the request and nobody else (`ws/desktop.ts` has the whole loop).
     *
     * `windowID` is the window the request named, and only that window's shell, declaring the
     * action's capability, may answer it (`isAnsweringShellFor`). The `shell-action` broadcast
     * carries the id and the window to every attached session, so matching the ids proves nothing
     * about who is answering; the hello the answering connection authenticated with does.
     *
     * Every entry ends in a result for its asker unless the asker itself is gone: the shell's
     * answer; an empty one when that window's shell disconnects, when the cap evicts the entry, or
     * once it is older than its action's timeout (swept whenever the map is touched). So a lost
     * answer costs the page a "no", never a gesture that silently does nothing.
     */
    const pendingShellAnswers = new Map<
        string,
        { session: SessionImpl; windowID: string; action: AnsweredShellAction; at: number }
    >();

    /**
     * Tell the asker its request is over, and forget it. `answer` null is the empty answer (no
     * folder chosen, no paths found), with `reason` saying why when the daemon is the one giving
     * it; a folder result has no field for a reason, because a cancel needs no explanation.
     */
    const settleShellAnswer = (requestID: string, answer: ShellAnswer | null, reason?: string): void => {
        const entry = pendingShellAnswers.get(requestID);
        if (entry === undefined) return;
        pendingShellAnswers.delete(requestID);
        if (closed || !entry.session.ready) return;
        if (entry.action === CHOOSE_FOLDER_DIALOG_ACTION) {
            const path = answer?.kind === CHOOSE_FOLDER_DIALOG_ACTION ? answer.path : null;
            entry.session.send({ type: WS_CHOOSE_FOLDER_RESULT_MESSAGE, requestID, path, windowID: entry.windowID });
            return;
        }
        const dropped = answer !== null && answer.kind !== CHOOSE_FOLDER_DIALOG_ACTION ? answer : null;
        const error = dropped?.error ?? (dropped === null ? reason : undefined);
        entry.session.send({
            type: WS_DROPPED_FILES_RESULT_MESSAGE,
            requestID,
            paths: dropped?.paths ?? [],
            unresolved: dropped?.unresolved ?? 0,
            ...(error === undefined ? {} : { error }),
            windowID: entry.windowID
        });
    };

    const sweepShellAnswers = (): void => {
        const at = now();
        for (const [requestID, entry] of [...pendingShellAnswers]) {
            if (entry.at <= at - SHELL_ANSWER_TIMEOUT_MS[entry.action]) {
                settleShellAnswer(requestID, null, 'the desktop window did not answer in time');
            }
        }
        // Oldest first (a Map iterates in insertion order), so the cap drops the stalest ask,
        // and says so to whoever made it.
        while (pendingShellAnswers.size > MAX_PENDING_SHELL_ANSWERS) {
            const oldest = pendingShellAnswers.keys().next().value;
            if (oldest === undefined) break;
            settleShellAnswer(oldest, null, 'too many desktop requests were waiting');
        }
    };

    /**
     * Is `session` the shell connection of `windowID` that can answer `action`?
     *
     * The status connection of a current shell declares each action's capability
     * (`CHOOSE_FOLDER_CAPABILITY`, `RESOLVE_DROPPED_FILES_CAPABILITY`) and its window in its
     * `hello` (`shell/src/hello.ts`). A paired device never qualifies whatever it claims, since a
     * device token is not the owner's; nor does a browser, or the shell's web-host socket, which
     * declares the window but not the capability. Per action, so a shell from before #288 (which
     * declares only the folder capability) is refused a drop at once instead of never answering.
     */
    const isAnsweringShellFor = (session: SessionImpl, windowID: string, action: AnsweredShellAction): boolean =>
        isShellDeclaring(session, windowID, SHELL_ANSWER_CAPABILITY[action]);

    /**
     * The rule behind `isAnsweringShellFor`, for any capability: a ready OWNER session of an
     * Electron shell whose hello named `windowID` and declared `capability`. #286's update surface
     * uses it with `UPDATE_SURFACE_CAPABILITY`, for who may push an `update-state` and whether a
     * page's `update-action` has a shell to reach.
     */
    const isShellDeclaring = (session: SessionImpl, windowID: string, capability: string): boolean =>
        session.ready &&
        !session.pairedDevice &&
        session.client?.kind === 'electron' &&
        session.client.windowID === windowID &&
        session.client.capabilities?.includes(capability) === true;

    const updateShellAttached = (windowID: string): boolean => {
        for (const session of sessions) {
            if (isShellDeclaring(session, windowID, UPDATE_SURFACE_CAPABILITY)) return true;
        }
        return false;
    };

    const answeringShellAttached = (windowID: string, action: AnsweredShellAction, except?: SessionImpl): boolean => {
        for (const session of sessions) {
            if (session !== except && isAnsweringShellFor(session, windowID, action)) return true;
        }
        return false;
    };

    const report = (error: unknown, context: string): void => {
        options.onError?.(toError(error), context);
    };

    class SessionImpl implements SyncSession {
        readonly clientID = newClientID();
        ready = false;
        client: WsClientInfo | null = null;
        activeWorkspaceID: string | null = null;
        focusedPaneID: string | null = null;
        visiblePaneIDs: ReadonlySet<string> = new Set<string>();
        documentVisible = false;
        windowFocused: boolean | null = null;
        /**
         * The push subscription this connection's phone registered (`push-subscribe`, sent on
         * every connect). While the phone says it is looking at Kelpi and the connection is alive,
         * the push fan-out skips it: the app is open, and its own surfaces show what waits.
         */
        private pushEndpoint: string | null = null;
        /**
         * Is the phone's page on screen? Its own report (`push-presence`, and `push-subscribe`'s
         * `visible`), NOT `documentVisible`: that one rides the workspace visibility report, which
         * a phone sends a host only once it has opened one of that host's workspaces.
         */
        private pushVisible = false;
        /** When this connection last sent anything (`PUSH_WATCH_SILENCE_MS`). */
        private lastHeardAt = now();
        private disposed = false;
        private readonly operationReplies = new Map<string, (reply: JsonObject) => void>();
        private readonly pendingHookCommands = new Set<string>();
        private commandSource: 'ui' | 'plugin' = 'ui';
        private originatingClientID: string | undefined;
        private readonly transport: SyncTransport;
        private readonly handles = new Set<WsReplyHandle>();
        /** #294: this session's running worktree creates, by the `request_id` it sent. */
        private readonly cancellableCreates = new Map<string, WsReplyHandle>();
        /** paneID → this connection's content subscription (events go nowhere else). */
        private readonly contentSubs = new Map<string, ContentSubscription>();
        /** Bumped on every subscribe/unsubscribe so an in-flight subscribe can be voided. */
        private readonly contentEpoch = new Map<string, number>();
        /** #324: paneID → this connection's csv subscription, with the same epoch guard. */
        private readonly csvSubs = new Map<string, CsvSubscription>();
        private readonly csvEpoch = new Map<string, number>();
        /** Phone Chat: `<paneID>\0<thread>` → this connection's transcript follow, same epoch guard. */
        private readonly transcriptSubs = new Map<string, TranscriptFollowHandle>();
        private readonly transcriptEpoch = new Map<string, number>();
        /** Set while THIS connection holds the web-pane host role (M6). */
        private hostRegistration: HostRegistration | null = null;
        /** paneID → unsubscribe for this connection's console streams. */
        private readonly consoleSubs = new Map<string, () => void>();
        /**
         * Web panes this connection has placed a view for (`web-geometry-report`). A client
         * that goes away without saying "hidden" would otherwise leave a browser view parked
         * over a window nobody is driving, so its panes are released on close.
         */
        private readonly geometryPanes = new Set<string>();
        /** The shell window this connection claims to be; needed to release on its behalf. */
        private geometryWindowID: string | null = null;
        /** Fires when the connection has held a socket open without ever saying hello. */
        private helloTimer: ReturnType<typeof setTimeout> | null = null;
        /**
         * The token this session's hello authenticated with, kept so `revalidateSessions` can
         * re-ask the validator after the device registry changes. Null when the session never
         * presented one: an anonymous daemon, or an upgrade-authenticated hello that omitted
         * it — which is the shell's bearer-header path, and that bearer is the OWNER token,
         * outside the registry and never revocable through it.
         */
        private credential: string | null = null;
        /** True when this session authenticated with a paired-device token rather than the owner's. */
        get pairedDevice(): boolean {
            return this.credential !== null && this.credential.startsWith(DEVICE_TOKEN_PREFIX);
        }
        /**
         * Every pane geometry this client has reported (attach + resize), owner or not. The
         * cache is what makes `take-size-control` instant: the taker's whole layout is known
         * and applied without a round trip to re-measure.
         */
        private readonly paneSizes = new Map<string, { cols: number; rows: number }>();
        /**
         * Set by the first `attach-pane`: the once-per-connection implicit ownership claim, armed
         * again when this client lets go of size control for rendering nothing (`rearmSizeClaim`).
         */
        private claimedSizeOnAttach = false;

        /** Does PTY geometry currently follow this connection? */
        private ownsSize(): boolean {
            return sizeOwnerID === this.clientID;
        }

        /**
         * Become the size owner and re-apply this client's cached geometry everywhere. A pane the
         * old owner rendered and this client does not passes to its most recent other renderer.
         */
        private takeSizeControl(): void {
            handOffSizes(() => {
                const already = this.ownsSize();
                sizeOwnerID = this.clientID;
                if (!already) broadcastSizeControl();
                this.applyCachedSizes();
                return this;
            });
            reviewSizeOwner();
        }

        applyCachedSizes(): void {
            if (this.panes === undefined) return;
            for (const [paneID, size] of this.paneSizes) {
                this.panes.resize(paneID, size.cols, size.rows);
            }
        }

        /** Put one pane at this client's cached geometry for it (it became the pane's sizer). */
        applyCachedSize(paneID: string): void {
            const size = this.paneSizes.get(paneID);
            if (size !== undefined) this.panes?.resize(paneID, size.cols, size.rows);
        }

        /** Does this client render the pane (it reported a geometry for it and has not detached)? */
        rendersPane(paneID: string): boolean {
            return this.paneSizes.has(paneID);
        }

        renderedPanes(): Iterable<string> {
            return this.paneSizes.keys();
        }

        /** Does this client render any pane at all? An owner that renders none lets go (`reviewSizeOwner`). */
        rendersAnyPane(): boolean {
            return this.paneSizes.size > 0;
        }

        /** This client let go of size control while rendering nothing: its next attach claims, as a first one does. */
        rearmSizeClaim(): void {
            this.claimedSizeOnAttach = false;
        }

        /** Does this pane's PTY follow this client's geometry (`paneSizer`)? */
        private sizesPane(paneID: string): boolean {
            return paneSizer(paneID) === this;
        }

        constructor(
            transport: SyncTransport,
            private readonly panes: SyncPaneBridge | undefined,
            /** The upgrade presented a valid token; see `SessionOptions`. */
            private readonly upgradeAuthenticated: boolean
        ) {
            this.transport = {
                close: (code, reason) => transport.close(code, reason),
                sendJson: message => {
                    if (message['type'] === 'command-reply' && typeof message['id'] === 'string') {
                        const complete = this.operationReplies.get(message['id']);
                        if (complete) { this.operationReplies.delete(message['id']); complete(message['reply'] as JsonObject); }
                    }
                    transport.sendJson(message);
                }
            };
            if (helloTimeoutMs > 0) {
                this.helloTimer = setTimeout(() => {
                    this.helloTimer = null;
                    if (this.disposed || this.ready) return;
                    this.reject(
                        'server-error',
                        `no hello within ${String(helloTimeoutMs)}ms`,
                        'hello-timeout'
                    );
                }, helloTimeoutMs);
                // Never hold the daemon's event loop open for an idle stranger.
                this.helloTimer.unref?.();
            }
        }

        private clearHelloTimer(): void {
            if (this.helloTimer === null) return;
            clearTimeout(this.helloTimer);
            this.helloTimer = null;
        }

        handleMessage(raw: string): void {
            if (this.disposed) return;
            this.lastHeardAt = now();
            let parsed: unknown;
            try {
                parsed = JSON.parse(raw);
            } catch {
                report(new Error('client sent a non-JSON text frame'), 'ws-parse');
                return;
            }
            if (!isRecord(parsed)) return;
            const type = parsed['type'];
            if (typeof type !== 'string') return;

            if (!this.ready) {
                // Nothing is accepted before the handshake (protocol `ws/messages.ts`) — and
                // since the upgrade may have let an anonymous socket through, "nothing" is
                // now load-bearing rather than merely tidy. Binary frames are refused by the
                // same rule, gated where they arrive (`ws/server.ts`).
                if (type !== 'hello') {
                    this.reject('server-error', 'expected hello as the first message', 'expected-hello');
                    return;
                }
                this.hello(parsed);
                return;
            }

            switch (type) {
                case 'hello':
                    // A second hello is a confused client; ignore rather than resnapshot.
                    return;
                case 'attach-pane':
                    this.attachPane(parsed);
                    return;
                case 'detach-pane': {
                    const paneID = text(parsed['paneID']);
                    if (paneID !== undefined) {
                        this.panes?.detach(paneID);
                        /*
                         * The size cache mirrors what this client RENDERS: a takeover must
                         * apply its live layout, not a measurement from a workspace it left.
                         * And a pane this client was sizing goes to the next client that
                         * renders it, at that client's cached grid (C6: a phone back in Chat
                         * gives the Mac its pane's size back), rather than staying at the grid
                         * of a view nobody is looking at.
                         */
                        handOffSizes(() => {
                            this.paneSizes.delete(paneID);
                        });
                        // …and an owner that now renders nothing starts its grace to let go.
                        reviewSizeOwner();
                    }
                    return;
                }
                case 'resize-pane': {
                    const paneID = text(parsed['paneID']);
                    const cols = count(parsed['cols']);
                    const rows = count(parsed['rows']);
                    if (paneID === undefined || cols === undefined || rows === undefined) return;
                    if (cols <= 0 || rows <= 0) return;
                    // #166: "act on this even though the numbers have not changed" — the report a
                    // client sends when size control changed hands rather than when its box moved.
                    const forced = parsed['force'] === true;
                    const previous = this.paneSizes.get(paneID);
                    this.paneSizes.set(paneID, { cols, rows });
                    // No owner (the previous one left without a successor): the first client
                    // to breathe geometry claims. Otherwise only the pane's sizer's reports land
                    // (the owner's, or for a pane the owner does not render, its most recent
                    // renderer's); anyone else's are cached above for an eventual takeover.
                    if (sizeOwnerID === null) {
                        sizeOwnerID = this.clientID;
                        broadcastSizeControl();
                    }
                    if (this.sizesPane(paneID)) this.panes?.resize(paneID, cols, rows);
                    else if (forced || previous?.cols !== cols || previous?.rows !== rows) {
                        /*
                         * Its own renderer still resized. A fresh snapshot clears any local
                         * reflow divergence without changing the owner's grid or other viewers.
                         *
                         * `forced` is what makes this the "re-seed me" path #166 needs, and the
                         * only one there is: a client that has just LOST size control may be
                         * holding a replay it applied at its own grid (the `size-control`
                         * broadcast can reach its view a render behind a big chunked replay), and
                         * its box has not moved, so nothing here would otherwise fire — the
                         * daemon replays on a CHANGED grid and a replay is never provoked by a
                         * replay. One forced report per hand-off turns that dead end into the
                         * snapshot that states the new owner's grid. It cannot poll: the client
                         * sends it on the ownership transition only (`TerminalPane.tsx`).
                         */
                        this.panes?.requestReplay?.(paneID);
                    }
                    // A geometry report means this client renders the pane: an owner counting
                    // down to let go renders again.
                    reviewSizeOwner();
                    return;
                }
                case 'take-size-control':
                    this.takeSizeControl();
                    return;
                case 'focus-report':
                    this.focusReport(parsed);
                    return;
                case 'visibility-report':
                    this.visibilityReport(parsed);
                    return;
                case 'window-focus-report':
                    // #472: its own message, so a window focusing or blurring never re-asserts the
                    // active workspace (a visibility report does, and that opens a collapsed
                    // parent). A non-boolean (`null` included) takes the answer back to unknown.
                    this.windowFocused = typeof parsed['windowFocused'] === 'boolean' ? parsed['windowFocused'] : null;
                    return;
                case 'command':
                    this.command(parsed);
                    return;
                case WEB_GEOMETRY_REPORT_MESSAGE:
                    this.geometryReport(parsed);
                    return;
                case REVEAL_REQUEST_MESSAGE:
                    this.revealRequest(parsed);
                    return;
                case MENU_REQUEST_MESSAGE:
                    this.menuRequest(parsed);
                    return;
                case WS_CHOOSE_FOLDER_ANSWER_MESSAGE:
                    chooseFolderAnswer(this, parsed);
                    return;
                case WS_DROPPED_FILES_ANSWER_MESSAGE:
                    droppedFilesAnswer(this, parsed);
                    return;
                case WS_UPDATE_STATE_MESSAGE:
                    updateStateReport(this, parsed);
                    return;
                case FLUSH_SAVES_REQUEST_MESSAGE:
                    this.flushSavesRequest(parsed);
                    return;
                case WS_HOTKEY_STATUS_MESSAGE:
                    hotkeyStatusReport(parsed);
                    return;
                case WS_SHELL_ACTIVATION_MESSAGE:
                    shellActivationReport(parsed);
                    return;
                case WS_WORKSPACE_SELECTION_MESSAGE:
                    workspaceSelectionReport(parsed);
                    return;
                case WS_WINDOW_CHROME_MESSAGE:
                    windowChromeReport(parsed);
                    return;
                case WS_WINDOW_TABS_MESSAGE:
                    windowTabsReport(parsed);
                    return;
                case 'ping': {
                    const id = text(parsed['id']);
                    this.send({ type: 'pong', id: id ?? '' });
                    return;
                }
                case 'push-presence':
                    // The phone's page went on or off screen (`client/src/phone/push-hosts.ts`).
                    this.pushVisible = parsed['visible'] === true;
                    return;
                case 'host-register':
                    this.registerHost(text(parsed['name']), text(parsed['windowID']));
                    return;
                case 'host-unregister':
                    this.releaseHost();
                    return;
                case WEB_GEOMETRY_RESYNC_REQUEST_MESSAGE: {
                    // #75. Host-only, and scoped to the window this host declared, exactly as the
                    // registration-time broadcast is: a client filters on it for itself.
                    if (this.hostRegistration === null) return;
                    broadcastGeometryResync(this.client?.windowID ?? null);
                    return;
                }
                case 'host-rpc-reply': {
                    const id = text(parsed['id']);
                    const payload = parsed['reply'];
                    // Only the connection that currently holds the role may answer RPCs; a
                    // superseded host's late reply must not settle its successor's call.
                    if (id === undefined || !isRecord(payload) || this.hostRegistration === null) return;
                    options.webPanes?.settleHostReply(id, payload as JsonObject);
                    return;
                }
                case 'host-event': {
                    if (this.hostRegistration === null) return;
                    const event = text(parsed['event']);
                    const paneID = text(parsed['paneID']);
                    const payload = parsed['payload'];
                    if (event === undefined || paneID === undefined) return;
                    options.webPanes?.handleHostEvent({
                        event,
                        paneID,
                        ...(text(parsed['tabID']) !== undefined ? { tabID: text(parsed['tabID']) } : {}),
                        payload: isRecord(payload) ? payload : {}
                    });
                    return;
                }
                default:
                    // Forward compatibility: unknown message types are ignored, not fatal.
                    return;
            }
        }

        close(): void {
            options.plugins?.releaseClient?.(this.clientID);
            if (this.disposed) return;
            // Who sized which pane while this connection still counted (see the hand-off below).
            const sizersBefore = paneSizers();
            this.disposed = true;
            this.ready = false;
            this.clearHelloTimer();
            for (const complete of this.operationReplies.values()) complete(failure('command caller disconnected'));
            this.operationReplies.clear();
            for (const handle of [...this.handles]) handle.peerGone();
            this.handles.clear();
            // A dropped connection must not leave the daemon watching a file for nobody.
            for (const subscription of this.contentSubs.values()) {
                try {
                    subscription.unsubscribe();
                } catch (error) {
                    report(error, 'content-unsubscribe');
                }
            }
            this.contentSubs.clear();
            this.contentEpoch.clear();
            for (const subscription of this.csvSubs.values()) {
                try {
                    subscription.unsubscribe();
                } catch (error) {
                    report(error, 'csv-unsubscribe');
                }
            }
            this.csvSubs.clear();
            this.csvEpoch.clear();
            // …and no transcript is read for a connection that is gone (a revoked device's cut
            // lands here too, so its follows end with it).
            for (const handle of this.transcriptSubs.values()) {
                try {
                    handle.close();
                } catch (error) {
                    report(error, 'transcript-unfollow');
                }
            }
            this.transcriptSubs.clear();
            this.transcriptEpoch.clear();
            // …and its file viewers close with it (C5: reaped on disconnect).
            try {
                options.viewers?.closeOwnedBy(this.clientID);
            } catch (error) {
                report(error, 'viewer-close');
            }
            // A dropped host must free the slot (a later shell can then take over), a dropped
            // VIEWER must give back the browser views it had placed, and every console follower
            // must stop writing into a socket that is gone.
            this.releaseGeometry();
            this.releaseHost();
            for (const unsubscribe of this.consoleSubs.values()) {
                try {
                    unsubscribe();
                } catch (error) {
                    report(error, 'web-console-unsubscribe');
                }
            }
            this.consoleSubs.clear();
            this.panes?.close();
            sessions.delete(this);
            // #283 / #288: an answer for a connection that is gone has nowhere to go; the page
            // that asked settles its own promise when its socket drops.
            for (const [requestID, entry] of [...pendingShellAnswers]) {
                if (entry.session === this) pendingShellAnswers.delete(requestID);
            }
            // …and when the departing connection was the shell that would have answered, the
            // pages still waiting on it hear the empty answer now. Its panel may still be up, but
            // nothing it says can reach this daemon through a socket that is gone, and a
            // reconnected shell's late answer for a settled id is simply dropped. Per action,
            // because each has its own capability and another shell may still hold one of them.
            // Whether the departing connection could itself answer does not matter: a request is
            // admitted only while a capable shell is attached, so if none remains now, the one
            // that could answer is gone (this one, or an earlier one whose departure raced it).
            const shellWindow = this.client?.windowID;
            if (shellWindow !== undefined) {
                for (const [requestID, entry] of [...pendingShellAnswers]) {
                    if (entry.windowID !== shellWindow) continue;
                    if (answeringShellAttached(shellWindow, entry.action, this)) continue;
                    settleShellAnswer(requestID, null, 'the desktop window disconnected before answering');
                }
            }
            // The departing owner hands size control to the most recent remaining UI that has
            // reported any geometry, and that UI's cached layout applies at once — panes must
            // not stay frozen at a window that no longer exists. No candidate = no owner; the
            // next geometry report claims (see `resize-pane`).
            let successor: SessionImpl | null = null;
            if (sizeOwnerID === this.clientID) {
                for (const session of sessions) {
                    if (session.ready && session.paneSizes.size > 0) successor = session;
                }
                sizeOwnerID = successor === null ? null : successor.clientID;
                broadcastSizeControl();
                successor?.applyCachedSizes();
            }
            // …and every other pane this connection was sizing goes to its next renderer.
            applyChangedSizers(sizersBefore, successor);
            // A successor renders something by construction; no successor, no owner. Either way
            // a release this connection was counting down to is over.
            reviewSizeOwner();
        }

        // ── web-pane host (M6) ──────────────────────────────────────────────

        private registerHost(name: string | undefined, windowID?: string | undefined): void {
            const channel = options.webPanes;
            if (channel === undefined) return;
            // Re-registering on the same connection is idempotent from the caller's side: the
            // old registration is released first, so the registry never leaks a stale slot.
            this.releaseHost();
            try {
                this.hostRegistration = channel.registerHost(
                    {
                        sendJson: (message) => {
                            // The registry revokes by writing to the OUTGOING host's transport;
                            // seeing that frame is how this session learns it lost the role and
                            // must stop being trusted for replies and events.
                            if (message['type'] === 'host-revoked') this.hostRegistration = null;
                            this.send(message);
                        }
                    },
                    {
                        ...(name === undefined ? {} : { name }),
                        // The window this host renders into: what a client's geometry report is
                        // matched against so a host only ever moves views in its OWN window.
                        ...(windowID === undefined ? {} : { windowID })
                    }
                );
            } catch (error) {
                report(error, 'host-register');
                return;
            }
            // Issue #34: a fresh host has blank pages AND no placements. `registerHost` replays
            // the panes; only the clients can replay where they go, so they are asked here -
            // after the registration, so the `pane-open` frames are already on the host's wire
            // ahead of the geometry that follows them.
            broadcastGeometryResync(windowID ?? null);
        }

        private releaseHost(): void {
            const registration = this.hostRegistration;
            this.hostRegistration = null;
            if (registration === null) return;
            try {
                registration.release('unregistered');
            } catch (error) {
                report(error, 'host-unregister');
            }
        }

        /** True while this connection holds the host role (tests / diagnostics). */
        get isWebPaneHost(): boolean {
            return this.hostRegistration !== null;
        }

        // ── handshake ───────────────────────────────────────────────────────────────

        private hello(message: Record<string, unknown>): void {
            const version = count(message['protocolVersion']);
            if (version !== protocolVersion) {
                this.reject(
                    'protocol-mismatch',
                    `daemon speaks client protocol v${protocolVersion}, client speaks v${version ?? 'unknown'}; ` +
                        'update Kelpi so the app and the daemon run the same version',
                    'protocol-mismatch'
                );
                return;
            }

            // Where authentication actually happens now. Three cases:
            //   - no `validateToken`: the daemon has no token (dev / `allowAnonymous`);
            //   - the hello carries a token: it must be the right one, whatever the upgrade
            //     said — an authenticated upgrade must not launder a bogus hello token;
            //   - the hello carries none: allowed only when the UPGRADE authenticated, which
            //     is the bearer-header path both Electron shell sockets use.
            const token = typeof message['token'] === 'string' ? message['token'] : '';
            if (options.validateToken !== undefined) {
                const exempt = this.upgradeAuthenticated && token.length === 0;
                if (!exempt && !options.validateToken(token)) {
                    this.reject('unauthorized', BAD_TOKEN_MESSAGE, 'bad-token');
                    return;
                }
                // Remember what authenticated us: a registry change re-asks the same
                // validator with the same token (`revalidateSessions`).
                if (!exempt) this.credential = token;
            }

            this.clearHelloTimer();
            this.client = parseClientInfo(message['client']);

            this.send({
                type: 'welcome',
                protocolVersion,
                clientID: this.clientID,
                daemon: {
                    version: options.daemon.version,
                    build: options.daemon.build,
                    pid: options.daemon.pid ?? process.pid,
                    // §APP-069, additive: the daemon HOST's home, for display only.
                    // `homeDirectory` is stripped from the MIRROR because a browser on another
                    // machine must not read it as its own — but every path the client renders
                    // (a pane's cwd, a worktree root) is the daemon's, so abbreviating one to
                    // `~` needs the daemon's home rather than the viewer's. Absent on an older
                    // daemon, which a client reads as "no abbreviation", never as `/`.
                    home: options.store.getState().homeDirectory
                },
                // M8: settings ride the handshake, not the snapshot — they are not domain
                // state and must not enter the delta-replayed mirror (`ws/settings.ts`).
                // Every reconnect re-sends them, so a client is never rendering without.
                ...(options.settings !== undefined
                    ? { settings: options.settings.snapshot as unknown as JsonObject }
                    : {}),
                // §SET-021: the config file says which port was ASKED for; only the daemon
                // knows whether it bound. Rides here for the same reason settings do.
                ...(options.transport !== undefined
                    ? { transport: options.transport() as unknown as JsonObject }
                    : {})
            });

            // `resumeFromSeq` is accepted by the protocol but cannot be served safely yet:
            // `seq` is per daemon PROCESS, so a client resuming across a daemon restart
            // would splice deltas onto a mirror of the previous daemon's state. Until the
            // handshake carries an instance id (WP3.1), say so and send a snapshot.
            if (message['resumeFromSeq'] !== undefined && message['resumeFromSeq'] !== null) {
                this.send({ type: 'resync-required', reason: 'seq-gap' });
            }
            this.snapshot();
            // Deltas only start flowing once the snapshot they extend has been written, so
            // the client can never see delta N before the snapshot anchored at N.
            this.ready = true;

            /*
             * §SET-200 / §SET-201: the last global-hotkey registration outcome the shell
             * reported.
             *
             * It cannot ride `welcome`, because the shell reports it over its OWN connection —
             * which may well attach after this window did — so the daemon keeps the last one
             * and replays it here. A window opened an hour after a rejected registration still
             * shows the warning, which is the point: a claimed hotkey is a standing condition,
             * not an event that happened once.
             */
            if (lastHotkeyStatus !== null) this.send(lastHotkeyStatus);

            // terminal-surface.md §5.1: who owns pane sizing is a standing condition too — replayed here so a
            // client that attaches nothing (a content-only workspace) still knows whose
            // window the terminals follow. This client's own first attach supersedes it.
            if (sizeOwnerID !== null) this.send({ type: 'size-control', ownerClientID: sizeOwnerID });

            // #372: so is an older terminal host still draining; the notice offers its restart.
            // Sent empty too, so a client that reconnects after the host retired drops its notice.
            const oldHosts = options.oldTerminalHosts?.();
            if (oldHosts !== undefined) this.send(oldHosts as unknown as JsonObject);

            // Running services: the last scan, so the sidebar and Inspector have it at once.
            const running = options.runningServices?.();
            if (running !== undefined) this.send(running as unknown as JsonObject);
            const stats = options.runningStats?.();
            if (stats !== undefined && stats.scannedAt !== null) this.send(stats as unknown as JsonObject);

            // Sugar for the Electron shell: claiming the host role in the handshake saves a
            // round-trip and removes the window where the daemon has a client but no host.
            if (this.client?.capabilities?.includes(WEB_HOST_CAPABILITY) === true) {
                this.registerHost(this.client.name, this.client.windowID);
            }
        }

        private snapshot(): void {
            this.send({ type: 'snapshot', seq, state: serializeState(store.getState()) });
        }

        /**
         * Say no, in words, then close cleanly. Both halves matter: the `rejected` frame is the
         * only channel that can explain a refusal to a browser, and the coded close (4000-4999,
         * the app-defined range) is what stops the client reading the drop as an abnormal 1006
         * and retrying forever.
         */
        private reject(code: WsRejectionCode, message: string, reason?: WsRejectionReason): void {
            this.send({
                type: 'rejected',
                code,
                message,
                protocolVersion,
                ...(reason !== undefined ? { reason } : {})
            });
            const closeCode =
                code === 'protocol-mismatch'
                    ? WS_CLOSE_CODES.protocolMismatch
                    : code === 'unauthorized'
                      ? WS_CLOSE_CODES.unauthorized
                      : WS_CLOSE_CODES.serverError;
            this.transport.close(closeCode, reason ?? code);
            this.close();
        }

        /**
         * Re-ask the validator whether this session's credential still stands. True = kept.
         *
         * Only an OPEN session that authenticated by token can fail: one still in its
         * handshake window is the hello gate's problem, and a credential-less session is
         * either anonymous (no validator) or the shell's owner-bearer path — the owner token
         * lives in the run dir, not the registry, so no registry change can invalidate it.
         * The cut reuses `reject`: the `rejected` frame explains itself mid-stream, and the
         * `unauthorized` close code is what stops the client retrying a dead credential.
         */
        revalidate(validate: (token: string) => boolean): boolean {
            if (this.disposed || !this.ready || this.credential === null) return true;
            if (validate(this.credential)) return true;
            this.reject('unauthorized', REVOKED_MESSAGE, 'revoked');
            return false;
        }

        // ── reports ─────────────────────────────────────────────────────────────────

        private focusReport(message: Record<string, unknown>): void {
            const workspaceID = text(message['workspaceID']);
            if (workspaceID === undefined) return;
            const rawPane = message['paneID'];
            const paneID = typeof rawPane === 'string' && rawPane.length > 0 ? rawPane : null;

            this.focusedPaneID = paneID;
            /*
             * workspace-feature.md §12.6: a reconnect's replay is this connection's last report
             * from before it went away, sent before it has the new snapshot. It is recorded for
             * the suppression math and nothing else: dispatched, it would undo whatever another
             * client did meanwhile, and a pane in a tab someone has since left would pull every
             * client back onto that tab. The client re-reports once its snapshot has landed.
             */
            if (message['replay'] === true) {
                this.activeWorkspaceID = workspaceID;
                return;
            }
            this.setActiveWorkspace(workspaceID);

            const workspace = workspaceByID(store.getState(), workspaceID);
            if (workspace === null || workspace.focusedPaneID === paneID) return;
            // Focus is daemon-canonical: the last report from any client wins.
            store.dispatch({ type: 'focus-pane', workspaceID, paneID });
        }

        private visibilityReport(message: Record<string, unknown>): void {
            const workspaceID = text(message['workspaceID']);
            const raw = message['visiblePaneIDs'];
            const visible = Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : [];
            this.visiblePaneIDs = new Set(visible);
            this.documentVisible = message['documentVisible'] === true;
            // A backgrounded tab must not claim the active workspace back from a visible one.
            if (workspaceID !== undefined && this.documentVisible) this.setActiveWorkspace(workspaceID);
        }

        /**
         * `web-geometry-report` → the host's `pane-geometry` notify.
         *
         * A pure forward: the daemon owns no pixels and does no layout, it only tags the report
         * with who sent it (`./webpane/geometry.ts`) so the host can tell its own window's
         * geometry from a remote browser's. Nothing is stored — a report is a fact about
         * *right now*, and a stale one would place a view against a window that has moved.
         */
        private geometryReport(message: Record<string, unknown>): void {
            const channel = options.webPanes;
            if (channel === undefined) return;
            const paneID = text(message['paneID']);
            if (paneID === undefined) return;
            const visible = message['visible'] === true;
            const shellWindowID = text(message['shellWindowID']);
            if (shellWindowID !== undefined) this.geometryWindowID = shellWindowID;
            if (visible) this.geometryPanes.add(paneID);
            else this.geometryPanes.delete(paneID);
            try {
                channel.notifyGeometry({
                    paneID,
                    ...(text(message['tabID']) !== undefined ? { tabID: text(message['tabID']) } : {}),
                    rect: parseGeometryRect(message['rect']),
                    visible,
                    devicePixelRatio: count(message['devicePixelRatio']) ?? 1,
                    ...(shellWindowID === undefined ? {} : { shellWindowID }),
                    clientID: this.clientID
                });
            } catch (error) {
                report(error, 'web-geometry-report');
            }
        }

        /**
         * Does this connection currently have a view placed for `paneID` in `windowID`? Read
         * by `panePlacedElsewhere` on a sibling session's behalf.
         */
        hasPlaced(paneID: string, windowID: string | null): boolean {
            return this.geometryWindowID === windowID && this.geometryPanes.has(paneID);
        }

        /**
         * The reporting client vanished (tab closed, reload, crash): every view it placed goes
         * back to the host's holder. Without this a stale page would sit over a window whose
         * UI is gone — and the next client's first report cannot undo a view it never placed.
         *
         * Issue #34 adds the exception: a client that RECONNECTED is not gone. `resync()`
         * closes and redials immediately, so the replacement session's first reports can beat
         * this close through the daemon, and parking then would undo a placement a live UI is
         * drawing a hole for right now. So a pane another live session in the same window has
         * placed is left alone.
         */
        private releaseGeometry(): void {
            const channel = options.webPanes;
            if (channel === undefined || this.geometryPanes.size === 0) return;
            const panes = [...this.geometryPanes];
            this.geometryPanes.clear();
            for (const paneID of panes) {
                if (panePlacedElsewhere(paneID, this.geometryWindowID, this)) continue;
                try {
                    channel.notifyGeometry({
                        paneID,
                        rect: { x: 0, y: 0, w: 0, h: 0 },
                        visible: false,
                        devicePixelRatio: 1,
                        ...(this.geometryWindowID === null ? {} : { shellWindowID: this.geometryWindowID }),
                        clientID: this.clientID
                    });
                } catch (error) {
                    report(error, 'web-geometry-release');
                }
            }
        }

        /**
         * `reveal-request` → a `reveal-pane` fan-out.
         *
         * The Electron shell raises the window itself but cannot switch workspace or move focus
         * — that is the client's job, and agent-lifecycle.md §8.5 pins the ORDER (workspace
         * first, pane last) because the window restoring its old first responder otherwise
         * reverts the selection. So the shell asks, every client hears, and the one running in
         * the named window acts.
         */
        private revealRequest(message: Record<string, unknown>): void {
            const workspaceID = text(message['workspaceID']);
            const paneID = text(message['paneID']);
            if (workspaceID === undefined || paneID === undefined) return;
            const windowID = text(message['windowID']);
            revealPane({
                type: REVEAL_PANE_MESSAGE,
                workspaceID,
                paneID,
                ...(windowID === undefined ? {} : { windowID })
            });
        }

        /**
         * `menu-request` → a `menu-command` fan-out (the shell's native menu bar).
         *
         * Same fan-out-and-let-the-client-filter rule as `reveal-request`: `windowID` scoping is
         * the client's own check, so a browser attached from another machine ignores a ⌘O raised
         * in someone's desktop window.
         */
        private menuRequest(message: Record<string, unknown>): void {
            const command = text(message['command']);
            if (command === undefined) return;
            const windowID = text(message['windowID']);
            revealPane({
                type: MENU_COMMAND_MESSAGE,
                command,
                ...(windowID === undefined ? {} : { windowID })
            });
        }

        /**
         * `flush-saves-request` → `flush-saves-result`: force out every debounced editor save.
         *
         * §AGNT-114's step 1. The reply is unconditional — a daemon with no content service, or
         * one that threw, still answers, because the shell is holding a quit open waiting for
         * it and silence would be indistinguishable from a hang.
         */
        private flushSavesRequest(message: Record<string, unknown>): void {
            const id = text(message['id']);
            let ok = true;
            try {
                options.content?.flushSync?.();
            } catch {
                ok = false;
            }
            // #324: csv documents flush on their own path (synchronous below the large-file
            // threshold, a background save above it); a failure there must not cost the reply.
            try {
                options.csv?.flushForQuit();
            } catch {
                ok = false;
            }
            this.send({ type: FLUSH_SAVES_RESULT_MESSAGE, ok, ...(id === undefined ? {} : { id }) });
        }

        /**
         * A client says "this is the workspace I am looking at".
         *
         * The per-connection value and the daemon's persisted `lastActiveWorkspaceID` are
         * updated INDEPENDENTLY, and that separation is the fix for the audit's
         * "daemon and window disagree indefinitely" (run-B L3). The daemon's last-active is
         * moved by other things too (`workspace-create --focus` from the CLI marks the new
         * workspace active; since #307 a plain one no longer does), so this connection's own
         * value being unchanged says nothing about whether the global one still agrees with
         * it. Returning early on `this.activeWorkspaceID === workspaceID` (as this used to) meant
         * a client re-asserting the workspace it was already showing could never pull the
         * daemon's answer back, and
         * `kelpi workspace list`'s ACTIVE column stayed wrong for the rest of the session.
         *
         * So: the last activation from ANY source wins, and a client re-assert is a real
         * activation (the client sends one on every sidebar click, even an idempotent one).
         */
        private setActiveWorkspace(workspaceID: string): void {
            this.activeWorkspaceID = workspaceID;
            const state = store.getState();
            /*
             * §WS-112 — the churn guard must not swallow the EXPAND.
             *
             * `set-active-workspace` does two things: it stamps `lastAccessedAt`, and it opens
             * the parent group when the destination is hidden inside a COLLAPSED one
             * (`reducers/workspaces.ts`; the Swift's `AppReducer.swift:1434-1452` step 3). The
             * guard below exists so the activation report a client sends on every click is not
             * a state change every time — but a workspace can be the daemon's last-active AND
             * sit inside a group the user has since collapsed, and then re-activating it
             * (⌘1–9, the palette, a status-popover row, `reveal-pane`) had nothing to do and
             * left the group shut around the workspace the user was just told they arrived in.
             *
             * So the guard asks whether there is anything to DO rather than only whether the id
             * changed: a collapsed parent is work, and the dispatch goes out.
             */
            const parentID = groupIDForWorkspace(state, workspaceID);
            const nestedUnder = parentIDForWorkspace(state, workspaceID);
            const parentCollapsed =
                (parentID !== null && groupByID(state, parentID)?.isCollapsed === true) ||
                (nestedUnder !== null && workspaceByID(state, nestedUnder)?.childrenCollapsed === true);
            if (state.lastActiveWorkspaceID === workspaceID && !parentCollapsed) return;
            if (workspaceByID(state, workspaceID) === null) return;
            // The daemon keeps the last-active workspace so a fresh client restores where
            // the user left off (PLAN.md); the per-client value above is the live one.
            store.dispatch({ type: 'set-active-workspace', id: workspaceID, now: now() });
        }

        // ── commands ────────────────────────────────────────────────────────────────

        private attachPane(message: Record<string, unknown>): void {
            const paneID = text(message['paneID']);
            if (paneID === undefined || this.panes === undefined) return;
            const cols = count(message['cols']);
            const rows = count(message['rows']);
            const size = cols !== undefined && rows !== undefined ? { cols, rows } : undefined;
            handOffSizes(() => {
                if (size !== undefined) this.paneSizes.set(paneID, size);
                // The once-per-connection implicit claim (terminal-surface.md §5.1): a UI's FIRST attach takes size
                // control: a freshly opened window sizes the panes, exactly the last-connected
                // behaviour that always held. LATER attaches (workspace switches remounting
                // panes) respect whoever owns; ownership only moves again explicitly
                // (`take-size-control`), on the owner's disconnect, or when an owner that
                // rendered nothing let go (`reviewSizeOwner`), which re-arms ITS claim: a phone
                // back from Chat claims again on its next attach.
                if (!this.claimedSizeOnAttach) {
                    this.claimedSizeOnAttach = true;
                    const already = this.ownsSize();
                    sizeOwnerID = this.clientID;
                    if (!already) broadcastSizeControl();
                }
                // What this client now sizes, the attach below applies.
                return this;
            });
            // An attach with a size cancels an owner's pending release; a claim with none (a
            // hidden pane, measured later) starts one, which its first measurement cancels.
            reviewSizeOwner();
            try {
                // A client that does not size the pane (the owner renders it, or a more recent
                // client does) attaches at the pane's CURRENT geometry: its measured size is
                // cached above, never applied, so the replay it gets matches what the sizer set.
                const result = this.panes.attach(paneID, this.sizesPane(paneID) ? size : undefined);
                if (result instanceof Promise) result.catch((error: unknown) => report(error, `attach-pane ${paneID}`));
            } catch (error) {
                report(error, `attach-pane ${paneID}`);
            }
        }

        /**
         * Who hears about this session's requests after their replies (`WsReplyHandle`): the
         * session itself, or, for the internal session a plugin view's command runs on (which no
         * window is attached to), the window session that hosts the view.
         */
        private get originClientID(): string {
            return this.originatingClientID ?? this.clientID;
        }

        internalCommand(payload: JsonObject, context: PluginContext): void {
            this.clearHelloTimer();
            this.ready = true;
            this.activeWorkspaceID = context.workspaceID ?? null;
            this.focusedPaneID = context.paneID ?? null;
            this.client = { kind: 'browser', ...(context.windowID ? { windowID: context.windowID } : {}) };
            this.commandSource = 'plugin';
            this.originatingClientID = context.clientID;
            this.command({ id: 'internal', payload });
        }

        private command(message: Record<string, unknown>): void {
            const id = text(message['id']);
            const payload = message['payload'];
            const plugins = options.plugins;
            const name = isRecord(payload) ? text(payload['command']) : undefined;
            if (id === undefined || name === undefined || !plugins?.hasOperationHooks?.(name) || !plugins.interceptOperation) { this.commandNow(message); return; }
            // Nor a content or csv verb on a viewer pane (C5): its replies carry a file a phone opened.
            if (isRecord(payload) && (isContentCommand(name) || isCsvCommand(name)) && options.viewers?.ownerOf(text(payload['pane_id']) ?? '') != null) { this.commandNow(message); return; }
            // The `transcript-*` verbs are deliberately absent: an operation hook sees a verb's
            // reply, and a transcript holds command output and secrets (CHAT-VIEW.md §4 rule 2).
            // So is `upload-file`, whose payload is the person's own file.
            const supported = isContentCommand(name) || isCsvCommand(name) || isWebCommand(name) || isAgentCommand(name) || isRemoteCommand(name) || isWsSettingsCommand(name) || isWsOnlyCommand(name) || isRepoCommand(name) || isGraftUiCommand(name) || isTerminalSearchCommand(name) || isPaneLifecycleCommand(name) || isDesktopCommand(name) || name === GUI_DELETE_WORKSPACE_COMMAND || name === WORKSPACE_CREATE_CANCEL_COMMAND || decodeWireObject(payload).ok;
            if (!supported) { this.commandNow(message); return; }
            if (this.pendingHookCommands.has(id)) { this.send({ type: 'command-reply', id, reply: failure('command id is already in use') }); return; }
            this.pendingHookCommands.add(id);
            let invoked = false;
            void plugins.interceptOperation(payload as JsonObject, {
                clientID: this.originatingClientID ?? this.clientID,
                ...(this.client?.windowID ? { windowID: this.client.windowID } : {}),
                ...(this.activeWorkspaceID ? { workspaceID: this.activeWorkspaceID } : {}),
                ...(this.focusedPaneID ? { paneID: this.focusedPaneID } : {})
            }, this.commandSource, () => new Promise<JsonObject>(resolve => {
                if (this.disposed) { resolve(failure('command caller disconnected')); return; }
                invoked = true;
                const timer = setTimeout(() => {
                    this.operationReplies.delete(id);
                    resolve(failure('operation completion was not observed within 60 seconds'));
                }, 60_000);
                timer.unref?.();
                this.operationReplies.set(id, reply => { clearTimeout(timer); resolve(reply); });
                // Re-enter the normal decoder and handlers after the hooks finish. They read
                // current state, so a hook cannot turn stale pane/workspace ids into authority.
                this.commandNow(message);
            })).then(reply => {
                if (!invoked) this.send({ type: 'command-reply', id, reply });
            }, error => this.send({ type: 'command-reply', id, reply: failure(toError(error).message) })).finally(() => this.pendingHookCommands.delete(id));
        }

        private commandNow(message: Record<string, unknown>): void {
            const id = text(message['id']);
            if (id === undefined) return;
            const payload = message['payload'];

            // WS-only verbs are matched before the wire decode, which would reject them as
            // unknown commands (they are deliberately not part of the CLI's vocabulary).
            if (isRecord(payload)) {
                const name = text(payload['command']);
                if (name === 'plugin') {
                    const handle = new WsReplyHandle(this.transport, id, h => this.handles.delete(h), this.originClientID);
                    this.handles.add(handle);
                    try {
                        if (!options.plugins) throw new Error('plugins are not available');
                        const action = text(payload['action']) ?? 'list';
                        // A paired device can use installed views, but cannot install account-level code.
                        if (this.credential?.startsWith(DEVICE_TOKEN_PREFIX) && ['install', 'dev-install', 'enable', 'disable', 'reload', 'remove', 'history', 'rollback', 'service-select'].includes(action)) throw new Error('plugin management requires the daemon owner');
                        if (this.credential?.startsWith(DEVICE_TOKEN_PREFIX) && (action === 'prompt-ack' || (action === 'prompt-reply' && !(({ error, value }: JsonObject) => typeof error === 'string' && value === undefined)(pluginObject(JSON.parse(text(payload['text']) ?? '{}')))))) throw new Error("backend prompts are answered from the daemon owner's windows");
                        options.plugins.run(action, pluginObject(JSON.parse(text(payload['text']) ?? '{}')), handle, {
                            clientID: this.clientID,
                            ...(this.client?.windowID ? { windowID: this.client.windowID } : {}),
                            ...(this.activeWorkspaceID ? { workspaceID: this.activeWorkspaceID } : {}),
                            ...(this.focusedPaneID ? { paneID: this.focusedPaneID } : {})
                        });
                    } catch (error) { handle.send({ ok: false, error: toError(error).message }); handle.close(); }
                    return;
                }
                if (name !== undefined && isTranscriptCommand(name)) {
                    this.transcriptCommand(id, name, payload);
                    return;
                }
                if (name !== undefined && isViewerCommand(name)) {
                    this.viewerCommand(id, name, payload);
                    return;
                }
                if (name !== undefined && isUploadCommand(name)) {
                    this.uploadCommand(id, name, payload);
                    return;
                }
                if (name !== undefined && isContentCommand(name)) {
                    this.contentCommand(id, name, payload);
                    return;
                }
                if (name !== undefined && isCsvCommand(name)) {
                    this.csvCommand(id, name, payload);
                    return;
                }
                if (name !== undefined && isWebCommand(name)) {
                    this.webCommand(id, name, payload);
                    return;
                }
                if (name !== undefined && isAgentCommand(name)) {
                    this.agentCommand(id, payload);
                    return;
                }
                if (name !== undefined && isRemoteCommand(name)) {
                    this.remoteCommand(id, name, payload);
                    return;
                }
                if (name !== undefined && isPushCommand(name)) {
                    this.pushCommand(id, name, payload);
                    return;
                }
                if (name !== undefined && isWsSettingsCommand(name)) {
                    const channel = options.settings;
                    let reply: JsonObject;
                    if (channel === undefined) reply = failure('settings are not available');
                    else {
                        try {
                            reply = handleSettingsCommand(channel, name, payload);
                        } catch (error) {
                            report(error, `ws-command ${name}`);
                            reply = { ...errorReply('handler failed') };
                        }
                    }
                    this.send({ type: 'command-reply', id, reply });
                    return;
                }
                if (name !== undefined && isWsOnlyCommand(name)) {
                    let reply: JsonObject;
                    try {
                        reply = handleWsOnlyCommand(store, name, payload, { now, agentTurns: options.agentTurns });
                    } catch (error) {
                        report(error, `ws-command ${name}`);
                        reply = { ...errorReply('handler failed') };
                    }
                    this.send({ type: 'command-reply', id, reply });
                    return;
                }
                if (name !== undefined && isRepoCommand(name)) {
                    this.repoCommand(id, name, payload);
                    return;
                }
                if (name !== undefined && isGraftUiCommand(name)) {
                    this.graftCommand(id, name, payload);
                    return;
                }
                if (name !== undefined && isTerminalSearchCommand(name)) {
                    this.searchCommand(id, payload);
                    return;
                }
                if (name !== undefined && isPaneLifecycleCommand(name)) {
                    this.paneLifecycleCommand(id, name, payload);
                    return;
                }
                if (name !== undefined && isDesktopCommand(name)) {
                    this.desktopCommand(id, name, payload);
                    return;
                }
                if (name === GUI_DELETE_WORKSPACE_COMMAND) {
                    this.guiDeleteWorkspace(id, payload);
                    return;
                }
                if (name === WORKSPACE_CREATE_CANCEL_COMMAND) {
                    this.cancelWorkspaceCreate(id, payload);
                    return;
                }
            }

            // #375: `gesture` and `typed` say "the user did this", which a plugin never is. They are
            // dropped rather than refused so a plugin's navigation still runs, as an agent's.
            const decoded = decodeWireObject(
                this.commandSource === 'plugin' && isRecord(payload) && ('gesture' in payload || 'typed' in payload)
                    ? withoutUserMarks(payload)
                    : payload
            );

            // #372: `restart-old-terminals` ends every shell on an older terminal host, in every
            // workspace, so a paired device may not start one (the `remoteCommand` rule).
            if (decoded.ok && isRecord(payload) && payload['command'] === 'restart-old-terminals' && this.pairedDevice) {
                this.send({ type: 'command-reply', id, reply: failure('restart-old-terminals is owner-only') });
                return;
            }

            // #294: a WS `workspace-create` may name itself so it can be cancelled. Checked
            // before dispatch: a malformed or reused id is refused rather than silently made
            // uncancellable.
            let createRequestID: string | undefined;
            if (decoded.ok && isRecord(payload) && payload['command'] === 'workspace-create' && payload['request_id'] !== undefined) {
                const requested = text(payload['request_id']);
                if (requested === undefined || requested.length > MAX_CREATE_REQUEST_ID_LENGTH) {
                    this.send({ type: 'command-reply', id, reply: failure('request_id must be a short non-empty string') });
                    return;
                }
                if (this.cancellableCreates.has(requested)) {
                    this.send({ type: 'command-reply', id, reply: failure(`request id ${requested} is already in use`) });
                    return;
                }
                createRequestID = requested;
            }

            if (!decoded.ok) {
                // Deliberate divergence from the control socket's silent drop (PLAN.md
                // "deliberate fixes"): a WS command is an RPC and must always settle.
                this.send({ type: 'command-reply', id, reply: { ...errorReply(decoded.detail) } });
                return;
            }

            // socket-handlers.md §8.1.1: a paired device's `open` puts on the Mac only what its
            // file viewer could open. Checked first, then dispatched as any other command.
            if (decoded.message.command === 'open' && this.pairedDevice) {
                this.pairedOpen(id, decoded, decoded.message, isRecord(payload) ? payload : {});
                return;
            }
            // §8.2.1: and its `diff` runs git only in a folder of the workspace, never a secret one.
            if (decoded.message.command === 'diff' && this.pairedDevice) {
                this.pairedDiff(id, decoded, decoded.message);
                return;
            }

            this.dispatchDecoded(id, decoded, createRequestID);
        }

        /**
         * The decoded line's dispatch sequence (the message, then any dual-fire session start)
         * through the dispatcher; a fire-and-forget verb is acknowledged here.
         */
        private dispatchDecoded(id: string, decoded: WireDecodeSuccess, createRequestID: string | undefined): void {
            let answered = false;
            const batch: ControlDispatchItem[] = [];
            for (const item of dispatchSequence(decoded)) {
                const unmarked = item.kind === 'message' ? item.message : dualFireMessage(item.event, decoded.message);
                // docs/running-services.md §6 (phase 5): a paired device may stop what belongs to a
                // workspace or a deleted worktree, never what was started outside Kelpi. Only this
                // session knows it is one; the control socket never sets the mark.
                const wire = unmarked.command === 'running-stop' && this.pairedDevice ? { ...unmarked, paired: true } : unmarked;
                let handle: WsReplyHandle | null = null;
                if (item.reply && !answered) {
                    answered = true;
                    const requestID = createRequestID;
                    handle = new WsReplyHandle(this.transport, id, (h) => {
                        this.handles.delete(h);
                        if (requestID !== undefined && this.cancellableCreates.get(requestID) === h) {
                            this.cancellableCreates.delete(requestID);
                        }
                    }, this.originClientID);
                    this.handles.add(handle);
                    if (requestID !== undefined) this.cancellableCreates.set(requestID, handle);
                }
                if (dispatcher.dispatchBatch) { batch.push({ message: wire, reply: handle }); continue; }
                try {
                    dispatcher(wire, handle);
                } catch (error) {
                    report(error, `ws-command ${wire.command}`);
                    if (handle !== null && !handle.closed) {
                        handle.send({ ...errorReply('handler failed') });
                        handle.close();
                    }
                }
            }
            if (dispatcher.dispatchBatch) dispatcher.dispatchBatch(batch);

            // Fire-and-forget verbs get an acknowledgement so the client's promise settles.
            if (!answered) this.send({ type: 'command-reply', id, reply: { ok: true } });
        }

        /**
         * `open` from a paired device (socket-handlers.md §8.1.1): only a plain absolute path (or a
         * relative one, resolved against the caller's pane as the handler would), named by the
         * judging pane's session or inside its workspace's roots or its working directory, never a
         * secret, as named or after links, and a regular file; or the image viewer's copy of a
         * transcript's picture. Refused with `{ok: false, error, code}` in §15's codes. Allowed, it
         * is dispatched as sent with the path it resolved to, so the Mac opens the file that was
         * checked. Owner sessions, the control socket and a plugin's session never come here.
         */
        private pairedOpen(id: string, decoded: WireDecodeSuccess, message: OpenMessage, payload: Record<string, unknown>): void {
            const reply = (answer: JsonObject): void => this.send({ type: 'command-reply', id, reply: answer });
            const channel = options.transcripts;
            if (channel === undefined) {
                reply({ ok: false, error: 'opening files on this host is not available to a paired device', code: 'failed' });
                return;
            }
            const rawThread = payload['thread'];
            const thread = typeof rawThread === 'string' && rawThread !== '' ? rawThread : TRANSCRIPT_MAIN_THREAD;
            if (!isTranscriptThread(thread)) {
                reply({ ok: false, error: "open: thread must be 'main' or a subagent id", code: 'bad-request' });
                return;
            }
            const target = resolveOpenTarget(store.getState(), message.pane_id, message.path);
            if (target === null) {
                // Nowhere to open it: the handler drops it, as it does for every caller.
                this.dispatchDecoded(id, decoded, undefined);
                return;
            }
            channel.checkOpen({ workspaceID: target.workspaceID, paneID: target.judgePaneID, path: target.path, thread }).then(
                (checked) => {
                    if (!checked.ok) {
                        reply({ ok: false, error: checked.error, code: checked.code });
                        return;
                    }
                    // Gone while it was checked: a caller that went away changes nothing on the Mac.
                    if (this.disposed) return;
                    this.dispatchDecoded(id, { ...decoded, message: { ...message, path: checked.real } }, undefined);
                },
                (error: unknown) => {
                    report(error, 'ws-command open');
                    reply({ ok: false, error: toError(error).message, code: 'failed' });
                }
            );
        }

        /**
         * `diff` from a paired device (socket-handlers.md §8.2.1): the repository folder and any
         * scope inside the judging pane's workspace and never a secret, as named or after links
         * (`checkDiffTarget`). Allowed, it is dispatched with the real folder and the scope the
         * check settled on, so git runs where it was checked and shows nothing outside the
         * workspace. Owner sessions, the control socket and a plugin's session never come here.
         */
        private pairedDiff(id: string, decoded: WireDecodeSuccess, message: DiffMessage): void {
            const reply = (answer: JsonObject): void => this.send({ type: 'command-reply', id, reply: answer });
            const channel = options.transcripts;
            if (channel === undefined) {
                reply({ ok: false, error: 'diffs on this host are not available to a paired device', code: 'failed' });
                return;
            }
            const target = resolveDiffTarget(store.getState(), message.pane_id, message.repo_path, message.target_path);
            if (target === null) {
                // Nowhere to open it: the handler drops it, as it does for every caller.
                this.dispatchDecoded(id, decoded, undefined);
                return;
            }
            channel
                .checkDiff({
                    workspaceID: target.workspaceID,
                    paneID: target.judgePaneID,
                    repoPath: target.repoPath,
                    ...(target.targetPath !== undefined ? { targetPath: target.targetPath } : {})
                })
                .then(
                    (checked) => {
                        if (!checked.ok) {
                            reply({ ok: false, error: checked.error, code: checked.code });
                            return;
                        }
                        if (this.disposed) return;
                        const checkedMessage: DiffMessage = {
                            command: 'diff',
                            repo_path: checked.repoPath,
                            ...(checked.targetPath !== undefined ? { target_path: checked.targetPath } : {}),
                            ...(message.pane_id !== undefined ? { pane_id: message.pane_id } : {}),
                            ...(message.focus !== undefined ? { focus: message.focus } : {})
                        };
                        this.dispatchDecoded(id, { ...decoded, message: checkedMessage }, undefined);
                    },
                    (error: unknown) => {
                        report(error, 'ws-command diff');
                        reply({ ok: false, error: toError(error).message, code: 'failed' });
                    }
                );
        }

        /** #294: `workspace-create-cancel`, scoped to this session's own creates. */
        private cancelWorkspaceCreate(id: string, payload: Record<string, unknown>): void {
            const requestID = text(payload['request_id']);
            if (requestID === undefined) {
                this.send({ type: 'command-reply', id, reply: failure(`${WORKSPACE_CREATE_CANCEL_COMMAND} requires request_id`) });
                return;
            }
            const cancelled = this.cancellableCreates.get(requestID)?.abort() ?? false;
            this.send({ type: 'command-reply', id, reply: { ok: true, cancelled } });
        }

        // ── inspector repo verbs (M9) ───────────────────────────────────────────────

        /**
         * The five `repos.ts` verbs. Async (every one shells out to git), so the reply lands
         * through `command-reply` when the promise settles — the content verbs' shape.
         */
        private repoCommand(id: string, command: RepoCommand, payload: Record<string, unknown>): void {
            const channel = options.repos;
            if (channel === undefined) {
                this.send({ type: 'command-reply', id, reply: failure('repo commands are not available') });
                return;
            }
            // #294: `repo-prefetch` spends the owner's network and credentials on a background
            // fetch, so a paired device may not start one (the `remoteCommand` rule).
            if (isOwnerOnlyRepoCommand(command) && this.pairedDevice) {
                this.send({ type: 'command-reply', id, reply: failure(`${command} is owner-only`) });
                return;
            }
            void handleRepoCommand(channel, command, payload)
                .then((reply) => {
                    this.send({ type: 'command-reply', id, reply });
                })
                .catch((error: unknown) => {
                    report(error, `ws-command ${command}`);
                    this.send({ type: 'command-reply', id, reply: { ...errorReply('handler failed') } });
                });
        }

        // ── inspector graft verbs ───────────────────────────────────────────────────

        /**
         * `ws/graft.ts`'s five verbs. Async like the repo family (start/stop drive git and a
         * recursive watcher), so the reply lands through `command-reply` when it settles.
         */
        private graftCommand(id: string, command: GraftUiCommand, payload: Record<string, unknown>): void {
            const channel = options.graftUi;
            if (channel === undefined) {
                this.send({ type: 'command-reply', id, reply: failure('graft is not available') });
                return;
            }
            void handleGraftUiCommand(channel, command, payload)
                .then((reply) => {
                    this.send({ type: 'command-reply', id, reply });
                })
                .catch((error: unknown) => {
                    report(error, `ws-command ${command}`);
                    this.send({ type: 'command-reply', id, reply: { ...errorReply('handler failed') } });
                });
        }

        // ── terminal search ─────────────────────────────────────────────────────────

        /**
         * `terminal-search`. Async for the same reason the content verbs are: the buffer read
         * flushes `@xterm/headless`'s write queue first, so a needle typed a heartbeat after
         * the output it looks for still finds it.
         */
        private searchCommand(id: string, payload: Record<string, unknown>): void {
            const channel = options.search;
            if (channel === undefined) {
                this.send({ type: 'command-reply', id, reply: failure('terminal search is not available') });
                return;
            }
            void channel.run(payload).then(
                (reply) => {
                    this.send({ type: 'command-reply', id, reply });
                },
                (error: unknown) => {
                    report(error, 'ws-command terminal-search');
                    this.send({ type: 'command-reply', id, reply: { ...errorReply('handler failed') } });
                }
            );
        }

        // ── reopen / scratchpad / reveal ────────────────────────────────────────────

        private paneLifecycleCommand(
            id: string,
            command: PaneLifecycleCommand,
            payload: Record<string, unknown>
        ): void {
            const channel = options.panes;
            if (channel === undefined) {
                this.send({ type: 'command-reply', id, reply: failure(`${command} is not available`) });
                return;
            }
            let reply: JsonObject | Promise<JsonObject>;
            try {
                reply = channel.run(command, payload);
            } catch (error) {
                report(error, `ws-command ${command}`);
                reply = { ...errorReply('handler failed') };
            }
            if (!(reply instanceof Promise)) {
                this.send({ type: 'command-reply', id, reply });
                return;
            }
            // A new "same kind" tab or a duplicated tab asks the OS where its shells are first.
            reply.then(
                (settled) => {
                    this.send({ type: 'command-reply', id, reply: settled });
                },
                (error: unknown) => {
                    report(error, `ws-command ${command}`);
                    this.send({ type: 'command-reply', id, reply: { ...errorReply('handler failed') } });
                }
            );
        }

        /**
         * The desktop gestures (`ws/desktop.ts`): the ⌘O picker relay, ⌘-click path opening,
         * `$EDITOR` hosting and the control-socket rebind. Asynchronous — a shell probe and a
         * listener rebind both take longer than a message handler — so the reply settles when
         * the promise does, like the content verbs.
         */
        /**
         * §WS-156 / §APP-067 — the GUI's own workspace delete.
         *
         * It exists for one reason: the shipped app lets ⌘W on the last pane of the LAST
         * workspace reach zero workspaces (and land on "No workspace selected"), while
         * `kelpi workspace delete` refuses at one. The port had both routes on one verb, so the
         * GUI inherited the CLI's refusal and the empty state had no gesture that could reach it.
         *
         * Rather than put a flag on the wire — `allow_last` is not in wire-protocol.md §7's field
         * dictionary and must never be settable from the control socket — this is a WS-ONLY verb,
         * exactly like `rename-workspace` and for the same stated reason: a new CLI verb would be
         * a compatibility surface owed to the Swift CLI forever. It CONSTRUCTS the delete message
         * instead of decoding one, so `allow_last` can only ever come from a window.
         *
         * Everything after that is the existing handler: the same running-agents guard, the same
         * PTY teardown, the same reply.
         */
        private guiDeleteWorkspace(id: string, payload: Record<string, unknown>): void {
            const workspaceID = text(payload['workspace_id']) ?? text(payload['name']);
            if (workspaceID === undefined) {
                this.send({
                    type: 'command-reply',
                    id,
                    reply: failure(`${GUI_DELETE_WORKSPACE_COMMAND} requires workspace_id`)
                });
                return;
            }
            const worktreePaths = stringList(payload['worktree_paths']);
            const forcePaths = stringList(payload['force_worktree_paths']);
            const batchIDs = stringList(payload['batch_ids']);
            // docs/running-services.md §6: the deleted workspaces' own services (never anything
            // started outside Kelpi, which has no workspace), from any device (phase 5).
            const stopServices = payload['stop_services'] === true;
            const handle = new WsReplyHandle(this.transport, id, (h) => this.handles.delete(h), this.originClientID);
            this.handles.add(handle);
            try {
                dispatcher(
                    {
                        command: 'workspace-delete',
                        name: workspaceID,
                        force: payload['force'] === true,
                        allow_last: payload['allow_last'] === true,
                        // app-state-core.md §2.9: the delete dialog's "Delete nested workspaces
                        // too". Absent promotes them into the parent's slot.
                        ...(payload['cascade_children'] === true ? { cascade: true } : {}),
                        // The same worktree cleanup the wire verb takes (graft-git.md §8.7),
                        // present only when the window asked for it.
                        ...(worktreePaths !== undefined && worktreePaths.length > 0 ? { worktree_paths: worktreePaths } : {}),
                        ...(forcePaths !== undefined && forcePaths.length > 0 ? { force_worktree_paths: forcePaths } : {}),
                        ...(payload['prune_worktrees'] === true ? { prune_worktrees: true } : {}),
                        ...(payload['delete_branches'] === true ? { delete_branches: true } : {}),
                        ...(batchIDs !== undefined && batchIDs.length > 0 ? { batch_ids: batchIDs } : {}),
                        ...(stopServices ? { stop_services: true } : {})
                    },
                    handle
                );
            } catch (error) {
                report(error, `ws-command ${GUI_DELETE_WORKSPACE_COMMAND}`);
                if (!handle.closed) {
                    handle.send({ ...errorReply('handler failed') });
                    handle.close();
                }
            }
        }

        private desktopCommand(
            id: string,
            command: DesktopCommand,
            payload: Record<string, unknown>
        ): void {
            const channel = options.desktop;
            if (channel === undefined) {
                this.send({ type: 'command-reply', id, reply: failure(`${command} is not available`) });
                return;
            }
            const answeredAction = command === 'shell-action' ? payload['action'] : undefined;
            if (answeredAction === UPDATE_ACTION_SHELL_ACTION && !this.admitUpdateAction(id, payload)) return;
            const answerRequestID = isAnsweredShellAction(answeredAction)
                ? this.admitAnsweredRequest(id, answeredAction, payload)
                : undefined;
            if (answerRequestID === null) return;
            void channel.run(command, payload).then(
                (reply) => {
                    if (answerRequestID !== undefined && reply['ok'] !== true) {
                        pendingShellAnswers.delete(answerRequestID);
                    }
                    this.send({ type: 'command-reply', id, reply });
                },
                (error: unknown) => {
                    // The request never went out, so nothing will ever answer it.
                    if (answerRequestID !== undefined) pendingShellAnswers.delete(answerRequestID);
                    report(error, `ws-command ${command}`);
                    this.send({ type: 'command-reply', id, reply: { ...errorReply('handler failed') } });
                }
            );
        }

        /**
         * #283 / #288: the hub's half of an answered shell action (`choose-folder-dialog`,
         * `resolve-dropped-files`), before the channel broadcasts it.
         *
         * Returns the request id to track, `undefined` to let the channel refuse a malformed
         * request itself (nothing is recorded for it, so an invalid request can never evict a
         * valid one from the capped set), or null when the refusal is sent from here:
         *
         *   - a paired device may not ask (owner-only, like `remoteCommand`): the panel opens on
         *     the owner's desktop and its answer is a path on the owner's machine, and a drop's
         *     paths are the owner's files;
         *   - no shell able to answer is attached for the window (a browser, an older shell, or one
         *     whose status connection is down): refused now, so the page says so instead of
         *     waiting;
         *   - the id is already pending: refused rather than re-pointed, because re-pointing
         *     would hand the first asker's answer to whoever reused the id.
         *
         * Recorded BEFORE the broadcast goes out, so an answer can never outrun its bookkeeping;
         * a refusal from the channel, or a channel that throws, forgets it again.
         */
        private admitAnsweredRequest(
            id: string,
            action: AnsweredShellAction,
            payload: Record<string, unknown>
        ): string | null | undefined {
            const refuse = (error: string): null => {
                this.send({ type: 'command-reply', id, reply: failure(error) });
                return null;
            };
            if (this.pairedDevice) return refuse(`${action} is owner-only`);
            const requestID = text(payload['request_id']);
            const windowID = text(payload['window_id']);
            if (requestID === undefined || windowID === undefined || requestID.length > MAX_SHELL_ANSWER_REQUEST_ID_LENGTH) {
                return undefined;
            }
            if (!answeringShellAttached(windowID, action)) {
                return refuse(`no desktop window ${windowID} is connected ${NO_ANSWERING_SHELL[action]}`);
            }
            if (pendingShellAnswers.has(requestID)) {
                return refuse(`${action} request ${requestID} is already pending`);
            }
            pendingShellAnswers.set(requestID, { session: this, windowID, action, at: now() });
            sweepShellAnswers();
            return requestID;
        }

        /**
         * #286: whether a page's update-sheet button may go out, sending the refusal itself when
         * not. The answered actions' guards, minus the bookkeeping (nothing comes back to pair):
         * a paired device may not press it, since the flow downloads and installs on the owner's
         * desktop and restarts it; and a window with no shell declaring `update-surface` is
         * refused now, so the page can say so. A request without a window passes through to the
         * channel, which refuses it with the message a malformed request gets.
         */
        private admitUpdateAction(id: string, payload: Record<string, unknown>): boolean {
            const refuse = (error: string): false => {
                this.send({ type: 'command-reply', id, reply: failure(error) });
                return false;
            };
            if (this.pairedDevice) return refuse(`${UPDATE_ACTION_SHELL_ACTION} is owner-only`);
            const windowID = text(payload['window_id']);
            if (windowID !== undefined && !updateShellAttached(windowID)) {
                return refuse(`no desktop window ${windowID} is connected that can update Kelpi`);
            }
            return true;
        }

        // ── agent restart ───────────────────────────────────────────────────────────

        private agentCommand(id: string, payload: Record<string, unknown>): void {
            const channel = options.agents;
            if (channel === undefined) {
                this.send({ type: 'command-reply', id, reply: failure('agent restart is not available') });
                return;
            }
            const paneID = text(payload['pane_id']);
            if (paneID === undefined) {
                this.send({ type: 'command-reply', id, reply: failure('restart-pane-agent requires pane_id') });
                return;
            }
            let result: AgentRestartResult;
            try {
                result = channel.restart(paneID);
            } catch (error) {
                report(error, 'restart-pane-agent');
                result = { ok: false, error: 'handler failed' };
            }
            const reply: JsonObject = result.ok
                ? {
                      ok: true,
                      pane_id: result.paneID ?? paneID,
                      ...(result.workspaceID === undefined ? {} : { workspace_id: result.workspaceID }),
                      ...(result.agent === undefined ? {} : { agent: result.agent }),
                      ...(result.command === undefined ? {} : { command: result.command })
                  }
                : failure(result.error ?? 'restart failed');
            this.send({ type: 'command-reply', id, reply });
        }

        // ── transcripts (phone Chat) ────────────────────────────────────────────────

        /** Release this pane and thread's follow (if any) and return the new epoch. */
        private dropTranscriptSub(key: string): number {
            const handle = this.transcriptSubs.get(key);
            this.transcriptSubs.delete(key);
            try {
                handle?.close();
            } catch (error) {
                report(error, 'transcript-unfollow');
            }
            const epoch = (this.transcriptEpoch.get(key) ?? 0) + 1;
            this.transcriptEpoch.set(key, epoch);
            return epoch;
        }

        /**
         * The Chat verbs (CHAT-VIEW.md §3.2, socket-handlers.md §15). Asynchronous like the content
         * verbs, answering through `command-reply`; `transcript-appended` and `transcript-reset`
         * go only to this connection, and only while it follows that pane and thread.
         *
         * Refused to a plugin's session (§4 rule 2): a plugin view's commands run on an internal
         * session with a lease, and a transcript holds command output and secrets. Everything else
         * that reaches here authenticated with the owner's token or a live device's; the asset
         * credential never opens a WebSocket.
         */
        private transcriptCommand(id: string, command: TranscriptCommand, payload: Record<string, unknown>): void {
            const reply = (answer: JsonObject): void => this.send({ type: 'command-reply', id, reply: answer });
            const channel = options.transcripts;
            if (channel === undefined) {
                reply({ ok: false, error: 'transcripts are not available', code: 'failed' });
                return;
            }
            if (this.commandSource === 'plugin') {
                reply({ ok: false, error: 'transcripts are not available to plugins', code: 'not-allowed' });
                return;
            }
            const failed = (error: unknown): void => reply({ ok: false, error: toError(error).message, code: 'failed' });
            switch (command) {
                case 'transcript-window': {
                    const decoded = decodeTranscriptWindowRequest(payload);
                    if (!decoded.ok) {
                        reply({ ok: false, error: decoded.error, code: 'bad-request' });
                        return;
                    }
                    channel.window(decoded.value).then(reply, failed);
                    return;
                }
                case 'transcript-item': {
                    const decoded = decodeTranscriptItemRequest(payload);
                    if (!decoded.ok) {
                        reply({ ok: false, error: decoded.error, code: 'bad-request' });
                        return;
                    }
                    channel.item(decoded.value).then(reply, failed);
                    return;
                }
                case 'transcript-file': {
                    // Phone Chat T6: the viewer pane it opens is this connection's alone.
                    const decoded = decodeTranscriptFileRequest(payload);
                    if (!decoded.ok) {
                        reply({ ok: false, error: decoded.error, code: 'bad-request' });
                        return;
                    }
                    const owner = this.clientID;
                    channel.file(decoded.value, owner).then((answer) => {
                        // Gone while the file was checked: its viewer goes with it.
                        const opened = answer['viewer_pane'];
                        if (this.disposed && isRecord(opened) && typeof opened['pane_id'] === 'string') options.viewers?.close(opened['pane_id'], owner);
                        reply(answer);
                    }, failed);
                    return;
                }
                case 'transcript-unfollow': {
                    const decoded = decodeTranscriptUnfollowRequest(payload);
                    if (!decoded.ok) {
                        reply({ ok: false, error: decoded.error, code: 'bad-request' });
                        return;
                    }
                    this.dropTranscriptSub(`${decoded.value.paneID}\0${decoded.value.thread}`);
                    reply({ ok: true, pane_id: decoded.value.paneID, thread: decoded.value.thread });
                    return;
                }
                case 'transcript-follow': {
                    const decoded = decodeTranscriptFollowRequest(payload);
                    if (!decoded.ok) {
                        reply({ ok: false, error: decoded.error, code: 'bad-request' });
                        return;
                    }
                    const key = `${decoded.value.paneID}\0${decoded.value.thread}`;
                    // Following again replaces the old follow, so one pane never streams twice.
                    const epoch = this.dropTranscriptSub(key);
                    if (this.transcriptSubs.size >= TRANSCRIPT_WIRE_LIMITS.followsPerConnection) {
                        reply({ ok: false, error: `a connection follows at most ${TRANSCRIPT_WIRE_LIMITS.followsPerConnection} transcripts`, code: 'too-many' });
                        return;
                    }
                    const current = (): boolean => !this.disposed && this.transcriptEpoch.get(key) === epoch;
                    channel
                        .follow(decoded.value, {
                            reply: (answer) => {
                                // Superseded or closed while it started: say so; the handle goes below.
                                if (answer['ok'] === true && !current()) reply({ ok: false, error: 'the follow was cancelled', code: 'failed' });
                                else reply(answer);
                            },
                            event: (message) => {
                                if (!current()) return;
                                this.send(message);
                                if (message['type'] === TRANSCRIPT_RESET_MESSAGE) this.transcriptSubs.delete(key);
                            }
                        })
                        .then((handle) => {
                            if (handle === null) return;
                            if (!current()) {
                                handle.close();
                                return;
                            }
                            this.transcriptSubs.set(key, handle);
                        }, failed);
                    return;
                }
            }
        }

        // ── uploads (phone T9, socket-handlers.md §15.7a) ──────────────────────────

        /**
         * `upload-file`: a file from the phone's composer, written new in the temp folder
         * (`ws/upload.ts`). Never a plugin's session: a plugin view's commands run on an internal
         * session with a lease, and writing the person's files is not a view's to do. Matched
         * before the plugin operation hooks (`command` leaves it out of `supported`), so no hook
         * sees the bytes.
         */
        private uploadCommand(id: string, command: UploadCommand, payload: Record<string, unknown>): void {
            const reply = (answer: JsonObject): void => this.send({ type: 'command-reply', id, reply: answer });
            const channel = options.uploads;
            if (channel === undefined) {
                reply({ ok: false, error: 'uploads are not available', code: 'failed' });
                return;
            }
            if (this.commandSource === 'plugin') {
                reply({ ok: false, error: 'uploads are not available to plugins', code: 'not-allowed' });
                return;
            }
            channel.run(command, payload).then(reply, (error: unknown) => {
                report(error, `ws-command ${command}`);
                reply({ ok: false, error: toError(error).message, code: 'failed' });
            });
        }

        // ── viewer panes (phone Chat T6, CHAT-VIEW.md C5) ───────────────────────────

        /**
         * `viewer-seen` and `viewer-close`: a viewer pane this connection opened with
         * `transcript-file`. Any other id is a pane that does not exist, as it is to the content
         * and csv verbs (`viewerGuard`). Never a plugin's session.
         */
        private viewerCommand(id: string, command: ViewerCommand, payload: Record<string, unknown>): void {
            const reply = (answer: JsonObject): void => this.send({ type: 'command-reply', id, reply: answer });
            const viewers = options.viewers;
            if (viewers === undefined) {
                reply({ ok: false, error: 'file viewers are not available', code: 'failed' });
                return;
            }
            if (this.commandSource === 'plugin') {
                reply({ ok: false, error: 'file viewers are not available to plugins', code: 'not-allowed' });
                return;
            }
            const decoded = decodeViewerRequest(command, payload);
            if (!decoded.ok) {
                reply({ ok: false, error: decoded.error, code: 'bad-request' });
                return;
            }
            const { paneID } = decoded.value;
            if (command === 'viewer-close') {
                // Release this connection's subscriptions first, so nothing reads it after it went.
                if (viewers.ownerOf(paneID) === this.clientID) {
                    this.dropContentSub(paneID);
                    this.dropCsvSub(paneID);
                }
                reply({ ok: true, pane_id: paneID, closed: viewers.close(paneID, this.clientID) });
                return;
            }
            if (viewers.seen(paneID, this.clientID)) reply({ ok: true, pane_id: paneID });
            else reply({ ok: false, error: `viewer pane '${paneID}' is closed; open the file again`, code: 'closed' });
        }

        /**
         * A content or csv verb naming a viewer pane (C5): only its owner reaches it, and only to
         * read. Answers the refusal, or null to go on; a use by the owner counts as seen.
         */
        private viewerGuard(paneID: string, write: boolean): string | null {
            const owner = options.viewers?.ownerOf(paneID) ?? null;
            if (owner === null) return null;
            if (owner !== this.clientID || this.commandSource === 'plugin') return `no pane matches '${paneID}'`;
            options.viewers?.touch(paneID);
            return write ? VIEWER_READ_ONLY : null;
        }

        // ── content panes (M5) ──────────────────────────────────────────────────────

        private contentReply(id: string, reply: JsonObject): void {
            this.send({ type: 'command-reply', id, reply });
        }

        /**
         * The remote-access family (`ws/remote.ts`) — OWNER-ONLY. A session that authenticated
         * with a paired-device token must not read the registry, mint peers, or revoke the
         * hand that paired it; the device-token prefix is the classifier (a null credential is
         * the owner too: the shell's authenticated upgrade, or an anonymous local daemon).
         *
         * Nor may a plugin (#455). A plugin view's `executeCommand` runs in a session holding the
         * owner's credential (`internalCommand`), but who else may reach this Mac is the owner's
         * call alone: a plugin is trusted with the owner's panes, not with minting a device token
         * that outlives the plugin. The same rule as the transcript, upload and viewer verbs.
         */
        private remoteCommand(id: string, command: RemoteCommand, payload: Record<string, unknown>): void {
            const channel = options.remote;
            if (channel === undefined) {
                this.contentReply(id, failure('remote access is not available'));
                return;
            }
            if (this.credential !== null && this.credential.startsWith(DEVICE_TOKEN_PREFIX)) {
                this.contentReply(id, failure(`${command} is owner-only`));
                return;
            }
            if (this.commandSource === 'plugin') {
                this.contentReply(id, failure(`${command} is not available to plugins`));
                return;
            }
            const settle = (promise: Promise<unknown>): void => {
                promise.then(
                    (reply) => this.contentReply(id, reply as JsonObject),
                    (error: unknown) => this.contentReply(id, failure(toError(error).message))
                );
            };
            switch (command) {
                case 'remote-status':
                    settle(channel.status());
                    return;
                case 'remote-pair': {
                    const name = text(payload['name']);
                    if (name === undefined) {
                        this.contentReply(id, failure('remote-pair requires name'));
                        return;
                    }
                    settle(channel.pair(name, payload['tailnet'] === true));
                    return;
                }
                case 'remote-revoke': {
                    const target = text(payload['target']);
                    if (target === undefined) {
                        this.contentReply(id, failure('remote-revoke requires target'));
                        return;
                    }
                    settle(channel.revoke(target));
                    return;
                }
                case 'remote-delete': {
                    const target = text(payload['target']);
                    if (target === undefined) {
                        this.contentReply(id, failure('remote-delete requires target'));
                        return;
                    }
                    settle(channel.delete(target));
                    return;
                }
            }
        }

        /**
         * Phone push (`push/service.ts`). Open to paired devices: a phone is one, and the
         * subscription it registers is its own. The registration remembers this session's
         * `credentialFingerprint`, so revoking the device stops its pushes too.
         *
         *   push-subscribe    `endpoint`, `p256dh`, `auth`, `vapid_public_key`,
         *                     `vapid_private_key`, `host`, `visible?` → stored, and this
         *                     connection is the phone's (a `push-presence` report from it now
         *                     gates that phone's pushes)
         *   push-unsubscribe  `endpoint` → forgotten
         *   push-test         → a test notification to this connection's subscription, now
         */
        private pushCommand(id: string, command: PushCommand, payload: Record<string, unknown>): void {
            const channel = options.push;
            if (channel === undefined) {
                this.contentReply(id, failure('push notifications are not available'));
                return;
            }
            switch (command) {
                case 'push-subscribe': {
                    const fields = ['endpoint', 'p256dh', 'auth', 'vapid_public_key', 'vapid_private_key', 'host'] as const;
                    const missing = fields.find((field) => text(payload[field]) === undefined);
                    if (missing !== undefined) {
                        this.contentReply(id, failure(`push-subscribe requires ${missing}`));
                        return;
                    }
                    const endpoint = text(payload['endpoint']) ?? '';
                    try {
                        channel.subscribe(
                            {
                                endpoint,
                                p256dh: text(payload['p256dh']) ?? '',
                                auth: text(payload['auth']) ?? '',
                                vapidPublicKey: text(payload['vapid_public_key']) ?? '',
                                vapidPrivateKey: text(payload['vapid_private_key']) ?? '',
                                host: text(payload['host']) ?? ''
                            },
                            this.credential === null ? null : credentialFingerprint(this.credential)
                        );
                    } catch (error) {
                        this.contentReply(id, failure(toError(error).message));
                        return;
                    }
                    this.pushEndpoint = endpoint;
                    this.pushVisible = payload['visible'] !== false;
                    this.contentReply(id, { ok: true });
                    return;
                }
                case 'push-unsubscribe': {
                    const endpoint = text(payload['endpoint']);
                    if (endpoint === undefined) {
                        this.contentReply(id, failure('push-unsubscribe requires endpoint'));
                        return;
                    }
                    channel.unsubscribe(endpoint);
                    if (this.pushEndpoint === endpoint) this.pushEndpoint = null;
                    this.contentReply(id, { ok: true });
                    return;
                }
                case 'push-test': {
                    const endpoint = this.pushEndpoint;
                    if (endpoint === null) {
                        this.contentReply(id, failure('this connection has not registered for push'));
                        return;
                    }
                    channel.test(endpoint).then(
                        (result) =>
                            this.contentReply(
                                id,
                                result.ok ? { ok: true, status: result.status } : failure(result.status === 0 ? 'the push service could not be reached' : `the push service refused it (HTTP ${String(result.status)})`)
                            ),
                        (error: unknown) => this.contentReply(id, failure(toError(error).message))
                    );
                    return;
                }
            }
        }

        /**
         * The push subscription of a phone that is looking at Kelpi through this connection right
         * now, or null. Visible, alive, and registered: anything less and the phone needs a push.
         */
        watchingPushEndpoint(at: number): string | null {
            if (!this.ready || this.disposed || !this.pushVisible || this.pushEndpoint === null) return null;
            const silence = at - this.lastHeardAt;
            // Negative: the wall clock stepped back, and how long it has really been is unknown. Push.
            return silence < 0 || silence > PUSH_WATCH_SILENCE_MS ? null : this.pushEndpoint;
        }

        /** Has this connection, registered for `endpoint`, spoken since `at`? (`PUSH_RECHECK_MS`) */
        pushHeardSince(endpoint: string, at: number): boolean {
            return this.pushEndpoint === endpoint && this.lastHeardAt > at;
        }

        /** Release this pane's subscription (if any) and return the new epoch. */
        private dropContentSub(paneID: string): number {
            this.contentSubs.get(paneID)?.unsubscribe();
            this.contentSubs.delete(paneID);
            const epoch = (this.contentEpoch.get(paneID) ?? 0) + 1;
            this.contentEpoch.set(paneID, epoch);
            return epoch;
        }

        private contentCommand(id: string, command: ContentCommand, payload: Record<string, unknown>): void {
            const content = options.content;
            if (content === undefined) {
                this.contentReply(id, failure('content panes are not available'));
                return;
            }
            const paneID = text(payload['pane_id']);
            if (paneID === undefined) {
                this.contentReply(id, failure(`${command} requires pane_id`));
                return;
            }

            if (command === 'content-unsubscribe') {
                this.dropContentSub(paneID);
                this.contentReply(id, { ok: true, pane_id: paneID });
                return;
            }
            const refused = this.viewerGuard(paneID, command !== 'content-subscribe' && command !== 'diff-refresh');
            if (refused !== null) {
                this.contentReply(id, failure(refused));
                return;
            }

            const settle = (promise: Promise<ContentPaneState>): void => {
                promise.then(
                    (state) => {
                        this.contentReply(id, {
                            ok: true,
                            pane_id: paneID,
                            state: state as unknown as JsonObject
                        });
                    },
                    (error: unknown) => {
                        this.contentReply(id, failure(toError(error).message));
                    }
                );
            };

            switch (command) {
                case 'content-subscribe': {
                    // Re-subscribing replaces the old handle so a client that lost track of its
                    // subscription cannot end up with two event streams for one pane.
                    const epoch = this.dropContentSub(paneID);
                    content
                        .subscribe(paneID, (state) => {
                            this.send({
                                type: CONTENT_UPDATED_MESSAGE,
                                paneID,
                                state: state as unknown as JsonObject
                            });
                        })
                        .then(
                            (subscription) => {
                                // Voided while the load was in flight (closed, unsubscribed, or
                                // superseded by a newer subscribe): release it, answer honestly.
                                if (this.disposed || this.contentEpoch.get(paneID) !== epoch) {
                                    subscription.unsubscribe();
                                    this.contentReply(id, failure('subscription was cancelled'));
                                    return;
                                }
                                this.contentSubs.set(paneID, subscription);
                                this.contentReply(id, {
                                    ok: true,
                                    pane_id: paneID,
                                    state: subscription.state as unknown as JsonObject
                                });
                            },
                            (error: unknown) => {
                                this.contentReply(id, failure(toError(error).message));
                            }
                        );
                    return;
                }
                case 'markdown-set-mode': {
                    const mode = text(payload['mode']);
                    if (mode !== 'view' && mode !== 'edit') {
                        this.contentReply(id, failure("markdown-set-mode requires mode 'view' or 'edit'"));
                        return;
                    }
                    settle(content.setMode(paneID, mode));
                    return;
                }
                case 'content-set-text': {
                    const value = payload['text'];
                    if (typeof value !== 'string') {
                        this.contentReply(id, failure('content-set-text requires text'));
                        return;
                    }
                    settle(content.setText(paneID, value));
                    return;
                }
                case 'content-set-font-size': {
                    const size = count(payload['size']);
                    if (size === undefined) {
                        this.contentReply(id, failure('content-set-font-size requires size'));
                        return;
                    }
                    settle(content.setFontSize(paneID, size));
                    return;
                }
                case 'content-set-wrap': {
                    const wrap = payload['wrap'];
                    if (typeof wrap !== 'boolean') {
                        this.contentReply(id, failure('content-set-wrap requires wrap'));
                        return;
                    }
                    settle(content.setWrap(paneID, wrap));
                    return;
                }
                case 'diff-refresh':
                    settle(content.refresh(paneID));
                    return;
                default:
                    settle(content.save(paneID));
                    return;
            }
        }

        // ── csv panes (#324) ────────────────────────────────────────────────

        /** Release this pane's csv subscription (if any) and return the new epoch. */
        private dropCsvSub(paneID: string): number {
            this.csvSubs.get(paneID)?.unsubscribe();
            this.csvSubs.delete(paneID);
            const epoch = (this.csvEpoch.get(paneID) ?? 0) + 1;
            this.csvEpoch.set(paneID, epoch);
            return epoch;
        }

        /**
         * The `csv-*` verbs (`@kelpi/protocol` `csv.ts`, docs/csv-pane.md). Same shape as the
         * content verbs: matched before the wire decode, answered through `command-reply` when
         * the service settles. Every payload goes through the shared validators first, so the
         * WS hub and the plugin documents API refuse the same things with the same words.
         */
        private csvCommand(id: string, command: CsvCommand, payload: Record<string, unknown>): void {
            const csv = options.csv;
            if (csv === undefined) {
                this.contentReply(id, failure('csv panes are not available'));
                return;
            }
            const paneID = text(payload['pane_id']);
            if (paneID === undefined) {
                this.contentReply(id, failure(`${command} requires pane_id`));
                return;
            }
            const settle = <T>(promise: Promise<T>, key: string): void => {
                promise.then(
                    (value) => {
                        this.contentReply(id, { ok: true, pane_id: paneID, [key]: value as unknown as JsonObject });
                    },
                    (error: unknown) => {
                        this.contentReply(id, failure(toError(error).message));
                    }
                );
            };
            const reject = (error: string): void => {
                this.contentReply(id, failure(error));
            };
            if (command !== 'csv-unsubscribe') {
                const refused = this.viewerGuard(paneID, command === 'csv-edit' || command === 'csv-discard');
                if (refused !== null) {
                    reject(refused === VIEWER_READ_ONLY ? `CSV_READ_ONLY: ${refused}` : refused);
                    return;
                }
            }

            switch (command) {
                case 'csv-unsubscribe':
                    this.dropCsvSub(paneID);
                    this.contentReply(id, { ok: true, pane_id: paneID });
                    return;
                case 'csv-subscribe': {
                    // Re-subscribing replaces the old handle; a subscribe voided while the
                    // document was opening is released and answered as cancelled.
                    const epoch = this.dropCsvSub(paneID);
                    csv.subscribe(paneID, (state: CsvPaneState) => {
                        this.send({ type: CSV_UPDATED_MESSAGE, paneID, state: state as unknown as JsonObject });
                    }).then(
                        (subscription) => {
                            if (this.disposed || this.csvEpoch.get(paneID) !== epoch) {
                                subscription.unsubscribe();
                                this.contentReply(id, failure('subscription was cancelled'));
                                return;
                            }
                            this.csvSubs.set(paneID, subscription);
                            this.contentReply(id, { ok: true, pane_id: paneID, state: subscription.state as unknown as JsonObject });
                        },
                        (error: unknown) => {
                            this.contentReply(id, failure(toError(error).message));
                        }
                    );
                    return;
                }
                case 'csv-rows': {
                    const request = decodeCsvRowsRequest(payload);
                    if (!request.ok) { reject(request.error); return; }
                    settle(csv.rows(paneID, request.value), 'rows');
                    return;
                }
                case 'csv-edit': {
                    const generation = payload['generation'];
                    if (typeof generation !== 'string' || generation.length === 0) {
                        reject('CSV_INVALID: csv-edit requires generation');
                        return;
                    }
                    const ops = decodeCsvEditOps(payload['ops']);
                    if (!ops.ok) { reject(ops.error); return; }
                    settle(csv.edit(paneID, generation, ops.value), 'state');
                    return;
                }
                case 'csv-sort': {
                    const sort = decodeCsvSort(payload);
                    if (!sort.ok) { reject(sort.error); return; }
                    settle(csv.sort(paneID, sort.value.column, sort.value.direction), 'state');
                    return;
                }
                case 'csv-find': {
                    const query = decodeCsvFindQuery(payload['query']);
                    if (!query.ok) { reject(query.error); return; }
                    settle(csv.find(paneID, query.value), 'find');
                    return;
                }
                case 'csv-find-step': {
                    const step = decodeCsvFindStep(payload);
                    if (!step.ok) { reject(step.error); return; }
                    settle(csv.findStep(paneID, step.value.query, step.value.direction, step.value.from), 'step');
                    return;
                }
                case 'csv-set-header-row': {
                    const on = payload['on'];
                    if (typeof on !== 'boolean') {
                        reject('CSV_INVALID: csv-set-header-row requires on');
                        return;
                    }
                    settle(csv.setHeaderRow(paneID, on), 'state');
                    return;
                }
                case 'csv-discard':
                    settle(csv.discard(paneID), 'state');
                    return;
            }
        }

        // ── web-pane console subscriptions (M6) ─────────────────────────────

        /**
         * `web-console-subscribe` is the WS twin of `kelpi web console --follow`: the reply is
         * the same catch-up drain object, and every later line arrives as its own
         * `web-console-line` message. Both readers share one ring buffer per pane, so a drop
         * notice is delivered to whoever consumes it first (web-pane.md §9.3).
         */
        private webCommand(id: string, command: WebCommand, payload: Record<string, unknown>): void {
            const channel = options.webPanes;
            if (channel === undefined) {
                this.send({ type: 'command-reply', id, reply: failure('web panes are not available') });
                return;
            }
            const settle = (reply: JsonObject): void => {
                this.send({ type: 'command-reply', id, reply });
            };

            // #375: history is pane-less too, and the user's alone: a plugin (an agent's reach into
            // the daemon) can neither read it nor clear it.
            if (HISTORY_COMMANDS.has(command)) {
                settle(this.commandSource === 'plugin'
                    ? failure('browsing history is not available to plugins')
                    : historyCommand(channel, command, payload));
                return;
            }

            // §14 favourites are a global list, not a pane's: matched before the pane guard.
            if (FAVOURITE_COMMANDS.has(command)) {
                settle(favouritesCommand(channel, command, payload));
                return;
            }

            const paneID = text(payload['pane_id']);
            if (paneID === undefined) {
                this.send({
                    type: 'command-reply',
                    id,
                    reply: failure(`${command} requires pane_id`)
                });
                return;
            }

            if (
                command === 'web-find' ||
                command === 'web-zoom' ||
                command === 'web-cookie-set' ||
                command === 'web-tab-reorder' ||
                command === 'web-stop' ||
                command === 'web-focus-view' ||
                command === 'web-blur-view' ||
                command.startsWith('web-batch-')
            ) {
                void webPaneGuiCommand(channel, store, command, paneID, payload).then(settle, (error: unknown) => {
                    report(error, `ws-command ${command}`);
                    settle(failure('handler failed'));
                });
                return;
            }

            if (command === 'web-poster') {
                /*
                 * Issue #12 — straight through to the host, and deliberately NOT through the
                 * capture path beside it.
                 *
                 * `web-capture --mode screenshot` is the automation read: a PNG of the pinned
                 * off-screen viewport, spilled to a temp file above 1 MB. A poster is the pane's
                 * own on-screen pixels, must ride the reply (a client cannot open a temp file)
                 * and must come back before a menu has finished opening — three different
                 * answers, so a different verb with its own budget (§3.6).
                 */
                const tabID = text(payload['tab_id']);
                void channel
                    .call(
                        'poster',
                        { paneID, ...(tabID === undefined ? {} : { tabID }) },
                        { timeoutMs: HOST_TIMEOUT_POSTER_MS }
                    )
                    .then((reply) => {
                        this.send({
                            type: 'command-reply',
                            id,
                            reply: { ...reply, pane_id: paneID }
                        });
                    });
                return;
            }

            if (command === 'web-devtools') {
                // Straight through to the host — the daemon has no `webContents` to open dev
                // tools on, and the client already knows which tab it means (§16.5). `open`
                // absent means "toggle", which is what the chrome button does.
                const tabID = text(payload['tab_id']);
                void channel
                    .call('devtools', {
                        paneID,
                        ...(tabID === undefined ? {} : { tabID }),
                        ...(typeof payload['open'] === 'boolean' ? { open: payload['open'] } : {})
                    })
                    .then((reply) => {
                        this.send({
                            type: 'command-reply',
                            id,
                            reply: { ...reply, pane_id: paneID }
                        });
                    });
                return;
            }

            const drop = (): void => {
                this.consoleSubs.get(paneID)?.();
                this.consoleSubs.delete(paneID);
            };

            if (command === 'web-console-unsubscribe') {
                drop();
                this.send({ type: 'command-reply', id, reply: { ok: true, pane_id: paneID } });
                return;
            }

            // Re-subscribing replaces the old handle so a client that lost track of its
            // subscription cannot end up with two streams for one pane.
            drop();
            const since = count(payload['since']);
            const level = text(payload['level']);
            const drain = channel.console.drain(paneID, {
                ...(since !== undefined ? { since } : {}),
                ...(level !== undefined ? { level } : {}),
                ...(payload['clear'] === true ? { clear: true } : {})
            });
            const unsubscribe = channel.subscribeConsole(paneID, {
                push: (line) => {
                    this.send({ type: WEB_CONSOLE_LINE_MESSAGE, paneID, line });
                },
                end: () => {
                    drop();
                }
            });
            this.consoleSubs.set(paneID, unsubscribe);
            this.send({
                type: 'command-reply',
                id,
                reply: {
                    ok: true,
                    pane_id: paneID,
                    lines: drain.lines,
                    next_since: drain.next_since,
                    dropped: drain.dropped,
                    follow: true
                }
            });
        }

        // ── output ──────────────────────────────────────────────────────────────────

        send(message: JsonObject): void {
            if (this.disposed) return;
            try {
                this.transport.sendJson(message);
            } catch (error) {
                report(error, 'ws-send');
            }
        }

        /** Daemon shutdown: say goodbye, then release the connection's resources. */
        shutdown(): void {
            if (this.disposed) return;
            try {
                this.transport.close(1001, 'daemon shutting down');
            } catch (error) {
                report(error, 'ws-close');
            }
            this.close();
        }

        /** Suppression rule for pane notifications (agent-lifecycle.md §7.1/§7.4). */
        attends(workspaceID: string, paneID: string): boolean {
            if (!this.ready || !this.documentVisible) return false;
            // #472: a visible window the user switched away from is not being looked at. Only an
            // explicit `false` counts; a client that never reports focus keeps the old rule.
            if (this.windowFocused === false) return false;
            if (this.activeWorkspaceID !== workspaceID) return false;
            if (this.focusedPaneID !== paneID) return false;
            // workspace-feature.md §12: a pane in a background tab is not being looked at, whatever
            // this window last reported (a tab switch it has not reported yet).
            const workspace = workspaceByID(options.store.getState(), workspaceID);
            if (workspace !== null && !isPaneOnScreen(workspace, paneID)) return false;
            // An empty visibility set means the client never reported one; trust focus.
            return this.visiblePaneIDs.size === 0 || this.visiblePaneIDs.has(paneID);
        }
    }

    /**
     * Fan a reveal out to every attached client. Deliberately unfiltered here: `windowID`
     * scoping is the CLIENT's check (it knows which window it is running in), so a browser
     * that is not the named window ignores the message and the daemon needs no map of which
     * connection lives in which window.
     */
    function revealPane(message: JsonObject): void {
        if (closed) return;
        for (const session of sessions) {
            if (session.ready) session.send(message);
        }
    }

    /**
     * The pending entry `message` answers, or null when the answer must be dropped.
     *
     * Accepted only from the named window's own shell connection, declaring the action's
     * capability (`isAnsweringShellFor`): anyone attached heard the broadcast and could copy its
     * ids, so an answer from any other session is dropped, as is one for a request nobody is
     * waiting on (already settled, timed out, its asker gone), one naming a different window, and
     * one of the wrong kind (a folder answer for a drop's id, or the reverse). `actions` is every
     * kind the frame may answer, and the sender must declare the capability of the PENDING one.
     */
    function pendingAnswerFor(
        sender: SessionImpl,
        message: Record<string, unknown>,
        actions: readonly AnsweredShellAction[]
    ): { readonly requestID: string; readonly action: AnsweredShellAction } | null {
        if (closed) return null;
        sweepShellAnswers();
        const requestID = text(message['requestID']);
        if (requestID === undefined) return null;
        const entry = pendingShellAnswers.get(requestID);
        if (entry === undefined || !actions.includes(entry.action)) return null;
        if (!isAnsweringShellFor(sender, entry.windowID, entry.action)) return null;
        if (text(message['windowID']) !== entry.windowID) return null;
        return { requestID, action: entry.action };
    }

    /**
     * #283: `choose-folder-answer` from the shell → a `choose-folder-result` for the ONE session
     * that asked (see `pendingShellAnswers`, and `pendingAnswerFor` for who may answer).
     *
     * A path that is not a non-empty string is relayed as null, a cancel, rather than dropped,
     * because the shell has plainly closed its panel and the page should hear so now rather than
     * at the timeout.
     */
    function chooseFolderAnswer(sender: SessionImpl, message: Record<string, unknown>): void {
        const pending = pendingAnswerFor(sender, message, [CHOOSE_FOLDER_DIALOG_ACTION]);
        if (pending === null) return;
        const chosen = message['path'];
        settleShellAnswer(pending.requestID, {
            kind: CHOOSE_FOLDER_DIALOG_ACTION,
            path: typeof chosen === 'string' && chosen.length > 0 ? chosen : null
        });
    }

    /**
     * #288: `dropped-files-answer` from the shell → a `dropped-files-result` for the ONE session
     * that asked, under the same rules as a folder answer (`pendingAnswerFor`). The same frames
     * answer #382's `resolve-clipboard-files`, whose payload is identical; the capability checked
     * is the pending request's own, so a shell that can read drops but not the pasteboard cannot
     * answer a clipboard request.
     *
     * What is relayed is normalised rather than trusted field by field: only absolute paths
     * survive (`DOM.getFileInfo` returns nothing else for a file on disk, and the page types
     * whatever arrives), at most `MAX_DROPPED_FILES` of them, with a non-negative count of the
     * items that had none plus every entry dropped here. A malformed answer is still an answer, relayed as an empty one, so the
     * page hears now that nothing is coming.
     */
    function droppedFilesAnswer(sender: SessionImpl, message: Record<string, unknown>): void {
        const pending = pendingAnswerFor(sender, message, FILE_ANSWER_ACTIONS);
        if (pending === null || pending.action === CHOOSE_FOLDER_DIALOG_ACTION) return;
        const { requestID, action: kind } = pending;
        const raw = Array.isArray(message['paths']) ? (message['paths'] as unknown[]) : [];
        const paths = raw
            .filter((entry): entry is string => typeof entry === 'string' && entry.startsWith('/') && entry.length <= MAX_DROPPED_PATH_LENGTH)
            .slice(0, MAX_DROPPED_FILES);
        const reported = message['unresolved'];
        // Every entry this drops (not a path, not absolute, too long, past the cap) is counted
        // with the ones the shell could not resolve, so the page says how many were left out.
        const unresolved =
            (typeof reported === 'number' && Number.isInteger(reported) && reported > 0 ? reported : 0) +
            (raw.length - paths.length);
        const error = text(message['error']);
        settleShellAnswer(requestID, {
            kind,
            paths,
            unresolved,
            ...(error === undefined ? {} : { error: error.slice(0, MAX_DROPPED_ERROR_LENGTH) })
        });
    }

    /**
     * #286: `update-state` from a shell → the page in its window.
     *
     * Accepted only from the named window's own shell (`isShellDeclaring` with
     * `UPDATE_SURFACE_CAPABILITY`): any attached session could send the frame, and a page shown a
     * forged "Kelpi 9.9.9 is ready, Restart Now" would send a real `restart` back to the real
     * shell. The view is re-validated (`normalizeUpdateView`) rather than trusted field by field,
     * and a frame that fails is dropped rather than relayed as something else.
     *
     * The release notes are rendered HERE, with the markdown panes' renderer in its release-notes
     * mode (`renderReleaseNotes`: raw HTML escaped, no images, http(s) links only), and
     * whatever `notesHTML` the sender put on the frame is discarded. Fanned out like a reveal, to
     * owner sessions only (a paired phone has no Kelpi window to draw it in), and the page filters
     * on `windowID` for itself. Nothing is remembered: the flow's state is the shell's, and a page
     * that attaches later is shown it the next time the user asks.
     */
    function updateStateReport(sender: SessionImpl, message: Record<string, unknown>): void {
        if (closed) return;
        const windowID = text(message['windowID']);
        if (windowID === undefined || !isShellDeclaring(sender, windowID, UPDATE_SURFACE_CAPABILITY)) return;
        const seq = updateSeq(message['seq']);
        const view = normalizeUpdateView(message['view']);
        if (seq === undefined || view === null || typeof message['reveal'] !== 'boolean') return;
        let notesHTML: string | undefined;
        if (view.notes !== undefined) {
            try {
                notesHTML = renderReleaseNotes(view.notes);
            } catch (error) {
                // The page falls back to the notes as plain text.
                report(error, 'update-state notes');
            }
        }
        const relayed: JsonObject = {
            type: WS_UPDATE_STATE_MESSAGE,
            windowID,
            seq,
            reveal: message['reveal'],
            // The shell moved this state to a native dialog; the page closes its sheet.
            ...(message['hide'] === true ? { hide: true } : {}),
            view: view as unknown as JsonObject,
            ...(notesHTML === undefined ? {} : { notesHTML })
        };
        for (const session of sessions) {
            if (session !== sender && session.ready && !session.pairedDevice) session.send(relayed);
        }
    }

    /**
     * §SET-200 / §SET-201: `hotkey-status` from the shell → every client, and remembered.
     *
     * The daemon does not interpret it — it registers nothing itself and has no opinion about
     * accelerators. It is the only party every window shares, so it is where the last outcome
     * is kept so a window that attaches later can still be told (see the replay in `hello`).
     * A malformed report is dropped rather than stored: a remembered bad frame would be
     * re-sent to every future client.
     */
    function hotkeyStatusReport(message: Record<string, unknown>): void {
        if (typeof message['ok'] !== 'boolean') return;
        const source = text(message['source']);
        const relayed: JsonObject = {
            type: WS_HOTKEY_STATUS_MESSAGE,
            accelerator: text(message['accelerator']) ?? null,
            configString: text(message['configString']) ?? null,
            ok: message['ok'],
            error: text(message['error']) ?? null,
            source: source === 'launch' || source === 'settings' ? source : 'settings'
        };
        lastHotkeyStatus = relayed;
        revealPane(relayed);
    }

    /**
     * §AGNT-056: `shell-activation` from a shell → every client, and NOT remembered.
     *
     * The daemon has no opinion about activation either — it is a routing hint about a window,
     * like `reveal-request`, and it is relayed with its `windowID` intact so the client running
     * in that window is the one that acts on it. Nothing is stored: unlike the hotkey outcome
     * (a durable fact about the machine), this describes a moment, and replaying "window W lost
     * focus" into a client that attaches an hour later would suspend timers on a false premise.
     *
     * A malformed report is dropped rather than defaulted: guessing `active: true` here would
     * silently re-arm every client's dwell clear on a frame nobody understood.
     */
    function shellActivationReport(message: Record<string, unknown>): void {
        if (typeof message['active'] !== 'boolean') return;
        const windowID = text(message['windowID']);
        revealPane({
            type: WS_SHELL_ACTIVATION_MESSAGE,
            active: message['active'],
            ...(windowID === undefined ? {} : { windowID })
        });
    }

    /**
     * §WS-151: `workspace-selection` from a client → every attached party, and NOT remembered.
     *
     * `shell-activation` with the arrow reversed, and the daemon has exactly as little opinion
     * about it: a workspace multi-selection is the sidebar's own client-local state, and this is
     * a routing hint so the shell that owns that window's menu bar can grey (or un-grey) File ▸
     * Deselect All Workspaces. Nothing is stored — a client that has said nothing has nothing
     * selected, which is the state a freshly built menu is already in.
     *
     * A malformed or negative count is dropped rather than defaulted: guessing 0 would silently
     * grey a row over a frame nobody understood, and guessing 1 would un-grey one.
     */
    function workspaceSelectionReport(message: Record<string, unknown>): void {
        const selected = message['selected'];
        if (typeof selected !== 'number' || !Number.isFinite(selected) || selected < 0) return;
        const windowID = text(message['windowID']);
        revealPane({
            type: WS_WORKSPACE_SELECTION_MESSAGE,
            selected: Math.floor(selected),
            ...(windowID === undefined ? {} : { windowID })
        });
    }

    /**
     * The root arrangement's `window-chrome` report → every attached party, and NOT remembered.
     *
     * `workspace-selection` again, one field different: the page's toolbar is hidden (or shown),
     * so the shell that owns the window can hide the macOS traffic lights that would otherwise sit
     * over the first pane's header. The daemon has no opinion about the arrangement, which is
     * client-local, and replays nothing: the shell shows the buttons whenever its page navigates,
     * and the page re-reports on every connect. A non-boolean is dropped rather than guessed.
     */
    function windowChromeReport(message: Record<string, unknown>): void {
        const hidden = message['titleBarHidden'];
        if (typeof hidden !== 'boolean') return;
        // A windowID that is present but unusable is dropped rather than read as "every shell":
        // it would hide the traffic lights in windows whose toolbars are showing.
        const rawWindowID = message['windowID'];
        if (rawWindowID !== undefined && (typeof rawWindowID !== 'string' || rawWindowID.length === 0)) return;
        const windowID = text(rawWindowID);
        revealPane({
            type: WS_WINDOW_CHROME_MESSAGE,
            titleBarHidden: hidden,
            ...(windowID === undefined ? {} : { windowID })
        });
    }

    /**
     * The window's `window-tabs` report → every attached party, and NOT remembered: `window-chrome`
     * again, with the tab count of the workspace the window draws, so its shell can grey the tab
     * rows and leave a web page the tab chords the window would not use. Dropped, not guessed,
     * when the count is not a whole number or the window id is unusable.
     */
    function windowTabsReport(message: Record<string, unknown>): void {
        const tabs = message['tabs'];
        if (typeof tabs !== 'number' || !Number.isInteger(tabs) || tabs < 0) return;
        const rawWindowID = message['windowID'];
        if (rawWindowID !== undefined && (typeof rawWindowID !== 'string' || rawWindowID.length === 0)) return;
        const windowID = text(rawWindowID);
        revealPane({
            type: WS_WINDOW_TABS_MESSAGE,
            tabs,
            ...(windowID === undefined ? {} : { windowID })
        });
    }

    const unsubscribe = store.subscribe((events) => {
        if (closed || events.length === 0) return;
        seq += 1;
        const message: JsonObject = { type: 'delta', seq, events: serializeDomainEvents(events) };
        for (const session of sessions) {
            if (session.ready) session.send(message);
        }
    });

    return {
        executeCommand(payload, context, signal) {
            if (closed || signal.aborted) return Promise.reject(new Error('command cancelled'));
            return new Promise<JsonObject>((resolve, reject) => {
                let settled = false;
                const finish = (reply?: JsonObject, error?: Error): void => {
                    if (settled) return;
                    settled = true; clearTimeout(timer); signal.removeEventListener('abort', abort);
                    // Defer close: synchronous handlers may still be adding their reply handle.
                    queueMicrotask(() => session.close());
                    if (error) reject(error); else resolve(reply!);
                };
                const abort = (): void => finish(undefined, new Error('command cancelled'));
                const timer = setTimeout(() => finish(undefined, new Error('plugin operation timed out')), 25_000);
                const session = new SessionImpl({
                    sendJson(message) { if (message['type'] === 'command-reply') finish(message['reply'] as JsonObject); },
                    close() { finish(undefined, new Error('command session closed')); }
                }, undefined, true);
                signal.addEventListener('abort', abort, { once: true });
                try { session.internalCommand(payload, context); } catch (error) { finish(undefined, toError(error)); }
            });
        },
        createSession(transport, panes, sessionOptions) {
            const session = new SessionImpl(transport, panes, sessionOptions?.authenticated === true);
            if (closed) {
                transport.close(WS_CLOSE_CODES.serverError, 'shutting down');
                // Disposes the handshake deadline too: a session nobody registered must not
                // keep a timer alive waiting for a hello it will never accept.
                session.close();
                return session;
            }
            sessions.add(session);
            return session;
        },
        broadcast(event, broadcastOptions) {
            if (closed) return;
            const type = typeof event['type'] === 'string' ? (event['type'] as string) : 'notification';
            const message = { ...event, type } as JsonObject;
            options.plugins?.observe?.(message);
            // A muted workspace's notification / attention-request is for plugins only: no
            // window session hears it, so no banner, sound, bounce or title flash (§7.6). Scoped
            // to those two types, so an unrelated broadcast that ever carries `muted` still flows.
            if ((type === 'notification' || type === 'attention-request') && message['muted'] === true) return;
            const workspaceID = typeof event['workspaceID'] === 'string' ? (event['workspaceID'] as string) : undefined;
            const paneID = typeof event['paneID'] === 'string' ? (event['paneID'] as string) : undefined;
            const suppressible = type === 'notification' && workspaceID !== undefined && paneID !== undefined;
            // The same notification, pushed to every phone that is not looking at Kelpi (a
            // phone that is gets it over its socket below, like any client).
            if (suppressible && options.push !== undefined) {
                const push = options.push;
                const at = now();
                const watching = new Map<string, SessionImpl[]>();
                for (const session of sessions) {
                    const endpoint = session.watchingPushEndpoint(at);
                    if (endpoint !== null) watching.set(endpoint, [...(watching.get(endpoint) ?? []), session]);
                }
                const field = (key: string): string => (typeof event[key] === 'string' ? (event[key] as string) : '');
                const banner: PushNotice = { kind: field('kind'), title: field('title'), body: field('body'), dedupeKey: field('dedupeKey'), paneID, workspaceID };
                // An agent's notification is pushed in its own words: the workspace's name, and
                // what the agent wants (`push/words.ts`). Built once, here, so the late look below
                // re-sends the same words, and a workspace renamed or deleted since cannot change
                // or stop it; one already gone keeps the event's title. The tag is the banner's.
                let notice = banner;
                const facts = broadcastOptions?.push;
                if (facts !== undefined) {
                    try {
                        notice = { ...banner, ...pushWords(banner, facts, options.store.getState()) };
                    } catch (error) {
                        report(error, 'push words');
                    }
                }
                const tag = notice.dedupeKey.length > 0 ? notice.dedupeKey : `kelpi-${paneID}`;
                const seq = (pushNoticeSeq += 1);
                latestPushNotice.set(tag, seq);
                push.deliver(notice, new Set(watching.keys())).catch((error: unknown) => report(error, 'push'));
                if (watching.size > 0) {
                    const timer = setTimeout(() => {
                        pushRechecks.delete(timer);
                        // A newer notification for the pane has gone out (or has its own look coming): this one would replace it with older news.
                        if (closed || latestPushNotice.get(tag) !== seq) return;
                        // Its connections then, and any it has opened since (a reload).
                        const missed = new Set(
                            [...watching].filter(([endpoint, then]) => ![...then, ...sessions].some((session) => session.pushHeardSince(endpoint, at))).map(([endpoint]) => endpoint)
                        );
                        if (missed.size > 0) push.deliver(notice, new Set(), missed).catch((error: unknown) => report(error, 'push'));
                    }, PUSH_RECHECK_MS);
                    timer.unref?.();
                    pushRechecks.add(timer);
                }
            }
            for (const session of sessions) {
                if (!session.ready) continue;
                if (suppressible && session.attends(workspaceID, paneID)) continue;
                session.send(message);
            }
        },
        sendToClient(clientID, message) {
            if (closed) return false;
            for (const session of sessions) {
                if (session.clientID !== clientID) continue;
                // A closed session has already left the set; one mid-handshake cannot take frames.
                if (!session.ready) return false;
                session.send(message);
                return true;
            }
            return false;
        },
        revalidateSessions() {
            const validate = options.validateToken;
            if (closed || validate === undefined) return 0;
            let cut = 0;
            // Snapshot first: a cut session deletes itself from the live set mid-iteration.
            for (const session of [...sessions]) {
                if (!session.revalidate(validate)) cut += 1;
            }
            return cut;
        },
        get sessions() {
            return [...sessions];
        },
        get seq() {
            return seq;
        },
        presence() {
            let visibleClients = 0;
            for (const session of sessions) {
                if (session.ready && session.documentVisible) visibleClients += 1;
            }
            return { clients: sessions.size, visibleClients, anyVisible: visibleClients > 0 };
        },
        isPaneAttended(workspaceID, paneID) {
            for (const session of sessions) {
                if (session.attends(workspaceID, paneID)) return true;
            }
            return false;
        },
        close() {
            if (closed) return;
            closed = true;
            for (const timer of pushRechecks) clearTimeout(timer);
            pushRechecks.clear();
            unsubscribe();
            for (const session of [...sessions]) session.shutdown();
            sessions.clear();
            cancelSizeRelease();
        }
    };
}
