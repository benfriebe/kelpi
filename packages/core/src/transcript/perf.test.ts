/**
 * The performance gate of CHAT-VIEW.md §6 T1: the last window of a 150 MB synthetic
 * transcript in under 200 ms.
 *
 * The files are generated in a temp folder at test time and deleted after; nothing large is
 * ever committed. Generating them takes a few seconds, so the suite can be skipped with
 * `KELPI_SKIP_TRANSCRIPT_PERF=1` on a runner that cannot spare the disk. The timing is the best
 * of five reads after a warm-up read, because the gate is about the reader's work, not about
 * the first touch of a cold page cache; the numbers are printed so a regression is visible
 * even when it stays under the line.
 */

import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { readTranscriptWindow } from './file.js';
import { writeLargeClaudeTranscript, writeLargeCodexTranscript } from './fixtures.js';
import type { TranscriptAgent } from './types.js';

const SKIP = process.env.KELPI_SKIP_TRANSCRIPT_PERF === '1';
const SIZE = 150 * 1024 * 1024;
const GATE_MS = 200;

let dir = '';

beforeAll(async () => {
    if (!SKIP) dir = await mkdtemp(join(tmpdir(), 'kelpi-transcript-perf-'));
});

afterAll(async () => {
    if (dir !== '') await rm(dir, { recursive: true, force: true });
});

async function bestWindowMs(path: string, agent: TranscriptAgent): Promise<{ ms: number; items: number; scanned: number }> {
    let best = Number.POSITIVE_INFINITY;
    let items = 0;
    let scanned = 0;
    for (let run = 0; run < 6; run += 1) {
        const started = performance.now();
        const read = await readTranscriptWindow(path, agent);
        const ms = performance.now() - started;
        if (!read.ok) throw new Error('window refused');
        items = read.window.items.length;
        scanned = read.scanned;
        if (run > 0) best = Math.min(best, ms);
    }
    return { ms: best, items, scanned };
}

describe.skipIf(SKIP)('the 150 MB gate', () => {
    it('reads the last window of a 150 MB Claude transcript in under 200 ms', { timeout: 120_000 }, async () => {
        const path = join(dir, 'claude-150.jsonl');
        const written = await writeLargeClaudeTranscript(path, SIZE);
        expect((await stat(path)).size).toBeGreaterThanOrEqual(SIZE);
        const { ms, items, scanned } = await bestWindowMs(path, 'claude');
        console.log(`claude 150 MB (${written.turns} turns): last window ${ms.toFixed(1)} ms, ${items} items, ${(scanned / 1024 / 1024).toFixed(1)} MB scanned`);
        expect(items).toBeGreaterThan(5);
        expect(ms).toBeLessThan(GATE_MS);
    });

    it('reads the last window of a 150 MB Codex rollout in under 200 ms', { timeout: 120_000 }, async () => {
        const path = join(dir, 'codex-150.jsonl');
        const written = await writeLargeCodexTranscript(path, SIZE);
        const { ms, items, scanned } = await bestWindowMs(path, 'codex');
        console.log(`codex 150 MB (${written.turns} turns): last window ${ms.toFixed(1)} ms, ${items} items, ${(scanned / 1024 / 1024).toFixed(1)} MB scanned`);
        expect(items).toBeGreaterThan(5);
        expect(ms).toBeLessThan(GATE_MS);
    });

    it('bounds the worst case: one 150 MB turn, entered at the scan budget', { timeout: 120_000 }, async () => {
        const path = join(dir, 'claude-one-turn.jsonl');
        await writeLargeClaudeTranscript(path, SIZE, { singleTurn: true });
        const { ms, items, scanned } = await bestWindowMs(path, 'claude');
        console.log(`claude 150 MB single turn: last window ${ms.toFixed(1)} ms, ${items} items, ${(scanned / 1024 / 1024).toFixed(1)} MB scanned (budget plus the turn-id search)`);
        expect(items).toBeGreaterThan(5);
        // Not part of the gate: this one walks the whole file back to find the turn's id.
        expect(ms).toBeLessThan(2000);
    });
});
