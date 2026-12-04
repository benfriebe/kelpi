/**
 * Structured extras on a tool item that §2.1 did not spell out and the phone's chat parts (T3)
 * asked for: the questions an ask-the-user call put, and counts read from a result.
 *
 * **Questions.** The pending card shows "the questions and options for AskUserQuestion"
 * (§5.4). Claude's input is `questions: [{question, header, multiSelect, options: [{label,
 * description}]}]` and its result's `answers` maps each question's text to the answer; Codex's
 * `request_user_input` is `questions: [{title, options: [string]}]`. Both become `ChatQuestion`.
 * An option's `preview` (Claude can attach a code sample to an option) is left out: it is
 * content the card does not draw, and it can be long.
 *
 * **Counts.** The meta on the right of a row ("4 passed", "7 matches") is cheaper and more
 * reliable to read once here than to parse on every phone. A test tally is read from the
 * summary line the common runners print last (node's TAP `# pass`, vitest's and jest's
 * `Tests`, pytest's `=== 3 passed ===`, cargo's `test result:`, mocha's `passing`); nothing is
 * guessed when none of them is there.
 */

import { arr, capUtf8, obj, str } from './text.js';
import type { ChatQuestion, ToolResultFacts } from './types.js';

const MAX_QUESTIONS = 12;
const MAX_OPTIONS = 24;
const TEXT_BYTES = 2048;

const capped = (text: string): string => capUtf8(text, TEXT_BYTES).text;

/** Claude's AskUserQuestion input, with answers from its result when there are any. */
export function claudeQuestions(input: unknown, answers?: unknown): ChatQuestion[] | undefined {
    const list = arr(obj(input)?.questions);
    if (list.length === 0) return undefined;
    const given = obj(answers);
    return list.slice(0, MAX_QUESTIONS).map((raw) => {
        const q = obj(raw) ?? {};
        const question = str(q.question) ?? '';
        const answer = given?.[question];
        return {
            question: capped(question),
            header: str(q.header) ?? null,
            options: arr(q.options)
                .slice(0, MAX_OPTIONS)
                .map((o) => {
                    const option = obj(o);
                    return { label: capped(str(option?.label) ?? str(o) ?? ''), description: str(option?.description) ?? null };
                }),
            multiSelect: q.multiSelect === true,
            answer: typeof answer === 'string' ? capped(answer) : Array.isArray(answer) ? capped(answer.filter((a) => typeof a === 'string').join(', ')) : null
        };
    });
}

/** Codex's `request_user_input` arguments. */
export function codexQuestions(args: unknown): ChatQuestion[] | undefined {
    const list = arr(obj(args)?.questions);
    if (list.length === 0) return undefined;
    return list.slice(0, MAX_QUESTIONS).map((raw) => {
        const q = obj(raw) ?? {};
        return {
            question: capped(str(q.title) ?? str(q.question) ?? ''),
            header: str(q.header) ?? null,
            options: arr(q.options)
                .slice(0, MAX_OPTIONS)
                .map((o) => ({ label: capped(str(o) ?? str(obj(o)?.label) ?? ''), description: str(obj(o)?.description) ?? null })),
            multiSelect: obj(raw)?.multiSelect === true,
            answer: null
        };
    });
}

/** Bytes from the end of an output searched for a test summary. */
const TALLY_BYTES = 8 * 1024;

const count = (line: string, words: string): number => {
    const m = new RegExp(`(\\d+) (?:${words})\\b`).exec(line);
    return m === null ? 0 : Number(m[1]);
};

/**
 * A test run's tally from the end of its output, or null when no runner's summary is there.
 */
export function testTally(output: string): { readonly passed: number; readonly failed: number; readonly skipped: number } | null {
    const tail = output.length > TALLY_BYTES ? output.slice(-TALLY_BYTES) : output;
    // The colour codes some runners print around their numbers.
    const lines = tail.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split('\n');

    // node --test (TAP): "# pass 4", "# fail 1", "# skipped 0", "# todo 0".
    const tap: Record<string, number> = {};
    for (const line of lines) {
        const m = /^# (pass|fail|skipped|skip|todo|cancelled) (\d+)\s*$/.exec(line.trim());
        if (m !== null) tap[m[1] as string] = Number(m[2]);
    }
    if (tap.pass !== undefined) {
        return { passed: tap.pass, failed: (tap.fail ?? 0) + (tap.cancelled ?? 0), skipped: (tap.skipped ?? tap.skip ?? 0) + (tap.todo ?? 0) };
    }

    for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i] as string;
        // cargo: "test result: ok. 4 passed; 0 failed; 1 ignored; …"
        if (/test result: (?:ok|FAILED)\./.test(line)) {
            return { passed: count(line, 'passed'), failed: count(line, 'failed'), skipped: count(line, 'ignored') };
        }
        // Test Files lines are vitest's per-file count; the "Tests" line after them is the one.
        if (/^\s*Test (?:Files|Suites):/.test(line) || /^\s*Test Files\s/.test(line)) continue;
        if (/\d+ (?:passed|failed)\b/.test(line)) {
            return { passed: count(line, 'passed'), failed: count(line, 'failed|errors?'), skipped: count(line, 'skipped|pending|todo|xfailed|deselected') };
        }
        // mocha: "  4 passing (12ms)" then "  1 failing", "  2 pending" on the lines after.
        if (/\d+ passing\b/.test(line)) {
            const after = lines.slice(i, i + 4).join('\n');
            return { passed: count(line, 'passing'), failed: count(after, 'failing'), skipped: count(after, 'pending') };
        }
    }
    return null;
}

/** Facts for a shell result: a test tally when the output ends with one. */
export function shellFacts(output: string): ToolResultFacts | undefined {
    const tests = testTally(output);
    return tests === null ? undefined : { tests };
}

/** Questions with the answers from Claude's result (`answers` keyed by question text). */
export function withAnswers(questions: readonly ChatQuestion[] | undefined, answers: unknown): ChatQuestion[] | undefined {
    const given = obj(answers);
    if (questions === undefined) return undefined;
    if (given === undefined) return [...questions];
    return questions.map((q) => {
        const answer = given[q.question];
        if (typeof answer === 'string') return { ...q, answer: capped(answer) };
        if (Array.isArray(answer)) return { ...q, answer: capped(answer.filter((a) => typeof a === 'string').join(', ')) };
        return q;
    });
}

/** The number of non-empty lines, for a search or listing's output. */
export function lineCount(output: string): number {
    let n = 0;
    for (const line of output.split('\n')) if (line.trim() !== '') n += 1;
    return n;
}
