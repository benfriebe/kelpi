/**
 * The phone shell at the assembly: the rebuild's two roots, the pushed session, its sheets and
 * the history behind Back (docs/phone-ui.md), over the owner's layout grid and multi-host requests
 * of 2026-09-08.
 *
 * Every phone behaviour here is driven through `formFactorWindow`, the seam `App` takes for a
 * jsdom test; the first block pins that a desktop window renders the tree it always has.
 */

import { DEFAULT_WS_SETTINGS, decodePtyFrame, PTY_FRAME_TYPES, type JsonObject } from '@kelpi/protocol';
import { createStore as createDaemonStore, emptyDaemonState, sidebarWorkspaceOrder } from '@kelpi/daemon/store';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { App } from './App';
import type { StorageLike } from './app/config';
import type { RemoteDaemonEntry } from './app/remote-daemons';
import { modalPresenceCount } from './chrome/modal-presence';
import { completeHandshake, createFakeSocketFactory, type FakeWebSocket } from './connection';
import {
    ORIGIN_HOST_KEY,
    PHONE_HOSTS_KEY,
    PHONE_PLACE_KEY,
    PHONE_ROOT_KEY,
    QrCameraError,
    navHistoryDepth,
    resetWaitingClock,
    type QrCamera
} from './phone';
import { resetAgentSignals } from './phone/agent-signals';
import { resetPrompts } from './phone/prompt-capture';
import { TYPING_MODE_KEY } from './phone/session/typing-mode';
import { resetSizeBannerDismissals } from './phone/session/size-banner';
import { PHONE_GROUP_FOLDS_KEY } from './phone/workspaces/folds';
import { createFakePhoneWindow, type FakePhoneWindow } from './phone/testing';
import { createKelpiRuntime, createKelpiStore, type KelpiRuntime } from './state';
import { notifyTerminalPanes, paneHandle, registerTerminalPane, resetPhoneKeyBarModeForTests, writePhoneKeyBarMode, type TerminalPaneHandle } from './terminal';
import { createFakePtyApi, createFakeRendererFactory, type FakePtyApi, type FakeRendererFactory } from './terminal/testing';

const W1 = 'AAAAAAAA-0000-4000-8000-000000000001';
const PANE_A = 'DDDDDDDD-0000-4000-8000-000000000001';
const PANE_B = 'DDDDDDDD-0000-4000-8000-000000000002';
const PANE_MD = 'DDDDDDDD-0000-4000-8000-000000000003';
const PANE_WEB = 'DDDDDDDD-0000-4000-8000-000000000004';
const WEB_TAB = 'CCCCCCCC-0000-4000-8000-000000000001';
const REMOTE_WS = 'AAAAAAAA-0000-4000-8000-000000000099';
const REMOTE_PANE = 'DDDDDDDD-0000-4000-8000-000000000099';
const REMOTE_NEW_WS = 'AAAAAAAA-0000-4000-8000-000000000098';
const W2 = 'AAAAAAAA-0000-4000-8000-000000000002';
const PANE_W2 = 'DDDDDDDD-0000-4000-8000-000000000005';
const G1 = 'BBBBBBBB-0000-4000-8000-000000000001';
const R1 = '99999999-0000-4000-8000-000000000001';
const NOW = 1_755_500_000_000;
const PAIRING_URL = 'https://studio.tail.ts.net/?token=kd_secret';

function snapshotState(): JsonObject {
    const store = createDaemonStore(emptyDaemonState('/Users/test'));
    store.dispatch({ type: 'create-workspace', id: W1, paneID: PANE_A, name: 'dev', color: 'blue', now: NOW });
    // `paneID` is the NEW pane; `sourcePaneID` is the one being split.
    store.dispatch({ type: 'split-pane', workspaceID: W1, paneID: PANE_B, sourcePaneID: PANE_A, direction: 'horizontal', now: NOW });
    // The split focuses the new pane; the fixture starts on A so the tests read left to right.
    store.dispatch({ type: 'focus-pane', workspaceID: W1, paneID: PANE_A });
    return store.getState() as unknown as JsonObject;
}

/** B7's fixture: one workspace holding a terminal, a content pane and a web pane. */
function everyPaneTypeState(): JsonObject {
    const store = createDaemonStore(emptyDaemonState('/Users/test'));
    store.dispatch({ type: 'create-workspace', id: W1, paneID: PANE_A, name: 'dev', color: 'blue', now: NOW });
    store.dispatch({ type: 'open-markdown-pane', workspaceID: W1, paneID: PANE_MD, filePath: '/Users/test/notes.md', now: NOW });
    store.dispatch({ type: 'open-web-pane', workspaceID: W1, paneID: PANE_WEB, tabID: WEB_TAB, url: 'https://example.test/docs', now: NOW });
    store.dispatch({ type: 'focus-pane', workspaceID: W1, paneID: PANE_A });
    return store.getState() as unknown as JsonObject;
}

/**
 * The New workspace fixture: `dev` (on screen) in the `Client` group, whose default repository is
 * `app` with its worktree switch on, and `docs` at top level.
 */
function groupedState(): JsonObject {
    const store = createDaemonStore(emptyDaemonState('/Users/test'));
    store.dispatch({ type: 'create-workspace', id: W1, paneID: PANE_A, name: 'dev', color: 'blue', now: NOW });
    store.dispatch({ type: 'create-workspace', id: W2, paneID: PANE_W2, name: 'docs', color: 'green', now: NOW });
    store.dispatch({ type: 'create-group', id: G1, name: 'Client', now: NOW, initialWorkspaceIDs: [W1] });
    store.dispatch({
        type: 'add-repo',
        repo: { id: R1, path: '/Users/test/app', name: 'app', remoteURL: null, lastAccessedAt: 1, isAutoDiscovered: false }
    });
    store.dispatch({ type: 'set-group-repo', id: G1, repoID: R1, createWorktree: true });
    store.dispatch({ type: 'set-active-workspace', id: W1, now: NOW });
    return store.getState() as unknown as JsonObject;
}

/** §12: W1 with two tabs (tab 1 holds A, tab 2 "workers" holds B), and W2 to move a tab to. */
function tabbedState(): JsonObject {
    const store = createDaemonStore(emptyDaemonState('/Users/test'));
    store.dispatch({ type: 'create-workspace', id: W1, paneID: PANE_A, name: 'dev', color: 'blue', now: NOW });
    store.dispatch({
        type: 'create-tab',
        workspaceID: W1,
        tabID: T2,
        focus: false,
        create: { type: 'create-pane', workspaceID: W1, paneID: PANE_B, now: NOW, workingDirectory: '/Users/test/workers', focus: true }
    });
    store.dispatch({ type: 'rename-tab', workspaceID: W1, tabID: T2, name: 'workers' });
    store.dispatch({ type: 'create-workspace', id: W2, paneID: PANE_W2, name: 'docs', color: 'green', now: NOW });
    store.dispatch({ type: 'set-active-workspace', id: W1, now: NOW });
    return store.getState() as unknown as JsonObject;
}

const REGISTRY_REPLY: JsonObject = {
    ok: true,
    repos: [{ id: R1, name: 'app', path: '/Users/test/app', worktree_base: '/Users/test/worktrees' }]
};

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { readonly map: Map<string, string> } {
    const map = new Map(Object.entries(initial));
    return {
        map,
        getItem: (key) => map.get(key) ?? null,
        setItem: (key, value) => {
            map.set(key, value);
        },
        removeItem: (key) => {
            map.delete(key);
        }
    };
}

/** A remote host's runtime: its own mirror, a fake PTY, stubbed commands, no socket. */
const REMOTE_PANE_2 = 'DDDDDDDD-0000-4000-8000-000000000098';
const REMOTE_TAB = 'FFFFFFFF-0000-4000-8000-000000000099';
const T2 = 'FFFFFFFF-0000-4000-8000-000000000002';

/** The remote workspace's second tab ("logs", holding REMOTE_PANE_2), for the phone's tab tests. */
function remoteSecondTab(): Record<string, unknown> {
    return {
        tabs: [
            { id: REMOTE_WS, name: null, stash: null, seen: true },
            {
                id: REMOTE_TAB,
                name: 'logs',
                stash: { layout: { kind: 'leaf', paneID: REMOTE_PANE_2 }, focusedPaneID: REMOTE_PANE_2, focusHistory: [], zoomedPaneID: null, savedLayout: null, currentLayoutIndex: null },
                seen: true
            }
        ],
        activeTabID: REMOTE_WS
    };
}

function fakeRemoteRuntime(target: string, options: { readonly tabs?: boolean } = {}): { runtime: KelpiRuntime; calls: string[] } {
    const store = createKelpiStore();
    store.getState().applySnapshot(0, {
        workspaces: [
            {
                id: REMOTE_WS,
                name: 'remote-ws',
                slug: 'remote-ws',
                color: 'green',
                icon: null,
                labels: [],
                profileName: null,
                repoAssociations: [],
                recentlyClosedCount: 0,
                webPanes: {},
                focusedPaneID: REMOTE_PANE,
                zoomedPaneID: null,
                isSyncInputActive: false,
                syncInputExcluded: [],
                parkedPaneIDs: [],
                panes: [
                    {
                        id: REMOTE_PANE,
                        type: 'shell',
                        label: null,
                        title: 'remote shell',
                        workingDirectory: '/home/remote',
                        gitBranch: null,
                        status: 'idle',
                        agentSessionID: null,
                        agentKind: null,
                        agentProfileName: null,
                        agentStartedAt: null,
                        backgroundTaskCount: 0
                    },
                    ...(options.tabs === true
                        ? [
                              {
                                  id: REMOTE_PANE_2,
                                  type: 'shell',
                                  label: null,
                                  title: 'remote logs',
                                  workingDirectory: '/home/remote/logs',
                                  gitBranch: null,
                                  status: 'idle',
                                  agentSessionID: null,
                                  agentKind: null,
                                  agentProfileName: null,
                                  agentStartedAt: null,
                                  backgroundTaskCount: 0
                              }
                          ]
                        : [])
                ],
                layout: { kind: 'leaf', paneID: REMOTE_PANE },
                ...(options.tabs === true ? remoteSecondTab() : {})
            }
        ],
        groups: [],
        topLevelOrder: [{ kind: 'workspace', id: REMOTE_WS }],
        lastActiveWorkspaceID: REMOTE_WS,
        repos: [],
        labelPresets: []
    });
    store.getState().setConnectionStatus('connected');
    const calls: string[] = [];
    const runtime = {
        store,
        connection: { target, status: 'connected', isConnected: true, on: () => () => {} },
        pty: createFakePtyApi(),
        commands: {
            raw: vi.fn(async (input: JsonObject) => {
                if (input['command'] === 'plugin') {
                    if (input['action'] === 'list' || input['action'] === 'contributions') return { ok: true, result: [] };
                    if (input['action'] === 'identity') return { ok: true, result: { daemonID: 'phone-test-remote' } };
                }
                // §12: the tab verbs a phone sends a paired daemon, recorded as they went out.
                if (typeof input['command'] === 'string' && input['command'].startsWith('workspace-tab-')) {
                    calls.push(`tab:${JSON.stringify(input)}`);
                    return { ok: true };
                }
                throw new Error(`Unexpected remote command: ${JSON.stringify(input)}`);
            }),
            createPane: vi.fn((input: { workspace: string }) => {
                calls.push(`create:${input.workspace}`);
                return Promise.resolve({ ok: true });
            }),
            closePane: vi.fn((input: { paneID: string }) => {
                calls.push(`close:${input.paneID}`);
                return Promise.resolve({ ok: true });
            }),
            renamePane: vi.fn((input: { paneID: string; name: string }) => {
                calls.push(`rename:${input.paneID}:${input.name}`);
                return Promise.resolve({ ok: true });
            }),
            setGroupCollapsed: vi.fn(() => Promise.resolve({ ok: true })),
            listRepos: vi.fn(() => Promise.resolve({ ok: true, repos: [] })),
            createWorkspace: vi.fn((input: JsonObject) => {
                calls.push(`workspace-create:${JSON.stringify(input)}`);
                return Promise.resolve({ ok: true, workspace_id: REMOTE_NEW_WS });
            }),
            setPaneFontSize: vi.fn((input: { paneID: string; size: number | null }) => {
                calls.push(`font-size:${input.paneID}:${String(input.size)}`);
                return Promise.resolve({ ok: true });
            })
        },
        connect: vi.fn(() => {
            calls.push('connect');
        }),
        dispose: vi.fn(() => {
            calls.push('dispose');
        }),
        activateWorkspace: vi.fn((workspaceID: string, visible?: readonly string[]) => {
            calls.push(`activate:${workspaceID}:${(visible ?? []).join('+')}`);
        }),
        focusPane: vi.fn((workspaceID: string, paneID: string | null) => {
            store.getState().setFocusEcho(workspaceID, paneID);
            calls.push(`focus:${workspaceID}:${String(paneID)}`);
        }),
        reportVisiblePanes: vi.fn(),
        reportObservedFocus: vi.fn(),
        setDocumentVisible: vi.fn()
    };
    return { runtime: runtime as unknown as KelpiRuntime, calls };
}

interface Harness {
    readonly runtime: KelpiRuntime;
    readonly renderers: FakeRendererFactory;
    readonly hostStorage: ReturnType<typeof memoryStorage>;
    readonly remotes: Map<string, { entry: RemoteDaemonEntry; runtime: KelpiRuntime; calls: string[] }>;
    /** The fake phone window the app was rendered into (its software keyboard), unless `phone: false`. */
    readonly win: FakePhoneWindow | null;
    socket(): FakeWebSocket;
    sent(): Record<string, unknown>[];
    commands(): Record<string, unknown>[];
    lastOfType(type: string): Record<string, unknown> | undefined;
    /** Answer the last command of a given name, the way the daemon's async verbs do. */
    answer(command: string, reply: JsonObject): void;
}

/**
 * The phone opens on a ROOT (the Inbox) when nothing is remembered, so a test about the session
 * has to say where the phone was put down, the same way the audit's `emulatePhone` seeds it.
 * `landing: true` is the first-open case: nothing remembered, so the phone is on its Inbox.
 */
function setup(
    options: {
        phone?: boolean;
        snapshot?: boolean;
        storage?: Record<string, string>;
        landing?: boolean;
        everyPaneType?: boolean;
        state?: JsonObject;
        qrCamera?: QrCamera;
        remoteTabs?: boolean;
    } = {}
): Harness {
    const sockets = createFakeSocketFactory();
    const store = createKelpiStore();
    const runtime = createKelpiRuntime({
        url: 'ws://daemon.test/ws',
        token: 'tok',
        socketFactory: sockets.factory,
        store,
        notifications: null,
        tokenStorage: null,
        heartbeatIntervalMs: 0,
        backoff: { initialMs: 10, maxMs: 10, factor: 1, jitter: 0 }
    });
    const renderers = createFakeRendererFactory();
    const hostStorage = memoryStorage({
        ...(options.landing === true ? {} : { [PHONE_PLACE_KEY]: JSON.stringify({ host: 'origin', workspaceID: W1 }) }),
        ...(options.storage ?? {})
    });
    const remotes = new Map<string, { entry: RemoteDaemonEntry; runtime: KelpiRuntime; calls: string[] }>();
    const factory = (entry: RemoteDaemonEntry): KelpiRuntime => {
        const fake = fakeRemoteRuntime(entry.url, { tabs: options.remoteTabs === true });
        remotes.set(entry.url, { entry, ...fake });
        return fake.runtime;
    };

    const win = options.phone === false ? null : createFakePhoneWindow();
    render(
        <App
            runtime={runtime}
            createRenderer={renderers.factory}
            formFactorWindow={win ?? undefined}
            phoneHostStorage={hostStorage}
            phoneRuntimeFactory={factory}
            phoneQrCamera={options.qrCamera}
        />
    );

    if (options.snapshot !== false) {
        act(() => {
            completeHandshake(sockets.last(), {
                state: options.state ?? (options.everyPaneType === true ? everyPaneTypeState() : snapshotState())
            });
        });
    }

    const sent = (): Record<string, unknown>[] => sockets.last().messages();
    return {
        runtime,
        renderers,
        hostStorage,
        remotes,
        win,
        socket: () => sockets.last(),
        sent,
        commands: () =>
            sent()
                .filter((message) => message['type'] === 'command')
                .map((message) => message['payload'] as Record<string, unknown>),
        lastOfType: (type) => [...sent()].reverse().find((message) => message['type'] === type),
        answer(command, reply) {
            const message = [...sent()]
                .reverse()
                .find((entry) => entry['type'] === 'command' && (entry['payload'] as Record<string, unknown>)['command'] === command);
            if (message === undefined) throw new Error(`no ${command} command was sent`);
            act(() => {
                sockets.last().emit({ type: 'command-reply', id: message['id'] as string, reply });
            });
        }
    };
}

function tap(testID: string): void {
    fireEvent.click(screen.getByTestId(testID));
}

/** A New sheet picker's value, as its chip or field carries it (`create/parts.tsx`). */
function pickedValue(testID: string): string | null {
    return screen.getByTestId(testID).getAttribute('data-value');
}

/** The open picker's rows (`kit/PickerSheet.tsx`). */
function pickerRows(testID: string): HTMLElement[] {
    return within(screen.getByTestId(`${testID}-picker`)).getAllByRole('option');
}

/** A picker's choices, read off its rows, and the picker closed again. */
function pickerLabels(testID: string): string[] {
    tap(testID);
    const labels = pickerRows(testID).map((row) => row.getAttribute('data-label') ?? '');
    tap(`${testID}-picker-close`);
    return labels;
}

/**
 * Pick the way a person does: a tap on the chip or field, then on the row. The picker is a history
 * entry of its own, so this waits for the history to come back to the sheet's depth: a traversal
 * left in flight would land on whatever the test does next.
 */
async function pick(testID: string, value: string): Promise<void> {
    const depth = navHistoryDepth(window.history.state);
    tap(testID);
    const row = pickerRows(testID).find((option) => option.getAttribute('data-value') === value);
    if (row === undefined) throw new Error(`${testID}'s picker has no ${value}`);
    fireEvent.click(row);
    await waitFor(() => expect(navHistoryDepth(window.history.state)).toBe(depth));
}

/** The tray's answer buttons (its foot's Keys, device round 1, is not an answer). */
function trayAnswers(): HTMLElement[] {
    return within(screen.getByTestId('phone-tray'))
        .getAllByRole('button')
        .filter((button) => button.getAttribute('data-testid') !== 'phone-tray-keys');
}

/**
 * The engine's input, as the real engine's `open()` makes it: the fake renderer only builds one when
 * asked to focus itself on open, so a test that puts the caret on a terminal adds it.
 */
function engineTextarea(paneID: string): HTMLTextAreaElement {
    const host = paneHandle(paneID)?.root()?.querySelector('[data-terminal-host]');
    if (host === null || host === undefined) throw new Error(`no terminal host for ${paneID}`);
    const existing = host.querySelector('textarea');
    if (existing !== null) return existing;
    const area = document.createElement('textarea');
    area.setAttribute('aria-label', 'Terminal input');
    host.appendChild(area);
    return area;
}

function screenOf(): string | null {
    return screen.getByTestId('phone-shell').getAttribute('data-phone-screen');
}

/** The session's full grid, the way a person gets there: the toolbar's Panes, then Layout. */
function showLayout(): void {
    tap('phone-panes-button');
    tap('phone-panes-layout');
}

/** The Panes popover's + actions, the way a person gets there: Panes, then +. */
function panesActions(): void {
    tap('phone-panes-button');
    tap('phone-panes-more');
}

/** A root, the way a person gets there from a session: Back, then the bottom bar. */
function toRoot(root: 'inbox' | 'workspaces' = 'workspaces'): void {
    if (screen.queryByTestId('phone-back') !== null) tap('phone-back');
    tap(`phone-root-${root}`);
}

/** A workspace's session, from the Workspaces root. */
function openWorkspace(workspaceID: string): void {
    toRoot('workspaces');
    tap(`phone-workspace-row-${workspaceID}`);
}

/** The phone's Settings screen, from wherever the phone is. */
function openPhoneSettings(): void {
    if (screen.queryByTestId('phone-back') !== null) tap('phone-back');
    tap('phone-root-workspaces');
    tap('phone-workspaces-settings');
}

/**
 * How many history traversals jsdom has queued and not yet run. jsdom runs `history.go()` and
 * `back()` on its own clock, as two nested `setTimeout(0)` tasks before the popstate
 * (`SessionHistory.traverseByDelta`), and keeps each pending task's id in this set.
 */
function traversalsInFlight(): number {
    const queue = (window as unknown as { _sessionHistory?: { _historyTraversalQueue?: ReadonlySet<unknown> } })._sessionHistory?._historyTraversalQueue;
    if (queue === undefined) throw new Error("jsdom's history traversal queue is gone: settleHistory can no longer see a traversal land");
    return queue.size;
}

/**
 * A traversal of ours lands a task later; a person's next gesture comes after it, so a test's
 * must too. This waits for the traversal itself, not for a span of time. A fixed 10 ms (all this
 * used to be) loses the race on a loaded machine: an event loop stalled past it finds the 10 ms
 * and jsdom's FIRST hop both due, runs them in one pass, and the test reads the screen before the
 * second hop's popstate; a later back then lands on a traversal still in flight and is taken for
 * the person going back. So after the floor, it waits hop by hop until jsdom has nothing queued:
 * a `setTimeout(0)` of ours runs after every one queued before it, and React is flushed after
 * each, so the shell's own answer to a popstate (a `go()` of its own) is waited for too. The 10 ms
 * stays as a floor for the checks that something did NOT happen in the meantime.
 */
async function settleHistory(): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
    });
    for (let hops = 0; traversalsInFlight() > 0; hops += 1) {
        if (hops >= 100) throw new Error('a history traversal never landed');
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
    }
}

afterEach(async () => {
    cleanup();
    // What the Inbox heard and was asked for is page state: each test starts on a fresh page.
    resetAgentSignals();
    // The key bar choice is the phone's (`localStorage`, cleared per test); forget this page's copy too.
    resetPhoneKeyBarModeForTests();
    // A test that played a software keyboard (C7's published mode) leaves none behind.
    delete document.documentElement.dataset['keyboardViewport'];
    // Let a traversal the shell started land before the next test's shell is listening: one still
    // in flight would land on that shell, which would take it for the person going back.
    await settleHistory();
});

describe('toasts on a phone (the integration)', () => {
    const toast = (kind: 'agent-waiting' | 'agent-notification' | 'agent-error' | 'osc' | 'info', id: string) => ({
        id,
        kind,
        title: `${kind} title`,
        body: 'body',
        paneID: kind === 'info' ? null : PANE_A,
        workspaceID: kind === 'info' ? null : W1,
        createdAt: Date.now()
    });

    it('draws no agent toast on a phone, where the Inbox, the badge and Web Push say it, and lifts the rest above the bottom chrome', () => {
        const h = setup({ landing: true });
        act(() => {
            h.runtime.store.getState().pushToast(toast('agent-waiting', 'kelpi-a'));
            h.runtime.store.getState().pushToast(toast('agent-notification', 'kelpi-b'));
            h.runtime.store.getState().pushToast(toast('agent-error', 'kelpi-c'));
        });
        expect(screen.queryByTestId('toast-stack')).toBeNull();
        act(() => {
            h.runtime.store.getState().pushToast(toast('info', 'copied'));
            h.runtime.store.getState().pushToast(toast('osc', 'kelpi-osc'));
        });
        const stack = screen.getByTestId('toast-stack');
        expect(stack.getAttribute('data-placement')).toBe('phone');
        expect(within(stack).queryByTestId('toast-kelpi-a')).toBeNull();
        expect(within(stack).getByTestId('toast-copied')).toBeTruthy();
        expect(within(stack).getByTestId('toast-kelpi-osc')).toBeTruthy();
        // The chrome it sits above marks itself.
        expect(screen.getByTestId('phone-bottom-bar').hasAttribute('data-toast-floor')).toBe(true);
    });

    it('leaves a desktop window’s toasts as they were: every kind, in the corner', () => {
        const h = setup({ phone: false });
        act(() => {
            h.runtime.store.getState().pushToast(toast('agent-waiting', 'kelpi-a'));
        });
        const stack = screen.getByTestId('toast-stack');
        expect(stack.getAttribute('data-placement')).toBe('corner');
        expect(stack.className).toContain('bottom-8');
        expect(within(stack).getByTestId('toast-kelpi-a')).toBeTruthy();
    });
});

describe('the root split', () => {
    it('renders the desktop tree, and no phone shell, for a desktop window', () => {
        setup({ phone: false });
        expect(screen.queryByTestId('phone-shell')).toBeNull();
        expect(screen.getByTestId('top-bar')).toBeTruthy();
        expect(screen.getByTestId('sidebar')).toBeTruthy();
        expect(screen.getByTestId('status-footer')).toBeTruthy();
        expect(screen.getByTestId('pane-grid')).toBeTruthy();
    });

    it('renders the phone shell instead of the title bar, sidebar, grid and footer for a phone', () => {
        setup();
        const shell = screen.getByTestId('phone-shell');
        expect(shell.getAttribute('data-phone-screen')).toBe('session');
        expect(shell.getAttribute('data-phone-mode')).toBe('pane');
        expect(shell.getAttribute('data-phone-host')).toBe('origin');
        expect(screen.queryByTestId('top-bar')).toBeNull();
        expect(screen.queryByTestId('sidebar')).toBeNull();
        expect(screen.queryByTestId('status-footer')).toBeNull();
        expect(screen.queryByTestId('pane-grid')).toBeNull();
        // The shared overlays and the app root are still the same elements.
        expect(screen.getByTestId('kelpi-app')).toBeTruthy();
    });

    it('covers the content with the connection splash until the first snapshot lands', () => {
        setup({ snapshot: false });
        expect(screen.getByTestId('phone-shell')).toBeTruthy();
        expect(screen.getByTestId('connection-splash')).toBeTruthy();
        expect(screen.getByTestId('phone-switcher-pill-title').textContent).toBe('Kelpi');
    });

    it('offers to pair the phone again when its own Mac refuses the token (#507)', () => {
        const h = setup({ snapshot: false });
        act(() => {
            h.socket().open();
            h.socket().emit({
                type: 'rejected',
                code: 'unauthorized',
                reason: 'bad-token',
                message: "invalid or missing daemon token - open the client via 'kelpid url'",
                protocolVersion: 4
            });
            h.socket().serverClose(4003, 'bad-token');
        });

        const splash = screen.getByTestId('connection-splash');
        expect(splash.dataset['status']).toBe('rejected');
        expect(within(splash).getByTestId('phone-origin-pairing')).toBeTruthy();
        // A Home Screen app cannot open a link, so the splash does not send it to one.
        expect(splash.textContent).not.toContain('open this page from `kelpid url`');

        tap('phone-origin-pair-paste');
        expect(screen.getByTestId('phone-pair-sheet')).toBeTruthy();
        fireEvent.change(screen.getByTestId('phone-host-url'), { target: { value: 'https://elsewhere.example/?token=kd_x' } });
        fireEvent.submit(screen.getByTestId('phone-host-form'));
        expect(screen.getByTestId('phone-host-error').textContent).toContain('that link is for elsewhere.example');
    });
});

describe('the session: one pane at a time', () => {
    it('shows the focused pane alone, names it in the header and the workspace on the pill, and reports only it as visible', async () => {
        const h = setup();
        expect(screen.getByTestId(`pane-body-${PANE_A}`)).toBeTruthy();
        expect(screen.queryByTestId(`pane-body-${PANE_B}`)).toBeNull();
        // Words, not paths: an unnamed terminal is "Terminal", never its directory.
        expect(screen.getByTestId('phone-pane-title').textContent).toBe('Terminal');
        expect(screen.getByTestId('phone-pane-status').getAttribute('data-status-kind')).toBe('idle');
        const pill = screen.getByTestId('phone-switcher-pill');
        expect(pill.getAttribute('data-pane-id')).toBe(PANE_A);
        expect(screen.getByTestId('phone-switcher-pill-title').textContent).toBe('dev');
        expect(pill.getAttribute('aria-label')).toBe('dev. Switch workspace; swipe sideways for the previous or next; long press for its actions');
        // No group: the name alone, and no pane dots (panes are the Panes button's now).
        expect(screen.queryByTestId('phone-switcher-pill-group')).toBeNull();
        expect(screen.queryByTestId('phone-switcher-dots')).toBeNull();
        // The Panes button, between the pill and Next, with the workspace's pane count.
        const panes = screen.getByTestId('phone-panes-button');
        expect(panes.textContent).toBe('2');
        expect(panes.getAttribute('aria-label')).toBe('Panes in dev, 2');
        expect(panes.getAttribute('aria-expanded')).toBe('false');
        const toolbar = Array.from(screen.getByTestId('phone-session-toolbar').querySelectorAll('button')).map((button) => button.getAttribute('data-testid'));
        expect(toolbar).toEqual(['phone-back', 'phone-switcher-pill', 'phone-panes-button', 'phone-next']);
        // Device round 3: no view toggle. The header is the glyph, the name and ⋯, and the session
        // shows the terminal.
        expect(screen.queryByTestId('phone-session-views')).toBeNull();
        expect(within(screen.getByTestId('phone-header')).getAllByRole('button').map((button) => button.getAttribute('data-testid'))).toEqual(['phone-more']);
        expect(screen.getByTestId('phone-session').getAttribute('data-session-view')).toBe('terminal');
        await waitFor(() => {
            expect(h.lastOfType('visibility-report')).toMatchObject({ workspaceID: W1, visiblePaneIDs: [PANE_A] });
        });
    });

    it('switches panes by FOCUSING from the Panes popover, and never touches zoom', async () => {
        const h = setup();
        tap('phone-panes-button');
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-sheet')).toBe('panes');
        expect(screen.getByTestId('phone-panes-button').getAttribute('aria-expanded')).toBe('true');
        const panes = screen.getByTestId('phone-panes');
        expect(panes.getAttribute('role')).toBe('dialog');
        expect(within(panes).getByTestId('phone-panes-label').textContent).toBe('dev · 2 panes');
        // One tab: no pills, every pane in the grid, the one on screen the filled "Here" tile.
        expect(within(panes).queryByTestId('phone-panes-tabs')).toBeNull();
        expect(within(panes).getByTestId(`phone-pane-show-${PANE_A}`).getAttribute('data-shown')).toBe('true');
        expect(within(panes).getByTestId(`phone-pane-show-${PANE_A}-word`).textContent).toMatch(/^Here · idle( \S.*)?$/);
        expect(within(panes).getByTestId(`phone-pane-show-${PANE_B}`).getAttribute('data-shown')).toBe('false');
        expect(within(panes).getByTestId(`phone-pane-show-${PANE_B}-name`).textContent).toBe('Terminal');
        expect(modalPresenceCount()).toBeGreaterThan(0);

        tap(`phone-pane-show-${PANE_B}`);
        expect(screen.queryByTestId('phone-panes')).toBeNull();
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-sheet')).toBe('');
        expect(screen.getByTestId(`pane-body-${PANE_B}`)).toBeTruthy();
        expect(screen.queryByTestId(`pane-body-${PANE_A}`)).toBeNull();
        await waitFor(() => {
            expect(h.lastOfType('focus-report')).toMatchObject({ workspaceID: W1, paneID: PANE_B });
            expect(h.lastOfType('visibility-report')).toMatchObject({ workspaceID: W1, visiblePaneIDs: [PANE_B] });
        });
        expect(h.commands().some((command) => String(command['command']).includes('zoom'))).toBe(false);
        expect(h.runtime.store.getState().daemon.state.workspaces[0]?.zoomedPaneID ?? null).toBeNull();
    });

    it('steps to the next pane with a sideways swipe on the header, and bumps at the last one', async () => {
        const h = setup();
        const row = (): HTMLElement => screen.getByTestId('phone-header-row');
        fireEvent.touchStart(row(), { touches: [{ clientX: 300, clientY: 30 }] });
        fireEvent.touchMove(row(), { touches: [{ clientX: 240, clientY: 31 }] });
        // While the finger moves: where it would land, and its place in the workspace's order.
        expect(screen.getByTestId('phone-header-overlay-title').textContent).toBe('Terminal');
        expect(screen.getByTestId('phone-header-overlay-detail').textContent).toContain('2 of 2');
        fireEvent.touchEnd(row(), { changedTouches: [{ clientX: 200, clientY: 32 }] });
        expect(screen.getByTestId('phone-header-announce').textContent).toMatch(/^Terminal, 2 of 2, idle\b/);
        await waitFor(() => {
            expect(h.lastOfType('focus-report')).toMatchObject({ workspaceID: W1, paneID: PANE_B });
        });
        expect(screen.getByTestId(`pane-body-${PANE_B}`)).toBeTruthy();
        // B is the last pane: another left swipe steps nowhere and says so.
        fireEvent.touchStart(row(), { touches: [{ clientX: 300, clientY: 30 }] });
        fireEvent.touchEnd(row(), { changedTouches: [{ clientX: 200, clientY: 30 }] });
        expect(screen.getByTestId('phone-header-overlay').getAttribute('data-overlay-kind')).toBe('end');
        expect(screen.getByTestId('phone-header-overlay-title').textContent).toBe('Last');
        expect(screen.getByTestId(`pane-body-${PANE_B}`)).toBeTruthy();
        // No swipe in the layout grid: its header is Done's.
        showLayout();
        expect(screen.queryByTestId('phone-header-row')).toBeNull();
    });

    it('shows the group on the pill, and flips between workspaces in sidebar order with a sideways swipe on it (device round 1)', async () => {
        const state = groupedState();
        setup({ state });
        const order = sidebarWorkspaceOrder(state as never);
        const pill = (): HTMLElement => screen.getByTestId('phone-switcher-pill');
        expect(screen.getByTestId('phone-switcher-pill-group').textContent).toBe('Client');
        expect(screen.getByTestId('phone-switcher-pill-title').textContent).toBe('dev');
        expect(screen.getByTestId('phone-switcher-pill-color')).toBeTruthy();
        // Left is the next workspace in sidebar order, right the previous.
        const towards = order.indexOf(W2) > order.indexOf(W1) ? -1 : 1;
        fireEvent.touchStart(pill(), { touches: [{ clientX: 200, clientY: 800 }] });
        // While the finger moves: where it would land, and its place in the order.
        fireEvent.touchMove(pill(), { touches: [{ clientX: 200 + towards * 60, clientY: 802 }] });
        expect(screen.getByTestId('phone-pill-overlay-title').textContent).toContain('docs');
        expect(screen.getByTestId('phone-pill-overlay-detail').textContent).toContain(`${String(order.indexOf(W2) + 1)} of ${String(order.length)}`);
        fireEvent.touchEnd(pill(), { changedTouches: [{ clientX: 200 + towards * 120, clientY: 804 }] });
        fireEvent.click(pill());
        // A swipe is not a tap: no switcher.
        expect(screen.queryByTestId('phone-switcher')).toBeNull();
        expect(screen.getByTestId('phone-switcher-pill-title').textContent).toBe('docs');
        expect(screen.queryByTestId('phone-switcher-pill-group')).toBeNull();
        expect(screen.getByTestId('phone-pill-announce').textContent).toContain('docs');
        // The same way again is the end of the order: no wrap, the pill bumps and says so.
        fireEvent.touchStart(pill(), { touches: [{ clientX: 200, clientY: 800 }] });
        fireEvent.touchEnd(pill(), { changedTouches: [{ clientX: 200 + towards * 120, clientY: 800 }] });
        expect(screen.getByTestId('phone-pill-overlay-title').textContent).toBe(towards < 0 ? 'Last' : 'First');
        expect(screen.getByTestId('phone-switcher-pill-title').textContent).toBe('docs');
        // A short sideways wobble is still a tap.
        fireEvent.touchStart(pill(), { touches: [{ clientX: 200, clientY: 800 }] });
        fireEvent.touchEnd(pill(), { changedTouches: [{ clientX: 220, clientY: 800 }] });
        fireEvent.click(pill());
        expect(screen.getByTestId('phone-switcher')).toBeTruthy();
    });

    it('follows a focus the daemon moves (a split, the CLI, a notification)', () => {
        const h = setup();
        act(() => {
            const seq = h.runtime.store.getState().daemon.seq + 1;
            expect(h.runtime.store.getState().applyDelta(seq, [{ kind: 'focus-changed', workspaceID: W1, focusedPaneID: PANE_B, focusHistory: [PANE_B, PANE_A] }])).toBe(true);
        });
        expect(screen.getByTestId(`pane-body-${PANE_B}`)).toBeTruthy();
        expect(screen.queryByTestId(`pane-body-${PANE_A}`)).toBeNull();
    });

    it('does NOT open anything on an edge swipe: the edge is the phone’s back gesture', () => {
        setup();
        const content = screen.getByTestId('phone-content');
        fireEvent.touchStart(content, { touches: [{ clientX: 8, clientY: 300 }] });
        fireEvent.touchMove(content, { touches: [{ clientX: 120, clientY: 305 }] });
        fireEvent.touchEnd(content, { touches: [] });
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-sheet')).toBe('');
    });
});

describe('the switcher: every workspace, grouped, and the recent ones a tap away (device round 1)', () => {
    it('lists every workspace grouped as the sidebar groups them, marks the current one, and opens a row', () => {
        setup({ state: groupedState() });
        tap('phone-switcher-pill');
        const sheet = within(screen.getByTestId('phone-switcher'));
        // One host: no host section, the group with its colour, the current workspace marked.
        expect(sheet.queryByTestId('phone-switcher-host-summary-origin')).toBeNull();
        expect(sheet.getByTestId(`phone-switcher-group-color-${G1}`)).toBeTruthy();
        expect(sheet.getByTestId(`phone-switcher-workspace-${W1}`).getAttribute('data-current')).toBe('true');
        expect(sheet.getByTestId(`phone-switcher-workspace-${W2}`).getAttribute('data-current')).toBe('false');
        tap(`phone-switcher-workspace-${W2}`);
        expect(screen.queryByTestId('phone-switcher')).toBeNull();
        expect(screen.getByTestId('phone-switcher-pill-title').textContent).toBe('docs');
    });

    it('shares its group folds with the Workspaces root, and marks a folded group that holds the current workspace', () => {
        setup({ state: groupedState() });
        tap('phone-switcher-pill');
        tap(`phone-switcher-group-toggle-${G1}`);
        expect(screen.getByTestId(`phone-switcher-group-toggle-${G1}`).getAttribute('aria-expanded')).toBe('false');
        expect(screen.getByTestId(`phone-switcher-group-toggle-${G1}`).getAttribute('data-current')).toBe('true');
        expect(screen.queryByTestId(`phone-switcher-workspace-${W1}`)).toBeNull();
        tap('phone-switcher-close');
        toRoot('workspaces');
        expect(screen.getByTestId(`phone-workspaces-group-toggle-${G1}`).getAttribute('aria-expanded')).toBe('false');
        tap(`phone-workspaces-group-toggle-${G1}`);
        tap(`phone-workspace-row-${W2}`);
        tap('phone-switcher-pill');
        expect(screen.getByTestId(`phone-switcher-group-toggle-${G1}`).getAttribute('aria-expanded')).toBe('true');
    });

    it('offers the recent workspaces, newest first and the current one left out, and one tap goes back', () => {
        setup({ state: groupedState() });
        // The session on dev is remembered; open docs, and dev is one tap away from it.
        openWorkspace(W2);
        tap('phone-switcher-pill');
        const strip = screen.getByTestId('phone-switcher-recent');
        expect(within(strip).queryByTestId(`phone-switcher-recent-${W2}`)).toBeNull();
        expect(within(strip).getByTestId(`phone-switcher-recent-${W1}`).textContent).toContain('dev');
        tap(`phone-switcher-recent-${W1}`);
        expect(screen.queryByTestId('phone-switcher')).toBeNull();
        expect(screen.getByTestId('phone-switcher-pill-title').textContent).toBe('dev');
        tap('phone-switcher-pill');
        expect(within(screen.getByTestId('phone-switcher-recent')).getByTestId(`phone-switcher-recent-${W2}`)).toBeTruthy();
    });

    it('keeps the actions behind the Panes popover’s +: + Agent, + Terminal, + Tab and Services, with Layout beside it', () => {
        setup();
        tap('phone-panes-button');
        expect(screen.queryByTestId('phone-panes-actions')).toBeNull();
        expect(screen.getByTestId('phone-panes-layout').getAttribute('aria-label')).toBe('Show layout');
        tap('phone-panes-more');
        expect(screen.getByTestId('phone-panes-more').getAttribute('aria-expanded')).toBe('true');
        const actions = within(screen.getByTestId('phone-panes-actions'));
        // The origin's services can be read, so Services is there too.
        expect(actions.getAllByRole('button').map((button) => button.getAttribute('data-testid'))).toEqual([
            'phone-panes-new-agent',
            'phone-panes-new-terminal',
            'phone-panes-new-tab',
            'phone-panes-services'
        ]);
        tap('phone-panes-services');
        expect(screen.queryByTestId('phone-panes')).toBeNull();
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-sheet')).toBe('services');
    });

    it('keeps the workspace’s panes out of the switcher: the path, Recent, All workspaces and Search', () => {
        setup();
        tap('phone-switcher-pill');
        const sheet = screen.getByTestId('phone-switcher');
        expect(sheet.getAttribute('data-phone-sheet-detent')).toBe('medium');
        expect(within(sheet).getByTestId('phone-switcher-path').textContent).toContain('dev');
        expect(within(sheet).getByTestId('phone-switcher-workspaces')).toBeTruthy();
        expect(within(sheet).getByTestId('phone-switcher-search')).toBeTruthy();
        expect(within(sheet).getByRole('dialog').getAttribute('aria-label')).toBe('Switch workspace');
        for (const gone of ['phone-switcher-this-workspace', 'phone-pane-list', 'phone-switcher-more', `phone-pane-show-${PANE_A}`, `phone-pane-show-${PANE_B}`]) {
            expect(within(sheet).queryByTestId(gone)).toBeNull();
        }
    });

    it('marks the Panes button when ANOTHER pane here needs the person, never for the one on screen', async () => {
        onTestFinished(() => {
            resetPrompts();
            resetWaitingClock();
        });
        const h = setup();
        const waitOn = (paneID: string): void => {
            act(() => {
                const daemon = h.runtime.store.getState().daemon;
                const state = {
                    ...daemon.state,
                    workspaces: daemon.state.workspaces.map((workspace) => ({
                        ...workspace,
                        panes: workspace.panes.map((pane) => (pane.id === paneID ? { ...pane, status: 'waitingForInput' as const, agentKind: 'claude' as const } : pane))
                    }))
                };
                h.runtime.store.getState().applySnapshot(daemon.seq + 1, state as never);
            });
        };
        // The pane on screen asking is the header's and the dock's business, not the button's.
        waitOn(PANE_A);
        await waitFor(() => expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(true));
        h.answer('pane-capture', { ok: true, text: 'Run the tests?\n❯ 1. Yes\n  2. No', revision: 2 });
        await waitFor(() => expect(screen.getByTestId('phone-pane-status').getAttribute('data-status-kind')).toBe('permission'));
        expect(screen.getByTestId('phone-panes-button').getAttribute('data-needs-you')).toBe('false');
        expect(screen.queryByTestId('phone-panes-button-dot')).toBeNull();

        // Another pane here asking for a permission (the Inbox's Needs you) puts the dot on.
        waitOn(PANE_B);
        await waitFor(() => expect(h.commands().filter((command) => command['command'] === 'pane-capture' && command['target'] === PANE_B)).toHaveLength(1));
        h.answer('pane-capture', { ok: true, text: 'Run the build?\n❯ 1. Yes\n  2. No', revision: 3 });
        await waitFor(() => expect(screen.getByTestId('phone-panes-button').getAttribute('data-needs-you')).toBe('true'));
        expect(screen.getByTestId('phone-panes-button-dot')).toBeTruthy();
        expect(screen.getByTestId('phone-panes-button').getAttribute('aria-label')).toBe('Panes in dev, 2, 1 needs you');
        tap('phone-panes-button');
        expect(screen.getByTestId(`phone-pane-show-${PANE_B}`).getAttribute('data-status-kind')).toBe('permission');
        expect(screen.getByTestId(`phone-pane-show-${PANE_B}-word`).textContent).toBe('needs you');
        expect(screen.getByTestId(`phone-pane-show-${PANE_A}-word`).textContent).toBe('Here · needs you');
    });
});

describe('the layout grid (DESIGN.md D2)', () => {
    it('shows the workspace grid from the switcher’s Show layout, reports the layout’s visible set, and Done returns to one pane', async () => {
        const h = setup();
        showLayout();
        const shell = screen.getByTestId('phone-shell');
        expect(shell.getAttribute('data-phone-mode')).toBe('layout');
        expect(shell.getAttribute('data-phone-sheet')).toBe('');
        expect(screen.getByTestId('pane-grid')).toBeTruthy();
        expect(screen.getByTestId(`pane-body-${PANE_A}`)).toBeTruthy();
        expect(screen.getByTestId(`pane-body-${PANE_B}`)).toBeTruthy();
        expect(screen.getByTestId('phone-layout-header').textContent).toContain('2 panes');
        await waitFor(() => {
            expect(h.lastOfType('visibility-report')).toMatchObject({ workspaceID: W1, visiblePaneIDs: [PANE_A, PANE_B] });
        });
        tap('phone-layout-done');
        expect(shell.getAttribute('data-phone-mode')).toBe('pane');
        expect(screen.queryByTestId('pane-grid')).toBeNull();
    });

    it('is a history entry of its own: the back gesture leaves the grid for one pane, not the session', async () => {
        setup();
        await settleHistory();
        showLayout();
        await settleHistory();
        act(() => {
            window.history.back();
        });
        await settleHistory();
        expect(screenOf()).toBe('session');
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-mode')).toBe('pane');
    });

    it('is not remembered: a reopen lands on one pane', () => {
        setup();
        showLayout();
        cleanup();
        setup();
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-mode')).toBe('pane');
    });

    /*
     * B8 (issue #120) - Show layout and Done MOVE the shown pane's terminal between the two views;
     * they do not build another one.
     *
     * Owner, real Android phone, device round 10: "there is still garbage landing into the console
     * when swapping between single and multi pane view." Measured in the harness on the base
     * commit, with a split workspace: `data-terminal-resizes` read 3 in one pane, 0 with
     * `data-terminal-status="loading"` and no canvas 75 ms later, and 2 in the grid - a count that
     * can only fall by remounting. `phone/PhoneShell.tsx` mounts the body ONCE into a DOM node it
     * moves between the views; the rebuild keeps that exactly.
     */
    it('moves the shown pane’s terminal between the views instead of rebuilding it', () => {
        const h = setup();
        const alive = (): FakeRendererFactory['instances'] => h.renderers.instances.filter((instance) => !instance.disposed);
        const engine = alive()[0];
        expect(engine).toBeTruthy();
        const from = h.sent().length;
        /** The attach protocol for one pane (`connection/pty.ts`), in order, since the mark. */
        const attaches = (paneID: string): string[] =>
            h
                .sent()
                .slice(from)
                .filter((message) => message['paneID'] === paneID && (message['type'] === 'attach-pane' || message['type'] === 'detach-pane'))
                .map((message) => String(message['type']));

        showLayout();
        tap('phone-layout-done');

        // The engine the pane started with is the engine it ends with, and it was never disposed.
        expect(alive()).toEqual([engine]);
        // …and the daemon was never told to let the pane's stream go.
        expect(attaches(PANE_A)).toEqual([]);
        // The SIBLING is what comes and goes with the grid, which is the point of it.
        expect(attaches(PANE_B)).toEqual(['attach-pane', 'detach-pane']);
    });

    it('keeps the shown pane’s terminal node across the switch, in the grid’s cell and back', () => {
        setup();
        const node = (): Element | null => document.querySelector(`[data-pane-id="${PANE_A}"][data-terminal-status]`);
        const first = node();
        expect(first).not.toBeNull();
        expect(first?.closest('[data-testid="pane-grid"]')).toBeNull();

        showLayout();
        expect(node()).toBe(first);
        expect(first?.closest(`[data-testid="pane-body-${PANE_A}"]`)).not.toBeNull();
        expect(first?.closest('[data-testid="pane-grid"]')).not.toBeNull();

        tap('phone-layout-done');
        expect(node()).toBe(first);
        expect(first?.closest(`[data-testid="pane-body-${PANE_A}"]`)).not.toBeNull();
        expect(first?.closest('[data-testid="pane-grid"]')).toBeNull();
    });

    it('keeps the terminal mounted under a sheet and under the Settings screen', () => {
        const h = setup();
        const engine = h.renderers.last();
        tap('phone-switcher-pill');
        tap('phone-switcher-close');
        tap('phone-more');
        tap('phone-menu-settings');
        expect(screenOf()).toBe('settings');
        expect(engine.disposed).toBe(false);
        tap('phone-settings-back');
        expect(screenOf()).toBe('session');
        expect(h.renderers.last()).toBe(engine);
    });

    it('leaves the slot where it is when focus moves INSIDE the grid: the grid has a cell for every pane', () => {
        const h = setup();
        showLayout();
        const alive = (): FakeRendererFactory['instances'] => h.renderers.instances.filter((instance) => !instance.disposed);
        const engines = alive();
        expect(engines).toHaveLength(2);
        const from = h.sent().length;

        act(() => {
            const seq = h.runtime.store.getState().daemon.seq + 1;
            expect(
                h.runtime.store
                    .getState()
                    .applyDelta(seq, [{ kind: 'focus-changed', workspaceID: W1, focusedPaneID: PANE_B, focusHistory: [PANE_B, PANE_A] }])
            ).toBe(true);
        });

        expect(alive()).toEqual(engines);
        expect(
            h
                .sent()
                .slice(from)
                .filter((message) => message['type'] === 'attach-pane' || message['type'] === 'detach-pane')
        ).toEqual([]);
        expect(screen.getByTestId(`pane-body-${PANE_A}`)).toBeTruthy();
        expect(screen.getByTestId(`pane-body-${PANE_B}`)).toBeTruthy();
    });

    it('unmounts the body when the phone goes back to a root, and mounts one again on the way in', () => {
        const h = setup();
        const engine = h.renderers.last();
        // A root shows no pane at all (`phone/view.ts`), so there is nothing for the slot to hold.
        tap('phone-back');
        expect(screen.queryByTestId(`pane-body-${PANE_A}`)).toBeNull();
        expect(engine.disposed).toBe(true);

        openWorkspace(W1);
        expect(screen.getByTestId(`pane-body-${PANE_A}`)).toBeTruthy();
        expect(h.renderers.last()).not.toBe(engine);
        expect(h.renderers.last().disposed).toBe(false);
    });
});

/**
 * DESIGN.md §2.2, "One road": two roots, a pushed session, sheets over anything, and every level
 * one browser history entry, so the system's back gesture goes back one step.
 */
describe('navigation and history', () => {
    it('opens on the Inbox when nothing is remembered, with the bottom bar and no pane on screen', async () => {
        const h = setup({ landing: true });
        expect(screenOf()).toBe('inbox');
        expect(screen.getByTestId('phone-inbox')).toBeTruthy();
        expect(screen.getByTestId('phone-root-inbox').getAttribute('aria-current')).toBe('page');
        expect(screen.queryByTestId(`pane-body-${PANE_A}`)).toBeNull();
        expect(screen.queryByTestId('phone-header')).toBeNull();
        expect(screen.queryByTestId('phone-session-toolbar')).toBeNull();
        // Not an overlay: it registers no modal presence, so a live web pane is not parked by it.
        expect(modalPresenceCount()).toBe(0);
        await waitFor(() => {
            expect(h.lastOfType('visibility-report')).toMatchObject({ workspaceID: W1, visiblePaneIDs: [] });
        });
    });

    it('switches roots on the bottom bar without a history entry, and remembers the choice', () => {
        const h = setup({ landing: true });
        const depth = navHistoryDepth(window.history.state);
        tap('phone-root-workspaces');
        expect(screenOf()).toBe('workspaces');
        expect(navHistoryDepth(window.history.state)).toBe(depth);
        expect(h.hostStorage.map.get(PHONE_ROOT_KEY)).toBe('workspaces');
        cleanup();
        setup({ landing: true, storage: { [PHONE_ROOT_KEY]: 'workspaces' } });
        expect(screenOf()).toBe('workspaces');
    });

    it('pushes the session from a root as one history entry, and the back gesture returns to that root', async () => {
        setup({ landing: true });
        await settleHistory();
        tap('phone-root-workspaces');
        tap(`phone-workspace-row-${W1}`);
        expect(screenOf()).toBe('session');
        expect(navHistoryDepth(window.history.state)).toBe(1);
        expect(screen.getByTestId('phone-back').getAttribute('aria-label')).toBe('Back to Workspaces');

        tap('phone-switcher-pill');
        expect(navHistoryDepth(window.history.state)).toBe(2);
        // The system's back: the browser pops the sheet's entry, then the session's.
        act(() => {
            window.history.back();
        });
        await settleHistory();
        expect(screen.queryByTestId('phone-switcher')).toBeNull();
        expect(screenOf()).toBe('session');
        act(() => {
            window.history.back();
        });
        await settleHistory();
        expect(screenOf()).toBe('workspaces');
    });

    it('makes the Panes popover one history entry: the back gesture, the scrim, Escape, the button and the toolbar’s Back each close it alone', async () => {
        setup();
        await settleHistory();
        const open = (): void => {
            tap('phone-panes-button');
            expect(screen.getByTestId('phone-panes')).toBeTruthy();
            expect(navHistoryDepth(window.history.state)).toBe(2);
        };
        const closedToSession = async (): Promise<void> => {
            await settleHistory();
            expect(screen.queryByTestId('phone-panes')).toBeNull();
            expect(screenOf()).toBe('session');
            expect(navHistoryDepth(window.history.state)).toBe(1);
        };
        open();
        act(() => {
            window.history.back();
        });
        await closedToSession();
        open();
        fireEvent.click(screen.getByTestId('phone-panes-scrim'));
        await closedToSession();
        open();
        fireEvent.keyDown(screen.getByTestId('phone-panes'), { key: 'Escape' });
        await closedToSession();
        open();
        tap('phone-panes-button');
        await closedToSession();
        // The toolbar is outside the scrim, so its Back is in reach, and it is one step back.
        open();
        tap('phone-back');
        await closedToSession();
    });

    it('closes a sheet from the UI by taking its entry back, and only its entry', async () => {
        setup();
        await settleHistory();
        tap('phone-switcher-pill');
        expect(navHistoryDepth(window.history.state)).toBe(2);
        fireEvent.click(screen.getByTestId('phone-switcher-scrim'));
        await settleHistory();
        expect(screenOf()).toBe('session');
        expect(navHistoryDepth(window.history.state)).toBe(1);
        tap('phone-switcher-pill');
        fireEvent.keyDown(screen.getByTestId('phone-switcher-panel'), { key: 'Escape' });
        await settleHistory();
        expect(screenOf()).toBe('session');
        expect(navHistoryDepth(window.history.state)).toBe(1);
    });

    it('restores a session over its root, so Back from a restored session goes to the list, not out of the app', async () => {
        setup({ storage: { [PHONE_ROOT_KEY]: 'workspaces' } });
        await settleHistory();
        expect(screenOf()).toBe('session');
        expect(navHistoryDepth(window.history.state)).toBe(1);
        tap('phone-back');
        expect(screenOf()).toBe('workspaces');
    });

    it('pushes Settings from the Workspaces header, and Back returns there', () => {
        setup({ landing: true });
        tap('phone-root-workspaces');
        tap('phone-workspaces-settings');
        expect(screenOf()).toBe('settings');
        expect(screen.getByTestId('phone-settings-back').getAttribute('aria-label')).toBe('Back to Workspaces');
        tap('phone-settings-back');
        expect(screenOf()).toBe('workspaces');
    });

    it('lands a push notification’s pane on its session with the Inbox beneath it', async () => {
        window.location.hash = `#kelpi-open=origin/${W1}/${PANE_B}`;
        const h = setup({ landing: true, storage: { [PHONE_ROOT_KEY]: 'workspaces' } });
        await waitFor(() => {
            expect(screenOf()).toBe('session');
        });
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-root')).toBe('inbox');
        await waitFor(() => {
            expect(h.sent().some((message) => message['type'] === 'focus-report' && message['paneID'] === PANE_B)).toBe(true);
        });
        expect(screen.getByTestId(`pane-body-${PANE_B}`)).toBeTruthy();
        // The fragment is read once and taken off the address.
        expect(window.location.hash).toBe('');
        tap('phone-back');
        expect(screenOf()).toBe('inbox');
    });
});

describe('Next', () => {
    /** Re-snapshot the origin with these panes waiting, as agents. */
    function waitOn(h: Harness, paneIDs: readonly string[]): void {
        act(() => {
            const daemon = h.runtime.store.getState().daemon;
            const state = {
                ...daemon.state,
                workspaces: daemon.state.workspaces.map((workspace) => ({
                    ...workspace,
                    panes: workspace.panes.map((pane) =>
                        paneIDs.includes(pane.id) ? { ...pane, status: 'waitingForInput' as const, agentKind: 'claude' as const } : { ...pane, status: 'idle' as const }
                    )
                }))
            };
            h.runtime.store.getState().applySnapshot(daemon.seq + 1, state as never);
        });
    }

    afterEach(() => {
        resetPrompts();
        resetWaitingClock();
    });

    it('counts the OTHER waiting panes, and goes straight to the next one', async () => {
        const h = setup({ state: groupedState() });
        waitOn(h, [PANE_A, PANE_W2]);
        const next = screen.getByTestId('phone-next');
        expect(next.getAttribute('data-next-count')).toBe('1');
        expect(next.textContent).toContain('Next 1');
        tap('phone-next');
        expect(screenOf()).toBe('session');
        await waitFor(() => {
            expect(h.lastOfType('focus-report')).toMatchObject({ workspaceID: W2, paneID: PANE_W2 });
        });
    });

    it('turns into Inbox when nothing else waits, and goes there', () => {
        const h = setup();
        waitOn(h, [PANE_A]);
        const next = screen.getByTestId('phone-next');
        expect(next.getAttribute('data-next-count')).toBe('0');
        expect(next.textContent).toContain('Inbox');
        tap('phone-next');
        expect(screenOf()).toBe('inbox');
    });
});

describe('New workspace', () => {
    /** The bottom bar's New, then Workspace: the way to one today. */
    function openSheet(): void {
        if (screen.queryByTestId('phone-back') !== null) tap('phone-back');
        tap('phone-new');
        tap('phone-create-kind-workspace');
    }

    function created(h: Harness): Record<string, unknown> | undefined {
        return h.commands().find((command) => command['command'] === 'workspace-create');
    }

    function submit(): void {
        fireEvent.submit(screen.getByTestId('phone-new-workspace-form'));
    }

    /** The registry reply resolves a promise, so the sheet re-renders a tick after it lands. */
    async function answerRegistry(h: Harness): Promise<HTMLElement> {
        h.answer('repo-registry', REGISTRY_REPLY);
        return waitFor(() => screen.getByTestId('phone-new-workspace-repo'));
    }

    it('creates by name on the origin, switches to it and closes', async () => {
        const h = setup();
        openSheet();
        const create = screen.getByTestId('phone-new-workspace-create') as HTMLButtonElement;
        expect(create.disabled).toBe(true);
        fireEvent.change(screen.getByTestId('phone-new-workspace-name'), { target: { value: 'api' } });
        expect(create.disabled).toBe(false);
        submit();
        expect(created(h)).toMatchObject({ name: 'api', group_defaults: false, focus: true });
        expect(created(h)).not.toHaveProperty('group');
        expect(created(h)).not.toHaveProperty('parent');
        expect(screen.getByTestId('phone-new-workspace-create').textContent).toBe('Creating…');
        h.answer('workspace-create', { ok: true, workspace_id: W1 });
        await waitFor(() => {
            expect(screen.queryByTestId('phone-create-sheet')).toBeNull();
        });
        expect(screenOf()).toBe('session');
    });

    it('keeps the sheet open with the host’s refusal', async () => {
        const h = setup();
        openSheet();
        fireEvent.change(screen.getByTestId('phone-new-workspace-name'), { target: { value: 'api' } });
        submit();
        h.answer('workspace-create', { ok: false, error: 'a workspace named api already exists' });
        expect((await screen.findByTestId('phone-new-workspace-error')).textContent).toBe('a workspace named api already exists');
        expect((screen.getByTestId('phone-new-workspace-create') as HTMLButtonElement).disabled).toBe(false);
        fireEvent.change(screen.getByTestId('phone-new-workspace-name'), { target: { value: 'api2' } });
        expect(screen.queryByTestId('phone-new-workspace-error')).toBeNull();
    });

    it('opens in the last workspace’s group, with the group’s repository and worktree switch, and the names following', async () => {
        const h = setup({ state: groupedState() });
        openSheet();
        expect(pickedValue('phone-new-workspace-placement')).toBe(`group:${G1}`);
        expect(pickerLabels('phone-new-workspace-placement')).toEqual(['No group', 'Client', 'docs', 'dev (Client)']);
        await answerRegistry(h);
        // The group's defaults land a render after the registry does; under load that is a while.
        await waitFor(() => {
            expect(pickedValue('phone-new-workspace-repo')).toBe(R1);
        });
        expect((screen.getByTestId('phone-new-workspace-worktree') as HTMLInputElement).checked).toBe(true);
        expect((screen.getByTestId('phone-new-workspace-update-main') as HTMLInputElement).checked).toBe(true);

        fireEvent.change(screen.getByTestId('phone-new-workspace-name'), { target: { value: 'Fix Login' } });
        expect((screen.getByTestId('phone-new-workspace-worktree-name') as HTMLInputElement).value).toBe('fix-login');
        expect((screen.getByTestId('phone-new-workspace-branch') as HTMLInputElement).value).toBe('fix-login');
        fireEvent.change(screen.getByTestId('phone-new-workspace-branch'), { target: { value: 'ben/fix-login' } });
        expect(screen.getByTestId('phone-new-workspace-preview').textContent).toContain('/Users/test/worktrees/fix-login');
        submit();
        expect(created(h)).toMatchObject({
            name: 'Fix Login',
            group: G1,
            repo: '/Users/test/app',
            worktree: 'fix-login',
            branch: 'ben/fix-login',
            update_main: true,
            group_defaults: false
        });
    });

    it('nests under a workspace with no group of its own, and takes the parent group’s defaults', async () => {
        const h = setup({ state: groupedState() });
        openSheet();
        await answerRegistry(h);
        await pick('phone-new-workspace-placement', `parent:${W2}`);
        expect(pickedValue('phone-new-workspace-repo')).toBe('');
        expect(screen.queryByTestId('phone-new-workspace-worktree')).toBeNull();
        await pick('phone-new-workspace-placement', `parent:${W1}`);
        expect(pickedValue('phone-new-workspace-repo')).toBe(R1);
        fireEvent.change(screen.getByTestId('phone-new-workspace-name'), { target: { value: 'child' } });
        submit();
        expect(created(h)).toMatchObject({ name: 'child', parent: W1, worktree: 'child' });
        expect(created(h)).not.toHaveProperty('group');
    });

    it('starts in a chosen repository without a worktree, and associates it once the workspace exists', async () => {
        const h = setup({ state: groupedState() });
        openSheet();
        await answerRegistry(h);
        await pick('phone-new-workspace-placement', 'top');
        await pick('phone-new-workspace-repo', R1);
        expect((screen.getByTestId('phone-new-workspace-worktree') as HTMLInputElement).checked).toBe(false);
        expect(screen.queryByTestId('phone-new-workspace-worktree-fields')).toBeNull();
        fireEvent.change(screen.getByTestId('phone-new-workspace-name'), { target: { value: 'notes' } });
        submit();
        expect(created(h)).toMatchObject({ name: 'notes', path: '/Users/test/app' });
        expect(created(h)).not.toHaveProperty('worktree');
        h.answer('workspace-create', { ok: true, workspace_id: W2 });
        await waitFor(() => {
            expect(h.commands().find((command) => command['command'] === 'add-repo-association')).toMatchObject({
                workspace_id: W2,
                path: '/Users/test/app'
            });
        });
    });

    it('creates on the remote host the phone was last in, without moving that host’s own window, and shows it', async () => {
        const h = setup({
            storage: {
                [PHONE_HOSTS_KEY]: JSON.stringify([{ id: 'h1', name: 'studio', url: PAIRING_URL }]),
                [PHONE_PLACE_KEY]: JSON.stringify({ host: 'phone:h1', workspaceID: REMOTE_WS })
            }
        });
        openSheet();
        expect(screen.getByTestId('phone-new-workspace-host').textContent).toBe('On studio');
        expect(pickerLabels('phone-new-workspace-placement')).toEqual(['No group', 'remote-ws']);
        fireEvent.change(screen.getByTestId('phone-new-workspace-name'), { target: { value: 'remote-api' } });
        submit();
        await waitFor(() => {
            expect(screen.queryByTestId('phone-create-sheet')).toBeNull();
        });
        const calls = h.remotes.get(PAIRING_URL)?.calls ?? [];
        const create = calls.find((call) => call.startsWith('workspace-create:'));
        expect(JSON.parse(create?.slice('workspace-create:'.length) ?? '{}')).toEqual({ name: 'remote-api', groupDefaults: false, focus: false });
        expect(created(h)).toBeUndefined();
        expect(JSON.parse(h.hostStorage.map.get(PHONE_PLACE_KEY) ?? '{}')).toMatchObject({ host: 'phone:h1', workspaceID: REMOTE_NEW_WS });
    });

    /*
     * shell-ui.md §10.1's Agent row is the desktop sheet's: the phone's sheet has none, and the
     * `new-workspace-agent` default is NOT applied on its behalf (owner decision, phase 1).
     */
    it('starts no agent, whatever new-workspace-agent says', () => {
        const h = setup();
        act(() => {
            h.socket().emit({
                type: 'settings-changed',
                settings: {
                    ...DEFAULT_WS_SETTINGS,
                    general: { ...DEFAULT_WS_SETTINGS.general, newWorkspaceAgent: 'claude', newWorkspaceSendPrompt: true }
                }
            } as never);
        });
        expect(h.runtime.store.getState().settings.agentStart).toBe(true);
        openSheet();
        expect(screen.queryByTestId('new-workspace-agent')).toBeNull();
        fireEvent.change(screen.getByTestId('phone-new-workspace-name'), { target: { value: 'api' } });
        submit();
        const create = created(h);
        expect(create?.['name']).toBe('api');
        expect(Object.keys(create ?? {}).filter((key) => /agent|prompt/.test(key))).toEqual([]);
    });
});

describe('new panes', () => {
    it('opens a terminal from the Panes popover’s + Terminal in the workspace on screen', () => {
        const h = setup();
        panesActions();
        tap('phone-panes-new-terminal');
        expect(screen.queryByTestId('phone-panes')).toBeNull();
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-sheet')).toBe('');
        expect(h.commands().find((command) => command['command'] === 'pane-create')).toMatchObject({ workspace: W1, focus: true });
    });

    it('starts an agent from + Agent in a new tab of this workspace, but types nothing until the phone has had the pane (the spawn gate)', async () => {
        const h = setup();
        panesActions();
        tap('phone-panes-new-agent');
        // New takes the popover's place.
        expect(screen.queryByTestId('phone-panes')).toBeNull();
        expect(screen.getByTestId('phone-create-sheet')).toBeTruthy();
        expect(screen.getByTestId('phone-create-where-chip').textContent).toContain('this workspace');
        fireEvent.change(screen.getByTestId('phone-create-prompt'), { target: { value: 'Explain the failing test' } });
        tap('phone-create-start');
        expect(h.commands().find((command) => command['command'] === 'workspace-tab-new')).toMatchObject({ workspace_id: W1, kind: 'terminal' });
        h.answer('workspace-tab-new', { ok: true, workspace_id: W1, pane_id: PANE_B });
        await waitFor(() => {
            expect(screen.queryByTestId('phone-create-sheet')).toBeNull();
        });
        expect(screenOf()).toBe('session');
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(h.commands().some((command) => command['command'] === 'pane-send' || command['command'] === 'pane-capture')).toBe(false);
    });

    it('opens a terminal from the bottom bar’s New, in the last workspace, and shows its session', () => {
        const h = setup({ landing: true });
        tap('phone-new');
        tap('phone-create-kind-terminal');
        expect(screen.getByTestId('phone-create-terminal').textContent).toContain('dev');
        tap('phone-create-open-terminal');
        expect(screenOf()).toBe('session');
        expect(h.commands().find((command) => command['command'] === 'pane-create')).toMatchObject({ workspace: W1, focus: true });
    });

    it('opens the other kinds in the workspace on screen from New’s Terminal', () => {
        const h = setup();
        panesActions();
        tap('phone-panes-new-agent');
        tap('phone-create-kind-terminal');
        tap('phone-create-pane-scratchpad');
        expect(screen.queryByTestId('phone-create-sheet')).toBeNull();
        expect(screenOf()).toBe('session');
        expect(h.commands().find((command) => command['command'] === 'create-scratchpad')).toMatchObject({ workspace_id: W1 });
    });
});

/**
 * Search and New open with the keyboard: iOS raises it only for a focus that happens inside the
 * user's own tap, so the field must be focused before the click that opened the sheet has finished
 * bubbling. jsdom has no keyboard; a listener on the document runs after React's own (on the
 * root) and reads where the caret is at that moment.
 */
describe('Search and New', () => {
    function focusedInTheTap(testID: string): string | null {
        let focused: string | null = null;
        const record = (): void => {
            focused = (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') ?? null;
        };
        document.addEventListener('click', record);
        try {
            act(() => {
                screen.getByTestId(testID).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            });
        } finally {
            document.removeEventListener('click', record);
        }
        return focused;
    }

    it('focuses Search’s field inside the tap that opens it, from the bottom bar and from the switcher', () => {
        setup({ landing: true });
        expect(focusedInTheTap('phone-search')).toBe('phone-search-field');
        tap('phone-search-cancel');
        tap('phone-root-workspaces');
        tap(`phone-workspace-row-${W1}`);
        tap('phone-switcher-pill');
        expect(focusedInTheTap('phone-switcher-search')).toBe('phone-search-field');
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-sheet')).toBe('search');
    });

    it('focuses New’s prompt inside the tap that opens it', () => {
        setup({ landing: true });
        expect(focusedInTheTap('phone-new')).toBe('phone-create-prompt');
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-sheet')).toBe('new');
    });

    describe('New’s pickers: a sheet of the app’s own over New (device round 3)', () => {
        const depth = (): number => navHistoryDepth(window.history.state);
        const shellSays = (attribute: string): string | null => screen.getByTestId('phone-shell').getAttribute(attribute);
        // A traversal a test before this block left behind lands on nobody, not on this block's shell.
        beforeEach(async () => {
            await new Promise((resolve) => setTimeout(resolve, 30));
        });

        it('is a history entry of its own: the back gesture closes the picker and leaves New open, and the next one closes New', async () => {
            setup({ landing: true });
            await waitFor(() => expect(depth()).toBe(0));
            tap('phone-new');
            await waitFor(() => expect(depth()).toBe(1));
            const chip = screen.getByTestId('phone-create-agent-kind');
            expect(chip.getAttribute('aria-haspopup')).toBe('dialog');
            expect(chip.getAttribute('aria-expanded')).toBe('false');
            tap('phone-create-agent-kind');
            expect(screen.getByTestId('phone-create-agent-kind-picker')).toBeTruthy();
            expect(chip.getAttribute('aria-expanded')).toBe('true');
            expect(shellSays('data-phone-sheet')).toBe('new');
            expect(shellSays('data-phone-picker')).toBe('true');
            await waitFor(() => expect(depth()).toBe(2));

            act(() => {
                window.history.back();
            });
            await waitFor(() => expect(screen.queryByTestId('phone-create-agent-kind-picker')).toBeNull());
            expect(screen.getByTestId('phone-create-sheet')).toBeTruthy();
            expect(shellSays('data-phone-sheet')).toBe('new');
            expect(shellSays('data-phone-picker')).toBe('false');
            expect(depth()).toBe(1);

            act(() => {
                window.history.back();
            });
            await waitFor(() => expect(screen.queryByTestId('phone-create-sheet')).toBeNull());
            expect(screenOf()).toBe('inbox');
            await waitFor(() => expect(depth()).toBe(0));
        });

        it('picks on a row’s tap, closes only the picker and takes only its entry back, with focus on the chip', async () => {
            setup({ landing: true });
            await waitFor(() => expect(depth()).toBe(0));
            tap('phone-new');
            tap('phone-create-agent-kind');
            await waitFor(() => expect(depth()).toBe(2));
            const codex = pickerRows('phone-create-agent-kind').find((row) => row.getAttribute('data-value') === 'codex');
            fireEvent.click(codex as HTMLElement);
            expect(screen.queryByTestId('phone-create-agent-kind-picker')).toBeNull();
            expect(screen.getByTestId('phone-create-agent-kind-value').textContent).toBe('Codex');
            expect(document.activeElement).toBe(screen.getByTestId('phone-create-agent-kind'));
            await waitFor(() => expect(depth()).toBe(1));
            expect(screen.getByTestId('phone-create-sheet')).toBeTruthy();
            // The prompt kept the draft and New kept its place: nothing else moved.
            expect(shellSays('data-phone-sheet')).toBe('new');
        });

        it('closes on Escape and its scrim the same way, and Cancel on New afterwards closes New', async () => {
            setup({ landing: true });
            await waitFor(() => expect(depth()).toBe(0));
            tap('phone-new');
            tap('phone-create-agent-kind');
            await waitFor(() => expect(depth()).toBe(2));
            fireEvent.keyDown(screen.getByTestId('phone-create-agent-kind-picker-panel'), { key: 'Escape' });
            expect(screen.queryByTestId('phone-create-agent-kind-picker')).toBeNull();
            expect(screen.getByTestId('phone-create-sheet')).toBeTruthy();
            await waitFor(() => expect(depth()).toBe(1));
            tap('phone-create-agent-kind');
            await waitFor(() => expect(depth()).toBe(2));
            tap('phone-create-agent-kind-picker-scrim');
            expect(screen.getByTestId('phone-create-sheet')).toBeTruthy();
            await waitFor(() => expect(depth()).toBe(1));
            tap('phone-create-cancel');
            await waitFor(() => expect(depth()).toBe(0));
            expect(screenOf()).toBe('inbox');
        });
    });

    it('runs Search’s "New agent here" into New, on Agent, in this workspace', () => {
        setup();
        tap('phone-switcher-pill');
        tap('phone-switcher-search');
        fireEvent.change(screen.getByTestId('phone-search-field'), { target: { value: 'agent here' } });
        fireEvent.keyDown(screen.getByTestId('phone-search-field'), { key: 'Enter' });
        expect(screen.queryByTestId('phone-search-sheet')).toBeNull();
        expect(screen.getByTestId('phone-create-where-chip').textContent).toBe('inthis workspace');
        expect(document.activeElement).toBe(screen.getByTestId('phone-create-prompt'));
    });

    it('runs Search’s Close pane only on the second choice, and its Show layout from a session', () => {
        const h = setup();
        tap('phone-back');
        tap('phone-root-workspaces');
        tap(`phone-workspace-row-${W1}`);
        tap('phone-switcher-pill');
        tap('phone-switcher-search');
        fireEvent.change(screen.getByTestId('phone-search-field'), { target: { value: 'close pane' } });
        fireEvent.keyDown(screen.getByTestId('phone-search-field'), { key: 'Enter' });
        expect(h.commands().some((command) => command['command'] === 'pane-close')).toBe(false);
        fireEvent.keyDown(screen.getByTestId('phone-search-field'), { key: 'Enter' });
        expect(h.commands().find((command) => command['command'] === 'pane-close')).toBeTruthy();
        tap('phone-switcher-pill');
        tap('phone-switcher-search');
        fireEvent.change(screen.getByTestId('phone-search-field'), { target: { value: 'show layout' } });
        fireEvent.keyDown(screen.getByTestId('phone-search-field'), { key: 'Enter' });
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-mode')).toBe('layout');
    });

    it('remembers the places the phone opens, and lists them when Search opens empty', () => {
        const h = setup({ state: groupedState() });
        openWorkspace(W2);
        tap('phone-back');
        tap('phone-search');
        const recent = within(screen.getByTestId('phone-search-section-recent'));
        expect(recent.getByText('docs')).toBeTruthy();
        expect(JSON.parse(h.hostStorage.map.get('kelpi.phone.recent') ?? '[]')).toEqual(
            expect.arrayContaining([expect.objectContaining({ host: 'origin', workspaceID: W2, workspaceName: 'docs' })])
        );
    });
});

describe('the pane’s actions', () => {
    it('lists the phone’s verbs, and routes each to the same daemon command', () => {
        const h = setup();
        tap('phone-more');
        const menu = screen.getByTestId('phone-menu');
        expect(menu.getAttribute('data-phone-sheet-detent')).toBe('fit');
        const ids = within(menu)
            .getAllByRole('button')
            .map((button) => button.getAttribute('data-testid'))
            .filter((id) => id !== null && id.startsWith('phone-menu-') && id !== 'phone-menu-close');
        // Sync input and the command palette are the desktop's; the palette stays a chord away.
        // Reading the pane comes first (device round 3: Find, Copy and Select left the header).
        expect(ids).toEqual([
            'phone-menu-find',
            'phone-menu-copy-output',
            'phone-menu-select-text',
            'phone-menu-rename-pane',
            'phone-menu-new-pane',
            'phone-menu-new-tab',
            'phone-menu-services',
            'phone-menu-settings',
            'phone-menu-close-pane',
            'phone-menu-delete-workspace'
        ]);
        // The fixture's one workspace is the host's last: Delete is there, greyed, and says why.
        expect((screen.getByTestId('phone-menu-delete-workspace') as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByTestId('phone-menu-delete-workspace-detail').textContent).toBe('The last workspace on this Mac can’t be deleted');
        tap('phone-menu-new-pane');
        expect(screen.queryByTestId('phone-menu')).toBeNull();
        expect(h.commands().some((command) => command['command'] === 'pane-create')).toBe(true);

        tap('phone-more');
        tap('phone-menu-close-pane');
        expect(h.commands().some((command) => command['command'] === 'pane-close' && command['pane_id'] === PANE_A)).toBe(true);
    });

    it('offers Take size control only while another client owns the PTY (#166)', () => {
        const h = setup();
        tap('phone-more');
        expect(screen.queryByTestId('phone-menu-take-size-control')).toBeNull();
        tap('phone-menu-close');

        act(() => {
            h.socket().emit({ type: 'size-control', ownerClientID: 'another-window' });
        });
        tap('phone-more');
        tap('phone-menu-take-size-control');
        expect(h.lastOfType('take-size-control')).toEqual({ type: 'take-size-control' });

        act(() => {
            h.socket().emit({ type: 'size-control', ownerClientID: 'client-1' });
        });
        tap('phone-more');
        expect(screen.queryByTestId('phone-menu-take-size-control')).toBeNull();
    });

    it('counts the hidden cells on the Take size control row (#178)', () => {
        const h = setup();
        act(() => {
            h.socket().emit({ type: 'size-control', ownerClientID: 'another-window' });
        });
        tap('phone-more');
        expect(screen.getByTestId('phone-menu-take-size-control').textContent).not.toContain('hidden');
        tap('phone-menu-close');

        const clipped: TerminalPaneHandle = {
            selection: () => '',
            write: () => undefined,
            root: () => null,
            dispatchKey: () => false,
            pasteText: () => false,
            showKeyboard: () => undefined,
            hideKeyboard: () => undefined,
            cellHeight: () => 0,
            focusedOnScreen: () => false,
            mirrorClip: () => ({ cols: 36, rows: 2 })
        };
        let release = (): void => undefined;
        act(() => {
            release = registerTerminalPane('clipped-pane', clipped);
        });
        try {
            tap('phone-more');
            expect(screen.getByTestId('phone-menu-take-size-control').textContent).toContain('36 columns and 2 rows hidden');
        } finally {
            act(() => {
                release();
            });
        }
    });

    it('renames through a prompt that shows the current name', () => {
        const h = setup();
        tap('phone-more');
        tap('phone-menu-rename-pane');
        const field = screen.getByTestId('phone-prompt-field') as HTMLInputElement;
        fireEvent.change(field, { target: { value: 'build' } });
        fireEvent.submit(screen.getByTestId('phone-prompt-submit').closest('form') as HTMLFormElement);
        expect(screen.queryByTestId('phone-prompt')).toBeNull();
        expect(h.commands().some((command) => command['command'] === 'pane-name' && command['name'] === 'build')).toBe(true);
    });

    it('pushes the phone’s Settings, whose All settings is the desktop Settings as the phone sheet', () => {
        setup();
        tap('phone-more');
        tap('phone-menu-settings');
        expect(screenOf()).toBe('settings');
        expect(screen.getByTestId('phone-settings-back').textContent).toContain('Terminal');
        tap('phone-settings-all');
        expect(screen.getByTestId('settings-window').getAttribute('data-phone-sheet')).toBe('true');
    });
});

describe('hosts', () => {
    function addStudio(h: Harness): void {
        openPhoneSettings();
        tap('phone-settings-paste');
        fireEvent.change(screen.getByTestId('phone-host-url'), { target: { value: PAIRING_URL } });
        fireEvent.submit(screen.getByTestId('phone-host-form'));
        expect(h.remotes.has(PAIRING_URL)).toBe(true);
        tap('phone-settings-back');
    }

    it('refuses a line that is not a URL, in place', () => {
        setup();
        openPhoneSettings();
        tap('phone-settings-paste');
        fireEvent.change(screen.getByTestId('phone-host-url'), { target: { value: 'studio' } });
        fireEvent.submit(screen.getByTestId('phone-host-form'));
        expect(screen.getByTestId('phone-host-error').textContent).toBe('that is not a URL');
        expect(screen.getByTestId('phone-host-sheet')).toBeTruthy();
    });

    it('adds a host from a pasted pairing URL, dials it, names it after the machine, and remembers it', () => {
        const h = setup();
        addStudio(h);
        tap('phone-workspaces-settings');
        const row = screen.getByTestId(/^phone-host-phone:/);
        expect(row.getAttribute('data-host-kind')).toBe('phone');
        expect(within(row).getByText('studio')).toBeTruthy();
        expect(row.getAttribute('data-status')).toBe('connected');
        expect(h.remotes.get(PAIRING_URL)?.calls).toContain('connect');
        const stored = JSON.parse(h.hostStorage.map.get(PHONE_HOSTS_KEY) ?? '[]') as { name: string; url: string }[];
        expect(stored).toHaveLength(1);
        expect(stored[0]).toMatchObject({ name: 'studio', url: PAIRING_URL });
        // …and its workspaces are a section of their own on the Workspaces root.
        tap('phone-settings-back');
        expect(screen.getByTestId(/^phone-workspaces-host-phone:/).textContent).toContain('studio');
    });

    it('shows a remote workspace’s focused pane over that host’s own PTY, and reports it there', async () => {
        const h = setup();
        addStudio(h);
        tap(`phone-workspace-row-${REMOTE_WS}`);

        const shell = screen.getByTestId('phone-shell');
        expect(shell.getAttribute('data-phone-host')).toMatch(/^phone:/);
        expect(screen.getByTestId('phone-switcher-pill-title').textContent).toBe('remote-ws');
        expect(screen.getByTestId(`pane-body-${REMOTE_PANE}`)).toBeTruthy();
        expect(screen.queryByTestId(`pane-body-${PANE_A}`)).toBeNull();
        const remote = h.remotes.get(PAIRING_URL);
        expect(remote?.calls).toContain(`activate:${REMOTE_WS}:${REMOTE_PANE}`);
        // The origin is told this client shows none of ITS panes.
        await waitFor(() => {
            expect(h.lastOfType('visibility-report')).toMatchObject({ workspaceID: W1, visiblePaneIDs: [] });
        });

        /*
         * #172/#170: one-pane mode renders `TerminalFeaturePane` itself rather than through the
         * grid, so it owes `editingShortcuts` the same way `RemoteWorkspaceView` does: ⌘⌫ on this
         * pane's host puts `0x15` up the REMOTE host's PTY, not the origin's.
         */
        const remotePty = remote?.runtime.pty as unknown as FakePtyApi;
        const remoteHost = await waitFor(() => {
            const host = document.querySelector(`[data-terminal-pane="${REMOTE_PANE}"] [data-terminal-host]`);
            expect(host).toBeTruthy();
            return host as HTMLElement;
        });
        fireEvent.keyDown(remoteHost, { code: 'Backspace', metaKey: true });
        expect(remotePty.streams.flatMap((stream) => stream.input)).toEqual(['\x15']);
        expect(h.sent().some((frame) => frame['type'] === 'input')).toBe(false);
        // #267: ⌘= over the remote pane steps THAT host's pane, once, and never the origin's.
        act(() => {
            const current = remote!.runtime.store.getState().settings.value;
            remote!.runtime.store.getState().applySettings({ ...current, general: { ...current.general, fontSizeScope: 'pane' } });
        });
        const plus = new KeyboardEvent('keydown', { code: 'Equal', key: '=', metaKey: true, bubbles: true, cancelable: true });
        fireEvent(remoteHost, plus);
        expect(remote?.calls.filter((call) => call.startsWith('font-size:'))).toEqual([`font-size:${REMOTE_PANE}:14`]);
        expect(plus.defaultPrevented).toBe(true);
        expect(h.commands().filter((command) => ['pane-font-size', 'set-ghostty-setting'].includes(String(command['command'])))).toEqual([]);

        // The pane's actions act on the remote host's commands.
        tap('phone-more');
        tap('phone-menu-new-pane');
        expect(remote?.calls).toContain(`create:${REMOTE_WS}`);
        expect(h.commands().some((command) => command['command'] === 'pane-create')).toBe(false);

        // The grid draws the remote grid.
        showLayout();
        expect(screen.getByTestId('pane-grid')).toBeTruthy();
        expect(screen.getByTestId(`pane-body-${REMOTE_PANE}`)).toBeTruthy();
        tap('phone-layout-done');

        // Back to the origin through the Workspaces root.
        openWorkspace(W1);
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-host')).toBe('origin');
        expect(screen.getByTestId(`pane-body-${PANE_A}`)).toBeTruthy();
    });

    it('removes a host, disposing its runtime and falling back to the origin if it was on screen', () => {
        const h = setup();
        addStudio(h);
        tap(`phone-workspace-row-${REMOTE_WS}`);
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-host')).toMatch(/^phone:/);

        tap('phone-more');
        tap('phone-menu-settings');
        // Remove lives in the host's sheet, opened from its row.
        fireEvent.click(screen.getByTestId(/^phone-host-open-phone:/));
        expect(screenOf()).toBe('settings');
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-sheet')).toBe('settings-host');
        fireEvent.click(screen.getByTestId(/^phone-host-remove-phone:/));
        // One tap asks; nothing is forgotten until the second.
        expect(screen.getByTestId(/^phone-host-phone:/)).toBeTruthy();
        expect(h.remotes.get(PAIRING_URL)?.calls).not.toContain('dispose');
        fireEvent.click(screen.getByTestId(/^phone-host-remove-confirm-phone:/));
        expect(screen.queryByTestId(/^phone-host-phone:/)).toBeNull();
        expect(screen.queryByTestId('phone-host-detail')).toBeNull();
        expect(h.remotes.get(PAIRING_URL)?.calls).toContain('dispose');
        expect(h.hostStorage.map.has(PHONE_HOSTS_KEY)).toBe(false);
        tap('phone-settings-back');
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-host')).toBe('origin');
        expect(screen.getByTestId(`pane-body-${PANE_A}`)).toBeTruthy();
    });

    it('dials the remembered hosts on load', () => {
        const h = setup({ storage: { [PHONE_HOSTS_KEY]: JSON.stringify([{ id: 'h1', name: 'studio', url: PAIRING_URL }]) } });
        expect(h.remotes.get(PAIRING_URL)?.calls).toContain('connect');
        openPhoneSettings();
        expect(screen.getByTestId('phone-host-phone:h1')).toBeTruthy();
    });
});

describe('the roots', () => {
    it('lists every host’s workspaces on the Workspaces root, its groups folding on the phone only', () => {
        const h = setup({ landing: true, state: groupedState() });
        tap('phone-root-workspaces');
        const origin = screen.getByTestId(`phone-workspaces-host-${ORIGIN_HOST_KEY}`);
        expect(origin.getAttribute('data-status')).toBe('connected');
        expect(screen.getByTestId(`phone-workspaces-host-summary-${ORIGIN_HOST_KEY}`).textContent).toBe('2 workspaces');
        expect(within(screen.getByTestId(`phone-workspaces-group-${G1}`)).getByTestId(`phone-workspace-row-${W1}`)).toBeTruthy();
        expect(screen.getByTestId(`phone-workspace-row-${W2}`).getAttribute('data-workspace-id')).toBe(W2);
        tap(`phone-workspaces-group-toggle-${G1}`);
        // Folded here, remembered on the phone, and the desktop's sidebar left as it is.
        expect(screen.queryByTestId(`phone-workspace-row-${W1}`)).toBeNull();
        expect(JSON.parse(h.hostStorage.map.get(PHONE_GROUP_FOLDS_KEY) ?? '{}')).toEqual({ [`${ORIGIN_HOST_KEY}/${G1}`]: true });
        expect(h.commands().some((command) => command['command'] === 'set-group-collapsed')).toBe(false);
    });

    it('opens a workspace’s actions on a long press of its row, as a sheet Back closes', async () => {
        setup({ landing: true, state: groupedState() });
        tap('phone-root-workspaces');
        fireEvent.contextMenu(screen.getByTestId(`phone-workspace-row-${W2}`));
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-screen')).toBe('workspaces');
        const sheet = screen.getByTestId('phone-workspace-actions');
        expect(within(sheet).getByTestId('phone-workspace-actions-head').textContent).toContain('docs');
        expect(navHistoryDepth(window.history.state)).toBe(1);
        act(() => {
            window.history.back();
        });
        // A history traversal lands on a later task; give it room under the full suite's load.
        await waitFor(() => expect(screen.queryByTestId('phone-workspace-actions')).toBeNull(), { timeout: 3000 });
    });

    it('starts New on Agent in a workspace from its long press, in that sheet’s place', async () => {
        setup({ landing: true, state: groupedState() });
        tap('phone-root-workspaces');
        fireEvent.contextMenu(screen.getByTestId(`phone-workspace-row-${W2}`));
        tap('phone-workspace-actions-new-agent');
        expect(screen.queryByTestId('phone-workspace-actions')).toBeNull();
        expect(screen.getByTestId('phone-create-sheet')).toBeTruthy();
        expect(screen.getByTestId('phone-create-where-chip').textContent).toContain('docs');
        // New took the actions' history entry, so Back goes to the list.
        expect(navHistoryDepth(window.history.state)).toBe(1);
        act(() => {
            window.history.back();
        });
        await waitFor(() => expect(screen.queryByTestId('phone-create-sheet')).toBeNull(), { timeout: 3000 });
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-screen')).toBe('workspaces');
    });

    it('says a host is still connecting instead of showing a zero before the snapshot lands', () => {
        setup({ landing: true, snapshot: false });
        tap('phone-root-workspaces');
        expect(screen.getByTestId(`phone-workspaces-host-summary-${ORIGIN_HOST_KEY}`).textContent).toContain('connecting…');
        expect(screen.getByTestId(`phone-workspaces-pending-${ORIGIN_HOST_KEY}`)).toBeTruthy();
    });

    it('opens a workspace straight off the Workspaces root, and remembers where that was', async () => {
        const h = setup({ landing: true });
        tap('phone-root-workspaces');
        tap(`phone-workspace-row-${W1}`);
        expect(screenOf()).toBe('session');
        expect(screen.getByTestId(`pane-body-${PANE_A}`)).toBeTruthy();
        expect(JSON.parse(h.hostStorage.map.get(PHONE_PLACE_KEY) ?? 'null')).toEqual({ host: 'origin', workspaceID: W1 });
        await waitFor(() => {
            expect(h.lastOfType('visibility-report')).toMatchObject({ workspaceID: W1, visiblePaneIDs: [PANE_A] });
        });
    });

    it('forgets the place on the way back to a root', () => {
        const h = setup();
        expect(screen.getByTestId(`pane-body-${PANE_A}`)).toBeTruthy();
        tap('phone-back');
        expect(screenOf()).toBe('inbox');
        expect(h.hostStorage.map.has(PHONE_PLACE_KEY)).toBe(false);
        expect(screen.queryByTestId('phone-session-toolbar')).toBeNull();
    });

    it('reopens where the person was, on the origin', () => {
        setup({ storage: { [PHONE_PLACE_KEY]: JSON.stringify({ host: 'origin', workspaceID: W1 }) } });
        expect(screenOf()).toBe('session');
        expect(screen.getByTestId(`pane-body-${PANE_A}`)).toBeTruthy();
    });

    it('reopens where the person was, on a remote host, without dropping the selection while it dials', () => {
        const h = setup({
            storage: {
                [PHONE_HOSTS_KEY]: JSON.stringify([{ id: 'h1', name: 'studio', url: PAIRING_URL }]),
                [PHONE_PLACE_KEY]: JSON.stringify({ host: 'phone:h1', workspaceID: REMOTE_WS })
            }
        });
        expect(h.remotes.get(PAIRING_URL)?.calls).toContain('connect');
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-host')).toBe('phone:h1');
        expect(screen.getByTestId('phone-switcher-pill-title').textContent).toBe('remote-ws');
        expect(screen.getByTestId(`pane-body-${REMOTE_PANE}`)).toBeTruthy();
    });

    it('falls back to the origin when the remembered host is gone from the phone’s list', () => {
        setup({ storage: { [PHONE_PLACE_KEY]: JSON.stringify({ host: 'phone:gone', workspaceID: 'w' }) } });
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-host')).toBe('origin');
        expect(screen.getByTestId(`pane-body-${PANE_A}`)).toBeTruthy();
    });

    it('touches none of the phone’s storage on a desktop window', () => {
        const h = setup({ phone: false, landing: true });
        expect(screen.queryByTestId('phone-root')).toBeNull();
        expect(screen.getByTestId('pane-grid')).toBeTruthy();
        expect(h.hostStorage.map.size).toBe(0);
    });
});

/** A camera that reads whatever the test holds up to it. */
function fakeQrCamera(options: { refuse?: QrCameraError } = {}): {
    camera: QrCamera;
    show(text: string): void;
    live(): boolean;
    stops(): number;
} {
    let onText: ((text: string) => void) | null = null;
    let stops = 0;
    const camera: QrCamera = {
        start(_video, report) {
            if (options.refuse !== undefined) return Promise.reject(options.refuse);
            onText = report;
            return Promise.resolve(() => {
                stops += 1;
                onText = null;
            });
        }
    };
    return {
        camera,
        show(text) {
            act(() => onText?.(text));
        },
        live: () => onText !== null,
        stops: () => stops
    };
}

describe('scanning a pairing code', () => {
    it('reads the code into Add host from its Scan button, stops the camera, and adds the host', async () => {
        const qr = fakeQrCamera();
        const h = setup({ qrCamera: qr.camera });
        openPhoneSettings();
        tap('phone-settings-paste');
        tap('phone-host-scan');
        expect(screen.getByTestId('phone-qr-sheet')).toBeTruthy();
        await waitFor(() => expect(qr.live()).toBe(true));

        qr.show(PAIRING_URL);
        expect(screen.queryByTestId('phone-qr-sheet')).toBeNull();
        expect(qr.stops()).toBe(1);
        expect((screen.getByTestId('phone-host-url') as HTMLInputElement).value).toBe(PAIRING_URL);

        fireEvent.submit(screen.getByTestId('phone-host-form'));
        expect(h.remotes.has(PAIRING_URL)).toBe(true);
        expect(within(screen.getByTestId(/^phone-host-phone:/)).getByText('studio')).toBeTruthy();
    });

    it('opens straight onto the camera from Settings’ Scan a Mac’s code', async () => {
        const qr = fakeQrCamera();
        const h = setup({ landing: true, qrCamera: qr.camera });
        openPhoneSettings();
        tap('phone-settings-scan');
        expect(screen.getByTestId('phone-host-sheet')).toBeTruthy();
        expect(screen.getByTestId('phone-qr-sheet')).toBeTruthy();
        await waitFor(() => expect(qr.live()).toBe(true));

        qr.show(PAIRING_URL);
        fireEvent.submit(screen.getByTestId('phone-host-form'));
        expect(h.remotes.has(PAIRING_URL)).toBe(true);
        expect(screen.queryByTestId('phone-host-sheet')).toBeNull();
        expect(screen.getByTestId(/^phone-host-phone:/)).toBeTruthy();
    });

    it('says so and keeps looking when the code is not a pairing link', async () => {
        const qr = fakeQrCamera();
        setup({ qrCamera: qr.camera });
        openPhoneSettings();
        tap('phone-settings-paste');
        tap('phone-host-scan');
        await waitFor(() => expect(qr.live()).toBe(true));

        qr.show('https://example.test/menu');
        expect(screen.getByTestId('phone-qr-hint').textContent).toBe('that code is not a Kelpi pairing link');
        qr.show('WIFI:S:cafe;;');
        expect(screen.getByTestId('phone-qr-sheet')).toBeTruthy();
        expect(qr.live()).toBe(true);

        qr.show(PAIRING_URL);
        expect(screen.queryByTestId('phone-qr-sheet')).toBeNull();
        expect((screen.getByTestId('phone-host-url') as HTMLInputElement).value).toBe(PAIRING_URL);
    });

    it('shows why the camera did not start, with the URL field still behind it', async () => {
        const qr = fakeQrCamera({ refuse: new QrCameraError('denied') });
        setup({ qrCamera: qr.camera });
        openPhoneSettings();
        tap('phone-settings-paste');
        tap('phone-host-scan');
        await waitFor(() => expect(screen.getByTestId('phone-qr-error').textContent).toBe('camera access was refused - allow it in the browser settings, or paste the link'));

        tap('phone-qr-sheet-close');
        expect(screen.queryByTestId('phone-qr-sheet')).toBeNull();
        expect(screen.getByTestId('phone-host-url')).toBeTruthy();
    });

    it('stops the camera when the scanner, or the sheet under it, closes', async () => {
        const qr = fakeQrCamera();
        setup({ qrCamera: qr.camera });
        openPhoneSettings();
        tap('phone-settings-paste');
        tap('phone-host-scan');
        await waitFor(() => expect(qr.live()).toBe(true));
        tap('phone-qr-sheet-close');
        expect(qr.stops()).toBe(1);
        expect(screen.getByTestId('phone-host-sheet')).toBeTruthy();

        tap('phone-host-scan');
        await waitFor(() => expect(qr.live()).toBe(true));
        tap('phone-host-sheet-close');
        expect(qr.stops()).toBe(2);
        expect(screen.queryByTestId('phone-qr-sheet')).toBeNull();
    });
});

/**
 * Attention across hosts: what waits for the person, wherever it is, reaches the Inbox, its badge,
 * Next and the switcher, and opening it lands on the right pane on the right host.
 */
describe('needs you, across hosts', () => {
    const TWO_HOSTS = { [PHONE_HOSTS_KEY]: JSON.stringify([{ id: 'h1', name: 'studio', url: PAIRING_URL }]) };

    /** Re-snapshot a host with one pane waiting, and its workspace muted or not. */
    function waitOn(runtime: KelpiRuntime, paneID: string, muted = false): void {
        act(() => {
            const daemon = runtime.store.getState().daemon;
            const state = {
                ...daemon.state,
                workspaces: daemon.state.workspaces.map((workspace) => ({
                    ...workspace,
                    muted,
                    panes: workspace.panes.map((pane) => (pane.id === paneID ? { ...pane, status: 'waitingForInput' as const, agentKind: 'claude' as const } : pane))
                }))
            };
            runtime.store.getState().applySnapshot(daemon.seq + 1, state as never);
        });
    }

    afterEach(() => {
        resetPrompts();
    });

    it('stacks every host on the Workspaces root, and switches host and workspace in one tap', () => {
        const h = setup({ landing: true, storage: TWO_HOSTS });
        tap('phone-root-workspaces');
        expect(screen.getByTestId(`phone-workspaces-host-${ORIGIN_HOST_KEY}`)).toBeTruthy();
        expect(screen.getByTestId('phone-workspaces-host-phone:h1')).toBeTruthy();
        tap(`phone-workspace-row-${REMOTE_WS}`);
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-host')).toBe('phone:h1');
        expect(screen.getByTestId(`pane-body-${REMOTE_PANE}`)).toBeTruthy();
        expect(JSON.parse(h.hostStorage.map.get(PHONE_PLACE_KEY) ?? 'null')).toEqual({ host: 'phone:h1', workspaceID: REMOTE_WS });
    });

    it('surfaces a waiting agent on another host in the Inbox, its badge, Next and the switcher, and opens it there', () => {
        const h = setup({ storage: TWO_HOSTS });
        const studio = h.remotes.get(PAIRING_URL);
        if (studio === undefined) throw new Error('studio was not dialled');
        waitOn(studio.runtime, REMOTE_PANE);

        // From inside the origin's workspace: Next counts it, and the switcher's host row says so.
        expect(screen.getByTestId('phone-next').getAttribute('data-next-count')).toBe('1');
        tap('phone-switcher-pill');
        // The switcher's grouped list has a section per host (there are two), and the host's
        // workspace row says what waits there.
        expect(screen.getByTestId('phone-switcher-host-phone:h1')).toBeTruthy();
        expect(screen.getByTestId(`phone-switcher-workspace-status-${REMOTE_WS}`).getAttribute('data-testid')).toBeTruthy();
        expect(screen.getByTestId(`phone-switcher-workspace-${REMOTE_WS}`).getAttribute('data-waiting')).toBe('true');
        tap('phone-switcher-close');

        // The Inbox leads with it, its badge counts it, and its card opens it there.
        tap('phone-back');
        expect(screen.getByTestId('phone-root-inbox-badge').textContent).toBe('1');
        expect(screen.getByTestId(`phone-needs-card-${REMOTE_PANE}`).getAttribute('data-host')).toBe('phone:h1');
        tap(`phone-needs-open-${REMOTE_PANE}`);
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-host')).toBe('phone:h1');
        expect(studio.calls).toContain(`focus:${REMOTE_WS}:${REMOTE_PANE}`);
    });

    it('raises nothing for a muted workspace', async () => {
        const h = setup({ landing: true });
        waitOn(h.runtime, PANE_A, true);
        expect(screen.getByTestId('phone-inbox-all-clear')).toBeTruthy();
        expect(screen.queryByTestId(`phone-needs-card-${PANE_A}`)).toBeNull();
        expect(screen.queryByTestId('phone-root-inbox-badge')).toBeNull();
        // Not even its screen is read.
        expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(false);
        waitOn(h.runtime, PANE_A, false);
        await waitFor(() => expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(true));
        h.answer('pane-capture', { ok: true, text: 'Run the tests?\n❯ 1. Yes\n  2. No', revision: 2 });
        await waitFor(() => expect(screen.getByTestId(`phone-needs-card-${PANE_A}`)).toBeTruthy());
        expect(screen.getByTestId('phone-root-inbox-badge').textContent).toBe('1');
    });

    it('counts what waits ELSEWHERE on Next: never the pane on screen', () => {
        const h = setup({ storage: TWO_HOSTS });
        waitOn(h.runtime, PANE_A);
        expect(screen.getByTestId('phone-next').getAttribute('data-next-count')).toBe('0');
        const studio = h.remotes.get(PAIRING_URL);
        if (studio === undefined) throw new Error('studio was not dialled');
        waitOn(studio.runtime, REMOTE_PANE);
        expect(screen.getByTestId('phone-next').getAttribute('data-next-count')).toBe('1');
    });

    it('counts nothing on a host it cannot reach', () => {
        const h = setup({ landing: true, storage: TWO_HOSTS });
        const studio = h.remotes.get(PAIRING_URL);
        if (studio === undefined) throw new Error('studio was not dialled');
        waitOn(studio.runtime, REMOTE_PANE);
        expect(screen.getByTestId(`phone-needs-card-${REMOTE_PANE}`)).toBeTruthy();
        act(() => {
            studio.runtime.store.getState().setConnectionStatus('reconnecting');
        });
        expect(screen.queryByTestId(`phone-needs-card-${REMOTE_PANE}`)).toBeNull();
    });

    it('says so when no host can be reached, and dials them all again on request', () => {
        const h = setup({ landing: true, storage: TWO_HOSTS });
        const studio = h.remotes.get(PAIRING_URL);
        if (studio === undefined) throw new Error('studio was not dialled');
        expect(screen.queryByTestId('phone-inbox-unreachable')).toBeNull();
        act(() => {
            studio.runtime.store.getState().setConnectionStatus('reconnecting');
            h.runtime.store.getState().setConnectionStatus('reconnecting');
        });
        expect(screen.getByTestId('phone-inbox-unreachable').textContent).toContain("Can't reach any host");
        const dials = studio.calls.filter((call) => call === 'connect').length;
        tap('phone-inbox-retry-all');
        expect(studio.calls.filter((call) => call === 'connect').length).toBe(dials + 1);
    });

    it('says when the hosts refuse it for running another Kelpi version, and never promises a retry', () => {
        const h = setup({ landing: true, storage: TWO_HOSTS });
        const studio = h.remotes.get(PAIRING_URL);
        if (studio === undefined) throw new Error('studio was not dialled');
        act(() => {
            studio.runtime.store.getState().setConnectionStatus('rejected', 'daemon speaks client protocol v3, client speaks v4', 'protocol-mismatch');
            h.runtime.store.getState().setConnectionStatus('rejected', 'daemon speaks client protocol v3, client speaks v4', 'protocol-mismatch');
        });
        const card = screen.getByTestId('phone-inbox-unreachable');
        expect(card.textContent).toContain('Your hosts run a different Kelpi version');
        expect(screen.getByTestId('phone-inbox-unreachable-advice').textContent).toBe('Update both to the same version of Kelpi, then retry.');
        expect(card.textContent).not.toContain('keeps retrying');
        tap('phone-root-workspaces');
        expect(document.body.textContent).toContain('different Kelpi version: update both');
    });

    it('finds a pane on another host from Search, and shows it there', () => {
        const h = setup({ landing: true, storage: TWO_HOSTS });
        tap('phone-search');
        fireEvent.change(screen.getByTestId('phone-search-field'), { target: { value: 'remote shell' } });
        tap(`phone-search-item-pane:phone:h1/${REMOTE_PANE}`);
        expect(screenOf()).toBe('session');
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-host')).toBe('phone:h1');
        expect(h.remotes.get(PAIRING_URL)?.calls).toContain(`focus:${REMOTE_WS}:${REMOTE_PANE}`);
    });

    it('finds a workspace on any host from the switcher’s search field', () => {
        setup({ storage: TWO_HOSTS });
        tap('phone-switcher-pill');
        tap('phone-switcher-search');
        expect(screen.queryByTestId('phone-switcher')).toBeNull();
        fireEvent.change(screen.getByTestId('phone-search-field'), { target: { value: 'remote' } });
        tap(`phone-search-item-workspace:phone:h1/${REMOTE_WS}`);
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-host')).toBe('phone:h1');
        expect(screen.getByTestId(`pane-body-${REMOTE_PANE}`)).toBeTruthy();
    });
});

/**
 * Quick replies: the waiting agent's prompt, read off its screen, answered with its own hotkey and
 * only while the screen is still the one that was read.
 */
describe('quick replies', () => {
    const MENU = ['  Do you want to make this edit to', '  PhoneShell.tsx?', '  ❯ 1. Yes', '    2. Yes, allow all edits during this session (shift+tab)', '    3. No (esc)'].join('\n');

    function waiting(h: Harness): void {
        act(() => {
            const daemon = h.runtime.store.getState().daemon;
            const state = {
                ...daemon.state,
                workspaces: daemon.state.workspaces.map((workspace) => ({
                    ...workspace,
                    panes: workspace.panes.map((pane) => (pane.id === PANE_A ? { ...pane, status: 'waitingForInput' as const, agentKind: 'claude' as const } : pane))
                }))
            };
            h.runtime.store.getState().applySnapshot(daemon.seq + 1, state as never);
        });
    }

    afterEach(() => {
        resetPrompts();
    });

    it('shows the prompt on the Inbox card and answers it with the hotkey, guarded by the revision it read', async () => {
        const h = setup({ landing: true });
        waiting(h);
        await waitFor(() => {
            expect(h.commands().find((command) => command['command'] === 'pane-capture')).toMatchObject({ target: PANE_A });
        });
        h.answer('pane-capture', { ok: true, text: MENU, revision: 7 });
        await waitFor(() => {
            expect(screen.getByTestId(`phone-reply-${PANE_A}-1`).textContent).toContain('Yes');
        });
        const card = screen.getByTestId(`phone-needs-card-${PANE_A}`);
        // The question, joined where the pane wrapped it, and what the agent wants in words.
        expect(within(card).getByTestId(`phone-permission-reason-${PANE_A}`).textContent).toBe('Do you want to make this edit to PhoneShell.tsx?');
        expect(within(card).getByTestId(`phone-needs-sub-${PANE_A}`).textContent).toBe('Claude wants to edit a file');
        // The kind is read off the screen: a numbered menu is a permission.
        expect(card.getAttribute('data-status-kind')).toBe('permission');
        // The card offers the first answer and the last, never the far-reaching one between.
        expect(screen.queryByTestId(`phone-reply-${PANE_A}-2`)).toBeNull();
        expect(screen.getByTestId(`phone-reply-${PANE_A}-3`).textContent).toContain('No');
        tap(`phone-reply-${PANE_A}-1`);
        expect(h.commands().find((command) => command['command'] === 'pane-send-key')).toMatchObject({ target: PANE_A, key: '1', if_revision: 7 });
        expect(h.commands().some((command) => command['command'] === 'pane-send')).toBe(false);
        expect((screen.getByTestId(`phone-reply-${PANE_A}-1`) as HTMLButtonElement).disabled).toBe(true);
    });

    it('answers again at the new revision when the screen moved but the prompt did not (device round 3)', async () => {
        // Claude Code blinks a dot above its permission box while it waits, which moves the
        // screen's revision about every 600 ms: the revision a card read is always gone by the tap.
        const h = setup({ landing: true });
        waiting(h);
        await waitFor(() => {
            expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(true);
        });
        h.answer('pane-capture', { ok: true, text: MENU, revision: 7 });
        await waitFor(() => screen.getByTestId(`phone-reply-${PANE_A}-3`));
        tap(`phone-reply-${PANE_A}-3`);
        h.answer('pane-send-key', { ok: false, error: 'screen changed', code: 'SCREEN_CHANGED', revision: 9 });
        await waitFor(() => expect(h.commands().filter((command) => command['command'] === 'pane-capture')).toHaveLength(2));
        h.answer('pane-capture', { ok: true, text: MENU, revision: 9 });
        await waitFor(() => expect(h.commands().filter((command) => command['command'] === 'pane-send-key')).toHaveLength(2));
        expect(h.commands().filter((command) => command['command'] === 'pane-send-key')[1]).toMatchObject({ target: PANE_A, key: '3', if_revision: 9 });
        h.answer('pane-send-key', { ok: true });
        // Taken: the buttons stay down until the pane stops waiting, and nothing says it changed.
        await waitFor(() => expect((screen.getByTestId(`phone-reply-${PANE_A}-3`) as HTMLButtonElement).disabled).toBe(true));
        expect(screen.queryByTestId('phone-reply-notice')).toBeNull();
    });

    it('shows the new prompt, and says so, when the prompt itself changed before the answer landed', async () => {
        const h = setup({ landing: true });
        waiting(h);
        await waitFor(() => {
            expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(true);
        });
        h.answer('pane-capture', { ok: true, text: MENU, revision: 7 });
        await waitFor(() => screen.getByTestId(`phone-reply-${PANE_A}-3`));
        tap(`phone-reply-${PANE_A}-3`);
        h.answer('pane-send-key', { ok: false, error: 'screen changed', code: 'SCREEN_CHANGED', revision: 9 });
        await waitFor(() => expect(h.commands().filter((command) => command['command'] === 'pane-capture')).toHaveLength(2));
        h.answer('pane-capture', { ok: true, text: MENU.replace('PhoneShell.tsx?', 'PhoneDock.tsx?'), revision: 9 });
        await waitFor(() => {
            expect(screen.getByTestId('phone-reply-notice').textContent).toBe('The prompt changed. Check it again.');
        });
        expect(within(screen.getByTestId(`phone-needs-card-${PANE_A}`)).getByTestId(`phone-permission-reason-${PANE_A}`).textContent).toBe('Do you want to make this edit to PhoneDock.tsx?');
        // Nothing was sent to the prompt the person did not see.
        expect(h.commands().filter((command) => command['command'] === 'pane-send-key')).toHaveLength(1);
    });

    it('gives up and reads the prompt again when the screen keeps moving under the same prompt', async () => {
        const h = setup({ landing: true });
        waiting(h);
        await waitFor(() => {
            expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(true);
        });
        h.answer('pane-capture', { ok: true, text: MENU, revision: 7 });
        await waitFor(() => screen.getByTestId(`phone-reply-${PANE_A}-1`));
        tap(`phone-reply-${PANE_A}-1`);
        // The first send and three retries are all refused.
        for (let sends = 1; sends <= 4; sends += 1) {
            await waitFor(() => expect(h.commands().filter((command) => command['command'] === 'pane-send-key')).toHaveLength(sends));
            h.answer('pane-send-key', { ok: false, error: 'screen changed', code: 'SCREEN_CHANGED', revision: 9 + sends });
            if (sends < 4) {
                await waitFor(() => expect(h.commands().filter((command) => command['command'] === 'pane-capture')).toHaveLength(sends + 1));
                h.answer('pane-capture', { ok: true, text: MENU, revision: 9 + sends });
            }
        }
        await waitFor(() => {
            expect(screen.getByTestId('phone-reply-notice').textContent).toBe('The prompt changed. Check it again.');
        });
        expect(h.commands().filter((command) => command['command'] === 'pane-send-key')).toHaveLength(4);
    });

    it('offers Open alone for a host that reports no screen revision, which could not refuse a stale key', async () => {
        const h = setup({ landing: true });
        waiting(h);
        await waitFor(() => {
            expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(true);
        });
        h.answer('pane-capture', { ok: true, text: MENU });
        await waitFor(() => {
            expect(within(screen.getByTestId(`phone-needs-card-${PANE_A}`)).getByTestId(`phone-needs-sub-${PANE_A}`).textContent).toContain('PhoneShell.tsx?');
        });
        expect(screen.getByTestId(`phone-needs-card-${PANE_A}`).getAttribute('data-status-kind')).toBe('question');
        expect(screen.queryByTestId(`phone-reply-${PANE_A}-1`)).toBeNull();
        expect(screen.getByTestId(`phone-reply-open-${PANE_A}`)).toBeTruthy();
    });

    it('files an agent whose screen asks nothing under Finished, with the screen’s last words, and opens the session from it', async () => {
        const h = setup({ landing: true });
        waiting(h);
        await waitFor(() => {
            expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(true);
        });
        h.answer('pane-capture', { ok: true, text: 'Done. Anything else?\n> ', revision: 3 });
        await waitFor(() => {
            expect(screen.getByTestId(`phone-finished-excerpt-${PANE_A}`).textContent).toBe('Done. Anything else?');
        });
        // An agent whose screen asks nothing has finished its turn: not a summons, so no badge.
        expect(screen.getByTestId(`phone-finished-card-${PANE_A}`).getAttribute('data-excerpt-source')).toBe('screen');
        expect(screen.queryByTestId(`phone-needs-card-${PANE_A}`)).toBeNull();
        expect(screen.queryByTestId('phone-root-inbox-badge')).toBeNull();
        tap(`phone-finished-open-${PANE_A}`);
        expect(screenOf()).toBe('session');
        expect(screen.getByTestId('phone-pane-status').textContent).toBe('finished · your turn');
    });

    it('shows a finished agent’s own last message from its Stop event, and opens the session with its composer focused on Reply', async () => {
        const h = setup({ landing: true });
        waiting(h);
        act(() => {
            h.socket().emit({ type: 'plugin-event', event: { name: 'agent.event', data: { type: 'stop', paneID: PANE_A, workspaceID: W1, status: 'waitingForInput', lastAssistantMessage: 'All 42 tests pass.' } } });
        });
        expect(screen.getByTestId(`phone-finished-excerpt-${PANE_A}`).textContent).toBe('All 42 tests pass.');
        tap(`phone-finished-reply-${PANE_A}`);
        expect(screenOf()).toBe('session');
        // The shell's own route (`openItem(item, { autoFocusComposer: true })`, PhoneDock).
        await waitFor(() => {
            expect(document.activeElement).toBe(screen.getByTestId('phone-composer-field'));
        });
    });

    it('brings a pane left in raw mode back to its composer for Reply (device round 1)', async () => {
        const h = setup({ landing: true, storage: {} });
        localStorage.setItem(TYPING_MODE_KEY, JSON.stringify([`origin/${PANE_A}`]));
        waiting(h);
        act(() => {
            h.socket().emit({ type: 'plugin-event', event: { name: 'agent.event', data: { type: 'stop', paneID: PANE_A, workspaceID: W1, status: 'waitingForInput', lastAssistantMessage: 'All 42 tests pass.' } } });
        });
        tap(`phone-finished-reply-${PANE_A}`);
        expect(screen.getByTestId('phone-content').getAttribute('data-phone-typing')).toBe('compose');
        await waitFor(() => {
            expect(document.activeElement).toBe(screen.getByTestId('phone-composer-field'));
        });
    });

    it('puts the answers in the dock under the waiting pane itself, and names the wait in the header', async () => {
        const h = setup();
        // The dock (the composer) is there before anything waits, so the answers resize nothing.
        expect(screen.getByTestId('phone-dock').getAttribute('data-dock')).toBe('composer');
        waiting(h);
        expect(screen.getByTestId('phone-dock')).toBeTruthy();
        await waitFor(() => {
            expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(true);
        });
        h.answer('pane-capture', { ok: true, text: MENU, revision: 4 });
        await waitFor(() => {
            expect(within(screen.getByTestId('phone-dock')).getByTestId('phone-tray-answer-3').textContent).toContain('No');
        });
        // Every answer, the far-reaching one too, in the screen's order.
        expect(trayAnswers().map((button) => button.getAttribute('data-testid'))).toEqual([
            'phone-tray-answer-1',
            'phone-tray-answer-2',
            'phone-tray-answer-3'
        ]);
        // While the tray is up the composer is hidden and inert: nothing can be typed into the menu.
        expect(screen.getByTestId('phone-dock').getAttribute('data-dock')).toBe('tray');
        expect(screen.getByTestId('phone-dock-composer').hasAttribute('inert')).toBe(true);
        const status = screen.getByTestId('phone-pane-status');
        expect(status.getAttribute('data-waiting')).toBe('true');
        expect(status.getAttribute('data-status-kind')).toBe('permission');
        expect(status.textContent).toBe('needs permission · now');
        expect(screen.getByTestId('phone-pane-title').textContent).toBe('Claude');
    });
});

/**
 * B7 - every pane type through the shell. The origin's panes are drawn by assembly's own
 * `renderPane`, so what is pinned here is that the shell filters NOTHING by type on the way in,
 * and that the one type it answers itself (a web pane, MOBILE-PLAN.md §9) is a card in both views.
 */
describe('every pane type', () => {
    it('lists a terminal, a content pane and a web pane in the Panes popover, each with its own glyph', () => {
        setup({ everyPaneType: true });
        tap('phone-panes-button');
        const sheet = screen.getByTestId('phone-panes');
        const glyph = (paneID: string): string | null =>
            within(sheet).getByTestId(`phone-pane-show-${paneID}`).querySelector('svg[data-glyph]')?.getAttribute('data-glyph') ?? null;
        expect(glyph(PANE_A)).toBe('terminal');
        expect(glyph(PANE_MD)).toBe('doc');
        expect(glyph(PANE_WEB)).toBe('globe');
    });

    it('renders a content pane with the desktop’s own component, and reports it visible', async () => {
        const h = setup({ everyPaneType: true });
        tap('phone-panes-button');
        tap(`phone-pane-show-${PANE_MD}`);
        expect(screen.getByTestId(`pane-body-${PANE_MD}`)).toBeTruthy();
        expect(screen.getByTestId(`content-status-${PANE_MD}`)).toBeTruthy();
        expect(screen.queryByTestId(`phone-web-card-${PANE_MD}`)).toBeNull();
        expect(screen.queryByTestId(`pane-body-${PANE_A}`)).toBeNull();
        // A file pane is called by its file, never by a path.
        expect(screen.getByTestId('phone-pane-title').textContent).toBe('notes.md');
        await waitFor(() => {
            expect(h.lastOfType('visibility-report')).toMatchObject({ workspaceID: W1, visiblePaneIDs: [PANE_MD] });
        });
    });

    it('renders a web pane as a card that says so, never the desktop’s browser chrome', async () => {
        const h = setup({ everyPaneType: true });
        tap('phone-panes-button');
        tap(`phone-pane-show-${PANE_WEB}`);
        expect(screen.getByTestId(`pane-body-${PANE_WEB}`)).toBeTruthy();
        const card = screen.getByTestId(`phone-web-card-${PANE_WEB}`);
        expect(within(card).getByTestId(`phone-web-card-url-${PANE_WEB}`).textContent).toBe('https://example.test/docs');
        expect(card.textContent).toContain('does not host a browser view on a phone');
        expect(screen.getByTestId(`phone-web-card-open-${PANE_WEB}`).getAttribute('href')).toBe('https://example.test/docs');
        expect(screen.queryByTestId(`web-pane-${PANE_WEB}`)).toBeNull();
        await waitFor(() => {
            expect(h.lastOfType('visibility-report')).toMatchObject({ workspaceID: W1, visiblePaneIDs: [PANE_WEB] });
        });
    });

    it('shows all three in the grid, the web pane still a card', () => {
        setup({ everyPaneType: true });
        showLayout();
        expect(screen.getByTestId('pane-grid')).toBeTruthy();
        expect(screen.getByTestId(`pane-body-${PANE_A}`)).toBeTruthy();
        expect(screen.getByTestId(`pane-body-${PANE_MD}`)).toBeTruthy();
        expect(screen.getByTestId(`phone-web-card-${PANE_WEB}`)).toBeTruthy();
        expect(screen.queryByTestId(`web-pane-${PANE_WEB}`)).toBeNull();
    });

    it('keeps the key bar for a terminal and takes it away for a web or content pane (C9)', async () => {
        // About pane types: Always is the rule that shows the bar with the caret anywhere.
        writePhoneKeyBarMode('always');
        setup({ everyPaneType: true });
        const bar = (): Element | null => document.querySelector('[data-terminal-key-bar]');
        await waitFor(() => {
            expect(bar()).not.toBeNull();
        });

        tap('phone-panes-button');
        tap(`phone-pane-show-${PANE_MD}`);
        await waitFor(() => {
            expect(bar()).toBeNull();
        });

        tap('phone-panes-button');
        tap(`phone-pane-show-${PANE_WEB}`);
        await waitFor(() => {
            expect(bar()).toBeNull();
        });

        tap('phone-panes-button');
        tap(`phone-pane-show-${PANE_A}`);
        await waitFor(() => {
            expect(bar()).not.toBeNull();
        });
    });
});

describe('workspace tabs on the phone (workspace-feature.md §12)', () => {
    const tabCommands = (h: Harness): Record<string, unknown>[] =>
        h.commands().filter((command) => String(command['command']).startsWith('workspace-tab-'));

    it('opens a new tab from the Panes popover’s + Tab, and from the pane’s actions', () => {
        const h = setup({ state: tabbedState() });
        panesActions();
        tap('phone-panes-new-tab');
        expect(screen.queryByTestId('phone-panes')).toBeNull();
        expect(tabCommands(h).at(-1)).toMatchObject({ command: 'workspace-tab-new', workspace_id: W1 });
        tap('phone-more');
        tap('phone-menu-new-tab');
        expect(tabCommands(h).filter((command) => command['command'] === 'workspace-tab-new')).toHaveLength(2);
    });

    it('shows a pill per tab, this one first and chosen; a pill filters the grid, and a pane in another tab selects that tab first', () => {
        const h = setup({ state: tabbedState() });
        tap('phone-panes-button');
        const panes = screen.getByTestId('phone-panes');
        expect(screen.getByTestId('phone-panes-button').textContent).toBe('2');
        expect(within(panes).getByTestId('phone-panes-label').textContent).toBe('dev · 2 panes');
        const pills = within(screen.getByTestId('phone-panes-tabs')).getAllByRole('button');
        expect(pills.map((pill) => pill.getAttribute('data-testid'))).toEqual([`phone-panes-tab-${W1}`, `phone-panes-tab-${T2}`]);
        expect(pills[0]?.getAttribute('data-selected')).toBe('true');
        expect(pills[1]?.getAttribute('data-selected')).toBe('false');
        expect(pills[1]?.textContent).toContain('workers');
        // This tab's panes alone, to begin with.
        expect(within(panes).getByTestId(`phone-pane-show-${PANE_A}`)).toBeTruthy();
        expect(within(panes).queryByTestId(`phone-pane-show-${PANE_B}`)).toBeNull();
        // A pill filters: no tab is selected on the Mac until a pane is picked.
        const before = tabCommands(h).length;
        tap(`phone-panes-tab-${T2}`);
        expect(screen.getByTestId(`phone-panes-tab-${T2}`).getAttribute('data-selected')).toBe('true');
        expect(screen.getByTestId(`phone-panes-tab-${T2}`).getAttribute('aria-pressed')).toBe('true');
        expect(within(panes).queryByTestId(`phone-pane-show-${PANE_A}`)).toBeNull();
        expect(tabCommands(h)).toHaveLength(before);
        tap(`phone-pane-show-${PANE_B}`);
        expect(screen.queryByTestId('phone-panes')).toBeNull();
        expect(tabCommands(h).at(-1)).toEqual({ command: 'workspace-tab-select', workspace_id: W1, tab_id: T2 });
    });

    it('steps into the next tab with a sideways swipe on the header, naming the tab on the way', () => {
        const h = setup({ state: tabbedState() });
        const row = screen.getByTestId('phone-header-row');
        fireEvent.touchStart(row, { touches: [{ clientX: 300, clientY: 30 }] });
        fireEvent.touchMove(row, { touches: [{ clientX: 240, clientY: 30 }] });
        expect(screen.getByTestId('phone-header-overlay-title').textContent).toBe('workers ›Terminal');
        expect(screen.getByTestId('phone-header-overlay-detail').textContent).toContain('2 of 2');
        fireEvent.touchEnd(row, { changedTouches: [{ clientX: 200, clientY: 30 }] });
        expect(tabCommands(h).at(-1)).toEqual({ command: 'workspace-tab-select', workspace_id: W1, tab_id: T2 });
        expect(screen.getByTestId('phone-header-announce').textContent).toMatch(/^workers › Terminal, 2 of 2, idle\b/);
    });

    it("renames, duplicates, moves and closes a tab from its pill's actions in the Panes popover, on the origin", async () => {
        const h = setup({ state: tabbedState() });
        const openTabSheet = async (): Promise<void> => {
            await settleHistory();
            tap('phone-panes-button');
            fireEvent.contextMenu(screen.getByTestId(`phone-panes-tab-${T2}`));
        };
        await openTabSheet();
        expect(screen.getByTestId('phone-tab-menu').textContent).toContain('workers');
        tap('phone-tab-menu-rename-tab');
        const field = screen.getByTestId('phone-prompt-field') as HTMLInputElement;
        expect(field.value).toBe('workers');
        fireEvent.change(field, { target: { value: 'builds' } });
        fireEvent.submit(field.closest('form') as HTMLFormElement);
        expect(tabCommands(h).at(-1)).toEqual({ command: 'workspace-tab-rename', workspace_id: W1, tab_id: T2, name: 'builds' });

        await openTabSheet();
        tap('phone-tab-menu-duplicate-tab');
        expect(tabCommands(h).at(-1)).toMatchObject({ command: 'workspace-tab-duplicate', workspace_id: W1, tab_id: T2 });

        await openTabSheet();
        tap('phone-tab-menu-move-tab');
        tap(`phone-move-tab-${W2}`);
        expect(tabCommands(h).at(-1)).toMatchObject({ command: 'workspace-tab-move-to-workspace', workspace_id: W1, tab_id: T2, to_workspace_id: W2 });

        await openTabSheet();
        tap('phone-tab-menu-close-tab');
        expect(tabCommands(h).at(-1)).toEqual({ command: 'workspace-tab-close', workspace_id: W1, tab_id: T2 });
    });

    it('opens a tab’s actions with a long press on any of its pane tiles too', () => {
        setup({ state: tabbedState() });
        tap('phone-panes-button');
        tap(`phone-panes-tab-${T2}`);
        fireEvent.contextMenu(screen.getByTestId(`phone-pane-show-${PANE_B}`));
        expect(screen.getByTestId('phone-tab-menu').textContent).toContain('workers');
    });

    it('opens a tab’s actions with a long press on its pill, in the popover’s place', () => {
        setup({ state: tabbedState() });
        tap('phone-panes-button');
        fireEvent.contextMenu(screen.getByTestId(`phone-panes-tab-${T2}`));
        expect(screen.getByTestId('phone-tab-menu')).toBeTruthy();
        expect(screen.queryByTestId('phone-panes')).toBeNull();
    });

    it("drives a paired daemon's tabs over that daemon's connection, never the origin's", async () => {
        const h = setup({
            remoteTabs: true,
            storage: {
                [PHONE_HOSTS_KEY]: JSON.stringify([{ id: 'h1', name: 'studio', url: PAIRING_URL }]),
                [PHONE_PLACE_KEY]: JSON.stringify({ host: 'phone:h1', workspaceID: REMOTE_WS })
            }
        });
        const before = tabCommands(h).length;
        tap('phone-panes-button');
        tap(`phone-panes-tab-${REMOTE_TAB}`);
        tap(`phone-pane-show-${REMOTE_PANE_2}`);
        await settleHistory();
        tap('phone-panes-button');
        fireEvent.contextMenu(screen.getByTestId(`phone-panes-tab-${REMOTE_TAB}`));
        tap('phone-tab-menu-close-tab');
        await settleHistory();
        panesActions();
        tap('phone-panes-new-tab');
        const calls = (h.remotes.get(PAIRING_URL)?.calls ?? []).filter((call) => call.startsWith('tab:')).map((call) => JSON.parse(call.slice(4)) as Record<string, unknown>);
        expect(calls.map((call) => call['command'])).toEqual(['workspace-tab-select', 'workspace-tab-close', 'workspace-tab-new']);
        expect(calls.every((call) => call['workspace_id'] === REMOTE_WS)).toBe(true);
        expect(calls[1]).toMatchObject({ tab_id: REMOTE_TAB });
        expect(tabCommands(h).length).toBe(before);
    });
});

/**
 * B2 - the session dock (the composer and the prompt tray), the Text view, the keyboard's chrome
 * and the wide-pane banner, at the assembly (docs/phone-ui.md "The dock", "Wide panes"). The
 * dock's own rules (the held height, a lost answer, autoFocusComposer) are in
 * `phone/session/PhoneDock.test.tsx`.
 */
describe('the session dock, views and banner (B2)', () => {
    afterEach(() => {
        resetPrompts();
        resetSizeBannerDismissals();
    });

    function agentPane(h: Harness, fields: Record<string, unknown>): void {
        act(() => {
            const daemon = h.runtime.store.getState().daemon;
            const state = {
                ...daemon.state,
                workspaces: daemon.state.workspaces.map((workspace) => ({
                    ...workspace,
                    panes: workspace.panes.map((pane) => (pane.id === PANE_A ? { ...pane, ...fields } : pane))
                }))
            };
            h.runtime.store.getState().applySnapshot(daemon.seq + 1, state as never);
        });
    }

    const field = (): HTMLTextAreaElement => screen.getByTestId('phone-composer-field') as HTMLTextAreaElement;

    it('mounts the composer for a shell and for an agent pane, and none for a content or web pane', () => {
        const h = setup({ everyPaneType: true });
        expect(field().placeholder).toBe('Run a command');
        agentPane(h, { agentKind: 'claude' });
        expect(field().placeholder).toBe('Reply to Claude');
        tap('phone-panes-button');
        tap(`phone-pane-show-${PANE_MD}`);
        expect(screen.queryByTestId('phone-dock')).toBeNull();
        tap('phone-panes-button');
        tap(`phone-pane-show-${PANE_WEB}`);
        expect(screen.queryByTestId('phone-dock')).toBeNull();
    });

    it('steps the toolbar and the key bar aside while the composer has the keyboard, and takes the keyboard under the dock', async () => {
        // Always, so the bar is there to step aside before the composer is touched.
        writePhoneKeyBarMode('always');
        const h = setup();
        const bar = (): Element | null => document.querySelector('[data-terminal-key-bar]');
        await waitFor(() => expect(bar()).not.toBeNull());
        expect(screen.getByTestId('phone-session-toolbar')).toBeTruthy();
        expect(screen.queryByTestId('phone-keyboard-spacer')).toBeNull();

        // Focus alone (no keyboard yet, or a hardware one) moves nothing but the key bar, whose keys
        // would type into a pane the person is not typing into.
        act(() => field().focus());
        expect(bar()).toBeNull();
        expect(screen.getByTestId('phone-session-toolbar')).toBeTruthy();
        expect(screen.queryByTestId('phone-composer-accessory')).toBeNull();

        // The keyboard comes up over the window (iOS): the toolbar steps aside, the keys come.
        act(() => h.win?.raiseKeyboard(320));
        expect(screen.queryByTestId('phone-session-toolbar')).toBeNull();
        expect(screen.getByTestId('phone-keyboard-spacer')).toBeTruthy();
        expect(screen.getByTestId('phone-composer-accessory')).toBeTruthy();

        act(() => field().blur());
        act(() => h.win?.lowerKeyboard());
        expect(screen.getByTestId('phone-session-toolbar')).toBeTruthy();
        await waitFor(() => expect(bar()).not.toBeNull());
        expect(screen.queryByTestId('phone-keyboard-spacer')).toBeNull();
    });

    describe('the keyboard put away while the composer keeps its focus (device round 1)', () => {
        it('Android: the window grows back, the composer lets go, and the toolbar is back with no accessory row', async () => {
            const h = setup();
            await waitFor(() => expect(paneHandle(PANE_A)).not.toBeNull());
            act(() => field().focus());
            // Chrome on Android, `resizes-content`: the keyboard shrinks the window.
            act(() => h.win?.shrinkWindow(320));
            expect(screen.queryByTestId('phone-session-toolbar')).toBeNull();
            expect(screen.getByTestId('phone-composer-accessory')).toBeTruthy();

            // Android's back: the keyboard goes down and the textarea KEEPS its focus.
            act(() => h.win?.shrinkWindow(0));
            await waitFor(() => expect(screen.getByTestId('phone-session-toolbar')).toBeTruthy());
            expect(screen.queryByTestId('phone-composer-accessory')).toBeNull();
            expect(screen.queryByTestId('phone-keyboard-spacer')).toBeNull();
            expect(document.activeElement).not.toBe(field());
            expect(screen.getByTestId('phone-switcher-pill')).toBeTruthy();
        });

        it('iOS: the inset goes, the composer lets go, and the toolbar is back with no accessory row', async () => {
            const h = setup();
            await waitFor(() => expect(paneHandle(PANE_A)).not.toBeNull());
            act(() => field().focus());
            act(() => h.win?.raiseKeyboard(336));
            expect(screen.queryByTestId('phone-session-toolbar')).toBeNull();
            expect(screen.getByTestId('phone-composer-accessory')).toBeTruthy();

            act(() => h.win?.lowerKeyboard());
            await waitFor(() => expect(screen.getByTestId('phone-session-toolbar')).toBeTruthy());
            expect(screen.queryByTestId('phone-composer-accessory')).toBeNull();
            expect(document.activeElement).not.toBe(field());
        });

        it('a later back, with the keyboard already down, is the normal back: the sheet, then the session', async () => {
            const h = setup();
            await waitFor(() => expect(paneHandle(PANE_A)).not.toBeNull());
            await settleHistory();
            act(() => field().focus());
            act(() => h.win?.shrinkWindow(320));
            act(() => h.win?.shrinkWindow(0));
            await waitFor(() => expect(screen.getByTestId('phone-session-toolbar')).toBeTruthy());

            tap('phone-switcher-pill');
            expect(screen.getByTestId('phone-switcher')).toBeTruthy();
            await settleHistory();
            act(() => {
                window.history.back();
            });
            await settleHistory();
            expect(screen.queryByTestId('phone-switcher')).toBeNull();
            expect(screenOf()).toBe('session');
            act(() => {
                window.history.back();
            });
            await settleHistory();
            expect(screenOf()).not.toBe('session');
        });

        it('leaves a focused field alone while no keyboard has come up for it (a hardware keyboard)', async () => {
            setup();
            await waitFor(() => expect(paneHandle(PANE_A)).not.toBeNull());
            act(() => field().focus());
            await settleHistory();
            expect(document.activeElement).toBe(field());
            expect(screen.getByTestId('phone-session-toolbar')).toBeTruthy();
        });
    });

    describe('one way to type: the composer, and ⌨ for raw typing (device round 1)', () => {
        const bar = (): Element | null => document.querySelector('[data-terminal-key-bar]');
        const typing = (): string | null => screen.getByTestId('phone-content').getAttribute('data-phone-typing');
        const engine = (): Element | null => document.querySelector(`[data-testid="pane-body-${PANE_A}"] textarea`);

        it('opens every terminal pane in compose mode: the composer leads with ⌨, no key bar under Auto, and the accessory row has no Keys', async () => {
            const h = setup();
            await waitFor(() => expect(paneHandle(PANE_A)).not.toBeNull());
            expect(typing()).toBe('compose');
            expect(screen.getByTestId('phone-composer-keys').getAttribute('aria-label')).toBe('Type into the terminal');
            expect(bar()).toBeNull();
            act(() => field().focus());
            act(() => h.win?.raiseKeyboard(320));
            expect(screen.getByTestId('phone-composer-accessory')).toBeTruthy();
            expect(screen.queryByTestId('phone-composer-key-keys')).toBeNull();
        });

        it('⌨ swaps the composer for the key bar with Done, gives the engine the caret in the tap, and remembers the pane in raw mode', async () => {
            setup();
            await waitFor(() => expect(paneHandle(PANE_A)).not.toBeNull());
            engineTextarea(PANE_A);
            tap('phone-composer-keys');
            expect(typing()).toBe('raw');
            expect(document.activeElement).toBe(engine());
            expect(screen.queryByTestId('phone-composer')).toBeNull();
            await waitFor(() => expect(bar()).not.toBeNull());
            expect(document.querySelector('[data-terminal-key="done"]')).not.toBeNull();
            // The keyboard toggle stays (Hide puts the keyboard away and stays raw).
            expect(document.querySelector('[data-terminal-key="hide-keyboard"]')).not.toBeNull();
            expect(localStorage.getItem(TYPING_MODE_KEY)).toBe(JSON.stringify([`origin/${PANE_A}`]));
        });

        it('Done goes back to compose: the engine lets go, the bar goes and the composer is back', async () => {
            setup();
            await waitFor(() => expect(paneHandle(PANE_A)).not.toBeNull());
            engineTextarea(PANE_A);
            tap('phone-composer-keys');
            await waitFor(() => expect(bar()).not.toBeNull());
            fireEvent.click(document.querySelector('[data-terminal-key="done"]') as HTMLElement);
            expect(typing()).toBe('compose');
            expect(document.activeElement).not.toBe(engine());
            expect(screen.getByTestId('phone-composer')).toBeTruthy();
            await waitFor(() => expect(bar()).toBeNull());
            expect(localStorage.getItem(TYPING_MODE_KEY)).toBeNull();
        });

        /*
         * The shell hands its phone window to the key bar and the dock but a pane body reads the
         * page's own window, which in jsdom is a desktop; `?form=phone` is the override a real page
         * can carry too (`chrome/form-factor.ts`), so the terminal's touch handling is bound.
         */
        const asPhonePage = (): (() => void) => {
            const before = window.location.href;
            window.history.replaceState(window.history.state, '', '?form=phone');
            return () => window.history.replaceState(window.history.state, '', before);
        };
        /**
         * The pane's engine is up. Its touch listeners are bound per engine (a restart builds a
         * fresh one), so a gesture that straddles the switch from loading to live has no start on
         * the listener that sees its end, and is no tap: wait for live before touching.
         */
        const terminalLive = async (): Promise<void> => {
            await waitFor(() => expect(paneHandle(PANE_A)?.root()?.getAttribute('data-terminal-status')).toBe('live'));
        };
        /** One finger on the shown pane's terminal, at the host's capture listeners. */
        const touchTerminal = (type: 'touchstart' | 'touchmove' | 'touchend', y: number): Event => {
            const host = paneHandle(PANE_A)?.root()?.querySelector('[data-terminal-host]');
            if (!(host instanceof HTMLElement)) throw new Error('no terminal host');
            const event = new Event(type, { bubbles: true, cancelable: true });
            const point = { clientX: 120, clientY: y };
            Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [point] });
            Object.defineProperty(event, 'changedTouches', { value: [point] });
            act(() => {
                host.dispatchEvent(event);
            });
            return event;
        };

        it('offers a Codex web link on the phone in compose mode without clicking it on the host', async () => {
            onTestFinished(asPhonePage());
            const h = setup();
            agentPane(h, { agentKind: 'codex' });
            await terminalLive();
            const host = screen.getByTestId('phone-content').querySelector<HTMLElement>('[data-terminal-host]')!;
            host.getBoundingClientRect = () => new DOMRect(0, 0, 390, 640);
            act(() => h.socket().emit({
                type: 'pane-modes',
                paneID: PANE_A,
                modes: { applicationCursorKeys: false, bracketedPaste: false, mouseTracking: 'any', mouseFormat: 'sgr' }
            }));
            vi.spyOn(h.renderers.last(), 'hasHyperlinkAt').mockReturnValue(true);
            const sentClick = () => h.socket().frames.some((frame) => decodePtyFrame(frame)?.type === PTY_FRAME_TYPES.inputDirect);
            expect(bar()).toBeNull();
            touchTerminal('touchstart', 100);
            touchTerminal('touchend', 100);
            const probes = h.commands().filter((command) => command['command'] === 'probe-terminal-target');
            expect(probes).toHaveLength(1);
            expect(probes[0]).toMatchObject({ pane_id: PANE_A });
            expect(sentClick()).toBe(false);

            const url = 'https://github.com/example/project/pull/123?diff=split#review';
            h.answer('probe-terminal-target', { ok: true, opened: 'external', source: 'hyperlink', url });
            const open = await screen.findByRole('link', { name: `Open ${url}` });
            expect(open.getAttribute('href')).toBe(url);
            expect(open.getAttribute('target')).toBe('_blank');
            expect(open.getAttribute('rel')).toBe('noopener noreferrer');
            expect(screen.getByText('Copy link')).toBeTruthy();
            expect(typing()).toBe('compose');
            expect(bar()).toBeNull();
            expect(sentClick()).toBe(false);
            expect(h.commands().some((command) => command['command'] === 'open-terminal-target')).toBe(false);
        });

        it('a plain tap on the terminal does what ⌨ does: raw mode, remembered, the engine s caret in the tap (the owner, 2026-12-01)', async () => {
            onTestFinished(asPhonePage());
            setup();
            await waitFor(() => expect(paneHandle(PANE_A)).not.toBeNull());
            await terminalLive();
            engineTextarea(PANE_A);
            touchTerminal('touchstart', 400);
            const end = touchTerminal('touchend', 400);
            expect(end.defaultPrevented).toBe(true);
            // In the tap itself, which is what raises a phone's keyboard.
            expect(typing()).toBe('raw');
            expect(document.activeElement).toBe(engine());
            expect(screen.queryByTestId('phone-composer')).toBeNull();
            await waitFor(() => expect(bar()).not.toBeNull());
            expect(document.querySelector('[data-terminal-key="done"]')).not.toBeNull();
            expect(localStorage.getItem(TYPING_MODE_KEY)).toBe(JSON.stringify([`origin/${PANE_A}`]));
            // …and Done goes back to the text box, as after ⌨.
            fireEvent.click(document.querySelector('[data-terminal-key="done"]') as HTMLElement);
            expect(typing()).toBe('compose');
            expect(document.activeElement).not.toBe(engine());
        });

        it('a drag on the terminal scrolls and switches nothing', async () => {
            onTestFinished(asPhonePage());
            setup();
            await waitFor(() => expect(paneHandle(PANE_A)).not.toBeNull());
            await terminalLive();
            engineTextarea(PANE_A);
            touchTerminal('touchstart', 300);
            touchTerminal('touchmove', 360);
            const end = touchTerminal('touchend', 360);
            expect(end.defaultPrevented).toBe(true);
            expect(typing()).toBe('compose');
            expect(document.activeElement).not.toBe(engine());
            expect(screen.getByTestId('phone-composer')).toBeTruthy();
        });

        it('in raw mode the toolbar steps aside while the keyboard is up; with it put away the toolbar is back and the bar stays', async () => {
            const h = setup();
            await waitFor(() => expect(paneHandle(PANE_A)).not.toBeNull());
            engineTextarea(PANE_A);
            tap('phone-composer-keys');
            // Android's way: the keyboard shrinks the window.
            act(() => h.win?.shrinkWindow(320));
            expect(screen.queryByTestId('phone-session-toolbar')).toBeNull();
            // Android's back: the keyboard goes, the caret stays in the engine's textarea.
            act(() => h.win?.shrinkWindow(0));
            await waitFor(() => expect(screen.getByTestId('phone-session-toolbar')).toBeTruthy());
            // Still raw: arrows and Enter answer a menu with the keyboard down.
            expect(typing()).toBe('raw');
            expect(bar()).not.toBeNull();
            expect(screen.queryByTestId('phone-composer')).toBeNull();
        });

        it('reopens a pane left in raw mode in raw mode, after a root and after a reload', async () => {
            const h = setup({ storage: {} });
            await waitFor(() => expect(paneHandle(PANE_A)).not.toBeNull());
            tap('phone-composer-keys');
            expect(typing()).toBe('raw');
            agentPane(h, { agentKind: 'claude' });
            // A root and back keeps it: the choice is the pane's, kept on the phone.
            openWorkspace(W1);
            await waitFor(() => expect(typing()).toBe('raw'));
            cleanup();
            setup();
            await waitFor(() => expect(typing()).toBe('raw'));
        });

        it('offers Keys at the foot of the prompt tray, and the tray is back after Done while the prompt waits', async () => {
            const h = setup();
            agentPane(h, { status: 'waitingForInput', agentKind: 'claude' });
            await waitFor(() => expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(true));
            h.answer('pane-capture', {
                ok: true,
                revision: 3,
                text: ['Do you want to proceed?', '❯ 1. Yes', '  2. No, and tell Claude what to do differently (esc)'].join('\n')
            });
            await waitFor(() => expect(screen.getByTestId('phone-tray')).toBeTruthy());
            engineTextarea(PANE_A);
            tap('phone-tray-keys');
            expect(typing()).toBe('raw');
            expect(screen.queryByTestId('phone-tray')).toBeNull();
            await waitFor(() => expect(bar()).not.toBeNull());
            fireEvent.click(document.querySelector('[data-terminal-key="done"]') as HTMLElement);
            expect(screen.getByTestId('phone-tray')).toBeTruthy();
        });

        it('under Always shows the bar in compose mode too, above the composer and without a keyboard toggle', async () => {
            writePhoneKeyBarMode('always');
            setup();
            await waitFor(() => expect(bar()).not.toBeNull());
            expect(typing()).toBe('compose');
            expect(screen.getByTestId('phone-composer')).toBeTruthy();
            expect(document.querySelector('[data-terminal-key="hide-keyboard"]')).toBeNull();
            expect(document.querySelector('[data-terminal-key="done"]')).toBeNull();
        });
    });

    it('draws no bar at all under Never, and today’s bar under Always, from the choice kept on the phone', async () => {
        writePhoneKeyBarMode('never');
        setup();
        const bar = (): Element | null => document.querySelector('[data-terminal-key-bar]');
        await waitFor(() => expect(paneHandle(PANE_A)).not.toBeNull());
        engineTextarea(PANE_A);
        act(() => paneHandle(PANE_A)?.showKeyboard());
        act(() => {
            document.documentElement.dataset['keyboardViewport'] = 'resizes-visual';
        });
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
        });
        expect(bar()).toBeNull();
        act(() => writePhoneKeyBarMode('always'));
        await waitFor(() => expect(bar()).not.toBeNull());
        act(() => (document.activeElement as HTMLElement).blur());
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
        });
        expect(bar()).not.toBeNull();
        delete document.documentElement.dataset['keyboardViewport'];
    });

    it('closes the Ctrl panel with Back first, then a sheet, then the session', async () => {
        writePhoneKeyBarMode('always');
        setup();
        const ctrl = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-terminal-key="ctrl"]');
        const panel = (): Element | null => document.querySelector('[data-terminal-key-panel]');
        await waitFor(() => expect(ctrl()).not.toBeNull());
        const sessionDepth = navHistoryDepth(window.history.state);
        expect(sessionDepth).toBeGreaterThan(0);
        const press = (type: 'pointerdown' | 'pointerup'): void => {
            const target = ctrl();
            if (target === null) throw new Error('no Ctrl key');
            const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 30, clientY: 800 });
            Object.defineProperty(event, 'pointerId', { value: 1 });
            Object.defineProperty(event, 'pointerType', { value: 'touch' });
            act(() => {
                fireEvent(target, event);
            });
        };
        // Hold Ctrl: the panel opens and takes one history entry, which carries the session's depth,
        // so the stack reads it as the screen it is on (never as the page's own entry).
        press('pointerdown');
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 600));
        });
        press('pointerup');
        expect(panel()).not.toBeNull();
        expect(window.history.state).toMatchObject({ 'kelpi.phone.key-panel': true });
        expect(navHistoryDepth(window.history.state)).toBe(sessionDepth);

        // Back closes the panel, and only the panel.
        act(() => {
            window.history.back();
        });
        await waitFor(() => expect(panel()).toBeNull());
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
        });
        expect(screenOf()).toBe('session');
        expect(navHistoryDepth(window.history.state)).toBe(sessionDepth);

        // A sheet next: Back closes it and leaves the session.
        tap('phone-switcher-pill');
        expect(screen.getByTestId('phone-switcher')).toBeTruthy();
        await waitFor(() => expect(navHistoryDepth(window.history.state)).toBe(sessionDepth + 1));
        act(() => {
            window.history.back();
        });
        await waitFor(() => expect(screen.queryByTestId('phone-switcher')).toBeNull());
        expect(screenOf()).toBe('session');

        // And then the session.
        act(() => {
            window.history.back();
        });
        await waitFor(() => expect(screenOf()).not.toBe('session'));
    });

    it('names the pane with naming.ts everywhere: the header says the agent and its task, the Panes tile its name', () => {
        const h = setup();
        agentPane(h, { agentKind: 'claude', title: '✳ Fix the flaky rotation tests', workingDirectory: '/Users/ben/code/paddock' });
        expect(screen.getByTestId('phone-pane-title').textContent).toBe('Claude · Fix the flaky rotation tests');
        tap('phone-panes-button');
        // The Panes tile is the pane's name alone (the task is the header's).
        const name = within(screen.getByTestId('phone-panes')).getByTestId(`phone-pane-show-${PANE_A}-name`);
        expect(name.textContent).toBe('Claude');
        // A title that is only where the shell is never names a pane, here or in the header.
        agentPane(h, { agentKind: null, title: '~/code/paddock', workingDirectory: '/Users/ben/code/paddock' });
        expect(within(screen.getByTestId('phone-panes')).getByTestId(`phone-pane-show-${PANE_A}`).textContent).not.toContain('~/code');
        expect(screen.getByTestId('phone-pane-title').textContent).toBe('Terminal');
    });

    it('gives the key bar the shown pane’s agent kind, so Claude and Codex panes get their own keys', async () => {
        writePhoneKeyBarMode('always');
        const h = setup();
        const bar = (): Element | null => document.querySelector('[data-terminal-key-bar]');
        await waitFor(() => expect(bar()?.getAttribute('data-key-set')).toBe('shell'));
        agentPane(h, { agentKind: 'claude' });
        await waitFor(() => expect(bar()?.getAttribute('data-key-set')).toBe('claude'));
        expect(document.querySelector('[data-terminal-key="shift"]')).not.toBeNull();
        agentPane(h, { agentKind: 'codex' });
        await waitFor(() => expect(bar()?.getAttribute('data-key-set')).toBe('codex'));
        expect(document.querySelector('[data-terminal-key="ctrl-g"]')).not.toBeNull();
    });

    it('steps the chrome aside for the Text view’s Find field too, and lets it go with its keyboard', async () => {
        const h = setup();
        tap('phone-more');
        tap('phone-menu-select-text');
        tap('phone-text-view-find-open');
        const find = (): HTMLInputElement => screen.getByTestId('phone-text-view-find-field') as HTMLInputElement;
        act(() => find().focus());
        act(() => h.win?.raiseKeyboard(320));
        expect(screen.queryByTestId('phone-session-toolbar')).toBeNull();
        expect(screen.getByTestId('phone-keyboard-spacer')).toBeTruthy();
        tap('phone-text-view-find-done');
        expect(screen.getByTestId('phone-session-toolbar')).toBeTruthy();

        tap('phone-text-view-find-open');
        // Find focuses its field a frame after it opens; let that land first.
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 40));
        });
        act(() => find().focus());
        expect(screen.queryByTestId('phone-session-toolbar')).toBeNull();
        // The keyboard put away with the field still focused (Android's back).
        act(() => h.win?.lowerKeyboard());
        await waitFor(() => expect(screen.getByTestId('phone-session-toolbar')).toBeTruthy());
        expect(document.activeElement).not.toBe(find());
    });

    it('answers a persistent grant only on a second tap, marks what was sent, and clears when the screen moves on', async () => {
        const h = setup();
        agentPane(h, { status: 'waitingForInput', agentKind: 'claude' });
        await waitFor(() => expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(true));
        h.answer('pane-capture', {
            ok: true,
            revision: 12,
            text: [
                '╭────────────────────────────────────────╮',
                '│ Bash command                           │',
                '│                                        │',
                '│   node --test test/grazing.test.js     │',
                '│   Run the grazing maths tests          │',
                '│                                        │',
                '│ Do you want to proceed?                │',
                '│ ❯ 1. Yes                               │',
                "│   2. Yes, and don't ask again for node --test commands │",
                '│   3. No, and tell Claude what to do differently (esc) │',
                '╰────────────────────────────────────────╯'
            ].join('\n')
        });
        await waitFor(() => expect(screen.getByTestId('phone-tray-title').textContent).toBe('Run this command?'));
        expect(screen.getByTestId('phone-tray-command').textContent).toBe('node --test test/grazing.test.js');
        const grant = (): HTMLElement => screen.getByTestId('phone-tray-answer-2');
        expect(grant().getAttribute('data-grant')).toBe('true');
        expect(within(grant()).getByTestId('phone-tray-grant-allows').textContent).toBe('Allows every node --test command in test. Tap, then confirm.');

        tap('phone-tray-answer-2');
        expect(grant().textContent).toContain('Tap again to allow always');
        expect(screen.getByTestId('phone-tray').getAttribute('data-tray-state')).toBe('confirm');
        expect(h.commands().some((command) => command['command'] === 'pane-send-key')).toBe(false);
        tap('phone-tray-answer-2');
        expect(h.commands().find((command) => command['command'] === 'pane-send-key')).toMatchObject({ target: PANE_A, key: '2', if_revision: 12 });
        expect(grant().getAttribute('data-state')).toBe('sending');
        expect(screen.getByTestId('phone-tray-answer-1').getAttribute('data-state')).toBe('dimmed');
        h.answer('pane-send-key', { ok: true, key: '2', revision: 12 });
        await waitFor(() => expect(screen.getByTestId('phone-tray-status').textContent).toBe('Sent'));
        expect(grant().getAttribute('data-state')).toBe('sent');

        // The screen moves on: the pane stops waiting, and the tray goes.
        agentPane(h, { status: 'running' });
        await waitFor(() => expect(screen.queryByTestId('phone-tray')).toBeNull());
        expect(screen.getByTestId('phone-dock').getAttribute('data-dock')).toBe('composer');
    });

    it('hands "No, and tell Claude" to the composer inside the tap, holding Send until the menu has gone', async () => {
        const h = setup();
        agentPane(h, { status: 'waitingForInput', agentKind: 'claude' });
        await waitFor(() => expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(true));
        h.answer('pane-capture', {
            ok: true,
            revision: 3,
            text: ['Do you want to make this edit to grazing.js?', '❯ 1. Yes', '  2. No, and tell Claude what to do differently (esc)'].join('\n')
        });
        await waitFor(() => screen.getByTestId('phone-tray-answer-2'));
        expect(screen.getByTestId('phone-tray-title').textContent).toBe('Do you want to make this edit to grazing.js?');
        tap('phone-tray-answer-2');
        expect(h.commands().find((command) => command['command'] === 'pane-send-key')).toMatchObject({ key: '2', if_revision: 3 });
        // At once: the tray has gone, the composer has the focus, and its Send is held.
        expect(screen.queryByTestId('phone-tray')).toBeNull();
        expect(document.activeElement).toBe(field());
        expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Waiting for Claude to leave the prompt…');
        fireEvent.change(field(), { target: { value: 'use the paddock colour' } });
        expect((screen.getByTestId('phone-composer-send') as HTMLButtonElement).disabled).toBe(true);

        // Claude leaves its menu: the pane stops waiting, and the composer is live.
        agentPane(h, { status: 'running' });
        await waitFor(() => expect((screen.getByTestId('phone-composer-steer') as HTMLButtonElement).disabled).toBe(false));
        expect(document.activeElement).toBe(field());
    });

    it('says the prompt changed and shows the new one when the prompt moved before the answer', async () => {
        const h = setup();
        agentPane(h, { status: 'waitingForInput', agentKind: 'claude' });
        await waitFor(() => expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(true));
        h.answer('pane-capture', { ok: true, revision: 5, text: ['Run this?', '❯ 1. Yes', '  2. No'].join('\n') });
        await waitFor(() => screen.getByTestId('phone-tray-answer-1'));
        tap('phone-tray-answer-1');
        h.answer('pane-send-key', { ok: false, error: 'screen changed', code: 'SCREEN_CHANGED', revision: 6 });
        await waitFor(() => expect(h.commands().filter((command) => command['command'] === 'pane-capture')).toHaveLength(2));
        h.answer('pane-capture', { ok: true, revision: 6, text: ['Run that instead?', '❯ 1. Yes', '  2. No'].join('\n') });
        await waitFor(() => expect(screen.getByTestId('phone-tray-status').textContent).toBe('The prompt changed. Check it again.'));
        expect(screen.getByTestId('phone-tray').getAttribute('data-tray-state')).toBe('ready');
        expect(h.commands().filter((command) => command['command'] === 'pane-send-key')).toHaveLength(1);
    });

    it('answers from the tray again at the new revision when only the screen around the prompt moved', async () => {
        const h = setup();
        agentPane(h, { status: 'waitingForInput', agentKind: 'claude' });
        await waitFor(() => expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(true));
        const menu = ['Run this?', '❯ 1. Yes', '  2. No'].join('\n');
        h.answer('pane-capture', { ok: true, revision: 5, text: menu });
        await waitFor(() => screen.getByTestId('phone-tray-answer-1'));
        tap('phone-tray-answer-1');
        h.answer('pane-send-key', { ok: false, error: 'screen changed', code: 'SCREEN_CHANGED', revision: 6 });
        await waitFor(() => expect(h.commands().filter((command) => command['command'] === 'pane-capture')).toHaveLength(2));
        h.answer('pane-capture', { ok: true, revision: 6, text: menu });
        await waitFor(() => expect(h.commands().filter((command) => command['command'] === 'pane-send-key')).toHaveLength(2));
        expect(h.commands().filter((command) => command['command'] === 'pane-send-key')[1]).toMatchObject({ key: '1', if_revision: 6 });
    });

    it('reads a MUTED workspace’s waiting pane too, so its menu still gets the tray and never a live composer', async () => {
        const h = setup();
        act(() => {
            const daemon = h.runtime.store.getState().daemon;
            const state = {
                ...daemon.state,
                workspaces: daemon.state.workspaces.map((workspace) => ({
                    ...workspace,
                    muted: true,
                    panes: workspace.panes.map((pane) => (pane.id === PANE_A ? { ...pane, status: 'waitingForInput' as const, agentKind: 'claude' as const } : pane))
                }))
            };
            h.runtime.store.getState().applySnapshot(daemon.seq + 1, state as never);
        });
        // Before the screen is read, nothing can be sent.
        expect((screen.getByTestId('phone-composer-send') as HTMLButtonElement).disabled).toBe(true);
        await waitFor(() => expect(h.commands().some((command) => command['command'] === 'pane-capture' && command['target'] === PANE_A)).toBe(true));
        h.answer('pane-capture', { ok: true, revision: 4, text: ['Do you want to proceed?', '❯ 1. Yes', '  2. No'].join('\n') });
        await waitFor(() => expect(screen.getByTestId('phone-dock').getAttribute('data-dock')).toBe('tray'));
        expect(screen.getByTestId('phone-dock-composer').hasAttribute('inert')).toBe(true);
        // Muted still means quiet: nothing counts it as waiting elsewhere.
        expect(screen.getByTestId('phone-pane-status').getAttribute('data-waiting')).toBe('false');
    });

    it('offers a [y/N] question as No, then Yes, with its default filled', async () => {
        const h = setup();
        agentPane(h, { status: 'waitingForInput', agentKind: 'codex' });
        await waitFor(() => expect(h.commands().some((command) => command['command'] === 'pane-capture')).toBe(true));
        h.answer('pane-capture', { ok: true, revision: 2, text: 'Plan: 0 to add, 1 to change.\n\nDo you want to perform these actions in workspace "prod"? [y/N] ' });
        await waitFor(() => screen.getByTestId('phone-tray-answer-n'));
        expect(trayAnswers().map((button) => button.textContent)).toEqual(['nNo', 'yYes']);
        // The capital letter is the default, and the default is the filled answer.
        expect(screen.getByTestId('phone-tray-answer-n').getAttribute('data-primary')).toBe('true');
        expect(screen.getByTestId('phone-tray-answer-y').getAttribute('data-primary')).toBeNull();
        expect(screen.getByTestId('phone-tray-title').textContent).toBe('Do you want to perform these actions in workspace "prod"?');
    });

    /*
     * Device round 3 (owner: "this looks the exact same besides one not having colours"): the
     * header's Terminal/Text toggle is gone, and reading the pane is the pane's actions. The Text
     * view is a temporary mode they open, one history entry over the session, never remembered.
     */
    describe('reading the pane from its actions (device round 3)', () => {
        const sessionView = (): string | null => screen.getByTestId('phone-session').getAttribute('data-session-view');
        const depth = (): number => navHistoryDepth(window.history.state);
        /**
         * The history lands where the stack is. A traversal of ours lands a task later, and under
         * load later than `settleHistory`'s beat, so these wait for the depth itself: a test that
         * ends with one in flight would hand its popstate to the next test's shell.
         */
        const historyAt = async (expected: number): Promise<void> => {
            await waitFor(() => expect(depth()).toBe(expected));
        };
        // A traversal a test before this block left behind lands on nobody, not on this block's shell.
        beforeEach(async () => {
            await new Promise((resolve) => setTimeout(resolve, 30));
        });

        it('Find… opens the Text view over the one mounted terminal with Find’s field focused, and Find’s Done is the way back', async () => {
            setup();
            await historyAt(1);
            const terminal = screen.getByTestId(`pane-body-${PANE_A}`);
            tap('phone-more');
            tap('phone-menu-find');
            expect(screen.queryByTestId('phone-menu')).toBeNull();
            expect(sessionView()).toBe('text');
            expect(screen.getByTestId('phone-session-text-view')).toBeTruthy();
            // Focused inside the tap, so a phone raises the keyboard for it.
            expect(document.activeElement).toBe(screen.getByTestId('phone-text-view-find-field'));
            expect(screen.getByTestId('phone-text-view-find-done').getAttribute('aria-label')).toBe('Done, back to the terminal');
            // The terminal is still mounted under the text, hidden, never rebuilt; the composer stays.
            expect(screen.getByTestId(`pane-body-${PANE_A}`)).toBe(terminal);
            expect(screen.getByTestId('phone-session-content').style.visibility).toBe('hidden');
            expect(screen.getByTestId('phone-composer')).toBeTruthy();
            // The menu's history entry became the view's: one entry over the session.
            await settleHistory();
            expect(depth()).toBe(2);
            expect(screen.getByTestId('phone-back').getAttribute('aria-label')).toBe('Back to the terminal');

            tap('phone-text-view-find-done');
            expect(sessionView()).toBe('terminal');
            expect(screen.queryByTestId('phone-text-view')).toBeNull();
            expect(screen.getByTestId('phone-session-content').style.visibility).toBe('');
            expect(screen.getByTestId(`pane-body-${PANE_A}`)).toBe(terminal);
            await historyAt(1);
            expect(screenOf()).toBe('session');
        });

        it('Select text opens the Text view without Find, says how to select, and the strip’s Done returns to the terminal', async () => {
            setup();
            await historyAt(1);
            tap('phone-more');
            tap('phone-menu-select-text');
            expect(sessionView()).toBe('text');
            expect(screen.queryByTestId('phone-text-view-find')).toBeNull();
            expect(screen.getByTestId('phone-text-view-notice').textContent).toBe('Touch and hold the text to select it.');
            // No keyboard: nothing in the view took the caret.
            expect(document.activeElement?.tagName).not.toBe('INPUT');
            // The view's own tools are all still there, with Done at the end.
            const tools = within(screen.getByTestId('phone-text-view-tools'))
                .getAllByRole('button')
                .map((button) => button.getAttribute('data-testid'));
            expect(tools).toEqual(['phone-text-view-copy', 'phone-text-view-find-open', 'phone-text-view-smaller', 'phone-text-view-larger', 'phone-text-view-done']);
            // A Find opened from the strip closes back to the strip, not to the terminal.
            tap('phone-text-view-find-open');
            tap('phone-text-view-find-done');
            expect(sessionView()).toBe('text');
            tap('phone-text-view-done');
            expect(sessionView()).toBe('terminal');
            await historyAt(1);
        });

        it('is a history entry of its own: the back gesture leaves the Text view for the terminal, not the session', async () => {
            setup();
            await historyAt(1);
            tap('phone-more');
            tap('phone-menu-find');
            await historyAt(2);
            act(() => {
                window.history.back();
            });
            await waitFor(() => expect(sessionView()).toBe('terminal'));
            expect(screenOf()).toBe('session');
            expect(screen.queryByTestId('phone-text-view')).toBeNull();
            // The next back leaves the session, as it always did.
            act(() => {
                window.history.back();
            });
            await waitFor(() => expect(screenOf()).toBe('inbox'));
            await historyAt(0);
        });

        it('returns to the terminal when the session shows another pane, and lets its history entry go', async () => {
            const h = setup();
            await historyAt(1);
            tap('phone-more');
            tap('phone-menu-select-text');
            expect(sessionView()).toBe('text');
            tap('phone-panes-button');
            tap(`phone-pane-show-${PANE_B}`);
            expect(screen.getByTestId('phone-switcher-pill').getAttribute('data-pane-id')).toBe(PANE_B);
            expect(sessionView()).toBe('terminal');
            expect(screen.queryByTestId('phone-text-view')).toBeNull();
            // The switcher's entry and the Text view's both go: the session's alone is left.
            await historyAt(1);
            // …and the same when the first pane comes back: nothing remembers the text.
            act(() => h.runtime.store.getState().setFocusEcho(W1, PANE_A));
            expect(screen.getByTestId('phone-switcher-pill').getAttribute('data-pane-id')).toBe(PANE_A);
            expect(sessionView()).toBe('terminal');
        });

        it('always opens a session in the terminal: leaving drops the Text view, and an old remembered choice of Text is not read', async () => {
            setup();
            await historyAt(1);
            tap('phone-more');
            tap('phone-menu-select-text');
            expect(sessionView()).toBe('text');
            // ‹ goes back one step, as the gesture does: the terminal, then the root.
            tap('phone-back');
            expect(sessionView()).toBe('terminal');
            tap('phone-back');
            expect(screenOf()).toBe('inbox');
            tap('phone-root-workspaces');
            tap(`phone-workspace-row-${W1}`);
            expect(sessionView()).toBe('terminal');
            await historyAt(1);
            cleanup();
            // The toggle's per-kind memory (`kelpi.phone.session-view`) from before round 3.
            localStorage.setItem('kelpi.phone.session-view', JSON.stringify({ shell: 'text', agent: 'text' }));
            try {
                setup();
                expect(sessionView()).toBe('terminal');
                expect(screen.queryByTestId('phone-text-view')).toBeNull();
            } finally {
                localStorage.removeItem('kelpi.phone.session-view');
            }
        });

        it('⌨ from the Text view brings the terminal back first, so raw typing has a terminal to type into', async () => {
            setup();
            await waitFor(() => expect(paneHandle(PANE_A)).not.toBeNull());
            await historyAt(1);
            engineTextarea(PANE_A);
            tap('phone-more');
            tap('phone-menu-select-text');
            tap('phone-composer-keys');
            expect(sessionView()).toBe('terminal');
            expect(screen.getByTestId('phone-content').getAttribute('data-phone-typing')).toBe('raw');
            await historyAt(1);
        });

        it('offers no reading actions for a pane that is not a terminal', () => {
            const h = setup({ everyPaneType: true });
            // The daemon's focus is the shown pane; moved here without a sheet, so no history moves.
            act(() => h.runtime.store.getState().setFocusEcho(W1, PANE_MD));
            expect(screen.getByTestId('phone-switcher-pill').getAttribute('data-pane-id')).toBe(PANE_MD);
            tap('phone-more');
            expect(screen.queryByTestId('phone-menu-find')).toBeNull();
            expect(screen.queryByTestId('phone-menu-copy-output')).toBeNull();
            expect(screen.queryByTestId('phone-menu-select-text')).toBeNull();
        });

        describe('Copy last output', () => {
            const writeText = vi.fn((_text: string) => Promise.resolve());
            afterEach(() => {
                writeText.mockClear();
                delete (navigator as { clipboard?: unknown }).clipboard;
            });

            /** Answer every `pane-capture` sent since `from` with `text`, as the daemon would. */
            function answerCaptures(h: Harness, from: number, text: string): void {
                const asked = h
                    .sent()
                    .slice(from)
                    .filter((message) => message['type'] === 'command' && (message['payload'] as Record<string, unknown>)['command'] === 'pane-capture');
                expect(asked.map((message) => (message['payload'] as Record<string, unknown>)['target'])).toEqual([PANE_A, PANE_A]);
                act(() => {
                    for (const message of asked) h.socket().emit({ type: 'command-reply', id: message['id'] as string, reply: { ok: true, text, revision: 7, alt_screen: false } });
                });
            }

            it('copies what the last command printed without opening the Text view, and says so in a toast', async () => {
                Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
                const h = setup();
                await historyAt(1);
                const from = h.sent().length;
                tap('phone-more');
                tap('phone-menu-copy-output');
                expect(screen.queryByTestId('phone-menu')).toBeNull();
                expect(sessionView()).toBe('terminal');
                answerCaptures(h, from, ['$ npm test', '✔ 12 passed', '✖ 1 failed', '$ '].join('\n'));
                await waitFor(() => expect(writeText).toHaveBeenCalledWith('✔ 12 passed\n✖ 1 failed'));
                const toast = await screen.findByTestId('toast-phone-copy-output');
                expect(toast.textContent).toBe('Copied the last output2 lines');
                expect(sessionView()).toBe('terminal');
                // Only the menu's entry came and went.
                await historyAt(1);
            });

            it('says clearly when there was nothing to copy, and leaves the clipboard alone', async () => {
                Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
                const h = setup();
                await historyAt(1);
                const from = h.sent().length;
                tap('phone-more');
                tap('phone-menu-copy-output');
                answerCaptures(h, from, 'studio:api ben$ ');
                const toast = await screen.findByTestId('toast-phone-copy-output');
                expect(toast.textContent).toBe('Nothing to copyThis pane has no output yet. The clipboard is unchanged.');
                expect(writeText).not.toHaveBeenCalled();
                await historyAt(1);
            });
        });
    });

    it('shows the wide-pane banner while another window owns the size and the pane is clipped, with Fit and a dismissal that holds until the clip grows', () => {
        const h = setup();
        act(() => {
            h.socket().emit({ type: 'size-control', ownerClientID: 'another-window' });
        });
        expect(screen.queryByTestId('phone-size-banner')).toBeNull();

        let clip = { cols: 112, rows: 0 };
        const root = document.createElement('div');
        root.setAttribute('data-terminal-mirror', '160x40');
        const handle: TerminalPaneHandle = {
            selection: () => '',
            write: () => undefined,
            root: () => root,
            dispatchKey: () => false,
            pasteText: () => false,
            showKeyboard: () => undefined,
            hideKeyboard: () => undefined,
            cellHeight: () => 0,
            focusedOnScreen: () => true,
            mirrorClip: () => clip
        };
        let release = (): void => undefined;
        act(() => {
            release = registerTerminalPane(PANE_A, handle);
        });
        try {
            const banner = screen.getByTestId('phone-size-banner');
            expect(banner.textContent).toContain('Sized for another window. 112 of 160 columns are off to the right.');
            tap('phone-size-banner-fit');
            expect(h.lastOfType('take-size-control')).toEqual({ type: 'take-size-control' });

            tap('phone-size-banner-dismiss');
            expect(screen.queryByTestId('phone-size-banner')).toBeNull();
            // The same clip again says nothing new; a bigger one does.
            act(() => notifyTerminalPanes());
            expect(screen.queryByTestId('phone-size-banner')).toBeNull();
            clip = { cols: 120, rows: 0 };
            act(() => notifyTerminalPanes());
            expect(screen.getByTestId('phone-size-banner').textContent).toContain('120 of 160 columns');

            // Not over the Text view, which reflows.
            tap('phone-more');
            tap('phone-menu-select-text');
            expect(screen.queryByTestId('phone-size-banner')).toBeNull();
            tap('phone-text-view-done');
            expect(screen.getByTestId('phone-size-banner')).toBeTruthy();

            // This phone takes the size back: no banner.
            act(() => {
                h.socket().emit({ type: 'size-control', ownerClientID: 'client-1' });
            });
            expect(screen.queryByTestId('phone-size-banner')).toBeNull();
        } finally {
            act(() => {
                release();
            });
        }
    });
});

describe('deleting a workspace (2026-12-11)', () => {
    const pill = (): HTMLElement => screen.getByTestId('phone-switcher-pill');
    const deleteCommand = (h: Harness): Record<string, unknown> | undefined => h.commands().find((command) => command['command'] === 'workspace-delete');

    it('opens the workspace’s actions on a long press of the pill: a card over the toolbar that is one history entry', async () => {
        setup({ state: groupedState() });
        await settleHistory();
        const open = (): HTMLElement => {
            fireEvent.contextMenu(pill());
            const card = screen.getByTestId('phone-workspace-card');
            expect(navHistoryDepth(window.history.state)).toBe(2);
            expect(screen.getByTestId('phone-shell').getAttribute('data-phone-sheet')).toBe('workspace-card');
            return card;
        };
        const closedToSession = async (): Promise<void> => {
            await settleHistory();
            expect(screen.queryByTestId('phone-workspace-card')).toBeNull();
            expect(screenOf()).toBe('session');
            expect(navHistoryDepth(window.history.state)).toBe(1);
        };
        const card = open();
        expect(within(card).getByTestId('phone-workspace-card-head').textContent).toContain('dev');
        // The list's rows less Open, Delete in red at the foot.
        const ids = within(card)
            .getAllByRole('button')
            .map((button) => button.getAttribute('data-testid'))
            .filter((id) => id !== null && id !== 'phone-workspace-card-close');
        expect(ids).toEqual(['phone-workspace-card-new-agent', 'phone-workspace-card-rename', 'phone-workspace-card-mute', 'phone-workspace-card-delete']);
        expect((screen.getByTestId('phone-workspace-card-delete') as HTMLButtonElement).disabled).toBe(false);

        // The back gesture, the scrim, Escape, its close and the toolbar's Back each close it alone.
        act(() => {
            window.history.back();
        });
        await closedToSession();
        open();
        fireEvent.click(screen.getByTestId('phone-workspace-card-scrim'));
        await closedToSession();
        open();
        fireEvent.keyDown(screen.getByTestId('phone-workspace-card'), { key: 'Escape' });
        await closedToSession();
        open();
        tap('phone-workspace-card-close');
        await closedToSession();
        open();
        tap('phone-back');
        await closedToSession();
    });

    it('renames the workspace on screen from the card, in the card’s place', async () => {
        const h = setup({ state: groupedState() });
        await settleHistory();
        fireEvent.contextMenu(pill());
        tap('phone-workspace-card-rename');
        expect(screen.queryByTestId('phone-workspace-card')).toBeNull();
        expect(navHistoryDepth(window.history.state)).toBe(2);
        fireEvent.change(screen.getByTestId('phone-prompt-field'), { target: { value: 'dev two' } });
        tap('phone-prompt-submit');
        expect(h.commands().some((command) => command['command'] === 'rename-workspace' || command['command'] === 'workspace-rename')).toBe(true);
    });

    it('deletes the workspace on screen from the pill’s card and lands on Workspaces, nothing stacked, then says what went', async () => {
        const h = setup({ state: groupedState() });
        await settleHistory();
        fireEvent.contextMenu(pill());
        tap('phone-workspace-card-delete');
        // The confirmation takes the card's place, in its history entry.
        expect(screen.queryByTestId('phone-workspace-card')).toBeNull();
        expect(screen.getByTestId('phone-workspace-delete-title').textContent).toBe('Delete “dev”?');
        expect(navHistoryDepth(window.history.state)).toBe(2);
        tap('phone-workspace-delete-confirm');
        await settleHistory();
        expect(screenOf()).toBe('workspaces');
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-sheet')).toBe('');
        expect(navHistoryDepth(window.history.state)).toBe(0);
        expect(h.hostStorage.map.has(PHONE_PLACE_KEY)).toBe(false);
        expect(deleteCommand(h)).toMatchObject({ command: 'workspace-delete', name: W1, force: true });
        expect(screen.queryByTestId('phone-snackbar')).toBeNull();
        h.answer('workspace-delete', { ok: true, worktrees: [{ worktree_path: '/Users/test/app/.worktrees/dev', removed: true }] });
        await waitFor(() => expect(screen.getByTestId('phone-snackbar-text').textContent).toBe('Deleted “dev” and removed its worktree'));
        // No Undo: a delete cannot be taken back.
        await waitFor(() => expect(screen.queryByTestId('phone-snackbar-action')).toBeNull());
    });

    it('offers Delete workspace in the ⋯ menu beside Close pane, and Cancel goes back to the session', async () => {
        const h = setup({ state: groupedState() });
        await settleHistory();
        tap('phone-more');
        const remove = screen.getByTestId('phone-menu-delete-workspace') as HTMLButtonElement;
        expect(remove.textContent).toBe('Delete workspace');
        expect(remove.disabled).toBe(false);
        expect(remove.querySelector('[data-glyph="trash"]')).not.toBeNull();
        tap('phone-menu-delete-workspace');
        expect(screen.queryByTestId('phone-menu')).toBeNull();
        expect(screen.getByTestId('phone-workspace-delete-title').textContent).toBe('Delete “dev”?');
        expect(navHistoryDepth(window.history.state)).toBe(2);
        tap('phone-workspace-delete-cancel');
        await settleHistory();
        expect(screenOf()).toBe('session');
        expect(navHistoryDepth(window.history.state)).toBe(1);
        expect(deleteCommand(h)).toBeUndefined();
    });

    it('deletes from the list’s long press: the sheet goes, the list stays, and the snackbar names it', async () => {
        const h = setup({ landing: true, state: groupedState() });
        tap('phone-root-workspaces');
        fireEvent.contextMenu(screen.getByTestId(`phone-workspace-row-${W2}`));
        tap('phone-workspace-actions-delete');
        expect(screen.queryByTestId('phone-workspace-actions')).toBeNull();
        expect(screen.getByTestId('phone-workspace-delete-title').textContent).toBe('Delete “docs”?');
        expect(navHistoryDepth(window.history.state)).toBe(1);
        tap('phone-workspace-delete-confirm');
        await settleHistory();
        expect(screen.queryByTestId('phone-workspace-delete')).toBeNull();
        expect(screenOf()).toBe('workspaces');
        expect(navHistoryDepth(window.history.state)).toBe(0);
        expect(deleteCommand(h)).toMatchObject({ name: W2, force: true });
        h.answer('workspace-delete', { ok: true });
        await waitFor(() => expect(screen.getByTestId('phone-snackbar-text').textContent).toBe('Deleted “docs”'));
    });

    it('raises the desktop’s sticky toast for a worktree git kept', async () => {
        const h = setup({ landing: true, state: groupedState() });
        tap('phone-root-workspaces');
        fireEvent.contextMenu(screen.getByTestId(`phone-workspace-row-${W2}`));
        tap('phone-workspace-actions-delete');
        tap('phone-workspace-delete-confirm');
        await settleHistory();
        h.answer('workspace-delete', { ok: true, worktrees: [{ worktree_path: '/Users/test/app/.worktrees/docs', removed: false, error: 'has uncommitted changes' }] });
        await waitFor(() => expect(screen.getByTestId('phone-snackbar-text').textContent).toBe('Deleted “docs”'));
        await waitFor(() => expect(h.runtime.store.getState().ui.toasts.some((toast) => toast.title === 'Kept on disk' && toast.body === '/Users/test/app/.worktrees/docs: has uncommitted changes')).toBe(true));
    });

    it('reports a refused delete the way the phone reports any failed command, and says nothing went', async () => {
        const h = setup({ landing: true, state: groupedState() });
        tap('phone-root-workspaces');
        fireEvent.contextMenu(screen.getByTestId(`phone-workspace-row-${W2}`));
        tap('phone-workspace-actions-delete');
        tap('phone-workspace-delete-confirm');
        await settleHistory();
        h.answer('workspace-delete', { ok: false, error: 'refusing to delete the last workspace' });
        await waitFor(() => expect(h.runtime.store.getState().ui.toasts.some((toast) => toast.title === 'Could not delete the workspace' && toast.body === 'refusing to delete the last workspace')).toBe(true));
        expect(screen.queryByTestId('phone-snackbar')).toBeNull();
    });

    it('leaves the session for the root beneath when the desktop deletes the workspace on screen, and says so', async () => {
        const h = setup({ state: groupedState() });
        await settleHistory();
        expect(screenOf()).toBe('session');
        expect(screen.getByTestId('phone-switcher-pill-title').textContent).toBe('dev');
        act(() => {
            const seq = h.runtime.store.getState().daemon.seq + 1;
            expect(h.runtime.store.getState().applyDelta(seq, [{ kind: 'workspace-removed', id: W1 }])).toBe(true);
        });
        await settleHistory();
        // Not the workspace the client falls back to, quietly in its place: the root, and why.
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-screen')).toBe(screen.getByTestId('phone-shell').getAttribute('data-phone-root'));
        expect(navHistoryDepth(window.history.state)).toBe(0);
        expect(screen.getByTestId('phone-snackbar-text').textContent).toBe('“dev” was deleted');
        expect(h.hostStorage.map.has(PHONE_PLACE_KEY)).toBe(false);
    });

    it('does the same for a paired host’s workspace, and offers no Delete where that host’s runtime has no verb', async () => {
        const h = setup({
            storage: {
                [PHONE_HOSTS_KEY]: JSON.stringify([{ id: 'h1', name: 'studio', url: PAIRING_URL }]),
                [PHONE_PLACE_KEY]: JSON.stringify({ host: 'phone:h1', workspaceID: REMOTE_WS })
            }
        });
        await settleHistory();
        expect(screen.getByTestId('phone-switcher-pill-title').textContent).toBe('remote-ws');
        fireEvent.contextMenu(pill());
        expect(screen.getByTestId('phone-workspace-card')).toBeTruthy();
        expect(screen.queryByTestId('phone-workspace-card-delete')).toBeNull();
        tap('phone-workspace-card-close');
        await settleHistory();

        const remote = h.remotes.get(PAIRING_URL);
        act(() => {
            remote?.runtime.store.getState().applySnapshot(1, { workspaces: [], groups: [], topLevelOrder: [], lastActiveWorkspaceID: null, repos: [], labelPresets: [] } as never);
        });
        await settleHistory();
        expect(screen.queryByTestId('remote-workspace-missing')).toBeNull();
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-screen')).toBe(screen.getByTestId('phone-shell').getAttribute('data-phone-root'));
        expect(screen.getByTestId('phone-shell').getAttribute('data-phone-host')).toBe('origin');
        expect(navHistoryDepth(window.history.state)).toBe(0);
        expect(screen.getByTestId('phone-snackbar-text').textContent).toBe('“remote-ws” was deleted');
    });
});
