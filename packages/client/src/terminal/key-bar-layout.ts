/**
 * The key bar's middle as this phone's person arranged it (the customisable bar, 2026-12-05).
 *
 * The owner: "can we also add back tab to the bar, shift tab should be a modifier + tab, but maybe
 * we just build the customisable keybar". Settings ▸ Terminal on this phone ▸ Key bar keys edits
 * it (`phone/settings/PhoneKeyBarEditor.tsx`); `PhoneKeyBar` reads it and hands the bar its middle.
 *
 *   - **Per set.** Claude Code, Codex and Shell each have their own middle, as each has its own
 *     default (`KeyBar.tsx` {@link KEY_BAR_MIDDLE_KEYS}). A set the person never touched is not
 *     stored at all, so it follows the default as later versions change it; so does a set that is
 *     edited back to exactly its default, and Reset removes the set's entry.
 *   - **Only the middle.** The fixed ends (Esc and Ctrl; the arrows and Enter) are not in the
 *     catalog, so a stored layout cannot move them: an id that names one is dropped like any id
 *     the catalog does not know (a key a later version retired, a typo, another version's key).
 *   - **Per phone**, in `localStorage`, beside the phone's other local choices (`kelpi.phone.*`),
 *     and never in daemon state: it is about this screen and these thumbs, as the text size
 *     (`phone-font-size.ts`) and the bar's Auto, Always or Never (`phone-key-bar-mode.ts`) are.
 *   - **Versioned in its key.** `kelpi.phone.key-bar-layout.v1` holds `{ "sets": { "<set>":
 *     ["<id>", …] } }`. A later shape takes a new key rather than reinterpreting this one.
 *
 * Every read and write is wrapped, as the other phone stores are: a private window, a full store
 * or a blocked one keeps this page's last write in memory, and the bar keeps working.
 */

import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { defaultStorage, type StorageLike } from '../app/config';
import { KEY_BAR_MIDDLE_KEYS, KEY_BAR_SETS, keyBarMiddleFromIds, type KeyBarKey, type KeyBarSet } from './KeyBar';

/** Where the layout is kept. The `.v1` is the shape's version. */
export const KEY_BAR_LAYOUT_KEY = 'kelpi.phone.key-bar-layout.v1';

/** The stored layout: a list of ids for each set the person changed, and nothing for the rest. */
export type KeyBarLayout = Readonly<Partial<Record<KeyBarSet, readonly string[]>>>;

/** A set's default middle, as ids. */
export function defaultKeyBarIds(set: KeyBarSet): readonly string[] {
    return KEY_BAR_MIDDLE_KEYS[set].map((key) => key.id);
}

/** The ids a list keeps: catalog keys only, each once, in order. */
function cleanIds(ids: readonly string[]): readonly string[] {
    return keyBarMiddleFromIds(ids).map((key) => key.id);
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((id, index) => id === b[index]);
}

/**
 * The layout in a stored string, tolerantly: anything that is not the v1 shape is no layout, a set
 * whose value is not a list of strings is left at its default, and inside a list every id the
 * catalog does not know is dropped. An empty list is kept: a person may want no middle at all.
 */
export function parseKeyBarLayout(raw: string | null | undefined): KeyBarLayout {
    if (raw === null || raw === undefined || raw === '') return {};
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return {};
    }
    if (typeof parsed !== 'object' || parsed === null) return {};
    const sets = (parsed as { sets?: unknown }).sets;
    if (typeof sets !== 'object' || sets === null) return {};
    const layout: Partial<Record<KeyBarSet, readonly string[]>> = {};
    for (const set of KEY_BAR_SETS) {
        const ids = (sets as Record<string, unknown>)[set];
        if (!Array.isArray(ids)) continue;
        layout[set] = cleanIds(ids.filter((id): id is string => typeof id === 'string'));
    }
    return layout;
}

/** The string a layout is kept as, or null when every set is at its default (nothing to keep). */
export function serializeKeyBarLayout(layout: KeyBarLayout): string | null {
    const sets: Partial<Record<KeyBarSet, readonly string[]>> = {};
    let any = false;
    for (const set of KEY_BAR_SETS) {
        const ids = layout[set];
        if (ids === undefined) continue;
        sets[set] = ids;
        any = true;
    }
    return any ? JSON.stringify({ sets }) : null;
}

const listeners = new Set<() => void>();
/**
 * This page's last write, as the stored string (null: nothing stored). Read only where the store
 * cannot be: no `localStorage`, or one that throws.
 */
let memory: string | null = null;

function notify(): void {
    for (const listener of [...listeners]) listener();
}

/** The stored string: the store's, or this page's last write where the store cannot be read. */
function readRaw(storage: StorageLike | null): string | null {
    if (storage === null) return memory;
    try {
        return storage.getItem(KEY_BAR_LAYOUT_KEY);
    } catch {
        return memory;
    }
}

/** The whole layout as it stands. */
export function currentKeyBarLayout(storage: StorageLike | null = defaultStorage()): KeyBarLayout {
    return parseKeyBarLayout(readRaw(storage));
}

/** One set's middle as ids: the person's, or the default where they have none. */
export function currentKeyBarIds(set: KeyBarSet, storage: StorageLike | null = defaultStorage()): readonly string[] {
    return currentKeyBarLayout(storage)[set] ?? defaultKeyBarIds(set);
}

/** Whether a set is at its default (nothing stored for it). */
export function isDefaultKeyBar(set: KeyBarSet, storage: StorageLike | null = defaultStorage()): boolean {
    return currentKeyBarLayout(storage)[set] === undefined;
}

/**
 * Keep a set's middle on this phone; every mounted bar and editor follows at once. `null`, or a
 * list that is exactly the default, removes the set's entry (Reset), and a layout with no entries
 * left removes the key.
 */
export function writeKeyBarIds(set: KeyBarSet, ids: readonly string[] | null, storage: StorageLike | null = defaultStorage()): void {
    const layout: Partial<Record<KeyBarSet, readonly string[]>> = { ...currentKeyBarLayout(storage) };
    const clean = ids === null ? null : cleanIds(ids);
    if (clean === null || sameIds(clean, defaultKeyBarIds(set))) delete layout[set];
    else layout[set] = clean;
    const raw = serializeKeyBarLayout(layout);
    memory = raw;
    try {
        if (raw === null) storage?.removeItem(KEY_BAR_LAYOUT_KEY);
        else storage?.setItem(KEY_BAR_LAYOUT_KEY, raw);
    } catch {
        // Convenience only: the layout still holds for this page's life (see `memory`).
    }
    notify();
}

/** Another window on this phone changed it: the browser raises `storage` here for a write there. */
function onStorage(event: Event): void {
    const key = (event as StorageEvent).key;
    if (key === null || key === undefined || key === KEY_BAR_LAYOUT_KEY) notify();
}

export function subscribeKeyBarLayout(listener: () => void): () => void {
    const win = (globalThis as { window?: Window }).window;
    if (listeners.size === 0) win?.addEventListener('storage', onStorage);
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) win?.removeEventListener('storage', onStorage);
    };
}

/** Tests only: forget this page's writes, so each test starts from the store. */
export function resetKeyBarLayoutForTests(): void {
    memory = null;
    notify();
}

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/**
 * A set's middle for a component, as ids and as keys, and whether it is the default. Subscribed
 * through the stored STRING, which is what makes the snapshot stable between writes; the lists are
 * derived from it.
 *
 * `enabled: false` reads nothing and subscribes to nothing, and answers the default: the window's
 * bar host off the phone form factor, which binds no listener of any kind (`PhoneKeyBar.tsx`).
 */
export function useKeyBarMiddle(
    set: KeyBarSet,
    options: { readonly storage?: StorageLike | null | undefined; readonly enabled?: boolean | undefined } = {}
): { readonly ids: readonly string[]; readonly keys: readonly KeyBarKey[]; readonly isDefault: boolean } {
    const { storage } = options;
    const enabled = options.enabled !== false;
    const read = useCallback(() => (enabled ? readRaw(storage === undefined ? defaultStorage() : storage) : null), [enabled, storage]);
    const raw = useSyncExternalStore(enabled ? subscribeKeyBarLayout : NO_SUBSCRIPTION, read, () => null);
    return useMemo(() => {
        const stored = parseKeyBarLayout(raw)[set];
        const ids = stored ?? defaultKeyBarIds(set);
        return { ids, keys: keyBarMiddleFromIds(ids), isDefault: stored === undefined };
    }, [raw, set]);
}
