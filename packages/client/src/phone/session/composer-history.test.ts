import { describe, expect, it } from 'vitest';

import { HISTORY_LIMIT, canRecall, pushSent, recallStep } from './composer-history';

describe('the sent history', () => {
    it('keeps the newest last and at most twenty', () => {
        let history: readonly string[] = [];
        for (let index = 0; index < 25; index += 1) history = pushSent(history, `message ${String(index)}`);
        expect(history).toHaveLength(HISTORY_LIMIT);
        expect(history[0]).toBe('message 5');
        expect(history.at(-1)).toBe('message 24');
    });

    it('keeps one entry for the same text sent twice in a row, and none for blank text', () => {
        let history = pushSent([], 'run the tests');
        history = pushSent(history, 'run the tests');
        history = pushSent(history, '   ');
        expect(history).toEqual(['run the tests']);
        // Not consecutive: both stay, so the walk shows the conversation as it went.
        expect(pushSent(pushSent(history, 'again'), 'run the tests')).toEqual(['run the tests', 'again', 'run the tests']);
    });
});

describe('the ↑ walk', () => {
    const history = ['first', 'second', 'third'];

    it('starts at the newest and walks back to the oldest, then stops', () => {
        const one = recallStep(history, null, 'older');
        expect(one).toEqual({ cursor: 2, text: 'third' });
        const two = recallStep(history, one?.cursor ?? null, 'older');
        expect(two).toEqual({ cursor: 1, text: 'second' });
        expect(recallStep(history, 0, 'older')).toBeNull();
    });

    it('walks forward with ↓ and ends on an empty field past the newest', () => {
        expect(recallStep(history, 1, 'newer')).toEqual({ cursor: 2, text: 'third' });
        expect(recallStep(history, 2, 'newer')).toEqual({ cursor: null, text: '' });
        expect(recallStep(history, null, 'newer')).toBeNull();
        expect(recallStep([], null, 'older')).toBeNull();
    });

    it('never replaces text the person typed', () => {
        expect(canRecall('', history, null)).toBe(true);
        expect(canRecall('a draft', history, null)).toBe(false);
        // An entry the walk put there, unedited, may be walked past...
        expect(canRecall('second', history, 1)).toBe(true);
        // ...but once edited it is the person's text.
        expect(canRecall('second, edited', history, 1)).toBe(false);
        expect(canRecall('', [], null)).toBe(false);
    });
});
