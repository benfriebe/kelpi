/**
 * Synthetic transcripts, in every shape CHAT-VIEW.md §1 describes, for tests and scenarios.
 *
 * Nothing here is copied from a real transcript. The shapes (record types, key names and key
 * ORDER, which the prefix classifier depends on) follow the structural survey in §1 and
 * appendix A; every word, path, id and picture is invented, in the "paddock" world the phase 1
 * docs use. The pictures are real PNGs drawn by `../icon/png.ts`, so a thumbnailer can decode
 * them.
 *
 * Two builders write records one call at a time, keeping a clock, ids and the `parentUuid`
 * chain:
 *
 *     const c = new ClaudeTranscriptBuilder();
 *     c.prompt('Label each paddock on the grazing map');
 *     const { toolIds } = c.reply([{ type: 'thinking', text: '…' }, { type: 'tool_use', name: 'Read', input: { file_path: '/…' } }]);
 *     c.results([{ toolId: toolIds[0], content: '…', toolUseResult: { … } }]);
 *     c.turnDuration();
 *
 * and `claudeScenario()` / `codexScenario()` use them to write one transcript holding every
 * shape at least once. `writeLargeClaudeTranscript` and `writeLargeCodexTranscript` stream a
 * file of any size for the performance gate without holding it in memory.
 *
 * Node only (the PNG encoder uses `node:zlib`, the writers `node:fs`).
 */

import { createWriteStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';

import { encodePng } from '../icon/png.js';

// ── pictures ────────────────────────────────────────────────────────────────────────

/** A real PNG of `width` by `height`: a green and gold gradient, like a paddock at dusk. */
export function paddockPng(width = 64, height = 40): Buffer {
    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const i = (y * width + x) * 4;
            rgba[i] = Math.round((x / Math.max(1, width - 1)) * 200);
            rgba[i + 1] = 120 + Math.round((y / Math.max(1, height - 1)) * 100);
            rgba[i + 2] = 40;
            rgba[i + 3] = 255;
        }
    }
    return encodePng(width, height, rgba);
}

/**
 * A PNG padded to about `bytes` with a private ancillary chunk, so an image line reaches the
 * sizes the survey found (p50 140 KB of base64) without drawing a large picture.
 */
export function paddedPng(bytes: number, width = 64, height = 40): Buffer {
    const png = paddockPng(width, height);
    const pad = Math.max(0, bytes - png.length - 12);
    if (pad === 0) return png;
    // Insert a "paDd" chunk (ancillary, private: decoders skip it) before IEND.
    const iend = png.length - 12;
    const chunk = Buffer.alloc(12 + pad);
    chunk.writeUInt32BE(pad, 0);
    chunk.write('paDd', 4, 'latin1');
    for (let i = 0; i < pad; i += 1) chunk[8 + i] = 0x61 + (i % 26);
    chunk.writeUInt32BE(0, 8 + pad); // the CRC is not checked by anything here
    return Buffer.concat([png.subarray(0, iend), chunk, png.subarray(iend)]);
}

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

// ── shared ──────────────────────────────────────────────────────────────────────────

function hex(n: number, width: number): string {
    return n.toString(16).padStart(width, '0').slice(-width);
}

/** Eight hex digits from a seed string (FNV-1a), so builders with different seeds never share ids. */
function seedHex(seed: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < seed.length; i += 1) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193) >>> 0;
    return hex(h, 8);
}

/** Deterministic text of about `bytes`, for outputs and noise. */
export function filler(bytes: number, word = 'paddock'): string {
    if (bytes <= 0) return '';
    const unit = `${word} `;
    return unit.repeat(Math.ceil(bytes / unit.length)).slice(0, bytes);
}

/** Lines of fake command output, numbered so a preview's head and tail are recognisable. */
export function outputLines(count: number, label = 'grazing'): string {
    const out: string[] = [];
    for (let i = 1; i <= count; i += 1) out.push(`${label} line ${i}`);
    return out.join('\n');
}

export interface FixtureOptions {
    /** Epoch ms of the first record. */
    readonly start?: number;
    /** A letter or two that makes this builder's ids differ from another's. */
    readonly seed?: string;
    readonly cwd?: string;
}

const DEFAULT_START = Date.UTC(2026, 10, 30, 9, 0, 0);
const DEFAULT_CWD = '/Users/drover/paddock-map';

// ── Claude Code ─────────────────────────────────────────────────────────────────────

export type ClaudeBlock =
    | { readonly type: 'text'; readonly text: string }
    | { readonly type: 'thinking'; readonly text: string; readonly durationMs?: number }
    | { readonly type: 'tool_use'; readonly name: string; readonly input: Record<string, unknown>; readonly id?: string };

export interface ClaudeResult {
    readonly toolId: string;
    /** A string, or a list of `text` / `image` items. */
    readonly content?: string | readonly Record<string, unknown>[];
    readonly isError?: boolean;
    readonly toolUseResult?: unknown;
}

export interface ClaudeBuilderOptions extends FixtureOptions {
    readonly sessionId?: string;
    readonly version?: string;
    /** A subagent file: every record `isSidechain: true` with this `agentId`. */
    readonly agentId?: string;
}

export class ClaudeTranscriptBuilder {
    readonly lines: string[] = [];
    readonly sessionId: string;
    readonly cwd: string;
    private clock: number;
    private counter = 0;
    private parent: string | null = null;
    private promptId: string | null = null;
    private readonly seed: string;
    private readonly version: string;
    private readonly agentId: string | undefined;
    /** tool_use id to the uuid of the record that carried it, for branching results. */
    private readonly callRecords = new Map<string, string>();

    constructor(options: ClaudeBuilderOptions = {}) {
        this.clock = options.start ?? DEFAULT_START;
        this.seed = options.seed ?? 'a';
        this.cwd = options.cwd ?? DEFAULT_CWD;
        this.sessionId = options.sessionId ?? `${seedHex(this.seed)}-0000-4000-8000-000000000001`;
        this.version = options.version ?? '2.1.300';
        this.agentId = options.agentId;
    }

    /** Advances the clock. */
    tick(ms = 1000): this {
        this.clock += ms;
        return this;
    }

    get now(): number {
        return this.clock;
    }

    uuid(): string {
        this.counter += 1;
        return `${seedHex(this.seed)}-${hex(this.counter >> 16, 4)}-4000-8000-${hex(this.counter, 12)}`;
    }

    private iso(): string {
        return new Date(this.clock).toISOString();
    }

    private tail(): Record<string, unknown> {
        return { userType: 'external', entrypoint: 'cli', cwd: this.cwd, sessionId: this.sessionId, version: this.version, gitBranch: 'main' };
    }

    private envelope(): Record<string, unknown> {
        const head: Record<string, unknown> = { parentUuid: this.parent, isSidechain: this.agentId !== undefined };
        return head;
    }

    /** Any record, as given. */
    raw(record: unknown): this {
        this.lines.push(JSON.stringify(record));
        return this;
    }

    /** Any line, as given (a torn line, say). */
    rawLine(line: string): this {
        this.lines.push(line);
        return this;
    }

    /** A record Chat never reads. `api-request-blob` repeats content, so it can be made large. */
    noise(type = 'api-request-blob', bytes = 2048): this {
        switch (type) {
            case 'api-request-blob':
                return this.raw({ type, sessionId: this.sessionId, hash: hex(this.counter + 7, 16), blob: filler(bytes, 'request') });
            case 'data-flow-records':
                return this.raw({ type, v: 1, sessionId: this.sessionId, records: [{ kind: 'read', bytes }], pad: filler(bytes, 'flow') });
            case 'file-history-snapshot':
                return this.raw({ type, messageId: this.uuid(), snapshot: { trackedFileBackups: {}, timestamp: this.iso() }, isSnapshotUpdate: false });
            default:
                return this.raw({ type, sessionId: this.sessionId, pad: filler(bytes, 'noise') });
        }
    }

    /** An attachment Chat never reads (a file body, a tool listing). */
    noiseAttachment(kind = 'deferred_tools_record', bytes = 4096): this {
        const uuid = this.uuid();
        return this.raw({ ...this.envelope(), attachment: { type: kind, entries: [filler(bytes, 'tool')] }, type: 'attachment', uuid, timestamp: this.iso(), ...this.tail() });
    }

    title(text: string): this {
        return this.raw({ type: 'ai-title', aiTitle: text, sessionId: this.sessionId });
    }

    lastPrompt(): this {
        return this.raw({ type: 'last-prompt', lastPrompt: 'x', leafUuid: this.parent, sessionId: this.sessionId });
    }

    private user(content: unknown, extra: Record<string, unknown> = {}, after: Record<string, unknown> = {}): string {
        const uuid = this.uuid();
        this.raw({
            ...this.envelope(),
            ...(this.promptId !== null ? { promptId: this.promptId } : {}),
            ...(this.agentId !== undefined ? { agentId: this.agentId } : {}),
            type: 'user',
            message: { role: 'user', content },
            ...extra,
            uuid,
            timestamp: this.iso(),
            ...after,
            ...this.tail()
        });
        this.parent = uuid;
        return uuid;
    }

    /** Your prompt. Images are PNG bytes pasted with it. */
    prompt(
        text: string,
        options: { readonly images?: readonly Uint8Array[]; readonly promptSource?: string; readonly turnOrigin?: string } = {}
    ): string {
        this.tick(4000);
        this.promptId = this.uuid();
        const images = options.images ?? [];
        const content =
            images.length === 0
                ? text
                : [...images.map((png) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64(png) } })), { type: 'text', text }];
        return this.user(content, {}, {
            ...(images.length > 0 ? { imagePasteIds: images.map((_, i) => i + 1) } : {}),
            promptSource: options.promptSource ?? 'typed',
            turnOrigin: options.turnOrigin ?? 'human',
            origin: { kind: 'human' }
        });
    }

    /** A user string Claude Code injected (`isMeta`). */
    meta(text: string): string {
        return this.user(text, { isMeta: true });
    }

    /** A user string wrapped in a tag (`<system-reminder>`, `<local-command-caveat>`). */
    tagged(tag: string, text: string, meta = false): string {
        return this.user(`<${tag}>${text}</${tag}>`, meta ? { isMeta: true } : {});
    }

    /**
     * One assistant reply, one record per block, every record sharing the `message.id`
     * (§1.2): the shape the reducer has to put back together.
     */
    reply(blocks: readonly ClaudeBlock[], options: { readonly stopReason?: string } = {}): { readonly messageId: string; readonly toolIds: string[]; readonly uuids: string[] } {
        this.counter += 1;
        const messageId = `msg_${this.seed}${hex(this.counter, 20)}`;
        const toolIds: string[] = [];
        const uuids: string[] = [];
        blocks.forEach((block, index) => {
            this.tick(block.type === 'thinking' ? (block.durationMs ?? 1500) : 800);
            const last = index === blocks.length - 1;
            let content: Record<string, unknown>;
            if (block.type === 'text') content = { type: 'text', text: block.text };
            else if (block.type === 'thinking') content = { type: 'thinking', thinking: block.text, signature: filler(96, 'sig') };
            else {
                const id = block.id ?? `toolu_${this.seed}${hex(this.counter * 100 + index, 22)}`;
                toolIds.push(id);
                content = { type: 'tool_use', id, name: block.name, input: block.input, caller: { type: 'direct' } };
            }
            const uuid = this.uuid();
            uuids.push(uuid);
            if (block.type === 'tool_use') this.callRecords.set(toolIds[toolIds.length - 1] as string, uuid);
            this.raw({
                ...this.envelope(),
                message: {
                    model: 'claude-opus-4-1',
                    id: messageId,
                    type: 'message',
                    role: 'assistant',
                    content: [content],
                    stop_reason: last ? (options.stopReason ?? (block.type === 'tool_use' ? 'tool_use' : 'end_turn')) : null,
                    stop_sequence: null,
                    usage: { input_tokens: 12, output_tokens: 34 }
                },
                requestId: `req_${hex(this.counter, 12)}`,
                ...(this.agentId !== undefined ? { agentId: this.agentId } : {}),
                type: 'assistant',
                uuid,
                timestamp: this.iso(),
                ...(block.type === 'thinking' ? { thinkingDurationMs: block.durationMs ?? 1500 } : {}),
                ...this.tail()
            });
            this.parent = uuid;
        });
        return { messageId, toolIds, uuids };
    }

    /**
     * Tool results, one user record each. Each record's `parentUuid` is the record that
     * carried its call, so parallel calls branch the chain the way §1.2 found.
     */
    results(results: readonly ClaudeResult[]): string[] {
        const out: string[] = [];
        for (const r of results) {
            this.tick(1200);
            this.parent = this.callRecords.get(r.toolId) ?? this.parent;
            const block: Record<string, unknown> = { tool_use_id: r.toolId, type: 'tool_result', content: r.content ?? '' };
            if (r.isError === true) block.is_error = true;
            out.push(
                this.user([block], {}, {
                    ...(r.toolUseResult !== undefined ? { toolUseResult: r.toolUseResult } : {}),
                    sourceToolAssistantUUID: this.callRecords.get(r.toolId) ?? null
                })
            );
        }
        return out;
    }

    private system(subtype: string, fields: Record<string, unknown>, parent: string | null = this.parent): string {
        const uuid = this.uuid();
        this.raw({ parentUuid: parent, isSidechain: this.agentId !== undefined, type: 'system', subtype, ...fields, uuid, timestamp: this.iso(), ...this.tail() });
        this.parent = uuid;
        return uuid;
    }

    turnDuration(durationMs = 95_000, messageCount = 12): string {
        this.tick(200);
        return this.system('turn_duration', { durationMs, messageCount, isMeta: true });
    }

    stopHookSummary(): string {
        return this.system('stop_hook_summary', { hookCount: 1, hookInfos: [], hookErrors: [], preventedContinuation: false, stopReason: '', hasOutput: false, level: 'suggestion' });
    }

    /** `compact_boundary`, then the summary prompt (§1.2 "Compaction"). */
    compaction(summary: string, preTokens = 182_000, postTokens = 31_000): { readonly boundary: string; readonly summary: string } {
        this.tick(2000);
        const previous = this.parent;
        const uuid = this.uuid();
        this.raw({
            parentUuid: null,
            logicalParentUuid: previous,
            isSidechain: false,
            type: 'system',
            subtype: 'compact_boundary',
            content: 'Conversation compacted',
            isMeta: false,
            level: 'info',
            compactMetadata: { trigger: 'auto', preTokens, postTokens, durationMs: 41_000, preservedMessages: 4 },
            uuid,
            timestamp: this.iso(),
            ...this.tail()
        });
        this.parent = uuid;
        const summaryId = this.user(summary, { isVisibleInTranscriptOnly: true, isCompactSummary: true });
        return { boundary: uuid, summary: summaryId };
    }

    awaySummary(text: string): string {
        return this.system('away_summary', { content: text, isMeta: false });
    }

    informational(text: string): string {
        return this.system('informational', { content: text, level: 'info', isMeta: false });
    }

    localCommand(text: string): string {
        return this.system('local_command', { content: `<local-command-stdout>${text}</local-command-stdout>`, level: 'info', isMeta: false });
    }

    /** A slash command as Claude Code records it, then its output. */
    slash(name: string, args = '', output?: string): string {
        this.tick(3000);
        this.promptId = this.uuid();
        const id = this.user(`<command-name>${name}</command-name>\n<command-message>${name.replace(/^\//, '')}</command-message>\n<command-args>${args}</command-args>`);
        this.tagged('local-command-caveat', 'Caveat: the messages below were generated by the user while running local commands.', true);
        if (output !== undefined) this.user(`<local-command-stdout>${output}</local-command-stdout>`);
        return id;
    }

    /** A `!` shell line and its output (§2.4). */
    bang(command: string, stdout: string, stderr = ''): string {
        this.tick(3000);
        this.promptId = this.uuid();
        const id = this.user(`<bash-input>${command}</bash-input>`);
        this.tick(900);
        this.user(`<bash-stdout>${stdout}</bash-stdout><bash-stderr>${stderr}</bash-stderr>`);
        return id;
    }

    taskNotification(summary: string): string {
        this.tick(5000);
        return this.user(
            `<task-notification>\n<task-id>bg${hex(this.counter, 6)}</task-id>\n<status>completed</status>\n<summary>${summary}</summary>\n</task-notification>`,
            {},
            { promptSource: 'system', turnOrigin: 'task_notification', origin: { kind: 'task-notification', producer: 'shell' } }
        );
    }

    /** A message from another agent: `isMeta`, with `origin.kind: 'peer'` (§2.4). */
    peer(name: string, body: string): string {
        this.tick(5000);
        return this.user(`A message from ${name}:\n\n${body}\n\n(reply with SendMessage)`, { isMeta: true }, {
            promptSource: 'system',
            turnOrigin: 'peer',
            origin: { kind: 'peer', from: `agent:${name}`, name, body, senderTaskId: `t${hex(this.counter, 6)}` }
        });
    }

    /** "[Request interrupted by user]", optionally "for tool use". */
    interrupt(forToolUse = false): string {
        this.tick(500);
        return this.user([{ type: 'text', text: `[Request interrupted by user${forToolUse ? ' for tool use' : ''}]` }]);
    }

    /** A message typed while the agent worked (§2.4 queue rows). */
    enqueue(text: string): this {
        this.tick(700);
        return this.raw({ type: 'queue-operation', operation: 'enqueue', timestamp: this.iso(), sessionId: this.sessionId, content: text });
    }

    dequeue(): this {
        return this.raw({ type: 'queue-operation', operation: 'dequeue', timestamp: this.iso(), sessionId: this.sessionId });
    }

    removeQueued(text: string, reason: 'absorbed_mid_turn' | 'delivered_to_agent' = 'absorbed_mid_turn'): this {
        return this.raw({ type: 'queue-operation', operation: 'remove', timestamp: this.iso(), sessionId: this.sessionId, content: text, reason });
    }

    popAll(): this {
        return this.raw({ type: 'queue-operation', operation: 'popAll', timestamp: this.iso(), sessionId: this.sessionId });
    }

    /** The queued message as the agent received it mid-turn. */
    queuedCommand(text: string, origin: Record<string, unknown> = { kind: 'human' }, commandMode = 'prompt'): string {
        this.tick(300);
        const uuid = this.uuid();
        this.raw({
            ...this.envelope(),
            attachment: { type: 'queued_command', prompt: text, source_uuid: this.uuid(), delivery_id: `d${hex(this.counter, 6)}`, origin, commandMode, timestamp: this.iso() },
            type: 'attachment',
            uuid,
            timestamp: this.iso(),
            ...this.tail()
        });
        this.parent = uuid;
        return uuid;
    }

    editedFile(path: string): string {
        const uuid = this.uuid();
        this.raw({
            ...this.envelope(),
            attachment: { type: 'edited_text_file', filename: path, snippet: '1\tpaddock: north\n2\tcattle: 12' },
            type: 'attachment',
            uuid,
            timestamp: this.iso(),
            ...this.tail()
        });
        this.parent = uuid;
        return uuid;
    }

    /** An API error in place of a reply (§2.4). */
    apiError(text: string): string {
        this.tick(1000);
        const uuid = this.uuid();
        this.raw({
            ...this.envelope(),
            message: { model: '<synthetic>', id: `msg_err${hex(this.counter, 12)}`, type: 'message', role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'stop_sequence' },
            type: 'assistant',
            uuid,
            timestamp: this.iso(),
            isApiErrorMessage: true,
            error: 'overloaded',
            ...this.tail()
        });
        this.parent = uuid;
        return uuid;
    }

    toString(): string {
        return this.lines.length === 0 ? '' : `${this.lines.join('\n')}\n`;
    }
}

// ── Claude: toolUseResult shapes ────────────────────────────────────────────────────

/** The marker the sensitive-field test looks for: it must never reach an item. */
export const ORIGINAL_FILE_MARKER = 'ORIGINAL-FILE-BODY-must-never-reach-a-phone';

export const claudeResults = {
    readText(filePath: string, startLine: number, numLines: number, totalLines: number): Record<string, unknown> {
        return { type: 'text', file: { filePath, content: outputLines(numLines, 'paddock row'), numLines, startLine, totalLines } };
    },
    readImage(png: Uint8Array): Record<string, unknown> {
        return {
            type: 'image',
            file: { base64: b64(png), type: 'image/png', originalSize: png.length, dimensions: { originalWidth: 64, originalHeight: 40, displayWidth: 64, displayHeight: 40 } }
        };
    },
    edit(filePath: string, oldString: string, newString: string, hunks: readonly Record<string, unknown>[]): Record<string, unknown> {
        return {
            filePath,
            oldString,
            newString,
            originalFile: `${ORIGINAL_FILE_MARKER}\nconst paddocks = [];\n`,
            structuredPatch: hunks,
            userModified: false,
            replaceAll: false
        };
    },
    writeCreate(filePath: string, content: string): Record<string, unknown> {
        return { type: 'create', filePath, content, structuredPatch: [], originalFile: null, userModified: false };
    },
    writeUpdate(filePath: string, content: string, hunks: readonly Record<string, unknown>[]): Record<string, unknown> {
        return { type: 'update', filePath, content, structuredPatch: hunks, originalFile: `${ORIGINAL_FILE_MARKER}\n`, userModified: false };
    },
    bash(stdout: string, stderr = '', extra: Record<string, unknown> = {}): Record<string, unknown> {
        return { stdout, stderr, interrupted: false, isImage: false, noOutputExpected: false, ...extra };
    },
    agent(agentId: string, steps: number, durationMs: number): Record<string, unknown> {
        return { agentId, agentType: 'Explore', status: 'completed', content: [{ type: 'text', text: 'Found the rotation code.' }], totalToolUseCount: steps, totalDurationMs: durationMs, prompt: 'Find the rotation code' };
    },
    question(answers: Record<string, string>): Record<string, unknown> {
        return { questions: Object.keys(answers).map((q) => ({ question: q })), answers, annotations: {} };
    }
};

// ── Codex ───────────────────────────────────────────────────────────────────────────

export interface CodexCommand {
    readonly cmd: string;
    readonly output?: string;
    readonly exitCode?: number;
    readonly status?: 'completed' | 'failed' | 'declined';
    readonly parsed?: readonly Record<string, unknown>[];
    readonly durationMs?: number;
}

export interface CodexBuilderOptions extends FixtureOptions {
    readonly threadId?: string;
    readonly version?: string;
    /** Write `ordinal` on every record, as newer versions do (default true). */
    readonly ordinals?: boolean;
}

export class CodexRolloutBuilder {
    readonly lines: string[] = [];
    readonly threadId: string;
    readonly cwd: string;
    private clock: number;
    private counter = 0;
    private ordinal = 0;
    private turnId: string | null = null;
    private turnStartedAt = 0;
    private readonly seed: string;
    private readonly version: string;
    private readonly ordinals: boolean;

    constructor(options: CodexBuilderOptions = {}) {
        this.clock = options.start ?? DEFAULT_START;
        this.seed = options.seed ?? 'c';
        this.cwd = options.cwd ?? DEFAULT_CWD;
        this.threadId = options.threadId ?? `${seedHex(this.seed)}-0000-7000-8000-000000000001`;
        this.version = options.version ?? '0.170.0';
        this.ordinals = options.ordinals ?? true;
    }

    tick(ms = 1000): this {
        this.clock += ms;
        return this;
    }

    get now(): number {
        return this.clock;
    }

    id(prefix: string): string {
        this.counter += 1;
        return `${prefix}_${this.seed}${hex(this.counter, 24)}`;
    }

    private record(type: string, payload: unknown): this {
        const head: Record<string, unknown> = { timestamp: new Date(this.clock).toISOString() };
        if (this.ordinals) head.ordinal = this.ordinal++;
        this.lines.push(JSON.stringify({ ...head, type, payload }));
        return this;
    }

    raw(record: unknown): this {
        this.lines.push(JSON.stringify(record));
        return this;
    }

    rawLine(line: string): this {
        this.lines.push(line);
        return this;
    }

    private item(item: Record<string, unknown>, startedAt: number): this {
        return this.record('event_msg', {
            type: 'item_completed',
            thread_id: this.threadId,
            turn_id: this.turnId,
            item,
            started_at_ms: startedAt,
            completed_at_ms: this.clock
        });
    }

    sessionMeta(): this {
        return this.record('session_meta', {
            id: this.threadId,
            session_id: this.threadId,
            timestamp: new Date(this.clock).toISOString(),
            cwd: this.cwd,
            originator: 'codex-tui',
            cli_version: this.version,
            source: 'cli',
            model_provider: 'openai',
            base_instructions: { text: filler(2048, 'instruction') },
            git: { branch: 'main' }
        });
    }

    /** Records Chat never reads. */
    noise(): this {
        this.record('token_usage_record', { usage: { input_tokens: 10, output_tokens: 20 } });
        this.record('world_state', { full: false, state: { pad: filler(256, 'world') } });
        return this.record('event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: 10 } }, rate_limits: null });
    }

    turnContext(): this {
        return this.record('turn_context', { turn_id: this.turnId, cwd: this.cwd, model: 'gpt-5', effort: 'medium', approval_policy: 'on-request', sandbox_policy: { type: 'workspace-write' } });
    }

    taskStarted(): string {
        this.tick(3000);
        this.counter += 1;
        this.turnId = `${seedHex(this.seed)}-${hex(this.counter, 4)}-7000-8000-${hex(this.counter, 12)}`;
        this.turnStartedAt = this.clock;
        this.record('event_msg', { type: 'task_started', turn_id: this.turnId, root_turn_id: this.turnId, started_at: Math.floor(this.clock / 1000), model_context_window: 272000, collaboration_mode_kind: 'default' });
        // What the model is shown first: injected instructions and context, never a prompt.
        this.record('response_item', { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '<permissions instructions>Work in the paddock repo.</permissions instructions>' }] });
        this.record('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n  <cwd>/Users/drover/paddock-map</cwd>\n</environment_context>' }] });
        this.turnContext();
        return this.turnId;
    }

    taskComplete(lastMessage = 'Done.'): this {
        this.tick(400);
        return this.record('event_msg', {
            type: 'task_complete',
            turn_id: this.turnId,
            started_at: Math.floor(this.turnStartedAt / 1000),
            completed_at: Math.floor(this.clock / 1000),
            duration_ms: this.clock - this.turnStartedAt,
            last_agent_message: lastMessage
        });
    }

    turnAborted(): this {
        this.tick(400);
        return this.record('event_msg', { type: 'turn_aborted', turn_id: this.turnId, reason: 'interrupted', started_at: Math.floor(this.turnStartedAt / 1000) });
    }

    /**
     * Your prompt: the model's copy first (a `response_item` user message, which Chat skips),
     * then the `UserMessage` item, the order the survey found.
     */
    userMessage(text: string, options: { readonly images?: readonly Uint8Array[]; readonly localImages?: readonly string[] } = {}): string {
        this.tick(500);
        const images = options.images ?? [];
        const local = options.localImages ?? [];
        this.record('response_item', {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text }, ...images.map((png) => ({ type: 'input_image', image_url: `data:image/png;base64,${b64(png)}` }))]
        });
        const id = this.id('user');
        this.item(
            {
                type: 'UserMessage',
                id,
                content: [
                    { type: 'text', text, text_elements: [] },
                    ...images.map((png) => ({ type: 'image', image_url: `data:image/png;base64,${b64(png)}` })),
                    ...local.map((path) => ({ type: 'local_image', path }))
                ]
            },
            this.clock
        );
        return id;
    }

    /** `AgentMessage` item, then the `response_item` message with the same id. */
    agentMessage(text: string, phase: 'commentary' | 'final_answer' = 'commentary'): string {
        const started = this.clock;
        this.tick(1500);
        const id = this.id('msg');
        this.item({ type: 'AgentMessage', id, content: [{ type: 'Text', text }], phase }, started);
        this.record('response_item', { type: 'message', id, role: 'assistant', content: [{ type: 'output_text', text }], phase });
        return id;
    }

    /** `Reasoning` item, then `response_item` reasoning with the same id. */
    reasoning(summary: readonly string[] = []): string {
        const started = this.clock;
        this.tick(2500);
        const id = this.id('rs');
        this.item({ type: 'Reasoning', id, summary_text: summary, raw_content: [] }, started);
        this.record('response_item', { type: 'reasoning', id, summary: summary.map((text) => ({ type: 'summary_text', text })), encrypted_content: filler(400, 'enc') });
        return id;
    }

    /**
     * One `exec` script: its commands as `CommandExecution` items, any images it viewed as
     * `ImageView` items, then its output with the pictures as `input_image` data URLs.
     */
    exec(commands: readonly CodexCommand[], views: readonly { readonly path: string; readonly png: Uint8Array }[] = []): { readonly callId: string; readonly commandIds: string[]; readonly viewIds: string[] } {
        this.tick(300);
        const callId = `call_${this.seed}${hex(++this.counter, 20)}`;
        this.record('response_item', { type: 'custom_tool_call', id: this.id('ctc'), status: 'completed', call_id: callId, name: 'exec', input: 'const r = await tools.exec_command({ cmd: "…" });' });
        const commandIds: string[] = [];
        for (const c of commands) {
            const started = this.clock;
            this.tick(c.durationMs ?? 1200);
            const id = this.id('exec');
            commandIds.push(id);
            const output = c.output ?? '';
            this.item(
                {
                    type: 'CommandExecution',
                    id,
                    command: ['/bin/zsh', '-lc', c.cmd],
                    cwd: this.cwd,
                    process_id: String(4000 + this.counter),
                    source: 'unified_exec_startup',
                    status: c.status ?? 'completed',
                    stdout: output,
                    stderr: '',
                    aggregated_output: output,
                    exit_code: c.exitCode ?? 0,
                    duration: { secs: Math.floor((c.durationMs ?? 1200) / 1000), nanos: ((c.durationMs ?? 1200) % 1000) * 1e6 },
                    formatted_output: output,
                    parsed_cmd: c.parsed ?? [{ type: 'unknown', cmd: c.cmd }]
                },
                started
            );
        }
        const viewIds: string[] = [];
        for (const v of views) {
            const id = this.id('iv');
            viewIds.push(id);
            this.item({ type: 'ImageView', id, path: v.path }, this.clock);
        }
        this.tick(200);
        this.record('response_item', {
            type: 'custom_tool_call_output',
            call_id: callId,
            output: [
                { type: 'input_text', text: commands.map((c) => c.output ?? '').join('\n') },
                ...views.map((v) => ({ type: 'input_image', image_url: `data:image/png;base64,${b64(v.png)}`, detail: 'auto' }))
            ]
        });
        return { callId, commandIds, viewIds };
    }

    /** A `FileChange` item: path to `{type, unified_diff, move_path}` or `{type, content}`. */
    fileChange(changes: Record<string, Record<string, unknown>>, status: 'completed' | 'failed' | 'declined' = 'completed'): string {
        const started = this.clock;
        this.tick(600);
        const id = this.id('fc');
        this.item({ type: 'FileChange', id, changes, status, stdout: 'Success.', stderr: '' }, started);
        return id;
    }

    webSearch(query: string, results: readonly { readonly title: string; readonly url: string }[]): string {
        const started = this.clock;
        this.tick(2000);
        const id = this.id('ws');
        this.item(
            { type: 'Extension', id, kind: 'web.search', query, action: { type: 'search', query: null, queries: [query] }, results: results.map((r, i) => ({ type: 'text_result', ref_id: `r${i}`, domain: 'example.org', snippet: '…', ...r })) },
            started
        );
        return id;
    }

    /** `spawn_agent`, its `SubAgentActivity` (same call id), then its output. */
    spawnAgent(taskName: string, message: string): { readonly callId: string; readonly thread: string } {
        this.tick(400);
        const callId = `call_${this.seed}${hex(++this.counter, 20)}`;
        const thread = `${seedHex(`${this.seed}sub`)}-${hex(this.counter, 4)}-7000-8000-${hex(this.counter, 12)}`;
        this.record('response_item', { type: 'function_call', id: this.id('fc'), name: 'spawn_agent', namespace: 'agents', arguments: JSON.stringify({ task_name: taskName, message }), call_id: callId });
        this.tick(800);
        this.item({ type: 'SubAgentActivity', id: callId, agent_thread_id: thread, agent_path: `/root/${taskName.replace(/\s+/g, '-').toLowerCase()}`, kind: 'started' }, this.clock);
        this.record('response_item', { type: 'function_call_output', call_id: callId, output: JSON.stringify({ agent_id: thread }) });
        return { callId, thread };
    }

    waitAgent(): string {
        this.tick(400);
        const callId = `call_${this.seed}${hex(++this.counter, 20)}`;
        this.record('response_item', { type: 'function_call', id: this.id('fc'), name: 'wait_agent', namespace: 'agents', arguments: JSON.stringify({ timeout_ms: 30000 }), call_id: callId });
        this.tick(5000);
        this.item({ type: 'CollabAgentToolCall', id: callId, tool: 'wait_agent', status: 'completed', sender_thread_id: this.threadId, receiver_thread_ids: [], receiver_agents: [], agents_states: {} }, this.clock);
        this.record('response_item', { type: 'function_call_output', call_id: callId, output: 'All agents finished.' });
        return callId;
    }

    /** A sleep: `function_call`, an `Extension` `clock.sleep` with the same id, the output. */
    sleep(ms: number): string {
        const callId = `call_${this.seed}${hex(++this.counter, 20)}`;
        this.record('response_item', { type: 'function_call', id: this.id('fc'), name: 'sleep', namespace: 'clock', arguments: JSON.stringify({ duration_ms: ms }), call_id: callId });
        const started = this.clock;
        this.tick(ms);
        this.item({ type: 'Extension', id: callId, kind: 'clock.sleep', durationMs: ms }, started);
        this.record('response_item', { type: 'function_call_output', call_id: callId, output: 'slept' });
        return callId;
    }

    /** A message from another agent. */
    peer(author: string, text: string): string {
        const id = this.id('am');
        this.record('response_item', { type: 'agent_message', id, author, recipient: '/root', content: [{ type: 'input_text', text }] });
        return id;
    }

    /**
     * A compaction, announced three ways: the `compacted` record (whose
     * `replacement_history` is the whole new context, `historyBytes` of it), the
     * `context_compacted` event and the `ContextCompaction` item.
     */
    compaction(message = '', historyBytes = 64 * 1024): this {
        this.tick(5000);
        const history: unknown[] = [];
        let size = 0;
        while (size < historyBytes) {
            const text = filler(Math.min(32 * 1024, historyBytes - size + 1), 'history');
            history.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
            size += text.length;
        }
        this.record('compacted', {
            compaction_response_id: this.id('cr'),
            first_window_id: 'w0',
            latest_token_usage_record: { turn_id: this.turnId, usage: { input_tokens: 182000 } },
            message,
            previous_window_id: 'w0',
            replacement_history: history,
            window_id: 'w1',
            window_number: 1
        });
        this.record('event_msg', { type: 'context_compacted' });
        return this.item({ type: 'ContextCompaction', id: this.id('cc') }, this.clock);
    }

    // The older format (no items), for T8 and for the legacy paths kept here.

    legacyUserMessage(text: string, images: readonly Uint8Array[] = [], localImages: readonly string[] = []): this {
        this.tick(500);
        return this.record('event_msg', { type: 'user_message', message: text, images: images.map((png) => `data:image/png;base64,${b64(png)}`), local_images: localImages, text_elements: [] });
    }

    legacyAssistant(text: string): this {
        this.tick(800);
        this.record('event_msg', { type: 'agent_message', message: text });
        return this.record('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
    }

    legacyShell(cmd: string, output: string, exitCode = 0): string {
        this.tick(300);
        const callId = `call_${this.seed}${hex(++this.counter, 20)}`;
        this.record('response_item', { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd }), call_id: callId });
        this.tick(900);
        this.record('event_msg', { type: 'exec_command_end', call_id: callId, exit_code: exitCode, aggregated_output: output, duration: { secs: 0, nanos: 900_000_000 } });
        this.record('response_item', { type: 'function_call_output', call_id: callId, output: `Process exited with code ${exitCode}\nOutput:\n${output}` });
        return callId;
    }

    legacyApplyPatch(patch: string): string {
        this.tick(300);
        const callId = `call_${this.seed}${hex(++this.counter, 20)}`;
        this.record('response_item', { type: 'custom_tool_call', status: 'completed', call_id: callId, name: 'apply_patch', input: patch });
        this.tick(400);
        this.record('response_item', { type: 'custom_tool_call_output', call_id: callId, output: 'Success. Updated the following files:\nM src/grazing.js' });
        return callId;
    }

    toString(): string {
        return this.lines.length === 0 ? '' : `${this.lines.join('\n')}\n`;
    }
}

// ── scenarios ───────────────────────────────────────────────────────────────────────

const ROOT = DEFAULT_CWD;

/** An AskUserQuestion input in the shape Claude Code writes. */
export const FENCE_QUESTIONS = [
    {
        question: 'Fix post 14 now?',
        header: 'Fence',
        multiSelect: false,
        options: [
            { label: 'Yes', description: 'Tighten the wire at post 14 today' },
            { label: 'Later', description: 'Leave it for the weekly round' }
        ]
    },
    {
        question: 'Notify the drover?',
        header: 'Drover',
        multiSelect: false,
        options: [
            { label: 'Yes', description: 'Send a message' },
            { label: 'No', description: 'Say nothing' }
        ]
    }
];

export const GRAZING_PATCH = [
    { oldStart: 40, oldLines: 3, newStart: 40, newLines: 4, lines: [' function feedOnOffer(paddock) {', '-  return paddock.feed;', '+  const label = paddock.name;', '+  return { feed: paddock.feed, label };', ' }'] }
];

/**
 * One Claude Code session holding every shape of §1.2 at least once, in an order a real
 * session could have. The tests read it and check each §2.4 row.
 */
export function claudeScenario(): ClaudeTranscriptBuilder {
    const c = new ClaudeTranscriptBuilder({ seed: 'p' });
    const png = paddockPng(64, 40);
    c.noise('file-history-snapshot');
    c.title('Label the paddocks');

    // Turn 1: a pasted screenshot, thinking, parallel calls, a diff.
    c.prompt('Add a label to each paddock on the grazing map', { images: [png] });
    c.noise('api-request-blob', 8000);
    c.noiseAttachment();
    const r1 = c.reply([
        { type: 'thinking', text: 'The labels live in grazing.js; read it and the CSV first.', durationMs: 12_000 },
        { type: 'text', text: 'I will look at the grazing code and the paddock list.' },
        { type: 'tool_use', name: 'Read', input: { file_path: `${ROOT}/src/grazing.js`, offset: 40, limit: 43 } },
        { type: 'tool_use', name: 'Read', input: { file_path: `${ROOT}/data/paddocks.csv` } },
        { type: 'tool_use', name: 'Read', input: { file_path: `${ROOT}/assets/map-labels.png` } }
    ]);
    c.results([
        { toolId: r1.toolIds[0] as string, content: outputLines(43, 'grazing'), toolUseResult: claudeResults.readText(`${ROOT}/src/grazing.js`, 40, 43, 210) },
        { toolId: r1.toolIds[1] as string, content: 'name,cattle\nnorth,12\nsouth,9', toolUseResult: claudeResults.readText(`${ROOT}/data/paddocks.csv`, 1, 3, 3) },
        {
            toolId: r1.toolIds[2] as string,
            content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64(png) } }],
            toolUseResult: claudeResults.readImage(png)
        }
    ]);
    const r2 = c.reply([
        { type: 'text', text: 'Now the edit, then a new rotation note.' },
        { type: 'tool_use', name: 'Edit', input: { file_path: `${ROOT}/src/grazing.js`, old_string: '  return paddock.feed;', new_string: '  const label = paddock.name;\n  return { feed: paddock.feed, label };', replace_all: false } },
        { type: 'tool_use', name: 'Write', input: { file_path: `${ROOT}/docs/rotation.md`, content: '# Rotation\n\nNorth, then south.\n' } }
    ]);
    c.results([
        {
            toolId: r2.toolIds[0] as string,
            content: 'The file has been updated.',
            toolUseResult: claudeResults.edit(`${ROOT}/src/grazing.js`, '  return paddock.feed;', '  const label = paddock.name;\n  return { feed: paddock.feed, label };', GRAZING_PATCH)
        },
        { toolId: r2.toolIds[1] as string, content: 'File created successfully.', toolUseResult: claudeResults.writeCreate(`${ROOT}/docs/rotation.md`, '# Rotation\n\nNorth, then south.\n') }
    ]);
    const r3 = c.reply([
        { type: 'tool_use', name: 'Bash', input: { command: `cd ${ROOT} && npm test`, description: 'Run the grazing tests' } },
        { type: 'tool_use', name: 'Grep', input: { pattern: 'feedOnOffer', path: `${ROOT}/src` } }
    ]);
    c.results([
        { toolId: r3.toolIds[0] as string, content: `Exit code 1\n${outputLines(30, 'test')}`, isError: true, toolUseResult: 'Error: Exit code 1' },
        { toolId: r3.toolIds[1] as string, content: 'Found 3 files\nsrc/grazing.js\nsrc/map.js\nsrc/labels.js' }
    ]);
    c.reply([{ type: 'text', text: 'Added the label to each paddock. **One test fails** on the south paddock.' }]);
    c.turnDuration(112_000, 18);
    c.stopHookSummary();

    // Turn 2: a queued message absorbed mid-turn, a denied call, an interrupt.
    c.prompt('Fix the south paddock test');
    const r4 = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'node --test test/south.test.js', description: 'Run the south paddock test' } }]);
    c.enqueue('Also check the north fence');
    c.results([{ toolId: r4.toolIds[0] as string, content: 'ok 1 - south paddock', toolUseResult: claudeResults.bash('ok 1 - south paddock\n') }]);
    c.removeQueued('Also check the north fence', 'absorbed_mid_turn');
    c.queuedCommand('Also check the north fence');
    const r5 = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'rm -rf build', description: 'Clear the build folder' } }]);
    c.results([
        {
            toolId: r5.toolIds[0] as string,
            isError: true,
            content: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."
        }
    ]);
    c.interrupt(true);

    // Turn 3: a slash command with output, compaction, an away summary.
    c.slash('/compact', '', 'Compacted the conversation.');
    c.compaction('Summary: labels added to every paddock; the south test was fixed.', 182_000, 31_000);
    c.awaySummary('While you were away: the labels went in and the tests pass.');
    c.meta('Caveat: injected context the phone never shows.');
    c.tagged('system-reminder', 'Remember the paddock rules.');

    // Turn 4: a `!` shell line.
    c.bang('ls data', 'paddocks.csv\nrotation.csv');

    // Turn 5: a background task notification, an edit you made, an informational line.
    c.taskNotification('Background command "npm run build" completed (exit code 0)');
    c.editedFile(`${ROOT}/data/paddocks.csv`);
    c.informational('Model switched to a faster one for this turn.');
    c.reply([{ type: 'text', text: 'The build finished.' }]);
    c.turnDuration(8000, 3);

    // Turn 6: a peer message, an Agent call, a question, an MCP screenshot, an API error.
    c.peer('fence-checker', 'The north fence has a gap at post 14.');
    const r6 = c.reply([
        { type: 'tool_use', name: 'Agent', input: { description: 'Explore the rotation code', prompt: 'Find where rotation is decided', subagent_type: 'Explore' } },
        { type: 'tool_use', name: 'AskUserQuestion', input: { questions: FENCE_QUESTIONS } },
        { type: 'tool_use', name: 'mcp__browser__take_screenshot', input: { url: 'http://localhost:5173/map' } },
        { type: 'tool_use', name: 'WebFetch', input: { url: 'https://www.example.org/fencing-guide', prompt: 'How to fix a fence gap' } }
    ]);
    c.results([
        { toolId: r6.toolIds[0] as string, content: [{ type: 'text', text: 'Rotation is decided in src/rotation.js.' }], toolUseResult: claudeResults.agent('a1b2c3d4e5f60718', 41, 120_000) },
        { toolId: r6.toolIds[1] as string, content: 'User answered.', toolUseResult: claudeResults.question({ 'Fix post 14 now?': 'Yes', 'Notify the drover?': 'No' }) },
        {
            toolId: r6.toolIds[2] as string,
            content: [
                { type: 'text', text: 'Screenshot of the map page' },
                { type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64(paddockPng(80, 50)) } }
            ]
        },
        { toolId: r6.toolIds[3] as string, content: 'Use a tensioner on the wire.', toolUseResult: { url: 'https://www.example.org/fencing-guide', code: 200, codeText: 'OK', bytes: 1200, durationMs: 300, result: 'Use a tensioner.' } }
    ]);
    c.apiError('API Error: 529 Overloaded. Try again shortly.');
    c.turnDuration(130_000, 9);

    // Turn 7 (live): a waiting queued message and a call with no result yet.
    c.prompt('Show me the fence plan');
    c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'cat docs/fence-plan.md', description: 'Show the fence plan' } }]);
    c.enqueue('And the gate plan');
    c.title('Label the paddocks and fix the fence');
    return c;
}

/** One Codex rollout holding every shape of §1.3 the items format has. */
export function codexScenario(): CodexRolloutBuilder {
    const x = new CodexRolloutBuilder({ seed: 'x' });
    const png = paddockPng(64, 40);
    x.sessionMeta();

    // Turn 1: reasoning, a search, reads, a new file, a test run, an image viewed.
    x.taskStarted();
    x.noise();
    x.userMessage('Add a label to each paddock on the grazing map', { images: [png] });
    x.reasoning(['Find where paddocks are drawn.']);
    x.agentMessage('I will search for the draw code.');
    x.exec([
        { cmd: 'rg -n feedOnOffer src', output: 'src/grazing.js:40:function feedOnOffer', parsed: [{ type: 'search', cmd: 'rg -n feedOnOffer src', query: 'feedOnOffer', path: 'src' }] },
        { cmd: "sed -n '40,82p' src/grazing.js", output: outputLines(43, 'grazing'), parsed: [{ type: 'read', cmd: "sed -n '40,82p' src/grazing.js", name: 'grazing.js', path: 'src/grazing.js' }] },
        { cmd: 'ls src', output: 'grazing.js\nmap.js', parsed: [{ type: 'list_files', cmd: 'ls src', path: 'src' }] }
    ]);
    x.reasoning([]);
    x.fileChange({
        [`${ROOT}/docs/rotation.md`]: { type: 'add', content: '# Rotation\n\nNorth, then south.\n' },
        [`${ROOT}/src/grazing.js`]: { type: 'update', unified_diff: '@@ -40,3 +40,4 @@\n function feedOnOffer(paddock) {\n-  return paddock.feed;\n+  const label = paddock.name;\n+  return { feed: paddock.feed, label };\n }\n', move_path: null }
    });
    x.exec([{ cmd: 'npm test', output: `${outputLines(20, 'test')}\nnot ok 21 - south paddock`, exitCode: 1, durationMs: 12_000 }]);
    x.exec([], [{ path: `${ROOT}/assets/map-labels.png`, png }]);
    x.agentMessage('Added the labels. One test fails on the south paddock.', 'final_answer');
    x.taskComplete('Added the labels.');

    // Turn 2: web search, a subagent, a wait, a sleep, a peer, compaction, an interrupt.
    x.taskStarted();
    x.userMessage('Find a fencing guide and ask a helper to check the gate');
    x.webSearch('electric fence tensioner', [{ title: 'Fencing guide', url: 'https://www.example.org/fencing' }]);
    x.spawnAgent('gate checker', 'Check the north gate latch');
    x.waitAgent();
    x.sleep(3000);
    x.peer('/root/gate-checker', 'The latch is loose.');
    x.compaction('', 96 * 1024);
    x.exec([{ cmd: 'npm run build', output: 'building…', status: 'failed', exitCode: 130 }]);
    x.turnAborted();

    // Turn 3 (live): a prompt and a command still running would not be in the file; a
    // declined file change is.
    x.taskStarted();
    x.userMessage('Delete the old map');
    x.fileChange({ [`${ROOT}/old-map.js`]: { type: 'delete', content: 'export const map = 1;\n' } }, 'declined');
    return x;
}

// ── writing ─────────────────────────────────────────────────────────────────────────

/**
 * Writes `lines` as a transcript. `truncateLast` leaves the last line cut after that many
 * bytes and without its newline: a reader catching a record mid-write (§1.2 "While a turn
 * streams").
 */
export async function writeTranscript(path: string, lines: readonly string[], options: { readonly truncateLast?: number } = {}): Promise<void> {
    if (options.truncateLast === undefined || lines.length === 0) {
        await writeFile(path, lines.length === 0 ? '' : `${lines.join('\n')}\n`);
        return;
    }
    const whole = lines.slice(0, -1);
    const last = Buffer.from(lines[lines.length - 1] as string).subarray(0, options.truncateLast);
    await writeFile(path, Buffer.concat([Buffer.from(whole.length === 0 ? '' : `${whole.join('\n')}\n`), last]));
}

async function streamLines(path: string, targetBytes: number, nextTurn: (index: number) => readonly string[]): Promise<{ readonly bytes: number; readonly turns: number }> {
    const out = createWriteStream(path);
    let bytes = 0;
    let turns = 0;
    const write = (text: string): Promise<void> =>
        new Promise((resolve, reject) => {
            if (out.write(text)) {
                resolve();
                return;
            }
            const onDrain = (): void => {
                out.off('error', onError);
                resolve();
            };
            const onError = (error: Error): void => {
                out.off('drain', onDrain);
                reject(error);
            };
            out.once('drain', onDrain);
            out.once('error', onError);
        });
    while (bytes < targetBytes) {
        const lines = nextTurn(turns);
        const text = `${lines.join('\n')}\n`;
        await write(text);
        bytes += Buffer.byteLength(text);
        turns += 1;
    }
    await new Promise<void>((resolve, reject) => out.end((error?: Error | null) => (error ? reject(error) : resolve())));
    return { bytes, turns };
}

/**
 * A Claude transcript of about `targetBytes`, turn after realistic turn: a prompt, thinking,
 * replies split across records, parallel reads, an image result, a failing test run, a large
 * `api-request-blob` and other noise, a turn end. Streams to disk.
 */
export async function writeLargeClaudeTranscript(path: string, targetBytes: number, options: { readonly noiseBytes?: number; readonly singleTurn?: boolean } = {}): Promise<{ readonly bytes: number; readonly turns: number }> {
    const noiseBytes = options.noiseBytes ?? 400 * 1024;
    const png = paddedPng(140 * 1024);
    return streamLines(path, targetBytes, (index) => {
        const c = new ClaudeTranscriptBuilder({ seed: `L${index}`, start: DEFAULT_START + index * 600_000 });
        if (index === 0 || options.singleTurn !== true) c.prompt(`Turn ${index}: label paddock ${index}`);
        c.noise('api-request-blob', noiseBytes);
        c.noise('data-flow-records', 2048);
        const r = c.reply([
            { type: 'thinking', text: `Plan for paddock ${index}.` },
            { type: 'text', text: `Reading paddock ${index}.` },
            { type: 'tool_use', name: 'Read', input: { file_path: `${ROOT}/src/paddock-${index}.js` } },
            { type: 'tool_use', name: 'Read', input: { file_path: `${ROOT}/assets/paddock-${index}.png` } },
            { type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } }
        ]);
        c.results([
            { toolId: r.toolIds[0] as string, content: outputLines(120, 'row'), toolUseResult: claudeResults.readText(`${ROOT}/src/paddock-${index}.js`, 1, 120, 120) },
            { toolId: r.toolIds[1] as string, content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64(png) } }], toolUseResult: claudeResults.readImage(png) },
            { toolId: r.toolIds[2] as string, content: `Exit code 1\n${outputLines(200, 'test')}`, isError: true }
        ]);
        c.noise('api-request-blob', noiseBytes);
        c.reply([{ type: 'text', text: `Paddock ${index} is labelled.` }]);
        if (options.singleTurn !== true) c.turnDuration(60_000, 8);
        return c.lines;
    });
}

/** A Codex rollout of about `targetBytes`, with a large `compacted` line now and then. */
export async function writeLargeCodexTranscript(path: string, targetBytes: number): Promise<{ readonly bytes: number; readonly turns: number }> {
    const png = paddedPng(300 * 1024);
    return streamLines(path, targetBytes, (index) => {
        const x = new CodexRolloutBuilder({ seed: `L${index}`, start: DEFAULT_START + index * 600_000 });
        if (index === 0) x.sessionMeta();
        x.taskStarted();
        x.noise();
        x.userMessage(`Turn ${index}: label paddock ${index}`);
        x.reasoning([]);
        x.agentMessage(`Reading paddock ${index}.`);
        x.exec([
            { cmd: `cat src/paddock-${index}.js`, output: outputLines(150, 'row'), parsed: [{ type: 'read', cmd: 'cat', name: `paddock-${index}.js`, path: `src/paddock-${index}.js` }] },
            { cmd: 'npm test', output: outputLines(200, 'test'), exitCode: 1 }
        ], index % 3 === 0 ? [{ path: `${ROOT}/assets/paddock-${index}.png`, png }] : []);
        if (index % 10 === 5) x.compaction('', 2 * 1024 * 1024);
        x.agentMessage(`Paddock ${index} is labelled.`, 'final_answer');
        x.taskComplete();
        return x.lines;
    });
}
