/**
 * What `scripts/self-upgrade.mjs` decides before it restarts anything, as pure functions.
 *
 * THE TWO WAYS A KELPI IS UPDATED
 * -------------------------------
 *   1. A CHECKOUT-LAUNCHED app: the bundle this repository packages, run from its own
 *      `packages/shell/out/Kelpi-darwin-arm64/Kelpi.app`. Nothing updates it but this script,
 *      which stops that app and its daemon and relaunches the bundle.
 *   2. A RELEASE install: the signed app in `/Applications/Kelpi.app` (or anywhere else it was
 *      copied). It updates itself from GitHub releases through update.electronjs.org
 *      (`packages/shell/src/updater.ts`, `.github/workflows/release.yml`), so publishing a
 *      release IS its promote. This script must never stop it, and cannot promote it.
 *
 * WHY THIS IS A REFUSAL AND NOT A WARNING. On 2026-12-01 a promote from a fresh worktree of main
 * logged "running app pids: (none)" and "running daemon pids: (none)": the owner's live app was the
 * release in /Applications, which the script did not recognise. It went on regardless. `open` on
 * the worktree's bundle only activated the app that was already running, the restarter's health
 * check was answered by the release app's untouched daemon (both share the run dir), and
 * `last-promote.json` said "promoted" for a promote that changed nothing. So:
 *
 *   - a Kelpi that is not this bundle's (an app or a daemon) is a refusal that says how that
 *     install is updated (`refusal`);
 *   - nothing of this bundle's running is a refusal too: there is nothing to stop, and so nothing
 *     a health check could prove was replaced;
 *   - and the restarter only writes "promoted" for a daemon that is NEW (not one it stopped) and
 *     is this bundle's own (`restarterScript`).
 */

/** The process table as `ps -axo pid=,command=` prints it, one `{ pid, command }` per line. */
export function parsePsTable(psTable) {
    return psTable
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => {
            const space = line.search(/\s/);
            return space < 0 ? { pid: Number(line), command: '' } : { pid: Number(line.slice(0, space)), command: line.slice(space).trim() };
        })
        .filter((entry) => Number.isInteger(entry.pid) && entry.pid > 0);
}

/** A packaged Kelpi's main process: the bundle's own executable, first on the command line. */
const KELPI_APP = /^(.*?\.app)\/Contents\/MacOS\/Kelpi(?:\s|$)/;
/** A packaged daemon's entry, as `shell/src/daemon.ts` starts it: `<node> <bundle>/Contents/Resources/daemon/kelpid.js start --foreground`. */
const KELPI_DAEMON_ENTRY = /\/Contents\/Resources\/daemon\/(?:kelpid|nexd)\.js start --foreground/;

/**
 * The bundle a packaged daemon runs from, or undefined for any other process. The entry is the
 * argv word after the node binary's (the bundle's own `Resources/node`, or one off PATH), so its
 * bundle starts at the last " /" before it, which keeps a bundle path with spaces in one piece.
 */
function daemonBundle(command) {
    const at = command.search(KELPI_DAEMON_ENTRY);
    if (at < 0) return undefined;
    const before = command.slice(0, at);
    const start = before.lastIndexOf(' /');
    const bundle = start < 0 ? before : before.slice(start + 1);
    return bundle.endsWith('.app') ? bundle : null;
}

/**
 * Which processes are this bundle's app and daemon, and which are some other Kelpi.
 *
 * `appPath` and `legacyAppPaths` are the bundles this promote owns (the legacy ones are this
 * checkout's pre-rename bundles); `daemonPattern` is the path-anchored daemon match the script has
 * always used. A FOREIGN Kelpi is a packaged Kelpi app or daemon (by the shapes above) that is
 * none of those: the release in /Applications, or another checkout's bundle. Sandboxes and dev
 * instances run Electron and `packages/daemon/dist/kelpid.js`, so they are neither.
 */
export function classifyRunning({ psTable, appPath, legacyAppPaths = [], daemonPattern, selfPid = -1 }) {
    const processes = parsePsTable(psTable).filter((entry) => entry.pid !== selfPid);
    const ownApps = appPath.endsWith('.app') ? [appPath, ...legacyAppPaths] : legacyAppPaths;
    const appPids = processes
        .filter((entry) => ownApps.some((bundle) => entry.command.includes(`${bundle}/Contents/MacOS/`)))
        .map((entry) => entry.pid);
    const daemonPids = processes
        .filter(
            (entry) =>
                entry.command.includes('start --foreground') &&
                (entry.command.includes(daemonPattern) || legacyAppPaths.some((bundle) => entry.command.includes(`${bundle}/Contents/Resources/daemon/`)))
        )
        .map((entry) => entry.pid);
    const foreign = [];
    for (const entry of processes) {
        if (appPids.includes(entry.pid) || daemonPids.includes(entry.pid)) continue;
        const app = KELPI_APP.exec(entry.command);
        // A helper's bundle sits inside the app's (`Kelpi.app/Contents/Frameworks/Kelpi Helper
        // (Renderer).app/Contents/MacOS/Kelpi Helper (Renderer)`): it is the app's process, not one.
        if (app !== null && !(app[1] ?? '').includes('/Contents/')) {
            foreign.push({ pid: entry.pid, kind: 'app', bundle: app[1] ?? null });
            continue;
        }
        const bundle = daemonBundle(entry.command);
        if (bundle !== undefined) foreign.push({ pid: entry.pid, kind: 'daemon', bundle });
    }
    return { appPids, daemonPids, foreign };
}

/** Whether a bundle is a checkout's own packaging output rather than an installed copy. */
export function isCheckoutBundle(bundle) {
    return typeof bundle === 'string' && /\/packages\/shell\/out\/[^/]+\/[^/]+\.app$/.test(bundle);
}

/**
 * Why this promote must not go ahead, or null when it may: the lines to print, and the reason
 * that lands in `last-promote.json`.
 */
export function refusal({ appPids, daemonPids, foreign }, { appPath }) {
    if (foreign.length > 0) {
        const bundles = [...new Set(foreign.map((entry) => entry.bundle ?? '(an unknown bundle)'))];
        const releases = bundles.filter((bundle) => !isCheckoutBundle(bundle));
        const lines = [
            `another Kelpi is running, not the bundle this promote replaces (${appPath}):`,
            ...foreign.map((entry) => `  ${entry.kind} pid ${String(entry.pid)}: ${entry.bundle ?? '(an unknown bundle)'}`),
            'Its daemon shares the run dir, so a health check after a relaunch would be answered by it and prove nothing.'
        ];
        if (releases.length > 0) {
            lines.push(
                `${releases.join(', ')} is a release install: it updates itself from GitHub releases through`,
                'update.electronjs.org (.github/workflows/release.yml), so publishing a release IS its promote.',
                'This script never stops it. To run just the battery before tagging a release:',
                '  node scripts/self-upgrade.mjs --gate-only'
            );
        }
        const checkouts = bundles.filter((bundle) => isCheckoutBundle(bundle));
        if (checkouts.length > 0) {
            lines.push(
                `${checkouts.join(', ')} is another checkout's bundle: promote it from that checkout, or put this`,
                'build in its place and pass --app <that bundle> (docs/plugin-handoff.md "Promoting a build").'
            );
        }
        lines.push('Nothing was stopped, launched or promoted.');
        return { reason: 'another-kelpi-running', lines, foreign };
    }
    if (appPids.length === 0 && daemonPids.length === 0) {
        return {
            reason: 'nothing-to-promote',
            lines: [
                `nothing launched from this bundle is running (${appPath}), so there is nothing to stop and`,
                'nothing a health check could prove was replaced. A promote only replaces a running',
                `checkout-launched app. To start this bundle instead: open "${appPath}"`,
                'Nothing was stopped, launched or promoted.'
            ]
        };
    }
    return null;
}

/** A value as one single-quoted shell word. */
export function shellWord(value) {
    return `'${String(value).replaceAll("'", "'\\''")}'`;
}

/**
 * The detached restarter: stop the app, stop (or hand off) the daemon, relaunch, and wait for a
 * daemon that proves the relaunch happened.
 *
 * A /healthz answer alone proves nothing: every daemon that shares the run dir writes a port file
 * there, and on 2026-12-01 the release app's untouched daemon answered and the verdict was
 * "promoted". So the daemon that answers must be NEW (not one this restarter stopped) and this
 * bundle's own (its command line holds `daemonPattern`); anything else is waited past, and named
 * in the "restart-failed" verdict if it is all there ever is.
 */
export function restarterScript({ stamp, logFile, statusFile, runDir, appPids, daemonPids, handoff, relaunchCmd, daemonPattern, promoteLog, healthTries = 60 }) {
    // A handoff can wait up to 10 s for a restore in progress before it checkpoints, so it gets 30 s.
    const waitGone = (pid, ticks = 30) => `
i=0; while kill -0 ${pid} 2>/dev/null && [ $i -lt ${ticks} ]; do sleep 0.5; i=$((i+1)); done
kill -0 ${pid} 2>/dev/null && kill -9 ${pid} 2>/dev/null`;
    const stopDaemon = (pid) =>
        handoff.has(pid)
            ? `echo "restarter: handing off daemon ${pid}"; kill -USR2 ${pid} 2>/dev/null${waitGone(pid, 60)}`
            : `echo "restarter: stopping daemon ${pid}"; kill -TERM ${pid} 2>/dev/null${waitGone(pid)}`;
    const logPath = JSON.stringify(promoteLog ?? logFile);
    return `#!/bin/sh
# kelpi self-upgrade restarter (${stamp}): detached so it survives the daemon it kills.
exec > ${shellWord(logFile)} 2>&1
echo "restarter: starting ($(date))"
sleep 1
${appPids.map((pid) => `echo "restarter: stopping app ${pid}"; kill -TERM ${pid} 2>/dev/null${waitGone(pid)}`).join('\n')}
${daemonPids.map(stopDaemon).join('\n')}
echo "restarter: relaunching"
${relaunchCmd}
echo "restarter: waiting for this bundle's new daemon"
STOPPED=" ${daemonPids.join(' ')} "
DAEMON_PATTERN=${shellWord(daemonPattern)}
SEEN=""
i=0
# The port file is daemon-v<PROTOCOL>.port and the protocol number moves with the wire
# (v1 -> v2 on 2026-09-09): try every version present. Only a live daemon answers /healthz, and
# only a NEW daemon of THIS bundle counts: its pid is not one stopped above, and its command line
# names this bundle's daemon.
while [ $i -lt ${healthTries} ]; do
  for PORT_FILE in ${shellWord(runDir)}/daemon-v*.port; do
    PORT=$(cat "$PORT_FILE" 2>/dev/null)
    [ -n "$PORT" ] || continue
    BODY=$(curl -s -m 2 "http://127.0.0.1:$PORT/healthz" 2>/dev/null) || continue
    PID=$(printf '%s' "$BODY" | sed -n 's/.*"pid":\\([0-9][0-9]*\\).*/\\1/p')
    [ -n "$PID" ] || continue
    case "$STOPPED" in
      *" $PID "*) SEEN="daemon $PID answered on port $PORT, and it is one this restarter stopped"; continue ;;
    esac
    if ! ps -ww -o command= -p "$PID" 2>/dev/null | grep -qF -- "$DAEMON_PATTERN"; then
      SEEN="daemon $PID answered on port $PORT, and it is not this bundle's ($(ps -ww -o command= -p "$PID" 2>/dev/null | cut -c1-160))"
      continue
    fi
    echo "restarter: this bundle's daemon $PID is healthy on port $PORT via $(basename "$PORT_FILE") ($(date))"
    printf '{\\n  "phase": "promoted",\\n  "port": %s,\\n  "daemonPid": %s,\\n  "updatedAt": "%s",\\n  "log": ${logPath},\\n  "restarterLog": ${JSON.stringify(logFile)}\\n}\\n' "$PORT" "$PID" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > ${shellWord(statusFile)}
    exit 0
  done
  sleep 1; i=$((i+1))
done
echo "restarter: TIMED OUT waiting for this bundle's new daemon: \${SEEN:-no daemon answered}"
REASON=$(printf '%s' "\${SEEN:-no daemon answered}" | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g')
printf '{\\n  "phase": "restart-failed",\\n  "reason": "%s",\\n  "updatedAt": "%s",\\n  "log": ${logPath},\\n  "restarterLog": ${JSON.stringify(logFile)}\\n}\\n' "$REASON" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > ${shellWord(statusFile)}
exit 1
`;
}
