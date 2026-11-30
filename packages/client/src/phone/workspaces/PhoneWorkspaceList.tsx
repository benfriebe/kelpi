/**
 * Every workspace, grouped exactly as the desktop sidebar groups them: the ONE list the Workspaces
 * root and the session's switcher sheet both draw (device round 1, the owner's "Swipe pill +
 * grouped list"), so the two can never disagree about what is where.
 *
 *   - **Hosts**, in host order: a header per host (its reachability dot, its name, its workspace
 *     count, or "offline since 14:02" with Retry), always on the root and, in the switcher, only
 *     when the phone has more than one host. A host that dropped keeps its rows, dimmed, as its
 *     last mirror had them.
 *   - **Groups**, in the daemon's sidebar order: a block per group with its colour, its name and
 *     what its workspaces are doing (needs you, finished, working), folding on a tap. The fold is
 *     the phone's own and shared by both surfaces (`folds.ts`).
 *   - **A row per workspace**: the avatar, the name, "branch · 3 tabs · Claude", and on the right
 *     a dot and a word, or, idle, how long ago anything in it moved. A nested workspace sits under
 *     its parent unless the parent folds its children. The current workspace (the switcher's) is
 *     marked, and a folded group holding it says so on its header.
 *
 * Tapping a row opens the session on the workspace's focused pane (the caller's `onOpenWorkspace`);
 * a long press is the caller's too (the root's workspace actions).
 */

import type { ReactElement } from 'react';
import { useStore } from 'zustand';

import type { WorkspaceGroup, WorkspaceState } from '@kelpi/daemon/store';

import { workspaceColorHex, type ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import { selectSidebarEntries } from '../../state';
import { workspaceKey, type PhoneAttention } from '../attention';
import type { PhoneHostReading } from '../fleet';
import { PhoneGlyph } from '../glyphs';
import { Avatar, Card, PHONE_STATUS, Row, RowDivider, StatusDot, type PhoneStatusKind } from '../kit';
import { hostReachability } from '../parts';
import { phoneStyle } from '../style';
import { clockWords, kindWord, mirrorKind, plural, sinceWords, workspaceDetail, workspaceLastActive } from './describe';
import type { GroupFolds } from './folds';
import { HostStateDot } from './HostStateDot';

export interface PhoneWorkspaceTarget {
    readonly hostKey: string;
    readonly workspaceID: string;
}

export interface PhoneWorkspaceListProps {
    readonly fleet: readonly PhoneHostReading[];
    readonly attention: PhoneAttention;
    readonly bucket: ChromeBucket;
    /** The wait clock's now, for "1h" and "offline since". */
    readonly now: number;
    readonly folds: GroupFolds;
    readonly onOpenWorkspace: (hostKey: string, workspaceID: string) => void;
    readonly onRetryHost?: ((hostKey: string) => void) | undefined;
    /** A host with no workspaces offers to make one there. */
    readonly onNewWorkspace?: ((hostKey: string) => void) | undefined;
    /** A row's long press (the root's workspace actions); left out, rows take none. */
    readonly onActions?: ((target: PhoneWorkspaceTarget) => void) | undefined;
    /** Host headers on every host (`always`, the root), or only with more than one (`several`). */
    readonly hostHeaders: 'always' | 'several';
    /** The workspace the person is in (the switcher's), marked on its row. */
    readonly current?: PhoneWorkspaceTarget | null | undefined;
    /**
     * The surface's test ids: `phone-workspaces` (the root: `phone-workspace-row-<id>`,
     * `phone-workspaces-group-<id>`, …) or `phone-switcher` (`phone-switcher-workspace-<id>`,
     * `phone-switcher-group-<id>`, …).
     */
    readonly surface: 'phone-workspaces' | 'phone-switcher';
}

/** What a workspace is doing, by its busiest pane: from the attention model on a host the phone can reach. */
export function workspaceRowKind(attention: PhoneAttention, hostKey: string, workspace: WorkspaceState, reachable: boolean): PhoneStatusKind {
    if (!reachable) return mirrorKind(workspace);
    return attention.kindByWorkspace.get(workspaceKey(hostKey, workspace.id)) ?? 'idle';
}

function kindColor(kind: PhoneStatusKind): string {
    return kind === 'idle' ? tokens.textSecondary : PHONE_STATUS[kind].color;
}

/** A group's colour as a mark: its own, else the sidebar's grey. */
export function groupColor(group: Pick<WorkspaceGroup, 'color'>, bucket: ChromeBucket): string {
    return workspaceColorHex(group.color, bucket);
}

function rowTestID(surface: PhoneWorkspaceListProps['surface'], workspaceID: string): string {
    return surface === 'phone-workspaces' ? `phone-workspace-row-${workspaceID}` : `phone-switcher-workspace-${workspaceID}`;
}

function WorkspaceRow(props: {
    readonly surface: PhoneWorkspaceListProps['surface'];
    readonly hostKey: string;
    readonly workspace: WorkspaceState;
    readonly kind: PhoneStatusKind;
    readonly reachable: boolean;
    readonly bucket: ChromeBucket;
    readonly indent: number;
    readonly now: number;
    readonly current: boolean;
    readonly onOpen: () => void;
    readonly onActions: (() => void) | undefined;
}): ReactElement {
    const { workspace, kind } = props;
    const lastActive = kind === 'idle' ? workspaceLastActive(workspace) : null;
    // An offline host's waits are as of the drop: "waiting", not a kind the phone could not read.
    const word = !props.reachable && kind === 'question' ? 'waiting' : kindWord(kind);
    const status = props.surface === 'phone-workspaces' ? `phone-workspace-status-${workspace.id}` : `phone-switcher-workspace-status-${workspace.id}`;
    return (
        <Row
            testID={rowTestID(props.surface, workspace.id)}
            dataAttributes={{
                'data-workspace-id': workspace.id,
                'data-host-key': props.hostKey,
                'data-status-kind': kind,
                'data-waiting': kind === 'permission' || kind === 'question' || kind === 'error' || kind === 'finished' ? 'true' : 'false',
                ...(props.surface === 'phone-switcher' ? { 'data-switcher-workspace-id': workspace.id } : {})
            }}
            current={props.current}
            indent={props.indent}
            dim={!props.reachable}
            onClick={props.onOpen}
            onLongPress={props.onActions}
            leading={<Avatar workspace={workspace} bucket={props.bucket} size={props.indent > 0 ? 28 : 34} />}
            title={workspace.name}
            subtitle={workspaceDetail(workspace)}
            trailing={
                <span className="flex shrink-0 items-center gap-[6px] text-[13px]" style={{ color: kindColor(kind), fontWeight: kind === 'idle' ? 500 : 600 }} data-testid={status}>
                    {workspace.muted ? (
                        <span aria-label="muted" role="img" className="flex" style={{ color: tokens.textTertiary }}>
                            <PhoneGlyph name="bell-off" size={14} weight={2} />
                        </span>
                    ) : null}
                    <StatusDot kind={kind} />
                    {kind === 'idle' ? (lastActive === null ? 'idle' : sinceWords(lastActive, props.now)) : word}
                    {props.current ? (
                        <span className="flex shrink-0" style={{ color: tokens.accent }}>
                            <PhoneGlyph name="check" size={18} weight={2.6} label="You are here" />
                        </span>
                    ) : null}
                </span>
            }
        />
    );
}

/** The header's right side: the workspace count, or what is wrong and since when. */
function hostSummary(reading: PhoneHostReading, now: number): string {
    if (reading.connection === 'connected' && reading.known) return plural(reading.workspaces.length, 'workspace');
    if (reading.otherVersion) return hostReachability(reading.connection, true);
    if (reading.offlineSince !== null) return `offline since ${clockWords(reading.offlineSince, now)}`;
    return hostReachability(reading.connection, false);
}

function HostSection(props: PhoneWorkspaceListProps & { readonly reading: PhoneHostReading; readonly header: boolean }): ReactElement {
    const { host, connection, known } = props.reading;
    const { surface } = props;
    const entries = useStore(host.runtime.store, selectSidebarEntries);
    const reachable = connection === 'connected';
    const isCurrent = (workspace: WorkspaceState): boolean => props.current?.hostKey === host.key && props.current.workspaceID === workspace.id;
    const onActions = props.onActions;
    const row = (workspace: WorkspaceState, indent: number): ReactElement => (
        <WorkspaceRow
            key={workspace.id}
            surface={surface}
            hostKey={host.key}
            workspace={workspace}
            kind={workspaceRowKind(props.attention, host.key, workspace, reachable)}
            reachable={reachable}
            bucket={props.bucket}
            indent={indent}
            now={props.now}
            current={isCurrent(workspace)}
            onOpen={() => props.onOpenWorkspace(host.key, workspace.id)}
            onActions={onActions === undefined ? undefined : () => onActions({ hostKey: host.key, workspaceID: workspace.id })}
        />
    );
    const withNested = (workspace: WorkspaceState, nested: ReadonlyMap<string, readonly WorkspaceState[]> | undefined, indent: number): ReactElement[] => [
        row(workspace, indent),
        ...(workspace.childrenCollapsed === true ? [] : (nested?.get(workspace.id) ?? []).map((child) => row(child, indent + 20)))
    ];
    const rows = (elements: readonly ReactElement[]): ReactElement[] =>
        elements.flatMap((element, index) => (index === 0 ? [element] : [<RowDivider key={`divider-${String(element.key)}`} />, element]));

    // Consecutive top-level workspaces share one block; each group is a block of its own.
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
        const collapsed = props.folds.isCollapsed(host.key, group.id, group.isCollapsed);
        // What the group's workspaces are doing, each counted once by its busiest pane.
        const counts = { needsYou: 0, finished: 0, working: 0 };
        for (const workspace of entry.workspaces) {
            const kind = workspaceRowKind(props.attention, host.key, workspace, reachable);
            if (kind === 'permission' || kind === 'question' || kind === 'error') counts.needsYou += 1;
            else if (kind === 'finished') counts.finished += 1;
            else if (kind === 'working') counts.working += 1;
        }
        const summary: { readonly kind: PhoneStatusKind; readonly count: number; readonly words: string }[] = [
            { kind: 'question' as const, count: counts.needsYou, words: 'need you' },
            { kind: 'finished' as const, count: counts.finished, words: 'finished' },
            { kind: 'working' as const, count: counts.working, words: 'working' }
        ].filter((part) => part.count > 0);
        // A folded group holding the current workspace says so, so the person can find it.
        const holdsCurrent = collapsed && entry.workspaces.some((workspace) => isCurrent(workspace) || (entry.nested?.get(workspace.id) ?? []).some(isCurrent));
        blocks.push(
            <Card key={group.id} variant="group" testID={`${surface}-group-${group.id}`}>
                <button
                    type="button"
                    data-testid={`${surface}-group-toggle-${group.id}`}
                    data-current={holdsCurrent ? 'true' : 'false'}
                    aria-expanded={!collapsed}
                    aria-label={`${group.name}${summary.length === 0 ? '' : `, ${summary.map((part) => `${String(part.count)} ${part.words}`).join(', ')}`}${holdsCurrent ? ', you are here' : ''}`}
                    className="flex min-h-[46px] w-full items-center gap-[10px] px-[14px] text-left text-[15px] font-semibold"
                    style={{ color: tokens.textPrimary, borderBottom: collapsed ? 'none' : `1px solid ${phoneStyle.cardBorder}` }}
                    onClick={() => props.folds.toggle(host.key, group.id, group.isCollapsed)}
                >
                    <span className="flex shrink-0" style={{ color: tokens.textSecondary }}>
                        <PhoneGlyph name={collapsed ? 'chevron-right' : 'chevron-down'} size={16} weight={2.2} />
                    </span>
                    <span aria-hidden data-testid={`${surface}-group-color-${group.id}`} className="h-[10px] w-[10px] shrink-0 rounded-[3px]" style={{ background: groupColor(group, props.bucket) }} />
                    <span className="min-w-0 flex-1 truncate">{group.name}</span>
                    {holdsCurrent ? (
                        <span className="flex shrink-0" style={{ color: tokens.accent }}>
                            <PhoneGlyph name="check" size={16} weight={2.6} />
                        </span>
                    ) : null}
                    <span className="flex shrink-0 items-center gap-[6px] text-[13px] font-medium" style={{ color: tokens.textSecondary }} data-testid={`${surface}-group-summary-${group.id}`}>
                        {summary.length === 0
                            ? String(entry.workspaces.length)
                            : summary.map((part, index) => (
                                  <span key={part.kind} className="flex items-center gap-[6px]" style={{ marginLeft: index === 0 ? 0 : 6 }}>
                                      <StatusDot kind={part.kind} />
                                      {String(part.count)}
                                  </span>
                              ))}
                    </span>
                </button>
                {collapsed ? null : rows(entry.workspaces.flatMap((workspace) => withNested(workspace, entry.nested, 0)))}
            </Card>
        );
    }
    flush();

    const retry = props.onRetryHost !== undefined && (connection === 'closed' || connection === 'rejected' || connection === 'reconnecting');
    const onNewWorkspace = props.onNewWorkspace;
    return (
        <section aria-label={host.name} data-testid={`${surface}-host-${host.key}`} data-host-kind={host.kind} data-status={connection} data-offline-since={props.reading.offlineSince ?? ''}>
            {props.header ? (
                <div
                    className={`flex min-h-[40px] items-center gap-2 pt-3 pb-2 text-[13px] font-bold tracking-[0.06em] uppercase ${surface === 'phone-workspaces' ? 'px-[18px]' : 'px-[6px]'}`}
                    style={{ color: tokens.textSecondary }}
                >
                    <HostStateDot status={connection} offline={props.reading.offlineSince !== null} />
                    <span className="min-w-0 truncate">{host.name}</span>
                    <span className="ml-auto shrink-0 font-medium tracking-normal normal-case" data-testid={`${surface}-host-summary-${host.key}`}>
                        {hostSummary(props.reading, props.now)}
                    </span>
                    {retry ? (
                        <button
                            type="button"
                            data-testid={`${surface}-retry-${host.key}`}
                            className="h-[32px] shrink-0 rounded-full border px-3 text-[13px] font-semibold tracking-normal normal-case"
                            style={{ borderColor: phoneStyle.raisedBorder, background: phoneStyle.raised, color: tokens.textPrimary }}
                            onClick={() => props.onRetryHost?.(host.key)}
                        >
                            Retry
                        </button>
                    ) : null}
                </div>
            ) : null}
            <div className={`flex flex-col gap-[10px] ${surface === 'phone-workspaces' ? 'px-3' : ''}`}>
                {!known ? (
                    <Card testID={`${surface}-pending-${host.key}`}>
                        <span className="text-[14px]" style={{ color: tokens.textSecondary }}>
                            {connection === 'connected' || connection === 'connecting' ? `Connecting to ${host.name}…` : `Can't reach ${host.name}. Kelpi keeps retrying.`}
                        </span>
                    </Card>
                ) : entries.length === 0 ? (
                    <Card testID={`${surface}-empty-${host.key}`}>
                        <span className="text-[15px] font-semibold">{`No workspaces on ${host.name} yet`}</span>
                        {onNewWorkspace === undefined ? null : (
                            <button
                                type="button"
                                data-testid={`${surface}-new-${host.key}`}
                                className="flex h-[46px] items-center justify-center gap-2 rounded-[13px] text-[15px] font-semibold"
                                style={{ background: phoneStyle.accentFill, color: phoneStyle.onAccent }}
                                onClick={() => onNewWorkspace(host.key)}
                            >
                                <PhoneGlyph name="plus" size={16} weight={2.2} />
                                New workspace
                            </button>
                        )}
                    </Card>
                ) : (
                    blocks
                )}
            </div>
        </section>
    );
}

/** Every host's workspaces, grouped as the sidebar groups them. */
export function PhoneWorkspaceList(props: PhoneWorkspaceListProps): ReactElement {
    const header = props.hostHeaders === 'always' || props.fleet.length > 1;
    return (
        <div data-testid={`${props.surface}-list`} className="flex flex-col">
            {props.fleet.map((entry) => (
                <HostSection key={entry.host.key} {...props} reading={entry} header={header} />
            ))}
        </div>
    );
}
