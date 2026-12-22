/**
 * `kelpid` — the New Kelpi daemon entrypoint.
 *
 *   kelpid start [--foreground]   spawn (or become) the daemon
 *   kelpid stop [--force]         ask the running daemon to shut down cleanly (asks first
 *                                 when a person is at the terminal and terminals would end)
 *   kelpid status [--json]        ping it over the control socket
 *   kelpid url                    print the URL a browser should open (token included)
 *
 * `url` exists because the WS handshake is token-gated: opening a bare
 * `http://127.0.0.1:<port>` loads the client, which then fails to authenticate and shows a
 * rejection. Every path that prints a port therefore prints the ready-to-open URL beside it,
 * and `kelpid url` prints that one line alone so it can be piped into `open`.
 *
 * The daemon is started on demand and **detached** (ARCHITECTURE.md "Daemon lifecycle"): it
 * outlives its spawner, so closing the terminal that ran `kelpid start` — or quitting the app —
 * never kills an agent. `--foreground` is the same daemon in this process, which is what the
 * detached child itself runs, and what you want under a supervisor or in a container.
 *
 * Everything here is thin: `boot/compose.ts` owns the daemon, `lifecycle/` owns the run dir,
 * detach and probing. This file parses arguments and prints.
 */

import { encodeQr, qrText } from '@kelpi/core/qr';
import fs, { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import nodePath from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    createDaemon,
    HTTP_HOST_ENV,
    readPortFile,
    resolveConfigPath,
    resolveDaemonVersion,
    type DaemonInfo
} from './boot/index.js';
import { controlSecretPath, requestControl, resolveControlEndpoints, type ControlPingOldHost } from './control/index.js';
import type { TerminalHostLaunch } from './boot/compose.js';
import { HOST_BUNDLE_NAME } from './host/runtime.js';
import { endHost, recordedHostProtocols, resolveHostPaths, verifiedHostPid } from './host/launch.js';
import { connectTestOwner, type TestOwner } from './lifecycle/test-owner.js';
import { expandTilde, legacyDataDir, LEGACY_DATABASE_FILENAME, legacyMacAppDatabasePath, resolveDatabasePath } from './db/index.js';
import { isLegacyImportError, runImport, type ImportReport } from './import/index.js';
import {
    currentRequester,
    deleteDevice,
    isProcessAlive,
    loadDevices,
    mintDevice,
    probeDaemon,
    readPidRecord,
    readToken,
    recordLifecycleRequest,
    resolveDevicesPath,
    removeDevice,
    resolveRunPaths,
    resolveTailnetURL,
    revokeDevice,
    RUN_DIR_ENV,
    spawnDetached,
    type DaemonProbe,
    type RunPaths,
    type TailscaleRunner
} from './lifecycle/index.js';

export const ENTRY_ENV = 'KELPID_ENTRY';
export const LOG_FILE_ENV = 'KELPID_LOG_FILE';
/** `KELPID_TERMINAL_HOST=0` keeps PTYs in-process (they then die with the daemon). */
export const TERMINAL_HOST_ENV = 'KELPID_TERMINAL_HOST';

/** How long `kelpid start` waits for the detached child to answer `ping`. */
export const START_TIMEOUT_MS = 15_000;
/** How long `kelpid stop` waits for the daemon to disappear after SIGTERM. */
export const STOP_TIMEOUT_MS = 10_000;

export type KelpidCommand =
    | 'start'
    | 'stop'
    | 'restart'
    | 'restart-old-terminals'
    | 'status'
    | 'url'
    | 'pair'
    | 'devices'
    | 'import'
    | 'help'
    | 'version';

export interface ParsedArgs {
    readonly command: KelpidCommand;
    readonly foreground: boolean;
    readonly json: boolean;
    readonly timeoutMs: number | undefined;
    /** `import --from`: the legacy Swift database. Defaults to the Mac app's path. */
    readonly from: string | undefined;
    /** `import --to`: the daemon database. Defaults to this environment's `KELPID_DB_PATH`. */
    readonly to: string | undefined;
    /** `import --force`: replace a populated target (after backing it up). `stop --force`: do not ask. */
    readonly force: boolean;
    /** `stop --yes`: answer the stop question yes without asking it (same as `--force` there). */
    readonly yes: boolean;
    /** `import --dry-run`: report only, write nothing. */
    readonly dryRun: boolean;
    /** `url --tailnet`: print the tailscale-serve HTTPS URL instead of the loopback one. */
    readonly tailnet: boolean;
    /** `pair --name`: who the minted device token is for. */
    readonly pairName: string | undefined;
    /** `pair --qr`: draw the URL as a scannable symbol under it, on stderr. */
    readonly qr: boolean;
    /** `pair --qr --qr-invert`: the symbol drawn for a LIGHT terminal instead of a dark one. */
    readonly qrInvert: boolean;
    /** `devices [revoke|delete]`: list by default (`remove` is a spelling of `delete`). */
    readonly deviceAction: 'list' | 'revoke' | 'delete';
    /** `devices revoke <id-or-name>` / `devices delete <id-or-name>`. */
    readonly deviceTarget: string | undefined;
    /** Set when parsing failed; `runKelpid` prints it and exits 2. */
    readonly error: string | undefined;
    /** The arguments as given, for the lifecycle log (#314). */
    readonly argv: readonly string[];
}

const USAGE = `kelpid — the Kelpi daemon

Usage:
  kelpid start [--foreground]   Start the daemon (detached unless --foreground)
  kelpid stop [--force] [--timeout <ms>]
                                Stop the running daemon (SIGTERM, then SIGKILL). Every
                                terminal it runs ends, so at a terminal it asks first;
                                --force (or --yes) does not ask
  kelpid restart                Restart the daemon, keeping running terminals (terminal host)
  kelpid restart-old-terminals [--force]
                                Restart the terminals still on an older terminal host on
                                the current one, resuming their agents, so the old host
                                exits. At a terminal it asks first; --force does not ask
  kelpid status [--json]        Ping the daemon and report version, pid and ports
  kelpid url [--tailnet]        Print the client URL (with the token) and nothing else
  kelpid pair --name <who> [--tailnet] [--qr [--qr-invert]]
                                Mint a per-device token and print its client URL
                                (--qr draws it as a scannable symbol under the URL;
                                 --qr-invert if your terminal has a light background)
  kelpid devices                List paired devices
  kelpid devices revoke <id|name>
                                Revoke a paired device (applies at its next connect)
  kelpid devices delete <id|name>
                                Drop an already-revoked device from the list
                                (revoke it first; "remove" is the same verb)
  kelpid import [options]       Import the Swift app's nex.db into the daemon's database
  kelpid --version              Print the daemon version
  kelpid --help                 This message

Import (one-time migration from the macOS app):
  kelpid import [--from <db>] [--to <db>] [--force] [--dry-run] [--json]

    --from   legacy database (default: the pre-rename daemon's nexd/nex.db when it exists,
           else the Swift app's ~/Library/Application Support/Nex/nex.db)
    --to     daemon database (default: KELPID_DB_PATH, else the platform default)
    --force  replace a target that already holds workspaces; the existing database
             is copied aside as <target>.<timestamp>.bak first. A fresh install that
             holds only its untouched "Default" workspace is replaced (and backed up)
             without it
    --dry-run  print the report and write nothing; works while the daemon runs

  The source is opened read-only and is never modified. Stop the daemon first:
  the import is refused while one is running against the target, and --force does
  not override that. Run it from Terminal.app, not a Kelpi pane, since stopping
  the daemon ends its panes. Recommended flow:

    kelpi daemon import --dry-run
    kelpi daemon stop && kelpi daemon import && kelpi daemon start
    (or: kelpid stop && kelpid import && kelpid start)

  With Kelpi.app open, its window's Start button can stand in for the last start.
  Panes come back on that start, and any pane that had an agent session resumes it
  (\`claude --resume <id>\` / \`codex resume <id>\`) just as a Kelpi.app restart would.
  They all resume at once.

Who stopped it: \`stop\` and \`restart\` append the requesting pid, tty and pane to
<run dir>/lifecycle.log before they signal the daemon.

Open the web client (the token is required — a bare http://127.0.0.1:<port> cannot
authenticate and the client will say so):
  open "$(kelpid url)"

Remote (another machine on the tailnet): --tailnet fronts the daemon's port with
\`tailscale serve\` (HTTPS at https://<machine>.<tailnet>.ts.net, tailnet-only — never
funnel) and prints that URL instead. It configures serve when nothing is being served,
says so on stderr, and REFUSES to replace a serve config that fronts something else —
stdout stays exactly the URL, so this works from the daemon machine:
  open "$(kelpid url --tailnet)"

Other people and devices: never share the \`url\` URL — its token is the OWNER
credential. Mint each person/device its own with \`pair\` (the printed URL carries a
token only that device holds, stored hashed in <data dir>/devices.json):
  kelpid pair --name "alice-laptop" --tailnet
  kelpid devices
  kelpid devices revoke alice-laptop
  kelpid devices delete alice-laptop

Pairing a phone from a terminal: --qr draws the URL as a QR code on stderr, under
the URL, so the phone can be pointed at the screen instead of being typed into.
stdout is still exactly the URL, so \`open "$(kelpid pair --name x --tailnet --qr)"\`
keeps working. The symbol is drawn for a DARK terminal; add --qr-invert for a light
one. It needs --tailnet: a loopback URL is not reachable from a phone, so --qr
without it pairs as usual and says why it drew nothing.
  kelpid pair --name "my-phone" --tailnet --qr

Environment:
  KELPID_RUN_DIR       Run directory holding daemon-v<N>.{sock,token,pid,port}
                     (default: ~/Library/Application Support/kelpid/run, or
                      $XDG_RUNTIME_DIR/nexd on Linux)
  KELPID_SOCKET_PATH   CLI-compat control socket (default: /tmp/kelpi.sock)
  KELPID_TCP_PORT      Control TCP listener on 127.0.0.1 (overrides config tcp-port)
  KELPID_HTTP_PORT     HTTP/WS port (default: the run dir's port file, else ephemeral)
  KELPID_HTTP_HOST     HTTP/WS bind address (default: 127.0.0.1)
  KELPID_DB_PATH       SQLite database file (default: ~/Library/Application Support/kelpid/kelpi.db)
  KELPID_ALLOW_EPHEMERAL_STATE=1
                     Start even when that database cannot be opened. Nothing is
                     saved and every boot says so. Without it, an unusable
                     database is a hard startup failure — by design: a daemon
                     that silently stops persisting loses a day of work.
  KELPID_CONFIG_PATH   Config file (default: ~/.config/kelpi/config)
  KELPID_DEVICES_PATH  Paired-devices registry (default: <data dir>/devices.json)
  KELPID_PUSH_PATH     Phone push subscriptions (default: <data dir>/push.json)
  KELPID_CLIENT_DIR    Directory holding the built web client
  KELPID_LOG_FILE      Append the detached daemon's stdout/stderr here
                     (Kelpi.app sets ~/Library/Application Support/Kelpi/logs/kelpid.log)
  KELPID_TERMINAL_HOST 0 = run PTYs in-process; shells then die with the daemon (default: terminal host)
  KELPID_LOGIN_SHELL   0 = start panes as plain shells, not login shells (sandboxes; default: login)
  KELPID_SHELL_INTEGRATION
                     0 = disable zsh directory reporting (OSC 7) and the Codex launcher
  KELPI_CODEX_ISOLATION
                     0 = let local Codex sessions share a background server across panes
  KELPID_VERSION       Override the reported version (packaging)
  KELPID_BUILD         Override the reported build (packaging)
  KELPID_ENTRY         Executable/script re-spawned by \`kelpid start\` when detaching

The \`kelpi\` CLI reaches the daemon over KELPI_SOCKET. A TCP route asks for the control
secret first: panes carry it as KELPI_SOCKET_SECRET, and a kelpi run on this machine reads
<run dir>/control.secret when that is unset. Elsewhere (a dev container), pass it yourself:
  KELPI_SOCKET=tcp:127.0.0.1:19400 KELPI_SOCKET_SECRET=<contents of control.secret> kelpi pane list
`;

export function helpText(): string {
    return USAGE;
}

function parseTimeout(raw: string | undefined): number | undefined {
    if (raw === undefined) return undefined;
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return undefined;
    return Number.parseInt(trimmed, 10);
}

/** A flag value must be present and must not be the next flag (`--from --json`). */
function parseValue(raw: string | undefined): string | undefined {
    if (raw === undefined) return undefined;
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.startsWith('--')) return undefined;
    return trimmed;
}

export function parseKelpidArgs(argv: readonly string[]): ParsedArgs {
    let command: KelpidCommand | undefined;
    let foreground = false;
    let json = false;
    let timeoutMs: number | undefined;
    let from: string | undefined;
    let to: string | undefined;
    let force = false;
    let yes = false;
    let dryRun = false;
    let tailnet = false;
    let pairName: string | undefined;
    let qr = false;
    let qrInvert = false;
    let deviceAction: 'list' | 'revoke' | 'delete' = 'list';
    let deviceTarget: string | undefined;
    let error: string | undefined;

    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index] as string;
        switch (arg) {
            case '--force':
                force = true;
                break;
            case '--yes':
            case '-y':
                yes = true;
                break;
            case '--dry-run':
                dryRun = true;
                break;
            case '--tailnet':
                tailnet = true;
                break;
            case '--qr':
                qr = true;
                break;
            case '--qr-invert':
                // Implies --qr: nobody types the polarity flag meaning "and no symbol".
                qr = true;
                qrInvert = true;
                break;
            case '--name': {
                const value = parseValue(argv[index + 1]);
                if (value === undefined) {
                    error ??= '--name needs a value';
                    break;
                }
                pairName = value;
                index += 1;
                break;
            }
            case '--from': {
                const value = parseValue(argv[index + 1]);
                if (value === undefined) {
                    error ??= '--from needs a path';
                    break;
                }
                from = value;
                index += 1;
                break;
            }
            case '--to': {
                const value = parseValue(argv[index + 1]);
                if (value === undefined) {
                    error ??= '--to needs a path';
                    break;
                }
                to = value;
                index += 1;
                break;
            }
            case '--help':
            case '-h':
                command = 'help';
                break;
            case '--version':
            case '-V':
                if (command === undefined) command = 'version';
                break;
            case '--foreground':
            case '-f':
            case '--no-detach':
                foreground = true;
                break;
            case '--json':
                json = true;
                break;
            case '--timeout': {
                const value = parseTimeout(argv[index + 1]);
                if (value === undefined) {
                    error ??= '--timeout needs a millisecond value';
                    break;
                }
                timeoutMs = value;
                index += 1;
                break;
            }
            default:
                // `devices` takes positional words, checked BEFORE the verb list so a device
                // named like a verb (`kelpid devices revoke start`) still resolves. Only the
                // FIRST word can be the action, so `devices delete revoke` deletes the device
                // called "revoke" rather than parsing as two actions.
                if (command === 'devices' && deviceAction === 'list' && arg === 'revoke') {
                    deviceAction = 'revoke';
                    break;
                }
                // `remove` is the same verb under the name half the world reaches for.
                if (command === 'devices' && deviceAction === 'list' && (arg === 'delete' || arg === 'remove')) {
                    deviceAction = 'delete';
                    break;
                }
                if (command === 'devices' && deviceAction !== 'list' && deviceTarget === undefined && !arg.startsWith('--')) {
                    deviceTarget = arg;
                    break;
                }
                if (
                    arg === 'start' ||
                    arg === 'stop' ||
                    arg === 'restart' ||
                    arg === 'restart-old-terminals' ||
                    arg === 'status' ||
                    arg === 'url' ||
                    arg === 'pair' ||
                    arg === 'devices' ||
                    arg === 'import'
                ) {
                    if (command === undefined || command === 'version') command = arg;
                    break;
                }
                error ??= `unknown argument: ${arg}`;
                break;
        }
    }

    return {
        command: command ?? 'help',
        foreground,
        json,
        timeoutMs,
        from,
        to,
        force,
        yes,
        dryRun,
        tailnet,
        pairName,
        qr,
        qrInvert,
        deviceAction,
        deviceTarget,
        error,
        argv: [...argv]
    };
}

export interface CliIO {
    readonly out: (line: string) => void;
    readonly err: (line: string) => void;
    readonly env?: NodeJS.ProcessEnv | undefined;
    /** stdout is a terminal, not a log file or a pipe (#314: only a terminal gets the token). */
    readonly stdoutIsTerminal?: boolean | undefined;
    /** Injected for tests; production waits on real signals. */
    readonly waitForever?: (() => Promise<void>) | undefined;
    /** Injected for tests; production shells out to the real `tailscale`. */
    readonly tailscaleRunner?: TailscaleRunner | undefined;
    /** Is a person at this terminal? Production: stdin and stdout are both TTYs. Absent = no. */
    readonly interactive?: boolean | undefined;
    /** Ask a yes/no question on stderr; true only for an explicit yes. Injected for tests. */
    readonly confirm?: ((question: string) => Promise<boolean>) | undefined;
}

/** Read one answer from stdin. Anything but `y`/`yes` (including EOF and ^C) is a no. */
function confirmOnTerminal(question: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
        const prompt = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
        let answered = false;
        const finish = (yes: boolean): void => {
            if (answered) return;
            answered = true;
            prompt.close();
            resolve(yes);
        };
        prompt.on('SIGINT', () => {
            process.stderr.write('\n');
            finish(false);
        });
        prompt.on('close', () => finish(false));
        prompt.question(question, (answer) => finish(/^\s*y(es)?\s*$/i.test(answer)));
    });
}

function defaultIO(): CliIO {
    /*
     * Writes never throw, and a dead pipe never kills the daemon. `kelpid start --foreground`
     * under a supervisor (the audit harness, a crashed probe script, a terminal that closed)
     * has stdout/stderr as pipes whose reader can die first — from then on every write raises
     * EPIPE, and an uncaught EPIPE would take a healthy daemon down with the process that was
     * merely WATCHING it. Logging is best-effort: swallow both the synchronous throw and the
     * async 'error' event (Node surfaces EPIPE either way depending on timing).
     */
    const supervisorGone = (): void => {
        // Under the audit harness the daemon must not outlive its supervisor: a dead stdout
        // pipe or a reparent to pid 1 means the harness was hard-killed, so take the graceful
        // SIGTERM path (flush + socket teardown) instead of lingering as an orphan. A user's
        // daemon (packaged, or `kelpid start` from a terminal) never carries the marker.
        if (process.env['KELPI_HARNESS'] === '1') process.kill(process.pid, 'SIGTERM');
    };
    for (const stream of [process.stdout, process.stderr]) {
        if (stream.listenerCount('error') === 0) stream.on('error', supervisorGone);
    }
    if (process.env['KELPI_HARNESS'] === '1') {
        const watchdog = setInterval(() => {
            if (process.ppid === 1) supervisorGone();
        }, 10_000);
        watchdog.unref();
    }
    const write = (stream: NodeJS.WriteStream, line: string): void => {
        try {
            stream.write(`${line}\n`);
        } catch {
            // dead pipe — the log goes quiet, the daemon stays up
        }
    };
    return {
        stdoutIsTerminal: process.stdout.isTTY === true,
        out: (line) => write(process.stdout, line),
        err: (line) => write(process.stderr, line),
        interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
        confirm: confirmOnTerminal
    };
}

/**
 * Deliberately NOT unref'd: these sleeps are the CLI waiting for a daemon to appear or to
 * exit, and an unref'd timer lets node drain the loop and exit mid-poll — silently, with the
 * exit code of a success.
 */
function sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
    });
}

/**
 * The script/binary `kelpid start` re-spawns when it detaches. In the shipped bundle that is
 * `dist/kelpid.js` (this very file); `KELPID_ENTRY` overrides it for packaging layouts where the
 * daemon is launched through a wrapper.
 */
export function resolveEntry(env: NodeJS.ProcessEnv): string {
    const override = env[ENTRY_ENV]?.trim();
    if (override !== undefined && override.length > 0) return override;
    try {
        return fileURLToPath(import.meta.url);
    } catch {
        return process.argv[1] ?? process.execPath;
    }
}

/**
 * Where `kelpid start` launches its terminal host from (`docs/terminal-host.md`): the
 * `terminal-host.js` bundled beside this daemon, run by this same Node. Off with
 * `KELPID_TERMINAL_HOST=0`, or when there is no bundle (a source checkout that was not built).
 */
export function terminalHostLaunch(env: NodeJS.ProcessEnv): TerminalHostLaunch | undefined {
    if (env[TERMINAL_HOST_ENV]?.trim() === '0') return undefined;
    const daemonDir = nodePath.dirname(resolveEntry(env));
    if (!fs.existsSync(nodePath.join(daemonDir, HOST_BUNDLE_NAME))) return undefined;
    return { daemonDir, execPath: process.execPath };
}

/** The URL a client would use — honouring the daemon's own bind-host override. */
function httpURL(env: NodeJS.ProcessEnv, port: number): string {
    const host = env[HTTP_HOST_ENV]?.trim();
    const bind = host === undefined || host.length === 0 ? '127.0.0.1' : host;
    return `http://${bind.includes(':') ? `[${bind}]` : bind}:${String(port)}`;
}

/**
 * The URL a human should actually open. The `?token=` half is not decoration: the `/ws`
 * handshake refuses a client that cannot present the run dir's token, so a bare origin loads
 * the bundle and then sits in a rejection. The client remembers the token and strips it from
 * the address bar on arrival (`client/src/app/config.ts`).
 */
export function clientURL(env: NodeJS.ProcessEnv, port: number, token: string): string {
    return `${httpURL(env, port)}/?token=${encodeURIComponent(token)}`;
}

/** `clientURL` from whatever the run dir knows; undefined when the port or token is missing. */
function runDirClientURL(env: NodeJS.ProcessEnv, paths: RunPaths): string | undefined {
    const record = readPidRecord(paths);
    const port = record?.http_port ?? readPortFile(paths);
    const token = readToken(paths);
    if (port === undefined || token === undefined) return undefined;
    return clientURL(env, port, token);
}

function runPathsFor(env: NodeJS.ProcessEnv): RunPaths {
    return resolveRunPaths({ env, protocol: resolveDaemonVersion(env).protocol });
}

async function waitForDaemon(paths: RunPaths, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const probe = await probeDaemon(paths, { timeoutMs: 500 });
        if (probe.alive) return true;
        if (Date.now() >= deadline) return false;
        await sleep(100);
    }
}

/**
 * The one warning that must never be swallowed: this daemon is running but nothing it does is
 * being written down. Printed by `status`, by `stop` (before the process goes away with the
 * state still in RAM) and by `start` when it adopts a running instance.
 */
function warnIfDegraded(io: CliIO, probe: DaemonProbe, headline?: string, repair?: string): boolean {
    const health = probe.persistence;
    if (health === undefined || !health.degraded) return false;
    io.err(
        headline ??
            'Warning: kelpid is running WITHOUT working persistence — state is NOT being saved.'
    );
    if (health.path !== undefined) io.err(`  db: ${health.path}`);
    if (health.error !== undefined) io.err(`  error: ${health.error}`);
    if (health.failedSaves !== undefined && health.failedSaves > 0) {
        io.err(`  failed saves: ${String(health.failedSaves)}`);
    }
    io.err(
        `  Repair: ${repair ?? 'fix the database path, then `kelpid stop && kelpid start`. Restarting NOW loses everything created since it started.'}`
    );
    return true;
}

async function commandStart(io: CliIO, args: ParsedArgs, owner?: TestOwner): Promise<number> {
    if (owner?.stopRequested) {
        await owner.confirmStopped();
        return 0;
    }
    const env = io.env ?? process.env;
    const paths = runPathsFor(env);

    const existing = await probeDaemon(paths, { timeoutMs: 500 });
    if (existing.alive) {
        io.out(
            `kelpid already running (pid ${existing.pid === undefined ? 'unknown' : String(existing.pid)}) on ${paths.socket}`
        );
        // The point of `start` is usually "give me something to open", whether or not this
        // invocation is the one that started it.
        const url = runDirClientURL(env, paths);
        if (url !== undefined) io.out(`  url: ${url}`);
        // Adopting a daemon that cannot save is not success.
        await owner?.confirmStopped();
        return warnIfDegraded(io, existing) ? 1 : 0;
    }

    if (args.foreground) {
        // Cancellation during discovery has not created any resources yet.
        if (owner?.stopRequested) {
            await owner.confirmStopped();
            return 0;
        }
        const terminalHost = terminalHostLaunch(env);
        // An owned (test) daemon installs no signal handlers of its own, so a SIGUSR2 would kill
        // it outright: catch it from the start and turn it into a handoff once startup settles.
        const ownedHandoff = { wanted: false, requested: new Promise<void>(() => {}) };
        if (owner !== undefined) {
            ownedHandoff.requested = new Promise<void>((resolve) => {
                process.once('SIGUSR2', () => {
                    ownedHandoff.wanted = true;
                    resolve();
                });
            });
        }
        const daemon = createDaemon({
            env,
            ...(terminalHost !== undefined ? { terminalHost } : {}),
            // `kelpid restart` asked for a successor: start it with THIS daemon's environment
            // and entry, not the environment of whatever shell ran the restart.
            onHandedOff: () => {
                if (!takeRespawnRequest(paths)) return;
                const logFile = env[LOG_FILE_ENV]?.trim();
                spawnDetached(resolveEntry(env), ['start', '--foreground'], {
                    env,
                    ...(logFile !== undefined && logFile.length > 0 ? { logFile } : {})
                });
            },
            installSignalHandlers: owner === undefined,
            onError: (error, context) => io.err(`kelpid error [${context}]: ${error.message}`),
            onLog: (message) => io.out(message)
        });
        let info;
        try {
            info = await daemon.start();
        } catch (error) {
            const failure = error as NodeJS.ErrnoException & { repair?: string };
            io.err(`kelpid failed to start: ${failure.message}`);
            if (failure.code === 'ENEXDPERSIST') {
                // Refusing to start beats running memory-only: the repair text names the file,
                // the errno and the way out (including the opt-in for a throw-away daemon).
                io.err(`Repair: ${failure.repair ?? 'point KELPID_DB_PATH at a writable file.'}`);
                io.err(
                    'To run anyway, without saving anything, set KELPID_ALLOW_EPHEMERAL_STATE=1.'
                );
            }
            if (failure.code === 'ECONTROLBUSY') {
                // Only the RUN-DIR socket is fatal now (a daemon of this protocol is already
                // running there); a busy CLI-compat socket merely degrades (`startCompat`).
                io.err(
                    `Repair: a live daemon already owns this run dir's socket — use it (\`kelpid status\`), or point KELPID_RUN_DIR at a different run dir for a second daemon.`
                );
            }
            await daemon.stop();
            await owner?.confirmStopped();
            return 1;
        }
        printInfo(io, info);
        if (owner !== undefined) {
            // A stop requested during start waits for that start to settle. If it stalls,
            // the owner keeps its slot; never race teardown against later resource creation.
            // A SIGUSR2 is a handoff instead (docs/terminal-host.md §6), with the same receipt.
            await Promise.race([owner.whenStopRequested, ownedHandoff.requested]);
            if (ownedHandoff.wanted && !owner.stopRequested) await daemon.handoff();
            else await daemon.stop();
            await owner.confirmStopped();
            return daemon.persistenceHealth().degraded ? 1 : 0;
        }
        // The listeners keep the loop alive; SIGTERM/SIGINT run the daemon's own shutdown
        // and exit the process, so this never resolves in production.
        await (io.waitForever ?? (() => new Promise<void>(() => {})))();
        return 0;
    }

    const entry = resolveEntry(env);
    const logFile = env[LOG_FILE_ENV]?.trim();
    const child = spawnDetached(entry, ['start', '--foreground'], {
        env,
        ...(logFile !== undefined && logFile.length > 0 ? { logFile } : {})
    });
    const alive = await waitForDaemon(paths, args.timeoutMs ?? START_TIMEOUT_MS);
    if (!alive) {
        io.err(
            `kelpid did not answer on ${paths.socket} within ${String(args.timeoutMs ?? START_TIMEOUT_MS)}ms (spawned pid ${String(child.pid)})`
        );
        io.err(`Repair: run \`kelpid start --foreground\` to see why, or set ${LOG_FILE_ENV} and retry.`);
        return 1;
    }
    const record = readPidRecord(paths);
    const port = record?.http_port ?? readPortFile(paths);
    io.out(`kelpid started (pid ${String(record?.pid ?? child.pid)})`);
    io.out(`  control: ${resolveControlEndpoints(env).socketPath}`);
    io.out(`  discovery: ${paths.socket}`);
    if (port !== undefined) io.out(`  http: ${httpURL(env, port)}`);
    const url = runDirClientURL(env, paths);
    if (url !== undefined) io.out(`  url: ${url}`);
    return 0;
}

function plural(count: number, noun: string): string {
    return `${String(count)} ${noun}${count === 1 ? '' : 's'}`;
}

/**
 * Is the caller a pane of this daemon? Its injected `KELPI_SOCKET` is the route the daemon hands
 * every pane it spawns, so a match means the stop ends the terminal it was typed in.
 */
function callerIsPane(env: NodeJS.ProcessEnv, probe: DaemonProbe): boolean {
    const paneID = env['KELPI_PANE_ID']?.trim();
    const route = env['KELPI_SOCKET']?.trim();
    return paneID !== undefined && paneID.length > 0 && route !== undefined && route.length > 0 && route === probe.paneRoute;
}

/**
 * What stopping this daemon ends, as one sentence, or undefined when it ends nothing (#311).
 *
 * A daemon that did not report its terminals (one from before the `terminals` block) is
 * "unknown", not "none": it gets the sentence too.
 */
export function stopImpact(probe: DaemonProbe, pid: number, env: NodeJS.ProcessEnv, runDir: string): string | undefined {
    const terminals = probe.terminals;
    if (terminals !== undefined && terminals.live <= 0) return undefined;
    const override = env[RUN_DIR_ENV]?.trim();
    const which = `kelpid (pid ${String(pid)}${override !== undefined && override.length > 0 ? ` in ${runDir}` : ''})`;
    let ends: string;
    if (terminals === undefined) {
        ends = 'every terminal it is running';
    } else {
        ends = plural(terminals.live, 'terminal');
        if (terminals.agents > 0) {
            const idle = Math.max(0, terminals.agents - terminals.running - terminals.waiting);
            const states = [
                ...(terminals.running > 0 ? [`${String(terminals.running)} running`] : []),
                ...(terminals.waiting > 0 ? [`${String(terminals.waiting)} waiting`] : []),
                ...(idle > 0 ? [`${String(idle)} idle`] : [])
            ];
            ends += ` (${plural(terminals.agents, 'agent session')}: ${states.join(', ')})`;
        }
    }
    const own = callerIsPane(env, probe) ? ', including the terminal you are typing in' : '';
    return `This stops ${which} and ends ${ends}${own}.`;
}

/**
 * The guard in front of the SIGTERM (#311). A stop ends every terminal and agent the daemon runs,
 * and on 2026-10-01 one arrived as a recalled history line in an idle pane, so a person at a
 * terminal is asked first, with No as the answer to Return. Scripts are not asked (they would
 * hang): they are warned on stderr and the stop goes ahead, as it always did.
 *
 * Returns how the stop got through (for the lifecycle log), or null when the person said no.
 */
async function confirmStop(io: CliIO, args: ParsedArgs, probe: DaemonProbe, pid: number, paths: RunPaths): Promise<string | null> {
    if (args.force || args.yes) return args.yes && !args.force ? '--yes' : '--force';
    const env = io.env ?? process.env;
    const impact = stopImpact(probe, pid, env, paths.dir);
    if (impact === undefined) return 'nothing running';
    // Only a daemon that can hand its terminals over keeps them across a restart.
    const restartHint =
        readPidRecord(paths)?.handoff === true
            ? 'To restart it and keep them, run `kelpi daemon restart` (or `kelpid restart`) instead.'
            : undefined;
    if (io.interactive !== true || io.confirm === undefined) {
        io.err(`Warning: ${impact}`);
        if (restartHint !== undefined) io.err(restartHint);
        return 'not interactive';
    }
    io.err(impact);
    if (restartHint !== undefined) io.err(restartHint);
    if (await io.confirm('Stop anyway? [y/N] ')) return 'confirmed';
    io.err('kelpid was not stopped.');
    return null;
}

async function commandStop(io: CliIO, args: ParsedArgs): Promise<number> {
    const env = io.env ?? process.env;
    const paths = runPathsFor(env);
    const probe = await probeDaemon(paths, { timeoutMs: 500 });
    const pid = probe.pid ?? probe.record?.pid;

    let how = 'not answering';
    if (!probe.alive) {
        if (pid !== undefined && isProcessAlive(pid)) {
            io.err(`kelpid (pid ${String(pid)}) is not answering on ${paths.socket}; sending SIGTERM anyway`);
        } else {
            io.out('kelpid is not running');
            return 0;
        }
    }
    if (pid === undefined) {
        io.err(`kelpid is running on ${paths.socket} but its pid is unknown; cannot stop it`);
        return 1;
    }
    if (probe.alive) {
        const confirmed = await confirmStop(io, args, probe, pid, paths);
        if (confirmed === null) return 1;
        how = confirmed;
    }

    // Asked BEFORE the SIGTERM, because after it there is nobody left to ask — and a daemon
    // that never managed to write is exactly the one whose "stopped cleanly" is a lie. This is
    // the observed P0: `kelpid stop` printed a clean stop over a database of zero bytes.
    const degraded = probe.persistence?.degraded === true;

    // #314: the daemon cannot say who sent its SIGTERM, so the sender writes it down first.
    recordLifecycleRequest(paths.dir, { verb: 'stop', targetPid: pid, how }, { requester: { ...currentRequester(env), argv: args.argv } });

    try {
        process.kill(pid, 'SIGTERM');
    } catch (error) {
        io.err(`failed to signal kelpid (pid ${String(pid)}): ${(error as Error).message}`);
        return 1;
    }

    const timeoutMs = args.timeoutMs ?? STOP_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (!isProcessAlive(pid)) {
            if (degraded) {
                warnIfDegraded(
                    io,
                    probe,
                    `kelpid (pid ${String(pid)}) exited, but it was NOT saving state — everything from that session is gone.`,
                    'fix the database path (the errno above says why), then `kelpid start`.'
                );
                return 1;
            }
            io.out(`kelpid stopped (pid ${String(pid)})`);
            return 0;
        }
        await sleep(100);
    }

    try {
        process.kill(pid, 'SIGKILL');
    } catch {
        // It exited between the check and the signal — that is the outcome we wanted.
    }
    io.err(`kelpid (pid ${String(pid)}) did not exit within ${String(timeoutMs)}ms; sent SIGKILL`);
    // A SIGKILL'd daemon cannot shut its terminal hosts down, and a stop means every shell ends:
    // a draining older host's too (#372).
    for (const protocol of recordedHostProtocols(paths.dir)) {
        const hostPid = await verifiedHostPid(resolveHostPaths(paths.dir, protocol));
        if (hostPid === undefined) continue;
        await endHost(hostPid);
        io.err(`ended its terminal host (pid ${String(hostPid)}) and the shells it held`);
    }
    return 1;
}

/**
 * What `restart-old-terminals` does, as one sentence (#372). The terminal it is typed in may be
 * one of them: it then ends with the rest, and this command with it.
 */
export function restartOldImpact(hosts: readonly ControlPingOldHost[], env: NodeJS.ProcessEnv): string {
    const panes = hosts.flatMap((host) => host.paneIDs);
    const agents = hosts.reduce((total, host) => total + host.agents, 0);
    const busy = hosts.reduce((total, host) => total + host.busyAgents, 0);
    const own = env['KELPI_PANE_ID']?.trim().toUpperCase();
    const here = own !== undefined && panes.some((paneID) => paneID.toUpperCase() === own);
    return (
        `This restarts ${plural(panes.length, 'terminal')} still on an older terminal host on the current one. ` +
        `Each shell starts again in its folder` +
        (agents > 0 ? ` and ${plural(agents, 'Claude or Codex session')} ${agents === 1 ? 'resumes' : 'resume'}` : '') +
        (busy > 0 ? ` (${String(busy)} working right now: the turn in progress is interrupted)` : '') +
        '. Anything else running in them stops' +
        (here ? ', including in the terminal you are typing in, which ends this command too.' : '.')
    );
}

/**
 * `kelpid restart-old-terminals` (#372): restart every terminal still on an older terminal host
 * on the current one, resuming their agents, so the old host exits and frees what it holds. It
 * asks first at a terminal, as `stop` does (#311), and a script gets the warning on stderr.
 */
async function commandRestartOldTerminals(io: CliIO, args: ParsedArgs): Promise<number> {
    const env = io.env ?? process.env;
    const paths = runPathsFor(env);
    const probe = await probeDaemon(paths, { timeoutMs: 1000 });
    if (!probe.alive) {
        io.out('kelpid is not running');
        return 1;
    }
    const old = probe.terminalHosts?.old ?? [];
    if (old.length === 0) {
        io.out('No terminals are running on an older terminal host.');
        return 0;
    }
    const impact = restartOldImpact(old, env);
    if (!args.force && !args.yes) {
        if (io.interactive !== true || io.confirm === undefined) {
            io.err(`Warning: ${impact}`);
        } else {
            io.err(impact);
            if (!(await io.confirm('Restart them? [y/N] '))) {
                io.err('Nothing was restarted.');
                return 1;
            }
        }
    }
    // Shutting the old host down and the resume's settle take a few seconds.
    const reply = await requestControl({ socketPath: paths.socket }, { command: 'restart-old-terminals' }, { timeoutMs: 60_000 });
    if (reply === undefined) {
        io.err('kelpid did not answer. `kelpi daemon status` shows whether the old terminal host is still there.');
        return 1;
    }
    if (reply['ok'] !== true) {
        io.err(`kelpid could not restart them: ${typeof reply['error'] === 'string' ? reply['error'] : 'unknown error'}`);
        return 1;
    }
    const panes = typeof reply['panes'] === 'number' ? reply['panes'] : 0;
    const resumed = typeof reply['resumed'] === 'number' ? reply['resumed'] : 0;
    io.out(
        `Restarted ${plural(panes, 'terminal')} on the current terminal host` +
            (resumed > 0 ? ` and resumed ${plural(resumed, 'agent session')}` : '') +
            '. The old terminal host has exited.'
    );
    return 0;
}

/** How long `kelpid restart` waits for the old daemon to hand off (a restore in progress, then checkpoints). */
const RESTART_HANDOFF_TIMEOUT_MS = 30_000;
/** A respawn request older than this is stale (its restart gave up) and is ignored. */
const RESPAWN_REQUEST_TTL_MS = 60_000;

function respawnRequestPath(paths: RunPaths): string {
    return nodePath.join(paths.dir, `daemon-v${String(paths.protocol)}.respawn`);
}

/** Ask the daemon that receives the next SIGUSR2 to start its own successor (`onHandedOff`). */
function writeRespawnRequest(paths: RunPaths): void {
    fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(respawnRequestPath(paths), `${new Date().toISOString()}\n`, { mode: 0o600 });
}

/** True, once, for a fresh respawn request; the file is removed either way. */
function takeRespawnRequest(paths: RunPaths): boolean {
    const file = respawnRequestPath(paths);
    try {
        const age = Date.now() - fs.statSync(file).mtimeMs;
        fs.unlinkSync(file);
        return age < RESPAWN_REQUEST_TTL_MS;
    } catch {
        return false;
    }
}

/**
 * `kelpid restart`: the daemon hands its terminals to the terminal host, exits, and starts its
 * own successor, which adopts them (`docs/terminal-host.md` §10). A daemon from before the host
 * gets a full stop and start instead: SIGUSR2 would kill it without saving anything.
 */
async function commandRestart(io: CliIO, args: ParsedArgs): Promise<number> {
    const env = io.env ?? process.env;
    const paths = runPathsFor(env);
    const probe = await probeDaemon(paths, { timeoutMs: 500 });
    const pid = probe.pid ?? probe.record?.pid;
    if (!probe.alive || pid === undefined) {
        io.out('kelpid is not running; starting it');
        return commandStart(io, args);
    }
    if (readPidRecord(paths)?.handoff !== true) {
        io.err(`kelpid (pid ${String(pid)}) cannot hand its terminals over; restarting it with a full stop (its shells end)`);
        const stopped = await commandStop(io, args);
        return stopped === 0 ? commandStart(io, args) : stopped;
    }
    recordLifecycleRequest(paths.dir, { verb: 'restart', targetPid: pid, how: 'handoff' }, { requester: { ...currentRequester(env), argv: args.argv } });
    writeRespawnRequest(paths);
    try {
        process.kill(pid, 'SIGUSR2');
    } catch (error) {
        takeRespawnRequest(paths);
        io.err(`failed to signal kelpid (pid ${String(pid)}): ${(error as Error).message}`);
        return 1;
    }
    const exitDeadline = Date.now() + RESTART_HANDOFF_TIMEOUT_MS;
    while (isProcessAlive(pid)) {
        if (Date.now() >= exitDeadline) {
            io.err(`kelpid (pid ${String(pid)}) did not finish its handoff within ${String(RESTART_HANDOFF_TIMEOUT_MS)}ms`);
            return 1;
        }
        await sleep(100);
    }
    const startDeadline = Date.now() + START_TIMEOUT_MS;
    for (;;) {
        const next = await probeDaemon(paths, { timeoutMs: 500 });
        if (next.alive && next.pid !== pid) {
            io.out(
                `kelpid restarted (pid ${String(pid)} → ${next.pid === undefined ? 'unknown' : String(next.pid)}); running terminals were kept`
            );
            return 0;
        }
        if (Date.now() >= startDeadline) {
            io.err('kelpid handed its terminals over but no successor answered; run `kelpid start` to adopt them');
            return 1;
        }
        await sleep(100);
    }
}

async function commandStatus(io: CliIO, args: ParsedArgs): Promise<number> {
    const env = io.env ?? process.env;
    const paths = runPathsFor(env);
    const probe = await probeDaemon(paths, { timeoutMs: 1000 });
    const record = readPidRecord(paths);
    const port = record?.http_port ?? readPortFile(paths);

    const health = probe.persistence;
    const tcp = probe.tcp;

    if (args.json) {
        io.out(
            JSON.stringify({
                running: probe.alive,
                pid: probe.pid ?? null,
                version: probe.version ?? null,
                build: probe.build ?? null,
                protocol: paths.protocol,
                socket: paths.socket,
                control_socket: resolveControlEndpoints(env).socketPath,
                http_port: port ?? null,
                run_dir: paths.dir,
                // null = the daemon did not report (an older one); absent health is not health.
                // Snake_case to match every other key in this object and `ping`'s own block.
                persistence:
                    health === undefined
                        ? null
                        : {
                              ok: health.ok,
                              degraded: health.degraded,
                              path: health.path ?? null,
                              error: health.error ?? null,
                              errno: health.errno ?? null,
                              failed_saves: health.failedSaves ?? 0
                          },
                // §SET-021: null = no TCP listener was configured, which is NOT the same fact
                // as one that was asked for and failed to bind.
                tcp:
                    tcp === undefined
                        ? null
                        : {
                              requested: tcp.requested,
                              host: tcp.host ?? null,
                              bound: tcp.bound ?? null,
                              error: tcp.error ?? null
                          },
                // null = the compat socket is serving (or an older daemon did not report).
                compat:
                    probe.compat === undefined
                        ? null
                        : { path: probe.compat.path, error: probe.compat.error },
                // The KELPI_SOCKET value panes carry; null = the daemon did not report one.
                pane_route: probe.paneRoute ?? null,
                // Where the TCP route's secret lives (wire-protocol.md §1.3). The path, never the
                // value: a dev container is told where to copy KELPI_SOCKET_SECRET from.
                control_secret_file: controlSecretPath(paths.dir),
                // #372: null = in-process PTYs, or a daemon that did not report its hosts.
                terminal_hosts:
                    probe.terminalHosts === undefined
                        ? null
                        : {
                              current: probe.terminalHosts.current,
                              old: probe.terminalHosts.old.map((host) => ({
                                  pid: host.pid,
                                  protocol: host.protocol,
                                  version: host.version,
                                  reason: host.reason,
                                  started_at: host.startedAt,
                                  pane_ids: host.paneIDs,
                                  agents: host.agents,
                                  busy_agents: host.busyAgents
                              }))
                          },
                ...(probe.alive ? {} : { reason: probe.reason ?? 'not running' })
            })
        );
        // Running-but-not-saving is a failed health check, not a passing one.
        return probe.alive && health?.degraded !== true ? 0 : 1;
    }

    if (!probe.alive) {
        io.out(`kelpid is not running (${probe.reason ?? 'no socket'})`);
        if (probe.stalePidRecord) io.out(`  stale pid record: ${paths.pid}`);
        io.out(`  run dir: ${paths.dir}`);
        return 1;
    }

    io.out(`kelpid is running (pid ${probe.pid === undefined ? 'unknown' : String(probe.pid)})`);
    io.out(`  version: ${probe.version ?? 'unknown'} (build ${probe.build ?? 'unknown'})`);
    io.out(`  protocol: ${String(paths.protocol)}`);
    // A degraded compat socket is not a degraded daemon — panes route via their injected
    // KELPI_SOCKET, but this line is where a user learns their plain-terminal `kelpi` commands
    // on the default socket are reaching a DIFFERENT app (typically the Swift one).
    io.out(
        probe.compat === undefined
            ? `  control: ${resolveControlEndpoints(env).socketPath}`
            : `  control: ${probe.compat.path} DEGRADED — ${probe.compat.error}`
    );
    if (probe.paneRoute !== undefined) io.out(`  pane route: ${probe.paneRoute}`);
    // wire-protocol.md §1.3: every TCP caller presents this file's contents first.
    io.out(`  control secret: ${controlSecretPath(paths.dir)} (KELPI_SOCKET_SECRET for TCP callers outside a pane)`);
    // §SET-021 / §AGNT-005: a `tcp-port` that never bound used to be a log line inside the
    // daemon, so every `KELPI_SOCKET=tcp:…` client just timed out with nothing to read. Printed
    // only when TCP was actually asked for — silence still means "Unix socket only".
    if (tcp !== undefined) {
        io.out(
            tcp.bound !== undefined
                ? `  tcp: listening on ${tcp.host ?? '127.0.0.1'}:${String(tcp.bound)}`
                : `  tcp: UNAVAILABLE — port ${String(tcp.requested)} did not bind${tcp.error === undefined ? '' : ` (${tcp.error})`}`
        );
    }
    io.out(`  discovery: ${paths.socket}`);
    if (port !== undefined) io.out(`  http: ${httpURL(env, port)}`);
    const url = runDirClientURL(env, paths);
    if (url !== undefined) io.out(`  url: ${url}`);
    io.out(`  run dir: ${paths.dir}`);
    const hosts = probe.terminalHosts;
    if (hosts !== undefined) {
        io.out(
            hosts.current === null
                ? '  terminal host: none, terminals run in-process and end with the daemon'
                : `  terminal host: pid ${String(hosts.current.pid)} (${hosts.current.version}, generation ${String(hosts.current.protocol)})`
        );
        for (const host of hosts.old) {
            // Its start rather than its version: a host from before #372 reports a `-dev` one.
            io.out(
                `  old terminal host: pid ${String(host.pid)} (generation ${String(host.protocol)}` +
                    `${host.startedAt === null ? '' : `, started ${host.startedAt}`}), ` +
                    `${plural(host.paneIDs.length, 'terminal')}${host.agents > 0 ? `, ${plural(host.agents, 'agent session')}` : ''}`
            );
            io.out(`    It ${host.reason}. It exits when its last terminal does.`);
            io.out('    To restart them on the current host now: kelpi daemon restart-old-terminals');
        }
    }
    io.out(
        `  persistence: ${health === undefined ? 'unknown (daemon did not report)' : health.degraded ? `DEGRADED — ${health.path ?? 'unknown path'}` : `ok (${health.path ?? 'unknown path'})`}`
    );
    if (tcp !== undefined && tcp.bound === undefined) {
        io.err(
            `Warning: the TCP control listener on port ${String(tcp.requested)} is not running${tcp.error === undefined ? '' : ` (${tcp.error})`}.`
        );
        io.err(
            '  Repair: free the port or set a different `tcp-port` in ~/.config/kelpi/config, then restart kelpid. Unix-socket clients are unaffected.'
        );
    }
    return warnIfDegraded(io, probe) ? 1 : 0;
}

/**
 * `kelpid url [--tailnet]` — stdout is exactly the URL and nothing else, so
 * `open "$(kelpid url)"` works and anything diagnostic goes to stderr.
 *
 * `--tailnet` swaps the loopback origin for the machine's MagicDNS one, after making sure
 * `tailscale serve` actually fronts the daemon's port (`lifecycle/tailnet.ts` — it configures
 * an idle serve, reports that on stderr, and refuses to replace a foreign one).
 */
async function commandUrl(io: CliIO, tailnet: boolean): Promise<number> {
    const env = io.env ?? process.env;
    const paths = runPathsFor(env);
    const probe = await probeDaemon(paths, { timeoutMs: 1000 });

    if (!probe.alive) {
        io.err(`kelpid is not running (${probe.reason ?? 'no socket'})`);
        io.err('Repair: start it with `kelpid start`, then run `kelpid url` again.');
        return 1;
    }

    const record = readPidRecord(paths);
    const port = (tailnet ? probe.http?.port : undefined) ?? record?.http_port ?? readPortFile(paths);
    const token = readToken(paths);
    if (port === undefined || token === undefined) {
        io.err(`kelpid is running but ${paths.dir} has no HTTP port or token to build a URL from`);
        io.err('Repair: restart it (`kelpid stop` then `kelpid start`) so it rewrites the run dir.');
        return 1;
    }

    if (!tailnet) {
        io.out(clientURL(env, port, token));
        return 0;
    }

    const result = await resolveTailnetURL({
        port, host: probe.http?.host, token, run: io.tailscaleRunner,
        forwardingFile: nodePath.join(paths.dir, 'tailscale-serve.json')
    });
    if (result.kind === 'error') {
        io.err(result.message);
        if (result.repair !== undefined) io.err(`Repair: ${result.repair}`);
        return 1;
    }
    for (const note of result.notes) io.err(note);
    io.out(result.url);
    return 0;
}

/**
 * The pairing URL as a scannable symbol, on stderr, under the URL.
 *
 * WHY THIS EXISTS. A headless host has no Settings window, and the device being paired is
 * usually a phone: the URL is a MagicDNS host plus a 43-character `kd_` token, which nobody
 * types. There is no Swift precedent for any of this (the shipped app has no phone UI at all),
 * so this rule is owner-directed, like the rest of the phone program.
 *
 * WHY STDERR. `pair` has the same stream discipline as `url`: stdout is EXACTLY the URL, so
 * `open "$(kelpid pair --name x --tailnet)"` works. The symbol is human framing, like the
 * "paired ..." and "Revoke any time with ..." lines already on stderr, and putting it on stdout
 * would break every caller that pipes this. Both streams are the terminal in the case that
 * matters and Node's writes to a TTY are synchronous, so it still appears under the URL.
 *
 * WHY TAILNET ONLY. Same rule the pair card follows (D2, `settings/RemoteTab.tsx`): without
 * `--tailnet` the daemon builds `http://127.0.0.1:<port>/?token=...`, which a phone cannot
 * reach whatever it does with the picture. The pairing still succeeds and the URL still prints;
 * only the symbol is withheld, with the reason.
 *
 * `qrText` carries the LIGHT modules in its glyphs, which is the right polarity on a dark
 * terminal and wrong on a light one, so `--qr-invert` exists. Nothing is coloured: the string
 * goes out as it comes back, because an escape sequence in the middle of a symbol is a run of
 * modules the camera reads as the wrong colour, and the terminal's own palette is not ours to
 * assume beyond dark-or-light.
 */
function writePairQr(io: CliIO, url: string, tailnet: boolean, invert: boolean): void {
    if (!tailnet) {
        io.err('(--qr drew nothing: this is a loopback URL, which a phone cannot reach. Add --tailnet.)');
        return;
    }
    io.err('');
    for (const line of qrText(encodeQr(url), { invert }).split('\n')) io.err(line);
    io.err('');
}

/**
 * `kelpid pair --name <who> [--tailnet] [--qr]`: mint a paired-device token and print the URL
 * that carries it. Multi-user remote access: every person/device gets its OWN token
 * (`lifecycle/devices.ts`), so revoking one (`kelpid devices revoke`) strands nobody else and
 * never rotates the run dir's owner token.
 *
 * Same stream discipline as `url`: stdout is exactly the URL. If the tailnet half fails
 * AFTER the mint, the fresh entry is DELETED again (safe: its token never left this process)
 * — a pairing either yields a working URL or leaves no residue in the registry.
 */
async function commandPair(
    io: CliIO,
    name: string | undefined,
    tailnet: boolean,
    qr: boolean,
    qrInvert: boolean
): Promise<number> {
    const env = io.env ?? process.env;
    if (name === undefined || name.trim().length === 0) {
        io.err('kelpid pair needs --name <who> — the person or device this token is for.');
        io.err('Usage: kelpid pair --name <who> [--tailnet] [--qr [--qr-invert]]');
        return 2;
    }
    const paths = runPathsFor(env);
    const probe = await probeDaemon(paths, { timeoutMs: 1000 });
    if (!probe.alive) {
        io.err(`kelpid is not running (${probe.reason ?? 'no socket'})`);
        io.err('Repair: start it with `kelpid start`, then run `kelpid pair` again.');
        return 1;
    }
    const record = readPidRecord(paths);
    const port = (tailnet ? probe.http?.port : undefined) ?? record?.http_port ?? readPortFile(paths);
    if (port === undefined) {
        io.err(`kelpid is running but ${paths.dir} has no HTTP port to build a URL from`);
        io.err('Repair: restart it (`kelpid stop` then `kelpid start`) so it rewrites the run dir.');
        return 1;
    }

    const devicesFile = resolveDevicesPath(env);
    let minted: ReturnType<typeof mintDevice>;
    try {
        minted = mintDevice(devicesFile, name);
    } catch (failure) {
        io.err(`kelpid pair: ${failure instanceof Error ? failure.message : String(failure)}`);
        return 1;
    }

    let url: string;
    if (tailnet) {
        const result = await resolveTailnetURL({
            port, host: probe.http?.host, token: minted.token, run: io.tailscaleRunner,
            forwardingFile: nodePath.join(paths.dir, 'tailscale-serve.json')
        });
        if (result.kind === 'error') {
            // Delete, not revoke: the token was never printed, so there is nothing to keep a
            // record of, and a revoked ghost per failed attempt would clutter `devices`.
            try {
                removeDevice(devicesFile, minted.device.id);
                io.err(`(the "${minted.device.name}" device was rolled back — nothing was paired)`);
            } catch (rollbackFailure) {
                io.err(
                    `Warning: could not roll back the just-minted "${minted.device.name}" entry — ` +
                        `remove it yourself: kelpid devices revoke ${minted.device.id} ` +
                        `(${rollbackFailure instanceof Error ? rollbackFailure.message : String(rollbackFailure)})`
                );
            }
            io.err(result.message);
            if (result.repair !== undefined) io.err(`Repair: ${result.repair}`);
            return 1;
        }
        for (const note of result.notes) io.err(note);
        url = result.url;
    } else {
        url = clientURL(env, port, minted.token);
    }

    io.err(`paired "${minted.device.name}" (device ${minted.device.id})`);
    io.err(`The URL below carries this device's own token — send it to them, not to anyone else.`);
    io.err(`Revoke any time with: kelpid devices revoke ${minted.device.id}`);
    io.out(url);
    if (qr) writePairQr(io, url, tailnet, qrInvert);
    return 0;
}

/**
 * `kelpid devices [revoke|delete <id-or-name>]`: the registry's management verbs. Reads and
 * writes `devices.json` directly (same-UID trust, like every run-dir file); the daemon notices
 * on the next hello.
 *
 * Revoke and delete are two steps on purpose: revoke cuts the credential and KEEPS the record,
 * delete drops the record once the owner no longer wants it in the list. A live device is
 * refused by `deleteDevice` rather than silently revoked-and-deleted, so there is no spelling
 * of `devices` that cuts a device without leaving a trace of having done so.
 */
function commandDevices(io: CliIO, action: 'list' | 'revoke' | 'delete', target: string | undefined): number {
    const env = io.env ?? process.env;
    const file = resolveDevicesPath(env);
    try {
        if (action === 'revoke') {
            if (target === undefined) {
                io.err('kelpid devices revoke needs a device id or name (see `kelpid devices`).');
                io.err('Usage: kelpid devices revoke <id|name>');
                return 2;
            }
            const revoked = revokeDevice(file, target);
            if (revoked === null) {
                io.err(`no paired device matches "${target}" (see \`kelpid devices\`).`);
                return 1;
            }
            io.out(`revoked "${revoked.name}" (device ${revoked.id})`);
            io.err(
                'File (pane-asset) access is cut on its next request; the WS is refused at its next '
                    + 'connect, and any session it has open is cut within a moment (the daemon watches '
                    + 'the registry).'
            );
            return 0;
        }
        if (action === 'delete') {
            if (target === undefined) {
                io.err('kelpid devices delete needs a device id or name (see `kelpid devices`).');
                io.err('Usage: kelpid devices delete <id|name>');
                return 2;
            }
            const deleted = deleteDevice(file, target);
            if (deleted === null) {
                io.err(`no paired device matches "${target}" (see \`kelpid devices\`).`);
                return 1;
            }
            io.out(`deleted "${deleted.name}" (device ${deleted.id})`);
            return 0;
        }
        const devices = loadDevices(file);
        if (devices.length === 0) {
            io.err('no paired devices. Pair one with: kelpid pair --name <who>');
            return 0;
        }
        for (const device of devices) {
            const state = device.revokedAt === undefined ? 'live   ' : 'revoked';
            const dates = `paired ${device.createdAt}${device.revokedAt !== undefined ? `, revoked ${device.revokedAt}` : ''}`;
            io.out(`${device.id}  ${state}  ${device.name}  (${dates})`);
        }
        return 0;
    } catch (failure) {
        io.err(`kelpid devices: ${failure instanceof Error ? failure.message : String(failure)}`);
        return 1;
    }
}

/**
 * `kelpid import` — the one-time migration from the macOS app's database.
 *
 * Three things this function owns that `import/` deliberately does not:
 *   - resolving the two default paths (they come from the environment, not the importer);
 *   - printing BOTH of them before anything is opened — an import replaces a whole database,
 *     so "which two files?" must be answerable before, not after;
 *   - refusing while a daemon is running against the target. `--force` does NOT override it:
 *     the running daemon holds the state in memory and its next save would overwrite whatever
 *     we imported, so the only correct order is stop → import → start. A `--dry-run` is let
 *     through (#360), with a note that it reads the database as last saved: it writes nothing,
 *     and "what would this bring over?" is the question to answer before stopping anything.
 *
 * "Running against the target" is judged from THIS environment: the run dir it names is probed,
 * and the answer only matters when the target is also the database that environment resolves.
 * A daemon started with a different `KELPID_RUN_DIR` is invisible here — the same blind spot every
 * other verb has, and the reason `--to` a foreign path only warns.
 */
/**
 * The default `--from`. Two legacy generations can hold nex data, and the PORT daemon's
 * (`nexd/nex.db`) wins when it exists: whoever ran the pre-rename port already imported the
 * Swift database once, so the Swift file underneath is the stale copy. A machine that only
 * ever ran the Swift app falls through to its database; a machine with neither gets the Swift
 * path back so the failure names the canonical location. The reader handles both generations.
 */
export function defaultImportSource(env: NodeJS.ProcessEnv, home: string): string {
    const swift = legacyMacAppDatabasePath(home);
    const candidates = [nodePath.join(legacyDataDir({ env, home }), LEGACY_DATABASE_FILENAME), swift];
    return candidates.find((candidate) => fs.existsSync(candidate)) ?? swift;
}

/**
 * The config half of the import: copy `~/.config/nex/config` beside the data. Copy-only and
 * never over an existing file — a Kelpi config the user already edited wins.
 */
function importLegacyConfig(
    env: NodeJS.ProcessEnv,
    home: string,
    dryRun: boolean
): { action: 'copied' | 'would-copy' | 'target-exists' | 'no-source'; from: string; to: string } {
    const from = nodePath.join(home, '.config', 'nex', 'config');
    const to = resolveConfigPath({ env, home });
    if (!fs.existsSync(from)) return { action: 'no-source', from, to };
    if (fs.existsSync(to)) return { action: 'target-exists', from, to };
    if (dryRun) return { action: 'would-copy', from, to };
    fs.mkdirSync(nodePath.dirname(to), { recursive: true, mode: 0o700 });
    fs.copyFileSync(from, to);
    return { action: 'copied', from, to };
}

/** What starts the daemon again after an import: the window's Start button, or a terminal. */
const START_AGAIN = "press Start in Kelpi's window (or open Kelpi.app, or run `kelpi daemon start`)";

/**
 * Said first to a caller in one of the daemon's own panes (#360): the stop it is about to be told
 * to run ends the terminal it is typing in.
 */
function paneWarning(env: NodeJS.ProcessEnv, probe: DaemonProbe): string {
    return callerIsPane(env, probe)
        ? 'Do this from Terminal.app, not here: this terminal is one of its panes, and stopping the daemon ends it. '
        : '';
}

/**
 * How to get the daemon out of an import's way, as the repair sentence. "This import" rather than
 * a bare `kelpi daemon import`, so a `--from` or `--force` the caller gave is not lost.
 */
function importSteps(env: NodeJS.ProcessEnv, probe: DaemonProbe, dryRun: boolean): string {
    return `${paneWarning(env, probe)}Stop it first with \`kelpi daemon stop\` (or \`kelpid stop\`), run this import again${dryRun ? ' without --dry-run' : ''}, then ${START_AGAIN}.`;
}

async function commandImport(io: CliIO, args: ParsedArgs): Promise<number> {
    const env = io.env ?? process.env;
    const home = env['HOME'] ?? homedir();
    const from = args.from === undefined ? defaultImportSource(env, home) : expandTilde(args.from, home);
    const to = args.to === undefined ? resolveDatabasePath({ env, home }) : expandTilde(args.to, home);

    // With --json stdout carries the report alone, so the announcement goes to stderr.
    const announce = args.json ? io.err : io.out;
    announce(`kelpid import${args.dryRun ? ' (dry run)' : ''}`);
    announce(`  from: ${from}`);
    announce(`  to:   ${to}`);

    const fail = (message: string, repair: string): number => {
        if (args.json) io.out(JSON.stringify({ ok: false, from, to, error: message, repair }));
        else {
            io.err(`Error: ${message}`);
            io.err(`Repair: ${repair}`);
        }
        return 1;
    };

    const probe = await probeDaemon(runPathsFor(env), { timeoutMs: 500 });
    const pid = probe.pid === undefined ? 'unknown' : String(probe.pid);
    // "Running against the target" = the daemon this environment describes owns that file.
    const daemonOwnsTarget = probe.alive && nodePath.resolve(to) === nodePath.resolve(resolveDatabasePath({ env, home }));
    if (daemonOwnsTarget) {
        if (args.dryRun !== true) {
            return fail(
                `kelpid is running (pid ${pid}) and owns ${to}`,
                `${importSteps(env, probe, false)} --force does not override this: a running daemon holds the state in memory and would overwrite the import on its next save. A --dry-run works while it runs.`
            );
        }
        io.err(
            `Note: kelpid is running (pid ${pid}) and owns ${to}. This dry run reads it as last saved, and the running daemon may hold newer changes, so the real import can judge it differently. The real import needs the daemon stopped.`
        );
    } else if (probe.alive) {
        io.err(`Warning: kelpid is running (pid ${pid}), but ${to} is not the database it opened; importing anyway.`);
    }

    let report: ImportReport;
    try {
        report = runImport({ from, to, force: args.force, dryRun: args.dryRun });
    } catch (error) {
        // The live daemon can hold its database in a state a read-only open cannot read. That
        // is a read failure, not a verdict, so it must not end in the importer's "pass --force".
        if (daemonOwnsTarget && isLegacyImportError(error) && error.code === 'target-unreadable') {
            return fail(
                `${error.message} while kelpid (pid ${pid}) has it open`,
                `${paneWarning(env, probe)}Stop it first with \`kelpi daemon stop\` (or \`kelpid stop\`) and run this dry run again: a stopped daemon's database can be read. This failure alone is no reason to pass --force.`
            );
        }
        if (isLegacyImportError(error)) return fail(error.message, error.repair);
        return fail(
            error instanceof Error ? error.message : String(error),
            'Re-run with --dry-run to see how far the import gets without writing anything.'
        );
    }

    const config = importLegacyConfig(env, home, args.dryRun === true);

    if (args.json) {
        io.out(JSON.stringify({ ok: true, ...report, config }));
        return 0;
    }

    io.out(
        `${report.dryRun ? 'would import' : 'imported'} ${String(report.workspaces)} workspace(s), ${String(report.panes)} pane(s), ${String(report.groups)} group(s), ${String(report.repos)} repo(s)`
    );
    if (report.resumable > 0) {
        io.out(`  agent session(s) to resume on the next start: ${String(report.resumable)}`);
    }
    if (report.targetFreshInstall) {
        io.out(
            report.dryRun
                ? '  would replace: the untouched "Default" workspace of a fresh install (backed up first, no --force needed)'
                : '  replaced: the untouched "Default" workspace of a fresh install'
        );
    }
    if (report.backupPath !== null) io.out(`  backup: ${report.backupPath}`);
    switch (config.action) {
        case 'copied':
            io.out(`  config: copied ${config.from} -> ${config.to}`);
            break;
        case 'would-copy':
            io.out(`  config: would copy ${config.from} -> ${config.to}`);
            break;
        case 'target-exists':
            io.out(`  config: ${config.to} already exists — left alone`);
            break;
        case 'no-source':
            break; // nothing to bring over, nothing to say
    }
    if (report.skipped.length > 0) {
        io.out(`  skipped ${String(report.skipped.length)} row(s):`);
        for (const row of report.skipped) {
            io.out(`    ${row.table} ${row.id ?? '(no id)'}: ${row.reason}`);
        }
    }
    if (report.warnings.length > 0) {
        io.out('  warnings:');
        for (const warning of report.warnings) io.out(`    ${warning}`);
    }
    io.out(
        report.dryRun
            ? daemonOwnsTarget
                ? `Nothing was written. ${importSteps(env, probe, true)}`
                : 'Nothing was written. Re-run without --dry-run to import.'
            : `Next: ${START_AGAIN}. Panes are restored, and every agent session resumes at once.`
    );
    return 0;
}

function printInfo(io: CliIO, info: DaemonInfo): void {
    io.out(`kelpid running (pid ${String(info.pid)})`);
    io.out(`  control: ${info.socketPath}`);
    io.out(`  discovery: ${info.runSocketPath}`);
    if (info.tcpPort !== undefined) io.out(`  control tcp: 127.0.0.1:${String(info.tcpPort)}`);
    io.out(`  http: ${info.url}`);
    // The one line a person actually needs: `http:` alone loads a client that cannot log in.
    // Only at a terminal: a detached daemon's stdout is its log file (#314), which people attach
    // to issues, and the token is the owner credential. `kelpid url` prints it on demand.
    io.out(
        io.stdoutIsTerminal === true
            ? `  url: ${info.url}/?token=${encodeURIComponent(info.token)}`
            : `  url: ${info.url}/?token=<not logged; \`kelpid url\` prints it>`
    );
    io.out(
        `  db: ${info.dbPath}${info.persistence.degraded ? ` — DEGRADED: ${info.persistence.error ?? 'not saving'}` : ''}`
    );
    io.out(`  workspaces: ${String(info.workspaces)} (resuming ${String(info.resumeTuples)} session(s))`);
}

/** The whole CLI as a function: returns the process exit code. */
export async function runKelpid(argv: readonly string[], io: CliIO = defaultIO()): Promise<number> {
    const args = parseKelpidArgs(argv);
    if (args.error !== undefined) {
        io.err(args.error);
        io.err(USAGE);
        return 2;
    }
    switch (args.command) {
        case 'help':
            io.out(USAGE);
            return 0;
        case 'version':
            io.out(resolveDaemonVersion(io.env ?? process.env).version);
            return 0;
        case 'start':
            return commandStart(io, args, args.foreground ? await connectTestOwner(io.env ?? process.env) : undefined);
        case 'stop':
            return commandStop(io, args);
        case 'restart':
            return commandRestart(io, args);
        case 'restart-old-terminals':
            return commandRestartOldTerminals(io, args);
        case 'status':
            return commandStatus(io, args);
        case 'url':
            return commandUrl(io, args.tailnet);
        case 'pair':
            return commandPair(io, args.pairName, args.tailnet, args.qr, args.qrInvert);
        case 'devices':
            return commandDevices(io, args.deviceAction, args.deviceTarget);
        case 'import':
            return commandImport(io, args);
    }
}

/** True when this module is what node was asked to run (not an import from a test). */
function isEntrypoint(): boolean {
    const entry = process.argv[1];
    if (entry === undefined) return false;
    try {
        return pathToFileURL(realpathSync(entry)).href === import.meta.url;
    } catch {
        return false;
    }
}

if (isEntrypoint()) {
    void runKelpid(process.argv.slice(2)).then(
        (code) => {
            if (code !== 0) process.exitCode = code;
        },
        (error: unknown) => {
            process.stderr.write(`kelpid: ${error instanceof Error ? error.message : String(error)}\n`);
            process.exitCode = 1;
        }
    );
}
