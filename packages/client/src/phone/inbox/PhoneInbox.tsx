/**
 * The Inbox: the root a phone opens on, because "something needs me" is the first thing a phone
 * is for (DESIGN.md §1, §3.2, prototype `Main`). Top to bottom:
 *
 *   - **Host chips** (All, then one per host with its reachability dot), only when there is more
 *     than one host. They filter every section; a host is a chip, never a grouping level.
 *   - **Needs you**: permissions, questions and errors on every host, longest wait first, each
 *     kind with its own card (`cards.tsx`), answered on the card where it can be.
 *   - **Finished**: agents that ended their turn, with their last message and a reply field
 *     (`FinishedCard.tsx`). A swipe left (or the check beside the field) marks one seen, with Undo.
 *   - **Working**: a row per running agent or command, with its task and how long.
 *   - **All clear** when nothing needs the person, and, when nothing is going on at all, the
 *     workspaces that were busy most recently. "Can't reach …" instead when no host answers.
 *
 * The ORDER is the attention model's (`attention.ts`): a card joins the foot of its section and
 * never moves because output arrived, and a wait whose kind is still being read is held back
 * rather than shown in one section and moved to another. A polite live region reads out each new
 * Needs you item.
 *
 * The shell hands it the fleet and the attention model and takes back "open this item" (with
 * `autoFocusComposer` for a reply), "open this workspace" and "retry this host".
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';

import type { StorageLike } from '../../app/config';
import type { ChromeBucket } from '../../chrome/theme';
import { PHONE_STATUS, SectionLabel } from '../kit';
import { useWaitClock, type PhoneAttention, type PhoneAttentionItem } from '../attention';
import type { PhoneHostReading } from '../fleet';
import { PhoneRootScreen } from '../PhoneRootScreen';
import { NeedsYouCard, type PhoneOpenOptions } from './cards';
import type { ChatTransport } from '../chat/transport';
import { FinishedCard } from './FinishedCard';
import { AllClear, Checking, HostChips, RecentList, Snackbar, Unreachable, WORKING_PULSE_CSS, WorkingRow, recentWorkspaces } from './parts';
import { useInboxSeen } from './seen';

export type { PhoneOpenOptions } from './cards';

export interface PhoneInboxProps {
    readonly fleet: readonly PhoneHostReading[];
    readonly attention: PhoneAttention;
    readonly bucket: ChromeBucket;
    /**
     * Open an item's pane: the shell pushes its session. `autoFocusComposer` asks the session to
     * come up with its composer focused (the shell's `openItem`, through `openPane` to `PhoneDock`).
     */
    readonly onOpenItem: (item: PhoneAttentionItem, options?: PhoneOpenOptions) => void;
    /** Open a workspace's session (the empty state's recently active list). */
    readonly onOpenWorkspace?: ((hostKey: string, workspaceID: string) => void) | undefined;
    readonly onRetryHost: (hostKey: string) => void;
    /** Where the seen marks are remembered; the page's `localStorage` by default. */
    readonly storage?: StorageLike | null | undefined;
    /**
     * How a host's transcripts are read, for a Finished card whose Stop was not heard (C10). Left
     * out, over the host's own runtime (`chatTransportFor`).
     */
    readonly chatTransport?: ((host: PhoneHostReading['host']) => ChatTransport) | undefined;
}

/** What the live region says about a new Needs you item: "api: grazing days, needs permission". */
function announcement(item: PhoneAttentionItem): string {
    return `${item.workspaceName}, ${PHONE_STATUS[item.kind].word}`;
}

export function PhoneInbox(props: PhoneInboxProps): ReactElement {
    const { attention, fleet } = props;
    const now = useWaitClock();

    // The host filter, cleared when its host goes away.
    const [hostFilter, setHostFilter] = useState<string | null>(null);
    const filter = hostFilter !== null && fleet.some((reading) => reading.host.key === hostFilter) ? hostFilter : null;
    // Cards name their host only when the list mixes hosts: narrowed to one, the chip says it.
    const hostCount = filter === null ? fleet.length : 1;
    const shown = useCallback((item: PhoneAttentionItem): boolean => filter === null || item.hostKey === filter, [filter]);

    // A host counts as seen-able only once its snapshot has landed: before that it says nothing
    // about its panes, and a seen mark judged against an empty mirror would be thrown away.
    const settledHosts = useMemo(() => new Set(fleet.filter((reading) => reading.connection === 'connected' && reading.known).map((reading) => reading.host.key)), [fleet]);
    const seen = useInboxSeen(props.storage, attention, settledHosts);
    // The card marked last, and a count that gives each mark its own snackbar (and its own timer).
    const [undo, setUndo] = useState<{ readonly item: PhoneAttentionItem; readonly mark: number } | null>(null);

    /*
     * An open that lands after an await (the "No, tell Claude…" answer, then the session) only
     * happens while the Inbox is still on screen: the person may have gone somewhere else since.
     */
    const live = useRef(true);
    useEffect(() => {
        live.current = true;
        return () => {
            live.current = false;
        };
    }, []);
    const open = (item: PhoneAttentionItem, options?: PhoneOpenOptions): void => {
        if (live.current) props.onOpenItem(item, options);
    };

    const needsYou = attention.needsYou.filter(shown);
    const finished = attention.finished.filter(shown).filter((item) => !seen.isSeen(item));
    const working = attention.running.filter(shown);
    const pending = attention.pending.filter(shown);
    // Out of reach: every host, or the one host the chips narrowed to. Its mirror is the last thing
    // it said, so "All clear" about it would be a guess.
    const inView = filter === null ? fleet : fleet.filter((reading) => reading.host.key === filter);
    const unreachable = inView.length > 0 && inView.every((reading) => reading.connection === 'closed' || reading.connection === 'reconnecting' || reading.connection === 'rejected');
    const quiet = needsYou.length === 0 && finished.length === 0 && working.length === 0 && pending.length === 0;

    /*
     * The live region: each NEW Needs you item, once. What was already waiting when the Inbox
     * opened (its kind perhaps still being read) is on screen to be read, not news, so it is the
     * baseline, and so is everything that arrives while the hosts are still sending their first
     * snapshots (on a cold open the Inbox mounts before any host has said what waits). A pane
     * leaves the baseline when it stops waiting, and its next wait is news.
     */
    const baseline = useRef<Set<string>>(new Set());
    const opening = useRef(true);
    const announced = useRef<ReadonlySet<string>>(new Set());
    const [said, setSaid] = useState('');
    useEffect(() => {
        const waitingKeys = new Set(attention.waiting.map((item) => item.key));
        if (opening.current) {
            for (const key of waitingKeys) baseline.current.add(key);
            opening.current = fleet.some((reading) => !reading.known && (reading.connection === 'connecting' || reading.connection === 'connected' || reading.connection === 'idle'));
        }
        for (const key of [...baseline.current]) if (!waitingKeys.has(key)) baseline.current.delete(key);
        const quietKeys = baseline.current;
        const fresh = attention.needsYou.filter((item) => !announced.current.has(item.key) && !quietKeys.has(item.key));
        announced.current = new Set(attention.needsYou.map((item) => item.key));
        if (fresh.length > 0) setSaid(fresh.map(announcement).join('. '));
    }, [attention, fleet]);

    const runtimeOf = (item: PhoneAttentionItem): PhoneHostReading['host']['runtime'] | null => fleet.find((reading) => reading.host.key === item.hostKey)?.host.runtime ?? null;
    const clearUndo = useCallback(() => setUndo(null), []);
    const recent = useMemo(() => (quiet && !unreachable && props.onOpenWorkspace !== undefined ? recentWorkspaces(fleet.filter((reading) => filter === null || reading.host.key === filter)) : []), [quiet, unreachable, fleet, filter, props.onOpenWorkspace]);

    return (
        <PhoneRootScreen testID="phone-inbox" title="Inbox">
            <style>{WORKING_PULSE_CSS}</style>
            <div aria-live="polite" role="status" className="sr-only" data-testid="phone-inbox-live">
                {said}
            </div>
            {fleet.length > 1 ? <HostChips fleet={fleet} selected={filter} onSelect={setHostFilter} /> : null}
            {unreachable ? (
                <Unreachable fleet={inView} onRetryHost={props.onRetryHost} />
            ) : needsYou.length === 0 && pending.length > 0 ? (
                <Checking count={pending.length} />
            ) : needsYou.length === 0 ? (
                <AllClear
                    detail={
                        working.length > 0
                            ? `Nothing needs you. ${String(working.length)} working.`
                            : finished.length > 0
                              ? 'Nothing needs you.'
                              : 'Nothing needs you, and nothing is running.'
                    }
                />
            ) : null}
            {needsYou.length === 0 ? null : (
                <section aria-label="Needs you" data-testid="phone-inbox-needs-you" data-waiting={needsYou.length}>
                    <SectionLabel tone="needsYou" count={needsYou.length}>
                        Needs you
                    </SectionLabel>
                    {needsYou.map((item) => {
                        const runtime = runtimeOf(item);
                        if (runtime === null) return null;
                        return <NeedsYouCard key={item.key} item={item} hosts={hostCount} runtime={runtime} onOpen={(options) => open(item, options)} />;
                    })}
                </section>
            )}
            {finished.length === 0 ? null : (
                <section aria-label="Finished" data-testid="phone-inbox-finished">
                    <SectionLabel count={finished.length}>Finished</SectionLabel>
                    {finished.map((item) => {
                        const runtime = runtimeOf(item);
                        if (runtime === null) return null;
                        const host = props.chatTransport === undefined ? undefined : fleet.find((reading) => reading.host.key === item.hostKey)?.host;
                        return (
                            <FinishedCard
                                key={item.key}
                                item={item}
                                hosts={hostCount}
                                runtime={runtime}
                                transport={host === undefined || props.chatTransport === undefined ? undefined : props.chatTransport(host)}
                                onOpen={(options) => open(item, options)}
                                onSeen={() => {
                                    seen.markSeen(item);
                                    setUndo((current) => ({ item, mark: (current?.mark ?? 0) + 1 }));
                                }}
                            />
                        );
                    })}
                </section>
            )}
            {working.length === 0 ? null : (
                <section aria-label="Working" data-testid="phone-inbox-working">
                    <SectionLabel count={working.length}>Working</SectionLabel>
                    {working.map((item) => (
                        <WorkingRow key={item.key} item={item} hosts={hostCount} now={now} onOpen={() => open(item)} />
                    ))}
                </section>
            )}
            {recent.length === 0 || props.onOpenWorkspace === undefined ? null : (
                <section aria-label="Recently active" data-testid="phone-inbox-recent-section">
                    <SectionLabel>Recently active</SectionLabel>
                    <RecentList recent={recent} hosts={hostCount} bucket={props.bucket} now={now} onOpen={props.onOpenWorkspace} />
                </section>
            )}
            {undo === null ? null : (
                <Snackbar
                    key={undo.mark}
                    testID="phone-inbox-undo"
                    text={`${undo.item.workspaceName} marked seen`}
                    action="Undo"
                    onAction={() => {
                        seen.unmark(undo.item);
                        setUndo(null);
                    }}
                    onDone={clearUndo}
                />
            )}
        </PhoneRootScreen>
    );
}
