/**
 * Images as references (CHAT-VIEW.md §2.1 `ImageRef`, §3.4).
 *
 * Images in transcripts are inline base64: a pasted screenshot in a Claude prompt, a PNG an
 * agent Read, a browser tool's screenshot, a data URL in a Codex tool output. Base64 runs to
 * 1.9 MB a picture and a Read stores it twice in one line, so the model never carries any. An
 * image is an `ImageRef` instead: where it is (the byte offset of its line, and a path to the
 * block inside that record), what it is (media type, decoded size, width and height), and a
 * caption. The daemon's `/transcript-assets/` route (T4) reads that one line again, follows the
 * path with `locateImage`, and serves the bytes. Because the bytes at an offset of an
 * append-only file never change, a ref is also a perfect cache key.
 *
 * ## The ref grammar
 *
 *     <line offset> "." <step> ( "." <step> )*        e.g.  18843201.c2.i0
 *
 * Each step is a letter and an index into a list of the parsed record:
 *
 *   | Step | Claude Code                                | Codex                                   |
 *   | ---- | ------------------------------------------ | --------------------------------------- |
 *   | `c`  | `message.content[i]`                       | `payload.content[i]` (a response item)  |
 *   | `i`  | the previous block's `content[i]` (a tool result's items) | (unused)                 |
 *   | `a`  | `attachment.prompt[i]` (a queued prompt)   | (unused)                                |
 *   | `o`  | (unused)                                   | `payload.output[i]` (a tool output)     |
 *   | `u`  | (unused)                                   | `payload.item.content[i]` (UserMessage) |
 *   | `m`  | (unused)                                   | `payload.images[i]` (older user_message)|
 *   | `l`  | (unused)                                   | `payload.local_images[i]` (a path)      |
 *
 * Nothing else is accepted, so a forged ref can only name a block of an image type inside the
 * pane's own transcript (§4 rule 3). The width and height come from the image's own header,
 * decoded from the first few KB of its base64, so they are right whatever a record claims and
 * the phone can size the box before the bytes arrive.
 */

import { arr, obj, str, type Json } from './text.js';
import type { ImageMediaType, ImageRef, TranscriptAgent } from './types.js';

const ALLOWED: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export function isAllowedImageType(value: string | undefined): value is ImageMediaType {
    return value !== undefined && ALLOWED.has(value);
}

// ── base64 ──────────────────────────────────────────────────────────────────────────

const B64 = new Int16Array(128).fill(-1);
for (let i = 0; i < 64; i += 1) {
    B64['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.charCodeAt(i)] = i;
}
B64['-'.charCodeAt(0)] = 62;
B64['_'.charCodeAt(0)] = 63;

/** Decoded size of a base64 string, without decoding it. */
export function base64ByteLength(b64: string): number {
    let len = b64.length;
    while (len > 0 && (b64.charCodeAt(len - 1) === 61 /* = */ || b64.charCodeAt(len - 1) <= 32)) len -= 1;
    return Math.floor((len * 3) / 4);
}

/** Decodes at most `maxBytes` from the start of a base64 string. Invalid characters are skipped. */
export function decodeBase64Prefix(b64: string, maxBytes: number): Uint8Array {
    const out = new Uint8Array(Math.min(maxBytes, Math.ceil((b64.length * 3) / 4)));
    let written = 0;
    let acc = 0;
    let bits = 0;
    for (let i = 0; i < b64.length && written < out.length; i += 1) {
        const code = b64.charCodeAt(i);
        const value = code < 128 ? (B64[code] as number) : -1;
        if (value < 0) continue;
        acc = (acc << 6) | value;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out[written] = (acc >> bits) & 0xff;
            written += 1;
        }
    }
    return out.subarray(0, written);
}

// ── image headers ───────────────────────────────────────────────────────────────────

export interface ImageInfo {
    readonly mediaType: ImageMediaType;
    readonly width: number | null;
    readonly height: number | null;
}

const be16 = (b: Uint8Array, i: number): number => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
const le16 = (b: Uint8Array, i: number): number => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8);
const le24 = (b: Uint8Array, i: number): number => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8) | ((b[i + 2] ?? 0) << 16);
const be32 = (b: Uint8Array, i: number): number => ((be16(b, i) << 16) >>> 0) + be16(b, i + 2);
const ascii = (b: Uint8Array, i: number, n: number): string => String.fromCharCode(...b.subarray(i, i + n));

/**
 * The type and size of an image from its first bytes, by magic number: PNG, GIF, WebP and
 * JPEG, the four §3.4 serves. Null when the bytes are none of them. Width and height are null
 * when the header that holds them lies past the bytes given (a JPEG with a large EXIF block).
 */
export function sniffImage(bytes: Uint8Array): ImageInfo | null {
    if (bytes.length >= 24 && bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG') {
        const ihdr = ascii(bytes, 12, 4) === 'IHDR';
        return { mediaType: 'image/png', width: ihdr ? be32(bytes, 16) : null, height: ihdr ? be32(bytes, 20) : null };
    }
    if (bytes.length >= 10 && ascii(bytes, 0, 4) === 'GIF8') {
        return { mediaType: 'image/gif', width: le16(bytes, 6), height: le16(bytes, 8) };
    }
    if (bytes.length >= 16 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
        const chunk = ascii(bytes, 12, 4);
        if (chunk === 'VP8 ' && bytes.length >= 30) {
            return { mediaType: 'image/webp', width: le16(bytes, 26) & 0x3fff, height: le16(bytes, 28) & 0x3fff };
        }
        if (chunk === 'VP8L' && bytes.length >= 25) {
            const b1 = bytes[22] ?? 0;
            const b2 = bytes[23] ?? 0;
            const b3 = bytes[24] ?? 0;
            const b0 = bytes[21] ?? 0;
            return {
                mediaType: 'image/webp',
                width: 1 + (((b1 & 0x3f) << 8) | b0),
                height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6))
            };
        }
        if (chunk === 'VP8X' && bytes.length >= 30) {
            return { mediaType: 'image/webp', width: 1 + le24(bytes, 24), height: 1 + le24(bytes, 27) };
        }
        return { mediaType: 'image/webp', width: null, height: null };
    }
    if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
        let i = 2;
        while (i + 9 < bytes.length) {
            if (bytes[i] !== 0xff) {
                i += 1;
                continue;
            }
            const marker = bytes[i + 1] ?? 0;
            if (marker === 0xff) {
                i += 1;
                continue;
            }
            if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
                i += 2;
                continue;
            }
            const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
            if (isSof) return { mediaType: 'image/jpeg', width: be16(bytes, i + 7), height: be16(bytes, i + 5) };
            i += 2 + be16(bytes, i + 2);
        }
        return { mediaType: 'image/jpeg', width: null, height: null };
    }
    return null;
}

/** Bytes of base64 decoded to find an image's header. JPEG's SOF sits after EXIF, rarely past 64 KB. */
const SNIFF_BYTES = 64 * 1024;

// ── refs ────────────────────────────────────────────────────────────────────────────

export type RefStep = readonly [letter: 'c' | 'i' | 'a' | 'o' | 'u' | 'm' | 'l', index: number];

export function formatImageRef(offset: number, steps: readonly RefStep[]): string {
    return [String(offset), ...steps.map(([letter, index]) => `${letter}${index}`)].join('.');
}

const STEP = /^([ciaouml])(\d{1,6})$/;

/** The offset and steps of a ref, or null for anything that is not exactly the grammar above. */
export function parseImageRef(ref: string): { readonly offset: number; readonly steps: readonly RefStep[] } | null {
    if (ref.length > 128) return null;
    const parts = ref.split('.');
    const head = parts.shift();
    if (head === undefined || !/^\d{1,15}$/.test(head) || parts.length === 0 || parts.length > 4) return null;
    const steps: RefStep[] = [];
    for (const part of parts) {
        const m = STEP.exec(part);
        if (m === null) return null;
        steps.push([m[1] as RefStep[0], Number(m[2])]);
    }
    return { offset: Number(head), steps };
}

/** Builds a ref for inline base64. Null when the bytes are not an allowed image type. */
export function imageRefFromBase64(
    offset: number,
    steps: readonly RefStep[],
    base64: string,
    declaredType: string | undefined,
    source: string
): ImageRef | null {
    const info = sniffImage(decodeBase64Prefix(base64, SNIFF_BYTES));
    const mediaType = info?.mediaType ?? (isAllowedImageType(declaredType) ? declaredType : undefined);
    if (mediaType === undefined) return null;
    return {
        ref: formatImageRef(offset, steps),
        mediaType,
        bytes: base64ByteLength(base64),
        width: info?.width ?? null,
        height: info?.height ?? null,
        source
    };
}

const DATA_URL = /^data:([a-z0-9.+/-]+)(;[^,]*)?,/i;

/** Splits a `data:<type>;base64,<data>` URL. Null for anything else (remote URLs included). */
export function parseDataUrl(url: string): { readonly mediaType: string; readonly base64: string } | null {
    const m = DATA_URL.exec(url.slice(0, 256));
    if (m === null || !(m[2] ?? '').toLowerCase().includes(';base64')) return null;
    return { mediaType: (m[1] ?? '').toLowerCase(), base64: url.slice(m[0].length) };
}

export function imageRefFromDataUrl(offset: number, steps: readonly RefStep[], url: string, source: string): ImageRef | null {
    const parsed = parseDataUrl(url);
    return parsed === null ? null : imageRefFromBase64(offset, steps, parsed.base64, parsed.mediaType, source);
}

const EXTENSION_TYPES: Readonly<Record<string, ImageMediaType>> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp'
};

/**
 * A ref to an image that lives in a file the record names (Codex's `local_images`), not in the
 * transcript. Its size is unknown until the daemon reads the file, which it does only after
 * the checks of §4 rule 4.
 */
export function imageRefFromPath(offset: number, steps: readonly RefStep[], path: string, source: string): ImageRef | null {
    const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
    const mediaType = EXTENSION_TYPES[ext];
    if (mediaType === undefined) return null;
    return { ref: formatImageRef(offset, steps), mediaType, bytes: 0, width: null, height: null, source };
}

/** Where a ref's bytes are: inline in the record, or in a file the record names. */
export type LocatedImage =
    | { readonly kind: 'inline'; readonly mediaType: ImageMediaType; readonly base64: string }
    | { readonly kind: 'file'; readonly path: string };

function inlineFromBlock(block: Json | undefined): LocatedImage | null {
    if (block === undefined) return null;
    const type = str(block.type);
    if (type === 'image') {
        const source = obj(block.source);
        if (source !== undefined && str(source.type) === 'base64') {
            const data = str(source.data);
            const info = data === undefined ? null : sniffImage(decodeBase64Prefix(data, SNIFF_BYTES));
            if (data !== undefined && info !== null) return { kind: 'inline', mediaType: info.mediaType, base64: data };
            return null;
        }
        const url = str(block.image_url);
        if (url !== undefined) return inlineFromDataUrl(url);
        return null;
    }
    if (type === 'input_image') {
        const url = str(block.image_url);
        return url === undefined ? null : inlineFromDataUrl(url);
    }
    if (type === 'local_image') {
        const path = str(block.path);
        return path === undefined ? null : { kind: 'file', path };
    }
    return null;
}

function inlineFromDataUrl(url: string): LocatedImage | null {
    const parsed = parseDataUrl(url);
    if (parsed === null) return null;
    const info = sniffImage(decodeBase64Prefix(parsed.base64, SNIFF_BYTES));
    return info === null ? null : { kind: 'inline', mediaType: info.mediaType, base64: parsed.base64 };
}

/**
 * Follows a ref's steps through a parsed record. The media type returned is the one the bytes'
 * magic number says, never the record's claim, so the route can trust it for `content-type`.
 */
export function locateImage(agent: TranscriptAgent, record: unknown, steps: readonly RefStep[]): LocatedImage | null {
    const rec = obj(record);
    if (rec === undefined || steps.length === 0) return null;
    const [first, second] = steps;
    if (first === undefined) return null;
    const at = (list: unknown, index: number): unknown => arr(list)[index];

    if (agent === 'claude') {
        if (first[0] === 'c') {
            const block = obj(at(obj(rec.message)?.content, first[1]));
            if (steps.length === 1) return inlineFromBlock(block);
            if (steps.length === 2 && second?.[0] === 'i' && str(block?.type) === 'tool_result') {
                return inlineFromBlock(obj(at(block?.content, second[1])));
            }
            return null;
        }
        if (first[0] === 'a' && steps.length === 1) return inlineFromBlock(obj(at(obj(rec.attachment)?.prompt, first[1])));
        return null;
    }

    const payload = obj(rec.payload);
    if (payload === undefined || steps.length !== 1) return null;
    switch (first[0]) {
        case 'o':
            return inlineFromBlock(obj(at(payload.output, first[1])));
        case 'c':
            return inlineFromBlock(obj(at(payload.content, first[1])));
        case 'u':
            return inlineFromBlock(obj(at(obj(payload.item)?.content, first[1])));
        case 'm': {
            const url = str(at(payload.images, first[1]));
            return url === undefined ? null : inlineFromDataUrl(url);
        }
        case 'l': {
            const path = str(at(payload.local_images, first[1]));
            return path === undefined ? null : { kind: 'file', path };
        }
        default:
            return null;
    }
}
