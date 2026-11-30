/**
 * B3: is a hardware keyboard in use? (`hardware-keyboard.ts`.)
 *
 * The rule reads the SHAPE of a key event, so it is tested on shapes: the ones the owner's Android
 * soft keyboard was measured sending (device round 2, `KeyBar.tsx`'s header) and the ones a
 * physical keyboard sends everywhere.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { isPhysicalKeyEvent, isSoftKeyEvent, watchHardwareKeyboard, type KeyEventLike } from './hardware-keyboard';

const key = (init: Partial<KeyEventLike>): KeyEventLike => ({ isTrusted: true, key: '', code: '', keyCode: 0, isComposing: false, ...init });

describe('isPhysicalKeyEvent', () => {
    it('is a trusted modifier key on its own, with the physical key in `code`', () => {
        expect(isPhysicalKeyEvent(key({ key: 'Shift', code: 'ShiftLeft', keyCode: 16 }))).toBe(true);
        expect(isPhysicalKeyEvent(key({ key: 'Control', code: 'ControlRight', keyCode: 17 }))).toBe(true);
        expect(isPhysicalKeyEvent(key({ key: 'Alt', code: 'AltLeft', keyCode: 18 }))).toBe(true);
        expect(isPhysicalKeyEvent(key({ key: 'Meta', code: 'MetaLeft', keyCode: 91 }))).toBe(true);
    });

    it('is not a letter, even one with its physical key in `code`: the audit types those, and so might a soft keyboard', () => {
        expect(isPhysicalKeyEvent(key({ key: 'a', code: 'KeyA', keyCode: 65 }))).toBe(false);
        expect(isPhysicalKeyEvent(key({ key: 'A', code: 'KeyA', keyCode: 65 }))).toBe(false);
        for (const code of ['Backspace', 'Enter', 'ArrowUp', 'Escape', 'Tab', 'Space']) {
            expect(isPhysicalKeyEvent(key({ key: code, code }))).toBe(false);
        }
    });

    it('is not the Android soft keyboard’s placeholder, a key with no position, or an IME composition', () => {
        expect(isPhysicalKeyEvent(key({ key: 'Unidentified', code: '', keyCode: 229 }))).toBe(false);
        expect(isPhysicalKeyEvent(key({ key: 'Shift', code: '' }))).toBe(false);
        expect(isPhysicalKeyEvent(key({ key: 'Shift', code: 'ShiftLeft', keyCode: 229 }))).toBe(false);
        expect(isPhysicalKeyEvent(key({ key: 'Shift', code: 'ShiftLeft', isComposing: true }))).toBe(false);
    });

    it('is never a synthesized key', () => {
        expect(isPhysicalKeyEvent(key({ key: 'Control', code: 'ControlLeft', isTrusted: false }))).toBe(false);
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

    // jsdom's events are untrusted, so the seams read the real rule as if they were trusted.
    const trusted = (event: KeyboardEvent): KeyEventLike => ({
        isTrusted: true,
        key: event.key,
        code: event.code,
        keyCode: event.keyCode,
        isComposing: event.isComposing
    });
    const seams = {
        isPhysical: (event: KeyboardEvent): boolean => isPhysicalKeyEvent(trusted(event)),
        isSoft: (event: KeyboardEvent): boolean => isSoftKeyEvent(trusted(event))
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
        expect(watch.active()).toBe(false);
        press({ key: 'Shift', code: 'ShiftLeft', keyCode: 16 });
        press({ key: 'Control', code: 'ControlLeft', keyCode: 17 });
        expect(watch.active()).toBe(true);
        press({ key: 'Unidentified', code: '', keyCode: 229 });
        expect(watch.active()).toBe(false);
        expect(changes.mock.calls).toEqual([[true], [false]]);
        watch.dispose();
    });

    it('turns off when a software keyboard measurably takes space, and stays off for a key while it does', async () => {
        const changes = vi.fn();
        const watch = watchHardwareKeyboard(document, changes, seams);
        press({ key: 'Shift', code: 'ShiftLeft', keyCode: 16 });
        expect(watch.active()).toBe(true);
        document.documentElement.setAttribute('data-keyboard-viewport', 'resizes-content');
        await Promise.resolve();
        expect(watch.active()).toBe(false);
        press({ key: 'Shift', code: 'ShiftLeft', keyCode: 16 });
        expect(watch.active()).toBe(false);
        watch.dispose();
    });

    it('stops listening on dispose', () => {
        const changes = vi.fn();
        const watch = watchHardwareKeyboard(document, changes, seams);
        watch.dispose();
        press({ key: 'Shift', code: 'ShiftLeft', keyCode: 16 });
        expect(changes).not.toHaveBeenCalled();
    });
});
