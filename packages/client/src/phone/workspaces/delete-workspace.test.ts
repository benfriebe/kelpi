import { describe, expect, it, vi } from 'vitest';

import type { WorktreeCleanupCandidate } from '../../chrome/WorktreeCleanupList';
import { workspaceDeleteCleanupFields, workspaceDeleteInput, type WorkspaceDeleteSettings } from '../../features/workspaces-actions';
import { readHost } from '../fleet';
import { fakeHost } from '../testing-hosts';
import { cascadeAllowed, deleteMessage, deletedWords, keptWorktreeToasts, nestedLabel, nestedWorkspaces, othersWords, servicesLabel, workspaceDeleteAvailability } from './delete-workspace';

const ASK: WorkspaceDeleteSettings = { workspaceDeleteWorktrees: 'ask', workspaceDeleteBranches: true };
const REMOVE: WorkspaceDeleteSettings = { workspaceDeleteWorktrees: 'remove', workspaceDeleteBranches: false };

function candidate(path: string, overrides: Partial<WorktreeCleanupCandidate> = {}): WorktreeCleanupCandidate {
    return {
        worktreePath: path,
        repoPath: '/home/me/code/paddock',
        branch: 'fix/flaky-tests',
        managed: true,
        changedFiles: 0,
        commitsOnlyHere: 0,
        blocked: null,
        forceable: false,
        recommended: true,
        branchDeletable: true,
        ...overrides
    };
}

describe('who may delete', () => {
    const two = [
        { id: 'w-a', name: 'a', panes: [{ id: 'p-a' }] },
        { id: 'w-b', name: 'b', panes: [{ id: 'p-b' }] }
    ];

    it('offers nothing for a runtime with no delete verb', () => {
        const host = fakeHost('origin', two);
        expect(workspaceDeleteAvailability(readHost(host))).toBeNull();
        (host.runtime as unknown as Record<string, unknown>)['commands'] = { renameWorkspace: vi.fn() };
        expect(workspaceDeleteAvailability(readHost(host))).toBeNull();
    });

    it('offers it live while the host answers and holds more than one workspace', () => {
        const host = fakeHost('origin', two);
        (host.runtime as unknown as Record<string, unknown>)['commands'] = { deleteWorkspace: vi.fn() };
        expect(workspaceDeleteAvailability(readHost(host))).toEqual({ disabledReason: null });
    });

    it('greys it out on the host’s last workspace, and on a host it cannot reach, saying which', () => {
        const last = fakeHost('origin', two.slice(0, 1));
        (last.runtime as unknown as Record<string, unknown>)['commands'] = { deleteWorkspace: vi.fn() };
        expect(workspaceDeleteAvailability(readHost(last))).toEqual({ disabledReason: 'The last workspace on origin can’t be deleted' });
        const away = fakeHost('phone:air', two, false);
        (away.runtime as unknown as Record<string, unknown>)['commands'] = { deleteWorkspace: vi.fn() };
        expect(workspaceDeleteAvailability(readHost(away))).toEqual({ disabledReason: 'Can’t reach phone:air' });
    });
});

describe('what the sheet says', () => {
    it('counts the panes that close', () => {
        expect(deleteMessage(1)).toBe('Its 1 pane closes. This can’t be undone.');
        expect(deleteMessage(4)).toBe('Its 4 panes close. This can’t be undone.');
    });

    it('names its switches as the sidebar does', () => {
        expect(nestedLabel(1)).toBe('Also delete 1 nested workspace');
        expect(nestedLabel(2)).toBe('Also delete 2 nested workspaces');
        expect(servicesLabel(1, null)).toBe('Also stop 1 service');
        expect(servicesLabel(3, '182M')).toBe('Also stop 3 services (182M)');
        expect(othersWords(2, true)).toBe('+ 2 terminals');
        expect(othersWords(1, false)).toBe('+ 1 pane');
    });

    it('finds the nested workspaces that still exist, in order, and never offers a cascade that takes them all', () => {
        const state = { workspaces: [{ id: 'w-p' }, { id: 'w-k2' }, { id: 'w-k1' }] } as never;
        expect(nestedWorkspaces(state, { childOrder: ['w-k1', 'w-gone', 'w-k2'] }).map((entry) => entry.id)).toEqual(['w-k1', 'w-k2']);
        expect(cascadeAllowed(4, 2)).toBe(true);
        expect(cascadeAllowed(3, 2)).toBe(false);
    });
});

describe('what the delete sends (the sidebar’s fields)', () => {
    it('is always forced, with allow-last, the cascade and the stop only when asked', () => {
        expect(workspaceDeleteInput('w-a', {}, ASK)).toEqual({ workspace: 'w-a', force: true });
        expect(workspaceDeleteInput('w-a', { cascadeChildren: true, stopServices: true }, ASK)).toEqual({ workspace: 'w-a', force: true, cascadeChildren: true, stopServices: true });
        expect(workspaceDeleteInput('w-a', { allowLast: true }, ASK)).toEqual({ workspace: 'w-a', force: true, allowLast: true });
    });

    it('sends the ticked worktrees, forcing only the ones whose changes the person chose to lose', () => {
        const clean = candidate('/w/clean');
        const dirty = candidate('/w/dirty', { blocked: { kind: 'dirty', reason: 'has 3 uncommitted changes' }, forceable: true, recommended: false, changedFiles: 3 });
        expect(workspaceDeleteCleanupFields({ candidates: [clean, dirty], deleteBranches: false }, ASK)).toEqual({
            worktreePaths: ['/w/clean', '/w/dirty'],
            forceWorktreePaths: ['/w/dirty'],
            deleteBranches: false
        });
        expect(workspaceDeleteInput('w-a', { cleanup: { candidates: [clean], deleteBranches: true } }, ASK)).toEqual({
            workspace: 'w-a',
            force: true,
            worktreePaths: ['/w/clean'],
            deleteBranches: true
        });
    });

    it('keeps everything when the list never arrived, or nothing was ticked', () => {
        expect(workspaceDeleteCleanupFields(null, REMOVE)).toBeNull();
        expect(workspaceDeleteCleanupFields({ candidates: [], deleteBranches: true }, REMOVE)).toBeNull();
    });

    it('leaves it to the setting when there was nothing to ask: remove prunes, ask and keep do not', () => {
        expect(workspaceDeleteCleanupFields(undefined, REMOVE)).toEqual({ pruneWorktrees: true, deleteBranches: false });
        expect(workspaceDeleteCleanupFields(undefined, ASK)).toBeNull();
        expect(workspaceDeleteCleanupFields(undefined, { workspaceDeleteWorktrees: 'keep', workspaceDeleteBranches: true })).toBeNull();
    });
});

describe('what the phone says afterwards', () => {
    it('names the workspace, and what went with it', () => {
        expect(deletedWords('flaky tests', { ok: true })).toBe('Deleted “flaky tests”');
        expect(deletedWords('flaky tests', { ok: true, worktrees: [{ worktree_path: '/w/flaky', removed: true }] })).toBe('Deleted “flaky tests” and removed its worktree');
        expect(deletedWords('api', { ok: true, deleted_children: ['k1', 'k2'], worktrees: [{ removed: true }, { removed: true }, { removed: false }] })).toBe(
            'Deleted “api” and its 2 nested workspaces and removed 2 worktrees'
        );
        expect(deletedWords('api', { ok: true, deleted_children: ['k1'] })).toBe('Deleted “api” and its nested workspace');
    });

    it('raises the desktop’s sticky toast for a worktree git kept, and nothing for one it removed', () => {
        expect(keptWorktreeToasts({ ok: true, worktrees: [{ worktree_path: '/home/me/w/flaky', removed: true }] }, '/home/me')).toEqual([]);
        expect(keptWorktreeToasts({ ok: true, worktrees: [{ worktree_path: '/home/me/w/flaky', removed: false, error: 'has uncommitted changes' }] }, '/home/me')).toEqual([
            { title: 'Kept on disk', body: '~/w/flaky: has uncommitted changes', sticky: true }
        ]);
    });
});
