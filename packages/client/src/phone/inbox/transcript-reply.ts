/**
 * The agent's last words for a Finished card, from its transcript (CHAT-VIEW.md C10, task T8).
 *
 * A Finished card shows the agent's last message. Phase 1 had it from the Stop event the daemon
 * forwards (`lastAssistantMessage`), and when the phone did not hear that Stop (the turn ended
 * before the phone connected) it fell back to the last lines of the pane's screen: a scrape, with
 * the box's edges and a status footer to strip out, and wrong whenever the reply had scrolled away.
 *
 * C10, approved: in that case the card reads the transcript instead. One `transcript-window` of
 * the newest turn (`limit: 1`, a page back when that turn has no text of the agent's yet), and the
 * last agent text in it (`feed.ts` `lastReply`, what Copy last output copies in Chat). Nothing is
 * followed: a card is a glance, and the turn it shows has ended.
 *
 * Read once per pane and run (`agentStartedAt`), kept for the page's life, so the Inbox re-rendering
 * never asks again and a new run reads afresh. A host from before Chat, a pane with no transcript,
 * a link that is down or a transcript with no reply in reach all answer null, and the card keeps
 * phase 1's screen excerpt.
 */

import { useEffect, useRef, useState } from 'react';

import { lastReply } from '../chat/feed';
import { chatErrorCode, type ChatTransport } from '../chat/transport';

/** How many pages back a reply is looked for: the newest turn, then the two before it. */
const REPLY_PAGES = 3;

export type TranscriptReplyState = { readonly state: 'reading' } | { readonly state: 'done'; readonly text: string | null };

const READING: TranscriptReplyState = { state: 'reading' };
const readings = new Map<string, TranscriptReplyState>();
const inFlight = new Map<string, Promise<TranscriptReading>>();
const MAX_READINGS = 64;

/** Forget every reading (tests). */
export function resetTranscriptReplies(): void {
    readings.clear();
    inFlight.clear();
}

/**
 * What a read found: the reply or null, and whether that answer holds (`settled`). A link that was
 * down or slow is not an answer: the card falls back for now and reads again when it next shows.
 */
export interface TranscriptReading {
    readonly text: string | null;
    readonly settled: boolean;
}

/** The agent's last reply in the newest turns of a pane's transcript. Never throws. */
export async function readTranscriptReply(transport: ChatTransport, paneID: string): Promise<TranscriptReading> {
    try {
        let before: string | undefined;
        for (let page = 0; page < REPLY_PAGES; page += 1) {
            const window = await transport.window({ paneID, limit: 1, ...(before === undefined ? {} : { before }) });
            const reply = lastReply(window.items);
            if (reply !== null) return { text: reply, settled: true };
            if (window.older === null) return { text: null, settled: true };
            before = window.older;
        }
        return { text: null, settled: true };
    } catch (error) {
        const code = chatErrorCode(error);
        return { text: null, settled: code !== 'disconnected' && code !== 'timeout' };
    }
}

export interface TranscriptReplyRequest {
    /** The card's item key (`host/pane`). */
    readonly key: string;
    readonly paneID: string;
    /** The run the card is about: a new run reads afresh. */
    readonly run: number | null;
    readonly transport: ChatTransport;
}

/**
 * The transcript's last reply for a card, or undefined when nothing is asked (`request` null).
 * `reading` until the window answers.
 */
export function useTranscriptReply(request: TranscriptReplyRequest | null): TranscriptReplyState | undefined {
    const id = request === null ? null : `${request.key}@${String(request.run ?? 0)}`;
    const [state, setState] = useState<TranscriptReplyState | undefined>(() => (id === null ? undefined : readings.get(id)));
    // Read through a ref: a factory may hand over a new transport object on every render, and that
    // must not start the read again.
    const transport = useRef(request?.transport ?? null);
    transport.current = request?.transport ?? null;
    const paneID = request?.paneID ?? null;
    useEffect(() => {
        const via = transport.current;
        if (id === null || via === null || paneID === null) {
            setState(undefined);
            return;
        }
        const held = readings.get(id);
        if (held?.state === 'done') {
            setState(held);
            return;
        }
        setState(READING);
        let live = true;
        let pending = inFlight.get(id);
        if (pending === undefined) {
            pending = readTranscriptReply(via, paneID);
            inFlight.set(id, pending);
            readings.set(id, READING);
        }
        void pending.then((reading) => {
            inFlight.delete(id);
            const done: TranscriptReplyState = { state: 'done', text: reading.text };
            if (reading.settled) readings.set(id, done);
            else readings.delete(id);
            while (readings.size > MAX_READINGS) {
                const oldest = readings.keys().next().value;
                if (oldest === undefined) break;
                readings.delete(oldest);
            }
            if (live) setState(done);
        });
        return () => {
            live = false;
        };
    }, [id, paneID]);
    return state;
}
