/**
 * Keeping the reader's place (§5.3, §5.7): whether they are at the end, and where they are when
 * rows change size on their own.
 *
 * Two rules of the design meet here. Every row is `content-visibility: auto` (§5.7), so a row off
 * screen is laid out at a guessed height and takes its real one only when it nears the viewport.
 * And the list sets `overflow-anchor: none` (§5.3: Safari's anchoring moves lists we keep pinned,
 * research P15), so the browser will not hide those corrections. Left alone, the list would open
 * short of its end (the rows drawn on the way down were guessed), and a row taking its real height
 * above the reader would push what they are reading down the screen.
 *
 * So the list keeps a `ScrollPlace`:
 *
 *   - `atEnd`: the reader is within 48 px of the end (§5.3). Only the READER's scrolling changes
 *     it. The list's own moves (holding the end, putting a row back) note the position they set,
 *     and a scroll event that lands there is the list's echo, not the reader;
 *   - while at the end, any change of size keeps the end in view;
 *   - otherwise, a row BEFORE the reader's place (the first row they can see, or the row the list
 *     has just held in place, until they scroll) that grew or shrank moves the scroll by the same
 *     amount, so that row stays exactly where it was. A new row's height is noted as it mounts,
 *     the height a page mounted above was anchored with, so a guessed height corrected a frame
 *     later counts.
 *
 * Changes the list makes on purpose (a page mounted above, a fold opened) are anchored by the list
 * itself (`holdRow`), and the heights they changed are noted again then, so the observer only
 * absorbs the browser's own re-measuring. Where there is no `ResizeObserver` (jsdom) it does
 * nothing, and nothing there has a height anyway.
 *
 * A fold a person taps is held where it was, opening or closing, until they next scroll (§5.3,
 * "the row you tap never moves"): what it holds appears or goes around it, and the scroll moves
 * by whatever changed above it. Where the scroll cannot move that far (a list shorter than the
 * screen, a fold closed near the end) the list adds blank room above or below its rows instead
 * (`ListRoom`), and lets it go again as soon as that moves nothing on screen.
 */

import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';

const ROW_SELECTOR = '[data-row-key]';

export interface ScrollPlace {
    /** The reader is at the end, so new rows and new heights keep the end in view. */
    atEnd: boolean;
    /** The scroll position the list itself last set, to tell its echo from the reader. */
    setByList: number | null;
}

/** Move the list, noting that it was the list that moved it. */
export function scrollListTo(element: HTMLElement, place: ScrollPlace, top: number): void {
    element.scrollTop = top;
    place.setByList = element.scrollTop;
}

/**
 * A scroll event: the reader's, unless it lands where the list just put it. True when it was the
 * reader's (so the row they now see first is their place), false for the list's own echo (so the
 * row the list just held stays their place).
 */
export function readerScrolled(element: HTMLElement, place: ScrollPlace, stickPx: number): boolean {
    if (place.setByList !== null && Math.abs(element.scrollTop - place.setByList) < 1) return false;
    place.setByList = null;
    place.atEnd = element.scrollHeight - element.scrollTop - element.clientHeight <= stickPx;
    return true;
}

/** The mounted row with this key, if any. */
export function rowWithKey(element: HTMLElement, key: string): HTMLElement | null {
    return Array.from(element.querySelectorAll<HTMLElement>(ROW_SELECTOR)).find((row) => row.dataset['rowKey'] === key) ?? null;
}

/** A part of a row that holds its own place when tapped (`data-hold-key`): a "Files changed" toggle. */
const HOLD_SELECTOR = '[data-hold-key]';

/**
 * What a tap holds in place: the row with this key, or a part of a row that holds its own place
 * (`data-hold-key`, a "Files changed" toggle whose row is long, so the toggle and not the row's
 * top is what stays under the finger).
 */
export function holdTarget(element: HTMLElement, key: string): HTMLElement | null {
    return rowWithKey(element, key) ?? Array.from(element.querySelectorAll<HTMLElement>(HOLD_SELECTOR)).find((part) => part.dataset['holdKey'] === key) ?? null;
}

/** A row and how far its top is below the scroller's top edge (negative: partly above it). */
export interface RowAnchor {
    readonly key: string;
    readonly top: number;
}

/**
 * The first row the reader can see: the first whose bottom is below the scroller's top edge.
 * Rows are in document order, so their bottoms only grow, and a binary search finds it in a
 * handful of measurements even with 1,000 rows mounted.
 */
export function firstVisibleRow(element: HTMLElement): RowAnchor | null {
    const rows = element.querySelectorAll<HTMLElement>(ROW_SELECTOR);
    if (rows.length === 0) return null;
    const edge = element.getBoundingClientRect().top;
    let low = 0;
    let high = rows.length - 1;
    let found = -1;
    while (low <= high) {
        const middle = (low + high) >> 1;
        if ((rows[middle] as HTMLElement).getBoundingClientRect().bottom > edge + 1) {
            found = middle;
            high = middle - 1;
        } else {
            low = middle + 1;
        }
    }
    if (found < 0) return null;
    const row = rows[found] as HTMLElement;
    return { key: row.dataset['rowKey'] ?? '', top: row.getBoundingClientRect().top - edge };
}

/**
 * Put a noted row back where it was on screen (§5.3, "anchoring by hand"): an older page arriving
 * above it, or a row above it changing, moves the scroll by exactly what moved the row. True when
 * the list moved; false when the row is gone or already in place.
 */
export function restoreRow(element: HTMLElement, place: ScrollPlace, anchor: RowAnchor): boolean {
    const row = Array.from(element.querySelectorAll<HTMLElement>(ROW_SELECTOR)).find((candidate) => candidate.dataset['rowKey'] === anchor.key);
    if (row === undefined) return false;
    const shift = row.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.top;
    if (Math.abs(shift) < 1) return false;
    scrollListTo(element, place, element.scrollTop + shift);
    return true;
}

// ── Holding a tapped row, and the room that takes ───────────────────────────────────────

/** The padding the list's content box gives its rows at each end (`ChatList`'s log: `pt-[10px] pb-[10px]`). */
export const LIST_PAD_PX = 10;

/** The empty block that sits a short list's rows at its foot (`mt-auto`): the first child of the content box. */
const SPACER_SELECTOR = '[data-list-spacer]';

/**
 * Room the list adds above or below its rows, so that a row it holds stays where it was when the
 * scroll alone cannot put it there (§5.3, "the row you tap never moves"):
 *
 *   - **above**, when what changed below a row would need the scroll above its top: a fold opened
 *     in a list shorter than the screen, whose rows sit at its foot, so what opens below the fold
 *     would otherwise push it up;
 *   - **below**, when what went would need the scroll past its end: a fold closed near the end,
 *     where what it held was what the scroll stood on.
 *
 * It is padding on the content box (`content`), blank, and only ever where nothing was drawn. It
 * goes as soon as it can without moving anything on screen (`settleRoom`): room below as the reader
 * scrolls back up or new rows fill it, room above once the reader has scrolled past it or the rows
 * fit the screen again (they sit at its foot then, room or not).
 */
export interface ListRoom {
    content: HTMLElement | null;
    top: number;
    bottom: number;
}

function applyRoom(room: ListRoom): void {
    const content = room.content;
    if (content === null) return;
    content.style.paddingTop = room.top > 0 ? `${String(LIST_PAD_PX + room.top)}px` : '';
    content.style.paddingBottom = room.bottom > 0 ? `${String(LIST_PAD_PX + room.bottom)}px` : '';
}

/** How much of a short list's height its spacer takes to sit the rows at the foot (none when they fill it). */
function footSpace(room: ListRoom): number {
    const content = room.content;
    const spacer = content?.querySelector<HTMLElement>(SPACER_SELECTOR) ?? null;
    if (content === null || spacer === null) return 0;
    return Math.max(0, spacer.getBoundingClientRect().top - content.getBoundingClientRect().top - LIST_PAD_PX - room.top);
}

/** No room: the list as it is drawn when nothing is held. */
export function clearRoom(room: ListRoom): void {
    room.top = 0;
    room.bottom = 0;
    applyRoom(room);
}

/**
 * Hold a row `anchor.top` px below the scroller's top edge: the row a person tapped, as its fold
 * opens or closes (§5.3), or the first row before a page is mounted above it. What changed before
 * it moves the scroll by as much; where the scroll cannot go that far, the list makes room
 * (`ListRoom`). Returns where the row is now, which is where it was, or null when it is gone.
 *
 * `anchor.key` may name a part of a row instead (`holdTarget`): that part is held, and what is
 * returned is the row that holds it, as the reader's place is always a row.
 */
export function holdRow(element: HTMLElement, place: ScrollPlace, room: ListRoom, anchor: RowAnchor): RowAnchor | null {
    // One pass is exact; a second is for a layout that a first change of room reflowed.
    for (let pass = 0; pass < 3; pass += 1) {
        const row = holdTarget(element, anchor.key);
        if (row === null) return null;
        const shift = row.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.top;
        if (Math.abs(shift) < 0.5) break;
        const target = element.scrollTop + shift;
        const end = element.scrollHeight - element.clientHeight;
        if (target < -0.5) {
            // Room above, beyond what a short list's spacer would take back before it moved anything.
            room.top += footSpace(room) - target;
            applyRoom(room);
            scrollListTo(element, place, 0);
        } else if (target > end + 0.5) {
            room.bottom += target - end;
            applyRoom(room);
            scrollListTo(element, place, target);
        } else {
            scrollListTo(element, place, target);
        }
    }
    const held = holdTarget(element, anchor.key);
    const row = held === null ? null : held.matches(ROW_SELECTOR) ? held : held.closest<HTMLElement>(ROW_SELECTOR);
    return row === null ? null : { key: row.dataset['rowKey'] ?? anchor.key, top: row.getBoundingClientRect().top - element.getBoundingClientRect().top };
}

/**
 * Let go of the room nothing needs any more, moving nothing on screen: below, all but what the
 * screen still reaches past the last row; above, all of it once the reader has scrolled past it
 * (the scroll moves back by as much), or once the rows are short enough to sit at the foot of
 * the list again, where it makes no difference.
 */
export function settleRoom(element: HTMLElement, place: ScrollPlace, room: ListRoom): void {
    if (room.top === 0 && room.bottom === 0) return;
    if (room.bottom > 0) {
        const lastRowEnd = element.scrollHeight - room.bottom;
        const reached = Math.max(0, Math.ceil(element.scrollTop + element.clientHeight - lastRowEnd));
        if (reached < room.bottom) {
            room.bottom = reached;
            applyRoom(room);
        }
    }
    if (room.top > 0) {
        if (element.scrollHeight <= element.clientHeight + 0.5) {
            room.top = 0;
            applyRoom(room);
        } else if (element.scrollTop >= room.top) {
            const top = element.scrollTop - room.top;
            room.top = 0;
            applyRoom(room);
            scrollListTo(element, place, top);
        }
    }
}

/**
 * `anchor` is the reader's place as the list keeps it (`ChatList`'s first visible row, or the row
 * it just held in place): a row BEFORE it that changes size moves the scroll by the change, so
 * the anchor does not move. With no anchor, the rows that start above the viewport count.
 *
 * Returns `noteHeights`: after the list has held a row through a change it made (a fold opened
 * or closed), every row's height as it is now, so a row that changed in that same change ("N
 * earlier steps", whose list of summaries goes as it opens) is not counted a second time when the
 * observer reports it. `room` is let go of at the end before the end is held.
 */
export function useKeepPlace(
    scroller: RefObject<HTMLElement | null>,
    place: RefObject<ScrollPlace>,
    rowsVersion: unknown,
    anchor?: RefObject<RowAnchor | null>,
    room?: RefObject<ListRoom>
): () => void {
    const observer = useRef<ResizeObserver | null>(null);
    const heights = useRef(new WeakMap<Element, number>());

    // A layout effect, declared first, so the observer exists before the effect below observes
    // the first render's rows (layout effects run in order, and before any passive effect).
    useLayoutEffect(() => {
        const Observer = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
        const element = scroller.current;
        if (Observer === undefined || element === null) return;
        const resize = new Observer((entries) => {
            const now = place.current;
            // The reader has moved since the list last did, even if the scroll event that says
            // so has not run yet: they have left the end.
            // (Content that shrank under the end clamps the scroll too; that is still the end.)
            const stillAtEnd = element.scrollHeight - element.scrollTop - element.clientHeight <= 2;
            if (now.atEnd && now.setByList !== null && Math.abs(element.scrollTop - now.setByList) > 2 && !stillAtEnd) {
                now.atEnd = false;
                now.setByList = null;
            }
            if (now.atEnd) {
                for (const entry of entries) heights.current.set(entry.target, sizeOf(entry));
                if (room?.current !== undefined) settleRoom(element, now, room.current);
                scrollListTo(element, now, element.scrollHeight);
                return;
            }
            const top = element.getBoundingClientRect().top;
            const held = anchor?.current ?? null;
            const anchorRow = held === null ? null : rowWithKey(element, held.key);
            let shift = 0;
            for (const entry of entries) {
                // The list itself, shorter or taller from below (the dock grew: a photo's chips, a
                // longer draft): what the reader sees from the top stays put.
                if (entry.target === element) continue;
                // A row the window dropped reports a size of nothing: it moved nothing on screen.
                if (!entry.target.isConnected) {
                    resize.unobserve(entry.target);
                    continue;
                }
                const next = sizeOf(entry);
                const previous = heights.current.get(entry.target);
                heights.current.set(entry.target, next);
                // (A sub-pixel difference is the two ways of measuring one box, not a change.)
                if (previous === undefined || Math.abs(previous - next) < 0.5) continue;
                /*
                 * A row BEFORE the reader's place moves it, wherever that row is: above the screen,
                 * cut by its top edge, or on screen above the row the list just held there. After
                 * a page mounted above, those are rows anchored at their guessed heights that the
                 * next frame draws at their real ones (what was on screen of them was the guess's
                 * empty box). The reader's own row, and every row after it, grow downwards and
                 * move nothing they are reading.
                 */
                const before =
                    anchorRow !== null
                        ? entry.target !== anchorRow && (entry.target.compareDocumentPosition(anchorRow) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
                        : entry.target.getBoundingClientRect().top < top - 0.5;
                if (before) shift += next - previous;
            }
            if (shift !== 0) {
                /*
                 * Rows that shrank before the reader's place while the scroll stood at the very
                 * end (a fold held open there, its new rows shorter than their guess) have already
                 * pulled the scroll back with them: the browser clamps it to the shorter list. Count
                 * from where the list last put it, or the same change is taken off twice.
                 */
                const end = element.scrollHeight - element.clientHeight;
                const set = now.setByList;
                const from = set !== null && set > element.scrollTop && element.scrollTop >= end - 1 ? set : element.scrollTop;
                scrollListTo(element, now, from + shift);
            }
        });
        /*
         * The list's own box too (phase 2 attachments, CHAT-VIEW.md §5.5): when the dock under it
         * grows, a photo's chips coming in or the draft taking another line, the list is cut from
         * below. A reader at the end is held at the end, so the last message is not left under the
         * dock; one reading further up keeps their place, which a box cut from below never moves.
         */
        resize.observe(element);
        observer.current = resize;
        return () => {
            resize.disconnect();
            observer.current = null;
        };
    }, [scroller, place]);

    /*
     * Every render that may have mounted rows: observe the new ones (observing twice is a no-op).
     *
     * A new row's height is noted HERE, as laid out now, rather than at its first observation.
     * A page mounted above the reader is anchored in this same commit with every new row at its
     * guessed height (`content-visibility: auto`: nothing has decided yet that it is near the
     * screen), and the rows nearest the reader take their real height in the next frame, often
     * before the observer first reports them. Taking that first report as the baseline would
     * hide the change, and the reader would be moved by every guess that was wrong (measured in
     * the audit's `phone-chat-long`: 325 px a page with the guesses of `layout.ts`).
     */
    useLayoutEffect(() => {
        const resize = observer.current;
        const element = scroller.current;
        if (resize === null || element === null) return;
        for (const row of Array.from(element.querySelectorAll(ROW_SELECTOR))) {
            if (!heights.current.has(row)) heights.current.set(row, row.getBoundingClientRect().height);
            resize.observe(row);
        }
    }, [scroller, rowsVersion]);

    return useCallback(() => {
        const element = scroller.current;
        if (element === null) return;
        for (const row of Array.from(element.querySelectorAll(ROW_SELECTOR))) heights.current.set(row, row.getBoundingClientRect().height);
    }, [scroller]);
}

function sizeOf(entry: ResizeObserverEntry): number {
    const box = entry.borderBoxSize as readonly ResizeObserverSize[] | ResizeObserverSize | undefined;
    const first = Array.isArray(box) ? (box as readonly ResizeObserverSize[])[0] : (box as ResizeObserverSize | undefined);
    return first?.blockSize ?? entry.contentRect.height;
}
