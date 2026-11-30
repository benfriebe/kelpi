import { afterEach, describe, expect, it } from 'vitest';

import { phoneAttention, resetWaitingClock } from '../attention';
import { fakeCreateHost, NOW } from '../create/testing';
import { readHost } from '../fleet';
import { phoneSearchActions } from './actions';
import type { PhoneRecentPlace } from './recents';
import { SECTION_LIMITS, phoneSearch, searchHosts, workspaceBranch, type PhoneSearchInput } from './search-model';

const API = 'AAAAAAAA-0000-4000-8000-000000000001';
const WEB = 'AAAAAAAA-0000-4000-8000-000000000002';
const NOTES = 'AAAAAAAA-0000-4000-8000-000000000003';
const REMOTE_WS = 'AAAAAAAA-0000-4000-8000-000000000009';
const P_AGENT = 'DDDDDDDD-0000-4000-8000-000000000001';
const P_LOGS = 'DDDDDDDD-0000-4000-8000-000000000002';
const P_TESTS = 'DDDDDDDD-0000-4000-8000-000000000003';
const P_WEB = 'DDDDDDDD-0000-4000-8000-000000000004';
const P_NOTES = 'DDDDDDDD-0000-4000-8000-000000000005';
const P_REMOTE = 'DDDDDDDD-0000-4000-8000-000000000009';
const T_TESTS = 'FFFFFFFF-0000-4000-8000-000000000001';
const GROUP = 'BBBBBBBB-0000-4000-8000-000000000001';

/** The prototype's world: "api: grazing days" (an agent waiting, a split, a "tests" tab), a web workspace, notes. */
function origin() {
    return fakeCreateHost({
        key: 'origin',
        name: 'Studio',
        build: (daemon) => {
            daemon.dispatch({ type: 'create-workspace', id: API, paneID: P_AGENT, name: 'api: grazing days', color: 'red', now: NOW });
            daemon.dispatch({ type: 'split-pane', workspaceID: API, paneID: P_LOGS, sourcePaneID: P_AGENT, direction: 'horizontal', now: NOW });
            daemon.dispatch({ type: 'set-pane-label', workspaceID: API, paneID: P_LOGS, label: 'logs' });
            daemon.dispatch({
                type: 'create-tab',
                workspaceID: API,
                tabID: T_TESTS,
                focus: false,
                create: { type: 'create-pane', workspaceID: API, paneID: P_TESTS, now: NOW, workingDirectory: '/Users/test/api', focus: true }
            });
            daemon.dispatch({ type: 'rename-tab', workspaceID: API, tabID: T_TESTS, name: 'tests' });
            daemon.dispatch({ type: 'create-workspace', id: WEB, paneID: P_WEB, name: 'web: map page', color: 'blue', now: NOW });
            daemon.dispatch({ type: 'create-group', id: GROUP, name: 'paddock', now: NOW, initialWorkspaceIDs: [API, WEB] });
            daemon.dispatch({ type: 'create-workspace', id: NOTES, paneID: P_NOTES, name: 'notes', color: 'green', now: NOW });
        }
    });
}

function remote(connected = true) {
    return fakeCreateHost({
        key: 'phone:h1',
        name: 'laptop',
        connected,
        build: (daemon) => {
            daemon.dispatch({ type: 'create-workspace', id: REMOTE_WS, paneID: P_REMOTE, name: 'graze-ui', color: 'purple', now: NOW });
        }
    });
}

/** Panes' runtime fields (status, agent, title) as the daemon's hooks and shells would set them. */
function withPanes(host: ReturnType<typeof origin>, patch: Readonly<Record<string, Record<string, unknown>>>): void {
    const state = host.daemon.getState();
    host.host.runtime.store.getState().applySnapshot(99, {
        ...state,
        workspaces: state.workspaces.map((workspace) => ({
            ...workspace,
            panes: workspace.panes.map((pane) => ({ ...pane, ...(patch[pane.id] ?? {}) }))
        }))
    } as never);
}

function input(hosts: readonly ReturnType<typeof origin>[], overrides: Partial<PhoneSearchInput> = {}): PhoneSearchInput {
    const fleet = hosts.map((entry) => readHost(entry.host));
    return {
        query: '',
        hosts: searchHosts(fleet),
        attention: phoneAttention(fleet),
        recents: [],
        actions: phoneSearchActions({ session: null, agentName: 'Claude Code' }),
        current: null,
        agentName: 'Claude Code',
        now: NOW,
        ...overrides
    };
}

afterEach(() => resetWaitingClock());

describe('the empty query', () => {
    it('lists what waits, then the recent places, then the hosts, and has no top result', () => {
        const studio = origin();
        withPanes(studio, { [P_AGENT]: { status: 'waitingForInput', agentKind: 'claude' } });
        const recents: PhoneRecentPlace[] = [{ host: 'origin', workspaceID: NOTES, paneID: P_NOTES, workspaceName: 'notes', paneTitle: 'Terminal', at: NOW }];
        const results = phoneSearch(input([studio], { recents }));
        expect(results.sections.map((section) => section.id)).toEqual(['waiting', 'recent', 'hosts']);
        expect(results.sections[0]?.items.map((item) => item.title.text)).toEqual(['Claude']);
        expect(results.sections[0]?.items[0]?.subtitle.map((part) => part.text)).toEqual(['api: grazing days']);
        expect(results.sections[0]?.items[0]?.target).toEqual({ kind: 'place', hostKey: 'origin', workspaceID: API, paneID: P_AGENT, tabID: null });
        expect(results.sections[1]?.items.map((item) => item.title.text)).toEqual(['notes']);
        expect(results.sections[2]?.items.map((item) => [item.title.text, item.subtitle[0]?.text])).toEqual([['Studio', '3 workspaces']]);
        expect(results.top).toBeNull();
    });

    it('leaves out the place on screen, a workspace gone from a host that answers, and a host the phone forgot', () => {
        const studio = origin();
        const recents: PhoneRecentPlace[] = [
            { host: 'origin', workspaceID: API, paneID: null, workspaceName: 'api: grazing days', paneTitle: null, at: NOW },
            { host: 'origin', workspaceID: 'gone', paneID: null, workspaceName: 'old', paneTitle: null, at: NOW },
            { host: 'phone:forgotten', workspaceID: 'x', paneID: null, workspaceName: 'far away', paneTitle: null, at: NOW },
            { host: 'origin', workspaceID: WEB, paneID: null, workspaceName: 'web: map page', paneTitle: null, at: NOW }
        ];
        const results = phoneSearch(input([studio], { recents, current: { hostKey: 'origin', workspaceID: API } }));
        expect(results.sections.find((section) => section.id === 'recent')?.items.map((item) => item.title.text)).toEqual(['web: map page']);
    });

    it('keeps an offline host’s recent places, dimmed, by the names they had', () => {
        const studio = origin();
        const laptop = remote(false);
        const recents: PhoneRecentPlace[] = [{ host: 'phone:h1', workspaceID: 'cached', paneID: null, workspaceName: 'graze-ui', paneTitle: 'Codex', at: NOW }];
        const results = phoneSearch(input([studio, laptop], { recents }));
        const recent = results.sections.find((section) => section.id === 'recent')?.items[0];
        expect(recent?.title.text).toBe('graze-ui');
        expect(recent?.dim).toBe(true);
        expect(recent?.subtitle.map((part) => part.text)).toEqual(['Codex', 'laptop']);
        const hosts = results.sections.find((section) => section.id === 'hosts')?.items ?? [];
        expect(hosts.map((item) => [item.title.text, item.dim === true])).toEqual([
            ['Studio', false],
            ['laptop', true]
        ]);
    });
});

describe('a query', () => {
    it('puts the best answer first, in its section, with its letters marked (the prototype’s "graz")', () => {
        const studio = origin();
        withPanes(studio, { [P_AGENT]: { status: 'waitingForInput', agentKind: 'claude' } });
        const results = phoneSearch(input([studio], { query: 'graz' }));
        expect(results.top?.kind).toBe('workspace');
        expect(results.top?.title).toEqual({ text: 'api: grazing days', ranges: [[5, 9]] });
        expect(results.top?.trailing).toEqual({ text: 'waiting', tone: 'needsYou' });
        expect(results.sections[0]?.id).toBe('workspaces');
        expect(results.items[0]).toBe(results.top);
        // Its agent pane is listed by the workspace it is in; its plain terminal ("logs") is not.
        const panes = results.sections.find((section) => section.id === 'panes')?.items ?? [];
        expect(panes.map((item) => item.title.text)).toEqual(['Claude']);
        expect(panes[0]?.subtitle[0]).toEqual({ text: 'api: grazing days', ranges: [[5, 9]] });
        // And the action the prototype shows under them.
        const actions = results.sections.find((section) => section.id === 'actions')?.items ?? [];
        expect(actions.map((item) => item.title.text)).toContain('New agent in api: grazing days');
        expect(actions.find((item) => item.title.text.startsWith('New agent in'))?.title.ranges).toEqual([[18, 22]]);
    });

    it('matches a workspace by its group and its branch, and says which in the row', () => {
        const studio = origin();
        withPanes(studio, { [P_WEB]: { gitBranch: 'feat/rest-days' } });
        const byGroup = phoneSearch(input([studio], { query: 'paddock' }));
        expect(byGroup.sections[0]?.items.map((item) => item.title.text)).toEqual(['api: grazing days', 'web: map page']);
        expect(byGroup.sections[0]?.items[0]?.subtitle).toEqual([{ text: 'paddock', ranges: [[0, 7]] }]);
        const byBranch = phoneSearch(input([studio], { query: 'rest' }));
        expect(byBranch.top?.title.text).toBe('web: map page');
        expect(byBranch.top?.subtitle).toEqual([
            { text: 'paddock', ranges: [] },
            { text: 'feat/rest-days', ranges: [[5, 9]] }
        ]);
    });

    it('finds a pane by its name, its title and its agent, and a named tab', () => {
        const studio = origin();
        withPanes(studio, { [P_TESTS]: { title: 'node --test test/grazing.test.js' }, [P_NOTES]: { agentKind: 'codex' } });
        const byTitle = phoneSearch(input([studio], { query: 'node' }));
        expect(byTitle.top?.kind).toBe('pane');
        // A shell's title is its name when it is a command, not a place; the row then says its tab.
        expect(byTitle.top?.title).toEqual({ text: 'node --test test/grazing.test.js', ranges: [[0, 4]] });
        expect(byTitle.top?.subtitle.map((part) => part.text)).toEqual(['api: grazing days', 'tests']);
        // A pane in another tab is opened on that tab.
        expect(byTitle.top?.target).toEqual({ kind: 'place', hostKey: 'origin', workspaceID: API, paneID: P_TESTS, tabID: T_TESTS });
        expect(phoneSearch(input([studio], { query: 'logs' })).top?.title.text).toBe('logs');
        expect(phoneSearch(input([studio], { query: 'codex' })).top?.title.text).toBe('Codex');
        const tab = phoneSearch(input([studio], { query: 'tests' })).sections.find((section) => section.id === 'tabs')?.items[0];
        expect(tab?.title.text).toBe('tests');
        expect(tab?.target).toEqual({ kind: 'place', hostKey: 'origin', workspaceID: API, paneID: null, tabID: T_TESTS });
    });

    it('searches every host that answers, naming the host, and none that does not', () => {
        const both = phoneSearch(input([origin(), remote()], { query: 'graz' }));
        const names = both.sections.find((section) => section.id === 'workspaces')?.items.map((item) => [item.title.text, item.subtitle[0]?.text]);
        // A prefix ("graze-ui") beats a word inside the name ("api: grazing days").
        expect(names).toEqual([
            ['graze-ui', 'laptop'],
            ['api: grazing days', 'Studio']
        ]);
        const offline = phoneSearch(input([origin(), remote(false)], { query: 'graze-ui' }));
        expect(offline.items.some((item) => item.title.text === 'graze-ui')).toBe(false);
    });

    it('ranks sections by their best row: an exact action beats a loose workspace match', () => {
        const results = phoneSearch(input([origin()], { query: 'settings' }));
        expect(results.sections[0]?.id).toBe('actions');
        expect(results.top?.title.text).toBe('Settings');
        expect(results.top?.target).toMatchObject({ kind: 'action', action: { action: 'settings' } });
    });

    it('offers no "New agent in" for the workspace on screen (that is "New agent here")', () => {
        const session = { hostKey: 'origin', workspaceID: API, workspaceName: 'api: grazing days', paneID: P_AGENT, paneTitle: 'Claude' };
        const results = phoneSearch(
            input([origin()], { query: 'graz', current: { hostKey: 'origin', workspaceID: API }, actions: phoneSearchActions({ session, agentName: 'Claude Code' }) })
        );
        const actions = results.sections.find((section) => section.id === 'actions')?.items.map((item) => item.title.text) ?? [];
        expect(actions.some((title) => title.startsWith('New agent in'))).toBe(false);
        expect(phoneSearch(input([origin()], { query: 'agent here', actions: phoneSearchActions({ session, agentName: 'Claude Code' }) })).top?.title.text).toBe('New agent here');
    });

    it('caps each section, and says nothing for a query nothing matches', () => {
        const many = fakeCreateHost({
            key: 'origin',
            build: (daemon) => {
                for (let at = 0; at < 12; at += 1) {
                    daemon.dispatch({ type: 'create-workspace', id: `w${String(at)}`, paneID: `p${String(at)}`, name: `service ${String(at)}`, color: 'blue', now: NOW });
                }
            }
        });
        const results = phoneSearch(input([many], { query: 'service' }));
        expect(results.sections.find((section) => section.id === 'workspaces')?.items).toHaveLength(SECTION_LIMITS.workspaces);
        expect(phoneSearch(input([many], { query: 'zzqx' }))).toEqual({ sections: [], items: [], top: null });
    });
});

describe('workspaceBranch', () => {
    it('reads the branch from the workspace’s repository first, then its panes', () => {
        const studio = origin();
        withPanes(studio, { [P_LOGS]: { gitBranch: 'main' } });
        const api = studio.host.runtime.store.getState().daemon.state.workspaces.find((workspace) => workspace.id === API);
        expect(api === undefined ? null : workspaceBranch(api)).toBe('main');
        expect(api === undefined ? null : workspaceBranch({ ...api, repoAssociations: [{ id: 'a', repoID: 'r', worktreePath: '/x', branchName: 'feat/x', isAutoDetected: false }] })).toBe('feat/x');
    });
});
