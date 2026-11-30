/**
 * Workspaces: the desktop sidebar, stacked for a phone (DESIGN.md §3.3, prototype `HomeMore`).
 *
 * One section per host, in host order, each with its reachability; under it the host's sidebar
 * entries in the daemon's own order: its groups as cards that fold (the daemon's collapse state,
 * over that host's connection, exactly as the sidebar's group header sends it), and its top-level
 * workspaces together in a card of their own. A workspace is one row: its avatar, its name, its
 * branch, and what it is doing. Tapping a row opens the session on the workspace's focused pane.
 * The header's button opens Settings.
 *
 * Every host is on the page at once, so there is no host to page to: the old Home's pager and its
 * tiles are gone (the rebuild's audit, finding 4).
 *
 * This is the plain first cut the shell needs (task A1). B1 builds it to the full design (relative
 * times, "offline since 14:02", stale rows dimmed, long press for workspace actions) and owns
 * this file; the shell hands it the fleet and takes back "open this workspace" and "Settings".
 */

import type { ReactElement } from 'react';
import { useStore } from 'zustand';

import { workspaceTabs, type WorkspaceState } from '@kelpi/daemon/store';

import type { ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import { selectSidebarEntries } from '../../state';
import { workspaceKey, type PhoneAttention } from '../attention';
import type { PhoneHostReading } from '../fleet';
import { PhoneGlyph } from '../glyphs';
import { Avatar, Card, IconButton, Row, RowDivider, StatusDot, type PhoneStatusKind } from '../kit';
import { HostDot, hostReachability } from '../parts';
import { PhoneRootScreen } from '../PhoneRootScreen';
import { phoneStyle } from '../style';

export interface PhoneWorkspacesProps {
    readonly fleet: readonly PhoneHostReading[];
    readonly attention: PhoneAttention;
    readonly bucket: ChromeBucket;
    /** Open the session on a workspace's focused pane, on any host. */
    readonly onOpenWorkspace: (hostKey: string, workspaceID: string) => void;
    readonly onSettings: () => void;
    readonly onRetryHost: (hostKey: string) => void;
    /** A host with no workspaces offers to make one there. */
    readonly onNewWorkspace: (hostKey: string) => void;
}

function plural(count: number, one: string): string {
    return `${String(count)} ${one}${count === 1 ? '' : 's'}`;
}

/** What a workspace is doing, as the row's right side says it: the busiest of its panes. */
function workspaceStatus(workspace: WorkspaceState, waiting: number): { readonly kind: PhoneStatusKind; readonly text: string } {
    if (waiting > 0) return { kind: 'question', text: waiting === 1 ? 'waiting' : `${String(waiting)} waiting` };
    if (workspace.panes.some((pane) => pane.status === 'running')) return { kind: 'working', text: 'working' };
    return { kind: 'idle', text: workspace.muted ? 'muted' : 'idle' };
}

/** The line under a workspace's name: its branch, then how big it is. */
function workspaceDetail(workspace: WorkspaceState): string {
    const focused = workspace.panes.find((pane) => pane.id === workspace.focusedPaneID) ?? workspace.panes[0];
    const branch = focused?.gitBranch ?? null;
    const tabs = workspaceTabs(workspace).length;
    const size = tabs > 1 ? plural(tabs, 'tab') : plural(workspace.panes.length, 'pane');
    return branch === null || branch.length === 0 ? size : `${branch} · ${size}`;
}

function WorkspaceRow(props: { readonly hostKey: string; readonly workspace: WorkspaceState; readonly waiting: number; readonly bucket: ChromeBucket; readonly indent: number; readonly onOpen: () => void }): ReactElement {
    const { workspace } = props;
    const status = workspaceStatus(workspace, props.waiting);
    const color = status.kind === 'question' ? phoneStyle.needsYou : status.kind === 'working' ? tokens.statusRunning : tokens.textSecondary;
    return (
        <Row
            testID={`phone-workspace-row-${workspace.id}`}
            dataAttributes={{ 'data-workspace-id': workspace.id, 'data-host-key': props.hostKey, 'data-waiting': props.waiting > 0 ? 'true' : 'false' }}
            indent={props.indent}
            onClick={props.onOpen}
            leading={<Avatar workspace={workspace} bucket={props.bucket} size={props.indent > 0 ? 28 : 34} />}
            title={workspace.name}
            subtitle={workspaceDetail(workspace)}
            trailing={
                <span className="flex shrink-0 items-center gap-[6px] text-[13px] font-semibold" style={{ color }}>
                    <StatusDot kind={status.kind} />
                    {status.text}
                </span>
            }
        />
    );
}

function HostSection(props: PhoneWorkspacesProps & { readonly reading: PhoneHostReading }): ReactElement {
    const { host, connection, known } = props.reading;
    const entries = useStore(host.runtime.store, selectSidebarEntries);
    const reachable = connection === 'connected';
    const row = (workspace: WorkspaceState, indent: number): ReactElement => (
        <WorkspaceRow
            key={workspace.id}
            hostKey={host.key}
            workspace={workspace}
            waiting={props.attention.waitingByWorkspace.get(workspaceKey(host.key, workspace.id)) ?? 0}
            bucket={props.bucket}
            indent={indent}
            onOpen={() => props.onOpenWorkspace(host.key, workspace.id)}
        />
    );
    const withNested = (workspace: WorkspaceState, nested: ReadonlyMap<string, readonly WorkspaceState[]> | undefined, indent: number): ReactElement[] => [
        row(workspace, indent),
        ...(workspace.childrenCollapsed === true ? [] : (nested?.get(workspace.id) ?? []).map((child) => row(child, indent + 20)))
    ];
    const rows = (elements: readonly ReactElement[]): ReactElement[] =>
        elements.flatMap((element, index) => (index === 0 ? [element] : [<RowDivider key={`divider-${String(element.key)}`} />, element]));

    // Consecutive top-level workspaces share one card; each group is a card of its own.
    const blocks: ReactElement[] = [];
    let loose: ReactElement[] = [];
    const flush = (): void => {
        if (loose.length === 0) return;
        blocks.push(
            <Card key={`loose-${String(blocks.length)}`} variant="group">
                {rows(loose)}
            </Card>
        );
        loose = [];
    };
    for (const entry of entries) {
        if (entry.kind === 'workspace') {
            loose.push(...withNested(entry.workspace, entry.nested, 0));
            continue;
        }
        flush();
        const group = entry.group;
        const waiting = entry.workspaces.reduce((count, workspace) => count + (props.attention.waitingByWorkspace.get(workspaceKey(host.key, workspace.id)) ?? 0), 0);
        const running = entry.workspaces.filter((workspace) => workspace.panes.some((pane) => pane.status === 'running')).length;
        blocks.push(
            <Card key={group.id} variant="group" testID={`phone-workspaces-group-${group.id}`}>
                <button
                    type="button"
                    data-testid={`phone-workspaces-group-toggle-${group.id}`}
                    aria-expanded={!group.isCollapsed}
                    className="flex min-h-[46px] w-full items-center gap-[10px] px-[14px] text-left text-[15px] font-semibold"
                    style={{ color: tokens.textPrimary, borderBottom: group.isCollapsed ? 'none' : `1px solid ${phoneStyle.cardBorder}` }}
                    onClick={() => {
                        // A refusal or a dropped link leaves the fold as the daemon has it, which is what is drawn.
                        host.runtime.commands.setGroupCollapsed({ groupID: group.id, collapsed: !group.isCollapsed }).catch(() => undefined);
                    }}
                >
                    <span className="flex shrink-0" style={{ color: tokens.textSecondary }}>
                        <PhoneGlyph name={group.isCollapsed ? 'chevron-right' : 'chevron-down'} size={16} weight={2.2} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{group.name}</span>
                    <span className="flex shrink-0 items-center gap-[6px] text-[13px] font-medium" style={{ color: tokens.textSecondary }}>
                        {waiting > 0 ? (
                            <>
                                <StatusDot kind="question" />
                                {String(waiting)}
                            </>
                        ) : null}
                        {running > 0 ? (
                            <>
                                <StatusDot kind="working" />
                                {String(running)}
                            </>
                        ) : null}
                        {waiting === 0 && running === 0 ? String(entry.workspaces.length) : null}
                    </span>
                </button>
                {group.isCollapsed ? null : rows(entry.workspaces.flatMap((workspace) => withNested(workspace, entry.nested, 0)))}
            </Card>
        );
    }
    flush();

    const count = props.reading.workspaces.length;
    return (
        <section aria-label={host.name} data-testid={`phone-workspaces-host-${host.key}`} data-host-kind={host.kind} data-status={connection}>
            <div className="flex min-h-[40px] items-center gap-2 px-[18px] pt-3 pb-2 text-[13px] font-bold tracking-[0.06em] uppercase" style={{ color: tokens.textSecondary }}>
                <HostDot status={connection} size={8} />
                <span className="min-w-0 truncate">{host.name}</span>
                <span className="ml-auto shrink-0 font-medium tracking-normal normal-case" data-testid={`phone-workspaces-host-summary-${host.key}`}>
                    {reachable && known ? plural(count, 'workspace') : hostReachability(connection, props.reading.otherVersion)}
                </span>
                {connection === 'closed' || connection === 'rejected' ? (
                    <button
                        type="button"
                        data-testid={`phone-workspaces-retry-${host.key}`}
                        className="h-[32px] shrink-0 rounded-full border px-3 text-[13px] font-semibold tracking-normal normal-case"
                        style={{ borderColor: phoneStyle.raisedBorder, background: phoneStyle.raised, color: tokens.textPrimary }}
                        onClick={() => props.onRetryHost(host.key)}
                    >
                        Retry
                    </button>
                ) : null}
            </div>
            <div className="flex flex-col gap-[10px] px-3" style={{ opacity: reachable ? 1 : 0.55 }}>
                {!known ? (
                    <Card testID={`phone-workspaces-pending-${host.key}`}>
                        <span className="text-[14px]" style={{ color: tokens.textSecondary }}>
                            {connection === 'connected' || connection === 'connecting' ? `Connecting to ${host.name}…` : `Can't reach ${host.name}. Kelpi keeps retrying.`}
                        </span>
                    </Card>
                ) : entries.length === 0 ? (
                    <Card testID={`phone-workspaces-empty-${host.key}`}>
                        <span className="text-[15px] font-semibold">{`No workspaces on ${host.name} yet`}</span>
                        <button
                            type="button"
                            data-testid={`phone-workspaces-new-${host.key}`}
                            className="flex h-[46px] items-center justify-center gap-2 rounded-[13px] text-[15px] font-semibold"
                            style={{ background: phoneStyle.accentFill, color: phoneStyle.onAccent }}
                            onClick={() => props.onNewWorkspace(host.key)}
                        >
                            <PhoneGlyph name="plus" size={16} weight={2.2} />
                            New workspace
                        </button>
                    </Card>
                ) : (
                    blocks
                )}
            </div>
        </section>
    );
}

export function PhoneWorkspaces(props: PhoneWorkspacesProps): ReactElement {
    return (
        <PhoneRootScreen
            testID="phone-workspaces"
            title="Workspaces"
            action={
                <IconButton testID="phone-workspaces-settings" label="Settings and hosts" onClick={props.onSettings}>
                    <PhoneGlyph name="sliders" size={22} weight={1.8} />
                </IconButton>
            }
        >
            {props.fleet.map((reading) => (
                <HostSection key={reading.host.key} {...props} reading={reading} />
            ))}
        </PhoneRootScreen>
    );
}
