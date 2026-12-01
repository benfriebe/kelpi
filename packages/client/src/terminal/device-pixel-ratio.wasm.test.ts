/**
 * A terminal follows the display's scale (`0.4.0-kelpi.27`), measured against the REAL engine.
 *
 * The renderer read `devicePixelRatio` once, when it opened, so a window that moved from a 1x
 * external monitor to the 2x built-in panel (the monitor unplugged) kept a 1x backing store that
 * the compositor stretched: blurry text until a reload. `Terminal.setDevicePixelRatio` resizes the
 * backing store at the new ratio and paints a full frame, with the grid and the CSS size unchanged.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Ghostty, Terminal } from 'ghostty-web';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

let realGetContext: unknown;
/** Every `scale` and `drawImage` the stub context was asked for, in order. */
const calls: string[] = [];

function installCanvas(): void {
    const context = new Proxy({} as Record<string, unknown>, {
        get(target, property) {
            if (property in target) return target[property as string];
            if (property === 'measureText') {
                return () => ({ width: 8, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
            }
            if (property === 'scale') return (x: number, y: number) => calls.push(`scale(${String(x)},${String(y)})`);
            if (property === 'drawImage') {
                return (_image: unknown, ...rest: number[]) => calls.push(`drawImage(${rest.join(',')})`);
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
}

const here = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = path.resolve(here, '../../../../vendor/ghostty-web-patched/ghostty-vt.wasm');
let ghostty: Ghostty;

beforeAll(async () => {
    installCanvas();
    const module = await WebAssembly.compile(new Uint8Array(fs.readFileSync(wasmPath)));
    ghostty = new Ghostty(await WebAssembly.instantiate(module, { env: { log() {} } }), module);
});

afterAll(() => {
    (HTMLCanvasElement.prototype as unknown as Record<string, unknown>)['getContext'] = realGetContext;
});

afterEach(() => {
    vi.unstubAllGlobals();
    calls.length = 0;
});

/** A 40x6 terminal of 8x12 cells, opened at `ratio`: 320x72 CSS pixels. */
function open(ratio: number): { term: Terminal; done: () => void } {
    vi.stubGlobal('devicePixelRatio', ratio);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const term = new Terminal({ ghostty, cols: 40, rows: 6 });
    term.open(host);
    return {
        term,
        done: () => {
            term.dispose();
            host.remove();
        }
    };
}

/** Records every assignment to the canvas's backing-store size. */
function watchAllocations(canvas: HTMLCanvasElement): string[] {
    const assigned: string[] = [];
    for (const key of ['width', 'height'] as const) {
        const descriptor = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, key)!;
        Object.defineProperty(canvas, key, {
            configurable: true,
            get: () => descriptor.get!.call(canvas) as number,
            set: (value: number) => {
                assigned.push(`${key}=${String(value)}`);
                descriptor.set!.call(canvas, value);
            }
        });
    }
    return assigned;
}

describe('setDevicePixelRatio (0.4.0-kelpi.27)', () => {
    it('reallocates the backing store at the new ratio and keeps the grid and CSS size', () => {
        const { term, done } = open(1);
        try {
            const canvas = term.renderer!.getCanvas();
            expect([canvas.width, canvas.height]).toEqual([320, 72]);
            const assigned = watchAllocations(canvas);
            calls.length = 0;

            // The external monitor is unplugged and the window lands on the Retina panel.
            term.setDevicePixelRatio(2);
            expect(assigned).toEqual(['width=640', 'height=144']);
            expect(calls).toContain('scale(2,2)');
            expect([canvas.style.width, canvas.style.height]).toEqual(['320px', '72px']);
            expect([term.cols, term.rows]).toEqual([40, 6]);
            expect(term.renderer!.getMetrics()).toMatchObject({ width: 8, height: 12 });
            expect(term.renderer!.getDevicePixelRatio()).toBe(2);

            // …and plugged back in.
            assigned.length = 0;
            term.setDevicePixelRatio(1);
            expect(assigned).toEqual(['width=320', 'height=72']);
        } finally {
            done();
        }
    });

    it('does nothing for the ratio it already has, or for one that is not a ratio', () => {
        const { term, done } = open(2);
        try {
            const assigned = watchAllocations(term.renderer!.getCanvas());
            for (const ratio of [2, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) term.setDevicePixelRatio(ratio);
            expect(assigned).toEqual([]);
            expect(term.renderer!.getDevicePixelRatio()).toBe(2);
        } finally {
            done();
        }
    });

    it('keeps the selection, which a font change clears', () => {
        const { term, done } = open(1);
        try {
            term.write('hello world');
            term.selectAll();
            expect(term.hasSelection()).toBe(true);
            term.setDevicePixelRatio(2);
            expect(term.hasSelection()).toBe(true);
        } finally {
            done();
        }
    });

    /**
     * Unplugging a monitor resizes the window as well, so the ratio can change inside a resize
     * hold (`-kelpi.6`), with the canvas holding a frozen frame painted at the OLD ratio. It has
     * to be laid back down at its CSS size, which is its pixels divided by the ratio it was
     * painted at: dividing by the new one drew a 1x frame at half size on the 2x panel.
     */
    it('carries a frozen frame across at its own CSS size while paint is suspended', () => {
        const { term, done } = open(1);
        try {
            const canvas = term.renderer!.getCanvas();
            term.setPaintSuspended(true);
            calls.length = 0;
            term.setDevicePixelRatio(2);
            expect([canvas.width, canvas.height]).toEqual([640, 144]);
            expect(calls.filter((call) => call.startsWith('drawImage'))).toContain('drawImage(0,0,320,72)');
            expect(calls.filter((call) => call.startsWith('drawImage'))).not.toContain('drawImage(0,0,160,36)');
        } finally {
            done();
        }
    });

    it('also corrects a canvas left at the old ratio by the next frame', () => {
        // The guard inside `render()` compares the canvas with the ratio, so an embedder that only
        // tells the renderer still gets a correct backing store on the next paint.
        const { term, done } = open(1);
        try {
            const canvas = term.renderer!.getCanvas();
            expect(term.renderer!.setDevicePixelRatio(2)).toBe(true);
            expect(canvas.width).toBe(320);
            term.renderer!.render(term.wasmTerm!, false, term.getViewportY(), term, 0);
            expect([canvas.width, canvas.height]).toEqual([640, 144]);
        } finally {
            done();
        }
    });
});
