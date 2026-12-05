/**
 * `GET /transcript-assets/c/<credential>/<paneID>/<thread>/<ref>?size=thumb|full`: a picture
 * from inside an agent's transcript, as bytes (CHAT-VIEW.md §3.4, §4 rules 2 and 3).
 *
 * Images never cross the WebSocket: an item carries an `ImageRef` (the byte offset of a line and
 * a short path to a block inside it), and the phone's `<img>` asks this route. The `<img>` cannot
 * send a header, so the credential rides in the path as it does for `/pane-assets/c/…`: the
 * ASSET credential (`sha256(token)`), never the token, checked on every request against the
 * owner's and the live paired devices' (`createAssetCredentialGate`), so `kelpid devices revoke`
 * stops the next request. That credential can leak with a URL (a screenshot, a log), so it
 * reaches pictures only: transcript text is served over the authenticated WebSocket alone.
 *
 * What a request can reach is a block of an image type inside the pane's current transcript and
 * nothing else: the pane names the file (resolved and re-checked by the daemon, opened by inode),
 * the ref names an offset that must be inside that file and start a line, the line is read at most
 * 8 MB, and the path through it is the ref grammar's, ending on an image block whose bytes are a
 * PNG, JPEG, GIF or WebP by their own magic number, at most 20 MB decoded. A picture the record
 * only names by path (a Codex `local_images` entry) is not served.
 *
 * Every refusal is the same plain 404, so the route says nothing about which part was wrong.
 * A served picture is `private, immutable` for a year with the bytes' hash as its ETag (the bytes
 * at an offset of an append-only file never change), `nosniff`, and the pane assets' sandbox CSP.
 */

import type { Hono } from 'hono';

import { TRANSCRIPT_ASSETS_PREFIX, parseTranscriptAssetPath } from '@kelpi/protocol';

import { PANE_ASSET_HEADERS } from '../ws/http.js';
import type { TranscriptService } from './service.js';
import type { ThumbnailCache } from './thumbs.js';

export interface TranscriptAssetsOptions {
    readonly images: Pick<TranscriptService, 'image'>;
    /**
     * The asset credential gate. Required: with none (a daemon without an owner token) the route
     * serves nothing, unlike `/pane-assets/`, because a transcript is never anonymous.
     */
    readonly validateCredential: ((credential: string) => boolean) | undefined;
    readonly thumbnails?: ThumbnailCache | undefined;
    readonly onError?: ((error: Error, context: string) => void) | undefined;
}

const notFound = (): Response =>
    new Response('not found\n', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

function matches(header: string | null, etag: string): boolean {
    if (header === null) return false;
    return header.split(',').some((tag) => {
        const trimmed = tag.trim().replace(/^W\//, '');
        return trimmed === '*' || trimmed === etag;
    });
}

export function createTranscriptAssetsRoute(options: TranscriptAssetsOptions): (app: Hono) => void {
    return (app) => {
        app.on(['GET', 'HEAD'], `${TRANSCRIPT_ASSETS_PREFIX}/*`, async (c) => {
            const gate = options.validateCredential;
            if (gate === undefined) return notFound();
            const url = new URL(c.req.url);
            const request = parseTranscriptAssetPath(url.pathname);
            if (request === null || !gate(request.credential)) return notFound();
            const size = url.searchParams.get('size') ?? 'full';
            if (size !== 'thumb' && size !== 'full') return notFound();
            try {
                const image = await options.images.image(request.paneID, request.thread, request.ref);
                if (image === null) return notFound();
                let bytes: Buffer = image.bytes;
                let type: string = image.mediaType;
                let etag = `"${image.hash}"`;
                if (size === 'thumb' && options.thumbnails !== undefined) {
                    const thumb = await options.thumbnails.thumbnail(image);
                    if (thumb !== null) {
                        bytes = thumb;
                        type = 'image/jpeg';
                        etag = `"${image.hash}-thumb"`;
                    }
                }
                const headers = new Headers({
                    ...PANE_ASSET_HEADERS,
                    'content-type': type,
                    'content-length': String(bytes.length),
                    'cache-control': 'private, max-age=31536000, immutable',
                    etag
                });
                if (matches(c.req.header('if-none-match') ?? null, etag)) {
                    headers.delete('content-length');
                    return new Response(null, { status: 304, headers });
                }
                if (c.req.method === 'HEAD') return new Response(null, { headers });
                // A Buffer is a valid body for Node's Response; the cast only spares a 20 MB copy.
                return new Response(bytes as unknown as BodyInit, { headers });
            } catch (error) {
                options.onError?.(error instanceof Error ? error : new Error(String(error)), 'transcript-assets');
                return notFound();
            }
        });
    };
}
