/**
 * Pane reducers: creation, splitting, closing, parking, moving, resizing, and the content-pane
 * opening actions (records + layout only — rendering lands in M5).
 *
 * Spec: docs/workspace-feature.md §7.2–§7.9, §7.11; docs/pane-layout.md §12;
 * docs/socket-handlers.md §4.11 (pane-move-to-workspace).
 *
 * Swift quirks are preserved deliberately (PLAN.md lists no fixes for them) and flagged QUIRK:
 *  - `create-pane` replaces the whole layout unconditionally (only correct on an empty
 *    workspace; the caller contract routes populated workspaces to split instead).
 *  - `split-pane-at-path` does not verify the focused pane still exists (stale focus appends an
 *    orphan pane).
 *  - `reopen-closed-pane` pops the snapshot BEFORE the focus guard, so it can be consumed and
 *    lost.
 *  - a reopened PRIVATE web pane gets no sidecar entry.
 *  - `move-pane-adjacent` onto itself leaves the layout alone but still refocuses and clears
 *    `currentLayoutIndex`.
 */

// POSIX-only path splitting, kept dependency-free: this module must stay importable in the
// browser (the client replays store reducers/events), so node:path is off limits.
const basename = (p: string): string => {
    const trimmed = p.replace(/\/+$/, '');
    const idx = trimmed.lastIndexOf('/');
    return idx === -1 ? trimmed : trimmed.slice(idx + 1);
};
const dirname = (p: string): string => {
    const trimmed = p.replace(/\/+$/, '');
    const idx = trimmed.lastIndexOf('/');
    if (idx === -1) return '.';
    if (idx === 0) return '/';
    return trimmed.slice(0, idx);
};
import { PANE_FONT_SIZE_MAX, PANE_FONT_SIZE_MIN } from '@kelpi/protocol';
import { resumeCommand } from '@kelpi/core/agent';
import {
    allPaneIDs,
    isTerminalPane,
    isUsingExternalEditor,
    leaf,
    movingPane,
    neighborPaneID,
    removing,
    replacing,
    resizePaneShare,
    splitting,
    swappingLeaves,
    updatingSplitRatio,
    type Pane
} from '@kelpi/core/layout';
import type { DaemonState, DomainAction, WebPaneState, WorkspaceState } from '../types.js';
import { MAX_RECENTLY_CLOSED_PANES } from '../types.js';
import {
    appendPane,
    clearSearchIfTargets,
    findParkedPane,
    focusCreatedPane,
    findVisiblePane,
    mutatePane,
    movingCargo,
    mutateVisiblePane,
    newPane,
    popFocusFromHistory,
    removeVisiblePane,
    restoreZoomIfNeeded,
    scrubFocusHistory,
    setFocus,
    updateWorkspace
} from './helpers.js';
import { normalizeURLInput } from './url.js';

// ---------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------

function createPane(
    state: DaemonState,
    action: Extract<DomainAction, { type: 'create-pane' }>
): DaemonState {
    return updateWorkspace(state, action.workspaceID, (workspace) => {
        const directory =
            action.workingDirectory !== undefined &&
            action.workingDirectory !== null &&
            action.workingDirectory !== ''
                ? action.workingDirectory
                : state.homeDirectory;
        const pane = newPane({
            id: action.paneID,
            workingDirectory: directory,
            nowMillis: action.now,
            label: action.label ?? null,
            terminalFontSize: action.terminalFontSize ?? null
        });
        // QUIRK: unconditional layout replacement (§7.2). No un-zoom, no layout-index reset.
        const next: WorkspaceState = {
            ...appendPane(workspace, pane),
            layout: leaf(pane.id)
        };
        return focusCreatedPane(next, pane.id, action.focus);
    });
}

function splitPane(
    state: DaemonState,
    action: Extract<DomainAction, { type: 'split-pane' }>
): DaemonState {
    return updateWorkspace(state, action.workspaceID, (workspace) => {
        const unzoomed = restoreZoomIfNeeded(workspace);
        const sourceID = action.sourcePaneID ?? unzoomed.focusedPaneID;
        if (sourceID === null || sourceID === undefined) return workspace;
        const source = findVisiblePane(unzoomed, sourceID);
        if (source === null) return workspace; // parked panes are not eligible
        const pane = newPane({
            id: action.paneID,
            workingDirectory: action.workingDirectory ?? source.workingDirectory,
            nowMillis: action.now,
            label: action.label ?? null,
            // A split starts at the size of the pane it came from, as a ghostty split does.
            terminalFontSize: source.terminalFontSize
        });
        const next: WorkspaceState = {
            ...appendPane(unzoomed, pane),
            layout: splitting(unzoomed.layout, sourceID, action.direction, pane.id).layout,
            currentLayoutIndex: null
        };
        return focusCreatedPane(next, pane.id, action.focus);
    });
}

function splitPaneAtPath(
    state: DaemonState,
    action: Extract<DomainAction, { type: 'split-pane-at-path' }>
): DaemonState {
    return updateWorkspace(state, action.workspaceID, (workspace) => {
        const unzoomed = restoreZoomIfNeeded(workspace);
        // #295: a named source is how a background split avoids focusing it first. It must be
        // a visible pane (the same rule as `split-pane`); only the focused-pane fallback keeps
        // the unverified QUIRK below.
        if (action.sourcePaneID !== undefined && findVisiblePane(unzoomed, action.sourcePaneID) === null) {
            return workspace;
        }
        const sourceID = action.sourcePaneID ?? unzoomed.focusedPaneID;
        if (sourceID === null) return workspace;
        // QUIRK: the focused pane's existence is NOT verified (§7.2 warning).
        const pane = newPane({
            id: action.paneID,
            workingDirectory: action.path,
            nowMillis: action.now,
            label: action.label ?? null,
            // As `split-pane`: the size of the pane it came from, when that pane is there.
            terminalFontSize: findVisiblePane(unzoomed, sourceID)?.terminalFontSize ?? null
        });
        const next: WorkspaceState = {
            ...appendPane(unzoomed, pane),
            layout: splitting(
                unzoomed.layout,
                sourceID,
                action.direction ?? 'horizontal',
                pane.id
            ).layout,
            currentLayoutIndex: null
        };
        return focusCreatedPane(next, pane.id, action.focus);
    });
}

// ---------------------------------------------------------------------------
// Closing / parking
// ---------------------------------------------------------------------------

function snapshotForReopen(workspace: WorkspaceState, pane: Pane): WorkspaceState {
    const sidecar = workspace.webPanes[pane.id];
    const webState =
        pane.type === 'web' && sidecar !== undefined && !sidecar.isPrivate ? sidecar : null;
    const snapshots = [
        ...workspace.recentlyClosedPanes,
        {
            ...(pane.plugin === undefined ? {} : { plugin: pane.plugin }),
        ...(pane.unavailable === undefined ? {} : { unavailable: pane.unavailable }),
            workingDirectory: pane.workingDirectory,
            label: pane.label,
            type: pane.type,
            filePath: pane.filePath,
            scratchpadContent: pane.scratchpadContent,
            csvHeaderRow: pane.csvHeaderRow,
            terminalFontSize: pane.terminalFontSize,
            scratchpadWrap: pane.scratchpadWrap,
            agentSessionID: pane.agentSessionID ?? (pane.agentKind === 'codex' ? pane.pendingCodexSessionID ?? null : null),
            agentKind: pane.agentKind,
            agentProfileName: pane.agentProfileName,
            markdownFontSize: pane.markdownFontSize,
            webState
        }
    ];
    while (snapshots.length > MAX_RECENTLY_CLOSED_PANES) snapshots.shift();
    return { ...workspace, recentlyClosedPanes: snapshots };
}

function withoutWebSidecar(workspace: WorkspaceState, paneID: string): WorkspaceState {
    if (workspace.webPanes[paneID] === undefined) return workspace;
    const webPanes = { ...workspace.webPanes };
    delete webPanes[paneID];
    return { ...workspace, webPanes };
}

/** §7.7 `closePane`, both branches. Exported so `pane-process-terminated` can re-enter it. */
export function closePaneInWorkspace(workspace: WorkspaceState, paneID: string): WorkspaceState {
    let next = clearSearchIfTargets(workspace, paneID);
    next = restoreZoomIfNeeded(next);

    // A) UNPARK: this pane replaced a parked terminal (`kelpi open --here`).
    const closing = findVisiblePane(next, paneID);
    const parkedSourceID = closing?.parkedSourcePaneID ?? null;
    const parked = parkedSourceID === null ? null : findParkedPane(next, parkedSourceID);
    if (closing !== null && parked !== null) {
        next = {
            ...next,
            parkedPanes: next.parkedPanes.filter((pane) => pane.id !== parked.id),
            panes: [...next.panes.filter((pane) => pane.id !== paneID), parked],
            layout: replacing(next.layout, paneID, leaf(parked.id)),
            currentLayoutIndex: null
        };
        next = scrubFocusHistory(next, paneID, parked.id);
        // DIRECT assignment: the closing pane never enters its own history.
        return { ...next, focusedPaneID: parked.id };
    }

    // B) NORMAL close.
    const pane = findVisiblePane(next, paneID);
    if (pane !== null) next = snapshotForReopen(next, pane);
    if ((pane?.type ?? null) === 'web') next = withoutWebSidecar(next, paneID);

    next = removeVisiblePane(next, paneID);
    next = {
        ...next,
        layout: removing(next.layout, paneID),
        currentLayoutIndex: null
    };
    next = scrubFocusHistory(next, paneID);

    if (next.focusedPaneID === paneID) {
        const popped = popFocusFromHistory(next, paneID);
        const fallback = allPaneIDs(next.layout)[0] ?? null;
        next = {
            ...next,
            focusHistory: popped.history,
            focusedPaneID: popped.candidate ?? fallback
        };
    }
    return next;
}

/** Park a visible pane: it leaves the layout, keeps its PTY, and lands in `parkedPanes`. */
function parkPane(workspace: WorkspaceState, paneID: string): WorkspaceState {
    const pane = findVisiblePane(workspace, paneID);
    if (pane === null) return workspace;
    let next = clearSearchIfTargets(workspace, paneID);
    next = restoreZoomIfNeeded(next);
    next = {
        ...next,
        panes: next.panes.filter((candidate) => candidate.id !== paneID),
        parkedPanes: [...next.parkedPanes, pane],
        layout: removing(next.layout, paneID),
        currentLayoutIndex: null
    };
    next = scrubFocusHistory(next, paneID);
    if (next.focusedPaneID === paneID) {
        const popped = popFocusFromHistory(next, paneID);
        next = {
            ...next,
            focusHistory: popped.history,
            focusedPaneID: popped.candidate ?? allPaneIDs(next.layout)[0] ?? null
        };
    }
    return next;
}

/** Bring a parked pane back into the layout (replacing a leaf, splitting, or as the root). */
function unparkPane(
    workspace: WorkspaceState,
    paneID: string,
    replacePaneID: string | undefined
): WorkspaceState {
    const parked = findParkedPane(workspace, paneID);
    if (parked === null) return workspace;
    const unzoomed = restoreZoomIfNeeded(workspace);
    const restored: Pane = { ...parked, parkedSourcePaneID: null };
    let next: WorkspaceState = {
        ...unzoomed,
        parkedPanes: unzoomed.parkedPanes.filter((pane) => pane.id !== paneID),
        panes: [...unzoomed.panes, restored],
        currentLayoutIndex: null
    };

    if (replacePaneID !== undefined && findVisiblePane(next, replacePaneID) !== null) {
        next = { ...next, layout: replacing(next.layout, replacePaneID, leaf(paneID)) };
    } else {
        const anchor = next.focusedPaneID ?? allPaneIDs(next.layout)[0] ?? null;
        next = {
            ...next,
            layout:
                anchor === null
                    ? leaf(paneID)
                    : splitting(next.layout, anchor, 'horizontal', paneID).layout
        };
    }
    return setFocus(next, paneID);
}

/** §7.7 `paneProcessTerminated`: three branches, checked in order. */
function paneProcessTerminated(workspace: WorkspaceState, paneID: string): WorkspaceState {
    // 1. A parked pane died: any pane pointing at it becomes a normal close.
    if (findParkedPane(workspace, paneID) !== null) {
        const parkedPanes = workspace.parkedPanes.filter((pane) => pane.id !== paneID);
        const panes = workspace.panes.map((pane) =>
            pane.parkedSourcePaneID === paneID ? { ...pane, parkedSourcePaneID: null } : pane
        );
        return { ...workspace, parkedPanes, panes };
    }
    // 2. A markdown pane's external editor exited: back to preview.
    const pane = findVisiblePane(workspace, paneID);
    if (pane !== null && pane.type === 'markdown' && pane.externalEditorCommand !== null) {
        return mutateVisiblePane(workspace, paneID, (target) => ({
            ...target,
            isEditing: false,
            externalEditorCommand: null
        }));
    }
    // 3. A shell exited → the pane closes. Only a shell: a content pane that had a PTY (a
    // markdown pane hosting `$EDITOR`, CONT-081) is already back in preview by the time its
    // process is reaped, and closing it then would delete the user's document pane because
    // they pressed ⌘E. The Swift app could not hit this — it destroyed the ghostty surface
    // explicitly rather than through a process-exit notification — so the guard is new here and
    // was found by the audit: `⌘E` out of a live editor session made the pane vanish.
    if (pane !== null && pane.type !== 'shell') return workspace;
    return closePaneInWorkspace(workspace, paneID);
}

// ---------------------------------------------------------------------------
// Reopen
// ---------------------------------------------------------------------------

function reopenClosedPane(
    workspace: WorkspaceState,
    newPaneID: string,
    nowMillis: number
): WorkspaceState {
    if (workspace.recentlyClosedPanes.length === 0) return workspace;
    const snapshots = [...workspace.recentlyClosedPanes];
    const snapshot = snapshots.pop() as (typeof snapshots)[number];
    // QUIRK (§7.9): the snapshot is consumed BEFORE the focus guard, so with no focused pane it
    // is lost.
    if (workspace.focusedPaneID === null) {
        return { ...workspace, recentlyClosedPanes: snapshots };
    }

    const pane = newPane({
        id: newPaneID,
        workingDirectory: snapshot.workingDirectory,
        nowMillis,
        label: snapshot.label,
        type: snapshot.type,
        filePath: snapshot.filePath,
        scratchpadContent: snapshot.scratchpadContent,
        csvHeaderRow: snapshot.csvHeaderRow,
        terminalFontSize: snapshot.terminalFontSize,
        scratchpadWrap: snapshot.scratchpadWrap,
        isEditing: snapshot.type === 'scratchpad'
    });
    // Only a hook can restore the live binding. Keep Codex's retry id through
    // another close or a stop while the new shell is still settling.
    const restored: Pane = {
        ...pane,
        ...(snapshot.plugin === undefined ? {} : { plugin: snapshot.plugin }),
        ...(snapshot.unavailable === undefined ? {} : { unavailable: snapshot.unavailable }),
        agentKind: snapshot.agentKind,
        ...(snapshot.type === 'shell' && snapshot.agentKind === 'codex' && snapshot.agentSessionID !== null &&
            resumeCommand('codex', snapshot.agentSessionID) !== null
            ? { pendingCodexSessionID: snapshot.agentSessionID }
            : {}),
        agentProfileName: snapshot.agentProfileName,
        markdownFontSize: snapshot.markdownFontSize
    };

    // Un-zoomed first, as every split is: a pane split into the zoomed tree alone would be in
    // no tab's tree (workspace-feature.md §12.4), drawn nowhere and dropped by the next un-zoom.
    const unzoomed = restoreZoomIfNeeded(workspace);
    let next: WorkspaceState = {
        ...unzoomed,
        recentlyClosedPanes: snapshots,
        panes: [...unzoomed.panes, restored],
        layout: splitting(unzoomed.layout, workspace.focusedPaneID, 'horizontal', newPaneID)
            .layout,
        currentLayoutIndex: null
    };
    if (snapshot.type === 'web' && snapshot.webState !== null) {
        next = { ...next, webPanes: { ...next.webPanes, [newPaneID]: snapshot.webState } };
    }
    // QUIRK: a private web pane snapshots with webState null, so the reopened pane has no
    // sidecar at all.
    return setFocus(next, newPaneID);
}

// ---------------------------------------------------------------------------
// Content panes
// ---------------------------------------------------------------------------

/** The shared "`--here` reuse" flow: park the source pane and take its slot (§7.4). */
function reuseBranch(
    workspace: WorkspaceState,
    reusePaneID: string,
    pane: Pane,
    focus: boolean | undefined
): WorkspaceState | null {
    const source = findVisiblePane(workspace, reusePaneID);
    if (source === null) return null;
    let next = clearSearchIfTargets(workspace, reusePaneID);
    next = restoreZoomIfNeeded(next);
    const attached: Pane = { ...pane, parkedSourcePaneID: reusePaneID };
    next = {
        ...next,
        layout: replacing(next.layout, reusePaneID, leaf(pane.id)),
        panes: [...next.panes.filter((candidate) => candidate.id !== reusePaneID), attached],
        parkedPanes: [...next.parkedPanes, source],
        currentLayoutIndex: null
    };
    // #295: in the background the new pane takes the parked pane's slot but not the focus,
    // unless the parked pane WAS the focused one (then the slot keeps it; see focusCreatedPane).
    return focusCreatedPane(next, pane.id, focus);
}

function openMarkdownPane(
    workspace: WorkspaceState,
    action: Extract<DomainAction, { type: 'open-markdown-pane' }>
): WorkspaceState {
    const fileName = basename(action.filePath);
    const pane = newPane({
        id: action.paneID,
        workingDirectory: dirname(action.filePath),
        nowMillis: action.now,
        label: fileName,
        title: fileName,
        // #324: a csv file opens as a csv document pane through the same placement path, and
        // an image file as an image pane (content-panes.md §12).
        type: action.paneType ?? 'markdown',
        filePath: action.filePath
    });

    if (action.reusePaneID !== undefined) {
        const reused = reuseBranch(workspace, action.reusePaneID, pane, action.focus);
        if (reused !== null) return reused;
        // A reusePaneID naming no visible pane falls through to the split path.
    }

    // Un-zoomed first (§7.4), as the diff, web, scratchpad and plugin opens are. The shipped
    // app split the zoomed leaf instead, which with tabs left the pane in no tab's tree.
    const base = restoreZoomIfNeeded(workspace);
    // #295: a background open names the caller as its source rather than focusing it first.
    const named =
        action.sourcePaneID !== undefined && findVisiblePane(base, action.sourcePaneID) !== null
            ? action.sourcePaneID
            : null;
    const sourceID = named ?? base.focusedPaneID ?? allPaneIDs(base.layout)[0] ?? null;
    const next: WorkspaceState = {
        ...appendPane(base, pane),
        layout:
            sourceID === null
                ? leaf(pane.id)
                : splitting(base.layout, sourceID, 'horizontal', pane.id).layout,
        currentLayoutIndex: null
    };
    return focusCreatedPane(next, pane.id, action.focus);
}

function openDiffPane(
    workspace: WorkspaceState,
    action: Extract<DomainAction, { type: 'open-diff-pane' }>
): WorkspaceState {
    const target = action.targetPath ?? null;
    const scopeName = target !== null && target !== '' ? basename(target) : basename(action.repoPath);
    const pane = newPane({
        id: action.paneID,
        workingDirectory: action.repoPath,
        nowMillis: action.now,
        label: scopeName,
        title: `diff: ${scopeName}`,
        type: 'diff',
        filePath: target
    });

    if (action.reusePaneID !== undefined) {
        const reused = reuseBranch(workspace, action.reusePaneID, pane, action.focus);
        if (reused !== null) return reused;
    }

    // #298: a background diff names the caller as its source rather than focusing it first.
    const named =
        action.sourcePaneID !== undefined && findVisiblePane(workspace, action.sourcePaneID) !== null
            ? action.sourcePaneID
            : null;
    const sourceID = named ?? workspace.focusedPaneID; // no allPaneIDs fallback here (§7.5)
    const base = sourceID === null ? workspace : restoreZoomIfNeeded(workspace);
    const next: WorkspaceState = {
        ...appendPane(base, pane),
        layout:
            sourceID === null
                ? leaf(pane.id)
                : splitting(base.layout, sourceID, 'horizontal', pane.id).layout,
        currentLayoutIndex: null
    };
    return focusCreatedPane(next, pane.id, action.focus);
}

function createScratchpad(
    workspace: WorkspaceState,
    action: Extract<DomainAction, { type: 'create-scratchpad' }>,
    homeDirectory: string
): WorkspaceState {
    const pane = newPane({
        id: action.paneID,
        workingDirectory: homeDirectory,
        nowMillis: action.now,
        type: 'scratchpad',
        title: 'Scratchpad',
        isEditing: true
    });
    const focusedID = workspace.focusedPaneID;
    const base = focusedID === null ? workspace : restoreZoomIfNeeded(workspace);
    const next: WorkspaceState = {
        ...appendPane(base, pane),
        layout:
            focusedID === null
                ? leaf(pane.id)
                : splitting(base.layout, focusedID, 'horizontal', pane.id).layout,
        currentLayoutIndex: null
    };
    return setFocus(next, pane.id);
}

function openWebPane(
    workspace: WorkspaceState,
    action: Extract<DomainAction, { type: 'open-web-pane' }>,
    homeDirectory: string
): WorkspaceState {
    const pane = newPane({
        id: action.paneID,
        workingDirectory: homeDirectory,
        nowMillis: action.now,
        type: 'web',
        title: 'Web'
    });
    const sidecar: WebPaneState = {
        tabs: [{ id: action.tabID, url: normalizeURLInput(action.url), title: '' }],
        activeTabID: action.tabID,
        isPrivate: action.isPrivate ?? false
    };
    const seeded: WorkspaceState = {
        ...workspace,
        webPanes: { ...workspace.webPanes, [action.paneID]: sidecar }
    };

    if (action.reusePaneID !== undefined) {
        const reused = reuseBranch(seeded, action.reusePaneID, pane, action.focus);
        if (reused !== null) return reused;
    }

    const sourceID = action.sourcePaneID ?? seeded.focusedPaneID;
    const base = sourceID === null || sourceID === undefined ? seeded : restoreZoomIfNeeded(seeded);
    const next: WorkspaceState = {
        ...appendPane(base, pane),
        layout:
            sourceID === null || sourceID === undefined
                ? leaf(pane.id)
                : splitting(base.layout, sourceID, action.direction ?? 'horizontal', pane.id)
                      .layout,
        currentLayoutIndex: null
    };
    return focusCreatedPane(next, pane.id, action.focus);
}

// ---------------------------------------------------------------------------
// Moving between workspaces (socket-handlers.md §4.11)
// ---------------------------------------------------------------------------

function movePaneToWorkspace(
    state: DaemonState,
    action: Extract<DomainAction, { type: 'move-pane-to-workspace' }>
): DaemonState {
    const source = state.workspaces.find((workspace) =>
        workspace.panes.some((pane) => pane.id === action.paneID)
    );
    if (source === undefined) return state;
    if (source.id === action.toWorkspaceID) return state;
    const target = state.workspaces.find((workspace) => workspace.id === action.toWorkspaceID);
    if (target === undefined) return state;
    const pane = findVisiblePane(source, action.paneID) as Pane;
    // A web pane's tabs live in the sidecar, not on the Pane: carry it across or the target
    // gets a blank pane. A `--here` pane's parked source goes too, or closing the pane in
    // its new workspace could never un-park it and its PTY would be stranded.
    const cargo = movingCargo(source, new Set([action.paneID]));

    let nextSource: WorkspaceState = {
        ...source,
        panes: source.panes.filter((candidate) => candidate.id !== action.paneID),
        parkedPanes:
            cargo.parked.length === 0 ? source.parkedPanes : source.parkedPanes.filter((candidate) => !cargo.ids.has(candidate.id)),
        syncInputExcluded: source.syncInputExcluded.filter((id) => id !== action.paneID),
        layout: removing(source.layout, action.paneID),
        currentLayoutIndex: null
    };
    for (const paneID of Object.keys(cargo.sidecars)) nextSource = withoutWebSidecar(nextSource, paneID);
    nextSource = scrubFocusHistory(nextSource, action.paneID);
    if (nextSource.focusedPaneID === action.paneID) {
        const popped = popFocusFromHistory(nextSource, action.paneID);
        nextSource = {
            ...nextSource,
            focusHistory: popped.history,
            focusedPaneID: popped.candidate ?? allPaneIDs(nextSource.layout)[0] ?? null
        };
    }
    nextSource = clearSearchIfTargets(nextSource, action.paneID);
    if (nextSource.zoomedPaneID === action.paneID) {
        nextSource = {
            ...nextSource,
            layout:
                nextSource.savedLayout === null
                    ? nextSource.layout
                    : removing(nextSource.savedLayout, action.paneID),
            zoomedPaneID: null,
            savedLayout: null
        };
    } else if (nextSource.savedLayout !== null) {
        // Zoomed on another pane: the tree un-zooming restores must not bring the moved pane
        // back as a leaf with no pane behind it.
        nextSource = { ...nextSource, savedLayout: removing(nextSource.savedLayout, action.paneID) };
    }

    // A zoomed target un-zooms first, as a split there would: the moved pane joins the tree the
    // tab keeps, not only the zoomed one (workspace-feature.md §12.4).
    const unzoomedTarget = restoreZoomIfNeeded(target);
    const anchor = unzoomedTarget.focusedPaneID ?? allPaneIDs(unzoomedTarget.layout)[0] ?? null;
    let nextTarget: WorkspaceState = {
        ...unzoomedTarget,
        panes: [...unzoomedTarget.panes, pane],
        parkedPanes: cargo.parked.length === 0 ? unzoomedTarget.parkedPanes : [...unzoomedTarget.parkedPanes, ...cargo.parked],
        layout:
            unzoomedTarget.layout.kind === 'empty' || anchor === null
                ? leaf(action.paneID)
                : splitting(unzoomedTarget.layout, anchor, 'horizontal', action.paneID).layout,
        currentLayoutIndex: null
    };
    if (Object.keys(cargo.sidecars).length > 0) {
        nextTarget = { ...nextTarget, webPanes: { ...nextTarget.webPanes, ...cargo.sidecars } };
    }
    nextTarget = focusCreatedPane(nextTarget, action.paneID, action.focus);

    return {
        ...state,
        workspaces: state.workspaces.map((workspace) => {
            if (workspace.id === nextSource.id) return nextSource;
            if (workspace.id === nextTarget.id) return nextTarget;
            return workspace;
        }),
        // #298: a background move leaves the user on the workspace they were on.
        lastActiveWorkspaceID: action.focus === false ? state.lastActiveWorkspaceID : action.toWorkspaceID
    };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function reducePaneAction(state: DaemonState, action: DomainAction): DaemonState {
    switch (action.type) {
        case 'create-pane':
            return createPane(state, action);
        case 'split-pane':
            return splitPane(state, action);
        case 'split-pane-at-path':
            return splitPaneAtPath(state, action);
        case 'close-pane':
            return updateWorkspace(state, action.workspaceID, (workspace) =>
                closePaneInWorkspace(workspace, action.paneID)
            );
        case 'set-pane-label':
            return updateWorkspace(state, action.workspaceID, (workspace) =>
                mutateVisiblePane(workspace, action.paneID, (pane) => ({
                    ...pane,
                    label: action.label
                }))
            );
        case 'park-pane':
            return updateWorkspace(state, action.workspaceID, (workspace) =>
                parkPane(workspace, action.paneID)
            );
        case 'unpark-pane':
            return updateWorkspace(state, action.workspaceID, (workspace) =>
                unparkPane(workspace, action.paneID, action.replacePaneID)
            );
        case 'move-pane-adjacent':
            return updateWorkspace(state, action.workspaceID, (workspace) => {
                // Both ids must name VISIBLE panes (§7.12).
                if (findVisiblePane(workspace, action.paneID) === null) return workspace;
                if (findVisiblePane(workspace, action.targetPaneID) === null) return workspace;
                // Moved in the whole tree: zoomed, the target may not be in the zoomed one, and
                // moving there would empty it while the saved tree still holds both panes.
                const unzoomed = restoreZoomIfNeeded(workspace);
                const next: WorkspaceState = {
                    ...unzoomed,
                    layout: movingPane(
                        unzoomed.layout,
                        action.paneID,
                        action.targetPaneID,
                        action.zone
                    ),
                    currentLayoutIndex: null
                };
                // #295: a background move (an agent's `kelpi pane move`) docks the pane without
                // taking the user's focus; both panes are visible, so there is focus to keep.
                return action.focus === false ? next : setFocus(next, action.paneID);
            });
        case 'move-pane-direction':
            return updateWorkspace(state, action.workspaceID, (workspace) => {
                if (workspace.zoomedPaneID !== null) return workspace; // no-op, not an un-zoom
                // #295: a background move names its pane; only the focused-pane fallback is old.
                if (action.paneID !== undefined && findVisiblePane(workspace, action.paneID) === null) {
                    return workspace;
                }
                const moving = action.paneID ?? workspace.focusedPaneID;
                if (moving === null) return workspace;
                const neighbor = neighborPaneID(workspace.layout, moving, action.direction);
                if (neighbor === null) return workspace;
                return {
                    ...workspace,
                    layout: swappingLeaves(workspace.layout, moving, neighbor),
                    currentLayoutIndex: null
                };
            });
        case 'move-pane-to-workspace':
            return movePaneToWorkspace(state, action);
        case 'resize-pane':
            return updateWorkspace(state, action.workspaceID, (workspace) => {
                const result = resizePaneShare(workspace.layout, action.paneID, action.share);
                if (result === null) return workspace;
                return { ...workspace, layout: result.layout, currentLayoutIndex: null };
            });
        case 'update-split-ratio':
            return updateWorkspace(state, action.workspaceID, (workspace) => ({
                ...workspace,
                layout: updatingSplitRatio(workspace.layout, action.splitPath, action.ratio),
                currentLayoutIndex: null
            }));
        case 'reopen-closed-pane':
            return updateWorkspace(state, action.workspaceID, (workspace) =>
                reopenClosedPane(workspace, action.paneID, action.now)
            );
        case 'pane-process-terminated': {
            const workspaceID =
                action.workspaceID ??
                state.workspaces.find(
                    (workspace) =>
                        workspace.panes.some((pane) => pane.id === action.paneID) ||
                        workspace.parkedPanes.some((pane) => pane.id === action.paneID)
                )?.id;
            if (workspaceID === undefined) return state;
            return updateWorkspace(state, workspaceID, (workspace) =>
                paneProcessTerminated(workspace, action.paneID)
            );
        }
        case 'open-markdown-pane':
            return updateWorkspace(state, action.workspaceID, (workspace) =>
                openMarkdownPane(workspace, action)
            );
        case 'open-diff-pane':
            return updateWorkspace(state, action.workspaceID, (workspace) =>
                openDiffPane(workspace, action)
            );
        case 'create-plugin-pane':
            return updateWorkspace(state, action.workspaceID, workspace => {
                if (workspace.panes.some(pane => pane.id === action.paneID)) return workspace;
                const base = restoreZoomIfNeeded(workspace);
                // #298: a background open (`kelpi plugin open`) splits beside its caller.
                const named = action.sourcePaneID !== undefined && findVisiblePane(base, action.sourcePaneID) !== null ? action.sourcePaneID : null;
                const sourceID = named ?? base.focusedPaneID ?? allPaneIDs(base.layout)[0] ?? null;
                const pane: Pane = { ...newPane({ id: action.paneID, workingDirectory: state.homeDirectory, nowMillis: action.now, type: 'plugin', label: action.title }), plugin: action.plugin };
                return focusCreatedPane({ ...appendPane(base, pane), layout: sourceID === null ? leaf(pane.id) : splitting(base.layout, sourceID, 'horizontal', pane.id).layout, currentLayoutIndex: null }, pane.id, action.focus);
            });
        case 'set-plugin-pane-state':
            return { ...state, workspaces: state.workspaces.map(workspace => {
                const update = (pane: Pane): Pane => pane.id === action.paneID && pane.type === 'plugin' ? { ...pane, plugin: action.plugin } : pane;
                if (workspace.panes.some(pane => pane.id === action.paneID)) return { ...workspace, panes: workspace.panes.map(update) };
                if (workspace.parkedPanes.some(pane => pane.id === action.paneID)) return { ...workspace, parkedPanes: workspace.parkedPanes.map(update) };
                return workspace;
            }) };
        case 'create-scratchpad':
            return updateWorkspace(state, action.workspaceID, (workspace) =>
                createScratchpad(workspace, action, state.homeDirectory)
            );
        case 'open-web-pane':
            return updateWorkspace(state, action.workspaceID, (workspace) =>
                openWebPane(workspace, action, state.homeDirectory)
            );
        case 'scratchpad-content-changed':
            return updateWorkspace(state, action.workspaceID, (workspace) =>
                mutatePane(workspace, action.paneID, (pane) => ({
                    ...pane,
                    scratchpadContent: action.content
                }))
            );
        case 'set-markdown-editing':
            return updateWorkspace(state, action.workspaceID, (workspace) => {
                const pane = findVisiblePane(workspace, action.paneID);
                // #324: a csv pane's raw-text mode (⌘E) reuses `isEditing` too.
                if (pane === null || (pane.type !== 'markdown' && pane.type !== 'csv')) return workspace;
                const next = action.editing
                    ? clearSearchIfTargets(workspace, action.paneID)
                    : workspace;
                return mutateVisiblePane(next, action.paneID, (target) => ({
                    ...target,
                    isEditing: action.editing,
                    // CONT-081: an explicit command wins (the pane is about to host a PTY);
                    // without one the pane keeps whatever it had, and leaving edit mode always
                    // clears it so the surface teardown and the record agree (CONT-090).
                    externalEditorCommand: action.editing
                        ? (action.externalEditorCommand ?? target.externalEditorCommand)
                        : null
                }));
            });
        case 'set-csv-header-row':
            return updateWorkspace(state, action.workspaceID, (workspace) => {
                const update = (pane: Pane): Pane =>
                    pane.id === action.paneID && pane.type === 'csv' && pane.csvHeaderRow !== action.on
                        ? { ...pane, csvHeaderRow: action.on }
                        : pane;
                // Visible or parked: a `--here` csv pane can be parked behind its replacement.
                const visible = workspace.panes.some((pane) => pane.id === action.paneID);
                if (visible) {
                    const panes = workspace.panes.map(update);
                    return panes.every((pane, index) => pane === workspace.panes[index]) ? workspace : { ...workspace, panes };
                }
                const parkedPanes = workspace.parkedPanes.map(update);
                return parkedPanes.every((pane, index) => pane === workspace.parkedPanes[index])
                    ? workspace
                    : { ...workspace, parkedPanes };
            });
        case 'set-markdown-font-size':
            return updateWorkspace(state, action.workspaceID, (workspace) => {
                const pane = findVisiblePane(workspace, action.paneID);
                if (pane === null || pane.type !== 'markdown' || pane.isEditing) return workspace;
                const size = Math.max(8, Math.min(32, Math.round(action.size)));
                return mutateVisiblePane(workspace, action.paneID, (target) => ({
                    ...target,
                    markdownFontSize: size
                }));
            });
        case 'set-terminal-font-size':
            return updateWorkspace(state, action.workspaceID, (workspace) => {
                const pane = findVisiblePane(workspace, action.paneID);
                // A shell, or a markdown pane while an external `$EDITOR` runs in it: what renders a terminal.
                if (pane === null || !(isTerminalPane(pane) || isUsingExternalEditor(pane))) return workspace;
                const size =
                    action.size === null
                        ? null
                        : Math.max(PANE_FONT_SIZE_MIN, Math.min(PANE_FONT_SIZE_MAX, Math.round(action.size)));
                if (size === pane.terminalFontSize) return workspace;
                return mutateVisiblePane(workspace, action.paneID, (target) => ({
                    ...target,
                    terminalFontSize: size
                }));
            });
        case 'set-scratchpad-wrap':
            return updateWorkspace(state, action.workspaceID, (workspace) => {
                const pane = findVisiblePane(workspace, action.paneID);
                if (pane === null || pane.type !== 'scratchpad' || pane.scratchpadWrap === action.on) return workspace;
                return mutateVisiblePane(workspace, action.paneID, (target) => ({
                    ...target,
                    scratchpadWrap: action.on
                }));
            });
        default:
            return state;
    }
}
