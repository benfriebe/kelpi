/**
 * From flat items to the rows the chat draws (CHAT-VIEW.md §2.3, §5.2, §5.3, §5.4).
 *
 * The daemon sends items in file order, each tagged with its turn, and "the phone groups them".
 * This is that grouping, as one pure function over the items, the window's `pending` id, whether
 * the pane is working, and which folds the person has opened. Being pure, the rules are tested
 * without a DOM, and a window and a live tail (T5) can never draw the same items two ways.
 *
 * A turn is drawn one of two ways:
 *
 *   folded     an earlier finished turn: the prompt, "Worked 9m · 14 steps", the agent's last
 *              text, and the files it changed. The fold holds every tool, thinking item and
 *              intermediate text (§2.3). Opened, the fold stays under the prompt with its chevron
 *              down and every step follows it in order, files as cards (the mockup's opened turn,
 *              04-file-cards).
 *   brief      the newest turn, live or just finished: the prompt, "N earlier steps: …" over all
 *              but the last three tool rows (§2.3, "+8 earlier steps"), those rows, the texts
 *              between them, and then either the working row (live, §5.3) or "Worked 1m 52s ·
 *              5 steps" with the files changed (finished, as the mockup's newest turn reads).
 *              Its Worked fold holds what "N earlier steps" holds: opened, those steps are drawn
 *              where they belong (and no "N earlier steps" row, so no step is drawn twice), files
 *              as cards, and the Worked row stays at the turn's end. A fold opens and closes in
 *              place, then: the row a person taps never moves (§5.3, `keep-place.ts` holds it on
 *              screen while what it holds appears or goes around it).
 *
 * A fold with nothing in it is not a fold. A turn with nothing to unfold (no tool, no thinking,
 * no text before its reply), and a newest turn with nothing hidden (three tools or fewer), says
 * how long it took in a quiet line where its Worked row would be ("Worked 6s"): no chevron, no
 * button, and no step count, so never "0 steps".
 *
 * Prompts, notices and other agents' messages are never folded: they are what a person scans
 * for. A tool awaiting permission leaves its place and is drawn last as the pending card
 * (§5.4), and a running tool at the very end becomes the working row's line rather than a row
 * of its own (the Codex mockup's "Running npm run lint · 12s").
 *
 * Every row has a key that does not change when items are appended, a page of older items
 * arrives, or a tool's result replaces its call, so React keeps each row's DOM (and its open
 * state) across updates.
 */

import type { AgentTextItem, ChatItem, CommandFileRef, FileRef, NoticeItem, PeerItem, PromptItem, ThinkingItem, ToolItem, TurnEndItem } from '@kelpi/core/transcript';

/** §2.3: the live turn shows its last three tool rows. */
export const BRIEF_TOOL_ROWS = 3;

/** The edited files the "Files changed" strip shows before "+N more". */
export const FILES_STRIP_CAP = 6;

/** A file in the "Files changed" strip, with what happened to it. */
export interface ChangedFile {
    readonly file: FileRef;
    /** A new file, one that went, or a change to one that stays. */
    readonly change: 'create' | 'delete' | 'edit';
    /**
     * Lines added and removed, when the phone knows them all: every change it holds for the file
     * carried a diff. Null when it does not, and then nothing is drawn, never a "+0".
     */
    readonly lines: { readonly added: number; readonly removed: number } | null;
}

/**
 * A finished turn's "Files changed" (§2.3): the files an edit tool changed, a chip each, and the
 * files only commands changed (a `git merge`, a formatter), collapsed into one quieter chip that
 * opens a list of them in place. The first `FILES_STRIP_CAP` edited files show until "+N more"
 * opens the rest; both open and close in place (`filesMoreKey`, `commandFilesKey`).
 */
export interface FilesRowFields {
    /** The turn-end's id: the item a Find match on a file names. */
    readonly end: string;
    /** Files an edit tool changed, in the order the turn first changed them. */
    readonly files: readonly ChangedFile[];
    /** Files only commands changed, never one in `files`. */
    readonly commands: readonly ChangedFile[];
    /** Files the commands changed beyond those `commands` names (the daemon's cap, Claude's 200). */
    readonly commandsMore: number;
    /** "+N more" is open: every edited file shows, and "Show fewer". */
    readonly moreOpen: boolean;
    /** The commands chip is open: its list shows under the chips. */
    readonly commandsOpen: boolean;
    /** Headed "Files changed" (an opened turn), or headed for a screen reader only. */
    readonly labelled: boolean;
}

export type ChatRow =
    | { readonly kind: 'prompt'; readonly key: string; readonly item: PromptItem }
    | { readonly kind: 'peer'; readonly key: string; readonly item: PeerItem }
    | { readonly kind: 'text'; readonly key: string; readonly item: AgentTextItem }
    | { readonly kind: 'thinking'; readonly key: string; readonly item: ThinkingItem }
    | {
          readonly kind: 'tool';
          readonly key: string;
          readonly item: ToolItem;
          /** `card` inside an opened Worked fold for a file the turn read or changed (04-file-cards). */
          readonly style: 'row' | 'card';
          /** C3: the newest Edit or Write of the newest turn starts open. */
          readonly defaultOpen: boolean;
      }
    | { readonly kind: 'notice'; readonly key: string; readonly item: NoticeItem }
    | {
          readonly kind: 'fold';
          readonly key: string;
          /** The key its open state is kept under (`worked:<turn>`, `earlier:<turn>`). */
          readonly fold: string;
          readonly variant: 'worked' | 'earlier';
          readonly open: boolean;
          /** worked: the turn's end. earlier: the folded steps. */
          readonly end: TurnEndItem | null;
          readonly steps: number;
          /** earlier: the folded tools' summaries, for "2 earlier steps: read grazing.js, searched". */
          readonly summaries: readonly string[];
      }
    /** A Worked row with nothing to open: "Worked 6s", quiet, under the fold's key (`worked:<turn>`). */
    | { readonly kind: 'duration'; readonly key: string; readonly end: TurnEndItem }
    | ({ readonly kind: 'files'; readonly key: string } & FilesRowFields)
    | { readonly kind: 'pending'; readonly key: string; readonly item: ToolItem }
    | {
          readonly kind: 'working';
          readonly key: string;
          /** tool: a running tool is the last thing; writing: an answer the file cannot show yet. */
          readonly mode: 'tool' | 'writing' | 'working';
          readonly tool: ToolItem | null;
      };

export type ChatRowKind = ChatRow['kind'];

export interface ChatLayoutInput {
    readonly items: readonly ChatItem[];
    /** The window's `pending`: the tool item awaiting permission, drawn last as a card. */
    readonly pending: string | null;
    /** The pane is working (its status is `running`), so the live turn ends in the working row. */
    readonly running: boolean;
    /** Folds the person has opened or closed, by fold key. Absent means closed. */
    readonly folds: ReadonlyMap<string, boolean>;
}

export function workedFoldKey(turn: string): string {
    return `worked:${turn}`;
}

export function earlierFoldKey(turn: string): string {
    return `earlier:${turn}`;
}

/** The open state of a turn's "+N more" edited files, by its turn-end's id. */
export function filesMoreKey(end: string): string {
    return `files-more:${end}`;
}

/** The open state of a turn's "N files changed by commands", by its turn-end's id. */
export function commandFilesKey(end: string): string {
    return `files-commands:${end}`;
}

interface Segment {
    readonly turn: string;
    readonly key: string;
    readonly items: readonly ChatItem[];
}

/**
 * Consecutive items of one turn. A turn's items are contiguous in file order; if one ever came
 * back split (a page boundary inside a turn), each run is its own segment with its own key, so
 * nothing is drawn twice and no key repeats.
 */
function segments(items: readonly ChatItem[]): Segment[] {
    const out: { turn: string; key: string; items: ChatItem[] }[] = [];
    const seen = new Map<string, number>();
    for (const item of items) {
        const last = out.at(-1);
        if (last !== undefined && last.turn === item.turn) {
            last.items.push(item);
            continue;
        }
        const count = seen.get(item.turn) ?? 0;
        seen.set(item.turn, count + 1);
        out.push({ turn: item.turn, key: count === 0 ? item.turn : `${item.turn}#${String(count)}`, items: [item] });
    }
    return out;
}

function isFileTool(item: ToolItem): boolean {
    return (item.tool === 'read' || item.tool === 'write' || item.tool === 'edit') && (item.file !== undefined || item.diff !== undefined);
}

/** A foldable item: the steps of a turn and its intermediate text (§2.3). */
function foldable(item: ChatItem, lastText: AgentTextItem | null): boolean {
    if (item.kind === 'tool' || item.kind === 'thinking') return true;
    return item.kind === 'agent-text' && item !== lastText;
}

/**
 * A file an edit tool changed, with its lines from the turn's own diffs: every finished change
 * of it the phone holds (an Edit, a Write, a patch). When one of them carried no diff, or the
 * phone holds none (a page that starts after them; an older daemon's command-changed file in
 * `filesChanged`), its lines are not known, and it shows none.
 */
export function editedFile(file: FileRef, items: readonly ChatItem[]): ChangedFile {
    let added = 0;
    let removed = 0;
    let created = false;
    let deleted = false;
    let changes = 0;
    let known = true;
    for (const item of items) {
        if (item.kind !== 'tool' || item.status !== 'ok') continue;
        if (item.diff?.path !== file.path && item.file?.path !== file.path) continue;
        // A Read of the file, or a command that names it, changed nothing.
        if (item.tool !== 'edit' && item.tool !== 'write' && item.diff === undefined) continue;
        changes += 1;
        if (item.diff === undefined) {
            known = false;
            continue;
        }
        added += item.diff.added;
        removed += item.diff.removed;
        if (item.diff.change === 'create') created = true;
        if (item.diff.change === 'delete') deleted = true;
    }
    return { file, change: created ? 'create' : deleted ? 'delete' : 'edit', lines: changes > 0 && known ? { added, removed } : null };
}

/** A file only commands changed, with what the daemon read of it from the commands' own diffs. */
export function commandFile(file: CommandFileRef): ChangedFile {
    const { change, added, removed, ...ref } = file;
    return { file: ref, change: change ?? 'edit', lines: added !== undefined && removed !== undefined ? { added, removed } : null };
}

/** How many files a turn's commands changed: the ones named, and the ones only counted. */
export function commandFileCount(end: Pick<TurnEndItem, 'commandFiles' | 'commandFilesMore'>): number {
    return (end.commandFiles?.length ?? 0) + (end.commandFilesMore ?? 0);
}

/** A finished turn's files row, or null when it changed nothing. */
function filesRow(segment: Segment, end: TurnEndItem, items: readonly ChatItem[], folds: ReadonlyMap<string, boolean>, labelled: boolean): ChatRow | null {
    const files = end.filesChanged.map((file) => editedFile(file, items));
    const commands = (end.commandFiles ?? []).map(commandFile);
    const commandsMore = end.commandFilesMore ?? 0;
    if (files.length === 0 && commands.length === 0 && commandsMore === 0) return null;
    return {
        kind: 'files',
        key: `files:${segment.key}`,
        end: end.id,
        files,
        commands,
        commandsMore,
        moreOpen: files.length > FILES_STRIP_CAP && folds.get(filesMoreKey(end.id)) === true,
        commandsOpen: commands.length + commandsMore > 0 && folds.get(commandFilesKey(end.id)) === true,
        labelled
    };
}

function itemRow(item: ChatItem, options: { readonly card: boolean; readonly defaultOpen: boolean }): ChatRow | null {
    switch (item.kind) {
        case 'prompt':
            return { kind: 'prompt', key: item.id, item };
        case 'peer':
            return { kind: 'peer', key: item.id, item };
        case 'agent-text':
            return { kind: 'text', key: item.id, item };
        case 'thinking':
            return { kind: 'thinking', key: item.id, item };
        case 'notice':
            return { kind: 'notice', key: item.id, item };
        case 'tool':
            return {
                kind: 'tool',
                key: item.id,
                item,
                style: options.card && isFileTool(item) ? 'card' : 'row',
                defaultOpen: options.defaultOpen
            };
        case 'turn-end':
            return null;
    }
}

export function layoutChat(input: ChatLayoutInput): ChatRow[] {
    const pendingItem = input.pending === null ? undefined : input.items.find((item): item is ToolItem => item.kind === 'tool' && item.id === input.pending);
    const items = pendingItem === undefined ? input.items : input.items.filter((item) => item !== pendingItem);
    const all = segments(items);
    const rows: ChatRow[] = [];

    // §5.3: a running tool that is the very last item is the working row's line.
    const lastItem = items.at(-1);
    const runningTail = input.running && lastItem?.kind === 'tool' && lastItem.status === 'running' ? lastItem : null;

    all.forEach((segment, index) => {
        const newest = index === all.length - 1;
        const end = segment.items.find((item): item is TurnEndItem => item.kind === 'turn-end') ?? null;
        const body = segment.items.filter((item) => item !== runningTail);
        const workedOpen = input.folds.get(workedFoldKey(segment.key)) === true;

        // C3: the newest diff of the newest turn starts open.
        const newestDiff = newest ? [...body].reverse().find((item): item is ToolItem => item.kind === 'tool' && item.diff !== undefined) : undefined;
        const options = (item: ChatItem, card: boolean) => ({ card, defaultOpen: item === newestDiff });

        if (end !== null && !newest) {
            rows.push(...foldedTurn(segment, body, end, workedOpen, input.folds, options));
            return;
        }
        rows.push(...briefTurn(segment, body, input.folds, workedOpen, options));
    });

    // §5.3: while the pane works, the last row says so. "Writing…" when the file's last word is a
    // prompt or a tool's result, because the agent has then started an answer the file cannot
    // show until its block completes (§1.5); the running tool's own line when one is last.
    if (input.running && pendingItem === undefined) {
        const last = items.filter((item) => item !== runningTail).at(-1);
        const mode: 'tool' | 'writing' | 'working' =
            runningTail !== null
                ? 'tool'
                : last === undefined || last.kind === 'prompt' || (last.kind === 'tool' && last.status !== 'running')
                  ? 'writing'
                  : 'working';
        rows.push({ kind: 'working', key: 'working', mode, tool: runningTail });
    }
    if (pendingItem !== undefined) rows.push({ kind: 'pending', key: `pending:${pendingItem.id}`, item: pendingItem });
    return rows;
}

/** A turn's Worked row: the fold over what it holds, or, holding nothing, the quiet line. */
function workedRow(segment: Segment, end: TurnEndItem, holds: boolean, open: boolean): ChatRow {
    const key = workedFoldKey(segment.key);
    if (!holds) return { kind: 'duration', key, end };
    return { kind: 'fold', key, fold: key, variant: 'worked', open, end, steps: end.steps, summaries: [] };
}

/** An earlier finished turn: its Worked row under the prompt, open or closed. */
function foldedTurn(
    segment: Segment,
    body: readonly ChatItem[],
    end: TurnEndItem,
    open: boolean,
    folds: ReadonlyMap<string, boolean>,
    options: (item: ChatItem, card: boolean) => { card: boolean; defaultOpen: boolean }
): ChatRow[] {
    const rows: ChatRow[] = [];
    const lastText = [...body].reverse().find((item): item is AgentTextItem => item.kind === 'agent-text') ?? null;
    // A fold with nothing in it is not a fold: whatever `end.steps` says, it holds what is here.
    const holds = body.some((item) => foldable(item, lastText));
    const opened = open && holds;
    let placed = false;
    const placeWorked = (): void => {
        if (placed) return;
        placed = true;
        rows.push(workedRow(segment, end, holds, opened));
    };
    for (const item of body) {
        if (item.kind === 'turn-end') {
            // The turn's end is where its files go; what came after it (an away summary, a
            // notice) follows them. A turn with no reply says how long it took here.
            placeWorked();
            const files = filesRow(segment, end, body, folds, opened);
            if (files !== null) rows.push(files);
            continue;
        }
        if (foldable(item, lastText)) {
            placeWorked();
            if (opened) {
                const row = itemRow(item, options(item, true));
                if (row !== null) rows.push(row);
            }
            continue;
        }
        // The last text comes after the Worked row even when the turn did nothing before it.
        if (item === lastText) placeWorked();
        const row = itemRow(item, options(item, false));
        if (row !== null) rows.push(row);
    }
    return rows;
}

/**
 * The newest turn: its last three tool rows under "N earlier steps", then the end or work.
 *
 * Finished, its Worked fold holds the same steps "N earlier steps" does, and stays at the turn's
 * end whether it is open or not: opened, the hidden steps are drawn where they belong (as cards
 * where they are files, as in an opened earlier turn) and "N earlier steps" goes, so nothing is
 * drawn twice and the Worked row a person tapped is still where they tapped it.
 */
function briefTurn(
    segment: Segment,
    body: readonly ChatItem[],
    folds: ReadonlyMap<string, boolean>,
    workedOpen: boolean,
    options: (item: ChatItem, card: boolean) => { card: boolean; defaultOpen: boolean }
): ChatRow[] {
    const rows: ChatRow[] = [];
    const tools = body.filter((item): item is ToolItem => item.kind === 'tool');
    const boundary = tools.length > BRIEF_TOOL_ROWS ? body.indexOf(tools[tools.length - BRIEF_TOOL_ROWS] as ToolItem) : -1;
    const earlierKey = earlierFoldKey(segment.key);
    const earlierOpen = folds.get(earlierKey) === true;
    const folded = boundary < 0 ? [] : body.slice(0, boundary).filter((item) => foldable(item, null));
    const foldedTools = folded.filter((item): item is ToolItem => item.kind === 'tool');
    const holds = folded.length > 0;
    const whole = workedOpen && holds && body.some((item) => item.kind === 'turn-end');
    let foldPlaced = false;

    body.forEach((item, index) => {
        if (item.kind === 'turn-end') {
            // A finished newest turn ends in its Worked row and its files, where the turn ended.
            rows.push(workedRow(segment, item, holds, whole));
            const files = filesRow(segment, item, body, folds, whole);
            if (files !== null) rows.push(files);
            return;
        }
        if (!whole && index < boundary && foldable(item, null)) {
            if (!foldPlaced) {
                foldPlaced = true;
                rows.push({
                    kind: 'fold',
                    key: earlierKey,
                    fold: earlierKey,
                    variant: 'earlier',
                    open: earlierOpen,
                    end: null,
                    steps: foldedTools.length,
                    summaries: foldedTools.map((tool) => tool.summary)
                });
            }
            if (!earlierOpen) return;
        }
        const row = itemRow(item, options(item, whole));
        if (row !== null) rows.push(row);
    });
    return rows;
}

/**
 * The key of the row that draws `itemID`: its own row, the pending card, the working row's line,
 * or, for a turn's end, the files it changed (the only part of it Find reads).
 */
export function rowKeyForItem(rows: readonly ChatRow[], itemID: string): string | null {
    for (const row of rows) {
        if (row.key === itemID || row.key === `pending:${itemID}`) return row.key;
        if (row.kind === 'working' && row.tool?.id === itemID) return row.key;
        if (row.kind === 'files' && row.end === itemID) return row.key;
    }
    return null;
}

/**
 * The folds that must be open for `itemID` to be drawn as a row of its own (Find in Chat, T8): none
 * when it already is, a turn's Worked fold, its "N earlier steps", or both; null when no fold holds
 * it (a turn's end has no row of its own). Tried in that order, so as little as possible opens.
 */
export function foldsToReveal(input: ChatLayoutInput, itemID: string): readonly string[] | null {
    if (rowKeyForItem(layoutChat(input), itemID) !== null) return [];
    const at = input.items.findIndex((item) => item.id === itemID);
    if (at < 0) return null;
    const segment = segments(input.items).find((each) => each.items.some((item) => item.id === itemID));
    if (segment === undefined) return null;
    const worked = workedFoldKey(segment.key);
    const earlier = earlierFoldKey(segment.key);
    for (const keys of [[worked], [earlier], [worked, earlier]]) {
        const folds = new Map(input.folds);
        for (const key of keys) folds.set(key, true);
        if (rowKeyForItem(layoutChat({ ...input, folds }), itemID) !== null) return keys;
    }
    return null;
}

/**
 * The height a row is guessed at before it is drawn (§5.7, `contain-intrinsic-size`), so rows off
 * screen cost no layout and the scroll bar does not jump much when they are. `auto` in the CSS
 * keeps the real height once a row has been drawn.
 */
export const ROW_HEIGHT_GUESS: Readonly<Record<ChatRowKind, number>> = {
    prompt: 64,
    peer: 72,
    text: 120,
    thinking: 40,
    tool: 44,
    notice: 28,
    fold: 36,
    duration: 32,
    files: 40,
    pending: 220,
    working: 36
};
