/**
 * Terminal - Main terminal emulator class
 *
 * Provides an xterm.js-compatible API wrapping Ghostty's WASM terminal emulator.
 *
 * Usage:
 * ```typescript
 * import { init, Terminal } from 'ghostty-web';
 *
 * await init();
 * const term = new Terminal();
 * term.open(document.getElementById('container'));
 * term.write('Hello, World!\n');
 * term.onData(data => console.log('User typed:', data));
 * ```
 */

import { BufferNamespace } from './buffer';
import { EventEmitter } from './event-emitter';
import type { Ghostty, GhosttyCell, GhosttyTerminal, GhosttyTerminalConfig } from './ghostty';
import { getGhostty } from './index';
import { InputHandler } from './input-handler';
import type {
  IBufferNamespace,
  IBufferRange,
  IDisposable,
  IEvent,
  IKeyEvent,
  ILinkUnderlineSegment,
  ITerminalAddon,
  ITerminalCore,
  ITerminalOptions,
  IUnicodeVersionProvider,
} from './interfaces';
import { LinkDetector } from './link-detector';
import { OSC8LinkProvider } from './providers/osc8-link-provider';
import { UrlRegexProvider } from './providers/url-regex-provider';
import { CanvasRenderer, DEFAULT_THEME } from './renderer';
import type {
  ISearchCurrentMatch,
  ISearchHighlight,
  ISearchHighlightSpan,
} from './search-highlight';
import { SelectionManager } from './selection-manager';
import type { ILink, ILinkProvider } from './types';

// ============================================================================
// Terminal Class
// ============================================================================

export class Terminal implements ITerminalCore {
  // Public properties (xterm.js compatibility)
  public cols: number;
  public rows: number;
  public element?: HTMLElement;
  public textarea?: HTMLTextAreaElement;

  // Buffer API (xterm.js compatibility)
  public readonly buffer: IBufferNamespace;

  // Unicode API (xterm.js compatibility)
  public readonly unicode: IUnicodeVersionProvider = {
    get activeVersion(): string {
      return '15.1'; // Ghostty supports Unicode 15.1
    },
  };

  // Options (public for xterm.js compatibility)
  public readonly options!: Required<ITerminalOptions>;

  // Components (created on open())
  private ghostty?: Ghostty;
  public wasmTerm?: GhosttyTerminal; // Made public for link providers
  public renderer?: CanvasRenderer; // Made public for FitAddon
  private inputHandler?: InputHandler;
  private selectionManager?: SelectionManager;
  private canvas?: HTMLCanvasElement;
  private compositionPreview?: HTMLDivElement;

  /**
   * Surface focus (vendor 0.4.0-kelpi.4) — see `setFocused`.
   *
   * Held on the Terminal as well as on the renderer because the renderer does not exist until
   * `open()`, and an embedder building a grid of panes sets each one's focus while they are
   * still being constructed. Defaults to `true`: upstream's behaviour for anyone who never
   * calls it.
   */
  private surfaceFocused = true;

  /**
   * Paint suspension (vendor 0.4.0-kelpi.6) — see `setPaintSuspended`.
   *
   * Held on the Terminal as well as on the renderer for the same reason `surfaceFocused` is:
   * the renderer does not exist until `open()`, and an embedder may suspend before then.
   */
  private paintSuspended = false;

  /**
   * The search highlight (vendor 0.4.0-kelpi.16): see `setSearchHighlight`. Held here as well for
   * the same reason as the two above: an embedder may set it before `open()` builds a renderer.
   */
  private searchHighlight: ISearchHighlight | null = null;
  // vendor 0.4.0-kelpi.18: the embedder's link underline (`setLinkUnderline`)
  private linkUnderline: ILinkUnderlineSegment[] | null = null;

  // ── Caret-anchored IME (vendor 0.4.0-kelpi.2) ───────────────────────────────
  // The cursor cell's box in the coordinate space the absolutely-positioned textarea and
  // preedit overlay share (their containing block == the canvas's offsetParent), so a canvas
  // that does not sit at the container's origin still anchors correctly. Cached so the render
  // loop can decide in four comparisons whether any DOM write is needed at all.
  private imeCaretLeft = -1;
  private imeCaretTop = -1;
  private imeCaretWidth = 0;
  private imeCaretHeight = 0;
  /** In-flight composition text; '' means no composition is active. */
  private imePreeditText = '';

  // Link detection system
  private linkDetector?: LinkDetector;
  private currentHoveredLink?: ILink;
  private mouseMoveThrottleTimeout?: number;
  private pendingMouseMove?: MouseEvent;

  // Event emitters
  private dataEmitter = new EventEmitter<string>();
  private resizeEmitter = new EventEmitter<{ cols: number; rows: number }>();
  private bellEmitter = new EventEmitter<void>();
  private selectionChangeEmitter = new EventEmitter<void>();
  private keyEmitter = new EventEmitter<IKeyEvent>();
  private titleChangeEmitter = new EventEmitter<string>();
  private scrollEmitter = new EventEmitter<number>();
  private renderEmitter = new EventEmitter<{ start: number; end: number }>();
  private cursorMoveEmitter = new EventEmitter<void>();
  // vendor 0.4.0-kelpi.16
  private searchHighlightEmitter = new EventEmitter<ISearchHighlightSpan[]>();
  // Public event accessors (xterm.js compatibility)
  public readonly onData: IEvent<string> = this.dataEmitter.event;
  public readonly onResize: IEvent<{ cols: number; rows: number }> = this.resizeEmitter.event;
  public readonly onBell: IEvent<void> = this.bellEmitter.event;
  public readonly onSelectionChange: IEvent<void> = this.selectionChangeEmitter.event;
  public readonly onKey: IEvent<IKeyEvent> = this.keyEmitter.event;
  public readonly onTitleChange: IEvent<string> = this.titleChangeEmitter.event;
  public readonly onScroll: IEvent<number> = this.scrollEmitter.event;
  public readonly onRender: IEvent<{ start: number; end: number }> = this.renderEmitter.event;
  public readonly onCursorMove: IEvent<void> = this.cursorMoveEmitter.event;
  /**
   * vendor 0.4.0-kelpi.16: fires after a frame whose search highlights differ from the frame
   * before (a new needle, a scroll, output that moved or added a match, the bar closing), with
   * that frame's spans. See `setSearchHighlight`.
   */
  public readonly onSearchHighlightChange: IEvent<ISearchHighlightSpan[]> =
    this.searchHighlightEmitter.event;

  // Lifecycle state
  private isOpen = false;
  private isDisposed = false;
  private animationFrameId?: number;
  /** Frames rendered since the last wake (vendor 0.4.0-kelpi.25, see `requestRender`). */
  private idleFrames = 0;
  private renderHeartbeat?: ReturnType<typeof setInterval>;

  // Addons
  private addons: ITerminalAddon[] = [];

  // Phase 1: Custom event handlers
  private customKeyEventHandler?: (event: KeyboardEvent) => boolean;

  // Phase 1: Title tracking
  private currentTitle: string = '';

  // Phase 2: Viewport and scrolling state
  // Top line of viewport in scrollback buffer (0 = at bottom, can be fractional during smooth
  // scroll). An accessor since vendor 0.4.0-kelpi.25 so every scroll path wakes the render loop.
  private _viewportY: number = 0;
  public get viewportY(): number {
    return this._viewportY;
  }
  public set viewportY(value: number) {
    this._viewportY = value;
    this.requestRender();
  }
  private targetViewportY: number = 0; // Target viewport position for smooth scrolling
  private scrollAnimationStartTime?: number;
  private scrollAnimationStartY?: number;
  private scrollAnimationFrame?: number;
  private customWheelEventHandler?: (event: WheelEvent) => boolean;
  private lastCursorY: number = 0; // Track cursor position for onCursorMove

  // Scrollbar interaction state
  private isDraggingScrollbar: boolean = false;
  private scrollbarDragStart: number | null = null;
  private scrollbarDragStartViewportY: number = 0;

  // Scrollbar visibility/auto-hide state
  private scrollbarVisible: boolean = false;
  // An accessor for the same reason as `viewportY`: the fade must reach the loop.
  private _scrollbarOpacity: number = 0;
  private get scrollbarOpacity(): number {
    return this._scrollbarOpacity;
  }
  private set scrollbarOpacity(value: number) {
    this._scrollbarOpacity = value;
    this.requestRender();
  }
  private scrollbarHideTimeout?: number;
  private readonly SCROLLBAR_HIDE_DELAY_MS = 1500; // Hide after 1.5 seconds
  private readonly SCROLLBAR_FADE_DURATION_MS = 200; // 200ms fade animation

  constructor(options: ITerminalOptions = {}) {
    // Use provided Ghostty instance (for test isolation) or get module-level instance
    this.ghostty = options.ghostty ?? getGhostty();

    // Create base options object with all defaults (excluding ghostty)
    const baseOptions = {
      cols: options.cols ?? 80,
      rows: options.rows ?? 24,
      cursorBlink: options.cursorBlink ?? false,
      cursorStyle: options.cursorStyle ?? 'block',
      theme: options.theme ?? {},
      scrollback: options.scrollback ?? 10000,
      fontSize: options.fontSize ?? 15,
      fontFamily: options.fontFamily ?? 'monospace',
      cellHeightAdjust: options.cellHeightAdjust ?? 0,
      allowTransparency: options.allowTransparency ?? false,
      convertEol: options.convertEol ?? false,
      disableStdin: options.disableStdin ?? false,
      smoothScrollDuration: options.smoothScrollDuration ?? 100, // Default: 100ms smooth scroll
      scrollOnUserInput: options.scrollOnUserInput ?? true, // vendor 0.4.0-kelpi.11
      linkDetection: options.linkDetection ?? true, // vendor 0.4.0-kelpi.18
      copyOnSelect: options.copyOnSelect ?? true, // vendor 0.4.0-kelpi.21
    };

    // Wrap in Proxy to intercept runtime changes (xterm.js compatibility)
    (this.options as any) = new Proxy(baseOptions, {
      set: (target: any, prop: string, value: any) => {
        const oldValue = target[prop];
        target[prop] = value;

        // Apply runtime changes if terminal is open
        if (this.isOpen) {
          this.handleOptionChange(prop, value, oldValue);
        }

        return true;
      },
    });

    this.cols = this.options.cols;
    this.rows = this.options.rows;

    // Initialize buffer API
    this.buffer = new BufferNamespace(this);
  }

  // ==========================================================================
  // Option Change Handling (for mutable options)
  // ==========================================================================

  /**
   * Handle runtime option changes (called when options are modified after terminal is open)
   * This enables xterm.js compatibility where options can be changed at runtime
   */
  private handleOptionChange(key: string, newValue: any, oldValue: any): void {
    if (newValue === oldValue) return;

    switch (key) {
      case 'disableStdin':
        // Input handler already checks this.options.disableStdin dynamically
        // No action needed
        break;

      case 'copyOnSelect':
        // vendor 0.4.0-kelpi.21: SelectionManager reads this.options.copyOnSelect at every copy
        // No action needed
        break;

      case 'cursorBlink':
      case 'cursorStyle':
        if (this.renderer) {
          this.renderer.setCursorStyle(this.options.cursorStyle);
          this.renderer.setCursorBlink(this.options.cursorBlink);
        }
        break;

      case 'theme':
        if (this.renderer) {
          console.warn('ghostty-web: theme changes after open() are not yet fully supported');
        }
        break;

      case 'fontSize':
        if (this.renderer) {
          this.renderer.setFontSize(this.options.fontSize);
          this.handleFontChange();
        }
        break;

      case 'cellHeightAdjust':
        // vendor 0.4.0-kelpi.26: a taller or shorter cell moves every pixel position
        if (this.renderer) {
          this.renderer.setCellHeightAdjust(this.options.cellHeightAdjust);
          this.handleFontChange();
        }
        break;

      case 'fontFamily':
        if (this.renderer) {
          this.renderer.setFontFamily(this.options.fontFamily);
          this.handleFontChange();
        }
        break;

      case 'cols':
      case 'rows':
        // Redirect to resize method
        this.resize(this.options.cols, this.options.rows);
        break;
    }
  }

  /** Refresh metrics and canvas geometry after a font loads without an option change. */
  public refreshMetrics(): void {
    const renderer = this.renderer;
    if (!renderer) return;
    const previous = renderer.getMetrics();
    renderer.remeasureFont();
    const current = renderer.getMetrics();
    if (previous.width !== current.width || previous.height !== current.height ||
        previous.baseline !== current.baseline) {
      this.handleFontChange();
    }
  }

  /**
   * Handle font changes (fontSize or fontFamily)
   * Updates canvas size to match new font metrics and forces a full re-render
   */
  private handleFontChange(): void {
    if (!this.renderer || !this.wasmTerm || !this.canvas) return;

    // Clear any active selection since pixel positions have changed
    if (this.selectionManager) {
      this.selectionManager.clearSelection();
    }

    // Resize canvas to match new font metrics.
    //
    // vendor 0.4.0-kelpi.26: `renderer.resize()` is the ONLY thing that sizes the canvas here.
    // Upstream then assigned `canvas.width`/`height` again in CSS pixels, which wipes the canvas
    // and drops the device-pixel-ratio scaling `renderer.resize()` just applied. The forced render
    // below repairs that, but while paint is suspended (`-kelpi.6`) that render returns at once,
    // so the frozen frame was replaced by a blank, half-resolution canvas until paint resumed.
    // `resize()` above guards the same block for the same reason.
    this.renderer.resize(this.cols, this.rows);

    // Force full re-render with new font (a no-op while suspended)
    this.renderer.render(this.wasmTerm, true, this.viewportY, this);
  }

  /**
   * Parse a CSS color string to 0xRRGGBB format.
   * Returns 0 if the color is undefined or invalid.
   */
  private parseColorToHex(color?: string): number {
    if (!color) return 0;

    // Handle hex colors (#RGB, #RRGGBB)
    if (color.startsWith('#')) {
      let hex = color.slice(1);
      if (hex.length === 3) {
        hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
      }
      const value = Number.parseInt(hex, 16);
      return Number.isNaN(value) ? 0 : value;
    }

    // Handle rgb(r, g, b) format
    const match = color.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
    if (match) {
      const r = Number.parseInt(match[1], 10);
      const g = Number.parseInt(match[2], 10);
      const b = Number.parseInt(match[3], 10);
      return (r << 16) | (g << 8) | b;
    }

    return 0;
  }

  /**
   * Convert terminal options to WASM terminal config.
   */
  private buildWasmConfig(): GhosttyTerminalConfig | undefined {
    const theme = this.options.theme;
    const scrollback = this.options.scrollback;

    // If no theme and default scrollback, use defaults
    if (!theme && scrollback === 10000) {
      return undefined;
    }

    // Build palette array from theme colors
    // Order: black, red, green, yellow, blue, magenta, cyan, white,
    //        brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite
    const palette: number[] = [
      this.parseColorToHex(theme?.black),
      this.parseColorToHex(theme?.red),
      this.parseColorToHex(theme?.green),
      this.parseColorToHex(theme?.yellow),
      this.parseColorToHex(theme?.blue),
      this.parseColorToHex(theme?.magenta),
      this.parseColorToHex(theme?.cyan),
      this.parseColorToHex(theme?.white),
      this.parseColorToHex(theme?.brightBlack),
      this.parseColorToHex(theme?.brightRed),
      this.parseColorToHex(theme?.brightGreen),
      this.parseColorToHex(theme?.brightYellow),
      this.parseColorToHex(theme?.brightBlue),
      this.parseColorToHex(theme?.brightMagenta),
      this.parseColorToHex(theme?.brightCyan),
      this.parseColorToHex(theme?.brightWhite),
    ];

    return {
      scrollbackLimit: scrollback,
      fgColor: this.parseColorToHex(theme?.foreground),
      bgColor: this.parseColorToHex(theme?.background),
      cursorColor: this.parseColorToHex(theme?.cursor),
      palette,
    };
  }

  // ==========================================================================
  // Lifecycle Methods
  // ==========================================================================

  /**
   * Open terminal in a parent element
   *
   * Initializes all components and starts rendering.
   * Requires a pre-loaded Ghostty instance passed to the constructor.
   */
  open(parent: HTMLElement): void {
    if (this.isOpen) {
      throw new Error('Terminal is already open');
    }
    if (this.isDisposed) {
      throw new Error('Terminal has been disposed');
    }

    // Store parent element
    this.element = parent;
    this.isOpen = true;

    try {
      // Set tabindex="-1" on parent so it's not focusable via click/tab.
      // We want all focus to go to the hidden textarea for proper IME handling.
      // The textarea will handle keyboard input and composition events.
      parent.setAttribute('tabindex', '-1');

// Note: We intentionally do NOT set contenteditable on the parent container.
      // Setting contenteditable causes IME (Korean, Chinese, Japanese) input to be
      // inserted directly into the container as text nodes, bypassing our textarea.
      // Instead, we use the hidden textarea for all keyboard/IME input.
      // (vendor 0.4.0-kelpi.1: v0.4.0's beforeinput preventDefault on the parent is also
      // dropped with it, matching upstream PR #120.)

      // Add accessibility attributes for screen readers and extensions
      parent.setAttribute('role', 'textbox');
      parent.setAttribute('aria-label', 'Terminal input');
      parent.setAttribute('aria-multiline', 'true');

      // Create WASM terminal with current dimensions and config
      const config = this.buildWasmConfig();
      this.wasmTerm = this.ghostty!.createTerminal(this.cols, this.rows, config);

      // Create canvas element
      this.canvas = document.createElement('canvas');
      this.canvas.style.display = 'block';
      parent.appendChild(this.canvas);

      // Create hidden textarea for keyboard input (must be inside parent for event bubbling)
      this.textarea = document.createElement('textarea');
      this.textarea.setAttribute('autocorrect', 'off');
      this.textarea.setAttribute('autocapitalize', 'off');
      this.textarea.setAttribute('spellcheck', 'false');
      this.textarea.setAttribute('tabindex', '0'); // Allow focus for mobile keyboard
      this.textarea.setAttribute('aria-label', 'Terminal input');
      this.textarea.setAttribute('data-ime-caret', ''); // vendor 0.4.0-kelpi.2: the caret proxy
      // Use clip-path to completely hide the textarea and its caret
      this.textarea.style.position = 'absolute';
      this.textarea.style.left = '0';
      this.textarea.style.top = '0';
      this.textarea.style.width = '1px';
      this.textarea.style.height = '1px';
      this.textarea.style.padding = '0';
      this.textarea.style.border = 'none';
      this.textarea.style.margin = '0';
      this.textarea.style.opacity = '0';
      this.textarea.style.clipPath = 'inset(50%)'; // Clip everything including caret
      this.textarea.style.overflow = 'hidden';
      this.textarea.style.whiteSpace = 'nowrap';
      this.textarea.style.resize = 'none';
      // vendor 0.4.0-kelpi.2 (caret-anchored IME): the textarea is moved onto the cursor cell
      // every frame (see syncImeCaret), which puts it under the mouse whenever the pointer is
      // over the caret. It must never take a hit-test off the canvas — selection drags start
      // there. Focus is routed programmatically (canvas mousedown → textarea.focus()), so
      // making it pointer-transparent costs nothing.
      this.textarea.style.pointerEvents = 'none';
      parent.appendChild(this.textarea);

      // Create the preedit overlay for IME input (Korean, Chinese, Japanese).
      //
      // vendor 0.4.0-kelpi.2: PR #120 drew this as a chip pinned to `top:4px; right:4px` of the
      // container — the in-flight text was legible but nowhere near the caret, so a composing
      // user read their own typing at the far corner of the pane. This is now marked text at
      // the cursor cell: terminal font, cell-tall, painted over the cells it will occupy, with
      // the thick underline macOS draws under uncommitted text. Position is applied by
      // updatePreedit() from the same caret geometry the textarea uses, so the two can never
      // point at different cells.
      this.compositionPreview = document.createElement('div');
      this.compositionPreview.setAttribute('data-ime-preedit', '');
      this.compositionPreview.setAttribute('aria-live', 'polite');
      this.compositionPreview.style.position = 'absolute';
      this.compositionPreview.style.left = '0';
      this.compositionPreview.style.top = '0';
      // `auto`, explicitly: an embedder stylesheet that sizes the container's children (Nex
      // stretches `[data-terminal-host] > *` to 100%) would otherwise stretch the preedit into
      // a full-pane block and its measured origin would stop meaning "the caret".
      this.compositionPreview.style.width = 'auto';
      this.compositionPreview.style.height = 'auto';
      this.compositionPreview.style.padding = '0';
      this.compositionPreview.style.margin = '0';
      this.compositionPreview.style.whiteSpace = 'pre';
      this.compositionPreview.style.pointerEvents = 'none';
      this.compositionPreview.style.display = 'none';
      this.compositionPreview.style.zIndex = '1000';
      parent.appendChild(this.compositionPreview);

      // Composition lifecycle → preedit text. `compositionend` ALWAYS clears, whether the IME
      // committed or the user cancelled, and so does a blur: a preedit that outlives its
      // composition is worse than no preedit at all, because it lies about the cell.
      this.textarea.addEventListener('compositionstart', (e: CompositionEvent) => {
        this.setPreedit(e.data ?? '');
      });
      this.textarea.addEventListener('compositionupdate', (e: CompositionEvent) => {
        this.setPreedit(e.data ?? '');
      });
      this.textarea.addEventListener('compositionend', () => {
        this.setPreedit('');
      });
      this.textarea.addEventListener('blur', () => {
        this.setPreedit('');
      });

      // Focus never owns the embedder's scroll position (vendor 0.4.0-kelpi.15, #178).
      // A mirrored canvas can be panned away from the terminal cursor; revealing the hidden
      // textarea here would move it back before selection resolves the pointer's cell.
      // preventScroll keeps the same caret/keyboard behavior without moving any ancestor.
      // Focus textarea on interaction - preventDefault before focus
      const textarea = this.textarea;
      // Desktop: mousedown on canvas
      this.canvas.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        textarea.focus({ preventScroll: true });
      });
      // Mobile: touchend with preventDefault to suppress iOS caret
      this.canvas.addEventListener('touchend', (ev) => {
        ev.preventDefault();
        textarea.focus({ preventScroll: true });
      });
      // Redirect focus from parent container to textarea
      // This ensures IME composition events always go to the textarea
      parent.addEventListener('mousedown', (ev) => {
        if (ev.target === parent) {
          ev.preventDefault();
          textarea.focus({ preventScroll: true });
        }
      });
      parent.addEventListener('focus', () => {
        textarea.focus({ preventScroll: true });
      });

      // Create renderer
      this.renderer = new CanvasRenderer(this.canvas, {
        fontSize: this.options.fontSize,
        fontFamily: this.options.fontFamily,
        cellHeightAdjust: this.options.cellHeightAdjust,
        cursorStyle: this.options.cursorStyle,
        cursorBlink: this.options.cursorBlink,
        theme: this.options.theme,
        // `ITerminalOptions.allowTransparency` reached `this.options` and stopped there: the
        // renderer never received it, so the default background was always painted opaque and
        // an embedder's translucent fill behind the canvas could never show through. Handing
        // it over is what makes the option mean something — see
        // `RendererOptions.allowTransparency` in `renderer.ts`.
        allowTransparency: this.options.allowTransparency,
        // vendor 0.4.0-kelpi.4: a pane whose focus was set before it opened must not come up
        // blinking as if it had the caret. See `setFocused`.
        focused: this.surfaceFocused,
      });
      // vendor 0.4.0-kelpi.6: carry a suspension asked for before `open()` onto the renderer that
      // is only now being built. See `setPaintSuspended`.
      if (this.paintSuspended) this.renderer.setPaintSuspended(true);
      // vendor 0.4.0-kelpi.16: and a search highlight. See `setSearchHighlight`.
      if (this.searchHighlight) this.renderer.setSearchHighlight(this.searchHighlight);
      // vendor 0.4.0-kelpi.18: and a link underline. See `setLinkUnderline`.
      if (this.linkUnderline) this.renderer.setLinkUnderline(this.linkUnderline);
      this.renderer.setSearchHighlightListener((spans) => {
        this.searchHighlightEmitter.fire(spans.map((span) => ({ ...span })));
      });
      /**
       * vendor 0.4.0-kelpi.7 (Nex §N18): tell the renderer which default colours the WASM terminal
       * a few lines above was BUILT with.
       *
       * `ghostty_terminal_new_with_config` takes `bg_color`/`fg_color` once and there is no
       * export that moves them, so every cell the VT has not explicitly coloured reports those
       * two components for the life of the terminal — including after `setTheme`. Handing them
       * over is what lets the renderer recognise a default cell and paint it in the LIVE theme
       * instead of the one the terminal was born with; without it a live `theme =` change
       * repaints everything around the cells and leaves the cells themselves stale.
       *
       * Passed only where the theme actually named the colour, so this stays exactly the numbers
       * `buildWasmConfig` handed the wasm: with no config (upstream's default terminal) or a
       * theme that names neither, nothing is declared and the renderer keeps upstream's
       * `(0, 0, 0)` rule as its only default test.
       */
      const themeColors = this.options.theme;
      this.renderer.setTerminalDefaultColors(
        config !== undefined && themeColors?.background !== undefined ? (config.bgColor ?? null) : null,
        config !== undefined && themeColors?.foreground !== undefined ? (config.fgColor ?? null) : null
      );

      // Size canvas to terminal dimensions (use renderer.resize for proper DPI scaling)
      this.renderer.resize(this.cols, this.rows);

      // Create input handler
      this.inputHandler = new InputHandler(
        this.ghostty!,
        parent,
        (data: string) => {
          // Check if stdin is disabled
          if (this.options.disableStdin) {
            return;
          }
          // vendor 0.4.0-kelpi.11: a keystroke brings the current output back into view
          // (Ghostty's default; xterm.js's `scrollOnUserInput`). Mouse reports do not come
          // this way — the host sends those on its own path — so this is keys and paste.
          if (this.options.scrollOnUserInput !== false) {
            this.scrollToBottom();
          }
          // Input handler fires data events
          this.dataEmitter.fire(data);
        },
        () => {
          // Input handler can also fire bell
          this.bellEmitter.fire();
        },
        (keyEvent: IKeyEvent) => {
          // Forward key events
          this.keyEmitter.fire(keyEvent);
        },
        this.customKeyEventHandler,
        (mode: number) => {
          // Query terminal mode state (e.g., mode 1 for application cursor mode)
          return this.wasmTerm?.getMode(mode, false) ?? false;
        },
        this.textarea // vendor 0.4.0-kelpi.1: PR #120 composition target bridge
      );

      // Create selection manager (pass textarea for context menu positioning)
      this.selectionManager = new SelectionManager(
        this,
        this.renderer,
        this.wasmTerm,
        this.textarea
      );

      // Connect selection manager to renderer
      this.renderer.setSelectionManager(this.selectionManager);

      // Forward selection change events
      this.selectionManager.onSelectionChange(() => {
        this.requestRender();
        this.selectionChangeEmitter.fire();
      });

      // Setup paste event handler on textarea
      this.textarea.addEventListener('paste', (e: ClipboardEvent) => {
        e.preventDefault();
        e.stopPropagation(); // Prevent event from bubbling to parent (InputHandler)
        const text = e.clipboardData?.getData('text');
        if (text) {
          // Use the paste() method which will handle bracketed paste mode in the future
          this.paste(text);
        }
      });

      // Initialize link detection system. vendor 0.4.0-kelpi.18: only when the embedder has not
      // turned it off (`linkDetection: false`). With no detector the mouse handlers below do no
      // link work at all: no hover underline, no pointer cursor, no Ctrl/Cmd-click opening.
      // The scrollbar, which shares those handlers, is unaffected.
      if (this.options.linkDetection) {
        this.linkDetector = new LinkDetector(this);

        // Register link providers
        // OSC8 first (explicit hyperlinks take precedence)
        this.linkDetector.registerProvider(new OSC8LinkProvider(this));
        // URL regex second (fallback for plain text URLs)
        this.linkDetector.registerProvider(new UrlRegexProvider(this));
      }

      // Setup mouse event handling for links and scrollbar
      // Use capture phase to intercept scrollbar clicks before SelectionManager
      parent.addEventListener('mousedown', this.handleMouseDown, { capture: true });
      parent.addEventListener('mousemove', this.handleMouseMove);
      parent.addEventListener('mouseleave', this.handleMouseLeave);
      parent.addEventListener('click', this.handleClick);

      // Setup document-level mouseup for scrollbar drag (so drag works even outside canvas)
      document.addEventListener('mouseup', this.handleMouseUp);

      // Setup wheel event handling for scrolling (Phase 2)
      // Use capture phase to ensure we get the event before browser scrolling
      parent.addEventListener('wheel', this.handleWheel, { passive: false, capture: true });

      // Render initial blank screen (force full redraw)
      this.renderer.render(this.wasmTerm, true, this.viewportY, this, this.scrollbarOpacity);

      // Start render loop
      this.startRenderLoop();

      // Focus input (auto-focus so user can start typing immediately)
      this.focus();
    } catch (error) {
      // Clean up on error
      this.isOpen = false;
      this.cleanupComponents();
      throw new Error(`Failed to open terminal: ${error}`);
    }
  }

  /**
   * Write data to terminal
   */
  write(data: string | Uint8Array, callback?: () => void): void {
    this.assertOpen();

    // Handle convertEol option
    if (this.options.convertEol && typeof data === 'string') {
      data = data.replace(/\n/g, '\r\n');
    }

    this.writeInternal(data, callback);
  }

  /**
   * Internal write implementation (extracted from write())
   */
  private writeInternal(data: string | Uint8Array, callback?: () => void): void {
    // Preserve selection through native tracked pins: absolute JS row indices become
    // stale when a full history page is trimmed, even if the selected text survives.
    const trackedSelection = this.selectionManager?.trackSelectionForWrite();

    // vendor 0.4.0-kelpi.11: measured only while scrolled up, so the at-bottom hot path pays
    // nothing. See the pin below.
    const scrollbackBefore = this.viewportY !== 0 ? this.wasmTerm!.getScrollbackLength() : 0;

    // Write directly to WASM terminal (handles VT parsing internally)
    try {
      this.wasmTerm!.write(data);
    } finally {
      if (trackedSelection) this.selectionManager!.restoreSelectionAfterWrite();
    }

    // Process any responses generated by the terminal (e.g., DSR cursor position)
    // These need to be sent back to the PTY via onData
    this.processTerminalResponses();

    // Check for bell character (BEL, \x07)
    // WASM doesn't expose bell events, so we detect it in the data stream
    if (typeof data === 'string' && data.includes('\x07')) {
      this.bellEmitter.fire();
    } else if (data instanceof Uint8Array && data.includes(0x07)) {
      this.bellEmitter.fire();
    }

    // Invalidate link cache (content changed)
    this.linkDetector?.invalidateCache();

    // vendor 0.4.0-kelpi.11: output never moves a scrolled viewport.
    //
    // Upstream snapped to the bottom here on every write while scrolled up ("xterm.js
    // behavior" — it is not: xterm.js stays at the bottom only if it was already there, and
    // native Ghostty never moves a scrolled viewport on output at all). Against a TUI that
    // repaints its status line several times a second — a running codex session — every
    // repaint yanked the viewport down, and the smooth-scroll animation still heading for the
    // user's wheel target pulled it back up: the up/down jitter that only stopped once the
    // target itself was the bottom.
    //
    // `viewportY` counts lines UP FROM THE BOTTOM, so holding it constant while scrollback
    // grows would let the text drift upward under the reader. The pin shifts the offset (and a
    // running animation's target) by the growth instead, so the lines on screen stay the lines
    // on screen — Ghostty's own rule. The one thing this cannot see is growth past the
    // scrollback cap, where the length stops moving while lines still roll off the top; the
    // WASM exposes no counter for it, so under very heavy output at the cap the pin drifts by
    // those lines. Typing scrolls to the bottom (`scrollOnUserInput`), as Ghostty does.
    if (this.viewportY !== 0) {
      const grown = this.wasmTerm!.getScrollbackLength() - scrollbackBefore;
      if (grown > 0) this.pinViewportAcrossGrowth(grown);
    }

    // Check for title changes (OSC 0, 1, 2 sequences)
    // This is a simplified implementation - Ghostty WASM may provide this
    if (typeof data === 'string' && data.includes('\x1b]')) {
      this.checkForTitleChange(data);
    }

    // Call callback if provided
    if (callback) {
      // Queue callback after next render
      requestAnimationFrame(callback);
    }

    // Render will happen on next animation frame
    this.requestRender();
  }

  /**
   * Write data with newline
   */
  writeln(data: string | Uint8Array, callback?: () => void): void {
    if (typeof data === 'string') {
      this.write(data + '\r\n', callback);
    } else {
      // Append \r\n to Uint8Array
      const newData = new Uint8Array(data.length + 2);
      newData.set(data);
      newData[data.length] = 0x0d; // \r
      newData[data.length + 1] = 0x0a; // \n
      this.write(newData, callback);
    }
  }

  /**
   * Paste text into terminal (triggers bracketed paste if supported)
   */
  paste(data: string): void {
    this.assertOpen();

    // Don't paste if stdin is disabled
    if (this.options.disableStdin) {
      return;
    }

    // Check if terminal has bracketed paste mode enabled
    if (this.wasmTerm!.hasBracketedPaste()) {
      // Wrap with bracketed paste sequences (DEC mode 2004)
      this.dataEmitter.fire('\x1b[200~' + data + '\x1b[201~');
    } else {
      // Send data directly
      this.dataEmitter.fire(data);
    }
  }

  /**
   * Input data into terminal (as if typed by user)
   *
   * @param data - Data to input
   * @param wasUserInput - If true, triggers onData event (default: false for compat with some apps)
   */
  input(data: string, wasUserInput: boolean = false): void {
    this.assertOpen();

    // Don't input if stdin is disabled
    if (this.options.disableStdin) {
      return;
    }

    if (wasUserInput) {
      // Trigger onData event as if user typed it
      this.dataEmitter.fire(data);
    } else {
      // Just write to terminal without triggering onData
      this.write(data);
    }
  }

  /**
   * Resize terminal
   */
  resize(cols: number, rows: number): void {
    this.assertOpen();

    if (cols === this.cols && rows === this.rows) {
      return; // No change
    }

    // Update dimensions
    this.cols = cols;
    this.rows = rows;

    // Resize WASM terminal
    this.wasmTerm!.resize(cols, rows);

    // Resize renderer
    this.renderer!.resize(cols, rows);

    /**
     * vendor 0.4.0-kelpi.6 (§N24): while paint is suspended, `renderer.resize()` above is the
     * ONLY thing allowed to touch the canvas.
     *
     * The block below re-assigns `canvas.width`/`height` in CSS pixels, which (a) wipes the
     * canvas — and while suspended it is holding the frozen last good frame — and (b) drops the
     * device-pixel-ratio scaling `renderer.resize()` just applied. Unsuspended that is harmless
     * because the forced render at the bottom notices the mismatch and re-sizes properly; with
     * the render suppressed there is nothing to notice it, so the canvas would sit at half
     * resolution for the whole suspension.
     */
    if (!this.paintSuspended) {
      // Update canvas dimensions
      const metrics = this.renderer!.getMetrics();
      this.canvas!.width = metrics.width * cols;
      this.canvas!.height = metrics.height * rows;
      this.canvas!.style.width = `${metrics.width * cols}px`;
      this.canvas!.style.height = `${metrics.height * rows}px`;
    }

    // Fire resize event
    this.resizeEmitter.fire({ cols, rows });

    // Force full render (no-op while suspended — `CanvasRenderer.render` returns immediately)
    this.renderer!.render(this.wasmTerm!, true, this.viewportY, this);
  }

  /**
   * Clear terminal screen
   */
  clear(): void {
    this.assertOpen();
    // Send ANSI clear screen and cursor home sequences
    this.wasmTerm!.write('\x1b[2J\x1b[H');
    this.requestRender();
  }

  /**
   * Reset terminal state
   */
  reset(): void {
    this.assertOpen();

    // Free old WASM terminal and create new one
    if (this.wasmTerm) {
      this.wasmTerm.free();
    }
    const config = this.buildWasmConfig();
    this.wasmTerm = this.ghostty!.createTerminal(this.cols, this.rows, config);

    // Clear renderer
    this.renderer!.clear();

    // Reset title
    this.currentTitle = '';
  }

  /** Reset the VT for a host-provided snapshot without replacing DOM or selection readers. */
  resetForReplay(): boolean {
    this.assertOpen();
    if (!this.wasmTerm!.resetForReplay()) return false;
    this.selectionManager?.clearSelection();
    this.scrollToBottom();
    this.targetViewportY = 0;
    if (this.scrollAnimationFrame !== undefined) cancelAnimationFrame(this.scrollAnimationFrame);
    this.scrollAnimationFrame = undefined;
    this.scrollAnimationStartTime = undefined;
    this.scrollAnimationStartY = undefined;
    this.linkDetector?.invalidateCache();
    this.currentTitle = '';
    this.requestRender();
    return true;
  }

  /**
   * Focus terminal input
   */
  focus(): void {
    if (this.isOpen) {
      // Focus the textarea for keyboard/IME input.
      // The textarea is the actual input element that receives keyboard events
      // and IME composition events. Focusing the container doesn't work for IME
      // because composition events fire on the focused element.
      const target = this.textarea || this.element;
      if (target) {
        target.focus({ preventScroll: true });

        // Also schedule a delayed focus as backup to ensure it sticks
        // (some browsers may need this if DOM isn't fully settled)
        setTimeout(() => {
          target?.focus({ preventScroll: true });
        }, 0);
      }
    }
  }

  /**
   * Blur terminal (remove focus)
   */
  blur(): void {
    if (this.isOpen && this.element) {
      this.element.blur();
    }
  }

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
  setFocused(focused: boolean): void {
    this.surfaceFocused = focused;
    this.renderer?.setFocused(focused);
  }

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
  setDevicePixelRatio(ratio: number): void {
    const renderer = this.renderer;
    if (!renderer || !renderer.setDevicePixelRatio(ratio)) return;
    if (!this.isOpen || !this.wasmTerm) return;
    renderer.resize(this.cols, this.rows);
    renderer.render(this.wasmTerm, true, this.viewportY, this, this.scrollbarOpacity);
  }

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
  setPaintSuspended(suspended: boolean): void {
    if (this.paintSuspended === suspended) return;
    this.paintSuspended = suspended;
    const renderer = this.renderer;
    if (!renderer) return;
    renderer.setPaintSuspended(suspended);
    if (suspended || !this.isOpen || !this.wasmTerm) return;
    // Resume with a FULL frame: dirty tracking was left untouched while suspended, so an
    // incremental pass could leave rows that changed during the window unpainted.
    renderer.render(this.wasmTerm, true, this.viewportY, this);
  }

  /** Is paint currently suspended? (`setPaintSuspended`) */
  isPaintSuspended(): boolean {
    return this.paintSuspended;
  }

  /**
   * Load an addon
   */
  loadAddon(addon: ITerminalAddon): void {
    addon.activate(this);
    this.addons.push(addon);
  }

  // ==========================================================================
  // Selection API (xterm.js compatible)
  // ==========================================================================

  /**
   * Get the selected text as a string
   */
  public getSelection(): string {
    return this.selectionManager?.getSelection() || '';
  }

  /**
   * Check if there's an active selection
   */
  public hasSelection(): boolean {
    return this.selectionManager?.hasSelection() || false;
  }

  /**
   * Clear the current selection
   */
  public clearSelection(): void {
    this.selectionManager?.clearSelection();
  }

  /**
   * Select all text in the terminal
   */
  public selectAll(): void {
    this.selectionManager?.selectAll();
  }

  /**
   * Select text at specific column and row with length
   */
  public select(column: number, row: number, length: number): void {
    this.selectionManager?.select(column, row, length);
  }

  /**
   * Select entire lines from start to end
   */
  public selectLines(start: number, end: number): void {
    this.selectionManager?.selectLines(start, end);
  }

  /**
   * Get selection position as buffer range
   */
  /**
   * Get the current viewport Y position.
   *
   * This is the number of lines scrolled back from the bottom of the
   * scrollback buffer. It may be fractional during smooth scrolling.
   */
  public getViewportY(): number {
    return this.viewportY;
  }

  public getSelectionPosition(): IBufferRange | undefined {
    return this.selectionManager?.getSelectionPosition();
  }

  // ==========================================================================
  // Link underline (vendor 0.4.0-kelpi.18)
  // ==========================================================================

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
  public setLinkUnderline(segments: readonly ILinkUnderlineSegment[] | null): void {
    this.linkUnderline =
      segments === null || segments.length === 0
        ? null
        : segments.map((segment) => ({ row: segment.row, col: segment.col, width: segment.width }));
    this.renderer?.setLinkUnderline(this.linkUnderline);
  }

  // ==========================================================================
  // Search highlight (vendor 0.4.0-kelpi.16)
  // ==========================================================================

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
  public setSearchHighlight(query: ISearchHighlight | null): void {
    this.searchHighlight =
      query === null ? null : { needle: query.needle, caseSensitive: query.caseSensitive === true };
    this.renderer?.setSearchHighlight(this.searchHighlight);
  }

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
  public setSearchCurrent(match: ISearchCurrentMatch | null): boolean {
    if (!this.renderer || !this.wasmTerm) return false;
    return this.renderer.setSearchCurrent(match, this.wasmTerm, this);
  }

  /**
   * The highlights over the current viewport, as the next frame will paint them: one span per
   * row a match covers, viewport rows, end column inclusive. For diagnostics and tests.
   */
  public getSearchHighlights(): ISearchHighlightSpan[] {
    if (!this.renderer || !this.wasmTerm) return [];
    return this.renderer.getSearchHighlights(this.wasmTerm, this, this.viewportY);
  }

  // ==========================================================================
  // Phase 1: Custom Event Handlers
  // ==========================================================================

  /**
   * Attach a custom keyboard event handler
   * Returns true to prevent default handling
   */
  public attachCustomKeyEventHandler(
    customKeyEventHandler: (event: KeyboardEvent) => boolean
  ): void {
    this.customKeyEventHandler = customKeyEventHandler;
    // Update input handler if already created
    if (this.inputHandler) {
      this.inputHandler.setCustomKeyEventHandler(customKeyEventHandler);
    }
  }

  /**
   * Attach a custom wheel event handler (Phase 2)
   * Returns true to prevent default handling
   */
  public attachCustomWheelEventHandler(
    customWheelEventHandler?: (event: WheelEvent) => boolean
  ): void {
    this.customWheelEventHandler = customWheelEventHandler;
  }

  // ==========================================================================
  // Link Detection Methods
  // ==========================================================================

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
  public registerLinkProvider(provider: ILinkProvider): void {
    if (!this.linkDetector) {
      throw new Error('Terminal must be opened before registering link providers');
    }
    this.linkDetector.registerProvider(provider);
  }

  // ==========================================================================
  // Phase 2: Scrolling Methods
  // ==========================================================================

  /**
   * Scroll viewport by a number of lines
   * @param amount Number of lines to scroll (positive = down, negative = up)
   */
  public scrollLines(amount: number): void {
    if (!this.wasmTerm) {
      throw new Error('Terminal not open');
    }

    const scrollbackLength = this.getScrollbackLength();
    const maxScroll = scrollbackLength;

    // Calculate new viewport position
    // viewportY = 0 means at bottom (no scroll)
    // viewportY > 0 means scrolled up into history
    // amount < 0 (scroll up) should INCREASE viewportY
    // amount > 0 (scroll down) should DECREASE viewportY
    // So we SUBTRACT amount (negative amount becomes positive change)
    const newViewportY = Math.max(0, Math.min(maxScroll, this.viewportY - amount));

    if (newViewportY !== this.viewportY) {
      this.viewportY = newViewportY;
      this.scrollEmitter.fire(this.viewportY);

      // Show scrollbar when scrolling (with auto-hide)
      if (scrollbackLength > 0) {
        this.showScrollbar();
      }
    }
  }

  /**
   * Scroll viewport by a number of pages
   * @param amount Number of pages to scroll (positive = down, negative = up)
   */
  public scrollPages(amount: number): void {
    this.scrollLines(amount * this.rows);
  }

  /**
   * Scroll viewport to the top of the scrollback buffer
   */
  public scrollToTop(): void {
    const scrollbackLength = this.getScrollbackLength();
    if (scrollbackLength > 0 && this.viewportY !== scrollbackLength) {
      this.viewportY = scrollbackLength;
      this.scrollEmitter.fire(this.viewportY);
      this.showScrollbar();
    }
  }

  /**
   * Keep the lines on screen where they are while `grown` lines were appended below them
   * (vendor 0.4.0-kelpi.11). Announced like any other move: the offset changed even though the
   * content did not, and a host mirroring the offset (a scrollbar, a touch scroller) must not
   * be left holding a stale one.
   */
  private pinViewportAcrossGrowth(grown: number): void {
    const maxScroll = this.getScrollbackLength();
    this.viewportY = Math.min(maxScroll, this.viewportY + grown);
    if (this.scrollAnimationFrame) {
      this.targetViewportY = Math.min(maxScroll, this.targetViewportY + grown);
    }
    this.scrollEmitter.fire(Math.floor(this.viewportY));
  }

  /**
   * Scroll viewport to the bottom (current output)
   */
  public scrollToBottom(): void {
    if (this.viewportY !== 0) {
      this.viewportY = 0;
      this.scrollEmitter.fire(this.viewportY);
      // Show scrollbar briefly when scrolling to bottom
      if (this.getScrollbackLength() > 0) {
        this.showScrollbar();
      }
    }
  }

  /**
   * Scroll viewport to a specific line in the buffer
   * @param line Line number (0 = top of scrollback, scrollbackLength = bottom)
   */
  public scrollToLine(line: number): void {
    const scrollbackLength = this.getScrollbackLength();
    const newViewportY = Math.max(0, Math.min(scrollbackLength, line));

    if (newViewportY !== this.viewportY) {
      this.viewportY = newViewportY;
      this.scrollEmitter.fire(this.viewportY);

      // Show scrollbar when scrolling to specific line
      if (scrollbackLength > 0) {
        this.showScrollbar();
      }
    }
  }

  /**
   * Smoothly scroll to a target viewport position
   * @param targetY Target viewport Y position (in lines, can be fractional)
   */
  private smoothScrollTo(targetY: number): void {
    if (!this.wasmTerm) return;

    const scrollbackLength = this.getScrollbackLength();
    const maxScroll = scrollbackLength;

    // Clamp target to valid range
    const newTarget = Math.max(0, Math.min(maxScroll, targetY));

    // If smooth scrolling is disabled (duration = 0), jump immediately
    const duration = this.options.smoothScrollDuration ?? 100;
    if (duration === 0) {
      this.viewportY = newTarget;
      this.targetViewportY = newTarget;
      this.scrollEmitter.fire(Math.floor(this.viewportY));

      if (scrollbackLength > 0) {
        this.showScrollbar();
      }
      return;
    }

    // Update target (accumulate if animation running)
    this.targetViewportY = newTarget;

    // If animation is already running, don't restart it
    // Just let it continue toward the updated target
    // This prevents choppy restarts during continuous scrolling
    if (this.scrollAnimationFrame) {
      return;
    }

    // Start new animation
    this.scrollAnimationStartTime = Date.now();
    this.scrollAnimationStartY = this.viewportY;
    this.animateScroll();
  }

  /**
   * Animation loop for smooth scrolling
   * Uses asymptotic approach - moves a fraction of remaining distance each frame
   */
  private animateScroll = (): void => {
    if (!this.wasmTerm || this.scrollAnimationStartTime === undefined) {
      return;
    }

    const duration = this.options.smoothScrollDuration ?? 100;

    // Calculate distance to target
    const distance = this.targetViewportY - this.viewportY;
    const absDistance = Math.abs(distance);

    // If very close, snap to target
    if (absDistance < 0.01) {
      this.viewportY = this.targetViewportY;
      this.scrollEmitter.fire(Math.floor(this.viewportY));

      const scrollbackLength = this.getScrollbackLength();
      if (scrollbackLength > 0) {
        this.showScrollbar();
      }

      // Animation complete
      this.scrollAnimationFrame = undefined;
      this.scrollAnimationStartTime = undefined;
      this.scrollAnimationStartY = undefined;
      return;
    }

    // Move a fraction of the remaining distance
    // At 60fps, move ~1/6 of distance per frame for ~100ms total duration
    // This creates smooth deceleration toward target
    const framesForDuration = (duration / 1000) * 60; // Convert ms to frame count
    const moveRatio = 1 - (1 / framesForDuration) ** 2; // Ease-out
    this.viewportY += distance * moveRatio;

    // Fire scroll event (use floor to convert fractional to integer for API)
    const intViewportY = Math.floor(this.viewportY);
    this.scrollEmitter.fire(intViewportY);

    // Show scrollbar during animation
    const scrollbackLength = this.getScrollbackLength();
    if (scrollbackLength > 0) {
      this.showScrollbar();
    }

    // Continue animation
    this.scrollAnimationFrame = requestAnimationFrame(this.animateScroll);
  };

  // ==========================================================================
  // Lifecycle
  // ==========================================================================

  /**
   * Dispose terminal and clean up resources
   */
  dispose(): void {
    if (this.isDisposed) {
      return;
    }

    this.isDisposed = true;
    this.isOpen = false;

    // Stop render loop
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = undefined;
    }
    clearInterval(this.renderHeartbeat);
    this.renderHeartbeat = undefined;

    // Stop smooth scroll animation
    if (this.scrollAnimationFrame) {
      cancelAnimationFrame(this.scrollAnimationFrame);
      this.scrollAnimationFrame = undefined;
    }

    // Clear mouse move throttle timeout
    if (this.mouseMoveThrottleTimeout) {
      clearTimeout(this.mouseMoveThrottleTimeout);
      this.mouseMoveThrottleTimeout = undefined;
    }
    this.pendingMouseMove = undefined;

    // Dispose addons
    for (const addon of this.addons) {
      addon.dispose();
    }
    this.addons = [];

    // Clean up components
    this.cleanupComponents();

    // Dispose event emitters
    this.dataEmitter.dispose();
    this.resizeEmitter.dispose();
    this.bellEmitter.dispose();
    this.selectionChangeEmitter.dispose();
    this.keyEmitter.dispose();
    this.titleChangeEmitter.dispose();
    this.scrollEmitter.dispose();
    this.renderEmitter.dispose();
    this.cursorMoveEmitter.dispose();
    this.searchHighlightEmitter.dispose();
  }

  // ==========================================================================
  // Private Methods
  // ==========================================================================

  /** Frames a wake renders before the loop stops: about 80 ms at 120 Hz. */
  private static readonly RENDER_TAIL_FRAMES = 10;
  private static readonly WAKE_EVENTS = [
    'mousedown',
    'mousemove',
    'mouseup',
    'mouseleave',
    'wheel',
    'keydown',
    'compositionstart',
    'compositionupdate',
    'compositionend',
    'focusin',
    'focusout',
  ] as const;
  // ponytail: a missed wake source would leave a stale frame; this repaints anything dirty within
  // 2s (a no-op when nothing is). Add the missing source to `requestRender` if it ever fires work.
  private static readonly RENDER_HEARTBEAT_MS = 2000;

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
  private requestRender = (): void => {
    if (this.isDisposed || !this.isOpen || !this.renderer || !this.wasmTerm) return;
    this.idleFrames = 0;
    if (this.animationFrameId === undefined) {
      this.animationFrameId = requestAnimationFrame(this.renderLoopFrame);
    }
  };

  private renderLoopFrame = (): void => {
    this.animationFrameId = undefined;
    if (this.isDisposed || !this.isOpen || !this.renderer || !this.wasmTerm) return;
    this.renderFrame();
    if (++this.idleFrames < Terminal.RENDER_TAIL_FRAMES) {
      this.animationFrameId = requestAnimationFrame(this.renderLoopFrame);
    }
  };

  private startRenderLoop(): void {
    this.renderer!.setInvalidateListener(this.requestRender);
    for (const type of Terminal.WAKE_EVENTS) {
      this.element!.addEventListener(type, this.requestRender, { capture: true, passive: true });
    }
    this.renderHeartbeat = setInterval(() => {
      if (this.animationFrameId === undefined && !this.isDisposed && this.isOpen) this.renderFrame();
    }, Terminal.RENDER_HEARTBEAT_MS);
    this.requestRender();
  }

  private renderFrame(): void {
    // Render using WASM's native dirty tracking
    // The render() method:
    // 1. Calls update() once to sync state and check dirty flags
    // 2. Only redraws dirty rows when forceAll=false
    // 3. Always calls clearDirty() at the end
    this.renderer!.render(this.wasmTerm!, false, this.viewportY, this, this.scrollbarOpacity);

    // Check for cursor movement (Phase 2: onCursorMove event)
    // Note: getCursor() reads from already-updated render state (from render() above)
    const cursor = this.wasmTerm!.getCursor();
    if (cursor.y !== this.lastCursorY) {
      this.lastCursorY = cursor.y;
      this.cursorMoveEmitter.fire();
    }

    // vendor 0.4.0-kelpi.2: keep the IME anchored to the caret. Driven from the render loop
    // rather than from onCursorMove because a cursor that moves along a ROW (typing) never
    // fires that event, and because a resize changes the cell box without moving the
    // cursor at all. Cheap: syncImeCaret returns after four number comparisons unless the
    // box actually changed.
    this.syncImeCaret(cursor.x, cursor.y);

    // Note: onRender event is intentionally not fired in the render loop
    // to avoid performance issues. For now, consumers can use requestAnimationFrame
    // if they need frame-by-frame updates.
  }

  // ==========================================================================
  // Caret-anchored IME (vendor 0.4.0-kelpi.2)
  // ==========================================================================
  //
  // Two things have to sit on the cursor cell for CJK input to feel native, and stock
  // ghostty-web 0.4.0 + PR #120 put neither there:
  //
  //   1. The hidden <textarea>. The browser reports the composition's screen rect to the OS
  //      input method from the FOCUSED EDITABLE ELEMENT's layout box, so the candidate window
  //      opens wherever that box is. Left at the container's origin it opens at the pane's
  //      top-left corner no matter where the user is typing.
  //   2. The preedit. Uncommitted text belongs in the cells it is about to occupy.
  //
  // Both are driven from one cached box (imeCaret*), recomputed each frame in syncImeCaret.

  /**
   * Recompute the cursor cell's box and, if it moved or resized, move the IME onto it.
   *
   * Called once per rendered frame with the cursor the renderer just drew.
   */
  private syncImeCaret(cursorX: number, cursorY: number): void {
    const renderer = this.renderer;
    const canvas = this.canvas;
    if (!renderer || !canvas || !this.textarea) return;

    const cellWidth = renderer.charWidth;
    const cellHeight = renderer.charHeight;
    if (!(cellWidth > 0) || !(cellHeight > 0)) return;

    // The cursor is reported in VIEWPORT rows. When the user has scrolled back, the cursor's
    // row is pushed down (and usually off the bottom); clamping to the canvas keeps the
    // candidate window inside the terminal instead of floating over the app around it.
    const canvasWidth = canvas.clientWidth || this.cols * cellWidth;
    const canvasHeight = canvas.clientHeight || this.rows * cellHeight;
    const rawLeft = cursorX * cellWidth;
    const rawTop = (cursorY + this.viewportY) * cellHeight;
    const left =
      canvas.offsetLeft + Math.min(Math.max(rawLeft, 0), Math.max(0, canvasWidth - cellWidth));
    const top =
      canvas.offsetTop + Math.min(Math.max(rawTop, 0), Math.max(0, canvasHeight - cellHeight));

    if (
      left === this.imeCaretLeft &&
      top === this.imeCaretTop &&
      cellWidth === this.imeCaretWidth &&
      cellHeight === this.imeCaretHeight
    ) {
      return;
    }

    this.imeCaretLeft = left;
    this.imeCaretTop = top;
    this.imeCaretWidth = cellWidth;
    this.imeCaretHeight = cellHeight;

    // The textarea is sized to the cell, not to 1×1: an input method positions its candidate
    // window against the caret rect the browser derives from this box, and a 1px box in the
    // corner of a cell reads as the corner of the pane on some IMEs.
    const style = this.textarea.style;
    style.left = `${left}px`;
    style.top = `${top}px`;
    style.width = `${cellWidth}px`;
    style.height = `${cellHeight}px`;
    style.fontSize = `${this.options.fontSize}px`;
    style.fontFamily = this.options.fontFamily;
    style.lineHeight = `${cellHeight}px`;

    this.updatePreedit();
  }

  /**
   * Set (or clear) the in-flight composition text.
   *
   * `''` is the cleared state — compositionend and blur both route here, so the preedit can
   * never outlive the composition that produced it.
   */
  private setPreedit(text: string): void {
    if (text === this.imePreeditText) return;
    this.imePreeditText = text;
    this.updatePreedit();
  }

  /**
   * Paint the preedit overlay at the cached caret box, or hide it when there is no
   * composition. Idempotent: safe to call on a caret move and on a text change alike.
   */
  private updatePreedit(): void {
    const preedit = this.compositionPreview;
    if (!preedit) return;

    if (this.imePreeditText === '') {
      preedit.style.display = 'none';
      preedit.textContent = '';
      return;
    }

    const cellHeight = this.imeCaretHeight > 0 ? this.imeCaretHeight : this.options.fontSize;
    const theme = { ...DEFAULT_THEME, ...(this.options.theme ?? {}) };
    const underline = Math.max(1, Math.round(cellHeight * 0.1));

    preedit.textContent = this.imePreeditText;
    // Marked text, macOS style: the terminal's own font at the terminal's own cell height, on
    // the terminal's background so it covers the cells underneath, under a thick underline.
    preedit.style.font = `${this.options.fontSize}px ${this.options.fontFamily}`;
    preedit.style.lineHeight = `${cellHeight}px`;
    preedit.style.height = `${cellHeight}px`;
    preedit.style.color = theme.foreground;
    preedit.style.backgroundColor = theme.background;
    preedit.style.borderBottom = `${underline}px solid ${theme.foreground}`;
    preedit.style.left = `${Math.max(0, this.imeCaretLeft)}px`;
    preedit.style.top = `${Math.max(0, this.imeCaretTop)}px`;
    preedit.style.display = 'block';

    // Keep a long preedit inside the terminal: with the caret near the right edge the text
    // would otherwise run out of the pane and the tail would be unreadable. Measured after
    // the text is in the DOM, and only ever shifted LEFT, so a preedit at a normal caret
    // position is untouched and still starts exactly on the cursor cell.
    const canvas = this.canvas;
    if (canvas) {
      const available = canvas.offsetLeft + (canvas.clientWidth || 0);
      const overflow = this.imeCaretLeft + preedit.offsetWidth - available;
      if (overflow > 0) {
        preedit.style.left = `${Math.max(0, this.imeCaretLeft - overflow)}px`;
      }
    }
  }

  /**
   * Get a line from native WASM scrollback buffer
   * Implements IScrollbackProvider
   */
  public getScrollbackLine(offset: number): GhosttyCell[] | null {
    if (!this.wasmTerm) return null;
    return this.wasmTerm.getScrollbackLine(offset);
  }

  /**
   * Get scrollback length from native WASM
   * Implements IScrollbackProvider
   */
  public getScrollbackLength(): number {
    if (!this.wasmTerm) return 0;
    return this.wasmTerm.getScrollbackLength();
  }

  /**
   * Clean up components (called on dispose or error)
   */
  private cleanupComponents(): void {
    // Dispose selection manager
    if (this.selectionManager) {
      this.selectionManager.dispose();
      this.selectionManager = undefined;
    }

    // Dispose input handler
    if (this.inputHandler) {
      this.inputHandler.dispose();
      this.inputHandler = undefined;
    }

    // Dispose renderer
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = undefined;
    }

    // Remove canvas from DOM
    if (this.canvas && this.canvas.parentNode) {
      this.canvas.parentNode.removeChild(this.canvas);
      this.canvas = undefined;
    }

    // Remove textarea from DOM
    if (this.textarea && this.textarea.parentNode) {
      this.textarea.parentNode.removeChild(this.textarea);
      this.textarea = undefined;
    }

    // Remove composition preview from DOM
    if (this.compositionPreview && this.compositionPreview.parentNode) {
      this.compositionPreview.parentNode.removeChild(this.compositionPreview);
      this.compositionPreview = undefined;
    }

    // Remove event listeners
    if (this.element) {
      for (const type of Terminal.WAKE_EVENTS) {
        this.element.removeEventListener(type, this.requestRender, { capture: true });
      }
      this.element.removeEventListener('wheel', this.handleWheel);
      this.element.removeEventListener('mousedown', this.handleMouseDown, { capture: true });
      this.element.removeEventListener('mousemove', this.handleMouseMove);
      this.element.removeEventListener('mouseleave', this.handleMouseLeave);
      this.element.removeEventListener('click', this.handleClick);

      // Remove accessibility attributes added in open()
      this.element.removeAttribute('role');
      this.element.removeAttribute('aria-label');
      this.element.removeAttribute('aria-multiline');
    }

    // Remove document-level listeners (only if opened)
    if (this.isOpen && typeof document !== 'undefined') {
      document.removeEventListener('mouseup', this.handleMouseUp);
    }

    // Clean up scrollbar timers
    if (this.scrollbarHideTimeout) {
      window.clearTimeout(this.scrollbarHideTimeout);
      this.scrollbarHideTimeout = undefined;
    }

    // Dispose link detector
    if (this.linkDetector) {
      this.linkDetector.dispose();
      this.linkDetector = undefined;
    }

    // Free WASM terminal
    if (this.wasmTerm) {
      this.wasmTerm.free();
      this.wasmTerm = undefined;
    }

    // Clear references
    this.ghostty = undefined;
    this.element = undefined;
    this.textarea = undefined;
  }

  /**
   * Assert terminal is open (throw if not)
   */
  private assertOpen(): void {
    if (this.isDisposed) {
      throw new Error('Terminal has been disposed');
    }
    if (!this.isOpen) {
      throw new Error('Terminal must be opened before use. Call terminal.open(parent) first.');
    }
  }

  /**
   * Handle mouse move for link hover detection and scrollbar dragging
   * Throttled to avoid blocking scroll events (except when dragging scrollbar)
   */
  private handleMouseMove = (e: MouseEvent): void => {
    if (!this.canvas || !this.renderer || !this.wasmTerm) return;

    // If dragging scrollbar, handle immediately without throttling
    if (this.isDraggingScrollbar) {
      this.processScrollbarDrag(e);
      return;
    }

    if (!this.linkDetector) return;

    // Throttle to ~60fps (16ms) to avoid blocking scroll/other events
    if (this.mouseMoveThrottleTimeout) {
      this.pendingMouseMove = e;
      return;
    }

    this.processMouseMove(e);

    this.mouseMoveThrottleTimeout = window.setTimeout(() => {
      this.mouseMoveThrottleTimeout = undefined;
      if (this.pendingMouseMove) {
        const pending = this.pendingMouseMove;
        this.pendingMouseMove = undefined;
        this.processMouseMove(pending);
      }
    }, 16);
  };

  /**
   * Process mouse move for link detection (internal, called by throttled handler)
   */
  private processMouseMove(e: MouseEvent): void {
    if (!this.canvas || !this.renderer || !this.linkDetector || !this.wasmTerm) return;

    // Convert mouse coordinates to terminal cell position
    const rect = this.canvas.getBoundingClientRect();
    const x = Math.floor((e.clientX - rect.left) / this.renderer.charWidth);
    const y = Math.floor((e.clientY - rect.top) / this.renderer.charHeight);

    // Get hyperlink_id directly from the cell at this position
    // Must account for viewportY (scrollback position)
    const viewportRow = y; // Row in the viewport (0 to rows-1)
    let hyperlinkId = 0;

    // When scrolled, fetch from scrollback or screen based on position
    // NOTE: viewportY may be fractional during smooth scrolling. The renderer
    // uses Math.floor(viewportY) when mapping viewport rows to scrollback vs
    // screen; we mirror that logic here so link hit-testing matches what the
    // user sees on screen.
    let line: GhosttyCell[] | null = null;
    const rawViewportY = this.getViewportY();
    const viewportY = Math.max(0, Math.floor(rawViewportY));
    if (viewportY > 0) {
      const scrollbackLength = this.wasmTerm.getScrollbackLength();
      if (viewportRow < viewportY) {
        // Mouse is over scrollback content
        const scrollbackOffset = scrollbackLength - viewportY + viewportRow;
        line = this.wasmTerm.getScrollbackLine(scrollbackOffset);
      } else {
        // Mouse is over screen content (bottom part of viewport)
        const screenRow = viewportRow - viewportY;
        line = this.wasmTerm.getLine(screenRow);
      }
    } else {
      // At bottom - just use screen buffer
      line = this.wasmTerm.getLine(viewportRow);
    }

    if (line && x >= 0 && x < line.length) {
      hyperlinkId = line[x].hyperlink_id;
    }

    // Update renderer for underline rendering
    const previousHyperlinkId = (this.renderer as any).hoveredHyperlinkId || 0;
    if (hyperlinkId !== previousHyperlinkId) {
      this.renderer.setHoveredHyperlinkId(hyperlinkId);

      // The 60fps render loop will pick up the change automatically
      // No need to force a render - this keeps performance smooth
    }

    // Check if there's a link at this position (for click handling and cursor)
    // Buffer API expects absolute buffer coordinates (including scrollback)
    // When scrolled, we need to adjust the buffer row based on viewportY
    const scrollbackLength = this.wasmTerm.getScrollbackLength();
    let bufferRow: number;

    // Use floored viewportY for buffer mapping (must match renderer & selection)
    const rawViewportYForBuffer = this.getViewportY();
    const viewportYForBuffer = Math.max(0, Math.floor(rawViewportYForBuffer));

    if (viewportYForBuffer > 0) {
      // When scrolled, the buffer row depends on where in the viewport we are
      if (viewportRow < viewportYForBuffer) {
        // Mouse is over scrollback content
        bufferRow = scrollbackLength - viewportYForBuffer + viewportRow;
      } else {
        // Mouse is over screen content (bottom part of viewport)
        const screenRow = viewportRow - viewportYForBuffer;
        bufferRow = scrollbackLength + screenRow;
      }
    } else {
      // At bottom - buffer row is scrollback + screen row
      bufferRow = scrollbackLength + viewportRow;
    }

    // Make async call non-blocking - don't await
    this.linkDetector
      .getLinkAt(x, bufferRow)
      .then((link) => {
        // Update hover state for cursor changes and click handling
        if (link !== this.currentHoveredLink) {
          // Notify old link we're leaving
          this.currentHoveredLink?.hover?.(false);

          // Update current link
          this.currentHoveredLink = link;

          // Notify new link we're entering
          link?.hover?.(true);

          // Update cursor style
          if (this.element) {
            this.element.style.cursor = link ? 'pointer' : 'text';
          }

          // Update renderer for underline (for regex URLs without hyperlink_id)
          if (this.renderer) {
            if (link) {
              // Convert buffer coordinates to viewport coordinates
              const scrollbackLength = this.wasmTerm?.getScrollbackLength() || 0;

              // Calculate viewport Y for start and end positions
              // Use floored viewportY so overlay rows match renderer & selection
              const rawViewportYForLinks = this.getViewportY();
              const viewportYForLinks = Math.max(0, Math.floor(rawViewportYForLinks));
              const startViewportY = link.range.start.y - scrollbackLength + viewportYForLinks;
              const endViewportY = link.range.end.y - scrollbackLength + viewportYForLinks;

              // Only show underline if link is visible in viewport
              if (startViewportY < this.rows && endViewportY >= 0) {
                this.renderer.setHoveredLinkRange({
                  startX: link.range.start.x,
                  startY: Math.max(0, startViewportY),
                  endX: link.range.end.x,
                  endY: Math.min(this.rows - 1, endViewportY),
                });
              } else {
                this.renderer.setHoveredLinkRange(null);
              }
            } else {
              this.renderer.setHoveredLinkRange(null);
            }
          }
        }
      })
      .catch((err) => {
        console.warn('Link detection error:', err);
      });
  }

  /**
   * Handle mouse leave to clear link hover
   */
  private handleMouseLeave = (): void => {
    // Clear hyperlink underline
    if (this.renderer && this.wasmTerm) {
      const previousHyperlinkId = (this.renderer as any).hoveredHyperlinkId || 0;
      if (previousHyperlinkId > 0) {
        this.renderer.setHoveredHyperlinkId(0);

        // The 60fps render loop will pick up the change automatically
      }
      // Clear regex link underline
      this.renderer.setHoveredLinkRange(null);
    }

    if (this.currentHoveredLink) {
      // Notify link we're leaving
      this.currentHoveredLink.hover?.(false);

      // Clear hovered link
      this.currentHoveredLink = undefined;

      // Reset cursor
      if (this.element) {
        this.element.style.cursor = 'text';
      }
    }
  };

  /**
   * Handle mouse click for link activation
   */
  private handleClick = async (e: MouseEvent): Promise<void> => {
    // For more reliable clicking, detect the link at click time
    // rather than relying on cached hover state (avoids async races)
    if (!this.canvas || !this.renderer || !this.linkDetector || !this.wasmTerm) return;

    // Get click position
    const rect = this.canvas.getBoundingClientRect();
    const x = Math.floor((e.clientX - rect.left) / this.renderer.charWidth);
    const y = Math.floor((e.clientY - rect.top) / this.renderer.charHeight);

    // Calculate buffer row (same logic as processMouseMove)
    const viewportRow = y;
    const scrollbackLength = this.wasmTerm.getScrollbackLength();
    let bufferRow: number;

    // Use floored viewportY for buffer mapping (must match renderer & selection)
    const rawViewportYForClick = this.getViewportY();
    const viewportYForClick = Math.max(0, Math.floor(rawViewportYForClick));

    if (viewportYForClick > 0) {
      if (viewportRow < viewportYForClick) {
        bufferRow = scrollbackLength - viewportYForClick + viewportRow;
      } else {
        const screenRow = viewportRow - viewportYForClick;
        bufferRow = scrollbackLength + screenRow;
      }
    } else {
      bufferRow = scrollbackLength + viewportRow;
    }

    // Get the link at this position
    const link = await this.linkDetector.getLinkAt(x, bufferRow);

    if (link) {
      // Activate link
      link.activate(e);

      // Prevent default action if modifier key held
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
      }
    }
  };

  /**
   * Handle wheel events for scrolling (Phase 2)
   */
  private handleWheel = (e: WheelEvent): void => {
    // Always prevent default browser scrolling
    e.preventDefault();
    e.stopPropagation();

    // Allow custom handler to override
    if (this.customWheelEventHandler && this.customWheelEventHandler(e)) {
      return;
    }

    // Check if in alternate screen mode (vim, less, htop, etc.)
    const isAltScreen = this.wasmTerm?.isAlternateScreen() ?? false;

    if (isAltScreen) {
      // Alternate screen: send arrow keys to the application
      // Applications like vim handle scrolling internally
      // Standard: ~3 arrow presses per wheel "click"
      const direction = e.deltaY > 0 ? 'down' : 'up';
      const count = Math.min(Math.abs(Math.round(e.deltaY / 33)), 5); // Cap at 5

      for (let i = 0; i < count; i++) {
        if (direction === 'up') {
          this.dataEmitter.fire('\x1B[A'); // Up arrow
        } else {
          this.dataEmitter.fire('\x1B[B'); // Down arrow
        }
      }
    } else {
      // Normal screen: scroll viewport through history with smooth scrolling
      // Handle different deltaMode values for better trackpad/mouse support
      let deltaLines: number;

      if (e.deltaMode === WheelEvent.DOM_DELTA_PIXEL) {
        // Pixel mode (trackpads): convert pixels to lines
        // Use actual line height from renderer for accurate conversion
        const lineHeight = this.renderer?.getMetrics()?.height ?? 20;
        deltaLines = e.deltaY / lineHeight;
      } else if (e.deltaMode === WheelEvent.DOM_DELTA_LINE) {
        // Line mode (some mice): use directly
        deltaLines = e.deltaY;
      } else if (e.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
        // Page mode (rare): convert pages to lines
        deltaLines = e.deltaY * this.rows;
      } else {
        // Fallback: assume pixel mode with legacy divisor
        deltaLines = e.deltaY / 33;
      }

      // Use smooth scrolling for any amount (no rounding needed)
      if (deltaLines !== 0) {
        // Calculate target position
        // deltaY > 0 = scroll down (decrease viewportY)
        // deltaY < 0 = scroll up (increase viewportY)
        const targetY = this.viewportY - deltaLines;
        this.smoothScrollTo(targetY);
      }
    }
  };

  /**
   * Handle mouse down for scrollbar interaction
   */
  private handleMouseDown = (e: MouseEvent): void => {
    if (!this.canvas || !this.renderer || !this.wasmTerm) return;

    const scrollbackLength = this.wasmTerm.getScrollbackLength();
    if (scrollbackLength === 0) return; // No scrollbar if no scrollback

    const rect = this.canvas.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    // Calculate scrollbar dimensions (match renderer's logic)
    // Use rect dimensions which are already in CSS pixels
    const canvasWidth = rect.width;
    const canvasHeight = rect.height;
    const scrollbarWidth = 8;
    const scrollbarX = canvasWidth - scrollbarWidth - 4;
    const scrollbarPadding = 4;

    // Check if click is in scrollbar area
    if (mouseX >= scrollbarX && mouseX <= scrollbarX + scrollbarWidth) {
      // Prevent default and stop propagation to prevent text selection
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation(); // Stop SelectionManager from seeing this event

      // Calculate scrollbar thumb position and size
      const scrollbarTrackHeight = canvasHeight - scrollbarPadding * 2;
      const visibleRows = this.rows;
      const totalLines = scrollbackLength + visibleRows;
      const thumbHeight = Math.max(20, (visibleRows / totalLines) * scrollbarTrackHeight);
      const scrollPosition = this.viewportY / scrollbackLength;
      const thumbY = scrollbarPadding + (scrollbarTrackHeight - thumbHeight) * (1 - scrollPosition);

      // Check if click is on thumb
      if (mouseY >= thumbY && mouseY <= thumbY + thumbHeight) {
        // Start dragging thumb
        this.isDraggingScrollbar = true;
        this.scrollbarDragStart = mouseY;
        this.scrollbarDragStartViewportY = this.viewportY;

        // Prevent text selection during drag
        if (this.canvas) {
          this.canvas.style.userSelect = 'none';
          this.canvas.style.webkitUserSelect = 'none';
        }
      } else {
        // Click on track - jump to position
        const relativeY = mouseY - scrollbarPadding;
        const scrollFraction = 1 - relativeY / scrollbarTrackHeight; // Inverted: top = 1, bottom = 0
        const targetViewportY = Math.round(scrollFraction * scrollbackLength);
        this.scrollToLine(Math.max(0, Math.min(scrollbackLength, targetViewportY)));
      }
    }
  };

  /**
   * Handle mouse up for scrollbar drag
   */
  private handleMouseUp = (): void => {
    if (this.isDraggingScrollbar) {
      this.isDraggingScrollbar = false;
      this.scrollbarDragStart = null;

      // Restore text selection
      if (this.canvas) {
        this.canvas.style.userSelect = '';
        this.canvas.style.webkitUserSelect = '';
      }

      // Schedule auto-hide after drag ends
      if (this.scrollbarVisible && this.getScrollbackLength() > 0) {
        this.showScrollbar(); // Reset the hide timer
      }
    }
  };

  /**
   * Process scrollbar drag movement
   */
  private processScrollbarDrag(e: MouseEvent): void {
    if (!this.canvas || !this.renderer || !this.wasmTerm || this.scrollbarDragStart === null)
      return;

    const scrollbackLength = this.wasmTerm.getScrollbackLength();
    if (scrollbackLength === 0) return;

    const rect = this.canvas.getBoundingClientRect();
    const mouseY = e.clientY - rect.top;

    // Calculate how much the mouse moved
    const deltaY = mouseY - this.scrollbarDragStart;

    // Convert mouse delta to viewport delta
    // Use rect height which is already in CSS pixels
    const canvasHeight = rect.height;
    const scrollbarPadding = 4;
    const scrollbarTrackHeight = canvasHeight - scrollbarPadding * 2;
    const visibleRows = this.rows;
    const totalLines = scrollbackLength + visibleRows;
    const thumbHeight = Math.max(20, (visibleRows / totalLines) * scrollbarTrackHeight);

    // Calculate scroll fraction from thumb movement
    // Note: thumb moves in opposite direction to viewport (thumb down = scroll down = viewportY decreases)
    const scrollFraction = -deltaY / (scrollbarTrackHeight - thumbHeight);
    const viewportDelta = Math.round(scrollFraction * scrollbackLength);

    const newViewportY = this.scrollbarDragStartViewportY + viewportDelta;
    this.scrollToLine(Math.max(0, Math.min(scrollbackLength, newViewportY)));
  }

  /**
   * Show scrollbar with fade-in and schedule auto-hide
   */
  private showScrollbar(): void {
    // Clear any existing hide timeout
    if (this.scrollbarHideTimeout) {
      window.clearTimeout(this.scrollbarHideTimeout);
      this.scrollbarHideTimeout = undefined;
    }

    // If not visible, start fade-in
    if (!this.scrollbarVisible) {
      this.scrollbarVisible = true;
      this.scrollbarOpacity = 0;
      this.fadeInScrollbar();
    } else {
      // Already visible, just ensure it's fully opaque
      this.scrollbarOpacity = 1;
    }

    // Schedule auto-hide (unless dragging)
    if (!this.isDraggingScrollbar) {
      this.scrollbarHideTimeout = window.setTimeout(() => {
        this.hideScrollbar();
      }, this.SCROLLBAR_HIDE_DELAY_MS);
    }
  }

  /**
   * Hide scrollbar with fade-out
   */
  private hideScrollbar(): void {
    if (this.scrollbarHideTimeout) {
      window.clearTimeout(this.scrollbarHideTimeout);
      this.scrollbarHideTimeout = undefined;
    }

    if (this.scrollbarVisible) {
      this.fadeOutScrollbar();
    }
  }

  /**
   * Fade in scrollbar
   */
  private fadeInScrollbar(): void {
    const startTime = Date.now();
    const animate = () => {
      const elapsed = Date.now() - startTime;
      const progress = Math.min(elapsed / this.SCROLLBAR_FADE_DURATION_MS, 1);
      this.scrollbarOpacity = progress;

      // Trigger render to show updated opacity
      if (this.renderer && this.wasmTerm) {
        this.renderer.render(this.wasmTerm, false, this.viewportY, this, this.scrollbarOpacity);
      }

      if (progress < 1) {
        requestAnimationFrame(animate);
      }
    };
    animate();
  }

  /**
   * Fade out scrollbar
   */
  private fadeOutScrollbar(): void {
    const startTime = Date.now();
    const startOpacity = this.scrollbarOpacity;
    const animate = () => {
      const elapsed = Date.now() - startTime;
      const progress = Math.min(elapsed / this.SCROLLBAR_FADE_DURATION_MS, 1);
      this.scrollbarOpacity = startOpacity * (1 - progress);

      // Trigger render to show updated opacity
      if (this.renderer && this.wasmTerm) {
        this.renderer.render(this.wasmTerm, false, this.viewportY, this, this.scrollbarOpacity);
      }

      if (progress < 1) {
        requestAnimationFrame(animate);
      } else {
        this.scrollbarVisible = false;
        this.scrollbarOpacity = 0;
        // Final render to clear scrollbar completely
        if (this.renderer && this.wasmTerm) {
          this.renderer.render(this.wasmTerm, false, this.viewportY, this, 0);
        }
      }
    };
    animate();
  }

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
  private processTerminalResponses(): void {
    if (!this.wasmTerm) return;

    // Read any pending responses from the WASM terminal
    const response = this.wasmTerm.readResponse();
    if (response) {
      // Send response back to the PTY via onData
      // This is the same path as user keyboard input
      this.dataEmitter.fire(response);
    }
  }

  /**
   * Check for title changes in written data (OSC sequences)
   * Simplified implementation - looks for OSC 0, 1, 2
   */
  private checkForTitleChange(data: string): void {
    // OSC sequences: ESC ] Ps ; Pt BEL or ESC ] Ps ; Pt ST
    // OSC 0 = icon + title, OSC 1 = icon, OSC 2 = title
    const oscRegex = /\x1b\]([012]);([^\x07\x1b]*?)(?:\x07|\x1b\\)/g;
    let match: RegExpExecArray | null = null;

    // biome-ignore lint/suspicious/noAssignInExpressions: Standard regex pattern
    while ((match = oscRegex.exec(data)) !== null) {
      const ps = match[1];
      const pt = match[2];

      // OSC 0 and OSC 2 set the title
      if (ps === '0' || ps === '2') {
        if (pt !== this.currentTitle) {
          this.currentTitle = pt;
          this.titleChangeEmitter.fire(pt);
        }
      }
    }
  }

  // ============================================================================
  // Terminal Modes
  // ============================================================================

  /**
   * Query terminal mode state
   *
   * @param mode Mode number (e.g., 2004 for bracketed paste)
   * @param isAnsi True for ANSI modes, false for DEC modes (default: false)
   * @returns true if mode is enabled
   */
  public getMode(mode: number, isAnsi: boolean = false): boolean {
    this.assertOpen();
    return this.wasmTerm!.getMode(mode, isAnsi);
  }

  /**
   * Check if bracketed paste mode is enabled
   */
  public hasBracketedPaste(): boolean {
    this.assertOpen();
    return this.wasmTerm!.hasBracketedPaste();
  }

  /**
   * Check if focus event reporting is enabled
   */
  public hasFocusEvents(): boolean {
    this.assertOpen();
    return this.wasmTerm!.hasFocusEvents();
  }

  /**
   * Check if mouse tracking is enabled
   */
  public hasMouseTracking(): boolean {
    this.assertOpen();
    return this.wasmTerm!.hasMouseTracking();
  }
}
