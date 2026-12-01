import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { KelpiRuntime } from '../state';
import { agentEventData, agentSignal, recordAgentEvent, resetAgentSignals, signalFor, useAgentSignals } from './agent-signals';
import { fakeHost } from './testing-hosts';

afterEach(() => {
    resetAgentSignals();
});

describe('recordAgentEvent', () => {
    it('keeps the newest event per pane, with the agent’s last reply on a stop', () => {
        expect(recordAgentEvent('origin', { type: 'start', paneID: 'p1' }, 1, 100)).toBe(true);
        recordAgentEvent('origin', { type: 'stop', paneID: 'p1', lastAssistantMessage: 'Found it.', lastAssistantMessageTruncated: true }, 2, 100);
        expect(agentSignal('origin/p1')).toMatchObject({ type: 'stop', at: 2, turn: 100, lastAssistantMessage: 'Found it.', truncated: true });
    });

    it('lets neither Claude’s idle reminder nor a notification that changes no status replace the turn’s Stop', () => {
        recordAgentEvent('origin', { type: 'stop', paneID: 'p1', lastAssistantMessage: 'Done.' }, 1, 100);
        expect(recordAgentEvent('origin', { type: 'notification', paneID: 'p1', notificationType: 'idle_prompt' }, 2, 100)).toBe(false);
        expect(recordAgentEvent('origin', { type: 'notification', paneID: 'p1', notificationType: 'auth_success' }, 3, 100)).toBe(false);
        expect(agentSignal('origin/p1')).toMatchObject({ type: 'stop', lastAssistantMessage: 'Done.' });
    });

    it('takes the idle reminder as the turn’s end when its Stop was lost', () => {
        recordAgentEvent('origin', { type: 'notification', paneID: 'p1', notificationType: 'permission_prompt' }, 1, 100);
        expect(recordAgentEvent('origin', { type: 'notification', paneID: 'p1', notificationType: 'idle_prompt' }, 2, 100)).toBe(true);
        expect(agentSignal('origin/p1')).toMatchObject({ type: 'stop', at: 2, turn: 100, lastAssistantMessage: null });
    });

    it('keeps a permission request only when the provider left it to the prompt, and hands its tool to the notification after it', () => {
        expect(recordAgentEvent('origin', { type: 'permission-request', paneID: 'p1', toolName: 'Bash', behavior: 'allow' }, 1, 100)).toBe(false);
        expect(recordAgentEvent('origin', { type: 'permission-request', paneID: 'p1', toolName: 'Bash', behavior: 'abstain' }, 2, 100)).toBe(true);
        recordAgentEvent('origin', { type: 'notification', paneID: 'p1', notificationType: 'permission_prompt', title: 'Claude Code', body: 'Claude needs your permission to use Bash' }, 3, 100);
        expect(agentSignal('origin/p1')).toMatchObject({ type: 'notification', notificationType: 'permission_prompt', toolName: 'Bash', body: 'Claude needs your permission to use Bash' });
    });

    it('forgets a pane whose session ended, and ignores what it cannot read', () => {
        recordAgentEvent('origin', { type: 'error', paneID: 'p1', message: 'API Error: 529' }, 1, 100);
        expect(recordAgentEvent('origin', { type: 'session-end', paneID: 'p1' }, 2, 100)).toBe(true);
        expect(agentSignal('origin/p1')).toBeUndefined();
        expect(recordAgentEvent('origin', null, 3, null)).toBe(false);
        expect(recordAgentEvent('origin', { type: 'session-start', paneID: 'p1' }, 3, null)).toBe(false);
    });
});

describe('signalFor', () => {
    it('trusts a signal only in the turn it was heard in', () => {
        recordAgentEvent('origin', { type: 'stop', paneID: 'p1', lastAssistantMessage: 'Done.' }, 1, 100);
        expect(signalFor('origin/p1', 100)?.type).toBe('stop');
        // The agent ran again since: that Stop is about an earlier turn.
        expect(signalFor('origin/p1', 200)).toBeUndefined();
    });
});

describe('agentEventData', () => {
    it('finds an agent event in a plugin-event frame and nothing in any other', () => {
        expect(agentEventData({ type: 'plugin-event', event: { name: 'agent.event', data: { type: 'stop' } } })).toEqual({ type: 'stop' });
        expect(agentEventData({ type: 'plugin-event', event: { name: 'services.changed', data: {} } })).toBeUndefined();
        expect(agentEventData({ type: 'delta' })).toBeUndefined();
    });
});

describe('useAgentSignals', () => {
    it('hears every host’s frames, stamps them with the pane’s turn, and starts a host afresh when it says hello again', () => {
        const host = fakeHost('phone:h1', [{ id: 'w1', name: 'site', panes: [{ id: 'p1', status: 'waitingForInput', agentKind: 'claude', agentStartedAt: 42 }] }]);
        const listeners = new Map<string, ((payload: unknown) => void)[]>();
        (host.runtime as { connection: unknown }).connection = {
            on: (event: string, listener: (payload: unknown) => void) => {
                listeners.set(event, [...(listeners.get(event) ?? []), listener]);
                return () => listeners.set(event, (listeners.get(event) ?? []).filter((entry) => entry !== listener));
            }
        };
        const emit = (event: string, payload: unknown): void => {
            for (const listener of listeners.get(event) ?? []) listener(payload);
        };
        const hosts = [{ key: host.key, runtime: host.runtime as KelpiRuntime }];
        const { result, unmount } = renderHook(() => useAgentSignals(hosts));
        const before = result.current;
        act(() => emit('message', { type: 'plugin-event', event: { name: 'agent.event', data: { type: 'stop', paneID: 'p1', lastAssistantMessage: 'All green.' } } }));
        expect(result.current).not.toBe(before);
        expect(signalFor('phone:h1/p1', 42)?.lastAssistantMessage).toBe('All green.');
        act(() => emit('welcome', {}));
        expect(agentSignal('phone:h1/p1')).toBeUndefined();
        unmount();
        expect(listeners.get('message')).toEqual([]);
    });
});
