/**
 * What the phone calls a pane, in words (DESIGN.md §2.4, "Words, not paths"). One helper, so the
 * Inbox, Workspaces, the switcher and the session header name the same pane the same way:
 *
 *   name     the name a person gave the pane; else the agent ("Claude", "Codex"); else a file
 *            pane's file or a web pane's page; else a terminal's OSC title (the command its shell
 *            is running), unless that title only says where the shell is; else "Terminal".
 *            `parts.tsx` `phonePaneTitle` is that rule, and it stays the one place it lives.
 *   task     what an agent says it is doing: the title Claude Code and Codex set on their
 *            terminal ("✳ Fix the flaky rotation tests"), with the spinner and status marks taken
 *            off, and nothing when that title is only the agent's own name, a shell or a path.
 *   context  the line that says where: the workspace, its branch, then the host when there is
 *            more than one (a host named on every row of a one-host phone says nothing).
 *
 * A path is never a title: a cwd says where a shell is, not what it is doing.
 *
 * Titles are transient and an agent animates its spinner in them several times a second, so the
 * TASK (spinner stripped) is what `fleet.ts` digests: a new task redraws the Inbox, a spinner
 * frame does not.
 */

import type { PaneModel } from '../grid';
import { agentName, phonePaneTitle } from './parts';

export { agentName, phonePaneTitle };

export interface PhonePaneName {
    /** What the pane is: its label, its agent, its file or page, its command, or "Terminal". */
    readonly name: string;
    /** What an agent says it is working on, or null. Never set for a pane that is not an agent's. */
    readonly task: string | null;
}

/** The marks an agent puts before its title: spinners (braille, ✳ ✻ ✶ · *), arrows and bullets. */
const LEADING_MARKS = /^[^\p{L}\p{N}]+/u;
/** A shell or the agent's own process, which is what a terminal titles itself before a task. */
const BARE_PROCESS = /^-?(zsh|bash|fish|sh|nu|pwsh|login|node|claude|claude code|codex|codex cli)$/i;

/** True when a title only says where something is: a path, `~`, `host:path`, or the directory. */
export function titleIsAPlace(title: string, workingDirectory: string | null, homeDirectory: string): boolean {
    if (title.startsWith('/') || title.startsWith('~')) return true;
    if (/^[^\s]*:\s*[~/]/.test(title)) return true;
    if (workingDirectory !== null && workingDirectory.length > 0) {
        if (title === workingDirectory) return true;
        if (homeDirectory.length > 0 && workingDirectory.startsWith(homeDirectory) && title === `~${workingDirectory.slice(homeDirectory.length)}`) return true;
    }
    return false;
}

/** Shell operators: a title holding one is a command line (`clear; cat …`, `make && …`, `… | less`). */
const SHELL_OPERATORS = /;|&&|\|/;
/**
 * A program a shell runs, at the start of a title: what the shell integration's default title
 * echoes while a command runs (`sleep 99999`, `claude --resume`, `npm run dev`). An agent's task
 * reads as prose ("Fix the flaky tests") and never starts with one of these, lower case.
 */
const COMMAND_ECHO =
    /^(sudo\s+)?(claude|codex|node|npx|npm|pnpm|yarn|bun|deno|python3?|pip3?|uv|git|gh|make|cargo|go|sleep|cat|less|more|tail|head|tee|grep|rg|ls|cd|clear|echo|watch|vim?|nvim|nano|emacs|ssh|docker|kubectl|terraform|tmux|bash|zsh|sh|fish|nu|kelpi)(\s|$)/;
/** A lower-case first word followed somewhere by a flag (`-v`, `--resume`): a command and its options. */
const COMMAND_WITH_FLAG = /^[a-z][\w.-]*\s(.*\s)?--?[A-Za-z]/;

/**
 * Device round 1: true when a title reads as a COMMAND LINE or a path rather than a task. A
 * Working row showed `clear; cat /Users/ben/tmp/…` as an agent's task: the shell's title was the
 * command it was running, and the agent never set one of its own. A title is a command when it
 * holds `;`, `&&` or `|`, starts with `/` or `~/`, or is the shell integration's echo of the
 * command it runs (a program a shell runs, then its arguments, or a command and its flags).
 */
export function titleIsACommand(title: string): boolean {
    const text = title.trim();
    if (text.length === 0) return false;
    if (SHELL_OPERATORS.test(text)) return true;
    if (text.startsWith('/') || text.startsWith('~/') || text === '~') return true;
    return COMMAND_ECHO.test(text) || COMMAND_WITH_FLAG.test(text);
}

/**
 * The task an agent set as its terminal title, or null. The marks before it go (a spinner frame
 * is not part of the task), and a title that is only the agent's name, a shell, a place or a
 * command line is no task at all.
 */
export function agentTaskTitle(title: string | null, agentKind: string | null, workingDirectory: string | null, homeDirectory: string): string | null {
    if (agentKind === null || title === null) return null;
    // A path's own `/` or `~` would go with the marks, so a place is caught before they come off.
    if (titleIsAPlace(title.trim(), workingDirectory, homeDirectory)) return null;
    if (titleIsACommand(title)) return null;
    const task = title.replace(LEADING_MARKS, '').trim();
    if (task.length === 0) return null;
    if (BARE_PROCESS.test(task)) return null;
    if (titleIsACommand(task)) return null;
    if (task.toLowerCase() === agentKind.toLowerCase() || task.toLowerCase() === agentName(agentKind).toLowerCase()) return null;
    if (titleIsAPlace(task, workingDirectory, homeDirectory)) return null;
    return task;
}

/** A pane's name and, for an agent, its task. */
export function phonePaneName(pane: PaneModel, homeDirectory: string): PhonePaneName {
    return {
        name: phonePaneTitle(pane, homeDirectory),
        task: agentTaskTitle(pane.title, pane.agentKind, pane.workingDirectory, homeDirectory)
    };
}

/**
 * What a Working row says a running pane is doing (device round 1): an agent's task; else, for an
 * agent, its name ("Claude"); else the pane's name, unless that name is itself a command line or a
 * path (a shell's title while it runs `clear; cat …`), which says "Working".
 */
export function phoneWorkingTitle(input: { readonly paneTitle: string; readonly taskTitle: string | null; readonly agentKind: string | null }): string {
    if (input.taskTitle !== null) return input.taskTitle;
    if (input.agentKind !== null) return agentName(input.agentKind);
    return titleIsACommand(input.paneTitle) ? 'Working' : input.paneTitle;
}

/** The name and the task as one line: "Claude · Fix the flaky rotation tests", or just "Claude". */
export function phonePaneLine(pane: PaneModel, homeDirectory: string): string {
    const { name, task } = phonePaneName(pane, homeDirectory);
    return task === null ? name : `${name} · ${task}`;
}

export interface PhonePaneContextInput {
    readonly workspaceName?: string | null | undefined;
    readonly branch?: string | null | undefined;
    readonly hostName?: string | null | undefined;
    /** How many hosts the phone shows: the host is named only when there is more than one. */
    readonly hostCount: number;
}

/** The parts of the line that says where a pane is, in order, empty ones left out. */
export function phonePaneContextParts(input: PhonePaneContextInput): readonly string[] {
    const parts: string[] = [];
    if (input.workspaceName !== null && input.workspaceName !== undefined && input.workspaceName.length > 0) parts.push(input.workspaceName);
    if (input.branch !== null && input.branch !== undefined && input.branch.length > 0) parts.push(input.branch);
    if (input.hostCount > 1 && input.hostName !== null && input.hostName !== undefined && input.hostName.length > 0) parts.push(input.hostName);
    return parts;
}

/** "api: grazing days · main · Studio": where a pane is, in words. */
export function phonePaneContext(input: PhonePaneContextInput): string {
    return phonePaneContextParts(input).join(' · ');
}
