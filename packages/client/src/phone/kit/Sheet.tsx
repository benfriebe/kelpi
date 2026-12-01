/**
 * The kit's sheet: a panel from the bottom edge with a grabber, two detents, drag down to dismiss,
 * and a close control (DESIGN.md §3.5: "Medium detent, grabber, swipe down or back to close").
 *
 *   medium  most of the screen's lower part, the default: what is behind stays in view above it
 *   large   nearly the whole screen, for a long list; dragging the grabber up gets there
 *
 * The drag lives on the grabber and the header beside the close control, never on the list: a list
 * that scrolls and a panel that drags under the same finger fight, and the list has to win. A drag
 * down past a quarter of the panel (or a flick) closes it; a drag up from medium grows it to large,
 * and down from large returns it to medium.
 *
 * Everything else is `PhoneSheet`'s rule (`ui.tsx`): modal presence while open, focus taken on open
 * and kept inside, Escape closes, the scrim closes. Closing is always the caller's `onClose`, which
 * is how the shell keeps the history entry the sheet owns (`nav-history.ts`) in step.
 */

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactElement, type ReactNode } from 'react';

import { useModalPresence } from '../../chrome/modal-presence';
import { tokens } from '../../chrome/tokens';
import { PhoneGlyph } from '../glyphs';
import { phoneStyle } from '../style';
import { PHONE_BOTTOM_GUTTER, PHONE_SAFE_AREA, useDialogFocus } from '../ui';
import { IconButton } from './parts';

/**
 * `fit` is as tall as what it holds (an actions sheet), up to `large`; a drag up from it or from
 * `medium` grows it to `large`, and a drag down from `large` returns it to where it opened.
 */
export type PhoneSheetDetent = 'fit' | 'medium' | 'large';

/**
 * The panel's height at each detent: below the safe area at its tallest.
 *
 * In `dvh`, never `vh`. On a real Android phone `vh` is the LARGE viewport: Chrome's own bars
 * hidden, and in a browser tab that is taller than what is on screen, so a `100vh` panel ran its
 * bottom (New's Create, a list's last rows) off the screen. The owner hit exactly that on the first
 * device round, 2026-12-01; headless emulation has no browser bars, which is why no screenshot
 * showed it. `dvh` is the viewport as it is right now, which is also the one that shrinks under
 * `interactive-widget=resizes-content` (index.html) when the keyboard comes up.
 */
const DETENT_HEIGHT: Readonly<Record<PhoneSheetDetent, string | undefined>> = {
    fit: undefined,
    medium: 'min(72dvh, 640px)',
    large: `calc(100dvh - max(${PHONE_SAFE_AREA.top}, 12px) - 10px)`
};

/** A drag down further than this share of the panel closes it; less springs back. */
const DISMISS_SHARE = 0.25;
/** A drag this far is a deliberate move between detents. */
const DETENT_DRAG_PX = 60;
/** A flick: a fast, short drag down closes too (px per ms). */
const FLICK_SPEED = 0.8;

function prefersReducedMotion(): boolean {
    try {
        return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    } catch {
        return false;
    }
}

export interface SheetProps {
    readonly open: boolean;
    /** The dialog's accessible name. */
    readonly label: string;
    readonly testID: string;
    readonly onClose: () => void;
    readonly children: ReactNode;
    /** Where it opens. `medium` unless the content is a long list from the start. */
    readonly detent?: PhoneSheetDetent;
    /** Drawn in the drag zone, left of the close control: a title, a path, a glyph and a name. */
    readonly header?: ReactNode;
    /** Pinned under the scrolling body (the switcher's search field). */
    readonly footer?: ReactNode;
    /** False drops the close control, for a sheet whose header already ends in one. */
    readonly closeControl?: boolean;
}

export function Sheet(props: SheetProps): ReactElement | null {
    const panelRef = useRef<HTMLDivElement | null>(null);
    useModalPresence(props.open);
    const trapTab = useDialogFocus(props.open, panelRef);
    const opened: PhoneSheetDetent = props.detent ?? 'medium';
    const [detent, setDetent] = useState<PhoneSheetDetent>(opened);
    const [drag, setDrag] = useState(0);
    const dragging = useRef<{ readonly pointerID: number; readonly y: number; readonly at: number; readonly height: number } | null>(null);

    // A sheet opens at its own detent every time, whatever the last opening was dragged to.
    useLayoutEffect(() => {
        if (props.open) setDetent(opened);
        setDrag(0);
        dragging.current = null;
    }, [props.open, opened]);

    // A drag interrupted by the sheet closing under it (a row tap elsewhere) leaves nothing behind.
    useEffect(() => () => {
        dragging.current = null;
    }, []);

    if (!props.open) return null;

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        trapTab(event);
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
    };

    const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
        // A button in the header is a button, not a handle.
        if ((event.target as Element | null)?.closest?.('button, a, input') !== null) return;
        if (event.button > 0) return;
        dragging.current = { pointerID: event.pointerId, y: event.clientY, at: Date.now(), height: panelRef.current?.getBoundingClientRect().height ?? 0 };
        try {
            event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
            // A pointer the browser has already released: the move and up still arrive.
        }
    };
    const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
        const start = dragging.current;
        if (start === null || start.pointerID !== event.pointerId) return;
        setDrag(event.clientY - start.y);
    };
    const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>): void => {
        const start = dragging.current;
        if (start === null || start.pointerID !== event.pointerId) return;
        dragging.current = null;
        const dy = event.clientY - start.y;
        const speed = dy / Math.max(1, Date.now() - start.at);
        const height = panelRef.current?.getBoundingClientRect().height ?? 0;
        setDrag(0);
        if (dy > 0 && (dy > Math.max(DETENT_DRAG_PX * 2, height * DISMISS_SHARE) || (speed > FLICK_SPEED && dy > 24))) {
            if (detent === 'large' && opened !== 'large' && dy < height * 0.5 && speed <= FLICK_SPEED) {
                setDetent(opened);
                return;
            }
            props.onClose();
            return;
        }
        if (dy < -DETENT_DRAG_PX && detent !== 'large') setDetent('large');
        else if (dy > DETENT_DRAG_PX && detent === 'large' && opened !== 'large') setDetent(opened);
    };

    const animate = dragging.current === null && !prefersReducedMotion();
    // Down moves the panel; up from a smaller detent grows it towards large, as far as the finger goes.
    const offset = Math.max(0, drag);
    const grow = detent !== 'large' && dragging.current !== null ? Math.max(0, -drag) : 0;
    const height = grow > 0 ? `${String((dragging.current?.height ?? 0) + grow)}px` : DETENT_HEIGHT[detent];

    return (
        <div data-testid={props.testID} data-phone-sheet-detent={detent} className="fixed inset-0 z-40 flex flex-col">
            {/* The scrim takes what the panel leaves, so a `fit` panel sits on the bottom edge. */}
            <div data-testid={`${props.testID}-scrim`} className="min-h-0 flex-1" style={{ background: phoneStyle.scrim }} onClick={props.onClose} />
            <div
                ref={panelRef}
                role="dialog"
                aria-modal="true"
                aria-label={props.label}
                tabIndex={-1}
                data-testid={`${props.testID}-panel`}
                className="flex shrink-0 flex-col overflow-hidden rounded-t-[26px] border-t outline-none"
                style={{
                    height,
                    maxHeight: DETENT_HEIGHT.large,
                    transform: offset > 0 ? `translateY(${String(offset)}px)` : undefined,
                    transition: animate ? 'transform 180ms ease-out, height 200ms ease-out' : 'none',
                    background: phoneStyle.raised,
                    borderColor: phoneStyle.raisedBorder,
                    color: tokens.textPrimary,
                    boxShadow: '0 -16px 40px rgba(0, 0, 0, 0.45)',
                    paddingBottom: PHONE_BOTTOM_GUTTER,
                    paddingLeft: PHONE_SAFE_AREA.left,
                    paddingRight: PHONE_SAFE_AREA.right
                }}
                onKeyDown={onKeyDown}
            >
                <div
                    data-testid={`${props.testID}-handle`}
                    className="flex shrink-0 flex-col"
                    style={{ touchAction: 'none', cursor: 'grab' }}
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={onPointerEnd}
                    onPointerCancel={onPointerEnd}
                >
                    <div className="flex h-[20px] shrink-0 items-center justify-center" aria-hidden>
                        <span data-testid={`${props.testID}-grabber`} className="block h-[5px] w-[40px] rounded-[3px]" style={{ background: phoneStyle.raisedBorder }} />
                    </div>
                    {props.header === undefined && props.closeControl === false ? null : (
                        <div className="flex min-h-[44px] shrink-0 items-center gap-2 pr-[6px] pl-[18px]">
                            <div className="min-w-0 flex-1">{props.header}</div>
                            {props.closeControl === false ? null : (
                                <IconButton testID={`${props.testID}-close`} label="Close" onClick={props.onClose}>
                                    <PhoneGlyph name="x" size={20} weight={2} />
                                </IconButton>
                            )}
                        </div>
                    )}
                </div>
                <div data-testid={`${props.testID}-body`} className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
                    {props.children}
                </div>
                {props.footer}
            </div>
        </div>
    );
}
