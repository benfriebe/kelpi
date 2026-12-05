import { describe, expect, it } from 'vitest';

import { holdRow, LIST_PAD_PX, readerScrolled, rowWithKey, scrollListTo, settleRoom, type ListRoom, type RowAnchor, type ScrollPlace } from './keep-place';

/** A scroller with a height, which jsdom does not lay out. */
function scroller(scrollHeight: number, clientHeight: number): HTMLElement {
    const element = document.createElement('div');
    let top = 0;
    Object.defineProperty(element, 'scrollHeight', { get: () => scrollHeight });
    Object.defineProperty(element, 'clientHeight', { get: () => clientHeight });
    Object.defineProperty(element, 'scrollTop', {
        get: () => top,
        set: (value: number) => {
            top = Math.max(0, Math.min(value, scrollHeight - clientHeight));
        }
    });
    return element;
}

describe('the reader\'s place (§5.3)', () => {
    it('is at the end within 48 px of it, and not otherwise', () => {
        const element = scroller(2_000, 700);
        const place: ScrollPlace = { atEnd: true, setByList: null };
        element.scrollTop = 1_260;
        readerScrolled(element, place, 48);
        expect(place.atEnd).toBe(true);
        element.scrollTop = 1_200;
        readerScrolled(element, place, 48);
        expect(place.atEnd).toBe(false);
    });

    it('takes the list\'s own move for what it is, not the reader leaving the end', () => {
        const element = scroller(2_000, 700);
        const place: ScrollPlace = { atEnd: false, setByList: null };
        // A fold opened: the list put its row back, well above the end, and is not at the end.
        scrollListTo(element, place, 400);
        readerScrolled(element, place, 48);
        expect(place.atEnd).toBe(false);
        expect(place.setByList).toBe(400);
        // Holding the end: the echo leaves the reader at the end.
        place.atEnd = true;
        scrollListTo(element, place, element.scrollHeight);
        expect(element.scrollTop).toBe(1_300);
        readerScrolled(element, place, 48);
        expect(place.atEnd).toBe(true);
        // Then the reader scrolls up, and that one counts.
        element.scrollTop = 900;
        readerScrolled(element, place, 48);
        expect(place.atEnd).toBe(false);
        expect(place.setByList).toBeNull();
    });
});

/**
 * The chat's list as a browser lays it out: a content box padded by `LIST_PAD_PX` (more where the
 * list makes room), its spacer, and rows of known heights. While the rows are shorter than the
 * screen the spacer takes what is left and they sit at its foot; once they are not, it scrolls,
 * and the scroll is clamped to what there is.
 */
function laidOutList(heights: readonly number[], viewport: number) {
    const element = document.createElement('div');
    const content = document.createElement('div');
    const spacer = document.createElement('div');
    spacer.setAttribute('data-list-spacer', '');
    content.append(spacer);
    element.append(content);
    const height = new WeakMap<Element, number>();
    let count = 0;
    const row = (px: number): HTMLElement => {
        const each = document.createElement('div');
        each.dataset['rowKey'] = `r${String(count)}`;
        count += 1;
        height.set(each, px);
        return each;
    };
    for (const px of heights) content.append(row(px));
    const rows = (): HTMLElement[] => Array.from(content.querySelectorAll<HTMLElement>('[data-row-key]'));
    const pad = (side: 'paddingTop' | 'paddingBottom'): number => (content.style[side] === '' ? LIST_PAD_PX : Number.parseFloat(content.style[side]));
    const natural = (): number => pad('paddingTop') + rows().reduce((sum, each) => sum + (height.get(each) ?? 0), 0) + pad('paddingBottom');
    const total = (): number => Math.max(viewport, natural());
    const foot = (): number => Math.max(0, viewport - natural());
    let position = 0;
    const scrollTop = (): number => Math.max(0, Math.min(position, total() - viewport));
    Object.defineProperty(element, 'scrollHeight', { get: total });
    Object.defineProperty(element, 'clientHeight', { get: () => viewport });
    Object.defineProperty(element, 'scrollTop', {
        get: scrollTop,
        set: (value: number) => {
            position = value;
            position = scrollTop();
        }
    });
    const box = (y: number, h: number): DOMRect => DOMRect.fromRect({ x: 0, y, width: 390, height: h });
    element.getBoundingClientRect = () => box(0, viewport);
    content.getBoundingClientRect = () => box(-scrollTop(), total());
    spacer.getBoundingClientRect = () => box(-scrollTop() + pad('paddingTop') + foot(), 0);
    const place = (each: HTMLElement): void => {
        each.getBoundingClientRect = () => {
            let y = -scrollTop() + pad('paddingTop') + foot();
            for (const other of rows()) {
                if (other === each) break;
                y += height.get(other) ?? 0;
            }
            return box(y, height.get(each) ?? 0);
        };
    };
    rows().forEach(place);
    return {
        element,
        content,
        /** Where a row's top is below the scroller's top edge. */
        topOf: (key: string): number => (rowWithKey(element, key)?.getBoundingClientRect().top ?? Number.NaN) - element.getBoundingClientRect().top,
        anchor: (key: string): RowAnchor => ({ key, top: (rowWithKey(element, key)?.getBoundingClientRect().top ?? 0) - element.getBoundingClientRect().top }),
        /** A fold opening after this row: rows of these heights. */
        insertAfter(key: string, px: readonly number[]): string[] {
            const at = rowWithKey(element, key) as HTMLElement;
            const added = px.map(row);
            at.after(...added);
            added.forEach(place);
            return added.map((each) => each.dataset['rowKey'] ?? '');
        },
        remove(keys: readonly string[]): void {
            for (const key of keys) rowWithKey(element, key)?.remove();
        }
    };
}

describe('holding the row a person tapped (§5.3, "the row you tap never moves")', () => {
    it('holds it with the scroll alone when the scroll can reach', () => {
        const list = laidOutList(Array.from({ length: 30 }, () => 60), 600);
        const place: ScrollPlace = { atEnd: false, setByList: null };
        const room: ListRoom = { content: list.content, top: 0, bottom: 0 };
        list.element.scrollTop = 900;
        const anchor = list.anchor('r20');
        // Rows open above it (the newest turn's hidden steps, drawn where they belong).
        list.insertAfter('r12', [44, 44, 90]);
        expect(Math.abs(list.topOf('r20') - anchor.top)).toBeGreaterThan(100);
        const held = holdRow(list.element, place, room, anchor);
        expect(held?.top).toBeCloseTo(anchor.top, 5);
        expect(list.element.scrollTop).toBe(900 + 178);
        expect(room).toMatchObject({ top: 0, bottom: 0 });
        expect(place.setByList).toBe(900 + 178);
    });

    it('makes room above when a fold opens below it in a list shorter than the screen, and lets it go when the rows fit again', () => {
        // Five rows: 320 px with the padding, sitting at the foot of a 600 px list.
        const list = laidOutList([60, 60, 60, 60, 60], 600);
        const place: ScrollPlace = { atEnd: true, setByList: null };
        const room: ListRoom = { content: list.content, top: 0, bottom: 0 };
        const anchor = list.anchor('r1');
        expect(anchor.top).toBe(600 - LIST_PAD_PX - 4 * 60);
        for (const opened of [[60, 60], [60, 60, 60, 60, 60, 60]]) {
            // Opening: what it held appears below it. Short, the spacer would push the fold up.
            const added = list.insertAfter('r1', opened);
            expect(list.topOf('r1')).toBeLessThan(anchor.top - 100);
            expect(Math.abs((holdRow(list.element, place, room, anchor)?.top ?? 0) - anchor.top)).toBeLessThanOrEqual(1);
            expect(room.top).toBeGreaterThan(0);
            settleRoom(list.element, place, room);
            expect(Math.abs(list.topOf('r1') - anchor.top)).toBeLessThanOrEqual(1);
            // Closing: it goes, and the fold is where it was with no room left.
            list.remove(added);
            expect(Math.abs((holdRow(list.element, place, room, anchor)?.top ?? 0) - anchor.top)).toBeLessThanOrEqual(1);
            settleRoom(list.element, place, room);
            expect(Math.abs(list.topOf('r1') - anchor.top)).toBeLessThanOrEqual(1);
            expect(room).toMatchObject({ top: 0, bottom: 0 });
            expect(list.content.style.paddingTop).toBe('');
        }
    });

    it('lets the room above go once the reader has scrolled past it, moving nothing', () => {
        const list = laidOutList([60, 60, 60, 60, 60], 600);
        const place: ScrollPlace = { atEnd: true, setByList: null };
        const room: ListRoom = { content: list.content, top: 0, bottom: 0 };
        const anchor = list.anchor('r1');
        list.insertAfter('r1', Array.from({ length: 12 }, () => 60));
        holdRow(list.element, place, room, anchor);
        const made = room.top;
        expect(made).toBeGreaterThan(0);
        // The reader scrolls down into what opened: the room above is still there until they pass it.
        list.element.scrollTop = made - 40;
        settleRoom(list.element, place, room);
        expect(room.top).toBe(made);
        list.element.scrollTop = made + 30;
        const before = list.topOf('r3');
        settleRoom(list.element, place, room);
        expect(room.top).toBe(0);
        expect(list.element.scrollTop).toBe(30);
        expect(list.topOf('r3')).toBe(before);
    });

    it('makes room below when a fold closes near the end, and lets it go as the reader scrolls back up', () => {
        // Twenty rows, the reader at the end, a fold three rows from it holding three rows.
        const list = laidOutList(Array.from({ length: 20 }, () => 60), 600);
        const place: ScrollPlace = { atEnd: false, setByList: null };
        const room: ListRoom = { content: list.content, top: 0, bottom: 0 };
        list.element.scrollTop = list.element.scrollHeight;
        const end = list.element.scrollTop;
        const anchor = list.anchor('r15');
        list.remove(['r16', 'r17', 'r18']);
        // Clamped to the shorter list, the fold would drop by what it held.
        expect(list.topOf('r15') - anchor.top).toBe(180);
        const held = holdRow(list.element, place, room, anchor);
        expect(Math.abs((held?.top ?? 0) - anchor.top)).toBeLessThanOrEqual(1);
        expect(room.bottom).toBe(180);
        expect(list.element.scrollTop).toBe(end);
        // Nothing the screen reaches is let go.
        settleRoom(list.element, place, room);
        expect(room.bottom).toBe(180);
        // The reader scrolls up 100 px: 80 px of room is still on screen, the rest goes.
        list.element.scrollTop = end - 100;
        const before = list.topOf('r15');
        settleRoom(list.element, place, room);
        expect(room.bottom).toBe(80);
        expect(list.topOf('r15')).toBe(before);
        expect(list.element.scrollTop).toBe(end - 100);
        list.element.scrollTop = end - 400;
        settleRoom(list.element, place, room);
        expect(room.bottom).toBe(0);
        expect(list.content.style.paddingBottom).toBe('');
    });

    it('says the row is gone when it is', () => {
        const list = laidOutList([60, 60, 60], 600);
        const place: ScrollPlace = { atEnd: false, setByList: null };
        const room: ListRoom = { content: list.content, top: 0, bottom: 0 };
        const anchor = list.anchor('r1');
        list.remove(['r1']);
        expect(holdRow(list.element, place, room, anchor)).toBeNull();
    });
});
