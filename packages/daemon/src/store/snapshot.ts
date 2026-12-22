/**
 * The persisted projection of `DaemonState` plus the boot-time reset.
 *
 * Specs: docs/persistence.md §2 (schema), §6 (load path), §7 (persisted vs transient);
 * docs/app-state-core.md §12.3 (stateLoaded); docs/workspace-feature.md §1.9.
 *
 * `PersistedSnapshot` is deliberately DB-agnostic: it is the exact set of fields that survive a
 * restart, in domain shapes. WP2.6 maps it onto the SQLite rows (JSON columns via
 * `@kelpi/core/codec`), so the transient-reset rules live here and only here.
 *
 * Division of labour on boot: `fromSnapshot` restores what the DB holds verbatim (statuses and
 * session ids included), and `applyLoadReset` performs the capture-then-clear step — resume
 * tuples first, then session ids nulled and non-idle statuses reset to idle.
 */

import { captureResumeTuple, resetPaneAgentStateOnLoad, type ResumeTuple } from '@kelpi/core/agent';
import {
    workspaceSidebarID,
    type IconRef,
    type SidebarID,
    type WebTab,
    type WorkspaceTabRecord
} from '@kelpi/core/codec';
import {
    allPaneIDs,
    buildLayout,
    DEFAULT_MARKDOWN_FONT_SIZE,
    removing,
    type AgentKind,
    type Pane,
    type PaneLayout,
    type PaneStatus,
    type PaneType
} from '@kelpi/core/layout';
import { backgroundStash, normalizeTabs, tabLayout, tabTree, workspaceTabs, activeTabIDOf } from './tabs.js';
import type { WorkspaceColor } from '@kelpi/protocol';
import type {
    DaemonState,
    LabelPreset,
    Repo,
    RepoAssociation,
    WebPaneState,
    WorkspaceGroup,
    WorkspaceState,
    WorkspaceTab
} from './types.js';

/** Bumped only when the snapshot shape itself changes (independent of DB migrations). */
export const PERSISTED_SNAPSHOT_VERSION = 1;

export interface PersistedPane {
    /** Plugin panes retain their state when a layout parks them. */
    readonly parked?: true;
    readonly unavailable?: { readonly type: string; readonly pluginJSON: string | null };
    readonly plugin?: import('@kelpi/protocol').PluginPaneDescriptor;
    readonly id: string;
    readonly label: string | null;
    readonly type: PaneType;
    readonly workingDirectory: string;
    /** Epoch seconds. */
    readonly createdAt: number;
    /** Epoch seconds. */
    readonly lastActivityAt: number;
    readonly agentSessionID: string | null;
    readonly pendingCodexSessionID?: string | null;
    readonly agentKind: AgentKind | null;
    /** The profile the recorded agent session was launched under; null = unknown. */
    readonly agentProfileName: string | null;
    /** Written, but reset to idle by `applyLoadReset` on the next boot. */
    readonly status: PaneStatus;
    readonly filePath: string | null;
    readonly scratchpadContent: string | null;
    /** #324: a csv pane's header-row choice. Absent in records written before it existed (= true). */
    readonly csvHeaderRow?: boolean;
    /** A terminal pane's own text size. Absent in records written before it existed (= null). */
    readonly terminalFontSize?: number | null;
    /** A scratchpad's wrap toggle. Absent in records written before it existed (= false). */
    readonly scratchpadWrap?: boolean;
    /** null for non-web panes AND for private web panes (tabs are withheld). */
    readonly webTabs: readonly WebTab[] | null;
    readonly webActiveTabID: string | null;
    readonly webIsPrivate: boolean;
}

/** workspace-feature.md §12: one tab as saved, the `workspace.tabsJSON` entry shape. */
export type PersistedTab = WorkspaceTabRecord;

export interface PersistedWorkspace {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly color: WorkspaceColor;
    readonly icon: IconRef | null;
    readonly profileName: string | null;
    readonly muted: boolean;
    /**
     * agent-lifecycle §5.10, restored as is (no pane-style reset on load). Optional because a
     * snapshot built by the legacy importer carries none; absent restores as idle.
     */
    readonly status?: PaneStatus | undefined;
    /**
     * The un-zoomed tree of the tab on screen (a zoomed workspace persists `savedLayout`).
     * Still the whole story for a reader older than tabs, so it is always written.
     */
    readonly layout: PaneLayout;
    readonly focusedPaneID: string | null;
    /**
     * §12: every tab, in order, the one on screen included. Optional because a snapshot built
     * by the legacy importer, and a row an older daemon saved, carry none: absent restores as
     * one tab holding `layout`.
     */
    readonly tabs?: readonly PersistedTab[] | undefined;
    readonly activeTabID?: string | null | undefined;
    /** Epoch seconds. */
    readonly createdAt: number;
    /** Epoch seconds. */
    readonly lastAccessedAt: number;
    readonly labels: readonly string[];
    /**
     * app-state-core.md §2.9: nested workspaces, in sidebar order. Optional because a snapshot
     * built by the legacy importer carries neither; absent restores as no children, expanded.
     */
    readonly childOrder?: readonly string[] | undefined;
    readonly childrenCollapsed?: boolean | undefined;
    /** Visible panes plus parked plugin panes; parked terminals remain transient. */
    readonly panes: readonly PersistedPane[];
    readonly repoAssociations: readonly RepoAssociation[];
}

export interface PersistedGroup {
    readonly id: string;
    readonly name: string;
    readonly color: WorkspaceColor | null;
    readonly isCollapsed: boolean;
    readonly childOrder: readonly string[];
    /** Epoch seconds. */
    readonly createdAt: number;
    readonly icon: IconRef | null;
    /**
     * app-state-core.md §5.5. Optional because a snapshot built by the legacy importer (a Swift
     * `nex.db` never had the columns) carries neither; absent restores as no repo, switch off.
     */
    readonly repoID?: string | null | undefined;
    readonly createWorktree?: boolean | undefined;
}

export interface PersistedSnapshot {
    readonly version: number;
    /** Order = the `sortOrder` column. */
    readonly workspaces: readonly PersistedWorkspace[];
    readonly groups: readonly PersistedGroup[];
    readonly topLevelOrder: readonly SidebarID[];
    readonly activeWorkspaceID: string | null;
    readonly repos: readonly Repo[];
    /** Stored beside the DB in the current app (settings JSON); carried here for one save path. */
    readonly labelPresets: readonly LabelPreset[];
    /**
     * app-state-core.md §6.5's one-shot marker (the Swift app's
     * `settings.labelPresets.migrated` UserDefaults key). OPTIONAL because a database written
     * before this key existed simply has no `appState` row for it — absent decodes as `false`,
     * which is exactly "this database has never been migrated".
     */
    readonly labelPresetsMigrated?: boolean;
}

function persistPane(pane: Pane, sidecar: WebPaneState | undefined): PersistedPane {
    const isWeb = pane.type === 'web';
    const isPrivate = isWeb ? (sidecar?.isPrivate ?? false) : false;
    // Private web panes persist the flag but never the tabs (§2.2 / §7.1): a restored private
    // pane comes back blank but still private.
    const webTabs = isWeb && sidecar !== undefined && !isPrivate ? sidecar.tabs : null;
    return {
        ...(pane.plugin === undefined ? {} : { plugin: pane.plugin }),
        ...(pane.unavailable === undefined ? {} : { unavailable: pane.unavailable }),
        id: pane.id,
        label: pane.label,
        type: pane.type,
        workingDirectory: pane.workingDirectory,
        createdAt: pane.createdAt,
        lastActivityAt: pane.lastActivityAt,
        agentSessionID: pane.agentSessionID,
        ...(pane.pendingCodexSessionID != null ? { pendingCodexSessionID: pane.pendingCodexSessionID } : {}),
        agentKind: pane.agentKind,
        agentProfileName: pane.agentProfileName,
        status: pane.status,
        filePath: pane.filePath,
        scratchpadContent: pane.scratchpadContent,
        csvHeaderRow: pane.csvHeaderRow,
        terminalFontSize: pane.terminalFontSize,
        scratchpadWrap: pane.scratchpadWrap,
        webTabs,
        webActiveTabID: webTabs === null ? null : (sidecar?.activeTabID ?? null),
        webIsPrivate: isPrivate
    };
}

function persistWorkspace(workspace: WorkspaceState): PersistedWorkspace {
    return {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        color: workspace.color,
        icon: workspace.icon,
        profileName: workspace.profileName,
        muted: workspace.muted,
        status: workspace.status,
        layout: workspace.savedLayout ?? workspace.layout,
        focusedPaneID: workspace.focusedPaneID,
        tabs: workspaceTabs(workspace).map((tab) => ({
            id: tab.id,
            name: tab.name,
            layout: tabTree(workspace, tab),
            focusedPaneID: tabLayout(workspace, tab).focusedPaneID,
            seen: tab.seen
        })),
        activeTabID: activeTabIDOf(workspace),
        createdAt: workspace.createdAt,
        lastAccessedAt: workspace.lastAccessedAt,
        labels: [...workspace.labels],
        childOrder: [...workspace.childOrder],
        childrenCollapsed: workspace.childrenCollapsed,
        panes: [
            ...workspace.panes.map((pane) => persistPane(pane, workspace.webPanes[pane.id])),
            ...workspace.parkedPanes.filter(pane => pane.type === 'plugin').map(pane => ({ ...persistPane(pane, undefined), parked: true as const }))
        ],
        repoAssociations: workspace.repoAssociations.map((assoc) => ({ ...assoc }))
    };
}

/** Everything that survives a restart; everything else is dropped (§7.2). */
export function toSnapshot(state: DaemonState): PersistedSnapshot {
    return {
        version: PERSISTED_SNAPSHOT_VERSION,
        workspaces: state.workspaces.map(persistWorkspace),
        groups: state.groups.map((group) => ({
            id: group.id,
            name: group.name,
            color: group.color,
            isCollapsed: group.isCollapsed,
            childOrder: [...group.childOrder],
            createdAt: group.createdAt,
            icon: group.icon,
            repoID: group.repoID,
            createWorktree: group.createWorktree
        })),
        topLevelOrder: [...state.topLevelOrder],
        activeWorkspaceID: state.lastActiveWorkspaceID,
        repos: state.repos.map((repo) => ({ ...repo })),
        labelPresets: state.labelPresets.map((preset) => ({ ...preset })),
        labelPresetsMigrated: state.labelPresetsMigrated
    };
}

function restorePane(record: PersistedPane): Pane {
    return {
        ...(record.plugin === undefined ? {} : { plugin: record.plugin }),
        ...(record.unavailable === undefined ? {} : { unavailable: record.unavailable }),
        id: record.id,
        label: record.label,
        type: record.type,
        title: null,
        workingDirectory: record.workingDirectory,
        gitBranch: null,
        status: record.status,
        filePath: record.filePath,
        // Derived on load: scratchpads restore into edit mode, everything else in view mode.
        isEditing: record.type === 'scratchpad',
        externalEditorCommand: null,
        scratchpadContent: record.scratchpadContent,
        csvHeaderRow: record.csvHeaderRow ?? true,
        terminalFontSize: record.terminalFontSize ?? null,
        scratchpadWrap: record.scratchpadWrap ?? false,
        agentSessionID: record.agentSessionID,
        pendingCodexSessionID: record.pendingCodexSessionID ?? null,
        // Transient: a restored pane knows no transcript until a hook names it or the lookup by
        // session id finds it (`transcripts/locator.ts`).
        agentTranscriptPath: null,
        agentKind: record.agentKind,
        agentProfileName: record.agentProfileName ?? null,
        markdownFontSize: DEFAULT_MARKDOWN_FONT_SIZE,
        parkedSourcePaneID: null,
        agentStartedAt: null,
        backgroundTaskCount: 0,
        createdAt: record.createdAt,
        lastActivityAt: record.lastActivityAt
    };
}

function restoreWebPanes(panes: readonly PersistedPane[]): Record<string, WebPaneState> {
    const sidecars: Record<string, WebPaneState> = {};
    for (const record of panes) {
        if (record.type !== 'web') continue;
        const tabs = record.webTabs ?? [];
        const activeTabID =
            record.webActiveTabID !== null && tabs.some((tab) => tab.id === record.webActiveTabID)
                ? record.webActiveTabID
                : (tabs[0]?.id ?? null);
        sidecars[record.id] = { tabs, activeTabID, isPrivate: record.webIsPrivate };
    }
    return sidecars;
}

/**
 * The recovered tab's id: a real UUID (the `tabsJSON` decoder takes nothing else), derived from
 * the workspace's so that the restore stays pure and a second boot recovers to the same id.
 * The workspace id's hex digits reversed, with `attempt` added to the last, in UUID shape.
 */
export function recoveredTabID(workspaceID: string, attempt: number): string {
    const hex = workspaceID.replace(/[^0-9a-fA-F]/g, '').toUpperCase().padEnd(32, '0').slice(0, 32);
    const digits = [...hex].reverse();
    const last = (parseInt(digits[31] as string, 16) + attempt) % 16;
    digits[31] = last.toString(16).toUpperCase();
    const flat = digits.join('');
    return `${flat.slice(0, 8)}-${flat.slice(8, 12)}-${flat.slice(12, 16)}-${flat.slice(16, 20)}-${flat.slice(20, 32)}`;
}

interface RestoredTabs {
    readonly tabs: readonly WorkspaceTab[];
    readonly activeTabID: string;
}

/**
 * workspace-feature.md §12, persistence.md §6: the tabs of a restored workspace, made to obey
 * the invariants whatever the row says.
 *
 * - No saved tabs (an importer snapshot, a row from before tabs, or one an older daemon saved
 *   after a newer one wrote tabs, since it drops the column) is one tab holding `layout`.
 * - `layout` and `focusedPaneID` are the tab on screen's, whatever its `tabsJSON` entry says:
 *   they are what an older daemon would have edited, so they are the freshest.
 * - A pane belongs to one tab: the tab on screen claims first, then the others in order, and
 *   a pane the workspace no longer has is dropped from every tree.
 * - A pane in no tree at all (left behind by an older daemon, which keeps every pane but only
 *   the tree on screen) goes into one recovered tab at the end, so it is never invisible. An
 *   empty tab on screen takes them itself.
 */
function restoreTabs(record: PersistedWorkspace, paneIDs: readonly string[]): RestoredTabs & {
    readonly layout: PaneLayout;
} {
    const live = new Set(paneIDs);
    let layout = record.layout;
    for (const id of allPaneIDs(layout)) if (!live.has(id)) layout = removing(layout, id);
    const claimed = new Set(allPaneIDs(layout));

    const saved = record.tabs ?? [];
    const activeID = record.activeTabID ?? null;
    const usable = activeID !== null && saved.some((tab) => tab.id === activeID);
    const tabs: WorkspaceTab[] = [];
    const ids = new Set<string>();
    if (usable) {
        for (const entry of saved) {
            if (ids.has(entry.id)) continue;
            ids.add(entry.id);
            if (entry.id === activeID) {
                tabs.push({ id: entry.id, name: entry.name, stash: null, seen: true });
                continue;
            }
            let tree = entry.layout;
            for (const id of allPaneIDs(tree)) {
                if (claimed.has(id) || !live.has(id)) tree = removing(tree, id);
            }
            const kept = allPaneIDs(tree);
            if (kept.length === 0) continue;
            kept.forEach((id) => claimed.add(id));
            const focused = entry.focusedPaneID !== null && kept.includes(entry.focusedPaneID) ? entry.focusedPaneID : (kept[0] as string);
            tabs.push({ id: entry.id, name: entry.name, stash: backgroundStash(tree, focused), seen: entry.seen });
        }
    } else {
        tabs.push({ id: record.id, name: null, stash: null, seen: true });
    }
    const activeTabID = usable ? (activeID as string) : record.id;

    const orphans = paneIDs.filter((id) => !claimed.has(id));
    if (orphans.length > 0) {
        const tree = buildLayout('tiled', orphans);
        if (allPaneIDs(layout).length === 0) {
            layout = tree;
        } else {
            let recoveredID = recoveredTabID(record.id, 0);
            for (let attempt = 1; ids.has(recoveredID) || recoveredID === activeTabID; attempt++) {
                recoveredID = recoveredTabID(record.id, attempt);
            }
            tabs.push({ id: recoveredID, name: null, stash: backgroundStash(tree, orphans[0] as string), seen: false });
        }
    }
    return { tabs, activeTabID, layout };
}

export interface FromSnapshotOptions {
    /** Default cwd for panes created afterwards; environment, never persisted. */
    readonly homeDirectory: string;
}

interface NestingRepair {
    readonly workspaces: WorkspaceState[];
    readonly groups: WorkspaceGroup[];
    readonly topLevelOrder: SidebarID[];
}

/**
 * app-state-core.md §2.9: make the restored nesting obey its invariants, whatever the rows say
 * (a hand-edited file, or a database an older daemon wrote to after a newer one nested).
 *
 * - A child id must name another live workspace, once, under one parent (the first claim wins).
 * - Nesting is one level: a workspace that is itself nested keeps no children.
 * - A nested workspace lives only under its parent, so its top-level or group entry is dropped.
 * - A live workspace that is neither nested nor placed (one these rules released, or one an older
 *   daemon's save left in no order at all, since it drops the nesting columns) lands at the top
 *   level, so no workspace is ever missing from the sidebar.
 */
export function repairNesting(
    workspaces: readonly WorkspaceState[],
    groups: readonly WorkspaceGroup[],
    topLevelOrder: readonly SidebarID[]
): NestingRepair {
    const live = new Set(workspaces.map((workspace) => workspace.id));
    const parentOf = new Map<string, string>();
    for (const workspace of workspaces) {
        for (const id of workspace.childOrder) {
            if (!live.has(id) || id === workspace.id || parentOf.has(id)) continue;
            parentOf.set(id, workspace.id);
        }
    }
    // One level: a parent that is itself claimed gives its children back.
    for (const [childID, parentID] of [...parentOf]) {
        if (parentOf.has(parentID)) parentOf.delete(childID);
    }

    const repaired = workspaces.map((workspace) => {
        const childOrder = workspace.childOrder.filter((id, index) =>
            parentOf.get(id) === workspace.id && workspace.childOrder.indexOf(id) === index
        );
        const same =
            childOrder.length === workspace.childOrder.length &&
            childOrder.every((id, index) => workspace.childOrder[index] === id);
        return same ? workspace : { ...workspace, childOrder };
    });
    const order = topLevelOrder.filter((entry) => !(entry.kind === 'workspace' && parentOf.has(entry.id)));
    const repairedGroups = groups.map((group) => {
        const childOrder = group.childOrder.filter((id) => !parentOf.has(id));
        return childOrder.length === group.childOrder.length ? group : { ...group, childOrder };
    });

    // Released children first, in their old parent's order, then any other unplaced workspace.
    const released = workspaces
        .flatMap((workspace) => workspace.childOrder)
        .filter((id) => live.has(id) && !parentOf.has(id));
    const placed = new Set<string>([
        ...parentOf.keys(),
        ...order.filter((entry) => entry.kind === 'workspace').map((entry) => entry.id),
        ...repairedGroups.flatMap((group) => group.childOrder)
    ]);
    for (const id of [...released, ...workspaces.map((workspace) => workspace.id)]) {
        if (placed.has(id)) continue;
        placed.add(id);
        order.push(workspaceSidebarID(id));
    }
    return { workspaces: repaired, groups: repairedGroups, topLevelOrder: order };
}

/**
 * Rebuild state from the DB. Transient fields take their defaults; persisted statuses and
 * session ids are restored VERBATIM — clearing them is `applyLoadReset`'s job, which runs after
 * the resume tuples are captured (§6.2 steps 4–5).
 */
export function fromSnapshot(
    snapshot: PersistedSnapshot,
    options: FromSnapshotOptions
): DaemonState {
    const workspaces: WorkspaceState[] = (snapshot.workspaces ?? []).map((record) => {
        const panes = (record.panes ?? []).filter(pane => !pane.parked).map(restorePane);
        const restored = restoreTabs(record, panes.map((pane) => pane.id));
        const focusedPaneID =
            record.focusedPaneID !== null && allPaneIDs(restored.layout).includes(record.focusedPaneID)
                ? record.focusedPaneID
                : (allPaneIDs(restored.layout)[0] ?? null);
        return normalizeTabs({
            id: record.id,
            name: record.name,
            slug: record.slug,
            color: record.color,
            icon: record.icon,
            profileName: record.profileName,
            muted: record.muted === true,
            status: record.status ?? 'idle',
            panes,
            parkedPanes: (record.panes ?? []).filter(pane => pane.parked).map(restorePane),
            tabs: restored.tabs,
            activeTabID: restored.activeTabID,
            layout: restored.layout,
            focusedPaneID,
            focusHistory: [],
            repoAssociations: record.repoAssociations ?? [],
            recentlyClosedPanes: [],
            webPanes: restoreWebPanes(record.panes ?? []),
            zoomedPaneID: null,
            savedLayout: null,
            searchingPaneID: null,
            searchNeedle: '',
            searchTotal: null,
            searchSelected: null,
            currentLayoutIndex: null,
            createdAt: record.createdAt,
            lastAccessedAt: record.lastAccessedAt,
            labels: record.labels ?? [],
            childOrder: record.childOrder ?? [],
            childrenCollapsed: record.childrenCollapsed === true,
            isSyncInputActive: false,
            syncInputExcluded: [],
            pullRequests: []
        } satisfies WorkspaceState);
    });

    // §5.5: a group's repo must still be in the registry. A row naming a repo that is gone (a
    // hand-edited file, or a save racing a removal) restores as no repo rather than dangling.
    const repoIDs = new Set((snapshot.repos ?? []).map((repo) => repo.id));
    const groups: WorkspaceGroup[] = (snapshot.groups ?? []).map((record) => {
        const repoID =
            record.repoID !== undefined && record.repoID !== null && repoIDs.has(record.repoID)
                ? record.repoID
                : null;
        return {
            id: record.id,
            name: record.name,
            color: record.color,
            isCollapsed: record.isCollapsed,
            childOrder: record.childOrder ?? [],
            createdAt: record.createdAt,
            icon: record.icon,
            repoID,
            createWorktree: repoID !== null && record.createWorktree === true
        };
    });

    // Legacy synthesis: a DB predating groups has no top-level order (§2.1 / §6.2 step 3).
    const loadedOrder = snapshot.topLevelOrder ?? [];
    const synthesizedOrder =
        loadedOrder.length > 0
            ? [...loadedOrder]
            : workspaces.map((workspace) => workspaceSidebarID(workspace.id));
    const nesting = repairNesting(workspaces, groups, synthesizedOrder);

    const activeID = snapshot.activeWorkspaceID;
    const lastActiveWorkspaceID =
        activeID !== null && activeID !== undefined && workspaces.some((w) => w.id === activeID)
            ? activeID
            : (workspaces[0]?.id ?? null);

    return {
        workspaces: nesting.workspaces,
        groups: nesting.groups,
        topLevelOrder: nesting.topLevelOrder,
        lastActiveWorkspaceID,
        repos: snapshot.repos ?? [],
        labelPresets: snapshot.labelPresets ?? [],
        // A pre-key database has no marker at all, which is "never migrated" (§6.5).
        labelPresetsMigrated: snapshot.labelPresetsMigrated ?? false,
        homeDirectory: options.homeDirectory
    };
}

export interface LoadResetResult {
    readonly state: DaemonState;
    /** Captured BEFORE clearing; boot spawns PTYs, settles ~2 s, then types the resume. */
    readonly resumeTuples: readonly ResumeTuple[];
}

/**
 * Capture resume tuples before clearing live bindings and statuses. A surviving
 * terminal gets its state back on adoption. Cold shells keep only the Codex
 * retry id and the last-known agent kind and profile.
 */
export function applyLoadReset(state: DaemonState): LoadResetResult {
    const resumeTuples: ResumeTuple[] = [];
    let anyChanged = false;

    const resetLane = (panes: readonly Pane[]): readonly Pane[] => {
        let laneChanged = false;
        const next = panes.map((pane) => {
            const tuple = captureResumeTuple(pane.id, pane);
            if (tuple !== null) resumeTuples.push(tuple);
            const reset = resetPaneAgentStateOnLoad(pane);
            if (
                reset.status === pane.status &&
                reset.agentSessionID === pane.agentSessionID &&
                (reset.pendingCodexSessionID ?? null) === (pane.pendingCodexSessionID ?? null) &&
                reset.agentStartedAt === pane.agentStartedAt &&
                reset.backgroundTaskCount === pane.backgroundTaskCount
            ) {
                return pane;
            }
            laneChanged = true;
            return { ...pane, ...reset };
        });
        if (!laneChanged) return panes;
        anyChanged = true;
        return next;
    };

    const workspaces = state.workspaces.map((workspace) => {
        const panes = resetLane(workspace.panes);
        const parkedPanes = resetLane(workspace.parkedPanes);
        if (panes === workspace.panes && parkedPanes === workspace.parkedPanes) return workspace;
        return { ...workspace, panes, parkedPanes };
    });

    return {
        state: anyChanged ? { ...state, workspaces } : state,
        resumeTuples
    };
}
