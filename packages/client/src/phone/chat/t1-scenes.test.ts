/**
 * T1's synthetic transcripts (`@kelpi/core/transcript/fixtures`, Node only) through T1's own
 * normaliser, served by the fake transport: the Chat view's wiring checked against the very items
 * the daemon will send, not only against the chat lab's hand-made scenes.
 *
 * The browser lab cannot import the fixtures (they write PNGs with `node:zlib`), so the same items
 * are kept as JSON beside the lab (`lab/t1-scenes.json`). This file holds that JSON to what the
 * normaliser makes today: run it with `KELPI_WRITE_T1_SCENES=1` to write it again after T1 changes.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { createNormaliser, type ChatItem, type TranscriptAgent } from '@kelpi/core/transcript';
import { claudeScenario, codexScenario } from '@kelpi/core/transcript/fixtures';
import { describe, expect, it } from 'vitest';

import { createFakeChatTransport } from './fake-transport';
import { feedAppended, feedPaged, feedWindow, EMPTY_FEED } from './feed';
import { layoutChat } from './layout';

// Vitest runs from the repository's root (`vitest.config.ts`), as the other client tests that read files assume.
const SCENES_PATH = resolve('packages/client/src/phone/chat/lab/t1-scenes.json');

function normalise(agent: TranscriptAgent, lines: readonly string[]): ChatItem[] {
    const reducer = createNormaliser(agent, { root: '/Users/sam/paddock' });
    let offset = 0;
    for (const line of lines) {
        reducer.feedLine(line, offset);
        offset += Buffer.byteLength(line) + 1;
    }
    const order: string[] = [];
    const byID = new Map<string, ChatItem>();
    const delta = reducer.take();
    for (const id of delta.removed) byID.delete(id);
    for (const item of delta.items) {
        if (!byID.has(item.id)) order.push(item.id);
        byID.set(item.id, item);
    }
    return order.filter((id) => byID.has(id)).map((id) => byID.get(id) as ChatItem);
}

function scenes(): { readonly claude: ChatItem[]; readonly codex: ChatItem[] } {
    return { claude: normalise('claude', claudeScenario().lines), codex: normalise('codex', codexScenario().lines) };
}

describe("T1's transcripts through the fake transport", () => {
    it('keeps the browser lab\'s JSON equal to what the normaliser makes', () => {
        const made = scenes();
        const text = `${JSON.stringify(made, null, 1)}\n`;
        if (process.env['KELPI_WRITE_T1_SCENES'] === '1') writeFileSync(SCENES_PATH, text);
        const kept = JSON.parse(readFileSync(SCENES_PATH, 'utf8')) as unknown;
        expect(kept, 'lab/t1-scenes.json is stale: run this file with KELPI_WRITE_T1_SCENES=1').toEqual(made);
    });

    it('serves the Claude scenario in windows of two turns, pages back to its start, and lays every item out', async () => {
        const { claude } = scenes();
        expect(claude.length).toBeGreaterThan(10);
        const transport = createFakeChatTransport();
        transport.set('p1', { agent: 'claude', title: 'Label the paddocks', items: claude });
        let feed = feedWindow(EMPTY_FEED, await transport.window({ paneID: 'p1' }));
        const turns = new Set(feed.items.map((item) => item.turn));
        expect(turns.size).toBeLessThanOrEqual(2);
        while (feed.older !== null) feed = feedPaged(feed, await transport.window({ paneID: 'p1', before: feed.older }));
        expect(feed.items.map((item) => item.id)).toEqual(claude.map((item) => item.id));
        // Every T1 item is something the layout can draw.
        const rows = layoutChat({ items: feed.items, pending: null, running: false, folds: new Map() });
        expect(rows.length).toBeGreaterThan(0);
    });

    it('follows the Codex scenario item by item and ends where the transcript does', async () => {
        const { codex } = scenes();
        const transport = createFakeChatTransport({ timing: 'sync' });
        const half = Math.floor(codex.length / 2);
        transport.set('p2', { agent: 'codex', items: codex.slice(0, half) });
        let feed = feedWindow(EMPTY_FEED, await transport.window({ paneID: 'p2', limit: 1_000 }));
        const follow = await transport.follow({ paneID: 'p2', after: feed.newer ?? '' }, { appended: (event) => (feed = feedAppended(feed, event)), reset: () => undefined });
        feed = feedAppended(feed, follow);
        for (const item of codex.slice(half)) transport.append('p2', [item]);
        expect(feed.items.map((item) => item.id)).toEqual(codex.map((item) => item.id));
        follow.unfollow();
        expect(transport.followers('p2')).toBe(0);
    });
});
