import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PhoneSessionHeader, type PhonePaneStep } from './PhoneSessionHeader';

/** The second of three panes: Codex before it in this tab, a terminal after it in "logs". */
const STEP: PhonePaneStep = {
    position: 2,
    count: 3,
    previous: { paneID: 'p1', tabID: null, tab: 'main', name: 'Codex', position: 1, kind: 'question', word: 'needs you' },
    next: { paneID: 'p3', tabID: 't2', tab: 'logs', name: 'Terminal', position: 3, kind: 'idle', word: 'idle 4m' }
};

function setup(
    options: { readonly step?: PhonePaneStep | null; readonly reducedMotion?: boolean; readonly vibrate?: ((ms: number) => void) | null; readonly places?: boolean } = {}
): { readonly onStep: ReturnType<typeof vi.fn>; readonly onMenu: ReturnType<typeof vi.fn>; readonly onPlace: ReturnType<typeof vi.fn> } {
    const onStep = vi.fn();
    const onMenu = vi.fn();
    const onPlace = vi.fn();
    render(
        <PhoneSessionHeader
            glyph="terminal"
            title="Claude · Tidy the fixtures"
            status="working"
            waitingKey={null}
            startedAt={null}
            menuOpen={false}
            onMenu={onMenu}
            places={options.places === true ? { current: 'chat', onChange: onPlace } : undefined}
            step={options.step === undefined ? STEP : options.step}
            onStep={onStep}
            vibrate={options.vibrate ?? null}
            reducedMotion={options.reducedMotion ?? false}
            overlayMs={1000}
        />
    );
    return { onStep, onMenu, onPlace };
}

const row = (): HTMLElement => screen.getByTestId('phone-header-row');
const slid = (): string => screen.getByTestId('phone-header-lines').style.transform;

function swipe(from: number, to: number, y = 30): void {
    fireEvent.touchStart(row(), { touches: [{ clientX: from, clientY: y }] });
    fireEvent.touchMove(row(), { touches: [{ clientX: (from + to) / 2, clientY: y }] });
    fireEvent.touchEnd(row(), { changedTouches: [{ clientX: to, clientY: y }] });
}

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the header’s swipe between panes (the Panes design, 2026-12-11)', () => {
    it('slides the name with the finger, steps on release, ticks once, and hides the overlay a second later', () => {
        vi.useFakeTimers();
        const vibrate = vi.fn();
        const { onStep } = setup({ vibrate });
        fireEvent.touchStart(row(), { touches: [{ clientX: 300, clientY: 30 }] });
        fireEvent.touchMove(row(), { touches: [{ clientX: 240, clientY: 31 }] });
        expect(slid()).toBe('translateX(-30px)');
        expect(row().getAttribute('data-swiping')).toBe('true');
        // While the finger moves: the pane it would land on, its tab, its place and its state.
        expect(screen.getByTestId('phone-header-overlay').getAttribute('data-overlay-kind')).toBe('target');
        expect(screen.getByTestId('phone-header-overlay-title').textContent).toBe('logs ›Terminal');
        expect(screen.getByTestId('phone-header-overlay-detail').textContent).toBe('3 of 3idle 4m');
        fireEvent.touchEnd(row(), { changedTouches: [{ clientX: 200, clientY: 32 }] });
        expect(onStep).toHaveBeenCalledWith(STEP.next);
        expect(vibrate).toHaveBeenCalledWith(8);
        expect(slid()).toBe('');
        expect(screen.getByTestId('phone-header-announce').textContent).toBe('logs › Terminal, 3 of 3, idle 4m');
        act(() => {
            vi.advanceTimersByTime(1000);
        });
        expect(screen.queryByTestId('phone-header-overlay')).toBeNull();
    });

    it('steps back with a swipe to the right, and says what the pane needs', () => {
        const { onStep } = setup();
        swipe(100, 180);
        expect(onStep).toHaveBeenCalledWith(STEP.previous);
        expect(screen.getByTestId('phone-header-announce').textContent).toBe('main › Codex, 1 of 3, needs you');
    });

    it('does not wrap at an end: it says First, bumps and steps nowhere', () => {
        const vibrate = vi.fn();
        const { onStep } = setup({ vibrate, step: { ...STEP, position: 1, previous: null } });
        swipe(100, 200);
        expect(onStep).not.toHaveBeenCalled();
        expect(vibrate).not.toHaveBeenCalled();
        expect(screen.getByTestId('phone-header-overlay').getAttribute('data-overlay-kind')).toBe('end');
        expect(screen.getByTestId('phone-header-overlay-title').textContent).toBe('First');
        expect(screen.getByTestId('phone-header-overlay').textContent).toContain('This is the first pane');
        expect(screen.getByTestId('phone-header-announce').textContent).toBe('First: no more panes this way');
        expect(screen.getByTestId('phone-header-lines').style.animation).toContain('kelpi-pill-bump-right');
    });

    it('never counts a swipe as a tap on ⋯ or the place toggle, but a tap after it still is one', () => {
        const { onStep, onMenu, onPlace } = setup({ places: true });
        // The finger lifts over ⋯: the click it becomes is swallowed on the way down.
        fireEvent.touchStart(row(), { touches: [{ clientX: 300, clientY: 30 }] });
        fireEvent.touchMove(row(), { touches: [{ clientX: 250, clientY: 30 }] });
        fireEvent.touchEnd(row(), { changedTouches: [{ clientX: 200, clientY: 30 }] });
        fireEvent.click(screen.getByTestId('phone-more'));
        expect(onStep).toHaveBeenCalledTimes(1);
        expect(onMenu).not.toHaveBeenCalled();
        // A tap is a touch that does not travel: it starts afresh and reaches its button.
        fireEvent.touchStart(screen.getByTestId('phone-more'), { touches: [{ clientX: 360, clientY: 30 }] });
        fireEvent.touchEnd(screen.getByTestId('phone-more'), { changedTouches: [{ clientX: 360, clientY: 30 }] });
        fireEvent.click(screen.getByTestId('phone-more'));
        expect(onMenu).toHaveBeenCalledTimes(1);
        // The same for the place toggle.
        swipe(300, 200);
        fireEvent.click(screen.getByTestId('phone-place-terminal'));
        expect(onPlace).not.toHaveBeenCalled();
        expect(onStep).toHaveBeenCalledTimes(2);
    });

    it('ignores a swipe that starts at either edge of the screen, the system’s back and forward', () => {
        const { onStep } = setup();
        swipe(10, 120);
        swipe(window.innerWidth - 8, window.innerWidth - 120);
        expect(onStep).not.toHaveBeenCalled();
        expect(screen.queryByTestId('phone-header-overlay')).toBeNull();
    });

    it('leaves a short or mostly vertical drag alone', () => {
        const { onStep } = setup();
        swipe(300, 270);
        fireEvent.touchStart(row(), { touches: [{ clientX: 300, clientY: 30 }] });
        fireEvent.touchMove(row(), { touches: [{ clientX: 270, clientY: 90 }] });
        fireEvent.touchEnd(row(), { changedTouches: [{ clientX: 250, clientY: 120 }] });
        expect(onStep).not.toHaveBeenCalled();
        expect(screen.queryByTestId('phone-header-overlay')).toBeNull();
    });

    it('under reduced motion shows the overlay and never slides', () => {
        setup({ reducedMotion: true });
        fireEvent.touchStart(row(), { touches: [{ clientX: 300, clientY: 30 }] });
        fireEvent.touchMove(row(), { touches: [{ clientX: 220, clientY: 30 }] });
        expect(slid()).toBe('');
        expect(screen.getByTestId('phone-header-overlay')).toBeTruthy();
    });

    it('does nothing without a step: one pane, or the layout grid', () => {
        const { onStep } = setup({ step: null });
        swipe(300, 200);
        expect(onStep).not.toHaveBeenCalled();
        expect(screen.queryByTestId('phone-header-overlay')).toBeNull();
    });

    it('leaves the name out of the overlay’s tab line when the workspace has one tab', () => {
        setup({ step: { ...STEP, next: { paneID: 'p3', tabID: null, tab: null, name: 'Terminal', position: 3, kind: 'idle', word: 'idle 4m' } } });
        fireEvent.touchStart(row(), { touches: [{ clientX: 300, clientY: 30 }] });
        fireEvent.touchMove(row(), { touches: [{ clientX: 240, clientY: 30 }] });
        expect(screen.getByTestId('phone-header-overlay-title').textContent).toBe('Terminal');
    });
});
