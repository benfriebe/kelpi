import type { Data, Json } from './index.js';

/** Public JSON DTOs. No daemon store, React, Electron or Node types are required. */
export type WorkspaceColor = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'pink' | 'gray' | 'black' | 'white';
export type PaneType = 'shell' | 'markdown' | 'scratchpad' | 'diff' | 'csv' | 'image' | 'web' | 'plugin';
export type PaneStatus = 'idle' | 'running' | 'waitingForInput';
export type AgentKind = 'claude' | 'codex';
export type SplitDirection = 'horizontal' | 'vertical';
export type MoveDirection = 'left' | 'right' | 'up' | 'down';
export type DropZone = 'above' | 'below' | 'left-of' | 'right-of';
export type LayoutKind = 'even-horizontal' | 'even-vertical' | 'main-horizontal' | 'main-vertical' | 'tiled';
export type NamedKey = 'enter' | 'return' | 'tab' | 'escape' | 'esc' | 'space' | 'backspace' | 'up' | 'down' | 'left' | 'right' | 'ctrl-c';
export type PaneTarget = string | { paneID: string; workspaceID?: string };
/** An explicit workspace wins over current scope; otherwise current uses the live caller context. */
export interface PaneListOptions { workspaceID?: string; scope?: 'all' | 'current' }
export interface PaneInfo {
    id: string; type: PaneType; workspaceID: string; workspaceName: string;
    workingDirectory: string; status: PaneStatus; isFocused: boolean; isActiveWorkspace: boolean;
    createdAt: string; lastActivityAt: string; label?: string; title?: string; gitBranch?: string;
    agentSessionID?: string; agent?: AgentKind; backgroundTasks?: number; filePath?: string;
    groupID?: string; groupName?: string;
    /** The pane's tab, its 1-based number and whether it is on screen; only once its workspace has a second tab. */
    tabID?: string; tabNumber?: number; isActiveTab?: boolean;
}
export interface WorkspaceInfo {
    id: string; name: string; color: WorkspaceColor; paneCount: number; isActive: boolean;
    createdAt: string; lastAccessedAt: string; labels: string[];
    /** Muted: the workspace's agents raise no desktop notification, sound or dock bounce. */
    muted: boolean;
    /** The sidebar icon in `setIcon`'s spelling (`"emoji:🔥"`); absent for the letter avatar. */
    icon?: string;
    lastActivityAt?: string; agentSessionID?: string; groupID?: string; groupName?: string;
    /** The workspace this one is nested under; absent when it is not nested. */
    parentID?: string; parentName?: string;
    /** How many tabs it has and which is on screen; absent while it has one tab. */
    tabCount?: number; activeTabID?: string;
}
export interface GroupInfo {
    id: string; name: string; color?: WorkspaceColor;
    /** Members in order, each followed by the workspaces nested under it (those carry `parentID`). */
    workspaces: { id: string; name: string; parentID?: string; parentName?: string }[];
}
export interface PaneMutation { paneID: string; workspaceID: string; workspaceName: string; label?: string }
export interface PaneResize extends PaneMutation { splitPath: string; ratio: number; targetShare: number }
export interface PanePlacement { paneID: string; workspaceID: string }
export interface GroupOrder { groupID: string; groupName: string; order: string[] }
export interface WorkspaceIdentity { workspaceID: string; workspaceName: string }
export interface WorkspaceCreateOptions {
    name?: string; path?: string; color?: WorkspaceColor; groupID?: string; profile?: string;
    /**
     * `updateMain` omitted follows the group's "create a worktree from latest main" switch; `repo`
     * omitted uses the group's default repository, when it has one.
     */
    worktree?: string; branch?: string; updateMain?: boolean; repo?: string;
    /** Create the workspace already muted, so its first agent never notifies. */
    muted?: boolean;
    /** Create the workspace with this sidebar icon, in `setIcon`'s spelling (`"emoji:🔥"`). */
    icon?: string;
    /**
     * Keep the name exactly as given. Without it (and without `icon`) a name that starts with an
     * emoji gives it up as the icon: `"🔥 auth"` is stored as `auth` with `emoji:🔥`, and the
     * reply's `workspaceName` says so.
     */
    keepEmoji?: boolean;
    /**
     * Nest the new workspace under this one (an id or name). Nesting is one level deep, and the
     * child follows its parent's group, so it cannot be combined with `groupID`.
     */
    parentID?: string;
    /**
     * Switch to the new workspace. Defaults to true, or false when `collapseParent` is true.
     * For other background creates, pass `focus: false`.
     */
    focus?: boolean;
    /**
     * Create in the background, starting the parent collapsed if this is its first child.
     * Requires `parentID`. A parent that already has children keeps its expanded or collapsed
     * state, and the group keeps its visibility.
     */
    collapseParent?: boolean;
}
export interface WorkspaceCreated extends WorkspaceIdentity {
    group?: string; worktreePath?: string; branch?: string;
    /** The repository the workspace was associated with: the request's, or its group's default. */
    repoPath?: string;
    /** Worktree creates only: whether the worktree branched off a freshly fetched origin default. */
    updateMain?: boolean;
    /** The state the workspace was created in, so a `muted: true` request can be confirmed. */
    muted: boolean;
    /** The icon it was created with; absent when none was asked for. */
    icon?: string;
    /**
     * The parent it was nested under, so a `parentID` request can be confirmed. A create whose
     * parent is missing from the reply rejects (`PARENT_LOST` or `UNSUPPORTED`), with the created
     * workspace in the error's `details`.
     */
    parentID?: string; parentName?: string;
    /**
     * Whether the parent ended up collapsed, when `collapseParent` was requested.
     * A daemon that supports nesting but predates this option still creates the child and
     * returns `undefined` for this field.
     */
    parentCollapsed?: boolean;
}
export interface WorkspaceNested extends WorkspaceIdentity {
    parentID: string; parentName: string;
    /** Its position among the parent's nested workspaces. */
    index: number;
}
export interface WorkspaceMoveOptions { groupID?: string; index?: number }
export interface WorkspacesAPI {
    /** `parentID` lists only the workspaces nested under that one. */
    list(options?: { groupID?: string; parentID?: string }): Promise<WorkspaceInfo[]>;
    create(options?: WorkspaceCreateOptions): Promise<WorkspaceCreated>;
    /**
     * A name that starts with an emoji makes it the workspace's icon, replacing the one it had,
     * and resolves with the name as stored (`"🔥 auth"` → `auth`). `keepEmoji` stores the name
     * as given and leaves the icon alone: use it for a status prefix the plugin keeps changing.
     */
    rename(workspaceID: string, name: string, options?: { keepEmoji?: boolean }): Promise<{ workspaceID: string; name: string }>;
    /** Uses the CLI deletion guard, including its refusal to remove the final workspace. */
    /** `cascade` deletes its nested workspaces too; otherwise they move up into its place. */
    remove(workspaceID: string, options?: { force?: boolean; cascade?: boolean }): Promise<WorkspaceIdentity & { path?: string; deletedChildren?: string[]; deletedChildNames?: string[] }>;
    move(workspaceID: string, options?: WorkspaceMoveOptions): Promise<void>;
    moveMany(workspaceIDs: string[], options?: WorkspaceMoveOptions): Promise<{ workspaceIDs: string[]; groupID: string | null; index: number | null }>;
    /**
     * Nest a workspace under another (one level deep), or reorder it among that parent's nested
     * workspaces. `move` / `moveMany` take a workspace back out.
     */
    nest(workspaceID: string, parentID: string, options?: { index?: number }): Promise<WorkspaceNested>;
    /** Show or hide a parent's nested workspaces in the sidebar. */
    setChildrenCollapsed(workspaceID: string, collapsed: boolean): Promise<{ workspaceID: string; collapsed: boolean }>;
    setProfile(workspaceID: string, profile: string | null): Promise<void>;
    /**
     * Mute or unmute a workspace's notifications; omit `muted` to toggle. Resolves with the state
     * it produced. A plugin still observes a muted workspace's `daemon.notification` and
     * `daemon.attention-request` events, marked `muted: true`.
     */
    setMuted(workspaceID: string, muted?: boolean): Promise<WorkspaceIdentity & { muted: boolean }>;
    labels(workspaceID: string, operation: 'set' | 'add' | 'remove' | 'clear', values?: string[]): Promise<WorkspaceIdentity & { labels: string[] }>;
    setColor(workspaceIDs: string[], color: WorkspaceColor): Promise<{ workspaceIDs: string[]; color: WorkspaceColor }>;
    setIcon(workspaceID: string, icon: string | null): Promise<{ workspaceID: string; icon: string | null }>;
}
export interface GroupsAPI {
    list(): Promise<GroupInfo[]>;
    /** As for a workspace, a leading emoji in the name becomes the group's icon unless `keepEmoji` is set. */
    create(name: string, options?: { color?: WorkspaceColor; workspaceIDs?: string[]; keepEmoji?: boolean }): Promise<{ groupID: string; name: string; workspaceIDs: string[] }>;
    rename(groupID: string, name: string, options?: { keepEmoji?: boolean }): Promise<void>;
    remove(groupID: string, options?: { cascade?: boolean }): Promise<void>;
    reorder(groupID: string, workspaceIDs: string[]): Promise<GroupOrder>;
    sort(groupID: string, by: 'name' | 'last-activity' | 'last-accessed' | 'last-modified', options?: { descending?: boolean }): Promise<GroupOrder>;
    setCollapsed(groupID: string, collapsed: boolean): Promise<{ groupID: string; collapsed: boolean }>;
    setColor(groupID: string, color: WorkspaceColor | null): Promise<{ groupID: string; color: WorkspaceColor | null }>;
    setIcon(groupID: string, icon: string | null): Promise<{ groupID: string; icon: string | null }>;
}
export interface PanesAPI {
    list(options?: PaneListOptions): Promise<PaneInfo[]>;
    /**
     * `focus` defaults to true for `create`, `split`, `move`, `moveAdjacent` and `moveToWorkspace`: the helpers
     * assume a user gesture (a click in a view) and focus the pane. Code that runs WITHOUT a
     * gesture (a backend reacting to events, timers or services) must pass `focus: false`, or the
     * pane takes the keyboard from whatever the user is typing into.
     */
    create(options?: { paneID?: string; workspaceID?: string; path?: string; name?: string; focus?: boolean }): Promise<PaneMutation>;
    split(pane: PaneTarget, options?: { direction?: SplitDirection; path?: string; name?: string; focus?: boolean }): Promise<PaneMutation>;
    close(pane: PaneTarget): Promise<PaneMutation>;
    rename(pane: PaneTarget, name: string): Promise<PaneMutation>;
    resize(pane: PaneTarget, options: { ratio: number; delta?: never } | { delta: number; ratio?: never }): Promise<PaneResize>;
    moveAdjacent(pane: PaneTarget, anchor: string, zone: DropZone, options?: { focus?: boolean }): Promise<PaneMutation & { anchorID: string; zone: DropZone }>;
    move(paneID: string, direction: MoveDirection, options?: { focus?: boolean }): Promise<void>;
    moveToWorkspace(paneID: string, workspaceID: string, options?: { create?: boolean; focus?: boolean }): Promise<void>;
    /**
     * Into another tab of the pane's workspace (workspace-feature.md §12): beside `anchorID` on
     * `zone`, else beside the tab's focused pane. `focus` defaults to true, as for the moves above.
     */
    moveToTab(paneID: string, tab: string | TabRef, options?: { anchorID?: string; zone?: DropZone; focus?: boolean }): Promise<PanePlacement & { tabID: string }>;
    /**
     * Out of its tab into a new tab of its own, just after it unless `index` says where: the
     * 0-based position among the tabs as they are now. A pane ALONE in its tab already has one,
     * so its tab moves instead, and `index` is then a drop slot that counts that tab too (as a
     * drop in the window does): a slot past it lands one position earlier (slot 2 from position
     * 0 ends at position 1). `kelpi pane move-to-new-tab` refuses that case instead.
     */
    moveToNewTab(paneID: string, options?: { index?: number; focus?: boolean }): Promise<PanePlacement & { tabID: string }>;
    reopen(workspaceID: string): Promise<PanePlacement & { type: PaneType }>;
    scratchpad(workspaceID: string): Promise<PanePlacement>;
}
/** What a new tab opens: Settings "A new tab opens" when absent; `same` is the focused pane's kind. */
export type NewTabKind = 'terminal' | 'same' | 'agent' | 'web' | 'scratchpad';
/** One of a workspace's tabs (workspace-feature.md §12), as `tabs.list` reports it. */
export interface TabInfo {
    id: string;
    /** 1-based position in the tab bar, what ⌥⌘1-9 count. */
    number: number;
    /** The name a person gave it; null while it is named after its focused pane. */
    name: string | null;
    /** What the tab bar shows. */
    title: string;
    workspaceID: string;
    workspaceName: string;
    paneIDs: string[];
    paneCount: number;
    /** The tab on screen. */
    isActive: boolean;
    /** Its busiest pane's status. */
    status: PaneStatus;
    zoomed: boolean;
}
/** A tab to act on: a `tabs.list` entry, or its workspace and id. */
export type TabRef = { workspaceID: string; tabID: string } | Pick<TabInfo, 'workspaceID' | 'id'>;
export interface TabPlacement { workspaceID: string; tabID: string }
export interface TabsAPI {
    /** One workspace's tabs (default: the calling view's or command's, else the one on screen), or every workspace's. */
    list(options?: { workspaceID?: string; all?: boolean }): Promise<TabInfo[]>;
    /**
     * `focus` defaults to true for `create`, `duplicate` and `moveToWorkspace`, as for the pane
     * helpers: code without a user gesture behind it passes `focus: false`. `url` opens a web
     * tab at that address (it implies `kind: 'web'`; any other kind with a url is refused).
     */
    create(options?: { workspaceID?: string; kind?: NewTabKind; url?: string; index?: number; name?: string; focus?: boolean }): Promise<TabPlacement & { paneID: string; kind: Exclude<NewTabKind, 'same'>; url?: string }>;
    select(tab: TabRef): Promise<TabPlacement>;
    /** `null` names it after its focused pane again. */
    rename(tab: TabRef, name: string | null): Promise<TabPlacement>;
    /** `index` is the tab's 0-based position once moved. */
    move(tab: TabRef, index: number): Promise<TabPlacement>;
    /** Closes the tab and its panes; a workspace's only tab is refused. */
    close(tab: TabRef): Promise<TabPlacement & { closed: number }>;
    closeOthers(tab: TabRef): Promise<TabPlacement & { closed: number }>;
    /** Resolves with the copy's id. */
    duplicate(tab: TabRef, options?: { focus?: boolean }): Promise<TabPlacement>;
    /**
     * Merges the tab into the one before it. Resolves with the tab it went INTO (the merged tab
     * is gone), and the merged tab's id as `mergedTabID`.
     */
    merge(tab: TabRef): Promise<TabPlacement & { mergedTabID: string }>;
    /** Gives each pane of the tab its own tab. */
    split(tab: TabRef): Promise<TabPlacement & { tabIDs: string[] }>;
    moveToWorkspace(tab: TabRef, workspaceID: string, options?: { focus?: boolean }): Promise<TabPlacement>;
}
export interface LayoutAPI {
    /** Layout cycle/select acknowledge dispatch; a nonexistent pane is a daemon no-op. */
    cycle(paneID: string): Promise<void>;
    select(paneID: string, name: LayoutKind): Promise<void>;
    zoom(paneID: string): Promise<PanePlacement & { zoomedPaneID: string | null }>;
    setSplitRatio(workspaceID: string, splitPath: string, ratio: number): Promise<{ workspaceID: string; splitPath: string; ratio: number }>;
}
export interface AgentsAPI {
    /** Lists attached or remembered agent sessions; this does not launch a process. */
    list(options?: PaneListOptions): Promise<PaneInfo[]>;
    restart(paneID: string): Promise<{ paneID: string; workspaceID?: string; agent?: AgentKind; command?: string }>;
    setStatus(paneID: string, status: PaneStatus): Promise<PanePlacement & { status: PaneStatus }>;
    clearStatus(paneID: string): Promise<PanePlacement & { status: PaneStatus }>;
    reportStart(paneID: string, agent: AgentKind): Promise<void>;
    reportStop(paneID: string, options?: { backgroundTasks?: number }): Promise<void>;
    reportError(paneID: string, message: string): Promise<void>;
    notify(paneID: string, title: string, body: string, options?: { backgroundTasks?: number }): Promise<void>;
    sessionStart(paneID: string, sessionID: string, agent: AgentKind, options?: { profile?: string }): Promise<void>;
    sessionEnd(paneID: string, sessionID: string): Promise<void>;
    /** #387: one call per agent hook Kelpi handles (`agent.event`), shown or not. Returns an unsubscribe. */
    onEvent(listener: (event: AgentHookEvent, raw: import('./index.js').Event) => void | Promise<void>): import('./index.js').Dispose;
}
/** The wire verb an agent hook arrived as (docs/agent-lifecycle.md §7.7). */
export type AgentHookEventType = 'start' | 'stop' | 'notification' | 'error' | 'session-start' | 'session-end' | 'permission-request';
/** The `agent.event` payload. Optional fields are present only when the hook carried them. */
export interface AgentHookEvent {
    type: AgentHookEventType;
    paneID: string;
    workspaceID: string;
    /** The pane's agent kind after the event; `claude` when none is recorded. */
    agent: AgentKind;
    /** The session the pane is bound to after the event. */
    sessionID?: string;
    /** The pane's status after Kelpi applied the event, as `panes.list` reports it. */
    status: PaneStatus;
    /** Claude Notification only: `permission_prompt`, `idle_prompt`, `elicitation_dialog`, ... */
    notificationType?: string;
    /** `notification` only. */
    title?: string;
    body?: string;
    /** `error`, and a `permission-request` deny when the provider gave one. */
    message?: string;
    /** Claude Stop only: the final reply's text, capped at 64 KiB of UTF-8. */
    lastAssistantMessage?: string;
    /** Present (true) only when `lastAssistantMessage` was cut to the cap. */
    lastAssistantMessageTruncated?: true;
    transcriptPath?: string;
    /** `stop` / `notification`, only when > 0. */
    backgroundTasks?: number;
    /** Codex PermissionRequest (`notification`), and every `permission-request`. */
    toolName?: string;
    /** `permission-request` only (#388): the decision Kelpi answered Claude with. Never carries the tool input. */
    behavior?: 'allow' | 'deny' | 'abstain';
    /** `permission-request` only: the `kelpi.agent.permissions` provider that was asked. */
    provider?: string;
    /** The pane's workspace is muted: honour it, never echo the event as a notification. */
    muted?: true;
}
export interface TerminalSubscription { subscription: string; paneID: string; base64: string; cols: number; rows: number }
export interface TerminalSync extends WorkspaceIdentity { active: boolean; syncedPaneIDs: string[]; excluded: { id: string; label?: string }[] }
export interface TerminalSearch {
    workspaceID: string; paneID: string | null; needle: string; total: number | null;
    selected: number | null; caseSensitive: boolean;
    match: { line: number; col: number; length: number; linesFromBottom: number } | null;
}
export interface TerminalReadOptions {
    lines?: number; scrollback?: boolean;
    /** Wait until the pane has had no output for this many ms (capped at 10000) before reading. */
    settleMs?: number;
}
export interface TerminalRead {
    text: string;
    /**
     * The pane's screen revision when `text` was read. It bumps on every chunk of output the daemon
     * has fed the pane (output still in flight from the terminal host is not counted yet) and on
     * every resize. Within one daemon run a pane never repeats a revision, even when its terminal is
     * restarted. It is not persisted, but a new daemon seeds its counter from the clock, past any
     * value an earlier one could plausibly have issued, so a revision from before a restart does not match by accident.
     */
    revision: number;
    /** 0-based and viewport-relative, on the active screen. */
    cursor: { row: number; col: number };
    altScreen: boolean;
    /** Only with `settleMs`: false when the cap was reached first or the pane's terminal was restarted during the wait, and `text` is the screen at that point. */
    settled?: boolean;
}
/**
 * `ifRevision` sends only if the pane's revision still equals it (a `TerminalRead.revision`). When
 * the screen changed since, nothing is written and the call rejects with a KelpiError whose `code`
 * is `'SCREEN_CHANGED'` and whose `details.revision` is the current revision. A daemon that
 * honoured the guard echoes `revision` in the result.
 * An `ifRevision` that is not a non-negative integer rejects with `code` `'INVALID_ARGUMENT'` and
 * sends nothing. An ack without `revision` means the daemon did not check the guard and has already
 * typed, so the call rejects with `code` `'UNSUPPORTED'` and `details` the reply.
 */
export interface TerminalSendGuard { ifRevision?: number }
export interface TerminalAPI {
    /** Snapshot plus subscription; listen for terminal.output events and unwatch on disposal. */
    watch(paneID: string): Promise<TerminalSubscription>;
    unwatch(subscription: string): Promise<void>;
    send(pane: PaneTarget, text: string, options?: { bare?: boolean } & TerminalSendGuard): Promise<PaneMutation & { bare: boolean; revision?: number }>;
    sendKey(pane: PaneTarget, key: NamedKey, options?: TerminalSendGuard): Promise<PaneMutation & { key: NamedKey; revision?: number }>;
    /**
     * Reads the screen with its revision, to pass back as `ifRevision` on send/sendKey. Against a
     * daemon from before #390, which reports no revision, cursor or alt-screen flag, it rejects with
     * a KelpiError whose `code` is `'UNSUPPORTED'` and whose `details` is the reply; `capture` still works.
     */
    read(pane: PaneTarget, options?: TerminalReadOptions): Promise<TerminalRead>;
    capture(pane: PaneTarget, options?: { lines?: number; scrollback?: boolean }): Promise<string>;
    sync(workspaceID: string, action?: 'on' | 'off' | 'toggle' | 'status'): Promise<TerminalSync>;
    excludeFromSync(pane: PaneTarget, excluded: boolean): Promise<TerminalSync>;
    /** Workspace find UI: toggle starts on its focused pane; set/next/prev use its existing search pane. */
    search(workspaceID: string, action: 'toggle' | 'set' | 'next' | 'prev' | 'close' | 'status', options?: { needle?: string; caseSensitive?: boolean }): Promise<TerminalSearch>;
}
export interface Repository {
    id: string; name: string; path: string; remoteURL: string | null; isAutoDiscovered: boolean; worktreeBase: string;
}
export interface RepositoryAssociation {
    id: string; repoID: string; repoName: string; repoPath: string | null;
    worktreePath: string; worktreePathReal: string; branch: string | null;
    isAutoDetected: boolean; isWorktree: boolean;
    status: { kind: 'clean' | 'dirty' | 'unknown'; changedFiles: number; additions: number; deletions: number };
}
export interface WorktreeOptions { name: string; repoID?: string; repoPath?: string; branch?: string; updateMain?: boolean }
export interface GraftScope { workspaceID?: string; repo?: string; paneID?: string }
export interface GraftSession {
    associationID: string; worktreePath: string; parentRepoRoot: string; branch: string;
    status: 'starting' | 'watching' | 'syncing' | 'error'; error?: string; stashRef?: string; lastSync?: string;
}
export interface GitAPI {
    repositories(): Promise<Repository[]>;
    status(workspaceID: string, options?: { refresh?: boolean }): Promise<RepositoryAssociation[]>;
    addRepository(path: string, options?: { name?: string }): Promise<Repository>;
    removeRepository(repoID: string): Promise<{ repoID: string; name: string; path: string; removedAssociations: string[] }>;
    renameRepository(repoID: string, name: string): Promise<Repository>;
    scan(path: string, options?: { maxDepth?: number }): Promise<{ root: string; scanned: number; added: Repository[]; skipped: string[] }>;
    associate(workspaceID: string, path: string): Promise<RepositoryAssociation>;
    dissociate(workspaceID: string, associationID: string, options?: { deleteWorktree?: boolean }): Promise<{ workspaceID: string; associationID: string; worktreePath: string; worktreeDeleted: boolean }>;
    addWorktree(workspaceID: string, options: WorktreeOptions): Promise<{ workspaceID: string; repoID: string; worktreePath: string; branch: string; association: RepositoryAssociation }>;
    /** `focus` defaults to true, as on `panes.create`; pass false from code with no gesture. */
    diff(repoPath: string, options?: { targetPath?: string; paneID?: string; workspaceID?: string; focus?: boolean }): Promise<void>;
    graft: {
        status(): Promise<GraftSession[]>;
        start(options?: GraftScope): Promise<{ started: { associationID: string; worktreePath: string; branch: string; parentRepoRoot: string }[]; partialError?: string }>;
        /** A partial failure rejects with KelpiError.details containing stopped/failed entries. */
        stop(options?: GraftScope): Promise<{ stopped: string[] }>;
    };
}
export interface Profile { name: string; env: Record<string, string> }
export interface RemoteDaemon { name: string; url: string }
export interface ApplicationSettings {
    keybindLines: string[];
    general: {
        focusFollowsMouse: boolean; focusFollowsMouseDelay: number; theme: string | null;
        confirmWorkspaceDeleteWhenActive: boolean; confirmQuitWhenActive: boolean; tcpPort: number;
        globalHotkey: string | null; globalHotkeyHideOnRepress: boolean; autoDetectRepos: boolean;
        workspacePrStatus: boolean; worktreeBasePath: string; newWorkspacePlacement: string; newGroupPlacement: string;
        inheritGroupOnNewWorkspace: boolean; expandGroupOnWorkspaceDrop: boolean; clipboardWrite: boolean;
    };
    appearance: {
        backgroundColor: string; backgroundOpacity: number; fontFamily: string | null; fontSize: number | null;
        windowPaddingX: number | null; windowPaddingY: number | null; isDark: boolean; theme: string | null;
        /** ghostty's adjust-cell-height: device pixels, or a percentage of the font's row height. Null when unset. */
        cellHeightAdjust: { unit: 'px' | 'percent'; value: number } | null;
        terminalTheme: { name: string | null; path: string | null; palette: Record<string, string>; error: string | null };
    };
    chrome: Data; profiles: Profile[]; remoteDaemons: RemoteDaemon[];
}
export type GeneralSettingKey = 'focus-follows-mouse' | 'focus-follows-mouse-delay' | 'tcp-port' | 'global-hotkey'
    | 'global-hotkey-hide-on-repress' | 'confirm-workspace-delete' | 'confirm-quit-when-active' | 'chrome-appearance'
    | 'chrome-colors' | 'sidebar-color-intensity' | 'sidebar-avatar-fill' | 'sidebar-avatar-stroke' | 'sidebar-group-fill'
    | 'sidebar-group-stroke' | 'show-system-stats' | 'system-stats' | 'show-system-stat-graphs' | 'sparkline-style'
    | 'sparkline-color' | 'sparkline-width' | 'search-match-color' | 'search-match-text-color' | 'search-match-current-color'
    | 'search-match-current-text-color' | 'auto-detect-repos' | 'workspace-pr-status' | 'worktree-base-path' | 'new-workspace-placement'
    | 'new-group-placement' | 'inherit-group-on-new-workspace' | 'expand-group-on-workspace-drop' | 'clipboard-write';
export type AppearanceSettingKey = 'adjust-cell-height' | 'background' | 'background-opacity' | 'font-family' | 'font-size' | 'theme'
    | 'window-padding-x' | 'window-padding-y';
export interface ApplicationSettingsAPI {
    /** Daemon application settings. api.settings remains scoped to this plugin. */
    get(): Promise<ApplicationSettings>;
    setGeneral(key: GeneralSettingKey, value: string | number | boolean): Promise<ApplicationSettings>;
    setAppearance(key: AppearanceSettingKey, value: string | number | boolean | null): Promise<ApplicationSettings>;
    setKeybinding(action: string, trigger: string | null): Promise<ApplicationSettings>;
    resetKeybindings(action?: string | null): Promise<ApplicationSettings>;
    setProfiles(profiles: Profile[]): Promise<ApplicationSettings>;
    setRemoteDaemons(daemons: RemoteDaemon[]): Promise<ApplicationSettings>;
}
export interface SnapshotPane {
    id: string; type: PaneType; title: string | null; label: string | null; status: PaneStatus;
    workingDirectory: string; workingDirectoryReal: string; agentKind: AgentKind | null; agentSessionID: string | null;
    /** The agent whose transcript the daemon found for the pane's session, or null. Never the file's path. */
    transcript?: AgentKind | null;
    plugin?: { pluginID: string; viewID: string; stateVersion: number; state: Data } | null;
    [key: string]: Json | undefined;
}
/**
 * One workspace tab (workspace-feature.md §12). `stash` is a background tab's own layout and
 * focus; it is null for the tab on screen, whose are the workspace's own fields.
 */
export interface SnapshotTab {
    id: string; name: string | null; seen: boolean;
    stash: { layout: Json; focusedPaneID: string | null; zoomedPaneID: string | null; [key: string]: unknown } | null;
}
export interface SnapshotWorkspace {
    id: string; name: string; color: WorkspaceColor; labels: string[];
    /** Every tab's panes. */
    panes: SnapshotPane[]; parkedPanes: SnapshotPane[];
    /** The TAB ON SCREEN's focus, zoom and layout; a background tab keeps its own in `tabs[].stash`. */
    focusedPaneID: string | null; zoomedPaneID: string | null; layout: Json; recentlyClosedCount: number;
    /** In bar order; never empty. */
    tabs: SnapshotTab[];
    activeTabID: string;
    [key: string]: unknown;
}
export interface StateSnapshot {
    workspaces: SnapshotWorkspace[]; groups: Data[]; topLevelOrder: Data[];
    lastActiveWorkspaceID: string | null; repos: Data[]; labelPresets: Data[];
}
export interface Snapshot { epoch: string; sequence: number; state: StateSnapshot }
