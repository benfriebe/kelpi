import type { PluginChannel } from '../plugins/service.js';
/**
 * `createWsServer` — the daemon's HTTP + WebSocket listener (WP2.7).
 *
 * One `node:http` server per bind address (loopback always, plus whatever tailnet address
 * the caller passes), all sharing one hono request listener and one `ws` server in
 * `noServer` mode: the upgrade classifies the request against the run dir's token
 * (`lifecycle/rundir.ts`) and hands the verdict to the connection's handshake, which is what
 * accepts or refuses it (`ws/http.ts` explains why the check moved).
 *
 * Per connection the server wires the two channels together:
 *   - text frames → `SyncSession` (handshake, snapshot/deltas, commands, reports),
 *   - binary frames → `PaneStreamSession` (replay + live PTY output, input, ack, resize).
 *
 * Shutdown closes both in the right order (clients get a goodbye frame, streams unsubscribe
 * from the PTY manager, listeners close) and never leaves a half-open socket behind. It is also
 * BOUNDED: `closeAsync` below is what stops a browser's leftover HTTP sockets from holding the
 * whole daemon's shutdown open until something kills it (#212).
 */

import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';

import { getRequestListener } from '@hono/node-server';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';

import type { BroadcastOptions, ControlDispatcher, PtyManager, TerminalStateService } from '../seams.js';
import {
    WS_PATH,
    authorizeUpgrade,
    createHttpApp,
    tokensMatch,
    writeUpgradeRejection,
    type DaemonVersionInfo,
    type HttpAppOptions
} from './http.js';
import type { CsvChannel } from '../content/csv/channel.js';
import type { DesktopChannel } from './desktop.js';
import type { PaneLifecycleChannel } from './panes.js';
import type { RepoChannel } from './repos.js';
import type { GraftChannel } from './graft.js';
import { createTerminalSearchChannel, type TerminalSearchBackend } from './search.js';
import { createPaneStreamHub, type PaneStreamHub } from './streams.js';
import {
    WS_PROTOCOL_VERSION,
    type WsOldTerminalHostsMessage,
    type WsRunningServicesMessage,
    type WsRunningStatsMessage,
    type WsTransportStatus
} from '@kelpi/protocol';

import { type RemoteChannel } from './remote.js';
import {
    createSyncHub,
    type AgentChannel,
    type ContentChannel,
    type KelpiDomainStore,
    type SettingsChannel,
    type SyncHub,
    type SyncHubOptions,
    type SyncPresence,
    type WebPaneChannel
} from './sync.js';

export const DEFAULT_HTTP_HOST = '127.0.0.1';

export interface WsServerAddress {
    readonly host: string;
    readonly port: number;
}

export interface WsServerOptions {
    readonly plugins?: PluginChannel | undefined;
    readonly store: KelpiDomainStore;
    /** Client `command` messages go here — the same dispatcher the control socket uses. */
    readonly dispatcher: ControlDispatcher;
    readonly pty: PtyManager;
    readonly term: TerminalStateService;
    readonly version: DaemonVersionInfo;
    /** `0` (the default) binds an ephemeral port; extra hosts reuse whatever it got. */
    readonly port?: number | undefined;
    /** Primary bind; loopback by default. */
    readonly host?: string | undefined;
    /** Additional binds (tailnet interface). Best effort: a failure is reported, not fatal. */
    readonly extraHosts?: readonly string[] | undefined;
    /**
     * Run-dir token. A connection that cannot present it is refused at the HANDSHAKE (the
     * upgrade only classifies); without a token configured, upgrades are refused outright
     * unless `allowAnonymous` is set.
     */
    readonly token?: string | undefined;
    /**
     * Second credential tier: paired-device tokens (`lifecycle/devices.ts`). Consulted only
     * when the run-dir token does not match, and only while a `token` is configured — a
     * daemon with no owner token is dev/anonymous, where devices have no meaning.
     */
    readonly validateDeviceToken?: ((token: string) => boolean) | undefined;
    readonly allowAnonymous?: boolean | undefined;
    /** How long a connection may hold a socket without saying hello (`ws/sync.ts` default). */
    readonly helloTimeoutMs?: number | undefined;
    /** Built web client; absent → the "client not built" page. */
    readonly distDir?: string | undefined;
    /** M5 content panes: the `content-*` WS verbs (absent = they answer "not available"). */
    readonly content?: ContentChannel | undefined;
    /** #324 csv panes: the `csv-*` WS verbs (absent = they answer "not available"). */
    readonly csv?: CsvChannel | undefined;
    /** Phone Chat: the `transcript-*` WS verbs (absent = they answer "not available"). */
    readonly transcripts?: SyncHubOptions['transcripts'];
    /** Phone Chat T6: the viewer panes `transcript-file` opens (`transcripts/viewers.ts`). */
    readonly viewers?: SyncHubOptions['viewers'];
    /** Phone T9: `upload-file`, a file from the phone's composer (`ws/upload.ts`). */
    readonly uploads?: SyncHubOptions['uploads'];
    /**
     * M6 web panes: where the Electron shell registers as the web-pane host. Pass the same
     * service instance the `web-*` command handlers got, or the CLI and the host cannot meet.
     */
    readonly webPanes?: WebPaneChannel | undefined;
    /** The pane header's restart button (`restart-pane-agent`); absent = "not available". */
    readonly agents?: AgentChannel | undefined;
    /** Settings ▸ Remote: pair/revoke/status (`ws/remote.ts`); absent = "not available". */
    readonly remote?: RemoteChannel | undefined;
    /** Phone push (`push/service.ts`): the `push-*` verbs and the notification fan-out. */
    readonly push?: SyncHubOptions['push'];
    /** The hook handlers' per-pane turn memory, so `set-pane-status` disarms a resume (#483). */
    readonly agentTurns?: SyncHubOptions['agentTurns'];
    /** M9 workspace inspector: the repo registry + association verbs (`ws/repos.ts`). */
    readonly repos?: RepoChannel | undefined;
    /** The inspector's graft toggle + orphan banner verbs (`ws/graft.ts`). */
    readonly graftUi?: GraftChannel | undefined;
    /**
     * #372: the older terminal hosts still draining (`docs/terminal-host.md` §11), replayed to
     * each client after its snapshot (an empty list included, so a client that was away while
     * the host retired drops its notice). Absent = this daemon never drains anything.
     */
    readonly oldTerminalHosts?: (() => WsOldTerminalHostsMessage) | undefined;
    /** Running services' last scan, replayed on attach (docs/running-services.md). */
    readonly runningServices?: (() => WsRunningServicesMessage) | undefined;
    /** Their latest numbers (`running-stats`), replayed after the list. */
    readonly runningStats?: (() => WsRunningStatsMessage) | undefined;
    /**
     * Reopen-closed-pane / create-scratchpad / reveal-path (`ws/panes.ts`). Those three need a
     * `PaneHandlerContext` (a PTY to spawn, a `TerminalInput` to type the resume command into),
     * which only boot has — so unlike terminal search this one cannot be built here.
     */
    readonly panes?: PaneLifecycleChannel | undefined;
    /**
     * The desktop gestures (`ws/desktop.ts`): the ⌘O picker relay, ⌘-clicking a path in a
     * terminal, hosting `$EDITOR` in a markdown pane, and `restart-control-server`. Like
     * `panes`, it needs a `PaneHandlerContext` (and the control listeners), so boot builds it.
     */
    readonly desktop?: DesktopChannel | undefined;
    /**
     * M8 settings sync: the `welcome.settings` payload and the `settings-*` mutation verbs.
     * Absent = welcome carries no settings and the verbs answer "not available".
     */
    readonly settings?: SettingsChannel | undefined;
    /**
     * §SET-021: `welcome.transport` — what the daemon's control listeners actually did. A
     * getter (a re-bind can happen under an attached client); absent = nothing to report.
     */
    readonly transport?: (() => WsTransportStatus) | undefined;
    /** Extra HTTP routes registered before the static catch-all (the pane-asset route). */
    readonly routes?: HttpAppOptions['routes'] | undefined;
    readonly daemonInfo?: { readonly pid?: number | undefined } | undefined;
    /** Flow control overrides (tests). */
    readonly windowBytes?: number | undefined;
    readonly maxQueuedBytes?: number | undefined;
    /** Client-reported pane grids, forwarded to boot's geometry cache (`pty/geometry.ts`). */
    readonly onGeometry?: ((paneID: string, cols: number, rows: number) => void) | undefined;
    readonly onError?: ((error: Error, context: string) => void) | undefined;
}

export interface WsServer {
    start(): Promise<readonly WsServerAddress[]>;
    stop(): Promise<void>;
    /** The port every listener bound (undefined before `start`). */
    readonly port: number | undefined;
    readonly addresses: readonly WsServerAddress[];
    readonly urls: readonly string[];
    readonly clients: number;
    /** The `HandlerContext.broadcast` seam. */
    broadcast(event: Record<string, unknown>, options?: BroadcastOptions): void;
    presence(): SyncPresence;
    isPaneAttended(workspaceID: string, paneID: string): boolean;
    readonly sync: SyncHub;
    readonly streams: PaneStreamHub;
}

function toError(value: unknown): Error {
    return value instanceof Error ? value : new Error(String(value));
}

function rawToBytes(data: RawData): Uint8Array {
    if (Buffer.isBuffer(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
    return new Uint8Array(data as ArrayBuffer);
}

function rawToText(data: RawData): string {
    if (Buffer.isBuffer(data)) return data.toString('utf8');
    if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
    return Buffer.from(data as ArrayBuffer).toString('utf8');
}

function listenAsync(server: Server, host: string, port: number): Promise<WsServerAddress> {
    return new Promise<WsServerAddress>((resolve, reject) => {
        const onError = (error: Error): void => {
            server.removeListener('listening', onListening);
            reject(error);
        };
        const onListening = (): void => {
            server.removeListener('error', onError);
            const address = server.address();
            if (typeof address !== 'object' || address === null) {
                reject(new Error('HTTP listener did not report its bound address'));
                return;
            }
            // A requested hostname (notably localhost) does not establish an address family.
            resolve({ host: address.address, port: address.port });
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, host);
    });
}

/**
 * How long `closeAsync` lets a response that is still in flight finish before the socket
 * carrying it is destroyed (#212).
 *
 * 250 ms because every response this server serves is local: a small JSON body, or a file off
 * the client build or a plugin bundle, over loopback or a tailnet hop. A response that has not
 * finished in a quarter of a second is one the peer has stopped reading, not one that needs
 * more time. It is also an order of magnitude under the budgets around it (the scenario runner
 * allows 8 s between SIGTERM and SIGKILL, and the steps ahead of this one in `boot/compose.ts`
 * are capped at 1 s to 2 s each), and it costs a clean stop nothing: the timer is cleared the
 * moment the close callback fires, which in the common case is single-digit milliseconds.
 */
const CLOSE_GRACE_MS = 250;

/**
 * One bound listener and the sockets IT accepted, upgraded or not (`closeAsync` says what the set
 * is for).
 *
 * The set belongs to the listener rather than to the process so that closing one does what its
 * name says. All the binds go down together today, but the daemon already restarts individual
 * listeners elsewhere (`boot/compose.ts` ▸ `applyTcpPortSetting`, `restartControlServers`), and
 * the day an `extraHosts` bind gets the same treatment, a shared set would have it destroy every
 * loopback client's socket on the way out. The sockets are collected from the server's own
 * `connection` event rather than from the WebSockets because that fires before any upgrade, which
 * is the last point at which Node still owns the socket for certain.
 */
interface Listener {
    readonly server: Server;
    readonly rawSockets: Set<Socket>;
}

/**
 * Stop listening and RESOLVE, which `server.close()` on its own does not promise (#212).
 *
 * `close()` shuts the listener down at once, but the callback this awaits waits for every
 * connection to drain, and two populations can hold that off indefinitely:
 *
 *   - A connection whose response is still in flight. The renderer fetches the client document
 *     and the `/plugin-assets/...` files that build each plugin view's `srcDoc`; a fetch it has
 *     stopped reading leaves that connection busy, and Node's own pre-close sweep (`close()`
 *     calls `closeIdleConnections()` itself on Node 19 and later) deliberately spares it.
 *   - A socket that has UPGRADED. Node drops those from the list behind
 *     `closeIdleConnections()` and `closeAllConnections()` while still counting them as open
 *     connections, so neither call reaches a WebSocket whose peer never answered the goodbye.
 *
 * So: sweep the idle connections at once (explicitly, rather than relying on `close()` doing it,
 * which is version-dependent), then after `CLOSE_GRACE_MS` take the rest. `closeAllConnections()`
 * has the HTTP ones, and `rawSockets` has the upgraded ones Node no longer tracks: it is every
 * accepted socket, collected from the `connection` event before any upgrade can happen, which is
 * why one sweep covers both rather than needing a second pass over the WebSockets. Destroying a
 * socket that has already closed is a no-op, and `stop()` sends every WebSocket its goodbye long
 * before this, so a well-behaved client is gone by the time the sweep runs either way.
 *
 * Of those two calls the destroy is the load-bearing one: `rawSockets` is a superset of what
 * `closeAllConnections()` can still reach, so it alone is what unblocks the drain. The
 * `closeAllConnections()` above it is kept because it states the intent in Node's own vocabulary,
 * not because anything depends on it; delete the destroy loop and the upgraded sockets are out of
 * reach again, which is why `server.test.ts` pins that case with a peer that never replies.
 *
 * The sweep then RESOLVES this promise itself rather than trusting the close callback to fire now
 * that it has run. A bound that depends on the very callback the bug is about is not a bound: it
 * would hold only for the socket populations we already know about, and the next one nobody has
 * thought of would stall the daemon exactly as these two did. The callback stays the fast path,
 * clearing the timer and resolving first in every healthy stop, and it is a no-op if it arrives
 * after the sweep. The cost is one discriminator: removing the destroy loop no longer stalls
 * `stop()`, so the test that pins the upgraded case asserts that the socket ENDED rather than
 * only that the stop resolved.
 */
function closeAsync({ server, rawSockets }: Listener): Promise<void> {
    return new Promise<void>((resolve) => {
        if (!server.listening) {
            resolve();
            return;
        }
        let settled = false;
        let sweep: ReturnType<typeof setTimeout> | undefined;
        server.close(() => {
            settled = true;
            if (sweep !== undefined) clearTimeout(sweep);
            resolve();
        });
        server.closeIdleConnections();
        if (settled) return;
        sweep = setTimeout(() => {
            server.closeAllConnections();
            for (const socket of rawSockets) socket.destroy();
            settled = true;
            resolve();
        }, CLOSE_GRACE_MS);
    });
}

export function createWsServer(options: WsServerOptions): WsServer {
    const host = options.host ?? DEFAULT_HTTP_HOST;
    const requestedPort = options.port ?? 0;
    const app = createHttpApp({
        version: options.version,
        distDir: options.distDir,
        onError: options.onError,
        routes: options.routes
    });
    const requestListener = getRequestListener(app.fetch);

    const report = (error: unknown, context: string): void => {
        options.onError?.(toError(error), context);
    };

    const streams = createPaneStreamHub({
        pty: options.pty,
        term: options.term,
        windowBytes: options.windowBytes,
        maxQueuedBytes: options.maxQueuedBytes,
        onGeometry: options.onGeometry,
        onError: options.onError
    });

    const sync = createSyncHub({
        store: options.store,
        dispatcher: options.dispatcher,
        daemon: {
            version: options.version.version,
            build: options.version.build,
            pid: options.daemonInfo?.pid
        },
        /*
         * The CLIENT protocol generation, which the hello check holds a client to. Not
         * `version.protocol`: that is the process generation (`PROTOCOL_VERSION`), which names the
         * run-dir files (`daemon-v<N>.sock`) an update hands off through. Moving it would make an
         * updated app miss the running daemon and start a second one on the same database, so a
         * client-only change (generation 3, nested workspaces) moves this one alone.
         */
        protocolVersion: WS_PROTOCOL_VERSION,
        plugins: options.plugins,
        content: options.content,
        csv: options.csv,
        transcripts: options.transcripts,
        viewers: options.viewers,
        uploads: options.uploads,
        webPanes: options.webPanes,
        settings: options.settings,
        transport: options.transport,
        agents: options.agents,
        remote: options.remote,
        push: options.push,
        agentTurns: options.agentTurns,
        repos: options.repos,
        graftUi: options.graftUi,
        oldTerminalHosts: options.oldTerminalHosts,
        runningServices: options.runningServices,
        runningStats: options.runningStats,
        panes: options.panes,
        desktop: options.desktop,
        // Terminal search reads the SAME `@xterm/headless` buffer the PTY streams and
        // `pane capture` already share, so it is composed here rather than passed in: there is
        // nothing boot knows about it that this file does not.
        search: createTerminalSearchChannel({
            store: options.store,
            term: options.term as Partial<TerminalSearchBackend>
        }),
        // THE token gate: an upgrade with a missing or wrong token still becomes a socket, and
        // this is what turns it away — with a reason the client can show a human. The owner
        // token is checked first; a paired device's token passes the same gate.
        ...(options.token !== undefined && options.token.length > 0
            ? {
                  validateToken: (token: string) =>
                      tokensMatch(options.token as string, token) || options.validateDeviceToken?.(token) === true
              }
            : {}),
        ...(options.helloTimeoutMs !== undefined ? { helloTimeoutMs: options.helloTimeoutMs } : {}),
        onError: options.onError
    });

    const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
    const listeners: Listener[] = [];
    const addresses: WsServerAddress[] = [];
    const sockets = new Set<WebSocket>();
    let boundPort: number | undefined;
    let started = false;
    let stopped = false;

    const handleConnection = (socket: WebSocket, authenticated: boolean): void => {
        sockets.add(socket);
        const transport = {
            sendJson(message: Record<string, unknown>): void {
                if (socket.readyState !== socket.OPEN) return;
                socket.send(JSON.stringify(message));
            },
            sendFrame(frame: Uint8Array): void {
                if (socket.readyState !== socket.OPEN) return;
                socket.send(frame, { binary: true });
            },
            close(code?: number, reason?: string): void {
                try {
                    socket.close(code, reason);
                } catch {
                    socket.terminate();
                }
            }
        };

        const paneSession = streams.createSession(transport);
        const syncSession = sync.createSession(transport, paneSession, { authenticated });

        socket.on('message', (data: RawData, isBinary: boolean) => {
            try {
                if (isBinary) {
                    // Same rule as the JSON channel: nothing before `welcome`. It matters more
                    // here — an upgrade can now be anonymous, and a PTY `input` frame writes
                    // straight into a shell. Silently dropped rather than rejected: a client
                    // that races its own handshake is confused, not hostile, and the JSON
                    // channel is where a refusal can be explained.
                    if (!syncSession.ready) return;
                    paneSession.handleFrame(rawToBytes(data));
                } else syncSession.handleMessage(rawToText(data));
            } catch (error) {
                report(error, 'ws-message');
            }
        });

        socket.on('error', (error) => report(error, 'ws-socket'));

        socket.on('close', () => {
            sockets.delete(socket);
            syncSession.close();
            paneSession.close();
        });
    };

    wss.on('connection', (socket: WebSocket, _request: IncomingMessage, authenticated?: boolean) => {
        handleConnection(socket, authenticated === true);
    });

    const handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
        if (stopped) {
            socket.destroy();
            return;
        }
        const decision = authorizeUpgrade(request, {
            token: options.token,
            allowAnonymous: options.allowAnonymous,
            path: WS_PATH
        });
        if (!decision.ok) {
            // Only "there is nothing here" (404) and "this daemon has no secret to check
            // against" (401) still refuse; a bad token is now the handshake's business, so it
            // can be explained rather than looking like a network drop (`ws/http.ts`).
            writeUpgradeRejection(socket, decision);
            return;
        }
        wss.handleUpgrade(request, socket, head, (client) => {
            wss.emit('connection', client, request, decision.authenticated);
        });
    };

    const makeListener = (): Listener => {
        const server = createServer(requestListener);
        const rawSockets = new Set<Socket>();
        server.on('upgrade', handleUpgrade);
        server.on('connection', (socket: Socket) => {
            rawSockets.add(socket);
            socket.on('close', () => rawSockets.delete(socket));
        });
        server.on('clientError', (error) => report(error, 'http-client'));
        return { server, rawSockets };
    };

    return {
        async start() {
            if (started) return addresses;
            started = true;

            const primary = makeListener();
            listeners.push(primary);
            const primaryAddress = await listenAsync(primary.server, host, requestedPort);
            boundPort = primaryAddress.port;
            addresses.push(primaryAddress);

            for (const extra of options.extraHosts ?? []) {
                if (extra === host) continue;
                const listener = makeListener();
                try {
                    const address = await listenAsync(listener.server, extra, boundPort);
                    listeners.push(listener);
                    addresses.push(address);
                } catch (error) {
                    // A tailnet address can disappear between config and bind; the daemon
                    // must still come up on loopback.
                    report(error, `bind ${extra}`);
                }
            }

            return addresses;
        },
        async stop() {
            if (stopped) return;
            stopped = true;
            sync.close();
            streams.close();
            for (const socket of [...sockets]) {
                try {
                    socket.close(1001, 'daemon shutting down');
                } catch {
                    socket.terminate();
                }
            }
            sockets.clear();
            wss.close();
            // One `Promise.all` so the grace in `closeAsync` is paid once for every bind rather
            // than once per bind; each listener sweeps only the sockets it accepted.
            await Promise.all(listeners.map((listener) => closeAsync(listener)));
            listeners.length = 0;
        },
        get port() {
            return boundPort;
        },
        get addresses() {
            return [...addresses];
        },
        get urls() {
            return addresses.map(({ host: bind, port }) =>
                bind.includes(':') ? `http://[${bind}]:${port}` : `http://${bind}:${port}`
            );
        },
        get clients() {
            return sockets.size;
        },
        broadcast(event, options) {
            sync.broadcast(event, options);
        },
        presence() {
            return sync.presence();
        },
        isPaneAttended(workspaceID, paneID) {
            return sync.isPaneAttended(workspaceID, paneID);
        },
        sync,
        streams
    };
}
