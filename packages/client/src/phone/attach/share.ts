/**
 * Photos and files shared to Kelpi from another app, the page's half (CHAT-VIEW.md §5.5, task T9).
 * The service worker took the share's POST and kept the files in cache storage with a record of
 * them (`pwa/share-target.ts`), then opened the app at `#kelpi-share=<id>`. The phone shell reads
 * the shares here, asks which agent pane they go to (`PhoneShareSheet.tsx`), adds them to that
 * pane's draft as chips (`attachments.ts`: an image as a photo, anything else as a file, as it is),
 * and drops them from the cache.
 *
 * The names below restate `share-target.ts`'s, because the app must not import the worker's
 * modules (`push-payload.ts` says why); `share.test.ts` holds the two ends together.
 *
 * Shares are read on load and whenever the app comes back on screen, not only off the fragment:
 * a share made while Kelpi was already open navigates that window, but a cold start may drop the
 * fragment, and a share nobody picked a pane for is still waiting the next time. One left a day
 * is dropped unread.
 */

export const SHARE_CACHE = 'kelpi-share';
export const SHARE_PREFIX = '/__kelpi/share/';
export const SHARE_HASH_PREFIX = '#kelpi-share=';
export const SHARE_FAILED = 'failed';
export const SHARE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** What the fragment says: a share to take, a share the worker could not keep, or nothing. */
export type ShareLanding = { readonly kind: 'share'; readonly id: string } | { readonly kind: 'failed' } | null;

export function readShareHash(hash: string): ShareLanding {
    if (!hash.startsWith(SHARE_HASH_PREFIX)) return null;
    let id: string;
    try {
        id = decodeURIComponent(hash.slice(SHARE_HASH_PREFIX.length));
    } catch {
        return { kind: 'failed' };
    }
    if (id === SHARE_FAILED || !/^[0-9a-z-]{1,64}$/.test(id)) return { kind: 'failed' };
    return { kind: 'share', id };
}

export interface PendingShare {
    readonly id: string;
    readonly at: number;
    /** The files, each a `File` with the name and type the other app gave it. */
    readonly files: readonly File[];
}

export interface ShareCache {
    keys(): Promise<readonly { readonly url: string }[]>;
    match(path: string): Promise<{ blob(): Promise<Blob>; text(): Promise<string> } | undefined>;
    delete(path: string): Promise<boolean>;
}

export interface ShareCaches {
    open(name: string): Promise<ShareCache>;
}

function defaultCaches(): ShareCaches | undefined {
    try {
        return (globalThis as { caches?: ShareCaches }).caches;
    } catch {
        return undefined;
    }
}

interface RecordFile {
    readonly path: string;
    readonly name: string;
    readonly type: string;
}

function parseRecord(text: string): { id: string; at: number; files: RecordFile[] } | null {
    try {
        const raw = JSON.parse(text) as Record<string, unknown>;
        const id = raw['id'];
        const at = raw['at'];
        if (typeof id !== 'string' || typeof at !== 'number' || !Array.isArray(raw['files'])) return null;
        const files = (raw['files'] as unknown[]).flatMap((entry): RecordFile[] => {
            if (typeof entry !== 'object' || entry === null) return [];
            const file = entry as Record<string, unknown>;
            const path = file['path'];
            if (typeof path !== 'string' || !path.startsWith(`${SHARE_PREFIX}${id}/`)) return [];
            return [{ path, name: typeof file['name'] === 'string' && file['name'] !== '' ? file['name'] : 'File', type: typeof file['type'] === 'string' ? file['type'] : '' }];
        });
        return { id, at, files };
    } catch {
        return null;
    }
}

/** The path part of a cache key, which the Cache API lists as an absolute URL. */
function pathOf(url: string): string {
    try {
        return new URL(url, 'https://kelpi.invalid').pathname;
    } catch {
        return url;
    }
}

async function dropAll(cache: ShareCache, id: string, keys: readonly { readonly url: string }[]): Promise<void> {
    const prefix = `${SHARE_PREFIX}${id}`;
    await Promise.all(
        keys
            .map((key) => pathOf(key.url))
            .filter((path) => path === prefix || path.startsWith(`${prefix}/`))
            .map((path) => cache.delete(path).catch(() => false))
    );
}

/**
 * Every share the worker kept, oldest first, with its files read. A share older than a day is
 * dropped instead. Nothing is removed for a share that is read: `dropShare` does that once the
 * files have a pane (or the person said no).
 */
export async function readShares(storage: ShareCaches | undefined = defaultCaches(), now: number = Date.now()): Promise<readonly PendingShare[]> {
    if (storage === undefined) return [];
    try {
        const cache = await storage.open(SHARE_CACHE);
        const keys = await cache.keys();
        const records = keys.map((key) => pathOf(key.url)).filter((path) => path.startsWith(SHARE_PREFIX) && !path.slice(SHARE_PREFIX.length).includes('/'));
        const shares: PendingShare[] = [];
        for (const path of records) {
            const entry = await cache.match(path);
            const record = entry === undefined ? null : parseRecord(await entry.text());
            if (record === null || now - record.at > SHARE_MAX_AGE_MS) {
                await dropAll(cache, path.slice(SHARE_PREFIX.length), keys);
                continue;
            }
            const files: File[] = [];
            for (const file of record.files) {
                const hit = await cache.match(file.path);
                if (hit === undefined) continue;
                const blob = await hit.blob();
                // The record's type is the one the worker was handed; the cached response's stands in.
                files.push(new File([blob], file.name, { type: file.type !== '' ? file.type : blob.type }));
            }
            if (files.length === 0) {
                await dropAll(cache, record.id, keys);
                continue;
            }
            shares.push({ id: record.id, at: record.at, files });
        }
        return shares.sort((a, b) => a.at - b.at);
    } catch {
        return [];
    }
}

/** A share's record and files, gone from the cache. */
export async function dropShare(id: string, storage: ShareCaches | undefined = defaultCaches()): Promise<void> {
    if (storage === undefined) return;
    try {
        const cache = await storage.open(SHARE_CACHE);
        await dropAll(cache, id, await cache.keys());
    } catch {
        // Left for the day-old sweep.
    }
}
