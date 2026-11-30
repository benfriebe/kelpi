/**
 * The bar the two roots float over their lists (DESIGN.md §3.1, prototype `Main` and `HomeMore`):
 *
 *   [ Inbox (badge) | Workspaces ]  (Search)  (+ New)
 *
 * The roots are a segmented capsule, Inbox badged with how many things wait for the person (the
 * needs-you amber, so the badge never reads as the accent's "action"). Search is a circle, and New
 * is the screen's one primary action, the accent circle at the trailing end where the thumb rests.
 * The bar is on the roots only: a session has its own toolbar.
 *
 * Search and New are single callbacks (`onSearch`, `onNew`) the shell owns, so the task that
 * rebuilds those two flows (B4) replaces what they open without touching the bar.
 */

import type { ReactElement } from 'react';

import { TOAST_FLOOR_ATTR } from '../chrome/toast-floor';
import { tokens } from '../chrome/tokens';
import { PhoneGlyph } from './glyphs';
import type { PhoneRoot } from './nav';
import { phoneStyle } from './style';
import { PHONE_SAFE_AREA } from './ui';

/** The bar's height: a 58 pt capsule (DESIGN.md §5, corner targets at least 52 pt). */
export const PHONE_BOTTOM_BAR_HEIGHT_PX = 58;
/** Its gap from the bottom edge: the home indicator's inset, a little less where there is one. */
export const PHONE_BOTTOM_BAR_OFFSET = `max(calc(${PHONE_SAFE_AREA.bottom} - 6px), 16px)`;
/** What a root's list leaves at its foot so its last row scrolls clear of the bar. */
export const PHONE_BOTTOM_BAR_CLEARANCE = `calc(${PHONE_BOTTOM_BAR_OFFSET} + ${String(PHONE_BOTTOM_BAR_HEIGHT_PX + 28)}px)`;

export interface PhoneBottomBarProps {
    readonly root: PhoneRoot;
    readonly onRoot: (root: PhoneRoot) => void;
    /** Everything waiting for the person on every host: the Inbox's badge. */
    readonly waiting: number;
    readonly onSearch: () => void;
    readonly onNew: () => void;
}

function RootTab(props: { readonly root: PhoneRoot; readonly current: boolean; readonly label: string; readonly glyph: 'inbox' | 'sidebar'; readonly badge?: number; readonly onClick: () => void }): ReactElement {
    return (
        <button
            type="button"
            data-testid={`phone-root-${props.root}`}
            aria-current={props.current ? 'page' : undefined}
            aria-label={props.badge !== undefined && props.badge > 0 ? `${props.label}, ${String(props.badge)} waiting` : props.label}
            className="relative flex min-w-0 flex-1 flex-col items-center justify-center gap-[2px] rounded-full text-[11.5px] font-semibold"
            style={{ background: props.current ? phoneStyle.selected : 'transparent', color: props.current ? tokens.textPrimary : tokens.textSecondary }}
            onClick={props.onClick}
        >
            <PhoneGlyph name={props.glyph} size={22} weight={2} />
            {props.label}
            {props.badge !== undefined && props.badge > 0 ? (
                <span
                    aria-hidden
                    data-testid={`phone-root-${props.root}-badge`}
                    className="absolute top-[4px] left-1/2 ml-[6px] flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-[5px] text-[11px] font-bold"
                    style={{ background: phoneStyle.needsYou, color: '#0A0A0C' }}
                >
                    {props.badge > 99 ? '99+' : String(props.badge)}
                </span>
            ) : null}
        </button>
    );
}

export function PhoneBottomBar(props: PhoneBottomBarProps): ReactElement {
    const circle = 'flex shrink-0 items-center justify-center rounded-full border';
    return (
        <>
            {/* The list fades out under the bar, so a row passing beneath it never reads as part of it. */}
            <div
                aria-hidden
                className="pointer-events-none absolute right-0 bottom-0 left-0 h-[130px]"
                style={{ background: `linear-gradient(to bottom, transparent, color-mix(in srgb, ${tokens.windowBackground} 94%, transparent) 40%, ${tokens.windowBackground})` }}
            />
            <nav
                aria-label="Main"
                data-testid="phone-bottom-bar"
                {...{ [TOAST_FLOOR_ATTR]: '' }}
                className="absolute flex items-center gap-2"
                style={{ left: `calc(${PHONE_SAFE_AREA.left} + 12px)`, right: `calc(${PHONE_SAFE_AREA.right} + 12px)`, bottom: PHONE_BOTTOM_BAR_OFFSET }}
            >
                <div
                    className="flex min-w-0 flex-1 rounded-full border p-1"
                    style={{ height: PHONE_BOTTOM_BAR_HEIGHT_PX, background: phoneStyle.bar, borderColor: phoneStyle.barBorder, boxShadow: phoneStyle.shadow }}
                >
                    <RootTab root="inbox" label="Inbox" glyph="inbox" current={props.root === 'inbox'} badge={props.waiting} onClick={() => props.onRoot('inbox')} />
                    <RootTab root="workspaces" label="Workspaces" glyph="sidebar" current={props.root === 'workspaces'} onClick={() => props.onRoot('workspaces')} />
                </div>
                <button
                    type="button"
                    data-testid="phone-search"
                    aria-label="Search"
                    aria-haspopup="dialog"
                    className={circle}
                    style={{ width: PHONE_BOTTOM_BAR_HEIGHT_PX, height: PHONE_BOTTOM_BAR_HEIGHT_PX, background: phoneStyle.bar, borderColor: phoneStyle.barBorder, color: tokens.textSecondary, boxShadow: phoneStyle.shadow }}
                    onClick={props.onSearch}
                >
                    <PhoneGlyph name="search" size={22} weight={2} />
                </button>
                <button
                    type="button"
                    data-testid="phone-new"
                    aria-label="Start something new"
                    aria-haspopup="dialog"
                    className={circle}
                    style={{ width: PHONE_BOTTOM_BAR_HEIGHT_PX, height: PHONE_BOTTOM_BAR_HEIGHT_PX, background: phoneStyle.accentFill, borderColor: phoneStyle.accentFill, color: phoneStyle.onAccent, boxShadow: phoneStyle.shadow }}
                    onClick={props.onNew}
                >
                    <PhoneGlyph name="plus" size={24} weight={2.4} />
                </button>
            </nav>
        </>
    );
}
