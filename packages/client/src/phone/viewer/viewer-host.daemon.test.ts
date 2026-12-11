// @vitest-environment node
/**
 * The phone's file viewer at the wire (phone Chat T6, CHAT-VIEW.md §3.4, C5): the client's own
 * adapter (`viewer-host.ts`) and content client over the client's real runtime, against a REAL
 * booted daemon serving a SYNTHETIC transcript whose session wrote a markdown file:
 *
 *   - `transcript-file` opens it in a viewer pane, and the content verbs read it rendered;
 *   - the daemon's panes, layout, focus and tabs, and the client's own mirror of them, never
 *     change: the Mac never sees the viewer pane;
 *   - `viewer-seen` keeps it, `viewer-close` ends it, and its content goes with it;
 *   - a file the session never named outside the workspace is refused;
 *   - "Open on the Mac" is the `open` verb, which DOES put a pane on the Mac, beside the agent;
 *   - from a PAIRED device it opens what the viewer could, and is refused, with the viewer's
 *     codes and nothing opened, for a file the session never named outside the workspace or a
 *     secret (socket-handlers.md §8.1.1).
 *
 * No real transcript or file is read: every record and file here is invented.
 */

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { ClaudeTranscriptBuilder, claudeResults, paddockPng } from '@kelpi/core/transcript/fixtures';
import { createDaemon, type Daemon } from '@kelpi/daemon';
import { mintDevice, readToken } from '@kelpi/daemon/lifecycle';
import { CONTROL_SECRET_FILE, IMAGE_CHANGED_MESSAGE, controlAuthLine } from '@kelpi/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { createContentClient } from '../../content/client';
import type { ContentPaneState } from '../../content/types';
import { createKelpiRuntime, createKelpiStore, type KelpiRuntime } from '../../state';
import { ViewerError, viewerHostFor } from './viewer-host';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.();
});

const SESSION = '5c2d1e0f-4a3b-4c5d-8e9f-0a1b2c3d4e5f';

async function hook(daemon: Daemon, line: Record<string, unknown>): Promise<void> {
    const route = daemon.ctx.controlTransport?.().paneRoute ?? '';
    const port = Number(route.split(':').pop());
    await new Promise<void>((resolve, reject) => {
        // The pane route asks for the control secret first (wire-protocol.md §1.3).
        const auth = controlAuthLine(fs.readFileSync(path.join(daemon.paths.dir, CONTROL_SECRET_FILE), 'utf8').trim());
        const socket = net.createConnection({ host: '127.0.0.1', port }, () => socket.end(`${auth}${JSON.stringify(line)}\n`));
        socket.on('close', () => resolve());
        socket.on('error', reject);
    });
}

async function until(check: () => boolean, label: string, timeoutMs = 8000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
        if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

describe("the phone's file viewer against a booted daemon", () => {
    it('opens a file the session wrote in a viewer pane the Mac never sees, reads it, keeps it, closes it', async () => {
        const root = fs.mkdtempSync(path.join('/tmp', 'kelpi-viewer-e2e-'));
        cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
        const home = path.join(root, 'home');
        const work = path.join(root, 'paddock-map');
        fs.mkdirSync(path.join(work, 'docs'), { recursive: true });
        fs.mkdirSync(home, { recursive: true });
        const doc = path.join(fs.realpathSync(work), 'docs', 'rotation.md');
        fs.writeFileSync(doc, '# Rotation plan\n\nThree mobs over six paddocks.\n');
        const diary = path.join(root, 'diary.md');
        fs.writeFileSync(diary, '# Never named\n');

        const daemon = createDaemon({
            env: { KELPID_DEVICES_PATH: path.join(root, 'devices.json') },
            home,
            runDir: path.join(root, 'run'),
            controlSocketPath: path.join(root, 'kelpi.sock'),
            dbPath: path.join(root, 'kelpi.db'),
            configPath: path.join(root, 'config'),
            httpPort: 0,
            settleMs: 0,
            spawn: { cols: 80, rows: 24, shell: '/bin/sh' },
            bootDeferWindowMs: 0
        });
        cleanups.push(() => daemon.stop());
        await daemon.start();
        await daemon.restored;
        const paneID = daemon.store.getState().workspaces[0]?.panes[0]?.id ?? '';
        expect(paneID).not.toBe('');

        const c = new ClaudeTranscriptBuilder({ seed: 't6', sessionId: SESSION, cwd: work });
        c.prompt('Write up the rotation plan');
        const write = c.reply([{ type: 'tool_use', name: 'Write', input: { file_path: doc, content: '# Rotation plan\n' } }]);
        c.results([{ toolId: write.toolIds[0] as string, content: 'File created', toolUseResult: claudeResults.writeCreate(doc, '# Rotation plan\n') }]);
        c.reply([{ type: 'text', text: 'The plan is in docs/rotation.md.' }]);
        const transcript = path.join(home, '.claude', 'projects', '-work', `${SESSION}.jsonl`);
        fs.mkdirSync(path.dirname(transcript), { recursive: true });
        fs.writeFileSync(transcript, `${c.lines.join('\n')}\n`);
        await hook(daemon, { command: 'session-start', pane_id: paneID, session_id: SESSION, transcript_path: transcript, agent: 'claude' });
        await until(() => daemon.store.getState().workspaces[0]?.panes[0]?.agentTranscriptPath !== null, 'the transcript is on the pane');

        const token = readToken(daemon.paths) ?? '';
        const runtime: KelpiRuntime = createKelpiRuntime({
            url: `ws://127.0.0.1:${String(daemon.ws?.port ?? 0)}/ws`,
            token,
            client: { kind: 'browser', name: 'viewer e2e' },
            store: createKelpiStore(),
            notifications: null,
            shellWindowID: null,
            tokenStorage: null,
            heartbeatIntervalMs: 0
        });
        cleanups.push(() => runtime.dispose());
        runtime.connect();
        await until(() => runtime.connection.isConnected, 'the runtime connected');

        const macState = (): string =>
            JSON.stringify(daemon.store.getState().workspaces.map((w) => ({ panes: w.panes.map((p) => p.id), parked: w.parkedPanes.map((p) => p.id), layout: w.layout, focus: w.focusedPaneID, tabs: w.tabs })));
        const mirror = (): string[] => runtime.store.getState().daemon.state.workspaces.flatMap((w) => [...w.panes, ...w.parkedPanes].map((p) => p.id));
        const before = macState();
        const mirrorBefore = mirror();

        const host = viewerHostFor(runtime);
        const opened = await host.open({ paneID, source: { kind: 'path', path: doc } });
        expect(opened).toMatchObject({ viewer: 'markdown', name: 'rotation.md', pane: { type: 'markdown', filePath: doc } });
        const viewerPane = opened.pane?.paneID ?? '';

        // The existing content verbs read it, rendered.
        const content = createContentClient({ connection: runtime.connection, commands: runtime.commands });
        cleanups.push(() => content.dispose());
        let state: ContentPaneState | null = null;
        const subscription = content.subscribe(viewerPane, { onState: (next) => (state = next) });
        await until(() => state !== null, 'the content state');
        expect((state as ContentPaneState | null)?.html ?? '').toContain('Rotation plan');

        // The Mac never saw it: the daemon's state and the client's mirror of it are as they were.
        expect(macState()).toBe(before);
        expect(mirror()).toEqual(mirrorBefore);
        expect(mirror()).not.toContain(viewerPane);

        // Kept while seen, gone once closed.
        expect(await host.seen(viewerPane)).toBe(true);
        subscription.unsubscribe();
        host.close(viewerPane);
        let seen = true;
        for (let tries = 0; tries < 50 && seen; tries += 1) {
            seen = await host.seen(viewerPane);
            if (seen) await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(seen).toBe(false);

        // A file the session never named, outside the workspace, is refused.
        const refused = await host.open({ paneID, source: { kind: 'path', path: diary } }).then(
            () => null,
            (error: unknown) => error
        );
        expect(refused).toBeInstanceOf(ViewerError);
        expect((refused as ViewerError).code).toBe('not-allowed');
        expect(macState()).toBe(before);

        // "Open on the Mac" is the person's choice, and it DOES put the file on the Mac.
        await host.openOnMac(doc, paneID);
        await until(() => daemon.store.getState().workspaces[0]?.panes.some((pane) => pane.filePath === doc) === true, 'a pane on the Mac');
        expect(daemon.store.getState().workspaces[0]?.focusedPaneID).toBe(JSON.parse(before)[0].focus);

        // From a paired phone, "Open on the Mac" is held to the viewer's rules.
        const env = path.join(fs.realpathSync(work), '.env');
        fs.writeFileSync(env, 'TOKEN=synthetic-not-a-secret\n');
        const minted = mintDevice(path.join(root, 'devices.json'), 'phone');
        const phone: KelpiRuntime = createKelpiRuntime({
            url: `ws://127.0.0.1:${String(daemon.ws?.port ?? 0)}/ws`,
            token: minted.token,
            client: { kind: 'browser', name: 'viewer e2e phone' },
            store: createKelpiStore(),
            notifications: null,
            shellWindowID: null,
            tokenStorage: null,
            heartbeatIntervalMs: 0
        });
        cleanups.push(() => phone.dispose());
        phone.connect();
        await until(() => phone.connection.isConnected, 'the phone connected');
        const phoneHost = viewerHostFor(phone);
        const filesOnMac = (): string[] => (daemon.store.getState().workspaces[0]?.panes ?? []).map((pane) => pane.filePath ?? '').filter((file) => file !== '');
        const onMacBefore = filesOnMac();
        for (const [file, code] of [
            [diary, 'not-allowed'],
            [env, 'not-allowed']
        ] as const) {
            const refusedOnMac = await phoneHost.openOnMac(file, paneID).then(
                () => null,
                (error: unknown) => error
            );
            expect(refusedOnMac, file).toBeInstanceOf(ViewerError);
            expect((refusedOnMac as ViewerError).code, file).toBe(code);
        }
        expect(filesOnMac()).toEqual(onMacBefore);
        // The file the session wrote opens beside the agent, as it did for the owner.
        await phoneHost.openOnMac(doc, paneID);
        await until(() => filesOnMac().filter((file) => file === doc).length === onMacBefore.filter((file) => file === doc).length + 1, 'a second pane on the Mac');
        expect(filesOnMac()).not.toContain(diary);
        expect(filesOnMac()).not.toContain(env);
    }, 30_000);

    it("refreshes an image viewer when its picture is rewritten, telling the phone that opened it and nobody else", async () => {
        const root = fs.mkdtempSync(path.join('/tmp', 'kelpi-viewer-img-'));
        cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
        const home = path.join(root, 'home');
        const work = path.join(root, 'paddock-map');
        fs.mkdirSync(path.join(work, 'shots'), { recursive: true });
        fs.mkdirSync(home, { recursive: true });
        const shot = path.join(fs.realpathSync(work), 'shots', 'map.png');
        fs.writeFileSync(shot, paddockPng());

        const daemon = createDaemon({
            env: { KELPID_DEVICES_PATH: path.join(root, 'devices.json') },
            home,
            runDir: path.join(root, 'run'),
            controlSocketPath: path.join(root, 'kelpi.sock'),
            dbPath: path.join(root, 'kelpi.db'),
            configPath: path.join(root, 'config'),
            httpPort: 0,
            settleMs: 0,
            spawn: { cols: 80, rows: 24, shell: '/bin/sh' },
            bootDeferWindowMs: 0
        });
        cleanups.push(() => daemon.stop());
        await daemon.start();
        await daemon.restored;
        const paneID = daemon.store.getState().workspaces[0]?.panes[0]?.id ?? '';

        const c = new ClaudeTranscriptBuilder({ seed: 't6-img', sessionId: SESSION, cwd: work });
        c.prompt('Take a screenshot of the map');
        const read = c.reply([{ type: 'tool_use', name: 'Read', input: { file_path: shot } }]);
        const png = paddockPng();
        c.results([{ toolId: read.toolIds[0] as string, content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } }], toolUseResult: claudeResults.readImage(png) }]);
        c.reply([{ type: 'text', text: 'The map is in shots/map.png.' }]);
        const transcript = path.join(home, '.claude', 'projects', '-work', `${SESSION}.jsonl`);
        fs.mkdirSync(path.dirname(transcript), { recursive: true });
        fs.writeFileSync(transcript, `${c.lines.join('\n')}\n`);
        await hook(daemon, { command: 'session-start', pane_id: paneID, session_id: SESSION, transcript_path: transcript, agent: 'claude' });
        await until(() => daemon.store.getState().workspaces[0]?.panes[0]?.agentTranscriptPath !== null, 'the transcript is on the pane');

        const token = readToken(daemon.paths) ?? '';
        const connect = (name: string): KelpiRuntime => {
            const runtime = createKelpiRuntime({
                url: `ws://127.0.0.1:${String(daemon.ws?.port ?? 0)}/ws`,
                token,
                client: { kind: 'browser', name },
                store: createKelpiStore(),
                notifications: null,
                shellWindowID: null,
                tokenStorage: null,
                heartbeatIntervalMs: 0
            });
            cleanups.push(() => runtime.dispose());
            runtime.connect();
            return runtime;
        };
        const phone = connect('viewer image e2e');
        const mac = connect('the mac');
        await until(() => phone.connection.isConnected && mac.connection.isConnected, 'both connected');
        const heard = (runtime: KelpiRuntime): string[] => {
            const ids: string[] = [];
            cleanups.push(runtime.connection.on('message', (message) => {
                if (message['type'] === IMAGE_CHANGED_MESSAGE) ids.push(String(message['paneID']));
            }));
            return ids;
        };
        const phoneHeard = heard(phone);
        const macHeard = heard(mac);

        const opened = await viewerHostFor(phone).open({ paneID, source: { kind: 'path', path: shot } });
        expect(opened).toMatchObject({ viewer: 'image', pane: { type: 'image', filePath: shot } });
        const viewerPane = opened.pane?.paneID ?? '';
        // Let the watch attach before the write.
        await new Promise((resolve) => setTimeout(resolve, 150));

        // Rewritten in place (same file): the phone's image pane is told to load it again.
        fs.writeFileSync(shot, Buffer.concat([paddockPng(), Buffer.alloc(16)]));
        await until(() => phoneHeard.includes(viewerPane), 'the phone hears image-changed for its viewer');
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(macHeard).toEqual([]);
    }, 30_000);
});
