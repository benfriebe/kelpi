/**
 * Invented conversations for the chat's tests and lab, in the "paddock" world of the mockups (a
 * grazing planner: paddocks, mobs, residuals, rotation plans).
 *
 * Every word, path, command, number and image here is made up. None of it is, or is derived
 * from, a real transcript (CHAT-VIEW.md, appendix A: the survey read structure only). The agent
 * texts carry HTML in the shape the daemon's renderer emits (content-panes.md §3.3, raw HTML
 * escaped), written by hand, as `chrome/UpdateSheet.test.tsx` writes its release notes.
 *
 * The scenes follow the mockups (`phase2/prototype/0N-*.html`) so the lab can be laid beside
 * them, but they obey the layout's rules rather than the mockups' pixel arrangement: where a
 * mockup drew two visible rows under "2 earlier steps", the rule (§2.3: the last three tool
 * rows) draws three, and the scene is built so that reads naturally.
 */

import type { AgentTextItem, ChatItem, CommandFileRef, Diff, FileRef, ImageRef, NoticeItem, OutputPreview, PeerItem, PromptItem, ThinkingItem, ToolItem, TurnEndItem } from '@kelpi/core/transcript';

/** 2026-12-08 09:00 UTC: the scenes' morning. */
export const FIXTURE_EPOCH = Date.UTC(2026, 11, 8, 9, 0, 0);

const ROOT = '/Users/sam/paddock';

export function fileRef(display: string, extra: Partial<FileRef> = {}): FileRef {
    const viewer: FileRef['viewer'] = /\.md$/.test(display) ? 'markdown' : /\.(png|jpe?g|gif|webp)$/.test(display) ? 'image' : /\.(csv|tsv)$/.test(display) ? 'csv' : 'text';
    return { path: `${ROOT}/${display}`, display, viewer, ...extra };
}

export function image(ref: string, source: string, width: number | null, height: number | null, mediaType: ImageRef['mediaType'] = 'image/png'): ImageRef {
    return { ref, mediaType, bytes: 180_000, width, height, source };
}

/**
 * A small builder: items get ids in order and times that move forward, so a scene reads as a
 * conversation without each item spelling out its plumbing.
 */
export class Conversation {
    readonly items: ChatItem[] = [];
    private time: number;
    private count = 0;
    private turnID: string;

    constructor(start: number = FIXTURE_EPOCH, readonly prefix = 'c') {
        this.time = start;
        this.turnID = `${prefix}-turn-0`;
    }

    get now(): number {
        return this.time;
    }

    private id(): string {
        this.count += 1;
        return `${this.prefix}-${String(this.count)}`;
    }

    advance(ms: number): this {
        this.time += ms;
        return this;
    }

    turn(name?: string): this {
        this.turnID = name ?? `${this.prefix}-turn-${String(this.count + 1)}`;
        return this;
    }

    private base(): { id: string; turn: string; at: number } {
        this.time += 2_000;
        return { id: this.id(), turn: this.turnID, at: this.time };
    }

    prompt(text: string, extra: Partial<Omit<PromptItem, 'kind'>> = {}): PromptItem {
        if (extra.origin === undefined || extra.origin === 'typed') this.turn();
        const item: PromptItem = { ...this.base(), kind: 'prompt', text, images: [], origin: 'typed', ...extra };
        this.items.push(item);
        return item;
    }

    text(markdown: string, html: string): AgentTextItem {
        const item: AgentTextItem = { ...this.base(), kind: 'agent-text', markdown, html };
        this.items.push(item);
        return item;
    }

    thinking(durationMs: number | null, text: string | null = null): ThinkingItem {
        const item: ThinkingItem = { ...this.base(), kind: 'thinking', durationMs, text };
        this.items.push(item);
        return item;
    }

    tool(tool: Omit<ToolItem, 'kind' | 'id' | 'turn' | 'at' | 'images' | 'durationMs' | 'status'> & Partial<Pick<ToolItem, 'images' | 'durationMs' | 'status' | 'id'>>): ToolItem {
        const base = this.base();
        const item: ToolItem = { kind: 'tool', status: 'ok', durationMs: 1_200, images: [], ...base, ...tool };
        this.time += item.durationMs ?? 0;
        this.items.push(item);
        return item;
    }

    end(
        durationMs: number,
        steps: number,
        filesChanged: readonly FileRef[] = [],
        outcome: TurnEndItem['outcome'] = 'done',
        commands: Pick<TurnEndItem, 'commandFiles' | 'commandFilesMore'> = {}
    ): TurnEndItem {
        const item: TurnEndItem = { ...this.base(), kind: 'turn-end', durationMs, steps, filesChanged, outcome, ...commands };
        this.items.push(item);
        return item;
    }

    notice(notice: NoticeItem['notice'], text: string, detail?: string): NoticeItem {
        const item: NoticeItem = { ...this.base(), kind: 'notice', notice, text, ...(detail === undefined ? {} : { detail }) };
        this.items.push(item);
        return item;
    }

    peer(from: string, text: string): PeerItem {
        const item: PeerItem = { ...this.base(), kind: 'peer', from, text };
        this.items.push(item);
        return item;
    }
}

/** A diff for one hunk, with its counts read off the lines. */
export function diffOf(display: string, oldStart: number, newStart: number, lines: readonly string[], change: Diff['change'] = 'edit'): Diff {
    return {
        path: `${ROOT}/${display}`,
        change,
        added: lines.filter((line) => line.startsWith('+')).length,
        removed: lines.filter((line) => line.startsWith('-')).length,
        hunks: [{ oldStart, newStart, lines }],
        more: false
    };
}

/** A new file's diff: every line added. */
export function createdDiff(display: string, content: readonly string[]): Diff {
    return diffOf(display, 0, 1, content.map((line) => `+${line}`), 'create');
}

function output(head: string, extra: { tail?: string | null; lines?: number; exitCode?: number | null; more?: boolean } = {}): OutputPreview {
    const headLines = head === '' ? 0 : head.split('\n').length;
    return { head, tail: extra.tail ?? null, lines: extra.lines ?? headLines, exitCode: extra.exitCode ?? null, more: extra.more ?? false };
}

export interface ChatScene {
    readonly name: string;
    readonly title: string;
    readonly agent: 'claude' | 'codex';
    readonly status: 'finished' | 'working' | 'needs';
    readonly items: readonly ChatItem[];
    readonly pending: string | null;
    readonly running: boolean;
    readonly workingSince: number | null;
    readonly now: number;
    readonly initialOpen?: ReadonlyMap<string, boolean>;
    /** T8: the subagents' own chats, by thread, for a scene whose Agent rows open one. */
    readonly threads?: Readonly<Record<string, readonly ChatItem[]>>;
}

// ── 01: a Claude chat ────────────────────────────────────────────────────────────────────

export function claudeChatScene(): ChatScene {
    const c = new Conversation(FIXTURE_EPOCH, 'claude');
    c.prompt("Draw each paddock's grazing days on the map as a label");
    c.tool({ tool: 'read', name: 'Read', summary: 'Read map.js', file: fileRef('src/map.js') });
    c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited map.js', file: fileRef('src/map.js'), diff: diffOf('src/map.js', 30, 30, [' function drawPaddock(ctx, p) {', '   ctx.fill(p.shape);', '+  drawLabel(ctx, p, `${p.name} · ${grazingDays(p)} d`);', ' }']) });
    c.tool({ tool: 'write', name: 'Write', summary: 'Created labels.css', file: fileRef('src/labels.css'), diff: createdDiff('src/labels.css', ['.label {', '  font: 600 10.5px system-ui;', '  padding: 1px 6px;', '}']) });
    c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran npm test', command: 'npm test', durationMs: 4_100, output: output('# pass 9\n# fail 0', { exitCode: 0 }) });
    c.text("Done. Each paddock on the map shows its grazing days as a label.", "<p>Done. Each paddock on the map shows its grazing days as a label.</p>\n");
    c.end(360_000, 9, [fileRef('src/map.js'), fileRef('src/labels.css')]);

    c.advance(600_000);
    c.prompt('grazingDays should round down to whole days and stop at the residual. Fix it and run the tests.');
    c.tool({ tool: 'read', name: 'Read', summary: 'Read grazing.js', file: fileRef('src/grazing.js') });
    c.tool({ tool: 'search', name: 'Grep', summary: 'Searched for "feedOnOffer"', output: output('src/grazing.js\nsrc/plan.js') });
    c.tool({
        tool: 'edit',
        name: 'Edit',
        summary: 'Edited grazing.test.js',
        file: fileRef('test/grazing.test.js'),
        diff: diffOf('test/grazing.test.js', 40, 40, [' ', "+test('stops at the residual', () => {", "+  const gate = paddock({ cover: 1500, residual: 1500 });", '+  assert.equal(grazingDays(gate, mobA), 0);', '+});', '+', ' '])
    });
    c.thinking(4_000, 'The residual is kg DM per hectare, so it has to be scaled by the paddock area before it is taken off the feed on offer.');
    c.tool({
        tool: 'edit',
        name: 'Edit',
        summary: 'Edited grazing.js',
        file: fileRef('src/grazing.js'),
        diff: diffOf('src/grazing.js', 14, 14, [' export function grazingDays(p, mob) {', '-  const left = feed(p) - p.residual;', '+  const left = feed(p) - residual(p);', '+  if (left <= 0) return 0;', '   return Math.floor(left / demand(mob));'])
    });
    c.tool({
        tool: 'shell',
        name: 'Bash',
        summary: 'Ran node --test test/grazing.test.js',
        command: 'node --test test/grazing.test.js',
        durationMs: 1_900,
        output: output('✔ rounds down to whole days (0.8ms)\n✔ stops at the residual (0.2ms)\n✔ scales the residual by area (0.2ms)\n✔ handles an empty mob (0.1ms)\nℹ tests 4\nℹ suites 0\n# pass 4\n# fail 0', { exitCode: 0 })
    });
    c.text(
        'Fixed. `grazingDays` now takes the residual per hectare and returns **0** once a paddock is grazed down to it.\n\n- Rounds down with `Math.floor`\n- All 4 grazing tests pass',
        '<p>Fixed. <code>grazingDays</code> now takes the residual per hectare and returns <strong>0</strong> once a paddock is grazed down to it.</p>\n<ul>\n<li>Rounds down with <code>Math.floor</code></li>\n<li>All 4 grazing tests pass</li>\n</ul>\n'
    );
    c.end(112_000, 5, [fileRef('src/grazing.js'), fileRef('test/grazing.test.js')]);
    return { name: '01-claude-chat', title: 'Claude · Round grazing days down', agent: 'claude', status: 'finished', items: c.items, pending: null, running: false, workingSince: null, now: c.now + 30_000 };
}

// ── 02: images inline ────────────────────────────────────────────────────────────────────

export const IMAGE_REFS = {
    overlap: '1840.c1.i0',
    fixed: '22918.c0.i1',
    planPage: '40211.c0.i0',
    gateSketch: '51002.c1.i0',
    riverPhoto: '51002.c1.i1',
    unknownSize: '60114.c0.i0'
} as const;

export function imageInlineScene(): ChatScene {
    const c = new Conversation(FIXTURE_EPOCH, 'img');
    c.prompt('The labels overlap on the small paddocks. Can you fix that?', { images: [image(IMAGE_REFS.overlap, 'Pasted', 1170, 880)] });
    c.tool({ tool: 'read', name: 'Read', summary: 'Read map.js', file: fileRef('src/map.js') });
    c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran npm run dev', command: 'npm run dev', output: output('ready on http://localhost:5180') });
    c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited map.js', file: fileRef('src/map.js'), diff: diffOf('src/map.js', 52, 52, ['-  drawLabel(ctx, p, text);', '+  drawLabel(ctx, p, text, { inside: p.shape, minWidth: 40 });']) });
    c.tool({ tool: 'read', name: 'Read', summary: 'Read labels.css', file: fileRef('src/labels.css') });
    c.tool({
        tool: 'mcp',
        name: 'mcp__browser__screenshot',
        summary: 'Took a browser screenshot of localhost:5180',
        images: [image(IMAGE_REFS.fixed, 'Browser screenshot', 1280, 800)]
    });
    c.text(
        'Labels now sit inside their paddock and shrink when a paddock is under 40 px wide. The screenshot shows the north block after the change.',
        '<p>Labels now sit inside their paddock and shrink when a paddock is under 40 px wide. The screenshot shows the north block after the change.</p>\n'
    );
    c.end(160_000, 6, [fileRef('src/map.js')]);
    return { name: '02-image-inline', title: 'Claude · Fix overlapping labels', agent: 'claude', status: 'finished', items: c.items, pending: null, running: false, workingSince: null, now: c.now + 30_000 };
}

// ── 04: file cards ───────────────────────────────────────────────────────────────────────

export function fileCardsScene(): ChatScene {
    const c = new Conversation(FIXTURE_EPOCH, 'files');
    c.prompt("Write up next week's rotation plan as a doc, from paddocks.csv. Keep it short.");
    const csvRows = ['paddock,ha,cover,residual', 'North,12,2650,1500', 'Creek,9,2400,1500', 'Hill,6,1900,1500'];
    c.tool({ tool: 'read', name: 'Read', summary: 'Read paddocks.csv', file: fileRef('data/paddocks.csv'), output: output(csvRows.join('\n'), { tail: 'River,18,2800,1500', lines: 25 }) });
    c.tool({ tool: 'search', name: 'Grep', summary: 'Searched for "nextMove"', output: output('src/rotation.js\nsrc/plan.js') });
    // The new doc before the code's edit: the edit is the open diff (C3), and the doc its card (§5.2).
    const plan = ['# Rotation, week of 15 December', '', '| Paddock | Mob | In | Days |', '| --- | --- | --- | --- |', '| North | A | Mon | 12 |'];
    c.tool({ tool: 'write', name: 'Write', summary: 'Created rotation.md', file: fileRef('docs/rotation.md'), diff: { ...createdDiff('docs/rotation.md', plan), added: 42 } });
    c.tool({
        tool: 'edit',
        name: 'Edit',
        summary: 'Edited rotation.js',
        file: fileRef('src/rotation.js'),
        diff: {
            ...diffOf('src/rotation.js', 20, 20, [' export function nextMove(plan, day) {', '-  return plan.moves[day];', '+  const move = plan.moves[day];', '+  return move ?? restDay(plan, day);', ' }']),
            added: 12,
            removed: 4
        }
    });
    c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran npm test', command: 'npm test', durationMs: 6_200, output: output(' Test Files  4 passed (4)\n      Tests  12 passed (12)', { exitCode: 0 }) });
    c.text(
        'The plan is in **docs/rotation.md**: six paddocks, three mobs, and North comes back on the 19th. Gate rests all week because it is at the residual.',
        '<p>The plan is in <strong>docs/rotation.md</strong>: six paddocks, three mobs, and North comes back on the 19th. Gate rests all week because it is at the residual.</p>\n'
    );
    c.end(190_000, 6, [fileRef('docs/rotation.md'), fileRef('src/rotation.js')]);
    const turn = c.items[0]?.turn ?? '';
    return {
        name: '04-file-cards',
        title: 'Claude · Rotation plan doc',
        agent: 'claude',
        status: 'finished',
        items: c.items,
        pending: null,
        running: false,
        workingSince: null,
        now: c.now + 30_000,
        initialOpen: new Map([[`worked:${turn}`, true]])
    };
}

// ── A turn that only read (the owner's report of a fold that restyled its steps) ─────────

/**
 * A finished turn that listed the repo's files, read six of them (a doc, JSON, code, scripts),
 * thought, and answered: seven steps, so "4 earlier steps" holds the first four and the last three
 * Reads are rows. SYNTHETIC, shaped like the turn of the owner's report (2026-12-05, "tapping the
 * 'worked 15s' makes all the icons above the messages change"): its steps must look the same
 * whether a fold is open or not.
 */
export function readTurnScene(): ChatScene {
    const c = new Conversation(FIXTURE_EPOCH, 'reads');
    c.prompt('What is paddock-planner for? Two lines, and only read.');
    const tracked = ['README.md', 'package.json', 'src/grazing.js', 'test/grazing.test.js', 'scripts/seed.sh', 'scripts/backup.sh'];
    c.tool({ tool: 'shell', name: 'Bash', summary: 'List tracked files in the repo', command: 'git ls-files', durationMs: 300, output: output(tracked.join('\n'), { exitCode: 0 }) });
    for (const display of tracked) c.tool({ tool: 'read', name: 'Read', summary: `Read ${display.split('/').pop() ?? display}`, file: fileRef(display), durationMs: 200 });
    c.thinking(2_000, null);
    c.text(
        'paddock-planner works out how many days each mob can graze a paddock and plans the week of moves from that. It comes with a seed script for demo paddocks and a nightly backup script.',
        '<p>paddock-planner works out how many days each mob can graze a paddock and plans the week of moves from that. It comes with a seed script for demo paddocks and a nightly backup script.</p>\n'
    );
    c.end(18_000, 7);
    return { name: 'read-turn', title: 'Claude · What paddock-planner is for', agent: 'claude', status: 'finished', items: c.items, pending: null, running: false, workingSince: null, now: c.now + 30_000 };
}

/**
 * The same turn once a short one follows it: now an earlier turn, its Worked row sits under its
 * prompt and is the toggle that opens its steps right below it, while the newest turn (one Read,
 * so no "N earlier steps") ends in its summary, "Worked 5s · 1 step", a quiet line and no fold.
 * SYNTHETIC.
 */
export function readTurnThenScene(): ChatScene {
    const first = readTurnScene();
    const c = new Conversation(first.now, 'reads-then');
    c.prompt('Which script runs every night?');
    c.tool({ tool: 'read', name: 'Read', summary: 'Read backup.sh', file: fileRef('scripts/backup.sh'), durationMs: 200 });
    c.text('scripts/backup.sh, at 2 am: it copies the paddock data to the backup folder.', '<p>scripts/backup.sh, at 2 am: it copies the paddock data to the backup folder.</p>\n');
    c.end(5_000, 1);
    return { ...first, name: 'read-turn-then', items: [...first.items, ...c.items], now: c.now + 30_000 };
}

// ── 06: waiting on a permission ──────────────────────────────────────────────────────────

export function permissionScene(): ChatScene {
    const c = new Conversation(FIXTURE_EPOCH, 'perm');
    c.prompt('Why does River show 41 days?');
    c.tool({ tool: 'read', name: 'Read', summary: 'Read paddocks.csv', file: fileRef('data/paddocks.csv') });
    c.tool({ tool: 'read', name: 'Read', summary: 'Read grazing.js', file: fileRef('src/grazing.js') });
    c.text('River is 18 ha with only Mob B on it, so the feed lasts 41 days at its demand. Nothing is wrong with the maths.', '<p>River is 18 ha with only Mob B on it, so the feed lasts 41 days at its demand. Nothing is wrong with the maths.</p>\n');
    c.end(25_000, 2);
    c.advance(120_000);
    c.prompt("Cap grazingDays at 30 so one big paddock doesn't skew the plan");
    c.tool({ tool: 'read', name: 'Read', summary: 'Read grazing.js', file: fileRef('src/grazing.js') });
    c.text('One line in `grazingDays` does it.', '<p>One line in <code>grazingDays</code> does it.</p>\n');
    const edit = c.tool({
        tool: 'edit',
        name: 'Edit',
        summary: 'Editing grazing.js',
        status: 'pending-permission',
        durationMs: null,
        file: fileRef('src/grazing.js'),
        diff: diffOf('src/grazing.js', 16, 16, ['   if (left <= 0) return 0;', '-  return Math.floor(left / demand(mob));', '+  return Math.min(30, Math.floor(left / demand(mob)));'])
    });
    return { name: '06-permission-tray', title: 'Claude · Cap grazing at 30', agent: 'claude', status: 'needs', items: c.items, pending: edit.id, running: false, workingSince: null, now: c.now + 120_000 };
}

// ── 08: a Codex chat while it works ──────────────────────────────────────────────────────

export function codexChatScene(): ChatScene {
    const c = new Conversation(FIXTURE_EPOCH, 'codex');
    c.prompt('Add a CSV export of the rotation plan, with a button on the plan page');
    const since = c.now;
    c.tool({
        tool: 'search',
        name: 'exec',
        summary: 'Searched for "rotation"',
        output: output('src/plan.js:3:import { rotation } from "./rotation.js";\nsrc/plan.js:18:  const moves = rotation(plan);\nsrc/rotation.js:1:export function rotation(plan) {', { lines: 7 })
    });
    c.tool({ tool: 'read', name: 'exec', summary: 'Read plan.js, rotation.js', file: fileRef('src/plan.js') });
    c.tool({
        tool: 'write',
        name: 'apply_patch',
        summary: 'Created export.js',
        file: fileRef('src/export.js'),
        diff: createdDiff('src/export.js', [
            'export function planToCsv(plan) {',
            "  const head = 'paddock,mob,in,days';",
            '  const rows = plan.moves.map(toRow);',
            "  return [head, ...rows].join('\\n');",
            '}',
            '',
            'function toRow(move) {',
            '  return [move.paddock, move.mob, move.day, move.days].join(",");',
            '}',
            '',
            'export function downloadCsv(plan) {',
            "  const blob = new Blob([planToCsv(plan)], { type: 'text/csv' });",
            "  return URL.createObjectURL(blob);",
            '}'
        ])
    });
    c.tool({ tool: 'shell', name: 'exec', summary: 'Ran npm test', command: 'npm test', durationMs: 3_100, output: output('> paddock-web@0.4.0 test\n> node --test\n\nall green', { exitCode: 0 }) });
    c.tool({ tool: 'image-view', name: 'view_image', summary: 'Viewed plan-page.png', file: fileRef('tmp/plan-page.png'), images: [image(IMAGE_REFS.planPage, 'Viewed by Codex', 1280, 880)] });
    c.text(
        "The plan page has an **Export CSV** button that downloads the week's moves. Checking lint before I finish.",
        "<p>The plan page has an <strong>Export CSV</strong> button that downloads the week's moves. Checking lint before I finish.</p>\n"
    );
    const lint = c.tool({ tool: 'shell', name: 'exec', summary: 'Running npm run lint', command: 'npm run lint', status: 'running', durationMs: null });
    return { name: '08-codex-chat', title: 'Codex · Add a CSV export', agent: 'codex', status: 'working', items: c.items, pending: null, running: true, workingSince: since, now: lint.at + 12_000 };
}

// ── Every part, for the lab's gallery and the accessibility checks ───────────────────────

/** 240 lines of a test run, for C3's head and tail. */
export function longTestOutput(): OutputPreview {
    const lines = Array.from({ length: 240 }, (_, index) => `✔ paddock ${String(index + 1)} keeps its residual (${String((index % 7) / 10)}ms)`);
    return output(lines.slice(0, 12).join('\n'), { tail: [...lines.slice(236, 238), '# pass 240', '# fail 0'].join('\n'), lines: 240, exitCode: 0, more: true });
}

/** A 212-line diff, for the 40-line cap. */
export function longDiff(): Diff {
    const lines: string[] = [];
    for (let index = 0; index < 212; index += 1) {
        const n = String(index + 1);
        lines.push(index % 3 === 0 ? `-  feed.set('paddock-${n}', cover(${n}));` : index % 3 === 1 ? `+  feed.set('paddock-${n}', coverAt(${n}, day));` : `   // paddock ${n}`);
    }
    return diffOf('src/feed-table.js', 1, 1, lines);
}

export const MARKDOWN_EDGES_MD = [
    '## What changed',
    '',
    '1. `residual(p)` scales by **area**, and the ~~old constant~~ is gone',
    '2. A table of the week:',
    '',
    '| Paddock | Mob | Days | Note |',
    '| --- | --- | --- | --- |',
    '| North | A | 12 | back on the 19th, after the creek crossing is fixed |',
    '| Gate | C | 0 | at the residual |',
    '',
    '```js',
    "export const RESIDUAL_KG_DM_PER_HA = 1500; // a long line that scrolls sideways rather than wrapping the code",
    '```',
    '',
    '- [x] Round down',
    '- [ ] Cap at 30',
    '',
    '> The rotation doc is the source of truth.',
    '',
    'See https://example.com/grazing-guide and ![the gate](https://example.com/gate.png). A long name: paddockRotationScheduleForTheWeekOfFifteenthDecember.',
    '',
    '<script>alert(1)</script>'
].join('\n');

/** What the daemon's renderer (raw HTML escaped) makes of `MARKDOWN_EDGES_MD`. */
export const MARKDOWN_EDGES_HTML = [
    '<h2>What changed</h2>',
    '<ol>',
    '<li><code>residual(p)</code> scales by <strong>area</strong>, and the <del>old constant</del> is gone</li>',
    '<li>A table of the week:</li>',
    '</ol>',
    '<table>',
    '<thead>',
    '<tr><th>Paddock</th><th>Mob</th><th>Days</th><th>Note</th></tr>',
    '</thead>',
    '<tbody>',
    '<tr><td>North</td><td>A</td><td>12</td><td>back on the 19th, after the creek crossing is fixed</td></tr>',
    '<tr><td>Gate</td><td>C</td><td>0</td><td>at the residual</td></tr>',
    '</tbody>',
    '</table>',
    '<div class="code-block"><pre><code class="language-js">export const RESIDUAL_KG_DM_PER_HA = 1500; // a long line that scrolls sideways rather than wrapping the code\n</code></pre><button class="code-copy-btn" type="button" aria-label="Copy code"></button></div>',
    '<ul>',
    '<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" checked disabled> Round down</li>',
    '<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled> Cap at 30</li>',
    '</ul>',
    '<blockquote>',
    '<p>The rotation doc is the source of truth.</p>',
    '</blockquote>',
    '<p>See <a href="https://example.com/grazing-guide">https://example.com/grazing-guide</a> and <img src="https://example.com/gate.png" alt="the gate">. A long name: paddockRotationScheduleForTheWeekOfFifteenthDecember.</p>',
    '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>',
    ''
].join('\n');

/**
 * A conversation that holds one of every part, in turns of its own, for the lab's gallery and the
 * accessibility checks: every tool status, the C3 output, the 40-line cap, each notice, a queued
 * message, a slash command, a `!` line, another agent's message, thinking with text, images, file
 * cards, markdown's edge cases, a subagent and the pending card.
 */
export function partsScene(): ChatScene {
    const c = new Conversation(FIXTURE_EPOCH, 'parts');
    c.notice('new-session', 'New conversation');
    c.prompt('/compact', { origin: 'command' });
    c.notice('compacted', 'Context compacted · 182k to 31k tokens', 'We are building the paddock planner: grazing days per paddock, a weekly rotation doc, and a CSV export. Open: capping grazing days at 30.');

    c.prompt('Sketch the gate paddock and check the river photo', { images: [image(IMAGE_REFS.gateSketch, 'Pasted', 900, 1200), image(IMAGE_REFS.riverPhoto, 'Pasted', 1600, 900, 'image/jpeg')] });
    c.thinking(12_000, 'The gate paddock is the one at the residual, so the sketch should show it resting.');
    c.tool({ tool: 'read', name: 'Read', summary: 'Read gate.svg', file: fileRef('assets/gate.svg', { lines: { from: 40, to: 82 } }) });
    c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran node --test', command: 'node --test', durationMs: 8_400, output: longTestOutput() });
    c.tool({
        tool: 'shell',
        name: 'Bash',
        summary: 'Ran npm run build',
        command: 'npm run build',
        status: 'error',
        durationMs: 12_000,
        output: output('> paddock-web@0.4.0 build\n> vite build\n\nsrc/plan.js:44:9: error: Expected ";" but found "rows"', { exitCode: 1 })
    });
    c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran rm -rf data/cache', command: 'rm -rf data/cache', status: 'denied', durationMs: null });
    c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran npm run seed', command: 'npm run seed', status: 'interrupted', durationMs: 30_000 });
    c.tool({ tool: 'fetch', name: 'WebFetch', summary: 'Fetched example.com', durationMs: 900 });
    c.tool({ tool: 'mcp', name: 'mcp__tracker__create_issue', summary: 'Used tracker: create issue', durationMs: 700 });
    c.tool({ tool: 'question', name: 'AskUserQuestion', summary: 'Asked you 2 questions' });
    c.tool({ tool: 'agent', name: 'Agent', summary: 'Agent: Explore the rotation code', durationMs: 120_000, subagent: { thread: 'a1b2c3', type: 'Explore', steps: 41 } });
    c.tool({ tool: 'image-view', name: 'Read', summary: 'Read gate-photo.jpg', file: fileRef('assets/gate-photo.jpg'), images: [image(IMAGE_REFS.unknownSize, 'Read gate-photo.jpg', null, null, 'image/jpeg')] });
    c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited feed-table.js', file: fileRef('src/feed-table.js'), diff: longDiff() });
    c.text(MARKDOWN_EDGES_MD, MARKDOWN_EDGES_HTML);
    c.notice('api-error', 'API error: overloaded, retrying in 8s');
    c.notice('interrupted', 'Stopped by you');
    c.end(540_000, 11, [fileRef('src/feed-table.js')], 'interrupted');

    c.notice('away-summary', 'While you were away, Claude finished the rotation doc and the tests pass. One question is waiting about the gate paddock.');
    c.notice('edited-by-you', 'You edited docs/rotation.md');
    c.notice('background-task', 'Background task finished: npm run seed');
    c.notice('info', 'Model set to the default');
    c.peer('Codex · web: plan export', 'The export button is in. Can you check the CSV columns match paddocks.csv?');
    c.prompt('Cap grazingDays at 30 everywhere');
    c.prompt('and add a test for it', { origin: 'queued', queued: 'waiting' });
    c.prompt('ls data', { origin: 'shell' });
    c.tool({ tool: 'read', name: 'Read', summary: 'Read grazing.js', file: fileRef('src/grazing.js') });
    c.text('Capping it in one place, then the test.', '<p>Capping it in one place, then the test.</p>\n');
    const pending = c.tool({ tool: 'shell', name: 'Bash', summary: 'Running npm run migrate -- --paddocks', command: 'npm run migrate -- --paddocks data/paddocks.csv --cap 30', status: 'pending-permission', durationMs: null });
    const firstTurn = c.items.find((item) => item.kind === 'thinking')?.turn ?? '';
    const thinking = c.items.find((item) => item.kind === 'thinking');
    const longRun = c.items.find((item) => item.kind === 'tool' && item.summary === 'Ran node --test');
    const compacted = c.items.find((item) => item.kind === 'notice' && item.notice === 'compacted');
    const longEdit = c.items.find((item) => item.kind === 'tool' && item.summary === 'Edited feed-table.js');
    return {
        name: 'parts',
        title: 'Claude · Every part',
        agent: 'claude',
        status: 'needs',
        items: c.items,
        pending: pending.id,
        running: false,
        workingSince: null,
        now: c.now + 60_000,
        initialOpen: new Map([
            [`worked:${firstTurn}`, true],
            ...(thinking === undefined ? [] : [[thinking.id, true] as [string, boolean]]),
            ...(longRun === undefined ? [] : [[longRun.id, true] as [string, boolean]]),
            ...(longEdit === undefined ? [] : [[longEdit.id, true] as [string, boolean]]),
            ...(compacted === undefined ? [] : [[`detail:${compacted.id}`, true] as [string, boolean]])
        ])
    };
}

// ── A long conversation ──────────────────────────────────────────────────────────────────

const PADDOCKS = ['North', 'Creek', 'Hill', 'Gate', 'River', 'Back', 'Swamp', 'Ridge'];
const FILES = ['src/grazing.js', 'src/rotation.js', 'src/plan.js', 'src/map.js', 'test/grazing.test.js', 'docs/rotation.md'];

/**
 * A long session (§5.7 and T5's 5,000-item step): turns of a prompt, a thinking item, reads,
 * edits, test runs, a reply and the turn's end, exactly `count` items, the last turn finished.
 * Deterministic, so a test can name rows.
 */
export function longConversation(count: number): ChatItem[] {
    const c = new Conversation(FIXTURE_EPOCH, 'long');
    let turn = 0;
    while (c.items.length < count) {
        turn += 1;
        const remaining = count - c.items.length;
        const paddock = PADDOCKS[turn % PADDOCKS.length] ?? 'North';
        const file = FILES[turn % FILES.length] ?? 'src/grazing.js';
        const name = file.split('/').pop() ?? file;
        c.prompt(`Turn ${String(turn)}: rebalance ${paddock} so the mob moves before the residual`);
        if (remaining < 5) {
            // Too few left for a whole turn: the prompt and short replies make up the count.
            while (c.items.length < count) c.text(`${paddock} is fine as it is.`, `<p>${paddock} is fine as it is.</p>\n`);
            break;
        }
        // A turn is its steps and four more items; the last one takes whatever is left, so the
        // conversation always ends on a finished turn.
        let steps = 4 + (turn % 9);
        if (remaining - (steps + 4) < 5) steps = remaining - 4;
        c.thinking(3_000 + (turn % 5) * 1_000, null);
        for (let step = 0; step < steps; step += 1) {
            if (step % 3 === 0) c.tool({ tool: 'read', name: 'Read', summary: `Read ${name}`, file: fileRef(file) });
            else if (step % 3 === 1) {
                c.tool({
                    tool: 'edit',
                    name: 'Edit',
                    summary: `Edited ${name}`,
                    file: fileRef(file),
                    diff: diffOf(file, 10 + step, 10 + step, [` // ${paddock}`, `-  move(${paddock.toLowerCase()}, ${String(step)});`, `+  move(${paddock.toLowerCase()}, ${String(step + 1)});`])
                });
            } else c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran npm test', command: 'npm test', output: output(`# pass ${String(10 + step)}\n# fail 0`, { exitCode: 0 }) });
        }
        c.text(`${paddock} now moves a day before it reaches the residual.`, `<p>${paddock} now moves a day before it reaches the residual.</p>\n`);
        c.end(60_000 + steps * 9_000, steps, [fileRef(file)]);
    }
    return c.items;
}

export function longScene(count = 5_000): ChatScene {
    const items = longConversation(count);
    return { name: 'long', title: `Claude · ${count.toLocaleString('en')} items`, agent: 'claude', status: 'finished', items, pending: null, running: false, workingSince: null, now: (items.at(-1)?.at ?? FIXTURE_EPOCH) + 60_000 };
}

// ── T8: a subagent, the notices, and something to find ─────────────────────────────────────

/**
 * An earlier turn whose folded command output names the north gate (Find in Chat), the notices
 * §5.2 draws, another agent's message, and a newest turn that ran an Explore subagent: its row
 * opens `scout01`'s own chat.
 */
export function threadsScene(): ChatScene {
    const c = new Conversation(FIXTURE_EPOCH, 't8');
    c.prompt('Check every fence before the mob moves');
    c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran fence-check --all', command: 'fence-check --all', durationMs: 4_200, output: { head: 'north gate: loose wire\nsouth fence: ok\ncreek fence: ok', tail: null, lines: 3, exitCode: 0, more: false } });
    c.text('One loose wire, on the north gate. Everything else holds.', '<p>One loose wire, on the north gate. Everything else holds.</p>');
    c.end(48_000, 1);
    c.notice('away-summary', 'While you were away', 'Claude checked every fence and found one loose wire on the north gate. The rotation plan is unchanged and the tests pass.');
    c.turn();
    c.prompt('Tighten the north gate rule');
    c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran npm test', status: 'interrupted', command: 'npm test' });
    c.notice('interrupted', 'Stopped by you');
    c.end(12_000, 1, [], 'interrupted');
    c.notice('background-task', 'The nightly pasture report finished');
    c.turn();
    c.prompt('Where is the rotation decided?');
    c.notice('compacted', 'Context compacted · 182k to 31k tokens', 'We checked the fences and found the north gate loose. Next: find where the rotation is decided.');
    c.peer('scout', 'The water troughs in Creek and Hill are full.');
    const agent = c.tool({
        tool: 'agent',
        name: 'Agent',
        summary: 'Agent: Find where the rotation is decided',
        durationMs: 95_000,
        subagent: { thread: 'scout01', type: 'Explore', steps: 3 },
        output: { head: "Rotation is decided in rotate() in src/grazing.js, from each paddock's residual.", tail: null, lines: 1, exitCode: null, more: false }
    });
    c.text("The scout found it: `rotate()` in grazing.js decides the rotation from each paddock's residual.", "<p>The scout found it: <code>rotate()</code> in grazing.js decides the rotation from each paddock's residual.</p>");
    c.end(110_000, 1);
    const scout = new Conversation(FIXTURE_EPOCH + 60_000, 'scout');
    scout.prompt('Find where the rotation is decided, and from what');
    scout.tool({ tool: 'search', name: 'Grep', summary: 'Searched for "rotate"', facts: { matches: 4 } });
    scout.tool({ tool: 'read', name: 'Read', summary: 'Read grazing.js', file: fileRef('src/grazing.js', { lines: { from: 1, to: 120 } }) });
    scout.tool({ tool: 'read', name: 'Read', summary: 'Read paddocks.csv', file: fileRef('data/paddocks.csv') });
    scout.text("Rotation is decided in `rotate()` in src/grazing.js, from each paddock's residual.", "<p>Rotation is decided in <code>rotate()</code> in src/grazing.js, from each paddock's residual.</p>");
    return {
        name: 't8-threads',
        title: 'Fence survey',
        agent: 'claude',
        status: 'finished',
        items: c.items,
        pending: null,
        running: false,
        workingSince: null,
        now: (c.items.at(-1)?.at ?? FIXTURE_EPOCH) + 60_000,
        threads: { [agent.subagent?.thread ?? 'scout01']: scout.items }
    };
}

// ── A merge: three edits and 60 files a command changed (the "Files changed" strip) ──────

/**
 * `count` invented paths a `git merge` changed, spread over the paddock world's folders so names
 * repeat across them (north.js in three places), as a real tree's do. The first five carry
 * counts, as Claude's `bashEditDiff` gives hunks for the first five of a command.
 */
export function mergedFiles(count: number): CommandFileRef[] {
    const folders = ['src/paddocks', 'src/mobs', 'src/rotation', 'docs/plans', 'test/grazing', 'web/map'];
    const names = ['north', 'river', 'gate', 'hill', 'creek', 'ridge', 'flat', 'dam', 'spring', 'oak'];
    return Array.from({ length: count }, (_, index) => {
        const folder = folders[index % folders.length] as string;
        const ext = folder.startsWith('docs') ? 'md' : folder.startsWith('test') ? 'test.js' : 'js';
        const ref = fileRef(`${folder}/${names[Math.floor(index / folders.length) % names.length] as string}${index >= 60 ? String(index) : ''}.${ext}`);
        if (index === 1) return { ...ref, change: 'create' as const, added: 2, removed: 0 };
        if (index < 5) return { ...ref, added: 2, removed: 1 };
        return ref;
    });
}

/**
 * A finished turn that merged a branch through Bash (60 files changed in the working tree, as
 * Claude's `bashEditDiff` reports them) and made three edits: PLAN.md (+14), grazing.js (+3 −1)
 * and a new rotation.md. The owner's report, in the paddock world.
 */
export function mergeScene(): ChatScene {
    const c = new Conversation(FIXTURE_EPOCH, 'merge');
    c.prompt('Sketch the paddock map');
    c.text('Sketched the five paddocks.', '<p>Sketched the five paddocks.</p>\n');
    c.end(20_000, 0);
    c.advance(600_000);
    c.prompt('Merge the rotation branch, then fix the plan and the grazing maths');
    c.tool({ tool: 'shell', name: 'Bash', summary: 'Merge the rotation branch', command: 'git merge rotation-2', output: output('Merge made by the ort strategy.\n 60 files changed', { exitCode: 0 }) });
    c.text('Merged. Now the plan and the grazing maths.', '<p>Merged. Now the plan and the grazing maths.</p>\n');
    c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited PLAN.md', file: fileRef('PLAN.md'), diff: diffOf('PLAN.md', 3, 3, [' ## Steps', ...Array.from({ length: 14 }, (_, step) => `+- step ${String(step + 1)}`)]) });
    c.tool({ tool: 'edit', name: 'Edit', summary: 'Edited grazing.js', file: fileRef('src/grazing.js'), diff: diffOf('src/grazing.js', 40, 40, ['-  return days;', '+  const whole = Math.floor(days);', '+  if (whole < 0) return 0;', '+  return whole;']) });
    c.tool({ tool: 'write', name: 'Write', summary: 'Created rotation.md', file: fileRef('docs/rotation.md'), diff: createdDiff('docs/rotation.md', ['# Rotation', '', 'North, then River.']) });
    c.tool({ tool: 'shell', name: 'Bash', summary: 'Run the grazing tests', command: 'npm test', output: output('42 passing', { exitCode: 0 }), facts: { tests: { passed: 42, failed: 0, skipped: 0 } } });
    c.text('Merged rotation-2, wrote the rotation doc and rounded grazing days down. All 42 tests pass.', '<p>Merged rotation-2, wrote the rotation doc and rounded grazing days down. All 42 tests pass.</p>\n');
    c.end(3_120_000, 13, [fileRef('PLAN.md'), fileRef('src/grazing.js'), fileRef('docs/rotation.md')], 'done', { commandFiles: mergedFiles(60) });
    return {
        name: 'files-strip',
        title: 'Merge the rotation branch',
        agent: 'claude',
        status: 'finished',
        items: c.items,
        pending: null,
        running: false,
        workingSince: null,
        now: (c.items.at(-1)?.at ?? FIXTURE_EPOCH) + 60_000
    };
}

export const CHAT_SCENES: Readonly<Record<string, () => ChatScene>> = {
    't8-threads': threadsScene,
    'files-strip': mergeScene,
    '01-claude-chat': claudeChatScene,
    '02-image-inline': imageInlineScene,
    '04-file-cards': fileCardsScene,
    'read-turn': readTurnScene,
    'read-turn-then': readTurnThenScene,
    '06-permission-tray': permissionScene,
    '08-codex-chat': codexChatScene,
    parts: partsScene,
    long: () => longScene()
};
