/**
 * Command RPC over the sync socket (WP3.1).
 *
 * A client `command` message carries a minted id and a **control-protocol request object** —
 * the exact same `{"command": …}` payload the `kelpi` CLI writes to `/tmp/kelpi.sock`. The daemon
 * decodes it through `decodeWireObject` and dispatches it into the same handler table
 * (`daemon/src/ws/sync.ts` → `boot/dispatch.ts`), so the UI cannot drift from the CLI: if a
 * verb is not in `@kelpi/protocol`'s `WIRE_COMMANDS`, it does not exist here either.
 *
 * Every command settles. Allowlisted verbs answer with the handler's reply; fire-and-forget
 * verbs (`pane-move`, `layout-*`, `workspace-profile`, the agent events) get a synthesized
 * `{ok:true}` from the daemon, and a malformed request comes back as `{ok:false,error}`
 * instead of the control socket's silent drop. A dropped connection rejects everything still
 * in flight rather than leaving the UI spinning. A command that settles before it reached the
 * wire (it timed out, or the connection dropped, while it sat in the connection's handshake
 * queue) is withdrawn from that queue: a caller told it failed never has it run later.
 *
 * Field names are the wire's snake_case ones; the helpers below are the only place the UI
 * should have to know that.
 *
 * Three verbs the UI needs are **WS-only** (`toggleZoom`, `setGroupCollapsed`,
 * `renameWorkspace`): they are direct-manipulation gestures the CLI has no way to send, so
 * WP3.6 added them to the daemon's WS command dispatch rather than to `WIRE_COMMANDS` — a new
 * CLI verb would be a compatibility surface owed to the Swift CLI forever. They are documented
 * where they are declared, at the bottom of the class. The M5 content-pane family
 * (`content-subscribe` … `markdown-save`) is WS-only for the same reason and additionally
 * **asynchronous** daemon-side — reading a file or running `git diff` cannot answer inside the
 * message handler — so those replies arrive when the daemon's promise settles, which changes
 * nothing here: every command already settles through `command-reply`.
 *
 * Still unwired for want of any daemon action name: reopen-closed-pane. (Pane status override
 * landed in M8 wave 6 as `clear-pane-status`/`restart-pane-agent` — see the bottom of the
 * class.) `raw()` is deliberately public so a new verb can be sent the moment the daemon grows
 * it, without a new client release.
 */

import type {
    DropZone,
    GroupSortKey,
    JsonObject,
    JsonValue,
    LabelOp,
    MoveDirection,
    NamedKey,
    PredefinedLayout,
    SplitDirection,
    SyncAction,
    WorkspaceColor,
    WsClientMessage,
    WsVisibilityReportMessage
} from '@kelpi/protocol';
import {
    CHOOSE_FOLDER_DIALOG_ACTION,
    type RESOLVE_CLIPBOARD_FILES_ACTION,
    type RESOLVE_DROPPED_FILES_ACTION,
    type UPDATE_ACTION_SHELL_ACTION,
    type UpdateUserAction
} from '@kelpi/protocol';

import type { ConnectionStatus, KelpiConnection } from './socket';

export type CommandReply = JsonObject;

/**
 * The mode `markdown-set-mode` accepts. Restated (not imported from `content/`) so the
 * transport layer keeps its one-way dependency: features import the connection, never the
 * reverse.
 */
export type ContentPaneMode = 'view' | 'edit';

export class CommandError extends Error {
    constructor(
        message: string,
        readonly reply?: CommandReply | undefined
    ) {
        super(message);
        this.name = 'CommandError';
    }
}

export class CommandTimeoutError extends CommandError {
    constructor(command: string, timeoutMs: number) {
        super(`command '${command}' timed out after ${timeoutMs}ms`);
        this.name = 'CommandTimeoutError';
    }
}

export class CommandDisconnectedError extends CommandError {
    constructor(command: string) {
        super(`connection lost before '${command}' was answered`);
        this.name = 'CommandDisconnectedError';
    }
}

export function isOkReply(reply: CommandReply): boolean {
    return reply['ok'] === true;
}

export function replyError(reply: CommandReply): string {
    const error = reply['error'];
    return typeof error === 'string' && error.length > 0 ? error : 'command failed';
}

/** `{ok:true,…}` through, `{ok:false,error}` thrown — for call sites that prefer try/catch. */
export function unwrapReply(reply: CommandReply): CommandReply {
    if (isOkReply(reply)) return reply;
    throw new CommandError(replyError(reply), reply);
}

/** Reads a string field off a reply (`pane_id`, `workspace_id`, …). */
export function replyText(reply: CommandReply, key: string): string | undefined {
    const value = reply[key];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Reads a finite number field off a reply (`active_agents`, `total`, …). */
export function replyNumber(reply: CommandReply, key: string): number | undefined {
    const value = reply[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Where a terminal-search reply says the selected match is.
 *
 * `linesFromBottom` rather than an absolute buffer line, deliberately: the daemon's headless
 * emulator keeps 10 000 lines, ghostty-web bounds its scrollback in BYTES, and a fresh client
 * replays a possibly-capped snapshot — so the two buffers agree on where the BOTTOM is and on
 * nothing else. `null` when nothing is selected yet (the `-/N` state).
 */
export interface TerminalSearchMatch {
    readonly linesFromBottom: number;
    readonly col: number;
    readonly length: number;
    /**
     * The match's absolute buffer line, as the daemon numbers it, or null when the reply did not
     * state one.
     *
     * Nothing in the client scrolls by it - `linesFromBottom` is the coordinate that survives two
     * buffers of different depths, which is the whole point of the field above. It is carried
     * because `TerminalSearch` states it (`plugin-sdk/domain.d.ts`) and a `pane.search` presenter
     * is handed the same match shape, and it is nullable because a reply without it is a reply
     * this client can still act on.
     */
    readonly line: number | null;
}

export function replySearchMatch(reply: CommandReply): TerminalSearchMatch | null {
    const raw = reply['match'];
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const record = raw as Record<string, unknown>;
    const linesFromBottom = record['lines_from_bottom'];
    const col = record['col'];
    const length = record['length'];
    if (typeof linesFromBottom !== 'number' || typeof col !== 'number' || typeof length !== 'number') {
        return null;
    }
    const line = record['line'];
    return { linesFromBottom, col, length, line: typeof line === 'number' ? line : null };
}

// ── payload construction ────────────────────────────────────────────────────────────

type WireFields = Record<string, JsonValue | undefined>;

/**
 * #327: where a click in a pane scrolled into history was: how many lines above the live bottom
 * the viewport is, and the shown rows above, at and below the clicked one as fingerprints
 * (`terminal/renderer.ts` `cellsFingerprint`), which the daemon finds its own copy of the row by;
 * `null` for a neighbour past the end of this engine's buffer. `rowText` is absent on an engine
 * that cannot read its rows.
 */
export interface TerminalHistoryAt {
    readonly scrollOffset: number;
    readonly rowText?: readonly (string | null)[] | undefined;
}

/**
 * #327: an answer to a question asked from history, from a daemon that did not understand the
 * question. Such a daemon (an older paired machine, #328) ignores `scroll_offset` and reads its
 * live screen's row, so whatever it answers is about a different line; a daemon that understood
 * echoes `scroll_offset` back. Its answer is to be taken as no answer.
 */
export function replyIgnoredHistory(reply: CommandReply, history: TerminalHistoryAt | undefined): boolean {
    if (history === undefined || history.scrollOffset <= 0 || reply['ok'] !== true) return false;
    return typeof reply['scroll_offset'] !== 'number';
}

/** The cell of `open-terminal-target` / `probe-terminal-target`, with #327's history fields. */
function terminalTargetFields(input: { paneID: string; row: number; col: number; history?: TerminalHistoryAt | undefined }): WireFields {
    const history = input.history !== undefined && input.history.scrollOffset > 0 ? input.history : undefined;
    return {
        pane_id: input.paneID,
        row: input.row,
        col: input.col,
        scroll_offset: history?.scrollOffset,
        row_text: history?.rowText === undefined ? undefined : [...history.rowText]
    };
}

/** Absent fields are OMITTED, never sent as null: `null` decodes as absent anyway (§2.2). */
export function wirePayload(command: string, fields: WireFields = {}): JsonObject {
    const payload: Record<string, JsonValue> = { command };
    for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined) payload[key] = value;
    }
    return payload as JsonObject;
}

// ── options ─────────────────────────────────────────────────────────────────────────

export interface CommandClientOptions {
    /** Default per-command deadline. */
    readonly timeoutMs?: number | undefined;
    readonly newID?: (() => string) | undefined;
}

export interface SendOptions {
    readonly timeoutMs?: number | undefined;
    /**
     * #294: the command's interim `command-progress` frames (only `workspace-create --worktree`
     * sends any today). Each one also re-arms the deadline, so `timeoutMs` bounds SILENCE.
     */
    readonly onProgress?: ((progress: JsonObject) => void) | undefined;
}

export const DEFAULT_COMMAND_TIMEOUT_MS = 15_000;
/** A worktree create shells out to `git fetch`; a slow network is not a failure. */
export const WORKTREE_COMMAND_TIMEOUT_MS = 120_000;
/** Ending an old terminal host and typing its agents' resumes takes seconds, not milliseconds. */
export const RESTART_OLD_TERMINALS_TIMEOUT_MS = 60_000;
/** A stop scans, signals, waits up to 5 s and may wait for Docker's own stop timeout. */
export const RUNNING_STOP_TIMEOUT_MS = 60_000;
/**
 * A delete that removes worktrees replies after git has deleted every file in them, and a
 * checkout with a `node_modules` is a lot of files (graft-git.md §8.7).
 */
export const WORKTREE_REMOVE_TIMEOUT_MS = 300_000;

/** The shared pane-addressing triple (`PaneTargetScope`, wire §5.7). */
export interface PaneScope {
    /** The calling pane (`KELPI_PANE_ID` equivalent); must be a canonical UUID. */
    readonly paneID?: string | undefined;
    /** A pane label or UUID. UUIDs resolve globally; labels need a workspace scope. */
    readonly target?: string | undefined;
    /** Workspace name-or-id, scoping a label lookup. */
    readonly workspace?: string | undefined;
}

function scopeFields(scope: PaneScope): WireFields {
    return { pane_id: scope.paneID, target: scope.target, workspace: scope.workspace };
}

let fallbackCounter = 0;

function defaultNewID(): string {
    const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
    fallbackCounter += 1;
    return `cmd-${Date.now().toString(36)}-${fallbackCounter}`;
}

interface PendingCommand {
    readonly command: string;
    /** The frame as handed to `send`: withdrawn from the queue if the command settles unsent. */
    readonly frame: WsClientMessage;
    readonly resolve: (reply: CommandReply) => void;
    readonly reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout> | null;
    /** #294: the command's `command-progress` frames, while it is in flight. */
    readonly onProgress?: ((progress: JsonObject) => void) | undefined;
    /** Re-arms the deadline: a command still reporting progress is not a stuck one. */
    readonly rearm: () => void;
}

interface ReportedFocus {
    readonly workspaceID: string;
    readonly paneID: string | null;
}

interface ReportedVisibility {
    readonly workspaceID: string;
    readonly visiblePaneIDs: readonly string[];
    readonly documentVisible: boolean;
}

function visibilityFrame(visibility: ReportedVisibility): WsVisibilityReportMessage {
    return {
        type: 'visibility-report',
        workspaceID: visibility.workspaceID,
        visiblePaneIDs: [...visibility.visiblePaneIDs],
        documentVisible: visibility.documentVisible
    };
}

/** Recheck local state synchronously after every asynchronous preparation has finished. */
type CloseValidation = () => void;
type CloseGuard = (payload: JsonObject) => Promise<void | CloseValidation> | void;

// ── client ──────────────────────────────────────────────────────────────────────────

export class CommandClient {
    private readonly closeGuards = new Set<CloseGuard>();
    registerCloseGuard(guard: CloseGuard): () => void {
        this.closeGuards.add(guard); return () => this.closeGuards.delete(guard);
    }
    private readonly pending = new Map<string, PendingCommand>();
    private readonly unsubscribers: (() => void)[] = [];
    private readonly newID: () => string;
    private readonly timeoutMs: number;
    private lastFocus: ReportedFocus | null = null;
    private lastVisibility: ReportedVisibility | null = null;
    /** #472: the window focus last reported (`reportWindowFocus`); undefined = none. */
    private windowFocused: boolean | undefined = undefined;
    private disposed = false;

    constructor(
        private readonly connection: KelpiConnection,
        options: CommandClientOptions = {}
    ) {
        this.newID = options.newID ?? defaultNewID;
        this.timeoutMs = options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;

        this.unsubscribers.push(
            connection.on('command-reply', (message) => {
                const entry = this.pending.get(message.id);
                if (entry === undefined) return;
                this.settle(message.id);
                entry.resolve(message.reply);
            })
        );
        this.unsubscribers.push(
            connection.on('command-progress', (message) => {
                const entry = this.pending.get(message.id);
                if (entry === undefined) return;
                // #294: the deadline measures silence, not duration. A worktree create that is
                // still streaming git's meter after two minutes is a big fetch, not a hang.
                entry.rearm();
                try {
                    entry.onProgress?.(message.progress);
                } catch {
                    // A throwing progress callback must not cost the command its reply.
                }
            })
        );
        this.unsubscribers.push(
            connection.on('status', (status: ConnectionStatus) => {
                if (status === 'connected') {
                    // A reconnect resets the daemon's per-connection session, so this client's
                    // focus/visibility have to be re-asserted or the daemon's suppression math
                    // silently treats us as a background client.
                    this.replayReports();
                    return;
                }
                if (status === 'idle' || status === 'connecting') return;
                this.rejectAll();
            })
        );
    }

    get inFlight(): number {
        return this.pending.size;
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.closeGuards.clear();
        for (const off of this.unsubscribers) off();
        this.unsubscribers.length = 0;
        this.rejectAll();
    }

    /** Any control-protocol request object; resolves with the reply, ok or not. */
    raw(payload: JsonObject, options: SendOptions = {}): Promise<CommandReply> {
        try {
            const waiting = [...this.closeGuards].map(guard => guard(payload)).filter((value): value is Promise<void | CloseValidation> => value !== undefined);
            if (waiting.length) return Promise.all(waiting).then(checks => {
                for (const check of checks) check?.();
                return this.sendRaw(payload, options);
            });
        } catch (error) { return Promise.reject(error); }
        return this.sendRaw(payload, options);
    }
    private sendRaw(payload: JsonObject, options: SendOptions): Promise<CommandReply> {
        const command = typeof payload['command'] === 'string' ? (payload['command'] as string) : 'unknown';
        if (this.disposed) return Promise.reject(new CommandDisconnectedError(command));
        const id = this.newID();
        const timeoutMs = options.timeoutMs ?? this.timeoutMs;

        return new Promise<CommandReply>((resolve, reject) => {
            const frame: WsClientMessage = { type: 'command', id, payload };
            const arm = (): ReturnType<typeof setTimeout> =>
                setTimeout(() => {
                    this.settle(id);
                    reject(new CommandTimeoutError(command, timeoutMs));
                }, timeoutMs);
            const entry: PendingCommand = {
                command,
                frame,
                resolve,
                reject,
                timer: null,
                ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
                rearm: () => {
                    if (entry.timer === null) return;
                    clearTimeout(entry.timer);
                    entry.timer = arm();
                }
            };
            entry.timer = arm();
            this.pending.set(id, entry);
            this.connection.send(frame);
        });
    }

    /** `raw` + `unwrapReply`: rejects when the daemon answers `{ok:false}`. */
    async expect(payload: JsonObject, options: SendOptions = {}): Promise<CommandReply> {
        return unwrapReply(await this.raw(payload, options));
    }

    // ── UI-only reports (not commands: `ws/messages.ts` report frames) ──────────────

    /**
     * Focus is daemon-canonical (last report from any client wins) and doubles as this
     * connection's active-workspace signal (`ws/sync.ts` `focusReport`).
     */
    reportFocus(workspaceID: string, paneID: string | null, options: { force?: boolean; observed?: boolean } = {}): void {
        if (
            options.force !== true &&
            this.lastFocus !== null &&
            this.lastFocus.workspaceID === workspaceID &&
            this.lastFocus.paneID === paneID
        ) {
            return;
        }
        this.lastFocus = { workspaceID, paneID };
        /*
         * `observed`: focus this client SAW move (it showed another tab or workspace) rather than
         * a gesture of its own. Sent as a record-only report, the reconnect replay's flag, so the
         * daemon notes where this connection is without moving anyone: a late echo of a tab the
         * user has since left must never pull every client back to it (workspace-feature.md §12.6).
         */
        this.connection.send(
            options.observed === true ? { type: 'focus-report', workspaceID, paneID, replay: true } : { type: 'focus-report', workspaceID, paneID }
        );
    }

    /**
     * Take size control (terminal-surface.md §5.1): PTY geometry follows this client's
     * window from here on. Fire-and-forget — the daemon answers with a `size-control`
     * broadcast, which is what flips the top-bar affordance off.
     */
    takeSizeControl(): void {
        this.connection.send({ type: 'take-size-control' });
    }

    // ── Settings ▸ Remote (`daemon ws/remote.ts`; OWNER-ONLY, WS-only) ──────────────

    /** Registry + tailnet dashboard: paired devices, tailscale identity, serve state. */
    remoteStatus(options?: SendOptions): Promise<CommandReply> {
        return this.raw({ command: 'remote-status' }, options ?? {});
    }

    /**
     * Mint a device and build its pairing URL — the reply's `url` carries the plaintext
     * token exactly ONCE (the registry stores only the hash). `tailnet` runs the same
     * `tailscale serve` recipe `kelpid pair --tailnet` does, and MAY configure serve;
     * a tailnet failure rolls the mint back and the reply says so.
     */
    remotePair(name: string, tailnet: boolean, options?: SendOptions): Promise<CommandReply> {
        // `tailscale serve --bg` on a cold tailnet can take a while; a status read cannot.
        return this.raw({ command: 'remote-pair', name, tailnet }, options ?? { timeoutMs: 60_000 });
    }

    /** Revoke by device id (or unambiguous live name). Open sessions are cut by the daemon. */
    remoteRevoke(target: string, options?: SendOptions): Promise<CommandReply> {
        return this.raw({ command: 'remote-revoke', target }, options ?? {});
    }

    /**
     * Drop an ALREADY-REVOKED entry from the registry, by device id (or unambiguous revoked
     * name). A live device is refused with an error naming `revoke`: the record of a
     * credential having been cut is never erased in the same breath as the credential.
     */
    remoteDelete(target: string, options?: SendOptions): Promise<CommandReply> {
        return this.raw({ command: 'remote-delete', target }, options ?? {});
    }

    // ── phone push (`daemon push/service.ts`; WS-only, open to paired devices) ──────

    /**
     * Register this phone's push subscription with the daemon, under the phone's own key for
     * this host (echoed in every push so a tap opens the right one). Idempotent: the phone sends
     * it on every connect, which is also what tells the daemon this connection is that phone's.
     */
    pushSubscribe(
        registration: {
            readonly endpoint: string;
            readonly p256dh: string;
            readonly auth: string;
            readonly vapidPublicKey: string;
            readonly vapidPrivateKey: string;
        },
        host: string,
        visible: boolean,
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            {
                command: 'push-subscribe',
                visible,
                endpoint: registration.endpoint,
                p256dh: registration.p256dh,
                auth: registration.auth,
                vapid_public_key: registration.vapidPublicKey,
                vapid_private_key: registration.vapidPrivateKey,
                host
            },
            options ?? {}
        );
    }

    /** Forget a push subscription on the daemon. */
    pushUnsubscribe(endpoint: string, options?: SendOptions): Promise<CommandReply> {
        return this.raw({ command: 'push-unsubscribe', endpoint }, options ?? {});
    }

    /**
     * Tell the daemon whether this phone's page is on screen: while it is, the daemon pushes this
     * phone nothing (the app shows what waits). Only sent on a live connection, so a stale report
     * can never be flushed after the `push-subscribe` that carries the current one.
     */
    reportPushPresence(visible: boolean): void {
        if (this.connection.status !== 'connected') return;
        this.connection.send({ type: 'push-presence', visible });
    }

    /** Ask the daemon to push a test notification to this connection's subscription, now. */
    pushTest(options?: SendOptions): Promise<CommandReply> {
        return this.raw({ command: 'push-test' }, options ?? { timeoutMs: 20_000 });
    }

    /**
     * Which panes this client actually renders + whether its document is visible. Drives
     * notification suppression and the daemon's "app is active" answer.
     */
    reportVisibility(
        workspaceID: string,
        visiblePaneIDs: readonly string[],
        documentVisible: boolean,
        options: { force?: boolean } = {}
    ): void {
        const next: ReportedVisibility = { workspaceID, visiblePaneIDs: [...visiblePaneIDs], documentVisible };
        if (options.force !== true && this.lastVisibility !== null && sameVisibility(this.lastVisibility, next)) {
            return;
        }
        this.lastVisibility = next;
        this.connection.send(visibilityFrame(next));
    }

    /**
     * #472: whether this client's window has focus (`state/activation.ts` ▸ `reportedWindowFocus`),
     * undefined to say nothing. Its own `window-focus-report`, never a visibility report: that one
     * re-asserts the active workspace, which opens a collapsed parent group, and Cmd-Tab must not.
     * A daemon that predates the message ignores it silently. Going back to undefined sends
     * `null`, which takes the earlier answer back; a reconnect replays the last known one.
     */
    reportWindowFocus(focused: boolean | undefined): void {
        if (focused === this.windowFocused) return;
        this.windowFocused = focused;
        if (this.connection.status !== 'connected') return;
        this.connection.send({ type: 'window-focus-report', windowFocused: focused ?? null });
    }

    /**
     * The active workspace is per-client; the daemon learns it from a report and only nudges
     * its persisted `lastActiveWorkspaceID`. There is no dedicated message — a visibility
     * report is the mechanism (`ws/sync.ts` `setActiveWorkspace`), and a hidden document
     * deliberately cannot claim the active workspace back from a visible client.
     */
    setActiveWorkspaceReport(
        workspaceID: string,
        options: {
            visiblePaneIDs?: readonly string[];
            documentVisible?: boolean;
            /** Send even when the payload matches the last one — an idempotent re-assert. */
            force?: boolean;
        } = {}
    ): void {
        const visible = options.visiblePaneIDs ?? this.lastVisibility?.visiblePaneIDs ?? [];
        const documentVisible = options.documentVisible ?? this.lastVisibility?.documentVisible ?? true;
        this.reportVisibility(
            workspaceID,
            visible,
            documentVisible,
            options.force === undefined ? {} : { force: options.force }
        );
    }

    // ── pane verbs ─────────────────────────────────────────────────────────────────

    /**
     * #295: the pane-creating verbs default to `focus: true` here, and only here. On the wire an
     * absent `focus` is a BACKGROUND open (what an agent's `kelpi pane split` gets), but every
     * caller of these builders is one of the window's own gestures (⌘D, New Pane, the context
     * menu, the inspector, ⌘O), and a pane the user just asked for takes the focus and the caret.
     */
    splitPane(
        input: PaneScope & { direction?: SplitDirection; path?: string; name?: string; focus?: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('pane-split', {
                ...scopeFields(input),
                direction: input.direction,
                path: input.path,
                name: input.name,
                focus: input.focus ?? true
            }),
            options ?? {}
        );
    }

    createPane(
        input: PaneScope & { path?: string; name?: string; focus?: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('pane-create', {
                ...scopeFields(input),
                path: input.path,
                name: input.name,
                focus: input.focus ?? true
            }),
            options ?? {}
        );
    }

    closePane(input: PaneScope, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('pane-close', scopeFields(input)), options ?? {});
    }

    renamePane(input: PaneScope & { name: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('pane-name', { ...scopeFields(input), name: input.name }), options ?? {});
    }

    /** A terminal pane's own text size (config-keybindings.md §7.6); null drops it. */
    setPaneFontSize(input: PaneScope & { size: number | null }, options?: SendOptions): Promise<CommandReply> {
        const size = input.size === null ? { reset: true } : { size: input.size };
        return this.raw(wirePayload('pane-font-size', { ...scopeFields(input), ...size }), options ?? {});
    }

    /** ⌘K: clear a terminal pane's screen and scrollback, in the daemon (wire-protocol.md `pane-clear`). */
    clearPane(input: PaneScope, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('pane-clear', scopeFields(input)), options ?? {});
    }

    /**
     * `bare` suppresses the trailing Enter (compose with `sendKey`). `ifRevision` (#390) writes
     * only while the pane's screen is still the one a `capturePane` reported, and is refused with
     * `SCREEN_CHANGED` otherwise; a daemon from before #390 ignores it and writes anyway.
     */
    sendText(
        input: PaneScope & { target: string; text: string; bare?: boolean; ifRevision?: number },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('pane-send', {
                ...scopeFields(input),
                target: input.target,
                text: input.text,
                bare: input.bare ?? false,
                if_revision: input.ifRevision
            }),
            options ?? {}
        );
    }

    sendKey(input: PaneScope & { target: string; key: NamedKey | string; ifRevision?: number }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('pane-send-key', { ...scopeFields(input), target: input.target, key: input.key, if_revision: input.ifRevision }),
            options ?? {}
        );
    }

    capturePane(
        input: PaneScope & { lines?: number; scrollback?: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('pane-capture', {
                ...scopeFields(input),
                lines: input.lines,
                scrollback: input.scrollback ?? false
            }),
            options ?? {}
        );
    }

    /**
     * Resize a pane against its immediate split sibling. `ratio` is the pane's SHARE of the
     * enclosing split (the daemon converts share ↔ stored first-child ratio), `delta` nudges
     * the current share. Exactly one of them, or the daemon rejects the message.
     */
    resizePane(
        input: PaneScope & { ratio?: number; delta?: number },
        options?: SendOptions
    ): Promise<CommandReply> {
        if ((input.ratio === undefined) === (input.delta === undefined)) {
            return Promise.reject(new CommandError('pane resize requires exactly one of ratio / delta'));
        }
        return this.raw(
            wirePayload('pane-resize', { ...scopeFields(input), ratio: input.ratio, delta: input.delta }),
            options ?? {}
        );
    }

    /**
     * Divider drag: the gesture yields a new share for the pane on the divider's leading side,
     * which is exactly what `pane-resize --ratio` writes (same `resizePaneShare` pipeline the
     * GUI drag used). The split path itself is implied by the pane.
     */
    setSplitRatio(paneID: string, share: number, options?: SendOptions): Promise<CommandReply> {
        return this.resizePane({ target: paneID, ratio: share }, options);
    }

    /** #295: a gesture's move (the keyboard move chords), so it keeps focus; see `splitPane`. */
    movePane(
        input: { paneID: string; direction: MoveDirection; focus?: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('pane-move', {
                pane_id: input.paneID,
                direction: input.direction,
                focus: input.focus ?? true
            }),
            options ?? {}
        );
    }

    /**
     * Drag-and-drop equivalent: re-parent `target` onto an edge of `anchor`. #295: the drag is
     * the user's gesture, so the moved pane takes the focus unless told otherwise.
     */
    movePaneAdjacent(
        input: PaneScope & { target: string; anchor: string; zone: DropZone; focus?: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('pane-move-adjacent', {
                ...scopeFields(input),
                target: input.target,
                anchor: input.anchor,
                zone: input.zone,
                focus: input.focus ?? true
            }),
            options ?? {}
        );
    }

    /**
     * The create flag rides the wire as the literal string `"true"` (§6.2 quirk). #298: the pane
     * menu's "Move to workspace" is a gesture, so the view follows the pane; see `splitPane`.
     */
    movePaneToWorkspace(
        input: { paneID: string; workspace: string; create?: boolean; focus?: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('pane-move-to-workspace', {
                pane_id: input.paneID,
                name: input.workspace,
                ...(input.create === true ? { text: 'true' } : {}),
                focus: input.focus ?? true
            }),
            options ?? {}
        );
    }

    listPanes(
        input: { paneID?: string; workspace?: string; scope?: 'all' | 'current' } = {},
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('pane-list', { pane_id: input.paneID, workspace: input.workspace, scope: input.scope }),
            options ?? {}
        );
    }

    setSyncInput(
        input: { action: SyncAction; paneID?: string; workspace?: string },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('pane-sync', {
                action: input.action,
                pane_id: input.paneID,
                workspace: input.workspace
            }),
            options ?? {}
        );
    }

    setSyncExcluded(
        input: PaneScope & { target: string; excluded: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('pane-sync-exclude', {
                ...scopeFields(input),
                target: input.target,
                excluded: input.excluded
            }),
            options ?? {}
        );
    }

    // ── workspace verbs ────────────────────────────────────────────────────────────

    listWorkspaces(input: { group?: string } = {}, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('workspace-list', { group: input.group }), options ?? {});
    }

    createWorkspace(
        input: {
            name?: string;
            path?: string;
            color?: WorkspaceColor;
            group?: string;
            profile?: string;
            worktree?: string;
            branch?: string;
            updateMain?: boolean;
            repo?: string;
            muted?: boolean;
            /**
             * app-state-core.md §5.5: false = take the request literally and apply none of the
             * group's default repository. The New Workspace sheet sends false because it has
             * already shown those defaults and carries the user's final choice.
             */
            groupDefaults?: boolean;
            /** app-state-core.md §2.9: nest the new workspace under this workspace id. */
            parent?: string;
            /**
             * #294: names this create so `cancelWorkspaceCreate` can stop it. WS-only: the daemon's
             * session reads it before the wire decode, and the CLI has no way to send it.
             */
            requestID?: string;
            /**
             * #307: switch to the new workspace. Defaults to true HERE, and only here: on the wire
             * an absent `focus` is a background create (an agent's `kelpi workspace create`), but
             * every caller of this builder is one of the window's own gestures (the sheet, the
             * sidebar, the palette, the menus, the phone view), and a workspace the user just
             * asked for is where they go. Debug ▸ Seed Test Group passes false.
             */
            focus?: boolean;
            /**
             * wire-protocol.md §6.3: start this agent in the first pane the create spawns. The
             * KIND only: the command typed is the daemon's own `agent-claude-command` /
             * `agent-codex-command`. A success reply echoes it; no echo = a daemon that predates
             * it made a plain workspace. The outcome arrives later, on an `agent-launch` frame.
             */
            startAgent?: 'claude' | 'codex';
            /** Text for the agent, sent verbatim (the daemon normalizes). Needs `startAgent`. */
            agentPrompt?: string;
            /** true = on the launch line, submitted at once; absent/false = prefilled. Needs `startAgent`. */
            sendPrompt?: boolean;
        } = {},
        options?: SendOptions
    ): Promise<CommandReply> {
        const timeout =
            options?.timeoutMs ?? (input.worktree !== undefined ? WORKTREE_COMMAND_TIMEOUT_MS : undefined);
        return this.raw(
            wirePayload('workspace-create', {
                request_id: input.requestID,
                name: input.name,
                path: input.path,
                color: input.color,
                group: input.group,
                profile: input.profile,
                worktree: input.worktree,
                branch: input.branch,
                update_main: input.updateMain,
                repo: input.repo,
                muted: input.muted,
                group_defaults: input.groupDefaults,
                parent: input.parent,
                focus: input.focus ?? true,
                start_agent: input.startAgent,
                agent_prompt: input.agentPrompt,
                send_prompt: input.sendPrompt
            }),
            {
                ...(timeout !== undefined ? { timeoutMs: timeout } : {}),
                ...(options?.onProgress !== undefined ? { onProgress: options.onProgress } : {})
            }
        );
    }

    /**
     * #294: stop the `createWorkspace` sent with this `requestID` (graft-git.md §8.5.2). The
     * daemon kills the running git step and removes what that create made; the create's own
     * reply then fails with `worktree create cancelled`. `cancelled: false` in THIS reply means
     * the create had already finished (or was never this connection's).
     */
    cancelWorkspaceCreate(requestID: string, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('workspace-create-cancel', { request_id: requestID }), options ?? {});
    }

    /**
     * #294: ask the daemon to start fetching a registered repo's default branch now, so a
     * worktree create off latest main can reuse it. Answers at once with the daemon's decision
     * (`status: started | in-flight | recent | rate-limited`), never with the fetch's outcome.
     */
    prefetchRepo(repoID: string, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('repo-prefetch', { repo_id: repoID }), options ?? {});
    }

    /** Omit `group` to move the workspace to top level. */
    moveWorkspace(
        input: { workspace: string; group?: string; index?: number },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('workspace-move', { name: input.workspace, group: input.group, index: input.index }),
            options ?? {}
        );
    }

    /**
     * `allowLast` is §WS-156's asymmetry, and exactly one caller sets it: ⌘W on the last pane of
     * the last workspace, which the shipped app lets reach ZERO workspaces (and which is how a
     * user arrives at the "No workspace selected" state). The sidebar's Delete leaves it unset,
     * so it keeps the shipped app's own "not the last one" rule — and so does the CLI.
     *
     * It also chooses the VERB, because the flag is not a wire field. `workspace-delete` is the
     * CLI's verb and cannot carry it; `delete-workspace` is the GUI's, WS-only like
     * `rename-workspace`, and the daemon constructs the delete from it rather than decoding one
     * (`daemon/src/ws/sync.ts` ▸ `guiDeleteWorkspace`). Everything downstream — the
     * running-agents guard, the PTY teardown, the reply — is the one handler.
     */
    deleteWorkspace(
        input: {
            workspace: string;
            force?: boolean;
            allowLast?: boolean;
            /**
             * graft-git.md §8.7: the linked worktrees (by path, as the preview named them) that
             * go with this workspace and its batch: the dialog's ticked rows. The reply then
             * waits for git and carries a `worktrees` entry per worktree.
             */
            worktreePaths?: readonly string[];
            /** Of `worktreePaths`, the ones whose uncommitted changes the user agreed to lose. */
            forceWorktreePaths?: readonly string[];
            /** The `remove` setting: every worktree Kelpi made that is safe to remove. */
            pruneWorktrees?: boolean;
            /** Also delete each removed worktree's branch, when nothing would be lost. */
            deleteBranches?: boolean;
            /** Workspaces deleted earlier in the same gesture whose worktrees this one takes too. */
            batchIDs?: readonly string[];
            /**
             * app-state-core.md §2.9: delete the workspace's nested workspaces too (otherwise they
             * move up into its place). GUI-only, so it rides the WS `delete-workspace` verb.
             */
            cascadeChildren?: boolean;
            /** docs/running-services.md §6: stop the deleted workspaces' services once the delete stands. */
            stopServices?: boolean;
        },
        options?: SendOptions
    ): Promise<CommandReply> {
        const paths = input.worktreePaths ?? [];
        const cleanup =
            paths.length > 0 || input.pruneWorktrees === true
                ? {
                      ...(paths.length > 0 ? { worktree_paths: [...paths] } : {}),
                      ...(input.forceWorktreePaths !== undefined && input.forceWorktreePaths.length > 0
                          ? { force_worktree_paths: [...input.forceWorktreePaths] }
                          : {}),
                      ...(input.pruneWorktrees === true ? { prune_worktrees: true } : {}),
                      ...(input.deleteBranches === true ? { delete_branches: true } : {}),
                      ...(input.batchIDs !== undefined && input.batchIDs.length > 0 ? { batch_ids: [...input.batchIDs] } : {})
                  }
                : null;
        const stop = input.stopServices === true ? { stop_services: true } : {};
        const sendOptions = options ?? (cleanup === null ? {} : { timeoutMs: WORKTREE_REMOVE_TIMEOUT_MS });
        if (input.allowLast === true || input.cascadeChildren === true) {
            return this.raw(
                wirePayload('delete-workspace', {
                    workspace_id: input.workspace,
                    force: input.force ?? false,
                    ...(input.allowLast === true ? { allow_last: true } : {}),
                    ...(input.cascadeChildren === true ? { cascade_children: true } : {}),
                    ...cleanup,
                    ...stop
                }),
                sendOptions
            );
        }
        return this.raw(
            wirePayload('workspace-delete', { name: input.workspace, force: input.force ?? false, ...cleanup, ...stop }),
            sendOptions
        );
    }

    /**
     * graft-git.md §8.7: the linked worktrees a delete of these workspaces could remove, each
     * with what would keep it (uncommitted changes, another workspace using it, …). Plans the
     * workspaces as ONE delete, so a worktree only they share is not reported as shared.
     */
    worktreeCleanupPreview(input: { workspaceIDs: readonly string[] }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('worktree-cleanup-preview', { workspace_ids: [...input.workspaceIDs] }),
            options ?? { timeoutMs: 30_000 }
        );
    }

    /** Omit `profile` to clear the assignment (back to the built-in `default`). */
    setWorkspaceProfile(
        input: { workspace: string; profile?: string },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('workspace-profile', { name: input.workspace, profile: input.profile }),
            options ?? {}
        );
    }

    /** Omit `muted` to toggle; the reply carries the state the daemon produced. */
    setWorkspaceMuted(input: { workspace: string; muted?: boolean }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('workspace-mute', { name: input.workspace, muted: input.muted }), options ?? {});
    }

    labelWorkspace(
        input: { workspace: string; op: LabelOp; values?: readonly string[] },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('workspace-label', {
                name: input.workspace,
                label_op: input.op,
                label_values: [...(input.values ?? [])]
            }),
            options ?? {}
        );
    }

    // ── group verbs ────────────────────────────────────────────────────────────────

    listGroups(options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('group-list'), options ?? {});
    }

    createGroup(input: { name: string; color?: WorkspaceColor }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('group-create', { name: input.name, color: input.color }), options ?? {});
    }

    renameGroup(input: { group: string; newName: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('group-rename', { name: input.group, new_name: input.newName }), options ?? {});
    }

    /** Without `cascade` the group's workspaces are promoted to top level, not deleted. */
    deleteGroup(input: { group: string; cascade?: boolean }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('group-delete', { name: input.group, cascade: input.cascade ?? false }),
            options ?? {}
        );
    }

    /**
     * The sidebar's group-header drag: the group's own slot in the top-level order. `index` is
     * the slot in the POST-move order, which is what `groupCommit` derives, so it needs no
     * post-remove adjustment (`chrome/sidebar-model.ts`).
     */
    moveGroup(input: { group: string; index: number }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('group-move', { name: input.group, index: input.index }), options ?? {});
    }

    /**
     * app-state-core.md §5.5: a group's default repository and its worktree switch, over the
     * same `group-set-repo` verb `kelpi group set-repo` sends. `repo` is a PATH (the daemon
     * registers it if the registry lacks it, which is how the repository sheet's Choose
     * Folder… adds a new repository); `repoID` is a registry row taken as is (the sheet's
     * rows); `repo: null` clears it; `createWorktree` absent keeps the switch. Resolving a
     * path is git work, hence the longer deadline.
     */
    setGroupRepo(
        input: { group: string; repo?: string | null; repoID?: string; createWorktree?: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('group-set-repo', {
                name: input.group,
                repo: input.repo === null ? undefined : input.repo,
                repo_id: input.repoID,
                clear: input.repo === null ? true : undefined,
                create_worktree: input.createWorktree
            }),
            { timeoutMs: options?.timeoutMs ?? 30_000 }
        );
    }

    reorderGroup(
        input: { group: string; order: readonly string[] },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(wirePayload('group-reorder', { name: input.group, order: [...input.order] }), options ?? {});
    }

    sortGroup(
        input: { group: string; by: GroupSortKey; descending?: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('group-sort', { name: input.group, by: input.by, descending: input.descending ?? false }),
            options ?? {}
        );
    }

    // ── layout / file verbs ────────────────────────────────────────────────────────

    /** Focus-dependent: the daemon uses the workspace holding `paneID` and its focused pane. */
    cycleLayout(input: { paneID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('layout-cycle', { pane_id: input.paneID }), options ?? {});
    }

    selectLayout(
        input: { paneID: string; layout: PredefinedLayout },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(wirePayload('layout-select', { pane_id: input.paneID, name: input.layout }), options ?? {});
    }

    /**
     * #295: a gesture's open, so it focuses by default; see `splitPane`. `thread` is the phone
     * viewer's: a paired device's open is judged by what that thread of the pane's session named
     * (socket-handlers.md §8.1.1); every other caller leaves it out.
     */
    openFile(
        input: { path: string; paneID?: string; reuse?: boolean; focus?: boolean; thread?: string },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('open', {
                path: input.path,
                pane_id: input.paneID,
                reuse: input.reuse ?? false,
                focus: input.focus ?? true,
                thread: input.thread
            }),
            options ?? {}
        );
    }

    /** #298: a gesture's diff (Open Diff, the inspector), so it focuses by default; see `splitPane`. */
    openDiff(
        input: { repoPath: string; targetPath?: string; paneID?: string; focus?: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('diff', {
                repo_path: input.repoPath,
                target_path: input.targetPath,
                pane_id: input.paneID,
                focus: input.focus ?? true
            }),
            options ?? {}
        );
    }

    ping(options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('ping'), options ?? {});
    }

    // ── WS-only verbs ──────────────────────────────────────────────────────────────
    //
    // Direct-manipulation gestures the control protocol has no verb for (the CLI cannot send
    // them and never grew one). The daemon matches them on the WS channel BEFORE the wire
    // decode — `daemon/src/ws/sync.ts` `WS_ONLY_COMMANDS` — and dispatches the store action
    // that already exists, so they produce the same deltas a GUI change would.

    /** Zoom/un-zoom a pane (the daemon focuses it first when zooming). */
    toggleZoom(input: { paneID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('toggle-zoom', { pane_id: input.paneID }), options ?? {});
    }

    /**
     * A divider drag addressed by SPLIT PATH (§LAY-061) — the layout model's own spelling, and
     * the one Swift's GUI uses (`updateSplitRatio(splitPath:ratio:)`). `setSplitRatio` above
     * can only name a PANE, so it cannot move a divider whose two children are both splits
     * (the root divider of a 2×2 `tiled` layout); this can move any of them.
     */
    setSplitRatioAtPath(
        input: { workspaceID: string; splitPath: string; ratio: number; tabID?: string },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-split-ratio', {
                workspace_id: input.workspaceID,
                split_path: input.splitPath,
                ratio: input.ratio,
                // The tab the divider was drawn in: a path names a split only in that tree, so
                // the daemon refuses the drag if another client has switched tabs since.
                tab_id: input.tabID
            }),
            options ?? {}
        );
    }

    /** Sidebar disclosure triangle; the collapsed flag is daemon state, not client-local. */
    setGroupCollapsed(
        input: { groupID: string; collapsed: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-group-collapsed', { group_id: input.groupID, collapsed: input.collapsed }),
            options ?? {}
        );
    }

    /** app-state-core.md §2.9: a parent workspace row's disclosure chevron (daemon state). */
    setWorkspaceChildrenCollapsed(
        input: { workspaceID: string; collapsed: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-workspace-children-collapsed', {
                workspace_id: input.workspaceID,
                collapsed: input.collapsed
            }),
            options ?? {}
        );
    }

    /**
     * The sidebar row menu's Status submenu (agent-lifecycle.md §5.10): the pane menu's three
     * statuses, set on the whole workspace.
     */
    setWorkspaceStatus(
        input: { workspaceID: string; status: 'idle' | 'running' | 'waitingForInput' },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-workspace-status', { workspace_id: input.workspaceID, status: input.status }),
            options ?? {}
        );
    }

    /** §5.10: a visit's 600 ms acknowledgment, the workspace twin of `clearPaneStatus`. */
    clearWorkspaceStatus(input: { workspaceID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('clear-workspace-status', { workspace_id: input.workspaceID }), options ?? {});
    }

    /**
     * §2.9: nest workspaces under `parentID` at its post-remove `index`, in ONE change (a drag of
     * a whole selection, like `moveWorkspaces`). The daemon answers with why when it refuses.
     */
    nestWorkspaces(
        input: { workspaceIDs: readonly string[]; parentID: string; index?: number },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('nest-workspaces', {
                workspace_ids: [...input.workspaceIDs],
                parent_id: input.parentID,
                index: input.index
            }),
            options ?? {}
        );
    }

    /** Inline sidebar rename. The daemon recomputes the workspace slug. */
    renameWorkspace(input: { workspaceID: string; name: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('rename-workspace', { workspace_id: input.workspaceID, name: input.name }),
            options ?? {}
        );
    }

    /**
     * "Change Icon" (shell-ui.md §5.6). `icon` is the flat DB spelling — `"emoji:🔥"` or
     * `"system:<sf-symbol>"` — and `null` resets to the letter avatar. The client never has to
     * understand an SF Symbol name to send one back, which is what keeps a legacy DB value
     * round-tripping through a client that cannot draw it (PLAN.md).
     */
    setWorkspaceIcon(input: { workspaceID: string; icon: string | null }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-workspace-icon', { workspace_id: input.workspaceID, icon: input.icon }),
            options ?? {}
        );
    }

    setGroupIcon(input: { groupID: string; icon: string | null }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-group-icon', { group_id: input.groupID, icon: input.icon }),
            options ?? {}
        );
    }

    /**
     * §WS-065's "Color ▸". A group's colour is OPTIONAL, so `null` is the submenu's "None" and
     * clears it — which is why this is not `setBulkColor` with a single id.
     */
    setGroupColor(
        input: { groupID: string; color: WorkspaceColor | null },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-group-color', { group_id: input.groupID, color: input.color }),
            options ?? {}
        );
    }

    /**
     * A multi-row sidebar drag: ONE atomic move for the whole selection (§5.5). Sending N
     * `workspace-move`s instead would re-index between each one, so the rows land scrambled.
     */
    moveWorkspaces(
        input: { workspaceIDs: readonly string[]; groupID?: string | null; index?: number },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('move-workspaces', {
                workspace_ids: [...input.workspaceIDs],
                group_id: input.groupID ?? undefined,
                index: input.index
            }),
            options ?? {}
        );
    }

    /** The 600 ms focus-dwell acknowledgment (agent-lifecycle.md §5.8). */
    clearPaneStatus(input: { paneID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('clear-pane-status', { pane_id: input.paneID }), options ?? {});
    }

    /** Pane header restart button: the daemon types the pane's resume command into its PTY. */
    restartPaneAgent(input: { paneID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('restart-pane-agent', { pane_id: input.paneID }), options ?? {});
    }

    /**
     * The pane context menu's Status submenu (agent-lifecycle.md §5.7 / TERM-107). The daemon's
     * state machine owns the whole rule — shell panes only, the elapsed clock arms on a FRESH
     * transition into running, the background count is zeroed — so this only names the target
     * status, and a non-shell pane comes back unchanged rather than as an error.
     */
    setPaneStatus(
        input: { paneID: string; status: 'idle' | 'running' | 'waitingForInput' },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-pane-status', { pane_id: input.paneID, status: input.status }),
            options ?? {}
        );
    }

    // ── pane UX verbs (⇧⌘T, ⇧⌘N, Open in Finder) ──────────────────────────────────

    /**
     * ⇧⌘T. The daemon pops its own undo stack (`recentlyClosedPanes`), splits the focused pane,
     * restores the snapshot, spawns a PTY when the pane was a terminal and — 2 seconds later —
     * types the snapshotted agent's resume command. None of that is client state, which is why
     * the client names only the workspace; the reply carries the restored pane's id.
     */
    reopenClosedPane(input: { workspaceID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('reopen-closed-pane', { workspace_id: input.workspaceID }),
            options ?? {}
        );
    }

    /** ⇧⌘N — a "Scratchpad" pane split off the focused one, already in edit mode. */
    createScratchpad(input: { workspaceID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('create-scratchpad', { workspace_id: input.workspaceID }),
            options ?? {}
        );
    }

    /**
     * "Open in Finder". The daemon has no file manager, so it broadcasts and whichever Electron
     * shell is attached runs `shell.showItemInFolder` / `shell.openPath`. `select: true` reveals
     * a FILE inside its folder (a markdown/diff pane's path); false opens a directory.
     */
    revealPath(input: { path: string; select?: boolean }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('reveal-path', { path: input.path, select: input.select === true }),
            options ?? {}
        );
    }

    // ── desktop gestures (`daemon/src/ws/desktop.ts`) ─────────────────────────────

    /**
     * Ask the attached Electron shell to do something only it can (`shell-action`).
     *
     * The shell has no preload, so this is the only route from the page to the main process:
     * the daemon fans the request out and whichever shell is attached acts. `open-file-dialog`
     * answers with a NATIVE open panel and then sends the chosen path back as an ordinary
     * `open` verb — a browser client has no shell to ask, which is why the caller checks
     * `shellWindowID` first and prompts for a path instead.
     *
     * `choose-folder-dialog` (#283), `resolve-dropped-files` (#288) and `resolve-clipboard-files`
     * (#382) are the actions with an answer: each carries a `requestID`, and the chosen directory
     * or the dropped or copied files' paths come back to this connection as a `choose-folder-result` / `dropped-files-result` event
     * (`app/folder-chooser.ts` / `app/dropped-files.ts` hold the pending promises). The reply to
     * THIS command only says whether the daemon accepted the request.
     *
     * `update-action` (#286) is a button in the update sheet (`app/update-sheet.ts`), sent to this
     * window's shell with `updateAction` and, for a `shown`, the `seq` it acknowledges.
     */
    shellAction(
        input: {
            action:
                | 'open-file-dialog'
                | 'install-cli'
                | 'check-for-updates'
                | typeof CHOOSE_FOLDER_DIALOG_ACTION
                | typeof RESOLVE_DROPPED_FILES_ACTION
                | typeof RESOLVE_CLIPBOARD_FILES_ACTION
                | typeof UPDATE_ACTION_SHELL_ACTION;
            windowID?: string | null;
            paneID?: string | null;
            requestID?: string | null;
            /** #286: the update sheet's button (`update-action` only). */
            updateAction?: UpdateUserAction;
            /** #286: the revealed view a `shown` acknowledges. */
            seq?: number;
        },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('shell-action', {
                action: input.action,
                window_id: input.windowID ?? undefined,
                pane_id: input.paneID ?? undefined,
                request_id: input.requestID ?? undefined,
                update_action: input.updateAction,
                seq: input.seq
            }),
            options ?? {}
        );
    }

    /**
     * APP-054 — "Restart Socket Server". Closes and re-binds the daemon's control listeners,
     * clearing a wedged `/tmp/kelpi.sock` and any client FDs hanging off it. Every PTY survives:
     * this touches the CLI transport only, never the sessions.
     */
    restartControlServer(options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('restart-control-server', {}), options ?? {});
    }

    /**
     * #372: restart every terminal still on an older terminal host on the current one, resuming
     * their agents. Replies `{ panes, resumed }` once the old host has exited and the resumes are
     * typed, which takes a few seconds, hence the longer deadline.
     */
    restartOldTerminals(options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('restart-old-terminals', {}), { timeoutMs: RESTART_OLD_TERMINALS_TIMEOUT_MS, ...options });
    }

    /**
     * docs/running-services.md §6: stop services by id. Replies `{ results }` once they have
     * exited or `waitMs` (default 5 s) has passed. A paired device is refused, per service with
     * `OWNER_ONLY`, anything started outside Kelpi.
     */
    runningStop(
        input: { ids: readonly string[]; member?: string; force?: boolean; confirmed?: boolean; waitMs?: number },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('running-stop', {
                ids: [...input.ids],
                member: input.member,
                force: input.force === true ? true : undefined,
                confirmed: input.confirmed === true ? true : undefined,
                wait_ms: input.waitMs
            }),
            { timeoutMs: RUNNING_STOP_TIMEOUT_MS, ...options }
        );
    }

    /**
     * CONT-122 / TERM-052 — what a ⌘-click on a terminal cell resolves to.
     *
     * The client sends the CELL (computed from the pane's own grid geometry), not a word:
     * neither renderer exposes a word-under-cursor API, and the daemon holds the authoritative
     * buffer. The reply's `opened` says what happened — `markdown` (a pane was created),
     * `external` (a URL for the OS opener), `missing` (a `.md` path that is not there), or
     * `none`.
     */
    openTerminalTarget(
        input: { paneID: string; row: number; col: number; history?: TerminalHistoryAt | undefined },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(wirePayload('open-terminal-target', terminalTargetFields(input)), options ?? {});
    }

    /**
     * #326 / #303: what `openTerminalTarget` WOULD do at this cell, with no side effects (a
     * `markdown` reply only says a pane would open). The plain-click link menu asks it at the
     * click, and the hover underline at each cell the pointer rests on, which is why the reply
     * also carries `span` (the cells to underline) on an `external`, `markdown` or `csv` answer. A daemon
     * older than the verb refuses it as unknown.
     */
    probeTerminalTarget(
        input: { paneID: string; row: number; col: number; history?: TerminalHistoryAt | undefined },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(wirePayload('probe-terminal-target', terminalTargetFields(input)), options ?? {});
    }

    /**
     * CONT-081…091 — host `$VISUAL`/`$EDITOR` on a markdown pane's file, or end that session.
     *
     * `open` gives the pane a PTY running the editor (the pane stays a markdown pane; it is
     * `externalEditorCommand` that makes the client draw a terminal); `close` kills it and the
     * pane goes back to preview. An editor that exits by itself does the same without a
     * command, through the daemon's process-exit path.
     */
    markdownExternalEditor(
        input: { paneID: string; action?: 'open' | 'close' },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('markdown-external-editor', {
                pane_id: input.paneID,
                action: input.action ?? 'open'
            }),
            options ?? {}
        );
    }

    /**
     * TERM-043 — a pasted image, written to a temp file on the DAEMON's machine and typed into
     * the pane as a shell-escaped path.
     *
     * The bytes travel base64 because the file has to exist where the agent reading it runs; a
     * browser-side write would land on the wrong filesystem (and in a browser there is no
     * filesystem to write to at all).
     */
    pasteImage(
        input: { paneID: string; data: string; mime?: string; type?: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('paste-image', {
                pane_id: input.paneID,
                data: input.data,
                mime: input.mime ?? 'image/png',
                // Phase 2 (CHAT-VIEW.md §3.5): `false` writes the file and answers its path without
                // typing it, so the phone's composer decides when the path goes in.
                ...(input.type === undefined ? {} : { type: input.type })
            }),
            options ?? {}
        );
    }

    /**
     * Phone T9 (socket-handlers.md §15.7a): a file the phone's composer attaches, written unchanged
     * on the DAEMON's machine as `<tmp>/kelpi-phone-files/<uuid>/<safe name>`. Answers `{ok, path,
     * name, bytes}` and types nothing: the composer pastes the path when the message is sent. A
     * WS-only verb, so a daemon from before it answers `unknown command`.
     */
    uploadFile(input: { paneID: string; name: string; mime: string; data: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('upload-file', {
                pane_id: input.paneID,
                name: input.name,
                ...(input.mime === '' ? {} : { mime: input.mime }),
                data: input.data
            }),
            options ?? {}
        );
    }

    /**
     * TERM-040 (issue #51): paths dropped onto a terminal pane, typed bare. Its own verb
     * rather than `pane-send --bare` because a drop is text committed outside a keystroke,
     * which terminal-surface.md §8.2 / §12.4 mirror into sync siblings, whereas `pane send`
     * is a programmatic send and never mirrors (§9).
     */
    dropText(input: { paneID: string; text: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('drop-text', { pane_id: input.paneID, text: input.text }), options ?? {});
    }

    // ── terminal search (⌘F over a shell pane) ────────────────────────────────────
    //
    // One verb with an `action` field (`daemon/src/ws/search.ts`). The needle, the total and the
    // selected index are DAEMON state — they ride the delta stream on the workspace, so every
    // attached window shows the same counter — and the reply adds the one thing that is not
    // state: where the selected match sits, expressed as `lines_from_bottom` so a renderer whose
    // scrollback depth differs from the daemon's can still resolve it.

    /** Open the bar on the focused pane, or close it wherever it currently lives. */
    toggleTerminalSearch(input: { workspaceID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('terminal-search', { action: 'toggle', workspace_id: input.workspaceID }),
            options ?? {}
        );
    }

    /** A new needle: the daemon recounts and drops any selection (the counter reads `-/N`). */
    setTerminalSearchNeedle(
        input: { workspaceID: string; needle: string; caseSensitive?: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('terminal-search', {
                action: 'set',
                workspace_id: input.workspaceID,
                needle: input.needle,
                case_sensitive: input.caseSensitive === true
            }),
            options ?? {}
        );
    }

    /** Return / ⇧Return. Both directions wrap; the reply names the match to scroll to. */
    stepTerminalSearch(
        input: { workspaceID: string; direction: 'next' | 'prev'; caseSensitive?: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('terminal-search', {
                action: input.direction,
                workspace_id: input.workspaceID,
                case_sensitive: input.caseSensitive === true
            }),
            options ?? {}
        );
    }

    /** Escape / the ✕: clears the needle and every count for the workspace. */
    closeTerminalSearch(input: { workspaceID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('terminal-search', { action: 'close', workspace_id: input.workspaceID }),
            options ?? {}
        );
    }

    // ── bulk workspace verbs (the multi-select context menu) ───────────────────────
    //
    // shell-ui.md §5.6's bulk menu variant: ONE dispatch for the whole selection, never N
    // single-workspace commands, so N rows change in a single delta and a half-applied bulk
    // action is impossible. `setBulkColor` with one id is also how a single row's "Color ▸"
    // applies — the store has no single-workspace colour action.

    setBulkColor(
        input: { workspaceIDs: readonly string[]; color: WorkspaceColor },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-bulk-color', { workspace_ids: [...input.workspaceIDs], color: input.color }),
            options ?? {}
        );
    }

    /**
     * "Group N Workspaces…" (§WS-058). The CLI's `group-create` is fire-and-forget and cannot
     * carry members, so this WS-only verb dispatches the same `create-group` action WITH its
     * `initialWorkspaceIDs` — one atomic change, not a create followed by a move.
     */
    createGroupForWorkspaces(
        input: {
            name: string;
            workspaceIDs: readonly string[];
            color?: WorkspaceColor;
            /** app-state-core.md §5.5: the New Group sheet's repository (a registry id) and switch. */
            repoID?: string;
            createWorktree?: boolean;
        },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('create-group-for-workspaces', {
                name: input.name,
                workspace_ids: [...input.workspaceIDs],
                color: input.color,
                repo_id: input.repoID,
                create_worktree: input.repoID === undefined ? undefined : (input.createWorktree ?? false)
            }),
            options ?? {}
        );
    }

    /** `apply` is the state every selected workspace ends at, not a per-row toggle. */
    setBulkLabel(
        input: { workspaceIDs: readonly string[]; label: string; apply: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-bulk-label', {
                workspace_ids: [...input.workspaceIDs],
                label: input.label,
                apply: input.apply
            }),
            options ?? {}
        );
    }

    // ── workspace inspector: repos, associations, worktrees ────────────────────────
    //
    // WS-only and **asynchronous** daemon-side (`daemon/src/ws/repos.ts` — every one shells out
    // to git), which changes nothing here: the reply arrives through `command-reply` when the
    // promise settles, exactly like the content verbs.

    /** The registry plus each repo's RESOLVED worktree base path (the client cannot expand it). */
    listRepos(options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('repo-registry'), options ?? {});
    }

    /**
     * One row per repo association: branch, dirtiness and diff stats. `refresh` re-reads git
     * before replying (what the inspector asks for on open and after a HEAD moves); without it
     * the reply is the daemon watcher's last known values, which its 30 s poll keeps warm.
     */
    workspaceRepoStatus(
        input: { workspaceID: string; refresh?: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('workspace-repo-status', {
                workspace_id: input.workspaceID,
                refresh: input.refresh ?? false
            }),
            options ?? {}
        );
    }

    /** Associate a path: the daemon resolves its repo root and registers the repo if new. */
    addRepoAssociation(
        input: { workspaceID: string; path: string },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('add-repo-association', { workspace_id: input.workspaceID, path: input.path }),
            options ?? {}
        );
    }

    /**
     * Drop an association. `deleteWorktree` additionally runs a NON-forcing `git worktree
     * remove`; git's refusal on a dirty or locked worktree comes back as `{ok:false}` and the
     * association is left in place (a directory nothing points at is worse than a stale row).
     */
    removeRepoAssociation(
        input: { workspaceID: string; associationID: string; deleteWorktree?: boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('remove-repo-association', {
                workspace_id: input.workspaceID,
                association_id: input.associationID,
                delete_worktree: input.deleteWorktree ?? false
            }),
            options ?? {}
        );
    }

    /**
     * `git worktree add` for the CURRENT workspace, then registry + association (GIT-098/099).
     * The new-workspace half of the same flow is `createWorkspace({worktree})`; both take the
     * long timeout because `--update-main` fetches.
     */
    addWorktree(
        input: {
            workspaceID: string;
            repoID?: string;
            repoPath?: string;
            name: string;
            branch?: string;
            updateMain?: boolean;
        },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('workspace-add-worktree', {
                workspace_id: input.workspaceID,
                repo_id: input.repoID,
                repo_path: input.repoPath,
                name: input.name,
                branch: input.branch,
                update_main: input.updateMain ?? false
            }),
            { timeoutMs: options?.timeoutMs ?? WORKTREE_COMMAND_TIMEOUT_MS }
        );
    }

    // ── the repo registry itself (Settings ▸ Repositories) ─────────────────────────
    //
    // graft-git.md §GIT-065…§GIT-072 / §SET-052…§SET-057. These edit the GLOBAL registry the
    // association verbs above point into: a repo can be registered without being associated
    // with any workspace, which is what makes the New Worktree flow's picker non-empty.

    /**
     * Register a repository path. A path already registered as AUTO-DISCOVERED is promoted to
     * manual (§GIT-068) rather than duplicated, so the auto-detect GC can never collect a repo
     * the user asked for by hand; an already-manual one answers `ok` unchanged.
     */
    addRepo(input: { path: string; name?: string | undefined }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('repo-add', { path: input.path, name: input.name }), options ?? {});
    }

    /**
     * Drop a repository. The daemon cascades: every association pointing at it leaves every
     * workspace, and each vanished association's HEAD watcher and graft session are stopped
     * (§GIT-052).
     */
    removeRepo(input: { repoID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('repo-remove', { repo_id: input.repoID }), options ?? {});
    }

    /** Rename the registry's display name; the path is identity and never moves (§GIT-072). */
    renameRepo(input: { repoID: string; name: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('repo-rename', { repo_id: input.repoID, name: input.name }), options ?? {});
    }

    /**
     * Walk `path` (depth 3) and register every checkout not registered yet (§GIT-066/§GIT-067).
     * Takes the long timeout: the walk is filesystem-bound and then runs one `git remote
     * get-url` per new find.
     */
    scanRepos(
        input: { path: string; maxDepth?: number | undefined },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(wirePayload('repo-scan', { path: input.path, max_depth: input.maxDepth }), {
            timeoutMs: options?.timeoutMs ?? WORKTREE_COMMAND_TIMEOUT_MS
        });
    }

    // ── graft (the inspector's toggle, swap prompt and orphan banner) ───────────────
    //
    // graft-git.md §GIT-035…§GIT-051. Association-scoped, unlike the CLI's scope-addressed
    // `graft start` / `graft stop`: the inspector acts on one row, and needs the failure typed
    // (`error_kind`, plus `parent_repo_root` on an `alreadyActive`) to raise the swap prompt.

    /**
     * Live sessions AND interrupted-graft breadcrumbs — the client's initial sync. `refresh`
     * re-scans the registry's repos for breadcrumbs (excluding roots a live session claims), so
     * a repo registered after the daemon booted still surfaces its interrupted graft.
     */
    graftList(input?: { refresh?: boolean | undefined }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('graft-session-list', { refresh: input?.refresh ?? false }),
            options ?? {}
        );
    }

    /** Start mirroring one association's worktree into its parent checkout. */
    graftStart(input: { associationID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('graft-session-start', { association_id: input.associationID }), {
            timeoutMs: options?.timeoutMs ?? WORKTREE_COMMAND_TIMEOUT_MS
        });
    }

    /**
     * Stop + restore. Idempotent daemon-side, which is what makes the retry-an-errored-session
     * path safe: it unwinds whatever the engine still holds even when this client only ever saw
     * a start-failure placeholder (§GIT-037).
     */
    graftStop(input: { associationID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('graft-session-stop', { association_id: input.associationID }), {
            timeoutMs: options?.timeoutMs ?? WORKTREE_COMMAND_TIMEOUT_MS
        });
    }

    /**
     * Replay the stop sequence from a crashed session's breadcrumb. A failure (typically a
     * stash-pop conflict) LEAVES the breadcrumb, so the banner has to come back (§GIT-045).
     */
    graftRecoverOrphan(input: { associationID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('graft-orphan-recover', { association_id: input.associationID }), {
            timeoutMs: options?.timeoutMs ?? WORKTREE_COMMAND_TIMEOUT_MS
        });
    }

    /** Delete the breadcrumb only; the parent's working tree and the stash are left alone. */
    graftDismissOrphan(input: { associationID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('graft-orphan-dismiss', { association_id: input.associationID }),
            options ?? {}
        );
    }

    // ── label presets (Settings ▸ Labels) ──────────────────────────────────────────
    //
    // app-state-core.md §6.4, over the same WS-only channel. `color` is §6.2's one-string
    // encoding: a `WorkspaceColor` raw value (`"blue"`) or a `#rrggbb` hex; absent = gray, the
    // default the CLI's `workspace label` back-fill already uses. The list itself is daemon
    // STATE (`labelPresets` on the mirror, advanced by a `label-presets-changed` delta), so
    // these verbs only push a change — nothing here caches a list.

    /**
     * Append a preset. The daemon refuses a duplicate name rather than no-op'ing silently.
     *
     * `textColor` is §6.2's other colour slot (SET-062): a colour token for an explicit text
     * colour, `null` for AUTO (black/white by the background's luminance), absent to leave it
     * auto. Per SET-059 the daemon applies it only when the add actually created a preset, so a
     * duplicate name can never recolour the preset that already holds it.
     */
    addLabelPreset(
        input: { name: string; color?: string | undefined; textColor?: string | null | undefined },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('add-label-preset', {
                name: input.name,
                color: input.color,
                ...(input.textColor === undefined ? {} : { text_color: input.textColor })
            }),
            options ?? {}
        );
    }

    /**
     * Recolor and/or rename. `id` is the preset's CURRENT name (its identity); `name` absent
     * keeps it, which is what a palette swatch click sends.
     */
    updateLabelPreset(
        input: {
            id: string;
            name?: string | undefined;
            color?: string | undefined;
            /** A colour token, or `null` for AUTO. Absent leaves the stored one alone. */
            textColor?: string | null | undefined;
        },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('update-label-preset', {
                id: input.id,
                name: input.name,
                color: input.color,
                ...(input.textColor === undefined ? {} : { text_color: input.textColor })
            }),
            options ?? {}
        );
    }

    /**
     * Delete a preset. §6.4: this never touches any workspace's `labels` — the label string
     * survives and its chip just renders neutral, so deleting is not a destructive edit of the
     * workspaces wearing it.
     */
    removeLabelPreset(input: { id: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('remove-label-preset', { id: input.id }), options ?? {});
    }

    /**
     * SET-065's reorder, by NAME and target index. The Swift list reordered by drag; the ↑/↓
     * buttons that replace it send the same instruction, and the daemon computes the source
     * position from its own list so a one-delta-stale index cannot scramble the order.
     */
    moveLabelPreset(input: { id: string; index: number }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('move-label-preset', { id: input.id, index: input.index }), options ?? {});
    }

    // ── settings verbs (M8) ────────────────────────────────────────────────────────
    //
    // The daemon owns `~/.config/kelpi/config`: each verb applies a `@kelpi/core/config` writer to
    // the file's current contents, re-reads it, and answers `{ok, settings}` with the re-read
    // snapshot — so the reply is the truth, not an optimistic echo. A `settings-changed`
    // broadcast follows for every OTHER attached client; this client can apply the reply
    // directly (the store dedupes the two).

    /**
     * Bind `action` to `trigger` (a config-file trigger string like `"super+d"`), stealing it
     * from whatever action held it. `trigger: null` removes every trigger the action has.
     */
    setKeybinding(
        input: { action: string; trigger: string | null },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-keybinding', { action: input.action, trigger: input.trigger }),
            options ?? {}
        );
    }

    /** One action back to its shipped triggers, or the whole map when `action` is null. */
    resetKeybindings(
        input: { action?: string | null | undefined } = {},
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('reset-keybindings', { action: input.action ?? null }),
            options ?? {}
        );
    }

    /**
     * One `key = value` general setting. The daemon refuses anything outside
     * config-keybindings.md §1.3's writable list — `theme` included, which the app never
     * writes back to this file.
     */
    setGeneralSetting(
        input: { key: string; value: string | number | boolean },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-general-setting', { key: input.key, value: String(input.value) }),
            options ?? {}
        );
    }

    /**
     * One `key = value` in the **ghostty** config (`WS_WRITABLE_GHOSTTY_KEYS`: `background`,
     * `background-opacity`, `font-family`, `font-size`, `theme`).
     *
     * A separate verb from `setGeneralSetting` because it writes a DIFFERENT FILE — one ghostty
     * owns and from which Kelpi only borrows five keys. `value: null` REMOVES the key, which is
     * how "no explicit background, inherit whatever the theme sets" is expressed; the daemon
     * preserves every unrelated line byte-for-byte and re-reads the file before replying, so a
     * user's hand-maintained ghostty config survives a colour picker intact.
     */
    setGhosttySetting(
        input: { key: string; value: string | number | null },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-ghostty-setting', {
                key: input.key,
                value: input.value === null ? null : String(input.value)
            }),
            options ?? {}
        );
    }

    /**
     * Settings ▸ Profiles (config-keybindings.md §1.6, §9.5): a **whole-set replace**. The
     * daemon drops every `profile` line, keeps all other lines byte-for-byte, and re-emits the
     * set — so the caller must send the complete list, never a patch. Profiles with a blank
     * name and vars with a blank key are dropped by the writer.
     */
    setProfiles(
        input: { profiles: readonly { name: string; env: Readonly<Record<string, string>> }[] },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-profiles', {
                profiles: input.profiles.map((profile) => ({ name: profile.name, env: { ...profile.env } }))
            }),
            options ?? {}
        );
    }

    /** `set-remote-daemons` — the WHOLE §1.7 registry, `setProfiles`-style full replacement. */
    setRemoteDaemons(
        input: { daemons: readonly { name: string; url: string; trustedForNavigation?: boolean }[] },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('set-remote-daemons', {
                daemons: input.daemons.map((daemon) => ({ name: daemon.name, url: daemon.url,
                    ...(daemon.trustedForNavigation !== undefined ? { trustedForNavigation: daemon.trustedForNavigation } : {}) }))
            }),
            options ?? {}
        );
    }

    // ── content-pane verbs (M5) ────────────────────────────────────────────────────
    //
    // The daemon's `ContentService` behind `daemon/src/ws/sync.ts` `CONTENT_COMMANDS`. A
    // subscription is **per connection**: the daemon fans `content-updated` out to the sessions
    // that asked for that pane and to nobody else, and drops every subscription when the socket
    // closes — so a reconnect must re-subscribe (`content/client.ts` does).

    /** Start mirroring a content pane. The reply carries the current state. */
    subscribeContent(input: { paneID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('content-subscribe', { pane_id: input.paneID }), options ?? {});
    }

    /** Stop this connection's event stream for the pane (the pane itself is untouched). */
    unsubscribeContent(input: { paneID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('content-unsubscribe', { pane_id: input.paneID }), options ?? {});
    }

    /** Markdown view ⇄ edit (§4.1). Also flips the pane's `isEditing` in daemon state. */
    setMarkdownMode(
        input: { paneID: string; mode: ContentPaneMode },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('markdown-set-mode', { pane_id: input.paneID, mode: input.mode }),
            options ?? {}
        );
    }

    /** Push the editor buffer to the daemon, which owns the debounced write to disk (§4.2). */
    setContentText(input: { paneID: string; text: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('content-set-text', { pane_id: input.paneID, text: input.text }),
            options ?? {}
        );
    }

    /** Diff: re-run `git diff`. Markdown: re-read the file. Scratchpad: no-op (§5.2). */
    refreshContent(input: { paneID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('diff-refresh', { pane_id: input.paneID }), options ?? {});
    }

    /** Flush the daemon's pending debounced save now (quit flush, mode switch). */
    saveContent(input: { paneID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('markdown-save', { pane_id: input.paneID }), options ?? {});
    }

    /**
     * §3.16 preview font size. The size is absolute; the daemon's reducer clamps it to 8…32 and
     * ignores it for a pane that is editing, so an out-of-range value is a no-op, not an error.
     */
    setContentFontSize(input: { paneID: string; size: number }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(
            wirePayload('content-set-font-size', { pane_id: input.paneID, size: input.size }),
            options ?? {}
        );
    }

    /** A scratchpad's wrap toggle (content-panes.md §7), persisted on the pane. */
    setContentWrap(input: { paneID: string; wrap: boolean }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('content-set-wrap', { pane_id: input.paneID, wrap: input.wrap }), options ?? {});
    }

    // ── csv-pane verbs (#324) ──────────────────────────────────────────────────────
    //
    // The daemon's csv service behind `daemon/src/ws/sync.ts` `CSV_COMMANDS`
    // (`@kelpi/protocol` `csv.ts` states every payload and reply). Like the content verbs they are
    // WS-only and per connection: `csv-updated` is pushed only to sessions subscribed to the pane,
    // and a dropped socket drops the subscription, so `content/csv/csv-client.ts` re-subscribes.
    // Every row index is a LOGICAL row (file order) in `csv-edit` and a VIEW row in `csv-rows`;
    // columns are stable ids everywhere except `column_start` / `insert-column.at`, which are
    // display positions.

    /** Start mirroring a csv pane; the reply carries `{state}` and `csv-updated` follows. */
    csvSubscribe(input: { paneID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('csv-subscribe', { pane_id: input.paneID }), options ?? {});
    }

    csvUnsubscribe(input: { paneID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('csv-unsubscribe', { pane_id: input.paneID }), options ?? {});
    }

    /** Rows in the pane's view order; answers `{rows: CsvRowsReply}`. */
    csvRows(
        input: { paneID: string; start: number; count: number; columnStart?: number; columnCount?: number },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('csv-rows', {
                pane_id: input.paneID,
                start: input.start,
                count: input.count,
                column_start: input.columnStart,
                column_count: input.columnCount
            }),
            options ?? {}
        );
    }

    /** One edit batch, computed against `generation`; answers `{state}`. */
    csvEdit(
        input: { paneID: string; generation: string; ops: readonly JsonObject[] },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('csv-edit', {
                pane_id: input.paneID,
                generation: input.generation,
                ops: input.ops as unknown as JsonValue
            }),
            options ?? {}
        );
    }

    /** `column: null` clears the sort, so it is SENT as null rather than omitted. */
    csvSort(
        input: { paneID: string; column: number | null; direction: 'asc' | 'desc' },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('csv-sort', { pane_id: input.paneID, column: input.column, direction: input.direction }),
            options ?? {}
        );
    }

    /** Count matches; answers `{find: CsvFindReply}` once the count is complete. */
    csvFind(input: { paneID: string; query: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('csv-find', { pane_id: input.paneID, query: input.query }), options ?? {});
    }

    /** The next/previous match from a view position; answers `{step: CsvFindStepReply}`. */
    csvFindStep(
        input: {
            paneID: string;
            query: string;
            direction: 'next' | 'previous';
            from: { view: number; column: number } | null;
        },
        options?: SendOptions
    ): Promise<CommandReply> {
        return this.raw(
            wirePayload('csv-find-step', {
                pane_id: input.paneID,
                query: input.query,
                direction: input.direction,
                from: input.from === null ? undefined : { view: input.from.view, column: input.from.column }
            }),
            options ?? {}
        );
    }

    /** Persist the pane's header-row choice; answers `{state}`. */
    csvSetHeaderRow(input: { paneID: string; on: boolean }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('csv-set-header-row', { pane_id: input.paneID, on: input.on }), options ?? {});
    }

    /** Drop unsaved edits and reload from disk; answers `{state}`. */
    csvDiscard(input: { paneID: string }, options?: SendOptions): Promise<CommandReply> {
        return this.raw(wirePayload('csv-discard', { pane_id: input.paneID }), options ?? {});
    }

    // ── internals ──────────────────────────────────────────────────────────────────

    /**
     * The command is over: its deadline cleared and, if it never reached the wire (the socket was
     * still handshaking or redialing), its frame withdrawn from the connection's queue. A command
     * whose caller was told it timed out or was cut off must never run later behind its back.
     */
    private settle(id: string): void {
        const entry = this.pending.get(id);
        if (entry === undefined) return;
        if (entry.timer !== null) clearTimeout(entry.timer);
        this.pending.delete(id);
        this.connection.withdraw(entry.frame);
    }

    private rejectAll(): void {
        const entries = [...this.pending.entries()];
        this.pending.clear();
        for (const [, entry] of entries) {
            if (entry.timer !== null) clearTimeout(entry.timer);
            this.connection.withdraw(entry.frame);
            entry.reject(new CommandDisconnectedError(entry.command));
        }
    }

    private replayReports(): void {
        const focus = this.lastFocus;
        const visibility = this.lastVisibility;
        if (visibility !== null) this.connection.send(visibilityFrame(visibility));
        // A new connection starts unknown, so only a known focus needs saying again.
        if (this.windowFocused !== undefined) this.connection.send({ type: 'window-focus-report', windowFocused: this.windowFocused });
        if (focus !== null) {
            // `replay`: the daemon records it for this connection but moves nobody's focus, since
            // the report predates this connection's snapshot (workspace-feature.md §12.6).
            this.connection.send({ type: 'focus-report', workspaceID: focus.workspaceID, paneID: focus.paneID, replay: true });
        }
    }
}

function sameVisibility(a: ReportedVisibility, b: ReportedVisibility): boolean {
    if (a.workspaceID !== b.workspaceID || a.documentVisible !== b.documentVisible) return false;
    if (a.visiblePaneIDs.length !== b.visiblePaneIDs.length) return false;
    return a.visiblePaneIDs.every((id, index) => id === b.visiblePaneIDs[index]);
}

export function createCommandClient(connection: KelpiConnection, options: CommandClientOptions = {}): CommandClient {
    return new CommandClient(connection, options);
}
