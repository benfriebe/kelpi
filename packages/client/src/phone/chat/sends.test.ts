import { afterEach, describe, expect, it } from 'vitest';

import { Conversation } from './fixtures';
import { SEND_MATCH_MS, beginChatSend, chatSends, noteChatPrompts, reconcileChatSends, reconcileSends, resetChatSends, settleChatSend, waitingSends } from './sends';

const PANE = 'origin/p1';

afterEach(() => resetChatSends());

describe('a message sent from the dock while Chat shows (§5.4, C2)', () => {
    it('is "Sending…" at once, "Sent" when the host took it, and gone when the send failed', () => {
        const id = beginChatSend(PANE, 'Run the tests again');
        expect(chatSends(PANE)).toMatchObject([{ id, text: 'Run the tests again', phase: 'sending', matched: null }]);
        settleChatSend(PANE, id, true, 1_000);
        expect(chatSends(PANE)).toMatchObject([{ phase: 'sent', sentAt: 1_000 }]);
        const failed = beginChatSend(PANE, 'This one fails');
        settleChatSend(PANE, failed, false);
        expect(chatSends(PANE).map((send) => send.text)).toEqual(['Run the tests again']);
    });

    it("gives way to the transcript's own prompt when it arrives, matched by its text", () => {
        const c = new Conversation();
        c.prompt('Earlier');
        noteChatPrompts(PANE, c.items);
        const id = beginChatSend(PANE, '  Run   the tests\nagain ');
        settleChatSend(PANE, id, true, 1_000);
        const own = c.prompt('Run the tests again');
        reconcileChatSends(PANE, c.items, 2_000);
        expect(chatSends(PANE)).toMatchObject([{ id, matched: own.id }]);
        expect(waitingSends(chatSends(PANE))).toEqual([]);
    });

    it('never takes a prompt that was there before it was sent, so "yes" twice waits for its own', () => {
        const c = new Conversation();
        const first = c.prompt('yes');
        noteChatPrompts(PANE, c.items);
        const id = beginChatSend(PANE, 'yes');
        reconcileChatSends(PANE, c.items, 1_000);
        expect(chatSends(PANE)[0]?.matched).toBeNull();
        const second = c.prompt('yes');
        reconcileChatSends(PANE, c.items, 1_500);
        expect(chatSends(PANE)[0]).toMatchObject({ id, matched: second.id });
        expect(second.id).not.toBe(first.id);
    });

    it('matches a queued prompt too: the dashed "Queued" bubble is the transcript\'s own', () => {
        const c = new Conversation();
        noteChatPrompts(PANE, c.items);
        const id = beginChatSend(PANE, 'and add a test');
        settleChatSend(PANE, id, true, 0);
        const queued = c.prompt('and add a test', { origin: 'queued', queued: 'waiting' });
        reconcileChatSends(PANE, c.items, 100);
        expect(chatSends(PANE)[0]?.matched).toBe(queued.id);
    });

    it('goes 30 s after it was sent when the transcript never showed it, and a matched one is let go then too', () => {
        const unmatched = [{ id: 1, text: 'lost', phase: 'sent' as const, sentAt: 0, matched: null, before: new Set<string>() }];
        expect(reconcileSends(unmatched, [], SEND_MATCH_MS)).toBe(unmatched);
        expect(reconcileSends(unmatched, [], SEND_MATCH_MS + 1)).toEqual([]);
        const sending = [{ id: 2, text: 'slow', phase: 'sending' as const, sentAt: null, matched: null, before: new Set<string>() }];
        expect(reconcileSends(sending, [], 10 * SEND_MATCH_MS)).toBe(sending);
    });

    it('ignores slash commands and shell lines when matching', () => {
        const c = new Conversation();
        noteChatPrompts(PANE, c.items);
        beginChatSend(PANE, '/compact');
        c.prompt('/compact', { origin: 'command' });
        reconcileChatSends(PANE, c.items, 0);
        expect(chatSends(PANE)[0]?.matched).toBeNull();
    });
});
