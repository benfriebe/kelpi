/**
 * Chat in the phone's session, at the assembly (CHAT-VIEW.md §5.1, task T5): the places and their
 * memory, the header's toggle, C6's detached terminal (no `attach-pane`, no geometry while Chat
 * shows), raw keys through Terminal, "Watch in Terminal", the image viewer as a history entry, the
 * dock's bubble, and the pane's actions in Chat.
 *
 * The App is the real one over a fake socket (as `App.phone-shell.test.tsx` drives it); the
 * transcript comes from the fake transport (`phone/chat/fake-transport.ts`) through the shell's
 * `chatTransport` seam, so what is pinned here is the shell's wiring, not the wire.
 */

import type { JsonObject } from '@kelpi/protocol';
import { createStore as createDaemonStore, emptyDaemonState } from '@kelpi/daemon/store';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';
import type { StorageLike } from './app/config';
import { completeHandshake, createFakeSocketFactory } from './connection';
import { AGENT_VIEW_KEY, PHONE_PLACE_KEY, navHistoryDepth } from './phone';
import { resetAgentSignals } from './phone/agent-signals';
import { createFakeChatTransport, type FakeChatTransport } from './phone/chat/fake-transport';
import { Conversation, fileRef, image } from './phone/chat/fixtures';
import { resetChatSends } from './phone/chat/sends';
import { resetChatFeedCache } from './phone/chat/use-chat-feed';
import { resetPrompts } from './phone/prompt-capture';
import { resetAgentPlaceMemory } from './phone/session/session-view';
import { TYPING_MODE_KEY } from './phone/session/typing-mode';
import { createFakePhoneWindow } from './phone/testing';
import { createKelpiRuntime, createKelpiStore } from './state';
import { resetPhoneKeyBarModeForTests } from './terminal';
import { createFakeRendererFactory } from './terminal/testing';

const W1 = 'AAAAAAAA-0000-4000-8000-0000000000C1';
const PANE_A = 'DDDDDDDD-0000-4000-8000-0000000000C1';
const PANE_B = 'DDDDDDDD-0000-4000-8000-0000000000C2';
const NOW = 1_755_500_000_000;

type PaneFields = Record<string, unknown>;

/** W1: PANE_A (the shown one) and PANE_B, with the fields a test gives each. */
function state(a: PaneFields, b: PaneFields = {}): JsonObject {
    const store = createDaemonStore(emptyDaemonState('/Users/test'));
    store.dispatch({ type: 'create-workspace', id: W1, paneID: PANE_A, name: 'paddock', color: 'blue', now: NOW });
    store.dispatch({ type: 'split-pane', workspaceID: W1, paneID: PANE_B, sourcePaneID: PANE_A, direction: 'horizontal', now: NOW });
    store.dispatch({ type: 'focus-pane', workspaceID: W1, paneID: PANE_A });
    const raw = JSON.parse(JSON.stringify(store.getState())) as { workspaces: { panes: Record<string, unknown>[] }[] };
    for (const pane of raw.workspaces[0]?.panes ?? []) Object.assign(pane, pane['id'] === PANE_A ? a : b);
    return raw as unknown as JsonObject;
}

const CLAUDE: PaneFields = { agentKind: 'claude', agentSessionID: 's-claude', transcript: 'claude', status: 'idle' };

function memoryStorage(initial: Record<string, string> = {}): StorageLike {
    const map = new Map(Object.entries(initial));
    return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => void map.set(key, value), removeItem: (key) => void map.delete(key) };
}

function conversation(): Conversation {
    const c = new Conversation(Date.UTC(2026, 11, 8, 9), 'shell');
    c.prompt('Label the paddocks', { images: [image('11.c0.i0', 'Pasted', 1170, 880)] });
    c.tool({ tool: 'mcp', name: 'mcp__browser__shot', summary: 'Took a browser screenshot of localhost:5180', images: [image('22.c1.i0', 'Browser screenshot', 1280, 800)] });
    c.text('Each paddock has its label now.', '<p>Each paddock has its label now.</p>');
    c.end(60_000, 1);
    return c;
}

interface Harness {
    readonly transport: FakeChatTransport;
    sent(): Record<string, unknown>[];
    ofType(type: string, paneID?: string): Record<string, unknown>[];
    commands(name: string): Record<string, unknown>[];
    answer(command: string, reply: JsonObject): void;
}

function setup(a: PaneFields = CLAUDE, b: PaneFields = {}, transcriptTitle: string | null = null): Harness {
    const sockets = createFakeSocketFactory();
    const runtime = createKelpiRuntime({
        url: 'ws://daemon.test/ws',
        token: 'tok',
        socketFactory: sockets.factory,
        store: createKelpiStore(),
        notifications: null,
        tokenStorage: null,
        heartbeatIntervalMs: 0,
        backoff: { initialMs: 10, maxMs: 10, factor: 1, jitter: 0 }
    });
    const transport = createFakeChatTransport({ imageURL: (shown, size) => `https://daemon.test/transcript-assets/${PANE_A}/main/${shown.ref}?size=${size}` });
    transport.set(PANE_A, { agent: 'claude', title: transcriptTitle, items: conversation().items });
    render(
        <App
            runtime={runtime}
            createRenderer={createFakeRendererFactory().factory}
            formFactorWindow={createFakePhoneWindow()}
            phoneHostStorage={memoryStorage({ [PHONE_PLACE_KEY]: JSON.stringify({ host: 'origin', workspaceID: W1 }) })}
            phoneChatTransport={() => transport}
        />
    );
    act(() => completeHandshake(sockets.last(), { state: state(a, b) }));
    const sent = (): Record<string, unknown>[] => sockets.last().messages();
    return {
        transport,
        sent,
        ofType: (type, paneID) => sent().filter((message) => message['type'] === type && (paneID === undefined || message['paneID'] === paneID)),
        commands: (name) =>
            sent()
                .filter((message) => message['type'] === 'command')
                .map((message) => message['payload'] as Record<string, unknown>)
                .filter((payload) => payload['command'] === name),
        answer(command, reply) {
            const message = [...sent()].reverse().find((entry) => entry['type'] === 'command' && (entry['payload'] as Record<string, unknown>)['command'] === command);
            if (message === undefined) throw new Error(`no ${command} command was sent`);
            act(() => sockets.last().emit({ type: 'command-reply', id: message['id'] as string, reply }));
        }
    };
}

async function settle(): Promise<void> {
    for (let round = 0; round < 6; round += 1) {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
    }
}

function viewOf(): string | null {
    return screen.getByTestId('phone-session').getAttribute('data-session-view');
}

/** PTY traffic for a pane: what C6 says Chat never sends. */
function ptyFor(h: Harness, paneID: string): Record<string, unknown>[] {
    return [...h.ofType('attach-pane', paneID), ...h.ofType('resize-pane', paneID)];
}

afterEach(async () => {
    cleanup();
    resetAgentSignals();
    resetPrompts();
    resetPhoneKeyBarModeForTests();
    resetChatFeedCache();
    resetChatSends();
    resetAgentPlaceMemory();
    await settle();
});

describe('Chat and Terminal, the places (§5.1, C1)', () => {
    it('opens a Claude pane with a transcript in Chat, with the toggle in the header and the conversation on screen', async () => {
        setup();
        await settle();
        expect(viewOf()).toBe('chat');
        const toggle = screen.getByTestId('phone-place-toggle');
        expect(within(toggle).getByRole('button', { name: 'Chat' }).getAttribute('aria-pressed')).toBe('true');
        expect(within(toggle).getByRole('button', { name: 'Terminal' }).getAttribute('aria-pressed')).toBe('false');
        expect(screen.getByText('Each paddock has its label now.')).toBeTruthy();
        // The dock is the terminal's own (C2): the composer is there.
        expect(screen.getByTestId('phone-composer')).toBeTruthy();
    });

    it('keeps a shell, and an agent pane whose transcript was not found, in the terminal with no toggle', async () => {
        setup({ agentKind: 'claude', agentSessionID: 's', transcript: null, status: 'idle' });
        await settle();
        expect(viewOf()).toBe('terminal');
        expect(screen.queryByTestId('phone-place-toggle')).toBeNull();
        fireEvent.click(screen.getByTestId('phone-more'));
        const row = screen.getByRole('button', { name: /Chat needs Kelpi's hooks/ });
        expect(row.hasAttribute('disabled') || row.getAttribute('aria-disabled') === 'true').toBe(true);
        cleanup();
        setup({ agentKind: null, transcript: null });
        await settle();
        expect(viewOf()).toBe('terminal');
        expect(screen.queryByTestId('phone-place-toggle')).toBeNull();
    });

    it("says the transcript's title in the header while Chat shows, and the pane's own heading elsewhere", async () => {
        setup({ ...CLAUDE, title: '✳ Claude Code' }, {}, 'Round grazing days down');
        await settle();
        expect(viewOf()).toBe('chat');
        await waitFor(() => expect(screen.getByTestId('phone-pane-title').textContent).toBe('Claude · Round grazing days down'));
        // Terminal shows the pane's own heading: its task is the terminal's own title.
        fireEvent.click(screen.getByTestId('phone-place-terminal'));
        expect(screen.getByTestId('phone-pane-title').textContent).not.toContain('Round grazing days down');
        fireEvent.click(screen.getByTestId('phone-place-chat'));
        // Back in Chat, at once, from the chat this page keeps.
        expect(screen.getByTestId('phone-pane-title').textContent).toBe('Claude · Round grazing days down');
    });

    it('keeps the pane heading in Chat when the transcript has no title', async () => {
        setup();
        await settle();
        expect(viewOf()).toBe('chat');
        expect(screen.getByTestId('phone-pane-title').textContent).toBe('Claude');
    });

    it('remembers the choice per agent kind under the new key, pushing nothing on the history', async () => {
        setup();
        await settle();
        const depth = navHistoryDepth(window.history.state);
        fireEvent.click(screen.getByTestId('phone-place-terminal'));
        expect(viewOf()).toBe('terminal');
        expect(JSON.parse(localStorage.getItem(AGENT_VIEW_KEY) ?? '{}')).toEqual({ claude: 'terminal' });
        expect(localStorage.getItem('kelpi.phone.session-view')).toBeNull();
        await settle();
        expect(navHistoryDepth(window.history.state)).toBe(depth);
        cleanup();
        resetChatFeedCache();
        // Another Claude pane, on another open: Terminal, as chosen.
        setup();
        await settle();
        expect(viewOf()).toBe('terminal');
        fireEvent.click(screen.getByTestId('phone-place-chat'));
        expect(viewOf()).toBe('chat');
        expect(JSON.parse(localStorage.getItem(AGENT_VIEW_KEY) ?? '{}')).toEqual({ claude: 'chat' });
    });
});

describe('C6: the terminal is detached while Chat shows', () => {
    it('attaches nothing and claims no size for the pane while Chat shows; Terminal attaches it; Chat again detaches it', async () => {
        const h = setup();
        await settle();
        expect(viewOf()).toBe('chat');
        expect(ptyFor(h, PANE_A)).toEqual([]);
        expect(document.querySelector(`[data-testid="pane-body-${PANE_A}"] [data-terminal-host]`)).toBeNull();
        // Following the transcript is all Chat asks for.
        expect(h.transport.followers(PANE_A)).toBe(1);

        fireEvent.click(screen.getByTestId('phone-place-terminal'));
        await waitFor(() => expect(h.ofType('attach-pane', PANE_A)).toHaveLength(1));
        expect(h.transport.followers(PANE_A)).toBe(0);

        fireEvent.click(screen.getByTestId('phone-place-chat'));
        await waitFor(() => expect(h.ofType('detach-pane', PANE_A)).toHaveLength(1));
        const after = h.sent().length;
        await settle();
        expect(h.sent().slice(after).filter((message) => message['paneID'] === PANE_A && (message['type'] === 'attach-pane' || message['type'] === 'resize-pane'))).toEqual([]);
    });

    it('Select text over Chat selects the chat\'s own words, and keeps the terminal detached (T8)', async () => {
        const h = setup();
        await settle();
        fireEvent.click(screen.getByTestId('phone-more'));
        fireEvent.click(screen.getByRole('button', { name: /^Select text/ }));
        await settle();
        // The chat itself, not a capture of the terminal's screen.
        expect(viewOf()).toBe('chat');
        expect(screen.getByTestId('phone-chat-select')).toBeTruthy();
        expect(screen.getByTestId('phone-chat-list').getAttribute('data-selecting')).toBe('true');
        expect(ptyFor(h, PANE_A)).toEqual([]);
        fireEvent.click(screen.getByTestId('phone-chat-select-done'));
        expect(screen.queryByTestId('phone-chat-select')).toBeNull();
    });

    it('Find… over Chat opens the chat\'s own Find bar, its field focused inside the tap (T8)', async () => {
        const h = setup();
        await settle();
        fireEvent.click(screen.getByTestId('phone-more'));
        fireEvent.click(screen.getByRole('button', { name: /^Find…/ }));
        expect(viewOf()).toBe('chat');
        const field = screen.getByTestId('phone-chat-find-field');
        expect(document.activeElement).toBe(field);
        expect(ptyFor(h, PANE_A)).toEqual([]);
    });

    it("raw keys go through Terminal: ⌨ attaches and types raw, Done comes back to Chat and detaches", async () => {
        const h = setup();
        await settle();
        fireEvent.click(screen.getByTestId('phone-composer-keys'));
        expect(viewOf()).toBe('terminal');
        expect(screen.getByTestId('phone-content').getAttribute('data-phone-typing')).toBe('raw');
        await waitFor(() => expect(h.ofType('attach-pane', PANE_A)).toHaveLength(1));
        // The place is unchanged: raw keys are a way of typing, not a choice of view.
        expect(localStorage.getItem(AGENT_VIEW_KEY)).toBeNull();
        expect(within(screen.getByTestId('phone-place-toggle')).getByRole('button', { name: 'Terminal' }).getAttribute('aria-pressed')).toBe('true');
        await waitFor(() => expect(document.querySelector('[data-terminal-key="done"]')).not.toBeNull());
        fireEvent.click(document.querySelector('[data-terminal-key="done"]') as HTMLElement);
        expect(viewOf()).toBe('chat');
        expect(localStorage.getItem(TYPING_MODE_KEY)).toBeNull();
        await waitFor(() => expect(h.ofType('detach-pane', PANE_A)).toHaveLength(1));
    });

    it('"Watch in Terminal" shows the terminal for this visit without changing what is remembered', async () => {
        const h = setup({ ...CLAUDE, status: 'running', agentStartedAt: NOW });
        await settle();
        fireEvent.click(within(document.querySelector('[data-chat-part="working"]') as HTMLElement).getByRole('button', { name: 'Watch in Terminal' }));
        expect(viewOf()).toBe('terminal');
        await waitFor(() => expect(h.ofType('attach-pane', PANE_A)).toHaveLength(1));
        expect(localStorage.getItem(AGENT_VIEW_KEY)).toBeNull();
        // The toggle says where the person is, and takes them back.
        fireEvent.click(screen.getByTestId('phone-place-chat'));
        expect(viewOf()).toBe('chat');
    });
});

describe("what Chat opens and sends", () => {
    it('opens the image viewer as one history entry, which the system\'s Back closes, leaving the chat', async () => {
        setup();
        await settle();
        const depth = navHistoryDepth(window.history.state);
        fireEvent.click(screen.getByRole('button', { name: /^Open the image: Browser screenshot, 1280 by 800/ }));
        await settle();
        const dialog = screen.getByRole('dialog', { name: /2 of 2/ });
        expect(dialog).toBeTruthy();
        expect(navHistoryDepth(window.history.state)).toBe(depth + 1);
        act(() => {
            window.history.back();
        });
        await settle();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(viewOf()).toBe('chat');
        expect(navHistoryDepth(window.history.state)).toBe(depth);
        // ✕ goes back the same way.
        fireEvent.click(screen.getByRole('button', { name: /^Open the image: Pasted, 1170 by 880/ }));
        await settle();
        fireEvent.click(screen.getByTestId('phone-chat-lightbox-close'));
        await settle();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(navHistoryDepth(window.history.state)).toBe(depth);
    });

    it("draws a message sent from the dock at once, says Sent when the host took it, and gives way to the transcript's prompt", async () => {
        const h = setup();
        await settle();
        fireEvent.change(screen.getByTestId('phone-composer-field'), { target: { value: 'Make the labels bigger' } });
        fireEvent.click(screen.getByTestId('phone-composer-send'));
        const bubble = (): HTMLElement | null => document.querySelector('[data-chat-part="sending"]');
        expect(bubble()?.textContent).toContain('Make the labels bigger');
        expect(bubble()?.getAttribute('data-phase')).toBe('sending');
        await waitFor(() => expect(h.commands('pane-send')).toHaveLength(1));
        h.answer('pane-send', { ok: true });
        await waitFor(() => expect(h.commands('pane-send-key')).toHaveLength(1));
        h.answer('pane-send-key', { ok: true });
        await settle();
        expect(bubble()?.getAttribute('data-phase')).toBe('sent');
        const c = new Conversation(Date.UTC(2026, 11, 8, 10), 'later');
        act(() => h.transport.append(PANE_A, [c.prompt('Make the labels bigger')]));
        expect(bubble()).toBeNull();
        expect(Array.from(document.querySelectorAll('[data-chat-part="prompt"]')).at(-1)?.textContent).toContain('Make the labels bigger');
    });

    it("drops the bubble when the send fails, and the text goes back in the field", async () => {
        const h = setup();
        await settle();
        fireEvent.change(screen.getByTestId('phone-composer-field'), { target: { value: 'This will not go' } });
        fireEvent.click(screen.getByTestId('phone-composer-send'));
        expect(document.querySelector('[data-chat-part="sending"]')).not.toBeNull();
        await waitFor(() => expect(h.commands('pane-send')).toHaveLength(1));
        h.answer('pane-send', { ok: false, error: 'pane is gone' });
        await settle();
        expect(document.querySelector('[data-chat-part="sending"]')).toBeNull();
        expect((screen.getByTestId('phone-composer-field') as HTMLTextAreaElement).value).toBe('This will not go');
    });

    it("copies the agent's last reply for Copy last output while Chat shows", async () => {
        setup();
        await settle();
        const writeText = vi.fn(async () => undefined);
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
        try {
            fireEvent.click(screen.getByTestId('phone-more'));
            fireEvent.click(screen.getByRole('button', { name: /^Copy last output/ }));
            await settle();
            expect(writeText).toHaveBeenCalledWith('Each paddock has its label now.');
            expect(screen.getByText("Copied Claude's last reply")).toBeTruthy();
        } finally {
            delete (navigator as { clipboard?: unknown }).clipboard;
        }
    });

    it('shows another pane its own place, unfollowing the one it left', async () => {
        const h = setup(CLAUDE, { agentKind: 'codex', agentSessionID: 's-codex', transcript: 'codex', status: 'idle' });
        const codex = new Conversation(Date.UTC(2026, 11, 8, 9), 'codex');
        codex.prompt('Add a CSV export');
        codex.text('The export is in.', '<p>The export is in.</p>');
        h.transport.set(PANE_B, { agent: 'codex', items: codex.items });
        await settle();
        expect(h.transport.followers(PANE_A)).toBe(1);
        // The switcher's pane chip focuses B, as on the device.
        fireEvent.click(screen.getByTestId('phone-switcher-pill'));
        fireEvent.click(screen.getByTestId(`phone-pane-show-${PANE_B}`));
        await settle();
        expect(viewOf()).toBe('chat');
        expect(screen.getByText('The export is in.')).toBeTruthy();
        expect(h.transport.followers(PANE_A)).toBe(0);
        expect(h.transport.followers(PANE_B)).toBe(1);
        expect(ptyFor(h, PANE_B)).toEqual([]);
    });
});

describe('T8: subagent chats, Find and text size in the shell', () => {
    function withSubagent(h: Harness): void {
        const c = new Conversation(Date.UTC(2026, 11, 8, 9), 'parent');
        c.prompt('Explore the rotation code');
        c.tool({
            tool: 'agent',
            name: 'Agent',
            summary: 'Agent: Explore the rotation code',
            durationMs: 90_000,
            subagent: { thread: 'a1b2c3', type: 'Explore', steps: 2 },
            output: { head: 'Rotation is decided in grazing.js.', tail: null, lines: 1, exitCode: null, more: false }
        });
        c.text('The subagent found it.', '<p>The subagent found it.</p>');
        c.end(100_000, 1);
        h.transport.set(PANE_A, { agent: 'claude', items: c.items });
        const child = new Conversation(Date.UTC(2026, 11, 8, 9), 'child');
        child.prompt('Find where rotation is decided');
        child.tool({ tool: 'read', name: 'Read', summary: 'Read grazing.js' });
        child.text('Rotation is decided in grazing.js.', '<p>Rotation is decided in grazing.js.</p>');
        h.transport.set(PANE_A, { agent: 'claude', items: child.items }, 'a1b2c3');
    }

    it("pushes a subagent's chat as one history entry, read only, and Back returns to the chat where it was", async () => {
        const h = setup();
        withSubagent(h);
        await settle();
        const depth = navHistoryDepth(window.history.state);
        fireEvent.click(screen.getByRole('button', { name: /^Agent: Explore the rotation code/ }));
        await settle();
        const thread = screen.getByTestId('phone-chat-thread');
        expect(thread.getAttribute('data-thread')).toBe('a1b2c3');
        expect(within(thread).getByTestId('phone-chat-thread-title').textContent).toBe('Explore · subagent');
        expect(within(thread).getByText('Find where rotation is decided')).toBeTruthy();
        expect(navHistoryDepth(window.history.state)).toBe(depth + 1);
        expect(h.transport.followers(PANE_A, 'a1b2c3')).toBe(1);
        // The pane's own chat stays followed under it, and still no terminal (C6).
        expect(h.transport.followers(PANE_A)).toBe(1);
        expect(ptyFor(h, PANE_A)).toEqual([]);
        act(() => {
            window.history.back();
        });
        await settle();
        expect(screen.queryByTestId('phone-chat-thread')).toBeNull();
        expect(viewOf()).toBe('chat');
        expect(navHistoryDepth(window.history.state)).toBe(depth);
        expect(h.transport.followers(PANE_A, 'a1b2c3')).toBe(0);
        // Its own ‹ goes back the same way.
        fireEvent.click(screen.getByRole('button', { name: /^Agent: Explore the rotation code/ }));
        await settle();
        fireEvent.click(screen.getByTestId('phone-chat-thread-back'));
        await settle();
        expect(screen.queryByTestId('phone-chat-thread')).toBeNull();
        expect(navHistoryDepth(window.history.state)).toBe(depth);
    });

    it("opens a file from a subagent's chat with its thread, and Back lands on that subagent's chat (wave 3)", async () => {
        const h = setup();
        withSubagent(h);
        const child = new Conversation(Date.UTC(2026, 11, 8, 9), 'child');
        child.prompt('Find where rotation is decided');
        child.tool({ tool: 'read', name: 'Read', summary: 'Read grazing.js', file: fileRef('src/grazing.js') });
        child.text('Rotation is decided in grazing.js.', '<p>Rotation is decided in grazing.js.</p>');
        child.end(30_000, 1);
        child.prompt('And where is it called?');
        child.text('From plan.js.', '<p>From plan.js.</p>');
        child.end(5_000, 0);
        h.transport.set(PANE_A, { agent: 'claude', items: child.items }, 'a1b2c3');
        await settle();
        const depth = navHistoryDepth(window.history.state);
        fireEvent.click(screen.getByRole('button', { name: /^Agent: Explore the rotation code/ }));
        await settle();
        const thread = screen.getByTestId('phone-chat-thread');
        // An earlier turn's steps are folded; opened, the Read is a file row that opens its file.
        fireEvent.click(within(thread).getByRole('button', { name: /^Worked/ }));
        await settle();
        fireEvent.click(within(thread).getByRole('button', { name: 'Read grazing.js, src/. Open the file.' }));
        await settle();
        const asked = h.commands('transcript-file');
        expect(asked).toHaveLength(1);
        expect(asked[0]).toMatchObject({ pane_id: PANE_A, thread: 'a1b2c3', path: '/Users/sam/paddock/src/grazing.js' });
        h.answer('transcript-file', { ok: true, pane_id: PANE_A, thread: 'a1b2c3', path: '/Users/sam/paddock/src/grazing.js', name: 'grazing.js', display: 'src/grazing.js', viewer: 'none', size: 12, mtime: 0, viewer_pane: null });
        await settle();
        expect(screen.getByTestId('phone-file-viewer-title').textContent).toBe('grazing.js');
        expect(navHistoryDepth(window.history.state)).toBe(depth + 2);
        act(() => {
            window.history.back();
        });
        await settle();
        expect(screen.queryByTestId('phone-file-viewer')).toBeNull();
        expect(screen.getByTestId('phone-chat-thread').getAttribute('data-thread')).toBe('a1b2c3');
        expect(navHistoryDepth(window.history.state)).toBe(depth + 1);
        act(() => {
            window.history.back();
        });
        await settle();
        expect(screen.queryByTestId('phone-chat-thread')).toBeNull();
        expect(viewOf()).toBe('chat');
        expect(navHistoryDepth(window.history.state)).toBe(depth);
    });

    it('⌨ from Chat takes the caret inside the tap with the keyboard proxy, and Done lets it go (iOS)', async () => {
        setup();
        await settle();
        fireEvent.click(screen.getByTestId('phone-composer-keys'));
        // Inside the tap, with no engine input yet (Chat mounted none, C6): the shell's hidden text
        // field has the caret, which is what lets iOS raise its keyboard. The hand-off to the
        // engine's input is `session/keyboard-proxy.test.tsx`'s (this fake engine opens none).
        expect(document.activeElement).toBe(screen.getByTestId('phone-keyboard-proxy'));
        expect(screen.getByTestId('phone-content').getAttribute('data-phone-typing')).toBe('raw');
        await waitFor(() => expect(document.querySelector('[data-terminal-key="done"]')).not.toBeNull());
        fireEvent.click(document.querySelector('[data-terminal-key="done"]') as HTMLElement);
        expect(document.activeElement).not.toBe(screen.getByTestId('phone-keyboard-proxy'));
    });

    it('steps the chat text size with A− and A+ in ⋯, keeps it on the phone, and keeps the sheet open', async () => {
        setup();
        await settle();
        expect(screen.getByTestId('phone-chat-list').getAttribute('data-text-size')).toBe('15');
        fireEvent.click(screen.getByTestId('phone-more'));
        fireEvent.click(screen.getByTestId('phone-menu-chat-text-size-up'));
        fireEvent.click(screen.getByTestId('phone-menu-chat-text-size-up'));
        expect(screen.getByTestId('phone-menu-chat-text-size-value').textContent).toBe('17 px');
        expect(screen.getByTestId('phone-chat-list').getAttribute('data-text-size')).toBe('17');
        expect(localStorage.getItem('kelpi.phone.chat-size')).toBe('17');
        fireEvent.click(screen.getByTestId('phone-menu-chat-text-size-down'));
        expect(localStorage.getItem('kelpi.phone.chat-size')).toBe('16');
        localStorage.removeItem('kelpi.phone.chat-size');
    });
});
