/**
 * This phone's terminal text size: a pinch on the canvas sets it, and nothing else in the program
 * sees it (DESIGN.md §4.2, phone UI rebuild B3).
 *
 * **Owner-directed divergence from the shipped Swift app**, like every phone rule in this program:
 * there is no Swift phone UI, so a phone-local size has no parity reference
 * (`chrome/form-factor.ts` says that once for the whole program).
 *
 * ## Why it is not the daemon's size
 *
 * A terminal's size has two homes today and both are SHARED with the desktop: the daemon-wide
 * ghostty `font-size` (Settings ▸ Appearance ▸ Terminal ▸ Font size) and the per-pane
 * `pane-font-size` that ⌘= writes under `font-size-scope = pane` (`app/text-size.ts`). A phone
 * that wrote either would change the text on the Mac the person is sitting in front of, and the
 * phone's comfortable size (it is held 30 cm from an eye) is not the Mac's. So the phone keeps one
 * number of its own, in `localStorage`, and it is applied only where the pane's renderer decides
 * its font (`TerminalPane`'s `phoneFontSize`), only under the phone form factor, and over whatever
 * the daemon said. Null means "no size of my own": the pane follows the daemon exactly as it did
 * before this module existed.
 *
 * ## One number for the phone, not one per pane
 *
 * The person is changing how big text is on THIS SCREEN, which is a property of the screen and the
 * eye in front of it, not of the pane they happened to pinch. Every phone pane, local or remote,
 * follows the one value, and Settings (task B5) can show it and reset it through the same two
 * functions the pinch uses.
 *
 * ## Units and range
 *
 * The engines take a size in CSS px, which is what an iPhone's "pt" is, so the clamp below is
 * 9 to 20 in the same unit the design names. Whole numbers only: a fractional size rasterises the
 * cell grid on a fractional advance, and the pinch's resolution on glass is coarser than a point
 * anyway.
 */

import { useCallback, useSyncExternalStore } from 'react';

import { defaultStorage, type StorageLike } from '../app/config';

/** Where the size is kept, beside the phone's other local state (`kelpi.phone.*`). */
export const PHONE_TERMINAL_FONT_SIZE_KEY = 'kelpi.phone.terminal-font-size';

/** The design's clamp (DESIGN.md §4.2): below 9 a phone glyph is a smudge, above 20 a 390 pt screen holds about 30 columns. */
export const PHONE_TERMINAL_FONT_SIZE_MIN = 9;
export const PHONE_TERMINAL_FONT_SIZE_MAX = 20;

/** A size the store can hold: a finite number, rounded and clamped. */
export function clampPhoneTerminalFontSize(size: number): number {
    if (!Number.isFinite(size)) return PHONE_TERMINAL_FONT_SIZE_MIN;
    return Math.max(PHONE_TERMINAL_FONT_SIZE_MIN, Math.min(PHONE_TERMINAL_FONT_SIZE_MAX, Math.round(size)));
}

/** The stored size, or null for none (nothing stored, a value that does not parse, a blocked store). */
export function readPhoneTerminalFontSize(storage: StorageLike | null = defaultStorage()): number | null {
    try {
        const raw = storage?.getItem(PHONE_TERMINAL_FONT_SIZE_KEY);
        if (raw === null || raw === undefined || raw.trim() === '') return null;
        const parsed = Number(raw);
        return Number.isFinite(parsed) ? clampPhoneTerminalFontSize(parsed) : null;
    } catch {
        return null;
    }
}

const listeners = new Set<() => void>();

/**
 * What this page last wrote, used ONLY where the store cannot be read (a private window that blocks
 * storage): there the size still holds for the page's life. Anywhere the store works, the store is
 * the one source of truth, so a size another window wrote (or a reset) is the size, and nothing
 * here can disagree with it.
 */
let memory: number | null = null;

function notify(): void {
    for (const listener of [...listeners]) listener();
}

/**
 * Set the phone's size (clamped), or drop it (`null`) so panes follow the daemon again.
 *
 * Every mounted phone pane re-reads at once: the store is module-level so a pinch in one pane moves
 * them all.
 */
export function writePhoneTerminalFontSize(size: number | null, storage: StorageLike | null = defaultStorage()): void {
    const next = size === null ? null : clampPhoneTerminalFontSize(size);
    memory = next;
    try {
        if (next === null) storage?.removeItem(PHONE_TERMINAL_FONT_SIZE_KEY);
        else storage?.setItem(PHONE_TERMINAL_FONT_SIZE_KEY, String(next));
    } catch {
        // Convenience only: the size still holds for this page's life (see `memory`).
    }
    notify();
}

/** The current size: the store's, or this page's last write where there is no usable store. */
export function currentPhoneTerminalFontSize(storage: StorageLike | null = defaultStorage()): number | null {
    if (storage === null) return memory;
    try {
        const raw = storage.getItem(PHONE_TERMINAL_FONT_SIZE_KEY);
        if (raw === null || raw.trim() === '') return null;
        const parsed = Number(raw);
        return Number.isFinite(parsed) ? clampPhoneTerminalFontSize(parsed) : null;
    } catch {
        return memory;
    }
}

/**
 * Another window on this phone (a second installed-PWA window, a browser tab) changed the size: the
 * browser raises `storage` HERE for a write made THERE, and the panes follow it.
 */
function onStorage(event: Event): void {
    const key = (event as StorageEvent).key;
    if (key === null || key === undefined || key === PHONE_TERMINAL_FONT_SIZE_KEY) notify();
}

export function subscribePhoneTerminalFontSize(listener: () => void): () => void {
    const win = (globalThis as { window?: Window }).window;
    if (listeners.size === 0) win?.addEventListener('storage', onStorage);
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) win?.removeEventListener('storage', onStorage);
    };
}

/** Tests only: forget this page's writes, so each test starts from the store. */
export function resetPhoneTerminalFontSizeForTests(): void {
    memory = null;
    notify();
}

const noSubscription = (): (() => void) => () => undefined;
const none = (): null => null;

/**
 * The phone's size for a component, or null.
 *
 * `enabled` is the form factor: off the phone this subscribes to nothing and answers null, so a
 * desktop pane's font is decided exactly as it always was.
 */
export function usePhoneTerminalFontSize(enabled: boolean): number | null {
    const subscribe = useCallback(
        (onChange: () => void): (() => void) => (enabled ? subscribePhoneTerminalFontSize(onChange) : noSubscription()),
        [enabled]
    );
    const snapshot = enabled ? currentPhoneTerminalFontSize : none;
    return useSyncExternalStore(subscribe, () => snapshot(), () => null);
}
