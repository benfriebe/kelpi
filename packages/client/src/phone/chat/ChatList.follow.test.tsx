/**
 * The list's place as items arrive and pages load (CHAT-VIEW.md §5.3), over a laid-out list: jsdom
 * lays nothing out, so every row here is 100 px tall in a 600 px scroller, and the scroller's
 * scroll position is real (clamped to what there is to scroll).
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ChatItem } from '@kelpi/core/transcript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatList, type ChatListProps } from './ChatList';
import { Conversation } from './fixtures';

const ROW_PX = 100;
const VIEW_PX = 600;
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

function contentHeight(scroller: Element): number {
    return rowsOf(scroller).length * ROW_PX;
}

beforeEach(() => {
    patch(HTMLElement.prototype, 'scrollTop', {
        get(this: HTMLElement) {
            return isScroller(this) ? (positions.get(this) ?? 0) : 0;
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
                const index = rowsOf(scroller).indexOf(this);
                return DOMRect.fromRect({ x: 0, y: index * ROW_PX - scroller.scrollTop, width: 393, height: ROW_PX });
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
