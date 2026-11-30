import { describe, expect, it } from 'vitest';

import { PHONE_NEW_KEY, readNewMemory, rememberStart, restoreNewDraft, writeNewDraft } from './create-memory';
import { memoryStorage } from './testing';

describe('what the New sheet remembers', () => {
    it('keeps the prompt being written, across openings', () => {
        const storage = memoryStorage();
        expect(readNewMemory(storage)).toEqual({ host: null, repos: {}, draft: '' });
        writeNewDraft('Fix the flaky test', storage);
        expect(readNewMemory(storage).draft).toBe('Fix the flaky test');
    });

    it('forgets the draft once a start took it, and remembers where it went', () => {
        const storage = memoryStorage();
        writeNewDraft('Fix the flaky test', storage);
        rememberStart({ host: 'phone:h1', repoID: 'r1' }, storage);
        rememberStart({ host: 'origin', repoID: 'r9' }, storage);
        rememberStart({ host: 'origin', repoID: null }, storage);
        expect(readNewMemory(storage)).toEqual({ host: 'origin', repos: { 'phone:h1': 'r1', origin: 'r9' }, draft: '' });
    });

    it('puts an undelivered prompt back, but never over a newer draft', () => {
        const storage = memoryStorage();
        restoreNewDraft('the lost one', storage);
        expect(readNewMemory(storage).draft).toBe('the lost one');
        writeNewDraft('typed since', storage);
        restoreNewDraft('another lost one', storage);
        expect(readNewMemory(storage).draft).toBe('typed since');
    });

    it('reads a blocked or corrupt store as nothing remembered', () => {
        expect(readNewMemory(null)).toEqual({ host: null, repos: {}, draft: '' });
        expect(readNewMemory(memoryStorage({ [PHONE_NEW_KEY]: 'nope' }))).toEqual({ host: null, repos: {}, draft: '' });
        expect(readNewMemory(memoryStorage({ [PHONE_NEW_KEY]: JSON.stringify({ host: 3, repos: { a: 1, b: 'r' }, draft: 'x' }) }))).toEqual({ host: null, repos: { b: 'r' }, draft: 'x' });
    });
});
