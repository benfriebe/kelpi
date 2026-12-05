/**
 * The small pieces under the adapters: the prefix classifier, the folded summaries (§2.2),
 * output previews (C3), diffs, image refs and headers, cursors and text helpers.
 */

import { describe, expect, it } from 'vitest';

import { classifyClaudeLine, classifyCodexLine, claudeMessageId } from './classify.js';
import { decodeCursor, encodeCursor, fileIdentity } from './cursor.js';
import { diffFromContent, diffFromStructuredPatch, diffFromUnified, diffsFromApplyPatch } from './diff.js';
import { testTally } from './facts.js';
import { ClaudeTranscriptBuilder, CodexRolloutBuilder, claudeScenario, codexScenario, paddockPng } from './fixtures.js';
import {
    base64ByteLength,
    decodeBase64Prefix,
    formatImageRef,
    imageRefFromBase64,
    imageRefFromDataUrl,
    locateImage,
    parseDataUrl,
    parseImageRef,
    sniffImage
} from './images.js';
import { TRANSCRIPT_LIMITS } from './limits.js';
import { outputPreview } from './preview.js';
import { codexToolKind, claudeToolKind, mcpLabel, shellDisplay, toolSummary, urlHost } from './summary.js';
import { capUtf8, displayPath, resolvePath, viewerFor } from './text.js';

describe('the prefix classifier', () => {
    const prefix = (line: string): string => line.slice(0, TRANSCRIPT_LIMITS.prefixBytes);

    it('agrees with the parsed type of every line of the Claude scenario', () => {
        for (const line of claudeScenario().lines) {
            const record = JSON.parse(line) as { type: string; message?: { content?: unknown }; attachment?: { type: string } };
            const kind = classifyClaudeLine(prefix(line));
            switch (record.type) {
                case 'assistant':
                    expect(kind).toBe('assistant');
                    break;
                case 'user': {
                    const content = record.message?.content;
                    const isResult = Array.isArray(content) && content.some((b: { type?: string }) => b.type === 'tool_result');
                    expect(kind).toBe(isResult ? 'tool-result' : 'user');
                    break;
                }
                case 'system':
                    expect(kind).toBe('system');
                    break;
                case 'attachment':
                    expect(kind).toBe(['queued_command', 'edited_text_file'].includes(record.attachment?.type ?? '') ? 'attachment' : 'noise');
                    break;
                case 'queue-operation':
                    expect(kind).toBe('queue');
                    break;
                case 'ai-title':
                    expect(kind).toBe('title');
                    break;
                default:
                    expect(kind).toBe('noise');
            }
        }
    });

    it('agrees with the parsed type of every line of the Codex scenario', () => {
        for (const line of codexScenario().lines) {
            const record = JSON.parse(line) as { type: string; payload: { type?: string } };
            const kind = classifyCodexLine(prefix(line));
            if (record.type === 'event_msg' && record.payload.type === 'task_started') expect(kind).toBe('turn-start');
            else if (record.type === 'event_msg' && record.payload.type === 'item_completed') expect(kind).toBe('item');
            else if (record.type === 'event_msg' && record.payload.type === 'token_count') expect(kind).toBe('noise');
            else if (record.type === 'compacted') expect(kind).toBe('compacted');
            else if (['token_usage_record', 'world_state'].includes(record.type)) expect(kind).toBe('noise');
            else expect(kind).not.toBe('noise');
        }
    });

    it('ignores markers inside strings and nested objects', () => {
        // A prompt that quotes record JSON: the quotes are escaped, so nothing matches.
        const c = new ClaudeTranscriptBuilder();
        c.prompt('Why is {"type":"assistant"} and "attachment":{"type":"file"} here?');
        expect(classifyClaudeLine(prefix(c.lines[0] as string))).toBe('user');
        // A tool input object holding a "type":"user" pair sits after "message":{.
        c.reply([{ type: 'tool_use', name: 'X', input: { type: 'user', role: 'user' } }]);
        expect(classifyClaudeLine(prefix(c.lines[1] as string))).toBe('assistant');
    });

    it('reads the message id of an assistant record from its prefix', () => {
        const c = new ClaudeTranscriptBuilder();
        const r = c.reply([{ type: 'text', text: 'Hi' }]);
        expect(claudeMessageId(prefix(c.lines[0] as string))).toBe(r.messageId);
    });

    it('calls unknown shapes unknown, never noise', () => {
        expect(classifyClaudeLine('{"brandNew":1}')).toBe('unknown');
        expect(classifyCodexLine('{"id":"x","instructions":"y"}')).toBe('unknown');
        expect(classifyCodexLine('{"timestamp":"t","type":"event_msg","payload":{"type":"shiny_new"}}')).toBe('event');
    });

    it('sorts the noise and the large lines without parsing them', () => {
        const c = new ClaudeTranscriptBuilder();
        c.noise('api-request-blob', 10);
        c.noise('data-flow-records', 10);
        c.noiseAttachment('prompt_snapshot', 10);
        expect(c.lines.map((line) => classifyClaudeLine(prefix(line)))).toEqual(['noise', 'noise', 'noise']);
        const x = new CodexRolloutBuilder();
        x.compaction('s', 1024);
        expect(classifyCodexLine(prefix(x.lines[0] as string))).toBe('compacted');
    });
});

describe('folded summaries (§2.2)', () => {
    it('words each kind done and running', () => {
        const rows: [Parameters<typeof toolSummary>[0], string, string][] = [
            [{ tool: 'read', name: 'Read', subject: 'grazing.js' }, 'Read grazing.js', 'Reading grazing.js'],
            [{ tool: 'image-view', name: 'view_image', subject: 'map.png' }, 'Read map.png', 'Reading map.png'],
            [{ tool: 'write', name: 'Write', subject: 'rotation.md', created: true }, 'Created rotation.md', 'Writing rotation.md'],
            [{ tool: 'write', name: 'Write', subject: 'rotation.md' }, 'Wrote rotation.md', 'Writing rotation.md'],
            [{ tool: 'edit', name: 'Edit', subject: 'grazing.js' }, 'Edited grazing.js', 'Editing grazing.js'],
            [{ tool: 'shell', name: 'Bash', command: 'npm test' }, 'Ran npm test', 'Running npm test'],
            [{ tool: 'shell', name: 'Bash', command: 'npm test', description: 'Run the grazing tests' }, 'Run the grazing tests', 'Run the grazing tests'],
            [{ tool: 'search', name: 'Grep', query: 'feedOnOffer' }, 'Searched for "feedOnOffer"', 'Searching for "feedOnOffer"'],
            [{ tool: 'search', name: 'Grep' }, 'Searched', 'Searching…'],
            [{ tool: 'fetch', name: 'WebFetch', url: 'https://nodejs.org/en/docs' }, 'Fetched nodejs.org', 'Fetching nodejs.org'],
            [{ tool: 'agent', name: 'Agent', description: 'Explore the rotation code' }, 'Agent: Explore the rotation code', 'Agent working: Explore the rotation code'],
            [{ tool: 'question', name: 'AskUserQuestion', questions: 2 }, 'Asked you 2 questions', 'Asking you…'],
            [{ tool: 'mcp', name: 'mcp__github__create_issue' }, 'Used github: create issue', 'Using github: create issue'],
            [{ tool: 'other', name: 'TaskStop' }, 'Used TaskStop', 'Using TaskStop']
        ];
        for (const [facts, done, running] of rows) {
            expect(toolSummary(facts, false)).toBe(done);
            expect(toolSummary(facts, true)).toBe(running);
        }
    });

    it('shows a shell command without its cd prefixes, capped at 60 characters', () => {
        expect(shellDisplay('cd /Users/drover/paddock-map && npm test')).toBe('npm test');
        expect(shellDisplay("cd 'a b' ; cd c && node --test")).toBe('node --test');
        expect(shellDisplay(`echo ${'x'.repeat(100)}`)).toHaveLength(60);
        expect(shellDisplay('npm\n  test')).toBe('npm test');
    });

    it('maps tool names to kinds', () => {
        expect(['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob', 'WebFetch', 'Agent', 'AskUserQuestion', 'mcp__a__b', 'Skill'].map(claudeToolKind)).toEqual([
            'read',
            'write',
            'edit',
            'shell',
            'search',
            'search',
            'fetch',
            'agent',
            'question',
            'mcp',
            'other'
        ]);
        expect(['exec_command', 'shell', 'apply_patch', 'spawn_agent', 'request_user_input', 'sleep'].map(codexToolKind)).toEqual(['shell', 'shell', 'edit', 'agent', 'question', 'other']);
        expect(mcpLabel('mcp__paddock-maps__read_page')).toBe('paddock-maps: read page');
        expect(urlHost('not a url')).toBe('not a url');
    });
});

describe('output previews (C3)', () => {
    it('keeps the first 12 lines and the last 4, and says when there is more', () => {
        const text = Array.from({ length: 240 }, (_, i) => `line ${i + 1}`).join('\n');
        const preview = outputPreview(`${text}\n`, 1);
        expect(preview.head.split('\n')).toEqual(Array.from({ length: 12 }, (_, i) => `line ${i + 1}`));
        expect(preview.tail).toBe('line 237\nline 238\nline 239\nline 240');
        expect(preview).toMatchObject({ lines: 240, exitCode: 1, more: true });
    });

    it('has no tail or more for short output, and handles empty output', () => {
        expect(outputPreview('a\nb', 0)).toEqual({ head: 'a\nb', tail: null, lines: 2, exitCode: 0, more: false });
        expect(outputPreview('', null)).toEqual({ head: '', tail: null, lines: 0, exitCode: null, more: false });
        const fourteen = Array.from({ length: 14 }, (_, i) => String(i + 1)).join('\n');
        expect(outputPreview(fourteen, null)).toMatchObject({ tail: '13\n14', more: false });
    });

    it('caps the head at 2 KB and strips colour codes', () => {
        const preview = outputPreview(`\x1b[31mred\x1b[0m\n${'y'.repeat(10_000)}`, null);
        expect(preview.head.startsWith('red\n')).toBe(true);
        expect(Buffer.byteLength(preview.head)).toBeLessThanOrEqual(2048);
        expect(preview.more).toBe(true);
    });
});

describe('test tallies', () => {
    it('reads the summary line of the common runners', () => {
        const rows: [string, { passed: number; failed: number; skipped: number } | null][] = [
            ['TAP version 13\nok 1 - a\n# tests 3\n# pass 2\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 1\n', { passed: 2, failed: 1, skipped: 1 }],
            [' Test Files  1 failed | 3 passed (4)\n      Tests  2 failed | 40 passed | 1 skipped (43)\n   Duration  1.2s', { passed: 40, failed: 2, skipped: 1 }],
            ['Test Suites: 1 failed, 2 passed, 3 total\nTests:       1 failed, 9 passed, 10 total\nSnapshots:   0 total\nTime:        2 s', { passed: 9, failed: 1, skipped: 0 }],
            ['....F\n=========== 4 passed, 1 failed, 2 skipped in 0.31s ===========', { passed: 4, failed: 1, skipped: 2 }],
            ['running 5 tests\ntest result: FAILED. 4 passed; 1 failed; 0 ignored; 0 measured', { passed: 4, failed: 1, skipped: 0 }],
            ['  paddocks\n    ✓ labels\n\n  6 passing (12ms)\n  1 failing\n  2 pending\n', { passed: 6, failed: 1, skipped: 2 }],
            ['\x1b[32m  Tests  \x1b[1m5 passed\x1b[22m (5)\x1b[39m', { passed: 5, failed: 0, skipped: 0 }],
            ['built in 2s\nwrote dist/', null],
            ['', null]
        ];
        for (const [output, tally] of rows) expect(testTally(output)).toEqual(tally);
    });
});

describe('diffs', () => {
    it('caps a window at 400 lines but counts every change', () => {
        const content = Array.from({ length: 1000 }, (_, i) => `row ${i}`).join('\n');
        const diff = diffFromContent('/p/big.csv', content, 'create');
        expect(diff).toMatchObject({ change: 'create', added: 1000, removed: 0, more: true });
        expect(diff.hunks.flatMap((h) => h.lines)).toHaveLength(400);
    });

    it('reads structured patches, ignoring anything that is not a hunk line', () => {
        const diff = diffFromStructuredPatch('/p/a.js', [{ oldStart: 3, newStart: 3, lines: [' a', '-b', '+c', '\\ No newline at end of file'] }, 'junk']);
        expect(diff).toEqual({ path: '/p/a.js', change: 'edit', added: 1, removed: 1, hunks: [{ oldStart: 3, newStart: 3, lines: [' a', '-b', '+c'] }], more: false });
        expect(diffFromStructuredPatch('/p/a.js', 'nope')).toBeNull();
    });

    it('reads unified diffs with several hunks', () => {
        const diff = diffFromUnified('/p/a.js', '--- a/a.js\n+++ b/a.js\n@@ -1,2 +1,2 @@\n a\n-b\n+B\n@@ -10 +10,2 @@\n z\n+y\n');
        expect(diff.hunks.map((h) => [h.oldStart, h.newStart, h.lines.length])).toEqual([
            [1, 1, 3],
            [10, 10, 2]
        ]);
        expect([diff.added, diff.removed]).toEqual([2, 1]);
    });

    it('reads apply_patch grammar, moves included', () => {
        const files = diffsFromApplyPatch(
            '*** Begin Patch\n*** Update File: a.js\n*** Move to: b.js\n@@ def f\n-x\n+y\n*** Delete File: c.js\n*** Add File: d.md\n+one\n+two\n*** End Patch'
        );
        expect(files.map((f) => [f.path, f.change, f.diff.added, f.diff.removed])).toEqual([
            ['b.js', 'move', 1, 1],
            ['c.js', 'delete', 0, 0],
            ['d.md', 'create', 2, 0]
        ]);
    });
});

describe('images', () => {
    const png = paddockPng(33, 21);

    it('sniffs PNG, GIF, WebP and JPEG headers', () => {
        expect(sniffImage(png)).toEqual({ mediaType: 'image/png', width: 33, height: 21 });
        expect(sniffImage(Buffer.from('GIF89a\x10\x00\x08\x00', 'latin1'))).toEqual({ mediaType: 'image/gif', width: 16, height: 8 });
        const vp8x = Buffer.alloc(30);
        vp8x.write('RIFF', 0, 'latin1');
        vp8x.write('WEBPVP8X', 8, 'latin1');
        vp8x.writeUIntLE(99, 24, 3);
        vp8x.writeUIntLE(49, 27, 3);
        expect(sniffImage(vp8x)).toEqual({ mediaType: 'image/webp', width: 100, height: 50 });
        const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x20, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        expect(sniffImage(jpeg)).toEqual({ mediaType: 'image/jpeg', width: 800, height: 600 });
        expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    });

    it('decodes only the start of base64 and sizes it without decoding', () => {
        const b64 = png.toString('base64');
        expect(base64ByteLength(b64)).toBe(png.length);
        expect(Buffer.from(decodeBase64Prefix(b64, 24))).toEqual(png.subarray(0, 24));
    });

    it('makes refs from base64 and data URLs, refusing what is not an allowed image', () => {
        const b64 = png.toString('base64');
        expect(imageRefFromBase64(10, [['c', 2]], b64, 'image/png', 'Pasted')).toEqual({ ref: '10.c2', mediaType: 'image/png', bytes: png.length, width: 33, height: 21, source: 'Pasted' });
        // The bytes win over the claim.
        expect(imageRefFromBase64(10, [['c', 2]], b64, 'image/jpeg', 'x')?.mediaType).toBe('image/png');
        expect(imageRefFromBase64(10, [['c', 2]], Buffer.from('<svg/>').toString('base64'), 'image/svg+xml', 'x')).toBeNull();
        expect(imageRefFromDataUrl(5, [['o', 1]], `data:image/png;base64,${b64}`, 'x')?.ref).toBe('5.o1');
        expect(parseDataUrl('https://example.org/a.png')).toBeNull();
    });

    it('parses only the ref grammar', () => {
        expect(parseImageRef('18843201.c2.i0')).toEqual({ offset: 18843201, steps: [['c', 2], ['i', 0]] });
        expect(formatImageRef(18843201, [['c', 2], ['i', 0]])).toBe('18843201.c2.i0');
        for (const bad of ['', '12', '12.x1', '12.c', '-1.c0', '12.c0.i0.i0.i0.i0', '../etc/passwd', '12.c0/../', '1e3.c0']) {
            expect(parseImageRef(bad)).toBeNull();
        }
    });

    it('locates images only where the grammar points, and only image blocks', () => {
        const b64 = png.toString('base64');
        const record = { type: 'user', message: { content: [{ type: 'text', text: 'hi' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64 } }] } };
        expect(locateImage('claude', record, [['c', 1]])).toEqual({ kind: 'inline', mediaType: 'image/png', base64: b64 });
        expect(locateImage('claude', record, [['c', 0]])).toBeNull();
        expect(locateImage('claude', record, [['c', 9]])).toBeNull();
        expect(locateImage('claude', record, [['o', 1]])).toBeNull();
        const fake = { message: { content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from('not an image').toString('base64') } }] } };
        expect(locateImage('claude', fake, [['c', 0]])).toBeNull();
        expect(locateImage('codex', { payload: { local_images: ['/p/a.png'] } }, [['l', 0]])).toEqual({ kind: 'file', path: '/p/a.png' });
    });
});

describe('cursors and text', () => {
    it('round-trips a cursor and refuses anything else', () => {
        const identity = fileIdentity({ dev: 16777230, ino: 123456789n, birthtimeMs: 1796029200123.7 });
        expect(identity).toBe('16777230:123456789:1796029200123');
        const cursor = encodeCursor(identity, 4096);
        expect(decodeCursor(cursor)).toEqual({ identity, offset: 4096 });
        expect(decodeCursor('1:2@3')).toBeNull();
        expect(decodeCursor(`${identity}@-1`)).toBeNull();
    });

    it('caps by UTF-8 bytes without splitting a character', () => {
        expect(capUtf8('ab✓cd', 4)).toEqual({ text: 'ab', cut: true });
        expect(capUtf8('a😀b', 5)).toEqual({ text: 'a😀', cut: true });
        expect(capUtf8('short', 100)).toEqual({ text: 'short', cut: false });
    });

    it('resolves and shows paths relative to the workspace', () => {
        expect(resolvePath('/w/p', 'src/../lib/a.js')).toBe('/w/p/lib/a.js');
        expect(resolvePath('/w/p', '/abs/x')).toBe('/abs/x');
        expect(displayPath('/w/p/src/a.js', '/w/p')).toBe('src/a.js');
        expect(displayPath('/elsewhere/a.js', '/w/p')).toBe('/elsewhere/a.js');
        expect(['a.md', 'b.png', 'c.tsv', 'd.ts', 'e.pdf', 'Makefile'].map(viewerFor)).toEqual(['markdown', 'image', 'csv', 'text', 'none', 'text']);
    });
});
