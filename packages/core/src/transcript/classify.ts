/**
 * The prefix classifier (CHAT-VIEW.md §1.2, §1.5 point 1, §3.3 step 2).
 *
 * More than half of a Claude transcript's records are noise for Chat (`api-request*`,
 * `data-flow-records`, file-history snapshots), and the noisy ones include the multi-megabyte
 * lines: an `api-request-blob` repeats a whole request, images included. Codex's `compacted`
 * line carries the entire new context. Parsing those to learn they are noise is most of the
 * cost of reading a transcript, so every line is sorted first by a few substring tests on its
 * first `TRANSCRIPT_LIMITS.prefixBytes` bytes, and only the lines Chat uses are parsed.
 *
 * ## Where the markers are, as surveyed
 *
 * **Claude Code.** A record that is not part of the conversation starts with its type:
 * `{"type":"api-request-blob",…`. A conversation record starts with `{"parentUuid":…` and the
 * position of its type depends on the kind, which §1.2's "within the first 300 bytes" does not
 * quite capture:
 *
 *   - `user` and `system`: `"type":"user"` (or `"system"`) comes third or fourth, before
 *     `message`, under 128 bytes in. A tool result's `"type":"tool_result"` follows inside
 *     `message.content`, under 384 bytes in.
 *   - `assistant`: the whole `message` object comes BEFORE the top-level type, so
 *     `"type":"assistant"` can sit megabytes in. The prefix shows `"message":{"model":…,
 *     "id":"msg_…","type":"message","role":"assistant"` instead, under 256 bytes in.
 *   - `attachment`: likewise the `attachment` object comes first, so the prefix starts
 *     `"attachment":{"type":"queued_command"` and names the attachment's own kind directly.
 *
 * So a marker counts only where the record's structure puts it: a `"type":"user"` that comes
 * after `"message":{` belongs to the message, not the record. Quotes inside JSON strings are
 * escaped (`\"`), so text that merely mentions a marker never matches one.
 *
 * **Codex.** Every line is `{"timestamp":…,"ordinal":N,"type":"<kind>","payload":{"type":…`;
 * the record type is under 64 bytes in, and the payload's type follows `"payload":{`.
 *
 * The classifier only ever says "noise" for a positive match on a known noise kind. Anything
 * it does not recognise is parsed and left to the adapter, which skips what it does not know,
 * so a format change costs speed before it costs correctness.
 */

import { TRANSCRIPT_LIMITS } from './limits.js';

/** The first bytes of a line as a string. Latin-1 is enough: every marker is ASCII. */
export function linePrefix(bytes: Uint8Array, start: number, end: number, max: number = TRANSCRIPT_LIMITS.prefixBytes): string {
    const stop = Math.min(end, start + max);
    return String.fromCharCode.apply(null, bytes.subarray(start, stop) as unknown as number[]);
}

function valueAfter(prefix: string, marker: string, from = 0): string | null {
    const at = prefix.indexOf(marker, from);
    if (at === -1) return null;
    const start = at + marker.length;
    const end = prefix.indexOf('"', start);
    return end === -1 ? null : prefix.slice(start, end);
}

// ── Claude Code ─────────────────────────────────────────────────────────────────────

export type ClaudeLineClass =
    | 'noise'
    /** A `user` record that is not a tool result: maybe a turn start, confirmed by parsing. */
    | 'user'
    | 'tool-result'
    | 'assistant'
    | 'system'
    | 'attachment'
    | 'queue'
    | 'title'
    | 'unknown';

/** Top-level types Chat reads. Every other `{"type":"…` record is noise. */
const CLAUDE_CONVERSATION_TYPES = new Set(['user', 'assistant', 'system', 'attachment']);

/** Attachment kinds Chat reads (§2.4). The rest (file bodies, tool listings, snapshots) are noise. */
export const CLAUDE_KEPT_ATTACHMENTS: ReadonlySet<string> = new Set(['queued_command', 'edited_text_file']);

export function classifyClaudeLine(prefix: string): ClaudeLineClass {
    if (prefix.startsWith('{"type":"')) {
        const type = valueAfter(prefix, '{"type":"') ?? '';
        if (type === 'queue-operation') return 'queue';
        if (type === 'ai-title' || type === 'summary') return 'title';
        // Older releases put the type first on conversation records too.
        if (!CLAUDE_CONVERSATION_TYPES.has(type)) return type === '' ? 'unknown' : 'noise';
    }
    const message = prefix.indexOf('"message":{');
    const before = (marker: string): boolean => {
        const at = prefix.indexOf(marker);
        return at !== -1 && (message === -1 || at < message);
    };
    const attachment = valueAfter(prefix, '"attachment":{"type":"');
    if (attachment !== null && before('"attachment":{"type":"')) {
        return CLAUDE_KEPT_ATTACHMENTS.has(attachment) ? 'attachment' : 'noise';
    }
    if (before('"type":"user"')) return prefix.includes('"type":"tool_result"', message === -1 ? 0 : message) ? 'tool-result' : 'user';
    if (before('"type":"system"')) return 'system';
    if (before('"type":"assistant"')) return 'assistant';
    if (message !== -1 && prefix.includes('"role":"assistant"', message)) return 'assistant';
    if (message !== -1 && prefix.includes('"role":"user"', message)) {
        return prefix.includes('"type":"tool_result"', message) ? 'tool-result' : 'user';
    }
    return 'unknown';
}

/**
 * The `message.id` of an assistant record from its prefix, or null. Records of one message are
 * consecutive blocks of one reply, so a window may start where the id changes and never split
 * a reply from its tool results (§3.3).
 */
export function claudeMessageId(prefix: string): string | null {
    const message = prefix.indexOf('"message":{');
    if (message === -1) return null;
    return valueAfter(prefix, '"id":"', message);
}

// ── Codex ───────────────────────────────────────────────────────────────────────────

export type CodexLineClass =
    | 'noise'
    /** `event_msg` / `task_started`. */
    | 'turn-start'
    /** `event_msg` / `item_completed`. */
    | 'item'
    | 'event'
    | 'response'
    /** `compacted`: read from its first bytes only, never parsed whole. */
    | 'compacted'
    /** `session_meta`, `turn_context`. */
    | 'meta'
    | 'unknown';

const CODEX_NOISE_TYPES = new Set(['token_usage_record', 'world_state', 'inter_agent_communication_metadata']);

const CODEX_NOISE_EVENTS = new Set([
    'token_count',
    'thread_settings_applied',
    'agent_reasoning',
    'agent_reasoning_delta',
    'agent_reasoning_raw_content',
    'agent_message_delta',
    'exec_command_begin',
    'exec_command_output_delta',
    'mcp_list_tools_response',
    'background_event'
]);

export function codexPayloadType(prefix: string): string | null {
    const payload = prefix.indexOf('"payload":{');
    return payload === -1 ? null : valueAfter(prefix, '"type":"', payload);
}

export function classifyCodexLine(prefix: string): CodexLineClass {
    const type = valueAfter(prefix, '"type":"');
    if (type === null) return 'unknown';
    if (CODEX_NOISE_TYPES.has(type)) return 'noise';
    switch (type) {
        case 'compacted':
            return 'compacted';
        case 'session_meta':
        case 'turn_context':
            return 'meta';
        case 'response_item':
            return 'response';
        case 'event_msg': {
            const event = codexPayloadType(prefix);
            if (event === 'task_started') return 'turn-start';
            if (event === 'item_completed') return 'item';
            if (event !== null && CODEX_NOISE_EVENTS.has(event)) return 'noise';
            return 'event';
        }
        default:
            return 'unknown';
    }
}
