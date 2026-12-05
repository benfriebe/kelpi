/**
 * Claude Code's transcript, record by record (CHAT-VIEW.md §1.2, the mapping in §2.4).
 *
 * The parser leans only on the stable core §1.2 lists: `type`; `message.role` and the content
 * blocks; `tool_use.id` against `tool_result.tool_use_id`; `isMeta`, `isSidechain`,
 * `isCompactSummary`; `timestamp`; and `toolUseResult` when its shape matches. The newer
 * fields (`promptSource`, `turnOrigin`, `origin`, `bashEditDiff`) enrich when present and are
 * never required. Anything unknown is skipped.
 *
 * ## The rules that are easy to get wrong
 *
 *   - **One reply, many records.** Each record of an assistant message carries one content
 *     block and the same `message.id`. A block's item id is `<message id>:<block index>`, the
 *     index counted across the message's records, and adjacent text blocks of one message
 *     merge into one `agent-text` item under the first block's id.
 *   - **Peers are meta.** A message from another agent is `isMeta: true` with
 *     `origin.kind: 'peer'`, so the peer test runs before the meta skip.
 *   - **A compaction summary is not a prompt.** The `user` record after a `compact_boundary`
 *     is a plain string with `isCompactSummary`; it becomes the boundary notice's `detail`.
 *   - **`originalFile` never leaves here.** An Edit or Write result carries the whole file as
 *     it was before the change. The diff is built from `structuredPatch` alone, field by
 *     field, and nothing in this file copies a `toolUseResult` wholesale.
 *   - **Images stay where they are.** A pasted screenshot or a tool's image becomes an
 *     `ImageRef` naming its line and block (`images.ts`); a Read of an image stores the same
 *     picture twice in one line, and only the content block is referenced.
 */

import { CLAUDE_KEPT_ATTACHMENTS } from './classify.js';
import { claudeQuestions, shellFacts, withAnswers } from './facts.js';
import { diffFromContent, diffFromStrings, diffFromStructuredPatch } from './diff.js';
import { imageRefFromBase64, type RefStep } from './images.js';
import { TRANSCRIPT_LIMITS } from './limits.js';
import { claudeLineAction, toolFieldsOf, TranscriptNormaliser, type LineAction, type ToolFields } from './normaliser.js';
import { outputPreview } from './preview.js';
import { claudeToolKind, mcpLabel, toolSummary, type SummaryFacts } from './summary.js';
import { arr, basename, capUtf8, firstLine, num, obj, str, stripTags, tagText, timeOf, type Json } from './text.js';
import type { ImageRef, PromptItem, ThinkingItem, ToolItem, ToolStatus } from './types.js';

// ── what a user record is ───────────────────────────────────────────────────────────

/**
 * What a `user` record is, by the §2.4 rules, in the order they must be applied. Exported so
 * the backward window finder (`file.ts`) decides "is this a turn start" with the very same
 * test the reducer uses.
 */
export type ClaudeUserKind =
    | 'tool-result'
    | 'compact-summary'
    | 'peer'
    | 'interrupt'
    | 'meta'
    | 'slash-command'
    | 'slash-output'
    | 'shell'
    | 'shell-output'
    | 'task-notification'
    | 'injected'
    | 'prompt';

/** User kinds that start a turn: the agent works because of them. */
const TURN_STARTS: ReadonlySet<ClaudeUserKind> = new Set(['prompt', 'peer', 'slash-command', 'shell', 'task-notification']);

/** Leading tags of strings Claude Code injects, which are never your words. */
const INJECTED_TAGS = new Set([
    'system-reminder',
    'local-command-caveat',
    'user-memory-input',
    'user-prompt-submit-hook',
    'session-start-hook',
    'command-stdout'
]);

const INTERRUPT = '[Request interrupted by user';

function leadingTag(text: string): string | null {
    const m = /^<([a-z][a-z0-9_-]*)>/.exec(text);
    return m === null ? null : (m[1] as string);
}

/** A `message.content` as plain text: a string, or its text blocks joined. */
export function contentText(content: unknown): string {
    if (typeof content === 'string') return content;
    const parts: string[] = [];
    for (const block of arr(content)) {
        const b = obj(block);
        if (b !== undefined && str(b.type) === 'text') parts.push(str(b.text) ?? '');
    }
    return parts.join('\n');
}

export function claudeUserKind(record: Json): ClaudeUserKind {
    const message = obj(record.message);
    const content = message?.content;
    if (Array.isArray(content) && content.some((b) => str(obj(b)?.type) === 'tool_result')) return 'tool-result';
    if (record.isCompactSummary === true) return 'compact-summary';
    const origin = obj(record.origin);
    if (str(record.turnOrigin) === 'peer' || str(origin?.kind) === 'peer') return 'peer';
    const text = contentText(content).trimStart();
    if (text.startsWith(INTERRUPT)) return 'interrupt';
    if (record.isMeta === true) return 'meta';
    const tag = leadingTag(text);
    if (tag !== null) {
        if (tag === 'command-name' || tag === 'command-message' || tag === 'command-args') return 'slash-command';
        if (tag === 'local-command-stdout' || tag === 'local-command-stderr') return 'slash-output';
        if (tag === 'bash-input') return 'shell';
        if (tag === 'bash-stdout' || tag === 'bash-stderr') return 'shell-output';
        if (tag === 'task-notification') return 'task-notification';
        if (INJECTED_TAGS.has(tag)) return 'injected';
    }
    if (text === '' && !(Array.isArray(content) && content.some((b) => str(obj(b)?.type) === 'image'))) return 'injected';
    return 'prompt';
}

/** The turn a record starts (its `uuid`), or null when it starts none. */
export function claudeTurnStart(record: unknown): string | null {
    const r = obj(record);
    if (r === undefined || str(r.type) !== 'user') return null;
    return TURN_STARTS.has(claudeUserKind(r)) ? (str(r.uuid) ?? null) : null;
}

// ── the adapter ─────────────────────────────────────────────────────────────────────

interface CallFacts extends SummaryFacts {
    readonly filePath?: string;
    readonly writeContent?: string;
    readonly subagentType?: string;
}

interface MessageState {
    blocks: number;
    textId: string | null;
    textRaw: string;
    lastWasText: boolean;
}

/** How many split messages and open calls to remember. Old ones are complete by then. */
const MESSAGE_MEMORY = 32;
const CALL_MEMORY = 4000;

export class ClaudeNormaliser extends TranscriptNormaliser {
    readonly agent = 'claude' as const;

    private readonly messages = new Map<string, MessageState>();
    private readonly calls = new Map<string, CallFacts>();
    private readonly waiting: { id: string; text: string }[] = [];
    private lastSlash: string | null = null;
    private lastShell: string | null = null;
    private lastCompaction: string | null = null;

    lineAction(prefix: string): LineAction {
        return claudeLineAction(prefix);
    }

    record(record: unknown, offset: number): void {
        const r = obj(record);
        if (r === undefined) return;
        const cwd = str(r.cwd);
        if (cwd !== undefined && cwd !== '') this.cwd = cwd;
        switch (str(r.type)) {
            case 'assistant':
                this.assistant(r, offset);
                return;
            case 'user':
                this.user(r, offset);
                return;
            case 'system':
                this.system(r, offset);
                return;
            case 'attachment':
                this.attachment(r, offset);
                return;
            case 'queue-operation':
                this.queue(r, offset);
                return;
            case 'ai-title': {
                const title = str(r.aiTitle);
                if (title !== undefined && title.trim() !== '') this.title = title.trim();
                return;
            }
            case 'summary': {
                // Before 2.x a `summary` record named the conversation; an `ai-title` wins.
                const summary = str(r.summary);
                if (this.title === null && summary !== undefined && summary.trim() !== '') this.title = summary.trim();
                return;
            }
            default:
                return;
        }
    }

    // ── assistant ───────────────────────────────────────────────────────────────────

    private message(id: string): MessageState {
        let state = this.messages.get(id);
        if (state === undefined) {
            state = { blocks: 0, textId: null, textRaw: '', lastWasText: false };
            this.messages.set(id, state);
            if (this.messages.size > MESSAGE_MEMORY) {
                const oldest = this.messages.keys().next().value;
                if (oldest !== undefined) this.messages.delete(oldest);
            }
        }
        return state;
    }

    private assistant(r: Json, offset: number): void {
        const at = timeOf(r.timestamp);
        const message = obj(r.message) ?? {};
        const mid = str(message.id) ?? str(r.uuid) ?? `@${offset}`;
        if (!this.messages.has(mid)) this.cut(offset);

        if (r.isApiErrorMessage === true) {
            const text = firstLine(contentText(message.content).trim()) || str(r.error) || 'API error';
            this.notice(str(r.uuid) ?? `${mid}:error`, 'api-error', text, at, offset);
            this.setOutcome('error');
            return;
        }

        const blocks = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : arr(message.content);
        const state = this.message(mid);
        for (const raw of blocks) {
            const block = obj(raw);
            if (block === undefined) continue;
            const index = state.blocks;
            state.blocks += 1;
            const type = str(block.type);
            if (type === 'text') {
                const text = str(block.text) ?? '';
                if (state.lastWasText && state.textId !== null) {
                    state.textRaw = `${state.textRaw}\n\n${text}`;
                } else {
                    state.textId = `${mid}:${index}`;
                    state.textRaw = text;
                }
                state.lastWasText = true;
                if (this.turn !== null && this.turn.outcome === 'error') this.setOutcome('done');
                const existing = this.get(state.textId);
                this.put(this.agentText(state.textId, state.textRaw, existing?.at ?? at), offset);
                continue;
            }
            state.lastWasText = false;
            if (type === 'thinking' || type === 'redacted_thinking') {
                const text = str(block.thinking) ?? '';
                const item: ThinkingItem = {
                    kind: 'thinking',
                    id: `${mid}:${index}`,
                    turn: this.currentTurn,
                    at,
                    durationMs: num(r.thinkingDurationMs) ?? null,
                    text: text.trim() === '' ? null : capUtf8(text, TRANSCRIPT_LIMITS.agentTextBytes).text
                };
                this.put(item, offset);
                continue;
            }
            if (type === 'tool_use') this.toolUse(block, at, offset);
        }
    }

    private toolUse(block: Json, at: number, offset: number): void {
        const id = str(block.id);
        if (id === undefined) return;
        const name = str(block.name) ?? 'tool';
        const input = obj(block.input) ?? {};
        const kind = claudeToolKind(name);
        const filePath = str(input.file_path) ?? str(input.notebook_path);
        let facts: CallFacts = { tool: kind, name };
        let file: ToolItem['file'];
        let command: string | undefined;
        let diff: ToolItem['diff'];
        let url: string | undefined;
        let questions: ToolItem['questions'];

        if (filePath !== undefined && (kind === 'read' || kind === 'write' || kind === 'edit')) {
            const offsetLine = num(input.offset);
            const limit = num(input.limit);
            const lines =
                kind === 'read' && (offsetLine !== undefined || limit !== undefined)
                    ? { from: Math.max(1, offsetLine ?? 1), to: Math.max(1, offsetLine ?? 1) + Math.max(1, limit ?? 2000) - 1 }
                    : undefined;
            file = this.file(filePath, lines);
            this.notePath(file.path);
            facts = { ...facts, filePath: file.path, subject: basename(file.path) };
            if (kind === 'edit' && name === 'Edit') {
                diff = diffFromStrings(file.path, str(input.old_string) ?? '', str(input.new_string) ?? '');
            }
            if (kind === 'write') {
                const content = str(input.content) ?? '';
                diff = diffFromContent(file.path, content, 'create');
            }
        }
        if (kind === 'shell') {
            const full = str(input.command) ?? '';
            command = capUtf8(full, TRANSCRIPT_LIMITS.commandBytes).text;
            const description = str(input.description);
            facts = { ...facts, command: full, ...(description !== undefined ? { description } : {}) };
        }
        if (kind === 'search') {
            const query = str(input.pattern) ?? str(input.query);
            const path = str(input.path);
            facts = { ...facts, ...(query !== undefined ? { query } : {}), ...(path !== undefined ? { subject: basename(path) } : {}) };
            if (name === 'LS') facts = { ...facts, listing: true };
        }
        if (kind === 'fetch') {
            url = str(input.url);
            const query = str(input.query);
            facts = { ...facts, ...(url !== undefined ? { url } : { webSearch: true }), ...(query !== undefined ? { query } : {}) };
        }
        if (kind === 'agent') {
            const description = str(input.description) ?? firstLine(str(input.prompt) ?? '');
            const subagentType = str(input.subagent_type);
            facts = { ...facts, description, ...(subagentType !== undefined ? { subagentType } : {}) };
        }
        if (kind === 'question') {
            facts = { ...facts, questions: arr(input.questions).length || 1 };
            questions = claudeQuestions(input);
        }

        this.calls.set(id, facts);
        if (this.calls.size > CALL_MEMORY) {
            const oldest = this.calls.keys().next().value;
            if (oldest !== undefined) this.calls.delete(oldest);
        }
        this.put(
            this.tool({
                id,
                at,
                tool: kind,
                name,
                summary: toolSummary(facts, true),
                status: 'running',
                command,
                file,
                diff,
                url,
                questions
            }),
            offset
        );
    }

    // ── user ────────────────────────────────────────────────────────────────────────

    private user(r: Json, offset: number): void {
        const at = timeOf(r.timestamp);
        const uuid = str(r.uuid) ?? `@${offset}`;
        const message = obj(r.message);
        const content = message?.content;
        const kind = claudeUserKind(r);
        const text = contentText(content);
        switch (kind) {
            case 'tool-result':
                this.results(r, arr(content), at, offset);
                return;
            case 'compact-summary':
                this.compactSummary(uuid, text, at, offset);
                return;
            case 'peer': {
                const origin = obj(r.origin) ?? {};
                this.beginTurn(uuid, at, offset);
                const from = str(origin.name) ?? str(origin.from) ?? 'Another agent';
                const body = str(origin.body) ?? text;
                this.put({ kind: 'peer', id: uuid, turn: this.currentTurn, at, from, text: body }, offset);
                return;
            }
            case 'interrupt':
                this.interrupt(uuid, at, offset);
                return;
            case 'meta':
            case 'injected':
                return;
            case 'slash-command': {
                const name = tagText(text, 'command-name') ?? tagText(text, 'command-message') ?? '';
                const args = tagText(text, 'command-args') ?? '';
                const shown = `${name.startsWith('/') ? name : `/${name}`} ${args}`.trim();
                this.beginTurn(uuid, at, offset);
                if (shown === '/clear') this.notice(uuid, 'new-session', 'New conversation', at, offset);
                else this.notice(uuid, 'slash-command', shown, at, offset);
                this.lastSlash = uuid;
                return;
            }
            case 'slash-output': {
                const output = stripTags(text);
                const slash = this.get(this.lastSlash ?? undefined);
                if (slash?.kind === 'notice' && slash.turn === this.currentTurn) {
                    if (output !== '') this.notice(slash.id, slash.notice, slash.text, slash.at, offset, output);
                } else if (output !== '') {
                    this.notice(uuid, 'info', firstLine(output), at, offset, output);
                }
                return;
            }
            case 'shell': {
                const cmd = tagText(text, 'bash-input') ?? '';
                this.beginTurn(uuid, at, offset);
                this.put({ kind: 'prompt', id: uuid, turn: this.currentTurn, at, text: cmd, images: [], origin: 'shell' }, offset);
                const id = `${uuid}:run`;
                this.put(
                    this.tool({
                        id,
                        at,
                        tool: 'shell',
                        name: '!',
                        summary: toolSummary({ tool: 'shell', name: '!', command: cmd }, true),
                        status: 'running',
                        command: capUtf8(cmd, TRANSCRIPT_LIMITS.commandBytes).text
                    }),
                    offset
                );
                this.lastShell = id;
                return;
            }
            case 'shell-output': {
                const shell = this.get<ToolItem>(this.lastShell ?? undefined);
                if (shell?.kind !== 'tool') return;
                const stdout = tagText(text, 'bash-stdout') ?? '';
                const stderr = tagText(text, 'bash-stderr') ?? '';
                const combined = [stdout, stderr].filter((s) => s !== '').join('\n');
                const failed = stdout === '' && stderr !== '';
                this.put(
                    this.tool({
                        ...toolFieldsOf(shell),
                        summary: toolSummary({ tool: 'shell', name: '!', command: shell.command ?? '' }, false),
                        status: failed ? 'error' : 'ok',
                        durationMs: shell.at > 0 && at >= shell.at ? at - shell.at : null,
                        output: outputPreview(combined, null)
                    }),
                    offset
                );
                return;
            }
            case 'task-notification': {
                const summary = tagText(text, 'summary') ?? tagText(text, 'status') ?? 'A background task finished';
                this.beginTurn(uuid, at, offset);
                this.notice(uuid, 'background-task', firstLine(stripTags(summary)) || 'A background task finished', at, offset);
                return;
            }
            case 'prompt': {
                this.beginTurn(uuid, at, offset);
                const source = str(r.promptSource);
                const origin: PromptItem['origin'] =
                    source === 'queued' ? 'queued' : source === undefined || source === 'typed' || source === 'suggestion_accepted' ? 'typed' : 'other';
                const images = this.promptImages(content, offset, 'c');
                this.put({ kind: 'prompt', id: uuid, turn: this.currentTurn, at, text: text.trim(), images, origin }, offset);
                this.dropWaiting(text.trim());
                return;
            }
        }
    }

    private promptImages(content: unknown, offset: number, letter: 'c' | 'a'): ImageRef[] {
        const images: ImageRef[] = [];
        arr(content).forEach((raw, index) => {
            const block = obj(raw);
            if (block === undefined || str(block.type) !== 'image') return;
            const source = obj(block.source);
            const data = str(source?.data);
            if (data === undefined || str(source?.type) !== 'base64') return;
            const ref = imageRefFromBase64(offset, [[letter, index]], data, str(source?.media_type), 'Pasted');
            if (ref !== null) images.push(ref);
        });
        return images;
    }

    private interrupt(id: string, at: number, offset: number): void {
        this.interruptRunning(offset);
        this.notice(id, 'interrupted', 'Stopped by you', at, offset);
        this.endTurn(at, null, offset, 'interrupted');
    }

    private compactSummary(id: string, text: string, at: number, offset: number): void {
        const notice = this.get(this.lastCompaction ?? undefined);
        if (notice?.kind === 'notice') this.notice(notice.id, notice.notice, notice.text, notice.at, offset, text);
        else this.notice(id, 'compacted', 'Context compacted', at, offset, text);
    }

    // ── tool results ────────────────────────────────────────────────────────────────

    private results(r: Json, blocks: readonly unknown[], at: number, offset: number): void {
        const count = blocks.filter((b) => str(obj(b)?.type) === 'tool_result').length;
        // `toolUseResult` is per record; it describes the result only when there is one.
        const structured = count === 1 ? r.toolUseResult : undefined;
        blocks.forEach((raw, index) => {
            const block = obj(raw);
            if (block === undefined) return;
            const type = str(block.type);
            if (type === 'tool_result') this.result(block, index, structured, at, offset);
            else if (type === 'text' && (str(block.text) ?? '').startsWith(INTERRUPT)) this.interrupt(`${str(r.uuid) ?? `@${offset}`}:${index}`, at, offset);
        });
    }

    private result(block: Json, index: number, structured: unknown, at: number, offset: number): void {
        const id = str(block.tool_use_id);
        const item = this.get<ToolItem>(id);
        if (id === undefined || item?.kind !== 'tool') return;
        const facts: CallFacts = this.calls.get(id) ?? { tool: item.tool, name: item.name };
        this.calls.delete(id);

        const text = resultText(block.content);
        const isError = block.is_error === true;
        const tur = obj(structured);
        const status = resultStatus(isError, text, tur);
        const images = this.resultImages(block.content, index, offset, facts);

        let fields: ToolFields = {
            ...toolFieldsOf(item),
            status,
            durationMs: item.at > 0 && at >= item.at ? at - item.at : null,
            images
        };
        let doneFacts: SummaryFacts = facts;
        const failed = status !== 'ok';

        switch (item.tool) {
            case 'read': {
                const file = obj(tur?.file);
                const start = num(file?.startLine);
                const count = num(file?.numLines);
                const total = num(file?.totalLines);
                if (item.file !== undefined && start !== undefined && count !== undefined && total !== undefined && (start > 1 || count < total)) {
                    fields = { ...fields, file: { ...item.file, lines: { from: start, to: start + Math.max(0, count - 1) } } };
                } else if (item.file !== undefined && start !== undefined && total !== undefined && item.file.lines !== undefined) {
                    const { lines: _whole, ...whole } = item.file;
                    fields = { ...fields, file: whole };
                }
                if (failed) fields = { ...fields, output: outputPreview(text, null) };
                break;
            }
            case 'edit': {
                const path = str(tur?.filePath) ?? item.file?.path;
                const diff = path !== undefined ? diffFromStructuredPatch(path, tur?.structuredPatch) : null;
                if (diff !== null) fields = { ...fields, diff };
                if (failed) fields = { ...fields, output: outputPreview(text, null) };
                else if (item.file !== undefined) this.fileChanged(item.file);
                break;
            }
            case 'write': {
                const path = str(tur?.filePath) ?? item.file?.path;
                const created = str(tur?.type) === 'create';
                doneFacts = { ...facts, created };
                if (path !== undefined && tur !== undefined) {
                    const patch = diffFromStructuredPatch(path, tur.structuredPatch);
                    const content = str(tur.content);
                    if (created && content !== undefined) fields = { ...fields, diff: diffFromContent(path, content, 'create') };
                    else if (patch !== null && patch.hunks.length > 0) fields = { ...fields, diff: patch };
                }
                if (failed) fields = { ...fields, output: outputPreview(text, null) };
                else if (item.file !== undefined) this.fileChanged(item.file);
                break;
            }
            case 'shell': {
                const stdout = str(tur?.stdout);
                const stderr = str(tur?.stderr);
                const body = stdout !== undefined || stderr !== undefined ? [stdout ?? '', stderr ?? ''].filter((s) => s !== '').join('\n') : text;
                const exitCode =
                    status === 'interrupted' || status === 'denied'
                        ? null
                        : isError
                          ? (exitCodeOf(text) ?? 1)
                          : str(tur?.backgroundTaskId) !== undefined
                            ? null
                            : 0;
                fields = { ...fields, output: outputPreview(body, exitCode), facts: shellFacts(body) };
                const changed = obj(tur?.bashEditDiff);
                if (!failed && changed !== undefined) this.commandChanges(changed);
                break;
            }
            case 'agent': {
                const thread = str(tur?.agentId);
                const type = facts.subagentType ?? str(tur?.agentType) ?? 'general-purpose';
                if (thread !== undefined) fields = { ...fields, subagent: { thread, type, steps: num(tur?.totalToolUseCount) ?? null } };
                const total = num(tur?.totalDurationMs);
                if (total !== undefined) fields = { ...fields, durationMs: total };
                if (text !== '') fields = { ...fields, output: outputPreview(text, null) };
                break;
            }
            case 'search': {
                const files = num(tur?.numFiles);
                const matches = str(tur?.mode) === 'content' ? num(tur?.numLines) : undefined;
                if (files !== undefined || matches !== undefined) {
                    fields = { ...fields, facts: { ...(matches !== undefined ? { matches } : {}), ...(files !== undefined ? { files } : {}) } };
                }
                if (text !== '') fields = { ...fields, output: outputPreview(text, null) };
                break;
            }
            case 'question': {
                fields = { ...fields, questions: withAnswers(item.questions, tur?.answers) };
                const answers = obj(tur?.answers);
                const body =
                    answers !== undefined
                        ? Object.entries(answers)
                              .map(([q, a]) => `${q} → ${typeof a === 'string' ? a : JSON.stringify(a)}`)
                              .join('\n')
                        : text;
                if (body !== '') fields = { ...fields, output: outputPreview(body, null) };
                break;
            }
            default:
                if (text !== '') fields = { ...fields, output: outputPreview(text, null) };
        }
        fields = { ...fields, summary: toolSummary(doneFacts, false) };
        this.put(this.tool(fields), offset);
    }

    /**
     * The files one Bash command changed, from its `bashEditDiff` (Claude Code 2.1.x), kept
     * apart from edits (`TurnEndItem.commandFiles`). As surveyed (structure only, 28,702
     * results): `changedFiles` names up to 200 absolute paths, every created and deleted one
     * among them; `createdFiles` and `deletedFiles` (newer) say which; `files` carries the hunks
     * of the first five, each `{filePath, hunks, created?, deleted?}`, every hunk whole; and
     * `files.length + moreFiles` is how many changed in all, more than `changedFiles` names only
     * past its 200. The rest of it (`shared`, `screened`, `unavailable`, `skipped`) says nothing
     * about which files changed. A file's counts come from its hunks, and only when every hunk
     * holds the lines its header counts, so a short one leaves the file uncounted.
     */
    private commandChanges(diff: Json): void {
        const created = new Set(arr(diff.createdFiles).map(str));
        const deleted = new Set(arr(diff.deletedFiles).map(str));
        const counted = new Map<string, { added: number; removed: number }>();
        const named: string[] = [];
        for (const raw of arr(diff.files)) {
            const entry = obj(raw);
            const path = str(entry?.filePath);
            if (entry === undefined || path === undefined) continue;
            named.push(path);
            if (entry.created === true) created.add(path);
            if (entry.deleted === true) deleted.add(path);
            const lines = hunkLines(entry.hunks);
            if (lines !== null) counted.set(path, lines);
        }
        for (const raw of [...arr(diff.changedFiles), ...arr(diff.createdFiles), ...arr(diff.deletedFiles)]) {
            const path = str(raw);
            if (path !== undefined) named.push(path);
        }
        const seen = new Set<string>();
        for (const path of named) {
            if (seen.has(path)) continue;
            seen.add(path);
            const change = created.has(path) ? 'create' : deleted.has(path) ? 'delete' : undefined;
            this.commandFileChanged(this.file(path), { change, lines: counted.get(path) });
        }
        const files = arr(diff.files).length;
        const more = num(diff.moreFiles);
        if (more !== undefined && files + more > seen.size) this.commandFilesUnnamed(files + more - seen.size);
    }

    private resultImages(content: unknown, blockIndex: number, offset: number, facts: SummaryFacts): ImageRef[] {
        const images: ImageRef[] = [];
        const caption =
            facts.tool === 'read'
                ? `Read ${facts.subject ?? 'an image'}`
                : /screenshot|browser|chrome|computer|playwright|puppeteer/i.test(facts.name)
                  ? 'Browser screenshot'
                  : facts.tool === 'mcp'
                    ? `From ${mcpLabel(facts.name)}`
                    : `From ${facts.name}`;
        arr(content).forEach((raw, index) => {
            const item = obj(raw);
            if (item === undefined || str(item.type) !== 'image') return;
            const source = obj(item.source);
            const data = str(source?.data);
            if (data === undefined || str(source?.type) !== 'base64') return;
            const steps: RefStep[] = [
                ['c', blockIndex],
                ['i', index]
            ];
            const ref = imageRefFromBase64(offset, steps, data, str(source?.media_type), caption);
            if (ref !== null) images.push(ref);
        });
        return images;
    }

    // ── system ──────────────────────────────────────────────────────────────────────

    private system(r: Json, offset: number): void {
        const at = timeOf(r.timestamp);
        const id = str(r.uuid) ?? `@${offset}`;
        const content = str(r.content) ?? '';
        switch (str(r.subtype)) {
            case 'turn_duration':
                this.endTurn(at, num(r.durationMs) ?? null, offset);
                return;
            case 'compact_boundary': {
                const meta = obj(r.compactMetadata);
                const pre = num(meta?.preTokens);
                const post = num(meta?.postTokens);
                const text =
                    pre !== undefined && post !== undefined
                        ? `Context compacted · ${tokens(pre)} to ${tokens(post)} tokens`
                        : pre !== undefined
                          ? `Context compacted · ${tokens(pre)} tokens`
                          : 'Context compacted';
                this.notice(id, 'compacted', text, at, offset);
                this.lastCompaction = id;
                return;
            }
            case 'away_summary':
                this.notice(id, 'away-summary', 'While you were away', at, offset, content);
                return;
            case 'informational':
            case 'local_command': {
                const shown = stripTags(content);
                if (shown !== '') this.notice(id, 'info', firstLine(shown), at, offset, shown.includes('\n') ? shown : undefined);
                return;
            }
            default:
                return;
        }
    }

    // ── attachments and the queue ───────────────────────────────────────────────────

    private attachment(r: Json, offset: number): void {
        const a = obj(r.attachment);
        const type = str(a?.type);
        if (a === undefined || type === undefined || !CLAUDE_KEPT_ATTACHMENTS.has(type)) return;
        const at = timeOf(r.timestamp) || timeOf(a.timestamp);
        const id = str(r.uuid) ?? `@${offset}`;
        if (type === 'edited_text_file') {
            const name = str(a.filename);
            this.notice(id, 'edited-by-you', `You edited ${name !== undefined ? basename(name) : 'a file'}`, at, offset);
            return;
        }
        // queued_command: a message that reached the agent mid-turn.
        const origin = obj(a.origin);
        const originKind = str(origin?.kind);
        const prompt = a.prompt;
        const text = contentText(prompt).trim();
        if (originKind === 'peer') {
            const from = str(origin?.name) ?? str(origin?.from) ?? 'Another agent';
            this.put({ kind: 'peer', id, turn: this.currentTurn, at, from, text: str(origin?.body) ?? text }, offset);
            return;
        }
        if (str(a.commandMode) === 'task-notification' || originKind === 'task-notification') {
            const summary = tagText(text, 'summary') ?? 'A background task finished';
            this.notice(id, 'background-task', firstLine(stripTags(summary)), at, offset);
            return;
        }
        if (a.isMeta === true || (originKind !== undefined && originKind !== 'human')) return;
        const images = this.promptImages(prompt, offset, 'a');
        this.dropWaiting(text);
        this.put({ kind: 'prompt', id, turn: this.currentTurn, at, text, images, origin: 'queued', queued: 'delivered' }, offset);
    }

    private queue(r: Json, offset: number): void {
        const at = timeOf(r.timestamp);
        const text = (str(r.content) ?? '').trim();
        switch (str(r.operation)) {
            case 'enqueue': {
                if (text === '') return;
                const id = `@${offset}`;
                this.waiting.push({ id, text });
                this.put({ kind: 'prompt', id, turn: this.currentTurn, at, text, images: [], origin: 'queued', queued: 'waiting' }, offset);
                return;
            }
            case 'remove':
                if (!this.dropWaiting(text)) this.dropOldestWaiting();
                return;
            case 'dequeue':
                this.dropOldestWaiting();
                return;
            case 'popAll':
                while (this.dropOldestWaiting());
                return;
            default:
                return;
        }
    }

    /** Removes the waiting prompt with this text. True when there was one. */
    private dropWaiting(text: string): boolean {
        const index = this.waiting.findIndex((w) => w.text === text);
        if (index === -1) return false;
        const [entry] = this.waiting.splice(index, 1);
        if (entry !== undefined) this.remove(entry.id);
        return true;
    }

    private dropOldestWaiting(): boolean {
        const entry = this.waiting.shift();
        if (entry === undefined) return false;
        this.remove(entry.id);
        return true;
    }
}

// ── helpers ─────────────────────────────────────────────────────────────────────────

/** A tool result's text: its string, or its text items joined. */
function resultText(content: unknown): string {
    if (typeof content === 'string') return content;
    const parts: string[] = [];
    for (const raw of arr(content)) {
        const item = obj(raw);
        if (item !== undefined && str(item.type) === 'text') parts.push(str(item.text) ?? '');
    }
    return parts.join('\n');
}

/**
 * A result's status. Claude Code marks a refused call with an error result in its own words
 * ("The user doesn't want to proceed with this tool use…", or "Permission to use … has been
 * denied" from a permission rule), an interrupted one with `interrupted` on the structured
 * result or the interrupt marker in the text.
 */
function resultStatus(isError: boolean, text: string, structured: Json | undefined): ToolStatus {
    if (structured?.interrupted === true) return 'interrupted';
    if (text.includes(INTERRUPT)) return 'interrupted';
    if (!isError) return 'ok';
    if (text.startsWith("The user doesn't want to proceed") || /^Permission to use .* (?:has been )?denied/.test(text)) return 'denied';
    return 'error';
}

/**
 * The lines a `bashEditDiff` file's hunks add and remove, or null when they cannot be trusted to
 * be all of them: no hunks, or a hunk that holds fewer lines than its `oldLines` and `newLines`
 * count (a cut one, which no record surveyed had).
 */
function hunkLines(hunks: unknown): { added: number; removed: number } | null {
    const list = arr(hunks);
    if (list.length === 0) return null;
    let added = 0;
    let removed = 0;
    for (const raw of list) {
        const hunk = obj(raw);
        if (hunk === undefined) return null;
        let before = 0;
        let after = 0;
        for (const line of arr(hunk.lines)) {
            const mark = str(line)?.[0];
            if (mark === '+') {
                added += 1;
                after += 1;
            } else if (mark === '-') {
                removed += 1;
                before += 1;
            } else if (mark === ' ') {
                before += 1;
                after += 1;
            }
        }
        const oldLines = num(hunk.oldLines);
        const newLines = num(hunk.newLines);
        if ((oldLines !== undefined && before < oldLines) || (newLines !== undefined && after < newLines)) return null;
    }
    return { added, removed };
}

/** "Exit code 2" at the start of a failed Bash result. */
function exitCodeOf(text: string): number | null {
    const m = /^Exit code (\d+)/.exec(text);
    return m === null ? null : Number(m[1]);
}

/** 182000 → "182k". */
function tokens(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
    if (n >= 1000) return `${Math.round(n / 1000)}k`;
    return String(n);
}

