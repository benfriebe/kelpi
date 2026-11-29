/**
 * The per-pane turn memory (agent-lifecycle.md §5.11; #472, #483): whether a permission prompt
 * armed a `resume`, which prompts are still open, and whether a banner went out since the pane
 * last ran.
 *
 * It lives beside the store rather than on the pane record on purpose. It is transient (a daemon
 * restart forgets it), no client is ever sent it, and a change to it alone must not become a
 * `pane-upserted` delta: a `resume` fires on every tool call. The rules are the machine's
 * (`@kelpi/core/agent`, which takes the memory in its context and returns the next one); this
 * module only keeps the result, and records the one fact only the daemon knows, that a banner
 * actually went out.
 *
 * One instance per daemon, shared by the hook handlers (`./events.ts`) and the WS status verbs
 * (`ws/sync.ts`), so the pane header's Status override disarms a resume a hook armed. Only
 * non-empty memories are kept, so a pane that never prompted costs nothing.
 */

import { EMPTY_AGENT_TURN, type AgentEvent, type AgentEventResult, type AgentTurnMemory } from '@kelpi/core/agent';

import type { DomainStore } from '../../seams.js';
import { previewAgentEvent, type DaemonState, type DomainAction, type DomainEvent } from '../../store/index.js';

export interface AgentTurns {
    /** The pane's memory; `EMPTY_AGENT_TURN` when none is kept. */
    get(paneID: string): AgentTurnMemory;
    set(paneID: string, turn: AgentTurnMemory): void;
    /** #472: a banner for the pane went out to a window, so `idle_prompt` must not repeat it. */
    bannerPosted(paneID: string): void;
    /** The pane is gone, or its agent is (a respawned shell). */
    forget(paneID: string): void;
    /** Forget every pane `keep` says no to (boot passes "still in some workspace"). */
    prune(keep: (paneID: string) => boolean): void;
    /** How many panes have a non-empty memory. */
    readonly size: number;
}

export function createAgentTurns(): AgentTurns {
    const turns = new Map<string, AgentTurnMemory>();
    const set = (paneID: string, turn: AgentTurnMemory): void => {
        if (turn.resumeArmed === null && !turn.bannerSinceRun && turn.pendingPrompts.length === 0) turns.delete(paneID);
        else turns.set(paneID, turn);
    };
    return {
        get: (paneID) => turns.get(paneID) ?? EMPTY_AGENT_TURN,
        set,
        bannerPosted(paneID) {
            set(paneID, { ...(turns.get(paneID) ?? EMPTY_AGENT_TURN), bannerSinceRun: true });
        },
        forget(paneID) {
            turns.delete(paneID);
        },
        prune(keep) {
            for (const paneID of [...turns.keys()]) {
                if (!keep(paneID)) turns.delete(paneID);
            }
        },
        get size() {
            return turns.size;
        }
    };
}

/**
 * Apply one agent event with the pane's turn memory: preview it (callers need its effects),
 * dispatch the same transition with the same memory, and keep the memory it left. Returns the
 * preview, or null when no workspace holds the pane (the dispatch is then a no-op too).
 */
export function dispatchAgentEvent(
    store: Pick<DomainStore<DaemonState, DomainAction, DomainEvent>, 'getState' | 'dispatch'>,
    turns: AgentTurns,
    paneID: string,
    event: AgentEvent,
    now: number,
    workspaceID: string
): AgentEventResult | null {
    const turn = turns.get(paneID);
    const preview = previewAgentEvent(store.getState(), paneID, event, now, turn);
    store.dispatch({ type: 'pane-agent-event', paneID, event, now, workspaceID, turn });
    if (preview !== null) turns.set(paneID, preview.turn);
    return preview;
}
