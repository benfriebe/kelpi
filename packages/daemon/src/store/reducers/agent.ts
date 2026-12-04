/**
 * Agent lifecycle, live pane metadata and synchronise-input reducers.
 *
 * Spec: docs/workspace-feature.md §7.10 (agent status), §7.11 (title/cwd/branch),
 * §7.15 (sync input); docs/agent-lifecycle.md §5 (the state machine itself, which
 * lives in @kelpi/core/agent — this module only routes and applies it).
 */

import {
    reduceAgentEvent,
    type AgentEvent,
    type AgentEventResult,
    type AgentKind,
    type AgentTurnMemory
} from '@kelpi/core/agent';
import type { Pane } from '@kelpi/core/layout';
import type { DaemonState, DomainAction, WorkspaceState } from '../types.js';
import { findPane, mutatePane, seconds, updateWorkspace } from './helpers.js';

/** The workspace holding the pane in EITHER lane (agent events reach parked panes). */
function workspaceIDForPane(
    state: DaemonState,
    paneID: string,
    hint: string | undefined
): string | undefined {
    if (hint !== undefined) {
        const hinted = state.workspaces.find((workspace) => workspace.id === hint);
        if (hinted !== undefined && findPane(hinted, paneID) !== null) return hint;
    }
    return state.workspaces.find(
        (workspace) =>
            workspace.panes.some((pane) => pane.id === paneID) ||
            workspace.parkedPanes.some((pane) => pane.id === paneID)
    )?.id;
}

/**
 * Run the agent machine WITHOUT mutating: handlers need `effects` (notification, background-work
 * suppression, persist-immediately) and would otherwise have to re-derive the pane lookup.
 * Returns null when no workspace holds the pane.
 */
export function previewAgentEvent(
    state: DaemonState,
    paneID: string,
    event: AgentEvent,
    now: number,
    turn?: AgentTurnMemory | undefined
): AgentEventResult | null {
    const workspaceID = workspaceIDForPane(state, paneID, undefined);
    if (workspaceID === undefined) return null;
    const workspace = state.workspaces.find((candidate) => candidate.id === workspaceID);
    const pane = workspace === undefined ? null : findPane(workspace, paneID);
    if (pane === null) return null;
    return reduceAgentEvent(pane, event, { now, paneKind: pane.type, turn });
}

/**
 * Phase 2 Chat: a transcript path answers for exactly the session and agent it was checked
 * against (`transcripts/validate.ts` matches the file's name to the session id). Whatever moves
 * the pane to another session, ends it, or hands the pane to the other agent drops the path, so
 * a lookup or a hook for the new session has to name the new file before Chat reads anything.
 * Re-binding the same session (every hook line's dual-fire does) keeps it.
 */
function keepTranscriptForSession(before: Pane, after: Pane): Pane {
    if (after.agentTranscriptPath === null) return after;
    if (after.agentSessionID === before.agentSessionID && after.agentKind === before.agentKind) return after;
    return { ...after, agentTranscriptPath: null };
}

function applyAgentEvent(
    workspace: WorkspaceState,
    paneID: string,
    event: AgentEvent,
    now: number,
    turn: AgentTurnMemory | undefined
): WorkspaceState {
    return mutatePane(workspace, paneID, (pane) => {
        // The turn memory is the caller's to store (`handlers/app/agent-turns.ts`); the pane
        // record never holds it, so a change to it alone sends no delta to any client.
        const result = reduceAgentEvent(pane, event, { now, paneKind: pane.type, turn });
        if (!result.effects.changed) return pane;
        const next: Pane = { ...pane, ...result.state };
        return keepTranscriptForSession(pane, next);
    });
}

/**
 * `pane-agent-transcript`: store or forget the checked path, only while the pane is still bound
 * to the session and agent it was checked for. The same path again is no change, so a hook that
 * repeats it (every `stop` does) sends no delta.
 */
function setAgentTranscript(pane: Pane, sessionID: string, agent: AgentKind, path: string | null): Pane {
    if (pane.agentSessionID !== sessionID || pane.agentKind !== agent) return pane;
    if (pane.agentTranscriptPath === path) return pane;
    return { ...pane, agentTranscriptPath: path };
}

export function reduceAgentAction(state: DaemonState, action: DomainAction): DaemonState {
    switch (action.type) {
        case 'pane-agent-event': {
            const workspaceID = workspaceIDForPane(state, action.paneID, action.workspaceID);
            if (workspaceID === undefined) return state;
            return updateWorkspace(state, workspaceID, (workspace) =>
                applyAgentEvent(workspace, action.paneID, action.event, action.now, action.turn)
            );
        }
        case 'pane-agent-state-restored': {
            const workspaceID = workspaceIDForPane(state, action.paneID, undefined);
            if (workspaceID === undefined) return state;
            return updateWorkspace(state, workspaceID, (workspace) =>
                mutatePane(workspace, action.paneID, (pane) => keepTranscriptForSession(pane, { ...pane, ...action.agent }))
            );
        }
        case 'pane-agent-transcript': {
            const workspaceID = workspaceIDForPane(state, action.paneID, undefined);
            if (workspaceID === undefined) return state;
            return updateWorkspace(state, workspaceID, (workspace) =>
                mutatePane(workspace, action.paneID, (pane) =>
                    setAgentTranscript(pane, action.sessionID, action.agent, action.path)
                )
            );
        }
        case 'pane-title-changed': {
            const workspaceID = workspaceIDForPane(state, action.paneID, undefined);
            if (workspaceID === undefined) return state;
            return updateWorkspace(state, workspaceID, (workspace) =>
                mutatePane(workspace, action.paneID, (pane) => ({
                    ...pane,
                    title: action.title,
                    lastActivityAt: seconds(action.now)
                }))
            );
        }
        case 'pane-directory-changed': {
            const workspaceID = workspaceIDForPane(state, action.paneID, undefined);
            if (workspaceID === undefined) return state;
            return updateWorkspace(state, workspaceID, (workspace) =>
                mutatePane(workspace, action.paneID, (pane) => ({
                    ...pane,
                    workingDirectory: action.directory,
                    lastActivityAt: seconds(action.now)
                }))
            );
        }
        case 'pane-branch-changed': {
            const workspaceID = workspaceIDForPane(state, action.paneID, undefined);
            if (workspaceID === undefined) return state;
            return updateWorkspace(state, workspaceID, (workspace) =>
                mutatePane(workspace, action.paneID, (pane) => ({
                    ...pane,
                    gitBranch: action.branch
                }))
            );
        }

        // ── sync input (§7.15) ────────────────────────────────────────────
        case 'toggle-sync-input':
            return updateWorkspace(state, action.workspaceID, (workspace) => ({
                ...workspace,
                isSyncInputActive: !workspace.isSyncInputActive,
                // Cleared on EVERY transition: an exclude staged while sync was off must not
                // survive into the next on-cycle.
                syncInputExcluded: []
            }));
        case 'set-sync-input-active':
            return updateWorkspace(state, action.workspaceID, (workspace) =>
                // Idempotent: a repeated `sync on` does NOT clear exclusions.
                workspace.isSyncInputActive === action.active
                    ? workspace
                    : { ...workspace, isSyncInputActive: action.active, syncInputExcluded: [] }
            );
        case 'set-sync-input-excluded':
            return updateWorkspace(state, action.workspaceID, (workspace) => {
                // Visible panes only; unknown ids no-op.
                if (workspace.panes.every((pane) => pane.id !== action.paneID)) return workspace;
                const has = workspace.syncInputExcluded.includes(action.paneID);
                if (has === action.excluded) return workspace;
                const syncInputExcluded = action.excluded
                    ? [...workspace.syncInputExcluded, action.paneID]
                    : workspace.syncInputExcluded.filter((id) => id !== action.paneID);
                return { ...workspace, syncInputExcluded };
            });
        default:
            return state;
    }
}
