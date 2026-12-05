/**
 * This phone's Chat text size (CHAT-VIEW.md §5.6, task T8): A− and A+ in the session's ⋯ while
 * Chat shows, or a pinch on the chat, and kept on the phone as `kelpi.phone.chat-size`.
 *
 * It is kept the way the terminal's pinch size is (`terminal/phone-font-size.ts`): one number for
 * this phone, not one per pane (it is about the screen and the eye in front of it), in
 * `localStorage`, read through `useSyncExternalStore` so every chat on the page (a pane's, a
 * subagent's pushed over it) follows a change at once, and a write in another window of the same
 * phone arrives through the `storage` event. Null means "no size of my own": the chat's 15 px.
 *
 * Every chat part scales from one variable (`--kelpi-chat-text`, `style.ts` `chatFont`), so this
 * number is the whole of it. §5.6 asks that the chat reflows at 200%: the steps run from 12 px to
 * 30 px, twice the default, and nothing in the chat is fixed in width, so it wraps rather than
 * scrolling sideways (code blocks and diffs excepted, which scroll by design).
 */

import { useCallback, useSyncExternalStore } from 'react';

import { defaultStorage, type StorageLike } from '../../app/config';
import { CHAT_TEXT_PX } from './style';

export const PHONE_CHAT_SIZE_KEY = 'kelpi.phone.chat-size';

/** A− and A+ step through these (px). 30 is 200% of the default 15 (§5.6). */
export const CHAT_TEXT_STEPS: readonly number[] = [12, 13, 14, 15, 16, 17, 18, 20, 22, 24, 27, 30];
export const CHAT_TEXT_MIN = CHAT_TEXT_STEPS[0] as number;
export const CHAT_TEXT_MAX = CHAT_TEXT_STEPS[CHAT_TEXT_STEPS.length - 1] as number;

/** A size the store can hold: finite, whole, within the steps' range. */
export function clampChatTextSize(size: number): number {
    if (!Number.isFinite(size)) return CHAT_TEXT_PX;
    return Math.max(CHAT_TEXT_MIN, Math.min(CHAT_TEXT_MAX, Math.round(size)));
}

/** The next step down (`-1`) or up (`1`) from `size`, which need not be a step itself (a pinch). */
export function stepChatTextSize(size: number, direction: 1 | -1): number {
    if (direction > 0) return CHAT_TEXT_STEPS.find((step) => step > size) ?? CHAT_TEXT_MAX;
    return [...CHAT_TEXT_STEPS].reverse().find((step) => step < size) ?? CHAT_TEXT_MIN;
}

/** Where a blocked store keeps the size for the page's life (as `phone-font-size.ts` does). */
let memory: number | null = null;
const listeners = new Set<() => void>();

function notify(): void {
    for (const listener of [...listeners]) listener();
}

/** The stored size, or null: nothing stored, something that does not parse, or a blocked store. */
export function readChatTextSize(storage: StorageLike | null = defaultStorage()): number | null {
    if (storage === null) return memory;
    try {
        const raw = storage.getItem(PHONE_CHAT_SIZE_KEY);
        if (raw === null || raw.trim() === '') return null;
        const parsed = Number(raw);
        return Number.isFinite(parsed) ? clampChatTextSize(parsed) : null;
    } catch {
        return memory;
    }
}

/** Set the size (clamped), or drop it (`null`) for the default. Every chat follows at once. */
export function writeChatTextSize(size: number | null, storage: StorageLike | null = defaultStorage()): void {
    const next = size === null ? null : clampChatTextSize(size);
    memory = next;
    try {
        if (next === null || next === CHAT_TEXT_PX) storage?.removeItem(PHONE_CHAT_SIZE_KEY);
        else storage?.setItem(PHONE_CHAT_SIZE_KEY, String(next));
    } catch {
        // Convenience only: the size still holds for this page's life (`memory`).
    }
    notify();
}

function onStorage(event: Event): void {
    const key = (event as StorageEvent).key;
    if (key === null || key === undefined || key === PHONE_CHAT_SIZE_KEY) notify();
}

export function subscribeChatTextSize(listener: () => void): () => void {
    const win = (globalThis as { window?: Window }).window;
    if (listeners.size === 0) win?.addEventListener('storage', onStorage);
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) win?.removeEventListener('storage', onStorage);
    };
}

/** Tests only: forget this page's writes. */
export function resetChatTextSizeForTests(): void {
    memory = null;
    notify();
}

/** The chat's text size in px: the phone's own, else the default 15. */
export function useChatTextSize(): number {
    const subscribe = useCallback((onChange: () => void) => subscribeChatTextSize(onChange), []);
    return useSyncExternalStore(subscribe, () => readChatTextSize() ?? CHAT_TEXT_PX, () => CHAT_TEXT_PX);
}
