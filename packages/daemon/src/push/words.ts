/**
 * What a phone push says about an agent (agent-lifecycle.md §7.8, phone-ui.md "Notifications"):
 * the workspace's name as the title, and what the agent wants, as plainly as the daemon knows it,
 * as the body.
 *
 * **Why the push has its own words.** A desktop banner sits beside the window it came from, and
 * its title is the agent's own ("Claude Code") or the pane's. A phone is in a pocket with several
 * agents running, and the hook's words ("Claude needs your permission to use Bash") say neither
 * which workspace is asking nor what for, so the person has to open the app to find out. The
 * banners, and the `notification` broadcast that carries them, keep the event's words: only the
 * push is rewritten (`ws/sync.ts` `broadcast`, from the `PushFacts` its producer hands it).
 *
 * **What the daemon honestly knows.**
 *   - The workspace and its parent, by id, from the store when the push is built. A workspace that
 *     is gone by then (a deleted one, a csv notice about a closed file) falls back to the event's
 *     own title, so delivery never depends on the lookup.
 *   - The pane's agent kind, for "Claude is waiting for input".
 *   - What the pane's open permission prompt asks, only when Claude's PermissionRequest hook
 *     reached the daemon (`kelpi event permission-request`): `promptAsk` turns its tool and input
 *     into "Claude wants to run ./scripts/deploy.sh staging", and `AgentTurns` keeps those words,
 *     never the input itself, while the prompt stays open. A config without that hook gives the
 *     daemon only Claude's Notification text, which is then the body as it is.
 *
 * Nothing here reads a screen: the words come from hook payloads the daemon already received.
 */

import { DEFAULT_ERROR_MESSAGE, ERROR_NOTIFICATION_TITLE, WAITING_NOTIFICATION_BODY, type AgentKind } from '@kelpi/core/agent';

import { parentIDForWorkspace, workspaceByID, type DaemonState } from '../store/index.js';
import type { PushNotice } from './service.js';

/**
 * What an agent notification's producer knows that the broadcast does not carry, handed to the
 * push alone (`BroadcastOptions.push` in `seams.ts`). Its presence is also what opts a
 * notification into these words: one without it (a program's OSC 9, a csv save failure) is
 * pushed with its own title and body, as before.
 */
export interface PushFacts {
    /** The pane's agent, when one is known; it names the agent in the body. */
    readonly agent: AgentKind | null;
    /**
     * `promptAsk`'s words for the permission prompt this notification announces, when the daemon
     * heard that prompt's request and it is still open; null for every other notification.
     */
    readonly ask: string | null;
}

export interface PushWords {
    readonly title: string;
    readonly body: string;
}

/**
 * The longest "parent › child" title. A lock screen shows one line of title, about this many
 * characters on a phone held upright; past it the parent goes, because the child's name is the
 * one that says which workspace is asking, and a clipped child would not.
 */
export const PUSH_TITLE_MAX = 40;
/** Characters of a command a push shows: two or three lines of an expanded notification. */
export const ASK_COMMAND_MAX = 160;
/** Characters of a path; a longer one keeps its end, which is the part that names the file. */
export const ASK_PATH_MAX = 80;
/** Characters of anything else an ask quotes (a URL, a search, a question). */
export const ASK_TEXT_MAX = 120;

/** The nesting separator the phone's own chrome uses ("paddock › web"). */
const NESTING_SEPARATOR = ' › ';

/** The decoder's title for a `notification` that carried none (`decodeWireObject`): it names nobody. */
const GENERIC_TITLE = 'Agent';

const AGENT_NAMES: Readonly<Record<AgentKind, string>> = { claude: 'Claude', codex: 'Codex' };

export function agentDisplayName(agent: AgentKind): string {
    return AGENT_NAMES[agent];
}

/**
 * Whitespace runs (a heredoc's newlines, a tab), control characters (a stray escape) and the
 * bidirectional overrides as single spaces: a notification is a line or two of plain text, and a
 * right-to-left override could make a command read as something it is not.
 */
function oneLine(text: string): string {
    return text.replace(/[\s\p{Cc}‎‏‪-‮⁦-⁩]+/gu, ' ').trim();
}

/** At most `max` code points, the end replaced by an ellipsis; never splits a surrogate pair. */
function clipEnd(text: string, max: number): string {
    const points = Array.from(text);
    if (points.length <= max) return text;
    return `${points.slice(0, max - 1).join('').trimEnd()}…`;
}

/** At most `max` code points, the START replaced by an ellipsis: for a path, whose end names the file. */
function clipStart(text: string, max: number): string {
    const points = Array.from(text);
    if (points.length <= max) return text;
    return `…${points.slice(points.length - (max - 1)).join('').trimStart()}`;
}

/** A path as the prompt's own working directory would name it, else whole; then clipped from the start. */
function displayPath(filePath: string, cwd: string | undefined): string {
    const base = cwd === undefined ? '' : cwd.replace(/\/+$/, '');
    const relative = base.length > 0 && filePath.startsWith(`${base}/`) ? filePath.slice(base.length + 1) : filePath;
    return clipStart(oneLine(relative), ASK_PATH_MAX);
}

/** The first question of an AskUserQuestion input, when it has one. */
function firstQuestion(input: Readonly<Record<string, unknown>>): string {
    const questions = input['questions'];
    if (!Array.isArray(questions)) return '';
    const first: unknown = questions[0];
    if (typeof first !== 'object' || first === null) return '';
    const question = (first as Record<string, unknown>)['question'];
    return typeof question === 'string' ? oneLine(question) : '';
}

/** One permission request, as `permission-request` received it. */
export interface PromptRequest {
    readonly agent: AgentKind;
    readonly toolName: string;
    readonly toolInput: Readonly<Record<string, unknown>>;
    /** The agent's working directory, for showing a path relative to it. */
    readonly cwd?: string | undefined;
}

/**
 * What a permission prompt asks, in a sentence: "Claude wants to run npm test", "Claude wants to
 * edit src/app.ts". The tools Claude prompts for most say what they would do; any other (an MCP
 * tool, a tool newer than this list, an input without the field it should have) is "Claude wants
 * to use <tool>", which is still more than the Notification's "needs your permission".
 *
 * Bounded: a command is cut at `ASK_COMMAND_MAX` characters and a path at `ASK_PATH_MAX`, so the
 * words fit a push with room to spare whatever the agent sent (`pushPayload` cuts again on the
 * way out, by bytes). This is also all of the input the daemon keeps.
 */
export function promptAsk(request: PromptRequest): string {
    const name = agentDisplayName(request.agent);
    const input = request.toolInput;
    const text = (key: string): string => {
        const value = input[key];
        return typeof value === 'string' ? oneLine(value) : '';
    };
    const path = (key: string): string => {
        const value = input[key];
        return typeof value === 'string' && oneLine(value).length > 0 ? displayPath(value, request.cwd) : '';
    };
    const say = (verb: string, object: string): string | null => (object.length > 0 ? `${name} ${verb} ${object}` : null);
    let words: string | null = null;
    switch (request.toolName) {
        case 'Bash':
            words = say('wants to run', clipEnd(text('command'), ASK_COMMAND_MAX));
            break;
        case 'Edit':
        case 'MultiEdit':
            words = say('wants to edit', path('file_path'));
            break;
        case 'NotebookEdit':
            words = say('wants to edit', path('notebook_path'));
            break;
        case 'Write':
            words = say('wants to write', path('file_path'));
            break;
        case 'Read':
            words = say('wants to read', path('file_path'));
            break;
        case 'WebFetch':
            words = say('wants to fetch', clipEnd(text('url'), ASK_TEXT_MAX));
            break;
        case 'WebSearch':
            words = say('wants to search the web for', clipEnd(text('query'), ASK_TEXT_MAX));
            break;
        case 'Glob':
        case 'Grep':
            words = say('wants to search for', clipEnd(text('pattern'), ASK_TEXT_MAX));
            break;
        case 'Task':
        case 'Agent':
            words = say('wants to start a subagent:', clipEnd(text('description'), ASK_TEXT_MAX));
            break;
        case 'AskUserQuestion':
            words = say('asks:', clipEnd(firstQuestion(input), ASK_TEXT_MAX));
            break;
        case 'ExitPlanMode':
            words = `${name} has a plan for you to approve`;
            break;
    }
    return words ?? `${name} wants to use ${clipEnd(oneLine(request.toolName), ASK_TEXT_MAX)}`;
}

/**
 * The push title for a workspace: its name, or "parent › child" for a nested one while that fits
 * in `PUSH_TITLE_MAX` (a child's name alone is often generic, "review" or "tests", and the parent
 * says whose it is). Null when no workspace has that id any more, or its name is blank.
 */
export function workspaceTitle(state: DaemonState, workspaceID: string): string | null {
    const workspace = workspaceByID(state, workspaceID);
    if (workspace === null) return null;
    const name = oneLine(workspace.name);
    if (name.length === 0) return null;
    const parentID = parentIDForWorkspace(state, workspaceID);
    const parent = parentID === null ? null : workspaceByID(state, parentID);
    const parentName = parent === null ? '' : oneLine(parent.name);
    if (parentName.length === 0) return name;
    const nested = `${parentName}${NESTING_SEPARATOR}${name}`;
    return Array.from(nested).length <= PUSH_TITLE_MAX ? nested : name;
}

/**
 * An agent notification's body with its banner title kept: with the workspace in the title's
 * place, "Codex" over "Approval requested: Bash" would lose who is asking. Kept as a prefix unless
 * the body already names it (its first word is enough: "Claude Code" over "Claude needs your
 * permission to use Bash") or the agent, or the title is the decoder's nameless default.
 */
function withTitle(title: string, body: string, agent: string | null): string {
    const head = oneLine(title);
    if (body.trim().length === 0) return head.length > 0 ? head : body;
    if (head.length === 0 || head === GENERIC_TITLE) return body;
    const lower = body.toLowerCase();
    const names = [head.split(' ')[0] ?? head, ...(agent !== null ? [agent] : [])];
    if (names.some((name) => lower.includes(name.toLowerCase()))) return body;
    return `${head}: ${body}`;
}

/**
 * The push's title and body for one agent notification. Never throws for a well-formed notice;
 * `ws/sync.ts` still falls back to the notice's own words if it ever did.
 */
export function pushWords(notice: PushNotice, facts: PushFacts, state: DaemonState): PushWords {
    const title = workspaceTitle(state, notice.workspaceID) ?? notice.title;
    const agent = facts.agent === null ? null : agentDisplayName(facts.agent);
    let body: string;
    switch (notice.kind) {
        case 'agent-notification':
            body = facts.ask ?? withTitle(notice.title, notice.body, agent);
            break;
        case 'agent-waiting':
            body = agent !== null && notice.body === WAITING_NOTIFICATION_BODY ? `${agent} is waiting for input` : notice.body;
            break;
        case 'agent-error':
            // The title said "Agent Error"; the body has to now.
            if (agent === null) body = `${ERROR_NOTIFICATION_TITLE}: ${notice.body}`;
            else body = notice.body === DEFAULT_ERROR_MESSAGE ? `${agent} stopped with an error` : `${agent} stopped with an error: ${notice.body}`;
            break;
        default:
            body = notice.body;
    }
    return { title, body };
}
