/**
 * A sideways swipe that steps to a neighbour, and the overlay that says where it lands. Two
 * controls use it, with one set of rules so they feel the same under the thumb:
 *
 *   the toolbar's pill   steps between WORKSPACES on the host, in sidebar order (device round 1)
 *   the session header   steps between PANES in the workspace, tab by tab (the Panes button's
 *                        design, "G with the swipe header", 2026-12-11)
 *
 * The rules, which were the pill's and are now both:
 *
 *   - a swipe is at least {@link SIDE_SWIPE_MIN_PX} sideways and mostly sideways (1.5 times its
 *     vertical travel), decided on RELEASE, so a tap stays a tap;
 *   - while the finger moves (past {@link SIDE_SWIPE_START_PX}) and for {@link SIDE_SWIPE_OVERLAY_MS}
 *     after, an overlay says where it would land ("paddock › web: map page", "3 of 7", what it is
 *     doing), and once the finger lifts a polite live region reads the same words;
 *   - left is the next, right the previous; at either end nothing wraps: the contents bump the
 *     way the finger went and the overlay says First or Last;
 *   - Android ticks `navigator.vibrate(8)` on a step (feature-checked; iOS has none);
 *   - under reduced motion nothing slides or bumps; the overlay still shows;
 *   - never from the screen's edges ({@link SIDE_SWIPE_EDGE_PX}): a finger that lands there is the
 *     system's back gesture (`nav-history.ts`), and racing the OS for it loses;
 *   - a swipe is never also a tap: {@link SideSwipe.consumeSwipe} answers true once for the click
 *     a swipe's touchend becomes, so the control (or a button under the finger) ignores it.
 */

import { useEffect, useRef, useState, type ReactElement, type TouchEvent } from 'react';

import { tokens } from '../../chrome/tokens';
import { StatusDot, type PhoneStatusKind } from '../kit';
import { phoneStyle } from '../style';

/** How far a finger travels sideways before it is a swipe to the neighbour. */
export const SIDE_SWIPE_MIN_PX = 40;
/** Sideways travel that makes the gesture a swipe in progress (the overlay comes, the contents slide). */
export const SIDE_SWIPE_START_PX = 12;
/** How long the overlay stays after the finger lifts. */
export const SIDE_SWIPE_OVERLAY_MS = 1000;
/** How far the contents follow the finger, at most. */
const SIDE_SWIPE_SLIDE_MAX_PX = 56;
/**
 * A touch that starts this close to the window's left or right edge is left to the system: on
 * Android and in an iOS Home Screen app a swipe from the edge is Back. The system's own zone is
 * narrower than this on both (about 20 pt), so 24 px clears it with a little room.
 */
export const SIDE_SWIPE_EDGE_PX = 24;

/** What a swipe can land on, in the words the overlay and the live region use. */
export interface PhoneSwipeTarget {
    /** Its name in words: a workspace's name, a pane's (`naming.ts`). */
    readonly name: string;
    /** Its 1-based place in the order. */
    readonly position: number;
    readonly kind: PhoneStatusKind;
    /** What it is doing, in a word: "working", "needs you", or how long ago, idle. */
    readonly word: string;
}

/** Where the current one sits in the order, and its two neighbours. */
export interface SideSwipeNeighbours<T extends PhoneSwipeTarget> {
    readonly position: number;
    readonly count: number;
    readonly previous: T | null;
    readonly next: T | null;
}

export type SideSwipeOverlay<T extends PhoneSwipeTarget> =
    | { readonly kind: 'target'; readonly target: T; readonly count: number }
    | { readonly kind: 'end'; readonly which: 'First' | 'Last'; readonly count: number };

export interface SideSwipeOptions<T extends PhoneSwipeTarget> {
    /** The neighbours a swipe steps to; null turns the swipe off. */
    readonly neighbours: SideSwipeNeighbours<T> | null;
    readonly onStep: (target: T) => void;
    /** What one step is between, for the words: "workspace", "pane". */
    readonly noun: string;
    /** The small part before the name ("paddock", a tab's name), or null. */
    readonly where: (target: T) => string | null;
    /** Seams: the haptic tick (Android only), reduced motion, the overlay's clock, the edge. */
    readonly vibrate?: ((ms: number) => void) | null | undefined;
    readonly reducedMotion?: boolean | undefined;
    readonly overlayMs?: number | undefined;
    readonly edgePx?: number | undefined;
}

export interface SideSwipeHandlers<E extends Element> {
    readonly onTouchStart: (event: TouchEvent<E>) => void;
    readonly onTouchMove: (event: TouchEvent<E>) => void;
    readonly onTouchEnd: (event: TouchEvent<E>) => void;
    readonly onTouchCancel: () => void;
}

export interface SideSwipe<T extends PhoneSwipeTarget, E extends Element> {
    /** How far the contents follow the finger (0 at rest, and always under reduced motion). */
    readonly slide: number;
    /** The bump at an end of the order: the side the finger went, and when (a key for the animation). */
    readonly bump: { readonly side: 'left' | 'right'; readonly at: number } | null;
    readonly overlay: SideSwipeOverlay<T> | null;
    /** What the live region says: where a swipe landed, once the finger has lifted. */
    readonly announce: string;
    readonly reduced: boolean;
    readonly handlers: SideSwipeHandlers<E>;
    /** True once after a swipe: the click its touchend becomes is not a tap. */
    consumeSwipe(): boolean;
}

/**
 * `navigator.vibrate` on Android, behind a feature check; nothing anywhere else (iOS has none).
 * The pill's long press (`PhoneSessionToolbar.tsx`) ticks with it too.
 */
export function defaultVibrate(): ((ms: number) => void) | null {
    const nav = (globalThis as { navigator?: Navigator }).navigator;
    if (nav === undefined || typeof nav.vibrate !== 'function' || !/Android/i.test(nav.userAgent)) return null;
    return (ms) => {
        try {
            nav.vibrate(ms);
        } catch {
            // A refused vibration is not an error worth showing.
        }
    };
}

function prefersReducedMotion(): boolean {
    const win = (globalThis as { window?: Window }).window;
    return win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/** Whether a touch at `x` started in the system's back-gesture zone at either edge of the window. */
function atScreenEdge(x: number, edgePx: number): boolean {
    const width = (globalThis as { window?: Window }).window?.innerWidth ?? 0;
    return edgePx > 0 && width > 0 && (x < edgePx || x > width - edgePx);
}

/** The overlay's words, for the live region: "paddock › web: map page, 3 of 7, working". */
export function sideSwipeWords<T extends PhoneSwipeTarget>(overlay: SideSwipeOverlay<T>, noun: string, where: string | null): string {
    if (overlay.kind === 'end') return `${overlay.which}: no more ${noun}s this way`;
    const { target } = overlay;
    return `${where === null ? '' : `${where} › `}${target.name}, ${String(target.position)} of ${String(overlay.count)}, ${target.word}`;
}

/** The bump at the first or last: a nudge the way the finger went, and back. */
export const SIDE_SWIPE_BUMP_CSS = `
@keyframes kelpi-pill-bump-left { 0% { transform: translateX(0) } 35% { transform: translateX(-10px) } 100% { transform: translateX(0) } }
@keyframes kelpi-pill-bump-right { 0% { transform: translateX(0) } 35% { transform: translateX(10px) } 100% { transform: translateX(0) } }
`;

/** The style of the contents that follow the finger and bump at an end. */
export function sideSwipeContentStyle(swipe: Pick<SideSwipe<PhoneSwipeTarget, Element>, 'slide' | 'bump' | 'reduced'>): {
    readonly transform: string | undefined;
    readonly transition: string | undefined;
    readonly animation: string | undefined;
} {
    return {
        transform: swipe.slide === 0 ? undefined : `translateX(${String(swipe.slide)}px)`,
        transition: swipe.slide === 0 && !swipe.reduced ? 'transform 160ms ease-out' : undefined,
        animation: swipe.bump === null || swipe.reduced ? undefined : `kelpi-pill-bump-${swipe.bump.side} 240ms ease-out`
    };
}

export function useSideSwipe<T extends PhoneSwipeTarget, E extends Element>(options: SideSwipeOptions<T>): SideSwipe<T, E> {
    const swipe = useRef<{ readonly x: number; readonly y: number; moving: boolean } | null>(null);
    /** A swipe just stepped (or bumped): the click its touchend becomes is not a tap. */
    const swiped = useRef(false);
    const [slide, setSlide] = useState(0);
    const [bump, setBump] = useState<{ readonly side: 'left' | 'right'; readonly at: number } | null>(null);
    const [overlay, setOverlay] = useState<SideSwipeOverlay<T> | null>(null);
    const [announce, setAnnounce] = useState('');
    const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const optionsRef = useRef(options);
    optionsRef.current = options;
    const reduced = options.reducedMotion ?? prefersReducedMotion();

    const clearHide = (): void => {
        if (hideTimer.current !== null) clearTimeout(hideTimer.current);
        hideTimer.current = null;
    };
    useEffect(() => clearHide, []);
    const hideLater = (): void => {
        clearHide();
        hideTimer.current = setTimeout(() => {
            hideTimer.current = null;
            setOverlay(null);
        }, optionsRef.current.overlayMs ?? SIDE_SWIPE_OVERLAY_MS);
    };

    /** What a swipe this way would reach: the neighbour, or the end of the order. */
    const aim = (dx: number): SideSwipeOverlay<T> | null => {
        const neighbours = optionsRef.current.neighbours;
        if (neighbours === null) return null;
        const target = dx < 0 ? neighbours.next : neighbours.previous;
        return target === null ? { kind: 'end', which: dx < 0 ? 'Last' : 'First', count: neighbours.count } : { kind: 'target', target, count: neighbours.count };
    };

    const onTouchStart = (event: TouchEvent<E>): void => {
        const touch = event.touches[0];
        swiped.current = false;
        const edge = optionsRef.current.edgePx ?? SIDE_SWIPE_EDGE_PX;
        swipe.current =
            touch === undefined || optionsRef.current.neighbours === null || atScreenEdge(touch.clientX, edge) ? null : { x: touch.clientX, y: touch.clientY, moving: false };
    };
    const onTouchMove = (event: TouchEvent<E>): void => {
        const start = swipe.current;
        const touch = event.touches[0];
        if (start === null || touch === undefined) return;
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        if (!start.moving) {
            if (Math.abs(dx) < SIDE_SWIPE_START_PX || Math.abs(dx) < Math.abs(dy)) return;
            start.moving = true;
        }
        if (!reduced) setSlide(Math.max(-SIDE_SWIPE_SLIDE_MAX_PX, Math.min(SIDE_SWIPE_SLIDE_MAX_PX, dx * 0.5)));
        clearHide();
        setOverlay(aim(dx));
    };
    const onTouchEnd = (event: TouchEvent<E>): void => {
        const start = swipe.current;
        swipe.current = null;
        setSlide(0);
        const touch = event.changedTouches[0];
        if (start === null || touch === undefined) {
            if (start?.moving === true) setOverlay(null);
            return;
        }
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        // Decided on release, so a tap stays a tap: far enough, and mostly sideways.
        if (Math.abs(dx) < SIDE_SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) {
            if (start.moving) setOverlay(null);
            return;
        }
        swiped.current = true;
        const reached = aim(dx);
        const { noun, where } = optionsRef.current;
        setOverlay(reached);
        setAnnounce(reached === null ? '' : sideSwipeWords(reached, noun, reached.kind === 'target' ? where(reached.target) : null));
        hideLater();
        if (reached === null) return;
        if (reached.kind === 'end') {
            if (!reduced) setBump({ side: dx < 0 ? 'left' : 'right', at: Date.now() });
            return;
        }
        const tick = optionsRef.current.vibrate === undefined ? defaultVibrate() : optionsRef.current.vibrate;
        tick?.(8);
        optionsRef.current.onStep(reached.target);
    };
    const onTouchCancel = (): void => {
        swipe.current = null;
        setSlide(0);
        setOverlay(null);
    };

    return {
        slide,
        bump,
        overlay,
        announce,
        reduced,
        handlers: { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel },
        consumeSwipe: () => {
            if (!swiped.current) return false;
            swiped.current = false;
            return true;
        }
    };
}

export interface SideSwipeOverlayProps<T extends PhoneSwipeTarget> {
    readonly overlay: SideSwipeOverlay<T>;
    readonly noun: string;
    readonly where: string | null;
    /** `phone-pill` or `phone-header`: the overlay is `<prefix>-overlay`, its lines `-title` and `-detail`. */
    readonly testID: string;
    /** Above the toolbar, or below the header: over the content either way. */
    readonly placement: 'above' | 'below';
}

/** The card over the content while a swipe moves and a second after (aria-hidden: the live region speaks). */
export function SideSwipeOverlayCard<T extends PhoneSwipeTarget>(props: SideSwipeOverlayProps<T>): ReactElement {
    const { overlay } = props;
    return (
        <div
            aria-hidden
            data-testid={`${props.testID}-overlay`}
            data-overlay-kind={overlay.kind}
            className={`pointer-events-none absolute right-3 left-3 z-30 flex flex-col items-center gap-[3px] rounded-[16px] border px-4 py-[10px] ${props.placement === 'above' ? 'bottom-full mb-2' : 'top-full mt-2'}`}
            style={{ background: phoneStyle.raised, borderColor: phoneStyle.raisedBorder, boxShadow: '0 8px 28px rgba(0, 0, 0, 0.45)', color: tokens.textPrimary }}
        >
            {overlay.kind === 'end' ? (
                <>
                    <span className="text-[15px] font-bold" data-testid={`${props.testID}-overlay-title`}>
                        {overlay.which}
                    </span>
                    <span className="text-[12.5px]" style={{ color: tokens.textSecondary }}>
                        {`This is the ${overlay.which === 'First' ? 'first' : 'last'} ${props.noun}`}
                    </span>
                </>
            ) : (
                <>
                    <span className="flex max-w-full min-w-0 items-baseline gap-[5px] text-[15px]" data-testid={`${props.testID}-overlay-title`}>
                        {props.where === null ? null : (
                            <span className="min-w-0 shrink-[100] truncate" style={{ color: tokens.textSecondary }}>
                                {`${props.where} ›`}
                            </span>
                        )}
                        <b className="min-w-[3ch] shrink truncate font-bold">{overlay.target.name}</b>
                    </span>
                    <span className="flex items-center gap-[8px] text-[12.5px] font-semibold" style={{ color: tokens.textSecondary }} data-testid={`${props.testID}-overlay-detail`}>
                        {`${String(overlay.target.position)} of ${String(overlay.count)}`}
                        <span className="flex items-center gap-[5px]">
                            {overlay.target.kind === 'idle' ? null : <StatusDot kind={overlay.target.kind} size={7} />}
                            {overlay.target.word}
                        </span>
                    </span>
                </>
            )}
        </div>
    );
}
