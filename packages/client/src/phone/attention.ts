/**
 * What needs the person, across every host (the handoff's attention model), and what KIND of
 * thing each wait is.
 *
 * The Inbox lists it, the bottom bar's Inbox badge and the session's Next count it, and the switcher
 * marks it, so all of them read this one derivation over `fleet.ts`'s reading of every host:
 *
 *   - a pane is WAITING when its status is `waitingForInput` and its workspace is not muted. A muted
 *     workspace raises no attention signal anywhere (agent-lifecycle §7.6), which is the rule the
 *     desktop's footer count already follows (`chromeStatusSummary`);
 *   - a pane is RUNNING when its status is `running`, muted or not, because Working is a list the
 *     person opens, not a signal that asks for them;
 *   - a host that is not connected counts nothing: its mirror is the last thing it said.
 *
 * ## The kind of a wait (`classifyWait`)
 *
 * The daemon says only `waitingForInput`. The phone tells the kinds apart (DESIGN.md §3.2) from
 * two readings: the agent's last hook event (`agent-signals.ts`, live, the agent's own words) and
 * the pane's screen (`prompt-capture.ts`, read once per wait). An error or a Stop in this turn
 * decides outright (a Stop ends the turn, so a menu read earlier in the wait is over); otherwise
 * the screen is what is true NOW, so a live prompt on it decides, and the event decides when the
 * screen has nothing to say:
 *
 *   error       the agent's last event was an API error
 *   permission  a permission prompt: Claude's `permission_prompt` notification, or a numbered menu
 *               that is an approval (it opens on a Yes and ends on a No)
 *   question    a `[y/N]`, any other numbered menu, an elicitation, a typeless notification (Codex's
 *               approvals) whose screen has no menu the phone can read, a shell waiting, and a
 *               screen that could not be read at all (Needs you with Open is the safe failure)
 *   finished    the agent ended its turn: a stop event, or an agent waiting with no live prompt
 *
 * Needs you is permission, question and error; Finished is its own section; neither counts a wait
 * whose kind is still being read (`resolved: false`), so a card never appears in one section and
 * jumps to another a moment later.
 *
 * ## How long
 *
 * How long a pane has waited is not daemon state either. The phone notes the moment it first SAW a
 * pane waiting and keeps that for the page's life, so "4m" means "at least four minutes, by this
 * phone's clock". A pane that was already waiting when the page loaded counts from the load.
 *
 * Needs you and Finished keep the order their cards joined them in (`inSectionOrder`), then the
 * longest wait: a new arrival, or a wait whose kind took a moment to read, joins the foot of its
 * section, and nothing above it moves.
 */

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import type { WorkspaceState } from '@kelpi/daemon/store';

import type { PaneModel } from '../grid';
import { forgetAgentSignals, signalFor, useAgentSignals, type PhoneAgentSignal } from './agent-signals';
import type { PhoneHostReading } from './fleet';
import type { PhoneStatusKind } from './kit/status';
import type { PhoneHostModel } from './model';
import { phonePaneName } from './naming';
import { forgetPrompts, peekPrompt, requestPrompt, usePromptsVersion, type PhonePromptEntry } from './prompt-capture';
import type { PhonePromptChoice } from './prompts';

/** What a waiting pane is waiting for. */
export type PhoneWaitKind = 'permission' | 'question' | 'error' | 'finished';

export interface PhoneAttentionItem {
    readonly key: string;
    readonly hostKey: string;
    readonly hostName: string;
    readonly workspaceID: string;
    readonly workspaceName: string;
    readonly paneID: string;
    /** The pane's name in words (`naming.ts`): its label, "Claude", a command, "Terminal". */
    readonly paneTitle: string;
    /** What an agent says it is doing (its terminal title, marks stripped), or null. */
    readonly taskTitle: string | null;
    /** `claude`, `codex`, or null for a pane that is not an agent. */
    readonly agentKind: string | null;
    /**
     * Whose transcript the daemon found for the pane (`PaneModel.transcript`, phase 2), or null:
     * a Finished card whose Stop this phone did not hear reads its words from it (C10).
     */
    readonly transcript?: 'claude' | 'codex' | null;
    readonly workingDirectory: string | null;
    readonly branch: string | null;
    readonly backgroundTaskCount: number;
    /** When the agent started its current run (epoch ms), for a Working row's "2m"; null if not one. */
    readonly agentStartedAt: number | null;
    /** permission, question, error or finished for a wait; working for a running pane. */
    readonly kind: PhoneStatusKind;
    /** False while a wait's kind is still being read off its screen. */
    readonly resolved: boolean;
    /** The agent's last hook event this phone heard, in this turn. */
    readonly signal: PhoneAgentSignal | null;
}

export interface PhoneAttention {
    /** Every waiting pane (every kind, resolved or not), in host order then sidebar order. */
    readonly waiting: readonly PhoneAttentionItem[];
    readonly running: readonly PhoneAttentionItem[];
    /** Permission, question and error, kind known, longest wait first: the Inbox's Needs you and its badge. */
    readonly needsYou: readonly PhoneAttentionItem[];
    /** Agents that ended their turn, longest wait first. */
    readonly finished: readonly PhoneAttentionItem[];
    /** Waits whose kind is still being read. */
    readonly pending: readonly PhoneAttentionItem[];
    /** Waiting count per host key; a host with none is absent. */
    readonly waitingByHost: ReadonlyMap<string, number>;
    /** Waiting count per `hostKey/workspaceID`. */
    readonly waitingByWorkspace: ReadonlyMap<string, number>;
    /** The busiest kind per `hostKey/workspaceID`, connected hosts only; idle workspaces are absent. */
    readonly kindByWorkspace: ReadonlyMap<string, PhoneStatusKind>;
}

export function workspaceKey(hostKey: string, workspaceID: string): string {
    return `${hostKey}/${workspaceID}`;
}

// ── the kind of a wait ──────────────────────────────────────────────────────────────

/** Claude's notification types that ask a question rather than for a permission. */
const ELICITATION_TYPES: ReadonlySet<string> = new Set(['elicitation_dialog', 'elicitation_url_dialog']);
const PERMISSION_TYPE = 'permission_prompt';

const AFFIRMATIVE = /^(yes|y|allow|approve|proceed|ok|accept|run)\b/i;
const NEGATIVE = /^(no|n|deny|reject|decline|cancel|don't|do not)\b/i;

/** The event says a permission prompt is up. */
function permissionSignal(signal: PhoneAgentSignal | undefined): boolean {
    if (signal === undefined) return false;
    if (signal.type === 'permission-request') return true;
    return signal.type === 'notification' && signal.notificationType === PERMISSION_TYPE;
}

/**
 * A numbered menu that is an approval: it opens on a Yes and ends on a No, as Claude Code's and
 * Codex's approval prompts do. A menu of options ("Which approach?") is a question.
 */
export function isApprovalMenu(choices: readonly PhonePromptChoice[]): boolean {
    if (choices.length < 2 || choices.some((choice) => choice.submit)) return false;
    const first = choices[0]?.label ?? '';
    const last = choices[choices.length - 1]?.label ?? '';
    return AFFIRMATIVE.test(first.trim()) && NEGATIVE.test(last.trim());
}

export interface PhoneWaitClassification {
    readonly kind: PhoneWaitKind;
    /** False while the screen is still being read and the event alone cannot say. */
    readonly resolved: boolean;
}

/**
 * The kind of one wait, from the agent's last event in this turn (if this page heard one) and the
 * pane's screen (if it has been read). The module comment has the rules.
 */
export function classifyWait(agentKind: string | null, signal: PhoneAgentSignal | undefined, prompt: PhonePromptEntry | undefined): PhoneWaitClassification {
    if (signal?.type === 'error') return { kind: 'error', resolved: true };
    // The turn's Stop ends it: any menu the screen was read with earlier in this wait (a prompt
    // answered at the desk) is over, and nothing can ask again until a new turn starts.
    if (signal?.type === 'stop') return { kind: 'finished', resolved: true };
    // The prompt as last read: while it is read again (after a refused answer) the last reading stands.
    const choices = prompt?.prompt?.choices ?? [];
    if (choices.length > 0) {
        if (choices.some((choice) => choice.submit)) return { kind: 'question', resolved: true };
        return { kind: permissionSignal(signal) || isApprovalMenu(choices) ? 'permission' : 'question', resolved: true };
    }
    if (permissionSignal(signal)) return { kind: 'permission', resolved: true };
    if (signal?.type === 'notification' && signal.notificationType !== null && ELICITATION_TYPES.has(signal.notificationType)) return { kind: 'question', resolved: true };
    const unread = prompt === undefined || (prompt.state === 'reading' && prompt.prompt === null);
    if (unread) return { kind: 'question', resolved: false };
    // Read, and no live prompt on it (or the read failed). An agent whose screen asks nothing has
    // ended its turn, unless its own last word was a notification asking for something the phone
    // cannot read as answers: that stays a question, answered with Open.
    if (prompt.state === 'failed') return { kind: 'question', resolved: true };
    // A host too old to report a screen revision is offered no answers (`prompt-capture.ts`), so
    // its menu reads as "no live prompt"; a screen still ending on a question is one, with Open.
    if (prompt.revision === null && /\?\s*$/.test(prompt.prompt?.question ?? '')) return { kind: 'question', resolved: true };
    if (agentKind !== null && signal?.type !== 'notification') return { kind: 'finished', resolved: true };
    return { kind: 'question', resolved: true };
}

/** Busiest first: the kind a workspace row shows when its panes disagree. */
const KIND_RANK: Readonly<Record<PhoneStatusKind, number>> = { error: 6, permission: 5, question: 4, finished: 3, working: 2, idle: 1 };

export function busiestKind(a: PhoneStatusKind | undefined, b: PhoneStatusKind): PhoneStatusKind {
    return a === undefined || KIND_RANK[b] > KIND_RANK[a] ? b : a;
}

// ── the model ───────────────────────────────────────────────────────────────────────

export interface PhoneAttentionSources {
    /** The agent's last event in the pane's current turn (`agent-signals.ts` `signalFor`). */
    readonly signal?: (key: string, agentStartedAt: number | null) => PhoneAgentSignal | undefined;
    /** The pane's screen as last read (`prompt-capture.ts` `peekPrompt`). */
    readonly prompt?: (key: string) => PhonePromptEntry | undefined;
}

function item(
    reading: PhoneHostReading,
    workspace: WorkspaceState,
    pane: PaneModel,
    homeDirectory: string,
    kind: PhoneStatusKind,
    resolved: boolean,
    signal: PhoneAgentSignal | undefined
): PhoneAttentionItem {
    const name = phonePaneName(pane, homeDirectory);
    return {
        key: `${reading.host.key}/${pane.id}`,
        hostKey: reading.host.key,
        hostName: reading.host.name,
        workspaceID: workspace.id,
        workspaceName: workspace.name,
        paneID: pane.id,
        paneTitle: name.name,
        taskTitle: name.task,
        agentKind: pane.agentKind,
        transcript: pane.transcript === 'claude' || pane.transcript === 'codex' ? pane.transcript : null,
        workingDirectory: pane.workingDirectory,
        branch: pane.gitBranch,
        backgroundTaskCount: pane.backgroundTaskCount,
        agentStartedAt: pane.agentStartedAt,
        kind,
        resolved,
        signal: signal ?? null
    };
}

/**
 * When each item joined the section it is in, by item key: the order a section keeps. A card that
 * joins later goes below every card already there (a wait whose kind took a moment to read
 * included), so nothing on screen moves when one arrives; a card that changes section joins its
 * new one afresh. Module state, like the waiting clock below.
 */
const sectionEntry = new Map<string, { readonly section: 'needsYou' | 'finished'; readonly at: number }>();

/** In the order they joined the section, then the longest wait, then host and sidebar order. */
function inSectionOrder(items: readonly PhoneAttentionItem[], section: 'needsYou' | 'finished', now: number): PhoneAttentionItem[] {
    for (const entry of items) {
        if (sectionEntry.get(entry.key)?.section !== section) sectionEntry.set(entry.key, { section, at: now });
    }
    return items
        .map((entry, at) => ({ entry, at, joined: sectionEntry.get(entry.key)?.at ?? now, since: firstSeenWaiting.get(entry.key) ?? Number.POSITIVE_INFINITY }))
        .sort((a, b) => a.joined - b.joined || a.since - b.since || a.at - b.at)
        .map((sorted) => sorted.entry);
}

/** The attention model over every host, in host order then sidebar order. */
export function phoneAttention(
    fleet: readonly PhoneHostReading[],
    sources: PhoneAttentionSources = { signal: signalFor, prompt: peekPrompt },
    now: number = Date.now()
): PhoneAttention {
    const waiting: PhoneAttentionItem[] = [];
    const running: PhoneAttentionItem[] = [];
    const waitingByHost = new Map<string, number>();
    const waitingByWorkspace = new Map<string, number>();
    const kindByWorkspace = new Map<string, PhoneStatusKind>();
    for (const reading of fleet) {
        // A host the phone cannot reach shows what its mirror held when the link dropped, which is
        // not what is waiting now: nothing there is counted until it answers again.
        if (reading.connection !== 'connected') continue;
        const homeDirectory = reading.host.runtime.store.getState().daemon.state.homeDirectory;
        for (const workspace of reading.workspaces) {
            const wsKey = workspaceKey(reading.host.key, workspace.id);
            for (const pane of workspace.panes) {
                const key = `${reading.host.key}/${pane.id}`;
                if (pane.status === 'waitingForInput' && !workspace.muted) {
                    const signal = sources.signal?.(key, pane.agentStartedAt);
                    const wait = classifyWait(pane.agentKind, signal, sources.prompt?.(key));
                    waiting.push(item(reading, workspace, pane, homeDirectory, wait.kind, wait.resolved, signal));
                    waitingByHost.set(reading.host.key, (waitingByHost.get(reading.host.key) ?? 0) + 1);
                    waitingByWorkspace.set(wsKey, (waitingByWorkspace.get(wsKey) ?? 0) + 1);
                    kindByWorkspace.set(wsKey, busiestKind(kindByWorkspace.get(wsKey), wait.kind));
                } else if (pane.status === 'running') {
                    running.push(item(reading, workspace, pane, homeDirectory, 'working', true, sources.signal?.(key, pane.agentStartedAt)));
                    kindByWorkspace.set(wsKey, busiestKind(kindByWorkspace.get(wsKey), 'working'));
                }
            }
        }
    }
    const resolved = waiting.filter((entry) => entry.resolved);
    const needsYou = inSectionOrder(resolved.filter((entry) => entry.kind !== 'finished'), 'needsYou', now);
    const finished = inSectionOrder(resolved.filter((entry) => entry.kind === 'finished'), 'finished', now);
    // A pane out of both sections (it runs, it is being read again, its host dropped) joins afresh.
    const inSections = new Set([...needsYou, ...finished].map((entry) => entry.key));
    for (const key of [...sectionEntry.keys()]) if (!inSections.has(key)) sectionEntry.delete(key);
    return {
        waiting,
        running,
        needsYou,
        finished,
        pending: waiting.filter((entry) => !entry.resolved),
        waitingByHost,
        waitingByWorkspace,
        kindByWorkspace
    };
}

/**
 * How many of a host's waits NEED the person (Needs you: permissions, questions, errors), which is
 * what the Inbox's badge counts. A host's line in Settings and the switcher says this number, so a
 * finished turn waiting there is never counted against the badge beside it.
 */
export function needsYouOnHost(attention: PhoneAttention, hostKey: string): number {
    let count = 0;
    for (const item of attention.needsYou) if (item.hostKey === hostKey) count += 1;
    return count;
}

/** Everything the model's readers draw, as one string: the same string is the same model. */
export function attentionDigest(attention: PhoneAttention): string {
    const line = (entry: PhoneAttentionItem): string =>
        [
            entry.key,
            entry.kind,
            String(entry.resolved),
            entry.workspaceName,
            entry.hostName,
            entry.paneTitle,
            entry.taskTitle ?? '',
            entry.branch ?? '',
            entry.agentKind ?? '',
            String(entry.agentStartedAt ?? ''),
            String(entry.backgroundTaskCount),
            String(entry.signal?.at ?? '')
        ].join('|');
    return [
        attention.waiting.map(line).join('\n'),
        attention.running.map(line).join('\n'),
        attention.needsYou.map((entry) => entry.key).join(','),
        attention.finished.map((entry) => entry.key).join(',')
    ].join('\n--\n');
}

/** The same list while every host in it is the same host: a dependency that moves only when one does. */
function useStableHosts(fleet: readonly PhoneHostReading[]): readonly PhoneHostModel[] {
    const last = useRef<readonly PhoneHostModel[]>([]);
    const next = fleet.map((reading) => reading.host);
    const same = next.length === last.current.length && next.every((host, at) => host === last.current[at]);
    if (!same) last.current = next;
    return last.current;
}

/**
 * The attention model, live: over the fleet, the agents' events and the waiting panes' screens.
 * It asks for the screen of every wait whose kind or Finished excerpt needs it (once per wait,
 * `prompt-capture.ts`), and keeps one value while nothing it carries changes, so the shell is not
 * redrawn for a reading that changes no card.
 */
export function usePhoneAttention(fleet: readonly PhoneHostReading[]): PhoneAttention {
    const hosts = useStableHosts(fleet);
    const signals = useAgentSignals(hosts);
    const prompts = usePromptsVersion();
    const last = useRef<{ readonly digest: string; readonly value: PhoneAttention } | null>(null);
    const value = useMemo(() => {
        const next = phoneAttention(fleet);
        const digest = attentionDigest(next);
        if (last.current !== null && last.current.digest === digest) return last.current.value;
        last.current = { digest, value: next };
        return next;
        // The versions stand for the module state `phoneAttention` reads (the signals and prompts).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fleet, signals, prompts]);
    /*
     * A Stop heard after the screen was read with a menu on it (answered at the desk): that reading
     * is over, so it is dropped and read again, once per Stop, for the Finished card's excerpt.
     */
    const reread = useRef(new Set<string>());
    useEffect(() => {
        const stale = value.waiting.filter((entry) => entry.signal?.type === 'stop' && (peekPrompt(entry.key)?.prompt?.choices.length ?? 0) > 0 && peekPrompt(entry.key)?.sending !== true && !reread.current.has(`${entry.key}@${String(entry.signal.at)}`));
        if (stale.length > 0) {
            for (const entry of stale) reread.current.add(`${entry.key}@${String(entry.signal?.at ?? '')}`);
            const drop = new Set(stale.map((entry) => entry.key));
            forgetPrompts(new Set(value.waiting.map((entry) => entry.key).filter((key) => !drop.has(key))));
        }
        for (const entry of value.waiting) {
            // A Finished card with the agent's own reply needs nothing off the screen. (The daemon
            // sends the state change before the event, so a turn that ends while the phone watches
            // is usually read once anyway; a re-read after a dropped reading is what this saves.)
            if (entry.kind === 'finished' && entry.signal?.lastAssistantMessage !== null && entry.signal?.lastAssistantMessage !== undefined) continue;
            const host = hosts.find((candidate) => candidate.key === entry.hostKey);
            if (host !== undefined) requestPrompt(entry.key, host.runtime, entry.paneID);
        }
    }, [value, hosts]);
    useEffect(() => {
        // A closed pane's last word goes with it.
        const live = new Set<string>();
        for (const reading of fleet) for (const workspace of reading.workspaces) for (const pane of workspace.panes) live.add(`${reading.host.key}/${pane.id}`);
        forgetAgentSignals(live);
    }, [fleet]);
    return value;
}

// ── how long ────────────────────────────────────────────────────────────────────────

/**
 * When this page first saw each waiting pane, by item key. Module state on purpose: it is a fact
 * about this page's life, shared by every surface that shows a wait, and it has no owner to live in.
 */
const firstSeenWaiting = new Map<string, number>();

/** Note the waiting set as it stands now, forgetting panes that stopped waiting. */
export function noteWaiting(items: readonly PhoneAttentionItem[], now: number): void {
    const live = new Set(items.map((entry) => entry.key));
    for (const key of firstSeenWaiting.keys()) if (!live.has(key)) firstSeenWaiting.delete(key);
    for (const key of live) if (!firstSeenWaiting.has(key)) firstSeenWaiting.set(key, now);
}

/** "now", "4m", "2h", "3d": how long this page has seen the item waiting. */
export function waitedFor(key: string, now: number): string {
    const since = firstSeenWaiting.get(key);
    return since === undefined ? 'now' : ageWords(since, now);
}

/** When this page first saw the item waiting, or undefined: the order Next walks (oldest first). */
export function waitingSince(key: string): number | undefined {
    return firstSeenWaiting.get(key);
}

/** "now", "4m", "2h", "3d": the time from `since` to `now`, both epoch ms. */
export function ageWords(since: number, now: number): string {
    const minutes = Math.floor((now - since) / 60_000);
    if (minutes < 1) return 'now';
    if (minutes < 60) return `${String(minutes)}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${String(hours)}h`;
    return `${String(Math.floor(hours / 24))}d`;
}

/*
 * ── the clock the waits are read against ────────────────────────────────────────────
 *
 * One ticker for every label that says how long something has waited, running only while one is
 * on screen and the page is visible. It lives down here rather than in the shell so that a minute
 * passing re-renders those labels and nothing else: the shell holds the pane on screen, and a
 * clock up there would redraw a terminal's tree twice a minute to change "4m" to "5m".
 */

const WAIT_CLOCK_MS = 30_000;
const clockListeners = new Set<() => void>();
let clockNow = Date.now();
let clockTimer: ReturnType<typeof setInterval> | null = null;

function documentHidden(): boolean {
    const doc = (globalThis as { document?: { hidden?: boolean } }).document;
    return doc?.hidden === true;
}

function tick(): void {
    clockNow = Date.now();
    for (const listener of clockListeners) listener();
}

function syncClock(): void {
    const run = clockListeners.size > 0 && !documentHidden();
    if (run && clockTimer === null) {
        tick();
        clockTimer = setInterval(tick, WAIT_CLOCK_MS);
    } else if (!run && clockTimer !== null) {
        clearInterval(clockTimer);
        clockTimer = null;
    }
}

function onVisibility(): void {
    syncClock();
}

function subscribeClock(listener: () => void): () => void {
    clockListeners.add(listener);
    if (clockListeners.size === 1) (globalThis as { document?: Document }).document?.addEventListener('visibilitychange', onVisibility);
    syncClock();
    return () => {
        clockListeners.delete(listener);
        if (clockListeners.size === 0) (globalThis as { document?: Document }).document?.removeEventListener('visibilitychange', onVisibility);
        syncClock();
    };
}

/** Now, as of the last tick: moves every thirty seconds while anything is reading it. */
export function useWaitClock(): number {
    return useSyncExternalStore(subscribeClock, () => clockNow, () => clockNow);
}

/** Test seam: forget every wait. */
export function resetWaitingClock(): void {
    firstSeenWaiting.clear();
    sectionEntry.clear();
}
