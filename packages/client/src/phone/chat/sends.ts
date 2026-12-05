/**
 * A message sent from the dock while Chat shows, drawn at once (CHAT-VIEW.md §5.4, C2).
 *
 * Chat has no composer of its own: the dock's composer sends with `pane-send` and Enter, exactly
 * as it does over the terminal. But the transcript only says so when the agent has written the
 * prompt down, a second or two later, so without help a sent message would vanish from the field
 * and appear nowhere. So:
 *
 *   - as the send starts, a bubble marked "Sending…" goes on the end of the chat;
 *   - when the host has taken the paste and its Enter, it says "Sent";
 *   - when the transcript's own prompt arrives with the same text, the bubble gives way to it
 *     (and if the agent was working and queued it, that prompt is the dashed "Queued" bubble);
 *   - a send that fails goes by the composer's rules (the text back in the field, the reason
 *     under it), and the bubble goes;
 *   - a bubble the transcript never matches within 30 s of being sent goes too: the transcript is
 *     the record, and a bubble that stayed would be a second, unreliable one.
 *
 * A message with photos (§5.5) carries their thumbnails, so the bubble shows them over the text
 * at once. Its prompt in the transcript reads `[Image #1] text` (Claude Code keeps the
 * placeholder in the text beside the image block), or names the photo's path where an agent did not
 * attach it; both are set aside when matching (`promptWords`), so the bubble still gives way.
 *
 * A message with files (task T9) carries their names and sizes, so the bubble shows them as file
 * chips at once. Its prompt in the transcript names each file's path on the host
 * (`…/kelpi-phone-files/<uuid>/Gate\ survey.pdf`, as it was pasted): matching sets the paths aside,
 * and the prompt's bubble draws them as file chips rather than long `/var/folders/…` paths
 * (`promptParts`).
 *
 * Matching is by text (trimmed, runs of white space as one), against a prompt the transcript
 * holds that no other bubble has taken and that was not there when the send began (the chat
 * notes the prompts it holds, `noteChatPrompts`), newest first, so "yes" sent twice is two
 * bubbles that each wait for their own prompt. It is kept per pane in this page, outside
 * any component, because the composer that sends (the dock) and the chat that draws (the alt
 * view) are separate trees, and a person may switch to Terminal and back before it settles.
 */

import { useSyncExternalStore } from 'react';

import type { ChatItem } from '@kelpi/core/transcript';

import { attachFileKind, promptUploads, type AttachFileKind, type PromptUpload } from '../attach/kinds';

/** §5.4: the transcript's prompt is matched within this long of the send. */
export const SEND_MATCH_MS = 30_000;

export type ChatSendPhase = 'sending' | 'sent';

/** A photo that went with a message: its thumbnail, a data URL made on the phone, and its size. */
export interface ChatSendPhoto {
    readonly thumb: string;
    readonly width: number;
    readonly height: number;
}

/** A file that went with a message (T9): its name, size and type, as the phone sent it. */
export interface ChatSendFile {
    readonly name: string;
    readonly bytes: number;
    readonly mime: string;
}

/** A file chip in a bubble: what it is called, its icon, and its size where known. */
export interface ChatFileChip {
    readonly name: string;
    readonly kind: AttachFileKind;
    readonly bytes: number | null;
}

/** A sent file as its chip. */
export function sentFileChip(file: ChatSendFile): ChatFileChip {
    return { name: file.name, kind: attachFileKind(file.name, file.mime), bytes: file.bytes };
}

export interface ChatSend {
    readonly id: number;
    readonly text: string;
    /** The photos that went ahead of the text, in order. */
    readonly photos: readonly ChatSendPhoto[];
    /** The files that went ahead of the text, in order. */
    readonly files: readonly ChatSendFile[];
    readonly phase: ChatSendPhase;
    /** When the host took it (epoch ms), or null while sending. */
    readonly sentAt: number | null;
    /** The transcript prompt it gave way to, once matched. */
    readonly matched: string | null;
    /** The prompts the chat already held when the send began: never this send's own. */
    readonly before: ReadonlySet<string>;
}

const sends = new Map<string, readonly ChatSend[]>();
const knownPrompts = new Map<string, ReadonlySet<string>>();
const listeners = new Set<() => void>();
let nextID = 0;
const EMPTY: readonly ChatSend[] = [];

function notify(): void {
    for (const listener of [...listeners]) listener();
}

function put(paneKey: string, next: readonly ChatSend[]): void {
    if (next.length === 0) sends.delete(paneKey);
    else sends.set(paneKey, next);
    notify();
}

/** A send started from the dock for this pane (`host/pane`): its bubble, "Sending…". */
export function beginChatSend(paneKey: string, text: string, photos: readonly ChatSendPhoto[] = [], files: readonly ChatSendFile[] = []): number {
    nextID += 1;
    const send: ChatSend = { id: nextID, text, photos, files, phase: 'sending', sentAt: null, matched: null, before: knownPrompts.get(paneKey) ?? new Set() };
    put(paneKey, [...(sends.get(paneKey) ?? EMPTY), send]);
    return send.id;
}

/** The send settled: "Sent" when the host took it, gone when it failed. */
export function settleChatSend(paneKey: string, id: number, ok: boolean, now: number = Date.now()): void {
    const current = sends.get(paneKey) ?? EMPTY;
    if (!current.some((send) => send.id === id)) return;
    put(paneKey, ok ? current.map((send) => (send.id === id ? { ...send, phase: 'sent' as const, sentAt: now } : send)) : current.filter((send) => send.id !== id));
}

/** The bubbles of a pane, settled or not, matched ones included (they hold their prompt). */
export function chatSends(paneKey: string): readonly ChatSend[] {
    return sends.get(paneKey) ?? EMPTY;
}

/** The chat for this pane holds these items: their prompts are never a later send's own. */
export function noteChatPrompts(paneKey: string, items: readonly ChatItem[]): void {
    knownPrompts.set(paneKey, new Set(items.filter((item) => item.kind === 'prompt').map((item) => item.id)));
}

/** Forget every bubble (tests). */
export function resetChatSends(): void {
    sends.clear();
    knownPrompts.clear();
    nextID = 0;
    notify();
}

function same(text: string): string {
    return text.trim().replace(/\s+/g, ' ');
}

/** What attaching photos puts in a prompt's words: `[Image #N]`. */
const IMAGE_PLACEHOLDER = /\[Image #\d+\]/g;

/**
 * A prompt's words without what attaching puts in them: the agents' `[Image #N]` placeholders,
 * the path of a photo the phone uploaded (`kelpi-clipboard-images/phone-…`) where an agent kept it
 * as text, and the path of every file it uploaded (`kelpi-phone-files/<uuid>/<name>`).
 */
export function promptWords(text: string): string {
    return same(promptUploads(text.replace(IMAGE_PLACEHOLDER, ' '), false).rest);
}

/** Words with the gaps the set-aside parts left closed, their line breaks kept. */
function tidyWords(text: string): string {
    return text
        .split('\n')
        .map((line) => line.replace(/[ \t]+/g, ' ').trim())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * A prompt as its bubble draws it (§5.5, T9): its pictures (the item's `images`, drawn by the
 * bubble), the uploads it names as file chips, and its words without either. A photo's path is a
 * chip only where the prompt has no pictures drawn (an agent kept it as text); where it has, the
 * path is the picture and only leaves the words. A prompt that names no upload and has no picture
 * is its text as it is.
 */
export function promptParts(item: { readonly text: string; readonly images: readonly unknown[] }): { readonly files: readonly PromptUpload[]; readonly words: string } {
    const pictures = item.images.length > 0;
    const { uploads, rest } = promptUploads(item.text, !pictures);
    if (!pictures && uploads.length === 0) return { files: [], words: item.text };
    return { files: uploads, words: tidyWords(pictures ? rest.replace(IMAGE_PLACEHOLDER, ' ') : rest) };
}

/**
 * A prompt's words as Chat draws them, and so as Find searches them and Copy all copies them: with
 * its pictures drawn, each file chip's name on a line of its own ahead of the words (the order the
 * bubble draws them), without what `promptWords` sets aside, its line breaks kept (`promptWords`
 * folds every run of white space, which matching wants and a bubble does not). A chip's size is
 * drawn without being text, so it is not here either.
 */
export function shownPromptText(item: { readonly text: string; readonly images: readonly unknown[] }): string {
    const { files, words } = promptParts(item);
    if (files.length === 0) return words;
    return [...files.map((file) => file.name), words].filter((part) => part !== '').join('\n');
}

/**
 * Match bubbles against the transcript and drop the ones that are done: a matched bubble is kept
 * (holding its prompt, so that prompt matches nothing else) until it is 30 s old, and an
 * unmatched one goes once it has waited 30 s since it was sent. Returns the list unchanged
 * (by identity) when nothing moved.
 */
export function reconcileSends(current: readonly ChatSend[], items: readonly ChatItem[], now: number): readonly ChatSend[] {
    if (current.length === 0) return current;
    const taken = new Set(current.map((send) => send.matched).filter((id): id is string => id !== null));
    const prompts = items.filter((item): item is Extract<ChatItem, { kind: 'prompt' }> => item.kind === 'prompt' && item.origin !== 'command' && item.origin !== 'shell');
    let changed = false;
    const next: ChatSend[] = [];
    for (const send of current) {
        let entry = send;
        if (entry.matched === null) {
            const want = same(entry.text);
            for (let at = prompts.length - 1; at >= 0; at -= 1) {
                const prompt = prompts[at] as Extract<ChatItem, { kind: 'prompt' }>;
                if (taken.has(prompt.id) || entry.before.has(prompt.id)) continue;
                if (entry.photos.length === 0 && entry.files.length === 0 ? same(prompt.text) !== want : promptWords(prompt.text) !== want) continue;
                taken.add(prompt.id);
                entry = { ...entry, matched: prompt.id, sentAt: entry.sentAt ?? now };
                changed = true;
                break;
            }
        }
        if (entry.sentAt !== null && now - entry.sentAt > SEND_MATCH_MS) {
            changed = true;
            continue;
        }
        next.push(entry);
    }
    return changed ? next : current;
}

/** Apply `reconcileSends` to a pane's bubbles in the store. */
export function reconcileChatSends(paneKey: string, items: readonly ChatItem[], now: number = Date.now()): void {
    const current = sends.get(paneKey) ?? EMPTY;
    const next = reconcileSends(current, items, now);
    if (next !== current) put(paneKey, next);
}

/** The bubbles still waiting for their prompt: what the chat draws on its end. */
export function waitingSends(current: readonly ChatSend[]): readonly ChatSend[] {
    return current.every((send) => send.matched === null) ? current : current.filter((send) => send.matched === null);
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** A pane's bubbles, following every change. */
export function useChatSends(paneKey: string | null): readonly ChatSend[] {
    return useSyncExternalStore(
        subscribe,
        () => (paneKey === null ? EMPTY : chatSends(paneKey)),
        () => EMPTY
    );
}
