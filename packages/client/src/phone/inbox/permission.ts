/**
 * A permission prompt, taken apart for the Inbox's permission card (DESIGN.md §3.2, prototype
 * `Main`): what the agent wants to do in words ("Claude wants to run a command"), the command in
 * mono, the agent's reason for it, and the two answers a card may offer.
 *
 * The words come from the agent's own event when the phone heard one (the tool it named, or
 * Claude's "Claude needs your permission to use Bash"), else from the box the prompt is drawn in
 * ("Bash command", "Edit file"). The command and reason come from the screen. Claude Code draws a
 * Bash prompt in one of two ways:
 *
 *   - until 2.1: its header, the command, the description the model gave, then "Do you want to
 *     proceed?";
 *   - from 2.1.333: its header, a "Tip:" line, the description, then the command between two
 *     dashed fences (`╌╌╌`), a note ("This command requires approval"), then the question.
 *
 * Tips and notes say nothing about this prompt, so neither is ever shown as its reason; the
 * fences, when there are two, are what say which lines are the command.
 *
 * **Never a persistent grant on a card.** The card answers with the menu's FIRST choice (Yes) and
 * its LAST (No), and only when the first is a plain yes: a menu that opens on "Yes, and
 * auto-accept edits" (Claude's plan approval) gets no Yes here at all. Every answer between
 * ("Yes, and don't ask again for node --test commands") is a link that opens the session, where
 * the tray explains it and asks for a confirm (task B2).
 */

import type { PhoneAgentSignal } from '../agent-signals';
import { agentName } from '../naming';
import type { PhonePrompt, PhonePromptChoice } from '../prompts';

export interface PermissionAsk {
    /** "Claude wants to run a command", or "Claude needs your permission" when the tool is unknown. */
    readonly wants: string;
    /** Why, in the agent's words ("Run the grazing maths tests"), or a specific question; null when only "proceed?". */
    readonly reason: string | null;
    /** The command or the change, for a mono block; null when the prompt shows none. */
    readonly detail: string | null;
    /** The card's Yes: the menu's first choice, when it is a plain yes. */
    readonly yes: PhonePromptChoice | null;
    /** The card's No: the menu's last choice, when it is a no. */
    readonly no: PhonePromptChoice | null;
    /** The No's words on the card: "No, tell Claude…" for Claude's "No, and tell Claude what to do differently". */
    readonly noLabel: string;
    /** The No hands the turn back to the agent for instructions: the session opens with the composer up. */
    readonly noTellsAgent: boolean;
    /** The link to the answers the card does not offer ("Always allow node --test…"); null when there are none. */
    readonly more: string | null;
}

/** What a tool does, in the words of "Claude wants to …". */
const TOOL_WORDS: Readonly<Record<string, string>> = {
    bash: 'run a command',
    shell: 'run a command',
    exec: 'run a command',
    command: 'run a command',
    edit: 'edit a file',
    multiedit: 'edit a file',
    update: 'edit a file',
    write: 'write a file',
    create: 'create a file',
    read: 'read a file',
    notebookedit: 'edit a notebook',
    webfetch: 'fetch a web page',
    fetch: 'fetch a web page',
    websearch: 'search the web',
    glob: 'search files',
    grep: 'search files',
    task: 'start a subagent',
    applypatch: 'apply a patch',
    patch: 'apply a patch'
};

/** The box header Claude Code draws over a prompt, to the tool it names. */
const HEADER_TOOLS: readonly (readonly [RegExp, string])[] = [
    [/^bash( command)?$/i, 'bash'],
    [/^(edit|update)( file)?$/i, 'edit'],
    [/^(create|write)( file)?$/i, 'create'],
    [/^read( file)?$/i, 'read'],
    [/^(web ?)?fetch$/i, 'webfetch'],
    [/^web ?search$/i, 'websearch'],
    [/^notebook edit$/i, 'notebookedit'],
    [/^(apply )?patch$/i, 'applypatch'],
    [/^tool use$/i, 'tool']
];

/** A question that says nothing the card's "wants to …" line does not: Claude's, Codex's. */
const GENERIC_ASK = /^(do you want to proceed|would you like to proceed|would you like to (run|make|apply) the following [a-z ]+|proceed|continue|allow( command)?|approve|are you sure)\??$/i;
const PERSISTENT = /don['’]t ask|do not ask|always|auto-accept|auto accept|auto mode|this session|all edits|from now on|bypass|for all\b/i;
/**
 * Lines inside a prompt that are about prompts in general, not this one: Claude Code's tips ("Tip:
 * auto mode handles these prompts for you") and its notes on why it asked ("This command requires
 * approval", "Permission rule … requires confirmation").
 */
const NOTE_LINE = /^tip:\s|\brequires (?:approval|confirmation)\b|^permission rule\b/i;
/** The dashed rule Claude Code (2.1.333) draws above and below a command: `╌╌╌`, never a box edge. */
const FENCE = /^[╌┄┈╍┅┉]{3,}$/;
const PLAIN_YES = /^(yes|y|allow|approve|proceed|ok|run)\b/i;
const NEGATIVE = /^(no|n|deny|reject|decline|cancel)\b/i;
const TELLS = /^no,?\s+(?:and\s+)?tell\s+(\S+)\s+what to do/i;
/** A line that starts a question a narrow pane wrapped ("Do you want to make this edit to"). */
const QUESTION_START = /^(do|does|would|should|shall|can|could|will|are|is|may|allow)\b/i;

/**
 * The question a prompt asks, and the lines above it. The question is the last line ending in a
 * question mark (Claude's comes last, Codex's first), joined with the lines a narrow pane wrapped
 * it from: "Do you want to make this edit to" over "grazing.js?" is one question.
 */
export function splitAsk(question: string): { readonly ask: string | undefined; readonly rest: string[] } {
    const lines = question
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    const at = lines.map((line) => line.endsWith('?')).lastIndexOf(true);
    if (at < 0) return { ask: undefined, rest: lines };
    let ask = lines[at] ?? '';
    let start = at;
    while (start > 0 && QUESTION_START.test(lines[start - 1] ?? '') && !/[.?!:]$/.test(lines[start - 1] ?? '')) {
        start -= 1;
        ask = `${lines[start] ?? ''} ${ask}`;
    }
    lines.splice(start, at - start + 1);
    return { ask, rest: lines };
}

const ALWAYS_FOR = /don['’]t ask again for:?\s+(.+?)(?:\s+commands?)?(?:\s+in\s+.+)?$/i;

function toolKey(raw: string): string {
    return raw.replace(/[^a-z]/gi, '').toLowerCase();
}

/** "run a command", or `use <tool>` for one the phone has no words for. */
function toolWords(tool: string): string {
    const mcp = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(tool);
    if (mcp !== null) return `use ${mcp[2] ?? tool} (${mcp[1] ?? 'MCP'})`;
    return TOOL_WORDS[toolKey(tool)] ?? `use ${tool}`;
}

/** The tool the event named, or the one Claude's notification body names. */
function signalTool(signal: PhoneAgentSignal | null): string | null {
    if (signal === null) return null;
    if (signal.toolName !== null) return signal.toolName;
    const match = /permission to use\s+([\w:.-]+)/i.exec(signal.body ?? signal.title ?? '');
    return match?.[1] ?? null;
}

function headerTool(line: string | undefined): string | null {
    if (line === undefined) return null;
    for (const [pattern, tool] of HEADER_TOOLS) if (pattern.test(line.trim())) return tool;
    return null;
}

/**
 * The link's words: "Yes, and don't ask again for node --test commands" is "Always allow node
 * --test…", Codex's "… for this command" is "Always allow this command…", and anything else is
 * the choice's own words without its "Yes, and" ("Allow all edits during this session…").
 */
function linkFor(choice: PhonePromptChoice): string {
    const always = ALWAYS_FOR.exec(choice.label);
    if (always?.[1] !== undefined) {
        const subject = /^(this|these|that)\b/i.test(always[1]) ? (/don['’]t ask again for:?\s+(.+)$/i.exec(choice.label)?.[1] ?? always[1]) : always[1];
        return `Always allow ${subject}…`;
    }
    const rest = choice.label.replace(/^yes,?\s*(and\s+)?/i, '').trim();
    if (rest.length === 0) return 'More answers…';
    return `${rest.charAt(0).toUpperCase()}${rest.slice(1)}…`;
}

/** Whether a choice is a grant that outlives this one prompt. */
export function isPersistentGrant(choice: PhonePromptChoice): boolean {
    return PERSISTENT.test(choice.label);
}

/** Take a permission prompt apart; `prompt` is null while it has not been read. */
export function permissionAsk(agentKind: string | null, signal: PhoneAgentSignal | null, prompt: PhonePrompt | null): PermissionAsk {
    const agent = agentKind === null ? 'It' : agentName(agentKind);
    const { ask, rest: lines } = splitAsk(prompt?.question ?? '');
    const fromHeader = headerTool(lines[0]);
    if (fromHeader !== null) lines.shift();
    // No event and no box header: an edit still says so in its question ("make this edit to …?").
    const fromAsk = ask !== undefined && /\bedits?\b/i.test(ask) ? 'edit' : null;
    const tool = signalTool(signal) ?? (fromHeader === 'tool' ? null : fromHeader) ?? fromAsk;
    const wants = tool === null ? `${agent} needs your permission` : `${agent} wants to ${toolWords(tool)}`;

    const body = lines.filter((line) => !NOTE_LINE.test(line));
    const fences = body.flatMap((line, at) => (FENCE.test(line) ? [at] : []));
    const bash = fromHeader === 'bash' || (tool !== null && toolKey(tool) === 'bash');
    let detail: string | null = body.length > 0 ? body.join('\n') : null;
    let reason: string | null = null;
    const [open, close] = fences;
    if (open !== undefined && close !== undefined) {
        // From 2.1.333: the description, then the command between the fences.
        const inside = body.slice(open + 1, close);
        detail = inside.length > 0 ? inside.join('\n') : null;
        reason = body[open - 1] ?? null;
    } else if (bash && body.length >= 2) {
        // Before it: the command, then the model's description of it, on the line before the ask.
        detail = body.slice(0, -1).join('\n');
        reason = body[body.length - 1] ?? null;
    }
    if (reason === null && ask !== undefined && !GENERIC_ASK.test(ask)) reason = ask;

    const choices = prompt?.choices ?? [];
    const first = choices[0];
    const last = choices.length > 1 ? choices[choices.length - 1] : undefined;
    const yes = first !== undefined && PLAIN_YES.test(first.label) && !isPersistentGrant(first) ? first : null;
    const no = last !== undefined && NEGATIVE.test(last.label) ? last : null;
    const tells = no === null ? null : TELLS.exec(no.label);
    // Everything the card leaves out: the answers between, and a first answer that is a grant.
    const between = choices.filter((choice) => choice !== yes && choice !== no);
    const grant = between.find(isPersistentGrant) ?? between[0];
    return {
        wants,
        reason,
        detail,
        yes,
        no,
        noLabel: no === null ? 'No' : tells !== null ? `No, tell ${tells[1] ?? agent}…` : no.label,
        noTellsAgent: tells !== null,
        more: grant === undefined ? null : linkFor(grant)
    };
}
