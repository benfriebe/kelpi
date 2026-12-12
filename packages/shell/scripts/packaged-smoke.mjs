#!/usr/bin/env node
/**
 * Live smoke test for the PACKAGED app (M8 wave 7's acceptance gate).
 *
 * `scripts/smoke.mjs` proves the shell works when it is run out of the workspace: `electron .`,
 * with the daemon bundle sitting two directories away and `node` on `PATH`. None of that is
 * true inside `Kelpi.app`, and every one of the differences is a way for a build to be broken in
 * a way no unit test can see:
 *
 *   1. `electron-forge package` produces `Kelpi.app` — with the fuses actually flipped in the
 *      binary, and an `app.asar` holding the bundle and nothing else;
 *   2. `Contents/Resources` carries the three staged payloads: the daemon (bundle **plus** the
 *      node-pty tree its `require` resolves to), the built client, and a Node 24 runtime;
 *   3. launched with a private environment and NOTHING pointing at any of them, the app finds
 *      its own daemon entry, runs it under its own `node`, and hands it its own client build;
 *   4. that daemon really works: it serves the packaged client bytes over HTTP, answers the
 *      **shipped `kelpi` CLI**, and spawns a real PTY — which is the only proof that node-pty
 *      loaded its native module from inside the bundle;
 *   5. quitting the app leaves the daemon running, exactly as in the dev flow.
 *
 * Isolation rules, same as the other smokes and non-negotiable: the production Swift app owns
 * `/tmp/nex.sock` on this machine, so every path here lives in one `mkdtemp` directory — run
 * dir, control socket, database, config, HOME and Electron's `--user-data-dir`. The private run
 * dir is also what makes check 3 meaningful: there is no daemon there to adopt, so the app has
 * to start one from its own Resources.
 *
 *   node packages/shell/scripts/packaged-smoke.mjs [options]
 *
 *     --no-build     trust the existing daemon/client/shell bundles instead of rebuilding
 *     --no-package   reuse the existing out/Kelpi-darwin-<arch>/Kelpi.app instead of repackaging
 *     --verbose      stream the app's output to stderr as it runs
 *     --keep-logs    print the captured output at the end even when everything passed
 *     --clean-app    delete the packaged app when finished (default: keep it — it is the
 *                    artifact you just built, and `out/` is gitignored)
 *     --mock-keychain  launch with Chromium's `--use-mock-keychain`. Only needed for a build
 *                    that has cookie encryption fused on (i.e. a *signed* one): the sandbox
 *                    below gives the app a private, empty `HOME`, so `OSCrypt`'s login-keychain
 *                    call would block on an authorization dialog nothing can answer and the
 *                    window would never load (see `cookieEncryptionFuseEnabled`). Off by
 *                    default on purpose — it would mask exactly that failure on an unsigned
 *                    build, which is the one this smoke has to keep catching.
 *
 * Runtime is ~30s with the Electron zip already in `~/Library/Caches/electron`.
 * Exit code 0 = every check passed.
 */

import { runDesktopTest, spawnDesktopHelper, ownDesktopResource, assertDesktopActive, waitForDesktopChildExit, ownShellSpawnedDaemon } from '../../../scripts/ui-audit/lib/desktop-lifecycle.mjs';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';

import { controlAuthProxyPort } from '../../../scripts/ui-audit/lib/stack.mjs';

const shellRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/**
 * The build-time helpers, from the same compiled module `forge.config.cjs` uses — so the fuse
 * rule asserted below is literally the rule the packager applied, not a copy of it. Resolved
 * lazily: `dist/packaging.cjs` is a build output, and `ensureBuilds()` may be what creates it.
 */
const packagingHelpers = () => createRequire(import.meta.url)(path.join(shellRoot, 'dist', 'packaging.cjs'));
const repoRoot = path.resolve(shellRoot, '..', '..');
const daemonBundle = path.join(repoRoot, 'packages', 'daemon', 'dist', 'kelpid.js');
const clientBundle = path.join(repoRoot, 'packages', 'client', 'dist', 'index.html');
const cliBundle = path.join(repoRoot, 'packages', 'cli', 'dist', 'kelpi.js');
const shellBundle = path.join(shellRoot, 'dist', 'main.js');

const PROTOCOL_VERSION = 2;
/** Forge writes `out/<productName>-<platform>-<arch>/<productName>.app`. */
const appDir = path.join(shellRoot, 'out', `Kelpi-${process.platform}-${process.arch}`);
const appPath = path.join(appDir, 'Kelpi.app');
const resourcesPath = path.join(appPath, 'Contents', 'Resources');
const appBinary = path.join(appPath, 'Contents', 'MacOS', 'Kelpi');

/** The shipped Swift CLI: the one client of the control protocol we did not write. */
const KELPI_CLI = process.env.KELPI_COMPAT_CLI ?? '/Applications/Nex.app/Contents/Helpers/nex';

const argv = new Set(process.argv.slice(2));
const options = {
    build: !argv.has('--no-build'),
    package: !argv.has('--no-package'),
    verbose: argv.has('--verbose'),
    keepLogs: argv.has('--keep-logs'),
    cleanApp: argv.has('--clean-app'),
    mockKeychain: argv.has('--mock-keychain')
};

/** What `forge.config.cjs` saw, so the fuse expectation matches the build that just ran. */
const signingIdentity = (process.env.KELPI_MACOS_IDENTITY ?? '').trim();

// ── tiny test harness (same shape as scripts/smoke.mjs) ─────────────────────────────

const results = [];

function pass(name, detail = '') {
    results.push({ name, ok: true, detail });
    process.stdout.write(`  ✓ ${name}${detail === '' ? '' : `  ${detail}`}\n`);
}

function fail(name, detail) {
    results.push({ name, ok: false, detail });
    process.stdout.write(`  ✗ ${name}\n      ${detail}\n`);
}

function check(name, condition, detail = '') {
    if (condition) pass(name, detail);
    else fail(name, detail === '' ? 'assertion failed' : detail);
    return condition;
}

function skip(name, detail) {
    process.stdout.write(`  – ${name}  (skipped: ${detail})\n`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const raceTimeout = (ms) =>
    new Promise((resolve) => {
        setTimeout(resolve, ms).unref();
    });

function releaseChild(child) {
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.unref();
}

/** Signal the whole process group — Electron is a tree of helper processes. */
function signalGroup(child, signal) {
    try {
        process.kill(-child.pid, signal);
    } catch {
        try {
            child.kill(signal);
        } catch {
            // Already gone.
        }
    }
}

async function waitFor(label, predicate, timeoutMs = 30_000, intervalMs = 100) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await predicate();
        if (value) return value;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
        await sleep(intervalMs);
    }
}

function run(command, args, opts = {}) {
    return new Promise((resolve, reject) => {
        const child = spawnDesktopHelper(command, args, {
            cwd: opts.cwd ?? repoRoot,
            env: { ...process.env, ...opts.env },
            stdio: ['ignore', 'pipe', 'pipe']
        });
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

async function freePort() {
    return await new Promise((resolve, reject) => {
        const server = net.createServer();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
}

/** One newline-JSON command over the sandbox's control socket. Never `/tmp/nex.sock`. */
function controlCommand(socketPath, payload, timeoutMs = 8000) {
    return new Promise((resolve) => {
        const socket = net.connect({ path: socketPath });
        let buffer = '';
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket.destroy();
            resolve(value);
        };
        const timer = setTimeout(() => finish(null), timeoutMs);
        socket.on('connect', () => socket.write(`${JSON.stringify(payload)}\n`));
        socket.on('data', (chunk) => {
            buffer += chunk.toString('utf8');
            if (!buffer.includes('\n')) return;
            try {
                finish(JSON.parse(buffer.split('\n')[0]));
            } catch {
                finish(null);
            }
        });
        socket.on('error', () => finish(null));
        socket.on('close', () => finish(null));
    });
}

function processAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** The executable behind a pid, as the kernel sees it (`ps -o comm=`). */
function processExecutable(pid) {
    const result = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' });
    return (result.stdout ?? '').trim();
}

// ── build + package ─────────────────────────────────────────────────────────────────

async function ensureBuilds() {
    const steps = [
        { name: 'daemon', output: daemonBundle, args: ['--filter', '@kelpi/daemon', 'build'] },
        { name: 'client', output: clientBundle, args: ['--filter', '@kelpi/client', 'build'] },
        // The CLI is staged into Contents/Resources/cli so the app can install it
        // (`src/cli-install.ts`); an unbuilt one fails `stage-resources.mjs`, not the launch.
        { name: 'cli', output: cliBundle, args: ['--filter', '@kelpi/cli', 'build'] },
        { name: 'shell', output: shellBundle, args: ['--filter', '@kelpi/shell', 'build'] }
    ];
    for (const step of steps) {
        if (!options.build && fs.existsSync(step.output)) continue;
        process.stdout.write(`building the ${step.name} bundle…\n`);
        const result = await run('pnpm', step.args);
        if (result.code !== 0) throw new Error(`${step.name} build failed:\n${result.stdout}${result.stderr}`);
    }
}

async function packageApp() {
    if (!options.package && fs.existsSync(appBinary)) {
        process.stdout.write(`reusing ${appPath}\n`);
        return;
    }
    process.stdout.write('packaging the app (electron-forge package)…\n');
    const forge = path.join(shellRoot, 'node_modules', '.bin', 'electron-forge');
    const binary = fs.existsSync(forge) ? forge : path.join(repoRoot, 'node_modules', '.bin', 'electron-forge');
    const result = await run(binary, ['package'], { cwd: shellRoot });
    if (result.code !== 0) throw new Error(`electron-forge package failed:\n${result.stdout}${result.stderr}`);
}

// ── phase 1: what is actually in the bundle ─────────────────────────────────────────

/**
 * Read an asar's header without an asar library.
 *
 * The format is a chromium Pickle followed by the payload: four little-endian uint32s, of which
 * the last is the length of the header JSON, then that JSON. Parsing it here means the smoke
 * can assert the archive's exact contents (an allowlist is only worth anything if something
 * checks it) without adding a dependency for one twelve-line function.
 */
function readAsarHeader(file) {
    const fd = fs.openSync(file, 'r');
    try {
        const prefix = Buffer.alloc(16);
        fs.readSync(fd, prefix, 0, 16, 0);
        const jsonSize = prefix.readUInt32LE(12);
        const json = Buffer.alloc(jsonSize);
        fs.readSync(fd, json, 0, jsonSize, 16);
        return JSON.parse(json.toString('utf8'));
    } finally {
        fs.closeSync(fd);
    }
}

function bundlePhase() {
    process.stdout.write('\nphase 1 — the packaged bundle\n');

    check('electron-forge produced the app bundle', fs.existsSync(appBinary), appPath);

    // ── the asar: the shell, and only the shell ──────────────────────────────────
    const asar = path.join(resourcesPath, 'app.asar');
    if (check('the app is asar-packed', fs.existsSync(asar))) {
        const header = readAsarHeader(asar);
        const top = Object.keys(header.files ?? {}).sort();
        check(
            'the asar holds exactly package.json + dist/',
            top.join(',') === 'dist,package.json',
            `top level: ${top.join(', ')}`
        );
        const dist = Object.keys(header.files?.dist?.files ?? {}).sort();
        check(
            'dist/ inside the asar is the bundle and its sourcemap',
            dist.join(',') === 'main.js,main.js.map',
            `dist: ${dist.join(', ')}`
        );
        check(
            'no node_modules and no src/ were shipped',
            !top.includes('node_modules') && !top.includes('src'),
            'the ignore allowlist held'
        );
    }

    // ── the daemon payload, outside the asar ─────────────────────────────────────
    const daemonDir = path.join(resourcesPath, 'daemon');
    const entry = path.join(daemonDir, 'kelpid.js');
    check('the daemon bundle is staged outside the asar', fs.existsSync(entry), entry);
    check('its sourcemap came too', fs.existsSync(`${entry}.map`));
    // kelpid.js is ESM with a `.js` name, so Node takes its module type from the nearest
    // package.json. This app sits under packages/shell/out/, below the shell's own package.json
    // (no `type`), which is exactly where a missing daemon/package.json made the daemon print
    // MODULE_TYPELESS_PACKAGE_JSON on every start. `status` against an empty run dir loads the
    // whole bundle and touches nothing.
    const statusScratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kelpid-scope-'));
    const status = spawnSync(path.join(resourcesPath, 'node'), [entry, 'status'], {
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin', HOME: statusScratch, KELPID_RUN_DIR: path.join(statusScratch, 'run') }
    });
    fs.rmSync(statusScratch, { recursive: true, force: true });
    const statusOutput = `${status.stdout ?? ''}${status.stderr ?? ''}`;
    check(
        'the daemon bundle loads as an ES module without a module-type warning',
        /kelpid is not running/.test(statusOutput) && !statusOutput.includes('MODULE_TYPELESS_PACKAGE_JSON'),
        statusOutput.trim().split('\n')[0] ?? ''
    );

    const manifestFile = path.join(daemonDir, 'payload.json');
    let manifest;
    if (check('the payload manifest is present', fs.existsSync(manifestFile))) {
        manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
        check(
            'the manifest was staged for this platform/arch',
            manifest.platform === process.platform && manifest.arch === process.arch,
            `${manifest.platform}/${manifest.arch}`
        );
    }

    // The resolution chain kelpid actually uses: `require('node-pty')` from `<payload>/kelpid.js`
    // walks up to `<payload>/node_modules/node-pty`, whose loader then computes
    // `prebuilds/<platform>-<arch>/pty.node` relative to its own `lib/`.
    const ptyRoot = path.join(daemonDir, 'node_modules', 'node-pty');
    check('node-pty sits where the bundle\'s require will find it', fs.existsSync(path.join(ptyRoot, 'package.json')), ptyRoot);
    check('its JS half is there', fs.existsSync(path.join(ptyRoot, 'lib', 'index.js')));
    const nativeModule = path.join(ptyRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'pty.node');
    check('the native module for this platform is staged', fs.existsSync(nativeModule), path.relative(daemonDir, nativeModule));
    if (manifest !== undefined) {
        check(
            'and the manifest names that exact file',
            path.resolve(daemonDir, manifest.node_pty?.native_module ?? '') === nativeModule,
            manifest.node_pty?.native_module
        );
    }
    const helper = path.join(path.dirname(nativeModule), 'spawn-helper');
    let helperExecutable = false;
    try {
        fs.accessSync(helper, fs.constants.X_OK);
        helperExecutable = true;
    } catch {
        helperExecutable = false;
    }
    check('the fork helper kept its +x bit', helperExecutable, helper);

    // ── the client build ─────────────────────────────────────────────────────────
    check('the client build is staged', fs.existsSync(path.join(resourcesPath, 'client', 'index.html')));
    // The tab icons are build outputs (`client/vite.config.ts` prints them from
    // `@kelpi/core/icon`), so they ride along in the staged directory or the packaged app has
    // no favicon at all, and on Safari, which reads only the PNG, no icon of any kind.
    for (const icon of ['favicon.svg', 'favicon.png', 'apple-touch-icon.png']) {
        check(`…with ${icon} beside it`, fs.existsSync(path.join(resourcesPath, 'client', icon)));
    }

    // ── the CLI payload ──────────────────────────────────────────────────────────
    // `/usr/local/bin/kelpi` is a symlink into this directory (`src/cli-install.ts`), so both
    // files have to be there and the launcher has to be executable by a plain shell.
    const cliDir = path.join(resourcesPath, 'cli');
    const launcher = path.join(cliDir, 'kelpi');
    if (check('the CLI is staged beside the app', fs.existsSync(path.join(cliDir, 'kelpi.js')))) {
        let launcherExecutable = false;
        try {
            fs.accessSync(launcher, fs.constants.X_OK);
            launcherExecutable = true;
        } catch {
            launcherExecutable = false;
        }
        check('its launcher is executable', launcherExecutable, launcher);
        const marker = fs.readFileSync(launcher, 'utf8');
        check(
            'the launcher carries the install-attribution marker',
            marker.includes('nex-cli-launcher'),
            'src/cli-install.ts refuses to touch /usr/local/bin/kelpi without it'
        );
        // The real proof: exec the launcher exactly as a symlinked /usr/local/bin/kelpi would,
        // through a symlink from a scratch directory, with NOTHING on PATH but /usr/bin:/bin —
        // so a pass means it found the app's own Node rather than a developer's.
        const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcli-'));
        const linked = path.join(scratch, 'kelpi');
        fs.symlinkSync(launcher, linked);
        const version = spawnSync(linked, ['--version'], {
            encoding: 'utf8',
            env: { PATH: '/usr/bin:/bin', HOME: scratch }
        });
        check(
            'the bundled CLI runs through a symlink with no Node on PATH',
            version.status === 0 && /^kelpi \S+/.test((version.stdout ?? '').trim()),
            (version.stdout ?? '').trim() || (version.stderr ?? '').trim()
        );
        // That run is `<Resources>/node <Resources>/cli/kelpi.js --version`, and the bundle is ESM
        // with a `.js` name: without cli/package.json, Node took its module type from the shell's
        // package.json above this app (no `type`) and printed MODULE_TYPELESS_PACKAGE_JSON first.
        check(
            'the bundled CLI loads as an ES module without a module-type warning',
            version.status === 0 && !(version.stderr ?? '').includes('MODULE_TYPELESS_PACKAGE_JSON'),
            (version.stderr ?? '').trim().split('\n')[0] ?? ''
        );
        check(
            'the kelpi-agentic skill rides along in the CLI payload',
            fs.existsSync(path.join(cliDir, 'skills', 'kelpi-agentic', 'SKILL.md')),
            'install-hooks copies it into ~/.claude/skills/'
        );
        const skillTopic = spawnSync(linked, ['--skill', 'web'], {
            encoding: 'utf8',
            env: { PATH: '/usr/bin:/bin', HOME: scratch }
        });
        check(
            'kelpi --skill prints a topic from the packaged payload',
            skillTopic.status === 0 && (skillTopic.stdout ?? '').startsWith('# '),
            (skillTopic.stderr ?? '').trim().split('\n')[0] ?? ''
        );
        // And it is the whole CLI, installer included: a dry run against a scratch HOME must
        // report the write it would make without touching anything.
        const dry = spawnSync(linked, ['install-hooks', '--dry-run', '--command', 'kelpi'], {
            encoding: 'utf8',
            env: { PATH: '/usr/bin:/bin', HOME: scratch }
        });
        check(
            'the bundled CLI can install hooks (--dry-run against a scratch HOME)',
            dry.status === 0 &&
                (dry.stdout ?? '').includes('Dry run: nothing was written') &&
                !fs.existsSync(path.join(scratch, '.claude')),
            (dry.stdout ?? '').trim().split('\n').pop() ?? (dry.stderr ?? '').trim()
        );
        fs.rmSync(scratch, { recursive: true, force: true });
    }

    // ── the Node runtime ─────────────────────────────────────────────────────────
    const node = path.join(resourcesPath, 'node');
    if (check('a Node runtime is staged beside the app', fs.existsSync(node))) {
        check('it is a real file, not a symlink into the build machine', !fs.lstatSync(node).isSymbolicLink());
        const probe = spawnSync(node, ['-p', 'process.versions.node + " " + process.arch'], { encoding: 'utf8' });
        const [version = '', arch = ''] = (probe.stdout ?? '').trim().split(' ');
        check(
            'it runs, and it is Node 24 for this architecture',
            Number.parseInt(version, 10) >= 24 && arch === process.arch,
            `node ${version} ${arch}`
        );
    }

    // ── the icon ─────────────────────────────────────────────────────────────────
    const plist = fs.readFileSync(path.join(appPath, 'Contents', 'Info.plist'), 'utf8');
    const iconName = /<key>CFBundleIconFile<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
    const iconFile = iconName === undefined ? undefined : path.join(resourcesPath, iconName);
    check(
        'the bundle carries the generated icon (not the stock Electron one)',
        iconFile !== undefined &&
            fs.existsSync(iconFile) &&
            fs.readFileSync(iconFile).equals(fs.readFileSync(path.join(shellRoot, 'out', 'staging', 'icon.icns'))),
        iconName
    );
    check(
        'the bundle id is distinct from the shipped Swift app',
        /<key>CFBundleIdentifier<\/key>\s*<string>com\.benfriebe\.kelpi<\/string>/.test(plist)
    );

    // ── Finder "Open With" (CONT-123) ────────────────────────────────────────────
    // Both halves are required: the document type puts Kelpi in the menu, and the imported UTI is
    // what tells LaunchServices that `.md` IS that type. Without the import the type matches
    // nothing and `app.on('open-file')` can never fire from Finder.
    check(
        'the bundle declares a markdown document type (Editor, rank Alternate)',
        /<key>CFBundleDocumentTypes<\/key>/.test(plist) &&
            /<key>LSItemContentTypes<\/key>\s*<array>\s*<string>net\.daringfireball\.markdown<\/string>/.test(plist) &&
            /<key>LSHandlerRank<\/key>\s*<string>Alternate<\/string>/.test(plist) &&
            /<key>CFBundleTypeRole<\/key>\s*<string>Editor<\/string>/.test(plist)
    );
    check(
        'and imports net.daringfireball.markdown with the md/markdown extensions',
        /<key>UTImportedTypeDeclarations<\/key>/.test(plist) &&
            /<key>public\.filename-extension<\/key>\s*<array>\s*<string>md<\/string>\s*<string>markdown<\/string>/.test(plist)
    );
    // #324: CSV and TSV join on the same terms, through the system's own UTIs (no import). The
    // entry is read as its own <dict> so the check does not depend on key order.
    const csvType = /<dict>(?:(?!<\/dict>)[\s\S])*<string>CSV Document<\/string>(?:(?!<\/dict>)[\s\S])*<\/dict>/.exec(plist)?.[0] ?? '';
    check(
        'the bundle declares a CSV document type over the system csv/tsv UTIs (Editor, rank Alternate)',
        /<key>CFBundleTypeRole<\/key>\s*<string>Editor<\/string>/.test(csvType) &&
            /<key>LSHandlerRank<\/key>\s*<string>Alternate<\/string>/.test(csvType) &&
            /<key>LSItemContentTypes<\/key>\s*<array>\s*<string>public\.comma-separated-values-text<\/string>\s*<string>public\.tab-separated-values-text<\/string>\s*<\/array>/.test(csvType)
    );
    // The image pane (docs/content-panes.md §12): read-only, so a Viewer, and still Alternate.
    const imageType = /<dict>(?:(?!<\/dict>)[\s\S])*<string>Image<\/string>(?:(?!<\/dict>)[\s\S])*<\/dict>/.exec(plist)?.[0] ?? '';
    check(
        'the bundle declares an Image document type over the system image UTIs (Viewer, rank Alternate)',
        /<key>CFBundleTypeRole<\/key>\s*<string>Viewer<\/string>/.test(imageType) &&
            /<key>LSHandlerRank<\/key>\s*<string>Alternate<\/string>/.test(imageType) &&
            /<string>public\.png<\/string>/.test(imageType) &&
            /<string>public\.jpeg<\/string>/.test(imageType)
    );
}

/** Fuses are flipped in the binary itself, so this reads them back out of it. */
async function fusePhase() {
    const wire = await getCurrentFuseWire(appBinary);
    const state = (fuse) => (wire[fuse] === FuseState.ENABLE ? 'enabled' : 'disabled');
    check(
        'runAsNode is fused off (stack.md: the daemon must not be ELECTRON_RUN_AS_NODE)',
        wire[FuseV1Options.RunAsNode] === FuseState.DISABLE,
        state(FuseV1Options.RunAsNode)
    );
    check(
        'NODE_OPTIONS and --inspect are fused off',
        wire[FuseV1Options.EnableNodeOptionsEnvironmentVariable] === FuseState.DISABLE &&
            wire[FuseV1Options.EnableNodeCliInspectArguments] === FuseState.DISABLE
    );
    check(
        'the app can only load from the asar, and its integrity is checked',
        wire[FuseV1Options.OnlyLoadAppFromAsar] === FuseState.ENABLE &&
            wire[FuseV1Options.EnableEmbeddedAsarIntegrityValidation] === FuseState.ENABLE
    );
    /**
     * Cookie encryption travels with the code signature (`cookieEncryptionFuseEnabled`). Fused
     * on, Chromium will not serve a single request until `OSCrypt` has fetched its key from the
     * login keychain — and on an ad-hoc-signed build that call blocks forever inside
     * `SecItemAdd → makeLoginAuthUI → AuthorizationCopyRights`, waiting on a dialog no
     * automated launch can answer. The window then never loads and *nothing* says why: no
     * `did-fail-load`, no console error, just an empty document (run-F ▸ N2, reproduced 5/5).
     *
     * So this is the early, static guard for that whole failure mode: it fires in phase 1, from
     * the fuse wire in the binary, before anything is launched.
     */
    const cookieExpected = packagingHelpers().cookieEncryptionFuseEnabled(signingIdentity);
    const cookieActual = wire[FuseV1Options.EnableCookieEncryption] === FuseState.ENABLE;
    check(
        cookieExpected
            ? 'cookie encryption is on (this build is signed, so the keychain key has a stable owner)'
            : 'cookie encryption is off (an ad-hoc build must not block on the login keychain)',
        cookieActual === cookieExpected,
        cookieActual === cookieExpected
            ? `KELPI_MACOS_IDENTITY ${signingIdentity === '' ? 'unset' : 'set'}`
            : cookieActual
              ? 'the fuse is ON but this build is ad-hoc signed (KELPI_MACOS_IDENTITY unset) — it will hang ' +
                'the browser process on a login-keychain authorization dialog and never load its window'
              : 'the fuse is OFF but KELPI_MACOS_IDENTITY is set — repackage so the signed build gets it ' +
                '(if you only exported the variable for this run, the app it is checking was built without it)'
    );
}

// ── the sandbox the packaged app runs in ────────────────────────────────────────────

/**
 * A throwaway environment with **nothing** pointing at the daemon, the client or Node: no
 * `KELPID_ENTRY`, no `KELPID_NODE`, no `KELPID_CLIENT_DIR`. Everything the app needs, it has to find
 * inside its own bundle — which is the whole point of the launch phase.
 */
async function makeSandbox() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexpkg-'));
    const home = path.join(root, 'home');
    const userData = path.join(root, 'electron');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(userData, { recursive: true });

    const socketPath = path.join(root, 'kelpid.sock');
    if (socketPath === '/tmp/nex.sock') throw new Error('refusing to touch the production socket');
    const cliLinkPath = path.join(root, 'usr', 'local', 'bin', 'kelpi');
    if (cliLinkPath === '/usr/local/bin/kelpi') throw new Error('refusing to touch the real CLI symlink');
    fs.writeFileSync(path.join(root, 'config'), '');

    const httpPort = await freePort();
    const controlPort = await freePort();
    const env = {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: home,
        KELPID_RUN_DIR: path.join(root, 'run'),
        KELPID_SOCKET_PATH: socketPath,
        KELPID_TCP_PORT: String(controlPort),
        KELPID_DB_PATH: path.join(root, 'nex.db'),
        KELPID_CONFIG_PATH: path.join(root, 'config'),
        KELPID_HTTP_PORT: String(httpPort),
        KELPID_HTTP_HOST: '127.0.0.1',
        // The CLI self-heal, aimed inside the sandbox. `KELPI_CLI_LINK_PATH` exists for exactly
        // this: the real link is /usr/local/bin/kelpi — the developer's own CLI — and the launch
        // phase must never write there. `heal` (not `prompt`) also keeps the first-launch offer
        // from opening a dialog nobody is going to click.
        KELPI_CLI_INSTALL: 'heal',
        KELPI_CLI_LINK_PATH: cliLinkPath,
        // #313: a packaged app ignores every KELPID_* above unless told this environment is
        // deliberate. Without it the app would find the developer's own daemon, not the sandbox's.
        KELPI_SHELL_ENV_OVERRIDES: '1'
    };

    // A stale install to repair: a symlink into a bundle that is not there any more, which is
    // what a moved or updated Kelpi.app leaves behind (APP-003).
    fs.mkdirSync(path.dirname(cliLinkPath), { recursive: true });
    fs.symlinkSync(path.join(root, 'Gone.app', 'Contents', 'Resources', 'cli', 'kelpi'), cliLinkPath);

    return {
        root,
        home,
        env,
        cliLinkPath,
        userData,
        runDir: env.KELPID_RUN_DIR,
        runSocket: path.join(env.KELPID_RUN_DIR, `daemon-v${PROTOCOL_VERSION}.sock`),
        pidFile: path.join(env.KELPID_RUN_DIR, `daemon-v${PROTOCOL_VERSION}.pid`),
        httpPort,
        controlPort,
        base: `http://127.0.0.1:${String(httpPort)}`,
        cleanup() {
            // The terminal host is detached by design; end it (and any shell it kept) first.
            for (const name of fs.existsSync(env.KELPID_RUN_DIR) ? fs.readdirSync(env.KELPID_RUN_DIR) : []) {
                if (!/^host-v\d+\.pid$/.test(name)) continue;
                try {
                    process.kill(JSON.parse(fs.readFileSync(path.join(env.KELPID_RUN_DIR, name), 'utf8')).pid, 'SIGKILL');
                } catch {
                    // already gone
                }
            }
            fs.rmSync(root, { recursive: true, force: true });
        }
    };
}

function startApp(sandbox) {
    assertDesktopActive();
    const lines = [];
    const args = [`--user-data-dir=${sandbox.userData}`];
    // Only when asked for: see `--mock-keychain` in the header. A default-on switch here would
    // hide the very failure phase 2 exists to catch.
    if (options.mockKeychain) args.push('--use-mock-keychain');
    const child = spawn(appBinary, args, {
        cwd: sandbox.home,
        // A bare object, NOT `{...process.env}`: an inherited KELPID_* from the developer's shell
        // would quietly invalidate the entire phase.
        env: { ...sandbox.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let pending = '';
    const collect = (chunk) => {
        if (options.verbose) process.stderr.write(`[app] ${chunk}`);
        pending += chunk;
        const parts = pending.split('\n');
        pending = parts.pop() ?? '';
        for (const line of parts) lines.push(line);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);

    let exited = false;
    let exitCode = null;
    let exitSignal = null;
    let quitTimedOut = false;
    let quitElapsedMs = null;
    child.on('exit', (code, signal) => {
        exited = true;
        exitCode = code;
        exitSignal = signal;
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
        exitDetail: () =>
            `exit code ${String(exitCode)}, signal ${exitSignal ?? 'none'}, ` +
            `quit wait ${String(quitElapsedMs)} ms, timed out ${String(quitTimedOut)}`,
        text: () => lines.join('\n'),
        waitForLine: (pattern, label, timeoutMs = 45_000) =>
            waitFor(
                label,
                () => {
                    if (exited) {
                        throw new Error(
                            `the app exited (code ${String(exitCode)}, signal ${exitSignal ?? 'none'}) before ${label}`
                        );
                    }
                    return lines.find((line) => pattern.test(line));
                },
                timeoutMs
            ),
        async quit(signal = 'SIGTERM') {
            if (!exited) {
                const started = Date.now();
                const exit = new Promise((resolve) => child.once('exit', () => resolve('exit')));
                if (signal === 'SIGTERM') child.kill('SIGTERM');
                else signalGroup(child, signal);
                const outcome = await Promise.race([exit, raceTimeout(20_000).then(() => 'timeout')]);
                quitElapsedMs = Date.now() - started;
                quitTimedOut = outcome === 'timeout';
            }
            signalGroup(child, 'SIGKILL');
            await sleep(150);
            await waitForDesktopChildExit(child, { group: true });
            releaseChild(child);
        }
    }, 'quit');
}

/**
 * The shipped CLI, pointed at the sandbox daemon over TCP (its only non-hardcoded transport).
 * It predates the control secret (wire-protocol.md §1.3), so the route it is given is a relay
 * that presents the sandbox's secret first.
 */
async function cli(sandbox, args, timeoutMs = 20_000) {
    const port = await controlAuthProxyPort(sandbox);
    return await new Promise((resolve) => {
        const child = spawnDesktopHelper(KELPI_CLI, args, {
            cwd: sandbox.home,
            env: {
                PATH: sandbox.env.PATH,
                HOME: sandbox.home,
                KELPI_SOCKET: `tcp:127.0.0.1:${String(port)}`,
                // The Swift compat CLI reads the pre-rename name; the TS CLI ignores it.
                NEX_SOCKET: `tcp:127.0.0.1:${String(port)}`,
                // Refuse the /tmp/kelpi.sock fallback outright if the route above goes stale.
                KELPI_REQUIRE_SOCKET: '1'
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk) => (stdout += chunk));
        child.stderr.on('data', (chunk) => (stderr += chunk));
        child.on('error', (error) => resolve({ code: -1, stdout, stderr: String(error) }));
        child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
        const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
        timer.unref();
        child.on('close', () => clearTimeout(timer));
    });
}

// ── phase 2: run it ─────────────────────────────────────────────────────────────────

async function launchPhase() {
    process.stdout.write('\nphase 2 — launch the packaged app\n');
    const sandbox = await makeSandbox();
    let app;
    let daemonPid;
    let successor;
    const spawnedDaemon = ownShellSpawnedDaemon(() => app, null, { env: sandbox.env });
    try {
        await spawnedDaemon.ready;
        // Nothing to adopt: the run dir does not exist yet, so a daemon can only come from the
        // app's own Resources. (This is also the isolation guarantee — the developer's real
        // daemon lives in a different run dir and is never touched.)
        check('the sandbox run dir starts empty', !fs.existsSync(sandbox.runDir), sandbox.runDir);

        app = startApp(sandbox);

        const clientDir = await app.waitForLine(/daemon client dir/, 'the client-dir line');
        check(
            'the shell hands the daemon its own bundled client build',
            clientDir.includes(path.join(resourcesPath, 'client')),
            clientDir.trim()
        );

        const spawned = await app.waitForLine(/daemon spawned/, 'the daemon-spawned line');
        check(
            'it starts the daemon from its own Resources',
            spawned.includes(`entry=${path.join(resourcesPath, 'daemon', 'kelpid.js')}`),
            spawned.trim()
        );
        check(
            '…running it under the bundled Node, not Electron and not a PATH node',
            spawned.includes(`node=${path.join(resourcesPath, 'node')}`),
            'no ELECTRON_RUN_AS_NODE anywhere'
        );

        await app.waitForLine(/daemon ready/, 'the daemon-ready line');
        pass('the daemon came up', sandbox.base);

        const record = JSON.parse(fs.readFileSync(sandbox.pidFile, 'utf8'));
        daemonPid = record.pid;
        check(
            'the daemon process really is the bundled Node binary',
            processExecutable(daemonPid) === path.join(resourcesPath, 'node'),
            processExecutable(daemonPid)
        );

        const health = await fetch(`${sandbox.base}/healthz`).then((response) => response.json());
        check('it serves HTTP', health.ok === true, `pid ${String(health.pid)} protocol ${String(health.protocol)}`);

        // ── the client comes out of Resources, byte for byte ─────────────────────
        const served = await fetch(`${sandbox.base}/`).then((response) => response.text());
        const staged = fs.readFileSync(path.join(resourcesPath, 'client', 'index.html'), 'utf8');
        check('the daemon serves the client staged in Resources', served === staged, `${String(served.length)} bytes`);
        check('…and not its "client not built" placeholder', !served.includes('client not built'));

        // Every icon the document links, with the content type each one has to arrive as: an
        // SVG served as `text/html` is the SPA fallback answering for a file that is missing.
        for (const [href, type] of [
            ['/favicon.svg', 'image/svg+xml'],
            ['/favicon.png', 'image/png'],
            ['/apple-touch-icon.png', 'image/png']
        ]) {
            const icon = await fetch(`${sandbox.base}${href}`);
            const bytes = new Uint8Array(await icon.arrayBuffer());
            const contentType = icon.headers.get('content-type') ?? '?';
            const looksRight =
                type === 'image/png'
                    ? bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
                    : Buffer.from(bytes).toString('utf8').startsWith('<svg ');
            check(
                `…and the Kelpi mark at ${href}`,
                icon.ok && contentType.startsWith(type) && looksRight,
                `${String(icon.status)} ${contentType}, ${String(bytes.length)} bytes`
            );
        }

        const asset = /\/assets\/[A-Za-z0-9._-]+\.js/.exec(served)?.[0];
        if (asset !== undefined) {
            const response = await fetch(`${sandbox.base}${asset}`);
            const size = fs.statSync(path.join(resourcesPath, 'client', asset)).size;
            check(
                'its hashed assets are served from there too',
                response.ok && (await response.arrayBuffer()).byteLength === size,
                asset
            );
        }

        /**
         * The renderer-booted check, and the one that stayed red through run-F.
         *
         * It is deliberately *not* fatal to the phase: everything after it talks to the daemon,
         * so a dead window should cost one red check and still let the rest report. What it
         * must do is say why — the failure mode is completely silent from the outside (no
         * `did-fail-load`, no crash, an empty document forever), so the diagnosis has to be
         * carried here rather than looked up.
         */
        try {
            await app.waitForLine(/did-finish-load/, 'did-finish-load', 30_000);
            pass('the window loaded the daemon-served UI');
        } catch (error) {
            const loading = app.lines.find((line) => line.includes('loading http')) ?? '(no "loading" line)';
            fail(
                'the window loaded the daemon-served UI',
                `${error instanceof Error ? error.message : String(error)} — the shell asked for the page ` +
                    `(${loading.trim()}) and the renderer never came back.\n` +
                    '      The daemon is healthy above, so this is the window, not the payload. Check, in order:\n' +
                    '        · cookie encryption fused on without a signing identity — the browser process blocks\n' +
                    '          in SecItemAdd → makeLoginAuthUI on a keychain dialog nothing can answer, and no\n' +
                    '          navigation ever commits (phase 1 asserts the rule; re-run with --mock-keychain if\n' +
                    "          this build IS signed, since the sandbox's private HOME has no login keychain);\n" +
                    '        · attach CDP (--remote-debugging-port) and read the page target for a real page error.\n' +
                    "      Note: an 'Electron sandboxed_renderer.bundle.js script failed to run' console line is\n" +
                    '      NOT a signal — the dev Electron prints it too, on a window that loads fine.'
            );
        }
        await app.waitForLine(/status ws connected/, 'the status WebSocket');
        pass('the main process opened its status WebSocket');
        // #272: logged once the daemon has reported the `auto-update` setting (off by default), so
        // it names both halves: the build can update, and this one made no update request.
        // #332: matched on the decision words (`launchLogLine`), because other `auto-update:` lines
        // come first, such as #291's `auto-update: running <version>`. `on` and `unavailable` are
        // matched too, so a wrong decision fails here with its line instead of timing out.
        const autoUpdate = await app.waitForLine(/auto-update: (off|on|unavailable)\b/, 'the auto-update decision', 15_000);
        check(
            'auto-update stayed off (no network call in the packaged default)',
            autoUpdate.includes('auto-update: off') && !app.text().includes('check failed'),
            autoUpdate.trim()
        );

        /*
         * ── the Debug menu is NOT in a packaged build (§APP-028 / §SET-194) ──────
         *
         * The Swift gates its Debug ▸ Seed Test Group on `#if DEBUG`, which does not exist in a
         * JavaScript bundle that ships to both builds; the port's equivalent is
         * `app.isPackaged`, and this is the only place it can be asked of a REAL packaged app
         * rather than of a parameter a test passed. `menu.test.ts` asserts the dev half.
         *
         * Both directions are checked on purpose: the label must be gone AND the line must say
         * the menu was deliberately not built, so a launch that never installed a menu at all
         * could not pass this by accident.
         */
        const packagedMenu = await app.waitForLine(/menu: Kelpi /, 'the application menu');
        check(
            'a packaged build has NO Debug ▸ Seed Test Group row',
            !packagedMenu.includes('Seed Test Group'),
            packagedMenu.trim()
        );
        check(
            '…and says so, rather than the row merely being missing from a menu that failed to build',
            packagedMenu.includes('no Debug menu (packaged)'),
            packagedMenu.trim()
        );

        // ── the CLI self-heal (APP-003) ─────────────────────────────────────────
        // The sandbox planted a dangling symlink into a bundle that no longer exists. A
        // packaged launch has to notice and repoint it at THIS app's launcher — the drift that
        // an auto-update leaves behind, repaired without anyone asking.
        const healedTo = fs.existsSync(sandbox.cliLinkPath) ? fs.readlinkSync(sandbox.cliLinkPath) : '(gone)';
        check(
            'the app healed the stale CLI symlink to its own bundle',
            healedTo === path.join(resourcesPath, 'cli', 'kelpi'),
            healedTo
        );
        check(
            'the tray offers "Install CLI" (the bundle carries one)',
            app.text().includes('cli-install: tray item enabled'),
            app.lines.find((line) => line.includes('cli-install: tray item')) ?? ''
        );
        /*
         * UI-FIDELITY U2 / defect N16, asserted on the SHIPPED bundle rather than on the source.
         * The defect was owner-observed on a packaged app: a left-click on the status item both
         * opened the tray menu and pulled the window forward, because `status.ts` registered
         * `tray.on('click', …)` next to `setContextMenu` — where the Swift status item only
         * toggles its popover (`StatusBarController.swift:32-39,117-126`). A native tray is not
         * screenshottable or introspectable from another process, so the evidence is the count
         * the app reads off its own `Tray` and logs (`handlers=`), from inside `app.asar`.
         */
        const packagedTray = await app.waitForLine(/tray ready/, 'the packaged tray');
        check(
            'the packaged app’s tray carries no event handler — the context menu is the gesture',
            packagedTray.includes('handlers=0'),
            packagedTray.trim() || '(no tray ready line)'
        );
        const healedCli = spawnSync(sandbox.cliLinkPath, ['--version'], {
            encoding: 'utf8',
            env: { PATH: '/usr/bin:/bin', HOME: sandbox.home }
        });
        check(
            'and the healed link runs the CLI',
            healedCli.status === 0 && (healedCli.stdout ?? '').startsWith('kelpi '),
            (healedCli.stdout ?? '').trim() || (healedCli.stderr ?? '').trim()
        );

        // ── the shipped CLI drives it, and a real PTY runs ───────────────────────
        let hostedPane;
        if (fs.existsSync(KELPI_CLI)) {
            const doctor = await cli(sandbox, ['doctor', '--json']);
            const ping = JSON.parse(doctor.stdout).checks.find((entry) => entry.name === 'ping');
            check('the shipped kelpi CLI gets a ping round-trip', ping?.status === 'pass', ping?.detail);

            // No `--focus`: this is the INSTALLED app's CLI (`KELPI_CLI`), which may predate the
            // flag, and nothing here needs the window to switch; the pane is addressed by name.
            const workspace = await cli(sandbox, ['workspace', 'create', '--name', 'packaged', '--json']);
            const workspaceID = JSON.parse(workspace.stdout || '{}').workspace_id;
            check('`kelpi workspace create` works against the packaged daemon', workspace.code === 0 && typeof workspaceID === 'string');

            const pane = await cli(sandbox, ['pane', 'create', '--workspace', 'packaged', '--name', 'w1', '--json']);
            const paneID = JSON.parse(pane.stdout || '{}').pane_id;
            check('`kelpi pane create` spawns a pane', pane.code === 0 && typeof paneID === 'string', paneID);

            // The real proof that node-pty loaded its native module out of the app bundle:
            // bytes went through a pty, a shell ran, and the output came back.
            const marker = `packaged-pty-${String(process.pid)}`;
            await cli(sandbox, ['pane', 'send', '--target', paneID, `echo ${marker}`]);
            const captured = await waitFor(
                'the PTY echo',
                async () => {
                    const capture = await cli(sandbox, ['pane', 'capture', '--target', paneID]);
                    return capture.stdout.includes(`\n${marker}`) ? capture.stdout : undefined;
                },
                15_000,
                500
            );
            check('a real PTY runs — node-pty loaded from inside the bundle', captured.includes(marker), marker);
            hostedPane = { id: paneID, marker };

            const list = await cli(sandbox, ['pane', 'list', '--json']);
            check(
                '`kelpi pane list` sees it',
                list.code === 0 && JSON.parse(list.stdout).some((entry) => entry.id === paneID),
                `${String(JSON.parse(list.stdout || '[]').length)} panes`
            );
        } else {
            skip('the shipped kelpi CLI drives the packaged daemon', `${KELPI_CLI} is not installed`);
            const pane = await controlCommand(sandbox.runSocket, { command: 'pane-create', name: 'w1' });
            check('a pane can still be created over the control socket', pane?.ok === true, JSON.stringify(pane));
        }

        // ── quit: the sessions outlive the app ───────────────────────────────────
        await app.quit('SIGTERM');
        check('the app exits cleanly on a quit request', app.exitCode === 0, app.exitDetail());
        check('the quit path says it is leaving the daemon running', app.text().includes('quit: leaving the daemon running'));

        check('the daemon process is still alive', processAlive(daemonPid), `pid ${String(daemonPid)}`);
        const ping = await controlCommand(sandbox.runSocket, { command: 'ping' });
        check('it still answers ping after the app is gone', ping?.ok === true, JSON.stringify(ping));
        const stillServing = await fetch(`${sandbox.base}/healthz`).then((response) => response.ok);
        check('and still serves the client', stillServing);

        // ── a handoff: the shells outlive the daemon too (docs/terminal-host.md) ──────
        if (hostedPane !== undefined) {
            successor = await handoffPhase(sandbox, daemonPid, hostedPane);
        } else {
            skip('a SIGUSR2 handoff keeps the pane\'s shell for the next daemon', 'needs the shipped kelpi CLI');
        }

        return { appLog: app.text() };
    } finally {
        try {
            await spawnedDaemon.stop();
        } finally {
            // Whatever the owned daemon's teardown says, the successor and the terminal host
            // (detached by design) must not outlive the sandbox.
            if (successor !== undefined && successor.exitCode === null) {
                successor.kill('SIGTERM');
                await new Promise((resolve) => {
                    successor.once('exit', resolve);
                    setTimeout(resolve, 5000).unref();
                });
            }
            sandbox.cleanup();
        }
    }
}

/**
 * The packaged daemon hands its terminals to the terminal host on SIGUSR2, and a fresh daemon
 * from the same bundle adopts them: the pane's shell is the same process, its scrollback came
 * across, and it still takes input. This is the path a promote and an app update take.
 * Returns the successor, which the caller stops (a full stop, which also ends the host).
 */
async function handoffPhase(sandbox, daemonPid, pane) {
    const shellPid = async (tag) => {
        await cli(sandbox, ['pane', 'send', '--target', pane.id, `printf '${tag}=%s\\n' $$`]);
        return await waitFor(
            `the ${tag} pid line`,
            async () => {
                const capture = await cli(sandbox, ['pane', 'capture', '--target', pane.id, '--scrollback']);
                const found = [...capture.stdout.matchAll(new RegExp(`${tag}=(\\d+)`, 'g'))].map((match) => match[1]);
                return found.at(-1);
            },
            15_000,
            300
        );
    };
    const record = JSON.parse(fs.readFileSync(sandbox.pidFile, 'utf8'));
    check('the daemon advertises that SIGUSR2 hands off', record.handoff === true, JSON.stringify(record));
    const before = await shellPid('handoff-before');

    process.kill(daemonPid, 'SIGUSR2');
    await waitFor('the handoff to finish', async () => (processAlive(daemonPid) ? undefined : true), 20_000, 100);
    pass('the daemon handed off and exited', `pid ${String(daemonPid)}`);

    // What the relaunched app does: the bundled Node runs the bundled daemon.
    // Not the owned daemon: the private test-owner channel (which ownShellSpawnedDaemon writes
    // into the sandbox env) accepts exactly one daemon and would refuse this one at startup.
    const { KELPI_TEST_OWNER_PORT: _ownerPort, KELPI_TEST_OWNER_TOKEN: _ownerToken, ...successorEnv } = sandbox.env;
    const successor = spawn(path.join(resourcesPath, 'node'), [path.join(resourcesPath, 'daemon', 'kelpid.js'), 'start', '--foreground'], {
        env: { ...successorEnv, KELPID_CLIENT_DIR: path.join(resourcesPath, 'client') },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    let successorOutput = '';
    successor.stdout.on('data', (chunk) => (successorOutput += chunk));
    successor.stderr.on('data', (chunk) => (successorOutput += chunk));
    try {
        await waitFor(
            'the successor daemon',
            async () => (await fetch(`${sandbox.base}/healthz`).then((response) => response.ok, () => false)) || undefined,
            20_000,
            200
        );
    } catch (error) {
        throw new Error(
            `${error instanceof Error ? error.message : String(error)} (exit ${String(successor.exitCode)}): ${successorOutput.trim().slice(-1500)}`
        );
    }
    const after = await shellPid('handoff-after');
    check('a SIGUSR2 handoff keeps the pane\'s shell (same pid) for the next daemon', after === before, `${String(before)} → ${String(after)}`);
    const capture = await cli(sandbox, ['pane', 'capture', '--target', pane.id, '--scrollback']);
    check('…with its scrollback from before the handoff', capture.stdout.includes(pane.marker), pane.marker);
    return successor;
}

// ── main ────────────────────────────────────────────────────────────────────────────

async function main() {
    if (process.platform !== 'darwin') {
        process.stdout.write('packaged-smoke only covers the macOS bundle; skipping.\n');
        return;
    }

    await ensureBuilds();
    await packageApp();

    const logs = [];
    try {
        bundlePhase();
        await fusePhase();
    } catch (error) {
        fail('phase 1 (bundle)', error instanceof Error ? error.message : String(error));
    }
    try {
        logs.push(await launchPhase());
    } catch (error) {
        fail('phase 2 (launch)', error instanceof Error ? error.message : String(error));
    }

    if (options.cleanApp) fs.rmSync(appDir, { recursive: true, force: true });

    const failed = results.filter((result) => !result.ok);
    process.stdout.write(`\n${String(results.length - failed.length)}/${String(results.length)} checks passed\n`);
    if (failed.length > 0 || options.keepLogs) {
        for (const entry of logs) {
            if (entry?.appLog !== undefined) process.stdout.write(`\n── app log ──\n${entry.appLog}\n`);
        }
    }
    if (failed.length > 0) process.exitCode = 1;
}

await runDesktopTest(main);
// Every child is dead and released by here; exit explicitly so a stray handle from a torn-down
// Electron helper cannot turn a finished run into a hang.
process.exit(process.exitCode ?? 0);
