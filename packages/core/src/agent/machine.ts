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
    PendingNotification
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
 * #483: a notification that means "the agent is blocked on an answer inside its turn". Answering
 * one fires no UserPromptSubmit, so the turn's next finished tool (`resume`) is what puts the
 * pane back. Claude's permission prompt and its MCP elicitations, and an absent type: an older
 * CLI that does not forward it, or Codex, whose PermissionRequest is wired to `notification`.
 */
export function notificationArmsResume(notificationType: string | undefined): boolean {
    return (
        notificationType === undefined ||
        notificationType === 'permission_prompt' ||
        notificationType.startsWith('elicitation_')
    );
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
    resumeArmed: AgentTurnMemory['resumeArmed']
): AgentTurnMemory {
    const entered = after.status === 'running' && before.status !== 'running';
    return { resumeArmed, bannerSinceRun: entered ? false : turn.bannerSinceRun };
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
                turn: turnAfter(turn, state, next, null)
            };
        }
        case 'notification': {
            const idlePrompt = event.notificationType === IDLE_PROMPT_NOTIFICATION_TYPE;
            if (idlePrompt && state.status !== 'running') {
                // #472: Claude's idle reminder describes a turn the Stop already ended, so it
                // changes no status: above all it never raises a pane the user acknowledged back
                // to waiting. It only reminds, and only about a pane still waiting that has had no
                // banner since it last ran (one the user watched end, then walked away from).
                const remind = state.status === 'waitingForInput' && !turn.bannerSinceRun;
                return unchanged(
                    state,
                    turn,
                    remind ? { source: 'agentNotification', title: event.title, body: event.body } : null
                );
            }
            // Every other type, and an `idle_prompt` on a running pane (its Stop was missed, so
            // this is the turn's end), takes the stop transition as it always has.
            const next = applyStop(state, event.backgroundTaskCount, now);
            // A line with no session of its own (a plugin's `agents.notify`, a manual `kelpi event
            // notification`) keeps the session already armed: it must not strand the resume the
            // hook's own prompt is waiting for.
            const resumeArmed = notificationArmsResume(event.notificationType)
                ? { sessionID: event.sessionID ?? turn.resumeArmed?.sessionID ?? null }
                : idlePrompt
                  ? null
                  : turn.resumeArmed;
            return {
                state: next,
                effects: effects(next, {
                    notification: {
                        source: 'agentNotification',
                        title: event.title,
                        body: event.body
                    }
                }),
                turn: turnAfter(turn, state, next, resumeArmed)
            };
        }
        case 'agentResumed': {
            // #483: only after a prompt armed it, only for the session that prompt came from, and
            // never on a pane already running. Anything else (a tool result after the Stop, from a
            // background subagent, or from another session) is a silent no-op.
            const armed = turn.resumeArmed;
            if (armed === null || state.status === 'running' || armed.sessionID !== (event.sessionID ?? null)) {
                return unchanged(state, turn);
            }
            // The same turn carrying on, so the elapsed clock and the background count stay as
            // they were. A `start` here would restart both and tell plugins a new turn began.
            const next: PaneAgentState = { ...state, status: 'running' };
            return { state: next, effects: effects(next), turn: turnAfter(turn, state, next, null) };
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
                turn: turnAfter(turn, state, next, null)
            };
        }
        case 'sessionStarted': {
            // Does NOT touch status or agentStartedAt; the count reset bounds a stuck
            // running state when a final empty Stop was lost.
            const reportedProfile = event.profileName?.trim();
            const next: PaneAgentState = {
                ...state,
                agentSessionID: event.sessionID,
                agentKind: event.agent,
                // The hook reports the KELPI_PROFILE of the environment the session actually
                // runs in; an event without one (older CLI) keeps the last-known value.
                agentProfileName:
                    reportedProfile !== undefined && reportedProfile !== ''
                        ? reportedProfile
                        : state.agentProfileName,
                backgroundTaskCount: 0
            };
            // Another session disarms a resume. The arming line's own §4.2 dual-fire binds the
            // very session it armed for, right after it, so that one keeps it.
            const resumeArmed = turn.resumeArmed?.sessionID === event.sessionID ? turn.resumeArmed : null;
            return {
                state: next,
                effects: effects(next, { refreshIndicators: false }),
                turn: turnAfter(turn, state, next, resumeArmed)
            };
        }
        case 'sessionEnded': {
            // Match guard: /clear and compaction fire SessionEnd(old) + SessionStart(new)
            // in either order; only the matching id is cleared. Always persists now.
            // The profile travels with the id: once the session it described is gone there is
            // nothing left to resume under it, and a survivor would pin the pane to a stale
            // profile after a deliberate workspace switch (an older CLI never reports a new
            // one, so "keep last-known" would hold the stale name forever).
            const matches = state.agentSessionID === event.sessionID;
            const next: PaneAgentState = matches
                ? { ...state, agentSessionID: null, agentProfileName: null }
                : state;
            return {
                state: next,
                effects: effects(next, {
                    changed: matches,
                    persistImmediately: true,
                    refreshIndicators: false
                }),
                // An agent that exits has no turn to carry on, whichever session ended.
                turn: turnAfter(turn, state, next, null)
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
            return { state: next, effects: effects(next), turn: turnAfter(turn, state, next, null) };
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
