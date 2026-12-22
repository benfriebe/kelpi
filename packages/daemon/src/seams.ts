// Interface contracts between the daemon's modules. Wave-2 agents implement AGAINST these
// seams; the boot module composes them. Widening a seam is fine (add members), changing a
// signature needs orchestrator sign-off because another agent may already be coding to it.

import type { WireMessage, WsOldTerminalHost } from '@kelpi/protocol';

import type { PushFacts } from './push/words.js';
import type { MouseFormat, MouseTrackingMode } from './term/mouse-modes.js';

// ---------------------------------------------------------------------------
// Control transport (wire-protocol.md)
// ---------------------------------------------------------------------------

/** One reply-capable connection. send() writes a single compact JSON line + \n. */
export interface ReplyHandle {
  /** Serialize + write one JSON line. No-op after close/disconnect. */
  send(payload: Record<string, unknown>): void;
  /** Close the connection (EOF = end-of-reply for the CLI). Idempotent. */
  close(): void;
  /** True once closed or the peer disconnected. */
  readonly closed: boolean;
  /**
   * Fires on peer disconnect (drives web-console --follow subscriber cleanup). For follow
   * streams, `send` is called repeatedly without closing; `close()` is what ends the stream.
   */
  onDisconnect(cb: () => void): void;
  /**
   * Issue #294: an interim progress object for THIS request, delivered only to the connection
   * that asked (a WS `command-progress` frame keyed by the command id). Never settles the reply.
   * Absent on the control socket, whose one-line reply the CLI reads to EOF, so a handler that
   * reports progress calls it as `reply?.progress?.(…)` and the CLI simply gets the reply.
   */
  progress?(payload: Record<string, unknown>): void;
  /**
   * Issue #294: aborted when the requester cancels this request (`workspace-create-cancel` from
   * the same WS session). Absent where no cancel can arrive (the control socket).
   */
  readonly signal?: AbortSignal | undefined;
  /**
   * Issue #294: this request turned out not to be cancellable after all (the worktree create runs
   * through a plugin provider): a later cancel of it answers `cancelled: false`. Absent where no
   * cancel can arrive.
   */
  uncancellable?(): void;
  /**
   * The WS client session that should hear what becomes of this request AFTER its reply: today
   * the `agent-launch` frame of a `workspace-create` that asked for `start_agent`
   * (wire-protocol.md §6.3), which can arrive seconds after the handle has closed. The requesting
   * session, or for a plugin view's request the session of the window hosting that view. Absent
   * on the control socket, which has no session to route to (such outcomes are broadcast).
   */
  readonly originClientID?: string | undefined;
}

/** Dispatch decoded wire messages. reply is null for fire-and-forget commands. */
export interface ControlDispatchItem {
  readonly message: WireMessage;
  readonly reply: ReplyHandle | null;
}
export type ControlDispatcher = ((msg: WireMessage, reply: ReplyHandle | null) => void) & {
  /** One decoded input, including its ordered synthetic session event. */
  dispatchBatch?(items: readonly ControlDispatchItem[]): void;
};

// ---------------------------------------------------------------------------
// PTY layer (terminal-surface.md)
// ---------------------------------------------------------------------------

export interface PtySpawnOptions {
  readonly paneID: string;
  readonly cwd: string;
  readonly env: ReadonlyArray<readonly [string, string]>;
  readonly cols: number;
  readonly rows: number;
  /** Login shell resolved by the caller; undefined = user's default shell. */
  readonly shell?: string | undefined;
  /**
   * A command to host INSTEAD of an interactive shell (CONT-081/CONT-088: `$EDITOR <file>`).
   *
   * The manager runs it as `<shell> -c '<command>'`, the same contract libghostty gives
   * `ghostty_surface_config_s.command` — so the string the Swift app persisted in
   * `Pane.externalEditorCommand` runs here unchanged. The PTY exits when the command does, and
   * that exit is what returns a markdown pane to preview (CONT-091).
   */
  readonly command?: string | undefined;
}

export interface PtyManager {
  /** Idempotent per paneID: first caller wins, racing creators are by design. */
  spawn(opts: PtySpawnOptions): void;
  has(paneID: string): boolean;
  /** Raw bytes to the PTY. Sync-group mirroring happens INSIDE the manager. */
  write(paneID: string, data: Uint8Array | string): void;
  /** Bypass mirroring. A synchronous rejection returns false, including a missing PTY. */
  writeDirect(paneID: string, data: Uint8Array | string): boolean | void;
  resize(paneID: string, cols: number, rows: number): void;
  /** SIGHUP -> short grace -> SIGKILL; never blocks, never serializes teardowns. */
  kill(paneID: string): void;
  killAll(): Promise<void>;
  /** Wholesale-replace the sync group for a workspace; empty set deletes it. */
  setSyncGroup(workspaceID: string, paneIDs: ReadonlySet<string>): void;
  onData(cb: (paneID: string, data: Uint8Array) => void): () => void;
  onExit(cb: (paneID: string, exitCode: number) => void): () => void;
}

// ---------------------------------------------------------------------------
// Terminal state (server-side VT; terminal-surface.md, @xterm/headless + ring buffer)
// ---------------------------------------------------------------------------

export interface VtModes {
  readonly applicationCursorKeys: boolean; // DECCKM
  readonly bracketedPaste: boolean;
  /**
   * DEC mouse tracking (9 / 1000 / 1002 / 1003), in xterm's vocabulary. Optional so every
   * existing `VtModes` literal (tests, fakes, the idle default) stays valid; absent reads as
   * `'none'`, which is what a terminal with no mouse mode set has.
   *
   * Streamed to clients because the port implements mouse REPORTING in its own layer — see
   * `term/mouse-modes.ts` for why the engine cannot.
   */
  readonly mouseTracking?: MouseTrackingMode | undefined;
  /** Coordinate encoding (1005 / 1006 / 1015 / 1016). Absent reads as `'x10'`. */
  readonly mouseFormat?: MouseFormat | undefined;
  /**
   * Kitty keyboard protocol flags negotiated for the ACTIVE screen (§TERM-030).
   *
   * Streamed to clients for the same reason as the mouse pair: the port encodes key events in
   * its own layer because the engine registers no `keyup` listener at all, so the client has to
   * be told which enhancements the application asked for. Optional so every existing `VtModes`
   * literal stays valid; absent reads as `0` — "protocol off, legacy encoding".
   */
  readonly kittyKeyboardFlags?: number | undefined;
}

export interface TerminalStateService {
  attach(paneID: string, cols: number, rows: number): void;
  feed(paneID: string, data: Uint8Array): void;
  resize(paneID: string, cols: number, rows: number): void;
  /** Plain-text read; viewport only, or including scrollback. */
  capture(paneID: string, opts: { scrollback: boolean }): string;
  /** Serialized state a fresh client renderer replays to reconstruct the screen. */
  snapshot(paneID: string): { data: Uint8Array; cols: number; rows: number };
  modes(paneID: string): VtModes;
  dispose(paneID: string): void;
}

/** Encodes pane-send / pane-send-key semantics on top of PtyManager + VT modes. */
export interface TerminalInput {
  /** Paste pipeline (bracketed-paste wrap when the app requested it, control-byte
   *  filtering), then Enter as a separate keystroke unless bare. `mirror` (default false)
   *  sends the bytes through the sync-group fan-out too: text committed outside a keystroke
   *  such as a drag-drop is mirrored (terminal-surface.md §8.2 item 2, §12.4, #51), while
   *  programmatic sends never are. */
  sendText(paneID: string, text: string, opts: { bare: boolean; mirror?: boolean }): boolean | void;
  /** Named keys per wire-protocol.md §5.6; arrows consult live DECCKM state. */
  sendNamedKey(paneID: string, key: string): void;
  /** One printable character typed as a keypress: no paste envelope and no Enter, so a TUI menu
   *  that acts on a key (an agent's `1. Yes`) sees a key rather than a paste. */
  sendKeystroke(paneID: string, key: string): void;
}

// ---------------------------------------------------------------------------
// Domain store (workspace-feature.md, app-state-core.md; shapes owned by store/types.ts)
// ---------------------------------------------------------------------------

export interface DomainStore<State, Action, Event> {
  getState(): State;
  /** Actions are applied synchronously; per-workspace ordering is the store's job. */
  dispatch(action: Action): void;
  /** Batched mutation events, in order, after each dispatch. */
  subscribe(listener: (events: readonly Event[]) => void): () => void;
}

// ---------------------------------------------------------------------------
// Persistence (persistence.md)
// ---------------------------------------------------------------------------

export interface Persistence<Snapshot> {
  /** null = fresh install (including unreadable DB, which must NOT be deleted). */
  load(): Snapshot | null;
  /** Debounced (500ms) coalescing save. */
  scheduleSave(snapshot: Snapshot): void;
  /** Synchronous flush of any pending save (SIGTERM path). */
  flush(): void;
  close(): void;
}

/**
 * "Is my state actually being written?" — one answer, surfaced by `ping`, `kelpid status` and the
 * shutdown message.
 *
 * This exists because the alternative was observed in production: a daemon whose database could
 * not be opened ran all day, answered every health check cheerfully, and lost every workspace on
 * restart. Anything that reports daemon health MUST report this beside it.
 */
export interface PersistenceHealth {
  /** The database file, or `:memory:`. */
  readonly path: string;
  /** A usable handle is open. */
  readonly available: boolean;
  /** Something has failed: what is on disk does not match memory. */
  readonly degraded: boolean;
  /** Which phase broke it, when one did. */
  readonly phase: 'open' | 'load' | 'save' | null;
  /** Human-readable failure text (the fs/sqlite message), when degraded. */
  readonly error: string | null;
  /** `EACCES` / `EPERM` / `EROFS` / `ERR_SQLITE_ERROR` …, when the failure carried one. */
  readonly errno: string | null;
  /** Writes that threw since boot. */
  readonly failedSaves: number;
  /** Epoch ms of the last write that reached the file; null when none ever did. */
  readonly lastSaveAt: number | null;
}

/** #372: the terminal hosts a daemon runs its PTYs in, as `ping` reports them. */
export interface TerminalHostsReport {
  /** Where new terminals start; null when they run in-process. */
  readonly current: { readonly pid: number; readonly protocol: number; readonly version: string } | null;
  /** Older hosts still draining (`docs/terminal-host.md` §11). */
  readonly old: readonly WsOldTerminalHost[];
}

/** What `restart-old-terminals` did (#372). */
export interface RestartOldTerminalsOutcome {
  /** Panes that got a fresh shell on the current host. */
  readonly panes: number;
  /** Of those, panes a resume command was typed into. */
  readonly resumed: number;
}

// ---------------------------------------------------------------------------
// Command handlers (socket-handlers.md)
// ---------------------------------------------------------------------------

/**
 * The extras a broadcast can carry beside its event, for one consumer each and never sent to a
 * client.
 */
export interface BroadcastOptions {
  /**
   * An agent `notification`'s facts for the phone push's own words (`push/words.ts`): the
   * workspace's name as its title, what the agent wants as its body. The broadcast itself, and
   * so every window's banner, keeps the event's title and body (agent-lifecycle.md §7.8).
   */
  readonly push?: PushFacts | undefined;
}

/** Everything a handler may touch. Boot composes the concrete instance. */
export interface HandlerContext<State, Action, Event> {
  /** Refuse destructive close commands when a daemon-owned document cannot be saved. */
  readonly prepareDocumentClose?: ((paneIDs: readonly string[]) => void) | undefined;
  readonly store: DomainStore<State, Action, Event>;
  readonly pty: PtyManager;
  readonly term: TerminalStateService;
  readonly input: TerminalInput;
  /** Version info for ping. */
  readonly version: { version: string; build: string; protocol: number };
  /**
   * Broadcast a daemon-level event to attached WS clients (notifications etc). `options` carries
   * what only the phone push of a `notification` uses; the event every client gets is the same
   * with or without it.
   */
  readonly broadcast: (event: Record<string, unknown>, options?: BroadcastOptions) => void;
  /**
   * Persistence health for `ping`. Optional so handler-level tests need not compose a database;
   * boot always supplies it, and `ping` reports "unknown" rather than "fine" without it.
   */
  readonly persistenceHealth?: (() => PersistenceHealth) | undefined;
  /** #372: the terminal hosts, for `ping`. Absent: PTYs run in-process, nothing to report. */
  readonly terminalHosts?: (() => TerminalHostsReport) | undefined;
  /** #372: `restart-old-terminals`. Absent: there is no terminal host, so nothing is old. */
  readonly restartOldTerminals?: (() => Promise<RestartOldTerminalsOutcome>) | undefined;
  /** The kernel-reported primary HTTP bind, read live after the listener starts. */
  readonly httpEndpoint?: (() => { readonly host: string; readonly port: number } | undefined) | undefined;
  /**
   * §SET-021 / §AGNT-005: what happened to the optional TCP control listener — the port the
   * config asked for, the port that is actually listening, and the bind error when there isn't
   * one. Optional for the same reason `persistenceHealth` is (a handler test composes no
   * transport); absent means "nothing to say", not "everything is fine".
   */
  readonly controlTransport?:
    | (() => {
        readonly tcp: {
          readonly requested: number;
          readonly bound: number | null;
          readonly error: string | null;
          readonly host: string;
        } | null;
        /**
         * The CLI-compat socket's bind failure (typically: another Kelpi owns `/tmp/nex.sock`),
         * or null/absent while it is serving. A degraded compat socket is not a degraded
         * daemon, panes still route here via their injected `KELPI_SOCKET`, but `kelpi doctor`
         * and `kelpid status` must be able to say where plain-terminal commands are going.
         */
        readonly compat?: { readonly path: string; readonly error: string } | null;
        /** The `KELPI_SOCKET` value injected into pane environments, or null when none is. */
        readonly paneRoute?: string | null;
      })
    | undefined;
}

export type CommandHandler<Ctx> = (msg: WireMessage, ctx: Ctx, reply: ReplyHandle | null) => void;

/** Each handler family exports one of these; boot merges them into the dispatcher. */
export type HandlerTable<Ctx> = ReadonlyMap<string, CommandHandler<Ctx>>;
