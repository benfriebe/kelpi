import { afterEach, describe, expect, it } from 'vitest';

import type { PhoneAgentSignal } from './agent-signals';
import { attentionDigest, classifyWait, isApprovalMenu, noteWaiting, phoneAttention, resetWaitingClock, waitedFor, workspaceKey, type PhoneAttentionSources } from './attention';
import { readHost } from './fleet';
import type { PhonePromptEntry } from './prompt-capture';
import type { PhonePromptChoice } from './prompts';
import { fakeHost } from './testing-hosts';

afterEach(() => {
    resetWaitingClock();
});

const NONE: PhoneAttentionSources = {};

function signal(fields: Partial<PhoneAgentSignal> & Pick<PhoneAgentSignal, 'type'>): PhoneAgentSignal {
    return { at: 1, turn: null, notificationType: null, title: null, body: null, message: null, lastAssistantMessage: null, truncated: false, toolName: null, ...fields };
}

function menu(...labels: string[]): PhonePromptChoice[] {
    return labels.map((label, index) => ({ label, hint: String(index + 1), keys: String(index + 1), submit: false }));
}

const YES_NO: PhonePromptChoice[] = [
    { label: 'Yes', hint: 'y', keys: 'y', submit: true },
    { label: 'No', hint: 'n', keys: 'n', submit: true }
];

function read(choices: readonly PhonePromptChoice[], question = 'Do you want to proceed?'): PhonePromptEntry {
    return { state: 'ready', prompt: { question, choices }, revision: 4, sending: false, notice: null };
}

const READING: PhonePromptEntry = { state: 'reading', prompt: null, revision: null, sending: false, notice: null };
const FAILED: PhonePromptEntry = { state: 'failed', prompt: null, revision: null, sending: false, notice: 'No answer from the host. Open the pane to check.' };

describe('phoneAttention', () => {
    it('lists waiting panes on every host, counted per host and per workspace', () => {
        const origin = fakeHost('origin', [{ id: 'w1', name: 'kelpi', panes: [{ id: 'p1', status: 'waitingForInput', agentKind: 'claude' }, { id: 'p2', status: 'running' }] }]);
        const studio = fakeHost('phone:h1', [{ id: 'w2', name: 'site', panes: [{ id: 'p3', status: 'waitingForInput', agentKind: 'codex' }] }]);
        const attention = phoneAttention([readHost(origin), readHost(studio)], NONE);
        expect(attention.waiting.map((item) => [item.key, item.paneTitle, item.workspaceName])).toEqual([
            ['origin/p1', 'Claude', 'kelpi'],
            ['phone:h1/p3', 'Codex', 'site']
        ]);
        expect(attention.running.map((item) => item.key)).toEqual(['origin/p2']);
        expect(attention.waitingByHost.get('origin')).toBe(1);
        expect(attention.waitingByWorkspace.get(workspaceKey('phone:h1', 'w2'))).toBe(1);
    });

    it('raises nothing for a muted workspace, but still lists its running panes', () => {
        const host = fakeHost('origin', [{ id: 'w1', name: 'dotfiles', muted: true, panes: [{ id: 'p1', status: 'waitingForInput' }, { id: 'p2', status: 'running' }] }]);
        const attention = phoneAttention([readHost(host)], NONE);
        expect(attention.waiting).toEqual([]);
        expect(attention.waitingByHost.size).toBe(0);
        expect(attention.running.map((item) => item.paneID)).toEqual(['p2']);
    });

    it('counts nothing on a host that is not connected: its mirror is the last thing it said', () => {
        const host = fakeHost('phone:h1', [{ id: 'w1', name: 'site', panes: [{ id: 'p1', status: 'waitingForInput' }] }], false);
        const attention = phoneAttention([readHost(host)], NONE);
        expect(attention.waiting).toEqual([]);
        expect(attention.kindByWorkspace.size).toBe(0);
    });

    it('sorts Needs you and Finished by how long they have waited, holds back a wait still being read, and names each workspace’s busiest kind', () => {
        const host = fakeHost('origin', [
            { id: 'w1', name: 'api', panes: [{ id: 'p1', status: 'waitingForInput', agentKind: 'claude' }, { id: 'p2', status: 'running', agentKind: 'claude' }] },
            { id: 'w2', name: 'web', panes: [{ id: 'p3', status: 'waitingForInput', agentKind: 'claude' }] },
            { id: 'w3', name: 'ops', panes: [{ id: 'p4', status: 'waitingForInput', agentKind: 'codex' }] },
            { id: 'w4', name: 'docs', panes: [{ id: 'p5', status: 'waitingForInput', agentKind: 'claude' }] }
        ]);
        const prompts: Record<string, PhonePromptEntry> = {
            'origin/p1': read(menu('Yes', 'Yes, and don’t ask again', 'No')),
            'origin/p3': read(YES_NO, 'Overwrite? [y/N]'),
            'origin/p4': READING
        };
        const sources: PhoneAttentionSources = {
            prompt: (key) => prompts[key],
            signal: (key) => (key === 'origin/p5' ? signal({ type: 'stop', lastAssistantMessage: 'Done.' }) : undefined)
        };
        // p3 has waited longest, then p1; p5 finished.
        noteWaiting(phoneAttention([readHost(host)], sources).waiting.filter((item) => item.paneID === 'p3'), 0);
        noteWaiting(phoneAttention([readHost(host)], sources).waiting.filter((item) => item.paneID === 'p3' || item.paneID === 'p1'), 1_000);
        const attention = phoneAttention([readHost(host)], sources);
        expect(attention.needsYou.map((item) => [item.paneID, item.kind])).toEqual([
            ['p3', 'question'],
            ['p1', 'permission']
        ]);
        expect(attention.finished.map((item) => item.paneID)).toEqual(['p5']);
        expect(attention.pending.map((item) => item.paneID)).toEqual(['p4']);
        expect(attention.kindByWorkspace.get(workspaceKey('origin', 'w1'))).toBe('permission');
        expect(attention.kindByWorkspace.get(workspaceKey('origin', 'w4'))).toBe('finished');
        expect(attention.running[0]?.kind).toBe('working');
    });

    it('puts a wait that took longer to read below the cards already shown, whatever it waited', () => {
        const host = fakeHost('origin', [
            { id: 'w1', name: 'api', panes: [{ id: 'p1', status: 'waitingForInput', agentKind: 'claude' }] },
            { id: 'w2', name: 'web', panes: [{ id: 'p2', status: 'waitingForInput', agentKind: 'claude' }] }
        ]);
        const prompts: Record<string, PhonePromptEntry> = { 'origin/p2': read(YES_NO, 'Go? [y/N]') };
        const sources: PhoneAttentionSources = { prompt: (key) => prompts[key] };
        // p1 has waited longest, but its screen is still being read.
        noteWaiting(phoneAttention([readHost(host)], sources, 0).waiting.filter((item) => item.paneID === 'p1'), 0);
        expect(phoneAttention([readHost(host)], sources, 10).needsYou.map((item) => item.paneID)).toEqual(['p2']);
        prompts['origin/p1'] = read(YES_NO, 'Overwrite? [y/N]');
        expect(phoneAttention([readHost(host)], sources, 20).needsYou.map((item) => item.paneID)).toEqual(['p2', 'p1']);
    });

    it('carries the agent’s task, the branch and the run start on every item', () => {
        const host = fakeHost('origin', [{ id: 'w1', name: 'web', panes: [{ id: 'p1', status: 'running', agentKind: 'claude', title: '⠐ Draw the map labels', gitBranch: 'feat/labels', agentStartedAt: 5 }] }]);
        const item = phoneAttention([readHost(host)], NONE).running[0];
        expect(item).toMatchObject({ paneTitle: 'Claude', taskTitle: 'Draw the map labels', branch: 'feat/labels', agentStartedAt: 5 });
    });

    it('digests to the same string while nothing a reader draws has changed', () => {
        const host = fakeHost('origin', [{ id: 'w1', name: 'web', panes: [{ id: 'p1', status: 'waitingForInput', agentKind: 'claude' }] }]);
        const before = attentionDigest(phoneAttention([readHost(host)], { prompt: () => READING }));
        expect(attentionDigest(phoneAttention([readHost(host)], { prompt: () => READING }))).toBe(before);
        expect(attentionDigest(phoneAttention([readHost(host)], { prompt: () => read([], 'Done. Anything else?') }))).not.toBe(before);
    });
});

describe('classifyWait', () => {
    it('reads a live prompt on the screen first: a [y/N] is a question, an approval menu a permission, any other menu a question', () => {
        expect(classifyWait('codex', undefined, read(YES_NO))).toEqual({ kind: 'question', resolved: true });
        expect(classifyWait('claude', undefined, read(menu('Yes', 'Yes, and don’t ask again for npm test', 'No, and tell Claude what to do differently')))).toEqual({ kind: 'permission', resolved: true });
        expect(classifyWait('claude', undefined, read(menu('Use Postgres', 'Use SQLite', 'Type something')))).toEqual({ kind: 'question', resolved: true });
        // A menu the event says is a permission prompt is one, whatever its words.
        expect(classifyWait('claude', signal({ type: 'notification', notificationType: 'permission_prompt' }), read(menu('Proceed', 'Skip')))).toEqual({ kind: 'permission', resolved: true });
    });

    it('takes the kind from the agent’s event when the screen has no answers to read', () => {
        expect(classifyWait('claude', signal({ type: 'error', message: 'API Error: 529 Overloaded' }), read([]))).toEqual({ kind: 'error', resolved: true });
        expect(classifyWait('claude', signal({ type: 'notification', notificationType: 'permission_prompt' }), undefined)).toEqual({ kind: 'permission', resolved: true });
        expect(classifyWait('claude', signal({ type: 'permission-request', toolName: 'Bash' }), READING)).toEqual({ kind: 'permission', resolved: true });
        expect(classifyWait('claude', signal({ type: 'notification', notificationType: 'elicitation_dialog' }), undefined)).toEqual({ kind: 'question', resolved: true });
        expect(classifyWait('claude', signal({ type: 'stop', lastAssistantMessage: 'Done.' }), undefined)).toEqual({ kind: 'finished', resolved: true });
    });

    it('calls an agent whose screen asks nothing finished, and a shell or a typeless notification a question', () => {
        expect(classifyWait('claude', undefined, read([], 'Done. Anything else?'))).toEqual({ kind: 'finished', resolved: true });
        expect(classifyWait(null, undefined, read([], 'Press any key'))).toEqual({ kind: 'question', resolved: true });
        expect(classifyWait('codex', signal({ type: 'notification' }), read([], 'Allow?'))).toEqual({ kind: 'question', resolved: true });
    });

    it('holds a wait back while its screen is still being read, and fails safe to a question when it cannot be', () => {
        expect(classifyWait('claude', undefined, undefined)).toEqual({ kind: 'question', resolved: false });
        expect(classifyWait('claude', undefined, READING)).toEqual({ kind: 'question', resolved: false });
        expect(classifyWait('claude', undefined, FAILED)).toEqual({ kind: 'question', resolved: true });
        // A send that got no answer: the permission stays one, with Open only.
        expect(classifyWait('claude', signal({ type: 'notification', notificationType: 'permission_prompt' }), FAILED)).toEqual({ kind: 'permission', resolved: true });
    });

    it('lets the turn’s Stop end it, over a menu the screen was read with earlier in the wait', () => {
        expect(classifyWait('claude', signal({ type: 'stop' }), read(menu('Yes', 'No')))).toEqual({ kind: 'finished', resolved: true });
    });

    it('keeps the last reading while the prompt is read again after a refused answer', () => {
        const rereading: PhonePromptEntry = { state: 'reading', prompt: { question: 'Proceed?', choices: menu('Yes', 'No') }, revision: 4, sending: false, notice: 'The prompt changed. Check it again.' };
        expect(classifyWait('claude', undefined, rereading)).toEqual({ kind: 'permission', resolved: true });
    });
});

describe('isApprovalMenu', () => {
    it('is a menu that opens on a yes and ends on a no', () => {
        expect(isApprovalMenu(menu('Yes', 'No'))).toBe(true);
        expect(isApprovalMenu(menu('Yes, proceed (y)', 'Yes, and don’t ask again for this command (a)', 'No, and tell Codex what to do differently (esc)'))).toBe(true);
        expect(isApprovalMenu(menu('Option A', 'Option B'))).toBe(false);
        expect(isApprovalMenu(YES_NO)).toBe(false);
        expect(isApprovalMenu(menu('Yes'))).toBe(false);
    });
});

describe('the waiting clock', () => {
    it('counts from the moment the page first saw a pane waiting, and forgets panes that stopped', () => {
        const host = fakeHost('origin', [{ id: 'w1', name: 'kelpi', panes: [{ id: 'p1', status: 'waitingForInput' }] }]);
        const { waiting } = phoneAttention([readHost(host)], NONE);
        noteWaiting(waiting, 0);
        expect(waitedFor('origin/p1', 30_000)).toBe('now');
        expect(waitedFor('origin/p1', 4 * 60_000)).toBe('4m');
        expect(waitedFor('origin/p1', 3 * 3_600_000)).toBe('3h');
        expect(waitedFor('origin/p1', 2 * 86_400_000)).toBe('2d');
        // A later sighting does not restart the clock.
        noteWaiting(waiting, 60 * 60_000);
        expect(waitedFor('origin/p1', 61 * 60_000)).toBe('1h');
        // Stopped waiting: forgotten, so its next wait starts again.
        noteWaiting([], 70 * 60_000);
        expect(waitedFor('origin/p1', 71 * 60_000)).toBe('now');
    });
});
