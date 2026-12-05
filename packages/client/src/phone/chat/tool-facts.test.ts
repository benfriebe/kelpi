import { describe, expect, it } from 'vitest';
import type { OutputPreview, ToolItem } from '@kelpi/core/transcript';

import { createdDiff, diffOf, fileRef, longTestOutput } from './fixtures';
import { firstErrorLine, outputView, summaryParts, testCounts, toolFact, toolIcon, toolKindWord, toolOpens, toolRowLabel, subagentReport, subagentThread, subagentType } from './tool-facts';

const AT = 1_000_000;

function tool(extra: Partial<ToolItem> & Pick<ToolItem, 'tool' | 'summary'>): ToolItem {
    return { kind: 'tool', id: 't', turn: 'turn', at: AT, name: 'Tool', status: 'ok', durationMs: null, images: [], ...extra };
}

function out(head: string, extra: Partial<OutputPreview> = {}): OutputPreview {
    return { head, tail: null, lines: head.replace(/\n$/, '').split('\n').length, exitCode: null, more: false, ...extra };
}

describe('summaryParts (the row\'s emphasis)', () => {
    it('makes the object of a file verb strong, and only the names in a list', () => {
        expect(summaryParts('Edited grazing.js')).toEqual([
            { text: 'Edited ', strong: false },
            { text: 'grazing.js', strong: true }
        ]);
        expect(summaryParts('Read plan.js, rotation.js')).toEqual([
            { text: 'Read ', strong: false },
            { text: 'plan.js', strong: true },
            { text: ', ', strong: false },
            { text: 'rotation.js', strong: true }
        ]);
    });

    it('keeps a command whole, commas and all', () => {
        expect(summaryParts('Ran node --test a.js, b.js')).toEqual([
            { text: 'Ran ', strong: false },
            { text: 'node --test a.js, b.js', strong: true }
        ]);
    });

    it('makes a quoted search strong, quotes included', () => {
        expect(summaryParts('Searched for "feedOnOffer"')).toEqual([
            { text: 'Searched for ', strong: false },
            { text: '"feedOnOffer"', strong: true }
        ]);
    });

    it('leaves a summary it does not know as one plain run', () => {
        expect(summaryParts('Asked you 2 questions')).toEqual([{ text: 'Asked you 2 questions', strong: false }]);
    });
});

describe('outputView (C3: 12 head lines, 4 tail lines, Show all)', () => {
    it('shows the head and the tail of a long output with the gap counted', () => {
        const view = outputView(longTestOutput());
        expect(view.head).toHaveLength(12);
        expect(view.tail).toHaveLength(4);
        expect(view.hidden).toBe(224);
        expect(view.lines).toBe(240);
        expect(view.showAll).toBe(true);
    });

    it('cuts a head the daemon sent too long, to 12 lines and 2 KB', () => {
        const head = Array.from({ length: 30 }, (_, index) => `line ${String(index)}`).join('\n');
        expect(outputView(out(head, { lines: 30 })).head).toHaveLength(12);
        const wide = outputView(out(`${'x'.repeat(1500)}\n${'y'.repeat(1500)}`));
        expect(wide.head.join('\n').length).toBeLessThanOrEqual(2048 + 1);
        expect(wide.head).toHaveLength(2);
    });

    it('cuts a tail to its last four lines', () => {
        const view = outputView(out('a', { tail: 'p\nq\nr\ns\nt\nu', lines: 50 }));
        expect(view.tail).toEqual(['r', 's', 't', 'u']);
    });

    it('offers nothing more for a short output', () => {
        const view = outputView(out('ok\n'));
        expect(view.head).toEqual(['ok']);
        expect(view.hidden).toBe(0);
        expect(view.showAll).toBe(false);
    });

    it('offers Show all when the daemon says there is more, even with no gap', () => {
        expect(outputView(out('a\nb', { lines: 2, more: true })).showAll).toBe(true);
    });
});

describe('firstErrorLine (C3: a failure shows its first error line)', () => {
    it('finds the line that reads as an error', () => {
        const item = tool({ tool: 'shell', summary: 'Ran npm run build', status: 'error', output: out('> build\n> vite build\n\nsrc/plan.js:44:9: error: Expected ";"') });
        expect(firstErrorLine(item)).toBe('src/plan.js:44:9: error: Expected ";"');
    });

    it('falls back to the first line that says anything, and is silent on success', () => {
        expect(firstErrorLine(tool({ tool: 'shell', summary: 'Ran x', status: 'error', output: out('\n  boom  \nmore') }))).toBe('boom');
        expect(firstErrorLine(tool({ tool: 'shell', summary: 'Ran x', status: 'ok', output: out('error: but it passed') }))).toBeNull();
        expect(firstErrorLine(tool({ tool: 'shell', summary: 'Ran x', status: 'error' }))).toBeNull();
    });
});

describe('testCounts', () => {
    it('reads TAP, mocha, jest, vitest, pytest and cargo summaries', () => {
        expect(testCounts(out('# tests 4\n# pass 4\n# fail 0'))).toEqual({ passed: 4, failed: 0 });
        expect(testCounts(out('  4 passing (12ms)\n  1 failing'))).toEqual({ passed: 4, failed: 1 });
        expect(testCounts(out('  4 passing (12ms)', { tail: '  1 failing' }))).toEqual({ passed: 4, failed: 1 });
        expect(testCounts(out('  4 passing (12ms)'))).toEqual({ passed: 4, failed: 0 });
        expect(testCounts(out('Tests:       1 failed, 11 passed, 12 total'))).toEqual({ passed: 11, failed: 1 });
        expect(testCounts(out(' Test Files  4 passed (4)\n      Tests  12 passed (12)'))).toEqual({ passed: 12, failed: 0 });
        expect(testCounts(out('===== 3 passed, 1 failed in 0.12s ====='))).toEqual({ passed: 3, failed: 1 });
        expect(testCounts(out('test result: ok. 4 passed; 0 failed; 0 ignored'))).toEqual({ passed: 4, failed: 0 });
        expect(testCounts(out('all green'))).toBeNull();
        expect(testCounts(undefined)).toBeNull();
    });
});

describe('toolFact (the trailing fact)', () => {
    it('gives a change its lines, a new file only its additions', () => {
        expect(toolFact(tool({ tool: 'edit', summary: 'Edited grazing.js', diff: diffOf('src/grazing.js', 1, 1, [' a', '-b', '+c', '+d']) }), AT)).toEqual({ kind: 'delta', added: 2, removed: 1 });
        expect(toolFact(tool({ tool: 'write', summary: 'Created export.js', diff: createdDiff('src/export.js', ['a', 'b']) }), AT)).toEqual({ kind: 'delta', added: 2, removed: null });
    });

    it('gives a test run its counts, red when any failed', () => {
        expect(toolFact(tool({ tool: 'shell', summary: 'Ran npm test', output: out('# pass 4\n# fail 0', { exitCode: 0 }) }), AT)).toEqual({ kind: 'text', text: '4 passed', tone: 'plain' });
        expect(toolFact(tool({ tool: 'shell', summary: 'Ran npm test', status: 'error', output: out('# pass 3\n# fail 1', { exitCode: 1 }) }), AT)).toEqual({ kind: 'text', text: '1 failed', tone: 'error' });
    });

    it('gives another command its exit code and time', () => {
        expect(toolFact(tool({ tool: 'shell', summary: 'Ran npm test', durationMs: 3_100, output: out('all green', { exitCode: 0 }) }), AT)).toEqual({ kind: 'text', text: 'exit 0 · 3.1s', tone: 'plain' });
        expect(toolFact(tool({ tool: 'shell', summary: 'Ran make', status: 'error', durationMs: 12_000, output: out('boom', { exitCode: 2 }) }), AT)).toEqual({ kind: 'text', text: 'exit 2 · 12s', tone: 'error' });
    });

    it('gives a read its span, its file count, or its folder', () => {
        expect(toolFact(tool({ tool: 'read', summary: 'Read gate.svg', file: fileRef('assets/gate.svg', { lines: { from: 40, to: 82 } }) }), AT)).toEqual({ kind: 'text', text: 'lines 40 to 82', tone: 'plain' });
        expect(toolFact(tool({ tool: 'read', summary: 'Read plan.js, rotation.js', file: fileRef('src/plan.js') }), AT)).toEqual({ kind: 'text', text: '2 files', tone: 'plain' });
        expect(toolFact(tool({ tool: 'read', summary: 'Read grazing.js', file: fileRef('src/grazing.js') }), AT)).toEqual({ kind: 'text', text: 'src/', tone: 'plain' });
        expect(toolFact(tool({ tool: 'read', summary: 'Read README.md', file: fileRef('README.md') }), AT)).toBeNull();
    });

    it('counts a search in files or matches', () => {
        expect(toolFact(tool({ tool: 'search', summary: 'Searched for "x"', output: out('src/a.js\nsrc/b.js') }), AT)).toEqual({ kind: 'text', text: '2 files', tone: 'plain' });
        expect(toolFact(tool({ tool: 'search', summary: 'Searched for "x"', output: out('src/a.js:3:x\nsrc/a.js:9:x', { lines: 7 }) }), AT)).toEqual({ kind: 'text', text: '7 matches', tone: 'plain' });
        expect(toolFact(tool({ tool: 'search', summary: 'Searched for "x"', output: out('', { lines: 0 }) }), AT)).toEqual({ kind: 'text', text: 'no matches', tone: 'plain' });
    });

    it('gives a subagent its kind, steps and time (§5.2 "Explore · 41 steps · 2m")', () => {
        expect(toolFact(tool({ tool: 'agent', summary: 'Agent: Explore', durationMs: 120_000, subagent: { thread: 'a', type: 'Explore', steps: 41 } }), AT)).toEqual({ kind: 'text', text: 'Explore · 41 steps · 2m', tone: 'plain' });
        // The generic kind says nothing "Agent: …" does not.
        expect(toolFact(tool({ tool: 'agent', summary: 'Agent: Explore', durationMs: 120_000, subagent: { thread: 'a', type: 'general-purpose', steps: 3 } }), AT)).toEqual({ kind: 'text', text: '3 steps · 2m', tone: 'plain' });
        expect(subagentType({ subagent: { thread: 'a', type: 'subagent', steps: null } })).toBeNull();
    });

    it("opens a Claude Agent row's chat while it runs, by its call id, and its named thread once it finished", () => {
        expect(subagentThread(tool({ tool: 'agent', name: 'Agent', status: 'running', id: 'toolu_01Abc', summary: 'Agent working: x' }))).toBe('toolu_01Abc');
        expect(toolOpens(tool({ tool: 'agent', name: 'Agent', status: 'running', id: 'toolu_01Abc', summary: 'Agent working: x' }))).toBe('subagent');
        expect(subagentThread(tool({ tool: 'agent', name: 'Agent', summary: 'Agent: x', subagent: { thread: 'a1', type: 'Explore', steps: 2 } }))).toBe('a1');
        // A finished call whose result named no agent, or another tool's call, opens nothing.
        expect(subagentThread(tool({ tool: 'agent', name: 'Agent', summary: 'Agent: x' }))).toBeNull();
        expect(subagentThread(tool({ tool: 'agent', name: 'wait_agent', status: 'running', summary: 'Waiting for agents' }))).toBeNull();
    });

    it("puts what a finished subagent reported under its row, and nothing while it runs or after it failed", () => {
        const output = { head: '## Found it\n\nThe rotation is decided in grazing.js.', tail: null, lines: 3, exitCode: null, more: false };
        expect(subagentReport(tool({ tool: 'agent', summary: 'Agent: Explore', output, subagent: { thread: 'a', type: 'Explore', steps: 4 } }))).toBe('Found it');
        expect(subagentReport(tool({ tool: 'agent', status: 'running', summary: 'Agent working: Explore', output }))).toBeNull();
        expect(subagentReport(tool({ tool: 'agent', status: 'error', summary: 'Agent: Explore', output }))).toBeNull();
        expect(subagentReport(tool({ tool: 'shell', summary: 'Ran ls', output }))).toBeNull();
    });

    it('says what happened to a call that did not finish', () => {
        expect(toolFact(tool({ tool: 'shell', summary: 'Running npm test', status: 'running' }), AT + 12_000)).toEqual({ kind: 'text', text: '12s', tone: 'plain' });
        expect(toolFact(tool({ tool: 'shell', summary: 'Ran rm', status: 'denied' }), AT)).toEqual({ kind: 'text', text: 'You said no', tone: 'plain' });
        expect(toolFact(tool({ tool: 'shell', summary: 'Ran seed', status: 'interrupted' }), AT)).toEqual({ kind: 'text', text: 'Stopped', tone: 'plain' });
    });
});

describe('icons, words and names', () => {
    it("draws a file step by its file's kind, the glyph its card's tile has (§5.2: doc, table, image, code)", () => {
        expect(toolIcon({ tool: 'read', file: fileRef('data/paddocks.csv') })).toBe('table');
        expect(toolIcon({ tool: 'read', file: fileRef('assets/gate.png') })).toBe('image');
        expect(toolIcon({ tool: 'read', file: fileRef('src/grazing.js') })).toBe('code');
        expect(toolIcon({ tool: 'read', file: fileRef('scripts/seed.sh') })).toBe('code');
        expect(toolIcon({ tool: 'read', file: fileRef('README.md') })).toBe('doc');
        expect(toolIcon({ tool: 'edit', file: fileRef('src/grazing.js') })).toBe('code');
        expect(toolIcon({ tool: 'write', file: fileRef('docs/rotation.md') })).toBe('doc');
        // A change known only by its diff takes the diff's path; one that names no file is a pencil.
        expect(toolIcon({ tool: 'edit', diff: diffOf('src/a.js', 1, 1, ['+x']) })).toBe('code');
        expect(toolIcon({ tool: 'edit' })).toBe('pencil');
        expect(toolIcon({ tool: 'read' })).toBe('doc');
        expect(toolIcon({ tool: 'shell' })).toBe('terminal');
        expect(toolIcon({ tool: 'mcp', name: 'mcp__browser__screenshot' })).toBe('globe');
        expect(toolIcon({ tool: 'mcp', name: 'mcp__tracker__create_issue' })).toBe('plug');
    });

    it('words the pending card by kind, and an MCP tool by its server', () => {
        expect(toolKindWord({ tool: 'edit', name: 'apply_patch' })).toBe('Edit');
        expect(toolKindWord({ tool: 'shell', name: 'Bash' })).toBe('Command');
        expect(toolKindWord({ tool: 'mcp', name: 'mcp__tracker__create_issue' })).toBe('tracker');
    });

    it('knows what a row opens to', () => {
        expect(toolOpens(tool({ tool: 'edit', summary: 'Edited a', diff: diffOf('a', 1, 1, ['+x']) }))).toBe('diff');
        expect(toolOpens(tool({ tool: 'shell', summary: 'Ran a', output: out('x') }))).toBe('output');
        expect(toolOpens(tool({ tool: 'shell', summary: 'Ran a', command: 'a' }))).toBe('input');
        expect(toolOpens(tool({ tool: 'agent', summary: 'Agent: a', subagent: { thread: 'x', type: 'Explore', steps: 1 } }))).toBe('subagent');
        expect(toolOpens(tool({ tool: 'fetch', summary: 'Fetched a' }))).toBeNull();
    });

    it('opens a finished file step with no diff in the viewer, whatever else it carries, and nothing else', () => {
        // A Claude Read: no output, so before, a row that opened nothing.
        expect(toolOpens(tool({ tool: 'read', summary: 'Read a.js', file: fileRef('src/a.js') }))).toBe('file');
        // A Codex Read carries its command, and a Read may carry a preview: the file is what it read.
        expect(toolOpens(tool({ tool: 'read', summary: 'Read a.js', file: fileRef('src/a.js'), command: "sed -n '1,80p' src/a.js", output: out('x') }))).toBe('file');
        expect(toolOpens(tool({ tool: 'edit', summary: 'Edited a.js', file: fileRef('src/a.js') }))).toBe('file');
        expect(toolOpens(tool({ tool: 'write', summary: 'Wrote a.md', file: fileRef('docs/a.md') }))).toBe('file');
        // An Edit with a diff opens the diff in place; the diff's header opens the file.
        expect(toolOpens(tool({ tool: 'edit', summary: 'Edited a.js', file: fileRef('src/a.js'), diff: diffOf('src/a.js', 1, 1, ['+x']) }))).toBe('diff');
        // A failed Read keeps its error to show; a Read of several files names no one file.
        expect(toolOpens(tool({ tool: 'read', summary: 'Read a.js', status: 'error', file: fileRef('src/a.js'), output: out('ENOENT: no such file') }))).toBe('output');
        expect(toolOpens(tool({ tool: 'read', summary: 'Read a.js, b.js', command: 'cat a.js b.js' }))).toBe('input');
        expect(toolOpens(tool({ tool: 'read', summary: 'Reading a.js', status: 'running', file: fileRef('src/a.js') }))).toBeNull();
    });

    it('names a row by what happened and what a tap does (§5.6)', () => {
        const edit = tool({ tool: 'edit', summary: 'Edited grazing.js', diff: diffOf('src/grazing.js', 1, 1, [' a', '-b', '+c', '+d']) });
        expect(toolRowLabel(edit, false)).toBe('Edited grazing.js, 2 lines added, 1 removed. Show the diff.');
        expect(toolRowLabel(edit, true)).toBe('Edited grazing.js, 2 lines added, 1 removed. Hide the diff.');
        const failed = tool({ tool: 'shell', summary: 'Ran make', status: 'error', output: out('error: no rule', { exitCode: 2 }) });
        expect(toolRowLabel(failed, false)).toBe('Ran make, exit 2, failed: error: no rule. Show the output.');
        expect(toolRowLabel(tool({ tool: 'shell', summary: 'Running npm test', status: 'running', command: 'npm test' }), false)).toBe('Running npm test, running. Show the output.');
        // A file row says it opens the file, and where a partial Read started.
        expect(toolRowLabel(tool({ tool: 'read', summary: 'Read seed.sh', file: fileRef('scripts/seed.sh') }), false)).toBe('Read seed.sh, scripts/. Open the file.');
        expect(toolRowLabel(tool({ tool: 'read', summary: 'Read rotation.js', file: fileRef('src/rotation.js', { lines: { from: 40, to: 59 } }) }), true)).toBe('Read rotation.js, lines 40 to 59. Open the file at line 40.');
        expect(toolRowLabel(tool({ tool: 'edit', summary: 'Edited a.js', file: fileRef('src/a.js') }), false)).toBe('Edited a.js. Open the file.');
    });
});
