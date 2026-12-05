/**
 * T8 over the Chat place, against the fake transport: Find in Chat, Select text, the text size and
 * its pinch, a subagent's chat (`thread`, read only), and the screen that pushes one.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ChatItem, ToolItem } from '@kelpi/core/transcript';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFakeChatTransport, type FakeChatTransport } from './fake-transport';
import { Conversation } from './fixtures';
import { PhoneChatThreadScreen, subagentStatus } from './PhoneChatThreadScreen';
import { PhoneChatView, resetChatOpenCache, type PhoneChatViewProps } from './PhoneChatView';
import { beginChatSend, resetChatSends } from './sends';
import { PHONE_CHAT_SIZE_KEY, resetChatTextSizeForTests } from './text-size';
import { resetChatFeedCache } from './use-chat-feed';

const PANE = 'p1';
const HOST = 'origin';
const NOW = Date.UTC(2026, 11, 8, 12);

afterEach(() => {
    cleanup();
    resetChatFeedCache();
    resetChatSends();
    resetChatOpenCache();
    localStorage.removeItem(PHONE_CHAT_SIZE_KEY);
    resetChatTextSizeForTests();
});

async function settle(rounds = 8): Promise<void> {
    for (let at = 0; at < rounds; at += 1) {
        await act(async () => {
            await Promise.resolve();
        });
    }
}

function baseProps(transport: FakeChatTransport, extra: Partial<PhoneChatViewProps> = {}): PhoneChatViewProps {
    return {
        transport,
        hostKey: HOST,
        paneID: PANE,
        agent: 'claude',
        running: false,
        waiting: false,
        workingSince: null,
        lightboxOpen: false,
        onOpenLightbox: vi.fn(),
        onCloseLightbox: vi.fn(),
        onWatchTerminal: vi.fn(),
        now: NOW,
        ...extra
    };
}

function draw(transport: FakeChatTransport, extra: Partial<PhoneChatViewProps> = {}) {
    const props = baseProps(transport, extra);
    const view = render(
        <div style={{ height: 800 }}>
            <PhoneChatView {...props} />
        </div>
    );
    return {
        view,
        rerender: (next: Partial<PhoneChatViewProps>) =>
            view.rerender(
                <div style={{ height: 800 }}>
                    <PhoneChatView {...props} {...next} />
                </div>
            )
    };
}

/** Two finished turns; the first ran a command whose output names the gate paddock. */
function twoTurns(): { readonly items: ChatItem[]; readonly run: ToolItem } {
    const c = new Conversation();
    c.prompt('Check the fences');
    const run = c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran fence-check', command: 'fence-check --all', output: { head: 'north ok\ngate paddock: loose wire\nsouth ok', tail: null, lines: 3, exitCode: 0, more: false } });
    c.text('One loose wire.', '<p>One loose wire.</p>');
    c.end(20_000, 1);
    c.turn();
    c.prompt('Fix the gate');
    c.text('The gate paddock is fixed.', '<p>The gate paddock is fixed.</p>');
    c.end(9_000, 0);
    return { items: c.items, run };
}

describe('Find in Chat (T8)', () => {
    it('opens on Find…, searches the loaded items from the newest match, and brings a folded step on screen', async () => {
        const transport = createFakeChatTransport();
        const { items, run } = twoTurns();
        transport.set(PANE, { agent: 'claude', items });
        const onInputFocusChange = vi.fn();
        const { rerender } = draw(transport, { onInputFocusChange });
        await settle();
        // The first turn is folded: its command is not on screen.
        expect(document.querySelector(`[data-row-key="${run.id}"]`)).toBeNull();
        act(() => rerender({ findRequest: 1, onInputFocusChange }));
        const field = screen.getByTestId('phone-chat-find-field');
        expect(document.activeElement).toBe(field);
        expect(onInputFocusChange).toHaveBeenCalledWith(true);
        fireEvent.change(field, { target: { value: 'gate paddock' } });
        // Newest first: the reply of the second turn.
        expect(screen.getByTestId('phone-chat-find-count').textContent).toBe('2 of 2');
        expect(document.querySelector('[data-find-current="true"]')?.getAttribute('data-row-kind')).toBe('text');
        // Up: the older match, in the folded turn's output. Its fold and its row open.
        fireEvent.click(screen.getByTestId('phone-chat-find-previous'));
        expect(screen.getByTestId('phone-chat-find-count').textContent).toBe('1 of 2');
        const current = document.querySelector('[data-find-current="true"]');
        expect(current?.getAttribute('data-row-key')).toBe(run.id);
        expect(current?.querySelector('[data-chat-part="output"]')?.textContent).toContain('gate paddock: loose wire');
        // And round again.
        fireEvent.click(screen.getByTestId('phone-chat-find-previous'));
        expect(screen.getByTestId('phone-chat-find-count').textContent).toBe('2 of 2');
        fireEvent.keyDown(field, { key: 'Escape' });
        expect(screen.queryByTestId('phone-chat-find')).toBeNull();
        expect(document.querySelector('[data-find-current="true"]')).toBeNull();
        expect(onInputFocusChange).toHaveBeenLastCalledWith(false);
    });

    it('says when nothing matches, and pages back for an older match with Earlier', async () => {
        const transport = createFakeChatTransport();
        const c = new Conversation();
        c.prompt('Where is the water trough?');
        c.text('By the north gate.', '<p>By the north gate.</p>');
        c.end(5_000, 0);
        for (let turn = 0; turn < 4; turn += 1) {
            c.turn();
            c.prompt(`Tidy paddock ${String(turn)}`);
            c.text('Tidied.', '<p>Tidied.</p>');
            c.end(5_000, 0);
        }
        transport.set(PANE, { agent: 'claude', items: c.items });
        const { rerender } = draw(transport);
        await settle();
        const loaded = Number(screen.getByTestId('phone-chat-view').getAttribute('data-chat-items'));
        expect(loaded).toBeLessThan(c.items.length);
        act(() => rerender({ findRequest: 1 }));
        fireEvent.change(screen.getByTestId('phone-chat-find-field'), { target: { value: 'trough' } });
        expect(screen.getByTestId('phone-chat-find-count').textContent).toBe('No matches');
        fireEvent.click(screen.getByTestId('phone-chat-find-earlier'));
        await settle(30);
        expect(screen.getByTestId('phone-chat-find-count').textContent).toBe('1 of 1');
        expect(document.querySelector('[data-find-current="true"]')?.textContent).toContain('Where is the water trough?');
    });
});

describe('Select text over Chat (T8)', () => {
    it('makes the words selectable, opens nothing on a tap, and copies the chat as text', async () => {
        const transport = createFakeChatTransport();
        const { items, run } = twoTurns();
        transport.set(PANE, { agent: 'claude', items });
        const copyText = vi.fn();
        const { rerender } = draw(transport, { actions: { copyText } });
        await settle();
        act(() => rerender({ selectRequest: 1, actions: { copyText } }));
        expect(screen.getByTestId('phone-chat-list').getAttribute('data-selecting')).toBe('true');
        // A tap on the folded turn's Worked row opens nothing while selecting.
        const worked = screen.getAllByRole('button', { name: /^Worked/ })[0] as HTMLElement;
        fireEvent.click(worked);
        expect(document.querySelector(`[data-row-key="${run.id}"]`)).toBeNull();
        fireEvent.click(screen.getByTestId('phone-chat-select-copy'));
        expect(copyText).toHaveBeenCalledTimes(1);
        expect(copyText.mock.calls[0]?.[0]).toContain('You: Check the fences');
        expect(screen.getByTestId('phone-chat-select').textContent).toContain('Copied the chat as text');
        fireEvent.click(screen.getByTestId('phone-chat-select-done'));
        expect(screen.getByTestId('phone-chat-list').getAttribute('data-selecting')).toBeNull();
        fireEvent.click(screen.getAllByRole('button', { name: /^Worked/ })[0] as HTMLElement);
        expect(document.querySelector(`[data-row-key="${run.id}"]`)).not.toBeNull();
    });
});

describe('Chat text size (T8, §5.6)', () => {
    it("follows the phone's own size, and a pinch on the list sets it and keeps it", async () => {
        localStorage.setItem(PHONE_CHAT_SIZE_KEY, '18');
        const transport = createFakeChatTransport();
        transport.set(PANE, { agent: 'claude', items: twoTurns().items });
        draw(transport);
        await settle();
        const list = screen.getByTestId('phone-chat-list');
        expect(list.getAttribute('data-text-size')).toBe('18');
        expect(list.style.getPropertyValue('--kelpi-chat-text')).toBe('18px');
        const touch = (x: number) => ({ clientX: x, clientY: 300, identifier: x });
        fireEvent.touchStart(list, { touches: [touch(100), touch(200)] });
        fireEvent.touchMove(list, { touches: [touch(50), touch(250)] });
        // Twice as far apart: twice the size, clamped to 30, live.
        expect(list.getAttribute('data-text-size')).toBe('30');
        fireEvent.touchEnd(list, { touches: [touch(50)] });
        expect(localStorage.getItem(PHONE_CHAT_SIZE_KEY)).toBe('30');
        expect(list.getAttribute('data-text-size')).toBe('30');
        // One finger is the list's own scroll, never a size.
        fireEvent.touchStart(list, { touches: [touch(100)] });
        fireEvent.touchMove(list, { touches: [touch(10)] });
        fireEvent.touchEnd(list, { touches: [] });
        expect(localStorage.getItem(PHONE_CHAT_SIZE_KEY)).toBe('30');
    });
});

describe("a subagent's chat (T8)", () => {
    function parentAndChild() {
        const parent = new Conversation();
        parent.prompt('Explore the rotation code');
        const agent = parent.tool({
            tool: 'agent',
            name: 'Agent',
            summary: 'Agent: Explore the rotation code',
            durationMs: 120_000,
            subagent: { thread: 'a1b2c3', type: 'Explore', steps: 2 },
            output: { head: 'Rotation is decided in grazing.js.', tail: null, lines: 1, exitCode: null, more: false }
        });
        parent.text('The subagent found it.', '<p>The subagent found it.</p>');
        parent.end(130_000, 1);
        const child = new Conversation(undefined, 's');
        child.prompt('Find where rotation is decided');
        child.tool({ tool: 'search', name: 'Grep', summary: 'Searched for "rotate"' });
        child.tool({ tool: 'read', name: 'Read', summary: 'Read grazing.js' });
        child.text('Rotation is decided in grazing.js.', '<p>Rotation is decided in grazing.js.</p>');
        return { parent, agent, child };
    }

    it('reads its thread on every verb, read only: no bubbles of the dock, no waiting card', async () => {
        const transport = createFakeChatTransport();
        const { child } = parentAndChild();
        transport.set(PANE, { agent: 'claude', items: child.items }, 'a1b2c3');
        beginChatSend(`${HOST}/${PANE}`, 'sent from the dock');
        draw(transport, { thread: 'a1b2c3', readOnly: true, waiting: true });
        await settle();
        expect(transport.requests.filter((r) => r.method === 'window').every((r) => r.thread === 'a1b2c3')).toBe(true);
        expect(transport.requests.filter((r) => r.method === 'follow').every((r) => r.thread === 'a1b2c3')).toBe(true);
        expect(screen.getByTestId('phone-chat-list').textContent).toContain('Rotation is decided in grazing.js.');
        expect(document.querySelector('[data-row-kind="send"]')).toBeNull();
        expect(document.querySelector('[data-chat-part="pending"]')).toBeNull();
    });

    it("the parent's row says the kind, steps and time, shows the report, and its chevron asks for the thread", async () => {
        const transport = createFakeChatTransport();
        const { parent, agent } = parentAndChild();
        transport.set(PANE, { agent: 'claude', items: parent.items });
        const onOpenSubagent = vi.fn();
        draw(transport, { actions: { onOpenSubagent } });
        await settle();
        const row = screen.getByRole('button', { name: /^Agent: Explore the rotation code, Explore · 2 steps · 2m\. Open the subagent's chat\.$/ });
        expect(row.closest('[data-chat-part="tool"]')?.querySelector('[data-chat-part="subagent-report"]')?.textContent).toBe('Rotation is decided in grazing.js.');
        fireEvent.click(row);
        expect(onOpenSubagent).toHaveBeenCalledWith(agent);
    });

    it('the pushed screen names the subagent, reads its status live from the parent, and goes Back', async () => {
        const transport = createFakeChatTransport();
        const { parent, agent, child } = parentAndChild();
        const running: ToolItem = { ...agent, status: 'running', summary: 'Agent working: Explore the rotation code', durationMs: null, output: undefined } as unknown as ToolItem;
        const runningItems = parent.items.map((item) => (item.id === agent.id ? running : item)).slice(0, 2);
        transport.set(PANE, { agent: 'claude', items: runningItems });
        transport.set(PANE, { agent: 'claude', items: child.items }, 'a1b2c3');
        // The pane's chat under the screen, following, as the shell keeps it.
        draw(transport, { running: true });
        await settle();
        const onBack = vi.fn();
        render(
            <PhoneChatThreadScreen
                {...baseProps(transport)}
                thread="a1b2c3"
                item={agent.id}
                paneRunning
                backLabel="Claude"
                onBack={onBack}
            />
        );
        await settle();
        const thread = screen.getByTestId('phone-chat-thread');
        expect(within(thread).getByTestId('phone-chat-thread-title').textContent).toBe('Explore · subagent');
        expect(within(thread).getByTestId('phone-chat-thread-status').textContent).toContain('Working');
        expect(thread.getAttribute('data-thread-status')).toBe('working');
        expect(within(thread).queryByTestId('phone-dock')).toBeNull();
        // The subagent finishes: the parent's row updates, and so does the header.
        act(() => transport.update(PANE, agent));
        await settle();
        expect(within(thread).getByTestId('phone-chat-thread-status').textContent).toContain('Finished · 2 steps · 2m');
        fireEvent.click(within(thread).getByTestId('phone-chat-thread-back'));
        expect(onBack).toHaveBeenCalledTimes(1);
    });

    it('says how a subagent ended, in words', () => {
        const base = { kind: 'tool', id: 't', turn: 'u', at: 0, tool: 'agent', name: 'Agent', summary: 'Agent: x', durationMs: 60_000, images: [] } as const;
        expect(subagentStatus({ ...base, status: 'running' }, true)).toMatchObject({ words: 'Working', working: true });
        expect(subagentStatus({ ...base, status: 'running' }, false)).toMatchObject({ words: 'Waiting', working: false });
        expect(subagentStatus({ ...base, status: 'error' }, false)).toMatchObject({ words: 'Failed', tone: 'error' });
        expect(subagentStatus({ ...base, status: 'interrupted' }, false)).toMatchObject({ words: 'Stopped' });
        expect(subagentStatus({ ...base, status: 'ok', subagent: { thread: 'a', type: 'Explore', steps: 3 } }, false)).toMatchObject({ words: 'Finished · 3 steps · 1m' });
        expect(subagentStatus(null, false)).toMatchObject({ words: 'Subagent', working: false });
    });
});
