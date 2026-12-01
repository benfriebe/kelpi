import { describe, expect, it, vi } from 'vitest';

import type { ChromeRepo } from '../chrome/types';
import { agentCreateFields } from '../features/workspaces-actions';
import type { SidebarEntry } from '../state';
import { CommandClient } from '../connection';
import {
    createPhoneWorkspace,
    defaultProfile,
    livePlacement,
    parsePlacementValue,
    phoneCreateInput,
    placementChoices,
    placementDefaults,
    placementOptions,
    placementValue,
    placementWords,
    profileChoices,
    workspaceProfile,
    type PhoneCreateCommands,
    type PhoneNewWorkspaceDraft
} from './new-workspace';

const REPO: ChromeRepo = { id: 'r1', name: 'app', path: '/src/app', worktreeBase: '/wt' };

/** Only the fields the placement walk reads. */
function entries(): readonly SidebarEntry[] {
    const workspace = (id: string, name: string) => ({ id, name });
    return [
        { kind: 'workspace', workspace: workspace('w1', 'solo') },
        {
            kind: 'group',
            group: { id: 'g1', name: 'Client', color: null, icon: null, isCollapsed: false, repoID: 'r1', createWorktree: true },
            workspaces: [workspace('w2', 'api')],
            // A nested child is never in an entry's own list, so it is never offered as a parent.
            nested: new Map([['w2', [workspace('w3', 'child')]]])
        }
    ] as unknown as readonly SidebarEntry[];
}

function draft(overrides: Partial<PhoneNewWorkspaceDraft> = {}): PhoneNewWorkspaceDraft {
    return { name: ' api ', placement: { kind: 'top' }, repo: null, worktree: null, ...overrides };
}

describe('placements', () => {
    it('round-trips through the picker value', () => {
        for (const placement of [{ kind: 'top' }, { kind: 'group', groupID: 'g1' }, { kind: 'parent', workspaceID: 'w2' }] as const) {
            expect(parsePlacementValue(placementValue(placement))).toEqual(placement);
        }
    });

    it('offers every group, and every workspace that is not itself nested as a parent', () => {
        const options = placementOptions(entries());
        expect(options.groups.map((group) => group.id)).toEqual(['g1']);
        expect(options.parents).toEqual([
            { id: 'w1', name: 'solo', groupID: null, groupName: null },
            { id: 'w2', name: 'api', groupID: 'g1', groupName: 'Client' }
        ]);
    });

    it('takes a group’s defaults in the group, and a parent group’s under the parent', () => {
        const options = placementOptions(entries());
        const withSwitch = { repoIDs: ['r1'], worktree: true };
        expect(placementDefaults({ kind: 'group', groupID: 'g1' }, options, [REPO])).toEqual(withSwitch);
        expect(placementDefaults({ kind: 'parent', workspaceID: 'w2' }, options, [REPO])).toEqual(withSwitch);
        expect(placementDefaults({ kind: 'parent', workspaceID: 'w1' }, options, [REPO])).toEqual({ repoIDs: [], worktree: false });
        // A repository the registry does not list (not read yet) prefills nothing.
        expect(placementDefaults({ kind: 'group', groupID: 'g1' }, options, [])).toEqual({ repoIDs: [], worktree: false });
    });

    it('lists No group, the groups, then the parents, for both the Location field and the Group chip', () => {
        expect(placementChoices(placementOptions(entries()))).toEqual([
            { value: 'top', label: 'No group' },
            { label: 'In group', options: [{ value: 'group:g1', label: 'Client' }] },
            {
                label: 'Nested under',
                options: [
                    { value: 'parent:w1', label: 'solo' },
                    { value: 'parent:w2', label: 'api (Client)' }
                ]
            }
        ]);
        expect(placementChoices({ groups: [], parents: [] })).toEqual([{ value: 'top', label: 'No group' }]);
    });

    it('says a placement in a chip’s words, and reads one naming something gone as top level', () => {
        const options = placementOptions(entries());
        expect(placementWords({ kind: 'group', groupID: 'g1' }, options)).toEqual({ label: 'group', display: 'Client' });
        expect(placementWords({ kind: 'top' }, options)).toEqual({ label: 'group', display: 'none' });
        expect(placementWords({ kind: 'parent', workspaceID: 'w2' }, options)).toEqual({ label: 'under', display: 'api' });
        expect(livePlacement({ kind: 'group', groupID: 'gone' }, options)).toEqual({ kind: 'top' });
        expect(livePlacement({ kind: 'parent', workspaceID: 'w3' }, options)).toEqual({ kind: 'top' });
        expect(livePlacement({ kind: 'parent', workspaceID: 'w2' }, options)).toEqual({ kind: 'parent', workspaceID: 'w2' });
    });
});

describe('profiles (device round 3)', () => {
    it('lists default first, then the config’s profiles in their order, once each', () => {
        expect(profileChoices([])).toEqual(['default']);
        expect(profileChoices(['claude2', 'default', 'work', 'claude2', ''])).toEqual(['default', 'claude2', 'work']);
    });

    it('opens on the workspace’s profile, else the last used, else default, each only while the host defines it', () => {
        const choices = ['default', 'claude2', 'work'];
        expect(defaultProfile({ choices, workspace: { profileName: 'work' }, remembered: 'claude2' })).toBe('work');
        // An unassigned workspace says nothing: the last one used decides.
        expect(defaultProfile({ choices, workspace: { profileName: null }, remembered: 'claude2' })).toBe('claude2');
        expect(defaultProfile({ choices, workspace: null, remembered: 'default' })).toBe('default');
        expect(defaultProfile({ choices, workspace: { profileName: 'removed' }, remembered: 'gone' })).toBe('default');
        expect(defaultProfile({ choices: ['default'], workspace: null, remembered: undefined })).toBe('default');
        expect(workspaceProfile({ profileName: null })).toBe('default');
        expect(workspaceProfile({ profileName: 'claude2' })).toBe('claude2');
    });

    it('sends a chosen profile as workspace-create’s `profile`, and default as nothing (the daemon’s unassigned)', () => {
        expect(phoneCreateInput(draft({ profile: 'claude2' }), true)).toEqual({ name: 'api', profile: 'claude2', groupDefaults: false, focus: true });
        expect(phoneCreateInput(draft({ profile: 'default' }), true)).toEqual({ name: 'api', groupDefaults: false, focus: true });
        expect(phoneCreateInput(draft({ profile: null }), true)).toEqual({ name: 'api', groupDefaults: false, focus: true });
        const sent: Record<string, unknown>[] = [];
        const client = Object.assign(Object.create(CommandClient.prototype) as CommandClient, {
            raw: (payload: Record<string, unknown>) => {
                sent.push(payload);
                return Promise.resolve({ ok: true });
            }
        });
        void client.createWorkspace(phoneCreateInput(draft({ profile: 'claude2' }), true));
        expect(sent[0]).toMatchObject({ command: 'workspace-create', profile: 'claude2' });
    });
});

describe('phoneCreateInput', () => {
    it('sends the final choice literally, with focus as the host decides', () => {
        expect(phoneCreateInput(draft(), true)).toEqual({ name: 'api', groupDefaults: false, focus: true });
        expect(phoneCreateInput(draft({ placement: { kind: 'group', groupID: 'g1' } }), false)).toEqual({
            name: 'api',
            group: 'g1',
            groupDefaults: false,
            focus: false
        });
    });

    it('nests by parent, opens a plain repository at its path, and sends a worktree with its branch', () => {
        expect(phoneCreateInput(draft({ placement: { kind: 'parent', workspaceID: 'w2' }, repo: REPO }), true)).toEqual({
            name: 'api',
            parent: 'w2',
            path: '/src/app',
            groupDefaults: false,
            focus: true
        });
        expect(
            phoneCreateInput(draft({ repo: REPO, worktree: { name: 'fix', branch: 'ben/fix', updateMain: true } }), true)
        ).toEqual({ name: 'api', repo: '/src/app', worktree: 'fix', branch: 'ben/fix', updateMain: true, groupDefaults: false, focus: true });
    });
});

describe('the agent fields (#452, #454)', () => {
    const agent = { kind: 'codex' as const, prompt: 'Fix the login timeout\nand say why', send: true };

    it('sends exactly the fields the desktop sheet builds, and none without an agent', () => {
        const input = phoneCreateInput(draft({ repo: REPO, worktree: { name: 'fix', branch: 'fix', updateMain: true }, agent }), true);
        expect(input).toMatchObject(agentCreateFields(agent));
        expect(input).toMatchObject({ startAgent: 'codex', agentPrompt: 'Fix the login timeout\nand say why', sendPrompt: true });
        expect(Object.keys(phoneCreateInput(draft(), true) ?? {}).filter((key) => /agent|prompt/i.test(key))).toEqual([]);
    });

    it('leaves a blank prompt and an unticked send off the wire, as the desktop does', () => {
        const input = phoneCreateInput(draft({ agent: { kind: 'claude', prompt: '   ', send: false } }), true);
        expect(input).toMatchObject({ startAgent: 'claude' });
        expect(input).not.toHaveProperty('agentPrompt');
        expect(input).not.toHaveProperty('sendPrompt');
    });

    it('reports whether the host echoed start_agent (a daemon that predates agents does not)', async () => {
        const client = (reply: Record<string, unknown>) =>
            ({ createWorkspace: vi.fn(() => Promise.resolve(reply)), addRepoAssociation: vi.fn(() => Promise.resolve({ ok: true })) }) as unknown as PhoneCreateCommands;
        await expect(createPhoneWorkspace(client({ ok: true, workspace_id: 'w', start_agent: 'codex' }), draft({ agent }), { focus: true })).resolves.toEqual({
            ok: true,
            workspaceID: 'w',
            agentEcho: true
        });
        await expect(createPhoneWorkspace(client({ ok: true, workspace_id: 'w' }), draft({ agent }), { focus: true })).resolves.toEqual({ ok: true, workspaceID: 'w', agentEcho: false });
    });
});

describe('createPhoneWorkspace', () => {
    function commands(reply: Record<string, unknown>): PhoneCreateCommands & { addRepoAssociation: ReturnType<typeof vi.fn> } {
        return {
            createWorkspace: vi.fn(() => Promise.resolve(reply)),
            addRepoAssociation: vi.fn(() => Promise.resolve({ ok: true }))
        } as unknown as PhoneCreateCommands & { addRepoAssociation: ReturnType<typeof vi.fn> };
    }

    it('associates a plain repository once the workspace exists', async () => {
        const client = commands({ ok: true, workspace_id: 'new' });
        await expect(createPhoneWorkspace(client, draft({ repo: REPO }), { focus: true })).resolves.toEqual({ ok: true, workspaceID: 'new', agentEcho: null });
        expect(client.addRepoAssociation).toHaveBeenCalledWith({ workspaceID: 'new', path: '/src/app' });
    });

    it('leaves a worktree’s association to the daemon, and hands back a refusal', async () => {
        const client = commands({ ok: true, workspace_id: 'new' });
        await createPhoneWorkspace(client, draft({ repo: REPO, worktree: { name: 'fix', branch: 'fix', updateMain: false } }), { focus: true });
        expect(client.addRepoAssociation).not.toHaveBeenCalled();
        await expect(createPhoneWorkspace(commands({ ok: false, error: 'nope' }), draft(), { focus: true })).resolves.toEqual({
            ok: false,
            error: 'nope'
        });
    });
});
