import { describe, expect, it } from 'vitest';

import type { PaneModel } from '../grid';
import { agentTaskTitle, phonePaneContext, phonePaneLine, phonePaneName } from './naming';

const HOME = '/Users/me';

function pane(fields: Partial<PaneModel>): PaneModel {
    return {
        id: 'p1',
        label: null,
        type: 'shell',
        title: null,
        workingDirectory: `${HOME}/code/api`,
        gitBranch: null,
        status: 'idle',
        filePath: null,
        isEditing: false,
        agentSessionID: null,
        agentKind: null,
        agentStartedAt: null,
        backgroundTaskCount: 0,
        ...fields
    };
}

describe('agentTaskTitle', () => {
    it('takes the spinner and status marks off the title an agent sets', () => {
        expect(agentTaskTitle('✳ Fix the flaky rotation tests', 'claude', null, HOME)).toBe('Fix the flaky rotation tests');
        expect(agentTaskTitle('⠐ Fix the flaky rotation tests', 'claude', null, HOME)).toBe('Fix the flaky rotation tests');
        expect(agentTaskTitle('· Draw the map labels', 'codex', null, HOME)).toBe('Draw the map labels');
    });

    it('is no task when the title is only the agent, a shell or a place', () => {
        expect(agentTaskTitle('✳ Claude Code', 'claude', null, HOME)).toBeNull();
        expect(agentTaskTitle('codex', 'codex', null, HOME)).toBeNull();
        expect(agentTaskTitle('zsh', 'claude', null, HOME)).toBeNull();
        expect(agentTaskTitle('~/code/api', 'claude', `${HOME}/code/api`, HOME)).toBeNull();
        expect(agentTaskTitle('me@studio:~/code/api', 'claude', null, HOME)).toBeNull();
        expect(agentTaskTitle(`${HOME}/code/api`, 'claude', `${HOME}/code/api`, HOME)).toBeNull();
        expect(agentTaskTitle('⠂ ', 'claude', null, HOME)).toBeNull();
    });

    it('never names a task for a pane that is not an agent', () => {
        expect(agentTaskTitle('npm run dev', null, null, HOME)).toBeNull();
    });
});

describe('phonePaneName', () => {
    it('is the label first, then the agent with its task, then the command, then Terminal', () => {
        expect(phonePaneName(pane({ label: 'logs', title: 'tail -f' }), HOME)).toEqual({ name: 'logs', task: null });
        expect(phonePaneName(pane({ agentKind: 'claude', title: '✳ Fix flaky tests' }), HOME)).toEqual({ name: 'Claude', task: 'Fix flaky tests' });
        expect(phonePaneName(pane({ title: 'npm run dev' }), HOME)).toEqual({ name: 'npm run dev', task: null });
        expect(phonePaneName(pane({ title: '~/code/api' }), HOME)).toEqual({ name: 'Terminal', task: null });
        expect(phonePaneName(pane({ title: null }), HOME)).toEqual({ name: 'Terminal', task: null });
    });

    it('puts the task beside the name on one line when there is one', () => {
        expect(phonePaneLine(pane({ agentKind: 'codex', title: '⠐ Plan the migration' }), HOME)).toBe('Codex · Plan the migration');
        expect(phonePaneLine(pane({ agentKind: 'codex', title: 'codex' }), HOME)).toBe('Codex');
    });
});

describe('phonePaneContext', () => {
    it('names the workspace and branch, and the host only when there is more than one', () => {
        expect(phonePaneContext({ workspaceName: 'api: grazing days', branch: 'main', hostName: 'Studio', hostCount: 1 })).toBe('api: grazing days · main');
        expect(phonePaneContext({ workspaceName: 'api: grazing days', branch: 'main', hostName: 'Studio', hostCount: 2 })).toBe('api: grazing days · main · Studio');
        expect(phonePaneContext({ workspaceName: 'notes', branch: null, hostName: 'Air', hostCount: 3 })).toBe('notes · Air');
    });
});
