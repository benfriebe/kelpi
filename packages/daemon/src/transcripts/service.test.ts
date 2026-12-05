/**
 * The Chat verbs behind the hub (CHAT-VIEW.md §3.2, §3.3, §3.6, §4), against a real store, a
 * real locator and SYNTHETIC transcripts on disk (`@kelpi/core/transcript/fixtures`): windows and
 * paging, following (shared, caught up, reset), `transcript-item`, the image lookup, subagent
 * threads, and the file checks that keep every read inside the pane's own transcript.
 */

import * as fs from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { ChatItem, ImageRef, PromptItem, ToolItem } from '@kelpi/core/transcript';
import { ClaudeTranscriptBuilder, CodexRolloutBuilder, claudeResults, claudeScenario, outputLines, paddockPng } from '@kelpi/core/transcript/fixtures';
import { TRANSCRIPT_APPENDED_MESSAGE, TRANSCRIPT_RESET_MESSAGE, type JsonObject } from '@kelpi/protocol';

import { CHAT_CODEX_THREAD, CHAT_PANE, CHAT_SESSION, CHAT_SESSION_2, CHAT_WORKSPACE, chatFixture, eventually, recordedSink, type ChatFixture } from './chat-testing.js';
import { createTranscriptService } from './service.js';

const fixtures: ChatFixture[] = [];
afterEach(() => {
    for (const fixture of fixtures.splice(0)) fixture.dispose();
});

function setup(options: Parameters<typeof chatFixture>[0] = {}): ChatFixture {
    const fixture = chatFixture(options);
    fixtures.push(fixture);
    return fixture;
}

/** A synthetic Claude transcript of the fixture's session (its records name it, as rule 5 checks). */
const builder = (seed: string): ClaudeTranscriptBuilder => new ClaudeTranscriptBuilder({ seed, sessionId: CHAT_SESSION });

const items = (reply: JsonObject): ChatItem[] => reply['items'] as unknown as ChatItem[];
const ids = (list: readonly ChatItem[]): string[] => list.map((item) => item.id);

async function window(f: ChatFixture, request: { before?: string | null; turns?: number; thread?: string } = {}): Promise<JsonObject> {
    return f.service.window({ paneID: CHAT_PANE, thread: request.thread ?? 'main', before: request.before ?? null, turns: request.turns ?? 2 });
}

describe('transcript-window', () => {
    it('answers the newest two turns with cursors both ways and the pending call', async () => {
        const f = setup({ lines: claudeScenario().lines });
        const reply = await window(f);
        expect(reply).toMatchObject({ ok: true, pane_id: CHAT_PANE, thread: 'main', agent: 'claude', title: 'Label the paddocks and fix the fence' });
        expect(typeof reply['older']).toBe('string');
        expect(typeof reply['newer']).toBe('string');
        const list = items(reply);
        const last = list.filter((item): item is ToolItem => item.kind === 'tool').at(-1);
        expect(last?.status).toBe('running');
        expect(reply['pending']).toBe(last?.id);
        // The phone never sees a path to the transcript, base64, or an Edit's original file.
        const wire = JSON.stringify(reply);
        expect(wire).not.toContain(f.h.real);
        expect(wire).not.toContain('base64');
        expect(wire).not.toContain('ORIGINAL-FILE-BODY');
    });

    it('pages back by `older` until the start, the pages adding up to the whole transcript', async () => {
        const f = setup({ lines: claudeScenario().lines });
        const pages: ChatItem[][] = [];
        let before: string | null = null;
        for (let guard = 0; guard < 50; guard += 1) {
            const reply = await window(f, { before, turns: 1 });
            expect(reply['ok']).toBe(true);
            pages.unshift(items(reply));
            if (reply['older'] === null) break;
            before = reply['older'] as string;
        }
        expect(pages.length).toBeGreaterThan(3);
        const all = await window(f, { turns: 20 });
        const paged = pages.flat().filter((item) => !(item.kind === 'prompt' && item.queued === 'waiting'));
        const whole = items(all).filter((item) => !(item.kind === 'prompt' && item.queued === 'waiting'));
        expect(ids(paged)).toEqual(ids(whole));
    });

    it('caps a window at 200 items and clamps the turns', async () => {
        const c = builder('w');
        c.prompt('Many steps');
        for (let i = 0; i < 260; i += 1) {
            const r = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: `echo ${i}` } }]);
            c.results([{ toolId: r.toolIds[0] as string, content: String(i), toolUseResult: claudeResults.bash(String(i)) }]);
        }
        const f = setup({ lines: c.lines });
        const reply = await window(f);
        expect(items(reply).length).toBeLessThanOrEqual(200);
        expect(reply['older']).not.toBeNull();
    });

    it('refuses a pane that is not there, not an agent, or has no transcript', async () => {
        const f = setup({ lines: claudeScenario().lines });
        expect(await f.service.window({ paneID: 'nope', thread: 'main', before: null, turns: 2 })).toMatchObject({ ok: false, code: 'no-transcript' });
        f.store.dispatch({ type: 'pane-agent-event', paneID: CHAT_PANE, event: { type: 'sessionEnded', sessionID: CHAT_SESSION }, now: 1 });
        expect(await window(f)).toMatchObject({ ok: false, code: 'no-transcript' });
        f.bind(CHAT_SESSION_2);
        expect(await window(f)).toMatchObject({ ok: false, code: 'no-transcript' });
    });

    it("refuses a cursor that is not this file's: forged, past the end, mid-line, another file", async () => {
        const f = setup({ lines: claudeScenario().lines });
        const reply = await window(f);
        const newer = reply['newer'] as string;
        const [identity, offset] = newer.split('@') as [string, string];
        expect(await window(f, { before: 'not-a-cursor' })).toMatchObject({ ok: false, code: 'bad-cursor' });
        expect(await window(f, { before: `${identity}@${Number(offset) - 3}` })).toMatchObject({ ok: false, code: 'bad-cursor' });
        expect(await window(f, { before: `${identity}@${Number(offset) + 10_000}` })).toMatchObject({ ok: false, code: 'replaced' });
        expect(await window(f, { before: `1:2:3@${offset}` })).toMatchObject({ ok: false, code: 'replaced' });
    });

    it('refuses once the stored path no longer checks out: a symlink swapped in for the file', async () => {
        const f = setup({ lines: claudeScenario().lines });
        const elsewhere = join(f.h.outside, `${CHAT_SESSION}.jsonl`);
        fs.copyFileSync(f.path, elsewhere);
        fs.rmSync(f.path);
        fs.symlinkSync(elsewhere, f.path);
        expect(await window(f)).toMatchObject({ ok: false, code: 'no-transcript' });
    });
});

describe('transcript-follow', () => {
    it('answers the gap since its cursor, then every append, newest last', async () => {
        const c = builder('f');
        c.prompt('Run it');
        const f = setup({ lines: c.lines });
        const first = await window(f);
        const sink = recordedSink();
        const handle = await f.service.follow({ paneID: CHAT_PANE, thread: 'main', after: first['newer'] as string }, sink);
        expect(handle).not.toBeNull();
        expect(sink.replies).toEqual([{ ok: true, pane_id: CHAT_PANE, thread: 'main', items: [], removed: [], newer: first['newer'], pending: null }]);

        const start = c.lines.length;
        const r = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } }]);
        f.append(c.lines.slice(start));
        await eventually(() => sink.events.length >= 1, 3000, 'the call');
        const call = sink.events[0] as JsonObject;
        expect(call).toMatchObject({ type: TRANSCRIPT_APPENDED_MESSAGE, paneID: CHAT_PANE, thread: 'main', removed: [], pending: r.toolIds[0] });
        expect(items(call).map((item) => item.kind)).toEqual(['tool']);

        const mid = c.lines.length;
        c.results([{ toolId: r.toolIds[0] as string, content: 'ok', toolUseResult: claudeResults.bash('ok\n') }]);
        f.append(c.lines.slice(mid));
        await eventually(() => sink.events.length >= 2, 3000, 'the result');
        const result = items(sink.events[1] as JsonObject);
        expect(result).toHaveLength(1);
        expect(result[0]).toMatchObject({ id: r.toolIds[0], status: 'ok' });
        expect((sink.events[1] as JsonObject)['pending']).toBeNull();
        handle?.close();
        expect(f.service.followers).toBe(0);
    });

    it('reads on a file watch, many appends in one read, with the poll out of the way', async () => {
        const c = builder('x');
        c.prompt('Watch');
        const f = setup({ lines: c.lines, service: { watch: undefined, timing: { pollMs: 60_000, coalesceMs: 60, lingerMs: 60_000 } } });
        const first = await window(f);
        const sink = recordedSink();
        await f.service.follow({ paneID: CHAT_PANE, thread: 'main', after: first['newer'] as string }, sink);
        const start = c.lines.length;
        c.reply([{ type: 'text', text: 'One.' }]);
        c.reply([{ type: 'text', text: 'Two.' }]);
        c.reply([{ type: 'text', text: 'Three.' }]);
        for (const line of c.lines.slice(start)) f.append([line]);
        await eventually(() => sink.events.length >= 1, 3000, 'the watched append');
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(sink.events).toHaveLength(1);
        expect(items(sink.events[0] as JsonObject).map((item) => item.kind === 'agent-text' && item.markdown)).toEqual(['One.', 'Two.', 'Three.']);
    });

    it('waits for a line still being written', async () => {
        const c = builder('g');
        c.prompt('Hello');
        const f = setup({ lines: c.lines });
        const first = await window(f);
        const sink = recordedSink();
        await f.service.follow({ paneID: CHAT_PANE, thread: 'main', after: first['newer'] as string }, sink);
        const start = c.lines.length;
        c.reply([{ type: 'text', text: 'Done.' }]);
        const line = c.lines[start] as string;
        fs.appendFileSync(f.path, line.slice(0, 40));
        await new Promise((resolve) => setTimeout(resolve, 120));
        expect(sink.events).toHaveLength(0);
        fs.appendFileSync(f.path, `${line.slice(40)}\n`);
        await eventually(() => sink.events.length === 1, 3000, 'the finished line');
        expect(items(sink.events[0] as JsonObject)[0]).toMatchObject({ kind: 'agent-text', markdown: 'Done.' });
    });

    it('catches up a cursor from before more turns were written, then goes on', async () => {
        const c = builder('h');
        c.prompt('Turn one');
        c.reply([{ type: 'text', text: 'One.' }]);
        c.turnDuration(1000, 1);
        const f = setup({ lines: c.lines });
        const old = await window(f);
        const phone = new Map<string, ChatItem>(items(old).map((item) => [item.id, item]));

        // Five more turns while the phone slept, one of them withdrawing a queued message.
        const start = c.lines.length;
        for (let turn = 2; turn <= 6; turn += 1) {
            c.prompt(`Turn ${turn}`);
            if (turn === 3) {
                c.enqueue('Never mind');
                c.removeQueued('Never mind', 'absorbed_mid_turn');
            }
            const r = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: `echo ${turn}` } }]);
            c.results([{ toolId: r.toolIds[0] as string, content: String(turn), toolUseResult: claudeResults.bash(String(turn)) }]);
            c.reply([{ type: 'text', text: `Turn ${turn} done.` }]);
            c.turnDuration(2000, 2);
        }
        f.append(c.lines.slice(start));

        const sink = recordedSink();
        const handle = await f.service.follow({ paneID: CHAT_PANE, thread: 'main', after: old['newer'] as string }, sink);
        expect(handle).not.toBeNull();
        const reply = sink.replies[0] as JsonObject;
        expect(reply['ok']).toBe(true);
        for (const id of reply['removed'] as string[]) phone.delete(id);
        for (const item of items(reply)) phone.set(item.id, item);
        const whole = await window(f, { turns: 20 });
        const held = [...phone.values()].filter((item) => !(item.kind === 'prompt' && item.queued === 'waiting'));
        expect(new Set(ids(held))).toEqual(new Set(ids(items(whole))));
        for (const item of items(whole)) expect(phone.get(item.id)).toEqual(item);
    });

    it('is one reader per transcript, shared by every follower, gone with the last', async () => {
        const c = builder('i');
        c.prompt('Share');
        const f = setup({ lines: c.lines });
        const first = await window(f);
        const a = recordedSink();
        const b = recordedSink();
        const ha = await f.service.follow({ paneID: CHAT_PANE, thread: 'main', after: first['newer'] as string }, a);
        const hb = await f.service.follow({ paneID: CHAT_PANE, thread: 'main', after: first['newer'] as string }, b);
        expect(f.service.followers).toBe(1);
        const start = c.lines.length;
        c.reply([{ type: 'text', text: 'Both see this.' }]);
        f.append(c.lines.slice(start));
        await eventually(() => a.events.length === 1 && b.events.length === 1, 3000, 'both followers');
        expect(a.events[0]).toEqual(b.events[0]);
        ha?.close();
        expect(f.service.followers).toBe(1);
        hb?.close();
        hb?.close();
        expect(f.service.followers).toBe(0);
    });

    it('tells followers when the file is replaced, deleted, or the pane moves to a new session', async () => {
        const c = builder('j');
        c.prompt('Reset me');
        const follow = async (f: ChatFixture): Promise<ReturnType<typeof recordedSink>> => {
            const first = await window(f);
            const sink = recordedSink();
            expect(await f.service.follow({ paneID: CHAT_PANE, thread: 'main', after: first['newer'] as string }, sink)).not.toBeNull();
            return sink;
        };

        const replaced = setup({ lines: c.lines });
        const s1 = await follow(replaced);
        fs.writeFileSync(`${replaced.path}.tmp`, `${c.lines.join('\n')}\n`);
        fs.renameSync(`${replaced.path}.tmp`, replaced.path);
        await eventually(() => s1.events.length === 1, 3000, 'replaced');
        expect(s1.events[0]).toEqual({ type: TRANSCRIPT_RESET_MESSAGE, paneID: CHAT_PANE, thread: 'main', reason: 'replaced' });
        expect(replaced.service.followers).toBe(0);

        const gone = setup({ lines: c.lines });
        const s2 = await follow(gone);
        fs.rmSync(gone.path);
        await eventually(() => s2.events.length === 1, 3000, 'gone');
        expect(s2.events[0]).toMatchObject({ reason: 'gone' });

        const moved = setup({ lines: c.lines });
        const s3 = await follow(moved);
        const next = moved.claudePath(CHAT_SESSION_2);
        fs.writeFileSync(next, `${JSON.stringify({ type: 'mode', sessionId: CHAT_SESSION_2 })}\n`);
        moved.bind(CHAT_SESSION_2);
        expect(moved.hook(next, CHAT_SESSION_2)).toBe('stored');
        await eventually(() => s3.events.length === 1, 3000, 'new-session');
        expect(s3.events[0]).toMatchObject({ reason: 'new-session' });

        const closed = setup({ lines: c.lines });
        const s4 = await follow(closed);
        closed.store.dispatch({ type: 'delete-workspace', id: CHAT_WORKSPACE });
        await eventually(() => s4.events.length === 1, 3000, 'pane gone');
        expect(s4.events[0]).toMatchObject({ reason: 'gone' });
    });

    it('outlives the agent for a grace period, then lets go', async () => {
        const c = builder('k');
        c.prompt('Bye');
        const f = setup({ lines: c.lines });
        const first = await window(f);
        const sink = recordedSink();
        await f.service.follow({ paneID: CHAT_PANE, thread: 'main', after: first['newer'] as string }, sink);
        f.store.dispatch({ type: 'pane-agent-event', paneID: CHAT_PANE, event: { type: 'sessionEnded', sessionID: CHAT_SESSION }, now: 1 });
        // The agent's last records still arrive during the grace.
        const start = c.lines.length;
        c.reply([{ type: 'text', text: 'Goodbye.' }]);
        f.append(c.lines.slice(start));
        await eventually(() => sink.events.length === 1, 3000, 'the last reply');
        expect(sink.events[0]).toMatchObject({ type: TRANSCRIPT_APPENDED_MESSAGE });
        await eventually(() => sink.events.length === 2, 3000, 'the reset');
        expect(sink.events[1]).toMatchObject({ type: TRANSCRIPT_RESET_MESSAGE, reason: 'gone' });
        expect(f.service.followers).toBe(0);
    });

    it('refuses a cursor of another file, a forged one, and one too far behind', async () => {
        const c = builder('l');
        c.prompt('Cursors');
        const f = setup({ lines: c.lines });
        const first = await window(f);
        const [identity, offset] = (first['newer'] as string).split('@') as [string, string];
        for (const [after, code] of [
            ['garbage', 'bad-cursor'],
            [`1:2:3@${offset}`, 'replaced'],
            [`${identity}@${Number(offset) + 5000}`, 'bad-cursor']
        ] as const) {
            const sink = recordedSink();
            expect(await f.service.follow({ paneID: CHAT_PANE, thread: 'main', after }, sink)).toBeNull();
            expect(sink.replies[0]).toMatchObject({ ok: false, code });
        }
        expect(f.service.followers).toBe(0);

        // More than one window's scan budget (16 MB) behind what the reader holds: take a window.
        const start = c.lines.length;
        for (let i = 0; i < 18; i += 1) c.noise('api-request-blob', 1024 * 1024);
        c.prompt('After the noise');
        c.reply([{ type: 'text', text: 'Still here.' }]);
        f.append(c.lines.slice(start));
        const sink = recordedSink();
        expect(await f.service.follow({ paneID: CHAT_PANE, thread: 'main', after: first['newer'] as string }, sink)).toBeNull();
        expect(sink.replies[0]).toMatchObject({ ok: false, code: 'stale' });
        expect(f.service.followers).toBe(0);
    });

    it('stops reading a file swapped for a symlink under it', async () => {
        const c = builder('m');
        c.prompt('Swap');
        const f = setup({ lines: c.lines });
        const first = await window(f);
        const sink = recordedSink();
        await f.service.follow({ paneID: CHAT_PANE, thread: 'main', after: first['newer'] as string }, sink);
        const elsewhere = join(f.h.outside, 'secret.jsonl');
        fs.writeFileSync(elsewhere, `${c.lines.join('\n')}\n${JSON.stringify({ type: 'user', message: { role: 'user', content: 'SECRET-FROM-ELSEWHERE' } })}\n`);
        fs.rmSync(f.path);
        fs.symlinkSync(elsewhere, f.path);
        await eventually(() => sink.events.length === 1, 3000, 'reset');
        expect(sink.events[0]).toMatchObject({ type: TRANSCRIPT_RESET_MESSAGE, reason: 'replaced' });
        expect(JSON.stringify(sink.events)).not.toContain('SECRET-FROM-ELSEWHERE');
    });
});

describe('transcript-item', () => {
    it("answers an item's whole output, input, diff and text", async () => {
        const c = builder('n');
        c.prompt('Everything');
        const run = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } }]);
        const output = outputLines(500, 'test');
        c.results([{ toolId: run.toolIds[0] as string, content: output, toolUseResult: claudeResults.bash(output) }]);
        const content = Array.from({ length: 900 }, (_, i) => `line ${i}`).join('\n');
        const write = c.reply([{ type: 'tool_use', name: 'Write', input: { file_path: '/work/app/big.md', content } }]);
        c.results([{ toolId: write.toolIds[0] as string, content: 'File created successfully.', toolUseResult: claudeResults.writeCreate('/work/app/big.md', content) }]);
        const prose = c.reply([{ type: 'text', text: 'p'.repeat(80 * 1024) }]);
        const f = setup({ lines: c.lines });
        await window(f);
        const ask = (id: string, part: 'output' | 'diff' | 'input' | 'text') => f.service.item({ paneID: CHAT_PANE, thread: 'main', itemID: id, part });

        const out = await ask(run.toolIds[0] as string, 'output');
        expect(out).toMatchObject({ ok: true, pane_id: CHAT_PANE, thread: 'main', item_id: run.toolIds[0], part: 'output', truncated: false });
        expect(String(out['text']).split('\n')).toHaveLength(500);
        expect(await ask(run.toolIds[0] as string, 'input')).toMatchObject({ ok: true, text: 'npm test' });
        const diff = await ask(write.toolIds[0] as string, 'diff');
        expect(diff).toMatchObject({ ok: true, part: 'diff', diff: { change: 'create', added: 900, more: false } });
        const text = await ask(`${prose.messageId}:0`, 'text');
        expect(String(text['text'])).toHaveLength(80 * 1024);
        expect(await ask(run.toolIds[0] as string, 'text')).toMatchObject({ ok: false, code: 'no-detail' });
        expect(await ask('toolu_nobody', 'output')).toMatchObject({ ok: false, code: 'unknown-item' });
    });

    it('finds an item it never sent by paging back (a daemon that restarted)', async () => {
        const c = builder('o');
        c.prompt('Early');
        const early = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'echo early' } }]);
        c.results([{ toolId: early.toolIds[0] as string, content: outputLines(40, 'early'), toolUseResult: claudeResults.bash(outputLines(40, 'early')) }]);
        c.turnDuration(1000, 1);
        for (let turn = 0; turn < 8; turn += 1) {
            c.prompt(`Later ${turn}`);
            c.reply([{ type: 'text', text: 'ok' }]);
            c.turnDuration(1000, 1);
        }
        const f = setup({ lines: c.lines });
        // A fresh service: its index has never seen this file.
        const fresh = createTranscriptService({ store: f.store, locator: f.locator, home: f.h.home, env: {}, profiles: () => [], watch: null });
        try {
            const reply = await fresh.item({ paneID: CHAT_PANE, thread: 'main', itemID: early.toolIds[0] as string, part: 'output' });
            expect(String(reply['text']).split('\n')).toHaveLength(40);
        } finally {
            fresh.dispose();
        }
    });

    it("cannot be asked about another file's items: the pane's file decides", async () => {
        const c = builder('p');
        c.prompt('Mine');
        const r = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'echo mine' } }]);
        c.results([{ toolId: r.toolIds[0] as string, content: 'mine', toolUseResult: claudeResults.bash('mine') }]);
        const f = setup({ lines: c.lines });
        await window(f);
        // The pane moves on to a new session whose file never named that item.
        const next = f.claudePath(CHAT_SESSION_2);
        fs.writeFileSync(next, `${JSON.stringify({ type: 'mode', sessionId: CHAT_SESSION_2 })}\n`);
        f.bind(CHAT_SESSION_2);
        f.hook(next, CHAT_SESSION_2);
        expect(await f.service.item({ paneID: CHAT_PANE, thread: 'main', itemID: r.toolIds[0] as string, part: 'output' })).toMatchObject({ ok: false, code: 'unknown-item' });
    });
});

describe('images', () => {
    async function firstPasted(f: ChatFixture): Promise<ImageRef> {
        const all = items(await window(f, { turns: 20 }));
        const prompt = all.find((item): item is PromptItem => item.kind === 'prompt' && item.images.length > 0);
        const ref = prompt?.images[0];
        if (ref === undefined) throw new Error('no pasted image');
        return ref;
    }

    it('serves a picture from inside the transcript by its ref, checked by its own magic number', async () => {
        const f = setup({ lines: claudeScenario().lines });
        const ref = await firstPasted(f);
        const image = await f.service.image(CHAT_PANE, 'main', ref.ref);
        expect(image).not.toBeNull();
        expect(image?.mediaType).toBe('image/png');
        expect(image?.bytes.equals(paddockPng(64, 40))).toBe(true);
        expect(image?.hash).toMatch(/^[0-9a-f]{64}$/);
        expect({ width: image?.width, height: image?.height }).toEqual({ width: 64, height: 40 });
    });

    it('refuses a forged ref: off a line start, past the end, onto text, outside the grammar', async () => {
        const f = setup({ lines: claudeScenario().lines });
        const ref = await firstPasted(f);
        const [offset, ...steps] = ref.ref.split('.');
        const size = fs.statSync(f.path).size;
        for (const forged of [
            `${Number(offset) + 1}.${steps.join('.')}`,
            `${size + 10}.${steps.join('.')}`,
            `${offset}.c99`,
            `${offset}.c1`,
            `${offset}.x0`,
            `${offset}`,
            '../../etc/passwd',
            `${offset}.c0.i0.i0.i0.i0`
        ]) {
            expect(await f.service.image(CHAT_PANE, 'main', forged), forged).toBeNull();
        }
        expect(await f.service.image('nope', 'main', ref.ref)).toBeNull();
    });

    it("never serves a picture a record only names by path (a Codex local image)", async () => {
        const x = new CodexRolloutBuilder({ seed: 'q', threadId: CHAT_CODEX_THREAD, ordinals: false });
        x.sessionMeta();
        x.taskStarted();
        const secret = '/etc/hosts.png';
        x.legacyUserMessage('Look', [], [secret]);
        const f = setup({ agent: 'codex', lines: x.lines });
        const prompt = items(await window(f)).find((item): item is PromptItem => item.kind === 'prompt');
        expect(prompt?.images[0]?.ref).toBeDefined();
        expect(await f.service.image(CHAT_PANE, 'main', prompt?.images[0]?.ref as string)).toBeNull();
    });

    it("serves a Codex photo pasted as a file from the model's copy of the prompt, never from the file", async () => {
        const x = new CodexRolloutBuilder({ seed: 'q', threadId: CHAT_CODEX_THREAD });
        x.sessionMeta();
        x.taskStarted();
        // The file does not exist: only the bytes Codex wrote into the transcript can be served.
        x.userMessage('Which paddock?', { pasted: [{ path: '/nowhere/phone-0001.jpg', png: paddockPng(48, 30) }] });
        const f = setup({ agent: 'codex', lines: x.lines });
        const prompt = items(await window(f)).find((item): item is PromptItem => item.kind === 'prompt');
        const ref = prompt?.images[0]?.ref as string;
        expect(ref).toMatch(/^\d+\.c1$/);
        const image = await f.service.image(CHAT_PANE, 'main', ref);
        expect(image?.mediaType).toBe('image/png');
        expect(image?.bytes.equals(paddockPng(48, 30))).toBe(true);
        expect({ width: image?.width, height: image?.height }).toEqual({ width: 48, height: 30 });
    });
});

describe('subagent threads', () => {
    it("reads a Claude subagent's file beside the session, by its id only", async () => {
        const f = setup({ lines: claudeScenario().lines });
        const folder = join(f.h.home, '.claude', 'projects', '-work-app', CHAT_SESSION, 'subagents');
        fs.mkdirSync(folder, { recursive: true });
        const sub = new ClaudeTranscriptBuilder({ seed: 's', sessionId: CHAT_SESSION, agentId: 'a1b2c3d4' });
        sub.prompt('Explore the rotation code');
        sub.reply([{ type: 'text', text: 'Rotation lives in src/rotation.js.' }]);
        fs.writeFileSync(join(folder, 'agent-a1b2c3d4.jsonl'), `${sub.lines.join('\n')}\n`);
        const reply = await window(f, { thread: 'a1b2c3d4' });
        expect(reply).toMatchObject({ ok: true, thread: 'a1b2c3d4' });
        expect(items(reply).some((item) => item.kind === 'agent-text' && item.markdown.includes('rotation.js'))).toBe(true);

        // Not a file of this agent, a link out of the folder, or no file at all: no transcript.
        const other = new ClaudeTranscriptBuilder({ seed: 't', sessionId: CHAT_SESSION, agentId: 'zzzz' });
        other.prompt('Someone else');
        fs.writeFileSync(join(folder, 'agent-b2.jsonl'), `${other.lines.join('\n')}\n`);
        fs.writeFileSync(join(f.h.outside, 'agent-c3.jsonl'), `${sub.lines.join('\n')}\n`);
        fs.symlinkSync(join(f.h.outside, 'agent-c3.jsonl'), join(folder, 'agent-c3.jsonl'));
        for (const thread of ['b2', 'c3', 'missing']) {
            expect(await window(f, { thread }), thread).toMatchObject({ ok: false, code: 'no-transcript' });
        }
    });

    it("reads a RUNNING Claude subagent by its parent's Agent call id, through its .meta.json (T8)", async () => {
        const f = setup({ lines: claudeScenario().lines });
        const folder = join(f.h.home, '.claude', 'projects', '-work-app', CHAT_SESSION, 'subagents');
        fs.mkdirSync(folder, { recursive: true });
        const sub = new ClaudeTranscriptBuilder({ seed: 's', sessionId: CHAT_SESSION, agentId: 'e5f6a7b8' });
        sub.prompt('Explore the fences');
        sub.reply([{ type: 'text', text: 'The north fence is loose.' }]);
        fs.writeFileSync(join(folder, 'agent-e5f6a7b8.jsonl'), `${sub.lines.join('\n')}\n`);
        fs.writeFileSync(join(folder, 'agent-e5f6a7b8.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Explore the fences', toolUseId: 'toolu_01Fence', spawnDepth: 1 }));
        // A meta file naming another call, one that is not JSON, and one far too big are passed over.
        fs.writeFileSync(join(folder, 'agent-f0.meta.json'), JSON.stringify({ toolUseId: 'toolu_01Other' }));
        fs.writeFileSync(join(folder, 'agent-f1.meta.json'), '{not json');
        fs.writeFileSync(join(folder, 'agent-f2.meta.json'), JSON.stringify({ toolUseId: 'toolu_01Big', pad: 'x'.repeat(70 * 1024) }));
        const reply = await window(f, { thread: 'toolu_01Fence' });
        expect(reply).toMatchObject({ ok: true, thread: 'toolu_01Fence' });
        expect(items(reply).some((item) => item.kind === 'agent-text' && item.markdown.includes('north fence'))).toBe(true);
        // A call no meta file names, a meta naming an agent with no file, and a meta too big: none.
        for (const thread of ['toolu_01Nobody', 'toolu_01Other', 'toolu_01Big']) {
            expect(await window(f, { thread }), thread).toMatchObject({ ok: false, code: 'no-transcript' });
        }
        // A meta file in ANOTHER session's folder never answers for this one.
        const elsewhere = join(f.h.home, '.claude', 'projects', '-work-app', 'another-session', 'subagents');
        fs.mkdirSync(elsewhere, { recursive: true });
        fs.writeFileSync(join(elsewhere, 'agent-e5f6a7b8.meta.json'), JSON.stringify({ toolUseId: 'toolu_01Elsewhere' }));
        expect(await window(f, { thread: 'toolu_01Elsewhere' })).toMatchObject({ ok: false, code: 'no-transcript' });
    });

    it('reads a Codex subagent rollout only when it names this session as its root', async () => {
        const main = new CodexRolloutBuilder({ seed: 'u', threadId: CHAT_CODEX_THREAD });
        main.sessionMeta();
        main.taskStarted();
        main.userMessage('Spawn a helper');
        const f = setup({ agent: 'codex', lines: main.lines });
        const child = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a77';
        const stranger = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a88';
        const meta = (id: string, root: string): string =>
            JSON.stringify({ timestamp: '2026-12-05T08:00:00.000Z', type: 'session_meta', payload: { id, session_id: root, parent_thread_id: root, cwd: '/work/app', source: { subagent: 'thread_spawn' } } });
        const write = (id: string, root: string): void => {
            const path = f.h.codex(id);
            const body = new CodexRolloutBuilder({ seed: 'v', threadId: id });
            body.taskStarted();
            body.agentMessage('Helper reporting.');
            fs.writeFileSync(path, `${[meta(id, root), ...body.lines].join('\n')}\n`);
        };
        write(child, CHAT_CODEX_THREAD);
        write(stranger, '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a99');
        expect(await window(f, { thread: child })).toMatchObject({ ok: true, agent: 'codex' });
        expect(await window(f, { thread: stranger })).toMatchObject({ ok: false, code: 'no-transcript' });

        // An older child (T8's survey) names its parent only under `source.subagent.thread_spawn`.
        const older = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a66';
        const olderStranger = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a55';
        const writeOlder = (id: string, parent: string): void => {
            const head = JSON.stringify({ timestamp: '2026-12-05T08:00:00.000Z', type: 'session_meta', payload: { id, cwd: '/work/app', source: { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1 } } } } });
            const body = new CodexRolloutBuilder({ seed: 'o', threadId: id, ordinals: false });
            body.taskStarted();
            body.legacyAgentMessage('Older helper reporting.');
            fs.writeFileSync(f.h.codex(id), `${[head, ...body.lines].join('\n')}\n`);
        };
        writeOlder(older, CHAT_CODEX_THREAD);
        writeOlder(olderStranger, '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a99');
        const read = await window(f, { thread: older });
        expect(read).toMatchObject({ ok: true, agent: 'codex' });
        expect(items(read).some((item) => item.kind === 'agent-text' && item.markdown === 'Older helper reporting.')).toBe(true);
        expect(await window(f, { thread: olderStranger })).toMatchObject({ ok: false, code: 'no-transcript' });
    });
});
