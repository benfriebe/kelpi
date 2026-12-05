/**
 * Daemon domain state, actions and delta events.
 *
 * Specs: docs/workspace-feature.md (per-workspace state + actions),
 * docs/app-state-core.md (app-level state, groups, sidebar order, labels, boot),
 * docs/pane-layout.md (layout invariants — algorithms live in @kelpi/core/layout).
 *
 * Everything here is data only: the reducers (`./reducers/`) are pure
 * `(state, action) => state`, the store (`./store.ts`) turns each dispatch into a batch of
 * `DomainEvent`s, and side effects (PTY spawn/kill, git, persistence) are the caller's job —
 * handlers read the events (or already know what they dispatched) and act.
 *
 * Time: every action that timestamps carries `now` in **epoch milliseconds** (JS-native).
 * Persisted timestamps (`createdAt`, `lastActivityAt`, `lastAccessedAt`) are stored as epoch
 * *seconds* (the Swift/GRDB encoding); the transient `agentStartedAt` keeps the epoch-ms
 * contract declared by @kelpi/core/agent.
 */

import type { AgentEvent, AgentKind, AgentTurnMemory } from '@kelpi/core/agent';
import type { IconRef, SidebarID, WebTab } from '@kelpi/core/codec';
import type { PullRequestState, WorkspacePullRequest } from '@kelpi/core/git';
import type {
    Direction,
    DropZone,
    Pane,
    PaneLayout,
    PaneStatus,
    PaneType,
    PredefinedLayoutKind,
    SplitDirection
} from '@kelpi/core/layout';
import type { WorkspaceColor } from '@kelpi/protocol';

export type { AgentKind, Direction, DropZone, IconRef, Pane, PaneLayout, PaneStatus, PaneType };
export type { PredefinedLayoutKind, SidebarID, SplitDirection, WebTab, WorkspaceColor };
export type { PullRequestState, WorkspacePullRequest };

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** Sidecar for `.web` panes; only tabs/activeTabID/isPrivate persist (§1.8). */
export interface WebPaneState {
    readonly tabs: readonly WebTab[];
    readonly activeTabID: string | null;
    readonly isPrivate: boolean;
}

/** Captured at close time so `reopen-closed-pane` can rebuild the pane (§1.4). */
export interface ClosedPaneSnapshot {
    readonly unavailable?: { readonly type: string; readonly pluginJSON: string | null };
    readonly plugin?: import('@kelpi/protocol').PluginPaneDescriptor;
    readonly workingDirectory: string;
    readonly label: string | null;
    readonly type: PaneType;
    readonly filePath: string | null;
    readonly scratchpadContent: string | null;
    /** #324: a csv pane's header-row choice survives a close + reopen. */
    readonly csvHeaderRow: boolean;
    /** A terminal pane's own text size survives a close + reopen too; null = follows the default. */
    readonly terminalFontSize: number | null;
    /** A scratchpad's wrap toggle survives a close + reopen as well. */
    readonly scratchpadWrap: boolean;
    readonly agentSessionID: string | null;
    readonly agentKind: AgentKind | null;
    /** The profile the recorded agent session was launched under; reopen resumes with it. */
    readonly agentProfileName: string | null;
    readonly markdownFontSize: number;
    /** null for private web panes — their tabs are deliberately dropped at close. */
    readonly webState: WebPaneState | null;
}

export interface RepoAssociation {
    readonly id: string;
    readonly repoID: string;
    readonly worktreePath: string;
    readonly branchName: string | null;
    readonly isAutoDetected: boolean;
}

export interface Repo {
    readonly id: string;
    readonly path: string;
    readonly name: string;
    readonly remoteURL: string | null;
    /** Epoch seconds. */
    readonly lastAccessedAt: number;
    readonly isAutoDiscovered: boolean;
}

export interface WorkspaceGroup {
    readonly id: string;
    readonly name: string;
    readonly color: WorkspaceColor | null;
    readonly isCollapsed: boolean;
    /** Member workspace ids in sidebar render order. */
    readonly childOrder: readonly string[];
    /** Epoch seconds. */
    readonly createdAt: number;
    readonly icon: IconRef | null;
    /**
     * app-state-core.md §5.5: the group's default repository, a `Repo.id` in the registry, or
     * null. A workspace created in the group starts with this repo associated. Removing the
     * repo from the registry clears it (the reducer's `remove-repo` cascade).
     */
    readonly repoID: string | null;
    /**
     * §5.5: new workspaces in the group create a worktree off the latest `origin/<default>`
     * (update main) rather than only associating the repo. Only ever true while `repoID` is
     * set: clearing the repo clears this too, so a stale switch can never outlive its repo.
     */
    readonly createWorktree: boolean;
}

export type LabelColor =
    | { readonly kind: 'named'; readonly color: WorkspaceColor }
    | { readonly kind: 'custom'; readonly hex: string };

export interface LabelPreset {
    /** Identity: unique, case-sensitive. */
    readonly name: string;
    readonly color: LabelColor;
    /** null = auto black/white by luminance. */
    readonly textColor: LabelColor | null;
}

/**
 * workspace-feature.md §12: the layout tuple a BACKGROUND tab keeps while another tab is on
 * screen. The on-screen tab has none: its tuple is the workspace's own `layout`,
 * `focusedPaneID`, `focusHistory`, `zoomedPaneID`, `savedLayout` and `currentLayoutIndex`,
 * which every pane and layout reducer already reads and writes.
 */
export interface TabLayoutStash {
    readonly layout: PaneLayout;
    readonly focusedPaneID: string | null;
    readonly focusHistory: readonly string[];
    readonly zoomedPaneID: string | null;
    readonly savedLayout: PaneLayout | null;
    readonly currentLayoutIndex: number | null;
}

/**
 * §12: one tab of a workspace. Every workspace has at least one, and each tab owns its own
 * layout tree, so splits work inside every tab. The panes themselves stay in the workspace's
 * `panes` lane whichever tab shows them: a tab is a view onto some of them, never their owner.
 */
export interface WorkspaceTab {
    readonly id: string;
    /** null = named after its focused pane, as the tab bar shows it. */
    readonly name: string | null;
    /** null exactly for the tab on screen (`activeTabID`); see `TabLayoutStash`. */
    readonly stash: TabLayoutStash | null;
    /** False until the tab is first shown: an agent's background tab starts unvisited. */
    readonly seen: boolean;
}

/** Per-workspace state (§1.9). Fields flagged TRANSIENT never reach `PersistedSnapshot`. */
export interface WorkspaceState {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly color: WorkspaceColor;
    readonly icon: IconRef | null;
    /** null == the built-in "default" profile baseline. */
    readonly profileName: string | null;
    /** Muted: the workspace's agents raise no attention signals (agent-lifecycle §7.6). */
    readonly muted: boolean;
    /**
     * agent-lifecycle §5.10: the row menu's Status, a pane's three statuses set by hand on the
     * whole workspace. Persisted, unlike a pane's: it describes no PTY, so a restart has nothing
     * to reset it for. Only a visit clears it, and only `waitingForInput`.
     */
    readonly status: PaneStatus;
    /** Visible panes, append order. */
    readonly panes: readonly Pane[];
    /** TRANSIENT: off-layout panes whose PTYs stay alive (`kelpi open --here` sources). */
    readonly parkedPanes: readonly Pane[];
    /** §12: the tabs, in tab-bar order. Never empty. */
    readonly tabs: readonly WorkspaceTab[];
    /** §12: the tab on screen, whose tree is `layout`. Always one of `tabs`. */
    readonly activeTabID: string;
    /** The ON-SCREEN tab's tree; background tabs keep theirs in `WorkspaceTab.stash`. */
    readonly layout: PaneLayout;
    readonly focusedPaneID: string | null;
    /** TRANSIENT: most-recent last, max 8, deduped. */
    readonly focusHistory: readonly string[];
    readonly repoAssociations: readonly RepoAssociation[];
    /** TRANSIENT: max 10, oldest dropped. */
    readonly recentlyClosedPanes: readonly ClosedPaneSnapshot[];
    /** Keyed by pane id; tabs/active/private persist, the rest is runtime state. */
    readonly webPanes: Readonly<Record<string, WebPaneState>>;
    /** TRANSIENT */
    readonly zoomedPaneID: string | null;
    /** TRANSIENT: pre-zoom layout; the un-zoomed tree is what gets persisted. */
    readonly savedLayout: PaneLayout | null;
    /** TRANSIENT */
    readonly searchingPaneID: string | null;
    /** TRANSIENT */
    readonly searchNeedle: string;
    /** TRANSIENT */
    readonly searchTotal: number | null;
    /** TRANSIENT */
    readonly searchSelected: number | null;
    /** TRANSIENT: index into the predefined-layout cycle; null = hand-modified layout. */
    readonly currentLayoutIndex: number | null;
    /** Epoch seconds. */
    readonly createdAt: number;
    /** Epoch seconds. */
    readonly lastAccessedAt: number;
    readonly labels: readonly string[];
    /**
     * app-state-core.md §2.9: the workspaces nested under this one, in sidebar order. A nested
     * workspace appears here and nowhere else (not in `topLevelOrder`, not in a group), so it
     * follows its parent wherever the parent sits. Nesting is one level deep: a workspace that
     * is itself nested never has children of its own.
     */
    readonly childOrder: readonly string[];
    /** §2.9: the parent's disclosure state; collapsed hides the nested rows. */
    readonly childrenCollapsed: boolean;
    /** TRANSIENT */
    readonly isSyncInputActive: boolean;
    /** TRANSIENT: a set, stored as an ordered array so events/snapshots stay plain JSON. */
    readonly syncInputExcluded: readonly string[];
    /**
     * TRANSIENT (§1.11, §11): the GitHub PRs for this workspace's association branches, as the
     * daemon's poller last found them, sorted by aggregate rank then newest first. Empty until
     * the first lookup after start, and whenever lookups are off or `gh` is unavailable.
     */
    readonly pullRequests: readonly WorkspacePullRequest[];
}

export interface DaemonState {
    /** Flat insertion order (identity lookups); sidebar order lives in `topLevelOrder`. */
    readonly workspaces: readonly WorkspaceState[];
    readonly groups: readonly WorkspaceGroup[];
    /** The sidebar's top level: ungrouped workspaces and group headers, interleaved. */
    readonly topLevelOrder: readonly SidebarID[];
    /**
     * The active workspace is per-CLIENT in the new architecture (PLAN.md); the daemon keeps
     * the last-active id so a fresh client restores where the user left off, and so
     * workspace-scoped CLI fallbacks keep the Swift app's semantics.
     */
    readonly lastActiveWorkspaceID: string | null;
    readonly repos: readonly Repo[];
    readonly labelPresets: readonly LabelPreset[];
    /**
     * app-state-core.md §6.5 / §13 — the one-shot legacy-label → preset marker. Persisted
     * (appState key `kelpid.labelPresetsMigrated`), server-only: `serializeState` never sends it.
     * Once true the boot back-fill never runs again, so a preset the user deletes while its
     * label is still applied somewhere is not resurrected by the next launch.
     */
    readonly labelPresetsMigrated: boolean;
    /** Environment, not persisted: the default cwd for new panes. */
    readonly homeDirectory: string;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export type WorkspaceLabelOp = 'set' | 'add' | 'remove' | 'clear';
export type GroupSortKey = 'name' | 'last-activity' | 'last-accessed';
export type NewWorkspacePlacement = 'end-of-list' | 'near-selection';

/**
 * Every id a reducer needs is pre-minted by the caller (the wire handlers reply with the
 * real pane/workspace id before the effect runs — wire-protocol.md §pre-minted UUIDs), which
 * also keeps the reducers pure and trivially testable.
 */
/** What `applyLoadReset` clears on a pane, and `pane-agent-state-restored` puts back. */
export type RestoredAgentState = Pick<Pane, 'status' | 'agentSessionID' | 'agentStartedAt' | 'backgroundTaskCount'>;

export type DomainAction =
    | {
          readonly type: 'create-plugin-pane';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly title: string;
          readonly plugin: import('@kelpi/protocol').PluginPaneDescriptor;
          readonly now: number;
          /**
           * #298: the pane to split beside (`kelpi plugin open` names the caller). Absent, or
           * not a visible pane, splits the focused pane as always.
           */
          readonly sourcePaneID?: string | undefined;
          /** #298: false opens the pane in the background; see `create-pane`. */
          readonly focus?: boolean | undefined;
      }
    | { readonly type: 'set-plugin-pane-state'; readonly paneID: string; readonly plugin: import('@kelpi/protocol').PluginPaneDescriptor }
    // ── boot / wholesale ────────────────────────────────────────────────────
    | { readonly type: 'replace-state'; readonly state: DaemonState }

    // ── workspace lifecycle ────────────────────────────────────────────────
    | {
          readonly type: 'create-workspace';
          readonly id: string;
          readonly paneID: string;
          readonly name: string;
          readonly now: number;
          readonly color?: WorkspaceColor | undefined;
          readonly workingDirectory?: string | undefined;
          readonly groupID?: string | undefined;
          /**
           * §2.9: nest the new workspace under this one. Wins over `groupID` (the child follows
           * its parent's placement); a missing or already-nested parent falls back to `groupID`.
           */
          readonly parentID?: string | undefined;
          /**
           * With `focus: false` and a valid one-level parent, start the parent collapsed if it
           * has no children yet, otherwise keep its disclosure state; group visibility is kept.
           */
          readonly collapseParent?: boolean | undefined;
          readonly profileName?: string | null | undefined;
          readonly muted?: boolean | undefined;
          readonly icon?: IconRef | null | undefined;
          /**
           * Keep the name whole: a leading emoji stays in it instead of being lifted into the
           * icon (`liftLeadingIcon`). Only a caller that said so (`keep_emoji`) passes true.
           */
          readonly keepEmoji?: boolean | undefined;
          readonly labels?: readonly string[] | undefined;
          readonly placement?: NewWorkspacePlacement | undefined;
          readonly repoAssociations?: readonly RepoAssociation[] | undefined;
          /**
           * #307: false creates the workspace in the BACKGROUND: `lastActiveWorkspaceID` stays
           * where it is, and the new row is appended to the end of its scope whatever
           * `placement` says (a "near selection" anchor that never moves would stack a run of
           * agent creates in reverse). Absent means switch, which is what every internal
           * dispatcher has always meant; only the wire handler passes false.
           */
          readonly focus?: boolean | undefined;
      }
    | { readonly type: 'delete-workspace'; readonly id: string }
    | { readonly type: 'delete-workspaces'; readonly ids: readonly string[] }
    | {
          readonly type: 'rename-workspace';
          readonly id: string;
          readonly name: string;
          /**
           * Keep the name whole: a leading emoji stays in it instead of being lifted into the
           * icon (`liftLeadingIcon`). Only a caller that said so (`keep_emoji`) passes true.
           */
          readonly keepEmoji?: boolean | undefined;
      }
    | { readonly type: 'set-workspace-color'; readonly id: string; readonly color: WorkspaceColor }
    | { readonly type: 'set-workspace-icon'; readonly id: string; readonly icon: IconRef | null }
    | {
          readonly type: 'set-workspace-profile';
          readonly id: string;
          readonly profileName: string | null;
      }
    | { readonly type: 'set-workspace-muted'; readonly id: string; readonly muted: boolean }
    | { readonly type: 'set-workspace-status'; readonly id: string; readonly status: PaneStatus }
    | { readonly type: 'clear-workspace-status'; readonly id: string }
    | {
          readonly type: 'workspace-labels';
          readonly id: string;
          readonly op: WorkspaceLabelOp;
          readonly values: readonly string[];
          /** CLI parity: `set`/`add` back-fill a gray preset for every introduced label. */
          readonly backfillPresets?: boolean | undefined;
      }
    | { readonly type: 'set-active-workspace'; readonly id: string; readonly now: number }
    | { readonly type: 'move-workspace'; readonly id: string; readonly toIndex: number }
    | {
          readonly type: 'move-workspace-to-group';
          readonly id: string;
          readonly groupID: string | null;
          readonly index?: number | null | undefined;
          readonly expandOnDrop?: boolean | undefined;
      }
    | {
          readonly type: 'move-workspaces-to-group';
          readonly ids: readonly string[];
          readonly groupID: string | null;
          readonly index?: number | null | undefined;
      }
    /**
     * §2.9: nest workspaces under `parentID` at `index` (post-remove; append when absent), or
     * reorder them within it. A no-op when the parent is missing, is itself nested or is among
     * `ids`, or when any moving workspace has children of its own (nesting is one level).
     * Un-nesting is `move-workspace(s)-to-group`, which detaches from every parent.
     */
    | {
          readonly type: 'nest-workspaces';
          readonly ids: readonly string[];
          readonly parentID: string;
          readonly index?: number | null | undefined;
      }
    | { readonly type: 'set-workspace-children-collapsed'; readonly id: string; readonly collapsed: boolean }
    | {
          readonly type: 'set-bulk-color';
          readonly ids: readonly string[];
          readonly color: WorkspaceColor;
      }
    | {
          readonly type: 'set-bulk-label';
          readonly ids: readonly string[];
          readonly label: string;
          readonly apply: boolean;
      }

    // ── groups ─────────────────────────────────────────────────────────────
    | {
          readonly type: 'create-group';
          readonly id: string;
          readonly name: string;
          readonly now: number;
          readonly color?: WorkspaceColor | null | undefined;
          readonly insertAfter?: SidebarID | null | undefined;
          readonly initialWorkspaceIDs?: readonly string[] | undefined;
          readonly placement?: NewWorkspacePlacement | undefined;
          /** §5.5: the New Group sheet's optional repository and worktree switch. */
          readonly repoID?: string | null | undefined;
          readonly createWorktree?: boolean | undefined;
          /**
           * Keep the name whole: a leading emoji stays in it instead of being lifted into the
           * icon (`liftLeadingIcon`). Only a caller that said so (`keep_emoji`) passes true.
           */
          readonly keepEmoji?: boolean | undefined;
      }
    | {
          readonly type: 'rename-group';
          readonly id: string;
          readonly name: string;
          /**
           * Keep the name whole: a leading emoji stays in it instead of being lifted into the
           * icon (`liftLeadingIcon`). Only a caller that said so (`keep_emoji`) passes true.
           */
          readonly keepEmoji?: boolean | undefined;
      }
    /**
     * §5.5: set or clear the group's default repository. `createWorktree` absent keeps the
     * current switch; `repoID: null` always clears the switch with it. A `repoID` the registry
     * does not hold is a no-op, like every other dangling reference in this reducer.
     */
    | {
          readonly type: 'set-group-repo';
          readonly id: string;
          readonly repoID: string | null;
          readonly createWorktree?: boolean | undefined;
      }
    | {
          readonly type: 'set-group-color';
          readonly id: string;
          readonly color: WorkspaceColor | null;
      }
    | { readonly type: 'set-group-icon'; readonly id: string; readonly icon: IconRef | null }
    | { readonly type: 'toggle-group-collapse'; readonly id: string }
    | { readonly type: 'set-group-collapsed'; readonly id: string; readonly collapsed: boolean }
    | { readonly type: 'delete-group'; readonly id: string; readonly cascade: boolean }
    | { readonly type: 'move-group'; readonly id: string; readonly toIndex: number }
    | { readonly type: 'reorder-group'; readonly id: string; readonly order: readonly string[] }
    | {
          readonly type: 'sort-group';
          readonly id: string;
          readonly by: GroupSortKey;
          readonly descending?: boolean | undefined;
      }

    // ── label presets ──────────────────────────────────────────────────────
    | { readonly type: 'add-label-preset'; readonly name: string; readonly color: LabelColor }
    | {
          readonly type: 'update-label-preset';
          readonly id: string;
          readonly name: string;
          readonly color: LabelColor;
      }
    | {
          readonly type: 'set-label-preset-text-color';
          readonly id: string;
          readonly textColor: LabelColor | null;
      }
    | { readonly type: 'remove-label-preset'; readonly id: string }
    | { readonly type: 'move-label-preset'; readonly from: number; readonly to: number }
    | { readonly type: 'set-label-presets'; readonly presets: readonly LabelPreset[] }
    /**
     * app-state-core.md §6.5 — flip the one-shot legacy-label → preset marker. Dispatched by
     * the boot migration (`boot/labels.ts`) AFTER the back-fill presets have landed, so a crash
     * between the two leaves the migration still pending rather than half-done.
     */
    | { readonly type: 'set-label-presets-migrated' }

    // ── repo registry / associations ───────────────────────────────────────
    | { readonly type: 'add-repo'; readonly repo: Repo }
    | { readonly type: 'remove-repo'; readonly id: string }
    | { readonly type: 'rename-repo'; readonly id: string; readonly name: string }
    | {
          readonly type: 'set-repo-remote-url';
          readonly id: string;
          readonly remoteURL: string | null;
      }
    /**
     * graft-git.md §GIT-068: adding a repo that is already registered as AUTO-DISCOVERED
     * promotes it (`isAutoDiscovered = false`), so the auto-unlink GC can never collect a repo
     * the user asked for by hand. An already-manual repo is left alone by the caller.
     */
    | {
          readonly type: 'set-repo-auto-discovered';
          readonly id: string;
          readonly isAutoDiscovered: boolean;
      }
    | {
          readonly type: 'add-repo-association';
          readonly workspaceID: string;
          readonly association: RepoAssociation;
      }
    | {
          readonly type: 'remove-repo-association';
          readonly workspaceID: string;
          readonly associationID: string;
      }
    | {
          readonly type: 'set-repo-association-branch';
          readonly workspaceID: string;
          readonly associationID: string;
          readonly branchName: string | null;
      }
    /** §7.17: replace the workspace's PR list (the poller dispatches only on a change). */
    | {
          readonly type: 'set-workspace-pull-requests';
          readonly id: string;
          readonly pullRequests: readonly WorkspacePullRequest[];
      }

    // ── panes ──────────────────────────────────────────────────────────────
    | {
          readonly type: 'create-pane';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly now: number;
          readonly label?: string | null | undefined;
          readonly workingDirectory?: string | null | undefined;
          /**
           * #295: false opens the pane in the BACKGROUND (focus and its history untouched, as
           * long as the workspace has a visible focused pane to keep). Absent means focus, which
           * is what every internal dispatcher has always meant; only the wire handlers pass false.
           */
          readonly focus?: boolean | undefined;
          /** A split placed in a tab of its own keeps its source's size, as a split does. */
          readonly terminalFontSize?: number | null | undefined;
      }
    | {
          readonly type: 'split-pane';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly direction: SplitDirection;
          readonly now: number;
          readonly sourcePaneID?: string | undefined;
          /**
           * Where the source's shell really is, when the handler could ask the OS
           * (`liveWorkingDirectory`). Absent = inherit the source's stored directory.
           */
          readonly workingDirectory?: string | undefined;
          readonly label?: string | null | undefined;
          /** #295: false opens the pane in the background; see `create-pane`. */
          readonly focus?: boolean | undefined;
      }
    | {
          readonly type: 'split-pane-at-path';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly path: string;
          readonly now: number;
          readonly direction?: SplitDirection | undefined;
          readonly label?: string | null | undefined;
          /**
           * #295: the pane to split. Absent splits the FOCUSED pane (the original contract), so a
           * background split names its source here instead of focusing it first.
           */
          readonly sourcePaneID?: string | undefined;
          /** #295: false opens the pane in the background; see `create-pane`. */
          readonly focus?: boolean | undefined;
      }
    | { readonly type: 'close-pane'; readonly workspaceID: string; readonly paneID: string }
    | {
          readonly type: 'set-pane-label';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly label: string | null;
      }
    | { readonly type: 'park-pane'; readonly workspaceID: string; readonly paneID: string }
    | {
          readonly type: 'unpark-pane';
          readonly workspaceID: string;
          readonly paneID: string;
          /** Visible pane whose leaf is replaced; defaults to a split of the focused pane. */
          readonly replacePaneID?: string | undefined;
      }
    | {
          readonly type: 'move-pane-adjacent';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly targetPaneID: string;
          readonly zone: DropZone;
          /** #295: false moves the pane without focusing it; absent focuses it, as always. */
          readonly focus?: boolean | undefined;
      }
    | {
          readonly type: 'move-pane-direction';
          readonly workspaceID: string;
          readonly direction: Direction;
          /**
           * #295: the pane to move. Absent moves the FOCUSED pane (the original contract), so a
           * background move names its pane here instead of focusing it first.
           */
          readonly paneID?: string | undefined;
      }
    | {
          readonly type: 'move-pane-to-workspace';
          readonly paneID: string;
          readonly toWorkspaceID: string;
          /**
           * #298: false moves the pane in the BACKGROUND: `lastActiveWorkspaceID` stays, and the
           * destination keeps its own focused pane (an empty destination still focuses the
           * arrival). Absent follows the pane, as always; only the wire handler passes false.
           */
          readonly focus?: boolean | undefined;
      }
    | {
          readonly type: 'resize-pane';
          readonly workspaceID: string;
          readonly paneID: string;
          /** The pane's own share of its enclosing split; clamped to [0.1, 0.9]. */
          readonly share: number;
      }
    | {
          readonly type: 'update-split-ratio';
          readonly workspaceID: string;
          readonly splitPath: string;
          readonly ratio: number;
      }
    | {
          readonly type: 'reopen-closed-pane';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly now: number;
      }
    | {
          readonly type: 'pane-process-terminated';
          readonly paneID: string;
          readonly workspaceID?: string | undefined;
      }

    // ── content panes (records + layout only; rendering is M5) ─────────────
    | {
          readonly type: 'open-markdown-pane';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly filePath: string;
          readonly now: number;
          readonly reusePaneID?: string | undefined;
          /**
           * #295: the pane to split beside when not reusing. Absent (or not a visible pane)
           * splits the focused pane, else the first; the background `open` names the caller.
           */
          readonly sourcePaneID?: string | undefined;
          /** #295: false opens the pane in the background; see `create-pane`. */
          readonly focus?: boolean | undefined;
          /**
           * #324: `'csv'` opens the file as a csv document pane instead (the daemon's `open`
           * routes `.csv`/`.tsv` here unless the caller forced markdown). `'image'` opens an
           * image pane (content-panes.md §12) for an `isImagePath` file. Same placement path.
           */
          readonly paneType?: 'csv' | 'image' | undefined;
      }
    | {
          readonly type: 'open-diff-pane';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly repoPath: string;
          readonly now: number;
          readonly targetPath?: string | null | undefined;
          readonly reusePaneID?: string | undefined;
          /**
           * #298: the pane to split beside. Absent (or not a visible pane) splits the focused
           * pane, as always; a background `diff` names the caller instead of focusing it first.
           */
          readonly sourcePaneID?: string | undefined;
          /** #298: false opens the pane in the background; see `create-pane`. */
          readonly focus?: boolean | undefined;
      }
    | {
          readonly type: 'create-scratchpad';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly now: number;
      }
    | {
          readonly type: 'open-web-pane';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly tabID: string;
          readonly url: string;
          readonly now: number;
          readonly reusePaneID?: string | undefined;
          readonly isPrivate?: boolean | undefined;
          readonly sourcePaneID?: string | undefined;
          readonly direction?: SplitDirection | undefined;
          /** #295: false opens the pane in the background; see `create-pane`. */
          readonly focus?: boolean | undefined;
      }
    // ── web panes (tabs live in the sidecar; the browser itself is the shell's) ─
    | {
          readonly type: 'web-tab-open';
          readonly workspaceID: string;
          readonly paneID: string;
          /** Pre-minted by the caller so a CLI reply can echo it (web-pane.md §17.1). */
          readonly tabID: string;
          readonly url: string;
          readonly makeActive?: boolean | undefined;
      }
    | {
          readonly type: 'web-tab-close';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly tabID: string;
      }
    | {
          readonly type: 'web-tab-select';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly tabID: string;
      }
    | {
          /**
           * Drag reorder of the tab strip (WEB-016). `order` must be an exact permutation of
           * the pane's current tab ids — anything else is dropped, never truncated.
           */
          readonly type: 'web-tab-reorder';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly order: readonly string[];
      }
    | {
          /** Optimistic URL write on the ACTIVE tab (web-pane.md §4.2). */
          readonly type: 'web-navigate';
          readonly workspaceID: string;
          readonly paneID: string;
          /** Omitted for native active-tab navigation; plugins capture an exact tab. */
          readonly tabID?: string | undefined;
          readonly url: string;
      }
    | {
          readonly type: 'web-set-private';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly isPrivate: boolean;
      }
    | {
          /** Host mirror of a live URL/title change (web-pane.md §4.4). */
          readonly type: 'web-tab-state';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly tabID: string;
          readonly url?: string | undefined;
          readonly title?: string | undefined;
      }
    | {
          /**
           * Issue #76 / web-pane.md §5.2: the tab has (or has regained) a browser view.
           *
           * Raised when a renderer dies on a pane whose only tab the reducer refuses to remove,
           * and again when the daemon asks the host to rebuild it. Runtime only: the flag is
           * never persisted (`@kelpi/core`'s `WebTab`).
           */
          readonly type: 'web-tab-live';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly tabID: string;
          readonly live: boolean;
      }
    | {
          readonly type: 'scratchpad-content-changed';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly content: string;
      }
    | {
          readonly type: 'set-markdown-editing';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly editing: boolean;
          /**
           * CONT-081: entering edit mode with an external `$EDITOR` records the launch command
           * on the pane, which is what makes it host a PTY instead of the built-in textarea.
           * Omitted = the built-in editor; leaving edit mode always clears it (CONT-090).
           */
          readonly externalEditorCommand?: string | undefined;
      }
    | {
          /** #324: a csv pane treats its first row as headers (persisted per pane). */
          readonly type: 'set-csv-header-row';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly on: boolean;
      }
    | {
          readonly type: 'set-markdown-font-size';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly size: number;
      }
    | {
          /** A terminal pane's own text size (persisted per pane); null = follow the ghostty default. */
          readonly type: 'set-terminal-font-size';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly size: number | null;
      }
    | {
          /** A scratchpad soft-wraps its lines (persisted per pane); false = a horizontal scrollbar. */
          readonly type: 'set-scratchpad-wrap';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly on: boolean;
      }

    // ── workspace tabs (workspace-feature.md §12) ──────────────────────────
    | {
          /**
           * Add a tab at `index` (absent = just after the tab on screen) and run `create` inside
           * it: the action that makes its first pane (`create-pane`, `open-web-pane`,
           * `create-scratchpad`, `open-markdown-pane`, `create-plugin-pane`). Each of those
           * puts its pane at the root of an empty tree. `focus: false` leaves the new tab in the
           * background, unvisited; absent shows it. A `create` that makes nothing leaves no tab.
           */
          readonly type: 'create-tab';
          readonly workspaceID: string;
          readonly tabID: string;
          readonly index?: number | undefined;
          readonly name?: string | null | undefined;
          readonly focus?: boolean | undefined;
          readonly create: DomainAction;
      }
    | { readonly type: 'select-tab'; readonly workspaceID: string; readonly tabID: string }
    | { readonly type: 'rename-tab'; readonly workspaceID: string; readonly tabID: string; readonly name: string | null }
    | { readonly type: 'move-tab'; readonly workspaceID: string; readonly tabID: string; readonly toIndex: number }
    /**
     * Take `paneID` out of its tab into a new tab of its own at `index` (absent = just after
     * its tab). A pane that is already alone in its tab moves its tab there instead.
     */
    | {
          readonly type: 'move-pane-to-new-tab';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly tabID: string;
          readonly index?: number | undefined;
          readonly focus?: boolean | undefined;
      }
    /**
     * Put `paneID` into another tab of the same workspace, beside `targetPaneID` on `zone`
     * (absent: to the right of that tab's focused pane). Shows the destination tab unless
     * `focus` is false.
     */
    | {
          readonly type: 'move-pane-to-tab';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly tabID: string;
          readonly targetPaneID?: string | undefined;
          readonly zone?: DropZone | undefined;
          readonly focus?: boolean | undefined;
      }
    /** Every pane but the first (in layout order) gets a tab of its own, minted by the caller. */
    | {
          readonly type: 'split-tab-panes';
          readonly workspaceID: string;
          readonly tabID: string;
          readonly newTabIDs: readonly string[];
      }
    /** The tab's tree joins the previous tab's, side by side; the tab itself goes. */
    | { readonly type: 'merge-tab-into-previous'; readonly workspaceID: string; readonly tabID: string }
    /**
     * Move a whole tab, panes and all, to another workspace (appended, and shown there unless
     * `focus` is false). A workspace's only tab can move too: `replacementTabID` names the
     * empty tab it leaves behind, so it is required then (and the move is a no-op without it).
     */
    | {
          readonly type: 'move-tab-to-workspace';
          readonly workspaceID: string;
          readonly tabID: string;
          readonly toWorkspaceID: string;
          readonly replacementTabID?: string | undefined;
          readonly focus?: boolean | undefined;
      }
    /**
     * Close every pane in the tab, and with them the tab. A workspace's only tab never closes
     * this way. The caller ends the closed panes' PTYs, as for `close-pane`.
     */
    | { readonly type: 'close-tab'; readonly workspaceID: string; readonly tabID: string }
    /** `close-tab` for every tab but `tabID`, which is left on screen. */
    | { readonly type: 'close-other-tabs'; readonly workspaceID: string; readonly tabID: string }
    /**
     * Duplicate Tab: a new tab just after `tabID` with its name, its un-zoomed tree and ratios,
     * and a fresh pane of the same kind for every pane in it (workspace-feature.md §12.5). The
     * caller mints every id: `paneIDs` maps each pane in the tab to its copy, and the copy is
     * made only when every pane has one. A shell copy starts where `workingDirectories` says its
     * source's shell really is (absent: the stored directory). Shown unless `focus` is false.
     */
    | {
          readonly type: 'duplicate-tab';
          readonly workspaceID: string;
          readonly tabID: string;
          readonly newTabID: string;
          readonly paneIDs: Readonly<Record<string, string>>;
          /** A web pane's copy opens its source's page in one web tab with this id. */
          readonly webTabIDs: Readonly<Record<string, string>>;
          readonly workingDirectories?: Readonly<Record<string, string>> | undefined;
          readonly now: number;
          readonly focus?: boolean | undefined;
      }

    // ── layout / focus / zoom ──────────────────────────────────────────────
    /** `paneID`: lay out that pane's tab (the CLI names its caller); absent = the tab on screen. */
    | { readonly type: 'cycle-layout'; readonly workspaceID: string; readonly paneID?: string | undefined }
    | {
          readonly type: 'select-layout';
          readonly workspaceID: string;
          readonly kind: PredefinedLayoutKind;
          readonly paneID?: string | undefined;
      }
    | { readonly type: 'toggle-zoom'; readonly workspaceID: string }
    | { readonly type: 'focus-pane'; readonly workspaceID: string; readonly paneID: string | null }
    | { readonly type: 'focus-next-pane'; readonly workspaceID: string }
    | { readonly type: 'focus-previous-pane'; readonly workspaceID: string }

    // ── sync input ─────────────────────────────────────────────────────────
    | { readonly type: 'toggle-sync-input'; readonly workspaceID: string }
    | {
          readonly type: 'set-sync-input-active';
          readonly workspaceID: string;
          readonly active: boolean;
      }
    | {
          readonly type: 'set-sync-input-excluded';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly excluded: boolean;
      }

    // ── agent lifecycle + live pane metadata ───────────────────────────────
    | {
          readonly type: 'pane-agent-event';
          readonly paneID: string;
          readonly event: AgentEvent;
          readonly now: number;
          readonly workspaceID?: string | undefined;
          /**
           * The pane's turn memory (agent-lifecycle.md §5.11), the same one the caller's
           * `previewAgentEvent` read, so the reducer takes the transition the preview decided.
           * Absent reads as empty, which only a `resume` would notice.
           */
          readonly turn?: AgentTurnMemory | undefined;
      }
    | {
          /**
           * A pane whose shell the terminal host kept across a daemon restart: the agent in it
           * is still running, so the live state the load reset cleared goes back
           * (`docs/terminal-host.md` §7).
           */
          readonly type: 'pane-agent-state-restored';
          readonly paneID: string;
          readonly agent: RestoredAgentState;
      }
    | {
          /**
           * Phase 2 Chat (agent-lifecycle.md §1.5, §7.7): where the pane's agent session writes
           * its transcript, or null to forget it. The caller has already checked `path`
           * (`transcripts/validate.ts`): the reducer does no IO. It applies only while the pane
           * is still bound to `sessionID` and `agent`, so a lookup that finishes after a
           * `/clear` or a different agent took the pane changes nothing.
           */
          readonly type: 'pane-agent-transcript';
          readonly paneID: string;
          readonly sessionID: string;
          readonly agent: AgentKind;
          readonly path: string | null;
      }
    | {
          readonly type: 'pane-title-changed';
          readonly paneID: string;
          readonly title: string | null;
          readonly now: number;
      }
    | {
          readonly type: 'pane-directory-changed';
          readonly paneID: string;
          readonly directory: string;
          readonly now: number;
      }
    | {
          readonly type: 'pane-branch-changed';
          readonly paneID: string;
          readonly branch: string | null;
      }

    // ── search (daemon keeps the coordinates; backends live in the client) ─
    | { readonly type: 'toggle-search'; readonly workspaceID: string }
    | { readonly type: 'close-search'; readonly workspaceID: string }
    | { readonly type: 'set-search-needle'; readonly workspaceID: string; readonly needle: string }
    | {
          readonly type: 'set-search-counts';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly total?: number | null | undefined;
          readonly selected?: number | null | undefined;
      };

export type DomainActionType = DomainAction['type'];

// ---------------------------------------------------------------------------
// Events (the WS state-sync delta stream)
// ---------------------------------------------------------------------------

/**
 * The slice of a workspace carried by `workspace-upserted`: everything except the pane lanes
 * (their own events), the layout tuple (`layout-changed`), focus (`focus-changed`) and the
 * sync fields (`sync-changed`). Ownership is disjoint so a mirror converges by replay.
 */
export type WorkspaceEnvelope = Omit<
    WorkspaceState,
    | 'panes'
    | 'parkedPanes'
    | 'tabs'
    | 'activeTabID'
    | 'layout'
    | 'zoomedPaneID'
    | 'savedLayout'
    | 'currentLayoutIndex'
    | 'focusedPaneID'
    | 'focusHistory'
    | 'isSyncInputActive'
    | 'syncInputExcluded'
>;

export type PaneLane = 'visible' | 'parked';

export type DomainEvent =
    | { readonly kind: 'workspace-upserted'; readonly id: string; readonly workspace: WorkspaceEnvelope }
    | { readonly kind: 'workspace-removed'; readonly id: string }
    | {
          readonly kind: 'pane-upserted';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly lane: PaneLane;
          readonly index: number;
          readonly pane: Pane;
      }
    | { readonly kind: 'pane-removed'; readonly workspaceID: string; readonly paneID: string }
    | {
          readonly kind: 'layout-changed';
          readonly workspaceID: string;
          readonly layout: PaneLayout;
          readonly zoomedPaneID: string | null;
          readonly savedLayout: PaneLayout | null;
          readonly currentLayoutIndex: number | null;
          /**
           * §12: the tabs travel with the layout they partition. Optional on the wire only: a
           * daemon older than tabs never sends them, and a mirror of one keeps a single tab.
           */
          readonly tabs?: readonly WorkspaceTab[] | undefined;
          readonly activeTabID?: string | undefined;
      }
    | {
          readonly kind: 'focus-changed';
          readonly workspaceID: string;
          readonly focusedPaneID: string | null;
          readonly focusHistory: readonly string[];
      }
    | {
          readonly kind: 'sync-changed';
          readonly workspaceID: string;
          readonly isSyncInputActive: boolean;
          readonly syncInputExcluded: readonly string[];
          /** Derived broadcast group after the change (§1.10). */
          readonly syncedPaneIDs: readonly string[];
      }
    | {
          readonly kind: 'agent-status-changed';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly status: PaneStatus;
          readonly agentSessionID: string | null;
          readonly agentKind: AgentKind | null;
          readonly agentStartedAt: number | null;
          readonly backgroundTaskCount: number;
      }
    | { readonly kind: 'group-upserted'; readonly id: string; readonly index: number; readonly group: WorkspaceGroup }
    | { readonly kind: 'group-removed'; readonly id: string }
    | {
          readonly kind: 'order-changed';
          readonly workspaceOrder: readonly string[];
          readonly groupOrder: readonly string[];
          readonly topLevelOrder: readonly SidebarID[];
      }
    | { readonly kind: 'active-workspace-changed'; readonly workspaceID: string | null }
    | { readonly kind: 'label-presets-changed'; readonly presets: readonly LabelPreset[] }
    | { readonly kind: 'repos-changed'; readonly repos: readonly Repo[] };

export type DomainEventKind = DomainEvent['kind'];

// ---------------------------------------------------------------------------
// Constructors / defaults
// ---------------------------------------------------------------------------

export const MAX_FOCUS_HISTORY = 8;
export const MAX_RECENTLY_CLOSED_PANES = 10;

export function emptyDaemonState(homeDirectory: string): DaemonState {
    return {
        workspaces: [],
        groups: [],
        topLevelOrder: [],
        lastActiveWorkspaceID: null,
        repos: [],
        labelPresets: [],
        // A state with no DB behind it has nothing legacy to migrate; boot sets the marker on
        // the fresh-install path (§6.5) rather than defaulting it true here, so a state built
        // from an UNREADABLE database still gets the same one-shot treatment.
        labelPresetsMigrated: false,
        homeDirectory
    };
}

export interface NewWorkspaceFields {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly color: WorkspaceColor;
    /** Epoch seconds. */
    readonly createdAt: number;
    readonly icon?: IconRef | null | undefined;
    readonly profileName?: string | null | undefined;
    readonly muted?: boolean | undefined;
    readonly status?: PaneStatus | undefined;
    readonly labels?: readonly string[] | undefined;
    readonly panes?: readonly Pane[] | undefined;
    readonly layout?: PaneLayout | undefined;
    readonly focusedPaneID?: string | null | undefined;
    /** §12: absent = one tab, on screen, named after its focused pane (id = the workspace's). */
    readonly tabs?: readonly WorkspaceTab[] | undefined;
    readonly activeTabID?: string | undefined;
    readonly repoAssociations?: readonly RepoAssociation[] | undefined;
    readonly webPanes?: Readonly<Record<string, WebPaneState>> | undefined;
    readonly lastAccessedAt?: number | undefined;
    readonly childOrder?: readonly string[] | undefined;
    readonly childrenCollapsed?: boolean | undefined;
}

/**
 * §12: the one tab a workspace starts with. Its id is the workspace's own, so a workspace
 * built anywhere (a reducer, a restore, a test) gets the same first tab without minting one.
 */
export function initialTab(workspaceID: string): WorkspaceTab {
    return { id: workspaceID, name: null, stash: null, seen: true };
}

/** Build a workspace with every transient field at its default (§1.9 / §2). */
export function makeWorkspaceState(fields: NewWorkspaceFields): WorkspaceState {
    const tabs = fields.tabs !== undefined && fields.tabs.length > 0 ? fields.tabs : [initialTab(fields.id)];
    return {
        id: fields.id,
        name: fields.name,
        slug: fields.slug,
        color: fields.color,
        icon: fields.icon ?? null,
        profileName: fields.profileName ?? null,
        muted: fields.muted ?? false,
        status: fields.status ?? 'idle',
        panes: fields.panes ?? [],
        parkedPanes: [],
        tabs,
        activeTabID:
            fields.activeTabID !== undefined && tabs.some((tab) => tab.id === fields.activeTabID)
                ? fields.activeTabID
                : (tabs.find((tab) => tab.stash === null) ?? (tabs[0] as WorkspaceTab)).id,
        layout: fields.layout ?? { kind: 'empty' },
        focusedPaneID: fields.focusedPaneID ?? null,
        focusHistory: [],
        repoAssociations: fields.repoAssociations ?? [],
        recentlyClosedPanes: [],
        webPanes: fields.webPanes ?? {},
        zoomedPaneID: null,
        savedLayout: null,
        searchingPaneID: null,
        searchNeedle: '',
        searchTotal: null,
        searchSelected: null,
        currentLayoutIndex: null,
        createdAt: fields.createdAt,
        lastAccessedAt: fields.lastAccessedAt ?? fields.createdAt,
        labels: fields.labels ?? [],
        childOrder: fields.childOrder ?? [],
        childrenCollapsed: fields.childrenCollapsed ?? false,
        isSyncInputActive: false,
        syncInputExcluded: [],
        pullRequests: []
    };
}

export * from './snapshot.js';
