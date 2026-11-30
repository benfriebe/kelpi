import { describe, expect, it } from 'vitest';

import { phoneAttention, type PhoneAttentionSources } from '../attention';
import { readHost } from '../fleet';
import { fakeHost } from '../testing-hosts';
import { prunedSeen, readSeen } from './seen';

const FINISHED: PhoneAttentionSources = { signal: () => ({ type: 'stop', at: 1, turn: 7, notificationType: null, title: null, body: null, message: null, lastAssistantMessage: 'Done.', truncated: false, toolName: null }) };

describe('prunedSeen', () => {
    it('keeps a mark while its pane is still the finished turn it was marked in', () => {
        const host = fakeHost('origin', [{ id: 'w1', name: 'api', panes: [{ id: 'p1', status: 'waitingForInput', agentKind: 'claude', agentStartedAt: 7 }] }]);
        const attention = phoneAttention([readHost(host)], FINISHED);
        expect(prunedSeen({ 'origin/p1': '7' }, attention, new Set(['origin']))).toEqual({ 'origin/p1': '7' });
        // The agent ran again: a new turn, so its finish is news.
        expect(prunedSeen({ 'origin/p1': '3' }, attention, new Set(['origin']))).toEqual({});
    });

    it('drops a mark when the pane stopped being finished, and keeps one it cannot judge', () => {
        const host = fakeHost('origin', [{ id: 'w1', name: 'api', panes: [{ id: 'p1', status: 'running', agentKind: 'claude', agentStartedAt: 7 }] }]);
        const attention = phoneAttention([readHost(host)], FINISHED);
        expect(prunedSeen({ 'origin/p1': '7' }, attention, new Set(['origin']))).toEqual({});
        // A host out of reach says nothing about its panes now.
        expect(prunedSeen({ 'phone:h1/p9': '7' }, attention, new Set(['origin']))).toEqual({ 'phone:h1/p9': '7' });
        // A wait still being read may yet be the same finished turn.
        const reading = fakeHost('origin', [{ id: 'w1', name: 'api', panes: [{ id: 'p1', status: 'waitingForInput', agentKind: 'claude', agentStartedAt: 7 }] }]);
        expect(prunedSeen({ 'origin/p1': '7' }, phoneAttention([readHost(reading)], {}), new Set(['origin']))).toEqual({ 'origin/p1': '7' });
    });
});

describe('readSeen', () => {
    it('reads what it wrote and shrugs off anything else', () => {
        const storage = (raw: string | null) => ({ getItem: () => raw, setItem: () => undefined, removeItem: () => undefined });
        expect(readSeen(storage('{"origin/p1":"7","bad":3}'))).toEqual({ 'origin/p1': '7' });
        expect(readSeen(storage('not json'))).toEqual({});
        expect(readSeen(storage(null))).toEqual({});
        expect(readSeen(null)).toEqual({});
    });
});
