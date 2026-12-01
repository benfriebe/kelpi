import { describe, expect, it } from 'vitest';

import { SCORE_EXACT, alignedLowerCase, SCORE_PREFIX, SCORE_SUBSEQUENCE, SCORE_SUBSTRING, SCORE_WORD_START, fuzzyMatch, isWordStart, matchQuery, normalized, queryWords } from './fuzzy';

describe('fuzzyMatch', () => {
    it('grades a match by how it matched: exact, prefix, word start, substring, letters in order', () => {
        const exact = fuzzyMatch('dev', 'dev');
        const prefix = fuzzyMatch('dev', 'dev server');
        const word = fuzzyMatch('graz', 'api: grazing days');
        const inside = fuzzyMatch('zing', 'api: grazing days');
        const letters = fuzzyMatch('gd', 'api: grazing days');
        expect(exact?.score).toBe(SCORE_EXACT);
        expect(prefix?.score).toBeGreaterThanOrEqual(SCORE_PREFIX);
        expect(prefix?.score).toBeLessThan(SCORE_EXACT);
        expect(word?.score).toBeLessThanOrEqual(SCORE_WORD_START);
        expect(word?.score).toBeGreaterThan(SCORE_SUBSTRING);
        expect(inside?.score).toBeLessThanOrEqual(SCORE_SUBSTRING);
        expect(inside?.score).toBeGreaterThan(SCORE_SUBSEQUENCE);
        expect(letters?.score).toBeLessThanOrEqual(SCORE_SUBSEQUENCE);
    });

    it('marks what it matched, the way the row shows it', () => {
        expect(fuzzyMatch('graz', 'api: grazing days')?.ranges).toEqual([[5, 9]]);
        expect(fuzzyMatch('DEV', 'dev server')?.ranges).toEqual([[0, 3]]);
        // Letters in order prefer word starts: the d of "days", not the one in "grazing".
        expect(fuzzyMatch('gd', 'api: grazing days')?.ranges).toEqual([
            [5, 6],
            [13, 14]
        ]);
    });

    it('ignores case, and finds nothing when the letters are not there in order', () => {
        expect(fuzzyMatch('API', 'api: grazing days')).not.toBeNull();
        expect(fuzzyMatch('xyz', 'api: grazing days')).toBeNull();
        expect(fuzzyMatch('dg', 'api: grazing days')).toBeNull();
        expect(fuzzyMatch('agd', 'api: grazing days')).not.toBeNull();
        expect(fuzzyMatch('', 'anything')).toBeNull();
        // One letter matches only as a substring, never scattered.
        expect(fuzzyMatch('q', 'api')).toBeNull();
    });

    it('prefers a shorter text for the same prefix ("dev" over "dev server")', () => {
        expect((fuzzyMatch('dev', 'devs')?.score ?? 0) > (fuzzyMatch('dev', 'dev server')?.score ?? 0)).toBe(true);
    });

    it('reads words the way a person does: punctuation, spaces and camelCase', () => {
        expect(isWordStart('grazingDays', 7)).toBe(true);
        expect(isWordStart('api: grazing', 5)).toBe(true);
        expect(isWordStart('feat/login-fix', 5)).toBe(true);
        expect(isWordStart('grazing', 3)).toBe(false);
        expect(fuzzyMatch('days', 'grazingDays')?.score).toBeGreaterThan(SCORE_SUBSTRING);
    });
});

describe('the marks', () => {
    it('stay on the letters they mark when lower case would change a text’s length', () => {
        expect(fuzzyMatch('stanbul', 'İstanbul')?.ranges).toEqual([[1, 8]]);
        expect(alignedLowerCase('İstanbul')).toHaveLength('İstanbul'.length);
    });
});

describe('matchQuery', () => {
    const fields = [
        { id: 'name', text: 'api: grazing days', weight: 1 },
        { id: 'branch', text: 'feat/rest-days', weight: 0.85 },
        { id: 'group', text: 'paddock', weight: 0.75 }
    ];

    it('needs every word to match some field, and averages their best scores', () => {
        const both = matchQuery(queryWords('api paddock'), fields);
        expect(both).not.toBeNull();
        expect(both?.ranges.get('name')).toEqual([[0, 3]]);
        expect(both?.ranges.get('group')).toEqual([[0, 7]]);
        expect(matchQuery(queryWords('api zebra'), fields)).toBeNull();
    });

    it('weighs a field: the name counts more than the branch for the same match', () => {
        const name = matchQuery(['graz'], [{ id: 'name', text: 'grazing', weight: 1 }]);
        const branch = matchQuery(['graz'], [{ id: 'branch', text: 'grazing', weight: 0.85 }]);
        expect((name?.score ?? 0) > (branch?.score ?? 0)).toBe(true);
        expect(matchQuery(['rest'], fields)?.bestField).toBe('branch');
    });

    it('splits a query into its words, once each', () => {
        expect(queryWords('  Api   api days ')).toEqual(['api', 'days']);
        expect(queryWords('   ')).toEqual([]);
    });

    it('merges overlapping marks', () => {
        expect(
            normalized([
                [4, 6],
                [0, 2],
                [1, 3]
            ])
        ).toEqual([
            [0, 3],
            [4, 6]
        ]);
    });
});
