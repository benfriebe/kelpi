/**
 * The last thing each agent told its host, as this phone heard it: the words behind a wait.
 *
 * The daemon's store says only that a pane is `waitingForInput`. What it waits FOR (a permission,
 * an elicitation, an error, or simply the end of a turn) and what the agent last said arrive on
 * the agent's hook lines, and the daemon already publishes every one of them as an `agent.event`
 * (#387, agent-lifecycle.md §7.7) on the plugin event bus, which rides the `plugin-event` frame
 * EVERY window session receives (`ws/sync.ts` `broadcast`). So the phone listens to the frames it
 * is already sent and keeps the newest one per pane: no daemon change, no protocol change.
 *
 *   stop          the turn ended; `lastAssistantMessage` is Claude's final reply (the Stop hook's
 *                 `last_assistant_message`), which is what a Finished card shows
 *   notification  a permission prompt (`permission_prompt`), an elicitation, or a typeless one
 *                 (Codex's approvals, a manual `kelpi event notification`), with its title and body
 *   error         the agent's API error, with its message
 *   start         a new turn: whatever the last one said is history
 *
 * `idle_prompt` (Claude's reminder, about a minute after a turn ended with nobody answering) is
 * an end of turn: it never replaces the Stop it reminds about (that Stop carries the reply), and
 * where the phone heard no Stop in this turn (it was lost, and the daemon took the reminder as the
 * turn's end) it is kept AS a Stop, so the turn reads finished rather than as whatever it asked
 * before. Kept out: the notification types that change no status (sign-in done, an elicitation
 * answered: `NON_WAITING_NOTIFICATION_TYPES`). A `permission-request` the provider
 * decided (allow or deny) puts nothing on screen, so only one it abstained from is kept, for the
 * tool's name.
 *
 * **When a signal is trusted.** Only for the turn it was heard in, and only while the link it came
 * over has stayed up:
 *
 *   - each signal carries the pane's `agentStartedAt` when it arrived (the daemon sends the state
 *     change before the event, so the mirror is already current). A new run gets a new one, so a
 *     signal from an earlier turn no longer describes the pane (`signalFor`);
 *   - a host that reconnects drops its signals: whatever it said while the phone was away is not
 *     here, so the last thing heard before the drop may be stale.
 *
 * **The gap.** Events are live: a frame sent before this page connected is gone, and the daemon
 * keeps no history of them. A pane that finished before the phone looked has no signal, so its
 * kind is read off its screen (`attention.ts`) and its Finished card shows the screen's last lines
 * instead of the agent's reply. Module state, like the waiting clock: a fact about this page's
 * life with no owner to live in.
 */

import { useEffect, useSyncExternalStore } from 'react';

import { IDLE_PROMPT_NOTIFICATION_TYPE, NON_WAITING_NOTIFICATION_TYPES } from '@kelpi/core/agent';

import type { KelpiRuntime } from '../state';

export type PhoneAgentEventType = 'start' | 'stop' | 'notification' | 'error' | 'permission-request';

export interface PhoneAgentSignal {
    readonly type: PhoneAgentEventType;
    /** When this page heard it (epoch ms). */
    readonly at: number;
    /** The pane's `agentStartedAt` when it was heard: the turn it belongs to. */
    readonly turn: number | null;
    readonly notificationType: string | null;
    readonly title: string | null;
    readonly body: string | null;
    /** An error's message. */
    readonly message: string | null;
    /** The agent's final reply, on a stop. */
    readonly lastAssistantMessage: string | null;
    /** The CLI cut the reply to its cap. */
    readonly truncated: boolean;
    /** The tool a permission is for, when the event named it ("Bash"). */
    readonly toolName: string | null;
}

const signals = new Map<string, PhoneAgentSignal>();
const listeners = new Set<() => void>();
let version = 0;

function publish(): void {
    version += 1;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function text(value: unknown): string | null {
    return typeof value === 'string' && value.length > 0 ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Record one `agent.event` payload (an `AgentHookEvent`) heard from a host, with the pane's
 * `agentStartedAt` as the mirror has it now. Returns whether it changed what the phone knows.
 */
export function recordAgentEvent(hostKey: string, data: unknown, now: number, turn: number | null): boolean {
    if (!isRecord(data)) return false;
    const paneID = text(data['paneID']);
    const type = text(data['type']);
    if (paneID === null || type === null) return false;
    const key = `${hostKey}/${paneID}`;
    if (type === 'session-end') {
        if (!signals.has(key)) return false;
        signals.delete(key);
        publish();
        return true;
    }
    if (type !== 'start' && type !== 'stop' && type !== 'notification' && type !== 'error' && type !== 'permission-request') return false;
    const notificationType = text(data['notificationType']);
    if (type === 'notification' && notificationType !== null && NON_WAITING_NOTIFICATION_TYPES.has(notificationType)) return false;
    if (type === 'notification' && notificationType === IDLE_PROMPT_NOTIFICATION_TYPE) {
        const before = signals.get(key);
        if (before?.type === 'stop' && before.turn === turn) return false;
        signals.set(key, { type: 'stop', at: now, turn, notificationType: null, title: null, body: null, message: null, lastAssistantMessage: null, truncated: false, toolName: null });
        publish();
        return true;
    }
    // A decided permission shows nothing on screen; only an abstention leaves the prompt up.
    if (type === 'permission-request' && data['behavior'] !== 'abstain') return false;
    const previous = signals.get(key);
    const toolName = text(data['toolName']);
    signals.set(key, {
        type,
        at: now,
        turn,
        notificationType,
        title: text(data['title']),
        body: text(data['body']),
        message: text(data['message']),
        lastAssistantMessage: text(data['lastAssistantMessage']),
        truncated: data['lastAssistantMessageTruncated'] === true,
        // Claude's permission notification does not name the tool; the request just before it did.
        toolName: toolName ?? (type === 'notification' && previous?.type === 'permission-request' ? previous.toolName : null)
    });
    publish();
    return true;
}

/** The newest signal heard for a pane (`host/pane`), whatever turn it was heard in. */
export function agentSignal(key: string): PhoneAgentSignal | undefined {
    return signals.get(key);
}

/**
 * The newest signal for a pane (`host/pane`) that still describes it: heard in the turn the pane
 * is in now. Undefined when this page heard nothing of that turn.
 */
export function signalFor(key: string, agentStartedAt: number | null): PhoneAgentSignal | undefined {
    const signal = signals.get(key);
    return signal !== undefined && signal.turn === agentStartedAt ? signal : undefined;
}

/** Moves whenever a signal does: a dependency for anything derived from them. */
export function useAgentSignalsVersion(): number {
    return useSyncExternalStore(subscribe, () => version, () => version);
}

/** The frame an `agent.event` rides: `{type: 'plugin-event', event: {name: 'agent.event', data}}`. */
export function agentEventData(message: Record<string, unknown>): unknown {
    if (message['type'] !== 'plugin-event') return undefined;
    const event = message['event'];
    if (!isRecord(event) || event['name'] !== 'agent.event') return undefined;
    return event['data'];
}

/** A pane's `agentStartedAt` in a host's mirror right now, or null. */
function turnOf(runtime: KelpiRuntime, paneID: unknown): number | null {
    if (typeof paneID !== 'string') return null;
    for (const workspace of runtime.store.getState().daemon.state.workspaces) {
        const pane = workspace.panes.find((candidate) => candidate.id === paneID);
        if (pane !== undefined) return pane.agentStartedAt;
    }
    return null;
}

/** Drop everything a host said: it is reconnecting, and what it said while the phone was away is lost. */
export function forgetHostSignals(hostKey: string): void {
    const prefix = `${hostKey}/`;
    let changed = false;
    for (const key of [...signals.keys()]) {
        if (key.startsWith(prefix)) {
            signals.delete(key);
            changed = true;
        }
    }
    if (changed) publish();
}

/**
 * Listen to every host's frames for its agents' events, for as long as the caller is mounted, and
 * start each host afresh when it says hello again. A host without a socket (a test's mirror) is
 * skipped. Returns the signals' version, for whatever derives from them.
 */
export function useAgentSignals(hosts: readonly { readonly key: string; readonly runtime: KelpiRuntime }[]): number {
    const current = useAgentSignalsVersion();
    useEffect(() => {
        const stops = hosts.flatMap((host) => {
            const connection = (host.runtime as Partial<KelpiRuntime>).connection;
            if (connection === undefined || typeof connection.on !== 'function') return [];
            return [
                connection.on('message', (message) => {
                    const data = agentEventData(message);
                    if (data === undefined) return;
                    recordAgentEvent(host.key, data, Date.now(), turnOf(host.runtime, (data as Record<string, unknown>)['paneID']));
                }),
                connection.on('welcome', () => forgetHostSignals(host.key))
            ];
        });
        return () => {
            for (const stop of stops) stop();
        };
    }, [hosts]);
    return current;
}

/** Forget the signals of panes that are gone. */
export function forgetAgentSignals(liveKeys: ReadonlySet<string>): void {
    let changed = false;
    for (const key of [...signals.keys()]) {
        if (!liveKeys.has(key)) {
            signals.delete(key);
            changed = true;
        }
    }
    if (changed) publish();
}

/** Test seam: forget every signal. */
export function resetAgentSignals(): void {
    signals.clear();
    publish();
}
