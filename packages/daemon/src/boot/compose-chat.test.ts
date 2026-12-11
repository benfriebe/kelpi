/**
 * Phone Chat T4 end to end in a booted sandbox daemon: hook lines over the pane route name a
 * SYNTHETIC transcript in a fake home, and a WebSocket client with the run-dir token reads it
 * (`transcript-window`), follows an append (`transcript-follow`, `transcript-appended`) and asks
 * for an item (`transcript-item`), while the image route serves its picture to the asset
 * credential and to nothing else. Proves the composition: the locator, the service, the hub and
 * the route are the same ones in a real daemon.
 */

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { ChatItem, PromptItem } from '@kelpi/core/transcript';
import { ClaudeTranscriptBuilder, claudeResults, outputLines, paddockPng } from '@kelpi/core/transcript/fixtures';
import { TRANSCRIPT_APPENDED_MESSAGE, WS_PROTOCOL_VERSION, controlAuthLine, transcriptAssetPath } from '@kelpi/protocol';

import { readControlSecret } from '../control/index.js';
import { hashDeviceToken } from '../lifecycle/devices.js';
import { readToken } from '../lifecycle/rundir.js';
import { findPaneAnywhere } from '../store/index.js';
import { createDaemon, type Daemon } from './compose.js';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.();
});

const S1 = '0b6f2f1e-3c4d-4e5f-8a9b-0c1d2e3f4a5b';

async function hook(daemon: Daemon, line: Record<string, unknown>): Promise<void> {
    const route = daemon.ctx.controlTransport?.().paneRoute ?? '';
    const port = Number(route.split(':').pop());
    await new Promise<void>((resolve, reject) => {
        // The pane route asks for the control secret first (wire-protocol.md §1.3).
        const auth = controlAuthLine(readControlSecret(daemon.paths.dir) ?? '');
        const socket = net.createConnection({ host: '127.0.0.1', port }, () => socket.end(`${auth}${JSON.stringify(line)}\n`));
        socket.on('close', () => resolve());
        socket.on('error', reject);
    });
}

async function until(check: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
        if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

describe('the Chat verbs in a booted daemon', () => {
    it('serve a window, a follow, an item and a picture to the right credentials only', async () => {
        const root = fs.mkdtempSync(path.join('/tmp', 'kelpid-chat-'));
        cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
        const home = path.join(root, 'home');
        fs.mkdirSync(home, { recursive: true });
        const daemon = createDaemon({
            // Never the developer's own device registry.
            env: { KELPID_DEVICES_PATH: path.join(root, 'devices.json') },
            home,
            runDir: path.join(root, 'run'),
            controlSocketPath: path.join(root, 'kelpi.sock'),
            dbPath: path.join(root, 'nex.db'),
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

        // A synthetic session: a pasted picture, a long command, a reply.
        const c = new ClaudeTranscriptBuilder({ seed: 'e', sessionId: S1 });
        c.prompt('Here is the map', { images: [paddockPng(64, 40)] });
        const run = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }]);
        c.results([{ toolId: run.toolIds[0] as string, content: outputLines(60, 'test'), toolUseResult: claudeResults.bash(outputLines(60, 'test')) }]);
        const file = path.join(home, '.claude', 'projects', '-work-app', `${S1}.jsonl`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${c.lines.join('\n')}\n`);
        await hook(daemon, { command: 'session-start', pane_id: paneID, session_id: S1, transcript_path: file, agent: 'claude' });
        await until(() => findPaneAnywhere(daemon.store.getState(), paneID)?.pane.agentTranscriptPath !== null, 'the transcript on the pane');

        const token = readToken(daemon.paths) ?? '';
        const port = daemon.ws?.port ?? 0;
        const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
        cleanups.push(() => socket.close());
        const inbox: Record<string, unknown>[] = [];
        socket.addEventListener('message', (event) => inbox.push(JSON.parse(String(event.data)) as Record<string, unknown>));
        await new Promise<void>((resolve, reject) => {
            socket.addEventListener('open', () => resolve());
            socket.addEventListener('error', () => reject(new Error('the socket did not open')));
        });
        socket.send(JSON.stringify({ type: 'hello', protocolVersion: WS_PROTOCOL_VERSION, token, client: { kind: 'browser', name: 'phone' } }));
        await until(() => inbox.some((m) => m['type'] === 'welcome'), 'welcome');
        let next = 0;
        const command = async (payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
            next += 1;
            const id = `chat-${next}`;
            socket.send(JSON.stringify({ type: 'command', id, payload }));
            await until(() => inbox.some((m) => m['type'] === 'command-reply' && m['id'] === id), `reply ${id}`);
            return inbox.find((m) => m['type'] === 'command-reply' && m['id'] === id)?.['reply'] as Record<string, unknown>;
        };

        const window = await command({ command: 'transcript-window', pane_id: paneID });
        expect(window).toMatchObject({ ok: true, agent: 'claude', thread: 'main' });
        const items = window['items'] as ChatItem[];
        const prompt = items.find((item): item is PromptItem => item.kind === 'prompt');
        const ref = prompt?.images[0]?.ref ?? '';
        expect(ref).not.toBe('');

        const follow = await command({ command: 'transcript-follow', pane_id: paneID, after: window['newer'] });
        expect(follow).toMatchObject({ ok: true, items: [] });
        const start = c.lines.length;
        c.reply([{ type: 'text', text: 'All tests pass now.' }]);
        fs.appendFileSync(file, `${c.lines.slice(start).join('\n')}\n`);
        await until(() => inbox.some((m) => m['type'] === TRANSCRIPT_APPENDED_MESSAGE), 'the append', 8000);
        const appended = inbox.find((m) => m['type'] === TRANSCRIPT_APPENDED_MESSAGE) as Record<string, unknown>;
        expect((appended['items'] as ChatItem[])[0]).toMatchObject({ kind: 'agent-text', markdown: 'All tests pass now.' });

        const item = await command({ command: 'transcript-item', pane_id: paneID, item_id: run.toolIds[0], part: 'output' });
        expect(String(item['text']).split('\n')).toHaveLength(60);

        const base = `http://127.0.0.1:${port}`;
        const picture = await fetch(`${base}${transcriptAssetPath(hashDeviceToken(token), paneID, 'main', ref, 'full')}`);
        expect(picture.status).toBe(200);
        expect(picture.headers.get('content-type')).toBe('image/png');
        expect(Buffer.from(await picture.arrayBuffer()).equals(paddockPng(64, 40))).toBe(true);
        // The token itself is not the asset credential, and no credential is no picture.
        expect((await fetch(`${base}${transcriptAssetPath(token, paneID, 'main', ref, 'full')}`)).status).toBe(404);
        expect((await fetch(`${base}/transcript-assets/${paneID}/main/${ref}`)).status).not.toBe(200);
    }, 30_000);
});
