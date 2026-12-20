/**
 * §TERM-046's client end: a `clipboard-write` broadcast becomes a write to THIS machine's
 * clipboard.
 *
 * The daemon has already done everything a daemon can do — parsed the OSC 52 off the pane's VT
 * stream, refused it if it was a read, dropped it if `clipboard-write` is off — so what arrives
 * here is a text the user's own setting allowed. What is left is the part only a client can do,
 * and the reason this is a broadcast at all: **the PTY runs on the daemon's machine and the
 * clipboard belongs to the machine a client is displayed on** (terminal-surface.md §12's port
 * note). A browser attached from a laptop and an Electron window on the daemon's own host are
 * two different clipboards, and both are correct.
 *
 * ## Who actually writes it
 *
 * Two paths, and which one runs is decided by whether this page is inside a Kelpi shell window:
 *
 *   - **inside the Electron shell** (`?shellWindow=…`) the MAIN process writes it, off its own
 *     status socket (`shell/src/status.ts` → Electron's `clipboard.writeText`). That is the
 *     shell-bridge path this port uses for everything a page cannot do — the same route
 *     `reveal-path` and the notification posts take — and it works with no preload, no
 *     `contextBridge` and no user gesture. The page deliberately does NOT also write: two
 *     writers for one value is how they drift, and `navigator.clipboard` in a renderer is the
 *     half that can silently fail.
 *   - **a plain browser client** has no shell to do it, so it falls back to
 *     `navigator.clipboard.writeText`, best-effort. Browsers gate clipboard writes on transient
 *     activation and on the Permissions API, so a page the user has not interacted with may be
 *     refused. That is a real limitation, it is reported (`onResult`), and it is why the
 *     Electron path is the one the audit measures.
 *
 * ## Logging
 *
 * The write is attributable — pane id (short) and byte count — and **never the content**. The
 * daemon sends `bytes` precisely so that neither end has to measure (or hold, or log) the text
 * to say how big it was.
 */

/** The daemon's message type (protocol `WS_CLIPBOARD_WRITE_MESSAGE`). */
export const CLIPBOARD_WRITE_MESSAGE = 'clipboard-write';

export interface ClipboardWriteRequest {
    readonly paneID: string;
    readonly workspaceID: string;
    readonly text: string;
    /** The DECODED byte count the daemon measured. Never re-derived from `text`. */
    readonly bytes: number;
}

/**
 * Read a `clipboard-write` frame, or null when it is not one (or says nothing usable).
 *
 * `text` is the one field allowed to be empty-checked strictly: the daemon already declines a
 * zero-length write (a clipboard CLEAR), so an empty one here means a malformed frame, not a
 * request to wipe the user's clipboard.
 */
export function parseClipboardWrite(message: Record<string, unknown>): ClipboardWriteRequest | null {
    if (message['type'] !== CLIPBOARD_WRITE_MESSAGE) return null;
    const paneID = message['paneID'];
    const workspaceID = message['workspaceID'];
    const text = message['text'];
    if (typeof paneID !== 'string' || paneID === '') return null;
    if (typeof workspaceID !== 'string' || workspaceID === '') return null;
    if (typeof text !== 'string' || text === '') return null;
    const bytes = message['bytes'];
    return {
        paneID,
        workspaceID,
        text,
        bytes: typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0 ? bytes : 0
    };
}

// ── the offer (C4, docs/MOBILE-PLAN.md §4) ──────────────────────────────────────────

/**
 * A copy a pane made, offered to anything on the page that can put it on the clipboard with a
 * user gesture behind it.
 *
 * The write above is best-effort and on a PHONE it is mostly effort: every mobile browser gates
 * `navigator.clipboard.writeText` on transient activation, and a pane's own output is by
 * definition not a tap. So the phone session shows a Copy pill instead, and the pill's tap
 * IS the gesture. This registry is the seam between the two: the handler knows an OSC 52 write
 * arrived and for which pane, and the pane knows how to show a pill.
 *
 * **Owner-directed divergence from the shipped Swift app**: a Mac app writes the pasteboard
 * directly and needs no pill. See `chrome/form-factor.ts` for the program-wide note.
 *
 * A module-level registry rather than an injected seam, deliberately and in company: the handler
 * is built once inside `connectStore` and the panes that want the offer are mounted far away
 * from it, exactly as `app/pane-focus.ts` holds one caret owner for the whole window and
 * `terminal/fonts.ts` holds one font-ready signal. Listeners are per-page, so a test that
 * subscribes must unsubscribe (every caller returns the unsubscribe and `ClipboardPill` calls it
 * on unmount).
 */
export interface ClipboardOffer {
    readonly paneID: string;
    readonly text: string;
    /** The DECODED byte count the daemon measured, for the pill's label. */
    readonly bytes: number;
    /**
     * A link a tap landed on ({@link offerLink}): the pill offers to open it as well as copy it,
     * and `text` is the same URL. Absent for a copy.
     */
    readonly url?: string | undefined;
    /** Keep the controls away from a possible second tap at this viewport coordinate. */
    readonly tapY?: number | undefined;
}

const offerListeners = new Set<(offer: ClipboardOffer) => void>();

/** Hear every OSC 52 copy, whatever the page then does with it. Returns an unsubscribe. */
export function onClipboardOffer(listener: (offer: ClipboardOffer) => void): () => void {
    offerListeners.add(listener);
    return () => offerListeners.delete(listener);
}

/** Test seam: a page that never mounted a handler still starts from nothing. */
export function resetClipboardOffersForTests(): void {
    offerListeners.clear();
}

/**
 * Offer text the USER selected, rather than text a program copied (C3's long press).
 *
 * The same registry and the same pill, because the problem is the same one: a phone browser will
 * not write the clipboard without a gesture it recognises, and the gesture that made the selection
 * is over by the time the selection exists. What differs is only where the text came from, which
 * is why this is four lines rather than a second surface.
 *
 * `bytes` is measured here (`TextEncoder`), not counted in characters: the OSC 52 path takes the
 * daemon's decoded byte count and the pill's label says "bytes", so a selection has to answer the
 * same question in the same units - an emoji is four, not one.
 *
 * **Owner-directed divergence from the shipped Swift app**: a Mac app copies a selection to the
 * pasteboard the moment the mouse comes up. See `chrome/form-factor.ts` for the program-wide note.
 */
export function offerSelection(paneID: string, text: string): void {
    if (paneID === '' || text === '') return;
    publishOffer({ paneID, text, bytes: new TextEncoder().encode(text).length });
}

/**
 * Offer a link a TAP landed on: the phone's way to open a terminal link (2026-10-18).
 *
 * The owner: *"you also can't click a link to open it"*. A desktop opens one with ⌘-click or the
 * plain-click menu (`app/link-click.ts`), and neither exists under a thumb: there is no ⌘, and a
 * tap is the soft keyboard's (or, under mouse reporting, the application's click). So the pane
 * asks the daemon what is under a tap (`probe-terminal-target`, the menu's own question) and,
 * for a link a ⌘-click would open in a browser, offers it here.
 *
 * The pill again, and for the clipboard's reason: the answer comes back after the tap, and a
 * phone browser opens a tab (or writes the clipboard) only inside a gesture it recognises. The
 * pill's Open is a plain link, so the tap on it is the gesture. It opens in THIS phone's browser,
 * not on the daemon's machine, which is where `open-terminal-target` would have opened it.
 *
 * **Owner-directed divergence from the shipped Swift app**: there is no Swift phone UI. See
 * `chrome/form-factor.ts` for the program-wide note.
 */
export function offerLink(paneID: string, url: string, tapY?: number): void {
    if (paneID === '' || url === '') return;
    publishOffer({ paneID, text: url, bytes: new TextEncoder().encode(url).length, url, tapY });
}

function publishOffer(offer: ClipboardOffer): void {
    for (const listener of [...offerListeners]) listener(offer);
}

/** What happened, for the log line and for the tests. */
export type ClipboardWriteOutcome =
    /** This page is a shell window's; the main process owns the write. */
    | 'shell'
    /** Handed to `navigator.clipboard.writeText`. */
    | 'browser'
    /** A browser with no clipboard API at all (plain HTTP, an old engine). */
    | 'unavailable'
    /** The browser refused it (no transient activation, permission denied). */
    | 'refused';

export interface ClipboardWriteHandlerOptions {
    /** `?shellWindow=` — non-null means the Electron main process is writing it. */
    readonly shellWindowID: string | null;
    /** Defaults to `navigator.clipboard.writeText`; tests (and Node) pass their own. */
    readonly writeText?: ((text: string) => Promise<void>) | null | undefined;
    /** Attributable logging: pane + size, never the text. Defaults to `console.info`. */
    readonly log?: ((message: string) => void) | undefined;
    /** Test seam: told what happened, after the async write settles. */
    readonly onResult?: ((outcome: ClipboardWriteOutcome, request: ClipboardWriteRequest) => void) | undefined;
}

/**
 * This page's own clipboard writer, `navigator.clipboard.writeText`, or null where the browser
 * exposes none (plain HTTP off localhost, an old engine). Shared with `./agent-launch.ts`, whose
 * undelivered-prompt toast writes from the page in the shell window too: that write answers a
 * frame meant for THIS window, not a broadcast the shell's main process also hears.
 */
export function pageClipboardWriter(): ((text: string) => Promise<void>) | null {
    const clipboard = (globalThis.navigator as Navigator | undefined)?.clipboard;
    if (clipboard?.writeText === undefined) return null;
    return (text) => clipboard.writeText(text);
}

/**
 * The handler `connectStore` subscribes. Returns the outcome synchronously for the decision it
 * can make now; a browser write settles later and reports through `onResult`.
 */
export function createClipboardWriteHandler(
    options: ClipboardWriteHandlerOptions
): (message: Record<string, unknown>) => ClipboardWriteOutcome | null {
    const log = options.log ?? ((message: string) => console.info(message));

    return (message) => {
        const request = parseClipboardWrite(message);
        if (request === null) return null;
        const short = request.paneID.slice(0, 8);
        const size = `${String(request.bytes)} bytes`;

        /*
         * C4 - offer it BEFORE any of the branches below, and regardless of which one runs.
         *
         * Not conditional on the write failing, for two reasons. The failure is asynchronous, so
         * a pill that waited for it would appear a beat after the copy that caused it; and a
         * silent success is indistinguishable from a silent failure to the person holding the
         * phone, which is the whole problem a pill solves. Nothing renders unless a surface asked
         * for the offer, and the only one that does is the phone's `ClipboardPill`.
         */
        publishOffer(request);

        if (options.shellWindowID !== null) {
            // The shell's own status socket carries the same broadcast, and Electron's
            // main-process clipboard is not subject to the page's activation rules.
            log(`clipboard: pane ${short} wrote ${size} (via the Kelpi shell)`);
            options.onResult?.('shell', request);
            return 'shell';
        }

        const writeText = options.writeText === undefined ? pageClipboardWriter() : options.writeText;
        if (writeText === null) {
            log(`clipboard: pane ${short} wrote ${size} - but this browser exposes no clipboard`);
            options.onResult?.('unavailable', request);
            return 'unavailable';
        }

        void writeText(request.text).then(
            () => {
                log(`clipboard: pane ${short} wrote ${size}`);
                options.onResult?.('browser', request);
            },
            (error: unknown) => {
                // Best-effort by construction: a browser may require a user gesture the pane's
                // own output cannot supply. Reported, never retried, never surfaced as a toast —
                // a failed paste is a nuisance, a modal about one is worse.
                log(
                    `clipboard: pane ${short} wrote ${size} - the browser refused it (${String(error)})`
                );
                options.onResult?.('refused', request);
            }
        );
        return 'browser';
    };
}
