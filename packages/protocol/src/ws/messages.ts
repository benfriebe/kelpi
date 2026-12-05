/**
 * Client-sync protocol (WebSocket) — the NEW surface, not a compatibility contract.
 *
 * Two channels share one socket: JSON text frames carry the handshake, state sync, command
 * RPC, and reports; binary frames carry PTY traffic (see `./pty.js`). Design rules:
 * versioned handshake, additive within a generation, no domain logic — the daemon is the
 * only source of truth and clients are views.
 */

import type { JsonObject, JsonValue } from '../json.js';
import type { RunningServiceEntry } from '../replies/types.js';
import { AGENT_KINDS, type AgentKind, type PaneStatus } from '../wire/vocab.js';
import type { WsSettingsChangedMessage, WsSettingsSnapshot } from './settings.js';
import type { WsUpdateStateMessage } from './update.js';

/**
 * The client-sync generation a `hello` must match exactly.
 *
 *   - 2 added plugin pane records that generation 1 clients cannot safely render.
 *   - 3 adds nested workspaces (app-state-core.md §2.9): `childOrder` / `childrenCollapsed` on a
 *     workspace, and the `nest-workspaces` / `set-workspace-children-collapsed` verbs. A nested
 *     workspace lives only in its parent's `childOrder`, so a generation 2 client would show no
 *     row for it at all; it is refused instead, and told to update.
 *   - 4 adds workspace tabs (workspace-feature.md §12): `tabs` / `activeTabID` on a workspace and
 *     on `layout-changed`, and the `workspace-tab-*` / `pane-move-to-*tab` verbs. A generation 3
 *     client would place only the tab on screen and keep every other tab's panes mounted where
 *     nobody can see or reach them, so it is refused instead, and told to update.
 *
 * Independent of `PROTOCOL_VERSION` (the process generation that names the run-dir files) from 3
 * on: a client-only change must not move the run dir, or an updated app would start a second
 * daemon beside the running one instead of handing it off.
 */
export const WS_PROTOCOL_VERSION = 4;

export const WS_CLIENT_KINDS = ['electron', 'browser', 'cli'] as const;
export type WsClientKind = (typeof WS_CLIENT_KINDS)[number];

export interface WsClientInfo {
    readonly kind: WsClientKind;
    readonly name?: string;
    readonly version?: string;
    /**
     * Optional capability tokens (M6). `web-pane-host` claims the web-pane host slot at
     * handshake time — the same effect as sending `host-register` right after `hello`.
     */
    readonly capabilities?: readonly string[];
    /**
     * Window identity (embedded web panes). The Electron shell mints one id per shell window:
     * its **host** connection declares it here, and the UI loaded in that window repeats it on
     * every `web-geometry-report` (it rides the window URL as `?shellWindow=<id>`). That
     * pairing is what lets the daemon tell the host "this rect came from your own window" —
     * geometry from a plain browser matches nothing, which is why a browser keeps seeing the
     * placeholder card instead of a native view.
     */
    readonly windowID?: string;
}

// ── client → server ─────────────────────────────────────────────────────────────────

/** First frame on every connection; nothing else is accepted before it. */
export interface WsHelloMessage {
    readonly type: 'hello';
    readonly protocolVersion: number;
    /** Contents of the daemon's 0600 `.token` file (or a tailnet-issued token). */
    readonly token: string;
    readonly client: WsClientInfo;
    /** Last delta seq the client applied; lets the daemon send deltas instead of a snapshot. */
    readonly resumeFromSeq?: number;
}

/** Attach a pane's PTY stream: the daemon replays state, then goes live. */
export interface WsAttachPaneMessage {
    readonly type: 'attach-pane';
    readonly paneID: string;
    /** Omit both for a hidden viewer; the daemon replays its current grid without resizing. */
    readonly cols?: number;
    readonly rows?: number;
}

export interface WsDetachPaneMessage {
    readonly type: 'detach-pane';
    readonly paneID: string;
}

/** Client-measured geometry; the daemon resizes the PTY and its terminal state. */
export interface WsResizePaneMessage {
    readonly type: 'resize-pane';
    readonly paneID: string;
    readonly cols: number;
    readonly rows: number;
    /**
     * "Act on this even though the numbers have not changed" (#166).
     *
     * A geometry report is normally idempotent: the daemon applies the owner's and caches
     * everybody else's, and a client suppresses a report that repeats the last one it sent, which
     * is what keeps a drag storm to one message per settled gesture. Two moments need the opposite
     * and neither involves the box moving at all, because what changed is WHO SIZES THE PTY:
     *
     *   - the client that has just TAKEN size control has been reporting the same grid all along
     *     as a cached non-owner, and this is the report that claims the PTY for it;
     *   - the client that has just LOST it needs a fresh replay at the new owner's grid, and the
     *     daemon's only "re-seed me" path is the replay it already sends a non-owner whose
     *     geometry report CHANGED (`ws/sync.ts`). A forced report takes that path unconditionally.
     *
     * Absent means exactly what it always meant. An older daemon ignores the field and a newer one
     * treats its absence as `false`, so neither direction of the mix needs to know about it.
     */
    readonly force?: boolean;
}

/**
 * Claim size control (terminal-surface.md §5.1). PTY geometry follows exactly ONE client at
 * a time — the size owner — so two attached UIs with different windows stop fighting over
 * cols/rows. A newly connecting UI claims ownership on its first `attach-pane` (the
 * last-connected-wins behaviour users already know); this verb is how an earlier UI takes it
 * back without reconnecting. The daemon answers with a `size-control` broadcast and applies
 * the taker's last-reported geometry to every pane it is attached to.
 */
export interface WsTakeSizeControlMessage {
    readonly type: 'take-size-control';
}

/**
 * Focus is daemon-canonical (last report from any client wins) so focused-pane-dependent
 * commands keep their CLI semantics.
 */
export interface WsFocusReportMessage {
    readonly type: 'focus-report';
    readonly workspaceID: string;
    readonly paneID: string | null;
    /**
     * Record-only: the daemon records it as this connection's focus and dispatches nothing.
     * Sent for focus the client did not choose: its last report re-asserted after a reconnect,
     * before it has the new snapshot, and the report it makes because it SAW focus move (it now
     * shows another tab or workspace). Either can predate what other clients did meanwhile
     * (another pane focused, another tab shown), and a stale one must not pull every client back
     * (workspace-feature.md §12.6).
     */
    readonly replay?: true;
}

/**
 * Which panes this client is actually rendering, and whether its document is visible.
 * Drives PTY stream fan-out and notification suppression (a client showing a focused pane
 * suppresses that pane's desktop notification).
 */
export interface WsVisibilityReportMessage {
    readonly type: 'visibility-report';
    readonly workspaceID: string;
    readonly visiblePaneIDs: readonly string[];
    readonly documentVisible: boolean;
}

/**
 * #472: whether the window this client runs in has focus, so a pane only counts as watched while
 * the user is in that window (agent-lifecycle.md §7.1). A visible document is not enough:
 * Chromium keeps `visibilityState` visible after an app switch unless the next app covers the
 * window completely. Its own message rather than a field of the visibility report, because a
 * visibility report also re-asserts the active workspace (which opens a collapsed parent group),
 * and a window focusing or blurring must not do that. Additive: a daemon that predates it ignores
 * an unknown type silently, and a client that never sends it (an older one, a phone) keeps the
 * old rule. `null` takes a previous answer back.
 */
export interface WsWindowFocusReportMessage {
    readonly type: 'window-focus-report';
    readonly windowFocused: boolean | null;
}

/** A control-protocol request object (the same verbs), answered by `command-reply`. */
export interface WsCommandMessage {
    readonly type: 'command';
    readonly id: string;
    readonly payload: JsonObject;
}

export interface WsPingMessage {
    readonly type: 'ping';
    readonly id: string;
}

/**
 * Phone push (agent-lifecycle.md §7.8): this phone's page went on or off screen. While it is on
 * screen the daemon pushes the phone nothing. Its own report rather than `documentVisible`,
 * which rides the workspace visibility report a phone sends a host only once it has opened one
 * of that host's workspaces. Additive: a daemon that predates it ignores an unknown type.
 */
export interface WsPushPresenceMessage {
    readonly type: 'push-presence';
    readonly visible: boolean;
}

/** A rectangle in the reporting client's own coordinate space. */
export interface WsRect {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
}

/**
 * Where a web pane's PAGE AREA sits inside the reporting client's viewport (embedded web
 * panes).
 *
 * The client draws a web pane's chrome (URL bar, tab strip, nav buttons) and leaves the page
 * area empty; the pixels come from a native `WebContentsView` the Electron shell owns. The
 * client is the only party that knows where that hole is, so it reports the rect — in **CSS
 * pixels, relative to the viewport** — and the daemon forwards it to the web-pane host as a
 * `pane-geometry` notification (`daemon/src/webpane/HOST_PROTOCOL.md` §3.1).
 *
 * Two rules keep it honest:
 *   - it is a **report**, not a command: no reply, and a daemon with no host drops it;
 *   - `shellWindowID` is the client's claim to be the page inside a shell window (from
 *     `?shellWindow=`). The host only acts on geometry whose id matches its own window, so a
 *     browser tab reporting rects cannot move a desktop user's views around.
 */
export interface WsWebGeometryReportMessage {
    readonly type: 'web-geometry-report';
    readonly paneID: string;
    /** The pane's active tab, so a tab switch re-targets the embedded view. */
    readonly tabID?: string;
    readonly rect: WsRect;
    /** False when the pane is not on screen (zoomed away, workspace switched, unmounted). */
    readonly visible: boolean;
    /** `window.devicePixelRatio`: display scale × page zoom, which the host divides out. */
    readonly devicePixelRatio: number;
    readonly shellWindowID?: string;
}

/**
 * "Take the user to this pane" — the shell's notification click, arriving over its own
 * connection because only a CLIENT can perform the §8.5 focus ordering (activate the
 * workspace, focus the pane last).
 *
 * `windowID` scopes it to the UI running in that shell window; without one every attached
 * client reveals (the CLI/automation case).
 */
export interface WsRevealRequestMessage {
    readonly type: 'reveal-request';
    readonly workspaceID: string;
    readonly paneID: string;
    readonly windowID?: string;
}

// ── host channel (M6 web panes) ─────────────────────────────────────────────────────

/**
 * The daemon is headless: browser views live in the Electron shell, so every web-pane verb
 * that needs a real page is forwarded to a **host** — the one WS client that claimed the
 * `web-pane` role. Exactly one host is active at a time; a second registration takes over and
 * the previous host is told with `host-revoked` (`reason: 'superseded'`).
 *
 * Full contract, including the RPC verb table the host must implement:
 * `packages/daemon/src/webpane/HOST_PROTOCOL.md`.
 */
export const WS_HOST_ROLES = ['web-pane'] as const;
export type WsHostRole = (typeof WS_HOST_ROLES)[number];

/** Claim the role. Sent after `hello`; re-sending re-claims (last registration wins). */
export interface WsHostRegisterMessage {
    readonly type: 'host-register';
    readonly role: WsHostRole;
    /** Diagnostics only (shows up in daemon logs). */
    readonly name?: string;
    /**
     * The host's own window identity, for matching `web-geometry-report`s (see
     * `WsClientInfo.windowID`). A `hello` that claims the role by capability declares it
     * there instead.
     */
    readonly windowID?: string;
}

/** Give the role up without dropping the connection. */
export interface WsHostUnregisterMessage {
    readonly type: 'host-unregister';
    readonly role?: WsHostRole;
}

/** The answer to one `host-rpc`. `reply` is the `{ok:…}` envelope the CLI will see. */
export interface WsHostRpcReplyMessage {
    readonly type: 'host-rpc-reply';
    readonly id: string;
    readonly reply: JsonObject;
}

/**
 * Unsolicited host → daemon traffic: console lines (ring-buffered + streamed), URL/title
 * mirroring, element-picker payloads, and tab teardown the host performed on its own.
 */
export const WS_HOST_EVENTS = ['console', 'page-state', 'inspect', 'tab-closed'] as const;
export type WsHostEventKind = (typeof WS_HOST_EVENTS)[number];

export interface WsHostEventMessage {
    readonly type: 'host-event';
    readonly event: WsHostEventKind;
    readonly paneID: string;
    readonly tabID?: string;
    readonly payload: JsonObject;
}

/**
 * §SET-200 / §SET-201: what the OS said when the shell registered the global hotkey.
 *
 * The Swift reducer keeps the reason string in state and Settings ▸ Keybindings renders it as an
 * inline warning. Here the registrar is a different PROCESS (Electron `globalShortcut`), so the
 * outcome has to travel — shell → daemon → every client — before Settings can show it. The
 * shell reports after every attempt: the one at launch (`source: 'launch'`, §8.4's config-load
 * path, where the failing value is deliberately KEPT so the user can see and edit it) and every
 * re-registration a config write triggers (`source: 'settings'`).
 *
 * `ok: true` clears a standing warning, so re-recording a chord that works removes the message
 * without anything having to remember it was there.
 *
 * Both a client → daemon report and, re-broadcast unchanged, a daemon → client push: the shell
 * is a WS client like any other, and the daemon is the only thing every window shares.
 */
export interface WsHotkeyStatusMessage {
    readonly type: 'hotkey-status';
    /** The accelerator actually registered; null when the hotkey is unset or was rejected. */
    readonly accelerator: string | null;
    /** The config-file spelling that was asked for (`"ctrl+alt+space"`); null when unset. */
    readonly configString: string | null;
    readonly ok: boolean;
    /** The OS's reason on a failure ("This shortcut is already claimed by another app."). */
    readonly error: string | null;
    readonly source: 'launch' | 'settings';
}

export const WS_HOTKEY_STATUS_MESSAGE = 'hotkey-status';

/**
 * §AGNT-056: the app became active (or stopped being active), reported by the shell.
 *
 * The Swift reads `NSApplication.didBecomeActiveNotification` in the view that owns the pane
 * grid and re-schedules the 600 ms focus-dwell clear from there — the acknowledgment happens
 * when the user comes BACK, which is the whole reason for the delay. Here the grid is in a
 * different process from the thing that knows about activation, so the fact has to travel:
 * shell → daemon → the client running in that window.
 *
 * `windowID` scopes it exactly as `reveal-request` is scoped, for a sharper reason: two shell
 * windows on one daemon are independently active, so an unscoped report would suspend a second
 * window's timers because the first one lost focus. A report with no `windowID` applies
 * everywhere (the single-window and automation case).
 *
 * Deliberately NOT remembered by the daemon: activation is a transient about a window that may
 * already be gone, and a replayed one would tell a fresh client something false about itself. A
 * client that has heard nothing assumes it is active — the same assumption a browser tab makes
 * before its first `visibilitychange`.
 *
 * Both a client → daemon report and, relayed unchanged, a daemon → client push (the shell is a
 * WS client like any other, exactly as `hotkey-status` is).
 */
export const WS_SHELL_ACTIVATION_MESSAGE = 'shell-activation';

export interface WsShellActivationMessage {
    readonly type: typeof WS_SHELL_ACTIVATION_MESSAGE;
    /** True on activate/focus, false on deactivate/blur. */
    readonly active: boolean;
    /** The shell window this is about; absent = every client. */
    readonly windowID?: string;
}

/**
 * §WS-151: how many workspaces this window's sidebar has multi-selected, reported by the client.
 *
 * `shell-activation` in the other direction, and for the mirror-image reason. The shipped app's
 * File ▸ "Deselect All Workspaces" is `.disabled(store.selectedWorkspaceIDs.isEmpty)` — one
 * reducer, one menu, no distance between them (`NexCommands.swift:49-57`). Here the menu is in
 * the main process and the selection is client-local state in the page, so the fact has to
 * travel: client → daemon → the shell that owns that window's menu.
 *
 * `windowID` scopes it exactly as `shell-activation` does: two shell windows have two menus and
 * two independent selections. An unscoped report is every shell's (the single-window case).
 *
 * Deliberately NOT remembered by the daemon, for the same reason activation is not: it describes
 * a moment, and a client that has said nothing has nothing selected — which is also the state a
 * freshly built menu is in, so silence and the truth agree.
 *
 * A count rather than a boolean: it costs the same on the wire, and a boolean would have to be
 * widened the first time a row wants to say "Delete N Workspaces…".
 */
export const WS_WORKSPACE_SELECTION_MESSAGE = 'workspace-selection';

export interface WsWorkspaceSelectionMessage {
    readonly type: typeof WS_WORKSPACE_SELECTION_MESSAGE;
    /** How many workspaces are multi-selected right now; 0 = none. */
    readonly selected: number;
    /** The shell window this is about; absent = every shell. */
    readonly windowID?: string;
}

/**
 * The root arrangement's half of the macOS title bar: whether this window's toolbar is hidden.
 *
 * The window is `hiddenInset`, so its traffic lights are drawn over the page at the toolbar's
 * leading edge (`shell/src/titlebar.ts`). With the toolbar hidden (Zen Mode, or View ▸ Toggle
 * Toolbar) they would land on the first pane's header, where a click meant for the pane closes
 * the window, so the shell hides them for as long as the page says the toolbar is hidden. The
 * arrangement is client-local state in the page and the buttons belong to the main process, so
 * the fact travels client → daemon → the shell that owns that window, exactly as
 * `workspace-selection` does.
 *
 * Not remembered by the daemon, for the same reason: the shell shows the buttons again whenever
 * its page navigates or reloads, and the page re-reports on every (re)connect, so a page that
 * has said nothing and a window with its buttons showing are the same state.
 */
export const WS_WINDOW_CHROME_MESSAGE = 'window-chrome';

export interface WsWindowChromeMessage {
    readonly type: typeof WS_WINDOW_CHROME_MESSAGE;
    /** True while the page's toolbar band is hidden. */
    readonly titleBarHidden: boolean;
    /** The shell window this is about; absent = every shell. */
    readonly windowID?: string;
}

/**
 * How many workspace tabs the window draws (workspace-feature.md §12), for the shell that owns
 * it: Close Tab and Show Next / Previous Tab grey out with one tab, and a web page keeps the
 * tab chords the window would not use (⌥⌘N past the last tab, ⌥⌘[ / ⌥⌘] with one tab), since
 * the shell takes a chord from the page before the window is asked (`shell/src/webhost/keys.ts`).
 * Routed and not remembered exactly as `window-chrome` is; the page re-reports on every
 * (re)connect and whenever the count changes. 0 = no workspace is drawn.
 */
export const WS_WINDOW_TABS_MESSAGE = 'window-tabs';

export interface WsWindowTabsMessage {
    readonly type: typeof WS_WINDOW_TABS_MESSAGE;
    /** The number of tabs in the workspace the window draws; 0 when it draws none. */
    readonly tabs: number;
    /** The shell window this is about; absent = every shell. */
    readonly windowID?: string;
}

/**
 * #283: the generic "choose a folder" round trip, the one desktop gesture that needs an ANSWER.
 *
 * The shell has no preload, so the page cannot open a native panel itself and the main process
 * cannot hand a value back to the page directly: the daemon is the only channel between them
 * (`daemon/src/ws/desktop.ts`). Every other desktop gesture is one-way, and `open-file-dialog`
 * gets away with that because its answer is an `open` the daemon acts on. A chosen DIRECTORY is
 * only useful to the page that asked (Settings ▸ Repositories scans it, the inspector adds it),
 * so the loop is closed explicitly:
 *
 *   1. client → daemon: the `shell-action` command with action `choose-folder-dialog`, a fresh
 *      `request_id` and the client's `window_id`. The daemon remembers which connection asked
 *      and broadcasts `shell-action` (`requestID`, `windowID`) to the shells, exactly as it does
 *      for ⌘O, so only the named window's shell raises a panel.
 *   2. shell → daemon: `choose-folder-answer`, carrying the same `requestID` and the chosen path,
 *      or null when the user cancelled (or the panel could not be shown).
 *   3. daemon → the ONE client that asked: `choose-folder-result`, same fields. Not a fan-out: a
 *      path on this machine is nobody else's business, and a browser attached from another
 *      machine has no use for it.
 *
 * Who may take part is part of the contract, because the `shell-action` broadcast (id and window
 * included) reaches every attached session:
 *
 *   - only the OWNER may ask: a session authenticated with a paired-device token is refused, so a
 *     phone cannot raise a panel on the desktop and learn the path chosen in it;
 *   - only the shell of the named window may answer: its status connection says so in its
 *     `hello` (`CHOOSE_FOLDER_CAPABILITY` plus its `windowID`), and an answer from any other
 *     session, however well it copied the ids, is dropped.
 *
 * A request is refused at once when no such shell is attached for the window (an older shell, or
 * one whose status connection is down), and a pending one is answered with null when that shell
 * disconnects or the pending set overflows, so the page hears "no" rather than waiting. The
 * requester keeps the promise open for at most `CHOOSE_FOLDER_TIMEOUT_MS`, and the daemon forgets
 * a pending request after the same interval; that bound is the last resort, not the usual path.
 */
export const CHOOSE_FOLDER_DIALOG_ACTION = 'choose-folder-dialog';
/** The `hello` capability a shell's status connection declares when it can answer the loop. */
export const CHOOSE_FOLDER_CAPABILITY = 'choose-folder';
export const WS_CHOOSE_FOLDER_ANSWER_MESSAGE = 'choose-folder-answer';
export const WS_CHOOSE_FOLDER_RESULT_MESSAGE = 'choose-folder-result';

/**
 * How long a folder request may stay unanswered. Generous on purpose: the panel is a native
 * dialog a person may leave open while they look for the right directory, and the only cost of a
 * long wait is one pending entry. What it bounds is a request whose answer can never arrive.
 */
export const CHOOSE_FOLDER_TIMEOUT_MS = 10 * 60_000;

/** Shell → daemon: the panel closed. */
export interface WsChooseFolderAnswerMessage {
    readonly type: typeof WS_CHOOSE_FOLDER_ANSWER_MESSAGE;
    /** The `request_id` the client minted; the daemon routes the answer by it. */
    readonly requestID: string;
    /** The absolute directory chosen; null = cancelled. */
    readonly path: string | null;
    /** The window the request named (the daemon drops an answer without it). */
    readonly windowID: string;
}

/** Daemon → the requesting client: the answer to its `choose-folder-dialog`. */
export interface WsChooseFolderResultMessage {
    readonly type: typeof WS_CHOOSE_FOLDER_RESULT_MESSAGE;
    readonly requestID: string;
    readonly path: string | null;
    readonly windowID?: string;
}

/**
 * #288: the second request/answer round trip, the path of a file dropped from Finder.
 *
 * A drop onto a terminal types the dropped paths (TERM-040), but a page cannot read them:
 * Chromium keeps file paths out of `text/uri-list` for a Finder drag (`web_drag_dest_mac.mm`,
 * "To avoid exposing file system paths to web content"), Electron removed `File.path`, and its
 * replacement `webUtils.getPathForFile` needs the preload this shell deliberately does not have.
 * The main process CAN resolve one: it attaches `webContents.debugger` to its own window and
 * asks `DOM.getFileInfo` for the path behind a `File` the page is holding. So the loop is
 * #283's, with the `File`s parked on the page in between:
 *
 *   1. the client puts the dropped `File`s on `globalThis[DROPPED_FILES_STASH]` (a `Map`) under
 *      a fresh `request_id`, and sends `shell-action` with action `resolve-dropped-files`, that
 *      id and its `window_id`. The daemon admits it exactly as it admits a folder request (owner
 *      only, a shell able to answer attached for that window) and broadcasts it;
 *   2. that window's shell reads the stash entry over CDP, resolves each `File`, deletes the
 *      entry, and sends `dropped-files-answer` with the paths it found;
 *   3. the daemon relays `dropped-files-result` to the ONE connection that asked.
 *
 * What the page then does with the paths (escape them and type them into the pane it was
 * dropped on) is its own business, so the daemon never sees which pane that was.
 *
 * The stash is not a capability. It lives on the Kelpi UI page, which is already owner-trusted
 * (it can type anything into any PTY through `drop-text`, so learning a path gives it nothing
 * new), and plugin views are opaque-origin sandboxed iframes that cannot reach it. The main
 * process only ever reads `File` objects out of it, and the request id is the only value it
 * interpolates (`shell/src/dropped-files.ts` has the whole argument).
 */
export const RESOLVE_DROPPED_FILES_ACTION = 'resolve-dropped-files';
/** The `hello` capability a shell's status connection declares when it can answer the loop. */
export const RESOLVE_DROPPED_FILES_CAPABILITY = 'resolve-dropped-files';
export const WS_DROPPED_FILES_ANSWER_MESSAGE = 'dropped-files-answer';
export const WS_DROPPED_FILES_RESULT_MESSAGE = 'dropped-files-result';
/** The page global both halves agree on: a `Map<request_id, File[]>`. */
export const DROPPED_FILES_STASH = '__kelpiDroppedFiles';

/**
 * How long a dropped-file request may stay unanswered. Short, unlike the folder panel's: no
 * person is in the loop, just one CDP round trip, so a request still open after this is one
 * whose answer is never coming, and the user is waiting to see their path appear.
 */
export const DROPPED_FILES_TIMEOUT_MS = 15_000;
/** At most this many paths ride one answer; a drop bigger than this is truncated, not refused. */
export const MAX_DROPPED_FILES = 256;

/**
 * #382: the third round trip, the paths of files COPIED to the clipboard (CleanShot's Copy, or
 * any copy that leaves a file link and no text).
 *
 * A pasteboard holding a file link is invisible to the page: Chromium's async clipboard hides
 * the file and, with it, the image beside it (a Finder Copy carries the file's icon too, and
 * pasting that icon would be wrong), so `clipboard.read()` answers one item with no types. The
 * main process reads the link directly from its own pasteboard. ⌘V then types the paths exactly
 * as a drop of the same files does (terminal-surface.md section 12.2).
 *
 * The loop is #288's without the stash: the client sends `shell-action` with action
 * `resolve-clipboard-files`, its `request_id` and `window_id`; the daemon admits it under the
 * same rules (owner only, a shell declaring `RESOLVE_CLIPBOARD_FILES_CAPABILITY` attached for that
 * window); the shell answers with the SAME frame a drop does, `dropped-files-answer`, and the
 * daemon relays a `dropped-files-result`. The payload is identical (paths, unresolved, error), so
 * the frames are shared and named for the first loop that used them.
 *
 * Nothing new is exposed: the asker is the owner-trusted UI page, which can already read the
 * clipboard's text and type anything into any PTY, and any owner session can run `pbpaste`.
 */
export const RESOLVE_CLIPBOARD_FILES_ACTION = 'resolve-clipboard-files';
/** The `hello` capability a shell's status connection declares when it can answer the loop. */
export const RESOLVE_CLIPBOARD_FILES_CAPABILITY = 'resolve-clipboard-files';
/**
 * How long a clipboard-files request may stay unanswered. Shorter than a drop's: the shell's read
 * is local and synchronous, and a path typed seconds after ⌘V would land in whatever the user
 * typed since.
 */
export const CLIPBOARD_FILES_TIMEOUT_MS = 3_000;

/** Shell → daemon: what the stash entry (or, for #382, the pasteboard) resolved to. */
export interface WsDroppedFilesAnswerMessage {
    readonly type: typeof WS_DROPPED_FILES_ANSWER_MESSAGE;
    readonly requestID: string;
    /** Every absolute path found, in drop order. Empty when none could be resolved. */
    readonly paths: readonly string[];
    /** How many stashed items had no path on disk (an image dragged out of a web page). */
    readonly unresolved: number;
    /** Why nothing could be read at all (the debugger would not attach, the stash was gone). */
    readonly error?: string;
    /** The window the request named (the daemon drops an answer without it). */
    readonly windowID: string;
}

/** Daemon → the requesting client: the answer to its `resolve-dropped-files` or `resolve-clipboard-files`. */
export interface WsDroppedFilesResultMessage {
    readonly type: typeof WS_DROPPED_FILES_RESULT_MESSAGE;
    readonly requestID: string;
    readonly paths: readonly string[];
    readonly unresolved: number;
    readonly error?: string;
    readonly windowID?: string;
}

export type WsClientMessage =
    | WsHelloMessage
    | WsAttachPaneMessage
    | WsDetachPaneMessage
    | WsResizePaneMessage
    | WsTakeSizeControlMessage
    | WsFocusReportMessage
    | WsVisibilityReportMessage
    | WsWindowFocusReportMessage
    | WsCommandMessage
    | WsPingMessage
    | WsPushPresenceMessage
    | WsWebGeometryReportMessage
    | WsRevealRequestMessage
    | WsHostRegisterMessage
    | WsHostUnregisterMessage
    | WsHostRpcReplyMessage
    | WsHostEventMessage
    | WsHotkeyStatusMessage
    | WsShellActivationMessage
    | WsWorkspaceSelectionMessage
    | WsWindowChromeMessage
    | WsWindowTabsMessage
    | WsChooseFolderAnswerMessage
    | WsDroppedFilesAnswerMessage
    | WsUpdateStateMessage;

// ── server → client ─────────────────────────────────────────────────────────────────

/**
 * What the daemon's optional TCP control listener actually did (§SET-021 / §AGNT-005).
 *
 * The config file says which port was ASKED for; only the daemon knows whether the bind
 * succeeded. Settings ▸ General ▸ Network reads its port field out of the settings snapshot and
 * its *state* out of this, so the row can say "listening on 19400" or "port 19400 unavailable:
 * EADDRINUSE" instead of a hopeful "takes effect on the next daemon start".
 *
 * Rides on `welcome` for the same reason settings do: it is not domain state, no `DomainEvent`
 * describes it, and a delta replay must never touch it. It changes only when the daemon
 * restarts, and every reconnect re-sends it.
 */
export interface WsTcpTransportStatus {
    /** The port `tcp-port` asked for. */
    readonly requested: number;
    readonly host: string;
    /** The port actually listening; null when the bind failed. */
    readonly bound: number | null;
    /** The bind failure, ready to show a user; null when it bound. */
    readonly error: string | null;
}

export interface WsTransportStatus {
    /** null = no TCP listener was configured — NOT the same as one that failed to bind. */
    readonly tcp: WsTcpTransportStatus | null;
    /**
     * The CLI-compat socket's bind failure (typically another Kelpi — the Swift app — owning
     * `/tmp/kelpi.sock`), or null/absent while it serves. Additive: an older client ignores it.
     * A degraded compat socket is not a degraded daemon (panes route via their injected
     * `KELPI_SOCKET`), but Settings ▸ Network must be able to say where plain-terminal `kelpi`
     * commands are going.
     */
    readonly compat?: { readonly path: string; readonly error: string } | null;
}

/**
 * `transport-changed`: the daemon re-bound (or dropped) a listener while clients were attached
 * (§AGNT-005's live re-bind).
 *
 * Its own message rather than a field on `settings-changed`, because the two say different
 * things: `settings-changed` carries what the config FILE says, this carries what the listener
 * actually DID. A client that predates it ignores an unknown message type, which is exactly the
 * additive behaviour the protocol assumes everywhere else.
 */
export const WS_TRANSPORT_CHANGED_MESSAGE = 'transport-changed';

export interface WsTransportChangedMessage {
    readonly type: typeof WS_TRANSPORT_CHANGED_MESSAGE;
    readonly transport: WsTransportStatus;
}

export interface WsWelcomeMessage {
    readonly type: 'welcome';
    readonly protocolVersion: number;
    readonly clientID: string;
    readonly daemon: {
        readonly version: string;
        readonly build: string;
        readonly pid: number;
        /**
         * §APP-069: the daemon HOST's home directory, for display only — the client abbreviates
         * the daemon-side paths it renders (`~/code/kelpi`). Additive; absent = do not abbreviate.
         */
        readonly home?: string;
    };
    /**
     * The daemon's config-file settings (M8). Rides here rather than in `snapshot` because
     * settings are not domain state — see `./settings.ts` for the reasoning. Absent on a
     * daemon that predates settings sync; later changes arrive as `settings-changed`.
     */
    readonly settings?: WsSettingsSnapshot;
    /**
     * §SET-021: what happened to the control listeners this daemon was configured with.
     * Additive — absent on a daemon that predates it, which a client must read as "unknown",
     * never as "everything bound".
     */
    readonly transport?: WsTransportStatus;
}

export const WS_REJECTION_CODES = ['protocol-mismatch', 'unauthorized', 'server-error'] as const;
export type WsRejectionCode = (typeof WS_REJECTION_CODES)[number];

/**
 * The machine-readable half of a rejection, one level finer than `code`.
 *
 * It exists because the WS upgrade itself can no longer say why it refused: a browser sees
 * every failed upgrade as `onerror` + close 1006 and retries forever, so token checking moved
 * into the handshake (`daemon/src/ws/sync.ts`). A client that gets `bad-token` knows to stop
 * retrying AND to forget whatever token it remembered, which `code: 'unauthorized'` alone
 * cannot tell it apart from, say, a tailnet policy refusal.
 *
 * Additive by design: an unknown reason must be treated as "no reason given".
 */
export const WS_REJECTION_REASONS = [
    /** No token, or one that does not match the daemon's run-dir token. */
    'bad-token',
    /** The client speaks a different client-protocol generation. */
    'protocol-mismatch',
    /** Something other than `hello` arrived first. */
    'expected-hello',
    /** The connection sat open without completing a handshake. */
    'hello-timeout',
    /**
     * The paired device this session authenticated as was revoked (`kelpid devices revoke`)
     * while the session was OPEN — the daemon cuts it live rather than waiting for the socket
     * to drop. Unlike `bad-token` this can arrive after `welcome`, mid-stream.
     */
    'revoked'
] as const;
export type WsRejectionReason = (typeof WS_REJECTION_REASONS)[number];

/** Sent instead of `welcome`; the socket closes right after. */
export interface WsRejectedMessage {
    readonly type: 'rejected';
    readonly code: WsRejectionCode;
    readonly message: string;
    readonly protocolVersion: number;
    /** Finer-grained cause; absent on older daemons. */
    readonly reason?: WsRejectionReason;
}

/** Full state, sent on attach and after any resync. `seq` anchors the delta stream. */
export interface WsSnapshotMessage {
    readonly type: 'snapshot';
    readonly seq: number;
    readonly state: JsonObject;
}

/**
 * The delta vocabulary is the daemon store's own `DomainEvent` union — the daemon serializes
 * its events verbatim (`daemon/src/ws/serialize.ts`) and clients replay them with the daemon's
 * `applyDomainEvents`, so anything declared here that the store does not emit is a lie. The
 * shapes below are therefore transcribed from `daemon/src/store/types.ts` `DomainEvent`, with
 * the domain records (workspace envelope, pane, group, layout tree, …) left as JSON: the
 * protocol package is deliberately dependency-free and must not import the daemon.
 *
 * Two fields differ from the in-daemon shape because `serialize.ts` rewrites them:
 * `workspace-upserted.workspace` carries `recentlyClosedCount` instead of the undo stack, and
 * the snapshot's app-level `homeDirectory` is dropped entirely.
 */
export const WS_DELTA_KINDS = [
    'workspace-upserted',
    'workspace-removed',
    'pane-upserted',
    'pane-removed',
    'layout-changed',
    'focus-changed',
    'sync-changed',
    'agent-status-changed',
    'group-upserted',
    'group-removed',
    'order-changed',
    'active-workspace-changed',
    'label-presets-changed',
    'repos-changed'
] as const;
export type WsDeltaKind = (typeof WS_DELTA_KINDS)[number];

/** `pane-upserted` names which lane of the workspace the pane lives in. */
export const WS_PANE_LANES = ['visible', 'parked'] as const;
export type WsPaneLane = (typeof WS_PANE_LANES)[number];

/**
 * Phase 2 Chat (agent-lifecycle.md §1.5): every pane a client receives, in a `snapshot` and on
 * `pane-upserted`, carries `transcript`, the agent whose transcript the daemon has found for the
 * pane's current session, or null when it has none (no hooks, a file the agent has not written
 * yet, a pane that is not an agent's). It says only WHICH agent: the file's path stays in the
 * daemon (`agentTranscriptPath`, dropped by `serializePane`), and the transcript verbs resolve the
 * file from the pane id. Additive within generation 4: a daemon that predates it sends no key,
 * which reads as null (`paneTranscriptFromWire`).
 */
export type WsPaneTranscript = AgentKind | null;

/** A wire pane's `transcript`; anything but a known agent kind (an older daemon's absent key) is null. */
export function paneTranscriptFromWire(pane: unknown): WsPaneTranscript {
    if (typeof pane !== 'object' || pane === null) return null;
    const value = (pane as { readonly transcript?: unknown }).transcript;
    return AGENT_KINDS.find((kind) => kind === value) ?? null;
}

export type WsDeltaEvent =
    | { readonly kind: 'workspace-upserted'; readonly id: string; readonly workspace: JsonObject }
    | { readonly kind: 'workspace-removed'; readonly id: string }
    | {
          readonly kind: 'pane-upserted';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly lane: WsPaneLane;
          readonly index: number;
          readonly pane: JsonObject;
      }
    | { readonly kind: 'pane-removed'; readonly workspaceID: string; readonly paneID: string }
    | {
          readonly kind: 'layout-changed';
          readonly workspaceID: string;
          readonly layout: JsonValue;
          readonly zoomedPaneID: string | null;
          readonly savedLayout: JsonValue;
          readonly currentLayoutIndex: number | null;
          /**
           * workspace-feature.md §12: the workspace's tabs (`{id, name, stash, seen}`, where
           * `stash` is a background tab's layout tuple and null for the tab on screen) and the
           * id of the one on screen. Absent from a daemon older than tabs: one tab.
           */
          readonly tabs?: JsonValue;
          readonly activeTabID?: string;
      }
    | {
          readonly kind: 'focus-changed';
          readonly workspaceID: string;
          readonly focusedPaneID: string | null;
          readonly focusHistory: readonly string[];
      }
    | {
          readonly kind: 'sync-changed';
          readonly workspaceID: string;
          readonly isSyncInputActive: boolean;
          readonly syncInputExcluded: readonly string[];
          /** The derived broadcast group after the change. */
          readonly syncedPaneIDs: readonly string[];
      }
    | {
          readonly kind: 'agent-status-changed';
          readonly workspaceID: string;
          readonly paneID: string;
          readonly status: PaneStatus;
          readonly agentSessionID: string | null;
          readonly agentKind: AgentKind | null;
          /** Epoch MILLISECONDS. */
          readonly agentStartedAt: number | null;
          readonly backgroundTaskCount: number;
      }
    | { readonly kind: 'group-upserted'; readonly id: string; readonly index: number; readonly group: JsonObject }
    | { readonly kind: 'group-removed'; readonly id: string }
    | {
          readonly kind: 'order-changed';
          readonly workspaceOrder: readonly string[];
          readonly groupOrder: readonly string[];
          /** `SidebarID`s: `{kind:'workspace'|'group', id}`. */
          readonly topLevelOrder: readonly JsonObject[];
      }
    | { readonly kind: 'active-workspace-changed'; readonly workspaceID: string | null }
    | { readonly kind: 'label-presets-changed'; readonly presets: readonly JsonObject[] }
    | { readonly kind: 'repos-changed'; readonly repos: readonly JsonObject[] };

/** Ordered; a gap in `seq` means the client must resync. */
export interface WsDeltaMessage {
    readonly type: 'delta';
    readonly seq: number;
    readonly events: readonly WsDeltaEvent[];
}

export interface WsCommandReplyMessage {
    readonly type: 'command-reply';
    readonly id: string;
    /** The same `{ok:true,…}` / `{ok:false,error}` object the control socket would return. */
    readonly reply: JsonObject;
}

export const WS_COMMAND_PROGRESS_MESSAGE = 'command-progress';

/**
 * Issue #294: an interim report on a command that has not answered yet, sent to the connection
 * that issued it and to nobody else (the daemon's reply handle for that command id sends it).
 *
 * `id` is the `command` message's id, the same one its eventual `command-reply` carries; every
 * progress frame for an id arrives before that reply, and none after it. `progress` is the
 * verb's own shape: today only `workspace-create --worktree` sends one, a whole step-list
 * snapshot `{kind:'worktree-create', steps:[{id, status, detail?, phase?, percent?, error?}],
 * cancelled?}` (graft-git.md §8.5.1), so the latest frame alone is the whole picture.
 *
 * Additive: a client that predates it ignores an unknown frame type and just gets the reply.
 */
export interface WsCommandProgressMessage {
    readonly type: typeof WS_COMMAND_PROGRESS_MESSAGE;
    readonly id: string;
    readonly progress: JsonObject;
}

export const WS_AGENT_LAUNCH_MESSAGE = 'agent-launch';

/**
 * What became of a `workspace-create` that asked for `start_agent` (wire-protocol.md §6.3):
 *
 *   - `launched`: the launch line was typed and there was no prompt to deliver;
 *   - `sent`: send mode, the launch line carried the prompt, so the agent submits it itself;
 *   - `prefilled`: the prompt was pasted into the agent's input, unsubmitted;
 *   - `fallback`: the agent was launched but the prompt was NOT delivered (`reason` says why);
 *   - `failed`: the launch line was never typed, so no agent started (`reason` says why).
 *
 * The first three are success and only ever go to the window that asked.
 */
export const WS_AGENT_LAUNCH_OUTCOMES = ['launched', 'sent', 'prefilled', 'fallback', 'failed'] as const;
export type WsAgentLaunchOutcome = (typeof WS_AGENT_LAUNCH_OUTCOMES)[number];

/**
 * Why a launch ended in `fallback` or `failed`:
 *
 *   - `timeout`: the agent did not become ready in time (`AGENT_READY_TIMEOUT_MS`, paused while
 *     a trust dialog is on screen, and `AGENT_READY_MAX_WAIT_MS` in all, pauses included); as
 *     `failed`, either the pane printed nothing for 30 s after the create, or 10 s after its first
 *     output something other than the shell had the terminal, so the launch line was never typed;
 *   - `no-session-start`: Claude Code had the terminal for the whole budget but its SessionStart
 *     hook never reached Kelpi, the one signal Claude's readiness waits for (hooks not installed:
 *     `kelpi install-hooks`); codex's readiness is read off the screen and never says this;
 *   - `pane-exited`: the pane exited or was closed first (`failed` when that was before the
 *     launch line was typed, `fallback` after);
 *   - `agent-exited`: the agent quit, or never got going, and the shell has the pane again;
 *   - `user-typed`: someone typed into the pane: after the launch line a paste would have
 *     interleaved with them (`fallback`); before it, the line would have been appended to their
 *     input (`failed`);
 *   - `no-bracketed-paste`: the agent never turned bracketed paste on, and an unframed paste
 *     would submit at its first newline;
 *   - `unsupported-shell`: send mode needs a shell that runs `"$(command cat '<file>')"`
 *     (`failed`: nothing was typed);
 *   - `predicate-error`: the readiness check threw;
 *   - `daemon-stopping`: the daemon stopped or handed off while the launch was pending.
 */
export const WS_AGENT_LAUNCH_REASONS = [
    'timeout',
    'no-session-start',
    'pane-exited',
    'agent-exited',
    'user-typed',
    'no-bracketed-paste',
    'unsupported-shell',
    'predicate-error',
    'daemon-stopping'
] as const;
export type WsAgentLaunchReason = (typeof WS_AGENT_LAUNCH_REASONS)[number];

/**
 * `agent-launch`: the outcome of starting an agent in a new workspace's first pane.
 *
 * It needs a frame of its own because a plain create replies BEFORE its first pane spawns (the
 * reply handle is closed by then, so it cannot carry `command-progress`), and the agent becomes
 * ready seconds later. Exactly one frame per launch, or none when the daemon crashed first.
 *
 * Routed to the session that sent the create (`ReplyHandle.originClientID`; a plugin view's
 * create routes to the window hosting the view). When there is none (the control socket, so the
 * CLI) or it has gone away, only `fallback` / `failed` are sent, to EVERY client, with
 * `broadcast: true`: a success needs nobody's attention, and a prompt that was not delivered
 * should still reach a human. A client auto-copies `prompt` to its clipboard only for a frame
 * WITHOUT `broadcast`, so one undelivered prompt is not written by every attached window.
 *
 * `prompt` (the normalized text) and `promptFile` (the daemon-written copy, kept for a day) ride
 * only on `fallback` / `failed`, and only when the request carried a non-blank prompt. Nothing on
 * either side logs `prompt`.
 *
 * Additive: a client that predates it ignores an unknown frame type, exactly as a create that
 * started no agent would look to it.
 */
export interface WsAgentLaunchMessage {
    readonly type: typeof WS_AGENT_LAUNCH_MESSAGE;
    readonly workspaceID: string;
    readonly paneID: string;
    readonly agent: AgentKind;
    readonly outcome: WsAgentLaunchOutcome;
    /** Present exactly when `outcome` is `fallback` or `failed`. */
    readonly reason?: WsAgentLaunchReason;
    readonly prompt?: string;
    readonly promptFile?: string;
    /** The originating session was absent or gone, so this went to every client. */
    readonly broadcast?: true;
}

export const WS_NOTIFICATION_KINDS = ['agent-waiting', 'agent-error', 'agent-notification', 'osc'] as const;
export type WsNotificationKind = (typeof WS_NOTIFICATION_KINDS)[number];

/**
 * The daemon decides notifications and broadcasts them; clients render them (Electron
 * natively, browsers via Web Notifications). `dedupeKey` preserves the `kelpi-<paneID>`
 * identity so a re-post replaces the previous one.
 */
export interface WsNotificationMessage {
    readonly type: 'notification';
    readonly kind: WsNotificationKind;
    readonly paneID: string;
    readonly workspaceID: string;
    readonly title: string;
    readonly body: string;
    readonly dedupeKey: string;
}

export const WS_CLIPBOARD_WRITE_MESSAGE = 'clipboard-write';

/**
 * §TERM-046: a program in a pane asked to put text on the clipboard (OSC 52), the daemon's
 * `clipboard-write` setting allowed it, and this is the text.
 *
 * A broadcast, on the same seam `notification` uses, because the clipboard is not the daemon's to
 * own: the PTY runs on the daemon's machine and the clipboard belongs to whichever machine a
 * client is displayed on (terminal-surface.md §12's port note — "the clipboard belongs to the
 * *client machine*"). Every attached client writes the text to its own machine's clipboard; two
 * windows on one machine writing the same string is a no-op.
 *
 * `bytes` is the DECODED length as the daemon measured it, carried so a client can log the write
 * attributably — pane id and size — without logging the content. `text` is the one sensitive
 * field here and nothing on either side ever logs it.
 *
 * Additive: a client that predates it ignores an unknown type and never writes a clipboard,
 * which is exactly the behaviour it had.
 */
export interface WsClipboardWriteMessage {
    readonly type: typeof WS_CLIPBOARD_WRITE_MESSAGE;
    readonly paneID: string;
    readonly workspaceID: string;
    readonly text: string;
    readonly bytes: number;
}

export interface WsPaneExitMessage {
    readonly type: 'pane-exit';
    readonly paneID: string;
    readonly exitCode: number | null;
    readonly signal?: string;
}

// ── VT modes (terminal-panes.md §TERM-037…§TERM-039) ────────────────────────────────

/** DEC mouse tracking, in xterm's vocabulary: 9 / 1000 / 1002 / 1003 respectively. */
export const WS_MOUSE_TRACKING_MODES = ['none', 'x10', 'vt200', 'drag', 'any'] as const;
export type WsMouseTrackingMode = (typeof WS_MOUSE_TRACKING_MODES)[number];

/** Mouse coordinate encoding: default / 1005 / 1006 / 1015 / 1016. */
export const WS_MOUSE_FORMATS = ['x10', 'utf8', 'sgr', 'urxvt', 'sgr-pixels'] as const;
export type WsMouseFormat = (typeof WS_MOUSE_FORMATS)[number];

/**
 * A pane's live VT modes, as the daemon's server-side emulator sees them.
 *
 * `applicationCursorKeys` and `bracketedPaste` are the daemon's own input-encoding inputs and
 * ride here because they are the same object. The two a CLIENT acts on are the mouse pair:
 * neither renderer this port ships implements DEC mouse reporting (`ghostty-web@0.4.0` parses
 * 9/1000/1002/1003/1006 and then ignores them), so the client encodes the reports itself and
 * needs the modes as state rather than as engine behaviour.
 *
 * `kittyKeyboardFlags` is the third member of that family and lands for the same reason: the
 * engine registers one `keydown` listener and zero `keyup` listeners, so the kitty keyboard
 * protocol — whose whole subject is press/repeat/release — is encoded in the port's own layer
 * against flags the daemon negotiated off the VT stream (`daemon/src/term/kitty-keyboard.ts`).
 */
export interface WsVtModes {
    readonly applicationCursorKeys: boolean;
    readonly bracketedPaste: boolean;
    readonly mouseTracking: WsMouseTrackingMode;
    readonly mouseFormat: WsMouseFormat;
    /** Kitty keyboard protocol flags for the active screen. `0` = off (legacy encoding). */
    readonly kittyKeyboardFlags: number;
}

export const WS_PANE_MODES_MESSAGE = 'pane-modes';

/**
 * `pane-modes`: this pane's VT modes are now these.
 *
 * Sent once per attach (immediately after the `replay` frame, so a client's very first mouse
 * report cannot be encoded against modes it has not been told about) and then on every
 * transition. Additive: a client that predates it ignores an unknown message type and simply
 * never reports the mouse — which is exactly the behaviour it had.
 */
export interface WsPaneModesMessage {
    readonly type: typeof WS_PANE_MODES_MESSAGE;
    readonly paneID: string;
    readonly modes: WsVtModes;
}

/** The daemon cannot serve deltas from the client's seq; it must take a fresh snapshot. */
export interface WsResyncRequiredMessage {
    readonly type: 'resync-required';
    readonly reason: 'seq-gap' | 'snapshot-expired';
}

export interface WsPongMessage {
    readonly type: 'pong';
    readonly id: string;
}

// ── host channel, server → host ─────────────────────────────────────────────────────

export interface WsHostRegisteredMessage {
    readonly type: 'host-registered';
    readonly role: WsHostRole;
    readonly hostID: string;
    /** True when this registration displaced a previously connected host. */
    readonly superseded: boolean;
}

export const WS_HOST_REVOKE_REASONS = ['superseded', 'unregistered', 'shutdown'] as const;
export type WsHostRevokeReason = (typeof WS_HOST_REVOKE_REASONS)[number];

/** The role is no longer this connection's; it must stop answering `host-rpc`. */
export interface WsHostRevokedMessage {
    readonly type: 'host-revoked';
    readonly role: WsHostRole;
    readonly hostID: string;
    readonly reason: WsHostRevokeReason;
}

/** One request to the host. Answered with `host-rpc-reply` carrying the same `id`. */
export interface WsHostRpcMessage {
    readonly type: 'host-rpc';
    readonly id: string;
    readonly verb: string;
    readonly args: JsonObject;
    /** After this the daemon answers the CLI itself; a late reply is discarded. */
    readonly timeoutMs: number;
}

/**
 * Fire-and-forget host traffic: daemon-owned state (a tab opened, the private flag flipped)
 * mirrored to the host. No reply is expected and none is read.
 */
export interface WsHostNotifyMessage {
    readonly type: 'host-notify';
    readonly verb: string;
    readonly args: JsonObject;
}

/** One console line pushed to a client subscribed with `web-console-subscribe`. */
export interface WsWebConsoleLineMessage {
    readonly type: 'web-console-line';
    readonly paneID: string;
    readonly line: JsonObject;
}

/**
 * The daemon's fan-out of a `reveal-request`: go to this pane.
 *
 * A client that acts on it must follow agent-lifecycle.md §8.5 — activate the workspace
 * first, focus the pane last — because the window restoring its previous focus otherwise
 * reverts the selection. `windowID`, when present, means "only the UI in that shell window".
 */
export interface WsRevealPaneMessage {
    readonly type: 'reveal-pane';
    readonly workspaceID: string;
    readonly paneID: string;
    readonly windowID?: string;
}

/**
 * #389: a plugin backend asks one window to present a shared prompt or notification. Every
 * client receives it; only the UI in shell window `windowID` acts, answering with the `plugin`
 * command's `prompt-ack` and `prompt-reply` actions. `options` is the view method's options,
 * forwarded unvalidated: the window validates them exactly as it does a view's.
 */
export interface WsPluginPromptMessage {
    readonly type: 'plugin-prompt';
    readonly requestID: string;
    readonly windowID: string;
    readonly pluginID: string;
    readonly pluginName: string;
    readonly method: 'ui.showDialog' | 'ui.showQuickPick' | 'ui.showInput' | 'ui.showNotification';
    readonly options: JsonObject;
}

/** #389: withdraw a `plugin-prompt` (its backend ended, or no window acknowledged it in time). */
export interface WsPluginPromptCancelMessage {
    readonly type: 'plugin-prompt-cancel';
    readonly requestID: string;
    readonly windowID: string;
    /** A backend ending names every request it had pending for the window here, `requestID` first among them. */
    readonly requestIDs?: readonly string[];
}

/**
 * §N29: the user clicked into a web pane's PAGE, fanned out to that window's client.
 *
 * A web pane's page is a native `WebContentsView` composited over the client's renderer, so a
 * pointer press inside it reaches Chromium and nobody else — the client never learns the pane was
 * touched, and the focus ring stays wherever it was. The shell's web-pane host reports the
 * gesture as a `host-event` (`view-focus`), and this is the daemon's fan-out of it; the client
 * then runs the SAME focused-pane path a terminal body click runs (`focusPane` → `report-focus`),
 * which is why the daemon does not move focus itself.
 *
 * `windowID` scopes it exactly as `shell-activation` does: a second window's ring must not move
 * because this one was clicked. Absent = the reporting host declared no window.
 */
export interface WsWebViewFocusMessage {
    readonly type: 'web-view-focus';
    readonly paneID: string;
    readonly workspaceID: string;
    readonly windowID?: string;
}

/**
 * Broadcast whenever size control moves (terminal-surface.md §5.1): a client's first
 * `attach-pane` claimed it (or its first attach after it let go, below), a `take-size-control`
 * took it, the owner disconnected and it transferred, or the owner let go after showing no pane
 * for 2 s (the daemon's `SIZE_RELEASE_GRACE_MS`; a phone back in Chat) and it passed to the most
 * recent other client that shows one. Each client compares `ownerClientID` against its own welcome
 * `clientID`; a non-owner shows the take-back affordance, the owner (and a client with no owner
 * known) shows nothing. Null = no owner right now: no client shows a pane.
 */
export interface WsSizeControlMessage {
    readonly type: 'size-control';
    readonly ownerClientID: string | null;
}

/**
 * #372: one terminal host of an older generation that the daemon is draining
 * (`docs/terminal-host.md` §11). It keeps the terminals it already had, gets no new ones, and
 * exits when the last one ends; until then the app offers to restart those terminals on the
 * current host.
 */
export interface WsOldTerminalHost {
    readonly pid: number;
    readonly protocol: number;
    /**
     * The version it reports. A host from before #372 reports the version compiled into it (main's
     * next `-dev` one), not the release that started it, so this is not for display.
     */
    readonly version: string;
    /** Why its generation is retired, as a clause: "can leak ...". */
    readonly reason: string;
    readonly startedAt: string | null;
    /** The panes, visible or parked, whose shell still runs on it. */
    readonly paneIDs: readonly string[];
    /** Of those, panes with a Claude or Codex session a restart resumes. */
    readonly agents: number;
    /** Of those, agents working or waiting for input right now: a restart interrupts them. */
    readonly busyAgents: number;
}

/**
 * #372: every older terminal host still draining. Broadcast whenever the list or its counts
 * change, and replayed after each snapshot, since a draining host is a standing condition. An
 * empty list clears the notice.
 */
export interface WsOldTerminalHostsMessage {
    readonly type: 'old-terminal-hosts';
    readonly hosts: readonly WsOldTerminalHost[];
}

export const WS_OLD_TERMINAL_HOSTS_MESSAGE = 'old-terminal-hosts';

/**
 * Running services (docs/running-services.md §4): the dev servers, listening processes and
 * containers on the daemon's machine, in `running-list`'s entry shape, every category included
 * (the client filters). Broadcast when the list changes (never for CPU, and for memory only in
 * 10% steps: `running-stats` carries the live numbers) and replayed after each snapshot, since it
 * is a standing condition.
 * `scannedAt` is null before the first scan.
 */
export interface WsRunningServicesMessage {
    readonly type: 'running-services';
    readonly services: readonly RunningServiceEntry[];
    readonly scannedAt: string | null;
    readonly warnings: readonly string[];
}

export const WS_RUNNING_SERVICES_MESSAGE = 'running-services';

/** One service's live numbers in `running-stats`. */
export interface WsRunningStat {
    readonly id: string;
    /** Percent of one core over the last scan interval; null with no recent baseline. */
    readonly cpu_percent: number | null;
    readonly rss_bytes: number | null;
}

/**
 * Running services' live numbers (docs/running-services.md §4, phase 4): memory and CPU for
 * every listed service, after each scan while some window is visible (every 10 s), and replayed
 * after `running-services` on attach. The client takes whichever of the two is newer.
 */
export interface WsRunningStatsMessage {
    readonly type: 'running-stats';
    readonly scannedAt: string | null;
    readonly stats: readonly WsRunningStat[];
}

export const WS_RUNNING_STATS_MESSAGE = 'running-stats';

export type WsServerMessage =
    | WsWelcomeMessage
    | WsRejectedMessage
    | WsSnapshotMessage
    | WsDeltaMessage
    | WsCommandReplyMessage
    | WsCommandProgressMessage
    | WsAgentLaunchMessage
    | WsSizeControlMessage
    | WsOldTerminalHostsMessage
    | WsRunningServicesMessage
    | WsRunningStatsMessage
    | WsNotificationMessage
    | WsClipboardWriteMessage
    | WsPaneExitMessage
    | WsPaneModesMessage
    | WsResyncRequiredMessage
    | WsPongMessage
    | WsSettingsChangedMessage
    | WsHostRegisteredMessage
    | WsHostRevokedMessage
    | WsHostRpcMessage
    | WsHostNotifyMessage
    | WsWebConsoleLineMessage
    | WsWebViewFocusMessage
    | WsRevealPaneMessage
    | WsPluginPromptMessage
    | WsPluginPromptCancelMessage
    | WsHotkeyStatusMessage
    | WsShellActivationMessage
    | WsWorkspaceSelectionMessage
    | WsWindowChromeMessage
    | WsWindowTabsMessage
    | WsChooseFolderResultMessage
    | WsDroppedFilesResultMessage
    | WsUpdateStateMessage;

export type WsMessage = WsClientMessage | WsServerMessage;
