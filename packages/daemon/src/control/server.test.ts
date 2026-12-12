/// <reference types="node" />

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { controlAuthLine, type WireMessage } from '@kelpi/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ControlDispatcher, ReplyHandle } from '../seams.js';
import { generateControlSecret } from './secret.js';
import { ControlSocketBusyError, createControlServer, dispatchWireLine, judgeAuthLine, type ControlRefusal, type ControlServer } from './server.js';

const PANE = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';

/** The control secret every TCP test server asks for (synthetic, minted per run). */
const SECRET = generateControlSecret();
/** The auth line a TCP caller opens with. */
const AUTH = controlAuthLine(SECRET);

interface Recorded {
    readonly message: WireMessage;
    readonly reply: ReplyHandle | null;
}

interface Recorder {
    readonly calls: Recorded[];
    readonly dispatcher: ControlDispatcher;
}

/** Records every dispatch; `answer` decides what (if anything) a reply handle sends. */
function recorder(answer?: (message: WireMessage, reply: ReplyHandle) => void): Recorder {
    const calls: Recorded[] = [];
    const dispatcher: ControlDispatcher = (message, reply) => {
        calls.push({ message, reply });
        if (reply !== null) {
            if (answer === undefined) {
                reply.send({ ok: true, command: message.command });
                reply.close();
            } else {
                answer(message, reply);
            }
        }
    };
    return { calls, dispatcher };
}

function connect(target: { path: string } | { port: number }): Promise<net.Socket> {
    return new Promise((resolve, reject) => {
        const socket = 'path' in target ? net.connect({ path: target.path }) : net.connect({ port: target.port, host: '127.0.0.1' });
        socket.once('connect', () => resolve(socket));
        socket.once('error', reject);
    });
}

interface ReadResult {
    readonly text: string;
    /** True when the server closed the connection (the CLI's end-of-reply marker). */
    readonly eof: boolean;
}

/** Read until the server closes, or until `timeoutMs` elapses (used to prove silence). */
function readAll(socket: net.Socket, timeoutMs = 1000): Promise<ReadResult> {
    return new Promise((resolve) => {
        let text = '';
        const onData = (chunk: Buffer): void => {
            text += chunk.toString('utf8');
        };
        const finish = (eof: boolean): void => {
            clearTimeout(timer);
            socket.off('data', onData);
            socket.off('end', onEnd);
            socket.off('close', onClose);
            resolve({ text, eof });
        };
        const onEnd = (): void => finish(true);
        const onClose = (): void => finish(true);
        const timer = setTimeout(() => finish(false), timeoutMs);
        socket.on('data', onData);
        socket.once('end', onEnd);
        socket.once('close', onClose);
    });
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('control server', () => {
    let directory: string;
    let socketPath: string;
    const servers: ControlServer[] = [];
    const sockets: net.Socket[] = [];

    const startServer = async (
        dispatcher: ControlDispatcher,
        options: { tcpPort?: number; secret?: string | null; onRefused?: (reason: ControlRefusal) => void; preAuthTimeoutMs?: number } = {}
    ): Promise<ControlServer> => {
        const server = createControlServer({
            socketPath,
            dispatcher,
            staleProbeTimeoutMs: 250,
            ...(options.tcpPort !== undefined ? { tcpPort: options.tcpPort } : {}),
            ...(options.secret === null ? {} : { tcpSecret: options.secret ?? SECRET }),
            ...(options.onRefused !== undefined ? { onRefused: options.onRefused } : {}),
            ...(options.preAuthTimeoutMs !== undefined ? { preAuthTimeoutMs: options.preAuthTimeoutMs } : {})
        });
        servers.push(server);
        await server.start();
        return server;
    };

    const client = async (): Promise<net.Socket> => {
        const socket = await connect({ path: socketPath });
        socket.on('error', () => undefined);
        sockets.push(socket);
        return socket;
    };

    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kelpid-ctl-'));
        socketPath = path.join(directory, 'c.sock');
    });

    afterEach(async () => {
        for (const socket of sockets.splice(0)) socket.destroy();
        for (const server of servers.splice(0)) await server.stop();
        fs.rmSync(directory, { recursive: true, force: true });
    });

    it('answers an allowlisted command with exactly one JSON line then EOF', async () => {
        const calls: Recorded[] = [];
        await startServer(recorderWith(calls));

        const socket = await client();
        socket.write('{"command":"ping"}\n');
        const result = await readAll(socket);

        expect(result.eof).toBe(true);
        expect(result.text.endsWith('\n')).toBe(true);
        expect(result.text.split('\n').filter((line) => line.length > 0)).toHaveLength(1);
        expect(JSON.parse(result.text)).toEqual({ ok: true, version: '9.9.9', build: '42', pid: process.pid });
        expect(calls).toHaveLength(1);
        expect(calls[0]?.message.command).toBe('ping');
        expect(calls[0]?.reply).not.toBeNull();
    });

    it('never writes a byte for a fire-and-forget command and leaves the connection open', async () => {
        const rec = recorder();
        await startServer(rec.dispatcher);

        const socket = await client();
        socket.write(`{"command":"stop","pane_id":"${PANE}"}\n`);
        const result = await readAll(socket, 200);

        expect(result.text).toBe('');
        expect(result.eof).toBe(false);
        expect(socket.destroyed).toBe(false);
        expect(rec.calls).toHaveLength(1);
        expect(rec.calls[0]?.message.command).toBe('stop');
        expect(rec.calls[0]?.reply).toBeNull();
    });

    it('answers a malformed but allowlisted command with ok:false (PLAN deliberate fix)', async () => {
        const rec = recorder();
        await startServer(rec.dispatcher);

        const socket = await client();
        // pane-send is allowlisted; it requires a non-empty `text`.
        socket.write('{"command":"pane-send","target":"worker"}\n');
        const result = await readAll(socket);

        expect(result.eof).toBe(true);
        const reply = JSON.parse(result.text) as { ok: boolean; error: string };
        expect(reply.ok).toBe(false);
        expect(reply.error).toContain('text');
        expect(rec.calls).toHaveLength(0);
    });

    it('answers a type-poisoned allowlisted command and stays silent for a poisoned F&F one', async () => {
        const rec = recorder();
        await startServer(rec.dispatcher);

        const bad = await client();
        // `bare` must be a JSON boolean: the wrong type poisons the whole line (§2.2).
        bad.write(`{"command":"pane-send","target":"worker","text":"hi","bare":"true"}\n`);
        const answered = await readAll(bad);
        expect(answered.eof).toBe(true);
        expect((JSON.parse(answered.text) as { ok: boolean }).ok).toBe(false);

        const silent = await client();
        silent.write(`{"command":"stop","pane_id":"${PANE}","background_tasks":"2"}\n`);
        const quiet = await readAll(silent, 200);
        expect(quiet.text).toBe('');
        expect(quiet.eof).toBe(false);
        expect(rec.calls).toHaveLength(0);
    });

    it('answers only the first of two pipelined request/response lines', async () => {
        const rec = recorder();
        await startServer(rec.dispatcher);

        const socket = await client();
        socket.write('{"command":"ping"}\n{"command":"group-list"}\n');
        const result = await readAll(socket);

        // The first close() tears the FD down and orphans the rest (§8 invariant 10).
        expect(result.eof).toBe(true);
        expect(result.text.split('\n').filter((line) => line.length > 0)).toHaveLength(1);
        expect(rec.calls.map((call) => call.message.command)).toEqual(['ping', 'group-list']);
    });

    it('silently drops a malformed fire-and-forget command', async () => {
        const rec = recorder();
        await startServer(rec.dispatcher);

        const socket = await client();
        socket.write('{"command":"stop"}\n'); // missing the mandatory pane_id
        const result = await readAll(socket, 200);

        expect(result.text).toBe('');
        expect(result.eof).toBe(false);
        expect(rec.calls).toHaveLength(0);
    });

    it('silently drops undecodable lines and unknown commands', async () => {
        const rec = recorder();
        await startServer(rec.dispatcher);

        const socket = await client();
        socket.write('this is not json\n{"command":"no-such-command"}\n[]\n');
        const result = await readAll(socket, 200);

        expect(result.text).toBe('');
        expect(result.eof).toBe(false);
        expect(rec.calls).toHaveLength(0);
    });

    it('reassembles a request split across reads (the 4096-byte drop bug)', async () => {
        const rec = recorder();
        await startServer(rec.dispatcher);

        const socket = await client();
        const script = 'x'.repeat(20_000);
        const line = JSON.stringify({ command: 'web-exec', pane_id: PANE, script });
        socket.write(line.slice(0, 100));
        await delay(20);
        socket.write(line.slice(100, 8000));
        await delay(20);
        socket.write(line.slice(8000));
        await delay(20);
        socket.write('\n');

        const result = await readAll(socket);
        expect(result.eof).toBe(true);
        expect(JSON.parse(result.text)).toEqual({ ok: true, command: 'web-exec' });
        expect(rec.calls).toHaveLength(1);
        const message = rec.calls[0]?.message as { command: string; script?: string };
        expect(message.script).toHaveLength(20_000);
    });

    it('dispatches every line of one chunk in wire order', async () => {
        const rec = recorder();
        await startServer(rec.dispatcher);

        const socket = await client();
        socket.write(
            `{"command":"start","pane_id":"${PANE}"}\n` +
                `{"command":"error","pane_id":"${PANE}","message":"boom"}\n` +
                `{"command":"layout-cycle","pane_id":"${PANE}"}\n`
        );
        await readAll(socket, 200);

        expect(rec.calls.map((call) => call.message.command)).toEqual(['start', 'error', 'layout-cycle']);
    });

    it('dual-fires session-start after the primary message, with no reply handle', async () => {
        const rec = recorder();
        await startServer(rec.dispatcher);

        const socket = await client();
        socket.write(`{"command":"stop","pane_id":"${PANE}","session_id":"sess-1","agent":"codex"}\n`);
        await readAll(socket, 200);

        expect(rec.calls.map((call) => call.message.command)).toEqual(['stop', 'session-start']);
        expect(rec.calls.every((call) => call.reply === null)).toBe(true);
        expect(rec.calls[1]?.message).toEqual({
            command: 'session-start',
            pane_id: PANE,
            session_id: 'sess-1',
            agent: 'codex'
        });
    });

    it('excludes session-end from the dual-fire', async () => {
        const rec = recorder();
        await startServer(rec.dispatcher);

        const socket = await client();
        socket.write(`{"command":"session-end","pane_id":"${PANE}","session_id":"sess-1"}\n`);
        await readAll(socket, 200);

        expect(rec.calls.map((call) => call.message.command)).toEqual(['session-end']);
    });

    it('allocates a handle for an allowlisted primary but never for its dual-fire', async () => {
        const rec = recorder();
        await startServer(rec.dispatcher);

        const socket = await client();
        socket.write(`{"command":"pane-list","pane_id":"${PANE}","session_id":"sess-2"}\n`);
        const result = await readAll(socket);

        expect(rec.calls.map((call) => call.message.command)).toEqual(['pane-list', 'session-start']);
        expect(rec.calls[0]?.reply).not.toBeNull();
        expect(rec.calls[1]?.reply).toBeNull();
        expect(result.text.split('\n').filter((line) => line.length > 0)).toHaveLength(1);
    });

    it('keeps a follow stream open and fires onDisconnect when the peer goes away', async () => {
        let disconnected = false;
        let resolveDisconnect: () => void = () => undefined;
        const disconnect = new Promise<void>((resolve) => {
            resolveDisconnect = resolve;
        });
        let followHandle: ReplyHandle | null = null;

        const dispatcher: ControlDispatcher = (message, reply) => {
            if (reply === null) return;
            followHandle = reply;
            reply.send({ ok: true, entries: [] });
            reply.send({ ok: true, entry: 'live-line' });
            reply.onDisconnect(() => {
                disconnected = true;
                resolveDisconnect();
            });
            void message;
        };
        await startServer(dispatcher);

        const socket = await client();
        socket.write(`{"command":"web-console","pane_id":"${PANE}","follow":true}\n`);
        const result = await readAll(socket, 250);

        expect(result.eof).toBe(false); // still streaming
        expect(result.text.split('\n').filter((line) => line.length > 0)).toHaveLength(2);
        expect(disconnected).toBe(false);

        socket.destroy();
        await disconnect;
        expect(disconnected).toBe(true);
        expect((followHandle as ReplyHandle | null)?.closed).toBe(true);
    });

    it('tolerates a client that vanishes before the reply is written', async () => {
        const late: ReplyHandle[] = [];
        const dispatcher: ControlDispatcher = (_message, reply) => {
            if (reply !== null) late.push(reply);
        };
        const server = await startServer(dispatcher);

        const socket = await client();
        socket.write('{"command":"ping"}\n');
        await delay(30);
        socket.destroy();
        await delay(50);

        const handle = late[0] as ReplyHandle;
        expect(() => {
            handle.send({ ok: true });
            handle.close();
        }).not.toThrow();
        expect(handle.closed).toBe(true);

        // The server is still healthy after the EPIPE-ish teardown.
        const second = await client();
        second.write('{"command":"ping"}\n');
        await delay(50);
        expect(server.running).toBe(true);
        expect(late).toHaveLength(2);
    });

    it('serves the same protocol over a loopback TCP port', async () => {
        const rec = recorder();
        const server = await startServer(rec.dispatcher, { tcpPort: 0 });
        const port = server.tcpPort;
        expect(typeof port).toBe('number');

        const socket = await connect({ port: port as number });
        sockets.push(socket);
        socket.write(`${AUTH}{"command":"ping"}\n`);
        const result = await readAll(socket);

        expect(result.eof).toBe(true);
        expect(JSON.parse(result.text)).toEqual({ ok: true, command: 'ping' });
    });

    /**
     * §SET-021 / §AGNT-005. This used to abort `start()` and tear the Unix socket down with it,
     * so one stale `tcp-port` took every `kelpi` command, hook and client offline. The listener
     * that failed is now a reported fact, not a fatal one.
     */
    it('keeps serving the Unix socket when the TCP port is already taken, and says so', async () => {
        // Occupy a port, then ask a control server for the same one.
        const squatter = net.createServer();
        await new Promise<void>((resolve) => squatter.listen({ host: '127.0.0.1', port: 0 }, resolve));
        const taken = (squatter.address() as net.AddressInfo).port;

        try {
            const rec = recorder();
            const server = await startServer(rec.dispatcher, { tcpPort: taken });
            expect(server.running).toBe(true);
            expect(server.tcpPort).toBeUndefined();

            const status = server.tcpStatus;
            expect(status).not.toBeNull();
            expect(status?.requested).toBe(taken);
            expect(status?.bound).toBeNull();
            expect(String(status?.error)).toContain('EADDRINUSE');

            // The point of the change: the Unix socket is still answering.
            const socket = await client();
            socket.write('{"command":"ping"}\n');
            const result = await readAll(socket);
            expect(JSON.parse(result.text)).toEqual({ ok: true, command: 'ping' });
        } finally {
            await new Promise<void>((resolve) => squatter.close(() => resolve()));
        }
    });

    it('reports a bound TCP listener, and nothing at all when TCP is off', async () => {
        const withTcp = await startServer(recorder().dispatcher, { tcpPort: 0 });
        expect(withTcp.tcpStatus).toMatchObject({ requested: 0, error: null, host: '127.0.0.1' });
        expect(withTcp.tcpStatus?.bound).toBe(withTcp.tcpPort);
        await withTcp.stop();

        const withoutTcp = await startServer(recorder().dispatcher);
        expect(withoutTcp.tcpStatus).toBeNull();
    });

    /** §AGNT-003: the asymmetric teardown the live re-bind is built on. */
    it('stopTCP drops only the TCP listener, leaving the Unix socket serving', async () => {
        const rec = recorder();
        const server = await startServer(rec.dispatcher, { tcpPort: 0 });
        const port = server.tcpPort as number;
        expect(typeof port).toBe('number');

        await server.stopTCP();
        expect(server.running).toBe(true);
        expect(server.tcpPort).toBeUndefined();

        // The Unix socket never noticed.
        const unix = await client();
        unix.write('{"command":"ping"}\n');
        expect(JSON.parse((await readAll(unix)).text)).toEqual({ ok: true, command: 'ping' });

        // And the port really is closed.
        await expect(connect({ port })).rejects.toBeTruthy();
        // Idempotent.
        await server.stopTCP();
        expect(server.running).toBe(true);
    });

    /**
     * §AGNT-003, the clause that makes it a TEARDOWN rather than a close: a TCP client that is
     * still connected must not be able to hold the listener's teardown open.
     *
     * `net.Server.close()` fires its callback only once every accepted connection has ended, so
     * awaiting it here would hang for as long as one dev-container agent keeps an idle socket —
     * and `startTCP` begins with exactly this call, which means the live re-bind would hang with
     * it. The Swift cancels the accept source and closes the listening fd; the client sources it
     * already has carry on being served, and so do these.
     */
    it('stopTCP returns while a TCP client is still connected, and keeps serving it', async () => {
        const rec = recorder();
        const server = await startServer(rec.dispatcher, { tcpPort: 0 });
        const port = server.tcpPort as number;

        const held = await connect({ port });
        held.on('error', () => undefined);
        sockets.push(held);
        // A fire-and-forget command: the server acts and leaves the connection open, which is
        // what makes this a live socket rather than a half-dead handshake.
        held.write(`${AUTH}{"command":"stop","pane_id":"${PANE}"}\n`);
        await delay(50);
        expect(rec.calls).toHaveLength(1);
        expect(server.connections).toBe(1);

        // The assertion is the timeout: without `closeListenerAsync` this never settles.
        await Promise.race([
            server.stopTCP(),
            delay(2000).then(() => {
                throw new Error('stopTCP waited for a live TCP connection to end');
            })
        ]);

        expect(server.running).toBe(true);
        // The door is shut…
        await expect(connect({ port })).rejects.toBeTruthy();
        // …and the connection that was already through it is still being served.
        expect(held.destroyed).toBe(false);
        held.write(`{"command":"start","pane_id":"${PANE}"}\n`);
        await delay(50);
        expect(rec.calls).toHaveLength(2);
        expect(rec.calls[1]?.message.command).toBe('start');
    });

    /**
     * §AGNT-003 / §SET-021: what `ping` says afterwards. A stopped listener must not leave a
     * `requested` port on `tcpStatus` — `kelpid status`, Settings ▸ Network and `ping`'s
     * `controlTransport` block would then all report a port nothing is listening on, with no
     * error to explain it. `startTCP(undefined)` already means "no listener" and reports null;
     * `stopTCP` is the same statement and now reads the same way.
     */
    it('stopTCP clears the reported transport, and a later startTCP re-establishes it', async () => {
        const server = await startServer(recorder().dispatcher, { tcpPort: 0 });
        expect(server.tcpStatus).not.toBeNull();

        await server.stopTCP();
        expect(server.tcpStatus).toBeNull();
        expect(server.tcpPort).toBeUndefined();

        const rebound = await server.startTCP(0);
        expect(rebound?.bound).toBe(server.tcpPort);
        expect(rebound?.error).toBeNull();
        expect(server.tcpStatus).not.toBeNull();

        // The unix socket was never involved in any of it.
        const unix = await client();
        unix.write('{"command":"ping"}\n');
        expect(JSON.parse((await readAll(unix)).text)).toMatchObject({ ok: true });
    });

    /** §AGNT-005: `tcp-port` changed while the daemon runs — move the listener, don't restart. */
    it('startTCP re-binds live, and reports a re-bind that fails', async () => {
        const rec = recorder();
        const server = await startServer(rec.dispatcher, { tcpPort: 0 });
        const first = server.tcpPort as number;

        const moved = await server.startTCP(0);
        const second = server.tcpPort as number;
        expect(moved?.bound).toBe(second);
        expect(moved?.error).toBeNull();
        expect(second).not.toBe(first);

        const socket = await connect({ port: second });
        sockets.push(socket);
        socket.write(`${AUTH}{"command":"ping"}\n`);
        expect(JSON.parse((await readAll(socket)).text)).toEqual({ ok: true, command: 'ping' });

        // `undefined` means "no listener at all", which clears the status rather than leaving a
        // stale one behind. `0` keeps `net.listen`'s meaning (any free port), because that is
        // what `ControlServerOptions.tcpPort` means — the config file's "0 = disabled" is
        // translated by the caller that reads the config.
        expect(await server.startTCP(undefined)).toBeNull();
        expect(server.tcpStatus).toBeNull();

        // A re-bind onto a taken port reports, and still leaves the daemon serving.
        const squatter = net.createServer();
        await new Promise<void>((resolve) => squatter.listen({ host: '127.0.0.1', port: 0 }, resolve));
        const taken = (squatter.address() as net.AddressInfo).port;
        try {
            const failed = await server.startTCP(taken);
            expect(failed?.bound).toBeNull();
            expect(String(failed?.error)).toContain('EADDRINUSE');
            expect(server.running).toBe(true);
            const stillUp = await client();
            stillUp.write('{"command":"ping"}\n');
            expect(JSON.parse((await readAll(stillUp)).text)).toEqual({ ok: true, command: 'ping' });
        } finally {
            await new Promise<void>((resolve) => squatter.close(() => resolve()));
        }
    });

    /**
     * wire-protocol.md §1.3. The TCP route is open to every local user and, through a
     * cross-protocol `fetch`, maybe to a web page; before this, an HTTP POST whose body was one
     * JSON line ran `open` on a sandbox daemon, because the server skipped the lines that were not
     * JSON and dispatched the one that was.
     */
    describe('the TCP route asks for the control secret', () => {
        const tcpServer = async (options: Parameters<typeof startServer>[1] = {}): Promise<{ server: ControlServer; rec: Recorder; port: number }> => {
            const rec = recorder();
            const server = await startServer(rec.dispatcher, { tcpPort: 0, ...options });
            return { server, rec, port: server.tcpPort as number };
        };
        const tcpClient = async (port: number): Promise<net.Socket> => {
            const socket = await connect({ port });
            socket.on('error', () => undefined);
            sockets.push(socket);
            return socket;
        };
        const httpPost = (body: string): string =>
            'POST / HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: https://example.invalid\r\nContent-Type: text/plain;charset=UTF-8\r\n' +
            `Content-Length: ${String(Buffer.byteLength(body))}\r\n\r\n${body}`;

        it('no longer runs the JSON line in an HTTP POST body (the reported exploit)', async () => {
            const refusals: ControlRefusal[] = [];
            const { rec, port } = await tcpServer({ onRefused: (reason) => refusals.push(reason) });
            const socket = await tcpClient(port);
            socket.write(httpPost(`{"command":"open","path":"/tmp/kelpi-exploit-probe.md"}\n`));
            const result = await readAll(socket);

            expect(result.eof).toBe(true);
            expect(result.text).toBe('');
            expect(rec.calls).toHaveLength(0);
            expect(refusals).toEqual(['not-a-frame']);
        });

        it('ends a browser request at its request line, so even a body holding the secret is never read', async () => {
            const { rec, port } = await tcpServer();
            const socket = await tcpClient(port);
            // The request line alone, as a browser's first segment would carry it.
            socket.write('POST / HTTP/1.1\r\n');
            const result = await readAll(socket);
            expect(result.eof).toBe(true);
            expect(socket.destroyed || socket.readableEnded).toBe(true);

            // And in one flight with a body that knows the secret: still nothing dispatched.
            const again = await tcpClient(port);
            again.write(httpPost(`${AUTH}{"command":"open","path":"/tmp/kelpi-exploit-probe.md"}\n`));
            expect((await readAll(again)).text).toBe('');
            expect(rec.calls).toHaveLength(0);
        });

        it('refuses a command sent without the secret, answering why, and dispatches nothing', async () => {
            const refusals: ControlRefusal[] = [];
            const { rec, port } = await tcpServer({ onRefused: (reason) => refusals.push(reason) });

            const asking = await tcpClient(port);
            asking.write('{"command":"ping"}\n');
            const answered = await readAll(asking);
            expect(answered.eof).toBe(true);
            expect(JSON.parse(answered.text)).toEqual({ ok: false, error: 'missing or wrong secret on the TCP control route', code: 'unauthorized' });

            // A fire-and-forget verb (a hook, `pane-send`'s cousins) is refused the same way.
            const typing = await tcpClient(port);
            typing.write(`{"command":"stop","pane_id":"${PANE}"}\n{"command":"ping"}\n`);
            await readAll(typing);

            expect(rec.calls).toHaveLength(0);
            expect(refusals).toEqual(['unauthorized', 'unauthorized']);
        });

        it('refuses a wrong secret, a missing one and one of the wrong type', async () => {
            const { rec, port } = await tcpServer();
            const wrong = generateControlSecret();
            for (const first of [
                controlAuthLine(wrong),
                '{"command":"auth"}\n',
                '{"command":"auth","secret":42}\n',
                `{"command":"auth","secret":"${SECRET.slice(0, 63)}"}\n`,
                `{"command":"auth","secret":"${SECRET}x"}\n`
            ]) {
                const socket = await tcpClient(port);
                socket.write(`${first}{"command":"ping"}\n`);
                const result = await readAll(socket);
                expect(JSON.parse(result.text)).toMatchObject({ ok: false, code: 'unauthorized' });
            }
            expect(rec.calls).toHaveLength(0);
        });

        it('refuses every caller when no secret is configured, the right-looking one included', async () => {
            const { rec, port } = await tcpServer({ secret: null });
            const socket = await tcpClient(port);
            socket.write(`${AUTH}{"command":"ping"}\n`);
            expect(JSON.parse((await readAll(socket)).text)).toMatchObject({ ok: false, code: 'unauthorized' });
            expect(rec.calls).toHaveLength(0);
        });

        it('serves a caller that authenticates, across chunks and with several lines', async () => {
            const { rec, port } = await tcpServer();
            const socket = await tcpClient(port);
            // The auth line split across writes, then a fire-and-forget verb and a request.
            socket.write(AUTH.slice(0, 20));
            await delay(20);
            socket.write(`${AUTH.slice(20)}{"command":"stop","pane_id":"${PANE}"}\n`);
            await delay(20);
            socket.write('{"command":"ping"}\n');
            const result = await readAll(socket);
            expect(JSON.parse(result.text)).toEqual({ ok: true, command: 'ping' });
            expect(rec.calls.map((call) => call.message.command)).toEqual(['stop', 'ping']);
        });

        it('closes an authenticated connection at the first line that is not a frame', async () => {
            const { rec, port } = await tcpServer();
            const socket = await tcpClient(port);
            socket.write(`${AUTH}{"command":"stop","pane_id":"${PANE}"}\nGET / HTTP/1.1\n{"command":"ping"}\n`);
            const result = await readAll(socket);
            expect(result.eof).toBe(true);
            expect(result.text).toBe('');
            expect(rec.calls.map((call) => call.message.command)).toEqual(['stop']);
        });

        it('still drops an unknown but readable command after auth without closing', async () => {
            const { rec, port } = await tcpServer();
            const socket = await tcpClient(port);
            socket.write(`${AUTH}{"command":"no-such-verb"}\n${AUTH}{"command":"ping"}\n`);
            const result = await readAll(socket);
            expect(JSON.parse(result.text)).toEqual({ ok: true, command: 'ping' });
            expect(rec.calls.map((call) => call.message.command)).toEqual(['ping']);
        });

        it('drops a caller that sends too much before authenticating, or nothing in time', async () => {
            const refusals: ControlRefusal[] = [];
            const { port } = await tcpServer({ onRefused: (reason) => refusals.push(reason), preAuthTimeoutMs: 150 });
            const flooding = await tcpClient(port);
            flooding.write(`{"command":"auth","secret":"${'a'.repeat(8192)}`);
            expect((await readAll(flooding)).eof).toBe(true);

            const idle = await tcpClient(port);
            expect((await readAll(idle, 2000)).eof).toBe(true);
            expect(refusals).toEqual(['oversized', 'timeout']);
        });

        it('reads the secret through a getter, so a new one applies to the next connection', async () => {
            let current = SECRET;
            const rec = recorder();
            const server = createControlServer({ socketPath, dispatcher: rec.dispatcher, staleProbeTimeoutMs: 250, tcpPort: 0, tcpSecret: () => current });
            servers.push(server);
            await server.start();
            const port = server.tcpPort as number;

            current = generateControlSecret();
            const stale = await tcpClient(port);
            stale.write(`${AUTH}{"command":"ping"}\n`);
            expect(JSON.parse((await readAll(stale)).text)).toMatchObject({ ok: false, code: 'unauthorized' });

            const fresh = await tcpClient(port);
            fresh.write(`${controlAuthLine(current)}{"command":"ping"}\n`);
            expect(JSON.parse((await readAll(fresh)).text)).toEqual({ ok: true, command: 'ping' });
        });

        it('never asks the unix socket for it, and ignores an auth line sent there', async () => {
            const { rec } = await tcpServer();
            const unix = await client();
            unix.write(`${controlAuthLine(generateControlSecret())}{"command":"ping"}\n`);
            expect(JSON.parse((await readAll(unix)).text)).toEqual({ ok: true, command: 'ping' });
            expect(rec.calls.map((call) => call.message.command)).toEqual(['ping']);
        });

        it('judges the first line: right secret, wrong or absent secret, not a frame', () => {
            expect(judgeAuthLine(AUTH, SECRET)).toBe('ok');
            expect(judgeAuthLine(`  ${AUTH.trim()}  `, SECRET)).toBe('ok');
            expect(judgeAuthLine(controlAuthLine(generateControlSecret()), SECRET)).toBe('unauthorized');
            expect(judgeAuthLine('{"command":"ping"}', SECRET)).toBe('unauthorized');
            expect(judgeAuthLine(AUTH, undefined)).toBe('unauthorized');
            expect(judgeAuthLine(AUTH, '')).toBe('unauthorized');
            expect(judgeAuthLine('POST / HTTP/1.1', SECRET)).toBe('not-a-frame');
            expect(judgeAuthLine('Content-Type: text/plain', SECRET)).toBe('not-a-frame');
            expect(judgeAuthLine('["auth"]', SECRET)).toBe('not-a-frame');
            expect(judgeAuthLine('"auth"', SECRET)).toBe('not-a-frame');
        });
    });

    it('refuses a non-loopback TCP host', () => {
        expect(() =>
            createControlServer({ socketPath, tcpPort: 0, tcpHost: '0.0.0.0', dispatcher: () => undefined })
        ).toThrow(/loopback-only/);
    });

    it('refuses to start when a live daemon already answers ping on the socket', async () => {
        const first = await startServer(recorder().dispatcher);
        expect(first.running).toBe(true);

        const second = createControlServer({ socketPath, dispatcher: () => undefined, staleProbeTimeoutMs: 500 });
        servers.push(second);
        await expect(second.start()).rejects.toBeInstanceOf(ControlSocketBusyError);
        expect(second.running).toBe(false);

        // The incumbent still owns the socket.
        const socket = await client();
        socket.write('{"command":"ping"}\n');
        const result = await readAll(socket);
        expect(result.eof).toBe(true);
    });

    it('unlinks a stale socket file and binds over it', async () => {
        fs.writeFileSync(socketPath, 'not a socket');
        const rec = recorder();
        await startServer(rec.dispatcher);

        const socket = await client();
        socket.write('{"command":"ping"}\n');
        const result = await readAll(socket);
        expect(result.eof).toBe(true);
        expect(rec.calls).toHaveLength(1);
    });

    it('takes over a socket whose owner accepts but never answers ping', async () => {
        const squatter = net.createServer((connection) => connection.destroy());
        await new Promise<void>((resolve) => squatter.listen({ path: socketPath }, resolve));

        const rec = recorder();
        await startServer(rec.dispatcher);

        const socket = await client();
        socket.write('{"command":"ping"}\n');
        const result = await readAll(socket);
        expect(result.eof).toBe(true);
        expect(rec.calls).toHaveLength(1);

        // Closed last: libuv unlinks a pipe's path on close, which would take our socket
        // file with it if the squatter went away mid-test.
        await new Promise<void>((resolve) => squatter.close(() => resolve()));
    });

    it('unlinks the socket on stop, but only the one it bound', async () => {
        const server = await startServer(recorder().dispatcher);
        expect(fs.existsSync(socketPath)).toBe(true);
        await server.stop();
        expect(fs.existsSync(socketPath)).toBe(false);

        // A second stop of a server that never bound must not delete someone else's file.
        fs.writeFileSync(socketPath, 'someone else');
        const idle = createControlServer({ socketPath, dispatcher: () => undefined });
        await idle.stop();
        expect(fs.existsSync(socketPath)).toBe(true);
    });

    it('drops connections and stops listening on stop()', async () => {
        const server = await startServer(recorder().dispatcher);
        const socket = await client();
        expect(server.connections).toBe(1);
        const clientClosed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
        await server.stop();
        expect(server.connections).toBe(0);
        await clientClosed; // the peer's FD went away with the listener
        expect(socket.destroyed).toBe(true);
        await expect(connect({ path: socketPath })).rejects.toBeTruthy();
    });
});

/** A recorder whose ping reply carries version fields (used by the first test). */
function recorderWith(calls: Recorded[]): ControlDispatcher {
    return (message, reply) => {
        calls.push({ message, reply });
        if (reply !== null) {
            reply.send({ ok: true, version: '9.9.9', build: '42', pid: process.pid });
            reply.close();
        }
    };
}

describe('dispatchWireLine policy', () => {
    it('reports handler throws instead of propagating them', () => {
        const errors: string[] = [];
        dispatchWireLine(`{"command":"start","pane_id":"${PANE}"}`, {
            dispatcher: () => {
                throw new Error('handler exploded');
            },
            allocateReply: () => {
                throw new Error('must not allocate a handle for a fire-and-forget command');
            },
            onError: (error, context) => errors.push(`${context}: ${error.message}`)
        });
        expect(errors).toEqual(['dispatch start: handler exploded']);
    });

    it('never allocates a handle for an undecodable line', () => {
        let allocations = 0;
        dispatchWireLine('{"command":', {
            dispatcher: () => {
                throw new Error('must not dispatch');
            },
            allocateReply: () => {
                allocations += 1;
                throw new Error('unreachable');
            }
        });
        expect(allocations).toBe(0);
    });
});
