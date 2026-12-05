/**
 * Folded summaries (CHAT-VIEW.md §2.2) and the tool kinds behind them.
 *
 * Every tool call folds to one line: a verb first, past tense when done and present while
 * running, a file by its name. The adapters reduce each agent's call to the same few `SummaryFacts`
 * and this module words them, so "Read grazing.js" means the same thing whether Claude's Read or
 * a Codex `parsed_cmd` read produced it. The meta on the right of a row (lines 40 to 82, +2 −1,
 * 12s, exit 1) is not part of the summary: the phone draws it from the item's own fields.
 */

import { basename, ellipsis, oneLine } from './text.js';
import type { ToolKind } from './types.js';

export interface SummaryFacts {
    readonly tool: ToolKind;
    /** The agent's own tool name. */
    readonly name: string;
    /** What the call is about, already short: a file's base name, "a.ts and 2 more", a folder. */
    readonly subject?: string;
    /** A Write that created its file. */
    readonly created?: boolean;
    readonly deleted?: boolean;
    readonly moved?: boolean;
    /** A Codex file listing rather than a search. */
    readonly listing?: boolean;
    /** Claude's own words for a Bash call or an Agent task. */
    readonly description?: string;
    readonly command?: string;
    /** A search pattern or a web query. */
    readonly query?: string;
    readonly url?: string;
    readonly webSearch?: boolean;
    readonly questions?: number;
}

const CLAUDE_TOOL_KINDS: Readonly<Record<string, ToolKind>> = {
    Read: 'read',
    Write: 'write',
    Edit: 'edit',
    MultiEdit: 'edit',
    NotebookEdit: 'edit',
    Bash: 'shell',
    Grep: 'search',
    Glob: 'search',
    LS: 'search',
    WebFetch: 'fetch',
    WebSearch: 'fetch',
    Agent: 'agent',
    Task: 'agent',
    AskUserQuestion: 'question'
};

export function claudeToolKind(name: string): ToolKind {
    if (name.startsWith('mcp__')) return 'mcp';
    return CLAUDE_TOOL_KINDS[name] ?? 'other';
}

const CODEX_TOOL_KINDS: Readonly<Record<string, ToolKind>> = {
    exec_command: 'shell',
    shell: 'shell',
    shell_command: 'shell',
    local_shell: 'shell',
    'container.exec': 'shell',
    apply_patch: 'edit',
    view_image: 'image-view',
    spawn_agent: 'agent',
    send_message: 'agent',
    followup_task: 'agent',
    wait_agent: 'agent',
    close_agent: 'agent',
    list_agents: 'agent',
    request_user_input: 'question',
    request_user_input_async: 'question',
    web_search: 'fetch'
};

export function codexToolKind(name: string): ToolKind {
    if (name.startsWith('mcp__')) return 'mcp';
    return CODEX_TOOL_KINDS[name] ?? 'other';
}

/**
 * A shell command as a row shows it: `cd <dir> &&` (or `;`) prefixes dropped, whitespace
 * collapsed, the first 60 characters. Agents prefix nearly every command with a `cd` into the
 * directory they are already in, which would otherwise be all the row has room for.
 */
export function shellDisplay(command: string): string {
    let text = oneLine(command);
    for (;;) {
        const m = /^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/.exec(text);
        if (m === null) break;
        text = text.slice(m[0].length);
    }
    return ellipsis(text, 60);
}

/** "github: create issue" from `mcp__github__create_issue`. */
export function mcpLabel(name: string): string {
    const parts = name.split('__');
    if (parts.length < 3 || parts[0] !== 'mcp') return name;
    const server = parts[1] ?? '';
    const tool = parts.slice(2).join('__').replace(/[_-]+/g, ' ').trim();
    return `${server}: ${tool}`;
}

/** The host of a URL without `www.`, or the URL itself when it does not parse. */
export function urlHost(url: string): string {
    try {
        return new URL(url).host.replace(/^www\./, '');
    } catch {
        return ellipsis(url, 60);
    }
}

function quoted(text: string): string {
    return `"${ellipsis(oneLine(text), 60)}"`;
}

/** The folded line for a call. `running` picks the present tense. */
export function toolSummary(facts: SummaryFacts, running: boolean): string {
    const subject = facts.subject ?? '';
    switch (facts.tool) {
        case 'read':
        case 'image-view':
            return `${running ? 'Reading' : 'Read'} ${subject || 'a file'}`;
        case 'write':
            if (running) return `Writing ${subject || 'a file'}`;
            return `${facts.created === true ? 'Created' : 'Wrote'} ${subject || 'a file'}`;
        case 'edit': {
            const verb = facts.deleted === true ? ['Deleting', 'Deleted'] : facts.moved === true ? ['Moving', 'Moved'] : ['Editing', 'Edited'];
            return `${running ? verb[0] : verb[1]} ${subject || 'a file'}`;
        }
        case 'shell': {
            const described = facts.description !== undefined ? oneLine(facts.description) : '';
            if (described !== '') return ellipsis(described, 80);
            const shown = facts.command !== undefined ? shellDisplay(facts.command) : facts.name;
            return `${running ? 'Running' : 'Ran'} ${shown}`;
        }
        case 'search':
            if (facts.listing === true) return `${running ? 'Listing' : 'Listed'} ${subject || 'files'}`;
            if (facts.query === undefined || facts.query === '') return running ? 'Searching…' : 'Searched';
            return `${running ? 'Searching for' : 'Searched for'} ${quoted(facts.query)}`;
        case 'fetch':
            if (facts.webSearch === true || facts.url === undefined) {
                const q = facts.query !== undefined && facts.query !== '' ? ` for ${quoted(facts.query)}` : '';
                return `${running ? 'Searching the web' : 'Searched the web'}${q}`;
            }
            return `${running ? 'Fetching' : 'Fetched'} ${urlHost(facts.url)}`;
        case 'agent': {
            // Codex's coordination calls are not a task of their own; they say what they did.
            if (facts.name === 'wait_agent') return running ? 'Waiting for agents' : 'Waited for agents';
            if (facts.name === 'list_agents') return running ? 'Listing agents' : 'Listed agents';
            // Older releases close each agent they spawned; its target is a thread id, not a name.
            if (facts.name === 'close_agent') return running ? 'Closing an agent' : 'Closed an agent';
            if ((facts.name === 'send_message' || facts.name === 'followup_task') && facts.subject !== undefined) {
                return `${running ? 'Messaging' : 'Messaged'} ${facts.subject}`;
            }
            const what = facts.description !== undefined && oneLine(facts.description) !== '' ? ellipsis(oneLine(facts.description), 80) : facts.name;
            return running ? `Agent working: ${what}` : `Agent: ${what}`;
        }
        case 'question': {
            if (running) return 'Asking you…';
            const n = facts.questions ?? 1;
            return n === 1 ? 'Asked you a question' : `Asked you ${n} questions`;
        }
        case 'mcp':
            return `${running ? 'Using' : 'Used'} ${mcpLabel(facts.name)}`;
        case 'other':
            return `${running ? 'Using' : 'Used'} ${facts.name}`;
    }
}

/** A file's base name for a summary, or "a.ts and 2 more" for several. */
export function filesSubject(paths: readonly string[]): string {
    const first = paths[0];
    if (first === undefined) return '';
    const name = basename(first);
    return paths.length === 1 ? name : `${name} and ${paths.length - 1} more`;
}
