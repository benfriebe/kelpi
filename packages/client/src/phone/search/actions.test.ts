import { describe, expect, it } from 'vitest';

import { newAgentInAction, phoneSearchActions } from './actions';

const SESSION = { hostKey: 'origin', workspaceID: 'w1', workspaceName: 'api: grazing days', paneID: 'p1', paneTitle: 'Claude' };

describe('the phone’s actions', () => {
    it('lists the curated verbs from a root, without the session’s own', () => {
        const actions = phoneSearchActions({ session: null, agentName: 'Codex' });
        expect(actions.map((action) => action.action)).toEqual(['new-agent', 'new-terminal', 'new-workspace', 'settings', 'add-host', 'notifications']);
        expect(actions[0]?.detail).toBe('Codex, in a new worktree');
        expect(actions.find((action) => action.action === 'new-terminal')?.detail).toBe('In a workspace you choose');
    });

    it('adds the session’s verbs in a session: here, the layout, and the pane on screen', () => {
        const actions = phoneSearchActions({ session: SESSION, agentName: 'Claude Code' });
        expect(actions.map((action) => action.action)).toEqual([
            'new-agent-here',
            'new-terminal',
            'new-workspace',
            'show-layout',
            'rename-pane',
            'close-pane',
            'settings',
            'add-host',
            'notifications'
        ]);
        const here = actions[0];
        expect(here?.title).toBe('New agent here');
        expect(here?.workspace).toEqual({ hostKey: 'origin', workspaceID: 'w1', name: 'api: grazing days' });
        expect(actions.find((action) => action.action === 'rename-pane')?.detail).toBe('Claude');
    });

    it('asks before closing the pane on screen', () => {
        const close = phoneSearchActions({ session: SESSION, agentName: 'Claude Code' }).find((action) => action.action === 'close-pane');
        expect(close?.danger).toBe(true);
        expect(close?.confirm).toEqual({ title: 'Close Claude?', detail: 'Choose it again to close it' });
    });

    it('has nothing to rename or close in an empty workspace', () => {
        const actions = phoneSearchActions({ session: { ...SESSION, paneID: null, paneTitle: null }, agentName: 'Claude Code' });
        expect(actions.some((action) => action.action === 'rename-pane' || action.action === 'close-pane')).toBe(false);
        expect(actions.some((action) => action.action === 'show-layout')).toBe(true);
    });

    it('names "New agent in …" by its workspace, unique per host and workspace', () => {
        const action = newAgentInAction({ hostKey: 'phone:h1', workspaceID: 'w9', name: 'graze-ui' }, 'Claude Code');
        expect(action).toMatchObject({ id: 'new-agent-in:phone:h1/w9', action: 'new-agent-in', title: 'New agent in graze-ui', detail: 'Claude Code, in a new tab' });
        const ids = phoneSearchActions({ session: SESSION, agentName: 'Claude Code' }).map((entry) => entry.id);
        expect(new Set(ids).size).toBe(ids.length);
    });
});
