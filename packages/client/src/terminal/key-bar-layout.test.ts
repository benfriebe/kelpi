/**
 * The key bar's stored middle (the customisable bar, 2026-12-05): what is kept, what a stored
 * value that is not ours turns into, and the store's failure modes.
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { StorageLike } from '../app/config';
import { KEY_BAR_MIDDLE_KEYS } from './KeyBar';
import {
    KEY_BAR_LAYOUT_KEY,
    currentKeyBarIds,
    currentKeyBarLayout,
    defaultKeyBarIds,
    isDefaultKeyBar,
    parseKeyBarLayout,
    resetKeyBarLayoutForTests,
    serializeKeyBarLayout,
    useKeyBarMiddle,
    writeKeyBarIds
} from './key-bar-layout';

/** A store that keeps what it is given, and can be made to throw. */
function memoryStorage(): StorageLike & { map: Map<string, string>; broken: boolean } {
    const store = {
        map: new Map<string, string>(),
        broken: false,
        getItem(key: string): string | null {
            if (store.broken) throw new Error('blocked');
            return store.map.get(key) ?? null;
        },
        setItem(key: string, value: string): void {
            if (store.broken) throw new Error('blocked');
            store.map.set(key, value);
        },
        removeItem(key: string): void {
            if (store.broken) throw new Error('blocked');
            store.map.delete(key);
        }
    };
    return store;
}

afterEach(() => {
    resetKeyBarLayoutForTests();
});

describe('the defaults', () => {
    it('are the bar’s own sets, Tab first in each', () => {
        expect(defaultKeyBarIds('claude')).toEqual(KEY_BAR_MIDDLE_KEYS.claude.map((key) => key.id));
        expect(defaultKeyBarIds('claude').slice(0, 3)).toEqual(['tab', 'shift', 'ctrl-c']);
        expect(defaultKeyBarIds('codex').slice(0, 3)).toEqual(['tab', 'ctrl-c', 'slash']);
        expect(defaultKeyBarIds('shell').slice(0, 3)).toEqual(['tab', 'shift', 'alt']);
    });

    it('are what an empty store answers, for every set', () => {
        const storage = memoryStorage();
        for (const set of ['claude', 'codex', 'shell'] as const) {
            expect(currentKeyBarIds(set, storage)).toEqual(defaultKeyBarIds(set));
            expect(isDefaultKeyBar(set, storage)).toBe(true);
        }
    });
});

describe('parseKeyBarLayout', () => {
    it('reads the v1 shape, set by set', () => {
        expect(parseKeyBarLayout(JSON.stringify({ sets: { shell: ['tab', 'pipe'], claude: [] } }))).toEqual({ shell: ['tab', 'pipe'], claude: [] });
    });

    it('drops an id it does not know, a fixed end, a repeat and a non-string, and keeps the order', () => {
        const raw = JSON.stringify({ sets: { codex: ['f12', 'from-the-future', 'esc', 'ctrl', 'left', 'enter', 7, null, 'f12', 'ctrl-c'] } });
        expect(parseKeyBarLayout(raw)).toEqual({ codex: ['f12', 'ctrl-c'] });
    });

    it('is no layout at all for anything that is not the shape', () => {
        for (const raw of [null, undefined, '', 'not json', '[]', '"shell"', '{}', JSON.stringify({ sets: null }), JSON.stringify({ sets: 'tab' })]) {
            expect(parseKeyBarLayout(raw)).toEqual({});
        }
    });

    it('leaves a set whose value is not a list at its default, and ignores a set it does not know', () => {
        expect(parseKeyBarLayout(JSON.stringify({ sets: { shell: 'tab', gemini: ['tab'], claude: ['paste'] } }))).toEqual({ claude: ['paste'] });
    });

    it('round-trips through serializeKeyBarLayout, which keeps nothing for a layout with no sets', () => {
        const layout = { shell: ['tab'], codex: ['paste', 'hide-keyboard'] };
        expect(parseKeyBarLayout(serializeKeyBarLayout(layout))).toEqual(layout);
        expect(serializeKeyBarLayout({})).toBeNull();
    });
});

describe('writeKeyBarIds', () => {
    it('keeps a set under the versioned key and leaves the other sets at their defaults', () => {
        const storage = memoryStorage();
        writeKeyBarIds('shell', ['pipe', 'tab'], storage);
        expect(KEY_BAR_LAYOUT_KEY).toBe('kelpi.phone.key-bar-layout.v1');
        expect(JSON.parse(storage.map.get(KEY_BAR_LAYOUT_KEY) ?? 'null')).toEqual({ sets: { shell: ['pipe', 'tab'] } });
        expect(currentKeyBarIds('shell', storage)).toEqual(['pipe', 'tab']);
        expect(currentKeyBarIds('claude', storage)).toEqual(defaultKeyBarIds('claude'));
        expect(isDefaultKeyBar('shell', storage)).toBe(false);
    });

    it('cleans what it keeps: unknown ids and repeats never reach the store', () => {
        const storage = memoryStorage();
        writeKeyBarIds('claude', ['tab', 'tab', 'mystery', 'up'], storage);
        expect(currentKeyBarLayout(storage)).toEqual({ claude: ['tab'] });
    });

    it('keeps an empty middle: a person may want only the fixed ends', () => {
        const storage = memoryStorage();
        writeKeyBarIds('codex', [], storage);
        expect(currentKeyBarIds('codex', storage)).toEqual([]);
    });

    it('removes a set on Reset, and a set edited back to exactly its default, and the key with the last one', () => {
        const storage = memoryStorage();
        writeKeyBarIds('shell', ['tab'], storage);
        writeKeyBarIds('claude', ['paste'], storage);
        writeKeyBarIds('shell', null, storage);
        expect(currentKeyBarLayout(storage)).toEqual({ claude: ['paste'] });
        writeKeyBarIds('claude', defaultKeyBarIds('claude'), storage);
        expect(storage.map.has(KEY_BAR_LAYOUT_KEY)).toBe(false);
        expect(isDefaultKeyBar('claude', storage)).toBe(true);
    });

    it('holds a write for the page’s life where the store throws, and where there is none', () => {
        const storage = memoryStorage();
        storage.broken = true;
        expect(() => writeKeyBarIds('shell', ['pipe'], storage)).not.toThrow();
        expect(currentKeyBarIds('shell', storage)).toEqual(['pipe']);
        expect(currentKeyBarIds('shell', null)).toEqual(['pipe']);
        resetKeyBarLayoutForTests();
        expect(currentKeyBarIds('shell', null)).toEqual(defaultKeyBarIds('shell'));
    });
});

describe('useKeyBarMiddle', () => {
    it('answers the set’s keys and follows every write at once', () => {
        const storage = memoryStorage();
        const { result } = renderHook(() => useKeyBarMiddle('shell', { storage }));
        expect(result.current.isDefault).toBe(true);
        expect(result.current.keys.map((key) => key.id)).toEqual(defaultKeyBarIds('shell'));
        act(() => writeKeyBarIds('shell', ['home', 'end'], storage));
        expect(result.current.ids).toEqual(['home', 'end']);
        expect(result.current.keys.map((key) => key.label)).toEqual(['Home', 'End']);
        expect(result.current.isDefault).toBe(false);
    });

    it('keeps one snapshot between writes, so a render does not loop', () => {
        const storage = memoryStorage();
        writeKeyBarIds('codex', ['tab'], storage);
        const { result, rerender } = renderHook(() => useKeyBarMiddle('codex', { storage }));
        const first = result.current;
        rerender();
        expect(result.current).toBe(first);
    });

    it('follows another window’s write, which this one hears as a storage event', () => {
        const { result } = renderHook(() => useKeyBarMiddle('claude'));
        expect(result.current.isDefault).toBe(true);
        act(() => {
            localStorage.setItem(KEY_BAR_LAYOUT_KEY, JSON.stringify({ sets: { claude: ['paste'] } }));
            window.dispatchEvent(new StorageEvent('storage', { key: KEY_BAR_LAYOUT_KEY }));
        });
        expect(result.current.ids).toEqual(['paste']);
    });

    it('reads and subscribes to nothing when it is not enabled, and answers the default', () => {
        const storage = memoryStorage();
        writeKeyBarIds('shell', ['pipe'], storage);
        storage.broken = true;
        const { result } = renderHook(() => useKeyBarMiddle('shell', { storage, enabled: false }));
        expect(result.current.isDefault).toBe(true);
        expect(result.current.ids).toEqual(defaultKeyBarIds('shell'));
    });
});
