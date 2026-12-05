/**
 * The Chat place against the fake transport (`fake-transport.ts`): opening, following, coming
 * back, reconnecting, resets, the states with nothing to draw, paging, the pending card over the
 * tray, the dock's bubbles, "Show all" and the image viewer (CHAT-VIEW.md §5.1 to §5.4).
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ChatItem, ToolItem } from '@kelpi/core/transcript';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFakeChatTransport, type FakeChatTransport } from './fake-transport';
import { Conversation, image, imageInlineScene, partsScene, permissionScene } from './fixtures';
import type { LightboxDevice } from './Lightbox';
import { PhoneChatView, resetChatOpenCache, type PhoneChatViewProps } from './PhoneChatView';
import { beginChatSend, resetChatSends, settleChatSend } from './sends';
import { resetChatFeedCache } from './use-chat-feed';

const PANE = 'p1';
const HOST = 'origin';

afterEach(() => {
    cleanup();
    resetChatFeedCache();
    resetChatSends();
    resetChatOpenCache();
});

/** Let the fake's microtask answers and the effects after them run. */
async function settle(rounds = 6): Promise<void> {
    for (let at = 0; at < rounds; at += 1) {
        await act(async () => {
            await Promise.resolve();
        });
    }
}

function conversation(): { readonly c: Conversation; readonly items: ChatItem[] } {
    const c = new Conversation();
    c.prompt('Cap grazing at 30');
    c.tool({ tool: 'read', name: 'Read', summary: 'Read grazing.js' });
    c.text('Capping it in one place.', '<p>Capping it in one place.</p>');
    c.end(20_000, 1);
    return { c, items: c.items };
}

function draw(transport: FakeChatTransport, extra: Partial<PhoneChatViewProps> = {}) {
    const props: PhoneChatViewProps = {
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
        now: Date.UTC(2026, 11, 8, 12),
        ...extra
    };
    const view = render(
        <div style={{ height: 800 }}>
            <PhoneChatView {...props} />
        </div>
    );
    return { view, props, rerender: (next: Partial<PhoneChatViewProps>) => view.rerender(<div style={{ height: 800 }}><PhoneChatView {...props} {...next} /></div>) };
}

function said(): string[] {
    return Array.from(document.querySelectorAll('[data-row-key]')).map((row) => row.getAttribute('data-row-key') ?? '');
}

describe('opening and following (§5.3)', () => {
    it('reads the newest window, then follows from its end, and applies new and updated items in place', async () => {
        const transport = createFakeChatTransport();
        const { c, items } = conversation();
        transport.set(PANE, { agent: 'claude', items });
        draw(transport);
        expect(screen.getByTestId('phone-chat-view').getAttribute('data-chat-status')).toBe('loading');
        expect(screen.getByText('Reading the conversation…')).toBeTruthy();
        await settle();
        expect(transport.requests.map((request) => request.method)).toEqual(['window', 'follow']);
        expect(transport.requests[1]?.after).toBe('n:1:0');
        expect(screen.getByText('Capping it in one place.')).toBeTruthy();

        const next = c.prompt('Now run the tests');
        const run = c.tool({ tool: 'shell', name: 'Bash', summary: 'Running npm test', command: 'npm test', status: 'running', durationMs: null });
        act(() => transport.append(PANE, [next, run]));
        expect(screen.getByText('Now run the tests')).toBeTruthy();
        act(() => transport.update(PANE, { ...run, status: 'ok', summary: 'Ran npm test', output: { head: '# pass 4\n# fail 0', tail: null, lines: 2, exitCode: 0, more: false } } satisfies ToolItem));
        expect(screen.getByRole('button', { name: /^Ran npm test, 4 passed/ })).toBeTruthy();
        expect(said().filter((key) => key === run.id)).toHaveLength(1);
    });

    it('unfollows when it goes, and comes back at once from what it kept, following from where it left off', async () => {
        const transport = createFakeChatTransport();
        const { c, items } = conversation();
        transport.set(PANE, { agent: 'claude', items });
        const first = draw(transport);
        await settle();
        first.view.unmount();
        expect(transport.followers(PANE)).toBe(0);
        expect(transport.requests.at(-1)?.method).toBe('unfollow');

        // Meanwhile the agent went on.
        const later = c.text('More while you were away.', '<p>More while you were away.</p>');
        transport.append(PANE, [later]);
        transport.requests.length = 0;
        draw(transport);
        // On screen before anything is asked: the kept window.
        expect(screen.getByText('Capping it in one place.')).toBeTruthy();
        await settle();
        expect(transport.requests.map((request) => request.method)).toEqual(['follow']);
        expect(screen.getByText('More while you were away.')).toBeTruthy();
    });

    it('starts again below a divider when the file was replaced while the view was away', async () => {
        const transport = createFakeChatTransport();
        const { items } = conversation();
        transport.set(PANE, { agent: 'claude', items });
        const first = draw(transport);
        await settle();
        first.view.unmount();
        const fresh = new Conversation(Date.UTC(2026, 11, 8, 14), 'again');
        fresh.prompt('After the resume');
        // Nobody follows, so nobody is told: the kept cursor is the old file's.
        transport.reset(PANE, 'replaced', { agent: 'claude', items: fresh.items });
        draw(transport);
        await settle();
        expect(screen.getByText('The transcript started again')).toBeTruthy();
        expect(screen.getByText('Capping it in one place.')).toBeTruthy();
        expect(screen.getByText('After the resume')).toBeTruthy();
    });

    it('keeps what was read through a dropped link, says so, and gets the gap when the link is back', async () => {
        const transport = createFakeChatTransport();
        const { c, items } = conversation();
        transport.set(PANE, { agent: 'claude', items });
        draw(transport);
        await settle();
        act(() => transport.setConnected(false));
        expect(screen.getByTestId('phone-chat-offline').textContent).toContain('Not connected to the host');
        const gap = c.text('Written while the phone was away.', '<p>Written while the phone was away.</p>');
        transport.append(PANE, [gap]);
        expect(screen.queryByText('Written while the phone was away.')).toBeNull();
        act(() => transport.setConnected(true));
        await settle();
        expect(screen.queryByTestId('phone-chat-offline')).toBeNull();
        expect(screen.getByText('Written while the phone was away.')).toBeTruthy();
        expect(transport.requests.filter((request) => request.method === 'window')).toHaveLength(1);
    });

    it('starts a new conversation below a divider on a reset, and keeps the old one when the transcript goes', async () => {
        const transport = createFakeChatTransport();
        const { items } = conversation();
        transport.set(PANE, { agent: 'claude', items });
        draw(transport);
        await settle();
        const fresh = new Conversation(Date.UTC(2026, 11, 8, 13), 'fresh');
        fresh.prompt('A clean start');
        act(() => transport.reset(PANE, 'new-session', { agent: 'claude', items: fresh.items }));
        await settle();
        expect(screen.getByText('New conversation')).toBeTruthy();
        expect(screen.getByText('Capping it in one place.')).toBeTruthy();
        expect(screen.getByText('A clean start')).toBeTruthy();
        act(() => transport.reset(PANE, 'gone'));
        await settle();
        expect(screen.getByTestId('phone-chat-gone')).toBeTruthy();
        expect(screen.getByText('A clean start')).toBeTruthy();
    });
});

describe('when there is nothing to draw', () => {
    it('waits for a transcript that is not there yet, and shows it when it is', async () => {
        vi.useFakeTimers();
        try {
            const transport = createFakeChatTransport({ timing: 'sync' });
            transport.setMissing(PANE);
            draw(transport);
            await act(async () => {
                await Promise.resolve();
            });
            expect(screen.getByText('Waiting for the transcript')).toBeTruthy();
            const { items } = conversation();
            transport.set(PANE, { agent: 'claude', items });
            await act(async () => {
                vi.advanceTimersByTime(4_000);
                await Promise.resolve();
            });
            expect(screen.getByText('Capping it in one place.')).toBeTruthy();
        } finally {
            vi.useRealTimers();
        }
    });

    it("offers the terminal on a host from before Chat, and when the daemon has no transcript", async () => {
        const old = createFakeChatTransport({ unsupported: true });
        const watch = vi.fn();
        draw(old, { onWatchTerminal: watch });
        await settle();
        expect(screen.getByText('Chat needs a newer Kelpi on this Mac')).toBeTruthy();
        fireEvent.click(screen.getByTestId('phone-chat-terminal'));
        expect(watch).toHaveBeenCalledTimes(1);
        cleanup();
        resetChatFeedCache();
        draw(createFakeChatTransport());
        await settle();
        expect(screen.getByText("Chat can't find this pane's transcript")).toBeTruthy();
    });

    it('says a transcript with no messages has none, and retries after an error', async () => {
        const transport = createFakeChatTransport();
        transport.set(PANE, { agent: 'claude', items: [] });
        transport.failNext('window', 'refused', 'The host is busy');
        draw(transport);
        await settle();
        expect(screen.getByText("Couldn't read the conversation")).toBeTruthy();
        fireEvent.click(screen.getByTestId('phone-chat-retry'));
        await settle();
        expect(screen.getByText('No messages yet')).toBeTruthy();
    });
});

describe('paging back (§5.3)', () => {
    it('asks for the page before, shows it loading, puts it in front, and ends at the start of the conversation', async () => {
        const transport = createFakeChatTransport();
        const c = new Conversation();
        for (let turn = 1; turn <= 5; turn += 1) {
            c.prompt(`Turn ${String(turn)}`);
            c.text(`Answer ${String(turn)}`, `<p>Answer ${String(turn)}</p>`);
        }
        transport.set(PANE, { agent: 'claude', items: c.items });
        const asked = vi.spyOn(transport, 'window');
        draw(transport);
        await settle();
        expect(screen.queryByText('Turn 3')).toBeNull();
        expect(screen.getByText('Turn 4')).toBeTruthy();
        const release = transport.hold('window');
        fireEvent.click(screen.getByRole('button', { name: 'Load earlier' }));
        expect(screen.getByTestId('phone-chat-start').getAttribute('data-start')).toBe('loading');
        expect(screen.getByText('Loading earlier…')).toBeTruthy();
        release();
        await settle();
        // T8: a page back asks for the wire's twenty turns (items still capped at 200), so these
        // three short turns come in one page, down to the start.
        expect(screen.getByText('Turn 2')).toBeTruthy();
        expect(screen.getByText('Turn 1')).toBeTruthy();
        expect(screen.getByText('Start of the conversation')).toBeTruthy();
        const before = transport.requests.filter((request) => request.method === 'window').map((request) => request.before ?? null);
        expect(before).toEqual([null, 'o:1:6']);
        expect(asked.mock.calls.map(([request]) => request.limit ?? null)).toEqual([null, 20]);
        // In order, first to last.
        const prompts = Array.from(document.querySelectorAll('[data-chat-part="prompt"]')).map((node) => node.textContent?.replace('You said: ', ''));
        expect(prompts).toEqual(['Turn 1', 'Turn 2', 'Turn 3', 'Turn 4', 'Turn 5']);
    });

    it('offers the page again when it failed', async () => {
        const transport = createFakeChatTransport();
        const c = new Conversation();
        for (let turn = 1; turn <= 3; turn += 1) c.prompt(`Turn ${String(turn)}`);
        transport.set(PANE, { agent: 'claude', items: c.items });
        draw(transport);
        await settle();
        transport.failNext('window', 'timeout');
        fireEvent.click(screen.getByRole('button', { name: 'Load earlier' }));
        await settle();
        fireEvent.click(screen.getByRole('button', { name: "Couldn't load earlier messages. Try again" }));
        await settle();
        expect(screen.getByText('Turn 1')).toBeTruthy();
    });
});

describe('the pending card over the tray (§5.4)', () => {
    it('draws the call awaiting permission last, open, while the pane waits, and leaves room for the tray under it', async () => {
        const transport = createFakeChatTransport();
        const scene = permissionScene();
        // The file never says a call waits (§1.5 point 6): it is a running call, and the window names it.
        const items = scene.items.map((item) => (item.id === scene.pending && item.kind === 'tool' ? { ...item, status: 'running' as const } : item));
        transport.set(PANE, { agent: 'claude', items, pending: scene.pending });
        const { rerender } = draw(transport, { waiting: true, bottomInset: 236 });
        await settle();
        const rows = Array.from(document.querySelectorAll('[data-row-key]'));
        expect(rows.at(-1)?.getAttribute('data-row-kind')).toBe('pending');
        const card = screen.getByRole('region', { name: /Waiting for you/ });
        expect(within(card).getByText('grazing.js')).toBeTruthy();
        expect((screen.getByTestId('phone-chat-tray-room') as HTMLElement).style.height).toBe('236px');
        // Answered: the pane works again and the call is a row like any other.
        rerender({ waiting: false, running: true, bottomInset: 0 });
        expect(screen.queryByRole('region', { name: /Waiting for you/ })).toBeNull();
        expect(screen.queryByTestId('phone-chat-tray-room')).toBeNull();
    });

    it("shows a fetch's address and a question's options on the card", async () => {
        const transport = createFakeChatTransport();
        const c = new Conversation();
        c.prompt('Check the grazing guide');
        const fetch = c.tool({ tool: 'fetch', name: 'WebFetch', summary: 'Fetching example.com', url: 'https://example.com/grazing-guide?part=2', status: 'running', durationMs: null });
        transport.set(PANE, { agent: 'claude', items: c.items, pending: fetch.id });
        draw(transport, { waiting: true });
        await settle();
        expect(screen.getByText('https://example.com/grazing-guide?part=2')).toBeTruthy();
        cleanup();
        resetChatFeedCache();
        const q = new Conversation();
        q.prompt('Plan the gates');
        const ask = q.tool({
            tool: 'question',
            name: 'AskUserQuestion',
            summary: 'Asking you…',
            status: 'running',
            durationMs: null,
            questions: [{ question: 'Which way should the gate open?', header: 'Gate', options: [{ label: 'Into Creek', description: 'Swinging east' }, { label: 'Into Hill', description: null }], multiSelect: false, answer: null }]
        });
        const second = createFakeChatTransport();
        second.set(PANE, { agent: 'claude', items: q.items, pending: ask.id });
        draw(second, { waiting: true });
        await settle();
        expect(screen.getByText('Which way should the gate open?')).toBeTruthy();
        expect(screen.getByText('Into Creek')).toBeTruthy();
        expect(screen.getByText('· Swinging east')).toBeTruthy();
    });
});

describe('a message sent from the dock (§5.4, C2)', () => {
    it('is a bubble at once, "Sent" when the host took it, and gives way to the transcript\'s prompt', async () => {
        const transport = createFakeChatTransport();
        const { c, items } = conversation();
        transport.set(PANE, { agent: 'claude', items });
        draw(transport);
        await settle();
        let id = 0;
        act(() => {
            id = beginChatSend(`${HOST}/${PANE}`, 'Now cap it at 25');
        });
        const bubble = screen.getByText('Now cap it at 25').closest('[data-chat-part="sending"]') as HTMLElement;
        expect(bubble.getAttribute('data-phase')).toBe('sending');
        expect(within(bubble).getByText('Sending…')).toBeTruthy();
        act(() => settleChatSend(`${HOST}/${PANE}`, id, true));
        expect(within(bubble).getByText('Sent')).toBeTruthy();
        act(() => transport.append(PANE, [c.prompt('Now cap it at 25')]));
        expect(document.querySelector('[data-chat-part="sending"]')).toBeNull();
        expect(document.querySelectorAll('[data-chat-part="prompt"]')).toHaveLength(2);
    });
});

describe('Show all (`transcript-item`)', () => {
    it('fetches the rest of an output and shows all of it in place', async () => {
        const transport = createFakeChatTransport();
        const scene = partsScene();
        transport.set(PANE, { agent: 'claude', items: scene.items });
        const longRun = scene.items.find((item) => item.kind === 'tool' && item.summary === 'Ran node --test') as ToolItem;
        transport.setPart(PANE, longRun.id, 'output', { kind: 'text', text: Array.from({ length: 240 }, (_, at) => `line ${String(at + 1)}`).join('\n'), truncated: false });
        draw(transport, { now: scene.now });
        await settle();
        // The window holds the last two turns; open the run's turn from its fold if needed.
        const page = screen.queryByRole('button', { name: 'Load earlier' });
        if (page !== null) {
            fireEvent.click(page);
            await settle();
        }
        const worked = screen.getAllByRole('button', { name: /^Worked 9m/ })[0];
        if (worked !== undefined && worked.getAttribute('aria-expanded') === 'false') fireEvent.click(worked);
        const row = screen.getByRole('button', { name: /^Ran node --test, 240 passed/ });
        if (row.getAttribute('aria-expanded') === 'false') fireEvent.click(row);
        fireEvent.click(screen.getByRole('button', { name: 'Show all 240 lines' }));
        await settle();
        expect(transport.requests.at(-1)).toMatchObject({ method: 'item', itemID: longRun.id, part: 'output' });
        const all = document.querySelector('[data-chat-part="output-all"]') as HTMLElement;
        expect(all.textContent?.split('\n')).toHaveLength(240);
    });
});

describe('the working row (C8)', () => {
    it('says "Writing…" after a result while the pane works, with Watch in Terminal', async () => {
        const transport = createFakeChatTransport();
        const c = new Conversation();
        c.prompt('Explain the residual');
        c.tool({ tool: 'read', name: 'Read', summary: 'Read grazing.js' });
        transport.set(PANE, { agent: 'claude', items: c.items });
        const watch = vi.fn();
        draw(transport, { running: true, workingSince: c.now - 60_000, onWatchTerminal: watch });
        await settle();
        const working = document.querySelector('[data-chat-part="working"]') as HTMLElement;
        expect(working.getAttribute('data-mode')).toBe('writing');
        fireEvent.click(within(working).getByRole('button', { name: 'Watch in Terminal' }));
        expect(watch).toHaveBeenCalledTimes(1);
    });
});

describe('the image viewer', () => {
    function fakeDevice(): LightboxDevice & { shared: File[]; copied: number } {
        const device = {
            shared: [] as File[],
            copied: 0,
            shareFile: async (file: File) => {
                device.shared.push(file);
            },
            copyImage: async (png: Promise<Blob>) => {
                await png;
                device.copied += 1;
            },
            fetchBlob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
        };
        return device;
    }

    it("opens on a tapped thumbnail as a level of the stack, moves through the turn's pictures, and closes by the stack's back", async () => {
        const transport = createFakeChatTransport({ imageURL: (image, size) => `https://host.test/transcript-assets/p1/main/${image.ref}?size=${size}` });
        const scene = imageInlineScene();
        transport.set(PANE, { agent: 'claude', items: scene.items });
        const onOpenLightbox = vi.fn();
        const onCloseLightbox = vi.fn();
        const { rerender } = draw(transport, { onOpenLightbox, onCloseLightbox, now: scene.now });
        await settle();
        const thumb = screen.getByRole('button', { name: /^Open the image: Browser screenshot, 1280 by 800/ });
        fireEvent.click(thumb);
        expect(onOpenLightbox).toHaveBeenCalledTimes(1);
        // The shell pushes the entry; the viewer shows while the stack holds it.
        rerender({ onOpenLightbox, onCloseLightbox, lightboxOpen: true, lightboxDevice: fakeDevice(), now: scene.now });
        const dialog = screen.getByRole('dialog', { name: /Browser screenshot, 1280 by 800, 2 of 2/ });
        expect(within(dialog).getByTestId('phone-chat-lightbox-position').textContent).toBe('2 of 2');
        expect(document.activeElement).toBe(within(dialog).getByTestId('phone-chat-lightbox-close'));
        expect((within(dialog).getByRole('img') as HTMLImageElement).getAttribute('src')).toContain('size=thumb');
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(screen.getByTestId('phone-chat-lightbox-position').textContent).toBe('1 of 2');
        expect(screen.getByTestId('phone-chat-lightbox-caption').textContent).toBe('Pasted');
        fireEvent.click(screen.getByRole('button', { name: 'Next picture' }));
        expect(screen.getByTestId('phone-chat-lightbox-position').textContent).toBe('2 of 2');
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onCloseLightbox).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByTestId('phone-chat-lightbox-close'));
        expect(onCloseLightbox).toHaveBeenCalledTimes(2);
        // The stack let it go (Back): the viewer is gone, and the chat is where it was.
        rerender({ onOpenLightbox, onCloseLightbox, lightboxOpen: false, now: scene.now });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByText(/Labels now sit inside their paddock/)).toBeTruthy();
    });

    it('shares the picture itself and copies it, and offers neither where the browser cannot', async () => {
        const transport = createFakeChatTransport({ imageURL: (image, size) => `https://host.test/a/${image.ref}?size=${size}` });
        const c = new Conversation();
        c.prompt('Look', { images: [image('7.c0.i0', 'Pasted', 640, 480)] });
        transport.set(PANE, { agent: 'claude', items: c.items });
        const device = fakeDevice();
        const { rerender } = draw(transport);
        await settle();
        fireEvent.click(screen.getByRole('button', { name: /^Open the image: Pasted, 640 by 480/ }));
        rerender({ lightboxOpen: true, lightboxDevice: device });
        await settle();
        fireEvent.click(screen.getByTestId('phone-chat-lightbox-share'));
        await settle();
        expect(device.shared).toHaveLength(1);
        expect(device.shared[0]?.name).toBe('pasted.png');
        fireEvent.click(screen.getByTestId('phone-chat-lightbox-copy'));
        await settle();
        expect(device.copied).toBe(1);
        expect(screen.getByText('Copied the picture.')).toBeTruthy();
        rerender({ lightboxOpen: false });
        rerender({ lightboxOpen: true, lightboxDevice: { shareFile: null, copyImage: null, fetchBlob: device.fetchBlob } });
        fireEvent.click(screen.getByRole('button', { name: /^Open the image: Pasted, 640 by 480/ }));
        expect(screen.queryByTestId('phone-chat-lightbox-share')).toBeNull();
        expect(screen.queryByTestId('phone-chat-lightbox-copy')).toBeNull();
        expect(screen.queryByTestId('phone-chat-lightbox-pane')).toBeNull();
    });
});
