import { describe, expect, it } from 'vitest';

import { FITTED, LIGHTBOX_MAX_SCALE, clampZoom, doubleTapZoom, fittedBox, swipeOutcome, zoomAbout } from './lightbox-gestures';

const STAGE = { width: 393, height: 600 };
const MIDDLE = { index: 1, count: 3 };

describe("the image viewer's gestures (§5.2)", () => {
    it('swipes sideways to the next or previous picture past a third of the screen, or with a flick', () => {
        expect(swipeOutcome({ dx: -140, dy: 10, vx: 0, vy: 0 }, STAGE.width, MIDDLE)).toBe('next');
        expect(swipeOutcome({ dx: 140, dy: -10, vx: 0, vy: 0 }, STAGE.width, MIDDLE)).toBe('previous');
        expect(swipeOutcome({ dx: -60, dy: 0, vx: -0.9, vy: 0 }, STAGE.width, MIDDLE)).toBe('next');
        expect(swipeOutcome({ dx: -60, dy: 0, vx: -0.1, vy: 0 }, STAGE.width, MIDDLE)).toBe('stay');
        expect(swipeOutcome({ dx: -30, dy: 0, vx: -2, vy: 0 }, STAGE.width, MIDDLE)).toBe('stay');
    });

    it('springs back at either end rather than wrapping', () => {
        expect(swipeOutcome({ dx: -200, dy: 0, vx: 0, vy: 0 }, STAGE.width, { index: 2, count: 3 })).toBe('stay');
        expect(swipeOutcome({ dx: 200, dy: 0, vx: 0, vy: 0 }, STAGE.width, { index: 0, count: 3 })).toBe('stay');
    });

    it('closes on a swipe down, never up', () => {
        expect(swipeOutcome({ dx: 5, dy: 130, vx: 0, vy: 0 }, STAGE.width, MIDDLE)).toBe('close');
        expect(swipeOutcome({ dx: 5, dy: 70, vx: 0, vy: 0.8 }, STAGE.width, MIDDLE)).toBe('close');
        expect(swipeOutcome({ dx: 5, dy: 70, vx: 0, vy: 0.1 }, STAGE.width, MIDDLE)).toBe('stay');
        expect(swipeOutcome({ dx: 5, dy: -300, vx: 0, vy: -2 }, STAGE.width, MIDDLE)).toBe('stay');
    });

    it('zooms about a point and keeps that point still, within 1 and 5 times', () => {
        const zoomed = zoomAbout(FITTED, 2, 50, -20);
        expect(zoomed).toEqual({ scale: 2, x: -50, y: 20 });
        expect(zoomAbout(FITTED, 9, 0, 0).scale).toBe(LIGHTBOX_MAX_SCALE);
        expect(zoomAbout(zoomed, 0.2, 0, 0).scale).toBe(1);
    });

    it('double taps to 2.5 times and back to fitted', () => {
        const zoomed = doubleTapZoom(FITTED, 0, 0);
        expect(zoomed.scale).toBe(2.5);
        expect(doubleTapZoom(zoomed, 30, 30)).toEqual(FITTED);
    });

    it('keeps a zoomed picture over the stage, and a fitted one centred', () => {
        const fitted = fittedBox({ width: 1280, height: 800 }, STAGE);
        expect(fitted.width).toBeCloseTo(393);
        expect(fitted.height).toBeCloseTo(245.6, 0);
        // 2x: 786 wide, so 196.5 px of overhang a side; 491 tall in a 600 stage, so none.
        expect(clampZoom({ scale: 2, x: 500, y: 300 }, STAGE, fitted)).toEqual({ scale: 2, x: 196.5, y: 0 });
        expect(clampZoom({ scale: 0.5, x: 40, y: 40 }, STAGE, fitted)).toEqual(FITTED);
        expect(fittedBox({ width: null, height: null }, STAGE)).toEqual(STAGE);
    });
});
