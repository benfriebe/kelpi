/**
 * The photos and files attached to one pane's draft (CHAT-VIEW.md §5.5, task T9): the chips over the
 * composer, each made ready on the phone and uploaded at once, and what the draft remembers of them.
 *
 * TWO KINDS, TWO ROUTES TO THE HOST.
 *
 *   - A **photo** is prepared on the phone (`prepare.ts`: turned upright, scaled to 1568 px,
 *     re-encoded as JPEG, every byte of metadata gone) and uploaded with `paste-image`, which
 *     writes `kelpi-clipboard-images/phone-<uuid>.jpg`. An agent attaches its pasted path as a
 *     picture (`[Image #N]`).
 *   - A **file** is uploaded unchanged with `upload-file`, which writes
 *     `kelpi-phone-files/<uuid>/<its own name>`, so the agent sees a name that means something. Its
 *     pasted path stays text in the prompt, and the agent reads the file.
 *
 * Which route a picked file takes is `add`'s `route`: `photo` (the `+`'s Photos, a pasted image)
 * prepares every one as a photo, as before files; `any` (the `+`'s Files, a share from another app)
 * prepares an image as a photo when it decodes, and uploads it as a file, unchanged, when it does
 * not (a HEIC this browser cannot draw), and uploads anything else as a file.
 *
 * A chip goes `preparing` (made ready: a photo decoded and re-encoded, a file read), `queued`
 * (waiting for the upload before it, or for the composer to say which host), `uploading` (with
 * progress), then `uploaded` (the host wrote it and said where) or `failed` (with the reason, and
 * Retry while its bytes are still here). Send waits until every chip is `uploaded`.
 *
 * Kept per pane in the page, outside any component, as the composer's sends are: the person may
 * leave the session and come back while something uploads, and the shell adds what was shared from
 * another app (`share.ts`) to a pane whose composer is not on screen yet. Uploads go one at a time,
 * page wide: they share one link, and one at a time gives each chip honest progress.
 *
 * NEVER LOSE IT. Every change is written to the draft's record (`composer-memory.ts`): each
 * chip's id, kind, name, size, thumbnail and, once it has one, its path on the host. The bytes
 * wait in cache storage (`photo-cache.ts`) until the host has them. A reload shows the uploaded
 * chips as they were and restarts the others from the cache; a chip whose bytes are gone says so
 * and offers Remove.
 */

import { useCallback, useSyncExternalStore } from 'react';

import { UPLOAD_LIMITS, uploadMime } from '@kelpi/protocol';

import { isOkReply, replyError, replyNumber, replyText } from '../../connection';
import type { KelpiRuntime } from '../../state';
import { MAX_ATTACHMENTS, type ComposerMemory, type StoredAttachment } from '../session/composer-memory';
import { formatBytes, looksLikeImage, rememberUpload } from './kinds';
import { browserPhotoCache, type PhotoCache } from './photo-cache';
import { PhotoError, base64Bytes, browserGraphics, bytesOf, preparePhoto, type PreparedPhoto } from './prepare';

export type AttachmentState = 'preparing' | 'queued' | 'uploading' | 'uploaded' | 'failed';

/** How picked files are taken: every one as a photo, or each by what it is (see the header). */
export type AttachRoute = 'photo' | 'any';

export interface Attachment extends StoredAttachment {
    readonly state: AttachmentState;
    /** 0 to 1 while uploading, where the link can say how far it is; null where it cannot. */
    readonly progress: number | null;
    /** Why it failed, in a sentence. */
    readonly error: string | null;
    /** Retry can run: the bytes are still on the phone. */
    readonly retryable: boolean;
}

/** A file's own name and type, for `upload-file`. */
export interface UploadFileFacts {
    readonly name: string;
    readonly mime: string;
}

/** How an attachment reaches the pane's host. */
export interface AttachmentUploader {
    connected(): boolean;
    /**
     * Upload bytes; resolves with where the host wrote them, rejects with `UploadError`. Without
     * `file` they are a prepared photo (a JPEG, `paste-image`); with it, a file sent unchanged
     * (`upload-file`) under that name.
     */
    upload(bytes: Uint8Array, onProgress: (fraction: number | null) => void, file?: UploadFileFacts): Promise<{ readonly path: string; readonly bytes: number }>;
}

export class UploadError extends Error {}

export interface AttachmentDeps {
    readonly prepare: (file: Blob) => Promise<PreparedPhoto>;
    /** A picked file's bytes, as they are. */
    readonly read: (file: Blob) => Promise<Uint8Array>;
    readonly cache: PhotoCache;
    readonly newID: () => string;
}

const defaultDeps = (): AttachmentDeps => ({
    prepare: (file) => preparePhoto(file, browserGraphics()),
    read: bytesOf,
    cache: browserPhotoCache(),
    newID: () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `p${String(Date.now())}${Math.random().toString(36).slice(2)}`)
});

let deps: AttachmentDeps | null = null;
const currentDeps = (): AttachmentDeps => {
    deps ??= defaultDeps();
    return deps;
};

/** Test seam: the pipeline, the reader, the cache and the ids. */
export function setAttachmentDeps(next: Partial<AttachmentDeps> | null): void {
    deps = next === null ? null : { ...currentDeps(), ...next };
}

export const LOST_PHOTO = 'Kelpi closed before this photo was uploaded. Remove it and attach it again.';
export const LOST_FILE = 'Kelpi closed before this file was uploaded. Remove it and attach it again.';
export const NOT_CONNECTED = 'Not connected to the host.';
export const TOO_MANY = `Up to ${String(MAX_ATTACHMENTS)} photos and files go in one message.`;
/** The largest file the host takes (`upload-file`); a photo is made far smaller than this on the phone. */
export const FILE_MAX_BYTES = UPLOAD_LIMITS.fileBytes;

/** Why a file is not sent: it is bigger than the host takes. */
export function tooLargeWords(bytes: number): string {
    // A tenth of a megabyte, so a file just over never reads as the limit itself.
    return `This file is ${(bytes / (1024 * 1024)).toFixed(1)} MB. Files up to ${formatBytes(FILE_MAX_BYTES)} can be sent.`;
}

/** Uploads go one at a time across the page. */
let line: Promise<void> = Promise.resolve();

export interface AttachmentSet {
    readonly key: string;
    list(): readonly Attachment[];
    subscribe(listener: () => void): () => void;
    /** The pane's host, from the composer (or the shell, for a share): starts what is queued. */
    bind(uploader: AttachmentUploader): void;
    /**
     * Photos or files picked, pasted or shared, taken by `route` (the header). Returns a notice
     * when some did not fit.
     */
    add(files: readonly Blob[], route?: AttachRoute): string | null;
    remove(id: string): void;
    retry(id: string): void;
    /** Every chip is uploaded (true with none). */
    ready(): boolean;
    /** For a send: the uploaded attachments, and the chips cleared. Null while any is unfinished. */
    take(): readonly StoredAttachment[] | null;
    /** A send that failed: its attachments back, ahead of any attached since. */
    restore(attachments: readonly StoredAttachment[]): void;
}

function fromStored(entry: StoredAttachment): Attachment {
    if (entry.path !== null) rememberUpload(entry.path, { name: entry.name, bytes: entry.bytes, mime: entry.mime });
    return entry.path !== null
        ? { ...entry, state: 'uploaded', progress: 1, error: null, retryable: false }
        : { ...entry, state: 'queued', progress: null, error: null, retryable: true };
}

function toStored(entry: Attachment): StoredAttachment {
    return { id: entry.id, kind: entry.kind, name: entry.name, mime: entry.mime, path: entry.path, width: entry.width, height: entry.height, bytes: entry.bytes, thumb: entry.thumb };
}

/** The name a picked file came with, or what to call it without one. */
function pickedName(file: Blob, fallback: string): string {
    const name = (file as { name?: unknown }).name;
    return typeof name === 'string' && name !== '' ? name : fallback;
}

function createSet(key: string, memory: ComposerMemory): AttachmentSet {
    let chips: readonly Attachment[] = memory.get(key).attachments.map(fromStored);
    const listeners = new Set<() => void>();
    const prepared = new Map<string, Uint8Array>();
    const lined = new Set<string>();
    let uploader: AttachmentUploader | null = null;

    const emit = (): void => {
        for (const listener of [...listeners]) listener();
    };
    const persist = (): void => {
        // A chip still being made ready has nothing worth keeping yet: its file is gone on a reload.
        memory.setAttachments(
            key,
            chips.filter((chip) => chip.state !== 'preparing').map(toStored)
        );
    };
    const patch = (id: string, change: Partial<Attachment>, save = false): void => {
        if (!chips.some((chip) => chip.id === id)) return;
        chips = chips.map((chip) => (chip.id === id ? { ...chip, ...change } : chip));
        if (save) persist();
        emit();
    };
    const has = (id: string): boolean => chips.some((chip) => chip.id === id);
    const chipOf = (id: string): Attachment | undefined => chips.find((chip) => chip.id === id);

    const upload = async (id: string): Promise<void> => {
        lined.delete(id);
        if (!has(id) || uploader === null) return;
        if (!uploader.connected()) {
            patch(id, { state: 'failed', progress: null, error: NOT_CONNECTED, retryable: true });
            return;
        }
        const bytes = prepared.get(id) ?? (await currentDeps().cache.get(id));
        const chip = chipOf(id);
        if (chip === undefined) return;
        if (bytes === null) {
            patch(id, { state: 'failed', progress: null, error: chip.kind === 'file' ? LOST_FILE : LOST_PHOTO, retryable: false });
            return;
        }
        prepared.set(id, bytes);
        patch(id, { state: 'uploading', progress: 0, error: null });
        try {
            const onProgress = (fraction: number | null): void => {
                if (chipOf(id)?.state === 'uploading') patch(id, { progress: fraction });
            };
            const done = chip.kind === 'file' ? await uploader.upload(bytes, onProgress, { name: chip.name, mime: chip.mime }) : await uploader.upload(bytes, onProgress);
            prepared.delete(id);
            void currentDeps().cache.delete(id);
            rememberUpload(done.path, { name: chip.name, bytes: done.bytes, mime: chip.mime });
            patch(id, { state: 'uploaded', progress: 1, path: done.path, bytes: done.bytes, error: null, retryable: false }, true);
        } catch (error) {
            const reason = error instanceof UploadError ? error.message : 'No answer from the host.';
            patch(id, { state: 'failed', progress: null, error: reason, retryable: true });
        }
    };

    const enqueue = (id: string): void => {
        if (lined.has(id) || uploader === null) return;
        lined.add(id);
        line = line.then(() => upload(id)).catch(() => undefined);
    };

    const startQueued = (): void => {
        for (const chip of chips) if (chip.state === 'queued') enqueue(chip.id);
    };

    /** Bytes ready on the phone: kept in the cache until the host has them, and queued. */
    const ready = async (id: string, bytes: Uint8Array, type: string, change: Partial<Attachment>): Promise<void> => {
        if (!has(id)) return;
        prepared.set(id, bytes);
        await currentDeps().cache.put(id, bytes, type);
        if (!has(id)) {
            prepared.delete(id);
            void currentDeps().cache.delete(id);
            return;
        }
        patch(id, { state: 'queued', ...change }, true);
        enqueue(id);
    };

    /** A file, sent as it is: read, and queued under its own name and type. */
    const asFile = async (id: string, file: Blob): Promise<void> => {
        const mime = uploadMime(file.type) ?? '';
        patch(id, { kind: 'file', mime, width: 0, height: 0, thumb: '', bytes: file.size });
        if (file.size > FILE_MAX_BYTES) {
            patch(id, { state: 'failed', error: tooLargeWords(file.size), retryable: false });
            return;
        }
        let bytes: Uint8Array;
        try {
            bytes = await currentDeps().read(file);
        } catch {
            patch(id, { state: 'failed', error: "This file couldn't be read on the phone.", retryable: false });
            return;
        }
        await ready(id, bytes, mime, { bytes: bytes.length });
    };

    /** A photo, prepared; or, where `fallback`, a file when it will not prepare. */
    const asPhoto = async (id: string, file: Blob, fallback: boolean): Promise<void> => {
        let photo: PreparedPhoto;
        try {
            photo = await currentDeps().prepare(file);
        } catch (error) {
            if (!has(id)) return;
            if (fallback) {
                await asFile(id, file);
                return;
            }
            patch(id, { state: 'failed', error: error instanceof PhotoError ? error.message : "This photo couldn't be read on the phone.", retryable: false });
            return;
        }
        await ready(id, photo.jpeg, 'image/jpeg', { width: photo.width, height: photo.height, bytes: photo.jpeg.length, thumb: photo.thumb });
    };

    return {
        key,
        list: () => chips,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        bind: (next) => {
            uploader = next;
            startQueued();
        },
        add: (files, route = 'photo') => {
            const room = MAX_ATTACHMENTS - chips.length;
            const taken = files.slice(0, Math.max(0, room));
            for (const file of taken) {
                const id = currentDeps().newID();
                const photo = route === 'photo' || looksLikeImage({ name: pickedName(file, ''), type: file.type });
                chips = [
                    ...chips,
                    {
                        id,
                        kind: photo ? 'photo' : 'file',
                        name: pickedName(file, photo ? 'Photo' : 'File'),
                        mime: photo ? 'image/jpeg' : (uploadMime(file.type) ?? ''),
                        path: null,
                        width: 0,
                        height: 0,
                        bytes: photo ? 0 : file.size,
                        thumb: '',
                        state: 'preparing',
                        progress: null,
                        error: null,
                        retryable: false
                    }
                ];
                void (photo ? asPhoto(id, file, route === 'any') : asFile(id, file)).catch(() => {
                    patch(id, { state: 'failed', error: "This couldn't be made ready on the phone.", retryable: false });
                });
            }
            emit();
            return taken.length < files.length ? TOO_MANY : null;
        },
        remove: (id) => {
            if (!has(id)) return;
            chips = chips.filter((chip) => chip.id !== id);
            prepared.delete(id);
            void currentDeps().cache.delete(id);
            persist();
            emit();
        },
        retry: (id) => {
            const chip = chipOf(id);
            if (chip === undefined || chip.state !== 'failed' || !chip.retryable) return;
            patch(id, { state: 'queued', error: null, progress: null });
            enqueue(id);
        },
        ready: () => chips.every((chip) => chip.state === 'uploaded'),
        take: () => {
            if (!chips.every((chip) => chip.state === 'uploaded')) return null;
            const taken = chips.map(toStored);
            chips = [];
            persist();
            emit();
            return taken;
        },
        restore: (attachments) => {
            const back = attachments.filter((entry) => !has(entry.id)).map(fromStored);
            if (back.length === 0) return;
            chips = [...back, ...chips].slice(0, MAX_ATTACHMENTS);
            persist();
            startQueued();
            emit();
        }
    };
}

const sets = new Map<string, AttachmentSet>();

/**
 * The attachments of one pane's draft (`composerKey`), made from what the draft remembers the
 * first time the page asks, and the same set after that.
 */
export function attachmentSet(key: string, memory: ComposerMemory): AttachmentSet {
    let set = sets.get(key);
    if (set === undefined) {
        set = createSet(key, memory);
        sets.set(key, set);
    }
    return set;
}

/** Test seam: forget every set (their uploads finish into nothing). */
export function resetAttachmentSets(): void {
    sets.clear();
    line = Promise.resolve();
}

const NONE: readonly Attachment[] = [];

/** A set's chips, following every change. */
export function useAttachments(set: AttachmentSet | null): readonly Attachment[] {
    const subscribe = useCallback((listener: () => void) => set?.subscribe(listener) ?? (() => undefined), [set]);
    const read = useCallback(() => set?.list() ?? NONE, [set]);
    return useSyncExternalStore(subscribe, read, () => NONE);
}

// ── the upload, over the pane's host ──────────────────────────────────────────────────

/** A frame's bytes beyond its base64: the command's JSON around it. */
const FRAME_OVERHEAD = 200;
/** The longest a link may stay quiet before an upload counts as lost: 30 s, plus 25 KB a second. */
export function uploadTimeoutMs(base64Length: number): number {
    return 30_000 + Math.ceil(base64Length / 25);
}

/** What the phone says when a host is from before `upload-file`. */
export const NO_FILE_UPLOADS = 'This Mac runs a Kelpi from before file attachments. Update Kelpi on the Mac to send files.';

/**
 * On the pane's own host: a photo with `paste-image` and `type: false` (CHAT-VIEW.md §3.5), which
 * writes `kelpi-clipboard-images/phone-<uuid>.jpg` in its temp folder (C9) and answers the path,
 * typing nothing; a file with `upload-file` (socket-handlers.md §15.7a), which writes
 * `kelpi-phone-files/<uuid>/<name>` there and answers the same way. Progress is the socket's: how
 * much of the one large frame has left the phone (`bufferedAmount`), held short of the end until
 * the host answers.
 */
export function runtimeUploader(runtime: KelpiRuntime, paneID: string, every: number = 100): AttachmentUploader {
    return {
        connected: () => runtime.connection.isConnected,
        upload: async (bytes, onProgress, file) => {
            const data = base64Bytes(bytes);
            const frame = data.length + FRAME_OVERHEAD + (file === undefined ? 0 : file.name.length * 2);
            const before = runtime.connection.bufferedAmount;
            const options = { timeoutMs: uploadTimeoutMs(data.length) };
            const reply =
                file === undefined
                    ? runtime.commands.pasteImage({ paneID, data, mime: 'image/jpeg', type: false }, options)
                    : runtime.commands.uploadFile({ paneID, name: file.name, mime: file.mime, data }, options);
            const read = (): void => {
                const now = runtime.connection.bufferedAmount;
                if (before === null || now === null) {
                    onProgress(null);
                    return;
                }
                onProgress(Math.min(0.96, Math.max(0, (before + frame - now) / frame)));
            };
            read();
            const timer = setInterval(read, every);
            try {
                const answer = await reply.catch(() => {
                    throw new UploadError('No answer from the host. Retry when the link is back.');
                });
                if (!isOkReply(answer)) {
                    const reason = replyError(answer);
                    if (file !== undefined && /unknown command/i.test(reason)) throw new UploadError(NO_FILE_UPLOADS);
                    throw new UploadError(`The host refused it: ${reason}.`);
                }
                const path = replyText(answer, 'path');
                if (path === undefined || path === '') throw new UploadError(`The host did not say where it put the ${file === undefined ? 'photo' : 'file'}. It may need a newer Kelpi.`);
                return { path, bytes: replyNumber(answer, 'bytes') ?? bytes.length };
            } finally {
                clearInterval(timer);
            }
        }
    };
}
