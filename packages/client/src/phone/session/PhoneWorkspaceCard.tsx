/**
 * The workspace's actions over the toolbar (the mock `Pill`, 2026-12-11): what a long press on the
 * session pill (or a right-click on it) opens. The workspace-level twin of the Panes popover, and
 * built the same way:
 *
 *   ┌──────────────────────────────────────────┐
 *   │ [P] paddock                          [x] │   the avatar, the name, "main · 3 tabs · Claude"
 *   │ ┌──────────────────────────────────────┐ │
 *   │ │ New agent here                       │ │   the rows of the list's long-press sheet,
 *   │ │ Rename                               │ │   less Open (`workspaces/workspace-actions.ts`)
 *   │ │ Mute                                 │ │
 *   │ └──────────────────────────────────────┘ │
 *   │ [         Delete workspace             ] │   red, at the foot
 *   └─────────────▼────────────────────────────┘   the caret, on the pill
 *
 *   - **A level of the stack.** The shell opens it as the `workspace-card` sheet, so it owns one
 *     history entry (`nav-history.ts`) and Back closes it; so do a scrim tap, Escape and its own
 *     close. A row that opens something (New, Rename, Delete's confirmation) takes its place.
 *   - **Inside the toolbar.** Drawn through `PhoneSessionToolbar`'s `workspaceCard`, so its scrim
 *     covers everything above the toolbar and leaves the toolbar in reach.
 *
 * It writes nothing itself: the rows are the builder's, over the workspace's own host runtime.
 */

import { useRef, type KeyboardEvent, type ReactElement } from 'react';

import type { WorkspaceState } from '@kelpi/daemon/store';

import { useModalPresence } from '../../chrome/modal-presence';
import type { ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import { PhoneGlyph } from '../glyphs';
import { Avatar, IconButton } from '../kit';
import { PhoneMenuList, type PhoneMenuItem } from '../PhoneMenuSheet';
import { phoneStyle } from '../style';
import { useDialogFocus } from '../ui';

/** The card's inset from the screen's sides, and its gap above the toolbar (as the Panes popover's). */
const CARD_INSET_PX = 10;
/** The caret's side: a square turned 45 degrees, half of it under the card's edge. */
const CARET_PX = 14;

export interface PhoneWorkspaceCardProps {
    readonly workspace: WorkspaceState;
    /** "main · 3 tabs · Claude", and the host's name when the phone knows more than one. */
    readonly subtitle: string;
    readonly bucket: ChromeBucket;
    readonly items: readonly PhoneMenuItem[];
    /** The pill's centre, from the toolbar's left edge (`PhoneSessionToolbar`); null: no caret. */
    readonly caretX: number | null;
    readonly onClose: () => void;
}

export function PhoneWorkspaceCard(props: PhoneWorkspaceCardProps): ReactElement {
    const { workspace } = props;
    const cardRef = useRef<HTMLDivElement | null>(null);
    useModalPresence(true);
    const trapTab = useDialogFocus(true, cardRef);

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        trapTab(event);
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
    };

    // The caret on the pill, kept inside the card's rounded corners.
    const caretLeft = props.caretX === null ? null : Math.max(CARD_INSET_PX + 18, props.caretX) - CARD_INSET_PX - CARET_PX / 2;

    return (
        <>
            {/* Everything above the toolbar; the toolbar stays in reach (Back is one step back). */}
            <div
                aria-hidden
                data-testid="phone-workspace-card-scrim"
                className="absolute right-0 bottom-full left-0 z-[35]"
                style={{ height: '100dvh', background: phoneStyle.scrim }}
                onClick={props.onClose}
            />
            <div
                ref={cardRef}
                role="dialog"
                aria-modal="true"
                aria-label={`${workspace.name} actions`}
                tabIndex={-1}
                data-testid="phone-workspace-card"
                data-workspace-id={workspace.id}
                className="absolute bottom-full z-[36] flex flex-col rounded-[20px] border px-3 pt-2 pb-3 outline-none"
                style={{
                    left: CARD_INSET_PX,
                    right: CARD_INSET_PX,
                    marginBottom: CARD_INSET_PX,
                    background: phoneStyle.raised,
                    borderColor: phoneStyle.raisedBorder,
                    color: tokens.textPrimary,
                    boxShadow: '0 18px 40px rgba(0, 0, 0, 0.55)'
                }}
                onKeyDown={onKeyDown}
            >
                <div className="mb-2 flex min-h-[48px] shrink-0 items-center gap-3 pl-1" data-testid="phone-workspace-card-head">
                    <Avatar workspace={workspace} bucket={props.bucket} size={34} />
                    <span className="flex min-w-0 flex-1 flex-col gap-[1px]">
                        <span className="truncate text-[16px] font-semibold">{workspace.name}</span>
                        {props.subtitle.length === 0 ? null : (
                            <span className="truncate text-[12.5px]" style={{ color: tokens.textSecondary }}>
                                {props.subtitle}
                            </span>
                        )}
                    </span>
                    <IconButton testID="phone-workspace-card-close" label="Close" onClick={props.onClose}>
                        <PhoneGlyph name="x" size={20} weight={2} />
                    </IconButton>
                </div>
                <PhoneMenuList items={props.items} testID="phone-workspace-card" onClose={props.onClose} />
                {caretLeft === null ? null : (
                    <i
                        aria-hidden
                        data-testid="phone-workspace-card-caret"
                        className="absolute block"
                        style={{
                            bottom: -CARET_PX / 2,
                            left: caretLeft,
                            width: CARET_PX,
                            height: CARET_PX,
                            background: phoneStyle.raised,
                            borderRight: `1px solid ${phoneStyle.raisedBorder}`,
                            borderBottom: `1px solid ${phoneStyle.raisedBorder}`,
                            transform: 'rotate(45deg)'
                        }}
                    />
                )}
            </div>
        </>
    );
}
