// @vitest-environment node
//
// Node's own Request, FormData, File and Response: a share is a real multipart POST here, parsed
// the way a browser's worker parses it.

import { describe, expect, it } from 'vitest';

import * as worker from '../../pwa/share-target';
import { buildWebManifest } from '../../pwa/manifest';
import { SHARE_CACHE, SHARE_FAILED, SHARE_HASH_PREFIX, SHARE_MAX_AGE_MS, SHARE_PREFIX, dropShare, readShareHash, readShares, type ShareCaches } from './share';
import { orderShareTargets, shareSheetTitle, type ShareTarget } from './PhoneShareSheet';
import { shareTargets } from './use-share';

const ORIGIN = 'https://studio.tail-example.ts.net:8443';

/** Cache storage in memory, enough of it for both ends: put, match, keys, delete. */
function fakeCaches() {
    const stores = new Map<string, Map<string, Response>>();
    const store = (name: string): Map<string, Response> => {
        let entries = stores.get(name);
        if (entries === undefined) {
            entries = new Map();
            stores.set(name, entries);
        }
        return entries;
    };
    const caches = {
        open: async (name: string) => {
            const entries = store(name);
            return {
                put: async (path: string, response: Response) => {
                    entries.set(path, response);
                },
                match: async (path: string) => entries.get(path)?.clone(),
                keys: async () => [...entries.keys()].map((path) => ({ url: `${ORIGIN}${path}` })),
                delete: async (path: string) => entries.delete(path)
            };
        }
    };
    return { caches: caches as typeof caches & ShareCaches, stores, paths: (name: string) => [...store(name).keys()].sort() };
}

function shareRequest(files: readonly File[], url = `${ORIGIN}/share-target`): Request {
    const form = new FormData();
    for (const file of files) form.append('photos', file);
    form.append('title', 'Gallery');
    return new Request(url, { method: 'POST', body: form });
}

const jpeg = (name: string, byte: number): File => new File([new Uint8Array([0xff, 0xd8, 0xff, byte])], name, { type: 'image/jpeg' });

describe('the two ends of a share agree', () => {
    it('on the cache, the paths and the fragment', () => {
        expect(SHARE_CACHE).toBe(worker.SHARE_CACHE);
        expect(SHARE_PREFIX).toBe(worker.SHARE_PREFIX);
        expect(SHARE_HASH_PREFIX).toBe(`#${worker.SHARE_HASH_KEY}=`);
        expect(SHARE_FAILED).toBe(worker.SHARE_FAILED);
        expect(buildWebManifest().share_target.action).toBe(worker.SHARE_TARGET_PATH);
        expect(buildWebManifest().share_target.params.files[0]?.name).toBe(worker.SHARE_FIELD);
    });
});

describe('the service worker taking a share', () => {
    it('knows a share from everything else', () => {
        expect(worker.isShareTargetPost({ method: 'POST', url: `${ORIGIN}/share-target`, origin: ORIGIN })).toBe(true);
        expect(worker.isShareTargetPost({ method: 'GET', url: `${ORIGIN}/share-target`, origin: ORIGIN })).toBe(false);
        expect(worker.isShareTargetPost({ method: 'POST', url: 'https://elsewhere.example/share-target', origin: ORIGIN })).toBe(false);
        expect(worker.isShareTargetPost({ method: 'POST', url: `${ORIGIN}/share-target/x`, origin: ORIGIN })).toBe(false);
        expect(worker.isShareTargetPost({ method: 'POST', url: 'not a url', origin: ORIGIN })).toBe(false);
    });

    it('keeps the photos and opens the app on the share, which the page then reads whole', async () => {
        const storage = fakeCaches();
        const response = await worker.receiveShare(shareRequest([jpeg('gate.jpg', 1), jpeg('sketch.jpg', 2)]), storage.caches, ORIGIN, 1_000_000, 0.5);
        expect(response.status).toBe(303);
        const id = worker.shareID(1_000_000, 0.5);
        expect(response.headers.get('location')).toBe(`${ORIGIN}/#kelpi-share=${id}`);
        expect(storage.paths('kelpi-share')).toEqual([`/__kelpi/share/${id}`, `/__kelpi/share/${id}/0`, `/__kelpi/share/${id}/1`]);

        expect(readShareHash(`#kelpi-share=${id}`)).toEqual({ kind: 'share', id });
        const shares = await readShares(storage.caches, 1_000_500);
        expect(shares).toHaveLength(1);
        expect(shares[0]?.id).toBe(id);
        const photos = shares[0]?.files ?? [];
        expect(photos.map((photo) => [photo.name, photo.type])).toEqual([
            ['gate.jpg', 'image/jpeg'],
            ['sketch.jpg', 'image/jpeg']
        ]);
        expect(Array.from(new Uint8Array(await (photos[1] as File).arrayBuffer()))).toEqual([0xff, 0xd8, 0xff, 2]);

        // Read, not taken: still there until the person picks a pane or says no.
        expect(await readShares(storage.caches, 1_000_500)).toHaveLength(1);
        await dropShare(id, storage.caches);
        expect(storage.paths('kelpi-share')).toEqual([]);
    });

    it('keeps files of any type (T9), at most ten, none empty and none over the size limit', () => {
        const big = { name: 'huge.jpg', type: 'image/jpeg', size: worker.SHARE_MAX_BYTES + 1 };
        const empty = { name: 'empty.txt', type: 'text/plain', size: 0 };
        const text = { name: 'notes.txt', type: 'text/plain', size: 10 };
        const untyped = { name: 'build', type: '', size: 7 };
        const many = Array.from({ length: 12 }, (_, index) => ({ name: `p${String(index)}.png`, type: 'image/png', size: 5 }));
        expect(worker.sharedFiles([big, empty, text, 'a string', untyped, ...many]).map((file) => file.name)).toEqual(['notes.txt', 'build', ...many.slice(0, 8).map((file) => file.name)]);
    });

    it('keeps a PDF and a text file beside a photo, and the page reads each back with its own name and type', async () => {
        const storage = fakeCaches();
        const pdf = new File(['%PDF-1.4\n% synthetic survey\n'], 'Gate survey.pdf', { type: 'application/pdf' });
        const notes = new File(['north gate opens left'], 'notes', { type: '' });
        const response = await worker.receiveShare(shareRequest([jpeg('gate.jpg', 1), pdf, notes]), storage.caches, ORIGIN, 2_000_000, 0.25);
        const id = worker.shareID(2_000_000, 0.25);
        expect(response.headers.get('location')).toBe(`${ORIGIN}/#kelpi-share=${id}`);
        expect(storage.paths('kelpi-share')).toEqual([`/__kelpi/share/${id}`, `/__kelpi/share/${id}/0`, `/__kelpi/share/${id}/1`, `/__kelpi/share/${id}/2`]);
        const files = (await readShares(storage.caches, 2_000_100))[0]?.files ?? [];
        expect(files.map((file) => [file.name, file.type])).toEqual([
            ['gate.jpg', 'image/jpeg'],
            ['Gate survey.pdf', 'application/pdf'],
            // A part sent with no type is `application/octet-stream`, as multipart has it.
            ['notes', 'application/octet-stream']
        ]);
        expect(await (files[1] as File).text()).toBe('%PDF-1.4\n% synthetic survey\n');
        expect(shareSheetTitle(files, false)).toBe('Attach 1 photo and 2 files to…');
    });

    it('still opens the app when nothing usable came, or the form could not be read, and says so there', async () => {
        const storage = fakeCaches();
        const none = await worker.receiveShare(shareRequest([new File([], 'empty.txt', { type: 'text/plain' })]), storage.caches, ORIGIN, 1, 0.1);
        expect(none.status).toBe(303);
        expect(none.headers.get('location')).toBe(`${ORIGIN}/#kelpi-share=failed`);
        const broken = await worker.receiveShare(new Request(`${ORIGIN}/share-target`, { method: 'POST', body: 'not a form', headers: { 'content-type': 'multipart/form-data; boundary=x' } }), storage.caches, ORIGIN, 1, 0.1);
        expect(broken.headers.get('location')).toBe(`${ORIGIN}/#kelpi-share=failed`);
        expect(storage.paths('kelpi-share')).toEqual([]);
        expect(readShareHash('#kelpi-share=failed')).toEqual({ kind: 'failed' });
    });
});

describe('the page reading shares', () => {
    it('reads the fragment, and only its own', () => {
        expect(readShareHash('')).toBeNull();
        expect(readShareHash('#kelpi-open=origin/w/p')).toBeNull();
        expect(readShareHash('#kelpi-share=lq2x-1a')).toEqual({ kind: 'share', id: 'lq2x-1a' });
        expect(readShareHash('#kelpi-share=../../etc')).toEqual({ kind: 'failed' });
        expect(readShareHash('#kelpi-share=%E0%A4%A')).toEqual({ kind: 'failed' });
    });

    it('reads every share oldest first, and drops one left more than a day', async () => {
        const storage = fakeCaches();
        await worker.receiveShare(shareRequest([jpeg('new.jpg', 3)]), storage.caches, ORIGIN, SHARE_MAX_AGE_MS + 5_000, 0.2);
        await worker.receiveShare(shareRequest([jpeg('old.jpg', 4)]), storage.caches, ORIGIN, 4_000, 0.3);
        await worker.receiveShare(shareRequest([jpeg('older.jpg', 5)]), storage.caches, ORIGIN, 1_000, 0.4);
        const now = SHARE_MAX_AGE_MS + 3_000;
        const shares = await readShares(storage.caches, now);
        expect(shares.map((share) => share.files[0]?.name)).toEqual(['old.jpg', 'new.jpg']);
        expect(storage.paths('kelpi-share').some((path) => path.startsWith(`/__kelpi/share/${worker.shareID(1_000, 0.4)}`))).toBe(false);
    });

    it('reads nothing where there is no cache storage', async () => {
        expect(await readShares(undefined)).toEqual([]);
    });
});

describe('what the sheet calls a share (T9)', () => {
    const file = (name: string, type: string): File => new File(['x'], name, { type });
    it('counts photos and files apart, an image with no type by its name', () => {
        expect(shareSheetTitle([file('a.jpg', 'image/jpeg')], false)).toBe('Attach 1 photo to…');
        expect(shareSheetTitle([file('a.jpg', 'image/jpeg'), file('IMG_0412.HEIC', '')], false)).toBe('Attach 2 photos to…');
        expect(shareSheetTitle([file('survey.pdf', 'application/pdf')], false)).toBe('Attach 1 file to…');
        expect(shareSheetTitle([file('survey.pdf', 'application/pdf'), file('notes.txt', 'text/plain')], false)).toBe('Attach 2 files to…');
        expect(shareSheetTitle([file('a.png', 'image/png'), file('b.png', 'image/png'), file('logs.zip', 'application/zip')], false)).toBe('Attach 2 photos and 1 file to…');
        expect(shareSheetTitle([], true)).toBe('Shared files');
    });
});

describe('which pane the photos go to', () => {
    const target = (paneID: string, fields: Partial<ShareTarget> = {}): ShareTarget => ({
        hostKey: 'origin',
        hostName: 'Studio',
        workspaceID: 'w',
        workspaceName: 'paddock',
        paneID,
        title: 'Claude',
        waiting: false,
        last: false,
        status: 'idle',
        ...fields
    });

    it('puts the panes waiting for the person first, then the one last opened, then the rest in order', () => {
        const ordered = orderShareTargets([target('a'), target('b', { last: true }), target('c', { waiting: true }), target('d'), target('e', { waiting: true })]);
        expect(ordered.map((entry) => entry.paneID)).toEqual(['c', 'e', 'b', 'a', 'd']);
    });

    it('lists the Claude and Codex panes of the hosts with a live link, never a shell', () => {
        const pane = (id: string, agentKind: string | null, status: string, extra: Record<string, unknown> = {}) => ({
            id,
            type: 'shell',
            agentKind,
            status,
            title: '',
            label: null,
            workingDirectory: '/Users/me/paddock',
            ...extra
        });
        const reading = (key: string, connection: string, panes: unknown[]) => ({
            host: { key, name: key === 'origin' ? 'Studio' : 'Laptop' },
            connection,
            known: true,
            otherVersion: false,
            offlineSince: null,
            workspaces: [{ id: `w-${key}`, name: 'paddock', panes }]
        });
        const fleet = [
            reading('origin', 'connected', [pane('p1', 'claude', 'waitingForInput'), pane('p2', null, 'idle'), pane('p3', 'codex', 'running', { label: 'review' }), pane('p4', 'claude', 'idle', { type: 'markdown' })]),
            reading('phone:laptop', 'reconnecting', [pane('p5', 'claude', 'idle')])
        ];
        const targets = shareTargets(fleet as never, 'origin/p3');
        expect(targets.map((entry) => [entry.paneID, entry.title, entry.waiting, entry.last, entry.status])).toEqual([
            ['p1', 'Claude', true, false, 'finished'],
            ['p3', 'review', false, true, 'working']
        ]);
    });
});
