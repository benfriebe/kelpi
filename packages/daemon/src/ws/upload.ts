/**
 * `upload-file` (phone UI phase 2, task T9; socket-handlers.md §15.7a): a file the phone's
 * composer attaches to a message, written to the daemon's temp folder unchanged.
 *
 * WHERE. `os.tmpdir()/kelpi-phone-files/<uuid>/<safe name>`: the temp folder, as ⌘V's images and
 * the phone's photos (`paste-image`, `kelpi-clipboard-images/`) are, so nothing appears in the
 * workspace or in `git status` (CHAT-VIEW.md C9). The bytes travel to the DAEMON's machine because
 * that is where the agent reading the file runs. Each file gets a folder of its own, so it keeps
 * the name the person knows it by ("Gate survey.pdf"), which is what the agent sees in the path,
 * and two uploads of the same name never meet.
 *
 * HOW. The folders are made with mode 0700 and the file is written new (`wx`) with mode 0600. The
 * shared folder must be a directory this process owns (on a machine whose temp folder is shared,
 * `/tmp` on Linux, someone else could have made it first); a wider mode is narrowed to 0700.
 *
 * WHAT IS REFUSED before anything is decoded or written: a request that does not decode
 * (`decodeUploadFileRequest`), a pane that is not a terminal pane in a layout, and a file over
 * `UPLOAD_LIMITS.fileBytes` judged on the base64 length. Then data that is not base64, by length:
 * Node's decoder skips what it cannot read, so a decode shorter than the text promises had
 * something in it that was not base64.
 *
 * WHO. The hub (`ws/sync.ts`) refuses a plugin's session and keeps the verb out of the operation
 * hooks; every other session authenticated with the owner's token or a live paired device's (the
 * asset credential never opens a WebSocket).
 */

import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { newUUID } from '@kelpi/core/codec';
import { PHONE_FILES_DIR, UPLOAD_LIMITS, decodeUploadFileRequest, type JsonObject, type UploadCommand, type UploadErrorCode } from '@kelpi/protocol';

import { visiblePane, workspaceContainingVisiblePane } from '../store/derived.js';
import type { DaemonState } from '../store/types.js';

/** What a name with nothing left in it is written as. */
export const UPLOAD_NAME_FALLBACK = 'file';

/** C0 and C1 control characters, DEL among them. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/gu;
/**
 * The marks that reorder how a name is drawn (`invoice‮fdp.exe` shows as `invoiceexe.pdf`),
 * and the invisible joiners and spaces that make two names look the same.
 */
const INVISIBLE = /[؜​-‏‪-‮⁠-⁩﻿]/gu;

/**
 * The extension a file with none is given, from the type the phone said, so the agent (and the
 * person reading the path) can tell what it is. Only a short list: an unknown type adds nothing.
 */
const EXTENSION_FOR_TYPE: Readonly<Record<string, string>> = {
    'application/pdf': 'pdf',
    'text/plain': 'txt',
    'text/markdown': 'md',
    'text/csv': 'csv',
    'text/tab-separated-values': 'tsv',
    'text/html': 'html',
    'application/json': 'json',
    'application/xml': 'xml',
    'text/xml': 'xml',
    'application/zip': 'zip',
    'application/gzip': 'gz',
    'application/x-tar': 'tar',
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/heic': 'heic',
    'image/heif': 'heif'
};

/** `.pdf` of `Gate survey.pdf`, or '' for a name with no extension (a leading dot is not one). */
function extensionOf(name: string): string {
    const dot = name.lastIndexOf('.');
    if (dot <= 0 || dot === name.length - 1) return '';
    const extension = name.slice(dot);
    return /^\.[A-Za-z0-9]{1,15}$/.test(extension) ? extension : '';
}

function utf8Length(text: string): number {
    return Buffer.byteLength(text, 'utf8');
}

/** The longest start of `text` (whole code points) that is at most `bytes` in UTF-8. */
function cutTo(text: string, bytes: number): string {
    let out = '';
    let used = 0;
    for (const character of text) {
        const size = utf8Length(character);
        if (used + size > bytes) break;
        out += character;
        used += size;
    }
    return out;
}

/**
 * The name a phone's file is written under: what the person called it, made safe to be one path
 * segment in a folder of its own.
 *
 *   1. NFC, so the name the agent reads is the one the phone showed;
 *   2. control characters, and the invisible marks that reorder or disguise a name, removed;
 *   3. the base name only: everything up to the last `/` or `\` dropped, so no separator is left;
 *   4. white space at either end, and every leading dot, removed (no hidden file, no `.` or `..`);
 *   5. nothing left is `file`;
 *   6. no extension, and a type it knows, gains that type's extension (`notes` + `text/plain` is
 *      `notes.txt`);
 *   7. longer than `UPLOAD_LIMITS.nameBytes` in UTF-8 is shortened from the end of its stem,
 *      keeping the extension and never splitting a character.
 */
export function safeUploadName(name: string, mime: string | null = null): string {
    let safe = name.normalize('NFC').replace(CONTROL, '').replace(INVISIBLE, '');
    safe = safe.slice(Math.max(safe.lastIndexOf('/'), safe.lastIndexOf('\\')) + 1);
    safe = safe.trim().replace(/^[.\s]+/u, '');
    if (safe === '') safe = UPLOAD_NAME_FALLBACK;
    if (extensionOf(safe) === '' && mime !== null) {
        const extension = EXTENSION_FOR_TYPE[mime];
        if (extension !== undefined) safe = `${safe}.${extension}`;
    }
    const limit = UPLOAD_LIMITS.nameBytes;
    if (utf8Length(safe) <= limit) return safe;
    const extension = extensionOf(safe);
    const stem = cutTo(safe.slice(0, safe.length - extension.length), limit - utf8Length(extension)).trimEnd();
    return stem === '' ? cutTo(safe, limit) : `${stem}${extension}`;
}

/** "31.2 MB", "25 MB": a size in a refusal a person reads. */
function megabytes(bytes: number): string {
    const value = bytes / (1024 * 1024);
    return `${Number.isInteger(value) ? String(value) : value.toFixed(1)} MB`;
}

export interface UploadChannel {
    run(command: UploadCommand, payload: Record<string, unknown>): Promise<JsonObject>;
}

export interface UploadChannelOptions {
    /** Read for the pane: it must be a terminal pane in a layout. */
    readonly store: { getState(): DaemonState };
    /** The temp folder the uploads folder is in: `os.tmpdir()` unless a test gives one. */
    readonly tmpdir?: (() => string) | undefined;
    /** Each upload's folder name; a UUID. */
    readonly mint?: (() => string) | undefined;
    readonly onError?: ((error: Error, context: string) => void) | undefined;
}

function refusal(code: UploadErrorCode, error: string): JsonObject {
    return { ok: false, error, code };
}

export function createUploadChannel(options: UploadChannelOptions): UploadChannel {
    const tmpdir = options.tmpdir ?? (() => os.tmpdir());
    const mint = options.mint ?? newUUID;
    const max = UPLOAD_LIMITS.fileBytes;

    /** The shared folder, made if missing, and checked to be this process's own. */
    const ownFolder = async (root: string): Promise<string | null> => {
        await fsp.mkdir(root, { recursive: true, mode: 0o700 });
        const info = await fsp.lstat(root);
        if (!info.isDirectory()) return `${root} is not a folder`;
        const uid = typeof process.getuid === 'function' ? process.getuid() : null;
        if (uid !== null && info.uid !== uid) return `${root} belongs to another user`;
        if ((info.mode & 0o077) !== 0) await fsp.chmod(root, 0o700);
        return null;
    };

    const uploadFile = async (payload: Record<string, unknown>): Promise<JsonObject> => {
        const decoded = decodeUploadFileRequest(payload);
        if (!decoded.ok) return refusal('bad-request', decoded.error);
        const { paneID, name, mime, data } = decoded.value;

        const state = options.store.getState();
        const workspace = workspaceContainingVisiblePane(state, paneID);
        const pane = workspace === null ? null : visiblePane(workspace, paneID);
        if (pane === null) return refusal('no-pane', `pane not found: ${paneID}`);
        if (pane.type !== 'shell') return refusal('no-pane', `pane '${paneID}' is not a terminal pane`);

        // On the encoded length first, so an oversized upload is never decoded.
        const promised = Math.floor((data.length * 3) / 4);
        if (promised > max + 2) return refusal('too-large', `the file is over the ${megabytes(max)} limit`);
        if (data.length % 4 !== 0) return refusal('bad-request', 'upload-file data is not base64');
        const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
        const bytes = Buffer.from(data, 'base64');
        if (bytes.byteLength !== promised - padding) return refusal('bad-request', 'upload-file data is not base64');
        if (bytes.byteLength > max) return refusal('too-large', `the file is ${megabytes(bytes.byteLength)}, over the ${megabytes(max)} limit`);

        const safe = safeUploadName(name, mime);
        const root = path.join(tmpdir(), PHONE_FILES_DIR);
        const folder = path.join(root, mint().toLowerCase());
        const target = path.join(folder, safe);
        let made = false;
        try {
            const wrong = await ownFolder(root);
            if (wrong !== null) return refusal('failed', `could not write the file: ${wrong}`);
            // A minted folder that somehow exists is never written into.
            await fsp.mkdir(folder, { mode: 0o700 });
            made = true;
            await fsp.writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            options.onError?.(error instanceof Error ? error : new Error(message), 'upload-file');
            if (made) await fsp.rm(folder, { recursive: true, force: true }).catch(() => undefined);
            return refusal('failed', `could not write the file: ${message}`);
        }
        return { ok: true, pane_id: paneID, path: target, name: safe, bytes: bytes.byteLength };
    };

    return {
        run: (command, payload) => {
            switch (command) {
                case 'upload-file':
                    return uploadFile(payload);
            }
        }
    };
}
