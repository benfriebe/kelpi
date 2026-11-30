import { describe, expect, it } from 'vitest';

import { readHost } from '../fleet';
import { fakeHost } from '../testing-hosts';
import { clockWords, kindWord, mirrorKind, sinceWords, workspaceDetail, workspaceLastActive } from './describe';

describe('describe', () => {
    it('says a workspace in words: branch, size, agents', () => {
        const host = fakeHost('origin', [{ id: 'w1', name: 'api', panes: [{ id: 'p1', gitBranch: 'main', agentKind: 'claude' }, { id: 'p2', agentKind: 'codex' }] }]);
        const workspace = readHost(host).workspaces[0];
        if (workspace === undefined) throw new Error('no workspace');
        expect(workspaceDetail(workspace)).toBe('main · 2 panes · Claude, Codex');
    });

    it('reads an offline mirror as waiting or working, and never a muted workspace’s wait', () => {
        const host = fakeHost('origin', [
            { id: 'w1', name: 'a', panes: [{ id: 'p1', status: 'waitingForInput' }] },
            { id: 'w2', name: 'b', muted: true, panes: [{ id: 'p2', status: 'waitingForInput' }] },
            { id: 'w3', name: 'c', muted: true, panes: [{ id: 'p3', status: 'running' }] }
        ]);
        expect(readHost(host).workspaces.map(mirrorKind)).toEqual(['question', 'idle', 'working']);
    });

    it('takes the busiest pane’s last activity, in ms', () => {
        const host = fakeHost('origin', [{ id: 'w1', name: 'a', panes: [{ id: 'p1', lastActivityAt: 10 }, { id: 'p2', lastActivityAt: 30 }] }]);
        const workspace = readHost(host).workspaces[0];
        if (workspace === undefined) throw new Error('no workspace');
        expect(workspaceLastActive(workspace)).toBe(30_000);
    });

    it('says how long ago and what time in a phone’s words', () => {
        const now = new Date(2026, 10, 30, 14, 2).getTime();
        expect(sinceWords(now - 30_000, now)).toBe('now');
        expect(sinceWords(now - 4 * 60_000, now)).toBe('4m');
        expect(sinceWords(now - 3 * 3_600_000, now)).toBe('3h');
        expect(sinceWords(now - 30 * 3_600_000, now)).toBe('yesterday');
        expect(sinceWords(now - 3 * 86_400_000, now)).toBe('3d');
        expect(sinceWords(new Date(2026, 10, 12).getTime(), now)).toBe('12 Nov');
        expect(clockWords(new Date(2026, 10, 30, 9, 5).getTime(), now)).toBe('09:05');
        expect(clockWords(new Date(2026, 10, 29, 23, 40).getTime(), now)).toBe('29 Nov 23:40');
        expect(kindWord('finished')).toBe('your turn');
        expect(kindWord('permission')).toBe('needs you');
    });
});
