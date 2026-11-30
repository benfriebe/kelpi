/**
 * Workspaces: the desktop sidebar, stacked for a phone (DESIGN.md §3.3, prototype `HomeMore`).
 *
 * One section per host, in host order: its reachability dot, its name and its workspace count,
 * or, for a host that dropped, "offline since 14:02" with Retry and its rows dimmed as they were at
 * that moment (the fleet keeps the host's last mirror; nothing on it is counted as waiting, because
 * it is not known to be). Under it the host's sidebar entries in the daemon's own order: groups as
 * blocks that fold, with what their workspaces are doing summed in the header, and the top-level
 * workspaces together in a block of their own.
 *
 * A group's fold is remembered on this phone (`folds.ts`): folding a group here must not fold the
 * desktop's sidebar.
 *
 * A workspace is one row: its avatar, its name, then "branch · 3 tabs · Claude", and on the right
 * what it is doing as a dot and a word ("needs you", "your turn", "working"), or, idle, how long
 * ago anything in it moved. Tapping a row opens the session on the workspace's focused pane. A long
 * press (or a right-click) opens the workspace's actions: Open, New agent here, Rename, and Mute or Unmute when the
 * host's runtime has those verbs. The header's button opens Settings.
 */

import { useMemo, useState, type ReactElement } from 'react';
import { useStore } from 'zustand';

import type { WorkspaceState } from '@kelpi/daemon/store';

import type { StorageLike } from '../../app/config';
import type { ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import { selectSidebarEntries } from '../../state';
import { useWaitClock, workspaceKey, type PhoneAttention } from '../attention';
import type { PhoneHostReading } from '../fleet';
import { PhoneGlyph } from '../glyphs';
import { Avatar, Card, IconButton, PHONE_STATUS, Row, RowDivider, StatusDot, type PhoneStatusKind } from '../kit';
import { hostReachability } from '../parts';
import { PhoneMenuSheet, type PhoneMenuItem } from '../PhoneMenuSheet';
import { PhonePromptSheet } from '../PhonePromptSheet';
import { PhoneRootScreen } from '../PhoneRootScreen';
import { phoneStyle } from '../style';
import { clockWords, kindWord, mirrorKind, plural, sinceWords, workspaceDetail, workspaceLastActive } from './describe';
import { useGroupFolds } from './folds';
import { HostStateDot } from './HostStateDot';

/** The sheets this root opens, by the names they have in the shell's stack (`nav.ts`). */
export const WORKSPACE_ACTIONS_SHEET = 'workspace-actions';
export const WORKSPACE_RENAME_SHEET = 'workspace-rename';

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
    /**
     * The long press's "New agent here": New on Agent, set to start in this workspace (the shell's
     * `openCreate`, as the switcher's + Agent does). Offered for a host the phone can reach.
     */
    readonly onNewAgent?: ((hostKey: string, workspaceID: string) => void) | undefined;
    /**
     * The sheet on top of the shell's stack, and the verbs that open and close one, so this root's
     * sheets are history entries like every other (Back closes them). Without them (a test rendering
     * the root alone) the root keeps its sheet in its own state.
     */
    readonly sheet?: string | null | undefined;
    readonly onOpenSheet?: ((sheet: string) => void) | undefined;
    readonly onCloseSheet?: (() => void) | undefined;
    /** Where the group folds are remembered; the page's `localStorage` by default. */
    readonly storage?: StorageLike | null | undefined;
}

interface ActionTarget {
    readonly hostKey: string;
    readonly workspaceID: string;
}

/** What a workspace is doing, by its busiest pane: from the attention model on a host the phone can reach. */
function rowKind(attention: PhoneAttention, hostKey: string, workspace: WorkspaceState, reachable: boolean): PhoneStatusKind {
    if (!reachable) return mirrorKind(workspace);
    return attention.kindByWorkspace.get(workspaceKey(hostKey, workspace.id)) ?? 'idle';
}

function kindColor(kind: PhoneStatusKind): string {
    return kind === 'idle' ? tokens.textSecondary : PHONE_STATUS[kind].color;
}

function WorkspaceRow(props: {
    readonly hostKey: string;
    readonly workspace: WorkspaceState;
    readonly kind: PhoneStatusKind;
    readonly reachable: boolean;
    readonly bucket: ChromeBucket;
    readonly indent: number;
    readonly now: number;
    readonly onOpen: () => void;
    readonly onActions: () => void;
}): ReactElement {
    const { workspace, kind } = props;
    const lastActive = kind === 'idle' ? workspaceLastActive(workspace) : null;
    // An offline host's waits are as of the drop: "waiting", not a kind the phone could not read.
    const word = !props.reachable && kind === 'question' ? 'waiting' : kindWord(kind);
    return (
        <Row
            testID={`phone-workspace-row-${workspace.id}`}
            dataAttributes={{
                'data-workspace-id': workspace.id,
                'data-host-key': props.hostKey,
                'data-status-kind': kind,
                'data-waiting': kind === 'permission' || kind === 'question' || kind === 'error' || kind === 'finished' ? 'true' : 'false'
            }}
            indent={props.indent}
            dim={!props.reachable}
            onClick={props.onOpen}
            onLongPress={props.onActions}
            leading={<Avatar workspace={workspace} bucket={props.bucket} size={props.indent > 0 ? 28 : 34} />}
            title={workspace.name}
            subtitle={workspaceDetail(workspace)}
            trailing={
                <span className="flex shrink-0 items-center gap-[6px] text-[13px]" style={{ color: kindColor(kind), fontWeight: kind === 'idle' ? 500 : 600 }} data-testid={`phone-workspace-status-${workspace.id}`}>
                    {workspace.muted ? (
                        <span aria-label="muted" role="img" className="flex" style={{ color: tokens.textTertiary }}>
                            <PhoneGlyph name="bell-off" size={14} weight={2} />
                        </span>
                    ) : null}
                    <StatusDot kind={kind} />
                    {kind === 'idle' ? (lastActive === null ? 'idle' : sinceWords(lastActive, props.now)) : word}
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

function HostSection(props: PhoneWorkspacesProps & { readonly reading: PhoneHostReading; readonly folds: ReturnType<typeof useGroupFolds>; readonly now: number; readonly onActions: (target: ActionTarget) => void }): ReactElement {
    const { host, connection, known } = props.reading;
    const entries = useStore(host.runtime.store, selectSidebarEntries);
    const reachable = connection === 'connected';
    const row = (workspace: WorkspaceState, indent: number): ReactElement => (
        <WorkspaceRow
            key={workspace.id}
            hostKey={host.key}
            workspace={workspace}
            kind={rowKind(props.attention, host.key, workspace, reachable)}
            reachable={reachable}
            bucket={props.bucket}
            indent={indent}
            now={props.now}
            onOpen={() => props.onOpenWorkspace(host.key, workspace.id)}
            onActions={() => props.onActions({ hostKey: host.key, workspaceID: workspace.id })}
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
            const kind = rowKind(props.attention, host.key, workspace, reachable);
            if (kind === 'permission' || kind === 'question' || kind === 'error') counts.needsYou += 1;
            else if (kind === 'finished') counts.finished += 1;
            else if (kind === 'working') counts.working += 1;
        }
        const summary: { readonly kind: PhoneStatusKind; readonly count: number; readonly words: string }[] = [
            { kind: 'question' as const, count: counts.needsYou, words: 'need you' },
            { kind: 'finished' as const, count: counts.finished, words: 'finished' },
            { kind: 'working' as const, count: counts.working, words: 'working' }
        ].filter((part) => part.count > 0);
        blocks.push(
            <Card key={group.id} variant="group" testID={`phone-workspaces-group-${group.id}`}>
                <button
                    type="button"
                    data-testid={`phone-workspaces-group-toggle-${group.id}`}
                    aria-expanded={!collapsed}
                    aria-label={`${group.name}${summary.length === 0 ? '' : `, ${summary.map((part) => `${String(part.count)} ${part.words}`).join(', ')}`}`}
                    className="flex min-h-[46px] w-full items-center gap-[10px] px-[14px] text-left text-[15px] font-semibold"
                    style={{ color: tokens.textPrimary, borderBottom: collapsed ? 'none' : `1px solid ${phoneStyle.cardBorder}` }}
                    onClick={() => props.folds.toggle(host.key, group.id, group.isCollapsed)}
                >
                    <span className="flex shrink-0" style={{ color: tokens.textSecondary }}>
                        <PhoneGlyph name={collapsed ? 'chevron-right' : 'chevron-down'} size={16} weight={2.2} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{group.name}</span>
                    <span className="flex shrink-0 items-center gap-[6px] text-[13px] font-medium" style={{ color: tokens.textSecondary }} data-testid={`phone-workspaces-group-summary-${group.id}`}>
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

    const retry = connection === 'closed' || connection === 'rejected' || connection === 'reconnecting';
    return (
        <section aria-label={host.name} data-testid={`phone-workspaces-host-${host.key}`} data-host-kind={host.kind} data-status={connection} data-offline-since={props.reading.offlineSince ?? ''}>
            <div className="flex min-h-[40px] items-center gap-2 px-[18px] pt-3 pb-2 text-[13px] font-bold tracking-[0.06em] uppercase" style={{ color: tokens.textSecondary }}>
                <HostStateDot status={connection} offline={props.reading.offlineSince !== null} />
                <span className="min-w-0 truncate">{host.name}</span>
                <span className="ml-auto shrink-0 font-medium tracking-normal normal-case" data-testid={`phone-workspaces-host-summary-${host.key}`}>
                    {hostSummary(props.reading, props.now)}
                </span>
                {retry ? (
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
            <div className="flex flex-col gap-[10px] px-3">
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
    const now = useWaitClock();
    const folds = useGroupFolds(props.storage);
    // The sheet: the shell's stack when it is handed one, else this root's own state.
    const [ownSheet, setOwnSheet] = useState<string | null>(null);
    const sheet = props.onOpenSheet === undefined ? ownSheet : (props.sheet ?? null);
    const openSheet = props.onOpenSheet ?? setOwnSheet;
    const closeSheet = props.onCloseSheet ?? ((): void => setOwnSheet(null));
    const [target, setTarget] = useState<ActionTarget | null>(null);

    const reading = target === null ? undefined : props.fleet.find((entry) => entry.host.key === target.hostKey);
    const workspace = target === null ? undefined : reading?.workspaces.find((entry) => entry.id === target.workspaceID);
    const commands = reading?.host.runtime.commands;
    const items = useMemo<readonly PhoneMenuItem[]>(() => {
        if (target === null || workspace === undefined) return [];
        const list: PhoneMenuItem[] = [{ id: 'open', label: 'Open', glyph: 'chevron-right', onSelect: () => props.onOpenWorkspace(target.hostKey, target.workspaceID) }];
        const newAgent = props.onNewAgent;
        if (newAgent !== undefined && reading?.connection === 'connected') {
            // New takes this sheet's place, so Back from it goes to the list, not to these actions.
            list.push({ id: 'new-agent', label: 'New agent here', glyph: 'agent', opensSheet: true, onSelect: () => newAgent(target.hostKey, target.workspaceID) });
        }
        if (typeof commands?.renameWorkspace === 'function') {
            list.push({ id: 'rename', label: 'Rename', glyph: 'pencil', opensSheet: true, onSelect: () => openSheet(WORKSPACE_RENAME_SHEET) });
        }
        if (typeof commands?.setWorkspaceMuted === 'function') {
            const muted = workspace.muted;
            list.push({
                id: 'mute',
                label: muted ? 'Unmute' : 'Mute',
                glyph: muted ? 'bell' : 'bell-off',
                detail: muted ? 'Its agents can ask for you again' : 'Its agents stop asking for you, everywhere',
                onSelect: () => {
                    void commands.setWorkspaceMuted({ workspace: workspace.id, muted: !muted }).catch(() => undefined);
                }
            });
        }
        return list;
        // `openSheet` and the open callback are the shell's stable verbs.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [target, workspace, commands, reading?.connection]);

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
            {props.fleet.map((entry) => (
                <HostSection
                    key={entry.host.key}
                    {...props}
                    reading={entry}
                    folds={folds}
                    now={now}
                    onActions={(next) => {
                        setTarget(next);
                        openSheet(WORKSPACE_ACTIONS_SHEET);
                    }}
                />
            ))}
            <PhoneMenuSheet
                open={sheet === WORKSPACE_ACTIONS_SHEET && workspace !== undefined}
                testID="phone-workspace-actions"
                title={workspace?.name ?? 'Workspace'}
                subtitle={[workspace === undefined ? null : workspaceDetail(workspace), props.fleet.length > 1 ? (reading?.host.name ?? null) : null].filter((part) => part !== null && part.length > 0).join(' · ')}
                glyph="folder"
                items={items}
                onClose={closeSheet}
            />
            <PhonePromptSheet
                open={sheet === WORKSPACE_RENAME_SHEET && workspace !== undefined}
                title="Rename workspace"
                initial={workspace?.name ?? ''}
                placeholder="workspace name"
                onSubmit={(name) => {
                    if (workspace === undefined || typeof commands?.renameWorkspace !== 'function') return;
                    void commands.renameWorkspace({ workspaceID: workspace.id, name }).catch(() => undefined);
                }}
                onClose={closeSheet}
            />
        </PhoneRootScreen>
    );
}
