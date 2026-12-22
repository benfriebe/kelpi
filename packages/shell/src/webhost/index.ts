/**
 * The web-pane host (M6, shell half) — composition root.
 *
 * The daemon owns web-pane *state* and cannot render a page; this is the process that can. It
 * connects to the daemon as an ordinary WS client claiming the `web-pane-host` role
 * (`daemon/src/webpane/HOST_PROTOCOL.md`), mirrors the daemon's pane/tab set onto real
 * `WebContentsView`s, and answers every verb that only exists in a live browser.
 *
 * Wiring, in the order it matters:
 *
 *   holder window ──▶ tab hooks (./tab.ts) ──▶ registry (./registry.ts)
 *                                                   │
 *   pane sessions (./sessions.ts) ─────────────▶ dispatcher (./dispatch.ts)
 *                                                   │
 *                                          WS client (./client.ts)
 *
 * Everything is created eagerly except the holder window, which is built on the first pane so a
 * shell with no web panes never allocates a native window.
 *
 * ## Two places a view can live
 *
 * Every **non-visual** verb works with no window at all: open, navigate, back, forward, reload,
 * url, the whole actuator surface (click, type, the `q-` reads, wait, select, scroll, hover,
 * key), `exec`, `capture` in all five modes, the console pipeline, the element picker, cookies,
 * find and zoom. That is the surface `kelpi-agentic` drives, and it is exercised end-to-end by
 * `packages/shell/scripts/web-smoke.mjs` against the **real Swift CLI**.
 *
 * Views are therefore born in an off-screen holder window (see `./tab.ts` for why one exists at
 * all) and stay there until somebody can see them. When the web UI **running in this shell's
 * own window** reports where it drew a web pane's page area, the daemon forwards it as a
 * `pane-geometry` notify and `./embed.ts` re-parents that pane's active view into the window at
 * those bounds; hiding the pane, switching workspace, closing the window or quitting puts it
 * straight back. Geometry from any other client (a browser, another machine) is ignored — those
 * clients keep drawing the placeholder card, which is why the automation surface is unaffected
 * by all of this.
 *
 * ## A third state: discarded (issue #467)
 *
 * A tab nobody has shown or driven for `web-tab-discard-minutes` (an hour by default) gives its
 * renderer back. The tab asks (`./idle-discard.ts`), this module answers for what only it can
 * see (`mayDiscard`: the pane's placement, a console follower), the page answers for itself
 * (`beforeunload`, `./tab.ts`), and the registry keeps the record in the view's place. Placing
 * the pane (`resolveView` below) or a verb that needs the page (`./dispatch.ts`) rebuilds it.
 */

import { BaseWindow, Menu, screen, type BrowserWindow } from 'electron';
import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { JsonObject } from '@kelpi/protocol';

import type { DaemonLocation } from '../daemon.js';
import { log, logError, warn } from '../log.js';
import { presentContextMenu } from '../menu-present.js';
import { clampInspectPayload, screenshotFileName } from './caps.js';
import { createWebHostClient, type WebHostClient } from './client.js';
import { DEFAULT_DISCARD_MINUTES, discardDelay } from './idle-discard.js';
import { chordCommand, chordLabel, setForwardedKeybindLines, startsHeldGesture } from './keys.js';
import { parkKeyboardDecision, releaseBeforeHide } from './park-keyboard.js';
import { SCREENSHOT_WRITE_ERROR, createVerbDispatcher } from './dispatch.js';
import { createDeferredFocus } from './deferred-focus.js';
import { createEmbedController, type EmbedController } from './embed.js';
import { GEOMETRY_NOTIFY_VERB, cssToDipScale, parsePaneGeometry, type WindowMetrics } from './geometry.js';
import { describeKeyboardOwner, type KeyboardOwner } from './nav-focus.js';
import { createTabRegistry, type TabRegistry } from './registry.js';
import type { TabRestore } from './tab-restore.js';
import { traceFocus } from './view-focus.js';
import { createPaneSessions } from './sessions.js';
import { DEFAULT_VIEWPORT, createTabHooks, type HostTab } from './tab.js';

export interface WebPaneHostOptions {
    readonly location: DaemonLocation;
    /** Reported to the daemon for diagnostics. */
    readonly version?: string | undefined;
    readonly viewport?: { readonly width: number; readonly height: number } | undefined;
    /**
     * The shell window embedded views are placed in, looked up lazily (it is created after the
     * host, can be closed and re-opened, and must never be captured as a stale reference).
     * Absent = a host that only ever runs views off-screen.
     */
    readonly window?: (() => BrowserWindow | null) | undefined;
    /**
     * This shell window's identity, declared to the daemon and repeated by the UI it loads
     * (`?shellWindow=`). Without it the host receives geometry but can never own any of it.
     */
    readonly windowID?: string | undefined;
    /**
     * A page view was just added to the window, which puts it on top of every other child. The
     * corner layer (`../corner-layer-view.ts`) has to stay above the pages, so it re-raises here.
     */
    readonly onViewAttached?: (() => void) | undefined;
    /** Hand an http(s) address to the default browser: the page menu's "Open … in Browser" rows. */
    readonly openExternal?: ((url: string) => void) | undefined;
}

export interface WebPaneHost {
    start(): void;
    stop(): void;
    /** Re-point at a (re)discovered daemon. */
    setLocation(location: DaemonLocation): void;
    readonly registered: boolean;
    /** Live pane count (diagnostics, and the smoke's proof that views were built). */
    readonly paneCount: number;
    /** Panes whose view is currently inside the shell window. */
    readonly embeddedPaneIDs: readonly string[];
    /** Panes this shell parked and still owes a placement to (#75). */
    readonly parkedPaneIDs: readonly string[];
    /**
     * Send every embedded view back to the holder and FORGET where it was: the window is closing
     * or the host is losing its role, so the placements are not ours to restore.
     */
    releaseViews(reason?: string): void;
    /**
     * Send every embedded view back to the holder and REMEMBER where it was (#75): the user hid
     * or minimised the window, and `restoreViews()` puts them back when it comes back.
     */
    parkViews(reason?: string): void;
    /**
     * Put back every view this shell parked (#75). Called on the window's `show` and `restore`.
     *
     * Also the repair for the park no event can undo: a placement that is still parked once the
     * window is live again is one the shell cannot honour from its own books, so the clients are
     * asked to re-state what belongs on screen.
     */
    restoreViews(reason?: string): void;
    /**
     * View ▸ Recover Interface, and the unresponsive watchdog's second strike (#96).
     *
     * Park every view that is on screen, keep and HOLD its placement, and ask every client to
     * re-state what it is drawing. A pane a client still claims comes back within a frame or two
     * of the ask; a placement nobody claims is dropped after a short grace and its view stays in
     * the off-screen holder, which is the outcome the chord exists for.
     *
     * NOT `releaseViews` (what #79 shipped, and the bug): that deletes the placement, and the
     * client's reporter dedupes an identical re-render, so nothing on either side would ever put
     * the page back. NOT `parkViews` either: that refuses to park a window that is visible, which
     * a recovery's window always is.
     *
     * Returns how many views went to the holder.
     */
    recoverViews(reason?: string): number;
    /**
     * Ask every client to re-state its placements, now (#96).
     *
     * The watchdog's second half: a renderer that is not returning to its event loop cannot
     * process the ask `recoverViews` already sent, so the watchdog asks again on `responsive`.
     */
    requestPlacementRestate(reason?: string): void;
    /**
     * Test-only (issue #76): kill the renderer behind a pane's ACTIVE tab, the way macOS does
     * under memory pressure. Returns the tab it killed, or null when the pane has no view.
     *
     * Reached from exactly one place, the harness channel's `crash` op, which is itself gated on
     * `KELPI_HARNESS_SOCKET` (`shell/src/harness.ts` documents the gate). It exists because the
     * only honest way to test a crash recovery is to crash something: CDP's `Page.crash` needs a
     * debugger attached to the pane's own target, which the shell does not expose, and every
     * other route (memory pressure, a GPU restart) is not reproducible in a battery.
     */
    crashPaneRenderer(paneID: string): { readonly paneID: string; readonly tabID: string } | null;
    /** §N30's census: who holds the keyboard in the shell window right now. */
    keyboardOwner(): KeyboardOwner;
    /** Hand the keyboard to `owner` (never at the cost of activating the app). */
    restoreKeyboard(owner: KeyboardOwner): boolean;
}

/**
 * Where a screenshot over the inline budget is spilled. §8.4 pins both the directory (the OS
 * per-app temp dir) and the name (`kelpi-web-capture-<paneID>-<unixts>.png`) because the CLI
 * prints the path and an agent then reads it.
 */
async function spillScreenshot(paneID: string, png: Uint8Array): Promise<string> {
    const file = path.join(os.tmpdir(), screenshotFileName(paneID, Date.now()));
    try {
        await writeFile(file, png);
    } catch (error) {
        // The path is the whole point of the failure message: it is what the agent (or the
        // user) has to go look at. `./dispatch.ts` passes a `failed to write screenshot…`
        // message through to the CLI verbatim.
        throw new Error(`${SCREENSHOT_WRITE_ERROR} to ${file}`, { cause: error });
    }
    return file;
}

export function createWebPaneHost(options: WebPaneHostOptions): WebPaneHost {
    const viewport = options.viewport ?? DEFAULT_VIEWPORT;
    let holder: BaseWindow | null = null;
    let client: WebHostClient | null = null;

    const onError = (error: Error, context: string): void => {
        logError(`web host: ${context}`, error);
    };

    /**
     * The off-screen parent for every tab view. It is never shown and never focused; it exists
     * only so the views have a compositor surface (a parentless `WebContentsView` has no layout,
     * so `innerText`, element rects and screenshots would all be undefined).
     */
    const holderWindow = (): BaseWindow => {
        if (holder !== null && !holder.isDestroyed()) return holder;
        holder = new BaseWindow({
            show: false,
            width: viewport.width,
            height: viewport.height,
            title: 'Kelpi Web Host',
            skipTaskbar: true
        });
        log(`web host holder window created (${String(viewport.width)}×${String(viewport.height)}, never shown)`);
        return holder;
    };

    const sessions = createPaneSessions({ onError });

    /**
     * §N30 — the keyboard census: which widget inside the shell window is the one being typed
     * into right now.
     *
     * Only this module can answer it, because only this module knows about the window and about
     * every other pane's view. `isFocused()` is `RenderWidgetHostViewMac::HasFocus()` on macOS —
     * the window's **first responder**, i.e. where a keystroke would actually go — which is why
     * this and not `document.hasFocus()` is what the guard decides from.
     *
     * With the window INACTIVE every entry reads false (measured; an earlier version of this
     * comment claimed the opposite). That is not a gap: a commit cannot take the keyboard in that
     * state either, so `viewHasKeyboard` is false too and the guard decides nothing.
     *
     * The client's own renderer is checked FIRST and the views second: they are mutually
     * exclusive in practice, and asking the cheap question first keeps the common case to one
     * call.
     */
    const keyboardOwner = (): KeyboardOwner => {
        const window = options.window?.() ?? null;
        const live = window !== null && !window.isDestroyed() && !window.webContents.isDestroyed();
        const clientHasKeyboard = live && window.webContents.isFocused();
        const views: string[] = [];
        let focusedView: string | null = null;
        for (const paneID of registry.paneIDs()) {
            for (const tab of registry.pane(paneID)?.tabs ?? []) {
                const focused = tab.view.hasKeyboardFocus();
                views.push(`${tab.id.slice(0, 8)}=${String(focused)}`);
                if (focused && focusedView === null) focusedView = tab.id;
            }
        }
        // The ingredients, not just the verdict: "nobody has it" and "the client has it" are
        // opposite states that produce the same decision here, and telling them apart from
        // outside the process is otherwise impossible (§N29's lesson about instruments).
        traceFocus(
            `keyboard census: window=${live ? String(window.isFocused()) : 'gone'} ` +
                `client=${String(clientHasKeyboard)} views=[${views.join(' ')}]`
        );
        if (clientHasKeyboard) return { kind: 'client' };
        if (focusedView !== null) return { kind: 'view', tabID: focusedView };
        return { kind: 'none' };
    };

    /**
     * §N30 — give the keyboard back to the owner a commit displaced.
     *
     * **`webContents.focus()`, and NOT `focusOnWebView()`** — the opposite of what this function
     * did when it was written, and the correction matters more than the call:
     * `BrowserWindow.focusOnWebView()` does not move the window's first responder at all. It
     * reaches `RenderWidgetHostImpl::Focus()`, which sets Blink's **page focus** bit and nothing
     * else, so the client's `document.hasFocus()` flips to true while the web view keeps the
     * first responder — and the first responder is where a keystroke actually goes. The handoff
     * would then be invisible to the user's fingers and perfectly visible to any probe that reads
     * `document.hasFocus()`, which is the shape of mistake §N29's post-mortem is about.
     *
     * Measured on this app's own Electron (43.4.0 / Chromium 150) with a plain window and a plain
     * `WebContentsView`, in `docs/audit/n30-verify/electron-focus-api.cjs`:
     *
     *   after view.webContents.focus()  client.isFocused=false view.isFocused=true  client.hasFocus=false page.hasFocus=true
     *   after win.focusOnWebView()      client.isFocused=false view.isFocused=true  client.hasFocus=TRUE  page.hasFocus=true
     *   after win.webContents.focus()   client.isFocused=TRUE  view.isFocused=FALSE client.hasFocus=true  page.hasFocus=FALSE
     *
     * (`webContents.isFocused()` on macOS is `RenderWidgetHostViewMac::HasFocus()` — the first
     * responder. Only the last line is a handoff; the middle one is a bit being set.)
     *
     * The reason `focusOnWebView` was chosen is real but cannot apply here: `WebContents::Focus()`
     * asks its owner window to activate on macOS, which would turn an agent's background
     * navigation into the app taking the user's screen. This runs **only** when the commit
     * actually took the keyboard, and a commit can only take the keyboard while the window is
     * already the key window (measured: with the window inactive every `isFocused()` in the
     * census reads false and no commit ever reports a steal). The `isFocused()` guard below makes
     * that structural fact explicit rather than assumed — a restore that would have to activate
     * the app is refused, and says so in the log.
     */
    const restoreKeyboard = (owner: KeyboardOwner): boolean => {
        if (owner.kind === 'client') {
            const window = options.window?.() ?? null;
            if (window === null || window.isDestroyed() || window.webContents.isDestroyed()) return false;
            try {
                // Never at the cost of an app activation: if this window is not already the one
                // being typed into, there is no keyboard here to give back.
                if (!window.isFocused()) return false;
                window.webContents.focus();
                return true;
            } catch (error) {
                // A window mid-teardown. The keyboard stays where Chromium put it, which is the
                // pre-§N30 behaviour rather than a crash in a focus handler.
                onError(error instanceof Error ? error : new Error(String(error)), 'restore-keyboard');
                return false;
            }
        }
        if (owner.kind === 'view') {
            for (const paneID of registry.paneIDs()) {
                for (const tab of registry.pane(paneID)?.tabs ?? []) {
                    if (tab.id !== owner.tabID) continue;
                    // Through the tab's own WEB-043 verb, so the page it goes back to marks the
                    // handoff as deliberate and its own in-flight load cannot undo it. A parked
                    // view takes it once it is placed (#351), which is still a hand-back.
                    return tab.view.focusView?.() !== 'none';
                }
            }
        }
        return false;
    };

    /**
     * Hand the keyboard back to the client if THIS view is the one holding it (issue #33).
     *
     * Must be called BEFORE whatever is about to take the view off the screen, because both of
     * those operations drop the view's focus themselves and the answer stops being true - see
     * `./park-keyboard.ts` on the two moments this has to run at, and why sampling at only one
     * of them left tab cycling broken.
     */
    const releaseKeyboardIfHeld = (tab: HostTab, reason: string): void => {
        const window = options.window?.() ?? null;
        const viewHeldKeyboard = tab.hasKeyboardFocus();
        const decision = parkKeyboardDecision({
            viewHeldKeyboard,
            windowIsFocused: window !== null && !window.isDestroyed() && window.isFocused()
        });
        if (decision === 'leave') {
            // Logged even when nothing happens: "the view did not have it" and "we never looked"
            // are opposite states that were indistinguishable from outside the process, which is
            // what made the first version of this fix look like it had not run at all.
            traceFocus(`keyboard park (${reason}): held=${String(viewHeldKeyboard)} -> left alone`);
            return;
        }
        const restored = restoreKeyboard({ kind: 'client' });
        log(
            `web pane ${tab.paneID}: ${reason} view held the keyboard; ` +
                `${restored ? 'handed it back to the client' : 'could not hand it back'}`
        );
    };

    /*
     * Issue #351: one slot for the whole host, because the keyboard is one thing. A `focus-view`
     * that reaches a parked view waits here for the placement that brings the view back (the
     * attach hook below); `./deferred-focus.ts` has the rule and every way a claim is dropped.
     */
    const deferredFocus = createDeferredFocus({
        isActiveTab: (paneID, tabID) => registry.activeView(paneID)?.tabID === tabID
    });

    // A keyless test-lane window (`../audit-window.ts`) hands a view the keyboard over CDP, because
    // `webContents.focus()` would activate the app. `./view-focus.ts` ▸ `viewKeyboardRoute`.
    const windowMayBeKey = (): boolean => {
        const window = options.window?.() ?? null;
        return window === null || window.isDestroyed() || window.isFocusable();
    };

    /*
     * #467: `web-tab-discard-minutes`, from the daemon's settings (`client.onDiscardMinutes`).
     * The default holds until the first `welcome` says otherwise, which is a moment after launch
     * and long before any tab has been idle for a minute, let alone an hour.
     */
    let discardMinutes = DEFAULT_DISCARD_MINUTES;
    const currentDiscardDelay = (): number | null => discardDelay(discardMinutes, process.env);
    const describeDiscardDelay = (delay: number | null): string =>
        delay === null ? 'off' : `after ${String(Math.round(delay / 1000))} s unused`;
    log(`web host: discarding unused web tabs ${describeDiscardDelay(currentDiscardDelay())}`);
    /*
     * #467: panes somebody is following the console of (`kelpi web console --follow`, a WS
     * `web-console-subscribe`), from the daemon's `console-follow` notify. A discarded page logs
     * nothing, so a follower would sit on a stream that had silently stopped.
     */
    const consoleFollowed = new Set<string>();

    const hooks = createTabHooks({
        keyboardOwner,
        restoreKeyboard,
        deferredFocus,
        windowMayBeKey,
        discardDelay: currentDiscardDelay,
        /*
         * #467: the half of the rule the tab cannot see. Its pane's placement, whether on screen
         * or one this shell parked and owes back (the window hidden, a recovery): that is the
         * page the person was looking at, and it comes back as it was rather than reloading.
         */
        mayDiscard: (tab) => {
            if (currentDiscardDelay() === null) return false;
            const placement = embed.placementOf(tab.paneID);
            if (placement !== null && placement.view === tab) {
                log(`web pane ${tab.paneID} tab ${tab.tabID}: kept loaded (its placement is held)`);
                return false;
            }
            if (consoleFollowed.has(tab.paneID)) {
                log(`web pane ${tab.paneID} tab ${tab.tabID}: kept loaded (its console is being followed)`);
                return false;
            }
            return true;
        },
        discarded: (tab, record) => {
            // Placed in the moment the page was answering its `beforeunload`: the close went
            // ahead anyway, so the pane gets the rebuilt view at once instead of a hole.
            const wasPlaced = embed.placementOf(tab.paneID)?.view === tab;
            registry.discard(tab.paneID, tab.tabID, record);
            if (wasPlaced) embed.reapply(tab.paneID);
        },
        holder: holderWindow,
        sessionFor: (paneID, isPrivate) => sessions.sessionFor(paneID, isPrivate),
        viewport,
        onError,
        /**
         * §7.3's other half: the chords the web-pane key layer owns are taken from the page and
         * replayed into the shell window's renderer, which is the process that implements them.
         * Without this, clicking a page permanently disables ⌘F / ⌘L / ⌘T for that pane — the
         * page's renderer has keyboard focus and Kelpi's never sees the keystroke.
         */
        forwardChord: (chord) => {
            // NOT `webContents.sendInputEvent`: a synthetic OS key is delivered to whichever
            // widget the browser considers focused, which — by construction, here — is the page
            // that just gave the chord up. It would bounce straight back. The daemon's
            // `menu-request` relay reaches the page in this window directly, and is the same
            // channel the native menu bar already uses.
            //
            // ⌃Tab ends on the ⌃ RELEASE, which the page will never pass on (`holdGestureChords`).
            // Handing the window the keyboard here, while this keydown is still being handled,
            // is what puts that release in the window, whenever it comes.
            if (startsHeldGesture(chord)) {
                const handed = restoreKeyboard({ kind: 'client' });
                if (!handed) warn(`web pane: ${chordLabel(chord)} could not hand the keyboard to the window; its release will not be seen`);
            }
            client?.sendWindowCommand(chordCommand(chord));
        },
        /*
         * A destroyed view must leave the embed controller's books BEFORE Electron tears it
         * down, or the next placement would try to remove a child that no longer exists.
         *
         * #72: and it must leave the WINDOW too, which `forget()` deliberately does not do. The
         * view is still alive at this moment (`createTabHooks.destroy` calls this before
         * `dispose`), so the ordinary detach runs and the view goes back to the holder, where
         * `destroy` then removes it. Without this the view stayed a child of the shell window
         * with no entry in the books, and only its own destruction took it off screen: for a
         * `pane-close` that is immediate, but for the reconcile path it is a dead page sitting
         * over the workspace until Chromium gets round to it.
         */
        beforeDestroy: (tab) => {
            embed.releaseView(tab, 'view-destroyed');
        },
        openExternal: options.openExternal,
        showMenu: (tab, template, at) => {
            const window = options.window?.() ?? null;
            if (window === null || window.isDestroyed()) return;
            // A right-click leaves a browser's page with the keyboard, and Speech and Services act
            // on whoever has it. Not from here when another app is in front, because `focus()` would
            // bring this one forward.
            if (window.isFocused() && !tab.hasKeyboardFocus()) tab.focusView?.();
            const view = tab.contentsView.getBounds();
            presentContextMenu(Menu.buildFromTemplate(template), {
                window,
                ...(at === null ? {} : { x: Math.round(view.x + at.x), y: Math.round(view.y + at.y) })
            });
        },
        events: {
            console: (paneID, tabID, payload) => {
                client?.sendEvent('console', paneID, tabID, {
                    level: payload.level,
                    message: payload.message,
                    url: payload.url,
                    ...(payload.line === undefined ? {} : { line: payload.line }),
                    ...(payload.column === undefined ? {} : { column: payload.column })
                });
            },
            pageState: (paneID, tabID, payload) => {
                client?.sendEvent('page-state', paneID, tabID, {
                    ...(payload.url === undefined ? {} : { url: payload.url }),
                    ...(payload.title === undefined ? {} : { title: payload.title }),
                    ...(payload.status === undefined ? {} : { status: payload.status })
                });
            },
            navState: (paneID, tabID, payload) => {
                // WEB-032/WEB-033: three booleans, deduplicated tab-side, so a chatty page
                // cannot turn the loading bracket into a stream.
                client?.sendEvent('nav-state', paneID, tabID, {
                    loading: payload.loading,
                    can_go_back: payload.canGoBack,
                    can_go_forward: payload.canGoForward
                });
            },
            /**
             * §N29: the user clicked the pane's page. It rides the same `host-event` channel
             * every other unsolicited host fact does — the daemon re-broadcasts it to the client
             * running in THIS shell window, which then runs the focus path a terminal body click
             * runs. No new transport, and no focus decision taken in this process: the shell
             * reports the gesture, the client owns the ring.
             */
            viewFocus: (paneID, tabID) => {
                client?.sendEvent('view-focus', paneID, tabID, {});
            },
            /**
             * #375: a key press in the page. Only the daemon's history listens: it is what makes a
             * tab the user's again after an agent drove it (a click arrives as `view-focus`).
             */
            userInput: (paneID, tabID) => {
                client?.sendEvent('user-input', paneID, tabID, {});
            },
            inspect: (paneID, tabID, payload) => {
                // Clamped, not reshaped: the nonce and the `cancelled` flag travel untouched (the
                // daemon compares the nonce for equality and re-sanitises every other field before
                // it can reach a PTY, §11.6) — this pass only stops a page's multi-megabyte
                // `outerHTML` from crossing the socket to be clamped at the other end.
                client?.sendEvent('inspect', paneID, tabID, clampInspectPayload(payload) as JsonObject);
            },
            batchMarker: (paneID, tabID, payload) => {
                // Intents only (`{id}` badge click, `{commentChanged}`, `{dismiss}`, `{remove}`):
                // small by construction, and the daemon re-validates every field against the
                // batch it owns before anything changes.
                client?.sendEvent('batch-marker', paneID, tabID, payload as JsonObject);
            },
            tabClosed: (paneID, tabID) => {
                // The daemon drops the tab and re-activates the left neighbour; our registry
                // takes the dead view down through the destroy hook, which unhooks it from the
                // embed controller and un-parents it (issue #76: a renderer that dies leaves a
                // live `WebContentsView` covering the pane with nothing in it, and until this
                // it stayed there). When the pane's ONLY tab dies the daemon cannot drop it, so
                // it answers with a rebuild `pane-open` instead and the registry builds a fresh
                // view from the URL it still holds.
                registry.forgetTab(paneID, tabID);
                client?.sendEvent('tab-closed', paneID, tabID, {});
            },
            openTab: (paneID, tabID, request) => {
                // `tabID` is the tab that asked, for the log on the daemon's side; the new tab's
                // id is the daemon's to mint, and it comes back as an ordinary `tab-open`.
                client?.sendEvent('open-tab', paneID, tabID, { url: request.url, active: request.active });
            }
        }
    });

    const registry: TabRegistry<HostTab, TabRestore> = createTabRegistry<HostTab, TabRestore>({
        ...hooks,
        /*
         * A tab switch hides the outgoing view HERE, one notify before the geometry that parks
         * it - and `setVisible(false)` drops that view's keyboard focus itself. Sampling only at
         * the park was therefore always too late: the census said "it does not have it" because
         * hiding had just taken it, and the keyboard was left with nothing. Measured as ⌘⇧]
         * cycling exactly once and then going dead.
         */
        show: releaseBeforeHide(hooks.show, (tab) => {
            releaseKeyboardIfHeld(tab, 'hidden');
        })
        /*
         * #72 wired a `forget` hook here for the tab whose renderer died: dropped from the
         * registry without being destroyed, its view still embedded in the shell window, a dead
         * rectangle eating every click that landed on it. #76 then made `forgetTab` take that
         * view down through the destroy hook instead, and `beforeDestroy` above is the release
         * #72 asked for. So the hook is gone and the requirement is not: one path off the
         * screen, not two.
         */
    });

    /**
     * The shell window's live measurements, or null when there is nothing to embed into: no
     * window, a destroyed one, or one the user hid/minimised (a view placed in a hidden window
     * is invisible anyway, and the holder is where an unseen view belongs).
     */
    const windowMetrics = (): WindowMetrics | null => {
        const window = options.window?.() ?? null;
        if (window === null || window.isDestroyed() || !window.isVisible() || window.isMinimized()) {
            return null;
        }
        const content = window.getContentBounds();
        // `getDisplayMatching` rather than the primary display: dragging the window to a 1×
        // monitor changes the CSS→DIP factor, and the next report has to land correctly there.
        const scaleFactor = screen.getDisplayMatching(window.getBounds()).scaleFactor;
        return { contentWidth: content.width, contentHeight: content.height, scaleFactor };
    };

    const embed: EmbedController<HostTab> = createEmbedController<HostTab>({
        // #467: placing a pane is showing its page, so a discarded tab is rebuilt here.
        resolveView: (paneID, tabID) => registry.restore(paneID, tabID),
        metrics: windowMetrics,
        ...(options.windowID === undefined ? {} : { windowID: options.windowID }),
        hooks: {
            attach: (tab, bounds) => {
                const window = options.window?.() ?? null;
                if (window === null || window.isDestroyed()) return;
                const view = tab.contentsView;
                try {
                    // Removing from the holder first keeps a view from being a child of two
                    // windows for an instant, which Electron tolerates but the books do not.
                    holderWindow().contentView.removeChildView(view);
                } catch {
                    // Not currently in the holder — nothing to undo.
                }
                window.contentView.addChildView(view);
                view.setBounds(bounds);
                tab.setVisible(true);
                try {
                    options.onViewAttached?.();
                } catch (error) {
                    onError(error instanceof Error ? error : new Error(String(error)), 'attach-raise');
                }
                // The pane's rect is the viewport now: a pin left by an automation read while
                // the view was parked is cleared, or the page keeps laying out at 1280×800 and
                // the hole shows its clipped top-left corner at 1× (run-B L2). `setEmbedded`
                // sequences itself behind CDP readiness.
                tab.setEmbedded(true);
                /*
                 * Issue #351: a page that asked for the keyboard while it was parked (every modal
                 * hands back before it unmounts) takes it now, last, with the view in the window
                 * and visible. Guarded on its own: `./embed.ts` rolls a placement back on ANY
                 * throw from this hook, and a focus failure must never turn into a blank pane.
                 */
                try {
                    const outcome = deferredFocus.placed(tab.paneID, tab.tabID, {
                        windowMayBeKey: windowMayBeKey(),
                        windowIsFocused: window.isFocused()
                    });
                    if (outcome === 'focus') tab.focusView?.();
                    else if (outcome !== 'none') {
                        log(`web pane ${tab.paneID}: dropped the keyboard hand-back it was waiting for (${outcome}, tab ${tab.tabID})`);
                    }
                } catch (error) {
                    onError(error instanceof Error ? error : new Error(String(error)), 'attach-focus');
                }
            },
            detach: (tab) => {
                const view = tab.contentsView;
                const window = options.window?.() ?? null;
                /*
                 * Before the re-parent, which drops the view's focus itself. This is the moment
                 * for every park that does NOT go through a tab switch - a hidden pane, a
                 * workspace change, a closing window - where the view is still visible and still
                 * holding the keyboard when it gets here.
                 *
                 * #72: guarded, like every step below it. This hook has ONE job that must happen
                 * whatever else fails - the view leaves the window and goes back to the holder -
                 * and the books are cleared before it runs, so a throw part-way used to leave a
                 * view parented to the window that nothing would ever take off screen again.
                 * Each step reports and continues instead.
                 */
                try {
                    releaseKeyboardIfHeld(tab, 'parked');
                } catch (error) {
                    onError(error instanceof Error ? error : new Error(String(error)), 'detach-keyboard');
                }
                if (window !== null && !window.isDestroyed()) {
                    try {
                        window.contentView.removeChildView(view);
                    } catch {
                        // Already removed (the window is tearing down).
                    }
                }
                /*
                 * The view keeps the SIZE it had on screen (`./viewport-pin.ts`).
                 *
                 * This used to put the view back at the 1280×800 automation viewport, bounds and
                 * emulated metrics both, on every park - and most parks are a menu. A page
                 * resized to 1280 px reflows: one wider than the pane loses its sideways scroll,
                 * media queries flip, resize handlers run; coming back it reflows again and comes
                 * back scrolled somewhere else. Measured: a 1200 px page scrolled to x=300 came
                 * back from a header menu at x=0, the whole page 300 px to the right of the still
                 * frame (issue #12) that had just shown it where it was. The automation viewport
                 * is now applied by the first automation read on the parked view
                 * (`HostTab.pinViewport`, from the dispatcher), so `capture` and friends still
                 * answer against 1280×800 @1× as specified, and a view nobody reads while it is
                 * parked comes back exactly as it left.
                 *
                 * Only the position moves, which does not reflow. The holder is never shown, and
                 * a child that overhangs it is still laid out at its own size, but keeping every
                 * parked view inside the holder's box costs nothing.
                 */
                try {
                    const { width, height } = view.getBounds();
                    view.setBounds({ x: 0, y: 0, width, height });
                } catch (error) {
                    onError(error instanceof Error ? error : new Error(String(error)), 'detach-bounds');
                }
                try {
                    tab.setEmbedded(false);
                } catch (error) {
                    // A CDP call on a tab whose renderer has already gone. The re-parent below
                    // is the part that matters and must not be skipped for it (#72).
                    onError(error instanceof Error ? error : new Error(String(error)), 'detach-embedded');
                }
                holderWindow().contentView.addChildView(view);
            },
            setBounds: (tab, bounds) => {
                tab.contentsView.setBounds(bounds);
            }
        },
        onChange: (event) => {
            const box =
                event.bounds === null
                    ? '-'
                    : `${String(event.bounds.x)},${String(event.bounds.y)} ${String(event.bounds.width)}×${String(event.bounds.height)}`;
            // The live smoke asserts on this line: it is the only externally visible proof that
            // a view moved into the shell window rather than staying in the holder.
            log(
                `web pane ${event.paneID} view ${event.outcome === 'placed' ? 'owner=main' : 'owner=holder'} ` +
                    `bounds=${box} (${event.reason})`
            );
            // #75: this host now holds a placement (or has just parked one), and macOS gives no
            // dependable event for the moment either can change (see the reconciler below).
            // Arming here rather than at each call site means no path added later can forget to.
            watchWindowState();
        },
        onError
    });

    /*
     * ── #75: a park this shell performs is a park this shell undoes ─────────────────
     *
     * Two mechanisms, and the SECOND one is the load-bearing one. That is the opposite of what
     * the issue proposes, and the reason is measurable rather than a preference.
     *
     * Measured on this app's own Electron (43.4.0 / Chromium 150), plain window, in
     * `docs/audit/n75-verify/electron-window-events.cjs`:
     *
     *     win.hide()      no events at all       win.show()     no events at all
     *     win.minimize()  minimize, show, hide   win.restore()  restore, show
     *     app.hide()      hide, and only while the app is actually the active one
     *     app.show()      no events at all
     *
     * So on macOS a hide and an unhide have NO dependable event: `orderOut:` / `orderFront:`
     * post nothing Electron forwards, `NSApplicationDidUnhide` does not reach a window's `show`,
     * and a Space switch, which is the gesture the issue was actually reported for, has no API
     * at all. A restore wired only to `window.on('show')` would pass a unit test and do nothing
     * on the machine it was written for. (It also explains the field reports: the park that bit
     * users is mostly not the `hide` handler but a geometry report landing while `isVisible()`
     * is false, which released with reason `no-window`.)
     *
     *   1. **The events, where they fire.** `main.ts` wires `hide`/`minimize` to `parkViews` and
     *      `show`/`restore` to `restoreViews`, so where macOS does say something the answer
     *      lands in one frame. `refresh()` re-applies each placement against the window's LIVE
     *      metrics, so a window resized or moved to another display while it was away comes
     *      back correctly clamped rather than at the box it left.
     *   2. **A reconciler that looks at the window itself.** While this host holds any
     *      placement at all it re-checks four booleans on a backing-off timer (150 ms after a
     *      change, up to 2 s at rest) and makes the books match: a window that is not usable
     *      parks what is in it, a window that is usable again places back what it parked. No
     *      event, no gesture and no client report is required for either direction.
     *
     * If the window is usable and a placement STILL cannot be honoured (its view is gone, or
     * never existed), the clients are asked to re-state theirs through the daemon's
     * `web-geometry-resync` broadcast (#34's message: the only party that knows where the holes
     * are is the one that drew them). That ask is rate-limited, because a broadcast reaches every
     * attached client and a stuck placement must not become a message per tick.
     */
    const WATCH_MIN_MS = 150;
    const WATCH_MAX_MS = 2_000;
    const RESYNC_MIN_INTERVAL_MS = 5_000;
    let watchTimer: NodeJS.Timeout | null = null;
    let watchDelay = WATCH_MIN_MS;
    let lastResyncAsk = 0;

    /**
     * Is there a window a view could be in right now?
     *
     * Deliberately cheaper than `windowMetrics()`, which also reads the content bounds and asks
     * the screen module which display the frame is on: this runs on a timer, and the expensive
     * question is only worth asking once the cheap one has changed its answer.
     */
    const windowUsable = (): boolean => {
        const window = options.window?.() ?? null;
        return window !== null && !window.isDestroyed() && window.isVisible() && !window.isMinimized();
    };

    /**
     * Ask every client to say again what it is drawing (§3.5.1's broadcast, asked for by this
     * host through §3.5.2's `web-geometry-resync-request`).
     *
     * `force` skips the rate limit, and only #96's recovery passes it. The limit exists because a
     * placement the reconciler cannot honour must not become a message per tick; a person
     * pressing ⌃⌥⌘R twice inside five seconds is the opposite case, and swallowing the second ask
     * would leave every view they just parked in the holder with nothing left to put it back.
     */
    const askClientsToRestate = (reason: string, force = false): void => {
        const now = Date.now();
        if (!force && now - lastResyncAsk < RESYNC_MIN_INTERVAL_MS) return;
        lastResyncAsk = now;
        log(
            `web host asking clients to re-state ${String(embed.parkedPaneIDs.length)} parked placement(s) (${reason})`
        );
        client?.requestGeometryResync();
    };

    /**
     * Re-place everything this shell parked. Safe to call at any time: with nothing parked it
     * does nothing, and on a window that is still away it leaves the books exactly as they are.
     */
    const restoreParkedViews = (reason: string): void => {
        /*
         * #96: the one park this function is not allowed to undo, stated where the reconciler
         * would otherwise undo it.
         *
         * Recover Interface (and the watchdog's second strike) park every view HELD and ask the
         * clients to re-state. Between the ask and the answers the window is perfectly usable, so
         * without this the reconciler would fire 150 ms later and put everything back out of the
         * shell's own books - including the leaked placement the chord exists to shed, which is
         * the only one that would NOT be re-stated. The rule, and it is written down in
         * HOST_PROTOCOL.md §3.5.4 too:
         *
         *     a held park is undone by the pane's own client re-stating its geometry, by nothing
         *     else, and what is still held when the grace expires is dropped.
         *
         * `embed.refresh()` skips held placements as well, which is what covers the other callers
         * (a tab switch landing inside the grace). Discounting them HERE is what stops the
         * reconciler waking on a set it is not allowed to move, and what keeps its log line
         * honest about the ones it can.
         */
        const held = embed.heldPaneIDs.length;
        const waiting = embed.parkedPaneIDs.length - held;
        if (waiting <= 0) return;
        if (!windowUsable()) {
            watchWindowState();
            return;
        }
        embed.refresh();
        const stillParked = embed.parkedPaneIDs.length - embed.heldPaneIDs.length;
        log(
            `web host restoring ${String(waiting)} parked view(s) (${reason}): ` +
                `${String(waiting - stillParked)} placed, ${String(stillParked)} still parked` +
                (held === 0 ? '' : `, ${String(held)} held for a client re-statement`)
        );
        if (stillParked > 0) askClientsToRestate(reason);
        watchWindowState();
    };

    /**
     * Take every placed view back to the holder, keeping the placement (#75).
     *
     * The window's own state decides, not the event that called this. Measured on this Electron:
     * `win.minimize()` emits `minimize`, `show` AND `hide`, and a `hide` can arrive tens of
     * milliseconds AFTER the matching `restore` (observed at 20 ms in
     * `scripts/ui-audit/web-view-restore.mjs`'s own run). Acting on that event alone parks every
     * web pane's view while the window is sitting there perfectly visible - which is the shipped
     * bug by a third route, since `releaseViews` used to delete the placement. Events are hints
     * here; `windowUsable()` is the truth.
     */
    const parkPlacedViews = (reason: string): void => {
        if (embed.embeddedPaneIDs.length === 0) return;
        if (windowUsable()) {
            log(`web host ignoring a ${reason} park: the window is visible and not minimised`);
            watchWindowState();
            return;
        }
        log(`web host parking ${String(embed.embeddedPaneIDs.length)} view(s) (${reason})`);
        embed.parkAll(reason);
    };

    /*
     * ── #96: Recover Interface, and what the shell owes afterwards ──────────────────
     *
     * View ▸ Recover Interface (⌃⌥⌘R) and the unresponsive watchdog's second strike both take
     * every native view off screen, because a `WebContentsView` sitting over a window whose
     * renderer is not answering swallows every click aimed at the chrome underneath, and there
     * is no other way back (#79). What #79 shipped was `releaseViews`, the FORGETTING release,
     * and that is the bug this replaces: the placements went with the views, the client still
     * believed every pane was placed so its reporter (Rule 1) had nothing to say, and every web
     * pane stayed an empty hole until a workspace switch produced a fresh report. The user's
     * words: "pressing the recover interface button caused the web pane to go blank, and was
     * only recovered by going in and out of the workspace."
     *
     * The end state a recovery should reach is not "everything back where the shell remembers
     * it" - that is a hide's end state (#75), and a recovery is a request to stop trusting the
     * shell's memory. It is:
     *
     *     every view a client still claims, back on screen; every view no client claims, parked.
     *
     * So: park with the placements KEPT and HELD (`parkAllHeld`, which the reconciler and
     * `refresh()` both leave alone), ask every client to re-state through §3.5.1's broadcast,
     * and drop whatever is still held when the grace expires. A claimed pane is re-placed by its
     * own client's report within a frame or two of the ask; a leaked one - a placement this shell
     * is holding for a pane nobody draws any more, which is exactly the state a person reaching
     * for "recover" is trying to shed - is never re-stated and stays in the holder.
     *
     * `restoreViews` (the other end #75 offers) would be the smaller change and the wrong one:
     * it re-places out of these books, so the leaked view comes back with the rest and the chord
     * recovers nothing.
     *
     * Two seconds, the same grace the reconnect sweep allows itself, and for the same reason: it
     * is a round trip through the daemon and back, not a human interval.
     */
    const RECOVERY_GRACE_MS = 2_000;
    let recoveryTimer: NodeJS.Timeout | null = null;

    const recoverPlacedViews = (reason: string): number => {
        const held = embed.parkAllHeld(reason);
        log(
            `web host recovery parked ${String(held.length)} view(s) (${reason}); ` +
                `asking every client to re-state, ${String(RECOVERY_GRACE_MS)} ms of grace`
        );
        // Forced past the rate limit: this ask is the only thing that will put those views back,
        // so a second press inside five seconds must not be swallowed.
        askClientsToRestate(reason, true);
        if (recoveryTimer !== null) clearTimeout(recoveryTimer);
        recoveryTimer = setTimeout(() => {
            recoveryTimer = null;
            const dropped = embed.releaseHeld(`unclaimed-after-${reason}`);
            log(
                dropped.length === 0
                    ? `web host: every view the ${reason} parked was re-stated by its client`
                    : `web host dropped ${String(dropped.length)} placement(s) no client re-stated ` +
                      `after the ${reason}; those views stay parked`
            );
        }, RECOVERY_GRACE_MS);
        recoveryTimer.unref?.();
        watchWindowState();
        return held.length;
    };

    /*
     * ── #72: a hide issued while the host slot was empty ────────────────────────────
     *
     * Three correct behaviours compose into a wrong one. The daemon drops geometry while no
     * host is attached (`webpane/service.ts` ▸ `notifyGeometry`), including `visible:false`.
     * This host keeps its views across a socket drop, deliberately, because that is what makes
     * live pages survive a `kelpid` restart - but "keeps them" means keeps them ON SCREEN. And
     * the client cannot re-state a hide even if asked: `reassert()` re-sends only placements
     * (#34's safety rule), and its `hide()` deletes the entry outright, so by the time the host
     * is back there is no record on the client that the pane was ever placed.
     *
     * Net: after the host re-registers it holds a placement no party still believes in, and
     * nothing will contradict it until that pane's geometry changes for some unrelated reason.
     *
     * **Confirm or drop, rather than drop and wait to be told.** On re-registration every
     * placement is flagged unconfirmed; the daemon's `web-geometry-resync` broadcast (#34) makes
     * the clients re-state what they are drawing within a frame or two, and any report about a
     * pane clears its flag. What is still unconfirmed after a short grace was a claim nobody
     * makes any more, and it goes.
     *
     * The issue proposes parking everything up front and letting the re-statements put back what
     * belongs. That is the same idea one step cruder, and it is the shape #12 was about: every
     * web pane's page would blink out and back on EVERY host reconnect, which is precisely the
     * hole-flicker the issue rejects the daemon-side version for. Confirming instead means the
     * common case (every pane still on screen) moves nothing at all: the re-statements arrive,
     * `apply()` sees identical bounds and does nothing, and the sweep finds nothing to drop.
     * #75's parked flag is the wrong tool here for a related reason: a park with memory is a
     * claim the shell WILL restore, and on re-registration the point is to stop claiming.
     */
    const CLAIM_GRACE_MS = 2_000;
    let claimTimer: NodeJS.Timeout | null = null;

    const sweepUnclaimedPlacements = (): void => {
        const held = embed.markUnconfirmed();
        if (held === 0) return;
        log(
            `web host holding ${String(held)} placement(s) across the reconnect; ` +
                `${String(CLAIM_GRACE_MS)} ms for the clients to re-state them`
        );
        if (claimTimer !== null) clearTimeout(claimTimer);
        claimTimer = setTimeout(() => {
            claimTimer = null;
            const dropped = embed.releaseUnconfirmed('unclaimed-after-reconnect');
            log(
                dropped.length === 0
                    ? 'web host: every placement was re-stated after the reconnect'
                    : `web host dropped ${String(dropped.length)} placement(s) no client re-stated after the reconnect`
            );
        }, CLAIM_GRACE_MS);
        claimTimer.unref?.();
    };

    /**
     * The reconciler. Runs only while this host holds a placement, so a shell with no web panes
     * never arms a timer at all, and backs off to two seconds once the state stops changing.
     */
    function watchWindowState(): void {
        if (watchTimer !== null) return;
        if (embed.embeddedPaneIDs.length === 0 && embed.parkedPaneIDs.length === 0) {
            watchDelay = WATCH_MIN_MS;
            return;
        }
        watchTimer = setTimeout(() => {
            watchTimer = null;
            const before = `${String(embed.embeddedPaneIDs.length)}/${String(embed.parkedPaneIDs.length)}`;
            if (windowUsable()) restoreParkedViews('window-usable-again');
            else parkPlacedViews('window-not-visible');
            const after = `${String(embed.embeddedPaneIDs.length)}/${String(embed.parkedPaneIDs.length)}`;
            // Fast again after any change, slower while nothing is happening: a window can stay
            // hidden for hours, and a tick that finds nothing has still woken the process.
            watchDelay = before === after ? Math.min(WATCH_MAX_MS, Math.round(watchDelay * 1.5)) : WATCH_MIN_MS;
            watchWindowState();
        }, watchDelay);
        watchTimer.unref?.();
    }

    const dispatcher = createVerbDispatcher<HostTab>({
        registry,
        // The client's ring has left every web pane in this window (issue #33). A page still
        // waiting to take the keyboard once placed (#351) loses that claim here, and only here:
        // `restoreKeyboard` itself also runs for parks and the ⌃Tab relay, which must not end it.
        restoreClientKeyboard: ({ ringLeft }) => {
            deferredFocus.cancel();
            const restored = restoreKeyboard({ kind: 'client' });
            /*
             * #264's candidate: refused because this window is not the active one, so a page
             * keeps the window's first responder across the reactivation and the first ⌘V goes
             * to it. Kept and replayed when the window is focused (`restoreViews` below), unless
             * a press into a page or a focus-view speaks for the keyboard first. Only for the
             * ring leaving the web panes (a plugin action's or ⌘L's blur is about that moment
             * only), and only for a window that can be key: a lane is never focused or reactivated.
             */
            const window = options.window?.() ?? null;
            if (ringLeft && !restored && windowMayBeKey() && window !== null && !window.isDestroyed() && !window.isFocused()) {
                deferredFocus.deferClient();
                log('web host: the client asked for the keyboard while the window was inactive; it takes it when the window is focused');
            }
            return restored;
        },
        storage: sessions.storage,
        writeScreenshot: spillScreenshot,
        /**
         * Issue #12 — where the view actually sits, in the client's own units.
         *
         * The poster is a photograph of the placed view, and the client has to lay it out on
         * exactly that box. `viewBounds` rounded and clamped every edge to get there, so the
         * client cannot re-derive it from the rect it measured; this hands back the placement
         * itself plus the factor that turns those DIP numbers back into the CSS pixels the
         * client laid out in (the inverse of `cssToDipScale`, i.e. of the page zoom).
         */
        viewPlacement: (paneID) => {
            const placed = embed.placementOf(paneID);
            if (placed === null) return null;
            const metrics = windowMetrics();
            if (metrics === null) return null;
            /*
             * Both halves of the conversion have to be from the SAME moment. The client's
             * `devicePixelRatio` is whatever its last report carried; the window's `scaleFactor`
             * is read now. Drag the window from a retina panel to a 1× one while a menu is open
             * and multiplying one by the other gives a factor that was never true — so the
             * placement's own scale factor is compared with the live one and the box is withheld
             * when they disagree. The client then falls back to the ring gutter, which is right
             * at any scale.
             */
            if (placed.scaleFactor !== metrics.scaleFactor) return null;
            const scale = cssToDipScale(placed.geometry.devicePixelRatio, metrics.scaleFactor);
            if (!Number.isFinite(scale) || scale <= 0) return null;
            return { bounds: placed.bounds, cssScale: 1 / scale };
        },
        onError
    });

    /** Session bookkeeping the dispatcher does not own (partitions are this module's problem). */
    const notify = (verb: string, args: JsonObject): void => {
        // Geometry is placement, not pane state: it never reaches the dispatcher (which would
        // rightly call it an unknown verb) and it never touches the registry.
        if (verb === GEOMETRY_NOTIFY_VERB) {
            const geometry = parsePaneGeometry(args);
            if (geometry !== null) embed.apply(geometry);
            return;
        }
        const paneID = typeof args['paneID'] === 'string' ? args['paneID'] : '';
        // #467: who is following a pane's console. Host bookkeeping only, like geometry.
        if (verb === 'console-follow') {
            if (paneID === '') return;
            if (args['following'] !== true) {
                consoleFollowed.delete(paneID);
                return;
            }
            consoleFollowed.add(paneID);
            // A follower wants the pane's pages running, and one that starts after they were
            // discarded would otherwise watch a stream nothing writes to.
            const discarded = registry.tabIDs(paneID).filter((tabID) => registry.discarded(paneID, tabID) !== null);
            if (discarded.length > 0) {
                log(`web pane ${paneID}: its console is being followed; restoring ${String(discarded.length)} discarded tab(s)`);
                for (const tabID of discarded) registry.restore(paneID, tabID);
            }
            return;
        }
        if (verb === 'pane-close' && paneID !== '') consoleFollowed.delete(paneID);
        // A private flip changes the partition, and the partition is sealed into the views —
        // dropping the handle first is what makes the rebuilt views land on the new store.
        if (verb === 'pane-set-private' && paneID !== '') sessions.forget(paneID);
        if (verb === 'pane-close' && paneID !== '') embed.forgetPane(paneID, 'pane-closed');
        dispatcher.notify(verb, args);
        if (verb === 'pane-close' && paneID !== '') sessions.forget(paneID);
        // A tab-level change moves which view is the active one; re-apply the last geometry so
        // the window shows the tab the daemon just selected, without waiting for the client's
        // next report (they race, and the loser must not leave the wrong page on screen).
        if (verb === 'tab-open' || verb === 'tab-select' || verb === 'tab-close' || verb === 'pane-open') {
            embed.refresh();
        }
        /*
         * Issue #76, and the step `refresh()` above cannot take.
         *
         * A `pane-open` for a pane the host already knows is the daemon asking for a REBUILD:
         * the pane's renderer died, its view was destroyed and `embed.forget` took the
         * placement with it, so `refresh()` walks straight past a pane that is no longer in its
         * books. The client will not help either - the page hole never moved, and the geometry
         * reporter drops a report identical to the last one it sent - so without this the
         * rebuilt view loads its URL in the off-screen holder and the user still sees nothing.
         *
         * `reapply` is a no-op for a pane that IS placed (a plain re-announce on host
         * registration, where the client's own resync is the right source) and for one with no
         * remembered rect (a pane being created now, whose first report has not arrived).
         */
        if (verb === 'pane-open' && paneID !== '') embed.reapply(paneID);
    };

    client = createWebHostClient({
        location: options.location,
        name: 'kelpi-shell',
        version: options.version ?? '0.0.0',
        // Declared at registration so the daemon can tell this window's geometry reports from
        // any other client's (HOST_PROTOCOL §1 + §3.5).
        ...(options.windowID === undefined ? {} : { windowID: options.windowID }),
        call: (verb, args) => {
            if (verb === 'pane-close' || verb === 'pane-set-private') {
                // Keep the session bookkeeping identical whichever framing the daemon uses.
                notify(verb, args);
                return Promise.resolve({ ok: true });
            }
            return dispatcher.call(verb, args);
        },
        notify,
        /**
         * Issue #33: the chord relay's claimed set follows the user's `keybind` lines.
         *
         * `./keys.ts` holds the set as module state and starts it at the shipped defaults, so
         * this is a refresh rather than an initialisation - a view created before the handshake
         * lands still forwards the standard chords, and a rebind applied while the app is
         * running reaches the relay on the `settings-changed` that carries it.
         */
        onKeybindLines: (lines) => {
            setForwardedKeybindLines(lines);
        },
        /** #467: the discard setting, on every (re)connect and every config write. */
        onDiscardMinutes: (minutes) => {
            if (minutes === discardMinutes) return;
            discardMinutes = minutes;
            const delay = currentDiscardDelay();
            log(`web host: discarding unused web tabs ${describeDiscardDelay(delay)}`);
            for (const paneID of registry.paneIDs()) {
                for (const tab of registry.pane(paneID)?.tabs ?? []) tab.view.setDiscardDelay(delay);
            }
        },
        onRegistered: (hostID, superseded) => {
            log(`web host ready (${hostID}${superseded ? ', took over' : ''}) — waiting for pane-open replay`);
            // #467: the daemon replays its followed panes after the panes themselves; one that
            // restarted has none of the followers this host last heard about.
            consoleFollowed.clear();
            sweepUnclaimedPlacements();
        },
        onRevoked: (reason) => {
            if (reason === 'disconnected') {
                // Keep the views: the daemon replays `pane-open` on the next registration and
                // the registry reconciles in place, so live pages survive a daemon restart.
                warn('web host disconnected; keeping live views for the reconnect');
                return;
            }
            // Superseded / shutdown / unregistered: another host (or nobody) owns these panes
            // now. Two shells driving the same pages would double every console line.
            log(`web host releasing ${String(registry.paneIDs().length)} pane(s) (${reason})`);
            embed.releaseAll(reason);
            for (const paneID of registry.paneIDs()) sessions.forget(paneID);
            registry.dispose();
        }
    });

    return {
        start(): void {
            client?.start();
        },
        stop(): void {
            client?.stop();
            if (watchTimer !== null) {
                clearTimeout(watchTimer);
                watchTimer = null;
            }
            if (claimTimer !== null) {
                clearTimeout(claimTimer);
                claimTimer = null;
            }
            if (recoveryTimer !== null) {
                clearTimeout(recoveryTimer);
                recoveryTimer = null;
            }
            embed.releaseAll('host-stopped');
            for (const paneID of registry.paneIDs()) sessions.forget(paneID);
            registry.dispose();
            if (holder !== null && !holder.isDestroyed()) holder.destroy();
            holder = null;
        },
        setLocation(next: DaemonLocation): void {
            client?.setLocation(next);
        },
        get registered(): boolean {
            return client?.registered ?? false;
        },
        get paneCount(): number {
            return registry.paneIDs().length;
        },
        get embeddedPaneIDs(): readonly string[] {
            return embed.embeddedPaneIDs;
        },
        get parkedPaneIDs(): readonly string[] {
            return embed.parkedPaneIDs;
        },
        releaseViews(reason = 'window-closed'): void {
            // The views outlive the window: put them back in the holder so every automation
            // verb keeps working while there is nothing to look at. The placements go with it:
            // a window that closed is not one this shell can put anything back into, and the
            // next window's client reports for itself.
            embed.releaseAll(reason);
        },
        parkViews(reason = 'window-hidden'): void {
            parkPlacedViews(reason);
        },
        restoreViews(reason = 'window-shown'): void {
            restoreParkedViews(reason);
            if (reason !== 'window-focused') return;
            /*
             * #264: who has the keyboard as the window comes back, whenever it is not the client
             * (a page, or nobody), or there is a hand-back to replay. A ⌘V a page swallows never
             * reaches the client, so the client's own paste warnings cannot see that case; this
             * line is how the next report answers it. The ordinary activation stays out of the log.
             */
            const owner = keyboardOwner();
            const replay = deferredFocus.windowFocused();
            if (owner.kind !== 'client' || replay) {
                log(`web host: window focused; keyboard with ${describeKeyboardOwner(owner)}${replay ? '; replaying the client hand-back' : ''}`);
            }
            if (!replay) return;
            const restored = restoreKeyboard({ kind: 'client' });
            log(`web host: handed the client the keyboard it asked for while the window was inactive (${restored ? 'done' : 'refused'})`);
        },
        recoverViews(reason = 'recover-interface'): number {
            return recoverPlacedViews(reason);
        },
        requestPlacementRestate(reason = 'restate'): void {
            askClientsToRestate(reason, true);
        },
        crashPaneRenderer(paneID: string): { paneID: string; tabID: string } | null {
            const tabID = registry.activeTabID(paneID);
            const tab = tabID === null ? null : registry.view(paneID, tabID);
            if (tab === null || tabID === null) return null;
            const contents = tab.contentsView.webContents;
            if (contents.isDestroyed()) return null;
            log(`web pane ${paneID} tab ${tabID}: harness crash requested`);
            // One tick later, not inline: the kill starts a teardown that runs back through
            // `render-process-gone` into `forgetTab` and the destroy hook, and the harness
            // answers its socket synchronously. Deferring keeps the driver's reply ahead of the
            // recovery it is about to watch for, instead of racing a socket write against it.
            setImmediate(() => {
                try {
                    if (!contents.isDestroyed()) contents.forcefullyCrashRenderer();
                } catch (error) {
                    onError(error instanceof Error ? error : new Error(String(error)), 'harness-crash');
                }
            });
            return { paneID, tabID };
        },
        keyboardOwner,
        restoreKeyboard
    };
}
