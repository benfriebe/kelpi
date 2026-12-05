/**
 * Prepared photos that have not reached the host yet, kept in cache storage so a reload (or iOS
 * killing the app in the background) restarts their uploads instead of losing them (§5.5, "Never
 * lose it"). A photo leaves as soon as the host has it, or when its chip is removed or sent.
 *
 * Cache storage rather than `localStorage`: a prepared photo is a few hundred kilobytes, and the
 * draft record that `localStorage` holds keeps only each chip's path and a small thumbnail. The
 * cache is this page's own (`kelpi-attach`), outside the service worker's shell caches, which
 * `activate` clears by prefix. On a page with no cache storage (a plain `http:` origin) nothing is
 * kept, and a reload shows such a chip as lost, with Remove.
 */

export const PHOTO_CACHE = 'kelpi-attach';
const PREFIX = '/__kelpi/attach/';

export interface PhotoCache {
    put(id: string, jpeg: Uint8Array): Promise<void>;
    get(id: string): Promise<Uint8Array | null>;
    delete(id: string): Promise<void>;
}

interface CacheLike {
    put(path: string, response: Response): Promise<void>;
    match(path: string): Promise<Response | undefined>;
    delete(path: string): Promise<boolean>;
}

interface CachesLike {
    open(name: string): Promise<CacheLike>;
}

function storage(): CachesLike | null {
    try {
        return (globalThis as { caches?: CachesLike }).caches ?? null;
    } catch {
        return null;
    }
}

/** The page's cache, or one that keeps nothing where there is no cache storage. */
export function browserPhotoCache(caches: CachesLike | null = storage()): PhotoCache {
    const open = async (): Promise<CacheLike | null> => {
        if (caches === null) return null;
        try {
            return await caches.open(PHOTO_CACHE);
        } catch {
            return null;
        }
    };
    return {
        put: async (id, jpeg) => {
            const cache = await open();
            await cache?.put(`${PREFIX}${encodeURIComponent(id)}`, new Response(jpeg.slice().buffer, { headers: { 'content-type': 'image/jpeg' } })).catch(() => undefined);
        },
        get: async (id) => {
            const cache = await open();
            try {
                const hit = await cache?.match(`${PREFIX}${encodeURIComponent(id)}`);
                return hit === undefined ? null : new Uint8Array(await hit.arrayBuffer());
            } catch {
                return null;
            }
        },
        delete: async (id) => {
            const cache = await open();
            await cache?.delete(`${PREFIX}${encodeURIComponent(id)}`).catch(() => false);
        }
    };
}

/** A cache in memory: the tests', and a stand-in nobody else needs. */
export function memoryPhotoCache(): PhotoCache & { readonly ids: () => string[] } {
    const held = new Map<string, Uint8Array>();
    return {
        ids: () => [...held.keys()],
        put: async (id, jpeg) => {
            held.set(id, jpeg.slice());
        },
        get: async (id) => held.get(id)?.slice() ?? null,
        delete: async (id) => {
            held.delete(id);
        }
    };
}
