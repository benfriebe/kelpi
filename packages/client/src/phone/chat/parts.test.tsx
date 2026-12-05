import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatActionsProvider } from './actions';
import { fixedClock, ChatClockProvider } from './clock';
import { Conversation, createdDiff, diffOf, fileRef, image } from './fixtures';
import { Delta, ImageTile } from './media';
import { DurationLine, durationWords, earlierWords, NoticeRow, PromptBubble, SendingBubble, spokenDurationWords, ThinkingRow, workedWords } from './parts';
import { ToolRow } from './ToolRow';
import { viewerOpenLine } from '../viewer/PhoneFileViewer';
import { rememberUpload, resetRememberedUploads } from '../attach/kinds';

afterEach(cleanup);

describe('the folds\' words (§2.3)', () => {
    it('says how long a turn worked, in how many steps, and how it ended', () => {
        const c = new Conversation();
        expect(workedWords(c.end(112_000, 5))).toEqual({ lead: 'Worked 1m 52s', rest: ' · 5 steps' });
        expect(workedWords(c.end(25_000, 1, [], 'interrupted'))).toEqual({ lead: 'Worked 25s', rest: ' · 1 step · stopped' });
        expect(workedWords(c.end(60_000, 2, [], 'error')).rest).toBe(' · 2 steps · ended in an error');
    });

    it('never says "0 steps", and a turn with nothing to open says only how long it took', () => {
        const c = new Conversation();
        expect(workedWords(c.end(6_000, 0))).toEqual({ lead: 'Worked 6s', rest: '' });
        expect(durationWords(c.end(6_000, 0))).toBe('Worked 6s');
        expect(durationWords(c.end(25_000, 2, [], 'interrupted'))).toBe('Worked 25s · stopped');
    });

    it("sums up the newest turn in its quiet line: how long and how many steps, never \"0 steps\", and in words for a screen reader", () => {
        const c = new Conversation();
        expect(durationWords(c.end(23_000, 5), 5)).toBe('Worked 23s · 5 steps');
        expect(durationWords(c.end(6_000, 1), 1)).toBe('Worked 6s · 1 step');
        expect(durationWords(c.end(6_000, 0), 0)).toBe('Worked 6s');
        expect(durationWords(c.end(25_000, 2, [], 'interrupted'), 2)).toBe('Worked 25s · 2 steps · stopped');
        expect(spokenDurationWords(c.end(23_000, 5), 5)).toBe('Worked 23 seconds, 5 steps');
        expect(spokenDurationWords(c.end(112_000, 1), 1)).toBe('Worked 1 minute 52 seconds, 1 step');
        expect(spokenDurationWords(c.end(6_000, 0))).toBe('Worked 6 seconds');
        expect(spokenDurationWords(c.end(60_000, 2, [], 'error'), 2)).toBe('Worked 1 minute, 2 steps, ended in an error');
    });

    it('draws the quiet line as plain text: no button, no chevron, no aria-expanded, the spoken words for a screen reader', () => {
        const c = new Conversation();
        const view = render(<DurationLine end={c.end(23_000, 5)} steps={5} />);
        const line = view.container.querySelector('[data-chat-part="duration"]') as HTMLElement;
        expect(line.tagName).toBe('P');
        expect(line.querySelector('button, [aria-expanded], svg')).toBeNull();
        expect(line.querySelector('[aria-hidden="true"]')?.textContent).toBe('Worked 23s · 5 steps');
        expect(line.querySelector('.sr-only')?.textContent).toBe('Worked 23 seconds, 5 steps');
    });

    it('names the earlier steps of the live turn', () => {
        expect(earlierWords(2, ['Read grazing.js', 'Searched for "feedOnOffer"'])).toBe('2 earlier steps: read grazing.js, searched for "feedOnOffer"');
        expect(earlierWords(1, [])).toBe('1 earlier step');
        // Open, the steps show under it: it says only how many.
        expect(earlierWords(2, ['Read grazing.js', 'Searched for "feedOnOffer"'], true)).toBe('2 earlier steps');
    });
});

describe('Delta', () => {
    it('draws +a −r, and leaves out a side that is zero or unknown', () => {
        expect(render(<Delta added={2} removed={1} />).container.textContent).toBe('+2 −1');
        cleanup();
        expect(render(<Delta added={6} removed={0} />).container.textContent).toBe('+6');
        cleanup();
        expect(render(<Delta added={14} removed={null} />).container.textContent).toBe('+14');
        cleanup();
        expect(render(<Delta added={0} removed={3} />).container.textContent).toBe('−3');
    });
});

describe('ImageTile', () => {
    it('keeps its box and its name while no address is known', () => {
        const view = render(<ImageTile image={image('r', 'Browser screenshot', 1280, 800)} />);
        const button = view.getByRole('button', { name: 'Open the image: Browser screenshot, 1280 by 800' });
        expect(button.querySelector('img')).toBeNull();
        expect(view.getByRole('img', { name: 'Browser screenshot, 1280 by 800' })).toBeTruthy();
        expect(button.style.width).toBe('240px');
        expect(button.style.height).toBe('150px');
        expect(view.container.textContent).toBe('Browser screenshot · 1280 × 800');
    });
});

describe('PromptBubble', () => {
    it('draws pasted images above the text, and their caption', () => {
        const c = new Conversation();
        const prompt = c.prompt('The labels overlap.', { images: [image('r', 'Pasted', 1170, 880)] });
        const view = render(<PromptBubble item={prompt} agent="claude" />);
        expect(view.getByRole('button', { name: 'Open the image: Pasted, 1170 by 880' })).toBeTruthy();
        expect(view.container.textContent).toContain('Pasted image · 1170 × 880');
        expect(view.container.textContent).toContain('You said: The labels overlap.');
    });

    it("drops the agents' [Image #N] placeholders from the words when the pictures are drawn (§5.5)", () => {
        const c = new Conversation();
        const prompt = c.prompt('[Image #1] Which way does this gate open?', { images: [image('r', 'Pasted', 1568, 1176)] });
        const view = render(<PromptBubble item={prompt} agent="claude" />);
        expect(view.container.textContent).toContain('You said: Which way does this gate open?');
        expect(view.container.textContent).not.toContain('[Image #1]');
        const words = c.prompt('See [Image #1] there');
        expect(render(<PromptBubble item={words} agent="claude" />).container.textContent).toContain('See [Image #1] there');
    });

    it('names the agent a queued message waits for', () => {
        const c = new Conversation();
        const queued = c.prompt('and a test', { origin: 'queued', queued: 'waiting' });
        expect(render(<PromptBubble item={queued} agent="codex" />).container.textContent).toContain('Queued · Codex reads it at its next step');
    });

    it('draws the paths of files the phone uploaded as file chips, never as long paths (T9)', () => {
        const tmp = '/var/folders/x1/abc/T/kelpi-phone-files';
        const pdf = `${tmp}/0b1c2d3e-0000-4000-8000-000000000001/Gate survey.pdf`;
        rememberUpload(pdf, { name: 'Gate survey.pdf', bytes: 48_213, mime: 'application/pdf' });
        const c = new Conversation();
        const prompt = c.prompt(`${pdf.replace(/ /g, '\\ ')} ${tmp}/0b1c2d3e-0000-4000-8000-000000000002/notes.txt Which gate is this?`);
        const view = render(<PromptBubble item={prompt} agent="claude" />);
        const chips = view.container.querySelectorAll('[data-chat-part="file-chip"]');
        expect(Array.from(chips).map((chip) => [chip.getAttribute('aria-label'), chip.getAttribute('data-kind')])).toEqual([
            ['File: Gate survey.pdf, 47 KB', 'pdf'],
            ['File: notes.txt', 'text']
        ]);
        // The size is drawn by CSS from its attribute, so the bubble's text is what Find reads.
        expect(chips[0]?.querySelector('[data-size]')?.getAttribute('data-size')).toBe('47 KB');
        expect(view.container.textContent).toBe('Gate survey.pdfnotes.txtYou said: Which gate is this?');
        expect(view.container.textContent).not.toContain('/var/folders');
        resetRememberedUploads();
    });
});

describe('ThinkingRow (C7)', () => {
    it('is one closed row that opens to its text, and no button when there is none', () => {
        const c = new Conversation();
        const onToggle = vi.fn();
        const withText = c.thinking(12_000, 'The gate paddock is at the residual.');
        const view = render(<ThinkingRow item={withText} open={false} onToggle={onToggle} />);
        fireEvent.click(view.getByRole('button', { name: 'Thought for 12s' }));
        expect(onToggle).toHaveBeenCalledWith(withText.id, true);
        expect(view.container.textContent).not.toContain('residual');
        cleanup();
        const silent = c.thinking(null, null);
        const quiet = render(<ThinkingRow item={silent} open={false} onToggle={onToggle} />);
        expect(quiet.queryByRole('button')).toBeNull();
        expect(quiet.container.textContent).toBe('Thought');
    });
});

describe('NoticeRow', () => {
    it('draws a slash command as your chip and an away summary as a card', () => {
        const c = new Conversation();
        const slash = render(<NoticeRow item={c.notice('slash-command', '/compact')} open={false} onToggle={() => undefined} />);
        expect(slash.container.querySelector('[data-chat-part="command"]')?.textContent).toContain('/compact');
        cleanup();
        const away = render(<NoticeRow item={c.notice('away-summary', 'Claude finished the doc.')} open={false} onToggle={() => undefined} />);
        expect(away.getByRole('region', { name: 'While you were away' }).textContent).toContain('Claude finished the doc.');
    });
});

describe('ToolRow', () => {
    function draw(element: React.ReactElement) {
        return render(
            <ChatActionsProvider actions={undefined}>
                <ChatClockProvider clock={fixedClock(10_000_000)}>{element}</ChatClockProvider>
            </ChatActionsProvider>
        );
    }

    it('draws a running row with a spinner and a live timer, named without the time', () => {
        const c = new Conversation(10_000_000 - 14_000);
        const running = c.tool({ tool: 'shell', name: 'Bash', summary: 'Running npm test', command: 'npm test', status: 'running', durationMs: null });
        const view = draw(<ToolRow item={running} open={false} defaultOpen={false} onToggle={() => undefined} />);
        expect(view.container.querySelector('[data-glyph="spinner"]')).toBeTruthy();
        expect(view.container.textContent).toContain('12s');
        expect(view.getByRole('button').getAttribute('aria-label')).toBe('Running npm test, running. Show the output.');
    });

    it("draws a file step as a row with its file's kind for its icon, a chevron, and a tap that opens the viewer at the Read's line", () => {
        const onOpenFile = vi.fn();
        const onToggle = vi.fn();
        const c = new Conversation();
        const partial = c.tool({ tool: 'read', name: 'Read', summary: 'Read rotation.js', file: fileRef('src/rotation.js', { lines: { from: 40, to: 59 } }) });
        const view = render(
            <ChatActionsProvider actions={{ onOpenFile }}>
                <ChatClockProvider clock={fixedClock(10_000_000)}>
                    <ToolRow item={partial} open={false} defaultOpen={false} onToggle={onToggle} />
                </ChatClockProvider>
            </ChatActionsProvider>
        );
        // A row (never a card), with the code tile's glyph and a chevron, and no open state to say.
        expect(view.container.querySelector('[data-chat-part="file-card"]')).toBeNull();
        const button = view.getByRole('button', { name: 'Read rotation.js, lines 40 to 59. Open the file at line 40.' });
        expect(button.getAttribute('data-opens')).toBe('file');
        expect(button.getAttribute('aria-expanded')).toBeNull();
        expect(Array.from(button.querySelectorAll('[data-glyph]')).map((glyph) => glyph.getAttribute('data-glyph'))).toEqual(['code', 'chevron-right']);
        fireEvent.click(button);
        expect(onToggle).not.toHaveBeenCalled();
        expect(onOpenFile).toHaveBeenCalledTimes(1);
        const opened = onOpenFile.mock.calls[0]?.[0];
        expect(opened).toMatchObject({ display: 'src/rotation.js', lines: { from: 40, to: 59 } });
        // The viewer opens it where the Read started, as the card's tap did.
        expect(viewerOpenLine({ kind: 'file', file: opened, provenance: null })).toBe(40);
        cleanup();

        // A doc, a table and a picture each take their kind; a whole Read opens at the top.
        const kinds = [
            ['README.md', 'doc'],
            ['data/paddocks.csv', 'table'],
            ['shots/map.png', 'image'],
            ['scripts/seed.sh', 'code']
        ] as const;
        for (const [display, glyph] of kinds) {
            const read = c.tool({ tool: 'read', name: 'Read', summary: `Read ${display}`, file: fileRef(display) });
            const row = draw(<ToolRow item={read} open={false} defaultOpen={false} onToggle={onToggle} />);
            expect(row.container.querySelector('button[data-opens="file"] [data-glyph]')?.getAttribute('data-glyph')).toBe(glyph);
            cleanup();
        }
        onOpenFile.mockClear();
        const whole = c.tool({ tool: 'read', name: 'Read', summary: 'Read seed.sh', file: fileRef('scripts/seed.sh') });
        const again = render(
            <ChatActionsProvider actions={{ onOpenFile }}>
                <ChatClockProvider clock={fixedClock(10_000_000)}>
                    <ToolRow item={whole} open defaultOpen={false} onToggle={onToggle} />
                </ChatClockProvider>
            </ChatActionsProvider>
        );
        // Even held open (a state kept from before), it shows nothing under it and opens the file.
        expect(again.container.querySelector('[data-chat-part="output"]')).toBeNull();
        fireEvent.click(again.getByRole('button', { name: 'Read seed.sh, scripts/. Open the file.' }));
        expect(viewerOpenLine({ kind: 'file', file: onOpenFile.mock.calls[0]?.[0], provenance: null })).toBeNull();
    });

    it('opens an Edit with no diff as its file, and keeps an Edit with a diff opening its diff in place', () => {
        const onOpenFile = vi.fn();
        const onToggle = vi.fn();
        const c = new Conversation();
        const bare = c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited a.js', file: fileRef('src/a.js') });
        const withDiff = c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited b.js', file: fileRef('src/b.js'), diff: diffOf('src/b.js', 1, 1, [' a', '-b', '+c']) });
        const view = render(
            <ChatActionsProvider actions={{ onOpenFile }}>
                <ChatClockProvider clock={fixedClock(10_000_000)}>
                    <ToolRow item={bare} open={false} defaultOpen={false} onToggle={onToggle} />
                    <ToolRow item={withDiff} open={false} defaultOpen={false} onToggle={onToggle} />
                </ChatClockProvider>
            </ChatActionsProvider>
        );
        fireEvent.click(view.getByRole('button', { name: 'Edited a.js. Open the file.' }));
        expect(onOpenFile).toHaveBeenCalledWith(expect.objectContaining({ display: 'src/a.js' }));
        const diffRow = view.getByRole('button', { name: 'Edited b.js, 1 line added, 1 removed. Show the diff.' });
        expect(diffRow.getAttribute('aria-expanded')).toBe('false');
        expect(diffRow.querySelector('[data-glyph]')?.getAttribute('data-glyph')).toBe('code');
        fireEvent.click(diffRow);
        expect(onToggle).toHaveBeenCalledWith(withDiff.id, true);
        expect(onOpenFile).toHaveBeenCalledTimes(1);
    });

    it('draws a created file that is not the open diff as a New card (§5.2)', () => {
        const c = new Conversation();
        const created = c.tool({ tool: 'write', name: 'Write', summary: 'Created rotation.md', file: fileRef('docs/rotation.md'), diff: createdDiff('docs/rotation.md', ['# Rotation', '', 'North first.']) });
        const asCard = draw(<ToolRow item={created} open={false} defaultOpen={false} onToggle={() => undefined} />);
        expect(asCard.container.querySelector('[data-chat-part="file-card"]')?.textContent).toContain('docs/ · New · 3 lines');
        cleanup();
        const asNewest = draw(<ToolRow item={created} open defaultOpen onToggle={() => undefined} />);
        expect(asNewest.container.querySelector('[data-chat-part="file-card"]')).toBeNull();
        expect(asNewest.container.querySelectorAll('[data-sign="add"]')).toHaveLength(3);
    });
});

describe('SendingBubble with photos (§5.5)', () => {
    it("draws the photos from the phone's thumbnails above the words, each with a name", () => {
        const view = render(
            <SendingBubble
                text="Use the sketch for the north block."
                phase="sending"
                photos={[
                    { thumb: 'data:image/jpeg;base64,AAAA', width: 1568, height: 1176 },
                    { thumb: '', width: 1176, height: 1568 }
                ]}
            />
        );
        const photos = view.container.querySelectorAll('[data-chat-part="sending-photo"]');
        expect(photos).toHaveLength(2);
        expect(photos[0]?.querySelector('img')?.getAttribute('src')).toBe('data:image/jpeg;base64,AAAA');
        expect(view.getByRole('img', { name: 'Photo 2, 1176 by 1568' })).toBeTruthy();
        expect(view.container.textContent).toContain('You said: Use the sketch for the north block.');
        expect(view.container.textContent).toContain('Sending…');
    });

    it('is the photos alone when nothing was typed', () => {
        const view = render(<SendingBubble text="" phase="sent" photos={[{ thumb: 'data:image/jpeg;base64,AAAA', width: 400, height: 300 }]} />);
        expect(view.container.querySelector('p')).toBeNull();
        expect(view.container.textContent).toBe('Sent');
    });

    it('draws the files that went with it at once, with their names and sizes (T9)', () => {
        const view = render(
            <SendingBubble
                text="Which gate is this?"
                phase="sending"
                photos={[{ thumb: 'data:image/jpeg;base64,AAAA', width: 400, height: 300 }]}
                files={[
                    { name: 'Gate survey.pdf', kind: 'pdf', bytes: 1_258_291 },
                    { name: 'logs.zip', kind: 'archive', bytes: 2048 }
                ]}
            />
        );
        expect(view.container.querySelector('[data-chat-part="sending"]')?.getAttribute('data-files')).toBe('2');
        expect(view.getByRole('img', { name: 'File: Gate survey.pdf, 1.2 MB' })).toBeTruthy();
        expect(view.getByRole('img', { name: 'File: logs.zip, 2 KB' })).toBeTruthy();
        expect(view.container.querySelectorAll('[data-chat-part="sending-photo"]')).toHaveLength(1);
        expect(view.container.textContent).toContain('You said: Which gate is this?');
    });
});
