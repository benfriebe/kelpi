/**
 * The pane agent status machine as a pure reducer.
 * Spec: docs/agent-lifecycle.md §5, workspace-feature.md §7.10.
 *
 *                  agentStarted            agentStopped(bg=0)
 *         idle ------------------> running -------------------> waitingForInput
 *          ^                        ^   |                            |    ^
 *          |     clearPaneStatus    |   | agentStopped(bg>0)         |    | agentError
 *          +------------------------+   +--(stays running)----------+    | (from any)
 *
 * plus `agentResumed`, which takes an armed waitingForInput or idle pane back to running (§5.11).
 *
 * Callers own routing: an event for a pane id no workspace contains is a total no-op
 * (invariant 1), and lifecycle events reach parked panes too (invariant 2).
 *
 * The turn memory (§5.11) rides beside the state: the caller passes the pane's in the context
 * and stores the one the result returns. Every rule about it is here, so the daemon's two
 * dispatchers (the hook handlers and the WS status verbs) cannot disagree about it.
 */

import {
    DEFAULT_ERROR_MESSAGE,
    EMPTY_AGENT_TURN,
    ERROR_NOTIFICATION_TITLE,
    WAITING_NOTIFICATION_BODY
} from './types.js';
import type {
    AgentEvent,
    AgentEventEffects,
    AgentEventResult,
    AgentTurnMemory,
    PaneAgentState,
    PaneKind,
    PendingNotification,
    PendingPrompt
} from './types.js';

export interface AgentEventContext {
    /** Epoch ms used for `agentStartedAt`. */
    readonly now: number;
    /** Defaults to "shell"; only the manual override consults it. */
    readonly paneKind?: PaneKind | undefined;
    /** The pane's turn memory (§5.11); absent reads as `EMPTY_AGENT_TURN`. */
    readonly turn?: AgentTurnMemory | undefined;
}

/** Claude's reminder, about 60 s after a turn ended with nobody answering (#472). */
export const IDLE_PROMPT_NOTIFICATION_TYPE = 'idle_prompt';

/**
 * #483: the notification types that mean "the agent is blocked on an answer inside its turn":
 * Claude's permission prompt and its two MCP elicitation dialogs. Answering one fires no
 * UserPromptSubmit, so the answered tool's result (`resume`) is what puts the pane back.
 */
export const ARMING_NOTIFICATION_TYPES: ReadonlySet<string> = new Set([
    'permission_prompt',
    'elicitation_dialog',
    'elicitation_url_dialog'
]);

/**
 * Claude's notification types that report something without anyone waiting on this pane: a sign-in
 * finished (or could not be saved), an MCP elicitation was answered or completed, a background
 * session in agent view finished, a usage-limit wait ended by carrying on, a mod's own
 * notification (Claude Code hooks reference, "Notification"). They post as usual but change no
 * status, so a running pane stays running. A type not listed here or above (`agent_needs_input`,
 * the two quota types that stop and wait, anything newer) keeps the old stop transition.
 */
export const NON_WAITING_NOTIFICATION_TYPES: ReadonlySet<string> = new Set([
    'auth_success',
    'auth_storage_failure',
    'elicitation_complete',
    'elicitation_response',
    'agent_completed',
    'quota_auto_resume_fired',
    'plugin_notification'
]);

/**
 * The types that arm a resume, plus an absent one: an older CLI that does not forward it, or
 * Codex, whose PermissionRequest is wired to `notification`.
 */
export function notificationArmsResume(notificationType: string | undefined): boolean {
    return notificationType === undefined || ARMING_NOTIFICATION_TYPES.has(notificationType);
}

/** A bound on the pending prompts one turn can hold; the oldest goes first past it. */
export const MAX_PENDING_PROMPTS = 32;

/**
 * #483: `prompt` is open (Claude's PermissionRequest reached the daemon). Recorded before the
 * provider decides, so a resume from a parallel tool cannot slip in meanwhile.
 */
export function withPendingPrompt(turn: AgentTurnMemory, prompt: PendingPrompt): AgentTurnMemory {
    if (turn.pendingPrompts.some((open) => open.key === prompt.key)) return turn;
    return { ...turn, pendingPrompts: [...turn.pendingPrompts, prompt].slice(-MAX_PENDING_PROMPTS) };
}

/** #483: the prompt `key` was decided without a prompt (a provider allowed or denied it). */
export function withoutPendingPrompt(turn: AgentTurnMemory, key: string): AgentTurnMemory {
    const index = turn.pendingPrompts.findIndex((open) => open.key === key);
    if (index < 0) return turn;
    return { ...turn, pendingPrompts: turn.pendingPrompts.filter((_, at) => at !== index) };
}

/**
 * #483: the tools whose input Claude itself changes between the prompt and the result:
 * AskUserQuestion's result adds the `answers`, ExitPlanMode's the plan and its file. Only these
 * may fall back from the exact key to "the same agent and tool". For any other tool that fallback
 * would let a parallel call that never prompted (an allowed `npm test` finishing beside a
 * prompted `rm`) answer the open prompt, and mark the pane running while it is still on screen.
 */
export const INPUT_CHANGING_TOOLS: ReadonlySet<string> = new Set(['AskUserQuestion', 'ExitPlanMode']);

/**
 * #483: which open prompt a tool result answers, or -1. The exact key first. Failing that, and
 * only for an `INPUT_CHANGING_TOOLS` tool, the OLDEST open prompt of the same agent and tool:
 * prompts answer in the order they were asked. Any other mismatch (another agent's result, a
 * parallel call that never prompted, an input another hook rewrote with `updatedInput`) answers
 * nothing, which fails safe to the pane waiting until the turn's Stop.
 */
export function answeredPrompt(
    pending: readonly PendingPrompt[],
    result: { readonly promptKey?: string | undefined; readonly agentID?: string | undefined; readonly toolName?: string | undefined }
): number {
    if (result.promptKey !== undefined) {
        const exact = pending.findIndex((open) => open.key === result.promptKey);
        if (exact >= 0) return exact;
    }
    if (result.toolName === undefined || !INPUT_CHANGING_TOOLS.has(result.toolName)) return -1;
    const agentID = result.agentID ?? null;
    return pending.findIndex((open) => open.agentID === agentID && open.toolName === result.toolName);
}

/**
 * The open prompts left once the one at `index` is answered. That agent's prompts asked before it
 * go too: an agent that carried on past them was never going to report them (a subagent's prompt
 * declined with Esc, an auto-denied request, a declined Codex approval), and kept they would hold
 * the pane waiting for the rest of the turn. Other agents' prompts stay.
 */
function afterAnswer(pending: readonly PendingPrompt[], index: number): PendingPrompt[] {
    const agentID = pending[index]?.agentID ?? null;
    return pending.filter((open, at) => at > index || (at < index && open.agentID !== agentID));
}

interface EffectOverrides {
    readonly changed?: boolean;
    readonly persist?: boolean;
    readonly persistImmediately?: boolean;
    readonly refreshIndicators?: boolean;
    readonly notification?: PendingNotification | null;
    readonly removeDeliveredNotification?: boolean;
}

function effects(next: PaneAgentState, overrides: EffectOverrides = {}): AgentEventEffects {
    return {
        changed: overrides.changed ?? true,
        persist: overrides.persist ?? true,
        persistImmediately: overrides.persistImmediately ?? false,
        refreshIndicators: overrides.refreshIndicators ?? true,
        hasBackgroundWork: next.backgroundTaskCount > 0,
        notification: overrides.notification ?? null,
        removeDeliveredNotification: overrides.removeDeliveredNotification ?? false
    };
}

/** An event that changes nothing at all: no persist, no indicator refresh, no notification. */
function unchanged(state: PaneAgentState, turn: AgentTurnMemory, notification: PendingNotification | null = null): AgentEventResult {
    return {
        state,
        effects: effects(state, { changed: false, persist: false, refreshIndicators: false, notification }),
        turn
    };
}

/**
 * The turn memory after a transition from `before` to `after`. #472: entering running starts a
 * new run, which has had no banner yet, so a later `idle_prompt` about it may remind once.
 */
function turnAfter(
    turn: AgentTurnMemory,
    before: PaneAgentState,
    after: PaneAgentState,
    resumeArmed: AgentTurnMemory['resumeArmed'],
    pendingPrompts: readonly PendingPrompt[] = turn.pendingPrompts
): AgentTurnMemory {
    const entered = after.status === 'running' && before.status !== 'running';
    return { resumeArmed, bannerSinceRun: entered ? false : turn.bannerSinceRun, pendingPrompts };
}

/** Shared by `agentStopped` and `notification` - both take the same transition (§5.3). */
function applyStop(
    state: PaneAgentState,
    backgroundTaskCount: number,
    now: number
): PaneAgentState {
    if (backgroundTaskCount > 0) {
        // The turn ended but background shells/subagents are still in flight: FORCE
        // running so the repeat Stops fired as each unit completes are idempotent.
        return {
            ...state,
            backgroundTaskCount,
            status: 'running',
            agentStartedAt: state.status === 'running' ? state.agentStartedAt : now
        };
    }
    return { ...state, backgroundTaskCount, status: 'waitingForInput' };
}

export function reduceAgentEvent(
    state: PaneAgentState,
    event: AgentEvent,
    context: AgentEventContext
): AgentEventResult {
    const now = context.now;
    const turn = context.turn ?? EMPTY_AGENT_TURN;
    switch (event.type) {
        case 'agentStarted': {
            // The elapsed clock restarts on every non-running → running transition, and
            // a `start` arriving while already running means the previous stop was missed
            // (the app resets the status to idle first) - so it is always a fresh run, with a
            // fresh turn memory.
            const next: PaneAgentState = {
                ...state,
                // A bare start can precede SessionStart. Never pass another
                // agent's id or launch profile to the new agent on restart.
                ...(state.agentKind !== null && state.agentKind !== event.agent
                    ? { agentSessionID: null, agentProfileName: null, pendingCodexSessionID: null }
                    : {}),
                agentStartedAt: now,
                status: 'running',
                agentKind: event.agent,
                backgroundTaskCount: 0
            };
            return { state: next, effects: effects(next), turn: EMPTY_AGENT_TURN };
        }
        case 'agentStopped': {
            const next = applyStop(state, event.backgroundTaskCount, now);
            return {
                state: next,
                effects: effects(next, {
                    notification: {
                        source: 'stop',
                        title: null,
                        body: WAITING_NOTIFICATION_BODY
                    }
                }),
                // The turn is over: a tool result landing after it (a background subagent's)
                // must not flip the finished pane back to running.
                turn: turnAfter(turn, state, next, null, [])
            };
        }
        case 'notification': {
            const banner: PendingNotification = { source: 'agentNotification', title: event.title, body: event.body };
            if (event.notificationType !== undefined && NON_WAITING_NOTIFICATION_TYPES.has(event.notificationType)) {
                // Nobody waits on this pane because of it: a banner as usual, nothing else.
                return unchanged(state, turn, banner);
            }
            const idlePrompt = event.notificationType === IDLE_PROMPT_NOTIFICATION_TYPE;
            if (idlePrompt && state.status !== 'running') {
                // #472: Claude's idle reminder describes a turn the Stop already ended, so it
                // changes no status: above all it never raises a pane the user acknowledged back
                // to waiting. It only reminds, and only about a pane still waiting that has had no
                // banner since it last ran (one the user watched end, then walked away from).
                const remind = state.status === 'waitingForInput' && !turn.bannerSinceRun;
                return unchanged(state, turn, remind ? banner : null);
            }
            // Every other type, and an `idle_prompt` on a running pane (its Stop was missed, so
            // this is the turn's end), takes the stop transition as it always has.
            const next = applyStop(state, event.backgroundTaskCount, now);
            // A line with no session of its own (a plugin's `agents.notify`, a manual `kelpi event
            // notification`) keeps the session already armed: it must not strand the resume the
            // hook's own prompt is waiting for.
            const arms = notificationArmsResume(event.notificationType);
            const resumeArmed = arms
                ? { sessionID: event.sessionID ?? turn.resumeArmed?.sessionID ?? null }
                : idlePrompt
                  ? null
                  : turn.resumeArmed;
            // A Codex approval names its prompt on this very line; an idle_prompt ending the turn
            // closes every prompt with it.
            const pending = idlePrompt
                ? []
                : arms && event.promptKey !== undefined && event.toolName !== undefined
                  ? withPendingPrompt(turn, { key: event.promptKey, agentID: event.agentID ?? null, toolName: event.toolName })
                        .pendingPrompts
                  : turn.pendingPrompts;
            return {
                state: next,
                effects: effects(next, { notification: banner }),
                turn: turnAfter(turn, state, next, resumeArmed, pending)
            };
        }
        case 'agentResumed': {
            // #483: a resume must answer a prompt this turn opened (`answeredPrompt`). Any other
            // tool result (another agent's or a parallel call's, which share the parent's session
            // id) is ignored entirely, and so is one whose prompt the daemon never saw. That fails
            // safe, to the pane waiting until the turn's Stop.
            const index = answeredPrompt(turn.pendingPrompts, event);
            if (index < 0) return unchanged(state, turn);
            const pending = afterAnswer(turn.pendingPrompts, index);
            // Then only when no other prompt is still open, a prompt armed the pane for this
            // session, and it is not running already.
            const armed = turn.resumeArmed;
            if (
                pending.length > 0 ||
                armed === null ||
                state.status === 'running' ||
                armed.sessionID !== (event.sessionID ?? null)
            ) {
                return unchanged(state, { ...turn, pendingPrompts: pending });
            }
            // The same turn carrying on, so the elapsed clock and the background count stay as
            // they were. A `start` here would restart both and tell plugins a new turn began.
            const next: PaneAgentState = { ...state, status: 'running' };
            return { state: next, effects: effects(next), turn: turnAfter(turn, state, next, null, pending) };
        }
        case 'agentError': {
            const next: PaneAgentState = {
                ...state,
                status: 'waitingForInput',
                backgroundTaskCount: 0
            };
            return {
                state: next,
                effects: effects(next, {
                    notification: {
                        source: 'error',
                        title: ERROR_NOTIFICATION_TITLE,
                        body: event.message ?? DEFAULT_ERROR_MESSAGE
                    }
                }),
                turn: turnAfter(turn, state, next, null, [])
            };
        }
        case 'sessionStarted': {
            // Does NOT touch status or agentStartedAt; the count reset bounds a stuck
            // running state when a final empty Stop was lost.
            const reportedProfile = event.profileName?.trim();
            const next: PaneAgentState = {
                ...state,
                agentSessionID: event.sessionID,
                ...(state.pendingCodexSessionID != null ? { pendingCodexSessionID: null } : {}),
                agentKind: event.agent,
                // The hook reports the KELPI_PROFILE of the environment the session actually
                // runs in; an event without one (older CLI) keeps the last-known value.
                agentProfileName:
                    reportedProfile !== undefined && reportedProfile !== ''
                        ? reportedProfile
                        : state.agentProfileName,
                backgroundTaskCount: 0
            };
            // Another session replacing the bound one disarms a resume and closes its prompts.
            // Every hook line's §4.2 dual-fire re-binds the session it came from, right after it,
            // so the session already bound, the one armed, and a first binding all keep them: a
            // PermissionRequest's own dual-fire must not close the prompt it just opened.
            const keeps =
                state.agentSessionID === null ||
                event.sessionID === state.agentSessionID ||
                event.sessionID === turn.resumeArmed?.sessionID;
            return {
                state: next,
                effects: effects(next, { refreshIndicators: false }),
                turn: keeps ? turnAfter(turn, state, next, turn.resumeArmed) : turnAfter(turn, state, next, null, [])
            };
        }
        case 'sessionEnded': {
            // Match guard: /clear and compaction fire SessionEnd(old) + SessionStart(new)
            // in either order; only the matching id is cleared. Always persists now.
            // The profile travels with the id: once the session it described is gone there is
            // nothing left to resume under it, and a survivor would pin the pane to a stale
            // profile after a deliberate workspace switch (an older CLI never reports a new
            // one, so "keep last-known" would hold the stale name forever).
            const matches = (state.agentSessionID ?? state.pendingCodexSessionID) === event.sessionID;
            const next: PaneAgentState = matches
                ? { ...state, agentSessionID: null, pendingCodexSessionID: null, agentProfileName: null }
                : state;
            return {
                state: next,
                effects: effects(next, {
                    changed: matches,
                    persistImmediately: true,
                    refreshIndicators: false
                }),
                // An agent that exits has no turn to carry on, whichever session ended.
                turn: turnAfter(turn, state, next, null, [])
            };
        }
        case 'setPaneStatus': {
            const paneKind = context.paneKind ?? 'shell';
            if (paneKind !== 'shell') {
                // Status is a shell-only concept: a dispatch for any other pane type is a
                // complete no-op (no effects at all).
                return unchanged(state, turn);
            }
            const next: PaneAgentState = {
                ...state,
                agentStartedAt:
                    event.status === 'running' && state.status !== 'running'
                        ? now
                        : state.agentStartedAt,
                status: event.status,
                backgroundTaskCount: 0
            };
            // The user took the status over by hand; a tool result landing later must not undo
            // the choice (Idle on a prompt they abandoned, say).
            return { state: next, effects: effects(next), turn: turnAfter(turn, state, next, null, []) };
        }
        case 'clearPaneStatus': {
            // Only waitingForInput is cleared - never clobber a run that started during
            // the client's 600 ms focus-dwell window. The turn memory is left alone: clicking
            // into the pane is how the user answers a prompt, so the resume it armed must
            // survive the dwell's clear.
            const cleared = state.status === 'waitingForInput';
            const next: PaneAgentState = cleared ? { ...state, status: 'idle' } : state;
            return {
                state: next,
                effects: effects(next, {
                    changed: cleared,
                    removeDeliveredNotification: true
                }),
                turn
            };
        }
    }
}
