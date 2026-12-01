/**
 * The waiting panes' prompts, read once each and shared by every surface that shows them.
 *
 * The Inbox's cards and the session's dock under a waiting pane all show the same
 * prompt for the same pane, so the capture is held here, keyed like the attention item
 * (`host/pane`), and read ONCE per wait: when a pane starts waiting somebody asks for it, and the
 * entry is dropped when the pane stops (`forgetPrompts`, driven by the shell's attention model).
 * A reply that the daemon refuses because the screen moved re-reads it: if the screen still shows
 * the same prompt the reply goes again at once (`SAME_PROMPT_RETRIES`), and otherwise the new
 * prompt is shown, so the next tap answers what is there now.
 *
 * A reply is the prompt's own hotkey, sent with the revision the capture read (`prompts.ts` says
 * why that makes it safe). Module state for the reason `attention.ts`'s clock is: a fact about this
 * page's life, with no owner to live in.
 */

import { useSyncExternalStore } from 'react';

import { isOkReply, replyNumber, replyText, type CommandReply } from '../connection';
import type { KelpiRuntime } from '../state';
import { parsePrompt, type PhonePrompt, type PhonePromptChoice } from './prompts';

export interface PhonePromptEntry {
    readonly state: 'reading' | 'ready' | 'failed';
    readonly prompt: PhonePrompt | null;
    /** The screen revision the prompt was read at; null when the host does not report one. */
    readonly revision: number | null;
    /** A reply is on its way: the buttons stand down until the pane stops waiting or it fails. */
    readonly sending: boolean;
    /** The last reply was refused or failed, in words the card can show. */
    readonly notice: string | null;
}

/** How many lines of the screen a prompt is read from. */
const CAPTURE_LINES = 40;
/** How long after a reply the prompt is read again if the pane is still waiting. */
const REREAD_AFTER_MS = 1500;
/**
 * How many times an answer the daemon refused because the screen moved is read again and sent
 * again, when the new reading is the very prompt that was answered.
 *
 * The revision is the whole screen's, and a screen can move while its prompt stands still: Claude
 * Code (2.1.333) blinks a dot above its permission box about every 600 ms while it waits, and each
 * blink moves the revision. So the revision a card read was gone by the time a thumb tapped, every
 * time, and no answer from the phone ever landed (device round 3, 2026-12-01). The guard is there
 * to stop an answer reaching a prompt the person did not see; a fresh reading that parses to the
 * same question and the same answers IS the prompt they saw, so the answer goes again at the
 * fresh revision. A read and a send are one round trip, well inside a blink, so the first retry
 * nearly always lands and a few cover a slow link. A reading that differs is shown, and said.
 */
const SAME_PROMPT_RETRIES = 3;

const entries = new Map<string, PhonePromptEntry>();
const listeners = new Set<() => void>();
let version = 0;

function publish(key: string, entry: PhonePromptEntry | null): void {
    if (entry === null) entries.delete(key);
    else entries.set(key, entry);
    version += 1;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** A ready entry from a capture's reply. */
function readyFrom(reply: CommandReply, notice: string | null): PhonePromptEntry {
    const prompt = parsePrompt(replyText(reply, 'text') ?? '');
    const revision = replyNumber(reply, 'revision') ?? null;
    return {
        state: 'ready',
        // A host that reports no revision (a daemon from before #390) cannot refuse a key that
        // arrives after the screen moved, so it is offered Open and never a button.
        prompt: prompt === null || revision !== null ? prompt : { question: prompt.question, choices: [] },
        revision,
        sending: false,
        notice
    };
}

/** Whether two readings are one prompt: the same question, and the same answers on the same keys. */
export function samePrompt(a: PhonePrompt | null, b: PhonePrompt | null): boolean {
    if (a === null || b === null || a.question !== b.question || a.choices.length !== b.choices.length) return false;
    return a.choices.every((choice, at) => {
        const other = b.choices[at];
        return other !== undefined && choice.label === other.label && choice.keys === other.keys && choice.submit === other.submit;
    });
}

async function read(key: string, runtime: KelpiRuntime, paneID: string, notice: string | null): Promise<void> {
    const before = entries.get(key);
    publish(key, { state: 'reading', prompt: before?.prompt ?? null, revision: before?.revision ?? null, sending: false, notice });
    try {
        const reply = await runtime.commands.capturePane({ target: paneID, lines: CAPTURE_LINES });
        if (!entries.has(key)) return;
        if (!isOkReply(reply)) {
            publish(key, { state: 'failed', prompt: null, revision: null, sending: false, notice });
            return;
        }
        publish(key, readyFrom(reply, notice));
    } catch {
        if (entries.has(key)) publish(key, { state: 'failed', prompt: null, revision: null, sending: false, notice });
    }
}

/** Read a waiting pane's prompt, unless it has been read (or is being read) already. */
export function requestPrompt(key: string, runtime: KelpiRuntime, paneID: string): void {
    if (entries.has(key)) return;
    void read(key, runtime, paneID, null);
}

/**
 * Read a READY prompt again without standing its buttons down, and take the new reading only if
 * the screen moved. The session's tray asks this once its pane is on screen: a prompt read before
 * the phone attached the pane (the Inbox's reading, or one taken as the session opened) predates
 * the resize the attach makes, which moves the revision, so the first tap would be refused as
 * `SCREEN_CHANGED`. Nothing is offered that the screen does not show: the new reading replaces the
 * old one only if no answer and no other read has started meanwhile (the entry is still the very
 * one it set out to refresh), and a failed or sending entry is never touched.
 */
export async function refreshPrompt(key: string, runtime: KelpiRuntime, paneID: string): Promise<void> {
    const before = entries.get(key);
    if (before === undefined || before.state !== 'ready' || before.sending || before.revision === null) return;
    try {
        const reply = await runtime.commands.capturePane({ target: paneID, lines: CAPTURE_LINES });
        if (entries.get(key) !== before || !isOkReply(reply)) return;
        const revision = replyNumber(reply, 'revision') ?? null;
        if (revision === null || revision === before.revision) return;
        publish(key, { state: 'ready', prompt: parsePrompt(replyText(reply, 'text') ?? ''), revision, sending: false, notice: before.notice });
    } catch {
        // Nothing changes: the reading it has is still the last one taken.
    }
}

/** Drop the prompts of panes that are no longer waiting; their next wait reads afresh. */
export function forgetPrompts(liveKeys: ReadonlySet<string>): void {
    for (const key of [...entries.keys()]) if (!liveKeys.has(key)) publish(key, null);
}

/** The prompt for one waiting pane, live; undefined until somebody has asked for it. */
export function usePhonePrompt(key: string): PhonePromptEntry | undefined {
    useSyncExternalStore(subscribe, () => version, () => version);
    return entries.get(key);
}

/**
 * Answer a prompt with one of its choices. Resolves once the daemon has taken the keys or refused
 * them. A refusal because the screen moved re-reads the prompt: the same prompt is answered again
 * at the new revision, and a different one is shown with a notice saying so.
 */
export async function answerPrompt(key: string, runtime: KelpiRuntime, paneID: string, choice: PhonePromptChoice): Promise<boolean> {
    const entry = entries.get(key);
    if (entry === undefined || entry.state !== 'ready' || entry.sending || entry.revision === null) return false;
    const sending: PhonePromptEntry = { ...entry, sending: true, notice: null };
    publish(key, sending);
    try {
        // A KEYPRESS, not a paste: `pane-send` would wrap the key in a bracketed-paste envelope
        // for an agent that turned paste mode on, and a menu acts on keys. Guarded by the
        // revision the prompt was read at, so it lands on that screen or not at all.
        let reply = await runtime.commands.sendKey({ target: paneID, key: choice.keys, ifRevision: entry.revision });
        for (let retry = 0; reply['code'] === 'SCREEN_CHANGED' && retry < SAME_PROMPT_RETRIES; retry += 1) {
            // The screen moved: read it again, and send again only if it still shows this prompt.
            const again = await runtime.commands.capturePane({ target: paneID, lines: CAPTURE_LINES });
            // Forgotten meanwhile (the pane stopped waiting): nothing more to answer.
            if (entries.get(key) !== sending) return false;
            if (!isOkReply(again)) break;
            const fresh = readyFrom(again, 'The prompt changed. Check it again.');
            if (fresh.revision === null || !samePrompt(fresh.prompt, entry.prompt)) {
                publish(key, fresh);
                return false;
            }
            reply = await runtime.commands.sendKey({ target: paneID, key: choice.keys, ifRevision: fresh.revision });
        }
        if (isOkReply(reply) && choice.submit) {
            // A line prompt's Enter, right behind the key it submits.
            await runtime.commands.sendKey({ target: paneID, key: 'enter' });
        }
        if (isOkReply(reply)) {
            // The pane leaves `waitingForInput` when the agent takes the answer, which drops this
            // entry; until then the buttons stay down so a second tap cannot type twice.
            const current = entries.get(key);
            if (current !== undefined) publish(key, { ...current, notice: `Sent “${choice.label}”` });
            // An answer that leaves the agent waiting on something else ("No, and tell Claude
            // what to do") keeps the pane waiting, so look again rather than stay down for good.
            setTimeout(() => {
                if (entries.get(key)?.sending === true) void read(key, runtime, paneID, null);
            }, REREAD_AFTER_MS);
            return true;
        }
        if (reply['code'] === 'SCREEN_CHANGED') {
            void read(key, runtime, paneID, 'The prompt changed. Check it again.');
            return false;
        }
        // Refused outright: nothing was typed. A daemon from before single-key sends says the key
        // is unknown; either way the pane is the place to answer this one.
        const old = /unknown key/i.test(String(reply['error'] ?? ''));
        publish(key, { state: 'failed', prompt: null, revision: null, sending: false, notice: old ? 'This host is too old to answer from here. Open the pane.' : 'That reply did not go through. Open the pane.' });
        return false;
    } catch {
        // No answer at all (a timeout, a dropped link): the key may or may not have been typed,
        // so nothing is offered again from here. The pane shows what actually happened.
        publish(key, { state: 'failed', prompt: null, revision: null, sending: false, notice: 'No answer from the host. Open the pane to check.' });
        return false;
    }
}

/**
 * Every pane's prompt at once, for the attention model, which classifies every wait from its
 * reading (`attention.ts`): the version moves whenever any reading does, and `peekPrompt` reads
 * one without asking for it.
 */
export function usePromptsVersion(): number {
    return useSyncExternalStore(subscribe, () => version, () => version);
}

export function peekPrompt(key: string): PhonePromptEntry | undefined {
    return entries.get(key);
}

/** Test seam: forget every prompt. */
export function resetPrompts(): void {
    entries.clear();
    version += 1;
}
