/**
 * What the chat says out loud (§5.6): the list is a `log` region, but a quiet one. It does not
 * announce every tool row (a busy turn adds one a second); it announces a turn ending, with the
 * first sentence of the agent's reply, and a new wait for the person.
 *
 * Pure: given what was last seen and the items now, the words to announce (or null) and what to
 * remember. The first reading of a window announces nothing, since a person opening a chat has
 * not been told anything is new.
 */

import type { ChatItem } from '@kelpi/core/transcript';

import { agentWord, firstSentence, type ChatAgent } from './format';

export interface AnnounceMemory {
    readonly lastTurnEnd: string | null;
    readonly pending: string | null;
}

export const EMPTY_MEMORY: AnnounceMemory = { lastTurnEnd: null, pending: null };

export function readMemory(items: readonly ChatItem[], pending: string | null): AnnounceMemory {
    let lastTurnEnd: string | null = null;
    for (let index = items.length - 1; index >= 0; index -= 1) {
        const item = items[index];
        if (item?.kind === 'turn-end') {
            lastTurnEnd = item.id;
            break;
        }
    }
    return { lastTurnEnd, pending };
}

export function chatAnnouncement(before: AnnounceMemory | null, items: readonly ChatItem[], pending: string | null, agent: ChatAgent): { readonly words: string | null; readonly memory: AnnounceMemory } {
    const memory = readMemory(items, pending);
    if (before === null) return { words: null, memory };
    const name = agentWord(agent);
    if (memory.pending !== null && memory.pending !== before.pending) {
        const item = items.find((each) => each.id === memory.pending);
        const what = item?.kind === 'tool' ? `: ${item.summary}` : '';
        return { words: `${name} is waiting for you${what}`, memory };
    }
    if (memory.lastTurnEnd !== null && memory.lastTurnEnd !== before.lastTurnEnd) {
        const end = items.findIndex((each) => each.id === memory.lastTurnEnd);
        let reply: string | null = null;
        for (let index = end - 1; index >= 0; index -= 1) {
            const item = items[index];
            if (item === undefined || item.turn !== items[end]?.turn) break;
            if (item.kind === 'agent-text') {
                reply = item.markdown;
                break;
            }
        }
        const sentence = reply === null ? '' : firstSentence(reply);
        return { words: sentence === '' ? `${name} finished.` : `${name} finished: ${sentence}`, memory };
    }
    return { words: null, memory };
}
