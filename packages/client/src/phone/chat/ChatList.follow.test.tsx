/**
 * The list's place as items arrive, pages load and folds open (CHAT-VIEW.md §5.3), over a laid-out
 * list: jsdom lays nothing out, so every row here is 100 px tall in a 600 px scroller, the content
 * box is padded as the real one is (`LIST_PAD_PX`, more where the list makes room), rows shorter
 * than the screen sit at its foot (the `mt-auto` spacer), and the scroller's scroll position is
 * real (clamped to what there is to scroll).
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ChatItem } from '@kelpi/core/transcript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatList, type ChatListProps } from './ChatList';
import { Conversation, fileRef } from './fixtures';
import { LIST_PAD_PX } from './keep-place';
import { commandFilesKey, earlierFoldKey, filesMoreKey, workedFoldKey } from './layout';

const ROW_PX = 100;
/** The scroller's height: 600 px, less when a test grows the dock under it. */
const VIEW_DEFAULT_PX = 600;
let VIEW_PX = VIEW_DEFAULT_PX;
const LIST = 'phone-chat-list';

const positions = new WeakMap<Element, number>();
const saved: { name: string; target: object; descriptor: PropertyDescriptor | undefined }[] = [];

function patch(target: object, name: string, descriptor: PropertyDescriptor): void {
    saved.push({ name, target, descriptor: Object.getOwnPropertyDescriptor(target, name) });
    Object.defineProperty(target, name, { configurable: true, ...descriptor });
}

function scrollerOf(element: Element): HTMLElement | null {
    return element.closest(`[data-testid="${LIST}"]`);
}

function rowsOf(scroller: Element): Element[] {
    return Array.from(scroller.querySelectorAll('[data-row-key]'));
}

function isScroller(element: Element): boolean {
    return element instanceof HTMLElement && element.dataset['testid'] === LIST;
}

/** A row's height: `ROW_PX` unless a test gives it its "real" one (`rowHeights`). */
const rowHeights = new WeakMap<Element, number>();

function heightOf(row: Element): number {
    const given = rowHeights.get(row);
    if (given !== undefined) return given;
    const parts = filesParts(row);
    if (parts.length > 0) return FILES_PAD_PX + parts.length * FILE_PART_PX;
    return ROW_PX;
}

/**
 * A "Files changed" row is laid out one part under another, each `FILE_PART_PX`: its chips, its
 * "+N more" or "Show fewer", its commands chip and, open, each file of the commands' list. So the
 * row grows and shrinks with what its toggles open, and a toggle's place in it moves.
 */
const FILE_PART_PX = 30;
const FILES_PAD_PX = 10;
const FILE_PARTS = '[data-chat-part="file-chip"], [data-chat-part="files-more"], [data-chat-part="files-commands"], [data-chat-part="command-file"]';

function filesParts(row: Element): Element[] {
    return Array.from(row.querySelectorAll(FILE_PARTS));
}

/** Where a part of a files row is below its row's top. */
function partOffset(part: Element): number | null {
    const row = part.closest('[data-row-key]');
    if (row === null) return null;
    const index = filesParts(row).indexOf(part);
    return index < 0 ? null : FILES_PAD_PX + index * FILE_PART_PX;
}

function contentOf(scroller: Element): HTMLElement | null {
    return scroller.querySelector<HTMLElement>('[role="log"]');
}

function padOf(scroller: Element, side: 'paddingTop' | 'paddingBottom'): number {
    const value = contentOf(scroller)?.style[side] ?? '';
    return value === '' ? LIST_PAD_PX : Number.parseFloat(value);
}

/** The rows and the content box's padding, whether or not they fill the screen. */
function naturalHeight(scroller: Element): number {
    return padOf(scroller, 'paddingTop') + rowsOf(scroller).reduce((sum, row) => sum + heightOf(row), 0) + padOf(scroller, 'paddingBottom');
}

function contentHeight(scroller: Element): number {
    return Math.max(VIEW_PX, naturalHeight(scroller));
}

/** What the spacer takes to sit rows shorter than the screen at its foot. */
function footOf(scroller: Element): number {
    return Math.max(0, VIEW_PX - naturalHeight(scroller));
}

beforeEach(() => {
    VIEW_PX = VIEW_DEFAULT_PX;
    patch(HTMLElement.prototype, 'scrollTop', {
        get(this: HTMLElement) {
            if (!isScroller(this)) return 0;
            // Content that shrank under the scroll clamps it, as a browser's layout does.
            const top = Math.max(0, Math.min(positions.get(this) ?? 0, contentHeight(this) - VIEW_PX));
            positions.set(this, top);
            return top;
        },
        set(this: HTMLElement, value: number) {
            if (!isScroller(this)) return;
            positions.set(this, Math.max(0, Math.min(value, contentHeight(this) - VIEW_PX)));
        }
    });
    patch(HTMLElement.prototype, 'scrollHeight', {
        get(this: HTMLElement) {
            return isScroller(this) ? contentHeight(this) : 0;
        }
    });
    patch(HTMLElement.prototype, 'clientHeight', {
        get(this: HTMLElement) {
            return isScroller(this) ? VIEW_PX : 0;
        }
    });
    patch(Element.prototype, 'getBoundingClientRect', {
        value(this: Element) {
            if (isScroller(this)) return DOMRect.fromRect({ x: 0, y: 0, width: 393, height: VIEW_PX });
            const scroller = scrollerOf(this);
            if (scroller !== null && this.hasAttribute('data-row-key')) {
                const rows = rowsOf(scroller);
                const above = rows.slice(0, rows.indexOf(this)).reduce((sum, row) => sum + heightOf(row), 0);
                const top = padOf(scroller, 'paddingTop') + footOf(scroller) + above - scroller.scrollTop;
                return DOMRect.fromRect({ x: 0, y: top, width: 393, height: heightOf(this) });
            }
            if (scroller !== null && this.hasAttribute('data-hold-key')) {
                const row = this.closest('[data-row-key]');
                const offset = partOffset(this);
                if (row !== null && offset !== null) return DOMRect.fromRect({ x: 0, y: row.getBoundingClientRect().top + offset, width: 120, height: FILE_PART_PX });
            }
            if (scroller !== null && this === contentOf(scroller)) return DOMRect.fromRect({ x: 0, y: -scroller.scrollTop, width: 393, height: contentHeight(scroller) });
            if (scroller !== null && this.hasAttribute('data-list-spacer')) {
                return DOMRect.fromRect({ x: 0, y: padOf(scroller, 'paddingTop') + footOf(scroller) - scroller.scrollTop, width: 393, height: 0 });
            }
            return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
        }
    });
});

afterEach(() => {
    cleanup();
    for (const entry of saved.splice(0).reverse()) {
        if (entry.descriptor === undefined) delete (entry.target as Record<string, unknown>)[entry.name];
        else Object.defineProperty(entry.target, entry.name, entry.descriptor);
    }
});

/** `turns` finished turns: a prompt and a reply each, so each is two rows. */
function turns(count: number, from = 1, prefix = 'c'): ChatItem[] {
    const c = new Conversation(Date.UTC(2026, 11, 8, 9) + from * 600_000, prefix);
    for (let turn = from; turn < from + count; turn += 1) {
        c.prompt(`Question ${String(turn)}`);
        c.text(`Answer ${String(turn)}`, `<p>Answer ${String(turn)}</p>`);
    }
    return c.items;
}

function list(props: Partial<ChatListProps> & { readonly items: readonly ChatItem[] }) {
    const view = render(<ChatList agent="claude" now={0} {...props} />);
    return {
        view,
        scroller: screen.getByTestId(LIST),
        rerender: (next: Partial<ChatListProps> & { readonly items: readonly ChatItem[] }) => view.rerender(<ChatList agent="claude" now={0} {...props} {...next} />)
    };
}

function readerScrollsTo(scroller: HTMLElement, top: number): void {
    scroller.scrollTop = top;
    fireEvent.scroll(scroller);
}

function maxScroll(scroller: HTMLElement): number {
    return scroller.scrollHeight - VIEW_PX;
}

describe('following new items (§5.3)', () => {
    it('opens at the end and stays there as items arrive', () => {
        const items = turns(10);
        const { scroller, rerender } = list({ items });
        expect(scroller.scrollTop).toBe(maxScroll(scroller));
        rerender({ items: [...items, ...turns(1, 11, 'n')] });
        expect(scroller.scrollTop).toBe(maxScroll(scroller));
        expect(screen.queryByTestId('phone-chat-new')).toBeNull();
    });

    it('does not move a reader who scrolled up: a pill says how many are new, and a tap goes to the end', () => {
        const items = turns(10);
        const { scroller, rerender } = list({ items });
        readerScrollsTo(scroller, 300);
        rerender({ items: [...items, ...turns(1, 11, 'n')] });
        expect(scroller.scrollTop).toBe(300);
        const pill = screen.getByTestId('phone-chat-new');
        expect(pill.textContent).toBe('↓2 new');
        expect(pill.getAttribute('aria-label')).toBe('2 new messages. Go to the end.');
        rerender({ items: [...items, ...turns(2, 11, 'n')] });
        expect(screen.getByTestId('phone-chat-new').textContent).toBe('↓4 new');
        fireEvent.click(screen.getByTestId('phone-chat-new'));
        expect(scroller.scrollTop).toBe(maxScroll(scroller));
        expect(screen.queryByTestId('phone-chat-new')).toBeNull();
    });

    it('forgets the count when the reader scrolls back to the end, and does not count an update or a page above', () => {
        const items = turns(10);
        const { scroller, rerender } = list({ items });
        readerScrollsTo(scroller, 300);
        const more = [...items, ...turns(1, 11, 'n')];
        rerender({ items: more });
        readerScrollsTo(scroller, maxScroll(scroller));
        expect(screen.queryByTestId('phone-chat-new')).toBeNull();
        readerScrollsTo(scroller, 300);
        // An item replaced in place and a page arriving above are not news.
        const updated = more.map((item) => (item.kind === 'agent-text' && item.markdown === 'Answer 10' ? { ...item, html: '<p>Answer ten</p>' } : item));
        rerender({ items: [...turns(2, -1, 'old'), ...updated] });
        expect(screen.queryByTestId('phone-chat-new')).toBeNull();
    });
});

describe('anchoring by hand (§5.3)', () => {
    it('keeps the row the reader is on where it was when an older page arrives above it', () => {
        const items = turns(6, 5);
        const { scroller, rerender } = list({ items, start: 'more' });
        readerScrollsTo(scroller, 350);
        const firstSeen = Math.floor(350 / ROW_PX);
        const key = (scroller.querySelectorAll('[data-row-key]')[firstSeen] as HTMLElement).dataset['rowKey'];
        const offset = (scroller.querySelectorAll('[data-row-key]')[firstSeen] as HTMLElement).getBoundingClientRect().top;
        const rowsBefore = scroller.querySelectorAll('[data-row-key]').length;
        rerender({ items: [...turns(4, 1, 'old'), ...items], start: 'start' });
        const rowsAfter = scroller.querySelectorAll('[data-row-key]').length;
        expect(rowsAfter).toBeGreaterThan(rowsBefore);
        const same = Array.from(scroller.querySelectorAll<HTMLElement>('[data-row-key]')).find((row) => row.dataset['rowKey'] === key) as HTMLElement;
        expect(same.getBoundingClientRect().top).toBe(offset);
        expect(scroller.scrollTop).toBe(350 + (rowsAfter - rowsBefore) * ROW_PX);
        expect(screen.getByText('Start of the conversation')).toBeTruthy();
    });

    it('keeps a fold under the finger as it opens, and the reader where they were', () => {
        // Two earlier turns that worked: each folds to its prompt, the fold, the reply.
        const c = new Conversation(Date.UTC(2026, 11, 8, 9), 'w');
        for (let turn = 1; turn <= 6; turn += 1) {
            c.prompt(`Question ${String(turn)}`);
            c.tool({ tool: 'read', name: 'Read', summary: `Read file${String(turn)}.js` });
            c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran npm test', command: 'npm test' });
            c.text(`Answer ${String(turn)}`, `<p>Answer ${String(turn)}</p>`);
            c.end(60_000, 2);
        }
        const { scroller } = list({ items: c.items });
        readerScrollsTo(scroller, 200);
        const fold = screen.getAllByRole('button', { name: /^Worked 1m/ })[1] as HTMLElement;
        const row = fold.closest('[data-row-key]') as HTMLElement;
        const top = row.getBoundingClientRect().top;
        act(() => fold.click());
        const again = Array.from(scroller.querySelectorAll<HTMLElement>('[data-row-key]')).find((candidate) => candidate.dataset['rowKey'] === row.dataset['rowKey']) as HTMLElement;
        expect(again.getBoundingClientRect().top).toBe(top);
        expect(screen.getAllByRole('button', { name: /^Worked 1m/ })[1]?.getAttribute('aria-expanded')).toBe('true');
    });
});

/** A ResizeObserver the test reports for, as the browser would after the next frame's layout. */
function fakeResizeObserver() {
    const observed = new Set<Element>();
    let callback: ResizeObserverCallback | null = null;
    class FakeObserver {
        constructor(next: ResizeObserverCallback) {
            callback = next;
        }
        observe(target: Element): void {
            observed.add(target);
        }
        unobserve(target: Element): void {
            observed.delete(target);
        }
        disconnect(): void {
            observed.clear();
        }
    }
    patch(globalThis, 'ResizeObserver', { value: FakeObserver, writable: true });
    return {
        /** Every observed row, at its height now. */
        report(): void {
            const entries = [...observed].map((target) => ({ target, borderBoxSize: [{ blockSize: heightOf(target), inlineSize: 393 }], contentRect: { height: heightOf(target) } }));
            act(() => callback?.(entries as unknown as ResizeObserverEntry[], {} as ResizeObserver));
        },
        /** Only this element changed size, as a browser reports it, and only if it is observed. */
        reportOnly(target: Element, height: number): void {
            if (!observed.has(target)) return;
            act(() => callback?.([{ target, borderBoxSize: [{ blockSize: height, inlineSize: 393 }], contentRect: { height } }] as unknown as ResizeObserverEntry[], {} as ResizeObserver));
        }
    };
}

/** Where the row with this key is, below the list's top edge. */
function topOf(scroller: HTMLElement, key: string): number {
    const row = rowsOf(scroller).find((candidate) => (candidate as HTMLElement).dataset['rowKey'] === key);
    return row === undefined ? Number.NaN : row.getBoundingClientRect().top;
}

function foldButton(scroller: HTMLElement, key: string): HTMLElement {
    const row = rowsOf(scroller).find((candidate) => (candidate as HTMLElement).dataset['rowKey'] === key) as HTMLElement;
    return row.querySelector('button[data-chat-part="fold"]') as HTMLElement;
}

/** Tap a fold, as a person does, and say how far its row moved on screen, in px. */
function tapMoves(scroller: HTMLElement, key: string, observer?: { report(): void }): number {
    const top = topOf(scroller, key);
    act(() => foldButton(scroller, key).click());
    // The next frame: rows drawn at their real heights (cards are taller than their guess).
    observer?.report();
    return Math.abs(topOf(scroller, key) - top);
}

/**
 * `earlier` turns that worked (each its prompt, its Worked fold and its reply when closed), then
 * the newest turn: `steps` file reads and a reply, or only a prompt when `steps` is 0.
 */
function workedConversation(earlier: number, steps: number): Conversation {
    const c = new Conversation(Date.UTC(2026, 11, 8, 9), 'w');
    for (let turn = 1; turn <= earlier; turn += 1) {
        c.prompt(`Question ${String(turn)}`);
        c.tool({ tool: 'read', name: 'Read', summary: `Read file${String(turn)}.js` });
        c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran npm test', command: 'npm test' });
        c.text(`Answer ${String(turn)}`, `<p>Answer ${String(turn)}</p>`);
        c.end(60_000, 2);
    }
    c.prompt('Check every paddock file');
    if (steps > 0) {
        for (let step = 1; step <= steps; step += 1) c.tool({ tool: 'read', name: 'Read', summary: `Read paddock${String(step)}.json`, file: fileRef(`data/paddock${String(step)}.json`) });
        c.text('Every paddock file checks out.', '<p>Every paddock file checks out.</p>');
        c.end(52_000, steps);
    }
    return c;
}

const turnOf = (c: Conversation, index: number): string => c.items.filter((item) => item.kind === 'prompt')[index]?.turn ?? '';

describe('the list cut from below: the dock under it grew (§5.5, a photo\'s chips)', () => {
    it('holds a reader at the end at the end, so the last message is not left under the dock', () => {
        const observer = fakeResizeObserver();
        const { scroller } = list({ items: turns(10) });
        observer.report();
        expect(scroller.scrollTop).toBe(maxScroll(scroller));
        // The chips row and its hint: the list is 90 px shorter, and nothing in it changed.
        VIEW_PX = VIEW_DEFAULT_PX - 90;
        observer.reportOnly(scroller, VIEW_PX);
        expect(scroller.scrollTop).toBe(maxScroll(scroller));
        // And back when the photos are sent.
        VIEW_PX = VIEW_DEFAULT_PX;
        observer.reportOnly(scroller, VIEW_PX);
        expect(scroller.scrollTop).toBe(maxScroll(scroller));
    });

    it('leaves a reader further up where they were: a box cut from below moves nothing they see', () => {
        const observer = fakeResizeObserver();
        const { scroller } = list({ items: turns(10) });
        observer.report();
        readerScrollsTo(scroller, 300);
        VIEW_PX = VIEW_DEFAULT_PX - 90;
        observer.reportOnly(scroller, VIEW_PX);
        expect(scroller.scrollTop).toBe(300);
    });
});

describe('a fold the person taps stays under the finger, opening and closing (§5.3)', () => {
    it('the newest turn\'s "N earlier steps", the reader at the end: its hidden steps open right under it, each once, and it does not move', () => {
        const c = workedConversation(4, 6);
        const { scroller } = list({ items: c.items });
        const key = earlierFoldKey(turnOf(c, 4));
        expect(scroller.scrollTop).toBe(maxScroll(scroller));
        // The turn ends in its summary, a line with nothing to tap in it.
        const summary = rowsOf(scroller).at(-1);
        expect(summary?.getAttribute('data-row-key')).toBe(workedFoldKey(turnOf(c, 4)));
        expect(summary?.getAttribute('data-row-kind')).toBe('duration');
        expect(summary?.querySelector('button, [aria-expanded]')).toBeNull();
        expect(tapMoves(scroller, key)).toBeLessThanOrEqual(1);
        expect(foldButton(scroller, key).getAttribute('aria-expanded')).toBe('true');
        // Every step between the prompt and the summary, each once, under "N earlier steps".
        const keys = rowsOf(scroller).map((row) => row.getAttribute('data-row-key') ?? '');
        const turnRows = rowsOf(scroller).slice(keys.indexOf(c.items.find((item) => item.kind === 'prompt' && item.text === 'Check every paddock file')?.id ?? ''));
        expect(turnRows.map((row) => row.getAttribute('data-row-kind'))).toEqual(['prompt', 'fold', 'tool', 'tool', 'tool', 'tool', 'tool', 'tool', 'text', 'duration']);
        expect(new Set(keys).size).toBe(keys.length);
        expect(tapMoves(scroller, key)).toBeLessThanOrEqual(1);
        expect(foldButton(scroller, key).getAttribute('aria-expanded')).toBe('false');
        expect(keys).not.toEqual(rowsOf(scroller).map((row) => row.getAttribute('data-row-key')));
    });

    it('the newest turn\'s "N earlier steps", when what opened under it is taller than its guess a frame later', () => {
        const observer = fakeResizeObserver();
        const c = workedConversation(4, 6);
        const { scroller } = list({ items: c.items });
        observer.report();
        const key = earlierFoldKey(turnOf(c, 4));
        const shown = rowsOf(scroller).filter((row) => row.getAttribute('data-row-kind') === 'tool');
        const top = topOf(scroller, key);
        act(() => foldButton(scroller, key).click());
        // The three reads that opened are drawn at 160 px, not the 100 they were held at.
        const opened = c.items.filter((item) => item.kind === 'tool' && item.turn === turnOf(c, 4)).slice(0, 3);
        for (const item of opened) rowHeights.set(rowsOf(scroller).find((row) => row.getAttribute('data-row-key') === item.id) as Element, 160);
        observer.report();
        expect(Math.abs(topOf(scroller, key) - top)).toBeLessThanOrEqual(1);
        // The three that showed are the same rows, never cards, and nothing in the list is a card.
        for (const row of shown) expect(row.isConnected).toBe(true);
        expect(scroller.querySelectorAll('[data-chat-part="file-card"]')).toHaveLength(0);
        expect(tapMoves(scroller, key, observer)).toBeLessThanOrEqual(1);
        expect(scroller.querySelectorAll('[data-chat-part="file-card"]')).toHaveLength(0);
    });

    it('the newest turn\'s "N earlier steps" at the very end, when what opened under it is shorter than its guess a frame later', () => {
        const observer = fakeResizeObserver();
        const c = workedConversation(4, 6);
        const { scroller } = list({ items: c.items });
        observer.report();
        const key = earlierFoldKey(turnOf(c, 4));
        expect(scroller.scrollTop).toBe(maxScroll(scroller));
        const top = topOf(scroller, key);
        act(() => foldButton(scroller, key).click());
        expect(Math.abs(topOf(scroller, key) - top)).toBeLessThanOrEqual(1);
        // The three reads that opened are 40 px, not the 100 they were held at: the list is 180 px
        // shorter below the fold.
        const opened = c.items.filter((item) => item.kind === 'tool' && item.turn === turnOf(c, 4)).slice(0, 3);
        for (const item of opened) rowHeights.set(rowsOf(scroller).find((row) => row.getAttribute('data-row-key') === item.id) as Element, 40);
        observer.report();
        expect(Math.abs(topOf(scroller, key) - top)).toBeLessThanOrEqual(1);
    });

    it('the newest turn\'s "N earlier steps": what it held opens below it, and it does not move', () => {
        const c = workedConversation(4, 6);
        const { scroller } = list({ items: c.items });
        const key = earlierFoldKey(turnOf(c, 4));
        readerScrollsTo(scroller, maxScroll(scroller) - 150);
        expect(tapMoves(scroller, key)).toBeLessThanOrEqual(1);
        expect(foldButton(scroller, key).getAttribute('aria-expanded')).toBe('true');
        expect(tapMoves(scroller, key)).toBeLessThanOrEqual(1);
        expect(foldButton(scroller, key).getAttribute('aria-expanded')).toBe('false');
    });

    it('the newest turn\'s summary is no handle: a tap on it opens nothing and moves nothing, and "N earlier steps" is the only fold', () => {
        const c = workedConversation(4, 6);
        const { scroller } = list({ items: c.items });
        const earlier = earlierFoldKey(turnOf(c, 4));
        const worked = workedFoldKey(turnOf(c, 4));
        const keys = () => rowsOf(scroller).map((row) => row.getAttribute('data-row-key') ?? '');
        const turnFolds = () =>
            Array.from(scroller.querySelectorAll('[data-chat-part="fold"]'))
                .map((fold) => fold.closest('[data-row-key]')?.getAttribute('data-row-key') ?? '')
                .filter((key) => key === earlier || key === worked);
        readerScrollsTo(scroller, maxScroll(scroller) - 150);
        const before = keys();
        const top = topOf(scroller, worked);
        const line = rowsOf(scroller).find((row) => row.getAttribute('data-row-key') === worked)?.querySelector('[data-chat-part="duration"]') as HTMLElement;
        act(() => fireEvent.click(line));
        expect(keys()).toEqual(before);
        expect(topOf(scroller, worked)).toBe(top);
        expect(foldButton(scroller, earlier).getAttribute('aria-expanded')).toBe('false');
        expect(turnFolds()).toEqual([earlier]);
        // Opened by "N earlier steps", the summary is the same line where it was below what opened.
        expect(tapMoves(scroller, earlier)).toBeLessThanOrEqual(1);
        expect(turnFolds()).toEqual([earlier]);
        expect(keys().at(-1)).toBe(worked);
        expect(rowsOf(scroller).at(-1)?.querySelector('button')).toBeNull();
    });

    it('an earlier turn\'s Worked fold: opening and closing, the reader mid-list', () => {
        const c = workedConversation(6, 6);
        const { scroller } = list({ items: c.items });
        readerScrollsTo(scroller, 400);
        const key = workedFoldKey(turnOf(c, 3));
        expect(topOf(scroller, key)).toBeGreaterThan(0);
        expect(tapMoves(scroller, key)).toBeLessThanOrEqual(1);
        expect(foldButton(scroller, key).getAttribute('aria-expanded')).toBe('true');
        expect(tapMoves(scroller, key)).toBeLessThanOrEqual(1);
        expect(foldButton(scroller, key).getAttribute('aria-expanded')).toBe('false');
        expect(scroller.scrollTop).toBe(400);
    });

    it('in a list shorter than the screen, where what opens below a fold would push it up', () => {
        // One turn that worked and the next prompt: four rows at the foot of the list.
        const c = workedConversation(1, 0);
        const { scroller } = list({ items: c.items });
        const key = workedFoldKey(turnOf(c, 0));
        expect(naturalHeight(scroller)).toBeLessThan(VIEW_PX);
        const content = contentOf(scroller) as HTMLElement;
        expect(tapMoves(scroller, key)).toBeLessThanOrEqual(1);
        expect(naturalHeight(scroller)).toBeGreaterThan(VIEW_PX);
        expect(content.style.paddingTop).not.toBe('');
        expect(tapMoves(scroller, key)).toBeLessThanOrEqual(1);
        // Short again, the room above made no difference, and is gone.
        expect(content.style.paddingTop).toBe('');
    });

    it('closed near the end, where what it held was what the scroll stood on; the room goes as the reader scrolls back up', () => {
        const c = workedConversation(6, 0);
        const { scroller } = list({ items: c.items });
        const key = workedFoldKey(turnOf(c, 5));
        expect(tapMoves(scroller, key)).toBeLessThanOrEqual(1);
        readerScrollsTo(scroller, maxScroll(scroller));
        const top = topOf(scroller, key);
        expect(top).toBeGreaterThan(0);
        expect(top).toBeLessThan(VIEW_PX);
        expect(tapMoves(scroller, key)).toBeLessThanOrEqual(1);
        const content = contentOf(scroller) as HTMLElement;
        expect(content.style.paddingBottom).toBe(`${String(LIST_PAD_PX + 2 * ROW_PX)}px`);
        // The reader scrolls up 50 px: only the 150 px the screen still reaches stays.
        readerScrollsTo(scroller, scroller.scrollTop - 50);
        expect(topOf(scroller, key)).toBe(top + 50);
        expect(content.style.paddingBottom).toBe(`${String(LIST_PAD_PX + 150)}px`);
        readerScrollsTo(scroller, scroller.scrollTop - 400);
        expect(content.style.paddingBottom).toBe('');
    });
});

describe('the "Files changed" toggles stay under the finger, opening and closing (§5.3)', () => {
    /**
     * `earlier` short turns, then a turn that edited `edited` files and whose commands changed
     * `commands` more; then, when `after`, a short turn, so the strip is not at the very end.
     */
    function stripConversation(edited: number, commands: number, after: boolean): Conversation {
        const c = new Conversation(Date.UTC(2026, 11, 8, 9), 's');
        for (let turn = 1; turn <= 4; turn += 1) {
            c.prompt(`Question ${String(turn)}`);
            c.text(`Answer ${String(turn)}`, `<p>Answer ${String(turn)}</p>`);
        }
        c.prompt('Merge the rotation branch');
        const files = Array.from({ length: edited }, (_, index) => fileRef(`data/paddock${String(index + 1)}.json`));
        for (const file of files) c.tool({ tool: 'edit', name: 'Edit', summary: `Edited ${file.display}`, file, diff: { path: file.path, change: 'edit', added: 1, removed: 1, hunks: [], more: false } });
        c.text('Merged.', '<p>Merged.</p>');
        c.end(60_000, edited, files, 'done', { commandFiles: Array.from({ length: commands }, (_, index) => fileRef(`src/merged/m${String(index)}.js`)) });
        if (after) {
            c.prompt('Thanks');
            c.text('You are welcome.', '<p>You are welcome.</p>');
        }
        return c;
    }

    /** The part of the strip with this hold key, as drawn now. */
    function held(scroller: HTMLElement, key: string): HTMLElement {
        return scroller.querySelector(`[data-hold-key="${key}"]`) as HTMLElement;
    }

    /** Tap a strip toggle and say how far `watch` (a hold key, or a row key) moved on screen. */
    function tapToggle(scroller: HTMLElement, key: string, watch: { hold?: string; row?: string }): number {
        const where = (): number => (watch.hold !== undefined ? held(scroller, watch.hold).getBoundingClientRect().top : topOf(scroller, watch.row ?? ''));
        const before = where();
        act(() => held(scroller, key).click());
        return Math.abs(where() - before);
    }

    const endID = (c: Conversation): string => c.items.find((item) => item.kind === 'turn-end' && item.turn === turnOf(c, 4))?.id ?? '';
    const filesKey = (c: Conversation): string => `files:${turnOf(c, 4)}`;

    it('"+N more" opens with the strip held, its new chips after the tap; "Show fewer" closes with its chip held, what went above it', () => {
        const c = stripConversation(10, 0, true);
        const { scroller } = list({ items: c.items });
        const more = filesMoreKey(endID(c));
        readerScrollsTo(scroller, maxScroll(scroller) - 120);
        expect(held(scroller, more).textContent).toBe('+4 more');
        const rowTop = topOf(scroller, filesKey(c));
        expect(tapToggle(scroller, more, { row: filesKey(c) })).toBeLessThanOrEqual(1);
        expect(held(scroller, more).textContent).toBe('Show fewer');
        expect(topOf(scroller, filesKey(c))).toBe(rowTop);
        // "Show fewer" is four chips further down than "+4 more" was; closing, it is what stays put.
        const fewerTop = held(scroller, more).getBoundingClientRect().top;
        expect(fewerTop - rowTop).toBe(FILES_PAD_PX + 10 * FILE_PART_PX);
        expect(tapToggle(scroller, more, { hold: more })).toBeLessThanOrEqual(1);
        expect(held(scroller, more).textContent).toBe('+4 more');
        expect(held(scroller, more).getBoundingClientRect().top).toBe(fewerTop);
    });

    it('the commands chip opens and closes its list below it without moving, the reader mid-list', () => {
        const c = stripConversation(2, 30, true);
        const { scroller } = list({ items: c.items });
        const commands = commandFilesKey(endID(c));
        readerScrollsTo(scroller, maxScroll(scroller) - 150);
        expect(tapToggle(scroller, commands, { hold: commands })).toBeLessThanOrEqual(1);
        expect(held(scroller, commands).getAttribute('aria-expanded')).toBe('true');
        expect(scroller.querySelectorAll('[data-chat-part="command-file"]')).toHaveLength(30);
        expect(tapToggle(scroller, commands, { hold: commands })).toBeLessThanOrEqual(1);
        expect(held(scroller, commands).getAttribute('aria-expanded')).toBe('false');
    });

    it('at the very end of the list, the newest turn\'s strip: the list makes room rather than move the toggle', () => {
        const c = stripConversation(10, 30, false);
        const { scroller } = list({ items: c.items });
        const more = filesMoreKey(endID(c));
        const commands = commandFilesKey(endID(c));
        expect(scroller.scrollTop).toBe(maxScroll(scroller));
        expect(rowsOf(scroller).at(-1)?.getAttribute('data-row-key')).toBe(filesKey(c));
        // Open the list, scroll to its end, and close it: what it held was what the scroll stood on.
        expect(tapToggle(scroller, commands, { hold: commands })).toBeLessThanOrEqual(1);
        readerScrollsTo(scroller, maxScroll(scroller));
        expect(tapToggle(scroller, commands, { hold: commands })).toBeLessThanOrEqual(1);
        // And "+N more", both ways, from the end.
        readerScrollsTo(scroller, maxScroll(scroller));
        expect(tapToggle(scroller, more, { row: filesKey(c) })).toBeLessThanOrEqual(1);
        readerScrollsTo(scroller, maxScroll(scroller));
        expect(tapToggle(scroller, more, { hold: more })).toBeLessThanOrEqual(1);
    });
});

describe('a page held in place while its rows take their real heights (§5.7, the audit\'s phone-chat-long)', () => {
    it("keeps the reader's row when the page's rows near it turn out shorter than their guess", () => {
        const observer = fakeResizeObserver();
        const items = turns(6, 5);
        const { scroller, rerender } = list({ items, start: 'more' });
        observer.report();
        readerScrollsTo(scroller, 350);
        const row = rowsOf(scroller)[3] as HTMLElement;
        const key = row.dataset['rowKey'];
        const offset = row.getBoundingClientRect().top;
        rerender({ items: [...turns(4, 1, 'old'), ...items], start: 'start' });
        const held = () => rowsOf(scroller).find((candidate) => (candidate as HTMLElement).dataset['rowKey'] === key) as HTMLElement;
        expect(held().getBoundingClientRect().top).toBe(offset);
        // The next frame draws the new rows nearest the reader at their real height, and the
        // observer's FIRST report of them says so: the guess they were held with must count.
        const added = rowsOf(scroller).slice(0, 8);
        for (const each of added.slice(-3)) rowHeights.set(each, 60);
        observer.report();
        expect(held().getBoundingClientRect().top).toBe(offset);
    });

    it('asks for the page before from a render that comes before the scroll event, and still keeps the place', () => {
        const onLoadEarlier = vi.fn();
        const items = turns(6, 5);
        const { scroller, rerender } = list({ items, start: 'more', onLoadEarlier });
        expect(scroller.scrollTop).toBe(maxScroll(scroller));
        // The reader is near the top, but the scroll event has not run: a render gets there first.
        scroller.scrollTop = 350;
        rerender({ items, start: 'more', onLoadEarlier, running: true });
        expect(onLoadEarlier).toHaveBeenCalled();
        const row = rowsOf(scroller)[3] as HTMLElement;
        const offset = row.getBoundingClientRect().top;
        rerender({ items: [...turns(4, 1, 'old'), ...items], start: 'start', onLoadEarlier, running: true });
        // Not taken to the end it had left: the row it was on is where it was.
        const same = rowsOf(scroller).find((candidate) => (candidate as HTMLElement).dataset['rowKey'] === row.dataset['rowKey']) as HTMLElement;
        expect(same.getBoundingClientRect().top).toBe(offset);
        expect(scroller.scrollTop).toBeLessThan(maxScroll(scroller));
    });
});

describe('paging back (§5.3)', () => {
    it('asks for the page before within one screen of the top, not before', () => {
        const onLoadEarlier = vi.fn();
        const { scroller } = list({ items: turns(10), start: 'more', onLoadEarlier });
        expect(onLoadEarlier).not.toHaveBeenCalled();
        readerScrollsTo(scroller, 900);
        expect(onLoadEarlier).not.toHaveBeenCalled();
        readerScrollsTo(scroller, 500);
        expect(onLoadEarlier).toHaveBeenCalled();
    });

    it('asks at once when the conversation is shorter than a screen, and never at its start', () => {
        const onLoadEarlier = vi.fn();
        const short = list({ items: turns(1), start: 'more', onLoadEarlier });
        expect(onLoadEarlier).toHaveBeenCalled();
        short.view.unmount();
        const atStart = vi.fn();
        list({ items: turns(1), start: 'start', onLoadEarlier: atStart });
        expect(atStart).not.toHaveBeenCalled();
    });
});
