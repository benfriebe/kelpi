/**
 * `upload-file`'s wire contract (task T9, socket-handlers.md §15.7a): the name, what the hub
 * refuses before anything is decoded, and the limits a phone can see.
 */

import { describe, expect, it } from 'vitest';

import { PASTED_IMAGES_DIR, PHONE_FILES_DIR, UPLOAD_COMMANDS, UPLOAD_LIMITS, decodeUploadFileRequest, isUploadCommand, uploadMime } from './upload.js';
import { isTranscriptCommand } from './transcript.js';

const PANE = '11111111-2222-4333-8444-555555555555';

describe('upload-file', () => {
    it('is one WS-only verb, apart from the transcript verbs', () => {
        expect(UPLOAD_COMMANDS).toEqual(['upload-file']);
        expect(isUploadCommand('upload-file')).toBe(true);
        expect(isUploadCommand('paste-image')).toBe(false);
        expect(isTranscriptCommand('upload-file')).toBe(false);
        expect(PHONE_FILES_DIR).toBe('kelpi-phone-files');
        expect(PASTED_IMAGES_DIR).toBe('kelpi-clipboard-images');
        expect(UPLOAD_LIMITS.fileBytes).toBe(25 * 1024 * 1024);
    });

    it('takes a pane, a name, an optional type and the bytes', () => {
        expect(decodeUploadFileRequest({ command: 'upload-file', pane_id: PANE, name: 'survey.pdf', mime: 'application/pdf', data: 'JVBERi0=' })).toEqual({
            ok: true,
            value: { paneID: PANE, name: 'survey.pdf', mime: 'application/pdf', data: 'JVBERi0=' }
        });
        // No type, an empty one and one with parameters are all fine; an empty file is a file.
        expect(decodeUploadFileRequest({ pane_id: PANE, name: 'notes', data: '' })).toMatchObject({ ok: true, value: { mime: null, data: '' } });
        expect(decodeUploadFileRequest({ pane_id: PANE, name: 'notes', mime: '', data: 'eA==' })).toMatchObject({ ok: true, value: { mime: null } });
        expect(decodeUploadFileRequest({ pane_id: PANE, name: 'notes.txt', mime: 'Text/Plain; charset=UTF-8', data: 'eA==' })).toMatchObject({ ok: true, value: { mime: 'text/plain' } });
    });

    it('refuses a missing or path-like pane, a missing or huge name, a bad type and data that is not a string', () => {
        const refused = (payload: unknown): string => {
            const decoded = decodeUploadFileRequest(payload);
            return decoded.ok ? 'accepted' : decoded.error;
        };
        expect(refused(null)).toBe('upload-file requires pane_id');
        expect(refused({ name: 'a', data: '' })).toBe('upload-file requires pane_id');
        expect(refused({ pane_id: '/etc/passwd', name: 'a', data: '' })).toBe('upload-file: pane_id is not a pane id');
        expect(refused({ pane_id: 'x'.repeat(129), name: 'a', data: '' })).toBe('upload-file: pane_id is not a pane id');
        expect(refused({ pane_id: PANE, data: '' })).toBe('upload-file requires name');
        expect(refused({ pane_id: PANE, name: '', data: '' })).toBe('upload-file requires name');
        expect(refused({ pane_id: PANE, name: 'n'.repeat(UPLOAD_LIMITS.nameChars + 1), data: '' })).toMatch(/name is longer than/);
        expect(refused({ pane_id: PANE, name: 'a', mime: 7, data: '' })).toBe('upload-file: mime must be a MIME type');
        expect(refused({ pane_id: PANE, name: 'a', mime: 'not a type', data: '' })).toBe('upload-file: mime must be a MIME type');
        expect(refused({ pane_id: PANE, name: 'a', mime: '../../x', data: '' })).toBe('upload-file: mime must be a MIME type');
        expect(refused({ pane_id: PANE, name: 'a' })).toBe('upload-file requires base64 data');
        expect(refused({ pane_id: PANE, name: 'a', data: 12 })).toBe('upload-file requires base64 data');
    });

    it('reads a type the way the phone sends one: lower case, no parameters, nothing for a non-type', () => {
        expect(uploadMime('Application/PDF')).toBe('application/pdf');
        expect(uploadMime('text/plain; charset=utf-8')).toBe('text/plain');
        expect(uploadMime('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        expect(uploadMime('')).toBe('');
        expect(uploadMime('pdf')).toBeNull();
        expect(uploadMime('text/plain extra')).toBeNull();
        expect(uploadMime(`application/${'x'.repeat(200)}`)).toBeNull();
    });
});
