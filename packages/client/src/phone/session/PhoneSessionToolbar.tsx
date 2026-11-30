/**
 * The session's toolbar (DESIGN.md §3.4, prototype `Approve` and `Running`), 52 pt at the bottom
 * where the thumb is:
 *
 *   [ < ]  [ (A) api: grazing days  • •  ^ ]  [ Next 2 > ]
 *
 *   Back     one step back: to the root the session was opened from
 *   pill     where the session is: the workspace's avatar and name, and a dot per pane in the tab
 *            on screen. A tap opens the switcher sheet; a sideways swipe ON THE PILL steps to the
 *            neighbouring pane (never on the canvas: a terminal's touch is its own, and the
 *            screen's edges are the system's back gesture)
 *   Next     straight to the next waiting pane, oldest wait first, counting how many others wait;
 *            "Inbox" when nothing else does
 *
 * It replaces the location bar, the strip's pager and the attention pill (the rebuild's audit,
 * findings 1 and 2). While the software keyboard is up the shell takes it away (`keyboard.ts`).
 */

import { useRef, type ReactElement, type TouchEvent } from 'react';

import type { WorkspaceState } from '@kelpi/daemon/store';

import type { ChromeBucket } from '../../chrome/theme';
import { TOAST_FLOOR_ATTR } from '../../chrome/toast-floor';
import { tokens } from '../../chrome/tokens';
import { PhoneGlyph } from '../glyphs';
import { Avatar, type PhoneStatusKind } from '../kit';
import { phoneStyle } from '../style';

/** The toolbar's height (DESIGN.md §3.4). */
export const PHONE_SESSION_TOOLBAR_PX = 52;
/** More panes than this and the pill says "3/12" instead of dots. */
const MAX_PANE_DOTS = 6;
/** How far a finger travels sideways on the pill before it is a swipe to the next pane. */
const SWIPE_MIN_PX = 40;

export interface PhoneToolbarDot {
    readonly paneID: string;
    readonly current: boolean;
    readonly kind: PhoneStatusKind;
}

export interface PhoneSessionToolbarProps {
    /** Where Back goes, in words, for its label: "Inbox", "Workspaces". */
    readonly backTo: string;
    readonly onBack: () => void;
    readonly workspace: Pick<WorkspaceState, 'name' | 'color' | 'icon'> | null;
    readonly workspaceLabel: string;
    readonly bucket: ChromeBucket;
    /** One per pane in the tab on screen, in layout order. */
    readonly dots: readonly PhoneToolbarDot[];
    readonly switcherOpen: boolean;
    readonly onSwitcher: () => void;
    readonly onStep: (delta: 1 | -1) => void;
    /** How many OTHER panes wait; 0 turns Next into "Inbox". */
    readonly nextCount: number;
    readonly onNext: () => void;
}

function Dots(props: { readonly dots: readonly PhoneToolbarDot[] }): ReactElement | null {
    if (props.dots.length < 2) return null;
    const at = props.dots.findIndex((dot) => dot.current);
    if (props.dots.length > MAX_PANE_DOTS) {
        return (
            <span data-testid="phone-switcher-dots" className="shrink-0 text-[12px] tabular-nums" style={{ color: tokens.textSecondary }}>
                {`${String(at + 1)}/${String(props.dots.length)}`}
            </span>
        );
    }
    return (
        <span data-testid="phone-switcher-dots" aria-hidden className="flex shrink-0 items-center gap-[4px]">
            {props.dots.map((dot) => (
                <i
                    key={dot.paneID}
                    data-current={dot.current ? 'true' : 'false'}
                    className="block h-[5px] w-[5px] rounded-[3px]"
                    style={{
                        background: dot.current
                            ? tokens.textPrimary
                            : dot.kind === 'permission' || dot.kind === 'question'
                              ? phoneStyle.needsYou
                              : tokens.textTertiary
                    }}
                />
            ))}
        </span>
    );
}

export function PhoneSessionToolbar(props: PhoneSessionToolbarProps): ReactElement {
    const swipe = useRef<{ readonly x: number; readonly y: number } | null>(null);
    /** A swipe just stepped: the click its touchend becomes is not a tap that opens the sheet. */
    const swiped = useRef(false);
    const onTouchStart = (event: TouchEvent<HTMLButtonElement>): void => {
        const touch = event.touches[0];
        swiped.current = false;
        swipe.current = touch === undefined || props.dots.length < 2 ? null : { x: touch.clientX, y: touch.clientY };
    };
    const onTouchEnd = (event: TouchEvent<HTMLButtonElement>): void => {
        const start = swipe.current;
        swipe.current = null;
        const touch = event.changedTouches[0];
        if (start === null || touch === undefined) return;
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        swiped.current = true;
        props.onStep(dx < 0 ? 1 : -1);
    };
    const at = props.dots.findIndex((dot) => dot.current);
    const where = props.dots.length > 1 ? `, pane ${String(at + 1)} of ${String(props.dots.length)}` : '';
    const nothingElse = props.nextCount === 0;
    return (
        <nav
            aria-label="Session"
            data-testid="phone-session-toolbar"
            {...{ [TOAST_FLOOR_ATTR]: '' }}
            className="flex shrink-0 items-center gap-[6px] border-t px-3"
            style={{ height: PHONE_SESSION_TOOLBAR_PX, borderColor: tokens.divider, background: phoneStyle.sunken }}
        >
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
                aria-label={`${props.workspaceLabel}${where}. Switch`}
                aria-haspopup="dialog"
                aria-expanded={props.switcherOpen}
                data-pane-id={props.dots.find((dot) => dot.current)?.paneID ?? ''}
                className="flex h-[44px] min-w-0 flex-1 items-center gap-2 rounded-full border pr-3 pl-[6px]"
                style={{ background: phoneStyle.bar, borderColor: phoneStyle.barBorder, color: tokens.textPrimary, touchAction: 'pan-y' }}
                onTouchStart={onTouchStart}
                onTouchEnd={onTouchEnd}
                onClick={() => {
                    if (swiped.current) {
                        swiped.current = false;
                        return;
                    }
                    props.onSwitcher();
                }}
            >
                {props.workspace === null ? (
                    <span aria-hidden className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full" style={{ background: phoneStyle.well, color: tokens.textSecondary }}>
                        <PhoneGlyph name="layout" size={16} />
                    </span>
                ) : (
                    <Avatar workspace={props.workspace} bucket={props.bucket} size={30} shape="circle" />
                )}
                <span className="min-w-0 flex-1 truncate text-left text-[14px] font-semibold" data-testid="phone-switcher-pill-title">
                    {props.workspaceLabel}
                </span>
                <Dots dots={props.dots} />
                <span className="flex shrink-0" style={{ color: tokens.textSecondary }}>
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
