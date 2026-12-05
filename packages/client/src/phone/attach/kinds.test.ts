/**
 * What a file attached from the phone is (T9), and the upload paths a prompt names: found in
 * order, shell escapes and all, and never by a scan that slows on a long word.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { attachFileKind, fileTypeWord, formatBytes, looksLikeImage, promptUploads, rememberUpload, resetRememberedUploads, unescapePath } from './kinds';

afterEach(() => resetRememberedUploads());

const UUID1 = '0b1c2d3e-0000-4000-8000-000000000001';
const UUID2 = '0b1c2d3e-0000-4000-8000-000000000002';
const TMP = '/var/folders/x1/abc/T';
const file = (uuid: string, name: string): string => `${TMP}/kelpi-phone-files/${uuid}/${name}`;
const escaped = (path: string): string => path.replace(/([ ()&'])/g, '\\$1');

describe('a file kind', () => {
    it('comes from the type where the phone has one, else from the name', () => {
        expect(attachFileKind('scan', 'application/pdf')).toBe('pdf');
        expect(attachFileKind('Survey.PDF', '')).toBe('pdf');
        expect(attachFileKind('paddocks.csv', '')).toBe('csv');
        expect(attachFileKind('data', 'text/tab-separated-values')).toBe('csv');
        expect(attachFileKind('notes.md', '')).toBe('text');
        expect(attachFileKind('main.rs', '')).toBe('text');
        expect(attachFileKind('config', 'application/json')).toBe('text');
        expect(attachFileKind('logs.tar.gz', '')).toBe('archive');
        expect(attachFileKind('bundle', 'application/zip')).toBe('archive');
        expect(attachFileKind('IMG_0412.HEIC', '')).toBe('image');
        expect(attachFileKind('x', 'image/heic')).toBe('image');
        expect(attachFileKind('model.bin', '')).toBe('other');
        expect(attachFileKind('Makefile', 'application/octet-stream')).toBe('other');
    });

    it('is a word on the chip: the extension in capitals, else the kind', () => {
        expect(fileTypeWord('Gate survey.pdf', 'application/pdf')).toBe('PDF');
        expect(fileTypeWord('notes.txt', '')).toBe('TXT');
        expect(fileTypeWord('scan', 'application/pdf')).toBe('PDF');
        expect(fileTypeWord('notes', 'text/plain')).toBe('Text');
        expect(fileTypeWord('thing.longextension', '')).toBe('File');
        expect(fileTypeWord('blob', '')).toBe('File');
    });

    it('says which picked files are images to prepare as photos', () => {
        expect(looksLikeImage({ name: 'gate.jpg', type: 'image/jpeg' })).toBe(true);
        expect(looksLikeImage({ name: 'IMG_0412.HEIC', type: '' })).toBe(true);
        expect(looksLikeImage({ name: 'gate.jpg', type: 'application/octet-stream' })).toBe(false);
        expect(looksLikeImage({ name: 'survey.pdf', type: 'application/pdf' })).toBe(false);
        expect(looksLikeImage({ type: '' })).toBe(false);
        // A drawing's source goes as it is, never as a JPEG of it.
        expect(looksLikeImage({ name: 'map.svg', type: 'image/svg+xml' })).toBe(false);
        expect(looksLikeImage({ name: 'map.svg', type: '' })).toBe(false);
    });

    it('has a size a person reads', () => {
        expect(formatBytes(0)).toBe('0 bytes');
        expect(formatBytes(1)).toBe('1 byte');
        expect(formatBytes(1023)).toBe('1023 bytes');
        expect(formatBytes(1024)).toBe('1 KB');
        expect(formatBytes(12_800)).toBe('13 KB');
        expect(formatBytes(1_258_291)).toBe('1.2 MB');
        expect(formatBytes(25 * 1024 * 1024)).toBe('25 MB');
    });
});

describe('the uploads a prompt names', () => {
    it('finds each file the phone uploaded, shell-escaped as it was pasted, in order, and the words without them', () => {
        const pdf = file(UUID1, 'Gate survey (north).pdf');
        const notes = file(UUID2, 'notes.txt');
        const { uploads, rest } = promptUploads(`${escaped(pdf)} ${escaped(notes)} Which gate is this?`, true);
        expect(uploads.map((upload) => [upload.path, upload.name, upload.kind, upload.bytes])).toEqual([
            [pdf, 'Gate survey (north).pdf', 'pdf', null],
            [notes, 'notes.txt', 'text', null]
        ]);
        expect(rest.trim()).toBe('Which gate is this?');
    });

    it('knows the size and type of what this phone sent', () => {
        const pdf = file(UUID1, 'survey');
        rememberUpload(pdf, { name: 'survey', bytes: 48_213, mime: 'application/pdf' });
        expect(promptUploads(`${pdf} look`, true).uploads[0]).toMatchObject({ name: 'survey', kind: 'pdf', bytes: 48_213 });
    });

    it('takes a photo left as a path as a chip only where the prompt draws no picture', () => {
        const photo = `${TMP}/kelpi-clipboard-images/phone-6f1e2d3c-0000-4000-8000-000000000009.jpg`;
        const pdf = file(UUID1, 'a.pdf');
        const text = `${photo} ${pdf} words`;
        expect(promptUploads(text, true).uploads.map((upload) => [upload.name, upload.kind])).toEqual([
            ['Photo', 'image'],
            ['a.pdf', 'pdf']
        ]);
        const drawn = promptUploads(text, false);
        expect(drawn.uploads.map((upload) => upload.name)).toEqual(['a.pdf']);
        expect(drawn.rest.trim()).toBe('words');
    });

    it('leaves the words alone when nothing was uploaded, a path that only looks like one included', () => {
        for (const text of ['Read src/main.rs and fix it', '/tmp/kelpi-phone-files/not-a-uuid/x.pdf', `${TMP}/kelpi-phone-files/${UUID1}/`, 'kelpi-clipboard-images/elsewhere.jpg']) {
            expect(promptUploads(text, true)).toEqual({ uploads: [], rest: text });
        }
    });

    it('ends a name at the first space no backslash escapes, and reads the escapes back', () => {
        const { uploads, rest } = promptUploads(`${TMP}/kelpi-phone-files/${UUID1}/My\\ notes\\ \\(v2\\).txt and more`, true);
        expect(uploads[0]?.path).toBe(`${TMP}/kelpi-phone-files/${UUID1}/My notes (v2).txt`);
        expect(rest.trim()).toBe('and more');
        expect(unescapePath('a\\ b\\\\c')).toBe('a b\\c');
    });

    it('stays quick on a long word with no space in it, many folder names included', () => {
        const token = `${'A'.repeat(30_000)}kelpi-phone-files/${'B'.repeat(30_000)}kelpi-clipboard-images/`.repeat(2);
        const started = performance.now();
        const { uploads, rest } = promptUploads(token, true);
        expect(uploads).toEqual([]);
        expect(rest).toBe(token);
        expect(performance.now() - started).toBeLessThan(250);
    });
});
