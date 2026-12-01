/**
 * The switcher (DESIGN.md §3.5, rebuilt by device round 1, the owner's "Swipe pill + grouped
 * list"): every way to move from a session, in one sheet opened from the toolbar's pill. Quickly
 * switching between workspaces, and seeing how they are grouped, is what it is for. From the top:
 *
 *   - the path, as text: host › group › workspace, and the branch;
 *   - **Recent**: a strip of the last five workspaces this phone opened, across hosts, newest
 *     first, the one on screen left out (Search's own record, `search/recents.ts`), each with its
 *     avatar, its name and a status dot. One tap goes back, so two workspaces are one tap apart;
 *   - **This workspace**: a row of chips, one per pane (this tab's first, then each other tab's
 *     behind a chip naming the tab), with its name (`naming.ts`) and a status dot, the one on
 *     screen selected; a tab chip selects its tab, and its long press (or any of its panes')
 *     opens the tab's actions. Then **+**, which shows + Agent, + Terminal, + Tab, Services and
 *     Show layout;
 *   - **All workspaces**, grouped exactly as the sidebar groups them: the one list the
 *     Workspaces root draws too (`workspaces/PhoneWorkspaceList.tsx`), with a section per host
 *     only when there is more than one, the folds shared with the root, and the current workspace
 *     marked and scrolled into view as the sheet opens;
 *   - a field at the foot that opens Search.
 *
 * It writes nothing itself: every row is a callback the shell owns, so a pane picked here and one
 * picked from the Inbox take one path.
 */

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';

import type { WorkspaceState } from '@kelpi/daemon/store';

import type { StorageLike } from '../../app/config';
import type { ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import type { WorkspaceTabView } from '../../chrome/workspace-tabs';
import type { PaneModel } from '../../grid';
import { useWaitClock, type PhoneAttention } from '../attention';
import type { PhoneHostReading } from '../fleet';
import { PhoneGlyph } from '../glyphs';
import { Avatar, Chip, Sheet, StatusDot, paneStatusKind, useLongPress } from '../kit';
import type { PhoneHostModel } from '../model';
import { phonePaneName } from '../naming';
import { paneTypeGlyph } from '../parts';
import { readRecentPlaces, type PhoneRecentPlace } from '../search/recents';
import { phoneStyle } from '../style';
import { useGroupFolds } from '../workspaces/folds';
import { PhoneWorkspaceList, workspaceRowKind } from '../workspaces/PhoneWorkspaceList';

/** How many recent workspaces the strip shows. */
export const SWITCHER_RECENT_MAX = 5;

export interface PhoneSwitcherSheetProps {
    readonly open: boolean;
    readonly onClose: () => void;
    readonly fleet: readonly PhoneHostReading[];
    readonly attention: PhoneAttention;
    readonly bucket: ChromeBucket;
    /** The host the session is on, and its workspace. */
    readonly host: PhoneHostModel;
    readonly workspace: WorkspaceState;
    readonly groupName: string | null;
    readonly tabs: readonly WorkspaceTabView[];
    readonly shownPaneID: string | null;
    readonly homeDirectory: string;
    /** Services on this workspace, or null when the host on screen cannot say (a paired host). */
    readonly services: number | null;
    /** Where the recent places are kept (`search/recents.ts`, the shell's host storage). */
    readonly storage?: StorageLike | null | undefined;
    /** Show a pane; `tabID` when it is in a tab that is not on screen, which is selected first. */
    readonly onPane: (paneID: string, tabID: string | null) => void;
    readonly onTab: (tabID: string) => void;
    readonly onTabMenu: (tab: WorkspaceTabView) => void;
    /** Open a workspace's session on its focused pane, on any host: a row of the grouped list. */
    readonly onWorkspace: (hostKey: string, workspaceID: string) => void;
    /** A recent place: its workspace, on the pane it was left on. */
    readonly onRecent: (place: PhoneRecentPlace) => void;
    readonly onRetryHost?: ((hostKey: string) => void) | undefined;
    readonly onNewAgent: () => void;
    readonly onNewTerminal: () => void;
    readonly onNewTab: () => void;
    readonly onServices: () => void;
    readonly onShowLayout: () => void;
    readonly onSearch: () => void;
}

function Label(props: { readonly children: ReactNode; readonly testID?: string }): ReactElement {
    return (
        <div data-testid={props.testID} className="flex min-h-[30px] items-center gap-2 px-[6px] pt-[10px] pb-[6px]">
            <h3 className="m-0 min-w-0 truncate text-[12.5px] font-bold tracking-[0.06em] uppercase" style={{ color: tokens.textTertiary }}>
                {props.children}
            </h3>
        </div>
    );
}

/** A strip that scrolls sideways, edge to edge of the sheet. */
function Strip(props: { readonly testID: string; readonly label: string; readonly children: ReactNode; readonly bleedRight?: boolean }): ReactElement {
    return (
        <div
            role="group"
            aria-label={props.label}
            data-testid={props.testID}
            className={`flex gap-2 overflow-x-auto pb-1 ${props.bleedRight === false ? '-ml-3 pl-3' : '-mx-3 px-3'}`}
            style={{ scrollbarWidth: 'none', overscrollBehaviorX: 'contain' }}
        >
            {props.children}
        </div>
    );
}

/** One recent workspace: its avatar, its name and a status dot. */
function RecentChip(props: { readonly place: PhoneRecentPlace; readonly reading: PhoneHostReading | undefined; readonly attention: PhoneAttention; readonly bucket: ChromeBucket; readonly hostCount: number; readonly onOpen: () => void }): ReactElement {
    const { place, reading } = props;
    const workspace = reading?.workspaces.find((candidate) => candidate.id === place.workspaceID);
    const reachable = reading?.connection === 'connected';
    const kind = workspace === undefined ? 'idle' : workspaceRowKind(props.attention, place.host, workspace, reachable);
    const name = workspace?.name ?? place.workspaceName;
    const where = props.hostCount > 1 && reading !== undefined ? `, on ${reading.host.name}` : '';
    return (
        <button
            type="button"
            data-testid={`phone-switcher-recent-${place.workspaceID}`}
            data-host-key={place.host}
            data-status-kind={kind}
            aria-label={`${name}${where}${kind === 'idle' ? '' : `, ${kind}`}`}
            className="flex h-[44px] max-w-[190px] shrink-0 items-center gap-2 rounded-full border pr-[13px] pl-[6px] text-[13.5px] font-semibold"
            style={{ background: phoneStyle.raised, borderColor: phoneStyle.raisedBorder, color: tokens.textPrimary, opacity: reachable ? 1 : 0.55 }}
            onClick={props.onOpen}
        >
            <Avatar workspace={workspace ?? { name, color: 'gray', icon: null }} bucket={props.bucket} size={30} shape="circle" />
            <span className="min-w-0 truncate">{name}</span>
            {kind === 'idle' ? null : <StatusDot kind={kind} size={7} />}
        </button>
    );
}

/** A chip with a long press (a pane's, or a tab's): the kit's `Chip` has none. */
function PressChip(props: {
    readonly testID: string;
    readonly selected: boolean;
    readonly ariaLabel: string;
    readonly tone?: 'pane' | 'tab';
    readonly dataAttributes?: Readonly<Record<string, string>>;
    readonly onClick: () => void;
    readonly onLongPress: () => void;
    readonly children: ReactNode;
}): ReactElement {
    const longPress = useLongPress(props.onLongPress);
    const tab = props.tone === 'tab';
    return (
        <button
            type="button"
            data-testid={props.testID}
            data-current={props.selected ? 'true' : 'false'}
            aria-pressed={tab ? undefined : props.selected}
            aria-current={props.selected ? 'true' : undefined}
            aria-label={props.ariaLabel}
            {...props.dataAttributes}
            className={`flex h-[44px] max-w-[200px] shrink-0 items-center gap-[7px] rounded-full border px-[13px] whitespace-nowrap ${tab ? 'text-[12px] font-bold tracking-[0.05em] uppercase' : 'text-[13.5px] font-semibold'}`}
            style={
                {
                    background: props.selected ? tokens.textPrimary : tab ? 'transparent' : phoneStyle.raised,
                    borderColor: props.selected ? tokens.textPrimary : tab ? phoneStyle.cardBorder : phoneStyle.raisedBorder,
                    borderStyle: tab ? 'dashed' : 'solid',
                    color: props.selected ? tokens.windowBackground : tab ? tokens.textSecondary : tokens.textPrimary,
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
            {props.children}
        </button>
    );
}

function PaneChip(props: {
    readonly pane: PaneModel;
    readonly tab: WorkspaceTabView;
    readonly muted: boolean;
    readonly current: boolean;
    readonly homeDirectory: string;
    readonly onClick: () => void;
    readonly onTabMenu: () => void;
}): ReactElement {
    const { pane } = props;
    // The switcher reads no screens: a wait is a question here until its session names it.
    const kind = paneStatusKind(pane, undefined, props.muted);
    const name = phonePaneName(pane, props.homeDirectory).name;
    return (
        <PressChip
            testID={`phone-pane-show-${pane.id}`}
            selected={props.current}
            ariaLabel={`${name}${kind === 'idle' ? '' : `, ${kind}`}${props.current ? ', on screen' : ''}`}
            dataAttributes={{ 'data-shown': props.current ? 'true' : 'false', 'data-pane-type': pane.type, 'data-status-kind': kind }}
            onClick={props.onClick}
            onLongPress={props.onTabMenu}
        >
            <PhoneGlyph name={paneTypeGlyph(pane)} size={14} weight={2.2} />
            <span className="min-w-0 truncate">{name}</span>
            {kind === 'idle' ? null : <StatusDot kind={kind} size={7} />}
        </PressChip>
    );
}

export function PhoneSwitcherSheet(props: PhoneSwitcherSheetProps): ReactElement | null {
    const { workspace, host } = props;
    const now = useWaitClock();
    const folds = useGroupFolds(props.storage);
    const [actionsOpen, setActionsOpen] = useState(false);
    const shownPane = workspace.panes.find((pane) => pane.id === props.shownPaneID) ?? null;
    const branch = shownPane?.gitBranch ?? null;
    const byID = new Map(workspace.panes.map((pane) => [pane.id, pane]));
    const activeTab = props.tabs.find((tab) => tab.active) ?? null;
    // This tab's panes first, then each other tab's.
    const tabs = activeTab === null ? props.tabs : [activeTab, ...props.tabs.filter((tab) => tab !== activeTab)];
    const severalTabs = props.tabs.length > 1;

    // Recent: Search's record, the place on screen left out, and a workspace gone from a host that
    // answers (or a host the phone no longer knows) left out too.
    const recents = props.open
        ? // Left out, the page's own storage (`readRecentPlaces`' default), as the shell writes it.
          (props.storage === undefined ? readRecentPlaces() : readRecentPlaces(props.storage))
              .filter((place) => !(place.host === host.key && place.workspaceID === workspace.id))
              .filter((place) => {
                  const reading = props.fleet.find((entry) => entry.host.key === place.host);
                  if (reading === undefined) return false;
                  if (reading.connection === 'connected' && reading.known) return reading.workspaces.some((candidate) => candidate.id === place.workspaceID);
                  return true;
              })
              .slice(0, SWITCHER_RECENT_MAX)
        : [];

    // As the sheet opens: the pane on screen and the current workspace's row are scrolled into view.
    const body = useRef<HTMLDivElement | null>(null);
    useLayoutEffect(() => {
        if (!props.open) {
            setActionsOpen(false);
            return;
        }
        const root = body.current;
        if (root === null) return;
        const reveal = (element: Element | null, options: ScrollIntoViewOptions): void => {
            if (element instanceof HTMLElement && typeof element.scrollIntoView === 'function') element.scrollIntoView(options);
        };
        reveal(root.querySelector('[data-testid="phone-pane-list"] [data-current="true"]'), { block: 'nearest', inline: 'center' });
        reveal(root.querySelector('[data-testid="phone-switcher-list"] [data-current="true"]'), { block: 'nearest', inline: 'nearest' });
        // Once per opening: the person scrolls from there.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.open]);

    const path = (
        <div data-testid="phone-switcher-path" className="flex min-w-0 items-center gap-[6px] text-[13px]" style={{ color: tokens.textSecondary }}>
            <span className="min-w-0 truncate">
                {[host.name, props.groupName].filter((part) => part !== null).join(' › ')}
                {' › '}
                <b className="font-semibold" style={{ color: tokens.textPrimary }}>
                    {workspace.name}
                </b>
            </span>
            {branch === null || branch.length === 0 ? null : <span className="ml-auto max-w-[40%] shrink-0 truncate pl-2">{branch}</span>}
        </div>
    );

    const chips: ReactElement[] = [];
    for (const tab of tabs) {
        if (severalTabs) {
            chips.push(
                <PressChip
                    key={`tab-${tab.id}`}
                    testID={`phone-switcher-tab-${tab.id}`}
                    tone="tab"
                    selected={false}
                    ariaLabel={`${tab.active ? 'This tab' : 'Tab'} ${tab.title}, ${String(tab.paneCount)} pane${tab.paneCount === 1 ? '' : 's'}. Long press for its actions`}
                    dataAttributes={{ 'data-active': tab.active ? 'true' : 'false' }}
                    onClick={() => {
                        if (!tab.active) props.onTab(tab.id);
                    }}
                    onLongPress={() => props.onTabMenu(tab)}
                >
                    {tab.attention ? <StatusDot kind="question" size={6} /> : null}
                    {tab.title}
                </PressChip>
            );
        }
        for (const id of tab.paneIDs) {
            const pane = byID.get(id);
            if (pane === undefined) continue;
            chips.push(
                <PaneChip
                    key={pane.id}
                    pane={pane}
                    tab={tab}
                    muted={workspace.muted}
                    current={pane.id === props.shownPaneID}
                    homeDirectory={props.homeDirectory}
                    onClick={() => props.onPane(pane.id, tab.active ? null : tab.id)}
                    onTabMenu={() => props.onTabMenu(tab)}
                />
            );
        }
    }
    // + is pinned at the row's end, outside the strip's scroll, so it is reachable however many
    // panes the strip holds.
    const more = (
        <button
            key="more"
            type="button"
            data-testid="phone-switcher-more"
            aria-label={actionsOpen ? 'Hide the actions' : 'New agent, terminal or tab, services and the layout'}
            aria-expanded={actionsOpen}
            className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full border"
            style={{
                background: actionsOpen ? tokens.textPrimary : phoneStyle.raised,
                borderColor: actionsOpen ? tokens.textPrimary : phoneStyle.raisedBorder,
                color: actionsOpen ? tokens.windowBackground : tokens.textPrimary
            }}
            onClick={() => setActionsOpen((open) => !open)}
        >
            <PhoneGlyph name="plus" size={16} weight={2.4} />
        </button>
    );

    return (
        <Sheet
            open={props.open}
            label="Switch workspace, pane or tab"
            testID="phone-switcher"
            detent="medium"
            onClose={props.onClose}
            header={path}
            footer={
                <div className="shrink-0 px-3 pt-2 pb-3">
                    <button
                        type="button"
                        data-testid="phone-switcher-search"
                        className="flex h-[50px] w-full items-center gap-[10px] rounded-full border px-[18px] text-left text-[15.5px]"
                        style={{ background: phoneStyle.sunken, borderColor: phoneStyle.barBorder, color: tokens.textTertiary }}
                        onClick={props.onSearch}
                    >
                        <PhoneGlyph name="search" size={19} weight={2} />
                        Jump to any pane or workspace
                    </button>
                </div>
            }
        >
            <div ref={body} className="flex flex-col px-3">
                {recents.length === 0 ? null : (
                    <section aria-label="Recent" data-testid="phone-switcher-recents">
                        <Label>Recent</Label>
                        <Strip testID="phone-switcher-recent" label="Recent workspaces">
                            {recents.map((place) => (
                                <RecentChip
                                    key={`${place.host}/${place.workspaceID}`}
                                    place={place}
                                    reading={props.fleet.find((entry) => entry.host.key === place.host)}
                                    attention={props.attention}
                                    bucket={props.bucket}
                                    hostCount={props.fleet.length}
                                    onOpen={() => props.onRecent(place)}
                                />
                            ))}
                        </Strip>
                    </section>
                )}

                <section aria-label={`This workspace, ${workspace.name}`} data-testid="phone-switcher-this-workspace">
                    <Label>{`This workspace · ${String(workspace.panes.length)} pane${workspace.panes.length === 1 ? '' : 's'}`}</Label>
                    <div className="flex items-center gap-2">
                        <div className="min-w-0 flex-1">
                            <Strip testID="phone-pane-list" label="Panes" bleedRight={false}>
                                {chips}
                            </Strip>
                        </div>
                        <div className="shrink-0 pb-1">{more}</div>
                    </div>
                    {actionsOpen ? (
                        // Wrapped, not scrolled: an action off the edge of a row is an action nobody finds.
                        <div data-testid="phone-switcher-actions" className="flex flex-wrap gap-2 pt-2">
                            <Chip testID="phone-switcher-new-agent" onClick={props.onNewAgent}>
                                + Agent
                            </Chip>
                            <Chip testID="phone-switcher-new-terminal" onClick={props.onNewTerminal}>
                                + Terminal
                            </Chip>
                            <Chip testID="phone-switcher-new-tab" onClick={props.onNewTab}>
                                + Tab
                            </Chip>
                            {props.services === null ? null : (
                                <Chip testID="phone-switcher-services" onClick={props.onServices} count={props.services > 0 ? props.services : undefined}>
                                    Services
                                </Chip>
                            )}
                            <Chip testID="phone-switcher-show-layout" onClick={props.onShowLayout} leading={<PhoneGlyph name="layout" size={15} weight={2} />}>
                                Show layout
                            </Chip>
                        </div>
                    ) : null}
                </section>

                <section aria-label="All workspaces" data-testid="phone-switcher-workspaces">
                    <Label>All workspaces</Label>
                    <div>
                        <PhoneWorkspaceList
                            fleet={props.fleet}
                            attention={props.attention}
                            bucket={props.bucket}
                            now={now}
                            folds={folds}
                            surface="phone-switcher"
                            hostHeaders="several"
                            current={{ hostKey: host.key, workspaceID: workspace.id }}
                            onOpenWorkspace={props.onWorkspace}
                            onRetryHost={props.onRetryHost}
                        />
                    </div>
                </section>
                <div className="h-2 shrink-0" />
            </div>
        </Sheet>
    );
}
