/**
 * The conversation: the chat's rows in a scrolling list (§5.2, §5.3, §5.6, §5.7).
 *
 * The list takes items as the daemon sends them and draws them; it fetches nothing and follows
 * nothing itself (`PhoneChatView` feeds it from `transcript-window` and `transcript-follow`, and
 * asks for the page before when the list says the reader is near the top). What it owns:
 *
 *   - **Grouping.** `layoutChat` turns the flat items into rows (folded turns, the brief newest
 *     turn, the working row, the pending card). Fold and row open states are kept here, per key,
 *     for as long as the list is mounted (§5.2, "kept per item for the phone's session").
 *   - **Cost.** Every row is `content-visibility: auto` with a height guess by kind, so rows off
 *     screen cost no layout (§5.7). Only a bounded run of rows is mounted at all (`mount.ts`): the
 *     newest 200, paged back 200 at a time as the reader reaches the top, never more than 1,000.
 *     Each row is keyed by its item's id, so an update replaces one row and React keeps the rest.
 *   - **Place.** The list opens at its end and stays there while the reader is within 48 px of it
 *     (§5.3). Away from the end, new items do not move the reader: a pill above the dock says
 *     "↓ 2 new", and a tap goes to the end. It sets `overflow-anchor: none` (Safari's anchoring
 *     moves pinned lists, research P15) and keeps the reader's place by hand: before anything
 *     changes, the first row the reader can see and its offset are noted (on every scroll, and
 *     after every layout), and after layout that row is put back where it was. So an older page
 *     arriving above, a fold opening and a row taking its real height never move the text being
 *     read. A fold the person taps, opening or closing, is held where it was until they next
 *     scroll (`holdRow`): what it holds appears or goes around it, and where the scroll cannot
 *     move that far (a list shorter than the screen, a fold closed near the end) the list makes
 *     blank room above or below its rows, and lets it go when that moves nothing (`ListRoom`).
 *   - **Paging back** (§5.3). Within one screen of the top, the list asks for the page before
 *     (`onLoadEarlier`); a row says "Loading earlier…", then "Start of the conversation".
 *   - **What the dock adds.** Messages sent from the dock that the transcript has not shown yet
 *     are bubbles on the end ("Sending…", "Sent", `sends.ts`); the prompt tray rising over the dock
 *     is room at the end (`bottomInset`), so the pending card sits just above it (§5.4).
 *   - **Speech.** The list is a `log` region whose own changes are not announced; a separate
 *     status line announces a turn ending and a new wait, and nothing else (§5.6, `announce.ts`).
 *   - **Size.** One variable, `--kelpi-chat-text`, sets the type of every part (§5.6's Chat text
 *     size). A pinch on the list changes it live and hands the size it ends on to the view
 *     (`onPinchTextSize`), which keeps it for the phone (`text-size.ts`).
 *   - **Find** (T8, `find.ts`). The view searches the items; the list brings the current match on
 *     screen: it opens the fold that holds it and the row itself when the match is in its output,
 *     mounts the run around it, scrolls it to the middle, and rings the row. The words are marked
 *     with the CSS Custom Highlight API where the browser has it (Safari 17.2, Chrome 105), so the
 *     rows' DOM is never touched; the ring alone says where it is anywhere else.
 *   - **Select text** (T8). While the view selects, every word of the list can be pressed and
 *     selected, and a tap opens and closes nothing, so a press that starts a selection on a row
 *     never also unfolds it.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import type { ChatItem } from '@kelpi/core/transcript';

import { ChatActionsProvider, ChatFullPartsProvider, useChatActions, useFullPart, type ChatActions, type FullPart } from './actions';
import { chatAnnouncement, type AnnounceMemory } from './announce';
import { ChatClockProvider, createTickingClock, fixedClock, type ChatClock } from './clock';
import { agentWord, type ChatAgent } from './format';
import { revealFor, type ChatFindMatch } from './find';
import { commandFilesKey, filesMoreKey, foldsToReveal, layoutChat, rowKeyForItem, ROW_HEIGHT_GUESS, type ChatRow } from './layout';
import { AgentText } from './markdown';
import { clearRoom, firstVisibleRow, holdRow, holdTarget, readerScrolled, restoreRow, rowWithKey, scrollListTo, settleRoom, useKeepPlace, type ListRoom, type RowAnchor, type ScrollPlace } from './keep-place';
import { INITIAL_MOUNT, MOUNT_LIMITS, mountAround, mountRange, pageEarlier, pageLater, type MountLimits, type MountState } from './mount';
import { DurationLine, FilesStrip, FoldRow, NoticeRow, PeerBubble, PendingCard, PromptBubble, SendingBubble, ThinkingRow, WorkingRow } from './parts';
import { sentFileChip, type ChatSend } from './sends';
import { CHAT_MOTION_CSS, CHAT_TEXT_PX, CHAT_TEXT_VAR, chatFont, chatStyle } from './style';
import { clampChatTextSize } from './text-size';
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
    /**
     * What sits above the oldest item: earlier turns to ask for (`more`), on their way
     * (`loading`), a page that failed (`error`), or the start of the conversation.
     */
    readonly start?: 'more' | 'loading' | 'error' | 'start' | null;
    /** The reader is within a screen of the top, or tapped Load earlier: ask for the page before. */
    readonly onLoadEarlier?: (() => void) | undefined;
    /** Messages sent from the dock that the transcript has not shown yet (§5.4). */
    readonly sends?: readonly ChatSend[];
    /** How far the prompt tray rises over the list's bottom edge, in px (§5.4). */
    readonly bottomInset?: number;
    /** The rest of items that "Show all" fetched (`transcript-item`). */
    readonly fullParts?: ReadonlyMap<string, FullPart>;
    /** Told whenever a fold or row opens or closes, so a view can restore them later. */
    readonly onOpenChange?: ((open: ReadonlyMap<string, boolean>) => void) | undefined;
    readonly actions?: Partial<ChatActions>;
    /** A fixed time for live timers (tests, screenshots); absent, a clock ticks while one shows. */
    readonly now?: number;
    /** The chat's text size in px (§5.6), 15 by default. */
    readonly textSize?: number;
    readonly mountLimits?: MountLimits;
    /** Find in Chat: the query to mark, and the match to bring on screen (each step a new `seq`). */
    readonly find?: ChatListFind | null;
    /** Select text: words selectable everywhere, and taps that open nothing. */
    readonly selecting?: boolean;
    /** A pinch on the list ended on this text size (px); live while it moves. */
    readonly onPinchTextSize?: ((size: number) => void) | undefined;
    /**
     * Folds and rows open when the list mounts, by key (`worked:<turn>`, an item's id,
     * `detail:<id>`; an `earlier:<turn>` kept from before reads as its turn's fold, `layout.ts`): a
     * view coming back to a pane restores what was open (T5), and the lab shows an opened turn.
     */
    readonly initialOpen?: ReadonlyMap<string, boolean>;
    readonly testID?: string;
}

export interface ChatListFind {
    readonly query: string;
    readonly match: ChatFindMatch | null;
    /** Moves on with every step and new query, so the same match can be brought back on screen. */
    readonly seq: number;
}

/** The names of the two highlights Find sets (`::highlight(…)` in `CHAT_FIND_CSS`). */
const FIND_HIGHLIGHT = 'kelpi-chat-find';
const FIND_CURRENT_HIGHLIGHT = 'kelpi-chat-find-current';
const CHAT_FIND_CSS = `::highlight(${FIND_HIGHLIGHT}){background-color:${chatStyle.findMark};color:inherit}::highlight(${FIND_CURRENT_HIGHLIGHT}){background-color:${chatStyle.findCurrent};color:${chatStyle.findCurrentText}}`;

interface HighlightRegistry {
    set(name: string, highlight: unknown): void;
    delete(name: string): void;
}

/** The page's highlight registry and constructor, where the browser has them. */
function highlightApi(): { readonly registry: HighlightRegistry; readonly Highlight: new (...ranges: Range[]) => unknown } | null {
    const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
    const Highlight = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
    if (css?.highlights === undefined || Highlight === undefined) return null;
    return { registry: css.highlights, Highlight };
}

/** Every case-insensitive occurrence of `needle` in the text under `root`, as ranges, in order. */
function textRanges(root: Element, needle: string): Range[] {
    const doc = root.ownerDocument;
    const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
    const ranges: Range[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const text = (node.nodeValue ?? '').toLowerCase();
        let at = text.indexOf(needle);
        while (at !== -1) {
            const range = doc.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + needle.length);
            ranges.push(range);
            at = text.indexOf(needle, at + needle.length);
        }
    }
    return ranges;
}

function touchDistance(touches: { readonly length: number; readonly [index: number]: { clientX: number; clientY: number } | undefined }): number {
    const a = touches[0];
    const b = touches[1];
    if (a === undefined || b === undefined) return 0;
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

const SHARED_CLOCK = createTickingClock();

export function ChatList(props: ChatListProps): ReactElement {
    const pending = props.pending ?? null;
    const running = props.running ?? false;
    const limits = props.mountLimits ?? MOUNT_LIMITS;
    const [open, setOpen] = useState<ReadonlyMap<string, boolean>>(() => new Map(props.initialOpen ?? []));
    const onOpenChange = useRef(props.onOpenChange);
    onOpenChange.current = props.onOpenChange;
    const sends = props.sends ?? NO_SENDS;
    const bottomInset = Math.max(0, props.bottomInset ?? 0);
    const start = props.start ?? null;
    const [mount, setMount] = useState<MountState>(INITIAL_MOUNT);
    const scroller = useRef<HTMLDivElement | null>(null);
    const place = useRef<ScrollPlace>({ atEnd: true, setByList: null });
    const anchor = useRef<RowAnchor | null>(null);
    /** The first row the reader could see, as of the last scroll or layout: put back after a change. */
    const visible = useRef<RowAnchor | null>(null);
    /** Blank room above or below the rows, while a row the list holds needs it (`keep-place.ts`). */
    const room = useRef<ListRoom>({ content: null, top: 0, bottom: 0 });
    const setContent = useCallback((node: HTMLDivElement | null): void => {
        room.current.content = node;
    }, []);
    const noteHeights = useRef<() => void>(() => {});

    /**
     * Note where a row is before the list changes around it, to put it back after: the first
     * mounted row before a page is mounted above it, the row a person tapped before its fold
     * opens or closes (so the fold stays under the finger, and what it held appears or goes
     * around it).
     */
    const noteAnchor = useCallback((rowKey?: string): void => {
        const element = scroller.current;
        if (element === null) return;
        // A row by its key, or a part of one that holds its own place (a "Files changed" toggle).
        const row = rowKey === undefined ? element.querySelector<HTMLElement>('[data-row-key]') : holdTarget(element, rowKey);
        if (row === null) return;
        anchor.current = { key: rowKey ?? row.dataset['rowKey'] ?? '', top: row.getBoundingClientRect().top - element.getBoundingClientRect().top };
    }, []);

    const selecting = props.selecting === true;
    const selectingRef = useRef(selecting);
    selectingRef.current = selecting;
    /** `hold` names what stays under the finger, when it is not the row the key names. */
    const onToggle = useCallback((key: string, next: boolean, hold?: string) => {
        // Select text: a press that starts a selection on a row never also unfolds it.
        if (selectingRef.current) return;
        noteAnchor(hold ?? (key.startsWith('detail:') ? key.slice('detail:'.length) : key));
        setOpen((current) => {
            const copy = new Map(current);
            copy.set(key, next);
            onOpenChange.current?.(copy);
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

    // §5.4: a new wait scrolls the pending card into view, just above the tray.
    const lastPending = useRef<string | null>(pending);
    useLayoutEffect(() => {
        if (pending !== null && pending !== lastPending.current) place.current.atEnd = true;
        lastPending.current = pending;
    }, [pending]);

    useLayoutEffect(() => {
        const element = scroller.current;
        if (element === null) return;
        // The reader may have moved since the list last set the scroll, with its event still to
        // run: a render can come first. Their place now is the one to keep, not a stale end.
        if (place.current.setByList !== null && Math.abs(element.scrollTop - place.current.setByList) > 2 && readerScrolled(element, place.current, STICK_TO_END_PX)) {
            visible.current = firstVisibleRow(element);
        }
        const noted = anchor.current;
        /** The row this layout held in place, which stays the reader's place until they scroll. */
        let held: RowAnchor | null = null;
        if (noted !== null) {
            anchor.current = null;
            if (holdTarget(element, noted.key) !== null) {
                // What follows is the reader's doing, not new output: stop holding the end.
                place.current.atEnd = false;
                held = holdRow(element, place.current, room.current, noted);
                // Rows before it that this change resized are held already: not twice.
                noteHeights.current();
            }
        } else if (place.current.atEnd && range.end === rows.length) {
            // New rows fill the room a held row left below first, then the end is held.
            settleRoom(element, place.current, room.current);
            scrollListTo(element, place.current, element.scrollHeight);
        } else if (visible.current !== null) {
            // §5.3: anything that changed above the reader (an older page, a row's real height)
            // moves the scroll by what it moved their first visible row.
            restoreRow(element, place.current, visible.current);
            if (rowWithKey(element, visible.current.key) !== null) held = visible.current;
        }
        settleRoom(element, place.current, room.current);
        /*
         * A page mounted above is held in place with its new rows at their guessed heights, and the
         * next frame draws those near the screen at their real ones. The row held here stays the
         * reader's place (`useKeepPlace` then moves the scroll for every row before it that
         * changes), rather than the first row now on screen, which is one of those new rows.
         */
        visible.current = held ?? firstVisibleRow(element);
    }, [rows, range.start, range.end, sends, bottomInset]);

    noteHeights.current = useKeepPlace(scroller, place, mounted, visible, room);

    /*
     * Find (T8): the current match on screen. First what holds it opens (its turn's fold, the row
     * itself for an output or a diff, a notice's detail); then, once a layout has drawn it, the run
     * around it is mounted and it is scrolled to the middle. The reader's place is then the match.
     */
    const find = props.find ?? null;
    const reveal = useRef<{ readonly item: string; readonly seq: number; waiting: boolean } | null>(null);
    const revealedSeq = useRef<number | null>(null);
    useLayoutEffect(() => {
        if (find === null || find.match === null || find.seq === revealedSeq.current) return;
        revealedSeq.current = find.seq;
        const match = find.match;
        const folds = foldsToReveal({ items: props.items, pending, running, folds: open }, match.item) ?? [];
        const opens = [...folds];
        const needs = revealFor(match.part);
        if (needs === 'open') opens.push(match.item);
        if (needs === 'detail') opens.push(`detail:${match.item}`);
        // A file in a turn's strip: the item is the turn's end, which keys its strip's toggles.
        if (needs === 'files-more') opens.push(filesMoreKey(match.item));
        if (needs === 'command-files') opens.push(commandFilesKey(match.item));
        const missing = opens.filter((key) => open.get(key) !== true);
        reveal.current = { item: match.item, seq: find.seq, waiting: missing.length > 0 };
        if (missing.length > 0) {
            setOpen((current) => {
                const copy = new Map(current);
                for (const key of missing) copy.set(key, true);
                onOpenChange.current?.(copy);
                return copy;
            });
        }
    });
    useLayoutEffect(() => {
        const target = reveal.current;
        const element = scroller.current;
        if (target === null || element === null) return;
        const key = rowKeyForItem(rows, target.item);
        const index = key === null ? -1 : keys.indexOf(key);
        if (index < 0) {
            // What holds it opens in this very commit; the next layout draws it.
            if (target.waiting) target.waiting = false;
            else reveal.current = null;
            return;
        }
        if (index < range.start || index >= range.end) {
            setMount(mountAround(keys, index, limits));
            return;
        }
        const row = rowWithKey(element, key as string);
        if (row === null) return;
        reveal.current = null;
        clearRoom(room.current);
        place.current.atEnd = false;
        const box = element.getBoundingClientRect();
        const rect = row.getBoundingClientRect();
        const middle = rect.top - box.top + element.scrollTop - Math.max(0, (element.clientHeight - Math.min(rect.height, element.clientHeight)) / 2);
        scrollListTo(element, place.current, Math.max(0, middle));
        visible.current = firstVisibleRow(element);
    });
    const currentRow = find === null || find.match === null ? null : rowKeyForItem(rows, find.match.item);

    // Find (T8): mark every occurrence on screen, the current one apart.
    const findQuery = find === null ? '' : find.query.trim().toLowerCase();
    const findMatch = find?.match ?? null;
    useEffect(() => {
        const api = highlightApi();
        const element = scroller.current;
        if (api === null || element === null) return;
        if (findQuery === '') {
            api.registry.delete(FIND_HIGHLIGHT);
            api.registry.delete(FIND_CURRENT_HIGHLIGHT);
            return;
        }
        const all = textRanges(element, findQuery);
        let current: Range | undefined;
        if (findMatch !== null && currentRow !== null) {
            const row = rowWithKey(element, currentRow);
            const inRow = row === null ? [] : textRanges(row, findQuery);
            current = inRow[Math.min(findMatch.occurrence, inRow.length - 1)];
        }
        const others = current === undefined ? all : all.filter((range) => !(range.startContainer === current.startContainer && range.startOffset === current.startOffset));
        api.registry.set(FIND_HIGHLIGHT, new api.Highlight(...others));
        if (current !== undefined) api.registry.set(FIND_CURRENT_HIGHLIGHT, new api.Highlight(current));
        else api.registry.delete(FIND_CURRENT_HIGHLIGHT);
    }, [findQuery, findMatch, currentRow, rows, range.start, range.end, open]);
    useEffect(
        () => () => {
            const api = highlightApi();
            api?.registry.delete(FIND_HIGHLIGHT);
            api?.registry.delete(FIND_CURRENT_HIGHLIGHT);
        },
        []
    );

    /*
     * Text size (T8, §5.6): two fingers pinching the list scale its type live, from the size it had
     * when they landed, and the size they end on is handed to the view to keep. One finger is the
     * list's own scroll; `touch-action: pan-y` keeps the browser from zooming the page instead.
     */
    const [pinchSize, setPinchSize] = useState<number | null>(null);
    const pinch = useRef<{ readonly distance: number; readonly size: number; last: number } | null>(null);
    const onPinchTextSize = useRef(props.onPinchTextSize);
    onPinchTextSize.current = props.onPinchTextSize;
    const baseSize = props.textSize ?? CHAT_TEXT_PX;
    const shownSize = pinchSize ?? baseSize;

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

    /*
     * §5.3: within one screen of the top, the page before. Asked after every layout (a short
     * conversation is already within a screen of its top) and on the reader's scrolling; the view
     * asks once per page however often it is told.
     */
    const loadEarlier = useRef(props.onLoadEarlier);
    loadEarlier.current = props.onLoadEarlier;
    const nearTop = useCallback((): void => {
        const element = scroller.current;
        if (element === null || start !== 'more' || range.start !== 0) return;
        if (element.clientHeight > 0 && element.scrollTop < element.clientHeight) {
            /*
             * The reader is up here whether or not the scroll event that brought them has run yet:
             * a render between a scroll and its event (a store update, a page arriving) can ask
             * first. Settle where they are before the page is asked for, or its arrival would read
             * a stale "at the end" and take them there. A position the list set itself keeps the
             * place the list is holding.
             */
            if (readerScrolled(element, place.current, STICK_TO_END_PX) || visible.current === null) visible.current = firstVisibleRow(element);
            loadEarlier.current?.();
        }
    }, [start, range.start]);
    useLayoutEffect(nearTop);

    /*
     * §5.3: "↓ 2 new". Items that arrive on the end while the reader is away from it are counted
     * (not a page arriving above, not an update in place, not thinking, which says nothing new),
     * and the count goes when the reader is back at the end.
     */
    const seen = useRef<ReadonlySet<string>>(new Set(props.items.map((item) => item.id)));
    const [fresh, setFresh] = useState(0);
    useEffect(() => {
        const before = seen.current;
        let lastSeen = -1;
        props.items.forEach((item, index) => {
            if (before.has(item.id)) lastSeen = index;
        });
        const arrived = props.items.slice(lastSeen + 1).filter((item) => !before.has(item.id) && item.kind !== 'thinking').length;
        seen.current = new Set(props.items.map((item) => item.id));
        if (place.current.atEnd) setFresh(0);
        else if (arrived > 0) setFresh((count) => count + arrived);
    }, [props.items]);
    const toEnd = useCallback((): void => {
        const element = scroller.current;
        place.current.atEnd = true;
        setFresh(0);
        if (range.end < rows.length) setMount((state) => ({ top: state.top, bottom: null }));
        clearRoom(room.current);
        if (element !== null) scrollListTo(element, place.current, element.scrollHeight);
    }, [range.end, rows.length]);

    // §5.6: a quiet log, and a status line for a turn ending and a new wait.
    const memory = useRef<AnnounceMemory | null>(null);
    const [announcement, setAnnouncement] = useState('');
    useEffect(() => {
        const next = chatAnnouncement(memory.current, props.items, pending, props.agent);
        memory.current = next.memory;
        if (next.words !== null) setAnnouncement(next.words);
    }, [props.items, pending, props.agent]);

    const style = {
        [CHAT_TEXT_VAR]: `${String(shownSize)}px`,
        overflowAnchor: 'none',
        WebkitOverflowScrolling: 'touch',
        touchAction: props.onPinchTextSize === undefined ? undefined : 'pan-y',
        color: chatStyle.text
    } as CSSProperties;
    const selectStyle: CSSProperties | undefined = selecting ? ({ userSelect: 'text', WebkitUserSelect: 'text', WebkitTouchCallout: 'default' } as CSSProperties) : undefined;

    return (
        <ChatActionsProvider actions={props.actions}>
            <ChatFullPartsProvider parts={props.fullParts}>
            <ChatClockProvider clock={clock}>
                <style>{CHAT_MOTION_CSS}</style>
                {find === null ? null : <style>{CHAT_FIND_CSS}</style>}
                <div className="relative h-full min-h-0">
                <div
                    ref={scroller}
                    data-testid={props.testID ?? 'phone-chat-list'}
                    // What a long session costs the page (§5.7), for the audit's phone-chat-long: every row, and the run mounted.
                    data-rows={rows.length}
                    data-mounted-start={range.start}
                    data-mounted-end={range.end}
                    data-text-size={shownSize}
                    data-selecting={selecting ? 'true' : undefined}
                    className="h-full min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain"
                    style={style}
                    onTouchStart={(event) => {
                        if (onPinchTextSize.current === undefined || event.touches.length !== 2) return;
                        const distance = touchDistance(event.touches);
                        if (distance > 0) pinch.current = { distance, size: shownSize, last: shownSize };
                    }}
                    onTouchMove={(event) => {
                        const held = pinch.current;
                        if (held === null || event.touches.length !== 2) return;
                        const next = clampChatTextSize(held.size * (touchDistance(event.touches) / held.distance));
                        if (next === held.last) return;
                        held.last = next;
                        setPinchSize(next);
                    }}
                    onTouchEnd={(event) => {
                        const held = pinch.current;
                        if (held === null || event.touches.length >= 2) return;
                        pinch.current = null;
                        if (held.last !== held.size) onPinchTextSize.current?.(held.last);
                        setPinchSize(null);
                    }}
                    onTouchCancel={() => {
                        pinch.current = null;
                        setPinchSize(null);
                    }}
                    onScroll={(event) => {
                        const element = event.currentTarget;
                        // The reader's scroll notes their place; the list's own echo keeps the row it held.
                        if (readerScrolled(element, place.current, STICK_TO_END_PX) || visible.current === null) visible.current = firstVisibleRow(element);
                        settleRoom(element, place.current, room.current);
                        if (place.current.atEnd && fresh > 0) setFresh(0);
                        nearTop();
                    }}
                >
                    <div
                        ref={setContent}
                        role="log"
                        aria-live="off"
                        aria-label={`Chat with ${agentWord(props.agent)}`}
                        // The padding is keep-place.ts's LIST_PAD_PX, and where the list makes room.
                        className="flex min-h-full flex-col gap-[9px] px-[14px] pt-[10px] pb-[10px]"
                        style={selectStyle}
                    >
                        <div aria-hidden data-list-spacer className="mt-auto" />
                        {range.start > 0 ? (
                            <div ref={topSentinel} className="flex justify-center">
                                <button type="button" className="flex min-h-[44px] items-center px-[12px] font-semibold" style={{ color: chatStyle.accent, fontSize: chatFont(12.5) }} onClick={earlier}>
                                    Show earlier
                                </button>
                            </div>
                        ) : start === 'loading' ? (
                            <p className="m-0 flex min-h-[44px] items-center justify-center" data-testid="phone-chat-start" data-start="loading" style={{ fontSize: chatFont(12), color: chatStyle.dim }}>
                                Loading earlier…
                            </p>
                        ) : start === 'start' ? (
                            <p className="m-0 flex min-h-[44px] items-center justify-center" data-testid="phone-chat-start" data-start="start" style={{ fontSize: chatFont(12), color: chatStyle.dim }}>
                                Start of the conversation
                            </p>
                        ) : start === 'more' || start === 'error' ? (
                            // Reaching the top asks for it on its own; the button is for a keyboard,
                            // a screen reader, and a page that failed.
                            <div className="flex justify-center" data-testid="phone-chat-start" data-start={start}>
                                <button
                                    type="button"
                                    className="flex min-h-[44px] items-center px-[12px] font-semibold"
                                    style={{ color: start === 'error' ? chatStyle.errorLine : chatStyle.accent, fontSize: chatFont(12.5) }}
                                    onClick={() => props.onLoadEarlier?.()}
                                >
                                    {start === 'error' ? "Couldn't load earlier messages. Try again" : 'Load earlier'}
                                </button>
                            </div>
                        ) : null}
                        {mounted.map((row, index) => (
                            <ChatRowFrame key={row.key} row={row} current={row.key === currentRow}>
                                {/* The dock's unconfirmed messages go before a trailing working row. */}
                                {index === mounted.length - 1 && row.kind === 'working' && range.end === rows.length ? <SendBubbles sends={sends} /> : null}
                                <ChatRowView row={row} agent={props.agent} open={open} onToggle={onToggle} workingSince={props.workingSince ?? null} />
                            </ChatRowFrame>
                        ))}
                        {range.end === rows.length && mounted.at(-1)?.kind !== 'working' ? <SendBubbles sends={sends} /> : null}
                        {range.end < rows.length ? (
                            <div className="flex justify-center">
                                <button type="button" className="flex min-h-[44px] items-center px-[12px] font-semibold" style={{ color: chatStyle.accent, fontSize: chatFont(12.5) }} onClick={later}>
                                    Show newer
                                </button>
                            </div>
                        ) : null}
                        {/* §5.4: the room the prompt tray takes over the list, so the end (the pending card) sits above it. */}
                        {bottomInset > 0 ? <div aria-hidden data-testid="phone-chat-tray-room" className="shrink-0" style={{ height: bottomInset }} /> : null}
                    </div>
                    <p role="status" aria-live="polite" className="sr-only" data-testid="phone-chat-announcer">
                        {announcement}
                    </p>
                </div>
                {fresh > 0 ? (
                    <button
                        type="button"
                        data-testid="phone-chat-new"
                        aria-label={`${String(fresh)} new ${fresh === 1 ? 'message' : 'messages'}. Go to the end.`}
                        className="absolute left-1/2 z-10 flex h-[34px] -translate-x-1/2 items-center gap-[6px] rounded-full px-[14px] font-semibold"
                        style={{ bottom: 12 + bottomInset, fontSize: chatFont(13), background: chatStyle.pillFill, color: chatStyle.pillText, boxShadow: chatStyle.pillShadow }}
                        onClick={toEnd}
                    >
                        <span aria-hidden>↓</span>
                        {String(fresh)} new
                    </button>
                ) : null}
                </div>
            </ChatClockProvider>
            </ChatFullPartsProvider>
        </ChatActionsProvider>
    );
}

const NO_SENDS: readonly ChatSend[] = [];

function ChatRowFrame(props: { readonly row: ChatRow; readonly current: boolean; readonly children: ReactNode }): ReactElement {
    return (
        <div
            data-row-key={props.row.key}
            data-row-kind={props.row.kind}
            data-find-current={props.current ? 'true' : undefined}
            className="flex min-w-0 flex-col"
            style={
                {
                    contentVisibility: 'auto',
                    containIntrinsicSize: `auto ${String(ROW_HEIGHT_GUESS[props.row.kind])}px`,
                    ...(props.current ? { borderRadius: 10, boxShadow: `0 0 0 2px ${chatStyle.findRing}` } : {})
                } as CSSProperties
            }
        >
            {props.children}
        </div>
    );
}

/** The dock's messages the transcript has not shown yet, each a bubble on the end (§5.4). */
function SendBubbles(props: { readonly sends: readonly ChatSend[] }): ReactElement | null {
    if (props.sends.length === 0) return null;
    return (
        <>
            {props.sends.map((send) => (
                <div key={`send:${String(send.id)}`} data-send-key={`send:${String(send.id)}`} data-row-kind="send" className="flex min-w-0 flex-col pb-[9px]">
                    <SendingBubble text={send.text} phase={send.phase} photos={send.photos} files={send.files.map(sentFileChip)} />
                </div>
            ))}
        </>
    );
}

/** The agent's text, and when the daemon cut it at 64 KB (T1's `more`), Show all (§3.6). */
function AgentTextRow(props: { readonly item: Extract<ChatItem, { kind: 'agent-text' }>; readonly agent: ChatAgent }): ReactElement {
    const actions = useChatActions();
    const full = useFullPart(props.item.id, 'text');
    return (
        <div className="min-w-0">
            <span className="sr-only">{agentWord(props.agent)} said: </span>
            {full?.state === 'text' ? (
                <p data-chat-part="text-all" className="m-0 break-words whitespace-pre-wrap" style={{ fontSize: chatFont(15), lineHeight: 1.5, overflowWrap: 'anywhere' }}>
                    {full.text}
                </p>
            ) : (
                <AgentText markdown={props.item.markdown} html={props.item.html} />
            )}
            {props.item.more === true && full?.state !== 'text' ? (
                <button
                    type="button"
                    className="-mb-[8px] flex min-h-[44px] items-center font-semibold"
                    style={{ color: full?.state === 'error' ? chatStyle.errorLine : chatStyle.accent, fontSize: chatFont(12.5) }}
                    disabled={full?.state === 'loading'}
                    onClick={() => actions.onShowAll(props.item, 'text')}
                >
                    {full?.state === 'loading' ? 'Loading…' : full?.state === 'error' ? "Couldn't load the rest. Try again" : 'Show all'}
                </button>
            ) : null}
        </div>
    );
}

function ChatRowView(props: {
    readonly row: ChatRow;
    readonly agent: ChatAgent;
    readonly open: ReadonlyMap<string, boolean>;
    readonly onToggle: (key: string, open: boolean, hold?: string) => void;
    readonly workingSince: number | null;
}): ReactElement {
    const { row, open, onToggle } = props;
    switch (row.kind) {
        case 'prompt':
            return <PromptBubble item={row.item} agent={props.agent} />;
        case 'peer':
            return <PeerBubble item={row.item} />;
        case 'text':
            return <AgentTextRow item={row.item} agent={props.agent} />;
        case 'thinking':
            return <ThinkingRow item={row.item} open={open.get(row.item.id) === true} onToggle={onToggle} />;
        case 'tool':
            return <ToolRow item={row.item} open={open.get(row.item.id) ?? row.defaultOpen} defaultOpen={row.defaultOpen} onToggle={onToggle} />;
        case 'notice':
            return <NoticeRow item={row.item} open={open.get(`detail:${row.item.id}`) === true} onToggle={onToggle} />;
        case 'fold':
            return <FoldRow rowKey={row.key} fold={row.fold} variant={row.variant} open={row.open} end={row.end} steps={row.steps} summaries={row.summaries} onToggle={onToggle} />;
        case 'duration':
            return <DurationLine end={row.end} steps={row.steps} />;
        case 'files': {
            const { kind: _kind, key, ...fields } = row;
            return <FilesStrip {...fields} rowKey={key} onToggle={onToggle} />;
        }
        case 'pending':
            return <PendingCard item={row.item} agent={props.agent} />;
        case 'working':
            return <WorkingRow mode={row.mode} tool={row.tool} since={props.workingSince} />;
    }
}
