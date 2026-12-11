/**
 * The Inbox's smaller pieces: the host chips, a Working row, "All clear" with the recently active
 * workspaces under it, the card that says no host answers, and the snackbar that offers Undo.
 */

import { useEffect, type ReactElement, type ReactNode } from 'react';

import type { WorkspaceState } from '@kelpi/daemon/store';

import type { ChromeBucket } from '../../chrome/theme';
import { TOAST_FLOOR_ATTR } from '../../chrome/toast-floor';
import { tokens } from '../../chrome/tokens';
import { ageWords, type PhoneAttentionItem } from '../attention';
import type { PhoneHostReading } from '../fleet';
import { PhoneGlyph } from '../glyphs';
import { phoneWorkingTitle } from '../naming';
import { Avatar, Card, Chip, StatusGlyph } from '../kit';
import { PHONE_BOTTOM_BAR_HEIGHT_PX, PHONE_BOTTOM_BAR_OFFSET } from '../PhoneBottomBar';
import { phoneStyle } from '../style';
import { sinceWords, workspaceBranch, workspaceLastActive, workspaceSize } from '../workspaces/describe';
import { HostStateDot } from '../workspaces/HostStateDot';
import { withHost } from './cards';

// ── host chips ──────────────────────────────────────────────────────────────────────

/** All, then one chip per host with its reachability dot: shown only when there is more than one host. */
export function HostChips(props: { readonly fleet: readonly PhoneHostReading[]; readonly selected: string | null; readonly onSelect: (hostKey: string | null) => void }): ReactElement {
    return (
        <div role="group" aria-label="Show hosts" data-testid="phone-inbox-hosts" className="flex gap-2 overflow-x-auto px-4 pt-[2px] pb-1" style={{ scrollbarWidth: 'none' }}>
            <Chip testID="phone-inbox-host-all" selected={props.selected === null} onClick={() => props.onSelect(null)}>
                All
            </Chip>
            {props.fleet.map((reading) => (
                <Chip
                    key={reading.host.key}
                    testID={`phone-inbox-host-${reading.host.key}`}
                    selected={props.selected === reading.host.key}
                    leading={<HostStateDot status={reading.connection} offline={reading.offlineSince !== null} />}
                    ariaLabel={`${reading.host.name}, ${reading.connection === 'connected' ? 'online' : 'offline'}`}
                    onClick={() => props.onSelect(reading.host.key)}
                >
                    {reading.host.name}
                </Chip>
            ))}
        </div>
    );
}

// ── working ─────────────────────────────────────────────────────────────────────────

/**
 * The working dot's breath: the halo fades in and out (never a size change, which reads as a
 * glitch), and reduced motion keeps the dot and drops the fade, as the sidebar's dot does.
 */
export const WORKING_PULSE_CSS = `
@keyframes kelpi-phone-working-pulse { from { opacity: 1; } to { opacity: 0.45; } }
.kelpi-phone-working-pulse { animation: kelpi-phone-working-pulse 1s ease-in-out infinite alternate; }
@media (prefers-reduced-motion: reduce) { .kelpi-phone-working-pulse { animation: none; opacity: 1; } }
`;

export function WorkingRow(props: { readonly item: PhoneAttentionItem; readonly hosts: number; readonly now: number; readonly onOpen: () => void }): ReactElement {
    const { item } = props;
    // Never a command line or a path: an agent's name, or "Working" (device round 1, `naming.ts`).
    const what = phoneWorkingTitle(item);
    return (
        <button
            type="button"
            data-testid={`phone-inbox-working-${item.paneID}`}
            data-host={item.hostKey}
            className="flex h-[58px] w-full min-w-0 items-center gap-3 px-[18px] text-left"
            style={{ color: tokens.textPrimary }}
            onClick={props.onOpen}
        >
            <span
                aria-hidden
                className="kelpi-phone-working-pulse h-2 w-2 shrink-0 rounded-full"
                style={{ background: tokens.statusRunning, boxShadow: `0 0 0 4px ${phoneStyle.workingHalo}` }}
            />
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[15px] leading-tight font-semibold">{item.workspaceName}</span>
                <span className="mt-[2px] truncate text-[13px]" style={{ color: tokens.textSecondary }} data-testid={`phone-inbox-working-task-${item.paneID}`}>
                    {withHost(item, props.hosts, [what])}
                </span>
            </span>
            {item.agentStartedAt === null ? null : (
                <span className="shrink-0 text-[13px]" style={{ color: tokens.textSecondary }}>
                    {ageWords(item.agentStartedAt, props.now)}
                </span>
            )}
        </button>
    );
}

// ── all clear ───────────────────────────────────────────────────────────────────────

export function AllClear(props: { readonly detail: string }): ReactElement {
    return (
        <div className="mx-3 mt-1 mb-[10px]">
            <Card testID="phone-inbox-all-clear">
                <span className="flex items-center gap-[11px]">
                    <span className="flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-[11px]" style={{ background: phoneStyle.workingFill, color: tokens.statusRunning }}>
                        <PhoneGlyph name="check" size={20} weight={2.2} />
                    </span>
                    <span className="flex min-w-0 flex-col">
                        <span className="text-[16px] font-semibold">All clear</span>
                        <span className="text-[13px]" style={{ color: tokens.textSecondary }}>
                            {props.detail}
                        </span>
                    </span>
                </span>
            </Card>
        </div>
    );
}

/** A wait whose kind is still being read: a line, so "All clear" is never said too soon. */
export function Checking(props: { readonly count: number }): ReactElement {
    return (
        <div role="status" data-testid="phone-inbox-checking" className="mx-[18px] mt-1 mb-[10px] text-[13px]" style={{ color: tokens.textSecondary }}>
            {props.count === 1 ? 'Checking what 1 pane is waiting for…' : `Checking what ${String(props.count)} panes are waiting for…`}
        </div>
    );
}

export interface RecentWorkspace {
    readonly hostKey: string;
    readonly hostName: string;
    readonly workspace: WorkspaceState;
    readonly at: number | null;
}

/** Up to `limit` workspaces, busiest most recently first, across the hosts given. */
export function recentWorkspaces(fleet: readonly PhoneHostReading[], limit = 5): readonly RecentWorkspace[] {
    const all: RecentWorkspace[] = [];
    for (const reading of fleet) {
        for (const workspace of reading.workspaces) all.push({ hostKey: reading.host.key, hostName: reading.host.name, workspace, at: workspaceLastActive(workspace) });
    }
    return all
        .map((entry, at) => ({ entry, at }))
        .sort((a, b) => (b.entry.at ?? 0) - (a.entry.at ?? 0) || a.at - b.at)
        .slice(0, limit)
        .map((sorted) => sorted.entry);
}

export function RecentList(props: {
    readonly recent: readonly RecentWorkspace[];
    readonly hosts: number;
    readonly bucket: ChromeBucket;
    readonly now: number;
    readonly onOpen: (hostKey: string, workspaceID: string) => void;
}): ReactElement {
    return (
        <div className="mx-3">
            <Card variant="group" testID="phone-inbox-recent">
                {props.recent.map((entry, index) => (
                    <div key={`${entry.hostKey}/${entry.workspace.id}`}>
                        {index === 0 ? null : <span aria-hidden className="mx-[14px] block h-px" style={{ background: phoneStyle.cardBorder }} />}
                        <button
                            type="button"
                            data-testid={`phone-inbox-recent-${entry.workspace.id}`}
                            className="flex h-[58px] w-full min-w-0 items-center gap-3 px-[14px] text-left"
                            style={{ color: tokens.textPrimary }}
                            onClick={() => props.onOpen(entry.hostKey, entry.workspace.id)}
                        >
                            <Avatar workspace={entry.workspace} bucket={props.bucket} size={34} />
                            <span className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate text-[15.5px] leading-tight font-semibold">{entry.workspace.name}</span>
                                <span className="mt-[2px] truncate text-[12.5px]" style={{ color: tokens.textSecondary }}>
                                    {[workspaceBranch(entry.workspace), workspaceSize(entry.workspace), props.hosts > 1 ? entry.hostName : null].filter((part) => part !== null).join(' · ')}
                                </span>
                            </span>
                            {entry.at === null ? null : (
                                <span className="shrink-0 text-[13px]" style={{ color: tokens.textSecondary }}>
                                    {sinceWords(entry.at, props.now)}
                                </span>
                            )}
                        </button>
                    </div>
                ))}
            </Card>
        </div>
    );
}

// ── no host answers ─────────────────────────────────────────────────────────────────

/**
 * Every host out of reach. Kelpi retries a network failure on its own (`connection/socket.ts` backs
 * off between attempts), so Retry all is for a person who has just fixed their network. A REFUSAL
 * is final: a host on another Kelpi version, or one that no longer accepts this phone, is never
 * retried, so the card says what to fix instead.
 */
export function Unreachable(props: { readonly fleet: readonly PhoneHostReading[]; readonly onRetryHost: (hostKey: string) => void }): ReactElement {
    const only = props.fleet.length === 1 ? props.fleet[0] : undefined;
    const allOtherVersion = props.fleet.length > 0 && props.fleet.every((reading) => reading.otherVersion);
    const anyRefused = props.fleet.some((reading) => reading.connection === 'rejected');
    const headline = allOtherVersion
        ? only !== undefined
            ? `${only.host.name} runs a different Kelpi version`
            : 'Your hosts run a different Kelpi version'
        : only !== undefined
          ? `Can't reach ${only.host.name}`
          : "Can't reach any host";
    const advice = allOtherVersion
        ? 'Update both to the same version of Kelpi, then retry.'
        : anyRefused
          ? 'Check this phone is on your tailnet or the same network as your hosts, and that each still lets it in.'
          : 'Check this phone is on your tailnet or the same network as your hosts. Kelpi keeps retrying.';
    return (
        <div role="status" className="mx-3 mt-1 mb-[10px]">
            <Card tone="needsYou" testID="phone-inbox-unreachable">
                <span className="flex items-start gap-[11px]">
                    <StatusGlyph kind="error" size={36} />
                    <span className="flex min-w-0 flex-col gap-1">
                        <span className="text-[16px] font-semibold">{headline}</span>
                        <span className="text-[14px] leading-5" style={{ color: tokens.textSecondary }} data-testid="phone-inbox-unreachable-advice">
                            {advice}
                        </span>
                    </span>
                </span>
                <button
                    type="button"
                    data-testid="phone-inbox-retry-all"
                    className="flex h-[46px] items-center justify-center gap-2 rounded-[13px] text-[15px] font-semibold"
                    style={{ background: phoneStyle.accentFill, color: phoneStyle.onAccent }}
                    onClick={() => {
                        for (const reading of props.fleet) props.onRetryHost(reading.host.key);
                    }}
                >
                    <PhoneGlyph name="retry" size={16} weight={2.2} />
                    {props.fleet.length === 1 ? 'Retry' : 'Retry all'}
                </button>
            </Card>
        </div>
    );
}

// ── the snackbar ────────────────────────────────────────────────────────────────────

/** How long Undo is offered. */
export const SNACKBAR_MS = 5_000;

/**
 * A transient line above the bottom bar, with one action or none; it goes on its own after a few
 * seconds. Its timer starts when it mounts, so a caller gives each occasion its own `key`. The
 * Inbox's "marked seen" offers Undo; the shell's "Deleted “flaky tests”" leads with a check and
 * offers nothing, because a delete cannot be taken back.
 */
export function Snackbar(props: {
    readonly text: string;
    readonly action?: string | undefined;
    readonly onAction?: (() => void) | undefined;
    /** Drawn before the text: the delete's green check. */
    readonly leading?: ReactNode;
    readonly onDone: () => void;
    readonly testID: string;
}): ReactElement {
    const { onDone } = props;
    useEffect(() => {
        const timer = setTimeout(onDone, SNACKBAR_MS);
        return () => clearTimeout(timer);
    }, [onDone]);
    const action = props.action;
    return (
        <div
            role="status"
            data-testid={props.testID}
            {...{ [TOAST_FLOOR_ATTR]: '' }}
            className={`fixed right-3 left-3 z-20 flex min-h-[48px] items-center gap-3 rounded-[14px] border pl-4 text-[14.5px] ${action === undefined ? 'py-[10px] pr-4' : 'pr-2'}`}
            style={{
                bottom: `calc(${PHONE_BOTTOM_BAR_OFFSET} + ${String(PHONE_BOTTOM_BAR_HEIGHT_PX + 12)}px)`,
                background: phoneStyle.raised,
                borderColor: phoneStyle.raisedBorder,
                color: tokens.textPrimary,
                boxShadow: phoneStyle.shadow
            }}
        >
            {props.leading}
            <span data-testid={`${props.testID}-text`} className={`min-w-0 flex-1 ${action === undefined ? 'leading-[19px]' : 'truncate'}`}>
                {props.text}
            </span>
            {action === undefined ? null : (
                <button type="button" data-testid={`${props.testID}-action`} className="h-[44px] shrink-0 rounded-[10px] px-3 text-[15px] font-semibold" style={{ color: tokens.accent }} onClick={props.onAction}>
                    {action}
                </button>
            )}
        </div>
    );
}
