/**
 * C10 (T8): a Finished card whose Stop this phone did not hear reads the agent's last words from
 * its transcript, one `transcript-window` of the newest turn, paging back when that turn has none.
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { createFakeChatTransport } from '../chat/fake-transport';
import { Conversation } from '../chat/fixtures';
import { ChatTransportError, type ChatTransport } from '../chat/transport';
import { readTranscriptReply, resetTranscriptReplies, useTranscriptReply } from './transcript-reply';

afterEach(() => resetTranscriptReplies());

async function settle(rounds = 8): Promise<void> {
    for (let at = 0; at < rounds; at += 1) {
        await act(async () => {
            await Promise.resolve();
        });
    }
}

function finishedChat(): Conversation {
    const c = new Conversation();
    c.prompt('Round the grazing days down');
    c.text('Looking at the rounding.', '<p>Looking at the rounding.</p>');
    c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited grazing.js' });
    c.text('Rounded the grazing days down in one place.', '<p>Rounded the grazing days down in one place.</p>');
    c.end(40_000, 1);
    return c;
}

describe('the Finished card from the transcript (C10)', () => {
    it("reads the newest turn's last agent text, one window of one turn", async () => {
        const transport = createFakeChatTransport();
        transport.set('p1', { agent: 'claude', items: finishedChat().items });
        expect(await readTranscriptReply(transport, 'p1')).toEqual({ text: 'Rounded the grazing days down in one place.', settled: true });
        expect(transport.requests.filter((r) => r.method === 'window')).toHaveLength(1);
        expect(transport.requests.some((r) => r.method === 'follow')).toBe(false);
    });

    it('pages back when the newest turn has no words of its own yet', async () => {
        const c = finishedChat();
        c.turn();
        c.prompt('And the tests?');
        c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran npm test' });
        c.end(5000, 1);
        const transport = createFakeChatTransport();
        transport.set('p1', { agent: 'claude', items: c.items });
        const reading = await readTranscriptReply(transport, 'p1');
        expect(reading.text).toBe('Rounded the grazing days down in one place.');
    });

    it('answers null for a transcript with no reply, and does not hold an answer a dropped link gave', async () => {
        const transport = createFakeChatTransport();
        const c = new Conversation();
        c.prompt('Hello');
        transport.set('p1', { agent: 'claude', items: c.items });
        expect(await readTranscriptReply(transport, 'p1')).toEqual({ text: null, settled: true });
        const down: ChatTransport = { ...transport, window: () => Promise.reject(new ChatTransportError('disconnected', 'down')) };
        expect(await readTranscriptReply(down, 'p1')).toEqual({ text: null, settled: false });
        const old: ChatTransport = { ...transport, window: () => Promise.reject(new ChatTransportError('unsupported', 'unknown command')) };
        expect(await readTranscriptReply(old, 'p1')).toEqual({ text: null, settled: true });
    });

    it('reads once per pane and run, however often the card renders', async () => {
        const transport = createFakeChatTransport();
        transport.set('p1', { agent: 'claude', items: finishedChat().items });
        const hook = renderHook((props: { run: number }) => useTranscriptReply({ key: 'origin/p1', paneID: 'p1', run: props.run, transport }), { initialProps: { run: 1 } });
        expect(hook.result.current).toEqual({ state: 'reading' });
        await settle();
        expect(hook.result.current).toEqual({ state: 'done', text: 'Rounded the grazing days down in one place.' });
        hook.rerender({ run: 1 });
        const again = renderHook(() => useTranscriptReply({ key: 'origin/p1', paneID: 'p1', run: 1, transport }));
        expect(again.result.current).toEqual({ state: 'done', text: 'Rounded the grazing days down in one place.' });
        expect(transport.requests.filter((r) => r.method === 'window')).toHaveLength(1);
        // A new run reads afresh.
        hook.rerender({ run: 2 });
        await settle();
        expect(transport.requests.filter((r) => r.method === 'window')).toHaveLength(2);
        // Nothing asked: nothing read.
        const none = renderHook(() => useTranscriptReply(null));
        expect(none.result.current).toBeUndefined();
    });
});
