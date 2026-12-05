/**
 * What a tool row says besides its summary: the trailing fact on the right ("4 passed", "+2 −1",
 * "lines 40 to 82"), the first line of a failure, the icon for its kind, the C3 head and tail of
 * its output, and the name a screen reader hears.
 *
 * The summary itself ("Edited grazing.js") is the daemon's (§2.2, T1's summaries). These are the
 * phone's own readings of the item, so they live here, pure, with the rules spelled out:
 *
 *   - the fact is the one number that answers "did it work, and how much": the test counts when a
 *     command printed a test summary, else its exit code and time, the lines a Write or Edit added
 *     and removed, the span a partial Read covered, what a search found, a subagent's steps;
 *   - a failure keeps its one-line row and shows its first error line under it without opening
 *     (C3), so "Ran npm test" in red says why without a tap;
 *   - an opened row shows the input, the first 12 and last 4 lines of output, and "Show all 240
 *     lines" for the rest (C3, §3.6). The daemon already cuts the preview to that size; the phone
 *     cuts again, so a daemon that sends more (a bug, an older build) still costs one row;
 *   - a file step is a row with its file's kind for its icon (§5.2 "File cards"), and one with
 *     no diff to show (a Read, a change whose diff never came) opens the file in the viewer.
 */

import type { FileRef, OutputPreview, ToolItem, ToolKind } from '@kelpi/core/transcript';

import { baseName, folderOf, formatDuration, formatRunTime, plural, type ChatFileKind, fileKind } from './format';

// ── The summary's emphasis ───────────────────────────────────────────────────────────────

export interface SummaryPart {
    readonly text: string;
    /** Drawn in the row's strong weight: the file, the command, the quoted search. */
    readonly strong: boolean;
}

/**
 * Verbs whose object is a list of files, split on ", " so the names are strong and the commas
 * are not ("Read **plan.js**, **rotation.js**", the Codex mockup).
 */
const FILE_VERBS = /^(Read|Reading|Edited|Editing|Created|Creating|Wrote|Writing|Viewed|Viewing|Deleted|Deleting|Moved|Moving|Opened|Opening)\s+(.+)$/;

/** Verbs whose whole object is one strong run (a command line may hold commas). */
const OBJECT_VERBS = /^(Ran|Running|Fetched|Fetching|Used|Using|Took a browser screenshot of|Taking a browser screenshot of)\s+(.+)$/;

/**
 * The summary in parts, the object strong as the mockups draw it: "Edited **grazing.js**",
 * "Ran **npm test**", "Searched for **"nextMove"**". A summary none of the rules knows is one
 * plain run, which is always correct, only less emphatic.
 */
export function summaryParts(summary: string): readonly SummaryPart[] {
    const quoted = /"[^"]+"/.exec(summary);
    if (quoted !== null) {
        const before = summary.slice(0, quoted.index);
        const after = summary.slice(quoted.index + quoted[0].length);
        return [
            ...(before === '' ? [] : [{ text: before, strong: false }]),
            { text: quoted[0], strong: true },
            ...(after === '' ? [] : [{ text: after, strong: false }])
        ];
    }
    const files = FILE_VERBS.exec(summary);
    if (files !== null) {
        const verb = files[1] ?? '';
        const names = (files[2] ?? '').split(', ');
        const parts: SummaryPart[] = [{ text: `${verb} `, strong: false }];
        names.forEach((name, index) => {
            if (index > 0) parts.push({ text: ', ', strong: false });
            parts.push({ text: name, strong: true });
        });
        return parts;
    }
    const object = OBJECT_VERBS.exec(summary);
    if (object !== null) return [{ text: `${object[1] ?? ''} `, strong: false }, { text: object[2] ?? '', strong: true }];
    return [{ text: summary, strong: false }];
}

/** How many files a summary names after its verb ("Read plan.js, rotation.js" names two). */
function namedFiles(summary: string): number {
    const files = FILE_VERBS.exec(summary);
    return files === null ? 0 : (files[2] ?? '').split(', ').length;
}

// ── The output, C3 ───────────────────────────────────────────────────────────────────────

/** C3 and §3.6: the opened row's first lines and last lines. */
export const OUTPUT_HEAD_LINES = 12;
export const OUTPUT_TAIL_LINES = 4;
export const OUTPUT_HEAD_CHARS = 2048;

export interface OutputView {
    readonly head: readonly string[];
    /** Lines between the head and the tail that are not shown (0 when the two meet). */
    readonly hidden: number;
    readonly tail: readonly string[];
    /** The whole output's length in lines, for "Show all 240 lines". */
    readonly lines: number;
    /** Whether there is more than is shown, so "Show all" is offered. */
    readonly showAll: boolean;
}

function splitLines(text: string): string[] {
    if (text === '') return [];
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    // A trailing newline ends the last line; it does not start an empty one.
    if (lines.at(-1) === '') lines.pop();
    return lines;
}

/**
 * The head and tail of a command's output as the opened row shows them. The head is cut to 12
 * lines and 2 KB, and the tail to its last 4 lines, whatever the daemon sent.
 */
export function outputView(output: OutputPreview): OutputView {
    let head = splitLines(output.head).slice(0, OUTPUT_HEAD_LINES);
    let chars = 0;
    const kept: string[] = [];
    for (const line of head) {
        if (chars + line.length > OUTPUT_HEAD_CHARS) {
            kept.push(line.slice(0, Math.max(0, OUTPUT_HEAD_CHARS - chars)));
            break;
        }
        kept.push(line);
        chars += line.length + 1;
    }
    head = kept;
    const tail = output.tail === null ? [] : splitLines(output.tail).slice(-OUTPUT_TAIL_LINES);
    const lines = Math.max(output.lines, head.length + tail.length);
    const hidden = Math.max(0, lines - head.length - tail.length);
    return { head, hidden, tail, lines, showAll: output.more || hidden > 0 };
}

// ── Failures ─────────────────────────────────────────────────────────────────────────────

const ERROR_LINE = /\b(error|errors|failed|failure|fatal|exception|panic|traceback|not ok|cannot|denied|refused|no such file)\b|✗|✖|ERR!/i;

/**
 * The line a failed row shows under itself (C3): the first output line that reads as an error,
 * else the first line that says anything, else nothing.
 */
export function firstErrorLine(item: Pick<ToolItem, 'status' | 'output'>): string | null {
    if (item.status !== 'error' || item.output === undefined) return null;
    const lines = [...splitLines(item.output.head), ...(item.output.tail === null ? [] : splitLines(item.output.tail))]
        .map((line) => line.trim())
        .filter((line) => line !== '');
    const error = lines.find((line) => ERROR_LINE.test(line));
    return error ?? lines[0] ?? null;
}

// ── Test counts ──────────────────────────────────────────────────────────────────────────

export interface TestCounts {
    readonly passed: number;
    readonly failed: number;
}

/**
 * The counts a test runner printed in the output the row holds, read from the end (where every
 * runner puts its summary). Understood: TAP's `# pass 4` and `# fail 0` (node --test), "4
 * passing" and "1 failing" (mocha), and a line with "N passed" or "N failed" (jest's "Tests:",
 * vitest's "Tests", pytest, cargo's "test result"). Vitest's "Test Files" line counts files, not
 * tests, so it is skipped. Null when no runner's summary is there.
 */
export function testCounts(output: OutputPreview | undefined): TestCounts | null {
    if (output === undefined) return null;
    const lines = [...splitLines(output.head), ...(output.tail === null ? [] : splitLines(output.tail))];
    let tapPass: number | null = null;
    let tapFail: number | null = null;
    for (const line of lines) {
        const pass = /^#\s*pass\s+(\d+)\s*$/i.exec(line.trim());
        if (pass !== null) tapPass = Number(pass[1]);
        const fail = /^#\s*fail\s+(\d+)\s*$/i.exec(line.trim());
        if (fail !== null) tapFail = Number(fail[1]);
    }
    if (tapPass !== null || tapFail !== null) return { passed: tapPass ?? 0, failed: tapFail ?? 0 };
    const count = (line: string, words: RegExp): number | null => {
        if (/test files/i.test(line)) return null;
        const match = words.exec(line);
        return match === null ? null : Number(match[1]);
    };
    const PASSED = /(\d+)\s+(?:passed|passing)\b/i;
    const FAILED = /(\d+)\s+(?:failed|failing)\b/i;
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index] ?? '';
        let passed = count(line, PASSED);
        let failed = count(line, FAILED);
        if (passed === null && failed === null) continue;
        // Mocha prints "4 passing" and "1 failing" on lines of their own: look a few lines up
        // for the half this line does not have.
        for (let above = index - 1; above >= Math.max(0, index - 3); above -= 1) {
            const earlier = lines[above] ?? '';
            passed ??= count(earlier, PASSED);
            failed ??= count(earlier, FAILED);
        }
        return { passed: passed ?? 0, failed: failed ?? 0 };
    }
    return null;
}

// ── The trailing fact ────────────────────────────────────────────────────────────────────

export type ToolFact =
    /** Lines a change added and removed, drawn green and red ("+2 −1", or "+14" for a new file). */
    | { readonly kind: 'delta'; readonly added: number; readonly removed: number | null }
    /** Words, in the row's dim colour, or red for a failure. */
    | { readonly kind: 'text'; readonly text: string; readonly tone: 'plain' | 'error' };

/**
 * The fact on the right of a row (§2.2's "Meta on the right"). `now` is only read for a running
 * row, whose fact is its live timer.
 */
export function toolFact(item: ToolItem, now: number): ToolFact | null {
    switch (item.status) {
        case 'running':
            return { kind: 'text', text: formatDuration(Math.max(0, now - item.at)), tone: 'plain' };
        case 'pending-permission':
            return { kind: 'text', text: 'Waiting for you', tone: 'plain' };
        case 'denied':
            return { kind: 'text', text: 'You said no', tone: 'plain' };
        case 'interrupted':
            return { kind: 'text', text: 'Stopped', tone: 'plain' };
        case 'ok':
        case 'error':
            return doneFact(item);
    }
}

function doneFact(item: ToolItem): ToolFact | null {
    const failed = item.status === 'error';
    switch (item.tool) {
        case 'edit':
        case 'write':
            if (item.diff === undefined) return failed ? { kind: 'text', text: 'failed', tone: 'error' } : null;
            return { kind: 'delta', added: item.diff.added, removed: item.diff.change === 'create' ? null : item.diff.removed };
        case 'image-view':
            // The picture under the row says what it is; a folder beside it would be noise.
            return failed ? { kind: 'text', text: 'failed', tone: 'error' } : null;
        case 'read': {
            if (item.file?.lines !== undefined) {
                return { kind: 'text', text: `lines ${String(item.file.lines.from)} to ${String(item.file.lines.to)}`, tone: 'plain' };
            }
            const named = namedFiles(item.summary);
            if (named > 1) return { kind: 'text', text: plural(named, 'file'), tone: 'plain' };
            const folder = item.file === undefined ? '' : folderOf(item.file.display);
            return folder === '' ? null : { kind: 'text', text: folder, tone: 'plain' };
        }
        case 'shell': {
            // The daemon's count (T1's `facts.tests`, read from the whole output) first; the
            // phone's own reading of the preview only when the daemon counted nothing.
            const counts = item.facts?.tests ?? testCounts(item.output);
            if (counts !== null && (counts.passed > 0 || counts.failed > 0)) {
                return counts.failed > 0
                    ? { kind: 'text', text: `${String(counts.failed)} failed`, tone: 'error' }
                    : { kind: 'text', text: `${String(counts.passed)} passed`, tone: 'plain' };
            }
            const exit = item.output?.exitCode ?? null;
            const time = item.durationMs === null ? null : formatRunTime(item.durationMs);
            const words = [exit === null ? null : `exit ${String(exit)}`, time].filter((word): word is string => word !== null);
            if (words.length === 0) return failed ? { kind: 'text', text: 'failed', tone: 'error' } : null;
            return { kind: 'text', text: words.join(' · '), tone: failed || (exit !== null && exit !== 0) ? 'error' : 'plain' };
        }
        case 'search': {
            // T1 counts what the result reported (`facts.matches`, `facts.files`); the preview's
            // line count is the fallback, as it is for a daemon that counted nothing.
            if (item.facts?.matches !== undefined) return { kind: 'text', text: item.facts.matches === 0 ? 'no matches' : plural(item.facts.matches, 'match', 'matches'), tone: 'plain' };
            if (item.facts?.files !== undefined) return { kind: 'text', text: item.facts.files === 0 ? 'no matches' : plural(item.facts.files, 'file'), tone: 'plain' };
            if (item.output === undefined) return null;
            const lines = item.output.lines;
            if (lines === 0) return { kind: 'text', text: 'no matches', tone: 'plain' };
            // `path:line:text` is a match per line (rg, grep -n); a bare path per line is a file.
            const matches = /^[^\s:]+:\d+:/m.test(item.output.head);
            return { kind: 'text', text: matches ? plural(lines, 'match', 'matches') : plural(lines, 'file'), tone: 'plain' };
        }
        case 'agent': {
            // §5.2: "Agent: Explore the rotation code · Explore · 41 steps · 2m".
            const steps = item.subagent?.steps ?? null;
            const words = [subagentType(item), steps === null ? null : plural(steps, 'step'), item.durationMs === null ? null : formatDuration(item.durationMs)].filter(
                (word): word is string => word !== null
            );
            if (words.length === 0) return failed ? { kind: 'text', text: 'failed', tone: 'error' } : null;
            return { kind: 'text', text: words.join(' · '), tone: failed ? 'error' : 'plain' };
        }
        case 'fetch':
        case 'question':
        case 'mcp':
        case 'other':
            return failed ? { kind: 'text', text: 'failed', tone: 'error' } : null;
    }
}

/** Subagent types that say nothing a row's summary does not ("Agent: …" already says it is one). */
const GENERIC_SUBAGENT_TYPES: ReadonlySet<string> = new Set(['general-purpose', 'subagent', 'agent', 'default']);

/** The subagent's kind as a row shows it ("Explore"), or null when it is the generic one. */
export function subagentType(item: Pick<ToolItem, 'subagent'>): string | null {
    const type = item.subagent?.type.trim() ?? '';
    return type === '' || GENERIC_SUBAGENT_TYPES.has(type.toLowerCase()) ? null : type;
}

/**
 * What a finished subagent reported, as one line under its row (§5.2, T8: "the parent row shows the
 * subagent's summary and status"): the first line of its result that says something. Null while it
 * runs, when it failed (the error line says why), and when it reported nothing.
 */
export function subagentReport(item: ToolItem): string | null {
    if (item.tool !== 'agent' || item.status !== 'ok' || item.output === undefined) return null;
    for (const raw of item.output.head.split('\n')) {
        const line = raw.replace(/^[#>*\-\s]+/, '').trim();
        if (line !== '' && !/^[`~]{3}/.test(line)) return line.length > 200 ? `${line.slice(0, 199)}…` : line;
    }
    return null;
}

// ── Icons and words ──────────────────────────────────────────────────────────────────────

/**
 * The file a step read or changed (§5.2 "File cards": "Every Read, Write and Edit is a file row"):
 * the Read's, Write's or Edit's `file`, or, for a change that only carried a diff, the diff's
 * path. Null for every other tool, and for a Read that named several files (Codex's `cat a b`).
 */
export function toolFile(item: Pick<ToolItem, 'tool' | 'file' | 'diff'>): FileRef | null {
    if (item.tool !== 'read' && item.tool !== 'write' && item.tool !== 'edit') return null;
    if (item.file !== undefined) return item.file;
    if (item.diff !== undefined) return { path: item.diff.path, display: item.diff.path, viewer: 'text' };
    return null;
}

/**
 * The glyph a row draws for its kind. A file step takes its file's kind (§5.2: doc, table, image,
 * code), the glyph its card's tile has, so a Read, a Write and an Edit of one file look alike.
 */
export type ToolIcon = ChatFileKind | 'pencil' | 'terminal' | 'search' | 'globe' | 'agent' | 'question' | 'plug' | 'plugin';

/** An MCP tool that drives a browser: drawn as the web, as the mockup draws a screenshot. */
const BROWSER_TOOL = /browser|chrome|playwright|puppeteer|webview/i;

export function toolIcon(item: Pick<ToolItem, 'tool' | 'file'> & Partial<Pick<ToolItem, 'diff'>> & { readonly name?: string }): ToolIcon {
    const file = toolFile(item);
    if (file !== null) return fileKind(file);
    switch (item.tool) {
        case 'read':
            return 'doc';
        case 'write':
        case 'edit':
            return 'pencil';
        case 'shell':
            return 'terminal';
        case 'search':
            return 'search';
        case 'fetch':
            return 'globe';
        case 'agent':
            return 'agent';
        case 'question':
            return 'question';
        case 'image-view':
            return 'image';
        case 'mcp':
            return BROWSER_TOOL.test(item.name ?? '') ? 'globe' : 'plug';
        case 'other':
            return 'plugin';
    }
}

const KIND_WORDS: Readonly<Record<ToolKind, string>> = {
    read: 'Read',
    write: 'Write',
    edit: 'Edit',
    shell: 'Command',
    search: 'Search',
    fetch: 'Fetch',
    agent: 'Agent',
    question: 'Question',
    'image-view': 'Image',
    mcp: 'Tool',
    other: 'Tool'
};

/**
 * The word in the pending card's heading, "Waiting for you · Edit". Claude's own tool names are
 * already words ("Edit", "Write"); Codex's are not ("apply_patch", "exec"), and an MCP tool's is
 * a path, so the kind's word is used for everything but an MCP tool, which says its server.
 */
export function toolKindWord(item: Pick<ToolItem, 'tool' | 'name'>): string {
    if (item.tool === 'mcp') {
        const server = /^mcp__([^_]+(?:_[^_]+)*?)__/.exec(item.name)?.[1];
        return server === undefined ? KIND_WORDS.mcp : server;
    }
    return KIND_WORDS[item.tool];
}

/**
 * What a tap on a row does, for its name and for whether it is a button at all: show its diff,
 * its output or its input in place, push a subagent's chat, or push the file viewer on its file.
 */
export type ToolOpens = 'diff' | 'output' | 'input' | 'subagent' | 'file' | null;

/**
 * The thread a subagent row opens: the one its result named, or (T8) for Claude's Agent call still
 * running, the call's own id, which the daemon resolves through the subagent's `.meta.json`
 * (`daemon/src/transcripts/threads.ts`). Null when the row opens no chat.
 */
export function subagentThread(item: ToolItem): string | null {
    if (item.subagent !== undefined) return item.subagent.thread;
    if (item.tool === 'agent' && (item.name === 'Agent' || item.name === 'Task') && (item.status === 'running' || item.status === 'pending-permission') && /^[A-Za-z0-9_-]{1,64}$/.test(item.id)) return item.id;
    return null;
}

/**
 * A row's tap. A file step that finished with no diff to show (a Read, or a Write or Edit whose
 * diff never came) opens its file in the viewer, as its card's tap did (§5.2 "File cards"), at the
 * line a partial Read started at (`viewerOpenLine`); what it read is the file, not a preview of it.
 * An Edit or Write with a diff opens the diff in place, and the diff's header opens the file.
 */
export function toolOpens(item: ToolItem): ToolOpens {
    if (subagentThread(item) !== null) return 'subagent';
    if (item.diff !== undefined) return 'diff';
    if (item.status === 'ok' && toolFile(item) !== null) return 'file';
    if (item.output !== undefined && (item.output.head !== '' || item.output.tail !== null)) return 'output';
    if (item.command !== undefined && item.command !== '') return 'input';
    return null;
}

/**
 * A row's accessible name (§5.6): what happened, its fact in words, and what a tap does.
 * "Edited grazing.js, 2 lines added, 1 removed. Show the diff."
 */
export function toolRowLabel(item: ToolItem, open: boolean): string {
    const now = item.at;
    const words: string[] = [item.summary];
    // A running row's timer is left out: a name that changed every second would be re-read.
    const fact = item.status === 'running' ? null : toolFact(item, now);
    if (item.status === 'running') words.push('running');
    if (fact?.kind === 'delta') {
        words.push(fact.removed === null ? `${plural(fact.added, 'line')} added` : `${plural(fact.added, 'line')} added, ${String(fact.removed)} removed`);
    } else if (fact?.kind === 'text') {
        words.push(fact.text);
    }
    if (item.status === 'error') {
        const error = firstErrorLine(item);
        words.push(error === null ? 'failed' : `failed: ${error}`);
    }
    const opens = toolOpens(item);
    const action =
        opens === 'diff'
            ? open
                ? 'Hide the diff.'
                : 'Show the diff.'
            : opens === 'output' || opens === 'input'
              ? open
                  ? 'Hide the output.'
                  : 'Show the output.'
              : opens === 'subagent'
                ? "Open the subagent's chat."
                : opens === 'file'
                  ? openFileWords(item)
                  : '';
    return `${words.join(', ')}.${action === '' ? '' : ` ${action}`}`;
}

/** "Open the file.", or where a partial Read started, "Open the file at line 40." */
function openFileWords(item: ToolItem): string {
    const from = toolFile(item)?.lines?.from;
    return from === undefined ? 'Open the file.' : `Open the file at line ${String(from)}.`;
}

/** A file's name for a row or card: the display path's last segment. */
export function fileTitle(display: string): string {
    return baseName(display);
}
