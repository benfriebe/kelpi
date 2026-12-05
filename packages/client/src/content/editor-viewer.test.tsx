/**
 * What the phone's file viewer asks of the built-in editor (phone Chat T6 polish): opening at a
 * line (`revealLine`) and drawing its own find bar (`renderFindBar`), opened in the same commit as
 * the find token's bump, so a bump inside a tap (`flushSync`) has its field focused before the
 * tap's handler returns. Without either prop the editor is the desktop's, as before.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EDITOR_LINE_PX, EDITOR_PADDING, PlainTextEditor, REVEAL_CONTEXT_LINES, type EditorFindBar } from './PlainTextEditor';

const PANE = 'DDDDDDDD-0000-4000-8000-0000000000E7';
const TEXT = Array.from({ length: 120 }, (_unused, index) => `line ${String(index + 1)}${index % 10 === 4 ? ' graze' : ''}`).join('\n');

let restore: (() => void) | null = null;
beforeEach(() => {
    // jsdom lays nothing out: give the field a box, as a phone's screen would.
    const height = vi.spyOn(HTMLTextAreaElement.prototype, 'clientHeight', 'get').mockReturnValue(320);
    const width = vi.spyOn(HTMLTextAreaElement.prototype, 'clientWidth', 'get').mockReturnValue(360);
    restore = () => {
        height.mockRestore();
        width.mockRestore();
    };
});
afterEach(() => {
    cleanup();
    restore?.();
});

function editor(props: Partial<Parameters<typeof PlainTextEditor>[0]> = {}) {
    return <PlainTextEditor paneID={PANE} ariaLabel="The text of rotation.js" value={TEXT} onChange={() => undefined} readOnly showGutter wrap="off" {...props} />;
}

describe('revealLine', () => {
    it('opens at the line, three whole lines of context above it, and marks its number', () => {
        render(editor({ revealLine: 40 }));
        const area = screen.getByLabelText('The text of rotation.js') as HTMLTextAreaElement;
        // Unwrapped, line 37 (three above 40) is the first row on screen.
        expect(area.scrollTop).toBe(EDITOR_PADDING + (40 - 1 - REVEAL_CONTEXT_LINES) * EDITOR_LINE_PX);
        const marked = screen.getByTestId(`content-gutter-${PANE}`).querySelector('[data-marked="true"]');
        expect(marked?.textContent).toBe('40');
    });

    it('opens once: a reader who scrolled away keeps their place when the text changes', () => {
        const view = render(editor({ revealLine: 40 }));
        const area = screen.getByLabelText('The text of rotation.js') as HTMLTextAreaElement;
        area.scrollTop = 0;
        view.rerender(editor({ revealLine: 40, value: `${TEXT}\nline 121` }));
        expect(area.scrollTop).toBe(0);
    });

    it('clamps a line past the end to the last, and the top stays the top', () => {
        render(editor({ revealLine: 2 }));
        expect((screen.getByLabelText('The text of rotation.js') as HTMLTextAreaElement).scrollTop).toBe(0);
        cleanup();
        render(editor({ revealLine: 9999 }));
        const marked = screen.getByTestId(`content-gutter-${PANE}`).querySelector('[data-marked="true"]');
        expect(marked?.textContent).toBe('120');
    });

    it('is not there on a desktop editor, which opens where it always has', () => {
        render(editor());
        expect((screen.getByLabelText('The text of rotation.js') as HTMLTextAreaElement).scrollTop).toBe(0);
        expect(screen.getByTestId(`content-gutter-${PANE}`).querySelector('[data-marked]')).toBeNull();
    });
});

/** A bar like the phone's: a field that takes the caret on mount, and the counts. */
function TestBar(props: { readonly bar: EditorFindBar }) {
    const { bar } = props;
    return (
        <div data-testid="test-find-bar" data-total={bar.total} data-selected={bar.selected ?? ''}>
            <input data-testid="test-find-field" autoFocus value={bar.needle} onChange={(event) => bar.onNeedleChange(event.target.value)} />
            <button type="button" data-testid="test-find-next" onClick={bar.onNext} />
            <button type="button" data-testid="test-find-done" onClick={bar.onClose} />
        </div>
    );
}

describe('renderFindBar', () => {
    it("draws the surface's bar instead of the pane's overlay, in the same commit as the bump", () => {
        let token = 0;
        const renderFindBar = (bar: EditorFindBar) => <TestBar key={bar.seq} bar={bar} />;
        const draw = () => editor({ findToken: token, renderFindBar });
        const view = render(draw());
        expect(screen.queryByTestId('test-find-bar')).toBeNull();
        // Inside a tap the viewer bumps the token in `flushSync`: the bar is there when it returns.
        token = 1;
        flushSync(() => view.rerender(draw()));
        expect(screen.getByTestId('test-find-bar')).toBeTruthy();
        expect(screen.queryByTestId(`content-find-${PANE}`)).toBeNull();
    });

    it('drives the same find: the matches, the step, and the close', () => {
        let token = 0;
        const renderFindBar = (bar: EditorFindBar) => <TestBar key={bar.seq} bar={bar} />;
        const draw = () => editor({ findToken: token, renderFindBar });
        const view = render(draw());
        token = 1;
        act(() => view.rerender(draw()));
        fireEvent.change(screen.getByTestId('test-find-field'), { target: { value: 'graze' } });
        const bar = screen.getByTestId('test-find-bar');
        expect(bar.getAttribute('data-total')).toBe('12');
        expect(bar.getAttribute('data-selected')).toBe('0');
        fireEvent.click(screen.getByTestId('test-find-next'));
        expect(screen.getByTestId('test-find-bar').getAttribute('data-selected')).toBe('1');
        const area = screen.getByLabelText('The text of rotation.js') as HTMLTextAreaElement;
        expect(area.value.slice(area.selectionStart, area.selectionEnd)).toBe('graze');
        fireEvent.click(screen.getByTestId('test-find-done'));
        expect(screen.queryByTestId('test-find-bar')).toBeNull();
    });
});
