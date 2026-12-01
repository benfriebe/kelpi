/**
 * The phone push's own words for an agent (agent-lifecycle.md §7.8): the workspace's name as the
 * title, what the agent wants as the body, and both small enough for one push record.
 */

import { describe, expect, it } from 'vitest';

import { harness, id, NOW, W1, W2 } from '../store/testing.js';
import { pushPayload, type PushNotice } from './service.js';
import { MAX_PAYLOAD_BYTES } from './webpush.js';
import { ASK_COMMAND_MAX, ASK_PATH_MAX, PUSH_TITLE_MAX, promptAsk, pushWords, workspaceTitle, type PushFacts } from './words.js';

const PANE = id('dddddddd', 1);
const CHILD = id('eeeeeeee', 3);

/** One workspace, `deploy`, with one pane; `nested` adds a child under it. */
function state(options: { name?: string; child?: string } = {}) {
    const h = harness();
    h.dispatch({ type: 'create-workspace', id: W1, paneID: PANE, name: options.name ?? 'deploy', color: 'blue', now: NOW });
    if (options.child !== undefined) {
        h.dispatch({ type: 'create-workspace', id: CHILD, paneID: id('dddddddd', 3), name: options.child, color: 'blue', now: NOW });
        h.dispatch({ type: 'nest-workspaces', ids: [CHILD], parentID: W1 });
    }
    return h.state();
}

function notice(overrides: Partial<PushNotice> = {}): PushNotice {
    return {
        kind: 'agent-notification',
        title: 'Claude Code',
        body: 'Claude needs your permission to use Bash',
        dedupeKey: `kelpi-${PANE}`,
        paneID: PANE,
        workspaceID: W1,
        ...overrides
    };
}

const CLAUDE: PushFacts = { agent: 'claude', ask: null };

describe('workspaceTitle', () => {
    it('is the workspace’s name', () => {
        expect(workspaceTitle(state(), W1)).toBe('deploy');
    });

    it('is "parent › child" for a nested workspace while that fits on a lock screen’s line', () => {
        expect(workspaceTitle(state({ child: 'review' }), CHILD)).toBe('deploy › review');
        const long = 'r'.repeat(PUSH_TITLE_MAX - 'deploy › '.length + 1);
        expect(workspaceTitle(state({ child: long }), CHILD)).toBe(long);
    });

    it('is null for a workspace that is gone, or a blank name', () => {
        expect(workspaceTitle(state(), W2)).toBeNull();
        expect(workspaceTitle(state({ name: ' \n ' }), W1)).toBeNull();
    });
});

describe('promptAsk', () => {
    const ask = (toolName: string, toolInput: Record<string, unknown>, cwd?: string) => promptAsk({ agent: 'claude', toolName, toolInput, cwd });

    it('says what the tools Claude prompts for most would do', () => {
        expect(ask('Bash', { command: './scripts/deploy.sh staging-113443', description: 'Deploy' })).toBe('Claude wants to run ./scripts/deploy.sh staging-113443');
        expect(ask('Edit', { file_path: '/work/app/src/notes.txt', old_string: 'a', new_string: 'b' }, '/work/app')).toBe('Claude wants to edit src/notes.txt');
        expect(ask('Write', { file_path: '/etc/hosts', content: 'x' }, '/work/app')).toBe('Claude wants to write /etc/hosts');
        expect(ask('Read', { file_path: '/work/app/a.md' }, '/work/app/')).toBe('Claude wants to read a.md');
        expect(ask('WebFetch', { url: 'https://example.com/a', prompt: 'p' })).toBe('Claude wants to fetch https://example.com/a');
        expect(ask('WebSearch', { query: 'vitest fake timers' })).toBe('Claude wants to search the web for vitest fake timers');
        expect(ask('AskUserQuestion', { questions: [{ question: 'Which test runner should the new suite use?', header: 'Runner', options: [] }] })).toBe(
            'Claude asks: Which test runner should the new suite use?'
        );
        expect(ask('ExitPlanMode', { plan: '1. Do it' })).toBe('Claude has a plan for you to approve');
        expect(promptAsk({ agent: 'codex', toolName: 'Bash', toolInput: { command: 'ls' } })).toBe('Codex wants to run ls');
    });

    it('names any other tool, or one whose input lacks the field, rather than guessing', () => {
        expect(ask('mcp__github__create_issue', { title: 'x' })).toBe('Claude wants to use mcp__github__create_issue');
        expect(ask('Bash', {})).toBe('Claude wants to use Bash');
        expect(ask('Edit', { file_path: 42 })).toBe('Claude wants to use Edit');
    });

    it('puts a multi-line command on one line, and drops control and direction characters', () => {
        expect(ask('Bash', { command: "cat <<'EOF' > notes.md\n# Title\n\tbody\nEOF" })).toBe("Claude wants to run cat <<'EOF' > notes.md # Title body EOF");
        expect(ask('Bash', { command: 'echo \u001b[31mred‮ txt.exe' })).toBe('Claude wants to run echo [31mred txt.exe');
    });

    it('cuts a long command at its end and a long path at its start, never inside a character', () => {
        const command = `npm run deploy -- ${'🦭'.repeat(400)}`;
        const said = ask('Bash', { command });
        const shown = said.slice('Claude wants to run '.length);
        expect(Array.from(shown)).toHaveLength(ASK_COMMAND_MAX);
        expect(shown.startsWith('npm run deploy -- 🦭')).toBe(true);
        expect(shown.endsWith('🦭…')).toBe(true);

        const deep = `/work/${'nested/'.repeat(30)}service.ts`;
        const path = ask('Edit', { file_path: deep }).slice('Claude wants to edit '.length);
        expect(Array.from(path)).toHaveLength(ASK_PATH_MAX);
        expect(path.startsWith('…')).toBe(true);
        expect(path.endsWith('/service.ts')).toBe(true);
    });
});

describe('pushWords', () => {
    it('titles a push with the workspace, and words a permission prompt by what it asks', () => {
        const words = pushWords(notice(), { agent: 'claude', ask: 'Claude wants to run ./scripts/deploy.sh staging-113443' }, state());
        expect(words).toEqual({ title: 'deploy', body: 'Claude wants to run ./scripts/deploy.sh staging-113443' });
    });

    it('keeps Claude’s own Notification text when no request said what the prompt is for', () => {
        expect(pushWords(notice(), CLAUDE, state())).toEqual({ title: 'deploy', body: 'Claude needs your permission to use Bash' });
    });

    it('keeps a banner title the body does not already say, now that the workspace has its place', () => {
        const codex = notice({ title: 'Codex', body: 'Approval requested: Bash' });
        expect(pushWords(codex, { agent: 'codex', ask: null }, state()).body).toBe('Codex: Approval requested: Bash');
        expect(pushWords(notice({ title: 'Claude Code', body: 'Signed in' }), { agent: null, ask: null }, state()).body).toBe('Claude Code: Signed in');
        // The decoder's nameless default adds nothing; an empty body is the title.
        expect(pushWords(notice({ title: 'Agent', body: 'Look at me' }), CLAUDE, state()).body).toBe('Look at me');
        expect(pushWords(notice({ title: 'Build finished', body: '' }), CLAUDE, state()).body).toBe('Build finished');
    });

    it('names the agent in a finished turn and an error', () => {
        const waiting = notice({ kind: 'agent-waiting', title: '✳ Fix the build', body: 'Agent is waiting for input' });
        expect(pushWords(waiting, CLAUDE, state())).toEqual({ title: 'deploy', body: 'Claude is waiting for input' });
        expect(pushWords(waiting, { agent: null, ask: null }, state()).body).toBe('Agent is waiting for input');

        const error = notice({ kind: 'agent-error', title: 'Agent Error', body: 'API Error: 529 Overloaded' });
        expect(pushWords(error, CLAUDE, state()).body).toBe('Claude stopped with an error: API Error: 529 Overloaded');
        expect(pushWords({ ...error, body: 'Unknown error' }, CLAUDE, state()).body).toBe('Claude stopped with an error');
        expect(pushWords(error, { agent: null, ask: null }, state()).body).toBe('Agent Error: API Error: 529 Overloaded');
    });

    it('falls back to the event’s own title when the workspace is gone', () => {
        expect(pushWords(notice({ workspaceID: W2 }), CLAUDE, state())).toEqual({ title: 'Claude Code', body: 'Claude needs your permission to use Bash' });
    });

    it('fits one push record however long the names and the command', () => {
        const big = state({ name: '🦭'.repeat(300), child: '"\\'.repeat(300) });
        const ask = promptAsk({ agent: 'claude', toolName: 'Bash', toolInput: { command: '"\\🦭'.repeat(5000) } });
        const words = pushWords(notice({ workspaceID: CHILD, dedupeKey: `kelpi-${'p'.repeat(36)}` }), { agent: 'claude', ask }, big);
        const bytes = pushPayload({ v: 1, kind: 'agent-notification', ...words, tag: `kelpi-${PANE}`, host: 'h'.repeat(200), workspaceID: CHILD, paneID: PANE });
        expect(bytes.length).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
        // Nothing had to be cut on the way out: the ask was already bounded.
        expect((JSON.parse(bytes.toString()) as Record<string, string>)['body']).toBe(ask);
    });
});
