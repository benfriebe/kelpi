import { describe, expect, it } from 'vitest';

import { readerScrolled, scrollListTo, type ScrollPlace } from './keep-place';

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
