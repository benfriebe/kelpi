import { afterEach, describe, expect, it } from 'vitest';

import { COMPOSER_FOCUS_TTL_MS, pendingComposerFocus, requestComposerFocus, resetComposerFocus, takeComposerFocus } from './composer-focus';

afterEach(() => {
    resetComposerFocus();
});

describe('composer focus', () => {
    it('is taken once, by the composer of the pane it names', () => {
        requestComposerFocus('origin/p1', 0);
        expect(takeComposerFocus('origin/p2', 10)).toBe(false);
        expect(pendingComposerFocus(10)).toBe('origin/p1');
        expect(takeComposerFocus('origin/p1', 20)).toBe(true);
        expect(takeComposerFocus('origin/p1', 30)).toBe(false);
    });

    it('expires when no composer takes it in time', () => {
        requestComposerFocus('origin/p1', 0);
        expect(pendingComposerFocus(COMPOSER_FOCUS_TTL_MS + 1)).toBeNull();
        expect(takeComposerFocus('origin/p1', COMPOSER_FOCUS_TTL_MS + 1)).toBe(false);
    });
});
