import { createStore as createDaemonStore, emptyDaemonState, type WorkspaceState } from '@kelpi/daemon/store';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { workspaceTabViews } from '../../chrome/workspace-tabs';
import type { PhoneAttention, PhoneAttentionItem } from '../attention';
import type { PhoneStatusKind } from '../kit';
import { PhonePanesPopover, PANES_POPOVER_MAX_HEIGHT } from './PhonePanesPopover';

const HOST = 'origin';
const W = 'AAAAAAAA-0000-4000-8000-000000000001';
const T_TESTS = 'FFFFFFFF-0000-4000-8000-000000000002';
const T_REVIEW = 'FFFFFFFF-0000-4000-8000-000000000003';
const P_CLAUDE = 'DDDDDDDD-0000-4000-8000-000000000001';
const P_CODEX = 'DDDDDDDD-0000-4000-8000-000000000002';
const P_SHELL = 'DDDDDDDD-0000-4000-8000-000000000003';
const P_WATCH = 'DDDDDDDD-0000-4000-8000-000000000004';
const P_REVIEW = 'DDDDDDDD-0000-4000-8000-000000000005';
const NOW = 1_765_000_000_000;

/**
 * "mobile-ui": main (Claude, on screen, and Codex asking for a permission), tests (a terminal idle
 * four minutes and a watcher), review (an agent with a question). `tabs: false`: main alone.
 */
function workspace(tabs = true, activeTab: string = W): WorkspaceState {
    const store = createDaemonStore(emptyDaemonState('/Users/test'));
    store.dispatch({ type: 'create-workspace', id: W, paneID: P_CLAUDE, name: 'mobile-ui', color: 'blue', now: NOW });
    store.dispatch({ type: 'split-pane', workspaceID: W, paneID: P_CODEX, sourcePaneID: P_CLAUDE, direction: 'horizontal', now: NOW });
    if (tabs) {
        store.dispatch({ type: 'create-tab', workspaceID: W, tabID: T_TESTS, create: { type: 'create-pane', workspaceID: W, paneID: P_SHELL, now: NOW, workingDirectory: '/Users/test/mobile-ui' } });
        store.dispatch({ type: 'split-pane', workspaceID: W, paneID: P_WATCH, sourcePaneID: P_SHELL, direction: 'vertical', now: NOW, label: 'watch' });
        store.dispatch({ type: 'rename-tab', workspaceID: W, tabID: T_TESTS, name: 'tests' });
        store.dispatch({ type: 'create-tab', workspaceID: W, tabID: T_REVIEW, create: { type: 'create-pane', workspaceID: W, paneID: P_REVIEW, now: NOW, workingDirectory: '/Users/test/mobile-ui' } });
        store.dispatch({ type: 'rename-tab', workspaceID: W, tabID: T_REVIEW, name: 'review' });
        store.dispatch({ type: 'select-tab', workspaceID: W, tabID: activeTab });
    }
    const state = store.getState().workspaces.find((candidate) => candidate.id === W);
    if (state === undefined) throw new Error('no workspace');
    const seconds = Math.floor(Date.now() / 1000);
    const agents: Record<string, { readonly agentKind: 'claude' | 'codex' | null; readonly status: string; readonly lastActivityAt: number }> = {
        [P_CLAUDE]: { agentKind: 'claude', status: 'running', lastActivityAt: seconds },
        [P_CODEX]: { agentKind: 'codex', status: 'waitingForInput', lastActivityAt: seconds },
        [P_SHELL]: { agentKind: null, status: 'idle', lastActivityAt: seconds - 240 },
        [P_WATCH]: { agentKind: null, status: 'running', lastActivityAt: seconds },
        [P_REVIEW]: { agentKind: 'claude', status: 'waitingForInput', lastActivityAt: seconds }
    };
    return { ...state, panes: state.panes.map((pane) => ({ ...pane, ...agents[pane.id] })) } as WorkspaceState;
}

function item(paneID: string, kind: PhoneStatusKind): PhoneAttentionItem {
    return {
        key: `${HOST}/${paneID}`,
        hostKey: HOST,
        hostName: 'This Mac',
        workspaceID: W,
        workspaceName: 'mobile-ui',
        paneID,
        paneTitle: 'Claude',
        taskTitle: null,
        agentKind: 'claude',
        workingDirectory: null,
        branch: null,
        backgroundTaskCount: 0,
        agentStartedAt: null,
        kind,
        resolved: true,
        signal: null
    };
}

/** Codex wants a permission, review's agent a question; Claude and the watcher are working. */
function attention(): PhoneAttention {
    const waiting = [item(P_CODEX, 'permission'), item(P_REVIEW, 'question')];
    return {
        waiting,
        running: [item(P_CLAUDE, 'working'), item(P_WATCH, 'working')],
        needsYou: waiting,
        finished: [],
        pending: [],
        waitingByHost: new Map([[HOST, 2]]),
        waitingByWorkspace: new Map([[`${HOST}/${W}`, 2]]),
        kindByWorkspace: new Map([[`${HOST}/${W}`, 'permission']])
    };
}

function setup(options: { readonly tabs?: boolean; readonly services?: number | null; readonly caretX?: number | null; readonly shown?: string; readonly activeTab?: string } = {}) {
    const ws = workspace(options.tabs ?? true, options.activeTab);
    const calls = {
        onClose: vi.fn(),
        onPane: vi.fn(),
        onTabMenu: vi.fn(),
        onShowLayout: vi.fn(),
        onNewAgent: vi.fn(),
        onNewTerminal: vi.fn(),
        onNewTab: vi.fn(),
        onServices: vi.fn()
    };
    render(
        <PhonePanesPopover
            hostKey={HOST}
            workspace={ws}
            tabs={workspaceTabViews(ws)}
            attention={attention()}
            shownPaneID={options.shown ?? P_CLAUDE}
            homeDirectory="/Users/test"
            services={options.services === undefined ? 2 : options.services}
            caretX={options.caretX === undefined ? 300 : options.caretX}
            {...calls}
        />
    );
    return calls;
}

const grid = (): HTMLElement => screen.getByTestId('phone-panes-grid');
const tiles = (): (string | null)[] => within(grid()).getAllByRole('button').map((tile) => tile.getAttribute('data-testid'));

afterEach(() => {
    cleanup();
});

describe('the Panes popover (the Panes design, 2026-12-11)', () => {
    it('is a dialog over a scrim, capped at half the viewport, named for its workspace and every pane in it', () => {
        setup();
        const card = screen.getByTestId('phone-panes');
        expect(card.getAttribute('role')).toBe('dialog');
        expect(card.getAttribute('aria-modal')).toBe('true');
        expect(card.getAttribute('aria-label')).toBe('Panes in mobile-ui');
        expect(card.style.maxHeight).toBe(PANES_POPOVER_MAX_HEIGHT);
        expect(screen.getByTestId('phone-panes-scrim')).toBeTruthy();
        expect(screen.getByTestId('phone-panes-label').textContent).toBe('mobile-ui · 5 panes');
        // The grid scrolls inside the card, the label row and the pills stay put.
        expect(grid().className).toContain('overflow-y-auto');
        expect(grid().className).toContain('grid-cols-2');
    });

    it('keeps the pills in the tabs\' order with this tab lit in place, even when it is not the first', () => {
        setup({ activeTab: T_REVIEW, shown: P_REVIEW });
        const pills = within(screen.getByTestId('phone-panes-tabs')).getAllByRole('button');
        expect(pills.map((pill) => pill.getAttribute('data-testid'))).toEqual([`phone-panes-tab-${W}`, `phone-panes-tab-${T_TESTS}`, `phone-panes-tab-${T_REVIEW}`]);
        expect(pills.map((pill) => pill.getAttribute('data-selected'))).toEqual(['false', 'false', 'true']);
        expect(pills[2]?.style.borderStyle).toBe('solid');
        expect(tiles()).toEqual([`phone-pane-show-${P_REVIEW}`]);
    });

    it('shows a pill per tab, this tab chosen, each with its pane count and the needs-you dot', () => {
        setup();
        const pills = within(screen.getByTestId('phone-panes-tabs')).getAllByRole('button');
        expect(pills.map((pill) => pill.getAttribute('data-testid'))).toEqual([`phone-panes-tab-${W}`, `phone-panes-tab-${T_TESTS}`, `phone-panes-tab-${T_REVIEW}`]);
        expect(pills.map((pill) => pill.getAttribute('data-selected'))).toEqual(['true', 'false', 'false']);
        // Main's Codex and review's agent need the person; tests has nothing for them.
        expect(pills.map((pill) => pill.getAttribute('data-needs-you'))).toEqual(['true', 'false', 'true']);
        expect(pills[1]?.textContent).toBe('tests2');
        expect(pills[1]?.style.borderStyle).toBe('dashed');
        expect(pills[0]?.style.borderStyle).toBe('solid');
        expect(pills[2]?.getAttribute('aria-label')).toBe('Tab review, 1 pane, a pane in it needs you. Long press for its actions');
    });

    it('opens on this tab: its panes as tiles, the one on screen the filled Here tile', () => {
        setup();
        expect(screen.getByTestId('phone-panes').getAttribute('data-tab-id')).toBe(W);
        expect(tiles()).toEqual([`phone-pane-show-${P_CLAUDE}`, `phone-pane-show-${P_CODEX}`]);
        const here = screen.getByTestId(`phone-pane-show-${P_CLAUDE}`);
        expect(here.getAttribute('data-current')).toBe('true');
        expect(here.getAttribute('aria-current')).toBe('true');
        expect(here.className).toContain('h-[52px]');
        expect(screen.getByTestId(`phone-pane-show-${P_CLAUDE}-name`).textContent).toBe('Claude');
        expect(screen.getByTestId(`phone-pane-show-${P_CLAUDE}-word`).textContent).toBe('Here · working');
        const codex = screen.getByTestId(`phone-pane-show-${P_CODEX}`);
        expect(codex.getAttribute('data-current')).toBe('false');
        expect(codex.getAttribute('data-status-kind')).toBe('permission');
        expect(screen.getByTestId(`phone-pane-show-${P_CODEX}-name`).textContent).toBe('Codex');
        expect(screen.getByTestId(`phone-pane-show-${P_CODEX}-word`).textContent).toBe('needs you');
        expect(codex.querySelector('svg[data-glyph]')).toBeTruthy();
    });

    it('filters the grid with a pill, and never switches tabs for it', () => {
        const calls = setup();
        fireEvent.click(screen.getByTestId(`phone-panes-tab-${T_TESTS}`));
        expect(screen.getByTestId(`phone-panes-tab-${T_TESTS}`).getAttribute('data-selected')).toBe('true');
        expect(screen.getByTestId(`phone-panes-tab-${W}`).getAttribute('data-selected')).toBe('false');
        expect(tiles()).toEqual([`phone-pane-show-${P_SHELL}`, `phone-pane-show-${P_WATCH}`]);
        expect(screen.getByTestId(`phone-pane-show-${P_SHELL}-word`).textContent).toBe('idle 4m');
        expect(screen.getByTestId(`phone-pane-show-${P_WATCH}-name`).textContent).toBe('watch');
        expect(screen.getByTestId(`phone-pane-show-${P_WATCH}-word`).textContent).toBe('working');
        expect(calls.onPane).not.toHaveBeenCalled();
        expect(calls.onTabMenu).not.toHaveBeenCalled();
        expect(calls.onClose).not.toHaveBeenCalled();
    });

    it('shows a pane with a tap: its tab with it when that tab is not on screen', () => {
        const calls = setup();
        fireEvent.click(screen.getByTestId(`phone-pane-show-${P_CODEX}`));
        expect(calls.onPane).toHaveBeenLastCalledWith(P_CODEX, null);
        fireEvent.click(screen.getByTestId(`phone-panes-tab-${T_REVIEW}`));
        fireEvent.click(screen.getByTestId(`phone-pane-show-${P_REVIEW}`));
        expect(calls.onPane).toHaveBeenLastCalledWith(P_REVIEW, T_REVIEW);
    });

    it('opens a tab’s actions with a long press on its pill or on any of its tiles', () => {
        const calls = setup();
        fireEvent.contextMenu(screen.getByTestId(`phone-panes-tab-${T_REVIEW}`));
        expect(calls.onTabMenu).toHaveBeenLastCalledWith(expect.objectContaining({ id: T_REVIEW, title: 'review' }));
        fireEvent.contextMenu(screen.getByTestId(`phone-pane-show-${P_CODEX}`));
        expect(calls.onTabMenu).toHaveBeenLastCalledWith(expect.objectContaining({ id: W, active: true }));
        expect(calls.onPane).not.toHaveBeenCalled();
    });

    it('keeps + Agent, + Terminal, + Tab and Services behind +, and Layout beside it', () => {
        const calls = setup({ services: 3 });
        expect(screen.queryByTestId('phone-panes-actions')).toBeNull();
        fireEvent.click(screen.getByTestId('phone-panes-layout'));
        expect(calls.onShowLayout).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByTestId('phone-panes-more'));
        expect(screen.getByTestId('phone-panes-more').getAttribute('aria-expanded')).toBe('true');
        const actions = within(screen.getByTestId('phone-panes-actions'));
        expect(actions.getAllByRole('button').map((button) => button.getAttribute('data-testid'))).toEqual([
            'phone-panes-new-agent',
            'phone-panes-new-terminal',
            'phone-panes-new-tab',
            'phone-panes-services'
        ]);
        expect(screen.getByTestId('phone-panes-services').textContent).toContain('3');
        fireEvent.click(screen.getByTestId('phone-panes-new-agent'));
        fireEvent.click(screen.getByTestId('phone-panes-new-terminal'));
        fireEvent.click(screen.getByTestId('phone-panes-new-tab'));
        fireEvent.click(screen.getByTestId('phone-panes-services'));
        for (const call of [calls.onNewAgent, calls.onNewTerminal, calls.onNewTab, calls.onServices]) expect(call).toHaveBeenCalledTimes(1);
        // + again hides them.
        fireEvent.click(screen.getByTestId('phone-panes-more'));
        expect(screen.queryByTestId('phone-panes-actions')).toBeNull();
    });

    it('leaves Services out where the host on screen cannot read them', () => {
        setup({ services: null });
        fireEvent.click(screen.getByTestId('phone-panes-more'));
        expect(screen.queryByTestId('phone-panes-services')).toBeNull();
        expect(screen.getByTestId('phone-panes-more').getAttribute('aria-label')).toBe('Hide the actions');
    });

    it('closes on a scrim tap and on Escape', () => {
        const calls = setup();
        fireEvent.click(screen.getByTestId('phone-panes-scrim'));
        fireEvent.keyDown(screen.getByTestId('phone-panes'), { key: 'Escape' });
        expect(calls.onClose).toHaveBeenCalledTimes(2);
    });

    it('with one tab: no pills, every pane in the grid', () => {
        setup({ tabs: false });
        expect(screen.queryByTestId('phone-panes-tabs')).toBeNull();
        expect(screen.getByTestId('phone-panes-label').textContent).toBe('mobile-ui · 2 panes');
        expect(tiles()).toEqual([`phone-pane-show-${P_CLAUDE}`, `phone-pane-show-${P_CODEX}`]);
    });

    it('points its caret at the Panes button, kept clear of the card’s corners', () => {
        setup({ caretX: 300 });
        // The button's centre, less the card's inset and half the caret.
        expect(screen.getByTestId('phone-panes-caret').style.left).toBe('283px');
        cleanup();
        setup({ caretX: 4 });
        expect(screen.getByTestId('phone-panes-caret').style.left).toBe('11px');
        cleanup();
        setup({ caretX: null });
        expect(screen.queryByTestId('phone-panes-caret')).toBeNull();
    });

    it('when the pane on screen is the one that needs the person, its own pill carries no dot', () => {
        setup({ shown: P_CODEX });
        expect(screen.getByTestId(`phone-panes-tab-${W}`).getAttribute('data-needs-you')).toBe('false');
        expect(screen.getByTestId(`phone-pane-show-${P_CODEX}-word`).textContent).toBe('Here · needs you');
    });
});
