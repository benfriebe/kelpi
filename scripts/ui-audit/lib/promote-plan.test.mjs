import { afterEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { classifyRunning, isCheckoutBundle, parsePsTable, refusal, restarterScript } from './promote-plan.mjs';

const WORKTREE_APP = '/Users/dev/kelpi/worktrees/main/packages/shell/out/Kelpi-darwin-arm64/Kelpi.app';
const CHECKOUT_APP = '/Users/dev/code/kelpi/packages/shell/out/Kelpi-darwin-arm64/Kelpi.app';
const daemonPatternOf = (app) => `${app}/Contents/Resources/daemon/kelpid.js`;
const table = (...rows) => rows.map(([pid, command]) => `${String(pid).padStart(5)} ${command}`).join('\n') + '\n';

/** The owner's machine on 2026-12-01: the release app, its daemon, its helpers and its terminal host. */
const RELEASE_RUNNING = [
    [96898, '/Applications/Kelpi.app/Contents/MacOS/Kelpi'],
    [96922, '/Applications/Kelpi.app/Contents/Resources/node /Applications/Kelpi.app/Contents/Resources/daemon/kelpid.js start --foreground'],
    [97575, '/Applications/Kelpi.app/Contents/Resources/node /Applications/Kelpi.app/Contents/Resources/daemon/runner.mjs /Users/dev/Library/Application Support/kelpid/kelpi-v2.db.plugins/packages/example.home/b59e'],
    [17855, '/Applications/Kelpi.app/Contents/Resources/node /Users/dev/Library/Application Support/kelpid/terminal-host/34b1/terminal-host.js --run-dir /Users/dev/Library/Application Support/kelpid/run'],
    [4539, '/Applications/Kelpi.app/Contents/Frameworks/Kelpi Helper (Renderer).app/Contents/MacOS/Kelpi Helper (Renderer) --type=renderer --app-path=/Applications/Kelpi.app/Contents/Resources/app.asar'],
    [49873, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless=new']
];
/** What a sandbox or a dev instance runs: Electron and the daemon's dist entry, never a packaged Kelpi. */
const SANDBOXES = [
    [61001, '/Users/dev/kelpi/worktrees/main/node_modules/.pnpm/electron@40/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron /Users/dev/kelpi/worktrees/main/packages/shell/dist/main.js'],
    [61002, '/opt/homebrew/bin/node /Users/dev/kelpi/worktrees/main/packages/daemon/dist/kelpid.js start --foreground']
];
const checkoutRunning = (app) => [
    [5001, `${app}/Contents/MacOS/Kelpi`],
    [5002, `${app}/Contents/Resources/node ${daemonPatternOf(app)} start --foreground`],
    // A transient CLI call through the same bundle is not the daemon.
    [5003, `${app}/Contents/Resources/node ${daemonPatternOf(app)} status`]
];

describe('classifyRunning and refusal: what a promote may restart (2026-12-01)', () => {
    it('refuses beside the release app, which updates itself from GitHub releases, and changes nothing', () => {
        const running = classifyRunning({ psTable: table(...RELEASE_RUNNING, ...SANDBOXES), appPath: WORKTREE_APP, daemonPattern: daemonPatternOf(WORKTREE_APP) });
        // What the script logged that day: nothing of its own was running...
        expect(running.appPids).toEqual([]);
        expect(running.daemonPids).toEqual([]);
        // ...and what it never noticed: the release app and its daemon, which answered the health check.
        expect(running.foreign).toEqual([
            { pid: 96898, kind: 'app', bundle: '/Applications/Kelpi.app' },
            { pid: 96922, kind: 'daemon', bundle: '/Applications/Kelpi.app' }
        ]);
        const refused = refusal(running, { appPath: WORKTREE_APP });
        expect(refused?.reason).toBe('another-kelpi-running');
        const text = refused?.lines.join('\n') ?? '';
        expect(text).toContain('/Applications/Kelpi.app is a release install');
        expect(text).toContain('update.electronjs.org');
        expect(text).toContain('publishing a release IS its promote');
        expect(text).toContain('node scripts/self-upgrade.mjs --gate-only');
        expect(text).toContain('Nothing was stopped, launched or promoted.');
    });

    it('lets a promote go ahead when this bundle is what is running, and only this bundle', () => {
        const running = classifyRunning({ psTable: table(...checkoutRunning(CHECKOUT_APP), ...SANDBOXES), appPath: CHECKOUT_APP, daemonPattern: daemonPatternOf(CHECKOUT_APP), selfPid: 61002 });
        expect(running).toEqual({ appPids: [5001], daemonPids: [5002], foreign: [] });
        expect(refusal(running, { appPath: CHECKOUT_APP })).toBeNull();
    });

    it('refuses when nothing of this bundle is running: there is nothing a health check could prove was replaced', () => {
        const running = classifyRunning({ psTable: table(...SANDBOXES), appPath: CHECKOUT_APP, daemonPattern: daemonPatternOf(CHECKOUT_APP) });
        expect(running).toEqual({ appPids: [], daemonPids: [], foreign: [] });
        const refused = refusal(running, { appPath: CHECKOUT_APP });
        expect(refused?.reason).toBe('nothing-to-promote');
        expect(refused?.lines.join('\n')).toContain(`open "${CHECKOUT_APP}"`);
    });

    it('refuses beside another checkout’s bundle, and says to promote that one with --app', () => {
        const running = classifyRunning({ psTable: table(...checkoutRunning(CHECKOUT_APP)), appPath: WORKTREE_APP, daemonPattern: daemonPatternOf(WORKTREE_APP) });
        expect(running.foreign.map((entry) => entry.bundle)).toEqual([CHECKOUT_APP, CHECKOUT_APP]);
        const text = refusal(running, { appPath: WORKTREE_APP })?.lines.join('\n') ?? '';
        expect(text).toContain(`${CHECKOUT_APP} is another checkout's bundle`);
        expect(text).toContain('--app <that bundle>');
        expect(text).not.toContain('release install');
    });

    it('refuses when this bundle runs beside a release, since both answer in the one run dir', () => {
        const running = classifyRunning({ psTable: table(...checkoutRunning(CHECKOUT_APP), ...RELEASE_RUNNING), appPath: CHECKOUT_APP, daemonPattern: daemonPatternOf(CHECKOUT_APP) });
        expect(running.appPids).toEqual([5001]);
        expect(running.foreign.map((entry) => entry.pid)).toEqual([96898, 96922]);
        expect(refusal(running, { appPath: CHECKOUT_APP })?.reason).toBe('another-kelpi-running');
    });

    it('counts this checkout’s pre-rename bundles as its own, and keeps a bundle path with spaces whole', () => {
        const legacy = '/Users/dev/code/new_nex/packages/shell/out/Nex-darwin-arm64/Nex.app';
        const spaced = '/Users/dev/My Apps/Kelpi.app';
        const running = classifyRunning({
            psTable: table(
                [7001, `${legacy}/Contents/MacOS/Nex`],
                [7002, `/opt/homebrew/bin/node ${legacy}/Contents/Resources/daemon/nexd.js start --foreground`],
                [7003, `${spaced}/Contents/MacOS/Kelpi --some-flag`],
                [7004, `${spaced}/Contents/Resources/node ${spaced}/Contents/Resources/daemon/kelpid.js start --foreground`]
            ),
            appPath: CHECKOUT_APP,
            legacyAppPaths: [legacy],
            daemonPattern: daemonPatternOf(CHECKOUT_APP)
        });
        expect(running.appPids).toEqual([7001]);
        expect(running.daemonPids).toEqual([7002]);
        expect(running.foreign).toEqual([
            { pid: 7003, kind: 'app', bundle: spaced },
            { pid: 7004, kind: 'daemon', bundle: spaced }
        ]);
    });

    it('reads the process table as ps prints it', () => {
        expect(parsePsTable('  12 /bin/zsh -l\n\n 345   /usr/sbin/cron\nnot-a-pid x\n')).toEqual([
            { pid: 12, command: '/bin/zsh -l' },
            { pid: 345, command: '/usr/sbin/cron' }
        ]);
        expect(isCheckoutBundle(CHECKOUT_APP)).toBe(true);
        expect(isCheckoutBundle('/Applications/Kelpi.app')).toBe(false);
    });
});

/**
 * The restarter, run for real against stand-in daemons in a private directory: a node HTTP server
 * whose /healthz answers with its pid, and whose command line names the bundle it pretends to be.
 */
describe('restarterScript: only a new daemon of this bundle is "promoted"', () => {
    const children = [];
    const temps = [];
    afterEach(() => {
        for (const pid of children.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL');
            } catch {
                // already gone
            }
        }
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    });

    const STAND_IN = `
        const http = require('node:http'); const fs = require('node:fs'); const path = require('node:path');
        const runDir = process.env.STAND_IN_RUN_DIR;
        const server = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true, pid: process.pid })); });
        server.listen(0, '127.0.0.1', () => fs.writeFileSync(path.join(runDir, 'daemon-v2.port'), String(server.address().port)));
    `;

    function sandbox() {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kelpi-promote-plan-'));
        temps.push(root);
        const runDir = path.join(root, 'run');
        const stateDir = path.join(root, 'state');
        fs.mkdirSync(runDir);
        fs.mkdirSync(stateDir);
        const entry = (bundle) => {
            const file = path.join(root, bundle, 'Contents', 'Resources', 'daemon', 'kelpid.js');
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, STAND_IN);
            return file;
        };
        return { root, runDir, stateDir, release: entry('Release/Kelpi.app'), checkout: entry('Checkout/Kelpi.app') };
    }

    /** Start a stand-in daemon and wait until its port file is written and it answers. */
    async function standIn(file, runDir) {
        fs.rmSync(path.join(runDir, 'daemon-v2.port'), { force: true });
        const child = spawn(process.execPath, [file, 'start', '--foreground'], { env: { ...process.env, STAND_IN_RUN_DIR: runDir }, stdio: 'ignore', detached: true });
        child.unref();
        children.push(child.pid);
        for (let tries = 0; tries < 100 && !fs.existsSync(path.join(runDir, 'daemon-v2.port')); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
        return child.pid;
    }

    function runRestarter(box, options) {
        const statusFile = path.join(box.stateDir, 'last-promote.json');
        const script = path.join(box.stateDir, 'restarter.sh');
        fs.writeFileSync(
            script,
            restarterScript({ stamp: 'test', logFile: path.join(box.stateDir, 'restarter.log'), statusFile, runDir: box.runDir, handoff: new Set(), promoteLog: undefined, healthTries: 3, ...options }),
            { mode: 0o755 }
        );
        const result = spawnSync('/bin/sh', [script], { encoding: 'utf8', timeout: 30_000 });
        return { exit: result.status, status: JSON.parse(fs.readFileSync(statusFile, 'utf8')), log: fs.readFileSync(path.join(box.stateDir, 'restarter.log'), 'utf8') };
    }

    it('says restart-failed, naming it, when the only daemon that answers is another bundle’s (2026-12-01)', async () => {
        const box = sandbox();
        const release = await standIn(box.release, box.runDir);
        // Nothing of this bundle's was matched, and the relaunch only activates the app already running.
        const { exit, status, log } = runRestarter(box, { appPids: [], daemonPids: [], relaunchCmd: 'true', daemonPattern: box.checkout });
        expect(exit).toBe(1);
        expect(status.phase).toBe('restart-failed');
        expect(status.reason).toContain(`daemon ${String(release)} answered`);
        expect(status.reason).toContain("it is not this bundle's");
        expect(log).toContain('TIMED OUT');
    }, 30_000);

    it('says promoted, with the new pid, once it stopped this bundle’s daemon and a new one of this bundle answers', async () => {
        const box = sandbox();
        const old = await standIn(box.checkout, box.runDir);
        const relaunch = `STAND_IN_RUN_DIR=${JSON.stringify(box.runDir)} nohup ${JSON.stringify(process.execPath)} ${JSON.stringify(box.checkout)} start --foreground >/dev/null 2>&1 &`;
        const { exit, status, log } = runRestarter(box, { appPids: [], daemonPids: [old], relaunchCmd: relaunch, daemonPattern: box.checkout });
        expect(exit).toBe(0);
        expect(status.phase).toBe('promoted');
        expect(status.daemonPid).not.toBe(old);
        children.push(status.daemonPid);
        expect(log).toContain(`stopping daemon ${String(old)}`);
        expect(log).toContain(`this bundle's daemon ${String(status.daemonPid)} is healthy`);
    }, 30_000);
});
