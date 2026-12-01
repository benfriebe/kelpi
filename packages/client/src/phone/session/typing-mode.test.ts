import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { StorageLike } from '../../app/config';
import { readTypingMode, TYPING_MODE_KEY, TYPING_MODE_LIMIT, typingModeKey, usePhoneTypingMode, writeTypingMode } from './typing-mode';

function memoryStorage(): StorageLike & { readonly map: Map<string, string> } {
    const map = new Map<string, string>();
    return {
        map,
        getItem: (key) => map.get(key) ?? null,
        setItem: (key, value) => void map.set(key, value),
        removeItem: (key) => void map.delete(key)
    };
}

describe('the typing mode, per pane on this phone (device round 1)', () => {
    it('is compose for a pane nobody chose for, raw once chosen, and compose again forgets it', () => {
        const storage = memoryStorage();
        const key = typingModeKey('origin', 'pane-1');
        expect(readTypingMode(key, storage)).toBe('compose');
        writeTypingMode(key, 'raw', storage);
        expect(readTypingMode(key, storage)).toBe('raw');
        expect(readTypingMode(typingModeKey('configured:mini', 'pane-1'), storage)).toBe('compose');
        writeTypingMode(key, 'compose', storage);
        expect(readTypingMode(key, storage)).toBe('compose');
        expect(storage.map.has(TYPING_MODE_KEY)).toBe(false);
    });

    it('keeps at most the newest hundred raw panes', () => {
        const storage = memoryStorage();
        for (let at = 0; at <= TYPING_MODE_LIMIT; at += 1) writeTypingMode(typingModeKey('origin', `pane-${String(at)}`), 'raw', storage);
        expect(readTypingMode(typingModeKey('origin', 'pane-0'), storage)).toBe('compose');
        expect(readTypingMode(typingModeKey('origin', `pane-${String(TYPING_MODE_LIMIT)}`), storage)).toBe('raw');
    });

    it('forgets what it cannot read rather than trusting it', () => {
        const storage = memoryStorage();
        storage.setItem(TYPING_MODE_KEY, 'not json');
        expect(readTypingMode('origin/pane-1', storage)).toBe('compose');
        storage.setItem(TYPING_MODE_KEY, JSON.stringify({ 'origin/pane-1': 'raw' }));
        expect(readTypingMode('origin/pane-1', storage)).toBe('compose');
    });

    it('holds the choice for the page where there is no storage', () => {
        writeTypingMode('origin/pane-9', 'raw', null);
        expect(readTypingMode('origin/pane-9', null)).toBe('raw');
    });

    it('re-renders every reader when a pane changes mode, and reads compose with no pane', () => {
        const storage = memoryStorage();
        const a = renderHook(() => usePhoneTypingMode('origin/pane-1', storage));
        const b = renderHook(() => usePhoneTypingMode('origin/pane-1', storage));
        const none = renderHook(() => usePhoneTypingMode(null, storage));
        act(() => a.result.current[1]('raw'));
        expect(b.result.current[0]).toBe('raw');
        act(() => none.result.current[1]('raw'));
        expect(none.result.current[0]).toBe('compose');
    });
});
