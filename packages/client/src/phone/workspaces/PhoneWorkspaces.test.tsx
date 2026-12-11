import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { StorageLike } from '../../app/config';
import { resetAgentSignals } from '../agent-signals';
import { phoneAttention, resetWaitingClock, type PhoneAttentionSources } from '../attention';
import { usePhoneFleet } from '../fleet';
import type { PhoneHostModel } from '../model';
import { resetPrompts, type PhonePromptEntry } from '../prompt-capture';
import { fakeHost, type FakeGroup, type FakeWorkspace } from '../testing-hosts';
import { PHONE_GROUP_FOLDS_KEY } from './folds';
import { PhoneWorkspaces } from './PhoneWorkspaces';

function memoryStorage(): StorageLike & { readonly map: Map<string, string> } {
    const map = new Map<string, string>();
    return { map, getItem: (key) => map.get(key) ?? null, setItem: (key, value) => void map.set(key, value), removeItem: (key) => void map.delete(key) };
}

const PERMISSION: PhonePromptEntry = { state: 'ready', prompt: { question: 'Proceed?', choices: [{ label: 'Yes', hint: '1', keys: '1', submit: false }, { label: 'No', hint: '2', keys: '2', submit: false }] }, revision: 1, sending: false, notice: null };
const FINISHED: PhonePromptEntry = { state: 'ready', prompt: { question: 'Done.', choices: [] }, revision: 1, sending: false, notice: null };

const NOW_S = Math.floor(Date.now() / 1000);
const PADDOCK: readonly FakeWorkspace[] = [
    { id: 'w-api', name: 'api: grazing days', panes: [{ id: 'p-api', status: 'waitingForInput', agentKind: 'claude', gitBranch: 'main' }] },
    { id: 'w-web', name: 'web: map page', panes: [{ id: 'p-web', status: 'running', agentKind: 'claude', gitBranch: 'feat/paddock-labels' }] },
    { id: 'w-flaky', name: 'flaky tests', panes: [{ id: 'p-flaky', status: 'waitingForInput', agentKind: 'claude' }] },
    { id: 'w-notes', name: 'notes', panes: [{ id: 'p-notes', lastActivityAt: NOW_S - 3_600 }] }
];
const GROUPS: readonly FakeGroup[] = [{ id: 'g-paddock', name: 'paddock', workspaceIDs: ['w-api', 'w-web', 'w-flaky'] }];
const SOURCES: PhoneAttentionSources = { prompt: (key) => (key === 'origin/p-api' ? PERMISSION : key === 'origin/p-flaky' ? FINISHED : undefined) };

function Harness(props: {
    readonly hosts: readonly PhoneHostModel[];
    readonly storage: StorageLike;
    readonly onOpenWorkspace: (hostKey: string, workspaceID: string) => void;
    readonly onRetryHost: (hostKey: string) => void;
    readonly onNewAgent?: (hostKey: string, workspaceID: string) => void;
    readonly onDeleteWorkspace?: (hostKey: string, workspaceID: string) => void;
}): ReactElement {
    const fleet = usePhoneFleet(props.hosts);
    return (
        <PhoneWorkspaces
            fleet={fleet}
            attention={phoneAttention(fleet, SOURCES)}
            bucket="dark"
            storage={props.storage}
            onOpenWorkspace={props.onOpenWorkspace}
            onSettings={() => undefined}
            onRetryHost={props.onRetryHost}
            onNewWorkspace={() => undefined}
            onNewAgent={props.onNewAgent}
            onDeleteWorkspace={props.onDeleteWorkspace}
        />
    );
}

function setup(hosts: readonly PhoneHostModel[], storage = memoryStorage(), options: { readonly deletable?: boolean } = {}) {
    const onOpenWorkspace = vi.fn();
    const onRetryHost = vi.fn();
    const onNewAgent = vi.fn();
    const onDeleteWorkspace = vi.fn();
    render(
        <Harness
            hosts={hosts}
            storage={storage}
            onOpenWorkspace={onOpenWorkspace}
            onRetryHost={onRetryHost}
            onNewAgent={onNewAgent}
            {...(options.deletable === false ? {} : { onDeleteWorkspace })}
        />
    );
    return { storage, onOpenWorkspace, onRetryHost, onNewAgent, onDeleteWorkspace };
}

afterEach(() => {
    cleanup();
    resetPrompts();
    resetAgentSignals();
    resetWaitingClock();
    vi.useRealTimers();
});

describe('the Workspaces root', () => {
    it('draws a row per workspace: avatar, name, branch · size · agent, and what it is doing in a word, or when it last moved', () => {
        const origin = fakeHost('origin', PADDOCK, true, GROUPS);
        setup([origin]);
        const api = screen.getByTestId('phone-workspace-row-w-api');
        expect(api.textContent).toContain('main · 1 pane · Claude');
        expect(api.getAttribute('data-status-kind')).toBe('permission');
        expect(screen.getByTestId('phone-workspace-status-w-api').textContent).toBe('needs you');
        expect(screen.getByTestId('phone-workspace-status-w-web').textContent).toBe('working');
        expect(screen.getByTestId('phone-workspace-status-w-flaky').textContent).toBe('your turn');
        expect(screen.getByTestId('phone-workspace-status-w-notes').textContent).toBe('1h');
        // A path is never the line under a name.
        expect(screen.getByTestId('phone-workspace-row-w-notes').textContent).not.toContain('/');
    });

    it('sums a group’s workspaces in its header, and folds it on this phone only, remembered', () => {
        const origin = fakeHost('origin', PADDOCK, true, GROUPS);
        const setGroupCollapsed = vi.fn(() => Promise.resolve({ ok: true }));
        (origin.runtime as unknown as Record<string, unknown>)['commands'] = { setGroupCollapsed };
        const { storage } = setup([origin]);
        const summary = screen.getByTestId('phone-workspaces-group-summary-g-paddock');
        expect(Array.from(summary.querySelectorAll('[data-status-kind]')).map((dot) => [dot.getAttribute('data-status-kind'), dot.parentElement?.textContent])).toEqual([
            ['question', '1'],
            ['finished', '1'],
            ['working', '1']
        ]);
        expect(screen.getByTestId('phone-workspaces-group-toggle-g-paddock').getAttribute('aria-label')).toBe('paddock, 1 need you, 1 finished, 1 working');
        fireEvent.click(screen.getByTestId('phone-workspaces-group-toggle-g-paddock'));
        expect(screen.queryByTestId('phone-workspace-row-w-api')).toBeNull();
        expect(setGroupCollapsed).not.toHaveBeenCalled();
        expect(JSON.parse(storage.map.get(PHONE_GROUP_FOLDS_KEY) ?? '{}')).toEqual({ 'origin/g-paddock': true });
        cleanup();
        setup([origin], storage);
        expect(screen.queryByTestId('phone-workspace-row-w-api')).toBeNull();
        expect(screen.getByTestId('phone-workspaces-group-toggle-g-paddock').getAttribute('aria-expanded')).toBe('false');
    });

    it('starts a group the phone never touched as the daemon has it', () => {
        const origin = fakeHost('origin', PADDOCK, true, [{ ...GROUPS[0]!, isCollapsed: true }]);
        setup([origin]);
        expect(screen.queryByTestId('phone-workspace-row-w-api')).toBeNull();
        fireEvent.click(screen.getByTestId('phone-workspaces-group-toggle-g-paddock'));
        expect(screen.getByTestId('phone-workspace-row-w-api')).toBeTruthy();
    });

    it('stacks every host, and says since when a host that dropped has been offline, with Retry and its rows dimmed as they were', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 10, 30, 14, 2, 0));
        const origin = fakeHost('origin', PADDOCK, true, GROUPS);
        const air = fakeHost('phone:air', [{ id: 'w-tf', name: 'terraform plan', panes: [{ id: 'p-tf', status: 'waitingForInput', agentKind: 'codex' }] }]);
        const { onRetryHost } = setup([origin, air]);
        expect(screen.getByTestId('phone-workspaces-host-summary-phone:air').textContent).toBe('1 workspace');
        act(() => air.runtime.store.getState().setConnectionStatus('reconnecting'));
        const section = screen.getByTestId('phone-workspaces-host-phone:air');
        expect(section.getAttribute('data-status')).toBe('reconnecting');
        expect(screen.getByTestId('phone-workspaces-host-summary-phone:air').textContent).toBe('offline since 14:02');
        const row = within(section).getByTestId('phone-workspace-row-w-tf');
        expect(row.style.opacity).toBe('0.55');
        expect(within(row).getByTestId('phone-workspace-status-w-tf').textContent).toBe('waiting');
        fireEvent.click(screen.getByTestId('phone-workspaces-retry-phone:air'));
        expect(onRetryHost).toHaveBeenCalledWith('phone:air');
        // The origin is untouched.
        expect(screen.getByTestId('phone-workspaces-host-summary-origin').textContent).toBe('4 workspaces');
    });

    it('opens a row on a tap, and its actions on a long press: Open, Rename and Mute, each over that host', () => {
        const origin = fakeHost('origin', PADDOCK, true, GROUPS);
        const renameWorkspace = vi.fn(() => Promise.resolve({ ok: true }));
        const setWorkspaceMuted = vi.fn(() => Promise.resolve({ ok: true }));
        (origin.runtime as unknown as Record<string, unknown>)['commands'] = { renameWorkspace, setWorkspaceMuted };
        const { onOpenWorkspace } = setup([origin]);
        fireEvent.click(screen.getByTestId('phone-workspace-row-w-web'));
        expect(onOpenWorkspace).toHaveBeenCalledWith('origin', 'w-web');

        // A right-click is the long press's twin (and what jsdom can send without timers).
        fireEvent.contextMenu(screen.getByTestId('phone-workspace-row-w-notes'));
        const sheet = screen.getByTestId('phone-workspace-actions');
        expect(within(sheet).getByTestId('phone-workspace-actions-head').textContent).toContain('notes');
        expect(within(sheet).getByTestId('phone-workspace-actions-open')).toBeTruthy();
        expect(within(sheet).getByTestId('phone-workspace-actions-mute').textContent).toContain('Mute');
        fireEvent.click(within(sheet).getByTestId('phone-workspace-actions-mute'));
        expect(setWorkspaceMuted).toHaveBeenCalledWith({ workspace: 'w-notes', muted: true });

        fireEvent.contextMenu(screen.getByTestId('phone-workspace-row-w-notes'));
        fireEvent.click(screen.getByTestId('phone-workspace-actions-rename'));
        fireEvent.change(screen.getByTestId('phone-prompt-field'), { target: { value: 'field notes' } });
        fireEvent.click(screen.getByTestId('phone-prompt-submit'));
        expect(renameWorkspace).toHaveBeenCalledWith({ workspaceID: 'w-notes', name: 'field notes' });
    });

    it('offers Delete workspace in red at the foot of the long press, over that host, only when its runtime can delete', () => {
        const origin = fakeHost('origin', PADDOCK, true, GROUPS);
        const deleteWorkspace = vi.fn(() => Promise.resolve({ ok: true }));
        (origin.runtime as unknown as Record<string, unknown>)['commands'] = { deleteWorkspace };
        const { onDeleteWorkspace } = setup([origin]);
        fireEvent.contextMenu(screen.getByTestId('phone-workspace-row-w-notes'));
        const sheet = screen.getByTestId('phone-workspace-actions');
        const ids = within(sheet)
            .getAllByRole('button')
            .map((button) => button.getAttribute('data-testid'))
            .filter((id) => id !== null && id.startsWith('phone-workspace-actions-') && !id.endsWith('-close'));
        // The destructive row comes last, apart from the card of verbs.
        expect(ids.at(-1)).toBe('phone-workspace-actions-delete');
        const remove = within(sheet).getByTestId('phone-workspace-actions-delete') as HTMLButtonElement;
        expect(remove.textContent).toBe('Delete workspace');
        expect(remove.style.color).toBe('rgb(229, 72, 77)');
        expect(remove.querySelector('[data-glyph="trash"]')).not.toBeNull();
        expect(remove.disabled).toBe(false);
        fireEvent.click(remove);
        expect(onDeleteWorkspace).toHaveBeenCalledWith('origin', 'w-notes');
        // The confirmation is the shell's, and takes this sheet's place: nothing is sent from here.
        expect(deleteWorkspace).not.toHaveBeenCalled();
    });

    it('draws no Delete for a host whose runtime has no delete verb, or with no confirmation to open', () => {
        const origin = fakeHost('origin', PADDOCK, true, GROUPS);
        (origin.runtime as unknown as Record<string, unknown>)['commands'] = { renameWorkspace: vi.fn() };
        setup([origin]);
        fireEvent.contextMenu(screen.getByTestId('phone-workspace-row-w-notes'));
        expect(screen.queryByTestId('phone-workspace-actions-delete')).toBeNull();
        cleanup();

        const other = fakeHost('origin', PADDOCK, true, GROUPS);
        (other.runtime as unknown as Record<string, unknown>)['commands'] = { deleteWorkspace: vi.fn() };
        setup([other], memoryStorage(), { deletable: false });
        fireEvent.contextMenu(screen.getByTestId('phone-workspace-row-w-notes'));
        expect(screen.getByTestId('phone-workspace-actions')).toBeTruthy();
        expect(screen.queryByTestId('phone-workspace-actions-delete')).toBeNull();
    });

    it('greys Delete out on a host’s last workspace and says why: the daemon never deletes it', () => {
        const origin = fakeHost('origin', [{ id: 'w-only', name: 'only', panes: [{ id: 'p-only' }] }]);
        const air = fakeHost('phone:air', [
            { id: 'w-a', name: 'a', panes: [{ id: 'p-a' }] },
            { id: 'w-b', name: 'b', panes: [{ id: 'p-b' }] }
        ]);
        for (const host of [origin, air]) (host.runtime as unknown as Record<string, unknown>)['commands'] = { deleteWorkspace: vi.fn() };
        const { onDeleteWorkspace } = setup([origin, air]);
        fireEvent.contextMenu(screen.getByTestId('phone-workspace-row-w-only'));
        const remove = screen.getByTestId('phone-workspace-actions-delete') as HTMLButtonElement;
        expect(remove.disabled).toBe(true);
        expect(screen.getByTestId('phone-workspace-actions-delete-detail').textContent).toBe('The last workspace on origin can’t be deleted');
        fireEvent.click(remove);
        expect(onDeleteWorkspace).not.toHaveBeenCalled();
        fireEvent.click(screen.getByTestId('phone-workspace-actions-close'));

        // Another host with two is that host's business: its Delete is live.
        fireEvent.contextMenu(screen.getByTestId('phone-workspace-row-w-a'));
        expect((screen.getByTestId('phone-workspace-actions-delete') as HTMLButtonElement).disabled).toBe(false);
        expect(screen.queryByTestId('phone-workspace-actions-delete-detail')).toBeNull();
    });

    it('offers New agent here, which starts New on Agent in that workspace on that host', () => {
        const origin = fakeHost('origin', PADDOCK, true, GROUPS);
        const { onNewAgent } = setup([origin]);
        fireEvent.contextMenu(screen.getByTestId('phone-workspace-row-w-notes'));
        const sheet = screen.getByTestId('phone-workspace-actions');
        const labels = within(sheet)
            .getAllByRole('button')
            .map((button) => button.getAttribute('data-testid'))
            .filter((id) => id !== null && id.startsWith('phone-workspace-actions-') && !id.endsWith('-close'));
        expect(labels.slice(0, 2)).toEqual(['phone-workspace-actions-open', 'phone-workspace-actions-new-agent']);
        expect(within(sheet).getByTestId('phone-workspace-actions-new-agent').textContent).toContain('New agent here');
        fireEvent.click(within(sheet).getByTestId('phone-workspace-actions-new-agent'));
        expect(onNewAgent).toHaveBeenCalledWith('origin', 'w-notes');
    });

    it('leaves out the verbs a host’s runtime does not have', () => {
        const origin = fakeHost('origin', PADDOCK, true, GROUPS);
        (origin.runtime as unknown as Record<string, unknown>)['commands'] = {};
        setup([origin]);
        fireEvent.contextMenu(screen.getByTestId('phone-workspace-row-w-notes'));
        const sheet = screen.getByTestId('phone-workspace-actions');
        expect(within(sheet).queryByTestId('phone-workspace-actions-rename')).toBeNull();
        expect(within(sheet).queryByTestId('phone-workspace-actions-mute')).toBeNull();
        fireEvent.click(within(sheet).getByTestId('phone-workspace-actions-open'));
    });
});
