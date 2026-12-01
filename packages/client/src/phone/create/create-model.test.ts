import { describe, expect, it } from 'vitest';

import { CommandClient } from '../../connection';
import { agentCreateFields } from '../../features/workspaces-actions';
import { phoneCreateInput } from '../new-workspace';
import {
    agentWorkspaceDraft,
    agentWorktreeDefault,
    chooseAgentGroup,
    chooseAgentRepo,
    defaultAgentKind,
    defaultAgentPlace,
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
        const draft = agentWorkspaceDraft({
            name: 'add-rest-days-field',
            branch: 'add-rest-days-field',
            repo: REPOS[0]!,
            updateMain: true,
            placement: { kind: 'group', groupID: 'g1' },
            agent,
            profile: 'claude2'
        });
        const input = phoneCreateInput(draft, true);
        expect(input).toEqual({
            name: 'add-rest-days-field',
            group: 'g1',
            profile: 'claude2',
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
            group_defaults: false,
            profile: 'claude2'
        });
    });

    it('is a plain new workspace with no repository, top level, prefilling an unsent prompt', () => {
        const draft = agentWorkspaceDraft({ name: 'new-agent', branch: 'new-agent', repo: null, updateMain: true, placement: { kind: 'top' }, agent: { ...agent, send: false }, profile: 'default' });
        // `default` is "no assignment" on the wire, as the desktop sends it.
        expect(phoneCreateInput(draft, false)).toEqual({ name: 'new-agent', groupDefaults: false, focus: false, startAgent: 'claude', agentPrompt: 'Add a "rest days" field' });
    });

    it('is the repository’s own checkout when the worktree switch is off, nested under a parent when placed there', () => {
        const draft = agentWorkspaceDraft({ name: 'fix-it', branch: 'fix-it', repo: REPOS[0]!, worktree: false, updateMain: true, placement: { kind: 'parent', workspaceID: 'w2' }, agent });
        expect(phoneCreateInput(draft, true)).toEqual({ name: 'fix-it', parent: 'w2', path: '/src/api', groupDefaults: false, focus: true, ...agentCreateFields(agent) });
    });
});

describe('where a new worktree goes (device round 3)', () => {
    const group = (id: string, name: string, repoID: string | null, createWorktree: boolean) => ({ id, name, color: null, icon: null, isCollapsed: false, repoID, createWorktree });
    const options = {
        groups: [group('kelpi', 'kelpi', 'r1', false), group('play', 'playground', 'r2', true), group('misc', 'misc', null, false)],
        parents: [{ id: 'w1', name: 'api', groupID: 'kelpi', groupName: 'kelpi' }]
    };
    const inKelpi = { repoAssociations: [association('r1')], groupID: 'kelpi' };
    const remembered = { place: 'group:play', repoID: 'r2' };

    it('is beside the session’s workspace in a session, whatever was remembered', () => {
        expect(defaultAgentPlace({ options, repos: REPOS, workspace: inKelpi, inSession: true, remembered })).toEqual({ placement: { kind: 'group', groupID: 'kelpi' }, repoID: 'r1' });
    });

    it('is where the last start on the host went, off a session, with the repository it used', () => {
        expect(defaultAgentPlace({ options, repos: REPOS, workspace: inKelpi, inSession: false, remembered })).toEqual({ placement: { kind: 'group', groupID: 'play' }, repoID: 'r2' });
        // A repository the registry no longer lists: the place's own default repository.
        expect(defaultAgentPlace({ options, repos: REPOS, workspace: null, inSession: false, remembered: { place: 'group:play', repoID: 'gone' } })).toEqual({
            placement: { kind: 'group', groupID: 'play' },
            repoID: 'r2'
        });
        // Top level is a place too.
        expect(defaultAgentPlace({ options, repos: REPOS, workspace: inKelpi, inSession: false, remembered: { place: 'top', repoID: 'r1' } })).toEqual({ placement: { kind: 'top' }, repoID: 'r1' });
        expect(defaultAgentPlace({ options, repos: REPOS, workspace: null, inSession: false, remembered: { place: 'parent:w1', repoID: null } })).toEqual({
            placement: { kind: 'parent', workspaceID: 'w1' },
            repoID: 'r1'
        });
    });

    it('is beside the last workspace when nothing is remembered, or the remembered place is gone', () => {
        const besideKelpi = { placement: { kind: 'group', groupID: 'kelpi' }, repoID: 'r1' };
        expect(defaultAgentPlace({ options, repos: REPOS, workspace: inKelpi, inSession: false, remembered: { place: undefined, repoID: undefined } })).toEqual(besideKelpi);
        expect(defaultAgentPlace({ options, repos: REPOS, workspace: inKelpi, inSession: false, remembered: { place: 'group:deleted', repoID: 'r2' } })).toEqual(besideKelpi);
        // Nothing at all: the most recently used repository, in its group.
        expect(defaultAgentPlace({ options, repos: REPOS, workspace: null, inSession: false, remembered: { place: null, repoID: null } })).toEqual(besideKelpi);
    });

    it('takes a chosen group’s repository, unless one was chosen by hand or the group has none', () => {
        const current = { placement: { kind: 'group', groupID: 'kelpi' }, repoID: 'r1' } as const;
        expect(chooseAgentGroup(current, { kind: 'group', groupID: 'play' }, { options, repos: REPOS, repoTouched: false })).toEqual({ placement: { kind: 'group', groupID: 'play' }, repoID: 'r2' });
        expect(chooseAgentGroup(current, { kind: 'group', groupID: 'play' }, { options, repos: REPOS, repoTouched: true })).toEqual({ placement: { kind: 'group', groupID: 'play' }, repoID: 'r1' });
        expect(chooseAgentGroup(current, { kind: 'group', groupID: 'misc' }, { options, repos: REPOS, repoTouched: false })).toEqual({ placement: { kind: 'group', groupID: 'misc' }, repoID: 'r1' });
        expect(chooseAgentGroup(current, { kind: 'top' }, { options, repos: REPOS, repoTouched: false })).toEqual({ placement: { kind: 'top' }, repoID: 'r1' });
        // Nested under a workspace: the parent's group lends its repository.
        expect(chooseAgentGroup({ placement: { kind: 'top' }, repoID: 'r2' }, { kind: 'parent', workspaceID: 'w1' }, { options, repos: REPOS, repoTouched: false })).toEqual({
            placement: { kind: 'parent', workspaceID: 'w1' },
            repoID: 'r1'
        });
    });

    it('moves the group to a chosen repository’s, unless a group was chosen by hand', () => {
        const current = { placement: { kind: 'group', groupID: 'kelpi' }, repoID: 'r1' } as const;
        expect(chooseAgentRepo(current, 'r2', { options, placeTouched: false, preferredGroupID: 'kelpi' })).toEqual({ placement: { kind: 'group', groupID: 'play' }, repoID: 'r2' });
        expect(chooseAgentRepo(current, 'r2', { options, placeTouched: true, preferredGroupID: 'kelpi' })).toEqual({ placement: { kind: 'group', groupID: 'kelpi' }, repoID: 'r2' });
        // No group has it, or no repository at all: top level, as it always was.
        expect(chooseAgentRepo(current, null, { options, placeTouched: false, preferredGroupID: 'kelpi' })).toEqual({ placement: { kind: 'top' }, repoID: null });
    });

    it('is a worktree unless the repository is its group’s default and the group’s switch is off', () => {
        expect(agentWorktreeDefault({ placement: { kind: 'group', groupID: 'play' }, repoID: 'r2' }, options, REPOS)).toBe(true);
        expect(agentWorktreeDefault({ placement: { kind: 'group', groupID: 'kelpi' }, repoID: 'r1' }, options, REPOS)).toBe(false);
        // Another repository in that group, or none of the group's: the Agent's own default.
        expect(agentWorktreeDefault({ placement: { kind: 'group', groupID: 'kelpi' }, repoID: 'r2' }, options, REPOS)).toBe(true);
        expect(agentWorktreeDefault({ placement: { kind: 'top' }, repoID: 'r1' }, options, REPOS)).toBe(true);
        expect(agentWorktreeDefault({ placement: { kind: 'top' }, repoID: null }, options, REPOS)).toBe(false);
    });
});
