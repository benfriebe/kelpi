import { describe, expect, it } from 'vitest';

import { PHONE_NEW_KEY, readNewMemory, rememberProfile, rememberStart, restoreNewDraft, writeNewDraft } from './create-memory';
import { memoryStorage } from './testing';

const NOTHING = { host: null, repos: {}, places: {}, profiles: {}, draft: '' };

describe('what the New sheet remembers', () => {
    it('keeps the prompt being written, across openings', () => {
        const storage = memoryStorage();
        expect(readNewMemory(storage)).toEqual(NOTHING);
        writeNewDraft('Fix the flaky test', storage);
        expect(readNewMemory(storage).draft).toBe('Fix the flaky test');
    });

    it('forgets the draft once a start took it, and remembers where it went', () => {
        const storage = memoryStorage();
        writeNewDraft('Fix the flaky test', storage);
        rememberStart({ host: 'phone:h1', repoID: 'r1', place: 'group:g1', profile: 'claude2' }, storage);
        rememberStart({ host: 'origin', repoID: 'r9', place: 'top', profile: 'default' }, storage);
        // An agent in an existing workspace chose no repository, place or profile: the last real ones stay.
        rememberStart({ host: 'origin', repoID: null }, storage);
        expect(readNewMemory(storage)).toEqual({
            host: 'origin',
            repos: { 'phone:h1': 'r1', origin: 'r9' },
            places: { 'phone:h1': 'group:g1', origin: 'top' },
            profiles: { 'phone:h1': 'claude2', origin: 'default' },
            draft: ''
        });
    });

    it('remembers the Workspace kind’s profile alone, leaving the draft and the rest', () => {
        const storage = memoryStorage();
        writeNewDraft('half a thought', storage);
        rememberStart({ host: 'origin', repoID: 'r1', place: 'group:g1', profile: 'default' }, storage);
        writeNewDraft('half a thought', storage);
        rememberProfile('origin', 'claude2', storage);
        expect(readNewMemory(storage)).toEqual({ host: 'origin', repos: { origin: 'r1' }, places: { origin: 'group:g1' }, profiles: { origin: 'claude2' }, draft: 'half a thought' });
    });

    it('puts an undelivered prompt back, but never over a newer draft', () => {
        const storage = memoryStorage();
        restoreNewDraft('the lost one', storage);
        expect(readNewMemory(storage).draft).toBe('the lost one');
        writeNewDraft('typed since', storage);
        restoreNewDraft('another lost one', storage);
        expect(readNewMemory(storage).draft).toBe('typed since');
    });

    it('reads a blocked or corrupt store as nothing remembered, and an older copy without places or profiles as none of them', () => {
        expect(readNewMemory(null)).toEqual(NOTHING);
        expect(readNewMemory(memoryStorage({ [PHONE_NEW_KEY]: 'nope' }))).toEqual(NOTHING);
        expect(readNewMemory(memoryStorage({ [PHONE_NEW_KEY]: JSON.stringify({ host: 3, repos: { a: 1, b: 'r' }, draft: 'x' }) }))).toEqual({ ...NOTHING, repos: { b: 'r' }, draft: 'x' });
        expect(readNewMemory(memoryStorage({ [PHONE_NEW_KEY]: JSON.stringify({ places: { a: 'group:g', b: 7, c: '' }, profiles: 'claude2' }) }))).toEqual({ ...NOTHING, places: { a: 'group:g' } });
    });
});
