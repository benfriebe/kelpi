/**
 * The session's toolbar (DESIGN.md §3.4, prototype `Approve` and `Running`), 52 pt at the bottom
 * where the thumb is:
 *
 *   [ < ]  [ ■ paddock          ^ ]  [ ▦ 5 ]  [ Next 2 > ]
 *          [ web: map page        ]
 *
 *   Back     one step back: to the root the session was opened from
 *   pill     where the session is (device round 1, the owner's "Swipe pill + grouped list"): two
 *            lines (device round 3), the group small and dimmed above with a mark in its colour,
 *            and the workspace's name in bold under it; a workspace in no group shows its name
 *            alone, centred. Each line truncates on its own (see {@link PILL_GROUP_LINE_PX}). A
 *            tap opens the switcher sheet; a sideways swipe ON THE PILL flips to the previous or
 *            next workspace on this host, in sidebar order, with "paddock › web: map page, 3 of 7,
 *            working" over the toolbar while the finger moves and for a second after
 *            (`side-swipe.tsx` holds the rules). Never on the canvas (a terminal's touch is its
 *            own) and never at the screen's edges (the system's back gesture). A long press (or a
 *            right-click) opens the workspace's actions in a card right above the toolbar, its
 *            caret on the pill (`PhoneWorkspaceCard.tsx`): see {@link usePillHold} for how it
 *            keeps out of the tap's and the swipe's way
 *   Panes    the workspace's panes (the owner's "G with the swipe header", 2026-12-11): a 52 by
 *            44 pt button with a 2x2 grid and the pane count, and the needs-you dot when a pane
 *            here OTHER than the one on screen needs the person (`workspace-panes.ts`). A tap
 *            opens the Panes popover (`PhonePanesPopover.tsx`) right above the toolbar, its caret
 *            on this button. Always there in a session, even with one pane, because the popover
 *            also carries + and Layout
 *   Next     straight to the next waiting pane, oldest wait first, counting how many others wait;
 *            "Inbox" when nothing else does
 *
 * Pane switching inside a workspace is the Panes popover, the header's sideways swipe and Next;
 * the pill steps between workspaces only. It replaces the location bar, the strip's pager and the
 * attention pill (the rebuild's audit, findings 1 and 2). While the software keyboard is up the
 * shell takes it away (`keyboard.ts`).
 *
 * Room for the pill: Back 48, Panes 52 and "Next 3" 91 leave it 127 pt at 360 wide (160 at 393,
 * 197 at 430; measured 2026-12-11), which still holds "paddock" over "web: map page".
 */

import {
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type MouseEvent as ReactMouseEvent,
    type ReactElement,
    type ReactNode,
    type RefObject,
    type TouchEvent as ReactTouchEvent
} from 'react';

import { TOAST_FLOOR_ATTR } from '../../chrome/toast-floor';
import { tokens } from '../../chrome/tokens';
import { LONG_PRESS_MS } from '../../terminal/touch-scroll';
import { PhoneGlyph } from '../glyphs';
import { swallowGhostClick } from '../kit/parts';
import { phoneStyle } from '../style';
import {
    SIDE_SWIPE_BUMP_CSS,
    SIDE_SWIPE_START_PX,
    SideSwipeOverlayCard,
    defaultVibrate,
    sideSwipeContentStyle,
    useSideSwipe,
    type PhoneSwipeTarget,
    type SideSwipeNeighbours
} from './side-swipe';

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
/** The Panes button's width (the owner's chosen mock, `ToolbarPanes`); 44 tall like the pill. */
export const PANES_BUTTON_WIDTH_PX = 52;

/** A workspace the pill can flip to (the shell's, from the host's sidebar order). */
export interface PhoneFlipTarget extends PhoneSwipeTarget {
    readonly workspaceID: string;
    readonly group: string | null;
}

/** Where the session's workspace sits in its host's sidebar order, and its two neighbours. */
export type PhoneWorkspaceFlip = SideSwipeNeighbours<PhoneFlipTarget>;

/** The Panes button: the workspace's pane count, and whether anything else here needs the person. */
export interface PhonePanesButtonProps {
    readonly workspaceName: string;
    /** Every pane of the workspace, across its tabs. */
    readonly count: number;
    /** How many panes here, other than the one on screen, need the person (the dot, when any). */
    readonly needsYou: number;
    readonly open: boolean;
    readonly onToggle: () => void;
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
    /** A long press (or a right-click) on the pill: the workspace's actions. Left out, the pill has none. */
    readonly onWorkspaceActions?: (() => void) | undefined;
    /**
     * The workspace's actions card while it is open, drawn INSIDE the toolbar like the Panes
     * popover, and handed the caret's x: the pill's centre from the toolbar's left edge, or null
     * until it has been measured.
     */
    readonly workspaceCard?: ((caretX: number | null) => ReactNode) | null | undefined;
    /** The Panes button; null (or left out) with no workspace on screen. */
    readonly panes?: PhonePanesButtonProps | null | undefined;
    /**
     * The Panes popover while it is open, drawn INSIDE the toolbar so it sits right above it and
     * the toolbar stays clear of its scrim. Handed the caret's x: the Panes button's centre, from
     * the toolbar's left edge, or null until it has been measured.
     */
    readonly panesPopover?: ((caretX: number | null) => ReactNode) | null | undefined;
    /** How many OTHER panes wait; 0 turns Next into "Inbox". */
    readonly nextCount: number;
    readonly onNext: () => void;
    /** Seams: the haptic tick (Android only), reduced motion, and the overlay's clock. */
    readonly vibrate?: ((ms: number) => void) | null | undefined;
    readonly reducedMotion?: boolean | undefined;
    readonly overlayMs?: number | undefined;
}

/** "Panes in web: map page, 5, 1 needs you". */
function panesLabel(panes: PhonePanesButtonProps): string {
    const others = panes.needsYou === 0 ? '' : `, ${String(panes.needsYou)} ${panes.needsYou === 1 ? 'needs' : 'need'} you`;
    return `Panes in ${panes.workspaceName}, ${String(panes.count)}${others}`;
}

/** The Panes button (the owner's chosen `ToolbarPanes` mock): a 2x2 grid, the count, the dot. */
function PanesButton(props: { readonly panes: PhonePanesButtonProps; readonly buttonRef: RefObject<HTMLButtonElement | null> }): ReactElement {
    const { panes } = props;
    const fill = panes.open ? phoneStyle.selected : phoneStyle.bar;
    return (
        <button
            ref={props.buttonRef}
            type="button"
            data-testid="phone-panes-button"
            data-pane-count={panes.count}
            data-needs-you={panes.needsYou > 0 ? 'true' : 'false'}
            aria-label={panesLabel(panes)}
            aria-haspopup="dialog"
            aria-expanded={panes.open}
            className="relative flex h-[44px] shrink-0 items-center justify-center gap-[4px] rounded-full border text-[13px] font-bold"
            style={{
                width: PANES_BUTTON_WIDTH_PX,
                background: fill,
                borderColor: panes.open ? phoneStyle.raisedBorder : phoneStyle.barBorder,
                color: tokens.textPrimary
            }}
            onClick={panes.onToggle}
        >
            <PhoneGlyph name="panes" size={16} weight={2.1} />
            <span data-testid="phone-panes-button-count">{panes.count}</span>
            {panes.needsYou === 0 ? null : (
                // The needs-you dot (the mock's top right), ringed in the button's own fill so it
                // reads as a badge on the button rather than a mark beside it.
                <span
                    aria-hidden
                    data-testid="phone-panes-button-dot"
                    className="absolute top-[3px] right-[5px] block h-[9px] w-[9px] rounded-full"
                    style={{ background: phoneStyle.needsYou, boxShadow: `0 0 0 2px ${fill}` }}
                />
            )}
        </button>
    );
}

/**
 * The pill's long press, beside its tap and its swipe on the same button:
 *
 *   - it fires after {@link LONG_PRESS_MS} of one finger held still: a move past the swipe's own
 *     slop ({@link SIDE_SWIPE_START_PX}, either way) cancels it, so a swipe is never also a long
 *     press, and a finger that has started a swipe has already cancelled it
 *   - when it fires it abandons the swipe that touch might have become, and the click its touchend
 *     may still produce is swallowed ({@link PillHold.consumed}), so it is never also a tap
 *   - a `contextmenu` (a right-click, or Android's own long press) opens the same thing once;
 *     the browser's menu never shows
 *
 * Touch events, as the swipe's are: the pill's `touch-action: pan-y` lets a vertical move scroll
 * nothing here, and both gestures read the same contact.
 */
interface PillHold {
    readonly onTouchStart: (event: ReactTouchEvent<HTMLButtonElement>) => void;
    readonly onTouchMove: (event: ReactTouchEvent<HTMLButtonElement>) => void;
    readonly onTouchEnd: (event: ReactTouchEvent<HTMLButtonElement> | null) => void;
    readonly onContextMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void;
    /**
     * The right-button mousedown Chromium sends for a held finger before its contextmenu
     * (`SendContextMenuEventForGesture`, on the press or on the lift) would move the focus to the
     * pill, out of the card the hold has just opened (the audit's `phone-shell` caught it). A
     * mousedown made from a touch, or one during or right after a hold, moves no focus.
     */
    readonly onMouseDown: (event: ReactMouseEvent<HTMLButtonElement>) => void;
    /** A new pointer or a key: whatever came before is over. */
    readonly reset: () => void;
    /** True once, right after a long press fired: the click that ends that press is not a tap. */
    consumed(): boolean;
}

function usePillHold(onHold: (() => void) | undefined, abandonSwipe: () => void, vibrate: ((ms: number) => void) | null | undefined): PillHold {
    const press = useRef<{ readonly x: number; readonly y: number; readonly timer: ReturnType<typeof setTimeout> } | null>(null);
    const touching = useRef(false);
    const fired = useRef(false);
    const latest = useRef({ onHold, abandonSwipe, vibrate });
    latest.current = { onHold, abandonSwipe, vibrate };
    const cancel = (): void => {
        if (press.current !== null) clearTimeout(press.current.timer);
        press.current = null;
    };
    useEffect(() => cancel, []);
    const fire = (): void => {
        const { onHold: hold, abandonSwipe: abandon } = latest.current;
        if (hold === undefined) return;
        abandon();
        const tick = latest.current.vibrate === undefined ? defaultVibrate() : latest.current.vibrate;
        tick?.(10);
        hold();
    };
    return {
        onTouchStart: (event) => {
            cancel();
            fired.current = false;
            touching.current = true;
            const touch = event.touches[0];
            // A second finger is a pinch or a mistake, never a hold.
            if (latest.current.onHold === undefined || touch === undefined || event.touches.length > 1) return;
            const timer = setTimeout(() => {
                press.current = null;
                fired.current = true;
                fire();
            }, LONG_PRESS_MS);
            press.current = { x: touch.clientX, y: touch.clientY, timer };
        },
        onTouchMove: (event) => {
            const pending = press.current;
            const touch = event.touches[0];
            if (pending === null || touch === undefined) return;
            if (Math.abs(touch.clientX - pending.x) > SIDE_SWIPE_START_PX || Math.abs(touch.clientY - pending.y) > SIDE_SWIPE_START_PX) cancel();
        },
        onTouchEnd: (event) => {
            cancel();
            touching.current = false;
            // The card opened over where the finger was: a stray lift click there is not a tap.
            if (fired.current && event !== null) swallowGhostClick(event.currentTarget);
        },
        onContextMenu: (event) => {
            if (latest.current.onHold === undefined) return;
            event.preventDefault();
            const pending = press.current !== null;
            cancel();
            // The timer got there first: this is the same press, already answered.
            if (fired.current) return;
            // Under a finger the release may still click; a mouse's right-click never does.
            if (touching.current || pending) fired.current = true;
            fire();
        },
        onMouseDown: (event) => {
            if (latest.current.onHold === undefined) return;
            // Chromium marks the mouse events it makes from a touch (`InputDeviceCapabilities`).
            const fromTouch = (event.nativeEvent as MouseEvent & { readonly sourceCapabilities?: { readonly firesTouchEvents?: boolean } | null }).sourceCapabilities?.firesTouchEvents === true;
            if (touching.current || fired.current || fromTouch) event.preventDefault();
        },
        reset: () => {
            fired.current = false;
        },
        consumed: () => {
            const was = fired.current;
            fired.current = false;
            return was;
        }
    };
}

export function PhoneSessionToolbar(props: PhoneSessionToolbarProps): ReactElement {
    const swipe = useSideSwipe<PhoneFlipTarget, HTMLButtonElement>({
        neighbours: props.flip,
        onStep: (target) => props.onFlip(target.workspaceID),
        noun: 'workspace',
        where: (target) => target.group,
        vibrate: props.vibrate,
        reducedMotion: props.reducedMotion,
        overlayMs: props.overlayMs
    });

    /*
     * The popover's caret points at the Panes button's centre, whatever Next's width ("Inbox",
     * "Next 12") leaves it. Measured as the popover opens and again if the window is resized under
     * it (a phone turned on its side).
     */
    const panesRef = useRef<HTMLButtonElement | null>(null);
    const [caretX, setCaretX] = useState<number | null>(null);
    const popoverOpen = props.panesPopover !== null && props.panesPopover !== undefined;
    useLayoutEffect(() => {
        if (!popoverOpen) return;
        const measure = (): void => {
            const button = panesRef.current;
            if (button === null) return;
            setCaretX(Math.round(button.offsetLeft + button.offsetWidth / 2));
        };
        measure();
        const win = (globalThis as { window?: Window }).window;
        win?.addEventListener('resize', measure);
        return () => win?.removeEventListener('resize', measure);
    }, [popoverOpen]);

    // The workspace card's caret points at the pill's centre, measured the same way.
    const pillRef = useRef<HTMLButtonElement | null>(null);
    const [pillCaretX, setPillCaretX] = useState<number | null>(null);
    const cardOpen = props.workspaceCard !== null && props.workspaceCard !== undefined;
    useLayoutEffect(() => {
        if (!cardOpen) return;
        const measure = (): void => {
            const pill = pillRef.current;
            if (pill === null) return;
            setPillCaretX(Math.round(pill.offsetLeft + pill.offsetWidth / 2));
        };
        measure();
        const win = (globalThis as { window?: Window }).window;
        win?.addEventListener('resize', measure);
        return () => win?.removeEventListener('resize', measure);
    }, [cardOpen]);
    const hold = usePillHold(props.onWorkspaceActions, swipe.handlers.onTouchCancel, props.vibrate);

    const nothingElse = props.nextCount === 0;
    const path = `${props.group === null ? '' : `${props.group.name} › `}${props.workspaceLabel}`;
    const where = swipe.overlay?.kind === 'target' ? swipe.overlay.target.group : null;
    return (
        <nav
            aria-label="Session"
            data-testid="phone-session-toolbar"
            {...{ [TOAST_FLOOR_ATTR]: '' }}
            className="relative flex shrink-0 items-center gap-[6px] border-t px-3"
            style={{ height: PHONE_SESSION_TOOLBAR_PX, borderColor: tokens.divider, background: phoneStyle.sunken }}
        >
            <style>{SIDE_SWIPE_BUMP_CSS}</style>
            {/* The overlay over the toolbar while a swipe moves and a second after; read out politely. */}
            <div role="status" aria-live="polite" className="sr-only" data-testid="phone-pill-announce">
                {swipe.announce}
            </div>
            {swipe.overlay === null ? null : <SideSwipeOverlayCard overlay={swipe.overlay} noun="workspace" where={where} testID="phone-pill" placement="above" />}
            {popoverOpen ? props.panesPopover?.(caretX) : null}
            {cardOpen ? props.workspaceCard?.(pillCaretX) : null}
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
                ref={pillRef}
                type="button"
                data-testid="phone-switcher-pill"
                aria-label={`${path}. Switch workspace; swipe sideways for the previous or next${props.onWorkspaceActions === undefined ? '' : '; long press for its actions'}`}
                aria-haspopup="dialog"
                aria-expanded={props.switcherOpen}
                data-pane-id={props.paneID ?? ''}
                data-swiping={swipe.slide !== 0 ? 'true' : undefined}
                className="flex h-[44px] min-w-0 flex-1 items-center overflow-hidden rounded-full border pr-3 pl-[12px]"
                style={{
                    background: phoneStyle.bar,
                    borderColor: phoneStyle.barBorder,
                    color: tokens.textPrimary,
                    touchAction: 'pan-y',
                    // A long press is the workspace's actions, never iOS's callout or a text selection.
                    WebkitTouchCallout: 'none',
                    WebkitUserSelect: 'none',
                    userSelect: 'none'
                }}
                onTouchStart={(event) => {
                    hold.onTouchStart(event);
                    swipe.handlers.onTouchStart(event);
                }}
                onTouchMove={(event) => {
                    hold.onTouchMove(event);
                    swipe.handlers.onTouchMove(event);
                }}
                onTouchEnd={(event) => {
                    hold.onTouchEnd(event);
                    swipe.handlers.onTouchEnd(event);
                }}
                onTouchCancel={() => {
                    hold.onTouchEnd(null);
                    swipe.handlers.onTouchCancel();
                }}
                onPointerDown={(event) => {
                    // A mouse's press starts afresh; a finger's resets in its touchstart.
                    if (event.pointerType !== 'touch') hold.reset();
                }}
                onMouseDown={hold.onMouseDown}
                onKeyDown={hold.reset}
                onContextMenu={hold.onContextMenu}
                onClick={() => {
                    // A long press, or a swipe, is never also a tap.
                    if (hold.consumed()) return;
                    if (swipe.consumeSwipe()) return;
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
                    key={swipe.bump?.at ?? 0}
                    data-testid="phone-switcher-pill-lines"
                    data-lines={props.group === null ? 1 : 2}
                    className="flex min-w-0 flex-1 flex-col justify-center text-left"
                    style={sideSwipeContentStyle(swipe)}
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
            {props.panes === null || props.panes === undefined ? null : <PanesButton panes={props.panes} buttonRef={panesRef} />}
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
