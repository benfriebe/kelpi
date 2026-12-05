/**
 * The wire adapter (`ws-transport.ts`) over a real runtime and a fake socket: what it asks the
 * daemon, how it reads the replies, events and refusals, and how it counts follows, all in T4's
 * shapes (`@kelpi/protocol` `transcript.ts`, socket-handlers.md §15).
 */

import { act } from '@testing-library/react';
import { TRANSCRIPT_APPENDED_MESSAGE, TRANSCRIPT_ERROR_CODES, TRANSCRIPT_RESET_MESSAGE, type JsonObject } from '@kelpi/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { setAssetCredentialToken } from '../../content/asset-credential';
import { createSessionHost, SESSION_PANE, type SessionHost } from '../session/testing';
import { Conversation, image } from './fixtures';
import { ChatTransportError, type ChatAppended, type ChatResetReason } from './transport';
import { chatTransportFor, createWsChatTransport, wireErrorCode } from './ws-transport';

let host: SessionHost | null = null;
afterEach(() => {
    host?.dispose();
    host = null;
    setAssetCredentialToken(undefined);
});

function items() {
    const c = new Conversation();
    c.prompt('Cap grazing at 30');
    c.text('Done.', '<p>Done.</p>');
    return c.items;
}

async function tick(): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
    });
}

describe('the transcript wire (§3.2)', () => {
    it('asks for a window by pane and thread, and reads the reply as a TranscriptWindow', async () => {
        host = createSessionHost({ agentKind: 'claude' });
        const sent = items();
        host.answer((payload) =>
            payload['command'] === 'transcript-window'
                ? { ok: true, pane_id: SESSION_PANE, thread: 'main', agent: 'claude', title: 'Cap grazing', items: sent as unknown as JsonObject[], older: 'c:1', newer: 'c:9', pending: null }
                : { ok: true }
        );
        const transport = createWsChatTransport(host.runtime);
        const window = await transport.window({ paneID: SESSION_PANE, before: 'c:5', limit: 2 });
        expect(host.commands('transcript-window')).toEqual([{ command: 'transcript-window', pane_id: SESSION_PANE, thread: 'main', before: 'c:5', limit: 2 }]);
        expect(window).toEqual({ agent: 'claude', title: 'Cap grazing', items: sent, older: 'c:1', newer: 'c:9', pending: null });
    });

    it('follows: listens first, hands over the gap, then the events in order, and unfollows when the last follower stops', async () => {
        host = createSessionHost({ agentKind: 'claude' });
        const [first, second] = items();
        host.answer((payload) =>
            payload['command'] === 'transcript-follow' ? { ok: true, pane_id: SESSION_PANE, thread: 'main', items: [first as unknown as JsonObject], removed: [], newer: 'c:10', pending: 'toolu_9' } : { ok: true }
        );
        const transport = createWsChatTransport(host.runtime);
        const heard: ChatAppended[] = [];
        const resets: ChatResetReason[] = [];
        const follow = await transport.follow({ paneID: SESSION_PANE, after: 'c:9' }, { appended: (event) => heard.push(event), reset: (reason) => resets.push(reason) });
        expect(host.commands('transcript-follow')).toEqual([{ command: 'transcript-follow', pane_id: SESSION_PANE, thread: 'main', after: 'c:9' }]);
        expect(follow.items).toEqual([first]);
        expect(follow.newer).toBe('c:10');
        expect(follow.pending).toBe('toolu_9');
        await tick();
        act(() => host?.socket.emit({ type: TRANSCRIPT_APPENDED_MESSAGE, paneID: SESSION_PANE, thread: 'main', items: [second], removed: ['gone-1'], newer: 'c:11', pending: null }));
        // Another pane's, or another thread's, is not this follow's.
        act(() => host?.socket.emit({ type: TRANSCRIPT_APPENDED_MESSAGE, paneID: 'other', thread: 'main', items: [second], newer: 'c:2' }));
        act(() => host?.socket.emit({ type: TRANSCRIPT_APPENDED_MESSAGE, paneID: SESSION_PANE, thread: 'a1b2', items: [second], newer: 'c:2' }));
        expect(heard).toEqual([{ items: [second], removed: ['gone-1'], newer: 'c:11', pending: null }]);

        // A second follower of the same pane: the daemon hears one unfollow, when both are done.
        const other = await transport.follow({ paneID: SESSION_PANE, after: 'c:11' }, { appended: () => undefined, reset: () => undefined });
        follow.unfollow();
        expect(host.commands('transcript-unfollow')).toHaveLength(0);
        other.unfollow();
        other.unfollow();
        expect(host.commands('transcript-unfollow')).toEqual([{ command: 'transcript-unfollow', pane_id: SESSION_PANE, thread: 'main' }]);
        expect(resets).toEqual([]);
    });

    it('passes a reset on and forgets the follow, which the daemon has let go', async () => {
        host = createSessionHost({ agentKind: 'claude' });
        host.answer(() => ({ ok: true, pane_id: SESSION_PANE, thread: 'main', items: [], removed: [], newer: 'c:1', pending: null }));
        const transport = createWsChatTransport(host.runtime);
        const resets: ChatResetReason[] = [];
        const follow = await transport.follow({ paneID: SESSION_PANE, after: 'c:0' }, { appended: () => undefined, reset: (reason) => resets.push(reason) });
        await tick();
        act(() => host?.socket.emit({ type: TRANSCRIPT_RESET_MESSAGE, paneID: SESSION_PANE, thread: 'main', reason: 'new-session' }));
        expect(resets).toEqual(['new-session']);
        follow.unfollow();
        expect(host.commands('transcript-unfollow')).toHaveLength(0);
    });

    it('fetches the rest of an item as text or as a diff', async () => {
        host = createSessionHost({ agentKind: 'claude' });
        const diff = { path: '/p/a.js', change: 'edit', added: 1, removed: 0, hunks: [{ oldStart: 1, newStart: 1, lines: ['+x'] }], more: false };
        host.answer((payload) =>
            payload['part'] === 'diff'
                ? { ok: true, pane_id: SESSION_PANE, thread: 'main', item_id: 'toolu_1', part: 'diff', diff }
                : { ok: true, pane_id: SESSION_PANE, thread: 'main', item_id: 'toolu_1', part: 'output', text: 'all of it', truncated: true }
        );
        const transport = createWsChatTransport(host.runtime);
        expect(await transport.item({ paneID: SESSION_PANE, itemID: 'toolu_1', part: 'output' })).toEqual({ kind: 'text', text: 'all of it', truncated: true });
        expect(await transport.item({ paneID: SESSION_PANE, itemID: 'toolu_1', part: 'diff' })).toEqual({ kind: 'diff', diff });
        expect(host.commands('transcript-item')[0]).toEqual({ command: 'transcript-item', pane_id: SESSION_PANE, thread: 'main', item_id: 'toolu_1', part: 'output' });
    });

    it("says a host from before Chat is unsupported, and T4's refusal codes in the view's words", async () => {
        host = createSessionHost({ agentKind: 'claude' });
        host.answer(() => ({ ok: false, error: 'unknown command: transcript-window' }));
        const transport = createWsChatTransport(host.runtime);
        await expect(transport.window({ paneID: SESSION_PANE })).rejects.toMatchObject({ code: 'unsupported' });
        host.answer(() => ({ ok: false, error: 'the follow cursor is too far behind', code: 'stale' }));
        await expect(transport.follow({ paneID: SESSION_PANE, after: 'c:1' }, { appended: () => undefined, reset: () => undefined })).rejects.toMatchObject({ code: 'stale' });
        // The daemon's own sentences (socket-handlers.md §15.2), as `transcripts/service.ts` words them.
        expect(wireErrorCode('no-transcript', `pane '${SESSION_PANE}' has no transcript yet`)).toBe('missing');
        expect(wireErrorCode('no-transcript', `pane '${SESSION_PANE}' is not running an agent`)).toBe('no-transcript');
        expect(wireErrorCode('no-transcript', `pane not found: ${SESSION_PANE}`)).toBe('no-transcript');
        expect(wireErrorCode('no-transcript', `pane '${SESSION_PANE}' has no subagent 'a1b2'`)).toBe('no-transcript');
        // A file swapped between the check and the open is a race: ask again.
        expect(wireErrorCode('no-transcript', `the transcript of pane '${SESSION_PANE}' changed while it was opened; try again`)).toBe('stale');
        expect(wireErrorCode('replaced', 'the cursor names another transcript file; take a fresh window')).toBe('replaced');
        expect(wireErrorCode('stale', 'the cursor is too far behind to catch up from; take a fresh window')).toBe('stale');
        expect(wireErrorCode('bad-cursor', 'after is not a cursor of this transcript')).toBe('stale');
        for (const code of ['bad-request', 'not-allowed', 'unknown-item', 'no-detail', 'too-many', 'failed']) expect(wireErrorCode(code, 'no')).toBe('refused');
        expect(wireErrorCode(undefined, 'something else')).toBe('refused');
        expect(wireErrorCode('a-code-from-the-future', 'something else')).toBe('refused');
        // Every code the protocol names has a meaning here.
        for (const code of TRANSCRIPT_ERROR_CODES) expect(['missing', 'no-transcript', 'replaced', 'stale', 'refused']).toContain(wireErrorCode(code, 'no'));
    });

    it('refuses at once while the link is down, as disconnected', async () => {
        host = createSessionHost({ agentKind: 'claude' });
        const transport = createWsChatTransport(host.runtime);
        const heard: boolean[] = [];
        transport.onConnection((up) => heard.push(up));
        act(() => host?.runtime.connection.close());
        expect(transport.connected()).toBe(false);
        expect(heard.at(-1)).toBe(false);
        const refused = await transport.window({ paneID: SESSION_PANE }).catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(ChatTransportError);
        expect((refused as ChatTransportError).code).toBe('disconnected');
    });

    it("addresses an image on the host's transcript route, credentialed like the pane assets", () => {
        const transport = createWsChatTransport({
            commands: {} as never,
            connection: { target: 'wss://studio.tail.ts.net/ws?token=kd_secret', isConnected: true, on: () => () => undefined } as never
        });
        const url = transport.imageURL('p 1', 'main', image('18843201.c2.i0', 'Pasted', 10, 10), 'thumb') ?? '';
        expect(url).toMatch(/^https:\/\/studio\.tail\.ts\.net\/transcript-assets\/c\/[A-Za-z0-9_-]+\/p%201\/main\/18843201\.c2\.i0\?size=thumb$/);
        expect(url).not.toContain('kd_secret');
        // The route takes only the credentialed form.
        const anonymous = createWsChatTransport({ commands: {} as never, connection: { target: 'wss://studio.tail.ts.net/ws', isConnected: true, on: () => () => undefined } as never });
        expect(anonymous.imageURL('p1', 'main', image('1.c0.i0', 'Pasted', 1, 1), 'full')).toBeNull();
    });

    it('keeps one transport per runtime', () => {
        host = createSessionHost({ agentKind: 'claude' });
        expect(chatTransportFor(host.runtime)).toBe(chatTransportFor(host.runtime));
    });
});
