/**
 * The switcher (DESIGN.md §3.5, prototype `Workspace`): every way to move from a session, in one
 * sheet opened from the toolbar's pill. It replaces the location bar, the picker card, the strip's
 * pager and the tab chips (the rebuild's audit, finding 1: five navigation systems, none of them
 * primary). From the top:
 *
 *   - the path, as text: host › group › workspace, and the branch;
 *   - action chips: + Agent, + Terminal, + Tab, Services (with its count, on the origin), Show
 *     layout (the owner's full grid, DESIGN.md D2);
 *   - this tab's panes; the other tabs, each with its panes (a pane in another tab selects that tab
 *     first); the other workspaces on this host; the other hosts;
 *   - a field at the foot that opens Search.
 *
 * A tab's heading takes a long press (or its ⋯) for the tab's actions: rename, duplicate, move to
 * another workspace, close, which used to be the tab chips' long press.
 *
 * It writes nothing itself: every row is a callback the shell owns, so a pane picked here and one
 * picked from the Inbox take one path.
 */

import type { CSSProperties, ReactElement, ReactNode } from 'react';

import type { WorkspaceState } from '@kelpi/daemon/store';

import type { ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import type { WorkspaceTabView } from '../../chrome/workspace-tabs';
import type { PaneModel } from '../../grid';
import { needsYouOnHost, useWaitClock, waitedFor, workspaceKey, type PhoneAttention } from '../attention';
import type { PhoneHostReading } from '../fleet';
import { PhoneGlyph } from '../glyphs';
import { Avatar, Card, Chip, IconButton, PHONE_STATUS, Row, RowDivider, Sheet, StatusDot, paneStatusKind, useLongPress, type PhoneStatusKind } from '../kit';
import type { PhoneHostModel } from '../model';
import { phonePaneName } from '../naming';
import { HostDot, hostReachability, paneTypeGlyph } from '../parts';
import { phoneStyle } from '../style';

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
    /** Show a pane; `tabID` when it is in a tab that is not on screen, which is selected first. */
    readonly onPane: (paneID: string, tabID: string | null) => void;
    readonly onTab: (tabID: string) => void;
    readonly onTabMenu: (tab: WorkspaceTabView) => void;
    readonly onWorkspace: (workspaceID: string) => void;
    readonly onHost: (hostKey: string) => void;
    readonly onNewAgent: () => void;
    readonly onNewTerminal: () => void;
    readonly onNewTab: () => void;
    readonly onServices: () => void;
    readonly onShowLayout: () => void;
    readonly onSearch: () => void;
}

function plural(count: number, one: string): string {
    return `${String(count)} ${one}${count === 1 ? '' : 's'}`;
}

function Label(props: { readonly children: ReactNode; readonly trailing?: ReactNode; readonly testID?: string }): ReactElement {
    return (
        <div data-testid={props.testID} className="flex min-h-[34px] items-center gap-2 px-[6px] pt-[10px] pb-[6px]">
            <h3 className="m-0 min-w-0 truncate text-[12.5px] font-bold tracking-[0.06em] uppercase" style={{ color: tokens.textTertiary }}>
                {props.children}
            </h3>
            {props.trailing === undefined ? null : <span className="ml-auto flex shrink-0 items-center">{props.trailing}</span>}
        </div>
    );
}

function StatusWord(props: { readonly kind: PhoneStatusKind; readonly waitingKey: string | null }): ReactElement {
    const now = useWaitClock();
    const style = PHONE_STATUS[props.kind];
    const word = props.waitingKey !== null && style.needsYou ? waitedFor(props.waitingKey, now) : props.kind === 'finished' ? 'your turn' : style.word;
    return (
        <span className="flex shrink-0 items-center gap-[6px] text-[12.5px] font-semibold" style={{ color: props.kind === 'idle' ? tokens.textTertiary : style.color }}>
            {props.kind === 'idle' ? null : <StatusDot kind={props.kind} size={7} />}
            {word}
        </span>
    );
}

function PaneRow(props: {
    readonly pane: PaneModel;
    readonly hostKey: string;
    readonly muted: boolean;
    readonly current: boolean;
    readonly homeDirectory: string;
    readonly indent?: number;
    readonly onClick: () => void;
}): ReactElement {
    const { pane } = props;
    // The switcher reads no screens: a wait is a question here until its session names it.
    const kind = paneStatusKind(pane, undefined, props.muted);
    const style = PHONE_STATUS[kind];
    const waiting = pane.status === 'waitingForInput' && !props.muted;
    // `naming.ts`, as everywhere else on the phone: the name, and under it an agent's task when it
    // has set one (the prototype's "Claude / needs permission: node --test"), else what it is doing.
    const named = phonePaneName(pane, props.homeDirectory);
    const doing = waiting ? (pane.agentKind === null ? 'waiting for input' : 'waiting for you') : kind === 'working' ? 'working' : pane.type === 'shell' && pane.agentKind === null ? 'terminal' : pane.type;
    const sub = named.task ?? doing;
    return (
        <Row
            testID={`phone-pane-show-${pane.id}`}
            dataAttributes={{ 'data-shown': props.current ? 'true' : 'false', 'data-pane-type': pane.type }}
            current={props.current}
            indent={props.indent}
            onClick={props.onClick}
            leading={
                <span
                    aria-hidden
                    className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[9px]"
                    style={{ background: kind === 'idle' ? phoneStyle.well : style.fill, color: kind === 'idle' ? tokens.textSecondary : style.color }}
                >
                    <PhoneGlyph name={paneTypeGlyph(pane)} size={15} weight={2.2} />
                </span>
            }
            title={named.name}
            subtitle={sub}
            trailing={
                <>
                    <StatusWord kind={kind} waitingKey={waiting ? `${props.hostKey}/${pane.id}` : null} />
                    {props.current ? (
                        <span className="flex shrink-0" style={{ color: tokens.accent }}>
                            <PhoneGlyph name="check" size={18} weight={2.6} label="On screen" />
                        </span>
                    ) : null}
                </>
            }
        />
    );
}

function TabHeading(props: { readonly tab: WorkspaceTabView; readonly current: boolean; readonly onSelect: () => void; readonly onMenu: () => void }): ReactElement {
    const longPress = useLongPress(props.onMenu);
    return (
        <div className="flex min-h-[44px] items-center gap-1 pt-[6px]" data-testid={`phone-switcher-tab-row-${props.tab.id}`}>
            <button
                type="button"
                data-testid={`phone-switcher-tab-${props.tab.id}`}
                data-active={props.current ? 'true' : 'false'}
                aria-current={props.current ? 'true' : undefined}
                className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 px-[6px] text-left"
                style={{ color: tokens.textTertiary, WebkitTouchCallout: 'none', userSelect: 'none' } as CSSProperties}
                {...longPress.handlers}
                onContextMenu={(event) => {
                    event.preventDefault();
                    if (longPress.consumed()) return;
                    props.onMenu();
                }}
                onClick={() => {
                    if (longPress.consumed()) return;
                    props.onSelect();
                }}
            >
                <span className="min-w-0 truncate text-[12.5px] font-bold tracking-[0.06em] uppercase">
                    {props.current ? `This tab · ${props.tab.title}` : props.tab.title}
                </span>
                <span className="shrink-0 text-[12.5px] font-semibold" style={{ color: props.tab.attention ? phoneStyle.needsYou : tokens.textTertiary }}>
                    {plural(props.tab.paneCount, 'pane')}
                </span>
            </button>
            <IconButton testID={`phone-switcher-tab-menu-${props.tab.id}`} label={`Actions for tab ${props.tab.title}`} haspopup onClick={props.onMenu}>
                <PhoneGlyph name="ellipsis" size={20} />
            </IconButton>
        </div>
    );
}

export function PhoneSwitcherSheet(props: PhoneSwitcherSheetProps): ReactElement | null {
    const { workspace, host } = props;
    const shownPane = workspace.panes.find((pane) => pane.id === props.shownPaneID) ?? null;
    const branch = shownPane?.gitBranch ?? null;
    const byID = new Map(workspace.panes.map((pane) => [pane.id, pane]));
    const activeTab = props.tabs.find((tab) => tab.active) ?? null;
    const otherTabs = props.tabs.filter((tab) => !tab.active);
    const reading = props.fleet.find((entry) => entry.host.key === host.key);
    const otherWorkspaces = (reading?.workspaces ?? []).filter((candidate) => candidate.id !== workspace.id);
    const otherHosts = props.fleet.filter((entry) => entry.host.key !== host.key);
    const paneRows = (ids: readonly string[], tabID: string | null): ReactElement[] =>
        ids
            .map((id) => byID.get(id))
            .filter((pane): pane is NonNullable<typeof pane> => pane !== undefined)
            .flatMap((pane, index) => [
                ...(index === 0 ? [] : [<RowDivider key={`d-${pane.id}`} />]),
                <PaneRow
                    key={pane.id}
                    pane={pane}
                    hostKey={host.key}
                    muted={workspace.muted}
                    current={pane.id === props.shownPaneID}
                    homeDirectory={props.homeDirectory}
                    onClick={() => props.onPane(pane.id, tabID)}
                />
            ]);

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

    return (
        <Sheet
            open={props.open}
            label="Switch pane, tab or workspace"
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
            <div className="flex flex-col px-3">
                {/* Wrapped, not scrolled: an action off the edge of a row is an action nobody finds. */}
                <div data-testid="phone-switcher-actions" className="flex flex-wrap gap-2 pt-1 pb-3">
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

                {activeTab === null ? null : (
                    <section data-testid="phone-pane-list" aria-label="This tab">
                        <TabHeading tab={activeTab} current onSelect={() => undefined} onMenu={() => props.onTabMenu(activeTab)} />
                        <Card variant="group">{paneRows(activeTab.paneIDs, null)}</Card>
                    </section>
                )}

                {otherTabs.length === 0 ? null : (
                    <section data-testid="phone-switcher-other-tabs" aria-label="Other tabs">
                        {otherTabs.map((tab) => (
                            <div key={tab.id}>
                                <TabHeading tab={tab} current={false} onSelect={() => props.onTab(tab.id)} onMenu={() => props.onTabMenu(tab)} />
                                <Card variant="group">{paneRows(tab.paneIDs, tab.id)}</Card>
                            </div>
                        ))}
                    </section>
                )}

                {otherWorkspaces.length === 0 ? null : (
                    <section data-testid="phone-switcher-workspaces" aria-label={`Other workspaces on ${host.name}`}>
                        <Label>{`Other workspaces on ${host.name}`}</Label>
                        <Card variant="group">
                            {otherWorkspaces.flatMap((candidate, index) => {
                                const waiting = props.attention.waitingByWorkspace.get(workspaceKey(host.key, candidate.id)) ?? 0;
                                const running = candidate.panes.some((pane) => pane.status === 'running');
                                const kind: PhoneStatusKind = waiting > 0 ? 'question' : running ? 'working' : 'idle';
                                const focused = candidate.panes.find((pane) => pane.id === candidate.focusedPaneID) ?? candidate.panes[0];
                                return [
                                    ...(index === 0 ? [] : [<RowDivider key={`d-${candidate.id}`} />]),
                                    <Row
                                        key={candidate.id}
                                        testID={`phone-switcher-workspace-${candidate.id}`}
                                        dataAttributes={{ 'data-switcher-workspace-id': candidate.id }}
                                        onClick={() => props.onWorkspace(candidate.id)}
                                        leading={<Avatar workspace={candidate} bucket={props.bucket} size={30} />}
                                        title={candidate.name}
                                        subtitle={focused?.gitBranch ?? plural(candidate.panes.length, 'pane')}
                                        trailing={
                                            <span className="flex shrink-0 items-center gap-[6px] text-[12.5px] font-semibold" style={{ color: kind === 'idle' ? tokens.textTertiary : PHONE_STATUS[kind].color }}>
                                                {kind === 'idle' ? null : <StatusDot kind={kind} size={7} />}
                                                {waiting > 0 ? (waiting === 1 ? 'waiting' : `${String(waiting)} waiting`) : running ? 'working' : 'idle'}
                                            </span>
                                        }
                                    />
                                ];
                            })}
                        </Card>
                    </section>
                )}

                {otherHosts.length === 0 ? null : (
                    <section data-testid="phone-switcher-hosts" aria-label="Other hosts">
                        <Label>Other hosts</Label>
                        <Card variant="group">
                            {otherHosts.flatMap((entry, index) => {
                                // Needs you, as the Inbox's badge counts it.
                                const waiting = needsYouOnHost(props.attention, entry.host.key);
                                const reachable = entry.connection === 'connected';
                                return [
                                    ...(index === 0 ? [] : [<RowDivider key={`d-${entry.host.key}`} />]),
                                    <Row
                                        key={entry.host.key}
                                        testID={`phone-switcher-host-${entry.host.key}`}
                                        dim={!reachable}
                                        onClick={() => props.onHost(entry.host.key)}
                                        leading={
                                            <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[9px]" style={{ background: phoneStyle.well }}>
                                                <HostDot status={entry.connection} size={8} />
                                            </span>
                                        }
                                        title={entry.host.name}
                                        subtitle={reachable && entry.known ? plural(entry.workspaces.length, 'workspace') : hostReachability(entry.connection, entry.otherVersion)}
                                        trailing={
                                            waiting > 0 ? (
                                                <span className="shrink-0 text-[12.5px] font-semibold" style={{ color: phoneStyle.needsYou }}>
                                                    {`${String(waiting)} waiting`}
                                                </span>
                                            ) : null
                                        }
                                    />
                                ];
                            })}
                        </Card>
                    </section>
                )}
                <div className="h-2 shrink-0" />
            </div>
        </Sheet>
    );
}
