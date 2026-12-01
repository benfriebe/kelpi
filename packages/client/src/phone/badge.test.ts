import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PushStateStore } from '../pwa/push-state';
import type { PhoneAgentSignal } from './agent-signals';
import { phoneAttention, type PhoneAttentionSources } from './attention';
import { appBadgeSupported, applyAppBadge, mergeBadgeKeys, usePhoneAppBadge, type AppBadgeNavigator } from './badge';
import { readHost, type PhoneHostReading } from './fleet';
import { fakeHost } from './testing-hosts';

/** A navigator with the Badging API, recording what the icon was told. */
function fakeNavigator(): AppBadgeNavigator & { readonly calls: string[] } {
    const calls: string[] = [];
    return {
        calls,
        setAppBadge: vi.fn((count?: number) => {
            calls.push(`set:${String(count)}`);
            return Promise.resolve();
        }),
        clearAppBadge: vi.fn(() => {
            calls.push('clear');
            return Promise.resolve();
        })
    };
}

function fakeDocument(): { visibilityState: string; addEventListener: (type: 'visibilitychange', fn: () => void) => void; removeEventListener: (type: 'visibilitychange', fn: () => void) => void; show(): void; hide(): void } {
    const listeners = new Set<() => void>();
    const doc = {
        visibilityState: 'visible',
        addEventListener: (_type: 'visibilitychange', fn: () => void) => listeners.add(fn),
        removeEventListener: (_type: 'visibilitychange', fn: () => void) => listeners.delete(fn),
        show() {
            doc.visibilityState = 'visible';
            for (const fn of [...listeners]) fn();
        },
        hide() {
            doc.visibilityState = 'hidden';
            for (const fn of [...listeners]) fn();
        }
    };
    return doc;
}

function memoryStore(initial: readonly string[] | null = null): PushStateStore & { readonly map: Map<string, string> } {
    const map = new Map<string, string>();
    if (initial !== null) map.set('/__kelpi/badge', JSON.stringify({ keys: initial }));
    return {
        map,
        read: (path) => Promise.resolve(map.get(path) ?? null),
        write: (path, body) => {
            map.set(path, body);
            return Promise.resolve();
        }
    };
}

function storedKeys(store: { readonly map: Map<string, string> }): readonly string[] {
    return (JSON.parse(store.map.get('/__kelpi/badge') ?? '{"keys":[]}') as { keys: string[] }).keys;
}

const waiting = (id: string) => ({ id, status: 'waitingForInput' as const, agentKind: 'claude' as const });

/** Every wait here is Claude asking for a permission: Needs you, which is what the badge counts. */
const PERMISSION: PhoneAgentSignal = {
    type: 'permission-request',
    at: 0,
    turn: null,
    notificationType: null,
    title: null,
    body: null,
    message: null,
    lastAssistantMessage: null,
    truncated: false,
    toolName: 'Bash'
};
const asking: PhoneAttentionSources = { signal: () => PERMISSION, prompt: () => undefined };
/** …and a finished turn, which it does not. */
const STOP: PhoneAgentSignal = { ...PERMISSION, type: 'stop', toolName: null, lastAssistantMessage: 'Done.' };

afterEach(() => {
    vi.restoreAllMocks();
});

describe('applyAppBadge', () => {
    it('shows the count, and clears the badge at zero', async () => {
        const nav = fakeNavigator();
        await applyAppBadge(nav, 3);
        await applyAppBadge(nav, 0);
        expect(nav.calls).toEqual(['set:3', 'clear']);
    });

    it('does nothing at all where there is no Badging API (Android, a desktop tab)', async () => {
        expect(appBadgeSupported({})).toBe(false);
        expect(appBadgeSupported(null)).toBe(false);
        await expect(applyAppBadge({}, 2)).resolves.toBeUndefined();
        await expect(applyAppBadge(null, 2)).resolves.toBeUndefined();
    });

    it('swallows a refusal (an app not installed, a badge not allowed yet)', async () => {
        const nav: AppBadgeNavigator = { setAppBadge: () => Promise.reject(new Error('NotAllowedError')) };
        await expect(applyAppBadge(nav, 1)).resolves.toBeUndefined();
    });

    it('clears with a zero where there is no clearAppBadge', async () => {
        const nav = fakeNavigator();
        await applyAppBadge({ setAppBadge: nav.setAppBadge }, 0);
        expect(nav.calls).toEqual(['set:0']);
    });
});

describe('mergeBadgeKeys', () => {
    const hosts = [
        { key: 'origin', live: true },
        { key: 'phone:2', live: false }
    ];

    it('takes a live host’s panes as they are now, and keeps what was counted for a host it cannot read', () => {
        expect(mergeBadgeKeys(['origin/old', 'phone:2/p9'], hosts, ['origin/p1', 'origin/p2'], true)).toEqual(['phone:2/p9', 'origin/p1', 'origin/p2']);
    });

    it('drops a host that is no longer on the phone, once the list is complete', () => {
        expect(mergeBadgeKeys(['gone/p1', 'origin/p1'], hosts, ['origin/p1'], true)).toEqual(['origin/p1']);
        // Before the origin answers, a configured peer is simply not listed yet.
        expect(mergeBadgeKeys(['configured:mini/p1'], [{ key: 'origin', live: false }], [], false)).toEqual(['configured:mini/p1']);
    });

    it('never counts a pane twice', () => {
        expect(mergeBadgeKeys(['phone:2/p9', 'phone:2/p9'], hosts, ['origin/p1', 'origin/p1'], true)).toEqual(['phone:2/p9', 'origin/p1']);
    });
});

describe('usePhoneAppBadge', () => {
    function setup(options: { readonly record?: readonly string[] | null; readonly second?: boolean } = {}) {
        const origin = fakeHost('origin', [{ id: 'w1', name: 'api', panes: [waiting('p1'), { id: 'p2' }] }]);
        const other = fakeHost('phone:2', [{ id: 'w9', name: 'web', panes: [waiting('p9')] }], options.second === true);
        const nav = fakeNavigator();
        const doc = fakeDocument();
        const store = memoryStore(options.record ?? null);
        const read = (): readonly PhoneHostReading[] => [readHost(origin), readHost(other)];
        const hook = renderHook(
            ({ fleet }: { fleet: readonly PhoneHostReading[] }) => usePhoneAppBadge(fleet, phoneAttention(fleet, asking), { nav, doc, store }),
            { initialProps: { fleet: read() } }
        );
        const refresh = (): void => hook.rerender({ fleet: read() });
        return { origin, other, nav, doc, store, refresh };
    }

    it('sets the icon to the Inbox’s count, and writes down which panes it counted', async () => {
        const { nav, store } = setup();
        await waitFor(() => expect(nav.calls).toEqual(['set:1']));
        expect(storedKeys(store)).toEqual(['origin/p1']);
    });

    it('follows every change while the page is on screen, and clears at zero', async () => {
        const t = setup();
        await waitFor(() => expect(t.nav.calls).toEqual(['set:1']));
        act(() => t.origin.setWorkspaces([{ id: 'w1', name: 'api', panes: [waiting('p1'), waiting('p2')] }]));
        t.refresh();
        await waitFor(() => expect(t.nav.calls).toEqual(['set:1', 'set:2']));
        act(() => t.origin.setWorkspaces([{ id: 'w1', name: 'api', panes: [{ id: 'p1' }, { id: 'p2' }] }]));
        t.refresh();
        await waitFor(() => expect(t.nav.calls).toEqual(['set:1', 'set:2', 'clear']));
        expect(storedKeys(t.store)).toEqual([]);
        // An unchanged count costs nothing.
        t.refresh();
        expect(t.nav.calls).toHaveLength(3);
    });

    it('leaves the icon to the worker while the page is out of sight, and takes it back when it returns', async () => {
        const t = setup();
        await waitFor(() => expect(t.nav.calls).toEqual(['set:1']));
        act(() => t.doc.hide());
        // While hidden, a host's change is not the page's to show...
        act(() => t.origin.setWorkspaces([{ id: 'w1', name: 'api', panes: [waiting('p1'), waiting('p2')] }]));
        t.refresh();
        // ...and the worker counts a push from a host the page cannot read.
        t.store.map.set('/__kelpi/badge', JSON.stringify({ keys: ['origin/p1', 'phone:2/p9'] }));
        expect(t.nav.calls).toEqual(['set:1']);
        // Back on screen: the record is read again, the origin's part replaced by what it says now,
        // and the unreachable host's part kept.
        act(() => t.doc.show());
        await waitFor(() => expect(t.nav.calls).toEqual(['set:1', 'set:3']));
        expect(storedKeys(t.store)).toEqual(['phone:2/p9', 'origin/p1', 'origin/p2']);
    });

    it('starts from the worker’s record, so a reopened app keeps a sleeping host’s count', async () => {
        const t = setup({ record: ['phone:2/p9', 'origin/stale'] });
        await waitFor(() => expect(t.nav.calls).toEqual(['set:2']));
        expect(storedKeys(t.store)).toEqual(['phone:2/p9', 'origin/p1']);
        // The host answers: its part is what it says.
        act(() => t.other.runtime.store.getState().setConnectionStatus('connected'));
        t.refresh();
        await waitFor(() => expect(storedKeys(t.store)).toEqual(['origin/p1', 'phone:2/p9']));
    });

    it('counts Needs you only: a finished turn is not a summons', async () => {
        const nav = fakeNavigator();
        const store = memoryStore();
        const host = fakeHost('origin', [{ id: 'w1', name: 'api', panes: [waiting('p1'), waiting('p2')] }]);
        const fleet = [readHost(host)];
        const sources: PhoneAttentionSources = { signal: (key) => (key === 'origin/p2' ? STOP : PERMISSION), prompt: () => undefined };
        const attention = phoneAttention(fleet, sources);
        const doc = fakeDocument();
        renderHook(() => usePhoneAppBadge(fleet, attention, { nav, doc, store }));
        await waitFor(() => expect(nav.calls).toEqual(['set:1']));
        expect(storedKeys(store)).toEqual(['origin/p1']);
    });

    it('does nothing at all without the Badging API', async () => {
        const store = memoryStore();
        const host = fakeHost('origin', [{ id: 'w1', name: 'api', panes: [waiting('p1')] }]);
        const fleet = [readHost(host)];
        const read = vi.spyOn(store, 'read');
        renderHook(() => usePhoneAppBadge(fleet, phoneAttention(fleet, asking), { nav: {}, doc: fakeDocument(), store }));
        await Promise.resolve();
        expect(read).not.toHaveBeenCalled();
        expect(store.map.size).toBe(0);
    });
});
