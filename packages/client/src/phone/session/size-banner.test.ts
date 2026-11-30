import { afterEach, describe, expect, it } from 'vitest';

import { dismissSizeBanner, parseMirrorGrid, resetSizeBannerDismissals, scrollThumb, sizeBannerDismissed, sizeBannerShows, sizeBannerWords } from './size-banner';

afterEach(() => resetSizeBannerDismissals());

describe('the wide-pane banner', () => {
    it('reads the mirrored grid off the pane root’s attribute', () => {
        expect(parseMirrorGrid('160x48')).toEqual({ cols: 160, rows: 48 });
        expect(parseMirrorGrid(null)).toBeNull();
        expect(parseMirrorGrid('0x48')).toBeNull();
        expect(parseMirrorGrid('wide')).toBeNull();
    });

    it('says what is off screen, of how many', () => {
        const grid = { cols: 160, rows: 50 };
        expect(sizeBannerWords({ cols: 112, rows: 0 }, grid)).toEqual({ lead: 'Sized for another window.', detail: '112 of 160 columns are off to the right.' });
        expect(sizeBannerWords({ cols: 1, rows: 0 }, grid).detail).toBe('1 of 160 columns is off to the right.');
        expect(sizeBannerWords({ cols: 0, rows: 6 }, grid).detail).toBe('6 of 50 rows are off the bottom.');
        expect(sizeBannerWords({ cols: 40, rows: 6 }, grid).detail).toBe('40 of 160 columns and 6 of 50 rows are off screen.');
        // Without the grid it still counts what is hidden.
        expect(sizeBannerWords({ cols: 1, rows: 0 }, null).detail).toBe('1 column is off to the right.');
        expect(sizeBannerWords({ cols: 36, rows: 0 }, null).detail).toBe('36 columns are off to the right.');
    });

    it('shows while something is clipped, until dismissed, and again when the clip grows', () => {
        expect(sizeBannerShows(null, undefined)).toBe(false);
        expect(sizeBannerShows({ cols: 0, rows: 0 }, undefined)).toBe(false);
        expect(sizeBannerShows({ cols: 12, rows: 0 }, undefined)).toBe(true);
        dismissSizeBanner('origin/p1', { cols: 12, rows: 0 });
        const dismissed = sizeBannerDismissed('origin/p1');
        expect(sizeBannerShows({ cols: 12, rows: 0 }, dismissed)).toBe(false);
        expect(sizeBannerShows({ cols: 8, rows: 0 }, dismissed)).toBe(false);
        expect(sizeBannerShows({ cols: 13, rows: 0 }, dismissed)).toBe(true);
        expect(sizeBannerShows({ cols: 12, rows: 2 }, dismissed)).toBe(true);
        // Per pane.
        expect(sizeBannerDismissed('origin/p2')).toBeUndefined();
    });

    it('places the scroll indicator’s thumb by the canvas’s pan', () => {
        expect(scrollThumb({ scrollLeft: 0, scrollWidth: 400, clientWidth: 400 })).toBeNull();
        expect(scrollThumb({ scrollLeft: 0, scrollWidth: 1000, clientWidth: 250 })).toEqual({ left: 0, width: 0.25 });
        expect(scrollThumb({ scrollLeft: 750, scrollWidth: 1000, clientWidth: 250 })).toEqual({ left: 0.75, width: 0.25 });
        const middle = scrollThumb({ scrollLeft: 375, scrollWidth: 1000, clientWidth: 250 });
        expect(middle?.left).toBeCloseTo(0.375);
    });
});
