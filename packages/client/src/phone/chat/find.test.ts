/**
 * Find in Chat (T8, `find.ts`): what is searched, how occurrences are counted and ordered, and
 * what a match needs opened to be seen. Plus `foldsToReveal` (`layout.ts`) and `mountAround`
 * (`mount.ts`), which the list uses to bring a match on screen.
 */

import { describe, expect, it } from 'vitest';

import { fullPartKey, type FullPart } from './actions';
import { findCount, findInChat, htmlText, revealFor, searchableParts, stepFind } from './find';
import { Conversation, fileRef, image } from './fixtures';
import { earlierFoldKey, foldsToReveal, layoutChat, rowKeyForItem, workedFoldKey } from './layout';
import { mountAround, mountRange } from './mount';

function chat() {
    const c = new Conversation();
    c.prompt('Find the grazing cap');
    const read = c.tool({ tool: 'read', name: 'Read', summary: 'Read grazing.js' });
    const run = c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran npm test', command: 'npm test -- grazing', output: { head: 'ok 1 grazing cap\nok 2 rotation', tail: null, lines: 2, exitCode: 0, more: false } });
    const text = c.text('The **grazing** cap is 30.', '<p>The <strong>grazing</strong> cap is 30 &amp; holds.</p>');
    c.end(20_000, 2);
    c.turn();
    c.prompt('Thanks');
    const notice = c.notice('compacted', 'Context compacted', 'We capped grazing at 30 days.');
    const reply = c.text('Done.', '<p>Done.</p>');
    return { c, read, run, text, notice, reply };
}

describe('find in chat', () => {
    it('searches a prompt with photos as drawn, so a hidden [Image #N] is never a match (wave 3)', () => {
        const c = new Conversation();
        const prompt = c.prompt('[Image #1] Which paddock opens?', { images: [image('r', 'Pasted', 10, 10)] });
        expect(searchableParts(prompt)).toEqual([{ part: 'prompt', text: 'Which paddock opens?' }]);
        expect(findInChat(c.items, 'image')).toEqual([]);
        expect(findInChat(c.items, 'paddock')).toHaveLength(1);
    });

    it('reads the agent text as the reader sees it, not its markdown', () => {
        expect(htmlText('<p>The <strong>grazing</strong> cap &amp; <code>x &lt; 3</code></p><ul><li>a</li><li>b</li></ul>')).toBe('The grazing cap & x < 3\na\nb\n');
        const { text } = chat();
        expect(searchableParts(text)).toEqual([{ part: 'text', text: 'The grazing cap is 30 & holds.\n' }]);
        expect(findInChat([text], '**')).toEqual([]);
    });

    it('counts every occurrence, case-insensitively, in file order, with the part that holds it', () => {
        const { c, read, run, text, notice } = chat();
        const matches = findInChat(c.items, 'GRAZING');
        expect(matches.map((m) => [m.item, m.part, m.occurrence])).toEqual([
            [c.items[0]?.id, 'prompt', 0],
            [read.id, 'summary', 0],
            [run.id, 'command', 0],
            [run.id, 'output', 1],
            [text.id, 'text', 0],
            [notice.id, 'detail', 0]
        ]);
        expect(findInChat(c.items, '   ')).toEqual([]);
        expect(findInChat(c.items, 'paddock')).toEqual([]);
    });

    it('searches a whole output once Show all fetched it, and the lines of a loaded diff', () => {
        const { run } = chat();
        const full = new Map<string, FullPart>([[fullPartKey(run.id, 'output'), { state: 'text', text: 'line\n'.repeat(300) + 'needle at the end', truncated: false }]]);
        expect(findInChat([run], 'needle')).toEqual([]);
        expect(findInChat([run], 'needle', full)).toEqual([{ item: run.id, part: 'output', occurrence: 0 }]);
        const c = new Conversation();
        const edit = c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited grazing.js', diff: { path: '/p/grazing.js', change: 'edit', added: 1, removed: 1, more: false, hunks: [{ oldStart: 1, newStart: 1, lines: ['-  return feed;', '+  return { feed, label };'] }] } });
        expect(findInChat([edit], 'label')).toEqual([{ item: edit.id, part: 'diff', occurrence: 0 }]);
        // The diff's own markers are not searched.
        expect(findInChat([edit], '+')).toEqual([]);
    });

    it("searches a file row's line and not its command, which a tap no longer shows (it opens the file)", () => {
        const c = new Conversation();
        // A Codex Read of one file carries its command; a tap on its row opens the file.
        const read = c.tool({ tool: 'read', name: 'exec', summary: 'Read rotation.js', command: "sed -n '1,80p' src/rotation.js", file: fileRef('src/rotation.js') });
        expect(searchableParts(read)).toEqual([{ part: 'summary', text: 'Read rotation.js' }]);
        expect(findInChat([read], 'sed')).toEqual([]);
        expect(findInChat([read], 'rotation')).toEqual([{ item: read.id, part: 'summary', occurrence: 0 }]);
        // A Read of two files names no one file: it still opens to its command.
        const both = c.tool({ tool: 'read', name: 'exec', summary: 'Read a.js, b.js', command: 'cat a.js b.js' });
        expect(findInChat([both], 'cat')).toEqual([{ item: both.id, part: 'command', occurrence: 0 }]);
    });

    it('steps round the ends and says where it is', () => {
        expect(stepFind(0, 3, -1)).toBe(2);
        expect(stepFind(2, 3, 1)).toBe(0);
        expect(stepFind(0, 0, 1)).toBe(0);
        expect(findCount('', 0, 0)).toBe('');
        expect(findCount('x', 0, 0)).toBe('No matches');
        expect(findCount('x', 2, 17)).toBe('3 of 17');
    });

    it('knows what a match needs opened: the row for an output, a diff or thinking, the detail for a notice', () => {
        expect(revealFor('output')).toBe('open');
        expect(revealFor('command')).toBe('open');
        expect(revealFor('diff')).toBe('open');
        expect(revealFor('thinking')).toBe('open');
        expect(revealFor('detail')).toBe('detail');
        expect(revealFor('summary')).toBe('none');
        expect(revealFor('text')).toBe('none');
    });
});

describe('bringing a match on screen', () => {
    it('opens the Worked fold of an earlier turn that holds the step, and nothing for what shows already', () => {
        const { c, read, text, reply } = chat();
        const input = { items: c.items, pending: null, running: false, folds: new Map<string, boolean>() };
        // The earlier turn is folded: its Read is not a row until its fold opens.
        expect(rowKeyForItem(layoutChat(input), read.id)).toBeNull();
        const folds = foldsToReveal(input, read.id);
        expect(folds).toEqual([`worked:${read.turn}`]);
        expect(rowKeyForItem(layoutChat({ ...input, folds: new Map((folds ?? []).map((key) => [key, true])) }), read.id)).toBe(read.id);
        // The earlier turn's last text and the newest reply show as they are.
        expect(foldsToReveal(input, text.id)).toEqual([]);
        expect(foldsToReveal(input, reply.id)).toEqual([]);
        // An id the chat does not hold has nothing to open.
        expect(foldsToReveal(input, 'nope')).toBeNull();
    });

    it("opens the newest turn's earlier steps when the step is folded there", () => {
        const c = new Conversation();
        c.prompt('Run them all');
        const first = c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran step one' });
        for (let at = 0; at < 4; at += 1) c.tool({ tool: 'shell', name: 'Bash', summary: `Ran step ${String(at + 2)}` });
        const input = { items: c.items, pending: null, running: true, folds: new Map<string, boolean>() };
        // The turn's one fold, "N earlier steps", by its state (the turn's key).
        expect(foldsToReveal(input, first.id)).toEqual([workedFoldKey(first.turn)]);
        expect(rowKeyForItem(layoutChat({ ...input, folds: new Map([[workedFoldKey(first.turn), true]]) }), first.id)).toBe(first.id);
    });

    it("opens a finished newest turn's closed fold through its state: the step under \"N earlier steps\", the summary still a line", () => {
        const c = new Conversation();
        c.prompt('Run them all');
        const first = c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran step one' });
        for (let at = 0; at < 4; at += 1) c.tool({ tool: 'shell', name: 'Bash', summary: `Ran step ${String(at + 2)}` });
        c.text('All ran.', '<p>All ran.</p>');
        c.end(10_000, 5);
        const input = { items: c.items, pending: null, running: false, folds: new Map<string, boolean>() };
        expect(rowKeyForItem(layoutChat(input), first.id)).toBeNull();
        const folds = foldsToReveal(input, first.id);
        expect(folds).toEqual([workedFoldKey(first.turn)]);
        const rows = layoutChat({ ...input, folds: new Map((folds ?? []).map((key) => [key, true])) });
        const keys = rows.map((row) => row.key);
        expect(rowKeyForItem(rows, first.id)).toBe(first.id);
        // Right under the fold that holds it, which says it is open; the summary is no fold.
        expect(keys.indexOf(first.id)).toBe(keys.indexOf(earlierFoldKey(first.turn)) + 1);
        expect(rows.find((row) => row.key === earlierFoldKey(first.turn))).toMatchObject({ kind: 'fold', open: true });
        expect(rows.find((row) => row.key === workedFoldKey(first.turn))).toMatchObject({ kind: 'duration', steps: 5 });
    });

    it('opens a fold a person closed, whatever an old "earlier" key says, and nothing when it is open already', () => {
        const c = new Conversation();
        c.prompt('Run them all');
        const first = c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran step one' });
        for (let at = 0; at < 4; at += 1) c.tool({ tool: 'shell', name: 'Bash', summary: `Ran step ${String(at + 2)}` });
        c.text('All ran.', '<p>All ran.</p>');
        c.end(10_000, 5);
        const closed = new Map([[earlierFoldKey(first.turn), true], [workedFoldKey(first.turn), false]]);
        expect(foldsToReveal({ items: c.items, pending: null, running: false, folds: closed }, first.id)).toEqual([workedFoldKey(first.turn)]);
        // A state kept under the old key reads as open: nothing to do.
        expect(foldsToReveal({ items: c.items, pending: null, running: false, folds: new Map([[earlierFoldKey(first.turn), true]]) }, first.id)).toEqual([]);
    });

    it('mounts a window around a row far from the end', () => {
        const keys = Array.from({ length: 2000 }, (_, at) => `r${String(at)}`);
        const state = mountAround(keys, 300);
        const range = mountRange(keys, state);
        expect(range.start).toBeLessThanOrEqual(300);
        expect(range.end).toBeGreaterThan(300);
        expect(range.end - range.start).toBeLessThanOrEqual(1000);
        // Near the end the window runs through it.
        expect(mountAround(keys, 1990).bottom).toBeNull();
    });
});
