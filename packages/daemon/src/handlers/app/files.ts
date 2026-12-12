/**
 * `open` (markdown, or a csv pane for `.csv`/`.tsv` and an image pane for an image file unless
 * `as: 'markdown'`, #324 and content-panes.md §12) and `diff` (diff pane): socket-handlers.md
 * §8.1–§8.2. Both fire-and-forget.
 *
 * Routing is identical for the two: a known caller pane routes the open to ITS workspace,
 * otherwise the active workspace takes it, and with no active workspace the message is dropped.
 * Both focus the caller first only when they carry `focus: true` (the window's ⌘O, Finder, a
 * drop, its Open Diff action, `kelpi open --focus`, `kelpi diff --focus`). A background open
 * (#295 for `open`, #298 for `diff`) names the caller as the split source and leaves focus
 * alone. Only `open` honours `reuse` (`kelpi open --here`), which converts the caller's pane
 * in place by parking it; `diff` never reuses.
 *
 * "Known pane" deliberately means a VISIBLE pane (`workspace.panes`) — a parked source pane is
 * not addressable by user commands.
 */

import path from 'node:path';

import { isCsvPath, isImagePath } from '@kelpi/protocol';

import {
    workspaceByID,
    workspaceContainingVisiblePane,
    type DaemonState
} from '../../store/index.js';
import { forCommand, refreshSyncGroup } from './common.js';
import type { AppContext, AppDeps, AppHandler } from './context.js';

interface Route {
    readonly workspaceID: string;
    /** The caller pane, when it is a live visible pane of that workspace. */
    readonly paneID: string | null;
}

function route(state: DaemonState, paneID: string | undefined): Route | null {
    if (paneID !== undefined) {
        const workspace = workspaceContainingVisiblePane(state, paneID);
        if (workspace !== null) return { workspaceID: workspace.id, paneID };
    }
    const active = state.lastActiveWorkspaceID;
    if (active === null || workspaceByID(state, active) === null) return null;
    return { workspaceID: active, paneID: null };
}

/**
 * §CONT-130 / §CONT-131: a relative path resolves against the **originating pane's** working
 * directory, then the target workspace's **focused pane's**, and is otherwise left exactly as
 * it came (`AppReducer+SearchNotify.swift:110-126`, `AppReducer.swift:2468-2494`).
 *
 * The `kelpi` CLI absolutises before it sends (`cli/src/commands/openmd.ts`), so this chain is
 * inert for the common path and deliberately stays that way — it is what makes a RAW socket
 * client, the shell's `open-file` forward and a hand-written `{"command":"open"}` behave like
 * the Swift app instead of resolving against the *daemon's* cwd, which is whatever directory
 * `kelpid` happened to be launched from and is never what the caller meant.
 *
 * One deliberate widening of the Swift chain: a `~`-prefixed path is left alone rather than
 * appended to a cwd. `NSString.appendingPathComponent` produces `<cwd>/~/x` there, a path that
 * cannot exist; handing it to the opener untouched is the only reading that is ever right.
 */
function resolveAgainstPane(state: DaemonState, target: Route, filePath: string): string {
    if (filePath === '' || path.isAbsolute(filePath) || filePath.startsWith('~')) return filePath;
    const workspace = workspaceByID(state, target.workspaceID);
    if (workspace === null) return filePath;
    const cwdOf = (paneID: string | null): string | null => {
        if (paneID === null) return null;
        const directory = workspace.panes.find((entry) => entry.id === paneID)?.workingDirectory;
        return typeof directory === 'string' && directory.length > 0 ? directory : null;
    };
    const cwd = cwdOf(target.paneID) ?? cwdOf(workspace.focusedPaneID);
    return cwd === null ? filePath : path.join(cwd, filePath);
}

/** Where an `open` lands, and what a paired device's is judged against (`resolveOpenTarget`). */
export interface OpenTarget {
    readonly workspaceID: string;
    /**
     * The pane the open is judged by (socket-handlers.md §8.1.1): the caller's pane when it is a
     * visible one, else the workspace's focused pane (whose directory a relative path also
     * resolves against), else null.
     */
    readonly judgePaneID: string | null;
    /** The path as the handler will open it: a relative one joined onto that pane's directory. */
    readonly path: string;
}

/**
 * The routing and path resolution the `open` handler below performs, read without dispatching:
 * `ws/sync.ts` checks a paired device's open against it before the handler runs. Null when the
 * handler would drop the open (no caller pane and no active workspace).
 */
export function resolveOpenTarget(state: DaemonState, paneID: string | undefined, filePath: string): OpenTarget | null {
    const target = route(state, paneID);
    if (target === null) return null;
    const focused = workspaceByID(state, target.workspaceID)?.focusedPaneID ?? null;
    return { workspaceID: target.workspaceID, judgePaneID: target.paneID ?? focused, path: resolveAgainstPane(state, target, filePath) };
}

/** Where a `diff` lands, and what a paired device's is judged against (`resolveDiffTarget`). */
export interface DiffTarget {
    readonly workspaceID: string;
    /** As `OpenTarget.judgePaneID`: the caller's visible pane, else the focused one, else null. */
    readonly judgePaneID: string | null;
    /** The repository folder as the handler will use it: a relative one joined onto that pane's. */
    readonly repoPath: string;
    /** The scope as the handler will use it, when one was sent. */
    readonly targetPath?: string;
}

/**
 * The routing and path resolution the `diff` handler below performs, read without dispatching:
 * `ws/sync.ts` checks a paired device's diff against it (socket-handlers.md §8.2.1). Null when
 * the handler would drop the diff.
 */
export function resolveDiffTarget(state: DaemonState, paneID: string | undefined, repoPath: string, targetPath: string | undefined): DiffTarget | null {
    const target = route(state, paneID);
    if (target === null) return null;
    const focused = workspaceByID(state, target.workspaceID)?.focusedPaneID ?? null;
    return {
        workspaceID: target.workspaceID,
        judgePaneID: target.paneID ?? focused,
        repoPath: resolveAgainstPane(state, target, repoPath),
        ...(targetPath !== undefined ? { targetPath: resolveAgainstPane(state, target, targetPath) } : {})
    };
}

/** The pane type `open` picks by extension; markdown (the reducer's default) when neither. */
function routedPaneType(filePath: string): { readonly paneType?: 'csv' | 'image' } {
    if (isCsvPath(filePath)) return { paneType: 'csv' };
    if (isImagePath(filePath)) return { paneType: 'image' };
    return {};
}

export function fileHandlerEntries(deps: AppDeps): readonly (readonly [string, AppHandler])[] {
    return [
        forCommand('open', (msg, ctx) => {
            const state = ctx.store.getState();
            const target = route(state, msg.pane_id);
            if (target === null) return;
            const filePath = resolveAgainstPane(state, target, msg.path);
            /*
             * #295: only a FOCUSING open (the window's ⌘O, Finder, a drop, `--focus`) focuses the
             * caller first, which is what makes the preview split beside it. A background open
             * (an agent's `kelpi open`) names the caller as the split source instead, so the pane
             * lands in the same place and the user's focus never moves.
             */
            const focus = msg.focus === true;
            if (focus && target.paneID !== null) {
                ctx.store.dispatch({
                    type: 'focus-pane',
                    workspaceID: target.workspaceID,
                    paneID: target.paneID
                });
            }
            ctx.store.dispatch({
                type: 'open-markdown-pane',
                workspaceID: target.workspaceID,
                paneID: deps.uuid(),
                filePath,
                now: deps.now(),
                // Reuse only applies to the caller's own pane; the fallback branch never reuses.
                ...(msg.reuse && target.paneID !== null ? { reusePaneID: target.paneID } : {}),
                ...(target.paneID !== null ? { sourcePaneID: target.paneID } : {}),
                // #324: `.csv`/`.tsv` open as a csv document pane, and an image file as an image
                // pane (§12), unless the caller forced markdown (`kelpi md data.csv` sends
                // `as: 'markdown'`).
                ...(msg.as !== 'markdown' ? routedPaneType(filePath) : {}),
                focus
            });
            // `--here` parks a shell, which changes the sync broadcast group.
            refreshSyncGroup(ctx, target.workspaceID);
            deps.persist();
        }),
        forCommand('diff', (msg, ctx) => {
            const state = ctx.store.getState();
            const target = route(state, msg.pane_id);
            if (target === null) return;
            // §CONT-131: the repo path and the optional scope both go through the same chain —
            // `kelpi diff ../other` names a sibling checkout, not a directory under `kelpid`'s cwd.
            const repoPath = resolveAgainstPane(state, target, msg.repo_path);
            const targetPath =
                msg.target_path === undefined
                    ? undefined
                    : resolveAgainstPane(state, target, msg.target_path);
            // #298: as `open` above: only a focusing diff focuses the caller first.
            const focus = msg.focus === true;
            if (focus && target.paneID !== null) {
                ctx.store.dispatch({
                    type: 'focus-pane',
                    workspaceID: target.workspaceID,
                    paneID: target.paneID
                });
            }
            ctx.store.dispatch({
                type: 'open-diff-pane',
                workspaceID: target.workspaceID,
                paneID: deps.uuid(),
                repoPath,
                now: deps.now(),
                ...(targetPath !== undefined ? { targetPath } : {}),
                ...(target.paneID !== null ? { sourcePaneID: target.paneID } : {}),
                focus
            });
            refreshSyncGroup(ctx, target.workspaceID);
            deps.persist();
        })
    ];
}
