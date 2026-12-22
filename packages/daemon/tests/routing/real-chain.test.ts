/**
 * The REAL agent-event chain, end to end — the regression net for the routing fix (7a7875d).
 *
 * Every audit and unit test before that commit validated agent flows by injecting events with
 * the daemon's socket explicitly set. These tests take the hops a Claude Code hook actually
 * takes: a real PTY shell inside a real pane runs a bare `kelpi …` resolved purely from the
 * pane's own environment — the `KELPID_HELPERS_DIR` PATH prepend finds the CLI, the injected
 * `KELPI_SOCKET=tcp:…` routes it to THIS daemon — and the daemon's store must move. Nothing
 * here sets `KELPI_SOCKET` on a command line, calls a dispatcher directly, or touches the
 * production `/tmp/nex.sock` (every daemon lives in a mkdtemp sandbox with its own compat
 * socket path and an ephemeral TCP port).
 *
 * The restart cases prove the resume contract the same way: the session id is bound by an
 * IN-PANE `kelpi event session-start`, the daemon is stopped and a second one booted on the
 * same state, and the respawned pane's own shell runs the typed `claude --resume <id>` —
 * asserted through a fake `claude` shim on the pane PATH that logs its argv. `session-end`
 * through the same in-pane chain must prevent the next restart's resume (issue #178 parity).
 */

import { execFile, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createDaemon, type Daemon } from '../../src/boot/index.js';
import { spawnPaneIfShell } from '../../src/handlers/pane/index.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const cliBundle = path.join(repoRoot, 'packages', 'cli', 'dist', 'kelpi.js');

const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
    while (cleanups.length > 0) {
        const cleanup = cleanups.pop();
        if (cleanup !== undefined) await cleanup();
    }
});

beforeAll(() => {
    // Normally present; a fresh clone's first `vitest run` self-heals rather than red-herrings.
    if (!fs.existsSync(cliBundle)) {
        execSync('pnpm --filter @kelpi/cli build', { cwd: repoRoot, stdio: 'ignore' });
    }
});

interface Sandbox {
    readonly root: string;
    readonly home: string;
    /** The pane-PATH dir: the real `kelpi` CLI + the fake `claude`, exactly what panes resolve. */
    readonly helpers: string;
    /** Where the fake `claude` logs one line of argv per invocation. */
    readonly claudeLog: string;
}

function sandbox(): Sandbox {
    const root = fs.mkdtempSync(path.join('/tmp', 'kelpid-routing-'));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, 'home');
    fs.mkdirSync(home, { recursive: true });
    const helpers = path.join(root, 'helpers');
    fs.mkdirSync(helpers, { recursive: true });
    fs.writeFileSync(
        path.join(helpers, 'kelpi'),
        `#!/bin/sh\nexec "${process.execPath}" "${cliBundle}" "$@"\n`,
        { mode: 0o755 }
    );
    const claudeLog = path.join(root, 'claude-argv.log');
    fs.writeFileSync(path.join(helpers, 'claude'), `#!/bin/sh\necho "$@" >> "${claudeLog}"\n`, {
        mode: 0o755
    });
    return { root, home, helpers, claudeLog };
}

function daemonFor(box: Sandbox): Daemon {
    const daemon = createDaemon({
        // Not a login shell: on macOS a login `/bin/sh` runs path_helper, which moves
        // /usr/local/bin ahead of the helpers dir, so on a machine with Kelpi installed the bare
        // `kelpi` would be the installed app's CLI and not the one under test.
        env: { KELPID_HELPERS_DIR: box.helpers, KELPID_LOGIN_SHELL: '0' },
        home: box.home,
        runDir: path.join(box.root, 'run'),
        controlSocketPath: path.join(box.root, 'kelpi.sock'),
        dbPath: path.join(box.root, 'nex.db'),
        configPath: path.join(box.root, 'config'),
        httpPort: 0,
        settleMs: 50,
        bootDeferWindowMs: 0,
        spawn: { cols: 120, rows: 30, shell: '/bin/sh' }
    });
    cleanups.push(() => daemon.stop());
    return daemon;
}

function firstPane(daemon: Daemon): { id: string; status: string; agentSessionID: string | null } {
    const pane = daemon.store.getState().workspaces[0]?.panes[0];
    expect(pane).toBeDefined();
    const found = pane as NonNullable<typeof pane>;
    return { id: found.id, status: found.status, agentSessionID: found.agentSessionID };
}

async function until(check: () => boolean, timeoutMs = 10_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!check() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return check();
}

/** Give /bin/sh a beat to reach its prompt before typing at it. */
function settle(ms = 1_500): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

const SESSION = 'dddddddd-0000-4000-8000-00000000abcd';

describe('real-chain event routing', () => {
    it('resumes two Codex sessions in their own panes across consecutive cold starts without a new turn', async () => {
        const box = sandbox();
        const log = path.join(box.root, 'codex.log');
        // A shared Codex server runs both hooks with the first pane's environment.
        // An embedded one gets its own. On resume Codex waits for a prompt before
        // running SessionStart, so the stub deliberately sends no hook then.
        fs.writeFileSync(path.join(box.helpers, 'codex'), `#!/bin/sh
if [ "$1" = --help ]; then echo '  --no-daemon'; exit 0; fi
echo "$KELPI_PANE_ID $*" >> "${log}"
if [ "$1" = --no-daemon ]; then
    shift
else
    export KELPI_PANE_ID="$(head -1 "${log}" | cut -d' ' -f1)"
fi
if [ "$1" != resume ]; then
    printf '{"session_id":"%s"}' "$1" | kelpi event session-start --agent codex
fi
exec cat >/dev/null
`, { mode: 0o755 });
        const first = daemonFor(box);
        await first.start();
        await first.restored;
        const workspace = first.store.getState().workspaces[0]!;
        const a = firstPane(first).id;
        const b = 'BBBBBBBB-0000-4000-8000-000000000002';
        first.store.dispatch({ type: 'split-pane', workspaceID: workspace.id, paneID: b, direction: 'horizontal', now: Date.now() });
        spawnPaneIfShell(first.ctx, workspace.id, b);
        const ids = (daemon: Daemon) => daemon.store.getState().workspaces[0]!.panes.map((pane) => pane.agentSessionID);
        const lines = () => fs.readFileSync(log, 'utf8').trim().split('\n');
        first.input.sendText(a, 'codex session-a', { bare: false });
        expect(await until(() => firstPane(first).agentSessionID === 'session-a')).toBe(true);
        first.input.sendText(b, 'codex session-b', { bare: false });
        expect(await until(() => ids(first).includes('session-b'))).toBe(true);
        expect(ids(first)).toEqual(['session-a', 'session-b']);
        await first.stop();

        for (const restart of [1, 2]) {
            const daemon = daemonFor(box);
            await daemon.start();
            expect((await daemon.restored).resumed).toEqual([a, b]);
            expect(await until(() => lines().length >= 2 + 2 * restart)).toBe(true);
            expect(lines().slice(2 * restart).sort()).toEqual([
                `${a} --no-daemon resume session-a`,
                `${b} --no-daemon resume session-b`
            ].sort());
            expect(ids(daemon)).toEqual([null, null]);
            expect(daemon.store.getState().workspaces[0]!.panes.map((pane) => pane.pendingCodexSessionID))
                .toEqual(['session-a', 'session-b']);
            await daemon.stop();
        }
    }, 60_000);

    it('a bare in-pane `kelpi event` moves pane status: idle → running → waitingForInput', async () => {
        const box = sandbox();
        const daemon = daemonFor(box);
        await daemon.start();
        await daemon.restored;
        const pane = firstPane(daemon);
        expect(pane.status).toBe('idle');

        await settle();
        daemon.input.sendText(pane.id, 'kelpi event start', { bare: false });
        expect(await until(() => firstPane(daemon).status === 'running')).toBe(true);

        daemon.input.sendText(pane.id, 'kelpi event stop', { bare: false });
        expect(await until(() => firstPane(daemon).status === 'waitingForInput')).toBe(true);

        // Belt and braces: the pane's shell really carried the injected env (not just "some
        // event from somewhere arrived") — KELPI_PANE_ID names this pane, KELPI_SOCKET this daemon.
        // The secret the route asks for first rides beside it (wire-protocol.md §1.3); its length
        // is printed, never the value.
        daemon.input.sendText(pane.id, 'echo "route=$KELPI_SOCKET pane=$KELPI_PANE_ID secret=${#KELPI_SOCKET_SECRET}"', { bare: false });
        await settle(500);
        const capture = await daemon.term.captureAsync(pane.id, { scrollback: true });
        expect(capture).toContain(`pane=${pane.id}`);
        expect(capture).toMatch(/route=tcp:127\.0\.0\.1:\d+/);
        expect(capture).toContain(`route=${String(daemon.ctx.controlTransport?.().paneRoute)}`);
        expect(capture).toContain('secret=64');
    }, 40_000);

    /**
     * A shell spawned before the daemon had secrets (an update with panes open) has
     * `KELPI_SOCKET` and no `KELPI_SOCKET_SECRET`. Its `kelpi`, from the updated app bundle,
     * reads the run dir's `control.secret`. `KELPID_RUN_DIR` stands in for the run dir the pane
     * resolves from its own HOME, which in this test is the developer's, not the sandbox's.
     */
    it('a pane without KELPI_SOCKET_SECRET still reaches the daemon through the run dir file', async () => {
        const box = sandbox();
        const daemon = daemonFor(box);
        await daemon.start();
        await daemon.restored;
        const pane = firstPane(daemon);

        await settle();
        daemon.input.sendText(pane.id, `unset KELPI_SOCKET_SECRET; export KELPID_RUN_DIR='${path.join(box.root, 'run')}'; kelpi event start`, { bare: false });
        expect(await until(() => firstPane(daemon).status === 'running')).toBe(true);

        // And a wrong secret in the env is refused: the status does not move.
        daemon.input.sendText(pane.id, `KELPI_SOCKET_SECRET=${'0'.repeat(64)} kelpi event stop; echo "wrong=$?"`, { bare: false });
        await settle(1_500);
        expect(firstPane(daemon).status).toBe('running');
        // A hook never fails, even refused.
        expect(await daemon.term.captureAsync(pane.id, { scrollback: true })).toContain('wrong=0');
    }, 40_000);

    /**
     * A shell outlives its daemon once the terminal host holds it, and keeps the env the first
     * daemon gave it. The next daemon re-pins the route's port and reads back the same secret, so
     * that env still works: run the real CLI with exactly the first daemon's pane env against the
     * second daemon.
     */
    it('the env of a pane that outlived a daemon restart still reaches the next daemon', async () => {
        const box = sandbox();
        const first = daemonFor(box);
        await first.start();
        await first.restored;
        const pane = firstPane(first);
        await settle();
        first.input.sendText(pane.id, `env | grep -E '^KELPI_(SOCKET|SOCKET_SECRET|PANE_ID)=' > '${path.join(box.root, 'pane.env')}'`, { bare: false });
        expect(await until(() => fs.existsSync(path.join(box.root, 'pane.env')) && fs.readFileSync(path.join(box.root, 'pane.env'), 'utf8').split('\n').length >= 4)).toBe(true);
        const paneEnv = Object.fromEntries(
            fs.readFileSync(path.join(box.root, 'pane.env'), 'utf8').trim().split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
        );
        expect(Object.keys(paneEnv).sort()).toEqual(['KELPI_PANE_ID', 'KELPI_SOCKET', 'KELPI_SOCKET_SECRET']);
        await first.stop();

        const second = daemonFor(box);
        await second.start();
        await second.restored;
        expect(second.ctx.controlTransport?.().paneRoute).toBe(paneEnv['KELPI_SOCKET']);
        // Asynchronously: the daemon answers on this process's event loop.
        const run = (extra: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> =>
            new Promise((resolve) => {
                execFile(
                    process.execPath,
                    [cliBundle, 'pane', 'list', '--json'],
                    { env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: box.home, KELPI_REQUIRE_SOCKET: '1', ...paneEnv, ...extra }, encoding: 'utf8' },
                    (error, stdout, stderr) => resolve({ code: error === null ? 0 : Number(error.code ?? 1), stdout, stderr })
                );
            });
        const listed = await run({});
        expect(listed.stderr).toBe('');
        expect((JSON.parse(listed.stdout) as unknown[]).length).toBeGreaterThan(0);
        // Without the secret, and with no run dir to read it from, the same route refuses.
        const refused = await run({ KELPI_SOCKET_SECRET: '' });
        expect(refused.code).toBe(1);
        expect(refused.stderr).toContain('missing or wrong control secret');
    }, 60_000);

    it('in-pane session-start binds the session id; restart types `claude --resume` once; session-end prevents the next one', async () => {
        const box = sandbox();
        const first = daemonFor(box);
        await first.start();
        await first.restored;
        const pane = firstPane(first);

        await settle();
        first.input.sendText(
            pane.id,
            `printf '{"session_id":"${SESSION}"}' | kelpi event session-start`,
            { bare: false }
        );
        expect(await until(() => firstPane(first).agentSessionID === SESSION)).toBe(true);
        // The id must be persisted before the restart can resume from it.
        await first.stop();

        // Restart on the same state: the respawned pane's shell runs the typed resume via the
        // fake `claude` on its pane PATH.
        const second = daemonFor(box);
        await second.start();
        await second.restored;
        expect(
            await until(() => {
                try {
                    return fs.readFileSync(box.claudeLog, 'utf8').includes(`--resume ${SESSION}`);
                } catch {
                    return false;
                }
            }, 15_000)
        ).toBe(true);
        expect(
            fs
                .readFileSync(box.claudeLog, 'utf8')
                .split('\n')
                .filter((line) => line.includes('--resume')).length
        ).toBe(1);

        // The resumed session ends cleanly (SessionEnd hook, issue #178): the tracked id is
        // cleared, so the KELPIT restart must not resume it.
        await settle();
        const paneNow = firstPane(second);
        second.input.sendText(
            paneNow.id,
            `printf '{"session_id":"${SESSION}"}' | kelpi event session-end`,
            { bare: false }
        );
        expect(await until(() => firstPane(second).agentSessionID === null)).toBe(true);
        await second.stop();

        const third = daemonFor(box);
        await third.start();
        await third.restored;
        await settle(2_500);
        expect(
            fs
                .readFileSync(box.claudeLog, 'utf8')
                .split('\n')
                .filter((line) => line.includes('--resume')).length
        ).toBe(1);
        expect(firstPane(third).agentSessionID).toBeNull();
    }, 90_000);
});
