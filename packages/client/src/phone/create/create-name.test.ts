import { describe, expect, it } from 'vitest';

import { sanitizeGitName } from '../../chrome/worktree';
import { FALLBACK_AGENT_NAME, SLUG_MAX_CHARS, promptSlug, promptWords, uniqueName } from './create-name';

describe('the name a prompt gives its worktree', () => {
    it('is a short slug of its first meaningful words', () => {
        expect(promptSlug('Add a "rest days" field to each paddock and stop grazingDays from planning a mob onto a resting paddock')).toBe('add-rest-days-field');
        expect(promptSlug('Fix the flaky rotation test')).toBe('fix-flaky-rotation-test');
        expect(promptSlug('Please can you make grazingDays round down?')).toBe('make-grazing-days-round');
        expect(promptSlug('Bump to v2.3 for #454')).toBe('bump-v2-3-454');
    });

    it('splits camelCase and drops punctuation, the way the words are read', () => {
        expect(promptWords('stop grazingDays, now!')).toEqual(['stop', 'grazing', 'days', 'now']);
        expect(promptWords('ÉCRIRE les tests')).toEqual(['écrire', 'les', 'tests']);
    });

    it('stays short: at most four words and 32 characters, cut at a word', () => {
        const slug = promptSlug('Refactor authentication middleware configuration handling everywhere');
        expect(slug.length).toBeLessThanOrEqual(SLUG_MAX_CHARS);
        expect(slug).toBe('refactor-authentication');
        expect(promptSlug('Supercalifragilisticexpialidocious-ish-everything-else')).toHaveLength(SLUG_MAX_CHARS);
    });

    it('falls back to a fixed name when nothing usable is left', () => {
        expect(promptSlug('')).toBe(FALLBACK_AGENT_NAME);
        expect(promptSlug('?! … 🙂')).toBe(FALLBACK_AGENT_NAME);
        expect(promptSlug('the a to of')).toBe(FALLBACK_AGENT_NAME);
    });

    it('is what git will make of it: a fixed point of the daemon’s sanitizer', () => {
        for (const prompt of ['Add a field', 'Fix login.lock bug', '..dots and/slashes//', 'refs/heads/x', 'UPPER Case']) {
            const slug = promptSlug(prompt);
            expect(sanitizeGitName(slug)).toBe(slug);
        }
    });

    it('takes -2, -3 for a name that is taken on the host, case ignored', () => {
        expect(uniqueName('fix-login', ['notes'])).toBe('fix-login');
        expect(uniqueName('fix-login', ['Fix-Login'])).toBe('fix-login-2');
        expect(uniqueName('fix-login', ['fix-login', 'fix-login-2'])).toBe('fix-login-3');
    });
});
