import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { readHost } from '../fleet';
import { fakeHost } from '../testing-hosts';
import {
    HOST_SEEN_KEY,
    RECONNECTING_GRACE_MS,
    hostAddress,
    hostCanRetry,
    hostFailedThisPage,
    hostKindWords,
    hostState,
    hostStatusLine,
    resetHostsSeen,
    seenClock,
    useHostsSeen,
    useNoteHostsSeen
} from './host-status';

afterEach(() => {
    resetHostsSeen();
});

const AT = new Date(2026, 10, 30, 14, 2).getTime();

function memoryStorage(initial: Record<string, string> = {}): { map: Map<string, string>; getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void } {
    const map = new Map(Object.entries(initial));
    return {
        map,
        getItem: (key) => map.get(key) ?? null,
        setItem: (key, value) => {
            map.set(key, value);
        },
        removeItem: (key) => {
            map.delete(key);
        }
    };
}

describe('hostState', () => {
    const facts = (connection: 'connected' | 'connecting' | 'reconnecting' | 'closed' | 'rejected' | 'idle', known = true, otherVersion = false) => ({ connection, known, otherVersion });

    it('is connected once the snapshot is in, loading before', () => {
        expect(hostState(facts('connected'), undefined, AT)).toBe('connected');
        expect(hostState(facts('connected', false), undefined, AT)).toBe('loading');
    });

    it('says never connected for a host this phone has never reached, connecting while it first dials', () => {
        expect(hostState(facts('connecting', false), undefined, AT)).toBe('connecting');
        expect(hostState(facts('reconnecting', false), undefined, AT)).toBe('never-connected');
        expect(hostState(facts('closed', false), undefined, AT)).toBe('never-connected');
    });

    it('calls a short drop reconnecting, and a longer one offline since when it was last seen', () => {
        expect(hostState(facts('reconnecting'), AT, AT + 5_000)).toBe('reconnecting');
        expect(hostState(facts('connecting'), AT, AT + RECONNECTING_GRACE_MS - 1)).toBe('reconnecting');
        expect(hostState(facts('reconnecting'), AT, AT + RECONNECTING_GRACE_MS)).toBe('offline');
        // A link given up on is offline at once.
        expect(hostState(facts('closed'), AT, AT + 5_000)).toBe('offline');
    });

    it('says connecting for the first dial after the app opens, whatever was remembered', () => {
        // Seen yesterday, dialling for the first time in this page's life: not "offline since".
        expect(hostState(facts('connecting'), AT - 86_400_000, AT, false)).toBe('connecting');
        // Once that dial has failed, the remembered time speaks.
        expect(hostState(facts('connecting'), AT - 86_400_000, AT, true)).toBe('offline');
        expect(hostState(facts('reconnecting'), AT - 86_400_000, AT, false)).toBe('offline');
    });

    it('says why a refusing host refuses: another version, or the pairing', () => {
        expect(hostState(facts('rejected', true, true), AT, AT)).toBe('other-version');
        expect(hostState(facts('rejected'), AT, AT)).toBe('refused');
    });
});

describe('hostStatusLine', () => {
    it('reads like the prototype', () => {
        expect(hostStatusLine('connected', { workspaces: 5, waiting: 2, seenAt: AT, now: AT })).toBe('5 workspaces · 2 waiting');
        expect(hostStatusLine('connected', { workspaces: 1, waiting: 0, seenAt: AT, now: AT })).toBe('1 workspace');
        expect(hostStatusLine('offline', { workspaces: 0, waiting: 0, seenAt: AT, now: AT + 3_600_000 })).toBe('offline since 14:02');
        expect(hostStatusLine('never-connected', { workspaces: 0, waiting: 0, seenAt: undefined, now: AT })).toBe('never connected');
        expect(hostStatusLine('reconnecting', { workspaces: 3, waiting: 0, seenAt: AT, now: AT })).toBe('reconnecting…');
        expect(hostStatusLine('other-version', { workspaces: 0, waiting: 0, seenAt: AT, now: AT })).toBe('different Kelpi version: update both');
    });

    it('names the day, not the time, for a host last seen before today', () => {
        expect(seenClock(AT, AT + 30 * 60_000)).toBe('14:02');
        expect(seenClock(new Date(2026, 10, 29, 9, 5).getTime(), AT)).toBe('29 Nov');
    });
});

describe('the host’s other words', () => {
    it('offers Retry to a host that is neither reachable nor being dialled', () => {
        expect(hostCanRetry({ connection: 'connected' })).toBe(false);
        expect(hostCanRetry({ connection: 'connecting' })).toBe(false);
        for (const connection of ['reconnecting', 'closed', 'rejected', 'idle'] as const) expect(hostCanRetry({ connection })).toBe(true);
    });

    it('says what kind of host it is', () => {
        expect(hostKindWords('origin', 'studio')).toBe('The Mac this app was opened from');
        expect(hostKindWords('configured', 'studio')).toBe("A remote host in studio's settings");
        expect(hostKindWords('phone', 'studio')).toBe('Added on this phone');
    });

    it('shows and copies an address without the pairing token', () => {
        expect(hostAddress('https://air.tail1234.ts.net/?token=kd_secret')).toBe('https://air.tail1234.ts.net');
        expect(hostAddress('https://air.tail1234.ts.net:8443/kelpi/?token=kd_secret&x=1#frag')).toBe('https://air.tail1234.ts.net:8443/kelpi/?x=1');
        expect(hostAddress('http://127.0.0.1:5174')).toBe('http://127.0.0.1:5174');
        expect(hostAddress('studio')).toBeNull();
    });
});

describe('when each host was last seen', () => {
    it('notes a connected host now, a host as it drops, and remembers it across a reload', () => {
        const storage = memoryStorage();
        const origin = fakeHost('origin', []);
        const air = fakeHost('phone:air', [], false);
        const { rerender } = renderHook(({ fleet }) => useNoteHostsSeen(fleet, storage, null), { initialProps: { fleet: [readHost(origin), readHost(air)] } });
        const seen = renderHook(() => useHostsSeen(storage));
        expect(seen.result.current.has('origin')).toBe(true);
        // Never reached: nothing noted.
        expect(seen.result.current.has('phone:air')).toBe(false);

        const before = seen.result.current.get('origin') ?? 0;
        act(() => origin.runtime.store.getState().setConnectionStatus('reconnecting'));
        rerender({ fleet: [readHost(origin), readHost(air)] });
        expect(seen.result.current.get('origin')).toBeGreaterThanOrEqual(before);
        const stored = JSON.parse(storage.map.get(HOST_SEEN_KEY) ?? '{}') as Record<string, number>;
        expect(Object.keys(stored)).toEqual(['origin']);

        // A fresh page reads it back.
        resetHostsSeen();
        const again = renderHook(() => useHostsSeen(storage));
        expect(again.result.current.get('origin')).toBe(stored['origin']);
    });

    it('notes a host that fails in this page’s life until it answers again', () => {
        const storage = memoryStorage();
        const air = fakeHost('phone:air', [], false);
        air.runtime.store.getState().setConnectionStatus('connecting');
        const { rerender } = renderHook(({ fleet }) => useNoteHostsSeen(fleet, storage, null), { initialProps: { fleet: [readHost(air)] } });
        expect(hostFailedThisPage('phone:air')).toBe(false);
        act(() => air.runtime.store.getState().setConnectionStatus('reconnecting'));
        rerender({ fleet: [readHost(air)] });
        expect(hostFailedThisPage('phone:air')).toBe(true);
        // Dialling again does not forget the failure; answering does.
        act(() => air.runtime.store.getState().setConnectionStatus('connecting'));
        rerender({ fleet: [readHost(air)] });
        expect(hostFailedThisPage('phone:air')).toBe(true);
        act(() => air.runtime.store.getState().setConnectionStatus('connected'));
        rerender({ fleet: [readHost(air)] });
        expect(hostFailedThisPage('phone:air')).toBe(false);
    });

    it('adds to what is stored, never writing an older copy over it (a second tab, a reload)', () => {
        const storage = memoryStorage();
        const origin = fakeHost('origin', []);
        const { rerender } = renderHook(({ fleet }) => useNoteHostsSeen(fleet, storage, null), { initialProps: { fleet: [readHost(origin)] } });
        // Another page writes a host this one has never heard of.
        const stored = JSON.parse(storage.map.get(HOST_SEEN_KEY) ?? '{}') as Record<string, number>;
        storage.map.set(HOST_SEEN_KEY, JSON.stringify({ ...stored, 'phone:mini': 42 }));
        rerender({ fleet: [{ ...readHost(origin) }] });
        const after = JSON.parse(storage.map.get(HOST_SEEN_KEY) ?? '{}') as Record<string, number>;
        expect(after['phone:mini']).toBe(42);
        expect(after['origin']).toBeGreaterThan(0);
    });

    it('notes the connected hosts again as the page goes out of sight', () => {
        const storage = memoryStorage({ [HOST_SEEN_KEY]: JSON.stringify({ origin: 1 }) });
        const listeners = new Set<() => void>();
        const doc = {
            visibilityState: 'visible' as DocumentVisibilityState,
            addEventListener: (_type: string, fn: () => void) => listeners.add(fn),
            removeEventListener: (_type: string, fn: () => void) => listeners.delete(fn)
        };
        const origin = fakeHost('origin', [], false);
        renderHook(() => useNoteHostsSeen([{ ...readHost(origin), connection: 'connected' }], storage, doc as unknown as Document));
        storage.map.set(HOST_SEEN_KEY, JSON.stringify({ origin: 1 }));
        doc.visibilityState = 'hidden';
        for (const fn of listeners) fn();
        expect((JSON.parse(storage.map.get(HOST_SEEN_KEY) ?? '{}') as Record<string, number>)['origin']).toBeGreaterThan(1);
    });
});
