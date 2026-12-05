import { describe, expect, it } from 'vitest';

import { COMPOSER_STORAGE_KEY, MAX_ATTACHMENTS, MAX_PANES, composerKey, createComposerMemory, restoreInto, type StoredAttachment } from './composer-memory';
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

    it('lets two tabs keep drafts for different panes without writing over each other', () => {
        const storage = createMemoryStorage();
        const tab = createComposerMemory({ storage });
        const other = createComposerMemory({ storage });
        tab.get(composerKey('origin', 'pane-1'));
        other.get(composerKey('origin', 'pane-2'));
        tab.setDraft(composerKey('origin', 'pane-1'), 'from the first tab');
        other.setDraft(composerKey('origin', 'pane-2'), 'from the second tab');
        tab.setDraft(composerKey('origin', 'pane-1'), 'from the first tab, more');
        const reloaded = createComposerMemory({ storage });
        expect(reloaded.get(composerKey('origin', 'pane-1')).draft).toBe('from the first tab, more');
        expect(reloaded.get(composerKey('origin', 'pane-2')).draft).toBe('from the second tab');
    });

    it('keeps the reason a send failed until it is taken, once', () => {
        const storage = createMemoryStorage();
        const key = composerKey('origin', 'pane-1');
        const memory = createComposerMemory({ storage });
        memory.beginSend(key, 'x');
        memory.sendFailed(key, 'x', { text: 'Not sent: busy.', pressEnter: false });
        const reloaded = createComposerMemory({ storage });
        expect(reloaded.takeNotice(key)).toEqual({ text: 'Not sent: busy.', pressEnter: false });
        expect(reloaded.takeNotice(key)).toBeNull();
        memory.beginSend(key, 'y');
        memory.sendSucceeded(key, 'y', { text: 'Typed into the pane, but Enter did not go through.', pressEnter: true });
        expect(memory.get(key)).toMatchObject({ draft: '', sending: null, sent: ['y'], notice: { pressEnter: true } });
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

describe("a draft's photos (CHAT-VIEW.md §5.5)", () => {
    const photo = (id: string, path: string | null = `/tmp/${id}.jpg`): StoredAttachment => ({ id, kind: 'photo', name: `${id}.jpg`, mime: 'image/jpeg', path, width: 1568, height: 1176, bytes: 420_000, thumb: 'data:image/jpeg;base64,AAAA' });

    it('keeps each photo with its path and thumbnail across a reload', () => {
        const storage = createMemoryStorage();
        const key = composerKey('origin', 'pane-1');
        createComposerMemory({ storage }).setAttachments(key, [photo('a'), photo('b', null)]);
        expect(createComposerMemory({ storage }).get(key).attachments).toEqual([photo('a'), photo('b', null)]);
    });

    it('keeps a file beside the photos, by its name, type and size, and reads a record from before files as photos (T9)', () => {
        const storage = createMemoryStorage();
        const key = composerKey('origin', 'pane-1');
        const pdf: StoredAttachment = { id: 'f', kind: 'file', name: 'Gate survey.pdf', mime: 'application/pdf', path: '/tmp/kelpi-phone-files/u/Gate survey.pdf', width: 0, height: 0, bytes: 48_213, thumb: '' };
        createComposerMemory({ storage }).setAttachments(key, [photo('a'), pdf]);
        expect(createComposerMemory({ storage }).get(key).attachments).toEqual([photo('a'), pdf]);

        // Written by a Kelpi from before files: no kind and no type.
        storage.setItem(COMPOSER_STORAGE_KEY, JSON.stringify({ [key]: { draft: '', attachments: [{ id: 'old', name: 'gate.jpg', path: '/tmp/gate.jpg', width: 4, height: 3, bytes: 9, thumb: '' }], at: 1 } }));
        expect(createComposerMemory({ storage }).get(key).attachments).toEqual([{ id: 'old', kind: 'photo', name: 'gate.jpg', mime: 'image/jpeg', path: '/tmp/gate.jpg', width: 4, height: 3, bytes: 9, thumb: '' }]);
    });

    it('writes the photos down with a send, clears them on success, and puts them back on failure', () => {
        const storage = createMemoryStorage();
        const memory = createComposerMemory({ storage });
        const key = composerKey('origin', 'pane-1');
        memory.setAttachments(key, [photo('a')]);
        memory.beginSend(key, 'which way?', [photo('a')]);
        expect(memory.get(key)).toMatchObject({ draft: '', attachments: [], sending: 'which way?', sendingAttachments: [photo('a')] });
        // A page that dies here comes back with both.
        expect(createComposerMemory({ storage }).get(key).sendingAttachments).toEqual([photo('a')]);

        memory.setAttachments(key, [photo('later')]);
        memory.sendFailed(key, 'which way?');
        expect(memory.get(key)).toMatchObject({ draft: 'which way?', sending: null, sendingAttachments: [], attachments: [photo('a'), photo('later')] });

        memory.beginSend(key, 'which way?', [photo('a'), photo('later')]);
        memory.sendSucceeded(key, 'which way?');
        expect(memory.get(key)).toMatchObject({ attachments: [], sendingAttachments: [], sent: ['which way?'] });
    });

    it('sends photos with no words without a blank history entry', () => {
        const memory = createComposerMemory({ storage: createMemoryStorage() });
        const key = composerKey('origin', 'pane-1');
        memory.beginSend(key, '', [photo('a')]);
        expect(memory.get(key).sending).toBe('');
        memory.sendSucceeded(key, '');
        expect(memory.get(key).sent).toEqual([]);
    });

    it('reads a damaged record defensively: no oversized or foreign thumbnails, at most ten photos', () => {
        const storage = createMemoryStorage();
        const key = composerKey('origin', 'pane-1');
        const many = Array.from({ length: 14 }, (_, index) => photo(`p${String(index)}`));
        storage.data.set(
            COMPOSER_STORAGE_KEY,
            JSON.stringify({
                [key]: {
                    draft: '',
                    attachments: [{ ...photo('big'), thumb: `data:image/jpeg;base64,${'A'.repeat(30_000)}` }, { ...photo('js'), thumb: 'javascript:alert(1)' }, { id: 7 }, ...many],
                    at: 1
                }
            })
        );
        const read = createComposerMemory({ storage }).get(key).attachments;
        expect(read).toHaveLength(MAX_ATTACHMENTS);
        expect(read[0]).toMatchObject({ id: 'big', thumb: '' });
        expect(read[1]).toMatchObject({ id: 'js', thumb: '' });
    });

    it('drops a pane whose draft, photos and history are all empty', () => {
        const storage = createMemoryStorage();
        const memory = createComposerMemory({ storage });
        const key = composerKey('origin', 'pane-1');
        memory.setAttachments(key, [photo('a')]);
        expect(JSON.parse(storage.data.get(COMPOSER_STORAGE_KEY) ?? '{}')).toHaveProperty([key]);
        memory.setAttachments(key, []);
        expect(JSON.parse(storage.data.get(COMPOSER_STORAGE_KEY) ?? '{}')).toEqual({});
    });
});
