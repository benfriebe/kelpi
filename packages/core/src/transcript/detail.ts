/**
 * One item's whole detail, on demand (CHAT-VIEW.md §3.2 `transcript-item`, C3).
 *
 * A window carries every long thing capped: 12 head and 4 tail lines of output, 2 KB of a
 * command, 400 diff lines per file, 64 KB of agent prose. "Show all" asks for the rest, and the
 * daemon answers by reading again the few lines that built the item (`TranscriptNormaliser.
 * sourcesOf`, one checked line each, `readRecordAt`) and handing their parsed records here with
 * the item itself. This module knows where in each agent's records the whole of a part lives,
 * which is format knowledge, so it sits beside the adapters rather than in the daemon.
 *
 *   | Part     | Claude Code                                         | Codex                                                    |
 *   | -------- | --------------------------------------------------- | -------------------------------------------------------- |
 *   | `output` | the `tool_result` (Bash: `toolUseResult.stdout`/`stderr`), a `!` line's `<bash-stdout>` | `CommandExecution.aggregated_output`, a call's output, `exec_command_end` |
 *   | `input`  | the `tool_use` input (Bash: the command)            | the call's arguments or input, a command's argv          |
 *   | `diff`   | `toolUseResult.structuredPatch`, a created file's content, else the call's strings | the `FileChange`, `patch_apply_end` or `apply_patch` file |
 *   | `text`   | an agent reply's text blocks, a thinking block, a notice's summary | an `AgentMessage`, a `Reasoning` summary, a compaction's message |
 *
 * Every text comes back capped at `TRANSCRIPT_LIMITS.detailBytes` (256 KB) with `truncated`,
 * ANSI removed from command output; every diff at `detailDiffLines` (5,000) with `more`.
 *
 * **`originalFile` never leaves here.** An Edit or Write result carries the whole file as it was
 * before the change; the diff is built from `structuredPatch` (or the call's own strings) field
 * by field, as the adapter does, and no `toolUseResult` is ever returned wholesale.
 */

import { contentText } from './claude.js';
import { codexCommandLine } from './codex.js';
import { diffFromContent, diffFromStrings, diffFromStructuredPatch, diffFromUnified, diffsFromApplyPatch } from './diff.js';
import { TRANSCRIPT_LIMITS } from './limits.js';
import { stripAnsi } from './preview.js';
import { arr, capUtf8, obj, str, stripTags, tagText, type Json } from './text.js';
import type { ChatItem, Diff, ToolKind, TranscriptAgent } from './types.js';

export type DetailPart = 'output' | 'diff' | 'input' | 'text';

export type ItemDetail = { readonly text: string; readonly truncated: boolean } | { readonly diff: Diff };

/** A record behind an item: the byte offset of its line and the line parsed. */
export interface DetailRecord {
    readonly offset: number;
    readonly record: unknown;
}

/**
 * What finding an item's detail needs to know about the item: a few hundred bytes, so a daemon
 * can remember it for every item it sent (`detailSubject`) without keeping the items.
 */
export interface DetailSubject {
    readonly kind: ChatItem['kind'];
    readonly id: string;
    /** A tool item's kind and the agent's own tool name. */
    readonly tool?: ToolKind;
    readonly name?: string;
    /** A tool item's diff or file path, absolute. */
    readonly path?: string;
    /** The start of an agent reply as the window showed it (64 characters). */
    readonly shown?: string;
}

export function detailSubject(item: ChatItem): DetailSubject {
    switch (item.kind) {
        case 'tool': {
            const path = item.diff?.path ?? item.file?.path;
            return { kind: 'tool', id: item.id, tool: item.tool, name: item.name, ...(path !== undefined ? { path } : {}) };
        }
        case 'agent-text':
            return { kind: 'agent-text', id: item.id, shown: item.markdown.slice(0, 64) };
        default:
            return { kind: item.kind, id: item.id };
    }
}

interface ToolSubject {
    readonly id: string;
    readonly tool: ToolKind;
    readonly name: string;
    readonly path: string | undefined;
}

function textDetail(text: string | null | undefined, ansi = false): ItemDetail | null {
    if (text === null || text === undefined) return null;
    const capped = capUtf8(ansi ? stripAnsi(text) : text, TRANSCRIPT_LIMITS.detailBytes);
    return { text: capped.text, truncated: capped.cut };
}

function diffDetail(diff: Diff | null): ItemDetail | null {
    return diff === null ? null : { diff };
}

const pretty = (value: unknown): string => JSON.stringify(value, null, 2);

/**
 * The whole of `part` for `item`, from the records that built it (file order), or null when the
 * item has no such part or its records no longer hold it.
 */
export function itemDetail(agent: TranscriptAgent, item: ChatItem | DetailSubject, records: readonly DetailRecord[], part: DetailPart): ItemDetail | null {
    const subject = 'turn' in item ? detailSubject(item) : item;
    const parsed = records.map((r) => obj(r.record)).filter((r): r is Json => r !== undefined);
    if (subject.kind === 'tool') {
        if (part === 'text') return null;
        const tool: ToolSubject = { id: subject.id, tool: subject.tool ?? 'other', name: subject.name ?? '', path: subject.path };
        return agent === 'claude' ? claudeTool(tool, parsed, part) : codexTool(tool, parsed, part);
    }
    if (part !== 'text') return null;
    switch (subject.kind) {
        case 'agent-text':
            return textDetail(agent === 'claude' ? claudeReplyText(parsed, subject.shown ?? '') : codexMessageText(parsed, subject.id));
        case 'thinking':
            return textDetail(agent === 'claude' ? claudeThinking(parsed) : codexReasoning(parsed, subject.id));
        case 'notice':
            return textDetail(agent === 'claude' ? claudeNoticeDetail(parsed) : codexNoticeDetail(parsed));
        default:
            // A prompt, a peer's message and a turn end are never cut in a window.
            return null;
    }
}

// ── Claude Code ─────────────────────────────────────────────────────────────────────

function claudeBlocks(record: Json): readonly Json[] {
    const content = obj(record.message)?.content;
    if (typeof content === 'string') return [{ type: 'text', text: content }];
    return arr(content)
        .map(obj)
        .filter((b): b is Json => b !== undefined);
}

function claudeToolUse(records: readonly Json[], id: string): Json | undefined {
    for (const record of records) {
        if (str(record.type) !== 'assistant') continue;
        const block = claudeBlocks(record).find((b) => str(b.type) === 'tool_use' && str(b.id) === id);
        if (block !== undefined) return block;
    }
    return undefined;
}

/** The `tool_result` block for `id`, and the record's `toolUseResult` when it describes it. */
function claudeToolResult(records: readonly Json[], id: string): { readonly block: Json; readonly structured: Json | undefined } | undefined {
    for (const record of records) {
        if (str(record.type) !== 'user') continue;
        const blocks = claudeBlocks(record).filter((b) => str(b.type) === 'tool_result');
        const block = blocks.find((b) => str(b.tool_use_id) === id);
        // `toolUseResult` is per record: it describes the result only when the record has one.
        if (block !== undefined) return { block, structured: blocks.length === 1 ? obj(record.toolUseResult) : undefined };
    }
    return undefined;
}

/** A `!` shell line's records: its `<bash-input>` and `<bash-stdout>` / `<bash-stderr>` prompts. */
function claudeBangText(records: readonly Json[], tag: 'bash-input' | 'output'): string | null {
    for (const record of records) {
        if (str(record.type) !== 'user') continue;
        const text = contentText(obj(record.message)?.content);
        if (tag === 'bash-input') {
            const input = tagText(text, 'bash-input');
            if (input !== null) return input;
            continue;
        }
        const stdout = tagText(text, 'bash-stdout');
        const stderr = tagText(text, 'bash-stderr');
        if (stdout !== null || stderr !== null) return [stdout ?? '', stderr ?? ''].filter((s) => s !== '').join('\n');
    }
    return null;
}

function claudeTool(item: ToolSubject, records: readonly Json[], part: Exclude<DetailPart, 'text'>): ItemDetail | null {
    const call = claudeToolUse(records, item.id);
    const input = obj(call?.input);
    if (part === 'input') {
        if (call === undefined) return textDetail(item.name === '!' ? claudeBangText(records, 'bash-input') : null);
        if (item.tool === 'shell' && str(input?.command) !== undefined) return textDetail(str(input?.command));
        return textDetail(pretty(input ?? {}));
    }

    const result = claudeToolResult(records, item.id);
    if (part === 'output') {
        if (result === undefined) return textDetail(item.name === '!' ? claudeBangText(records, 'output') : null, true);
        const stdout = str(result.structured?.stdout);
        const stderr = str(result.structured?.stderr);
        if (item.tool === 'shell' && (stdout !== undefined || stderr !== undefined)) {
            return textDetail([stdout ?? '', stderr ?? ''].filter((s) => s !== '').join('\n'), true);
        }
        return textDetail(resultText(result.block.content), true);
    }

    // diff: Edit and Write only, from the structured patch or the call's own strings.
    if (item.tool !== 'edit' && item.tool !== 'write') return null;
    const path = item.path;
    if (path === undefined) return null;
    const lines = TRANSCRIPT_LIMITS.detailDiffLines;
    const structured = result?.structured;
    if (item.tool === 'write') {
        const created = str(structured?.type) === 'create';
        const content = str(structured?.content) ?? str(input?.content);
        if ((created || structured === undefined) && content !== undefined) return diffDetail(diffFromContent(path, content, 'create', lines));
        const patch = diffFromStructuredPatch(path, structured?.structuredPatch, 'edit', lines);
        if (patch !== null && patch.hunks.length > 0) return diffDetail(patch);
        return content !== undefined ? diffDetail(diffFromContent(path, content, 'create', lines)) : null;
    }
    const patch = structured === undefined ? null : diffFromStructuredPatch(path, structured.structuredPatch, 'edit', lines);
    if (patch !== null && patch.hunks.length > 0) return diffDetail(patch);
    const before = str(input?.old_string);
    const after = str(input?.new_string);
    if (before === undefined && after === undefined) return null;
    return diffDetail(diffFromStrings(path, before ?? '', after ?? '', lines));
}

/** A tool result's text: its string, or its text items joined (images and documents left out). */
function resultText(content: unknown): string {
    if (typeof content === 'string') return content;
    return arr(content)
        .map(obj)
        .filter((b): b is Json => b !== undefined && str(b.type) === 'text')
        .map((b) => str(b.text) ?? '')
        .join('\n');
}

/**
 * An agent reply's whole text. Claude Code writes one block per record, so the records behind a
 * text item are exactly its text blocks, merged as the adapter merges them. An older record that
 * holds several blocks has its runs of text told apart by the start the window already showed.
 */
function claudeReplyText(records: readonly Json[], shown: string): string | null {
    const parts: string[] = [];
    for (const record of records) {
        if (str(record.type) !== 'assistant') continue;
        const blocks = claudeBlocks(record);
        if (blocks.length <= 1) {
            const block = blocks[0];
            if (block !== undefined && str(block.type) === 'text') parts.push(str(block.text) ?? '');
            continue;
        }
        const runs: string[][] = [];
        let run: string[] | null = null;
        for (const block of blocks) {
            if (str(block.type) === 'text') {
                if (run === null) {
                    run = [];
                    runs.push(run);
                }
                run.push(str(block.text) ?? '');
            } else {
                run = null;
            }
        }
        const head = shown.slice(0, 64);
        const match = runs.map((r) => r.join('\n\n')).find((text) => text.startsWith(head)) ?? runs[0]?.join('\n\n');
        if (match !== undefined) parts.push(match);
    }
    return parts.length === 0 ? null : parts.join('\n\n');
}

function claudeThinking(records: readonly Json[]): string | null {
    for (const record of records) {
        if (str(record.type) !== 'assistant') continue;
        const block = claudeBlocks(record).find((b) => str(b.type) === 'thinking');
        const text = str(block?.thinking);
        if (text !== undefined && text.trim() !== '') return text;
    }
    return null;
}

/** A notice's folded detail: a compaction's summary, a slash command's output, a recap. */
function claudeNoticeDetail(records: readonly Json[]): string | null {
    let found: string | null = null;
    for (const record of records) {
        const type = str(record.type);
        if (type === 'user') {
            const text = contentText(obj(record.message)?.content);
            if (record.isCompactSummary === true) return text;
            if (/^<local-command-std(?:out|err)>/.test(text.trimStart())) found = stripTags(text);
        } else if (type === 'system') {
            const content = str(record.content);
            if (content !== undefined && content.trim() !== '') found ??= stripTags(content);
        }
    }
    return found;
}

// ── Codex ───────────────────────────────────────────────────────────────────────────

/** The `item_completed` item with this id, if a record holds one. */
function codexItem(records: readonly Json[], id: string): Json | undefined {
    for (const record of records) {
        const payload = obj(record.payload);
        if (str(record.type) !== 'event_msg' || str(payload?.type) !== 'item_completed') continue;
        const item = obj(payload?.item);
        if (item !== undefined && str(item.id) === id) return item;
    }
    return undefined;
}

/** A `response_item` or `event_msg` payload of one of `types` whose `call_id` is `callId`. */
function codexPayload(records: readonly Json[], kind: 'response_item' | 'event_msg', types: readonly string[], callId: string): Json | undefined {
    for (const record of records) {
        if (str(record.type) !== kind) continue;
        const payload = obj(record.payload);
        if (payload !== undefined && types.includes(str(payload.type) ?? '') && str(payload.call_id) === callId) return payload;
    }
    return undefined;
}

function itemsText(content: unknown): string {
    if (typeof content === 'string') return content;
    return arr(content)
        .map(obj)
        .filter((c): c is Json => c !== undefined)
        .filter((c) => ['text', 'Text', 'input_text', 'output_text'].includes(str(c.type) ?? ''))
        .map((c) => str(c.text) ?? '')
        .join('\n');
}

function parseArguments(raw: unknown): unknown {
    if (typeof raw !== 'string') return raw;
    try {
        return JSON.parse(raw);
    } catch {
        return raw;
    }
}

/** `<item id>:<n>` is the n-th file of a multi-file change (the adapter's ids); else the file 0. */
function splitFileIndex(id: string): { readonly base: string; readonly index: number } {
    const m = /^(.*):(\d{1,4})$/.exec(id);
    return m === null ? { base: id, index: 0 } : { base: m[1] as string, index: Number(m[2]) };
}

/** Whether a change's key (absolute, or relative to the session's folder) names the file at `path`. */
function namesPath(key: string, path: string): boolean {
    if (key === path) return true;
    const relative = key.replace(/^\.\//, '');
    return !key.startsWith('/') && relative !== '' && path.endsWith(`/${relative}`);
}

function codexChangeDiff(changes: Json | undefined, index: number, path: string): Diff | null {
    // By the file first (T8: older patch rows are matched by path, and a change map's order is the
    // writer's), by position only when no key names it.
    const entries = Object.entries(changes ?? {});
    const entry = entries.find(([key, raw]) => namesPath(key, path) || namesPath(str(obj(raw)?.move_path) ?? '', path)) ?? entries[index];
    if (entry === undefined) return null;
    const change = obj(entry[1]) ?? {};
    const type = str(change.type);
    const lines = TRANSCRIPT_LIMITS.detailDiffLines;
    const content = str(change.content) ?? '';
    if (type === 'add') return diffFromContent(path, content, 'create', lines);
    if (type === 'delete') return diffFromContent(path, content, 'delete', lines);
    return diffFromUnified(path, str(change.unified_diff) ?? '', str(change.move_path) !== undefined ? 'move' : 'edit', lines);
}

function codexTool(item: ToolSubject, records: readonly Json[], part: Exclude<DetailPart, 'text'>): ItemDetail | null {
    const command = codexItem(records, item.id);
    const call = codexPayload(records, 'response_item', ['function_call', 'custom_tool_call'], item.id);

    if (part === 'input') {
        if (command !== undefined && str(command.type) === 'CommandExecution') return textDetail(codexCommandLine(command.command));
        if (call === undefined) return null;
        if (str(call.type) === 'custom_tool_call') return textDetail(str(call.input) ?? '');
        const args = parseArguments(call.arguments);
        const fields = obj(args);
        if (item.tool === 'shell' && fields !== undefined) {
            const line = str(fields.cmd) ?? (fields.command !== undefined ? codexCommandLine(fields.command) : undefined);
            if (line !== undefined) return textDetail(line);
        }
        return textDetail(typeof args === 'string' ? args : pretty(args ?? {}));
    }

    if (part === 'output') {
        if (command !== undefined) {
            const type = str(command.type);
            if (type === 'CommandExecution') {
                const text = str(command.aggregated_output) ?? [str(command.stdout) ?? '', str(command.stderr) ?? ''].filter((s) => s !== '').join('\n');
                return textDetail(text, true);
            }
            if (type === 'Extension') {
                const results = arr(command.results)
                    .map(obj)
                    .filter((r): r is Json => r !== undefined)
                    .map((r) => `${str(r.title) ?? ''} ${str(r.url) ?? ''}`.trim());
                return results.length > 0 ? textDetail(results.join('\n')) : null;
            }
        }
        const ended = codexPayload(records, 'event_msg', ['exec_command_end'], item.id);
        if (ended !== undefined) {
            const text = str(ended.aggregated_output) ?? [str(ended.stdout) ?? '', str(ended.stderr) ?? ''].filter((s) => s !== '').join('\n');
            return textDetail(text, true);
        }
        const output = codexPayload(records, 'response_item', ['function_call_output', 'custom_tool_call_output'], item.id);
        if (output === undefined) return null;
        return textDetail(typeof output.output === 'string' ? output.output : itemsText(output.output), true);
    }

    // diff
    if (item.tool !== 'edit' && item.tool !== 'write') return null;
    const path = item.path;
    if (path === undefined) return null;
    const { base, index } = splitFileIndex(item.id);
    const candidates: readonly (readonly [string, number])[] = base === item.id ? [[item.id, 0]] : [[base, index], [item.id, 0]];
    for (const [id, at] of candidates) {
        const change = codexItem(records, id);
        if (change !== undefined && str(change.type) === 'FileChange') return diffDetail(codexChangeDiff(obj(change.changes), at, path));
        const applied = codexPayload(records, 'event_msg', ['patch_apply_end'], id);
        if (applied !== undefined) return diffDetail(codexChangeDiff(obj(applied.changes), at, path));
        const patchCall = codexPayload(records, 'response_item', ['function_call', 'custom_tool_call'], id);
        if (patchCall !== undefined) {
            const args = obj(parseArguments(patchCall.arguments));
            const patch = str(patchCall.input) ?? str(args?.input) ?? str(args?.patch) ?? '';
            const file = diffsFromApplyPatch(patch, TRANSCRIPT_LIMITS.detailDiffLines)[at];
            return file === undefined ? null : diffDetail({ ...file.diff, path });
        }
    }
    return null;
}

function codexMessageText(records: readonly Json[], id: string): string | null {
    const item = codexItem(records, id);
    if (item !== undefined) return itemsText(item.content);
    for (const record of records) {
        const payload = obj(record.payload);
        if (str(record.type) === 'response_item' && str(payload?.type) === 'message' && str(payload?.id) === id) return itemsText(payload?.content);
    }
    // An older reply (no items): its id is a byte offset, and the records are only its own (the
    // `agent_message` event and its `response_item` twin), so either one is its text (T8).
    if (id.startsWith('@')) {
        for (const record of records) {
            const payload = obj(record.payload);
            if (str(record.type) === 'response_item' && str(payload?.type) === 'message' && str(payload?.role) === 'assistant') return itemsText(payload?.content);
        }
        for (const record of records) {
            const payload = obj(record.payload);
            if (str(record.type) === 'event_msg' && str(payload?.type) === 'agent_message') return str(payload?.message) ?? null;
        }
    }
    return null;
}

function codexReasoning(records: readonly Json[], id: string): string | null {
    const item = codexItem(records, id);
    const fromItem = arr(item?.summary_text)
        .map((s) => str(s) ?? str(obj(s)?.text) ?? '')
        .filter((s) => s.trim() !== '');
    if (fromItem.length > 0) return fromItem.join('\n\n');
    for (const record of records) {
        const payload = obj(record.payload);
        if (str(record.type) !== 'response_item' || str(payload?.type) !== 'reasoning' || str(payload?.id) !== id) continue;
        const summary = arr(payload?.summary)
            .map((s) => str(obj(s)?.text) ?? '')
            .filter((s) => s.trim() !== '');
        if (summary.length > 0) return summary.join('\n\n');
    }
    return null;
}

function codexNoticeDetail(records: readonly Json[]): string | null {
    for (const record of records) {
        if (str(record.type) !== 'compacted') continue;
        const message = str(obj(record.payload)?.message);
        if (message !== undefined && message.trim() !== '') return message;
    }
    return null;
}
