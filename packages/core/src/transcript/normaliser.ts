/**
 * One reducer over records (CHAT-VIEW.md §2, §3.3 step 4).
 *
 * A window read from the end of a file and a follower reading what was just appended must
 * never disagree about what an item is, so both feed the same reducer, line by line, in file
 * order. This is that reducer's shared half: the list of items, the turn being read, what
 * changed since the caller last asked, and the entry points that classify a line before
 * deciding whether to parse it. Each agent's half (`claude.ts`, `codex.ts`) only says what a
 * record means, through the protected helpers here.
 *
 * ## The list
 *
 * Items keep the order their first record had in the file. An update (a tool's result, a
 * second text block of the same reply) replaces the item where it is, under the same id, and
 * is reported again by `take()`; an unchanged item is not reported, because the comparison is
 * by serialised value. Display order is file order, never the `parentUuid` chain: parallel
 * tool calls branch that chain, and following it drops a few percent of a conversation (§1.2).
 *
 * ## Turns
 *
 * Every item carries the id of the turn it belongs to: Claude's turn-starting record's `uuid`,
 * Codex's `turn_id`. A turn ends with a `turn-end` item whose id is `<turn>:end`, one per turn
 * whatever closed it (Claude's `turn_duration`, an interrupt, Codex's `task_complete` or
 * `turn_aborted`), so a later record for the same turn updates it rather than adding a second.
 * When a new turn starts while the previous one never ended (an older Claude Code without
 * `turn_duration`, a crash), the previous one is closed with a turn-end of its own, so every
 * turn but the live one folds.
 *
 * Items before the first turn start belong to the turn `''`. A window that has to start inside
 * a turn is seeded with that turn's id (`seedTurn`) so its items match the page that holds the
 * turn's start.
 */

import { classifyClaudeLine, classifyCodexLine, linePrefix } from './classify.js';
import { TRANSCRIPT_LIMITS } from './limits.js';
import { capUtf8, fileRef, plainMarkdownHtml, resolvePath } from './text.js';
import type {
    AgentTextItem,
    ChatDelta,
    ChatItem,
    CommandFileRef,
    FileRef,
    NoticeItem,
    NoticeKind,
    ToolItem,
    TranscriptAgent,
    TurnEndItem
} from './types.js';

export interface NormaliserOptions {
    /**
     * Agent markdown to inert HTML. The daemon passes its preview pipeline with raw HTML
     * escaped (§5.2); without one, text is escaped into paragraphs.
     */
    readonly renderMarkdown?: (markdown: string) => string;
    /** The workspace root, for `FileRef.display`. Falls back to the session's working directory. */
    readonly root?: string | null;
    /** Items held before the oldest are forgotten (default `TRANSCRIPT_LIMITS.reducerItems`). */
    readonly maxItems?: number;
}

/** What to do with a line, decided from its first bytes. */
export type LineAction = 'skip' | 'parse' | 'light';

interface TurnState {
    readonly id: string;
    readonly startAt: number;
    lastAt: number;
    steps: number;
    /** Files an edit tool changed, by path (`TurnEndItem.filesChanged`). */
    readonly files: Map<string, FileRef>;
    /** Files only a command changed, by path, never one in `files` (`TurnEndItem.commandFiles`). */
    readonly commandFiles: Map<string, CommandFileState>;
    /** Files commands changed and did not name (`TurnEndItem.commandFilesMore`, before the cap). */
    commandUnnamed: number;
    outcome: TurnEndItem['outcome'];
    ended: boolean;
    hasItems: boolean;
}

/** What a turn's commands did to one file, merged across them. */
interface CommandFileState {
    readonly ref: FileRef;
    change: 'create' | 'delete' | null;
    added: number;
    removed: number;
    /** Every command that changed it carried its hunks, so `added` and `removed` are its counts. */
    counted: boolean;
}

/** What one command's own diff said of a file it changed. */
export interface CommandChange {
    readonly change?: 'create' | 'delete' | undefined;
    /** Lines added and removed, when the command carried the file's hunks. */
    readonly lines?: { readonly added: number; readonly removed: number } | undefined;
}

function newTurn(id: string, at: number): TurnState {
    return { id, startAt: at, lastAt: at, steps: 0, files: new Map(), commandFiles: new Map(), commandUnnamed: 0, outcome: 'done', ended: false, hasItems: false };
}

/** A command-changed file as the turn-end carries it, its optional fields left off when unknown. */
function commandFileRef(state: CommandFileState): CommandFileRef {
    return {
        ...state.ref,
        ...(state.change === null ? {} : { change: state.change }),
        ...(state.counted ? { added: state.added, removed: state.removed } : {})
    };
}

const UTF8 = new TextDecoder('utf-8');

export abstract class TranscriptNormaliser {
    abstract readonly agent: TranscriptAgent;

    /** The session's title (Claude's `ai-title`), when the records read so far named one. */
    title: string | null = null;

    /** The working directory the records report, for relative paths. */
    protected cwd: string | null = null;

    private readonly byId = new Map<string, ChatItem>();
    private readonly order: string[] = [];
    private readonly created = new Map<string, number>();
    private readonly sources = new Map<string, number[]>();
    private readonly dirty = new Set<string>();
    private readonly gone = new Set<string>();
    private readonly referenced = new Set<string>();
    /** File offsets where a window may start (turn starts, and safe cuts inside a turn). */
    private readonly cuts: number[] = [];
    private readonly render: (markdown: string) => string;
    protected readonly root: string | null;
    private readonly maxItems: number;
    protected turn: TurnState | null = null;

    constructor(options: NormaliserOptions = {}) {
        this.render = options.renderMarkdown ?? plainMarkdownHtml;
        this.root = options.root ?? null;
        this.maxItems = options.maxItems ?? TRANSCRIPT_LIMITS.reducerItems;
    }

    // ── feeding ─────────────────────────────────────────────────────────────────────

    /** What to do with a line whose first bytes are `prefix`. */
    abstract lineAction(prefix: string): LineAction;

    /** Applies one parsed record that started at byte `offset`. */
    abstract record(record: unknown, offset: number): void;

    /** Applies a line read only from its first bytes (`lineAction` said `light`). */
    protected light(_prefix: string, _offset: number, _length: number): void {}

    /** Feeds one whole line (no terminator) that starts at byte `offset`. */
    feedLine(line: string, offset: number): void {
        const prefix = line.slice(0, TRANSCRIPT_LIMITS.prefixBytes);
        const action = this.lineAction(prefix);
        if (action === 'skip') return;
        if (action === 'light') {
            this.light(line.slice(0, TRANSCRIPT_LIMITS.compactedPrefixBytes), offset, line.length);
            return;
        }
        if (line.length > TRANSCRIPT_LIMITS.lineBytes / 3 && capUtf8(line, TRANSCRIPT_LIMITS.lineBytes).cut) {
            this.oversized(offset);
            return;
        }
        this.parseAndApply(line, offset);
    }

    /**
     * Feeds bytes `[start, end)` of `bytes`, one whole line at file `offset`. The line is
     * classified on its first bytes and decoded only when it will be parsed, so a 5 MB noise
     * line costs a 512-byte look.
     */
    feedBytes(bytes: Uint8Array, start: number, end: number, offset: number): void {
        if (end <= start) return;
        const action = this.lineAction(linePrefix(bytes, start, end));
        if (action === 'skip') return;
        if (action === 'light') {
            const stop = Math.min(end, start + TRANSCRIPT_LIMITS.compactedPrefixBytes);
            this.light(UTF8.decode(bytes.subarray(start, stop)), offset, end - start);
            return;
        }
        if (end - start > TRANSCRIPT_LIMITS.lineBytes) {
            this.oversized(offset);
            return;
        }
        this.parseAndApply(UTF8.decode(bytes.subarray(start, end)), offset);
    }

    /**
     * A line longer than `TRANSCRIPT_LIMITS.lineBytes`, seen only by its first bytes. Noise is
     * skipped silently; anything Chat would have shown becomes "A record too large to show".
     */
    feedOversized(prefix: string, offset: number, length: number): void {
        const action = this.lineAction(prefix);
        if (action === 'skip') return;
        if (action === 'light') {
            this.light(prefix, offset, length);
            return;
        }
        this.oversized(offset);
    }

    private oversized(offset: number): void {
        this.notice(`@${offset}`, 'info', 'A record too large to show', this.turn?.lastAt ?? 0, offset);
    }

    private parseAndApply(line: string, offset: number): void {
        let parsed: unknown;
        try {
            parsed = JSON.parse(line);
        } catch {
            // A torn or corrupt line: skipped, never an error (§1.2 "Versions").
            return;
        }
        this.record(parsed, offset);
    }

    // ── reading out ─────────────────────────────────────────────────────────────────

    /** New and changed items since the last call, in list order, and ids removed. */
    take(): ChatDelta {
        const items: ChatItem[] = [];
        if (this.dirty.size > 0) {
            for (const id of this.order) {
                if (!this.dirty.has(id)) continue;
                const item = this.byId.get(id);
                if (item !== undefined) items.push(item);
            }
        }
        const removed = [...this.gone].filter((id) => !this.byId.has(id));
        this.dirty.clear();
        this.gone.clear();
        return { items, removed };
    }

    /** Every item held, in list order. */
    items(): ChatItem[] {
        const out: ChatItem[] = [];
        for (const id of this.order) {
            const item = this.byId.get(id);
            if (item !== undefined) out.push(item);
        }
        return out;
    }

    /** The byte offset of the record that created an item. */
    createdAt(id: string): number | undefined {
        return this.created.get(id);
    }

    /**
     * Offsets of every record that built an item: a tool's call and its result, each record of
     * a split reply. `transcript-item` (T4) reads these lines again for the full detail.
     */
    sourcesOf(id: string): readonly number[] {
        return this.sources.get(id) ?? [];
    }

    /**
     * Absolute paths the session itself named (a Read, Write or Edit `file_path`, a Codex
     * `FileChange` or `ImageView` path): one of the two sets of files a phone may open (§4
     * rule 4).
     */
    get paths(): ReadonlySet<string> {
        return this.referenced;
    }

    /** Offsets, in file order, where a window may start without splitting a call from its result. */
    get windowCuts(): readonly number[] {
        return this.cuts;
    }

    /**
     * The newest unanswered call (§2.1 `pending`): the first of the trailing run of running
     * tool items, looking past the agent's own text and thinking and any waiting queued
     * prompt. Null when the file ends on anything else.
     */
    get pending(): string | null {
        let candidate: string | null = null;
        for (let i = this.order.length - 1; i >= 0; i -= 1) {
            const item = this.byId.get(this.order[i] as string);
            if (item === undefined) continue;
            if (item.kind === 'thinking' || item.kind === 'agent-text') continue;
            if (item.kind === 'prompt' && item.queued === 'waiting') continue;
            if (item.kind === 'tool' && item.status === 'running') {
                candidate = item.id;
                continue;
            }
            break;
        }
        return candidate;
    }

    /** The id of the turn being read, `''` before the first turn start. */
    get currentTurn(): string {
        return this.turn?.id ?? '';
    }

    /**
     * Forgets every item created before `offset` without reporting it removed: the window
     * started there, so a phone never held them, and a follower must not update them.
     */
    forgetBefore(offset: number): void {
        for (let i = 0; i < this.order.length; ) {
            const id = this.order[i] as string;
            if ((this.created.get(id) ?? 0) < offset) {
                this.drop(id);
                this.order.splice(i, 1);
            } else {
                i += 1;
            }
        }
        while (this.cuts.length > 0 && (this.cuts[0] as number) < offset) this.cuts.shift();
    }

    /**
     * Closes the current turn as the next turn's start would, when the reader knows the record
     * at `offset` starts one but will not read it: a page that ends where the next page begins.
     * Without this, a turn that never wrote its own end would fold in a full read of the file
     * and not in the page that holds it.
     */
    closeTurnBefore(offset: number): void {
        const turn = this.turn;
        if (turn !== null && !turn.ended && turn.hasItems) this.emitTurnEnd(turn, null, turn.lastAt, offset);
    }

    /** Starts reading inside a turn whose start is earlier in the file. Emits nothing. */
    seedTurn(id: string, at = 0): void {
        this.turn = newTurn(id, at);
    }

    // ── for the adapters ────────────────────────────────────────────────────────────

    protected get<T extends ChatItem>(id: string | undefined): T | undefined {
        return id === undefined ? undefined : (this.byId.get(id) as T | undefined);
    }

    /** The newest item's id, or null. */
    protected lastId(): string | null {
        return this.order[this.order.length - 1] ?? null;
    }

    /** Adds an item at the end, or replaces the item with its id in place. */
    protected put(item: ChatItem, offset: number): void {
        const previous = this.byId.get(item.id);
        const sources = this.sources.get(item.id);
        if (sources === undefined) this.sources.set(item.id, [offset]);
        else if (!sources.includes(offset)) sources.push(offset);
        if (previous === undefined) {
            this.byId.set(item.id, item);
            this.order.push(item.id);
            this.created.set(item.id, offset);
            this.dirty.add(item.id);
            this.gone.delete(item.id);
            if (this.turn !== null && item.turn === this.turn.id && item.kind !== 'turn-end') {
                this.turn.hasItems = true;
                if (item.kind === 'tool') this.turn.steps += 1;
            }
            this.evict();
        } else if (JSON.stringify(previous) !== JSON.stringify(item)) {
            this.byId.set(item.id, item);
            this.dirty.add(item.id);
        }
        if (this.turn !== null && item.turn === this.turn.id && item.at > this.turn.lastAt) this.turn.lastAt = item.at;
    }

    protected remove(id: string): void {
        if (!this.byId.has(id)) return;
        this.drop(id);
        const index = this.order.indexOf(id);
        if (index !== -1) this.order.splice(index, 1);
        this.gone.add(id);
    }

    private drop(id: string): void {
        this.byId.delete(id);
        this.created.delete(id);
        this.sources.delete(id);
        this.dirty.delete(id);
    }

    private evict(): void {
        const excess = this.order.length - this.maxItems;
        if (excess <= 0) return;
        for (const id of this.order.splice(0, excess)) this.drop(id);
    }

    /** Marks `offset` as a place a window may start. */
    protected cut(offset: number): void {
        const last = this.cuts[this.cuts.length - 1];
        if (last === undefined || offset > last) this.cuts.push(offset);
    }

    /** Starts a turn at `offset`, closing the previous one if nothing did. */
    protected beginTurn(id: string, at: number, offset: number): void {
        const previous = this.turn;
        if (previous !== null && previous.id === id) return;
        if (previous !== null && !previous.ended && previous.hasItems) this.emitTurnEnd(previous, null, previous.lastAt, offset);
        this.cut(offset);
        this.turn = newTurn(id, at);
    }

    /**
     * Ends the current turn: `durationMs` from the record when it has one, else the time from
     * the turn's start to `at`. A second end for the same turn updates the first.
     */
    protected endTurn(at: number, durationMs: number | null, offset: number, outcome?: TurnEndItem['outcome']): void {
        if (this.turn === null) this.seedTurn('', at);
        const turn = this.turn as TurnState;
        if (outcome !== undefined) turn.outcome = outcome;
        this.emitTurnEnd(turn, durationMs, at, offset);
    }

    private emitTurnEnd(turn: TurnState, durationMs: number | null, at: number, offset: number): void {
        const id = `${turn.id}:end`;
        const previous = this.get<TurnEndItem>(id);
        const measured = turn.startAt > 0 && at >= turn.startAt ? at - turn.startAt : 0;
        const base: TurnEndItem = {
            kind: 'turn-end',
            id,
            turn: turn.id,
            at: previous?.at ?? at,
            durationMs: durationMs ?? previous?.durationMs ?? measured,
            steps: turn.steps,
            filesChanged: [...turn.files.values()],
            outcome: turn.outcome
        };
        // Optional fields left off when empty, so a turn with no command changes is the same JSON
        // an older daemon sent, and two ends compare by their serialisation.
        const named = [...turn.commandFiles.values()].slice(0, TRANSCRIPT_LIMITS.commandFiles).map(commandFileRef);
        const more = turn.commandUnnamed + Math.max(0, turn.commandFiles.size - TRANSCRIPT_LIMITS.commandFiles);
        const item: TurnEndItem = {
            ...base,
            ...(named.length > 0 ? { commandFiles: named } : {}),
            ...(more > 0 ? { commandFilesMore: more } : {})
        };
        turn.ended = true;
        this.put(item, offset);
    }

    /** Sets how the current turn ended so far (an error, an interrupt). */
    protected setOutcome(outcome: TurnEndItem['outcome']): void {
        if (this.turn !== null) this.turn.outcome = outcome;
    }

    /** Marks every running tool of the current turn as interrupted. */
    protected interruptRunning(offset: number): void {
        const turn = this.currentTurn;
        for (const id of this.order) {
            const item = this.byId.get(id);
            if (item?.kind === 'tool' && item.turn === turn && (item.status === 'running' || item.status === 'pending-permission')) {
                this.put({ ...item, status: 'interrupted' }, offset);
            }
        }
    }

    /**
     * Records a file an edit tool changed, for the turn's "Files changed" strip. A file a command
     * changed earlier in the turn is an edited file from now on: the edit is the better account.
     */
    protected fileChanged(ref: FileRef): void {
        if (this.turn === null) return;
        if (!this.turn.files.has(ref.path)) this.turn.files.set(ref.path, ref);
        this.turn.commandFiles.delete(ref.path);
    }

    /**
     * Records a file a shell command changed (Claude's `bashEditDiff`), apart from the edited
     * ones. A file an edit tool changed in the turn stays an edited file. Counts add up across
     * commands only while every command that changed the file carried its hunks.
     */
    protected commandFileChanged(ref: FileRef, what: CommandChange = {}): void {
        const turn = this.turn;
        if (turn === null || turn.files.has(ref.path)) return;
        const held = turn.commandFiles.get(ref.path);
        if (held === undefined) {
            turn.commandFiles.set(ref.path, {
                ref,
                change: what.change ?? null,
                added: what.lines?.added ?? 0,
                removed: what.lines?.removed ?? 0,
                counted: what.lines !== undefined
            });
            return;
        }
        // Created and then changed is still new; a later delete is what is left of it.
        if (what.change === 'delete' || (what.change === 'create' && held.change !== 'create')) held.change = what.change;
        held.counted = held.counted && what.lines !== undefined;
        held.added += what.lines?.added ?? 0;
        held.removed += what.lines?.removed ?? 0;
    }

    /** Files a command changed without naming them (Claude's `moreFiles` past its 200 names). */
    protected commandFilesUnnamed(count: number): void {
        if (this.turn !== null && count > 0) this.turn.commandUnnamed += count;
    }

    /** Records a path the session named (§4 rule 4). */
    protected notePath(path: string): void {
        if (path.startsWith('/')) this.referenced.add(path);
    }

    /** A `FileRef` for a path the agent named, made absolute against the working directory. */
    protected file(path: string, lines?: { from: number; to: number }): FileRef {
        const absolute = resolvePath(this.cwd, path);
        return fileRef(absolute, this.root ?? this.cwd, lines);
    }

    /** An agent-text item from markdown, capped at 64 KB. */
    protected agentText(id: string, markdown: string, at: number): AgentTextItem {
        const capped = capUtf8(markdown, TRANSCRIPT_LIMITS.agentTextBytes);
        const base = { kind: 'agent-text' as const, id, turn: this.currentTurn, at, markdown: capped.text, html: this.render(capped.text) };
        return capped.cut ? { ...base, more: true } : base;
    }

    /** Adds or replaces a notice. */
    protected notice(id: string, notice: NoticeKind, text: string, at: number, offset: number, detail?: string): void {
        const shown = capUtf8(text, TRANSCRIPT_LIMITS.noticeBytes).text;
        const base: NoticeItem = { kind: 'notice', id, turn: this.currentTurn, at, notice, text: shown };
        const item: NoticeItem =
            detail === undefined || detail === '' ? base : { ...base, detail: capUtf8(detail, TRANSCRIPT_LIMITS.noticeDetailBytes).text };
        this.put(item, offset);
    }

    /** Builds a tool item, leaving optional fields off rather than undefined. */
    protected tool(fields: ToolFields): ToolItem {
        const item: Record<string, unknown> = {
            kind: 'tool',
            id: fields.id,
            turn: fields.turn ?? this.currentTurn,
            at: fields.at,
            tool: fields.tool,
            name: fields.name,
            summary: fields.summary,
            status: fields.status,
            durationMs: fields.durationMs ?? null
        };
        if (fields.command !== undefined) item.command = fields.command;
        if (fields.output !== undefined) item.output = fields.output;
        if (fields.file !== undefined) item.file = fields.file;
        if (fields.diff !== undefined) item.diff = fields.diff;
        item.images = fields.images ?? [];
        if (fields.subagent !== undefined) item.subagent = fields.subagent;
        if (fields.url !== undefined) item.url = fields.url;
        if (fields.questions !== undefined) item.questions = fields.questions;
        if (fields.facts !== undefined) item.facts = fields.facts;
        return item as unknown as ToolItem;
    }
}

/** A tool item's fields, each optional one possibly undefined (left off the item). */
export interface ToolFields {
    readonly id: string;
    readonly turn?: string;
    readonly at: number;
    readonly tool: ToolItem['tool'];
    readonly name: string;
    readonly summary: string;
    readonly status: ToolItem['status'];
    readonly durationMs?: number | null | undefined;
    readonly command?: string | undefined;
    readonly output?: ToolItem['output'] | undefined;
    readonly file?: ToolItem['file'] | undefined;
    readonly diff?: ToolItem['diff'] | undefined;
    readonly images?: ToolItem['images'] | undefined;
    readonly subagent?: ToolItem['subagent'] | undefined;
    readonly url?: string | undefined;
    readonly questions?: ToolItem['questions'] | undefined;
    readonly facts?: ToolItem['facts'] | undefined;
}

/** The fields of an existing tool item, for building its update. */
export function toolFieldsOf(item: ToolItem): ToolFields {
    return {
        id: item.id,
        turn: item.turn,
        at: item.at,
        tool: item.tool,
        name: item.name,
        summary: item.summary,
        status: item.status,
        durationMs: item.durationMs,
        command: item.command,
        output: item.output,
        file: item.file,
        diff: item.diff,
        images: item.images,
        subagent: item.subagent,
        url: item.url,
        questions: item.questions,
        facts: item.facts
    };
}

/** `classifyClaudeLine` as a line action. */
export function claudeLineAction(prefix: string): LineAction {
    return classifyClaudeLine(prefix) === 'noise' ? 'skip' : 'parse';
}

/** `classifyCodexLine` as a line action. */
export function codexLineAction(prefix: string): LineAction {
    const kind = classifyCodexLine(prefix);
    if (kind === 'noise') return 'skip';
    if (kind === 'compacted') return 'light';
    return 'parse';
}
