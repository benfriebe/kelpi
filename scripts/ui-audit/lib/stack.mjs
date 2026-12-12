/**
 * A throwaway full stack for the audit: a private daemon, a private shell, a private CLI.
 *
 * Isolation is non-negotiable — a developer machine is running the real Kelpi (and, right now,
 * the user's own dev stack on 19733/19734/9223 and /tmp/kelpid-dev*). Every path lives under a
 * fresh `mkdtemp`, the control socket is `<tmp>/kelpid.sock` and never `/tmp/kelpi.sock`, ports are
 * ephemeral and explicitly re-drawn if they collide with the reserved dev ports, and Electron
 * gets its own `--user-data-dir`. The pattern is lifted from
 * `packages/shell/scripts/web-smoke.mjs`, which has the same constraints.
 */

import { ownDesktopResource, assertDesktopActive, waitForDesktopChildExit, spawnDesktopHelper } from './desktop-lifecycle.mjs';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { bundleHash, cacheDecision, writeRecordedHash } from './build-cache.mjs';
import { DESKTOP_TEST_PORT } from './desktop-slot.mjs';

/** The daemon's socket and token file version (`daemon-v2.sock`, `daemon-v2.token`). */
export const PROTOCOL_VERSION = 2;
/** The WebSocket hello's `protocolVersion`: `WS_PROTOCOL_VERSION` in packages/protocol/src/ws/messages.ts. */
export const WS_PROTOCOL_VERSION = 4;

/** The user's dev stack and the desktop reservation: never allocate these to a sandbox. */
export const RESERVED_PORTS = new Set([19733, 19734, 9223, 19400, DESKTOP_TEST_PORT]);

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const raceTimeout = (ms) =>
    new Promise((resolve) => {
        setTimeout(resolve, ms).unref?.();
    });

export async function freePort() {
    for (let attempt = 0; attempt < 40; attempt++) {
        const port = await new Promise((resolve, reject) => {
            const server = net.createServer();
            server.on('error', reject);
            server.listen(0, '127.0.0.1', () => {
                const { port: chosen } = server.address();
                server.close(() => resolve(chosen));
            });
        });
        if (!RESERVED_PORTS.has(port)) return port;
    }
    throw new Error('could not find a free non-reserved port');
}

export async function waitFor(label, predicate, timeoutMs = 30_000, intervalMs = 150) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await predicate();
        if (value !== undefined && value !== null && value !== false) return value;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
        await sleep(intervalMs);
    }
}

export function run(command, args, opts = {}) {
    return new Promise((resolve, reject) => {
        const child = spawnDesktopHelper(command, args, { cwd: opts.cwd, env: { ...process.env, ...opts.env } });
        // Every child, not just the ones that host a window — see `clearBackgroundTaskPolicy`.
        // `buildAll`, `packageApp` and the `codesign` check all come through here, and
        // `packageApp` in particular is a minute of first-touch I/O over a 250 MB bundle, which
        // is precisely the shape DARWIN_BG throttles.
        clearBackgroundTaskPolicy(child.pid);
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk) => (stdout += chunk));
        child.stderr.on('data', (chunk) => (stderr += chunk));
        child.on('error', reject);
        child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
    });
}

/**
 * Clear a just-spawned child's **external** background task policy.
 *
 * The name and the paragraphs below used to say "the policy it INHERITED", and that is measurably
 * not what this does — §N22's residual lane, `docs/audit/n22-darwin-bg/`. The policy has two
 * components. The **internal** one is self-applied and is carried across `fork`/`exec` into every
 * descendant; the **external** one is applied by another process and is not inherited at all.
 * `taskpolicy -B -p <pid>` writes only the external one, so on a child that INHERITED `DARWIN_BG`
 * it changes nothing: measured with the kernel's own `PROC_FLAG_DARWINBG`, such a child reads
 * `flag=1` before and after the call, and the children it then spawns are throttled too. Read with
 * `getpriority(PRIO_DARWIN_PROCESS, <other pid>)` it *looks* cleared — that call returns only the
 * external component, which is why the original measurement read as a success.
 *
 * It is kept because it is cheap (~1.3 ms per child) and it does clear a genuine external override
 * (`taskpolicy -b -p <pid>` applied to a running process). What it is not is a fix for the
 * inherited case, and the operative mitigation for that is the one already written down in
 * `docs/audit/README.md`: prefer a quiet machine, and do not start a `--packaged` run from a shell
 * that is itself under `DARWIN_BG`. The two levers that would work are an internal self-clear
 * inside the launched process (`setpriority(PRIO_DARWIN_PROCESS, 0, 0)`, which needs a native call
 * Node does not expose, and must precede Electron's helper spawns) or a LaunchServices launch,
 * which drops the policy outright.
 *
 * Applied to EVERY child the harness makes — the dev shell, the packaged app, the daemon, each
 * build step, every CLI probe, and each shard's child process — and not only to the packaged
 * launch it was written for. A `kelpi` probe is a Node cold start and a run makes hundreds of them;
 * `packageApp` is a minute of first-touch I/O over a 250 MB bundle. Both are the shape the policy
 * throttles, and leaving them inherited left the run's non-Electron half on the slow path for no
 * reason. It is one ~1 ms `taskpolicy` exec per child, best-effort.
 *
 * A run started from an agent session or a CI shell is usually running under `DARWIN_BG`: macOS
 * throttles its disk I/O hard and coalesces its timers, and every child inherits that. The dev
 * shell shrugs it off; the **packaged** app does not, because its cold start is mostly
 * first-touch I/O — a 250 MB signed bundle to page in and validate, asar integrity, the staged
 * `Resources` payload. Under the background policy that start *freezes*: with a timestamped boot
 * log, the app's whole main process went silent between two adjacent lines for 49.6 s and then
 * finished every pending task inside 300 ms. Nothing answers while it is frozen — not the window
 * load, not the DevTools port — which is exactly N22's "the port listens and never replies", and
 * it is why the packaged path still looked like a coin flip after the code-signing half was fixed.
 *
 * Measured, packaged, harness-daemon shape: `-B` on the child attached in 191–207 ms on 7 of 8
 * launches; without it, 1 of 8 (the rest never answered inside 15 s). It has to be the CHILD's
 * pid — clearing the policy on this process first does not propagate to what it spawns (measured:
 * 0/4), and the residual lane explains why: an EXTERNAL clear is not inherited either, so neither
 * end of that call reaches a child's internal policy. Best-effort: a missing `taskpolicy` just
 * leaves the policy as it was.
 */
export function clearBackgroundTaskPolicy(pid) {
    if (process.platform !== 'darwin' || pid === undefined) return;
    try {
        spawnSync('/usr/sbin/taskpolicy', ['-B', '-p', String(pid)], { stdio: 'ignore' });
    } catch {
        // the policy stays as inherited; a packaged run may then be slow to attach
    }
}

function signalGroup(child, signal) {
    try {
        process.kill(-child.pid, signal);
    } catch {
        try {
            child.kill(signal);
        } catch {
            // already gone
        }
    }
}

function releaseChild(child) {
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.unref();
}

// ── builds ──────────────────────────────────────────────────────────────────────────

/**
 * Rebuild every bundle the audit drives, from source, at the moment the run starts.
 *
 * This is what makes the harness safe to re-run while other agents are editing the tree: the
 * screenshots always describe the working copy as it is right now, never a stale `dist/`.
 *
 * "From source" is the promise; "unconditionally" never was. Each bundle is content-hashed over
 * its declared inputs (`./build-cache.mjs`) and skipped when that hash matches the one the last
 * build recorded beside its `dist/`. Measured on this tree: 2.5 s for all four cold, 0.05 s when
 * all four are cached. The saving is small because esbuild and vite are fast here — the reason it
 * is worth having is the *sharded* run, where the parent builds once and N children would
 * otherwise race four `pnpm build`s against the same `dist/` trees and against each other.
 * `force: true` (`--force-build`) bypasses it. Either way the decision is logged per bundle, so a
 * skip is never a silent one.
 */
export async function buildAll(repoRoot, { log = () => {}, force = false } = {}) {
    const steps = [
        ['daemon', ['pnpm', ['--filter', '@kelpi/daemon', 'build'], { cwd: repoRoot }]],
        ['cli', ['pnpm', ['--filter', '@kelpi/cli', 'build'], { cwd: repoRoot }]],
        ['client', ['pnpm', ['--filter', '@kelpi/client', 'build'], { cwd: repoRoot }]],
        ['shell', ['node', [path.join(repoRoot, 'packages', 'shell', 'scripts', 'bundle.mjs')], { cwd: path.join(repoRoot, 'packages', 'shell') }]]
    ];
    const built = {};
    for (const [name, [command, args, opts]] of steps) {
        const decision = cacheDecision(repoRoot, name, { force });
        if (decision.cached) {
            log(`${name}: cached — ${decision.reason}`);
            built[name] = 'cached';
            continue;
        }
        log(`building ${name}… (${decision.reason})`);
        const result = await run(command, args, opts);
        if (result.code !== 0) {
            throw new Error(`${name} build failed (exit ${String(result.code)}):\n${result.stdout}${result.stderr}`);
        }
        // Recorded only AFTER a successful build, and re-hashed rather than reusing the decision's
        // hash: a bundle step that writes into its own input tree (or a concurrent edit landing
        // mid-build) would otherwise record a hash for a tree that no longer exists.
        writeRecordedHash(repoRoot, name, bundleHash(repoRoot, name));
        built[name] = 'built';
    }
    return built;
}

// ── sandbox ─────────────────────────────────────────────────────────────────────────

export async function makeSandbox(repoRoot, { label = 'audit', clientDir, auditWindow, harnessWindow, terminalHost = false } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `nexaudit-${label}-`));
    const home = path.join(root, 'home');
    const userData = path.join(root, 'electron');
    const work = path.join(root, 'work');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(userData, { recursive: true });
    fs.mkdirSync(work, { recursive: true });

    const socketPath = path.join(root, 'kelpid.sock');
    // The live app's socket AND the legacy app's: the rename moved the live one to
    // /tmp/kelpi.sock and this guard had only ever named /tmp/nex.sock (#61).
    if (socketPath === '/tmp/kelpi.sock' || socketPath === '/tmp/nex.sock' || socketPath.startsWith('/tmp/kelpid-dev')) {
        throw new Error('refusing to touch a non-sandbox socket path');
    }

    const configPath = path.join(root, 'config');
    fs.writeFileSync(configPath, '');

    // The GHOSTTY config the daemon parses for the terminal palette and now WRITES for
    // Settings ▸ Appearance (SET-039…041). Pinned explicitly rather than left to resolve under
    // the sandbox HOME, so an appearance step can read the exact file the daemon touched and a
    // stray resolution change can never point it at the developer's own.
    const ghosttyConfigPath = path.join(root, 'ghostty-config');
    // `KELPI_AUDIT_GHOSTTY_EXTRA` seeds extra lines BEFORE the shell starts. It exists for the
    // one setting the shell can only act on at window creation: `background-opacity` decides
    // whether the BrowserWindow is transparent (APP-012 / SET-049), and no in-run gesture can
    // change that. Unset (the default) this is a no-op and the sandbox is byte-identical.
    const extraGhostty = process.env['KELPI_AUDIT_GHOSTTY_EXTRA'] ?? '';
    fs.writeFileSync(
        ghosttyConfigPath,
        `# audit sandbox ghostty config\nbackground = #0a0a0c\n${extraGhostty === '' ? '' : `${extraGhostty}\n`}`
    );

    const httpPort = await freePort();
    const controlPort = await freePort();
    const debugPort = await freePort();

    // What the packaged app stages at Resources/cli and hands over as KELPID_HELPERS_DIR: a
    // `kelpi` the daemon prepends to every pane's PATH. With it, a bare `kelpi event …` typed (or
    // hook-fired) INSIDE a sandbox pane resolves this repo's CLI and routes via the pane's
    // injected KELPI_SOCKET — the same chain a real install's Claude Code hooks take. Without
    // it, in-pane `kelpi` resolution falls to the audit machine's own PATH (often the Swift
    // app's helper), which is exactly the ambiguity the routing fix exists to remove.
    const helpersDir = path.join(root, 'helpers');
    fs.mkdirSync(helpersDir, { recursive: true });
    fs.writeFileSync(
        path.join(helpersDir, 'kelpi'),
        `#!/bin/sh\nexec "${process.execPath}" "${path.join(repoRoot, 'packages', 'cli', 'dist', 'kelpi.js')}" "$@"\n`,
        { mode: 0o755 }
    );

    // workspace-feature.md §11: the daemon's `gh`, so no sandbox ever reaches GitHub. Unscripted
    // it is a logged-out gh (no PR glyphs anywhere); `driver.scriptGh` gives it answers. Outside
    // `helpers/` on purpose: that directory is on every pane's PATH, and a pane's `gh` is real.
    const ghStubDir = path.join(root, 'gh-stub');
    fs.mkdirSync(ghStubDir, { recursive: true });
    const ghStub = path.join(ghStubDir, 'gh');
    fs.writeFileSync(
        ghStub,
        `#!/bin/sh\nexec "${process.execPath}" "${path.join(repoRoot, 'scripts', 'ui-audit', 'fixtures', 'gh-stub.mjs')}" "$@"\n`,
        { mode: 0o755 }
    );

    const env = {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: home,
        KELPID_RUN_DIR: path.join(root, 'run'),
        KELPID_SOCKET_PATH: socketPath,
        KELPID_TCP_PORT: String(controlPort),
        KELPID_DB_PATH: path.join(root, 'nex.db'),
        KELPID_CONFIG_PATH: configPath,
        KELPID_GHOSTTY_CONFIG: ghosttyConfigPath,
        KELPID_HTTP_PORT: String(httpPort),
        KELPID_HTTP_HOST: '127.0.0.1',
        KELPID_ENTRY: path.join(repoRoot, 'packages', 'daemon', 'dist', 'kelpid.js'),
        KELPID_HELPERS_DIR: helpersDir,
        KELPI_GH: ghStub,
        KELPI_AUDIT_GH_CONTROL: path.join(root, 'gh-control.json'),
        // Plain shells, not login shells (#280): a login shell's `path_helper` would put
        // /usr/local/bin (often the installed app's `kelpi`) ahead of this repo's CLI above. The
        // sandbox already inherits the full PATH, so it loses nothing.
        KELPID_LOGIN_SHELL: '0',
        /*
         * The terminal host (docs/terminal-host.md) keeps shells alive across a daemon restart.
         * Off unless a scenario asks for it: `restartableDaemon` promises that a restart is a
         * real crash with every PTY gone, and a host is a detached process the harness's
         * pipe-death watchdog cannot reach. `cleanup()` ends any host a sandbox did start.
         */
        KELPID_TERMINAL_HOST: terminalHost ? '1' : '0',
        // Harness marker: a shell/daemon that sees this exits when its stdout pipe dies,
        // instead of orphaning a window when the harness (or a probe script) is hard-killed.
        KELPI_HARNESS: '1',
        // The test-only control channel (`packages/shell/src/harness.ts`): the native surfaces
        // CDP cannot reach (the application menu and its accelerators, native dialogs, the dock
        // bounce). Under the sandbox root for the same reason `kelpid.sock` is: it dies with it.
        KELPI_HARNESS_SOCKET: path.join(root, 'harness.sock'),
        /*
         * Where every shell this sandbox ever launches puts its window
         * (`packages/shell/src/audit-window.ts`).
         *
         * It lives on the SANDBOX rather than in the caller's `extraEnv` because a run launches
         * the shell more than once: `reattach-after-relaunch` quits it and starts another, with
         * its own `extraEnv` that knows nothing about placement. With the value only in the
         * caller's hands, the last two steps of every run silently got a differently-placed
         * window from the other 116 — which is exactly the kind of split a fidelity comparison
         * is supposed to detect and this one would have hidden. `extraEnv` still wins where a
         * caller passes it, so nothing loses the ability to override.
         */
        ...(auditWindow === undefined ? {} : { KELPI_AUDIT_WINDOW: auditWindow }),
        /*
         * The harness functional lane's placement (#65), the scenario runner's half of the same
         * mechanism: `hidden` | `offscreen` | `onscreen`, read by `audit-window.ts` only when
         * KELPI_HARNESS_SOCKET (set above, for every sandbox) is also set. Anything else, this
         * one included, leaves the shell building a user's window.
         *
         * On the sandbox for the same reason `auditWindow` is: a scenario that relaunches the
         * shell must get the same placement the first one had, or a run reports on two different
         * windows. Two variables rather than reusing KELPI_AUDIT_WINDOW because the two lanes
         * must stay independently gated: this one must never turn a probe into an audit run.
         */
        ...(harnessWindow === undefined ? {} : { KELPI_HARNESS_WINDOW: harnessWindow }),
        // The lane's throttling escape hatch (`KELPI_HARNESS_WINDOW_THROTTLE=0` turns Chromium's
        // background throttling off, the way the audit's lane does), forwarded from this process
        // so "what does the flag actually buy?" stays a question you answer by running the
        // scenarios twice rather than by arguing. Unset (normal use) this is a no-op.
        ...(process.env['KELPI_HARNESS_WINDOW_THROTTLE'] === undefined
            ? {}
            : { KELPI_HARNESS_WINDOW_THROTTLE: process.env['KELPI_HARNESS_WINDOW_THROTTLE'] }),
        // `KELPI_HARNESS_QUIET_NOTIFICATIONS=1` (#67): the channel records every notification
        // either way; this stops the shell also POSTING them to the machine's notification
        // centre. Forwarded from this process for the same reason the throttle flag is, the
        // sandbox env is closed, so a variable a human exported would otherwise never arrive, 
        // and unset (normal use) it is a no-op and the toasts appear as they always have.
        ...(process.env['KELPI_HARNESS_QUIET_NOTIFICATIONS'] === undefined
            ? {}
            : { KELPI_HARNESS_QUIET_NOTIFICATIONS: process.env['KELPI_HARNESS_QUIET_NOTIFICATIONS'] }),
        ...(clientDir === undefined ? {} : { KELPID_CLIENT_DIR: clientDir })
    };

    return {
        root,
        home,
        work,
        env,
        userData,
        configPath,
        ghosttyConfigPath,
        socketPath,
        harnessSocket: env.KELPI_HARNESS_SOCKET,
        helpersDir,
        httpPort,
        controlPort,
        debugPort,
        runDir: env.KELPID_RUN_DIR,
        base: `http://127.0.0.1:${String(httpPort)}`,
        cleanup() {
            killSandboxHosts(env.KELPID_RUN_DIR);
            fs.rmSync(root, { recursive: true, force: true });
        }
    };
}

/**
 * End every terminal host a sandbox's daemons started (its pid records sit in the run dir), and
 * with it every shell it kept. A host is detached by design, so nothing else would; it would
 * notice its socket vanish with the sandbox within seconds, but a leak test runs faster.
 */
export function killSandboxHosts(runDir) {
    let names;
    try {
        names = fs.readdirSync(runDir);
    } catch {
        return;
    }
    for (const name of names) {
        if (!/^host-v\d+\.pid$/.test(name)) continue;
        try {
            const { pid } = JSON.parse(fs.readFileSync(path.join(runDir, name), 'utf8'));
            if (Number.isInteger(pid) && pid > 0) process.kill(pid, 'SIGKILL');
        } catch {
            // no record, or already gone
        }
    }
}

// ── daemon ──────────────────────────────────────────────────────────────────────────

/**
 * `packaged: true` runs the daemon the app *ships* — `Contents/Resources/daemon/kelpid.js` under
 * the bundled `Contents/Resources/node`, with the packaged `node-pty` behind every PTY — instead
 * of the working tree's `dist/`.
 *
 * The harness starts the daemon before the shell, and the shell then *discovers* it rather than
 * spawning one (`daemon ready … (spawned=false)`). So in a `--packaged` run this is the only
 * thing that decides whether the daemon under test is the shipped one; leaving it on the working
 * tree's build would have quietly re-introduced exactly the gap N22 is about.
 */
export function startDaemon(sandbox, { repoRoot, verbose = false, packaged = false }) {
    assertDesktopActive();
    const entry = packaged ? path.join(packagedResource(repoRoot, 'daemon'), 'kelpid.js') : path.join(repoRoot, 'packages', 'daemon', 'dist', 'kelpid.js');
    const runtime = packaged ? packagedResource(repoRoot, 'node') : process.execPath;
    const lines = [];
    const child = spawn(runtime, [entry, 'start', '--foreground'], {
        cwd: repoRoot,
        env: sandbox.env,
        stdio: ['ignore', 'pipe', 'pipe']
    });
    clearBackgroundTaskPolicy(child.pid);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    const collect = (chunk) => {
        lines.push(chunk);
        if (verbose) process.stderr.write(`[daemon] ${chunk}`);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);

    let exited = false;
    child.on('exit', () => (exited = true));

    return ownDesktopResource({
        child,
        text: () => lines.join(''),
        get exited() {
            return exited;
        },
        /**
         * SIGTERM (a full stop) by default; SIGUSR2 asks a terminal-host daemon to hand its
         * terminals over instead (docs/terminal-host.md §6), which may first wait up to 10 s for a
         * restore in progress, so it gets a longer window before the SIGKILL.
         */
        async stop(signal = 'SIGTERM') {
            if (exited) {
                releaseChild(child);
                return;
            }
            child.kill(signal);
            const windowMs = signal === 'SIGUSR2' ? 20_000 : 8000;
            await Promise.race([new Promise((resolve) => child.on('exit', resolve)), raceTimeout(windowMs)]);
            if (!exited) child.kill('SIGKILL');
            await waitForDesktopChildExit(child);
            releaseChild(child);
        }
    }, 'stop');
}

/**
 * One sandbox's daemon, restartable in place: `start()`, `stop()`, `restart()`.
 *
 * WHY THIS EXISTS (#199). Stopping the PRIMARY daemon under a live window is the only honest way
 * to press what the client does when the connection goes: the presenter slots' rule 3 fallback,
 * PluginView's "Connecting to daemon…" placeholder, the reconnect backoff, and every promise a
 * plugin was awaiting when the socket died. `startDaemon` gives one process and no way back, so
 * a scenario that wanted the arm had to re-implement the stop-and-start pair itself. Two already
 * carry a hand-rolled half of it (`scripts/scenarios/plugin-remote.mjs` line 55 and
 * `plugin-document-features.mjs`, both for a SECOND daemon), and both are left alone deliberately:
 * this is the shape they could adopt later, not a rewrite of what already works.
 *
 * Restarting IN PLACE is what makes the arm mean anything. `makeSandbox` fixes the run dir, the
 * socket path, the HTTP and control ports and the database, and the daemon's token is minted once
 * and re-read on every later start (`daemon/src/lifecycle/rundir.ts` ▸ `ensureToken`), so the
 * process that comes back is the same daemon identity at the same address. The client's saved
 * token is still good, its reconnect finds a listener, and what the window does in between is the
 * behaviour under test rather than an artefact of a new address.
 *
 * Three limits worth knowing before writing a check against it:
 *
 *   - `start()` waits for `/healthz` and then PROVES the identity. Healthz answering is not the
 *     client having reconnected (the window's own `data-connection` is the only authority on
 *     that, and a scenario waits for it), and it is not even proof that the process this handle
 *     spawned is the one answering: `kelpid start --foreground` probes first and, finding a live
 *     daemon, prints "kelpid already running" and exits 0 (`daemon/src/main.ts` ▸ `commandStart`).
 *     A survivor answers healthz, so a stop that silently failed would leave `start()` bumping
 *     `generation` and reporting a dead launcher's pid for a restart that never happened. So the
 *     launcher is checked for having exited, and `assertSandboxDaemon` then pings the control
 *     port and refuses anything but this child's own pid.
 *   - Every PTY the old daemon owned dies with it. A restart is a real daemon crash, not a
 *     handover, so a pane's shell is a NEW process afterwards and a scenario that reads pane text
 *     across the restart must say which side of it each reading came from. In a multi-scenario
 *     run that is EVERY pane in the instance, not only the restarting scenario's.
 *   - A stop that takes eight seconds and ends in SIGKILL is a daemon bug rather than a slow
 *     machine. That was issue #212, FIXED on 2026-09-14: `ws/server.ts` ▸ `stop()` used to close
 *     the WebSockets it tracks and then await `server.close()`, whose callback waits for every
 *     connection to drain, so Chromium's leftover HTTP sockets (the client document, and the
 *     `/plugin-assets/...` fetches that build each plugin view's srcDoc) held the listener open;
 *     `boot/compose.ts` then sat in `ws.stop()` until `startDaemon`'s SIGTERM window elapsed, and
 *     the SIGKILL landed after `persistence.flush()` and `pty.killAll()`, so what it skipped was
 *     `persistence.close()`, `clearRunFiles(paths)` and the final `kelpid stopped` line. That is
 *     why a sandbox that had just rebuilt plugin views stopped in eight seconds while an idle one
 *     stopped in twelve milliseconds. `closeAsync` now sweeps the idle connections at once and
 *     destroys whatever is left 250 ms later, so every stop measured since has been 9 to 20 ms.
 *     Keep reporting the reading rather than papering over it: a stop at the cap now means a
 *     REGRESSION. `lastStopMs` reports it and a scenario prints it.
 *
 * `text()` spans restarts (the stopped processes' output is kept), `pid` and `child` are whichever
 * process is current, and `generation` counts the starts, which is the cheapest proof that a
 * restart really replaced the process rather than finding a survivor.
 */
export function restartableDaemon(sandbox, { healthzMs = 30_000, ...daemonOptions } = {}) {
    let current = null;
    let generation = 0;
    let stopMs = null;
    let startMs = null;
    /** Every stopped process's output, so a restart does not erase the evidence from before it. */
    const previous = [];
    const handle = {
        get child() {
            return current?.child ?? null;
        },
        get pid() {
            return current?.child?.pid ?? null;
        },
        /** How many daemon processes this sandbox has had: 1 after `boot`, 2 after one restart. */
        get generation() {
            return generation;
        },
        /** True while no process of this sandbox's is running, which a stop is allowed to leave. */
        get exited() {
            return current === null || current.exited;
        },
        text: () => `${previous.join('')}${current === null ? '' : current.text()}`,
        /**
         * How long the last `stop()` and the last `start()` took, in ms, or null before each has
         * happened. Worth printing beside a restart rather than only its total: a `stopMs` at or
         * above 8000 is `startDaemon`'s SIGTERM window elapsing and the SIGKILL behind it, which
         * was issue #212 (the unclosed sockets above) rather than a slow machine. Seen on this
         * tree in 9 of 14 `plugin-interaction-presenters` runs, which rebuilds plugin views
         * shortly before its restart, and in none of `plugin-settings-presenter`'s 9; since the
         * fix, in none of either. A reading at the cap is now a regression to chase, not a
         * known bug to note.
         */
        get lastStopMs() {
            return stopMs;
        },
        get lastStartMs() {
            return startMs;
        },
        /**
         * Spawn one if none is running, wait for `/healthz`, and prove the daemon answering is
         * the child just spawned. A no-op on a live daemon.
         *
         * The proof is the point (see the doc above): a `kelpid start --foreground` that finds a
         * survivor prints "already running" and exits 0, and the survivor answers healthz, so
         * without this a restart that never happened would still bump `generation` and hand back
         * a pid. Both failures throw rather than being reported, because every assertion a
         * scenario makes after a restart is built on this one.
         */
        async start() {
            if (current !== null && !current.exited) return handle;
            const began = Date.now();
            const started = startDaemon(sandbox, daemonOptions);
            current = started;
            generation += 1;
            clearBackgroundTaskPolicy(started.child?.pid);
            await waitForHealthz(sandbox.base, healthzMs);
            if (started.exited) {
                throw new Error(
                    `the daemon launcher exited before healthz: something else is already answering ${sandbox.base}. ` +
                        `Its output was: ${started.text().trim().slice(0, 400)}`
                );
            }
            /*
             * Retried only on a CONNECTION failure: the control listener can come up a beat after
             * the HTTP one, and a ping that cannot connect yet says nothing. A pid MISMATCH is a
             * verdict and is rethrown at once.
             */
            const deadline = Date.now() + 10_000;
            for (;;) {
                try {
                    await assertSandboxDaemon(sandbox, started.child?.pid);
                    break;
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    if (message.startsWith('WRONG DAEMON') || Date.now() > deadline) throw error;
                    await sleep(150);
                }
            }
            startMs = Date.now() - began;
            return handle;
        },
        /**
         * SIGTERM, then SIGKILL after 8 s. Safe to call twice and safe to call on a dead one.
         *
         * The reference is held until the stop SETTLES, and given up only when it succeeded. A
         * handle that forgot its process the moment it signalled it would report `exited` while
         * the thing was still running, drop that generation's output from `text()`, and let the
         * next `start()` spawn a second daemon onto these ports if the stop had thrown.
         */
        async stop({ handoff = false } = {}) {
            if (current === null) return handle;
            const began = Date.now();
            const stopping = current;
            try {
                await stopping.stop(handoff ? 'SIGUSR2' : 'SIGTERM');
                current = null;
                previous.push(stopping.text());
            } finally {
                stopMs = Date.now() - began;
            }
            return handle;
        },
        /**
         * `{ handoff: true }` on a `terminalHost` sandbox: the old daemon hands its terminals to
         * the host and the new one adopts them, so shells SURVIVE this restart (the opposite of
         * the contract above). The successor is still this harness's child, as it must be: a
         * detached one would trip the KELPI_HARNESS watchdog.
         */
        async restart({ handoff = false } = {}) {
            await handle.stop({ handoff });
            return await handle.start();
        }
    };
    return handle;
}

/**
 * The line a raw TCP caller writes before anything else (wire-protocol.md §1.3): the sandbox
 * daemon's control secret, from its own run dir. The CLI finds the same file itself through
 * the `KELPID_RUN_DIR` that `makeCli` gives it.
 */
export function controlAuthLine(sandbox) {
    const secret = fs.readFileSync(path.join(sandbox.runDir, 'control.secret'), 'utf8').trim();
    return `${JSON.stringify({ command: 'auth', secret })}\n`;
}

const authProxies = new WeakMap();

/**
 * The port of a loopback relay to `sandbox.controlPort` for a CLI that predates the control
 * secret (the shipped Swift `nex`): each connection gets the auth line first, read fresh from
 * the run dir (so a daemon that starts later, or restarts, is still met), and then both
 * directions are piped untouched, half-closes included. One per sandbox, and unref'd, so it
 * never holds a script open.
 */
export async function controlAuthProxyPort(sandbox) {
    let pending = authProxies.get(sandbox);
    if (pending === undefined) {
        pending = new Promise((resolve, reject) => {
            const server = net.createServer((client) => {
                const upstream = net.createConnection({ host: '127.0.0.1', port: sandbox.controlPort, family: 4 });
                const drop = () => {
                    client.destroy();
                    upstream.destroy();
                };
                client.on('error', drop);
                upstream.on('error', drop);
                try {
                    upstream.write(controlAuthLine(sandbox));
                } catch {
                    drop();
                    return;
                }
                client.pipe(upstream);
                upstream.pipe(client);
            });
            server.on('error', reject);
            server.listen(0, '127.0.0.1', () => {
                server.unref();
                resolve(server.address().port);
            });
        });
        authProxies.set(sandbox, pending);
    }
    return await pending;
}

/**
 * Identity pre-flight: prove the process answering the sandbox control port IS the daemon
 * this harness just spawned, before any step mutates anything. `ping` replies with the
 * daemon's own `pid` (socket-handlers.md §10); comparing it against the spawned child's pid
 * catches every wrong-process shape at once — a stale route env, a dead sandbox daemon with
 * a squatter on its port, or a future rename that severs the harness from the CLI again.
 * Throws (aborting the whole run) on any mismatch; a wipe of the live instance is what this
 * refusal is cheaper than (2026-08-31).
 */
export async function assertSandboxDaemon(sandbox, expectedPid, timeoutMs = 10_000) {
    const reply = await new Promise((resolve, reject) => {
        const socket = net.createConnection({ host: '127.0.0.1', port: sandbox.controlPort, family: 4 });
        let data = '';
        const timer = setTimeout(() => {
            socket.destroy();
            reject(new Error(`identity ping to 127.0.0.1:${String(sandbox.controlPort)} timed out`));
        }, timeoutMs);
        timer.unref();
        socket.on('error', (error) => {
            clearTimeout(timer);
            reject(new Error(`identity ping failed: ${String(error.message ?? error)}`));
        });
        socket.on('connect', () => socket.write(`${controlAuthLine(sandbox)}{"command":"ping"}\n`));
        socket.on('data', (chunk) => (data += String(chunk)));
        socket.on('close', () => {
            clearTimeout(timer);
            resolve(data);
        });
        socket.setEncoding('utf8');
    });
    let parsed;
    try {
        parsed = JSON.parse(reply.split('\n').find((line) => line.trim().length > 0) ?? '');
    } catch {
        throw new Error(`identity ping got a non-JSON reply from 127.0.0.1:${String(sandbox.controlPort)}: ${reply.slice(0, 200)}`);
    }
    const answeringPid = parsed?.pid;
    if (answeringPid !== expectedPid) {
        throw new Error(
            `WRONG DAEMON on 127.0.0.1:${String(sandbox.controlPort)}: ping answered by pid ${String(answeringPid)}, ` +
                `but this harness spawned pid ${String(expectedPid)}. Refusing to run a single step — ` +
                'a mutating audit against the wrong daemon wipes real state.'
        );
    }
}

export async function waitForHealthz(base, timeoutMs = 30_000) {
    return await waitFor(
        `${base}/healthz`,
        async () => {
            try {
                const response = await fetch(`${base}/healthz`);
                return response.ok;
            } catch {
                return false;
            }
        },
        timeoutMs
    );
}

// ── shell ───────────────────────────────────────────────────────────────────────────

function electronBinary(repoRoot) {
    for (const candidate of [
        path.join(repoRoot, 'packages', 'shell', 'node_modules', '.bin', 'electron'),
        path.join(repoRoot, 'node_modules', '.bin', 'electron')
    ]) {
        if (fs.existsSync(candidate)) return candidate;
    }
    throw new Error('electron is not installed (run pnpm install)');
}

export function packagedApp(repoRoot) {
    return path.join(repoRoot, 'packages', 'shell', 'out', `Kelpi-darwin-${process.arch}`, 'Kelpi.app');
}

/** `Contents/Resources/<name>` — the payload `forge.config.cjs` stages beside `app.asar`. */
export function packagedResource(repoRoot, name) {
    return path.join(packagedApp(repoRoot), 'Contents', 'Resources', name);
}

export function packagedBinary(repoRoot) {
    return path.join(packagedApp(repoRoot), 'Contents', 'MacOS', 'Kelpi');
}

/**
 * Repackage `Kelpi.app` from the bundles `buildAll` just produced.
 *
 * `--packaged` runs are only worth anything if the bundle under the debugger is the one this
 * working tree makes *now*; a run against yesterday's `out/` is a screenshot of yesterday's
 * bugs. `electron-forge package` (not `make`) — the audit drives the `.app`, and building a
 * DMG on top of it would add a minute for nothing.
 */
export async function packageApp(repoRoot, { log = () => {} } = {}) {
    log('packaging Kelpi.app… (~1 min)');
    const result = await run('pnpm', ['--filter', '@kelpi/shell', 'package'], { cwd: repoRoot });
    if (result.code !== 0) {
        throw new Error(`packaging failed (exit ${String(result.code)}):\n${result.stdout}${result.stderr}`);
    }
    return packagedApp(repoRoot);
}

/**
 * Refuse to drive a packaged app whose code signature is broken — N22, and the reason the audit
 * spent the whole port unable to reach shipped bytes.
 *
 * Forge's fuses plugin signs ad-hoc at `packageAfterCopy`; `@electron/packager` then renames the
 * app and its four helper bundles and rewrites their `Info.plist`s, and (with no `osxSign`
 * config) nothing signs again. The bundle still launches, but it runs under the *stale*
 * signature's identity — `tccd` logs it as `com.github.Electron` — and in that state the
 * browser process's `--remote-debugging-port` listener accepts a TCP connection and never
 * answers it: `waitForPageTarget` just burns its 90 s and the run dies with nothing to show.
 * `packages/shell/forge.config.cjs` re-signs in `postPackage` now, so a bundle that fails this
 * check is one built before that fix.
 */
export async function assertPackagedSignature(repoRoot) {
    const appPath = packagedApp(repoRoot);
    if (!fs.existsSync(appPath)) {
        throw new Error(`packaged app is missing: ${appPath} (run \`pnpm --filter @kelpi/shell package\`)`);
    }
    const verify = await run('/usr/bin/codesign', ['--verify', '--strict', appPath]);
    if (verify.code !== 0) {
        throw new Error(
            `the packaged app's code signature is not valid, so CDP cannot attach to it (N22):\n` +
                `  ${verify.stderr.trim().split('\n').join('\n  ')}\n` +
                `Repackage it — \`pnpm --filter @kelpi/shell package\` — which now ad-hoc signs the\n` +
                `finished bundle. (A run started without --no-build does this for you.)`
        );
    }
    return appPath;
}

/**
 * Launch the shell with a remote-debugging port.
 *
 * `packaged: true` runs the real `Kelpi.app` binary (what a user double-clicks); the default runs
 * `electron .` against `packages/shell/dist/main.js`, which is the same main process with a
 * fresh bundle and no 90-second repackage between runs.
 */
export function startShell(sandbox, { repoRoot, packaged = false, verbose = false, extraEnv = {} }) {
    assertDesktopActive();
    const shellRoot = path.join(repoRoot, 'packages', 'shell');
    const binary = packaged ? packagedBinary(repoRoot) : electronBinary(repoRoot);
    if (packaged && !fs.existsSync(binary)) {
        throw new Error(`packaged app is missing: ${binary} (run pnpm --filter @kelpi/shell package)`);
    }
    const args = packaged ? [] : ['.'];
    args.push(`--user-data-dir=${sandbox.userData}`, `--remote-debugging-port=${String(sandbox.debugPort)}`);

    const lines = [];
    const child = spawn(binary, args, {
        cwd: packaged ? sandbox.home : shellRoot,
        env: {
            ...sandbox.env,
            ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
            // #313: a packaged app ignores the sandbox's KELPID_* / KELPI_HARNESS* without this,
            // and would attach to the developer's own daemon instead. A dev shell keeps them anyway.
            ...(packaged ? { KELPI_SHELL_ENV_OVERRIDES: '1' } : {}),
            ...extraEnv
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true
    });
    // Before anything else: the packaged app's cold start must not run under DARWIN_BG.
    clearBackgroundTaskPolicy(child.pid);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let pending = '';
    const collect = (chunk) => {
        if (verbose) process.stderr.write(`[shell] ${chunk}`);
        pending += chunk;
        const parts = pending.split('\n');
        pending = parts.pop() ?? '';
        for (const line of parts) lines.push(line);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);

    let exited = false;
    let exitCode = null;
    child.on('exit', (code, signal) => {
        exited = true;
        exitCode = code ?? (signal === null ? null : -1);
    });

    return ownDesktopResource({
        child,
        lines,
        get exited() {
            return exited;
        },
        get exitCode() {
            return exitCode;
        },
        text: () => lines.join('\n'),
        waitForLine: (pattern, label, timeoutMs = 45_000) =>
            waitFor(
                label,
                () => {
                    if (exited) throw new Error(`the shell exited (code ${String(exitCode)}) before ${label}`);
                    return lines.find((line) => pattern.test(line));
                },
                timeoutMs
            ),
        async quit(signal = 'SIGTERM') {
            if (!exited) {
                if (signal === 'SIGTERM') child.kill('SIGTERM');
                else signalGroup(child, signal);
                await Promise.race([new Promise((resolve) => child.on('exit', resolve)), raceTimeout(15_000)]);
            }
            signalGroup(child, 'SIGKILL');
            await sleep(200);
            await waitForDesktopChildExit(child, { group: true });
            releaseChild(child);
        }
    }, 'quit');
}

// ── the CLI, pointed at the sandbox daemon ──────────────────────────────────────────

/**
 * The CLI's refusals to PARSE an invocation, as opposed to its refusals to perform one.
 *
 * Five shapes, and they all mean the same thing: the caller spelled the invocation wrong. For a
 * harness that is never a product outcome, it is a bug in the step, and it must not be survivable.
 *
 *   Unknown command: <x>                      cli.ts:85
 *   Unknown <group> action: <x>               workspace.ts:60 and its six siblings
 *   Unknown option for <command>: <flag>      workspace.ts:202, the only one of its kind
 *   <command>: unknown option <flag>          args.ts:88-100, `rejectLeftoverArgs`
 *   <command>: unexpected argument '<x>'      the same, for a positional nobody consumed
 *
 * The last two are the DOMINANT form and were missed on the first pass: `rejectLeftoverArgs` is
 * how 16 call sites across `pane.ts`, `workspace.ts`, `group.ts` and `install-hooks.ts` refuse a
 * flag they do not know, lowercase and with no `Unknown` prefix, and its command label is
 * sometimes `kelpi pane list` and sometimes bare `pane resize`. Without them the net covered
 * `workspace delete` and almost nothing else, while this file's own contract (and the README's)
 * claimed the class.
 *
 * It was. `cli.run` resolves with `{ code, stdout, stderr }` and only `cli.ok` throws, so
 * `poster-swap`'s cleanup (`workspace delete --name <name> --force`, which the CLI rejects
 * because delete takes positional names while its sibling `workspace create` takes `--name`)
 * exited 1 into a value nobody read, and the workspace it was meant to remove stayed ACTIVE for
 * the next 28 steps and blanked four of them (#202). Checking the exit code at that one call site
 * fixes that one step; refusing a malformed invocation here fixes the class, for every one of the
 * hundreds of `cli.run` calls in the harness, in cleanup paths included.
 *
 * Value refusals are deliberately NOT in this net (`Unknown event type:`, `Unknown sync mode:`,
 * `Unknown --agent value:`): a step may legitimately probe what the CLI does with a bad value.
 * Nothing in `scripts/` asserts on any of the five shapes above.
 *
 * THE FIRST LINE OF STDERR, and both halves of that are the point. Stderr, because the CLI writes
 * every refusal through `errLine`/`writeErr` (`packages/cli/src/io.ts:68,73`) while stdout is
 * where a step's own captured pane text comes back: a scrollback holding a shell's
 * "Unknown command: foo" must never be mistaken for the harness having misspelled anything. The
 * first line, because a refusal is always the first thing written, whereas `web.ts:104` and
 * `plugin.ts:143` relay a daemon's or a plugin's arbitrary multi-line message to the same stream,
 * and a second line of one of those is not this harness's bug.
 */
const UNKNOWN_TOKEN = /^Unknown (?:command|option for [a-z][a-z ]*|[a-z]+ action):/;
const LEFTOVER_TOKEN = /^(?:kelpi )?[a-z][a-z-]*(?: [a-z-]+)*: (?:unknown option |unexpected argument ')/;

export function cliUsageRefusal({ code, stderr = '' } = {}) {
    if (code === 0) return null;
    const first = stderr.trimStart().split('\n', 1)[0].trim();
    return UNKNOWN_TOKEN.test(first) || LEFTOVER_TOKEN.test(first) ? first : null;
}

/**
 * The ported TypeScript CLI (`packages/cli/dist/kelpi.js`) over TCP.
 *
 * TCP rather than the unix socket because `KELPI_SOCKET` only overrides the *TCP* transport —
 * the unix path is hardcoded to `/tmp/kelpi.sock`, which is the LIVE daemon's socket and
 * exactly the file the audit must never touch. `KELPI_REQUIRE_SOCKET` turns that "must never"
 * into a hard refusal inside the CLI itself: if the route below ever goes stale (2026-08-31,
 * this function still exported the pre-rename `NEX_SOCKET`; the resolver saw nothing, silently
 * fell back to the live socket, and the mac-chrome step's delete-every-workspace clause wiped
 * the running instance), every call fails loudly instead of addressing the wrong daemon.
 */
export function makeCli(sandbox, { repoRoot }) {
    const entry = path.join(repoRoot, 'packages', 'cli', 'dist', 'kelpi.js');
    const invoke = (args, opts = {}) =>
        new Promise((resolve) => {
            const child = spawnDesktopHelper(process.execPath, [entry, ...args], {
                cwd: opts.cwd ?? sandbox.home,
                env: {
                    PATH: sandbox.env.PATH,
                    HOME: sandbox.home,
                    KELPI_SOCKET: `tcp:127.0.0.1:${String(sandbox.controlPort)}`,
                    KELPI_REQUIRE_SOCKET: '1',
                    // Where the CLI reads the sandbox daemon's control secret. Under
                    // KELPI_REQUIRE_SOCKET it reads only an explicit run dir, never the live one.
                    KELPID_RUN_DIR: sandbox.runDir,
                    KELPI_REPLY_TIMEOUT: '30',
                    ...(opts.paneID === undefined ? {} : { KELPI_PANE_ID: opts.paneID }),
                    ...opts.env
                },
                stdio: [opts.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
            });
            // A CLI probe is a Node cold start, and the run makes hundreds of them. Under the
            // inherited DARWIN_BG policy that start is throttled I/O; clear it here too.
            clearBackgroundTaskPolicy(child.pid);
            // `kelpi event` reads its hook payload (session_id, background_tasks) from stdin, so
            // an agent-lifecycle flow has to be able to hand it one.
            if (opts.stdin !== undefined) {
                child.stdin.end(opts.stdin);
            }
            let stdout = '';
            let stderr = '';
            child.stdout.setEncoding('utf8');
            child.stderr.setEncoding('utf8');
            child.stdout.on('data', (chunk) => (stdout += chunk));
            child.stderr.on('data', (chunk) => (stderr += chunk));
            child.on('error', (error) => resolve({ code: -1, stdout, stderr: String(error), args }));
            child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr, args }));
            const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 45_000);
            timer.unref();
            child.on('close', () => clearTimeout(timer));
        });

    const logged = async (args, opts) => {
        const result = await invoke(args, opts);
        // Every CLI invocation, when the audit asks for it: the run-O leak hunt needed to map
        // two orphan panes to the call that made them, and nothing had recorded the calls.
        const logPath = process.env.KELPI_AUDIT_CLI_LOG;
        if (logPath !== undefined && logPath !== '') {
            try {
                fs.appendFileSync(
                    logPath,
                    `${JSON.stringify({ t: new Date().toISOString(), args, code: result.code, out: result.stdout.slice(0, 300) })}\n`
                );
            } catch {
                // best-effort
            }
        }
        // A malformed invocation is a bug in the caller, so it throws out of `run` too and does
        // not wait for a caller that chose to read the exit code (#202). See `cliUsageRefusal`.
        const refusal = cliUsageRefusal(result);
        if (refusal !== null) {
            throw new Error(`kelpi ${args.join(' ')} was refused as malformed: ${refusal}`);
        }
        return result;
    };
    return {
        run: logged,
        /** Run + require exit 0; returns stdout. */
        async ok(args, opts = {}) {
            const result = await logged(args, opts);
            if (result.code !== 0) {
                throw new Error(`kelpi ${args.join(' ')} exited ${String(result.code)}\n${result.stdout}${result.stderr}`);
            }
            return result.stdout;
        },
        /** Run + require exit 0 + parse the JSON it printed. */
        async json(args, opts = {}) {
            const stdout = await this.ok(args, opts);
            try {
                return JSON.parse(stdout);
            } catch {
                throw new Error(`kelpi ${args.join(' ')} did not print JSON:\n${stdout}`);
            }
        }
    };
}
