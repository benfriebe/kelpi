import { describe, expect, it } from 'vitest';

import { CommandClient } from '../../connection';
import { agentCreateFields } from '../../features/workspaces-actions';
import { phoneCreateInput } from '../new-workspace';
import {
    agentWorkspaceDraft,
    defaultAgentKind,
    defaultAgentWhere,
    defaultCreateHost,
    defaultRepoID,
    repoGroupID,
    sortedRepos
} from './create-model';

const REPOS = [
    { id: 'r1', name: 'paddock-api', path: '/src/api', worktreeBase: '/wt' },
    { id: 'r2', name: 'paddock-web', path: '/src/web', worktreeBase: '/wt' }
];
const association = (repoID: string) => ({ id: `a-${repoID}`, repoID, worktreePath: '/x', branchName: null, isAutoDetected: false });

describe('the host the Agent opens on', () => {
    const keys = ['origin', 'phone:h1', 'phone:h2'];
    const base = { hostKeys: keys, selection: { host: 'phone:h1' }, inSession: false, memory: { host: 'phone:h2' } };

    it('is the workspace it was opened for, then the one asked for', () => {
        expect(defaultCreateHost({ ...base, intent: { kind: 'agent', workspace: { hostKey: 'origin', workspaceID: 'w' } } })).toBe('origin');
        expect(defaultCreateHost({ ...base, intent: { kind: 'agent', hostKey: 'origin' } })).toBe('origin');
    });

    it('is the one on screen in a session, else the last one used, else the last place', () => {
        expect(defaultCreateHost({ ...base, inSession: true, intent: { kind: 'agent' } })).toBe('phone:h1');
        expect(defaultCreateHost({ ...base, intent: { kind: 'agent' } })).toBe('phone:h2');
        expect(defaultCreateHost({ ...base, memory: { host: 'phone:gone' }, intent: { kind: 'agent' } })).toBe('phone:h1');
        expect(defaultCreateHost({ ...base, selection: null, memory: { host: null }, intent: { kind: 'agent' } })).toBe('origin');
    });
});

describe('the repository the Agent opens on', () => {
    it('is the current workspace’s, else the last used, else the most recently used one', () => {
        expect(defaultRepoID({ repos: REPOS, workspace: { repoAssociations: [association('r2')] }, remembered: 'r1' })).toBe('r2');
        expect(defaultRepoID({ repos: REPOS, workspace: { repoAssociations: [] }, remembered: 'r2' })).toBe('r2');
        expect(defaultRepoID({ repos: REPOS, workspace: null, remembered: 'gone' })).toBe('r1');
        expect(defaultRepoID({ repos: [], workspace: null, remembered: null })).toBeNull();
        // An association to a repository the registry no longer lists is skipped.
        expect(defaultRepoID({ repos: REPOS, workspace: { repoAssociations: [association('gone')] }, remembered: null })).toBe('r1');
    });

    it('lists the registry most recently used first', () => {
        const sorted = sortedRepos([
            { ...REPOS[0]!, lastAccessedAt: 1 },
            { ...REPOS[1]!, lastAccessedAt: 5 }
        ]);
        expect(sorted.map((repo) => repo.id)).toEqual(['r2', 'r1']);
    });
});

describe('the group a new worktree goes in', () => {
    const groups = [
        { id: 'g1', name: 'one', color: null, icon: null, isCollapsed: false, repoID: 'r1' },
        { id: 'g2', name: 'two', color: null, icon: null, isCollapsed: false, repoID: 'r1' },
        { id: 'g3', name: 'three', color: null, icon: null, isCollapsed: false, repoID: null }
    ];

    it('is the group whose default repository it is, the current one first', () => {
        expect(repoGroupID('r1', groups, null)).toBe('g1');
        expect(repoGroupID('r1', groups, 'g2')).toBe('g2');
        expect(repoGroupID('r2', groups, 'g2')).toBeNull();
        expect(repoGroupID(null, groups, 'g1')).toBeNull();
    });
});

describe('the agent and the place', () => {
    it('opens on new-workspace-agent, with "None" read as Claude Code', () => {
        expect(defaultAgentKind('codex')).toBe('codex');
        expect(defaultAgentKind('claude')).toBe('claude');
        expect(defaultAgentKind('none')).toBe('claude');
        expect(defaultAgentKind(undefined)).toBe('claude');
    });

    it('starts in the workspace it was opened for when that is on this host, else in a new one', () => {
        expect(defaultAgentWhere({ kind: 'agent', workspace: { hostKey: 'origin', workspaceID: 'w1' } }, 'origin', ['w1'])).toEqual({ kind: 'existing', workspaceID: 'w1' });
        expect(defaultAgentWhere({ kind: 'agent', workspace: { hostKey: 'origin', workspaceID: 'w1' } }, 'phone:h1', ['w1'])).toEqual({ kind: 'new' });
        expect(defaultAgentWhere({ kind: 'agent', workspace: { hostKey: 'origin', workspaceID: 'gone' } }, 'origin', ['w1'])).toEqual({ kind: 'new' });
        expect(defaultAgentWhere({ kind: 'agent' }, 'origin', ['w1'])).toEqual({ kind: 'new' });
    });
});

describe('the create a new agent worktree sends', () => {
    const agent = { kind: 'claude' as const, prompt: 'Add a "rest days" field', send: true };

    it('is the desktop sheet’s create with its Agent row filled in (#452 on the wire)', () => {
        const draft = agentWorkspaceDraft({ name: 'add-rest-days-field', branch: 'add-rest-days-field', repo: REPOS[0]!, updateMain: true, groupID: 'g1', agent });
        const input = phoneCreateInput(draft, true);
        expect(input).toEqual({
            name: 'add-rest-days-field',
            group: 'g1',
            repo: '/src/api',
            worktree: 'add-rest-days-field',
            branch: 'add-rest-days-field',
            updateMain: true,
            groupDefaults: false,
            focus: true,
            ...agentCreateFields(agent)
        });
        // And on the wire, through the same command builder the desktop's sheet goes through.
        const sent: Record<string, unknown>[] = [];
        const client = Object.assign(Object.create(CommandClient.prototype) as CommandClient, {
            raw: (payload: Record<string, unknown>) => {
                sent.push(payload);
                return Promise.resolve({ ok: true });
            }
        });
        void client.createWorkspace(input);
        expect(sent[0]).toMatchObject({
            command: 'workspace-create',
            start_agent: 'claude',
            agent_prompt: 'Add a "rest days" field',
            send_prompt: true,
            worktree: 'add-rest-days-field',
            branch: 'add-rest-days-field',
            update_main: true,
            group: 'g1',
            group_defaults: false
        });
    });

    it('is a plain new workspace with no repository, top level, prefilling an unsent prompt', () => {
        const draft = agentWorkspaceDraft({ name: 'new-agent', branch: 'new-agent', repo: null, updateMain: true, groupID: null, agent: { ...agent, send: false } });
        expect(phoneCreateInput(draft, false)).toEqual({ name: 'new-agent', groupDefaults: false, focus: false, startAgent: 'claude', agentPrompt: 'Add a "rest days" field' });
    });
});
