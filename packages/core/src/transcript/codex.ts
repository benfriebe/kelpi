/**
 * Codex's rollout, record by record (CHAT-VIEW.md §1.3, the mapping in §2.5).
 *
 * C4 settled the order of work: the newest format first. From about 0.153 every finished thing
 * is also an `event_msg` / `item_completed` with a typed `item`, and that is the clean source:
 * `UserMessage`, `AgentMessage`, `Reasoning`, `CommandExecution`, `FileChange`, `ImageView`,
 * `Extension`, `SubAgentActivity`, `CollabAgentToolCall`, `ContextCompaction`. The rest of the
 * file (`response_item`, the other `event_msg` kinds) is the model's view and the older
 * format, and is read here only where the items leave a gap or where it is the older format's
 * only source, so nothing is shown twice. T8 finishes the older shapes; the hooks for them are
 * already in place (`!this.sawItems` below), so that work extends this file rather than
 * reshaping it.
 *
 * ## How the two views line up, as surveyed (structure only)
 *
 *   - An `AgentMessage` item and the `response_item` assistant `message` beside it share an
 *     id, and so do a `Reasoning` item and its `response_item` `reasoning`. Either one creates
 *     the item and the other updates it in place, so the order they come in never matters.
 *   - A `UserMessage` item does NOT share an id with the `response_item` user message, which
 *     also carries injected context. Prompts come only from `UserMessage` items, or from the
 *     older `event_msg` / `user_message` in a file that has no items at all.
 *   - Commands run inside the `exec` custom tool, a script that can run several commands, and
 *     each command is its own `CommandExecution` item whose id is not the call's. So the
 *     `exec` call is not an item; it only frames the `ImageView` items that arrive between the
 *     call and its output, whose output holds the pictures, in order.
 *   - `SubAgentActivity` (from `spawn_agent`, `send_message`, `followup_task`),
 *     `CollabAgentToolCall` (from `wait_agent`) and a sleep's `Extension` reuse the call's
 *     `call_id`, arriving after the call and before its output, so the call's running item is
 *     simply updated.
 *   - A compaction is announced up to three times (`compacted`, `context_compacted`,
 *     `ContextCompaction`) and becomes one notice. The `compacted` line carries the whole new
 *     context in `replacement_history` and runs to megabytes; it is read from its first 64 KB
 *     only (`light`), never parsed.
 */

import { diffFromContent, diffFromUnified, diffsFromApplyPatch } from './diff.js';
import { codexQuestions, lineCount, shellFacts } from './facts.js';
import { imageRefFromDataUrl, imageRefFromPath, type RefStep } from './images.js';
import { TRANSCRIPT_LIMITS } from './limits.js';
import { codexLineAction, toolFieldsOf, TranscriptNormaliser, type LineAction, type ToolFields } from './normaliser.js';
import { outputPreview } from './preview.js';
import { codexToolKind, filesSubject, toolSummary, type SummaryFacts } from './summary.js';
import { arr, basename, capUtf8, firstLine, num, obj, resolvePath, str, timeOf, type Json } from './text.js';
import type { ImageRef, ThinkingItem, ToolItem, ToolStatus } from './types.js';

/** The turn a record starts (its `turn_id`), or null. Shared with the window finder. */
export function codexTurnStart(record: unknown): string | null {
    const r = obj(record);
    const payload = obj(r?.payload);
    if (str(r?.type) !== 'event_msg' || str(payload?.type) !== 'task_started') return null;
    return str(payload?.turn_id) ?? null;
}

/** A shell command line from Codex's argv: `[zsh, -lc, script]` shows as the script. */
export function codexCommandLine(command: unknown): string {
    if (typeof command === 'string') return command;
    const argv = arr(command).map((a) => str(a) ?? '');
    if (argv.length >= 3 && /(?:^|\/)(?:ba|z|da|fi)?sh$/.test(argv[0] ?? '') && (argv[1] === '-lc' || argv[1] === '-c')) {
        return argv.slice(2).join(' ');
    }
    return argv.join(' ');
}

function parseArguments(raw: unknown): Json {
    if (typeof raw !== 'string') return obj(raw) ?? {};
    try {
        return obj(JSON.parse(raw)) ?? {};
    } catch {
        return {};
    }
}

/** The text of a content list: `text`, `Text`, `input_text`, `output_text` items joined. */
function itemsText(content: unknown): string {
    if (typeof content === 'string') return content;
    const parts: string[] = [];
    for (const raw of arr(content)) {
        const item = obj(raw);
        const type = str(item?.type);
        if (type === 'text' || type === 'Text' || type === 'input_text' || type === 'output_text') parts.push(str(item?.text) ?? '');
    }
    return parts.join('\n');
}

/**
 * A JSON string value that starts at `from` (just past its opening quote), decoded, or null.
 * The string may be cut off by the prefix; whatever decodes is returned.
 */
function jsonStringAt(text: string, from: number): string | null {
    let end = from;
    while (end < text.length) {
        const ch = text.charCodeAt(end);
        if (ch === 92 /* \ */) end += 2;
        else if (ch === 34 /* " */) break;
        else end += 1;
    }
    let raw = text.slice(from, Math.min(end, text.length));
    for (let attempt = 0; attempt < 6; attempt += 1) {
        try {
            return JSON.parse(`"${raw}"`) as string;
        } catch {
            raw = raw.slice(0, -1);
        }
    }
    return null;
}

interface OpenExec {
    readonly callId: string;
    readonly imageViews: string[];
}

export class CodexNormaliser extends TranscriptNormaliser {
    readonly agent = 'codex' as const;

    /** True once an `item_completed` was read: the older event kinds are then duplicates. */
    private sawItems = false;
    private readonly calls = new Map<string, SummaryFacts>();
    private readonly execs: OpenExec[] = [];
    /**
     * `ImageView` items read with no `exec` call open: a window that started inside a call's
     * frame. The next output with pictures and no call of its own claims them.
     */
    private orphanViews: string[] = [];
    private lastCompaction: string | null = null;

    lineAction(prefix: string): LineAction {
        return codexLineAction(prefix);
    }

    protected override light(prefix: string, offset: number): void {
        // Only a `compacted` line is read light. Its `message` (the summary, empty on recent
        // versions) is taken only when it comes before `replacement_history`, whose nested
        // items could carry a key of the same name.
        const marker = prefix.indexOf('"message":"');
        const history = prefix.indexOf('"replacement_history"');
        const message = marker !== -1 && (history === -1 || marker < history) ? jsonStringAt(prefix, marker + 11) : null;
        const at = timeOf(/"timestamp":"([^"]+)"/.exec(prefix.slice(0, 200))?.[1]);
        this.compaction(at, offset, message ?? undefined);
    }

    record(record: unknown, offset: number): void {
        const r = obj(record);
        if (r === undefined) return;
        const at = timeOf(r.timestamp);
        const payload = obj(r.payload) ?? {};
        switch (str(r.type)) {
            case 'session_meta':
            case 'turn_context': {
                const cwd = str(payload.cwd);
                if (cwd !== undefined && cwd !== '') this.cwd = cwd;
                return;
            }
            case 'event_msg':
                this.event(payload, at, offset);
                return;
            case 'response_item':
                this.response(payload, at, offset);
                return;
            case 'compacted':
                this.compaction(at, offset, str(payload.message));
                return;
            default:
                return;
        }
    }

    /** Adopts the turn a record names when the reader started without one. */
    private adopt(turnId: string | undefined, at: number): void {
        if (turnId === undefined) return;
        if (this.turn === null || this.turn.id === '' || this.turn.id.startsWith('~')) this.seedTurn(turnId, at);
    }

    // ── event_msg ───────────────────────────────────────────────────────────────────

    private event(p: Json, at: number, offset: number): void {
        switch (str(p.type)) {
            case 'task_started':
                this.beginTurn(str(p.turn_id) ?? `@${offset}`, timeOf(p.started_at) || at, offset);
                return;
            case 'task_complete':
                this.adopt(str(p.turn_id), at);
                this.endTurn(at, num(p.duration_ms) ?? null, offset);
                return;
            case 'turn_aborted':
                this.adopt(str(p.turn_id), at);
                this.interruptRunning(offset);
                this.endTurn(at, null, offset, 'interrupted');
                return;
            case 'item_completed':
                this.sawItems = true;
                this.item(obj(p.item) ?? {}, p, at, offset);
                return;
            case 'context_compacted':
                this.compaction(at, offset, undefined);
                return;
            case 'user_message':
                if (!this.sawItems) this.legacyPrompt(p, at, offset);
                return;
            case 'exec_command_end':
                if (!this.sawItems) this.legacyCommandEnd(p, at, offset);
                return;
            case 'patch_apply_end':
                if (!this.sawItems) this.fileChanges(str(p.call_id) ?? `@${offset}`, obj(p.changes) ?? {}, p.success === false ? 'error' : 'ok', at, offset);
                return;
            default:
                return;
        }
    }

    private item(it: Json, p: Json, at: number, offset: number): void {
        const turnId = str(p.turn_id);
        this.adopt(turnId, at);
        // Never inside an exec call's frame, whose pictures arrive with its output.
        if (this.execs.length === 0) this.cut(offset);
        const started = num(p.started_at_ms);
        const completed = num(p.completed_at_ms);
        const itemAt = started ?? at;
        const duration = started !== undefined && completed !== undefined && completed >= started ? completed - started : null;
        const id = str(it.id) ?? `@${offset}`;
        switch (str(it.type)) {
            case 'UserMessage': {
                const images: ImageRef[] = [];
                arr(it.content).forEach((raw, index) => {
                    const c = obj(raw);
                    const type = str(c?.type);
                    const steps: RefStep[] = [['u', index]];
                    const url = str(c?.image_url);
                    const path = str(c?.path);
                    const ref =
                        type === 'image' && url !== undefined
                            ? imageRefFromDataUrl(offset, steps, url, 'Pasted')
                            : type === 'local_image' && path !== undefined
                              ? imageRefFromPath(offset, steps, path, 'Pasted')
                              : null;
                    if (ref !== null) images.push(ref);
                });
                this.put({ kind: 'prompt', id, turn: this.currentTurn, at: itemAt, text: itemsText(it.content).trim(), images, origin: 'typed' }, offset);
                return;
            }
            case 'AgentMessage':
                this.put(this.agentText(id, itemsText(it.content), this.get(id)?.at ?? itemAt), offset);
                return;
            case 'Reasoning': {
                const summary = arr(it.summary_text).map((s) => str(s) ?? str(obj(s)?.text) ?? '').filter((s) => s.trim() !== '');
                this.thinking(id, itemAt, duration, summary.length > 0 ? summary.join('\n\n') : null, offset);
                return;
            }
            case 'CommandExecution':
                this.command(id, it, itemAt, duration, offset);
                return;
            case 'FileChange': {
                const status = str(it.status);
                this.fileChanges(id, obj(it.changes) ?? {}, status === 'failed' ? 'error' : status === 'declined' ? 'denied' : 'ok', itemAt, offset, duration);
                return;
            }
            case 'ImageView': {
                const path = str(it.path) ?? '';
                const file = this.file(path);
                this.notePath(file.path);
                this.put(
                    this.tool({
                        id,
                        at: itemAt,
                        tool: 'image-view',
                        name: 'view_image',
                        summary: toolSummary({ tool: 'image-view', name: 'view_image', subject: basename(file.path) }, false),
                        status: 'ok',
                        durationMs: duration,
                        file
                    }),
                    offset
                );
                const open = this.execs[this.execs.length - 1];
                if (open !== undefined) open.imageViews.push(id);
                else this.orphanViews.push(id);
                return;
            }
            case 'Extension':
                this.extension(id, it, itemAt, duration, offset);
                return;
            case 'SubAgentActivity':
            case 'CollabAgentToolCall':
                this.agentActivity(id, it, itemAt, offset);
                return;
            case 'ContextCompaction':
                this.compaction(itemAt, offset, undefined);
                return;
            case 'EnteredReviewMode':
                this.notice(id, 'info', 'Review started', itemAt, offset);
                return;
            case 'ExitedReviewMode':
                this.notice(id, 'info', 'Review finished', itemAt, offset);
                return;
            default:
                return;
        }
    }

    private thinking(id: string, at: number, durationMs: number | null, text: string | null, offset: number): void {
        const previous = this.get<ThinkingItem>(id);
        const item: ThinkingItem = {
            kind: 'thinking',
            id,
            turn: previous?.turn ?? this.currentTurn,
            at: previous?.at ?? at,
            durationMs: durationMs ?? previous?.durationMs ?? null,
            text: text !== null ? capUtf8(text, TRANSCRIPT_LIMITS.agentTextBytes).text : (previous?.text ?? null)
        };
        this.put(item, offset);
    }

    private command(id: string, it: Json, at: number, duration: number | null, offset: number): void {
        const line = codexCommandLine(it.command);
        const cwd = str(it.cwd) ?? null;
        const parsed = arr(it.parsed_cmd)
            .map(obj)
            .filter((c): c is Json => c !== undefined);
        const types = new Set(parsed.map((c) => str(c.type)));
        const status = commandStatus(str(it.status), num(it.exit_code));
        const exitCode = num(it.exit_code) ?? null;
        const outputText = str(it.aggregated_output) ?? [str(it.stdout) ?? '', str(it.stderr) ?? ''].filter((s) => s !== '').join('\n');
        const secs = num(obj(it.duration)?.secs);
        const nanos = num(obj(it.duration)?.nanos);
        const durationMs = secs !== undefined ? Math.round(secs * 1000 + (nanos ?? 0) / 1e6) : duration;
        const command = capUtf8(line, TRANSCRIPT_LIMITS.commandBytes).text;

        let fields: ToolFields;
        if (parsed.length > 0 && types.size === 1 && types.has('read')) {
            const paths = parsed.map((c) => resolvePath(cwd ?? this.cwd, str(c.path) ?? str(c.name) ?? ''));
            for (const p of paths) this.notePath(p);
            const facts: SummaryFacts = { tool: 'read', name: 'exec', subject: filesSubject(paths) };
            fields = {
                id,
                at,
                tool: 'read',
                name: 'exec',
                summary: toolSummary(facts, false),
                status,
                durationMs,
                command,
                file: paths.length === 1 && paths[0] !== undefined ? this.file(paths[0]) : undefined,
                output: status === 'ok' ? undefined : outputPreview(outputText, exitCode)
            };
        } else if (parsed.length > 0 && types.size === 1 && (types.has('search') || types.has('list_files'))) {
            const first = parsed[0] as Json;
            const listing = types.has('list_files');
            const path = str(first.path);
            const facts: SummaryFacts = {
                tool: 'search',
                name: 'exec',
                listing,
                ...(str(first.query) !== undefined ? { query: str(first.query) as string } : {}),
                ...(path !== undefined ? { subject: basename(path) } : {})
            };
            // rg exits 1 when nothing matched; anything else that failed counted nothing.
            const found = exitCode === 0 ? lineCount(outputText) : exitCode === 1 ? 0 : undefined;
            const counted = found === undefined ? undefined : listing ? { files: found } : { matches: found };
            fields = { id, at, tool: 'search', name: 'exec', summary: toolSummary(facts, false), status, durationMs, command, output: outputPreview(outputText, exitCode), facts: counted };
        } else {
            const facts: SummaryFacts = { tool: 'shell', name: 'exec', command: line };
            fields = { id, at, tool: 'shell', name: 'exec', summary: toolSummary(facts, false), status, durationMs, command, output: outputPreview(outputText, exitCode), facts: shellFacts(outputText) };
        }
        this.put(this.tool(fields), offset);
    }

    private fileChanges(id: string, changes: Json, status: ToolStatus, at: number, offset: number, durationMs: number | null = null): void {
        Object.entries(changes).forEach(([path, raw], index) => {
            const change = obj(raw) ?? {};
            const type = str(change.type);
            const absolute = resolvePath(this.cwd, path);
            const moveTo = str(change.move_path);
            const target = moveTo !== undefined ? resolvePath(this.cwd, moveTo) : absolute;
            const content = str(change.content) ?? '';
            const diff =
                type === 'add'
                    ? diffFromContent(target, content, 'create')
                    : type === 'delete'
                      ? diffFromContent(target, content, 'delete')
                      : diffFromUnified(target, str(change.unified_diff) ?? '', moveTo !== undefined ? 'move' : 'edit');
            const facts: SummaryFacts = {
                tool: type === 'add' ? 'write' : 'edit',
                name: 'apply_patch',
                subject: basename(target),
                created: type === 'add',
                deleted: type === 'delete',
                moved: moveTo !== undefined
            };
            const file = this.file(target);
            this.notePath(absolute);
            this.notePath(target);
            this.put(
                this.tool({
                    id: index === 0 ? id : `${id}:${index}`,
                    at,
                    tool: facts.tool,
                    name: 'apply_patch',
                    summary: toolSummary(facts, status === 'running'),
                    status,
                    durationMs,
                    file,
                    diff
                }),
                offset
            );
            if (status === 'ok') this.fileChanged(file);
        });
    }

    private extension(id: string, it: Json, at: number, duration: number | null, offset: number): void {
        const kind = str(it.kind) ?? 'extension';
        const existing = this.get<ToolItem>(id);
        if (kind === 'web.search') {
            const query = str(it.query) ?? str(obj(it.action)?.query) ?? str(arr(obj(it.action)?.queries)[0]);
            const results = arr(it.results)
                .map(obj)
                .filter((r): r is Json => r !== undefined)
                .map((r) => `${str(r.title) ?? ''} ${str(r.url) ?? ''}`.trim());
            const facts: SummaryFacts = { tool: 'fetch', name: 'web_search', webSearch: true, ...(query !== undefined ? { query } : {}) };
            this.put(
                this.tool({
                    id,
                    at,
                    tool: 'fetch',
                    name: 'web_search',
                    summary: toolSummary(facts, false),
                    status: 'ok',
                    durationMs: duration,
                    output: results.length > 0 ? outputPreview(results.join('\n'), null) : undefined
                }),
                offset
            );
            return;
        }
        const waited = num(it.durationMs) ?? duration;
        const summary = kind === 'clock.sleep' && waited !== null ? `Waited ${Math.max(1, Math.round(waited / 1000))}s` : `Used ${kind}`;
        const base: ToolFields = existing !== undefined ? toolFieldsOf(existing) : { id, at, tool: 'other', name: kind === 'clock.sleep' ? 'sleep' : kind, summary, status: 'ok' };
        this.put(this.tool({ ...base, summary, status: 'ok', durationMs: waited }), offset);
    }

    private agentActivity(id: string, it: Json, at: number, offset: number): void {
        const existing = this.get<ToolItem>(id);
        const thread = str(it.agent_thread_id) ?? str(arr(it.receiver_thread_ids)[0]);
        const path = str(it.agent_path) ?? '';
        const type = path !== '' ? basename(path) : 'subagent';
        const kind = str(it.kind);
        const tool = str(it.tool);
        const base: ToolFields =
            existing !== undefined
                ? toolFieldsOf(existing)
                : {
                      id,
                      at,
                      tool: 'agent',
                      name: tool ?? 'spawn_agent',
                      summary: toolSummary({ tool: 'agent', name: tool ?? 'spawn_agent', description: tool === 'wait_agent' ? 'Waiting for agents' : type }, false),
                      status: 'ok'
                  };
        const done = kind === 'completed' || str(it.status) === 'completed';
        const facts = this.calls.get(id) ?? { tool: 'agent' as const, name: base.name, description: type };
        this.put(
            this.tool({
                ...base,
                status: done ? 'ok' : base.status,
                summary: done ? toolSummary(facts, false) : base.summary,
                subagent: thread !== undefined ? { thread, type, steps: null } : base.subagent
            }),
            offset
        );
    }

    // ── response_item ───────────────────────────────────────────────────────────────

    private response(p: Json, at: number, offset: number): void {
        switch (str(p.type)) {
            case 'message': {
                if (str(p.role) !== 'assistant') return;
                const id = str(p.id) ?? `@${offset}`;
                const existing = this.get(id);
                this.put(this.agentText(id, itemsText(p.content), existing?.at ?? at), offset);
                return;
            }
            case 'reasoning': {
                const id = str(p.id) ?? `@${offset}`;
                const summary = arr(p.summary)
                    .map((s) => str(obj(s)?.text) ?? '')
                    .filter((s) => s.trim() !== '');
                this.thinking(id, at, null, summary.length > 0 ? summary.join('\n\n') : null, offset);
                return;
            }
            case 'function_call':
            case 'custom_tool_call':
                this.call(p, at, offset);
                return;
            case 'function_call_output':
            case 'custom_tool_call_output':
                this.output(p, at, offset);
                return;
            case 'web_search_call': {
                if (this.sawItems) return;
                const query = str(obj(p.action)?.query);
                const facts: SummaryFacts = { tool: 'fetch', name: 'web_search', webSearch: true, ...(query !== undefined ? { query } : {}) };
                const id = str(p.id) ?? `@${offset}`;
                this.put(this.tool({ id, at, tool: 'fetch', name: 'web_search', summary: toolSummary(facts, false), status: 'ok' }), offset);
                return;
            }
            case 'agent_message': {
                const id = str(p.id) ?? `@${offset}`;
                const author = str(p.author) ?? 'Another agent';
                this.put({ kind: 'peer', id, turn: this.currentTurn, at, from: basename(author) || author, text: itemsText(p.content) }, offset);
                return;
            }
            default:
                return;
        }
    }

    private call(p: Json, at: number, offset: number): void {
        const callId = str(p.call_id) ?? str(p.id) ?? `@${offset}`;
        const name = str(p.name) ?? 'tool';
        const custom = str(p.type) === 'custom_tool_call';
        if (custom && name === 'exec') {
            // A script that runs commands; its commands arrive as items (see the file comment).
            this.execs.push({ callId, imageViews: [] });
            if (this.execs.length > 64) this.execs.shift();
            return;
        }
        if (!custom && name === 'wait') return; // the exec tool's own polling of a running script
        const args = custom ? {} : parseArguments(p.arguments);
        const input = custom ? (str(p.input) ?? '') : '';
        const kind = codexToolKind(name);

        if (name === 'apply_patch') {
            const patch = input !== '' ? input : (str(args.input) ?? str(args.patch) ?? '');
            const files = diffsFromApplyPatch(patch);
            files.forEach((f, index) => {
                const target = resolvePath(this.cwd, f.path);
                const file = this.file(target);
                this.notePath(target);
                const facts: SummaryFacts = { tool: f.change === 'create' ? 'write' : 'edit', name, subject: basename(target), created: f.change === 'create', deleted: f.change === 'delete', moved: f.change === 'move' };
                this.put(
                    this.tool({ id: index === 0 ? callId : `${callId}:${index}`, at, tool: facts.tool, name, summary: toolSummary(facts, true), status: 'running', file, diff: { ...f.diff, path: target } }),
                    offset
                );
            });
            this.calls.set(callId, { tool: 'edit', name });
            return;
        }

        let facts: SummaryFacts = { tool: kind, name };
        let command: string | undefined;
        let file: ToolItem['file'];
        let questions: ToolItem['questions'];
        switch (kind) {
            case 'shell': {
                const line = str(args.cmd) ?? codexCommandLine(args.command);
                command = capUtf8(line, TRANSCRIPT_LIMITS.commandBytes).text;
                facts = { ...facts, command: line };
                break;
            }
            case 'agent': {
                const target = str(args.target);
                const description = name === 'spawn_agent' ? (str(args.task_name) ?? firstLine(str(args.message) ?? '')) : name;
                facts = { ...facts, description, ...(target !== undefined ? { subject: basename(target) || target } : {}) };
                break;
            }
            case 'question':
                facts = { ...facts, questions: arr(args.questions).length || 1 };
                questions = codexQuestions(args);
                break;
            case 'fetch': {
                const query = str(args.query);
                facts = { ...facts, webSearch: true, ...(query !== undefined ? { query } : {}) };
                break;
            }
            case 'image-view': {
                const path = str(args.path);
                if (path !== undefined) {
                    file = this.file(path);
                    this.notePath(file.path);
                    facts = { ...facts, subject: basename(file.path) };
                }
                break;
            }
            default:
                break;
        }
        this.calls.set(callId, facts);
        if (this.calls.size > 4000) {
            const oldest = this.calls.keys().next().value;
            if (oldest !== undefined) this.calls.delete(oldest);
        }
        this.put(this.tool({ id: callId, at, tool: kind, name, summary: toolSummary(facts, true), status: 'running', command, file, questions }), offset);
    }

    private output(p: Json, at: number, offset: number): void {
        const callId = str(p.call_id) ?? '';
        const out = p.output;
        const pictures: { index: number; url: string }[] = [];
        arr(out).forEach((raw, index) => {
            const item = obj(raw);
            const url = str(item?.image_url);
            if (str(item?.type) === 'input_image' && url !== undefined) pictures.push({ index, url });
        });

        const execIndex = this.execs.findIndex((e) => e.callId === callId);
        const orphaned = execIndex === -1 && pictures.length > 0 && this.orphanViews.length > 0 && this.get(callId) === undefined;
        if (execIndex !== -1 || orphaned) {
            const [exec] = execIndex !== -1 ? this.execs.splice(execIndex, 1) : [{ callId, imageViews: this.orphanViews }];
            if (orphaned) this.orphanViews = [];
            const views = exec?.imageViews ?? [];
            const leftover: ImageRef[] = [];
            pictures.forEach((picture, k) => {
                const viewId = views[k];
                const view = this.get<ToolItem>(viewId);
                const caption = view?.file !== undefined ? `Read ${basename(view.file.path)}` : 'From exec';
                const ref = imageRefFromDataUrl(offset, [['o', picture.index]], picture.url, caption);
                if (ref === null) return;
                if (view?.kind === 'tool') this.put(this.tool({ ...toolFieldsOf(view), images: [...view.images, ref] }), offset);
                else leftover.push(ref);
            });
            if (leftover.length > 0) {
                this.put(
                    this.tool({ id: callId, at, tool: 'other', name: 'exec', summary: toolSummary({ tool: 'other', name: 'exec' }, false), status: 'ok', images: leftover }),
                    offset
                );
            }
            return;
        }

        const item = this.get<ToolItem>(callId);
        if (item?.kind !== 'tool') return;
        const facts = this.calls.get(callId) ?? { tool: item.tool, name: item.name };
        this.calls.delete(callId);
        const text = typeof out === 'string' ? out : itemsText(out);
        const images = pictures
            .map((picture) => imageRefFromDataUrl(offset, [['o', picture.index]], picture.url, `From ${item.name}`))
            .filter((ref): ref is ImageRef => ref !== null);
        const exitCode = item.tool === 'shell' ? legacyExitCode(text) : null;
        const status: ToolStatus = item.status === 'running' || item.status === 'pending-permission' ? (exitCode !== null && exitCode !== 0 ? 'error' : 'ok') : item.status;
        let fields: ToolFields = {
            ...toolFieldsOf(item),
            // An item that already finished the call (a sleep's `Extension`) wrote the better line.
            summary: item.status === 'running' ? toolSummary(facts, false) : item.summary,
            status,
            durationMs: item.durationMs ?? (item.at > 0 && at >= item.at ? at - item.at : null),
            images: [...item.images, ...images]
        };
        if (item.tool === 'shell' || item.tool === 'question' || item.tool === 'mcp' || item.tool === 'other') {
            if (text !== '' && item.output === undefined) fields = { ...fields, output: outputPreview(text, exitCode) };
            if (item.tool === 'shell' && text !== '' && item.facts === undefined) fields = { ...fields, facts: shellFacts(text) };
        }
        if (item.tool === 'edit' || item.tool === 'write') {
            // An apply_patch call: every file it named is finished together.
            for (let index = 0; ; index += 1) {
                const id = index === 0 ? callId : `${callId}:${index}`;
                const part = this.get<ToolItem>(id);
                if (part?.kind !== 'tool') break;
                const partFacts: SummaryFacts = { tool: part.tool, name: part.name, subject: part.file !== undefined ? basename(part.file.path) : '', created: part.diff?.change === 'create', deleted: part.diff?.change === 'delete', moved: part.diff?.change === 'move' };
                this.put(this.tool({ ...toolFieldsOf(part), status, summary: toolSummary(partFacts, false), durationMs: fields.durationMs }), offset);
                if (status === 'ok' && part.file !== undefined) this.fileChanged(part.file);
            }
            return;
        }
        this.put(this.tool(fields), offset);
    }

    // ── the older format (T8 extends these) ─────────────────────────────────────────

    private legacyPrompt(p: Json, at: number, offset: number): void {
        const images: ImageRef[] = [];
        arr(p.images).forEach((raw, index) => {
            const url = str(raw);
            const ref = url === undefined ? null : imageRefFromDataUrl(offset, [['m', index]], url, 'Pasted');
            if (ref !== null) images.push(ref);
        });
        arr(p.local_images).forEach((raw, index) => {
            const path = str(raw);
            const ref = path === undefined ? null : imageRefFromPath(offset, [['l', index]], path, 'Pasted');
            if (ref !== null) images.push(ref);
        });
        const text = (str(p.message) ?? '').trim();
        if (text === '' && images.length === 0) return;
        this.put({ kind: 'prompt', id: `@${offset}`, turn: this.currentTurn, at, text, images, origin: 'typed' }, offset);
    }

    private legacyCommandEnd(p: Json, at: number, offset: number): void {
        const callId = str(p.call_id);
        const item = this.get<ToolItem>(callId);
        if (item?.kind !== 'tool') return;
        const exitCode = num(p.exit_code) ?? null;
        const text = str(p.aggregated_output) ?? [str(p.stdout) ?? '', str(p.stderr) ?? ''].filter((s) => s !== '').join('\n');
        const secs = num(obj(p.duration)?.secs);
        const nanos = num(obj(p.duration)?.nanos);
        this.put(
            this.tool({
                ...toolFieldsOf(item),
                summary: toolSummary(this.calls.get(item.id) ?? { tool: item.tool, name: item.name, command: item.command ?? '' }, false),
                status: exitCode !== null && exitCode !== 0 ? 'error' : 'ok',
                durationMs: secs !== undefined ? Math.round(secs * 1000 + (nanos ?? 0) / 1e6) : at - item.at,
                output: outputPreview(text, exitCode),
                facts: shellFacts(text)
            }),
            offset
        );
    }

    // ── compaction ──────────────────────────────────────────────────────────────────

    /** One notice per compaction, however many of its three records arrive. */
    private compaction(at: number, offset: number, message: string | undefined): void {
        const last = this.get(this.lastCompaction ?? undefined);
        if (last?.kind === 'notice' && this.lastId() === last.id) {
            if (message !== undefined && message.trim() !== '' && last.detail === undefined) {
                this.notice(last.id, 'compacted', last.text, last.at, offset, message);
            }
            return;
        }
        const id = `@${offset}`;
        this.notice(id, 'compacted', 'Context compacted', at, offset, message !== undefined && message.trim() !== '' ? message : undefined);
        this.lastCompaction = id;
    }
}

function commandStatus(status: string | undefined, exitCode: number | undefined): ToolStatus {
    switch (status) {
        case 'failed':
            return 'error';
        case 'declined':
            return 'denied';
        case 'in_progress':
            return 'running';
        default:
            return exitCode !== undefined && exitCode !== 0 ? 'error' : 'ok';
    }
}

/** The exit code in an older shell call's output text ("Exit code: 1", "Process exited with code 1"). */
function legacyExitCode(text: string): number | null {
    const m = /(?:Exit code|exited with code)[:\s]+(-?\d+)/.exec(text.slice(0, 512));
    return m === null ? null : Number(m[1]);
}
