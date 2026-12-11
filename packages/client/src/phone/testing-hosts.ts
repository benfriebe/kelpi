/** Hosts for the phone's cross-host units: a store mirror per host, no socket. */

import type { WorkspaceState } from '@kelpi/daemon/store';

import { createKelpiStore, type KelpiRuntime } from '../state';
import type { PhoneHostModel } from './model';

export interface FakePane {
    readonly id: string;
    readonly status?: 'idle' | 'running' | 'waitingForInput';
    readonly agentKind?: 'claude' | 'codex' | null;
    readonly title?: string;
    readonly label?: string | null;
    readonly gitBranch?: string | null;
    /** Epoch ms, as the daemon keeps it. */
    readonly agentStartedAt?: number | null;
    /** Epoch SECONDS, as the daemon keeps it. */
    readonly lastActivityAt?: number;
    /** Whose transcript the daemon found (phase 2); absent, none. */
    readonly transcript?: 'claude' | 'codex' | null;
    /** An agent session to resume: the delete gate counts an idle pane with one as an agent. */
    readonly agentSessionID?: string | null;
    /** `shell` unless said (a markdown preview, a web pane). */
    readonly type?: string;
}

export interface FakeWorkspace {
    readonly id: string;
    readonly name: string;
    readonly muted?: boolean;
    readonly panes: readonly FakePane[];
    /** Its nested workspaces (app-state-core.md §2.9), by id. */
    readonly childOrder?: readonly string[];
    /** The repositories its panes work in, with the worktree each uses (graft-git.md §8.7). */
    readonly repoAssociations?: readonly { readonly repoID: string; readonly worktreePath: string }[];
}

/** A sidebar group over some of the host's workspaces, in the order given. */
export interface FakeGroup {
    readonly id: string;
    readonly name: string;
    readonly workspaceIDs: readonly string[];
    readonly isCollapsed?: boolean;
}

function workspaceRecord(workspace: FakeWorkspace): Record<string, unknown> {
    return {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.name,
        color: 'blue',
        icon: null,
        labels: [],
        muted: workspace.muted ?? false,
        profileName: null,
        repoAssociations: workspace.repoAssociations ?? [],
        childOrder: workspace.childOrder ?? [],
        recentlyClosedCount: 0,
        webPanes: {},
        focusedPaneID: workspace.panes[0]?.id ?? null,
        zoomedPaneID: null,
        isSyncInputActive: false,
        syncInputExcluded: [],
        parkedPaneIDs: [],
        parkedPanes: [],
        panes: workspace.panes.map((pane) => ({
            id: pane.id,
            type: pane.type ?? 'shell',
            label: pane.label ?? null,
            title: pane.title ?? 'zsh',
            workingDirectory: '/home/me',
            gitBranch: pane.gitBranch ?? null,
            status: pane.status ?? 'idle',
            agentSessionID: pane.agentSessionID ?? null,
            agentKind: pane.agentKind ?? null,
            agentProfileName: null,
            agentStartedAt: pane.agentStartedAt ?? null,
            backgroundTaskCount: 0,
            ...(pane.transcript === undefined ? {} : { transcript: pane.transcript }),
            ...(pane.lastActivityAt === undefined ? {} : { lastActivityAt: pane.lastActivityAt })
        })),
        layout: workspace.panes[0] === undefined ? null : { kind: 'leaf', paneID: workspace.panes[0].id }
    };
}

/** A host whose mirror holds these workspaces (and groups over them), connected unless told otherwise. */
export function fakeHost(
    key: string,
    workspaces: readonly FakeWorkspace[],
    connected = true,
    groups: readonly FakeGroup[] = []
): PhoneHostModel & { setWorkspaces(next: readonly FakeWorkspace[]): void } {
    const store = createKelpiStore();
    let seq = 0;
    const grouped = new Set(groups.flatMap((group) => group.workspaceIDs));
    const apply = (next: readonly FakeWorkspace[]): void => {
        seq += 1;
        store.getState().applySnapshot(seq, {
            workspaces: next.map(workspaceRecord),
            groups: groups.map((group) => ({ id: group.id, name: group.name, color: null, isCollapsed: group.isCollapsed ?? false, childOrder: group.workspaceIDs, createdAt: 0, icon: null, repoID: null, createWorktree: false })),
            topLevelOrder: [
                ...groups.map((group) => ({ kind: 'group', id: group.id })),
                ...next.filter((workspace) => !grouped.has(workspace.id)).map((workspace) => ({ kind: 'workspace', id: workspace.id }))
            ],
            lastActiveWorkspaceID: next[0]?.id ?? null,
            repos: [],
            labelPresets: []
        } as never);
    };
    apply(workspaces);
    store.getState().setConnectionStatus(connected ? 'connected' : 'reconnecting');
    return {
        key,
        name: key,
        kind: key === 'origin' ? 'origin' : 'phone',
        runtime: { store } as unknown as KelpiRuntime,
        removable: key !== 'origin',
        setWorkspaces: apply
    };
}

export type { WorkspaceState };
