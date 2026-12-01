/**
 * The display-scale watcher: one `matchMedia` resolution query, re-armed at every new ratio, plus
 * a window `resize` check. What a pane is told is the ratio after the move, once per move.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { currentDisplayScale, onDisplayScaleChange, resetDisplayScaleForTests } from './display-scale';

interface FakeQuery {
    readonly media: string;
    readonly listeners: Set<() => void>;
}

let queries: FakeQuery[] = [];

/** A `matchMedia` whose queries never fire by themselves; `fireQueries` plays the browser. */
function installMatchMedia(): void {
    vi.stubGlobal('matchMedia', (media: string): MediaQueryList => {
        const query: FakeQuery = { media, listeners: new Set() };
        queries.push(query);
        return {
            media,
            matches: true,
            addEventListener: (_type: string, listener: () => void) => query.listeners.add(listener),
            removeEventListener: (_type: string, listener: () => void) => query.listeners.delete(listener)
        } as unknown as MediaQueryList;
    });
}

/** The browser's half of a move: every armed query stops matching and says so. */
function fireQueries(): void {
    for (const query of [...queries]) for (const listener of [...query.listeners]) listener();
}

function armedQueries(): string[] {
    return queries.filter((query) => query.listeners.size > 0).map((query) => query.media);
}

beforeEach(() => {
    queries = [];
    resetDisplayScaleForTests();
    vi.stubGlobal('devicePixelRatio', 1);
    installMatchMedia();
});

afterEach(() => {
    resetDisplayScaleForTests();
    vi.unstubAllGlobals();
});

describe('onDisplayScaleChange', () => {
    it('reports the new ratio when the resolution query stops matching, and re-arms at it', () => {
        const seen: number[] = [];
        const off = onDisplayScaleChange((scale) => seen.push(scale));
        expect(seen).toEqual([]);
        expect(armedQueries()).toEqual(['(resolution: 1dppx)']);

        // The monitor is unplugged: the window lands on the 2x panel.
        vi.stubGlobal('devicePixelRatio', 2);
        fireQueries();
        expect(seen).toEqual([2]);
        expect(armedQueries()).toEqual(['(resolution: 2dppx)']);

        // …and plugged back in.
        vi.stubGlobal('devicePixelRatio', 1);
        fireQueries();
        expect(seen).toEqual([2, 1]);
        expect(armedQueries()).toEqual(['(resolution: 1dppx)']);
        off();
    });

    it('catches a ratio change on a window resize, and ignores a resize that keeps the ratio', () => {
        const seen: number[] = [];
        const off = onDisplayScaleChange((scale) => seen.push(scale));

        window.dispatchEvent(new Event('resize'));
        expect(seen).toEqual([]);

        vi.stubGlobal('devicePixelRatio', 2);
        window.dispatchEvent(new Event('resize'));
        expect(seen).toEqual([2]);
        // The query was re-armed at the new ratio, so when it fires too nothing is reported twice.
        expect(armedQueries()).toEqual(['(resolution: 2dppx)']);
        fireQueries();
        expect(seen).toEqual([2]);
        off();
    });

    it('serves every listener from one query, and stops watching when the last one leaves', () => {
        const first: number[] = [];
        const second: number[] = [];
        const offFirst = onDisplayScaleChange((scale) => first.push(scale));
        const offSecond = onDisplayScaleChange((scale) => second.push(scale));
        expect(armedQueries()).toHaveLength(1);

        offFirst();
        vi.stubGlobal('devicePixelRatio', 2);
        fireQueries();
        expect(first).toEqual([]);
        expect(second).toEqual([2]);

        offSecond();
        expect(armedQueries()).toEqual([]);
        vi.stubGlobal('devicePixelRatio', 1);
        window.dispatchEvent(new Event('resize'));
        expect(second).toEqual([2]);
    });

    it('takes the ratio in force when it re-arms, not the one it last reported', () => {
        const off = onDisplayScaleChange(() => undefined);
        off();
        // Nothing listens while the ratio moves; a pane opened now reads it for itself.
        vi.stubGlobal('devicePixelRatio', 2);
        const seen: number[] = [];
        const offAgain = onDisplayScaleChange((scale) => seen.push(scale));
        expect(armedQueries()).toEqual(['(resolution: 2dppx)']);
        window.dispatchEvent(new Event('resize'));
        expect(seen).toEqual([]);
        offAgain();
    });

    it('keeps telling the other listeners when one throws', () => {
        const seen: number[] = [];
        const offBad = onDisplayScaleChange(() => {
            throw new Error('boom');
        });
        const offGood = onDisplayScaleChange((scale) => seen.push(scale));
        vi.stubGlobal('devicePixelRatio', 2);
        fireQueries();
        expect(seen).toEqual([2]);
        offBad();
        offGood();
    });

    it('does not throw where a media query has only addListener (WebKit before Safari 14)', () => {
        vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true, addListener: () => undefined }));
        const seen: number[] = [];
        const off = onDisplayScaleChange((scale) => seen.push(scale));
        vi.stubGlobal('devicePixelRatio', 2);
        window.dispatchEvent(new Event('resize'));
        expect(seen).toEqual([2]);
        off();
    });

    it('still follows a window resize where there is no matchMedia', () => {
        vi.stubGlobal('matchMedia', undefined);
        const seen: number[] = [];
        const off = onDisplayScaleChange((scale) => seen.push(scale));
        vi.stubGlobal('devicePixelRatio', 2);
        window.dispatchEvent(new Event('resize'));
        expect(seen).toEqual([2]);
        off();
    });
});

describe('currentDisplayScale', () => {
    it('reads the window ratio, and counts a missing or nonsense one as 1', () => {
        vi.stubGlobal('devicePixelRatio', 1.5);
        expect(currentDisplayScale()).toBe(1.5);
        vi.stubGlobal('devicePixelRatio', 0);
        expect(currentDisplayScale()).toBe(1);
        vi.stubGlobal('devicePixelRatio', Number.NaN);
        expect(currentDisplayScale()).toBe(1);
    });
});
