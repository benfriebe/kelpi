import { describe, expect, it } from 'vitest';

import { parseWireLine, decodeWireObject, type WireDecodeSuccess, type WireRejection } from './decode.js';
import type { WireMessage } from './messages.js';
import { parseStartAgent, unknownStartAgentError } from './vocab.js';

const PANE = '1b4e4e5a-9f2b-4c58-8d1f-2a81d9a3e111';
const PANE_UPPER = '1B4E4E5A-9F2B-4C58-8D1F-2A81D9A3E111';
const OTHER = 'a7c0f1de-1111-2222-3333-444455556666';

function decode(payload: Record<string, unknown>): WireDecodeSuccess | WireRejection {
    return parseWireLine(JSON.stringify(payload));
}

function ok(payload: Record<string, unknown>): WireMessage {
    const result = decode(payload);
    if (!result.ok) throw new Error(`expected success, got rejection: ${result.detail}`);
    return result.message;
}

function rejected(payload: Record<string, unknown>): WireRejection {
    const result = decode(payload);
    if (result.ok) throw new Error(`expected rejection, got ${JSON.stringify(result.message)}`);
    return result;
}

describe('line-level framing rules', () => {
    it('trims surrounding whitespace before parsing', () => {
        const result = parseWireLine('  \t {"command":"ping"} \r ');
        expect(result.ok).toBe(true);
    });

    it('rejects blank and malformed lines as invalid JSON', () => {
        expect(parseWireLine('')).toMatchObject({ ok: false, reason: 'invalid-json' });
        expect(parseWireLine('   ')).toMatchObject({ ok: false, reason: 'invalid-json' });
        expect(parseWireLine('{"command":')).toMatchObject({ ok: false, reason: 'invalid-json' });
    });

    it('rejects non-object JSON documents', () => {
        expect(parseWireLine('[]')).toMatchObject({ ok: false, reason: 'not-an-object' });
        expect(parseWireLine('"ping"')).toMatchObject({ ok: false, reason: 'not-an-object' });
        expect(parseWireLine('null')).toMatchObject({ ok: false, reason: 'not-an-object' });
        expect(decodeWireObject(7)).toMatchObject({ ok: false, reason: 'not-an-object' });
    });

    it('rejects a missing or non-string command', () => {
        expect(rejected({ pane_id: PANE }).reason).toBe('missing-command');
        expect(rejected({ command: null, pane_id: PANE }).reason).toBe('missing-command');
        expect(rejected({ command: 12 })).toMatchObject({ reason: 'field-type', field: 'command' });
    });

    it('rejects unknown commands but keeps the name for diagnostics', () => {
        expect(rejected({ command: 'pane-teleport' })).toMatchObject({
            reason: 'unknown-command',
            command: 'pane-teleport'
        });
    });
});

describe('type-strict field decoding', () => {
    it('ignores unknown keys', () => {
        expect(ok({ command: 'ping', nonsense: { deep: true }, other: 5 })).toEqual({ command: 'ping' });
    });

    it('poisons the whole message when a known field has the wrong type', () => {
        expect(rejected({ command: 'pane-send', target: 'w', text: 'ls', bare: 'true' })).toMatchObject({
            reason: 'field-type',
            field: 'bare',
            command: 'pane-send'
        });
        expect(rejected({ command: 'workspace-move', name: 'x', index: '3' })).toMatchObject({
            reason: 'field-type',
            field: 'index'
        });
        expect(rejected({ command: 'workspace-label', name: 'x', label_op: 'add', label_values: 'wip' })).toMatchObject(
            { reason: 'field-type', field: 'label_values' }
        );
        expect(
            rejected({ command: 'workspace-label', name: 'x', label_op: 'add', label_values: ['ok', 3] })
        ).toMatchObject({ reason: 'field-type', field: 'label_values' });
    });

    it('poisons the message even when the bad field is unrelated to the command', () => {
        expect(rejected({ command: 'ping', bare: 'true' })).toMatchObject({
            reason: 'field-type',
            field: 'bare',
            command: 'ping'
        });
    });

    it('treats explicit nulls as absent', () => {
        expect(ok({ command: 'pane-list', workspace: null, scope: null, pane_id: null })).toEqual({
            command: 'pane-list',
            pane_id: undefined,
            workspace: undefined,
            scope: undefined
        });
    });

    it('requires integers for int fields and non-negative integers for since', () => {
        expect(rejected({ command: 'pane-capture', pane_id: PANE, lines: 3.5 }).field).toBe('lines');
        expect(rejected({ command: 'web-console', pane_id: PANE, since: -1 }).field).toBe('since');
        expect(rejected({ command: 'web-console', pane_id: PANE, since: 1.5 }).field).toBe('since');
        expect(ok({ command: 'web-console', pane_id: PANE, since: 42 })).toMatchObject({ since: 42 });
    });

    it('accepts integer JSON numbers for double fields', () => {
        expect(ok({ command: 'pane-resize', pane_id: PANE, ratio: 1 })).toMatchObject({ ratio: 1 });
        expect(rejected({ command: 'pane-resize', pane_id: PANE, ratio: '0.5' }).field).toBe('ratio');
    });

    it('normalizes empty strings to absent for the listed optional fields', () => {
        expect(ok({ command: 'pane-list', pane_id: PANE, workspace: '', scope: '' })).toEqual({
            command: 'pane-list',
            pane_id: PANE_UPPER,
            workspace: undefined,
            scope: undefined
        });
        // an empty `target` counts as absent, so this message loses its only addressing
        expect(rejected({ command: 'pane-close', target: '' })).toMatchObject({ reason: 'guard' });
    });

    it('keeps empty strings for fields outside the normalization list', () => {
        expect(ok({ command: 'web-type', pane_id: PANE, selector: 'css:#q', text: '' })).toMatchObject({ text: '' });
        expect(ok({ command: 'web-tab-new', pane_id: PANE, url: '' })).toMatchObject({ url: '' });
    });

    it('uppercases valid pane ids and treats invalid ones as absent', () => {
        expect(ok({ command: 'pane-close', pane_id: PANE })).toMatchObject({ pane_id: PANE_UPPER });
        // invalid uuid → pane_id absent → target must carry the addressing
        expect(ok({ command: 'pane-close', pane_id: 'not-a-uuid', target: 'worker' })).toMatchObject({
            pane_id: undefined,
            target: 'worker'
        });
        expect(rejected({ command: 'pane-close', pane_id: 'not-a-uuid' })).toMatchObject({ reason: 'guard' });
    });
});

describe('parse order: explicit chain vs mandatory pane_id guard', () => {
    it('lets explicit-chain commands work with no pane_id at all', () => {
        expect(ok({ command: 'pane-send', target: 'worker', text: 'ls', workspace: 'beta' })).toEqual({
            command: 'pane-send',
            pane_id: undefined,
            target: 'worker',
            workspace: 'beta',
            text: 'ls',
            bare: false
        });
        expect(ok({ command: 'pane-create', workspace: 'beta' })).toMatchObject({ command: 'pane-create' });
        expect(ok({ command: 'workspace-list' })).toEqual({ command: 'workspace-list', group: undefined });
    });

    it('drops fallback commands without a valid pane_id', () => {
        for (const command of [
            'start',
            'stop',
            'error',
            'notification',
            'session-start',
            'session-end',
            'pane-move',
            'pane-move-to-workspace',
            'layout-cycle',
            'layout-select'
        ]) {
            expect(rejected({ command, name: 'x', session_id: 's', direction: 'left' })).toMatchObject({
                reason: 'guard',
                field: 'pane_id',
                command
            });
        }
    });
});

describe('agent lifecycle events', () => {
    it('decodes start with the agent kind, defaulting to claude', () => {
        expect(ok({ command: 'start', pane_id: PANE })).toEqual({
            command: 'start',
            pane_id: PANE_UPPER,
            agent: 'claude'
        });
        expect(ok({ command: 'start', pane_id: PANE, agent: 'CoDeX' })).toMatchObject({ agent: 'codex' });
        expect(ok({ command: 'start', pane_id: PANE, agent: 'gemini' })).toMatchObject({ agent: 'claude' });
    });

    it('defaults background_tasks, message, title and body', () => {
        expect(ok({ command: 'stop', pane_id: PANE })).toEqual({
            command: 'stop',
            pane_id: PANE_UPPER,
            background_tasks: 0
        });
        expect(ok({ command: 'stop', pane_id: PANE, background_tasks: 2 })).toMatchObject({ background_tasks: 2 });
        expect(ok({ command: 'error', pane_id: PANE })).toMatchObject({ message: 'Unknown error' });
        expect(ok({ command: 'notification', pane_id: PANE })).toMatchObject({
            title: 'Agent',
            body: '',
            background_tasks: 0
        });
    });

    it('requires a non-empty session id on session-start / session-end', () => {
        expect(ok({ command: 'session-start', pane_id: PANE, session_id: 'abc', agent: 'codex' })).toEqual({
            command: 'session-start',
            pane_id: PANE_UPPER,
            session_id: 'abc',
            agent: 'codex'
        });
        expect(ok({ command: 'session-end', pane_id: PANE, session_id: 'abc' })).toEqual({
            command: 'session-end',
            pane_id: PANE_UPPER,
            session_id: 'abc'
        });
        expect(rejected({ command: 'session-start', pane_id: PANE, session_id: '' }).field).toBe('session_id');
        expect(rejected({ command: 'session-end', pane_id: PANE }).field).toBe('session_id');
    });

    it('carries the optional launch profile on session-start, normalizing empty to absent', () => {
        expect(
            ok({ command: 'session-start', pane_id: PANE, session_id: 'abc', agent: 'claude', profile: 'work' })
        ).toEqual({
            command: 'session-start',
            pane_id: PANE_UPPER,
            session_id: 'abc',
            agent: 'claude',
            profile: 'work'
        });
        expect(
            ok({ command: 'session-start', pane_id: PANE, session_id: 'abc', agent: 'claude', profile: '' })
        ).not.toHaveProperty('profile');
    });

    it('decodes resume (#483) with its session, and drops a line without a valid pane id', () => {
        expect(ok({ command: 'resume', pane_id: PANE, session_id: 'abc-123' })).toStrictEqual({
            command: 'resume',
            pane_id: PANE_UPPER,
            session_id: 'abc-123'
        });
        // `agent` rides along on the hook record and the message ignores it; an empty session is absent.
        expect(ok({ command: 'resume', pane_id: PANE, agent: 'codex', session_id: '' })).toStrictEqual({
            command: 'resume',
            pane_id: PANE_UPPER
        });
        expect(rejected({ command: 'resume' })).toMatchObject({ reason: 'guard', field: 'pane_id' });
        expect(rejected({ command: 'resume', pane_id: 'not-a-uuid' })).toMatchObject({ reason: 'guard', field: 'pane_id' });
        expect(rejected({ command: 'resume', pane_id: PANE, session_id: 7 })).toMatchObject({
            reason: 'field-type',
            field: 'session_id'
        });
    });

    it('decodes the prompt key on resume and notification, and agent_id on permission-request (#483)', () => {
        expect(ok({ command: 'resume', pane_id: PANE, session_id: 's', prompt_key: 'p1:0123456789abcdef' })).toMatchObject({
            prompt_key: 'p1:0123456789abcdef'
        });
        expect(ok({ command: 'resume', pane_id: PANE, prompt_key: '' })).not.toHaveProperty('prompt_key');
        expect(ok({ command: 'notification', pane_id: PANE, agent: 'codex', prompt_key: 'p1:0' })).toMatchObject({ prompt_key: 'p1:0' });
        expect(ok({ command: 'permission-request', pane_id: PANE, tool_name: 'Bash', agent_id: 'agent-7' })).toMatchObject({
            agent_id: 'agent-7'
        });
        expect(ok({ command: 'permission-request', pane_id: PANE, tool_name: 'Bash' })).not.toHaveProperty('agent_id');
        expect(rejected({ command: 'resume', pane_id: PANE, prompt_key: 3 })).toMatchObject({ reason: 'field-type', field: 'prompt_key' });
        // The agent and tool beside the key, for the daemon's fallback match.
        expect(ok({ command: 'resume', pane_id: PANE, prompt_key: 'p1:0', agent_id: 'sub-1', tool_name: 'Bash' })).toMatchObject({
            agent_id: 'sub-1',
            tool_name: 'Bash'
        });
        expect(ok({ command: 'resume', pane_id: PANE, agent_id: '', tool_name: '' })).toStrictEqual({ command: 'resume', pane_id: PANE_UPPER });
        expect(ok({ command: 'notification', pane_id: PANE, agent: 'codex', prompt_key: 'p1:0', agent_id: 'sub-1' })).toMatchObject({
            agent_id: 'sub-1'
        });
    });

    it('keeps a notification\'s own session id on the message (#483) as well as on the hook record', () => {
        const result = decode({ command: 'notification', pane_id: PANE, session_id: 'abc-123', notification_type: 'permission_prompt' });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.message).toMatchObject({ session_id: 'abc-123', notification_type: 'permission_prompt' });
        expect(result.hook.session_id).toBe('abc-123');
        expect(ok({ command: 'notification', pane_id: PANE })).not.toHaveProperty('session_id');
    });

    it('exposes the hook fields that feed the dual-fire', () => {
        const result = decode({ command: 'stop', pane_id: PANE, session_id: 'abc-123', agent: 'CODEX' });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.hook).toEqual({ pane_id: PANE_UPPER, session_id: 'abc-123', agent: 'codex' });
    });
});

/**
 * #387: optional hook fields on `notification`, `stop` and `session-start`. An older CLI never
 * sends them, so its lines must decode to exactly the shapes above (no key, not even an
 * undefined one); a newer CLI's lines reach an older daemon as unknown keys, which §2.2 ignores.
 * Empty strings read as absent; a wrong-typed value poisons the line like any known key (§2.2).
 */
describe('agent hook fields (#387)', () => {
    const TRANSCRIPT = '/home/user/.claude/projects/-work-app/abc.jsonl';

    it('decodes an older CLI line with no new keys exactly as before', () => {
        for (const message of [
            ok({ command: 'stop', pane_id: PANE, background_tasks: 1 }),
            ok({ command: 'notification', pane_id: PANE, title: 'Claude Code', body: 'hi' }),
            ok({ command: 'session-start', pane_id: PANE, session_id: 'abc' })
        ]) {
            expect(Object.keys(message)).not.toContain('notification_type');
            expect(Object.keys(message)).not.toContain('last_assistant_message');
            expect(Object.keys(message)).not.toContain('last_assistant_message_truncated');
            expect(Object.keys(message)).not.toContain('transcript_path');
            expect(Object.keys(message)).not.toContain('tool_name');
        }
        expect(ok({ command: 'stop', pane_id: PANE })).toStrictEqual({
            command: 'stop',
            pane_id: PANE_UPPER,
            background_tasks: 0
        });
    });

    it('decodes the new fields on stop, notification and session-start', () => {
        expect(
            ok({
                command: 'stop',
                pane_id: PANE,
                last_assistant_message: 'Done.',
                last_assistant_message_truncated: true,
                transcript_path: TRANSCRIPT
            })
        ).toStrictEqual({
            command: 'stop',
            pane_id: PANE_UPPER,
            background_tasks: 0,
            last_assistant_message: 'Done.',
            last_assistant_message_truncated: true,
            transcript_path: TRANSCRIPT
        });
        expect(
            ok({
                command: 'notification',
                pane_id: PANE,
                title: 'Claude Code',
                body: 'Claude needs your permission to use Bash',
                notification_type: 'permission_prompt',
                transcript_path: TRANSCRIPT
            })
        ).toStrictEqual({
            command: 'notification',
            pane_id: PANE_UPPER,
            title: 'Claude Code',
            body: 'Claude needs your permission to use Bash',
            background_tasks: 0,
            notification_type: 'permission_prompt',
            transcript_path: TRANSCRIPT
        });
        expect(
            ok({ command: 'notification', pane_id: PANE, agent: 'codex', title: 'Codex', tool_name: 'Bash' })
        ).toMatchObject({ tool_name: 'Bash' });
        expect(
            ok({ command: 'session-start', pane_id: PANE, session_id: 'abc', transcript_path: TRANSCRIPT })
        ).toMatchObject({ transcript_path: TRANSCRIPT });
    });

    it('drops empty strings, a false truncated flag, and a flag without a message', () => {
        const stop = ok({
            command: 'stop',
            pane_id: PANE,
            last_assistant_message: '',
            last_assistant_message_truncated: true,
            transcript_path: ''
        });
        expect(stop).toStrictEqual({ command: 'stop', pane_id: PANE_UPPER, background_tasks: 0 });
        expect(
            ok({ command: 'stop', pane_id: PANE, last_assistant_message: 'x', last_assistant_message_truncated: false })
        ).not.toHaveProperty('last_assistant_message_truncated');
        const notification = ok({ command: 'notification', pane_id: PANE, notification_type: '', tool_name: '' });
        expect(notification).not.toHaveProperty('notification_type');
        expect(notification).not.toHaveProperty('tool_name');
        expect(ok({ command: 'session-start', pane_id: PANE, session_id: 'abc', transcript_path: '' })).not.toHaveProperty(
            'transcript_path'
        );
    });

    it('reads null as absent and drops a wrong-typed value with its line', () => {
        expect(ok({ command: 'stop', pane_id: PANE, last_assistant_message: null })).not.toHaveProperty(
            'last_assistant_message'
        );
        expect(rejected({ command: 'notification', pane_id: PANE, notification_type: 1 })).toMatchObject({
            reason: 'field-type',
            field: 'notification_type'
        });
        expect(rejected({ command: 'stop', pane_id: PANE, last_assistant_message: ['x'] }).field).toBe(
            'last_assistant_message'
        );
        expect(
            rejected({ command: 'stop', pane_id: PANE, last_assistant_message: 'x', last_assistant_message_truncated: 'true' })
                .field
        ).toBe('last_assistant_message_truncated');
        expect(rejected({ command: 'session-start', pane_id: PANE, session_id: 'abc', transcript_path: 7 }).field).toBe(
            'transcript_path'
        );
    });
});

describe('permission-request (#388)', () => {
    const INPUT = { command: 'touch /tmp/marker', description: 'Create marker file' };

    it('decodes a full request', () => {
        expect(
            ok({
                command: 'permission-request',
                pane_id: PANE,
                tool_name: 'Bash',
                tool_input: INPUT,
                mcp_server: 'github',
                cwd: '/private/tmp/project',
                permission_mode: 'default',
                session_id: 'abc',
                agent: 'claude'
            })
        ).toStrictEqual({
            command: 'permission-request',
            pane_id: PANE_UPPER,
            tool_name: 'Bash',
            tool_input: INPUT,
            mcp_server: 'github',
            cwd: '/private/tmp/project',
            permission_mode: 'default',
            session_id: 'abc'
        });
    });

    it('reads an absent or null tool_input as {} and leaves empty optional strings off', () => {
        const bare = { command: 'permission-request', pane_id: PANE, tool_name: 'Bash' };
        expect(ok(bare)).toStrictEqual({ ...bare, pane_id: PANE_UPPER, tool_input: {} });
        expect(ok({ ...bare, tool_input: null })).toMatchObject({ tool_input: {} });
        expect(ok({ ...bare, mcp_server: '', cwd: '', permission_mode: '', session_id: '' })).toStrictEqual({
            ...bare,
            pane_id: PANE_UPPER,
            tool_input: {}
        });
    });

    it('ignores the Claude hook keys it does not know', () => {
        expect(
            ok({
                command: 'permission-request',
                pane_id: PANE,
                tool_name: 'Bash',
                tool_input: INPUT,
                hook_event_name: 'PermissionRequest',
                permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits' }],
                effort: { level: 'medium' }
            })
        ).toMatchObject({ tool_name: 'Bash', tool_input: INPUT });
    });

    it('rejects a tool_input that is not a plain object, like any wrong-typed known key', () => {
        for (const toolInput of [['x'], 'touch x', 7, true]) {
            expect(
                rejected({ command: 'permission-request', pane_id: PANE, tool_name: 'Bash', tool_input: toolInput })
            ).toMatchObject({ reason: 'field-type', field: 'tool_input', command: 'permission-request' });
        }
        expect(rejected({ command: 'permission-request', pane_id: PANE, tool_name: 'Bash', cwd: 7 }).field).toBe('cwd');
    });

    it('guards a missing or empty tool_name and a missing pane_id', () => {
        expect(rejected({ command: 'permission-request', pane_id: PANE, tool_input: INPUT })).toMatchObject({
            reason: 'guard',
            detail: 'permission-request requires tool_name',
            field: 'tool_name',
            command: 'permission-request'
        });
        expect(rejected({ command: 'permission-request', pane_id: PANE, tool_name: '' }).field).toBe('tool_name');
        expect(rejected({ command: 'permission-request', tool_name: 'Bash' })).toMatchObject({
            reason: 'guard',
            field: 'pane_id'
        });
    });
});

describe('pane commands', () => {
    it('accepts workspace alone for split/create but not for close/name/capture', () => {
        expect(ok({ command: 'pane-split', workspace: 'beta' })).toMatchObject({ workspace: 'beta' });
        expect(ok({ command: 'pane-create', workspace: 'beta' })).toMatchObject({ workspace: 'beta' });
        expect(rejected({ command: 'pane-close', workspace: 'beta' }).reason).toBe('guard');
        expect(rejected({ command: 'pane-capture', workspace: 'beta' }).reason).toBe('guard');
        expect(rejected({ command: 'pane-name', workspace: 'beta', name: 'x' }).reason).toBe('guard');
        expect(rejected({ command: 'pane-split' }).reason).toBe('guard');
    });

    /**
     * #295: `focus` on the four pane-creating verbs. Absent is BACKGROUND (false), so an older
     * CLI that never sends it gets the new default; `true` is the window's gestures and
     * `--focus`. A wrong-typed value poisons the line like any other known bool (§2.2).
     */
    it('decodes focus on every pane-creating verb, absent meaning background', () => {
        const creators: readonly Record<string, unknown>[] = [
            { command: 'pane-split', pane_id: PANE },
            { command: 'pane-create', pane_id: PANE },
            { command: 'web-open', url: 'https://example.com' },
            { command: 'open', path: '/notes/plan.md' }
        ];
        for (const payload of creators) {
            expect(ok(payload)).toMatchObject({ focus: false });
            expect(ok({ ...payload, focus: false })).toMatchObject({ focus: false });
            expect(ok({ ...payload, focus: true })).toMatchObject({ focus: true });
            expect(ok({ ...payload, focus: null })).toMatchObject({ focus: false });
            expect(rejected({ ...payload, focus: 'true' })).toMatchObject({ field: 'focus' });
        }
    });

    /**
     * #307 / #298: the rest of the agent-facing verbs that used to move focus or the view. Same
     * rule as #295: absent is BACKGROUND, `true` is the window's gestures and `--focus`.
     */
    it('decodes focus on workspace-create, diff, pane-move-to-workspace and web-tab-new, absent meaning background', () => {
        const verbs: readonly Record<string, unknown>[] = [
            { command: 'workspace-create', name: 'worker' },
            { command: 'diff', repo_path: '/repo' },
            { command: 'pane-move-to-workspace', pane_id: PANE, name: 'elsewhere' },
            { command: 'web-tab-new', pane_id: PANE, url: '' }
        ];
        for (const payload of verbs) {
            expect(ok(payload)).toMatchObject({ focus: false });
            expect(ok({ ...payload, focus: false })).toMatchObject({ focus: false });
            expect(ok({ ...payload, focus: true })).toMatchObject({ focus: true });
            expect(ok({ ...payload, focus: null })).toMatchObject({ focus: false });
            expect(rejected({ ...payload, focus: 'true' })).toMatchObject({ field: 'focus' });
        }
    });

    it('decodes focus on pane-move and pane-move-adjacent, absent meaning background (#295)', () => {
        const moves: readonly Record<string, unknown>[] = [
            { command: 'pane-move', pane_id: PANE, direction: 'left' },
            { command: 'pane-move-adjacent', target: 'worker', anchor: 'main', zone: 'below' }
        ];
        for (const payload of moves) {
            expect(ok(payload)).toMatchObject({ focus: false });
            expect(ok({ ...payload, focus: true })).toMatchObject({ focus: true });
            expect(rejected({ ...payload, focus: 1 })).toMatchObject({ field: 'focus' });
        }
    });

        it('treats an invalid split direction as absent instead of dropping', () => {
        expect(ok({ command: 'pane-split', pane_id: PANE, direction: 'diagonal' })).toMatchObject({
            direction: undefined
        });
        expect(ok({ command: 'pane-split', pane_id: PANE, direction: 'vertical' })).toMatchObject({
            direction: 'vertical'
        });
    });

    it('drops pane-move on an invalid move direction', () => {
        expect(ok({ command: 'pane-move', pane_id: PANE, direction: 'up' })).toEqual({
            command: 'pane-move',
            pane_id: PANE_UPPER,
            direction: 'up',
            focus: false
        });
        expect(rejected({ command: 'pane-move', pane_id: PANE, direction: 'diagonal' })).toMatchObject({
            reason: 'guard',
            field: 'direction'
        });
        expect(rejected({ command: 'pane-move', pane_id: PANE }).field).toBe('direction');
    });

    it('requires target + non-empty text for pane-send and defaults bare', () => {
        expect(ok({ command: 'pane-send', pane_id: PANE, target: 'worker', text: 'ls', bare: true })).toEqual({
            command: 'pane-send',
            pane_id: PANE_UPPER,
            target: 'worker',
            workspace: undefined,
            text: 'ls',
            bare: true
        });
        expect(rejected({ command: 'pane-send', pane_id: PANE, text: 'ls' }).field).toBe('target');
        expect(rejected({ command: 'pane-send', pane_id: PANE, target: 'worker', text: '' }).field).toBe('text');
    });

    it('keeps pane-send-key names raw so the handler can error on unknown keys', () => {
        expect(ok({ command: 'pane-send-key', target: 'worker', key: 'ENTER' })).toMatchObject({ key: 'ENTER' });
        expect(ok({ command: 'pane-send-key', target: 'worker', key: 'f13' })).toMatchObject({ key: 'f13' });
        expect(rejected({ command: 'pane-send-key', target: 'worker' }).field).toBe('key');
    });

    it('enforces the pane-resize ratio/delta XOR', () => {
        expect(ok({ command: 'pane-resize', pane_id: PANE, ratio: 0.7 })).toMatchObject({
            ratio: 0.7,
            delta: undefined
        });
        expect(ok({ command: 'pane-resize', pane_id: PANE, delta: -0.05 })).toMatchObject({
            ratio: undefined,
            delta: -0.05
        });
        expect(rejected({ command: 'pane-resize', pane_id: PANE }).reason).toBe('guard');
        expect(rejected({ command: 'pane-resize', pane_id: PANE, ratio: 0.7, delta: 0.05 }).reason).toBe('guard');
    });

    it('enforces the pane-font-size size/reset XOR and the size range', () => {
        expect(ok({ command: 'pane-font-size', pane_id: PANE, size: 18 })).toMatchObject({ size: 18, reset: false });
        expect(ok({ command: 'pane-font-size', target: 'worker', reset: true })).toMatchObject({ size: undefined, reset: true });
        expect(rejected({ command: 'pane-font-size', pane_id: PANE }).reason).toBe('guard');
        expect(rejected({ command: 'pane-font-size', pane_id: PANE, size: 18, reset: true }).reason).toBe('guard');
        expect(rejected({ command: 'pane-font-size', pane_id: PANE, size: 7 }).field).toBe('size');
        expect(rejected({ command: 'pane-font-size', pane_id: PANE, size: 33 }).field).toBe('size');
        expect(rejected({ command: 'pane-font-size', pane_id: PANE, size: 14.5 }).field).toBe('size');
    });

    it('decodes pane-clear with the pane-target triple and nothing else', () => {
        expect(ok({ command: 'pane-clear', pane_id: PANE })).toEqual({ command: 'pane-clear', pane_id: PANE.toUpperCase(), target: undefined, workspace: undefined });
        expect(ok({ command: 'pane-clear', target: 'worker', workspace: 'main' })).toMatchObject({ target: 'worker', workspace: 'main' });
        expect(rejected({ command: 'pane-clear' }).reason).toBe('guard');
    });

    it('decodes pane-move-adjacent and drops unknown zones', () => {
        expect(
            ok({ command: 'pane-move-adjacent', target: 'logs', anchor: 'coordinator', zone: 'below', workspace: 'main' })
        ).toEqual({
            command: 'pane-move-adjacent',
            pane_id: undefined,
            target: 'logs',
            anchor: 'coordinator',
            zone: 'below',
            workspace: 'main',
            focus: false
        });
        expect(rejected({ command: 'pane-move-adjacent', target: 'a', anchor: 'b', zone: 'beside' }).field).toBe('zone');
        expect(rejected({ command: 'pane-move-adjacent', target: 'a', anchor: 'b' }).field).toBe('zone');
        expect(rejected({ command: 'pane-move-adjacent', target: 'a', zone: 'below' }).field).toBe('anchor');
    });

    it('implements the pane-move-to-workspace text=="true" create quirk', () => {
        expect(ok({ command: 'pane-move-to-workspace', pane_id: PANE, name: 'scratch', text: 'true' })).toEqual({
            command: 'pane-move-to-workspace',
            pane_id: PANE_UPPER,
            name: 'scratch',
            text: 'true',
            create: true,
            focus: false
        });
        expect(ok({ command: 'pane-move-to-workspace', pane_id: PANE, name: 'scratch' })).toMatchObject({
            create: false
        });
        expect(ok({ command: 'pane-move-to-workspace', pane_id: PANE, name: 'scratch', text: 'TRUE' })).toMatchObject({
            create: false
        });
        expect(ok({ command: 'pane-move-to-workspace', pane_id: PANE, name: 'scratch', text: '1' })).toMatchObject({
            create: false
        });
        // the flag is a *string* comparison: a real boolean poisons the line
        expect(rejected({ command: 'pane-move-to-workspace', pane_id: PANE, name: 'scratch', text: true })).toMatchObject(
            { reason: 'field-type', field: 'text' }
        );
    });

    it('decodes #390 settle_ms and if_revision as ints, and leaves them out when not sent', () => {
        expect(ok({ command: 'pane-capture', target: 'worker', settle_ms: 500 })).toMatchObject({ settle_ms: 500 });
        expect(ok({ command: 'pane-send', target: 'worker', text: 'y', if_revision: 0 })).toMatchObject({ if_revision: 0 });
        expect(ok({ command: 'pane-send-key', target: 'worker', key: 'enter', if_revision: 42 })).toMatchObject({
            if_revision: 42
        });
        // A daemon seeds its revisions from the clock (milliseconds since the epoch): 13 digits.
        expect(ok({ command: 'pane-send', target: 'worker', text: 'y', if_revision: 1760000000123 })).toMatchObject({
            if_revision: 1760000000123
        });
        expect(
            parseWireLine('{"command":"pane-send-key","target":"worker","key":"enter","if_revision":1760000000123}')
        ).toMatchObject({ ok: true, message: { if_revision: 1760000000123 } });
        // Wrong-typed is the usual field-type rejection; the handler judges the value (settle_ms <= 0).
        expect(rejected({ command: 'pane-capture', target: 'worker', settle_ms: 1.5 }).field).toBe('settle_ms');
        expect(rejected({ command: 'pane-capture', target: 'worker', settle_ms: '500' }).field).toBe('settle_ms');
        expect(rejected({ command: 'pane-send', target: 'worker', text: 'y', if_revision: '3' }).field).toBe('if_revision');
        expect(ok({ command: 'pane-capture', target: 'worker', settle_ms: -1 })).toMatchObject({ settle_ms: -1 });
        expect(ok({ command: 'pane-capture', target: 'worker', settle_ms: null })).not.toHaveProperty('settle_ms');

        // Absent: exactly the message these requests decoded to before.
        expect(ok({ command: 'pane-capture', target: 'worker', lines: 5 })).toStrictEqual({
            command: 'pane-capture',
            pane_id: undefined,
            target: 'worker',
            workspace: undefined,
            lines: 5,
            scrollback: false
        });
        expect(ok({ command: 'pane-send', pane_id: PANE, target: 'worker', text: 'ls' })).toStrictEqual({
            command: 'pane-send',
            pane_id: PANE_UPPER,
            target: 'worker',
            workspace: undefined,
            text: 'ls',
            bare: false
        });
        expect(ok({ command: 'pane-send-key', target: 'worker', key: 'enter' })).toStrictEqual({
            command: 'pane-send-key',
            pane_id: undefined,
            target: 'worker',
            workspace: undefined,
            key: 'enter'
        });
    });

    it('decodes pane-capture and pane-list options', () => {
        expect(ok({ command: 'pane-capture', target: 'worker', workspace: 'beta', lines: 50, scrollback: true })).toEqual(
            {
                command: 'pane-capture',
                pane_id: undefined,
                target: 'worker',
                workspace: 'beta',
                lines: 50,
                scrollback: true
            }
        );
        expect(ok({ command: 'pane-capture', pane_id: PANE })).toMatchObject({ scrollback: false, lines: undefined });
        expect(ok({ command: 'pane-list', workspace: 'main' })).toMatchObject({ workspace: 'main' });
        expect(ok({ command: 'pane-list', pane_id: PANE, scope: 'current' })).toMatchObject({ scope: 'current' });
        // unknown scope values survive the wire; the handler answers `unknown scope: …`
        expect(ok({ command: 'pane-list', scope: 'galaxy' })).toMatchObject({ scope: 'galaxy' });
    });

    it('decodes the sync commands', () => {
        expect(ok({ command: 'pane-sync', pane_id: PANE, action: 'on' })).toEqual({
            command: 'pane-sync',
            pane_id: PANE_UPPER,
            workspace: undefined,
            action: 'on'
        });
        expect(rejected({ command: 'pane-sync', pane_id: PANE }).field).toBe('action');
        expect(ok({ command: 'pane-sync-exclude', target: 'logs', workspace: 'main', excluded: true })).toEqual({
            command: 'pane-sync-exclude',
            pane_id: undefined,
            target: 'logs',
            workspace: 'main',
            excluded: true
        });
        expect(rejected({ command: 'pane-sync-exclude', target: 'logs' }).field).toBe('excluded');
        expect(rejected({ command: 'pane-sync-exclude', excluded: true }).field).toBe('target');
    });
});

describe('workspace and group commands', () => {
    it('decodes workspace-create with color normalization and worktree fields', () => {
        expect(ok({ command: 'workspace-create' })).toEqual({
            command: 'workspace-create',
            name: undefined,
            path: undefined,
            color: undefined,
            group: undefined,
            profile: undefined,
            worktree: undefined,
            branch: undefined,
            update_main: undefined,
            repo: undefined,
            muted: false,
            icon: undefined,
            group_defaults: true,
            focus: false,
            start_agent: undefined,
            agent_prompt: undefined,
            send_prompt: false
        });
        expect(ok({ command: 'workspace-create', muted: true })).toMatchObject({ muted: true });
        // Verbatim, for the handler to validate (workspace-icon's rule).
        expect(ok({ command: 'workspace-create', icon: 'emoji:👩‍🍳' })).toMatchObject({ icon: 'emoji:👩‍🍳' });
        expect(rejected({ command: 'workspace-create', icon: 7 })).toMatchObject({
            reason: 'field-type',
            field: 'icon'
        });
        expect(rejected({ command: 'workspace-create', muted: 'true' })).toMatchObject({
            reason: 'field-type',
            field: 'muted'
        });
        expect(ok({ command: 'workspace-create', color: 'chartreuse' })).toMatchObject({ color: undefined });
        expect(ok({ command: 'workspace-create', color: 'blue' })).toMatchObject({ color: 'blue' });
        expect(
            ok({
                command: 'workspace-create',
                name: 'feat-x',
                worktree: 'feat-x',
                branch: 'feat-x',
                update_main: true,
                repo: '/repo'
            })
        ).toMatchObject({ worktree: 'feat-x', branch: 'feat-x', update_main: true, repo: '/repo' });
    });

    it('keeps update_main tri-state and defaults group_defaults on (app-state-core §5.5)', () => {
        // Absent lets a group's worktree switch decide; an explicit false is `--no-update-main`.
        expect(ok({ command: 'workspace-create', worktree: 'x' })).toMatchObject({ update_main: undefined });
        expect(ok({ command: 'workspace-create', worktree: 'x', update_main: false })).toMatchObject({
            update_main: false
        });
        expect(ok({ command: 'workspace-create', group_defaults: false })).toMatchObject({ group_defaults: false });
        expect(rejected({ command: 'workspace-create', group_defaults: 'no' })).toMatchObject({
            reason: 'field-type',
            field: 'group_defaults'
        });
    });

    it('decodes the agent fields of workspace-create, keeping start_agent raw (§6.3)', () => {
        expect(
            ok({ command: 'workspace-create', start_agent: 'codex', agent_prompt: 'Fix ENG-1', send_prompt: true })
        ).toMatchObject({ start_agent: 'codex', agent_prompt: 'Fix ENG-1', send_prompt: true });
        // An unknown agent SURVIVES decoding: `agent`'s vocabulary would make it `claude`, and the
        // handler has to see the typo to refuse it before anything is created.
        expect(ok({ command: 'workspace-create', start_agent: 'gemini' })).toMatchObject({ start_agent: 'gemini' });
        expect(ok({ command: 'workspace-create', start_agent: 'Claude' })).toMatchObject({ start_agent: 'Claude' });
        // Empty `start_agent` is absent (§2.2); an empty prompt stays an empty prompt, so the
        // handler can still tell "a prompt without an agent" from no prompt at all.
        expect(ok({ command: 'workspace-create', start_agent: '' })).toMatchObject({ start_agent: undefined });
        expect(ok({ command: 'workspace-create', agent_prompt: '' })).toMatchObject({ agent_prompt: '' });
        // The prompt is verbatim: normalizing it is the handler's job, once, for both modes.
        expect(ok({ command: 'workspace-create', agent_prompt: ' a\r\nb\u001b ' })).toMatchObject({
            agent_prompt: ' a\r\nb\u001b '
        });
        // `agent` (the hook field) is untouched by all of this.
        const decoded = decode({ command: 'workspace-create', start_agent: 'codex' });
        expect(decoded.ok && decoded.hook.agent).toBe('claude');
    });

    it("matches start_agent case-insensitively but never defaults it (the handler's vocabulary)", () => {
        expect(parseStartAgent('claude')).toBe('claude');
        expect(parseStartAgent('CODEX')).toBe('codex');
        expect(parseStartAgent('gemini')).toBeUndefined();
        expect(parseStartAgent('none')).toBeUndefined();
        expect(parseStartAgent('')).toBeUndefined();
        expect(unknownStartAgentError('Gemini')).toBe("unknown agent 'Gemini' (expected claude or codex)");
    });

    it('poisons a workspace-create whose agent fields have the wrong type', () => {
        expect(rejected({ command: 'workspace-create', start_agent: 1 })).toMatchObject({
            reason: 'field-type',
            field: 'start_agent'
        });
        expect(rejected({ command: 'workspace-create', agent_prompt: ['a'] })).toMatchObject({
            reason: 'field-type',
            field: 'agent_prompt'
        });
        expect(rejected({ command: 'workspace-create', send_prompt: 'true' })).toMatchObject({
            reason: 'field-type',
            field: 'send_prompt'
        });
        // Type-strict on EVERY command (§2.2): the key poisons a line that never reads it.
        expect(rejected({ command: 'workspace-list', send_prompt: 1 })).toMatchObject({ field: 'send_prompt' });
        expect(ok({ command: 'workspace-create', start_agent: null, agent_prompt: null })).toMatchObject({
            start_agent: undefined,
            agent_prompt: undefined,
            send_prompt: false
        });
    });

    it('decodes group-set-repo and refuses the contradictory or empty requests', () => {
        expect(ok({ command: 'group-set-repo', name: 'kelpi', repo: '~/code/kelpi', create_worktree: true })).toEqual({
            command: 'group-set-repo',
            name: 'kelpi',
            repo: '~/code/kelpi',
            repo_id: undefined,
            clear: false,
            create_worktree: true
        });
        // A registry row by id: what the group menu's rows send, so a row is taken as is.
        expect(ok({ command: 'group-set-repo', name: 'kelpi', repo_id: 'R1' })).toMatchObject({ repo_id: 'R1', repo: undefined });
        expect(rejected({ command: 'group-set-repo', name: 'kelpi', repo: '/r', repo_id: 'R1' }).field).toBe('clear');
        expect(rejected({ command: 'group-set-repo', name: 'kelpi', repo_id: 'R1', clear: true }).field).toBe('clear');
        expect(ok({ command: 'group-set-repo', name: 'kelpi', clear: true })).toMatchObject({
            clear: true,
            repo: undefined,
            create_worktree: undefined
        });
        expect(ok({ command: 'group-set-repo', name: 'kelpi', create_worktree: false })).toMatchObject({
            create_worktree: false
        });
        expect(rejected({ command: 'group-set-repo', name: 'kelpi', repo: '/r', clear: true }).field).toBe('clear');
        expect(rejected({ command: 'group-set-repo', name: 'kelpi', clear: true, create_worktree: true }).field).toBe(
            'create_worktree'
        );
        expect(rejected({ command: 'group-set-repo', name: 'kelpi' }).field).toBe('repo');
        // An empty `repo` normalizes to absent, so it is the same empty request.
        expect(rejected({ command: 'group-set-repo', name: 'kelpi', repo: '' }).field).toBe('repo');
        expect(rejected({ command: 'group-set-repo', name: 'kelpi', create_worktree: 'yes' })).toMatchObject({
            reason: 'field-type',
            field: 'create_worktree'
        });
    });

    it('requires non-empty names on the name-addressed commands', () => {
        for (const command of [
            'workspace-move',
            'workspace-delete',
            'workspace-profile',
            'workspace-label',
            'workspace-mute',
            'workspace-rename',
            'workspace-icon',
            'workspace-color',
            'group-create',
            'group-rename',
            'group-delete',
            'group-move',
            'group-set-repo',
            'group-reorder',
            'group-sort'
        ]) {
            expect(rejected({ command, name: '', label_op: 'add', new_name: 'n', by: 'name' }).field).toBe('name');
            expect(rejected({ command, label_op: 'add', new_name: 'n', by: 'name' }).field).toBe('name');
        }
    });

    it('decodes workspace-delete with its worktree cleanup fields (graft-git §8.7)', () => {
        expect(ok({ command: 'workspace-delete', name: 'feat-x' })).toEqual({
            command: 'workspace-delete',
            name: 'feat-x',
            force: false,
            cascade: false,
            worktree_paths: undefined,
            force_worktree_paths: undefined,
            prune_worktrees: undefined,
            delete_branches: undefined,
            batch_ids: undefined
        });
        expect(
            ok({ command: 'workspace-delete', name: 'feat-x', force: true, worktree_paths: ['/w/a', '/w/b'], force_worktree_paths: ['/w/b'], delete_branches: true, batch_ids: ['W0'] })
        ).toMatchObject({ force: true, worktree_paths: ['/w/a', '/w/b'], force_worktree_paths: ['/w/b'], delete_branches: true, batch_ids: ['W0'] });
        expect(ok({ command: 'workspace-delete', name: 'feat-x', prune_worktrees: true })).toMatchObject({ prune_worktrees: true });
        // `allow_last` is still not a wire field.
        expect(ok({ command: 'workspace-delete', name: 'feat-x', allow_last: true })).not.toHaveProperty('allow_last');
        expect(rejected({ command: 'workspace-delete', name: 'feat-x', worktree_paths: '/w/a' })).toMatchObject({
            reason: 'field-type',
            field: 'worktree_paths'
        });
    });

    it('decodes the nesting fields (app-state-core §2.9)', () => {
        expect(ok({ command: 'workspace-create', parent: 'orchestrator' })).toMatchObject({ parent: 'orchestrator' });
        // §2.9: an empty parent reaches the handler, which refuses it (never "no parent").
        expect(ok({ command: 'workspace-create', parent: '' })).toMatchObject({ parent: '' });
        expect(ok({ command: 'workspace-create', parent_pane_id: '' })).toMatchObject({ parent_pane_id: '' });
        expect(ok({ command: 'workspace-list', parent: '' })).toMatchObject({ parent: '' });
        expect(ok({ command: 'workspace-create', parent_pane_id: 'not-a-uuid' })).toMatchObject({
            parent_pane_id: 'not-a-uuid'
        });
        expect(ok({ command: 'workspace-delete', name: 'x', cascade: true })).toMatchObject({ cascade: true });
        expect(ok({ command: 'workspace-list', parent: 'orchestrator' })).toMatchObject({ parent: 'orchestrator' });
        expect(ok({ command: 'workspace-nest', name: 'w', parent: 'p', index: 2 })).toEqual({
            command: 'workspace-nest',
            name: 'w',
            parent: 'p',
            index: 2
        });
        expect(rejected({ command: 'workspace-nest', name: 'w' })).toMatchObject({ field: 'parent' });
        expect(rejected({ command: 'workspace-create', parent: 3 })).toMatchObject({
            reason: 'field-type',
            field: 'parent'
        });
    });

    it('decodes collapse_parent as an optional boolean on workspace-create', () => {
        for (const collapse_parent of [true, false]) {
            expect(ok({ command: 'workspace-create', collapse_parent })).toMatchObject({ collapse_parent });
        }
        expect(ok({ command: 'workspace-create' })).toMatchObject({ collapse_parent: undefined });
        expect(rejected({ command: 'workspace-create', collapse_parent: 'true' })).toMatchObject({
            reason: 'field-type',
            field: 'collapse_parent'
        });
    });

    it('decodes workspace-mute with an explicit state or a toggle', () => {
        expect(ok({ command: 'workspace-mute', name: 'feat-x', muted: true })).toEqual({
            command: 'workspace-mute',
            name: 'feat-x',
            muted: true
        });
        expect(ok({ command: 'workspace-mute', name: 'feat-x', muted: false })).toMatchObject({ muted: false });
        // absent = toggle, left for the handler to resolve against the live state
        expect(ok({ command: 'workspace-mute', name: 'feat-x' })).toEqual({
            command: 'workspace-mute',
            name: 'feat-x',
            muted: undefined
        });
    });

    it('decodes workspace-rename from a plain shell, keeping new_name verbatim for the handler', () => {
        // Explicit chain: no pane_id needed, so an agent outside a pane can rename.
        expect(ok({ command: 'workspace-rename', name: 'feat-x', new_name: 'auth refactor' })).toEqual({
            command: 'workspace-rename',
            name: 'feat-x',
            new_name: 'auth refactor'
        });
        // Trimming (and refusing whitespace only) is the handler's job, so the reply can say why.
        expect(ok({ command: 'workspace-rename', name: 'feat-x', new_name: '  padded  ' })).toMatchObject({
            new_name: '  padded  '
        });
        expect(ok({ command: 'workspace-rename', name: 'feat-x', new_name: '   ' })).toMatchObject({ new_name: '   ' });
    });

    it('carries keep_emoji on the four verbs that set a name, and leaves it out when absent', () => {
        expect(ok({ command: 'workspace-rename', name: 'a', new_name: '🔥 b', keep_emoji: true })).toMatchObject({ keep_emoji: true });
        expect(ok({ command: 'workspace-create', name: '🔥 b', keep_emoji: true })).toMatchObject({ keep_emoji: true });
        expect(ok({ command: 'group-create', name: '🔥 b', keep_emoji: true })).toMatchObject({ keep_emoji: true });
        expect(ok({ command: 'group-rename', name: 'a', new_name: '🔥 b', keep_emoji: true })).toMatchObject({ keep_emoji: true });
        expect((ok({ command: 'group-rename', name: 'a', new_name: 'b' }) as { keep_emoji?: boolean }).keep_emoji).toBeUndefined();
    });

    it('requires a non-empty string new_name on workspace-rename', () => {
        expect(rejected({ command: 'workspace-rename', name: 'feat-x' })).toMatchObject({
            reason: 'guard',
            command: 'workspace-rename',
            field: 'new_name',
            detail: 'workspace-rename requires new_name'
        });
        expect(rejected({ command: 'workspace-rename', name: 'feat-x', new_name: '' }).field).toBe('new_name');
        // null reads as absent, not as a type error
        expect(rejected({ command: 'workspace-rename', name: 'feat-x', new_name: null }).field).toBe('new_name');
        expect(rejected({ command: 'workspace-rename', name: 'feat-x', new_name: 7 })).toMatchObject({
            reason: 'field-type',
            field: 'new_name'
        });
    });

    it('decodes workspace-icon from a plain shell, keeping icon verbatim for the handler', () => {
        // Explicit chain: no pane_id needed, so an agent outside a pane can set an icon.
        expect(ok({ command: 'workspace-icon', name: 'feat-x', icon: 'emoji:👩‍🍳' })).toEqual({
            command: 'workspace-icon',
            name: 'feat-x',
            icon: 'emoji:👩‍🍳'
        });
        // Validation is the handler's job, so the reply can say why; '' is not "clear".
        expect(ok({ command: 'workspace-icon', name: 'feat-x', icon: '' })).toMatchObject({ icon: '' });
        expect(ok({ command: 'workspace-icon', name: 'feat-x', icon: 'abc' })).toMatchObject({ icon: 'abc' });
        // Absent and null both read as "clear".
        expect(ok({ command: 'workspace-icon', name: 'feat-x' })).toEqual({
            command: 'workspace-icon',
            name: 'feat-x',
            icon: undefined
        });
        expect(ok({ command: 'workspace-icon', name: 'feat-x', icon: null })).toMatchObject({ icon: undefined });
        expect(rejected({ command: 'workspace-icon', name: 'feat-x', icon: true })).toMatchObject({
            reason: 'field-type',
            field: 'icon'
        });
    });

    it('decodes running-list from a plain shell, leaving scope and workspace to the handler', () => {
        // Explicit chain: `kelpi ps` works outside a pane; only `--current` sends a pane_id.
        expect(ok({ command: 'running-list' })).toEqual({
            command: 'running-list',
            pane_id: undefined,
            workspace: undefined,
            scope: undefined,
            all: false
        });
        expect(ok({ command: 'running-list', pane_id: PANE, scope: 'current', all: true })).toEqual({
            command: 'running-list',
            pane_id: PANE_UPPER,
            workspace: undefined,
            scope: 'current',
            all: true
        });
        // An unknown scope or workspace is the handler's refusal, so its reply can say which.
        expect(ok({ command: 'running-list', workspace: 'ghost', scope: 'everything' })).toMatchObject({
            workspace: 'ghost',
            scope: 'everything'
        });
        expect(rejected({ command: 'running-list', all: 'yes' }).field).toBe('all');
    });

    it('decodes running-stop by ids or by port, never both, and bounds what it is given', () => {
        expect(ok({ command: 'running-stop', ids: ['process:1:2'] })).toEqual({
            command: 'running-stop',
            ids: ['process:1:2'],
            force: false,
            confirmed: false
        });
        expect(ok({ command: 'running-stop', port: 3000, force: true, confirmed: true, wait_ms: 0 })).toEqual({
            command: 'running-stop',
            port: 3000,
            force: true,
            confirmed: true,
            wait_ms: 0
        });
        // A wait past the limit is clamped, not refused; a negative one is no wait.
        expect(ok({ command: 'running-stop', port: 3000, wait_ms: 600_000 })).toMatchObject({ wait_ms: 30_000 });
        expect(ok({ command: 'running-stop', port: 3000, wait_ms: -5 })).toMatchObject({ wait_ms: 0 });
        expect(ok({ command: 'running-stop', ids: ['compose:shop'], member: '0123456789ab' })).toMatchObject({ member: '0123456789ab' });
        expect(rejected({ command: 'running-stop' }).field).toBe('ids');
        expect(rejected({ command: 'running-stop', ids: [] }).field).toBe('ids');
        expect(rejected({ command: 'running-stop', ids: ['a'], port: 3000 }).field).toBe('ids');
        expect(rejected({ command: 'running-stop', port: 0 }).field).toBe('port');
        expect(rejected({ command: 'running-stop', port: 70_000 }).field).toBe('port');
        expect(rejected({ command: 'running-stop', port: '3000' }).field).toBe('port');
        expect(rejected({ command: 'running-stop', port: 3000, member: '../x' }).field).toBe('member');
        expect(rejected({ command: 'running-stop', ids: ['a', 'b'], member: '12' }).field).toBe('member');
        expect(rejected({ command: 'running-stop', ids: Array.from({ length: 101 }, (_, i) => `process:${String(i)}:1`) }).field).toBe('ids');
    });

    it('decodes stop_services on workspace-delete only when it is set', () => {
        expect(ok({ command: 'workspace-delete', name: 'w1', stop_services: true })).toMatchObject({ stop_services: true });
        expect(ok({ command: 'workspace-delete', name: 'w1' })).not.toHaveProperty('stop_services');
    });

    it('decodes workspace-color from a plain shell, keeping color verbatim for the handler', () => {
        // Explicit chain: no pane_id needed, so an agent outside a pane can recolor a workspace.
        expect(ok({ command: 'workspace-color', name: 'feat-x', color: 'purple' })).toEqual({
            command: 'workspace-color',
            name: 'feat-x',
            color: 'purple'
        });
        // Not `parseWorkspaceColor`'s drop-to-absent: the handler refuses, and says why.
        expect(ok({ command: 'workspace-color', name: 'feat-x', color: 'teal' })).toMatchObject({ color: 'teal' });
        expect(ok({ command: 'workspace-color', name: 'feat-x', color: ' Purple ' })).toMatchObject({
            color: ' Purple '
        });
        expect(ok({ command: 'workspace-color', name: 'feat-x' })).toEqual({
            command: 'workspace-color',
            name: 'feat-x',
            color: undefined
        });
        expect(rejected({ command: 'workspace-color', name: 'feat-x', color: 3 })).toMatchObject({
            reason: 'field-type',
            field: 'color'
        });
    });

    it('decodes workspace-label operations with defaulted values', () => {
        expect(ok({ command: 'workspace-label', name: 'main', label_op: 'add', label_values: ['wip'] })).toEqual({
            command: 'workspace-label',
            name: 'main',
            label_op: 'add',
            label_values: ['wip']
        });
        expect(ok({ command: 'workspace-label', name: 'main', label_op: 'clear' })).toMatchObject({
            label_values: []
        });
        // unknown ops ride through: the handler answers `unknown label operation '<op>'`
        expect(ok({ command: 'workspace-label', name: 'main', label_op: 'append' })).toMatchObject({
            label_op: 'append'
        });
        expect(rejected({ command: 'workspace-label', name: 'main', label_op: '' }).field).toBe('label_op');
    });

    it('decodes group ordering commands', () => {
        expect(ok({ command: 'group-reorder', name: 'projects', order: ['beta', 'main'] })).toEqual({
            command: 'group-reorder',
            name: 'projects',
            order: ['beta', 'main']
        });
        expect(ok({ command: 'group-reorder', name: 'projects' })).toMatchObject({ order: [] });
        expect(ok({ command: 'group-sort', name: 'projects', by: 'last-activity', descending: true })).toEqual({
            command: 'group-sort',
            name: 'projects',
            by: 'last-activity',
            descending: true
        });
        expect(ok({ command: 'group-sort', name: 'projects', by: 'name' })).toMatchObject({ descending: false });
        expect(rejected({ command: 'group-sort', name: 'projects' }).field).toBe('by');
        expect(ok({ command: 'group-list' })).toEqual({ command: 'group-list' });
        expect(ok({ command: 'group-create', name: 'projects', color: 'blue' })).toEqual({
            command: 'group-create',
            name: 'projects',
            color: 'blue'
        });
        expect(ok({ command: 'group-delete', name: 'projects' })).toMatchObject({ cascade: false });
    });

    it('decodes group-move and requires an index to move to', () => {
        expect(ok({ command: 'group-move', name: 'projects', index: 0 })).toEqual({
            command: 'group-move',
            name: 'projects',
            index: 0
        });
        // A group has one axis, so unlike `workspace-move` the slot is not optional.
        expect(rejected({ command: 'group-move', name: 'projects' }).field).toBe('index');
        expect(rejected({ command: 'group-move', name: 'projects', index: '1' })).toMatchObject({
            reason: 'field-type',
            field: 'index'
        });
    });

    it('omits group on workspace-move to express top level', () => {
        expect(ok({ command: 'workspace-move', name: 'Test', index: 0 })).toEqual({
            command: 'workspace-move',
            name: 'Test',
            group: undefined,
            index: 0
        });
        expect(ok({ command: 'workspace-move', name: 'Test', group: '' })).toMatchObject({ group: undefined });
    });
});

describe('layout, file and graft commands', () => {
    it('decodes layout commands', () => {
        expect(ok({ command: 'layout-cycle', pane_id: PANE })).toEqual({
            command: 'layout-cycle',
            pane_id: PANE_UPPER
        });
        expect(ok({ command: 'layout-select', pane_id: PANE, name: 'tiled' })).toEqual({
            command: 'layout-select',
            pane_id: PANE_UPPER,
            name: 'tiled'
        });
        // layout names are validated silently downstream
        expect(ok({ command: 'layout-select', pane_id: PANE, name: 'spiral' })).toMatchObject({ name: 'spiral' });
        expect(rejected({ command: 'layout-select', pane_id: PANE }).field).toBe('name');
    });

    it('decodes open and diff', () => {
        expect(ok({ command: 'open', path: '/notes/plan.md', pane_id: PANE, reuse: true })).toEqual({
            command: 'open',
            path: '/notes/plan.md',
            pane_id: PANE_UPPER,
            reuse: true,
            focus: false
        });
        expect(ok({ command: 'open', path: '/notes/plan.md' })).toMatchObject({ reuse: false, pane_id: undefined });
        expect(rejected({ command: 'open', path: '' }).field).toBe('path');
        // #324: `as` forces a markdown pane; it is the only valid value.
        expect(ok({ command: 'open', path: '/data/table.csv', as: 'markdown' })).toMatchObject({ as: 'markdown' });
        expect(ok({ command: 'open', path: '/data/table.csv' })).not.toHaveProperty('as');
        expect(ok({ command: 'open', path: '/data/table.csv', as: '' })).not.toHaveProperty('as');
        expect(rejected({ command: 'open', path: '/data/table.csv', as: 'csv' }).field).toBe('as');
        expect(rejected({ command: 'open', path: '/data/table.csv', as: 'spreadsheet' }).field).toBe('as');
        expect(ok({ command: 'diff', repo_path: '/repo', target_path: '', pane_id: PANE })).toEqual({
            command: 'diff',
            repo_path: '/repo',
            target_path: undefined,
            pane_id: PANE_UPPER,
            focus: false
        });
        expect(rejected({ command: 'diff' }).field).toBe('repo_path');
    });

    it('decodes graft and ping commands with no required fields', () => {
        expect(ok({ command: 'graft-start', pane_id: PANE })).toEqual({
            command: 'graft-start',
            workspace: undefined,
            repo: undefined,
            pane_id: PANE_UPPER
        });
        expect(ok({ command: 'graft-stop', workspace: 'main', repo: '/repo' })).toMatchObject({
            command: 'graft-stop',
            workspace: 'main',
            repo: '/repo'
        });
        expect(ok({ command: 'graft-status' })).toEqual({ command: 'graft-status' });
        expect(ok({ command: 'ping' })).toEqual({ command: 'ping' });
    });
});

describe('web pane commands', () => {
    it('requires a pane target for every web verb except web-open', () => {
        expect(ok({ command: 'web-open', url: 'https://example.com' })).toEqual({
            command: 'web-open',
            url: 'https://example.com',
            private: false,
            pane_id: undefined,
            focus: false
        });
        expect(rejected({ command: 'web-open', url: '' }).field).toBe('url');
        for (const command of ['web-url', 'web-back', 'web-forward', 'web-tabs', 'web-cookies-list', 'web-reload']) {
            expect(rejected({ command }).reason).toBe('guard');
            expect(ok({ command, pane_id: PANE })).toMatchObject({ command, pane_id: PANE_UPPER });
        }
        expect(rejected({ command: 'web-navigate', url: 'https://x.test' }).reason).toBe('guard');
    });

    it('carries the GUI gesture and typed marks only when they are true (#375)', () => {
        const navigate = { command: 'web-navigate', pane_id: PANE, url: 'https://x.test' };
        // The CLI's shape is untouched: no key at all, not `gesture: false`.
        expect(ok(navigate)).not.toHaveProperty('gesture');
        expect(ok(navigate)).not.toHaveProperty('typed');
        expect(ok({ ...navigate, gesture: false, typed: false })).not.toHaveProperty('gesture');
        expect(ok({ ...navigate, gesture: true, typed: true })).toMatchObject({ gesture: true, typed: true });
        for (const command of ['web-back', 'web-forward', 'web-reload', 'web-tab-new']) {
            expect(ok({ command, pane_id: PANE })).not.toHaveProperty('gesture');
            expect(ok({ command, pane_id: PANE, gesture: true })).toMatchObject({ command, gesture: true });
        }
        expect(ok({ command: 'web-open', url: 'https://x.test', gesture: true })).toMatchObject({ gesture: true });
        // `typed` means nothing outside `web-navigate`.
        expect(ok({ command: 'web-back', pane_id: PANE, typed: true })).not.toHaveProperty('typed');
        // A wrong-typed known key poisons the message, as for every other field (§7).
        expect(rejected({ ...navigate, gesture: 'yes' }).reason).not.toBe('guard');
    });

    it("carries web-open's reuse only when it is true (a terminal link)", () => {
        const open = { command: 'web-open', url: 'https://x.test' };
        expect(ok(open)).not.toHaveProperty('reuse');
        expect(ok({ ...open, reuse: false })).not.toHaveProperty('reuse');
        expect(ok({ ...open, reuse: true })).toMatchObject({ reuse: true });
    });

    it('applies web defaults', () => {
        expect(ok({ command: 'web-reload', pane_id: PANE })).toMatchObject({ hard: false });
        expect(ok({ command: 'web-capture', pane_id: PANE })).toMatchObject({ mode: 'meta' });
        expect(ok({ command: 'web-capture', pane_id: PANE, mode: '' })).toMatchObject({ mode: 'meta' });
        expect(ok({ command: 'web-capture', pane_id: PANE, mode: 'nonsense' })).toMatchObject({ mode: 'nonsense' });
        expect(ok({ command: 'web-tab-new', pane_id: PANE })).toMatchObject({ url: '', make_active: true });
        expect(ok({ command: 'web-tab-new', pane_id: PANE, make_active: false })).toMatchObject({ make_active: false });
        expect(ok({ command: 'web-console', pane_id: PANE })).toMatchObject({
            since: 0,
            level: undefined,
            clear: false,
            follow: false
        });
        expect(ok({ command: 'web-inspect', pane_id: PANE, send_to: '' })).toMatchObject({
            send_to: undefined,
            submit: false,
            disarm: false
        });
        expect(ok({ command: 'web-inspect-result', pane_id: PANE })).toMatchObject({ clear: false });
        expect(ok({ command: 'web-cookies-clear', pane_id: PANE })).toMatchObject({ domain: undefined, all: false });
        expect(ok({ command: 'web-scroll', pane_id: PANE, selector: 'css:#f' })).toMatchObject({
            block: 'center',
            behavior: 'instant'
        });
        expect(ok({ command: 'web-type', pane_id: PANE, selector: 'css:#q', text: 'hi' })).toMatchObject({
            submit: false,
            replace: true
        });
        expect(ok({ command: 'web-wait', pane_id: PANE, selector: 'css:.x' })).toMatchObject({ timeout_ms: 0 });
    });

    it('requires web-private to carry an explicit boolean', () => {
        expect(ok({ command: 'web-private', pane_id: PANE, private: true })).toMatchObject({ private: true });
        expect(rejected({ command: 'web-private', pane_id: PANE }).field).toBe('private');
        expect(rejected({ command: 'web-private', pane_id: PANE, private: 'on' })).toMatchObject({
            reason: 'field-type',
            field: 'private'
        });
    });

    it('requires non-empty selectors, tabs, names and scripts', () => {
        expect(rejected({ command: 'web-click', pane_id: PANE, selector: '' }).field).toBe('selector');
        expect(rejected({ command: 'web-q-attr', pane_id: PANE, selector: 'css:a' }).field).toBe('attribute');
        expect(rejected({ command: 'web-tab-close', pane_id: PANE }).field).toBe('tab');
        expect(rejected({ command: 'web-tab-select', pane_id: PANE, tab: '' }).field).toBe('tab');
        expect(rejected({ command: 'web-cookies-delete', pane_id: PANE }).field).toBe('name');
        expect(rejected({ command: 'web-exec', pane_id: PANE, script: '' }).field).toBe('script');
        expect(rejected({ command: 'web-key', pane_id: PANE, key: '' }).field).toBe('key');
        expect(rejected({ command: 'web-type', pane_id: PANE, selector: 'css:#q' }).field).toBe('text');
        expect(rejected({ command: 'web-select', pane_id: PANE, selector: 'css:#c' }).field).toBe('value_or_label');
        expect(ok({ command: 'web-select', pane_id: PANE, selector: 'css:#c', value_or_label: '' })).toMatchObject({
            value_or_label: ''
        });
    });

    it('enforces the web-wait selector/url_match XOR', () => {
        expect(ok({ command: 'web-wait', pane_id: PANE, url_match: '/dashboard/', for: 'url-match' })).toMatchObject({
            selector: undefined,
            url_match: '/dashboard/',
            for: 'url-match'
        });
        expect(rejected({ command: 'web-wait', pane_id: PANE }).reason).toBe('guard');
        expect(rejected({ command: 'web-wait', pane_id: PANE, selector: 'css:.x', url_match: '/d/' }).reason).toBe(
            'guard'
        );
        // empty strings normalize to absent, so an empty selector + a url_match is legal
        expect(ok({ command: 'web-wait', pane_id: PANE, selector: '', url_match: '/d/' })).toMatchObject({
            url_match: '/d/'
        });
    });

    it('keeps web-click coordinates as separate optional doubles', () => {
        expect(
            ok({ command: 'web-click', target: 'browser', selector: 'text:Submit', at_x: 4, at_y: 8.5 })
        ).toMatchObject({ at_x: 4, at_y: 8.5, double: false, right: false });
        expect(ok({ command: 'web-click', pane_id: PANE, selector: 'text:Go', at_x: 4 })).toMatchObject({
            at_x: 4,
            at_y: undefined
        });
    });

    it('decodes a fully-populated web-exec through the scope triple', () => {
        expect(
            ok({ command: 'web-exec', pane_id: PANE, target: OTHER, workspace: 'main', script: 'return 1' })
        ).toEqual({
            command: 'web-exec',
            pane_id: PANE_UPPER,
            target: OTHER,
            workspace: 'main',
            script: 'return 1'
        });
    });
});
