import { describe, expect, it } from 'vitest';

import type { PhoneAgentSignal } from '../agent-signals';
import { parsePrompt } from '../prompts';
import { permissionAsk } from './permission';

const CLAUDE_BASH = [
    '╭──────────────────────────────────────────────────────────╮',
    '│ Bash command                                             │',
    '│                                                          │',
    '│   node --test test/grazing.test.js                       │',
    '│   Run the grazing maths tests                            │',
    '│                                                          │',
    '│ Do you want to proceed?                                  │',
    '│ ❯ 1. Yes                                                 │',
    "│   2. Yes, and don't ask again for node --test commands   │",
    '│   3. No, and tell Claude what to do differently (esc)    │',
    '╰──────────────────────────────────────────────────────────╯'
].join('\n');

const CLAUDE_EDIT = ['Edit file', '  src/grazing.js', '  - const days = x;', '  + const days = Math.floor(x);', 'Do you want to make this edit to grazing.js?', '❯ 1. Yes', '  2. Yes, allow all edits during this session (shift+tab)', '  3. No, and tell Claude what to do differently (esc)'].join('\n');

const PLAN = ['Would you like to proceed?', '❯ 1. Yes, and auto-accept edits', '  2. Yes, and manually approve edits', '  3. No, keep planning'].join('\n');

const CODEX = ['Would you like to run the following command?', '$ terraform apply -auto-approve', '› 1. Yes, proceed (y)', "  2. Yes, and don't ask again for this command (a)", '  3. No, and tell Codex what to do differently (esc)'].join('\n');

function signal(fields: Partial<PhoneAgentSignal>): PhoneAgentSignal {
    return { type: 'notification', at: 1, turn: null, notificationType: 'permission_prompt', title: null, body: null, message: null, lastAssistantMessage: null, truncated: false, toolName: null, ...fields };
}

describe('permissionAsk', () => {
    it('takes Claude’s Bash prompt apart: what it wants, the command, its reason, Yes, "No, tell Claude…" and the always-allow link', () => {
        const ask = permissionAsk('claude', signal({ body: 'Claude needs your permission to use Bash' }), parsePrompt(CLAUDE_BASH));
        expect(ask).toMatchObject({
            wants: 'Claude wants to run a command',
            detail: 'node --test test/grazing.test.js',
            reason: 'Run the grazing maths tests',
            noLabel: 'No, tell Claude…',
            noTellsAgent: true,
            more: 'Always allow node --test…'
        });
        expect(ask.yes?.label).toBe('Yes');
        expect(ask.yes?.keys).toBe('1');
        expect(ask.no?.keys).toBe('3');
    });

    it('names the tool from the box when the phone did not hear the event, and keeps an edit’s diff whole', () => {
        const ask = permissionAsk('claude', null, parsePrompt(CLAUDE_EDIT));
        expect(ask.wants).toBe('Claude wants to edit a file');
        expect(ask.detail).toBe('src/grazing.js\n- const days = x;\n+ const days = Math.floor(x);');
        expect(ask.reason).toBe('Do you want to make this edit to grazing.js?');
        expect(ask.more).toBe('Allow all edits during this session (shift+tab)…'.replace(' (shift+tab)', ''));
    });

    it('never puts a persistent grant on the card: a menu that opens on one gets no Yes there', () => {
        const ask = permissionAsk('claude', null, parsePrompt(PLAN));
        expect(ask.yes).toBeNull();
        expect(ask.no?.label).toBe('No, keep planning');
        expect(ask.noTellsAgent).toBe(false);
        expect(ask.more).toBe('Auto-accept edits…');
    });

    it('reads Codex’s approval: its tool from the event, its command, and a lettered menu', () => {
        const ask = permissionAsk('codex', signal({ notificationType: null, toolName: 'shell' }), parsePrompt(CODEX));
        expect(ask.wants).toBe('Codex wants to run a command');
        expect(ask.detail).toBe('$ terraform apply -auto-approve');
        expect(ask.yes?.label).toBe('Yes, proceed');
        expect(ask.noLabel).toBe('No, tell Codex…');
        expect(ask.more).toBe('Always allow this command…');
    });

    it('says only that it needs permission while the prompt has not been read', () => {
        const ask = permissionAsk('claude', null, null);
        expect(ask).toMatchObject({ wants: 'Claude needs your permission', detail: null, reason: null, yes: null, no: null, more: null });
        expect(permissionAsk('claude', signal({ toolName: 'mcp__github__create_issue' }), null).wants).toBe('Claude wants to use create_issue (github)');
        expect(permissionAsk('claude', signal({ toolName: 'WebFetch' }), null).wants).toBe('Claude wants to fetch a web page');
    });
});
