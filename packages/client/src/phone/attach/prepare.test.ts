import { describe, expect, it, vi } from 'vitest';

import { jpegIsClean, readJpegSize } from './jpeg';
import {
    IDENTITY,
    PHOTO_LONG_EDGE,
    PhotoError,
    THUMB_LONG_EDGE,
    THUMB_MAX_CHARS,
    describeUnreadable,
    fitWithin,
    orientationAppliedFromSizes,
    orientationMatrix,
    orientedSize,
    planRender,
    preparePhoto,
    type DecodedImage,
    type Matrix,
    type PhotoGraphics,
    type RenderPlan
} from './prepare';
import { phonePhoto } from './testing';

function apply(matrix: Matrix, x: number, y: number): [number, number] {
    const [a, b, c, d, e, f] = matrix;
    return [a * x + c * y + e, b * x + d * y + f];
}

/**
 * Where the stored pixel at column x, row y of a W × H image shows when the photo is viewed, per
 * the EXIF definition of each orientation (which edge the stored 0th row and 0th column are).
 */
function displayed(orientation: number, x: number, y: number, w: number, h: number): [number, number] {
    switch (orientation) {
        case 2:
            return [w - 1 - x, y];
        case 3:
            return [w - 1 - x, h - 1 - y];
        case 4:
            return [x, h - 1 - y];
        case 5:
            return [y, x];
        case 6:
            return [h - 1 - y, x];
        case 7:
            return [h - 1 - y, w - 1 - x];
        case 8:
            return [y, w - 1 - x];
        default:
            return [x, y];
    }
}

describe('the size a photo is sent at', () => {
    it('brings a phone photo down to 1568 on its long edge, either way up, and never enlarges', () => {
        expect(PHOTO_LONG_EDGE).toBe(1568);
        expect(fitWithin(4032, 3024, PHOTO_LONG_EDGE)).toEqual({ width: 1568, height: 1176 });
        expect(fitWithin(3024, 4032, PHOTO_LONG_EDGE)).toEqual({ width: 1176, height: 1568 });
        // An iPhone screenshot.
        expect(fitWithin(1179, 2556, PHOTO_LONG_EDGE)).toEqual({ width: 723, height: 1568 });
        expect(fitWithin(800, 600, PHOTO_LONG_EDGE)).toEqual({ width: 800, height: 600 });
        // A sliver keeps at least a pixel.
        expect(fitWithin(1, 40_000, PHOTO_LONG_EDGE)).toEqual({ width: 1, height: 1568 });
    });

    it("costs about half a high-resolution model's tokens for a 12 MP photo (w × h / 750)", () => {
        const sent = fitWithin(4032, 3024, PHOTO_LONG_EDGE);
        const tokens = (sent.width * sent.height) / 750;
        expect(Math.round(tokens)).toBe(2459);
        // The high-resolution maximum: 3.75 MP.
        expect(tokens / (3_750_000 / 750)).toBeLessThan(0.5);
    });
});

describe('orientation', () => {
    it('turns every EXIF orientation upright, pixel for pixel', () => {
        const w = 3;
        const h = 2;
        for (const orientation of [1, 2, 3, 4, 5, 6, 7, 8]) {
            const matrix = orientationMatrix(orientation, w, h);
            const upright = orientedSize(w, h, orientation);
            for (let y = 0; y < h; y += 1) {
                for (let x = 0; x < w; x += 1) {
                    // A pixel's centre lands on the centre of the pixel the orientation names.
                    const [X, Y] = apply(matrix, x + 0.5, y + 0.5);
                    const [ex, ey] = displayed(orientation, x, y, w, h);
                    expect([orientation, X - 0.5, Y - 0.5]).toEqual([orientation, ex, ey]);
                    expect(X).toBeGreaterThan(0);
                    expect(X).toBeLessThan(upright.width);
                    expect(Y).toBeLessThan(upright.height);
                }
            }
        }
    });

    it('swaps width and height for the quarter turns', () => {
        expect(orientedSize(4032, 3024, 6)).toEqual({ width: 3024, height: 4032 });
        expect(orientedSize(4032, 3024, 3)).toEqual({ width: 4032, height: 3024 });
    });

    it('plans a sideways phone photo upright, scaled, when the decoder left it sideways', () => {
        const plan = planRender({ width: 4032, height: 3024 }, 6, false, PHOTO_LONG_EDGE, 0.85);
        expect(plan.canvas).toEqual({ width: 1176, height: 1568 });
        expect(plan.draw).toEqual({ width: 1568, height: 1176 });
        expect(plan.matrix).toEqual(orientationMatrix(6, 1568, 1176));
        expect(plan.quality).toBe(0.85);
    });

    it('draws as decoded when the decoder already turned it', () => {
        const plan = planRender({ width: 3024, height: 4032 }, 6, true, PHOTO_LONG_EDGE, 0.85);
        expect(plan.canvas).toEqual({ width: 1176, height: 1568 });
        expect(plan.matrix).toEqual(IDENTITY);
    });

    it('tells from the sizes whether a quarter turn was applied, and leaves flips to the probe', () => {
        const stored = { width: 6, height: 4 };
        expect(orientationAppliedFromSizes(stored, { width: 4, height: 6 }, 6)).toBe(true);
        expect(orientationAppliedFromSizes(stored, { width: 6, height: 4 }, 6)).toBe(false);
        expect(orientationAppliedFromSizes(stored, { width: 6, height: 4 }, 3)).toBeNull();
        expect(orientationAppliedFromSizes({ width: 5, height: 5 }, { width: 5, height: 5 }, 8)).toBeNull();
        expect(orientationAppliedFromSizes(null, { width: 4, height: 6 }, 6)).toBeNull();
    });
});

/**
 * Graphics that record what the pipeline asked for. `render` hands back `encoded`, by default
 * the GPS-tagged photo itself: an encoder that copied the source's EXIF, which no browser's does,
 * so the strip is what has to keep the position off the Mac.
 */
function fakeGraphics(decoded: { width: number; height: number }, options: { orients?: boolean; encoded?: Uint8Array; failDecode?: boolean } = {}) {
    const plans: RenderPlan[] = [];
    const closed = vi.fn();
    const probe = vi.fn(async () => options.orients ?? true);
    const graphics: PhotoGraphics = {
        decode: async () => {
            if (options.failDecode === true) throw new Error('cannot decode');
            return { ...decoded, source: 'bitmap', close: closed } satisfies DecodedImage;
        },
        decoderOrients: probe,
        render: async (_image, plan) => {
            plans.push(plan);
            return new Blob([(options.encoded ?? phonePhoto()).slice().buffer], { type: 'image/jpeg' });
        }
    };
    return { graphics, plans, closed, probe };
}

const photoFile = (bytes: Uint8Array): Blob => new Blob([bytes.slice().buffer], { type: 'image/jpeg' });

describe('preparing a photo', () => {
    it('turns a sideways phone photo upright when the decoder did not, and sends no location', async () => {
        // Stored 6 × 4 with orientation 6; this decoder hands it over as stored.
        const fake = fakeGraphics({ width: 6, height: 4 });
        const prepared = await preparePhoto(photoFile(phonePhoto(6)), fake.graphics);
        expect(fake.plans[0]?.canvas).toEqual({ width: 4, height: 6 });
        expect(fake.plans[0]?.matrix).toEqual(orientationMatrix(6, 6, 4));
        // The sizes said it all; the probe was never asked.
        expect(fake.probe).not.toHaveBeenCalled();
        expect({ width: prepared.width, height: prepared.height }).toEqual({ width: 4, height: 6 });
        expect(jpegIsClean(prepared.jpeg)).toBe(true);
        expect(readJpegSize(prepared.jpeg)).toEqual({ width: 6, height: 4 });
        expect(fake.closed).toHaveBeenCalledTimes(1);
    });

    it('draws it as decoded when the decoder turned it already', async () => {
        const fake = fakeGraphics({ width: 4, height: 6 });
        await preparePhoto(photoFile(phonePhoto(6)), fake.graphics);
        expect(fake.plans[0]?.matrix).toEqual(IDENTITY);
        expect(fake.plans[0]?.canvas).toEqual({ width: 4, height: 6 });
    });

    it('asks the probe about a flip, and mirrors only where the decoder does not', async () => {
        const applies = fakeGraphics({ width: 6, height: 4 }, { orients: true });
        await preparePhoto(photoFile(phonePhoto(2)), applies.graphics);
        expect(applies.probe).toHaveBeenCalledTimes(1);
        expect(applies.plans[0]?.matrix).toEqual(IDENTITY);

        const ignores = fakeGraphics({ width: 6, height: 4 }, { orients: false });
        await preparePhoto(photoFile(phonePhoto(2)), ignores.graphics);
        expect(ignores.plans[0]?.matrix).toEqual(orientationMatrix(2, 6, 4));
    });

    it('scales a 12 MP photo to 1568 and makes a thumbnail under 20 KB', async () => {
        const fake = fakeGraphics({ width: 4032, height: 3024 });
        const prepared = await preparePhoto(photoFile(phonePhoto(1)), fake.graphics);
        expect(fake.plans[0]).toMatchObject({ canvas: { width: 1568, height: 1176 }, draw: { width: 1568, height: 1176 }, quality: 0.85 });
        expect(fake.plans[1]?.canvas).toEqual({ width: THUMB_LONG_EDGE, height: 120 });
        expect(prepared.thumb.startsWith('data:image/jpeg;base64,')).toBe(true);
        expect(prepared.thumb.length).toBeLessThanOrEqual(THUMB_MAX_CHARS);
        // The thumbnail is stripped as well: it is kept in the draft and shown in the chat.
        const thumbBytes = Uint8Array.from(atob(prepared.thumb.slice('data:image/jpeg;base64,'.length)), (character) => character.charCodeAt(0));
        expect(jpegIsClean(thumbBytes)).toBe(true);
    });

    it('takes a PNG (a screenshot) through the same path, as JPEG', async () => {
        const fake = fakeGraphics({ width: 1179, height: 2556 });
        const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer], { type: 'image/png' });
        const prepared = await preparePhoto(png, fake.graphics);
        expect(fake.plans[0]?.canvas).toEqual({ width: 723, height: 1568 });
        expect(jpegIsClean(prepared.jpeg)).toBe(true);
    });

    it('says so when a photo cannot be read, or is too large to try', async () => {
        const fake = fakeGraphics({ width: 1, height: 1 }, { failDecode: true });
        await expect(preparePhoto(photoFile(phonePhoto()), fake.graphics)).rejects.toBeInstanceOf(PhotoError);
        // The chip says what the file was, so a device report names the format and size.
        await expect(preparePhoto(photoFile(phonePhoto()), fake.graphics)).rejects.toThrow(/couldn't be read on the phone \(image\/jpeg, \d+\.\d MB\)/);
        const huge = { size: 81 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(0) } as unknown as Blob;
        await expect(preparePhoto(huge, fake.graphics)).rejects.toThrow(/too large/);
    });

    it('refuses an encoder result it cannot check', async () => {
        const fake = fakeGraphics({ width: 6, height: 4 }, { encoded: new Uint8Array([1, 2, 3, 4]) });
        await expect(preparePhoto(photoFile(phonePhoto()), fake.graphics)).rejects.toBeInstanceOf(PhotoError);
        expect(fake.closed).toHaveBeenCalledTimes(1);
    });
});

describe('describeUnreadable', () => {
    it('names the type, the size and a named decoder error', () => {
        const heic = { type: 'image/heic', size: 3.2 * 1024 * 1024 } as Blob;
        const named = Object.assign(new Error('The source image could not be decoded.'), { name: 'EncodingError' });
        expect(describeUnreadable(heic, named)).toBe('image/heic, 3.2 MB, EncodingError');
        expect(describeUnreadable({ type: '', size: 0 } as Blob, new Error('x'))).toBe('unknown type, 0.0 MB');
    });
});
