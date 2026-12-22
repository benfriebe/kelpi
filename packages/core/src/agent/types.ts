/**
 * Agent state model.
 * Spec: docs/agent-lifecycle.md §1, workspace-feature.md §7.10.
 */

/** Serialized verbatim (DB `status` column and `pane list --json`'s `status`). */
export type PaneStatus = 'idle' | 'running' | 'waitingForInput';

export type AgentKind = 'claude' | 'codex';

/** Status is a shell-pane-only concept; the manual override guards on this. */
export type PaneKind = 'shell' | 'markdown' | 'scratchpad' | 'diff' | 'csv' | 'image' | 'web' | 'plugin';

export interface PaneAgentState {
    readonly status: PaneStatus;
    /** Persisted; cleared on load after resume tuples are captured. */
    readonly agentSessionID: string | null;
    /** A Codex restore to retry until a real hook confirms the session. Never a live chat binding. */
    readonly pendingCodexSessionID?: string | null;
    /** Persisted; NEVER cleared on load - last-known display value. */
    readonly agentKind: AgentKind | null;
    /**
     * Persisted; the EFFECTIVE profile name (`KELPI_PROFILE`, e.g. `"default"` / `"work"`)
     * the session was launched under, reported by the `kelpi event` hook. Null = unknown
     * (legacy CLI / pre-upgrade row), which resume treats as "use the workspace's profile".
     * Never cleared on load, and a session-start without profile info keeps the previous one
     * (same PTY, same environment). Unlike `agentKind` it is NOT display state: it exists to
     * rebuild the resume environment, so a matching session-end clears it beside the id — a
     * profile with no session to resume must not pin the pane's next spawn
     * (agent-lifecycle.md §6.3).
     */
    readonly agentProfileName: string | null;
    /** Transient wall-clock start (epoch ms) of the current run; powers the elapsed badge. */
    readonly agentStartedAt: number | null;
    /** Transient count of in-flight background shells/subagents (issues #215/#220). */
    readonly backgroundTaskCount: number;
}

export const initialPaneAgentState: PaneAgentState = {
    status: 'idle',
    agentSessionID: null,
    agentKind: null,
    agentProfileName: null,
    agentStartedAt: null,
    backgroundTaskCount: 0
};

export type AgentEvent =
    | { readonly type: 'agentStarted'; readonly agent: AgentKind }
    | { readonly type: 'agentStopped'; readonly backgroundTaskCount: number }
    | { readonly type: 'agentError'; readonly message?: string | undefined }
    | {
          readonly type: 'notification';
          readonly title: string;
          readonly body: string;
          readonly backgroundTaskCount: number;
          /**
           * Claude's `notification_type` (`permission_prompt`, `idle_prompt`, ...). Absent from
           * an older CLI and from Codex, whose PermissionRequest is wired to `notification`;
           * absent reads as a permission prompt (agent-lifecycle.md §5.3).
           */
          readonly notificationType?: string | undefined;
          /** The hook's own session id, the one a permission prompt arms `resume` for (§5.11). */
          readonly sessionID?: string | undefined;
          /** The prompt it is about (`agentPromptKey`), when the line names one (Codex). */
          readonly promptKey?: string | undefined;
          /** With `promptKey`: the hook's `agent_id` (absent on the main thread) and tool. */
          readonly agentID?: string | undefined;
          readonly toolName?: string | undefined;
      }
    | {
          /**
           * #483: a tool finished inside the turn (Claude's PostToolUse / PostToolUseFailure,
           * Codex's PostToolUse). Puts the pane back to running after an answered prompt, and
           * is a silent no-op unless it answers the pane's last pending prompt (§5.11).
           */
          readonly type: 'agentResumed';
          readonly sessionID?: string | undefined;
          /** The finished tool as a prompt identity (`agentPromptKey`). */
          readonly promptKey?: string | undefined;
          /**
           * The hook's `agent_id` (absent on the main thread) and `tool_name`, for the fallback
           * match when the tool's input changed between its prompt and its result (§5.11).
           */
          readonly agentID?: string | undefined;
          readonly toolName?: string | undefined;
      }
    | {
          readonly type: 'sessionStarted';
          readonly sessionID: string;
          readonly agent: AgentKind;
          /**
           * The `KELPI_PROFILE` value the hook observed in the agent's own environment.
           * Absent/empty = an older CLI that does not report it; the last-known value is kept.
           */
          readonly profileName?: string | undefined;
      }
    | { readonly type: 'sessionEnded'; readonly sessionID: string }
    | { readonly type: 'setPaneStatus'; readonly status: PaneStatus }
    | { readonly type: 'clearPaneStatus' };

export type NotificationSource = 'stop' | 'agentNotification' | 'error' | 'osc';

/**
 * A notification the daemon may post; whether it actually fires is
 * `notificationDecision(source, ctx)` (client focus/visibility lives outside this module).
 * `title === null` means "use the pane title, falling back to the workspace name".
 */
export interface PendingNotification {
    readonly source: Exclude<NotificationSource, 'osc'>;
    readonly title: string | null;
    readonly body: string;
}

export interface AgentEventEffects {
    /** False when the event was a no-op (guarded manual override, non-matching session end). */
    readonly changed: boolean;
    readonly persist: boolean;
    /** `sessionEnded` persists immediately rather than on the debounce (issue #178). */
    readonly persistImmediately: boolean;
    readonly refreshIndicators: boolean;
    /** Post-event `backgroundTaskCount > 0` - the #215/#220 suppression flag. */
    readonly hasBackgroundWork: boolean;
    readonly notification: PendingNotification | null;
    /** Focus acknowledgment withdraws the pane's delivered desktop notification. */
    readonly removeDeliveredNotification: boolean;
}

/**
 * What the daemon remembers about the pane's current turn beside its agent state (#472, #483;
 * agent-lifecycle.md §5.11). Transient: never persisted, never sent to a client, and a daemon
 * restart starts every pane from `EMPTY_AGENT_TURN`. The machine reads it from the context and
 * returns the next one; the daemon stores that and adds the one fact only it knows, that a
 * banner actually went out (`bannerSinceRun`).
 */
export interface AgentTurnMemory {
    /**
     * #483: armed by a permission or elicitation notification. A `resume` naming this session
     * puts the pane back to running; `sessionID` is null when the arming line carried none.
     * Null = not armed.
     */
    readonly resumeArmed: { readonly sessionID: string | null } | null;
    /**
     * #472: a banner went out for the pane since it last entered running, so Claude's
     * `idle_prompt` about the same finished turn would be a second one.
     */
    readonly bannerSinceRun: boolean;
    /**
     * #483: the permission prompts open in this turn, oldest first. A `resume` only applies by
     * answering one of them, and only once none is left: another agent's or tool's result must
     * not mark the pane running while a prompt is still on screen.
     */
    readonly pendingPrompts: readonly PendingPrompt[];
}

/** #483: one open permission prompt (agent-lifecycle.md §5.11). */
export interface PendingPrompt {
    /** `agentPromptKey` over the agent, the tool and its input. */
    readonly key: string;
    /** The hook's `agent_id`; null on the main thread. */
    readonly agentID: string | null;
    readonly toolName: string;
}

export const EMPTY_AGENT_TURN: AgentTurnMemory = { resumeArmed: null, bannerSinceRun: false, pendingPrompts: [] };

export interface AgentEventResult {
    readonly state: PaneAgentState;
    readonly effects: AgentEventEffects;
    /** The pane's turn memory after the event (the context's own when nothing changed it). */
    readonly turn: AgentTurnMemory;
}

/** Body of the synthetic "the agent stopped and nobody is watching" notification. */
export const WAITING_NOTIFICATION_BODY = 'Agent is waiting for input';

/** Title of the always-posted error notification. */
export const ERROR_NOTIFICATION_TITLE = 'Agent Error';

/** Wire default for `error`'s `message` field. */
export const DEFAULT_ERROR_MESSAGE = 'Unknown error';
