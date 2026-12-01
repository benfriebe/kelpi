/**
 * A workspace in words, for the phone's lists: the line under its name, what it is doing, when it
 * was last busy, and the clock words both roots use for "how long ago". Shared by the Workspaces
 * root's rows and the Inbox's "recently active" list, so the two describe a workspace alike.
 */

import { workspaceTabs, type WorkspaceState } from '@kelpi/daemon/store';

import type { PhoneStatusKind } from '../kit/status';
import { agentName } from '../naming';

export function plural(count: number, one: string): string {
    return `${String(count)} ${one}${count === 1 ? '' : 's'}`;
}

/** The branch of the pane a workspace shows first: its focused pane's, else its first pane's. */
export function workspaceBranch(workspace: WorkspaceState): string | null {
    const focused = workspace.panes.find((pane) => pane.id === workspace.focusedPaneID) ?? workspace.panes[0];
    const branch = focused?.gitBranch ?? null;
    return branch === null || branch.length === 0 ? null : branch;
}

/** The agents in a workspace, named once each in pane order: "Claude", "Claude, Codex". */
export function workspaceAgents(workspace: WorkspaceState): string | null {
    const kinds: string[] = [];
    for (const pane of workspace.panes) if (pane.agentKind !== null && !kinds.includes(pane.agentKind)) kinds.push(pane.agentKind);
    return kinds.length === 0 ? null : kinds.map(agentName).join(', ');
}

/** How big a workspace is: its tabs when it has more than one, else its panes. */
export function workspaceSize(workspace: WorkspaceState): string {
    const tabs = workspaceTabs(workspace).length;
    return tabs > 1 ? plural(tabs, 'tab') : plural(workspace.panes.length, 'pane');
}

/** The line under a workspace's name: "main · 3 tabs · Claude". */
export function workspaceDetail(workspace: WorkspaceState): string {
    return [workspaceBranch(workspace), workspaceSize(workspace), workspaceAgents(workspace)].filter((part): part is string => part !== null).join(' · ');
}

/** When anything in the workspace last moved (epoch ms): its busiest pane's last activity. */
export function workspaceLastActive(workspace: WorkspaceState): number | null {
    let latest: number | null = null;
    for (const pane of workspace.panes) {
        // Persisted as epoch SECONDS (the Swift encoding); a fixture without it has none.
        const at = (pane as { readonly lastActivityAt?: number }).lastActivityAt;
        if (typeof at === 'number' && Number.isFinite(at) && (latest === null || at * 1000 > latest)) latest = at * 1000;
    }
    return latest;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "now", "4m", "2h", "yesterday", "3d", "12 Nov": how long ago, for an idle row. */
export function sinceWords(since: number, now: number): string {
    const minutes = Math.floor((now - since) / 60_000);
    if (minutes < 1) return 'now';
    if (minutes < 60) return `${String(minutes)}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${String(hours)}h`;
    if (hours < 48) return 'yesterday';
    const days = Math.floor(hours / 24);
    if (days < 7) return `${String(days)}d`;
    const date = new Date(since);
    return `${String(date.getDate())} ${MONTHS[date.getMonth()] ?? ''}`;
}

/** "14:02": a time of day on this phone's clock, as "offline since" says it. */
export function clockWords(at: number, now: number): string {
    const date = new Date(at);
    const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    // Earlier than today: the day goes in front, or "14:02" would read as today's.
    return date.toDateString() === new Date(now).toDateString() ? time : `${String(date.getDate())} ${MONTHS[date.getMonth()] ?? ''} ${time}`;
}

/** The word on a workspace row's right side, short enough for a 390 pt row. */
export function kindWord(kind: PhoneStatusKind): string {
    switch (kind) {
        case 'permission':
        case 'question':
            return 'needs you';
        case 'error':
            return 'error';
        case 'finished':
            return 'your turn';
        case 'working':
            return 'working';
        case 'idle':
            return 'idle';
    }
}

/**
 * What a workspace is doing from its mirror alone: for a host the phone cannot reach, whose waits
 * cannot be read, so a wait is just "waiting" as of when the link dropped. A muted workspace's
 * wait raises nothing here either (agent-lifecycle §7.6), as it raises nothing while reachable.
 */
export function mirrorKind(workspace: WorkspaceState): PhoneStatusKind {
    if (!workspace.muted && workspace.panes.some((pane) => pane.status === 'waitingForInput')) return 'question';
    if (workspace.panes.some((pane) => pane.status === 'running')) return 'working';
    return 'idle';
}
