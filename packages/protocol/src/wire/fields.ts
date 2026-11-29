/**
 * The flat wire-field dictionary (wire-protocol.md §7) and the type-strict field readers.
 *
 * The Swift server decodes every line into ONE flat Codable struct, so a wrong-typed known
 * key poisons the whole message even when the command in question never reads that key.
 * Unknown keys are ignored. JSON `null` decodes as "absent" (Codable `decodeIfPresent`).
 */

import type { JsonObject } from '../json.js';
import { normalizeUuid } from './vocab.js';

export type WireFieldKind = 'string' | 'uuid' | 'bool' | 'int' | 'uint64' | 'double' | 'string[]' | 'object';

export const WIRE_FIELD_TYPES = {
    command: 'string',
    pane_id: 'uuid',
    message: 'string',
    title: 'string',
    body: 'string',
    session_id: 'string',
    background_tasks: 'int',
    agent: 'string',
    direction: 'string',
    path: 'string',
    name: 'string',
    color: 'string',
    target: 'string',
    text: 'string',
    key: 'string',
    bare: 'bool',
    new_name: 'string',
    cascade: 'bool',
    force: 'bool',
    index: 'int',
    group: 'string',
    profile: 'string',
    workspace: 'string',
    scope: 'string',
    reuse: 'bool',
    as: 'string',
    repo_path: 'string',
    target_path: 'string',
    lines: 'int',
    scrollback: 'bool',
    repo: 'string',
    url: 'string',
    mode: 'string',
    hard: 'bool',
    tab: 'string',
    make_active: 'bool',
    since: 'uint64',
    level: 'string',
    clear: 'bool',
    follow: 'bool',
    send_to: 'string',
    submit: 'bool',
    disarm: 'bool',
    private: 'bool',
    domain: 'string',
    all: 'bool',
    selector: 'string',
    double: 'bool',
    right: 'bool',
    at_x: 'double',
    at_y: 'double',
    replace: 'bool',
    max_bytes: 'int',
    attribute: 'string',
    for: 'string',
    url_match: 'string',
    timeout_ms: 'int',
    value_or_label: 'string',
    block: 'string',
    behavior: 'string',
    script: 'string',
    action: 'string',
    excluded: 'bool',
    muted: 'bool',
    icon: 'string',
    worktree: 'string',
    branch: 'string',
    update_main: 'bool',
    keep_emoji: 'bool',
    ratio: 'double',
    delta: 'double',
    size: 'int',
    reset: 'bool',
    anchor: 'string',
    zone: 'string',
    label_op: 'string',
    label_values: 'string[]',
    order: 'string[]',
    by: 'string',
    descending: 'bool',
    create_worktree: 'bool',
    repo_id: 'string',
    group_defaults: 'bool',
    parent: 'string',
    parent_pane_id: 'uuid',
    collapse_parent: 'bool',
    focus: 'bool',
    worktree_paths: 'string[]',
    force_worktree_paths: 'string[]',
    prune_worktrees: 'bool',
    delete_branches: 'bool',
    batch_ids: 'string[]',
    gesture: 'bool',
    typed: 'bool',
    notification_type: 'string',
    last_assistant_message: 'string',
    last_assistant_message_truncated: 'bool',
    transcript_path: 'string',
    tool_name: 'string',
    tool_input: 'object',
    mcp_server: 'string',
    agent_id: 'string',
    prompt_key: 'string',
    cwd: 'string',
    permission_mode: 'string',
    settle_ms: 'int',
    if_revision: 'int',
    start_agent: 'string',
    agent_prompt: 'string',
    send_prompt: 'bool',
    kind: 'string',
    to_workspace: 'string',
    at_end: 'bool',
    workspace_id: 'uuid',
    tab_id: 'uuid',
    to_workspace_id: 'uuid',
    target_pane_id: 'uuid',
    ids: 'string[]',
    port: 'int',
    member: 'string',
    confirmed: 'bool',
    wait_ms: 'int',
    stop_services: 'bool'
} as const satisfies Record<string, WireFieldKind>;

export type WireFieldName = keyof typeof WIRE_FIELD_TYPES;

/**
 * Optional string fields whose empty string is normalized to "absent" (§2.2).
 *
 * `parent` and `parent_pane_id` are deliberately NOT here (app-state-core.md §2.9): an empty
 * parent is almost always an unset shell variable (`--parent "$ME"`), and reading it as
 * "no parent" would create a top-level workspace, or list EVERY workspace, instead of failing.
 * The handlers refuse an empty or whitespace parent.
 */
export const EMPTY_STRING_NORMALIZED_FIELDS: ReadonlySet<string> = new Set([
    'target',
    'workspace',
    'group',
    'profile',
    'worktree',
    'branch',
    'repo',
    'repo_id',
    'scope',
    'level',
    'send_to',
    'domain',
    'selector',
    'url_match',
    'for',
    'mode',
    'block',
    'behavior',
    'target_path',
    'start_agent',
    'kind',
    'to_workspace'
]);

export interface WireFieldTypeError {
    readonly field: WireFieldName;
    readonly kind: WireFieldKind;
}

function matchesKind(value: unknown, kind: WireFieldKind): boolean {
    switch (kind) {
        case 'string':
        case 'uuid':
            return typeof value === 'string';
        case 'bool':
            return typeof value === 'boolean';
        case 'int':
            return typeof value === 'number' && Number.isInteger(value);
        case 'uint64':
            return typeof value === 'number' && Number.isInteger(value) && value >= 0;
        case 'double':
            return typeof value === 'number' && Number.isFinite(value);
        case 'string[]':
            return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
        case 'object':
            return isPlainObject(value);
    }
}

/** #388: a plain JSON object; an array, `null` or any other JSON type is not one. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const prototype: unknown = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

/** Returns the first known key whose JSON type is wrong, or undefined when the line is clean. */
export function validateWireFields(raw: Record<string, unknown>): WireFieldTypeError | undefined {
    for (const key of Object.keys(raw)) {
        const kind: WireFieldKind | undefined = (WIRE_FIELD_TYPES as Record<string, WireFieldKind>)[key];
        if (kind === undefined) continue;
        const value = raw[key];
        if (value === null || value === undefined) continue;
        if (!matchesKind(value, kind)) return { field: key as WireFieldName, kind };
    }
    return undefined;
}

export interface WireFieldAccess {
    /** String value with §2.2 empty-string normalization applied for the fields that get it. */
    text(key: WireFieldName): string | undefined;
    /** String value with no normalization: an empty string stays an empty string. */
    rawText(key: WireFieldName): string | undefined;
    /** String value that must be non-empty (the "required non-empty" guards). */
    nonEmpty(key: WireFieldName): string | undefined;
    bool(key: WireFieldName): boolean | undefined;
    flag(key: WireFieldName, fallback: boolean): boolean;
    int(key: WireFieldName): number | undefined;
    number(key: WireFieldName): number | undefined;
    list(key: WireFieldName): readonly string[] | undefined;
    /** #388: a plain JSON object (the `'object'` kind); anything else reads as absent. */
    object(key: WireFieldName): JsonObject | undefined;
    /** `pane_id` normalized to an uppercase UUID; a syntactically invalid id reads as absent. */
    paneId(): string | undefined;
    has(key: WireFieldName): boolean;
}

/** Field readers over an already type-validated wire object. */
export function createFieldAccess(raw: Record<string, unknown>): WireFieldAccess {
    const read = (key: WireFieldName): unknown => {
        const value = raw[key];
        return value === null ? undefined : value;
    };

    const rawText = (key: WireFieldName): string | undefined => {
        const value = read(key);
        return typeof value === 'string' ? value : undefined;
    };

    return {
        rawText,
        text(key) {
            const value = rawText(key);
            if (value === undefined) return undefined;
            if (value === '' && EMPTY_STRING_NORMALIZED_FIELDS.has(key)) return undefined;
            return value;
        },
        nonEmpty(key) {
            const value = rawText(key);
            return value !== undefined && value.length > 0 ? value : undefined;
        },
        bool(key) {
            const value = read(key);
            return typeof value === 'boolean' ? value : undefined;
        },
        flag(key, fallback) {
            const value = read(key);
            return typeof value === 'boolean' ? value : fallback;
        },
        int(key) {
            const value = read(key);
            return typeof value === 'number' ? value : undefined;
        },
        number(key) {
            const value = read(key);
            return typeof value === 'number' ? value : undefined;
        },
        list(key) {
            const value = read(key);
            return Array.isArray(value) ? (value as readonly string[]) : undefined;
        },
        object(key) {
            const value = read(key);
            return isPlainObject(value) ? (value as JsonObject) : undefined;
        },
        paneId() {
            const value = rawText('pane_id');
            return value === undefined ? undefined : normalizeUuid(value);
        },
        has(key) {
            return read(key) !== undefined;
        }
    };
}
