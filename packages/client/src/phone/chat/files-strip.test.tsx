/**
 * The "Files changed" strip (the owner's "This is not ideal": a `git merge` through Bash filled a
 * finished turn with about 60 chips, nearly all "+0"). Its rules, in the layout and on screen:
 *
 *   - files an edit tool changed keep a chip each, with "new", their real lines, or nothing when
 *     the phone does not know them, never a "+0" it never had;
 *   - at most six of them, then "+N more", which opens the rest in place and becomes "Show fewer";
 *   - the files only commands changed are one quieter chip, last, "60 files changed by commands",
 *     whose tap opens a list of them in place, each a tap to open it in the viewer;
 *   - Find reads every file's name and opens what hides it; Copy all says the strip in words.
 *
 * Every path and word is invented (the paddock world of `fixtures.ts`).
 */

import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import type { ChatItem, CommandFileRef, TurnEndItem } from '@kelpi/core/transcript';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatList, type ChatListFind } from './ChatList';
import { findInChat, revealFor, searchableParts } from './find';
import { Conversation, createdDiff, diffOf, fileRef, mergedFiles, mergeScene, type ChatScene } from './fixtures';
import { commandFilesKey, FILES_STRIP_CAP, filesMoreKey, layoutChat, rowKeyForItem, workedFoldKey, type ChatRow } from './layout';
import { chatPlainText } from './plain-text';

afterEach(cleanup);

type FilesRow = Extract<ChatRow, { kind: 'files' }>;

function filesRows(items: readonly ChatItem[], folds: ReadonlyMap<string, boolean> = new Map()): FilesRow[] {
    return layoutChat({ items, pending: null, running: false, folds }).filter((row): row is FilesRow => row.kind === 'files');
}

function endOf(items: readonly ChatItem[]): TurnEndItem {
    return items.filter((item): item is TurnEndItem => item.kind === 'turn-end').at(-1) as TurnEndItem;
}

/** A finished turn that edited `count` files, each with a one-line diff. */
function editedTurn(count: number, extra: { readonly commands?: readonly CommandFileRef[]; readonly more?: number } = {}): ChatItem[] {
    const c = new Conversation();
    c.prompt('Tidy every paddock file');
    const files = Array.from({ length: count }, (_, index) => fileRef(`data/paddock${String(index + 1)}.json`));
    for (const file of files) c.tool({ tool: 'edit', name: 'Edit', summary: `Edited ${file.display}`, file, diff: diffOf(file.display, 1, 1, ['-a', '+b']) });
    c.text('Tidied.', '<p>Tidied.</p>');
    c.end(60_000, count, files, 'done', {
        ...(extra.commands === undefined ? {} : { commandFiles: extra.commands }),
        ...(extra.more === undefined ? {} : { commandFilesMore: extra.more })
    });
    return c.items;
}

function draw(scene: { readonly items: readonly ChatItem[] } & Partial<ChatScene>, extra: Partial<Parameters<typeof ChatList>[0]> = {}) {
    return render(
        <div style={{ height: 852 }}>
            <ChatList items={scene.items} agent="claude" pending={null} running={false} now={scene.now ?? 0} {...extra} />
        </div>
    );
}

function strip(container: HTMLElement): HTMLElement {
    return container.querySelector('[data-chat-part="files"]') as HTMLElement;
}

function chipTexts(container: HTMLElement): string[] {
    return Array.from(strip(container).querySelectorAll<HTMLElement>('[data-chat-part="file-chip"]')).map((chip) => (chip.textContent ?? '').trim());
}

describe('the strip in the layout', () => {
    it('keeps the three edits as chips with their real lines, and the merge\'s 60 files apart', () => {
        const [row] = filesRows(mergeScene().items);
        expect(row?.files.map((file) => [file.file.display, file.change, file.lines])).toEqual([
            ['PLAN.md', 'edit', { added: 14, removed: 0 }],
            ['src/grazing.js', 'edit', { added: 3, removed: 1 }],
            ['docs/rotation.md', 'create', { added: 3, removed: 0 }]
        ]);
        expect(row?.commands).toHaveLength(60);
        expect(row?.commandsMore).toBe(0);
        expect(row?.moreOpen).toBe(false);
        expect(row?.commandsOpen).toBe(false);
        // What the daemon read of a command's own hunks, and nothing where it had none.
        expect(row?.commands.slice(0, 3).map((file) => [file.change, file.lines])).toEqual([
            ['edit', { added: 2, removed: 1 }],
            ['create', { added: 2, removed: 0 }],
            ['edit', { added: 2, removed: 1 }]
        ]);
        expect(row?.commands[10]?.lines).toBeNull();
    });

    it('knows no lines for an edited file it holds no diff for, and does not count a failed or a read one', () => {
        const c = new Conversation();
        c.prompt('Go');
        // An Edit whose result carried no patch.
        c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited a.js', file: fileRef('src/a.js') });
        // A denied Edit's proposed diff, then the one that went through.
        c.tool({ tool: 'edit', name: 'Edit', summary: 'Edit b.js', status: 'denied', file: fileRef('src/b.js'), diff: diffOf('src/b.js', 1, 1, ['+x', '+y', '+z']) });
        c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited b.js', file: fileRef('src/b.js'), diff: diffOf('src/b.js', 1, 1, ['-x', '+y']) });
        c.tool({ tool: 'read', name: 'Read', summary: 'Read b.js', file: fileRef('src/b.js') });
        c.text('Done.', '<p>Done.</p>');
        // c.js: a file the turn-end names whose change this window does not hold (an older daemon's command-changed file).
        c.end(9_000, 4, [fileRef('src/a.js'), fileRef('src/b.js'), fileRef('src/c.js')]);
        const [row] = filesRows(c.items);
        expect(row?.files.map((file) => [file.file.display, file.lines])).toEqual([
            ['src/a.js', null],
            ['src/b.js', { added: 1, removed: 1 }],
            ['src/c.js', null]
        ]);
    });

    it('opens "+N more" and the commands list by their own keys, on the turn-end\'s id', () => {
        const items = editedTurn(9, { commands: mergedFiles(2) });
        const end = endOf(items);
        expect(filesRows(items)[0]).toMatchObject({ moreOpen: false, commandsOpen: false });
        expect(filesRows(items, new Map([[filesMoreKey(end.id), true]]))[0]).toMatchObject({ moreOpen: true, commandsOpen: false });
        expect(filesRows(items, new Map([[commandFilesKey(end.id), true]]))[0]).toMatchObject({ moreOpen: false, commandsOpen: true });
        // A strip with six or fewer has no "+N more" to open, whatever was kept.
        expect(filesRows(editedTurn(6), new Map([[filesMoreKey(endOf(editedTurn(6)).id), true]]))[0]?.moreOpen).toBe(false);
    });

    it('names the strip\'s row as the row that draws its turn-end, for Find', () => {
        const items = mergeScene().items;
        const rows = layoutChat({ items, pending: null, running: false, folds: new Map() });
        expect(rowKeyForItem(rows, endOf(items).id)).toBe(rows.find((row) => row.kind === 'files')?.key);
    });

    it('treats every file an older daemon sent as edited: no command chip, and no "+0" for what it cannot count', () => {
        // Before `commandFiles`, the merge's files were in filesChanged, with no tool item of their own.
        const c = new Conversation();
        c.prompt('Merge');
        c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran git merge', command: 'git merge rotation-2' });
        c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited PLAN.md', file: fileRef('PLAN.md'), diff: diffOf('PLAN.md', 1, 1, ['+a']) });
        c.end(9_000, 2, [...mergedFiles(20).map(({ change: _change, added: _added, removed: _removed, ...ref }) => ref), fileRef('PLAN.md')]);
        const [row] = filesRows(c.items);
        expect(row?.commands).toEqual([]);
        expect(row?.files).toHaveLength(21);
        expect(row?.files.filter((file) => file.lines !== null).map((file) => file.file.display)).toEqual(['PLAN.md']);
    });
});

describe('the strip on screen', () => {
    it('draws the merge as three chips and one quieter "60 files changed by commands", with no "+0" anywhere', () => {
        const view = draw(mergeScene());
        expect(chipTexts(view.container)).toEqual(['PLAN.md+14', 'grazing.js+3 −1', 'rotation.mdnew']);
        const commands = within(strip(view.container)).getByRole('button', { name: '60 files changed by commands' });
        expect(commands.getAttribute('aria-expanded')).toBe('false');
        expect(commands.dataset['chatPart']).toBe('files-commands');
        // The commands chip is last, and quieter: dashed, with no fill.
        const items = Array.from(strip(view.container).querySelectorAll('li'));
        expect(items.at(-1)?.contains(commands)).toBe(true);
        expect((commands.firstElementChild as HTMLElement).className).toContain('border-dashed');
        expect(strip(view.container).textContent).not.toContain('+0');
        expect(within(strip(view.container)).getByRole('button', { name: 'grazing.js, 3 lines added, 1 removed. Open the file.' })).toBeTruthy();
        expect(within(strip(view.container)).getByRole('button', { name: 'rotation.md, new. Open the file.' })).toBeTruthy();
    });

    it('draws no count for an edited file whose lines are unknown, and a real "+0" only for a diff that changed nothing', () => {
        const c = new Conversation();
        c.prompt('Go');
        c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited a.js', file: fileRef('src/a.js') });
        c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited b.js', file: fileRef('src/b.js'), diff: diffOf('src/b.js', 1, 1, [' same']) });
        c.text('Done.', '<p>Done.</p>');
        c.end(9_000, 2, [fileRef('src/a.js'), fileRef('src/b.js'), fileRef('src/c.js')]);
        const view = draw({ items: c.items });
        expect(chipTexts(view.container)).toEqual(['a.js', 'b.js+0', 'c.js']);
        expect(within(strip(view.container)).getByRole('button', { name: 'a.js. Open the file.' })).toBeTruthy();
    });

    it('shows six edited chips and "+3 more", which opens the rest in place, then "Show fewer" closes them', () => {
        const onOpenChange = vi.fn();
        const view = draw({ items: editedTurn(9, { commands: mergedFiles(4) }) }, { onOpenChange });
        expect(chipTexts(view.container)).toHaveLength(FILES_STRIP_CAP);
        const more = within(strip(view.container)).getByRole('button', { name: 'Show 3 more files' });
        expect(more.textContent).toBe('+3 more');
        expect(more.getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(more);
        expect(chipTexts(view.container)).toHaveLength(9);
        const fewer = within(strip(view.container)).getByRole('button', { name: 'Show fewer files' });
        expect(fewer.textContent).toBe('Show fewer');
        expect(fewer.getAttribute('aria-expanded')).toBe('true');
        // The commands chip stays last, after "Show fewer".
        const buttons = within(strip(view.container)).getAllByRole('button');
        expect(buttons.at(-2)).toBe(fewer);
        expect(buttons.at(-1)?.textContent).toBe('4 files changed by commands');
        fireEvent.click(fewer);
        expect(chipTexts(view.container)).toHaveLength(FILES_STRIP_CAP);
        expect(onOpenChange).toHaveBeenCalledTimes(2);
    });

    it('opens the commands list in place, each file a tap to the viewer, and closes it again', () => {
        const onOpenFile = vi.fn();
        const view = draw(mergeScene(), { actions: { onOpenFile } });
        const commands = within(strip(view.container)).getByRole('button', { name: '60 files changed by commands' });
        fireEvent.click(commands);
        expect(commands.getAttribute('aria-expanded')).toBe('true');
        const list = within(strip(view.container)).getByRole('list', { name: 'Files changed by commands' });
        expect(commands.getAttribute('aria-controls')).toBe(list.id);
        const entries = within(list).getAllByRole('button');
        expect(entries).toHaveLength(60);
        // Its name, its folder, and what is known of it: names repeat across folders, so the folder tells them apart.
        expect(entries[0]?.textContent).toBe('north.jssrc/paddocks/+2 −1');
        expect(entries[1]?.textContent).toBe('north.jssrc/mobs/new');
        expect(entries[9]?.textContent).toBe('river.mddocs/plans/');
        expect(entries[9]?.getAttribute('aria-label')).toBe('river.md in docs/plans/. Open the file.');
        expect(list.textContent).not.toContain('+0');
        fireEvent.click(entries[9] as HTMLElement);
        expect(onOpenFile).toHaveBeenCalledWith(expect.objectContaining({ path: '/Users/sam/paddock/docs/plans/river.md', display: 'docs/plans/river.md' }));
        // What the strip hands the viewer is a plain FileRef: what the commands did stays behind.
        expect(onOpenFile.mock.calls[0]?.[0]).not.toHaveProperty('change');
        fireEvent.click(commands);
        expect(within(strip(view.container)).queryByRole('list', { name: 'Files changed by commands' })).toBeNull();
    });

    it('says one file in the singular, and counts the files the commands did not name', () => {
        const one = draw({ items: editedTurn(1, { commands: mergedFiles(1) }) });
        expect(within(strip(one.container)).getByRole('button', { name: '1 file changed by commands' })).toBeTruthy();
        cleanup();
        const view = draw({ items: editedTurn(0, { commands: mergedFiles(2), more: 398 }) });
        const commands = within(strip(view.container)).getByRole('button', { name: '400 files changed by commands' });
        fireEvent.click(commands);
        const list = within(strip(view.container)).getByRole('list', { name: 'Files changed by commands' });
        expect(within(list).getAllByRole('button')).toHaveLength(2);
        expect(list.textContent).toContain('and 398 more, not listed');
    });

    it('draws the same strip under an opened Worked fold as under a closed one, and an Edit with no diff opens its file', () => {
        const scene = mergeScene();
        const c = new Conversation(0, 'nodiff');
        c.prompt('Touch it');
        c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited a.js', file: fileRef('src/a.js') });
        c.tool({ tool: 'write', name: 'Write', summary: 'Created b.md', file: fileRef('docs/b.md'), diff: createdDiff('docs/b.md', ['# B']) });
        c.text('Done.', '<p>Done.</p>');
        c.end(9_000, 2, [fileRef('src/a.js'), fileRef('docs/b.md')]);
        // A prompt after it makes it an earlier turn, folded under its prompt, opened here.
        c.prompt('Thanks');
        const turn = c.items[0]?.turn ?? '';
        const closedView = draw({ items: [...scene.items, ...c.items] });
        // A strip as drawn, less the ids React gives each mount.
        const shape = (strip: Element): string => strip.outerHTML.replace(/ (?:id|aria-labelledby|aria-controls)="[^"]*"/g, '');
        const closedStrips = Array.from(closedView.container.querySelectorAll('[data-chat-part="files"]')).map(shape);
        cleanup();
        const view = draw({ items: [...scene.items, ...c.items] }, { initialOpen: new Map([[workedFoldKey(turn), true]]) });
        // The Edit whose diff never came is a file row with no count; the new file is its card.
        const cards = Array.from(view.container.querySelectorAll<HTMLElement>('[data-chat-part="file-card"]'));
        expect(cards.map((card) => [card.dataset['action'], card.textContent])).toEqual([['new', 'b.mddocs/ · New · 1 lineOpen']]);
        expect(view.getByRole('button', { name: 'Edited a.js. Open the file.' }).textContent).toBe('Edited a.js');
        const strips = view.container.querySelectorAll('[data-chat-part="files"]');
        // The merge (an earlier turn now, folded): its strip has the same three chips and the commands chip.
        expect(Array.from(strips[0]?.querySelectorAll('[data-chat-part="file-chip"]') ?? []).map((chip) => chip.textContent)).toEqual(['PLAN.md+14', 'grazing.js+3 −1', 'rotation.mdnew']);
        expect(strips[0]?.querySelector('[data-chat-part="files-commands"]')?.textContent).toBe('60 files changed by commands');
        // The opened turn's strip is the closed one's (headed for a screen reader only), and its unknown file has no count.
        expect(Array.from(strips).map(shape)).toEqual(closedStrips);
        expect(strips[1]?.querySelector('h3')?.className).toBe('sr-only');
        expect(Array.from(strips[1]?.querySelectorAll('[data-chat-part="file-chip"]') ?? []).map((chip) => chip.textContent)).toEqual(['a.js', 'b.mdnew']);
    });
});

describe('Find and Copy all read the strip by its rules', () => {
    it('Find reads the shown names, the ones behind "+N more" and the commands\' files, each a part that says what to open', () => {
        const items = editedTurn(8, { commands: mergedFiles(3) });
        const end = endOf(items);
        expect(searchableParts(end).map((part) => [part.part, part.text.split('\n').length])).toEqual([
            ['files', 6],
            ['files-more', 2],
            ['command-files', 3]
        ]);
        expect(findInChat(items, 'paddock8.json').filter((match) => match.item === end.id)).toEqual([{ item: end.id, part: 'files-more', occurrence: 0 }]);
        expect(findInChat(items, 'src/mobs').filter((match) => match.item === end.id)).toEqual([{ item: end.id, part: 'command-files', occurrence: 0 }]);
        expect(revealFor('files')).toBe('none');
        expect(revealFor('files-more')).toBe('files-more');
        expect(revealFor('command-files')).toBe('command-files');
        // A turn that changed nothing gives Find nothing to read.
        const quiet = new Conversation();
        quiet.prompt('Hi');
        expect(searchableParts(quiet.end(1_000, 0))).toEqual([]);
    });

    it('Find opens the commands list for a match in it, and "+N more" for one behind it, and rings the strip', () => {
        const items = editedTurn(8, { commands: mergedFiles(3) });
        const end = endOf(items);
        const onOpenChange = vi.fn();
        const find = (seq: number, part: 'files-more' | 'command-files'): ChatListFind => ({ query: 'x', match: { item: end.id, part, occurrence: 0 }, seq });
        const view = draw({ items }, { onOpenChange, find: find(1, 'command-files') });
        expect(within(strip(view.container)).getByRole('list', { name: 'Files changed by commands' })).toBeTruthy();
        expect(view.container.querySelector('[data-find-current="true"]')?.getAttribute('data-row-kind')).toBe('files');
        expect(chipTexts(view.container)).toHaveLength(FILES_STRIP_CAP);
        act(() => {
            view.rerender(
                <div style={{ height: 852 }}>
                    <ChatList items={items} agent="claude" pending={null} running={false} now={0} onOpenChange={onOpenChange} find={find(2, 'files-more')} />
                </div>
            );
        });
        expect(chipTexts(view.container)).toHaveLength(8);
        const opened = onOpenChange.mock.calls.at(-1)?.[0] as ReadonlyMap<string, boolean>;
        expect(opened.get(filesMoreKey(end.id))).toBe(true);
        expect(opened.get(commandFilesKey(end.id))).toBe(true);
    });

    it('Copy all ends a turn with its files as the strip says them: each edit as known, the commands as their count', () => {
        const text = chatPlainText(mergeScene().items, 'claude');
        expect(text).toContain('Claude: Merged rotation-2, wrote the rotation doc and rounded grazing days down. All 42 tests pass.\n\nFiles changed: PLAN.md (+14), grazing.js (+3 −1), rotation.md (new), and 60 files changed by commands');
        expect(text).not.toContain('north.js');
        expect(text).not.toContain('+0');
        // Only commands; only edits, one of them unknown; and a turn with none says nothing.
        expect(chatPlainText(editedTurn(0, { commands: mergedFiles(1) }), 'claude')).toContain('Files changed: 1 file changed by commands');
        const c = new Conversation();
        c.prompt('Go');
        c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited a.js', file: fileRef('src/a.js') });
        c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited b.js', file: fileRef('src/b.js'), diff: diffOf('src/b.js', 1, 1, ['-x']) });
        c.end(9_000, 2, [fileRef('src/a.js'), fileRef('src/b.js')]);
        c.prompt('Thanks');
        c.end(1_000, 0);
        expect(chatPlainText(c.items, 'claude')).toBe(['You: Go', '· Edited a.js\n· Edited b.js', 'Files changed: a.js, b.js (−1)', 'You: Thanks'].join('\n\n'));
    });
});
