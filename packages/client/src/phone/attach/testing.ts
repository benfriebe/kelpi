/**
 * Synthetic photos for the attachment tests. Nothing here was ever a camera's: `BASE_JPEG` is a
 * 6 × 4 JPEG made from a generated two-colour PNG with macOS `sips` (which wrote its own JFIF, Exif
 * and Photoshop segments, so the strip has more than one kind to remove), and `phonePhoto` adds what
 * a phone's camera adds: an orientation, a camera maker, and a GPS position (an invented one, in the
 * sea off a cape).
 */

import { insertExif } from './jpeg';

const BASE_JPEG_BASE64 = [
    '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAABqADAAQAAAAB',
    'AAAABAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgABAAGAwEiAAIRAQMRAf/EAB8A',
    'AAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYX',
    'GBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfI',
    'ycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMR',
    'BAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWG',
    'h4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwQDAwMEBQQE',
    'BAQFBwUFBQUFBwgHBwcHBwcICAgICAgICAoKCgoKCgsLCwsLDQ0NDQ0NDQ0NDf/bAEMBAgICAwMDBgMDBg0JBwkNDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0N',
    'DQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDf/dAAQAAf/aAAwDAQACEQMRAD8A2vi98B/hR/wktt/xI/8Alxj/AOXu6/56S/8ATavK/wDhQ/wo/wCgH/5N3X/x',
    '6vrL4vf8jLbf9eMf/oyWvK6/GuH+Jc3/ALOo/wC1VNv55f5n8ceL3F2e/wCuWYf7bV/iP/l5PsvM/9k='
].join('');

function decode(base64: string): Uint8Array {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
}

/** 6 × 4 pixels, stored upright, with sips's own metadata. */
export function baseJpeg(): Uint8Array {
    return decode(BASE_JPEG_BASE64);
}

/** The invented position a phone would have written. */
export const PHOTO_GPS = { latitude: -43.5321, longitude: 172.6362 } as const;
export const PHOTO_MAKE = 'Synthetic Camera Co';

/** The base JPEG as a phone writes a portrait photo: stored sideways (orientation 6), with GPS. */
export function phonePhoto(orientation = 6): Uint8Array {
    return insertExif(baseJpeg(), { orientation, gps: PHOTO_GPS, make: PHOTO_MAKE });
}

export function containsBytes(haystack: Uint8Array, needle: readonly number[] | string): boolean {
    const want = typeof needle === 'string' ? [...needle].map((character) => character.charCodeAt(0)) : needle;
    outer: for (let at = 0; at + want.length <= haystack.length; at += 1) {
        for (let index = 0; index < want.length; index += 1) if (haystack[at + index] !== want[index]) continue outer;
        return true;
    }
    return false;
}
