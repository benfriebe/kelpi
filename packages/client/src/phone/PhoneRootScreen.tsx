/**
 * The frame both roots are drawn in (DESIGN.md §3.1): the safe area, a 30/700 title with an
 * optional button on its right, then a scrolling body that leaves room at its foot for the
 * floating bottom bar, so the last row can always be scrolled clear of it.
 *
 * The roots' INSIDES are their own files (`inbox/PhoneInbox.tsx`, `workspaces/PhoneWorkspaces.tsx`);
 * this is only what they share, so the two cannot drift into two headers.
 *
 * The body scrolls vertically only. A Finished card slides sideways when it is swiped away
 * (`inbox/FinishedCard.tsx`), and a card on its way out must not widen the page into a sideways
 * scroll under the person's thumb.
 */

import type { ReactElement, ReactNode } from 'react';

import { tokens } from '../chrome/tokens';
import { PHONE_BOTTOM_BAR_CLEARANCE } from './PhoneBottomBar';
import { PHONE_SAFE_AREA } from './ui';

export interface PhoneRootScreenProps {
    readonly testID: string;
    readonly title: string;
    /** A control on the title's right (Workspaces' Settings button). */
    readonly action?: ReactNode;
    readonly children: ReactNode;
}

export function PhoneRootScreen(props: PhoneRootScreenProps): ReactElement {
    return (
        <div
            data-testid={props.testID}
            className="h-full min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain"
            style={{ background: tokens.windowBackground, color: tokens.textPrimary, paddingBottom: PHONE_BOTTOM_BAR_CLEARANCE }}
        >
            {/* A plain block scroller: as a flex column its sections would shrink to fit. */}
            <div className="flex flex-col">
                <div className="flex h-[50px] shrink-0 items-center justify-between pr-2 pl-[18px]" style={{ marginTop: `max(${PHONE_SAFE_AREA.top}, 8px)` }}>
                    <h1 className="m-0 truncate text-[30px] font-bold tracking-[-0.02em]">{props.title}</h1>
                    {props.action}
                </div>
                {props.children}
            </div>
        </div>
    );
}
