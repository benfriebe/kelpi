/**
 * JPEG at the byte level, for the composer's photo attachments (CHAT-VIEW.md §5.5): read a photo's
 * EXIF orientation and pixel size, say what metadata a file carries, and strip all of it.
 *
 * Why a byte-level strip when the canvas re-encode already drops EXIF: the re-encode is what
 * removes a photo's location (a canvas holds pixels, and no browser's encoder copies the source's
 * EXIF into `toBlob`), and the phone lane proves that in a real Chromium. But "the browser never
 * does" is a promise about every browser, forever; this pass makes it a property of Kelpi's own
 * code, checked by a unit test on a fixture that carries GPS tags. It keeps the image data byte for
 * byte (the scan, its tables, the frame header) and drops every APP segment except a JFIF header,
 * and every comment: EXIF (location, camera, time), XMP, ICC profiles, Photoshop IRBs, MPF.
 *
 * Also here: `insertExif`, which writes an EXIF segment. The photo pipeline uses it once, to make
 * a two-pixel probe that tells whether this browser's decoder applies EXIF orientation by itself
 * (`prepare.ts`); the tests and the phone lane use it to make synthetic photos with GPS tags.
 */

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const APP0 = 0xe0;
const APP1 = 0xe1;
const APP15 = 0xef;
const COM = 0xfe;

/** One marker segment before the scan: its marker byte and where its payload sits. */
export interface JpegSegment {
    readonly marker: number;
    /** Offset of the 0xFF that starts the marker. */
    readonly start: number;
    /** Offset of the payload (after the two length bytes). */
    readonly payload: number;
    /** Offset just past the segment. */
    readonly end: number;
}

export function isJpeg(bytes: Uint8Array): boolean {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === SOI && bytes[2] === 0xff;
}

/** Markers with no length: TEM and the restart markers. */
function standalone(marker: number): boolean {
    return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);
}

/**
 * The segments from SOI up to and including SOS (whose header ends where the scan's data starts).
 * Null for anything that is not a well-formed JPEG header: the caller then leaves the file alone.
 */
export function jpegSegments(bytes: Uint8Array): JpegSegment[] | null {
    if (!isJpeg(bytes)) return null;
    const segments: JpegSegment[] = [];
    let at = 2;
    while (at < bytes.length) {
        if (bytes[at] !== 0xff) return null;
        // Fill bytes: any number of 0xFF may come before a marker.
        let markerAt = at;
        while (markerAt + 1 < bytes.length && bytes[markerAt + 1] === 0xff) markerAt += 1;
        const marker = bytes[markerAt + 1];
        if (marker === undefined) return null;
        if (marker === EOI) return segments;
        if (standalone(marker)) {
            at = markerAt + 2;
            continue;
        }
        const high = bytes[markerAt + 2];
        const low = bytes[markerAt + 3];
        if (high === undefined || low === undefined) return null;
        const length = (high << 8) | low;
        if (length < 2) return null;
        const end = markerAt + 2 + length;
        if (end > bytes.length) return null;
        segments.push({ marker, start: at, payload: markerAt + 4, end });
        if (marker === SOS) return segments;
        at = end;
    }
    return null;
}

function ascii(bytes: Uint8Array, at: number, text: string): boolean {
    for (let index = 0; index < text.length; index += 1) {
        if (bytes[at + index] !== text.charCodeAt(index)) return false;
    }
    return true;
}

/** The TIFF block inside an APP1 Exif segment: `Exif\0\0` then the TIFF header. */
function exifTiff(bytes: Uint8Array, segments: readonly JpegSegment[]): { start: number; end: number } | null {
    for (const segment of segments) {
        if (segment.marker === APP1 && ascii(bytes, segment.payload, 'Exif\0\0')) return { start: segment.payload + 6, end: segment.end };
    }
    return null;
}

interface TiffReader {
    u16(at: number): number;
    u32(at: number): number;
}

function tiffReader(bytes: Uint8Array, start: number, end: number): { read: TiffReader; ifd0: number } | null {
    if (end - start < 8) return null;
    const little = ascii(bytes, start, 'II');
    if (!little && !ascii(bytes, start, 'MM')) return null;
    const at = (offset: number): number => {
        const value = bytes[start + offset];
        if (value === undefined || start + offset >= end) throw new RangeError('outside the TIFF block');
        return value;
    };
    const read: TiffReader = {
        u16: (offset) => (little ? at(offset) | (at(offset + 1) << 8) : (at(offset) << 8) | at(offset + 1)),
        u32: (offset) =>
            little
                ? (at(offset) | (at(offset + 1) << 8) | (at(offset + 2) << 16) | (at(offset + 3) << 24)) >>> 0
                : ((at(offset) << 24) | (at(offset + 1) << 16) | (at(offset + 2) << 8) | at(offset + 3)) >>> 0
    };
    if (read.u16(2) !== 42) return null;
    return { read, ifd0: read.u32(4) };
}

/** IFD0's entries, as tag to the offset of the entry's 12 bytes. */
function ifdEntries(read: TiffReader, ifd: number): Map<number, number> {
    const entries = new Map<number, number>();
    const count = read.u16(ifd);
    for (let index = 0; index < count && index < 512; index += 1) {
        const entry = ifd + 2 + index * 12;
        entries.set(read.u16(entry), entry);
    }
    return entries;
}

const TAG_ORIENTATION = 0x0112;
const TAG_GPS = 0x8825;

/**
 * The EXIF orientation (1 to 8), or 1 when there is none or it cannot be read: 1 is "as stored",
 * which is what a file without the tag means.
 */
export function readJpegOrientation(bytes: Uint8Array): number {
    const segments = jpegSegments(bytes);
    if (segments === null) return 1;
    const tiff = exifTiff(bytes, segments);
    if (tiff === null) return 1;
    try {
        const reader = tiffReader(bytes, tiff.start, tiff.end);
        if (reader === null) return 1;
        const entry = ifdEntries(reader.read, reader.ifd0).get(TAG_ORIENTATION);
        if (entry === undefined) return 1;
        const value = reader.read.u16(entry + 8);
        return value >= 1 && value <= 8 ? value : 1;
    } catch {
        return 1;
    }
}

/** The frame's stored size (before any orientation), from its SOF header; null when there is none. */
export function readJpegSize(bytes: Uint8Array): { width: number; height: number } | null {
    const segments = jpegSegments(bytes);
    if (segments === null) return null;
    for (const segment of segments) {
        const marker = segment.marker;
        // SOF0 to SOF15, less DHT (C4), JPG (C8) and DAC (CC).
        if (marker < 0xc0 || marker > 0xcf || marker === 0xc4 || marker === 0xc8 || marker === 0xcc) continue;
        const at = segment.payload;
        const height = ((bytes[at + 1] ?? 0) << 8) | (bytes[at + 2] ?? 0);
        const width = ((bytes[at + 3] ?? 0) << 8) | (bytes[at + 4] ?? 0);
        return width > 0 && height > 0 ? { width, height } : null;
    }
    return null;
}

/** What a JPEG says about itself beyond its pixels. */
export interface JpegMetadata {
    /** An APP1 Exif segment. */
    readonly exif: boolean;
    /** The Exif names a GPS block (the GPSInfo tag), or the file holds the bytes `GPS` in an Exif block. */
    readonly gps: boolean;
    /** XMP, ICC, IPTC, MPF and every other APP segment past a plain JFIF header. */
    readonly otherApp: number;
    /** COM segments. */
    readonly comments: number;
}

export function jpegMetadata(bytes: Uint8Array): JpegMetadata {
    const segments = jpegSegments(bytes) ?? [];
    let otherApp = 0;
    let comments = 0;
    for (const segment of segments) {
        if (segment.marker === COM) comments += 1;
        else if (segment.marker === APP0 && ascii(bytes, segment.payload, 'JFIF\0')) continue;
        else if (segment.marker >= APP0 && segment.marker <= APP15 && !(segment.marker === APP1 && ascii(bytes, segment.payload, 'Exif\0\0'))) otherApp += 1;
    }
    const tiff = exifTiff(bytes, segments);
    let gps = false;
    if (tiff !== null) {
        try {
            const reader = tiffReader(bytes, tiff.start, tiff.end);
            gps = reader !== null && ifdEntries(reader.read, reader.ifd0).has(TAG_GPS);
        } catch {
            gps = true;
        }
    }
    return { exif: tiff !== null, gps, otherApp, comments };
}

/** No EXIF, no GPS, no other APP segment and no comment: only pixels and a JFIF header. */
export function jpegIsClean(bytes: Uint8Array): boolean {
    const found = jpegMetadata(bytes);
    return !found.exif && !found.gps && found.otherApp === 0 && found.comments === 0;
}

/**
 * The same JPEG with every APP segment but a JFIF header removed, and every comment: what a canvas
 * would write, made certain. Null when the bytes are not a JPEG this can walk (the caller refuses
 * the photo then, rather than send something it could not check).
 */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array | null {
    const segments = jpegSegments(bytes);
    if (segments === null || segments.at(-1)?.marker !== SOS) return null;
    const keep: Uint8Array[] = [bytes.subarray(0, 2)];
    for (const segment of segments) {
        const app = segment.marker >= APP0 && segment.marker <= APP15;
        if (segment.marker === COM) continue;
        if (app && !(segment.marker === APP0 && ascii(bytes, segment.payload, 'JFIF\0'))) continue;
        keep.push(bytes.subarray(segment.start, segment.end));
    }
    const scan = segments.at(-1) as JpegSegment;
    keep.push(bytes.subarray(scan.end));
    const total = keep.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(total);
    let at = 0;
    for (const part of keep) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}

// ── writing an EXIF segment (the decoder probe, tests, the phone lane) ───────────────────

export interface ExifFields {
    readonly orientation?: number;
    /** Decimal degrees; north and east positive. */
    readonly gps?: { readonly latitude: number; readonly longitude: number };
    /** A camera maker, written as `Make`. */
    readonly make?: string;
}

/** Degrees as three EXIF rationals: degrees, minutes, and seconds in hundredths. */
function dms(value: number): [number, number, number, number, number, number] {
    const abs = Math.abs(value);
    const degrees = Math.floor(abs);
    const minutesFull = (abs - degrees) * 60;
    const minutes = Math.floor(minutesFull);
    const seconds = Math.round((minutesFull - minutes) * 60 * 100);
    return [degrees, 1, minutes, 1, seconds, 100];
}

/**
 * The bytes of an APP1 Exif segment (marker included) holding the given fields, big-endian TIFF:
 * IFD0 with Make, Orientation and a GPSInfo pointer, and a GPS IFD with the version, latitude and
 * longitude and their references.
 */
export function exifSegment(fields: ExifFields): Uint8Array {
    const ifd0: { tag: number; type: number; count: number; value: number[] | 'gps' | 'make' }[] = [];
    if (fields.make !== undefined) ifd0.push({ tag: 0x010f, type: 2, count: fields.make.length + 1, value: 'make' });
    if (fields.orientation !== undefined) ifd0.push({ tag: TAG_ORIENTATION, type: 3, count: 1, value: [fields.orientation] });
    if (fields.gps !== undefined) ifd0.push({ tag: TAG_GPS, type: 4, count: 1, value: 'gps' });

    const out: number[] = [];
    const u16 = (value: number): void => {
        out.push((value >> 8) & 0xff, value & 0xff);
    };
    const u32 = (value: number): void => {
        out.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
    };
    // TIFF header: MM, 42, IFD0 at 8.
    out.push(0x4d, 0x4d);
    u16(42);
    u32(8);
    const ifd0Size = 2 + ifd0.length * 12 + 4;
    let extra = 8 + ifd0Size;
    const makeAt = extra;
    if (fields.make !== undefined) extra += fields.make.length + 1 + ((fields.make.length + 1) % 2);
    const gpsAt = extra;
    u16(ifd0.length);
    for (const entry of ifd0) {
        u16(entry.tag);
        u16(entry.type);
        u32(entry.count);
        if (entry.value === 'make') u32(makeAt);
        else if (entry.value === 'gps') u32(gpsAt);
        else {
            u16(entry.value[0] ?? 0);
            u16(0);
        }
    }
    u32(0);
    if (fields.make !== undefined) {
        for (const character of fields.make) out.push(character.charCodeAt(0) & 0x7f);
        out.push(0);
        if ((fields.make.length + 1) % 2 === 1) out.push(0);
    }
    if (fields.gps !== undefined) {
        const { latitude, longitude } = fields.gps;
        const entries = 5;
        const dataAt = gpsAt + 2 + entries * 12 + 4;
        u16(entries);
        // GPSVersionID 2.3.0.0, BYTE x4, inline.
        u16(0x0000);
        u16(1);
        u32(4);
        out.push(2, 3, 0, 0);
        // GPSLatitudeRef, ASCII x2, inline.
        u16(0x0001);
        u16(2);
        u32(2);
        out.push(latitude >= 0 ? 0x4e : 0x53, 0, 0, 0);
        // GPSLatitude, RATIONAL x3, at dataAt.
        u16(0x0002);
        u16(5);
        u32(3);
        u32(dataAt);
        // GPSLongitudeRef.
        u16(0x0003);
        u16(2);
        u32(2);
        out.push(longitude >= 0 ? 0x45 : 0x57, 0, 0, 0);
        // GPSLongitude, at dataAt + 24.
        u16(0x0004);
        u16(5);
        u32(3);
        u32(dataAt + 24);
        u32(0);
        for (const value of [...dms(latitude), ...dms(longitude)]) u32(value);
    }
    const payloadLength = 6 + out.length;
    const segment = new Uint8Array(4 + payloadLength);
    segment.set([0xff, APP1, ((payloadLength + 2) >> 8) & 0xff, (payloadLength + 2) & 0xff], 0);
    segment.set([0x45, 0x78, 0x69, 0x66, 0, 0], 4);
    segment.set(out, 10);
    return segment;
}

/** The JPEG with an Exif segment of these fields put right after its SOI. */
export function insertExif(bytes: Uint8Array, fields: ExifFields): Uint8Array {
    if (!isJpeg(bytes)) throw new Error('not a JPEG');
    const segment = exifSegment(fields);
    const out = new Uint8Array(bytes.length + segment.length);
    out.set(bytes.subarray(0, 2), 0);
    out.set(segment, 2);
    out.set(bytes.subarray(2), 2 + segment.length);
    return out;
}
