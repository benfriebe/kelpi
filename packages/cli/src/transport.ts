/**
 * The control-socket transport (cli.md §5) — one JSON line out, read-until-EOF back.
 *
 * Transport selection is `KELPI_SOCKET`: absent (or anything not starting with `tcp:`) is the
 * Unix socket `/tmp/kelpi.sock`; `tcp:<host>:<port>` is TCP to a 127.0.0.1-bound listener. A
 * malformed `tcp:` value falls back to the Unix path SILENTLY — that is the shipped behavior
 * and scripts depend on it not being an error. The one exception is `KELPI_REQUIRE_SOCKET`
 * (cli.md §4): when it is set, that fallback becomes a refusal to dial at all, so a sandboxed
 * harness whose route env is missing or misspelled can never reach the live daemon's socket.
 * `/tmp/nex.sock` is the Swift app's and is never
 * dialed: the two apps run side by side, and `kelpid import` is the bridge between them.
 *
 * A TCP route asks for the control secret first (wire-protocol.md §1.3, cli.md §5.1): every TCP
 * connection opens with `{"command":"auth","secret":…}` before its request. The secret comes from
 * `KELPI_SOCKET_SECRET` (every pane carries it beside `KELPI_SOCKET`), else, for a loopback route,
 * from the run dir's `control.secret` (a pane spawned before the daemon had secrets, or a plain
 * terminal). A refusal (`{"ok":false,"code":"unauthorized"}`) is a transport failure of its own,
 * `tcpAuthRefused`, so it never reads as a timeout or an old Kelpi.
 *
 * Failures are classified into `TransportFailure` and stashed in a module global that
 * `printTransportFailure` renders as an `Error:`/`Warning:` + `Repair:` pair. The global is
 * reset at the start of every send so a chained call (doctor's ping, then `ps`; a bulk
 * `workspace delete`) can never surface a stale diagnostic.
 *
 * Three shapes of send:
 *   - fire-and-forget: write, flush, close, exit 0 even when the write never landed;
 *   - request/response: write, then read until EOF with an inactivity timeout that is treated
 *     exactly like Swift's `SO_RCVTIMEO` firing — return what arrived, which the caller reads
 *     as "no reply" and renders as the upgrade-required message;
 *   - streaming (`web console --follow`): no timeout at all, one callback per line, and a
 *     SIGINT that closes the socket so the daemon releases the held reply handle.
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import util from 'node:util';

import { CONTROL_SECRET_ENV, CONTROL_SECRET_FILE, controlAuthLine, isControlSecret, isControlUnauthorizedReply } from '@kelpi/protocol';

import { env, homeDirectory, replyTimeoutSeconds, requireSocketRequested, silentRequested } from './env.js';
import { errLine, exit } from './io.js';
import type { JsonObject } from './json.js';
import { resolveRunDir } from './rundir.js';

export const UNIX_SOCKET_PATH = '/tmp/kelpi.sock';

export type Transport = { readonly kind: 'unix'; readonly path: string } | { readonly kind: 'tcp'; readonly host: string; readonly port: number };

export function resolveTransport(env: NodeJS.ProcessEnv): Transport {
    const raw = env['KELPI_SOCKET'];
    if (raw !== undefined && raw.startsWith('tcp:')) {
        const rest = raw.slice(4);
        const colon = rest.indexOf(':');
        if (colon > 0) {
            const host = rest.slice(0, colon);
            const portText = rest.slice(colon + 1);
            if (/^\d+$/.test(portText)) {
                const port = Number.parseInt(portText, 10);
                if (port >= 0 && port <= 65535) return { kind: 'tcp', host, port };
            }
        }
    }
    return { kind: 'unix', path: UNIX_SOCKET_PATH };
}

let transport: Transport = resolveTransport(process.env);

export function setTransport(next: Transport): void {
    transport = next;
}

export function currentTransport(): Transport {
    return transport;
}

// ── the control secret (wire-protocol.md §1.3) ──────────────────────────────────────

/** Where the secret a TCP connection presents came from; diagnostics say which to fix. */
export type ControlSecretSource =
    | { readonly kind: 'env' }
    | { readonly kind: 'file'; readonly path: string }
    /** Nothing to present. `path` is the file that was looked for, null when none was. */
    | { readonly kind: 'none'; readonly path: string | null };

export interface ControlSecretLookup {
    readonly secret: string | undefined;
    readonly source: ControlSecretSource;
}

export interface ControlSecretDeps {
    readonly platform?: NodeJS.Platform | undefined;
    readonly home?: string | undefined;
    readonly readFile?: ((file: string) => string | null) | undefined;
}

/** A route on this machine: the only kind the run dir's file is ever sent to. */
export function isLoopbackHost(host: string): boolean {
    const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
    return bare === 'localhost' || bare === '::1' || /^127(\.\d{1,3}){3}$/.test(bare);
}

function readFileOrNull(file: string): string | null {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return null;
    }
}

/**
 * The secret a TCP connection opens with. `KELPI_SOCKET_SECRET` wins; otherwise a loopback route
 * reads `<run dir>/control.secret`. Never the file for a remote host (a dev container's
 * `host.docker.internal`), which has no business with this machine's file. Under
 * `KELPI_REQUIRE_SOCKET` the file is read only from an explicit `KELPID_RUN_DIR`: the default run
 * dir belongs to the live app, and a sandbox harness must not touch it.
 */
export function resolveControlSecret(
    environment: NodeJS.ProcessEnv,
    route: Transport,
    deps: ControlSecretDeps = {}
): ControlSecretLookup {
    if (route.kind !== 'tcp') return { secret: undefined, source: { kind: 'none', path: null } };
    const fromEnv = environment[CONTROL_SECRET_ENV]?.trim();
    if (fromEnv !== undefined && fromEnv.length > 0) return { secret: fromEnv, source: { kind: 'env' } };
    if (!isLoopbackHost(route.host)) return { secret: undefined, source: { kind: 'none', path: null } };
    const explicitRunDir = (environment['KELPID_RUN_DIR']?.trim() ?? '') !== '';
    if (environment['KELPI_REQUIRE_SOCKET'] !== undefined && !explicitRunDir) {
        return { secret: undefined, source: { kind: 'none', path: null } };
    }
    const runDir = resolveRunDir(environment, deps.platform ?? process.platform, deps.home ?? homeDirectory());
    const file = path.join(runDir, CONTROL_SECRET_FILE);
    const raw = (deps.readFile ?? readFileOrNull)(file)?.trim();
    if (raw !== undefined && isControlSecret(raw)) return { secret: raw, source: { kind: 'file', path: file } };
    return { secret: undefined, source: { kind: 'none', path: file } };
}

/** What the last TCP connection presented, for a refusal's diagnostic. */
let lastSecretSource: ControlSecretSource = { kind: 'none', path: null };

/** True when this reply is the daemon refusing the connection's secret (first line only). */
function refusedForSecret(reply: string): boolean {
    const newline = reply.indexOf('\n');
    const first = (newline < 0 ? reply : reply.slice(0, newline)).trim();
    if (first.length === 0 || !first.includes('unauthorized')) return false;
    try {
        return isControlUnauthorizedReply(JSON.parse(first));
    } catch {
        return false;
    }
}

function authRefusedFailure(): TransportFailure | null {
    if (transport.kind !== 'tcp') return null;
    return { kind: 'tcpAuthRefused', host: transport.host, port: transport.port, source: lastSecretSource };
}

// ── failure classification ──────────────────────────────────────────────────────────

export type TransportFailure =
    | { readonly kind: 'requiredSocketUnmet'; readonly raw: string | undefined }
    | { readonly kind: 'unixSocketMissing'; readonly path: string }
    | { readonly kind: 'unixConnectRefused'; readonly path: string }
    | { readonly kind: 'unixConnectFailed'; readonly path: string; readonly errno: number; readonly message: string }
    | { readonly kind: 'tcpResolveFailed'; readonly host: string }
    | { readonly kind: 'tcpConnectFailed'; readonly host: string; readonly port: number; readonly errno: number; readonly message: string }
    | { readonly kind: 'createSocketFailed'; readonly errno: number; readonly message: string }
    | { readonly kind: 'emptyReply'; readonly command: string }
    /** The TCP route answered, but refused the control secret (missing or wrong). */
    | { readonly kind: 'tcpAuthRefused'; readonly host: string; readonly port: number; readonly source: ControlSecretSource };

let lastTransportFailure: TransportFailure | null = null;

export function setLastTransportFailure(failure: TransportFailure | null): void {
    lastTransportFailure = failure;
}

export function takeLastTransportFailure(): TransportFailure | null {
    return lastTransportFailure;
}

/** errno name → the positive number and the strerror-ish text the message quotes. */
function errnoNumber(code: string | undefined): number {
    const table = os.constants.errno as unknown as Record<string, number | undefined>;
    return code !== undefined ? (table[code] ?? 0) : 0;
}

function errnoMessage(code: string | undefined): string {
    const number = errnoNumber(code);
    const entry = util.getSystemErrorMap().get(-number) ?? util.getSystemErrorMap().get(number);
    const text = entry?.[1] ?? code ?? 'unknown error';
    return text.length > 0 ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** (error line, repair line) for a failure, attributed to `command`. */
export function describeTransportFailure(failure: TransportFailure, command: string): readonly [string, string] {
    switch (failure.kind) {
        case 'requiredSocketUnmet':
            return [
                `${command}: KELPI_REQUIRE_SOCKET is set but KELPI_SOCKET names no tcp route (value: ${failure.raw === undefined ? '(unset)' : JSON.stringify(failure.raw)}) — refusing to dial the default socket ${UNIX_SOCKET_PATH}.`,
                'This guard keeps sandboxed harnesses off the live daemon. Point KELPI_SOCKET=tcp:127.0.0.1:<port> at the sandbox daemon, or unset KELPI_REQUIRE_SOCKET for a command aimed at the real instance.'
            ];
        case 'unixSocketMissing':
            return [
                `${command}: cannot reach Kelpi — socket ${failure.path} does not exist.`,
                'Is Kelpi running? Launch the app, then retry. If Kelpi is running but using TCP, set KELPI_SOCKET=tcp:<host>:<port>.'
            ];
        case 'unixConnectRefused':
            return [
                `${command}: socket ${failure.path} exists but connect was refused — Kelpi is not listening (likely stale socket from a previous crash).`,
                `Restart Kelpi (panes and workspaces are persisted to ~/Library/Application Support/kelpid/kelpi.db so they will be restored). If the file remains after Kelpi quits, remove it with \`rm ${failure.path}\`.`
            ];
        case 'unixConnectFailed':
            return [
                `${command}: connect to ${failure.path} failed (errno ${String(failure.errno)}: ${failure.message}).`,
                'Run `kelpi doctor` for full IPC diagnostics.'
            ];
        case 'tcpResolveFailed':
            return [
                `${command}: cannot resolve host "${failure.host}" (from KELPI_SOCKET).`,
                'Check the hostname in KELPI_SOCKET. From a dev container the usual value is `tcp:host.docker.internal:<port>`.'
            ];
        case 'tcpConnectFailed':
            return [
                `${command}: TCP connect to ${failure.host}:${String(failure.port)} failed (errno ${String(failure.errno)}: ${failure.message}).`,
                `Confirm Kelpi has \`tcp-port = ${String(failure.port)}\` set in ~/.config/kelpi/config and is running. If you're tunneling, check the SSH reverse tunnel is up.`
            ];
        case 'createSocketFailed':
            return [
                `${command}: socket(2) failed (errno ${String(failure.errno)}: ${failure.message}).`,
                'Process-level failure — check for FD exhaustion. Run `kelpi doctor` for diagnostics.'
            ];
        case 'emptyReply':
            return [
                `${command}: no response from Kelpi for \`${failure.command}\` (connected, then peer closed before replying).`,
                'Likely an older Kelpi that doesn\'t recognise the command, or the app is wedged. Run `kelpi doctor` to confirm. Restart Kelpi if the doctor reports the app pid is responsive but commands hang.'
            ];
        case 'tcpAuthRefused':
            return [
                `${command}: Kelpi at ${failure.host}:${String(failure.port)} refused the connection: missing or wrong control secret.`,
                authRepair(failure.source)
            ];
    }
}

/** What to do about a refused secret, by where it came from. */
function authRepair(source: ControlSecretSource): string {
    const where = '`kelpid status` names the file';
    switch (source.kind) {
        case 'env':
            return `${CONTROL_SECRET_ENV} is set but is not this daemon's secret. In a Kelpi pane, unset it and kelpi reads the run dir's ${CONTROL_SECRET_FILE}; elsewhere, set it to the current contents of the daemon's ${CONTROL_SECRET_FILE} (${where}).`;
        case 'file':
            return `The secret in ${source.path} is not this daemon's. If the daemon uses another run dir, set KELPID_RUN_DIR to it, or ${CONTROL_SECRET_ENV} to its ${CONTROL_SECRET_FILE} (${where}).`;
        case 'none':
            return source.path === null
                ? `No control secret to present: set ${CONTROL_SECRET_ENV} to the contents of the daemon's ${CONTROL_SECRET_FILE} (${where}), or KELPID_RUN_DIR to its run dir.`
                : `No control secret to present: ${CONTROL_SECRET_ENV} is unset and ${source.path} could not be read. Set ${CONTROL_SECRET_ENV} to the contents of the daemon's ${CONTROL_SECRET_FILE} (${where}), or KELPID_RUN_DIR to its run dir.`;
    }
}

/** Two stderr lines: `<Error|Warning>: <line>` then `Repair: <repair>`. */
export function printTransportFailure(command: string, options: { readonly fireAndForget?: boolean } = {}): void {
    const failure = lastTransportFailure;
    if (failure === null) {
        errLine(`${command}: transport failure (no diagnostic captured).`);
        return;
    }
    const [line, repair] = describeTransportFailure(failure, command);
    errLine(`${options.fireAndForget === true ? 'Warning' : 'Error'}: ${line}`);
    errLine(`Repair: ${repair}`);
}

/** `kelpi event …` sets this so hooks never spam a user's terminal (cli.md §5.6). */
let suppressFireAndForgetWarnings = false;

export function setSuppressFireAndForgetWarnings(value: boolean): void {
    suppressFireAndForgetWarnings = value;
}

/** Warn (unless suppressed) and exit **0** — a hook must never fail. */
export function handleFireAndForgetTransportFailure(command: string): never {
    if (!suppressFireAndForgetWarnings && !silentRequested()) {
        printTransportFailure(command, { fireAndForget: true });
    }
    return exit(0);
}

// ── connecting ──────────────────────────────────────────────────────────────────────

interface ConnectOutcome {
    readonly socket?: net.Socket;
    readonly failure?: TransportFailure;
}

function classifyConnectError(error: NodeJS.ErrnoException): TransportFailure {
    const code = error.code;
    if (transport.kind === 'unix') {
        if (code === 'ENOENT') return { kind: 'unixSocketMissing', path: transport.path };
        if (code === 'ECONNREFUSED') return { kind: 'unixConnectRefused', path: transport.path };
        if (code === 'EMFILE' || code === 'ENFILE') {
            return { kind: 'createSocketFailed', errno: errnoNumber(code), message: errnoMessage(code) };
        }
        return { kind: 'unixConnectFailed', path: transport.path, errno: errnoNumber(code), message: errnoMessage(code) };
    }
    const isResolve = error.syscall === 'getaddrinfo' || code === 'ENOTFOUND' || (code !== undefined && code.startsWith('EAI_'));
    if (isResolve) return { kind: 'tcpResolveFailed', host: transport.host };
    if (code === 'EMFILE' || code === 'ENFILE') {
        return { kind: 'createSocketFailed', errno: errnoNumber(code), message: errnoMessage(code) };
    }
    return {
        kind: 'tcpConnectFailed',
        host: transport.host,
        port: transport.port,
        errno: errnoNumber(code),
        message: errnoMessage(code)
    };
}

/**
 * How long a refused pane-route connection keeps being retried. A shell can outlive its daemon
 * (the terminal host, docs/terminal-host.md §10): while one daemon hands off to the next, the
 * pane route's port is briefly closed, and an agent hook fired in that gap would otherwise be
 * lost. Only inside a pane (`KELPI_PANE_ID`), and only a refused TCP connection; everything else
 * fails at once, so a `kelpi` run by hand against a stopped daemon still answers immediately.
 */
export const ROUTE_RETRY_WINDOW_MS = 5000;
const ROUTE_RETRY_STEP_MS = 200;

/** `KELPI_ROUTE_RETRY_MS` overrides the window (0 turns the retry off). */
function routeRetryWindowMs(): number {
    if ((env()['KELPI_PANE_ID']?.trim() ?? '') === '') return 0;
    const raw = env()['KELPI_ROUTE_RETRY_MS']?.trim();
    const parsed = raw === undefined || raw === '' ? Number.NaN : Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : ROUTE_RETRY_WINDOW_MS;
}

/**
 * `deadlineAt` (epoch ms) is a wall-clock bound on the whole connect, retries included. `retry`
 * false dials once, for a line whose loss costs nothing (`kelpi event resume`).
 */
async function connect(deadlineAt?: number, retry = true): Promise<ConnectOutcome> {
    if (!retry) return connectOnce(deadlineAt);
    const deadline = Math.min(Date.now() + routeRetryWindowMs(), deadlineAt ?? Number.POSITIVE_INFINITY);
    for (;;) {
        const outcome = await connectOnce(deadlineAt);
        const refused = outcome.failure?.kind === 'tcpConnectFailed' && outcome.failure.errno === errnoNumber('ECONNREFUSED');
        if (!refused || Date.now() >= deadline) return outcome;
        // Without a caller's deadline this is the pane-route retry as it always was: a full step,
        // then one more dial even when the window has just run out. A deadline clips the step and
        // ends the retry on time.
        const step = deadlineAt === undefined ? ROUTE_RETRY_STEP_MS : Math.min(ROUTE_RETRY_STEP_MS, Math.max(0, deadlineAt - Date.now()));
        await new Promise((resolve) => setTimeout(resolve, step));
        if (deadlineAt !== undefined && Date.now() >= deadlineAt) return outcome;
    }
}

async function connectOnce(deadlineAt?: number): Promise<ConnectOutcome> {
    // The harness guard, enforced at the single choke point every command dials through:
    // under `KELPI_REQUIRE_SOCKET` a unix transport is always the silent fallback having
    // fired (KELPI_SOCKET cannot name a unix path), and dialing it would address whatever
    // live daemon owns /tmp/kelpi.sock — the one thing a sandboxed run must never do.
    if (transport.kind === 'unix' && requireSocketRequested()) {
        return { failure: { kind: 'requiredSocketUnmet', raw: env()['KELPI_SOCKET'] } };
    }
    return new Promise<ConnectOutcome>((resolve) => {
        const socket =
            transport.kind === 'unix'
                ? net.createConnection({ path: transport.path })
                : net.createConnection({ host: transport.host, port: transport.port, family: 4 });
        let stall: NodeJS.Timeout | undefined;
        const onError = (error: NodeJS.ErrnoException): void => {
            clearTimeout(stall);
            socket.destroy();
            resolve({ failure: classifyConnectError(error) });
        };
        // A connect still pending at the deadline (a blackholed route) fails as a timed-out one.
        if (deadlineAt !== undefined) {
            stall = setTimeout(() => {
                onError(Object.assign(new Error('connect timed out'), { code: 'ETIMEDOUT', syscall: 'connect' }));
            }, Math.max(0, deadlineAt - Date.now()));
        }
        socket.once('error', onError);
        socket.once('connect', () => {
            clearTimeout(stall);
            socket.removeListener('error', onError);
            // TCP: the control secret goes first, in the same flight as the request that follows.
            if (transport.kind === 'tcp') {
                const lookup = resolveControlSecret(env(), transport);
                lastSecretSource = lookup.source;
                if (lookup.secret !== undefined) socket.write(controlAuthLine(lookup.secret));
            }
            resolve({ socket });
        });
    });
}

function encode(payload: JsonObject): string {
    return `${JSON.stringify(payload)}\n`;
}

// ── fire and forget ─────────────────────────────────────────────────────────────────

export interface SendOptions {
    /**
     * A wall-clock bound on the connect, in ms, and no pane-route retry: for a line sent so often
     * that waiting out a daemon handoff would stall the agent, and whose loss only means the old
     * behavior (`kelpi event resume`, agent-lifecycle.md §5.11). Absent = the usual connect.
     */
    readonly failFastMs?: number | undefined;
}

/**
 * Write one line and close. Any transport failure prints a `Warning:` (unless suppressed)
 * and exits 0, never a non-zero code, never a hang.
 */
export async function sendJSON(payload: JsonObject, commandLabel = 'kelpi', options: SendOptions = {}): Promise<void> {
    lastTransportFailure = null;
    const outcome =
        options.failFastMs === undefined ? await connect() : await connect(Date.now() + options.failFastMs, false);
    if (outcome.socket === undefined) {
        lastTransportFailure = outcome.failure ?? null;
        handleFireAndForgetTransportFailure(commandLabel);
    }
    const socket = outcome.socket;
    await new Promise<void>((resolve) => {
        let settled = false;
        const done = (): void => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve();
        };
        socket.once('error', done);
        // `end(data, cb)` flushes the line to the kernel before the FIN — the Node equivalent
        // of Swift's `send()` immediately followed by `close(fd)`.
        socket.end(encode(payload), () => {
            done();
        });
    });
}

// ── request / response ──────────────────────────────────────────────────────────────

export interface ReadOptions {
    /** Seconds; defaults to `KELPI_REPLY_TIMEOUT` or 5. */
    readonly timeoutSeconds?: number | undefined;
    /**
     * A wall-clock bound on the whole call, connect included, in milliseconds. The inactivity
     * timeout restarts on every chunk, so a peer trickling bytes can outlast it; this cannot be
     * outlasted. When it passes the socket is destroyed (nothing keeps the process alive) and the
     * call returns as the inactivity timeout does: what arrived so far, or `null` with a
     * timed-out connect failure when it never connected. Unset: no bound.
     */
    readonly deadlineMs?: number | undefined;
}

/**
 * Send and read to EOF. `null` means transport failure (the caller prints the categorized
 * error and exits 1); an EMPTY string means "connected, sent, nothing came back", which each
 * caller renders in its own way (`pane send` treats it as success, everything else as
 * "this Kelpi is too old").
 */
export async function sendJSONAndReadReply(payload: JsonObject, options: ReadOptions = {}): Promise<string | null> {
    lastTransportFailure = null;
    const deadlineAt = options.deadlineMs === undefined ? undefined : Date.now() + options.deadlineMs;
    const outcome = await connect(deadlineAt);
    if (outcome.socket === undefined) {
        lastTransportFailure = outcome.failure ?? null;
        return null;
    }
    const socket = outcome.socket;
    const timeoutMs = (options.timeoutSeconds ?? replyTimeoutSeconds()) * 1000;
    const wireCommand = typeof payload['command'] === 'string' ? payload['command'] : 'kelpi';

    const reply = await new Promise<string | null>((resolve) => {
        const chunks: Buffer[] = [];
        let settled = false;
        let deadline: NodeJS.Timeout | undefined;
        const finish = (value: string | null): void => {
            if (settled) return;
            settled = true;
            clearTimeout(deadline);
            socket.destroy();
            resolve(value);
        };
        const accumulated = (): string => Buffer.concat(chunks).toString('utf8');
        if (deadlineAt !== undefined) {
            deadline = setTimeout(() => {
                finish(accumulated());
            }, Math.max(0, deadlineAt - Date.now()));
        }

        // `setTimeout` is inactivity-based, exactly like SO_RCVTIMEO: it restarts on every
        // chunk, and firing yields whatever arrived so far (Swift's EAGAIN branch).
        socket.setTimeout(timeoutMs, () => {
            finish(accumulated());
        });
        socket.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
        });
        socket.on('end', () => {
            finish(accumulated());
        });
        socket.on('close', () => {
            finish(accumulated());
        });
        socket.on('error', () => {
            // A read error before any byte is Swift's `nil` return; after bytes, the partial
            // buffer is what the caller gets.
            finish(chunks.length === 0 ? null : accumulated());
        });
        socket.write(encode(payload));
    });

    if (reply === null) {
        lastTransportFailure = { kind: 'emptyReply', command: wireCommand };
    } else if (transport.kind === 'tcp' && refusedForSecret(reply)) {
        // Not this command's answer: the route refused the connection before reading it.
        lastTransportFailure = authRefusedFailure();
        return null;
    }
    return reply;
}

// ── streaming (`web console --follow`) ──────────────────────────────────────────────

export type StreamOutcome = 'closed' | 'interrupted' | 'failed';

/**
 * Send once, then hand every newline-delimited line to `onLine` until the server closes or
 * the user hits Ctrl-C. No read timeout: a live stream may idle for hours between events.
 * SIGINT closes the socket (so the daemon's disconnect callback releases the subscriber slot)
 * and reports `interrupted`, which the caller turns into exit 130.
 */
export async function streamJSON(payload: JsonObject, onLine: (line: string) => void): Promise<StreamOutcome> {
    lastTransportFailure = null;
    const outcome = await connect();
    if (outcome.socket === undefined) {
        lastTransportFailure = outcome.failure ?? null;
        return 'failed';
    }
    const socket = outcome.socket;

    return new Promise<StreamOutcome>((resolve, reject) => {
        let pending = '';
        let interrupted = false;
        let settled = false;
        let firstLine = true;
        let refused = false;
        // A line callback may `exit()` (an `ok:false` drain does). Throwing out of a socket
        // event handler would be an uncaught exception; carry it out of the promise instead.
        let thrown: unknown = null;

        const onSignal = (): void => {
            interrupted = true;
            process.removeListener('SIGINT', onSignal);
            socket.destroy();
        };
        process.on('SIGINT', onSignal);

        const finish = (): void => {
            if (settled) return;
            settled = true;
            process.removeListener('SIGINT', onSignal);
            socket.destroy();
            if (thrown !== null) {
                reject(thrown as Error);
                return;
            }
            if (refused) {
                lastTransportFailure = authRefusedFailure();
                resolve('failed');
                return;
            }
            resolve(interrupted ? 'interrupted' : 'closed');
        };

        socket.on('data', (chunk: Buffer) => {
            pending += chunk.toString('utf8');
            for (;;) {
                const index = pending.indexOf('\n');
                if (index < 0) break;
                const line = pending.slice(0, index);
                pending = pending.slice(index + 1);
                if (firstLine) {
                    firstLine = false;
                    if (transport.kind === 'tcp' && refusedForSecret(line)) {
                        refused = true;
                        finish();
                        return;
                    }
                }
                try {
                    onLine(line);
                } catch (error) {
                    thrown = error;
                    finish();
                    return;
                }
            }
        });
        socket.on('end', finish);
        socket.on('close', finish);
        socket.on('error', finish);
        socket.write(encode(payload));
    });
}
