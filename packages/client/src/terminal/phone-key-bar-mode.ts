/**
 * When this phone shows the terminal key bar: Auto, Always or Never (DESIGN.md §3.8, "Terminal on
 * this phone"; the integration of the phone UI rebuild).
 *
 * **Owner-directed divergence from the shipped Swift app**, like every phone rule in this program
 * (there is no Swift phone UI; `chrome/form-factor.ts` says so once for all of it).
 *
 *   auto    with the session's composer on screen, the bar shows in RAW mode only (device round
 *           1: the composer's ⌨, `phone/session/typing-mode.ts`), so an agent's session is the
 *           composer and the toolbar, not four rows of chrome. Where there is no composer (the
 *           layout grid, a content pane hosting `$EDITOR`) it keeps the rule below.
 *   always  raw mode too, and in compose mode above the composer with the keyboard down (a
 *           composer that has the keyboard unmounts it); elsewhere a live terminal pane, keyboard
 *           up or down.
 *   never   no bar at all. The terminal still takes the keyboard's inset.
 *
 * Kept on the phone (`localStorage`), never in daemon state, as the phone's text size is
 * (`phone-font-size.ts`): it is about this screen and these thumbs. The SHELL reads it and turns it
 * into `PhoneKeyBar`'s `show`, because only the shell knows whether a composer is on screen.
 */

import { useCallback, useSyncExternalStore } from 'react';

import { defaultStorage, type StorageLike } from '../app/config';

export type PhoneKeyBarMode = 'auto' | 'always' | 'never';

export const PHONE_KEY_BAR_MODES: readonly PhoneKeyBarMode[] = ['auto', 'always', 'never'];

/** Where the choice is kept, beside the phone's other local state (`kelpi.phone.*`). */
export const PHONE_KEY_BAR_MODE_KEY = 'kelpi.phone.key-bar';

/** Auto: the prototype's Settings shows it, and it is what keeps an agent session to two rows. */
export const DEFAULT_PHONE_KEY_BAR_MODE: PhoneKeyBarMode = 'auto';

function parseMode(raw: string | null | undefined): PhoneKeyBarMode | null {
    return raw === 'auto' || raw === 'always' || raw === 'never' ? raw : null;
}

const listeners = new Set<() => void>();
/** This page's last write, used only where the store cannot be read (a private window). */
let memory: PhoneKeyBarMode | null = null;

function notify(): void {
    for (const listener of [...listeners]) listener();
}

/** The phone's choice: the store's, this page's last write where there is no store, else Auto. */
export function currentPhoneKeyBarMode(storage: StorageLike | null = defaultStorage()): PhoneKeyBarMode {
    if (storage === null) return memory ?? DEFAULT_PHONE_KEY_BAR_MODE;
    try {
        return parseMode(storage.getItem(PHONE_KEY_BAR_MODE_KEY)) ?? DEFAULT_PHONE_KEY_BAR_MODE;
    } catch {
        return memory ?? DEFAULT_PHONE_KEY_BAR_MODE;
    }
}

/** Keep a choice on this phone; every mounted shell follows it at once. */
export function writePhoneKeyBarMode(mode: PhoneKeyBarMode, storage: StorageLike | null = defaultStorage()): void {
    memory = mode;
    try {
        if (mode === DEFAULT_PHONE_KEY_BAR_MODE) storage?.removeItem(PHONE_KEY_BAR_MODE_KEY);
        else storage?.setItem(PHONE_KEY_BAR_MODE_KEY, mode);
    } catch {
        // Convenience only: the choice still holds for this page's life (see `memory`).
    }
    notify();
}

/** Another window on this phone changed it: the browser raises `storage` here for a write there. */
function onStorage(event: Event): void {
    const key = (event as StorageEvent).key;
    if (key === null || key === undefined || key === PHONE_KEY_BAR_MODE_KEY) notify();
}

export function subscribePhoneKeyBarMode(listener: () => void): () => void {
    const win = (globalThis as { window?: Window }).window;
    if (listeners.size === 0) win?.addEventListener('storage', onStorage);
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) win?.removeEventListener('storage', onStorage);
    };
}

/** Tests only: forget this page's writes, so each test starts from the store. */
export function resetPhoneKeyBarModeForTests(): void {
    memory = null;
    notify();
}

/**
 * The phone's choice for a component. `storage` is a seam for tests; the page's own store by
 * default. Read on every render through the store, so a reset elsewhere is seen at once.
 */
export function usePhoneKeyBarMode(storage?: StorageLike | null): PhoneKeyBarMode {
    const read = useCallback(() => currentPhoneKeyBarMode(storage === undefined ? defaultStorage() : storage), [storage]);
    return useSyncExternalStore(subscribePhoneKeyBarMode, read, () => DEFAULT_PHONE_KEY_BAR_MODE);
}
