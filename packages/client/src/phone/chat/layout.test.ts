import { describe, expect, it } from 'vitest';
import type { ChatItem, ToolItem } from '@kelpi/core/transcript';

import { claudeChatScene, codexChatScene, Conversation, diffOf, fileCardsScene, fileRef, longConversation, partsScene, permissionScene, readTurnScene, readTurnThenScene, type ChatScene } from './fixtures';
import { BRIEF_TOOL_ROWS, earlierFoldKey, foldsToReveal, layoutChat, workedFoldKey, type ChatRow } from './layout';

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
                return `row: ${row.item.summary}${row.defaultOpen ? ' [open]' : ''}`;
            case 'notice':
                return `notice: ${row.item.notice}`;
            case 'fold':
                return `fold ${row.variant}${row.open ? ' open' : ''}: ${String(row.steps)}`;
            case 'duration':
                // The quiet line; the newest turn's summary says its steps ("duration: 5 steps").
                return `duration${row.steps > 0 ? `: ${String(row.steps)} ${row.steps === 1 ? 'step' : 'steps'}` : ''}`;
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

    it('draws a turn with nothing to unfold with a quiet line where its fold would be, not a fold', () => {
        const c = new Conversation();
        c.prompt('Why does River show 41 days?');
        c.text('It is 18 ha.', '<p>It is 18 ha.</p>');
        c.end(4_000, 0);
        c.prompt('Thanks');
        const rows = layout(c.items);
        expect(words(rows)).toEqual(['you: Why does River show 41 days?', 'duration', 'text: It is 18 ha.', 'you: Thanks']);
        expect(rows.some((row) => row.kind === 'fold')).toBe(false);
        // Opened (a state restored from before), it still holds nothing: the same quiet line.
        const turn = c.items[0]?.turn ?? '';
        expect(words(layout(c.items, { folds: new Map([[workedFoldKey(turn), true]]) }))).toEqual(words(rows));
    });

    it('never folds what is not there: a turn whose steps came back in another segment says how long it took', () => {
        const c = new Conversation();
        c.prompt('Go');
        c.text('Done.', '<p>Done.</p>');
        // The end says 4 steps, but none of them is in this window.
        c.end(30_000, 4);
        c.prompt('Next');
        expect(words(layout(c.items))).toEqual(['you: Go', 'duration', 'text: Done.', 'you: Next']);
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

    it('opens to its steps as the rows they are anywhere, files as rows (04-file-cards, since the owner\'s report)', () => {
        // The scene's opened turn is the newest: open by its state, "N earlier steps" heads what it
        // holds, and its summary stays at its end, a line and not a fold.
        const scene = fileCardsScene();
        const rows = layout(scene.items, { folds: scene.initialOpen ?? NONE });
        expect(words(rows)).toEqual([
            "you: Write up next week's rotation plan as a doc, from paddocks.csv. Keep it short.",
            'fold earlier open: 2',
            'row: Read paddocks.csv',
            'row: Searched for "nextMove"',
            'row: Created rotation.md',
            'row: Edited rotation.js [open]',
            'row: Ran npm test',
            'text: The plan is in **doc',
            'duration: 6 steps',
            'files: docs/rotation.md, src/rotation.js'
        ]);
        // Once a turn follows it, it is an earlier turn: the fold under the prompt, as the mockup
        // draws it, still open, since its state is the turn's.
        const next = new Conversation(0, 'next');
        next.prompt('Thanks');
        const earlier = words(layout([...scene.items, ...next.items], { folds: scene.initialOpen ?? NONE }));
        expect(earlier.slice(0, 3)).toEqual(["you: Write up next week's rotation plan as a doc, from paddocks.csv. Keep it short.", 'fold worked open: 6', 'row: Read paddocks.csv']);
    });

    it('counts each changed file\'s lines from the turn\'s own diffs', () => {
        const rows = layout(fileCardsScene().items);
        const files = rows.find((row): row is Extract<ChatRow, { kind: 'files' }> => row.kind === 'files');
        expect(files?.files.map((file) => [file.file.display, file.lines?.added, file.lines?.removed, file.change])).toEqual([
            ['docs/rotation.md', 42, 0, 'create'],
            ['src/rotation.js', 12, 4, 'edit']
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

    it('opens its earlier steps in place, keeping the fold to close them, which then names no steps', () => {
        const c = new Conversation();
        turnWithTools(c, 'Go', 5, false);
        const turn = c.items[0]?.turn ?? '';
        const rows = layout(c.items, { folds: new Map([[workedFoldKey(turn), true]]) });
        expect(words(rows)).toEqual(['you: Go', 'fold earlier open: 2', 'row: Read file1.js', 'row: Read file2.js', 'row: Read file3.js', 'row: Read file4.js', 'row: Read file5.js']);
        // Its row's key is its own, its state the turn's.
        expect(rows[1]).toMatchObject({ key: earlierFoldKey(turn), fold: workedFoldKey(turn), variant: 'earlier', open: true });
    });

    it('reads a state kept under the old "earlier" key as open, until the turn\'s own key says otherwise', () => {
        const c = new Conversation();
        turnWithTools(c, 'Go', 5, true);
        const turn = c.items[0]?.turn ?? '';
        const kept = layout(c.items, { folds: new Map([[earlierFoldKey(turn), true]]) });
        expect(kept.filter((row) => row.kind === 'fold').map((row) => (row.kind === 'fold' ? `${row.variant}:${String(row.open)}` : ''))).toEqual(['earlier:true']);
        expect(words(kept)).toEqual(words(layout(c.items, { folds: new Map([[workedFoldKey(turn), true]]) })));
        expect(words(kept).slice(-2)).toEqual(['text: Reply to Go', 'duration: 5 steps']);
        // And it follows the turn when the turn becomes an earlier one: its Worked row, open.
        const next = new Conversation(0, 'next');
        next.prompt('Thanks');
        expect(words(layout([...c.items, ...next.items], { folds: new Map([[earlierFoldKey(turn), true]]) })).slice(0, 3)).toEqual(['you: Go', 'fold worked open: 5', 'row: Read file1.js']);
        // A tap since writes the turn's own key, which decides.
        const closed = layout(c.items, { folds: new Map([[earlierFoldKey(turn), true], [workedFoldKey(turn), false]]) });
        expect(words(closed)).toEqual(words(layout(c.items)));
    });

    it('has no earlier fold with three tools or fewer', () => {
        const c = new Conversation();
        turnWithTools(c, 'Go', 3, false);
        expect(words(layout(c.items))).toEqual(['you: Go', 'row: Read file1.js', 'row: Read file2.js', 'row: Read file3.js']);
    });

    it('ends a finished newest turn with its summary, a quiet line and not a fold, then its files', () => {
        const scene = claudeChatScene();
        const turn = scene.items.find((item) => item.kind === 'prompt' && item.text.startsWith('grazingDays'))?.turn ?? '';
        const rows = layout(scene.items);
        expect(words(rows).slice(-9)).toEqual([
            'you: grazingDays should round down to whole days and stop at the residual. Fix it and run the tests.',
            'fold earlier: 2',
            'row: Edited grazing.test.js',
            'thinking',
            'row: Edited grazing.js [open]',
            'row: Ran node --test test/grazing.test.js',
            'text: Fixed. `grazingDays`',
            'duration: 5 steps',
            'files: src/grazing.js, test/grazing.test.js'
        ]);
        // The summary keeps the turn's key and says the turn's step count; "N earlier steps" is the
        // newest turn's only fold, open or closed.
        expect(rows.at(-2)).toMatchObject({ kind: 'duration', key: workedFoldKey(turn), steps: 5 });
        for (const folds of [NONE, new Map([[workedFoldKey(turn), true]])]) {
            const newest = layout(scene.items, { folds }).filter((row) => row.kind === 'fold' && row.fold === workedFoldKey(turn));
            expect(newest.map((row) => (row.kind === 'fold' ? row.variant : ''))).toEqual(['earlier']);
        }
    });

    it('opens the newest Edit or Write of the newest turn, and no other (C3)', () => {
        const rows = layout(claudeChatScene().items);
        const open = rows.filter((row) => row.kind === 'tool' && row.defaultOpen).map((row) => (row.kind === 'tool' ? row.item.summary : ''));
        expect(open).toEqual(['Edited grazing.js']);
        // The earlier turn's diffs are folded and closed.
        const earlier = layout(claudeChatScene().items, { folds: new Map([[workedFoldKey('claude-turn-1'), true]]) });
        expect(earlier.filter((row) => row.kind === 'tool' && row.item.summary === 'Edited map.js').map((row) => (row.kind === 'tool' ? row.defaultOpen : true))).toEqual([false]);
    });

    it('opened by "N earlier steps", draws the hidden steps right under it, and the summary stays at the end', () => {
        const scene = claudeChatScene();
        const turn = scene.items.find((item) => item.kind === 'prompt' && item.text.startsWith('grazingDays'))?.turn ?? '';
        const closed = words(layout(scene.items));
        const rows = words(layout(scene.items, { folds: new Map([[workedFoldKey(turn), true]]) }));
        const start = rows.indexOf('you: grazingDays should round down to whole days and stop at the residual. Fix it and run the tests.');
        expect(rows.slice(start)).toEqual([
            'you: grazingDays should round down to whole days and stop at the residual. Fix it and run the tests.',
            'fold earlier open: 2',
            'row: Read grazing.js',
            'row: Searched for "feedOnOffer"',
            'row: Edited grazing.test.js',
            'thinking',
            'row: Edited grazing.js [open]',
            'row: Ran node --test test/grazing.test.js',
            'text: Fixed. `grazingDays`',
            'duration: 5 steps',
            'files: src/grazing.js, test/grazing.test.js'
        ]);
        // The summary is second from the end, open or closed, and the same line.
        expect(closed.at(-2)).toBe('duration: 5 steps');
        expect(rows.at(-2)).toBe('duration: 5 steps');
    });

    it('"N earlier steps" is its only fold: it opens and closes every hidden step, each drawn once, and the summary never changes', () => {
        const c = new Conversation();
        c.prompt('Go');
        c.thinking(2_000, 'Plan the reads.');
        for (let index = 1; index <= 6; index += 1) {
            c.tool({ tool: 'read', name: 'Read', summary: `Read file${String(index)}.js`, file: fileRef(`src/file${String(index)}.js`) });
            if (index === 2) c.text('Two read.', '<p>Two read.</p>');
        }
        c.text('All read.', '<p>All read.</p>');
        c.end(60_000, 6);
        const turn = c.items[0]?.turn ?? '';
        const drawn = (rows: readonly ChatRow[]): string[] =>
            rows.flatMap((row) => (row.kind === 'prompt' || row.kind === 'text' || row.kind === 'thinking' || row.kind === 'tool' ? [row.item.id] : []));
        const handles = (rows: readonly ChatRow[]): string[] => rows.flatMap((row) => (row.kind === 'fold' ? [`${row.variant}:${row.fold}:${String(row.open)}`] : []));
        const every = c.items.filter((item) => item.kind !== 'turn-end').map((item) => item.id);
        const open = layout(c.items, { folds: new Map([[workedFoldKey(turn), true]]) });
        expect(drawn(open)).toEqual(every);
        // One handle, under the turn's key, open.
        expect(handles(open)).toEqual([`earlier:${workedFoldKey(turn)}:true`]);
        const keys = open.map((row) => row.key);
        expect(new Set(keys).size).toBe(keys.length);
        // Closed, the same turn hides the first three reads, the thinking and the text between.
        const closed = layout(c.items, { folds: new Map([[workedFoldKey(turn), false]]) });
        expect(words(closed)).toEqual(['you: Go', 'fold earlier: 3', 'row: Read file4.js', 'row: Read file5.js', 'row: Read file6.js', 'text: All read.', 'duration: 6 steps']);
        expect(handles(closed)).toEqual([`earlier:${workedFoldKey(turn)}:false`]);
        // The summary is the same row, prop for prop, either way.
        expect(open.at(-1)).toStrictEqual(closed.at(-1));
    });

    it('ends a finished turn with nothing hidden in the quiet line, not a fold, with its step count when it has steps (no "0 steps")', () => {
        // Nothing at all: a question and its answer.
        const qa = new Conversation();
        qa.prompt('Round the grazing days down');
        qa.text('Rounded down: 3.7 days is now 3.', '<p>Rounded down: 3.7 days is now 3.</p>');
        qa.end(6_000, 0);
        expect(words(layout(qa.items))).toEqual(['you: Round the grazing days down', 'text: Rounded down: 3.7 da', 'duration']);
        // Thinking and no tools: what the brief turn shows is all there is.
        const thought = new Conversation();
        thought.prompt('Why 41?');
        thought.thinking(3_000, 'River is 18 ha.');
        thought.text('It is 18 ha.', '<p>It is 18 ha.</p>');
        thought.end(6_000, 0);
        expect(words(layout(thought.items))).toEqual(['you: Why 41?', 'thinking', 'text: It is 18 ha.', 'duration']);
        // Three tools: all three are rows already. Opening is not on offer, whatever was restored.
        const three = new Conversation();
        turnWithTools(three, 'Go', 3, true);
        const turn = three.items[0]?.turn ?? '';
        for (const folds of [NONE, new Map([[workedFoldKey(turn), true]])]) {
            const rows = layout(three.items, { folds });
            expect(words(rows)).toEqual(['you: Go', 'row: Read file1.js', 'row: Read file2.js', 'row: Read file3.js', 'text: Reply to Go', 'duration: 3 steps']);
            expect(rows.at(-1)?.key).toBe(workedFoldKey(turn));
            expect(rows.some((row) => row.kind === 'fold')).toBe(false);
        }
    });
});

describe("a step looks the same whether a fold is open or not (the owner's report, 2026-12-05)", () => {
    /** Every fold handle the closed layout draws: its row's key and the key a tap on it writes. */
    function handles(rows: readonly ChatRow[]): { readonly key: string; readonly fold: string }[] {
        return rows.flatMap((row) => (row.kind === 'fold' ? [{ key: row.key, fold: row.fold }] : []));
    }

    const scenes: readonly (readonly [string, () => ChatScene])[] = [
        ['read-turn', readTurnScene],
        ['read-turn-then', readTurnThenScene],
        ['01-claude-chat', claudeChatScene],
        ['04-file-cards', fileCardsScene],
        ['06-permission-tray', permissionScene],
        ['08-codex-chat', codexChatScene],
        ['parts', partsScene]
    ];
    for (const [name, make] of scenes) {
        it(`${name}: opening and closing any handle never changes a row already drawn, nor where it is among them`, () => {
            const scene = make();
            const at = (folds: ReadonlyMap<string, boolean>) => layout(scene.items, { pending: scene.pending, running: scene.running, folds });
            const closed = at(NONE);
            const found = handles(closed);
            expect(found.length).toBeGreaterThan(0);
            for (const handle of found) {
                const opened = at(new Map([[handle.fold, true]]));
                const byKey = new Map(opened.map((row) => [row.key, row]));
                // Every row that was drawn still is, in the same order among them.
                expect(opened.map((row) => row.key).filter((key) => closed.some((row) => row.key === key))).toEqual(closed.map((row) => row.key));
                for (const row of closed) {
                    const now = byKey.get(row.key);
                    if (row.kind === 'fold' && now?.kind === 'fold') {
                        // A handle says it is open; it stays the same handle on the same fold.
                        expect({ variant: now.variant, fold: now.fold, open: now.open }).toEqual({ variant: row.variant, fold: row.fold, open: row.fold === handle.fold ? true : row.open });
                        continue;
                    }
                    // A step, a reply, a prompt, the files: the same row, prop for prop (no `style`).
                    expect(now).toStrictEqual(row);
                }
                // Something opened, and closing again is exactly where it started.
                expect(opened.length).toBeGreaterThan(closed.length);
                expect(at(new Map([[handle.fold, false]]))).toStrictEqual(closed);
            }
        });
    }

    it('read-turn: "N earlier steps" opens the four steps above the three that showed, and the summary stays a line', () => {
        const scene = readTurnScene();
        const turn = scene.items[0]?.turn ?? '';
        expect(words(layout(scene.items))).toEqual([
            'you: What is paddock-planner for? Two lines, and only read.',
            'fold earlier: 4',
            'row: Read grazing.test.js',
            'row: Read seed.sh',
            'row: Read backup.sh',
            'thinking',
            'text: paddock-planner work',
            'duration: 7 steps'
        ]);
        const opened = layout(scene.items, { folds: new Map([[workedFoldKey(turn), true]]) });
        expect(words(opened)).toEqual([
            'you: What is paddock-planner for? Two lines, and only read.',
            'fold earlier open: 4',
            'row: List tracked files in the repo',
            'row: Read README.md',
            'row: Read package.json',
            'row: Read grazing.js',
            'row: Read grazing.test.js',
            'row: Read seed.sh',
            'row: Read backup.sh',
            'thinking',
            'text: paddock-planner work',
            'duration: 7 steps'
        ]);
        expect(opened.filter((row) => row.kind === 'tool').every((row) => !('style' in row))).toBe(true);
    });

    it('read-turn-then: once a turn follows it, its Worked row under the prompt is the toggle, unchanged, and the newest turn ends in its summary', () => {
        const scene = readTurnThenScene();
        const turn = scene.items[0]?.turn ?? '';
        const rows = layout(scene.items);
        expect(words(rows)).toEqual([
            'you: What is paddock-planner for? Two lines, and only read.',
            'fold worked: 7',
            'text: paddock-planner work',
            'you: Which script runs every night?',
            'row: Read backup.sh',
            'text: scripts/backup.sh, a',
            'duration: 1 step'
        ]);
        expect(rows[1]).toMatchObject({ kind: 'fold', key: workedFoldKey(turn), fold: workedFoldKey(turn), variant: 'worked', open: false });
        // Opened, every step follows it, directly below it.
        expect(words(layout(scene.items, { folds: new Map([[workedFoldKey(turn), true]]) })).slice(0, 4)).toEqual([
            'you: What is paddock-planner for? Two lines, and only read.',
            'fold worked open: 7',
            'row: List tracked files in the repo',
            'row: Read README.md'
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
