/**
 * `upload-file` (task T9, socket-handlers.md §15.7a): the safe name, where and how the file is
 * written, the caps, and who may call it (never a plugin's session, and no operation hook sees it).
 * Synthetic files only, in a temp folder of the test's own.
 */

import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { PHONE_FILES_DIR, UPLOAD_LIMITS, WS_PROTOCOL_VERSION, type JsonObject } from '@kelpi/protocol';

import type { ControlDispatcher } from '../seams.js';
import { CHAT_PANE, CHAT_WORKSPACE, chatFixture, eventually } from '../transcripts/chat-testing.js';
import { createSyncHub } from './sync.js';
import { recordingTransport } from './testing.js';
import { UPLOAD_NAME_FALLBACK, createUploadChannel, safeUploadName } from './upload.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const b64 = (text: string | Uint8Array): string => Buffer.from(text).toString('base64');

describe('the safe name', () => {
    it('is the base name only: no folder of the request survives', () => {
        expect(safeUploadName('../../etc/passwd')).toBe('passwd');
        expect(safeUploadName('/Users/someone/Gate survey.pdf')).toBe('Gate survey.pdf');
        expect(safeUploadName('C:\\Users\\someone\\notes.txt')).toBe('notes.txt');
        expect(safeUploadName('a/b\\c/d.csv')).toBe('d.csv');
        expect(safeUploadName('trailing/')).toBe(UPLOAD_NAME_FALLBACK);
    });

    it('drops control characters and the marks that reorder or hide a name', () => {
        expect(safeUploadName('line\nbreak\u0000.txt')).toBe('linebreak.txt');
        expect(safeUploadName('tab\there\u007f\u009b.md')).toBe('tabhere.md');
        // Shown as "invoiceexe.pdf" with the override left in.
        expect(safeUploadName('invoice\u202Efdp.exe')).toBe('invoicefdp.exe');
        expect(safeUploadName('zero\u200bwidth\ufeff.txt')).toBe('zerowidth.txt');
        // A separator hidden behind a control character is still a separator.
        expect(safeUploadName('../\u0000../x.pdf')).toBe('x.pdf');
    });

    it('drops leading dots and white space, so nothing is hidden and nothing is . or ..', () => {
        expect(safeUploadName('.bashrc')).toBe('bashrc');
        expect(safeUploadName('...hidden.txt')).toBe('hidden.txt');
        expect(safeUploadName('. . .env')).toBe('env');
        expect(safeUploadName('  padded name.pdf  ')).toBe('padded name.pdf');
        expect(safeUploadName('..')).toBe(UPLOAD_NAME_FALLBACK);
        expect(safeUploadName('.')).toBe(UPLOAD_NAME_FALLBACK);
        expect(safeUploadName('\u0001\u0002')).toBe(UPLOAD_NAME_FALLBACK);
        expect(safeUploadName('   ')).toBe(UPLOAD_NAME_FALLBACK);
    });

    it('keeps the characters a person names files with, in NFC', () => {
        expect(safeUploadName('Paddock (north) #2, draft & final.pdf')).toBe('Paddock (north) #2, draft & final.pdf');
        expect(safeUploadName('Ma\u0304ori place names.csv')).toBe('M\u0101ori place names.csv');
        expect(safeUploadName('地図.png')).toBe('地図.png');
    });

    it('gives a name with no extension the one its type has, and leaves any other alone', () => {
        expect(safeUploadName('notes', 'text/plain')).toBe('notes.txt');
        expect(safeUploadName('scan', 'application/pdf')).toBe('scan.pdf');
        expect(safeUploadName('..', 'application/pdf')).toBe('file.pdf');
        expect(safeUploadName('notes', 'application/x-unknown')).toBe('notes');
        expect(safeUploadName('notes.md', 'application/pdf')).toBe('notes.md');
        expect(safeUploadName('archive.tar.gz', 'application/gzip')).toBe('archive.tar.gz');
    });

    it(`is at most ${String(UPLOAD_LIMITS.nameBytes)} bytes, cut from the stem so the extension stays, never mid-character`, () => {
        const long = safeUploadName(`${'x'.repeat(300)}.pdf`);
        expect(Buffer.byteLength(long)).toBe(UPLOAD_LIMITS.nameBytes);
        expect(long.endsWith('.pdf')).toBe(true);
        const wide = safeUploadName(`${'é'.repeat(200)}.txt`);
        expect(Buffer.byteLength(wide)).toBeLessThanOrEqual(UPLOAD_LIMITS.nameBytes);
        expect(wide).toBe(`${'é'.repeat(58)}.txt`);
        const emoji = safeUploadName('🐑'.repeat(100));
        expect(Buffer.byteLength(emoji)).toBeLessThanOrEqual(UPLOAD_LIMITS.nameBytes);
        expect([...emoji].every((character) => character === '🐑')).toBe(true);
    });
});

function channel(options: { root?: string } = {}) {
    const f = chatFixture();
    const temp = options.root ?? fs.mkdtempSync(join(tmpdir(), 'kelpi-upload-'));
    let minted = 0;
    const errors: string[] = [];
    const uploads = createUploadChannel({
        store: f.store,
        tmpdir: () => temp,
        mint: () => {
            minted += 1;
            return `AAAAAAAA-0000-4000-8000-${String(minted).padStart(12, '0')}`;
        },
        onError: (error) => errors.push(error.message)
    });
    cleanups.push(() => {
        f.dispose();
        fs.rmSync(temp, { recursive: true, force: true });
    });
    const run = (payload: Record<string, unknown>): Promise<JsonObject> => uploads.run('upload-file', { command: 'upload-file', pane_id: CHAT_PANE, ...payload });
    return { f, temp, run, errors, root: join(temp, PHONE_FILES_DIR) };
}

describe('writing the file', () => {
    it('writes the bytes unchanged under the temp folder, a folder of its own per file, owner-only', async () => {
        const t = channel();
        const pdf = '%PDF-1.4\n% synthetic\n';
        const reply = await t.run({ name: 'Gate survey.pdf', mime: 'application/pdf', data: b64(pdf) });
        const path = join(t.root, 'aaaaaaaa-0000-4000-8000-000000000001', 'Gate survey.pdf');
        expect(reply).toEqual({ ok: true, pane_id: CHAT_PANE, path, name: 'Gate survey.pdf', bytes: pdf.length });
        expect(fs.readFileSync(path, 'utf8')).toBe(pdf);
        expect(fs.statSync(path).mode & 0o777).toBe(0o600);
        expect(fs.statSync(join(t.root, 'aaaaaaaa-0000-4000-8000-000000000001')).mode & 0o777).toBe(0o700);
        expect(fs.statSync(t.root).mode & 0o777).toBe(0o700);

        // The same name again is a second file beside it, never the first one overwritten.
        const again = await t.run({ name: 'Gate survey.pdf', data: b64('second') });
        expect(again['path']).toBe(join(t.root, 'aaaaaaaa-0000-4000-8000-000000000002', 'Gate survey.pdf'));
        expect(fs.readFileSync(path, 'utf8')).toBe(pdf);
    });

    it('writes the safe name, never a path the request named', async () => {
        const t = channel();
        const reply = await t.run({ name: '../../../.ssh/authorized_keys', data: b64('x') });
        expect(reply).toMatchObject({ ok: true, name: 'authorized_keys' });
        expect(String(reply['path']).startsWith(`${t.root}/`)).toBe(true);
        expect(fs.existsSync(join(t.temp, '.ssh'))).toBe(false);
    });

    it('writes an empty file, which is still a file', async () => {
        const t = channel();
        const reply = await t.run({ name: 'empty.txt', data: '' });
        expect(reply).toMatchObject({ ok: true, bytes: 0 });
        expect(fs.readFileSync(String(reply['path'])).byteLength).toBe(0);
    });

    it('never writes into a minted folder that already exists', async () => {
        const t = channel();
        fs.mkdirSync(join(t.root, 'aaaaaaaa-0000-4000-8000-000000000001'), { recursive: true });
        const reply = await t.run({ name: 'a.txt', data: b64('a') });
        expect(reply).toMatchObject({ ok: false, code: 'failed' });
        expect(t.errors).toHaveLength(1);
    });

    it('narrows a shared folder another run left wide open, and refuses one that is a link', async () => {
        const t = channel();
        fs.mkdirSync(t.root, { recursive: true, mode: 0o777 });
        fs.chmodSync(t.root, 0o777);
        expect((await t.run({ name: 'a.txt', data: b64('a') }))['ok']).toBe(true);
        expect(fs.statSync(t.root).mode & 0o777).toBe(0o700);

        const elsewhere = fs.mkdtempSync(join(tmpdir(), 'kelpi-upload-elsewhere-'));
        cleanups.push(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
        const linked = channel();
        fs.symlinkSync(elsewhere, linked.root);
        const reply = await linked.run({ name: 'a.txt', data: b64('a') });
        expect(reply).toMatchObject({ ok: false, code: 'failed' });
        expect(String(reply['error'])).toMatch(/is not a folder/);
        expect(fs.readdirSync(elsewhere)).toEqual([]);
    });
});

describe('what is refused', () => {
    it('a request that does not decode, before anything is written', async () => {
        const t = channel();
        expect(await t.run({ name: '', data: '' })).toMatchObject({ ok: false, code: 'bad-request', error: 'upload-file requires name' });
        expect(await t.run({ pane_id: '../x', name: 'a', data: '' })).toMatchObject({ ok: false, code: 'bad-request' });
        expect(await t.run({ name: 'a', mime: 'not a type', data: '' })).toMatchObject({ ok: false, code: 'bad-request' });
        expect(fs.existsSync(t.root)).toBe(false);
    });

    it('a pane that is not there, or not a terminal pane', async () => {
        const t = channel();
        expect(await t.run({ pane_id: 'DDDDDDDD-0000-4000-8000-00000000FFFF', name: 'a', data: '' })).toMatchObject({ ok: false, code: 'no-pane' });
        t.f.store.dispatch({ type: 'open-markdown-pane', workspaceID: CHAT_WORKSPACE, paneID: 'DDDDDDDD-0000-4000-8000-0000000000D1', filePath: '/tmp/a.md', now: 1 });
        const markdown = await t.run({ pane_id: 'DDDDDDDD-0000-4000-8000-0000000000D1', name: 'a', data: '' });
        expect(markdown).toEqual({ ok: false, code: 'no-pane', error: "pane 'DDDDDDDD-0000-4000-8000-0000000000D1' is not a terminal pane" });
        expect(fs.existsSync(t.root)).toBe(false);
    });

    it('data that is not base64', async () => {
        const t = channel();
        for (const data of ['@@@@', 'abc', 'AA==AAAA', 'aGVsbG8=\n', 'aGVs bG8=']) {
            expect(await t.run({ name: 'a.txt', data }), JSON.stringify(data)).toMatchObject({ ok: false, code: 'bad-request', error: 'upload-file data is not base64' });
        }
        expect(fs.existsSync(t.root)).toBe(false);
    });

    it(`a file over ${String(UPLOAD_LIMITS.fileBytes / (1024 * 1024))} MB: on its encoded length well over, after decoding just over; the limit itself is written`, async () => {
        const t = channel();
        const max = UPLOAD_LIMITS.fileBytes;
        // Far over: a string of the right alphabet, refused on its length alone.
        const huge = 'A'.repeat(Math.ceil(((max + 4096) * 4) / 3 / 4) * 4);
        expect(await t.run({ name: 'huge.bin', data: huge })).toEqual({ ok: false, code: 'too-large', error: 'the file is over the 25 MB limit' });
        expect(fs.existsSync(t.root)).toBe(false);
        // One byte over: the encoded length cannot tell, the decoded one does.
        const over = await t.run({ name: 'over.bin', data: Buffer.alloc(max + 1).toString('base64') });
        expect(over).toMatchObject({ ok: false, code: 'too-large' });
        expect(String(over['error'])).toMatch(/over the 25 MB limit/);
        expect(fs.existsSync(t.root)).toBe(false);
        const exact = await t.run({ name: 'exact.bin', data: Buffer.alloc(max, 7).toString('base64') });
        expect(exact).toMatchObject({ ok: true, bytes: max });
        expect(fs.statSync(String(exact['path'])).size).toBe(max);
    });
});

describe('on the sync channel', () => {
    function hub(options: { uploads?: boolean; hooks?: string[] } = {}) {
        const f = chatFixture();
        const temp = fs.mkdtempSync(join(tmpdir(), 'kelpi-upload-hub-'));
        const dispatcher: ControlDispatcher = (_message, reply) => {
            reply?.send({ ok: true });
            reply?.close();
        };
        const hooked = options.hooks ?? [];
        const plugins = {
            hasOperationHooks: () => true,
            interceptOperation: async (payload: JsonObject, _context: unknown, _source: unknown, run: () => Promise<JsonObject>) => {
                hooked.push(String(payload['command']));
                return run();
            },
            run: () => undefined
        };
        const created = createSyncHub({
            store: f.store,
            dispatcher,
            daemon: { version: '0.1.0', build: '42', pid: 4242 },
            plugins: plugins as never,
            ...(options.uploads === false ? {} : { uploads: createUploadChannel({ store: f.store, tmpdir: () => temp }) })
        });
        cleanups.push(() => {
            created.close();
            f.dispose();
            fs.rmSync(temp, { recursive: true, force: true });
        });
        const transport = recordingTransport();
        const session = created.createSession(transport);
        session.handleMessage(JSON.stringify({ type: 'hello', protocolVersion: WS_PROTOCOL_VERSION, token: '', client: { kind: 'browser', name: 'phone' } }));
        let next = 0;
        const send = async (payload: Record<string, unknown>): Promise<JsonObject> => {
            next += 1;
            const id = `u${String(next)}`;
            session.handleMessage(JSON.stringify({ type: 'command', id, payload }));
            await eventually(() => transport.json.some((m) => m['type'] === 'command-reply' && m['id'] === id), 3000, `reply ${id}`);
            return transport.json.find((m) => m['type'] === 'command-reply' && m['id'] === id)?.['reply'] as JsonObject;
        };
        return { hub: created, send, temp, hooked };
    }

    it('writes for a window or a phone, WS-only, and no operation hook ever sees the bytes', async () => {
        const hooks: string[] = [];
        const t = hub({ hooks });
        const reply = await t.send({ command: 'upload-file', pane_id: CHAT_PANE, name: 'notes.txt', mime: 'text/plain', data: b64('gate on the left') });
        expect(reply).toMatchObject({ ok: true, pane_id: CHAT_PANE, name: 'notes.txt', bytes: 16 });
        expect(fs.readFileSync(String(reply['path']), 'utf8')).toBe('gate on the left');
        expect(hooks).toEqual([]);
    });

    it("never a plugin's session", async () => {
        const t = hub();
        const reply = await t.hub.executeCommand({ command: 'upload-file', pane_id: CHAT_PANE, name: 'a.txt', data: b64('a') }, { daemonID: 'D' }, new AbortController().signal);
        expect(reply).toEqual({ ok: false, error: 'uploads are not available to plugins', code: 'not-allowed' });
        expect(fs.existsSync(join(t.temp, PHONE_FILES_DIR))).toBe(false);
    });

    it('says so on a daemon composed without uploads', async () => {
        const t = hub({ uploads: false });
        expect(await t.send({ command: 'upload-file', pane_id: CHAT_PANE, name: 'a.txt', data: '' })).toEqual({ ok: false, error: 'uploads are not available', code: 'failed' });
    });
});
