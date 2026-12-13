/**
 * `TerminalRenderer` — the engine seam (WP3.2).
 *
 * Everything above this file talks to ONE narrow interface: `open / write / onData / resize /
 * focus / dispose / setTheme / cellSize`. Two engines implement it:
 *
 *   - **ghostty-web** (default): Ghostty's real VT parser as WASM behind an xterm.js-shaped
 *     API — the fidelity bet in ARCHITECTURE.md.
 *   - **@xterm/xterm** (fallback): selected with `VITE_TERMINAL_ENGINE=xterm` at build time,
 *     the escape hatch for the ghostty-web gaps catalogued in
 *     `../kelpi-docs/research/ghostty-web-spike.md`.
 *
 * The adapter itself is engine-agnostic: it codes strictly to `XtermLikeTerminal`, the subset
 * both engines implement identically. Anything engine-specific (cell metrics, forced repaint,
 * live theming) is isolated in an `EngineLoader`, so a third engine is one loader away and the
 * component layer never learns which one it got.
 *
 * Four behaviours the adapter owns, all forced by the engines (verified hands-on — see the
 * spike doc):
 *
 *   1. **Deferred open.** Both engines load asynchronously (ghostty-web must `await init()`
 *      for its WASM), and ghostty-web THROWS on `write()`/`resize()`/`getMode()` before
 *      `open()` ("Terminal must be opened before use"; xterm.js tolerates it). Writes and the
 *      pending geometry are therefore queued and flushed when the engine is live — which is
 *      also what makes "replay first, then live bytes" hold across the load (`ingest.ts`).
 *   2. **Focus discipline.** `ghostty-web`'s `open()` calls `focus()` on itself (coder/
 *      ghostty-web#100). An unfocused pane mounting in a grid must not steal the caret, so the
 *      adapter re-asserts the caller's intent right after open.
 *   3. **Reset follows the engine's ordering.** xterm gets RIS (`ESC c`) in its asynchronous
 *      write queue. Ghostty parses synchronously and gets a dedicated snapshot reset that
 *      replaces its WASM instance while retaining the VT wrapper. RIS alone leaves allocator
 *      pages containing old history that can reappear after resizing and replaying.
 *   4. **Startups are serialized, and an engine that throws is poisoned, not retried in
 *      place.** See `serializeEngineStartup` and `AdapterRenderer.poison` — the two halves of
 *      run-F N1.
 */

import { loadTerminalFonts, MAX_CELL_HEIGHT_SHRINK_PX, measureCellSize, TERMINAL_FONT_FALLBACKS } from './fonts';
import { REPLAY_CANCEL_SEQUENCE, REPLAY_CHUNK_BYTES, REPLAY_TICK_BUDGET_MS, sliceChunk } from './ingest';

export type TerminalEngine = 'ghostty' | 'xterm';

export const TERMINAL_ENGINES: readonly TerminalEngine[] = ['ghostty', 'xterm'];

export const DEFAULT_TERMINAL_ENGINE: TerminalEngine = 'ghostty';

/** Cell metrics in CSS pixels — what cols/rows are measured with (terminal-surface.md §5). */
export interface CellSize {
    readonly width: number;
    readonly height: number;
}

/**
 * xterm.js `ITheme` shape. Both engines accept exactly this object, so it is the portable
 * theme format. **Colors must be `#rgb` / `#rrggbb` / `rgb(r, g, b)`**: ghostty-web's
 * `parseColorToHex` silently maps anything else (named colors, `rgba()`, `hsl()`,
 * `color-mix()`) to black.
 *
 * Every member is `string | undefined` here (this repo builds with
 * `exactOptionalPropertyTypes`) while both engines declare theirs as plain `string?`, so the
 * object is passed through `compactTheme` on the way in — which is a runtime requirement too:
 * ghostty-web merges `{ ...defaults, ...theme }`, so an explicitly-`undefined` key wipes the
 * default and `parseColorToHex(undefined) === 0` paints that role **black**.
 */
export interface TerminalTheme {
    readonly background?: string | undefined;
    readonly foreground?: string | undefined;
    readonly cursor?: string | undefined;
    readonly cursorAccent?: string | undefined;
    readonly selectionBackground?: string | undefined;
    readonly selectionForeground?: string | undefined;
    /**
     * The search highlight (terminal-surface.md §7.7): every visible match, and the selected one.
     * ghostty's own `search-background` / `search-foreground` / `search-selected-*` roles, which
     * ghostty-web paints from `0.4.0-kelpi.16`; `@xterm/xterm` has no such roles and ignores them.
     * Kelpi fills them from the `search-match-*` config keys (§3.1).
     */
    readonly searchBackground?: string | undefined;
    readonly searchForeground?: string | undefined;
    readonly searchSelectedBackground?: string | undefined;
    readonly searchSelectedForeground?: string | undefined;
    readonly black?: string | undefined;
    readonly red?: string | undefined;
    readonly green?: string | undefined;
    readonly yellow?: string | undefined;
    readonly blue?: string | undefined;
    readonly magenta?: string | undefined;
    readonly cyan?: string | undefined;
    readonly white?: string | undefined;
    readonly brightBlack?: string | undefined;
    readonly brightRed?: string | undefined;
    readonly brightGreen?: string | undefined;
    readonly brightYellow?: string | undefined;
    readonly brightBlue?: string | undefined;
    readonly brightMagenta?: string | undefined;
    readonly brightCyan?: string | undefined;
    readonly brightWhite?: string | undefined;
}

export interface TerminalRendererOptions {
    readonly engine?: TerminalEngine | undefined;
    readonly fontFamily?: string | undefined;
    readonly fontSize?: number | undefined;
    /** Extra CSS pixels of row height (negative: fewer). ghostty engine only; default 0. */
    readonly cellHeightAdjust?: number | undefined;
    readonly theme?: TerminalTheme | undefined;
    readonly cols?: number | undefined;
    readonly rows?: number | undefined;
    /** `@xterm/xterm`: scrollback in LINES. */
    readonly scrollbackLines?: number | undefined;
    /** `ghostty-web`: scrollback in BYTES — its `scrollback` option is bytes (issue #140). */
    readonly scrollbackBytes?: number | undefined;
    readonly cursorBlink?: boolean | undefined;
    /**
     * Let the pane fill BEHIND the canvas show through the terminal's default background (§4).
     *
     * §N17 — this used to default to `true` and mean nothing: `ghostty-web` accepted the option
     * and never read it, so the canvas was filled opaque whatever the pane behind it did, and a
     * `background-opacity = 0.85` terminal came out solid. The vendored engine implements it
     * now (`RendererOptions.allowTransparency`, `0.4.0-kelpi.3`), which makes the DEFAULT
     * load-bearing: it is `false`, the value both engines document, so an opaque config takes
     * exactly the paint path it always did. Assembly passes `backgroundOpacity < 1`.
     */
    readonly allowTransparency?: boolean | undefined;
}

/**
 * Where a search match sits, addressed from the BOTTOM of the buffer.
 *
 * The daemon holds the buffer that was searched (`daemon/src/ws/search.ts`) and its scrollback
 * is not this engine's: `@xterm/headless` keeps 10 000 lines, ghostty-web bounds its own in
 * BYTES, and a fresh client replays a possibly-capped snapshot. Absolute line indices therefore
 * do not survive the crossing; the bottom does, so that is the anchor.
 *
 * `linesFromBottom` is `bufferLength - matchLine`, so 1 is the last line of the buffer.
 */
export interface TerminalMatchLocation {
    readonly linesFromBottom: number;
    readonly col: number;
    readonly length: number;
}

/**
 * What a pane's search highlight shows (terminal-surface.md §7.7): every visible occurrence of the
 * needle the daemon is counting, and the selected match in the stronger colour.
 *
 * A needle and not a list of positions, because the daemon's match list is a fact about ITS
 * buffer at the moment it counted: the engine finds the matches in the rows it paints, so they
 * follow a scroll, new output and a resize with no round trip.
 */
export interface TerminalSearchHighlight {
    readonly needle: string;
    readonly caseSensitive: boolean;
    /**
     * The selected match, as the step reply that revealed it stated it, or null while nothing is
     * selected (the counter's `-/N`).
     *
     * `seq` is that reply's: a match is pinned to the engine's buffer the FIRST time its `seq` is
     * seen, so the same highlight handed over again later (any re-render) cannot re-pin it
     * against a buffer that output has grown since.
     */
    readonly current: (TerminalMatchLocation & { readonly seq: number }) | null;
}

/**
 * A run of cells on one viewport row (#303): where a link underline goes. The daemon's
 * `probe-terminal-target` answers a list of these as `span`.
 */
export interface TerminalCellRun {
    readonly row: number;
    readonly col: number;
    readonly width: number;
}

/** The screen's cells, copied out of the engine (#303, `EngineHandle.screenSnapshot`). */
export interface ScreenSnapshot {
    readonly cols: number;
    readonly rows: number;
    /** Row-major, `cols * rows`: each cell's first codepoint (0 for an empty cell). */
    readonly codepoints: Uint32Array;
    /** Row-major: each cell's OSC 8 link id (0 for none). */
    readonly links: Uint32Array;
}

/** One painted run of a search highlight: a viewport row, end column inclusive. */
export interface TerminalSearchSpan {
    readonly row: number;
    readonly startCol: number;
    readonly endCol: number;
    readonly current: boolean;
}

/**
 * What {@link TerminalRenderer.dispatchKey} takes: a `KeyboardEventInit` whose `key` and `code`
 * are REQUIRED. `bubbles` and `cancelable` are not part of it - the renderer sets both, because a
 * key that does not bubble never reaches the engine's container listener and one that cannot be
 * cancelled cannot be intercepted.
 */
export interface TerminalKeyInit extends KeyboardEventInit {
    readonly key: string;
    readonly code: string;
}

export interface TerminalRenderer {
    readonly engine: TerminalEngine;
    /** Grid size the engine currently holds (the requested size until it is open). */
    readonly cols: number;
    readonly rows: number;
    /** Resolves when the engine is loaded and attached; rejects if the engine failed to open. */
    readonly ready: Promise<void>;
    /**
     * The engine threw from inside itself and has been abandoned. A poisoned renderer accepts
     * no further bytes — its owner must dispose it and build a fresh one (run-F N1).
     */
    readonly failed: boolean;
    /**
     * The engine died AFTER `open()` had resolved. Fires at most once, and only for a renderer
     * that was already live: a failure DURING the open is reported by rejecting `open()`, so a
     * caller that handles both never gets told twice. Returns an unsubscribe.
     */
    onEngineFailure(listener: (error: unknown) => void): () => void;
    /** Idempotent: a second `open` returns the same promise. */
    open(element: HTMLElement): Promise<void>;
    /** Raw PTY bytes. Never decode them first — UTF-8 splits across chunk boundaries. */
    write(data: Uint8Array | string): void;
    /** Full reset; the optional snapshot length keeps a chunked replay under one paint hold. */
    reset(replayLength?: number): void;
    /** Abort the parser before a superseding replay, without ending the resize paint hold. */
    abortReplay?(): void;
    /** Keyboard/paste output, already encoded by the engine. Returns an unsubscribe. */
    onData(listener: (data: string) => void): () => void;
    onBell(listener: () => void): () => void;
    onTitleChange(listener: (title: string) => void): () => void;
    /**
     * The live selection, as text (`''` when there is none, or when the engine has no read).
     *
     * §TERM-034's port-side answer. The Swift reads the selection out of libghostty so macOS
     * text services see it; a browser has no equivalent consumer, but the read itself is not
     * engine-specific — BOTH engines expose `getSelection()` — and having it is what lets the
     * app (and the audit) tell "the engine made a selection" from "the application was sent a
     * mouse report", which are mutually exclusive by design (§TERM-037).
     */
    selection(): string;
    /** Fires when the engine's selection changes. Returns an unsubscribe. */
    onSelectionChange(listener: (selection: string) => void): () => void;
    /**
     * Drop the engine's selection.
     *
     * Called the moment a mouse report is sent (§TERM-037), which is ghostty's own rule:
     * `Surface.zig:3850-3852` — "In any other mouse button scenario without shift pressed we
     * clear the selection since the underlying application can handle that in any way." Without
     * it, a selection made before an application asked for the mouse would sit highlighted over
     * a TUI that is now handling the same drag itself.
     */
    clearSelection(): void;
    /**
     * Select the WORD under a client-space point (C3, the phone long-press - MOBILE-PLAN.md §4).
     *
     * **Owner-directed divergence from the shipped Swift app.** There is no Swift phone UI, so a
     * long-press has no parity reference; `chrome/form-factor.ts` carries that note for the whole
     * phone program and `dispatchKey` above is the terminal layer's other instance of it.
     *
     * Client coordinates rather than a cell, because the mapping from a pixel to a cell is the
     * ENGINE'S: ghostty-web's `pixelToCell` and `getWordAtCell` are both private, and its public
     * `select(col, row, len)` needs the word's extent, which only `getWordAtCell` knows. Until
     * `0.4.0-kelpi.16` it could not have been used anyway: it converted a viewport row to an
     * absolute one as `viewportY + row` while its own renderer converts back as
     * `absoluteRow - scrollbackLength + viewportY`, so the two agreed only at
     * `viewportY = scrollbackLength / 2` (40x8, 100 lines of output: scrolled back 5, the first
     * visible row was `line89` and `select(0, 0, 7)` selected `line6`). #306 fixed that
     * conversion; `renderer.scroll.test.ts` measures both answers now.
     *
     * The engine's own double-click path uses the right conversion and picks the word itself
     * (same measurement: `line89`, correct). So the
     * ghostty loader raises a `dblclick` at the point, exactly as `dispatchKey` raises a `keydown`
     * - the event travels the engine's own listener, the engine picks the word, paints the
     * highlight and fires the change that `onSelectionChange` is already wired to.
     *
     * Optional, like `setTextInputAttributes`: `@xterm/xterm` selects a word on a `mousedown` with
     * `detail === 2` rather than on a `dblclick`, and a fake has no canvas at all, so neither
     * implements this and a caller must treat `undefined` as "this engine cannot".
     *
     * Returns whether there was an engine surface to raise the event on - never what the engine
     * decided. A press on blank space selects nothing, and `selection()` is what says so.
     */
    selectWordAt?(clientX: number, clientY: number): boolean;
    /**
     * Scroll the viewport by whole lines (C3 - MOBILE-PLAN.md §4 and §7's spike).
     *
     * **Positive is toward the BOTTOM** (newer output), negative is back into history: the sign
     * both engines already use (`ghostty-web`'s `scrollLines(amount)` computes
     * `viewportY - amount`, and xterm.js's takes "positive = down"). A caller mapping a gesture
     * to it flips the sign itself, because a finger dragging DOWN reveals older lines.
     *
     * The port had no scroll of its own before this: the phone has no wheel, and the vendored
     * engine paints its own scrollbar into the canvas and offers no scroll container to fling
     * (§7's spike, 2026-09-03). Clamping is the engine's - past either end this is a no-op.
     */
    scrollLines(delta: number): void;
    /** Back to the live bottom, where the next byte of output would put it anyway. */
    scrollToBottom(): void;
    /**
     * How far the viewport sits ABOVE the live bottom, in lines. `0` is "at the bottom".
     *
     * Lines-from-the-bottom rather than an absolute row for the same reason
     * `TerminalMatchLocation` is: the two engines number their buffers differently and only the
     * bottom means the same thing in both.
     */
    scrollOffset(): number;
    /**
     * The alternate screen is active, so a full-screen app owns the grid: ⌘K's clear leaves it
     * alone and lets the chord through to the app, as Ghostty does. False for an engine that is
     * gone, not open, or cannot say.
     */
    alternateScreen(): boolean;
    /**
     * Fires on every change of {@link scrollOffset}. Returns an unsubscribe.
     *
     * Needed, and not a convenience: **any PTY byte snaps the viewport back to the bottom**
     * (`vendor/ghostty-web-patched/source/lib/terminal.ts:685-688`), so a scrolled-back pane
     * loses its position on the next chunk of output with nothing here involved. That is the
     * desktop's behaviour today and C3 does not change it; what a listener buys is that anything
     * mirroring the offset (the pane's `data-terminal-scroll`) tells the truth after it happens
     * instead of reporting the last scroll a finger asked for.
     */
    onScrollChange(listener: (offset: number) => void): () => void;
    resize(cols: number, rows: number): void;
    focus(): void;
    blur(): void;
    /**
     * Send a key the way a PHYSICAL key arrives (C1, the phone key bar - MOBILE-PLAN.md §4).
     *
     * **Owner-directed divergence from the shipped Swift app.** There is no Swift phone UI, so a
     * software key bar has no parity reference; `chrome/form-factor.ts` carries that note for the
     * whole phone program and this is the terminal layer's one instance of it.
     *
     * A synthesized `KeyboardEvent('keydown')` rather than bytes, and dispatched at the engine's
     * own hidden `<textarea>` rather than handed to the encoder, because that is the only way a
     * bar key can be IDENTICAL to the physical one. The vendored engine binds `keydown` on the
     * CONTAINER it was opened into (`vendor/ghostty-web-patched/source/lib/input-handler.ts:261`),
     * syncs DECCKM (DEC mode 1) and DECNKM (mode 66) into the WASM encoder before every encode
     * (`:436-439`), and never reads `isTrusted` (zero hits in `dist/` and in `source/`). So an
     * event raised on the textarea travels exactly the path a real one does: the pane's
     * capture-phase kitty interceptor on the host first (`TerminalPane.tsx`, §TERM-030), then the
     * engine's own encoder. Nothing here re-implements an encoding, which is what keeps
     * application-cursor mode, the kitty protocol and bracketed paste honoured for free.
     *
     * Measured in `KeyBar.test.tsx` against the REAL engine (jsdom plus a stub 2D context): Esc
     * `1b`, Tab `09`, ArrowUp `1b 5b 41` in normal mode and `1b 4f 41` under DECCKM, Ctrl+C `03`,
     * `-` `2d`, `/` `2f`, `|` `7c` - byte for byte what the same event dispatched by the browser
     * produces.
     *
     * `code` is required, not optional: the engine maps `KeyboardEvent.code` to a USB HID key
     * through `KEY_MAP` and a named key with no `code` falls off the mapped path entirely.
     *
     * Returns whether there was an element to dispatch on - false for a renderer that is
     * disposed, poisoned, or not yet open. It never reports what the engine did with the key;
     * that is what `onData` is for.
     */
    dispatchKey(init: TerminalKeyInit): boolean;
    /**
     * Does the PANE hold focus? (§N20 — `ghostty_surface_set_focus`.)
     *
     * Separate from `focus()`/`blur()`, which move the DOM caret, because the two answers
     * differ in both directions and the cursor follows this one:
     *
     *   - a window that loses OS focus keeps its `document.activeElement` exactly where it was,
     *     and native ghostty unfocuses the surface anyway
     *     (`BaseTerminalController.syncFocusToSurfaceTree` gates on `window.isKeyWindow`);
     *   - a pane whose engine is mid-load has not been focused yet but already knows whether it
     *     is the focused pane.
     *
     * Focused, the cursor is the one the terminal asked for, blinking if it asked for that.
     * Unfocused, it is a steady hollow block — `src/renderer/cursor.zig:59-60`.
     */
    setSurfaceFocus(focused: boolean): void;
    /**
     * `copy-on-select`: may a selection the user makes write the clipboard by itself?
     *
     * True (the default) is what the engine always did: a drag's release, a double-click's word
     * and a triple-click's line go straight to the clipboard. False leaves the selection
     * highlighted and readable through `selection()`, which is what ⌘C copies. Remembered and
     * handed to every engine this renderer builds, so it can be set before the first one opens.
     */
    setCopyOnSelect(enabled: boolean): void;
    /**
     * Set attributes on the engine's hidden text input (C2, `terminal/keyboard-inset.ts`).
     *
     * The engine owns that `<textarea>` - it creates it inside the host in `open()` and destroys
     * it in `dispose()` - so the port has no element of its own to put a software keyboard's
     * hints on, and reaching through the host from a component would mean a caller knowing the
     * engine's internal DOM. This is the one narrow way in: a name/value map, applied now if the
     * engine is open and re-applied to the fresh textarea every time it opens again. A `null`
     * VALUE removes the attribute, which is what lets a caller take back exactly what it added.
     *
     * Optional, like `remeasure`: a fake or a third engine may have no text input to configure.
     * Never called by a desktop pane - `TerminalPane` calls it only under the phone form factor,
     * so a desktop terminal's textarea is byte-identical to what the engine built.
     */
    setTextInputAttributes?(attributes: Readonly<Record<string, string | null>>): void;
    setTheme(theme: TerminalTheme): void;
    /** CSS-pixel cell metrics; falls back to a font-derived estimate before the engine is up. */
    cellSize(): CellSize;
    /** Best-effort full repaint (visibility regain). No-op where the engine has no hook. */
    repaint(): void;
    /**
     * Scroll a search match into view (`grid/PaneSearchOverlay.tsx`).
     *
     * Best-effort by contract: an engine with no scroll hook, or a match older than this
     * renderer's retained scrollback, leaves the viewport where it is. The overlay's counter
     * stays correct either way, because the count is the daemon's, not the engine's.
     *
     * Scrolling is all it does where the engine has a highlight layer (`setSearchHighlight`
     * paints the match). `@xterm/xterm` has none here, so its handle SELECTS the match instead,
     * which is how every engine showed one before #306.
     */
    revealMatch(match: TerminalMatchLocation): void;
    /**
     * Highlight every visible match of the open search, and its selected match distinctly, or
     * nothing (`null`, the bar closed). Issue #306.
     *
     * Its own layer, never the selection: a copy, a drag and the user's own selection are
     * untouched, and a selection over a match is drawn as the selection. Held across the
     * engine's load and a rebuild, like the surface focus, so a pane that mounts or restarts
     * mid-search comes up highlighted. A no-op on an engine with no highlight layer.
     */
    setSearchHighlight(highlight: TerminalSearchHighlight | null): void;
    /**
     * Underline these cells as a link, or none (`null`). Issue #303: the pane asks the daemon what
     * a ⌘-click at the hovered cell would open and hands over the cells it names, so the
     * underline is never a promise the click would refuse. Viewport rows, 0 at the top.
     *
     * Returns whether this engine drew it: ghostty-web does (`0.4.0-kelpi.18`), the xterm fallback
     * has no layer, so the pane leaves the pointer cursor off there rather than promising a
     * link it cannot show. Transient by nature: a rebuilt engine starts with none.
     */
    setLinkUnderline(cells: readonly TerminalCellRun[] | null): boolean;
    /**
     * What these screen rows hold now, as one string to compare, or null when it cannot be read
     * (viewport rows as shown, 0 at the top, history rows while scrolled back, #327). #303: the link hover
     * compares it to tell output that moved a link from output that did not touch it, so it
     * carries everything a ⌘-click's answer depends on that the engine knows: each cell's
     * character, whether it carries an OSC 8 link, and the grid size (a resize moves every
     * cell). Not the link's address: the engine reuses a cell's link id when a different address
     * replaces it, so a swap under identical text is invisible here.
     */
    screenRowsKey(rows: readonly number[]): string | null;
    /** Whether a shown cell carries OSC 8. The daemon alone knows the address. */
    hasHyperlinkAt(row: number, col: number): boolean;
    /**
     * #327: the rows above, at and below this shown row as fingerprints the daemon can find its
     * own copy of the row by (`cellsFingerprint`), a neighbour past either end of the buffer as
     * `null`; null on an engine that cannot read its rows (the xterm fallback), whose history
     * clicks go unchecked.
     */
    historyRows(row: number): readonly [string | null, string, string | null] | null;
    /**
     * Fires after the engine has APPLIED something that can move what is on screen: output
     * (including bytes that waited behind a mount flush or a replay), a reset, a resize. Not
     * when bytes arrive, which can be earlier. Returns an unsubscribe. #303.
     */
    onContentChange(listener: () => void): () => void;
    /**
     * Fires with the spans of every frame whose search highlights differ from the frame before.
     * Returns an unsubscribe. Diagnostics: the pane mirrors it so the audit can see the layer.
     */
    onSearchHighlightChange(listener: (spans: readonly TerminalSearchSpan[]) => void): () => void;
    /**
     * Re-measure the cell after a font has loaded. Optional because a fake or a third engine
     * may have nothing to re-measure; the pane calls it when the bundled face settles AFTER
     * the engine was built (a slow link), which is the only way to correct metrics that were
     * taken against the fallback. `cellHeightAdjust` is the row adjustment resolved against the
     * font that arrived, since a percentage measured on the fallback is wrong for it.
     */
    remeasure?(cellHeightAdjust?: number): void;
    /**
     * Change the font size on the LIVE engine, without a rebuild (phone UI rebuild B3: the pinch).
     *
     * Every other font change rebuilds the engine (`TerminalPane`'s engine effect has `fontSize`
     * in its dependencies), which is right for a settings write that arrives once and wrong for a
     * gesture: a rebuild is a blank pane, a re-attach and a replay, and the pinch has just shown
     * the person the size they asked for. Both engines take a font size after `open()` (ghostty-web
     * `handleOptionChange('fontSize')`, which re-measures the cell and resizes the canvas at the
     * grid it holds; xterm.js's own option setter), so the pane changes the size in place and then
     * re-measures its grid the way the row-height change does. `cellHeightAdjust` is the row
     * adjustment resolved against the NEW size, because a percentage is a percentage of it.
     *
     * Optional: a fake or a third engine without it gets the rebuild instead.
     */
    setFontSize?(size: number, cellHeightAdjust?: number): void;
    /**
     * The window moved to a display of another scale (`display-scale.ts`): redraw the canvas at
     * `ratio` device pixels per CSS pixel. Optional because only ghostty-web needs telling:
     * xterm.js watches the ratio itself, and a fake has no canvas.
     */
    setDevicePixelRatio?(ratio: number): void;
    /**
     * Is the engine currently holding its paint across a resize→replay window? (§N24.)
     *
     * Diagnostics only — the pane mirrors it into a `data-` attribute so the audit can assert
     * that the hold engages and, more importantly, that it always ends.
     */
    readonly paintHeld: boolean;
    /** Resize→replay windows this renderer released on the TIMEOUT rather than on a replay. */
    readonly paintHoldTimeouts: number;
    /**
     * Fires on every transition of `paintHeld`. Returns an unsubscribe.
     *
     * The pane mirrors it onto its root node imperatively (no React re-render — a drag opens a
     * window per debounce fire), which is what lets the audit assert the invariant in pixels:
     * while the attribute reads `true` the canvas must not change.
     */
    onPaintHoldChange(listener: (held: boolean) => void): () => void;
    /**
     * Fires once per replay, when its last byte has been parsed into the engine and nothing is
     * left queued in front of the live stream: the engine now holds the WHOLE screen. Returns an
     * unsubscribe.
     *
     * The pane's poster (`terminal/poster.ts`) waits on it, because "the engine opened" is not
     * the same moment: on a workspace switch the replay usually lands a socket round trip after
     * `open()` resolves, and a poster taken down at `open()` would show the blank canvas it
     * exists to hide. Optional: a renderer that cannot say leaves the pane to take its poster
     * down when the engine opens.
     */
    onReplayApplied?(listener: () => void): () => void;
    dispose(): void;
}

export type TerminalRendererFactory = (options?: TerminalRendererOptions) => TerminalRenderer;

// ── the engine subset ───────────────────────────────────────────────────────────────

export interface EngineDisposable {
    dispose(): void;
}

/**
 * The xterm.js API subset both engines implement identically. The adapter uses nothing else,
 * which is the whole compatibility contract.
 */
export interface XtermLikeTerminal {
    readonly cols: number;
    readonly rows: number;
    open(parent: HTMLElement): void;
    write(data: string | Uint8Array, callback?: () => void): void;
    reset(): void;
    focus(): void;
    blur(): void;
    resize(cols: number, rows: number): void;
    dispose(): void;
    onData(listener: (data: string) => void): EngineDisposable;
    onBell?(listener: () => void): EngineDisposable;
    onTitleChange?(listener: (title: string) => void): EngineDisposable;
    onResize?(listener: (size: { cols: number; rows: number }) => void): EngineDisposable;
    /** Both shipped engines have these; typed optional so a fake need not (§TERM-034). */
    getSelection?(): string;
    onSelectionChange?(listener: () => void): EngineDisposable;
    clearSelection?(): void;
    /**
     * The hidden `<textarea>` the engine routes keyboard and IME input through, once `open()` has
     * created it (C2). Both shipped engines expose it under this name -
     * `vendor/ghostty-web-patched/source/lib/terminal.ts:50` and xterm.js's own `Terminal.textarea`
     * - and the adapter falls back to finding it in the host when an engine does not, so this is
     * a shortcut rather than a requirement.
     */
    readonly textarea?: HTMLTextAreaElement | null | undefined;
}

/** What a loader hands back: the terminal plus the engine-specific bits it can serve. */
export interface EngineHandle {
    readonly terminal: XtermLikeTerminal;
    /** Synchronous snapshot reset for engines whose in-stream reset retains stale storage. */
    resetForReplay?(): void;
    /** Real cell metrics once the engine has measured its font. */
    cellSize?(): CellSize | undefined;
    /** Live theming; without it the adapter falls back to nothing (theme is init-only). */
    setTheme?(theme: TerminalTheme): void;
    /**
     * Re-measure the font after it has loaded. The engines measure their cell once, at
     * construction; a face that arrives later leaves them drawing at fallback metrics. An engine
     * with a row-height option takes the freshly resolved adjustment here.
     */
    remeasure?(cellHeightAdjust?: number): void;
    /** The live font size change. See `TerminalRenderer.setFontSize`. */
    setFontSize?(size: number, cellHeightAdjust?: number): void;
    /**
     * Resize the canvas's backing store to a new display scale and repaint. ghostty-web reads
     * the ratio once, when it opens (`0.4.0-kelpi.27` adds the setter); xterm.js follows the
     * ratio by itself, so its handle omits this.
     */
    setDevicePixelRatio?(ratio: number): void;
    /** Force a full redraw. */
    repaint?(): void;
    /**
     * Report SURFACE focus, so the cursor can take ghostty's unfocused treatment (§N20).
     *
     * Optional because it is engine-specific in an asymmetric way. `ghostty-web` had no such
     * concept at all until `0.4.0-kelpi.4` added `Terminal.setFocused` (every pane on the page
     * blinked a filled block forever, which is the defect); `@xterm/xterm` has drawn an outline
     * cursor on blur since forever, driven by its own DOM focus, so its handle omits this and
     * `focus()`/`blur()` remain the whole story there. A fake engine omits it too.
     */
    setSurfaceFocus?(focused: boolean): void;
    /**
     * `copy-on-select`. Only ghostty-web copies a selection by itself (`copyOnSelect`,
     * `0.4.0-kelpi.21`); `@xterm/xterm` never does, so its handle omits this, as a fake does.
     */
    setCopyOnSelect?(enabled: boolean): void;
    /**
     * Suspend or resume PAINTING, without touching the VT (§N24 — `ghostty-web 0.4.0-kelpi.6`).
     *
     * Optional, and only ghostty-web has it: a widening `ghostty_terminal_resize` can leave
     * cells in libghostty-vt's own storage that the VT never wrote, and the engine's render
     * loop paints them on the very next frame. `@xterm/xterm` has no such state (its buffer is
     * JS objects), and a fake engine has no canvas — both simply omit this, and the adapter's
     * hold becomes a no-op for them.
     */
    setPaintSuspended?(suspended: boolean): void;
    /**
     * Scroll a search match into view (and, on an engine with no highlight layer, select it).
     * Engine-specific on purpose: the two engines' `scrollToLine` mean different things (xterm.js
     * takes the absolute buffer line to put at the top of the viewport; ghostty-web takes the
     * number of lines scrolled UP from the bottom).
     */
    revealMatch?(match: TerminalMatchLocation): void;
    /**
     * The search highlight (#306): the needle to highlight every visible match of, or null.
     * ghostty-web paints them (`0.4.0-kelpi.16`); xterm.js has no layer and uses this only to give
     * the selection that shows its revealed match the search colours. A fake omits it.
     */
    setSearchHighlight?(query: { readonly needle: string; readonly caseSensitive: boolean } | null): void;
    /** The link underline (#303). Only ghostty-web has the layer (`0.4.0-kelpi.18`). */
    setLinkUnderline?(cells: readonly TerminalCellRun[] | null): void;
    /**
     * The screen as it is now, copied (#303): each cell's character and OSC 8 link id, row-major.
     * One engine read for every row; the adapter keeps it until the engine next changes.
     */
    screenSnapshot?(): ScreenSnapshot | null;
    /**
     * #327: the fingerprints (`cellsFingerprint`) of the shown rows above, at and below `row`,
     * history included while scrolled back, `null` for a neighbour past either end of the buffer.
     * Only ghostty-web.
     */
    historyRows?(row: number): readonly [string | null, string, string | null] | null;
    /**
     * Pin the current match against the engine's buffer as it is NOW, or drop it (`null`).
     * Returns whether it was pinned: false when the needle is not where the match says, which is
     * what a buffer that has not caught up looks like. Only an engine with a layer has this.
     */
    setSearchCurrent?(match: TerminalMatchLocation | null): boolean;
    onSearchHighlightChange?(listener: (spans: readonly TerminalSearchSpan[]) => void): EngineDisposable;
    /**
     * C3's scroll, engine-specific for the same reason `revealMatch` is: the two engines count
     * their viewports from opposite ends. `offset` is normalized here to "lines above the live
     * bottom" so the adapter above can be engine-agnostic; `scroll` takes the engines' shared
     * sign (positive = toward the bottom).
     */
    scroll?(delta: number): void;
    scrollToBottom?(): void;
    scrollOffset?(): number;
    onScroll?(listener: (offset: number) => void): EngineDisposable;
    /**
     * The alternate screen is active: a full-screen app (vim, less, htop) owns the grid. Both
     * engines answer through their xterm-shaped `buffer.active.type`; a fake omits it.
     */
    alternateScreen?(): boolean;
    /** C3's long-press word selection. See `TerminalRenderer.selectWordAt`. */
    selectWordAt?(clientX: number, clientY: number): boolean;
    /** Extra teardown beyond `terminal.dispose()`. */
    dispose?(): void;
}

export type EngineLoader = (options: ResolvedRendererOptions) => Promise<EngineHandle>;

export interface ResolvedRendererOptions {
    readonly engine: TerminalEngine;
    readonly fontFamily: string;
    readonly fontSize: number;
    readonly cellHeightAdjust: number;
    readonly theme: TerminalTheme;
    readonly cols: number;
    readonly rows: number;
    readonly scrollbackLines: number;
    readonly scrollbackBytes: number;
    readonly cursorBlink: boolean;
    readonly allowTransparency: boolean;
}

// ── defaults ────────────────────────────────────────────────────────────────────────

/**
 * The bundled Nerd Font first (see `fonts.ts`): without it a powerlevel10k prompt is a row of
 * tofu boxes, because no system monospace on macOS carries Powerline or Nerd Font glyphs.
 */
export const DEFAULT_FONT_FAMILY = TERMINAL_FONT_FALLBACKS;
/**
 * What the engine renders when the daemon's `font-size` is null.
 *
 * `SETTINGS_TERMINAL_FONT_SIZE_DEFAULT` (`settings/sections.ts`) is the same number and must
 * stay so: it is what Settings ▸ Appearance shows for an absent key and what ⌘0 writes (#175),
 * so a difference would put the slider's claim and the pane's pixels out of step. The settings
 * catalog is free of React and of this layer by design (it is imported by daemon-side tests), so
 * the number is restated there and pinned against drift by `settings/text-size.test.ts`.
 */
export const DEFAULT_FONT_SIZE = 13;
/** xterm counts lines. */
export const DEFAULT_SCROLLBACK_LINES = 10_000;
/** ghostty-web counts bytes (issue #140); native Ghostty defaults to 10 MB. */
export const DEFAULT_SCROLLBACK_BYTES = 5_000_000;
/**
 * Queued bytes tolerated before the engine is open; beyond this the oldest chunks go.
 *
 * **1 MiB, down from 4 MB (issue #78).** Two reasons, and they agree:
 *
 *   - It is the daemon's own number. `DEFAULT_CLIENT_QUEUE_BYTES` (`daemon/src/ws/streams.ts`)
 *     is 1 MiB: past that the daemon decides a client is too far behind to be worth queueing
 *     for, drops what it has and re-seeds with a fresh replay. Holding more than the sender is
 *     willing to hold buys nothing: the bytes above the line are the ones a re-seed replaces.
 *   - It is what the budgeted mount flush can drain in a few frames. The flush writes for
 *     `REPLAY_TICK_BUDGET_MS` (8 ms) and yields; at the parse rates measured on this tree
 *     (`scripts/ui-audit/switch-freeze-storm.mjs`) 1 MiB is a handful of ticks. At 4 MB a pane
 *     that overflows spends most of a second in the engine before it can be interrupted, and a
 *     workspace switch mounts up to `DEFAULT_MOUNT_LIMIT` (12) panes at once.
 *
 * What it costs: a snapshot bigger than this loses its OLDEST rows (the queue drops from the
 * front, behind the leading RIS: see `queue`), so a pane whose history is enormous comes back
 * with the bottom of its scrollback rather than all of it. That is the same trade the engine
 * already makes at `DEFAULT_SCROLLBACK_BYTES`, one order later.
 */
export const PENDING_WRITE_LIMIT_BYTES = 1024 * 1024;

/**
 * Ceiling on how long one engine startup may hold the serialization gate (see
 * `serializeEngineStartup`). A startup that wedges must not wedge every pane behind it, so the
 * next waiter goes anyway once this elapses — the gate narrows a race, it is not a lock whose
 * failure mode is a hung window.
 */
export const ENGINE_STARTUP_GATE_TIMEOUT_MS = 10_000;

/**
 * Ceiling on the resize→replay paint hold (§N24). See `AdapterRenderer.resize`.
 *
 * The daemon owes one settled-resize replay per changed grid and takes
 * `DEFAULT_RESIZE_RESYNC_MS` (150 ms) to settle before it even snapshots, so the honest window
 * is "150 ms plus a snapshot plus a socket". This is the defensive cap on top of that: a replay
 * that never arrives — a socket that dropped mid-gesture, a pane the daemon has already
 * detached, a resize the hub decided not to resync — must not leave a pane frozen forever.
 *
 * Releasing on the timeout is a DELIBERATE fall back to the pre-N24 behaviour for that one
 * frame (the engine may still be holding the corrupt cells), because a stale-but-live pane is
 * better than a dead one, and the very next byte from the shell repaints it. It is counted
 * (`paintHoldTimeouts`) precisely so "this never happens in practice" stays a measurement.
 */
export const RESIZE_PAINT_HOLD_TIMEOUT_MS = 1_000;

/**
 * Dark palette matching the chrome tokens (`--kelpi-bg` / `--kelpi-fg`). Hex only — see
 * `TerminalTheme`.
 *
 * The foreground is **ghostty's own default** (`#FFFFFF`, `src/config/Config.zig`), not the
 * chrome's `textPrimary`. The terminal is ghostty's surface, and a body dimmer than the pane
 * header that frames it is precisely the "ordinary output reads like SGR dim" the audit found
 * (run-B L4): against `#0A0A0C` the chrome grey is 17.7:1 while ghostty's white is 20.4:1, and
 * the difference is exactly the gap a user reads as "this text is faint".
 */
export const DEFAULT_TERMINAL_THEME: TerminalTheme = {
    background: '#0A0A0C',
    foreground: '#FFFFFF',
    cursor: '#FFFFFF',
    cursorAccent: '#0A0A0C',
    selectionBackground: '#2A3550',
    selectionForeground: '#E6E6EA',
    black: '#15151A',
    red: '#D9707A',
    green: '#5FBE89',
    yellow: '#D3A329',
    blue: '#6F9BD8',
    magenta: '#B18AD1',
    cyan: '#5FB3B3',
    white: '#C9C9D1',
    brightBlack: '#4A4A55',
    brightRed: '#E88E96',
    brightGreen: '#7FD4A3',
    brightYellow: '#E5BE55',
    brightBlue: '#8FB5E6',
    brightMagenta: '#C7A6E0',
    brightCyan: '#7FCACA',
    brightWhite: '#F2F2F6'
};

/**
 * The light column of the same palette — the values `styles.css` defines under
 * `prefers-color-scheme: light` / `[data-kelpi-theme="light"]`, as data.
 *
 * It exists so the palette can be chosen from the RESOLVED chrome bucket instead of by reading
 * the DOM at a moment nobody controls. Reading CSS variables one commit too early is how the
 * light foreground (`#2B2B2E`) ended up painted on the dark background for a whole session
 * (run-B L4): the values were never wrong, the *timing* was.
 */
export const LIGHT_TERMINAL_THEME: TerminalTheme = {
    background: '#FFFFFF',
    foreground: '#2B2B2E',
    cursor: '#2B2B2E',
    cursorAccent: '#FFFFFF',
    selectionBackground: '#CFE0F5',
    selectionForeground: '#2B2B2E',
    black: '#2B2B2E',
    red: '#D0453C',
    green: '#3F9457',
    yellow: '#B99413',
    blue: '#3D74C0',
    magenta: '#8158C8',
    cyan: '#3F8F8F',
    white: '#D8D6D0',
    brightBlack: '#6B6C70',
    brightRed: '#E0655C',
    brightGreen: '#4FA46B',
    brightYellow: '#C8A52A',
    brightBlue: '#5E8AC4',
    brightMagenta: '#9A72DD',
    brightCyan: '#4FA8A8',
    brightWhite: '#FFFFFF'
};

/** The palette for a resolved chrome bucket (`chrome/theme.ts` `ChromeBucket`). */
export function terminalThemePreset(bucket: 'light' | 'dark'): TerminalTheme {
    return bucket === 'light' ? LIGHT_TERMINAL_THEME : DEFAULT_TERMINAL_THEME;
}

/**
 * The search-highlight roles (#306). Kelpi config keys (`search-match-*`, terminal-surface.md
 * §3.1) rather than palette colours, so they have no CSS token below and a `theme =` palette
 * never names them.
 */
export type TerminalSearchRole =
    | 'searchBackground'
    | 'searchForeground'
    | 'searchSelectedBackground'
    | 'searchSelectedForeground';

/**
 * CSS custom properties the terminal reads, with the dark preset as the fallback — same
 * pattern as `grid/tokens.ts`, so assembly unifies the palette by defining them on `:root`.
 */
export const TERMINAL_TOKEN_NAMES: Readonly<Record<Exclude<keyof TerminalTheme, TerminalSearchRole>, string>> = {
    background: '--kelpi-term-bg',
    foreground: '--kelpi-term-fg',
    cursor: '--kelpi-term-cursor',
    cursorAccent: '--kelpi-term-cursor-accent',
    selectionBackground: '--kelpi-term-selection-bg',
    selectionForeground: '--kelpi-term-selection-fg',
    black: '--kelpi-term-black',
    red: '--kelpi-term-red',
    green: '--kelpi-term-green',
    yellow: '--kelpi-term-yellow',
    blue: '--kelpi-term-blue',
    magenta: '--kelpi-term-magenta',
    cyan: '--kelpi-term-cyan',
    white: '--kelpi-term-white',
    brightBlack: '--kelpi-term-bright-black',
    brightRed: '--kelpi-term-bright-red',
    brightGreen: '--kelpi-term-bright-green',
    brightYellow: '--kelpi-term-bright-yellow',
    brightBlue: '--kelpi-term-bright-blue',
    brightMagenta: '--kelpi-term-bright-magenta',
    brightCyan: '--kelpi-term-bright-cyan',
    brightWhite: '--kelpi-term-bright-white'
};

/**
 * RIS — the engine-agnostic full reset (`ingest.ts` uses it when a replay supersedes the
 * screen). Verified on both engines: clears screen + scrollback, resets modes (DECCKM,
 * bracketed paste), leaves the alternate screen, homes the cursor.
 */
export const TERMINAL_RESET_SEQUENCE = '\u001bc';

const COLOR_PATTERN = /^(#[0-9a-f]{3}|#[0-9a-f]{6}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\))$/i;

/** ghostty-web parses only these forms; anything else would silently render black. */
export function isEngineColor(value: string | undefined | null): value is string {
    return typeof value === 'string' && COLOR_PATTERN.test(value.trim());
}

/**
 * Drop undefined members before handing a theme to an engine. Required twice over: the
 * engines' `ITheme` is not `exactOptionalPropertyTypes`-compatible, and an explicit
 * `undefined` would override their built-in default with black at runtime.
 */
export function compactTheme(theme: TerminalTheme): Record<string, string> {
    const compact: Record<string, string> = {};
    for (const [key, value] of Object.entries(theme)) {
        if (typeof value === 'string' && value !== '') compact[key] = value;
    }
    return compact;
}

/**
 * Resolve the palette from CSS custom properties on `element` (or `:root`), keeping `base`
 * (the dark preset unless the caller knows better) for anything unset or in a color format the
 * engines cannot parse.
 *
 * Pass the bucket's preset as `base` when the caller knows which appearance it is rendering:
 * the DOM read is only as current as the last theme stamp, and the preset is the answer that
 * cannot be stale.
 */
export function resolveTerminalTheme(element?: Element | null, base: TerminalTheme = DEFAULT_TERMINAL_THEME): TerminalTheme {
    const scope = element ?? (typeof document === 'undefined' ? null : document.documentElement);
    if (scope === null || typeof getComputedStyle !== 'function') return base;
    let styles: CSSStyleDeclaration;
    try {
        styles = getComputedStyle(scope);
    } catch {
        return base;
    }
    const resolved: Record<string, string> = {};
    for (const [key, token] of Object.entries(TERMINAL_TOKEN_NAMES)) {
        const raw = styles.getPropertyValue(token).trim();
        if (isEngineColor(raw)) resolved[key] = raw;
    }
    return { ...base, ...resolved };
}

// ── engine selection ────────────────────────────────────────────────────────────────

export function resolveTerminalEngine(raw?: string | null | undefined): TerminalEngine {
    const value = (raw ?? '').trim().toLowerCase();
    return value === 'xterm' || value === 'ghostty' ? value : DEFAULT_TERMINAL_ENGINE;
}

/**
 * `VITE_TERMINAL_ENGINE` at build time; `ghostty` unless it says otherwise.
 *
 * Written as the literal `import.meta.env.VITE_TERMINAL_ENGINE` on purpose: that exact form is
 * the one Vite replaces at build time. Reading it through a cast of `import.meta`, or with `?.`,
 * left the expression in the bundle unreplaced, undefined in the browser, and every build on
 * the default engine (#353). `engine-build.test.ts` builds this file to hold that down.
 */
export function configuredTerminalEngine(): TerminalEngine {
    return resolveTerminalEngine(import.meta.env.VITE_TERMINAL_ENGINE);
}

// ── cell metrics ────────────────────────────────────────────────────────────────────

/**
 * Cell estimate for the geometry a pane needs BEFORE its engine exists (and for jsdom, where
 * there is no 2D context at all).
 *
 * It measures the way the engine does — `fonts.ts` `measureCellSize` mirrors ghostty-web's
 * `ceil(measureText('M').width)` — so the columns a pane attaches with are the columns the
 * engine will report afterwards. Measuring differently is not a harmless approximation: a
 * fractional advance yields one column too many, whose canvas is then wider than the pane and
 * clipped on the right (the p10k filler that runs off the edge). Accuracy also depends on the
 * font being LOADED, which is why every caller awaits `loadTerminalFonts()` first.
 */
export function estimateCellSize(fontSize: number, fontFamily: string): CellSize {
    return measureCellSize(fontSize, fontFamily);
}

// ── engine startup serialization (run-F N1) ─────────────────────────────────────────

/**
 * Every engine startup in the page runs one at a time.
 *
 * ghostty-web 0.4 puts **every terminal in the tab through one shared WASM instance**, and its
 * `init()` is not idempotent under concurrency — the shipped dist is literally
 *
 *     let R = null;
 *     async function init() { R || (R = await Ghostty.load()); }
 *
 * so two panes that start while neither `load()` has settled each see `R === null`, each
 * instantiate the module, and the singleton ends up whichever finished last. Panes then hold
 * terminals from *different* instances, allocate from one heap and index another, and the first
 * write after `open()` lands outside the buffer it was measured against:
 *
 *     RangeError: offset is out of bounds
 *         at Uint8Array.set        ← GhosttyTerminal.write: alloc into instance A,
 *         at K.write                 `new Uint8Array(memory.buffer).set(bytes, ptr)`
 *
 * That is run-F N1 — two occurrences in four full audit runs, always on a flow that reveals a
 * pane while another engine is still coming up (`kelpi pane split`, `kelpi workspace create`).
 * Serializing the whole startup — load, `open()`, geometry, and the first flush — means a
 * second pane never instantiates while the first is mid-flight, which is the window the bug
 * lives in. The cost is nothing after the first pane: `init()` returns an already-resolved
 * promise and the rest of the critical section is synchronous.
 *
 * **What the gate holds, since issue #78: load, `open()`, geometry, and the FIRST 8 ms of the
 * flush, not all of it.** The critical section is about instantiation: two panes must not be
 * inside `load()` at once, and the first write into a terminal must not race another pane's
 * `createTerminal`. A snapshot's remaining chunks are neither. By the time the drain's second
 * tick runs there is exactly one WASM instance (that is what `init()`'s memo guarantees once
 * the first load has settled), writes and allocations into it are ordinary synchronous calls on
 * one thread, and the ordering that matters (this pane's own bytes, in arrival order) is the
 * queue's job, not the gate's. Holding the whole parse here made a workspace switch N sequential
 * multi-megabyte parses with nothing between them, which is the freeze the issue is about.
 *
 * It is a *narrowing*, not a proof of absence, which is why the retry path exists too.
 */
let engineStartupGate: Promise<void> = Promise.resolve();

/** Resolve when `promise` settles or `ms` elapses — whichever comes first. Never rejects. */
function settledOrAfter(promise: Promise<void>, ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        // A gate timer must never hold a test runner (or Node) open on its own.
        (timer as unknown as { unref?: () => void }).unref?.();
        void promise.then(
            () => {
                clearTimeout(timer);
                resolve();
            },
            () => {
                clearTimeout(timer);
                resolve();
            }
        );
    });
}

/**
 * Run `task` with no other serialized startup in flight. Exported because it is the seam the
 * unit tests assert exclusivity through.
 */
export function serializeEngineStartup<T>(task: () => Promise<T>, timeoutMs = ENGINE_STARTUP_GATE_TIMEOUT_MS): Promise<T> {
    const predecessor = engineStartupGate;
    let release: () => void = () => undefined;
    engineStartupGate = new Promise<void>((resolve) => {
        release = resolve;
    });
    return (async (): Promise<T> => {
        await settledOrAfter(predecessor, timeoutMs);
        try {
            return await task();
        } finally {
            release();
        }
    })();
}

/** Drop the queue between test files, so one pending startup cannot stall the next suite. */
export function resetEngineStartupGateForTests(): void {
    engineStartupGate = Promise.resolve();
}

// ── engine fault injection (the stress harness's seam) ──────────────────────────────

/** Where a synthetic engine failure is planted. */
export type EngineFaultKind = 'load' | 'open' | 'write';

/**
 * A page-global hook the renderer consults, so a harness can make the N1 failure happen on
 * demand instead of waiting for a one-in-two run of the full audit.
 *
 * Nothing in the app installs it: the adapter reads `globalThis.__kelpiTerminalFaults` once per
 * renderer and holds `undefined` in every real session, so the cost in production is one
 * property read at construction. `packages/shell/scripts/renderer-start-stress.mjs` sets it
 * over CDP; returning a message plants that error, returning nothing lets the call through.
 */
export interface EngineFaultHook {
    fault(kind: EngineFaultKind, engine: TerminalEngine): string | undefined;
}

function engineFaultHook(): EngineFaultHook | undefined {
    const hook = (globalThis as { __kelpiTerminalFaults?: EngineFaultHook | undefined }).__kelpiTerminalFaults;
    return hook !== undefined && typeof hook.fault === 'function' ? hook : undefined;
}

// ── the adapter ─────────────────────────────────────────────────────────────────────

function resolveOptions(options: TerminalRendererOptions | undefined, engine: TerminalEngine): ResolvedRendererOptions {
    return {
        engine,
        fontFamily: options?.fontFamily ?? DEFAULT_FONT_FAMILY,
        fontSize: options?.fontSize ?? DEFAULT_FONT_SIZE,
        cellHeightAdjust: Number.isFinite(options?.cellHeightAdjust) ? Math.round(options?.cellHeightAdjust ?? 0) : 0,
        theme: options?.theme ?? DEFAULT_TERMINAL_THEME,
        cols: Math.max(1, Math.trunc(options?.cols ?? 80)),
        rows: Math.max(1, Math.trunc(options?.rows ?? 24)),
        scrollbackLines: options?.scrollbackLines ?? DEFAULT_SCROLLBACK_LINES,
        scrollbackBytes: options?.scrollbackBytes ?? DEFAULT_SCROLLBACK_BYTES,
        cursorBlink: options?.cursorBlink ?? true,
        // §N17: `false`, both engines' own default. See `TerminalRendererOptions`.
        allowTransparency: options?.allowTransparency ?? false
    };
}

function byteLength(data: Uint8Array | string): number {
    return typeof data === 'string' ? data.length : data.length;
}

/**
 * Where a synthesized key has to land: the engine's hidden `<textarea>`, or the host itself when
 * there is none yet (C1).
 *
 * The textarea is the honest target and not merely a convenient one. Both engines put one inside
 * the host - ghostty-web's is created by `open()` (`source/lib/terminal.ts:440-470`), xterm.js's
 * is `.xterm-helper-textarea` - and it is the element a physical key actually arrives at, because
 * it is the element the engine focuses. Dispatching there means the event CAPTURES down through
 * the host on its way, which is what puts the pane's kitty interceptor (a capture-phase listener
 * on `[data-terminal-host]`) ahead of the engine's own listener, exactly as it is for a real key.
 * Dispatching on the host instead would make the host the target, where capture and bubble
 * listeners run in registration order and the interceptor's guarantee of going first is gone.
 *
 * The host fallback is for an engine that has not built its textarea (a fake, an engine still
 * loading): the vendored engine binds `keydown` on the container, so the key still encodes; only
 * the ordering guarantee above is weaker, and no real pane is in that state once it is live.
 */
export function engineKeyTarget(host: HTMLElement | null): HTMLElement | null {
    if (host === null) return null;
    return host.querySelector('textarea') ?? host;
}

class AdapterRenderer implements TerminalRenderer {
    /** #303: told after the engine applied output, a reset or a resize (`onContentChange`). */
    private readonly contentListeners = new Set<() => void>();
    /** #303: the screen as last read for `screenRowsKey`, until the engine next changes. */
    private screen: ScreenSnapshot | null | undefined = undefined;
    readonly engine: TerminalEngine;

    private options: ResolvedRendererOptions;
    private handle: EngineHandle | undefined;
    private openPromise: Promise<void> | undefined;
    private disposed = false;
    /** The engine threw from inside itself; it takes no further bytes (run-F N1). */
    private poisoned = false;
    /** `open()` resolved — the point after which a failure is the owner's to hear about. */
    private opened = false;
    /**
     * Has the CURRENT engine been handed any bytes? A reset on an engine that has not is a
     * no-op and is skipped (`resetTerminal`): since ghostty-web `0.4.0-kelpi.10` every engine
     * comes up on its own fresh WASM instance, so there is no predecessor's grid to clear, and
     * the fresh-instance replay reset would otherwise instantiate a SECOND memory per mount for
     * nothing — one that lives until the next GC and counts against V8's per-process cap.
     */
    private engineWritten = false;

    /**
     * #349: true while PTY output is being handed to the engine. Anything the engine emits on
     * `onData` inside that call is its own reply to a query in the output (ghostty-web answers
     * DSR 5n / 6n), never a keystroke, and is dropped: the daemon answers every query once, for
     * the pane (`isForwardedQueryReply`), where an engine reply would add one per open window.
     * xterm.js parses after `write()` returns, so its engine is kept from answering at the parser
     * instead (`leaveDaemonQueriesUnanswered`).
     */
    private parsingOutput = false;

    private readonly dataListeners = new Set<(data: string) => void>();
    private readonly bellListeners = new Set<() => void>();
    private readonly titleListeners = new Set<(title: string) => void>();
    private readonly selectionListeners = new Set<(selection: string) => void>();
    /** C3 - every listener on the viewport's distance from the live bottom. */
    private readonly scrollListeners = new Set<(offset: number) => void>();
    /** #306 - every listener on what the search highlight painted. */
    private readonly searchListeners = new Set<(spans: readonly TerminalSearchSpan[]) => void>();
    /** #306 - the search highlight the owner asked for, re-applied to every engine it builds. */
    private searchHighlight: TerminalSearchHighlight | null = null;
    /**
     * #306 - the `seq` of the newest current match pinned on THIS engine (0: none yet).
     *
     * A current match is stated from the bottom of the buffer as it was when the reply was
     * written, so it can be pinned once, and only against a buffer that is complete: a reply is
     * never pinned twice (by then output has moved the bottom), and an older one handed back
     * (another window stepped away and back) is never pinned at all.
     */
    private pinnedSearchSeq = 0;
    /**
     * Bytes of a replay still to be parsed: no current match is pinned against half a screen,
     * and `onReplayApplied` does not fire against one either.
     */
    private searchReplayLeft = 0;
    /** A `reset()` arrived and `onReplayApplied` has not yet said its replay landed. */
    private replayPending = false;
    private readonly replayListeners = new Set<() => void>();
    /** Has THIS engine been handed a search? An engine that never was needs no `null`. */
    private searchOnEngine = false;
    private readonly failureListeners = new Set<(error: unknown) => void>();
    private readonly engineDisposables: EngineDisposable[] = [];

    private pending: (Uint8Array | string)[] = [];
    private pendingBytes = 0;
    /**
     * The mount flush in flight, or null (issue #78). Identity is the supersession token: a
     * newer replay, a dispose or a poison replaces (or clears) it, and a pump that finds
     * `this.draining !== current` after a write abandons the rest, the same rule
     * `ingest.ts`'s pump follows for the application it is in the middle of.
     */
    private draining: { cancel: (() => void) | null } | null = null;
    /** The leading queued RIS represents reset(), including an engine-specific replay reset. */
    private queuedReset = false;
    /**
     * The element `open()` was given, and the route to the engine's own hidden `<textarea>`.
     *
     * Two callers, both of which need that textarea and neither of which may know the engine's
     * internal DOM: `dispatchKey` raises C1's key bar keys AT it (so the event path is a physical
     * key's), and `applyTextInputAttributes` puts C2's software-keyboard hints ON it. The engine
     * creates it in `open()` and destroys it in `dispose()`, so the host is what both resolve
     * through rather than a reference either could hold.
     */
    private host: HTMLElement | null = null;
    private wantFocus = false;
    /**
     * §N20 — the SURFACE's focus, which is not the same thing as the DOM caret (`wantFocus`).
     *
     * `true` until the pane reports otherwise, so an engine that opens before its first focus
     * report looks the way upstream always did rather than flashing an outline for a frame.
     */
    private wantSurfaceFocus = true;
    /** `copy-on-select`, as last asked; on until the pane says otherwise, as the engine is. */
    private wantCopyOnSelect = true;
    private requestedCols: number;
    private requestedRows: number;
    private readonly faults: EngineFaultHook | undefined;
    /**
     * C2 - what the owner has asked the engine's hidden textarea to say.
     *
     * Held rather than written once, because the textarea is the ENGINE's: it is created by
     * `open()` and destroyed by `dispose()`, so an attribute set before the engine is up, or set
     * on the textarea of an engine that then dies and is rebuilt, has to be re-applied to
     * whichever textarea exists now. Empty on every desktop pane, and an empty map is the fast
     * path out of `applyTextInputAttributes` - so a desktop terminal pays nothing and its
     * textarea keeps exactly the attributes the engine gave it. The element it is applied to is
     * found through `host` above.
     */
    private textInputAttributes: Record<string, string | null> = {};

    /**
     * §N24 — the resize→replay paint hold.
     *
     * `holding` is set when a new grid is requested and cleared when the settled-resize replay
     * has been written back in (or the timeout fires). `sawResetWhileHeld`
     * is how the replay is recognised: `ingest.replay()` is the ONLY caller of `reset()`, and it
     * always does `reset()` then `write(snapshot)` — so the write that follows a reset is the
     * authoritative screen, and the frame after it is safe to paint.
     */
    private holding = false;
    private sawResetWhileHeld = false;
    private replayRemaining: number | null = null;
    private holdTimer: ReturnType<typeof setTimeout> | null = null;
    private holdTimeouts = 0;
    private readonly holdListeners = new Set<(held: boolean) => void>();

    constructor(
        engine: TerminalEngine,
        private readonly loader: EngineLoader,
        options?: TerminalRendererOptions
    ) {
        this.engine = engine;
        this.options = resolveOptions(options, engine);
        this.requestedCols = this.options.cols;
        this.requestedRows = this.options.rows;
        // Read once, at construction: `write()` is the hottest path in the client and must not
        // pay a global lookup per PTY chunk. Undefined in every real session.
        this.faults = engineFaultHook();
    }

    get cols(): number {
        return this.handle?.terminal.cols ?? this.requestedCols;
    }

    get rows(): number {
        return this.handle?.terminal.rows ?? this.requestedRows;
    }

    get ready(): Promise<void> {
        return this.openPromise ?? Promise.resolve();
    }

    get failed(): boolean {
        return this.poisoned;
    }

    /** §N24 — is a resize→replay paint hold in force right now? */
    get paintHeld(): boolean {
        return this.holding;
    }

    /** §N24 — holds released by the timeout instead of by a replay. Expected to stay 0. */
    get paintHoldTimeouts(): number {
        return this.holdTimeouts;
    }

    onPaintHoldChange(listener: (held: boolean) => void): () => void {
        this.holdListeners.add(listener);
        return () => this.holdListeners.delete(listener);
    }

    onEngineFailure(listener: (error: unknown) => void): () => void {
        this.failureListeners.add(listener);
        return () => this.failureListeners.delete(listener);
    }

    onReplayApplied(listener: () => void): () => void {
        this.replayListeners.add(listener);
        return () => this.replayListeners.delete(listener);
    }

    open(element: HTMLElement): Promise<void> {
        if (this.openPromise !== undefined) return this.openPromise;
        this.host = element;
        this.openPromise = this.load(element);
        return this.openPromise;
    }

    write(data: Uint8Array | string): void {
        if (this.disposed || this.poisoned) return;
        /**
         * ZERO BYTES ARE A NO-OP, AND THEY MUST NOT REACH THE ENGINE (N23, and the whole of N1).
         *
         * ghostty-web's `write()` hands `bytes.length` to the WASM allocator and then does
         * `new Uint8Array(memory.buffer).set(bytes, ptr)`. Zig answers a ZERO-size allocation
         * with its non-null sentinel address — 0xFFFFFFFF, which JS reads back as `-1` — so
         * `set(empty, -1)` throws `RangeError: offset is out of bounds`. That is the exact
         * stack run-F, run-H, run-U and run-V all logged, and the daemon produces the input for
         * it routinely: a pane whose shell has not printed yet snapshots to NOTHING, so its
         * attach replay is an empty frame and the first write into the fresh engine kills it
         * (61 of 181 replays in a 60-round close/adjust storm were empty). Fixed in the engine
         * too (`0.4.0-kelpi.5`); kept here because this layer decides whether a pane restarts,
         * and it must never restart over zero bytes.
         */
        if (data.length === 0) {
            /**
             * …but an EMPTY replay is still a replay (§N24).
             *
             * ~34 % of replay frames under close/adjust churn are empty — a pane whose shell has
             * not printed yet snapshots to nothing — and the `reset()` in front of this one has
             * already applied the authoritative screen (RIS clears it, which is exactly what the
             * corrupt cells needed). Returning without ending the hold would leave the pane
             * frozen on its last good frame until the timeout, for a replay that DID arrive.
             */
            if (this.holding && this.sawResetWhileHeld && (this.replayRemaining ?? 0) <= 0) {
                this.releaseHold();
            }
            return;
        }
        const terminal = this.handle?.terminal;
        if (terminal === undefined) {
            this.queue(data);
            return;
        }
        /**
         * A mount flush still draining owns the ORDER (issue #78). These bytes are the live
         * tail behind a snapshot whose rows are still queued; handed to the engine now they
         * would paint in front of history that has not been written yet. So they go to the back
         * of the same queue and the pump keeps its promise: everything in arrival order, none
         * of it in one synchronous parse.
         */
        if (this.draining !== null) {
            // Uncapped, unlike `queue()`: this is a CONTINUATION of a live stream, and cutting
            // bytes out of the middle of one is the splice `ingest.ts`'s N23 note refuses. The
            // drain it is waiting behind is bounded, so the wait is too.
            this.pending.push(data);
            this.pendingBytes += byteLength(data);
            return;
        }
        this.deliver(terminal, data);
    }

    abortReplay(): void {
        if (this.disposed || this.poisoned) return;
        this.sawResetWhileHeld = false;
        this.replayRemaining = null;
        // #306: the superseding replay's `reset()` states its own length.
        this.searchReplayLeft = 0;
        // …and re-arms this, so the CAN written below does not announce the abandoned replay.
        this.replayPending = false;
        this.cancelDrain();
        this.write(REPLAY_CANCEL_SEQUENCE);
    }

    reset(replayLength?: number): void {
        if (this.disposed || this.poisoned) return;
        // #306: a replay is arriving; a current match is pinned only once all of it is parsed.
        this.searchReplayLeft = replayLength ?? 0;
        this.replayPending = true;
        // §N24: a reset while held is the leading edge of the replay — the write behind it is
        // the authoritative screen, and that is what ends the hold (see `write`).
        if (this.holding) {
            this.sawResetWhileHeld = true;
            this.replayRemaining = replayLength ?? null;
            // The replay has arrived. Its budgeted parse, rather than the arrival timeout,
            // now decides when the whole screen is safe to paint.
            this.clearHoldTimer();
        }
        const terminal = this.handle?.terminal;
        if (terminal === undefined) {
            /**
             * The engine is still loading — so drop the queue (a replay supersedes anything
             * waiting) and make the reset the FIRST thing it will be handed.
             *
             * The reset is queued rather than assumed away: "a fresh engine needs no RIS" was
             * once false for the engine the app ships, because ghostty-web ran every Terminal
             * through one shared WASM instance and a Terminal constructed moments after
             * another was disposed came up holding that one's grid — a pane REMOUNTING on a
             * workspace switch painted its snapshot over its predecessor's screen. Since
             * `0.4.0-kelpi.10` every engine has its own instance, so whether the queued reset
             * has anything to clear is decided where it is applied (`resetTerminal`): it runs
             * only if bytes have reached this engine, and the mount flush's first tick, which
             * writes the queue straight into the engine `open()` just built, skips it.
             */
            this.pending = [TERMINAL_RESET_SEQUENCE];
            this.pendingBytes = byteLength(TERMINAL_RESET_SEQUENCE);
            this.queuedReset = true;
            return;
        }
        /**
         * …and a reset while the MOUNT FLUSH is still draining supersedes it (issue #78).
         *
         * `ingest.replay()` is the only caller of `reset()`, and it always resets before it
         * applies a snapshot: so this reset says a newer screen is arriving, and every row still
         * queued from the older one is already inside it. Abandoning the remainder is
         * `ingest.ts`'s own supersession rule, one layer down, and it is what keeps a stack of
         * re-seeds (a workspace switched twice, a `pty-resync` behind a slow mount) costing the
         * chunks already written rather than all of them. No CAN byte is needed here, unlike
         * ingest's: the abandoned chunks were never handed to the parser, so there is no escape
         * sequence half-read for the reset to be eaten by.
         */
        this.cancelDrain();
        // xterm keeps an in-stream RIS; Ghostty's dedicated reset replaces its allocator.
        this.guard(() => this.resetTerminal(terminal), 'reset');
        if (this.holding && this.replayRemaining === 0) this.releaseHold();
        // #306: an empty replay is complete already (its write never reaches `deliver`).
        if (this.searchReplayLeft <= 0) this.applySearchHighlight();
        this.announceReplayApplied();
    }

    onData(listener: (data: string) => void): () => void {
        this.dataListeners.add(listener);
        return () => this.dataListeners.delete(listener);
    }

    onBell(listener: () => void): () => void {
        this.bellListeners.add(listener);
        return () => this.bellListeners.delete(listener);
    }

    onTitleChange(listener: (title: string) => void): () => void {
        this.titleListeners.add(listener);
        return () => this.titleListeners.delete(listener);
    }

    /** §TERM-034. `''` for a poisoned/unopened engine, or one with no selection read. */
    selection(): string {
        if (this.disposed || this.poisoned) return '';
        const terminal = this.handle?.terminal;
        if (terminal?.getSelection === undefined) return '';
        // Swallowed, not guarded: a failed selection read is cosmetic and must never poison a
        // pane whose PTY is fine.
        let value = '';
        this.swallow(() => {
            value = terminal.getSelection?.() ?? '';
        });
        return value;
    }

    onSelectionChange(listener: (selection: string) => void): () => void {
        this.selectionListeners.add(listener);
        return () => this.selectionListeners.delete(listener);
    }

    clearSelection(): void {
        if (this.disposed || this.poisoned) return;
        this.swallow(() => this.handle?.terminal.clearSelection?.());
    }

    /** C3 - the long-press word selection; `false` for an engine that has none. */
    selectWordAt(clientX: number, clientY: number): boolean {
        if (this.disposed || this.poisoned) return false;
        const select = this.handle?.selectWordAt;
        if (select === undefined) return false;
        let selected = false;
        // Swallowed for the reason `selection()` is: a word that did not take is cosmetic, and a
        // pane whose PTY is fine must not be poisoned by a gesture.
        this.swallow(() => {
            selected = select(clientX, clientY);
        });
        return selected;
    }

    // ── C3: the scroll (MOBILE-PLAN.md §4) ──────────────────────────────────────────
    //
    // Cosmetic by the same rule as `revealMatch` right below: a scroll that did not take leaves
    // the viewport where it was, and no pane is worth poisoning for it.

    scrollLines(delta: number): void {
        if (this.disposed || this.poisoned) return;
        if (!Number.isFinite(delta) || delta === 0) return;
        this.swallow(() => this.handle?.scroll?.(delta));
    }

    scrollToBottom(): void {
        if (this.disposed || this.poisoned) return;
        this.swallow(() => this.handle?.scrollToBottom?.());
    }

    /** `0` for an engine that is gone, not open, or has no scroll: all of them are "at the bottom". */
    scrollOffset(): number {
        if (this.disposed || this.poisoned) return 0;
        let offset = 0;
        this.swallow(() => {
            offset = this.handle?.scrollOffset?.() ?? 0;
        });
        return Number.isFinite(offset) ? Math.max(0, offset) : 0;
    }

    onScrollChange(listener: (offset: number) => void): () => void {
        this.scrollListeners.add(listener);
        return () => this.scrollListeners.delete(listener);
    }

    alternateScreen(): boolean {
        if (this.disposed || this.poisoned) return false;
        let alternate = false;
        this.swallow(() => {
            alternate = this.handle?.alternateScreen?.() === true;
        });
        return alternate;
    }

    resize(cols: number, rows: number): void {
        if (this.disposed) return;
        // Zero-size guard (terminal-surface.md §15.4): a transient 0×0 layout pass must never
        // reach the engine, let alone the PTY.
        if (!Number.isFinite(cols) || !Number.isFinite(rows)) return;
        const nextCols = Math.max(1, Math.trunc(cols));
        const nextRows = Math.max(1, Math.trunc(rows));
        this.requestedCols = nextCols;
        this.requestedRows = nextRows;
        if (this.poisoned) return;
        const terminal = this.handle?.terminal;
        if (terminal === undefined) return; // applied at open
        if (terminal.cols === nextCols && terminal.rows === nextRows) return;
        /**
         * §N24 — HOLD THE PAINT ACROSS THE RESIZE→REPLAY WINDOW.
         *
         * The grid is about to change under a VT whose contents this client does not own. The
         * daemon owns them: it resizes the PTY and the server-side VT, waits for the gesture to
         * settle, and sends one replay that re-seeds this engine (`ws/streams.ts` `resyncPane`,
         * N11/N12's contract — the server VT is authoritative and the replay is the sync
         * mechanism). Between the two, the engine holds a grid it has not been told the contents
         * of, and ghostty-web will happily paint it: a widening `ghostty_terminal_resize` under
         * heap churn leaves cells in libghostty-vt's own storage that the VT never wrote, which
         * read back as constant-stride runs of increasing codepoints and stale off-screen text
         * (N23's exonerated residual — measured at 119 of 120 close/reopen cycles, and every
         * frame in the window, not just the first).
         *
         * Suspend the engine's paint before resizing, and resume after the complete replay.
         * The Ghostty replay reset also replaces its VT storage: RIS alone can let recycled
         * history pages bring old output back after the replacement snapshot starts scrolling.
         *
         * A re-arm during an existing hold is deliberate: a drag emits several grid changes and
         * each one gets its own window, ending at the last one's replay.
         */
        this.beginHold();
        this.guard(() => terminal.resize(nextCols, nextRows), 'resize');
        this.announceContent();
    }

    focus(): void {
        this.wantFocus = true;
        if (this.disposed || this.poisoned) return;
        this.swallow(() => this.handle?.terminal.focus());
    }

    blur(): void {
        this.wantFocus = false;
        if (this.disposed || this.poisoned) return;
        this.swallow(() => this.handle?.terminal.blur());
    }

    /** C1 - see the interface. Synthesized keydown at the engine's own input node. */
    dispatchKey(init: TerminalKeyInit): boolean {
        if (this.disposed || this.poisoned) return false;
        const target = engineKeyTarget(this.host);
        if (target === null) return false;
        // The event has to be constructed from the TARGET's own realm: a jsdom test (and an
        // Electron page with more than one document) has a `KeyboardEvent` per window, and a
        // listener in another realm fails the `instanceof` its handlers are written against.
        const view = target.ownerDocument.defaultView;
        if (view === null) return false;
        let dispatched = false;
        // Swallowed, not guarded: a key the engine chokes on is a lost keystroke, never a reason
        // to poison a pane whose PTY is fine.
        this.swallow(() => {
            target.dispatchEvent(new view.KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
            dispatched = true;
        });
        return dispatched;
    }

    setSurfaceFocus(focused: boolean): void {
        this.wantSurfaceFocus = focused;
        if (this.disposed || this.poisoned) return;
        this.swallow(() => this.handle?.setSurfaceFocus?.(focused));
    }

    setCopyOnSelect(enabled: boolean): void {
        this.wantCopyOnSelect = enabled;
        if (this.disposed || this.poisoned) return;
        this.swallow(() => this.handle?.setCopyOnSelect?.(enabled));
    }

    /** C2 - see the interface. Merges into what is already asked for; `null` removes. */
    setTextInputAttributes(attributes: Readonly<Record<string, string | null>>): void {
        if (this.disposed) return;
        this.textInputAttributes = { ...this.textInputAttributes, ...attributes };
        this.applyTextInputAttributes();
    }

    /**
     * Put the asked-for attributes onto whichever textarea the engine currently owns.
     *
     * Swallowed rather than guarded: a textarea attribute is a hint to a software keyboard, and a
     * failure to set one must never poison an engine whose PTY is fine.
     */
    private applyTextInputAttributes(): void {
        const names = Object.keys(this.textInputAttributes);
        if (names.length === 0) return;
        const target = this.handle?.terminal.textarea ?? this.host?.querySelector('textarea') ?? null;
        if (target === null) return;
        this.swallow(() => {
            for (const name of names) {
                const value = this.textInputAttributes[name];
                if (value === null || value === undefined) target.removeAttribute(name);
                else target.setAttribute(name, value);
            }
        });
    }

    setTheme(theme: TerminalTheme): void {
        this.options = { ...this.options, theme };
        if (this.disposed || this.poisoned) return;
        this.swallow(() => this.handle?.setTheme?.(theme));
        /*
         * …and REDRAW what is already on screen (§APP-014).
         *
         * Both engines paint incrementally, so a new palette otherwise applies only to the next
         * cell they draw: the audit caught exactly that — a canvas whose most-painted colour
         * was still the old background while the new theme's cursor colour was already on it.
         * libghostty had no equivalent gap, because `ghostty_app_update_config` rebuilt the
         * surface's whole frame.
         *
         * Cheap and idempotent (one walk of the cell buffer), and a theme only changes when a
         * config file does.
         *
         * §N18: until `ghostty-web 0.4.0-kelpi.7` this walk repainted the OLD background anyway —
         * a cell reports the colours its WASM terminal was CONSTRUCTED with, and the engine
         * painted them literally, so the theme reached everything except the cells. The engine
         * now resolves a DEFAULT cell through its live theme at paint time, and this repaint is
         * what makes that resolution reach the rows nothing has written to since.
         */
        this.repaint();
    }

    cellSize(): CellSize {
        const measured = this.handle?.cellSize?.();
        if (measured !== undefined && measured.width > 0 && measured.height > 0) return measured;
        const estimate = estimateCellSize(this.options.fontSize, this.options.fontFamily);
        if (this.options.engine !== 'ghostty' || this.options.cellHeightAdjust === 0) return estimate;
        return { width: estimate.width, height: estimate.height + Math.max(-MAX_CELL_HEIGHT_SHRINK_PX, this.options.cellHeightAdjust) };
    }

    repaint(): void {
        if (this.disposed || this.poisoned) return;
        // A repaint walks the WASM cell buffer, so it can throw the same way `write()` does.
        this.guard(() => this.handle?.repaint?.(), 'repaint');
    }

    remeasure(cellHeightAdjust?: number): void {
        if (this.disposed || this.poisoned) return;
        if (this.engine === 'ghostty' && cellHeightAdjust !== undefined && Number.isFinite(cellHeightAdjust)) {
            this.options = { ...this.options, cellHeightAdjust: Math.round(cellHeightAdjust) };
        }
        this.swallow(() => this.handle?.remeasure?.(cellHeightAdjust));
    }

    setFontSize(size: number, cellHeightAdjust?: number): void {
        if (this.disposed || this.poisoned) return;
        if (!Number.isFinite(size) || size <= 0) return;
        // The adapter's own copy first: `cellSize()` falls back to an estimate off these two
        // before the engine has measured, and an estimate at the old size would be a wrong grid.
        this.options = {
            ...this.options,
            fontSize: size,
            ...(this.engine === 'ghostty' && cellHeightAdjust !== undefined && Number.isFinite(cellHeightAdjust)
                ? { cellHeightAdjust: Math.round(cellHeightAdjust) }
                : {})
        };
        // Swallowed like `remeasure`: a size that did not take leaves the engine drawing at the
        // old one, which is a cosmetic fault and no reason to poison a pane whose PTY is fine.
        this.swallow(() => this.handle?.setFontSize?.(size, cellHeightAdjust));
    }

    setDevicePixelRatio(ratio: number): void {
        if (this.disposed || this.poisoned) return;
        // Nothing to remember for an engine still loading: it reads the live ratio when it opens.
        // A failed redraw leaves a blurry pane, which is not worth poisoning one whose PTY is fine.
        this.swallow(() => this.handle?.setDevicePixelRatio?.(ratio));
    }

    revealMatch(match: TerminalMatchLocation): void {
        if (this.disposed || this.poisoned) return;
        // Cosmetic: a scroll or a selection that did not take is not worth poisoning a pane
        // whose PTY is otherwise fine, and the overlay's counter is unaffected either way.
        this.swallow(() => this.handle?.revealMatch?.(match));
    }

    setSearchHighlight(highlight: TerminalSearchHighlight | null): void {
        if (this.disposed) return;
        this.searchHighlight = highlight;
        this.applySearchHighlight();
    }

    private screenSnapshot(): ScreenSnapshot | null {
        const handle = this.handle;
        if (handle?.screenSnapshot === undefined || this.disposed || this.poisoned) return null;
        if (this.screen === undefined) {
            let snapshot: ScreenSnapshot | null = null;
            this.swallow(() => {
                snapshot = handle.screenSnapshot?.() ?? null;
            });
            this.screen = snapshot;
        }
        return this.screen;
    }

    hasHyperlinkAt(row: number, col: number): boolean {
        const screen = this.screenSnapshot();
        return screen !== null && row >= 0 && row < screen.rows && col >= 0 && col < screen.cols &&
            (screen.links[row * screen.cols + col] ?? 0) !== 0;
    }

    screenRowsKey(rows: readonly number[]): string | null {
        const screen = this.screenSnapshot();
        if (screen === null) return null;
        const parts = [`${String(screen.cols)}x${String(screen.rows)}`];
        for (const row of rows) {
            if (row < 0 || row >= screen.rows) {
                parts.push('');
                continue;
            }
            const from = row * screen.cols;
            // Numbers, not characters: a key is only ever compared, and a stray codepoint past
            // U+10FFFF would throw in `String.fromCodePoint`.
            parts.push(
                `${screen.codepoints.subarray(from, from + screen.cols).join(',')};${screen.links.subarray(from, from + screen.cols).join(',')}`
            );
        }
        return parts.join('\n');
    }

    historyRows(row: number): readonly [string | null, string, string | null] | null {
        const handle = this.handle;
        if (handle?.historyRows === undefined || this.disposed || this.poisoned) return null;
        let rows: readonly [string | null, string, string | null] | null = null;
        this.swallow(() => {
            rows = handle.historyRows?.(row) ?? null;
        });
        return rows;
    }

    onContentChange(listener: () => void): () => void {
        this.contentListeners.add(listener);
        return () => this.contentListeners.delete(listener);
    }

    /**
     * Say the pending replay has landed, once, if it has: every byte of it parsed (`deliver`
     * counts them down) and no mount flush still queued in front of the live stream. Called
     * from each place one of those three facts can change - `reset()` for an empty replay,
     * `deliver()` for the last byte, the pump for the end of the flush - and a no-op at the rest.
     */
    private announceReplayApplied(): void {
        if (!this.replayPending || this.searchReplayLeft > 0 || this.draining !== null) return;
        if (this.handle === undefined || this.disposed || this.poisoned) return;
        this.replayPending = false;
        for (const listener of [...this.replayListeners]) {
            // A listener's failure is its own; it must never read as the engine's.
            try {
                listener();
            } catch {
                // ignored
            }
        }
    }

    /** #303: the engine applied something that can move what is on screen. */
    private announceContent(): void {
        this.screen = undefined;
        for (const listener of [...this.contentListeners]) {
            // A listener's failure is its own; it must never read as the engine's.
            try {
                listener();
            } catch {
                // ignored
            }
        }
    }

    setLinkUnderline(cells: readonly TerminalCellRun[] | null): boolean {
        const handle = this.handle;
        if (handle?.setLinkUnderline === undefined || this.disposed || this.poisoned) return false;
        // Cosmetic, like the search highlight: an underline that did not take is no reason to
        // lose the terminal under it.
        let drawn = false;
        this.swallow(() => {
            handle.setLinkUnderline?.(cells);
            drawn = true;
        });
        return drawn;
    }

    /**
     * Hand the engine the needle, and the current match if it is new and the buffer is whole.
     *
     * Called on every change and again whenever the buffer finishes catching up (the mount flush
     * drains, a replay's last byte is parsed), because a pin refused against a half-built buffer
     * is retried then. Cosmetic by the same rule as `revealMatch`: a highlight that did not take
     * is no reason to lose the terminal under it.
     */
    private applySearchHighlight(): void {
        const handle = this.handle;
        if (handle === undefined || this.disposed || this.poisoned) return;
        const highlight = this.searchHighlight;
        if (highlight === null && !this.searchOnEngine) return;
        this.searchOnEngine = highlight !== null;
        this.swallow(() =>
            handle.setSearchHighlight?.(
                highlight === null ? null : { needle: highlight.needle, caseSensitive: highlight.caseSensitive }
            )
        );
        const current = highlight?.current ?? null;
        if (current === null) {
            this.swallow(() => handle.setSearchCurrent?.(null));
            return;
        }
        if (current.seq <= this.pinnedSearchSeq) return;
        if (this.draining !== null || this.searchReplayLeft > 0) return;
        let pinned = false;
        this.swallow(() => {
            pinned = handle.setSearchCurrent?.({
                linesFromBottom: current.linesFromBottom,
                col: current.col,
                length: current.length
            }) === true;
        });
        if (pinned) this.pinnedSearchSeq = current.seq;
    }

    onSearchHighlightChange(listener: (spans: readonly TerminalSearchSpan[]) => void): () => void {
        this.searchListeners.add(listener);
        return () => this.searchListeners.delete(listener);
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        const wasHolding = this.holding;
        this.clearHoldTimer();
        this.holding = false;
        this.sawResetWhileHeld = false;
        if (wasHolding) this.announceHold(false);
        this.holdListeners.clear();
        this.releaseEngine();
        // Cancels the mount flush's next tick as well as emptying the queue (issue #78): a pane
        // evicted mid-drain (every outgoing pane on a workspace switch) must not leave a timer
        // that wakes up to write into a disposed engine.
        this.cancelDrain();
        // Let the host go with the engine: a disposed renderer must not keep a detached pane's
        // DOM alive, the next engine gets its own, and `dispatchKey` has to answer false rather
        // than raise a key into it.
        this.host = null;
        this.dataListeners.clear();
        this.bellListeners.clear();
        this.titleListeners.clear();
        this.selectionListeners.clear();
        this.scrollListeners.clear();
        this.failureListeners.clear();
        this.replayListeners.clear();
    }

    // ── internals ───────────────────────────────────────────────────────────────────

    /**
     * §N24 — start (or re-arm) the resize→replay paint hold.
     *
     * A no-op for an engine with no `setPaintSuspended` (`@xterm/xterm`, a fake): its buffer is
     * JS objects, it has no uninitialised cell storage to paint, and holding a paint it cannot
     * suspend would only cost a timer.
     */
    private beginHold(): void {
        if (this.handle?.setPaintSuspended === undefined) return;
        this.sawResetWhileHeld = false;
        this.replayRemaining = null;
        if (!this.holding) {
            this.holding = true;
            this.swallow(() => this.handle?.setPaintSuspended?.(true));
            this.announceHold(true);
        }
        this.clearHoldTimer();
        // A missing replay must not freeze the pane (for example, a disconnected client or
        // a secondary window whose local resize does not change the owning window's PTY).
        this.holdTimer = setTimeout(() => {
            this.holdTimer = null;
            if (!this.holding) return;
            this.holdTimeouts += 1;
            this.releaseHold();
        }, RESIZE_PAINT_HOLD_TIMEOUT_MS);
        (this.holdTimer as unknown as { unref?: () => void }).unref?.();
    }

    /** End the hold and let the engine paint again (a forced full frame, in the engine). */
    private releaseHold(): void {
        this.clearHoldTimer();
        if (!this.holding) return;
        this.holding = false;
        this.sawResetWhileHeld = false;
        this.replayRemaining = null;
        if (!this.disposed) this.swallow(() => this.handle?.setPaintSuspended?.(false));
        this.announceHold(false);
    }

    private clearHoldTimer(): void {
        if (this.holdTimer === null) return;
        clearTimeout(this.holdTimer);
        this.holdTimer = null;
    }

    private announceHold(held: boolean): void {
        for (const listener of [...this.holdListeners]) {
            try {
                listener(held);
            } catch {
                /* a listener that throws must not take the hold's bookkeeping with it */
            }
        }
    }

    /**
     * Run an engine call that touches the VT. A throw means the engine is gone — poison it,
     * never call it again, and tell the owner so it can build a fresh one.
     */
    private guard(action: () => void, kind: 'write' | 'reset' | 'resize' | 'repaint'): void {
        const planted = kind === 'write' ? this.faults?.fault('write', this.engine) : undefined;
        if (planted !== undefined) {
            this.poison(new RangeError(planted));
            return;
        }
        try {
            action();
        } catch (error) {
            this.poison(error);
        }
    }

    /** Cosmetic engine calls (focus, theme, re-measure): a throw is not worth killing a pane. */
    private swallow(action: () => void): void {
        try {
            action();
        } catch {
            /* a pane whose caret or palette did not take is still a working terminal */
        }
    }

    /**
     * Abandon the engine. Idempotent, and deliberately quiet: the owner decides what a user
     * sees, and a failure that happens DURING `open()` is already carried by that rejection —
     * announcing it here as well would restart the pane twice for one fault.
     */
    private poison(error: unknown): void {
        if (this.poisoned) return;
        this.poisoned = true;
        // Including a mount flush still in flight: the engine it was draining into is gone, and
        // its next tick must not be a timer pointing at a dead adapter (issue #78).
        this.cancelDrain();
        // §N24: a poisoned engine is about to be disposed and replaced — drop the hold rather
        // than leave a timer pointing at a dead adapter. Announced, so the pane's published
        // state cannot be left saying "held" for an engine that no longer exists.
        const wasHolding = this.holding;
        this.clearHoldTimer();
        this.holding = false;
        this.sawResetWhileHeld = false;
        if (wasHolding) this.announceHold(false);
        if (!this.opened) return;
        for (const listener of [...this.failureListeners]) {
            try {
                listener(error);
            } catch {
                /* a listener that throws must not swallow the failure for the others */
            }
        }
    }

    /** Unhook and free whatever engine this adapter is holding. Safe to call twice. */
    private releaseEngine(): void {
        for (const disposable of this.engineDisposables) {
            try {
                disposable.dispose();
            } catch {
                /* an engine that fails to unhook must not block teardown */
            }
        }
        this.engineDisposables.length = 0;
        const handle = this.handle;
        this.handle = undefined;
        this.engineWritten = false;
        if (handle === undefined) return;
        try {
            handle.dispose?.();
        } catch {
            /* ignore */
        }
        try {
            handle.terminal.dispose();
        } catch {
            /* ignore */
        }
    }

    /**
     * Hold bytes for an engine that does not exist yet, in pieces the flush can pace itself in.
     *
     * Sliced on the way IN (issue #78), on `ingest.ts`'s own boundary rule: the drain below
     * spends a time budget in whole chunks, and a single multi-megabyte entry would be one
     * unbudgeted WASM parse however carefully the drain is paced. The replay path already
     * arrives pre-sliced (`ingest.pump` writes 64 KiB at a time, and before the engine exists
     * every one of those writes lands here), so this is the belt for everything else: a direct
     * `write()` from a test, an embedder, or a future caller that is not the ingest.
     */
    private queue(data: Uint8Array | string): void {
        for (let offset = 0; offset < data.length; ) {
            const { chunk, next } = sliceChunk(data, offset, REPLAY_CHUNK_BYTES);
            this.pending.push(chunk);
            this.pendingBytes += byteLength(chunk);
            offset = next;
        }
        if (this.pendingBytes <= PENDING_WRITE_LIMIT_BYTES) return;
        /**
         * Over the cap, drop the OLDEST chunks, but never the leading RIS.
         *
         * The reset is what makes the snapshot behind it the whole truth, and `reset()` plants
         * it at the head of the queue precisely because a remounting pane inherits the WASM slot
         * a disposed one just freed (see `reset`). The pre-#78 loop shifted from index 0, so a
         * queue that overflowed dropped the RIS FIRST and painted the new pane's history over
         * its predecessor's screen: the exact defect the reset exists to prevent.
         *
         * Oldest-first (rather than `ingest.ts`'s drop-the-hold-whole) because nothing follows
         * this queue: it IS the pane's screen, no re-seed is promised behind it, and the rows a
         * user is looking at are at the END. The residual is that the first surviving chunk can
         * begin mid-sequence and print a few stray characters on one row until the next redraw.
         */
        const keepReset = this.pending[0] === TERMINAL_RESET_SEQUENCE;
        const floor = keepReset ? 1 : 0;
        while (this.pendingBytes > PENDING_WRITE_LIMIT_BYTES && this.pending.length > floor + 1) {
            const [dropped] = this.pending.splice(floor, 1);
            if (dropped === undefined) break;
            this.pendingBytes -= byteLength(dropped);
        }
    }

    /**
     * Clear the engine for an authoritative replay — unless nothing has been written to it,
     * in which case it is already clear (`engineWritten`). A fresh engine on its own WASM
     * instance holds nothing, and ghostty's dedicated reset replaces that instance with
     * another; skipping it halves the instances a mount creates.
     */
    private resetTerminal(terminal: XtermLikeTerminal): void {
        if (!this.engineWritten) return;
        if (this.handle?.resetForReplay !== undefined) this.handle.resetForReplay();
        else terminal.write(TERMINAL_RESET_SEQUENCE);
        this.engineWritten = false;
        this.announceContent();
    }

    private deliver(
        terminal: XtermLikeTerminal,
        data: Uint8Array | string,
        strict = false,
        queuedReset = false
    ): void {
        // CONTAIN (run-F N1): ghostty-web's `write()` reaches straight into the shared WASM
        // heap and can throw `RangeError: offset is out of bounds`. Unwrapped, that throw goes
        // wherever the byte came from (the WebSocket message handler) as an unhandled
        // rejection, and the pane keeps feeding a dead engine. Caught here it poisons the
        // renderer exactly once, which is the signal the pane restarts on.
        const write = (): void => {
            if (queuedReset) {
                this.resetTerminal(terminal);
                return;
            }
            this.parsingOutput = true;
            try {
                terminal.write(data);
            } finally {
                this.parsingOutput = false;
            }
            this.engineWritten = true;
        };
        if (strict) {
            const planted = this.faults?.fault('write', this.engine);
            if (planted !== undefined) throw new RangeError(planted);
            write();
        } else {
            this.guard(write, 'write');
        }
        this.announceContent();
        /**
         * §N24, this was the replay: end the hold, in the SAME synchronous turn as the write.
         *
         * `reset()` + `write()` is `ingest.replay()`, and nothing else in the client produces
         * that pair. Resuming here (rather than on a timer, or from the pane) is what makes the
         * whole window atomic with respect to painting: the engine's grid changed, every frame
         * since was suppressed, and the first frame allowed through is the one drawn from the
         * snapshot that has just been parsed. `setPaintSuspended(false)` forces a full render,
         * so that frame is complete rather than a dirty-row patch.
         */
        if (!queuedReset && this.holding && this.sawResetWhileHeld) {
            if (this.replayRemaining !== null) this.replayRemaining -= data.length;
            if (this.replayRemaining === null || this.replayRemaining <= 0) this.releaseHold();
        }
        // #306: the replay's last byte is in; retry a current match it held back.
        if (!queuedReset && this.searchReplayLeft > 0) {
            this.searchReplayLeft -= data.length;
            if (this.searchReplayLeft <= 0) this.applySearchHighlight();
        }
        this.announceReplayApplied();
    }

    /**
     * **The mount flush, budgeted (issue #78).**
     *
     * A pane that mounts while its engine is still loading queues its whole attach replay
     * (`write()` above), and until this existed `open()` handed the lot to the engine in one
     * `for` loop. ghostty-web parses a payload in ONE synchronous WASM call, so a workspace
     * switch (which unmounts every outgoing pane and mounts every incoming one, up to
     * `DEFAULT_MOUNT_LIMIT` of them) was N multi-megabyte parses back to back with nothing
     * between them, no paint, no input, no flow-control ack. The wedged thread cannot ack, the
     * daemon's queue overflows, and the overflow re-seeds with ANOTHER full replay
     * (`ingest.ts:19-32`'s compounding loop, from the other end).
     *
     * So it drains on the same pump `ingest.ts` uses for a replay that arrives after the engine
     * exists: write chunks until `REPLAY_TICK_BUDGET_MS` is spent, yield to the event loop,
     * continue. The pane paints its history progressively instead of all at once, which is what
     * a terminal has always done with a slow stream.
     *
     * A RESIZE mid-drain is deliberately NOT a cancel, unlike a reset or a teardown. The
     * remaining chunks are this pane's own history and the grid they are parsed at is the one
     * the pane is now, which is the same thing that happens to live output during a drag; and
     * the daemon owes one settled-resize replay per changed grid (§N24), which arrives as a
     * `reset()` and supersedes whatever is left anyway. Cancelling here would throw away
     * scrollback for a redraw that is already promised.
     *
     * `strict` marks the FIRST tick, which runs synchronously inside `loadExclusive` and so
     * inside the startup gate. Two things ride on that: a normal-sized screen still lands
     * before `open()` resolves, exactly as it did before this existed, and a planted write fault
     * still THROWS out of the startup (run-F N1's contract: the pane hears a rejected `open()`
     * and rebuilds) rather than being caught into a poison the caller never sees.
     */
    private pump(strict = false): void {
        const current = this.draining;
        if (current === null) return;
        current.cancel = null;
        const terminal = this.handle?.terminal;
        if (terminal === undefined) {
            this.draining = null;
            return;
        }
        const start = Date.now();
        while (this.pending.length > 0) {
            const chunk = this.pending.shift();
            if (chunk === undefined) break;
            this.pendingBytes = Math.max(0, this.pendingBytes - byteLength(chunk));
            const queuedReset = this.queuedReset;
            this.queuedReset = false;
            this.deliver(terminal, chunk, strict, queuedReset);
            // A write may have poisoned the engine, or fired a handler that superseded this
            // drain (a newer replay's `reset()`), or torn the pane down outright.
            if (this.disposed || this.poisoned || this.draining !== current) return;
            if (Date.now() - start >= REPLAY_TICK_BUDGET_MS && this.pending.length > 0) {
                const timer = setTimeout(() => this.pump(), 0);
                // A drain timer must never hold a test runner (or Node) open on its own.
                (timer as unknown as { unref?: () => void }).unref?.();
                current.cancel = () => clearTimeout(timer);
                return;
            }
        }
        this.draining = null;
        // #306: the buffer is whole now, so a current match held back can be pinned.
        this.applySearchHighlight();
        this.announceReplayApplied();
    }

    /** Abandon whatever the flush had left: a supersession, a poison, a teardown. */
    private cancelDrain(): void {
        const current = this.draining;
        this.draining = null;
        this.pending = [];
        this.pendingBytes = 0;
        this.queuedReset = false;
        current?.cancel?.();
    }

    /**
     * The startup runs inside the page-wide gate: see `serializeEngineStartup`. The critical
     * section is not just the WASM load: `open()` allocates the shared instance's terminal and
     * the flush's first tick is the first thing that writes into it, which is exactly where
     * N1's `RangeError` landed. What the gate does NOT hold, since issue #78, is the rest of
     * that flush.
     */
    private load(element: HTMLElement): Promise<void> {
        return serializeEngineStartup(() => this.loadExclusive(element));
    }

    private async loadExclusive(element: HTMLElement): Promise<void> {
        // Disposed while queued behind another startup — a pane evicted mid-wait must not cost
        // the shared WASM instance another terminal on its way out.
        if (this.disposed) return;

        const planted = this.faults?.fault('load', this.engine);
        if (planted !== undefined) throw new Error(planted);

        const loadOptions = this.options;
        const handle = await this.loader(loadOptions);
        if (this.disposed) {
            try {
                handle.dispose?.();
                handle.terminal.dispose();
            } catch {
                /* ignore */
            }
            return;
        }

        const terminal = handle.terminal;
        // `open()` throws where there is no 2D context (jsdom, a detached container). Free the
        // engine — ghostty-web has already allocated a WASM terminal by then — and leave the
        // adapter un-opened, so the caller sees a rejected `ready` and the queue is not lost.
        try {
            const plantedOpen = this.faults?.fault('open', this.engine);
            if (plantedOpen !== undefined) throw new Error(plantedOpen);
            terminal.open(element);
        } catch (error) {
            try {
                handle.dispose?.();
                terminal.dispose();
            } catch {
                /* the open failure is the interesting one */
            }
            throw error;
        }
        this.handle = handle;
        this.engineWritten = false;

        /**
         * Everything from here on talks to a LIVE engine, and every one of these calls reaches
         * into the shared WASM heap. Run-F N1 threw from the flush at the bottom — after
         * `open()` had returned cleanly — which left the adapter holding a half-started engine
         * whose WASM terminal was never freed while the rejection went to the pane. Wrapping
         * the tail means one outcome per startup: either a renderer that is fully live, or a
         * freed engine and a rejection the owner can retry on.
         */
        try {
            this.engineDisposables.push(
                terminal.onData((data) => {
                    if (this.parsingOutput) return;
                    for (const listener of [...this.dataListeners]) listener(data);
                })
            );
            const bell = terminal.onBell?.((): void => {
                for (const listener of [...this.bellListeners]) listener();
            });
            if (bell !== undefined) this.engineDisposables.push(bell);
            const title = terminal.onTitleChange?.((value: string): void => {
                for (const listener of [...this.titleListeners]) listener(value);
            });
            if (title !== undefined) this.engineDisposables.push(title);
            // §TERM-034: both engines emit a bare "it changed"; the adapter resolves the TEXT
            // once and hands it to every listener, so a pane never reads the engine N times.
            const selection = terminal.onSelectionChange?.((): void => {
                const value = terminal.getSelection?.() ?? '';
                for (const listener of [...this.selectionListeners]) listener(value);
            });
            if (selection !== undefined) this.engineDisposables.push(selection);
            // C3: the viewport moved. The engine fires this for a scroll the app asked for AND
            // for the snap back to the bottom that any PTY byte causes, which is the half a
            // caller cannot see coming.
            const scroll = handle.onScroll?.((offset: number): void => {
                // #327: the screen as last read is of the rows that were shown before this.
                this.screen = undefined;
                for (const listener of [...this.scrollListeners]) listener(offset);
            });
            if (scroll !== undefined) this.engineDisposables.push(scroll);
            const search = handle.onSearchHighlightChange?.((spans): void => {
                for (const listener of [...this.searchListeners]) listener(spans);
            });
            if (search !== undefined) this.engineDisposables.push(search);

            // Metrics first, then geometry, then the bytes. A replay written before the resize
            // would be parsed at the CONSTRUCTION grid and then reflowed by it, which is what
            // stacks duplicate prompt copies on re-attach (terminal-surface.md §4).
            try {
                // The font can settle while the loader still holds the fallback adjustment.
                const adjustment = this.options.cellHeightAdjust;
                handle.remeasure?.(adjustment === loadOptions.cellHeightAdjust ? undefined : adjustment);
                // B3: a size set while the loader was in flight (the phone's pinch, in another
                // pane) has nowhere to go until now.
                if (this.options.fontSize !== loadOptions.fontSize) handle.setFontSize?.(this.options.fontSize, adjustment);
            } catch {
                /* a failed remeasure leaves the engine on its construction metrics */
            }
            if (terminal.cols !== this.requestedCols || terminal.rows !== this.requestedRows) {
                terminal.resize(this.requestedCols, this.requestedRows);
            }

            /**
             * The queued replay, drained on a time budget (issue #78): see `pump`.
             *
             * The first tick runs HERE, synchronously, so a normal-sized screen is on the engine
             * before `open()` resolves exactly as it always was, and so run-F N1's planted write
             * fault still rejects the startup. What changed is the tail: a multi-megabyte
             * snapshot yields after 8 ms and finishes on its own timers, OUTSIDE the startup
             * gate this method runs in: see `serializeEngineStartup`, which no longer holds
             * every other pane behind one pane's whole parse.
             */
            this.draining = { cancel: null };
            this.pump(true);

            // C2: the textarea only exists now, and it is a NEW one on every engine build. A
            // no-op unless a phone pane has asked for something (the map is empty otherwise).
            this.applyTextInputAttributes();

            // ghostty-web#100: `open()` focuses itself. Re-assert what the caller asked for.
            if (this.wantFocus) terminal.focus();
            else terminal.blur();
            // §N20: and the surface's focus with it — the engine is built with `focused: true`,
            // so a pane that was told it is unfocused BEFORE its engine finished loading (every
            // pane in a restored grid but one) would otherwise open blinking.
            handle.setSurfaceFocus?.(this.wantSurfaceFocus);
            // Copy-on-select: every engine is built with it on, so one the pane turned off before
            // it opened (or before a restart rebuilt it) is told again.
            handle.setCopyOnSelect?.(this.wantCopyOnSelect);
            // #306: and a search that is already open, so a pane that mounts or is rebuilt
            // mid-search comes up highlighted rather than waiting for the next keystroke. A new
            // engine has pinned nothing; its current match waits for the replay (see `deliver`).
            this.pinnedSearchSeq = 0;
            this.searchOnEngine = false;
            this.applySearchHighlight();
        } catch (error) {
            this.poisoned = true;
            // A first tick that threw leaves the rest of the queue pointing at an engine that is
            // about to be freed (issue #78): drop it with the engine, in the same turn.
            this.cancelDrain();
            this.releaseEngine();
            throw error;
        }

        this.opened = true;
    }
}

/** Build a renderer over a caller-supplied engine loader (tests, embedders, a third engine). */
export function createRendererFromLoader(
    engine: TerminalEngine,
    loader: EngineLoader,
    options?: TerminalRendererOptions
): TerminalRenderer {
    return new AdapterRenderer(engine, loader, options);
}

// ── engine loaders ──────────────────────────────────────────────────────────────────

/** The three fields of a ghostty-web cell the screen reads use. */
interface GhosttyCellLike {
    readonly codepoint: number;
    readonly width: number;
    readonly hyperlink_id: number;
}

const FORMAT_CHARACTER = /\p{Cf}/u;

/**
 * A row's fingerprint (#327), the daemon's `rowFingerprint` (`term/service.ts`) read off the
 * engine's cells: each cell's first codepoint, an empty cell as a space, a wide character's
 * spacer skipped, format characters dropped, trailing spaces trimmed. The daemon compares it with
 * its own rows to find the line a click in history was on; it never opens anything from it.
 */
export function cellsFingerprint(cells: readonly { readonly codepoint: number; readonly width: number }[]): string {
    let text = '';
    for (const cell of cells) {
        if (cell.width === 0) continue;
        const code = cell.codepoint;
        const char = code === 0 || code > 0x10ffff ? ' ' : String.fromCodePoint(code);
        if (!FORMAT_CHARACTER.test(char)) text += char;
    }
    return text.trimEnd();
}

/**
 * ghostty-web. `init()` loads the shared WASM (inlined as a `data:` URI — a strict
 * `connect-src 'self'` CSP blocks it, ghostty-web#188). Imported dynamically so a client that
 * never mounts a terminal (and a jsdom test run) never pays for it.
 */
export const loadGhosttyEngine: EngineLoader = async (options) => {
    const mod = await import('ghostty-web');
    // The WASM and the font in parallel; the Terminal must not be constructed before the font
    // is usable, because its renderer measures the cell in its constructor (fonts.ts §2).
    const [, ] = await Promise.all([mod.init(), loadTerminalFonts(options.fontSize)]);
    const terminal = new mod.Terminal({
        cols: options.cols,
        rows: options.rows,
        fontSize: options.fontSize,
        fontFamily: options.fontFamily,
        cellHeightAdjust: options.cellHeightAdjust,
        theme: compactTheme(options.theme),
        // BYTES here, not lines (ghostty-web#140).
        scrollback: options.scrollbackBytes,
        cursorBlink: options.cursorBlink,
        allowTransparency: options.allowTransparency,
        convertEol: false,
        // #303: the engine's own link detection underlined on its own rules (any scheme, half a
        // wrapped URL, nothing for a path). The pane asks the daemon instead and hands the
        // engine the cells to underline (`setLinkUnderline` below).
        linkDetection: false
    });
    const engineTerminal = terminal as unknown as XtermLikeTerminal;
    /**
     * #327: a row's cells as the viewport SHOWS it (row 0 at its top), history included while
     * scrolled back, the way the engine's own render loop reads it: the top `viewportY` rows are
     * scrollback lines, the rest the live screen (`screen`, one `getViewport` read, which the
     * engine reuses, so the caller takes it once). Null past either end of the buffer.
     */
    const shownLine = (row: number, screen: readonly GhosttyCellLike[]): readonly GhosttyCellLike[] | null => {
        const wasm = terminal.wasmTerm;
        if (wasm === undefined) return null;
        const scrollback = wasm.getScrollbackLength();
        const line = scrollback - Math.max(0, Math.floor(terminal.getViewportY())) + row;
        if (line < 0 || line >= scrollback + terminal.rows) return null;
        if (line < scrollback) return wasm.getScrollbackLine(line);
        const cols = terminal.cols;
        return screen.slice((line - scrollback) * cols, (line - scrollback + 1) * cols);
    };
    return {
        terminal: engineTerminal,
        resetForReplay: (): void => {
            // The shipped loader retains its compiled Module. Custom Ghostty instances made
            // from an Instance alone keep the existing in-stream-reset fallback.
            if (!terminal.resetForReplay()) terminal.write(TERMINAL_RESET_SEQUENCE);
        },
        cellSize: (): CellSize | undefined => {
            const renderer = terminal.renderer;
            if (renderer === undefined) return undefined;
            const metrics = renderer.getMetrics();
            if (metrics === undefined || metrics.width <= 0 || metrics.height <= 0) return undefined;
            return { width: metrics.width, height: metrics.height };
        },
        setTheme: (theme): void => {
            // `terminal.options.theme = …` only logs "theme changes after open() are not yet
            // fully supported" (ghostty-web#125); the renderer's own setter is the one that
            // takes effect (it re-derives the 16-color palette).
            const renderer = terminal.renderer;
            renderer?.setTheme(compactTheme(theme));
            /*
             * …then CLEAR the canvas to the new background (§APP-014), which is the MARGIN's
             * half of the repaint.
             *
             * The forced render that follows (`repaint`) walks the VT's rows and paints each
             * one, so the cell area is covered by that — but a canvas is `cols × rows` cells
             * plus whatever is left over at the right and bottom, and nothing in `render()`
             * touches the leftover. `clear()` is the engine's own one-line "fill the whole
             * canvas with `theme.background`" (a CLEAR under `allowTransparency`, §N17), so it
             * costs one rect and cannot disagree with the palette the line above just set.
             *
             * The CELL area used to need it too, and it did not help: the cells reported the
             * colours the WASM terminal was CONSTRUCTED with, so the render behind this clear
             * filled the old background straight back over it, row by row — §N18, fixed in the
             * engine (`0.4.0-kelpi.7`: `setTerminalDefaultColors` + a paint-time lookup), not
             * here. This call is the margin's, and the margin's only.
             */
            renderer?.clear();
        },
        remeasure: (cellHeightAdjust?: number): void => {
            // Belt and braces: the loader already awaited the font, but a face that landed
            // during `open()` would otherwise leave the cell at fallback metrics forever.
            if (cellHeightAdjust !== undefined && Number.isFinite(cellHeightAdjust) &&
                Math.round(cellHeightAdjust) !== terminal.options.cellHeightAdjust) {
                terminal.options.cellHeightAdjust = Math.round(cellHeightAdjust);
            } else {
                terminal.refreshMetrics();
            }
        },
        setFontSize: (size: number, cellHeightAdjust?: number): void => {
            // Row height first, then the size: each assignment is the engine's own option
            // setter (`handleOptionChange`), which re-measures the cell and resizes the canvas
            // at the grid it holds, and the second one measures against both new values. The
            // pane re-measures its GRID afterwards (`TerminalPane`), as it does for the row
            // height alone.
            if (cellHeightAdjust !== undefined && Number.isFinite(cellHeightAdjust) &&
                Math.round(cellHeightAdjust) !== terminal.options.cellHeightAdjust) {
                terminal.options.cellHeightAdjust = Math.round(cellHeightAdjust);
            }
            if (size !== terminal.options.fontSize) terminal.options.fontSize = size;
        },
        // `0.4.0-kelpi.27`: resizes the backing store and paints a full frame; a no-op when the
        // engine is already at `ratio`.
        setDevicePixelRatio: (ratio: number): void => {
            terminal.setDevicePixelRatio(ratio);
        },
        // §N20 — `ghostty_surface_set_focus`'s port. Safe before `open()`: the engine keeps the
        // flag and hands it to the renderer it builds there (`0.4.0-kelpi.4`).
        setSurfaceFocus: (focused): void => {
            terminal.setFocused(focused);
        },
        // Copy-on-select (`0.4.0-kelpi.21`). The engine reads the option at every copy, so a
        // Settings toggle governs the very next release.
        setCopyOnSelect: (enabled): void => {
            terminal.options.copyOnSelect = enabled;
        },
        // §N24 — `0.4.0-kelpi.6`. Suspends the engine's render loop and the forced render inside
        // its own `resize()`, and carries the canvas pixels across the resize instead of
        // clearing them, so the pane shows its last good frame for the length of the window.
        setPaintSuspended: (suspended): void => {
            terminal.setPaintSuspended(suspended);
        },
        repaint: (): void => {
            const renderer = terminal.renderer;
            const wasmTerm = terminal.wasmTerm;
            if (renderer === undefined || wasmTerm === undefined) return;
            /*
             * `scrollbarOpacity: 0`, EXPLICITLY. The parameter defaults to `1`, so an
             * argument-less forced render draws a phantom full-opacity scrollbar into any pane
             * with scrollback — and `renderScrollbar`'s backdrop clears the rightmost ~14px of
             * every row first, cutting off the last column or two of text. The engine's own
             * render loop then passes the terminal's real opacity (0 once the fade is done),
             * skips the scrollbar path, and — before `0.4.0-kelpi.8` — repainted nothing, so a
             * theme repaint left the right edge erased until those rows were rewritten. The
             * scrollbar belongs to the terminal's fade state machine, not to this forced
             * frame; if one is legitimately showing, the very next loop frame redraws it.
             */
            renderer.render(wasmTerm, true, terminal.viewportY, terminal, 0);
        },
        revealMatch: (match): void => {
            // ghostty-web's `scrollToLine(n)` sets `viewportY = clamp(n, 0, scrollbackLength)`,
            // and `viewportY` counts lines scrolled UP FROM THE BOTTOM (`scrollToBottom()` sets
            // it to 0) — its doc comment says "0 = top of scrollback", which the implementation
            // contradicts. So `linesFromBottom` is already in its units; centring the match in
            // the viewport is one subtraction.
            //
            // #306: and that is all. The match is PAINTED by the highlight layer below, not
            // selected: a selection is the user's (copy, drag, its own tracking across trims),
            // and it used to land on the wrong row anyway (`select()` before `0.4.0-kelpi.16`).
            const scrollback = terminal.getScrollbackLength();
            const viewportY = clamp(match.linesFromBottom - Math.floor(terminal.rows / 2), 0, scrollback);
            terminal.scrollToLine(viewportY);
        },
        // #306. A new needle or case flag also drops the engine's current match (it belonged to
        // the count it was selected in); which reply to pin, and when, is the adapter's call.
        setSearchHighlight: (query): void => {
            terminal.setSearchHighlight(query);
        },
        setLinkUnderline: (cells): void => {
            terminal.setLinkUnderline(cells === null ? null : cells.map((cell) => ({ ...cell })));
        },
        // One read for the whole screen as it is SHOWN, copied: the engine reuses its cell
        // objects. Scrolled into history (#327), the top rows are history lines, read the way the
        // engine's own render loop reads them; at the bottom it is the one viewport read.
        screenSnapshot: (): ScreenSnapshot | null => {
            const wasm = terminal.wasmTerm;
            if (wasm === undefined) return null;
            wasm.update();
            const cols = terminal.cols;
            const rows = terminal.rows;
            const codepoints = new Uint32Array(cols * rows);
            const links = new Uint32Array(cols * rows);
            const copy = (cells: readonly GhosttyCellLike[] | null, row: number): void => {
                if (cells === null) return;
                const count = Math.min(cells.length, cols);
                for (let col = 0; col < count; col++) {
                    const cell = cells[col]!;
                    codepoints[row * cols + col] = cell.codepoint;
                    links[row * cols + col] = cell.hyperlink_id;
                }
            };
            const screen = wasm.getViewport();
            for (let row = 0; row < rows; row++) copy(shownLine(row, screen), row);
            return { cols, rows, codepoints, links };
        },
        // #327: the rows around a click in history, as `rowFingerprint` (daemon) reads them.
        historyRows: (row): readonly [string | null, string, string | null] | null => {
            const wasm = terminal.wasmTerm;
            if (wasm === undefined) return null;
            wasm.update();
            const screen = wasm.getViewport();
            // A neighbour past either end of the buffer is `null`: not a blank row, a row this
            // engine does not have, which the daemon leaves out of the match.
            const print = (at: number): string | null => {
                const cells = shownLine(at, screen);
                return cells === null ? null : cellsFingerprint(cells);
            };
            return [print(row - 1), print(row) ?? '', print(row + 1)];
        },
        setSearchCurrent: (match): boolean => terminal.setSearchCurrent(match),
        onSearchHighlightChange: (listener): EngineDisposable =>
            terminal.onSearchHighlightChange((spans) => {
                listener(spans);
            }),
        // C3. `viewportY` IS "lines above the live bottom" here (see `revealMatch` above), so
        // the adapter's normalization is the identity for this engine.
        scroll: (delta): void => {
            terminal.scrollLines(delta);
        },
        scrollToBottom: (): void => {
            terminal.scrollToBottom();
        },
        scrollOffset: (): number => Math.max(0, Math.floor(terminal.getViewportY())),
        onScroll: (listener): EngineDisposable =>
            terminal.onScroll((offset: number) => {
                listener(Math.max(0, Math.floor(offset)));
            }),
        alternateScreen: (): boolean => terminal.buffer.active.type === 'alternate',
        /*
         * C3's long-press: a `dblclick` at the point, on the engine's own canvas.
         *
         * The engine's public `select()` cannot express this (it needs the word's extent, see
         * `TerminalRenderer.selectWordAt`), and its word lookup and pixel→cell mapping are both
         * private. Its `dblclick` listener is the one path that uses them, so raising the event
         * the engine already listens for is the smallest change that is right at every scroll
         * position. Nothing about the
         * event is engine-internal: it is a `MouseEvent` on a canvas, and the engine never reads
         * `isTrusted` (zero hits in `dist/` and `source/` - MOBILE-PLAN.md §7).
         *
         * `offsetX`/`offsetY` are what the engine reads, and they are not settable: Chromium
         * computes them at dispatch from the client point and the target's box, which is why the
         * client point is what this method takes. The side effect the engine adds is a copy to the
         * clipboard, which on a phone is a write with no transient activation behind it and will
         * usually be refused; the pane offers a Copy pill for exactly that reason (C4).
         */
        selectWordAt: (clientX, clientY): boolean => {
            const canvas = terminal.renderer?.getCanvas();
            if (canvas === undefined || canvas === null) return false;
            const view = canvas.ownerDocument.defaultView;
            if (view === null) return false;
            canvas.dispatchEvent(
                new view.MouseEvent('dblclick', {
                    bubbles: true,
                    cancelable: true,
                    clientX,
                    clientY,
                    detail: 2
                })
            );
            return true;
        }
    };
};

function clamp(value: number, low: number, high: number): number {
    return Math.max(low, Math.min(high, value));
}

/** The part of xterm.js's parser `leaveDaemonQueriesUnanswered` needs. */
export interface CsiHandlerRegistry {
    registerCsiHandler(id: { prefix?: string; final: string }, callback: (params: (number | number[])[]) => boolean): unknown;
}

/**
 * #349: keep an engine that parses after `write()` returns (xterm.js) from answering the queries
 * the daemon answers for the pane (`isForwardedQueryReply`): DA1, DA2, and DSR 5 / 6 / ? 6. A
 * handler that returns true stops xterm's own, which is the one that would reply.
 *
 * The renderer's `parsingOutput` drop only sees what an engine emits INSIDE `write()`, where
 * ghostty-web answers; xterm.js answers later, and each window would add a reply of its own. Not
 * filtered by content on `onData` either: a modified F3 is `CSI 1 ; 2 R`, a keystroke shaped
 * exactly like a cursor report.
 */
export function leaveDaemonQueriesUnanswered(parser: CsiHandlerRegistry): void {
    parser.registerCsiHandler({ final: 'c' }, () => true);
    parser.registerCsiHandler({ prefix: '>', final: 'c' }, () => true);
    parser.registerCsiHandler({ final: 'n' }, (params) => params[0] === 5 || params[0] === 6);
    parser.registerCsiHandler({ prefix: '?', final: 'n' }, (params) => params[0] === 6);
}

interface XtermRenderDimensions {
    readonly css?: { readonly cell?: { readonly width?: number; readonly height?: number } };
}

/** `@xterm/xterm`. The host page must also load `@xterm/xterm/css/xterm.css`. */
export const loadXtermEngine: EngineLoader = async (options) => {
    const [mod] = await Promise.all([import('@xterm/xterm'), loadTerminalFonts(options.fontSize)]);
    const terminal = new mod.Terminal({
        cols: options.cols,
        rows: options.rows,
        fontSize: options.fontSize,
        fontFamily: options.fontFamily,
        theme: compactTheme(options.theme),
        scrollback: options.scrollbackLines,
        cursorBlink: options.cursorBlink,
        allowTransparency: options.allowTransparency,
        convertEol: false
    });
    leaveDaemonQueriesUnanswered(terminal.parser);
    const engineTerminal = terminal as unknown as XtermLikeTerminal;
    /**
     * #306: this engine has no highlight layer, so it shows a revealed match by SELECTING it, and
     * while a search is open the selection takes the search's current-match colours (what every
     * engine did before #306, when the app swapped them in). Off the search path the theme's own
     * selection colours come back, so a drag-selection looks as it always did.
     */
    let theme = options.theme;
    let searching = false;
    const applyTheme = (): void => {
        terminal.options.theme = compactTheme(
            searching
                ? {
                      ...theme,
                      selectionBackground: theme.searchSelectedBackground ?? theme.selectionBackground,
                      selectionForeground: theme.searchSelectedForeground ?? theme.selectionForeground
                  }
                : theme
        );
    };
    return {
        terminal: engineTerminal,
        cellSize: (): CellSize | undefined => {
            // xterm.js exposes cell metrics nowhere public; `@xterm/addon-fit` reads exactly
            // this private path, so it is the supported-in-practice one.
            const core = (terminal as unknown as { _core?: { _renderService?: { dimensions?: XtermRenderDimensions } } })
                ._core;
            const cell = core?._renderService?.dimensions?.css?.cell;
            if (cell === undefined) return undefined;
            const width = cell.width ?? 0;
            const height = cell.height ?? 0;
            if (width <= 0 || height <= 0) return undefined;
            return { width, height };
        },
        setTheme: (next): void => {
            theme = next;
            applyTheme();
        },
        setSearchHighlight: (query): void => {
            if (searching === (query !== null)) return;
            searching = query !== null;
            applyTheme();
        },
        remeasure: (): void => {
            // xterm re-measures its cell when the font option CHANGES — and its setter compares
            // before firing (`rawOptions[key] !== value`), so re-assigning the same stack is a
            // no-op. A round trip through a different-but-equivalent value is what makes it
            // measure again after a late-arriving face.
            const family = terminal.options.fontFamily ?? options.fontFamily;
            terminal.options.fontFamily = `${family}, monospace`;
            terminal.options.fontFamily = family;
        },
        setFontSize: (size: number): void => {
            // xterm.js re-measures its cell and re-renders on its own option setter; this engine
            // has no row-height option, so the adjustment is not its business.
            terminal.options.fontSize = size;
        },
        repaint: (): void => {
            terminal.refresh(0, Math.max(0, terminal.rows - 1));
        },
        revealMatch: (match): void => {
            // xterm.js is the mirror image of ghostty-web here: `scrollToLine(n)` takes the
            // ABSOLUTE buffer line to place at the TOP of the viewport, and `select(col, row,
            // len)`'s row is an absolute buffer row too.
            //
            // The fallback engine has no search highlight layer (#306 wired ghostty-web's), so
            // the selection is still how it shows the match: one at a time, but on the right row.
            const total = terminal.buffer.active.length;
            const absolute = total - match.linesFromBottom;
            if (absolute < 0) return;
            const top = clamp(absolute - Math.floor(terminal.rows / 2), 0, Math.max(0, total - terminal.rows));
            terminal.scrollToLine(top);
            terminal.select(match.col, absolute, match.length);
        },
        // C3, and the mirror image again: xterm.js counts its viewport from the TOP of the
        // buffer (`buffer.viewportY` is the first visible line; `baseY` is that line when the
        // view is at the bottom), so "lines above the live bottom" is the difference. The SIGN of
        // `scrollLines` is the same in both engines, which is why the adapter can pass it through.
        scroll: (delta): void => {
            terminal.scrollLines(delta);
        },
        scrollToBottom: (): void => {
            terminal.scrollToBottom();
        },
        scrollOffset: (): number => {
            const buffer = terminal.buffer.active;
            return Math.max(0, buffer.baseY - buffer.viewportY);
        },
        onScroll: (listener): EngineDisposable =>
            terminal.onScroll((viewportY: number) => {
                listener(Math.max(0, terminal.buffer.active.baseY - viewportY));
            }),
        alternateScreen: (): boolean => terminal.buffer.active.type === 'alternate'
        // No `selectWordAt`: xterm.js selects a word on a `mousedown` with `detail === 2`, not on
        // a `dblclick`, and its own `SelectionService` is private. The fallback engine therefore
        // has no long-press selection, which `TerminalRenderer.selectWordAt` documents as the
        // reason the method is optional.
    };
};

export function engineLoader(engine: TerminalEngine): EngineLoader {
    return engine === 'xterm' ? loadXtermEngine : loadGhosttyEngine;
}

/**
 * The factory the app uses: engine from `options.engine`, else `VITE_TERMINAL_ENGINE`, else
 * ghostty-web.
 */
export const createTerminalRenderer: TerminalRendererFactory = (options) => {
    const engine = options?.engine ?? configuredTerminalEngine();
    return createRendererFromLoader(engine, engineLoader(engine), options);
};
