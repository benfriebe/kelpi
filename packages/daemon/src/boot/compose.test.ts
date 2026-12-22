/**
 * Composition-level behaviour that only shows up once the seams are wired together:
 * the fresh-install branch, the "persist only AFTER the resume went out" gate, the single
 * `pty.onExit → pane-process-terminated` subscription, and port-file reuse across restarts.
 */

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { leaf } from '@kelpi/core/layout';
import { afterEach, describe, expect, it } from 'vitest';

import { WS_PROTOCOL_VERSION } from '@kelpi/protocol';
import { WebSocket } from 'ws';

import { controlSecretPath, probeControlPing, readControlSecret, requestControl } from '../control/index.js';
import { createPersistence } from '../db/index.js';
import { spawnEnvVars, spawnPaneIfShell } from '../handlers/pane/index.js';
import { mintDevice, readToken, revokeDevice } from '../lifecycle/index.js';
import { WS_CLOSE_CODES } from '../ws/sync.js';
import type { PersistedSnapshot } from '../store/index.js';
import { createDaemon, type Daemon } from './compose.js';
import { readPortFile, writePortFile } from './port.js';
import { stubArgv, writeAgentStubs } from './testing.js';

const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
    while (cleanups.length > 0) {
        const cleanup = cleanups.pop();
        if (cleanup !== undefined) await cleanup();
    }
});

interface Scratch {
    readonly root: string;
    readonly runDir: string;
    readonly socketPath: string;
    readonly dbPath: string;
    readonly home: string;
    readonly configPath: string;
}

function scratch(): Scratch {
    const root = fs.mkdtempSync(path.join('/tmp', 'kelpid-compose-'));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, 'home');
    fs.mkdirSync(home, { recursive: true });
    return {
        root,
        runDir: path.join(root, 'run'),
        socketPath: path.join(root, 'kelpi.sock'),
        dbPath: path.join(root, 'nex.db'),
        home,
        configPath: path.join(root, 'config')
    };
}

function daemonFor(paths: Scratch, overrides: Parameters<typeof createDaemon>[0] = {}): Daemon {
    const daemon = createDaemon({
        env: {},
        home: paths.home,
        runDir: paths.runDir,
        controlSocketPath: paths.socketPath,
        dbPath: paths.dbPath,
        configPath: paths.configPath,
        httpPort: 0,
        settleMs: 0,
        spawn: { cols: 80, rows: 24, shell: '/bin/sh' },
        // Nothing will ever attach to a daemon a unit test composes, so there is no window
        // whose measurement a restored pane's spawn should wait for (`pty/spawn-gate.ts`).
        // Zero is the headless daemon's own policy; the two tests at the bottom of this file
        // drive the boot window deliberately.
        bootDeferWindowMs: 0,
        ...overrides
    });
    cleanups.push(() => daemon.stop());
    return daemon;
}

const PANE = 'AAAAAAAA-0000-4000-8000-000000000001';
const WORKSPACE = 'BBBBBBBB-0000-4000-8000-000000000001';

function seedDatabase(dbPath: string, home: string, sessionID: string, agentKind: 'claude' | 'codex' = 'claude'): void {
    const snapshot: PersistedSnapshot = {
        version: 1,
        workspaces: [
            {
                id: WORKSPACE,
                name: 'dev',
                slug: 'dev',
                color: 'blue',
                icon: null,
                profileName: null,
                muted: false,
                layout: leaf(PANE),
                focusedPaneID: PANE,
                createdAt: 1_700_000_000,
                lastAccessedAt: 1_700_000_000,
                labels: [],
                panes: [
                    {
                        id: PANE,
                        label: 'agent',
                        type: 'shell',
                        workingDirectory: home,
                        createdAt: 1_700_000_000,
                        lastActivityAt: 1_700_000_000,
                        agentSessionID: sessionID,
                        agentKind,
                        agentProfileName: null,
                        status: 'running',
                        filePath: null,
                        scratchpadContent: null,
                        webTabs: null,
                        webActiveTabID: null,
                        webIsPrivate: false
                    }
                ],
                repoAssociations: []
            }
        ],
        groups: [],
        topLevelOrder: [{ kind: 'workspace', id: WORKSPACE }],
        activeWorkspaceID: WORKSPACE,
        repos: [],
        labelPresets: []
    };
    const persistence = createPersistence({ path: dbPath });
    expect(persistence.saveNow(snapshot)).toBe(true);
    persistence.close();
}

/** One idle shell, `PANE` in `WORKSPACE`, with no agent to resume. */
function seedIdleShell(dbPath: string, home: string): void {
    const snapshot: PersistedSnapshot = {
        version: 1,
        workspaces: [
            {
                id: WORKSPACE,
                name: 'dev',
                slug: 'dev',
                color: 'blue',
                icon: null,
                profileName: null,
                muted: false,
                layout: leaf(PANE),
                focusedPaneID: PANE,
                createdAt: 1_700_000_000,
                lastAccessedAt: 1_700_000_000,
                labels: [],
                panes: [
                    {
                        id: PANE,
                        label: null,
                        type: 'shell',
                        workingDirectory: home,
                        createdAt: 1_700_000_000,
                        lastActivityAt: 1_700_000_000,
                        agentSessionID: null,
                        agentKind: null,
                        agentProfileName: null,
                        status: 'idle',
                        filePath: null,
                        scratchpadContent: null,
                        webTabs: null,
                        webActiveTabID: null,
                        webIsPrivate: false
                    }
                ],
                repoAssociations: []
            }
        ],
        groups: [],
        topLevelOrder: [{ kind: 'workspace', id: WORKSPACE }],
        activeWorkspaceID: WORKSPACE,
        repos: [],
        labelPresets: []
    };
    const persistence = createPersistence({ path: dbPath });
    expect(persistence.saveNow(snapshot)).toBe(true);
    persistence.close();
}

/**
 * The lines a stub agent logged, once it has run. `daemon.restored` only promises the resume
 * command was WRITTEN to the PTY; the shell that runs it gets there a moment later.
 */
async function eventuallyLogged(logPath: string, timeoutMs = 10_000): Promise<string[]> {
    const deadline = Date.now() + timeoutMs;
    let lines = stubArgv(logPath);
    while (lines.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        lines = stubArgv(logPath);
    }
    return lines;
}

function readBack(dbPath: string): PersistedSnapshot | null {
    const persistence = createPersistence({ path: dbPath });
    const snapshot = persistence.load();
    persistence.close();
    return snapshot;
}

describe('createDaemon', () => {
    it('creates the Default workspace on a fresh install and persists it after the restore', async () => {
        const paths = scratch();
        const daemon = daemonFor(paths);
        const info = await daemon.start();

        expect(info.loadStatus).toBe('empty');
        const state = daemon.store.getState();
        expect(state.workspaces.map((workspace) => workspace.name)).toEqual(['Default']);
        expect(state.lastActiveWorkspaceID).toBe(state.workspaces[0]?.id);
        // The workspace's pane is a real shell with a live PTY.
        const paneID = state.workspaces[0]?.panes[0]?.id as string;
        expect(daemon.pty.has(paneID)).toBe(true);

        await daemon.restored;
        await daemon.stop();
        expect(readBack(paths.dbPath)?.workspaces.map((workspace) => workspace.name)).toEqual(['Default']);
    }, 20_000);

    it('gives the fresh-install Default workspace a palette pick, not the reducer fallback (#56)', async () => {
        // §12.2 creates "Default" with the full §4.1 semantics, whose step 3 is `nextRandomColor()`
        // (persistence.md §6.2 Case A says the same). The reducer's `?? 'blue'` must never be what
        // decides it. With no trailing workspace the pool is the whole 10-colour palette, so 0.35
        // lands on index 3: green, which also proves the injected stream reaches boot.
        const paths = scratch();
        const daemon = daemonFor(paths, { random: () => 0.35 });
        await daemon.start();

        expect(daemon.store.getState().workspaces[0]?.color).toBe('green');

        await daemon.restored;
        await daemon.stop();
        expect(readBack(paths.dbPath)?.workspaces[0]?.color).toBe('green');
    }, 20_000);

    it('holds every write back until the resume commands have gone out (§12.3 step 9)', async () => {
        const paths = scratch();
        seedDatabase(paths.dbPath, paths.home, 'sess-keepme');

        let releaseSettle: () => void = () => {};
        const settled = new Promise<void>((resolve) => {
            releaseSettle = resolve;
        });
        // `claude --resume sess-keepme` is about to be typed into a real shell, so the pane's
        // PATH gets a stub `claude` in front of whatever this machine has installed: a test
        // must never launch the developer's actual agent CLI, and the stub's argv log is what
        // proves the command reached a shell at all (`boot/testing.ts`).
        const stubs = writeAgentStubs(paths.root);
        const daemon = daemonFor(paths, {
            sleep: () => settled,
            settleMs: 5,
            // A login shell's path_helper would put system PATH entries ahead of the stubs.
            env: { KELPID_HELPERS_DIR: stubs.dir, KELPID_LOGIN_SHELL: '0' }
        });
        const info = await daemon.start();

        expect(info.loadStatus).toBe('ok');
        expect(info.resumeTuples).toBe(1);
        // In memory the id is already cleared (capture-then-clear ran before the spawn)…
        expect(daemon.store.getState().workspaces[0]?.panes[0]?.agentSessionID).toBeNull();
        // …but the DB must still hold it: a crash before the resume has to be resumable.
        expect(readBack(paths.dbPath)?.workspaces[0]?.panes[0]?.agentSessionID).toBe('sess-keepme');
        // agentKind survives the reset (it is the badge's last-known value).
        expect(daemon.store.getState().workspaces[0]?.panes[0]?.agentKind).toBe('claude');

        releaseSettle();
        await daemon.restored;
        // Step 9: only now does the cleared state reach disk.
        daemon.persistence.flush();
        expect(readBack(paths.dbPath)?.workspaces[0]?.panes[0]?.agentSessionID).toBeNull();
        // And "the resume commands have gone out" is a claim about a shell, not about the
        // store: the pane's own `claude` really ran, once, with the seeded id.
        expect(await eventuallyLogged(stubs.claudeLog)).toEqual(['--resume sess-keepme']);
    }, 20_000);

    it.each(['at spawn', 'while settling'])('never appends a resume and Enter to a line the user began %s', async (when) => {
        const paths = scratch();
        seedDatabase(paths.dbPath, paths.home, 'old-session', 'codex');
        const stubs = writeAgentStubs(paths.root);
        let release!: () => void;
        const settle = new Promise<void>((resolve) => { release = resolve; });
        const daemon = daemonFor(paths, {
            sleep: () => settle,
            env: { KELPID_HELPERS_DIR: stubs.dir, KELPID_LOGIN_SHELL: '0' }
        });
        if (when === 'at spawn') {
            // A client of the run-dir socket can send on the first tick after
            // spawn, while the daemon is still binding its other listeners.
            const spawn = daemon.pty.spawn.bind(daemon.pty);
            daemon.pty.spawn = (options) => {
                spawn(options);
                queueMicrotask(() => daemon.pty.write(PANE, 'echo editing '));
            };
        }
        await daemon.start();
        if (when === 'while settling') daemon.pty.write(PANE, 'echo editing ');
        release();
        const result = await daemon.restored;
        expect(result.skipped).toEqual([PANE]);
        expect(result.resumed).toEqual([]);
        expect(daemon.store.getState().workspaces[0]?.panes[0]?.agentSessionID).toBeNull();
        expect(daemon.store.getState().workspaces[0]?.panes[0]?.pendingCodexSessionID).toBeNull();
        expect(stubArgv(stubs.codexLog)).toEqual([]);
    }, 20_000);

    it('keeps the session id in the DB when the daemon is stopped mid-restore', async () => {
        const paths = scratch();
        seedDatabase(paths.dbPath, paths.home, 'sess-unused');
        const daemon = daemonFor(paths, { sleep: () => new Promise<void>(() => {}) });
        await daemon.start();

        await daemon.stop();
        expect(readBack(paths.dbPath)?.workspaces[0]?.panes[0]?.agentSessionID).toBe('sess-unused');
    }, 20_000);

    it('closes a pane when its PTY exits', async () => {
        const paths = scratch();
        const daemon = daemonFor(paths);
        await daemon.start();
        await daemon.restored;

        const workspaceID = daemon.store.getState().workspaces[0]?.id as string;
        const paneID = daemon.store.getState().workspaces[0]?.panes[0]?.id as string;
        daemon.pty.kill(paneID);

        const deadline = Date.now() + 5_000;
        while (
            daemon.store.getState().workspaces.find((workspace) => workspace.id === workspaceID)?.panes.length !== 0 &&
            Date.now() < deadline
        ) {
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(
            daemon.store.getState().workspaces.find((workspace) => workspace.id === workspaceID)?.panes
        ).toEqual([]);
    }, 20_000);

    it('boots DEGRADED when another daemon owns the CLI-compat socket, leaving it untouched', async () => {
        const first = scratch();
        const owner = daemonFor(first);
        await owner.start();

        // A second daemon (its own run dir + DB) pointed at the same CLI-compat socket — the
        // shape of a machine where the Swift app owns `/tmp/nex.sock`. Refusing to boot here
        // used to take every pane, hook and client down with it; now the compat socket alone
        // degrades and the daemon serves its run-dir socket + pane-route TCP.
        const second = scratch();
        const intruder = createDaemon({
            env: {},
            home: second.home,
            runDir: second.runDir,
            controlSocketPath: first.socketPath,
            // A configured tcp-port (0 = ephemeral here) must survive the degraded unix bind:
            // dev-container `NEX_SOCKET=tcp:…` clients keep working while the Swift app keeps
            // the socket file. `startCompat` salvages it with a standalone TCP bind.
            tcpPort: 0,
            dbPath: second.dbPath,
            configPath: second.configPath,
            httpPort: 0,
            settleMs: 0
        });
        cleanups.push(() => intruder.stop());

        const info = await intruder.start();
        expect(intruder.running).toBe(true);
        expect(fs.existsSync(intruder.paths.socket)).toBe(true);
        expect(intruder.ctx.controlTransport?.().tcp?.bound).not.toBeNull();

        // The degraded state is a `ping`-visible fact, not just a log line.
        const transport = intruder.ctx.controlTransport?.();
        expect(transport?.compat).toMatchObject({ path: first.socketPath });
        expect(transport?.compat?.error).toContain('already owned by a live daemon');
        // The pane route is the intruder's OWN loopback TCP listener — the env every pane it
        // spawns will carry — never the socket the other daemon owns.
        expect(transport?.paneRoute).toMatch(/^tcp:127\.0\.0\.1:\d+$/);
        expect(info.socketPath).toBe(first.socketPath);

        // The degraded state travels the wire: a real `ping` over the run-dir socket decodes
        // into the same facts `kelpid status` and `kelpi doctor` print.
        const probed = await probeControlPing({ socketPath: intruder.paths.socket });
        expect(probed.alive).toBe(true);
        expect(probed.compat).toMatchObject({ path: first.socketPath });
        expect(probed.paneRoute).toMatch(/^tcp:127\.0\.0\.1:\d+$/);

        // The owner is untouched: still running, still the one serving the compat path.
        expect(fs.existsSync(first.socketPath)).toBe(true);
        expect(owner.running).toBe(true);
        expect(owner.ctx.controlTransport?.().compat ?? null).toBeNull();

        // Stopping the degraded daemon must not unlink the socket it never bound.
        await intruder.stop();
        expect(fs.existsSync(first.socketPath)).toBe(true);
    }, 20_000);

    it('keeps the pane route across a restart, so shells that outlive a daemon can still reach the next', async () => {
        const paths = scratch();
        const first = daemonFor(paths);
        await first.start();
        await first.restored;
        const route = first.ctx.controlTransport?.().paneRoute;
        expect(route).toMatch(/^tcp:127\.0\.0\.1:\d+$/);
        // What a shell spawned by the first daemon carries in its environment.
        const workspace = first.store.getState().workspaces[0];
        const oldPane = Object.fromEntries(
            spawnEnvVars(first.ctx, 'CCCCCCCC-0000-4000-8000-000000000002', workspace as NonNullable<typeof workspace>).map((entry) => [entry.key, entry.value])
        );
        expect(oldPane['KELPI_SOCKET']).toBe(route);
        expect(oldPane['KELPI_SOCKET_SECRET']).toMatch(/^[0-9a-f]{64}$/);
        await first.stop();
        // The secret outlives the daemon, like the route's port file, in the run dir, 0600.
        expect(readControlSecret(paths.runDir)).toBe(oldPane['KELPI_SOCKET_SECRET']);
        expect(fs.statSync(controlSecretPath(paths.runDir)).mode & 0o777).toBe(0o600);

        const second = daemonFor(paths);
        cleanups.push(() => second.stop());
        await second.start();
        expect(second.ctx.controlTransport?.().paneRoute).toBe(route);
        // Still the internal route, not a configured `tcp-port` (§SET-021 reports only those).
        expect(second.ctx.controlTransport?.().tcp ?? null).toBeNull();

        // The shell that outlived the first daemon reaches the second with the env it already has.
        const port = Number((oldPane['KELPI_SOCKET'] as string).split(':').pop());
        expect(await requestControl({ port, secret: oldPane['KELPI_SOCKET_SECRET'] as string }, { command: 'ping' }, { timeoutMs: 5000 })).toMatchObject({ ok: true, pid: process.pid });
        // And without the secret, the same port refuses it.
        expect(await requestControl({ port }, { command: 'ping' }, { timeoutMs: 5000 })).toMatchObject({ ok: false, code: 'unauthorized' });
    }, 20_000);

    it('takes a fresh pane route when the saved one is taken', async () => {
        const paths = scratch();
        const first = daemonFor(paths);
        await first.start();
        const route = first.ctx.controlTransport?.().paneRoute as string;
        await first.stop();
        const squatter = net.createServer();
        await new Promise<void>((resolve) => squatter.listen(Number(route.split(':').pop()), '127.0.0.1', resolve));
        cleanups.push(() => new Promise<void>((resolve) => squatter.close(() => resolve())));

        const second = daemonFor(paths);
        cleanups.push(() => second.stop());
        await second.start();
        const fresh = second.ctx.controlTransport?.().paneRoute;
        expect(fresh).toMatch(/^tcp:127\.0\.0\.1:\d+$/);
        expect(fresh).not.toBe(route);
    }, 20_000);

    it('injects the pane route + bundled-CLI PATH into every spawn env, and the route answers', async () => {
        const paths = scratch();
        const helpers = path.join(paths.root, 'helpers');
        fs.mkdirSync(helpers, { recursive: true });
        const daemon = daemonFor(paths, { env: { KELPID_HELPERS_DIR: helpers } });
        await daemon.start();
        await daemon.restored;

        const workspace = daemon.store.getState().workspaces[0];
        expect(workspace).toBeDefined();
        const env = spawnEnvVars(
            daemon.ctx,
            'CCCCCCCC-0000-4000-8000-000000000001',
            workspace as NonNullable<typeof workspace>
        );
        const byKey = Object.fromEntries(env.map((entry) => [entry.key, entry.value]));
        // The bundled CLI shadows whatever the inherited PATH resolves.
        expect(byKey['PATH']?.startsWith(`${helpers}:`)).toBe(true);
        // The injected KELPI_SOCKET is the daemon's own loopback TCP listener…
        expect(byKey['KELPI_SOCKET']).toMatch(/^tcp:127\.0\.0\.1:\d+$/);
        expect(daemon.ctx.controlTransport?.().paneRoute).toBe(byKey['KELPI_SOCKET']);
        // …beside the secret it asks for first (wire-protocol.md §1.3), the run dir's own.
        expect(byKey['KELPI_SOCKET_SECRET']).toBe(readControlSecret(paths.runDir));
        const keys = env.map((entry) => entry.key);
        expect(keys.indexOf('KELPI_SOCKET_SECRET')).toBe(keys.indexOf('KELPI_SOCKET') + 1);

        // …and it ANSWERS: a `ping` over exactly that route, with exactly that env, reaches
        // exactly this daemon.
        const port = Number((byKey['KELPI_SOCKET'] as string).split(':').pop());
        const reply = await new Promise<string>((resolve, reject) => {
            const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
                socket.write(`${JSON.stringify({ command: 'auth', secret: byKey['KELPI_SOCKET_SECRET'] })}\n{"command":"ping"}\n`);
            });
            const chunks: Buffer[] = [];
            socket.on('data', (chunk) => chunks.push(chunk));
            socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
            socket.on('error', reject);
        });
        const parsed = JSON.parse(reply) as { ok: boolean; pid: number };
        expect(parsed.ok).toBe(true);
        expect(parsed.pid).toBe(process.pid);
    }, 20_000);

    it('reuses the remembered HTTP port, and falls back when it is taken', async () => {
        const paths = scratch();
        const first = daemonFor(paths);
        const info = await first.start();
        expect(readPortFile(first.paths)).toBe(info.httpPort);
        await first.stop();
        // The port file deliberately outlives the daemon: the next boot keeps the URL stable.
        expect(readPortFile(first.paths)).toBe(info.httpPort);

        const second = daemonFor(paths, { httpPort: undefined });
        const reused = await second.start();
        expect(reused.httpPort).toBe(info.httpPort);
        await second.stop();

        // A port that is no longer bindable must not stop the daemon from coming up.
        writePortFile(second.paths, 1); // privileged port: bind fails for a normal user
        const third = daemonFor(paths, { httpPort: undefined });
        const fallback = await third.start();
        expect(fallback.httpPort).toBeGreaterThan(1024);
        await third.stop();
    }, 30_000);

    /*
     * §SET-022 / §AGNT-005: `tcp-port` is the one general setting whose effect is a LISTENER,
     * so a Settings write has to move it NOW rather than being filed away for the next boot.
     *
     * Driven through the settings service (the same `set-general-setting` path Settings ▸
     * General ▸ Network uses), against a daemon with no `KELPID_TCP_PORT` in its environment —
     * an env-supplied port deliberately outranks the file and is not re-bound (a dev container
     * asked for that port on the command line).
     */
    it('binds, re-binds and tears down the control TCP listener from a live settings write', async () => {
        const paths = scratch();
        fs.writeFileSync(paths.configPath, 'tcp-port = 0\n');
        const daemon = daemonFor(paths);
        await daemon.start();
        // Read through the same accessor `ping`, `kelpid status` and Settings ▸ Network read, so
        // this asserts what those three report rather than which server object holds it.
        const tcp = (): { requested: number; bound: number | null } | null =>
            (daemon.ctx.controlTransport?.().tcp ?? null) as { requested: number; bound: number | null } | null;
        expect(tcp()).toBeNull();

        daemon.settings.setGeneralSetting('tcp-port', '49222');
        await new Promise((resolve) => setTimeout(resolve, 200));
        const bound = tcp();
        // A port that is already taken on the runner is a legitimate outcome of the same call:
        // what must be true either way is that the daemon TRIED, now, for the new port.
        expect(bound?.requested).toBe(49222);
        if (bound?.bound !== null) expect(bound?.bound).toBe(49222);

        // …and turning it off closes it, without a restart.
        daemon.settings.setGeneralSetting('tcp-port', '0');
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(tcp()).toBeNull();

        // The file is the store, in both directions: the last write is what a hand-edit sees.
        expect(fs.readFileSync(paths.configPath, 'utf8')).toContain('tcp-port = 0');
        await daemon.stop();
    }, 30_000);

    /*
     * The spawn gate, composed (`pty/spawn-gate.ts`).
     *
     * `pid()` is the honest probe here and `has()` is not: a pane whose spawn is still being
     * held deliberately reads as live (a write to it lands, because the write flushes the
     * gate), so only the child process id distinguishes "waiting" from "running".
     */
    it('spawns a fresh install pane immediately when no window is expected', async () => {
        const paths = scratch();
        // A CLI-only daemon: the compat suite, CI, `kelpid start` on a headless box. There is
        // nobody to report a grid, so waiting for one would buy nothing and cost a second.
        const daemon = daemonFor(paths, { bootDeferWindowMs: 0 });
        await daemon.start();

        const paneID = daemon.store.getState().workspaces[0]?.panes[0]?.id as string;
        expect(daemon.pty.pid(paneID)).toEqual(expect.any(Number));
    }, 20_000);

    it('holds that spawn inside the boot window, then gives up and spawns anyway', async () => {
        const paths = scratch();
        // The launched-with-a-window case: nothing is attached yet (the WS server is not even
        // listening when panes are restored), so boot bets on the window that is on its way.
        const daemon = daemonFor(paths, { bootDeferWindowMs: 5000, spawnDeferTimeoutMs: 250 });
        await daemon.start();

        const paneID = daemon.store.getState().workspaces[0]?.panes[0]?.id as string;
        // Nothing has measured the pane, so no shell has printed a prompt at a guessed width.
        expect(daemon.pty.pid(paneID)).toBeUndefined();
        // …and it still reads as a live pane, which is what keeps a `pane send` landing.
        expect(daemon.pty.has(paneID)).toBe(true);

        // No window ever arrives: the wait is bounded, and what follows it is exactly the
        // behaviour this daemon had before the gate existed.
        const deadline = Date.now() + 5000;
        while (daemon.pty.pid(paneID) === undefined && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(daemon.pty.pid(paneID)).toEqual(expect.any(Number));
    }, 20_000);

    /*
     * workspace-feature.md §12.6: no client draws a pane in a background tab, so none will ever
     * measure it, and holding its shell would only cost the gate's whole timeout before the same
     * fallback. It spawns at once, at the share of the pane area the tab on screen measures
     * (`pty/background-size.ts`), not at whichever pane reported last.
     */
    it('never holds a shell opened in a background tab, and sizes it from the tab on screen', async () => {
        const paths = scratch();
        seedIdleShell(paths.dbPath, paths.home);
        // The pane on screen was last drawn at 200x50; some other pane reported 57x13 since.
        fs.writeFileSync(
            path.join(path.dirname(paths.dbPath), 'pane-geometry.json'),
            JSON.stringify({ version: 1, panes: { [PANE]: { cols: 200, rows: 50, at: 1 } }, latest: { cols: 57, rows: 13 } })
        );
        // A window is expected for the whole test, so the gate would hold any pane it is offered.
        const daemon = daemonFor(paths, { bootDeferWindowMs: 60_000, spawnDeferTimeoutMs: 60_000 });
        await daemon.start();

        const background = 'CCCCCCCC-0000-4000-8000-000000000001';
        daemon.store.dispatch({
            type: 'create-tab',
            workspaceID: WORKSPACE,
            tabID: 'CCCCCCCC-0000-4000-8000-0000000000AA',
            focus: false,
            create: { type: 'create-pane', workspaceID: WORKSPACE, paneID: background, now: 1_700_000_000, workingDirectory: paths.home }
        });
        spawnPaneIfShell(daemon.ctx, WORKSPACE, background);
        expect(daemon.pty.pid(background)).toEqual(expect.any(Number));
        expect(daemon.ctx.spawn?.sizeFor?.(background)).toEqual({ cols: 200, rows: 50 });

        // A split on screen is still worth waiting for: a window will measure it.
        const onScreen = 'CCCCCCCC-0000-4000-8000-000000000002';
        daemon.store.dispatch({
            type: 'split-pane',
            workspaceID: WORKSPACE,
            paneID: onScreen,
            sourcePaneID: PANE,
            direction: 'horizontal',
            now: 1_700_000_000,
            focus: false
        });
        spawnPaneIfShell(daemon.ctx, WORKSPACE, onScreen);
        expect(daemon.pty.pid(onScreen)).toBeUndefined();
        expect(daemon.pty.has(onScreen)).toBe(true);
    }, 20_000);

    /**
     * CONT-087 / #115. Boot used to warm the `$VISUAL`/`$EDITOR` resolver, and the real resolver
     * asks the user's LOGIN shell: `zsh -l -i -c`, sourcing `.zprofile` and `.zshrc`. One per
     * daemon is nothing; the root suite boots hundreds and had 40 of them alive at once, which
     * is a load spike with no relation to the code under test and which killed two promotes.
     *
     * So a full `start()` (restore, listeners, migrations, watchers, the lot) must not ask the
     * resolver anything. The only caller is `markdown-external-editor {action:"open"}` in
     * `ws/desktop.ts`, and `desktop.test.ts` covers that it does ask.
     */
    it('never asks the editor resolver at boot, so no daemon forks a login shell (#115)', async () => {
        const asked: string[] = [];
        const daemon = daemonFor(scratch(), {
            editor: {
                current: () => {
                    asked.push('current');
                    return null;
                },
                resolve: async () => {
                    asked.push('resolve');
                    return null;
                },
                buildCommand: () => {
                    asked.push('buildCommand');
                    return null;
                }
            }
        });
        await daemon.start();
        await daemon.restored;
        // A tick, in case boot queued the ask rather than making it inline.
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(asked).toEqual([]);
    });

    it('cuts a LIVE paired-device session when the registry revokes it (the watcher path)', async () => {
        const paths = scratch();
        const devicesFile = path.join(paths.root, 'devices.json');
        const daemon = daemonFor(paths, { env: { KELPID_DEVICES_PATH: devicesFile } });
        const info = await daemon.start();

        // Pair exactly as the CLI does — the daemon must notice the file, not a command.
        const minted = mintDevice(devicesFile, 'test-tablet');

        const socket = new WebSocket(`ws://127.0.0.1:${String(info.httpPort)}/ws?token=${minted.token}`);
        cleanups.push(() => socket.close());
        const messages: Record<string, unknown>[] = [];
        const waitFor = (predicate: (m: Record<string, unknown>) => boolean, label: string): Promise<Record<string, unknown>> =>
            new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), 10_000);
                const check = (): void => {
                    const hit = messages.find(predicate);
                    if (hit !== undefined) {
                        clearTimeout(timer);
                        socket.off('message', onMessage);
                        resolve(hit);
                    }
                };
                const onMessage = (): void => check();
                socket.on('message', onMessage);
                check();
            });
        socket.on('message', (data) => {
            messages.push(JSON.parse(String(data)) as Record<string, unknown>);
        });
        await new Promise<void>((resolve, reject) => {
            socket.once('open', () => resolve());
            socket.once('error', reject);
        });
        socket.send(
            JSON.stringify({ type: 'hello', protocolVersion: WS_PROTOCOL_VERSION, token: minted.token })
        );
        await waitFor((m) => m['type'] === 'welcome', 'welcome');

        // The revoke is a plain registry write (write-then-rename); the daemon's watcher must
        // notice on its own and cut the session mid-stream with the reason a client can act on.
        const closed = new Promise<number>((resolve) => socket.once('close', (code) => resolve(code)));
        expect(revokeDevice(devicesFile, minted.device.id)).not.toBeNull();
        const rejected = await waitFor((m) => m['type'] === 'rejected', 'the revoked cut');
        expect(rejected).toMatchObject({ code: 'unauthorized', reason: 'revoked' });
        expect(await closed).toBe(WS_CLOSE_CODES.unauthorized);
    }, 20_000);

    /*
     * #130: a listener that asked for port 0 (a first boot with no port file, or the fallback
     * when the remembered port is taken) must still hand Settings ▸ Remote the port it BOUND.
     * The loopback pairing URL is the observable: it used to read `http://127.0.0.1:0/...`, and
     * the tailnet half of the same number ran `tailscale serve --bg 0`.
     */
    it('pairs against the port the listener bound, on a first boot and on the bind fallback (#130)', async () => {
        const paths = scratch();
        const env = { KELPID_DEVICES_PATH: path.join(paths.root, 'devices.json') };
        const pairOverWs = async (daemon: Daemon, httpPort: number, name: string): Promise<Record<string, unknown>> => {
            // The owner's token: remote-pair is owner-only.
            const token = readToken(daemon.paths) ?? '';
            const socket = new WebSocket(`ws://127.0.0.1:${String(httpPort)}/ws?token=${token}`);
            cleanups.push(() => socket.close());
            const next = (predicate: (m: Record<string, unknown>) => boolean, label: string): Promise<Record<string, unknown>> =>
                new Promise((resolve, reject) => {
                    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), 10_000);
                    const onMessage = (data: unknown): void => {
                        const message = JSON.parse(String(data)) as Record<string, unknown>;
                        if (!predicate(message)) return;
                        clearTimeout(timer);
                        socket.off('message', onMessage);
                        resolve(message);
                    };
                    socket.on('message', onMessage);
                });
            await new Promise<void>((resolve, reject) => {
                socket.once('open', () => resolve());
                socket.once('error', reject);
            });
            const welcome = next((m) => m['type'] === 'welcome', 'welcome');
            socket.send(JSON.stringify({ type: 'hello', protocolVersion: WS_PROTOCOL_VERSION, token }));
            await welcome;
            const reply = next((m) => m['type'] === 'command-reply' && m['id'] === 'pair', 'the pair reply');
            socket.send(
                JSON.stringify({ type: 'command', id: 'pair', payload: { command: 'remote-pair', name, tailnet: false } })
            );
            return (await reply)['reply'] as Record<string, unknown>;
        };
        const loopbackURL = (port: number): RegExp => new RegExp(`^http://127\\.0\\.0\\.1:${String(port)}/\\?token=kd_`);

        // A first boot: no port file, so the listener asks for 0.
        const fresh = daemonFor(paths, { env });
        const info = await fresh.start();
        const first = await pairOverWs(fresh, info.httpPort, 'phone');
        expect(first['ok']).toBe(true);
        expect(first['url']).toMatch(loopbackURL(info.httpPort));
        await fresh.stop();

        // The remembered port cannot be bound, so the listener falls back to asking for 0.
        writePortFile(fresh.paths, 1); // privileged port: bind fails for a normal user
        const fallback = daemonFor(paths, { env, httpPort: undefined });
        const fallbackInfo = await fallback.start();
        expect(fallbackInfo.httpPort).not.toBe(1);
        const second = await pairOverWs(fallback, fallbackInfo.httpPort, 'tablet');
        expect(second['ok']).toBe(true);
        expect(second['url']).toMatch(loopbackURL(fallbackInfo.httpPort));
    }, 30_000);
});

/*
 * agent-lifecycle.md §6.5, wired end to end: a WS window's create with `start_agent` gets its
 * echo and a private prompt file, and a launch still waiting when the daemon stops is reported
 * to THAT window (not broadcast), with its prompt, before the stop closes the WS server (R3).
 */
describe('starting an agent in a new workspace', () => {
    it('reports a launch still waiting at stop to the window that asked, before the socket closes', async () => {
        const paths = scratch();
        const logs: string[] = [];
        const daemon = daemonFor(paths, { onLog: (message) => logs.push(message) });
        const info = await daemon.start();
        const token = readToken(daemon.paths) ?? '';
        const socket = new WebSocket(`ws://127.0.0.1:${String(info.httpPort)}/ws?token=${token}`);
        cleanups.push(() => socket.close());
        const messages: Record<string, unknown>[] = [];
        socket.on('message', (data) => {
            messages.push(JSON.parse(String(data)) as Record<string, unknown>);
        });
        const next = async (predicate: (m: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> => {
            const deadline = Date.now() + 10_000;
            for (;;) {
                const hit = messages.find(predicate);
                if (hit !== undefined) return hit;
                if (Date.now() > deadline) throw new Error('timed out');
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
        };
        await new Promise<void>((resolve, reject) => {
            socket.once('open', () => resolve());
            socket.once('error', reject);
        });
        socket.send(JSON.stringify({ type: 'hello', protocolVersion: WS_PROTOCOL_VERSION, token }));
        await next((m) => m['type'] === 'welcome');

        socket.send(
            JSON.stringify({
                type: 'command',
                id: 'create',
                payload: { command: 'workspace-create', name: 'ENG-1', start_agent: 'claude', agent_prompt: 'Fix the login' }
            })
        );
        const reply = (await next((m) => m['type'] === 'command-reply' && m['id'] === 'create'))['reply'] as Record<string, unknown>;
        expect(reply).toMatchObject({ ok: true, start_agent: 'claude' });
        const promptFile = String(reply['prompt_file']);
        expect(path.dirname(promptFile)).toBe(path.join(path.dirname(paths.dbPath), 'prompts'));
        expect(fs.readFileSync(promptFile, 'utf8')).toBe('Fix the login');
        expect(fs.statSync(promptFile).mode & 0o777).toBe(0o600);
        expect(fs.statSync(path.dirname(promptFile)).mode & 0o777).toBe(0o700);

        // An attached window makes the first spawn wait for its geometry, which this one never
        // sends: the pane has printed nothing, so the line has not been typed when the stop comes.
        const stopped = daemon.stop();
        const frame = await next((m) => m['type'] === 'agent-launch');
        await stopped;
        expect(frame).toMatchObject({
            type: 'agent-launch',
            workspaceID: reply['workspace_id'],
            agent: 'claude',
            outcome: 'failed',
            reason: 'daemon-stopping',
            prompt: 'Fix the login',
            promptFile
        });
        expect(frame).not.toHaveProperty('broadcast');
        expect(messages.filter((m) => m['type'] === 'agent-launch')).toHaveLength(1);
        // The log names the file, never the prompt.
        expect(logs.some((line) => line.includes('failed (daemon-stopping)') && line.includes(promptFile))).toBe(true);
        expect(logs.join('\n')).not.toContain('Fix the login');
    }, 20_000);
});
