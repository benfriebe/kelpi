import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PhoneSessionToolbar, type PhoneWorkspaceFlip } from './PhoneSessionToolbar';

const FLIP: PhoneWorkspaceFlip = {
    position: 2,
    count: 3,
    previous: { workspaceID: 'w1', name: 'api: grazing days', group: 'paddock', position: 1, kind: 'question', word: 'needs you' },
    next: null
};

function setup(options: { readonly reducedMotion?: boolean; readonly vibrate?: ((ms: number) => void) | null } = {}): { readonly onFlip: ReturnType<typeof vi.fn> } {
    const onFlip = vi.fn();
    render(
        <PhoneSessionToolbar
            backTo="Inbox"
            onBack={() => undefined}
            workspaceLabel="web: map page"
            group={{ name: 'paddock', color: '#3a3' }}
            paneID="p1"
            switcherOpen={false}
            onSwitcher={() => undefined}
            flip={FLIP}
            onFlip={onFlip}
            nextCount={0}
            onNext={() => undefined}
            vibrate={options.vibrate ?? null}
            reducedMotion={options.reducedMotion ?? false}
            overlayMs={1000}
        />
    );
    return { onFlip };
}

const pill = (): HTMLElement => screen.getByTestId('phone-switcher-pill');
const slid = (): string => (pill().firstElementChild as HTMLElement).style.transform;

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the pill (device round 1)', () => {
    it('shows the group dimmed before the workspace, the group giving way first', () => {
        setup();
        expect(screen.getByTestId('phone-switcher-pill-group').textContent).toBe('paddock ›');
        expect(screen.getByTestId('phone-switcher-pill-title').textContent).toBe('web: map page');
        // Only the group shrinks; the name keeps its width until it alone is wider than the pill.
        expect(screen.getByTestId('phone-switcher-pill-group').style.flex).toBe('0 1 auto');
        expect(screen.getByTestId('phone-switcher-pill-title').style.flex).toBe('0 0 auto');
    });

    it('slides with the finger, flips on release, ticks once, and hides the overlay a second later', () => {
        vi.useFakeTimers();
        const vibrate = vi.fn();
        const { onFlip } = setup({ vibrate });
        fireEvent.touchStart(pill(), { touches: [{ clientX: 100, clientY: 800 }] });
        fireEvent.touchMove(pill(), { touches: [{ clientX: 160, clientY: 801 }] });
        expect(slid()).toBe('translateX(30px)');
        expect(screen.getByTestId('phone-pill-overlay-title').textContent).toContain('api: grazing days');
        expect(screen.getByTestId('phone-pill-overlay-detail').textContent).toContain('1 of 3');
        fireEvent.touchEnd(pill(), { changedTouches: [{ clientX: 180, clientY: 802 }] });
        expect(onFlip).toHaveBeenCalledWith('w1');
        expect(vibrate).toHaveBeenCalledWith(8);
        expect(screen.getByTestId('phone-pill-announce').textContent).toBe('paddock › api: grazing days, 1 of 3, needs you');
        act(() => {
            vi.advanceTimersByTime(1000);
        });
        expect(screen.queryByTestId('phone-pill-overlay')).toBeNull();
    });

    it('does not wrap at the end: it says Last and flips nowhere', () => {
        const vibrate = vi.fn();
        const { onFlip } = setup({ vibrate });
        fireEvent.touchStart(pill(), { touches: [{ clientX: 300, clientY: 800 }] });
        fireEvent.touchEnd(pill(), { changedTouches: [{ clientX: 200, clientY: 800 }] });
        expect(onFlip).not.toHaveBeenCalled();
        expect(vibrate).not.toHaveBeenCalled();
        expect(screen.getByTestId('phone-pill-overlay-title').textContent).toBe('Last');
    });

    it('under reduced motion shows the overlay and never slides', () => {
        setup({ reducedMotion: true });
        fireEvent.touchStart(pill(), { touches: [{ clientX: 100, clientY: 800 }] });
        fireEvent.touchMove(pill(), { touches: [{ clientX: 170, clientY: 800 }] });
        expect(slid()).toBe('');
        expect(screen.getByTestId('phone-pill-overlay')).toBeTruthy();
    });

    it('leaves a mostly vertical drag alone', () => {
        const { onFlip } = setup();
        fireEvent.touchStart(pill(), { touches: [{ clientX: 100, clientY: 800 }] });
        fireEvent.touchMove(pill(), { touches: [{ clientX: 130, clientY: 740 }] });
        fireEvent.touchEnd(pill(), { changedTouches: [{ clientX: 150, clientY: 700 }] });
        expect(onFlip).not.toHaveBeenCalled();
        expect(screen.queryByTestId('phone-pill-overlay')).toBeNull();
    });
});
