/**
 * The phone's actions: a short, curated list that Search offers instead of the desktop's command
 * palette (DESIGN.md §3.6). The palette lists a hundred verbs written for a keyboard and a pointer;
 * a phone needs the few that make sense with a thumb and one pane on screen, worded as what they
 * do.
 *
 *   New agent here      an agent in a new tab of the workspace on screen (the New sheet, Agent)
 *   New agent in …      the same in a workspace the query found
 *   New agent           from a root: the New sheet on Agent, in a new worktree
 *   New terminal        a terminal in the workspace on screen, or the New sheet on Terminal
 *   New workspace       the New sheet on Workspace
 *   Show layout         the session's grid (DESIGN.md D2)
 *   Rename pane         the pane on screen
 *   Close pane          the pane on screen, after a second tap
 *   Settings            the phone's Settings screen
 *   Add a host          the Add host sheet
 *   Notifications       the Notifications sheet
 *
 * The session-only actions are listed only while a session is on screen. Which agent "New agent"
 * starts is the New sheet's to say; the detail names the one it will open on.
 */

import type { PhoneGlyphName } from '../glyphs';

export type PhoneSearchActionID =
    | 'new-agent-here'
    | 'new-agent-in'
    | 'new-agent'
    | 'new-terminal'
    | 'new-workspace'
    | 'show-layout'
    | 'rename-pane'
    | 'close-pane'
    | 'settings'
    | 'add-host'
    | 'notifications';

/** Where the person is, for the actions that act on it. */
export interface PhoneSearchActionContext {
    /** The session on screen, or null on a root. */
    readonly session: {
        readonly hostKey: string;
        readonly workspaceID: string;
        readonly workspaceName: string;
        /** The pane on screen and its name in words; null for an empty workspace. */
        readonly paneID: string | null;
        readonly paneTitle: string | null;
    } | null;
    /** The agent the New sheet opens on ("Claude Code"), for the agent actions' detail. */
    readonly agentName: string;
}

export interface PhoneSearchAction {
    /** Unique in one list: `new-agent-in` carries its workspace. */
    readonly id: string;
    readonly action: PhoneSearchActionID;
    readonly title: string;
    readonly detail: string;
    readonly glyph: PhoneGlyphName;
    /** Other words a person may type for it. Matched, never shown. */
    readonly keywords: readonly string[];
    /** A destructive action asks first: the row says this, and a second choice does it. */
    readonly confirm?: { readonly title: string; readonly detail: string } | undefined;
    readonly danger?: boolean | undefined;
    /** `new-agent-in` and `new-agent-here`: the workspace the agent opens in. */
    readonly workspace?: { readonly hostKey: string; readonly workspaceID: string; readonly name: string } | undefined;
    /**
     * `rename-pane` and `close-pane`: the pane the row names. Its id is in the action's id, so a
     * Close pane that was asking about one pane stops asking when focus moves to another, and the
     * second choice closes the pane the row named, not whichever is on screen by then.
     */
    readonly paneID?: string | undefined;
}

const AGENT_WORDS = ['agent', 'claude', 'codex', 'start', 'prompt', 'ask'];

/** The workspace-specific "New agent in …" for a workspace the query found. */
export function newAgentInAction(workspace: { readonly hostKey: string; readonly workspaceID: string; readonly name: string }, agentName: string): PhoneSearchAction {
    return {
        id: `new-agent-in:${workspace.hostKey}/${workspace.workspaceID}`,
        action: 'new-agent-in',
        title: `New agent in ${workspace.name}`,
        detail: `${agentName}, in a new tab`,
        glyph: 'plus',
        keywords: AGENT_WORDS,
        workspace
    };
}

/** The phone's actions for where the person is, in the order a tie between them is broken. */
export function phoneSearchActions(context: PhoneSearchActionContext): readonly PhoneSearchAction[] {
    const { session } = context;
    const actions: PhoneSearchAction[] = [];
    if (session !== null) {
        actions.push({
            id: 'new-agent-here',
            action: 'new-agent-here',
            title: 'New agent here',
            detail: `${context.agentName}, in a new tab in ${session.workspaceName}`,
            glyph: 'plus',
            keywords: [...AGENT_WORDS, 'here', 'this workspace'],
            workspace: { hostKey: session.hostKey, workspaceID: session.workspaceID, name: session.workspaceName }
        });
    } else {
        actions.push({
            id: 'new-agent',
            action: 'new-agent',
            title: 'New agent',
            detail: `${context.agentName}, in a new worktree`,
            glyph: 'plus',
            keywords: [...AGENT_WORDS, 'worktree']
        });
    }
    actions.push({
        id: 'new-terminal',
        action: 'new-terminal',
        title: 'New terminal',
        detail: session === null ? 'In a workspace you choose' : `In ${session.workspaceName}`,
        glyph: 'terminal',
        keywords: ['shell', 'pane', 'command', 'zsh', 'bash']
    });
    actions.push({
        id: 'new-workspace',
        action: 'new-workspace',
        title: 'New workspace',
        detail: 'In a group, a repository or a worktree',
        glyph: 'folder',
        keywords: ['create', 'worktree', 'repository', 'repo', 'branch', 'group']
    });
    if (session !== null) {
        actions.push({
            id: 'show-layout',
            action: 'show-layout',
            title: 'Show layout',
            detail: `Every pane of this tab in ${session.workspaceName}`,
            glyph: 'layout',
            keywords: ['grid', 'panes', 'split', 'all panes']
        });
        if (session.paneID !== null) {
            const pane = session.paneTitle ?? 'this pane';
            actions.push({
                id: `rename-pane:${session.paneID}`,
                action: 'rename-pane',
                title: 'Rename pane',
                detail: pane,
                glyph: 'pencil',
                keywords: ['name', 'label', 'title'],
                paneID: session.paneID
            });
            actions.push({
                id: `close-pane:${session.paneID}`,
                action: 'close-pane',
                title: 'Close pane',
                detail: pane,
                glyph: 'x',
                keywords: ['kill', 'quit', 'exit', 'remove'],
                danger: true,
                confirm: { title: `Close ${pane}?`, detail: 'Choose it again to close it' },
                paneID: session.paneID
            });
        }
    }
    actions.push({
        id: 'settings',
        action: 'settings',
        title: 'Settings',
        detail: 'Hosts, notifications, all settings',
        glyph: 'gear',
        keywords: ['preferences', 'options', 'config', 'hosts']
    });
    actions.push({
        id: 'add-host',
        action: 'add-host',
        title: 'Add a host',
        detail: 'Scan a Mac’s code, or paste a link',
        glyph: 'server',
        keywords: ['mac', 'pair', 'connect', 'qr', 'link', 'host']
    });
    actions.push({
        id: 'notifications',
        action: 'notifications',
        title: 'Notifications',
        detail: 'Push to this phone',
        glyph: 'bell',
        keywords: ['push', 'alerts', 'notify']
    });
    return actions;
}
