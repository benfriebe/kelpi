/**
 * The Text view's rules, as pure functions: cleaning what `pane-capture` returns, finding the last
 * command's output, Find, and the text size kept on the phone (DESIGN.md 3.4 "Text", 4.3).
 *
 * WHAT THE CAPTURE ALREADY IS. `pane-capture` reads the daemon's headless emulator
 * (`daemon/src/term/service.ts` `readRegion`), which joins every row xterm marked `isWrapped` onto
 * the row before it. So the text arrives as LOGICAL lines: a line the program printed is one line
 * here however many rows it wrapped to on the desktop, and the phone reflows it with
 * `white-space: pre-wrap`. Hard newlines the program printed stay hard. It is plain text (cell
 * characters, no SGR), with trailing blank lines dropped. The join is faithful: xterm trims only
 * cells nothing was ever written to, so a wrap that fell on a printed space keeps it (measured on
 * the sandbox daemon: 79 `a`s, a space and `bbbb` at 80 columns capture as one 84-character line).
 *
 * The limit is upstream of the capture: a TUI that lays out its own text (Claude Code and Codex
 * draw with Ink and ratatui, which wrap a paragraph themselves and move the cursor to start each
 * row) leaves no soft wraps to join, so its paragraphs come back as rows of the width the pane had
 * when they were drawn. Nothing in the capture tells those rows from real lines; docs/phone-ui.md
 * ("The Text view") says what the daemon would need.
 */

/**
 * Escape sequences and stray control characters, in case a capture ever carries them (today's
 * does not: it is read cell by cell). CSI and OSC first, then the ESC sequences with intermediate
 * bytes (a charset choice such as `ESC ( B`), then any other two-byte ESC sequence, then the C0
 * controls other than tab and newline, and DEL.
 */
const ANSI_PATTERN = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[ -/]+[0-~]|\u001b[@-Z\\-_]|[\u0000-\u0008\u000b-\u001f\u007f]/gu;

export function stripAnsi(text: string): string {
    return text.replace(/\r\n?/gu, '\n').replace(ANSI_PATTERN, '');
}

// ── Copy last output ────────────────────────────────────────────────────────────────────────────

/**
 * The prompt glyphs a shell line can end its prompt with: `$` (bash, sh), `%` (zsh), `#` (root),
 * `❯` (starship, pure), `➜` (oh-my-zsh's default theme), `λ` and `»`.
 */
const PROMPT_AT = /^(.{0,80}?)([$%#❯➜λ»])(?=\s|$)/u;
/** Glyphs that are a prompt on their own at the start of a line. A bare `#` is a comment or a heading. */
const BARE_GLYPHS = new Set(['$', '%', '❯', '➜', 'λ', '»']);

/** Most words a prompt puts in front of its glyph (`(venv) ben@studio ~/api`). More is prose. */
const MAX_PROMPT_WORDS = 4;

/**
 * Whether the text in front of a prompt glyph reads like a prompt: at most four words, one of
 * which names a user at a host (`ben@studio`), a host and its folder (`studio:api`, macOS bash's
 * default), or a path the prefix ends in (`~/code`, `/srv`); or a shell's version tag
 * (`bash-5.2`); or only a virtualenv's `(name)`. Prose with a `$` or `%` in it ("costs 5 %") has
 * none of these.
 */
function promptContext(prefix: string): boolean {
    const trimmed = prefix.trim();
    if (trimmed === '') return true;
    const words = trimmed.split(/\s+/u);
    if (words.length > MAX_PROMPT_WORDS) return false;
    if (/^\([^)]*\)$/u.test(trimmed)) return true;
    if (/^(?:ba|z|da|k|fi)?sh-\d/u.test(trimmed)) return true;
    // `host:folder`, but not a URL's `scheme://`.
    if (words.some((word) => word.includes('@') || /^[\w.-]+:(?!\/\/)[\w.~/-]*$/u.test(word))) return true;
    return /^[~/]/u.test(words[words.length - 1] ?? '');
}

/**
 * A shell prompt line, by a simple rule (documented in docs/phone-ui.md):
 *
 *   - within its first 80 characters the line has a prompt glyph followed by a space or the end
 *     of the line;
 *   - and what comes before that glyph is nothing at all (the glyph starts the line, and is not
 *     `#`), or is at most four words with a
 *     `user@host`, a `host:folder` or a trailing path among them, or is a shell's version tag or a
 *     virtualenv's `(name)`.
 *
 * So `$ ls`, `ben@studio paddock % ls`, `studio:api ben$ make`, `user@box:~/api$ make`,
 * `root@box:/# `, `❯ ls`, `➜  api git:(main) ✗` and `(venv) ~/api $` are prompts, and
 * `# Heading`, `> quoted`, `$5`, `costs 5 % more` and a box-drawn `│ ❯ 1. Yes` are not.
 */
export function isPromptLine(line: string): boolean {
    const match = PROMPT_AT.exec(line);
    if (match === null) return false;
    const prefix = match[1] ?? '';
    const glyph = match[2] ?? '';
    // A bare glyph is a prompt only at the start of the line: indented, it is usage text
    // (`  $ npm install`), curl's `  % Total` header, or a menu's `❯ 1. Yes`.
    if (prefix.trim() === '') return prefix === '' && BARE_GLYPHS.has(glyph);
    return promptContext(prefix);
}

/** How many lines the fallback takes when no screen capture is at hand. */
export const FALLBACK_LINES = 40;

export interface LastOutput {
    readonly text: string;
    /** `prompt` when the rule found the output; `screen` when it fell back to the last screenful. */
    readonly from: 'prompt' | 'screen';
    readonly lines: number;
}

function trimBlankEdges(lines: readonly string[]): readonly string[] {
    let start = 0;
    let end = lines.length;
    while (start < end && (lines[start] ?? '').trim() === '') start += 1;
    while (end > start && (lines[end - 1] ?? '').trim() === '') end -= 1;
    return lines.slice(start, end);
}

/**
 * "Copy last output": the text after the last shell prompt line.
 *
 *   - When the last line is itself a prompt (the shell is waiting), the output is what the
 *     command before it printed: the lines between the last two prompt lines.
 *   - When it is not (a command is still running, like `node --test --watch`), the output is
 *     everything after the last prompt line.
 *   - With no prompt line, or nothing between them, it falls back to the last screenful: `screen`
 *     (the viewport capture) when given, else the last `FALLBACK_LINES` lines. A shell that ran
 *     `clear` before the command lands here, because the clear took the command's own prompt line
 *     with it.
 *
 * The prompt line itself, command and all, is never part of the output, and neither is the idle
 * prompt at the foot of a fallback screen. A screen that is ONLY that prompt (a fresh shell, or a
 * command that has printed nothing yet) has nothing to copy: the text comes back empty, and the
 * caller says so rather than putting a prompt on the clipboard.
 */
export function lastOutput(text: string, screen: string | null): LastOutput {
    const lines = trimBlankEdges(text.split('\n'));
    const prompts: number[] = [];
    lines.forEach((line, index) => {
        if (isPromptLine(line)) prompts.push(index);
    });
    const last = prompts[prompts.length - 1];
    let output: readonly string[] = [];
    if (last !== undefined) {
        if (last === lines.length - 1) {
            const previous = prompts[prompts.length - 2];
            if (previous !== undefined) output = trimBlankEdges(lines.slice(previous + 1, last));
        } else {
            output = trimBlankEdges(lines.slice(last + 1));
        }
    }
    if (output.length > 0) return { text: output.join('\n'), from: 'prompt', lines: output.length };
    let fallback = screen === null ? lines.slice(-FALLBACK_LINES) : trimBlankEdges(screen.split('\n'));
    if (fallback.length > 0 && isPromptLine(fallback[fallback.length - 1] ?? '')) fallback = trimBlankEdges(fallback.slice(0, -1));
    return { text: fallback.join('\n'), from: 'screen', lines: fallback.length };
}

// ── Find ────────────────────────────────────────────────────────────────────────────────────────

/** Matches beyond this are not marked: a one-letter query over 10 000 lines would mark them all. */
export const MAX_MATCHES = 2000;

export interface TextMatch {
    readonly start: number;
    readonly end: number;
}

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** Every case-insensitive occurrence of `query`, in order, at most `MAX_MATCHES`. */
export function findMatches(text: string, query: string): readonly TextMatch[] {
    if (query === '') return [];
    const pattern = new RegExp(escapeRegExp(query), 'giu');
    const matches: TextMatch[] = [];
    for (const match of text.matchAll(pattern)) {
        const start = match.index;
        matches.push({ start, end: start + match[0].length });
        if (matches.length >= MAX_MATCHES) break;
    }
    return matches;
}

export interface TextSegment {
    readonly text: string;
    /** The match's index, or null for plain text between matches. */
    readonly match: number | null;
}

/** The text cut at the matches, for rendering each match as its own element. */
export function segmentText(text: string, matches: readonly TextMatch[]): readonly TextSegment[] {
    if (matches.length === 0) return [{ text, match: null }];
    const segments: TextSegment[] = [];
    let at = 0;
    matches.forEach((match, index) => {
        if (match.start > at) segments.push({ text: text.slice(at, match.start), match: null });
        segments.push({ text: text.slice(match.start, match.end), match: index });
        at = match.end;
    });
    if (at < text.length) segments.push({ text: text.slice(at), match: null });
    return segments;
}

/** The next match index, wrapping at either end. */
export function stepMatch(current: number, count: number, direction: 1 | -1): number {
    if (count === 0) return 0;
    return (((current + direction) % count) + count) % count;
}

// ── Box-drawn frames ────────────────────────────────────────────────────────────────────────────

/**
 * A TUI draws a frame (Claude Code's permission box, a table, a rule) as wide as the pane it was
 * drawn in, so on a phone every border line is wider than the screen and `pre-wrap` folds each one
 * onto a line of its own: the frame comes apart into a ladder of dashes. The view keeps such a
 * frame whole instead. A run of consecutive FRAME LINES that holds at least one EDGE is drawn as a
 * block that does not wrap and scrolls sideways on its own; everything around it still reflows.
 *
 *   - an EDGE is a line whose non-space characters are at least half box drawing (U+2500 to
 *     U+257F: `╭╮╰╯│─┌┐└┘├┤┬┴┼` and friends), three or more of them: a frame's top or bottom, a
 *     table's rule, a horizontal rule;
 *   - a FRAMED line starts and ends (spaces aside) with a vertical bar (`│┃║`): a frame's side.
 *
 * A run with no edge (two `│ a │` lines on their own) is left to wrap: without an edge nothing
 * says it is a frame.
 */
const BOX_CHAR = /[\u2500-\u257F]/u;
const VERTICAL_BAR = /^[│┃║╎╏┆┇┊┋]$/u;
const MIN_EDGE_CHARS = 3;

export function isFrameEdge(line: string): boolean {
    const chars = [...line.replace(/\s/gu, '')];
    if (chars.length < MIN_EDGE_CHARS) return false;
    const box = chars.filter((char) => BOX_CHAR.test(char)).length;
    return box >= MIN_EDGE_CHARS && box * 2 >= chars.length;
}

export function isFramedLine(line: string): boolean {
    const chars = [...line.trim()];
    if (chars.length < 2) return false;
    return VERTICAL_BAR.test(chars[0] ?? '') && VERTICAL_BAR.test(chars[chars.length - 1] ?? '');
}

/** A stretch of the text: `frame` blocks keep their lines whole; the rest reflows. */
export interface TextBlock {
    readonly start: number;
    readonly end: number;
    readonly frame: boolean;
}

/**
 * The text cut into reflowing stretches and frames, covering it end to end. A frame block runs
 * from its first line's start to its last line's end; the newlines either side of it stay in the
 * reflowing stretches, so the frame sits on lines of its own and copying a selection that crosses
 * it gives back exactly the text that was captured.
 */
export function textBlocks(text: string): readonly TextBlock[] {
    const lines = text.split('\n');
    const starts: number[] = [];
    let at = 0;
    for (const line of lines) {
        starts.push(at);
        at += line.length + 1;
    }
    const frames: { start: number; end: number }[] = [];
    let index = 0;
    while (index < lines.length) {
        const line = lines[index] ?? '';
        if (!isFrameEdge(line) && !isFramedLine(line)) {
            index += 1;
            continue;
        }
        let last = index;
        let edge = isFrameEdge(line);
        while (last + 1 < lines.length && (isFrameEdge(lines[last + 1] ?? '') || isFramedLine(lines[last + 1] ?? ''))) {
            last += 1;
            if (isFrameEdge(lines[last] ?? '')) edge = true;
        }
        if (edge) frames.push({ start: starts[index] ?? 0, end: (starts[last] ?? 0) + (lines[last] ?? '').length });
        index = last + 1;
    }
    const blocks: TextBlock[] = [];
    let cursor = 0;
    for (const frame of frames) {
        if (frame.start > cursor) blocks.push({ start: cursor, end: frame.start, frame: false });
        blocks.push({ start: frame.start, end: frame.end, frame: true });
        cursor = frame.end;
    }
    if (cursor < text.length || blocks.length === 0) blocks.push({ start: cursor, end: text.length, frame: false });
    return blocks;
}

export interface SegmentBlock {
    readonly frame: boolean;
    readonly segments: readonly TextSegment[];
}

/**
 * The Find segments (`segmentText`) cut again at the block edges, so a match inside a frame is
 * marked inside the frame's own scroller. A match that straddles an edge is cut in two, both
 * halves keeping its index, so stepping to it still lands on it.
 */
export function segmentBlocks(text: string, segments: readonly TextSegment[]): readonly SegmentBlock[] {
    const blocks = textBlocks(text);
    const out: { frame: boolean; segments: TextSegment[] }[] = blocks.map((block) => ({ frame: block.frame, segments: [] }));
    let which = 0;
    let offset = 0;
    for (const segment of segments) {
        const end = offset + segment.text.length;
        let from = offset;
        while (from < end) {
            while (which < blocks.length - 1 && (blocks[which]?.end ?? 0) <= from) which += 1;
            const blockEnd = which === blocks.length - 1 ? end : Math.min(end, blocks[which]?.end ?? end);
            const cut = blockEnd > from ? blockEnd : end;
            out[which]?.segments.push({ text: segment.text.slice(from - offset, cut - offset), match: segment.match });
            from = cut;
        }
        offset = end;
    }
    return out;
}

// ── Text size ───────────────────────────────────────────────────────────────────────────────────

export const TEXT_SIZE_KEY = 'kelpi.phone.text-view.size';
export const TEXT_SIZE_DEFAULT = 14;
export const TEXT_SIZE_MIN = 10;
export const TEXT_SIZE_MAX = 24;

export interface TextSizeStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

export function clampTextSize(size: number): number {
    if (!Number.isFinite(size)) return TEXT_SIZE_DEFAULT;
    return Math.min(TEXT_SIZE_MAX, Math.max(TEXT_SIZE_MIN, Math.round(size)));
}

/** The size this phone last chose, kept on the phone and never in daemon state. */
export function readTextSize(storage: TextSizeStorage | null): number {
    try {
        const raw = storage?.getItem(TEXT_SIZE_KEY);
        return raw === null || raw === undefined ? TEXT_SIZE_DEFAULT : clampTextSize(Number(raw));
    } catch {
        return TEXT_SIZE_DEFAULT;
    }
}

export function writeTextSize(storage: TextSizeStorage | null, size: number): void {
    try {
        storage?.setItem(TEXT_SIZE_KEY, String(clampTextSize(size)));
    } catch {
        // Blocked or full storage: the size holds for this page only.
    }
}

// ── Scrolling ───────────────────────────────────────────────────────────────────────────────────

/** How close to the end still counts as "at the bottom", in CSS px (a line and a bit). */
export const BOTTOM_SLACK_PX = 32;

export function isAtBottom(box: { readonly scrollTop: number; readonly scrollHeight: number; readonly clientHeight: number }): boolean {
    return box.scrollHeight - box.scrollTop - box.clientHeight <= BOTTOM_SLACK_PX;
}
