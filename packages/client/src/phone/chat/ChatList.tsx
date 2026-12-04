/**
 * The conversation: the chat's rows in a scrolling list (§5.2, §5.3, §5.6, §5.7).
 *
 * The list takes items as the daemon would send them and draws them; it fetches nothing and
 * follows nothing (T5 wires it to `transcript-window` and `transcript-follow`). What it owns:
 *
 *   - **Grouping.** `layoutChat` turns the flat items into rows (folded turns, the brief newest
 *     turn, the working row, the pending card). Fold and row open states are kept here, per key,
 *     for as long as the list is mounted (§5.2, "kept per item for the phone's session").
 *   - **Cost.** Every row is `content-visibility: auto` with a height guess by kind, so rows off
 *     screen cost no layout (§5.7). Only a bounded run of rows is mounted at all (`mount.ts`): the
 *     newest 200, paged back 200 at a time as the reader reaches the top, never more than 1,000.
 *     Each row is keyed by its item's id, so an update replaces one row and React keeps the rest.
 *   - **Place.** The list opens at its end and stays there while the reader is within 48 px of it
 *     (§5.3). It sets `overflow-anchor: none` (Safari's anchoring moves pinned lists, research
 *     P15) and keeps the reader's place by hand when rows are mounted above them.
 *   - **Speech.** The list is a `log` region whose own changes are not announced; a separate
 *     status line announces a turn ending and a new wait, and nothing else (§5.6, `announce.ts`).
 *   - **Size.** One variable, `--kelpi-chat-text`, sets the type of every part (§5.6's Chat text
 *     size; A− and A+ are T8's).
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react';

import { ChatActionsProvider, type ChatActions } from './actions';
import { chatAnnouncement, type AnnounceMemory } from './announce';
import { ChatClockProvider, createTickingClock, fixedClock, type ChatClock } from './clock';
import { agentWord, type ChatAgent } from './format';
import { layoutChat, ROW_HEIGHT_GUESS, type ChatRow } from './layout';
import { AgentText } from './markdown';
import type { ChatItem } from './model';
import { readerScrolled, scrollListTo, useKeepPlace, type ScrollPlace } from './keep-place';
import { INITIAL_MOUNT, MOUNT_LIMITS, mountRange, pageEarlier, pageLater, type MountLimits, type MountState } from './mount';
import { FilesStrip, FoldRow, NoticeRow, PeerBubble, PendingCard, PromptBubble, ThinkingRow, WorkingRow } from './parts';
import { CHAT_MOTION_CSS, CHAT_TEXT_PX, CHAT_TEXT_VAR, chatFont, chatStyle } from './style';
import { ToolRow } from './ToolRow';

/** §5.3: within this distance of the end, new rows keep the list at the end. */
export const STICK_TO_END_PX = 48;

export interface ChatListProps {
    readonly items: readonly ChatItem[];
    readonly agent: ChatAgent;
    /** The window's `pending`: the tool item awaiting permission. */
    readonly pending?: string | null;
    /** The pane is working: the live turn ends in the working row. */
    readonly running?: boolean;
    /** When the pane started working, for "Working · 2m". */
    readonly workingSince?: number | null;
    /** What sits above the oldest item: earlier turns loading, or the start of the conversation. */
    readonly start?: 'loading' | 'start' | null;
    readonly actions?: Partial<ChatActions>;
    /** A fixed time for live timers (tests, screenshots); absent, a clock ticks while one shows. */
    readonly now?: number;
    /** The chat's text size in px (§5.6), 15 by default. */
    readonly textSize?: number;
    readonly mountLimits?: MountLimits;
    /**
     * Folds and rows open when the list mounts, by key (`worked:<turn>`, `earlier:<turn>`, an
     * item's id, `detail:<id>`): a view coming back to a pane restores what was open (T5), and the
     * lab shows an opened turn.
     */
    readonly initialOpen?: ReadonlyMap<string, boolean>;
    readonly testID?: string;
}

const SHARED_CLOCK = createTickingClock();

export function ChatList(props: ChatListProps): ReactElement {
    const pending = props.pending ?? null;
    const running = props.running ?? false;
    const limits = props.mountLimits ?? MOUNT_LIMITS;
    const [open, setOpen] = useState<ReadonlyMap<string, boolean>>(() => new Map(props.initialOpen ?? []));
    const [mount, setMount] = useState<MountState>(INITIAL_MOUNT);
    const scroller = useRef<HTMLDivElement | null>(null);
    const place = useRef<ScrollPlace>({ atEnd: true, setByList: null });
    const anchor = useRef<{ readonly key: string; readonly top: number } | null>(null);

    /**
     * Note where a row is before the list changes around it, to put it back after: the first
     * mounted row before a page is mounted above it, the row a person tapped before its fold
     * opens (so the fold stays under the finger and what it held appears below it).
     */
    const noteAnchor = useCallback((rowKey?: string): void => {
        const element = scroller.current;
        if (element === null) return;
        const rows = Array.from(element.querySelectorAll<HTMLElement>('[data-row-key]'));
        const row = rowKey === undefined ? rows[0] : rows.find((each) => each.dataset['rowKey'] === rowKey);
        if (row === undefined) return;
        anchor.current = { key: row.dataset['rowKey'] ?? '', top: row.getBoundingClientRect().top };
    }, []);

    const onToggle = useCallback((key: string, next: boolean) => {
        noteAnchor(key.startsWith('detail:') ? key.slice('detail:'.length) : key);
        setOpen((current) => {
            const copy = new Map(current);
            copy.set(key, next);
            return copy;
        });
    }, [noteAnchor]);

    const rows = useMemo(() => layoutChat({ items: props.items, pending, running, folds: open }), [props.items, pending, running, open]);
    const keys = useMemo(() => rows.map((row) => row.key), [rows]);
    const range = mountRange(keys, mount, limits);
    const mounted = rows.slice(range.start, range.end);

    const clock = useMemo<ChatClock>(() => (props.now === undefined ? SHARED_CLOCK : fixedClock(props.now)), [props.now]);

    const earlier = useCallback(() => {
        noteAnchor();
        setMount((state) => pageEarlier(keys, state, limits));
    }, [keys, limits, noteAnchor]);
    const later = useCallback(() => setMount((state) => pageLater(keys, state, limits)), [keys, limits]);

    useLayoutEffect(() => {
        const element = scroller.current;
        if (element === null) return;
        const noted = anchor.current;
        if (noted !== null) {
            anchor.current = null;
            const same = Array.from(element.querySelectorAll<HTMLElement>('[data-row-key]')).find((row) => row.dataset['rowKey'] === noted.key);
            if (same !== undefined) {
                // What follows is the reader's doing, not new output: stop holding the end.
                place.current.atEnd = false;
                scrollListTo(element, place.current, element.scrollTop + same.getBoundingClientRect().top - noted.top);
            }
            return;
        }
        if (place.current.atEnd && range.end === rows.length) scrollListTo(element, place.current, element.scrollHeight);
    }, [rows, range.start, range.end]);

    useKeepPlace(scroller, place, mounted);

    // Reaching the top mounts the page above; a button does the same where there is no observer.
    const topSentinel = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
        const target = topSentinel.current;
        const Observer = (globalThis as { IntersectionObserver?: typeof IntersectionObserver }).IntersectionObserver;
        if (target === null || Observer === undefined || range.start === 0) return;
        const observer = new Observer(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) earlier();
            },
            { root: scroller.current, rootMargin: '600px 0px 0px 0px' }
        );
        observer.observe(target);
        return () => observer.disconnect();
    }, [earlier, range.start]);

    // §5.6: a quiet log, and a status line for a turn ending and a new wait.
    const memory = useRef<AnnounceMemory | null>(null);
    const [announcement, setAnnouncement] = useState('');
    useEffect(() => {
        const next = chatAnnouncement(memory.current, props.items, pending, props.agent);
        memory.current = next.memory;
        if (next.words !== null) setAnnouncement(next.words);
    }, [props.items, pending, props.agent]);

    const style = {
        [CHAT_TEXT_VAR]: `${String(props.textSize ?? CHAT_TEXT_PX)}px`,
        overflowAnchor: 'none',
        WebkitOverflowScrolling: 'touch',
        color: chatStyle.text
    } as CSSProperties;

    return (
        <ChatActionsProvider actions={props.actions}>
            <ChatClockProvider clock={clock}>
                <style>{CHAT_MOTION_CSS}</style>
                <div
                    ref={scroller}
                    data-testid={props.testID ?? 'phone-chat-list'}
                    className="h-full min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain"
                    style={style}
                    onScroll={(event) => readerScrolled(event.currentTarget, place.current, STICK_TO_END_PX)}
                >
                    <div
                        role="log"
                        aria-live="off"
                        aria-label={`Chat with ${agentWord(props.agent)}`}
                        className="flex min-h-full flex-col gap-[9px] px-[14px] pt-[10px] pb-[10px]"
                    >
                        <div aria-hidden className="mt-auto" />
                        {range.start > 0 ? (
                            <div ref={topSentinel} className="flex justify-center">
                                <button type="button" className="flex min-h-[44px] items-center px-[12px] font-semibold" style={{ color: chatStyle.accent, fontSize: chatFont(12.5) }} onClick={earlier}>
                                    Show earlier
                                </button>
                            </div>
                        ) : props.start === 'loading' ? (
                            <p className="m-0 text-center" style={{ fontSize: chatFont(12), color: chatStyle.dim }}>
                                Loading earlier…
                            </p>
                        ) : props.start === 'start' ? (
                            <p className="m-0 text-center" style={{ fontSize: chatFont(12), color: chatStyle.dim }}>
                                Start of the conversation
                            </p>
                        ) : null}
                        {mounted.map((row) => (
                            <div
                                key={row.key}
                                data-row-key={row.key}
                                data-row-kind={row.kind}
                                className="flex min-w-0 flex-col"
                                style={{ contentVisibility: 'auto', containIntrinsicSize: `auto ${String(ROW_HEIGHT_GUESS[row.kind])}px` } as CSSProperties}
                            >
                                <ChatRowView row={row} agent={props.agent} open={open} onToggle={onToggle} workingSince={props.workingSince ?? null} />
                            </div>
                        ))}
                        {range.end < rows.length ? (
                            <div className="flex justify-center">
                                <button type="button" className="flex min-h-[44px] items-center px-[12px] font-semibold" style={{ color: chatStyle.accent, fontSize: chatFont(12.5) }} onClick={later}>
                                    Show newer
                                </button>
                            </div>
                        ) : null}
                    </div>
                    <p role="status" aria-live="polite" className="sr-only" data-testid="phone-chat-announcer">
                        {announcement}
                    </p>
                </div>
            </ChatClockProvider>
        </ChatActionsProvider>
    );
}

function ChatRowView(props: {
    readonly row: ChatRow;
    readonly agent: ChatAgent;
    readonly open: ReadonlyMap<string, boolean>;
    readonly onToggle: (key: string, open: boolean) => void;
    readonly workingSince: number | null;
}): ReactElement {
    const { row, open, onToggle } = props;
    switch (row.kind) {
        case 'prompt':
            return <PromptBubble item={row.item} agent={props.agent} />;
        case 'peer':
            return <PeerBubble item={row.item} />;
        case 'text':
            return (
                <div className="min-w-0">
                    <span className="sr-only">{agentWord(props.agent)} said: </span>
                    <AgentText markdown={row.item.markdown} html={row.item.html} />
                </div>
            );
        case 'thinking':
            return <ThinkingRow item={row.item} open={open.get(row.item.id) === true} onToggle={onToggle} />;
        case 'tool':
            return <ToolRow item={row.item} style={row.style} open={open.get(row.item.id) ?? row.defaultOpen} defaultOpen={row.defaultOpen} onToggle={onToggle} />;
        case 'notice':
            return <NoticeRow item={row.item} open={open.get(`detail:${row.item.id}`) === true} onToggle={onToggle} />;
        case 'fold':
            return <FoldRow fold={row.fold} variant={row.variant} open={row.open} end={row.end} steps={row.steps} summaries={row.summaries} onToggle={onToggle} />;
        case 'files':
            return <FilesStrip files={row.files} labelled={row.labelled} />;
        case 'pending':
            return <PendingCard item={row.item} agent={props.agent} />;
        case 'working':
            return <WorkingRow mode={row.mode} tool={row.tool} since={props.workingSince} />;
    }
}
