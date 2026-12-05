/**
 * Codex's rollout, record by record (CHAT-VIEW.md §1.3, the mapping in §2.5).
 *
 * C4 settled the order of work: the newest format first. From about 0.153 every finished thing
 * is also an `event_msg` / `item_completed` with a typed `item`, and that is the clean source:
 * `UserMessage`, `AgentMessage`, `Reasoning`, `CommandExecution`, `FileChange`, `ImageView`,
 * `Extension`, `SubAgentActivity`, `CollabAgentToolCall`, `ContextCompaction`. The rest of the
 * file (`response_item`, the other `event_msg` kinds) is the model's view and the older
 * format, and is read here only where the items leave a gap or where it is the older format's
 * only source, so nothing is shown twice. A file counts as one with items from its first item
 * of a kind listed in `ITEM_TYPES` (`sawItems`); until then the older kinds are read.
 *
 * ## How the two views line up, as surveyed (structure only)
 *
 *   - An `AgentMessage` item and the `response_item` assistant `message` beside it share an
 *     id, and so do a `Reasoning` item and its `response_item` `reasoning`. Either one creates
 *     the item and the other updates it in place. A `reasoning` record with no summary text
 *     creates nothing on its own (it has no duration to show either); the item, which comes
 *     first in every file surveyed, does.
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
 *
 * ## The older format (T8), as surveyed (structure only, 1,009 rollouts, 0.77 to 0.172)
 *
 * Files without items are interactive and `exec` sessions up to 0.147, review threads up to
 * 0.153, every subagent thread before 0.150, and the guardian threads (`source.subagent.other`
 * `guardian`, never shown in Chat). From 0.110 every turn opens with `task_started` and ends
 * with `task_complete` or `turn_aborted` (or, in a session that stopped mid-turn, with the next
 * turn's start), so turns are as in the items format. Only the oldest files (0.77 here) have
 * no `event_msg` at all; for those a prompt starts a turn (`@<offset>`). No record of a file
 * without items has an `ordinal`, and every record of a file with them does (`ordered`). None
 * of the older kinds but `turn_aborted` (read the same in both) appears in a file with items,
 * except in one transitional 0.130 file whose only item is a `Plan`.
 *
 *   - **Prompts** are `event_msg` / `user_message`. Its `response_item` copy (user `message`,
 *     always just before it, beside injected `<environment_context>`, `# AGENTS.md
 *     instructions`, `<user_action>`, `<subagent_notification>`, `<turn_aborted>`) is never
 *     read, except in a file with no `task_started`, where it is the only source.
 *   - **Agent text** is written twice: `event_msg` / `agent_message` and, usually just after,
 *     the `response_item` assistant `message` (with no shared id; some events have no twin).
 *     The first one seen is the item; the other, when its text is the same, only adds its line
 *     to the item's sources (`twin`).
 *   - **Commands** are `exec_command` function calls (`shell` and `local_shell_call` in the
 *     oldest releases). Up to 0.12x an `exec_command_end` (with `parsed_cmd`, so reads and
 *     searches show as such) usually comes before the output; later, and in every subagent
 *     thread, only the output does: `Chunk ID`, `Wall time`, `Process exited with code N` (or
 *     `Process running with session ID N`), `Original token count`, then `Output:` and the
 *     text, sometimes after a `Command:` line. The oldest `shell` output is a JSON string
 *     `{output, metadata: {exit_code, duration_seconds}}`. A command still running is polled
 *     by `write_stdin` calls naming its session; those are never rows of their own, and their
 *     output finishes the command's row (`sessions`, kept per turn so a page and a whole read
 *     agree).
 *   - **Patches** are `apply_patch` custom tool calls, with a `patch_apply_end` (its `changes`
 *     keyed by path, in no fixed order) before the output on some versions. The end updates
 *     the call's rows by path, so nothing is shown twice. The output is JSON as above, or
 *     `Exit code: N`, `Wall time`, `Output:`.
 *   - **MCP** calls are function calls whose `namespace` is `mcp__<server>__`, with an
 *     `mcp_tool_call_end` (status, duration) before the output.
 *   - **Subagents**: `spawn_agent` (`agent_type`, `message`), then `collab_agent_spawn_end`
 *     naming `new_thread_id`, then the output `{agent_id, nickname}` with the same id (the
 *     child's rollout id). A refused spawn answers in plain text and has no end event. A child
 *     thread is an ordinary file of this format: `task_started`, its prompt as a
 *     `user_message`, commands, agent text, `task_complete`.
 *   - **Web searches** are a `web_search_end` then a `web_search_call` with no shared id; the
 *     call alone is read. `reasoning` summaries were empty in every older file surveyed.
 *   - `exec` custom tool calls (review threads) have no `CommandExecution` items there, so the
 *     script is its own row once its output shows no items came (and no `ordinal` says a
 *     writer with items wrote it).
 *   - `error` is an `api-error` notice and fails the turn (a later reply recovers it, as in
 *     Claude's adapter); `stream_error`, a retry, is one quiet notice per run of retries. Both
 *     are read in either format. Neither, nor `agent_reasoning`, `exec_command_begin`,
 *     `view_image_tool_call`, `turn_diff` or `plan_update`, was in any file surveyed; the
 *     classifier drops `agent_reasoning` and `exec_command_begin` as noise anyway.
 */

import { diffFromContent, diffFromUnified, diffsFromApplyPatch } from './diff.js';
import { codexQuestions, lineCount, shellFacts } from './facts.js';
import { imageRefFromDataUrl, imageRefFromPath, type RefStep } from './images.js';
import { TRANSCRIPT_LIMITS } from './limits.js';
import { codexLineAction, toolFieldsOf, TranscriptNormaliser, type LineAction, type ToolFields } from './normaliser.js';
import { outputPreview } from './preview.js';
import { codexToolKind, filesSubject, toolSummary, type SummaryFacts } from './summary.js';
import { arr, basename, capUtf8, firstLine, num, obj, resolvePath, str, timeOf, type Json } from './text.js';
import type { ChatItem, ImageRef, ThinkingItem, ToolItem, ToolStatus } from './types.js';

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

/**
 * Item types that are the clean source. A file that has shown one has the older event kinds
 * only as duplicates. A `Plan` item (one transitional 0.130 file has one and nothing else) or a
 * type not known here does not count.
 */
const ITEM_TYPES: ReadonlySet<string> = new Set([
    'UserMessage',
    'AgentMessage',
    'Reasoning',
    'CommandExecution',
    'FileChange',
    'ImageView',
    'Extension',
    'SubAgentActivity',
    'CollabAgentToolCall',
    'ContextCompaction',
    'EnteredReviewMode',
    'ExitedReviewMode',
    'WebSearch'
]);

/** User text Codex injects for the model, never typed: tags it wraps context in, and AGENTS.md. */
const INJECTED_TAGS = /^\s*<(?:environment_context|user_instructions|turn_aborted|user_action|subagent_notification|recommended_plugins|user_shell_command|permissions instructions|INSTRUCTIONS)[\s>]/;

function injected(text: string): boolean {
    return INJECTED_TAGS.test(text) || /^\s*# AGENTS\.md instructions\b/.test(text);
}

function parseArguments(raw: unknown): Json {
    if (typeof raw !== 'string') return obj(raw) ?? {};
    try {
        return obj(JSON.parse(raw)) ?? {};
    } catch {
        return {};
    }
}

/** A JSON object in a string, or undefined when it is not one. */
function parseObject(text: string): Json | undefined {
    if (!text.trimStart().startsWith('{')) return undefined;
    try {
        return obj(JSON.parse(text));
    } catch {
        return undefined;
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

/** A prompt's picture, in a `UserMessage` item: a data URL (`image`) or a file (`local_image`). */
function isPictureInput(type: string | undefined): boolean {
    return type === 'image' || type === 'local_image';
}

/**
 * A call's tool name. An MCP tool is named bare with its server in `namespace`
 * (`mcp__computer_use__`) on the versions surveyed; it is joined into `mcp__server__tool` so it
 * reads like every other MCP call.
 */
function callName(p: Json): string {
    const name = str(p.name) ?? 'tool';
    const namespace = str(p.namespace);
    if (namespace === undefined || !namespace.startsWith('mcp__') || name.startsWith('mcp__')) return name;
    return namespace.endsWith('__') ? `${namespace}${name}` : `${namespace}__${name}`;
}

/**
 * The patch a shell call runs, when the call is `apply_patch` in disguise: the oldest releases
 * ran it as `["apply_patch", "*** Begin Patch…"]`, and a script can start with `apply_patch
 * <<'EOF'`. Null for anything else.
 */
function patchFromCommand(args: Json): string | null {
    const argv = arr(args.command).map((a) => str(a) ?? '');
    if (argv.length >= 2 && (argv[0] === 'apply_patch' || argv[0] === 'applypatch') && (argv[1] ?? '').includes('*** Begin Patch')) return argv[1] as string;
    const script = str(args.cmd) ?? (argv.length >= 3 ? codexCommandLine(argv) : undefined);
    if (script === undefined || !/^\s*(?:cd\s+\S+\s*&&\s*)?apply_?patch\b/.test(script)) return null;
    const begin = script.indexOf('*** Begin Patch');
    if (begin === -1) return null;
    const end = script.indexOf('*** End Patch', begin);
    return script.slice(begin, end === -1 ? undefined : end + '*** End Patch'.length);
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

/** What an older shell (or patch) result says once its header is read. */
interface ShellOutput {
    /** The command's own output, without the header. */
    readonly body: string;
    readonly exitCode: number | null;
    readonly durationMs: number | null;
    /** The unified-exec session of a command still running, polled later by `write_stdin`. */
    readonly session: string | null;
}

/** The labels an older result's header starts with. */
const HEADER_START = /^(?:Command: |Chunk ID: |Wall time: |Process exited with code |Process running with session ID |Original token count: |Exit code: |Output:)/;

/** Bytes searched for the end of a header: a `Command:` line repeats the command, heredocs and all. */
const HEADER_SCAN = 64 * 1024;

/**
 * Reads an older result: a JSON string `{output, metadata: {exit_code, duration_seconds}}`
 * (`shell`, `apply_patch`), or a header of labelled lines ending at `Output:` (unified exec,
 * `apply_patch` text, MCP), or anything else, whose exit code is looked for in its first bytes.
 */
function parseShellOutput(text: string): ShellOutput {
    const json = text.startsWith('{') ? parseObject(text) : undefined;
    if (json !== undefined && typeof json.output === 'string') {
        const metadata = obj(json.metadata);
        const secs = num(metadata?.duration_seconds);
        return { body: json.output, exitCode: num(metadata?.exit_code) ?? null, durationMs: secs !== undefined ? Math.round(secs * 1000) : null, session: null };
    }
    if (HEADER_START.test(text)) {
        const scan = text.length > HEADER_SCAN ? text.slice(0, HEADER_SCAN) : text;
        const marker = /(?:^|\n)Output:(?:\r?\n|$)/.exec(scan);
        if (marker !== null) {
            const header = scan.slice(0, marker.index);
            const exit = /^(?:Process exited with code|Exit code:) (-?\d+)\r?$/m.exec(header);
            const wall = /^Wall time: (\d+(?:\.\d+)?) seconds\r?$/m.exec(header);
            const session = /^Process running with session ID (\d+)\r?$/m.exec(header);
            return {
                body: text.slice(marker.index + marker[0].length),
                exitCode: exit !== null ? Number(exit[1]) : null,
                durationMs: wall !== null ? Math.round(Number(wall[1]) * 1000) : null,
                session: exit === null && session !== null ? (session[1] as string) : null
            };
        }
    }
    return { body: text, exitCode: legacyExitCode(text), durationMs: null, session: null };
}

/** Characters of a running command's output kept from each end while its polls come in. */
const SESSION_TEXT = 512 * 1024;

function appendCapped(a: string, b: string): string {
    const joined = a + b;
    return joined.length <= SESSION_TEXT * 2 ? joined : `${joined.slice(0, SESSION_TEXT)}\n…\n${joined.slice(-SESSION_TEXT)}`;
}

/** Text compared to tell the two copies of one prompt or reply apart from two that differ. */
function twinKey(text: string): string {
    return (text.length > 64 * 1024 ? text.slice(0, 64 * 1024) : text).replace(/\s+/g, '');
}

interface OpenExec {
    readonly callId: string;
    readonly imageViews: string[];
    readonly at: number;
}

interface Twin {
    readonly kind: 'prompt' | 'agent-text';
    readonly source: 'event' | 'response';
    readonly id: string;
    readonly key: string;
}

export class CodexNormaliser extends TranscriptNormaliser {
    readonly agent = 'codex' as const;

    /** True once an item of `ITEM_TYPES` was read: the older event kinds are then duplicates. */
    private sawItems = false;
    /** True once a `task_started` was read: turns are marked, and a prompt does not start one. */
    private sawTaskStarted = false;
    /**
     * True while the record being read has an `ordinal`. Every record of every file with items
     * surveyed has one and no record of a file without them does, so it tells a window that
     * has not reached an item yet which format it is in, where guessing wrong would add a row
     * a whole read of the file does not have.
     */
    private ordered = false;
    private readonly calls = new Map<string, SummaryFacts>();
    private readonly execs: OpenExec[] = [];
    /**
     * `ImageView` items read with no `exec` call open: a window that started inside a call's
     * frame. The next output with pictures and no call of its own claims them.
     */
    private orphanViews: string[] = [];
    private lastCompaction: string | null = null;
    /** The newest stream-error notice, updated in place while nothing follows it. */
    private lastStreamError: string | null = null;
    /** Older format: prompts and replies seen once, waiting for their other copy. Per turn. */
    private readonly twins: Twin[] = [];
    /** Older format: a running command's session id to its call id. Per turn. */
    private readonly sessions = new Map<string, string>();
    /** Older format: a `write_stdin` call id to the call id of the command it polls. Per turn. */
    private readonly polls = new Map<string, string>();
    /** Older format: a running command's output so far. Per turn. */
    private readonly sessionText = new Map<string, string>();
    /** Older format: a `spawn_agent` call's `agent_type`, until its thread is known. */
    private readonly agentTypes = new Map<string, string>();
    /**
     * The pictures of the newest user `response_item` message (the model's copy of a prompt), as
     * refs into that line, in order, until the prompt that follows takes them (`takePictures`).
     * Codex reads a pasted photo's file into that copy as an `input_image` data URL, while the
     * `UserMessage` item (and an older `user_message` event) names only the file, which the
     * image route never serves (§4). Per turn.
     */
    private userPictures: readonly (ImageRef | null)[] | null = null;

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
        this.ordered = typeof r.ordinal === 'number';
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

    /** Starts a turn, forgetting the older format's per-turn state when it is a new one. */
    private startTurn(id: string, at: number, offset: number): void {
        if (this.currentTurn !== id) {
            this.twins.length = 0;
            this.sessions.clear();
            this.polls.clear();
            this.sessionText.clear();
            this.userPictures = null;
        }
        this.beginTurn(id, at, offset);
    }

    // ── event_msg ───────────────────────────────────────────────────────────────────

    private event(p: Json, at: number, offset: number): void {
        switch (str(p.type)) {
            case 'task_started':
                this.sawTaskStarted = true;
                this.startTurn(str(p.turn_id) ?? `@${offset}`, timeOf(p.started_at) || at, offset);
                return;
            case 'task_complete':
                this.adopt(str(p.turn_id), at);
                this.endTurn(at, num(p.duration_ms) ?? null, offset);
                return;
            case 'turn_aborted': {
                this.adopt(str(p.turn_id), at);
                this.interruptRunning(offset);
                // As Claude's interrupt draws it (§5.2 "Stopped by you"); another reason (a turn
                // replaced by the next) ends the turn without saying who stopped it.
                if (str(p.reason) === 'interrupted') {
                    const turn = this.currentTurn;
                    this.notice(`${turn !== '' ? turn : `@${offset}`}:stopped`, 'interrupted', 'Stopped by you', at, offset);
                }
                this.endTurn(at, num(p.duration_ms) ?? null, offset, 'interrupted');
                return;
            }
            case 'item_completed': {
                const item = obj(p.item) ?? {};
                if (ITEM_TYPES.has(str(item.type) ?? '')) this.sawItems = true;
                this.item(item, p, at, offset);
                return;
            }
            case 'context_compacted':
                this.compaction(at, offset, undefined);
                return;
            case 'error':
                // A turn the API failed. Read in both formats: no item carries it.
                this.notice(`@${offset}`, 'api-error', firstLine((str(p.message) ?? '').trim()) || 'API error', at, offset);
                this.setOutcome('error');
                return;
            case 'stream_error':
                this.streamError(str(p.message) ?? '', at, offset);
                return;
            case 'user_message':
                if (!this.sawItems) this.legacyPrompt(p, at, offset);
                return;
            case 'agent_message':
                if (!this.sawItems) this.legacyAgentText('event', str(p.message) ?? '', `@${offset}`, at, offset);
                return;
            case 'exec_command_end':
                if (!this.sawItems) this.legacyCommandEnd(p, at, offset);
                return;
            case 'patch_apply_end':
                if (!this.sawItems) this.legacyPatchEnd(p, at, offset);
                return;
            case 'mcp_tool_call_end':
                if (!this.sawItems) this.legacyMcpEnd(p, at, offset);
                return;
            case 'collab_agent_spawn_end':
                if (!this.sawItems) this.legacySpawnEnd(p, at, offset);
                return;
            case 'view_image_tool_call':
                if (!this.sawItems) this.legacyViewImage(p, at, offset);
                return;
            case 'entered_review_mode':
                if (!this.sawItems) this.notice(`@${offset}`, 'info', 'Review started', at, offset);
                return;
            case 'exited_review_mode':
                if (!this.sawItems) this.notice(`@${offset}`, 'info', 'Review finished', at, offset);
                return;
            default:
                // `web_search_end` comes just before its `web_search_call`, which is read
                // instead; the collab waiting and close ends add nothing the output lacks.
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
                const content = arr(it.content);
                // Every picture of the prompt, `image` and `local_image` alike, is one
                // `input_image` of the model's copy, in the same order (`takePictures`).
                const inline = this.takePictures(content.filter((raw) => isPictureInput(str(obj(raw)?.type))).length);
                const images: ImageRef[] = [];
                let picture = 0;
                content.forEach((raw, index) => {
                    const c = obj(raw);
                    const type = str(c?.type);
                    const steps: RefStep[] = [['u', index]];
                    const url = str(c?.image_url);
                    const path = str(c?.path);
                    const ref =
                        type === 'image' && url !== undefined
                            ? imageRefFromDataUrl(offset, steps, url, 'Pasted')
                            : type === 'local_image' && path !== undefined
                              ? (inline?.[picture] ?? imageRefFromPath(offset, steps, path, 'Pasted'))
                              : null;
                    if (isPictureInput(type)) picture += 1;
                    if (ref !== null) images.push(ref);
                });
                this.put({ kind: 'prompt', id, turn: this.currentTurn, at: itemAt, text: itemsText(it.content).trim(), images, origin: 'typed' }, offset);
                return;
            }
            case 'AgentMessage':
                this.recovered();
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
            case 'WebSearch':
                // The web search item of 0.147, before `Extension`.
                this.webSearch(id, obj(it.action), str(it.query), 'ok', itemAt, duration, offset);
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

    /**
     * A command from a `CommandExecution` item or an older `exec_command_end`, which carry the
     * same fields. `name` is the tool the row names (`exec`, or the older call's own), and
     * `turn` the turn of the row it replaces.
     */
    private command(id: string, it: Json, at: number, duration: number | null, offset: number, name = 'exec', turn?: string): void {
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
        const inTurn = turn !== undefined ? { turn } : {};

        let fields: ToolFields;
        if (parsed.length > 0 && types.size === 1 && types.has('read')) {
            const paths = parsed.map((c) => resolvePath(cwd ?? this.cwd, str(c.path) ?? str(c.name) ?? ''));
            for (const p of paths) this.notePath(p);
            const facts: SummaryFacts = { tool: 'read', name, subject: filesSubject(paths) };
            fields = {
                id,
                ...inTurn,
                at,
                tool: 'read',
                name,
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
                name,
                listing,
                ...(str(first.query) !== undefined ? { query: str(first.query) as string } : {}),
                ...(path !== undefined ? { subject: basename(path) } : {})
            };
            // rg exits 1 when nothing matched; anything else that failed counted nothing.
            const found = exitCode === 0 ? lineCount(outputText) : exitCode === 1 ? 0 : undefined;
            const counted = found === undefined ? undefined : listing ? { files: found } : { matches: found };
            fields = { id, ...inTurn, at, tool: 'search', name, summary: toolSummary(facts, false), status, durationMs, command, output: outputPreview(outputText, exitCode), facts: counted };
        } else {
            const facts: SummaryFacts = { tool: 'shell', name, command: line };
            fields = { id, ...inTurn, at, tool: 'shell', name, summary: toolSummary(facts, false), status, durationMs, command, output: outputPreview(outputText, exitCode), facts: shellFacts(outputText) };
        }
        this.put(this.tool(fields), offset);
    }

    /**
     * One row per changed file. When an `apply_patch` call already made rows under this id
     * (`id`, `id:1`, …), each change updates the row showing its path, whatever order the
     * changes come in (`patch_apply_end` keys them by path, in no fixed order); a change no row
     * shows gets the next free index, and a row no change names still takes the status.
     */
    private fileChanges(id: string, changes: Json, status: ToolStatus, at: number, offset: number, durationMs: number | null = null): void {
        const parts: { readonly id: string; readonly path: string }[] = [];
        for (let index = 0; ; index += 1) {
            const partId = index === 0 ? id : `${id}:${index}`;
            const part = this.get<ToolItem>(partId);
            if (part?.kind !== 'tool' || (part.tool !== 'edit' && part.tool !== 'write')) break;
            parts.push({ id: partId, path: part.file?.path ?? '' });
        }
        const claimed = new Set<string>();
        let next = parts.length;
        Object.entries(changes).forEach(([path, raw], index) => {
            const change = obj(raw) ?? {};
            const type = str(change.type);
            const absolute = resolvePath(this.cwd, path);
            const moveTo = str(change.move_path);
            const target = moveTo !== undefined ? resolvePath(this.cwd, moveTo) : absolute;
            let partId: string;
            if (parts.length === 0) {
                partId = index === 0 ? id : `${id}:${index}`;
            } else {
                const match = parts.find((p) => !claimed.has(p.id) && (p.path === target || p.path === absolute));
                partId = match?.id ?? `${id}:${next++}`;
            }
            claimed.add(partId);
            const existing = this.get<ToolItem>(partId);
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
                    id: partId,
                    ...(existing?.kind === 'tool' ? { turn: existing.turn } : {}),
                    at: existing?.kind === 'tool' ? existing.at : at,
                    tool: facts.tool,
                    name: 'apply_patch',
                    summary: toolSummary(facts, status === 'running'),
                    status,
                    durationMs: durationMs ?? (existing?.kind === 'tool' ? existing.durationMs : null),
                    file,
                    diff
                }),
                offset
            );
            if (status === 'ok') this.fileChanged(file);
        });
        for (const part of parts) {
            if (claimed.has(part.id)) continue;
            const item = this.get<ToolItem>(part.id);
            if (item?.kind !== 'tool') continue;
            const facts: SummaryFacts = { tool: item.tool, name: item.name, subject: item.file !== undefined ? basename(item.file.path) : '', created: item.diff?.change === 'create', deleted: item.diff?.change === 'delete', moved: item.diff?.change === 'move' };
            this.put(this.tool({ ...toolFieldsOf(item), status, summary: toolSummary(facts, status === 'running') }), offset);
            if (status === 'ok' && item.file !== undefined) this.fileChanged(item.file);
        }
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

    /**
     * A web search: `search` with its query, or `open_page` / `find_in_page` with the page it
     * read. The older `web_search_call` and the 0.147 `WebSearch` item carry the same `action`.
     */
    private webSearch(id: string, action: Json | undefined, query: string | undefined, status: ToolStatus, at: number, durationMs: number | null, offset: number): void {
        const type = str(action?.type);
        const url = str(action?.url);
        const asked = query ?? str(action?.query) ?? str(arr(action?.queries)[0]);
        const page = (type === 'open_page' || type === 'find_in_page') && url !== undefined;
        const facts: SummaryFacts = page ? { tool: 'fetch', name: 'web_search', url } : { tool: 'fetch', name: 'web_search', webSearch: true, ...(asked !== undefined ? { query: asked } : {}) };
        this.put(this.tool({ id, at, tool: 'fetch', name: 'web_search', summary: toolSummary(facts, false), status, durationMs, url: page ? url : undefined }), offset);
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
                const role = str(p.role);
                if (role === 'user') {
                    this.notePictures(p, offset);
                    // Only the oldest files, with no `task_started` and no `user_message`
                    // events, have nothing else to read a prompt from.
                    if (!this.sawItems && !this.sawTaskStarted && !this.ordered) this.responsePrompt(p, at, offset);
                    return;
                }
                if (role !== 'assistant') return;
                const id = str(p.id) ?? `@${offset}`;
                const existing = this.get(id);
                if (this.sawItems || existing !== undefined) {
                    this.put(this.agentText(id, itemsText(p.content), existing?.at ?? at), offset);
                    return;
                }
                this.legacyAgentText('response', itemsText(p.content), id, at, offset);
                return;
            }
            case 'reasoning': {
                const id = str(p.id) ?? `@${offset}`;
                const summary = arr(p.summary)
                    .map((s) => str(obj(s)?.text) ?? '')
                    .filter((s) => s.trim() !== '');
                if (summary.length === 0 && this.get(id) === undefined) return;
                this.thinking(id, at, null, summary.length > 0 ? summary.join('\n\n') : null, offset);
                return;
            }
            case 'function_call':
            case 'custom_tool_call':
                this.call(p, at, offset);
                return;
            case 'local_shell_call':
                this.localShell(p, at, offset);
                return;
            case 'function_call_output':
            case 'custom_tool_call_output':
                this.output(p, at, offset);
                return;
            case 'web_search_call': {
                if (this.sawItems) return;
                this.webSearch(str(p.id) ?? `@${offset}`, obj(p.action), undefined, str(p.status) === 'failed' ? 'error' : 'ok', at, null, offset);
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
        const name = callName(p);
        const custom = str(p.type) === 'custom_tool_call';
        if (custom && name === 'exec') {
            // A script that runs commands; its commands arrive as items (see the file comment).
            this.execs.push({ callId, imageViews: [], at });
            if (this.execs.length > 64) this.execs.shift();
            return;
        }
        if (!custom && name === 'wait') return; // the exec tool's own polling of a running script
        const args = custom ? {} : parseArguments(p.arguments);
        if (!custom && name === 'write_stdin') {
            // Polling (or typing into) a command still running: its output finishes that
            // command's row. Never a row of its own, like `wait` above.
            const session = str(args.session_id) ?? (num(args.session_id) !== undefined ? String(args.session_id) : undefined);
            const command = session !== undefined ? this.sessions.get(session) : undefined;
            if (command !== undefined) this.polls.set(callId, command);
            return;
        }
        const input = custom ? (str(p.input) ?? '') : '';
        const kind = codexToolKind(name);

        const shellPatch = kind === 'shell' ? patchFromCommand(args) : null;
        if (name === 'apply_patch' || shellPatch !== null) {
            this.patchCall(callId, shellPatch ?? (input !== '' ? input : (str(args.input) ?? str(args.patch) ?? '')), at, offset);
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
                const type = str(args.agent_type);
                if (name === 'spawn_agent' && type !== undefined && type !== '') {
                    this.agentTypes.set(callId, type);
                    if (this.agentTypes.size > 256) {
                        const oldest = this.agentTypes.keys().next().value;
                        if (oldest !== undefined) this.agentTypes.delete(oldest);
                    }
                }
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
        this.remember(callId, facts);
        this.put(this.tool({ id: callId, at, tool: kind, name, summary: toolSummary(facts, true), status: 'running', command, file, questions }), offset);
    }

    private remember(callId: string, facts: SummaryFacts): void {
        this.calls.set(callId, facts);
        if (this.calls.size > 4000) {
            const oldest = this.calls.keys().next().value;
            if (oldest !== undefined) this.calls.delete(oldest);
        }
    }

    /** An `apply_patch` call: a running edit or write row per file the patch names. */
    private patchCall(callId: string, patch: string, at: number, offset: number): void {
        const name = 'apply_patch';
        diffsFromApplyPatch(patch).forEach((f, index) => {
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
    }

    /** The oldest releases' `local_shell_call`: `action.command` as argv, its output as a function's. */
    private localShell(p: Json, at: number, offset: number): void {
        const callId = str(p.call_id) ?? str(p.id) ?? `@${offset}`;
        const action = obj(p.action) ?? {};
        const patch = patchFromCommand({ command: action.command });
        if (patch !== null) {
            this.patchCall(callId, patch, at, offset);
            return;
        }
        const line = codexCommandLine(action.command);
        const facts: SummaryFacts = { tool: 'shell', name: 'local_shell', command: line };
        this.remember(callId, facts);
        this.put(
            this.tool({ id: callId, at, tool: 'shell', name: 'local_shell', summary: toolSummary(facts, true), status: 'running', command: capUtf8(line, TRANSCRIPT_LIMITS.commandBytes).text }),
            offset
        );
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
            const [exec] = execIndex !== -1 ? this.execs.splice(execIndex, 1) : [{ callId, imageViews: this.orphanViews, at }];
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
            if (!this.sawItems && !this.ordered && !orphaned) {
                // An older file has no `CommandExecution` items: the script is its own row.
                const text = typeof out === 'string' ? out : itemsText(out);
                const started = exec?.at ?? at;
                this.put(
                    this.tool({
                        id: callId,
                        at: started,
                        tool: 'other',
                        name: 'exec',
                        summary: toolSummary({ tool: 'other', name: 'exec' }, false),
                        status: 'ok',
                        durationMs: started > 0 && at >= started ? at - started : null,
                        output: text.trim() !== '' ? outputPreview(text, null) : undefined,
                        images: leftover
                    }),
                    offset
                );
                return;
            }
            if (leftover.length > 0) {
                this.put(
                    this.tool({ id: callId, at, tool: 'other', name: 'exec', summary: toolSummary({ tool: 'other', name: 'exec' }, false), status: 'ok', images: leftover }),
                    offset
                );
            }
            return;
        }

        const polled = this.polls.get(callId);
        if (polled !== undefined) {
            this.polls.delete(callId);
            this.pollOutput(polled, typeof out === 'string' ? out : itemsText(out), at, offset);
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
        // Shell, patch and MCP results open with a header of labelled lines on the older
        // versions; only a shell or a patch has an exit code that says how it went.
        const read = item.tool === 'shell' || item.tool === 'edit' || item.tool === 'write' || item.tool === 'mcp' || item.tool === 'other' ? parseShellOutput(text) : null;
        const exitCode = item.tool === 'shell' || item.tool === 'edit' || item.tool === 'write' ? (read?.exitCode ?? null) : null;
        const open = item.status === 'running' || item.status === 'pending-permission';
        // A command that is still running (`Process running with session ID 7`) stays running
        // until a `write_stdin` poll or its `exec_command_end` says how it ended.
        const session = open && item.tool === 'shell' ? (read?.session ?? null) : null;
        let status: ToolStatus = !open ? item.status : session !== null ? 'running' : exitCode !== null && exitCode !== 0 ? 'error' : 'ok';
        let subagent = item.subagent;
        let failure: string | null = null;
        if (item.tool === 'agent' && item.name === 'spawn_agent' && subagent === undefined) {
            // The older output names the child thread: `{agent_id, nickname}`. A refused spawn
            // answers in plain text.
            const result = parseObject(text);
            const thread = str(result?.agent_id);
            if (thread !== undefined && thread !== '') subagent = { thread, type: this.agentTypes.get(callId) ?? str(result?.nickname) ?? 'subagent', steps: null };
            else if (open && result === undefined && text.trim() !== '') {
                status = 'error';
                failure = text;
            }
        }
        this.agentTypes.delete(callId);
        const measured = item.at > 0 && at >= item.at ? at - item.at : null;
        let fields: ToolFields = {
            ...toolFieldsOf(item),
            // An item that already finished the call (a sleep's `Extension`) wrote the better line.
            summary: open && session === null ? toolSummary(facts, false) : item.summary,
            status,
            durationMs: item.durationMs ?? (session !== null ? null : (read?.durationMs ?? measured)),
            images: [...item.images, ...images],
            subagent
        };
        if (item.tool === 'shell' || item.tool === 'question' || item.tool === 'mcp' || item.tool === 'other') {
            const body = read?.body ?? text;
            if (body !== '' && item.output === undefined) fields = { ...fields, output: outputPreview(body, exitCode) };
            if (item.tool === 'shell' && body !== '' && item.facts === undefined && session === null) fields = { ...fields, facts: shellFacts(body) };
        }
        if (failure !== null) fields = { ...fields, output: outputPreview(failure, null) };
        if (session !== null) {
            this.sessions.set(session, callId);
            this.sessionText.set(callId, read?.body ?? '');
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

    /** A `write_stdin` poll's output: the command it polls runs on, or has ended. */
    private pollOutput(callId: string, text: string, at: number, offset: number): void {
        const item = this.get<ToolItem>(callId);
        if (item?.kind !== 'tool' || item.status !== 'running') return;
        const read = parseShellOutput(text);
        const sofar = appendCapped(this.sessionText.get(callId) ?? '', read.body);
        const done = read.exitCode !== null;
        if (done) {
            this.sessionText.delete(callId);
            for (const [session, command] of this.sessions) if (command === callId) this.sessions.delete(session);
        } else {
            this.sessionText.set(callId, sofar);
        }
        const facts: SummaryFacts = { tool: item.tool, name: item.name, command: item.command ?? '' };
        this.put(
            this.tool({
                ...toolFieldsOf(item),
                status: !done ? 'running' : read.exitCode !== 0 ? 'error' : 'ok',
                summary: done ? toolSummary(facts, false) : item.summary,
                durationMs: done && item.at > 0 && at >= item.at ? at - item.at : item.durationMs,
                output: sofar !== '' ? outputPreview(sofar, read.exitCode) : item.output,
                facts: done && sofar !== '' ? shellFacts(sofar) : item.facts
            }),
            offset
        );
    }

    // ── the older format ────────────────────────────────────────────────────────────

    /** A turn that had failed has an answer after all (Claude's adapter does the same). */
    private recovered(): void {
        if (this.turn !== null && this.turn.outcome === 'error') this.setOutcome('done');
    }

    /**
     * True when `text` is the other copy of a prompt or reply already shown in this turn: the
     * item then only gains this line as a source.
     */
    private twin(kind: Twin['kind'], source: Twin['source'], text: string, offset: number): boolean {
        const key = twinKey(text);
        const index = this.twins.findIndex((t) => t.kind === kind && t.source !== source && t.key === key);
        if (index === -1) return false;
        const [found] = this.twins.splice(index, 1);
        const item = this.get<ChatItem>(found?.id);
        if (item !== undefined) this.put(item, offset);
        return true;
    }

    private keepTwin(kind: Twin['kind'], source: Twin['source'], id: string, text: string): void {
        this.twins.push({ kind, source, id, key: twinKey(text) });
        if (this.twins.length > 16) this.twins.shift();
    }

    private legacyAgentText(source: Twin['source'], text: string, id: string, at: number, offset: number): void {
        if (text.trim() === '') return;
        if (this.twin('agent-text', source, text, offset)) return;
        this.recovered();
        this.put(this.agentText(id, text, at), offset);
        this.keepTwin('agent-text', source, id, text);
    }

    private legacyPrompt(p: Json, at: number, offset: number): void {
        const images: ImageRef[] = [];
        const urls = arr(p.images);
        const paths = arr(p.local_images);
        // The event splits the pictures into two lists and so loses their order in the model's
        // copy: its files are pointed at that copy only when they are all of its pictures.
        const held = this.takePictures(paths.length);
        const inline = urls.length === 0 ? held : null;
        urls.forEach((raw, index) => {
            const url = str(raw);
            const ref = url === undefined ? null : imageRefFromDataUrl(offset, [['m', index]], url, 'Pasted');
            if (ref !== null) images.push(ref);
        });
        paths.forEach((raw, index) => {
            const path = str(raw);
            const ref = path === undefined ? null : (inline?.[index] ?? imageRefFromPath(offset, [['l', index]], path, 'Pasted'));
            if (ref !== null) images.push(ref);
        });
        this.prompt('event', (str(p.message) ?? '').trim(), images, at, offset);
    }

    /**
     * A user `response_item` message: its `input_image` pictures, held for the prompt that
     * follows. A copy of injected context alone (`<environment_context>`, AGENTS.md), with no
     * picture, leaves what is held alone; any other user message replaces it, so a later prompt
     * never takes an earlier one's pictures.
     */
    private notePictures(p: Json, offset: number): void {
        const content = arr(p.content);
        const pictures: (ImageRef | null)[] = [];
        let words = false;
        content.forEach((raw, index) => {
            const c = obj(raw);
            const type = str(c?.type);
            if (type === 'input_image') {
                const url = str(c?.image_url);
                pictures.push(url === undefined ? null : imageRefFromDataUrl(offset, [['c', index]], url, 'Pasted'));
            } else if (type === 'input_text' && !injected(str(c?.text) ?? '')) {
                words = true;
            }
        });
        if (pictures.length === 0 && !words) return;
        this.userPictures = pictures;
    }

    /**
     * The held pictures for a prompt with `count` of them, or null when there are none held or
     * their number differs (a picture Codex could not read is a line of text in the copy, and a
     * wrong picture is worse than a missing one). Either way they are let go.
     */
    private takePictures(count: number): readonly (ImageRef | null)[] | null {
        const held = this.userPictures;
        this.userPictures = null;
        return held !== null && count > 0 && held.length === count ? held : null;
    }

    /** A prompt from a `response_item` user message, in a file that has no other source. */
    private responsePrompt(p: Json, at: number, offset: number): void {
        const images: ImageRef[] = [];
        arr(p.content).forEach((raw, index) => {
            const c = obj(raw);
            const url = str(c?.image_url);
            if (str(c?.type) !== 'input_image' || url === undefined) return;
            const ref = imageRefFromDataUrl(offset, [['c', index]], url, 'Pasted');
            if (ref !== null) images.push(ref);
        });
        this.prompt('response', itemsText(p.content).trim(), images, at, offset);
    }

    /**
     * A prompt. In a file with no `task_started` it also starts a turn, named by its own
     * offset, so the turn before it folds with a turn-end of its own (`beginTurn`).
     */
    private prompt(source: Twin['source'], text: string, images: ImageRef[], at: number, offset: number): void {
        if (text === '' && images.length === 0) return;
        if (injected(text)) return;
        if (this.twin('prompt', source, text, offset)) return;
        const id = `@${offset}`;
        if (!this.sawTaskStarted) this.startTurn(id, at, offset);
        this.put({ kind: 'prompt', id, turn: this.currentTurn, at, text, images, origin: 'typed' }, offset);
        this.keepTwin('prompt', source, id, text);
    }

    /** `exec_command_end`: the command's row, with `parsed_cmd` making a read or a search. */
    private legacyCommandEnd(p: Json, at: number, offset: number): void {
        const callId = str(p.call_id) ?? `@${offset}`;
        const existing = this.get(callId);
        if (existing !== undefined && existing.kind !== 'tool') return;
        const item = existing as ToolItem | undefined;
        // A patch run through the shell is its edit rows; `patch_apply_end` finishes them.
        if (item !== undefined && (item.tool === 'edit' || item.tool === 'write')) return;
        // The end of a command whose call is not in the file is still a command that ran.
        const fields = p.command === undefined && item?.command !== undefined ? { ...p, command: item.command } : p;
        const measured = item !== undefined && item.at > 0 && at >= item.at ? at - item.at : null;
        this.command(callId, fields, item?.at ?? at, measured, offset, item?.name ?? 'exec_command', item?.turn);
    }

    /** `patch_apply_end`: the call's rows by path, with the real diffs and the outcome. */
    private legacyPatchEnd(p: Json, at: number, offset: number): void {
        const state = str(p.status);
        const status: ToolStatus = p.success === false || state === 'failed' ? 'error' : state === 'declined' ? 'denied' : 'ok';
        this.fileChanges(str(p.call_id) ?? `@${offset}`, obj(p.changes) ?? {}, status, at, offset);
    }

    /** `mcp_tool_call_end`: the call's server and tool, outcome and duration. */
    private legacyMcpEnd(p: Json, at: number, offset: number): void {
        const callId = str(p.call_id) ?? `@${offset}`;
        const existing = this.get(callId);
        if (existing !== undefined && existing.kind !== 'tool') return;
        const item = existing as ToolItem | undefined;
        const invocation = obj(p.invocation) ?? {};
        const server = str(invocation.server);
        const tool = str(invocation.tool);
        const name = server !== undefined && tool !== undefined ? `mcp__${server}__${tool}` : (item?.name ?? 'mcp');
        const result = obj(p.result);
        const ok = obj(result?.Ok);
        const failed = (result !== undefined && 'Err' in result) || ok?.isError === true;
        const text = ok !== undefined ? itemsText(ok.content) : (str(result?.Err) ?? '');
        const secs = num(obj(p.duration)?.secs);
        const nanos = num(obj(p.duration)?.nanos);
        const durationMs = secs !== undefined ? Math.round(secs * 1000 + (nanos ?? 0) / 1e6) : null;
        const base: ToolFields = item !== undefined ? toolFieldsOf(item) : { id: callId, at, tool: 'mcp', name, summary: '', status: 'running' };
        this.put(
            this.tool({
                ...base,
                tool: 'mcp',
                name,
                summary: toolSummary({ tool: 'mcp', name }, false),
                status: failed ? 'error' : 'ok',
                durationMs: durationMs ?? base.durationMs,
                output: base.output ?? (text.trim() !== '' ? outputPreview(text, null) : undefined)
            }),
            offset
        );
        if (item !== undefined) this.calls.set(callId, { tool: 'mcp', name });
    }

    /** `collab_agent_spawn_end`: the child thread a `spawn_agent` call started. */
    private legacySpawnEnd(p: Json, at: number, offset: number): void {
        const callId = str(p.call_id) ?? `@${offset}`;
        const thread = str(p.new_thread_id);
        if (thread === undefined || thread === '') return;
        const existing = this.get(callId);
        if (existing !== undefined && existing.kind !== 'tool') return;
        const item = existing as ToolItem | undefined;
        const type = this.agentTypes.get(callId) ?? str(p.new_agent_role) ?? str(p.new_agent_nickname) ?? 'subagent';
        const base: ToolFields =
            item !== undefined
                ? toolFieldsOf(item)
                : { id: callId, at, tool: 'agent', name: 'spawn_agent', summary: toolSummary({ tool: 'agent', name: 'spawn_agent', description: firstLine(str(p.prompt) ?? '') || type }, false), status: 'ok' };
        this.put(this.tool({ ...base, subagent: { thread, type, steps: null } }), offset);
    }

    /** `view_image_tool_call`: the picture's path, on the `view_image` call or as its own row. */
    private legacyViewImage(p: Json, at: number, offset: number): void {
        const callId = str(p.call_id) ?? `@${offset}`;
        const path = str(p.path);
        if (path === undefined || path === '') return;
        const file = this.file(path);
        this.notePath(file.path);
        const existing = this.get(callId);
        if (existing !== undefined) {
            if (existing.kind === 'tool' && existing.file === undefined) {
                const facts: SummaryFacts = { tool: 'image-view', name: existing.name, subject: basename(file.path) };
                this.calls.set(callId, facts);
                this.put(this.tool({ ...toolFieldsOf(existing), file, summary: toolSummary(facts, existing.status === 'running') }), offset);
            }
            return;
        }
        this.put(this.tool({ id: callId, at, tool: 'image-view', name: 'view_image', summary: toolSummary({ tool: 'image-view', name: 'view_image', subject: basename(file.path) }, false), status: 'ok', file }), offset);
    }

    /**
     * `stream_error`: the stream broke and Codex is retrying ("Reconnecting… 2/5"). Not a
     * failure (an `error` event is that), so a quiet notice, and one per run of retries: a
     * retry right after the last updates it.
     */
    private streamError(message: string, at: number, offset: number): void {
        const text = firstLine(message.trim()) || 'Reconnecting';
        const last = this.get(this.lastStreamError ?? undefined);
        if (last?.kind === 'notice' && this.lastId() === last.id) {
            this.notice(last.id, 'info', text, last.at, offset);
            return;
        }
        this.notice(`@${offset}`, 'info', text, at, offset);
        this.lastStreamError = `@${offset}`;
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
