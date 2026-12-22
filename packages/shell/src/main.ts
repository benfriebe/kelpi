/**
 * The Electron main process (M4).
 *
 * The shell is deliberately thin (ARCHITECTURE.md): it owns a window, a tray, a dock badge, a
 * global hotkey and the quit dialog. It owns **no product logic** — the UI is loaded from the
 * daemon's own HTTP server, so app code and daemon code always update together, and every
 * mutation the user makes travels over the renderer's WebSocket to the daemon.
 *
 * Order of operations on launch:
 *
 *   1. take the single-instance lock (a second launch raises the existing window);
 *   2. discover or spawn the daemon (`./daemon.ts`) — never stop one;
 *   3. open the window on `http://127.0.0.1:<port>/?token=…`, with the frame restored from
 *      disk and clamped back on-screen;
 *   4. open the main process's own status WebSocket for the tray/badge (`./status.ts`);
 *   5. register the config file's global hotkey, install the quit gate.
 *
 * Security posture (../kelpi-docs/research/stack.md §1 "BrowserWindow settings"): the daemon URL is
 * treated as remote content even though it is ours. `contextIsolation` and `sandbox` stay on,
 * `nodeIntegration` stays off, and there is **no preload script at all** — the renderer needs
 * nothing from the shell, because the main process gets its state from its own daemon socket
 * rather than from the page. Navigation is allowlisted to the daemon origin and every other
 * link is handed to the system browser.
 */

// #313: first, so nothing below reads a variable a packaged app must not take from its launcher.
import { shellEnvReport } from './shell-env-init.js';
import { shellEnvLogLines } from './shell-env.js';
import {
    BrowserWindow,
    Menu,
    app,
    autoUpdater,
    clipboard,
    dialog,
    globalShortcut,
    nativeTheme,
    powerMonitor,
    screen,
    session,
    shell
} from 'electron';
import { randomUUID } from 'node:crypto';
import { accessSync, constants as fsConstants, copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
    bundledCliLauncher,
    describeCliInstall,
    healCliSymlink,
    healLegacyCliSymlink,
    installCliSymlink,
    nodeCliFs,
    resolveCliLinkPath,
    type CliInstallResult
} from './cli-install.js';
import { harnessLoadGate, harnessQuietNotifications, harnessShowsMenus, harnessSocketPath } from './harness-protocol.js';
import { startHarness, stopHarness } from './harness.js';
// #67: the seam every notification goes through, so the harness channel can count them.
import { notificationsSupported, presentNotification } from './notify-present.js';
import {
    createOpenFileQueue,
    openFileCommand,
    runCliInstallPolicy,
    runDaemonConnectSequence,
    runLaunchSequence
} from './launch.js';
import {
    readSearchPalette,
    readWindowGround,
    transparencyNeedsRelaunch,
    windowTransparency
} from './appearance.js';
import {
    auditWindowBounds,
    auditWindowFocusable,
    auditWindowLogLine,
    auditWindowReportsActive,
    auditWindowVisibility,
    resolveWindowPolicy
} from './audit-window.js';
import { sendControlCommand } from './control.js';
import {
    DaemonUnavailableError,
    clientUrl,
    ensureDaemon,
    findDaemon,
    type DaemonLocation
} from './daemon.js';
import { createDaemonWatch, type DaemonWatch } from './daemon-watch.js';
import {
    hotkeyStatusReport,
    readGlobalHotkeySettings,
    swapGlobalHotkey,
    type HotkeyRegistrar,
    type HotkeyStatusReport,
    type HotkeySwapResult
} from './hotkey.js';
import { log, logError, startLogFile, stopLogFile, warn } from './log.js';
import {
    CHECK_FOR_UPDATES_LABEL,
    CLOSE_PANE_EXPRESSION,
    appMenuTemplate,
    applyWindowTabs,
    applyWorkspaceSelection,
    closeRouteLogLine,
    debugMenuSection,
    fileMenuTemplate,
    menuAccelerators,
    menuAcceleratorsLogLine,
    menuLogLine,
    routeCloseRequest,
    sameMenuAccelerators,
    viewMenuTemplate,
    workspaceSelectionLogLine,
    type MenuAccelerators
} from './menu.js';
import { contentContextMenuLogLine, contentContextMenuTemplate } from './context-menu.js';
import { presentContextMenu } from './menu-present.js';
import { createUnresponsiveWatchdog } from './unresponsive.js';
import { focusWindowContents, presentWindow, presentWindowLogLine } from './window-present.js';
import { OPEN_FILE_EXTENSIONS, isForwardableOpenPath, scriptedFolderAnswer } from './shell-actions.js';
import { readClipboardFiles } from './clipboard-files.js';
import { resolveDroppedFiles, serialized, type DroppedFilesResult } from './dropped-files.js';
import {
    FULLSCREEN_QUERY,
    fullScreenCommand,
    titleBarLogLine,
    titleBarStyleFor,
    trafficLightQuery,
    windowButtonsLogLine,
    windowButtonsVisible
} from './titlebar.js';
import { describeSkillRefresh, refreshBundledSkill } from './skill.js';
import { createStatusController, type StatusController } from './status.js';
import {
    isStoppedPageURL,
    stoppedPageAction,
    stoppedPageURL,
    type StoppedPageAction,
    type StoppedPageState
} from './stopped-page.js';
import {
    LAUNCH_CHECK_DELAY_MS,
    PERIODIC_TICK_MS,
    RESUME_CHECK_DELAY_MS,
    UPDATE_FEED_ENV,
    bundlePathFromExe,
    feedURL,
    fetchUpdate,
    installLocation,
    launchLogLine,
    launchVersionLogLine,
    periodicCheckDue,
    repoFromPackage,
    reportUpdateError,
    shouldCheckAtLaunch,
    shouldCheckPeriodically,
    updateSupport,
    type DirectoryAccess,
    type InstallLocation,
    type Installer,
    type UpdateHost
} from './updater.js';
import { createUpdateFlow, type UpdateFlow, type UpdateTrigger } from './update-flow.js';
import { createUpdateSurface, dialogParent, nativeUpdateDialog, updateMenuRow } from './update-surface.js';
import {
    AUDIT_REPO,
    auditUpdaterControlPath,
    createAuditInstaller,
    readAuditUpdaterControl,
    type AuditUpdaterControl
} from './update-audit.js';
import { IMAGE_OPEN_EXTENSIONS, type UpdateView } from '@kelpi/protocol';
import { installQuitGate, settingsFile, type QuitGate } from './quit.js';
import { EMPTY_COUNTS } from './agents.js';
import {
    SETTINGS_FILE,
    markQuitConfirmationMigrated,
    pendingQuitConfirmationMigration,
    readShellSettings,
    writeShellSettings
} from './settings.js';
import { createWebPaneHost, type WebPaneHost } from './webhost/index.js';
import { createCornerLayer, type CornerLayer } from './corner-layer.js';
import { createCornerOverlayView, type CornerOverlayViewHandle } from './corner-layer-view.js';
import { setWebFindPalette } from './webhost/scripts.js';
import { setWindowTabCount } from './webhost/keys.js';
import {
    MIN_WINDOW_HEIGHT,
    MIN_WINDOW_WIDTH,
    WINDOW_STATE_FILE,
    clampBoundsToDisplays,
    defaultBounds,
    readWindowState,
    windowStateFile,
    writeWindowState,
    type Rect
} from './window-state.js';

const SAVE_DEBOUNCE_MS = 400;
const RELOAD_BACKOFF_MS = 1_500;
const MAX_LOAD_RETRIES = 5;

let daemon: DaemonLocation | null = null;
let mainWindow: BrowserWindow | null = null;
let status: StatusController | null = null;
/** M6: the web-pane host — a third daemon connection that owns the browser views. */
let webHost: WebPaneHost | null = null;
/** The window's corner layer (`./corner-layer.ts`) and its view, which the web host re-raises. */
let cornerLayer: CornerLayer | null = null;
let cornerView: CornerOverlayViewHandle | null = null;
let quitGate: QuitGate | null = null;
let hotkeyAccelerator: string | null = null;
/**
 * §SET-200/§SET-201: the last registration outcome, kept so it can be (re)sent whenever the
 * status socket connects. The launch attempt happens before that socket exists, and a hotkey
 * refused at startup is precisely the case Settings has to be able to explain.
 */
let lastHotkeyReport: HotkeyStatusReport | null = null;
/**
 * APP-012 / SET-049 — was THIS window created transparent? Electron fixes `transparent` at
 * creation, so the answer is a property of the window, not of the current settings, and the two
 * can legitimately disagree until the next launch.
 */
let windowIsTransparent = false;
/** True once the user has been told that a transparency change needs a relaunch (once per run). */
let relaunchNoticeShown = false;
/**
 * §N31 — the ground currently on the window, so a re-read that resolves to the same colour does
 * not touch the compositor. `null` until `createWindow` has set one.
 */
let lastWindowGround: string | null = null;
let hotkeyHideOnRepress = true;
let saveTimer: NodeJS.Timeout | null = null;
let loadRetries = 0;
/**
 * #312: the window's current main-frame load failed. Chromium then "finishes" loading its own
 * error page for it, and counting that as a successful load is what reset `loadRetries` on every
 * attempt, so the cap never applied and a stopped daemon's URL was reloaded every 1.5 s forever.
 */
let loadFailed = false;
/** #312: noticing that the daemon has gone, and that one is back (`./daemon-watch.ts`). */
let daemonWatch: DaemonWatch | null = null;
/** A Start Daemon (page or tray) is in flight; a second click waits for it. */
let startingDaemon = false;
/**
 * Windows that have been on screen. A load finishing raises a window only the first time: a
 * reload onto a daemon that came back (#312) must not pop up a window the user hid.
 */
const shownWindows = new WeakSet<BrowserWindow>();
/** The launch check has been decided for this process (it runs at most once). */
let launchUpdateDecided = false;
/** When an update check last started (any trigger), by the wall clock; null before the first. */
let lastUpdateCheckAt: number | null = null;
/**
 * Files handed to us by Finder before the daemon was ready live in `openFiles` (declared with
 * the rest of the Finder route below, because it needs `showWindow`).
 */

/**
 * This shell window's identity, minted once per process.
 *
 * It is the thread that ties three parties together without a preload bridge: the web-pane host
 * declares it to the daemon, the UI is loaded with `?shellWindow=<id>` and repeats it on every
 * geometry report, and a reveal request names it so only this window's UI jumps. A browser (or
 * another machine's shell) carries a different id — or none — and is therefore never mistaken
 * for the page that shares this process's window.
 */
const shellWindowID = randomUUID();

app.setName('Kelpi');

/**
 * One-shot migration of the shell's per-user files from the pre-rename userData directory.
 *
 * `setName('Kelpi')` moves `app.getPath('userData')` from `…/Application Support/Nex` to
 * `…/Application Support/Kelpi`, which would silently reset window bounds and every shell
 * setting (including the CLI-install "already prompted" flag, whose reset would re-prompt).
 * Copy-only, per file, and only when the Kelpi-side file does not exist yet: the old `Nex`
 * directory is shared with the Swift app (`nex.db` lives there) and is never touched beyond
 * reading these two files.
 */
function migrateLegacyUserData(): void {
    try {
        const userData = app.getPath('userData');
        const legacyDir = join(dirname(userData), 'Nex');
        for (const name of [SETTINGS_FILE, WINDOW_STATE_FILE]) {
            const target = join(userData, name);
            const source = join(legacyDir, name);
            if (existsSync(target) || !existsSync(source)) continue;
            mkdirSync(userData, { recursive: true });
            copyFileSync(source, target);
            log(`userdata-migrate: copied ${name} from ${legacyDir}`);
        }
    } catch (error) {
        warn(`userdata-migrate: ${error instanceof Error ? error.message : String(error)}`);
    }
}
migrateLegacyUserData();

// ── window ──────────────────────────────────────────────────────────────────────────

function stateFile(): string {
    return windowStateFile(app.getPath('userData'));
}

function restoreBounds(): { bounds: Rect; fullScreen: boolean; visibleOnAllWorkspaces: boolean } {
    const stored = readWindowState(stateFile());
    const displays = screen.getAllDisplays();
    const primary = screen.getPrimaryDisplay();
    const bounds =
        stored.bounds === null
            ? defaultBounds(primary)
            : clampBoundsToDisplays(stored.bounds, displays, primary);
    return {
        bounds,
        fullScreen: stored.fullScreen,
        visibleOnAllWorkspaces: stored.visibleOnAllWorkspaces
    };
}

/**
 * §APP-060: apply (and optionally persist) "show this window on every desktop".
 *
 * Electron's `setVisibleOnAllWorkspaces` is the `.canJoinAllSpaces` collection behaviour the
 * Swift app set from the Dock's `com.apple.spaces` binding. That plist is private and
 * unreadable from here, so the toggle is ours and the answer lives in `window-state.json` —
 * see `ShellWindowState.visibleOnAllWorkspaces` for the divergence note.
 */
function applyVisibleOnAllWorkspaces(value: boolean, persist: boolean): void {
    const window = mainWindow;
    if (window !== null && !window.isDestroyed()) {
        try {
            window.setVisibleOnAllWorkspaces(value, { visibleOnFullScreen: value });
        } catch (error) {
            warn(`assign-to-all-desktops failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    if (!persist) return;
    const stored = readWindowState(stateFile());
    writeWindowState(stateFile(), { ...stored, visibleOnAllWorkspaces: value });
    log(`window: assign to all desktops ${value ? 'on' : 'off'}`);
}

function isVisibleOnAllWorkspaces(): boolean {
    return readWindowState(stateFile()).visibleOnAllWorkspaces;
}

/**
 * The origin the window WOULD have had if a test lane had not moved it (`./audit-window.ts`).
 *
 * Null for every launch that is not an audit or a harness-lane run with a non-default placement.
 * When it is set, frame saves keep this origin instead of the parked one, so `window-state.json`
 * (which the `reattach-after-relaunch` step relaunches the shell against) holds the same
 * rectangle an onscreen run would have stored. Without it the stored frame is off the work area,
 * the restore clamp recentres it, and a step that is supposed to be about reattachment quietly
 * becomes a step about the clamp.
 */
let parkedRestoreOrigin: { x: number; y: number } | null = null;

/**
 * The test lane this process runs under, if any (`./audit-window.ts`), read once so the window's
 * `focusable` and the activation report it sends can never disagree. `SHIPPED_WINDOW_POLICY` for
 * every user launch.
 */
const windowPolicy = resolveWindowPolicy(process.env);

/** `getNormalBounds()`, with the lane's parked origin swapped back out. */
function persistableBounds(window: BrowserWindow): Rect {
    const normal = window.getNormalBounds();
    if (parkedRestoreOrigin === null) return normal;
    return { ...normal, x: parkedRestoreOrigin.x, y: parkedRestoreOrigin.y };
}

function scheduleBoundsSave(window: BrowserWindow): void {
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        saveTimer = null;
        // shell-ui.md §1: never store a fullscreen (or transitioning) frame — the stored one
        // must always be the windowed frame, or restore comes back with a screen-sized window.
        if (window.isDestroyed() || window.isFullScreen() || window.isMinimized()) return;
        // Spread the stored state: the frame is not the only thing in this file any more
        // (§APP-060's all-desktops flag lives here too, and a debounced frame save must not
        // silently reset it).
        writeWindowState(stateFile(), {
            ...readWindowState(stateFile()),
            bounds: persistableBounds(window),
            fullScreen: false
        });
    }, SAVE_DEBOUNCE_MS);
    saveTimer.unref?.();
}

function saveFullScreenFlag(window: BrowserWindow, fullScreen: boolean): void {
    const stored = readWindowState(stateFile());
    writeWindowState(stateFile(), {
        ...stored,
        bounds: fullScreen ? stored.bounds : persistableBounds(window),
        fullScreen
    });
}

function isDaemonOrigin(target: string): boolean {
    if (daemon === null) return false;
    try {
        return new URL(target).origin === new URL(daemon.url).origin;
    } catch {
        return false;
    }
}

function openExternally(target: string): void {
    try {
        const parsed = new URL(target);
        // Only ever hand the OS an http(s) URL: `file:`, `javascript:` and custom schemes
        // are how "open externally" turns into arbitrary local execution.
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
        void shell.openExternal(parsed.toString());
    } catch {
        // Not a URL at all: nothing to open.
    }
}

/**
 * The root arrangement's half of the title bar: hide the traffic lights while the page's toolbar
 * is hidden, and show them again when it is not.
 *
 * The page reports `window-chrome` through the daemon (there is no preload); `titlebar.ts` owns
 * the rule, including that an ordinary frame has nothing to hide. Deduped against the last state
 * APPLIED, so a page re-reporting on every reconnect costs nothing and logs nothing.
 */
let windowButtonsShown = true;
function applyWindowButtons(window: BrowserWindow, titleBarHidden: boolean, reason: 'report' | 'navigation' | 'disconnected'): void {
    if (window.isDestroyed()) return;
    const visible = windowButtonsVisible(TITLE_BAR, titleBarHidden);
    if (visible === windowButtonsShown) return;
    windowButtonsShown = visible;
    window.setWindowButtonVisibility(visible);
    log(windowButtonsLogLine(visible, reason));
}

function applySecurityPolicy(window: BrowserWindow): void {
    const contents = window.webContents;

    contents.on('will-navigate', (event, target) => {
        // #312: the daemon-stopped page's buttons are links to a host that cannot resolve. They
        // are acted on only from that page, and never navigate anywhere.
        const action = stoppedPageAction(target);
        if (action !== null) {
            event.preventDefault();
            if (isStoppedPageURL(contents.getURL())) runStoppedPageAction(action);
            return;
        }
        if (isDaemonOrigin(target)) return;
        event.preventDefault();
        openExternally(target);
    });

    contents.setWindowOpenHandler(({ url }) => {
        // The UI never needs a second Chromium window; anything it tries to open is a link.
        openExternally(url);
        return { action: 'deny' };
    });

    // Defense in depth: the daemon never serves a <webview>, so an attempt to attach one
    // means the page is not the page we think it is.
    contents.on('will-attach-webview', (event) => {
        event.preventDefault();
    });

    /*
     * The root arrangement: a page that navigates or reloads has not said its toolbar is hidden,
     * so the traffic lights come back until it says so again. It re-reports as soon as it has
     * read its arrangement, which is what keeps a crashed, wedged or older page from ever
     * leaving the window without its buttons.
     *
     * `did-navigate`, the COMMITTED main-frame navigation, not `did-start-navigation`: the start
     * fires before `will-navigate` above cancels a link click and opens it externally, and a page
     * that never left would not re-report. In-page navigations (the token strip's `replaceState`)
     * and sub-frames (every plugin view is an iframe) do not emit it at all.
     */
    contents.on('did-navigate', () => {
        applyWindowButtons(window, false, 'navigation');
        // The corner layer's page is gone too; the next `did-finish-load` starts it for the new one.
        cornerLayer?.pageGone('navigation');
    });

    contents.on('render-process-gone', (_event, details) => {
        logError(`renderer gone (${details.reason}); reloading`);
        cornerLayer?.pageGone('renderer gone');
        if (!window.isDestroyed()) window.reload();
    });

    /*
     * Issue #79: the renderer that is alive and simply not answering.
     *
     * `render-process-gone` above is a death; this is a wedge, and until now the shell had
     * nothing to say about one. `./unresponsive.ts` owns the rule (a single hang is ordinary
     * heavy work, two inside a minute is not) and this is only its wiring: on the second strike
     * every native web-pane view goes back to the off-screen holder, so its rect stops
     * swallowing the clicks a person is trying to land on the chrome underneath.
     *
     * #96: `recoverViews`, not `releaseViews`. The forgetting release left every web pane blank
     * until a workspace switch, because the placement went with the view and the client's
     * reporter had nothing to say about a hole that never moved. `recoverViews` keeps each
     * placement and asks the clients to re-state, so the panes they still draw come back on
     * their own and the ones nobody draws stay in the holder (`webhost/index.ts` ▸ #96).
     */
    const watchdog = createUnresponsiveWatchdog({
        now: () => Date.now(),
        log: (message) => warn(message),
        park: (reason) => webHost?.recoverViews(reason) ?? 0,
        restate: (reason) => webHost?.requestPlacementRestate(reason)
    });
    contents.on('unresponsive', () => watchdog.unresponsive());
    contents.on('responsive', () => watchdog.responsive());
}

function applyPermissionPolicy(): void {
    // stack.md §1: clipboard + notifications for the daemon origin only, everything else
    // denied. The UI has no camera/mic/geolocation features, so a request for one is a signal.
    const allowed = new Set(['clipboard-read', 'clipboard-sanitized-write', 'notifications']);
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
        const origin = contents.getURL();
        callback(allowed.has(permission) && isDaemonOrigin(origin));
    });
    session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) =>
        allowed.has(permission) && isDaemonOrigin(origin)
    );
}

/**
 * APP-046 — the frame decision, taken once for this process.
 *
 * `titleBarStyle` is fixed at window construction (like `transparent`), so it cannot be a runtime
 * setting; and `loadDaemonUrl` needs the same decision to tell the page what to reserve. One
 * module-level constant rather than two calls that could disagree.
 */
const TITLE_BAR = titleBarStyleFor(process.platform);
const initialClientLoad = harnessLoadGate(process.env);

/** The daemon's token, wherever it appears in a URL or an error message, kept out of the log. */
function redactToken(text: string): string {
    return text.replace(/([?&]token=)[^&\s'"]+/g, '$1<token>');
}

function loadDaemonUrl(window: BrowserWindow): void {
    if (daemon === null) return;
    // #312: a window opened or reloaded while the daemon is stopped shows the page that says so,
    // not a load that cannot succeed.
    const watchState = daemonWatch?.state;
    if (watchState === 'stopped' || watchState === 'starting') {
        showStoppedPage(window, watchState === 'stopped' ? { kind: 'stopped', runDir: daemon.paths.dir } : { kind: 'starting' });
        return;
    }
    if (initialClientLoad.defer(() => {
        if (!window.isDestroyed()) loadDaemonUrl(window);
    })) {
        // A never-navigated BrowserWindow advertises a CDP target but has no renderer to
        // acknowledge Runtime.enable. Start an inert document while the actual client stays
        // behind the gate; the driver waits for this URL before arming its watcher.
        void window.loadURL('about:blank').catch((error: unknown) => {
            logError('initial harness blank load failed', error);
        });
        return;
    }
    // `shellWindow` marks the page as "the UI inside this shell window" — it is what makes the
    // client's web-pane geometry reports actionable and scopes reveal requests to this window.
    // The client keeps it (only `daemon`/`token` are stripped from the visible URL).
    const target =
        `${clientUrl(daemon)}&shellWindow=${encodeURIComponent(shellWindowID)}` +
        // APP-012: the page cannot know whether the frame around it is transparent, and it must
        // not paint an rgba window fill in an ordinary browser tab (there it would composite
        // over white). The window that DOES know says so.
        (windowIsTransparent ? '&windowTransparent=1' : '') +
        // APP-046: the same shape of answer for the traffic lights. With `hiddenInset` the page
        // is drawn UNDER them, so it is told how much leading room to keep clear; a browser tab
        // (and a Linux window) gets no parameter and reserves nothing.
        trafficLightQuery(TITLE_BAR) +
        // shell-ui.md §3.3: a window loaded fullscreen has no traffic lights to keep clear.
        (TITLE_BAR.gutter > 0 && window.isFullScreen() ? FULLSCREEN_QUERY : '');
    // The token rides in the query string (the client reads it, remembers it, and strips it
    // from the address bar). It must never reach a log file, so redact it here — which also
    // makes the log line proof that a token WAS attached.
    log(`loading ${target.replace(daemon.token, '<token>')}`);
    loadFailed = false;
    void window.loadURL(target).catch((error: unknown) => {
        // Electron's message quotes the URL it was loading, token included.
        logError(`loadURL failed for ${daemon?.url ?? '(unknown)'}: ${redactToken(error instanceof Error ? error.message : String(error))}`);
    });
}

/** #312: the daemon-stopped page (or its starting and failed versions) in the window. */
function showStoppedPage(window: BrowserWindow, state: StoppedPageState): void {
    if (window.isDestroyed()) return;
    loadFailed = false;
    log(`window: showing the daemon-${state.kind} page`);
    void window.loadURL(stoppedPageURL(state)).catch((error: unknown) => {
        logError('the daemon-stopped page did not load', error);
    });
}

/** #312: a button on the stopped page. Quit goes through the quit gate like any other quit. */
function runStoppedPageAction(action: StoppedPageAction): void {
    log(`daemon-stopped page: ${action}`);
    if (action === 'quit') app.quit();
    else void startDaemonFromShell('window');
}

/**
 * #312: Start Daemon, from the stopped page or the tray. The launch's own adopt-or-spawn, the
 * status and web-host connections re-pointed at whatever answered, and the client back in the
 * window. Before this the tray's Start Daemon re-pointed the sockets but never reloaded the window,
 * and only looked like it worked because the window was still reloading the old URL in a loop.
 */
async function startDaemonFromShell(origin: 'window' | 'tray'): Promise<void> {
    if (startingDaemon) return;
    startingDaemon = true;
    daemonWatch?.starting();
    if (mainWindow !== null && !mainWindow.isDestroyed()) showStoppedPage(mainWindow, { kind: 'starting' });
    try {
        await startDaemonAndConnect();
        daemonWatch?.healthy();
        log(`daemon started from the ${origin}`);
        loadRetries = 0;
        if (mainWindow !== null && !mainWindow.isDestroyed()) loadDaemonUrl(mainWindow);
        else showWindow();
    } catch (error) {
        const repair = error instanceof DaemonUnavailableError ? error.repair : '';
        const message = error instanceof Error ? error.message : String(error);
        logError(`daemon start failed: ${message}${repair === '' ? '' : ` - ${repair}`}`);
        daemonWatch?.startFailed();
        if (mainWindow !== null && !mainWindow.isDestroyed()) showStoppedPage(mainWindow, { kind: 'failed', message, repair });
    } finally {
        startingDaemon = false;
    }
}

/**
 * #312: a daemon answered after this shell's stopped answering: the same one back, a successor
 * on a new port after `kelpid restart`, or one started from a terminal.
 */
function adoptDaemon(location: DaemonLocation): void {
    const moved = daemon === null || daemon.url !== location.url || daemon.token !== location.token;
    daemon = location;
    // Only what is not already talking to it: a status socket that is up stays up.
    if (moved || status?.connected !== true) status?.setLocation(location);
    if (moved || webHost?.registered !== true) webHost?.setLocation(location);
    const window = mainWindow;
    if (window === null || window.isDestroyed()) return;
    // The page reconnects its own socket when the daemon comes back where it was. It has to be
    // reloaded when the daemon moved, or when the window is not showing the client at all.
    if (moved || loadFailed || isStoppedPageURL(window.webContents.getURL())) {
        loadRetries = 0;
        loadDaemonUrl(window);
    }
}

function watchDaemon(): DaemonWatch {
    daemonWatch ??= createDaemonWatch({
        find: () => findDaemon(process.env),
        adopt: adoptDaemon,
        stopped: (runDir) => {
            if (mainWindow !== null && !mainWindow.isDestroyed()) showStoppedPage(mainWindow, { kind: 'stopped', runDir });
            status?.refresh();
        },
        log,
        now: () => Date.now(),
        setTimer: (callback, ms) => {
            const timer = setTimeout(callback, ms);
            timer.unref?.();
            return timer;
        },
        clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout)
    });
    return daemonWatch;
}

function createWindow(): BrowserWindow {
    const { bounds, fullScreen, visibleOnAllWorkspaces } = restoreBounds();
    /*
     * APP-012 / SET-049 — window compositing follows the ghostty `background-opacity`.
     *
     * The Swift app set `window.isOpaque = opacity >= 1.0` whenever the slider moved. Electron
     * has no equivalent: `transparent` is fixed at construction, so the decision is taken HERE,
     * from the config file, before the window exists. Below 1 the window is created transparent
     * with a fully transparent `backgroundColor` and the PAGE paints the fill (the client
     * publishes `--kelpi-bg` at the same alpha), so the desktop shows through the window fill and
     * the terminal panes while the sidebar and header stay opaque.
     *
     * At opacity 1 the window is opaque and paints the theme's own ground behind the page (see
     * §N31 below). A transparent window has no drop shadow on macOS and cannot show one, so
     * this is opt-in by configuration rather than the default.
     *
     * §N31 — the opaque window's `backgroundColor` is the THEME's ground, not a constant.
     *
     * It was a hardcoded `#16161a`: a value in neither appearance's palette, so every pixel
     * Chromium fills with it — a resize's newly-exposed edge, a frame produced before the page
     * has painted at the new size, the instant before first paint — was the wrong colour, and
     * in a light chrome it was near-black. `readWindowGround` resolves the same
     * `windowBackground` token the page paints, and `applyWindowGround` keeps it there for the
     * life of the window (a `chrome-appearance` write, or the OS flipping schemes under
     * `system`). The transparent path is untouched: it must stay `#00000000` so the desktop
     * shows through, which is §N17's whole point.
     */
    const transparency = windowTransparency();
    windowIsTransparent = transparency.transparent;
    const ground = windowIsTransparent ? '#00000000' : readWindowGround(nativeTheme.shouldUseDarkColors === true);
    lastWindowGround = ground;
    log(
        `window: ${windowIsTransparent ? 'transparent' : 'opaque'} ` +
            `(background-opacity ${transparency.opacity.toFixed(2)}) ground ${ground}`
    );
    /*
     * The two window concessions a test lane gets. See `./audit-window.ts` for what they buy,
     * why they are safe, and which two gates open them (the audit's `KELPI_AUDIT`, and #65's
     * harness functional lane, `KELPI_HARNESS_SOCKET` + `KELPI_HARNESS_WINDOW`). With neither
     * gate open (every user launch, every packaged launch) the policy is Electron's own
     * defaults and the three expressions below are the identity.
     */
    const lane = windowPolicy;
    const placedBounds = lane.active
        ? auditWindowBounds(lane.placement, bounds, screen.getPrimaryDisplay().workArea)
        : bounds;
    /*
     * #109: a lane window never becomes the KEY window, so the machine's real keyboard never
     * reaches it. `./audit-window.ts` ▸ `auditWindowFocusable` has the rule, the measurement
     * (a CGEvent keystroke posted the way a physical one arrives landed in the hidden lane's
     * terminal pane: `echo caret-ok` came back as `echo urecaret-ok`) and what the lane does
     * for page-level focus instead. False only under a lane; every user launch is `true`.
     */
    const laneIsKeyless = !auditWindowFocusable(lane);
    const window = new BrowserWindow({
        ...placedBounds,
        // Set at construction, not after: `show()` is `makeKeyAndOrderFront:` and the window is
        // shown from `ready-to-show`, so a later `setFocusable(false)` would already have lost
        // the race that matters.
        ...(laneIsKeyless ? { focusable: false } : {}),
        minWidth: MIN_WINDOW_WIDTH,
        minHeight: MIN_WINDOW_HEIGHT,
        show: false,
        title: 'Kelpi',
        ...(windowIsTransparent ? { transparent: true } : {}),
        backgroundColor: ground,
        /*
         * #339 - the click that brings a background window forward reaches the page.
         *
         * Electron's default is false on macOS, and then Chromium's `acceptsFirstMouse:` answers NO
         * for a normal window: AppKit spends the click on activating the window and the page never
         * hears it. Clicking the right pane of a background Kelpi left the ring and the caret on
         * the left one. The page does not let this click through to what it landed on; it only
         * focuses the pane under it (`packages/client/src/app/activation-click.ts`), which is
         * Ghostty's rule for a split. A web pane's page is its own `WebContentsView` and gets the
         * click as an ordinary one, which moves the ring there through N29's `mouseDown` report.
         */
        acceptFirstMouse: true,
        /*
         * APP-046 — the hidden title bar, at last.
         *
         * The shipped app is `.hiddenTitleBar` with its 32pt strip drawn up into the traffic-light
         * row. This window was a standard frame on purpose until now ("the client's top bar does
         * not reserve the traffic lights' inset yet"), which stacked a native strip above the
         * client's own. The client reserves it now — `?trafficLightInset=` above, `TopBar`'s
         * leading gutter — so the frame goes away and the drawn strip becomes the title bar,
         * drag region and all. `./titlebar.ts` owns every number in that sentence.
         */
        ...(TITLE_BAR.titleBarStyle === undefined ? {} : { titleBarStyle: TITLE_BAR.titleBarStyle }),
        ...(TITLE_BAR.trafficLightPosition === undefined
            ? {}
            : { trafficLightPosition: { ...TITLE_BAR.trafficLightPosition } }),
        webPreferences: {
            // Electron defaults, restated because they are load-bearing (stack.md §1).
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            webviewTag: false,
            webSecurity: true,
            spellcheck: false,
            /*
             * Electron's default is `true`, and `resolveWindowPolicy` returns `true` for every
             * launch neither test lane claimed, so this key is present with its default value
             * and the window a user gets is unchanged. Under `KELPI_AUDIT=1` it goes false, which
             * is what keeps a run alive when its window stops being the one nobody is looking
             * at: Chromium drops an occluded renderer's frame clock and timers to a crawl, and
             * the audit's animation steps advance on double-rAF gates, so they do not slow down
             * — they hang until they time out.
             *
             * #65's harness lane deliberately does NOT: a scenario waits from Node over CDP, not
             * on the page's frame clock, and turning this off pins the render widget out of the
             * hidden state, so the page reports itself visible for ever and the app never looks
             * inactive, which silently disables the stop-only dock bounce the scenarios assert
             * on. `./audit-window.ts` has that measurement and the opt-out for a run that wants
             * the audit's behaviour anyway.
             */
            backgroundThrottling: lane.backgroundThrottling
        }
    });

    parkedRestoreOrigin = lane.active && lane.placement !== 'default' ? { x: bounds.x, y: bounds.y } : null;
    if (lane.active) {
        /*
         * AppKit constrains the origin of a frame it is handed, so what was ASKED for and what
         * the window got are two different rectangles; both go in the log, because "which window
         * produced these pixels" is exactly the assumption a fidelity comparison rests on.
         * Re-asserted after `show()` too: showing a window re-runs the constraint.
         */
        log(auditWindowLogLine(lane, placedBounds, window.getBounds()));
        const visibility = auditWindowVisibility(lane.placement);
        if (lane.placement !== 'default') {
            window.once('show', () => {
                try {
                    window.setBounds(placedBounds);
                    // Applied after `show()`, not before: showing a window resets neither, but a
                    // window that has never been shown has no surface to make click-through.
                    if (visibility.opacity !== null) window.setOpacity(visibility.opacity);
                    if (visibility.ignoreMouseEvents) window.setIgnoreMouseEvents(true);
                    log(auditWindowLogLine(lane, placedBounds, window.getBounds()));
                } catch (error) {
                    warn(
                        `${lane.lane} window placement failed: ${error instanceof Error ? error.message : String(error)}`
                    );
                }
            });
        }
    }

    /*
     * APP-046, reported rather than assumed.
     *
     * An application window's frame is not observable from outside the process, and the defect
     * this replaces — a native title bar stacked ABOVE the client's drawn one — shows up as
     * exactly one number: the height the frame keeps for itself. With a hidden title bar it is 0.
     * `scripts/smoke.mjs` and `docs/audit`'s `mac-chrome` read this line.
     */
    try {
        const frame = window.getBounds();
        const content = window.getContentBounds();
        log(
            titleBarLogLine({
                decision: TITLE_BAR,
                frameHeight: frame.height,
                contentHeight: content.height
            })
        );
    } catch (error) {
        warn(`titlebar report failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    if (fullScreen) window.setFullScreen(true);
    // §APP-060: reapply the stored "all desktops" assignment. `mainWindow` is not assigned until
    // `createWindow` returns, so this one call targets the new window directly rather than going
    // through `applyVisibleOnAllWorkspaces`; the persist half has nothing to do (this IS the
    // stored value).
    if (visibleOnAllWorkspaces) {
        try {
            window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
            log('window: restored assign-to-all-desktops');
        } catch (error) {
            warn(`assign-to-all-desktops failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    applySecurityPolicy(window);

    /*
     * Show the window without asking AppKit to make it key, for a lane that must never be key.
     * `showInactive()` is `orderFrontRegardless`; `show()` is `makeKeyAndOrderFront:` plus an app
     * activation, which is what took the machine's keyboard in the measurement above. Outside a
     * lane this is `window.show()` and nothing about a user's launch changes.
     */
    const showWindow = (): void => {
        shownWindows.add(window);
        if (laneIsKeyless) window.showInactive();
        else window.show();
    };

    window.once('ready-to-show', () => {
        showWindow();
        // N15: a window built by `presentWindow` was focused before it had anything to focus —
        // the widget only exists once the page is ready to be shown. Re-asserting it here is
        // what makes a REOPENED window typable without a click; a window that is not the active
        // one is unaffected, because focusing web contents is scoped to its own window.
        focusWindowContents(window);
    });
    window.on('resize', () => scheduleBoundsSave(window));
    window.on('move', () => scheduleBoundsSave(window));
    window.on('enter-full-screen', () => {
        saveFullScreenFlag(window, true);
        // shell-ui.md §3.3: the page drops the traffic lights' gutter while there are none.
        status?.sendMenuRequest(fullScreenCommand(true));
    });
    window.on('leave-full-screen', () => {
        saveFullScreenFlag(window, false);
        status?.sendMenuRequest(fullScreenCommand(false));
    });
    window.on('focus', () => {
        /*
         * #75: the fast path back from a hide.
         *
         * macOS emits no `show` for `app.show()` and none at all for `BrowserWindow.show()`
         * (measured; `webhost/index.ts` has the table), so the host's own reconciler is what
         * notices the window is usable again, and it has backed off to a two-second tick by
         * then. Coming back to a hidden app DOES focus its window, and a restore is free when
         * there is nothing parked, so this turns the common gesture into one frame instead of
         * up to two seconds.
         */
        webHost?.restoreViews('window-focused');
        // agent-lifecycle.md §8.4: activating the app clears the badge immediately.
        status?.acknowledgeActivation();
        // §AGNT-056: …and the pane grid re-schedules its 600 ms status clear, which is the
        // Swift's `didBecomeActive` half. The grid lives in the renderer, so the fact has to
        // travel — shell → daemon → this window's client — rather than being read off a
        // notification in the same process.
        status?.reportActivation(true);
    });
    window.on('blur', () => {
        // The other half, and the reason the timer is a GATE rather than a bare re-arm: a
        // `stop` that lands while nobody is looking must not clear its own "awaiting input"
        // badge 600 ms later. Suspended here, re-armed on the next focus.
        status?.reportActivation(false);
    });
    window.on('closed', () => {
        mainWindow = null;
        cornerLayer?.dispose();
        cornerLayer = null;
        cornerView = null;
        // Embedded web-pane views outlive the window: back to the host's off-screen holder, or
        // the next placement would address a destroyed window (and `capture` would break for a
        // pane whose view is parented to nothing).
        webHost?.releaseViews('window-closed');
    });
    /*
     * Hiding and minimising, and the two events that undo them (issue #75).
     *
     * Resizing/moving the window changes the content area under every embedded view; the client
     * re-measures and reports, so nothing is recomputed here, but a window that leaves the
     * screen entirely must not keep views parented to it.
     *
     * These four lines are a matched set, and for a long time only the first two existed. A
     * ⌘H, an ⌥⌘H from another app, a ⌘M or the global hotkey's second press parked every web
     * pane's view in the off-screen holder, `releaseViews` DELETED the placement, and nothing
     * ever put it back: the client's geometry reporter dedupes an identical re-render, so it
     * had nothing to say, and no other event follows an unhide. Every web pane came back an
     * empty hole with its chrome still drawn round it, recoverable only by switching workspace
     * away and back, resizing the window, or restarting the app. `parkViews` keeps the
     * placement, `restoreViews` re-applies it against the window's live metrics.
     */
    window.on('hide', () => webHost?.parkViews('window-hidden'));
    window.on('minimize', () => webHost?.parkViews('window-minimized'));
    window.on('show', () => webHost?.restoreViews('window-shown'));
    window.on('restore', () => webHost?.restoreViews('window-restored'));

    /*
     * H10 — a right-click inside a content pane's document frame.
     *
     * A markdown preview and a diff are `WKWebView`s in the shipped app, so they get WebKit's own
     * menu (Copy, Look Up, Speech, Services) for nothing; an Electron renderer has no default
     * menu at all, so a diff pane's right-click did nothing whatsoever. `./context-menu.ts`
     * builds WebKit's set from the same `params`, and returns [] for anything that is not a
     * subframe — the chrome's own DOM menus all `preventDefault()`, which suppresses this event
     * entirely, so no surface that already has a menu can grow a second one.
     */
    window.webContents.on('context-menu', (_event, params) => {
        const template = contentContextMenuTemplate(params, {
            platform: process.platform,
            isPackaged: app.isPackaged,
            lookUp: () => window.webContents.showDefinitionForSelection(),
            inspect: (x, y) => window.webContents.inspectElement(x, y)
        });
        if (template.length === 0) return;
        log(contentContextMenuLogLine(template.length, params.selectionText.trim() !== ''));
        presentContextMenu(Menu.buildFromTemplate(template), { window });
    });

    /**
     * The renderer's `console.error`s, in the shell log.
     *
     * A pane that dies leaves its cause in the renderer console and nowhere else: the
     * "terminal renderer failed to start" placeholder is all a person sees, DevTools is closed,
     * and by the time it is reported the window has been reloaded and the console with it.
     * That was the whole cost of the first heap-churn trap (`RuntimeError: memory access out
     * of bounds` on a long session's remount) — days of "retry doesn't help, restart does"
     * with nothing to chase. Errors only: the renderer is chatty at info and the shell log is
     * a place to find a cause, not a mirror of the console.
     */
    window.webContents.on('console-message', (details) => {
        // #264: plus the one warning that exists to be found here, a paste that typed nothing
        // (`client/src/app/clipboard.ts` ▸ `warnPasteTypedNothing`). Rare by construction.
        const pasteWarning = details.level === 'warning' && details.message.startsWith('[paste] ');
        if (details.level !== 'error' && !pasteWarning) return;
        const source = details.sourceId === '' ? '' : ` (${details.sourceId}:${String(details.lineNumber)})`;
        const line = `renderer console: ${details.message.split('\n', 1)[0] ?? ''}${source}`;
        if (pasteWarning) warn(line);
        else logError(line);
    });
    /*
     * The corner layer: the page's toast stack, drawn by this shell in a see-through view ABOVE
     * the web pages, so a toast never takes a live page off screen (`./corner-layer.ts`).
     */
    const overlay = createCornerOverlayView({
        window: () => (window.isDestroyed() ? null : window),
        keyboardOwner: () => webHost?.keyboardOwner() ?? { kind: 'client' },
        restoreKeyboard: (owner) => {
            if (webHost !== null) webHost.restoreKeyboard(owner);
            else if (!window.isDestroyed() && window.isFocused()) window.webContents.focus();
        },
        onGone: (reason) => cornerLayer?.overlayGone(reason)
    });
    cornerView = overlay;
    cornerLayer?.dispose();
    cornerLayer = createCornerLayer({
        runInPage: (script) =>
            window.isDestroyed() || window.webContents.isDestroyed()
                ? Promise.reject(new Error('the window is gone'))
                : window.webContents.executeJavaScript(script, false),
        overlay,
        metrics: () => {
            if (window.isDestroyed()) return null;
            const content = window.getContentBounds();
            const scaleFactor = screen.getDisplayMatching(window.getBounds()).scaleFactor;
            return { contentWidth: content.width, contentHeight: content.height, scaleFactor };
        },
        log: (line) => log(line),
        warn: (line) => warn(line)
    });

    window.webContents.on('did-finish-load', () => {
        const url = window.webContents.getURL();
        if (isStoppedPageURL(url)) {
            log('did-finish-load (the daemon-stopped page)');
            return;
        }
        // #312: Chromium's own error page for a load that just failed. Not a recovery, and not a
        // reason to raise the window either (a hidden app must not pop up once per retry).
        if (loadFailed) return;
        loadRetries = 0;
        log(`did-finish-load ${redactToken(url)}`);
        cornerLayer?.pageLoaded(url);
        daemonWatch?.healthy();
        if (!window.isVisible() && !shownWindows.has(window)) showWindow();
    });
    window.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
        if (!isMainFrame || code === -3 /* ERR_ABORTED: a navigation we replaced */) return;
        loadFailed = true;
        logError(`did-fail-load ${redactToken(url)} (${String(code)} ${description})`);
        // #312: from the first failure, ask the run dir whether there is a daemon at all. The
        // retries below cover a blip; the watch covers a daemon that moved or stopped.
        watchDaemon().suspect('the window could not load the daemon');
        if (loadRetries >= MAX_LOAD_RETRIES) {
            log(`window: stopped reloading after ${String(MAX_LOAD_RETRIES)} failed loads`);
            return;
        }
        loadRetries += 1;
        setTimeout(() => {
            // A retry that comes due after the window moved on (the stopped page, or a reload onto a
            // daemon the watch found) has nothing left to retry.
            if (window.isDestroyed() || !loadFailed) return;
            loadDaemonUrl(window);
        }, RELOAD_BACKOFF_MS).unref?.();
    });

    loadDaemonUrl(window);
    return window;
}

/**
 * §8.5 / N15 — raise the window, whatever asked (a tray click, a reveal, a Dock activation, a
 * second launch).
 *
 * One path for every case, including the one that has to BUILD the window: a reopened window
 * that was only `show()`n came up unable to take a keystroke (N15), because `focus()` and the
 * page's own `webContents.focus()` lived in the other branch. `./window-present.ts` owns the
 * order; this is just the Electron end of it.
 */
function showWindow(): void {
    const result = presentWindow<BrowserWindow>({
        current: mainWindow,
        create: () => createWindow(),
        platform: process.platform,
        appFocus: () => app.focus({ steal: true })
    });
    mainWindow = result.window;
    shownWindows.add(result.window);
    log(presentWindowLogLine(result));
}

// ── global hotkey (config-keybindings.md §8) ────────────────────────────────────────

const registrar: HotkeyRegistrar = {
    register: (accelerator, handler) => globalShortcut.register(accelerator, handler),
    unregister: (accelerator) => globalShortcut.unregister(accelerator),
    isRegistered: (accelerator) => globalShortcut.isRegistered(accelerator)
};

/** §8.2 `toggleAppFrontmost`. */
function toggleFrontmost(): void {
    const frontmost = BrowserWindow.getAllWindows().some((window) => window.isFocused());
    if (hotkeyHideOnRepress && frontmost) {
        if (process.platform === 'darwin') app.hide();
        else mainWindow?.hide();
        return;
    }
    showWindow();
}

/**
 * Register (or re-register) the global hotkey and REPORT what happened (§SET-200/§SET-201).
 *
 * The report is the half that used to be missing. `swapGlobalHotkey` already gets the Swift
 * staged-swap right — a rejected chord leaves the working one registered and returns the reason
 * — but the reason went to `logError` and stopped there, so Settings ▸ Keybindings showed a
 * hotkey that quietly did nothing. It now travels shell → daemon → every window, where
 * `GlobalHotkeySection` renders it in the same orange warning the Swift view uses.
 *
 * Three outcomes are reported, and all three matter:
 *   - **unspellable trigger** — a keyCode Electron has no accelerator for. Swift's Carbon path
 *     cannot produce this, so the wording is the port's own; without it the row shows a chord
 *     nothing ever tried to register.
 *   - **rejected** — the OS refused (usually another app owns the combo). §8.4: the configured
 *     value is KEPT so the user can see and edit it, which is exactly why the warning is needed.
 *   - **accepted / none configured** — `ok: true`, which CLEARS a standing warning.
 */
function registerGlobalHotkey(source: 'launch' | 'settings'): void {
    const settings = readGlobalHotkeySettings();
    hotkeyHideOnRepress = settings.hideOnRepress;
    /*
     * Remembered as well as sent: the launch registration happens before the status socket is
     * up, and `daemonSettingsReady` (which fires on every connect and reconnect) replays it.
     * Without that, the one report a user most needs — "the hotkey in your config file was
     * refused at startup" — would be the one that never arrives.
     */
    const report = (result: HotkeySwapResult | null): void => {
        lastHotkeyReport = hotkeyStatusReport(settings, result, source);
        status?.reportHotkeyStatus(lastHotkeyReport);
    };
    if (settings.trigger !== null && settings.accelerator === null) {
        warn(`global-hotkey "${settings.configString ?? '?'}" has no Electron accelerator; ignored`);
        report(null);
        return;
    }
    const result = swapGlobalHotkey(registrar, hotkeyAccelerator, settings.accelerator, toggleFrontmost);
    hotkeyAccelerator = result.accelerator;
    report(result);
    if (settings.accelerator === null) {
        log('global-hotkey: none configured');
        return;
    }
    if (result.ok) {
        log(`global-hotkey registered ${settings.accelerator} (${settings.configString ?? ''})`);
        return;
    }
    // §8.4 launch-path failure: keep the configured value and surface the error rather than
    // silently dropping the user's hotkey.
    logError(`global-hotkey ${settings.accelerator} could not be registered: ${result.error ?? 'rejected'}`);
}

// ── appearance (APP-012 / SET-049, SET-219) ─────────────────────────────────────────

/**
 * Re-read the two appearance facts this process owns after a config write.
 *
 * The find palette applies to every context created from now on, which is the same granularity
 * every injected script has. Transparency cannot be re-applied at all — Electron fixes it at
 * window creation — so a change that CROSSES the 1.0 boundary is reported instead of pretended:
 * one notification, once per run, saying it takes effect on the next launch. Recreating the
 * window under the user would tear down every embedded web view and the renderer's whole state
 * for a preference change, which is a worse trade than a sentence.
 */
/**
 * §N31 — put the theme's ground on the live window.
 *
 * `setBackgroundColor` is one of the few window properties Electron *will* change after
 * construction, so unlike `transparent` this needs no relaunch notice: a `chrome-appearance`
 * write (or the OS flipping schemes while the preference is `system`) moves it immediately, and
 * the next unpainted pixel is already the new theme's. Called on the same two signals the tray's
 * own palette follows, and a no-op on the transparent path, whose `#00000000` is load-bearing.
 */
function applyWindowGround(reason: string): void {
    if (windowIsTransparent || mainWindow === null) return;
    const ground = readWindowGround(nativeTheme.shouldUseDarkColors === true);
    if (ground === lastWindowGround) return;
    lastWindowGround = ground;
    try {
        mainWindow.setBackgroundColor(ground);
        log(`window ground ${ground} (${reason})`);
    } catch (error) {
        warn(`window ground update failed: ${error instanceof Error ? error.message : String(error)}`);
    }
}

function applyAppearanceSettings(): void {
    setWebFindPalette(readSearchPalette());
    applyWindowGround('settings');
    const { opacity } = windowTransparency();
    if (!transparencyNeedsRelaunch(windowIsTransparent, opacity)) return;
    const wanted = opacity < 1 ? 'transparent' : 'opaque';
    log(`window transparency change to ${wanted} needs a relaunch (background-opacity ${opacity.toFixed(2)})`);
    if (relaunchNoticeShown || !notificationsSupported()) return;
    relaunchNoticeShown = true;
    // #67: through the seam, like every other notification the shell posts. No handlers and no
    // pane: it is a sentence, not a route back into the app.
    presentNotification({
        title: 'Window transparency changes on next launch',
        body:
            `background-opacity is now ${opacity.toFixed(2)}. Panes already follow it; ` +
            'the window itself becomes ' +
            wanted +
            ' the next time Kelpi starts.'
    }).show();
}

// ── Finder "Open With" ──────────────────────────────────────────────────────────────

/**
 * The two-stage cold-launch queue (CONT-125/127, APP-101). The sequencing — park while there is
 * no connection, replay in arrival order, snapshot-and-clear, raise the window only where a file
 * actually goes out — lives in `./launch.ts` so it can be tested without Electron; what is here
 * is the three effects it drives.
 */
const openFiles = createOpenFileQueue({
    ready: () => daemon !== null,
    send: ({ path: filePath, paneID }) => {
        if (daemon === null) return;
        // `openFileCommand` carries the pane that asked (⌘O) and `focus: true` (#295).
        void sendControlCommand(daemon.paths.socket, openFileCommand({ path: filePath, paneID })).then((result) => {
            if (!result.ok) warn(`open ${filePath} failed: ${result.error ?? 'no reply'}`);
        });
    },
    activate: () => {
        showWindow();
        // CONT-125 is "an open while minimised/hidden becomes visible", and a window raise is
        // not observable from outside this process — so it is logged rather than inferred, the
        // same way the tray item and the application menu are, and `scripts/smoke.mjs` asserts
        // the line after handing the app a file.
        log('open: raised the window for the file just forwarded');
    }
});

function forwardOpen(filePath: string, paneID: string | null = null): void {
    openFiles.forward(filePath, paneID);
}

/**
 * CONT-120: File ▸ Open…'s native open panel.
 *
 * Started as the Swift panel (`AppReducer+SearchNotify.swift:83-99`: `md` only, single
 * selection, files only). #324 widens it to the document types Kelpi opens natively, Markdown
 * and CSV (docs/csv-pane.md §2), and the image pane adds images (docs/content-panes.md §12),
 * with a filter for each beside the combined one. The
 * chosen path goes back out as an ordinary `open` control command, so the daemon sees one
 * file-open route no matter who raised it, and picks the pane type by extension.
 */
function promptOpenFile(paneID: string | null): void {
    // Audit seam. A native `NSOpenPanel` is an OS window: CDP cannot click it and a screenshot
    // cannot see it, so `scripts/ui-audit` scripts the ANSWER and lets the rest of the round
    // trip (client → daemon → shell → `open` → a markdown or csv pane) run for real. The file is
    // consumed on read, so a second ⌘O in the same run shows the real panel unless the harness
    // wrote a new answer. Off unless the env var names a path, which no shipped launch does.
    const scripted = process.env['KELPI_AUDIT_OPEN_FILE'];
    if (scripted !== undefined && scripted !== '') {
        let answer = '';
        try {
            answer = readFileSync(scripted, 'utf8').trim();
            unlinkSync(scripted);
        } catch {
            answer = '';
        }
        log(`open-file dialog: scripted answer ${answer === '' ? '(cancelled)' : answer}`);
        if (answer !== '') forwardOpen(answer, paneID);
        return;
    }
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const options: Electron.OpenDialogOptions = {
        title: 'Open File',
        message: 'Choose a Markdown, CSV or image file to open',
        properties: ['openFile'],
        filters: [
            { name: 'Markdown, CSV and Images', extensions: [...OPEN_FILE_EXTENSIONS] },
            { name: 'Markdown', extensions: ['md', 'markdown'] },
            { name: 'CSV', extensions: ['csv', 'tsv'] },
            { name: 'Images', extensions: [...IMAGE_OPEN_EXTENSIONS] }
        ]
    };
    const shown = parent === undefined ? dialog.showOpenDialog(options) : dialog.showOpenDialog(parent, options);
    void shown
        .then((answer) => {
            const chosen = answer.canceled ? undefined : answer.filePaths[0];
            if (chosen === undefined || chosen === '') {
                log('open-file dialog: cancelled');
                return;
            }
            log(`open-file dialog: ${chosen}`);
            forwardOpen(chosen, paneID);
        })
        .catch((error: unknown) => {
            logError('open-file dialog failed', error);
        });
}

/**
 * #283: the native folder panel behind Settings ▸ Repositories' Scan Directory / Add Repo and the
 * inspector's Add Repository ▸ Choose…, which the shipped app raised with an `NSOpenPanel`.
 *
 * Resolves with the chosen directory, or null for a cancel. Unlike `promptOpenFile` nothing is
 * forwarded from here: `status.ts` sends the answer back through the daemon to the page that
 * asked, because a directory is an input to that page rather than something the daemon opens.
 */
function promptChooseFolder(): Promise<string | null> {
    // Audit seam, the `KELPI_AUDIT_OPEN_FILE` pattern exactly: an `NSOpenPanel` is an OS window
    // CDP cannot click and a screenshot cannot see, so `scripts/ui-audit` and the scenario lane
    // write the ANSWER to the named file and the rest of the round trip (client → daemon → shell →
    // daemon → client) runs for real. The file is consumed on read, and an empty or missing one
    // is a cancel, so a harness run never raises a real panel it has no way to dismiss. Off
    // unless the env var names a path, which no shipped launch does.
    const scripted = process.env['KELPI_AUDIT_CHOOSE_FOLDER'];
    if (scripted !== undefined && scripted !== '') {
        let contents: string | null = null;
        try {
            contents = readFileSync(scripted, 'utf8');
            unlinkSync(scripted);
        } catch {
            contents = null;
        }
        const answer = scriptedFolderAnswer(contents);
        log(`choose-folder dialog: scripted answer ${answer ?? '(cancelled)'}`);
        return Promise.resolve(answer);
    }
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const options: Electron.OpenDialogOptions = {
        title: 'Choose Folder',
        message: 'Choose a repository, or a folder to scan for repositories',
        buttonLabel: 'Choose',
        // `createDirectory` is macOS's "New Folder" button: harmless here, since what the page
        // does next (register or scan) works on an empty directory too.
        properties: ['openDirectory', 'createDirectory']
    };
    const shown = parent === undefined ? dialog.showOpenDialog(options) : dialog.showOpenDialog(parent, options);
    return shown.then((answer) => {
        const chosen = answer.canceled ? undefined : answer.filePaths[0];
        if (chosen === undefined || chosen === '') {
            log('choose-folder dialog: cancelled');
            return null;
        }
        log(`choose-folder dialog: ${chosen}`);
        return chosen;
    });
}

/**
 * #288: the paths behind the `File`s a drop onto a terminal pane left on this window's page.
 *
 * The page cannot read them itself (no preload, so no `webUtils.getPathForFile`, and Chromium
 * keeps file paths out of a drag's text), so it parks the `File`s and asks through the daemon;
 * `./dropped-files.ts` does the reading over `webContents.debugger` (`DOM.getFileInfo`) and has
 * the security argument. Serialized, because the lookup attaches and detaches the debugger and
 * two overlapping ones would pull it out from under each other.
 */
const resolveDroppedFilesInWindow = serialized(async (requestID: string): Promise<DroppedFilesResult> => {
    const window = mainWindow;
    if (window === null || window.isDestroyed()) {
        return { paths: [], unresolved: 0, error: 'the window is gone' };
    }
    return resolveDroppedFiles(window.webContents.debugger, requestID);
});

/**
 * #286's test seam (`./update-audit.ts`): the control file, when the harness named one AND this is
 * a development run. A packaged app never gets past `auditUpdaterControlPath`, so a shipped launch
 * cannot reach the stand-in installer whatever its environment says.
 */
function auditUpdater(): AuditUpdaterControl | null {
    const file = auditUpdaterControlPath(process.env, app.isPackaged);
    return file === null ? null : readAuditUpdaterControl(file);
}

/** What the updater needs to know about this build (`./updater.ts`). */
function updateHost(): UpdateHost {
    let repo: string | undefined;
    try {
        const pkg = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')) as { repository?: unknown };
        repo = repoFromPackage(pkg.repository);
    } catch {
        repo = undefined;
    }
    const host: UpdateHost = { isPackaged: app.isPackaged, platform: process.platform, arch: process.arch, version: app.getVersion(), repo };
    // The harness's development run stands in for the packaged app (`./update-audit.ts`).
    return auditUpdater() === null ? host : { ...host, isPackaged: true, repo: repo ?? AUDIT_REPO };
}

/** The feed to read: `KELPI_UPDATE_FEED`, or under the harness seam the control file's `feed`. */
function updateFeed(host: UpdateHost): string {
    const auditFeed = auditUpdater()?.feed;
    return feedURL(host, auditFeed === undefined ? process.env : { ...process.env, [UPDATE_FEED_ENV]: auditFeed });
}

let auditInstaller: Installer | null = null;
let autoUpdaterWatched = false;

/** Electron's `autoUpdater`, or under the harness seam a stand-in that installs nothing. */
function updateInstaller(): Installer {
    const control = auditUpdaterControlPath(process.env, app.isPackaged);
    if (control === null || auditUpdater() === null) {
        if (!autoUpdaterWatched) {
            autoUpdaterWatched = true;
            // The flow holds the standing `error` / `update-downloaded` listeners itself
            // (`update-flow.ts` ▸ `watch`); this one is only for the log.
            autoUpdater.on('before-quit-for-update', () => log('auto-update: Squirrel is quitting Kelpi to install the update'));
        }
        return autoUpdater;
    }
    auditInstaller ??= createAuditInstaller({
        read: () => readAuditUpdaterControl(control),
        log,
        // `allowQuit` has already opened the quit gate, exactly as for a real restart.
        quit: () => app.quit()
    });
    return auditInstaller;
}

function directoryAccess(directory: string): DirectoryAccess {
    try {
        accessSync(directory, fsConstants.W_OK);
        return 'writable';
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EROFS') return 'read-only';
        if (code === 'EACCES' || code === 'EPERM') return 'denied';
        return 'missing';
    }
}

/** #286: whether Squirrel can replace this copy of Kelpi where it runs (`./updater.ts`). */
function currentInstallLocation(): InstallLocation {
    const exe = app.getPath('exe');
    const bundle = auditUpdater()?.bundlePath ?? bundlePathFromExe(exe);
    // No bundle at all (not a macOS app): nothing Squirrel could act on, and `updateSupport` has
    // already refused such a build before anything asks.
    if (bundle === null) return { kind: 'ok', bundlePath: exe };
    return installLocation(bundle, directoryAccess, app.getPath('home'));
}

/**
 * #286: a native update dialog still on screen, so a newer state can close it rather than stack
 * a second sheet on the window.
 */
let nativeUpdateBox: AbortController | null = null;

/**
 * #286: the fallback surface, a native dialog PARENTED to the Kelpi window, so it is a sheet
 * centred on the window instead of a free alert macOS places off to the side (which is where the
 * old parentless `showMessageBox` put every update message). `./update-surface.ts` has the
 * wording and the parent rule.
 */
function showNativeUpdate(view: UpdateView): void {
    const spec = nativeUpdateDialog(view);
    if (spec === null) return;
    const window = mainWindow;
    const parent = dialogParent(
        window === null || window.isDestroyed()
            ? null
            : { destroyed: false, visible: window.isVisible(), minimized: window.isMinimized() }
    );
    if (parent === 'show-window-first') showWindow();
    nativeUpdateBox?.abort();
    const controller = new AbortController();
    nativeUpdateBox = controller;
    const options: Electron.MessageBoxOptions = { ...spec.options, buttons: [...spec.options.buttons], signal: controller.signal };
    // A window that is still not on screen (one `showWindow` has only just created, after an
    // install that closed every window) would hold a sheet nobody can see: then the box is
    // app-modal instead, which macOS always shows.
    const target = mainWindow;
    const attach = parent !== 'none' && target !== null && !target.isDestroyed() && target.isVisible();
    const shown = attach ? dialog.showMessageBox(target, options) : dialog.showMessageBox(options);
    log(`auto-update: native dialog "${spec.options.message}" (${attach ? 'a sheet on the window' : 'no visible window to attach it to'})`);
    shown.then(
        ({ response }) => {
            if (nativeUpdateBox === controller) nativeUpdateBox = null;
            // Closed because a newer state replaced it: its answer is nobody's.
            if (controller.signal.aborted) return;
            const action = spec.actions[response];
            if (action !== undefined) updateFlow().act(action);
        },
        (error: unknown) => {
            if (nativeUpdateBox === controller) nativeUpdateBox = null;
            reportUpdateError('the update dialog failed', error);
        }
    );
}

/**
 * #286: a revealed state needs the user's attention. One they are waiting on (`prompted`: a check
 * they asked for, a button they pressed, a restart that failed) brings the window forward. One
 * nobody asked for right now (a launch-check offer, a finished or failed download) never pulls a
 * hidden window forward: it posts a notification when Kelpi is not in front, and the sheet waits
 * in the page (the menu row names the state too). Returns whether the user can see it now.
 */
function raiseForUpdate(view: UpdateView, prompted: boolean): boolean {
    const window = mainWindow;
    const onScreen = window !== null && !window.isDestroyed() && window.isVisible() && !window.isMinimized();
    if (prompted) {
        if (!onScreen) showWindow();
        return true;
    }
    const focused = onScreen && window.isFocused();
    if (!focused && notificationsSupported()) {
        const version = view.version ?? '';
        const notice =
            view.phase === 'ready'
                ? { title: `Kelpi ${version} is ready`, body: 'Restart Kelpi to finish updating. Your terminals keep running.' }
                : view.phase === 'available'
                  ? { title: `Kelpi ${version} is available`, body: 'Open Kelpi to see what is new and update.' }
                  : { title: 'The Kelpi update did not finish', body: view.message ?? 'Open Kelpi to see what happened.' };
        presentNotification(notice, {
            onClick: () => {
                showWindow();
                updateFlow().show();
            }
        }).show();
    }
    return onScreen;
}

const updateSurface = createUpdateSurface({
    windowID: shellWindowID,
    send: (frame) => status?.sendUpdateState(frame) === true,
    pageReady: () => {
        const window = mainWindow;
        if (window === null || window.isDestroyed()) return false;
        const contents = window.webContents;
        return !contents.isDestroyed() && !contents.isLoading() && !contents.isCrashed();
    },
    showNative: showNativeUpdate,
    closeNative: () => {
        nativeUpdateBox?.abort();
        nativeUpdateBox = null;
    },
    raise: raiseForUpdate,
    log
});

let theUpdateFlow: UpdateFlow | null = null;

/** #286: the one update flow (`./update-flow.ts`), built on first use. */
function updateFlow(): UpdateFlow {
    theUpdateFlow ??= createUpdateFlow({
        currentVersion: () => app.getVersion(),
        support: () => updateSupport(updateHost()),
        fetchUpdate: () => {
            const host = updateHost();
            return fetchUpdate(updateFeed(host), host.version);
        },
        installer: updateInstaller,
        location: currentInstallLocation,
        present: (view, reveal, prompted) => updateSurface.present(view, reveal, prompted),
        // The restart path: `allowQuit` lets the quit through the agents-active confirmation, then
        // the flow calls `quitAndInstall`. Opening the gate tears nothing down (that waits for
        // `will-quit`), and a restart that fails closes it again. The daemon is never stopped.
        allowQuit: () => quitGate?.allowQuit(),
        rearmQuit: () => quitGate?.rearm(),
        quit: () => app.quit(),
        // The harness can make "taking longer than expected" come sooner (`./update-audit.ts`).
        downloadSlowMs: () => auditUpdater()?.slowAfterMs,
        // The menu's row names the state ("Downloading Kelpi X…", "Restart to Update…").
        changed: () => buildMenu(),
        log
    });
    return theUpdateFlow;
}

/**
 * #272 / APP-026 / #286: the menu's Check for Updates… (`manual`) and the launch check. The flow
 * owns what happens; a manual check while a check, a download or a restart is pending shows that
 * state instead of checking again.
 */
async function checkForUpdates(trigger: UpdateTrigger): Promise<void> {
    lastUpdateCheckAt = Date.now();
    try {
        await updateFlow().check(trigger);
    } catch (error) {
        reportUpdateError(`the ${trigger} check failed`, error);
    }
}

/**
 * #286: say which version this launch runs against the last one, and remember it. The first
 * launch after an install logs "updated from X", which is the line that tells an update that took
 * from one that did not (Jordon's reopened app offered the same update again).
 */
function recordLaunchVersion(): void {
    try {
        const file = settingsFile(app.getPath('userData'));
        const settings = readShellSettings(file);
        const version = app.getVersion();
        log(launchVersionLogLine(settings.lastLaunchVersion, version));
        if (settings.lastLaunchVersion !== version) writeShellSettings(file, { ...settings, lastLaunchVersion: version });
    } catch (error) {
        warn(`launch version: ${error instanceof Error ? error.message : String(error)}`);
    }
}

/**
 * The launch half: once per process, after the daemon has said what the setting is. It also
 * starts the periodic re-check, whose every tick reads the setting afresh, so turning it on or off
 * mid-run takes effect by the next tick and Kelpi with it off still makes no update request.
 */
function decideLaunchUpdateCheck(): void {
    if (launchUpdateDecided) return;
    const autoUpdate = status?.daemonSettings.autoUpdate ?? null;
    if (autoUpdate === null) return; // not told yet; the next settings message decides
    launchUpdateDecided = true;
    const host = updateHost();
    log(launchLogLine(autoUpdate, host));
    if (updateSupport(host).ok) {
        // Wall-clock, not a six-hour interval: libuv's timers stop while the Mac sleeps
        // (`updater.ts` ▸ `PERIODIC_TICK_MS`).
        const tick = (): void => {
            if (!shouldCheckPeriodically(status?.daemonSettings.autoUpdate ?? null, updateHost())) return;
            if (!periodicCheckDue(lastUpdateCheckAt, Date.now())) return;
            void checkForUpdates('periodic');
        };
        setInterval(tick, PERIODIC_TICK_MS).unref();
        powerMonitor.on('resume', () => {
            setTimeout(tick, RESUME_CHECK_DELAY_MS).unref();
        });
    }
    if (!shouldCheckAtLaunch(autoUpdate, host)) return;
    setTimeout(() => void checkForUpdates('launch'), LAUNCH_CHECK_DELAY_MS).unref();
}

function drainPendingOpens(): void {
    openFiles.drain();
}

// ── the global `kelpi` CLI (APP-003…005) ──────────────────────────────────────────────

/**
 * Keep `/usr/local/bin/kelpi` pointing at THIS bundle's CLI, and offer to create it once.
 *
 * The decision logic — what counts as ours, when to touch it, when to give up — is in
 * `./cli-install.ts` and has no Electron in it. What lives here is the part only the app can do:
 * ask the user, show a notification, and write the "already asked" flag.
 *
 * Everything is best-effort and off the boot path's critical line: a CLI that could not be
 * installed must never be the reason the window does not open.
 */
function cliSettingsFile(): string {
    return settingsFile(app.getPath('userData'));
}

function reportCliInstall(result: CliInstallResult, announce: boolean): void {
    log(describeCliInstall(result));
    if (result.kind !== 'blocked') return;

    // APP-005: one notification per app build, so a machine where /usr/local/bin is locked down
    // does not nag on every launch. `announce` is true when the user asked for this explicitly,
    // and then the dedupe is skipped — they are waiting for an answer.
    const version = app.getVersion();
    const settings = readShellSettings(cliSettingsFile());
    if (!announce && settings.cliInstallNotifiedVersion === version) return;
    if (!announce) writeShellSettings(cliSettingsFile(), { ...settings, cliInstallNotifiedVersion: version });

    if (!notificationsSupported()) return;
    presentNotification({
        title: 'Kelpi CLI is out of date',
        body: `Could not update ${result.plan.linkPath}. Run this in a terminal:\n${result.plan.manualCommand}`
    }).show();
}

/** The tray's "Install CLI" item, and the accepted first-launch offer. */
function installCliNow(announce: boolean): void {
    const target = bundledCliLauncher(process.resourcesPath);
    const result = installCliSymlink({ linkPath: resolveCliLinkPath(process.env), target }, nodeCliFs);
    reportCliInstall(result, announce);
    if (!announce || result.kind === 'blocked') return;
    const detail =
        result.kind === 'linked'
            ? `${result.plan.linkPath} now points at this build. Run \`kelpi install-hooks\` to wire agent status tracking.`
            : result.kind === 'ok'
              ? `${result.plan.linkPath} already points at this build.`
              : result.reason;
    void dialog.showMessageBox({
        type: result.kind === 'skipped' ? 'warning' : 'info',
        message: result.kind === 'skipped' ? 'Kelpi did not change the CLI' : 'Kelpi CLI installed',
        detail
    });
}

function offerCliInstall(): void {
    const settings = readShellSettings(cliSettingsFile());
    writeShellSettings(cliSettingsFile(), { ...settings, cliInstallPrompted: true });
    void dialog
        .showMessageBox({
            type: 'question',
            message: 'Install the kelpi command line tool?',
            detail:
                `This creates a symlink at ${resolveCliLinkPath(process.env)} pointing at the CLI inside Kelpi.app, ` +
                'so `kelpi` works in any terminal and Claude Code hooks can report agent status. ' +
                'You can do it later from the Kelpi tray menu.',
            buttons: ['Install', 'Not Now'],
            defaultId: 0,
            cancelId: 1
        })
        .then((answer) => {
            if (answer.response === 0) installCliNow(true);
            else log('cli-install: offer declined');
        })
        .catch((error: unknown) => {
            logError('cli-install: offer failed', error);
        });
}

/**
 * The launch-time CLI policy. The ordering — heal first in every case, so a user who already has
 * the CLI installed is never asked about it, and the answer to "does one exist?" is the heal's
 * own `absent` result — is `runCliInstallPolicy` in `./launch.ts`, where it has tests.
 */
/**
 * §APP-006's launch step — live again, under the two rules the scar bought.
 *
 * The Swift app re-copies its bundled agent documentation into the user's config directory at
 * launch. A port of that ran here once and landed in a REAL home while every harness in this
 * repo was pointed at a throwaway one, because Electron's `app.getPath('home')` asks the OS and
 * ignores `$HOME`. So the destination is resolved from `process.env` — the same `$HOME` the CLI,
 * `install-hooks` and Claude Code itself use — and the decision lives in `./skill.ts`, which
 * imports no Electron and can therefore be driven, in full, against a sandbox home.
 *
 * `app.getPath('home')` MUST NOT appear in this function. The second rule (never overwrite a
 * document this app cannot prove it wrote) is enforced inside the module and is what keeps a
 * real home safe even if this call site is ever wired up wrongly again.
 */
function applySkillRefreshIfEnabled(): void {
    const result = refreshBundledSkill({
        env: process.env,
        resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
        appVersion: app.getVersion()
    });
    log(describeSkillRefresh(result));
}

function applyCliInstallPolicy(): void {
    runCliInstallPolicy({
        env: process.env,
        isPackaged: app.isPackaged,
        alreadyPrompted: readShellSettings(cliSettingsFile()).cliInstallPrompted,
        target: bundledCliLauncher(process.resourcesPath),
        linkPath: resolveCliLinkPath(process.env),
        heal: (options) => healCliSymlink(options, nodeCliFs),
        installNow: () => installCliNow(false),
        report: (result) => reportCliInstall(result, false),
        offer: () => offerCliInstall(),
        log
    });
    // The pre-rename `nex` link, healed under the same opt-in rules (never created, foreign
    // entries untouched) so hooks installed before the Kelpi rename keep resolving.
    if (app.isPackaged) {
        const legacy = healLegacyCliSymlink(process.resourcesPath);
        if (legacy !== null) log(describeCliInstall(legacy));
    }
}

// ── application menu ────────────────────────────────────────────────────────────────

/**
 * §WS-151: the last workspace multi-selection count this window's client reported.
 *
 * Kept here rather than read at build time because it outlives a menu: `buildMenu()` runs at
 * launch and when a keybind write moves a menu chord (#47), while a selection changes with
 * every ⌘-click. It is also what a REBUILD seeds the row from, so the two facts stay one
 * variable.
 */
let workspaceSelectionCount = 0;

/**
 * workspace-feature.md §12: the tab count this window's page last reported (`window-tabs`), or
 * null before it has. Kept for the same reason as the selection count: a menu rebuild seeds the
 * tab rows from it.
 */
let windowTabCount: number | null = null;

/**
 * config-keybindings.md §7.1 / #47: the accelerator set the LIVE application menu was built
 * from, or null before the first build.
 *
 * The menu is built at launch, before the daemon has spoken, on the shipped defaults; the
 * `welcome` handshake and every `settings-changed` then re-derive the set from the daemon's
 * `keybindLines` and rebuild ONLY when a menu-bar chord actually moved. A native accelerator
 * outranks the page, so a menu left on the defaults would keep firing New Workspace on ⌘N after
 * the user rebound it; but a rebuild drops an open menu, so an unrelated settings write (a
 * theme, a profile) must not trigger one.
 */
let liveMenuAccelerators: MenuAccelerators | null = null;

/** The menu-bar chords the daemon's current `keybind` lines resolve to (defaults until told). */
function currentMenuAccelerators(): MenuAccelerators {
    return menuAccelerators(status?.daemonSettings.keybindLines ?? []);
}

/** Rebuild the application menu if a settings delivery moved a menu-bar chord (#47). */
function refreshMenuAccelerators(): void {
    if (liveMenuAccelerators !== null && sameMenuAccelerators(liveMenuAccelerators, currentMenuAccelerators())) {
        return;
    }
    buildMenu();
}

/**
 * Move File ▸ Deselect All Workspaces to match the reported selection.
 *
 * Applied to the LIVE menu rather than by rebuilding one: rebuilding drops any open menu and
 * re-registers every accelerator in it, which is a lot of collateral for one greyed row. The
 * log line is the only trace visible from outside the process, so the smoke and the audit can
 * assert a menu state that is otherwise unobservable — the same reason `menuLogLine` exists.
 */
function applyWorkspaceSelectionCount(selectedCount: number): void {
    workspaceSelectionCount = selectedCount;
    applyWorkspaceSelection(Menu.getApplicationMenu(), selectedCount);
    log(workspaceSelectionLogLine(selectedCount));
}

/**
 * N14 — File ▸ Close (⌘W), routed through the page instead of closing the window.
 *
 * The window this acts on is the FOCUSED one (the menu belongs to whatever is key), falling back
 * to the main window for a click that arrives while nothing is focused. `CLOSE_PANE_EXPRESSION`
 * runs the client's own `close_pane` — the same path `chrome/keys.ts` takes for a keystroke — and
 * the window is closed only when the page says it had nothing to close, or does not answer
 * inside the timeout. A wedged renderer must never make a window unclosable.
 */
function closeFocusedPaneOrWindow(): void {
    const target = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const alive = target !== null && !target.isDestroyed();
    void routeCloseRequest({
        askRenderer:
            alive && !target.webContents.isDestroyed()
                ? () => target.webContents.executeJavaScript(CLOSE_PANE_EXPRESSION, true)
                : null,
        closeWindow: () => {
            if (target !== null && !target.isDestroyed()) target.close();
        }
    }).then(
        (outcome) => {
            log(closeRouteLogLine(outcome));
        },
        (error: unknown) => {
            // `routeCloseRequest` swallows the renderer's own failures; anything reaching here is
            // ours, and the window must still be closable.
            logError('menu: Close routing failed', error);
            if (target !== null && !target.isDestroyed()) target.close();
        }
    );
}

function buildMenu(): void {
    // Keep it minimal: the UI owns its own commands, but macOS needs an app menu for ⌘Q,
    // and Edit needs its roles for copy/paste to reach the web contents.
    //
    // Every PRODUCT row lives in `./menu.ts`, where its click can be exercised without an
    // Electron process; what is left here is the wiring — the relay, the native panel fallback,
    // and the two menus (Edit, Window) that are pure roles.
    // #47 / §7.1: every product row's chord comes from the binding map, not from a constant.
    const accelerators = currentMenuAccelerators();
    liveMenuAccelerators = accelerators;
    const relay = {
        sendMenuRequest: (command: string) => status?.sendMenuRequest(command) === true,
        onUndelivered: (command: string) => warn(`menu: no window took "${command}"`),
        accelerators
    };
    // §APP-026: read once, here, and reported in the log line below: the row is greyed in a build
    // that cannot install an update (a development run), and live in the packaged app whatever
    // the auto-update setting says.
    // #286: the row also names the update flow's state, and is rebuilt when it changes.
    const updatesAvailable = updateSupport(updateHost()).ok;
    const updateRow = updateMenuRow(
        theUpdateFlow?.view ?? { phase: 'idle', currentVersion: app.getVersion() },
        updatesAvailable,
        CHECK_FOR_UPDATES_LABEL
    );
    const template: Electron.MenuItemConstructorOptions[] = [
        ...(process.platform === 'darwin'
            ? ([
                  {
                      label: 'Kelpi',
                      submenu: appMenuTemplate({
                          checkForUpdates: () => void checkForUpdates('manual'),
                          canCheckForUpdates: updateRow.enabled,
                          updateLabel: updateRow.label
                      })
                  }
              ] as Electron.MenuItemConstructorOptions[])
            : []),
        {
            // §APP-018 / §WS-151: the shipped app's whole File group in place of the stock New
            // Window: New Workspace (⌘N), New Group (⌘⇧G), Open… (⌘O), New Web
            // Pane (⌘⇧O), Command Palette (⌘P), Switch to Workspace 1–9 (⌘1…⌘9), Select All /
            // Deselect All Workspaces. Every one relays to the client, which owns the sheet, the
            // picker, the palette and the sidebar's selection; ⌘O alone falls back to raising
            // the native panel from here.
            label: 'File',
            submenu: fileMenuTemplate({
                ...relay,
                promptOpenFile: () => promptOpenFile(null),
                platform: process.platform,
                // N14: ⌘W asks the page to close a PANE before this process closes a window.
                closeFocusedPane: () => closeFocusedPaneOrWindow(),
                // A rebuild (the launch one, or a keybind change's) must not un-grey a row the
                // client has already told us belongs greyed.
                hasWorkspaceSelection: workspaceSelectionCount > 0
            })
        },
        { role: 'editMenu' },
        {
            // §WS-001 / §APP-025: View ▸ Toggle Sidebar (⌘⇧S) + Toggle Inspector (⌘I), the
            // shipped app's own View group. Both relay to the client, which owns the visibility
            // of both panels.
            label: 'View',
            submenu: viewMenuTemplate({
                ...relay,
                // Issue #79: Recover Interface's main-process half. The client half rides the
                // relay like every other row; this is the part a wedged renderer cannot do.
                //
                // #96: the park KEEPS each placement and asks every client to re-state it. With
                // `releaseViews` the row blanked every web pane until a workspace switch, which
                // is the opposite of recovery; with `restoreViews` the leaked view the chord
                // exists to shed would come straight back too. See `webhost/index.ts` ▸ #96.
                recoverWebViews: (reason) => {
                    const parked = webHost?.recoverViews(reason) ?? 0;
                    log(
                        `menu: Recover Interface parked ${String(parked)} web pane view(s) (${reason}) ` +
                            'and asked every client to re-state its placements'
                    );
                }
            })
        },
        { role: 'windowMenu' },
        // §APP-028 / §SET-194: the Swift's `#if DEBUG` Debug ▸ Seed Test Group. `app.isPackaged`
        // is this port's compile-time condition, and it is read HERE — the template module never
        // imports Electron, which is what lets `menu.test.ts` build the menu both ways.
        ...debugMenuSection({ ...relay, isPackaged: app.isPackaged }),
        {
            // APP-027: the Help menu is replaced by a single "Kelpi Help" item bound to ⌘?. The
            // window it opens is the client's overlay (`client/src/chrome/HelpOverlay.tsx`),
            // reached through the daemon because this shell has no preload.
            role: 'help',
            submenu: [
                {
                    label: 'Kelpi Help',
                    accelerator: 'CommandOrControl+?',
                    click: () => {
                        if (status?.sendMenuRequest('help') !== true) {
                            void dialog.showMessageBox({
                                type: 'info',
                                message: 'Kelpi Help',
                                detail: 'The window is still connecting - try again in a moment.'
                            });
                        }
                    }
                }
            ]
        }
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    // A rebuild must not un-grey tab rows the page has already said belong greyed.
    if (windowTabCount !== null) applyWindowTabs(Menu.getApplicationMenu(), windowTabCount);
    // Logged rather than inferred, for the same reason the tray item is: an application menu is
    // not observable from outside the process, so `scripts/smoke.mjs` asserts this line and
    // "the items are there" becomes a check instead of a hope.
    log(menuLogLine({ canCheckForUpdates: updateRow.enabled, isPackaged: app.isPackaged, updateLabel: updateRow.label }));
    // #47: the line above names the shipped chords; this one says which rows the binding map
    // moved, so a rebind that reached the menu is observable from outside the process.
    log(menuAcceleratorsLogLine(accelerators));
}

// ── boot ────────────────────────────────────────────────────────────────────────────

async function connectDaemon(): Promise<void> {
    daemon = await ensureDaemon({
        env: process.env,
        appDir: app.getAppPath(),
        resourcesPath: process.resourcesPath,
        // Only a release has a version worth comparing: a dev run adopts whatever is running.
        appVersion: app.isPackaged ? app.getVersion() : undefined,
        // #314: beside shell.log, so one folder holds both sides of a report.
        defaultLogFile: join(app.getPath('userData'), 'logs', 'kelpid.log')
    });
    log(`daemon ready ${daemon.url} (spawned=${String(daemon.spawned)})`);
}

function startStatusController(): void {
    const location = daemon;
    if (location === null) return;
    if (status === null) {
        const cliInstallable = bundledCliLauncher(process.resourcesPath) !== '';
        // Logged rather than inferred: the tray menu is not observable from outside the process,
        // and `scripts/packaged-smoke.mjs` asserts this line so "the item is there" is a check.
        log(`cli-install: tray item ${cliInstallable ? 'enabled' : 'hidden (no CLI payload)'}`);
        status = createStatusController({
            location,
            windowID: shellWindowID,
            host: {
                showWindow,
                isWindowFocused: () => BrowserWindow.getAllWindows().some((window) => window.isFocused()),
                // #348: a lane window is keyless, so it is never focused and reports itself active
                // instead (`auditWindowReportsActive`). Every user launch reports its real focus.
                isWindowActive: () =>
                    auditWindowReportsActive(windowPolicy) ||
                    BrowserWindow.getAllWindows().some((window) => window.isFocused()),
                startDaemon: () => {
                    void startDaemonFromShell('tray');
                },
                quit: () => app.quit(),
                // §APP-060: the tray owns the "all desktops" assignment, because the Dock's own
                // binding lives in a private plist Electron cannot read. `window-state.json`
                // makes it survive a relaunch.
                isVisibleOnAllWorkspaces: () => isVisibleOnAllWorkspaces(),
                setVisibleOnAllWorkspaces: (value) => {
                    applyVisibleOnAllWorkspaces(value, true);
                },
                // Tray ▸ "Install CLI" — offered only when this build actually carries a CLI to
                // install, and always explicit, so it reports its result in a dialog.
                ...(cliInstallable ? { installCLI: () => installCliNow(true) } : {}),
                // The ••• menu's shell rows and ⌘O's native panel, all arriving as
                // `shell-action` broadcasts (`daemon/src/ws/desktop.ts`). `installCLINow` is
                // offered unconditionally — unlike the tray item, the menu row already exists
                // and its answer ("no CLI payload in this build") is worth showing.
                promptOpenFile: (paneID) => promptOpenFile(paneID),
                // #283: the folder panel, whose answer `status.ts` sends back to the asking page.
                promptChooseFolder: () => promptChooseFolder(),
                // #288: a drop's paths, read off this window's page through its debugger.
                resolveDroppedFiles: (requestID) => resolveDroppedFilesInWindow(requestID),
                // #382: a copied file's paths, read off this machine's pasteboard.
                readClipboardFiles: () => readClipboardFiles({ read: (format) => clipboard.read(format) }),
                /**
                 * §AGNT-117's one-shot migration.
                 *
                 * `confirm-quit-when-active` used to live in this process's own
                 * `shell-settings.json`. A user who ticked "Don't ask again" before the move
                 * would otherwise get the dialog back on the next launch, so the first
                 * handshake pushes that old `false` into the daemon settings and marks the file
                 * migrated. A default install has nothing to push and is marked anyway, so this
                 * runs once per install and never again.
                 */
                daemonSettingsReady: () => {
                    // #272: the handshake is the first moment the `auto-update` setting is known.
                    decideLaunchUpdateCheck();
                    // The status connection came back (a daemon handoff, a reconnect): frames sent
                    // while it was down were lost, so the page's title-bar pill is told again.
                    if (theUpdateFlow !== null) updateSurface.sync(theUpdateFlow.view);
                    // #47 / §7.1: the launch menu was built on the shipped defaults; the
                    // handshake is the first moment the user's `keybind` lines are known.
                    refreshMenuAccelerators();
                    // §SET-200/§SET-201: this fires on every (re)connect, which is the only
                    // moment the launch-time registration outcome can actually be delivered —
                    // it happened before there was a socket. Re-sending on a reconnect is
                    // harmless: the daemon keeps only the latest and re-broadcasts it.
                    if (lastHotkeyReport !== null) status?.reportHotkeyStatus(lastHotkeyReport);
                    const file = settingsFile(app.getPath('userData'));
                    const local = readShellSettings(file);
                    if (local.quitConfirmationMigrated) return;
                    if (pendingQuitConfirmationMigration(local)) {
                        const sent = status?.setGeneralSetting('confirm-quit-when-active', 'false') ?? false;
                        // Only mark it done when the write actually went out; a socket that was
                        // not ready must get another chance on the next connect.
                        if (!sent) return;
                        log('quit: migrated the local “Don\u2019t ask again” into the daemon settings');
                    }
                    markQuitConfirmationMigrated(file, local);
                },
                checkForUpdates: () => void checkForUpdates('manual'),
                // #286: the update sheet's buttons, and its acknowledgement that it drew a view.
                updateAction: (action, seq) => {
                    if (action === 'shown') {
                        updateSurface.acknowledge(seq ?? undefined);
                    } else if (action === 'sync') {
                        // A page that has just connected asks what to draw in its title bar. No
                        // flow yet means nothing has happened: idle, and nothing to send.
                        if (theUpdateFlow !== null) updateSurface.sync(theUpdateFlow.view);
                    } else if (action === 'show') {
                        // The title bar's pill: whatever state it named, shown now.
                        updateFlow().show();
                    } else if (!updateSurface.isCurrent(seq ?? undefined)) {
                        // Pressed on a view the state has moved on from (Close on a stale failure
                        // must not dismiss a fresh offer).
                        log(`auto-update: ignored "${action}" pressed on an earlier state (#${String(seq)})`);
                    } else {
                        updateFlow().act(action);
                    }
                },
                installCLINow: () => installCliNow(true),
                revealPane: (workspaceID, paneID) => {
                    // §8.5's ordering, split across the two processes that can each do half:
                    // the shell raises/activates the window FIRST (only it can), then asks the
                    // daemon to tell this window's UI to switch workspace and focus the pane
                    // LAST (only the client can, and only it knows when the DOM is ready).
                    // The route is the daemon rather than a preload bridge on purpose — the
                    // renderer surface stays empty, and the same message works for a client
                    // that is still loading, or attached from another machine.
                    showWindow();
                    const routed = status?.revealPane(workspaceID, paneID) ?? false;
                    log(
                        `reveal requested for pane ${paneID} in workspace ${workspaceID}` +
                            (routed ? '' : ' (daemon socket not ready; window raised only)')
                    );
                },
                /**
                 * The pane context menu's "Open in Finder" (TERM-110). `showItemInFolder`
                 * reveals a file *inside* its folder and selects it; `openPath` opens a
                 * directory as itself. Both are fire-and-forget — Finder's own error surface is
                 * what a user acts on, so a failure is logged and nothing else.
                 */
                revealPath: (target, select) => {
                    if (select) {
                        shell.showItemInFolder(target);
                        log(`reveal-path: revealed ${target}`);
                        return;
                    }
                    void shell.openPath(target).then((error) => {
                        if (error !== '') logError(`reveal-path failed for ${target}: ${error}`);
                        else log(`reveal-path: opened ${target}`);
                    });
                },
                /**
                 * §TERM-046: an OSC 52 write the daemon's `clipboard-write` setting allowed.
                 *
                 * One line, and it is the whole reason the bridge ends here rather than in the
                 * page: `clipboard.writeText` in the main process is not gated on transient
                 * activation the way `navigator.clipboard` is, so a program that copies while
                 * the user is reading rather than typing still lands on the clipboard. The
                 * decode, the guards and the (content-free) log line are `./clipboard.ts`.
                 */
                writeClipboard: (text) => {
                    clipboard.writeText(text);
                },
                /**
                 * SET-081: Settings can now record the global hotkey, and the write lands in
                 * the config file THIS process reads. Before this it was read once at launch,
                 * so a recorded hotkey did nothing until the app was restarted.
                 *
                 * Safe to fire on every settings write, including ones that have nothing to do
                 * with hotkeys: `swapGlobalHotkey` short-circuits when the accelerator has not
                 * changed, so the common case does not touch `globalShortcut` at all.
                 */
                settingsChanged: () => {
                    registerGlobalHotkey('settings');
                    applyAppearanceSettings();
                    // #47 / §7.1: "Menu shortcuts update live when bindings change". A no-op
                    // unless a menu-bar chord moved, for the same reason the hotkey swap is.
                    refreshMenuAccelerators();
                },
                /**
                 * §WS-151: the sidebar's multi-selection, arriving from the page the long way
                 * round so File ▸ Deselect All Workspaces can be greyed while it is empty —
                 * `.disabled(store.selectedWorkspaceIDs.isEmpty)` in `NexCommands.swift`, where
                 * the menu and the selection are one process apart instead of two.
                 */
                workspaceSelectionChanged: (selectedCount) => {
                    applyWorkspaceSelectionCount(selectedCount);
                },
                /** workspace-feature.md §12: grey the tab rows, and let a page keep tab chords the window cannot use. */
                windowTabsChanged: (tabCount) => {
                    if (windowTabCount === tabCount) return;
                    windowTabCount = tabCount;
                    setWindowTabCount(tabCount);
                    applyWindowTabs(Menu.getApplicationMenu(), tabCount);
                },
                /** The root arrangement's toolbar, reported by this window's page (`window-chrome`). */
                windowChromeChanged: (titleBarHidden) => {
                    if (mainWindow !== null) applyWindowButtons(mainWindow, titleBarHidden, 'report');
                    /*
                     * shell-ui.md §3.3: the page sends this on every (re)connect, so it is the
                     * moment to tell it the truth about fullscreen. Its `fullscreen=1` came from
                     * the URL it loaded with, which a reload keeps, and a change made while it was
                     * loading or reconnecting reached no page at all.
                     */
                    if (mainWindow !== null && !mainWindow.isDestroyed() && TITLE_BAR.gutter > 0) {
                        status?.sendMenuRequest(fullScreenCommand(mainWindow.isFullScreen()));
                    }
                },
                /*
                 * The same rule as a navigation: a page this shell cannot hear from has not said its
                 * toolbar is hidden. Without it, a toolbar restored from the strip's handle while the
                 * daemon is down (the handle works locally) would sit beside an empty 80 px gutter until
                 * the reconnect. Showing the buttons resizes nothing; in Zen Mode they sit over the first
                 * pane's header for the length of the outage, and the page hides them again on reconnect.
                 */
                statusDisconnected: () => {
                    if (mainWindow !== null) applyWindowButtons(mainWindow, false, 'disconnected');
                    // #312: the daemon may have stopped, or moved to a new port.
                    watchDaemon().suspect('the status connection dropped');
                },
                statusConnected: () => {
                    daemonWatch?.healthy();
                    // shell-ui.md §3.3: a page that missed the change while the link was down.
                    if (mainWindow !== null && !mainWindow.isDestroyed() && TITLE_BAR.gutter > 0) {
                        status?.sendMenuRequest(fullScreenCommand(mainWindow.isFullScreen()));
                    }
                    // #312: the daemon came back where it was before the watch looked again; the
                    // window may still be on the stopped page or an error page. A Start Daemon in
                    // flight reloads the window itself.
                    const window = mainWindow;
                    if (startingDaemon || window === null || window.isDestroyed()) return;
                    if (loadFailed || isStoppedPageURL(window.webContents.getURL())) {
                        loadRetries = 0;
                        loadDaemonUrl(window);
                    }
                }
            }
        });
        status.start();
    } else {
        status.setLocation(location);
    }
}

// The web-pane host claims the daemon's `web-pane` role and owns one WebContentsView per
// tab (`./webhost/`). It is a separate connection from the status socket on purpose: losing
// one role must not disturb the other, and both work while the window is closed.
function startWebPaneHost(): void {
    const location = daemon;
    if (location === null) return;
    if (webHost === null) {
        webHost = createWebPaneHost({
            location,
            version: app.getVersion(),
            // Embedding: the host places a pane's view in THIS window when the UI running in it
            // (same `windowID`) reports where it drew the page area. Looked up lazily — the
            // window is created after this, and can be closed and re-opened under it.
            window: () => mainWindow,
            windowID: shellWindowID,
            onViewAttached: () => cornerView?.raise(),
            openExternal: openExternally
        });
        webHost.start();
    } else {
        webHost.setLocation(location);
    }
}

/**
 * Steps 2 and 4 of the launch order, plus the cold-launch drain. The order is
 * `runDaemonConnectSequence` in `./launch.ts` (and tested there): the drain is last, because a
 * file replayed before the sockets exist would be sent into a connection nobody is listening on,
 * and it is unconditional, because this function also runs on a reconnect.
 */
async function startDaemonAndConnect(): Promise<void> {
    await runDaemonConnectSequence({
        connect: connectDaemon,
        startStatus: startStatusController,
        startWebHost: startWebPaneHost,
        drainPendingOpens
    });
}

/**
 * The launch order itself lives in `runLaunchSequence` (`./launch.ts`), where it is tested; this
 * is the effects it drives, one per step, in the same order the file header describes.
 */
async function boot(): Promise<void> {
    await runLaunchSequence({
        applyPermissionPolicy,
        buildMenu,
        connectDaemon: startDaemonAndConnect,
        reportDaemonUnavailable: (error) => {
            const repair = error instanceof DaemonUnavailableError ? error.repair : '';
            const message = error instanceof Error ? error.message : String(error);
            logError(`daemon unavailable: ${message}${repair === '' ? '' : ` - ${repair}`}`);
            dialog.showErrorBox('Kelpi cannot reach its daemon', `${message}\n\n${repair}`);
            app.exit(1);
        },
        // SET-219: the web pane's find colours live in this process (they are pasted into a page
        // stylesheet by an injected script), so they are read before the first tab can exist.
        applyFindPalette: () => {
            setWebFindPalette(readSearchPalette());
        },
        createWindow: () => {
            mainWindow = createWindow();
            /*
             * §N31: the OS half of "keep the ground live". A `chrome-appearance` write arrives as
             * `settingsChanged`; the OS flipping schemes while the preference is `system` arrives
             * here. Registered once, after the window exists, and defensive about the host — the
             * tray takes the same signal the same way (`./status.ts`).
             */
            if (typeof nativeTheme?.on === 'function') {
                nativeTheme.on('updated', () => applyWindowGround('system-appearance'));
            }
        },
        // §SET-201: the config-LOAD path. A failure here keeps the configured value (the file
        // is never rewritten) and reports the reason, so Settings can show the user what their
        // own config line did rather than leaving them with a dead chord.
        registerGlobalHotkey: () => registerGlobalHotkey('launch'),
        // Best-effort and never blocking: a CLI that could not be linked is a log line (and, when
        // it is a real repair we could not do, one notification per build), not a failed launch.
        runCliInstallPolicy: applyCliInstallPolicy,
        refreshBundledSkill: applySkillRefreshIfEnabled,
        installQuitGate: () => {
            quitGate = installQuitGate({
                counts: () => status?.counts ?? EMPTY_COUNTS,
                settingsPath: settingsFile(app.getPath('userData')),
                window: () => mainWindow,
                // §AGNT-117: the suppression is a DAEMON setting now, so the ⌘Q dialog and
                // Settings ▸ Workspaces are one switch rather than two that drift.
                confirmWhenActive: () => status?.daemonSettings.confirmQuitWhenActive ?? null,
                suppress: (value) =>
                    status?.setGeneralSetting('confirm-quit-when-active', value ? 'true' : 'false') ?? false,
                // §AGNT-114 step 1: the daemon holds the markdown buffers, so the pre-flight is a
                // round trip rather than a local call. Bounded inside the gate.
                flushPendingSaves: async () => {
                    await status?.flushPendingSaves();
                },
                onQuit: () => {
                    globalShortcut.unregisterAll();
                    daemonWatch?.dispose();
                    status?.stop();
                    webHost?.stop();
                }
            });
        },
        logError
    });
    /*
     * KELPI_HARNESS_SOCKET: the test-only control channel (`./harness.ts`), after the launch
     * sequence so the menu, the window and the quit gate it reaches all exist. The gate is the
     * env var and only that; a user's launch has it unset and skips this branch, which is what
     * keeps their shell byte-identical (the file header says why it exists at all).
     */
    const harnessSocket = harnessSocketPath(process.env);
    if (harnessSocket !== null) {
        startHarness({
            app,
            dialog,
            // #83: the harness counts (and swallows) `shell.openExternal`, which `openExternally`
            // above reaches by property for exactly that reason.
            shell,
            // #109: the `clipboard-read` / `clipboard-write` ops. Nothing about the module is
            // wrapped; the ops are the driver's only way to touch the pasteboard from outside a
            // focused document.
            clipboard,
            BrowserWindow,
            Menu,
            socketPath: harnessSocket,
            loadClient: () => initialClientLoad.release(),
            quietNotifications: harnessQuietNotifications(process.env),
            showMenus: harnessShowsMenus(process.env),
            mainWindow: () => mainWindow,
            // #76: the `crash` op. Read through the module variable, never captured, because
            // the host is rebuilt on a daemon re-point and stopped on quit.
            crashWebPane: (paneID) => webHost?.crashPaneRenderer(paneID) ?? null,
            log,
            logError
        });
    }
}

// A second launch must never start a second shell: raise the window we already have.
if (!app.requestSingleInstanceLock()) {
    log('another Kelpi shell owns the single-instance lock; exiting');
    app.exit(0);
} else {
    /*
     * #77: the log on disk, opened by the instance that WON the lock and by no other.
     *
     * Here rather than in `boot()` because most of what a blank-web-pane report needs to be
     * checked against (the daemon discovery, the window creation, every `view owner=` line) is
     * already flowing by the time the app is ready, and a second launch that exits above must
     * not append to, or rotate, the file the running shell holds open.
     *
     * `app.getPath('userData')` is resolvable before `ready` and honours `--user-data-dir`, so a
     * sandboxed shell (the smokes, the audit harness, `dev-instance.mjs`) writes into its own
     * sandbox and never into the user's. The path goes on stdout because the whole point is
     * being able to tell somebody where to look.
     */
    const logFile = startLogFile(app.getPath('userData'));
    log(logFile === null ? 'shell log: file sink unavailable, stdout only' : `shell log file: ${logFile}`);
    for (const line of shellEnvLogLines(shellEnvReport)) log(line);
    recordLaunchVersion();

    app.on('second-instance', (_event, argv) => {
        showWindow();
        for (const arg of argv.slice(1)) {
            // CONT-124's filter: `open` renders whatever path it is handed AS MARKDOWN unless it
            // is a csv (#324) or an image (content-panes.md §12), so an unfiltered forward would
            // turn `open -a Kelpi.app archive.zip` into a pane showing zip bytes as markdown
            // source. `AppDelegate.swift:45-51` filtered for the same reason.
            if (!arg.startsWith('-') && isForwardableOpenPath(arg)) forwardOpen(arg);
        }
    });

    app.on('open-file', (event, filePath) => {
        event.preventDefault();
        if (!isForwardableOpenPath(filePath)) {
            log(`open-file: ignoring ${filePath} (not a markdown or csv file)`);
            return;
        }
        forwardOpen(filePath);
    });

    /*
     * Harness watchdog: when the audit harness (or a probe script) that spawned this shell is
     * hard-killed, its `finally` never runs and the shell would sit on screen forever, its
     * stdout a dead pipe raising EPIPE on every log write (the "Uncaught Exception" dialogs a
     * user found over leftover audit windows). Under KELPI_HARNESS, the first failed stdout
     * write is taken as "my supervisor is gone" and the shell quits. A real user's shell never
     * carries the marker, so closing the terminal that launched `electron .` still detaches
     * normally, and the packaged app is unaffected.
     */
    if (process.env['KELPI_HARNESS'] === '1') {
        let closing = false;
        const supervisorGone = (): void => {
            if (closing) return;
            closing = true;
            app.quit();
        };
        // A dead stdout pipe fires only on the KELPIT write; an idle shell could sit silent for
        // minutes first. The parent pid is the deterministic signal: when the supervisor dies,
        // the shell is reparented and `process.ppid` becomes 1.
        for (const stream of [process.stdout, process.stderr]) {
            stream.on('error', supervisorGone);
        }
        const watchdog = setInterval(() => {
            if (process.ppid === 1) supervisorGone();
        }, 10_000);
        watchdog.unref();
    }

    app.whenReady().then(
        () => {
            void boot();
        },
        (error: unknown) => {
            logError('app failed to become ready', error);
        }
    );

    app.on('activate', () => {
        /*
         * macOS Dock click with no window open: the sessions never went anywhere, so this is
         * just a new view onto them.
         *
         * N15: it goes through `showWindow()` like every other raise. This branch used to build
         * a window and `show()` it — no `focus()`, no `webContents.focus()`, no app activation —
         * and the reopened window could not be typed into at all. The only thing left here is
         * the precondition: with no daemon there is nothing for a window to load, so a click
         * during boot waits for the launch sequence to make one rather than opening a blank one.
         */
        if (BrowserWindow.getAllWindows().length === 0 && daemon === null) {
            log('activate: no window and no daemon yet - leaving the launch sequence to it');
        } else {
            showWindow();
        }
        status?.acknowledgeActivation();
    });

    /*
     * Issue #76: every process death in this app, named, in one place.
     *
     * The user's report was "web panes just go blank" and the shell had almost nothing to say
     * about it. The only `render-process-gone` handlers were per-`webContents` (this window's
     * `attachContentGuards` and a web tab's `webhost/tab.ts`), so a renderer belonging to
     * neither died silently, and a GPU or utility process dying left no trace at all even though
     * a GPU restart can take every renderer in the app with it, which is one of the ways a pane
     * goes blank in the wild.
     *
     * Two events rather than one, because Electron splits them and `child-process-gone` says so
     * explicitly: it fires for the GPU, utility, zygote and sandbox helpers and NOT for
     * renderers. `reason` is Chromium's ('crashed', 'oom', 'killed', 'launch-failed', …) and
     * `exitCode` its own; both are printed raw, because the point is diagnosis rather than a
     * message for a user. The per-tab warning is kept as well: it names the pane and the tab,
     * which is what makes a report actionable, and this one names the process.
     */
    app.on('render-process-gone', (_event, contents, details) => {
        let url = '';
        try {
            url = contents.isDestroyed() ? '' : contents.getURL();
        } catch {
            // A renderer this far gone can refuse even this; the reason below is the point.
        }
        logError(
            `renderer process gone: reason=${details.reason} exitCode=${String(details.exitCode)}` +
                `${url === '' ? '' : ` url=${url}`}`
        );
    });

    app.on('child-process-gone', (_event, details) => {
        logError(
            `child process gone: type=${details.type} reason=${details.reason} ` +
                `exitCode=${String(details.exitCode)}` +
                `${details.name === undefined ? '' : ` name=${details.name}`}` +
                `${details.serviceName === undefined ? '' : ` service=${details.serviceName}`}`
        );
    });

    app.on('window-all-closed', () => {
        // macOS: stay alive in the dock (and in the tray) — closing the window is not
        // quitting, and quitting is not stopping the daemon either way.
        if (process.platform !== 'darwin') app.quit();
    });

    app.on('will-quit', () => {
        // #286: a Later leaves the download with Squirrel, which installs it as Kelpi exits (and
        // does not relaunch it). Said here so a log shows why the next launch is a new version.
        if (theUpdateFlow?.phase === 'ready') {
            log(`auto-update: quitting with ${theUpdateFlow.view.version ?? 'an update'} downloaded; Squirrel installs it as Kelpi exits`);
        }
        globalShortcut.unregisterAll();
        daemonWatch?.dispose();
        status?.stop();
        // Releases the host role explicitly, then destroys every browser view and the off-screen
        // holder window. The daemon keeps the panes; only the views die with the app.
        webHost?.stop();
        quitGate?.dispose();
        // Unlinks the harness socket and restores the wrapped methods; a no-op for a user's
        // shell, which never started one.
        stopHarness();
        // Last, so everything above is on disk before the descriptor goes (#77). Writes after
        // this one fall back to stdout rather than failing.
        stopLogFile();
        // Deliberately absent: anything that would signal, kill or stop the daemon.
    });

    // ^C / SIGTERM from a terminal (and from `scripts/smoke.mjs`) should run the same quit
    // path as ⌘Q rather than half-killing the process.
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
        process.on(signal, () => {
            log(`received ${signal}`);
            app.quit();
        });
    }
}
