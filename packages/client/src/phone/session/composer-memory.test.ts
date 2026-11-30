import { describe, expect, it } from 'vitest';

import { COMPOSER_STORAGE_KEY, MAX_PANES, composerKey, createComposerMemory, restoreInto } from './composer-memory';
import { createMemoryStorage } from './testing';

describe('the composer memory', () => {
    it('keeps one draft per host and pane, across a reload', () => {
        const storage = createMemoryStorage();
        const memory = createComposerMemory({ storage });
        memory.setDraft(composerKey('origin', 'pane-1'), 'Open a PR');
        memory.setDraft(composerKey('phone:studio', 'pane-1'), 'Another host, same pane id');

        const reloaded = createComposerMemory({ storage });
        expect(reloaded.get(composerKey('origin', 'pane-1')).draft).toBe('Open a PR');
        expect(reloaded.get(composerKey('phone:studio', 'pane-1')).draft).toBe('Another host, same pane id');
        expect(reloaded.get(composerKey('origin', 'pane-2')).draft).toBe('');
    });

    it('writes a send down before the field empties, so a page that dies mid-send keeps the text', () => {
        const storage = createMemoryStorage();
        const key = composerKey('origin', 'pane-1');
        createComposerMemory({ storage }).beginSend(key, 'pin the clock');

        const afterCrash = createComposerMemory({ storage }).get(key);
        expect(afterCrash).toMatchObject({ draft: '', sending: 'pin the clock' });
    });

    it('clears the draft and the send on success, and adds the text to the history', () => {
        const memory = createComposerMemory({ storage: createMemoryStorage() });
        const key = composerKey('origin', 'pane-1');
        memory.setDraft(key, 'first');
        memory.beginSend(key, 'first');
        memory.sendSucceeded(key, 'first');
        expect(memory.get(key)).toMatchObject({ draft: '', sending: null, sent: ['first'] });
    });

    it('puts the text back as the draft when a send fails', () => {
        const memory = createComposerMemory({ storage: createMemoryStorage() });
        const key = composerKey('origin', 'pane-1');
        memory.beginSend(key, 'first');
        memory.sendFailed(key, 'first');
        expect(memory.get(key)).toMatchObject({ draft: 'first', sending: null, sent: [] });
    });

    it('forgets the least recently used panes past the cap', () => {
        const storage = createMemoryStorage();
        let clock = 0;
        const memory = createComposerMemory({ storage, now: () => (clock += 1) });
        for (let index = 0; index <= MAX_PANES; index += 1) memory.setDraft(composerKey('origin', `pane-${String(index)}`), 'draft');
        const saved = JSON.parse(storage.data.get(COMPOSER_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
        expect(Object.keys(saved)).toHaveLength(MAX_PANES);
        expect(saved[composerKey('origin', 'pane-0')]).toBeUndefined();
        expect(saved[composerKey('origin', `pane-${String(MAX_PANES)}`)]).toBeDefined();
    });

    it('keeps working for the page when storage is full or unreadable', () => {
        const storage = createMemoryStorage();
        storage.data.set(COMPOSER_STORAGE_KEY, '{not json');
        storage.failWrites = true;
        const memory = createComposerMemory({ storage });
        const key = composerKey('origin', 'pane-1');
        memory.setDraft(key, 'still here');
        expect(memory.get(key).draft).toBe('still here');
        expect(createComposerMemory({ storage: null }).get(key).draft).toBe('');
    });

    it('drops a pane with nothing left to remember', () => {
        const storage = createMemoryStorage();
        const memory = createComposerMemory({ storage });
        const key = composerKey('origin', 'pane-1');
        memory.setDraft(key, 'x');
        memory.setDraft(key, '');
        expect(JSON.parse(storage.data.get(COMPOSER_STORAGE_KEY) ?? '{}')).toEqual({});
    });
});

describe('putting text back', () => {
    it('fills an empty field, and goes in front of anything typed meanwhile', () => {
        expect(restoreInto('', 'returned')).toBe('returned');
        expect(restoreInto('typed since', 'returned')).toBe('returned\n\ntyped since');
        expect(restoreInto('typed since', '')).toBe('typed since');
    });
});
