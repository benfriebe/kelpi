/**
 * Diffs for the chat (CHAT-VIEW.md §2.1 `Diff`, §1.2 "Diffs", §1.3 "Turns, tools, diffs").
 *
 * Both agents hand over their diffs ready-made, in four shapes, and each becomes the same
 * `Diff`:
 *
 *   - Claude's `structuredPatch`: hunks `{oldStart, oldLines, newStart, newLines, lines}`,
 *     every line already `' '`, `'-'` or `'+'` first. Read field by field, never copied: the
 *     record beside it carries `originalFile`, the whole file before the change, which must
 *     never reach a phone (§4).
 *   - A created (or deleted) file's whole content: every line added (or removed).
 *   - Codex's `unified_diff` text, parsed from its `@@` headers.
 *   - Codex's `apply_patch` grammar (`*** Update File:`), the older form T8 finishes.
 *
 * A window carries at most `TRANSCRIPT_LIMITS.diffLines` lines per file and says `more`; the
 * counts of added and removed lines are always over the whole change, so "+212 −40" is true
 * even when only the first 400 lines came along.
 */

import { TRANSCRIPT_LIMITS } from './limits.js';
import { arr, num, obj, str } from './text.js';
import type { Diff, Hunk } from './types.js';

interface HunkBuilder {
    oldStart: number;
    newStart: number;
    lines: string[];
}

/** Accumulates hunks under a line budget while counting every added and removed line. */
class DiffBuilder {
    private readonly hunks: HunkBuilder[] = [];
    private kept = 0;
    added = 0;
    removed = 0;
    more = false;

    constructor(private readonly maxLines: number) {}

    hunk(oldStart: number, newStart: number): void {
        if (this.kept >= this.maxLines) {
            this.more = true;
            return;
        }
        this.hunks.push({ oldStart, newStart, lines: [] });
    }

    line(line: string): void {
        const mark = line[0];
        if (mark === '+') this.added += 1;
        else if (mark === '-') this.removed += 1;
        else if (mark !== ' ') return;
        if (this.kept >= this.maxLines) {
            this.more = true;
            return;
        }
        const current = this.hunks[this.hunks.length - 1];
        if (current === undefined) return;
        current.lines.push(line);
        this.kept += 1;
    }

    build(path: string, change: Diff['change']): Diff {
        const hunks: Hunk[] = this.hunks
            .filter((h) => h.lines.length > 0)
            .map((h) => ({ oldStart: h.oldStart, newStart: h.newStart, lines: h.lines }));
        return { path, change, added: this.added, removed: this.removed, hunks, more: this.more };
    }
}

/** Calls `each` for every line of `text` without splitting it into an array. */
function forEachLine(text: string, each: (line: string) => void): void {
    let start = 0;
    while (start <= text.length) {
        const nl = text.indexOf('\n', start);
        const end = nl === -1 ? text.length : nl;
        const line = text.charCodeAt(end - 1) === 13 ? text.slice(start, end - 1) : text.slice(start, end);
        if (nl === -1) {
            if (line !== '') each(line);
            return;
        }
        each(line);
        start = nl + 1;
    }
}

/** Claude's `structuredPatch`. Null when the value is not a list of hunks. */
export function diffFromStructuredPatch(
    path: string,
    patch: unknown,
    change: Diff['change'] = 'edit',
    maxLines: number = TRANSCRIPT_LIMITS.diffLines
): Diff | null {
    if (!Array.isArray(patch)) return null;
    const builder = new DiffBuilder(maxLines);
    for (const raw of patch) {
        const hunk = obj(raw);
        if (hunk === undefined) continue;
        builder.hunk(num(hunk.oldStart) ?? 0, num(hunk.newStart) ?? 0);
        for (const line of arr(hunk.lines)) {
            const text = str(line);
            if (text !== undefined) builder.line(text);
        }
    }
    return builder.build(path, change);
}

/** A whole file created (every line added) or deleted (every line removed). */
export function diffFromContent(
    path: string,
    content: string,
    change: 'create' | 'delete',
    maxLines: number = TRANSCRIPT_LIMITS.diffLines
): Diff {
    const builder = new DiffBuilder(maxLines);
    const mark = change === 'create' ? '+' : '-';
    builder.hunk(change === 'create' ? 0 : 1, change === 'create' ? 1 : 0);
    forEachLine(content, (line) => builder.line(mark + line));
    return builder.build(path, change);
}

/**
 * An Edit's `old_string` and `new_string` as a diff without line numbers (0 means unknown).
 * This is what the pending card shows while the call waits for permission (§5.4), before any
 * `structuredPatch` exists.
 */
export function diffFromStrings(
    path: string,
    oldText: string,
    newText: string,
    maxLines: number = TRANSCRIPT_LIMITS.diffLines
): Diff {
    const builder = new DiffBuilder(maxLines);
    builder.hunk(0, 0);
    forEachLine(oldText, (line) => builder.line(`-${line}`));
    forEachLine(newText, (line) => builder.line(`+${line}`));
    return builder.build(path, 'edit');
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Codex's `unified_diff` text. File headers (`---`, `+++`) before the first hunk are skipped. */
export function diffFromUnified(
    path: string,
    text: string,
    change: Diff['change'] = 'edit',
    maxLines: number = TRANSCRIPT_LIMITS.diffLines
): Diff {
    const builder = new DiffBuilder(maxLines);
    let inHunk = false;
    forEachLine(text, (line) => {
        const header = HUNK_HEADER.exec(line);
        if (header !== null) {
            builder.hunk(Number(header[1]), Number(header[2]));
            inHunk = true;
            return;
        }
        if (inHunk) builder.line(line);
    });
    return builder.build(path, change);
}

/** One file's change from an `apply_patch` input. */
export interface PatchFileChange {
    readonly path: string;
    readonly change: Diff['change'];
    readonly diff: Diff;
}

/**
 * Codex's patch grammar (`*** Begin Patch` … `*** End Patch`), one entry per file. Its hunks
 * carry no line numbers, so `oldStart` and `newStart` are 0. A move is reported under its new
 * path with `change: 'move'`.
 */
export function diffsFromApplyPatch(patch: string, maxLines: number = TRANSCRIPT_LIMITS.diffLines): PatchFileChange[] {
    const out: PatchFileChange[] = [];
    let current: { path: string; change: Diff['change']; builder: DiffBuilder } | null = null;
    const flush = (): void => {
        if (current !== null) out.push({ path: current.path, change: current.change, diff: current.builder.build(current.path, current.change) });
        current = null;
    };
    forEachLine(patch, (line) => {
        if (line.startsWith('*** ')) {
            const add = /^\*\*\* Add File: (.+)$/.exec(line);
            const del = /^\*\*\* Delete File: (.+)$/.exec(line);
            const upd = /^\*\*\* Update File: (.+)$/.exec(line);
            const move = /^\*\*\* Move to: (.+)$/.exec(line);
            if (add !== null || del !== null || upd !== null) {
                flush();
                const path = (add ?? del ?? upd)?.[1]?.trim() ?? '';
                const change: Diff['change'] = add !== null ? 'create' : del !== null ? 'delete' : 'edit';
                const builder = new DiffBuilder(maxLines);
                builder.hunk(change === 'create' ? 0 : 1, change === 'delete' ? 0 : 1);
                current = { path, change, builder };
            } else if (move !== null && current !== null) {
                const c = current as { path: string; change: Diff['change']; builder: DiffBuilder };
                c.path = move[1]?.trim() ?? c.path;
                c.change = 'move';
            }
            return;
        }
        if (current === null) return;
        const c = current as { path: string; change: Diff['change']; builder: DiffBuilder };
        if (line.startsWith('@@')) {
            c.builder.hunk(0, 0);
            return;
        }
        c.builder.line(line);
    });
    flush();
    return out;
}
