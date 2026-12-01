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
 *
 * Beside it, the daemon's own note of what the pane's latest permission request asked, in words
 * ("Claude wants to run npm test", `push/words.ts` `promptAsk`), for the phone push that
 * announces the prompt (agent-lifecycle.md §7.8). The machine never sees it, so it lives here
 * rather than in `AgentTurnMemory`, and it lasts exactly as long as its prompt stays open: every
 * `set` that closes the prompt drops it. Only the words are kept, never the tool input.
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
    /**
     * The open prompt `key` asks this, in words. The pane's latest request replaces an earlier
     * one; a key that is not open in the pane's memory is ignored.
     */
    asked(paneID: string, key: string, ask: string): void;
    /** The words of the pane's latest permission request while that prompt is still open, else null. */
    openAsk(paneID: string): string | null;
    /** The pane is gone, or its agent is (a respawned shell). */
    forget(paneID: string): void;
    /** Forget every pane `keep` says no to (boot passes "still in some workspace"). */
    prune(keep: (paneID: string) => boolean): void;
    /** How many panes have a non-empty memory. */
    readonly size: number;
}

export function createAgentTurns(): AgentTurns {
    const turns = new Map<string, AgentTurnMemory>();
    /** The pane's latest permission request in words, by its prompt key; only while that prompt is open. */
    const asks = new Map<string, { readonly key: string; readonly ask: string }>();
    const isOpen = (paneID: string, key: string): boolean => (turns.get(paneID)?.pendingPrompts ?? []).some((open) => open.key === key);
    const set = (paneID: string, turn: AgentTurnMemory): void => {
        if (turn.resumeArmed === null && !turn.bannerSinceRun && turn.pendingPrompts.length === 0) turns.delete(paneID);
        else turns.set(paneID, turn);
        const last = asks.get(paneID);
        if (last !== undefined && !isOpen(paneID, last.key)) asks.delete(paneID);
    };
    return {
        get: (paneID) => turns.get(paneID) ?? EMPTY_AGENT_TURN,
        set,
        bannerPosted(paneID) {
            set(paneID, { ...(turns.get(paneID) ?? EMPTY_AGENT_TURN), bannerSinceRun: true });
        },
        asked(paneID, key, ask) {
            if (isOpen(paneID, key)) asks.set(paneID, { key, ask });
        },
        openAsk(paneID) {
            const last = asks.get(paneID);
            return last !== undefined && isOpen(paneID, last.key) ? last.ask : null;
        },
        forget(paneID) {
            turns.delete(paneID);
            asks.delete(paneID);
        },
        prune(keep) {
            for (const paneID of [...turns.keys()]) {
                if (!keep(paneID)) turns.delete(paneID);
            }
            for (const paneID of [...asks.keys()]) {
                if (!keep(paneID)) asks.delete(paneID);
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
