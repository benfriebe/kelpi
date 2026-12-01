/**
 * The session's toolbar (DESIGN.md §3.4, prototype `Approve` and `Running`), 52 pt at the bottom
 * where the thumb is:
 *
 *   [ < ]  [ ■ paddock          ^ ]  [ Next 2 > ]
 *          [ web: map page        ]
 *
 *   Back     one step back: to the root the session was opened from
 *   pill     where the session is (device round 1, the owner's "Swipe pill + grouped list"): two
 *            lines (device round 3), the group small and dimmed above with a mark in its colour,
 *            and the workspace's name in bold under it; a workspace in no group shows its name
 *            alone, centred. Each line truncates on its own (see {@link PILL_GROUP_LINE_PX}). A
 *            tap opens the switcher sheet; a sideways
 *            swipe ON THE PILL flips to the previous or next workspace on this host, in sidebar
 *            order, with "paddock › web: map page, 3 of 7, working" over the toolbar while the
 *            finger moves and for a second after. Never on the canvas (a terminal's touch is its
 *            own) and never at the screen's edges (the system's back gesture)
 *   Next     straight to the next waiting pane, oldest wait first, counting how many others wait;
 *            "Inbox" when nothing else does
 *
 * Pane switching inside a workspace is the switcher's chip row (and Next); the pill no longer
 * steps between panes. It replaces the location bar, the strip's pager and the attention pill (the
 * rebuild's audit, findings 1 and 2). While the software keyboard is up the shell takes it away
 * (`keyboard.ts`).
 */

import { useEffect, useRef, useState, type ReactElement, type TouchEvent } from 'react';

import { TOAST_FLOOR_ATTR } from '../../chrome/toast-floor';
import { tokens } from '../../chrome/tokens';
import { PhoneGlyph } from '../glyphs';
import { StatusDot, type PhoneStatusKind } from '../kit';
import { phoneStyle } from '../style';

/** The toolbar's height (DESIGN.md §3.4). */
export const PHONE_SESSION_TOOLBAR_PX = 52;
/**
 * The pill's two lines (device round 3), which share its 44 px with no growth in the toolbar.
 *
 * Round 1 put "group › workspace" on ONE line, and a long workspace name pushed the group down to
 * its first three letters ("pad… web: map page"), on the one control whose job is to say where
 * the session sits among the groups (the owner: "quickly switching between workspaces, and
 * understanding the groupings of them"). So the group has a line of its own: 11.5 px text on a 14
 * px line above the name's 14.5 px bold on an 18 px line. The two are 32 px inside the pill's 42
 * (44 less its border), which leaves 5 px above and below, so neither the pill's target nor the
 * toolbar's 52 px moves. A workspace in no group has the name alone on {@link PILL_NAME_ALONE_PX},
 * centred, exactly as round 1 drew it.
 */
export const PILL_GROUP_LINE_PX = 14;
/** The workspace name's line under a group: see {@link PILL_GROUP_LINE_PX}. */
export const PILL_NAME_LINE_PX = 18;
/** The workspace name's line with no group above it, round 1's single line. */
const PILL_NAME_ALONE_PX = 20;
/** How far a finger travels sideways on the pill before it is a swipe to another workspace. */
export const PILL_SWIPE_MIN_PX = 40;
/** Sideways travel that makes the gesture a swipe in progress (the overlay comes, the pill slides). */
const PILL_SWIPE_START_PX = 12;
/** How long the overlay stays after the finger lifts. */
export const PILL_OVERLAY_MS = 1000;
/** How far the pill's contents follow the finger, at most. */
const PILL_SLIDE_MAX_PX = 56;

/** A workspace the pill can flip to (the shell's, from the host's sidebar order). */
export interface PhoneFlipTarget {
    readonly workspaceID: string;
    readonly name: string;
    readonly group: string | null;
    /** Its 1-based place in the host's sidebar order. */
    readonly position: number;
    readonly kind: PhoneStatusKind;
    /** What it is doing, in a word: "working", "needs you", or how long ago, idle. */
    readonly word: string;
}

/** Where the session's workspace sits in its host's sidebar order, and its two neighbours. */
export interface PhoneWorkspaceFlip {
    readonly position: number;
    readonly count: number;
    readonly previous: PhoneFlipTarget | null;
    readonly next: PhoneFlipTarget | null;
}

export interface PhoneSessionToolbarProps {
    /** Where Back goes, in words, for its label: "Inbox", "Workspaces". */
    readonly backTo: string;
    readonly onBack: () => void;
    /** The workspace's name, and its group's name and colour (null: no group). */
    readonly workspaceLabel: string;
    readonly group: { readonly name: string; readonly color: string } | null;
    /** The pane on screen (the pill carries its id, as the audit reads it). */
    readonly paneID: string | null;
    readonly switcherOpen: boolean;
    readonly onSwitcher: () => void;
    /** The neighbours a swipe flips to; null with no workspace to flip from. */
    readonly flip: PhoneWorkspaceFlip | null;
    readonly onFlip: (workspaceID: string) => void;
    /** How many OTHER panes wait; 0 turns Next into "Inbox". */
    readonly nextCount: number;
    readonly onNext: () => void;
    /** Seams: the haptic tick (Android only), reduced motion, and the overlay's clock. */
    readonly vibrate?: ((ms: number) => void) | null | undefined;
    readonly reducedMotion?: boolean | undefined;
    readonly overlayMs?: number | undefined;
}

type Overlay = { readonly kind: 'target'; readonly target: PhoneFlipTarget; readonly count: number } | { readonly kind: 'end'; readonly which: 'First' | 'Last'; readonly count: number } | null;

/** `navigator.vibrate` on Android, behind a feature check; nothing anywhere else (iOS has none). */
function defaultVibrate(): ((ms: number) => void) | null {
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

/** The pill's bump at the first or last workspace: a nudge the way the finger went, and back. */
const PILL_BUMP_CSS = `
@keyframes kelpi-pill-bump-left { 0% { transform: translateX(0) } 35% { transform: translateX(-10px) } 100% { transform: translateX(0) } }
@keyframes kelpi-pill-bump-right { 0% { transform: translateX(0) } 35% { transform: translateX(10px) } 100% { transform: translateX(0) } }
`;

function overlayWords(overlay: NonNullable<Overlay>): string {
    if (overlay.kind === 'end') return `${overlay.which}: no more workspaces this way`;
    const { target } = overlay;
    return `${target.group === null ? '' : `${target.group} › `}${target.name}, ${String(target.position)} of ${String(overlay.count)}, ${target.word}`;
}

export function PhoneSessionToolbar(props: PhoneSessionToolbarProps): ReactElement {
    const swipe = useRef<{ readonly x: number; readonly y: number; moving: boolean } | null>(null);
    /** A swipe just flipped (or bumped): the click its touchend becomes is not a tap that opens the sheet. */
    const swiped = useRef(false);
    const [slide, setSlide] = useState(0);
    const [bump, setBump] = useState<{ readonly side: 'left' | 'right'; readonly at: number } | null>(null);
    const [overlay, setOverlay] = useState<Overlay>(null);
    /** What the live region says: the workspace a swipe reached, once the finger has lifted. */
    const [announce, setAnnounce] = useState('');
    const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const flipRef = useRef(props.flip);
    flipRef.current = props.flip;
    const reduced = props.reducedMotion ?? prefersReducedMotion();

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
        }, props.overlayMs ?? PILL_OVERLAY_MS);
    };

    /** What a swipe this way would reach: the neighbour, or the end of the order. */
    const aim = (dx: number): Overlay => {
        const flip = flipRef.current;
        if (flip === null) return null;
        const target = dx < 0 ? flip.next : flip.previous;
        return target === null ? { kind: 'end', which: dx < 0 ? 'Last' : 'First', count: flip.count } : { kind: 'target', target, count: flip.count };
    };

    const onTouchStart = (event: TouchEvent<HTMLButtonElement>): void => {
        const touch = event.touches[0];
        swiped.current = false;
        swipe.current = touch === undefined || props.flip === null ? null : { x: touch.clientX, y: touch.clientY, moving: false };
    };
    const onTouchMove = (event: TouchEvent<HTMLButtonElement>): void => {
        const start = swipe.current;
        const touch = event.touches[0];
        if (start === null || touch === undefined) return;
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        if (!start.moving) {
            if (Math.abs(dx) < PILL_SWIPE_START_PX || Math.abs(dx) < Math.abs(dy)) return;
            start.moving = true;
        }
        if (!reduced) setSlide(Math.max(-PILL_SLIDE_MAX_PX, Math.min(PILL_SLIDE_MAX_PX, dx * 0.5)));
        clearHide();
        setOverlay(aim(dx));
    };
    const end = (event: TouchEvent<HTMLButtonElement> | null): void => {
        const start = swipe.current;
        swipe.current = null;
        setSlide(0);
        const touch = event?.changedTouches[0];
        if (start === null || touch === undefined) {
            if (start?.moving === true) setOverlay(null);
            return;
        }
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        // Decided on release, so a tap stays a tap: far enough, and mostly sideways.
        if (Math.abs(dx) < PILL_SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) {
            if (start.moving) setOverlay(null);
            return;
        }
        swiped.current = true;
        const reached = aim(dx);
        setOverlay(reached);
        setAnnounce(reached === null ? '' : overlayWords(reached));
        hideLater();
        if (reached === null) return;
        if (reached.kind === 'end') {
            if (!reduced) setBump({ side: dx < 0 ? 'left' : 'right', at: Date.now() });
            return;
        }
        const tick = props.vibrate === undefined ? defaultVibrate() : props.vibrate;
        tick?.(8);
        props.onFlip(reached.target.workspaceID);
    };

    const nothingElse = props.nextCount === 0;
    const path = `${props.group === null ? '' : `${props.group.name} › `}${props.workspaceLabel}`;
    return (
        <nav
            aria-label="Session"
            data-testid="phone-session-toolbar"
            {...{ [TOAST_FLOOR_ATTR]: '' }}
            className="relative flex shrink-0 items-center gap-[6px] border-t px-3"
            style={{ height: PHONE_SESSION_TOOLBAR_PX, borderColor: tokens.divider, background: phoneStyle.sunken }}
        >
            <style>{PILL_BUMP_CSS}</style>
            {/* The overlay over the toolbar while a swipe moves and a second after; read out politely. */}
            <div role="status" aria-live="polite" className="sr-only" data-testid="phone-pill-announce">
                {announce}
            </div>
            {overlay === null ? null : (
                <div
                    aria-hidden
                    data-testid="phone-pill-overlay"
                    data-overlay-kind={overlay.kind}
                    className="pointer-events-none absolute right-3 bottom-full left-3 z-30 mb-2 flex flex-col items-center gap-[3px] rounded-[16px] border px-4 py-[10px]"
                    style={{ background: phoneStyle.raised, borderColor: phoneStyle.raisedBorder, boxShadow: '0 8px 28px rgba(0, 0, 0, 0.45)', color: tokens.textPrimary }}
                >
                    {overlay.kind === 'end' ? (
                        <>
                            <span className="text-[15px] font-bold" data-testid="phone-pill-overlay-title">
                                {overlay.which}
                            </span>
                            <span className="text-[12.5px]" style={{ color: tokens.textSecondary }}>
                                {overlay.which === 'First' ? 'This is the first workspace' : 'This is the last workspace'}
                            </span>
                        </>
                    ) : (
                        <>
                            <span className="flex max-w-full min-w-0 items-baseline gap-[5px] text-[15px]" data-testid="phone-pill-overlay-title">
                                {overlay.target.group === null ? null : (
                                    <span className="min-w-0 shrink-[100] truncate" style={{ color: tokens.textSecondary }}>
                                        {`${overlay.target.group} ›`}
                                    </span>
                                )}
                                <b className="min-w-[3ch] shrink truncate font-bold">{overlay.target.name}</b>
                            </span>
                            <span className="flex items-center gap-[8px] text-[12.5px] font-semibold" style={{ color: tokens.textSecondary }} data-testid="phone-pill-overlay-detail">
                                {`${String(overlay.target.position)} of ${String(overlay.count)}`}
                                <span className="flex items-center gap-[5px]">
                                    {overlay.target.kind === 'idle' ? null : <StatusDot kind={overlay.target.kind} size={7} />}
                                    {overlay.target.word}
                                </span>
                            </span>
                        </>
                    )}
                </div>
            )}
            <button
                type="button"
                data-testid="phone-back"
                aria-label={`Back to ${props.backTo}`}
                className="flex h-[44px] w-[48px] shrink-0 items-center justify-center rounded-[12px]"
                style={{ color: tokens.textPrimary }}
                onClick={props.onBack}
            >
                <PhoneGlyph name="chevron-left" size={24} weight={2.2} />
            </button>
            <button
                type="button"
                data-testid="phone-switcher-pill"
                aria-label={`${path}. Switch workspace; swipe sideways for the previous or next`}
                aria-haspopup="dialog"
                aria-expanded={props.switcherOpen}
                data-pane-id={props.paneID ?? ''}
                data-swiping={slide !== 0 ? 'true' : undefined}
                className="flex h-[44px] min-w-0 flex-1 items-center overflow-hidden rounded-full border pr-3 pl-[12px]"
                style={{ background: phoneStyle.bar, borderColor: phoneStyle.barBorder, color: tokens.textPrimary, touchAction: 'pan-y' }}
                onTouchStart={onTouchStart}
                onTouchMove={onTouchMove}
                onTouchEnd={end}
                onTouchCancel={() => {
                    swipe.current = null;
                    setSlide(0);
                    setOverlay(null);
                }}
                onClick={() => {
                    if (swiped.current) {
                        swiped.current = false;
                        return;
                    }
                    props.onSwitcher();
                }}
            >
                {/*
                 * The contents, which slide with the finger and bump at an end: the button's FIRST
                 * child, so the target itself never moves. A column of two lines, each its own
                 * block that truncates on its own, so a long name costs the group nothing and a
                 * long group costs the name nothing (see `PILL_GROUP_LINE_PX`). With no group the
                 * name is the column's one line, centred by the column.
                 */}
                <span
                    key={bump?.at ?? 0}
                    data-testid="phone-switcher-pill-lines"
                    data-lines={props.group === null ? 1 : 2}
                    className="flex min-w-0 flex-1 flex-col justify-center text-left"
                    style={{
                        transform: slide === 0 ? undefined : `translateX(${String(slide)}px)`,
                        transition: slide === 0 && !reduced ? 'transform 160ms ease-out' : undefined,
                        animation: bump === null || reduced ? undefined : `kelpi-pill-bump-${bump.side} 240ms ease-out`
                    }}
                >
                    {props.group === null ? null : (
                        <span className="flex min-w-0 items-center gap-[5px]" style={{ height: PILL_GROUP_LINE_PX }}>
                            {/* The group's colour, as the sheet's group headers draw it, sized to this smaller line. */}
                            <span aria-hidden data-testid="phone-switcher-pill-color" className="h-[8px] w-[8px] shrink-0 rounded-[2.5px]" style={{ background: props.group.color }} />
                            <span
                                data-testid="phone-switcher-pill-group"
                                className="min-w-0 truncate text-[11.5px] font-semibold"
                                style={{ color: tokens.textSecondary, lineHeight: `${String(PILL_GROUP_LINE_PX)}px` }}
                            >
                                {props.group.name}
                            </span>
                        </span>
                    )}
                    <span
                        className="block min-w-0 truncate text-[14.5px] font-bold"
                        style={{ lineHeight: `${String(props.group === null ? PILL_NAME_ALONE_PX : PILL_NAME_LINE_PX)}px` }}
                        data-testid="phone-switcher-pill-title"
                    >
                        {props.workspaceLabel}
                    </span>
                </span>
                <span className="ml-2 flex shrink-0" style={{ color: tokens.textSecondary }}>
                    <PhoneGlyph name="chevron-up" size={14} weight={2.4} />
                </span>
            </button>
            <button
                type="button"
                data-testid="phone-next"
                data-next-count={props.nextCount}
                aria-label={nothingElse ? 'Back to Inbox: nothing else waits' : `Next waiting, ${String(props.nextCount)} left`}
                className="flex h-[44px] shrink-0 items-center gap-[6px] rounded-full pr-3 pl-[14px] text-[14px] font-bold"
                style={{
                    background: nothingElse ? 'transparent' : phoneStyle.needsYouFill,
                    color: nothingElse ? tokens.textSecondary : phoneStyle.needsYou,
                    border: nothingElse ? `1px solid ${phoneStyle.barBorder}` : 'none'
                }}
                onClick={props.onNext}
            >
                {nothingElse ? 'Inbox' : `Next ${String(props.nextCount)}`}
                <PhoneGlyph name="chevron-right" size={14} weight={2.6} />
            </button>
        </nav>
    );
}
