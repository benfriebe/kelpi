/**
 * Transport selection and failure rendering (cli.md §5.4/§5.5).
 *
 * The `Error:`/`Repair:` pairs are what a user sees when the CLI cannot reach Kelpi, and they
 * are quoted in issue threads, so they are pinned verbatim. Transport selection matters just
 * as much: a malformed `tcp:` value must fall back to the Unix socket SILENTLY rather than
 * erroring, which is what keeps a typo in a dev container from breaking every hook fire.
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { setEnv } from './env.js';
import { resetIO, setIO } from './io.js';
import {
    describeTransportFailure,
    isLoopbackHost,
    printTransportFailure,
    resolveControlSecret,
    resolveTransport,
    sendJSON,
    sendJSONAndReadReply,
    setLastTransportFailure,
    setTransport,
    streamJSON,
    takeLastTransportFailure,
    UNIX_SOCKET_PATH
} from './transport.js';

/**
 * A HOME with no run dir in it. A TCP test that left HOME unset would have the CLI look for the
 * control secret in the developer's real run dir (wire-protocol.md §1.3); this keeps it out.
 */
const EMPTY_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kelpi-transport-home-'));

afterEach(() => {
    vi.restoreAllMocks();
    resetIO();
    setLastTransportFailure(null);
    setEnv(process.env);
    setTransport(resolveTransport(process.env));
});

describe('resolveTransport', () => {
    it('defaults to the hardcoded unix socket', () => {
        expect(resolveTransport({})).toEqual({ kind: 'unix', path: UNIX_SOCKET_PATH });
        expect(resolveTransport({ KELPI_SOCKET: '' })).toEqual({ kind: 'unix', path: UNIX_SOCKET_PATH });
        expect(resolveTransport({ KELPI_SOCKET: '/tmp/other.sock' })).toEqual({ kind: 'unix', path: UNIX_SOCKET_PATH });
        // The Swift app's variable means nothing to this CLI: the two apps do not share a wire.
        expect(resolveTransport({ NEX_SOCKET: 'tcp:127.0.0.1:2' })).toEqual({ kind: 'unix', path: UNIX_SOCKET_PATH });
    });

    it('parses tcp:<host>:<port>', () => {
        expect(resolveTransport({ KELPI_SOCKET: 'tcp:127.0.0.1:19400' })).toEqual({
            kind: 'tcp',
            host: '127.0.0.1',
            port: 19400
        });
        expect(resolveTransport({ KELPI_SOCKET: 'tcp:host.docker.internal:19400' })).toEqual({
            kind: 'tcp',
            host: 'host.docker.internal',
            port: 19400
        });
    });

    it.each([
        ['tcp:'],
        ['tcp:host'],
        ['tcp:host:'],
        ['tcp::19400'],
        ['tcp:host:notaport'],
        ['tcp:host:99999'],
        // The host may not contain a colon: the split takes the FIRST colon only.
        ['tcp:host:12:34']
    ])('falls back to the unix socket for %j', (value) => {
        expect(resolveTransport({ KELPI_SOCKET: value })).toEqual({ kind: 'unix', path: UNIX_SOCKET_PATH });
    });
});

describe('KELPI_REQUIRE_SOCKET (the sandbox-harness guard)', () => {
    it('refuses to dial the default unix socket when set and KELPI_SOCKET is absent', async () => {
        setEnv({ KELPI_REQUIRE_SOCKET: '1' });
        setTransport({ kind: 'unix', path: UNIX_SOCKET_PATH });
        const reply = await sendJSONAndReadReply({ command: 'ping' });
        expect(reply).toBeNull();
        expect(takeLastTransportFailure()).toEqual({ kind: 'requiredSocketUnmet', raw: undefined });
    });

    it('refuses when the silent tcp fallback fired (the stale-NEX_SOCKET shape), quoting the value', async () => {
        // The 2026-08-31 wipe: the harness exported a route under the pre-rename name, the
        // resolver saw nothing, and every call silently addressed the live daemon. Under the
        // guard the same environment must refuse instead.
        const stale = { KELPI_REQUIRE_SOCKET: '1', KELPI_SOCKET: 'tcp:host:notaport' };
        setEnv(stale);
        setTransport(resolveTransport(stale));
        const reply = await sendJSONAndReadReply({ command: 'ping' });
        expect(reply).toBeNull();
        expect(takeLastTransportFailure()).toEqual({ kind: 'requiredSocketUnmet', raw: 'tcp:host:notaport' });
    });

    it('leaves a well-formed tcp route alone — the guard gates the fallback, not the dial', async () => {
        // Port 1 on loopback: nothing listens, so a REAL dial happens and fails as a tcp
        // connect error — proof the guard did not intercept a valid route.
        const routed = { KELPI_REQUIRE_SOCKET: '1', KELPI_SOCKET: 'tcp:127.0.0.1:1', KELPI_ROUTE_RETRY_MS: '0' };
        setEnv(routed);
        setTransport(resolveTransport(routed));
        const reply = await sendJSONAndReadReply({ command: 'ping' });
        expect(reply).toBeNull();
        expect(takeLastTransportFailure()?.kind).toBe('tcpConnectFailed');
    });

    it('waits out a pane route that is briefly closed, as while one daemon hands off to the next', async () => {
        // Find a free port, leave it closed, and only start listening part-way through the retry.
        const probe = net.createServer();
        await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
        const port = (probe.address() as net.AddressInfo).port;
        await new Promise<void>((resolve) => probe.close(() => resolve()));
        const routed = {
            HOME: EMPTY_HOME,
            KELPI_SOCKET: `tcp:127.0.0.1:${String(port)}`,
            KELPI_PANE_ID: 'AAAAAAAA-0000-4000-8000-000000000001',
            KELPI_ROUTE_RETRY_MS: '3000'
        };
        setEnv(routed);
        setTransport(resolveTransport(routed));
        const successor = net.createServer((socket) => {
            socket.on('data', () => socket.end('{"ok":true}\n'));
        });
        const listening = new Promise<void>((resolve) =>
            setTimeout(() => successor.listen(port, '127.0.0.1', resolve), 600)
        );
        const reply = await sendJSONAndReadReply({ command: 'ping' });
        await listening;
        await new Promise<void>((resolve) => successor.close(() => resolve()));
        expect(reply).toContain('"ok":true');
    });
});

describe('the pane-route retry for a built-in command', () => {
    it('sleeps a full step and dials once more after the window runs out, as it always did', async () => {
        // Window 100 ms: one refused dial, the full 200 ms step, then the dial after the window.
        setEnv({ KELPI_PANE_ID: 'AAAAAAAA-0000-4000-8000-000000000001', KELPI_ROUTE_RETRY_MS: '100' });
        setTransport({ kind: 'tcp', host: '127.0.0.1', port: 1 });
        const dial = vi.spyOn(net, 'createConnection');
        const started = Date.now();
        const reply = await sendJSONAndReadReply({ command: 'ping' });
        const elapsed = Date.now() - started;
        expect(reply).toBeNull();
        expect(dial).toHaveBeenCalledTimes(2);
        expect(elapsed).toBeGreaterThanOrEqual(190);
        expect(elapsed).toBeLessThan(2000);
        expect(takeLastTransportFailure()?.kind).toBe('tcpConnectFailed');
    });
});

describe('the deadlineMs read option (a wall-clock bound)', () => {
    it('destroys the socket and returns what arrived when a peer trickles bytes past it', async () => {
        // One byte every 100 ms restarts the 5 s inactivity timeout forever; only the deadline ends it.
        let closedAfterMs = -1;
        const server = net.createServer((socket) => {
            const accepted = Date.now();
            const drip = setInterval(() => socket.write('.'), 100);
            socket.on('error', () => undefined);
            socket.on('close', () => {
                clearInterval(drip);
                closedAfterMs = Date.now() - accepted;
            });
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        setTransport({ kind: 'tcp', host: '127.0.0.1', port: (server.address() as net.AddressInfo).port });
        setEnv({ HOME: EMPTY_HOME });
        const started = Date.now();
        const reply = await sendJSONAndReadReply({ command: 'ping' }, { timeoutSeconds: 5, deadlineMs: 1000 });
        const elapsed = Date.now() - started;
        await vi.waitFor(() => expect(closedAfterMs).toBeGreaterThanOrEqual(0));
        await new Promise<void>((resolve) => server.close(() => resolve()));
        expect(elapsed).toBeGreaterThanOrEqual(950);
        expect(elapsed).toBeLessThan(2000);
        expect(closedAfterMs).toBeLessThan(2000);
        expect(reply).toMatch(/^\.+$/);
        expect(takeLastTransportFailure()).toBeNull();
    });

    it('destroys a connect that never completes and reports it as a timed-out connect', async () => {
        // A socket that never connects stands in for a blackholed route, which a test cannot make portably.
        const stalled = new net.Socket();
        vi.spyOn(net, 'createConnection').mockReturnValue(stalled);
        setTransport({ kind: 'tcp', host: '127.0.0.1', port: 9 });
        setEnv({});
        const started = Date.now();
        const reply = await sendJSONAndReadReply({ command: 'ping' }, { timeoutSeconds: 5, deadlineMs: 200 });
        expect(Date.now() - started).toBeLessThan(2000);
        expect(reply).toBeNull();
        expect(stalled.destroyed).toBe(true);
        expect(takeLastTransportFailure()).toMatchObject({ kind: 'tcpConnectFailed', host: '127.0.0.1', port: 9, errno: os.constants.errno.ETIMEDOUT });
    });

    it('also ends a pane-route retry at the deadline', async () => {
        const routed = { KELPI_PANE_ID: 'AAAAAAAA-0000-4000-8000-000000000001', KELPI_ROUTE_RETRY_MS: '5000' };
        setEnv(routed);
        setTransport({ kind: 'tcp', host: '127.0.0.1', port: 1 });
        const started = Date.now();
        const reply = await sendJSONAndReadReply({ command: 'ping' }, { deadlineMs: 300 });
        expect(Date.now() - started).toBeLessThan(2000);
        expect(reply).toBeNull();
        expect(takeLastTransportFailure()?.kind).toBe('tcpConnectFailed');
    });
});

// ── the control secret (wire-protocol.md §1.3, cli.md §5.1) ────────────────────────────

const SECRET = 'a1'.repeat(32);
const OTHER = 'b2'.repeat(32);
const TCP = { kind: 'tcp', host: '127.0.0.1', port: 52017 } as const;

/** A run dir holding `secret` as its control.secret. */
function runDirWith(secret: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kelpi-transport-run-'));
    fs.writeFileSync(path.join(dir, 'control.secret'), `${secret}\n`, { mode: 0o600 });
    return dir;
}

/** A fake TCP control route recording every line, answering each connection with `answer`. */
async function fakeRoute(answer: string): Promise<{ readonly port: number; readonly lines: string[]; close(): Promise<void> }> {
    const lines: string[] = [];
    const server = net.createServer((socket) => {
        let pending = '';
        socket.on('error', () => undefined);
        socket.on('data', (chunk) => {
            pending += chunk.toString('utf8');
            for (let index = pending.indexOf('\n'); index >= 0; index = pending.indexOf('\n')) {
                lines.push(pending.slice(0, index));
                pending = pending.slice(index + 1);
            }
            if (lines.some((line) => !line.includes('"auth"'))) socket.end(answer);
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
        port: (server.address() as net.AddressInfo).port,
        lines,
        close: () => new Promise<void>((resolve) => server.close(() => resolve()))
    };
}

describe('resolveControlSecret', () => {
    it('takes KELPI_SOCKET_SECRET first, trimmed, even beside a readable file', () => {
        const runDir = runDirWith(OTHER);
        expect(resolveControlSecret({ KELPI_SOCKET_SECRET: ` ${SECRET}\n`, KELPID_RUN_DIR: runDir }, TCP)).toEqual({ secret: SECRET, source: { kind: 'env' } });
    });

    it('falls back to the run dir file for a loopback route (a pane from before secrets, a plain terminal)', () => {
        const runDir = runDirWith(SECRET);
        expect(resolveControlSecret({ KELPID_RUN_DIR: runDir }, TCP)).toEqual({ secret: SECRET, source: { kind: 'file', path: path.join(runDir, 'control.secret') } });
        expect(resolveControlSecret({ KELPID_RUN_DIR: runDir, KELPI_SOCKET_SECRET: '' }, { ...TCP, host: 'localhost' }).secret).toBe(SECRET);
    });

    it('finds the default run dir under HOME, as the daemon does on each platform', () => {
        const read: string[] = [];
        const lookup = resolveControlSecret({}, TCP, { platform: 'darwin', home: '/Users/synthetic', readFile: (file) => { read.push(file); return `${SECRET}\n`; } });
        expect(read).toEqual(['/Users/synthetic/Library/Application Support/kelpid/run/control.secret']);
        expect(lookup.secret).toBe(SECRET);
        const linux = resolveControlSecret({ XDG_RUNTIME_DIR: '/run/user/1000' }, TCP, { platform: 'linux', home: '/home/synthetic', readFile: (file) => (file === '/run/user/1000/kelpid/control.secret' ? SECRET : null) });
        expect(linux.secret).toBe(SECRET);
    });

    it('never reads the file for a remote route, which must bring its own secret', () => {
        const runDir = runDirWith(SECRET);
        const readFile = vi.fn(() => SECRET);
        expect(resolveControlSecret({ KELPID_RUN_DIR: runDir }, { kind: 'tcp', host: 'host.docker.internal', port: 19400 }, { readFile })).toEqual({ secret: undefined, source: { kind: 'none', path: null } });
        expect(readFile).not.toHaveBeenCalled();
        expect(resolveControlSecret({ KELPI_SOCKET_SECRET: SECRET }, { kind: 'tcp', host: 'host.docker.internal', port: 19400 }).secret).toBe(SECRET);
    });

    it('under KELPI_REQUIRE_SOCKET reads only an explicit KELPID_RUN_DIR, never the live default', () => {
        const readFile = vi.fn(() => SECRET);
        expect(resolveControlSecret({ KELPI_REQUIRE_SOCKET: '1' }, TCP, { platform: 'darwin', home: '/Users/synthetic', readFile })).toEqual({ secret: undefined, source: { kind: 'none', path: null } });
        expect(readFile).not.toHaveBeenCalled();
        const runDir = runDirWith(SECRET);
        expect(resolveControlSecret({ KELPI_REQUIRE_SOCKET: '1', KELPID_RUN_DIR: runDir }, TCP).secret).toBe(SECRET);
    });

    it('says which file it looked for when it is missing or malformed', () => {
        const runDir = runDirWith('not-a-secret');
        expect(resolveControlSecret({ KELPID_RUN_DIR: runDir }, TCP)).toEqual({ secret: undefined, source: { kind: 'none', path: path.join(runDir, 'control.secret') } });
        expect(resolveControlSecret({ KELPID_RUN_DIR: path.join(runDir, 'gone') }, TCP).secret).toBeUndefined();
        expect(resolveControlSecret({ KELPI_SOCKET_SECRET: SECRET }, { kind: 'unix', path: UNIX_SOCKET_PATH }).secret).toBeUndefined();
    });

    it('treats 127.0.0.0/8, localhost and ::1 as loopback, and nothing else', () => {
        for (const host of ['127.0.0.1', '127.1.2.3', 'localhost', '::1', '[::1]']) expect(isLoopbackHost(host)).toBe(true);
        for (const host of ['host.docker.internal', '10.0.0.2', '0.0.0.0', '127.0.0.1.example.invalid', '']) expect(isLoopbackHost(host)).toBe(false);
    });
});

describe('a TCP connection presents the secret first', () => {
    it('writes the auth line ahead of a request, and reads the reply as before', async () => {
        const route = await fakeRoute('{"ok":true,"pid":4242}\n');
        try {
            setEnv({ HOME: EMPTY_HOME, KELPI_SOCKET_SECRET: SECRET });
            setTransport({ kind: 'tcp', host: '127.0.0.1', port: route.port });
            expect(await sendJSONAndReadReply({ command: 'ping' })).toBe('{"ok":true,"pid":4242}\n');
            expect(route.lines).toEqual([`{"command":"auth","secret":"${SECRET}"}`, '{"command":"ping"}']);
        } finally {
            await route.close();
        }
    });

    it('writes it ahead of a fire-and-forget line too (an agent hook)', async () => {
        const route = await fakeRoute('');
        try {
            setEnv({ HOME: EMPTY_HOME, KELPID_RUN_DIR: runDirWith(SECRET) });
            setTransport({ kind: 'tcp', host: '127.0.0.1', port: route.port });
            await sendJSON({ command: 'stop', pane_id: 'AAAAAAAA-0000-4000-8000-000000000001' });
            await vi.waitFor(() => expect(route.lines).toHaveLength(2));
            expect(route.lines[0]).toBe(`{"command":"auth","secret":"${SECRET}"}`);
            expect(JSON.parse(route.lines[1] ?? '')).toMatchObject({ command: 'stop' });
        } finally {
            await route.close();
        }
    });

    it('sends no auth line when it has nothing to present, and never one over the unix socket', async () => {
        const route = await fakeRoute('{"ok":true}\n');
        try {
            setEnv({ HOME: EMPTY_HOME });
            setTransport({ kind: 'tcp', host: '127.0.0.1', port: route.port });
            await sendJSONAndReadReply({ command: 'ping' });
            expect(route.lines).toEqual(['{"command":"ping"}']);
        } finally {
            await route.close();
        }
    });

    it('turns a refusal into tcpAuthRefused, saying where the secret came from', async () => {
        const refusal = '{"ok":false,"error":"missing or wrong secret on the TCP control route","code":"unauthorized"}\n';
        const route = await fakeRoute(refusal);
        try {
            setTransport({ kind: 'tcp', host: '127.0.0.1', port: route.port });
            setEnv({ HOME: EMPTY_HOME, KELPI_SOCKET_SECRET: OTHER });
            expect(await sendJSONAndReadReply({ command: 'pane-list' })).toBeNull();
            expect(takeLastTransportFailure()).toEqual({ kind: 'tcpAuthRefused', host: '127.0.0.1', port: route.port, source: { kind: 'env' } });

            const runDir = runDirWith(OTHER);
            setEnv({ HOME: EMPTY_HOME, KELPID_RUN_DIR: runDir });
            expect(await sendJSONAndReadReply({ command: 'pane-list' })).toBeNull();
            expect(takeLastTransportFailure()).toMatchObject({ kind: 'tcpAuthRefused', source: { kind: 'file', path: path.join(runDir, 'control.secret') } });

            // A stream (`web console --follow`) is refused the same way, not handed the line.
            const seen: string[] = [];
            expect(await streamJSON({ command: 'web-console', follow: true }, (line) => seen.push(line))).toBe('failed');
            expect(seen).toEqual([]);
            expect(takeLastTransportFailure()?.kind).toBe('tcpAuthRefused');
        } finally {
            await route.close();
        }
    });

    it('leaves an ordinary failure reply alone', async () => {
        const route = await fakeRoute('{"ok":false,"error":"no pane matches \'x\'"}\n');
        try {
            setEnv({ HOME: EMPTY_HOME, KELPI_SOCKET_SECRET: SECRET });
            setTransport({ kind: 'tcp', host: '127.0.0.1', port: route.port });
            expect(await sendJSONAndReadReply({ command: 'pane-close' })).toContain('no pane matches');
            expect(takeLastTransportFailure()).toBeNull();
        } finally {
            await route.close();
        }
    });
});

describe('describeTransportFailure', () => {
    it('names a refused secret as such, never as a timeout, with a repair for each source', () => {
        const [line, fromEnv] = describeTransportFailure({ kind: 'tcpAuthRefused', host: '127.0.0.1', port: 52017, source: { kind: 'env' } }, 'kelpi pane list');
        expect(line).toBe('kelpi pane list: Kelpi at 127.0.0.1:52017 refused the connection: missing or wrong control secret.');
        expect(fromEnv).toContain('KELPI_SOCKET_SECRET is set but is not this daemon');
        const [, fromFile] = describeTransportFailure({ kind: 'tcpAuthRefused', host: '127.0.0.1', port: 1, source: { kind: 'file', path: '/r/control.secret' } }, 'kelpi doctor');
        expect(fromFile).toContain('/r/control.secret');
        const [, missing] = describeTransportFailure({ kind: 'tcpAuthRefused', host: '127.0.0.1', port: 1, source: { kind: 'none', path: '/r/control.secret' } }, 'kelpi doctor');
        expect(missing).toContain('KELPI_SOCKET_SECRET is unset and /r/control.secret could not be read');
        const [, remote] = describeTransportFailure({ kind: 'tcpAuthRefused', host: 'host.docker.internal', port: 1, source: { kind: 'none', path: null } }, 'kelpi doctor');
        expect(remote).toContain('set KELPI_SOCKET_SECRET');
        // The repair never quotes a secret, whatever the source.
        for (const text of [line, fromEnv, fromFile, missing, remote]) expect(text).not.toMatch(/[0-9a-f]{64}/);
    });

    it('explains the harness guard and names both env vars', () => {
        const [line, repair] = describeTransportFailure(
            { kind: 'requiredSocketUnmet', raw: undefined },
            'kelpi workspace delete'
        );
        expect(line).toBe(
            `kelpi workspace delete: KELPI_REQUIRE_SOCKET is set but KELPI_SOCKET names no tcp route (value: (unset)) — refusing to dial the default socket ${UNIX_SOCKET_PATH}.`
        );
        expect(repair).toContain('sandbox');
        const [quoted] = describeTransportFailure(
            { kind: 'requiredSocketUnmet', raw: 'tcp:host:notaport' },
            'kelpi pane list'
        );
        expect(quoted).toContain('"tcp:host:notaport"');
    });

    it('names the missing socket and points at the app', () => {
        const [line, repair] = describeTransportFailure(
            { kind: 'unixSocketMissing', path: '/tmp/kelpi.sock' },
            'kelpi pane close'
        );
        expect(line).toBe('kelpi pane close: cannot reach Kelpi — socket /tmp/kelpi.sock does not exist.');
        expect(repair).toBe(
            'Is Kelpi running? Launch the app, then retry. If Kelpi is running but using TCP, set KELPI_SOCKET=tcp:<host>:<port>.'
        );
    });

    it('calls out a stale socket file separately from a missing one', () => {
        const [line] = describeTransportFailure({ kind: 'unixConnectRefused', path: '/tmp/nex.sock' }, 'kelpi doctor');
        expect(line).toContain('exists but connect was refused');
        expect(line).toContain('stale socket from a previous crash');
    });

    it('quotes the host for a resolve failure and the port for a connect failure', () => {
        const [resolveLine, resolveRepair] = describeTransportFailure(
            { kind: 'tcpResolveFailed', host: 'host.docker.internal' },
            'kelpi pane list'
        );
        expect(resolveLine).toBe('kelpi pane list: cannot resolve host "host.docker.internal" (from KELPI_SOCKET).');
        expect(resolveRepair).toContain('tcp:host.docker.internal:<port>');

        const [connectLine, connectRepair] = describeTransportFailure(
            { kind: 'tcpConnectFailed', host: '127.0.0.1', port: 19400, errno: 61, message: 'Connection refused' },
            'kelpi pane list'
        );
        expect(connectLine).toBe('kelpi pane list: TCP connect to 127.0.0.1:19400 failed (errno 61: Connection refused).');
        expect(connectRepair).toContain('`tcp-port = 19400`');
    });

    it('attributes an empty reply to the WIRE command, not the CLI label', () => {
        const [line] = describeTransportFailure({ kind: 'emptyReply', command: 'pane-list' }, 'kelpi pane list');
        expect(line).toBe(
            'kelpi pane list: no response from Kelpi for `pane-list` (connected, then peer closed before replying).'
        );
    });
});

describe('printTransportFailure', () => {
    it('prints Error + Repair for request/response commands', () => {
        const err: string[] = [];
        setIO({ out: () => undefined, err: (text) => err.push(text) });
        setLastTransportFailure({ kind: 'unixSocketMissing', path: '/tmp/kelpi.sock' });
        printTransportFailure('kelpi pane list');
        expect(err.join('').split('\n')[0]?.startsWith('Error: ')).toBe(true);
        expect(err.join('')).toContain('\nRepair: ');
    });

    it('switches the prefix to Warning for fire-and-forget commands', () => {
        const err: string[] = [];
        setIO({ out: () => undefined, err: (text) => err.push(text) });
        setLastTransportFailure({ kind: 'unixSocketMissing', path: '/tmp/kelpi.sock' });
        printTransportFailure('kelpi event stop', { fireAndForget: true });
        expect(err.join('').startsWith('Warning: ')).toBe(true);
    });

    it('degrades to one line when nothing was captured', () => {
        const err: string[] = [];
        setIO({ out: () => undefined, err: (text) => err.push(text) });
        setLastTransportFailure(null);
        printTransportFailure('kelpi pane list');
        expect(err.join('')).toBe('kelpi pane list: transport failure (no diagnostic captured).\n');
    });
});
