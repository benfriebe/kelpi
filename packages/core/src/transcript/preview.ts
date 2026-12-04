/**
 * The output preview of a tool call (CHAT-VIEW.md §2.1 `OutputPreview`, C3).
 *
 * C3 settled how much of a result a phone gets without asking: the first 12 lines (at most
 * 2 KB) and, when there is more, the last 4, because the end of a test run or a build is where
 * the verdict is. Everything else is a `transcript-item` request away.
 *
 * Outputs reach megabytes (Claude's Bash results run to 47 KB at the p100 of the survey, a
 * Codex `aggregated_output` can be far larger), so this never splits the whole string: it
 * counts newlines with `indexOf`, slices the head and the tail, and caps both.
 */

import { TRANSCRIPT_LIMITS } from './limits.js';
import { capUtf8 } from './text.js';
import type { OutputPreview } from './types.js';

/** ANSI CSI and OSC sequences: colour codes in command output would show as noise. */
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

export function stripAnsi(text: string): string {
    return text.includes('\x1b') ? text.replace(ANSI, '') : text;
}

export function outputPreview(text: string, exitCode: number | null): OutputPreview {
    const body = text.endsWith('\n') ? text.slice(0, text.endsWith('\r\n') ? -2 : -1) : text;
    if (body === '') return { head: '', tail: null, lines: 0, exitCode, more: false };

    let lines = 1;
    for (let at = body.indexOf('\n'); at !== -1; at = body.indexOf('\n', at + 1)) lines += 1;

    const headLines = TRANSCRIPT_LIMITS.previewHeadLines;
    const tailLines = TRANSCRIPT_LIMITS.previewTailLines;

    let headEnd = body.length;
    let seen = 0;
    for (let at = body.indexOf('\n'); at !== -1; at = body.indexOf('\n', at + 1)) {
        seen += 1;
        if (seen === headLines) {
            headEnd = at;
            break;
        }
    }
    const head = capUtf8(stripAnsi(body.slice(0, headEnd)), TRANSCRIPT_LIMITS.previewHeadBytes);

    let tail: string | null = null;
    let tailCut = false;
    if (lines > headLines) {
        const want = Math.min(tailLines, lines - headLines);
        let start = body.length;
        for (let i = 0; i < want; i += 1) {
            const nl = body.lastIndexOf('\n', start - 1);
            start = nl;
            if (nl === -1) break;
        }
        const capped = capUtf8(stripAnsi(body.slice(start + 1)), TRANSCRIPT_LIMITS.previewHeadBytes);
        tail = capped.text;
        tailCut = capped.cut;
    }

    return {
        head: head.text.replace(/\r$/gm, ''),
        tail: tail === null ? null : tail.replace(/\r$/gm, ''),
        lines,
        exitCode,
        more: lines > headLines + tailLines || head.cut || tailCut
    };
}
