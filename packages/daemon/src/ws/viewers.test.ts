/**
 * `transcript-file` and the viewer panes it opens (CHAT-VIEW.md §3.4, §4 rule 4, C5; phone Chat
 * T6), end to end through the sync hub over the real transcript, content and csv services and a
 * synthetic transcript whose session wrote, read and edited real (synthetic) files:
 *
 *   - security: forged paths (not named, not in the workspace), traversal, symlinks out, secrets,
 *     size caps, forged image refs, the asset credential (never a WebSocket), plugin sessions,
 *     another connection's viewer, and what the asset route serves for a viewer pane;
 *   - the lifecycle: opened outside every layout (the store, its layout, focus and tabs never
 *     change), closed with the viewer, reaped when its connection goes and after 10 minutes
 *     unseen, and at most 8 per connection;
 *   - read only: every edit verb is refused, a csv viewer's state says so.
 */

import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';

import { ClaudeTranscriptBuilder, claudeResults, paddockPng } from '@kelpi/core/transcript/fixtures';
import { IMAGE_CHANGED_MESSAGE, TRANSCRIPT_WIRE_LIMITS, WS_PROTOCOL_VERSION, type JsonObject } from '@kelpi/protocol';

import { createCsvService } from '../content/csv/service.js';
import { createImageWatchService } from '../content/image.js';
import { createContentService } from '../content/service.js';
import { createDeviceValidator, hashDeviceToken, mintDevice } from '../lifecycle/devices.js';
import type { ControlDispatcher } from '../seams.js';
import { CHAT_PANE, CHAT_SESSION, chatFixture, eventually, type ChatFixture } from '../transcripts/chat-testing.js';
import { createViewerPanes, type ViewerPanes } from '../transcripts/viewers.js';
import { createPaneAssetsRoute } from './http.js';
import { createSyncHub, type SyncHub } from './sync.js';
import { recordingTransport, type RecordedTransport } from './testing.js';

const DAEMON = { version: '0.1.0', build: '42', pid: 4242 };
const OWNER = 'owner-token';
const MINUTE = 60_000;

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

interface Phone {
    send(payload: Record<string, unknown>): Promise<JsonObject>;
    readonly transport: RecordedTransport;
    close(): void;
}

interface Harness {
    readonly f: ChatFixture;
    readonly hub: SyncHub;
    readonly viewers: ViewerPanes;
    readonly workspace: string;
    readonly outside: string;
    readonly files: Record<'markdown' | 'code' | 'csv' | 'image' | 'named' | 'unnamed' | 'env' | 'big', string>;
    readonly imageRef: string;
    readonly devices: string;
    readonly assets: Hono;
    clock: number;
    connect(token?: string): Phone;
    /** The parts of the store a viewer must never touch. */
    snapshot(): string;
}

function harness(): Harness {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'kelpi-viewers-')));
    const workspace = join(root, 'paddock-map');
    const outside = join(root, 'elsewhere');
    const write = (file: string, body: string | Buffer): string => {
        fs.mkdirSync(join(file, '..'), { recursive: true });
        fs.writeFileSync(file, body);
        return file;
    };
    const files = {
        markdown: write(join(workspace, 'docs', 'rotation.md'), '# Rotation plan\n\nThree mobs over six paddocks.\n\n![map](map.png)\n'),
        code: write(join(workspace, 'src', 'rotation.js'), 'export const days = 8;\n'),
        csv: write(join(workspace, 'data', 'paddocks.csv'), 'paddock,mob,days\nCreek,B,8\nHill,A,3\n'),
        image: write(join(workspace, 'docs', 'map.png'), paddockPng()),
        named: write(join(outside, 'notes.md'), '# Notes the agent read\n'),
        unnamed: write(join(outside, 'diary.md'), '# Never named\n'),
        env: write(join(workspace, 'docs', '.env'), 'TOKEN=synthetic-not-a-secret\n'),
        big: write(join(workspace, 'big.txt'), 'x'.repeat(TRANSCRIPT_WIRE_LIMITS.viewerBytes.text + 1))
    };
    write(join(workspace, 'docs', 'sibling.txt'), 'a text sibling, never an asset');

    const c = new ClaudeTranscriptBuilder({ seed: 'v', sessionId: CHAT_SESSION, cwd: workspace });
    c.prompt('Write up the rotation plan');
    const calls = c.reply([
        { type: 'tool_use', name: 'Read', input: { file_path: files.named } },
        { type: 'tool_use', name: 'Read', input: { file_path: files.image } },
        { type: 'tool_use', name: 'Write', input: { file_path: files.markdown, content: '# Rotation plan\n' } },
        { type: 'tool_use', name: 'Read', input: { file_path: files.env } },
        { type: 'tool_use', name: 'Read', input: { file_path: files.big } }
    ]);
    const png = paddockPng();
    c.results([
        { toolId: calls.toolIds[0] as string, content: '# Notes', toolUseResult: claudeResults.readText(files.named, 1, 1, 1) },
        { toolId: calls.toolIds[1] as string, content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } }], toolUseResult: claudeResults.readImage(png) },
        { toolId: calls.toolIds[2] as string, content: 'File created', toolUseResult: claudeResults.writeCreate(files.markdown, '# Rotation plan\n') },
        { toolId: calls.toolIds[3] as string, content: 'TOKEN=…', toolUseResult: claudeResults.readText(files.env, 1, 1, 1) },
        { toolId: calls.toolIds[4] as string, content: 'xxx', toolUseResult: claudeResults.readText(files.big, 1, 1, 1) }
    ]);
    c.reply([{ type: 'text', text: 'The plan is in docs/rotation.md.' }]);

    let clock = 1_765_000_000_000;
    const viewers = createViewerPanes({
        rules: () => ({ home: root, agentConfigDirs: [], kelpiDirs: [] }),
        imageCacheDir: join(root, 'data', 'transcript-images'),
        now: () => h.clock,
        reapEveryMs: 0
    });
    const f = chatFixture({ lines: c.lines, service: { viewers, kelpiDirs: [] } });
    f.store.dispatch({ type: 'pane-directory-changed', paneID: CHAT_PANE, directory: workspace, now: clock });
    const csv = createCsvService({ store: f.store, viewers });
    const content = createContentService({ store: f.store, viewers, csv, watch: false });
    const dir = fs.mkdtempSync(join(tmpdir(), 'kelpi-viewers-devices-'));
    const devices = join(dir, 'devices.json');
    const validateDevice = createDeviceValidator(devices);
    const dispatcher: ControlDispatcher = (_message, reply) => {
        reply?.send({ ok: true });
        reply?.close();
    };
    const hub = createSyncHub({
        store: f.store,
        dispatcher,
        daemon: DAEMON,
        transcripts: f.service,
        content,
        csv,
        viewers,
        validateToken: (token) => token === OWNER || validateDevice(token)
    });
    const assets = new Hono();
    createPaneAssetsRoute((paneID, relativePath) => content.assetPath(paneID, relativePath))(assets);
    cleanups.push(() => {
        hub.close();
        viewers.dispose();
        content.dispose();
        void csv.dispose();
        f.dispose();
        fs.rmSync(root, { recursive: true, force: true });
        fs.rmSync(dir, { recursive: true, force: true });
    });

    let next = 0;
    const h: Harness = {
        f,
        hub,
        viewers,
        workspace,
        outside,
        files,
        imageRef: '',
        devices,
        assets,
        clock,
        connect(token = OWNER) {
            const transport = recordingTransport();
            const session = hub.createSession(transport);
            session.handleMessage(JSON.stringify({ type: 'hello', protocolVersion: WS_PROTOCOL_VERSION, token, client: { kind: 'browser', name: 'phone' } }));
            return {
                transport,
                close: () => session.close(),
                async send(payload) {
                    next += 1;
                    const id = `c${next}`;
                    session.handleMessage(JSON.stringify({ type: 'command', id, payload }));
                    await eventually(() => transport.json.some((m) => m['type'] === 'command-reply' && m['id'] === id), 3000, `reply ${id}`);
                    return transport.json.find((m) => m['type'] === 'command-reply' && m['id'] === id)?.['reply'] as JsonObject;
                }
            };
        },
        snapshot() {
            const state = f.store.getState();
            return JSON.stringify(
                state.workspaces.map((w) => ({ panes: w.panes.map((p) => p.id), parked: w.parkedPanes.map((p) => p.id), layout: w.layout, focus: w.focusedPaneID, tabs: w.tabs, active: w.activeTabID }))
            );
        }
    };
    void clock;
    return h;
}

/** The image ref of the Read of the picture, from a window. */
async function imageRefOf(phone: Phone): Promise<string> {
    const window = await phone.send({ command: 'transcript-window', pane_id: CHAT_PANE });
    const items = window['items'] as { kind: string; images?: { ref: string }[] }[];
    const ref = items.flatMap((item) => item.images ?? []).map((image) => image.ref)[0];
    if (ref === undefined) throw new Error('no picture in the window');
    return ref;
}

const fileOf = (h: Harness, path: string): Record<string, unknown> => ({ command: 'transcript-file', pane_id: CHAT_PANE, path });
const viewerID = (reply: JsonObject): string => String((reply['viewer_pane'] as JsonObject | null)?.['pane_id'] ?? '');

describe('transcript-file', () => {
    it('opens a markdown file the session wrote in a viewer pane outside every layout', async () => {
        const h = harness();
        const phone = h.connect();
        const before = h.snapshot();
        const reply = await phone.send(fileOf(h, h.files.markdown));
        expect(reply).toMatchObject({ ok: true, pane_id: CHAT_PANE, thread: 'main', name: 'rotation.md', display: 'docs/rotation.md', viewer: 'markdown', viewer_pane: { type: 'markdown', file_path: h.files.markdown } });
        const id = viewerID(reply);
        expect(h.viewers.list().map((viewer) => viewer.pane.id)).toEqual([id]);
        // The Mac's layout, panes, focus and tabs never moved.
        expect(h.snapshot()).toBe(before);
        // The existing content verbs show it, rendered by the preview pipeline.
        const subscribed = await phone.send({ command: 'content-subscribe', pane_id: id });
        expect(subscribed).toMatchObject({ ok: true, pane_id: id, state: { type: 'markdown', mode: 'view', loaded: true } });
        expect(String((subscribed['state'] as JsonObject)['html'])).toContain('Rotation plan');
        // No state delta ever went out for it.
        expect(JSON.stringify(phone.transport.json.filter((m) => m['type'] !== 'command-reply' && m['type'] !== 'content-updated'))).not.toContain(id);
        expect(h.snapshot()).toBe(before);
    });

    it('opens a file the session read outside the workspace, and refuses one it never named', async () => {
        const h = harness();
        const phone = h.connect();
        expect(await phone.send(fileOf(h, h.files.named))).toMatchObject({ ok: true, viewer: 'markdown', display: h.files.named });
        const refused = await phone.send(fileOf(h, h.files.unnamed));
        expect(refused).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(String(refused['error'])).toContain('not a file this session named');
        // Nor a path that does not exist outside the workspace: no oracle.
        expect(await phone.send(fileOf(h, join(h.outside, 'ghost.md')))).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(h.viewers.list()).toHaveLength(1);
    });

    it('finds a named file the daemon has not read yet by paging back (after a restart)', async () => {
        const h = harness();
        const phone = h.connect();
        // Nothing was read: no window, no follow. The check pages back for the name.
        expect(await phone.send(fileOf(h, h.files.named))).toMatchObject({ ok: true });
    });

    it('opens code as text, a table as a read-only csv, and says binary is binary', async () => {
        const h = harness();
        const phone = h.connect();
        const code = await phone.send(fileOf(h, h.files.code));
        expect(code).toMatchObject({ ok: true, viewer: 'text', viewer_pane: { type: 'markdown' } });
        const text = await phone.send({ command: 'content-subscribe', pane_id: viewerID(code) });
        expect(text).toMatchObject({ ok: true, state: { text: 'export const days = 8;\n', html: null } });

        const table = await phone.send(fileOf(h, h.files.csv));
        expect(table).toMatchObject({ ok: true, viewer: 'csv', viewer_pane: { type: 'csv' } });
        const grid = await phone.send({ command: 'csv-subscribe', pane_id: viewerID(table) });
        expect(grid).toMatchObject({ ok: true });
        await eventually(() => h.viewers.list().length === 2);
        const state = await phone.send({ command: 'csv-subscribe', pane_id: viewerID(table) });
        expect((state['state'] as JsonObject)['readOnly']).toMatchObject({ code: 'viewer' });

        const blob = join(h.workspace, 'blob.bin');
        fs.writeFileSync(blob, Buffer.from([0, 1, 2, 0]));
        expect(await phone.send(fileOf(h, blob))).toMatchObject({ ok: true, viewer: 'none', viewer_pane: null });
    });

    it('refuses traversal, relative paths, links out and secrets', async () => {
        const h = harness();
        const phone = h.connect();
        expect(await phone.send(fileOf(h, `${h.workspace}/docs/../docs/rotation.md`))).toMatchObject({ ok: false, code: 'bad-request' });
        expect(await phone.send(fileOf(h, 'docs/rotation.md'))).toMatchObject({ ok: false, code: 'bad-request' });
        expect(await phone.send({ command: 'transcript-file', pane_id: CHAT_PANE })).toMatchObject({ ok: false, code: 'bad-request' });
        expect(await phone.send({ command: 'transcript-file', pane_id: CHAT_PANE, path: h.files.markdown, image: '0.c0' })).toMatchObject({ ok: false, code: 'bad-request' });
        const link = join(h.workspace, 'docs', 'innocent.md');
        fs.symlinkSync(h.files.unnamed, link);
        expect(await phone.send(fileOf(h, link))).toMatchObject({ ok: false, code: 'not-allowed' });
        // The session even read the .env: a secret is a secret however it was named.
        const env = await phone.send(fileOf(h, h.files.env));
        expect(env).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(String(env['error'])).toContain('.env');
        expect(h.viewers.list()).toHaveLength(0);
    });

    it('caps the size', async () => {
        const h = harness();
        const phone = h.connect();
        expect(await phone.send(fileOf(h, h.files.big))).toMatchObject({ ok: false, code: 'too-large' });
    });

    it('opens a picture of the transcript as an image pane, and refuses a forged ref', async () => {
        const h = harness();
        const phone = h.connect();
        const ref = await imageRefOf(phone);
        const reply = await phone.send({ command: 'transcript-file', pane_id: CHAT_PANE, image: ref });
        expect(reply).toMatchObject({ ok: true, viewer: 'image', viewer_pane: { type: 'image' } });
        const copy = String((reply['viewer_pane'] as JsonObject)['file_path']);
        expect(copy).toMatch(/transcript-images\/[0-9a-f]{64}\.png$/);
        expect(fs.statSync(copy).mode & 0o777).toBe(0o600);
        const served = await h.assets.request(`/pane-assets/${viewerID(reply)}/${encodeURIComponent(copy.split('/').pop() as string)}`);
        expect(served.status).toBe(200);
        // A ref that lands on no picture, or past the file, is no file.
        expect(await phone.send({ command: 'transcript-file', pane_id: CHAT_PANE, image: '0.c0' })).toMatchObject({ ok: false, code: 'no-file' });
        expect(await phone.send({ command: 'transcript-file', pane_id: CHAT_PANE, image: '99999999.c0' })).toMatchObject({ ok: false, code: 'no-file' });
        expect(await phone.send({ command: 'transcript-file', pane_id: CHAT_PANE, image: '../x' })).toMatchObject({ ok: false, code: 'bad-request' });
    });

    it('needs the device token: the asset credential never opens a session', async () => {
        const h = harness();
        const minted = mintDevice(h.devices, 'phone');
        const device = h.connect(minted.token);
        expect(await device.send(fileOf(h, h.files.markdown))).toMatchObject({ ok: true });
        const asset = h.connect(hashDeviceToken(minted.token));
        expect(asset.transport.json[0]).toMatchObject({ type: 'rejected', code: 'unauthorized' });
    });

    it("refuses a plugin's session, the file and the viewer verbs alike", async () => {
        const h = harness();
        const signal = new AbortController().signal;
        expect(await h.hub.executeCommand({ command: 'transcript-file', pane_id: CHAT_PANE, path: h.files.markdown }, { daemonID: 'D' }, signal)).toMatchObject({ ok: false, code: 'not-allowed' });
        const phone = h.connect();
        const id = viewerID(await phone.send(fileOf(h, h.files.markdown)));
        expect(await h.hub.executeCommand({ command: 'viewer-seen', pane_id: id }, { daemonID: 'D' }, signal)).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(await h.hub.executeCommand({ command: 'content-subscribe', pane_id: id }, { daemonID: 'D' }, signal)).toMatchObject({ ok: false, error: `no pane matches '${id}'` });
        expect(h.viewers.list()).toHaveLength(1);
    });
});

describe('a viewer pane', () => {
    it('is read only', async () => {
        const h = harness();
        const phone = h.connect();
        const id = viewerID(await phone.send(fileOf(h, h.files.markdown)));
        await phone.send({ command: 'content-subscribe', pane_id: id });
        for (const payload of [
            { command: 'markdown-set-mode', pane_id: id, mode: 'edit' },
            { command: 'content-set-text', pane_id: id, text: 'overwritten' },
            { command: 'markdown-save', pane_id: id },
            { command: 'content-set-font-size', pane_id: id, size: 20 }
        ]) {
            expect(await phone.send(payload), payload.command).toMatchObject({ ok: false, error: 'a viewer pane is read only' });
        }
        expect(fs.readFileSync(h.files.markdown, 'utf8')).toContain('Three mobs');
        const table = viewerID(await phone.send(fileOf(h, h.files.csv)));
        await phone.send({ command: 'csv-subscribe', pane_id: table });
        for (const payload of [
            { command: 'csv-edit', pane_id: table, generation: 'g', ops: [] },
            { command: 'csv-discard', pane_id: table }
        ]) {
            expect(String((await phone.send(payload))['error']), payload.command).toContain('read only');
        }
        // The header row is how the phone reads the table: the viewer's alone, the file and the
        // store untouched.
        const before = h.snapshot();
        const header = await phone.send({ command: 'csv-set-header-row', pane_id: table, on: false });
        expect(header).toMatchObject({ ok: true, state: { headerRow: false } });
        expect(h.snapshot()).toBe(before);
        expect(fs.readFileSync(h.files.csv, 'utf8')).toBe('paddock,mob,days\nCreek,B,8\nHill,A,3\n');
    });

    it("is its owner's alone: another connection cannot see, touch or close it", async () => {
        const h = harness();
        const phone = h.connect();
        const desk = h.connect();
        const id = viewerID(await phone.send(fileOf(h, h.files.markdown)));
        expect(await desk.send({ command: 'content-subscribe', pane_id: id })).toMatchObject({ ok: false, error: `no pane matches '${id}'` });
        expect(await desk.send({ command: 'viewer-seen', pane_id: id })).toMatchObject({ ok: false, code: 'closed' });
        expect(await desk.send({ command: 'viewer-close', pane_id: id })).toMatchObject({ ok: true, closed: false });
        expect(h.viewers.list()).toHaveLength(1);
    });

    it('closes with the viewer, and its content goes with it', async () => {
        const h = harness();
        const phone = h.connect();
        const id = viewerID(await phone.send(fileOf(h, h.files.markdown)));
        await phone.send({ command: 'content-subscribe', pane_id: id });
        expect(await phone.send({ command: 'viewer-close', pane_id: id })).toEqual({ ok: true, pane_id: id, closed: true });
        expect(h.viewers.list()).toHaveLength(0);
        expect(await phone.send({ command: 'content-subscribe', pane_id: id })).toMatchObject({ ok: false, error: `no pane matches '${id}'` });
        expect(await phone.send({ command: 'viewer-close', pane_id: id })).toEqual({ ok: true, pane_id: id, closed: false });
    });

    it('is reaped when its connection goes', async () => {
        const h = harness();
        const phone = h.connect();
        const other = h.connect();
        await phone.send(fileOf(h, h.files.markdown));
        await phone.send(fileOf(h, h.files.code));
        await other.send(fileOf(h, h.files.csv));
        expect(h.viewers.list()).toHaveLength(3);
        phone.close();
        expect(h.viewers.list().map((viewer) => viewer.viewer)).toEqual(['csv']);
    });

    it('is reaped after 10 minutes unseen, and kept while it is seen', async () => {
        const h = harness();
        const phone = h.connect();
        const seen = viewerID(await phone.send(fileOf(h, h.files.markdown)));
        const left = viewerID(await phone.send(fileOf(h, h.files.code)));
        h.clock += 9 * MINUTE;
        expect(await phone.send({ command: 'viewer-seen', pane_id: seen })).toEqual({ ok: true, pane_id: seen });
        h.clock += 2 * MINUTE;
        expect(h.viewers.reap()).toBe(1);
        expect(h.viewers.list().map((viewer) => viewer.pane.id)).toEqual([seen]);
        expect(await phone.send({ command: 'viewer-seen', pane_id: left })).toMatchObject({ ok: false, code: 'closed' });
        // A content verb on it counts as seen too.
        h.clock += 9 * MINUTE;
        await phone.send({ command: 'content-subscribe', pane_id: seen });
        h.clock += 9 * MINUTE;
        expect(h.viewers.reap()).toBe(0);
        h.clock += 2 * MINUTE;
        expect(h.viewers.reap()).toBe(1);
        expect(h.viewers.list()).toHaveLength(0);
    });

    it('is one of at most 8 per connection: a ninth closes the oldest', async () => {
        const h = harness();
        const phone = h.connect();
        const ids: string[] = [];
        for (let n = 0; n < TRANSCRIPT_WIRE_LIMITS.viewersPerConnection + 1; n += 1) {
            h.clock += 1;
            ids.push(viewerID(await phone.send(fileOf(h, h.files.markdown))));
        }
        expect(h.viewers.list().map((viewer) => viewer.pane.id)).toEqual(ids.slice(1));
    });

    it('serves through the asset route only its own picture, or a markdown sibling picture that is no secret', async () => {
        const h = harness();
        const phone = h.connect();
        const doc = viewerID(await phone.send(fileOf(h, h.files.markdown)));
        expect((await h.assets.request(`/pane-assets/${doc}/map.png`)).status).toBe(200);
        // Never the document itself, a text sibling, a secret, or out of its folder.
        for (const relative of ['rotation.md', 'sibling.txt', '.env', '../src/rotation.js', `..%2Fsrc%2Frotation.js`]) {
            expect((await h.assets.request(`/pane-assets/${doc}/${relative}`)).status, relative).toBe(404);
        }
        const picture = viewerID(await phone.send(fileOf(h, h.files.image)));
        expect((await h.assets.request(`/pane-assets/${picture}/map.png`)).status).toBe(200);
        expect((await h.assets.request(`/pane-assets/${picture}/rotation.md`)).status).toBe(404);
        const code = viewerID(await phone.send(fileOf(h, h.files.code)));
        expect((await h.assets.request(`/pane-assets/${code}/rotation.js`)).status).toBe(404);
        // Closed, nothing is served.
        await phone.send({ command: 'viewer-close', pane_id: picture });
        expect((await h.assets.request(`/pane-assets/${picture}/map.png`)).status).toBe(404);
    });

    it('follows its picture: a change is told to its own connection alone, re-checked, and a replaced or oversized file is told once and not served', async () => {
        const h = harness();
        const phone = h.connect();
        const desk = h.connect();
        // The watch is fired by hand; the checks are the real ones, on the real file.
        const live = new Map<string, () => void>();
        const images = createImageWatchService({
            store: h.f.store,
            broadcast: () => {
                throw new Error('a viewer pane is never broadcast');
            },
            viewers: h.viewers,
            sendTo: (client, event) => {
                h.hub.sendToClient(client, event as unknown as JsonObject);
            },
            watch: (file, listener) => {
                live.set(file, () => listener('change', null));
                return { close: () => void live.delete(file), on: () => undefined };
            },
            debounceMs: 1
        });
        cleanups.push(() => images.dispose());
        const changes = (client: Phone): Record<string, unknown>[] => client.transport.json.filter((m) => m['type'] === IMAGE_CHANGED_MESSAGE);

        const id = viewerID(await phone.send(fileOf(h, h.files.image)));
        expect([...images.watched()]).toEqual([[id, h.files.image]]);
        // A transcript picture's copy never changes, so it is not watched.
        const copy = viewerID(await phone.send({ command: 'transcript-file', pane_id: CHAT_PANE, image: await imageRefOf(phone) }));
        expect(copy).not.toBe('');
        expect([...images.watched().keys()]).toEqual([id]);

        // Rewritten in place: the same file, told to the phone that opened it and nobody else.
        fs.writeFileSync(h.files.image, paddockPng());
        live.get(h.files.image)?.();
        await eventually(() => changes(phone).length === 1, 3000, 'the image-changed');
        expect(changes(phone)[0]).toMatchObject({ type: IMAGE_CHANGED_MESSAGE, paneID: id });
        expect(changes(desk)).toEqual([]);
        expect((await h.assets.request(`/pane-assets/${id}/map.png`)).status).toBe(200);

        // Grown past the image cap in place: told once more, then not served and not watched.
        fs.truncateSync(h.files.image, TRANSCRIPT_WIRE_LIMITS.viewerBytes.image + 1);
        live.get(h.files.image)?.();
        await eventually(() => changes(phone).length === 2, 3000, 'the last image-changed');
        await eventually(() => images.watched().size === 0, 3000, 'the watch to stop');
        expect((await h.assets.request(`/pane-assets/${id}/map.png`)).status).toBe(404);
        expect(changes(desk)).toEqual([]);

        // Replaced (a new file renamed over it): the same, for a second viewer of the new file.
        fs.writeFileSync(h.files.image, paddockPng());
        const again = viewerID(await phone.send(fileOf(h, h.files.image)));
        expect([...images.watched().keys()]).toEqual([again]);
        const next = `${h.files.image}.new`;
        fs.writeFileSync(next, paddockPng());
        fs.renameSync(next, h.files.image);
        live.get(h.files.image)?.();
        await eventually(() => changes(phone).length === 3, 3000, 'the image-changed for the replace');
        expect(changes(phone)[2]).toMatchObject({ paneID: again });
        await eventually(() => images.watched().size === 0, 3000, 'the watch to stop');
        expect((await h.assets.request(`/pane-assets/${again}/map.png`)).status).toBe(404);

        // Its connection gone, nothing of it is left to watch.
        phone.close();
        expect(h.viewers.imageViewers()).toEqual([]);
    });

    it('stops reading a file that was replaced after it was checked', async () => {
        const h = harness();
        const phone = h.connect();
        const id = viewerID(await phone.send(fileOf(h, h.files.markdown)));
        fs.rmSync(h.files.markdown);
        fs.symlinkSync(h.files.unnamed, h.files.markdown);
        const reply = await phone.send({ command: 'content-subscribe', pane_id: id });
        const state = reply['state'] as JsonObject;
        expect(state['loaded']).toBe(false);
        expect(String(state['html'])).not.toContain('Never named');
    });
});
