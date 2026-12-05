/**
 * `open` from a paired device (socket-handlers.md §8.1.1): the phone's "Open on the Mac" puts on
 * the Mac only what its file viewer could open (`transcript-file`, §15.9), end to end through the
 * sync hub over the real transcript service and a synthetic transcript whose session read, wrote
 * and named real (synthetic) files. The dispatcher records what reaches the `open` handler.
 *
 *   - a paired device: refused outside the roots, for a secret (as named and through a link), for
 *     traversal, a file gone or not a file; allowed for a file the session named (in its own
 *     thread or a subagent's), one in the workspace, a relative path the caller's pane resolves,
 *     a file too large for the phone, and the image viewer's copy of a transcript's picture;
 *   - the owner's sessions (the Mac's windows), the control socket's callers and a plugin's
 *     session: dispatched exactly as sent, as before.
 */

import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ClaudeTranscriptBuilder, claudeResults, paddockPng } from '@kelpi/core/transcript/fixtures';
import { TRANSCRIPT_WIRE_LIMITS, WS_PROTOCOL_VERSION, type JsonObject, type WireMessage } from '@kelpi/protocol';

import { createDeviceValidator, mintDevice } from '../lifecycle/devices.js';
import type { ControlDispatcher } from '../seams.js';
import { CHAT_PANE, CHAT_SESSION, CHAT_WORKSPACE, chatFixture, eventually, type ChatFixture } from '../transcripts/chat-testing.js';
import { createViewerPanes, type ViewerPanes } from '../transcripts/viewers.js';
import { createSyncHub, type SyncHub } from './sync.js';
import { recordingTransport, type RecordedTransport } from './testing.js';

const DAEMON = { version: '0.1.0', build: '42', pid: 4242 };
const OWNER = 'owner-token';
const SUBAGENT = 'a1b2c3d4';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

interface Client {
    send(payload: Record<string, unknown>): Promise<JsonObject>;
    readonly transport: RecordedTransport;
}

interface Harness {
    readonly f: ChatFixture;
    readonly hub: SyncHub;
    readonly viewers: ViewerPanes;
    readonly root: string;
    readonly workspace: string;
    readonly outside: string;
    readonly data: string;
    readonly files: Record<'markdown' | 'named' | 'unnamed' | 'env' | 'big' | 'subNamed' | 'key', string>;
    /** Every message that reached the `open` handler, in order. */
    readonly opened: WireMessage[];
    /** A paired device's session (a phone). */
    phone(): Client;
    /** The owner's session (a window on the Mac). */
    owner(): Client;
}

function harness(options: { readonly transcripts?: boolean } = {}): Harness {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'kelpi-paired-open-')));
    const workspace = join(root, 'paddock-map');
    const outside = join(root, 'elsewhere');
    const data = join(root, 'data');
    const write = (file: string, body: string | Buffer): string => {
        fs.mkdirSync(dirname(file), { recursive: true });
        fs.writeFileSync(file, body);
        return file;
    };
    const files = {
        markdown: write(join(workspace, 'docs', 'rotation.md'), '# Rotation plan\n'),
        named: write(join(outside, 'notes.md'), '# Notes the agent read\n'),
        unnamed: write(join(outside, 'diary.md'), '# Never named\n'),
        env: write(join(workspace, '.env'), 'TOKEN=synthetic-not-a-secret\n'),
        big: write(join(outside, 'big.txt'), 'x'.repeat(TRANSCRIPT_WIRE_LIMITS.viewerBytes.text + 1)),
        subNamed: write(join(outside, 'subagent-notes.md'), '# Notes a subagent read\n'),
        key: write(join(outside, 'keys', '.ssh', 'id_ed25519'), 'synthetic, not a key\n')
    };
    write(join(data, 'devices.json'), '[]\n');

    const c = new ClaudeTranscriptBuilder({ seed: 'o', sessionId: CHAT_SESSION, cwd: workspace });
    c.prompt('Write up the rotation plan');
    const calls = c.reply([
        { type: 'tool_use', name: 'Read', input: { file_path: files.named } },
        { type: 'tool_use', name: 'Read', input: { file_path: files.env } },
        { type: 'tool_use', name: 'Read', input: { file_path: files.big } },
        { type: 'tool_use', name: 'Read', input: { file_path: files.key } },
        { type: 'tool_use', name: 'Read', input: { file_path: join(outside, 'gone.md') } },
        { type: 'tool_use', name: 'Read', input: { file_path: join(root, 'picture.png') } }
    ]);
    const png = paddockPng();
    c.results([
        { toolId: calls.toolIds[0] as string, content: '# Notes', toolUseResult: claudeResults.readText(files.named, 1, 1, 1) },
        { toolId: calls.toolIds[1] as string, content: 'TOKEN=…', toolUseResult: claudeResults.readText(files.env, 1, 1, 1) },
        { toolId: calls.toolIds[2] as string, content: 'xxx', toolUseResult: claudeResults.readText(files.big, 1, 1, 1) },
        { toolId: calls.toolIds[3] as string, content: 'synthetic', toolUseResult: claudeResults.readText(files.key, 1, 1, 1) },
        { toolId: calls.toolIds[4] as string, content: '# Gone', toolUseResult: claudeResults.readText(join(outside, 'gone.md'), 1, 1, 1) },
        { toolId: calls.toolIds[5] as string, content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } }], toolUseResult: claudeResults.readImage(png) }
    ]);
    c.reply([{ type: 'text', text: 'The plan is in docs/rotation.md.' }]);

    const viewers = createViewerPanes({
        rules: () => ({ home: root, agentConfigDirs: [], kelpiDirs: [data] }),
        imageCacheDir: join(data, 'transcript-images'),
        reapEveryMs: 0
    });
    // Kelpi's own data folder is a secret, as boot composes it: the picture cache lives in it.
    const f = chatFixture({ lines: c.lines, service: { viewers, kelpiDirs: [data] } });
    f.store.dispatch({ type: 'pane-directory-changed', paneID: CHAT_PANE, directory: workspace, now: 1_765_000_000_000 });

    // A subagent of the session that named a file the main thread never did.
    const sub = new ClaudeTranscriptBuilder({ seed: 's', sessionId: CHAT_SESSION, agentId: SUBAGENT });
    sub.prompt('Read the subagent notes');
    const subCalls = sub.reply([{ type: 'tool_use', name: 'Read', input: { file_path: files.subNamed } }]);
    sub.results([{ toolId: subCalls.toolIds[0] as string, content: '# Notes', toolUseResult: claudeResults.readText(files.subNamed, 1, 1, 1) }]);
    const subagents = join(dirname(f.path), CHAT_SESSION, 'subagents');
    fs.mkdirSync(subagents, { recursive: true });
    fs.writeFileSync(join(subagents, `agent-${SUBAGENT}.jsonl`), `${sub.lines.join('\n')}\n`);

    const devicesDir = fs.mkdtempSync(join(tmpdir(), 'kelpi-paired-open-devices-'));
    const devices = join(devicesDir, 'devices.json');
    const validateDevice = createDeviceValidator(devices);
    const opened: WireMessage[] = [];
    const dispatcher: ControlDispatcher = (message, reply) => {
        if (message.command === 'open') opened.push(message);
        reply?.send({ ok: true });
        reply?.close();
    };
    const hub = createSyncHub({
        store: f.store,
        dispatcher,
        daemon: DAEMON,
        ...(options.transcripts === false ? {} : { transcripts: f.service }),
        viewers,
        validateToken: (token) => token === OWNER || validateDevice(token)
    });
    cleanups.push(() => {
        hub.close();
        viewers.dispose();
        f.dispose();
        fs.rmSync(root, { recursive: true, force: true });
        fs.rmSync(devicesDir, { recursive: true, force: true });
    });

    let next = 0;
    const connect = (token: string): Client => {
        const transport = recordingTransport();
        const session = hub.createSession(transport);
        session.handleMessage(JSON.stringify({ type: 'hello', protocolVersion: WS_PROTOCOL_VERSION, token, client: { kind: 'browser', name: 'kelpi-web' } }));
        return {
            transport,
            async send(payload) {
                next += 1;
                const id = `c${next}`;
                session.handleMessage(JSON.stringify({ type: 'command', id, payload }));
                await eventually(() => transport.json.some((m) => m['type'] === 'command-reply' && m['id'] === id), 3000, `reply ${id}`);
                return transport.json.find((m) => m['type'] === 'command-reply' && m['id'] === id)?.['reply'] as JsonObject;
            }
        };
    };
    let devicesMinted = 0;
    return {
        f,
        hub,
        viewers,
        root,
        workspace,
        outside,
        data,
        files,
        opened,
        phone() {
            devicesMinted += 1;
            const minted = mintDevice(devices, `phone ${String(devicesMinted)}`);
            return connect(minted.token);
        },
        owner: () => connect(OWNER)
    };
}

/** "Open on the Mac": the `open` verb beside the agent pane, in the background. */
const openOf = (path: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ command: 'open', path, pane_id: CHAT_PANE, focus: false, ...extra });

describe('open from a paired device', () => {
    it('opens a file the session named outside the workspace, beside the agent, as checked', async () => {
        const h = harness();
        const phone = h.phone();
        expect(await phone.send(openOf(h.files.named))).toEqual({ ok: true });
        expect(h.opened).toEqual([expect.objectContaining({ command: 'open', path: h.files.named, pane_id: CHAT_PANE, focus: false, reuse: false })]);
    });

    it('opens a file inside the workspace the session never named', async () => {
        const h = harness();
        const phone = h.phone();
        const plan = join(h.workspace, 'PLAN.md');
        fs.writeFileSync(plan, '# Not named by anyone\n');
        expect(await phone.send(openOf(plan))).toEqual({ ok: true });
        expect(h.opened.map((message) => (message as { path: string }).path)).toEqual([plan]);
    });

    it("judges a relative path where the handler opens it: joined onto the caller pane's folder", async () => {
        const h = harness();
        const phone = h.phone();
        expect(await phone.send(openOf('docs/rotation.md'))).toEqual({ ok: true });
        // Climbing out of the workspace lands outside its roots, on a file nobody named.
        const out = await phone.send(openOf('../elsewhere/diary.md'));
        expect(out).toMatchObject({ ok: false, code: 'not-allowed', error: 'diary.md is not a file this session named or one in its workspace.' });
        expect(h.opened.map((message) => (message as { path: string }).path)).toEqual([h.files.markdown]);
    });

    it("judges a markdown pane's picture link by the pane's own folder", async () => {
        const h = harness();
        const phone = h.phone();
        const picture = join(h.workspace, 'docs', 'map.png');
        fs.writeFileSync(picture, paddockPng());
        // A markdown pane on the Mac, beside the agent (its folder is its file's).
        const docPane = 'EEEEEEEE-0000-4000-8000-0000000000C1';
        h.f.store.dispatch({ type: 'open-markdown-pane', workspaceID: CHAT_WORKSPACE, paneID: docPane, filePath: h.files.markdown, now: 1_765_000_000_000, sourcePaneID: CHAT_PANE, focus: false });
        // The phone shows it, and a tap on `![](map.png)` opens the picture beside it.
        expect(await phone.send({ command: 'open', path: 'map.png', pane_id: docPane, focus: true })).toEqual({ ok: true });
        // A link that climbs out to a file nobody named is refused.
        expect(await phone.send({ command: 'open', path: '../../elsewhere/diary.md', pane_id: docPane })).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(h.opened).toEqual([expect.objectContaining({ path: picture, pane_id: docPane, focus: true })]);
    });

    it('refuses a file outside the roots that the session never named, before asking the disk', async () => {
        const h = harness();
        const phone = h.phone();
        const refused = await phone.send(openOf(h.files.unnamed));
        expect(refused).toEqual({ ok: false, code: 'not-allowed', error: 'diary.md is not a file this session named or one in its workspace.' });
        // A path that does not exist says the same: the verb is no oracle for the disk.
        expect(await phone.send(openOf(join(h.outside, 'ghost.md')))).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(await phone.send(openOf('/etc/hosts'))).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(h.opened).toEqual([]);
    });

    it('refuses a secret as named, even one the session read inside the workspace', async () => {
        const h = harness();
        const phone = h.phone();
        expect(await phone.send(openOf(h.files.env))).toEqual({ ok: false, code: 'not-allowed', error: 'Kelpi does not open .env from a paired device: files with that name hold secrets.' });
        expect(await phone.send(openOf(h.files.key))).toEqual({
            ok: false,
            code: 'not-allowed',
            error: 'Kelpi does not open id_ed25519 from a paired device: it is inside a .ssh folder.'
        });
        // Kelpi's own folders too, whatever is in them.
        expect(await phone.send(openOf(join(h.data, 'devices.json')))).toMatchObject({ ok: false, code: 'not-allowed', error: expect.stringContaining("one of Kelpi's own files") });
        expect(h.opened).toEqual([]);
    });

    it('refuses a secret reached through a link in the workspace', async () => {
        const h = harness();
        const phone = h.phone();
        const toKey = join(h.workspace, 'docs', 'deploy-notes.md');
        fs.symlinkSync(h.files.key, toKey);
        expect(await phone.send(openOf(toKey))).toEqual({ ok: false, code: 'not-allowed', error: 'Kelpi does not open deploy-notes.md from a paired device: it is inside a .ssh folder.' });
        const toEnv = join(h.workspace, 'docs', 'settings.txt');
        fs.symlinkSync(h.files.env, toEnv);
        expect(await phone.send(openOf(toEnv))).toMatchObject({ ok: false, code: 'not-allowed', error: expect.stringContaining('files with that name hold secrets') });
        // A link out of the workspace to a file nobody named is not the workspace's either.
        const toDiary = join(h.workspace, 'docs', 'innocent.md');
        fs.symlinkSync(h.files.unnamed, toDiary);
        expect(await phone.send(openOf(toDiary))).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(h.opened).toEqual([]);
    });

    it('opens the real path a link resolves to, so the Mac shows the file that was checked', async () => {
        const h = harness();
        const phone = h.phone();
        const link = join(h.workspace, 'docs', 'plan-link.md');
        fs.symlinkSync(h.files.markdown, link);
        expect(await phone.send(openOf(link))).toEqual({ ok: true });
        expect(h.opened.map((message) => (message as { path: string }).path)).toEqual([h.files.markdown]);
    });

    it('refuses traversal and paths that are not plain', async () => {
        const h = harness();
        const phone = h.phone();
        const plain = 'open: path must be a plain absolute path, with no . or .. in it';
        for (const path of [`${h.workspace}/docs/../docs/rotation.md`, `${h.workspace}/../elsewhere/notes.md`, `${h.workspace}/./docs/rotation.md`, `${h.workspace}//docs/rotation.md`, '~/notes.md']) {
            expect(await phone.send(openOf(path)), path).toEqual({ ok: false, code: 'bad-request', error: plain });
        }
        expect(h.opened).toEqual([]);
    });

    it('says a named file that is gone, or a folder, is no file', async () => {
        const h = harness();
        const phone = h.phone();
        expect(await phone.send(openOf(join(h.outside, 'gone.md')))).toEqual({ ok: false, code: 'no-file', error: 'gone.md is not there any more.' });
        expect(await phone.send(openOf(join(h.workspace, 'docs')))).toEqual({ ok: false, code: 'no-file', error: 'docs is not a regular file.' });
        expect(h.opened).toEqual([]);
    });

    it("opens what the viewer could open: a file too large for the phone, a subagent's file, a picture's copy", async () => {
        const h = harness();
        const phone = h.phone();
        // Too large to show on a phone: the viewer says "Open it on the Mac", and the Mac can.
        expect(await phone.send({ command: 'transcript-file', pane_id: CHAT_PANE, path: h.files.big })).toMatchObject({ ok: false, code: 'too-large' });
        expect(await phone.send(openOf(h.files.big))).toEqual({ ok: true });

        // Named only in a subagent's thread: the viewer opened it with that thread, and so does open.
        expect(await phone.send({ command: 'transcript-file', pane_id: CHAT_PANE, thread: SUBAGENT, path: h.files.subNamed })).toMatchObject({ ok: true });
        expect(await phone.send(openOf(h.files.subNamed))).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(await phone.send(openOf(h.files.subNamed, { thread: SUBAGENT }))).toEqual({ ok: true });
        expect(await phone.send(openOf(h.files.subNamed, { thread: '../x' }))).toEqual({ ok: false, code: 'bad-request', error: "open: thread must be 'main' or a subagent id" });

        // The image viewer's "Image pane" shows a copy in Kelpi's data folder; open takes that copy.
        const window = await phone.send({ command: 'transcript-window', pane_id: CHAT_PANE });
        const items = window['items'] as { images?: { ref: string }[] }[];
        const ref = items.flatMap((item) => item.images ?? []).map((image) => image.ref)[0] as string;
        const picture = await phone.send({ command: 'transcript-file', pane_id: CHAT_PANE, image: ref });
        const copy = String(picture['path']);
        expect(copy.startsWith(join(h.data, 'transcript-images'))).toBe(true);
        expect(await phone.send(openOf(copy))).toEqual({ ok: true });
        // Only the copies themselves: a link planted in the cache, or another file there, is not one.
        const planted = join(h.data, 'transcript-images', `${'0'.repeat(64)}.png`);
        fs.symlinkSync(h.files.key, planted);
        expect(await phone.send(openOf(planted))).toMatchObject({ ok: false, code: 'not-allowed' });
        fs.writeFileSync(join(h.data, 'transcript-images', 'notes.txt'), 'not a picture');
        expect(await phone.send(openOf(join(h.data, 'transcript-images', 'notes.txt')))).toMatchObject({ ok: false, code: 'not-allowed' });

        expect(h.opened.map((message) => (message as { path: string }).path)).toEqual([h.files.big, h.files.subNamed, copy]);
    });

    it('judges a pane with no agent by its workspace alone, and an open with no pane by the focused one', async () => {
        const h = harness();
        const phone = h.phone();
        h.f.store.dispatch({ type: 'pane-agent-event', paneID: CHAT_PANE, event: { type: 'sessionEnded', sessionID: CHAT_SESSION }, now: 1_765_000_000_000 });
        // The session is over: what it named no longer counts, the workspace still does.
        expect(await phone.send(openOf(h.files.named))).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(await phone.send(openOf(h.files.markdown))).toEqual({ ok: true });
        // No pane named: the open lands in the active workspace, judged by its focused pane.
        expect(await phone.send({ command: 'open', path: h.files.markdown })).toEqual({ ok: true });
        expect(await phone.send({ command: 'open', path: h.files.unnamed })).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(h.opened.map((message) => (message as { path: string }).path)).toEqual([h.files.markdown, h.files.markdown]);
    });

    it('is refused when the daemon has no transcript service to judge it by', async () => {
        const h = harness({ transcripts: false });
        const phone = h.phone();
        expect(await phone.send(openOf(h.files.markdown))).toEqual({ ok: false, code: 'failed', error: 'opening files on this host is not available to a paired device' });
        expect(h.opened).toEqual([]);
    });
});

describe('open from the owner and from plugins, unchanged', () => {
    it("the owner's window opens any path exactly as sent, as before", async () => {
        const h = harness();
        const mac = h.owner();
        const sent = [h.files.unnamed, h.files.env, h.files.key, `${h.workspace}/../elsewhere/diary.md`, 'docs/rotation.md', '~/notes.md', join(h.data, 'devices.json')];
        for (const path of sent) expect(await mac.send(openOf(path, { focus: true }))).toEqual({ ok: true });
        expect(h.opened.map((message) => (message as { path: string }).path)).toEqual(sent);
        expect(h.opened.every((message) => (message as { focus?: boolean }).focus === true)).toBe(true);
    });

    it("the owner's window is not judged even with no transcript service", async () => {
        const h = harness({ transcripts: false });
        expect(await h.owner().send(openOf(h.files.unnamed))).toEqual({ ok: true });
        expect(h.opened).toHaveLength(1);
    });

    it("a plugin's session keeps the plugin trust model: full access, dispatched as sent", async () => {
        const h = harness();
        const signal = new AbortController().signal;
        expect(await h.hub.executeCommand({ command: 'open', path: h.files.unnamed, pane_id: CHAT_PANE }, { daemonID: 'D' }, signal)).toEqual({ ok: true });
        expect(await h.hub.executeCommand({ command: 'open', path: h.files.env, pane_id: CHAT_PANE }, { daemonID: 'D' }, signal)).toEqual({ ok: true });
        expect(h.opened.map((message) => (message as { path: string }).path)).toEqual([h.files.unnamed, h.files.env]);
    });
});
