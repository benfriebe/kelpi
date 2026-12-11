/**
 * The switcher (DESIGN.md §3.5, rebuilt by device round 1, the owner's "Swipe pill + grouped
 * list"): every way to move to another workspace, in one sheet opened from the toolbar's pill.
 * Quickly switching between workspaces, and seeing how they are grouped, is what it is for. From
 * the top:
 *
 *   - the path, as text: host › group › workspace, and the branch;
 *   - **Recent**: a strip of the last five workspaces this phone opened, across hosts, newest
 *     first, the one on screen left out (Search's own record, `search/recents.ts`), each with its
 *     avatar, its name and a status dot. One tap goes back, so two workspaces are one tap apart;
 *   - **All workspaces**, grouped exactly as the sidebar groups them: the one list the
 *     Workspaces root draws too (`workspaces/PhoneWorkspaceList.tsx`), with a section per host
 *     only when there is more than one, the folds shared with the root, and the current workspace
 *     marked and scrolled into view as the sheet opens;
 *   - a field at the foot that opens Search.
 *
 * The panes of THIS workspace are not here any more (the owner's "G with the swipe header",
 * 2026-12-11): its "This workspace" chip row was often scrolled off the top of the sheet, so the
 * panes, their tabs, + (Agent, Terminal, Tab, Services) and Show layout moved to the toolbar's
 * Panes popover (`session/PhonePanesPopover.tsx`), and a sideways swipe on the session's header
 * steps between them.
 *
 * It writes nothing itself: every row is a callback the shell owns, so a workspace picked here and
 * one picked from the Workspaces root take one path.
 */

import { useLayoutEffect, useRef, type ReactElement, type ReactNode } from 'react';

import type { WorkspaceState } from '@kelpi/daemon/store';

import type { StorageLike } from '../../app/config';
import type { ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import { useWaitClock, type PhoneAttention } from '../attention';
import type { PhoneHostReading } from '../fleet';
import { PhoneGlyph } from '../glyphs';
import { Avatar, Sheet, StatusDot } from '../kit';
import type { PhoneHostModel } from '../model';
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
    /** The pane on screen, for the path's branch. */
    readonly shownPaneID: string | null;
    /** Where the recent places are kept (`search/recents.ts`, the shell's host storage). */
    readonly storage?: StorageLike | null | undefined;
    /** Open a workspace's session on its focused pane, on any host: a row of the grouped list. */
    readonly onWorkspace: (hostKey: string, workspaceID: string) => void;
    /** A recent place: its workspace, on the pane it was left on. */
    readonly onRecent: (place: PhoneRecentPlace) => void;
    readonly onRetryHost?: ((hostKey: string) => void) | undefined;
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
function Strip(props: { readonly testID: string; readonly label: string; readonly children: ReactNode }): ReactElement {
    return (
        <div
            role="group"
            aria-label={props.label}
            data-testid={props.testID}
            className="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1"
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

export function PhoneSwitcherSheet(props: PhoneSwitcherSheetProps): ReactElement | null {
    const { workspace, host } = props;
    const now = useWaitClock();
    const folds = useGroupFolds(props.storage);
    const shownPane = workspace.panes.find((pane) => pane.id === props.shownPaneID) ?? null;
    const branch = shownPane?.gitBranch ?? null;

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

    // As the sheet opens: the current workspace's row is scrolled into view.
    const body = useRef<HTMLDivElement | null>(null);
    useLayoutEffect(() => {
        if (!props.open) return;
        const row = body.current?.querySelector('[data-testid="phone-switcher-list"] [data-current="true"]');
        if (row instanceof HTMLElement && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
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

    return (
        <Sheet
            open={props.open}
            label="Switch workspace"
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
