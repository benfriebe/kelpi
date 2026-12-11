/**
 * The kit's contracts: a sheet that closes every way a person closes one (Close, the scrim,
 * Escape, a drag down) and grows when dragged up; rows and icon buttons at the thumb floor; and the
 * status vocabulary, where a wait is named from what its screen asks.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PhonePromptEntry } from '../prompt-capture';
import { IconButton, Row, Sheet, StatusGlyph, paneStatusKind, statusWords } from './index';

afterEach(() => {
    cleanup();
});

function prompt(choices: readonly { readonly hint: string; readonly submit: boolean }[], state: PhonePromptEntry['state'] = 'ready'): PhonePromptEntry {
    return {
        state,
        prompt: { question: 'Proceed?', choices: choices.map((choice) => ({ label: choice.hint, hint: choice.hint, keys: choice.hint, submit: choice.submit })) },
        revision: 1,
        sending: false,
        notice: null
    };
}

describe('Sheet', () => {
    it('draws a grabber and a close control, opens at its detent, and closes on Close, the scrim and Escape', () => {
        const onClose = vi.fn();
        render(
            <Sheet open label="Switch" testID="kit-sheet" detent="medium" onClose={onClose} header={<span>Title</span>}>
                <p>body</p>
            </Sheet>
        );
        expect(screen.getByTestId('kit-sheet-grabber')).toBeTruthy();
        expect(screen.getByTestId('kit-sheet').getAttribute('data-phone-sheet-detent')).toBe('medium');
        expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Switch');
        fireEvent.click(screen.getByTestId('kit-sheet-close'));
        fireEvent.click(screen.getByTestId('kit-sheet-scrim'));
        fireEvent.keyDown(screen.getByTestId('kit-sheet-panel'), { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(3);
    });

    it('closes on a long drag down its handle, grows to large on a drag up, and leaves a short drag alone', () => {
        const onClose = vi.fn();
        render(
            <Sheet open label="Switch" testID="kit-sheet" detent="medium" onClose={onClose}>
                <p>body</p>
            </Sheet>
        );
        const handle = screen.getByTestId('kit-sheet-handle');
        // jsdom has no PointerEvent, so a pointer is a MouseEvent of the pointer's type, which
        // carries the coordinates, with the pointer's id added.
        const pointer = (type: string, clientY: number): void => {
            const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY, button: 0 });
            Object.defineProperty(event, 'pointerId', { value: 1 });
            fireEvent(handle, event);
        };
        const drag = (from: number, to: number): void => {
            act(() => {
                pointer('pointerdown', from);
                pointer('pointermove', to);
                pointer('pointerup', to);
            });
        };
        drag(400, 380);
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByTestId('kit-sheet').getAttribute('data-phone-sheet-detent')).toBe('medium');
        drag(400, 300);
        expect(screen.getByTestId('kit-sheet').getAttribute('data-phone-sheet-detent')).toBe('large');
        drag(300, 700);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('renders nothing while closed', () => {
        render(
            <Sheet open={false} label="Switch" testID="kit-sheet" onClose={vi.fn()}>
                <p>body</p>
            </Sheet>
        );
        expect(screen.queryByTestId('kit-sheet')).toBeNull();
    });
});

describe('Row and IconButton', () => {
    it('makes the whole row one button, and a long press its own gesture that does not also tap', () => {
        vi.useFakeTimers();
        try {
            const onClick = vi.fn();
            const onLongPress = vi.fn();
            render(<Row testID="row" title="api" subtitle="main" onClick={onClick} onLongPress={onLongPress} />);
            const row = screen.getByTestId('row');
            fireEvent.click(row);
            expect(onClick).toHaveBeenCalledTimes(1);
            fireEvent.pointerDown(row, { button: 0, clientX: 10, clientY: 10 });
            act(() => {
                vi.advanceTimersByTime(1_000);
            });
            fireEvent.pointerUp(row);
            fireEvent.click(row);
            expect(onLongPress).toHaveBeenCalledTimes(1);
            expect(onClick).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the lift of a long press off what the press opened under the finger, and only that click', () => {
        // What Chromium does when a hold raises no contextmenu, and iOS with the callout off: the
        // lift's click lands on whatever the hold opened there (a sheet's scrim, which closes it).
        vi.useFakeTimers();
        try {
            const onScrim = vi.fn();
            const onClick = vi.fn();
            function Opened(): ReactElement {
                const [open, setOpen] = useState(false);
                return (
                    <>
                        <Row testID="row" title="api" onClick={onClick} onLongPress={() => setOpen(true)} />
                        {open ? <div data-testid="scrim" onClick={onScrim} /> : null}
                    </>
                );
            }
            render(<Opened />);
            const row = screen.getByTestId('row');
            fireEvent.pointerDown(row, { button: 0, clientX: 10, clientY: 10 });
            act(() => {
                vi.advanceTimersByTime(600);
            });
            fireEvent.pointerUp(row);
            fireEvent.click(screen.getByTestId('scrim'));
            expect(onScrim).not.toHaveBeenCalled();
            // Once: the next click on what it opened is the person's.
            fireEvent.click(screen.getByTestId('scrim'));
            expect(onScrim).toHaveBeenCalledTimes(1);
            expect(onClick).not.toHaveBeenCalled();

            // A click that comes long after the lift is the person's too.
            fireEvent.pointerDown(row, { button: 0, clientX: 10, clientY: 10 });
            act(() => {
                vi.advanceTimersByTime(600);
            });
            fireEvent.pointerUp(row);
            act(() => {
                vi.advanceTimersByTime(1_000);
            });
            fireEvent.click(screen.getByTestId('scrim'));
            expect(onScrim).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it('never draws an icon button under the thumb floor, and labels it', () => {
        render(
            <IconButton testID="ib" label="Settings" size={20} onClick={vi.fn()}>
                <span />
            </IconButton>
        );
        const button = screen.getByTestId('ib');
        expect(button.getAttribute('aria-label')).toBe('Settings');
        expect(button.style.width).toBe('44px');
        expect(button.style.height).toBe('44px');
    });
});

describe('the status vocabulary', () => {
    it('names a wait from what its screen asks', () => {
        const agent = { status: 'waitingForInput' as const, agentKind: 'claude' };
        expect(paneStatusKind(agent, prompt([{ hint: '1', submit: false }, { hint: '2', submit: false }]))).toBe('permission');
        expect(paneStatusKind(agent, prompt([{ hint: 'y', submit: true }, { hint: 'n', submit: true }]))).toBe('question');
        expect(paneStatusKind(agent, prompt([]))).toBe('finished');
        // Not read yet: a question until it has been.
        expect(paneStatusKind(agent, undefined)).toBe('question');
        expect(paneStatusKind(agent, prompt([], 'reading'))).toBe('question');
        // A muted workspace raises nothing.
        expect(paneStatusKind(agent, prompt([{ hint: '1', submit: false }]), true)).toBe('finished');
        expect(paneStatusKind({ status: 'running', agentKind: 'claude' }, undefined)).toBe('working');
        expect(paneStatusKind({ status: 'idle', agentKind: null }, undefined)).toBe('idle');
    });

    it('says the status in words, with how long when there is a how long', () => {
        expect(statusWords('permission', '4m')).toBe('needs permission · 4m');
        expect(statusWords('working', '2m')).toBe('working · 2m');
        expect(statusWords('finished', '9m')).toBe('finished · your turn');
        expect(statusWords('idle', '1h')).toBe('idle');
        expect(statusWords('question', null)).toBe('needs an answer');
    });

    it('draws one glyph per kind, announced by its word', () => {
        render(<StatusGlyph kind="permission" testID="glyph" />);
        const glyph = screen.getByTestId('glyph');
        expect(glyph.getAttribute('aria-label')).toBe('needs permission');
        expect(glyph.querySelector('svg')?.getAttribute('data-glyph')).toBe('shield');
    });
});
