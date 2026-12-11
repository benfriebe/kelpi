import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PANES_BUTTON_WIDTH_PX, PILL_GROUP_LINE_PX, PILL_NAME_LINE_PX, PhoneSessionToolbar, type PhoneWorkspaceFlip } from './PhoneSessionToolbar';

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
    it('shows the group on a small line of its own above the workspace, each line truncating on its own (device round 3)', () => {
        setup();
        const lines = screen.getByTestId('phone-switcher-pill-lines');
        expect(lines.getAttribute('data-lines')).toBe('2');
        const group = screen.getByTestId('phone-switcher-pill-group');
        const title = screen.getByTestId('phone-switcher-pill-title');
        // The group in words with its colour beside it, above the name; no "›" between them now
        // that they are two lines (the label still reads the path).
        expect(group.textContent).toBe('paddock');
        expect(title.textContent).toBe('web: map page');
        expect(screen.getByTestId('phone-switcher-pill-color')).toBeTruthy();
        expect(group.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(group.className).toContain('text-[11.5px]');
        expect(group.style.lineHeight).toBe(`${String(PILL_GROUP_LINE_PX)}px`);
        expect(title.style.lineHeight).toBe(`${String(PILL_NAME_LINE_PX)}px`);
        // Neither line gives way to the other: each is its own block and truncates alone.
        for (const line of [group, title]) {
            expect(line.className).toContain('truncate');
            expect(line.className).toContain('min-w-0');
        }
        expect(lines.className).toContain('flex-col');
        // Both lines fit the pill's 44 px (less its border) with room above and below.
        expect(PILL_GROUP_LINE_PX + PILL_NAME_LINE_PX).toBeLessThanOrEqual(44 - 2 - 8);
        expect(pill().className).toContain('h-[44px]');
        expect(pill().getAttribute('aria-label')).toBe('paddock › web: map page. Switch workspace; swipe sideways for the previous or next');
    });

    it('shows a workspace with no group by its name alone, centred', () => {
        render(
            <PhoneSessionToolbar
                backTo="Inbox"
                onBack={() => undefined}
                workspaceLabel="notes"
                group={null}
                paneID="p1"
                switcherOpen={false}
                onSwitcher={() => undefined}
                flip={null}
                onFlip={() => undefined}
                nextCount={0}
                onNext={() => undefined}
                vibrate={null}
                reducedMotion={false}
            />
        );
        const lines = screen.getByTestId('phone-switcher-pill-lines');
        expect(lines.getAttribute('data-lines')).toBe('1');
        expect(lines.className).toContain('justify-center');
        expect(screen.queryByTestId('phone-switcher-pill-group')).toBeNull();
        expect(screen.queryByTestId('phone-switcher-pill-color')).toBeNull();
        expect(screen.getByTestId('phone-switcher-pill-title').textContent).toBe('notes');
        expect(pill().getAttribute('aria-label')).toBe('notes. Switch workspace; swipe sideways for the previous or next');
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

    it('ignores a swipe that starts at the screen’s edge, the system’s back gesture', () => {
        const { onFlip } = setup();
        fireEvent.touchStart(pill(), { touches: [{ clientX: 10, clientY: 800 }] });
        fireEvent.touchMove(pill(), { touches: [{ clientX: 90, clientY: 800 }] });
        fireEvent.touchEnd(pill(), { changedTouches: [{ clientX: 120, clientY: 800 }] });
        expect(onFlip).not.toHaveBeenCalled();
        expect(screen.queryByTestId('phone-pill-overlay')).toBeNull();
    });
});

describe('the Panes button (the Panes design, 2026-12-11)', () => {
    function withPanes(
        panes: { readonly count: number; readonly needsYou: number; readonly open: boolean },
        popover: ((caretX: number | null) => ReactNode) | null = null
    ): { readonly onToggle: ReturnType<typeof vi.fn> } {
        const onToggle = vi.fn();
        render(
            <PhoneSessionToolbar
                backTo="Inbox"
                onBack={() => undefined}
                workspaceLabel="web: map page"
                group={null}
                paneID="p1"
                switcherOpen={false}
                onSwitcher={() => undefined}
                flip={null}
                onFlip={() => undefined}
                panes={{ workspaceName: 'web: map page', ...panes, onToggle }}
                panesPopover={popover}
                nextCount={0}
                onNext={() => undefined}
                vibrate={null}
                reducedMotion={false}
            />
        );
        return { onToggle };
    }
    const button = (): HTMLElement => screen.getByTestId('phone-panes-button');

    it('sits between the pill and Next, 52 by 44, with the workspace’s pane count', () => {
        withPanes({ count: 1, needsYou: 0, open: false });
        const order = Array.from(screen.getByTestId('phone-session-toolbar').querySelectorAll('button')).map((element) => element.getAttribute('data-testid'));
        expect(order).toEqual(['phone-back', 'phone-switcher-pill', 'phone-panes-button', 'phone-next']);
        // One pane is still a button: the popover is where + Agent and Layout live.
        expect(screen.getByTestId('phone-panes-button-count').textContent).toBe('1');
        expect(button().style.width).toBe(`${String(PANES_BUTTON_WIDTH_PX)}px`);
        expect(button().className).toContain('h-[44px]');
        expect(button().className).toContain('shrink-0');
        expect(button().querySelector('svg[data-glyph="panes"]')).toBeTruthy();
        expect(button().getAttribute('aria-label')).toBe('Panes in web: map page, 1');
        expect(button().getAttribute('aria-haspopup')).toBe('dialog');
        expect(button().getAttribute('aria-expanded')).toBe('false');
        expect(screen.queryByTestId('phone-panes-button-dot')).toBeNull();
        // The pill takes the rest of the row and gives way first.
        expect(pill().className).toContain('flex-1');
        expect(pill().className).toContain('min-w-0');
    });

    it('carries the needs-you dot, and says how many in its label', () => {
        withPanes({ count: 5, needsYou: 2, open: false });
        expect(button().getAttribute('data-needs-you')).toBe('true');
        expect(screen.getByTestId('phone-panes-button-dot')).toBeTruthy();
        expect(button().getAttribute('aria-label')).toBe('Panes in web: map page, 5, 2 need you');
    });

    it('toggles, and draws the popover with the button’s centre for its caret while open', () => {
        const popover = vi.fn((caretX: number | null) => <div data-testid="stub-popover" data-caret={caretX ?? 'none'} />);
        const { onToggle } = withPanes({ count: 3, needsYou: 0, open: true }, popover);
        expect(button().getAttribute('aria-expanded')).toBe('true');
        expect(screen.getByTestId('stub-popover')).toBeTruthy();
        // jsdom lays nothing out, so the centre reads 0 there; on a device it is the button's.
        expect(popover).toHaveBeenLastCalledWith(0);
        fireEvent.click(button());
        expect(onToggle).toHaveBeenCalledTimes(1);
    });

    it('draws no popover when none is given', () => {
        withPanes({ count: 3, needsYou: 0, open: false });
        expect(screen.queryByTestId('stub-popover')).toBeNull();
    });
});
