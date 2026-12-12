/**
 * The `transcript-*` verbs on the sync channel (CHAT-VIEW.md §3.2, §4, socket-handlers.md §15):
 * routing and validation, who may call them (never a plugin's session, never the asset
 * credential), where the events go (only the connection that follows), and what ends a follow (an
 * unfollow, a re-follow, a closed connection, a revoked device). The verbs run against the real
 * transcript service over a synthetic transcript (`transcripts/chat-testing.ts`).
 */

import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ClaudeTranscriptBuilder, claudeResults } from '@kelpi/core/transcript/fixtures';
import { TRANSCRIPT_APPENDED_MESSAGE, TRANSCRIPT_WIRE_LIMITS, WS_PROTOCOL_VERSION, type JsonObject } from '@kelpi/protocol';

import { createDeviceValidator, hashDeviceToken, mintDevice, revokeDevice } from '../lifecycle/devices.js';
import type { ControlDispatcher } from '../seams.js';
import { CHAT_PANE, CHAT_SESSION, chatFixture, eventually, type ChatFixture } from '../transcripts/chat-testing.js';
import type { TranscriptChannel } from '../transcripts/service.js';
import { createSyncHub, type SyncHub } from './sync.js';
import { recordingTransport, type RecordedTransport } from './testing.js';

const DAEMON = { version: '0.1.0', build: '42', pid: 4242 };
const OWNER = 'owner-token';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

interface Harness {
    readonly f: ChatFixture;
    readonly hub: SyncHub;
    readonly c: ClaudeTranscriptBuilder;
    readonly devices: string;
    connect(token?: string): { send(payload: Record<string, unknown>): Promise<JsonObject>; transport: RecordedTransport; close(): void };
}

function harness(): Harness {
    const c = new ClaudeTranscriptBuilder({ seed: 'w', sessionId: CHAT_SESSION });
    c.prompt('Run the tests');
    const r = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }]);
    c.results([{ toolId: r.toolIds[0] as string, content: 'ok', toolUseResult: claudeResults.bash('ok\n') }]);
    const f = chatFixture({ lines: c.lines });
    const dir = fs.mkdtempSync(join(tmpdir(), 'kelpi-transcript-hub-'));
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
        validateToken: (token) => token === OWNER || validateDevice(token)
    });
    cleanups.push(() => {
        hub.close();
        f.dispose();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    let next = 0;
    return {
        f,
        hub,
        c,
        devices,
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
        }
    };
}

describe('routing', () => {
    it('answers a window over the socket, WS-only, without the CLI decoder ever seeing it', async () => {
        const t = harness();
        const phone = t.connect();
        const reply = await phone.send({ command: 'transcript-window', pane_id: CHAT_PANE });
        expect(reply).toMatchObject({ ok: true, pane_id: CHAT_PANE, thread: 'main', agent: 'claude' });
        expect((reply['items'] as unknown[]).length).toBeGreaterThan(0);
    });

    it('refuses a malformed request before anything reads a file', async () => {
        const t = harness();
        const phone = t.connect();
        expect(await phone.send({ command: 'transcript-window' })).toMatchObject({ ok: false, code: 'bad-request' });
        expect(await phone.send({ command: 'transcript-window', pane_id: CHAT_PANE, thread: '../x' })).toMatchObject({ ok: false, code: 'bad-request' });
        expect(await phone.send({ command: 'transcript-follow', pane_id: CHAT_PANE })).toMatchObject({ ok: false, code: 'bad-request' });
        expect(await phone.send({ command: 'transcript-item', pane_id: CHAT_PANE, item_id: 'x', part: 'originalFile' })).toMatchObject({ ok: false, code: 'bad-request' });
        // A path is never a pane.
        expect(await phone.send({ command: 'transcript-window', pane_id: t.f.path })).toMatchObject({ ok: false, code: 'bad-request' });
    });

    it('says so on a daemon composed without transcripts', async () => {
        const f = chatFixture();
        const hub = createSyncHub({ store: f.store, dispatcher: () => {}, daemon: DAEMON });
        cleanups.push(() => {
            hub.close();
            f.dispose();
        });
        const transport = recordingTransport();
        const session = hub.createSession(transport);
        session.handleMessage(JSON.stringify({ type: 'hello', protocolVersion: WS_PROTOCOL_VERSION, token: '', client: {} }));
        session.handleMessage(JSON.stringify({ type: 'command', id: 'x', payload: { command: 'transcript-window', pane_id: CHAT_PANE } }));
        await eventually(() => transport.ofType('command-reply').length === 1);
        expect(transport.ofType('command-reply')[0]?.['reply']).toEqual({ ok: false, error: 'transcripts are not available', code: 'failed' });
    });
});

describe('who may read a transcript', () => {
    it("never a plugin's session", async () => {
        const t = harness();
        for (const command of ['transcript-window', 'transcript-follow', 'transcript-item', 'transcript-unfollow']) {
            const reply = await t.hub.executeCommand({ command, pane_id: CHAT_PANE, after: 'x', item_id: 'y', part: 'output' }, { daemonID: 'D' }, new AbortController().signal);
            expect(reply, command).toEqual({ ok: false, error: 'transcripts are not available to plugins', code: 'not-allowed' });
        }
        expect(t.f.service.followers).toBe(0);
    });

    it('never the asset credential, which only ever opens pictures', async () => {
        const t = harness();
        const minted = mintDevice(t.devices, 'phone');
        // The device's own token opens a session; its asset credential (the hash) does not.
        const ok = t.connect(minted.token);
        expect(ok.transport.json[0]?.['type']).toBe('welcome');
        const asset = t.connect(hashDeviceToken(minted.token));
        expect(asset.transport.json[0]).toMatchObject({ type: 'rejected', code: 'unauthorized' });
        const owner = t.connect(hashDeviceToken(OWNER));
        expect(owner.transport.json[0]).toMatchObject({ type: 'rejected', code: 'unauthorized' });
    });
});

describe('following', () => {
    it('sends appends only to the connection that follows, until it unfollows', async () => {
        const t = harness();
        const phone = t.connect();
        const desk = t.connect();
        const window = await phone.send({ command: 'transcript-window', pane_id: CHAT_PANE });
        const follow = await phone.send({ command: 'transcript-follow', pane_id: CHAT_PANE, after: window['newer'] });
        expect(follow).toMatchObject({ ok: true, items: [], removed: [], newer: window['newer'] });

        const start = t.c.lines.length;
        t.c.reply([{ type: 'text', text: 'All green.' }]);
        t.f.append(t.c.lines.slice(start));
        await eventually(() => phone.transport.ofType(TRANSCRIPT_APPENDED_MESSAGE).length === 1, 3000, 'the append');
        expect(phone.transport.ofType(TRANSCRIPT_APPENDED_MESSAGE)[0]).toMatchObject({ paneID: CHAT_PANE, thread: 'main' });
        expect(desk.transport.ofType(TRANSCRIPT_APPENDED_MESSAGE)).toHaveLength(0);

        expect(await phone.send({ command: 'transcript-unfollow', pane_id: CHAT_PANE })).toEqual({ ok: true, pane_id: CHAT_PANE, thread: 'main' });
        expect(t.f.service.followers).toBe(0);
        const more = t.c.lines.length;
        t.c.reply([{ type: 'text', text: 'Nobody hears this.' }]);
        t.f.append(t.c.lines.slice(more));
        await new Promise((resolve) => setTimeout(resolve, 120));
        expect(phone.transport.ofType(TRANSCRIPT_APPENDED_MESSAGE)).toHaveLength(1);
    });

    it('a second follow of the same pane replaces the first, so nothing arrives twice', async () => {
        const t = harness();
        const phone = t.connect();
        const window = await phone.send({ command: 'transcript-window', pane_id: CHAT_PANE });
        await phone.send({ command: 'transcript-follow', pane_id: CHAT_PANE, after: window['newer'] });
        await phone.send({ command: 'transcript-follow', pane_id: CHAT_PANE, after: window['newer'] });
        expect(t.f.service.followers).toBe(1);
        const start = t.c.lines.length;
        t.c.reply([{ type: 'text', text: 'Once.' }]);
        t.f.append(t.c.lines.slice(start));
        await eventually(() => phone.transport.ofType(TRANSCRIPT_APPENDED_MESSAGE).length >= 1, 3000, 'the append');
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(phone.transport.ofType(TRANSCRIPT_APPENDED_MESSAGE)).toHaveLength(1);
    });

    it('ends with the connection, and with a revoked device', async () => {
        const t = harness();
        const phone = t.connect();
        const window = await phone.send({ command: 'transcript-window', pane_id: CHAT_PANE });
        await phone.send({ command: 'transcript-follow', pane_id: CHAT_PANE, after: window['newer'] });
        expect(t.f.service.followers).toBe(1);
        phone.close();
        expect(t.f.service.followers).toBe(0);

        const minted = mintDevice(t.devices, 'phone');
        const device = t.connect(minted.token);
        const again = await device.send({ command: 'transcript-window', pane_id: CHAT_PANE });
        await device.send({ command: 'transcript-follow', pane_id: CHAT_PANE, after: again['newer'] });
        expect(t.f.service.followers).toBe(1);
        revokeDevice(t.devices, minted.device.id);
        expect(t.hub.revalidateSessions()).toBe(1);
        expect(device.transport.json.find((m) => m['type'] === 'rejected')).toMatchObject({ code: 'unauthorized', reason: 'revoked' });
        expect(t.f.service.followers).toBe(0);
    });

    it('caps how many transcripts one connection follows', async () => {
        const stub: TranscriptChannel = {
            window: async () => ({ ok: true }),
            item: async () => ({ ok: true }),
            file: async () => ({ ok: true }),
            checkOpen: async () => ({ ok: false, code: 'not-allowed', error: 'stub' }),
            checkDiff: async () => ({ ok: false, code: 'not-allowed', error: 'stub' }),
            follow: async (_request, sink) => {
                sink.reply({ ok: true });
                return { close: () => {} };
            }
        };
        const f = chatFixture();
        const hub = createSyncHub({ store: f.store, dispatcher: () => {}, daemon: DAEMON, transcripts: stub });
        cleanups.push(() => {
            hub.close();
            f.dispose();
        });
        const transport = recordingTransport();
        const session = hub.createSession(transport);
        session.handleMessage(JSON.stringify({ type: 'hello', protocolVersion: WS_PROTOCOL_VERSION, token: '', client: {} }));
        for (let i = 0; i <= TRANSCRIPT_WIRE_LIMITS.followsPerConnection; i += 1) {
            session.handleMessage(JSON.stringify({ type: 'command', id: `f${i}`, payload: { command: 'transcript-follow', pane_id: `pane-${i}`, after: 'x@1' } }));
            await eventually(() => transport.ofType('command-reply').length === i + 1);
        }
        const replies = transport.ofType('command-reply').map((m) => m['reply'] as JsonObject);
        expect(replies.slice(0, -1).every((r) => r['ok'] === true)).toBe(true);
        expect(replies.at(-1)).toMatchObject({ ok: false, code: 'too-many' });
    });
});
