export declare class CanvasRenderer {
    private canvas;
    private ctx;
    private fontSize;
    private fontFamily;
    private cellHeightAdjust;
    private cursorStyle;
    private cursorBlink;
    private theme;
    /** See `RendererOptions.allowTransparency`. */
    private allowTransparency;
    /** `theme.background` as components, kept in step with it. See `isDefaultCellBackground`. */
    private defaultBackgroundRGB;
    /**
     * The default colours the WASM TERMINAL was CONSTRUCTED with (vendor 0.4.0-kelpi.7 — Nex §N18).
     *
     * Not the theme's: `ghostty_terminal_new_with_config` takes `bg_color`/`fg_color` once and
     * there is no export that moves them, so every cell the VT has not explicitly coloured reports
     * those components for the life of the terminal — *including* after `setTheme`. Painting them
     * literally is what leaves a live theme change stranded on the old palette; see
     * `liveThemeColor`. `null` for an embedder that configured neither, which is upstream's own
     * case and is left exactly as it was.
     */
    private terminalDefaultBackgroundRGB;
    /** The construction `fg_color`, the foreground half of the pair above. */
    private terminalDefaultForegroundRGB;
    private devicePixelRatio;
    /**
     * The ratio the canvas's backing store was last allocated at (vendor 0.4.0-kelpi.27). It
     * trails `devicePixelRatio` between `setDevicePixelRatio` and the `resize` that follows, which
     * is when a frozen frame (`-kelpi.6`) has to be scaled by the old ratio rather than the new.
     */
    private backingRatio;
    private metrics;
    private palette;
    private cursorVisible;
    private cursorBlinkInterval?;
    /** See `RendererOptions.focused`. */
    private focused;
    /**
     * The cursor as the last frame left it on the canvas (vendor 0.4.0-kelpi.24).
     *
     * `render()` compares this frame's cursor against it and, on any difference, repaints the
     * old and new cursor rows and draws the cursor; with no difference it touches neither. That
     * one comparison covers every way the cursor's pixels change without its row going dirty: a
     * move, a blink toggle, a focus flip (filled ↔ hollow), a style change, and DECTCEM hiding
     * it (`CSI ?25l` dirties no row, so before this the old cursor stayed painted).
     */
    private paintedCursor;
    /** The last frame's cursor could show at all (DECTCEM visible, not scrolled back). */
    private cursorShowable;
    /**
     * Paint is SUSPENDED — the canvas is a frozen frame, not a live surface (vendor
     * 0.4.0-kelpi.6). See `setPaintSuspended`.
     */
    private paintSuspended;
    /**
     * The previous frame drew the scrollbar (vendor 0.4.0-kelpi.8).
     *
     * `renderScrollbar` clears a strip at the canvas's right edge to the default background on
     * every frame it runs — its backdrop against ghosting — and that strip overlaps the last
     * one-to-two COLUMNS of text. While the scrollbar is visible that is the intended paint
     * order (backdrop, then thumb, over the cells). The defect was the frame the scrollbar
     * stopped: `render()` skips `renderScrollbar` entirely at `scrollbarOpacity <= 0`, no row is
     * dirty (the fade runs after the wheel has settled), so NOTHING repaints the strip — the
     * rightmost cells stay erased until the application happens to rewrite those rows. Every
     * scroll gesture left the terminal's right edge visually cut off.
     *
     * Tracking the transition lets `render()` force one full-frame walk on the first frame
     * without a scrollbar, which repaints the strip's cells and costs one forced render per
     * fade-out.
     */
    private scrollbarWasPainted;
    private lastViewportY;
    private currentBuffer;
    private selectionManager?;
    private searchHighlighter;
    /**
     * Told whenever something that changes the next frame happened (vendor 0.4.0-kelpi.25). The
     * terminal's render loop runs on demand rather than every frame, and every public setter here
     * — the embedder calls several directly — plus the blink timer wakes it through this.
     */
    private invalidateListener;
    private searchHighlightListener;
    private currentSelectionCoords;
    private hoveredHyperlinkId;
    private previousHoveredHyperlinkId;
    private linkUnderline;
    private linkUnderlineRows;
    private hoveredLinkRange;
    private previousHoveredLinkRange;
    constructor(canvas: HTMLCanvasElement, options?: RendererOptions);
    private measureFont;
    private static wholePixels;
    /**
     * Called whenever the next frame would differ (vendor 0.4.0-kelpi.25): every public setter
     * and the blink timer call it, so the terminal's on-demand render loop wakes.
     */
    setInvalidateListener(listener: (() => void) | null): void;
    private invalidate;
    /**
     * Remeasure font metrics (call after font loads or changes)
     */
    remeasureFont(): void;
    private rgbToCSS;
    /**
     * `#RGB` / `#RRGGBB` / `rgb(r, g, b)` → components, or null for anything else.
     *
     * Only `allowTransparency` needs this, and only to answer one question: is this cell's
     * background the DEFAULT one? See `isDefaultCellBackground`.
     */
    private static parseRGB;
    /** `0xRRGGBB` → components, the form `ghostty_terminal_new_with_config` takes (kelpi.7). */
    private static rgbFromInt;
    /**
     * Lay down the DEFAULT background over a rectangle — the one paint `allowTransparency` owns.
     *
     * Every site that used to write `fillStyle = this.theme.background; fillRect(…)` goes through
     * here instead, so the opaque and the see-through cases cannot drift apart. With the option
     * off this is literally those two statements. With it on the rectangle is CLEARED, which on
     * an `alpha: true` canvas (this one always has been) leaves the element behind it — the
     * embedder's translucent pane fill — to show through.
     *
     * Clearing rather than filling with an `rgba()` is deliberate: these rectangles are repainted
     * per frame and per line, and a translucent fill would COMPOUND, so a cell would darken
     * towards opaque the longer it sat on screen. A clear is idempotent.
     */
    private paintDefaultBackground;
    /**
     * Suspend or resume PAINTING (vendor 0.4.0-kelpi.6 — Nex §N24).
     *
     * While suspended `render()` returns without touching the canvas and `resize()` carries the
     * pixels across instead of clearing to the background, so the canvas holds the LAST GOOD
     * FRAME for as long as the embedder asks it to.
     *
     * Why an engine needs this at all: a widening `ghostty_terminal_resize` under heap churn can
     * leave cells in the terminal's own storage that were never written by the VT — they read back
     * as runs of monotonically increasing codepoints at a constant stride, i.e. non-text memory
     * seen as text — and every frame from then until something rewrites the screen paints them.
     * The state is inside libghostty-vt (the wasm is a prebuilt binary here), so it cannot be
     * fixed at the source; what CAN be guaranteed is that no frame is ever produced from it. Nex's
     * embedder resizes, suspends, and resumes when the authoritative server-side replay has been
     * written back in — see `TerminalRenderer.resize` in the app.
     *
     * Upstream behaviour is untouched for any embedder that never calls this: the flag starts
     * `false` and nothing else sets it.
     */
    setPaintSuspended(suspended: boolean): void;
    /** Is paint currently suspended? (`setPaintSuspended`) */
    isPaintSuspended(): boolean;
    /**
     * Resize canvas to fit terminal dimensions
     */
    resize(cols: number, rows: number): void;
    /**
     * Render the terminal buffer to canvas
     */
    render(buffer: IRenderable, forceAll?: boolean, viewportY?: number, scrollbackProvider?: IScrollbackProvider, scrollbarOpacity?: number): void;
    /**
     * Render a single line using two-pass approach:
     * 1. First pass: Draw all cell backgrounds
     * 2. Second pass: Draw all cell text and decorations
     *
     * This two-pass approach is necessary for proper rendering of complex scripts
     * like Devanagari where diacritics (like vowel sign ि) can extend LEFT of the
     * base character into the previous cell's visual area. If we draw backgrounds
     * and text in a single pass (cell by cell), the background of cell N would
     * cover any left-extending portions of graphemes from cell N-1.
     */
    private renderLine;
    /**
     * Does this cell carry the DEFAULT background — the one the theme paints per line?
     *
     * Upstream's rule is `(0, 0, 0)`, on the assumption that a cell with no explicit SGR
     * background comes back as zeroes. That holds only when the WASM terminal was configured
     * without a `bgColor`: hand it one (Nex does — the ghostty `background` key), and every
     * untouched cell reports that colour instead, so the two-pass renderer fills each of them
     * opaquely and the theme fill underneath is never seen. Invisible while both are the same
     * opaque colour; fatal the moment the fill is meant to be see-through.
     *
     * So under `allowTransparency` a cell whose background IS the theme background counts as
     * default too, and is left alone for `paintDefaultBackground`'s clear to show through.
     *
     * The honest edge: an application that sets a cell's background EXPLICITLY to the exact
     * theme background (`SGR 48;2;…`) becomes translucent there rather than opaque. Nothing on
     * screen can tell the two apart except the desktop behind the window, and the alternative —
     * every cell opaque — is the defect this exists to remove.
     *
     * vendor 0.4.0-kelpi.7 adds the third clause, and it is the one that survives a THEME CHANGE:
     * the components above are the theme's, which `setTheme` moves, while the cell's are the
     * TERMINAL's, which nothing moves — so after a live `theme =` the two no longer meet and
     * every untouched cell was being painted in the old background again (opaquely, over the
     * cleared line, which is §N18). `isTerminalDefaultBackground` asks the question the cell can
     * actually answer, at every opacity.
     */
    private isDefaultCellBackground;
    /**
     * Is this the background the WASM terminal was CONSTRUCTED with (vendor 0.4.0-kelpi.7)?
     *
     * `false` for every embedder that never called `setTerminalDefaultColors` — which is what
     * keeps upstream's behaviour exactly upstream's.
     */
    private isTerminalDefaultBackground;
    /** The foreground half of `isTerminalDefaultBackground` (vendor 0.4.0-kelpi.7). */
    private isTerminalDefaultForeground;
    /**
     * The LIVE theme's colour for a cell colour that is one of the terminal's construction
     * defaults, or `null` when the cell carries a colour of its own (vendor 0.4.0-kelpi.7).
     *
     * This is the paint-time palette lookup the two default slots need. A cell's `fg_r/g/b` and
     * `bg_r/g/b` are resolved RGB, frozen at whatever the terminal was configured with, so a
     * renderer that paints them literally can never follow a theme change; asking "is this one of
     * the two defaults, and if so what is the theme's answer NOW" makes the default slots live
     * without inventing state.
     *
     * Deliberately limited to those two slots. The 16 palette entries are frozen in the same way,
     * but a cell that reports an ANSI colour is indistinguishable from a true-colour cell that
     * happens to match it, and remapping those would move colours an application asked for by
     * value. Before a theme change the mapping is the identity in pixels (the terminal's defaults
     * ARE the theme's), so the whole of its effect lives in the window §N18 is about.
     */
    private liveThemeColor;
    /**
     * Render a cell's background only (Pass 1 of two-pass rendering)
     * Selection highlighting is integrated here to avoid z-order issues with
     * complex glyphs (like Devanagari) that extend outside their cell bounds.
     */
    private renderCellBackground;
    /**
     * Render a cell's text and decorations (Pass 2 of two-pass rendering)
     * Selection foreground color is applied here to match the selection background.
     */
    private renderCellText;
    /**
     * Where an underline sits below a cell's top edge (vendor 0.4.0-kelpi.26).
     *
     * Two pixels under the baseline, as upstream draws it. A shrunken row can be too short for
     * that: the line would land on the boundary with the next row, whose background then paints
     * over half of it. There it is pulled up to the row's last pixel line. One rule for all four
     * underlines (SGR 4, an OSC 8 link under the pointer, the embedder's link underline and the
     * hovered link range), so a link in a shrunken row is drawn as firmly as underlined text.
     */
    private underlineOffset;
    /**
     * Render cursor
     */
    private renderCursor;
    /**
     * The unfocused cursor: a hollow block outlining the cell (vendor 0.4.0-kelpi.4).
     *
     * ghostty draws this as a sprite — `font/sprite/draw/special.zig:300-323`
     * (`cursor_hollow_rect`): fill the whole cell, then punch out everything inset by
     * `metrics.cursor_thickness`. So it is a border of exactly that thickness around the full
     * cell, in the cursor colour, over a cell whose glyph keeps its normal foreground (the
     * cursor-text inversion is applied to the FILLED block only — `renderer/generic.zig:2519`,
     * `if (style == .block)`).
     *
     * `cursor_thickness` is not derived from the font: it defaults to 1 and is only moved by the
     * `adjust-cursor-thickness` config (`font/Metrics.zig:32-34`). ghostty's metrics are in
     * DEVICE pixels (its surface is sized in them), so the outline is one device pixel — which is
     * why this paints under an identity transform instead of the DPR-scaled one the rest of the
     * renderer uses. Painting 1/dpr in scaled space would land the rectangle between device
     * pixels on a fractional cell origin and anti-alias the outline into a grey smear; snapping
     * to the device grid keeps every edge a single fully-lit row of pixels, which is both what
     * ghostty draws and what a pixel readback can verify.
     */
    private renderHollowCursor;
    private startCursorBlink;
    private stopCursorBlink;
    /**
     * Update theme colors
     */
    setTheme(theme: ITheme): void;
    /**
     * Declare the default colours the WASM terminal was CONSTRUCTED with (vendor 0.4.0-kelpi.7).
     *
     * Both arguments are the `0xRRGGBB` integers handed to `ghostty_terminal_new_with_config` as
     * `bg_color` / `fg_color` — not the theme's, and not a copy of them: the point is precisely
     * that the two can DIFFER, because `setTheme` moves the theme and nothing can move the
     * terminal's. Pass `null` (or never call this) for a terminal that was configured without the
     * colour, which leaves upstream's `(0, 0, 0)` rule as the only default test — exactly the
     * behaviour every other embedder gets.
     *
     * Called once, from `Terminal.open()`, beside the `createTerminal` that consumed the same
     * numbers. See `liveThemeColor` for what the renderer does with them.
     */
    setTerminalDefaultColors(background: number | null, foreground: number | null): void;
    /**
     * Update font size
     */
    setFontSize(size: number): void;
    /**
     * Update font family
     */
    setFontFamily(family: string): void;
    /**
     * Update the extra cell height in CSS pixels (vendor 0.4.0-kelpi.26)
     */
    setCellHeightAdjust(pixels: number): void;
    /**
     * Follow a change of the display's scale (vendor 0.4.0-kelpi.27).
     *
     * Upstream read the ratio once, in the constructor, and sized every canvas and scaled every
     * context from it after that. A window that moved to a display of another scale (dragged, or
     * left behind when an external monitor was unplugged) kept a backing store at the old one: a
     * 1x canvas stretched over a 2x panel blurs every glyph until the terminal is rebuilt.
     *
     * Returns whether the ratio changed. The caller resizes and repaints
     * (`Terminal.setDevicePixelRatio`); one that does neither still gets a correct frame, because
     * `render()` compares the canvas with this ratio and resizes when they disagree.
     */
    setDevicePixelRatio(ratio: number): boolean;
    /** The ratio the canvas is sized at (`setDevicePixelRatio`). */
    getDevicePixelRatio(): number;
    /**
     * Update cursor style
     */
    setCursorStyle(style: 'block' | 'underline' | 'bar'): void;
    /**
     * Enable/disable cursor blinking
     */
    setCursorBlink(enabled: boolean): void;
    /**
     * Does the surface holding this terminal have keyboard focus? (vendor 0.4.0-kelpi.4)
     *
     * The port of `ghostty_surface_set_focus`. Focus changes two things and only these two:
     *
     *   - the cursor's TREATMENT — filled, in the terminal's requested style, when focused; a
     *     steady hollow block when not (`renderCursor` / `renderHollowCursor`);
     *   - the blink TIMER — ghostty stops it on focus loss and, on focus gain, shows the cursor
     *     immediately and restarts it (`src/renderer/Thread.zig:379-424`), so a pane that has
     *     just been clicked never opens on the dark half of someone else's blink phase.
     *
     * Nothing about input routing lives here: `focus()` / `blur()` still own the DOM caret. An
     * embedder that never calls this keeps upstream's always-focused behaviour.
     */
    setFocused(focused: boolean): void;
    /** Focus state, for embedders that need to read back what they set. */
    isFocused(): boolean;
    /**
     * Get current font metrics
     */
    /**
     * Render scrollbar (Phase 2)
     * Shows scroll position and allows click/drag interaction
     * @param opacity Opacity level (0-1) for fade in/out effect
     */
    private renderScrollbar;
    getMetrics(): FontMetrics;
    /**
     * Get canvas element (needed by SelectionManager)
     */
    getCanvas(): HTMLCanvasElement;
    /**
     * Set selection manager (for rendering selection)
     */
    setSelectionManager(manager: SelectionManager): void;
    /** Highlight every visible occurrence of a needle, or nothing (`null`). Drops the current one. */
    setSearchHighlight(query: ISearchHighlight | null): void;
    /**
     * Pin the selected match against this buffer as it is now (`Terminal.setSearchCurrent`), or
     * drop it (`null`). Returns whether a match is pinned: false when there is no highlight to pin
     * it to, or the needle is not where the match says it is.
     */
    setSearchCurrent(match: ISearchCurrentMatch | null, buffer: IRenderable, scrollbackProvider: IScrollbackProvider | undefined): boolean;
    /** Told the spans of every frame whose highlights differ from the frame before. */
    setSearchHighlightListener(listener: ((spans: readonly ISearchHighlightSpan[]) => void) | null): void;
    /** What the highlight layer would paint over this viewport right now, without painting. */
    getSearchHighlights(buffer: IRenderable, scrollbackProvider: IScrollbackProvider | undefined, viewportY: number): ISearchHighlightSpan[];
    /**
     * The rows the highlight layer reads, in the absolute numbering the selection manager uses:
     * scrollback offsets first, then the screen. The screen is read ONCE, lazily, and each row's
     * cells are turned into text before anything else can reuse the engine's cell pool.
     */
    private searchRowSource;
    /**
     * Check if a cell at (x, y) is within the current selection.
     * Uses cached selection coordinates for performance.
     */
    private isInSelection;
    /**
     * Set the currently hovered hyperlink ID for rendering underlines
     */
    setHoveredHyperlinkId(hyperlinkId: number): void;
    /**
     * vendor 0.4.0-kelpi.18: underline these viewport cells as a link (`Terminal.setLinkUnderline`),
     * or none. The rows of the old and the new underline are repainted on the next frame.
     */
    setLinkUnderline(segments: readonly ILinkUnderlineSegment[] | null): void;
    /** vendor 0.4.0-kelpi.18: is this viewport cell under the embedder's link underline? */
    private isLinkUnderlined;
    /**
     * Set the currently hovered link range for rendering underlines (for regex-detected URLs)
     * Pass null to clear the hover state
     */
    setHoveredLinkRange(range: {
        startX: number;
        startY: number;
        endX: number;
        endY: number;
    } | null): void;
    /**
     * Get character cell width (for coordinate conversion)
     */
    get charWidth(): number;
    /**
     * Get character cell height (for coordinate conversion)
     */
    get charHeight(): number;
    /**
     * Clear entire canvas
     */
    clear(): void;
    /**
     * Cleanup resources
     */
    dispose(): void;
}

/**
 * Cell style flags (bitfield)
 */
export declare enum CellFlags {
    BOLD = 1,
    ITALIC = 2,
    UNDERLINE = 4,
    STRIKETHROUGH = 8,
    INVERSE = 16,
    INVISIBLE = 32,
    BLINK = 64,
    FAINT = 128
}

/**
 * Cursor position and visibility
 */
export declare interface Cursor {
    x: number;
    y: number;
    visible: boolean;
}

/**
 * Dirty state from RenderState
 */
declare enum DirtyState {
    NONE = 0,
    PARTIAL = 1,
    FULL = 2
}

export declare class EventEmitter<T> {
    private listeners;
    fire(arg: T): void;
    event: IEvent<T>;
    dispose(): void;
}

export declare class FitAddon implements ITerminalAddon {
    private _terminal?;
    private _resizeObserver?;
    private _resizeDebounceTimer?;
    private _lastCols?;
    private _lastRows?;
    private _isResizing;
    /**
     * Activate the addon (called by Terminal.loadAddon)
     */
    activate(terminal: ITerminalCore): void;
    /**
     * Dispose the addon and clean up resources
     */
    dispose(): void;
    /**
     * Fit the terminal to its container
     *
     * Calculates optimal dimensions and resizes the terminal.
     * Does nothing if dimensions cannot be calculated or haven't changed.
     */
    fit(): void;
    /**
     * Propose dimensions to fit the terminal to its container
     *
     * Calculates cols and rows based on:
     * - Terminal container element dimensions (clientWidth/Height)
     * - Terminal element padding
     * - Font metrics (character cell size)
     * - Scrollbar width reservation
     *
     * @returns Proposed dimensions or undefined if cannot calculate
     */
    proposeDimensions(): ITerminalDimensions | undefined;
    /**
     * Observe the terminal's container for resize events
     *
     * Sets up a ResizeObserver to automatically call fit() when the
     * container size changes. Resize events are debounced to avoid
     * excessive calls during window drag operations.
     *
     * Call dispose() to stop observing.
     */
    observeResize(): void;
}

export declare interface FontMetrics {
    width: number;
    height: number;
    baseline: number;
}

/* Excluded from this release type: getGhostty */

/**
 * Main Ghostty WASM wrapper class
 */
export declare class Ghostty {
    private readonly wasmModule?;
    private exports;
    private memory;
    constructor(wasmInstance: WebAssembly.Instance, wasmModule?: WebAssembly.Module | undefined);
    createKeyEncoder(): KeyEncoder;
    /**
     * Every terminal on its own WASM instance (`0.4.0-kelpi.10`).
     *
     * The shared instance `init()` builds is kept for what is genuinely shared — key encoding —
     * and each terminal's VT storage lives in a heap no sibling can reach. Two terminals in one
     * heap were the precondition for every heap-churn defect this fork has measured: N24's garbage
     * cells after a sibling's free, and the `RuntimeError: memory access out of bounds` trap a
     * long session's replay hit on remount once enough siblings had been created and freed around
     * it — with every retry landing on the same corrupted heap, so the pane never came back until
     * the page was reloaded. Isolation removes the sharing rather than the symptom: measured on
     * the panes that reproduced it, 20 workspace swaps trapped on 5 with one heap and on 0 with
     * one heap per terminal.
     *
     * Instantiation is synchronous and cheap (the module is already compiled; a fresh instance is
     * ~1.2 MiB of initial memory). Without a compiled module — a `new Ghostty(instance)` caller —
     * the terminal is created on this instance, exactly as before.
     */
    createTerminal(cols?: number, rows?: number, config?: GhosttyTerminalConfig): GhosttyTerminal;
    /** The pre-`kelpi.10` body: a terminal whose storage is THIS instance's heap. */
    private createTerminalOnThisInstance;
    static load(wasmPath?: string): Promise<Ghostty>;
    private static loadFromPath;
    /** Instantiate the already compiled code with an independent allocator and memory. */
    private static fromModule;
}

/**
 * Cell structure matching ghostty_cell_t in C (16 bytes)
 */
export declare interface GhosttyCell {
    codepoint: number;
    fg_r: number;
    fg_g: number;
    fg_b: number;
    bg_r: number;
    bg_g: number;
    bg_b: number;
    flags: number;
    width: number;
    hyperlink_id: number;
    grapheme_len: number;
}

/**
 * GhosttyTerminal - High-performance terminal emulator
 *
 * Uses Ghostty's native RenderState for optimal performance:
 * - ONE call to update all state (renderStateUpdate)
 * - ONE call to get all cells (getViewport)
 * - No per-row WASM boundary crossings!
 */
export declare class GhosttyTerminal {
    private readonly recreate?;
    private exports;
    private memory;
    private handle;
    private _cols;
    private _rows;
    /** Size of GhosttyCell in WASM (16 bytes) */
    private static readonly CELL_SIZE;
    /** Reusable buffer for viewport operations */
    private viewportBufferPtr;
    private viewportBufferSize;
    /** Cell pool for zero-allocation rendering */
    private cellPool;
    constructor(exports: GhosttyWasmExports, memory: WebAssembly.Memory, cols?: number, rows?: number, config?: GhosttyTerminalConfig, recreate?: ((cols: number, rows: number) => GhosttyTerminal) | undefined);
    get cols(): number;
    get rows(): number;
    write(data: string | Uint8Array): void;
    resize(cols: number, rows: number): void;
    /**
     * Replace VT storage for an authoritative replay while preserving this object's identity.
     * RIS clears the viewport, but after column changes the allocator can recycle old history
     * pages with stale cells. A fresh instance of the cached module gives every page clean
     * storage. SelectionManager and other readers keep their reference to this wrapper.
     *
     * Callers that construct Ghostty directly from an Instance must also supply its Module to
     * enable this operation. Return false, without changing state, when that code is unavailable.
     */
    resetForReplay(): boolean;
    free(): void;
    /**
     * Update render state from terminal.
     *
     * This syncs the RenderState with the current Terminal state.
     * The dirty state (full/partial/none) is stored in the WASM RenderState
     * and can be queried via isRowDirty(). When dirty==full, isRowDirty()
     * returns true for ALL rows.
     *
     * The WASM layer automatically detects screen switches (normal <-> alternate)
     * and returns FULL dirty state when switching screens (e.g., vim exit).
     *
     * Safe to call multiple times - dirty state persists until markClean().
     */
    update(): DirtyState;
    /**
     * Get cursor state from render state.
     * Ensures render state is fresh by calling update().
     */
    getCursor(): RenderStateCursor;
    /**
     * Get default colors from render state
     */
    getColors(): RenderStateColors;
    /**
     * Check if a specific row is dirty
     */
    isRowDirty(y: number): boolean;
    /**
     * Mark render state as clean (call after rendering)
     */
    markClean(): void;
    /**
     * Get ALL viewport cells in ONE WASM call - the key performance optimization!
     * Returns a reusable cell array (zero allocation after warmup).
     */
    getViewport(): GhosttyCell[];
    /**
     * Get line - for compatibility, extracts from viewport.
     * Ensures render state is fresh by calling update().
     * Returns a COPY of the cells to avoid pool reference issues.
     */
    getLine(y: number): GhosttyCell[] | null;
    /** For compatibility with old API */
    isDirty(): boolean;
    /**
     * Check if a full redraw is needed (screen change, resize, etc.)
     * Note: This calls update() to ensure fresh state. Safe to call multiple times.
     */
    needsFullRedraw(): boolean;
    /** Mark render state as clean after rendering */
    clearDirty(): void;
    isAlternateScreen(): boolean;
    hasBracketedPaste(): boolean;
    hasFocusEvents(): boolean;
    hasMouseTracking(): boolean;
    /** Get dimensions - for compatibility */
    getDimensions(): {
        cols: number;
        rows: number;
    };
    /** Track selection endpoints natively while a write can move or remove buffer rows. */
    trackSelection(startCol: number, startRow: number, endCol: number, endRow: number): boolean;
    /** Consume the native pins after a write; null when selected rows no longer exist. */
    readTrackedSelection(): {
        startCol: number;
        startRow: number;
        endCol: number;
        endRow: number;
    } | null;
    /** Get number of scrollback lines (history, not including active screen) */
    getScrollbackLength(): number;
    /**
     * Get a line from the scrollback buffer.
     * Ensures render state is fresh by calling update().
     * @param offset 0 = oldest line, (length-1) = most recent scrollback line
     */
    getScrollbackLine(offset: number): GhosttyCell[] | null;
    /** Check if a row in the active screen is wrapped (soft-wrapped to next line) */
    isRowWrapped(row: number): boolean;
    /**
     * vendor 0.4.0-kelpi.17 (#323): whether a row ANYWHERE in the buffer is the soft-wrap continuation
     * of the row above it, addressed by absolute row (0 = oldest history row, the numbering
     * `SelectionManager` and `trackSelection` use). `isRowWrapped` only reaches the active screen, so
     * this is the one a reader that walks history (copying a selection) needs.
     */
    isScreenRowWrapped(absoluteRow: number): boolean;
    /** Hyperlink URI not yet exposed in simplified API */
    getHyperlinkUri(_id: number): string | null;
    /**
     * Check if there are pending responses from the terminal.
     * Responses are generated by escape sequences like DSR (Device Status Report).
     */
    hasResponse(): boolean;
    /**
     * Read pending responses from the terminal.
     * Returns the response string, or null if no responses pending.
     *
     * Responses are generated by escape sequences that require replies:
     * - DSR 6 (cursor position): Returns \x1b[row;colR
     * - DSR 5 (operating status): Returns \x1b[0n
     */
    readResponse(): string | null;
    /**
     * Query arbitrary terminal mode by number
     * @param mode Mode number (e.g., 25 for cursor visibility, 2004 for bracketed paste)
     * @param isAnsi True for ANSI modes, false for DEC modes (default: false)
     */
    getMode(mode: number, isAnsi?: boolean): boolean;
    private initCellPool;
    private parseCellsIntoPool;
    /** Small buffer for grapheme lookups (reused to avoid allocation) */
    private graphemeBuffer;
    private graphemeBufferPtr;
    /**
     * Get all codepoints for a grapheme cluster at the given position.
     * For most cells this returns a single codepoint, but for complex scripts
     * (Hindi, emoji with ZWJ, etc.) it returns multiple codepoints.
     * @returns Array of codepoints, or null on error
     */
    getGrapheme(row: number, col: number): number[] | null;
    /**
     * Get a string representation of the grapheme at the given position.
     * This properly handles complex scripts like Hindi, emoji with ZWJ, etc.
     */
    getGraphemeString(row: number, col: number): string;
    /**
     * Get all codepoints for a grapheme cluster in the scrollback buffer.
     * @param offset Scrollback line offset (0 = oldest)
     * @param col Column index
     * @returns Array of codepoints, or null on error
     */
    getScrollbackGrapheme(offset: number, col: number): number[] | null;
    /**
     * Get a string representation of a grapheme in the scrollback buffer.
     */
    getScrollbackGraphemeString(offset: number, col: number): string;
    private invalidateBuffers;
}

/**
 * Terminal configuration (passed to ghostty_terminal_new_with_config)
 * All color values use 0xRRGGBB format. A value of 0 means "use default".
 */
declare interface GhosttyTerminalConfig {
    scrollbackLimit?: number;
    fgColor?: number;
    bgColor?: number;
    cursorColor?: number;
    palette?: number[];
}

/**
 * Interface for libghostty-vt WASM exports
 */
declare interface GhosttyWasmExports extends WebAssembly.Exports {
    memory: WebAssembly.Memory;
    ghostty_wasm_alloc_opaque(): number;
    ghostty_wasm_free_opaque(ptr: number): void;
    ghostty_wasm_alloc_u8_array(len: number): number;
    ghostty_wasm_free_u8_array(ptr: number, len: number): void;
    ghostty_wasm_alloc_u16_array(len: number): number;
    ghostty_wasm_free_u16_array(ptr: number, len: number): void;
    ghostty_wasm_alloc_u8(): number;
    ghostty_wasm_free_u8(ptr: number): void;
    ghostty_wasm_alloc_usize(): number;
    ghostty_wasm_free_usize(ptr: number): void;
    ghostty_sgr_new(allocator: number, parserPtrPtr: number): number;
    ghostty_sgr_free(parser: number): void;
    ghostty_sgr_reset(parser: number): void;
    ghostty_sgr_set_params(parser: number, paramsPtr: number, subsPtr: number, paramsLen: number): number;
    ghostty_sgr_next(parser: number, attrPtr: number): boolean;
    ghostty_sgr_attribute_tag(attrPtr: number): number;
    ghostty_sgr_attribute_value(attrPtr: number, tagPtr: number): number;
    ghostty_wasm_alloc_sgr_attribute(): number;
    ghostty_wasm_free_sgr_attribute(ptr: number): void;
    ghostty_key_encoder_new(allocator: number, encoderPtrPtr: number): number;
    ghostty_key_encoder_free(encoder: number): void;
    ghostty_key_encoder_setopt(encoder: number, option: number, valuePtr: number): number;
    ghostty_key_encoder_encode(encoder: number, eventPtr: number, bufPtr: number, bufLen: number, writtenPtr: number): number;
    ghostty_key_event_new(allocator: number, eventPtrPtr: number): number;
    ghostty_key_event_free(event: number): void;
    ghostty_key_event_set_action(event: number, action: number): void;
    ghostty_key_event_set_key(event: number, key: number): void;
    ghostty_key_event_set_mods(event: number, mods: number): void;
    ghostty_key_event_set_utf8(event: number, ptr: number, len: number): void;
    ghostty_terminal_new(cols: number, rows: number): TerminalHandle;
    ghostty_terminal_new_with_config(cols: number, rows: number, configPtr: number): TerminalHandle;
    ghostty_terminal_free(terminal: TerminalHandle): void;
    ghostty_terminal_resize(terminal: TerminalHandle, cols: number, rows: number): void;
    ghostty_terminal_write(terminal: TerminalHandle, dataPtr: number, dataLen: number): void;
    ghostty_render_state_update(terminal: TerminalHandle): number;
    ghostty_render_state_get_cols(terminal: TerminalHandle): number;
    ghostty_render_state_get_rows(terminal: TerminalHandle): number;
    ghostty_render_state_get_cursor_x(terminal: TerminalHandle): number;
    ghostty_render_state_get_cursor_y(terminal: TerminalHandle): number;
    ghostty_render_state_get_cursor_visible(terminal: TerminalHandle): boolean;
    ghostty_render_state_get_bg_color(terminal: TerminalHandle): number;
    ghostty_render_state_get_fg_color(terminal: TerminalHandle): number;
    ghostty_render_state_is_row_dirty(terminal: TerminalHandle, row: number): boolean;
    ghostty_render_state_mark_clean(terminal: TerminalHandle): void;
    ghostty_render_state_get_viewport(terminal: TerminalHandle, bufPtr: number, bufLen: number): number;
    ghostty_render_state_get_grapheme(terminal: TerminalHandle, row: number, col: number, bufPtr: number, bufLen: number): number;
    ghostty_terminal_is_alternate_screen(terminal: TerminalHandle): boolean;
    ghostty_terminal_has_mouse_tracking(terminal: TerminalHandle): number;
    ghostty_terminal_get_mode(terminal: TerminalHandle, mode: number, isAnsi: boolean): number;
    ghostty_terminal_track_selection(terminal: TerminalHandle, startCol: number, startRow: number, endCol: number, endRow: number): boolean;
    ghostty_terminal_read_selection(terminal: TerminalHandle, outPtr: number): boolean;
    ghostty_terminal_get_scrollback_length(terminal: TerminalHandle): number;
    ghostty_terminal_get_scrollback_line(terminal: TerminalHandle, offset: number, bufPtr: number, bufLen: number): number;
    ghostty_terminal_get_scrollback_grapheme(terminal: TerminalHandle, offset: number, col: number, bufPtr: number, bufLen: number): number;
    ghostty_terminal_is_row_wrapped(terminal: TerminalHandle, row: number): number;
    /** vendor 0.4.0-kelpi.17 (#323): `is_row_wrapped` by absolute screen row, history included. */
    ghostty_terminal_is_screen_row_wrapped(terminal: TerminalHandle, row: number): number;
    ghostty_terminal_has_response(terminal: TerminalHandle): boolean;
    ghostty_terminal_read_response(terminal: TerminalHandle, bufPtr: number, bufLen: number): number;
}

/**
 * A terminal buffer (normal or alternate screen)
 */
declare interface IBuffer {
    /** Buffer type: 'normal' or 'alternate' */
    readonly type: 'normal' | 'alternate';
    /** Cursor X position (0-indexed) */
    readonly cursorX: number;
    /** Cursor Y position (0-indexed, relative to viewport) */
    readonly cursorY: number;
    /** Viewport Y position (scroll offset, 0 = bottom of scrollback) */
    readonly viewportY: number;
    /** Base Y position (always 0 for normal buffer, may vary for alternate) */
    readonly baseY: number;
    /** Total buffer length (rows + scrollback for normal, just rows for alternate) */
    readonly length: number;
    /**
     * Get a line from the buffer
     * @param y Line index (0 = top of scrollback for normal buffer)
     * @returns Line object or undefined if out of bounds
     */
    getLine(y: number): IBufferLine | undefined;
    /**
     * Get the null cell (used for empty/uninitialized cells)
     */
    getNullCell(): IBufferCell;
}

/**
 * A single cell in the buffer
 */
declare interface IBufferCell {
    /** Character(s) in this cell (may be empty, single char, or emoji) */
    getChars(): string;
    /** Unicode codepoint (0 for null cell) */
    getCode(): number;
    /** Character width (1 = normal, 2 = wide/emoji, 0 = combining) */
    getWidth(): number;
    /** Foreground color index (for palette colors) or -1 for RGB */
    getFgColorMode(): number;
    /** Background color index (for palette colors) or -1 for RGB */
    getBgColorMode(): number;
    /** Foreground RGB color (or 0 for default) */
    getFgColor(): number;
    /** Background RGB color (or 0 for default) */
    getBgColor(): number;
    /** Whether cell has bold style */
    isBold(): number;
    /** Whether cell has italic style */
    isItalic(): number;
    /** Whether cell has underline style */
    isUnderline(): number;
    /** Whether cell has strikethrough style */
    isStrikethrough(): number;
    /** Whether cell has blink style */
    isBlink(): number;
    /** Whether cell has inverse video style */
    isInverse(): number;
    /** Whether cell has invisible style */
    isInvisible(): number;
    /** Whether cell has faint/dim style */
    isFaint(): number;
    /** Get hyperlink ID for this cell (0 = no link) */
    getHyperlinkId(): number;
    /** Get the Unicode codepoint for this cell */
    getCodepoint(): number;
    /** Whether cell has dim/faint attribute (boolean version) */
    isDim(): boolean;
}

/**
 * Represents a coordinate in the terminal buffer
 */
export declare interface IBufferCellPosition {
    x: number;
    y: number;
}

/**
 * A single line in the buffer
 */
declare interface IBufferLine {
    /** Length of the line (in columns) */
    readonly length: number;
    /** Whether this line wraps to the next line */
    readonly isWrapped: boolean;
    /**
     * Get a cell from this line
     * @param x Column index (0-indexed)
     * @returns Cell object or undefined if out of bounds
     */
    getCell(x: number): IBufferCell | undefined;
    /**
     * Translate the line to a string
     * @param trimRight Whether to trim trailing whitespace (default: false)
     * @param startColumn Start column (default: 0)
     * @param endColumn End column (default: length)
     * @returns String representation of the line
     */
    translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
}

/**
 * Minimal buffer line interface for URL detection
 */
declare interface IBufferLineForUrlProvider {
    length: number;
    getCell(x: number): {
        getCodepoint(): number;
    } | undefined;
}

/**
 * Top-level buffer API namespace
 * Provides access to active, normal, and alternate screen buffers
 */
declare interface IBufferNamespace {
    /** The currently active buffer (normal or alternate) */
    readonly active: IBuffer;
    /** The normal buffer (primary screen) */
    readonly normal: IBuffer;
    /** The alternate buffer (used by full-screen apps like vim) */
    readonly alternate: IBuffer;
    /** Event fired when buffer changes (normal ↔ alternate) */
    readonly onBufferChange: IEvent<IBuffer>;
}

/**
 * Buffer range for selection coordinates
 */
export declare interface IBufferRange {
    start: {
        x: number;
        y: number;
    };
    end: {
        x: number;
        y: number;
    };
}

/**
 * Represents a range in the terminal buffer
 * Can span multiple lines for wrapped links
 */
declare interface IBufferRange_2 {
    start: IBufferCellPosition;
    end: IBufferCellPosition;
}

export declare interface IDisposable {
    dispose(): void;
}

export declare type IEvent<T> = (listener: (arg: T) => void) => IDisposable;

/**
 * Keyboard event with key and DOM event
 */
export declare interface IKeyEvent {
    key: string;
    domEvent: KeyboardEvent;
}

/**
 * Represents a detected link in the terminal
 */
export declare interface ILink {
    /** The URL or text of the link */
    text: string;
    /** The range of the link in the buffer (may span multiple lines) */
    range: IBufferRange_2;
    /** Called when the link is activated (clicked with modifier) */
    activate(event: MouseEvent): void;
    /** Optional: called when mouse enters/leaves the link */
    hover?(isHovered: boolean): void;
    /** Optional: called to clean up resources */
    dispose?(): void;
}

/**
 * Provides link detection for a specific type of link
 * Examples: OSC 8 hyperlinks, URL regex detection
 */
export declare interface ILinkProvider {
    /**
     * Provide links for a given row
     * @param y Absolute row in buffer (0-based)
     * @param callback Called with detected links (or undefined if none)
     */
    provideLinks(y: number, callback: (links: ILink[] | undefined) => void): void;
    /** Optional: called when terminal is disposed */
    dispose?(): void;
}

/**
 * vendor 0.4.0-kelpi.18: a run of cells on one viewport row that `Terminal.setLinkUnderline`
 * underlines. `row` 0 is the top row on screen, `width` counts cells.
 */
export declare interface ILinkUnderlineSegment {
    row: number;
    col: number;
    width: number;
}

/**
 * Initialize the ghostty-web library by loading the WASM module.
 * Must be called before creating any Terminal instances.
 *
 * This creates a shared WASM instance that all Terminal instances will use.
 * For test isolation, pass a Ghostty instance directly to Terminal constructor.
 *
 * @example
 * ```typescript
 * import { init, Terminal } from 'ghostty-web';
 *
 * await init();
 * const term = new Terminal();
 * term.open(document.getElementById('terminal'));
 * ```
 */
export declare function init(): Promise<void>;

/**
 * InputHandler class
 * Attaches keyboard event listeners to a container and converts
 * keyboard events to terminal input data
 */
export declare class InputHandler {
    private encoder;
    private container;
    private onDataCallback;
    private onBellCallback;
    private onKeyCallback?;
    private customKeyEventHandler?;
    private getModeCallback?;
    private keydownListener;
    private keypressListener;
    private pasteListener;
    private compositionStartListener;
    private compositionUpdateListener;
    private compositionEndListener;
    private isComposing;
    private inputElement;
    private compositionJustEnded;
    private pendingKeyAfterComposition;
    private isDisposed;
    private syncedEncoderOptions;
    private decoder;
    private beforeInputListener;
    private lastKeyDownData;
    private lastKeyDownTime;
    private static readonly BEFORE_INPUT_IGNORE_MS;
    /**
     * Create a new InputHandler
     * @param ghostty - Ghostty instance (for creating KeyEncoder)
     * @param container - DOM element to attach listeners to
     * @param onData - Callback for terminal data (escape sequences to send to PTY)
     * @param onBell - Callback for bell/beep event
     * @param onKey - Optional callback for raw key events
     * @param customKeyEventHandler - Optional custom key event handler
     * @param getMode - Optional callback to query terminal mode state (for application cursor mode)
     */
    constructor(ghostty: Ghostty, container: HTMLElement, onData: (data: string) => void, onBell: () => void, onKey?: (keyEvent: IKeyEvent) => void, customKeyEventHandler?: (event: KeyboardEvent) => boolean, getMode?: (mode: number) => boolean, inputElement?: HTMLTextAreaElement);
    /**
     * Set custom key event handler (for runtime updates)
     */
    setCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void;
    /**
     * Attach keyboard event listeners to container
     */
    private attach;
    /**
     * Map KeyboardEvent.code to USB HID Key enum value
     * @param code - KeyboardEvent.code value
     * @returns Key enum value or null if unmapped
     */
    private mapKeyCode;
    /**
     * Push an encoder option value to WASM only if it differs from the last
     * value we pushed. Terminal modes rarely change between keystrokes, so
     * this saves two WASM round-trips per keystroke in the steady state.
     */
    private syncEncoderOption;
    /**
     * Extract modifier flags from KeyboardEvent
     * @param event - KeyboardEvent
     * @returns Mods flags
     */
    private extractModifiers;
    /**
     * Handle keydown event
     * @param event - KeyboardEvent
     */
    private handleKeyDown;
    /**
     * Handle paste event from clipboard
     * @param event - ClipboardEvent
     */
    private handlePaste;
    /**
     * VENDOR BRIDGE (0.4.0-kelpi.1): forward textarea-inserted text to the PTY exactly once.
     * insertText only: composition text arrives via compositionend, pastes via the paste
     * listener, and control keys via the keydown encoder.
     */
    private handleBeforeInput;
    private recordKeyDownData;
    /**
     * Handle compositionstart event
     */
    private handleCompositionStart;
    /**
     * Handle compositionupdate event
     */
    private handleCompositionUpdate;
    /**
     * Handle compositionend event
     */
    private handleCompositionEnd;
    /**
     * Process the pending key that was queued during composition
     */
    private processPendingKeyAfterComposition;
    /**
     * Cleanup text nodes in container after composition
     */
    private cleanupCompositionTextNodes;
    /**
     * Dispose the InputHandler and remove event listeners
     */
    dispose(): void;
    /**
     * Check if handler is disposed
     */
    isActive(): boolean;
}

export declare interface IRenderable {
    getLine(y: number): GhosttyCell[] | null;
    getCursor(): {
        x: number;
        y: number;
        visible: boolean;
    };
    getDimensions(): {
        cols: number;
        rows: number;
    };
    isRowDirty(y: number): boolean;
    /** Returns true if a full redraw is needed (e.g., screen change) */
    needsFullRedraw?(): boolean;
    clearDirty(): void;
    /**
     * Get the full grapheme string for a cell at (row, col).
     * For cells with grapheme_len > 0, this returns all codepoints combined.
     * For simple cells, returns the single character.
     */
    getGraphemeString?(row: number, col: number): string;
    /**
     * vendor 0.4.0-kelpi.16, for the search-highlight layer: whether a SCREEN row is the soft-wrap
     * continuation of the row above it (measured: the head row of a wrapped line reads false and
     * every row after it true, xterm.js's `isWrapped`), a scrollback row's grapheme cluster, and
     * the whole screen in one read (the per-row `getLine` re-reads it every call). All optional:
     * `GhosttyTerminal` has them, a stub need not.
     */
    isRowWrapped?(row: number): boolean;
    getScrollbackGraphemeString?(offset: number, col: number): string;
    getViewport?(): GhosttyCell[];
}

declare interface IScrollbackProvider {
    getScrollbackLine(offset: number): GhosttyCell[] | null;
    getScrollbackLength(): number;
}

/**
 * The selected match, as an embedder that searched elsewhere states it: counted up from the
 * bottom of the buffer (`linesFromBottom` 1 is the last row), `col` a UTF-16 offset into that
 * row's text and `length` the needle's length in the same units.
 */
export declare interface ISearchCurrentMatch {
    linesFromBottom: number;
    col: number;
    length: number;
}

/** What to highlight: every occurrence of `needle` in the rows on screen. */
export declare interface ISearchHighlight {
    needle: string;
    /** Default false: the needle and the text are both case-folded before matching. */
    caseSensitive?: boolean;
}

/** One painted run of cells, in viewport coordinates, end column inclusive. */
export declare interface ISearchHighlightSpan {
    row: number;
    startCol: number;
    endCol: number;
    current: boolean;
}

export declare interface ITerminalAddon {
    activate(terminal: ITerminalCore): void;
    dispose(): void;
}

export declare interface ITerminalCore {
    cols: number;
    rows: number;
    element?: HTMLElement;
    textarea?: HTMLTextAreaElement;
}

export declare interface ITerminalDimensions {
    cols: number;
    rows: number;
}

/**
 * Minimal terminal interface required by LinkDetector
 * Keeps coupling low and testing easy
 */
declare interface ITerminalForLinkDetector {
    buffer: {
        active: {
            getLine(y: number): {
                length: number;
                getCell(x: number): {
                    getHyperlinkId(): number;
                } | undefined;
            } | undefined;
        };
    };
}

/**
 * Minimal terminal interface required by OSC8LinkProvider
 */
declare interface ITerminalForOSC8Provider {
    buffer: {
        active: {
            length: number;
            getLine(y: number): {
                length: number;
                getCell(x: number): {
                    getHyperlinkId(): number;
                } | undefined;
            } | undefined;
        };
    };
    wasmTerm?: {
        getHyperlinkUri(id: number): string | null;
    };
}

/**
 * Minimal terminal interface required by UrlRegexProvider
 */
declare interface ITerminalForUrlProvider {
    buffer: {
        active: {
            getLine(y: number): IBufferLineForUrlProvider | undefined;
        };
    };
}

export declare interface ITerminalOptions {
    cols?: number;
    rows?: number;
    cursorBlink?: boolean;
    cursorStyle?: 'block' | 'underline' | 'bar';
    theme?: ITheme;
    scrollback?: number;
    fontSize?: number;
    fontFamily?: string;
    cellHeightAdjust?: number;
    allowTransparency?: boolean;
    convertEol?: boolean;
    disableStdin?: boolean;
    smoothScrollDuration?: number;
    scrollOnUserInput?: boolean;
    linkDetection?: boolean;
    copyOnSelect?: boolean;
    ghostty?: Ghostty;
}

export declare interface ITheme {
    foreground?: string;
    background?: string;
    cursor?: string;
    cursorAccent?: string;
    selectionBackground?: string;
    selectionForeground?: string;
    searchBackground?: string;
    searchForeground?: string;
    searchSelectedBackground?: string;
    searchSelectedForeground?: string;
    black?: string;
    red?: string;
    green?: string;
    yellow?: string;
    blue?: string;
    magenta?: string;
    cyan?: string;
    white?: string;
    brightBlack?: string;
    brightRed?: string;
    brightGreen?: string;
    brightYellow?: string;
    brightBlue?: string;
    brightMagenta?: string;
    brightCyan?: string;
    brightWhite?: string;
}

/**
 * Unicode version provider (xterm.js compatibility)
 */
export declare interface IUnicodeVersionProvider {
    readonly activeVersion: string;
}

/**
 * Physical key codes matching Ghostty's internal Key enum.
 * These values are used by Ghostty's key encoder to produce correct escape sequences.
 * Reference: ghostty/src/input/key.zig
 */
export declare enum Key {
    UNIDENTIFIED = 0,
    GRAVE = 1,// ` and ~
    BACKSLASH = 2,// \ and |
    BRACKET_LEFT = 3,// [ and {
    BRACKET_RIGHT = 4,// ] and }
    COMMA = 5,// , and <
    ZERO = 6,
    ONE = 7,
    TWO = 8,
    THREE = 9,
    FOUR = 10,
    FIVE = 11,
    SIX = 12,
    SEVEN = 13,
    EIGHT = 14,
    NINE = 15,
    EQUAL = 16,// = and +
    INTL_BACKSLASH = 17,
    INTL_RO = 18,
    INTL_YEN = 19,
    A = 20,
    B = 21,
    C = 22,
    D = 23,
    E = 24,
    F = 25,
    G = 26,
    H = 27,
    I = 28,
    J = 29,
    K = 30,
    L = 31,
    M = 32,
    N = 33,
    O = 34,
    P = 35,
    Q = 36,
    R = 37,
    S = 38,
    T = 39,
    U = 40,
    V = 41,
    W = 42,
    X = 43,
    Y = 44,
    Z = 45,
    MINUS = 46,// - and _
    PERIOD = 47,// . and >
    QUOTE = 48,// ' and "
    SEMICOLON = 49,// ; and :
    SLASH = 50,// / and ?
    ALT_LEFT = 51,
    ALT_RIGHT = 52,
    BACKSPACE = 53,
    CAPS_LOCK = 54,
    CONTEXT_MENU = 55,
    CONTROL_LEFT = 56,
    CONTROL_RIGHT = 57,
    ENTER = 58,
    META_LEFT = 59,
    META_RIGHT = 60,
    SHIFT_LEFT = 61,
    SHIFT_RIGHT = 62,
    SPACE = 63,
    TAB = 64,
    CONVERT = 65,
    KANA_MODE = 66,
    NON_CONVERT = 67,
    DELETE = 68,
    END = 69,
    HELP = 70,
    HOME = 71,
    INSERT = 72,
    PAGE_DOWN = 73,
    PAGE_UP = 74,
    DOWN = 75,
    LEFT = 76,
    RIGHT = 77,
    UP = 78,
    NUM_LOCK = 79,
    KP_0 = 80,
    KP_1 = 81,
    KP_2 = 82,
    KP_3 = 83,
    KP_4 = 84,
    KP_5 = 85,
    KP_6 = 86,
    KP_7 = 87,
    KP_8 = 88,
    KP_9 = 89,
    KP_PLUS = 90,// Keypad +
    KP_BACKSPACE = 91,
    KP_CLEAR = 92,
    KP_CLEAR_ENTRY = 93,
    KP_COMMA = 94,
    KP_PERIOD = 95,// Keypad .
    KP_DIVIDE = 96,// Keypad /
    KP_ENTER = 97,// Keypad Enter
    KP_EQUAL = 98,
    KP_MEMORY_ADD = 99,
    KP_MEMORY_CLEAR = 100,
    KP_MEMORY_RECALL = 101,
    KP_MEMORY_STORE = 102,
    KP_MEMORY_SUBTRACT = 103,
    KP_MULTIPLY = 104,// Keypad *
    KP_PAREN_LEFT = 105,
    KP_PAREN_RIGHT = 106,
    KP_MINUS = 107,// Keypad -
    KP_SEPARATOR = 108,
    NUMPAD_UP = 109,
    NUMPAD_DOWN = 110,
    NUMPAD_RIGHT = 111,
    NUMPAD_LEFT = 112,
    NUMPAD_BEGIN = 113,
    NUMPAD_HOME = 114,
    NUMPAD_END = 115,
    NUMPAD_INSERT = 116,
    NUMPAD_DELETE = 117,
    NUMPAD_PAGE_UP = 118,
    NUMPAD_PAGE_DOWN = 119,
    ESCAPE = 120,
    F1 = 121,
    F2 = 122,
    F3 = 123,
    F4 = 124,
    F5 = 125,
    F6 = 126,
    F7 = 127,
    F8 = 128,
    F9 = 129,
    F10 = 130,
    F11 = 131,
    F12 = 132,
    F13 = 133,
    F14 = 134,
    F15 = 135,
    F16 = 136,
    F17 = 137,
    F18 = 138,
    F19 = 139,
    F20 = 140,
    F21 = 141,
    F22 = 142,
    F23 = 143,
    F24 = 144,
    F25 = 145,
    FN_LOCK = 146,
    PRINT_SCREEN = 147,
    SCROLL_LOCK = 148,
    PAUSE = 149,
    BROWSER_BACK = 150,
    BROWSER_FAVORITES = 151,
    BROWSER_FORWARD = 152,
    BROWSER_HOME = 153,
    BROWSER_REFRESH = 154,
    BROWSER_SEARCH = 155,
    BROWSER_STOP = 156,
    EJECT = 157,
    LAUNCH_APP_1 = 158,
    LAUNCH_APP_2 = 159,
    LAUNCH_MAIL = 160,
    MEDIA_PLAY_PAUSE = 161,
    MEDIA_SELECT = 162,
    MEDIA_STOP = 163,
    MEDIA_TRACK_NEXT = 164,
    MEDIA_TRACK_PREVIOUS = 165,
    POWER = 166,
    SLEEP = 167,
    AUDIO_VOLUME_DOWN = 168,
    AUDIO_VOLUME_MUTE = 169,
    AUDIO_VOLUME_UP = 170,
    WAKE_UP = 171,
    COPY = 172,
    CUT = 173,
    PASTE = 174
}

/**
 * Key action
 */
export declare enum KeyAction {
    RELEASE = 0,
    PRESS = 1,
    REPEAT = 2
}

/**
 * Key Encoder - converts keyboard events into terminal escape sequences
 */
export declare class KeyEncoder {
    private exports;
    private encoder;
    constructor(exports: GhosttyWasmExports);
    setOption(option: KeyEncoderOption, value: boolean | number): void;
    setKittyFlags(flags: KittyKeyFlags): void;
    encode(event: KeyEvent): Uint8Array;
    dispose(): void;
}

/**
 * Key encoder options
 */
export declare enum KeyEncoderOption {
    CURSOR_KEY_APPLICATION = 0,// DEC mode 1
    KEYPAD_KEY_APPLICATION = 1,// DEC mode 66
    IGNORE_KEYPAD_WITH_NUMLOCK = 2,// DEC mode 1035
    ALT_ESC_PREFIX = 3,// DEC mode 1036
    MODIFY_OTHER_KEYS_STATE_2 = 4,// xterm modifyOtherKeys
    KITTY_KEYBOARD_FLAGS = 5
}

/**
 * Key event structure
 */
export declare interface KeyEvent {
    action: KeyAction;
    key: Key;
    mods: Mods;
    consumedMods?: Mods;
    composing?: boolean;
    utf8?: string;
    unshiftedCodepoint?: number;
}

/**
 * Kitty keyboard protocol flags
 * From include/ghostty/vt/key/encoder.h
 */
declare enum KittyKeyFlags {
    DISABLED = 0,
    DISAMBIGUATE = 1,// Disambiguate escape codes
    REPORT_EVENTS = 2,// Report press and release
    REPORT_ALTERNATES = 4,// Report alternate key codes
    REPORT_ALL = 8,// Report all events
    REPORT_ASSOCIATED = 16,// Report associated text
    ALL = 31
}

/**
 * Manages link detection across multiple providers with intelligent caching
 */
export declare class LinkDetector {
    private terminal;
    private providers;
    private linkCache;
    private scannedRows;
    constructor(terminal: ITerminalForLinkDetector);
    /**
     * Register a link provider
     */
    registerProvider(provider: ILinkProvider): void;
    /**
     * Get link at the specified buffer position
     * @param col Column (0-based)
     * @param row Absolute row in buffer (0-based)
     * @returns Link at position, or undefined if none
     */
    getLinkAt(col: number, row: number): Promise<ILink | undefined>;
    /**
     * Scan a row for links using all registered providers
     */
    private scanRow;
    /**
     * Cache a link for fast lookup
     */
    private cacheLink;
    /**
     * Check if a position is within a link's range
     */
    private isPositionInLink;
    /**
     * Invalidate cache when terminal content changes
     * Should be called on terminal write, resize, or clear
     */
    invalidateCache(): void;
    /**
     * Invalidate cache for specific rows
     * Used when only part of the terminal changed
     */
    invalidateRows(startRow: number, endRow: number): void;
    /**
     * Dispose and cleanup
     */
    dispose(): void;
}

/**
 * Modifier keys
 */
export declare enum Mods {
    NONE = 0,
    SHIFT = 1,
    CTRL = 2,
    ALT = 4,
    SUPER = 8,// Windows/Command key
    CAPSLOCK = 16,
    NUMLOCK = 32
}

/**
 * OSC 8 Hyperlink Provider
 *
 * Detects OSC 8 hyperlinks by scanning for hyperlink_id in cells.
 * Automatically handles multi-line links since Ghostty WASM preserves
 * hyperlink_id across wrapped lines.
 */
export declare class OSC8LinkProvider implements ILinkProvider {
    private terminal;
    constructor(terminal: ITerminalForOSC8Provider);
    /**
     * Provide all OSC 8 links on the given row
     * Note: This may return links that span multiple rows
     */
    provideLinks(y: number, callback: (links: ILink[] | undefined) => void): void;
    /**
     * Find the full extent of a link by scanning for contiguous cells
     * with the same hyperlink_id. Handles multi-line links.
     */
    private findLinkRange;
    dispose(): void;
}

export declare interface RendererOptions {
    fontSize?: number;
    fontFamily?: string;
    /**
     * Extra CSS pixels added to (or, negative, taken from) every cell's height (vendor
     * 0.4.0-kelpi.26). The glyph sits in the middle of the taller cell. Whole pixels; default 0.
     */
    cellHeightAdjust?: number;
    cursorStyle?: 'block' | 'underline' | 'bar';
    cursorBlink?: boolean;
    theme?: ITheme;
    devicePixelRatio?: number;
    /**
     * Let whatever is BEHIND the canvas show through the default background. Default: false.
     *
     * `ITerminalOptions.allowTransparency` has existed since v0.4.0 and reached `this.options`,
     * but nothing ever read it: every paint of the DEFAULT background was an opaque
     * `fillRect(theme.background)`, so an embedder that painted a translucent fill behind the
     * canvas — the whole point of the option — got a solid terminal anyway.
     *
     * With it on, those paints become `clearRect`: the canvas is already
     * `getContext('2d', { alpha: true })`, so a cleared cell composites straight through to the
     * element behind it, while text and any cell carrying an EXPLICIT background colour stay
     * fully opaque. That is what ghostty's own `background-opacity` does natively — the opacity
     * applies to the default background only, never to the glyphs.
     *
     * Off (the default) every code path below is byte-for-byte what it always was.
     */
    allowTransparency?: boolean;
    /**
     * Does the surface holding this terminal have KEYBOARD FOCUS? Default: true.
     *
     * Native ghostty draws two different cursors and the difference is focus, not style: the
     * focused surface gets the cursor the terminal asked for (blinking if it asked for that),
     * and an unfocused one gets a STEADY HOLLOW BLOCK — `src/renderer/cursor.zig:59-60`,
     * "If we're not focused, our cursor is always visible so that we can show the hollow box",
     * which returns `.block_hollow` BEFORE the blink check and regardless of the requested
     * bar/underline style. `ghostty_surface_set_focus` is what drives it.
     *
     * Upstream ghostty-web has no such concept: every terminal on the page blinks a filled block
     * forever, so a grid of panes reads as if all of them had the caret. The default here is
     * `true` so a single-terminal embedder that never calls `setFocused` sees exactly the
     * behaviour it always saw.
     */
    focused?: boolean;
}

/**
 * Colors from RenderState (12 bytes packed)
 */
declare interface RenderStateColors {
    background: RGB;
    foreground: RGB;
    cursor: RGB | null;
}

/**
 * Cursor state from RenderState (8 bytes packed)
 * Layout: x(u16) + y(u16) + viewport_x(i16) + viewport_y(i16) + visible(bool) + blinking(bool) + style(u8) + _pad(u8)
 */
declare interface RenderStateCursor {
    x: number;
    y: number;
    viewportX: number;
    viewportY: number;
    visible: boolean;
    blinking: boolean;
    style: 'block' | 'underline' | 'bar';
}

/**
 * RGB color
 */
export declare interface RGB {
    r: number;
    g: number;
    b: number;
}

export declare interface SelectionCoordinates {
    startCol: number;
    startRow: number;
    endCol: number;
    endRow: number;
}

export declare class SelectionManager {
    private terminal;
    private renderer;
    private wasmTerm;
    private textarea;
    private selectionStart;
    private selectionEnd;
    private isSelecting;
    private mouseDownTarget;
    private unitAnchor;
    private pressSelectedWord;
    private pressPoint;
    private dirtySelectionRows;
    private selectionChangedEmitter;
    private boundMouseUpHandler;
    private boundContextMenuHandler;
    private boundClickHandler;
    private boundDocumentMouseMoveHandler;
    private boundDocumentMouseDownHandler;
    private autoScrollInterval;
    private autoScrollDirection;
    /**
     * Get current viewport Y position (how many lines scrolled into history)
     */
    private getViewportY;
    /**
     * Convert viewport row to absolute buffer row
     * Absolute row is an index into combined buffer: scrollback (0 to len-1) + screen (len to len+rows-1)
     */
    private viewportRowToAbsolute;
    /**
     * Convert absolute buffer row to viewport row (may be outside visible range)
     */
    private absoluteRowToViewport;
    private static readonly AUTO_SCROLL_SPEED;
    private static readonly AUTO_SCROLL_INTERVAL;
    constructor(terminal: Terminal, renderer: CanvasRenderer, wasmTerm: GhosttyTerminal, textarea: HTMLTextAreaElement);
    /**
     * Get the selected text as a string
     */
    getSelection(): string;
    /**
     * vendor 0.4.0-kelpi.17 (#323): whether absolute row `absoluteRow` is the soft-wrap continuation of
     * the row above it, history included. A terminal without the export (an older WASM, a test
     * stub) answers "no", which is upstream's behaviour: a newline at every row.
     */
    private isScreenRowWrapped;
    /**
     * Check if there's an active selection
     */
    hasSelection(): boolean;
    /** Pin both endpoints before output can prune or move their buffer rows (#170). */
    trackSelectionForWrite(): boolean;
    /** Reconcile the copy reader and highlight with the same surviving native endpoints. */
    restoreSelectionAfterWrite(): void;
    /** vendor 0.4.0-kelpi.22: end a press that never selected, e.g. when output discarded its row. */
    private abandonPress;
    /**
     * Clear the selection
     */
    clearSelection(): void;
    /**
     * Select all text in the terminal
     */
    selectAll(): void;
    /**
     * Select text at specific column and row with length
     * xterm.js compatible API
     */
    select(column: number, row: number, length: number): void;
    /**
     * Select entire lines from start to end
     * xterm.js compatible API
     */
    selectLines(start: number, end: number): void;
    /**
     * Get selection position as buffer range
     * xterm.js compatible API
     */
    getSelectionPosition(): {
        start: {
            x: number;
            y: number;
        };
        end: {
            x: number;
            y: number;
        };
    } | undefined;
    /**
     * Deselect all text
     * xterm.js compatible API
     */
    deselect(): void;
    /**
     * Focus the terminal (make it receive keyboard input)
     */
    focus(): void;
    /**
     * Get current selection coordinates (for rendering)
     */
    getSelectionCoords(): SelectionCoordinates | null;
    /**
     * Get dirty selection rows that need redraw (for clearing old highlight)
     */
    getDirtySelectionRows(): Set<number>;
    /**
     * Clear the dirty selection rows tracking (after redraw)
     */
    clearDirtySelectionRows(): void;
    /**
     * Get selection change event accessor
     */
    get onSelectionChange(): IEvent<void>;
    /**
     * Cleanup resources
     */
    dispose(): void;
    /**
     * Attach mouse event listeners to canvas
     */
    private attachEventListeners;
    /**
     * Mark current selection rows as dirty for redraw
     */
    private markCurrentSelectionDirty;
    /**
     * Start auto-scrolling in the given direction
     */
    private startAutoScroll;
    /**
     * Stop auto-scrolling
     */
    private stopAutoScroll;
    /**
     * Move the dragged end of the selection to a cell.
     *
     * vendor 0.4.0-kelpi.19: a drag from a double-click moves by whole words, and from a
     * triple-click by whole lines, as in Ghostty, Terminal.app and iTerm2. Behind the anchor it runs
     * from the start of the word (line) under the pointer to the anchor's end; anywhere else, from
     * the anchor's start to the end of the word (line) under the pointer. Blank space under the
     * pointer of a word drag ends it at that cell. `selectionEnd` stays the moving end, which is
     * what auto-scroll compares against.
     *
     * vendor 0.4.0-kelpi.23: `point` is the pointer's canvas position, in pixels; a drag from a
     * single press uses it to tell a drag from a wobble (`dragSelection`).
     */
    private extendSelectionTo;
    /**
     * vendor 0.4.0-kelpi.19: the word or the line at a cell. A word is one row (blank space is its
     * own cell); a line is every column of its row and of the rows it soft-wraps across, so a
     * wrapped command or URL is one line, as a copy of it is (`-kelpi.17`).
     */
    private getUnitAt;
    /**
     * Convert pixel coordinates to terminal cell coordinates
     */
    private pixelToCell;
    /**
     * vendor 0.4.0-kelpi.22: what a drag from a single press to a cell selects, or null for nothing.
     *
     * vendor 0.4.0-kelpi.23 (#404): the pressed cell to the cell under the pointer, both included,
     * as upstream, xterm.js and Kelpi before `-kelpi.22` did, but nothing while the pointer is still
     * within a dead zone around the press point, 60% of a cell width in either axis. So a click, or a
     * press that wobbles a pixel or two (even over a cell or row boundary), selects nothing, and a
     * single character is selected by dragging a little way across it. The dead zone is measured on
     * the canvas, so output that moves text under a held press does not turn it into a drag; the
     * selection is still anchored on the pressed cell, which is pinned across trims (#170).
     *
     * `-kelpi.22` used Ghostty's threshold rule instead: a cell counted only once the drag had crossed
     * 60% of it in the drag's direction. Kelpi users stop a drag in the middle of the last character
     * they want, and that rule left it out (`conversation-00667` copied as `conversation-0066`).
     */
    private dragSelection;
    /**
     * vendor 0.4.0-kelpi.23: the first half of the wide glyph a cell is the second half of, or the
     * cell itself. `getSelection` skips a glyph's second half (it holds no character) and the
     * renderer highlights a wide glyph from its first, so a selection starting on the second half
     * would neither copy nor show the glyph it starts on.
     */
    private wideGlyphStart;
    /**
     * Normalize selection coordinates (handle backward selection)
     * Returns coordinates in VIEWPORT space for rendering, clamped to visible area
     */
    private normalizeSelection;
    /**
     * Get word boundaries at a cell position
     *
     * vendor 0.4.0-kelpi.19: `absoluteRow` is a buffer row, history included. Upstream took a
     * viewport row and read it with `getLine`, which only reaches the active screen, so with the
     * view scrolled back a double-click measured the word on a different line than the one shown.
     */
    private getWordAtCell;
    /**
     * Copy text to clipboard
     */
    private copyToClipboard;
    /**
     * Request a render update (triggers selection overlay redraw)
     */
    private requestRender;
}

export declare class Terminal implements ITerminalCore {
    cols: number;
    rows: number;
    element?: HTMLElement;
    textarea?: HTMLTextAreaElement;
    readonly buffer: IBufferNamespace;
    readonly unicode: IUnicodeVersionProvider;
    readonly options: Required<ITerminalOptions>;
    private ghostty?;
    wasmTerm?: GhosttyTerminal;
    renderer?: CanvasRenderer;
    private inputHandler?;
    private selectionManager?;
    private canvas?;
    private compositionPreview?;
    /**
     * Surface focus (vendor 0.4.0-kelpi.4) — see `setFocused`.
     *
     * Held on the Terminal as well as on the renderer because the renderer does not exist until
     * `open()`, and an embedder building a grid of panes sets each one's focus while they are
     * still being constructed. Defaults to `true`: upstream's behaviour for anyone who never
     * calls it.
     */
    private surfaceFocused;
    /**
     * Paint suspension (vendor 0.4.0-kelpi.6) — see `setPaintSuspended`.
     *
     * Held on the Terminal as well as on the renderer for the same reason `surfaceFocused` is:
     * the renderer does not exist until `open()`, and an embedder may suspend before then.
     */
    private paintSuspended;
    /**
     * The search highlight (vendor 0.4.0-kelpi.16): see `setSearchHighlight`. Held here as well for
     * the same reason as the two above: an embedder may set it before `open()` builds a renderer.
     */
    private searchHighlight;
    private linkUnderline;
    private imeCaretLeft;
    private imeCaretTop;
    private imeCaretWidth;
    private imeCaretHeight;
    /** In-flight composition text; '' means no composition is active. */
    private imePreeditText;
    private linkDetector?;
    private currentHoveredLink?;
    private mouseMoveThrottleTimeout?;
    private pendingMouseMove?;
    private dataEmitter;
    private resizeEmitter;
    private bellEmitter;
    private selectionChangeEmitter;
    private keyEmitter;
    private titleChangeEmitter;
    private scrollEmitter;
    private renderEmitter;
    private cursorMoveEmitter;
    private searchHighlightEmitter;
    readonly onData: IEvent<string>;
    readonly onResize: IEvent<{
        cols: number;
        rows: number;
    }>;
    readonly onBell: IEvent<void>;
    readonly onSelectionChange: IEvent<void>;
    readonly onKey: IEvent<IKeyEvent>;
    readonly onTitleChange: IEvent<string>;
    readonly onScroll: IEvent<number>;
    readonly onRender: IEvent<{
        start: number;
        end: number;
    }>;
    readonly onCursorMove: IEvent<void>;
    /**
     * vendor 0.4.0-kelpi.16: fires after a frame whose search highlights differ from the frame
     * before (a new needle, a scroll, output that moved or added a match, the bar closing), with
     * that frame's spans. See `setSearchHighlight`.
     */
    readonly onSearchHighlightChange: IEvent<ISearchHighlightSpan[]>;
    private isOpen;
    private isDisposed;
    private animationFrameId?;
    /** Frames rendered since the last wake (vendor 0.4.0-kelpi.25, see `requestRender`). */
    private idleFrames;
    private renderHeartbeat?;
    private addons;
    private customKeyEventHandler?;
    private currentTitle;
    private _viewportY;
    get viewportY(): number;
    set viewportY(value: number);
    private targetViewportY;
    private scrollAnimationStartTime?;
    private scrollAnimationStartY?;
    private scrollAnimationFrame?;
    private customWheelEventHandler?;
    private lastCursorY;
    private isDraggingScrollbar;
    private scrollbarDragStart;
    private scrollbarDragStartViewportY;
    private scrollbarVisible;
    private _scrollbarOpacity;
    private get scrollbarOpacity();
    private set scrollbarOpacity(value);
    private scrollbarHideTimeout?;
    private readonly SCROLLBAR_HIDE_DELAY_MS;
    private readonly SCROLLBAR_FADE_DURATION_MS;
    constructor(options?: ITerminalOptions);
    /**
     * Handle runtime option changes (called when options are modified after terminal is open)
     * This enables xterm.js compatibility where options can be changed at runtime
     */
    private handleOptionChange;
    /** Refresh metrics and canvas geometry after a font loads without an option change. */
    refreshMetrics(): void;
    /**
     * Handle font changes (fontSize or fontFamily)
     * Updates canvas size to match new font metrics and forces a full re-render
     */
    private handleFontChange;
    /**
     * Parse a CSS color string to 0xRRGGBB format.
     * Returns 0 if the color is undefined or invalid.
     */
    private parseColorToHex;
    /**
     * Convert terminal options to WASM terminal config.
     */
    private buildWasmConfig;
    /**
     * Open terminal in a parent element
     *
     * Initializes all components and starts rendering.
     * Requires a pre-loaded Ghostty instance passed to the constructor.
     */
    open(parent: HTMLElement): void;
    /**
     * Write data to terminal
     */
    write(data: string | Uint8Array, callback?: () => void): void;
    /**
     * Internal write implementation (extracted from write())
     */
    private writeInternal;
    /**
     * Write data with newline
     */
    writeln(data: string | Uint8Array, callback?: () => void): void;
    /**
     * Paste text into terminal (triggers bracketed paste if supported)
     */
    paste(data: string): void;
    /**
     * Input data into terminal (as if typed by user)
     *
     * @param data - Data to input
     * @param wasUserInput - If true, triggers onData event (default: false for compat with some apps)
     */
    input(data: string, wasUserInput?: boolean): void;
    /**
     * Resize terminal
     */
    resize(cols: number, rows: number): void;
    /**
     * Clear terminal screen
     */
    clear(): void;
    /**
     * Reset terminal state
     */
    reset(): void;
    /** Reset the VT for a host-provided snapshot without replacing DOM or selection readers. */
    resetForReplay(): boolean;
    /**
     * Focus terminal input
     */
    focus(): void;
    /**
     * Blur terminal (remove focus)
     */
    blur(): void;
    /**
     * Tell the terminal whether its surface has KEYBOARD FOCUS (vendor 0.4.0-kelpi.4).
     *
     * The port of `ghostty_surface_set_focus`, and deliberately separate from `focus()`/`blur()`,
     * which move the DOM caret. An embedder with several terminals on one page has exactly one
     * focused surface and the rest have to LOOK unfocused — in ghostty that means a steady hollow
     * cursor rather than a blinking filled one (`src/renderer/cursor.zig:59-60`) — and the host
     * app, not the DOM, is the authority on which pane that is: the caret may legitimately sit in
     * a rename field or a command palette while a pane still holds the app's focus, and a window
     * that loses OS focus unfocuses its surface without the DOM's `activeElement` changing at all
     * (`BaseTerminalController.syncFocusToSurfaceTree` gates on `window.isKeyWindow`).
     *
     * Safe before `open()`: the state is remembered and handed to the renderer when it is built.
     */
    setFocused(focused: boolean): void;
    /**
     * Follow a change of the display's scale (vendor 0.4.0-kelpi.27).
     *
     * The renderer reads `window.devicePixelRatio` when `open()` builds it, and sized the canvas
     * from that for the rest of its life. Moving the window between a 1x and a 2x display left the
     * text drawn at the old resolution and scaled by the compositor until the terminal was rebuilt
     * (a page reload). Noticing the change is the embedder's job, since one `matchMedia` watcher
     * can serve every terminal on the page; this resizes the canvas at the new ratio and paints one
     * full frame. Cell metrics are CSS pixels and do not change with the ratio, so unlike a font
     * change the grid stays as it is and the selection is kept.
     *
     * Before `open()` there is nothing to do: the renderer reads the live ratio when it is built.
     * While paint is suspended (`-kelpi.6`) the resize carries the frozen frame across and the
     * full frame comes when paint resumes.
     */
    setDevicePixelRatio(ratio: number): void;
    /**
     * Suspend or resume PAINTING (vendor 0.4.0-kelpi.6 — Nex §N24).
     *
     * Suspended, the render loop and the forced render inside `resize()` produce nothing and the
     * canvas keeps the last frame that was painted, carried across any resize that happens
     * meanwhile (`CanvasRenderer.resize`). Resuming forces one full render, so the first frame
     * after the suspension is a complete, current one rather than a partial dirty-row update.
     *
     * The embedder uses it to make "resize the grid" and "re-seed the grid from the authoritative
     * server-side snapshot" look like ONE step: a widening `ghostty_terminal_resize` can leave
     * cells in libghostty-vt's own storage that the VT never wrote (constant-stride runs of
     * increasing codepoints — non-text memory read as text), and every frame between the resize
     * and the re-seed would otherwise paint them. Suspending across that window means such a
     * frame is never produced. See `renderer.ts` `setPaintSuspended`.
     *
     * Safe before `open()`: the state is remembered and handed to the renderer when it is built.
     */
    setPaintSuspended(suspended: boolean): void;
    /** Is paint currently suspended? (`setPaintSuspended`) */
    isPaintSuspended(): boolean;
    /**
     * Load an addon
     */
    loadAddon(addon: ITerminalAddon): void;
    /**
     * Get the selected text as a string
     */
    getSelection(): string;
    /**
     * Check if there's an active selection
     */
    hasSelection(): boolean;
    /**
     * Clear the current selection
     */
    clearSelection(): void;
    /**
     * Select all text in the terminal
     */
    selectAll(): void;
    /**
     * Select text at specific column and row with length
     */
    select(column: number, row: number, length: number): void;
    /**
     * Select entire lines from start to end
     */
    selectLines(start: number, end: number): void;
    /**
     * Get selection position as buffer range
     */
    /**
     * Get the current viewport Y position.
     *
     * This is the number of lines scrolled back from the bottom of the
     * scrollback buffer. It may be fractional during smooth scrolling.
     */
    getViewportY(): number;
    getSelectionPosition(): IBufferRange | undefined;
    /**
     * Underline these cells as a link, in each cell's own foreground colour, until called with
     * `null` (or an empty list).
     *
     * For an embedder that decides what a link is itself (Kelpi asks its daemon, so the underline
     * matches what a click there would open) and has turned the built-in detection off with
     * `linkDetection: false`. Rows are viewport rows as painted, so an underline set while the
     * viewport is scrolled is on the history rows on screen. The terminal does not move it when
     * output arrives or the viewport scrolls: the embedder sets it again, or clears it.
     */
    setLinkUnderline(segments: readonly ILinkUnderlineSegment[] | null): void;
    /**
     * Highlight every occurrence of `needle` in the rows on screen, in the theme's
     * `searchBackground` / `searchForeground`, until called with `null`.
     *
     * The terminal finds the matches itself, at paint time, in exactly the rows it paints, so
     * the highlights follow the text through scrolling, output and resizes. It is a layer of its
     * own, not the selection: copy, a drag and the selection's own tracking are untouched, and a
     * selection over a match is drawn as the selection. A new needle or case flag (or `null`) also
     * drops the current match, which belonged to the needle it was counted for.
     */
    setSearchHighlight(query: ISearchHighlight | null): void;
    /**
     * Mark one match as the current one, in `searchSelected*` colours, or none (`null`).
     *
     * Stated from the BOTTOM of the buffer (`linesFromBottom` 1 is the last row; `col` and
     * `length` in UTF-16 units of that row's text), because an embedder that searched another
     * copy of the buffer agrees with this one about where the bottom is and about nothing else.
     * It is pinned to an absolute row NOW, so it stays on its text as output grows the buffer, and
     * it follows its row when trimmed history or a replay moves it (or ends, if the row is gone).
     *
     * Returns whether it was pinned: false when no highlight is set or the needle is not at that
     * spot in this buffer right now (a replay still arriving, output not parsed yet). Nothing is
     * painted then, and the embedder may try again once the buffer has caught up.
     */
    setSearchCurrent(match: ISearchCurrentMatch | null): boolean;
    /**
     * The highlights over the current viewport, as the next frame will paint them: one span per
     * row a match covers, viewport rows, end column inclusive. For diagnostics and tests.
     */
    getSearchHighlights(): ISearchHighlightSpan[];
    /**
     * Attach a custom keyboard event handler
     * Returns true to prevent default handling
     */
    attachCustomKeyEventHandler(customKeyEventHandler: (event: KeyboardEvent) => boolean): void;
    /**
     * Attach a custom wheel event handler (Phase 2)
     * Returns true to prevent default handling
     */
    attachCustomWheelEventHandler(customWheelEventHandler?: (event: WheelEvent) => boolean): void;
    /**
     * Register a custom link provider
     * Multiple providers can be registered to detect different types of links
     *
     * @example
     * ```typescript
     * term.registerLinkProvider({
     *   provideLinks(y, callback) {
     *     // Detect URLs, file paths, etc.
     *     callback(detectedLinks);
     *   }
     * });
     * ```
     */
    registerLinkProvider(provider: ILinkProvider): void;
    /**
     * Scroll viewport by a number of lines
     * @param amount Number of lines to scroll (positive = down, negative = up)
     */
    scrollLines(amount: number): void;
    /**
     * Scroll viewport by a number of pages
     * @param amount Number of pages to scroll (positive = down, negative = up)
     */
    scrollPages(amount: number): void;
    /**
     * Scroll viewport to the top of the scrollback buffer
     */
    scrollToTop(): void;
    /**
     * Keep the lines on screen where they are while `grown` lines were appended below them
     * (vendor 0.4.0-kelpi.11). Announced like any other move: the offset changed even though the
     * content did not, and a host mirroring the offset (a scrollbar, a touch scroller) must not
     * be left holding a stale one.
     */
    private pinViewportAcrossGrowth;
    /**
     * Scroll viewport to the bottom (current output)
     */
    scrollToBottom(): void;
    /**
     * Scroll viewport to a specific line in the buffer
     * @param line Line number (0 = top of scrollback, scrollbackLength = bottom)
     */
    scrollToLine(line: number): void;
    /**
     * Smoothly scroll to a target viewport position
     * @param targetY Target viewport Y position (in lines, can be fractional)
     */
    private smoothScrollTo;
    /**
     * Animation loop for smooth scrolling
     * Uses asymptotic approach - moves a fraction of remaining distance each frame
     */
    private animateScroll;
    /**
     * Dispose terminal and clean up resources
     */
    dispose(): void;
    /** Frames a wake renders before the loop stops: about 80 ms at 120 Hz. */
    private static readonly RENDER_TAIL_FRAMES;
    private static readonly WAKE_EVENTS;
    private static readonly RENDER_HEARTBEAT_MS;
    /**
     * vendor 0.4.0-kelpi.25: the loop runs ON DEMAND. Upstream chained `requestAnimationFrame`
     * unconditionally, so an idle terminal still woke the page, the GPU process and the window
     * server every display frame (120 Hz on ProMotion) — per open terminal. Now anything that
     * changes the next frame calls `requestRender()`: output (`writeInternal`), every renderer
     * setter and the blink timer (`setInvalidateListener`), scrolling and the scrollbar fade (the
     * `viewportY` / `scrollbarOpacity` accessors), selection changes, and pointer / key / IME
     * events on the element. A wake runs `RENDER_TAIL_FRAMES` frames, so state that settles over
     * a frame or two (the scrollbar strip restore, the search layer) still lands, then stops.
     */
    private requestRender;
    private renderLoopFrame;
    private startRenderLoop;
    private renderFrame;
    /**
     * Recompute the cursor cell's box and, if it moved or resized, move the IME onto it.
     *
     * Called once per rendered frame with the cursor the renderer just drew.
     */
    private syncImeCaret;
    /**
     * Set (or clear) the in-flight composition text.
     *
     * `''` is the cleared state — compositionend and blur both route here, so the preedit can
     * never outlive the composition that produced it.
     */
    private setPreedit;
    /**
     * Paint the preedit overlay at the cached caret box, or hide it when there is no
     * composition. Idempotent: safe to call on a caret move and on a text change alike.
     */
    private updatePreedit;
    /**
     * Get a line from native WASM scrollback buffer
     * Implements IScrollbackProvider
     */
    getScrollbackLine(offset: number): GhosttyCell[] | null;
    /**
     * Get scrollback length from native WASM
     * Implements IScrollbackProvider
     */
    getScrollbackLength(): number;
    /**
     * Clean up components (called on dispose or error)
     */
    private cleanupComponents;
    /**
     * Assert terminal is open (throw if not)
     */
    private assertOpen;
    /**
     * Handle mouse move for link hover detection and scrollbar dragging
     * Throttled to avoid blocking scroll events (except when dragging scrollbar)
     */
    private handleMouseMove;
    /**
     * Process mouse move for link detection (internal, called by throttled handler)
     */
    private processMouseMove;
    /**
     * Handle mouse leave to clear link hover
     */
    private handleMouseLeave;
    /**
     * Handle mouse click for link activation
     */
    private handleClick;
    /**
     * Handle wheel events for scrolling (Phase 2)
     */
    private handleWheel;
    /**
     * Handle mouse down for scrollbar interaction
     */
    private handleMouseDown;
    /**
     * Handle mouse up for scrollbar drag
     */
    private handleMouseUp;
    /**
     * Process scrollbar drag movement
     */
    private processScrollbarDrag;
    /**
     * Show scrollbar with fade-in and schedule auto-hide
     */
    private showScrollbar;
    /**
     * Hide scrollbar with fade-out
     */
    private hideScrollbar;
    /**
     * Fade in scrollbar
     */
    private fadeInScrollbar;
    /**
     * Fade out scrollbar
     */
    private fadeOutScrollbar;
    /**
     * Process any pending terminal responses and emit them via onData.
     *
     * This handles escape sequences that require the terminal to send a response
     * back to the PTY, such as:
     * - DSR 6 (cursor position): Shell sends \x1b[6n, terminal responds with \x1b[row;colR
     * - DSR 5 (operating status): Shell sends \x1b[5n, terminal responds with \x1b[0n
     *
     * Without this, shells like nushell that rely on cursor position queries
     * will hang waiting for a response that never comes.
     */
    private processTerminalResponses;
    /**
     * Check for title changes in written data (OSC sequences)
     * Simplified implementation - looks for OSC 0, 1, 2
     */
    private checkForTitleChange;
    /**
     * Query terminal mode state
     *
     * @param mode Mode number (e.g., 2004 for bracketed paste)
     * @param isAnsi True for ANSI modes, false for DEC modes (default: false)
     * @returns true if mode is enabled
     */
    getMode(mode: number, isAnsi?: boolean): boolean;
    /**
     * Check if bracketed paste mode is enabled
     */
    hasBracketedPaste(): boolean;
    /**
     * Check if focus event reporting is enabled
     */
    hasFocusEvents(): boolean;
    /**
     * Check if mouse tracking is enabled
     */
    hasMouseTracking(): boolean;
}

/**
 * Opaque terminal pointer (WASM memory address)
 */
export declare type TerminalHandle = number;

/**
 * URL Regex Provider
 *
 * Detects plain text URLs on a single line using regex.
 * Does not support multi-line URLs or file paths.
 *
 * Supported protocols:
 * - https://, http://
 * - mailto:
 * - ftp://, ssh://, git://
 * - tel:, magnet:
 * - gemini://, gopher://, news:
 */
export declare class UrlRegexProvider implements ILinkProvider {
    private terminal;
    /**
     * URL regex pattern
     * Matches common protocols followed by valid URL characters
     * Excludes file paths (no ./ or ../ or bare /)
     */
    private static readonly URL_REGEX;
    /**
     * Characters to strip from end of URLs
     * Common punctuation that's unlikely to be part of the URL
     */
    private static readonly TRAILING_PUNCTUATION;
    constructor(terminal: ITerminalForUrlProvider);
    /**
     * Provide all regex-detected URLs on the given row
     */
    provideLinks(y: number, callback: (links: ILink[] | undefined) => void): void;
    /**
     * Convert a buffer line to plain text string
     */
    private lineToText;
    dispose(): void;
}

export { }
