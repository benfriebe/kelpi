import fs from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Every payload sent to the daemon, and the send options of each fire-and-forget line. */
const sent = vi.hoisted(() => [] as Record<string, unknown>[]);
const sendOptions = vi.hoisted(() => [] as unknown[]);
/** What the mocked request/reply send answers, and the options it was last called with. */
const replies = vi.hoisted(() => ({
    next: (): Promise<string | null> => Promise.resolve(''),
    options: [] as unknown[]
}));
vi.mock('../transport.js', async (original) => ({
    ...(await original<object>()),
    sendJSON: (payload: Record<string, unknown>, _label: string, options: unknown) => {
        sent.push(payload);
        sendOptions.push(options);
        return Promise.resolve();
    },
    sendJSONAndReadReply: (payload: Record<string, unknown>, options: unknown) => {
        sent.push(payload);
        replies.options.push(options);
        return replies.next();
    }
}));

import { setEnv } from '../env.js';
import { ExitError, resetIO, setIO } from '../io.js';
import { agentPromptKey } from '@kelpi/protocol';

import {
    ASSISTANT_MESSAGE_MAX_BYTES,
    PERMISSION_GUARD_MS,
    RESUME_CONNECT_MS,
    STOP_FAILURE_LABELS,
    STOP_FAILURE_MESSAGE_MAX_BYTES,
    capAssistantMessage,
    handleEvent,
    hookPromptKey,
    stopFailureMessage
} from './event.js';

const PANE = '1B4E4E5A-9F2B-4C58-8D1F-2A81D9A3E111';
const SESSION = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const TRANSCRIPT = '/home/user/.claude/projects/-work-app/a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d.jsonl';

/** Pipe `payload` to the command as its hook stdin; null leaves stdin empty. */
function stdin(payload: object | null): void {
    const text = payload === null ? '' : JSON.stringify(payload);
    vi.spyOn(fs, 'readFileSync').mockImplementation(((fd: unknown) => {
        if (fd !== 0) throw new Error('unexpected read');
        return text;
    }) as typeof fs.readFileSync);
}

async function run(args: string[], payload: object | null): Promise<Record<string, unknown> | undefined> {
    stdin(payload);
    await handleEvent(args);
    return sent.at(-1);
}

beforeEach(() => {
    setEnv({ KELPI_PANE_ID: PANE });
});
afterEach(() => {
    sent.length = 0;
    sendOptions.length = 0;
    vi.restoreAllMocks();
    setEnv(process.env);
});

describe('kelpi event: Claude hook fields (#387)', () => {
    it('forwards last_assistant_message and transcript_path from a Stop payload', async () => {
        // The shape Claude Code pipes to a Stop hook.
        const payload = {
            session_id: SESSION,
            transcript_path: TRANSCRIPT,
            cwd: '/work/app',
            permission_mode: 'default',
            hook_event_name: 'Stop',
            stop_hook_active: false,
            last_assistant_message: 'Done. I renamed `parseFlag` and updated its 3 callers.\n\nRun `pnpm check`?'
        };
        expect(await run(['stop'], payload)).toEqual({
            command: 'stop',
            pane_id: PANE,
            session_id: SESSION,
            last_assistant_message: payload.last_assistant_message,
            transcript_path: TRANSCRIPT
        });
    });

    it.each([['permission_prompt'], ['idle_prompt']])('forwards notification_type %s', async (type) => {
        const payload = {
            session_id: SESSION,
            transcript_path: TRANSCRIPT,
            cwd: '/work/app',
            hook_event_name: 'Notification',
            message: type === 'idle_prompt' ? 'Claude is waiting for your input' : 'Claude needs your permission to use Bash',
            notification_type: type
        };
        expect(await run(['notification'], payload)).toEqual({
            command: 'notification',
            pane_id: PANE,
            title: 'Claude Code',
            body: payload.message,
            session_id: SESSION,
            notification_type: type,
            transcript_path: TRANSCRIPT
        });
    });

    it('forwards transcript_path on session-start but not on start, error or session-end', async () => {
        const payload = { session_id: SESSION, transcript_path: TRANSCRIPT, source: 'startup' };
        expect(await run(['session-start'], payload)).toEqual({
            command: 'session-start',
            pane_id: PANE,
            session_id: SESSION,
            transcript_path: TRANSCRIPT
        });
        for (const verb of ['start', 'error', 'session-end']) {
            expect(await run([verb], payload)).toEqual({ command: verb, pane_id: PANE, session_id: SESSION });
        }
    });

    it('sends only the fields a verb carries', async () => {
        const payload = { notification_type: 'idle_prompt', last_assistant_message: 'hi' };
        expect(await run(['stop'], payload)).toEqual({ command: 'stop', pane_id: PANE, last_assistant_message: 'hi' });
        expect(await run(['notification'], payload)).toEqual({
            command: 'notification',
            pane_id: PANE,
            title: 'Claude Code',
            notification_type: 'idle_prompt'
        });
    });

    it('stays wire-identical with no stdin, empty strings or wrong-typed values', async () => {
        expect(await run(['stop'], null)).toEqual({ command: 'stop', pane_id: PANE });
        expect(
            await run(['stop'], { last_assistant_message: '', transcript_path: '', notification_type: 'idle_prompt' })
        ).toEqual({ command: 'stop', pane_id: PANE });
        expect(await run(['stop'], { last_assistant_message: 42, transcript_path: null })).toEqual({
            command: 'stop',
            pane_id: PANE
        });
        expect(await run(['notification'], { notification_type: '' })).toEqual({
            command: 'notification',
            pane_id: PANE,
            title: 'Claude Code'
        });
    });

    it('caps a long reply and flags it as truncated', async () => {
        const text = 'x'.repeat(100 * 1024);
        const message = await run(['stop'], { last_assistant_message: text });
        const forwarded = message?.['last_assistant_message'] as string;
        expect(Buffer.byteLength(forwarded, 'utf8')).toBe(ASSISTANT_MESSAGE_MAX_BYTES);
        expect(text.startsWith(forwarded)).toBe(true);
        expect(message?.['last_assistant_message_truncated']).toBe(true);
    });
});

describe('kelpi event: Codex hook fields (#387)', () => {
    it('matches a Codex Bash approval to its result when only the approval includes the justification', async () => {
        // Codex CLI 0.177.4 and 0.178.0, trimmed to the fields relevant to the two hooks.
        const common = { session_id: SESSION, turn_id: 't1', tool_name: 'Bash' };
        const command = 'echo kelpi_probe_ok';
        const approval = await run(['notification', '--agent', 'codex'], {
            ...common,
            hook_event_name: 'PermissionRequest',
            tool_input: { command, description: 'Test approval for echo?' }
        });
        const result = { ...common, hook_event_name: 'PostToolUse', tool_input: { command }, tool_use_id: 'exec-1' };
        const resume = await run(['resume', '--agent', 'codex'], result);
        const key = agentPromptKey({ toolName: 'Bash', toolInput: { command } });
        expect(approval?.['prompt_key']).toBe(key);
        expect(resume?.['prompt_key']).toBe(key);
        expect(JSON.stringify([approval, resume])).not.toContain(command);
        for (const other of [{ tool_input: { command: 'echo other' } }, { agent_id: 'sibling' }]) {
            const unrelated = await run(['resume', '--agent', 'codex'], { ...result, ...other });
            expect(unrelated?.['prompt_key']).toEqual(expect.any(String));
            expect(unrelated?.['prompt_key']).not.toBe(key);
        }
    });

    it.each(['notification', 'resume'])('omits only the Codex Bash description from the %s key', async (verb) => {
        const input = { command: 'pnpm test', cwd: '/work/app' };
        const message = await run([verb, '--agent', 'codex'], {
            tool_name: 'Bash',
            tool_input: { ...input, description: 'Run tests' }
        });
        expect(message?.['prompt_key']).toBe(agentPromptKey({ toolName: 'Bash', toolInput: input }));
    });

    it('keeps descriptions in Claude Bash and other Codex tool identities', async () => {
        const input = { command: 'echo test', description: 'Show a message' };
        for (const [agent, tool] of [['claude', 'Bash'], ['codex', 'Other']] as const) {
            const result = await run(['resume', '--agent', agent], { tool_name: tool, tool_input: input });
            expect(result?.['prompt_key']).toBe(agentPromptKey({ toolName: tool, toolInput: input }));
        }
    });

    it('forwards tool_name and transcript_path from a PermissionRequest', async () => {
        const payload = { session_id: SESSION, transcript_path: TRANSCRIPT, tool_name: 'Bash', tool_input: { command: 'ls' } };
        expect(await run(['notification', '--agent', 'codex'], payload)).toEqual({
            command: 'notification',
            pane_id: PANE,
            title: 'Codex',
            body: 'Approval requested: Bash',
            session_id: SESSION,
            agent: 'codex',
            tool_name: 'Bash',
            transcript_path: TRANSCRIPT,
            // #483: the prompt this approval opens, keyed like the PostToolUse that answers it.
            prompt_key: agentPromptKey({ toolName: 'Bash', toolInput: { command: 'ls' } })
        });
        // A Codex subagent's approval names its agent beside the key.
        expect(await run(['notification', '--agent', 'codex'], { ...payload, agent_id: 'codex-sub-1' })).toMatchObject({
            agent_id: 'codex-sub-1',
            prompt_key: agentPromptKey({ agentID: 'codex-sub-1', toolName: 'Bash', toolInput: { command: 'ls' } })
        });
    });

    it('never forwards tool_name for a Claude notification', async () => {
        expect(await run(['notification'], { tool_name: 'Bash' })).toEqual({
            command: 'notification',
            pane_id: PANE,
            title: 'Claude Code'
        });
    });
});

describe('kelpi event resume (#483)', () => {
    /** The shape Claude Code pipes to a PostToolUse hook, trimmed to what matters here. */
    const postToolUse = {
        session_id: SESSION,
        transcript_path: TRANSCRIPT,
        cwd: '/work/app',
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'pnpm test' },
        tool_response: { stdout: 'ok' },
        tool_use_id: 'toolu_01'
    };

    const bashKey = agentPromptKey({ toolName: 'Bash', toolInput: { command: 'pnpm test' } });

    it('sends one resume line with the session and the prompt identity, never the tool input', async () => {
        setEnv({ KELPI_PANE_ID: PANE, KELPI_PROFILE: 'work' });
        expect(await run(['resume'], postToolUse)).toEqual({
            command: 'resume',
            pane_id: PANE,
            session_id: SESSION,
            prompt_key: bashKey,
            tool_name: 'Bash'
        });
        expect(sent).toHaveLength(1);
        expect(JSON.stringify(sent[0])).not.toContain('pnpm test');
    });

    it('fails fast: one bounded dial and no handoff retry, since a lost resume only means the old behavior', async () => {
        await run(['resume'], postToolUse);
        expect(sendOptions).toEqual([{ failFastMs: RESUME_CONNECT_MS }]);
        await run(['stop'], { session_id: SESSION });
        expect(sendOptions.at(-1)).toEqual({});
    });

    it('never stands in for start: the verb on the wire is resume, whatever the payload', async () => {
        await run(['resume'], { ...postToolUse, hook_event_name: 'PostToolUseFailure', error: 'Exit code 1', is_interrupt: false });
        expect(sent.map((payload) => payload['command'])).toEqual(['resume']);
    });

    it('still sends for a subagent\'s tool, naming that subagent in the prompt identity', async () => {
        expect(await run(['resume'], { ...postToolUse, agent_id: 'agent-7', agent_type: 'general-purpose' })).toEqual({
            command: 'resume',
            pane_id: PANE,
            session_id: SESSION,
            prompt_key: agentPromptKey({ agentID: 'agent-7', toolName: 'Bash', toolInput: { command: 'pnpm test' } }),
            agent_id: 'agent-7',
            tool_name: 'Bash'
        });
        expect(sent[0]?.['prompt_key']).not.toBe(bashKey);
    });

    it('carries --agent codex, and works with no stdin at all', async () => {
        expect(await run(['resume', '--agent', 'codex'], { session_id: SESSION, turn_id: 't1', tool_name: 'Bash' })).toEqual({
            command: 'resume',
            pane_id: PANE,
            session_id: SESSION,
            agent: 'codex',
            prompt_key: agentPromptKey({ toolName: 'Bash', toolInput: {} }),
            tool_name: 'Bash'
        });
        expect(await run(['resume'], null)).toEqual({ command: 'resume', pane_id: PANE });
    });

    it('keys a prompt the same way whatever the key order of its input', () => {
        expect(hookPromptKey({ tool_name: 'Edit', tool_input: { a: 1, b: { c: [1, 2], d: 'x' } } })).toBe(
            hookPromptKey({ tool_input: { b: { d: 'x', c: [1, 2] }, a: 1 }, tool_name: 'Edit' })
        );
        expect(hookPromptKey({ tool_name: '' })).toBeUndefined();
        expect(hookPromptKey(null)).toBeUndefined();
        // A tool_input that is not an object reads as {} on both sides, as permission-request sends it.
        expect(hookPromptKey({ tool_name: 'Bash', tool_input: ['ls'] })).toBe(agentPromptKey({ toolName: 'Bash', toolInput: {} }));
    });

    it('is silent outside a pane, like every other verb', async () => {
        setEnv({});
        stdin(postToolUse);
        await expect(handleEvent(['resume'])).rejects.toMatchObject({ name: 'ExitError', code: 0 });
        expect(sent).toHaveLength(0);
    });
});

describe('kelpi event permission-request (#388)', () => {
    /**
     * The stdin a real Claude Code 2.1.296 piped to a PermissionRequest hook (the #388 spike),
     * with only the home directory in `transcript_path` anonymised.
     */
    const SPIKE_STDIN = {
        session_id: '23221767-0aa0-4631-b8ff-5cec7a292080',
        transcript_path:
            '/Users/dev/.claude/projects/-private-tmp-claude-501-agent-hook-events-spike/23221767-0aa0-4631-b8ff-5cec7a292080.jsonl',
        cwd: '/private/tmp/claude-501/agent-hook-events/spike',
        scratchpad_dir:
            '/private/tmp/claude-501/-private-tmp-claude-501-agent-hook-events-spike/23221767-0aa0-4631-b8ff-5cec7a292080/scratchpad',
        prompt_id: 'f72f8395-c3cd-43ba-953b-ce7a67fe7cf2',
        permission_mode: 'default',
        effort: { level: 'medium' },
        hook_event_name: 'PermissionRequest',
        tool_name: 'Bash',
        tool_input: {
            command: 'touch /tmp/claude-501/agent-hook-events/spike/marker-silent',
            description: 'Create marker file'
        },
        permission_suggestions: [
            { type: 'addDirectories', directories: ['/tmp/claude-501/agent-hook-events/spike'], destination: 'session' },
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' }
        ]
    };
    const ALLOW = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}\n';

    const out: string[] = [];
    const err: string[] = [];
    beforeEach(() => {
        replies.options.length = 0;
        setIO({ out: (text) => out.push(text), err: (text) => err.push(text) });
    });
    afterEach(() => {
        out.length = 0;
        err.length = 0;
        resetIO();
        vi.useRealTimers();
    });

    /** Run the verb against a mocked daemon reply; the exit code, 0 when it simply returns. */
    async function decide(reply: string | null, payload: object | null = SPIKE_STDIN, args: string[] = []): Promise<number> {
        replies.next = () => Promise.resolve(reply);
        stdin(payload);
        try {
            await handleEvent(['permission-request', ...args]);
            return 0;
        } catch (error) {
            if (error instanceof ExitError) return error.code;
            throw error;
        }
    }

    it('sends only the documented fields from the spike stdin, with a 3 s reply timeout', async () => {
        expect(await decide('{"ok":true,"behavior":"abstain"}')).toBe(0);
        expect(sent).toEqual([
            {
                command: 'permission-request',
                pane_id: PANE,
                tool_name: 'Bash',
                tool_input: SPIKE_STDIN.tool_input,
                cwd: SPIKE_STDIN.cwd,
                permission_mode: 'default',
                session_id: SPIKE_STDIN.session_id
            }
        ]);
        expect(replies.options).toEqual([{ timeoutSeconds: 3 }]);
    });

    it('sends KELPI_PROFILE beside a session_id, and never without one', async () => {
        setEnv({ KELPI_PANE_ID: PANE, KELPI_PROFILE: 'work' });
        await decide('', { tool_name: 'Bash', session_id: 'sess-1' });
        await decide('', { tool_name: 'Bash' });
        expect(sent).toEqual([
            { command: 'permission-request', pane_id: PANE, tool_name: 'Bash', tool_input: {}, session_id: 'sess-1', profile: 'work' },
            { command: 'permission-request', pane_id: PANE, tool_name: 'Bash', tool_input: {} }
        ]);
    });

    it('forwards the hook\'s agent_id (#483), which tells a subagent\'s prompt from the main thread\'s', async () => {
        await decide('', { tool_name: 'Bash', tool_input: { command: 'ls' }, agent_id: 'agent-7', agent_type: 'Explore' });
        await decide('', { tool_name: 'Bash', tool_input: { command: 'ls' }, agent_id: '' });
        expect(sent).toEqual([
            { command: 'permission-request', pane_id: PANE, tool_name: 'Bash', tool_input: { command: 'ls' }, agent_id: 'agent-7' },
            { command: 'permission-request', pane_id: PANE, tool_name: 'Bash', tool_input: { command: 'ls' } }
        ]);
    });

    it('forwards mcp_server, and sends an empty object for a missing or non-object tool_input', async () => {
        await decide('', { tool_name: 'mcp__linear__save_issue', mcp_server: 'linear', cwd: '' });
        await decide('', { tool_name: 'Bash', tool_input: ['ls'], session_id: '' });
        await decide('', { tool_name: 'Bash', tool_input: 'ls' });
        expect(sent).toEqual([
            { command: 'permission-request', pane_id: PANE, tool_name: 'mcp__linear__save_issue', tool_input: {}, mcp_server: 'linear' },
            { command: 'permission-request', pane_id: PANE, tool_name: 'Bash', tool_input: {} },
            { command: 'permission-request', pane_id: PANE, tool_name: 'Bash', tool_input: {} }
        ]);
    });

    it('prints the allow decision', async () => {
        expect(await decide('{"ok":true,"behavior":"allow","provider":"example.auto-approve"}\n')).toBe(0);
        expect(out.join('')).toBe(ALLOW);
    });

    it('prints the deny decision with its message', async () => {
        expect(await decide('{"ok":true,"behavior":"deny","message":"rm -rf is never approved"}')).toBe(0);
        expect(out.join('')).toBe(
            '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"rm -rf is never approved"}}}\n'
        );
    });

    it.each([['{"ok":true,"behavior":"deny"}'], ['{"ok":true,"behavior":"deny","message":""}']])(
        'omits message from a deny without one: %s',
        async (reply) => {
            expect(await decide(reply)).toBe(0);
            expect(out.join('')).toBe('{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny"}}}\n');
        }
    );

    it.each([
        ['abstain', '{"ok":true,"behavior":"abstain"}'],
        ['an unknown behavior', '{"ok":true,"behavior":"ask"}'],
        ['ok:false', '{"ok":false,"error":"unknown pane"}'],
        ['a reply without ok', '{"behavior":"allow"}'],
        ['an empty reply', ''],
        ['a garbage reply', 'not json'],
        ['a transport failure', null]
    ])('prints nothing and exits 0 on %s', async (_name, reply) => {
        expect(await decide(reply)).toBe(0);
        expect(sent).toHaveLength(1);
        expect(out).toEqual([]);
        expect(err).toEqual([]);
    });

    it('warns on stderr only under KELPI_VERBOSE_HOOKS, and still prints nothing', async () => {
        setEnv({ KELPI_PANE_ID: PANE, KELPI_VERBOSE_HOOKS: '1' });
        expect(await decide('{"ok":false,"error":"unknown pane"}')).toBe(0);
        expect(out).toEqual([]);
        expect(err.join('')).toBe('Warning: kelpi event permission-request: unknown pane\n');
    });

    it('sends nothing and prints nothing for --agent codex', async () => {
        expect(await decide('{"ok":true,"behavior":"allow"}', SPIKE_STDIN, ['--agent', 'codex'])).toBe(0);
        expect(sent).toEqual([]);
        expect(out).toEqual([]);
    });

    it.each([
        ['no tool_name', { ...SPIKE_STDIN, tool_name: undefined }],
        ['an empty tool_name', { ...SPIKE_STDIN, tool_name: '' }],
        ['a non-string tool_name', { ...SPIKE_STDIN, tool_name: 7 }],
        ['no stdin', null]
    ])('sends nothing with %s', async (_name, payload) => {
        expect(await decide('{"ok":true,"behavior":"allow"}', payload)).toBe(0);
        expect(sent).toEqual([]);
        expect(out).toEqual([]);
    });

    it('exits 0 silently outside a pane', async () => {
        setEnv({});
        expect(await decide('{"ok":true,"behavior":"allow"}')).toBe(0);
        expect(sent).toEqual([]);
        expect(out).toEqual([]);
    });

    it('exits 0 with nothing printed when no decision comes within 3.5 s', async () => {
        vi.useFakeTimers();
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as typeof process.exit);
        replies.next = () => new Promise<string | null>(() => undefined);
        stdin(SPIKE_STDIN);
        void handleEvent(['permission-request']);

        await vi.advanceTimersByTimeAsync(PERMISSION_GUARD_MS - 1);
        expect(sent).toHaveLength(1);
        expect(exitSpy).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(exitSpy).toHaveBeenCalledWith(0);
        expect(out).toEqual([]);
    });

    it('clears the guard once decided, so a fast answer does not keep the process alive', async () => {
        vi.useFakeTimers();
        expect(await decide('{"ok":true,"behavior":"allow"}')).toBe(0);
        expect(out.join('')).toBe(ALLOW);
        expect(vi.getTimerCount()).toBe(0);
        expect(await decide(null)).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('kelpi event error from Claude\'s StopFailure hook', () => {
    /** The hooks reference's own example: a turn that ended on a rate limit. */
    const rateLimited = {
        session_id: SESSION,
        transcript_path: TRANSCRIPT,
        cwd: '/work/app',
        hook_event_name: 'StopFailure',
        error: 'rate_limit',
        error_details: '429 Too Many Requests',
        last_assistant_message: 'API Error: Rate limit reached'
    };

    it('sends the error with Claude\'s own last line as the banner text', async () => {
        expect(await run(['error'], rateLimited)).toEqual({
            command: 'error',
            pane_id: PANE,
            message: 'API Error: Rate limit reached',
            session_id: SESSION
        });
    });

    it('falls back to the details, then to a readable name for the error type', () => {
        const { last_assistant_message: _last, ...noLast } = rateLimited;
        expect(stopFailureMessage(noLast)).toBe('429 Too Many Requests');
        const { error_details: _details, ...typeOnly } = noLast;
        expect(stopFailureMessage(typeOnly)).toBe(STOP_FAILURE_LABELS['rate_limit']);
        expect(stopFailureMessage({ ...typeOnly, error: 'authentication_failed' })).toBe('Claude is not logged in');
        expect(stopFailureMessage({ ...typeOnly, error: 'brand_new_kind' })).toBe('API error: brand_new_kind');
        expect(stopFailureMessage({ ...typeOnly, error: '  ', last_assistant_message: '' })).toBeNull();
    });

    it('names every error type the hooks reference lists', () => {
        for (const type of [
            'rate_limit',
            'authentication_failed',
            'oauth_org_not_allowed',
            'account_on_hold',
            'billing_error',
            'invalid_request',
            'model_not_found',
            'server_error',
            'max_output_tokens',
            'cloud_credential_error',
            'unknown'
        ]) {
            expect(STOP_FAILURE_LABELS[type]).toBeTruthy();
        }
    });

    it('keeps a banner to a sentence, marking a cut', () => {
        const long = stopFailureMessage({ ...rateLimited, last_assistant_message: 'x'.repeat(STOP_FAILURE_MESSAGE_MAX_BYTES + 50) });
        expect(long).toBe(`${'x'.repeat(STOP_FAILURE_MESSAGE_MAX_BYTES)}…`);
    });

    it('lets an explicit --message win, and leaves any other stdin without one', async () => {
        expect(await run(['error', '--message', 'from the flag'], rateLimited)).toMatchObject({ message: 'from the flag' });
        expect(await run(['error'], { session_id: SESSION, last_assistant_message: 'not a StopFailure' })).toEqual({
            command: 'error',
            pane_id: PANE,
            session_id: SESSION
        });
    });
});

describe('capAssistantMessage', () => {
    it('leaves a message at or under the cap untouched', () => {
        expect(capAssistantMessage('abc', 3)).toEqual({ text: 'abc', truncated: false });
        expect(capAssistantMessage('', 3)).toEqual({ text: '', truncated: false });
        const exact = 'é'.repeat(ASSISTANT_MESSAGE_MAX_BYTES / 2);
        expect(capAssistantMessage(exact)).toEqual({ text: exact, truncated: false });
    });

    it('cuts one byte over the cap and flags it', () => {
        expect(capAssistantMessage('abcd', 3)).toEqual({ text: 'abc', truncated: true });
        const over = 'a'.repeat(ASSISTANT_MESSAGE_MAX_BYTES + 1);
        expect(capAssistantMessage(over)).toEqual({ text: over.slice(0, -1), truncated: true });
    });

    it('drops a multi-byte character that straddles the cut instead of splitting it', () => {
        // 'é' is 2 bytes, '€' 3, '😀' 4 (a surrogate pair in UTF-16).
        expect(capAssistantMessage('abé', 3)).toEqual({ text: 'ab', truncated: true });
        expect(capAssistantMessage('a€b', 3)).toEqual({ text: 'a', truncated: true });
        expect(capAssistantMessage('ab😀', 5)).toEqual({ text: 'ab', truncated: true });
        expect(capAssistantMessage('ab😀c', 6)).toEqual({ text: 'ab😀', truncated: true });
        // A lone surrogate is 3 bytes, as Buffer writes it as U+FFFD.
        expect(capAssistantMessage('a\uD800b', 4)).toEqual({ text: 'a\uD800', truncated: true });

        const prefix = 'a'.repeat(ASSISTANT_MESSAGE_MAX_BYTES - 2);
        const capped = capAssistantMessage(`${prefix}😀 and more`);
        expect(capped).toEqual({ text: prefix, truncated: true });
        expect(capped.text.endsWith('\uD83D')).toBe(false);
    });

    it('keeps every byte up to the cap when a character ends exactly on it', () => {
        const prefix = 'a'.repeat(ASSISTANT_MESSAGE_MAX_BYTES - 4);
        const capped = capAssistantMessage(`${prefix}😀!`);
        expect(capped).toEqual({ text: `${prefix}😀`, truncated: true });
        expect(Buffer.byteLength(capped.text, 'utf8')).toBe(ASSISTANT_MESSAGE_MAX_BYTES);
    });
});
