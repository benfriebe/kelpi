/**
 * ⌨ from Chat on iOS (T8): the tap focuses a hidden field of the shell's own, which raises the
 * keyboard, and the field hands the caret to the engine's input as soon as the pane's renderer
 * registers, with anything typed meanwhile following as a paste.
 */

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerTerminalPane, type TerminalPaneHandle } from '../../terminal/pane-registry';
import { KeyboardProxyField, useKeyboardProxy, type KeyboardProxy } from './keyboard-proxy';

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

function Harness(props: { readonly onProxy: (proxy: KeyboardProxy) => void; readonly waitMs?: number }) {
    const proxy = useKeyboardProxy(props.waitMs);
    props.onProxy(proxy);
    return <KeyboardProxyField proxy={proxy} />;
}

/** A pane's handle over a root holding an engine textarea, as a live renderer's is. */
function engine(): { readonly root: HTMLElement; readonly textarea: HTMLTextAreaElement; readonly handle: TerminalPaneHandle; readonly pasted: string[] } {
    const root = document.createElement('div');
    const textarea = document.createElement('textarea');
    root.appendChild(textarea);
    document.body.appendChild(root);
    const pasted: string[] = [];
    const handle = {
        selection: () => '',
        write: () => undefined,
        root: () => root,
        dispatchKey: () => true,
        pasteText: (text: string) => {
            pasted.push(text);
            return true;
        },
        showKeyboard: () => textarea.focus(),
        hideKeyboard: () => textarea.blur(),
        cellHeight: () => 16,
        focusedOnScreen: () => true
    } as TerminalPaneHandle;
    return { root, textarea, handle, pasted };
}

describe('the keyboard proxy', () => {
    it('goes straight to the engine when it is there', () => {
        let proxy: KeyboardProxy | null = null;
        render(<Harness onProxy={(value) => (proxy = value)} />);
        const pane = engine();
        const off = registerTerminalPane('p-ready', pane.handle);
        expect((proxy as unknown as KeyboardProxy).raise('p-ready')).toBe(true);
        expect(document.activeElement).toBe(pane.textarea);
        off();
        pane.root.remove();
    });

    it('takes the caret inside the tap with no engine, and hands it over when the renderer registers, typed keys following', () => {
        let proxy: KeyboardProxy | null = null;
        const view = render(<Harness onProxy={(value) => (proxy = value)} />);
        const field = view.getByTestId('phone-keyboard-proxy') as HTMLTextAreaElement;
        expect((proxy as unknown as KeyboardProxy).raise('p-late')).toBe(false);
        // Inside the tap: a text field of the page's own has the caret, so iOS raises the keyboard.
        expect(document.activeElement).toBe(field);
        field.value = 'ls';
        const pane = engine();
        let off: () => void = () => undefined;
        act(() => {
            off = registerTerminalPane('p-late', pane.handle);
        });
        expect(document.activeElement).toBe(pane.textarea);
        expect(pane.pasted).toEqual(['ls']);
        expect(field.value).toBe('');
        off();
        pane.root.remove();
    });

    it('lets go when no engine comes, and when raw keys end first', () => {
        vi.useFakeTimers();
        let proxy: KeyboardProxy | null = null;
        const view = render(<Harness onProxy={(value) => (proxy = value)} waitMs={1000} />);
        const field = view.getByTestId('phone-keyboard-proxy');
        (proxy as unknown as KeyboardProxy).raise('p-never');
        expect(document.activeElement).toBe(field);
        act(() => {
            vi.advanceTimersByTime(1200);
        });
        expect(document.activeElement).not.toBe(field);
        (proxy as unknown as KeyboardProxy).raise('p-never');
        expect(document.activeElement).toBe(field);
        (proxy as unknown as KeyboardProxy).cancel();
        expect(document.activeElement).not.toBe(field);
    });
});
