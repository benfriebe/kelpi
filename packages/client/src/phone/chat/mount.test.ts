import { describe, expect, it } from 'vitest';

import { INITIAL_MOUNT, mountRange, pageEarlier, pageLater, type MountLimits } from './mount';

const LIMITS: MountLimits = { initial: 20, page: 20, max: 50 };

function keys(count: number, from = 0): string[] {
    return Array.from({ length: count }, (_, index) => `k${String(from + index)}`);
}

describe('mountRange (§5.7)', () => {
    it('mounts everything when there is little', () => {
        expect(mountRange(keys(12), INITIAL_MOUNT, LIMITS)).toEqual({ start: 0, end: 12 });
    });

    it('opens on the newest rows of a long list', () => {
        expect(mountRange(keys(500), INITIAL_MOUNT, LIMITS)).toEqual({ start: 480, end: 500 });
    });

    it('pages back from the top, and keeps the page when rows arrive at the end', () => {
        const all = keys(500);
        const back = pageEarlier(all, INITIAL_MOUNT, LIMITS);
        expect(mountRange(all, back, LIMITS)).toEqual({ start: 460, end: 500 });
        const grown = [...all, ...keys(5, 500)];
        expect(mountRange(grown, back, LIMITS)).toEqual({ start: 460, end: 505 });
    });

    it('drops the oldest past the cap when rows keep arriving at the end', () => {
        const all = keys(500);
        let state = pageEarlier(all, INITIAL_MOUNT, LIMITS);
        state = pageEarlier(all, state, LIMITS);
        expect(mountRange(all, state, LIMITS)).toEqual({ start: 440, end: 500 - 10 });
        // Paging far back dropped the newest ten: a bottom key now holds the window's end.
        expect(state.bottom).toBe('k489');
        const later = pageLater(all, state, LIMITS);
        expect(mountRange(all, later, LIMITS)).toEqual({ start: 450, end: 500 });
        expect(later.bottom).toBeNull();
    });

    it('never mounts more than the cap, however far the reader pages', () => {
        const all = keys(5_000);
        let state = INITIAL_MOUNT;
        for (let page = 0; page < 300; page += 1) {
            state = pageEarlier(all, state, LIMITS);
            const range = mountRange(all, state, LIMITS);
            expect(range.end - range.start).toBeLessThanOrEqual(LIMITS.max);
        }
        expect(mountRange(all, state, LIMITS).start).toBe(0);
        // And back down to the end.
        for (let page = 0; page < 300; page += 1) state = pageLater(all, state, LIMITS);
        expect(mountRange(all, state, LIMITS)).toEqual({ start: 4_950, end: 5_000 });
    });

    it('falls back to the newest rows when its remembered keys are gone', () => {
        expect(mountRange(keys(100), { top: 'gone', bottom: 'gone too' }, LIMITS)).toEqual({ start: 80, end: 100 });
    });

    it('does nothing at the top', () => {
        const state = { top: 'k0', bottom: null };
        expect(pageEarlier(keys(30), state, LIMITS)).toBe(state);
    });
});
