import { afterEach, describe, expect, it } from 'vitest';

import { TOAST_FLOOR_ATTR, toastFloorPx } from './toast-floor';

function floorElement(top: number, height: number): HTMLElement {
    const element = document.createElement('div');
    element.setAttribute(TOAST_FLOOR_ATTR, '');
    element.getBoundingClientRect = () => ({ top, height, width: 100, bottom: top + height, left: 0, right: 100, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    document.body.appendChild(element);
    return element;
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('toastFloorPx', () => {
    it('is the distance from the window’s bottom edge to the top of the highest marked element', () => {
        const height = window.innerHeight;
        floorElement(height - 52, 52);
        floorElement(height - 140, 88);
        expect(toastFloorPx(document)).toBe(140);
    });

    it('ignores a marked element that is not laid out, and is 0 with nothing marked', () => {
        expect(toastFloorPx(document)).toBe(0);
        floorElement(10, 0);
        expect(toastFloorPx(document)).toBe(0);
    });
});
