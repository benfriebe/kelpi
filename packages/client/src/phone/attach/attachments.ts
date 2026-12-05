/**
 * The photos attached to one pane's draft (CHAT-VIEW.md §5.5): the chips over the composer, each
 * prepared on the phone and uploaded at once, and what the draft remembers of them.
 *
 * A chip goes `preparing` (decoded, turned upright, scaled, re-encoded: `prepare.ts`), `queued`
 * (waiting for the upload before it, or for the composer to say which host), `uploading` (with
 * progress), then `uploaded` (the host wrote it and said where) or `failed` (with the reason, and
 * Retry while the prepared photo is still here). Send waits until every chip is `uploaded`.
 *
 * Kept per pane in the page, outside any component, as the composer's sends are: the person may
 * leave the session and come back while a photo uploads, and the shell adds photos shared from the
 * gallery (`share.ts`) to a pane whose composer is not on screen yet. Uploads go one at a time,
 * page wide: they share one link, and one at a time gives each chip honest progress.
 *
 * NEVER LOSE IT. Every change is written to the draft's record (`composer-memory.ts`): each
 * chip's id, size, thumbnail and, once it has one, its path on the host. A prepared photo waits in
 * cache storage (`photo-cache.ts`) until the host has it. A reload shows the uploaded chips as they
 * were and restarts the others from the cache; a chip whose photo is gone says so and offers Remove.
 */

import { useCallback, useSyncExternalStore } from 'react';

import { isOkReply, replyError, replyNumber, replyText } from '../../connection';
import type { KelpiRuntime } from '../../state';
import { MAX_ATTACHMENTS, type ComposerMemory, type StoredAttachment } from '../session/composer-memory';
import { browserPhotoCache, type PhotoCache } from './photo-cache';
import { PhotoError, base64Bytes, browserGraphics, preparePhoto, type PreparedPhoto } from './prepare';

export type AttachmentState = 'preparing' | 'queued' | 'uploading' | 'uploaded' | 'failed';

export interface Attachment extends StoredAttachment {
    readonly state: AttachmentState;
    /** 0 to 1 while uploading, where the link can say how far it is; null where it cannot. */
    readonly progress: number | null;
    /** Why it failed, in a sentence. */
    readonly error: string | null;
    /** Retry can run: the prepared photo is still on the phone. */
    readonly retryable: boolean;
}

/** How a photo reaches the pane's host. */
export interface AttachmentUploader {
    connected(): boolean;
    /** Upload a prepared JPEG; resolves with where the host wrote it, rejects with `UploadError`. */
    upload(jpeg: Uint8Array, onProgress: (fraction: number | null) => void): Promise<{ readonly path: string; readonly bytes: number }>;
}

export class UploadError extends Error {}

export interface AttachmentDeps {
    readonly prepare: (file: Blob) => Promise<PreparedPhoto>;
    readonly cache: PhotoCache;
    readonly newID: () => string;
}

const defaultDeps = (): AttachmentDeps => ({
    prepare: (file) => preparePhoto(file, browserGraphics()),
    cache: browserPhotoCache(),
    newID: () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `p${String(Date.now())}${Math.random().toString(36).slice(2)}`)
});

let deps: AttachmentDeps | null = null;
const currentDeps = (): AttachmentDeps => {
    deps ??= defaultDeps();
    return deps;
};

/** Test seam: the pipeline, the cache and the ids. */
export function setAttachmentDeps(next: Partial<AttachmentDeps> | null): void {
    deps = next === null ? null : { ...currentDeps(), ...next };
}

export const LOST_PHOTO = 'Kelpi closed before this photo was uploaded. Remove it and attach it again.';
export const NOT_CONNECTED = 'Not connected to the host.';
export const TOO_MANY = `Up to ${String(MAX_ATTACHMENTS)} photos go in one message.`;

/** Uploads go one at a time across the page. */
let line: Promise<void> = Promise.resolve();

export interface AttachmentSet {
    readonly key: string;
    list(): readonly Attachment[];
    subscribe(listener: () => void): () => void;
    /** The pane's host, from the composer (or the shell, for a share): starts what is queued. */
    bind(uploader: AttachmentUploader): void;
    /** Photos picked, pasted or shared. Returns a notice when some did not fit. */
    add(files: readonly Blob[]): string | null;
    remove(id: string): void;
    retry(id: string): void;
    /** Every chip is uploaded (true with none). */
    ready(): boolean;
    /** For a send: the uploaded photos, and the chips cleared. Null while any is unfinished. */
    take(): readonly StoredAttachment[] | null;
    /** A send that failed: its photos back, ahead of any attached since. */
    restore(photos: readonly StoredAttachment[]): void;
}

function fromStored(entry: StoredAttachment): Attachment {
    return entry.path !== null
        ? { ...entry, state: 'uploaded', progress: 1, error: null, retryable: false }
        : { ...entry, state: 'queued', progress: null, error: null, retryable: true };
}

function toStored(entry: Attachment): StoredAttachment {
    return { id: entry.id, name: entry.name, path: entry.path, width: entry.width, height: entry.height, bytes: entry.bytes, thumb: entry.thumb };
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
        // A chip still being prepared has nothing worth keeping yet: its file is gone on a reload.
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

    const upload = async (id: string): Promise<void> => {
        lined.delete(id);
        if (!has(id) || uploader === null) return;
        if (!uploader.connected()) {
            patch(id, { state: 'failed', progress: null, error: NOT_CONNECTED, retryable: true });
            return;
        }
        const jpeg = prepared.get(id) ?? (await currentDeps().cache.get(id));
        if (!has(id)) return;
        if (jpeg === null) {
            patch(id, { state: 'failed', progress: null, error: LOST_PHOTO, retryable: false });
            return;
        }
        prepared.set(id, jpeg);
        patch(id, { state: 'uploading', progress: 0, error: null });
        try {
            const done = await uploader.upload(jpeg, (fraction) => {
                if (chips.find((chip) => chip.id === id)?.state === 'uploading') patch(id, { progress: fraction });
            });
            prepared.delete(id);
            void currentDeps().cache.delete(id);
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
        add: (files) => {
            const room = MAX_ATTACHMENTS - chips.length;
            const taken = files.slice(0, Math.max(0, room));
            for (const file of taken) {
                const id = currentDeps().newID();
                const name = (file as { name?: unknown }).name;
                chips = [
                    ...chips,
                    { id, name: typeof name === 'string' && name !== '' ? name : 'Photo', path: null, width: 0, height: 0, bytes: 0, thumb: '', state: 'preparing', progress: null, error: null, retryable: false }
                ];
                void currentDeps()
                    .prepare(file)
                    .then(async (photo) => {
                        if (!has(id)) return;
                        prepared.set(id, photo.jpeg);
                        await currentDeps().cache.put(id, photo.jpeg);
                        if (!has(id)) {
                            void currentDeps().cache.delete(id);
                            return;
                        }
                        patch(id, { state: 'queued', width: photo.width, height: photo.height, bytes: photo.jpeg.length, thumb: photo.thumb }, true);
                        enqueue(id);
                    })
                    .catch((error: unknown) => {
                        patch(id, { state: 'failed', error: error instanceof PhotoError ? error.message : "This photo couldn't be read on the phone.", retryable: false });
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
            const chip = chips.find((entry) => entry.id === id);
            if (chip === undefined || chip.state !== 'failed' || !chip.retryable) return;
            patch(id, { state: 'queued', error: null, progress: null });
            enqueue(id);
        },
        ready: () => chips.every((chip) => chip.state === 'uploaded'),
        take: () => {
            if (!chips.every((chip) => chip.state === 'uploaded')) return null;
            const photos = chips.map(toStored);
            chips = [];
            persist();
            emit();
            return photos;
        },
        restore: (photos) => {
            const back = photos.filter((photo) => !has(photo.id)).map(fromStored);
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

/**
 * `paste-image` with `type: false` (CHAT-VIEW.md §3.5) on the pane's own host: the daemon writes
 * `kelpi-clipboard-images/phone-<uuid>.jpg` in its temp folder (C9) and answers the path, typing
 * nothing. Progress is the socket's: how much of the one large frame has left the phone
 * (`bufferedAmount`), held short of the end until the host answers.
 */
export function runtimeUploader(runtime: KelpiRuntime, paneID: string, every: number = 100): AttachmentUploader {
    return {
        connected: () => runtime.connection.isConnected,
        upload: async (jpeg, onProgress) => {
            const data = base64Bytes(jpeg);
            const frame = data.length + FRAME_OVERHEAD;
            const before = runtime.connection.bufferedAmount;
            const reply = runtime.commands.pasteImage({ paneID, data, mime: 'image/jpeg', type: false }, { timeoutMs: uploadTimeoutMs(data.length) });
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
                if (!isOkReply(answer)) throw new UploadError(`The host refused it: ${replyError(answer)}.`);
                const path = replyText(answer, 'path');
                if (path === undefined || path === '') throw new UploadError('The host did not say where it put the photo. It may need a newer Kelpi.');
                return { path, bytes: replyNumber(answer, 'bytes') ?? jpeg.length };
            } finally {
                clearInterval(timer);
            }
        }
    };
}
