/**
 * The image viewer's gestures (CHAT-VIEW.md §5.2), as pure decisions, so they are tested without
 * a touch screen:
 *
 *   - **a sideways swipe** at the fitted size goes to the turn's next or previous image: a third of
 *     the screen, or a flick (0.5 px/ms) past 40 px; at either end it springs back;
 *   - **a swipe down** at the fitted size closes the viewer: 120 px, or a flick past 60 px;
 *   - **a pinch** zooms about its midpoint, from the fitted size to 5 times it;
 *   - **a double tap** toggles between the fitted size and 2.5 times, about the tap;
 *   - **one finger on a zoomed image** pans it, kept so the image never leaves an edge gap.
 */

export const LIGHTBOX_MAX_SCALE = 5;
export const LIGHTBOX_DOUBLE_TAP_SCALE = 2.5;
/** Two taps this close in time and space are a double tap. */
export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_PX = 24;
/** Movement under this is a tap, not a drag (the platform's own slop). */
export const TAP_SLOP_PX = 8;

export type SwipeOutcome = 'next' | 'previous' | 'close' | 'stay';

/**
 * What a one-finger drag at the fitted size comes to, from how far it went (`dx`, `dy`), how fast
 * at the end (`vx`, `vy` in px/ms) and the stage's width. Mostly sideways is a swipe between
 * images; mostly down is a close; anything else springs back.
 */
export function swipeOutcome(drag: { readonly dx: number; readonly dy: number; readonly vx: number; readonly vy: number }, width: number, at: { readonly index: number; readonly count: number }): SwipeOutcome {
    const { dx, dy, vx, vy } = drag;
    if (Math.abs(dx) >= Math.abs(dy)) {
        const far = Math.abs(dx) >= width / 3 || (Math.abs(dx) > 40 && Math.abs(vx) > 0.5);
        if (!far) return 'stay';
        if (dx < 0) return at.index < at.count - 1 ? 'next' : 'stay';
        return at.index > 0 ? 'previous' : 'stay';
    }
    if (dy > 0 && (dy >= 120 || (dy > 60 && vy > 0.5))) return 'close';
    return 'stay';
}

export interface Zoom {
    readonly scale: number;
    readonly x: number;
    readonly y: number;
}

export const FITTED: Zoom = { scale: 1, x: 0, y: 0 };

/**
 * Keep a zoomed image over the stage: at the fitted size it is centred; zoomed, it may move only
 * as far as its own overhang, so no gap opens at an edge.
 */
export function clampZoom(zoom: Zoom, stage: { readonly width: number; readonly height: number }, fitted: { readonly width: number; readonly height: number }): Zoom {
    const scale = Math.min(LIGHTBOX_MAX_SCALE, Math.max(1, zoom.scale));
    if (scale === 1) return FITTED;
    const overX = Math.max(0, (fitted.width * scale - stage.width) / 2);
    const overY = Math.max(0, (fitted.height * scale - stage.height) / 2);
    return { scale, x: Math.max(-overX, Math.min(overX, zoom.x)), y: Math.max(-overY, Math.min(overY, zoom.y)) };
}

/**
 * Zoom to `scale` about a point (`px`, `py`, relative to the stage's centre), keeping the image
 * point under it where it was: the pinch's midpoint, the double tap.
 */
export function zoomAbout(from: Zoom, scale: number, px: number, py: number): Zoom {
    const next = Math.min(LIGHTBOX_MAX_SCALE, Math.max(1, scale));
    const ratio = next / from.scale;
    return { scale: next, x: px - (px - from.x) * ratio, y: py - (py - from.y) * ratio };
}

/** A double tap: fitted to 2.5 times about the tap, or any zoom back to fitted. */
export function doubleTapZoom(from: Zoom, px: number, py: number): Zoom {
    return from.scale > 1 ? FITTED : zoomAbout(from, LIGHTBOX_DOUBLE_TAP_SCALE, px, py);
}

/** The fitted box of an image of `width` by `height` in the stage (contain), or the stage if unknown. */
export function fittedBox(image: { readonly width: number | null; readonly height: number | null }, stage: { readonly width: number; readonly height: number }): { readonly width: number; readonly height: number } {
    if (image.width === null || image.height === null || image.width <= 0 || image.height <= 0 || stage.width <= 0 || stage.height <= 0) return stage;
    const ratio = Math.min(stage.width / image.width, stage.height / image.height);
    return { width: image.width * ratio, height: image.height * ratio };
}
