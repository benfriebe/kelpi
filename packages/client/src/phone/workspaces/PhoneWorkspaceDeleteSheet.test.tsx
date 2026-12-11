import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RunningServiceEntry } from '@kelpi/protocol';

import { memoryText } from '../../chrome/running';
import { resetAgentSignals } from '../agent-signals';
import { phoneAttention, resetWaitingClock } from '../attention';
import { usePhoneFleet } from '../fleet';
import type { PhoneHostModel } from '../model';
import { resetPrompts } from '../prompt-capture';
import { fakeHost, type FakeWorkspace } from '../testing-hosts';
import { PhoneWorkspaceDeleteSheet, type PhoneWorkspaceDeleteRequest } from './PhoneWorkspaceDeleteSheet';

const WORKTREE = '/home/me/code/paddock/.claude/worktrees/flaky-tests';
const OTHER_TREE = '/home/me/code/paddock/.claude/worktrees/map-labels';

const WORKSPACES: readonly FakeWorkspace[] = [
    { id: 'w-notes', name: 'notes', panes: [{ id: 'p-notes' }] },
    {
        id: 'w-api',
        name: 'api: grazing days',
        childOrder: ['w-kid-1', 'w-kid-2'],
        panes: [
            { id: 'p-claude', status: 'running', agentKind: 'claude' },
            { id: 'p-codex', status: 'waitingForInput', agentKind: 'codex' },
            { id: 'p-sh-1' },
            { id: 'p-sh-2' }
        ]
    },
    { id: 'w-kid-1', name: 'api: fixtures', panes: [{ id: 'p-kid', agentKind: 'claude', agentSessionID: 'session-kid' }] },
    { id: 'w-kid-2', name: 'api: docs', panes: [{ id: 'p-kid-2' }] },
    { id: 'w-flaky', name: 'flaky tests', repoAssociations: [{ repoID: 'r-paddock', worktreePath: WORKTREE }], panes: [{ id: 'p-flaky' }] }
];

/** One row of the daemon's `worktree-cleanup-preview` reply, clean and Kelpi's unless told. */
function previewRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        worktree_path: WORKTREE,
        repo_path: '/home/me/code/paddock',
        branch: 'fix/flaky-tests',
        managed: true,
        changed_files: 0,
        commits_only_here: 0,
        blocked: null,
        forceable: false,
        recommended: true,
        branch_deletable: true,
        ...overrides
    };
}
const DIRTY = previewRow({ changed_files: 3, blocked: { kind: 'dirty', reason: 'has 3 uncommitted changes' }, forceable: true, recommended: false });

interface Setup {
    readonly host: PhoneHostModel & { setWorkspaces(next: readonly FakeWorkspace[]): void };
    readonly onConfirm: ReturnType<typeof vi.fn<(request: PhoneWorkspaceDeleteRequest) => void>>;
    readonly onClose: ReturnType<typeof vi.fn<() => void>>;
    readonly preview: ReturnType<typeof vi.fn>;
}

function Harness(props: { readonly host: PhoneHostModel; readonly workspaceID: string; readonly onConfirm: (request: PhoneWorkspaceDeleteRequest) => void; readonly onClose: () => void }): ReactElement {
    const fleet = usePhoneFleet([props.host]);
    return (
        <PhoneWorkspaceDeleteSheet
            host={props.host}
            workspaceID={props.workspaceID}
            attention={phoneAttention(fleet, {})}
            bucket="dark"
            onClose={props.onClose}
            onConfirm={props.onConfirm}
        />
    );
}

function setup(
    workspaceID: string,
    options: {
        readonly workspaces?: readonly FakeWorkspace[];
        readonly preview?: (() => Promise<unknown>) | null;
        readonly worktrees?: 'ask' | 'remove' | 'keep';
        readonly branches?: boolean;
        readonly services?: readonly RunningServiceEntry[];
    } = {}
): Setup {
    const host = fakeHost('origin', options.workspaces ?? WORKSPACES);
    const preview = vi.fn(options.preview ?? (() => Promise.resolve({ ok: true, worktrees: [previewRow()] })));
    (host.runtime as unknown as Record<string, unknown>)['commands'] = {
        deleteWorkspace: vi.fn(),
        ...(options.preview === null ? {} : { worktreeCleanupPreview: preview })
    };
    const store = host.runtime.store;
    if (options.worktrees !== undefined || options.branches !== undefined) {
        const current = store.getState().settings.value;
        store.getState().applySettings({
            ...current,
            general: {
                ...current.general,
                ...(options.worktrees === undefined ? {} : { workspaceDeleteWorktrees: options.worktrees }),
                ...(options.branches === undefined ? {} : { workspaceDeleteBranches: options.branches })
            }
        });
    }
    if (options.services !== undefined) store.getState().setRunningServices({ services: options.services, scannedAt: null, warnings: [] } as never);
    const onConfirm = vi.fn<(request: PhoneWorkspaceDeleteRequest) => void>();
    const onClose = vi.fn<() => void>();
    render(<Harness host={host} workspaceID={workspaceID} onConfirm={onConfirm} onClose={onClose} />);
    return { host, onConfirm, onClose, preview };
}

const sheet = (): HTMLElement => screen.getByTestId('phone-workspace-delete');
const confirmButton = (): HTMLButtonElement => screen.getByTestId('phone-workspace-delete-confirm') as HTMLButtonElement;
const sent = (h: Setup): PhoneWorkspaceDeleteRequest['input'] => {
    fireEvent.click(confirmButton());
    expect(h.onConfirm).toHaveBeenCalledTimes(1);
    return h.onConfirm.mock.calls[0]![0].input;
};
const switchOf = (testID: string): HTMLButtonElement => screen.getByTestId(testID) as HTMLButtonElement;

afterEach(() => {
    cleanup();
    resetPrompts();
    resetAgentSignals();
    resetWaitingClock();
});

describe('the delete sheet', () => {
    it('asks plainly about a workspace with nothing else to weigh: its name, its panes, and the two answers', () => {
        const h = setup('w-notes');
        expect(screen.getByTestId('phone-workspace-delete-title').textContent).toBe('Delete “notes”?');
        expect(screen.getByTestId('phone-workspace-delete-message').textContent).toBe('Its 1 pane closes. This can’t be undone.');
        expect(within(sheet()).queryByTestId('phone-workspace-delete-agents')).toBeNull();
        expect(within(sheet()).queryByRole('switch')).toBeNull();
        expect(within(sheet()).queryByTestId('phone-workspace-delete-worktree')).toBeNull();
        // No "Don't ask again": the phone always asks.
        expect(sheet().textContent).not.toContain('ask again');
        expect(confirmButton().textContent).toBe('Delete workspace');
        expect(confirmButton().style.background).toBe('rgb(229, 72, 77)');
        // The workspace has no linked worktree, so the plan is never asked for.
        expect(h.preview).not.toHaveBeenCalled();
        expect(sent(h)).toEqual({ workspace: 'w-notes', force: true });
        expect(h.onConfirm.mock.calls[0]![0]).toMatchObject({ hostKey: 'origin', workspaceID: 'w-notes', name: 'notes' });
    });

    it('closes on Cancel without asking for anything', () => {
        const h = setup('w-notes');
        fireEvent.click(screen.getByTestId('phone-workspace-delete-cancel'));
        expect(h.onClose).toHaveBeenCalledTimes(1);
        expect(h.onConfirm).not.toHaveBeenCalled();
    });

    it('warns about the agents it closes, in the desktop’s words, with a pill each and the other panes counted', () => {
        setup('w-api');
        expect(screen.getByTestId('phone-workspace-delete-message').textContent).toBe('Its 4 panes close. This can’t be undone.');
        const box = screen.getByTestId('phone-workspace-delete-agents');
        expect(box.textContent).toBe('This workspace has 1 running agent and 1 agent waiting for input. Deleting it will close all 2.');
        const claude = screen.getByTestId('phone-workspace-delete-agent-p-claude');
        expect(claude.textContent).toBe('Claudeworking');
        expect(claude.getAttribute('data-kind')).toBe('working');
        expect(screen.getByTestId('phone-workspace-delete-agent-p-codex').textContent).toBe('Codexneeds you');
        expect(screen.getByTestId('phone-workspace-delete-others').textContent).toBe('+ 2 terminals');
        expect(screen.getByTestId('phone-workspace-delete-content').getAttribute('data-active-agents')).toBe('2');
    });

    it('offers its nested workspaces off, saying they move up, and counts and sends them when on', () => {
        const h = setup('w-api');
        const nested = switchOf('phone-workspace-delete-nested');
        expect(nested.getAttribute('aria-label')).toBe('Also delete 2 nested workspaces');
        expect(nested.getAttribute('aria-checked')).toBe('false');
        expect(screen.getByTestId('phone-workspace-delete-nested-note').textContent).toBe('Off: they move up to take its place');

        fireEvent.click(nested);
        expect(nested.getAttribute('aria-checked')).toBe('true');
        expect(screen.queryByTestId('phone-workspace-delete-nested-note')).toBeNull();
        // Their panes close too.
        expect(screen.getByTestId('phone-workspace-delete-message').textContent).toBe('Its 6 panes close. This can’t be undone.');
        // The children's agents count once they go too (the sidebar's `sumAgentSummaries`).
        expect(screen.getByTestId('phone-workspace-delete-agents').textContent).toBe(
            'This workspace has 1 running agent, 1 agent waiting for input and 1 inactive agent. Deleting it will close all 3.'
        );
        expect(screen.getByTestId('phone-workspace-delete-agent-p-kid').textContent).toBe('Claudeidle');
        expect(sent(h)).toEqual({ workspace: 'w-api', force: true, cascadeChildren: true });
    });

    it('sends no cascade with the nested switch off', () => {
        const h = setup('w-api');
        expect(sent(h)).toEqual({ workspace: 'w-api', force: true });
    });

    it('does not offer a cascade that would take every workspace on the host', () => {
        const only = WORKSPACES.filter((workspace) => workspace.id === 'w-api' || workspace.id.startsWith('w-kid'));
        const h = setup('w-api', { workspaces: only });
        expect(switchOf('phone-workspace-delete-nested').disabled).toBe(true);
        expect(sent(h)).toEqual({ workspace: 'w-api', force: true });
    });

    it('offers to stop the services the workspace runs, off by default, and sends the stop when on', () => {
        const service = {
            id: 'process:dev-server:1',
            name: 'dev server',
            category: 'workspace',
            workspace_id: 'W-API',
            workspace_name: 'api: grazing days',
            rss_bytes: 182 * 1024 * 1024,
            ports: [{ port: 5180, address: '127.0.0.1', exposed: false, pid: 1, container_port: null }]
        } as unknown as RunningServiceEntry;
        const h = setup('w-api', { services: [service] });
        const stop = switchOf('phone-workspace-delete-services');
        expect(stop.getAttribute('aria-label')).toBe(`Also stop 1 service (${memoryText(182 * 1024 * 1024)})`);
        expect(stop.getAttribute('aria-checked')).toBe('false');
        fireEvent.click(stop);
        expect(sent(h)).toEqual({ workspace: 'w-api', force: true, stopServices: true });
    });

    it('draws no services switch where the host’s services cannot be read', () => {
        setup('w-api');
        expect(screen.queryByTestId('phone-workspace-delete-services')).toBeNull();
    });
});

describe('the delete sheet’s worktree (workspace-delete-worktrees)', () => {
    it('ask: lists a clean worktree Kelpi made switched on, and removes it with its branch', async () => {
        const h = setup('w-flaky');
        expect(h.preview).toHaveBeenCalledWith({ workspaceIDs: ['w-flaky'] });
        const row = await screen.findByTestId('phone-workspace-delete-worktree-row');
        expect(row.getAttribute('data-path')).toBe(WORKTREE);
        const toggle = within(row).getByTestId('phone-workspace-delete-worktree-switch');
        expect(toggle.getAttribute('aria-label')).toBe('Also remove its worktree');
        expect(toggle.getAttribute('aria-checked')).toBe('true');
        expect(within(row).getByTestId('phone-workspace-delete-worktree-name').textContent).toBe('flaky-tests');
        expect(within(row).getByTestId('phone-workspace-delete-worktree-where').textContent).toBe('/home/me/code/paddock/.claude/worktrees');
        expect(within(row).queryByTestId('phone-workspace-delete-worktree-status')).toBeNull();
        expect(screen.getByTestId('phone-workspace-delete-worktree').textContent).toContain('Files git ignores, like .env, are deleted too.');
        expect(confirmButton().textContent).toBe('Delete and remove worktree');
        expect(sent(h)).toEqual({ workspace: 'w-flaky', force: true, worktreePaths: [WORKTREE], deleteBranches: true });
    });

    it('ask: switched off, the worktree stays and the button says plain Delete', async () => {
        const h = setup('w-flaky');
        fireEvent.click(await screen.findByTestId('phone-workspace-delete-worktree-switch'));
        expect(confirmButton().textContent).toBe('Delete workspace');
        // A list that was answered with nothing ticked removes nothing.
        expect(sent(h)).toEqual({ workspace: 'w-flaky', force: true });
    });

    it('ask: one with only uncommitted changes starts off in amber, and turns red when switched on', async () => {
        const h = setup('w-flaky', { preview: () => Promise.resolve({ ok: true, worktrees: [DIRTY] }) });
        const toggle = await screen.findByTestId('phone-workspace-delete-worktree-switch');
        expect(toggle.getAttribute('aria-checked')).toBe('false');
        const status = (): HTMLElement => screen.getByTestId('phone-workspace-delete-worktree-status');
        expect(status().textContent).toBe('3 uncommitted changes');
        expect(status().getAttribute('data-tone')).toBe('caution');
        expect(confirmButton().textContent).toBe('Delete workspace');

        fireEvent.click(toggle);
        expect(status().textContent).toBe('3 uncommitted changes will be lost');
        expect(status().getAttribute('data-tone')).toBe('destructive');
        expect(status().style.color).toBe('rgb(229, 72, 77)');
        expect(confirmButton().textContent).toBe('Delete and remove worktree');
        expect(sent(h)).toEqual({ workspace: 'w-flaky', force: true, worktreePaths: [WORKTREE], forceWorktreePaths: [WORKTREE], deleteBranches: true });
    });

    it('ask: a blocked one says why and cannot be switched on', async () => {
        const blocked = previewRow({ blocked: { kind: 'shared', reason: 'another workspace uses it' }, recommended: false });
        const h = setup('w-flaky', { preview: () => Promise.resolve({ ok: true, worktrees: [blocked] }) });
        const toggle = (await screen.findByTestId('phone-workspace-delete-worktree-switch')) as HTMLButtonElement;
        expect(toggle.disabled).toBe(true);
        expect(screen.getByTestId('phone-workspace-delete-worktree-row').getAttribute('data-blocked')).toBe('shared');
        expect(screen.getByTestId('phone-workspace-delete-worktree-status').textContent).toBe('Another workspace uses it');
        // Nothing selectable has a branch, so there is no branch switch either.
        expect(screen.queryByTestId('phone-workspace-delete-branches')).toBeNull();
        expect(sent(h)).toEqual({ workspace: 'w-flaky', force: true });
    });

    it('ask: notes a worktree Kelpi did not make, and its unpushed commits, as the desktop does', async () => {
        const foreign = previewRow({ managed: false, recommended: false, commits_only_here: 2 });
        setup('w-flaky', { preview: () => Promise.resolve({ ok: true, worktrees: [foreign] }) });
        const toggle = await screen.findByTestId('phone-workspace-delete-worktree-switch');
        expect(toggle.getAttribute('aria-checked')).toBe('false');
        expect(screen.getByTestId('phone-workspace-delete-worktree-status').textContent).toBe('Not created by Kelpi · 2 unpushed commits');
        fireEvent.click(toggle);
        expect(screen.getByTestId('phone-workspace-delete-worktree-status').textContent).toBe('Not created by Kelpi · 2 unpushed commits, branch kept');
    });

    it('ask: the branch switch starts from workspace-delete-branches, names the branch, and is sent as set', async () => {
        const h = setup('w-flaky', { branches: false });
        const branches = (await screen.findByTestId('phone-workspace-delete-branches')) as HTMLButtonElement;
        expect(branches.getAttribute('aria-label')).toBe('Also delete its branch if pushed or merged');
        expect(branches.getAttribute('aria-checked')).toBe('false');
        expect(branches.closest('div')?.parentElement?.textContent).toContain('fix/flaky-tests');
        fireEvent.click(branches);
        expect(branches.getAttribute('aria-checked')).toBe('true');
        // No worktree ticked: no branch to delete, so the switch is out of reach.
        fireEvent.click(screen.getByTestId('phone-workspace-delete-worktree-switch'));
        expect(branches.disabled).toBe(true);
        fireEvent.click(screen.getByTestId('phone-workspace-delete-worktree-switch'));
        expect(branches.disabled).toBe(false);
        expect(sent(h)).toEqual({ workspace: 'w-flaky', force: true, worktreePaths: [WORKTREE], deleteBranches: true });
    });

    it('ask: with several worktrees, a switch each, and the button counts them', async () => {
        const workspaces = WORKSPACES.map((workspace) =>
            workspace.id === 'w-flaky'
                ? { ...workspace, repoAssociations: [{ repoID: 'r-paddock', worktreePath: WORKTREE }, { repoID: 'r-paddock', worktreePath: OTHER_TREE }] }
                : workspace
        );
        const h = setup('w-flaky', { workspaces, preview: () => Promise.resolve({ ok: true, worktrees: [previewRow(), previewRow({ worktree_path: OTHER_TREE, branch: 'feat/map-labels' })] }) });
        await screen.findAllByTestId('phone-workspace-delete-worktree-row');
        const toggles = screen.getAllByTestId('phone-workspace-delete-worktree-switch');
        expect(toggles.map((toggle) => toggle.getAttribute('aria-label'))).toEqual(['Also remove flaky-tests', 'Also remove map-labels']);
        expect(switchOf('phone-workspace-delete-branches').getAttribute('aria-label')).toBe('Also delete branches that are pushed or merged');
        expect(confirmButton().textContent).toBe('Delete and remove 2 worktrees');
        expect(sent(h)).toMatchObject({ worktreePaths: [WORKTREE, OTHER_TREE] });
    });

    it('ask: a failed plan says the worktree will be kept, and the delete keeps it', async () => {
        const h = setup('w-flaky', { preview: () => Promise.resolve({ ok: false, error: 'git timed out' }) });
        expect((await screen.findByTestId('phone-workspace-delete-worktree-error')).textContent).toBe('Could not check worktrees (git timed out); they will be kept.');
        expect(sent(h)).toEqual({ workspace: 'w-flaky', force: true });
    });

    it('ask: while the plan is on its way the sheet works, and a delete then keeps every worktree', () => {
        const h = setup('w-flaky', { preview: () => new Promise(() => undefined) });
        expect(screen.getByTestId('phone-workspace-delete-worktree-loading').textContent).toBe('Checking worktrees…');
        expect(confirmButton().textContent).toBe('Delete workspace');
        expect(sent(h)).toEqual({ workspace: 'w-flaky', force: true });
    });

    it('ask: the nested workspaces’ worktrees are planned with them once the cascade is on', async () => {
        const workspaces = WORKSPACES.map((workspace) =>
            workspace.id === 'w-kid-1' ? { ...workspace, repoAssociations: [{ repoID: 'r-paddock', worktreePath: OTHER_TREE }] } : workspace
        );
        const h = setup('w-api', { workspaces });
        expect(h.preview).not.toHaveBeenCalled();
        fireEvent.click(switchOf('phone-workspace-delete-nested'));
        await waitFor(() => expect(h.preview).toHaveBeenCalledWith({ workspaceIDs: ['w-api', 'w-kid-1', 'w-kid-2'] }));
    });

    it('remove: says what will happen instead of asking, and sends the setting’s prune', () => {
        const h = setup('w-flaky', { worktrees: 'remove', branches: false });
        expect(h.preview).not.toHaveBeenCalled();
        expect(screen.getByTestId('phone-workspace-delete-worktree-note').textContent).toBe('Clean worktrees Kelpi created are removed too (Settings ▸ Workspaces).');
        expect(confirmButton().textContent).toBe('Delete workspace');
        expect(sent(h)).toEqual({ workspace: 'w-flaky', force: true, pruneWorktrees: true, deleteBranches: false });
    });

    it('keep: says nothing about worktrees and removes none', () => {
        const h = setup('w-flaky', { worktrees: 'keep' });
        expect(h.preview).not.toHaveBeenCalled();
        expect(within(sheet()).queryByTestId('phone-workspace-delete-worktree')).toBeNull();
        expect(within(sheet()).queryByTestId('phone-workspace-delete-worktree-note')).toBeNull();
        expect(sent(h)).toEqual({ workspace: 'w-flaky', force: true });
    });

    it('a host whose runtime cannot plan offers no list, and keeps every worktree on ask', () => {
        const h = setup('w-flaky', { preview: null });
        expect(within(sheet()).queryByTestId('phone-workspace-delete-worktree')).toBeNull();
        expect(within(sheet()).queryByTestId('phone-workspace-delete-worktree-error')).toBeNull();
        expect(sent(h)).toEqual({ workspace: 'w-flaky', force: true });
    });
});

describe('the delete sheet while the workspace changes under it', () => {
    it('closes itself when the workspace is deleted from somewhere else', () => {
        const h = setup('w-notes');
        act(() => {
            h.host.setWorkspaces(WORKSPACES.filter((workspace) => workspace.id !== 'w-notes'));
        });
        expect(h.onClose).toHaveBeenCalled();
        expect(screen.queryByTestId('phone-workspace-delete')).toBeNull();
    });
});
