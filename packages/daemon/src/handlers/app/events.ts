/**
 * Agent lifecycle events (socket-handlers.md §3, agent-lifecycle.md §5 + §7).
 *
 * All seven are fire-and-forget. Routing uses the parked-INCLUSIVE pane lookup (a `kelpi open
 * --here` source shell keeps running its agent), and an event for a pane no workspace owns is
 * a total no-op.
 *
 * The state transition itself lives in `@kelpi/core/agent` (the store delegates to it); this
 * module owns the *daemon* half: persistence triggers, the notification/attention matrix, and
 * keeping the pane's turn memory (`./agent-turns.ts`, §5.11). `notification` deliberately routes
 * through the agent-stopped transition, so a permission prompt arriving mid-background-work
 * keeps the pane `running` while still notifying (`agentNotification` is not
 * background-suppressed; the synthetic stop notification is). Claude's `idle_prompt` is the
 * exception (#472): it changes no status, and the machine only lets it remind once.
 *
 * #387: every hook line the store applies also publishes one `agent.event` to plugins
 * (`./agent-events.ts`), whether or not a desktop notification is shown. `resume` (#483) is the
 * exception: it fires on every tool call and is the same turn carrying on, so it publishes none;
 * plugins see the status it changes as `state.changed`'s `agent-status-changed`.
 *
 * Phase 2 Chat: each line also tells the transcript locator (`deps.transcripts`) what it learnt.
 * A line's `transcript_path` is checked against the session the same line bound, after the line
 * applied, and kept on the pane only if it passes (`recordTranscript` below); every other line
 * nudges a lookup for a pane bound to a session with no transcript yet.
 *
 * A notification's broadcast also hands the phone push the facts it words itself from
 * (`pushFacts`, `push/words.ts`): the workspace is named in its title, and a permission prompt's
 * body says what the prompt asks. The broadcast, and so every window's banner, is unchanged.
 */

import { notificationDecision, type AgentEvent, type AgentKind } from '@kelpi/core/agent';
import type { AgentResumeMessage, WsNotificationKind } from '@kelpi/protocol';

import { dualFirePrimary, isDualFire } from '../../control/dual-fire.js';
import type { PushFacts } from '../../push/words.js';
import { findPaneAnywhere, workspaceByID } from '../../store/index.js';
import { createAgentHookQueue, hookTranscriptPath, type AgentHookMessage } from './agent-events.js';
import { dispatchAgentEvent } from './agent-turns.js';
import { forCommand } from './common.js';
import type { AppContext, AppDeps, AppHandler } from './context.js';

/** Emitted alongside a notification when the daemon wants the shell to bounce the dock. */
export const ATTENTION_EVENT = 'attention-request';

const NOTIFICATION_KIND: Readonly<Record<'stop' | 'agentNotification' | 'error', WsNotificationKind>> = {
    stop: 'agent-waiting',
    agentNotification: 'agent-notification',
    error: 'agent-error'
};

/** Dedup identity preserved from the Swift app: a re-post replaces the pane's previous one. */
export function notificationDedupeKey(paneID: string): string {
    return `kelpi-${paneID}`;
}

/** Claude's `notification_type` for "Claude needs your permission to use <tool>". */
export const PERMISSION_PROMPT_NOTIFICATION_TYPE = 'permission_prompt';

/**
 * What the phone push of this event's notification may say beyond the event (agent-lifecycle.md
 * §7.8): the pane's agent, and, for Claude's permission prompt only, what the open prompt asks.
 * The type is what ties the two: a pane with no PostToolUse `resume` keeps an answered prompt
 * open until the turn ends, so any other notification in the same turn (an elicitation, a
 * sign-in) would otherwise be described as that older prompt. Read after the dispatch, which
 * leaves a permission prompt's request open (`machine.ts`, `notification`).
 */
function pushFacts(paneID: string, event: AgentEvent, agent: AgentKind | null, deps: AppDeps): PushFacts {
    const ask =
        event.type === 'notification' && event.notificationType === PERMISSION_PROMPT_NOTIFICATION_TYPE
            ? deps.agentTurns.openAsk(paneID)
            : null;
    return { agent, ask };
}

/** True when the store applied the event (false for a muted, unknown or unowned pane). */
export function applyAgentEvent(
    paneID: string,
    event: AgentEvent,
    ctx: AppContext,
    deps: AppDeps
): boolean {
    // #372: the pane's agent is being restarted on a new terminal host; this is the old one dying.
    if (deps.agentEventsMuted(paneID)) return false;
    const state = ctx.store.getState();
    const location = findPaneAnywhere(state, paneID);
    if (location === null) return false;
    const workspace = workspaceByID(state, location.workspaceID);
    if (workspace === null) return false;

    const preview = dispatchAgentEvent(ctx.store, deps.agentTurns, paneID, event, deps.now(), workspace.id);
    if (preview === null) return true;
    const { effects } = preview;

    // §3.6 / issue #178: a cleared session id must survive the next launch.
    if (effects.persistImmediately) deps.persistNow();
    else if (effects.changed && effects.persist) deps.persist();

    const pending = effects.notification;
    if (pending === null) return true;

    const isFocused =
        deps.isPaneFocused !== null
            ? deps.isPaneFocused(paneID, workspace.id)
            : state.lastActiveWorkspaceID === workspace.id && workspace.focusedPaneID === paneID;
    const decision = notificationDecision(pending.source, {
        isFocused,
        isAppActive: deps.isAppActive(),
        backgroundTaskCount: preview.state.backgroundTaskCount,
        muted: workspace.muted
    });
    // §7.6: a muted workspace's events reach plugin observers only (`ws/sync.ts` gates them).
    const audience = decision.observersOnly ? { muted: true } : {};

    if (decision.shouldNotify) {
        // #472: a banner a window can show, about a pane left waiting, is the one `idle_prompt`
        // must not repeat. One the matrix suppressed (the user was looking), a muted workspace's,
        // and one posted while the pane runs (a sign-in notice, background work) do not count,
        // so the reminder still comes once the user walks away from the finished turn.
        if (!decision.observersOnly && preview.state.status === 'waitingForInput') deps.agentTurns.bannerPosted(paneID);
        ctx.broadcast(
            {
                type: 'notification',
                kind: NOTIFICATION_KIND[pending.source],
                paneID,
                workspaceID: workspace.id,
                // A null title means "pane title, falling back to the workspace name".
                title: pending.title ?? location.pane.title ?? workspace.name,
                body: pending.body,
                dedupeKey: notificationDedupeKey(paneID),
                ...audience
            },
            // The phone push's own words (`push/words.ts`); the broadcast above is unchanged.
            { push: pushFacts(paneID, event, preview.state.agentKind, deps) }
        );
    }
    if (decision.shouldBounce) {
        ctx.broadcast({ type: ATTENTION_EVENT, paneID, workspaceID: workspace.id, ...audience });
    }
    return true;
}

export function eventHandlerEntries(deps: AppDeps): readonly (readonly [string, AppHandler])[] {
    const hookEvents = createAgentHookQueue(deps.emitAgentEvent);
    /**
     * Phase 2 Chat (agent-lifecycle.md §1.5): after a line applied, the pane's transcript. A
     * `session-start` names the session, so the path the line carried is checked against it and
     * kept or refused (`transcripts/locator.ts`): a hook's own SessionStart carries its path, and
     * a `stop` or `notification` line's path is checked when its dual-fire binds the line's
     * session, read back from the primary. Every other line only nudges the locator, which looks
     * the transcript up when the pane is bound to a session and holds none.
     */
    const recordTranscript = (msg: AgentHookMessage | AgentResumeMessage, ctx: AppContext): void => {
        if (msg.command === 'session-start') {
            const path = isDualFire(msg) ? hookTranscriptPath(dualFirePrimary(msg)) : msg.transcript_path;
            if (path !== undefined) {
                deps.transcripts.fromHook(ctx.store, { paneID: msg.pane_id, agent: msg.agent, sessionID: msg.session_id, path });
                return;
            }
        }
        deps.transcripts.nudge(ctx.store, msg.pane_id);
    };
    /** Apply one lifecycle message, then build its `agent.event` and hold it for the line's dual-fire. */
    const apply = (msg: AgentHookMessage, event: AgentEvent, ctx: AppContext): void => {
        if (isDualFire(msg)) {
            // The second half of a hook line: it completes its own primary's event, adding none.
            // Another line's held event (this one's primary was a `ping`, say) keeps its own state.
            const completes = hookEvents.holds(dualFirePrimary(msg));
            if (!completes) hookEvents.flush();
            if (applyAgentEvent(msg.pane_id, event, ctx, deps)) recordTranscript(msg, ctx);
            if (completes) hookEvents.complete(ctx.store.getState());
            return;
        }
        // An earlier line's held event goes out first; it was built from the state that line left.
        hookEvents.flush();
        if (applyAgentEvent(msg.pane_id, event, ctx, deps)) {
            recordTranscript(msg, ctx);
            hookEvents.hold(msg, ctx.store.getState());
        }
    };
    return [
        forCommand('start', (msg, ctx) => {
            // A start while already running means the previous stop was missed; the machine
            // restarts the elapsed clock and zeroes the background count, which is the same
            // observable state as the app's "reset to idle first".
            apply(msg, { type: 'agentStarted', agent: msg.agent }, ctx);
        }),
        forCommand('stop', (msg, ctx) => {
            apply(msg, { type: 'agentStopped', backgroundTaskCount: msg.background_tasks }, ctx);
        }),
        forCommand('error', (msg, ctx) => {
            apply(msg, { type: 'agentError', message: msg.message }, ctx);
        }),
        forCommand('notification', (msg, ctx) => {
            apply(
                msg,
                {
                    type: 'notification',
                    title: msg.title,
                    body: msg.body,
                    backgroundTaskCount: msg.background_tasks,
                    // #472/#483: the type decides idle_prompt's no-op and which prompts arm a
                    // resume; the session is the one a resume must then name.
                    ...(msg.notification_type !== undefined ? { notificationType: msg.notification_type } : {}),
                    ...(msg.session_id !== undefined ? { sessionID: msg.session_id } : {}),
                    // A Codex approval names its prompt here (Claude's arrives on permission-request).
                    ...(msg.prompt_key !== undefined ? { promptKey: msg.prompt_key } : {}),
                    ...(msg.agent_id !== undefined ? { agentID: msg.agent_id } : {}),
                    ...(msg.tool_name !== undefined ? { toolName: msg.tool_name } : {})
                },
                ctx
            );
        }),
        forCommand('resume', (msg, ctx) => {
            // #483: no `agent.event` (see the header), and no dual-fire to wait for: the decoder
            // excludes `resume` from it. An earlier line's held event still goes out first.
            hookEvents.flush();
            const applied = applyAgentEvent(
                msg.pane_id,
                {
                    type: 'agentResumed',
                    ...(msg.session_id !== undefined ? { sessionID: msg.session_id } : {}),
                    ...(msg.prompt_key !== undefined ? { promptKey: msg.prompt_key } : {}),
                    ...(msg.agent_id !== undefined ? { agentID: msg.agent_id } : {}),
                    ...(msg.tool_name !== undefined ? { toolName: msg.tool_name } : {})
                },
                ctx,
                deps
            );
            // The agent is mid-turn, so a transcript it had not written yet may be there now.
            if (applied) recordTranscript(msg, ctx);
        }),
        forCommand('session-start', (msg, ctx) => {
            apply(
                msg,
                {
                    type: 'sessionStarted',
                    sessionID: msg.session_id,
                    agent: msg.agent,
                    // The profile the hook saw in the agent's own environment — recorded so a
                    // later resume can spawn the pane with the same profile env.
                    ...(msg.profile !== undefined ? { profileName: msg.profile } : {})
                },
                ctx
            );
        }),
        forCommand('session-end', (msg, ctx) => {
            apply(msg, { type: 'sessionEnded', sessionID: msg.session_id }, ctx);
        })
    ];
}
