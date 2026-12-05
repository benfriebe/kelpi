/**
 * A photo from the phone, made ready for an agent (CHAT-VIEW.md §5.5): upright, no larger than an
 * agent will look at, re-encoded as JPEG, with nothing in the file but its pixels.
 *
 * ## The size: 1568 px on the long edge, JPEG at 0.85
 *
 * The photo is read by a model, and a model is charged for it: an image costs about
 * `width × height / 750` tokens. Claude's high-resolution models (Opus 4.7 and later, Sonnet 5) read
 * up to 2576 px on the long edge and 3.75 megapixels; Opus 4.6, Sonnet 4.6 and older stop at 1568
 * px and about 1.15 megapixels and scale anything larger down first. A 12 MP phone photo (4032 ×
 * 3024) therefore lands as ~4,800 image tokens on a high-resolution model and is scaled down on an
 * older one. At 1568 × 1176 it is ~2,460 tokens: half the tokens on every turn that photo stays in
 * the conversation, half the upload on a phone's link, and still sharper than any older Claude
 * reads. Text in a photo of a whiteboard or a screen stays legible at that size (an iPhone
 * screenshot keeps 61% of its pixels on the long edge, which puts body text at about 30 px).
 * Codex's models read a high-detail image at most 768 px on its short side, so 1568 costs Codex
 * nothing either. A person who needs the full resolution has ⌘V on the Mac.
 *
 * JPEG for everything, a screenshot included: a PNG screenshot of a phone is several megabytes,
 * JPEG at 0.85 keeps text clean at this size, and one format makes the daemon's check (a JPEG's
 * magic number) the only one. A transparent PNG is laid on white.
 *
 * ## Location and every other piece of metadata
 *
 * The photo is drawn into a canvas and the canvas is encoded: a canvas holds pixels, so the file
 * that comes out carries no EXIF (no GPS position, no camera, no time). Then `jpeg.ts`
 * `stripJpegMetadata` walks the result and removes any APP segment but a JFIF header and any
 * comment, so that holds whatever a browser's encoder ever decides to write. The phone lane
 * (`phone-chat-attach`) sends a synthetic photo with GPS tags through this in a real Chromium and
 * reads the file the Mac wrote.
 *
 * ## Orientation, before the metadata goes
 *
 * A phone stores a portrait photo sideways with an EXIF orientation. Once EXIF is stripped the tag
 * is gone, so the pixels themselves must be turned first. Browsers decode with the orientation
 * applied (`image-orientation: from-image` is the default everywhere now), and this checks rather
 * than trusts: a rotated photo whose decoded size is its stored size was not turned, and a tiny
 * probe (`decoderOrients`) answers for flips, where the size says nothing. Whatever the decoder
 * left undone is done with a canvas transform (`orientationMatrix`).
 */

import { insertExif, isJpeg, readJpegOrientation, readJpegSize, stripJpegMetadata } from './jpeg';

/** The long edge a photo is scaled to (see the header). */
export const PHOTO_LONG_EDGE = 1568;
export const PHOTO_JPEG_QUALITY = 0.85;
/** A chip's thumbnail: kept with the draft, so a reload has it (§5.5, "a 20 KB thumbnail"). */
export const THUMB_LONG_EDGE = 160;
export const THUMB_MAX_CHARS = 20_000;
const THUMB_QUALITIES = [0.72, 0.5, 0.35] as const;
/** A file larger than this is refused before it is decoded: a phone's memory, not the daemon's limit. */
export const PHOTO_MAX_INPUT_BYTES = 80 * 1024 * 1024;

export class PhotoError extends Error {}

export interface Size {
    readonly width: number;
    readonly height: number;
}

/** `width × height` scaled down (never up) so its long edge is at most `max`. */
export function fitWithin(width: number, height: number, max: number): Size {
    const scale = Math.min(1, max / Math.max(width, height, 1));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The upright size of an image stored at `width × height` with EXIF orientation `orientation`. */
export function orientedSize(width: number, height: number, orientation: number): Size {
    return orientation >= 5 && orientation <= 8 ? { width: height, height: width } : { width, height };
}

/** A 2D affine transform, as `CanvasRenderingContext2D.setTransform(a, b, c, d, e, f)` takes it. */
export type Matrix = readonly [number, number, number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/**
 * The transform that draws an image stored at `width × height` upright into a canvas of its
 * oriented size, per the EXIF orientations: 2 mirrors, 3 turns half way, 4 flips, 5 transposes,
 * 6 turns a quarter clockwise, 7 transverses, 8 turns a quarter anticlockwise.
 */
export function orientationMatrix(orientation: number, width: number, height: number): Matrix {
    switch (orientation) {
        case 2:
            return [-1, 0, 0, 1, width, 0];
        case 3:
            return [-1, 0, 0, -1, width, height];
        case 4:
            return [1, 0, 0, -1, 0, height];
        case 5:
            return [0, 1, 1, 0, 0, 0];
        case 6:
            return [0, 1, -1, 0, height, 0];
        case 7:
            return [0, -1, -1, 0, height, width];
        case 8:
            return [0, -1, 1, 0, 0, width];
        default:
            return IDENTITY;
    }
}

/** How to draw a decoded image into the canvas that is encoded. */
export interface RenderPlan {
    readonly canvas: Size;
    readonly matrix: Matrix;
    /** The size the decoded image is drawn at, in its own (untransformed) coordinates. */
    readonly draw: Size;
    readonly quality: number;
}

/**
 * The plan for an image the decoder handed over at `decoded`, whose file says `orientation`:
 * `applied` is whether the decoder already turned it.
 */
export function planRender(decoded: Size, orientation: number, applied: boolean, maxEdge: number, quality: number): RenderPlan {
    const turn = applied ? 1 : orientation;
    const upright = orientedSize(decoded.width, decoded.height, turn);
    const scale = Math.min(1, maxEdge / Math.max(upright.width, upright.height, 1));
    const draw = { width: Math.max(1, Math.round(decoded.width * scale)), height: Math.max(1, Math.round(decoded.height * scale)) };
    const canvas = orientedSize(draw.width, draw.height, turn);
    return { canvas, matrix: orientationMatrix(turn, draw.width, draw.height), draw, quality };
}

/**
 * Whether the decoder already applied the orientation, judged from the sizes where they can say:
 * a quarter turn swaps width and height, so a non-square photo decoded at its stored size was not
 * turned and one decoded at the swapped size was. Null where only the probe can tell (a flip, a
 * half turn, a square photo, no orientation to apply).
 */
export function orientationAppliedFromSizes(stored: Size | null, decoded: Size, orientation: number): boolean | null {
    if (orientation < 5 || orientation > 8 || stored === null || stored.width === stored.height) return null;
    if (decoded.width === stored.height && decoded.height === stored.width) return true;
    if (decoded.width === stored.width && decoded.height === stored.height) return false;
    return null;
}

export interface DecodedImage extends Size {
    /** What the graphics draws from. */
    readonly source: unknown;
    close(): void;
}

/** The browser's part, behind a seam so the pipeline is tested without a canvas. */
export interface PhotoGraphics {
    /** Decode as the browser draws it (with whatever orientation it applies by itself). */
    decode(blob: Blob): Promise<DecodedImage>;
    /** Whether `decode` applies a JPEG's EXIF orientation. Asked once per page. */
    decoderOrients(): Promise<boolean>;
    /** Draw into a canvas by the plan and encode it as JPEG. */
    render(image: DecodedImage, plan: RenderPlan): Promise<Blob>;
}

export interface PreparedPhoto {
    /** The JPEG to upload: upright, at most `PHOTO_LONG_EDGE` on its long edge, no metadata. */
    readonly jpeg: Uint8Array;
    readonly width: number;
    readonly height: number;
    /** A small JPEG as a data URL, at most `THUMB_MAX_CHARS` characters, for the chip and the bubble. */
    readonly thumb: string;
}

/** A blob's bytes; through a `FileReader` where `Blob.arrayBuffer` is missing (Safari before 14). */
export async function bytesOf(blob: Blob): Promise<Uint8Array> {
    if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer());
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
        reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
        reader.readAsArrayBuffer(blob);
    });
}

function base64Of(bytes: Uint8Array): string {
    let binary = '';
    for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    return btoa(binary);
}

/** Decode, turn upright, scale, encode, strip: one photo ready to upload, and its thumbnail. */
export async function preparePhoto(file: Blob, graphics: PhotoGraphics): Promise<PreparedPhoto> {
    if (file.size > PHOTO_MAX_INPUT_BYTES) throw new PhotoError('This file is too large to attach.');
    const source = await bytesOf(file);
    const jpegSource = isJpeg(source);
    const orientation = jpegSource ? readJpegOrientation(source) : 1;
    let image: DecodedImage;
    try {
        image = await graphics.decode(file);
    } catch (error) {
        throw new PhotoError(`This photo couldn't be read on the phone (${describeUnreadable(file, error)}).`);
    }
    try {
        let applied = true;
        if (orientation !== 1) {
            applied = orientationAppliedFromSizes(jpegSource ? readJpegSize(source) : null, image, orientation) ?? (await graphics.decoderOrients());
        }
        const plan = planRender(image, orientation, applied, PHOTO_LONG_EDGE, PHOTO_JPEG_QUALITY);
        const encoded = await bytesOf(await graphics.render(image, plan));
        const jpeg = stripJpegMetadata(encoded);
        if (jpeg === null) throw new PhotoError("This photo couldn't be prepared on the phone.");
        let thumb = '';
        for (const quality of THUMB_QUALITIES) {
            const small = stripJpegMetadata(await bytesOf(await graphics.render(image, planRender(image, orientation, applied, THUMB_LONG_EDGE, quality))));
            thumb = small === null ? '' : `data:image/jpeg;base64,${base64Of(small)}`;
            if (thumb.length <= THUMB_MAX_CHARS) break;
        }
        if (thumb.length > THUMB_MAX_CHARS) thumb = '';
        return { jpeg, width: plan.canvas.width, height: plan.canvas.height, thumb };
    } finally {
        image.close();
    }
}

/** Base64 for the wire (`paste-image`'s `data`). */
export function base64Bytes(bytes: Uint8Array): string {
    return base64Of(bytes);
}

// ── the browser's graphics ────────────────────────────────────────────────────────────

function canvasBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob === null ? reject(new PhotoError("This photo couldn't be encoded on the phone.")) : resolve(blob)), 'image/jpeg', quality);
    });
}

/**
 * The width a photo is decoded at when its full size will not decode. Chrome on Android refuses
 * a full-size decode of a very large photo (a Pixel's 50 MP shot is 200 MB of pixels) for memory,
 * and both the bitmap path and the image element fail the same way (device round, 2026-12-05:
 * "This photo couldn't be read on the phone"). `createImageBitmap` with a resize decodes straight
 * to the smaller size instead. 2048 is above `PHOTO_LONG_EDGE` for any aspect, so nothing that
 * reaches the agent is lost; only the width is given, so the decoder keeps the aspect itself.
 */
export const PHOTO_FALLBACK_DECODE_WIDTH = 2048;

/** What a photo that would not decode was, in words for the chip: its type, size and the decoder's reason. */
export function describeUnreadable(file: Blob, error: unknown): string {
    const type = file.type === '' ? 'unknown type' : file.type;
    const megabytes = (file.size / (1024 * 1024)).toFixed(1);
    const reason = error instanceof Error && error.name !== '' && error.name !== 'Error' ? `, ${error.name}` : '';
    return `${type}, ${megabytes} MB${reason}`;
}

async function decodeInBrowser(blob: Blob): Promise<DecodedImage> {
    const make = (globalThis as { createImageBitmap?: (blob: Blob, options?: Record<string, unknown>) => Promise<ImageBitmap> }).createImageBitmap;
    if (make !== undefined) {
        try {
            const bitmap = await make(blob, { imageOrientation: 'from-image' });
            return { width: bitmap.width, height: bitmap.height, source: bitmap, close: () => bitmap.close() };
        } catch {
            // A format the bitmap path does not take (HEIC on some Safaris): the image element does.
        }
    }
    const url = URL.createObjectURL(blob);
    let last: unknown = null;
    try {
        const image = new Image();
        image.decoding = 'async';
        image.src = url;
        await image.decode();
        return { width: image.naturalWidth, height: image.naturalHeight, source: image, close: () => URL.revokeObjectURL(url) };
    } catch (error) {
        URL.revokeObjectURL(url);
        last = error;
    }
    // Too large to decode at full size: decode straight to a smaller one (see PHOTO_FALLBACK_DECODE_WIDTH).
    // The orientation is applied as the full path applies it, so the probe in `decoderOrients` still holds.
    if (make !== undefined) {
        const bitmap = await make(blob, { imageOrientation: 'from-image', resizeWidth: PHOTO_FALLBACK_DECODE_WIDTH, resizeQuality: 'high' });
        return { width: bitmap.width, height: bitmap.height, source: bitmap, close: () => bitmap.close() };
    }
    throw last;
}

async function renderInBrowser(image: DecodedImage, plan: RenderPlan): Promise<Blob> {
    const canvas = document.createElement('canvas');
    canvas.width = plan.canvas.width;
    canvas.height = plan.canvas.height;
    const context = canvas.getContext('2d');
    if (context === null) throw new PhotoError("This photo couldn't be prepared on the phone.");
    // White under a transparent PNG: JPEG has no alpha, and black would be the default.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.setTransform(...plan.matrix);
    context.drawImage(image.source as CanvasImageSource, 0, 0, plan.draw.width, plan.draw.height);
    try {
        return await canvasBlob(canvas, plan.quality);
    } finally {
        // iOS holds canvas memory until the element is collected; a zero size lets it go now.
        canvas.width = 0;
        canvas.height = 0;
    }
}

let probe: Promise<boolean> | null = null;

/**
 * Two pixels wide, one tall, stored with orientation 6: a decoder that applies EXIF hands back one
 * wide and two tall. Made here rather than shipped as bytes, with the same encoder and decoder the
 * photos go through.
 */
async function probeDecoder(): Promise<boolean> {
    try {
        const canvas = document.createElement('canvas');
        canvas.width = 2;
        canvas.height = 1;
        const plain = await bytesOf(await canvasBlob(canvas, 0.9));
        const turned = insertExif(plain, { orientation: 6 });
        const image = await decodeInBrowser(new Blob([turned.slice().buffer], { type: 'image/jpeg' }));
        image.close();
        return image.width === 1 && image.height === 2;
    } catch {
        // Every browser Kelpi runs in applies it; a probe that cannot run says so too.
        return true;
    }
}

export function browserGraphics(): PhotoGraphics {
    return {
        decode: decodeInBrowser,
        decoderOrients: () => {
            probe ??= probeDecoder();
            return probe;
        },
        render: renderInBrowser
    };
}
