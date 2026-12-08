/**
 * The web-pane chrome's command surface.
 *
 * Every button in `./WebPane.tsx` is one control-protocol verb — the same ones `kelpi web …`
 * sends — so the UI and the CLI cannot drift: a URL-bar submit IS `web-navigate`, the tab
 * strip's ✕ IS `web-tab-close`. They live here rather than on `CommandClient` because they are
 * a feature's vocabulary, not the transport's; `raw()` is public exactly so a feature can own
 * its own verbs.
 *
 * The one exception is `devtools`, which has no CLI verb at all (web-pane.md §16.5 is a GUI
 * gesture): it rides the WS-only `web-devtools` command, which the daemon forwards straight to
 * the shell host. Adding it to `WIRE_COMMANDS` would owe the Swift CLI a command it will never
 * send.
 *
 * Replies are `{ok:…}` envelopes. Failures are surfaced by the caller (assembly turns them into
 * the same error toast every other command uses), so nothing here throws on `ok:false` — an
 * optimistic ack is normal for web verbs (web-pane.md §17.4).
 */

import type { JsonObject } from '@kelpi/protocol';

import { expectOwnFocusHandoff } from '../chrome/gesture-reset';
import type { CommandReply } from '../connection';

/** Anything that can put a request object on the wire — `CommandClient` satisfies it. */
export interface WebCommandSender {
    raw(payload: JsonObject): Promise<CommandReply>;
}

/**
 * The web verbs whose refusals must NOT reach the user (issue #12).
 *
 * Every other verb here is a GESTURE: the user pressed reload, submitted a URL, dragged a tab,
 * and a refusal is news — the assembly turns it into the same error toast every command uses
 * (`App.tsx`'s `run`). The poster is not a gesture. Nobody asked for it, it is asked for by the
 * pane itself whenever a menu lands over its page, and **its refusals are part of its contract**:
 * no host attached, a view that is not on screen, a frame over the inline budget, a tab switched
 * away mid-flight (`./poster.ts`, `daemon/src/webpane/HOST_PROTOCOL.md` §3.6). Each one is
 * answered by parking the pane exactly as it did before the poster existed — which the user sees
 * as the old behaviour, and must not also see as an error.
 *
 * A toast here would be the worst kind: raised by a right-click, once per right-click, saying
 * "Poster" about a mechanism the person has never heard of. And it would park the pane a second
 * time, since a toast is itself a modal surface (§H1).
 *
 * The favourites seed read is the other one (#507). Nobody asks for it either: `hooks.ts` sends it
 * on every connect, and its own catch already says a read that never lands is not worth showing,
 * because the usual cause is the very disconnect the connection screen is reporting. Loud, it put
 * "Favourites list: connection lost" over the phone's refusal splash and the Pair this phone
 * sheet, covering the words that say what to do.
 *
 * The set is deliberately a set of COMMANDS rather than a flag on the call: whether a refusal is
 * news is a property of the verb, and keeping it beside the vocabulary is what stops the next
 * silent verb from having to rediscover this.
 */
export const SILENT_WEB_COMMANDS: ReadonlySet<string> = new Set(['web-poster', 'web-favourites-list']);

/** Whether this payload's refusal should be swallowed rather than shown. */
export function webCommandIsSilent(payload: JsonObject): boolean {
    const command = payload['command'];
    return typeof command === 'string' && SILENT_WEB_COMMANDS.has(command);
}

/** The find bar's four operations (§10), the same set `__kelpiWebFind` exposes. */
export type WebFindOp = 'search' | 'next' | 'prev' | 'clear';

/** ⌘= / ⌘- / ⌘0 (§4.2). The daemon turns these into ±0.1 / reset, and the host clamps. */
export type WebZoomDirection = 'in' | 'out' | 'reset';

/** One cookie as the storage panel's form writes it (§13.2). */
export interface WebCookieWrite {
    readonly name: string;
    readonly value: string;
    readonly domain: string;
    readonly path: string;
    readonly is_secure: boolean;
    readonly is_http_only: boolean;
    /** Unix **seconds**; omit for a session cookie. */
    readonly expires?: number | undefined;
}

/**
 * #375: how a navigation came about, for the daemon's history.
 *
 * Every navigation this module sends is a person's gesture, and says so with `gesture: true`:
 * the daemon records only what a person navigated to, and a command without the flag (the CLI,
 * an agent, a plugin) leaves no trace. `typed` adds that the address came from the URL bar, typed
 * or picked from its suggestions, which is what the bar's prefill learns from.
 */
export interface WebNavigateOptions {
    readonly typed?: boolean | undefined;
}

export interface WebPaneCommands {
    /** URL bar submit. The daemon normalizes the raw text (§4.1), so send it verbatim. */
    navigate(paneID: string, url: string, options?: WebNavigateOptions): Promise<CommandReply>;
    back(paneID: string): Promise<CommandReply>;
    forward(paneID: string): Promise<CommandReply>;
    reload(paneID: string, hard?: boolean): Promise<CommandReply>;
    /** `+` button: a blank tab, focused (§5). */
    newTab(paneID: string, url?: string): Promise<CommandReply>;
    /** Tab ref is a tab UUID or a numeric index, exactly as the CLI accepts (§5.1). */
    selectTab(paneID: string, tabRef: string): Promise<CommandReply>;
    closeTab(paneID: string, tabRef: string): Promise<CommandReply>;
    /**
     * WEB-016: the tab strip's drag reorder. `order` must be an exact permutation of the pane's
     * tabs — the daemon drops anything else whole rather than truncating the strip.
     */
    reorderTabs(paneID: string, order: readonly string[]): Promise<CommandReply>;
    /** WEB-032: the reload button's ✕ half — stop the load that is in flight. */
    stop(paneID: string, tabID?: string | null): Promise<CommandReply>;
    /**
     * WEB-043: hand keyboard focus to the page.
     *
     * Sent only when no chrome text field has the caret — the URL-bar exemption lives at the
     * call site (`WebPane.tsx`), exactly as the Swift `claimFirstResponder` guard did.
     */
    focusView(paneID: string, tabID?: string | null): Promise<CommandReply>;
    /**
     * Issue #33: take the window's keyboard back out of the page.
     *
     * A web pane's page is a native view that holds the window's keyboard while it has it, so
     * moving the ring changes nothing about where a keystroke goes - `focusPaneSurface` is DOM
     * focus, and DOM focus cannot outrank a sibling widget. A mouse press never showed this
     * (the press itself makes the renderer first responder); a keyboard focus move does, which
     * is why it surfaced only once ⌘[ / ⌥⌘← started reaching Kelpi from a focused page.
     *
     * `paneID` is the pane the keyboard is being taken FROM, for the daemon's pane scoping; the
     * destination is always this window's own renderer.
     *
     * `ringLeft` (#264) says the ring has left every web pane, the one blur a host should still
     * honour when its window comes back if it could not honour it now. The others (⌘L, a click
     * into the address bar, a plugin's browser action) are about this moment only.
     */
    blurView(paneID: string, options?: { readonly ringLeft?: boolean }): Promise<CommandReply>;
    /** `</>`: toggle the docked inspector for the pane's active tab. */
    toggleDevTools(paneID: string, tabID?: string | null): Promise<CommandReply>;

    // ── the page poster (issue #12) ─────────────────────────────────────────
    /**
     * One still frame of the page, taken while the view is still on screen, so the hole has
     * something to wear while a menu is over it (`./poster.ts`).
     *
     * `tabID` is explicit for the same reason `find`'s is: the frame is of ONE tab, and one that
     * arrives after a tab switch is a picture of the wrong page.
     */
    poster(paneID: string, tabID: string): Promise<CommandReply>;

    // ── find (§10) ──────────────────────────────────────────────────────────
    /**
     * Drive the page's find. `tabID` is explicit because the reply carries it back: a count that
     * arrives for a tab that is no longer active is stale and must be dropped (WEB-063).
     */
    find(paneID: string, tabID: string, op: WebFindOp, needle?: string): Promise<CommandReply>;

    // ── zoom (§4.2) ─────────────────────────────────────────────────────────
    zoom(paneID: string, tabID: string, direction: WebZoomDirection): Promise<CommandReply>;

    // ── private mode (§6) ───────────────────────────────────────────────────
    /** Flipping the flag destroys and rebuilds the pane's views against the other store. */
    setPrivate(paneID: string, isPrivate: boolean): Promise<CommandReply>;

    // ── batch element pickup (§12) ──────────────────────────────────────────
    batchState(paneID: string): Promise<CommandReply>;
    /** The three-way scope button: start / hide / show (WEB-126). */
    batchToggle(paneID: string): Promise<CommandReply>;
    batchCancel(paneID: string): Promise<CommandReply>;
    batchRemove(paneID: string, itemID: string): Promise<CommandReply>;
    batchComment(paneID: string, itemID: string, comment: string, tabID?: string | null): Promise<CommandReply>;
    batchFocus(paneID: string, itemID: string | null, origin: 'panel' | 'page'): Promise<CommandReply>;
    /** `sendTo === null` queues the items for `kelpi web inspect-result` instead (WEB-135). */
    batchSend(paneID: string, sendTo: string | null): Promise<CommandReply>;

    // ── cookies / storage (§13.2) ───────────────────────────────────────────
    cookiesList(paneID: string): Promise<CommandReply>;
    cookieDelete(paneID: string, name: string, domain?: string | undefined): Promise<CommandReply>;
    /** `domain` absent + `all` true = every site-data type (WEB-054). */
    cookiesClear(paneID: string, scope: { all?: boolean; domain?: string | undefined }): Promise<CommandReply>;
    cookieSet(
        paneID: string,
        cookie: WebCookieWrite,
        original?: { name: string; domain: string; path?: string | undefined } | undefined
    ): Promise<CommandReply>;
    /** localStorage read-out: `web exec` against the page, so no new host verb is needed. */
    exec(paneID: string, script: string): Promise<CommandReply>;

    // ── favourites (§14) ────────────────────────────────────────────────────
    favouritesList(): Promise<CommandReply>;
    favouriteToggle(url: string, title: string): Promise<CommandReply>;
    favouriteRemove(id: string): Promise<CommandReply>;
    favouriteRename(id: string, title: string): Promise<CommandReply>;
    favouriteMove(from: number, to: number): Promise<CommandReply>;

    // ── history (#375) ──────────────────────────────────────────────────────
    /** The URL bar's suggestions. The reply echoes `text`, so a stale answer can be dropped. */
    historyQuery(text: string, limit?: number): Promise<CommandReply>;
    /**
     * Shift+Delete on a suggestion: the URL and every visit to it. `site` forgets every page on
     * the URL's host, for Shift+Delete on a prefilled site.
     */
    historyRemove(url: string, options?: { readonly site?: boolean }): Promise<CommandReply>;
    /** Settings ▸ Web's "Clear browsing history". */
    historyClear(): Promise<CommandReply>;
    /** The prefill list's seed read; `web-history-typed` broadcasts keep it current. */
    historyTypedList(): Promise<CommandReply>;
}

/** Suggestions the dropdown asks for; the daemon caps the limit too. */
export const HISTORY_QUERY_LIMIT = 8;

export function createWebPaneCommands(sender: WebCommandSender): WebPaneCommands {
    return {
        navigate: (paneID, url, options = {}) =>
            sender.raw({
                command: 'web-navigate',
                pane_id: paneID,
                url,
                gesture: true,
                ...(options.typed === true ? { typed: true } : {})
            }),
        back: (paneID) => sender.raw({ command: 'web-back', pane_id: paneID, gesture: true }),
        forward: (paneID) => sender.raw({ command: 'web-forward', pane_id: paneID, gesture: true }),
        reload: (paneID, hard = false) =>
            sender.raw({ command: 'web-reload', pane_id: paneID, gesture: true, ...(hard ? { hard: true } : {}) }),
        // #298: ⌘T, the tab strip's "+" and the palette are the user's own: the pane takes the
        // focus (so a blank tab's URL bar can take the caret). `gesture` says who drives the tab.
        newTab: (paneID, url = '') =>
            sender.raw({ command: 'web-tab-new', pane_id: paneID, url, make_active: true, gesture: true, focus: true }),
        selectTab: (paneID, tabRef) =>
            sender.raw({ command: 'web-tab-select', pane_id: paneID, tab: tabRef }),
        closeTab: (paneID, tabRef) => sender.raw({ command: 'web-tab-close', pane_id: paneID, tab: tabRef }),
        reorderTabs: (paneID, order) =>
            sender.raw({ command: 'web-tab-reorder', pane_id: paneID, order: [...order] }),
        stop: (paneID, tabID) =>
            sender.raw({
                command: 'web-stop',
                pane_id: paneID,
                ...(tabID === undefined || tabID === null ? {} : { tab_id: tabID })
            }),
        focusView: (paneID, tabID) => {
            /*
             * Issue #79's registry, told that the blur it is about to see is ours.
             *
             * The shell answers this verb with `contents.focus()` on the pane's native view, so
             * a `blur` lands on the client's `window` a millisecond or two later. It means the
             * keyboard moved to a sibling widget of this same window; it does not mean the
             * pointer left, and `chrome/gesture-reset.ts` would otherwise end every live gesture
             * on it. Pressing a web pane's header does both at once - arms the pane-move gesture
             * and focuses the pane - so before this the move was cancelled before it could cross
             * the drag threshold, and a web pane could not be dragged onto another one at all.
             *
             * Here rather than at the call sites because this is the only door: `WebPane`'s
             * claim effect, its URL-bar submit and `App.tsx`'s reveal handoff all come through
             * it, and a caller added later is covered without knowing the rule exists.
             */
            expectOwnFocusHandoff();
            return sender.raw({
                command: 'web-focus-view',
                pane_id: paneID,
                ...(tabID === undefined || tabID === null ? {} : { tab_id: tabID })
            });
        },
        blurView: (paneID, options) =>
            sender.raw({
                command: 'web-blur-view',
                pane_id: paneID,
                ...(options?.ringLeft === true ? { ring_left: true } : {})
            }),
        toggleDevTools: (paneID, tabID) =>
            sender.raw({
                command: 'web-devtools',
                pane_id: paneID,
                ...(tabID === undefined || tabID === null ? {} : { tab_id: tabID })
            }),

        poster: (paneID, tabID) => sender.raw({ command: 'web-poster', pane_id: paneID, tab_id: tabID }),

        find: (paneID, tabID, op, needle = '') =>
            sender.raw({ command: 'web-find', pane_id: paneID, tab_id: tabID, action: op, needle }),

        zoom: (paneID, tabID, direction) =>
            sender.raw({ command: 'web-zoom', pane_id: paneID, tab_id: tabID, direction }),

        setPrivate: (paneID, isPrivate) =>
            sender.raw({ command: 'web-private', pane_id: paneID, private: isPrivate }),

        batchState: (paneID) => sender.raw({ command: 'web-batch-state', pane_id: paneID }),
        batchToggle: (paneID) => sender.raw({ command: 'web-batch-toggle', pane_id: paneID }),
        batchCancel: (paneID) => sender.raw({ command: 'web-batch-cancel', pane_id: paneID }),
        batchRemove: (paneID, itemID) =>
            sender.raw({ command: 'web-batch-remove', pane_id: paneID, item_id: itemID }),
        batchComment: (paneID, itemID, comment, tabID) =>
            sender.raw({
                command: 'web-batch-comment',
                pane_id: paneID,
                item_id: itemID,
                comment,
                ...(tabID === undefined || tabID === null ? {} : { tab_id: tabID })
            }),
        batchFocus: (paneID, itemID, origin) =>
            sender.raw({
                command: 'web-batch-focus',
                pane_id: paneID,
                origin,
                ...(itemID === null ? {} : { item_id: itemID })
            }),
        batchSend: (paneID, sendTo) =>
            sender.raw({
                command: 'web-batch-send',
                pane_id: paneID,
                ...(sendTo === null ? {} : { send_to: sendTo })
            }),

        cookiesList: (paneID) => sender.raw({ command: 'web-cookies-list', pane_id: paneID }),
        cookieDelete: (paneID, name, domain) =>
            sender.raw({
                command: 'web-cookies-delete',
                pane_id: paneID,
                name,
                ...(domain === undefined || domain === '' ? {} : { domain })
            }),
        cookiesClear: (paneID, scope) =>
            sender.raw({
                command: 'web-cookies-clear',
                pane_id: paneID,
                ...(scope.all === true ? { all: true } : {}),
                ...(scope.domain === undefined || scope.domain === '' ? {} : { domain: scope.domain })
            }),
        cookieSet: (paneID, cookie, original) =>
            sender.raw({
                command: 'web-cookie-set',
                pane_id: paneID,
                cookie: {
                    name: cookie.name,
                    value: cookie.value,
                    domain: cookie.domain,
                    path: cookie.path,
                    is_secure: cookie.is_secure,
                    is_http_only: cookie.is_http_only,
                    ...(cookie.expires === undefined ? {} : { expires: cookie.expires })
                },
                ...(original === undefined
                    ? {}
                    : {
                          original: {
                              name: original.name,
                              domain: original.domain,
                              ...(original.path === undefined ? {} : { path: original.path })
                          }
                      })
            }),
        exec: (paneID, script) => sender.raw({ command: 'web-exec', pane_id: paneID, script }),

        favouritesList: () => sender.raw({ command: 'web-favourites-list' }),
        favouriteToggle: (url, title) =>
            sender.raw({ command: 'web-favourite-toggle', url, title }),
        favouriteRemove: (id) => sender.raw({ command: 'web-favourite-remove', id }),
        favouriteRename: (id, title) => sender.raw({ command: 'web-favourite-rename', id, title }),
        favouriteMove: (from, to) => sender.raw({ command: 'web-favourite-move', from, to }),

        historyQuery: (text, limit = HISTORY_QUERY_LIMIT) => sender.raw({ command: 'web-history-query', text, limit }),
        historyRemove: (url, options = {}) =>
            sender.raw({ command: 'web-history-remove', url, ...(options.site === true ? { site: true } : {}) }),
        historyClear: () => sender.raw({ command: 'web-history-clear' }),
        historyTypedList: () => sender.raw({ command: 'web-history-typed-list' })
    };
}
