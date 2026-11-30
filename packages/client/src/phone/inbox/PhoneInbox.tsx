/**
 * The Inbox: the root a phone opens on, because "something needs me" is the first thing a phone
 * is for (DESIGN.md §1, §3.2). One vertical list, top to bottom:
 *
 *   - **Needs you**: every pane waiting for the person, on EVERY host, as a card with the question
 *     its screen asks and, when the question is one `prompts.ts` can answer, the answers
 *     themselves (`PhoneReplies.tsx`, guarded by the screen revision), so most waits end on the
 *     card without opening anything.
 *   - **Working**: a row per running agent or command, with how long it has been at it.
 *   - **All clear** when nothing waits; "Can't reach …" instead when no host answers, because then
 *     nothing on this page can be trusted to be current.
 *
 * This is the plain first cut the shell needs (task A1). B1 builds it to the full design: host
 * chips, permission cards with the always-allow rule, Finished from the agent's last message,
 * swipe to mark seen, a stable order. It owns this file; the shell only hands it the fleet and
 * the attention model and takes back "open this item".
 */

import { useMemo, type ReactElement } from 'react';

import type { ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import type { KelpiRuntime } from '../../state';
import { ageWords, useWaitClock, type PhoneAttention, type PhoneAttentionItem } from '../attention';
import type { PhoneHostReading } from '../fleet';
import { PhoneGlyph } from '../glyphs';
import { Card, Row, RowDivider, SectionLabel, StatusDot, StatusGlyph, paneStatusKind } from '../kit';
import { agentName } from '../parts';
import { PromptText, ReplyRow, WaitedFor, useWaitingPrompt } from '../PhoneReplies';
import { PhoneRootScreen } from '../PhoneRootScreen';
import { phoneStyle } from '../style';

export interface PhoneInboxProps {
    readonly fleet: readonly PhoneHostReading[];
    readonly attention: PhoneAttention;
    readonly bucket: ChromeBucket;
    /** Open an item's pane: the shell pushes its session. */
    readonly onOpenItem: (item: PhoneAttentionItem) => void;
    readonly onRetryHost: (hostKey: string) => void;
}

/** Name the host on a card only when there is more than one: "this Mac" on every card says nothing. */
function hostWord(item: PhoneAttentionItem, hosts: number): string | null {
    return hosts > 1 ? item.hostName : null;
}

function WaitingCard(props: { readonly item: PhoneAttentionItem; readonly hosts: number; readonly runtime: KelpiRuntime; readonly onOpen: () => void }): ReactElement {
    const { item } = props;
    const target = useMemo(() => ({ key: item.key, runtime: props.runtime, paneID: item.paneID }), [item.key, props.runtime, item.paneID]);
    const entry = useWaitingPrompt(target);
    const kind = paneStatusKind({ status: 'waitingForInput', agentKind: item.agentKind }, entry);
    const sub = [hostWord(item, props.hosts), item.agentKind === null ? item.paneTitle : agentName(item.agentKind)].filter((part) => part !== null).join(' · ');
    return (
        <Card tone="needsYou" testID={`phone-needs-card-${item.paneID}`} dataAttributes={{ 'data-host': item.hostKey, 'data-status-kind': kind }} className="mx-3 mb-[10px]">
            <button type="button" data-testid={`phone-needs-open-${item.paneID}`} className="flex min-w-0 items-center gap-[11px] text-left" onClick={props.onOpen}>
                <StatusGlyph kind={kind} size={36} />
                <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[16px] leading-tight font-semibold">{item.workspaceName}</span>
                    <span className="truncate text-[13px]" style={{ color: tokens.textSecondary }}>
                        {sub}
                    </span>
                </span>
                <span className="shrink-0 self-start pt-[2px] text-[13px] font-semibold" style={{ color: phoneStyle.needsYou }}>
                    <WaitedFor itemKey={item.key} />
                </span>
            </button>
            {/* Three lines, so a Yes sits under what it approves and not just "proceed?". */}
            <PromptText entry={entry} fallback="Waiting for you" lines={3} boxed />
            <ReplyRow target={target} entry={entry} max={2} onOpen={props.onOpen} />
        </Card>
    );
}

/**
 * Every host out of reach. Kelpi retries a network failure on its own (`connection/socket.ts` backs
 * off between attempts), so Retry all is for a person who has just fixed their network. A REFUSAL
 * is final: a host on another Kelpi version, or one that no longer accepts this phone, is never
 * retried, so the card says what to fix instead.
 */
function Unreachable(props: PhoneInboxProps): ReactElement {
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
                    Retry all
                </button>
            </Card>
        </div>
    );
}

function AllClear(props: { readonly running: number }): ReactElement {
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
                            {props.running === 0 ? 'Nothing is waiting for you.' : `Nothing is waiting for you. ${String(props.running)} working.`}
                        </span>
                    </span>
                </span>
            </Card>
        </div>
    );
}

function WorkingRow(props: { readonly item: PhoneAttentionItem; readonly hosts: number; readonly now: number; readonly onOpen: () => void }): ReactElement {
    const { item } = props;
    const sub = [hostWord(item, props.hosts), item.paneTitle].filter((part) => part !== null).join(' · ');
    return (
        <Row
            testID={`phone-inbox-working-${item.paneID}`}
            onClick={props.onOpen}
            leading={<StatusDot kind="working" />}
            title={item.workspaceName}
            subtitle={sub}
            trailing={
                item.agentStartedAt === null ? null : (
                    <span className="shrink-0 text-[13px]" style={{ color: tokens.textSecondary }}>
                        {ageWords(item.agentStartedAt, props.now)}
                    </span>
                )
            }
        />
    );
}

export function PhoneInbox(props: PhoneInboxProps): ReactElement {
    const { waiting, running } = props.attention;
    const now = useWaitClock();
    const unreachable =
        props.fleet.length > 0 && props.fleet.every((reading) => reading.connection === 'closed' || reading.connection === 'reconnecting' || reading.connection === 'rejected');
    const hosts = props.fleet.length;
    return (
        <PhoneRootScreen testID="phone-inbox" title="Inbox">
            {unreachable ? <Unreachable {...props} /> : waiting.length === 0 ? <AllClear running={running.length} /> : null}
            {waiting.length === 0 ? null : (
                <section aria-label="Needs you" data-testid="phone-inbox-needs-you" data-waiting={waiting.length}>
                    <SectionLabel tone="needsYou" count={waiting.length}>
                        Needs you
                    </SectionLabel>
                    {waiting.map((item) => {
                        const reading = props.fleet.find((entry) => entry.host.key === item.hostKey);
                        if (reading === undefined) return null;
                        return <WaitingCard key={item.key} item={item} hosts={hosts} runtime={reading.host.runtime} onOpen={() => props.onOpenItem(item)} />;
                    })}
                </section>
            )}
            {running.length === 0 ? null : (
                <section aria-label="Working" data-testid="phone-inbox-working">
                    <SectionLabel count={running.length}>Working</SectionLabel>
                    <div className="mx-3">
                        <Card variant="group">
                            {running.map((item, index) => (
                                <div key={item.key}>
                                    {index === 0 ? null : <RowDivider />}
                                    <WorkingRow item={item} hosts={hosts} now={now} onOpen={() => props.onOpenItem(item)} />
                                </div>
                            ))}
                        </Card>
                    </div>
                </section>
            )}
        </PhoneRootScreen>
    );
}
