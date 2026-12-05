import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@kelpi/core/transcript';

import { ChatList } from './ChatList';
import { claudeChatScene, codexChatScene, Conversation, fileCardsScene, longConversation, partsScene, permissionScene, readTurnScene, type ChatScene } from './fixtures';
import { earlierFoldKey, workedFoldKey } from './layout';

afterEach(cleanup);

function drawScene(scene: ChatScene, extra: Partial<Parameters<typeof ChatList>[0]> = {}) {
    return render(
        <div style={{ height: 852 }}>
            <ChatList
                items={scene.items}
                agent={scene.agent}
                pending={scene.pending}
                running={scene.running}
                workingSince={scene.workingSince}
                now={scene.now}
                {...(scene.initialOpen === undefined ? {} : { initialOpen: scene.initialOpen })}
                {...extra}
            />
        </div>
    );
}

function rowKinds(container: HTMLElement): string[] {
    return Array.from(container.querySelectorAll<HTMLElement>('[data-row-key]')).map((row) => row.dataset['rowKind'] ?? '');
}

/** What an element shows on screen: its text without what only a screen reader hears. */
function shownText(element: Element): string {
    const copy = element.cloneNode(true) as Element;
    for (const hidden of Array.from(copy.querySelectorAll('.sr-only'))) hidden.remove();
    return copy.textContent ?? '';
}

describe('ChatList: the parts in place', () => {
    it('draws a Claude chat: folds, rows, the newest diff open, the reply and the files', () => {
        const view = drawScene(claudeChatScene());
        const log = view.getByRole('log', { name: 'Chat with Claude' });
        expect(log.getAttribute('aria-live')).toBe('off');
        expect(rowKinds(view.container)).toEqual(['prompt', 'fold', 'text', 'files', 'prompt', 'fold', 'tool', 'thinking', 'tool', 'tool', 'text', 'duration', 'files']);
        // The newest diff is open, capped, with its lines' signs in words.
        const diffs = view.container.querySelectorAll('[data-chat-part="diff"]');
        expect(diffs).toHaveLength(1);
        expect(within(diffs[0] as HTMLElement).getAllByText('added:', { exact: false }).length).toBe(2);
        expect(within(diffs[0] as HTMLElement).getAllByText('removed:', { exact: false }).length).toBe(1);
        // The test run's fact.
        expect(view.getByRole('button', { name: /^Ran node --test test\/grazing\.test\.js, 4 passed\. Show the output\.$/ })).toBeTruthy();
    });

    it('opens and closes a Worked fold, keeping the state per fold', () => {
        const view = drawScene(claudeChatScene());
        const folds = view.getAllByRole('button', { name: /^Worked/ });
        const first = folds[0] as HTMLElement;
        expect(first.getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(first);
        const reopened = view.getAllByRole('button', { name: /^Worked 6m/ })[0] as HTMLElement;
        expect(reopened.getAttribute('aria-expanded')).toBe('true');
        // Opened, the turn's steps are the rows they are anywhere: a Read is a file row.
        expect(view.getByRole('button', { name: 'Read map.js, src/. Open the file.' })).toBeTruthy();
        expect(view.container.querySelectorAll('[data-chat-part="file-card"]')).toHaveLength(1);
        fireEvent.click(reopened);
        expect(view.queryByRole('button', { name: 'Read map.js, src/. Open the file.' })).toBeNull();
    });

    it('draws no fold for a turn with nothing in it: "Worked 6s" is a quiet line, not a button, and never "0 steps"', () => {
        const c = new Conversation();
        c.prompt('Mark the water troughs');
        c.text('Marked three troughs.', '<p>Marked three troughs.</p>');
        c.end(15_000, 0);
        c.prompt('Round the grazing days down');
        c.thinking(2_000, 'Floor, not round.');
        c.text('Rounded down: 3.7 days is now 3.', '<p>Rounded down: 3.7 days is now 3.</p>');
        c.end(6_000, 0);
        const view = render(<ChatList items={c.items} agent="claude" now={0} />);
        expect(view.container.querySelectorAll('[data-chat-part="fold"]')).toHaveLength(0);
        expect(view.queryByRole('button', { name: /Worked/ })).toBeNull();
        expect(view.container.textContent).not.toContain('0 steps');
        const lines = Array.from(view.container.querySelectorAll<HTMLElement>('[data-chat-part="duration"]'));
        expect(lines.map(shownText)).toEqual(['Worked 15s', 'Worked 6s']);
        expect(lines.map((line) => line.querySelector('.sr-only')?.textContent)).toEqual(['Worked 15 seconds', 'Worked 6 seconds']);
        expect(lines.every((line) => line.closest('button') === null)).toBe(true);
        expect(lines.map((line) => line.closest('[data-row-key]')?.getAttribute('data-row-kind'))).toEqual(['duration', 'duration']);
        // The newest turn's line is at its end, where its Worked fold would be.
        expect(rowKinds(view.container).slice(-4)).toEqual(['prompt', 'thinking', 'text', 'duration']);
    });

    it('ends the finished newest turn in its summary, a quiet line that is no control: "Worked 1m 52s · 5 steps", read as plain words', () => {
        const scene = claudeChatScene();
        const turn = scene.items.find((item) => item.kind === 'prompt' && item.text.startsWith('grazingDays'))?.turn ?? '';
        const view = drawScene(scene);
        const before = rowKinds(view.container);
        expect(before.slice(-2)).toEqual(['duration', 'files']);
        const summary = view.container.querySelector(`[data-row-key="${workedFoldKey(turn)}"]`) as HTMLElement;
        expect(summary.dataset['rowKind']).toBe('duration');
        // No chevron, not a button, no aria-expanded: drawn as the quiet "Worked 6s" line is.
        expect(summary.querySelector('button, [aria-expanded], svg')).toBeNull();
        expect(summary.querySelector('[data-chat-part="duration"]')?.tagName).toBe('P');
        expect(shownText(summary)).toBe('Worked 1m 52s · 5 steps');
        expect(summary.querySelector('.sr-only')?.textContent).toBe('Worked 1 minute 52 seconds, 5 steps');
        expect(view.queryByRole('button', { name: /^Worked 1m 52s/ })).toBeNull();
        // A tap on it opens nothing.
        fireEvent.click(summary.querySelector('[data-chat-part="duration"]') as HTMLElement);
        expect(rowKinds(view.container)).toEqual(before);
        expect(view.container.querySelector('[data-chat-part="fold"][data-variant="earlier"]')?.getAttribute('aria-expanded')).toBe('false');
    });

    it('opens the newest turn by "N earlier steps" in place: its hidden steps right under it, each drawn once, the summary unchanged at the end', () => {
        const scene = claudeChatScene();
        const turn = scene.items.find((item) => item.kind === 'prompt' && item.text.startsWith('grazingDays'))?.turn ?? '';
        const view = drawScene(scene);
        const before = rowKinds(view.container);
        const summary = view.container.querySelector(`[data-row-key="${workedFoldKey(turn)}"]`) as HTMLElement;
        const earlier = view.getByRole('button', { name: /^2 earlier steps/ });
        fireEvent.click(earlier);
        expect(earlier.getAttribute('aria-expanded')).toBe('true');
        expect(earlier.textContent).toBe('2 earlier steps');
        const keys = Array.from(view.container.querySelectorAll<HTMLElement>('[data-row-key]')).map((row) => row.dataset['rowKey']);
        expect(new Set(keys).size).toBe(keys.length);
        // What it held is the next rows down, and nothing else in the turn moved.
        const opened = keys.indexOf(earlierFoldKey(turn));
        expect(keys.slice(opened + 1, opened + 3)).toEqual(scene.items.filter((item) => item.turn === turn && item.kind === 'tool').slice(0, 2).map((item) => item.id));
        for (const name of ['Read grazing.js', 'Searched for', 'Edited grazing.test.js']) {
            expect(view.getAllByRole('button', { name: new RegExp(`^${name}`) })).toHaveLength(1);
        }
        expect(rowKinds(view.container).slice(-2)).toEqual(['duration', 'files']);
        expect(summary.isConnected).toBe(true);
        expect(shownText(summary)).toBe('Worked 1m 52s · 5 steps');
        fireEvent.click(earlier);
        expect(earlier.getAttribute('aria-expanded')).toBe('false');
        expect(rowKinds(view.container)).toEqual(before);
    });

    it('"N earlier steps" alone opens and closes the newest turn: the steps that showed keep their look, and the summary stays a line', () => {
        const scene = readTurnScene();
        const turn = scene.items[0]?.turn ?? '';
        const onOpenChange = vi.fn();
        const view = drawScene(scene, { onOpenChange });
        const folds = () => Array.from(view.container.querySelectorAll<HTMLElement>('[data-chat-part="fold"]'));
        const earlier = () => view.container.querySelector('[data-chat-part="fold"][data-variant="earlier"]') as HTMLElement;
        const summary = () => view.container.querySelector(`[data-row-key="${workedFoldKey(turn)}"]`) as HTMLElement;
        const reads = () => Array.from(view.container.querySelectorAll('[data-chat-part="tool"]')).length;
        /** Each step on screen: its key, its glyph and its words, as a person sees it. */
        const steps = () =>
            Array.from(view.container.querySelectorAll<HTMLElement>('[data-row-kind="tool"], [data-row-kind="thinking"]')).map((row) => ({
                key: row.dataset['rowKey'],
                glyph: row.querySelector('[data-glyph]')?.getAttribute('data-glyph'),
                text: row.textContent,
                card: row.querySelector('[data-chat-part="file-card"]') !== null
            }));
        const closed = steps();
        expect(reads()).toBe(3);
        expect(closed.filter((step) => step.glyph === 'code')).toHaveLength(3);
        // The turn's only fold, and its summary, which is not one.
        expect(folds()).toEqual([earlier()]);
        expect(earlier().textContent).toBe('4 earlier steps: list tracked files in the repo, read README.md, read package.json, read grazing.js');
        expect(shownText(summary())).toBe('Worked 18s · 7 steps');
        expect(summary().querySelector('[data-chat-part="duration"]')?.tagName).toBe('P');
        for (let round = 0; round < 2; round += 1) {
            fireEvent.click(earlier());
            expect(earlier().getAttribute('aria-expanded')).toBe('true');
            expect(earlier().textContent).toBe('4 earlier steps');
            expect(reads()).toBe(7);
            // Its state is the turn's.
            expect((onOpenChange.mock.calls.at(-1)?.[0] as ReadonlyMap<string, boolean>).get(workedFoldKey(turn))).toBe(true);
            // What showed before is drawn as it was: the same glyph and words, in the same order, no card.
            const opened = steps();
            expect(opened.filter((step) => closed.some((was) => was.key === step.key))).toEqual(closed);
            expect(opened.some((step) => step.card)).toBe(false);
            // The summary is the same line, still no control.
            expect(folds()).toEqual([earlier()]);
            expect(shownText(summary())).toBe('Worked 18s · 7 steps');
            fireEvent.click(earlier());
            expect(earlier().getAttribute('aria-expanded')).toBe('false');
            expect(steps()).toEqual(closed);
        }
    });

    it('reads a fold state kept under the old "earlier" key as its turn\'s one fold', () => {
        const scene = readTurnScene();
        const turn = scene.items[0]?.turn ?? '';
        const onOpenChange = vi.fn();
        const view = drawScene(scene, { initialOpen: new Map([[earlierFoldKey(turn), true]]), onOpenChange });
        const earlier = view.container.querySelector('[data-chat-part="fold"][data-variant="earlier"]') as HTMLElement;
        expect(earlier.getAttribute('aria-expanded')).toBe('true');
        expect(view.container.querySelectorAll('[data-chat-part="tool"]')).toHaveLength(7);
        fireEvent.click(earlier);
        expect(view.container.querySelectorAll('[data-chat-part="tool"]')).toHaveLength(3);
        expect((onOpenChange.mock.calls.at(-1)?.[0] as ReadonlyMap<string, boolean>).get(workedFoldKey(turn))).toBe(false);
    });

    it("Find opens a closed fold to bring a hidden step on screen: the newest turn's \"N earlier steps\", and an earlier turn's Worked", () => {
        const scene = readTurnScene();
        const readme = scene.items.find((item) => item.kind === 'tool' && item.summary === 'Read README.md') as ChatItem;
        const find = { query: 'README', match: { item: readme.id, part: 'summary' as const, occurrence: 0 }, seq: 1 };
        const view = drawScene(scene, { find });
        expect(view.container.querySelector(`[data-row-key="${readme.id}"]`)).not.toBeNull();
        // The newest turn's only fold opened; its summary is still the quiet line.
        expect(Array.from(view.container.querySelectorAll('[data-chat-part="fold"]')).map((fold) => [fold.getAttribute('data-variant'), fold.getAttribute('aria-expanded')])).toEqual([['earlier', 'true']]);
        expect(view.container.querySelectorAll('[data-chat-part="duration"]')).toHaveLength(1);
        cleanup();
        // An earlier turn: the same steps once a prompt follows them.
        const next = new Conversation(scene.now, 'next');
        next.prompt('Thanks');
        const later = render(<ChatList items={[...scene.items, ...next.items]} agent="claude" now={scene.now} find={find} />);
        expect(later.container.querySelector(`[data-row-key="${readme.id}"]`)).not.toBeNull();
        expect(later.container.querySelector('[data-chat-part="fold"][data-variant="worked"]')?.getAttribute('aria-expanded')).toBe('true');
    });

    it('opens a tool row to its output: the command, the head, the gap, the tail and Show all (C3)', () => {
        const onShowAll = vi.fn();
        const view = drawScene(partsScene(), { actions: { onShowAll } });
        const row = view.getByRole('button', { name: /^Ran node --test, 240 passed/ });
        // The parts scene opens it; its output is there.
        expect(row.getAttribute('aria-expanded')).toBe('true');
        const output = row.closest('[data-chat-part="tool"]')?.querySelector('[data-chat-part="output"]') as HTMLElement;
        expect(within(output).getByLabelText('Command').textContent).toContain('node --test');
        expect(within(output).getByLabelText('Output, first lines').textContent?.split('\n')).toHaveLength(12);
        expect(within(output).getByLabelText('Output, last lines').textContent?.split('\n')).toHaveLength(4);
        expect(within(output).getByText('224 more lines')).toBeTruthy();
        fireEvent.click(within(output).getByRole('button', { name: 'Show all 240 lines' }));
        expect(onShowAll).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Ran node --test' }), 'output');
        fireEvent.click(row);
        expect(row.closest('[data-chat-part="tool"]')?.querySelector('[data-chat-part="output"]')).toBeNull();
    });

    it('shows a failure\'s first error line without opening (C3)', () => {
        const view = drawScene(partsScene());
        const failed = view.container.querySelector('[data-chat-part="tool"][data-status="error"]') as HTMLElement;
        expect(failed.textContent).toContain('src/plan.js:44:9: error: Expected ";" but found "rows"');
        expect(within(failed).getByRole('button').getAttribute('aria-expanded')).toBe('false');
    });

    it('caps a long diff at 40 lines and shows all of it in place', () => {
        const view = drawScene(partsScene());
        const row = view.getByRole('button', { name: /^Edited feed-table\.js/ });
        const diff = row.closest('[data-chat-part="tool"]')?.querySelector('[data-chat-part="diff"]') as HTMLElement;
        expect(diff.querySelectorAll('[data-sign]')).toHaveLength(40);
        fireEvent.click(within(diff).getByRole('button', { name: 'Show all 212 lines' }));
        expect(diff.querySelectorAll('[data-sign]')).toHaveLength(212);
        expect(within(diff).queryByRole('button', { name: /Show all/ })).toBeNull();
    });

    it("draws an opened turn's file steps as rows that open the file, a new file as its card, and an Edit opening its diff", () => {
        const onOpenFile = vi.fn();
        const view = drawScene(fileCardsScene(), { actions: { onOpenFile } });
        // One card, the new file (not the open diff); every other file step is a row.
        const cards = Array.from(view.container.querySelectorAll<HTMLElement>('[data-chat-part="file-card"]'));
        expect(cards.map((card) => card.dataset['action'])).toEqual(['new']);
        expect(cards[0]?.textContent).toContain('docs/ · New · 42 lines');
        fireEvent.click(cards[0] as HTMLElement);
        expect(onOpenFile).toHaveBeenLastCalledWith(expect.objectContaining({ display: 'docs/rotation.md' }));
        // The table's Read: its kind's glyph, and a tap opens it.
        const read = view.getByRole('button', { name: 'Read paddocks.csv, data/. Open the file.' });
        expect(read.querySelector('[data-glyph]')?.getAttribute('data-glyph')).toBe('table');
        fireEvent.click(read);
        expect(onOpenFile).toHaveBeenLastCalledWith(expect.objectContaining({ display: 'data/paddocks.csv' }));
        // The Edit is the newest diff, open (C3); a tap closes it.
        const edit = view.getByRole('button', { name: /^Edited rotation\.js, 12 lines added, 4 removed\. Hide the diff\.$/ });
        expect(view.container.querySelectorAll('[data-chat-part="diff"]')).toHaveLength(1);
        fireEvent.click(edit);
        expect(view.container.querySelectorAll('[data-chat-part="diff"]')).toHaveLength(0);
        // The Files changed strip opens files too.
        const strip = view.getByRole('list', { name: 'Files changed' });
        fireEvent.click(within(strip).getByRole('button', { name: /^rotation\.js/ }));
        expect(onOpenFile).toHaveBeenLastCalledWith(expect.objectContaining({ display: 'src/rotation.js' }));
    });

    it('draws images lazily at their final size, with alt text, as buttons to the viewer', () => {
        const onOpenImage = vi.fn();
        const view = drawScene(codexChatScene(), { actions: { onOpenImage, imageSource: (image) => `https://assets.example/${image.ref}` } });
        const button = view.getByRole('button', { name: 'Open the image: Viewed by Codex, 1280 by 880' });
        const image = button.querySelector('img') as HTMLImageElement;
        expect(image.getAttribute('loading')).toBe('lazy');
        expect(image.getAttribute('decoding')).toBe('async');
        expect(image.alt).toBe('Viewed by Codex, 1280 by 880');
        expect(button.style.width).toBe('240px');
        expect(button.style.height).toBe('165px');
        fireEvent.click(button);
        expect(onOpenImage).toHaveBeenCalledWith(expect.objectContaining({ source: 'Viewed by Codex' }));
    });

    it('draws the working row with the running tool and Watch in Terminal', () => {
        const onWatchTerminal = vi.fn();
        const view = drawScene(codexChatScene(), { actions: { onWatchTerminal } });
        const working = view.container.querySelector('[data-chat-part="working"]') as HTMLElement;
        expect(working.dataset['mode']).toBe('tool');
        expect(working.textContent).toContain('Running npm run lint · 12s');
        fireEvent.click(within(working).getByRole('button', { name: 'Watch in Terminal' }));
        expect(onWatchTerminal).toHaveBeenCalledTimes(1);
    });

    it('draws the pending card last, in amber, with the diff the tray cannot show', () => {
        const view = drawScene(permissionScene());
        const kinds = rowKinds(view.container);
        expect(kinds.at(-1)).toBe('pending');
        const card = view.getByRole('region', { name: 'Waiting for you · Edit' });
        expect(card.querySelector('[data-chat-part="diff"]')).toBeTruthy();
        expect(card.textContent).toContain("Claude's proposed edit. Answer below.");
    });

    it('draws every kind of notice, bubble and status the parts scene holds', () => {
        const view = drawScene(partsScene());
        const notices = Array.from(view.container.querySelectorAll<HTMLElement>('[data-chat-part="notice"]')).map((notice) => notice.dataset['notice']);
        expect(notices).toEqual(['new-session', 'compacted', 'api-error', 'interrupted', 'away-summary', 'edited-by-you', 'background-task', 'info']);
        expect(view.container.querySelector('[data-chat-part="command"]')?.textContent).toContain('/compact');
        expect(view.container.querySelector('[data-queued="waiting"]')?.textContent).toContain('Queued · Claude reads it at its next step');
        expect(view.container.querySelector('[data-origin="shell"]')?.textContent).toContain('ls data');
        expect(view.container.querySelector('[data-chat-part="peer"]')?.textContent).toContain('Codex · web: plan export');
        const statuses = Array.from(view.container.querySelectorAll<HTMLElement>('[data-chat-part="tool"]')).map((tool) => tool.dataset['status']);
        expect(statuses).toEqual(expect.arrayContaining(['ok', 'error', 'denied', 'interrupted']));
        expect(view.getByRole('button', { name: /^Ran rm -rf data\/cache, You said no/ })).toBeTruthy();
        expect(view.getByRole('button', { name: /^Ran npm run seed, Stopped/ })).toBeTruthy();
        // The compaction summary was opened by the scene.
        expect(view.getByRole('button', { name: 'Hide summary' }).getAttribute('aria-expanded')).toBe('true');
        expect(view.container.textContent).toContain('We are building the paddock planner');
        // Thinking, opened, shows its text.
        expect(view.getByRole('button', { name: 'Thought for 12s' }).getAttribute('aria-expanded')).toBe('true');
        // A subagent row pushes its chat rather than opening.
        expect(view.getByRole('button', { name: /^Agent: Explore the rotation code, Explore · 41 steps · 2m\. Open the subagent's chat\.$/ }).getAttribute('aria-expanded')).toBeNull();
    });

    it('scales every part with the Chat text size (§5.6)', () => {
        const view = drawScene(claudeChatScene(), { textSize: 30 });
        const scroller = view.getByTestId('phone-chat-list');
        expect(scroller.style.getPropertyValue('--kelpi-chat-text')).toBe('30px');
    });
});

describe('ChatList: a long conversation (§5.7)', () => {
    it('mounts a bounded run of rows over 5,000 items, each a content-visibility row', () => {
        const items = longConversation(5_000);
        const start = performance.now();
        const view = render(<ChatList items={items} agent="claude" now={items.at(-1)?.at ?? 0} />);
        const took = performance.now() - start;
        const rows = view.container.querySelectorAll<HTMLElement>('[data-row-key]');
        expect(rows.length).toBe(200);
        expect(rows[0]?.style.contentVisibility).toBe('auto');
        expect(rows[0]?.style.getPropertyValue('contain-intrinsic-size')).toMatch(/^auto \d+px$/);
        // jsdom is slow; this is a guard against a quadratic, not a benchmark.
        expect(took).toBeLessThan(3_000);
        expect(view.getByRole('button', { name: 'Show earlier' })).toBeTruthy();
    });

    it('pages back a page at a time and never mounts more than the cap', () => {
        const items = longConversation(5_000);
        const view = render(<ChatList items={items} agent="claude" now={0} mountLimits={{ initial: 50, page: 50, max: 120 }} />);
        expect(view.container.querySelectorAll('[data-row-key]')).toHaveLength(50);
        fireEvent.click(view.getByRole('button', { name: 'Show earlier' }));
        expect(view.container.querySelectorAll('[data-row-key]')).toHaveLength(100);
        fireEvent.click(view.getByRole('button', { name: 'Show earlier' }));
        expect(view.container.querySelectorAll('[data-row-key]')).toHaveLength(120);
        expect(view.getByRole('button', { name: 'Show newer' })).toBeTruthy();
    });

    it('keeps each row\'s DOM when items are appended and when a result replaces its call', () => {
        const c = new Conversation();
        c.prompt('Go');
        const call = c.tool({ tool: 'shell', name: 'Bash', summary: 'Running npm test', command: 'npm test', status: 'running', durationMs: null });
        c.tool({ tool: 'read', name: 'Read', summary: 'Read a.js' });
        const items: ChatItem[] = [...c.items];
        const view = render(<ChatList items={items} agent="claude" now={0} running />);
        const promptNode = view.container.querySelector(`[data-row-key="${items[0]?.id ?? ''}"]`);
        const callNode = view.container.querySelector(`[data-row-key="${call.id}"]`);
        expect(callNode).toBeTruthy();
        const done = { ...call, summary: 'Ran npm test', status: 'ok' as const, output: { head: '# pass 3', tail: null, lines: 1, exitCode: 0, more: false } };
        const more = new Conversation(0, 'more');
        more.turn(items[0]?.turn);
        more.text('All green.', '<p>All green.</p>');
        view.rerender(<ChatList items={[items[0] as ChatItem, done, items[2] as ChatItem, ...more.items]} agent="claude" now={0} running />);
        expect(view.container.querySelector(`[data-row-key="${items[0]?.id ?? ''}"]`)).toBe(promptNode);
        expect(view.container.querySelector(`[data-row-key="${call.id}"]`)).toBe(callNode);
        expect(callNode?.textContent).toContain('Ran npm test');
    });

    it('announces a turn ending, quietly, and nothing for the rows before it', () => {
        const c = new Conversation();
        c.prompt('Go');
        c.tool({ tool: 'read', name: 'Read', summary: 'Read a.js' });
        const view = render(<ChatList items={[...c.items]} agent="claude" now={0} running />);
        const status = view.getByTestId('phone-chat-announcer');
        expect(status.getAttribute('role')).toBe('status');
        expect(status.textContent).toBe('');
        c.tool({ tool: 'read', name: 'Read', summary: 'Read b.js' });
        view.rerender(<ChatList items={[...c.items]} agent="claude" now={0} running />);
        expect(status.textContent).toBe('');
        c.text('Added the label to each paddock.', '<p>Added the label to each paddock.</p>');
        c.end(30_000, 2);
        act(() => {
            view.rerender(<ChatList items={[...c.items]} agent="claude" now={0} />);
        });
        expect(status.textContent).toBe('Claude finished: Added the label to each paddock.');
    });
});
