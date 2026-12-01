/**
 * The prompt tray's rules, as pure functions (DESIGN.md 3.4 "Tray", prototype Approve.dc.html):
 * what the tray is titled, the command it shows, which answers are persistent grants and what each
 * allows, which answer hands the turn back to the composer, and the order a `[y/N]` is offered in.
 *
 * The prompt itself is `prompts.ts`'s reading of the screen (the question up to the box's top
 * edge, then the menu, each answer verbatim). Nothing here reads a screen or sends a key; the tray
 * (`PhoneTray.tsx`) answers through `prompt-capture.ts`, which guards every answer with the screen
 * revision the prompt was read at.
 */

import { yesNoChoices, yesNoPrimary, type PhonePrompt, type PhonePromptChoice } from '../prompts';

export interface TrayAnswer {
    readonly choice: PhonePromptChoice;
    /**
     * A persistent grant ("Yes, and don't ask again for …", "allow all edits during this session",
     * "always"): it needs a second tap, and it says what it allows.
     */
    readonly grant: { readonly allows: string } | null;
    /** "No, and tell Claude what to do": answering it hands the turn to the composer. */
    readonly tell: boolean;
    /**
     * The filled answer: a menu's first, or a `[y/N]`'s default (the capital letter; Yes when the
     * prompt marks none).
     */
    readonly primary: boolean;
}

export interface TrayModel {
    /** "Run this command?", or the question the screen asks in its own words. */
    readonly title: string;
    /** The command the prompt would run, when it is a command; shown in mono. */
    readonly command: string | null;
    /** Every answer, in the order the tray offers them (the prompt's own, but see `trayAnswers`). */
    readonly answers: readonly TrayAnswer[];
}

/** How long a persistent grant stays armed after its first tap. */
export const GRANT_CONFIRM_MS = 4000;

/** The questions that say nothing about what is asked, so the tray says it instead. */
const GENERIC_QUESTION = /^(?:do you want to (?:proceed|continue)|proceed|continue|are you sure)\s*\?$/i;
/** Claude Code's command header ("Bash command"), and the older `Bash(npm test)` form. */
const BASH_HEADER = /^bash command$/i;
const BASH_CALL = /^Bash\((.+)\)$/;
/** Codex prints the command it wants to run after a `$`. */
const DOLLAR_LINE = /^\$\s+(.+)$/;
/** A line that is itself about running a command ("Would you like to run the following command?"). */
const RUN_QUESTION = /\brun (?:the following|this) command\b/i;

const PERSISTENT = /don['’]t ask again|\balways\b|\ballow all\b|during this session|for (?:the rest of )?(?:this|the) session|switch to auto mode/i;
const TELL = /\btell (?:claude|codex|the agent|it)\b|\bprovide feedback\b|\bexplain what to do\b|\bwhat to do differently\b/i;

/** Notes about prompts in general, never the command: Claude Code's rule notes and (2.1.333) its tips. */
const RULE_NOTE = /^permission rule\b|\brequires (?:approval|confirmation)\b|^tip:\s/i;
/** The dashed rule Claude Code (2.1.333) draws above and below a command: `╌╌╌`. */
const FENCE = /^[╌┄┈╍┅┉]{3,}$/;

/**
 * Claude Code's one-line description under a command ("Run the grazing maths tests"): prose, a
 * capital then lower case, with a space and none of a shell's operators. A heredoc's `EOF` or a
 * command's own last line (`npm test &&`) is not one.
 */
function isDescription(line: string): boolean {
    return /^[A-Z][a-z]/.test(line) && /\s/.test(line) && !/[|&;<>$`\\=]/.test(line);
}

/** Claude Code's tool headers, the ones the tray says as a question of its own. */
const KNOWN_HEADER = /^(?:(?:edit|update|create|write|read) file|(?:web ?)?fetch)$/i;

function lines(question: string): readonly string[] {
    return question
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
}

/**
 * The command a prompt would run, or null when it is not about a command.
 *
 *   - Claude Code from 2.1.333: a `Bash command` header, a tip, the description, then the command
 *     between two dashed fences (`╌╌╌`).
 *   - Claude Code before it: a `Bash command` header, then the command, then its one-line
 *     description, then the question. The description is the last line before the question, so a
 *     command that wrapped keeps every line but that one.
 *   - Claude Code's older form: `Bash(npm test)`.
 *   - Codex: a line starting with `$ `.
 */
export function promptCommand(question: string): string | null {
    const all = lines(question);
    const header = all.findIndex((line) => BASH_HEADER.test(line));
    if (header >= 0) {
        const asks = all.findIndex((line, index) => index > header && line.endsWith('?'));
        // Claude Code's notes about the rule that asked ("Permission rule … requires
        // confirmation") are not the command.
        const body = all.slice(header + 1, asks < 0 ? all.length : asks).filter((line) => !RULE_NOTE.test(line));
        const open = body.findIndex((line) => FENCE.test(line));
        const close = open < 0 ? -1 : body.findIndex((line, index) => index > open && FENCE.test(line));
        if (close > open + 1) return body.slice(open + 1, close).join('\n');
        if (body.length === 0) return null;
        const last = body[body.length - 1] ?? '';
        return (body.length > 1 && isDescription(last) ? body.slice(0, -1) : body).join('\n');
    }
    for (const line of all) {
        const call = BASH_CALL.exec(line);
        if (call !== null) return call[1] ?? null;
        const dollar = DOLLAR_LINE.exec(line);
        if (dollar !== null) return dollar[1] ?? null;
    }
    return null;
}

/** A known tool header (`KNOWN_HEADER`), said as a question. */
function headerQuestion(header: string): string {
    if (/^(?:edit|update) file$/i.test(header)) return 'Edit this file?';
    if (/^(?:create|write) file$/i.test(header)) return 'Create this file?';
    if (/^read file$/i.test(header)) return 'Read this file?';
    return 'Fetch this page?';
}

/**
 * The tray's title: "Run this command?" for a command; otherwise the screen's own question (its
 * last line ending in `?`), unless that is only "Do you want to proceed?" under a header the tray
 * knows ("Edit file"), which it says instead. Any other first line is left alone: under a long
 * prompt it may be a line of the command, not a header.
 */
export function trayTitle(question: string): string {
    const all = lines(question);
    if (promptCommand(question) !== null || all.some((line) => RUN_QUESTION.test(line))) return 'Run this command?';
    const asks = [...all].reverse().find((line) => line.endsWith('?'));
    if (asks !== undefined && !GENERIC_QUESTION.test(asks)) return asks;
    const header = all[0];
    if (header !== undefined && KNOWN_HEADER.test(header)) return headerQuestion(header);
    return asks ?? 'Answer the prompt';
}

/** "edits" → "edit", "similar commands" → "similar command"; "access" stays "access". */
function singular(phrase: string): string {
    return phrase.replace(/(\w+?)(?<!s)s$/, '$1');
}

export function isPersistentGrant(label: string): boolean {
    return PERSISTENT.test(label);
}

export function isTellChoice(label: string): boolean {
    return TELL.test(label);
}

/**
 * What a persistent grant allows, in a sentence, derived from its own words and the place it
 * applies to (`place`: the pane's repository, or its workspace):
 *
 *   - "… don't ask again for node --test commands" → "Allows every node --test command in api."
 *   - "… don't ask again for Bash(npm test:*)" → "Allows every npm test command in api."
 *   - "… don't ask again for this command" → "Allows this command without asking again, in api."
 *   - "… allow all edits during this session" → "Allows every edit for the rest of this session,
 *     in api."
 *   - anything else (an "always") → "Answers this kind of prompt without asking again, in api."
 */
export function grantAllows(label: string, givenPlace: string | null): string {
    const text = label.replace(/\s*\((?:esc|shift\+tab|tab|[a-z])\)\s*$/i, '').trim();
    // Claude Code 2.1.333 says it with a colon and a pattern: "don’t ask again for: npm test *".
    let forWhat = /don['’]t ask again for:?\s+(.+)$/i.exec(text)?.[1]?.trim();
    let place = givenPlace;
    // Claude Code may name the directory itself ("… commands in /Users/ben/My Project"): that is
    // the place.
    const named = forWhat === undefined ? null : /^(.*?)\s+in\s+([~/].*)$/.exec(forWhat);
    if (named !== null) {
        forWhat = named[1] ?? forWhat;
        place = (named[2] ?? '').replace(/\/+$/, '').split('/').pop() || place;
    }
    const where = place === null || place === '' ? '' : ` in ${place}`;
    const whereAfter = place === null || place === '' ? '' : `, in ${place}`;
    if (forWhat !== undefined) {
        const bash = /^Bash\((.+?)(?::\*)?\)$/.exec(forWhat);
        if (/^this command$/i.test(forWhat)) return `Allows this command without asking again${whereAfter}.`;
        if (/^(?:this|the) session$/i.test(forWhat)) return `Allows it for the rest of this session${whereAfter}.`;
        if (bash !== null || /\scommands?$/i.test(forWhat) || /\s\*$/.test(forWhat)) {
            const subject = (bash?.[1] ?? forWhat.replace(/\s+commands?$/i, '').replace(/\s+\*$/, '')).replace(/^[`'"]+|[`'"]+$/g, '');
            return `Allows every ${subject} command${where}.`;
        }
        return `Allows ${forWhat} without asking again${whereAfter}.`;
    }
    if (/\bswitch to auto mode\b/i.test(text)) return `Switches this session to auto mode, which stops asking before most actions${whereAfter}.`;
    const all = /\ballow all (.+?) (?:during|for) (?:the rest of )?(?:this|the) session/i.exec(text);
    if (all !== null) return `Allows every ${singular(all[1] ?? 'action')} for the rest of this session${whereAfter}.`;
    if (/\b(?:this|the) session\b/i.test(text)) return `Allows it for the rest of this session${whereAfter}.`;
    return `Answers this kind of prompt without asking again${whereAfter}.`;
}

/**
 * The answers in the order the tray offers them: the prompt's own order, numbered as the screen
 * numbers them, the first filled (a menu's first is the choice its cursor is on), except a `[y/N]`
 * question, which is offered as No, then Yes, as the Inbox's row offers it, with its default
 * filled: the capital letter (`[y/N]` fills No, `[Y/n]` fills Yes). A prompt that marks no default
 * fills neither, so both answers have the same weight (`prompts.ts` `yesNoPrimary`).
 */
export function trayAnswers(prompt: PhonePrompt, place: string | null): readonly TrayAnswer[] {
    const pair = yesNoChoices(prompt.choices);
    const ordered = pair === null ? prompt.choices : [pair.no, pair.yes];
    const primary = pair === null ? prompt.choices[0] : yesNoPrimary(pair);
    return ordered.map((choice) => ({
        choice,
        grant: isPersistentGrant(choice.label) ? { allows: grantAllows(choice.label, place) } : null,
        tell: isTellChoice(choice.label),
        primary: choice === primary
    }));
}

export function trayModel(prompt: PhonePrompt, place: string | null): TrayModel {
    return { title: trayTitle(prompt.question), command: promptCommand(prompt.question), answers: trayAnswers(prompt, place) };
}

/**
 * The place a grant applies to, in words: the last folder of the pane's working directory (where
 * the agent runs, and where Claude Code writes its "don't ask again" rules), unless that is only
 * the home folder or the root, in which case the workspace's name.
 */
export function grantPlace(workingDirectory: string | null | undefined, home: string | null | undefined, workspaceName: string | null): string | null {
    const dir = (workingDirectory ?? '').replace(/\/+$/, '');
    const isHome = home !== null && home !== undefined && dir === home.replace(/\/+$/, '');
    const last = dir.split('/').pop() ?? '';
    if (dir === '' || isHome || last === '' || last === '~') return workspaceName;
    return last;
}

/**
 * `prompt-capture.ts`'s notices say what to do from the Inbox ("Open the pane"); in the session the
 * pane is already open, so the tray says where in it to look. A "Sent" notice is the tray's own
 * state and is not repeated.
 */
export function trayNotice(notice: string | null): string | null {
    if (notice === null || /^Sent\b/.test(notice)) return null;
    return notice.replace(/\s*Open the pane to check\.$/, ' Check the terminal before answering again.').replace(/\s*Open the pane\.$/, ' Answer it in the terminal with ⌨.');
}
