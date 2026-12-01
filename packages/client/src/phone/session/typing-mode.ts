/**
 * How a pane is typed into on the phone (device round 1, the owner's "Composer only, Keys toggle").
 *
 *   - **compose** (every terminal pane's default, agent or shell): the composer is where the person
 *     types. A plain tap on the terminal is the other way into raw mode, exactly as ⌨ (the owner,
 *     2026-12-01: "Switch to raw keys"); a scroll, a long press, a double tap, the pinch and a
 *     click to a TUI that asked for the mouse take no caret and change no mode (`TerminalPane`
 *     reads {@link PHONE_TYPING_ATTR} on the content box the shell marks).
 *   - **raw** (the composer's ⌨, or that tap): the composer row goes, the key bar comes with a
 *     Done key, and keys go straight to the terminal (vim, a menu, Tab completion). A tap on the
 *     terminal raises a keyboard put away again; a scroll never does. Done goes back to compose.
 *
 * The mode is remembered per PANE on this phone (`kelpi.phone.typing-mode`, keyed by host key and
 * pane id, like the composer's drafts), so a pane left in vim reopens in raw mode. Only raw is
 * written: compose is the default and forgetting a pane is the same as composing in it. At most
 * {@link TYPING_MODE_LIMIT} panes are kept, the oldest raw choice dropped first.
 */

import { useCallback, useSyncExternalStore } from 'react';

import { defaultStorage, type StorageLike } from '../../app/config';

export type PhoneTypingMode = 'compose' | 'raw';

/** Where the raw choices are kept on this phone. */
export const TYPING_MODE_KEY = 'kelpi.phone.typing-mode';

/** At most this many panes remembered in raw mode. */
export const TYPING_MODE_LIMIT = 100;

/**
 * The attribute the shell writes on the session's content box: `compose` or `raw` for the shown
 * pane, absent where there is no composer (the layout grid). A terminal inside a `compose` box
 * takes no caret from a tap or from its engine opening (`terminal/phone-typing.ts`).
 */
export { PHONE_TYPING_ATTR } from '../../terminal/phone-typing';

/**
 * …and the event a terminal in the box raises on itself to ask for a mode: a plain tap in compose
 * mode asks for raw, exactly as ⌨ does (`terminal/phone-typing.ts`; `PhoneShell` answers it).
 */
export { PHONE_TYPING_REQUEST_EVENT, type PhoneTypingRequestDetail } from '../../terminal/phone-typing';

/** The key a pane's mode is kept under: the host and the pane, as the composer's drafts are. */
export function typingModeKey(hostKey: string, paneID: string): string {
    return `${hostKey}/${paneID}`;
}

const listeners = new Set<() => void>();
/** This page's choices, used where the store cannot be read (a private window). */
const memory = new Map<string, PhoneTypingMode>();

function notify(): void {
    for (const listener of [...listeners]) listener();
}

/** The panes kept in raw mode, oldest first; anything unreadable is forgotten rather than trusted. */
function readRaw(storage: StorageLike | null): string[] | null {
    if (storage === null) return null;
    let raw: string | null;
    try {
        raw = storage.getItem(TYPING_MODE_KEY);
    } catch {
        // A store that cannot be read at all: this page's own choices stand in.
        return null;
    }
    if (raw === null) return [];
    try {
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
    } catch {
        return [];
    }
}

/** The pane's mode: raw when this phone kept it so, else compose. */
export function readTypingMode(key: string, storage: StorageLike | null = defaultStorage()): PhoneTypingMode {
    const kept = readRaw(storage);
    if (kept === null) return memory.get(key) ?? 'compose';
    return kept.includes(key) ? 'raw' : 'compose';
}

/** Keep a pane's mode on this phone; every mounted reader follows at once. */
export function writeTypingMode(key: string, mode: PhoneTypingMode, storage: StorageLike | null = defaultStorage()): void {
    memory.set(key, mode);
    const kept = (readRaw(storage) ?? []).filter((entry) => entry !== key);
    if (mode === 'raw') kept.push(key);
    while (kept.length > TYPING_MODE_LIMIT) kept.shift();
    try {
        if (kept.length === 0) storage?.removeItem(TYPING_MODE_KEY);
        else storage?.setItem(TYPING_MODE_KEY, JSON.stringify(kept));
    } catch {
        // Convenience only: the choice holds for this page's life (see `memory`).
    }
    notify();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/**
 * The shown pane's typing mode and its setter. `key` null (no terminal pane on screen) reads as
 * compose and writes nothing. `storage` is a test seam.
 */
export function usePhoneTypingMode(key: string | null, storage?: StorageLike | null): readonly [PhoneTypingMode, (mode: PhoneTypingMode) => void] {
    const store = storage === undefined ? defaultStorage() : storage;
    const mode = useSyncExternalStore(
        subscribe,
        () => (key === null ? 'compose' : readTypingMode(key, store)),
        () => 'compose' as const
    );
    const set = useCallback(
        (next: PhoneTypingMode): void => {
            if (key !== null) writeTypingMode(key, next, store);
        },
        // `store` is the page's storage or a test's, fixed for the hook's life.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [key]
    );
    return [mode, set] as const;
}
