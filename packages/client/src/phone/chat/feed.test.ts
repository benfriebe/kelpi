import type { ChatItem, ToolItem, TranscriptWindow } from '@kelpi/core/transcript';
import { describe, expect, it } from 'vitest';

import { EMPTY_FEED, feedAppended, feedFailed, feedGone, feedPaged, feedWindow, imageTurn, lastReply, pendingCall, turnImages } from './feed';
import { Conversation, image, permissionScene } from './fixtures';

function window(items: readonly ChatItem[], extra: Partial<TranscriptWindow> = {}): TranscriptWindow {
    return { agent: 'claude', title: null, items, older: null, newer: 'n:1:0', pending: null, ...extra };
}

function ids(items: readonly ChatItem[]): string[] {
    return items.map((item) => item.id);
}

describe('the feed: what a chat holds of a transcript (§5.3)', () => {
    const c = new Conversation();
    const prompt = c.prompt('Cap grazing at 30');
    const run = c.tool({ tool: 'shell', name: 'Bash', summary: 'Running npm test', command: 'npm test', status: 'running', durationMs: null });
    const reply = c.text('Done.', '<p>Done.</p>');

    it('starts from a window, ready, with its cursors', () => {
        const feed = feedWindow(EMPTY_FEED, window([prompt, run], { older: 'o:1:4', newer: 'n:1:7' }));
        expect(feed.status).toBe('ready');
        expect(ids(feed.items)).toEqual([prompt.id, run.id]);
        expect(feed.older).toBe('o:1:4');
        expect(feed.newer).toBe('n:1:7');
    });

    it('applies an append in place: an update keeps its row, a new item goes on the end, a removed one goes', () => {
        let feed = feedWindow(EMPTY_FEED, window([prompt, run]));
        const finished: ToolItem = { ...run, status: 'ok', summary: 'Ran npm test' };
        feed = feedAppended(feed, { items: [finished, reply], removed: [], newer: 'n:1:9' });
        expect(ids(feed.items)).toEqual([prompt.id, run.id, reply.id]);
        expect((feed.items[1] as ToolItem).status).toBe('ok');
        expect(feed.newer).toBe('n:1:9');
        feed = feedAppended(feed, { items: [], removed: [prompt.id], newer: 'n:1:10' });
        expect(ids(feed.items)).toEqual([run.id, reply.id]);
    });

    it("follows the file's candidate for the call awaiting permission, which T4 sends with every change", () => {
        let feed = feedWindow(EMPTY_FEED, window([prompt, run], { pending: null }));
        feed = feedAppended(feed, { items: [], removed: [], newer: 'n:1:8', pending: run.id });
        expect(feed.pending).toBe(run.id);
        // A delta that says nothing about it (a fake, an older daemon) leaves it as it was.
        feed = feedAppended(feed, { items: [reply], removed: [], newer: 'n:1:9' });
        expect(feed.pending).toBe(run.id);
        feed = feedAppended(feed, { items: [], removed: [], newer: 'n:1:10', pending: null });
        expect(feed.pending).toBeNull();
    });

    it('takes the same new item twice in one append as one item, the later copy', () => {
        const feed = feedAppended(feedWindow(EMPTY_FEED, window([prompt])), { items: [run, { ...run, status: 'ok' }], removed: [], newer: 'n' });
        expect(ids(feed.items)).toEqual([prompt.id, run.id]);
        expect((feed.items[1] as ToolItem).status).toBe('ok');
    });

    it('puts a page back in front, without a second copy of anything it already holds', () => {
        const older = new Conversation(0, 'old');
        const a = older.prompt('First');
        const b = older.text('Hello', '<p>Hello</p>');
        let feed = feedWindow(EMPTY_FEED, window([b, prompt], { older: 'o:1:2' }));
        feed = feedPaged(feed, window([a, b], { older: null }));
        expect(ids(feed.items)).toEqual([a.id, b.id, prompt.id]);
        expect(feed.older).toBeNull();
    });

    it('keeps what was read above a divider after a reset, and follows and pages only the new file below it', () => {
        let feed = feedWindow(EMPTY_FEED, window([prompt, run]));
        const next = new Conversation(0, 'next');
        const fresh = next.prompt('Start again');
        feed = feedWindow(feed, window([fresh], { older: 'o:2:1' }), 'new-session');
        expect(ids(feed.items)).toEqual([prompt.id, run.id, 'chat-reset:1', fresh.id]);
        expect(feed.items[2]).toMatchObject({ kind: 'notice', notice: 'new-session', text: 'New conversation' });
        expect(feed.boundary).toBe(3);
        const earlier = next.prompt('Before that');
        feed = feedPaged(feed, window([earlier]));
        expect(ids(feed.items)).toEqual([prompt.id, run.id, 'chat-reset:1', earlier.id, fresh.id]);
        // A replaced file that sends an item the history holds updates it there, never twice.
        feed = feedAppended(feed, { items: [{ ...run, status: 'ok' }], removed: [], newer: 'n:2:1' });
        expect((feed.items[1] as ToolItem).status).toBe('ok');
        expect(feed.items.filter((item) => item.id === run.id)).toHaveLength(1);
    });

    it('says why it has nothing: older host, file not there yet, no transcript, gone, an error', () => {
        expect(feedFailed(EMPTY_FEED, 'unsupported', 'unknown command').status).toBe('unsupported');
        expect(feedFailed(EMPTY_FEED, 'missing', 'not yet').status).toBe('missing');
        expect(feedFailed(EMPTY_FEED, 'no-transcript', 'none').status).toBe('no-transcript');
        expect(feedFailed(EMPTY_FEED, 'refused', 'no').status).toBe('error');
        const read = feedWindow(EMPTY_FEED, window([prompt]));
        // A transcript that vanishes under a chat that has read it is gone, its items kept.
        expect(feedFailed(read, 'no-transcript', 'none')).toMatchObject({ status: 'gone', items: [prompt] });
        expect(feedGone(read)).toMatchObject({ status: 'gone', items: [prompt] });
    });
});

describe('the call awaiting permission (§5.4)', () => {
    const scene = permissionScene();
    const pendingID = scene.pending as string;
    const asRunning = scene.items.map((item) => (item.id === pendingID && item.kind === 'tool' ? { ...item, status: 'running' as const } : item));

    it('is the newest unanswered call of the turn, while the pane waits, with or without the window saying so', () => {
        expect(pendingCall(asRunning, pendingID, true)).toBe(pendingID);
        expect(pendingCall(asRunning, null, true)).toBe(pendingID);
        expect(pendingCall(asRunning, pendingID, false)).toBeNull();
    });

    it('is nothing once the call has its result, or after the turn ended', () => {
        const answered = asRunning.map((item) => (item.id === pendingID && item.kind === 'tool' ? { ...item, status: 'ok' as const } : item));
        expect(pendingCall(answered, pendingID, true)).toBeNull();
        const c = new Conversation();
        c.prompt('Go');
        c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran ls', status: 'running', durationMs: null });
        c.end(1_000, 1);
        expect(pendingCall(c.items, null, true)).toBeNull();
    });
});

describe('what the chat reads back', () => {
    it("gives the agent's last reply for Copy last output", () => {
        const c = new Conversation();
        c.prompt('Hi');
        c.text('First', '<p>First</p>');
        c.tool({ tool: 'read', name: 'Read', summary: 'Read a.js' });
        c.text('Second answer', '<p>Second answer</p>');
        expect(lastReply(c.items)).toBe('Second answer');
        expect(lastReply([])).toBeNull();
    });

    it("gives a turn's images in order, with when each was written, for the viewer", () => {
        const c = new Conversation();
        const pasted = image('1.c0.i0', 'Pasted', 1170, 880);
        const shot = image('9.c1.i0', 'Browser screenshot', 1280, 800);
        const p = c.prompt('Look', { images: [pasted] });
        const tool = c.tool({ tool: 'mcp', name: 'mcp__browser__shot', summary: 'Took a browser screenshot', images: [shot] });
        c.prompt('Next turn', { images: [image('20.c0.i0', 'Pasted', 10, 10)] });
        expect(imageTurn(c.items, shot.ref)).toBe(p.turn);
        expect(turnImages(c.items, p.turn)).toEqual([
            { image: pasted, at: p.at },
            { image: shot, at: tool.at }
        ]);
    });
});
