/**
 * Photos shared to Kelpi from another app (Android's share sheet: Gallery, then Share, then
 * Kelpi), the service worker's half (CHAT-VIEW.md §5.5). Pure, so vitest runs it; `sw.ts` itself
 * runs in a global vitest cannot mount.
 *
 * The manifest's `share_target` (`manifest.ts`) asks for a POST of `multipart/form-data` to
 * `SHARE_TARGET_PATH`, the photos under `SHARE_FIELD`. The worker answers that POST itself: it
 * keeps each photo and a record of them in cache storage (`SHARE_CACHE`), then redirects to the
 * app at `#kelpi-share=<id>` (a fragment: it reaches no server and no cache), where the phone
 * shell asks which agent pane to attach them to (`phone/attach/share.ts`, `PhoneShareSheet.tsx`).
 * iOS has no share target for web apps; there a person saves to Photos and taps `+`.
 *
 * **The app must not import this file**, for the reason `push-payload.ts` gives: `vite.config.ts`
 * fails the build if `sw.js` shares a chunk with the app. The page's reader restates the names it
 * needs, and `phone/attach/share.test.ts` holds the two ends to each other.
 *
 * Nothing here trusts the request: only images, at most `SHARE_MAX_FILES` of them, none over
 * `SHARE_MAX_BYTES`, and the names are display text only (the host mints its own file names).
 */

/** Where the manifest sends a share. Not under `/assets/`, and no file of the build is there. */
export const SHARE_TARGET_PATH = '/share-target';
/** The form field the photos arrive under (`share_target.params.files[0].name`). */
export const SHARE_FIELD = 'photos';
/** The cache the shares wait in, outside the shell cache's prefix (which `activate` clears). */
export const SHARE_CACHE = 'kelpi-share';
/** Each share's record is `<prefix><id>`, and its photos `<prefix><id>/<n>`. */
export const SHARE_PREFIX = '/__kelpi/share/';
/** The fragment the app opens on: `#kelpi-share=<id>`, or `#kelpi-share=failed`. */
export const SHARE_HASH_KEY = 'kelpi-share';
export const SHARE_FAILED = 'failed';
export const SHARE_MAX_FILES = 10;
export const SHARE_MAX_BYTES = 80 * 1024 * 1024;

export interface ShareRequestFacts {
    readonly method: string;
    readonly url: string;
    readonly origin: string;
}

/** A share arriving: a POST to the share path on the worker's own origin. */
export function isShareTargetPost(facts: ShareRequestFacts): boolean {
    if (facts.method.toUpperCase() !== 'POST') return false;
    try {
        const url = new URL(facts.url);
        return url.origin === facts.origin && url.pathname === SHARE_TARGET_PATH;
    } catch {
        return false;
    }
}

/** What a form entry has to be to count: a file whose type is an image. */
export interface SharedFileLike {
    readonly name: string;
    readonly type: string;
    readonly size: number;
}

function isFileLike(value: unknown): value is SharedFileLike {
    if (typeof value !== 'object' || value === null) return false;
    const entry = value as Record<string, unknown>;
    return typeof entry['name'] === 'string' && typeof entry['type'] === 'string' && typeof entry['size'] === 'number';
}

/** The images among a form's entries, in order, within the limits. */
export function sharedImages<T>(entries: readonly T[]): (T & SharedFileLike)[] {
    return entries
        .filter((entry): entry is T & SharedFileLike => isFileLike(entry) && entry.type.startsWith('image/') && entry.size > 0 && entry.size <= SHARE_MAX_BYTES)
        .slice(0, SHARE_MAX_FILES);
}

/** An id for a share: time first, so a listing sorts oldest first. */
export function shareID(now: number, random: number): string {
    return `${now.toString(36)}-${Math.floor(random * 0x7fffffff).toString(36)}`;
}

export function shareRecordPath(id: string): string {
    return `${SHARE_PREFIX}${id}`;
}

export function shareFilePath(id: string, index: number): string {
    return `${SHARE_PREFIX}${id}/${String(index)}`;
}

export interface ShareRecordFile {
    readonly path: string;
    readonly name: string;
    readonly type: string;
    readonly size: number;
}

/** The record's body: the photos' paths in the cache, their names and types, and when. */
export function shareRecordBody(id: string, at: number, files: readonly ShareRecordFile[]): string {
    return JSON.stringify({ id, at, files });
}

/** Where the worker sends the browser once the photos are kept. */
export function shareLanding(id: string | null): string {
    return `/#${SHARE_HASH_KEY}=${encodeURIComponent(id ?? SHARE_FAILED)}`;
}

/** The part of `CacheStorage` the worker writes a share with. */
export interface ShareStorage {
    open(name: string): Promise<{ put(path: string, response: Response): Promise<void> }>;
}

/**
 * The worker's answer to a share (`sw.ts` calls it from `fetch`): each photo kept in `SHARE_CACHE`
 * with a record naming them, then a 303 to the app at `#kelpi-share=<id>`, which asks where they
 * go and takes them. These are the person's own files from the POST, never a network response, so
 * the worker's rule that nothing a strategy fetched is ever written still holds. Anything that goes
 * wrong still lands in the app, at `#kelpi-share=failed`, which says the photos did not arrive
 * rather than leaving a browser error in the share sheet's place.
 */
export async function receiveShare(request: Request, storage: ShareStorage, origin: string, now: number, random: number): Promise<Response> {
    const landing = (id: string | null): Response => Response.redirect(new URL(shareLanding(id), origin).href, 303);
    try {
        const form = await request.formData();
        const photos = sharedImages(form.getAll(SHARE_FIELD) as unknown[] as readonly Blob[]);
        if (photos.length === 0) return landing(null);
        const id = shareID(now, random);
        const shares = await storage.open(SHARE_CACHE);
        const kept: ShareRecordFile[] = [];
        for (const [index, photo] of photos.entries()) {
            const path = shareFilePath(id, index);
            await shares.put(path, new Response(photo, { headers: { 'content-type': photo.type } }));
            kept.push({ path, name: photo.name, type: photo.type, size: photo.size });
        }
        // The record last: the page reads only shares whose photos are all in.
        await shares.put(shareRecordPath(id), new Response(shareRecordBody(id, now, kept), { headers: { 'content-type': 'application/json' } }));
        return landing(id);
    } catch {
        return landing(null);
    }
}
