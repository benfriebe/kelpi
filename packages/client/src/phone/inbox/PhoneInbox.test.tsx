/**
 * The Inbox over the real attention pipeline: hosts' mirrors, the agents' events (over a fake
 * connection) and the panes' screens (over fake `pane-capture` and `pane-send-key`), so each card
 * kind, the answer path, the reply, swipe and Undo are driven the way the shell drives them.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { StorageLike } from '../../app/config';
import { resetAgentSignals } from '../agent-signals';
import { noteWaiting, resetWaitingClock, usePhoneAttention, type PhoneAttentionItem } from '../attention';
import { usePhoneFleet } from '../fleet';
import type { PhoneHostModel } from '../model';
import { forgetPrompts, resetPrompts } from '../prompt-capture';
import { createFakeChatTransport } from '../chat/fake-transport';
import { Conversation } from '../chat/fixtures';
import type { ChatTransport } from '../chat/transport';
import { fakeHost, type FakePane, type FakeWorkspace } from '../testing-hosts';
import { resetTranscriptReplies } from './transcript-reply';
import { PhoneInbox, type PhoneOpenOptions } from './PhoneInbox';
import { PHONE_INBOX_SEEN_KEY } from './seen';

const CLAUDE_BASH = [
    '╭──────────────────────────────────────────────╮',
    '│ Bash command                                 │',
    '│   node --test test/grazing.test.js           │',
    '│   Run the grazing maths tests                │',
    '│ Do you want to proceed?                      │',
    '│ ❯ 1. Yes                                     │',
    "│   2. Yes, and don't ask again for node --test commands │",
    '│   3. No, and tell Claude what to do differently (esc) │',
    '╰──────────────────────────────────────────────╯'
].join('\n');
const TERRAFORM = 'Plan: 0 to add, 1 to change, 0 to destroy.\n\nDo you want to perform these actions in workspace "prod"? [y/N]';
const OPTIONS = ['Which database should the tests use?', '❯ 1. Postgres', '  2. SQLite', '  3. Type something'].join('\n');
const FINISHED_SCREEN = '● I found the flake.\n  Want me to open a PR?\n\n> \n';

interface TestHost {
    readonly host: PhoneHostModel & { setWorkspaces(next: readonly FakeWorkspace[]): void };
    readonly screens: Map<string, string>;
    readonly keys: { target: string; key: string; ifRevision?: number }[];
    readonly captures: string[];
    emit(event: string, payload: unknown): void;
    agentEvent(data: Record<string, unknown>): void;
}

/** A host with a mirror, a fake connection the agents' events ride, and fake screen and key verbs. */
function testHost(key: string, workspaces: readonly FakeWorkspace[], connected = true): TestHost {
    const host = fakeHost(key, workspaces, connected);
    const screens = new Map<string, string>();
    const keys: { target: string; key: string; ifRevision?: number }[] = [];
    const captures: string[] = [];
    const listeners = new Map<string, ((payload: unknown) => void)[]>();
    const runtime = host.runtime as unknown as Record<string, unknown>;
    runtime['connection'] = {
        on: (event: string, listener: (payload: unknown) => void) => {
            listeners.set(event, [...(listeners.get(event) ?? []), listener]);
            return () => listeners.set(event, (listeners.get(event) ?? []).filter((entry) => entry !== listener));
        }
    };
    runtime['commands'] = {
        capturePane: vi.fn((input: { target: string }) => {
            captures.push(input.target);
            return Promise.resolve({ ok: true, text: screens.get(input.target) ?? '', revision: 7 });
        }),
        sendKey: vi.fn((input: { target: string; key: string; ifRevision?: number }) => {
            keys.push(input);
            return Promise.resolve({ ok: true });
        })
    };
    const emit = (event: string, payload: unknown): void => {
        for (const listener of listeners.get(event) ?? []) listener(payload);
    };
    return {
        host,
        screens,
        keys,
        captures,
        emit,
        agentEvent: (data) => emit('message', { type: 'plugin-event', event: { name: 'agent.event', data } })
    };
}

function memoryStorage(): StorageLike & { readonly map: Map<string, string> } {
    const map = new Map<string, string>();
    return { map, getItem: (key) => map.get(key) ?? null, setItem: (key, value) => void map.set(key, value), removeItem: (key) => void map.delete(key) };
}

interface Opened {
    readonly item: PhoneAttentionItem;
    readonly options: PhoneOpenOptions | undefined;
}

/** The shell's half: the fleet, the attention model, the waiting clock and the prompts' lifetimes. */
function Harness(props: {
    readonly hosts: readonly PhoneHostModel[];
    readonly storage: StorageLike;
    readonly onOpen: (opened: Opened) => void;
    readonly onOpenWorkspace?: ((hostKey: string, workspaceID: string) => void) | undefined;
    readonly chatTransport?: ChatTransport | undefined;
}): ReactElement {
    const fleet = usePhoneFleet(props.hosts);
    const attention = usePhoneAttention(fleet);
    useEffect(() => {
        noteWaiting(attention.waiting, Date.now());
        forgetPrompts(new Set(attention.waiting.map((item) => item.key)));
    }, [attention]);
    return (
        <PhoneInbox
            fleet={fleet}
            attention={attention}
            bucket="dark"
            storage={props.storage}
            onOpenItem={(item, options) => props.onOpen({ item, options })}
            onOpenWorkspace={props.onOpenWorkspace ?? (() => undefined)}
            onRetryHost={() => undefined}
            chatTransport={props.chatTransport === undefined ? undefined : () => props.chatTransport as ChatTransport}
        />
    );
}

function setup(
    hosts: readonly TestHost[],
    options: { readonly storage?: StorageLike & { map: Map<string, string> }; readonly onOpenWorkspace?: (hostKey: string, workspaceID: string) => void; readonly chatTransport?: ChatTransport } = {}
) {
    const storage = options.storage ?? memoryStorage();
    const opened: Opened[] = [];
    const models = hosts.map((entry) => entry.host);
    const view = render(<Harness hosts={models} storage={storage} onOpen={(entry) => opened.push(entry)} onOpenWorkspace={options.onOpenWorkspace} chatTransport={options.chatTransport} />);
    return { storage, opened, view };
}

afterEach(() => {
    cleanup();
    resetTranscriptReplies();
    resetPrompts();
    resetAgentSignals();
    resetWaitingClock();
});

const API: FakeWorkspace = { id: 'w-api', name: 'api: grazing days', panes: [{ id: 'p-api', status: 'waitingForInput', agentKind: 'claude', agentStartedAt: 100, gitBranch: 'main' }] };
const WEB: FakeWorkspace = { id: 'w-web', name: 'web: map page', panes: [{ id: 'p-web', status: 'running', agentKind: 'claude', title: '⠐ Checking the labels in the browser', agentStartedAt: Date.now() - 120_000 }] };
const FLAKY: FakeWorkspace = { id: 'w-flaky', name: 'flaky tests', panes: [{ id: 'p-flaky', status: 'waitingForInput', agentKind: 'claude', agentStartedAt: 200 }] };
const TF: FakeWorkspace = { id: 'w-tf', name: 'terraform plan', panes: [{ id: 'p-tf', status: 'waitingForInput', agentKind: 'codex', agentStartedAt: 300 }] };

describe('the empty Inbox', () => {
    it('says All clear, then lists the workspaces busy most recently, and opens one', () => {
        const now = Math.floor(Date.now() / 1000);
        const origin = testHost('origin', [
            { id: 'w1', name: 'notes', panes: [{ id: 'p1', lastActivityAt: now - 7_200 }] },
            { id: 'w2', name: 'dotfiles', panes: [{ id: 'p2', lastActivityAt: now - 60 }] }
        ]);
        const onOpenWorkspace = vi.fn();
        setup([origin], { onOpenWorkspace });
        expect(screen.getByTestId('phone-inbox-all-clear').textContent).toContain('All clear');
        const recent = screen.getByTestId('phone-inbox-recent');
        expect(within(recent).getAllByRole('button').map((row) => row.getAttribute('data-testid'))).toEqual(['phone-inbox-recent-w2', 'phone-inbox-recent-w1']);
        expect(within(recent).getByTestId('phone-inbox-recent-w1').textContent).toContain('2h');
        fireEvent.click(screen.getByTestId('phone-inbox-recent-w2'));
        expect(onOpenWorkspace).toHaveBeenCalledWith('origin', 'w2');
        // One host: no chips.
        expect(screen.queryByTestId('phone-inbox-hosts')).toBeNull();
    });
});

describe('Needs you', () => {
    it('shows a permission card in words, answers Yes with the hotkey under the revision it read, says Sent, and lets the card go when the pane moves on', async () => {
        const origin = testHost('origin', [API]);
        origin.screens.set('p-api', CLAUDE_BASH);
        setup([origin]);
        await waitFor(() => expect(screen.getByTestId('phone-reply-p-api-1')).toBeTruthy());
        const card = screen.getByTestId('phone-needs-card-p-api');
        expect(card.getAttribute('data-status-kind')).toBe('permission');
        expect(within(card).getByTestId('phone-needs-sub-p-api').textContent).toBe('Claude wants to run a command · main');
        expect(within(card).getByTestId('phone-permission-reason-p-api').textContent).toBe('Run the grazing maths tests');
        expect(within(card).getByTestId('phone-permission-detail-p-api').textContent).toBe('node --test test/grazing.test.js');
        expect(within(card).getByTestId('phone-reply-p-api-3').textContent).toBe('No, tell Claude…');
        // The far-reaching answer is never on the card: only a link to the session.
        expect(within(card).queryByTestId('phone-reply-p-api-2')).toBeNull();
        expect(within(card).getByTestId('phone-permission-more-p-api').textContent).toContain('Always allow node --test…');

        fireEvent.click(screen.getByTestId('phone-reply-p-api-1'));
        expect(origin.keys).toEqual([{ target: 'p-api', key: '1', ifRevision: 7 }]);
        await waitFor(() => expect(screen.getByTestId('phone-reply-p-api-1').getAttribute('data-answer-state')).toBe('sent'));
        expect(screen.getByTestId('phone-reply-p-api-1').textContent).toBe('Sent');
        expect(screen.getByTestId('phone-reply-p-api-3').getAttribute('data-answer-state')).toBe('dimmed');
        expect((screen.getByTestId('phone-reply-p-api-3') as HTMLButtonElement).disabled).toBe(true);

        // The agent took the answer and runs again: the card leaves for Working.
        act(() => origin.host.setWorkspaces([{ ...API, panes: [{ ...API.panes[0]!, status: 'running' }] }]));
        expect(screen.queryByTestId('phone-needs-card-p-api')).toBeNull();
        expect(screen.getByTestId('phone-inbox-working-p-api')).toBeTruthy();
    });

    it('answers "No, tell Claude…" and then opens the session with the composer up; the always-allow link only opens it', async () => {
        const origin = testHost('origin', [API]);
        origin.screens.set('p-api', CLAUDE_BASH);
        const { opened } = setup([origin]);
        await waitFor(() => expect(screen.getByTestId('phone-reply-p-api-3')).toBeTruthy());
        fireEvent.click(screen.getByTestId('phone-permission-more-p-api'));
        expect(origin.keys).toEqual([]);
        expect(opened.map((entry) => entry.options)).toEqual([undefined]);
        fireEvent.click(screen.getByTestId('phone-reply-p-api-3'));
        expect(origin.keys).toEqual([{ target: 'p-api', key: '3', ifRevision: 7 }]);
        await waitFor(() => expect(opened).toHaveLength(2));
        expect(opened[1]?.options).toEqual({ autoFocusComposer: true });
        expect(opened[1]?.item.paneID).toBe('p-api');
    });

    it('opens nothing after an answer lands once the person has left the Inbox', async () => {
        const origin = testHost('origin', [API]);
        origin.screens.set('p-api', CLAUDE_BASH);
        let land: (reply: { ok: boolean }) => void = () => undefined;
        (origin.host.runtime as unknown as { commands: Record<string, unknown> }).commands['sendKey'] = () => new Promise((resolve) => (land = resolve));
        const { opened, view } = setup([origin]);
        await waitFor(() => expect(screen.getByTestId('phone-reply-p-api-3')).toBeTruthy());
        fireEvent.click(screen.getByTestId('phone-reply-p-api-3'));
        view.unmount();
        await act(async () => {
            land({ ok: true });
            await Promise.resolve();
        });
        expect(opened).toEqual([]);
    });

    it('takes the permission from the agent’s event before the screen is read, and the tool from its words', () => {
        const origin = testHost('origin', [API]);
        setup([origin]);
        act(() => origin.agentEvent({ type: 'notification', paneID: 'p-api', notificationType: 'permission_prompt', title: 'Claude Code', body: 'Claude needs your permission to use Bash' }));
        const card = screen.getByTestId('phone-needs-card-p-api');
        expect(card.getAttribute('data-status-kind')).toBe('permission');
        expect(within(card).getByTestId('phone-needs-sub-p-api').textContent).toContain('Claude wants to run a command');
    });

    it('puts a [y/N] on one row with No and Yes, each a key and then Enter', async () => {
        const origin = testHost('origin', [TF]);
        origin.screens.set('p-tf', TERRAFORM);
        setup([origin]);
        await waitFor(() => expect(screen.getByTestId('phone-reply-p-tf-n')).toBeTruthy());
        const row = screen.getByTestId('phone-needs-card-p-tf');
        expect(row.getAttribute('data-status-kind')).toBe('question');
        expect(within(row).getByTestId('phone-needs-sub-p-tf').textContent).toContain('Do you want to perform these actions in workspace "prod"? [y/N]'.replace(' [y/N]', ''));
        const buttons = within(row).getAllByRole('button').map((button) => button.getAttribute('data-testid'));
        expect(buttons.slice(1)).toEqual(['phone-reply-p-tf-n', 'phone-reply-p-tf-y']);
        // `[y/N]`: No is the default (the capital), so No is the filled answer.
        expect(screen.getByTestId('phone-reply-p-tf-n').getAttribute('data-primary')).toBe('true');
        expect(screen.getByTestId('phone-reply-p-tf-y').getAttribute('data-primary')).toBeNull();
        fireEvent.click(screen.getByTestId('phone-reply-p-tf-n'));
        await waitFor(() => expect(origin.keys).toEqual([{ target: 'p-tf', key: 'n', ifRevision: 7 }, { target: 'p-tf', key: 'enter' }]));
    });

    it('fills neither answer on the row for a prompt that marks no default, so a tap is always a choice', async () => {
        const origin = testHost('origin', [TF]);
        origin.screens.set('p-tf', 'Install the missing packages? (y/n)');
        setup([origin]);
        await waitFor(() => expect(screen.getByTestId('phone-reply-p-tf-y')).toBeTruthy());
        expect(screen.getByTestId('phone-reply-p-tf-y').getAttribute('data-primary')).toBeNull();
        expect(screen.getByTestId('phone-reply-p-tf-n').getAttribute('data-primary')).toBeNull();
    });

    it('fills Yes on the row for a [Y/n], whose default is Yes', async () => {
        const origin = testHost('origin', [TF]);
        origin.screens.set('p-tf', 'Install the missing packages? [Y/n]');
        setup([origin]);
        await waitFor(() => expect(screen.getByTestId('phone-reply-p-tf-y')).toBeTruthy());
        expect(screen.getByTestId('phone-reply-p-tf-y').getAttribute('data-primary')).toBe('true');
        expect(screen.getByTestId('phone-reply-p-tf-n').getAttribute('data-primary')).toBeNull();
    });

    it('gives any other question Open, and opens the session from it', async () => {
        const origin = testHost('origin', [{ ...API, panes: [{ ...API.panes[0]! }] }]);
        origin.screens.set('p-api', OPTIONS);
        const { opened } = setup([origin]);
        await waitFor(() => expect(screen.getByTestId('phone-needs-card-p-api').getAttribute('data-status-kind')).toBe('question'));
        expect(screen.queryByTestId('phone-reply-p-api-1')).toBeNull();
        fireEvent.click(screen.getByTestId('phone-reply-open-p-api'));
        expect(opened).toHaveLength(1);
        expect(origin.keys).toEqual([]);
    });

    it('shows an agent’s API error with its message and Open', () => {
        const origin = testHost('origin', [API]);
        setup([origin]);
        act(() => origin.agentEvent({ type: 'error', paneID: 'p-api', message: 'API Error: 529 Overloaded' }));
        const card = screen.getByTestId('phone-needs-card-p-api');
        expect(card.getAttribute('data-status-kind')).toBe('error');
        expect(within(card).getByTestId('phone-error-message-p-api').textContent).toBe('API Error: 529 Overloaded');
        expect(within(card).getByTestId('phone-needs-sub-p-api').textContent).toBe('Claude hit an error · main');
    });

    it('keeps its order when output arrives, adds a new wait at the foot, and reads the new one out', async () => {
        const origin = testHost('origin', [API, TF]);
        origin.screens.set('p-api', CLAUDE_BASH);
        origin.screens.set('p-tf', TERRAFORM);
        setup([origin]);
        await waitFor(() => expect(screen.getByTestId('phone-reply-p-tf-y')).toBeTruthy());
        const order = (): string[] => Array.from(screen.getByTestId('phone-inbox-needs-you').querySelectorAll('[data-testid^="phone-needs-card-"]')).map((card) => card.getAttribute('data-testid') ?? '');
        expect(order()).toEqual(['phone-needs-card-p-api', 'phone-needs-card-p-tf']);
        // What was waiting when the Inbox opened is not announced.
        expect(screen.getByTestId('phone-inbox-live').textContent).toBe('');
        // Output in another pane changes nothing in the order.
        act(() => origin.host.setWorkspaces([API, TF, { ...WEB }]));
        expect(order()).toEqual(['phone-needs-card-p-api', 'phone-needs-card-p-tf']);
        // A new wait joins the foot and is read out.
        const q: FakeWorkspace = { id: 'w-q', name: 'docs', panes: [{ id: 'p-q', status: 'waitingForInput', agentKind: null }] };
        origin.screens.set('p-q', 'Overwrite README.md? [y/N]');
        act(() => origin.host.setWorkspaces([q, API, TF]));
        await waitFor(() => expect(order()).toEqual(['phone-needs-card-p-api', 'phone-needs-card-p-tf', 'phone-needs-card-p-q']));
        expect(screen.getByTestId('phone-inbox-live').textContent).toBe('docs, needs an answer');
    });
});

describe('Finished', () => {
    it('shows the agent’s last message from its Stop rather than the screen, and replies with the composer up', () => {
        const origin = testHost('origin', [FLAKY]);
        origin.screens.set('p-flaky', FINISHED_SCREEN);
        const { opened } = setup([origin]);
        act(() => origin.agentEvent({ type: 'stop', paneID: 'p-flaky', lastAssistantMessage: 'Found it: the rotation tests build their mobs from Date.now().' }));
        const card = screen.getByTestId('phone-finished-card-p-flaky');
        expect(card.getAttribute('data-excerpt-source')).toBe('agent');
        expect(within(card).getByTestId('phone-finished-excerpt-p-flaky').textContent).toBe('Found it: the rotation tests build their mobs from Date.now().');
        expect(within(card).getByTestId('phone-finished-reply-p-flaky').textContent).toContain('Reply to Claude');
        fireEvent.click(screen.getByTestId('phone-finished-reply-p-flaky'));
        expect(opened[0]?.options).toEqual({ autoFocusComposer: true });
        // Nothing needs the person, so the Inbox says so above the finished turn.
        expect(screen.getByTestId('phone-inbox-all-clear')).toBeTruthy();
    });

    it('falls back to the screen’s last lines for a turn that ended before the phone looked', async () => {
        const origin = testHost('origin', [FLAKY]);
        origin.screens.set('p-flaky', FINISHED_SCREEN);
        setup([origin]);
        await waitFor(() => expect(screen.getByTestId('phone-finished-card-p-flaky')).toBeTruthy());
        const card = screen.getByTestId('phone-finished-card-p-flaky');
        expect(card.getAttribute('data-excerpt-source')).toBe('screen');
        expect(within(card).getByTestId('phone-finished-excerpt-p-flaky').textContent).toBe('Want me to open a PR?');
    });

    it('C10: reads the last words from the transcript when no Stop was heard, before the screen', async () => {
        const transport = createFakeChatTransport();
        const c = new Conversation();
        c.prompt('Find the flake');
        c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran npm test' });
        c.text('Found it: the rotation tests build their mobs from **Date.now()**.', '<p>Found it.</p>');
        c.end(30_000, 1);
        transport.set('p-flaky', { agent: 'claude', items: c.items });
        const origin = testHost('origin', [{ ...FLAKY, panes: [{ ...(FLAKY.panes[0] as FakePane), transcript: 'claude' }] }]);
        origin.screens.set('p-flaky', FINISHED_SCREEN);
        setup([origin], { chatTransport: transport });
        await waitFor(() => expect(screen.getByTestId('phone-finished-card-p-flaky').getAttribute('data-excerpt-source')).toBe('transcript'));
        expect(screen.getByTestId('phone-finished-excerpt-p-flaky').textContent).toBe('Found it: the rotation tests build their mobs from **Date.now()**.');
        expect(transport.requests.filter((request) => request.method === 'window' && request.paneID === 'p-flaky')).toHaveLength(1);
        expect(transport.requests.some((request) => request.method === 'follow')).toBe(false);
    });

    it('C10: keeps the screen excerpt for a pane whose transcript has no reply, or that has no transcript', async () => {
        const transport = createFakeChatTransport();
        const c = new Conversation();
        c.prompt('Find the flake');
        transport.set('p-flaky', { agent: 'claude', items: c.items });
        const origin = testHost('origin', [{ ...FLAKY, panes: [{ ...(FLAKY.panes[0] as FakePane), transcript: 'claude' }] }]);
        origin.screens.set('p-flaky', FINISHED_SCREEN);
        setup([origin], { chatTransport: transport });
        await waitFor(() => expect(screen.getByTestId('phone-finished-excerpt-p-flaky').textContent).toBe('Want me to open a PR?'));
        expect(screen.getByTestId('phone-finished-card-p-flaky').getAttribute('data-excerpt-source')).toBe('screen');
    });

    it('marks a card seen on a swipe left, offers Undo, and remembers it on the phone until the pane runs again', async () => {
        const storage = memoryStorage();
        const origin = testHost('origin', [FLAKY]);
        setup([origin], { storage });
        act(() => origin.agentEvent({ type: 'stop', paneID: 'p-flaky', lastAssistantMessage: 'Done.' }));
        const swipe = screen.getByTestId('phone-finished-swipe-p-flaky');
        const surface = swipe.lastElementChild as HTMLElement;
        const pointer = (type: string, clientX: number): void => {
            const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY: 100, button: 0 });
            Object.defineProperty(event, 'pointerId', { value: 1 });
            fireEvent(surface, event);
        };
        vi.useFakeTimers();
        try {
            act(() => {
                pointer('pointerdown', 300);
                pointer('pointermove', 280);
                pointer('pointermove', 100);
                pointer('pointerup', 100);
            });
            // The click that ends a swipe opens nothing.
            act(() => vi.advanceTimersByTime(400));
        } finally {
            vi.useRealTimers();
        }
        expect(screen.queryByTestId('phone-finished-card-p-flaky')).toBeNull();
        expect(JSON.parse(storage.map.get(PHONE_INBOX_SEEN_KEY) ?? '{}')).toEqual({ 'origin/p-flaky': '200' });
        expect(screen.getByTestId('phone-inbox-undo').textContent).toContain('flaky tests marked seen');
        fireEvent.click(screen.getByTestId('phone-inbox-undo-action'));
        expect(screen.getByTestId('phone-finished-card-p-flaky')).toBeTruthy();
        expect(storage.map.has(PHONE_INBOX_SEEN_KEY)).toBe(false);

        // The visible control does the same; a remount still hides it.
        fireEvent.click(screen.getByTestId('phone-finished-seen-p-flaky'));
        await waitFor(() => expect(screen.queryByTestId('phone-finished-card-p-flaky')).toBeNull());
        cleanup();
        setup([origin], { storage });
        act(() => origin.agentEvent({ type: 'stop', paneID: 'p-flaky', lastAssistantMessage: 'Done.' }));
        expect(screen.queryByTestId('phone-finished-card-p-flaky')).toBeNull();

        // It runs again: a new turn, and its finish is news.
        act(() => origin.host.setWorkspaces([{ ...FLAKY, panes: [{ ...FLAKY.panes[0]!, status: 'running', agentStartedAt: 900 }] }]));
        act(() => origin.host.setWorkspaces([{ ...FLAKY, panes: [{ ...FLAKY.panes[0]!, status: 'waitingForInput', agentStartedAt: 900 }] }]));
        act(() => origin.agentEvent({ type: 'stop', paneID: 'p-flaky', lastAssistantMessage: 'Done again.' }));
        expect(screen.getByTestId('phone-finished-card-p-flaky')).toBeTruthy();
    });

    it('keeps a seen mark through a reload, while the host has connected but not yet sent its snapshot', () => {
        const storage = memoryStorage();
        storage.setItem(PHONE_INBOX_SEEN_KEY, JSON.stringify({ 'origin/p-flaky': '200' }));
        const origin = testHost('origin', [FLAKY]);
        // A reload: the socket says hello before the mirror holds anything.
        const store = origin.host.runtime.store;
        act(() => store.setState({ daemon: { ...store.getState().daemon, hasSnapshot: false, state: { ...store.getState().daemon.state, workspaces: [] } } }));
        setup([origin], { storage });
        expect(JSON.parse(storage.map.get(PHONE_INBOX_SEEN_KEY) ?? '{}')).toEqual({ 'origin/p-flaky': '200' });
        act(() => origin.host.setWorkspaces([FLAKY]));
        act(() => origin.agentEvent({ type: 'stop', paneID: 'p-flaky', lastAssistantMessage: 'Done.' }));
        expect(screen.queryByTestId('phone-finished-card-p-flaky')).toBeNull();
        expect(JSON.parse(storage.map.get(PHONE_INBOX_SEEN_KEY) ?? '{}')).toEqual({ 'origin/p-flaky': '200' });
    });

    it('gives each mark its own Undo, for the full time', () => {
        const twin: FakeWorkspace = { id: 'w-flaky-2', name: 'flaky tests', panes: [{ id: 'p-flaky-2', status: 'waitingForInput', agentKind: 'claude', agentStartedAt: 300 }] };
        const origin = testHost('origin', [FLAKY, twin]);
        setup([origin]);
        act(() => {
            origin.agentEvent({ type: 'stop', paneID: 'p-flaky', lastAssistantMessage: 'One.' });
            origin.agentEvent({ type: 'stop', paneID: 'p-flaky-2', lastAssistantMessage: 'Two.' });
        });
        vi.useFakeTimers();
        try {
            fireEvent.click(screen.getByTestId('phone-finished-seen-p-flaky'));
            act(() => vi.advanceTimersByTime(4_000));
            fireEvent.click(screen.getByTestId('phone-finished-seen-p-flaky-2'));
            act(() => vi.advanceTimersByTime(2_000));
            // Same words as the first, but its own five seconds.
            expect(screen.getByTestId('phone-inbox-undo')).toBeTruthy();
            fireEvent.click(screen.getByTestId('phone-inbox-undo-action'));
            expect(screen.getByTestId('phone-finished-card-p-flaky-2')).toBeTruthy();
            expect(screen.queryByTestId('phone-finished-card-p-flaky')).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('lets a vertical drag scroll and never marks the card seen', () => {
        const origin = testHost('origin', [FLAKY]);
        setup([origin]);
        act(() => origin.agentEvent({ type: 'stop', paneID: 'p-flaky', lastAssistantMessage: 'Done.' }));
        const surface = screen.getByTestId('phone-finished-swipe-p-flaky').lastElementChild as HTMLElement;
        const pointer = (type: string, clientX: number, clientY: number): void => {
            const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 });
            Object.defineProperty(event, 'pointerId', { value: 1 });
            fireEvent(surface, event);
        };
        act(() => {
            pointer('pointerdown', 300, 100);
            pointer('pointermove', 290, 160);
            pointer('pointermove', 100, 300);
            pointer('pointerup', 100, 300);
        });
        expect(screen.getByTestId('phone-finished-swipe-p-flaky').getAttribute('data-swipe-offset')).toBe('0');
        expect(screen.getByTestId('phone-finished-card-p-flaky')).toBeTruthy();
    });
});

describe('Working', () => {
    it('lists a running agent with its task and how long it has run', () => {
        const origin = testHost('origin', [WEB]);
        setup([origin]);
        const row = screen.getByTestId('phone-inbox-working-p-web');
        expect(within(row).getByTestId('phone-inbox-working-task-p-web').textContent).toBe('Checking the labels in the browser');
        expect(row.textContent).toContain('2m');
    });
});

describe('several hosts', () => {
    it('shows a chip per host with its dot, names the host on each card, and filters by the chip', async () => {
        const origin = testHost('origin', [API]);
        const air = testHost('phone:air', [TF]);
        origin.screens.set('p-api', CLAUDE_BASH);
        air.screens.set('p-tf', TERRAFORM);
        setup([origin, air]);
        await waitFor(() => expect(screen.getByTestId('phone-reply-p-tf-y')).toBeTruthy());
        expect(within(screen.getByTestId('phone-inbox-hosts')).getAllByRole('button').map((chip) => chip.textContent)).toEqual(['All', 'origin', 'phone:air']);
        expect(screen.getByTestId('phone-needs-sub-p-tf').textContent).toContain('phone:air · ');
        fireEvent.click(screen.getByTestId('phone-inbox-host-phone:air'));
        expect(screen.queryByTestId('phone-needs-card-p-api')).toBeNull();
        expect(screen.getByTestId('phone-needs-card-p-tf')).toBeTruthy();
        fireEvent.click(screen.getByTestId('phone-inbox-host-all'));
        expect(screen.getByTestId('phone-needs-card-p-api')).toBeTruthy();
    });

    it('says a host is out of reach when the chips narrow to it, rather than All clear', () => {
        const origin = testHost('origin', [API]);
        const air = testHost('phone:air', [TF]);
        setup([origin, air]);
        act(() => air.host.runtime.store.getState().setConnectionStatus('reconnecting'));
        expect(screen.queryByTestId('phone-inbox-unreachable')).toBeNull();
        fireEvent.click(screen.getByTestId('phone-inbox-host-phone:air'));
        expect(screen.getByTestId('phone-inbox-unreachable').textContent).toContain("Can't reach phone:air");
        expect(screen.queryByTestId('phone-inbox-all-clear')).toBeNull();
    });

    it('says no host answers when none does', () => {
        const origin = testHost('origin', [API], false);
        const air = testHost('phone:air', [TF], false);
        setup([origin, air]);
        expect(screen.getByTestId('phone-inbox-unreachable').textContent).toContain("Can't reach any host");
    });
});

describe('a wait still being read', () => {
    it('is held back, and the Inbox does not say All clear meanwhile', () => {
        const origin = testHost('origin', [API]);
        // A capture that never answers.
        (origin.host.runtime as unknown as { commands: Record<string, unknown> }).commands['capturePane'] = () => new Promise(() => undefined);
        setup([origin]);
        expect(screen.getByTestId('phone-inbox-checking').textContent).toContain('1 pane');
        expect(screen.queryByTestId('phone-inbox-all-clear')).toBeNull();
        expect(screen.queryByTestId('phone-needs-card-p-api')).toBeNull();
    });
});

