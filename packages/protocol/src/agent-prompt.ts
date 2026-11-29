/**
 * The identity of one agent permission prompt (#483; agent-lifecycle.md §5.11), shared by the
 * CLI and the daemon so both compute it the same way.
 *
 * A `resume` must answer the prompt the pane is waiting on, not any tool that finishes in the same
 * session: a subagent or a parallel tool call shares the parent's `session_id`. Claude's
 * PermissionRequest input carries no `tool_use_id` (its PostToolUse does), so the prompt is named
 * by what both payloads do carry: the agent it came from (`agent_id`, absent on the main thread),
 * the tool, and its input. Codex's PermissionRequest and PostToolUse carry the same three.
 *
 * Only this key travels on a `resume`, never the tool input. The input is canonicalized (object
 * keys sorted, recursively) so key order cannot split one prompt in two, then hashed with
 * 64-bit FNV-1a over its UTF-8 bytes: pure JS, so it runs in the CLI, the daemon and a browser
 * alike. It is an identity, not a secret, and a collision only matches the wrong prompt of the
 * same agent and tool.
 */

/** JSON text with every object's keys sorted; `undefined` members are dropped, as JSON does. */
export function canonicalJson(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
    if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry === undefined ? null : entry)).join(',')}]`;
    const record = value as Record<string, unknown>;
    const members = Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${members.join(',')}}`;
}

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

function fnv1a64(text: string): string {
    let hash = FNV_OFFSET;
    for (const byte of new TextEncoder().encode(text)) {
        hash ^= BigInt(byte);
        hash = (hash * FNV_PRIME) & MASK_64;
    }
    return hash.toString(16).padStart(16, '0');
}

export interface AgentPromptIdentity {
    /** The hook's `agent_id`: a subagent or teammate. Absent or empty = the main thread. */
    readonly agentID?: string | undefined;
    readonly toolName: string;
    /** The hook's `tool_input`, as parsed JSON. */
    readonly toolInput: unknown;
}

/** The wire `prompt_key` for one prompt: `p1:` and 16 hex digits. */
export function agentPromptKey(identity: AgentPromptIdentity): string {
    return `p1:${fnv1a64(canonicalJson([identity.agentID ?? '', identity.toolName, identity.toolInput ?? null]))}`;
}
