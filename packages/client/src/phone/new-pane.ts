/**
 * New panes: which kinds of pane a phone can open (the switcher's + Terminal, the New sheet's
 * Terminal), how each is opened on the host the workspace lives on, and how the New sheet starts
 * an agent in a new tab of a workspace that already exists (`openPhoneAgentTab`).
 *
 * Every kind goes through that host's own `runtime.commands`, so the origin and a remote host are
 * one code path, and every one is a FOCUSING open (#295's rule for a person's gesture), which is
 * what puts the new pane on screen: the phone shows the daemon's focused pane.
 *
 *   terminal    `pane-create` in the workspace
 *   claude      a terminal, then `claude` typed into it
 *   codex       a terminal, then `codex` typed into it
 *   scratchpad  `create-scratchpad`
 *   web         `web-open` on a blank page, split off the pane on screen
 *   diff        `open-diff` on the repository the pane on screen is working in
 *
 * There is no daemon verb that starts an agent in a pane, so the two agent kinds are a terminal
 * with the agent's command typed into it, exactly what a person would type; the agent then
 * reports itself through its hooks like any other. It is typed only once the shell has drawn
 * something: a new pane's PTY is not spawned until a client attaches at its real size
 * (`pty/spawn-gate.ts`), and a `pane-send` before that would spawn it at a fallback size and start
 * the agent at the wrong width, or land before a prompt that flushes typeahead.
 *
 * A markdown pane is not offered: it opens a FILE, and a phone has no file to point at. A diff
 * opens on the repository the pane on screen is working in, so it needs no path. Plugin views are
 * listed beside these by the New sheet, from the host's plugin list.
 */

import {
    AGENT_READY_STABLE_MS,
    CLAUDE_TRUST_DIALOG_TEXT,
    CODEX_COMPOSER_GLYPH,
    CODEX_TRUST_DIALOG_TEXT,
    agentLaunchCommand,
    normalizeAgentPrompt
} from '@kelpi/core/agent';

import { isOkReply, replyError, replyText } from '../connection';
import { pluginRequest } from '../plugins/client';
import type { KelpiRuntime } from '../state';

export type PhoneNewPaneKind = 'terminal' | 'claude' | 'codex' | 'scratchpad' | 'web' | 'diff';

export interface PhoneNewPaneOption {
    readonly kind: PhoneNewPaneKind;
    readonly label: string;
}

export const PHONE_NEW_PANE_OPTIONS: readonly PhoneNewPaneOption[] = [
    { kind: 'terminal', label: 'Terminal' },
    { kind: 'claude', label: 'Claude' },
    { kind: 'codex', label: 'Codex' },
    { kind: 'web', label: 'Web' },
    { kind: 'scratchpad', label: 'Scratch' },
    { kind: 'diff', label: 'Diff' }
];

export interface PhoneNewPaneTarget {
    readonly runtime: KelpiRuntime;
    readonly workspaceID: string;
    /** The pane on screen, which a web pane splits off; null for an empty workspace. */
    readonly anchorPaneID: string | null;
    /** The folder a Diff pane compares: the pane on screen's working directory, when it has one. */
    readonly repoPath: string | null;
}

/** How long a new agent pane may take to draw its first prompt before the command is typed anyway. */
const PROMPT_WAIT_MS = 8_000;
const PROMPT_POLL_MS = 250;
/**
 * How long the phone is given to attach the new pane before the first look at its screen. A
 * capture is itself a demand for the terminal (`pane-capture` flushes the spawn gate), so looking
 * before the phone has attached would spawn the shell at the fallback size this wait exists to
 * avoid. The phone shows the focused pane, which the create just made the new one, so its attach
 * is a render and a round trip away.
 */
const ATTACH_GRACE_MS = 1_200;

async function waitForFirstOutput(runtime: KelpiRuntime, paneID: string, sleep: (ms: number) => Promise<void>): Promise<void> {
    await sleep(ATTACH_GRACE_MS);
    const deadline = Date.now() + PROMPT_WAIT_MS;
    while (Date.now() < deadline) {
        try {
            const reply = await runtime.commands.capturePane({ target: paneID, lines: 5 });
            if (isOkReply(reply) && (replyText(reply, 'text') ?? '').trim().length > 0) return;
        } catch {
            // A capture that fails says nothing about the prompt; keep looking until the deadline.
        }
        await sleep(PROMPT_POLL_MS);
    }
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Open one pane of `kind`. Resolves to null once the daemon has taken it (and, for an agent, been
 * typed to), or to what went wrong in words a toast can show.
 */
export async function openPhonePane(target: PhoneNewPaneTarget, kind: PhoneNewPaneKind, sleep: (ms: number) => Promise<void> = defaultSleep): Promise<string | null> {
    const { runtime, workspaceID } = target;
    try {
        switch (kind) {
            case 'scratchpad': {
                const reply = await runtime.commands.createScratchpad({ workspaceID });
                return isOkReply(reply) ? null : replyError(reply);
            }
            case 'web': {
                const reply = await runtime.commands.raw({
                    command: 'web-open',
                    url: 'about:blank',
                    private: false,
                    ...(target.anchorPaneID === null ? {} : { pane_id: target.anchorPaneID, target: target.anchorPaneID }),
                    focus: true,
                    gesture: true
                });
                return isOkReply(reply) ? null : replyError(reply);
            }
            case 'diff': {
                if (target.repoPath === null) return 'This pane has no folder to diff.';
                // The pane on screen routes it: its workspace takes the diff, and its folder is what
                // a paired device's diff is judged by (socket-handlers.md §8.2.1).
                const reply = await runtime.commands.openDiff({ repoPath: target.repoPath, ...(target.anchorPaneID === null ? {} : { paneID: target.anchorPaneID }), focus: true });
                return isOkReply(reply) ? null : replyError(reply);
            }
            case 'terminal':
            case 'claude':
            case 'codex': {
                const reply = await runtime.commands.createPane({ workspace: workspaceID });
                if (!isOkReply(reply)) return replyError(reply);
                if (kind === 'terminal') return null;
                const paneID = replyText(reply, 'pane_id');
                if (paneID === undefined) return `Opened a terminal, but could not start ${kind} in it.`;
                await waitForFirstOutput(runtime, paneID, sleep);
                const sent = await runtime.commands.sendText({ target: paneID, text: kind });
                return isOkReply(sent) ? null : replyError(sent);
            }
        }
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

/** Open a plugin's pane view in the workspace; null, or what went wrong. */
export async function openPhonePluginView(target: PhoneNewPaneTarget, pluginID: string, viewID: string): Promise<string | null> {
    try {
        await pluginRequest(target.runtime, 'open', { pluginID, viewID, workspaceID: target.workspaceID, focus: true });
        return null;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

// ── an agent in a new tab (the New sheet's "this workspace" and "an existing workspace") ─

/** The agent the New sheet starts in a new tab, and what becomes of its prompt. */
export interface PhoneAgentLaunch {
    readonly kind: 'claude' | 'codex';
    /** The prompt as typed; blank starts the agent with nothing. */
    readonly prompt: string;
    /**
     * "Send the prompt now": true submits the prompt once the agent's input is there (a paste,
     * then Enter); false pastes it there unsubmitted, for the person to read first. The desktop
     * sheet's "Send immediately" and the daemon's send and prefill (wire-protocol.md §6.3).
     */
    readonly send: boolean;
}

export type PhoneAgentTabResult =
    | { readonly ok: true; readonly paneID: string; readonly delivered: 'sent' | 'prefilled' | 'none' }
    /** Nothing was opened: the sheet keeps everything and shows `error`. */
    | { readonly ok: false; readonly opened: false; readonly error: string }
    /**
     * The tab is open but the prompt did not reach the agent: `failed`, the agent's command was
     * never typed (no agent); `fallback`, the agent started but the prompt was not delivered. The
     * words are `agent-launch`'s (`agentLaunchProblem`), so the phone says what the desktop says.
     */
    | {
          readonly ok: false;
          readonly opened: true;
          readonly paneID: string;
          readonly outcome: 'failed' | 'fallback';
          readonly reason: 'timeout' | 'pane-exited' | null;
      };

/** How long an agent may take to draw its input before the phone gives up on delivering. */
export const AGENT_INPUT_WAIT_MS = 30_000;
/** How long a trust dialog on screen may hold delivery: the person can answer it meanwhile. */
export const AGENT_TRUST_WAIT_MS = 180_000;
/** Between two looks at the screen; two equal looks this far apart are a screen at rest. */
const AGENT_INPUT_POLL_MS = Math.max(AGENT_READY_STABLE_MS, 300);
/** Between the paste and its Enter: the composer's split, so the Enter is never inside the paste. */
const SEND_ENTER_DELAY_MS = 30;

function collapse(text: string): string {
    return text.replace(/\s+/g, ' ');
}

const CODEX_NUMBERED_OPTION = new RegExp(`^${CODEX_COMPOSER_GLYPH}\\s*\\d+\\.`);

/** Codex's input line is drawn (`› Ask Codex to do anything`), and it is not a menu's cursor. */
export function codexComposerShown(screen: string): boolean {
    return screen.split('\n').some((row) => {
        const text = row.trimStart();
        return text.startsWith(CODEX_COMPOSER_GLYPH) && !CODEX_NUMBERED_OPTION.test(text);
    });
}

/** A trust dialog is up ("Is this a project you … trust", "Trust this folder?"). */
export function trustDialogShown(kind: 'claude' | 'codex', screen: string): boolean {
    return collapse(screen).includes(collapse(kind === 'claude' ? CLAUDE_TRUST_DIALOG_TEXT : CODEX_TRUST_DIALOG_TEXT));
}

/** The shell said the command does not exist: whatever is on screen is the shell's, not an agent's. */
const NOT_STARTED = /command not found|not found: |No such file or directory|Unknown command/i;

export interface PaneAgentFacts {
    readonly agentKind: string | null;
    readonly agentSessionID: string | null;
}

function paneFacts(runtime: KelpiRuntime, paneID: string): PaneAgentFacts | null {
    for (const workspace of runtime.store.getState().daemon.state.workspaces) {
        const pane = workspace.panes.find((candidate) => candidate.id === paneID);
        if (pane !== undefined) return { agentKind: pane.agentKind, agentSessionID: pane.agentSessionID };
    }
    return null;
}

/** Claude Code's SessionStart hook has bound a session to the pane (it is new, so it is this launch's). */
function claudeBound(facts: PaneAgentFacts): boolean {
    return facts.agentKind === 'claude' && facts.agentSessionID !== null;
}

/**
 * Is the agent's input there to deliver into? The phone cannot see the terminal's modes or its
 * foreground process the way the daemon's launcher does (`defaultAgentReadiness`), so it asks for
 * the strongest sign it CAN see, and delivers nothing on anything weaker:
 *
 *   - Claude Code: its SessionStart hook bound a session to this pane. That arrives only after the
 *     trust dialog is accepted and once Claude is the program in the pane, so a paste cannot land
 *     in the shell. As in core's rule, the trust dialog's words are read only BEFORE the binding:
 *     after it they may linger on a normal-screen renderer, and mean nothing;
 *   - Codex: its composer line is drawn, no trust dialog is up, and the shell has not said the
 *     command does not exist (Codex runs no hook before its first turn).
 *
 * Either way the screen must also be at rest: the same on two looks `AGENT_INPUT_POLL_MS` apart.
 */
export function agentInputReady(kind: 'claude' | 'codex', facts: PaneAgentFacts, screen: string): boolean {
    if (screen.trim().length === 0) return false;
    if (kind === 'claude') return claudeBound(facts);
    return !trustDialogShown(kind, screen) && !NOT_STARTED.test(screen) && codexComposerShown(screen);
}

/** A trust dialog that still matters: Claude's only before its session binds, Codex's while drawn. */
function trustDialogHolds(kind: 'claude' | 'codex', facts: PaneAgentFacts, screen: string): boolean {
    if (kind === 'claude' && claudeBound(facts)) return false;
    return trustDialogShown(kind, screen);
}

async function screenText(runtime: KelpiRuntime, paneID: string): Promise<string | null> {
    try {
        const reply = await runtime.commands.capturePane({ target: paneID, lines: 60 });
        return isOkReply(reply) ? (replyText(reply, 'text') ?? '') : null;
    } catch {
        return null;
    }
}

async function waitForAgentInput(
    runtime: KelpiRuntime,
    paneID: string,
    kind: 'claude' | 'codex',
    sleep: (ms: number) => Promise<void>,
    now: () => number
): Promise<'ready' | 'timeout' | 'pane-exited'> {
    const started = now();
    let deadline = started + AGENT_INPUT_WAIT_MS;
    let previous: string | null = null;
    while (now() < deadline) {
        const facts = paneFacts(runtime, paneID);
        if (facts === null) return 'pane-exited';
        const screen = await screenText(runtime, paneID);
        if (screen !== null && trustDialogHolds(kind, facts, screen)) {
            // The person may be answering it: hold on, up to the trust dialog's own limit.
            deadline = Math.min(started + AGENT_TRUST_WAIT_MS, now() + AGENT_INPUT_WAIT_MS);
            previous = null;
        } else if (screen !== null && agentInputReady(kind, facts, screen)) {
            if (previous === screen) return 'ready';
            previous = screen;
        } else {
            previous = null;
        }
        await sleep(AGENT_INPUT_POLL_MS);
    }
    return 'timeout';
}

/** The command the host's own config names for the agent (`agent-claude-command`), or the default. */
export function hostAgentCommand(runtime: KelpiRuntime, kind: 'claude' | 'codex'): string {
    const general = runtime.store.getState().settings.value.general;
    return agentLaunchCommand(kind, kind === 'claude' ? general.agentClaudeCommand : general.agentCodexCommand);
}

/**
 * Start an agent in a NEW TAB of a workspace that exists, the way `openPhonePane` starts one in a
 * new pane: `workspace-tab-new` opens a terminal tab (focused, so it is the pane the phone shows),
 * `onTab` is told its pane so the caller can show it (which attaches it and lets its shell spawn at
 * the phone's size), and once the shell has drawn something the agent's command is typed: the
 * command alone, never the prompt, so the prompt is never read by a shell (no quoting to get wrong
 * in tcsh or nushell, no line-length limit, no tab completion).
 *
 * The prompt then goes to the AGENT, once its input is there (`agentInputReady`): pasted, and for
 * send followed by Enter in a write of its own (the composer's sequence), or not at all, in which
 * case the result says so and the caller offers it back.
 *
 * The prompt is normalized first with the daemon's own rule (`normalizeAgentPrompt`), so a NUL or
 * an oversized prompt is refused before anything opens.
 */
export async function openPhoneAgentTab(
    target: { readonly runtime: KelpiRuntime; readonly workspaceID: string },
    launch: PhoneAgentLaunch,
    options: {
        readonly onTab?: ((paneID: string) => void) | undefined;
        readonly sleep?: ((ms: number) => Promise<void>) | undefined;
        readonly now?: (() => number) | undefined;
    } = {}
): Promise<PhoneAgentTabResult> {
    const { runtime, workspaceID } = target;
    const sleep = options.sleep ?? defaultSleep;
    const now = options.now ?? Date.now;
    const normalized = normalizeAgentPrompt(launch.prompt);
    if (!normalized.ok) return { ok: false, opened: false, error: normalized.error };
    const prompt = normalized.prompt;
    const command = hostAgentCommand(runtime, launch.kind);

    let opened: string | undefined;
    try {
        const reply = await runtime.commands.raw({ command: 'workspace-tab-new', workspace_id: workspaceID, kind: 'terminal' });
        if (!isOkReply(reply)) return { ok: false, opened: false, error: replyError(reply) };
        opened = replyText(reply, 'pane_id');
    } catch (error) {
        return { ok: false, opened: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (opened === undefined) return { ok: false, opened: false, error: 'the host did not say which pane it opened' };
    const paneID = opened;
    options.onTab?.(paneID);

    await waitForFirstOutput(runtime, paneID, sleep);
    try {
        if (!isOkReply(await runtime.commands.sendText({ target: paneID, text: command }))) return { ok: false, opened: true, paneID, outcome: 'failed', reason: null };
    } catch {
        return { ok: false, opened: true, paneID, outcome: 'failed', reason: null };
    }
    if (prompt === null) return { ok: true, paneID, delivered: 'none' };
    const ready = await waitForAgentInput(runtime, paneID, launch.kind, sleep, now);
    if (ready !== 'ready') return { ok: false, opened: true, paneID, outcome: 'fallback', reason: ready };
    try {
        const pasted = await runtime.commands.sendText({ target: paneID, text: prompt, bare: true });
        if (!isOkReply(pasted)) return { ok: false, opened: true, paneID, outcome: 'fallback', reason: null };
    } catch {
        return { ok: false, opened: true, paneID, outcome: 'fallback', reason: null };
    }
    if (!launch.send) return { ok: true, paneID, delivered: 'prefilled' };
    await sleep(SEND_ENTER_DELAY_MS);
    // The paste went in; an Enter that fails leaves it there unsent, which is a prefill, never a loss.
    const entered = await runtime.commands.sendKey({ target: paneID, key: 'enter' }).catch(() => null);
    return { ok: true, paneID, delivered: entered !== null && isOkReply(entered) ? 'sent' : 'prefilled' };
}
