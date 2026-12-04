/**
 * Which file is a pane's agent transcript (CHAT-VIEW.md §3.1): the daemon's one owner of
 * `Pane.agentTranscriptPath`.
 *
 * Two ways in, one rule for both (`checkTranscriptPath`, `./validate.ts`):
 *
 *   - **The hooks say.** `kelpi event` forwards each hook's `transcript_path` on `session-start`,
 *     `stop` and `notification` (#387). The hook handler (`handlers/app/events.ts`) hands it here
 *     with the session id and agent the SAME line reported, right after that line bound them to
 *     the pane, and `fromHook` checks it synchronously: valid, it is stored before the handler
 *     returns; refused (a forged path, a symlink out of the folder, another session's name), it is
 *     logged once and ignored, and a path the pane already holds stays; right by name and place
 *     but with no file yet (an agent writes lazily), it becomes the hint of a lookup that waits.
 *   - **The hooks have not said** (a daemon restart: the path is never persisted; an older CLI; a
 *     session from before the hooks were installed; Codex's SessionStart, which sends
 *     `transcript_path: null` until its rollout exists): the pane's persisted `agentSessionID` is
 *     looked up under the pane's profile's folder (`./lookup.ts`).
 *
 * **When it looks.** A pane is worth a lookup when it is bound to a session of a known agent and
 * holds no path. The store subscription (`observe`) nudges every pane whose agent state changed,
 * the hook handler nudges the pane of every hook line, and boot sweeps every pane once after the
 * restore. A nudge on a pane that has its path costs one lookup in a map.
 *
 * **What it costs.** One lookup runs at a time, daemon-wide, so a boot with thirty agent panes
 * never bursts. A miss is retried on a backoff (0.5 s doubling to 5 min, about nine minutes in
 * all), then the pane is left alone until something nudges it, at most once a minute; a nudge from
 * a hook (the agent is busy, so its file may have just appeared) brings a waiting retry forward
 * when the last try was 5 s ago or more. A new session id is a new search with its own backoff:
 * the reducer clears the path on any session or agent change, and a search for an old session
 * finds the pane moved on and stops. The lookup caches directory listings by mtime and found paths
 * per session, so a repeat costs a few `stat`s, never a walk.
 *
 * **What it never does.** Hand a path to anything but the store, accept a path it did not check,
 * or change a pane bound to another session than the one it checked for (the reducer guards that
 * too, `pane-agent-transcript`).
 */

import { realpathSync } from 'node:fs';

import type { AgentKind } from '@kelpi/core/agent';
import type { Profile } from '@kelpi/core/config';

import type { DaemonState, DomainEvent, KelpiStore, Pane, WorkspaceState } from '../store/index.js';
import { findPaneAnywhere, workspaceByID } from '../store/index.js';
import { createTranscriptLookup, type TranscriptLookup } from './lookup.js';
import { rootFor, transcriptRoots } from './roots.js';
import { checkTranscriptPath, isTranscriptSessionID, type TranscriptRefusal } from './validate.js';

export type TranscriptStore = Pick<KelpiStore, 'getState' | 'dispatch'>;

/** What one hook line said about the pane's transcript. */
export interface HookTranscript {
    readonly paneID: string;
    readonly agent: AgentKind;
    /** The session id the same hook line reported (and bound to the pane). */
    readonly sessionID: string;
    /** The hook's `transcript_path`, exactly as it arrived. */
    readonly path: string;
}

/**
 * `stored`: checked and kept. `kept`: the path the pane already holds for this session, unchanged.
 * `waiting`: right by name and place, no file yet; a lookup waits for it. `refused`: failed a rule
 * (logged once). `ignored`: the pane is gone, or bound to another session or agent than the line.
 */
export type HookTranscriptOutcome = 'stored' | 'kept' | 'waiting' | 'refused' | 'ignored';

/** The pane's transcript, checked again just now (`resolve`). */
export interface PaneTranscript {
    readonly agent: AgentKind;
    readonly sessionID: string;
    /** Symlinks resolved; open it with `O_NOFOLLOW` and compare `dev` / `ino` to read this file. */
    readonly path: string;
    readonly dev: number;
    readonly ino: number;
    readonly size: number;
}

export interface TranscriptTimers {
    set(callback: () => void, ms: number): unknown;
    clear(handle: unknown): void;
}

export interface TranscriptLocatorOptions {
    /** The daemon host's home (`~/.claude`, `~/.codex`, a profile value's `~`). */
    readonly home: string;
    /** The daemon's environment, which every pane inherits under its profile's lines. */
    readonly env: Readonly<Record<string, string | undefined>>;
    /** The parsed `profile` lines with `~` expanded, read when a path is checked. */
    readonly profiles: () => readonly Profile[];
    /** The daemon log. Every refusal is logged once per pane and path. */
    readonly log?: ((line: string) => void) | undefined;
    readonly lookup?: TranscriptLookup | undefined;
    readonly timers?: TranscriptTimers | undefined;
    /** Epoch ms, for the nudge throttles. */
    readonly now?: (() => number) | undefined;
    /** The waits between tries after a miss; the pane is left alone after the last. */
    readonly retryDelaysMs?: readonly number[] | undefined;
}

export interface TranscriptLocator {
    /** A hook line named `path` for the session it reported. Synchronous: stored before it returns. */
    fromHook(store: TranscriptStore, hook: HookTranscript): HookTranscriptOutcome;
    /** Something happened on the pane: look its transcript up if it is bound to a session and has none. */
    nudge(store: TranscriptStore, paneID: string): void;
    /**
     * For the transcript readers: the pane's transcript, checked again now, or null. A path that
     * no longer passes (deleted, replaced, swapped for a symlink) is forgotten on the pane and a
     * lookup starts, so the next call may find the file again.
     */
    resolve(store: TranscriptStore, paneID: string): PaneTranscript | null;
    /** A store batch: nudge the panes whose agent state changed, forget the panes that are gone. */
    observe(store: TranscriptStore, events: readonly DomainEvent[]): void;
    /** Nudge every pane (boot, after the restore). */
    sweep(store: TranscriptStore): void;
    forget(paneID: string): void;
    /** Resolves once no lookup is running or queued (timers still pending are not waited for). */
    idle(): Promise<void>;
    /** Panes with a lookup in progress or a retry scheduled. */
    readonly pending: number;
    dispose(): void;
}

/** 0.5 s doubling to 5 min: about nine minutes of retries, then nudges only. */
export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [500, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 60_000, 120_000, 300_000];

/** A nudge brings a scheduled retry forward only when the last try is at least this old. */
export const NUDGE_RETRY_AFTER_MS = 5_000;
/** A pane left alone after its retries is looked up again on a nudge at most this often. */
export const REVIVE_AFTER_MS = 60_000;
/** The delay of a retry a nudge brings forward. */
const NUDGE_DELAY_MS = 250;
/** Distinct refusals remembered for "log once"; the memory starts over past this. */
const MAX_LOGGED = 512;

interface Want {
    readonly sessionID: string;
    readonly agent: AgentKind;
    store: TranscriptStore;
    /** The hook's path while its file does not exist: tried before any search. */
    hint: string | null;
    /** Misses so far, indexing the retry delays. */
    attempt: number;
    timer: unknown;
    /** When the timer fires (epoch ms), or null when none is set. */
    dueAt: number | null;
    queued: boolean;
    lastTryAt: number | null;
    /** The retries ran out; only a nudge revives it. */
    resting: boolean;
}

interface PaneContext {
    readonly pane: Pane;
    readonly workspace: WorkspaceState;
}

function paneContext(state: DaemonState, paneID: string): PaneContext | null {
    const location = findPaneAnywhere(state, paneID);
    if (location === null) return null;
    const workspace = workspaceByID(state, location.workspaceID);
    return workspace === null ? null : { pane: location.pane, workspace };
}

/** The pane's session and agent when it needs a transcript at all. */
function boundSession(pane: Pane): { readonly sessionID: string; readonly agent: AgentKind } | null {
    if (pane.type !== 'shell' || pane.agentSessionID === null || pane.agentKind === null) return null;
    return { sessionID: pane.agentSessionID, agent: pane.agentKind };
}

const defaultTimers: TranscriptTimers = {
    set(callback, ms) {
        const handle = setTimeout(callback, ms);
        // A pending retry must never keep a stopping daemon alive.
        handle.unref();
        return handle;
    },
    clear(handle) {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
    }
};

/** Inert: accepts nothing, finds nothing. The handler default, so a test without one touches no disk. */
export const INERT_TRANSCRIPT_LOCATOR: TranscriptLocator = {
    fromHook: () => 'ignored',
    nudge: () => {},
    resolve: () => null,
    observe: () => {},
    sweep: () => {},
    forget: () => {},
    idle: () => Promise.resolve(),
    pending: 0,
    dispose: () => {}
};

export function createTranscriptLocator(options: TranscriptLocatorOptions): TranscriptLocator {
    const lookup = options.lookup ?? createTranscriptLookup();
    const timers = options.timers ?? defaultTimers;
    const now = options.now ?? (() => Date.now());
    const delays = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    const log = options.log ?? (() => {});
    const wants = new Map<string, Want>();
    /** Per pane, the raw hook path last stored, so a repeat costs no IO. */
    const accepted = new Map<string, { readonly sessionID: string; readonly raw: string }>();
    const logged = new Set<string>();
    /** Per pane, when a resting want was last revived. */
    const revivedAt = new Map<string, number>();
    let chain: Promise<void> = Promise.resolve();
    let queued = 0;
    let disposed = false;

    const logOnce = (paneID: string, reason: TranscriptRefusal, detail: string): void => {
        const key = `${paneID}\0${reason}\0${detail}`;
        if (logged.has(key)) return;
        if (logged.size >= MAX_LOGGED) logged.clear();
        logged.add(key);
        log(`transcript: ignored ${detail} for pane ${paneID}: ${reason}`);
    };

    const rootOf = (context: PaneContext, agent: AgentKind): string | null =>
        rootFor(
            transcriptRoots({
                home: options.home,
                env: options.env,
                profiles: options.profiles(),
                profileName: context.pane.agentProfileName ?? context.workspace.profileName
            }),
            agent
        );

    const store = (target: TranscriptStore, paneID: string, sessionID: string, agent: AgentKind, path: string | null): void => {
        target.dispatch({ type: 'pane-agent-transcript', paneID, sessionID, agent, path });
    };

    const cancel = (paneID: string): void => {
        const want = wants.get(paneID);
        if (want === undefined) return;
        if (want.timer !== undefined && want.timer !== null) timers.clear(want.timer);
        wants.delete(paneID);
    };

    const schedule = (paneID: string, want: Want, ms: number): void => {
        if (disposed) return;
        if (want.timer !== undefined && want.timer !== null) timers.clear(want.timer);
        want.dueAt = now() + ms;
        want.timer = timers.set(() => {
            want.timer = null;
            want.dueAt = null;
            enqueue(paneID, want);
        }, ms);
    };

    const missed = (paneID: string, want: Want): void => {
        const delay = delays[want.attempt];
        want.attempt += 1;
        if (delay === undefined) {
            want.resting = true;
            return;
        }
        schedule(paneID, want, delay);
    };

    /** One try: the hint, then the search. Runs inside the chain, one at a time. */
    const attempt = async (paneID: string, want: Want): Promise<void> => {
        if (disposed || wants.get(paneID) !== want) return;
        want.lastTryAt = now();
        const context = paneContext(want.store.getState(), paneID);
        const bound = context === null ? null : boundSession(context.pane);
        if (
            context === null ||
            bound === null ||
            bound.sessionID !== want.sessionID ||
            bound.agent !== want.agent ||
            context.pane.agentTranscriptPath !== null
        ) {
            cancel(paneID);
            return;
        }
        const root = rootOf(context, want.agent);
        if (root === null) {
            logOnce(paneID, 'no-root', `${want.agent} session ${JSON.stringify(want.sessionID)}`);
            cancel(paneID);
            return;
        }
        if (want.hint !== null) {
            const check = checkTranscriptPath({ path: want.hint, agent: want.agent, sessionID: want.sessionID, root });
            if (check.ok) {
                store(want.store, paneID, want.sessionID, want.agent, check.path);
                cancel(paneID);
                return;
            }
            // The file the hook named is still to come: no search would find it sooner.
            if (check.reason === 'missing') {
                missed(paneID, want);
                return;
            }
            logOnce(paneID, check.reason, `${want.agent} transcript_path ${JSON.stringify(want.hint)}`);
            want.hint = null;
        }
        const cwds = [context.pane.workingDirectory];
        try {
            cwds.push(realpathSync(context.pane.workingDirectory));
        } catch {
            // A directory that is gone only loses the hint.
        }
        const found = await lookup.find({ agent: want.agent, sessionID: want.sessionID, root, cwds });
        if (disposed || wants.get(paneID) !== want) return;
        if (found !== null) {
            // The store's guard drops it if the pane moved to another session meanwhile.
            store(want.store, paneID, want.sessionID, want.agent, found.path);
            cancel(paneID);
            return;
        }
        missed(paneID, want);
    };

    function enqueue(paneID: string, want: Want): void {
        if (disposed || want.queued) return;
        want.queued = true;
        queued += 1;
        chain = chain
            .then(async () => {
                want.queued = false;
                await attempt(paneID, want);
            })
            .catch((error: unknown) => {
                log(`transcript: lookup for pane ${paneID} failed: ${error instanceof Error ? error.message : String(error)}`);
            })
            .finally(() => {
                queued -= 1;
            });
    }

    const forget = (paneID: string): void => {
        cancel(paneID);
        accepted.delete(paneID);
        revivedAt.delete(paneID);
    };

    /** Start (or revive, or hurry) a lookup for the pane's current session. */
    const want = (target: TranscriptStore, paneID: string, hint: string | null, fromHook: boolean): void => {
        if (disposed) return;
        const context = paneContext(target.getState(), paneID);
        const bound = context === null ? null : boundSession(context.pane);
        // A session id that cannot name a file can have no transcript to find.
        if (context === null || bound === null || context.pane.agentTranscriptPath !== null || !isTranscriptSessionID(bound.sessionID)) {
            cancel(paneID);
            return;
        }
        const existing = wants.get(paneID);
        if (existing !== undefined && existing.sessionID === bound.sessionID && existing.agent === bound.agent) {
            existing.store = target;
            if (hint !== null) existing.hint = hint;
            if (existing.queued) return;
            const at = now();
            if (existing.resting) {
                // Trying a hook's path is one `stat`, so a hint revives at once; a search waits
                // its minute.
                const last = revivedAt.get(paneID);
                if (hint === null && last !== undefined && at - last < REVIVE_AFTER_MS) return;
                revivedAt.set(paneID, at);
                existing.resting = false;
                existing.attempt = 0;
                schedule(paneID, existing, NUDGE_DELAY_MS);
                return;
            }
            const lastTry = existing.lastTryAt;
            const hurry = fromHook && (lastTry === null || at - lastTry >= NUDGE_RETRY_AFTER_MS);
            if (hurry && (existing.dueAt === null || existing.dueAt - at > NUDGE_DELAY_MS)) {
                schedule(paneID, existing, NUDGE_DELAY_MS);
            }
            return;
        }
        cancel(paneID);
        const fresh: Want = {
            sessionID: bound.sessionID,
            agent: bound.agent,
            store: target,
            hint,
            attempt: 0,
            timer: null,
            dueAt: null,
            queued: false,
            lastTryAt: null,
            resting: false
        };
        wants.set(paneID, fresh);
        // Not this tick: the hook line that bound the session usually names its file right after.
        schedule(paneID, fresh, NUDGE_DELAY_MS);
    };

    return {
        fromHook(target, hook) {
            if (disposed) return 'ignored';
            const context = paneContext(target.getState(), hook.paneID);
            const bound = context === null ? null : boundSession(context.pane);
            if (context === null || bound === null || bound.sessionID !== hook.sessionID || bound.agent !== hook.agent) {
                return 'ignored';
            }
            const previous = accepted.get(hook.paneID);
            if (
                context.pane.agentTranscriptPath !== null &&
                previous !== undefined &&
                previous.sessionID === hook.sessionID &&
                previous.raw === hook.path
            ) {
                return 'kept';
            }
            const root = rootOf(context, hook.agent);
            const check = checkTranscriptPath({ path: hook.path, agent: hook.agent, sessionID: hook.sessionID, root });
            if (check.ok) {
                accepted.set(hook.paneID, { sessionID: hook.sessionID, raw: hook.path });
                cancel(hook.paneID);
                store(target, hook.paneID, hook.sessionID, hook.agent, check.path);
                return 'stored';
            }
            if (check.reason === 'missing') {
                want(target, hook.paneID, hook.path, true);
                return 'waiting';
            }
            logOnce(
                hook.paneID,
                check.reason,
                `${hook.agent} transcript_path ${JSON.stringify(hook.path)} (session ${JSON.stringify(hook.sessionID)})`
            );
            // A forged line must not cost the pane the transcript it has, nor stop the search for one.
            want(target, hook.paneID, null, true);
            return 'refused';
        },
        nudge(target, paneID) {
            want(target, paneID, null, true);
        },
        resolve(target, paneID) {
            const context = paneContext(target.getState(), paneID);
            const bound = context === null ? null : boundSession(context.pane);
            if (context === null || bound === null) return null;
            const path = context.pane.agentTranscriptPath;
            if (path === null) {
                want(target, paneID, null, true);
                return null;
            }
            const check = checkTranscriptPath({ path, agent: bound.agent, sessionID: bound.sessionID, root: rootOf(context, bound.agent) });
            if (check.ok) {
                // A folder on the way became a symlink that still lands inside: keep the new spelling.
                if (check.path !== path) store(target, paneID, bound.sessionID, bound.agent, check.path);
                return { agent: bound.agent, sessionID: bound.sessionID, path: check.path, dev: check.dev, ino: check.ino, size: check.size };
            }
            if (check.reason !== 'missing') logOnce(paneID, check.reason, `stored ${bound.agent} transcript ${JSON.stringify(path)}`);
            accepted.delete(paneID);
            store(target, paneID, bound.sessionID, bound.agent, null);
            want(target, paneID, null, false);
            return null;
        },
        observe(target, events) {
            let removed = false;
            for (const event of events) {
                if (event.kind === 'agent-status-changed') want(target, event.paneID, null, false);
                else if (event.kind === 'pane-removed' || event.kind === 'workspace-removed') removed = true;
            }
            if (!removed) return;
            const state = target.getState();
            for (const paneID of new Set([...wants.keys(), ...accepted.keys(), ...revivedAt.keys()])) {
                if (findPaneAnywhere(state, paneID) === null) forget(paneID);
            }
        },
        sweep(target) {
            for (const workspace of target.getState().workspaces) {
                for (const pane of [...workspace.panes, ...workspace.parkedPanes]) {
                    if (boundSession(pane) !== null && pane.agentTranscriptPath === null) want(target, pane.id, null, false);
                }
            }
        },
        forget,
        async idle() {
            while (queued > 0) await chain;
        },
        get pending() {
            return wants.size;
        },
        dispose() {
            disposed = true;
            for (const paneID of [...wants.keys()]) cancel(paneID);
        }
    };
}
