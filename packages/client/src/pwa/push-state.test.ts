import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultPushStateStore, readBadgeKeys, writeBadgeKeys, writePushPrefs, type PushStateStore } from './push-state';
import { PUSH_BADGE_PATH, PUSH_PREFS_PATH, PUSH_STATE_CACHE, badgeRecordBody, parseBadgeRecord, parsePushPrefs } from './sw-state';

/** A store as the worker sees it: path to body. */
function memoryStore(): PushStateStore & { readonly map: Map<string, string> } {
    const map = new Map<string, string>();
    return {
        map,
        read: (path) => Promise.resolve(map.get(path) ?? null),
        write: (path, body) => {
            map.set(path, body);
            return Promise.resolve();
        }
    };
}

afterEach(() => {
    vi.unstubAllGlobals();
});

/*
 * The page writes what the worker reads. The names are restated in `push-state.ts` (the app may
 * not import the worker's modules), so these hold the two spellings, and the two bodies, together.
 */
describe('the page writes what the worker reads', () => {
    it('writes the finished-turn choice where, and as, the worker reads it', async () => {
        const store = memoryStore();
        await writePushPrefs({ finished: true }, store);
        expect([...store.map.keys()]).toEqual([PUSH_PREFS_PATH]);
        expect(parsePushPrefs(store.map.get(PUSH_PREFS_PATH) ?? null)).toEqual({ finished: true });
        await writePushPrefs({ finished: false }, store);
        expect(parsePushPrefs(store.map.get(PUSH_PREFS_PATH) ?? null)).toEqual({ finished: false });
    });

    it('writes the badge’s panes where the worker counts on from, and reads back what it added', async () => {
        const store = memoryStore();
        await writeBadgeKeys(['origin/p1'], store);
        expect(parseBadgeRecord(store.map.get(PUSH_BADGE_PATH) ?? null)).toEqual({ keys: ['origin/p1'] });
        store.map.set(PUSH_BADGE_PATH, badgeRecordBody({ keys: ['origin/p1', 'phone:2/p4'] }));
        expect(await readBadgeKeys(store)).toEqual(['origin/p1', 'phone:2/p4']);
    });

    it('opens the worker’s cache, by its name', async () => {
        const opened: string[] = [];
        const entries = new Map<string, string>();
        vi.stubGlobal('caches', {
            open: (name: string) => {
                opened.push(name);
                return Promise.resolve({
                    match: (path: string) => Promise.resolve(entries.has(path) ? { text: () => Promise.resolve(entries.get(path) ?? '') } : undefined),
                    put: async (path: string, response: Response) => {
                        entries.set(path, await response.text());
                    }
                });
            }
        });
        const store = defaultPushStateStore();
        expect(store).not.toBeNull();
        await writePushPrefs({ finished: true }, store);
        expect(opened).toEqual([PUSH_STATE_CACHE]);
        expect(entries.get(PUSH_PREFS_PATH)).toBe(JSON.stringify({ finished: true }));
    });
});

describe('best effort', () => {
    it('does nothing, and throws nothing, without cache storage or with a store that fails', async () => {
        vi.stubGlobal('caches', undefined);
        expect(defaultPushStateStore()).toBeNull();
        await expect(writePushPrefs({ finished: true }, null)).resolves.toBeUndefined();
        await expect(readBadgeKeys(null)).resolves.toBeNull();
        const broken: PushStateStore = { read: () => Promise.reject(new Error('gone')), write: () => Promise.reject(new Error('gone')) };
        await expect(writeBadgeKeys(['origin/p1'], broken)).resolves.toBeUndefined();
        await expect(readBadgeKeys(broken)).resolves.toBeNull();
        const garbled = memoryStore();
        garbled.map.set(PUSH_BADGE_PATH, 'not json');
        await expect(readBadgeKeys(garbled)).resolves.toBeNull();
    });
});
