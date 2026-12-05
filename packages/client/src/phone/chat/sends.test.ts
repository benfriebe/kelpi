import { afterEach, describe, expect, it } from 'vitest';

import { Conversation, image } from './fixtures';
import { SEND_MATCH_MS, beginChatSend, chatSends, noteChatPrompts, promptParts, promptWords, reconcileChatSends, reconcileSends, resetChatSends, sentFileChip, settleChatSend, shownPromptText, waitingSends } from './sends';

const PANE = 'origin/p1';

afterEach(() => resetChatSends());

describe('a message sent from the dock while Chat shows (§5.4, C2)', () => {
    it('is "Sending…" at once, "Sent" when the host took it, and gone when the send failed', () => {
        const id = beginChatSend(PANE, 'Run the tests again');
        expect(chatSends(PANE)).toMatchObject([{ id, text: 'Run the tests again', phase: 'sending', matched: null }]);
        settleChatSend(PANE, id, true, 1_000);
        expect(chatSends(PANE)).toMatchObject([{ phase: 'sent', sentAt: 1_000 }]);
        const failed = beginChatSend(PANE, 'This one fails');
        settleChatSend(PANE, failed, false);
        expect(chatSends(PANE).map((send) => send.text)).toEqual(['Run the tests again']);
    });

    it("gives way to the transcript's own prompt when it arrives, matched by its text", () => {
        const c = new Conversation();
        c.prompt('Earlier');
        noteChatPrompts(PANE, c.items);
        const id = beginChatSend(PANE, '  Run   the tests\nagain ');
        settleChatSend(PANE, id, true, 1_000);
        const own = c.prompt('Run the tests again');
        reconcileChatSends(PANE, c.items, 2_000);
        expect(chatSends(PANE)).toMatchObject([{ id, matched: own.id }]);
        expect(waitingSends(chatSends(PANE))).toEqual([]);
    });

    it('never takes a prompt that was there before it was sent, so "yes" twice waits for its own', () => {
        const c = new Conversation();
        const first = c.prompt('yes');
        noteChatPrompts(PANE, c.items);
        const id = beginChatSend(PANE, 'yes');
        reconcileChatSends(PANE, c.items, 1_000);
        expect(chatSends(PANE)[0]?.matched).toBeNull();
        const second = c.prompt('yes');
        reconcileChatSends(PANE, c.items, 1_500);
        expect(chatSends(PANE)[0]).toMatchObject({ id, matched: second.id });
        expect(second.id).not.toBe(first.id);
    });

    it('matches a queued prompt too: the dashed "Queued" bubble is the transcript\'s own', () => {
        const c = new Conversation();
        noteChatPrompts(PANE, c.items);
        const id = beginChatSend(PANE, 'and add a test');
        settleChatSend(PANE, id, true, 0);
        const queued = c.prompt('and add a test', { origin: 'queued', queued: 'waiting' });
        reconcileChatSends(PANE, c.items, 100);
        expect(chatSends(PANE)[0]?.matched).toBe(queued.id);
    });

    it('goes 30 s after it was sent when the transcript never showed it, and a matched one is let go then too', () => {
        const unmatched = [{ id: 1, text: 'lost', photos: [], files: [], phase: 'sent' as const, sentAt: 0, matched: null, before: new Set<string>() }];
        expect(reconcileSends(unmatched, [], SEND_MATCH_MS)).toBe(unmatched);
        expect(reconcileSends(unmatched, [], SEND_MATCH_MS + 1)).toEqual([]);
        const sending = [{ id: 2, text: 'slow', photos: [], files: [], phase: 'sending' as const, sentAt: null, matched: null, before: new Set<string>() }];
        expect(reconcileSends(sending, [], 10 * SEND_MATCH_MS)).toBe(sending);
    });

    it('ignores slash commands and shell lines when matching', () => {
        const c = new Conversation();
        noteChatPrompts(PANE, c.items);
        beginChatSend(PANE, '/compact');
        c.prompt('/compact', { origin: 'command' });
        reconcileChatSends(PANE, c.items, 0);
        expect(chatSends(PANE)[0]?.matched).toBeNull();
    });
});

describe('a message with photos (§5.5)', () => {
    const thumb = { thumb: 'data:image/jpeg;base64,AAAA', width: 1568, height: 1176 };

    it("carries the photos' thumbnails for its bubble", () => {
        beginChatSend(PANE, 'Which way does this gate open?', [thumb]);
        expect(chatSends(PANE)[0]?.photos).toEqual([thumb]);
        beginChatSend(PANE, 'no photos');
        expect(chatSends(PANE)[1]?.photos).toEqual([]);
    });

    it("gives way to Claude's prompt, which keeps the [Image #1] placeholder in its words", () => {
        const c = new Conversation();
        noteChatPrompts(PANE, c.items);
        const id = beginChatSend(PANE, 'Which way does this gate open?', [thumb]);
        settleChatSend(PANE, id, true, 1_000);
        const own = c.prompt('[Image #1] Which way does this gate open?', { images: [image('r', 'Pasted', 1568, 1176)] });
        reconcileChatSends(PANE, c.items, 2_000);
        expect(chatSends(PANE)[0]).toMatchObject({ id, matched: own.id });
    });

    it('gives way to a prompt that kept the path as text, and matches photos sent with no words', () => {
        const c = new Conversation();
        noteChatPrompts(PANE, c.items);
        const words = beginChatSend(PANE, 'the gate', [thumb]);
        const alone = beginChatSend(PANE, '', [thumb, thumb]);
        const asText = c.prompt('/var/folders/x1/T/kelpi-clipboard-images/phone-0b1c2d3e-aaaa-4bbb-8ccc-123456789abc.jpg the gate');
        const pictures = c.prompt('[Image #1] [Image #2]', { images: [image('r1', 'Pasted', 10, 10), image('r2', 'Pasted', 10, 10)] });
        reconcileChatSends(PANE, c.items, 1_000);
        expect(chatSends(PANE)).toMatchObject([
            { id: words, matched: asText.id },
            { id: alone, matched: pictures.id }
        ]);
    });

    it('sets aside only what attaching put in the words', () => {
        expect(promptWords('[Image #1] [Image #12]  Which   way?')).toBe('Which way?');
        expect(promptWords('/tmp/kelpi-clipboard-images/clipboard-ab12.png see')).toBe('see');
        expect(promptWords('my image #1 is [Image] here')).toBe('my image #1 is [Image] here');
    });

    it('draws the words as typed, line breaks kept, without what attaching put in them (wave 3)', () => {
        const pictured = { text: '[Image #1] [Image #2] Which way?\n\nThe  north one.', images: [{}, {}] };
        expect(shownPromptText(pictured)).toBe('Which way?\n\nThe north one.');
        // With no picture drawn, the words are left exactly as they are.
        expect(shownPromptText({ text: 'See [Image #1]\n  there', images: [] })).toBe('See [Image #1]\n  there');
    });

    it('still matches a message with no photos by its exact words', () => {
        const c = new Conversation();
        noteChatPrompts(PANE, c.items);
        const id = beginChatSend(PANE, 'look at [Image #1]');
        c.prompt('look at');
        reconcileChatSends(PANE, c.items, 1_000);
        expect(chatSends(PANE)[0]).toMatchObject({ id, matched: null });
    });
});

describe('a message with files (T9)', () => {
    const TMP = '/var/folders/x1/abc/T';
    const PDF = `${TMP}/kelpi-phone-files/0b1c2d3e-0000-4000-8000-000000000001/Gate survey.pdf`;
    const NOTES = `${TMP}/kelpi-phone-files/0b1c2d3e-0000-4000-8000-000000000002/notes.txt`;
    const PHOTO = `${TMP}/kelpi-clipboard-images/phone-6f1e2d3c-0000-4000-8000-000000000009.jpg`;
    const pasted = (path: string): string => path.replace(/ /g, '\\ ');

    it('carries the files for its bubble, and gives way to the prompt that names their paths', () => {
        const c = new Conversation();
        noteChatPrompts(PANE, c.items);
        const files = [
            { name: 'Gate survey.pdf', bytes: 48_213, mime: 'application/pdf' },
            { name: 'notes.txt', bytes: 21, mime: 'text/plain' }
        ];
        const id = beginChatSend(PANE, 'Which gate is this?', [], files);
        expect(chatSends(PANE)[0]?.files).toEqual(files);
        expect(chatSends(PANE)[0]?.files.map(sentFileChip)).toEqual([
            { name: 'Gate survey.pdf', kind: 'pdf', bytes: 48_213 },
            { name: 'notes.txt', kind: 'text', bytes: 21 }
        ]);
        settleChatSend(PANE, id, true, 1_000);
        const own = c.prompt(`${pasted(PDF)} ${NOTES} Which gate is this?`);
        reconcileChatSends(PANE, c.items, 2_000);
        expect(chatSends(PANE)[0]).toMatchObject({ id, matched: own.id });
    });

    it('matches a mix of photos and files, and files sent with no words', () => {
        const c = new Conversation();
        noteChatPrompts(PANE, c.items);
        const mixed = beginChatSend(PANE, 'both', [{ thumb: '', width: 1, height: 1 }], [{ name: 'notes.txt', bytes: 21, mime: 'text/plain' }]);
        const alone = beginChatSend(PANE, '', [], [{ name: 'Gate survey.pdf', bytes: 9, mime: 'application/pdf' }]);
        const first = c.prompt(`[Image #1] ${NOTES} both`, { images: [image('r', 'Pasted', 10, 10)] });
        const second = c.prompt(pasted(PDF));
        reconcileChatSends(PANE, c.items, 1_000);
        expect(chatSends(PANE)).toMatchObject([
            { id: mixed, matched: first.id },
            { id: alone, matched: second.id }
        ]);
    });

    it('draws a prompt with uploads as file chips and its words, which Find and Copy all read the same way', () => {
        const prompt = { text: `${pasted(PDF)} ${NOTES} Which gate\n\nis this?`, images: [] };
        expect(promptParts(prompt).files.map((file) => [file.name, file.kind])).toEqual([
            ['Gate survey.pdf', 'pdf'],
            ['notes.txt', 'text']
        ]);
        expect(promptParts(prompt).words).toBe('Which gate\n\nis this?');
        expect(shownPromptText(prompt)).toBe('Gate survey.pdf\nnotes.txt\nWhich gate\n\nis this?');
        // Beside a picture the photo's own path only leaves the words; a file is still a chip.
        const pictured = { text: `[Image #1] ${PHOTO} ${NOTES} see`, images: [{}] };
        expect(shownPromptText(pictured)).toBe('notes.txt\nsee');
        // With no picture drawn, a photo left as a path is a chip too.
        expect(shownPromptText({ text: `${PHOTO} see`, images: [] })).toBe('Photo\nsee');
        // Nothing uploaded: the words exactly as they are.
        expect(shownPromptText({ text: 'Read  /etc/hosts\n please', images: [] })).toBe('Read  /etc/hosts\n please');
        expect(promptWords(`${pasted(PDF)} ${PHOTO}  Which   way?`)).toBe('Which way?');
    });
});
