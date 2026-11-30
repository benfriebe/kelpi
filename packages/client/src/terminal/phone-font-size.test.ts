/**
 * B3: this phone's terminal text size (`phone-font-size.ts`): local, clamped, and never the daemon's.
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { StorageLike } from '../app/config';
import {
    PHONE_TERMINAL_FONT_SIZE_KEY,
    PHONE_TERMINAL_FONT_SIZE_MAX,
    PHONE_TERMINAL_FONT_SIZE_MIN,
    clampPhoneTerminalFontSize,
    currentPhoneTerminalFontSize,
    readPhoneTerminalFontSize,
    resetPhoneTerminalFontSizeForTests,
    usePhoneTerminalFontSize,
    writePhoneTerminalFontSize
} from './phone-font-size';

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { values: Map<string, string> } {
    const values = new Map(Object.entries(initial));
    return {
        values,
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => void values.set(key, value),
        removeItem: (key) => void values.delete(key)
    };
}

const blocked: StorageLike = {
    getItem: () => {
        throw new Error('SecurityError');
    },
    setItem: () => {
        throw new Error('SecurityError');
    },
    removeItem: () => {
        throw new Error('SecurityError');
    }
};

afterEach(() => {
    resetPhoneTerminalFontSizeForTests();
});

describe('the clamp', () => {
    it('is 9 to 20, in whole points', () => {
        expect([PHONE_TERMINAL_FONT_SIZE_MIN, PHONE_TERMINAL_FONT_SIZE_MAX]).toEqual([9, 20]);
        expect(clampPhoneTerminalFontSize(4)).toBe(9);
        expect(clampPhoneTerminalFontSize(40)).toBe(20);
        expect(clampPhoneTerminalFontSize(13.4)).toBe(13);
        expect(clampPhoneTerminalFontSize(13.6)).toBe(14);
        expect(clampPhoneTerminalFontSize(Number.NaN)).toBe(9);
    });
});

describe('the store', () => {
    it('reads nothing as null, a stored size clamped, and junk as null', () => {
        expect(readPhoneTerminalFontSize(memoryStorage())).toBeNull();
        expect(readPhoneTerminalFontSize(memoryStorage({ [PHONE_TERMINAL_FONT_SIZE_KEY]: '15' }))).toBe(15);
        expect(readPhoneTerminalFontSize(memoryStorage({ [PHONE_TERMINAL_FONT_SIZE_KEY]: '99' }))).toBe(20);
        expect(readPhoneTerminalFontSize(memoryStorage({ [PHONE_TERMINAL_FONT_SIZE_KEY]: 'big' }))).toBeNull();
        expect(readPhoneTerminalFontSize(blocked)).toBeNull();
    });

    it('writes under its own key, and null removes it', () => {
        const storage = memoryStorage();
        writePhoneTerminalFontSize(16, storage);
        expect(storage.values.get(PHONE_TERMINAL_FONT_SIZE_KEY)).toBe('16');
        expect(currentPhoneTerminalFontSize(storage)).toBe(16);
        writePhoneTerminalFontSize(null, storage);
        expect(storage.values.has(PHONE_TERMINAL_FONT_SIZE_KEY)).toBe(false);
        expect(currentPhoneTerminalFontSize(storage)).toBeNull();
    });

    it('keeps the size for the page’s life when the store refuses it', () => {
        writePhoneTerminalFontSize(12, blocked);
        expect(currentPhoneTerminalFontSize(blocked)).toBe(12);
    });

    it('uses localStorage by default, which is the only place it goes', () => {
        writePhoneTerminalFontSize(17);
        expect(localStorage.getItem(PHONE_TERMINAL_FONT_SIZE_KEY)).toBe('17');
    });
});

describe('usePhoneTerminalFontSize', () => {
    it('follows writes on a phone', () => {
        const { result } = renderHook(() => usePhoneTerminalFontSize(true));
        expect(result.current).toBeNull();
        act(() => writePhoneTerminalFontSize(15));
        expect(result.current).toBe(15);
        act(() => writePhoneTerminalFontSize(null));
        expect(result.current).toBeNull();
    });

    it('follows a size another window on the phone wrote (the storage event), and a reset of the store', () => {
        const { result } = renderHook(() => usePhoneTerminalFontSize(true));
        act(() => {
            localStorage.setItem(PHONE_TERMINAL_FONT_SIZE_KEY, '12');
            window.dispatchEvent(new StorageEvent('storage', { key: PHONE_TERMINAL_FONT_SIZE_KEY }));
        });
        expect(result.current).toBe(12);
        act(() => {
            localStorage.removeItem(PHONE_TERMINAL_FONT_SIZE_KEY);
            window.dispatchEvent(new StorageEvent('storage', { key: PHONE_TERMINAL_FONT_SIZE_KEY }));
        });
        expect(result.current).toBeNull();
    });

    it('is always null off the phone, whatever is stored', () => {
        writePhoneTerminalFontSize(15);
        const { result } = renderHook(() => usePhoneTerminalFontSize(false));
        expect(result.current).toBeNull();
        act(() => writePhoneTerminalFontSize(18));
        expect(result.current).toBeNull();
    });
});
