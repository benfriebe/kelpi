import { describe, expect, it } from 'vitest';

import { exifSegment, insertExif, jpegIsClean, jpegMetadata, jpegSegments, readJpegOrientation, readJpegSize, stripJpegMetadata } from './jpeg';
import { PHOTO_MAKE, baseJpeg, containsBytes, phonePhoto } from './testing';

/** The bytes from the frame header on: what the strip must leave exactly as it was. */
function fromFrame(bytes: Uint8Array): Uint8Array {
    const sof = (jpegSegments(bytes) ?? []).find((segment) => segment.marker === 0xc0 || segment.marker === 0xc2);
    if (sof === undefined) throw new Error('no frame header');
    return bytes.subarray(sof.start);
}

describe('reading a JPEG', () => {
    it("reads the fixture's size from its frame header, and no orientation", () => {
        expect(readJpegSize(baseJpeg())).toEqual({ width: 6, height: 4 });
        expect(readJpegOrientation(baseJpeg())).toBe(1);
    });

    it('reads the orientation a phone wrote, in either byte order', () => {
        for (const orientation of [1, 2, 3, 4, 5, 6, 7, 8]) expect(readJpegOrientation(phonePhoto(orientation))).toBe(orientation);
        // A little-endian TIFF, as some cameras write it, built by hand: II, 42, IFD0 at 8, one entry.
        const tiff = [0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0];
        const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
        const base = baseJpeg();
        const little = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, payload.length + 2, ...payload, ...base.subarray(2)]);
        expect(readJpegOrientation(little)).toBe(8);
    });

    it('says what metadata a phone photo carries: EXIF with GPS, and the other APP segments', () => {
        const found = jpegMetadata(phonePhoto());
        expect(found.exif).toBe(true);
        expect(found.gps).toBe(true);
        // sips's Photoshop block (APP13) at least.
        expect(found.otherApp).toBeGreaterThanOrEqual(1);
        expect(jpegIsClean(phonePhoto())).toBe(false);
    });

    it('treats what is not a JPEG as nothing to read', () => {
        expect(jpegSegments(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
        expect(readJpegOrientation(new Uint8Array([1, 2, 3]))).toBe(1);
        expect(readJpegSize(new Uint8Array(0))).toBeNull();
        // Cut off inside a segment.
        expect(jpegSegments(phonePhoto().subarray(0, 40))).toBeNull();
    });
});

describe('stripping the metadata', () => {
    it('removes the location and every other piece of metadata, and keeps the image byte for byte', () => {
        const photo = phonePhoto();
        // The fixture really does carry a position: the GPS IFD and its references.
        expect(jpegMetadata(photo).gps).toBe(true);
        expect(containsBytes(photo, PHOTO_MAKE)).toBe(true);

        const clean = stripJpegMetadata(photo);
        expect(clean).not.toBeNull();
        const out = clean as Uint8Array;
        expect(jpegMetadata(out)).toEqual({ exif: false, gps: false, otherApp: 0, comments: 0 });
        expect(jpegIsClean(out)).toBe(true);
        expect(containsBytes(out, 'Exif')).toBe(false);
        expect(containsBytes(out, PHOTO_MAKE)).toBe(false);
        expect(containsBytes(out, 'Photoshop')).toBe(false);
        expect(readJpegOrientation(out)).toBe(1);
        // A JFIF header stays (it holds no metadata, only the pixel density).
        expect(jpegSegments(out)?.[0]?.marker).toBe(0xe0);
        // The frame, its tables and the scan are untouched.
        expect(Array.from(fromFrame(out))).toEqual(Array.from(fromFrame(photo)));
        expect(readJpegSize(out)).toEqual({ width: 6, height: 4 });
        expect(out.length).toBeLessThan(photo.length);
    });

    it('drops comments, XMP and ICC segments too, and steps over fill bytes', () => {
        const base = baseJpeg();
        const segment = (marker: number, text: string): number[] => [0xff, marker, 0, text.length + 2, ...[...text].map((character) => character.charCodeAt(0))];
        const extra = [
            ...segment(0xfe, 'shot on a walk'),
            ...segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>'),
            ...segment(0xe2, 'ICC_PROFILE\0\x01\x01'),
            // Fill bytes before a marker are legal.
            0xff,
            ...segment(0xeb, 'JP\0JUMB')
        ];
        const bytes = new Uint8Array([...base.subarray(0, 2), ...extra, ...base.subarray(2)]);
        expect(jpegMetadata(bytes).comments).toBe(1);
        const out = stripJpegMetadata(bytes) as Uint8Array;
        expect(jpegIsClean(out)).toBe(true);
        expect(containsBytes(out, 'shot on a walk')).toBe(false);
        expect(containsBytes(out, 'xmpmeta')).toBe(false);
        expect(Array.from(fromFrame(out))).toEqual(Array.from(fromFrame(base)));
    });

    it('refuses what it cannot walk rather than pass it on unchecked', () => {
        expect(stripJpegMetadata(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBeNull();
        expect(stripJpegMetadata(phonePhoto().subarray(0, 120))).toBeNull();
    });
});

describe('writing EXIF (the decoder probe and the fixtures)', () => {
    it('writes a segment the reader reads back', () => {
        const segment = exifSegment({ orientation: 3 });
        expect(segment[0]).toBe(0xff);
        expect(segment[1]).toBe(0xe1);
        expect((segment[2] ?? 0) * 256 + (segment[3] ?? 0)).toBe(segment.length - 2);
        expect(readJpegOrientation(insertExif(baseJpeg(), { orientation: 3 }))).toBe(3);
        expect(() => insertExif(new Uint8Array([1, 2, 3]), { orientation: 6 })).toThrow();
    });
});
