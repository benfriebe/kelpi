/**
 * A diff's rows as the chat draws them (§5.2 "Diffs", C3): numbered, signed, cut at 40 lines.
 *
 * The model carries hunks as a unified diff does, each line starting with ' ', '-' or '+', and a
 * hunk's start on each side. The rows here add the line numbers. The gutter holds ONE number, as
 * the mockups draw it: the old file's for a removed line, the new file's for every other. Two
 * columns would say slightly more and cost eight characters of a 48-character line at 393 pt,
 * which on a phone is the line itself.
 */

import type { Diff, Hunk } from '@kelpi/core/transcript';

/** C3: the newest diff opens showing at most this many lines, then "Show all". */
export const DIFF_OPEN_LINES = 40;

export type DiffSign = ' ' | '-' | '+';

export type DiffRow =
    | { readonly kind: 'hunk'; readonly key: string; readonly text: string }
    | { readonly kind: 'line'; readonly key: string; readonly sign: DiffSign; readonly number: number; readonly text: string };

export interface DiffView {
    readonly rows: readonly DiffRow[];
    /** Lines of diff (not hunk headers) the window holds. */
    readonly total: number;
    /** Lines of diff drawn. */
    readonly shown: number;
    /** More exists than is drawn: the cap cut it, or the daemon's window did (`diff.more`). */
    readonly truncated: boolean;
}

function signOf(line: string): DiffSign {
    const first = line.charAt(0);
    return first === '-' ? '-' : first === '+' ? '+' : ' ';
}

/** "@@ −14,4 +14,5 @@", with the line counts read off the hunk's own lines. */
export function hunkHeader(hunk: Hunk): string {
    let oldLines = 0;
    let newLines = 0;
    for (const line of hunk.lines) {
        const sign = signOf(line);
        if (sign !== '+') oldLines += 1;
        if (sign !== '-') newLines += 1;
    }
    return `@@ −${String(hunk.oldStart)},${String(oldLines)} +${String(hunk.newStart)},${String(newLines)} @@`;
}

export function diffLineCount(diff: Pick<Diff, 'hunks'>): number {
    let total = 0;
    for (const hunk of diff.hunks) total += hunk.lines.length;
    return total;
}

/**
 * The rows to draw, at most `cap` lines of diff (null for every line the window holds). A new
 * file is all added lines and needs no "@@" header; an edit shows one before each hunk.
 */
export function diffView(diff: Diff, cap: number | null): DiffView {
    const total = diffLineCount(diff);
    const limit = cap === null ? Number.POSITIVE_INFINITY : cap;
    const headers = diff.change !== 'create';
    const rows: DiffRow[] = [];
    let shown = 0;
    diff.hunks.forEach((hunk, hunkIndex) => {
        if (shown >= limit) return;
        if (headers) rows.push({ kind: 'hunk', key: `h${String(hunkIndex)}`, text: hunkHeader(hunk) });
        let oldNumber = hunk.oldStart;
        let newNumber = hunk.newStart;
        hunk.lines.forEach((line, lineIndex) => {
            const sign = signOf(line);
            const number = sign === '-' ? oldNumber : newNumber;
            if (sign !== '+') oldNumber += 1;
            if (sign !== '-') newNumber += 1;
            if (shown >= limit) return;
            rows.push({ kind: 'line', key: `h${String(hunkIndex)}l${String(lineIndex)}`, sign, number, text: line.slice(1) });
            shown += 1;
        });
    });
    return { rows, total, shown, truncated: shown < total || diff.more };
}

/**
 * The line a file opened from its diff's header shows (the file viewer, phone Chat T6): the new
 * file's number of the first changed line of the first hunk, as its rows number it. Null for a
 * new file (it opens at the top anyway), a deletion, and a diff whose hunks carry no line numbers
 * (0: an Edit still waiting for permission, a Codex patch before it was applied).
 */
export function diffOpenLine(diff: Diff): number | null {
    if (diff.change !== 'edit' && diff.change !== 'move') return null;
    for (const hunk of diff.hunks) {
        if (!(hunk.newStart > 0)) return null;
        let line = hunk.newStart;
        for (const text of hunk.lines) {
            if (signOf(text) !== ' ') return line;
            line += 1;
        }
    }
    return null;
}

/** The "Show all" button's words: the count when the window holds every line. */
export function showAllDiffLabel(diff: Diff): string {
    return diff.more ? 'Show the whole diff' : `Show all ${String(diffLineCount(diff))} lines`;
}
