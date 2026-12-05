/**
 * A Finished card (DESIGN.md §3.2, prototype `Main`): an agent ended its turn, and it is the
 * person's turn. It shows the agent's last message clamped to three lines and a "Reply to Claude"
 * field that opens the session with the composer focused.
 *
 * The message is the daemon's `lastAssistantMessage` from the Stop event (`agent-signals.ts`),
 * so nothing is scraped off a screen. When this page did not hear that Stop (the turn ended before
 * the phone connected), it comes from the agent's transcript (C10, `transcript-reply.ts`): the last
 * agent text of the newest turn, one `transcript-window` read. Only a pane with no transcript (no
 * hooks, a host from before Chat) or a transcript with no reply in reach falls back to the last
 * lines of the pane's screen, as read for the wait (`prompt-capture.ts`), with the prompt line and
 * the box's edges left out. `data-excerpt-source` says which: `agent`, `transcript` or `screen`.
 *
 * Swiping the card to the left marks it seen (`seen.ts`): it slides away and the Inbox offers
 * Undo. The check button beside the reply field does the same, so the gesture has a visible
 * control. A swipe never answers an agent.
 */

import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement, type ReactNode } from 'react';

import { tokens } from '../../chrome/tokens';
import type { KelpiRuntime } from '../../state';
import { ageWords, type PhoneAttentionItem } from '../attention';
import type { ChatTransport } from '../chat/transport';
import { chatTransportFor } from '../chat/ws-transport';
import { PhoneGlyph } from '../glyphs';
import { Card, StatusGlyph } from '../kit';
import { agentName } from '../naming';
import { WaitedFor, useWaitingPrompt } from '../PhoneReplies';
import { phoneStyle } from '../style';
import { withHost, type PhoneOpenOptions } from './cards';
import { useTranscriptReply } from './transcript-reply';

/** How far a card must travel, as a share of its width, before letting go marks it seen. */
const SWIPE_SHARE = 0.35;
/** A finger has to move this far before the card decides whether it is a swipe or a scroll. */
const SLOP_PX = 10;
const LEAVE_MS = 180;

/** The screen's last lines without the prompt line, rules and box edges: an excerpt, not a capture. */
export function screenExcerpt(question: string | null | undefined): string | null {
    if (question === null || question === undefined) return null;
    const lines = question
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !/^[>›❯$%#]\s*$/.test(line) && !/^[─━╭╮╰╯┌┐└┘│-]+$/.test(line) && !/\?\s+for shortcuts$/i.test(line));
    return lines.length === 0 ? null : lines.join('\n');
}

/**
 * "worked 9m": the turn's length, from its start to its Stop. Only when this page heard the Stop:
 * a turn that ended before the phone looked ended at some moment the phone does not know, and
 * measuring to the moment it first looked would overstate the work.
 */
export function workedFor(item: Pick<PhoneAttentionItem, 'agentStartedAt' | 'signal'>): string | null {
    if (item.agentStartedAt === null || item.signal?.type !== 'stop') return null;
    const end = item.signal.at;
    if (end < item.agentStartedAt) return null;
    const words = ageWords(item.agentStartedAt, end);
    return words === 'now' ? 'worked under a minute' : `worked ${words}`;
}

/** The finger's travel, and what it turned out to be. */
interface Drag {
    readonly pointerID: number;
    readonly x: number;
    readonly y: number;
    axis: 'x' | 'y' | null;
}

/**
 * Slide a child to the left to mark it seen. Vertical travel is left to the page's scroll
 * (`touch-action: pan-y`), and a click that ends a swipe is swallowed, so a swipe never also
 * opens the session or presses the field.
 */
export function SwipeToSeen(props: { readonly testID: string; readonly onSeen: () => void; readonly children: ReactNode }): ReactElement {
    const box = useRef<HTMLDivElement | null>(null);
    const drag = useRef<Drag | null>(null);
    const swallowClick = useRef(false);
    // The travel as of the last move, for the release: the state below may not have rendered yet.
    const travel = useRef(0);
    const [offset, setOffset] = useState(0);
    const [dragging, setDragging] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const width = (): number => box.current?.getBoundingClientRect().width || 360;

    const end = (): void => {
        const current = drag.current;
        drag.current = null;
        setDragging(false);
        if (current?.axis !== 'x') return;
        swallowClick.current = true;
        if (-travel.current >= width() * SWIPE_SHARE) {
            setLeaving(true);
            setOffset(-width());
            setTimeout(props.onSeen, LEAVE_MS);
        } else {
            setOffset(0);
        }
    };

    return (
        <div ref={box} data-testid={props.testID} data-swipe-offset={String(Math.round(offset))} className="relative mx-3 mb-[10px]" style={{ touchAction: 'pan-y' }}>
            {/* What the swipe does, revealed under the card as it slides. */}
            <div aria-hidden className="absolute inset-0 flex items-center justify-end gap-2 rounded-[20px] pr-5 text-[14px] font-semibold" style={{ background: phoneStyle.finishedFill, color: tokens.accent, opacity: offset < 0 ? 1 : 0 }}>
                <PhoneGlyph name="check" size={18} weight={2.4} />
                Seen
            </div>
            <div
                style={{
                    transform: `translateX(${String(offset)}px)`,
                    transition: dragging ? 'none' : `transform ${String(LEAVE_MS)}ms ease, opacity ${String(LEAVE_MS)}ms ease`,
                    opacity: leaving ? 0 : 1
                }}
                onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
                    if (event.button > 0 || leaving) return;
                    drag.current = { pointerID: event.pointerId, x: event.clientX, y: event.clientY, axis: null };
                    travel.current = 0;
                    swallowClick.current = false;
                }}
                onPointerMove={(event) => {
                    const current = drag.current;
                    if (current === null || current.pointerID !== event.pointerId) return;
                    const dx = event.clientX - current.x;
                    const dy = event.clientY - current.y;
                    if (current.axis === null) {
                        if (Math.abs(dx) > SLOP_PX && Math.abs(dx) > Math.abs(dy)) {
                            current.axis = 'x';
                            setDragging(true);
                            try {
                                event.currentTarget.setPointerCapture(event.pointerId);
                            } catch {
                                // A pointer that has already gone; the move events still arrive.
                            }
                        } else if (Math.abs(dy) > SLOP_PX) {
                            // A scroll: the page has it, the card stays put.
                            drag.current = null;
                            return;
                        }
                    }
                    // Left only: there is nothing to the right of a card.
                    if (current.axis === 'x') {
                        travel.current = Math.min(0, dx);
                        setOffset(travel.current);
                    }
                }}
                onPointerUp={end}
                onPointerCancel={() => {
                    drag.current = null;
                    travel.current = 0;
                    setDragging(false);
                    setOffset(0);
                }}
                onClickCapture={(event) => {
                    if (!swallowClick.current) return;
                    swallowClick.current = false;
                    event.stopPropagation();
                    event.preventDefault();
                }}
            >
                {props.children}
            </div>
        </div>
    );
}

/** The microphone the prototype puts in the reply field: dictation is the phone's own keyboard. */
function MicGlyph(): ReactElement {
    return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
        </svg>
    );
}

/** The daemon found a transcript for the pane, so its words can be read from it (C10). */
function hasTranscript(item: PhoneAttentionItem): boolean {
    return item.transcript === 'claude' || item.transcript === 'codex';
}

export interface FinishedCardProps {
    readonly item: PhoneAttentionItem;
    readonly hosts: number;
    readonly runtime: KelpiRuntime;
    /** How the transcript is read (C10); the host's own WS transport when left out. Tests pass a fake. */
    readonly transport?: ChatTransport | undefined;
    readonly onOpen: (options?: PhoneOpenOptions) => void;
    readonly onSeen: () => void;
}

export function FinishedCard(props: FinishedCardProps): ReactElement {
    const { item } = props;
    const agent = item.agentKind === null ? 'it' : agentName(item.agentKind);
    const reply = item.signal?.lastAssistantMessage ?? null;
    // C10: the Stop was not heard, so the transcript says what the agent said last.
    const transport = useMemo(() => props.transport ?? (reply === null && hasTranscript(item) ? chatTransportFor(props.runtime) : null), [props.transport, props.runtime, reply, item]);
    const fromTranscript = useTranscriptReply(reply === null && transport !== null && hasTranscript(item) ? { key: item.key, paneID: item.paneID, run: item.agentStartedAt, transport } : null);
    const transcriptText = fromTranscript?.state === 'done' ? fromTranscript.text : null;
    // Read off the screen only when neither the agent's own words nor its transcript said anything
    // (`usePhoneAttention` asks for the same reading, so this is never a second capture).
    const entry = useWaitingPrompt(reply === null ? { key: item.key, runtime: props.runtime, paneID: item.paneID } : null);
    const transcriptReading = fromTranscript?.state === 'reading';
    const excerpt = reply ?? transcriptText ?? (transcriptReading ? null : screenExcerpt(entry?.prompt?.question));
    const source = reply !== null ? 'agent' : transcriptText !== null ? 'transcript' : 'screen';
    return (
        <SwipeToSeen testID={`phone-finished-swipe-${item.paneID}`} onSeen={props.onSeen}>
            <Card testID={`phone-finished-card-${item.paneID}`} dataAttributes={{ 'data-host': item.hostKey, 'data-status-kind': 'finished', 'data-excerpt-source': source }}>
                <button type="button" data-testid={`phone-finished-open-${item.paneID}`} className="flex min-w-0 items-center gap-[11px] text-left" onClick={() => props.onOpen()}>
                    <StatusGlyph kind="finished" size={36} />
                    <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-[16px] leading-tight font-semibold">{item.workspaceName}</span>
                        <span className="mt-[2px] truncate text-[13px] leading-[1.3]" style={{ color: tokens.textSecondary }}>
                            {withHost(item, props.hosts, [item.agentKind === null ? item.paneTitle : agentName(item.agentKind), workedFor(item), item.branch])}
                        </span>
                    </span>
                    <span className="shrink-0 self-start pt-[2px] text-[13px] font-medium" style={{ color: tokens.textSecondary }}>
                        <WaitedFor itemKey={item.key} />
                    </span>
                </button>
                <div
                    data-testid={`phone-finished-excerpt-${item.paneID}`}
                    className="text-[14.5px] leading-[1.45] break-words whitespace-pre-line"
                    style={{ color: tokens.textPrimary, opacity: excerpt === null ? 0.6 : 0.9, display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 3, overflow: 'hidden' }}
                >
                    {excerpt ?? (transcriptReading || entry === undefined || entry.state === 'reading' ? 'Reading its last words…' : `${agentName(item.agentKind ?? 'agent')} finished its turn.`)}
                </div>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        data-testid={`phone-finished-reply-${item.paneID}`}
                        className="flex h-[44px] min-w-0 flex-1 items-center gap-2 rounded-full border pr-[14px] pl-4 text-left text-[15px]"
                        style={{ background: phoneStyle.sunken, borderColor: phoneStyle.raisedBorder, color: tokens.textTertiary }}
                        onClick={() => props.onOpen({ autoFocusComposer: true })}
                    >
                        <span className="min-w-0 flex-1 truncate">{`Reply to ${agent}`}</span>
                        <MicGlyph />
                    </button>
                    <button
                        type="button"
                        data-testid={`phone-finished-seen-${item.paneID}`}
                        aria-label="Mark seen"
                        className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full border"
                        style={{ background: 'transparent', borderColor: phoneStyle.raisedBorder, color: tokens.textSecondary }}
                        onClick={props.onSeen}
                    >
                        <PhoneGlyph name="check" size={18} weight={2.2} />
                    </button>
                </div>
            </Card>
        </SwipeToSeen>
    );
}
