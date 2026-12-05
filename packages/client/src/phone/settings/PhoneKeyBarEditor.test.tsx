/**
 * Key bar keys, the editor for each set's middle (the customisable bar, 2026-12-05): add, remove,
 * reorder (drag handle, and the up and down buttons), reset, what is kept, and that a stored layout
 * naming a key this version does not know drops it.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { KEY_BAR_LAYOUT_KEY, currentKeyBarIds, defaultKeyBarIds, resetKeyBarLayoutForTests, writeKeyBarIds, type KeyBarSet } from '../../terminal';
import { KEY_BAR_EDITOR_ROW_PX, PhoneKeyBarEditor, withKeyAdded, withKeyMoved } from './PhoneKeyBarEditor';

afterEach(() => {
    cleanup();
    resetKeyBarLayoutForTests();
});

function mount(initialSet: KeyBarSet = 'shell', onClose = vi.fn()): { onClose: ReturnType<typeof vi.fn>; rerender: (open: boolean) => void } {
    const view = render(<PhoneKeyBarEditor open initialSet={initialSet} onClose={onClose} />);
    return { onClose, rerender: (open) => view.rerender(<PhoneKeyBarEditor open={open} initialSet={initialSet} onClose={onClose} />) };
}

/** The ids of the list's rows, top to bottom. */
const rows = (): string[] =>
    [...screen.getByTestId('phone-key-bar-editor-list').querySelectorAll('[data-key-bar-editor-row]')].map((el) => el.getAttribute('data-key-bar-editor-row') ?? '');

/** The ids the preview draws, left to right, ends included. */
const preview = (): string[] => [...screen.getByTestId('phone-key-bar-editor-preview').querySelectorAll('[data-preview-key]')].map((el) => el.getAttribute('data-preview-key') ?? '');

/** …and its middle alone. */
const previewMiddle = (): string[] =>
    [...(screen.getByTestId('phone-key-bar-editor-preview').querySelector('[data-preview-middle]')?.querySelectorAll('[data-preview-key]') ?? [])].map(
        (el) => el.getAttribute('data-preview-key') ?? ''
    );

const ENDS_LEFT = ['esc', 'ctrl'];
const ENDS_RIGHT = ['left', 'down', 'up', 'right', 'enter'];

/** One pointer event at a client point (jsdom has no `PointerEvent`; see `KeyBar.test.tsx`). */
function pointer(target: Element, type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', y: number): void {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 20, clientY: y });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    Object.defineProperty(event, 'pointerType', { value: 'touch' });
    act(() => {
        fireEvent(target, event);
    });
}

describe('the pure moves', () => {
    it('adds at the end, or before a keyboard toggle that is last, and never twice', () => {
        expect(withKeyAdded(['tab', 'hide-keyboard'], 'pipe')).toEqual(['tab', 'pipe', 'hide-keyboard']);
        expect(withKeyAdded(['tab', 'paste'], 'pipe')).toEqual(['tab', 'paste', 'pipe']);
        expect(withKeyAdded(['tab'], 'hide-keyboard')).toEqual(['tab', 'hide-keyboard']);
        expect(withKeyAdded(['tab', 'pipe'], 'pipe')).toEqual(['tab', 'pipe']);
    });

    it('moves a key between two places, clamped to the list', () => {
        expect(withKeyMoved(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
        expect(withKeyMoved(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c']);
        expect(withKeyMoved(['a', 'b', 'c'], 1, 99)).toEqual(['a', 'c', 'b']);
        expect(withKeyMoved(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'b', 'c']);
    });
});

describe('Key bar keys', () => {
    it('opens at the set it was asked for, with the set’s keys in order and a preview with the fixed ends', () => {
        mount('claude');
        expect(screen.getByTestId('phone-key-bar-editor-set-claude').getAttribute('aria-checked')).toBe('true');
        expect(rows()).toEqual(defaultKeyBarIds('claude'));
        expect(preview()).toEqual([...ENDS_LEFT, ...defaultKeyBarIds('claude'), ...ENDS_RIGHT]);
        // Raw mode's Done, after Enter, as Auto draws the bar.
        expect(screen.getByTestId('phone-key-bar-editor-preview').querySelector('[data-done-glyph]')).not.toBeNull();
        expect(screen.getByTestId('phone-key-bar-editor-preview').getAttribute('aria-label')).toContain('Fixed: Escape, Control.');
        // The fixed ends are said to be fixed, and are not in the list or the palette.
        expect(screen.getByTestId('phone-key-bar-editor-fixed-note').textContent).toContain('stay where they are');
        for (const id of [...ENDS_LEFT, ...ENDS_RIGHT]) {
            expect(screen.queryByTestId(`phone-key-bar-editor-row-${id}`)).toBeNull();
            expect(screen.queryByTestId(`phone-key-bar-editor-add-${id}`)).toBeNull();
        }
        expect(screen.getByTestId('phone-key-bar-editor-reset').hasAttribute('disabled')).toBe(true);
    });

    it('offers every key the bar knows that the set lacks, the symbols and F-keys included', () => {
        mount('codex');
        for (const id of ['shift', 'alt', 'shift-tab', 'ctrl-z', 'ctrl-w', 'underscore', 'colon', 'semicolon', 'quote', 'double-quote', 'less', 'greater', 'bracket-left', 'bracket-right', 'brace-left', 'brace-right', 'dollar', 'ampersand', 'asterisk', 'hash', 'backslash', 'pipe', 'tilde', 'backtick', 'minus', 'home', 'end', 'pgup', 'pgdn', 'f1', 'f12']) {
            expect(screen.getByTestId(`phone-key-bar-editor-add-${id}`)).toBeTruthy();
        }
        // …and none it already holds.
        for (const id of defaultKeyBarIds('codex')) expect(screen.queryByTestId(`phone-key-bar-editor-add-${id}`)).toBeNull();
    });

    it('adds a key from the palette before the keyboard toggle, keeps it, and stops offering it', () => {
        mount('shell');
        fireEvent.click(screen.getByTestId('phone-key-bar-editor-add-dollar'));
        const expected = [...defaultKeyBarIds('shell').slice(0, -1), 'dollar', 'hide-keyboard'];
        expect(rows()).toEqual(expected);
        expect(previewMiddle()).toEqual(expected);
        expect(currentKeyBarIds('shell')).toEqual(expected);
        expect(screen.queryByTestId('phone-key-bar-editor-add-dollar')).toBeNull();
        expect(screen.getByTestId('phone-key-bar-editor-status').textContent).toBe('Dollar sign added.');
    });

    it('removes a key, keeps that, and offers it again', () => {
        mount('shell');
        fireEvent.click(screen.getByTestId('phone-key-bar-editor-remove-pipe'));
        expect(rows()).not.toContain('pipe');
        expect(previewMiddle()).not.toContain('pipe');
        expect(currentKeyBarIds('shell')).toEqual(defaultKeyBarIds('shell').filter((id) => id !== 'pipe'));
        expect(screen.getByTestId('phone-key-bar-editor-add-pipe')).toBeTruthy();
    });

    it('moves a key with the up and down buttons, which stop at the ends of the list', () => {
        mount('claude');
        expect(screen.getByTestId('phone-key-bar-editor-up-tab').hasAttribute('disabled')).toBe(true);
        expect(screen.getByTestId('phone-key-bar-editor-down-hide-keyboard').hasAttribute('disabled')).toBe(true);
        fireEvent.click(screen.getByTestId('phone-key-bar-editor-down-tab'));
        expect(rows().slice(0, 3)).toEqual(['shift', 'tab', 'ctrl-c']);
        fireEvent.click(screen.getByTestId('phone-key-bar-editor-up-ctrl-c'));
        expect(rows().slice(0, 3)).toEqual(['shift', 'ctrl-c', 'tab']);
        expect(currentKeyBarIds('claude').slice(0, 3)).toEqual(['shift', 'ctrl-c', 'tab']);
        expect(previewMiddle().slice(0, 3)).toEqual(['shift', 'ctrl-c', 'tab']);
        expect(screen.getByTestId('phone-key-bar-editor-status').textContent).toBe('Control C moved to 2 of 13.');
        // Each button says which key and which way.
        expect(screen.getByTestId('phone-key-bar-editor-up-tab').getAttribute('aria-label')).toBe('Move Tab earlier');
        expect(screen.getByTestId('phone-key-bar-editor-down-tab').getAttribute('aria-label')).toBe('Move Tab later');
    });

    it('moves a key by its drag handle: the list and preview follow the finger, and the drop is kept', () => {
        mount('shell');
        const handle = screen.getByTestId('phone-key-bar-editor-handle-tab');
        expect(handle.style.touchAction).toBe('none');
        pointer(handle, 'pointerdown', 100);
        // Two rows and a bit down: Tab is third while the finger is there, and nothing is kept yet.
        pointer(handle, 'pointermove', 100 + KEY_BAR_EDITOR_ROW_PX * 2 + 10);
        expect(rows().slice(0, 4)).toEqual(['shift', 'alt', 'tab', 'pipe']);
        expect(previewMiddle().slice(0, 3)).toEqual(['shift', 'alt', 'tab']);
        expect(screen.getByTestId('phone-key-bar-editor-row-tab').getAttribute('data-dragging')).toBe('true');
        expect(currentKeyBarIds('shell')).toEqual(defaultKeyBarIds('shell'));
        pointer(handle, 'pointerup', 100 + KEY_BAR_EDITOR_ROW_PX * 2 + 10);
        expect(currentKeyBarIds('shell').slice(0, 4)).toEqual(['shift', 'alt', 'tab', 'pipe']);
        expect(screen.getByTestId('phone-key-bar-editor-row-tab').hasAttribute('data-dragging')).toBe(false);
        expect(screen.getByTestId('phone-key-bar-editor-status').textContent).toBe('Tab moved to 3 of 18.');
    });

    it('drags a key up past the top, clamped to first; a cancelled drag keeps nothing', () => {
        mount('shell');
        const handle = screen.getByTestId('phone-key-bar-editor-handle-pipe');
        pointer(handle, 'pointerdown', 300);
        pointer(handle, 'pointermove', 300 - KEY_BAR_EDITOR_ROW_PX * 9);
        expect(rows()[0]).toBe('pipe');
        pointer(handle, 'pointercancel', 300 - KEY_BAR_EDITOR_ROW_PX * 9);
        expect(rows()).toEqual(defaultKeyBarIds('shell'));
        expect(currentKeyBarIds('shell')).toEqual(defaultKeyBarIds('shell'));
        pointer(handle, 'pointerdown', 300);
        pointer(handle, 'pointermove', 300 - KEY_BAR_EDITOR_ROW_PX * 9);
        pointer(handle, 'pointerup', 300 - KEY_BAR_EDITOR_ROW_PX * 9);
        expect(currentKeyBarIds('shell')[0]).toBe('pipe');
    });

    it('resets the set to its default, removing what was kept, and only that set', () => {
        writeKeyBarIds('claude', ['paste']);
        mount('shell');
        fireEvent.click(screen.getByTestId('phone-key-bar-editor-remove-tab'));
        const reset = screen.getByTestId('phone-key-bar-editor-reset');
        expect(reset.hasAttribute('disabled')).toBe(false);
        expect(reset.textContent).toBe('Reset Shell to default');
        fireEvent.click(reset);
        expect(rows()).toEqual(defaultKeyBarIds('shell'));
        expect(currentKeyBarIds('shell')).toEqual(defaultKeyBarIds('shell'));
        expect(currentKeyBarIds('claude')).toEqual(['paste']);
        expect(JSON.parse(localStorage.getItem(KEY_BAR_LAYOUT_KEY) ?? 'null')).toEqual({ sets: { claude: ['paste'] } });
        expect(reset.hasAttribute('disabled')).toBe(true);
    });

    it('switches between the three sets, and an edit lands on the set on screen', () => {
        mount('claude');
        fireEvent.click(screen.getByTestId('phone-key-bar-editor-set-codex'));
        expect(screen.getByTestId('phone-key-bar-editor-set-codex').getAttribute('aria-checked')).toBe('true');
        expect(rows()).toEqual(defaultKeyBarIds('codex'));
        expect(screen.getByTestId('phone-key-bar-editor-preview').getAttribute('data-key-bar-preview')).toBe('codex');
        fireEvent.click(screen.getByTestId('phone-key-bar-editor-add-shift'));
        expect(currentKeyBarIds('codex')).toContain('shift');
        expect(currentKeyBarIds('claude')).toEqual(defaultKeyBarIds('claude'));
        expect(currentKeyBarIds('shell')).toEqual(defaultKeyBarIds('shell'));
    });

    it('keeps what was arranged across a close and an open, which opens at the set asked for again', () => {
        const h = mount('shell');
        fireEvent.click(screen.getByTestId('phone-key-bar-editor-remove-alt'));
        fireEvent.click(screen.getByTestId('phone-key-bar-editor-set-claude'));
        h.rerender(false);
        expect(screen.queryByTestId('phone-key-bar-editor')).toBeNull();
        h.rerender(true);
        expect(screen.getByTestId('phone-key-bar-editor-set-shell').getAttribute('aria-checked')).toBe('true');
        expect(rows()).toEqual(defaultKeyBarIds('shell').filter((id) => id !== 'alt'));
    });

    it('drops a stored key it does not know, and draws what is left', () => {
        localStorage.setItem(KEY_BAR_LAYOUT_KEY, JSON.stringify({ sets: { shell: ['tab', 'a-key-from-the-future', 'enter', 'pipe', 'pipe'] } }));
        mount('shell');
        expect(rows()).toEqual(['tab', 'pipe']);
        expect(previewMiddle()).toEqual(['tab', 'pipe']);
    });

    it('says so when the middle is empty, and the preview is the fixed ends alone', () => {
        writeKeyBarIds('codex', []);
        mount('codex');
        expect(screen.getByTestId('phone-key-bar-editor-empty').textContent).toContain('Add one below');
        expect(preview()).toEqual([...ENDS_LEFT, ...ENDS_RIGHT]);
        expect(screen.getByTestId('phone-key-bar-editor-list-label').textContent).toContain('0');
    });

    it('closes from its close control, through the caller', () => {
        const h = mount('shell');
        fireEvent.click(within(screen.getByTestId('phone-key-bar-editor-panel')).getByTestId('phone-key-bar-editor-close'));
        expect(h.onClose).toHaveBeenCalledTimes(1);
    });
});
