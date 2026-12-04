/**
 * Reading transcripts from disk (CHAT-VIEW.md §3.3, §3.6, gates of §6 T1): windows from the
 * end, paging back by cursor until the pages add up to the whole file, a line caught
 * mid-write, oversized lines, a turn longer than the scan budget, and a follower that must
 * agree with a window of the same file however the bytes arrive.
 */

import { appendFile, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { decodeCursor } from './cursor.js';
import { readRecordAt, readTranscriptWindow, TranscriptTail, type WindowRead } from './file.js';
import { ClaudeTranscriptBuilder, CodexRolloutBuilder, claudeScenario, codexScenario, filler, writeTranscript } from './fixtures.js';
import { locateImage, parseImageRef } from './images.js';
import { PhoneList, byKind, reduce } from './test-helpers.js';
import type { ChatItem, TranscriptAgent } from './types.js';

let dir = '';
let n = 0;
const fresh = (): string => join(dir, `t${++n}.jsonl`);

beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kelpi-transcript-'));
});

afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
});

async function windowOf(path: string, agent: TranscriptAgent, options: Parameters<typeof readTranscriptWindow>[2] = {}): Promise<WindowRead> {
    const read = await readTranscriptWindow(path, agent, options);
    if (!read.ok) throw new Error(`window refused: ${read.reason}`);
    return read;
}

/** Every page from the end back to the start, oldest first, as one list. */
async function allPages(path: string, agent: TranscriptAgent, options: Parameters<typeof readTranscriptWindow>[2] = {}): Promise<{ items: ChatItem[]; pages: number }> {
    const pages: ChatItem[][] = [];
    let before: string | null = null;
    for (let guard = 0; guard < 1000; guard += 1) {
        const read = await windowOf(path, agent, { ...options, before });
        pages.unshift([...read.window.items]);
        if (read.window.older === null) break;
        before = read.window.older;
    }
    return { items: pages.flat(), pages: pages.length };
}

const strip = (items: readonly ChatItem[]): ChatItem[] => items.filter((item) => !(item.kind === 'prompt' && item.queued === 'waiting'));

describe.each([
    ['claude', () => claudeScenario().lines],
    ['codex', () => codexScenario().lines]
] as const)('%s windows', (agent, lines) => {
    it('the last window holds the last two turns, newest last, with cursors both ways', async () => {
        const path = fresh();
        await writeTranscript(path, lines());
        const all = reduce(agent, lines()).items();
        const read = await windowOf(path, agent);
        const turns = [...new Set(read.window.items.map((item) => item.turn))];
        expect(turns).toHaveLength(2);
        expect(read.window.items).toEqual(all.filter((item) => turns.includes(item.turn)));
        expect(read.window.older).not.toBeNull();
        expect(decodeCursor(read.window.newer)?.offset).toBe(Buffer.byteLength(`${lines().join('\n')}\n`));
        expect(read.window.agent).toBe(agent);
    });

    it('paging back with cursors adds up to the whole conversation', async () => {
        const path = fresh();
        await writeTranscript(path, lines());
        const whole = reduce(agent, lines()).items();
        const { items, pages } = await allPages(path, agent, { turns: 1 });
        expect(pages).toBeGreaterThan(3);
        // A waiting queued prompt is live state and only shows at the live edge.
        expect(strip(items)).toEqual(strip(whole));
    });

    it('a window over the whole file equals reading the file through', async () => {
        const path = fresh();
        await writeTranscript(path, lines());
        const read = await windowOf(path, agent, { turns: 10_000, windowItems: 10_000 });
        expect(read.window.items).toEqual(reduce(agent, lines()).items());
        expect(read.window.older).toBeNull();
    });

    it('window and follow agree on the same file, however the bytes arrive', async () => {
        const source = Buffer.from(`${lines().join('\n')}\n`);
        for (const seed of [1, 2, 3]) {
            const path = fresh();
            await writeFile(path, '');
            const tail = await TranscriptTail.open(path, agent);
            const phone = new PhoneList();
            let random = seed * 7919;
            let at = 0;
            while (at < source.length) {
                random = (random * 48271) % 2147483647;
                const size = 1 + (random % 9000);
                await appendFile(path, source.subarray(at, at + size));
                at += size;
                const read = await tail.read();
                if (read.kind !== 'appended') throw new Error('unexpected reset');
                phone.apply(read.delta);
            }
            const window = await windowOf(path, agent, { turns: 10_000, windowItems: 10_000 });
            expect(phone.items()).toEqual(window.window.items);
            // And the default window is the follower's last two turns.
            const last = await windowOf(path, agent);
            const turns = new Set(last.window.items.map((item) => item.turn));
            expect(last.window.items).toEqual(phone.items().filter((item) => turns.has(item.turn)));
        }
    });

    it('a follower that continues from a window reports only what is new', async () => {
        const all = lines();
        const cut = all.length - 3;
        const path = fresh();
        await writeTranscript(path, all.slice(0, cut));
        const read = await windowOf(path, agent);
        const tail = TranscriptTail.fromWindow(path, read);
        const phone = new PhoneList();
        phone.apply({ items: read.window.items, removed: [] });
        await appendFile(path, `${all.slice(cut).join('\n')}\n`);
        const next = await tail.read();
        if (next.kind !== 'appended') throw new Error('unexpected reset');
        expect(next.delta.items.length).toBeGreaterThan(0);
        expect(next.delta.items.length).toBeLessThan(read.window.items.length + 4);
        phone.apply(next.delta);
        const fresh2 = await windowOf(path, agent);
        const turns = new Set(fresh2.window.items.map((item) => item.turn));
        expect(phone.items().filter((item) => turns.has(item.turn))).toEqual(fresh2.window.items);
    });
});

describe('lines caught mid-write and lines too large', () => {
    it('a truncated last line is left for the next read, and the window ends before it', async () => {
        const c = claudeScenario();
        const path = fresh();
        await writeTranscript(path, c.lines, { truncateLast: 40 });
        const read = await windowOf(path, 'claude', { turns: 10_000, windowItems: 10_000 });
        expect(read.window.items).toEqual(reduce('claude', c.lines.slice(0, -1)).items());
        const before = Buffer.byteLength(`${c.lines.slice(0, -1).join('\n')}\n`);
        expect(decodeCursor(read.window.newer)?.offset).toBe(before);

        // The rest of the line arrives: the follower picks it up whole.
        const tail = TranscriptTail.fromWindow(path, read);
        const last = Buffer.from(c.lines[c.lines.length - 1] as string);
        await appendFile(path, Buffer.concat([last.subarray(40), Buffer.from('\n')]));
        const next = await tail.read();
        if (next.kind !== 'appended') throw new Error('unexpected reset');
        expect(decodeCursor(next.newer)?.offset).toBe(before + last.length + 1);
    });

    it('a line cut inside a multi-byte character waits too', async () => {
        const c = new ClaudeTranscriptBuilder();
        c.prompt('Paddock ünïcödé ✓');
        c.prompt('Second paddock ✓✓');
        const path = fresh();
        const whole = Buffer.from(`${c.lines.join('\n')}\n`);
        const cutAt = whole.lastIndexOf(Buffer.from('✓')) + 1; // inside the last check mark
        await writeFile(path, whole.subarray(0, cutAt));
        const tail = await TranscriptTail.open(path, 'claude');
        const first = await tail.read();
        if (first.kind !== 'appended') throw new Error('reset');
        expect(byKind(first.delta.items, 'prompt').map((p) => p.text)).toEqual(['Paddock ünïcödé ✓']);
        await appendFile(path, whole.subarray(cutAt));
        const second = await tail.read();
        if (second.kind !== 'appended') throw new Error('reset');
        expect(byKind(second.delta.items, 'prompt').map((p) => p.text)).toEqual(['Second paddock ✓✓']);
    });

    it('an oversized noise line is skipped silently; an oversized kept record is a notice', async () => {
        const c = new ClaudeTranscriptBuilder();
        c.prompt('Big things');
        c.noise('api-request-blob', 9 * 1024 * 1024);
        const r = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'cat huge.log' } }]);
        c.results([{ toolId: r.toolIds[0] as string, content: filler(9 * 1024 * 1024, 'log') }]);
        c.reply([{ type: 'text', text: 'That log is large.' }]);
        const path = fresh();
        await writeTranscript(path, c.lines);
        // Two 9 MB lines are more than the 16 MB a window may scan, so allow more here.
        const read = await windowOf(path, 'claude', { scanBytes: 32 * 1024 * 1024 });
        expect(read.window.items.map((item) => item.kind)).toEqual(['prompt', 'tool', 'notice', 'agent-text']);
        expect(read.window.items[2]).toMatchObject({ notice: 'info', text: 'A record too large to show' });
        expect(read.window.items[1]).toMatchObject({ status: 'running' });
        // The reducer fed line by line agrees.
        expect(reduce('claude', c.lines).items()).toEqual(read.window.items);

        // With the default budget the window stops inside the turn and pages back for the rest.
        const bounded = await windowOf(path, 'claude');
        expect(bounded.window.items.map((item) => item.kind)).toEqual(['agent-text']);
        expect(bounded.end - bounded.start).toBeLessThanOrEqual(16 * 1024 * 1024);
        expect(bounded.window.items[0]?.turn).toBe(read.window.items[0]?.turn);
        const { items } = await allPages(path, 'claude');
        expect(items).toEqual(read.window.items);
    });

    it('an oversized Codex compacted line still becomes its notice', async () => {
        const x = new CodexRolloutBuilder();
        x.sessionMeta();
        x.taskStarted();
        x.userMessage('Go');
        x.compaction('Kept.', 10 * 1024 * 1024);
        x.agentMessage('After.');
        const path = fresh();
        await writeTranscript(path, x.lines);
        const read = await windowOf(path, 'codex');
        expect(read.window.items.map((item) => item.kind)).toEqual(['prompt', 'notice', 'agent-text']);
        expect(read.window.items[1]).toMatchObject({ notice: 'compacted', detail: 'Kept.' });
    });
});

describe('budgets, caps and cursors', () => {
    function longTurn(): ClaudeTranscriptBuilder {
        const c = new ClaudeTranscriptBuilder({ seed: 'q' });
        c.prompt('Earlier turn');
        c.reply([{ type: 'text', text: 'Earlier answer.' }]);
        c.turnDuration(1000);
        c.prompt('One very long turn');
        for (let i = 0; i < 40; i += 1) {
            const r = c.reply([
                { type: 'thinking', text: `Step ${i}.` },
                { type: 'tool_use', name: 'Bash', input: { command: `step ${i}` } }
            ]);
            c.noise('api-request-blob', 20_000);
            c.results([{ toolId: r.toolIds[0] as string, content: `done ${i}` }]);
        }
        return c;
    }

    it('a turn longer than the scan budget is entered at a safe cut, keeping its turn id', async () => {
        const c = longTurn();
        const path = fresh();
        await writeTranscript(path, c.lines);
        const read = await windowOf(path, 'claude', { scanBytes: 200_000 });
        const items = read.window.items;
        const longTurnId = reduce('claude', c.lines).items().find((item) => item.kind === 'prompt' && item.text === 'One very long turn')?.id;
        expect(items.length).toBeGreaterThan(4);
        expect(items.every((item) => item.turn === longTurnId)).toBe(true);
        // Starting at a safe cut: every tool in the window has its result.
        expect(byKind(items, 'tool').every((t) => t.status === 'ok')).toBe(true);
        expect(items[0]?.kind).toBe('thinking');
        expect(read.scanned).toBeGreaterThan(200_000);

        // Paging back from it reaches the turn's start and the turn before.
        const { items: everything } = await allPages(path, 'claude', { scanBytes: 200_000 });
        expect(everything).toEqual(reduce('claude', c.lines).items());
    });

    it('a window over 200 items starts later at a safe cut', async () => {
        const c = longTurn();
        const path = fresh();
        await writeTranscript(path, c.lines);
        const read = await windowOf(path, 'claude', { windowItems: 25 });
        expect(read.window.items.length).toBeLessThanOrEqual(25);
        expect(read.window.items.length).toBeGreaterThan(20);
        expect(byKind(read.window.items, 'tool').every((t) => t.status === 'ok')).toBe(true);
        const { items } = await allPages(path, 'claude', { windowItems: 25 });
        expect(items).toEqual(reduce('claude', c.lines).items());
    });

    it('refuses a cursor from another file, past the end, or not at a line start', async () => {
        const a = fresh();
        const b = fresh();
        await writeTranscript(a, claudeScenario().lines);
        await writeTranscript(b, claudeScenario().lines);
        const ra = await windowOf(a, 'claude');
        expect(await readTranscriptWindow(b, 'claude', { before: ra.window.older })).toEqual({ ok: false, reason: 'replaced' });
        const parts = decodeCursor(ra.window.newer);
        expect(await readTranscriptWindow(a, 'claude', { before: `${parts?.identity}@${(parts?.offset ?? 0) + 10}` })).toEqual({ ok: false, reason: 'replaced' });
        expect(await readTranscriptWindow(a, 'claude', { before: `${parts?.identity}@5` })).toEqual({ ok: false, reason: 'bad-cursor' });
        expect(await readTranscriptWindow(a, 'claude', { before: 'nonsense' })).toEqual({ ok: false, reason: 'bad-cursor' });
    });

    it('a follower resets when the file is replaced, shrinks or goes', async () => {
        const path = fresh();
        await writeTranscript(path, claudeScenario().lines);
        const tail = TranscriptTail.fromWindow(path, await windowOf(path, 'claude'));
        expect((await tail.read()).kind).toBe('appended');
        await rm(path);
        expect(await tail.read()).toEqual({ kind: 'reset', reason: 'gone' });
        await writeTranscript(path, claudeScenario().lines);
        expect(await tail.read()).toEqual({ kind: 'reset', reason: 'replaced' });
    });

    it('an empty file is an empty window', async () => {
        const path = fresh();
        await writeFile(path, '');
        const read = await windowOf(path, 'claude');
        expect(read.window).toMatchObject({ items: [], older: null, pending: null, title: null });
    });

    it('the title comes from the newest ai-title even when the window holds none', async () => {
        const c = new ClaudeTranscriptBuilder();
        c.title('Fence repairs');
        c.prompt('One');
        c.turnDuration(1);
        c.prompt('Two');
        c.turnDuration(1);
        c.prompt('Three');
        const path = fresh();
        await writeTranscript(path, c.lines);
        const read = await windowOf(path, 'claude', { turns: 1, scanBytes: 1_000_000 });
        expect(read.window.items).toHaveLength(1);
        expect(read.window.title).toBe('Fence repairs');
    });

    it('pending is named only at the live edge', async () => {
        const path = fresh();
        const lines = claudeScenario().lines;
        await writeTranscript(path, lines);
        const read = await windowOf(path, 'claude');
        expect(read.window.pending).not.toBeNull();
        expect(read.window.items.find((item) => item.id === read.window.pending)).toMatchObject({ kind: 'tool', status: 'running' });
        const older = await windowOf(path, 'claude', { before: read.window.older });
        expect(older.window.pending).toBeNull();
    });
});

describe('records by offset and image refs', () => {
    it('every image ref resolves to a PNG inside its own line', async () => {
        for (const [agent, lines] of [
            ['claude', claudeScenario().lines],
            ['codex', codexScenario().lines]
        ] as const) {
            const path = fresh();
            await writeTranscript(path, lines);
            const items = reduce(agent, lines).items();
            const refs = items.flatMap((item) => (item.kind === 'prompt' || item.kind === 'tool' ? item.images : []));
            expect(refs.length).toBeGreaterThan(1);
            const handle = await open(path, 'r');
            try {
                for (const image of refs) {
                    const parsed = parseImageRef(image.ref);
                    if (parsed === null) throw new Error(`bad ref ${image.ref}`);
                    const record = await readRecordAt(handle, parsed.offset);
                    const located = locateImage(agent, record, parsed.steps);
                    if (image.bytes === 0) {
                        expect(located).toMatchObject({ kind: 'file' });
                        continue;
                    }
                    expect(located).toMatchObject({ kind: 'inline', mediaType: 'image/png' });
                    if (located?.kind === 'inline') expect(Buffer.from(located.base64, 'base64').length).toBe(image.bytes);
                }
                expect(await readRecordAt(handle, 3)).toBeNull();
                expect(await readRecordAt(handle, -1)).toBeNull();
                expect(await readRecordAt(handle, 10 ** 12)).toBeNull();
            } finally {
                await handle.close();
            }
        }
    });

    it('sources name the call and the result lines of a tool item', async () => {
        const c = claudeScenario();
        const reducer = reduce('claude', c.lines);
        const tool = byKind(reducer.items(), 'tool')[0];
        const sources = reducer.sourcesOf(tool?.id ?? '');
        expect(sources).toHaveLength(2);
        const path = fresh();
        await writeTranscript(path, c.lines);
        const handle = await open(path, 'r');
        try {
            const call = (await readRecordAt(handle, sources[0] as number)) as { type: string };
            const result = (await readRecordAt(handle, sources[1] as number)) as { type: string };
            expect([call.type, result.type]).toEqual(['assistant', 'user']);
        } finally {
            await handle.close();
        }
    });
});
