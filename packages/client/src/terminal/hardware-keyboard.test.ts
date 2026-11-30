/**
 * B3: is a hardware keyboard in use? (`hardware-keyboard.ts`.)
 *
 * The rule reads the SHAPE of a key event, so it is tested on shapes: the ones the owner's Android
 * soft keyboard was measured sending (device round 2, `KeyBar.tsx`'s header) and the ones a
 * physical keyboard sends everywhere.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { isPhysicalKeyEvent, isSoftKeyEvent, watchHardwareKeyboard, type KeyEventLike } from './hardware-keyboard';

const key = (init: Partial<KeyEventLike>): KeyEventLike => ({ isTrusted: true, code: '', keyCode: 0, isComposing: false, ...init });

describe('isPhysicalKeyEvent', () => {
    it('is a trusted letter, digit or space with its physical key in `code`', () => {
        expect(isPhysicalKeyEvent(key({ code: 'KeyA', keyCode: 65 }))).toBe(true);
        expect(isPhysicalKeyEvent(key({ code: 'Digit7', keyCode: 55 }))).toBe(true);
        expect(isPhysicalKeyEvent(key({ code: 'Space', keyCode: 32 }))).toBe(true);
    });

    it('is not the Android soft keyboard’s placeholder, an iOS soft key, or an IME composition', () => {
        expect(isPhysicalKeyEvent(key({ code: '', keyCode: 229 }))).toBe(false);
        expect(isPhysicalKeyEvent(key({ code: '', keyCode: 65 }))).toBe(false);
        expect(isPhysicalKeyEvent(key({ code: 'KeyA', keyCode: 229 }))).toBe(false);
        expect(isPhysicalKeyEvent(key({ code: 'KeyA', isComposing: true }))).toBe(false);
    });

    it('is not a key a soft keyboard also sends with a code (Backspace, Enter, arrows)', () => {
        for (const code of ['Backspace', 'Enter', 'ArrowUp', 'Escape', 'Tab']) expect(isPhysicalKeyEvent(key({ code }))).toBe(false);
    });

    it('is never the bar’s own synthesized key', () => {
        expect(isPhysicalKeyEvent(key({ code: 'KeyC', isTrusted: false }))).toBe(false);
    });
});

describe('isSoftKeyEvent', () => {
    it('is the placeholder or a key with no physical position, and only when trusted', () => {
        expect(isSoftKeyEvent(key({ keyCode: 229 }))).toBe(true);
        expect(isSoftKeyEvent(key({ code: '' }))).toBe(true);
        expect(isSoftKeyEvent(key({ code: 'KeyA' }))).toBe(false);
        expect(isSoftKeyEvent(key({ code: '', isTrusted: false }))).toBe(false);
    });
});

describe('watchHardwareKeyboard', () => {
    afterEach(() => {
        document.documentElement.removeAttribute('data-keyboard-viewport');
    });

    // jsdom's events are untrusted, so the seams read the shape alone.
    const seams = {
        isPhysical: (event: KeyboardEvent): boolean => /^Key[A-Z]$/.test(event.code) && event.keyCode !== 229,
        isSoft: (event: KeyboardEvent): boolean => event.keyCode === 229 || event.code === ''
    };
    const press = (init: KeyboardEventInit & { keyCode?: number }): void => {
        const event = new KeyboardEvent('keydown', { bubbles: true, ...init });
        if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode });
        document.body.dispatchEvent(event);
    };

    it('turns on for a hardware key and off for a software one, once each', () => {
        const changes = vi.fn();
        const watch = watchHardwareKeyboard(document, changes, seams);
        press({ key: 'a', code: 'KeyA', keyCode: 65 });
        press({ key: 'b', code: 'KeyB', keyCode: 66 });
        expect(watch.active()).toBe(true);
        press({ key: 'Unidentified', code: '', keyCode: 229 });
        expect(watch.active()).toBe(false);
        expect(changes.mock.calls).toEqual([[true], [false]]);
        watch.dispose();
    });

    it('turns off when a software keyboard measurably takes space, and stays off for a key while it does', async () => {
        const changes = vi.fn();
        const watch = watchHardwareKeyboard(document, changes, seams);
        press({ key: 'a', code: 'KeyA', keyCode: 65 });
        document.documentElement.setAttribute('data-keyboard-viewport', 'resizes-content');
        await Promise.resolve();
        expect(watch.active()).toBe(false);
        press({ key: 'a', code: 'KeyA', keyCode: 65 });
        expect(watch.active()).toBe(false);
        watch.dispose();
    });

    it('stops listening on dispose', () => {
        const changes = vi.fn();
        const watch = watchHardwareKeyboard(document, changes, seams);
        watch.dispose();
        press({ key: 'a', code: 'KeyA', keyCode: 65 });
        expect(changes).not.toHaveBeenCalled();
    });
});
