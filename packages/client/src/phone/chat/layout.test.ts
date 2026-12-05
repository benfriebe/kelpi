import { describe, expect, it } from 'vitest';
import type { ChatItem, ToolItem } from '@kelpi/core/transcript';

import { claudeChatScene, codexChatScene, Conversation, diffOf, fileCardsScene, fileRef, longConversation, permissionScene } from './fixtures';
import { BRIEF_TOOL_ROWS, earlierFoldKey, layoutChat, workedFoldKey, type ChatRow } from './layout';

const NONE: ReadonlyMap<string, boolean> = new Map();

function layout(items: readonly ChatItem[], extra: { pending?: string | null; running?: boolean; folds?: ReadonlyMap<string, boolean> } = {}): ChatRow[] {
    return layoutChat({ items, pending: extra.pending ?? null, running: extra.running ?? false, folds: extra.folds ?? NONE });
}

/** The rows as short words, so a test reads like the screen. */
function words(rows: readonly ChatRow[]): string[] {
    return rows.map((row) => {
        switch (row.kind) {
            case 'prompt':
                return `you: ${row.item.text}`;
            case 'peer':
                return `peer: ${row.item.from}`;
            case 'text':
                return `text: ${row.item.markdown.slice(0, 20)}`;
            case 'thinking':
                return 'thinking';
            case 'tool':
                return `${row.style}: ${row.item.summary}${row.defaultOpen ? ' [open]' : ''}`;
            case 'notice':
                return `notice: ${row.item.notice}`;
            case 'fold':
                return `fold ${row.variant}${row.open ? ' open' : ''}: ${String(row.steps)}`;
            case 'files':
                return `files: ${row.files.map((file) => file.file.display).join(', ')}`;
            case 'pending':
                return `pending: ${row.item.summary}`;
            case 'working':
                return `working: ${row.mode}${row.tool === null ? '' : ` ${row.tool.summary}`}`;
        }
    });
}

/** A turn of n reads, then a reply and its end. */
function turnWithTools(c: Conversation, prompt: string, tools: number, finished: boolean): void {
    c.prompt(prompt);
    for (let index = 0; index < tools; index += 1) c.tool({ tool: 'read', name: 'Read', summary: `Read file${String(index + 1)}.js`, file: fileRef(`src/file${String(index + 1)}.js`) });
    if (finished) {
        c.text(`Reply to ${prompt}`, `<p>Reply to ${prompt}</p>`);
        c.end(60_000, tools);
    }
}

describe('a finished earlier turn (§2.3)', () => {
    it('folds to the prompt, "Worked", the last text and the files it changed', () => {
        const scene = claudeChatScene();
        const rows = layout(scene.items);
        const first = words(rows).slice(0, 4);
        expect(first).toEqual(["you: Draw each paddock's grazing days on the map as a label", 'fold worked: 9', 'text: Done. Each paddock o', 'files: src/map.js, src/labels.css']);
    });

    it('keeps every tool, thinking item and intermediate text in the fold', () => {
        const c = new Conversation();
        c.prompt('One');
        c.thinking(2_000, null);
        c.tool({ tool: 'read', name: 'Read', summary: 'Read a.js' });
        c.text('Looking at a.js first.', '<p>Looking at a.js first.</p>');
        c.tool({ tool: 'read', name: 'Read', summary: 'Read b.js' });
        c.text('Done.', '<p>Done.</p>');
        c.end(30_000, 2);
        c.prompt('Two');
        const turn = c.items[0]?.turn ?? '';
        expect(words(layout(c.items))).toEqual(['you: One', 'fold worked: 2', 'text: Done.', 'you: Two']);
        // Opened: every step in order, under the fold.
        expect(words(layout(c.items, { folds: new Map([[workedFoldKey(turn), true]]) }))).toEqual([
            'you: One',
            'fold worked open: 2',
            'thinking',
            'row: Read a.js',
            'text: Looking at a.js firs',
            'row: Read b.js',
            'text: Done.',
            'you: Two'
        ]);
    });

    it('draws a turn with nothing to unfold without a fold', () => {
        const c = new Conversation();
        c.prompt('Why does River show 41 days?');
        c.text('It is 18 ha.', '<p>It is 18 ha.</p>');
        c.end(4_000, 0);
        c.prompt('Thanks');
        expect(words(layout(c.items))).toEqual(['you: Why does River show 41 days?', 'text: It is 18 ha.', 'you: Thanks']);
    });

    it('never folds a notice or another agent\'s message, and puts what came after the end after the files', () => {
        const c = new Conversation();
        c.prompt('One');
        c.tool({ tool: 'read', name: 'Read', summary: 'Read a.js' });
        c.notice('compacted', 'Context compacted');
        c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited a.js', file: fileRef('src/a.js'), diff: diffOf('src/a.js', 1, 1, ['+x']) });
        c.text('Done.', '<p>Done.</p>');
        c.end(30_000, 2, [fileRef('src/a.js')]);
        c.notice('away-summary', 'While you were away');
        c.peer('Codex', 'Checked.');
        c.prompt('Two');
        expect(words(layout(c.items))).toEqual(['you: One', 'fold worked: 2', 'notice: compacted', 'text: Done.', 'files: src/a.js', 'notice: away-summary', 'peer: Codex', 'you: Two']);
    });

    it('opens to file cards for the files a turn read and changed (04-file-cards)', () => {
        const scene = fileCardsScene();
        const rows = layout(scene.items, { folds: scene.initialOpen ?? NONE });
        expect(words(rows)).toEqual([
            "you: Write up next week's rotation plan as a doc, from paddocks.csv. Keep it short.",
            'fold worked open: 6',
            'card: Read paddocks.csv',
            'row: Searched for "nextMove"',
            'card: Edited rotation.js',
            'card: Created rotation.md [open]',
            'row: Ran npm test',
            'text: The plan is in **doc',
            'files: docs/rotation.md, src/rotation.js'
        ]);
        expect(rows.find((row) => row.kind === 'files')).toMatchObject({ labelled: true });
    });

    it('counts each changed file\'s lines from the turn\'s own diffs', () => {
        const rows = layout(fileCardsScene().items);
        const files = rows.find((row): row is Extract<ChatRow, { kind: 'files' }> => row.kind === 'files');
        expect(files?.files.map((file) => [file.file.display, file.added, file.removed, file.created])).toEqual([
            ['docs/rotation.md', 42, 0, true],
            ['src/rotation.js', 12, 4, false]
        ]);
    });
});

describe('the newest turn (§2.3, brief)', () => {
    it(`shows its last ${String(BRIEF_TOOL_ROWS)} tool rows under "N earlier steps"`, () => {
        const c = new Conversation();
        turnWithTools(c, 'Go', 8, false);
        const rows = layout(c.items, { running: true });
        expect(words(rows)).toEqual(['you: Go', 'fold earlier: 5', 'row: Read file6.js', 'row: Read file7.js', 'row: Read file8.js', 'working: writing']);
        const fold = rows[1] as Extract<ChatRow, { kind: 'fold' }>;
        expect(fold.summaries).toEqual(['Read file1.js', 'Read file2.js', 'Read file3.js', 'Read file4.js', 'Read file5.js']);
    });

    it('opens its earlier steps in place, keeping the fold to close them', () => {
        const c = new Conversation();
        turnWithTools(c, 'Go', 5, false);
        const turn = c.items[0]?.turn ?? '';
        const rows = layout(c.items, { folds: new Map([[earlierFoldKey(turn), true]]) });
        expect(words(rows)).toEqual(['you: Go', 'fold earlier open: 2', 'row: Read file1.js', 'row: Read file2.js', 'row: Read file3.js', 'row: Read file4.js', 'row: Read file5.js']);
    });

    it('has no earlier fold with three tools or fewer', () => {
        const c = new Conversation();
        turnWithTools(c, 'Go', 3, false);
        expect(words(layout(c.items))).toEqual(['you: Go', 'row: Read file1.js', 'row: Read file2.js', 'row: Read file3.js']);
    });

    it('ends a finished newest turn with its Worked fold and files, as the mockup does', () => {
        expect(words(layout(claudeChatScene().items)).slice(-9)).toEqual([
            'you: grazingDays should round down to whole days and stop at the residual. Fix it and run the tests.',
            'fold earlier: 2',
            'row: Edited grazing.test.js',
            'thinking',
            'row: Edited grazing.js [open]',
            'row: Ran node --test test/grazing.test.js',
            'text: Fixed. `grazingDays`',
            'fold worked: 5',
            'files: src/grazing.js, test/grazing.test.js'
        ]);
    });

    it('opens the newest Edit or Write of the newest turn, and no other (C3)', () => {
        const rows = layout(claudeChatScene().items);
        const open = rows.filter((row) => row.kind === 'tool' && row.defaultOpen).map((row) => (row.kind === 'tool' ? row.item.summary : ''));
        expect(open).toEqual(['Edited grazing.js']);
        // The earlier turn's diffs are folded and closed.
        const earlier = layout(claudeChatScene().items, { folds: new Map([[workedFoldKey('claude-turn-1'), true]]) });
        expect(earlier.filter((row) => row.kind === 'tool' && row.item.summary === 'Edited map.js').map((row) => (row.kind === 'tool' ? row.defaultOpen : true))).toEqual([false]);
    });

    it('opened by its Worked fold, draws the whole turn with the fold under the prompt', () => {
        const scene = claudeChatScene();
        const turn = scene.items.find((item) => item.kind === 'prompt' && item.text.startsWith('grazingDays'))?.turn ?? '';
        const rows = words(layout(scene.items, { folds: new Map([[workedFoldKey(turn), true]]) }));
        const start = rows.indexOf('you: grazingDays should round down to whole days and stop at the residual. Fix it and run the tests.');
        expect(rows.slice(start)).toEqual([
            'you: grazingDays should round down to whole days and stop at the residual. Fix it and run the tests.',
            'fold worked open: 5',
            'card: Read grazing.js',
            'row: Searched for "feedOnOffer"',
            'card: Edited grazing.test.js',
            'thinking',
            'card: Edited grazing.js [open]',
            'row: Ran node --test test/grazing.test.js',
            'text: Fixed. `grazingDays`',
            'files: src/grazing.js, test/grazing.test.js'
        ]);
    });
});

describe('the live turn (§5.3) and the pending card (§5.4)', () => {
    it('turns a running tool at the end into the working row\'s line', () => {
        const rows = words(layout(codexChatScene().items, { running: true }));
        expect(rows.at(-1)).toBe('working: tool Running npm run lint');
        expect(rows.filter((row) => row.includes('npm run lint'))).toHaveLength(1);
    });

    it('says "Writing…" when the file\'s last word is a prompt or a result', () => {
        const c = new Conversation();
        c.prompt('Go');
        expect(words(layout(c.items, { running: true })).at(-1)).toBe('working: writing');
        c.tool({ tool: 'read', name: 'Read', summary: 'Read a.js' });
        expect(words(layout(c.items, { running: true })).at(-1)).toBe('working: writing');
        c.text('Thinking aloud.', '<p>Thinking aloud.</p>');
        expect(words(layout(c.items, { running: true })).at(-1)).toBe('working: working');
        expect(words(layout(c.items, { running: false })).some((row) => row.startsWith('working'))).toBe(false);
    });

    it('moves the pending call out of its place and draws it last, with no working row', () => {
        const scene = permissionScene();
        const rows = words(layout(scene.items, { pending: scene.pending, running: true }));
        expect(rows.slice(-3)).toEqual(['row: Read grazing.js', 'text: One line in `grazing', 'pending: Editing grazing.js']);
        expect(rows.filter((row) => row.includes('Editing grazing.js'))).toHaveLength(1);
    });

    it('ignores a pending id the window does not hold', () => {
        const scene = permissionScene();
        const rows = layout(scene.items, { pending: 'not-here' });
        expect(rows.some((row) => row.kind === 'pending')).toBe(false);
        expect(rows.filter((row) => row.kind === 'tool' && row.item.status === 'pending-permission')).toHaveLength(1);
    });
});

describe('keys', () => {
    it('gives every row a unique key that survives appends and a tool\'s result', () => {
        const items = longConversation(2_000);
        const rows = layout(items);
        const keys = rows.map((row) => row.key);
        expect(new Set(keys).size).toBe(keys.length);
        const more = layout([...items, ...longConversation(2_100).slice(2_000)]);
        // Every row that was not the newest turn's keeps its key.
        const before = new Set(keys.slice(0, -20));
        const after = new Set(more.map((row) => row.key));
        for (const key of before) expect(after.has(key)).toBe(true);
        // A tool's result replaces the call in place: same key.
        const c = new Conversation();
        c.prompt('Go');
        const call = c.tool({ tool: 'shell', name: 'Bash', summary: 'Running npm test', status: 'running', durationMs: null });
        const running = layout(c.items, { running: true });
        const done: ToolItem = { ...call, summary: 'Ran npm test', status: 'ok' };
        const finished = layout([c.items[0] as ChatItem, done]);
        expect(running.some((row) => row.key === 'working')).toBe(true);
        expect(finished.find((row) => row.kind === 'tool')?.key).toBe(call.id);
    });

    it('keys a turn that came back split as two segments, never twice the same', () => {
        const c = new Conversation();
        turnWithTools(c, 'Go', 2, true);
        const [prompt, ...rest] = c.items;
        const other = new Conversation(0, 'x');
        other.prompt('Elsewhere');
        const split = [prompt as ChatItem, ...other.items, ...rest];
        const keys = layout(split).map((row) => row.key);
        expect(new Set(keys).size).toBe(keys.length);
    });

    it('lays out 5,000 items quickly (§5.7)', () => {
        const items = longConversation(5_000);
        const start = performance.now();
        const rows = layout(items);
        const took = performance.now() - start;
        expect(items).toHaveLength(5_000);
        // The fixture ends on a finished turn at any length, so the long scene reads as one.
        for (const count of [5, 17, 999, 5_000, 20_000]) {
            const conversation = longConversation(count);
            expect(conversation).toHaveLength(count);
            expect(conversation.at(-1)?.kind).toBe('turn-end');
        }
        // Finished turns fold to four rows each (prompt, Worked, reply, files), so 5,000 items
        // of turns about a dozen items long are about a third as many rows.
        expect(rows.length).toBeLessThan(items.length / 2.5);
        expect(took).toBeLessThan(200);
    });
});
