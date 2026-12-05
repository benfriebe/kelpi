/**
 * `itemDetail` (CHAT-VIEW.md §3.2 `transcript-item`, C3): the whole of what a window caps, read
 * again from the lines that built the item, for both agents. The window and the detail must
 * agree on which item they mean, so every case reduces a synthetic transcript, takes the item
 * the reducer built and the records behind it (`sourcesOf`), and asks for its parts.
 */

import { describe, expect, it } from 'vitest';

import { detailSubject, itemDetail, type DetailPart, type ItemDetail } from './detail.js';
import { ClaudeTranscriptBuilder, CodexRolloutBuilder, GRAZING_APPLY_PATCH, GRAZING_PATCH_CHANGES, ORIGINAL_FILE_MARKER, claudeResults, outputLines } from './fixtures.js';
import { TRANSCRIPT_LIMITS } from './limits.js';
import { offsetsOf, reduce } from './test-helpers.js';
import type { ChatItem, TranscriptAgent } from './types.js';

function detailOf(agent: TranscriptAgent, lines: readonly string[], id: string, part: DetailPart): { item: ChatItem; detail: ItemDetail | null } {
    const reducer = reduce(agent, lines);
    const item = reducer.items().find((candidate) => candidate.id === id);
    if (item === undefined) throw new Error(`no item ${id}`);
    const offsets = offsetsOf(lines);
    const records = reducer.sourcesOf(id).map((offset) => ({ offset, record: JSON.parse(lines[offsets.indexOf(offset)] as string) as unknown }));
    return { item, detail: itemDetail(agent, detailSubject(item), records, part) };
}

const text = (detail: ItemDetail | null): string => (detail !== null && 'text' in detail ? detail.text : '');

describe('Claude Code', () => {
    it('a Bash call: its whole command as input and its whole output, past the 12-line preview', () => {
        const c = new ClaudeTranscriptBuilder({ seed: 'd' });
        c.prompt('Run the tests');
        const command = `cd /work && ${'npm test -- --reporter dot '.repeat(120)}`;
        const r = c.reply([{ type: 'tool_use', name: 'Bash', input: { command, description: 'Run the tests' } }]);
        const output = `\u001b[32m${outputLines(300, 'test')}\u001b[0m`;
        c.results([{ toolId: r.toolIds[0] as string, content: output, toolUseResult: claudeResults.bash(output, 'one warning') }]);

        const input = detailOf('claude', c.lines, r.toolIds[0] as string, 'input');
        expect(input.item.kind === 'tool' && input.item.command?.length).toBeLessThan(command.length);
        expect(input.detail).toEqual({ text: command, truncated: false });

        const out = detailOf('claude', c.lines, r.toolIds[0] as string, 'output');
        expect(out.item.kind === 'tool' && out.item.output?.more).toBe(true);
        expect(text(out.detail).split('\n')).toHaveLength(301);
        expect(text(out.detail)).toContain('one warning');
        expect(text(out.detail)).not.toContain('\u001b');
    });

    it('output over 256 KB is cut and says so', () => {
        const c = new ClaudeTranscriptBuilder({ seed: 'e' });
        c.prompt('Dump it');
        const r = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'cat big.log' } }]);
        const big = 'x'.repeat(300 * 1024);
        c.results([{ toolId: r.toolIds[0] as string, content: big, toolUseResult: claudeResults.bash(big) }]);
        const { detail } = detailOf('claude', c.lines, r.toolIds[0] as string, 'output');
        expect(detail).toMatchObject({ truncated: true });
        expect(Buffer.byteLength(text(detail))).toBe(TRANSCRIPT_LIMITS.detailBytes);
    });

    it("an Edit's whole diff from structuredPatch, past the window's 400 lines, and never the original file", () => {
        const c = new ClaudeTranscriptBuilder({ seed: 'f' });
        c.prompt('Rewrite it');
        const hunk = { oldStart: 1, oldLines: 600, newStart: 1, newLines: 600, lines: Array.from({ length: 1200 }, (_, i) => (i % 2 === 0 ? `-old ${i}` : `+new ${i}`)) };
        const r = c.reply([{ type: 'tool_use', name: 'Edit', input: { file_path: '/work/app/src/a.js', old_string: 'a', new_string: 'b' } }]);
        c.results([{ toolId: r.toolIds[0] as string, content: 'The file has been updated.', toolUseResult: claudeResults.edit('/work/app/src/a.js', 'a', 'b', [hunk]) }]);
        const { item, detail } = detailOf('claude', c.lines, r.toolIds[0] as string, 'diff');
        expect(item.kind === 'tool' && item.diff?.more).toBe(true);
        expect(detail !== null && 'diff' in detail).toBe(true);
        if (detail === null || !('diff' in detail)) return;
        expect(detail.diff.more).toBe(false);
        expect(detail.diff.hunks[0]?.lines).toHaveLength(1200);
        expect(detail.diff).toMatchObject({ path: '/work/app/src/a.js', change: 'edit', added: 600, removed: 600 });
        for (const part of ['diff', 'output', 'input'] as const) {
            expect(JSON.stringify(detailOf('claude', c.lines, r.toolIds[0] as string, part).detail)).not.toContain(ORIGINAL_FILE_MARKER);
        }
    });

    it('caps a diff at 5,000 lines with more', () => {
        const c = new ClaudeTranscriptBuilder({ seed: 'g' });
        c.prompt('Write a lot');
        const content = Array.from({ length: 6000 }, (_, i) => `line ${i}`).join('\n');
        const r = c.reply([{ type: 'tool_use', name: 'Write', input: { file_path: '/work/app/big.txt', content } }]);
        c.results([{ toolId: r.toolIds[0] as string, content: 'File created successfully.', toolUseResult: claudeResults.writeCreate('/work/app/big.txt', content) }]);
        const { detail } = detailOf('claude', c.lines, r.toolIds[0] as string, 'diff');
        expect(detail !== null && 'diff' in detail && detail.diff.more).toBe(true);
        if (detail === null || !('diff' in detail)) return;
        expect(detail.diff.hunks.reduce((n, h) => n + h.lines.length, 0)).toBe(TRANSCRIPT_LIMITS.detailDiffLines);
        expect(detail.diff.change).toBe('create');
    });

    it('an Edit still waiting has its diff from the call strings', () => {
        const c = new ClaudeTranscriptBuilder({ seed: 'h' });
        c.prompt('Change it');
        const r = c.reply([{ type: 'tool_use', name: 'Edit', input: { file_path: '/work/app/a.js', old_string: 'one\ntwo', new_string: 'three' } }]);
        const { detail } = detailOf('claude', c.lines, r.toolIds[0] as string, 'diff');
        expect(detail !== null && 'diff' in detail && detail.diff.hunks[0]?.lines).toEqual(['-one', '-two', '+three']);
    });

    it("a reply's whole text over 64 KB, its blocks merged as the window merged them", () => {
        const c = new ClaudeTranscriptBuilder({ seed: 'i' });
        c.prompt('Explain everything');
        const first = 'a'.repeat(40 * 1024);
        const second = 'b'.repeat(40 * 1024);
        const r = c.reply([
            { type: 'text', text: first },
            { type: 'text', text: second }
        ]);
        const id = `${r.messageId}:0`;
        const { item, detail } = detailOf('claude', c.lines, id, 'text');
        expect(item.kind === 'agent-text' && item.more).toBe(true);
        expect(detail).toEqual({ text: `${first}\n\n${second}`, truncated: false });
    });

    it('thinking, a compaction summary and a `!` line', () => {
        const c = new ClaudeTranscriptBuilder({ seed: 'j' });
        c.prompt('Think');
        const r = c.reply([{ type: 'thinking', text: 'Long thought.', durationMs: 2000 }]);
        c.turnDuration(3000, 2);
        const { boundary } = c.compaction('Summary: everything so far.');
        c.bang('ls data', 'paddocks.csv\nrotation.csv', 'a warning');
        expect(text(detailOf('claude', c.lines, `${r.messageId}:0`, 'text').detail)).toBe('Long thought.');
        expect(text(detailOf('claude', c.lines, boundary, 'text').detail)).toBe('Summary: everything so far.');
        const bang = reduce('claude', c.lines).items().find((item) => item.kind === 'tool' && item.name === '!');
        expect(bang).toBeDefined();
        expect(text(detailOf('claude', c.lines, bang?.id as string, 'output').detail)).toBe('paddocks.csv\nrotation.csv\na warning');
        expect(text(detailOf('claude', c.lines, bang?.id as string, 'input').detail)).toBe('ls data');
    });

    it('a part an item does not have is null', () => {
        const c = new ClaudeTranscriptBuilder({ seed: 'k' });
        const prompt = c.prompt('Hello');
        const r = c.reply([{ type: 'tool_use', name: 'Read', input: { file_path: '/work/app/a.js' } }]);
        c.results([{ toolId: r.toolIds[0] as string, content: 'one\ntwo', toolUseResult: claudeResults.readText('/work/app/a.js', 1, 2, 2) }]);
        expect(detailOf('claude', c.lines, r.toolIds[0] as string, 'diff').detail).toBeNull();
        expect(detailOf('claude', c.lines, r.toolIds[0] as string, 'text').detail).toBeNull();
        expect(detailOf('claude', c.lines, prompt, 'output').detail).toBeNull();
        expect(detailOf('claude', c.lines, prompt, 'text').detail).toBeNull();
    });
});

describe('Codex', () => {
    it("a command's whole output and its command line", () => {
        const x = new CodexRolloutBuilder({ seed: 'p' });
        x.sessionMeta();
        x.taskStarted();
        x.userMessage('Test');
        const run = x.exec([{ cmd: 'npm test', output: outputLines(200, 'test'), exitCode: 1 }]);
        const id = run.commandIds[0] as string;
        expect(text(detailOf('codex', x.lines, id, 'output').detail).split('\n')).toHaveLength(200);
        expect(text(detailOf('codex', x.lines, id, 'input').detail)).toBe('npm test');
    });

    it("an older shell call's output and arguments", () => {
        const x = new CodexRolloutBuilder({ seed: 'q', ordinals: false });
        x.sessionMeta();
        x.taskStarted();
        x.legacyUserMessage('List');
        const callId = x.legacyShell('ls -la', outputLines(40, 'file'));
        expect(text(detailOf('codex', x.lines, callId, 'output').detail).split('\n')).toHaveLength(40);
        expect(text(detailOf('codex', x.lines, callId, 'input').detail)).toBe('ls -la');
    });

    it('each file of a FileChange by its own item id', () => {
        const x = new CodexRolloutBuilder({ seed: 'r' });
        x.sessionMeta();
        x.taskStarted();
        x.userMessage('Change two files');
        const id = x.fileChange({
            '/work/app/docs/new.md': { type: 'add', content: '# New\n\nText.\n' },
            '/work/app/src/a.js': { type: 'update', unified_diff: '@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n', move_path: null }
        });
        const first = detailOf('codex', x.lines, id, 'diff').detail;
        const second = detailOf('codex', x.lines, `${id}:1`, 'diff').detail;
        expect(first !== null && 'diff' in first && first.diff).toMatchObject({ path: '/work/app/docs/new.md', change: 'create', added: 3 });
        expect(second !== null && 'diff' in second && second.diff).toMatchObject({ path: '/work/app/src/a.js', change: 'edit', added: 1, removed: 1 });
    });

    it('an apply_patch call, a reply and a reasoning summary', () => {
        const x = new CodexRolloutBuilder({ seed: 's', ordinals: false });
        x.sessionMeta();
        x.taskStarted();
        x.legacyUserMessage('Patch it');
        const patch = '*** Begin Patch\n*** Update File: src/grazing.js\n@@\n-  return paddock.feed;\n+  return { feed: paddock.feed };\n*** End Patch';
        const callId = x.legacyApplyPatch(patch);
        const diff = detailOf('codex', x.lines, callId, 'diff').detail;
        expect(diff !== null && 'diff' in diff && diff.diff.hunks[0]?.lines).toEqual(['-  return paddock.feed;', '+  return { feed: paddock.feed };']);

        const y = new CodexRolloutBuilder({ seed: 't' });
        y.sessionMeta();
        y.taskStarted();
        y.userMessage('Explain');
        const reasoning = y.reasoning(['First idea.', 'Second idea.']);
        const reply = y.agentMessage('c'.repeat(70 * 1024));
        expect(text(detailOf('codex', y.lines, reasoning, 'text').detail)).toBe('First idea.\n\nSecond idea.');
        expect(text(detailOf('codex', y.lines, reply, 'text').detail)).toHaveLength(70 * 1024);
    });

    it("an older reply's whole text, though its id is an offset (T8)", () => {
        const x = new CodexRolloutBuilder({ seed: 'w', ordinals: false });
        x.sessionMeta();
        x.taskStarted();
        x.legacyUserMessage('Explain the rotation');
        x.legacyAgentMessage('r'.repeat(70 * 1024), { phase: 'final_answer' });
        const reply = reduce('codex', x.lines)
            .items()
            .find((item) => item.kind === 'agent-text');
        expect(reply?.id.startsWith('@')).toBe(true);
        expect(text(detailOf('codex', x.lines, reply?.id as string, 'text').detail)).toHaveLength(70 * 1024);
    });

    it("an older patch's diff for each file is the file's own, whatever order the end event keeps them in (T8)", () => {
        const x = new CodexRolloutBuilder({ seed: 'z', ordinals: false });
        x.sessionMeta();
        x.taskStarted();
        x.legacyUserMessage('Label the paddocks');
        x.legacyApplyPatchEnd(GRAZING_APPLY_PATCH, GRAZING_PATCH_CHANGES);
        const rows = reduce('codex', x.lines)
            .items()
            .filter((item): item is Extract<ChatItem, { kind: 'tool' }> => item.kind === 'tool' && item.diff !== undefined);
        expect(rows.length).toBeGreaterThan(1);
        for (const row of rows) {
            const detail = detailOf('codex', x.lines, row.id, 'diff').detail;
            expect(detail !== null && 'diff' in detail ? detail.diff.path : null, row.id).toBe(row.diff?.path);
            expect(detail !== null && 'diff' in detail ? detail.diff.added : null, row.id).toBe(row.diff?.added);
        }
    });
});
