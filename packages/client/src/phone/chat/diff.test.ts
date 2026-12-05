import { describe, expect, it } from 'vitest';
import type { Diff } from '@kelpi/core/transcript';

import { DIFF_OPEN_LINES, diffOpenLine, diffView, hunkHeader, showAllDiffLabel } from './diff';
import { createdDiff, diffOf, longDiff } from './fixtures';

describe('diffView', () => {
    it('numbers each line from its hunk: the old side for a removal, the new side otherwise', () => {
        const view = diffView(diffOf('src/grazing.js', 14, 14, [' export function grazingDays(p, mob) {', '-  const left = feed(p) - p.residual;', '+  const left = feed(p) - residual(p);', '+  if (left <= 0) return 0;', '   return x;']), null);
        expect(view.rows.map((row) => (row.kind === 'hunk' ? row.text : `${String(row.number)}${row.sign}`))).toEqual(['@@ −14,3 +14,4 @@', '14 ', '15-', '15+', '16+', '17 ']);
        expect(view.truncated).toBe(false);
    });

    it('draws a new file as added lines from 1, without a hunk header', () => {
        const view = diffView(createdDiff('src/export.js', ['a', 'b', 'c']), null);
        expect(view.rows.every((row) => row.kind === 'line' && row.sign === '+')).toBe(true);
        expect(view.rows.map((row) => (row.kind === 'line' ? row.number : 0))).toEqual([1, 2, 3]);
    });

    it('caps an open diff at 40 lines and says how many there are (C3)', () => {
        const diff = longDiff();
        const capped = diffView(diff, DIFF_OPEN_LINES);
        expect(capped.shown).toBe(40);
        expect(capped.rows.filter((row) => row.kind === 'line')).toHaveLength(40);
        expect(capped.total).toBe(212);
        expect(capped.truncated).toBe(true);
        expect(showAllDiffLabel(diff)).toBe('Show all 212 lines');
        const all = diffView(diff, null);
        expect(all.shown).toBe(212);
        expect(all.truncated).toBe(false);
    });

    it('counts the cap across hunks, and keeps numbering right in the second', () => {
        const diff: Diff = {
            path: '/p/a.js',
            change: 'edit',
            added: 30,
            removed: 0,
            more: false,
            hunks: [
                { oldStart: 1, newStart: 1, lines: Array.from({ length: 30 }, () => '+x') },
                { oldStart: 100, newStart: 130, lines: [' a', '+b', ...Array.from({ length: 20 }, () => ' c')] }
            ]
        };
        const view = diffView(diff, 40);
        expect(view.shown).toBe(40);
        const second = view.rows.filter((row) => row.kind === 'line').slice(30);
        expect(second.map((row) => (row.kind === 'line' ? row.number : 0)).slice(0, 3)).toEqual([130, 131, 132]);
        expect(view.rows.filter((row) => row.kind === 'hunk')).toHaveLength(2);
    });

    it('treats a diff the window cut as more, with no count it cannot know', () => {
        const diff = { ...diffOf('a.js', 1, 1, ['+a']), more: true };
        expect(diffView(diff, 40).truncated).toBe(true);
        expect(showAllDiffLabel(diff)).toBe('Show the whole diff');
    });

    it('writes hunk headers with the counts of the hunk itself', () => {
        expect(hunkHeader({ oldStart: 16, newStart: 16, lines: ['   if', '-  return a', '+  return b'] })).toBe('@@ −16,2 +16,2 @@');
    });
});

describe('diffOpenLine (the file viewer opened from a diff)', () => {
    it("is the new file's number of the first changed line, past the hunk's context", () => {
        expect(diffOpenLine(diffOf('src/grazing.js', 14, 14, [' a', ' b', ' c', '-d', '+e']))).toBe(17);
        expect(diffOpenLine(diffOf('src/grazing.js', 120, 118, ['+added at the top']))).toBe(118);
        // A pure removal: where it was, in the new file.
        expect(diffOpenLine(diffOf('src/grazing.js', 40, 40, [' a', '-gone']))).toBe(41);
    });

    it('is null for a new file, a deletion, and hunks with no line numbers', () => {
        expect(diffOpenLine(createdDiff('src/export.js', ['a', 'b']))).toBeNull();
        expect(diffOpenLine({ ...diffOf('src/old.js', 1, 0, ['-a']), change: 'delete' })).toBeNull();
        // An Edit waiting for permission, a Codex patch before it ran.
        expect(diffOpenLine(diffOf('src/grazing.js', 0, 0, ['-a', '+b']))).toBeNull();
    });
});
