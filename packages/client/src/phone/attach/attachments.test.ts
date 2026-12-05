import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { KelpiRuntime } from '../../state';
import { composerKey, createComposerMemory, type ComposerMemory } from '../session/composer-memory';
import { createMemoryStorage } from '../session/testing';
import {
    LOST_PHOTO,
    NOT_CONNECTED,
    TOO_MANY,
    UploadError,
    attachmentSet,
    resetAttachmentSets,
    runtimeUploader,
    setAttachmentDeps,
    uploadTimeoutMs,
    type AttachmentUploader
} from './attachments';
import { memoryPhotoCache } from './photo-cache';
import { PhotoError, type PreparedPhoto } from './prepare';

const KEY = composerKey('origin', 'PANE-1');

const flush = async (): Promise<void> => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
};

let ids = 0;
let cache = memoryPhotoCache();

function prepared(byte: number): PreparedPhoto {
    return { jpeg: new Uint8Array([0xff, 0xd8, 0xff, byte]), width: 1568, height: 1176, thumb: `data:image/jpeg;base64,THUMB${String(byte)}` };
}

beforeEach(() => {
    ids = 0;
    cache = memoryPhotoCache();
    setAttachmentDeps({
        prepare: async (file) => {
            const tag = (file as File).name;
            if (tag === 'broken.heic') throw new PhotoError("This photo couldn't be read on the phone.");
            return prepared(tag.length);
        },
        cache,
        newID: () => {
            ids += 1;
            return `photo-${String(ids)}`;
        }
    });
});

afterEach(() => {
    resetAttachmentSets();
    setAttachmentDeps(null);
});

/** An uploader whose answers the test gives, one upload at a time. */
function fakeUploader(connected = true) {
    const calls: { jpeg: Uint8Array; progress: (fraction: number | null) => void; resolve: (path: string) => void; reject: (error: Error) => void }[] = [];
    const uploader: AttachmentUploader = {
        connected: () => connected,
        upload: (jpeg, progress) =>
            new Promise((resolve, reject) => {
                calls.push({ jpeg, progress, resolve: (path) => resolve({ path, bytes: jpeg.length }), reject });
            })
    };
    return { uploader, calls };
}

const file = (name: string): File => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/jpeg' });

function setup(memory: ComposerMemory = createComposerMemory({ storage: createMemoryStorage() })) {
    const set = attachmentSet(KEY, memory);
    return { set, memory, states: () => set.list().map((chip) => chip.state) };
}

describe('a photo, picked', () => {
    it('is prepared, uploaded, and remembered with its path and thumbnail', async () => {
        const { set, memory, states } = setup();
        const host = fakeUploader();
        set.bind(host.uploader);
        expect(set.add([file('gate.jpg')])).toBeNull();
        expect(states()).toEqual(['preparing']);
        // Nothing worth keeping until it is prepared.
        expect(memory.get(KEY).attachments).toEqual([]);
        await flush();
        expect(states()).toEqual(['uploading']);
        expect(cache.ids()).toEqual(['photo-1']);
        expect(memory.get(KEY).attachments).toMatchObject([{ id: 'photo-1', path: null, width: 1568, height: 1176, thumb: 'data:image/jpeg;base64,THUMB8' }]);
        expect(set.ready()).toBe(false);

        host.calls[0]?.progress(0.62);
        expect(set.list()[0]?.progress).toBe(0.62);
        host.calls[0]?.resolve('/tmp/kelpi-clipboard-images/phone-1.jpg');
        await flush();
        expect(states()).toEqual(['uploaded']);
        expect(set.ready()).toBe(true);
        expect(memory.get(KEY).attachments).toMatchObject([{ id: 'photo-1', path: '/tmp/kelpi-clipboard-images/phone-1.jpg' }]);
        // On the host now: the phone lets the prepared copy go.
        expect(cache.ids()).toEqual([]);
    });

    it('uploads one photo at a time, in order', async () => {
        const { set } = setup();
        const host = fakeUploader();
        set.bind(host.uploader);
        set.add([file('a.jpg'), file('bb.jpg')]);
        await flush();
        expect(host.calls).toHaveLength(1);
        expect(set.list().map((chip) => chip.state)).toEqual(['uploading', 'queued']);
        host.calls[0]?.resolve('/tmp/a.jpg');
        await flush();
        expect(host.calls).toHaveLength(2);
        expect(Array.from(host.calls[1]?.jpeg ?? [])).toEqual([0xff, 0xd8, 0xff, 6]);
    });

    it('waits for a host before it uploads', async () => {
        const { set, states } = setup();
        set.add([file('gate.jpg')]);
        await flush();
        expect(states()).toEqual(['queued']);
        const host = fakeUploader();
        set.bind(host.uploader);
        await flush();
        expect(host.calls).toHaveLength(1);
    });

    it('takes at most ten and says so', () => {
        const { set } = setup();
        expect(set.add(Array.from({ length: 12 }, (_, index) => file(`p${String(index)}.jpg`)))).toBe(TOO_MANY);
        expect(set.list()).toHaveLength(10);
        expect(set.add([file('one-more.jpg')])).toBe(TOO_MANY);
    });
});

describe('a photo that fails', () => {
    it('turns red with the reason, and Retry sends it again from the prepared copy', async () => {
        const { set, states } = setup();
        const host = fakeUploader();
        set.bind(host.uploader);
        set.add([file('gate.jpg')]);
        await flush();
        host.calls[0]?.reject(new UploadError('The host refused it: pasted image is over the limit.'));
        await flush();
        expect(states()).toEqual(['failed']);
        expect(set.list()[0]).toMatchObject({ error: 'The host refused it: pasted image is over the limit.', retryable: true });
        expect(set.ready()).toBe(false);
        expect(set.take()).toBeNull();

        set.retry('photo-1');
        await flush();
        expect(host.calls).toHaveLength(2);
        host.calls[1]?.resolve('/tmp/gate.jpg');
        await flush();
        expect(states()).toEqual(['uploaded']);
    });

    it('fails at once with no link, and retries when asked', async () => {
        const { set } = setup();
        set.bind(fakeUploader(false).uploader);
        set.add([file('gate.jpg')]);
        await flush();
        expect(set.list()[0]).toMatchObject({ state: 'failed', error: NOT_CONNECTED, retryable: true });
        const host = fakeUploader(true);
        set.bind(host.uploader);
        set.retry('photo-1');
        await flush();
        expect(host.calls).toHaveLength(1);
    });

    it('says when the phone cannot read a photo, with nothing to retry', async () => {
        const { set } = setup();
        set.bind(fakeUploader().uploader);
        set.add([file('broken.heic')]);
        await flush();
        expect(set.list()[0]).toMatchObject({ state: 'failed', retryable: false, error: "This photo couldn't be read on the phone." });
        set.retry('photo-1');
        expect(set.list()[0]?.state).toBe('failed');
    });
});

describe('removing', () => {
    it('takes the chip off, lets the prepared copy go, and ignores an upload that finishes after', async () => {
        const { set, memory } = setup();
        const host = fakeUploader();
        set.bind(host.uploader);
        set.add([file('gate.jpg')]);
        await flush();
        set.remove('photo-1');
        expect(set.list()).toEqual([]);
        expect(memory.get(KEY).attachments).toEqual([]);
        await flush();
        expect(cache.ids()).toEqual([]);
        host.calls[0]?.resolve('/tmp/late.jpg');
        await flush();
        expect(set.list()).toEqual([]);
    });
});

describe('sending', () => {
    it('hands over the uploaded photos and clears the chips; a failed send puts them back first', async () => {
        const { set } = setup();
        const host = fakeUploader();
        set.bind(host.uploader);
        set.add([file('a.jpg')]);
        await flush();
        host.calls[0]?.resolve('/tmp/a.jpg');
        await flush();
        const taken = set.take();
        expect(taken).toMatchObject([{ id: 'photo-1', path: '/tmp/a.jpg' }]);
        expect(set.list()).toEqual([]);
        // A new photo attached while the send was out, then the send failed.
        set.add([file('later.jpg')]);
        set.restore(taken ?? []);
        expect(set.list().map((chip) => chip.id)).toEqual(['photo-1', 'photo-2']);
        expect(set.list()[0]?.state).toBe('uploaded');
    });
});

describe('the draft remembers', () => {
    it('keeps uploaded photos and restarts unfinished ones after a reload', async () => {
        const memory = createComposerMemory({ storage: createMemoryStorage() });
        const first = setup(memory);
        const host = fakeUploader();
        first.set.bind(host.uploader);
        first.set.add([file('a.jpg'), file('bb.jpg')]);
        await flush();
        host.calls[0]?.resolve('/tmp/a.jpg');
        await flush();
        // The second is mid-upload when the page goes.
        expect(first.states()).toEqual(['uploaded', 'uploading']);

        resetAttachmentSets();
        const again = setup(memory);
        expect(again.states()).toEqual(['uploaded', 'queued']);
        expect(again.set.list()[0]).toMatchObject({ path: '/tmp/a.jpg', thumb: 'data:image/jpeg;base64,THUMB5' });
        const fresh = fakeUploader();
        again.set.bind(fresh.uploader);
        await flush();
        // From the prepared copy the cache kept.
        expect(Array.from(fresh.calls[0]?.jpeg ?? [])).toEqual([0xff, 0xd8, 0xff, 6]);
        fresh.calls[0]?.resolve('/tmp/bb.jpg');
        await flush();
        expect(again.states()).toEqual(['uploaded', 'uploaded']);
    });

    it('says a photo is lost when its prepared copy did not survive', async () => {
        const memory = createComposerMemory({ storage: createMemoryStorage() });
        memory.setAttachments(KEY, [{ id: 'gone', name: 'gate.jpg', path: null, width: 10, height: 10, bytes: 3, thumb: '' }]);
        const { set } = setup(memory);
        set.bind(fakeUploader().uploader);
        await flush();
        expect(set.list()[0]).toMatchObject({ state: 'failed', error: LOST_PHOTO, retryable: false });
    });

    it('is the same set for the same pane while the page lives', () => {
        const memory = createComposerMemory({ storage: createMemoryStorage() });
        expect(attachmentSet(KEY, memory)).toBe(attachmentSet(KEY, memory));
    });
});

describe('the upload over the host', () => {
    function fakeRuntime(answer: Promise<Record<string, unknown>>, buffered: (number | null)[]) {
        const sent: Record<string, unknown>[] = [];
        let read = 0;
        const runtime = {
            connection: {
                isConnected: true,
                get bufferedAmount() {
                    const value = buffered[Math.min(read, buffered.length - 1)] ?? null;
                    read += 1;
                    return value;
                }
            },
            commands: {
                pasteImage: (input: Record<string, unknown>, options: Record<string, unknown>) => {
                    sent.push({ ...input, ...options });
                    return answer;
                }
            }
        } as unknown as KelpiRuntime;
        return { runtime, sent };
    }

    it('sends a JPEG with type false, reports how much has left the phone, and answers the path', async () => {
        vi.useFakeTimers();
        try {
            let answer: (reply: Record<string, unknown>) => void = () => undefined;
            const reply = new Promise<Record<string, unknown>>((resolve) => {
                answer = resolve;
            });
            const jpeg = new Uint8Array(3000).fill(7);
            const frame = Math.ceil(3000 / 3) * 4 + 200;
            // Before the send, then as the frame drains.
            const { runtime, sent } = fakeRuntime(reply, [0, frame, frame / 2, 0]);
            const progress: (number | null)[] = [];
            const done = runtimeUploader(runtime, 'PANE-1', 100).upload(jpeg, (fraction) => progress.push(fraction));
            await vi.advanceTimersByTimeAsync(250);
            expect(sent[0]).toMatchObject({ paneID: 'PANE-1', mime: 'image/jpeg', type: false, timeoutMs: uploadTimeoutMs(4000) });
            expect(progress.slice(0, 3)).toEqual([0, 0.5, 0.96]);
            answer({ ok: true, pane_id: 'PANE-1', path: '/var/folders/T/kelpi-clipboard-images/phone-abc.jpg', bytes: 3000 });
            await expect(done).resolves.toEqual({ path: '/var/folders/T/kelpi-clipboard-images/phone-abc.jpg', bytes: 3000 });
        } finally {
            vi.useRealTimers();
        }
    });

    it('turns a refusal, a reply with no path and a lost link into reasons', async () => {
        const refuse = fakeRuntime(Promise.resolve({ ok: false, error: 'paste-image supports image/png only' }), [null]);
        await expect(runtimeUploader(refuse.runtime, 'P').upload(new Uint8Array(4), () => undefined)).rejects.toThrow('The host refused it: paste-image supports image/png only.');
        const old = fakeRuntime(Promise.resolve({ ok: true }), [null]);
        await expect(runtimeUploader(old.runtime, 'P').upload(new Uint8Array(4), () => undefined)).rejects.toThrow(/newer Kelpi/);
        const lost = fakeRuntime(Promise.reject(new Error('timeout')), [null]);
        await expect(runtimeUploader(lost.runtime, 'P').upload(new Uint8Array(4), () => undefined)).rejects.toBeInstanceOf(UploadError);
    });

    it('gives a slow link time: 30 s of silence plus 25 KB a second', () => {
        expect(uploadTimeoutMs(0)).toBe(30_000);
        expect(uploadTimeoutMs(1_000_000)).toBe(70_000);
    });
});
