import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { memoryStorage } from '../create/testing';
import {
    PHONE_RECENT_KEY,
    PHONE_RECENT_MAX,
    readRecentPlaces,
    rememberRecentPlace,
    useRememberRecentPlace,
    withRecentPlace,
    type PhoneRecentPlace,
    type PhoneRecentVisit
} from './recents';

const place = (workspaceID: string, overrides: Partial<PhoneRecentPlace> = {}): PhoneRecentPlace => ({
    host: 'origin',
    workspaceID,
    paneID: null,
    workspaceName: workspaceID,
    paneTitle: null,
    at: 1,
    ...overrides
});

describe('recent places', () => {
    it('keeps one entry per workspace, newest first, at most eight', () => {
        let places: readonly PhoneRecentPlace[] = [];
        for (let at = 0; at < 10; at += 1) places = withRecentPlace(places, place(`w${String(at)}`));
        expect(places).toHaveLength(PHONE_RECENT_MAX);
        expect(places[0]?.workspaceID).toBe('w9');
        places = withRecentPlace(places, place('w5', { paneID: 'p' }));
        expect(places.map((entry) => entry.workspaceID).slice(0, 3)).toEqual(['w5', 'w9', 'w8']);
        expect(places.filter((entry) => entry.workspaceID === 'w5')).toHaveLength(1);
        // The same workspace on another host is another place.
        expect(withRecentPlace(places, place('w5', { host: 'phone:h1' })).filter((entry) => entry.workspaceID === 'w5')).toHaveLength(2);
    });

    it('survives the phone: written to and read from its storage, a corrupt store reading as none', () => {
        const storage = memoryStorage();
        rememberRecentPlace(place('a'), storage);
        rememberRecentPlace(place('b'), storage);
        expect(readRecentPlaces(storage).map((entry) => entry.workspaceID)).toEqual(['b', 'a']);
        expect(readRecentPlaces(memoryStorage({ [PHONE_RECENT_KEY]: '{not json' }))).toEqual([]);
        expect(readRecentPlaces(memoryStorage({ [PHONE_RECENT_KEY]: JSON.stringify([{ host: 'origin' }, place('ok')]) })).map((entry) => entry.workspaceID)).toEqual(['ok']);
        expect(readRecentPlaces(null)).toEqual([]);
    });

    it('writes nothing for the same visit again', () => {
        const storage = memoryStorage();
        rememberRecentPlace(place('a', { at: 1 }), storage);
        const written = storage.map.get(PHONE_RECENT_KEY);
        rememberRecentPlace(place('a', { at: 2 }), storage);
        expect(storage.map.get(PHONE_RECENT_KEY)).toBe(written);
    });

    it('remembers each place a session shows, and nothing on a root', () => {
        const storage = memoryStorage();
        const visit = (workspaceID: string, paneID: string | null): PhoneRecentVisit => ({ host: 'origin', workspaceID, paneID, workspaceName: `ws ${workspaceID}`, paneTitle: paneID });
        const { rerender } = renderHook((props: { visit: PhoneRecentVisit | null }) => useRememberRecentPlace(props.visit, storage), { initialProps: { visit: null as PhoneRecentVisit | null } });
        expect(readRecentPlaces(storage)).toEqual([]);
        rerender({ visit: visit('a', 'p1') });
        rerender({ visit: visit('b', 'p2') });
        rerender({ visit: visit('a', 'p3') });
        rerender({ visit: null });
        expect(readRecentPlaces(storage).map((entry) => [entry.workspaceID, entry.paneID, entry.workspaceName])).toEqual([
            ['a', 'p3', 'ws a'],
            ['b', 'p2', 'ws b']
        ]);
    });
});
