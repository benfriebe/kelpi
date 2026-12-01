import { describe, expect, it } from 'vitest';

import {
    FALLBACK_LINES,
    MAX_MATCHES,
    TEXT_SIZE_DEFAULT,
    TEXT_SIZE_KEY,
    TEXT_SIZE_MAX,
    TEXT_SIZE_MIN,
    clampTextSize,
    findMatches,
    isAtBottom,
    isFrameEdge,
    isFramedLine,
    isPromptLine,
    lastOutput,
    readTextSize,
    segmentBlocks,
    segmentText,
    stepMatch,
    stripAnsi,
    textBlocks,
    writeTextSize
} from './text-view';
import { createMemoryStorage } from './testing';

describe('cleaning a capture', () => {
    it('drops colour, cursor and title sequences and stray controls, and keeps tabs and newlines', () => {
        const raw = '\u001b[32m✔\u001b[0m passed\r\n\u001b]0;title\u0007\u001b[2Kline\ttwo\u0008\u001b(B';
        expect(stripAnsi(raw)).toBe('✔ passed\nline\ttwo');
    });

    it('leaves plain text, which is what pane-capture sends today, alone', () => {
        expect(stripAnsi('ℹ tests 4 · pass 3 · fail 1')).toBe('ℹ tests 4 · pass 3 · fail 1');
    });
});

describe('the prompt rule', () => {
    it.each([
        '$ node --test --watch test/',
        '$',
        'ben@studio paddock-api % git status',
        'user@box:~/api$ make',
        'root@box:/# ',
        '❯ ls',
        '➜  paddock-api git:(main) ✗ ',
        '(venv) ~/api $ pytest',
        'bash-5.2$ echo hi',
        '~/code/kelpi % ',
        // macOS bash's default, `\h:\W \u\$`.
        'werk:notes ben$ sh tests.sh',
        'studio:~ root# '
    ])('reads %j as a prompt', (line) => {
        expect(isPromptLine(line)).toBe(true);
    });

    it.each([
        '# Heading',
        '> quoted reply',
        'costs $5 a month',
        'grew 5 % since last run',
        'Note: the total is 12 % higher',
        'see http://example.com/a $ b',
        '│ ❯ 1. Yes',
        ' ❯ 1. Yes',
        '  $ npm install',
        '  % Total    % Received % Xferd  Average Speed',
        '  at test/grazing.test.js:31:10',
        'ℹ tests 4 · pass 3 · fail 1',
        ''
    ])('does not read %j as a prompt', (line) => {
        expect(isPromptLine(line)).toBe(false);
    });
});

describe('Copy last output', () => {
    it('takes what the last command printed when the shell is back at its prompt', () => {
        const text = ['$ ls', 'old.txt', '$ npm test', '', '> paddock@1.0.0 test', '✔ 12 passed', '', '$ '].join('\n');
        expect(lastOutput(text, null)).toEqual({ text: '> paddock@1.0.0 test\n✔ 12 passed', from: 'prompt', lines: 2 });
    });

    it('is not fooled by usage text in the output', () => {
        const text = ['$ cat README.md', '# Kelpi', 'Install it:', '  $ npm install -g kelpi', 'Then run kelpi.', '$ '].join('\n');
        expect(lastOutput(text, null)).toMatchObject({ from: 'prompt', lines: 4 });
    });

    it('takes everything after the last prompt while a command is still running', () => {
        const text = ['$ node --test --watch test/', '✔ feedOnOffer (0.4ms)', '✖ grazingDays (1.9ms)', 'ℹ watching for file changes…'].join('\n');
        expect(lastOutput(text, null)).toMatchObject({ from: 'prompt', lines: 3 });
        expect(lastOutput(text, null).text.startsWith('✔ feedOnOffer')).toBe(true);
    });

    it('falls back to the screen when there is no prompt, or nothing between two', () => {
        expect(lastOutput('Claude says hello\nand more', 'the screen')).toEqual({ text: 'the screen', from: 'screen', lines: 1 });
        expect(lastOutput('$ clear\n$ ', 'the screen\n\n')).toEqual({ text: 'the screen', from: 'screen', lines: 1 });
    });

    it('leaves the idle prompt out of a fallback screen (a `clear` took the command line with it)', () => {
        const screen = 'old.txt\n✔ 12 passed\n\nstudio:api ben$ ';
        expect(lastOutput(screen, screen)).toEqual({ text: 'old.txt\n✔ 12 passed', from: 'screen', lines: 2 });
    });

    it('has nothing to copy when the screen is the idle prompt alone', () => {
        expect(lastOutput('studio:api ben$ ', 'studio:api ben$ ')).toEqual({ text: '', from: 'screen', lines: 0 });
        // A command that has printed nothing yet is the same: its own line is the prompt.
        expect(lastOutput('$ make', '$ make')).toEqual({ text: '', from: 'screen', lines: 0 });
    });

    it('falls back to the last lines when no screen was read', () => {
        const text = Array.from({ length: 100 }, (_, index) => `line ${String(index)}`).join('\n');
        const output = lastOutput(text, null);
        expect(output).toMatchObject({ from: 'screen', lines: FALLBACK_LINES });
        expect(output.text.split('\n')[0]).toBe(`line ${String(100 - FALLBACK_LINES)}`);
    });
});

describe('Find', () => {
    const text = 'Grazing days\ngrazingDays stops at the residual\nno match here';

    it('finds every case-insensitive occurrence, treating the query as text', () => {
        expect(findMatches(text, 'grazing')).toEqual([
            { start: 0, end: 7 },
            { start: 13, end: 20 }
        ]);
        expect(findMatches('a.b axb', '.')).toEqual([{ start: 1, end: 2 }]);
        expect(findMatches(text, '')).toEqual([]);
    });

    it('stops marking after the cap', () => {
        expect(findMatches('a'.repeat(MAX_MATCHES + 50), 'a')).toHaveLength(MAX_MATCHES);
    });

    it('cuts the text at the matches without losing a character', () => {
        const matches = findMatches(text, 'grazing');
        const segments = segmentText(text, matches);
        expect(segments.map((segment) => segment.text).join('')).toBe(text);
        expect(segments.filter((segment) => segment.match !== null).map((segment) => segment.match)).toEqual([0, 1]);
        expect(segmentText(text, [])).toEqual([{ text, match: null }]);
    });

    it('steps through the matches and wraps at both ends', () => {
        expect(stepMatch(0, 3, -1)).toBe(2);
        expect(stepMatch(2, 3, 1)).toBe(0);
        expect(stepMatch(1, 3, 1)).toBe(2);
        expect(stepMatch(0, 0, 1)).toBe(0);
    });
});

describe('the text size', () => {
    it('is kept on the phone, within bounds', () => {
        const storage = createMemoryStorage();
        expect(readTextSize(storage)).toBe(TEXT_SIZE_DEFAULT);
        writeTextSize(storage, 17);
        expect(storage.data.get(TEXT_SIZE_KEY)).toBe('17');
        expect(readTextSize(storage)).toBe(17);
        writeTextSize(storage, 99);
        expect(readTextSize(storage)).toBe(TEXT_SIZE_MAX);
        storage.data.set(TEXT_SIZE_KEY, 'huge');
        expect(readTextSize(storage)).toBe(TEXT_SIZE_DEFAULT);
        expect(clampTextSize(1)).toBe(TEXT_SIZE_MIN);
        expect(readTextSize(null)).toBe(TEXT_SIZE_DEFAULT);
    });
});

describe('following output', () => {
    it('counts the last line and a bit as the bottom', () => {
        expect(isAtBottom({ scrollTop: 900, scrollHeight: 1000, clientHeight: 100 })).toBe(true);
        expect(isAtBottom({ scrollTop: 880, scrollHeight: 1000, clientHeight: 100 })).toBe(true);
        expect(isAtBottom({ scrollTop: 500, scrollHeight: 1000, clientHeight: 100 })).toBe(false);
    });
});

describe('box-drawn frames', () => {
    const BOX = [
        '● Now I will run the grazing tests.',
        '',
        '╭──────────────────────────────╮',
        '│ Bash command                 │',
        '│                              │',
        '│   node --test test/          │',
        '╰──────────────────────────────╯',
        'after the box'
    ].join('\n');

    it('knows a frame’s edges and sides, and nothing else', () => {
        expect(isFrameEdge('╭──────────╮')).toBe(true);
        expect(isFrameEdge('  ──────────────  ')).toBe(true);
        expect(isFrameEdge('╭─ Title ─────────╮')).toBe(true);
        expect(isFrameEdge('┌──┬──┐')).toBe(true);
        expect(isFrameEdge('──')).toBe(false);
        expect(isFrameEdge('a ─ b ─ c, and some prose')).toBe(false);
        expect(isFramedLine('│ Bash command   │')).toBe(true);
        expect(isFramedLine('  │ a │ b │')).toBe(true);
        expect(isFramedLine('│ open on the right')).toBe(false);
        expect(isFramedLine('  ⎿  Read 42 lines')).toBe(false);
    });

    it('cuts the text into reflowing stretches and whole frames, covering it end to end', () => {
        const blocks = textBlocks(BOX);
        expect(blocks.map((block) => [block.frame, BOX.slice(block.start, block.end)])).toEqual([
            [false, '● Now I will run the grazing tests.\n\n'],
            [true, BOX.split('\n').slice(2, 7).join('\n')],
            [false, '\nafter the box']
        ]);
        // Nothing is lost or doubled: the pieces are the text.
        expect(blocks.map((block) => BOX.slice(block.start, block.end)).join('')).toBe(BOX);
    });

    it('leaves side bars with no edge to wrap, and keeps a lone rule whole', () => {
        const sides = '│ a │\n│ b │';
        expect(textBlocks(sides)).toEqual([{ start: 0, end: sides.length, frame: false }]);
        const rule = `> \n${'─'.repeat(120)}\n  ? for shortcuts`;
        expect(textBlocks(rule).map((block) => block.frame)).toEqual([false, true, false]);
        expect(textBlocks('')).toEqual([{ start: 0, end: 0, frame: false }]);
        const top = `${'─'.repeat(40)}\nbelow`;
        expect(textBlocks(top).map((block) => [block.frame, top.slice(block.start, block.end)])).toEqual([
            [true, '─'.repeat(40)],
            [false, '\nbelow']
        ]);
    });

    it('cuts Find’s segments at the frames, keeping each match’s index on both halves', () => {
        const matches = findMatches(BOX, 'node');
        const blocks = segmentBlocks(BOX, segmentText(BOX, matches));
        expect(blocks.map((block) => block.frame)).toEqual([false, true, false]);
        expect(blocks[1]?.segments.some((segment) => segment.match === 0 && segment.text === 'node')).toBe(true);
        expect(blocks.flatMap((block) => block.segments.map((segment) => segment.text)).join('')).toBe(BOX);

        // A match across the frame's edge is cut in two; both pieces keep its index.
        const across = findMatches(BOX, 'tests.\n\n╭');
        const cut = segmentBlocks(BOX, segmentText(BOX, across));
        expect(cut[0]?.segments.at(-1)).toEqual({ text: 'tests.\n\n', match: 0 });
        expect(cut[1]?.segments[0]).toEqual({ text: '╭', match: 0 });
    });
});
