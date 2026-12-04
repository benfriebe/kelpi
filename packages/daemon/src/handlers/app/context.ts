/**
 * Shared plumbing for the app-level command handlers (socket-handlers.md §5–§11).
 *
 * `HandlerContext` (seams.ts) carries the store + terminal layers every handler family needs.
 * The app family additionally needs a few *injected* collaborators the seam deliberately does
 * not name — git, id minting, the clock, the worktree base-path setting, persistence triggers
 * and client presence. They are constructor options on `createAppHandlers`, so the handler
 * signature stays `CommandHandler<AppContext>` and boot composes the rest.
 *
 * Defaults are honest and headless: a real git service, `crypto.randomUUID` (uppercased, per
 * the wire's Foundation casing), `Date.now`, PTY spawn/kill straight through `ctx.pty`, and
 * "no client is attached" for presence — which per agent-lifecycle.md means notifications DO
 * fire (nobody is watching the pane).
 */

import { newUUID } from '@kelpi/core/codec';
import type { SidebarID } from '@kelpi/core/codec';
import type { JsonObject, JsonValue } from '@kelpi/protocol';

import { INERT_AGENT_LAUNCHER, type AgentLauncher } from '../../agent-launch/index.js';
import type { CommandHandler, HandlerContext, HandlerTable, ReplyHandle } from '../../seams.js';
import type {
    DaemonState,
    DomainAction,
    DomainEvent,
    NewWorkspacePlacement
} from '../../store/index.js';
import {
    createGitService,
    DEFAULT_WORKTREE_BASE_PATH,
    type GitService,
    type BundledWorktreeOps,
    createWorktreeAddGuard,
    type WorktreeAddHooks,
    type WorktreeAddRequest
} from '../../git/index.js';
import { createGraftService, type GraftService } from '../../graft/index.js';
import { createWebPaneService, type WebPaneService } from '../../webpane/service.js';
import { INERT_RUNNING_SCANNER, type RunningScanner } from '../../running/scanner.js';
import { INERT_RUNNING_STOPPER, type RunningStopper } from '../../running/stop.js';
import type { AgentHookEvent } from './agent-events.js';
import { createAgentTurns, type AgentTurns } from './agent-turns.js';
import { BUNDLED_PERMISSIONS_PROVIDER } from '../../plugins/permissions-service.js';
import { INERT_TRANSCRIPT_LOCATOR, type TranscriptLocator } from '../../transcripts/index.js';

export type AppContext = HandlerContext<DaemonState, DomainAction, DomainEvent>;
export type AppHandler = CommandHandler<AppContext>;
export type AppHandlerTable = HandlerTable<AppContext>;

/** What boot must do when a handler creates a pane that needs a live PTY. */
export interface SpawnPaneRequest {
    readonly paneID: string;
    readonly workspaceID: string;
    readonly cwd: string;
    /** The workspace's stored assignment; null = the built-in `default` profile. */
    readonly profileName: string | null;
}

/**
 * The git half of `workspace-create --worktree` (issue #294). `begin()` decides, once per create,
 * how this create runs:
 *
 *   - `detailed: true`: `performWorktreeAdd` with the request's step sink and cancel signal plus
 *     the shared prefetch (what boot composes while bundled git is in charge);
 *   - `detailed: false`: `git.worktreeAdd`, which takes no hooks, so no steps and no cancel. It is
 *     the default (a table built with a stub git keeps driving the stub exactly as before), and
 *     what boot uses while a plugin provider owns `kelpi.git`. The handler then tells the sheet
 *     there are no steps, and makes the request uncancellable, rather than showing a checklist
 *     that never moves and a Cancel that does nothing.
 */
export interface WorktreeCreator {
    begin(): WorktreeCreateRun;
}

/** #388: one `kelpi.agent.permissions` `decide` call, as `decidePermission` started it. */
export interface PermissionDecisionCall {
    /** The provider the call went to: `kelpi.agent.permissions.bundled` or a plugin provider id. */
    readonly provider: string;
    /** The provider's raw result; the handler validates it and owns the deadline. */
    readonly result: Promise<JsonValue>;
}

export interface WorktreeCreateRun {
    readonly detailed: boolean;
    run(request: WorktreeAddRequest, hooks: WorktreeAddHooks): Promise<void>;
}

/**
 * The creator every handler table actually uses: `inner`, behind the one-create-per-(repo, path)
 * and per-(repo, branch) guard (`createWorktreeAddGuard`). A second create for the same worktree
 * path or branch while one runs is refused at once with `WorktreeBusyError`.
 */
function guardedCreator(inner: WorktreeCreator): WorktreeCreator {
    const guard = createWorktreeAddGuard();
    return {
        begin() {
            const run = inner.begin();
            return {
                detailed: run.detailed,
                async run(request, hooks) {
                    const release = guard.acquire(request);
                    try {
                        await run.run(request, hooks);
                    } finally {
                        release();
                    }
                }
            };
        }
    };
}

export interface AppHandlerOptions {
    readonly git?: GitService | undefined;
    /** Defaults to `git.worktreeAdd` without steps or cancellation (see `WorktreeCreator`). */
    readonly worktrees?: WorktreeCreator | undefined;
    /**
     * Worktree cleanup's branch reads and `branch -D` (graft-git.md §8.7), which the `kelpi.git`
     * provider contract has no method for. A getter, read per delete: boot answers null while a
     * plugin provider owns `kelpi.git`. Absent = null (no branch is offered for deletion).
     */
    readonly bundledWorktrees?: (() => BundledWorktreeOps | null) | undefined;
    /** M7 graft engine (`graft-*` verbs). Defaults to one bound to this table's git service. */
    readonly graft?: GraftService | undefined;
    /**
     * M6 web panes (`web-*` verbs). Must be the SAME instance the WS sync hub got, since that
     * is where the Electron host registers; the default is a host-less service, so every verb
     * that needs a real browser answers `no web pane host connected`.
     */
    readonly webPanes?: WebPaneService | undefined;
    /** Mints workspace / pane / group / association ids. Uppercase canonical UUIDs. */
    readonly uuid?: (() => string) | undefined;
    /** Epoch MILLISECONDS (actions convert to the persisted seconds themselves). */
    readonly now?: (() => number) | undefined;
    /** Injected for `nextRandomColor`; deterministic in tests. */
    readonly random?: (() => number) | undefined;
    /**
     * Settings `worktreeBasePath`; `<repo>` + `~` expand per app-state-core §4.2.2.
     *
     * A **function** is the useful form: this table is built once at boot, but the value is a
     * user setting (`worktree-base-path`) that can change at any moment via Settings or a
     * hand-edit. `resolveAppDeps` turns whichever form it is given into a getter, so every
     * `deps.worktreeBasePath` read below is a fresh read and no call site had to change.
     */
    readonly worktreeBasePath?: string | (() => string) | undefined;
    /** Settings `newWorkspacePlacement`. Same live-value reasoning as above. */
    readonly placement?: NewWorkspacePlacement | (() => NewWorkspacePlacement) | undefined;
    /**
     * SET-012's `expand-group-on-workspace-drop`, default true. Same live-getter reasoning as
     * the two above: a Settings write has to reach the very next `workspace-move` without a
     * daemon restart, which is what makes the toggle a behaviour rather than a stored string.
     */
    readonly expandGroupOnDrop?: boolean | (() => boolean) | undefined;
    /** Debounced full-state save (§5 persistState). */
    readonly persist?: (() => void) | undefined;
    /** Immediate save — `session-end` only (issue #178). Defaults to `persist`. */
    readonly persistNow?: (() => void) | undefined;
    /** Spawn a freshly created pane's PTY. Defaults to `ctx.pty.spawn`. */
    readonly spawnPane?: ((request: SpawnPaneRequest, ctx: AppContext) => void) | undefined;
    /** Tear a pane's PTY + VT state down. Defaults to `ctx.pty.kill` + `ctx.term.dispose`. */
    readonly killPane?: ((paneID: string, ctx: AppContext) => void) | undefined;
    /** Sidebar scroll signal for a newly created workspace/group (issue #187). */
    readonly scrollTarget?: ((target: SidebarID) => void) | undefined;
    /** "Any attached client has window focus." Headless default: false ⇒ notify. */
    readonly isAppActive?: (() => boolean) | undefined;
    /**
     * Override the focus half of the suppression matrix. The default derives it from the
     * daemon-canonical focus (`lastActiveWorkspaceID` + the workspace's `focusedPaneID`).
     */
    readonly isPaneFocused?: ((paneID: string, workspaceID: string) => boolean) | undefined;
    /**
     * #372: agent hook events for this pane are dropped. True while its terminal is being
     * restarted on a new host, so the dying agent's `session-end` cannot clear the session the
     * restart is about to resume. Defaults to never.
     */
    readonly agentEventsMuted?: ((paneID: string) => boolean) | undefined;
    /**
     * #472/#483: the per-pane turn memory (agent-lifecycle.md §5.11). Boot shares one instance
     * with the sync hub, so the WS status override disarms what a hook armed. Defaults to a
     * private one, which is all a handler test needs.
     */
    readonly agentTurns?: AgentTurns | undefined;
    /**
     * #387: publish one `agent.event` to plugins (agent-lifecycle.md §7.7). Boot hands it to the
     * plugin service's event bus. It is not a daemon broadcast (never `daemon.agent-event`): it
     * rides the `plugin-event` frame every window session receives, like every plugin event, and
     * only plugin backends and views consume it. Defaults to dropping it.
     */
    readonly emitAgentEvent?: ((event: AgentHookEvent) => void) | undefined;
    /**
     * #388: ask the `kelpi.agent.permissions` provider for a decision on `permission-request`.
     * `signal` aborts when the handler's deadline passes. Defaults to the bundled answer,
     * which always abstains.
     */
    readonly decidePermission?: ((args: JsonObject, signal: AbortSignal) => PermissionDecisionCall) | undefined;
    /** The daemon's log line (#388's permission decisions). Defaults to discarding. */
    readonly log?: ((message: string) => void) | undefined;
    /**
     * Phase 2 Chat: the owner of `Pane.agentTranscriptPath` (`transcripts/locator.ts`). The hook
     * handlers hand it each line's `transcript_path` with the session the line bound, and nudge it
     * on every line so a pane with no transcript is looked up. Boot composes the real one over
     * the host's profiles; the default is inert (keeps nothing, looks nothing up), so a handler
     * test that does not ask for one never touches a disk.
     */
    readonly transcripts?: TranscriptLocator | undefined;
    /** Default columns/rows for a PTY spawned without a client-reported size. */
    readonly defaultCols?: number | undefined;
    readonly defaultRows?: number | undefined;
    /**
     * `workspace-create`'s `start_agent` (wire-protocol.md §6.3, agent-lifecycle.md §6.5): writes
     * the prompt file before anything is created, and is handed the first pane once it has
     * spawned. Absent = `INERT_AGENT_LAUNCHER`, which starts nothing and refuses a prompt (it has
     * nowhere to write one); boot always supplies the real one.
     */
    readonly agentLauncher?: AgentLauncher | undefined;
    /** `running-list`'s scanner (docs/running-services.md); the default finds nothing. */
    readonly running?: RunningScanner | undefined;
    /** `running-stop` and `workspace-delete --stop-services` (docs/running-services.md §6). */
    readonly runningStop?: RunningStopper | undefined;
    /** A pane's shell pid, so a stop never signals one; the default knows none. */
    readonly panePid?: ((paneID: string) => number | undefined) | undefined;
}

export interface AppDeps {
    readonly git: GitService;
    readonly worktrees: WorktreeCreator;
    readonly bundledWorktrees: () => BundledWorktreeOps | null;
    readonly graft: GraftService;
    readonly webPanes: WebPaneService;
    readonly uuid: () => string;
    readonly now: () => number;
    readonly random: () => number;
    readonly worktreeBasePath: string;
    readonly placement: NewWorkspacePlacement;
    readonly expandGroupOnDrop: boolean;
    readonly persist: () => void;
    readonly persistNow: () => void;
    readonly spawnPane: (request: SpawnPaneRequest, ctx: AppContext) => void;
    readonly killPane: (paneID: string, ctx: AppContext) => void;
    readonly scrollTarget: (target: SidebarID) => void;
    readonly isAppActive: () => boolean;
    readonly isPaneFocused: ((paneID: string, workspaceID: string) => boolean) | null;
    readonly agentEventsMuted: (paneID: string) => boolean;
    readonly agentTurns: AgentTurns;
    readonly emitAgentEvent: (event: AgentHookEvent) => void;
    readonly decidePermission: (args: JsonObject, signal: AbortSignal) => PermissionDecisionCall;
    readonly log: (message: string) => void;
    readonly transcripts: TranscriptLocator;
    readonly agentLauncher: AgentLauncher;
    readonly running: RunningScanner;
    readonly runningStop: RunningStopper;
    readonly panePid: (paneID: string) => number | undefined;
}

const noop = (): void => {};

export function resolveAppDeps(options: AppHandlerOptions = {}): AppDeps {
    const persist = options.persist ?? noop;
    const cols = options.defaultCols ?? 80;
    const rows = options.defaultRows ?? 24;
    const git = options.git ?? createGitService();
    return {
        git,
        worktrees: guardedCreator(
            options.worktrees ?? { begin: () => ({ detailed: false, run: (request) => git.worktreeAdd(request) }) }
        ),
        bundledWorktrees: options.bundledWorktrees ?? (() => null),
        // Nothing spawns or watches until a `graft-start` actually runs, so the default is
        // free for the handler families that never touch it.
        graft: options.graft ?? createGraftService({ git }),
        // Same idea: a host-less web-pane service is inert (no timers, no sockets) and answers
        // every browser-bound verb honestly.
        webPanes: options.webPanes ?? createWebPaneService(),
        uuid: options.uuid ?? (() => newUUID()),
        now: options.now ?? (() => Date.now()),
        random: options.random ?? (() => Math.random()),
        // Getters, so a settings change is visible to the very next command without rebuilding
        // the handler table. A plain string/enum still works — it is just a constant getter.
        get worktreeBasePath(): string {
            const value = options.worktreeBasePath;
            if (typeof value === 'function') return value();
            return value ?? DEFAULT_WORKTREE_BASE_PATH;
        },
        get placement(): NewWorkspacePlacement {
            const value = options.placement;
            if (typeof value === 'function') return value();
            return value ?? 'end-of-list';
        },
        get expandGroupOnDrop(): boolean {
            const value = options.expandGroupOnDrop;
            if (typeof value === 'function') return value();
            // Absent = the Swift default and the behaviour this verb had before the setting
            // existed, so a daemon composed without the option is unchanged.
            return value ?? true;
        },
        persist,
        persistNow: options.persistNow ?? persist,
        spawnPane:
            options.spawnPane ??
            ((request, ctx) => {
                ctx.pty.spawn({
                    paneID: request.paneID,
                    cwd: request.cwd,
                    env: [],
                    cols,
                    rows
                });
            }),
        killPane:
            options.killPane ??
            ((paneID, ctx) => {
                ctx.pty.kill(paneID);
                ctx.term.dispose(paneID);
            }),
        scrollTarget: options.scrollTarget ?? noop,
        isAppActive: options.isAppActive ?? (() => false),
        isPaneFocused: options.isPaneFocused ?? null,
        agentEventsMuted: options.agentEventsMuted ?? (() => false),
        agentTurns: options.agentTurns ?? createAgentTurns(),
        emitAgentEvent: options.emitAgentEvent ?? noop,
        decidePermission:
            options.decidePermission ??
            (() => ({ provider: BUNDLED_PERMISSIONS_PROVIDER, result: Promise.resolve({ behavior: 'abstain' }) })),
        log: options.log ?? noop,
        transcripts: options.transcripts ?? INERT_TRANSCRIPT_LOCATOR,
        agentLauncher: options.agentLauncher ?? INERT_AGENT_LAUNCHER,
        running: options.running ?? INERT_RUNNING_SCANNER,
        runningStop: options.runningStop ?? INERT_RUNNING_STOPPER,
        panePid: options.panePid ?? (() => undefined)
    };
}

// ---------------------------------------------------------------------------
// Reply helpers
// ---------------------------------------------------------------------------

/**
 * Success: one `{"ok":true,…}` line, then EOF. A null handle is the legacy fire-and-forget
 * path — the guards and the effect still ran, there is just nobody to tell (§1).
 */
export function ok(reply: ReplyHandle | null, payload: Record<string, unknown> = {}): void {
    if (reply === null) return;
    reply.send({ ok: true, ...payload });
    reply.close();
}

/** Failure: `{"ok":false,"error":…}` plus any typed extras scripts branch on. */
export function fail(
    reply: ReplyHandle | null,
    error: string,
    extra: Record<string, unknown> = {}
): void {
    if (reply === null) return;
    reply.send({ ok: false, error, ...extra });
    reply.close();
}

/** Build a table from `[command, handler]` pairs, rejecting an accidental duplicate. */
export function handlerTable(entries: readonly (readonly [string, AppHandler])[]): AppHandlerTable {
    const table = new Map<string, AppHandler>();
    for (const [command, handler] of entries) {
        if (table.has(command)) throw new Error(`duplicate handler for '${command}'`);
        table.set(command, handler);
    }
    return table;
}
