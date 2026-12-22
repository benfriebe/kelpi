/**
 * Agent kind mapping, the session-id safety allowlist, and resume commands.
 * Spec: docs/agent-lifecycle.md §1.2, §6; workspace-feature.md §1.2.
 */

import type { AgentKind, PaneAgentState } from './types.js';

/**
 * Wire mapping for the optional `agent` field: absent or unrecognized → "claude"
 * (backwards compatible with pre-Codex CLIs); matching is case-insensitive.
 */
export function agentKindFromWire(raw: string | null | undefined): AgentKind {
    return raw?.toLowerCase() === 'codex' ? 'codex' : 'claude';
}

/** Display fallback for a pane that never saw an agent event. */
export function displayAgentKind(kind: AgentKind | null): AgentKind {
    return kind ?? 'claude';
}

const SAFE_SESSION_ID = /^[A-Za-z0-9._-]+$/;

/** Max session-id length accepted by the allowlist. */
export const MAX_SESSION_ID_LENGTH = 128;

/**
 * Session ids arrive over the local socket and are later TYPED INTO A SHELL
 * (resume-on-restart / reopen), so a hostile local sender could otherwise persist
 * `x; curl evil | sh`. Only ASCII alphanumerics plus `.` `_` `-`, length 1..128.
 */
export function isSafeSessionID(id: string): boolean {
    return id.length >= 1 && id.length <= MAX_SESSION_ID_LENGTH && SAFE_SESSION_ID.test(id);
}

/**
 * The command typed into a freshly spawned PTY to resume a session.
 * Returns null (resume silently skipped) when the id fails the allowlist.
 */
export function resumeCommand(kind: AgentKind, sessionID: string): string | null {
    if (!isSafeSessionID(sessionID)) return null;
    // Codex parses a leading dash as a flag. In particular, --last would reopen
    // whichever conversation was most recent and keep doing so at every boot.
    if (kind === 'codex' && sessionID.startsWith('-')) return null;
    return kind === 'claude' ? `claude --resume ${sessionID}` : `codex resume ${sessionID}`;
}

export interface ResumeTuple {
    readonly paneID: string;
    readonly sessionID: string;
    readonly kind: AgentKind;
    /**
     * The profile the session was launched under (effective `KELPI_PROFILE` name). Null =
     * unknown (recorded before profiles were tracked); resume falls back to the owning
     * workspace's current profile, which is the pre-tracking behavior.
     */
    readonly profileName: string | null;
}

/**
 * §6.1 step 1: capture resume tuples BEFORE any clearing. Any pane holding a session id
 * is resumable regardless of its status; a null `agentKind` resumes as claude.
 */
export function captureResumeTuple(paneID: string, state: PaneAgentState): ResumeTuple | null {
    const sessionID = state.agentSessionID ?? (state.agentKind === 'codex' ? state.pendingCodexSessionID : null);
    if (sessionID == null) return null;
    return {
        paneID,
        sessionID,
        kind: displayAgentKind(state.agentKind),
        profileName: state.agentProfileName
    };
}

/**
 * A new terminal has no live binding. Keep a valid Codex id for the next restart
 * in case Codex waits for the first prompt before confirming it. The last-known
 * kind and launch profile still belong to the session we are about to resume.
 */
export function resetPaneAgentStateOnLoad(state: PaneAgentState): PaneAgentState {
    const saved = state.agentSessionID ?? state.pendingCodexSessionID;
    return {
        status: 'idle',
        agentSessionID: null,
        pendingCodexSessionID: state.agentKind === 'codex' && saved != null && resumeCommand('codex', saved) !== null
            ? saved
            : null,
        agentKind: state.agentKind,
        agentProfileName: state.agentProfileName,
        agentStartedAt: null,
        backgroundTaskCount: 0
    };
}

/** §6.1 step 4 / §6.2: settle delay between spawning a surface and typing the resume. */
export const RESUME_SETTLE_DELAY_MS = 2000;

/** Quit gates count every pane whose status is not idle. */
export function isActiveAgentStatus(status: PaneAgentState['status']): boolean {
    return status !== 'idle';
}

/** Delete gates include resumable idle sessions as well as live agent statuses. */
export interface WorkspaceAgentSummary {
    readonly running: number;
    readonly waiting: number;
    readonly inactive: number;
    readonly total: number;
}

export function summarizeAgentPanes(
    panes: readonly Pick<PaneAgentState, 'status' | 'agentSessionID' | 'pendingCodexSessionID'>[]
): WorkspaceAgentSummary {
    let running = 0;
    let waiting = 0;
    let inactive = 0;
    for (const pane of panes) {
        if (pane.status === 'running') running += 1;
        else if (pane.status === 'waitingForInput') waiting += 1;
        else if (pane.agentSessionID !== null || pane.pendingCodexSessionID != null) inactive += 1;
    }
    return { running, waiting, inactive, total: running + waiting + inactive };
}

/**
 * app-state-core.md §2.9: several workspaces' delete-gate summaries added up (a missing one counts
 * as none), for a delete that takes a workspace's nested workspaces with it. The sidebar's delete
 * dialog and the phone's delete sheet both count a cascade this way.
 */
export function sumAgentSummaries(summaries: readonly (WorkspaceAgentSummary | undefined)[]): WorkspaceAgentSummary {
    let running = 0;
    let waiting = 0;
    let inactive = 0;
    let total = 0;
    for (const summary of summaries) {
        if (summary === undefined) continue;
        running += summary.running;
        waiting += summary.waiting;
        inactive += summary.inactive;
        total += summary.total;
    }
    return { running, waiting, inactive, total };
}

/** The same breakdown is used by the GUI and the headless delete refusal. */
export function describeAgentSummary(summary: WorkspaceAgentSummary): string {
    const parts = [
        summary.running > 0 ? `${summary.running} running ${summary.running === 1 ? 'agent' : 'agents'}` : null,
        summary.waiting > 0 ? `${summary.waiting} ${summary.waiting === 1 ? 'agent' : 'agents'} waiting for input` : null,
        summary.inactive > 0 ? `${summary.inactive} inactive ${summary.inactive === 1 ? 'agent' : 'agents'}` : null
    ].filter((part): part is string => part !== null);
    return parts.length > 1
        ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
        : (parts[0] ?? '0 agents');
}

export function workspaceAgentDeleteWarning(summary: WorkspaceAgentSummary): string {
    const consequence = summary.total === 1 ? 'close it' : `close all ${summary.total}`;
    return `This workspace has ${describeAgentSummary(summary)}. Deleting it will ${consequence}.`;
}
