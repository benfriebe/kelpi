/**
 * The page's half of what the service worker remembers between pushes (`sw-state.ts` is the
 * worker's half and says what each record is for): the person's notification choices, and the
 * panes the Home Screen badge counts.
 *
 * The names are restated rather than imported: the app may not import the worker's modules
 * (`vite.config.ts` refuses a `sw.js` that shares a chunk with the app), and `push-state.test.ts`
 * holds the two spellings together, as `push.test.ts` does for the tap's record.
 *
 * Every call here is best effort and never throws: a page without cache storage (jsdom, a browser
 * that withholds it) simply has a worker that uses the defaults.
 */

const PUSH_STATE_CACHE = 'kelpi-push-state';
const PUSH_PREFS_PATH = '/__kelpi/push-prefs';
const PUSH_BADGE_PATH = '/__kelpi/badge';

/** Where the records live: cache storage on a device, a map in a test. */
export interface PushStateStore {
    read(path: string): Promise<string | null>;
    write(path: string, body: string): Promise<void>;
}

/** Cache storage, as the worker reads it; null where there is none. */
export function defaultPushStateStore(): PushStateStore | null {
    const storage = (globalThis as { caches?: CacheStorage }).caches;
    if (storage === undefined) return null;
    return {
        async read(path) {
            const hit = await (await storage.open(PUSH_STATE_CACHE)).match(path);
            return hit === undefined ? null : await hit.text();
        },
        async write(path, body) {
            await (await storage.open(PUSH_STATE_CACHE)).put(path, new Response(body, { headers: { 'content-type': 'application/json' } }));
        }
    };
}

/** Tell the worker whether a finished turn alerts (`sw-state.ts` `PushPrefs`). */
export async function writePushPrefs(prefs: { readonly finished: boolean }, store: PushStateStore | null = defaultPushStateStore()): Promise<void> {
    try {
        await store?.write(PUSH_PREFS_PATH, JSON.stringify({ finished: prefs.finished }));
    } catch {
        // The worker keeps the defaults: finished turns arrive quietly.
    }
}

/** The panes the badge counted last (the page's last word, plus what pushes added since), or null. */
export async function readBadgeKeys(store: PushStateStore | null = defaultPushStateStore()): Promise<readonly string[] | null> {
    try {
        const text = (await store?.read(PUSH_BADGE_PATH)) ?? null;
        if (text === null) return null;
        const keys: unknown = (JSON.parse(text) as { keys?: unknown }).keys;
        return Array.isArray(keys) ? keys.filter((key): key is string => typeof key === 'string' && key.length > 0) : null;
    } catch {
        return null;
    }
}

/** Write down the panes the badge now counts, for the worker to count on from. */
export async function writeBadgeKeys(keys: readonly string[], store: PushStateStore | null = defaultPushStateStore()): Promise<void> {
    try {
        await store?.write(PUSH_BADGE_PATH, JSON.stringify({ keys }));
    } catch {
        // The worker counts from an empty list: the badge undercounts until the page is back.
    }
}
