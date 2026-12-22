/**
 * One web-pane tab: an Electron `WebContentsView` plus its CDP session.
 *
 * This is the only module in the host that touches Electron, and it is where every "port note"
 * in `docs/web-pane.md` lands:
 *
 *   - **Injection** is `Page.addScriptToEvaluateOnNewDocument`, which runs in *all* frames, so
 *     the scripts carry their own `window !== window.top` guards (`./scripts.ts`). The same
 *     sources are also evaluated once against the *current* document, because
 *     `addScriptToEvaluateOnNewDocument` only applies to documents created after the call.
 *   - **Host↔page messaging** is `Runtime.addBinding('kelpiPost')` + the bridge shim, and the
 *     main-frame check the Swift host got for free from `WKScriptMessage.frameInfo` is
 *     reconstructed here from `Runtime.executionContextCreated` (context → frame) plus
 *     `Page.frameNavigated` (which frame is the main one).
 *   - **Evaluation** is `Runtime.evaluate {awaitPromise:true, returnByValue:true}` — `__kelpiAct.wait`
 *     returns a Promise and a plain evaluate would serialise it as `{}` (§8.2's bug class).
 *   - **Console** is the CDP branch (`Runtime.consoleAPICalled` / `exceptionThrown`,
 *     `Log.entryAdded`, `Network.loadingFailed` / `responseReceived`) formatted by
 *     `./console-format.ts` into the spec's own message strings. The tab's own session covers
 *     the top document and every frame that shares its renderer; **out-of-process frames have
 *     their own CDP target**, so `./frames.ts` auto-attaches to them and funnels their lines
 *     into the same sink with the same tab attribution (WEB-073, the `forMainFrameOnly:false`
 *     flag's job in the Swift host).
 *   - **Background tabs keep running JS** (`backgroundThrottling: false`): agents race a `wait`
 *     in one tab while another is the visible one. A tab that was on screen and has been parked
 *     for a minute is put to sleep so it gives its GPU memory back, and its timers still run at
 *     full speed (`./park-sleep.ts`, issue #466).
 *   - **A tab nobody has shown or driven for an hour is discarded** (issue #467): its history is
 *     saved, its view closed, and the registry rebuilds it from that record when it is next
 *     shown or driven (`./idle-discard.ts` decides when, `./tab-restore.ts` how it comes back).
 *   - **`did-fail-load` ignores `-3` (ERR_ABORTED)**: a navigation the user (or a redirect)
 *     replaced is not a failure, and WKWebView never surfaced those either.
 *
 * ## v1 is an automation surface, not a rendered pane
 *
 * The views are created **hidden**: they are parented to an off-screen holder window that is
 * never shown, sized to a fixed viewport, so every non-visual verb (`navigate`, `capture`,
 * `exec`, the whole actuator surface) works against the real engine while the client still draws
 * a placeholder card for web panes. Visual embedding — re-parenting these same views into the
 * main window at the pane's rect — is the documented follow-up and touches nothing below except
 * `setBounds` / which window owns the view.
 *
 * The holder window is what gives the views a place to live; `Emulation.setDeviceMetricsOverride`
 * then pins their viewport for automation reads (`./viewport-pin.ts` - lazily, because a pin is
 * a reflow and most parks are a menu), so layout (`innerText`, `getBoundingClientRect`) and
 * screenshots are the same 1280×800 regardless of the holder. Measured on Electron 43/macOS: a
 * view in a window that is never shown still lays out and still screenshots, including while it
 * is the hidden background tab of a pane - which is the whole premise of the headless surface.
 *
 * ## `webSecurity` stays ON
 *
 * The spec asks for a deliberate decision (port notes, "file:// loading"). We keep
 * `webSecurity: true`: Chromium already lets a `file://` document load *sibling subresources*
 * (`<img>`, `<script>`, `<link>`), which is the feature the spec cares about, so disabling web
 * security would buy only `fetch`/`XHR` between local files — at the cost of turning every page
 * an agent visits into a same-origin-free environment. The narrow gap (a local page that
 * `fetch()`es a sibling file) is a documented limitation, not an accident.
 */

import {
    WebContentsView,
    clipboard,
    type BaseWindow,
    type ContextMenuParams,
    type MenuItemConstructorOptions,
    type Session,
    type WebContents,
    type WebFrameMain
} from 'electron';

import { log, warn } from '../log.js';
import {
    formatConsoleApiCall,
    formatErrorResponse,
    formatExceptionThrown,
    formatLoadingFailed,
    formatLogEntry,
    type ConsoleLinePayload,
    type ExceptionDetails,
    type LogEntry,
    type NetworkRequestInfo,
    type RemoteObject
} from './console-format.js';
import { POSTER_JPEG_QUALITY } from './caps.js';
import { clampZoom, type EvalOutcome, type FocusViewOutcome, type TabController } from './dispatch.js';
import type { DeferredFocus } from './deferred-focus.js';
import { isWebErrorPageURL, reportedTabURL, webErrorPageDataURL } from './error-page.js';
import { createFrameSessions, type FrameSessions } from './frames.js';
import { createIdleDiscard, type IdleDiscard } from './idle-discard.js';
import type { CreateTabInput, DestroyReason, DiscardedTab } from './registry.js';
import { chordLabel, forwardedChord, type ChordInput, type ForwardedChord } from './keys.js';
import {
    downloadReferrer,
    mediaActionScript,
    pageMenuLogLine,
    pageMenuTargets,
    pageMenuTemplate
} from './page-menu.js';
import { createParkSleep, parkedTabSleepDelay, type ParkSleep, type ParkWakeReason } from './park-sleep.js';
import { restorePlan, type RestorePlan, type TabRestore } from './tab-restore.js';
import {
    BATCH_MARKER_CHANNEL,
    BINDING_NAME,
    INSPECT_CHANNEL,
    injectedScriptSources
} from './scripts.js';
import {
    createNavFocusGuard,
    describeKeyboardOwner,
    type KeyboardOwner,
    type NavFocusGuard
} from './nav-focus.js';
import {
    createViewFocusGate,
    isKeyPressInput,
    traceFocus,
    viewKeyboardRoute,
    type ViewFocusGate,
    type ViewFocusGateOptions
} from './view-focus.js';
import { viewportPinAction, type ViewportPinEvent } from './viewport-pin.js';
import { tabRequestForWindowOpen, type TabOpenRequest } from './window-open.js';

/** The viewport every tab is laid out at, so captures do not depend on the holder window. */
export const DEFAULT_VIEWPORT = { width: 1280, height: 800 } as const;

/** In-flight `Network.requestWillBeSent` records; bounded so a chatty page cannot grow it. */
const REQUEST_CACHE_LIMIT = 512;

/**
 * `Network.enable` with no response-body buffers. Left at its defaults, Chromium keeps up to
 * 200 MB of response bodies per document in the page's renderer, for `Network.getResponseBody`.
 * This tab only reads the Network EVENTS (the console's failed-resource lines) and never asks
 * for a body, so a buffer is all cost: a GitHub tab left open for days fills it. Measured on
 * Electron 43.4 with a page that fetched 300 MB of JSON: the renderer settled at 18 MB with no
 * debugger, 229 MB after a bare `Network.enable`, and 21 MB with these.
 */
const NETWORK_ENABLE_PARAMS = { maxTotalBufferSize: 0, maxResourceBufferSize: 0 } as const;

/**
 * #467: how long a verb on a just-restored tab waits for the restored page to finish loading
 * before it runs anyway. Under the daemon's 5 s `actuate` budget, so a click on a slow page
 * still gets a reply of its own rather than a timeout.
 */
const RESTORE_SETTLE_MS = 4_000;

/**
 * #467: how long a page gets to answer its `beforeunload` before a discard gives up and leaves it
 * loaded. A page answers within a millisecond (measured); this is for a renderer stuck in a loop.
 */
const DISCARD_ANSWER_MS = 10_000;

/** #467: what the registry keeps for a discarded tab (`./tab-restore.ts`). */
export type TabDiscardRecord = DiscardedTab<TabRestore>;

/** Host → daemon events this tab produces (`host-event` payloads, HOST_PROTOCOL §4). */
export interface TabEventSink {
    console(paneID: string, tabID: string, payload: ConsoleLinePayload): void;
    /**
     * `status` is the committed document's HTTP code, on `did-navigate` only (-1 when the load
     * was not HTTP). It marks the commit, and lets history keep error pages out (#375).
     */
    pageState(paneID: string, tabID: string, payload: { url?: string; title?: string; status?: number }): void;
    /**
     * WEB-032/WEB-033: the tab's live loading + history state.
     *
     * Chromium exposes no `estimatedProgress` (the KVO property the Swift progress strip bound
     * its width to), so what the host can honestly report is the *bracket* —
     * `did-start-loading` opens it, `did-stop-loading` closes it — and the client draws the
     * documented approximation (an indeterminate strip) between the two.
     * `canGoBack`/`canGoForward` ride the same event because they change at the same moments
     * and the chrome needs them to dim its nav buttons.
     */
    navState(
        paneID: string,
        tabID: string,
        payload: { loading: boolean; canGoBack: boolean; canGoForward: boolean }
    ): void;
    /**
     * §N29: the user clicked (or otherwise gave keyboard focus to) this tab's PAGE.
     *
     * The page is a native view over the client's renderer, so this is the only way the client
     * can learn about a click inside it. The two focus sources that are NOT the user — the
     * shell's own WEB-043 handoff, and a navigation committing (which takes the keyboard and
     * fires `focus` twice) — are filtered out before this fires (`./view-focus.ts`).
     */
    viewFocus(paneID: string, tabID: string): void;
    /** #375: the user pressed a key in this tab's page, so the tab is theirs for history. */
    userInput(paneID: string, tabID: string): void;
    inspect(paneID: string, tabID: string, payload: Record<string, unknown>): void;
    /**
     * §7.3: a batch badge was clicked, a popover comment was typed, or its Done/Remove was
     * pressed. The daemon owns the batch, so these are intents, not state.
     */
    batchMarker(paneID: string, tabID: string, payload: Record<string, unknown>): void;
    /** The tab went away on its own (`window.close()`, a crashed renderer). */
    tabClosed(paneID: string, tabID: string): void;
    /**
     * The page asked to open a link somewhere else — a middle-click, a target=_blank — and the
     * answer is a tab in this pane (`./window-open.ts`). The daemon owns the tab list, so this is
     * a request it answers with `tab-open`, not a tab the host has made.
     */
    openTab(paneID: string, tabID: string, request: TabOpenRequest): void;
}

export interface TabFactoryOptions {
    /** The off-screen holder every view is parented to. Built lazily by `./index.ts`. */
    readonly holder: () => BaseWindow;
    /**
     * Called before a tab is destroyed, so whoever else is holding the view can let go first —
     * today the embed controller, which must drop a view it has parented into the shell window
     * rather than try to remove it after Electron has torn it down.
     */
    readonly beforeDestroy?: ((tab: HostTab) => void) | undefined;
    /** The pane's storage partition — persistent, or in-memory when the pane is private (§6). */
    readonly sessionFor: (paneID: string, isPrivate: boolean) => Session;
    readonly events: TabEventSink;
    /**
     * Replay a browser chord the page just swallowed into Kelpi's own renderer (`./keys.ts`).
     *
     * Without it the web-pane priority key layer is unreachable the moment a user clicks the
     * page: a `WebContentsView` is a separate renderer with its own keyboard focus, so ⌘F / ⌘L /
     * ⌘T never reach the window that implements them. The Swift app had no equivalent problem —
     * its `WKWebView` sat inside the app's own window, behind an NSEvent monitor.
     */
    readonly forwardChord?: ((chord: ForwardedChord) => void) | undefined;
    /**
     * §N29: build the gate that tells a user's click on the page from every other way a view
     * takes focus. One per tab (focus is a per-view fact); injectable so a test can drive it.
     */
    readonly focusGate?: ((options: ViewFocusGateOptions) => ViewFocusGate) | undefined;
    /**
     * §N30: who holds the keyboard inside the shell window right now (`./nav-focus.ts`).
     *
     * Asked at the *start* of every main-frame navigation, because a commit can move the answer
     * and the pre-navigation owner is the only one worth preserving. The host answers it — it is
     * the module that knows about the window and about every other pane's view.
     */
    readonly keyboardOwner?: (() => KeyboardOwner) | undefined;
    /** §N30: give the keyboard back to whoever a commit displaced. */
    readonly restoreKeyboard?: ((owner: KeyboardOwner) => boolean) | undefined;
    /** False when the shell window may not become key (a test lane window). Absent means it may. */
    readonly windowMayBeKey?: (() => boolean) | undefined;
    /**
     * Issue #351: the host's one slot for "a page asked for the keyboard while its view was
     * parked" (`./deferred-focus.ts`). Absent means a parked view is focused in place, as before.
     */
    readonly deferredFocus?: DeferredFocus | undefined;
    /**
     * #467: the discard delay right now, in milliseconds, or null when discarding is off. Read
     * once at creation; `HostTab.setDiscardDelay` carries later changes. Absent means never.
     */
    readonly discardDelay?: (() => number | null) | undefined;
    /**
     * #467: the host's half of the discard rule, asked when the tab has been unused for the
     * delay (the tab has already checked its own: audio, dev tools). False keeps it loaded.
     */
    readonly mayDiscard?: ((tab: HostTab) => boolean) | undefined;
    /**
     * #467: the tab's view has been closed for a discard. The host hands `record` to the
     * registry, which takes the view down and keeps the record in its place. Both this and
     * `mayDiscard` must be given for a tab to be discarded at all.
     */
    readonly discarded?: ((tab: HostTab, record: TabDiscardRecord) => void) | undefined;
    /**
     * Show a right-click menu for this tab's page (`./page-menu.ts`): at `at`, in the view's own
     * coordinates, or at the pointer when that is null. Absent means no menu.
     */
    readonly showMenu?:
        | ((
              tab: HostTab,
              template: MenuItemConstructorOptions[],
              at: { readonly x: number; readonly y: number } | null
          ) => void)
        | undefined;
    /** Hand an http(s) address to the person's default browser. */
    readonly openExternal?: ((url: string) => void) | undefined;
    readonly onError?: ((error: Error, context: string) => void) | undefined;
    readonly viewport?: { readonly width: number; readonly height: number } | undefined;
}

/** A tab plus the bits only the host (not the dispatcher) needs. */
export interface HostTab extends TabController {
    setVisible(visible: boolean): void;
    /**
     * The view moved between the off-screen holder and the shell window (`./embed.ts`).
     *
     * It exists because the two homes want *opposite* layout rules. In the holder the viewport is
     * **pinned** to `DEFAULT_VIEWPORT` at 1× by `Emulation.setDeviceMetricsOverride`, so
     * `capture`, element rects and `wait` answer the same on every machine whatever the holder
     * window happens to be. Inside the shell window the pane's rect IS the viewport, and a pinned
     * one is a defect the user sees: a 1280×800 page painted into a 516×673 hole shows its
     * top-left corner — clipped, non-responsive, and at 1× on a retina panel (run-B L2).
     *
     * So a placement clears the override (Chromium then lays the page out at the widget's real
     * size and the window's real scale factor). A park does NOT re-apply it: the page keeps the
     * layout the person was looking at, and the pin waits for `pinViewport` - the rule, and the
     * sideways jump it stops, are `./viewport-pin.ts`.
     */
    setEmbedded(embedded: boolean): void;
    /**
     * An automation read is about to run on this view (`TabController.pinViewport`): a parked
     * view lays itself out at the automation viewport first, an on-screen one is left alone.
     * Resolves once the layout is in effect, or at once when there is nothing to do.
     */
    pinViewport(): Promise<void>;
    /**
     * §N30: does this view hold the shell window's keyboard focus right now?
     *
     * `webContents.isFocused()` is `RenderWidgetHostViewMac::HasFocus()` on macOS — the window's
     * **first responder**, which is the bit that decides where a keystroke goes. That makes it
     * the right question for a keyboard-owner census, and a strictly different question from
     * `document.hasFocus()` in a renderer (Blink's page-focus bit, which `webContents.focus()`
     * and `focusOnWebView()` both set directly and which can read true in two documents at once).
     *
     * It is NOT app-scoped-immune, and the wave that wrote this line claimed it was: with the
     * shell window inactive, every entry in the census reads false — measured, and the reason a
     * commit cannot steal the keyboard in that state at all.
     */
    hasKeyboardFocus(): boolean;
    /** #467: the discard setting changed (null: off). The count starts again from now. */
    setDiscardDelay(delayMs: number | null): void;
    dispose(reason: DestroyReason): void;
    /**
     * The Electron view, for whoever owns the window layout: the holder by default, the shell
     * window while the pane is embedded (`./embed.ts`).
     */
    readonly contentsView: WebContentsView;
}

interface CdpContext {
    readonly frameId: string;
    readonly isDefault: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
    return typeof value === 'string' && value !== '' ? value : undefined;
}

/** Whether `frame` and every frame around it run in the main frame's renderer. */
function sharesMainRenderer(frame: WebFrameMain | null, contents: WebContents): boolean {
    if (frame === null) return false;
    const main = contents.mainFrame.processId;
    for (let at: WebFrameMain | null = frame; at !== null; at = at.parent) {
        if (at.processId !== main) return false;
    }
    return true;
}

class ElectronTab implements HostTab {
    readonly paneID: string;
    readonly tabID: string;

    private readonly view: WebContentsView;
    private readonly contents: WebContents;
    private readonly events: TabEventSink;
    private readonly onError: ((error: Error, context: string) => void) | undefined;
    /** `./keys.ts`: replay a chord the page swallowed into Kelpi's own renderer. */
    private readonly forwardChord: ((chord: ForwardedChord) => void) | undefined;
    /** `./page-menu.ts`: the right-click menu, and the browser its links can open in. */
    private readonly showMenu: TabFactoryOptions['showMenu'];
    private readonly openExternal: TabFactoryOptions['openExternal'];

    /** Resolves once the CDP session is enabled and the scripts are installed. */
    private readonly ready: Promise<void>;
    private attached = false;
    private disposed = false;

    /** §4.2/§4.3 bookkeeping: what the tab was last asked to show, so `reload` can retry it. */
    private lastAttemptedURL: string;
    private failedLoad = false;
    private zoomFactor = 1;

    /** WEB-033: true once a real URL has been asked for, so the bootstrap load stays silent. */
    private navigated = false;
    /** The last `nav-state` payload, so an unchanged repeat is not put on the wire. */
    private lastNavState: { loading: boolean; canGoBack: boolean; canGoForward: boolean } | null = null;

    /** The automation viewport, applied on demand to a parked view (`pinViewport`). */
    private readonly viewport: { readonly width: number; readonly height: number };
    /** True while the view lives in the shell window, where the pane's rect is the viewport. */
    private embedded = false;
    /** True while `Emulation.setDeviceMetricsOverride` holds the page at `viewport` @1×. */
    private pinned = false;
    /** Pin and unpin run one at a time, each behind `ready` - see `queueViewport`. */
    private viewportOps: Promise<void> = Promise.resolve();
    /** #466: when a parked view gives its GPU memory back, and what wakes it (`./park-sleep.ts`). */
    private readonly parkSleep: ParkSleep;
    /** #467: when an unused tab is discarded (`./idle-discard.ts`). */
    private readonly idleDiscard: IdleDiscard;
    private readonly mayDiscard: ((tab: HostTab) => boolean) | undefined;
    private readonly onDiscarded: ((tab: HostTab, record: TabDiscardRecord) => void) | undefined;
    /**
     * #467: set while the page is being asked whether it may be closed (`beforeunload`), so the
     * `destroyed` that follows is a discard rather than the page going away on its own.
     */
    private discarding: TabDiscardRecord | null = null;
    /** #467: a close that was asked for but went unanswered, should the page agree later. */
    private closeAsked: TabDiscardRecord | null = null;
    private discardAnswer: ReturnType<typeof setTimeout> | null = null;
    /**
     * `ready`, and for a tab rebuilt after a discard also the restored page's load (capped at
     * `RESTORE_SETTLE_MS`). What a verb that reads the page waits for: an agent that left a
     * loaded page expects to read it, not the `about:blank` the rebuild starts on.
     */
    private readonly settled: Promise<void>;
    /** #467: true until a rebuilt tab is back on the entry it was discarded on. */
    private restoring = false;
    /** §N29: tells the shell's own `focus()` calls from the user's clicks (`./view-focus.ts`). */
    private readonly focusGate: ViewFocusGate;
    /** §N30: keeps a committing navigation from moving the keyboard (`./nav-focus.ts`). */
    private readonly navFocus: NavFocusGuard;
    /** §N30: the host's keyboard census, and how to give the keyboard back. */
    private readonly keyboardOwner: (() => KeyboardOwner) | undefined;
    private readonly restoreKeyboard: ((owner: KeyboardOwner) => boolean) | undefined;
    private readonly windowMayBeKey: (() => boolean) | undefined;
    /** Issue #351: where a `focusView` on a parked view waits for the placement (`./deferred-focus.ts`). */
    private readonly deferredFocus: DeferredFocus | undefined;

    private mainFrameId: string | null = null;
    private readonly contexts = new Map<number, CdpContext>();
    private readonly requests = new Map<string, NetworkRequestInfo & { frameId?: string }>();
    /** WEB-073: the child CDP sessions of this tab's out-of-process frames (`./frames.ts`). */
    private readonly frames: FrameSessions;

    constructor(input: CreateTabInput<TabRestore>, options: TabFactoryOptions) {
        this.paneID = input.paneID;
        this.tabID = input.tabID;
        this.events = options.events;
        this.onError = options.onError;
        this.forwardChord = options.forwardChord;
        this.navFocus = createNavFocusGuard({ tabID: input.tabID });
        this.keyboardOwner = options.keyboardOwner;
        this.restoreKeyboard = options.restoreKeyboard;
        this.windowMayBeKey = options.windowMayBeKey;
        this.deferredFocus = options.deferredFocus;
        this.focusGate = (options.focusGate ?? createViewFocusGate)({
            report: () => {
                if (this.disposed || this.contents.isDestroyed()) return;
                // §N30: the user pressed into this page, so the page is meant to have the
                // keyboard — a commit landing mid-load must not take it back off them.
                this.navFocus.pageClaimedKeyboard();
                // Issue #351: the person chose a widget, so a hand-back still waiting for some
                // parked view to be placed must not take the keyboard off them later.
                this.deferredFocus?.cancel();
                // Logged for the same reason `focusView` is: keyboard focus lives in another
                // renderer, so this line is the shell's only externally visible account of the
                // gesture — the live smoke and the audit both assert on it.
                log(`web pane ${this.paneID}: page took focus from the user (tab ${this.tabID})`);
                this.events.viewFocus(this.paneID, this.tabID);
            }
        });
        // A rebuilt tab's `input.url` is what it was showing when it was discarded (a failed
        // load's address included), so `url()` answers that while the restore is under way.
        this.lastAttemptedURL = input.url;
        const restore = input.restore ?? null;
        if (restore !== null) {
            this.zoomFactor = restore.zoomFactor;
            this.restoring = true;
        }
        this.mayDiscard = options.mayDiscard;
        this.onDiscarded = options.discarded;
        this.showMenu = options.showMenu;
        this.openExternal = options.openExternal;

        const viewport = options.viewport ?? DEFAULT_VIEWPORT;
        this.viewport = viewport;
        this.view = new WebContentsView({
            webPreferences: {
                session: options.sessionFor(input.paneID, input.isPrivate),
                // Ordinary remote-content posture, restated because it is load-bearing: the page
                // is arbitrary web content an agent pointed us at.
                contextIsolation: true,
                sandbox: true,
                nodeIntegration: false,
                webviewTag: false,
                // See the module header: kept ON deliberately.
                webSecurity: true,
                spellcheck: false,
                // Agents race a `wait` in a hidden tab against a visible one.
                backgroundThrottling: false
            }
        });
        this.contents = this.view.webContents;
        // Before the first `navigate` below, which counts as using the page.
        this.parkSleep = createParkSleep(
            {
                doze: () => {
                    this.doze();
                },
                wake: (reason) => {
                    this.wakeFromSleep(reason);
                },
                onError: (error, context) => {
                    this.report(error, context);
                }
            },
            { delayMs: parkedTabSleepDelay(process.env) }
        );
        // #467: also before the first `navigate`, and counting from now: a tab nobody ever shows
        // (a background tab, one of the panes built at launch) holds a renderer from birth.
        this.idleDiscard = createIdleDiscard(
            {
                discard: () => this.tryDiscard(),
                onError: (error, context) => {
                    this.report(error, context);
                }
            },
            { delayMs: options.discardDelay?.() ?? null }
        );
        // Built before `bootstrap` so the very first `Target.attachedToTarget` has somewhere to
        // land: auto-attach is armed inside the bootstrap and Chromium can answer immediately.
        this.frames = createFrameSessions({
            transport: {
                send: (method, params, sessionID) => this.send(method, params, sessionID)
            },
            // The same sink the tab's own session uses: one ring buffer, one tab id (§9.1).
            console: (payload) => {
                this.emitConsole(payload);
            },
            fallbackURL: () => this.url(),
            onError: (error, context) => {
                this.report(error, context);
            },
            log: (message) => {
                log(`web pane ${this.paneID} tab ${this.tabID}: ${message}`);
            }
        });

        this.view.setBounds({ x: 0, y: 0, width: viewport.width, height: viewport.height });
        this.view.setVisible(false);
        options.holder().contentView.addChildView(this.view);

        this.wireContentsEvents();
        const plan = restore === null ? null : restorePlan(restore);
        this.ready = this.bootstrap(viewport, plan).catch((error: unknown) => {
            this.report(error, 'cdp-attach');
        });
        if (plan === null) {
            this.settled = this.ready;
            // `navigate` awaits `ready`, so the real page is only loaded once the scripts are
            // installed, which is what makes them run at document start.
            if (input.url !== '') this.navigate(input.url);
        } else {
            log(`web pane ${this.paneID} tab ${this.tabID}: restoring after a discard (${String(plan.entries.length)} history entries)`);
            const { navigated, failedLoad } = restore ?? { navigated: false, failedLoad: false };
            this.settled = this.ready
                .then(() => this.resumeHistory(plan, navigated, failedLoad))
                .catch((error: unknown) => {
                    this.report(error, 'restore');
                })
                .finally(() => {
                    this.restoring = false;
                });
        }
    }

    // ── setup ───────────────────────────────────────────────────────────────────────

    private report(error: unknown, context: string): void {
        this.onError?.(error instanceof Error ? error : new Error(String(error)), context);
    }

    /**
     * One CDP command. `sessionID` addresses a child target's flattened session (`./frames.ts`);
     * omitted, it is the tab's own session, which is every other caller in this file.
     */
    private send(method: string, params?: Record<string, unknown>, sessionID?: string): Promise<unknown> {
        if (this.disposed || this.contents.isDestroyed() || !this.attached) {
            return Promise.reject(new Error(`web pane has no live tab ${this.tabID}`));
        }
        return this.contents.debugger.sendCommand(method, params ?? {}, sessionID) as Promise<unknown>;
    }

    /**
     * Attach CDP and install the injected scripts, in the one order that works.
     *
     * **A fresh `WebContentsView` has no renderer process**, and every CDP command that needs one
     * (`Page.enable`, `Runtime.enable`, `Page.addScriptToEvaluateOnNewDocument`, …) simply never
     * answers until it exists — `debugger.sendCommand` neither resolves nor rejects. Loading
     * `about:blank` first is what brings the renderer up, so the sequence is:
     *
     *     attach → load about:blank → enable domains + addBinding + inject → (caller loads the URL)
     *
     * Doing the setup before the real navigation is also what keeps
     * `addScriptToEvaluateOnNewDocument` meaningful: the scripts are registered before the target
     * document exists, so they run at document start exactly as the `WKUserScript`s did.
     */
    private async bootstrap(viewport: { width: number; height: number }, plan: RestorePlan | null): Promise<void> {
        try {
            this.contents.debugger.attach('1.3');
        } catch (error) {
            // A debugger that will not attach (dev tools already open, an Electron quirk) leaves
            // the tab usable for navigation; every evaluation then answers honestly instead.
            this.report(error, 'debugger-attach');
            return;
        }
        this.attached = true;
        this.contents.debugger.on('detach', () => {
            this.attached = false;
            // The child sessions went with it; keeping their ids would leak a map that can never
            // be told about a detach again.
            this.frames.clear();
        });
        this.contents.debugger.on('message', (_event, method: string, params: unknown, sessionID?: string) => {
            try {
                const body = isRecord(params) ? params : {};
                // WEB-073: target bookkeeping and every child session's traffic belong to
                // `./frames.ts`. A child's `Page.frameNavigated` is NOT this tab's main frame
                // moving, so a consumed message must not fall through to the root handler.
                if (this.frames.handle(method, body, sessionID)) return;
                this.onCdpEvent(method, body);
            } catch (error) {
                this.report(error, `cdp ${method}`);
            }
        });

        // The renderer-raising load. It is a navigation the daemon must not see as a page state
        // change (`about:blank` is the placeholder §4.4 exists to ignore), which is why the
        // `did-navigate` handler drops it. A tab rebuilt after a discard raises its renderer by
        // restoring its history at the `about:blank` entry, because `restore()` refuses a view
        // that has loaded anything (`./tab-restore.ts`).
        const raise =
            plan === null
                ? this.contents.loadURL('about:blank')
                : this.contents.navigationHistory.restore({
                      index: 0,
                      entries: plan.entries.map((entry) => ({
                          url: entry.url,
                          title: entry.title,
                          ...(entry.pageState === undefined ? {} : { pageState: entry.pageState })
                      }))
                  });
        await raise.catch((error: unknown) => {
            this.report(error, plan === null ? 'bootstrap-blank' : 'bootstrap-restore');
        });

        await this.send('Page.enable');
        const tree = await this.send('Page.getFrameTree');
        if (isRecord(tree) && isRecord(tree['frameTree']) && isRecord(tree['frameTree']['frame'])) {
            this.mainFrameId = text(tree['frameTree']['frame']['id']) ?? this.mainFrameId;
        }
        // Runtime.enable replays the contexts that already exist, which is what populates the
        // context→frame map the binding guard reads.
        await this.send('Runtime.enable');
        await this.send('Log.enable');
        await this.send('Network.enable', NETWORK_ENABLE_PARAMS);
        // WEB-073, and before the real navigation on purpose: an out-of-process frame that the
        // first page creates must find auto-attach already armed, or its document-start lines
        // are gone before anyone could subscribe. Failures are absorbed inside `start()`.
        await this.frames.start();
        await this.send('Runtime.addBinding', { name: BINDING_NAME });
        for (const source of injectedScriptSources()) {
            await this.send('Page.addScriptToEvaluateOnNewDocument', { source });
            // …and into the document that already exists (about:blank on a fresh view).
            await this.send('Runtime.evaluate', { expression: source, returnByValue: true }).catch(
                (error: unknown) => {
                    this.report(error, 'inject-current-document');
                }
            );
        }
        // A fresh tab is an automation surface until the client places it, so it is born pinned.
        // One the client placed while the session was still coming up is left at the pane's
        // rect: `setEmbedded(true)` is already recorded, and its queued transition would only
        // clear the pin again a moment later.
        if (!this.embedded) await this.pin();
    }

    /**
     * Lay the page out at the automation viewport (`./viewport-pin.ts`).
     *
     * Both halves: the widget's own size - invisible, the holder is never shown - and the
     * emulated metrics, which are what make `capture`, `q-rect` and `wait` deterministic
     * whatever the holder window happens to be.
     */
    private async pin(): Promise<void> {
        if (this.disposed || this.contents.isDestroyed()) return;
        this.view.setBounds({ x: 0, y: 0, width: this.viewport.width, height: this.viewport.height });
        try {
            await this.send('Emulation.setDeviceMetricsOverride', {
                width: this.viewport.width,
                height: this.viewport.height,
                // 1, not 0 ("system default"): on a retina Mac the default would double every
                // screenshot's byte count for no extra information, and push captures over §8.4's
                // 1 MB inline budget for pages that have no business spilling to a temp file.
                deviceScaleFactor: 1,
                mobile: false
            });
            this.pinned = true;
        } catch (error) {
            // Non-fatal: the holder window's size then decides layout.
            this.report(error, 'device-metrics');
        }
    }

    /** Let the page lay out at the widget's real size and the window's real scale factor. */
    private async unpin(): Promise<void> {
        if (this.disposed || this.contents.isDestroyed()) return;
        try {
            await this.send('Emulation.clearDeviceMetricsOverride');
            this.pinned = false;
        } catch (error) {
            // Non-fatal, and the pin stays recorded so the next placement tries again: until one
            // succeeds the page keeps the pinned viewport, i.e. run-B L2's clipped corner.
            this.report(error, 'device-metrics-clear');
        }
    }

    /**
     * Pin and unpin are CDP round trips that must not interleave: a placement landing while a
     * read is still pinning would clear an override that is still being applied and leave the
     * on-screen page laid out for the holder. Each transition therefore waits for the one before
     * it, and for `ready` - a view can be placed (or read) before its CDP session exists, and a
     * command sent to a renderer that is not there yet never answers. The decision is taken when
     * the transition RUNS, against the state then, not when it was queued.
     */
    private queueViewport(event: ViewportPinEvent): Promise<void> {
        const run = this.viewportOps
            .then(() => this.ready)
            .then(async () => {
                if (this.disposed) return;
                const action = viewportPinAction({ embedded: this.embedded, pinned: this.pinned }, event);
                if (action === 'pin') await this.pin();
                else if (action === 'unpin') await this.unpin();
            });
        this.viewportOps = run.catch((error: unknown) => {
            this.report(error, 'viewport-pin');
        });
        return this.viewportOps;
    }

    /**
     * Let the tab's OWN frame go if `Target.setAutoAttach {waitForDebuggerOnStart}` caught it.
     *
     * Setting that flag is a promise to resume whatever it pauses, and `frames.ts` keeps that
     * promise for every target it is *told* about. The gap this covers is the target nobody
     * announces: the tab's own main frame across a cross-process navigation (every
     * `about:blank` → `http://…` load, i.e. every navigate) comes up in a new renderer, and no
     * `Target.attachedToTarget` arrives for it because we are already attached to that target.
     * A frame left in the "waiting for debugger" state cannot composite, which is invisible to
     * every non-visual assertion — scripts run, `Runtime.evaluate` answers, layout is right to
     * the device pixel — and shows up only as a pane photographing black.
     *
     * **What was and was not measured**, because the honest version is shorter than the story:
     * two consecutive runs during this work did photograph a blank pane while the flag was set
     * and nothing resumed the root (`web-pane` passed all 22 of its own assertions in one of
     * them). Later runs in the same configuration rendered normally, so that particular blank
     * was probably environmental and the causal link is NOT proven. This stays because it is
     * the cheap, correct discharge of the flag's obligation: a no-op when nothing is waiting,
     * one command per committed navigation, and the ordering is causal rather than lucky — the
     * renderer is created (and paused) before it commits, and `did-navigate` is the commit.
     */
    private resumeIfWaiting(): void {
        void this.send('Runtime.runIfWaitingForDebugger').catch(() => {
            // Not attached (yet, or any more) — then nothing of ours is waiting either.
        });
    }

    private wireContentsEvents(): void {
        const contents = this.contents;

        const forward = this.forwardChord;
        if (forward !== undefined) {
            contents.on('before-input-event', (event, input) => {
                const chord = forwardedChord(input as unknown as ChordInput);
                if (chord === null) return;
                // Taken from the page and given to Kelpi — both halves matter: without the
                // `preventDefault` the page would ALSO act on it (⌘F would open Chromium's own
                // find alongside ours).
                event.preventDefault();
                log(`web pane ${this.paneID}: forwarding ${chordLabel(chord)} to the Kelpi window`);
                forward(chord);
            });
        }

        /*
         * §N29 — the click the client can never see.
         *
         * The page is a native `WebContentsView` composited over the client's renderer, so a
         * pointer press inside it reaches Chromium and nothing else: no DOM event, no
         * `onFocusRequest`, no ring move. Swift reports the GESTURE — an `NSClickGestureRecognizer`
         * on the pane's container (`PaneFocusView.swift:35-49`) — and this is the port's
         * equivalent: `input-event` carries the press itself, so there is no "who asked" to
         * discriminate.
         *
         * It is NOT the `focus` event, and that distinction cost a wave. `focus` is a TRANSITION
         * signal; a pane's own load leaves the view holding the keyboard, so a user's click makes
         * no transition and fires nothing at all — measured 0/0 in
         * `docs/audit/n29-input-gesture/n29-confirm-hypothesis.mjs`. The filters that hung off it
         * are deleted with it; see `./view-focus.ts` for why each one cannot fire on an input.
         *
         * The `focus` listener stays for its trace only, because "the view took the keyboard"
         * remains the thing N30 is about and losing sight of it again would be expensive.
         */
        contents.on('input-event', (_event, input) => {
            if (this.disposed || contents.isDestroyed()) return;
            const type = (input as { type?: string } | undefined)?.type;
            // Traced BEFORE the gates so "filtered" and "never fired" stay distinguishable — the
            // exact blindness that let the first fix ship green and do nothing. Mouse MOVES are
            // excluded from the trace, not from correctness: they arrive at pointer rate and
            // would bury the presses in noise.
            if (type !== 'mouseMove' && type !== 'mouseEnter' && type !== 'mouseLeave') {
                traceFocus(`raw input event: pane ${this.paneID} tab ${this.tabID} type=${String(type)} embedded=${String(this.embedded)}`);
            }
            this.focusGate.inputEvent({ type, embedded: this.embedded });
            // #375: a key press in an on-screen page is the user driving this tab. Not throttled:
            // a dropped press could be exactly the one that followed an agent's action. A held
            // key's repeats are the same press, already reported.
            const repeat = (input as { isAutoRepeat?: boolean } | undefined)?.isAutoRepeat === true;
            if (this.embedded && isKeyPressInput(type) && !repeat) this.events.userInput(this.paneID, this.tabID);
        });

        contents.on('focus', () => {
            if (this.disposed || contents.isDestroyed()) return;
            // No longer a gesture source — only an observation. A view taking the keyboard is
            // what N30 is filed for, and it is worth being able to see it happen.
            traceFocus(`raw focus event (NOT a gesture): pane ${this.paneID} tab ${this.tabID} embedded=${String(this.embedded)} loading=${String(contents.isLoading())}`);
        });

        contents.setWindowOpenHandler((details) => {
            // The daemon mints tab ids, so the host never conjures a native window or a tab of
            // its own: the window is always denied, and a link the page asked to open somewhere
            // else (a middle-click, a target=_blank) becomes a request for a tab in this pane
            // (`./window-open.ts`). The daemon answers it with the ordinary `tab-open` verb.
            const request = tabRequestForWindowOpen(details);
            if (request === null) {
                log(`web pane ${this.paneID}: window.open denied (${details.disposition})`);
            } else if (!this.disposed) {
                log(`web pane ${this.paneID}: asking for a ${request.active ? 'foreground' : 'background'} tab (${details.disposition})`);
                this.events.openTab(this.paneID, this.tabID, request);
            }
            return { action: 'deny' as const };
        });

        contents.on('context-menu', (_event, params) => {
            // A parked view is on nobody's screen, so nobody right-clicked it.
            if (this.disposed || contents.isDestroyed() || !this.embedded) return;
            this.openPageMenu(params);
        });

        // WEB-032/WEB-033. The bracket: `did-start-loading` opens it, `did-stop-loading` closes
        // it, and `did-navigate` re-reports history so back/forward dim at the right moment.
        // The bootstrap `about:blank` load raises the renderer before any URL is asked for; a
        // bracket for it would flash a progress strip on a pane the user never navigated, so
        // nothing is reported until the tab has actually been asked to go somewhere.
        contents.on('did-start-loading', () => {
            this.emitNavState(true);
        });
        contents.on('did-stop-loading', () => {
            this.emitNavState(false);
        });
        /*
         * §N30 — the navigation's keyboard snapshot.
         *
         * Taken here, and nowhere later, because this is the last moment at which "who had the
         * keyboard" is still the answer from *before* the commit. Same-document navigations
         * (`pushState`, a fragment) create no widget and move no focus, so they are left alone;
         * subframes cannot take the window's keyboard on their own account either.
         */
        contents.on('did-start-navigation', (details) => {
            if (this.disposed || contents.isDestroyed()) return;
            if (!details.isMainFrame || details.isSameDocument) return;
            let owner: KeyboardOwner = { kind: 'none' };
            try {
                owner = this.keyboardOwner?.() ?? owner;
            } catch (error) {
                // A census that throws (a window torn down between the two lines) must not take
                // an Electron event handler with it: "nobody had it" is the safe answer, and it
                // decides nothing.
                this.report(error, 'keyboard-census');
            }
            this.navFocus.navigationStarted(owner);
            traceFocus(
                `did-start-navigation: pane ${this.paneID} tab ${this.tabID} embedded=${String(this.embedded)} ` +
                    `viewFocused=${String(contents.isFocused())} keyboard=${describeKeyboardOwner(owner)}`
            );
        });
        contents.on('did-navigate', (_event, url, httpResponseCode) => {
            // §N29 used to cancel a held focus event here, because a commit takes the keyboard
            // ~1-3 ms before this fires. The gesture is the INPUT now and a commit presses no
            // mouse button, so there is nothing left to cancel.
            // §N30 uses the same moment for the opposite question: the commit may have MOVED the
            // keyboard into this view, and if it displaced somebody it has to give it back.
            this.settleNavigationFocus();
            // WEB-073, and BEFORE the error-page early return below, because the error card is a
            // navigation like any other: let the tab's own frame go if auto-attach caught it.
            this.resumeIfWaiting();
            // §WEB-029: our own error card is not a page. Clearing `failedLoad` here would break
            // §WEB-028's retry (reload would redraw the card instead of re-trying the address),
            // and reporting it as `pageState` would put a data URL in the URL bar.
            if (isWebErrorPageURL(url)) return;
            this.failedLoad = false;
            this.applyZoom();
            this.emitNavState(contents.isLoading());
            // The bootstrap `about:blank` load (see `bootstrap`) is not a page state change: the
            // daemon ignores placeholder URLs (§4.4) but would still take the empty title with it,
            // blanking a restored tab's header for the moment before the real load lands.
            if (url === '' || url === 'about:blank') return;
            this.events.pageState(this.paneID, this.tabID, { url, title: contents.getTitle(), status: httpResponseCode });
        });
        contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
            if (!isMainFrame) return;
            this.events.pageState(this.paneID, this.tabID, { url });
        });
        contents.on('page-title-updated', (_event, title) => {
            this.events.pageState(this.paneID, this.tabID, { title });
        });
        contents.on('did-finish-load', () => {
            this.applyZoom();
            // §10 / §12, issue #50 (web-23): the daemon re-applies an open find and re-pushes
            // the batch badges on every `page-state` that carries a url. `did-navigate` sends
            // one at COMMIT, when the new document may have no body yet: `search` then answers
            // `{0,-1}` without marking, `__kelpiBatchSetMarkers` skips selectors that do not
            // resolve, and nothing ran again. The spec's moment is didFinish, so the same event
            // goes out once more when the DOM is there (the store side is a no-op: same url).
            // Not for the card (§4.3: "not the error stub") nor the bootstrap `about:blank`.
            const url = contents.getURL();
            if (this.failedLoad || isWebErrorPageURL(url) || url === '' || url === 'about:blank') return;
            this.events.pageState(this.paneID, this.tabID, { url });
        });
        contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
            // -3 is ERR_ABORTED: a navigation that was replaced (redirect, a second loadURL, a
            // user-cancelled load). WKWebView never reported those, and neither do we.
            if (!isMainFrame || code === -3) return;
            this.failedLoad = true;
            // Issue #50 (web-01): the address that failed is what the tab reports while the
            // card is up (`url()`), and what a reload retries. A link click or a redirect can
            // fail at a URL nobody asked for through `navigate`, so it is taken from the event,
            // the same value the card names and its Retry anchor targets.
            if (url !== '') this.lastAttemptedURL = url;
            warn(`web pane ${this.paneID} tab ${this.tabID}: load failed ${url} (${String(code)} ${description})`);
            // A failure ends the load as surely as a success: without this the strip would sit
            // at "loading" forever on a dead host (`did-stop-loading` does fire, but only after
            // Chromium's own error page commits — this is the immediate, honest close).
            this.emitNavState(false);
            // §WEB-029: replace Chromium's error page with Kelpi's own card — the failed address,
            // the message and a Retry anchor. `lastAttemptedURL` is unchanged, so the URL bar
            // still shows where the user was going (the Swift's `baseURL` trick, by another
            // route). Best-effort: a card that cannot load leaves Chromium's page in place.
            void this.contents
                .loadURL(webErrorPageDataURL({ url, description, code }))
                .catch((error: unknown) => {
                    this.report(error, 'error-page');
                });
        });
        contents.on('render-process-gone', (_event, details) => {
            warn(`web pane ${this.paneID} tab ${this.tabID}: renderer gone (${details.reason})`);
            this.events.tabClosed(this.paneID, this.tabID);
        });
        contents.on('destroyed', () => {
            if (this.disposed) return; // our own teardown, already mirrored daemon-side
            // #467: the page agreed to be closed for a discard. The tab is still the daemon's,
            // so this is not a `tab-closed`: the registry keeps the record in the view's place.
            const record = this.discarding ?? this.closeAsked;
            if (record !== null) {
                this.discarding = null;
                this.closeAsked = null;
                if (this.discardAnswer !== null) clearTimeout(this.discardAnswer);
                log(`web pane ${this.paneID} tab ${this.tabID}: discarded (unused, nothing kept it loaded)`);
                this.onDiscarded?.(this, record);
                return;
            }
            this.events.tabClosed(this.paneID, this.tabID);
        });
    }

    /** The page's right-click menu: `./page-menu.ts` picks the rows, this does what they say. */
    private openPageMenu(params: ContextMenuParams): void {
        const showMenu = this.showMenu;
        if (showMenu === undefined) return;
        const contents = this.contents;
        const { frame, frameURL, x, y, srcURL } = params;
        const zoom = contents.getZoomFactor();
        const point = frame?.parent === null ? { x: x / zoom, y: y / zoom } : null;
        // The tab can close while the menu is up.
        const run = (context: string, action: () => void): void => {
            if (this.disposed || contents.isDestroyed()) return;
            this.touch();
            try {
                action();
            } catch (error) {
                this.report(error, `page-menu ${context}`);
            }
        };
        /*
         * For the rows that act on what is IN the page. The page can also navigate while the menu
         * is up, and the same `webContents` then holds a different one: Paste would put the
         * clipboard in whatever field the new site had focused. `params.frame` is read again here,
         * not kept, because it turns null once the document that was clicked is gone; a frame kept
         * from the event outlives it.
         */
        const onPage = (context: string, action: () => void): void => {
            run(context, () => {
                if (params.frame !== null) action();
                else log(`web pane ${this.paneID}: ${context} dropped (the page changed under its menu)`);
            });
        };
        const template = pageMenuTemplate(
            params,
            {
                platform: process.platform,
                url: this.url(),
                canGoBack: contents.navigationHistory.canGoBack(),
                canGoForward: contents.navigationHistory.canGoForward(),
                canCopyImage: sharesMainRenderer(frame, contents)
            },
            {
                openInNewTab: (url) => {
                    run('open-tab', () => {
                        const request = tabRequestForWindowOpen({ url, disposition: 'background-tab' });
                        if (request !== null) this.events.openTab(this.paneID, this.tabID, request);
                    });
                },
                openInBrowser: (url) => {
                    run('open-external', () => this.openExternal?.(url));
                },
                copyText: (value) => {
                    run('copy-text', () => {
                        clipboard.writeText(value);
                    });
                },
                copyImage: () => {
                    onPage('copy-image', () => {
                        contents.copyImageAt(x, y);
                    });
                },
                // Nothing here sets a save path, so Electron asks with the system's Save dialog.
                save: (url) => {
                    run('save', () => {
                        const referrer = downloadReferrer(frameURL, url, params.referrerPolicy.policy);
                        contents.downloadURL(url, referrer === null ? {} : { headers: { Referer: referrer } });
                    });
                },
                media: (action) => {
                    onPage('media', () => {
                        // `true`: the click is the user gesture `play()` asks for. A rejection's
                        // text can be the page's, so it is not what gets reported.
                        frame?.executeJavaScript(mediaActionScript(action, srcURL, point), true).catch(() => {
                            this.report(new Error('the page did not run the media action'), 'page-menu media');
                        });
                    });
                },
                edit: (command) => {
                    onPage(command, () => {
                        contents[command]();
                    });
                },
                lookUp: () => {
                    onPage('look-up', () => {
                        contents.showDefinitionForSelection();
                    });
                },
                back: () => {
                    run('back', () => {
                        this.back();
                    });
                },
                forward: () => {
                    run('forward', () => {
                        this.forward();
                    });
                },
                reload: () => {
                    run('reload', () => {
                        this.reload(false);
                    });
                },
                inspect: () => {
                    onPage('inspect', () => {
                        // First, so they open docked where the `</>` button docks them.
                        if (!contents.isDevToolsOpened()) this.setDevTools(true);
                        contents.inspectElement(x, y);
                    });
                }
            }
        );
        log(pageMenuLogLine(this.paneID, pageMenuTargets(params)));
        // A press in a cross-site iframe or a PDF never reaches this view's `input-event`, so the
        // focus ring would stay on another pane while the keyboard came here. Repeats are harmless.
        this.events.viewFocus(this.paneID, this.tabID);
        // The pointer is not where a menu opened from the keyboard belongs.
        showMenu(this, template, params.menuSourceType === 'keyboard' ? { x, y } : null);
    }

    /**
     * Report the tab's loading + history state, suppressing the pre-navigation noise.
     *
     * `navigated` flips on the first real `navigate()`, so the renderer-raising `about:blank`
     * load cannot open a bracket. Identical consecutive reports are dropped — Chromium fires
     * `did-navigate` and `did-stop-loading` back to back on a fast page, and the Swift
     * coordinator suppressed duplicate `(progress,isLoading)` posts for the same reason.
     */
    private emitNavState(loading: boolean): void {
        if (this.disposed || this.contents.isDestroyed()) return;
        if (!this.navigated) return;
        const payload = {
            loading,
            canGoBack: this.contents.navigationHistory.canGoBack(),
            canGoForward: this.contents.navigationHistory.canGoForward()
        };
        const last = this.lastNavState;
        if (
            last !== null &&
            last.loading === payload.loading &&
            last.canGoBack === payload.canGoBack &&
            last.canGoForward === payload.canGoForward
        ) {
            return;
        }
        this.lastNavState = payload;
        this.events.navState(this.paneID, this.tabID, payload);
    }

    // ── CDP events ──────────────────────────────────────────────────────────────────

    private rememberRequest(params: Record<string, unknown>): void {
        const requestId = text(params['requestId']);
        const request = isRecord(params['request']) ? params['request'] : undefined;
        if (requestId === undefined || request === undefined) return;
        if (this.requests.size >= REQUEST_CACHE_LIMIT) {
            const oldest = this.requests.keys().next();
            if (!oldest.done) this.requests.delete(oldest.value);
        }
        const type = text(params['type']);
        const frameId = text(params['frameId']);
        this.requests.set(requestId, {
            method: text(request['method']) ?? 'GET',
            url: text(request['url']) ?? '',
            ...(type === undefined ? {} : { type }),
            ...(frameId === undefined ? {} : { frameId })
        });
    }

    private emitConsole(payload: ConsoleLinePayload | null): void {
        if (payload === null) return;
        this.events.console(this.paneID, this.tabID, payload);
    }

    private onBindingCalled(params: Record<string, unknown>): void {
        if (text(params['name']) !== BINDING_NAME) return;
        const contextId = typeof params['executionContextId'] === 'number' ? params['executionContextId'] : -1;
        const context = this.contexts.get(contextId);
        // §7's main-frame pin: `Page.addScriptToEvaluateOnNewDocument` runs everywhere, so the
        // guard the scripts carry is backed up here — an iframe (or an isolated world) that
        // reached the binding is not the picker.
        if (context === undefined || !context.isDefault) return;
        if (this.mainFrameId !== null && context.frameId !== this.mainFrameId) return;

        let envelope: unknown;
        try {
            envelope = JSON.parse(text(params['payload']) ?? '');
        } catch {
            return;
        }
        if (!isRecord(envelope)) return;
        const channel = envelope['channel'];
        // Find counts come off the evaluate, not the binding, so only two channels land here.
        if (channel !== INSPECT_CHANNEL && channel !== BATCH_MARKER_CHANNEL) return;
        const body = envelope['body'];
        if (!isRecord(body)) return;
        if (channel === BATCH_MARKER_CHANNEL) {
            this.events.batchMarker(this.paneID, this.tabID, body);
            return;
        }
        this.events.inspect(this.paneID, this.tabID, body);
    }

    private onCdpEvent(method: string, params: Record<string, unknown>): void {
        switch (method) {
            case 'Runtime.executionContextCreated': {
                const context = isRecord(params['context']) ? params['context'] : undefined;
                if (context === undefined) return;
                const id = typeof context['id'] === 'number' ? context['id'] : undefined;
                const auxData = isRecord(context['auxData']) ? context['auxData'] : {};
                if (id === undefined) return;
                this.contexts.set(id, {
                    frameId: text(auxData['frameId']) ?? '',
                    isDefault: auxData['isDefault'] !== false
                });
                return;
            }
            case 'Runtime.executionContextDestroyed': {
                const id = typeof params['executionContextId'] === 'number' ? params['executionContextId'] : undefined;
                if (id !== undefined) this.contexts.delete(id);
                return;
            }
            case 'Runtime.executionContextsCleared':
                this.contexts.clear();
                return;
            case 'Runtime.bindingCalled':
                this.onBindingCalled(params);
                return;
            case 'Runtime.consoleAPICalled': {
                const args = Array.isArray(params['args']) ? (params['args'] as readonly RemoteObject[]) : [];
                const type = text(params['type']);
                this.emitConsole(
                    formatConsoleApiCall({ ...(type === undefined ? {} : { type }), args }, this.url())
                );
                return;
            }
            case 'Runtime.exceptionThrown': {
                const details = isRecord(params['exceptionDetails'])
                    ? (params['exceptionDetails'] as ExceptionDetails)
                    : undefined;
                if (details === undefined) return;
                this.emitConsole(formatExceptionThrown(details, this.url()));
                return;
            }
            case 'Log.entryAdded': {
                const entry = isRecord(params['entry']) ? (params['entry'] as LogEntry) : undefined;
                if (entry === undefined) return;
                this.emitConsole(formatLogEntry(entry, this.url()));
                return;
            }
            case 'Page.frameNavigated': {
                const frame = isRecord(params['frame']) ? params['frame'] : undefined;
                if (frame === undefined) return;
                if (text(frame['parentId']) !== undefined) return;
                this.mainFrameId = text(frame['id']) ?? this.mainFrameId;
                return;
            }
            case 'Network.requestWillBeSent':
                this.rememberRequest(params);
                return;
            case 'Network.responseReceived': {
                const request = this.requests.get(text(params['requestId']) ?? '');
                const response = isRecord(params['response']) ? params['response'] : undefined;
                if (request === undefined || response === undefined) return;
                const statusText = text(response['statusText']);
                const type = text(params['type']);
                this.emitConsole(
                    formatErrorResponse(request, {
                        ...(typeof response['status'] === 'number' ? { status: response['status'] } : {}),
                        ...(statusText === undefined ? {} : { statusText }),
                        ...(type === undefined ? {} : { type })
                    })
                );
                return;
            }
            case 'Network.loadingFailed': {
                const requestId = text(params['requestId']) ?? '';
                const request = this.requests.get(requestId);
                this.requests.delete(requestId);
                if (request === undefined) return;
                // The main frame's own document failure is `did-fail-load`'s business; reporting
                // it here too would label a navigation failure as a failed <iframe>.
                if (params['type'] === 'Document' && request.frameId === this.mainFrameId) return;
                const errorText = text(params['errorText']);
                const failureType = text(params['type']);
                this.emitConsole(
                    formatLoadingFailed(request, {
                        ...(errorText === undefined ? {} : { errorText }),
                        ...(params['canceled'] === true ? { canceled: true } : {}),
                        ...(failureType === undefined ? {} : { type: failureType })
                    })
                );
                return;
            }
            case 'Network.loadingFinished':
                this.requests.delete(text(params['requestId']) ?? '');
                return;
            default:
                return;
        }
    }

    // ── TabController ───────────────────────────────────────────────────────────────

    url(): string {
        if (this.disposed || this.contents.isDestroyed()) return this.lastAttemptedURL;
        // §4.4's placeholder guard and §4.3's error card, applied at the source (issue #50,
        // web-01): the card is a `data:` URL the engine reports as the page, and the daemon
        // would pass it straight into `web-url` and every capture reply. `reportedTabURL`
        // carries the rule so it can be asserted without an Electron process.
        return reportedTabURL(this.contents.getURL(), this.lastAttemptedURL, this.failedLoad);
    }

    title(): string {
        if (this.disposed || this.contents.isDestroyed()) return '';
        return this.contents.getTitle();
    }

    navigate(url: string): void {
        if (url === '') return;
        this.touch();
        // #467: a load started from the restore's `about:blank` would prune every entry the tab
        // had; go from the page it was on instead, as if it had never been discarded.
        if (this.restoring) {
            void this.settled.then(() => {
                this.navigate(url);
            });
            return;
        }
        this.lastAttemptedURL = url;
        this.failedLoad = false;
        // From here on the tab has been asked to show something, so its load brackets are real
        // (WEB-033) — the bootstrap `about:blank` that raised the renderer is not.
        this.navigated = true;
        void this.ready.then(() => {
            if (this.disposed || this.contents.isDestroyed()) return;
            traceFocus(
                `navigate(): pane ${this.paneID} tab ${this.tabID} embedded=${String(this.embedded)} viewFocused=${String(this.contents.isFocused())}`
            );
            // §4.2: a `file://` load gets read access to the file's own directory so sibling
            // assets resolve. `loadFile` would re-encode the path; `loadURL` keeps the exact
            // URL the daemon normalized.
            void this.contents.loadURL(url).catch((error: unknown) => {
                // A failed load is reported through `did-fail-load` (and the console pipeline);
                // the promise rejection is the same event and must not become an unhandled one.
                const message = error instanceof Error ? error.message : String(error);
                if (!message.includes('ERR_ABORTED')) this.report(error, 'load');
            });
        });
    }

    back(): void {
        if (this.disposed || this.contents.isDestroyed()) return;
        this.touch();
        // #467: a rebuilt tab has no history until the restore lands; go back from where it was.
        if (this.restoring) {
            void this.settled.then(() => {
                this.back();
            });
            return;
        }
        this.failedLoad = false;
        if (this.contents.navigationHistory.canGoBack()) this.contents.navigationHistory.goBack();
    }

    forward(): void {
        if (this.disposed || this.contents.isDestroyed()) return;
        this.touch();
        if (this.restoring) {
            void this.settled.then(() => {
                this.forward();
            });
            return;
        }
        this.failedLoad = false;
        if (this.contents.navigationHistory.canGoForward()) this.contents.navigationHistory.goForward();
    }

    /** WEB-032: the reload button wears a stop glyph mid-load, and that glyph stops the load. */
    stop(): void {
        if (this.disposed || this.contents.isDestroyed()) return;
        this.contents.stop();
        this.emitNavState(false);
    }

    /**
     * §N30: hand the keyboard back if this commit took it from somebody.
     *
     * Runs on every main-frame commit, decides nothing itself (`./nav-focus.ts` holds the rule)
     * and moves nothing unless the commit actually displaced an owner — so the overwhelmingly
     * common case, a load that touched no focus at all, is one boolean read and a return.
     */
    private settleNavigationFocus(): void {
        if (this.disposed || this.contents.isDestroyed()) return;
        const viewHasKeyboard = this.contents.isFocused();
        const owner = this.navFocus.navigationCommitted({ viewHasKeyboard, embedded: this.embedded });
        traceFocus(
            `did-navigate: pane ${this.paneID} tab ${this.tabID} embedded=${String(this.embedded)} ` +
                `viewFocused=${String(viewHasKeyboard)} restore=${owner === null ? 'none' : describeKeyboardOwner(owner)}`
        );
        if (owner === null) return;
        // Logged unconditionally (not behind the trace flag) for the same reason `focusView` is:
        // keyboard focus lives in another process, so this line is the only externally visible
        // account of a handoff — the live probe and the audit both assert on it.
        log(
            `web pane ${this.paneID}: navigation took the keyboard; handing it back to ` +
                `${describeKeyboardOwner(owner)} (tab ${this.tabID})`
        );
        const restored = this.restoreKeyboard?.(owner) ?? false;
        if (!restored) {
            // Not fatal, and worth saying out loud: the owner went away between the snapshot and
            // the commit (a pane closed mid-load), so the keyboard stays where Chromium put it.
            warn(`web pane ${this.paneID}: could not hand the keyboard back to ${describeKeyboardOwner(owner)}`);
        }
    }

    /**
     * WEB-043: give the page keyboard focus.
     *
     * The pane's page is a separate renderer, so focus does not follow the Kelpi window's own
     * focus ring — a pane focused by ⌘]/⌘[ or from the sidebar would keep typing into the
     * client until it was clicked. The URL-bar exemption is the CLIENT's (it only sends this
     * when no chrome text field has the caret), mirroring the Swift `claimFirstResponder`
     * guard's `firstResponder is NSText` test.
     */
    focusView(): FocusViewOutcome {
        if (this.disposed || this.contents.isDestroyed()) return 'none';
        // §N30: this is the client saying the page should have the keyboard. A navigation that
        // is mid-flight must not undo it when it commits. True whether the focus happens now or
        // once the view is placed, so it is recorded on both paths.
        this.navFocus.pageClaimedKeyboard();
        /*
         * Issue #351: a parked view is in the off-screen holder, where `focus()` does nothing for
         * the person, and the placement that brings it back does not touch focus. Every modal's
         * close hands the keyboard back while the modal is still mounted, so every one of them
         * hit this. The claim waits for the placement (`./index.ts` ▸ the attach hook).
         *
         * The log line must not contain the WEB-043 one below: the audit and the web smoke count
         * that line as "the page was focused".
         */
        if (!this.embedded && this.deferredFocus !== undefined) {
            if (this.deferredFocus.defer({ paneID: this.paneID, tabID: this.tabID })) {
                log(`web pane ${this.paneID}: page view is parked; it takes the keyboard once it is placed (tab ${this.tabID})`);
                return 'deferred';
            }
            // A background tab: its pane is only ever placed showing another one.
            log(`web pane ${this.paneID}: not focusing a background tab's page view (tab ${this.tabID})`);
            return 'none';
        }
        // Last request wins: a focus that runs now ends any claim another view was waiting on.
        this.deferredFocus?.cancel();
        // Logged because it is otherwise unobservable from outside: keyboard focus lives in
        // another renderer, so this line is what the visual audit asserts the handoff by.
        log(`web pane ${this.paneID}: focusing the page view (tab ${this.tabID})`);
        // §N29 used to wrap this in a re-entrancy claim, because `focus()` fires its own `focus`
        // event synchronously and the old gesture signal would have echoed it back as a click.
        // The gesture is the INPUT now: moving focus presses no mouse button, so the claim (and
        // the 250 ms backstop that could swallow a real click) is gone.
        const route = viewKeyboardRoute({
            windowMayBeKey: this.windowMayBeKey?.() ?? true,
            debuggerAttached: this.attached
        });
        if (route === 'contents-focus') {
            this.contents.focus();
            return 'focused';
        }
        if (route === 'cdp-bring-to-front') {
            this.send('Page.bringToFront').catch((error: unknown) => this.report(error, 'focus-view'));
            return 'focused';
        }
        log(`web pane ${this.paneID}: no CDP session, so the page view was not focused (tab ${this.tabID})`);
        return 'none';
    }

    reload(hard: boolean): void {
        if (this.disposed || this.contents.isDestroyed()) return;
        this.touch();
        // #467: reload what the restore brought back, not the `about:blank` it starts on.
        if (this.restoring) {
            void this.settled.then(() => {
                this.reload(hard);
            });
            return;
        }
        // §4.3: a tab that failed its last load retries what it was asked for rather than
        // reloading the failure.
        if (this.failedLoad && this.lastAttemptedURL !== '') {
            this.navigate(this.lastAttemptedURL);
            return;
        }
        if (hard) this.contents.reloadIgnoringCache();
        else this.contents.reload();
    }

    async evaluate(expression: string): Promise<EvalOutcome> {
        // #466: awake for the whole evaluation, a `wait` included, and for the delay after it.
        // #467: and loaded, for the same span.
        const release = this.use();
        try {
            return await this.evaluateAwake(expression);
        } finally {
            release();
        }
    }

    private async evaluateAwake(expression: string): Promise<EvalOutcome> {
        await this.settled;
        if (this.disposed || this.contents.isDestroyed()) {
            return { ok: false, error: `web pane has no live tab ${this.tabID}` };
        }
        if (!this.attached) return { ok: false, error: 'cdp session is not attached' };
        let result: unknown;
        try {
            result = await this.send('Runtime.evaluate', {
                expression,
                // The whole point (§8.2): `__kelpiAct.wait` returns a Promise.
                awaitPromise: true,
                returnByValue: true,
                // Lets an actuated click open a popup / start audio like a real one would.
                userGesture: true
            });
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
        if (!isRecord(result)) return { ok: false, error: 'evaluation returned no result' };
        const details = result['exceptionDetails'];
        if (isRecord(details)) {
            const exception = isRecord(details['exception']) ? details['exception'] : {};
            return {
                ok: false,
                error: text(exception['description']) ?? text(details['text']) ?? 'evaluation threw'
            };
        }
        const value = isRecord(result['result']) ? result['result']['value'] : undefined;
        return { ok: true, value };
    }

    /**
     * §8.4's visible-viewport PNG.
     *
     * A plain `Page.captureScreenshot` works for a view in the never-shown holder window, and for
     * a *hidden* (background-tab) view too — Chromium renders it without a compositor frame. What
     * does NOT work is `captureBeyondViewport`/`clip`: on a hidden view that request never answers
     * at all (measured, Electron 43/macOS), which would burn the daemon's whole 20 s capture
     * budget. The viewport is pinned by `Emulation.setDeviceMetricsOverride` instead, so the image
     * is deterministic without asking Chromium to render past the viewport.
     */
    async screenshot(): Promise<Uint8Array> {
        // #466: never on a sleeping tab. A capture taken asleep leaves the PAGE hidden, and a
        // hidden page's timers drop to one wake-up a second until it is next placed (measured).
        const release = this.use();
        try {
            await this.settled;
            const result = await this.send('Page.captureScreenshot', { format: 'png' });
            const data = isRecord(result) ? text(result['data']) : undefined;
            if (data === undefined) throw new Error('no screenshot data');
            return Buffer.from(data, 'base64');
        } finally {
            release();
        }
    }

    /**
     * Issue #12's still frame — see `./caps.ts`.
     *
     * **Embedded only, and the guard is the contract rather than an optimisation.** Off screen
     * the view may be pinned to `DEFAULT_VIEWPORT` @1× (`pinViewport`, once an automation read
     * has asked for it), and a holder view's frame is then a 1280×800 picture of a page laid out
     * for nobody: painted into the pane's hole it would be the clipped, soft, wrong-aspect corner
     * that run-B L2 already caught once. There is no honest poster for a view that is not on
     * screen, so this says so and the client parks the way it always did.
     *
     * Same CDP call as `screenshot()` and deliberately no `clip`/`captureBeyondViewport`: the
     * frame wanted IS the visible viewport, and those two are the pair measured never to answer
     * on a hidden view. JPEG comes back base64 from CDP and travels to the client untouched — no
     * decode, no re-encode, no `nativeImage` round trip on the main thread while a menu waits.
     */
    async poster(): Promise<string | null> {
        if (this.disposed || this.contents.isDestroyed()) return this.posterRefused('the view is not on screen');
        if (!this.embedded) return this.posterRefused('the view is not on screen');
        await this.ready;
        // Re-read after the await: a tab can be parked, switched away or closed while the CDP
        // session is coming up, and a frame taken then is of a view nobody is looking at.
        if (this.disposed || !this.embedded) return this.posterRefused('parked while the session came up');
        const result = await this.send('Page.captureScreenshot', {
            format: 'jpeg',
            quality: POSTER_JPEG_QUALITY
        });
        // Checked a THIRD time, on the other side of the capture. A screenshot is not
        // instantaneous and the view can be taken off screen while it is in flight — a tab
        // switch, the workspace changing, the client's own park landing from another path — and
        // the frame CDP hands back then is of a view nobody is looking at, which is exactly the
        // picture §3.6 exists to refuse. The client is holding a live view on screen for this
        // answer, so the only safe answer is the honest no.
        if (this.disposed || this.contents.isDestroyed() || !this.embedded) {
            return this.posterRefused('parked while the frame was being taken');
        }
        const data = isRecord(result) ? text(result['data']) : undefined;
        if (data === undefined) return this.posterRefused('the capture returned no data');
        // A poster is otherwise invisible from outside the process — the client paints it and the
        // view goes back — so the one line that says a real frame was taken, and how big it was,
        // is what a live check (or a "why did that menu feel slow") has to read.
        log(`web pane ${this.paneID}: poster ${String(data.length)} base64 bytes (tab ${this.tabID})`);
        return data;
    }

    /**
     * The other half of the poster's log line, and it earns its place: a refusal is the case
     * somebody will be looking into (a menu over a blank pane), it is invisible from outside the
     * process, and the REASON is the whole diagnosis — "parked while the frame was being taken"
     * and "the capture returned no data" are different bugs. Found exactly this way: a pane that
     * stopped postering after one slow capture, in a log that only recorded successes.
     */
    private posterRefused(reason: string): null {
        log(`web pane ${this.paneID}: poster refused - ${reason} (tab ${this.tabID})`);
        return null;
    }

    private applyZoom(): void {
        if (this.disposed || this.contents.isDestroyed()) return;
        // Electron stores zoom per ORIGIN in the session, so a navigation (or another tab of the
        // same pane on the same origin) can move it. Re-applying after every load is what keeps
        // it per-tab, as the spec's port note asks.
        try {
            this.contents.setZoomFactor(this.zoomFactor);
        } catch (error) {
            this.report(error, 'zoom');
        }
    }

    setZoom(factor: number): number {
        this.touch();
        this.zoomFactor = clampZoom(factor);
        this.applyZoom();
        return this.zoomFactor;
    }

    zoom(): number {
        return this.zoomFactor;
    }

    setVisible(visible: boolean): void {
        if (this.disposed) return;
        this.view.setVisible(visible);
    }

    hasKeyboardFocus(): boolean {
        if (this.disposed || this.contents.isDestroyed()) return false;
        return this.contents.isFocused();
    }

    setEmbedded(embedded: boolean): void {
        if (this.disposed || this.embedded === embedded) return;
        this.embedded = embedded;
        // #466: a placement wakes a sleeping view (after `./index.ts` has added it to the window,
        // so the view is already shown and only the throttling flag changes); a park starts the
        // count towards sleep.
        if (embedded) this.parkSleep.placed();
        else this.parkSleep.parked();
        // #467: on screen is in use; the count towards a discard starts at the park.
        if (embedded) this.idleDiscard.placed();
        else this.idleDiscard.parked();
        // A placement clears a pin an automation read left; a park keeps the page as it is - 
        // `./viewport-pin.ts` for why that second half is the whole point.
        void this.queueViewport(embedded ? 'placed' : 'parked');
    }

    /** `HostTab.pinViewport`: a parked view lays out at the automation viewport before a read. */
    pinViewport(): Promise<void> {
        if (this.disposed) return Promise.resolve();
        const release = this.use();
        // `settled`, not just `ready`: a rebuilt tab (#467) is laid out once it is back on its
        // page, so a read never measures the `about:blank` the rebuild starts on.
        return this.settled.then(() => this.queueViewport('automation-read')).finally(release);
    }

    /**
     * #466: put this parked view to sleep (`./park-sleep.ts` decides when).
     *
     * Throttling on is what lets Chromium tell the renderer it is hidden; the hide-and-show is the
     * visibility change that delivers it. The view ends VISIBLE in the holder whatever it was
     * before, because that is the only state the hide was measured to hold from: on Electron 43.4
     * a view the registry had hidden (an inactive tab) kept compositing when hidden again, and
     * gave its tiles back once shown. Nothing in the holder is ever drawn, and a tab switch or a
     * placement sets the view's visibility again anyway.
     */
    private doze(): void {
        if (this.disposed || this.contents.isDestroyed()) return;
        this.contents.setBackgroundThrottling(true);
        if (this.view.getVisible()) this.view.setVisible(false);
        this.view.setVisible(true);
        log(`web pane ${this.paneID} tab ${this.tabID}: asleep (parked, nothing using it)`);
    }

    /**
     * #466: wake a view `doze` put to sleep. Throttling off again, so the next park leaves it
     * awake, as every parked view used to be. On a view that is still in the holder this also
     * shows it to its renderer (Electron's `setBackgroundThrottling` calls `WasShown()` on a
     * hidden view), which is what makes a capture on it leave the page visible.
     */
    private wakeFromSleep(reason: ParkWakeReason): void {
        if (this.disposed || this.contents.isDestroyed()) return;
        this.contents.setBackgroundThrottling(false);
        log(`web pane ${this.paneID} tab ${this.tabID}: awake (${reason === 'placed' ? 'placed' : 'in use'})`);
    }

    /**
     * Something is about to use the page: wake it (#466) and keep it loaded (#467) until the
     * returned release, then for each one's delay again.
     */
    private use(): () => void {
        const awake = this.parkSleep.use();
        const loaded = this.idleDiscard.use();
        return () => {
            awake();
            loaded();
        };
    }

    /** `use` for a verb that is over as soon as it has started (a navigation, a zoom). */
    private touch(): void {
        this.use()();
    }

    setDiscardDelay(delayMs: number | null): void {
        if (this.disposed) return;
        this.idleDiscard.setDelay(delayMs);
    }

    /**
     * #467: the tab has been unused for the delay. Returns true when the discard is under way.
     *
     * The page gets the last word through its own `beforeunload`: `close({waitForBeforeUnload})`
     * asks it, and a page that would warn about unsaved changes (a half-written comment) keeps
     * itself loaded, the way it would keep a browser tab open. Electron grants the page a user
     * activation before asking, so any handler that cancels counts, and there is no dialog: an
     * unanswered `will-prevent-unload` simply cancels the close. Measured on Electron 43.4: a page
     * with no handler, or one whose handler does not cancel, is destroyed within a millisecond;
     * one that cancels (with `preventDefault` or the legacy return string) stays loaded and
     * working.
     */
    private tryDiscard(): boolean {
        if (this.disposed || this.contents.isDestroyed() || this.discarding !== null) return false;
        this.closeAsked = null;
        if (this.mayDiscard === undefined || this.onDiscarded === undefined) return false;
        const keep = this.contents.isCurrentlyAudible()
            ? 'playing audio'
            : this.contents.isDevToolsOpened()
              ? 'dev tools are open'
              : null;
        if (keep !== null) {
            log(`web pane ${this.paneID} tab ${this.tabID}: kept loaded (${keep})`);
            return false;
        }
        if (!this.mayDiscard(this)) return false;
        const record = this.discardRecord();
        const contents = this.contents;
        const settle = (outcome: string): void => {
            if (this.discarding !== record) return;
            this.discarding = null;
            clearTimeout(unanswered);
            contents.removeListener('will-prevent-unload', stay);
            log(`web pane ${this.paneID} tab ${this.tabID}: kept loaded (${outcome})`);
            this.idleDiscard.restart();
        };
        const stay = (): void => {
            settle('the page asked to stay');
        };
        contents.once('will-prevent-unload', stay);
        // A renderer too busy to answer `beforeunload` keeps its page, and is asked again after
        // another full delay. Should it answer "go ahead" later, the `destroyed` that follows is
        // still this discard (`closeAsked`), never a tab the page closed on its own.
        const unanswered = setTimeout(() => {
            this.closeAsked = record;
            settle('the page did not answer');
        }, DISCARD_ANSWER_MS);
        this.discardAnswer = unanswered;
        // Before `close`: a page with no `beforeunload` is destroyed inside the call.
        this.discarding = record;
        try {
            contents.close({ waitForBeforeUnload: true });
        } catch (error) {
            this.closeAsked = null;
            settle('the close threw');
            this.report(error, 'discard-close');
            return false;
        }
        return true;
    }

    /** #467: what the tab needs to come back as it was (`./tab-restore.ts`). */
    private discardRecord(): TabDiscardRecord {
        const history = this.contents.navigationHistory;
        return {
            url: this.url(),
            title: this.title(),
            restore: {
                entries: history.getAllEntries(),
                index: history.getActiveIndex(),
                zoomFactor: this.zoomFactor,
                lastAttemptedURL: this.lastAttemptedURL,
                failedLoad: this.failedLoad,
                navigated: this.navigated
            }
        };
    }

    /**
     * #467: put a rebuilt tab back on the entry it was discarded on, with the scripts already in.
     * A history navigation, so Chromium restores that entry's scroll position and form values.
     */
    private async resumeHistory(plan: RestorePlan, navigated: boolean, failedLoad: boolean): Promise<void> {
        // A tab that never left `about:blank` is back as it was.
        if (this.disposed || this.contents.isDestroyed() || plan.target === null) return;
        // Only now: the restore's own `about:blank` load is the bootstrap's, and stays as silent
        // as a fresh tab's (WEB-033). Its commit also cleared `failedLoad`, and an error card's
        // does not set it, so a tab that was showing the card is told so again here: `url()` then
        // reports the failed address and a reload retries it (§4.3).
        this.navigated = navigated;
        this.failedLoad = failedLoad;
        const loaded = this.loadSettled();
        this.contents.navigationHistory.goToIndex(plan.target);
        await loaded;
    }

    /** Resolves on the next `did-stop-loading`, or after `RESTORE_SETTLE_MS` whatever happens. */
    private loadSettled(): Promise<void> {
        return new Promise((resolve) => {
            const contents = this.contents;
            const done = (): void => {
                clearTimeout(timer);
                if (!contents.isDestroyed()) contents.removeListener('did-stop-loading', done);
                resolve();
            };
            const timer = setTimeout(done, RESTORE_SETTLE_MS);
            contents.once('did-stop-loading', done);
        });
    }

    /**
     * §16.5's `</>` button. Electron's `openDevTools({mode:'bottom'})` replaces the whole
     * WebKit private-SPI + container-view dance the Swift app needed; `undefined` means toggle,
     * which is what a button press is.
     */
    setDevTools(open?: boolean): boolean {
        if (this.disposed || this.contents.isDestroyed()) return false;
        this.touch();
        const wanted = open ?? !this.contents.isDevToolsOpened();
        try {
            if (wanted) this.contents.openDevTools({ mode: 'bottom' });
            else this.contents.closeDevTools();
        } catch (error) {
            this.report(error, 'devtools');
            return this.contents.isDevToolsOpened();
        }
        return wanted;
    }

    dispose(reason: DestroyReason): void {
        if (this.disposed) return;
        this.disposed = true;
        this.parkSleep.dispose();
        this.idleDiscard.dispose();
        this.discarding = null;
        this.closeAsked = null;
        if (this.discardAnswer !== null) clearTimeout(this.discardAnswer);
        // Issue #351: a hand-back waiting for this view to be placed has nothing left to focus.
        this.deferredFocus?.forgetTab(this.paneID, this.tabID);
        // §N29: a held focus event must not fire into a tab that no longer exists.
        this.focusGate.dispose();
        // §N30: and a commit racing the teardown must not move anyone's keyboard.
        this.navFocus.dispose();
        this.frames.clear();
        try {
            if (this.attached) this.contents.debugger.detach();
        } catch {
            // Already detached (the renderer went away first).
        }
        try {
            this.view.setVisible(false);
        } catch {
            // The view is already gone.
        }
        try {
            if (!this.contents.isDestroyed()) this.contents.close();
        } catch (error) {
            this.report(error, `tab-dispose (${reason})`);
        }
    }

    /** The Electron view, for whoever owns the window layout (today: the holder). */
    get contentsView(): WebContentsView {
        return this.view;
    }
}

/** Build the registry hooks that create/destroy/show real browser views. */
export function createTabHooks(options: TabFactoryOptions): {
    create(input: CreateTabInput<TabRestore>): HostTab;
    destroy(tab: HostTab, reason: DestroyReason): void;
    show(tab: HostTab, visible: boolean): void;
} {
    return {
        create(input) {
            return new ElectronTab(input, options);
        },
        destroy(tab, reason) {
            // Whoever else parented this view (the shell window, while embedded) drops it
            // first: `removeChildView` after `close()` is a throw, and a stale placement would
            // point the embed controller at a destroyed view.
            options.beforeDestroy?.(tab);
            const holder = options.holder();
            const view = tab instanceof ElectronTab ? tab.contentsView : null;
            if (view !== null) {
                try {
                    holder.contentView.removeChildView(view);
                } catch {
                    // Not parented (or the holder is gone) — disposal below still runs.
                }
            }
            tab.dispose(reason);
        },
        show(tab, visible) {
            tab.setVisible(visible);
        }
    };
}
