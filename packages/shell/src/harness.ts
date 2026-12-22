/**
 * KELPI_HARNESS_SOCKET: a test-only control channel to the native surfaces a driver cannot reach.
 *
 * Why it exists. The UI audit and the smoke scripts drive this shell over CDP, and CDP stops at
 * the renderer. Three fixes shipped only unit-verified because the thing they changed is on the
 * other side of that line:
 *
 *   - #47: a rebound keybind moves a menu-bar chord (config-keybindings.md §7.1). A native
 *     accelerator outranks the page, so the only proof that ⌘N now does what the user bound it to
 *     is to press ⌘N natively and watch which row fires. `Input.dispatchKeyEvent` is a renderer
 *     event; the menu never sees it.
 *   - #53: a dialog's default button answers Return and Escape. The quit gate's native
 *     `dialog.showMessageBox` (quit.ts, §AGNT-116) is a Cocoa alert; CDP cannot see it, cannot
 *     click it, and a run that raises one hangs until a human does.
 *   - #55: the dock bounces on a stop, and only while the app is inactive
 *     (agent-lifecycle.md §7.1, §14 invariant 6). `app.dock.bounce` leaves no trace a page can
 *     read, so "did it bounce, and did it bounce ONLY then" was a code review, not a check.
 *
 * What it is. A Unix socket at `KELPI_HARNESS_SOCKET`, newline-delimited JSON, one response
 * line per request (`./harness-protocol.ts` has the wire shape and every rule; this file is the
 * plumbing). Over it a driver can read the application menu, click a row by id or label path,
 * press a chord and land where the OS would, count dock bounces, count and pre-answer message
 * boxes, read every notification the shell showed and click or close one as the OS would
 * (agent-lifecycle.md §7), read which URLs the shell handed the OS opener (#83, and under the
 * harness the open is recorded INSTEAD of performed, never as well as), read and click the
 * right-click menu the shell popped up (held, and shown only in a dev instance), and read, focus or blur
 * the main window (the bounce is only reachable while the window is unfocused, so `blur` is the
 * step before "make an agent stop"), and read or seed the system clipboard (#109: the page's own
 * `navigator.clipboard` refuses once the window is not focused, which is the state most of the
 * battery deliberately puts it in).
 *
 * What makes it safe. The gate is the env var being a non-empty path and nothing else
 * (`harnessSocketPath`): a user's shell, the packaged app, and every existing probe that sets
 * `KELPI_HARNESS=1` or `KELPI_AUDIT=1` get no server, no socket file and no wrapper, and
 * `harness-protocol.test.ts` pins that the way `audit-window.test.ts` pins the window policy.
 * With the gate set, two of the three wrappers are property replacements on the live `app.dock`
 * and `dialog` objects (which is why `status.ts` and `quit.ts` call them by property, never
 * through a bound copy); both still call the original, except a message box a driver has armed
 * an answer for, which is resolved without being shown. The third is notifications (#67), which
 * have no property to replace, `new Notification(...)` is a class import, so `./notify.ts`
 * and `./notify-present.ts` give them one seam to be wrapped at instead, and it still posts for
 * real unless `KELPI_HARNESS_QUIET_NOTIFICATIONS=1`. The socket is unlinked before listening (a stale
 * file from a killed run) and again on `will-quit`. There is no auth on the socket because the
 * sandbox root it lives in is the auth: it is created 0700 by the harness that spawned this
 * process, and nothing else is expected to find it.
 */

import type {
    App,
    BrowserWindow,
    Dialog,
    Menu,
    MenuItem,
    MessageBoxReturnValue,
    clipboard as ElectronClipboard,
    shell as ElectronShell
} from 'electron';
import { rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';

import {
    HarnessCounters,
    LineBuffer,
    encodeResponse,
    messageBoxSpecFrom,
    respondToLine,
    type HarnessSurface,
    type WindowSnapshot
} from './harness-protocol.js';
import { setMenuPresenter, type MenuPresenter } from './menu-present.js';
import { setNotificationPresenter } from './notify-present.js';
import type { NotificationPresenter } from './notify.js';
import { blurWindowContents, focusWindowContents } from './window-present.js';

export interface HarnessOptions {
    /** Release the initial navigation held for a CDP watcher (#239). */
    readonly loadClient?: (() => boolean) | undefined;
    readonly app: App;
    readonly dialog: Dialog;
    /** Electron's `shell` module, for the `openExternal` wrapper (#83). */
    readonly shell: typeof ElectronShell;
    /**
     * Electron's `clipboard` module, for the `clipboard-read` / `clipboard-write` ops (#109).
     *
     * Nothing is wrapped here, unlike the dock and the dialog: the ops are a way IN to the
     * pasteboard, not a record of what the app did to it. The reason a scenario needs one at
     * all is that `navigator.clipboard` in the page refuses with `NotAllowedError: Document is
     * not focused` whenever the window has been blurred or hidden, which most of the battery
     * does on purpose; the main process has no such rule.
     */
    readonly clipboard: typeof ElectronClipboard;
    readonly BrowserWindow: typeof BrowserWindow;
    readonly Menu: typeof Menu;
    readonly socketPath: string;
    /**
     * `KELPI_HARNESS_QUIET_NOTIFICATIONS=1` (#67): record every notification and post none.
     * The caller reads the gate (`harnessQuietNotifications`) so both gates have one spelling
     * each and neither is read anywhere a user's shell can reach.
     */
    readonly quietNotifications: boolean;
    /** `harnessShowsMenus`: pop a right-click menu up as well as holding it. */
    readonly showMenus: boolean;
    /** The main window, read on every request: it can be replaced or destroyed mid-run. */
    readonly mainWindow: () => BrowserWindow | null;
    /**
     * #76: kill the renderer behind a web pane's active tab (the `crash` op). Looked up lazily
     * for the same reason the window is - the web host is created after the launch sequence and
     * can be stopped - and absent while there is no host, which the op reports as a refusal.
     */
    readonly crashWebPane?: ((paneID: string) => { readonly paneID: string; readonly tabID: string } | null) | undefined;
    readonly log: (message: string) => void;
    readonly logError: (message: string, error?: unknown) => void;
}

interface Running {
    readonly socketPath: string;
    readonly server: Server;
    readonly sockets: Set<Socket>;
    /** Put `app.dock.bounce`, `dialog.showMessageBox`, `shell.openExternal` and the two presenters back. */
    readonly restore: () => void;
    readonly log: (message: string) => void;
}

let running: Running | null = null;

function liveWindow(get: () => BrowserWindow | null): BrowserWindow | null {
    const window = get();
    return window !== null && !window.isDestroyed() ? window : null;
}

/**
 * Count bounces, then bounce. The original is still called, because a driver checking #55 wants
 * to see the shell do the real thing, not a stub of it.
 */
function wrapDock(app: App, counters: HarnessCounters): () => void {
    const dock = app.dock;
    if (dock === undefined) return () => {};
    const original = dock.bounce;
    dock.bounce = (type) => {
        counters.recordBounce(type);
        return original.call(dock, type);
    };
    return () => {
        dock.bounce = original;
    };
}

/**
 * Record every `shell.openExternal`, and DO NOT perform it (#83).
 *
 * The opposite choice from `wrapDock`, deliberately. A dock bounce happens inside this app and a
 * driver wants to see the shell do the real thing; an external open leaves the app entirely and
 * launches the user's browser, and a battery of scenarios that pops a browser window onto the
 * machine's screen every time it ⌘-clicks a link is not something anyone can run. So this
 * swallows the call the same way `wrapDialog` swallows an armed message box: the record is
 * complete, the side effect is not performed, and the caller's `Promise<void>` resolves exactly
 * as the real one does. Only ever installed behind `KELPI_HARNESS_SOCKET`: a user's app has no
 * wrapper and opens links for real.
 *
 * `main.ts`'s `openExternally` calls `shell.openExternal(...)` by property, so replacing the
 * property is enough; `defineProperty` is the fallback for an Electron build that ships these as
 * non-writable accessors, since a silently un-wrapped opener would read as "the app opened
 * nothing" and be diagnosed as a product bug.
 */
function wrapExternalOpen(shell: typeof ElectronShell, counters: HarnessCounters): () => void {
    const target = shell as unknown as { openExternal: (url: string, options?: unknown) => Promise<void> };
    const original = target.openExternal;
    const wrapper = async (url: string): Promise<void> => {
        counters.recordExternalOpen(url);
    };
    target.openExternal = wrapper;
    if (target.openExternal !== wrapper) {
        Object.defineProperty(target, 'openExternal', { value: wrapper, configurable: true, writable: true });
    }
    return () => {
        target.openExternal = original;
    };
}

type AnyShowMessageBox = (...args: unknown[]) => Promise<MessageBoxReturnValue>;

/**
 * Record every message box; answer the armed one without showing it.
 *
 * Both `showMessageBox` overloads pass through untouched (`messageBoxSpecFrom` reads whichever
 * was used). An armed answer resolves on the microtask queue, which is the same shape as the
 * real call's promise, so the quit gate's `await` sees no difference between a driver's answer
 * and a user's click.
 */
function wrapDialog(dialog: Dialog, counters: HarnessCounters): () => void {
    const target = dialog as unknown as { showMessageBox: AnyShowMessageBox };
    const original = target.showMessageBox;
    target.showMessageBox = (...args) => {
        const handle = counters.openDialog(messageBoxSpecFrom(args));
        const armed = counters.takeArm();
        if (armed !== null) {
            counters.settleDialog(handle, armed.response);
            return Promise.resolve({ response: armed.response, checkboxChecked: armed.checkboxChecked });
        }
        return original.apply(dialog, args).then((value) => {
            counters.settleDialog(handle, value.response);
            return value;
        });
    };
    return () => {
        target.showMessageBox = original;
    };
}

/**
 * Record every notification the shell posts, and keep posting it (#67).
 *
 * Not a property replacement like the two above, because there is no property: `new
 * Notification(...)` is a class import, which is exactly why the channel could not see a
 * notification at all before this. `./notify-present.ts` is the seam that makes it wrappable, 
 * one module-level function every site calls, and this swaps the presenter behind it and puts
 * the previous one back on `stopHarness`.
 *
 * The site's own handlers are routed THROUGH the record rather than handed to the real
 * notification directly, so `notification-click` fires the same closure the OS would and the
 * record still learns about a close the OS started (a user swiping the banner away). All three
 * are forwarded whether or not the site supplied one: an extra listener on an Electron
 * `Notification` has no observable effect, and the alternative is a record that quietly stops
 * tracking `closed` for the shell's own notices.
 *
 * `quiet` removes exactly one thing: the OS call. The record, the handlers and both ops behave
 * identically, which is what lets a parallel run keep its Notification Centre to itself.
 */
function wrapNotifications(counters: HarnessCounters, quiet: boolean): () => void {
    let original: NotificationPresenter;
    const wrapper: NotificationPresenter = (request, handlers) => {
        const entry = counters.openNotification(request, handlers);
        entry.attach(
            quiet
                ? null
                : original(request, {
                      onClick: () => entry.dispatchClick(),
                      onAction: (index) => entry.dispatchAction(index),
                      onClose: () => entry.dispatchClose()
                  })
        );
        return entry;
    };
    original = setNotificationPresenter(wrapper);
    return () => {
        setNotificationPresenter(original);
    };
}

/** The context menu a driver would see on screen, were it shown. */
interface HeldContextMenu {
    menu: Menu | null;
}

/**
 * Hold every context menu instead of popping it up.
 *
 * Swallowed for the reason `wrapExternalOpen` swallows, and more so: a popup opens at the
 * machine's real pointer and takes its input until somebody dismisses it. The driver reads the
 * rows with `context-menu` and picks one with `context-menu-click`. `show` is for a dev instance,
 * where a person is the one right-clicking.
 */
function wrapContextMenus(held: HeldContextMenu, show: boolean): () => void {
    let original: MenuPresenter;
    const wrapper: MenuPresenter = (menu, popupOptions) => {
        held.menu = menu;
        if (!show) return;
        original(menu, {
            ...popupOptions,
            // Dismissed by hand: it is no longer up.
            callback: () => {
                if (held.menu === menu) held.menu = null;
                popupOptions.callback?.();
            }
        });
    };
    original = setMenuPresenter(wrapper);
    return () => {
        setMenuPresenter(original);
    };
}

function makeSurface(
    options: HarnessOptions,
    counters: HarnessCounters,
    held: HeldContextMenu
): HarnessSurface<MenuItem> {
    const { app, BrowserWindow: Windows, Menu: Menus, mainWindow } = options;
    return {
        platform: process.platform,
        pid: process.pid,
        version: () => app.getVersion(),
        loadClient: options.loadClient,
        menuItems: () => Menus.getApplicationMenu()?.items ?? [],
        contextMenuItems: () => held.menu?.items ?? null,
        closeContextMenu: () => {
            held.menu = null;
        },
        clickItem: (item) => {
            // Exactly the call Electron makes for a menu selection, `menuItem.click(event,
            // focusedWindow, focusedWebContents)`, with the same window a click would get: the
            // focused one, else the main window (closeFocusedPaneOrWindow in main.ts makes the
            // same choice).
            const focused = Windows.getFocusedWindow();
            const target = focused ?? liveWindow(mainWindow);
            (item.click as (...args: unknown[]) => unknown)(undefined, target ?? undefined, focused?.webContents);
        },
        window: (): WindowSnapshot | null => {
            const window = liveWindow(mainWindow);
            if (window === null) return null;
            const bounds = window.getBounds();
            return {
                focused: window.isFocused(),
                visible: window.isVisible(),
                minimized: window.isMinimized(),
                bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
            };
        },
        /*
         * #109: what `focus` means depends on whether this window is ALLOWED to be the key one.
         *
         * A lane window (`--window hidden | offscreen | onscreen`) is built `focusable: false`
         * (`./audit-window.ts` ▸ `auditWindowFocusable`) precisely so the machine's keyboard can
         * never reach it, so `show()` + `focus()` here would be a request AppKit is right to
         * refuse, and, before it was refused, was measured taking the owner's keystrokes into
         * an invisible terminal. In that lane `focus` is the page-level half only: order the
         * frame front without asking for key status, and hand the keyboard to the web contents,
         * which is what CDP input is routed to. The other half, "the page believes it is
         * focused", is CDP focus emulation and belongs to the driver
         * (`scripts/ui-audit/lib/driver.mjs` ▸ `boot`), which is the side holding the session.
         *
         * `isFocused()` is still what comes back, unembellished: in the lane it is false and
         * always will be, and a scenario reading it deserves the truth rather than a flattering
         * `true`. No scenario asserts `focused === true`; the two that assert on this field
         * (`dock-bounce-stop-only`, `notification-shown-and-opened`) assert `focused === false`.
         */
        focus: () => {
            const window = liveWindow(mainWindow);
            if (window === null) return null;
            if (window.isFocusable()) {
                window.show();
                window.focus();
            } else {
                window.showInactive();
                // Not `webContents.focus()`: on macOS that activates the app even for a keyless
                // window. `focusWindowContents` has the measurement.
                focusWindowContents(window);
            }
            return window.isFocused();
        },
        /*
         * `blur` mirrors `focus`. A window that may be key gets a real `BrowserWindow.blur()`.
         *
         * A lane window was never key, so `blur()` alone is a no-op there and used to leave the
         * page focused: `focus` above (and the first paint) set the renderer's page focus with
         * `focusOnWebView()`, which the driver turning CDP focus emulation off cannot clear. So the
         * lane also takes the page focus back with `blurWebView()` (`blurWindowContents` has the
         * measurement), and the page hears a real `blur`, which is what
         * `scripts/ui-audit/resize-lockout.mjs` needs to end a drag whose release went to a web
         * pane. `isFocused()` still comes back false, as before.
         */
        blur: () => {
            const window = liveWindow(mainWindow);
            if (window === null) return null;
            blurWindowContents(window);
            return window.isFocused();
        },
        /*
         * #75's three. Real calls, not simulated events: the behaviour under test is what the
         * shell does when its window actually leaves the screen, and a synthesised event would
         * run the handler while leaving the window (and the views parented to it) where they
         * were.
         *
         * `hide` is `app.hide()` on macOS, because that is what ⌘H IS: `menu.ts`'s
         * `{ role: 'hide' }`, ⌥⌘H's `hideOthers`, and the global hotkey's second press
         * (`main.ts` ▸ `toggleFrontmost`) all end in `app.hide()`. `BrowserWindow.hide()` is a
         * different thing that looks the same from a script and is NOT what a user does; it is
         * also, measured on this Electron, the one that emits no `hide` event at all. Using it
         * here would have made a harness that could not reproduce the bug it was written for.
         */
        hide: () => {
            const window = liveWindow(mainWindow);
            if (window === null) return null;
            if (process.platform === 'darwin') app.hide();
            else window.hide();
            return { visible: window.isVisible(), minimized: window.isMinimized() };
        },
        minimize: () => {
            const window = liveWindow(mainWindow);
            if (window === null) return null;
            window.minimize();
            return { visible: window.isVisible(), minimized: window.isMinimized() };
        },
        restore: () => {
            const window = liveWindow(mainWindow);
            if (window === null) return null;
            // Every direction, in this order, because a caller says "restore" without knowing
            // which of the three states the window is in: the app hidden, the window ordered
            // out, or the window minimised. Each call is a no-op in the states it does not
            // apply to, so `restore` is safe to send unconditionally.
            if (process.platform === 'darwin') app.show();
            if (window.isMinimized()) window.restore();
            if (!window.isVisible()) window.show();
            return { visible: window.isVisible(), minimized: window.isMinimized() };
        },
        ...(options.crashWebPane === undefined ? {} : { crashWebPane: options.crashWebPane }),
        // #109. `readText`/`writeText` with no arguments is the plain-text pasteboard, which is
        // the one `navigator.clipboard` writes and the one every clipboard scenario measures.
        clipboard: {
            read: () => options.clipboard.readText(),
            write: (text) => {
                options.clipboard.writeText(text);
            }
        },
        counters
    };
}

/**
 * Install the wrappers and open the socket. Idempotent: a second call stops the first channel.
 * Only ever reached with `harnessSocketPath(process.env)` non-null; the caller owns that check
 * so the gate has exactly one spelling.
 */
export function startHarness(options: HarnessOptions): void {
    stopHarness();
    const { socketPath, log, logError } = options;
    const counters = new HarnessCounters();
    const restoreDock = wrapDock(options.app, counters);
    const restoreDialog = wrapDialog(options.dialog, counters);
    const restoreExternalOpen = wrapExternalOpen(options.shell, counters);
    const restoreNotifications = wrapNotifications(counters, options.quietNotifications);
    const held: HeldContextMenu = { menu: null };
    const restoreContextMenus = wrapContextMenus(held, options.showMenus);
    const surface = makeSurface(options, counters, held);
    const sockets = new Set<Socket>();

    const server = createServer((socket) => {
        sockets.add(socket);
        socket.setEncoding('utf8');
        const lines = new LineBuffer();
        socket.on('data', (chunk: string | Buffer) => {
            for (const line of lines.push(String(chunk))) {
                // Synchronous end to end, so responses leave in request order per connection.
                const response = respondToLine(line, surface);
                if (!socket.destroyed) socket.write(encodeResponse(response));
            }
        });
        // A driver that disconnects mid-line is not an error of ours.
        socket.on('error', () => {});
        socket.on('close', () => {
            sockets.delete(socket);
        });
    });
    server.on('error', (error) => {
        logError(`harness: cannot listen on ${socketPath}`, error);
    });

    // A stale socket file from a hard-killed run would make `listen` fail with EADDRINUSE even
    // though nothing is behind it; `force` makes a missing file a no-op.
    rmSync(socketPath, { force: true });
    server.listen(socketPath, () => {
        log(`harness: control channel listening on ${socketPath}`);
    });

    running = {
        socketPath,
        server,
        sockets,
        restore: () => {
            restoreContextMenus();
            restoreNotifications();
            restoreExternalOpen();
            restoreDialog();
            restoreDock();
        },
        log
    };
}

/** Close the socket, drop every client, restore the wrapped methods. Safe to call when idle. */
export function stopHarness(): void {
    const current = running;
    if (current === null) return;
    running = null;
    for (const socket of current.sockets) socket.destroy();
    current.sockets.clear();
    current.server.close();
    current.restore();
    rmSync(current.socketPath, { force: true });
    current.log(`harness: control channel closed ${current.socketPath}`);
}
