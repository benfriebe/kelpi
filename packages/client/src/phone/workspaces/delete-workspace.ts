/**
 * Deleting a workspace from the phone: who may, what the sheet says, what it sends and what it
 * says afterwards. The sheet is `PhoneWorkspaceDeleteSheet.tsx`; this is the part with no React
 * in it, so the rules are tested on their own.
 *
 * Every rule here is the desktop's, read from where the desktop keeps it rather than restated:
 *
 *   the verb        offered only when the host's runtime has `deleteWorkspace`, and never on a
 *                   host's last workspace (the daemon refuses it: "refusing to delete the last
 *                   workspace", and the sidebar's `allowLast` stays off here too)
 *   agents          `workspaceAgentSummary` (visible and parked panes), with the nested
 *                   workspaces' added in (`sumAgentSummaries`) while the cascade is on, and the
 *                   warning sentence `workspaceAgentDeleteWarning` writes
 *   nested          the workspace's `childOrder`, one level deep (app-state-core.md §2.9); a
 *                   cascade that would take every workspace on the host is not offered
 *   the command     `workspaceDeleteInput` (`features/workspaces-actions.ts`), the very fields
 *                   the sidebar's dialog sends: forced, the cascade, the ticked worktrees, the
 *                   forced ones, branches and the services stop
 *   afterwards      the worktrees the reply says went go in the snackbar's sentence; the ones it
 *                   kept raise the desktop's own sticky "Kept on disk" toast
 */

import { sumAgentSummaries, type WorkspaceAgentSummary } from '@kelpi/core/agent';
import { workspaceAgentSummary, type DaemonState, type WorkspaceState } from '@kelpi/daemon/store';

import { removedWorktreeCount, worktreeCleanupToasts, type WorktreeCleanupToast } from '../../app/worktree-cleanup';
import type { CommandReply } from '../../connection';
import type { PaneModel } from '../../grid';
import type { PhoneAttention } from '../attention';
import type { PhoneHostReading } from '../fleet';
import { PHONE_STATUS, type PhoneStatusKind } from '../kit';
import { agentName } from '../naming';
import { workspacePaneKind } from '../session/workspace-panes';
import { kindWord, plural } from './describe';

/** The delete sheet's name in the shell's stack (`nav.ts`). */
export const WORKSPACE_DELETE_SHEET = 'workspace-delete';

/**
 * Whether a host offers Delete for its workspaces, and why it is greyed out when it is: null when
 * the host's runtime has no delete verb (the row is not drawn at all).
 */
export function workspaceDeleteAvailability(reading: PhoneHostReading): { readonly disabledReason: string | null } | null {
    const commands = (reading.host.runtime as { readonly commands?: { readonly deleteWorkspace?: unknown } }).commands;
    if (typeof commands?.deleteWorkspace !== 'function') return null;
    if (reading.workspaces.length <= 1) return { disabledReason: `The last workspace on ${reading.host.name} can’t be deleted` };
    if (reading.connection !== 'connected') return { disabledReason: `Can’t reach ${reading.host.name}` };
    return { disabledReason: null };
}

/** The workspace's nested workspaces that still exist, in its order (one level deep, §2.9). */
export function nestedWorkspaces(state: Pick<DaemonState, 'workspaces'>, workspace: Pick<WorkspaceState, 'childOrder'>): readonly WorkspaceState[] {
    const byID = new Map(state.workspaces.map((entry) => [entry.id, entry]));
    return workspace.childOrder.map((id) => byID.get(id)).filter((entry): entry is WorkspaceState => entry !== undefined);
}

/** §2.9: a cascade that would leave the host with no workspace at all is not offered. */
export function cascadeAllowed(workspaceCount: number, nestedCount: number): boolean {
    return workspaceCount > nestedCount + 1;
}

/** The agents the delete closes, counted as the sidebar's dialog counts them. */
export function deleteAgentSummary(workspace: WorkspaceState, nested: readonly WorkspaceState[], cascade: boolean): WorkspaceAgentSummary {
    const own = workspaceAgentSummary(workspace);
    return cascade ? sumAgentSummaries([own, ...nested.map(workspaceAgentSummary)]) : own;
}

/** A pane the delete gate counts as an agent: one with a live status or a session to resume. */
function countsAsAgent(pane: Pick<PaneModel, 'status' | 'agentSessionID'>): boolean {
    return pane.status !== 'idle' || pane.agentSessionID !== null;
}

/** One agent the delete closes, as a pill: its name and what it is doing. */
export interface DeleteAgentPill {
    readonly paneID: string;
    readonly name: string;
    readonly kind: PhoneStatusKind;
    readonly word: string;
}

/**
 * The agents a delete closes, one pill each in pane order (the ones the warning counts, so the
 * two agree), and how many other panes go with them ("+ 2 terminals").
 */
export function deleteAgentPills(
    workspaces: readonly WorkspaceState[],
    attention: PhoneAttention,
    hostKey: string
): { readonly agents: readonly DeleteAgentPill[]; readonly others: number; readonly othersAreTerminals: boolean } {
    const agents: DeleteAgentPill[] = [];
    let others = 0;
    let othersAreTerminals = true;
    for (const workspace of workspaces) {
        for (const pane of workspace.panes) {
            if (countsAsAgent(pane)) {
                const kind = workspacePaneKind(attention, hostKey, pane, workspace.muted);
                agents.push({ paneID: pane.id, name: pane.agentKind === null ? 'Agent' : agentName(pane.agentKind), kind, word: kindWord(kind) });
            } else {
                others += 1;
                if (pane.type !== 'shell') othersAreTerminals = false;
            }
        }
        // A parked pane (a `--here` open's shell) closes too, and is counted only when it is an agent.
        for (const pane of workspace.parkedPanes) {
            if (!countsAsAgent(pane)) continue;
            const kind = workspacePaneKind(attention, hostKey, pane, workspace.muted);
            agents.push({ paneID: pane.id, name: pane.agentKind === null ? 'Agent' : agentName(pane.agentKind), kind, word: kindWord(kind) });
        }
    }
    return { agents, others, othersAreTerminals };
}

/** "+ 2 terminals", "+ 1 pane". */
export function othersWords(others: number, terminals: boolean): string {
    return `+ ${plural(others, terminals ? 'terminal' : 'pane')}`;
}

/** The status colour a pill's glyph and word are drawn in. */
export function pillColor(kind: PhoneStatusKind): string {
    return PHONE_STATUS[kind].color;
}

/** "Its 4 panes close. This can’t be undone." */
export function deleteMessage(paneCount: number): string {
    return `${paneCount === 1 ? 'Its 1 pane closes.' : `Its ${String(paneCount)} panes close.`} This can’t be undone.`;
}

/** The nested switch's label: "Also delete 2 nested workspaces". */
export function nestedLabel(count: number): string {
    return `Also delete ${String(count)} nested workspace${count === 1 ? '' : 's'}`;
}

/** The services switch's label, the sidebar's words: "Also stop 2 services (182 MB)". */
export function servicesLabel(count: number, memory: string | null): string {
    return `Also stop ${String(count)} service${count === 1 ? '' : 's'}${memory === null ? '' : ` (${memory})`}`;
}

/**
 * What the snackbar says once the delete stands: "Deleted “flaky tests”", then what went with
 * it, from the reply: its nested workspaces, and the worktrees git removed.
 */
export function deletedWords(name: string, reply: CommandReply): string {
    const nested = Array.isArray(reply['deleted_children']) ? reply['deleted_children'].length : 0;
    const worktrees = removedWorktreeCount(reply);
    const parts = [
        nested === 0 ? null : nested === 1 ? 'its nested workspace' : `its ${String(nested)} nested workspaces`,
        worktrees === 0 ? null : worktrees === 1 ? 'removed its worktree' : `removed ${String(worktrees)} worktrees`
    ].filter((part): part is string => part !== null);
    const tail = parts.length === 0 ? '' : ` and ${parts.join(' and ')}`;
    return `Deleted “${name}”${tail}`;
}

/** What the reply says was kept that the person asked to remove: the desktop's sticky toast. */
export function keptWorktreeToasts(reply: CommandReply, home: string): readonly WorktreeCleanupToast[] {
    return worktreeCleanupToasts(reply, home).filter((toast) => toast.sticky);
}
