/**
 * B3: the phone's pinch changes the font size of a LIVE engine (`TerminalRenderer.setFontSize`),
 * measured against the real vendored ghostty-web.
 *
 * Every other font change rebuilds the engine. The pinch must not: a rebuild is a blank pane and a
 * replay right after the person watched the preview. This pins the two things the pane relies on:
 * the engine re-measures its cell at the new size (so the pane's grid re-measure has something to
 * read), and it is the SAME engine afterwards, still encoding keys and still holding its grid.
 *
 * The stub canvas measures text in proportion to the font it is set to, which is the one property
 * of a real canvas this needs: a stub that answered one width for every size could not tell a
 * re-measure from a no-op.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTerminalRenderer } from './renderer';

let realGetContext: unknown;
let realRaf: unknown;
let realCaf: unknown;

function installSizedCanvas(): void {
    const context = new Proxy({} as Record<string, unknown>, {
        get(target, property) {
            if (property in target && property !== 'measureText') return target[property as string];
            if (property === 'measureText') {
                return () => {
                    const size = Number.parseFloat(String(target['font'] ?? '13px')) || 13;
                    return { width: size * 0.6, actualBoundingBoxAscent: size * 0.75, actualBoundingBoxDescent: size * 0.25 };
                };
            }
            if (property === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
            if (property === 'createLinearGradient') return () => ({ addColorStop: () => undefined });
            if (property === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
            return () => undefined;
        },
        set(target, property, value) {
            target[property as string] = value;
            return true;
        }
    });
    realGetContext = HTMLCanvasElement.prototype.getContext;
    (HTMLCanvasElement.prototype as unknown as Record<string, unknown>)['getContext'] = (): unknown => context;
    const global = globalThis as Record<string, unknown>;
    realRaf = global['requestAnimationFrame'];
    realCaf = global['cancelAnimationFrame'];
    global['requestAnimationFrame'] = (callback: FrameRequestCallback): number => setTimeout(() => callback(0), 0) as unknown as number;
    global['cancelAnimationFrame'] = (handle: number): void => clearTimeout(handle);
}

function restoreCanvas(): void {
    (HTMLCanvasElement.prototype as unknown as Record<string, unknown>)['getContext'] = realGetContext;
    const global = globalThis as Record<string, unknown>;
    global['requestAnimationFrame'] = realRaf;
    global['cancelAnimationFrame'] = realCaf;
}

describe('setFontSize on a live ghostty engine (B3)', () => {
    beforeAll(installSizedCanvas);
    afterAll(restoreCanvas);

    let host: HTMLElement;
    let renderer: ReturnType<typeof createTerminalRenderer>;

    beforeEach(async () => {
        host = document.createElement('div');
        document.body.appendChild(host);
        renderer = createTerminalRenderer({ cols: 40, rows: 8, fontSize: 13 });
        await renderer.open(host);
    });

    afterEach(() => {
        renderer.dispose();
        host.remove();
    });

    /** The adapter's live setter, which the interface declares optional for fakes and other engines. */
    function setFontSize(size: number): void {
        expect(typeof renderer.setFontSize).toBe('function');
        renderer.setFontSize?.(size);
    }

    it('re-measures the cell at the new size, in place', () => {
        const canvas = host.querySelector('canvas');
        const before = renderer.cellSize();
        setFontSize(20);
        const after = renderer.cellSize();
        expect(after.width).toBeGreaterThan(before.width);
        expect(after.height).toBeGreaterThan(before.height);
        // The same canvas, the same grid: the engine was not rebuilt, and the GRID is the pane's to
        // change (it re-measures its box against the new cell).
        expect(host.querySelector('canvas')).toBe(canvas);
        expect([renderer.cols, renderer.rows]).toEqual([40, 8]);
        // …and the canvas is the old grid at the new cell.
        expect(canvas?.style.width).toBe(`${String(40 * after.width)}px`);
    });

    it('is still the same live engine: it encodes a key afterwards', () => {
        const out: string[] = [];
        renderer.onData((data) => out.push(data));
        setFontSize(9);
        expect(renderer.dispatchKey({ key: 'Escape', code: 'Escape' })).toBe(true);
        expect(out.join('')).toBe('\u001b');
        expect(renderer.failed).toBe(false);
    });

    it('ignores a size that is not a size', () => {
        const before = renderer.cellSize();
        setFontSize(Number.NaN);
        setFontSize(0);
        expect(renderer.cellSize()).toEqual(before);
    });
});
