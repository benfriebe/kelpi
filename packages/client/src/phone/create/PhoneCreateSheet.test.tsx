import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { agentCreateFields } from '../../features/workspaces-actions';
import { createKelpiStore } from '../../state';
import { createFakePhoneWindow } from '../testing';
import { PHONE_NEW_KEY, readNewMemory } from './create-memory';
import { beginStart, resetStartInFlight } from './in-flight';
import { PhoneCreateSheet, type PhoneCreateSheetProps } from './PhoneCreateSheet';
import { NOW, fakeCreateHost, memoryStorage, type FakeCreateHost } from './testing';

const API = 'AAAAAAAA-0000-4000-8000-000000000001';
const NOTES = 'AAAAAAAA-0000-4000-8000-000000000002';
const NEW_WS = 'AAAAAAAA-0000-4000-8000-000000000099';
const P_API = 'DDDDDDDD-0000-4000-8000-000000000001';
const P_NOTES = 'DDDDDDDD-0000-4000-8000-000000000002';
const P_NEW = 'DDDDDDDD-0000-4000-8000-000000000099';
const GROUP = 'BBBBBBBB-0000-4000-8000-000000000001';
const REPO = '99999999-0000-4000-8000-000000000001';
const OTHER_REPO = '99999999-0000-4000-8000-000000000002';

/** "api: grazing days" in the paddock group, whose repository is paddock-api; "notes" at top level. */
function studio(settings: Record<string, unknown> = {}): FakeCreateHost {
    const host = fakeCreateHost({
        key: 'origin',
        name: 'Studio',
        settings,
        build: (daemon) => {
            daemon.dispatch({ type: 'add-repo', repo: { id: OTHER_REPO, path: '/src/other', name: 'other', remoteURL: null, lastAccessedAt: 1, isAutoDiscovered: false } });
            daemon.dispatch({ type: 'add-repo', repo: { id: REPO, path: '/src/paddock-api', name: 'paddock-api', remoteURL: null, lastAccessedAt: 2, isAutoDiscovered: false } });
            daemon.dispatch({ type: 'create-workspace', id: API, paneID: P_API, name: 'api: grazing days', color: 'red', now: NOW });
            daemon.dispatch({ type: 'add-repo-association', workspaceID: API, association: { id: 'assoc', repoID: REPO, worktreePath: '/src/paddock-api', branchName: 'main', isAutoDetected: false } });
            daemon.dispatch({ type: 'create-group', id: GROUP, name: 'paddock', now: NOW, initialWorkspaceIDs: [API] });
            daemon.dispatch({ type: 'set-group-repo', id: GROUP, repoID: REPO, createWorktree: true });
            daemon.dispatch({ type: 'create-workspace', id: NOTES, paneID: P_NOTES, name: 'notes', color: 'green', now: NOW });
        }
    });
    // A daemon that starts agents echoes the kind it was asked for.
    host.answer('createWorkspace', (input: Record<string, unknown>) => ({
        ok: true,
        workspace_id: NEW_WS,
        ...(typeof input['startAgent'] === 'string' ? { start_agent: input['startAgent'] } : {})
    }));
    return host;
}

interface Setup {
    readonly host: FakeCreateHost;
    readonly props: PhoneCreateSheetProps;
    readonly storage: ReturnType<typeof memoryStorage>;
    readonly origin: ReturnType<typeof createKelpiStore>;
}

function setup(overrides: Partial<PhoneCreateSheetProps> = {}, options: { host?: FakeCreateHost; storage?: Record<string, string> } = {}): Setup {
    const host = options.host ?? studio();
    const storage = memoryStorage(options.storage ?? {});
    const origin = createKelpiStore();
    const props: PhoneCreateSheetProps = {
        intent: { kind: 'agent' },
        hosts: [host.host],
        selection: { host: 'origin', workspaceID: API },
        inSession: true,
        inheritGroup: true,
        originStore: origin,
        storage,
        onOpenWorkspace: vi.fn(),
        onOpenPane: vi.fn(),
        onNewPane: vi.fn(),
        onPluginView: vi.fn(),
        onProblem: vi.fn(),
        onClose: vi.fn(),
        ...overrides
    };
    render(<PhoneCreateSheet {...props} />);
    return { host, props, storage, origin };
}

const prompt = (): HTMLTextAreaElement => screen.getByTestId('phone-create-prompt') as HTMLTextAreaElement;
const typePrompt = (text: string): void => {
    fireEvent.change(prompt(), { target: { value: text } });
};
const chip = (id: string): string => screen.getByTestId(`${id}-value`).textContent ?? '';

afterEach(() => {
    cleanup();
    // A start an earlier test left running (a tab still being delivered to) is not this test's.
    resetStartInFlight();
});

describe('New, Agent', () => {
    it('opens on Agent with the caret in the prompt, the draft back in it', () => {
        setup({}, { storage: { [PHONE_NEW_KEY]: JSON.stringify({ host: null, repos: {}, draft: 'half a thought' }) } });
        expect(screen.getByTestId('phone-create-kind-agent').getAttribute('aria-pressed')).toBe('true');
        expect(document.activeElement).toBe(prompt());
        expect(prompt().value).toBe('half a thought');
    });

    it('opens on the host and repository on screen, a new worktree from main, and the agent new-workspace-agent names', async () => {
        setup({}, { host: studio({ newWorkspaceAgent: 'codex' }) });
        expect(chip('phone-create-host')).toBe('Studio');
        expect(chip('phone-create-repo')).toBe('paddock-api');
        expect(screen.getByTestId('phone-create-where-chip').textContent).toBe('innew worktree from main');
        expect(chip('phone-create-agent-kind')).toBe('Codex');
        expect((screen.getByTestId('phone-create-send') as HTMLInputElement).checked).toBe(true);
    });

    it('starts a new worktree with the desktop sheet’s fields, named after the prompt, in the repository’s group', async () => {
        const { host, props, storage } = setup();
        typePrompt('Add a "rest days" field to each paddock');
        fireEvent.click(screen.getByTestId('phone-create-start'));
        expect(screen.getByTestId('phone-create-start').textContent).toBe('Starting…');
        await waitFor(() => {
            expect(props.onOpenWorkspace).toHaveBeenCalledWith('origin', NEW_WS);
        });
        const agent = { kind: 'claude' as const, prompt: 'Add a "rest days" field to each paddock', send: true };
        expect(host.sent('createWorkspace')).toEqual([
            {
                name: 'add-rest-days-field',
                group: GROUP,
                repo: '/src/paddock-api',
                worktree: 'add-rest-days-field',
                branch: 'add-rest-days-field',
                updateMain: true,
                groupDefaults: false,
                focus: true,
                ...agentCreateFields(agent)
            }
        ]);
        expect(props.onClose).toHaveBeenCalled();
        // The start took the prompt: the draft is gone, the host and repository are remembered.
        expect(readNewMemory(storage)).toEqual({ host: 'origin', repos: { origin: REPO }, places: {}, profiles: {}, draft: '' });
    });

    it('lets the Where chip rename the worktree and its branch, the branch following the name', async () => {
        const { host } = setup();
        typePrompt('Fix the login');
        fireEvent.click(screen.getByTestId('phone-create-where-chip'));
        const name = screen.getByTestId('phone-create-name') as HTMLInputElement;
        expect(name.value).toBe('fix-login');
        fireEvent.change(name, { target: { value: 'ben-login' } });
        expect((screen.getByTestId('phone-create-branch') as HTMLInputElement).value).toBe('ben-login');
        fireEvent.change(screen.getByTestId('phone-create-branch'), { target: { value: 'ben/login' } });
        fireEvent.click(screen.getByTestId('phone-create-update-main'));
        expect((await screen.findByTestId('phone-create-preview')).textContent).toContain('/Users/test/worktrees/ben-login');
        fireEvent.click(screen.getByTestId('phone-create-start'));
        expect(host.sent('createWorkspace')[0]).toMatchObject({ name: 'ben-login', worktree: 'ben-login', branch: 'ben/login', updateMain: false });
    });

    it('takes -2 when the prompt’s name is taken, and leaves send off the wire when it is off', () => {
        const { host } = setup();
        typePrompt('notes');
        fireEvent.click(screen.getByTestId('phone-create-send'));
        fireEvent.click(screen.getByTestId('phone-create-start'));
        const sent = host.sent('createWorkspace')[0] as Record<string, unknown>;
        expect(sent['name']).toBe('notes-2');
        expect(sent).not.toHaveProperty('sendPrompt');
        expect(sent).toMatchObject({ startAgent: 'claude', agentPrompt: 'notes' });
    });

    it('starts a plain new workspace when "No repository" is chosen', () => {
        const { host } = setup();
        typePrompt('Write release notes');
        fireEvent.change(screen.getByTestId('phone-create-repo'), { target: { value: '' } });
        expect(screen.getByTestId('phone-create-where-chip').textContent).toBe('ina new workspace');
        fireEvent.click(screen.getByTestId('phone-create-start'));
        expect(host.sent('createWorkspace')).toEqual([{ name: 'write-release-notes', groupDefaults: false, focus: true, startAgent: 'claude', agentPrompt: 'Write release notes', sendPrompt: true }]);
    });

    it('keeps the sheet and everything typed when the host refuses, and says why', async () => {
        const host = studio();
        host.answer('createWorkspace', { ok: false, error: "branch 'add-rest-days-field' already exists" });
        const { props } = setup({}, { host });
        typePrompt('Add rest days field');
        fireEvent.click(screen.getByTestId('phone-create-start'));
        expect((await screen.findByTestId('phone-create-error')).textContent).toBe("branch 'add-rest-days-field' already exists");
        expect(prompt().value).toBe('Add rest days field');
        expect((screen.getByTestId('phone-create-start') as HTMLButtonElement).disabled).toBe(false);
        expect(props.onClose).not.toHaveBeenCalled();
        typePrompt('Add rest days field again');
        expect(screen.queryByTestId('phone-create-error')).toBeNull();
    });

    it('offers the prompt back when the host is too old to start agents (no start_agent echo)', async () => {
        const host = studio();
        host.answer('createWorkspace', { ok: true, workspace_id: NEW_WS });
        const { origin, storage } = setup({}, { host });
        typePrompt('Fix it');
        fireEvent.click(screen.getByTestId('phone-create-start'));
        await waitFor(() => {
            expect(origin.getState().ui.toasts[0]?.title).toContain('This daemon is too old to start agents');
        });
        expect(readNewMemory(storage).draft).toBe('Fix it');
    });

    it('starts in a new tab of the workspace it was opened for, and shows that pane', async () => {
        const host = studio();
        host.answer('raw:workspace-tab-new', { ok: true, workspace_id: NOTES, pane_id: P_NEW });
        const { props } = setup({ intent: { kind: 'agent', workspace: { hostKey: 'origin', workspaceID: NOTES } }, selection: { host: 'origin', workspaceID: NOTES } }, { host });
        expect(screen.getByTestId('phone-create-where-chip').textContent).toBe('inthis workspace');
        expect((screen.getByTestId('phone-create-repo') as HTMLSelectElement).disabled).toBe(true);
        typePrompt('Why does sync skip empty files?');
        fireEvent.click(screen.getByTestId('phone-create-start'));
        await waitFor(() => {
            expect(props.onOpenPane).toHaveBeenCalledWith('origin', NOTES, P_NEW);
        });
        expect(host.sent('raw:workspace-tab-new')).toEqual([{ command: 'workspace-tab-new', workspace_id: NOTES, kind: 'terminal' }]);
        expect(host.sent('createWorkspace')).toEqual([]);
        expect(props.onClose).toHaveBeenCalled();
    });

    it('keeps the prompt as the draft until the agent has it, so a page that dies meanwhile loses nothing', async () => {
        const host = studio();
        host.answer('raw:workspace-tab-new', { ok: true, workspace_id: NOTES, pane_id: P_NEW });
        const { props, storage } = setup({ intent: { kind: 'agent', workspace: { hostKey: 'origin', workspaceID: NOTES } } }, { host });
        typePrompt('Why does sync skip empty files?');
        fireEvent.click(screen.getByTestId('phone-create-start'));
        await waitFor(() => {
            expect(props.onOpenPane).toHaveBeenCalled();
        });
        // The tab is open and the session shown, but nothing has been typed to the agent yet.
        expect(readNewMemory(storage).draft).toBe('Why does sync skip empty files?');
    });

    it('lets one start run at a time: a sheet opened while one is under way waits for it', () => {
        const end = beginStart({ label: 'Starting Claude Code in a new worktree' });
        setup();
        typePrompt('Fix it');
        expect((screen.getByTestId('phone-create-start') as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByTestId('phone-create-in-flight').textContent).toBe('Starting Claude Code in a new worktree… Start waits for it.');
        act(() => end());
        expect((screen.getByTestId('phone-create-start') as HTMLButtonElement).disabled).toBe(false);
        expect(screen.queryByTestId('phone-create-in-flight')).toBeNull();
    });

    it('offers the prompt back when a create cancelled with the sheet is then refused', async () => {
        const host = studio();
        const held = host.hold('createWorkspace');
        const { origin, storage } = setup({}, { host });
        typePrompt('Fix the login');
        fireEvent.click(screen.getByTestId('phone-create-start'));
        cleanup();
        await act(async () => {
            held.release({ ok: false, error: 'fetch failed: could not read from remote repository' });
            await Promise.resolve();
        });
        await waitFor(() => {
            expect(origin.getState().ui.toasts[0]?.title).toContain('Workspace not created');
        });
        expect(origin.getState().ui.toasts[0]?.body).toContain('fetch failed: could not read from remote repository.');
        expect(readNewMemory(storage).draft).toBe('Fix the login');
    });

    it('shows a tab the host would not open inline, keeping the prompt', async () => {
        const host = studio();
        host.answer('raw:workspace-tab-new', { ok: false, error: 'this daemon cannot start agents' });
        const { props } = setup({ intent: { kind: 'agent', workspace: { hostKey: 'origin', workspaceID: NOTES } } }, { host });
        typePrompt('Why?');
        fireEvent.click(screen.getByTestId('phone-create-start'));
        expect((await screen.findByTestId('phone-create-error')).textContent).toBe('this daemon cannot start agents');
        expect(props.onOpenPane).not.toHaveBeenCalled();
    });

    it('moves to an existing workspace from the Where editor', () => {
        const host = studio();
        host.answer('raw:workspace-tab-new', { ok: true, pane_id: P_NEW });
        setup({}, { host });
        fireEvent.click(screen.getByTestId('phone-create-where-chip'));
        fireEvent.change(screen.getByTestId('phone-create-where-place'), { target: { value: `workspace:${NOTES}` } });
        expect(screen.getByTestId('phone-create-where-chip').textContent).toBe('innotes');
        expect(screen.queryByTestId('phone-create-name')).toBeNull();
    });

    it('opens the Where editor with the keyboard down: no field takes the caret, the prompt gives it up, and the editor scrolls into view', () => {
        // jsdom has no scrolling; the editor's call is what is checked.
        const scrolled: Element[] = [];
        const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
        Object.defineProperty(Element.prototype, 'scrollIntoView', {
            configurable: true,
            value(this: Element) {
                scrolled.push(this);
            }
        });
        try {
            setup();
            typePrompt('Fix the login');
            expect(document.activeElement).toBe(prompt());
            fireEvent.click(screen.getByTestId('phone-create-where-chip'));
            const editor = screen.getByTestId('phone-create-where-editor');
            expect(screen.getByTestId('phone-create-where-chip').getAttribute('aria-expanded')).toBe('true');
            expect(document.activeElement).toBe(document.body);
            expect(scrolled).toEqual([editor]);
            // Its fields take the caret only when tapped, and closing it leaves the focus alone.
            fireEvent.click(screen.getByTestId('phone-create-where-chip'));
            expect(screen.queryByTestId('phone-create-where-editor')).toBeNull();
            expect(document.activeElement).toBe(document.body);
        } finally {
            if (original === undefined) delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
            else Object.defineProperty(Element.prototype, 'scrollIntoView', original);
        }
    });

    it('puts the chips and Start on the keyboard’s top edge', () => {
        const win = createFakePhoneWindow();
        setup({ formFactorWindow: win });
        const room = screen.getByTestId('phone-create-keyboard-room');
        expect(room.style.height).toBe('0px');
        act(() => win.raiseKeyboard(320));
        expect(room.style.height).toBe('320px');
    });

    it('watches another host’s launch, and raises its undelivered prompt on the phone', async () => {
        const laptop = fakeCreateHost({
            key: 'phone:h1',
            name: 'laptop',
            build: (daemon) => daemon.dispatch({ type: 'create-workspace', id: NOTES, paneID: P_NOTES, name: 'notes', color: 'green', now: NOW })
        });
        laptop.answer('createWorkspace', { ok: true, workspace_id: NEW_WS, start_agent: 'claude' });
        const { props, origin } = setup({ hosts: [studio().host, laptop.host], selection: { host: 'phone:h1', workspaceID: NOTES } });
        expect(chip('phone-create-host')).toBe('laptop');
        typePrompt('Fix it');
        fireEvent.click(screen.getByTestId('phone-create-start'));
        await waitFor(() => {
            expect(props.onOpenWorkspace).toHaveBeenCalledWith('phone:h1', NEW_WS);
        });
        // A remote host's create does not move that Mac's own window.
        expect(laptop.sent('createWorkspace')[0]).toMatchObject({ focus: false, startAgent: 'claude' });
        laptop.emit({ type: 'agent-launch', workspaceID: NEW_WS, paneID: P_NEW, agent: 'claude', outcome: 'fallback', reason: 'no-session-start', prompt: 'Fix it' });
        // jsdom has no clipboard, so the toast shows the prompt rather than offering a copy.
        const toast = origin.getState().ui.toasts[0];
        expect(toast?.id).toBe(`agent-launch-${P_NEW}`);
        expect(toast?.body).toContain('It begins: "Fix it"');
    });
});

describe('New, Terminal', () => {
    it('opens a terminal in the workspace on screen through the shell’s own verb, and offers the other kinds there', () => {
        const { props } = setup({ intent: { kind: 'terminal' } });
        expect(screen.getByTestId('phone-create-terminal').textContent).toContain('A new terminal in api: grazing days.');
        fireEvent.click(screen.getByTestId('phone-create-open-terminal'));
        expect(props.onNewPane).toHaveBeenCalledWith('terminal');
        fireEvent.click(screen.getByTestId('phone-create-pane-scratchpad'));
        expect(props.onNewPane).toHaveBeenCalledWith('scratchpad');
    });

    it('opens a terminal in a workspace chosen elsewhere, and shows it', () => {
        const { host, props } = setup({ intent: { kind: 'terminal' } });
        fireEvent.change(screen.getByTestId('phone-create-terminal-workspace'), { target: { value: NOTES } });
        expect(screen.queryByTestId('phone-create-pane-scratchpad')).toBeNull();
        fireEvent.click(screen.getByTestId('phone-create-open-terminal'));
        expect(props.onOpenWorkspace).toHaveBeenCalledWith('origin', NOTES);
        expect(host.sent('createPane')).toEqual([{ workspace: NOTES }]);
    });
});

describe('New, Workspace', () => {
    it('moves between the kinds, the field of each taking the caret in the tap', () => {
        setup();
        fireEvent.click(screen.getByTestId('phone-create-kind-workspace'));
        expect(document.activeElement).toBe(screen.getByTestId('phone-new-workspace-name'));
        fireEvent.click(screen.getByTestId('phone-create-kind-agent'));
        expect(document.activeElement).toBe(prompt());
    });

    it('is today’s flow: in the last workspace’s group, with its repository and a worktree, and no agent', async () => {
        const { host, props } = setup({ intent: { kind: 'workspace' } }, { host: studio({ newWorkspaceAgent: 'claude', newWorkspaceSendPrompt: true }) });
        await waitFor(() => {
            expect((screen.getByTestId('phone-new-workspace-repo') as HTMLSelectElement).value).toBe(REPO);
        });
        expect((screen.getByTestId('phone-new-workspace-placement') as HTMLSelectElement).value).toBe(`group:${GROUP}`);
        expect((screen.getByTestId('phone-new-workspace-worktree') as HTMLInputElement).checked).toBe(true);
        fireEvent.change(screen.getByTestId('phone-new-workspace-name'), { target: { value: 'Fix Login' } });
        fireEvent.submit(screen.getByTestId('phone-new-workspace-form'));
        const sent = host.sent('createWorkspace')[0] as Record<string, unknown>;
        expect(sent).toMatchObject({ name: 'Fix Login', group: GROUP, worktree: 'fix-login', branch: 'fix-login', updateMain: true });
        expect(Object.keys(sent).filter((key) => /agent|prompt/i.test(key))).toEqual([]);
        await waitFor(() => {
            expect(props.onOpenWorkspace).toHaveBeenCalledWith('origin', NEW_WS);
        });
    });
});
