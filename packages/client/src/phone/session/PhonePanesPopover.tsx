/**
 * The Panes popover (the owner's "G with the swipe header", 2026-12-11; mocks `ToolbarPanes` and
 * `PinnedGridTabs` in kelpi-docs `mobile-ui-rebuild/mocks-pinned-workspace/`): the workspace's
 * panes, one tap from the toolbar's Panes button. It took them out of the switcher sheet, where
 * the "This workspace" chip row was often scrolled off the top.
 *
 *   ┌──────────────────────────────────────────┐
 *   │ MOBILE-UI · 5 PANES            [▥]  [+]  │   Layout (Show layout), + (the actions)
 *   │ [MAIN 3] [┆TESTS 2┆] [┆● REVIEW 3┆]      │   tab pills, only with more than one tab
 *   │ [◆ Claude      ] [◆ Codex       ]        │   a two-column grid of 52 pt tiles
 *   │ [  Here · working] [  ● needs you]       │
 *   └──────────────────────────────▼───────────┘   the caret, on the Panes button
 *
 * A card anchored right above the toolbar, drawn INSIDE it (`PhoneSessionToolbar`'s
 * `panesPopover`), so its scrim covers everything above the toolbar and leaves the toolbar itself
 * in reach: Back there is one step back, which closes this first, as the system's Back does.
 *
 *   - **A level of the stack.** The shell opens it as the `panes` sheet, so it owns one history
 *     entry (`nav-history.ts`) and Back closes it. It also closes on a scrim tap, on Escape, and
 *     after a pane is picked. Anything it opens (a tab's actions, Services, New) takes its place.
 *   - **The label row.** "mobile-ui · 5 panes", every pane across the tabs; then Layout and +. +
 *     shows + Agent, + Terminal, + Tab and, where this host's services can be read, Services: the
 *     switcher's + row, moved here.
 *   - **Tabs.** With more than one tab, a pill per tab in the tabs' own order (never reordered):
 *     this tab selected as it opens, lit where it stands,
 *     the others dashed, each with its pane count and the needs-you dot when a pane in it (other
 *     than the one on screen) needs the person. A pill FILTERS the grid to its tab; it never
 *     switches tabs by itself, so looking costs nothing. Its long press opens the tab's actions.
 *   - **Tiles.** Two columns of 52 pt tiles: the pane's type glyph (`parts.tsx` `paneTypeGlyph`),
 *     its name (`naming.ts`), and a status word in its kind's colour ("needs you", "working",
 *     "idle 4m"; `workspace-panes.ts`, which reads no screen). The pane on screen is the filled
 *     light tile, "Here · …". A tap shows the pane (selecting its tab first when that is not the
 *     tab on screen); a long press opens its tab's actions. Many panes scroll inside the card,
 *     which is capped at half the viewport.
 *
 * It writes nothing itself: every control is a callback the shell owns, so a pane picked here, in
 * Search or in the Inbox takes one path.
 */

import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';

import type { WorkspaceState } from '@kelpi/daemon/store';

import { useModalPresence } from '../../chrome/modal-presence';
import { tokens } from '../../chrome/tokens';
import type { WorkspaceTabView } from '../../chrome/workspace-tabs';
import { useWaitClock, type PhoneAttention } from '../attention';
import { PhoneGlyph } from '../glyphs';
import { Chip, PHONE_STATUS, StatusDot, useLongPress, type PhoneStatusKind } from '../kit';
import { phonePaneName } from '../naming';
import { paneTypeGlyph } from '../parts';
import { phoneStyle } from '../style';
import { useDialogFocus } from '../ui';
import { needsYouElsewhere, workspacePaneKind, workspacePanesInOrder, workspacePaneWord, type PhoneWorkspacePane } from './workspace-panes';

/** The card's tallest: half the viewport (dvh: the viewport as it is now, as `kit/Sheet.tsx` says why). */
export const PANES_POPOVER_MAX_HEIGHT = '50dvh';
/** The card's inset from the screen's sides, and its gap above the toolbar (the mock's 10 px). */
const CARD_INSET_PX = 10;
/** The caret's side: a square turned 45 degrees, half of it under the card's edge. */
const CARET_PX = 14;

export interface PhonePanesPopoverProps {
    /** The host the session is on (the attention model's keys are `host/pane`). */
    readonly hostKey: string;
    readonly workspace: WorkspaceState;
    readonly tabs: readonly WorkspaceTabView[];
    readonly attention: PhoneAttention;
    readonly shownPaneID: string | null;
    readonly homeDirectory: string;
    /** Services on this workspace, or null when the host on screen cannot say (a paired host). */
    readonly services: number | null;
    /** The Panes button's centre, from the toolbar's left edge (`PhoneSessionToolbar`); null: centred. */
    readonly caretX: number | null;
    readonly onClose: () => void;
    /** Show a pane; `tabID` when it is in a tab that is not on screen, which is selected first. */
    readonly onPane: (paneID: string, tabID: string | null) => void;
    readonly onTabMenu: (tab: WorkspaceTabView) => void;
    readonly onShowLayout: () => void;
    readonly onNewAgent: () => void;
    readonly onNewTerminal: () => void;
    readonly onNewTab: () => void;
    readonly onServices: () => void;
}

function plural(count: number, one: string): string {
    return `${String(count)} ${one}${count === 1 ? '' : 's'}`;
}

/** The kind's colours on a tile: a tint for what needs the person, the raised surface otherwise. */
function tileColours(kind: PhoneStatusKind, current: boolean): { readonly background: string; readonly border: string; readonly well: string; readonly glyph: string; readonly word: string } {
    if (current) {
        // The filled light tile (the switcher's selected chip, the mock's "Here").
        return {
            background: tokens.textPrimary,
            border: tokens.textPrimary,
            well: `color-mix(in srgb, ${tokens.windowBackground} 14%, ${tokens.textPrimary})`,
            glyph: tokens.windowBackground,
            word: `color-mix(in srgb, ${tokens.windowBackground} 72%, ${tokens.textPrimary})`
        };
    }
    const style = PHONE_STATUS[kind];
    if (style.needsYou) {
        return {
            background: `color-mix(in srgb, ${style.color} 10%, ${tokens.windowBackground})`,
            border: `color-mix(in srgb, ${style.color} 32%, ${tokens.windowBackground})`,
            well: `color-mix(in srgb, ${style.color} 22%, ${tokens.windowBackground})`,
            glyph: style.color,
            word: style.color
        };
    }
    return {
        background: phoneStyle.raised,
        border: phoneStyle.raisedBorder,
        well: phoneStyle.selected,
        glyph: tokens.textSecondary,
        word: kind === 'idle' ? tokens.textSecondary : style.color
    };
}

function PaneTile(props: {
    readonly entry: PhoneWorkspacePane;
    readonly kind: PhoneStatusKind;
    readonly word: string;
    readonly current: boolean;
    readonly homeDirectory: string;
    readonly onClick: () => void;
    readonly onTabMenu: () => void;
}): ReactElement {
    const { pane } = props.entry;
    const longPress = useLongPress(props.onTabMenu);
    const name = phonePaneName(pane, props.homeDirectory).name;
    const colours = tileColours(props.kind, props.current);
    const status = props.current ? `Here · ${props.word}` : props.word;
    return (
        <button
            type="button"
            data-testid={`phone-pane-show-${pane.id}`}
            data-current={props.current ? 'true' : 'false'}
            data-shown={props.current ? 'true' : 'false'}
            data-pane-type={pane.type}
            data-status-kind={props.kind}
            aria-current={props.current ? 'true' : undefined}
            aria-label={`${name}, ${props.word}${props.current ? ', on screen' : ''}`}
            className="flex h-[52px] min-w-0 items-center gap-[10px] rounded-[14px] border px-[10px] text-left"
            style={
                {
                    background: colours.background,
                    borderColor: colours.border,
                    color: props.current ? tokens.windowBackground : tokens.textPrimary,
                    WebkitTouchCallout: 'none',
                    userSelect: 'none'
                } as CSSProperties
            }
            {...longPress.handlers}
            onContextMenu={(event) => {
                event.preventDefault();
                if (longPress.consumed()) return;
                props.onTabMenu();
            }}
            onClick={() => {
                if (longPress.consumed()) return;
                props.onClick();
            }}
        >
            <span aria-hidden className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[9px]" style={{ background: colours.well, color: colours.glyph }}>
                <PhoneGlyph name={paneTypeGlyph(pane)} size={15} weight={2.2} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[14px] font-semibold" data-testid={`phone-pane-show-${pane.id}-name`}>
                    {name}
                </span>
                <span className="mt-[2px] flex min-w-0 items-center gap-[5px] text-[12px] font-semibold whitespace-nowrap" style={{ color: colours.word }} data-testid={`phone-pane-show-${pane.id}-word`}>
                    {props.current || props.kind === 'idle' ? null : <StatusDot kind={props.kind} size={7} />}
                    <span className="truncate">{status}</span>
                </span>
            </span>
        </button>
    );
}

function TabPill(props: {
    readonly tab: WorkspaceTabView;
    readonly selected: boolean;
    readonly needsYou: boolean;
    readonly onClick: () => void;
    readonly onLongPress: () => void;
}): ReactElement {
    const { tab } = props;
    const longPress = useLongPress(props.onLongPress);
    const needs = props.needsYou ? ', a pane in it needs you' : '';
    return (
        <button
            type="button"
            data-testid={`phone-panes-tab-${tab.id}`}
            data-active={tab.active ? 'true' : 'false'}
            data-selected={props.selected ? 'true' : 'false'}
            data-needs-you={props.needsYou ? 'true' : 'false'}
            aria-pressed={props.selected}
            aria-label={`${tab.active ? 'This tab' : 'Tab'} ${tab.title}, ${plural(tab.paneCount, 'pane')}${needs}. Long press for its actions`}
            className="flex h-[44px] max-w-[200px] shrink-0 items-center gap-[7px] rounded-full border px-[14px] text-[12px] font-bold tracking-[0.05em] whitespace-nowrap uppercase"
            style={
                {
                    background: props.selected ? phoneStyle.selected : 'transparent',
                    borderStyle: props.selected ? 'solid' : 'dashed',
                    borderColor: props.selected ? phoneStyle.raisedBorder : props.needsYou ? phoneStyle.needsYouBorder : phoneStyle.cardBorder,
                    color: props.selected ? tokens.textPrimary : tokens.textSecondary,
                    WebkitTouchCallout: 'none',
                    userSelect: 'none'
                } as CSSProperties
            }
            {...longPress.handlers}
            onContextMenu={(event) => {
                event.preventDefault();
                if (longPress.consumed()) return;
                props.onLongPress();
            }}
            onClick={() => {
                if (longPress.consumed()) return;
                props.onClick();
            }}
        >
            {props.needsYou ? <StatusDot kind="question" size={7} /> : null}
            <span className="min-w-0 truncate">{tab.title}</span>
            <span style={{ color: tokens.textTertiary }}>{tab.paneCount}</span>
        </button>
    );
}

/** A 44 pt round button in the label row (Layout, +). */
function RoundButton(props: { readonly testID: string; readonly label: string; readonly pressed?: boolean; readonly onClick: () => void; readonly children: ReactNode }): ReactElement {
    const on = props.pressed === true;
    return (
        <button
            type="button"
            data-testid={props.testID}
            aria-label={props.label}
            aria-expanded={props.pressed}
            className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full border"
            style={{
                background: on ? tokens.textPrimary : phoneStyle.raised,
                borderColor: on ? tokens.textPrimary : phoneStyle.raisedBorder,
                color: on ? tokens.windowBackground : tokens.textPrimary
            }}
            onClick={props.onClick}
        >
            {props.children}
        </button>
    );
}

export function PhonePanesPopover(props: PhonePanesPopoverProps): ReactElement {
    const { workspace } = props;
    const now = useWaitClock();
    const cardRef = useRef<HTMLDivElement | null>(null);
    const gridRef = useRef<HTMLDivElement | null>(null);
    useModalPresence(true);
    const trapTab = useDialogFocus(true, cardRef);
    const [actionsOpen, setActionsOpen] = useState(false);

    const activeTab = props.tabs.find((tab) => tab.active) ?? props.tabs[0] ?? null;
    // The tabs in their own order, always: the chosen one is lit where it stands, as the pane on
    // screen is among the tiles, so a pill never moves under the thumb between openings.
    const pills = props.tabs;
    const severalTabs = props.tabs.length > 1;
    const [chosenTabID, setChosenTabID] = useState<string | null>(null);
    const selectedTab = props.tabs.find((tab) => tab.id === chosenTabID) ?? activeTab;

    const all = workspacePanesInOrder(workspace, props.tabs);
    const shown = severalTabs && selectedTab !== null ? all.filter((entry) => entry.tab.id === selectedTab.id) : all;
    const elsewhere = needsYouElsewhere(props.attention, props.hostKey, workspace.id, props.shownPaneID);

    // As it opens: the pane on screen in view, when many panes put it past the card's fold.
    useLayoutEffect(() => {
        const tile = gridRef.current?.querySelector('[data-current="true"]');
        if (tile instanceof HTMLElement && typeof tile.scrollIntoView === 'function') tile.scrollIntoView({ block: 'nearest' });
    }, []);

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        trapTab(event);
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
    };

    // The caret on the Panes button, kept inside the card's rounded corners.
    const caretLeft = props.caretX === null ? null : Math.max(CARD_INSET_PX + 18, props.caretX) - CARD_INSET_PX - CARET_PX / 2;

    return (
        <>
            {/* Everything above the toolbar; the toolbar stays in reach (Back is one step back). */}
            <div
                aria-hidden
                data-testid="phone-panes-scrim"
                className="absolute right-0 bottom-full left-0 z-[35]"
                style={{ height: '100dvh', background: phoneStyle.scrim }}
                onClick={props.onClose}
            />
            <div
                ref={cardRef}
                role="dialog"
                aria-modal="true"
                aria-label={`Panes in ${workspace.name}`}
                tabIndex={-1}
                data-testid="phone-panes"
                data-tab-id={selectedTab?.id ?? ''}
                className="absolute bottom-full z-[36] flex flex-col rounded-[20px] border px-3 pt-2 pb-3 outline-none"
                style={{
                    left: CARD_INSET_PX,
                    right: CARD_INSET_PX,
                    marginBottom: CARD_INSET_PX,
                    maxHeight: PANES_POPOVER_MAX_HEIGHT,
                    background: phoneStyle.card,
                    borderColor: phoneStyle.raisedBorder,
                    color: tokens.textPrimary,
                    boxShadow: '0 18px 40px rgba(0, 0, 0, 0.55)'
                }}
                onKeyDown={onKeyDown}
            >
                <div className="mb-1 flex h-[44px] shrink-0 items-center gap-2 pl-1">
                    <h3 data-testid="phone-panes-label" className="m-0 min-w-0 flex-1 truncate text-[12.5px] font-bold tracking-[0.06em] uppercase" style={{ color: tokens.textTertiary }}>
                        {`${workspace.name} · ${plural(all.length, 'pane')}`}
                    </h3>
                    <RoundButton testID="phone-panes-layout" label="Show layout" onClick={props.onShowLayout}>
                        <PhoneGlyph name="layout" size={16} weight={2.1} />
                    </RoundButton>
                    <RoundButton
                        testID="phone-panes-more"
                        label={actionsOpen ? 'Hide the actions' : `New agent, terminal or tab${props.services === null ? '' : ', and services'}`}
                        pressed={actionsOpen}
                        onClick={() => setActionsOpen((open) => !open)}
                    >
                        <PhoneGlyph name="plus" size={16} weight={2.4} />
                    </RoundButton>
                </div>
                {actionsOpen ? (
                    // Wrapped, not scrolled: an action off the edge of a row is an action nobody finds.
                    <div data-testid="phone-panes-actions" className="flex shrink-0 flex-wrap gap-[6px] pb-2">
                        <Chip testID="phone-panes-new-agent" onClick={props.onNewAgent}>
                            + Agent
                        </Chip>
                        <Chip testID="phone-panes-new-terminal" onClick={props.onNewTerminal}>
                            + Terminal
                        </Chip>
                        <Chip testID="phone-panes-new-tab" onClick={props.onNewTab}>
                            + Tab
                        </Chip>
                        {props.services === null ? null : (
                            <Chip testID="phone-panes-services" onClick={props.onServices} count={props.services > 0 ? props.services : undefined}>
                                Services
                            </Chip>
                        )}
                    </div>
                ) : null}
                {severalTabs ? (
                    <div
                        role="group"
                        aria-label="Tabs"
                        data-testid="phone-panes-tabs"
                        className="-mx-3 mb-2 flex shrink-0 gap-2 overflow-x-auto px-3"
                        style={{ scrollbarWidth: 'none', overscrollBehaviorX: 'contain' }}
                    >
                        {pills.map((tab) => (
                            <TabPill
                                key={tab.id}
                                tab={tab}
                                selected={tab.id === selectedTab?.id}
                                needsYou={tab.paneIDs.some((id) => elsewhere.has(id))}
                                onClick={() => setChosenTabID(tab.id)}
                                onLongPress={() => props.onTabMenu(tab)}
                            />
                        ))}
                    </div>
                ) : null}
                <div
                    ref={gridRef}
                    role="group"
                    aria-label={severalTabs && selectedTab !== null ? `Panes in ${selectedTab.title}` : 'Panes'}
                    data-testid="phone-panes-grid"
                    className="grid min-h-0 shrink grid-cols-2 gap-2 overflow-y-auto overscroll-contain"
                >
                    {shown.map((entry) => {
                        const kind = workspacePaneKind(props.attention, props.hostKey, entry.pane, workspace.muted);
                        return (
                            <PaneTile
                                key={entry.pane.id}
                                entry={entry}
                                kind={kind}
                                word={workspacePaneWord(kind, entry.pane, now)}
                                current={entry.pane.id === props.shownPaneID}
                                homeDirectory={props.homeDirectory}
                                onClick={() => props.onPane(entry.pane.id, entry.tab.active ? null : entry.tab.id)}
                                onTabMenu={() => props.onTabMenu(entry.tab)}
                            />
                        );
                    })}
                </div>
                {caretLeft === null ? null : (
                    <i
                        aria-hidden
                        data-testid="phone-panes-caret"
                        className="absolute block"
                        style={{
                            bottom: -CARET_PX / 2,
                            left: caretLeft,
                            width: CARET_PX,
                            height: CARET_PX,
                            background: phoneStyle.card,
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
