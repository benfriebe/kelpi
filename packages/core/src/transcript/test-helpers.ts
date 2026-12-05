/**
 * Shared by the transcript tests: feed fixture lines to a reducer with their true byte offsets.
 * Not exported from the package.
 */

import { createNormaliser } from './create.js';
import type { NormaliserOptions, TranscriptNormaliser } from './normaliser.js';
import type { ChatItem, TranscriptAgent } from './types.js';

export function reduce(agent: TranscriptAgent, lines: readonly string[], options: NormaliserOptions = {}): TranscriptNormaliser {
    const reducer = createNormaliser(agent, options);
    let offset = 0;
    for (const line of lines) {
        reducer.feedLine(line, offset);
        offset += Buffer.byteLength(line) + 1;
    }
    return reducer;
}

/** The byte offset each line starts at. */
export function offsetsOf(lines: readonly string[]): number[] {
    const out: number[] = [];
    let offset = 0;
    for (const line of lines) {
        out.push(offset);
        offset += Buffer.byteLength(line) + 1;
    }
    return out;
}

export function byKind<K extends ChatItem['kind']>(items: readonly ChatItem[], kind: K): Extract<ChatItem, { kind: K }>[] {
    return items.filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind);
}

/** Applies deltas the way a phone does: replace by id in place, append new, drop removed. */
export class PhoneList {
    private readonly order: string[] = [];
    private readonly byId = new Map<string, ChatItem>();

    apply(delta: { readonly items: readonly ChatItem[]; readonly removed: readonly string[] }): void {
        for (const id of delta.removed) {
            if (this.byId.delete(id)) this.order.splice(this.order.indexOf(id), 1);
        }
        for (const item of delta.items) {
            if (!this.byId.has(item.id)) this.order.push(item.id);
            this.byId.set(item.id, item);
        }
    }

    items(): ChatItem[] {
        return this.order.map((id) => this.byId.get(id) as ChatItem);
    }
}
