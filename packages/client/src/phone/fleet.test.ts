import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fleetDigest, offlineSinceAfter, readHost, usePhoneFleet } from './fleet';
import { fakeHost } from './testing-hosts';

describe('usePhoneFleet', () => {
    it('keeps one value while nothing it carries changes, and a new one when something does', () => {
        const origin = fakeHost('origin', [{ id: 'w1', name: 'kelpi', panes: [{ id: 'p1', title: 'zsh' }] }]);
        const hosts = [origin];
        const { result } = renderHook(() => usePhoneFleet(hosts));
        const first = result.current;
        expect(first[0]?.workspaces[0]?.name).toBe('kelpi');

        // A title animating is not something the fleet draws: same value, no re-render upstream.
        act(() => origin.setWorkspaces([{ id: 'w1', name: 'kelpi', panes: [{ id: 'p1', title: '✳ thinking' }] }]));
        expect(result.current).toBe(first);

        // A pane starting to wait is.
        act(() => origin.setWorkspaces([{ id: 'w1', name: 'kelpi', panes: [{ id: 'p1', status: 'waitingForInput' }] }]));
        expect(result.current).not.toBe(first);
        expect(result.current[0]?.workspaces[0]?.panes[0]?.status).toBe('waitingForInput');

        // …and so is the host's connection.
        const before = result.current;
        act(() => origin.runtime.store.getState().setConnectionStatus('reconnecting'));
        expect(result.current).not.toBe(before);
        expect(result.current[0]?.connection).toBe('reconnecting');
    });

    it('notes when a connected host dropped, and keeps that moment until it answers again', () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        try {
            const origin = fakeHost('origin', [{ id: 'w1', name: 'kelpi', panes: [{ id: 'p1' }] }]);
            const hosts = [origin];
            const { result } = renderHook(() => usePhoneFleet(hosts));
            expect(result.current[0]?.offlineSince).toBeNull();
            vi.setSystemTime(5_000);
            act(() => origin.runtime.store.getState().setConnectionStatus('reconnecting'));
            expect(result.current[0]?.offlineSince).toBe(5_000);
            // Still the same outage while it dials again.
            vi.setSystemTime(9_000);
            act(() => origin.runtime.store.getState().setConnectionStatus('connecting'));
            expect(result.current[0]?.offlineSince).toBe(5_000);
            // The last mirror stays: the rows are as of the drop.
            expect(result.current[0]?.workspaces[0]?.name).toBe('kelpi');
            act(() => origin.runtime.store.getState().setConnectionStatus('connected'));
            expect(result.current[0]?.offlineSince).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps a host’s "offline since" when the host list changes around it', () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        try {
            const origin = fakeHost('origin', [{ id: 'w1', name: 'kelpi', panes: [{ id: 'p1' }] }]);
            const air = fakeHost('phone:air', [{ id: 'w2', name: 'site', panes: [{ id: 'p2' }] }]);
            const { result, rerender } = renderHook((hosts: readonly (typeof origin)[]) => usePhoneFleet(hosts), { initialProps: [origin, air] });
            vi.setSystemTime(5_000);
            act(() => air.runtime.store.getState().setConnectionStatus('reconnecting'));
            expect(result.current[1]?.offlineSince).toBe(5_000);
            // Another host is added: a new list, the same outage.
            const mini = fakeHost('phone:mini', []);
            vi.setSystemTime(9_000);
            rerender([origin, air, mini]);
            expect(result.current[1]?.offlineSince).toBe(5_000);
        } finally {
            vi.useRealTimers();
        }
    });

    it('has no "offline since" for a host this page never reached', () => {
        const never = fakeHost('phone:h1', [], false);
        expect(offlineSinceAfter(undefined, 'reconnecting', 10)).toBeNull();
        expect(offlineSinceAfter(readHost(never), 'closed', 10)).toBeNull();
    });

    it('digests an agent’s task but not the spinner frames in its title', () => {
        const host = fakeHost('origin', [{ id: 'w1', name: 'kelpi', panes: [{ id: 'p1', agentKind: 'claude', title: '⠂ Fix the tests' }] }]);
        const digest = fleetDigest(host.runtime.store.getState().daemon.state.workspaces);
        host.setWorkspaces([{ id: 'w1', name: 'kelpi', panes: [{ id: 'p1', agentKind: 'claude', title: '⠐ Fix the tests' }] }]);
        expect(fleetDigest(host.runtime.store.getState().daemon.state.workspaces)).toBe(digest);
        host.setWorkspaces([{ id: 'w1', name: 'kelpi', panes: [{ id: 'p1', agentKind: 'claude', title: '⠐ Ship the fix' }] }]);
        expect(fleetDigest(host.runtime.store.getState().daemon.state.workspaces)).not.toBe(digest);
    });

    it('digests what the cross-host surfaces read and nothing else', () => {
        const host = fakeHost('origin', [{ id: 'w1', name: 'kelpi', panes: [{ id: 'p1', title: 'a' }] }]);
        const digest = fleetDigest(host.runtime.store.getState().daemon.state.workspaces);
        host.setWorkspaces([{ id: 'w1', name: 'kelpi', panes: [{ id: 'p1', title: 'b' }] }]);
        expect(fleetDigest(host.runtime.store.getState().daemon.state.workspaces)).toBe(digest);
        host.setWorkspaces([{ id: 'w1', name: 'renamed', panes: [{ id: 'p1', title: 'b' }] }]);
        expect(fleetDigest(host.runtime.store.getState().daemon.state.workspaces)).not.toBe(digest);
    });
});
