import { describe, expect, it } from 'vitest';

import { chatAnnouncement } from './announce';
import { Conversation } from './fixtures';

describe('chatAnnouncement (§5.6: a quiet log)', () => {
    it('says nothing on the first reading, and nothing for a tool row', () => {
        const c = new Conversation();
        c.prompt('Go');
        const first = chatAnnouncement(null, c.items, null, 'claude');
        expect(first.words).toBeNull();
        c.tool({ tool: 'read', name: 'Read', summary: 'Read a.js' });
        expect(chatAnnouncement(first.memory, c.items, null, 'claude').words).toBeNull();
    });

    it('announces a turn ending with the first sentence of the reply', () => {
        const c = new Conversation();
        c.prompt('Go');
        const before = chatAnnouncement(null, c.items, null, 'claude').memory;
        c.text('Added the label to each paddock. It shrinks under 40 px.', '<p>…</p>');
        c.end(30_000, 1);
        expect(chatAnnouncement(before, c.items, null, 'claude').words).toBe('Claude finished: Added the label to each paddock.');
    });

    it('announces a turn that ended without a reply plainly', () => {
        const c = new Conversation();
        c.prompt('Go');
        const before = chatAnnouncement(null, c.items, null, 'codex').memory;
        c.end(30_000, 0, [], 'interrupted');
        expect(chatAnnouncement(before, c.items, null, 'codex').words).toBe('Codex finished.');
    });

    it('announces a new wait, once', () => {
        const c = new Conversation();
        c.prompt('Go');
        const before = chatAnnouncement(null, c.items, null, 'claude').memory;
        const edit = c.tool({ tool: 'edit', name: 'Edit', summary: 'Editing grazing.js', status: 'pending-permission' });
        const now = chatAnnouncement(before, c.items, edit.id, 'claude');
        expect(now.words).toBe('Claude is waiting for you: Editing grazing.js');
        expect(chatAnnouncement(now.memory, c.items, edit.id, 'claude').words).toBeNull();
    });
});
