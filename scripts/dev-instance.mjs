#!/usr/bin/env node
/**
 * A full second Kelpi — daemon + shell + client — off the current tree, beside the running app.
 *
 * Self-hosting demands this: once the main instance hosts the session that develops it, a
 * candidate build needs somewhere to run that is not the ground under your feet. This gives it
 * one: its own run dir, its own control socket, its own DB, ephemeral ports, its own Electron
 * user-data-dir. The coexistence machinery (the compat-socket degrade, the injected pane
 * KELPI_SOCKET routes) means the two instances cannot fight over endpoints by construction —
 * the second instance's panes route to the second daemon, always.
 *
 *   node scripts/dev-instance.mjs                 # throwaway state, dev shell, builds first
 *   node scripts/dev-instance.mjs --no-build      # reuse the current dists
 *   node scripts/dev-instance.mjs --packaged      # run the packaged Kelpi.app instead
 *   node scripts/dev-instance.mjs --state ~/tmp/kelpi-candidate   # persistent state dir
 *   node scripts/dev-instance.mjs --verbose      # echo the daemon's and shell's own logs
 *   node scripts/dev-instance.mjs --isolated-home   # panes get a bare HOME (no rc files) and /bin/sh
 *
 * Ctrl-C stops the instance. A throwaway state dir is deleted on exit; a --state dir is kept
 * (config and DB survive, so a candidate can be tested against accumulated state).
 *
 * The printed `KELPI_SOCKET=tcp:… KELPID_RUN_DIR=…` line is how a plain terminal talks to THIS
 * instance's daemon rather than the main one: the route says where, and the run dir holds the
 * control secret the route asks for first.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launcherEnv } from './ui-audit/lib/launcher-env.mjs';
import { killSandboxHosts } from './ui-audit/lib/stack.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

const { buildAll, freePort, startDaemon, startShell, waitForHealthz, clearBackgroundTaskPolicy } =
    await import(path.join(repoRoot, 'scripts', 'ui-audit', 'lib', 'stack.mjs'));

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const value = (flag) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
};

const stateDir = value('--state');
const packaged = has('--packaged');
const noBuild = has('--no-build');
/*
 * `--verbose` echoes the daemon's and the shell's own logs onto this process's stderr.
 *
 * Without it they go nowhere: `startShell` buffers the child's output in memory and only writes
 * it out when told to, so a candidate build's log lines - the chord relay's "forwarding ⌘KeyD",
 * an embed's "owner=main", a focus handoff - are invisible to the person testing the candidate.
 * That is the one thing this script exists to make possible, so it is a flag rather than a patch.
 */
const verbose = has('--verbose');
/*
 * Panes run YOUR shell (`$SHELL`) with YOUR `HOME`, so they read your rc files (oh-my-zsh, prompt,
 * aliases) and look like the shells you use every day. A candidate build is being judged by a
 * person, and a bare `sh-3.2$` with no working directory hides exactly what they came to check.
 *
 * That is safe because every piece of daemon state that would otherwise live under `HOME` is
 * pinned below by name (run dir, database, config, Ghostty config, client dir), and Electron gets
 * its own `--user-data-dir`: a real `HOME` changes what a pane's shell sees and nothing the
 * daemon writes. `--isolated-home` restores the old sandbox: an empty `HOME` under the state dir
 * and no `SHELL`, so panes fall back to `/bin/sh` with no rc files. Either way panes keep your
 * `USER` and `LOGNAME`; only the real HOME also passes `TMPDIR` and `SSH_AUTH_SOCK`
 * (`ui-audit/lib/launcher-env.mjs`, #410).
 */
const isolatedHome = has('--isolated-home');
const persistent = stateDir !== undefined;

// ── the instance root ───────────────────────────────────────────────────────────────

const root = persistent
    ? path.resolve(stateDir.replace(/^~(?=\/|$)/, os.homedir()))
    : fs.mkdtempSync(path.join(os.tmpdir(), 'kelpi-dev-instance-'));
for (const sub of ['home', 'electron', 'work']) fs.mkdirSync(path.join(root, sub), { recursive: true });

const socketPath = path.join(root, 'kelpid.sock');
if (socketPath === '/tmp/kelpi.sock' || socketPath === '/tmp/nex.sock' || socketPath.startsWith('/tmp/kelpid-dev')) {
    console.error('refusing a state dir that collides with a real endpoint');
    process.exit(1);
}

// Config files: create-if-absent so a persistent dir keeps its own edits.
const configPath = path.join(root, 'config');
if (!fs.existsSync(configPath)) fs.writeFileSync(configPath, '');
const ghosttyConfigPath = path.join(root, 'ghostty-config');
if (!fs.existsSync(ghosttyConfigPath)) {
    fs.writeFileSync(ghosttyConfigPath, '# dev-instance ghostty config\n');
}

// The helpers dir: the same shape the packaged app stages, so this instance's panes resolve
// THIS tree's CLI and their injected KELPI_SOCKET routes here (the N13 discipline).
const helpersDir = path.join(root, 'helpers');
fs.mkdirSync(helpersDir, { recursive: true });
fs.writeFileSync(
    path.join(helpersDir, 'kelpi'),
    `#!/bin/sh\nexec "${process.execPath}" "${path.join(repoRoot, 'packages', 'cli', 'dist', 'kelpi.js')}" "$@"\n`,
    { mode: 0o755 }
);

// The built web UI. The daemon serves it only when it is told where it is: `resolveClientDistDir`
// (packages/daemon/src/ws/http.ts) reads KELPID_CLIENT_DIR and returns undefined with no fallback,
// and `serve` then answers every GET with the "client not built" placeholder page (#37).
const clientDistDir = path.join(repoRoot, 'packages', 'client', 'dist');

// ── build ───────────────────────────────────────────────────────────────────────────

if (!noBuild) {
    console.log('[dev-instance] building the tree (skip with --no-build)…');
    await buildAll(repoRoot, { log: (line) => console.log(`[dev-instance] ${line}`) });
}

// ── guards ──────────────────────────────────────────────────────────────────────────

/**
 * Assert this daemon is actually serving the app, before a window opens on top of the answer.
 *
 * #37 is worth a guard rather than just its one-line fix because the broken state is invisible
 * from everything you would normally check: /healthz is healthy, the control socket answers,
 * `pane list` / `pane create` / `web open` all succeed, and the web panes' native views load their
 * pages perfectly well, because the shell's webhost drives those from daemon state rather than
 * from the client. The only tell is the window itself, and a reviewer who does not recognise the
 * placeholder concludes the change under test is what is broken. That cost about an hour once.
 *
 * Two assertions, because they fail for different reasons and want different advice: the build
 * being absent is the developer's to fix, while the daemon serving `x-kelpi-client: not-built`
 * (packages/daemon/src/ws/http.ts) with a build present and KELPID_CLIENT_DIR set means the
 * plumbing regressed, which is the bug this guard exists to catch.
 *
 * Deliberately NOT a fallback inside `resolveClientDistDir` itself, which was the other option on
 * the issue. That would change daemon behaviour for every caller: `packages/shell/scripts/
 * web-smoke.mjs` leaves KELPID_CLIENT_DIR unset on purpose so the shell window loads the
 * placeholder instead of a real client that would race its own probe for pane geometry, and a
 * daemon that located the repo and served `packages/client/dist` anyway would break it. A packaged
 * daemon has no repo to find, so the fallback would also be dead weight exactly where the app
 * ships. The check belongs where the wrong environment is built, not in the daemon that trusts it.
 */
async function assertServingTheClient(base, distDir) {
    if (!fs.existsSync(path.join(distDir, 'index.html'))) {
        throw new Error(
            [
                `the client build is missing: ${path.join(distDir, 'index.html')}`,
                '  build it with:  pnpm --filter @kelpi/client build',
                '  (or drop --no-build and let this script build the tree for you)'
            ].join('\n')
        );
    }

    const response = await fetch(`${base}/`, { redirect: 'manual' });
    const marker = response.headers.get('x-kelpi-client');
    await response.text(); // drain, so the socket does not sit open behind the rest of the boot
    if (marker === 'not-built') {
        throw new Error(
            [
                'the daemon is serving its "client not built" placeholder, not the app (#37).',
                `  KELPID_CLIENT_DIR was set to: ${distDir}`,
                `  and ${path.join(distDir, 'index.html')} exists`,
                '  so the daemon is not reading it: see resolveClientDistDir in',
                '  packages/daemon/src/ws/http.ts, and check the daemon build is current.'
            ].join('\n')
        );
    }
}

// ── boot ────────────────────────────────────────────────────────────────────────────

const httpPort = await freePort();
const controlPort = await freePort();
const debugPort = await freePort();

const sandbox = {
    root,
    home: path.join(root, 'home'),
    work: path.join(root, 'work'),
    userData: path.join(root, 'electron'),
    configPath,
    ghosttyConfigPath,
    socketPath,
    harnessSocket: path.join(root, 'harness.sock'),
    helpersDir,
    httpPort,
    controlPort,
    debugPort,
    runDir: path.join(root, 'run'),
    base: `http://127.0.0.1:${String(httpPort)}`,
    env: {
        PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
        HOME: isolatedHome ? path.join(root, 'home') : os.homedir(),
        ...(!isolatedHome && process.env.SHELL ? { SHELL: process.env.SHELL } : {}),
        // Who you are, and with the real HOME your temp dir and ssh agent: without them a pane
        // came up with no USER and LOGNAME=root, and `claude` there was not logged in (#410).
        // `launcher-env.mjs` says which keys and why. This env reaches the shell process too.
        ...launcherEnv(process.env, { realHome: !isolatedHome }),
        KELPID_RUN_DIR: path.join(root, 'run'),
        KELPID_SOCKET_PATH: socketPath,
        KELPID_TCP_PORT: String(controlPort),
        KELPID_DB_PATH: path.join(root, 'nex.db'),
        // The phone registries default to the per-user data dir, which is the INSTALLED app's
        // (`~/Library/Application Support/kelpid`): a candidate a phone paired with or subscribed
        // to push on would read and rewrite the live app's devices and push subscriptions, and
        // send its own alerts to the live app's phones. Its own state dir keeps them apart.
        KELPID_DEVICES_PATH: path.join(root, 'devices.json'),
        KELPID_PUSH_PATH: path.join(root, 'push.json'),
        KELPID_CONFIG_PATH: configPath,
        KELPID_GHOSTTY_CONFIG: ghosttyConfigPath,
        KELPID_HTTP_PORT: String(httpPort),
        KELPID_HTTP_HOST: '127.0.0.1',
        KELPID_ENTRY: path.join(repoRoot, 'packages', 'daemon', 'dist', 'kelpid.js'),
        KELPID_HELPERS_DIR: helpersDir,
        // Plain shells, not login shells (#280), so this tree's `kelpi` above stays ahead of the
        // installed app's /usr/local/bin/kelpi. The instance inherits your terminal's PATH.
        KELPID_LOGIN_SHELL: '0',
        // Without this the window that comes up is the daemon's placeholder page rather than the
        // app, and nothing else about the instance looks wrong (#37). The env is deliberately
        // clean, so anything the daemon needs has to be listed here by name.
        KELPID_CLIENT_DIR: clientDistDir,
        // The test-only control channel (`packages/shell/src/harness.ts`) for the native
        // surfaces CDP cannot reach: the application menu, native dialogs, the dock bounce.
        // Not the KELPI_HARNESS watchdog marker, see below; this socket alone changes nothing
        // about who outlives whom. The daemon does not pass it on to pane programs (#313), so
        // an app launched from one of this instance's panes never opens it.
        KELPI_HARNESS_SOCKET: path.join(root, 'harness.sock'),
        // The channel holds right-click menus instead of showing them; here a person wants them.
        KELPI_HARNESS_SHOW_MENUS: '1'
        // Deliberately NO KELPI_HARNESS: this instance should outlive a crashed launcher the way
        // the real one outlives its shell — kill it with Ctrl-C here, or `kelpid stop` with the
        // env above.
    },
    cleanup() {
        if (persistent) return;
        // A throwaway instance takes its terminal host (and the shells it kept) with it.
        killSandboxHosts(path.join(root, 'run'));
        fs.rmSync(root, { recursive: true, force: true });
    }
};

console.log(`[dev-instance] state: ${root}${persistent ? ' (persistent)' : ' (throwaway)'}`);
const daemon = startDaemon(sandbox, { repoRoot, verbose });
clearBackgroundTaskPolicy(daemon.child?.pid);
await waitForHealthz(sandbox.base);
console.log(`[dev-instance] daemon up: ${sandbox.base}  (control tcp ${String(controlPort)})`);

// Before the window, not after: a placeholder page is much harder to notice once there is
// something on screen that looks like a running app (#37).
try {
    await assertServingTheClient(sandbox.base, clientDistDir);
    console.log(`[dev-instance] client: serving ${clientDistDir}`);
} catch (error) {
    console.error(`[dev-instance] ${error instanceof Error ? error.message : String(error)}`);
    try {
        await daemon.stop();
    } catch {
        /* already gone */
    }
    sandbox.cleanup();
    process.exit(1);
}

const shell = startShell(sandbox, { repoRoot, packaged, verbose });
clearBackgroundTaskPolicy(shell.child?.pid);
console.log(`[dev-instance] shell up (${packaged ? 'packaged Kelpi.app' : 'dev electron'})`);
console.log('[dev-instance]');
// The run dir is where the CLI reads this daemon's control secret (wire-protocol.md §1.3).
console.log(`[dev-instance]   talk to it:   KELPI_SOCKET=tcp:127.0.0.1:${String(controlPort)} KELPID_RUN_DIR='${sandbox.runDir}' kelpi pane list`);
console.log(`[dev-instance]   run dir:      ${sandbox.runDir}`);
// The shell's remote debugging port, printed because it is how you tell a window that is the app
// from one that is the placeholder: with the client served, its renderer shows up here as a page
// target beside the web panes' WebContentsView targets (#37).
console.log(`[dev-instance]   debug targets: curl -s http://127.0.0.1:${String(debugPort)}/json/list`);
// The shell's test-only control channel (`packages/shell/src/harness.ts`): newline-delimited
// JSON over this socket reaches the menu, native dialogs and the dock, which the debug port
// above cannot. Try: printf '{"id":1,"op":"ping"}\n' | nc -U <path>
console.log(`[dev-instance]   harness:       ${sandbox.harnessSocket}`);
console.log('[dev-instance]');
console.log('[dev-instance] Ctrl-C to stop.');

let stopping = false;
const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('\n[dev-instance] stopping…');
    // `shell.quit()`, not `shell.stop?.()`: `startShell` exposes `quit` and `startDaemon` exposes
    // `stop`, and the optional call on the wrong name silently did nothing, so Ctrl-C printed
    // "stopping…", exited, and left a live Electron window behind on the screen every single time
    // (its daemon did stop, so the orphan was a window with no instance under it). Called without
    // `?.` on purpose: a future rename should throw into the catch rather than quietly orphan a
    // window again.
    try {
        await shell.quit();
    } catch {
        /* already gone */
    }
    try {
        await daemon.stop();
    } catch {
        /* already gone */
    }
    sandbox.cleanup();
    process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {
    // If either half dies on its own, wind the rest down rather than idling forever.
    if (daemon.exited || shell.exited) void stop();
}, 2000).unref();
await new Promise(() => {});
