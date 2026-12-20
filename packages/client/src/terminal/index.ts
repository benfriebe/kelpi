/**
 * Terminal rendering (WP3.2).
 *
 *   `renderer.ts`     — `TerminalRenderer`, the engine seam: ghostty-web (default) or
 *                       `@xterm/xterm` (`VITE_TERMINAL_ENGINE=xterm`), both behind the same
 *                       xterm-compatible subset
 *   `fonts.ts`        — the bundled Nerd Font, its load gate and the engines' own cell
 *                       measuring rule (glyph coverage + correct cols depend on both)
 *   `ingest.ts`       — replay-then-live byte ordering for one pane
 *   `TerminalPane.tsx`— the React component: engine + PTY stream + resize/focus/visibility
 *   `mount-policy.ts` — which panes may hold a live renderer (cap + LRU eviction)
 *   `pane-registry.ts`: live per-pane handles the app reads at chord time (the `copy` action)
 *
 * Hands-on engine gaps: `../kelpi-docs/research/ghostty-web-spike.md`.
 *
 * Note for assembly: the `xterm` fallback engine needs `@xterm/xterm/css/xterm.css` loaded by
 * the host page; ghostty-web needs no stylesheet.
 */

export {
    DEFAULT_RESIZE_DEBOUNCE_MS,
    TERMINAL_ACCESSIBILITY_HELP,
    TERMINAL_EDGE_PADDING,
    TERMINAL_EDGE_PADDING_TOP,
    TERMINAL_MIRROR_ATTRIBUTE,
    TERMINAL_START_ATTEMPTS,
    TERMINAL_START_RETRY_MS,
    TerminalPane,
    measureGeometry,
    measureMouseSurface,
    shouldGrabFocus,
    terminalAccessibilityName,
    type TerminalGeometry,
    type TerminalPaneProps,
    type TerminalPtyApi
} from './TerminalPane';

// C9 (docs/MOBILE-PLAN.md §4, §7): the window's ONE key bar, and the content area it and the pane
// grid share. Mounted by `App.tsx` around the content row and by nothing else.
export {
    PHONE_CONTENT_AREA_ATTR,
    PHONE_HARDWARE_KEYBOARD_ATTR,
    PHONE_KEYBOARD_INSET_ATTR,
    PhoneKeyBar,
    type PhoneKeyBarProps,
    type PhoneKeyBarShow
} from './PhoneKeyBar';

// The integration: when this phone shows the key bar (Settings ▸ Terminal on this phone).
export {
    DEFAULT_PHONE_KEY_BAR_MODE,
    PHONE_KEY_BAR_MODES,
    PHONE_KEY_BAR_MODE_KEY,
    currentPhoneKeyBarMode,
    resetPhoneKeyBarModeForTests,
    usePhoneKeyBarMode,
    writePhoneKeyBarMode,
    type PhoneKeyBarMode
} from './phone-key-bar-mode';

// B3: this phone's own terminal text size (the pinch), for the phone's Settings to show and reset.
export {
    PHONE_TERMINAL_FONT_SIZE_KEY,
    PHONE_TERMINAL_FONT_SIZE_MAX,
    PHONE_TERMINAL_FONT_SIZE_MIN,
    currentPhoneTerminalFontSize,
    subscribePhoneTerminalFontSize,
    usePhoneTerminalFontSize,
    writePhoneTerminalFontSize
} from './phone-font-size';

export { ClipboardPill, COPY_PILL_ATTR, COPY_PILL_TIMEOUT_MS } from './ClipboardPill';

// C1 (docs/MOBILE-PLAN.md §4): the phone key bar itself. Mounted by `PhoneKeyBar` and by nothing
// else; exported so the sibling phone lanes can lay out against `KEY_BAR_HEIGHT_PX` without
// guessing it.
export {
    KEY_ATTR,
    KEY_BAR_ATTR,
    KEY_BAR_CATALOG,
    KEY_BAR_CATALOG_GROUPS,
    KEY_BAR_HEIGHT_PX,
    KEY_BAR_KEYS,
    KEY_BAR_KEY_SIZE_PX,
    KEY_BAR_LEFT_KEYS,
    KEY_BAR_MIDDLE_KEYS,
    KEY_BAR_RIGHT_KEYS,
    KEY_BAR_SETS,
    KEY_BAR_SET_LABEL,
    KEY_CAP_HEIGHT_PX,
    KEY_PANEL_ATTR,
    KeyBar,
    KeyCap,
    PASTE_FIELD_ATTR,
    dispatchPaste,
    keyBarMiddleFromIds,
    keyBarSetFor,
    shiftApplies,
    withSticky,
    type InputModifiers,
    type KeyBarCatalogGroup,
    type KeyBarKey,
    type KeyBarProps,
    type KeyBarSet,
    type ModifierLatch,
    type StickyModifier,
    type StickyModifiers
} from './KeyBar';

// The customisable bar (2026-12-05): each set's middle as this phone's person arranged it, and the
// bar drawn inert for the editor's preview (Settings ▸ Terminal on this phone ▸ Key bar keys).
export {
    KEY_BAR_LAYOUT_KEY,
    currentKeyBarIds,
    currentKeyBarLayout,
    defaultKeyBarIds,
    isDefaultKeyBar,
    parseKeyBarLayout,
    resetKeyBarLayoutForTests,
    serializeKeyBarLayout,
    subscribeKeyBarLayout,
    useKeyBarMiddle,
    writeKeyBarIds,
    type KeyBarLayout
} from './key-bar-layout';
export { KEY_BAR_PREVIEW_ATTR, KeyBarPreview, keyBarPreviewLabel, type KeyBarPreviewProps } from './KeyBarPreview';

export {
    KEYBOARD_INSET_ATTRIBUTE,
    PHONE_KEYBOARD_SETTLE_MS,
    PHONE_TEXT_INPUT_ATTRIBUTES,
    PHONE_TEXT_INPUT_ATTRIBUTES_CLEARED,
    TERMINAL_RESIZES_ATTRIBUTE,
    TERMINAL_ROWS_ATTRIBUTE,
    clearPhoneTerminalState,
    heightUnderKeyboard,
    keyboardBoxInset,
    publishKeyboardInset,
    publishPhoneTerminalState,
    watchSoftKeyboardMotion,
    type PhoneTerminalState,
    type SoftKeyboardMotion,
    type SoftKeyboardMotionHandlers
} from './keyboard-inset';

export {
    LONG_PRESS_MS,
    MOMENTUM_DECAY_MS,
    MOMENTUM_MAX_VELOCITY,
    MOMENTUM_MIN_VELOCITY,
    TERMINAL_SCROLL_ATTRIBUTE,
    TOUCH_SLOP_PX,
    VELOCITY_WINDOW_MS,
    clearTouchScrollOffset,
    createTouchScroll,
    publishTouchScrollOffset,
    type TouchEventLike,
    type TouchGesture,
    type TouchPointLike,
    type TouchScroll,
    type TouchScrollHost,
    type TouchScrollOptions
} from './touch-scroll';

export {
    IDLE_PANE_MODES,
    MAX_WHEEL_REPORTS_PER_EVENT,
    NO_MODIFIERS,
    buttonCode,
    createMouseReporter,
    encodeMouseReport,
    positionOutOfViewport,
    positionToCell,
    shouldReport,
    type Cell,
    type EncodeMouseOptions,
    type EncodedMouseReport,
    type MouseAction,
    type MouseButton,
    type MouseFormat,
    type MouseGridMetrics,
    type MouseModifiers,
    type MouseReportEvent,
    type MouseReporter,
    type MouseReporterOptions,
    type MouseTrackingMode,
    type PaneVtModes,
    type PointerLike,
    type WheelLike
} from './mouse';

export {
    KITTY_DISAMBIGUATE,
    KITTY_FUNCTIONAL_KEYS,
    KITTY_KEYPAD_BY_CODE,
    KITTY_KEYPAD_BY_KEY,
    KITTY_MODIFIER_KEYS,
    KITTY_MOD_ALT,
    KITTY_MOD_CTRL,
    KITTY_OPTION_IS_ALT,
    KITTY_MOD_SHIFT,
    KITTY_MOD_SUPER,
    KITTY_REPORT_ALL_KEYS,
    KITTY_REPORT_EVENT_TYPES,
    SUPPORTED_KITTY_FLAGS,
    createKittyKeyboard,
    encodeKittyKey,
    kittyModifiers,
    kittySequence,
    kittyTextCodepoint,
    sanitizeKittyFlags,
    type KittyEventType,
    type KittyKeyEventLike,
    type KittyKeyForm,
    type KittyKeyboard,
    type KittyKeyboardOptions,
    type KittyOptionRule
} from './kitty-keyboard';

export {
    mirrorClipPhrase,
    mirroredPaneClip,
    notifyTerminalPanes,
    paneHandle,
    registerTerminalPane,
    registeredPaneCount,
    subscribeTerminalPanes,
    terminalPanesVersion,
    type TerminalLinkCommands,
    type TerminalMirrorClip,
    type TerminalPaneHandle
} from './pane-registry';

export { PENDING_LIVE_LIMIT_BYTES, createTerminalIngest, type IngestTarget, type TerminalIngest } from './ingest';
export {
    createLinkHover,
    linkSpanFromReply,
    linkURLFromReply,
    probeLinkURLVia,
    probeLinkVia,
    type LinkHover,
    type LinkHoverCell
} from './link-hover';

// §APP-014: the daemon's resolved `theme = <name>` palette, merged over the light/dark preset
// and published as `--kelpi-term-*` for every surface that reads a terminal colour out of CSS.
export {
    mergeTerminalPalette,
    terminalPaletteCssVars,
    type ResolvedThemePalette
} from './palette';

export {
    BUNDLED_TERMINAL_FONT_FAMILY,
    BUNDLED_TERMINAL_FONT_WEIGHTS,
    TERMINAL_FONT_FALLBACKS,
    TERMINAL_FONT_WAIT_MS,
    loadTerminalFonts,
    measureCellSize,
    onTerminalFontsReady,
    resetTerminalFontsForTests,
    resolveCellHeightAdjust,
    terminalFontStack,
    terminalFontsReady,
    type MeasuredCell
} from './fonts';

export {
    DEFAULT_MOUNT_LIMIT,
    EMPTY_MOUNT_STATE,
    createMountPolicy,
    planMounts,
    visiblePaneIDs,
    type MountDecision,
    type MountPolicy,
    type MountPolicyState,
    type MountRequest,
    type VisiblePanesInput
} from './mount-policy';

export {
    PHONE_TERMINAL_POSTER_BUDGET_BYTES,
    TERMINAL_POSTER_BUDGET_BYTES,
    captureTerminalPoster,
    discardTerminalPoster,
    forgetTerminalPosters,
    returnTerminalPoster,
    takeTerminalPoster,
    type TerminalPoster
} from './poster';

export {
    DEFAULT_FONT_FAMILY,
    DEFAULT_FONT_SIZE,
    DEFAULT_SCROLLBACK_BYTES,
    DEFAULT_SCROLLBACK_LINES,
    DEFAULT_TERMINAL_ENGINE,
    DEFAULT_TERMINAL_THEME,
    ENGINE_STARTUP_GATE_TIMEOUT_MS,
    LIGHT_TERMINAL_THEME,
    PENDING_WRITE_LIMIT_BYTES,
    RESIZE_PAINT_HOLD_TIMEOUT_MS,
    TERMINAL_ENGINES,
    TERMINAL_RESET_SEQUENCE,
    TERMINAL_TOKEN_NAMES,
    compactTheme,
    configuredTerminalEngine,
    createRendererFromLoader,
    createTerminalRenderer,
    engineKeyTarget,
    engineLoader,
    estimateCellSize,
    isEngineColor,
    loadGhosttyEngine,
    loadXtermEngine,
    resetEngineStartupGateForTests,
    resolveTerminalEngine,
    resolveTerminalTheme,
    serializeEngineStartup,
    terminalThemePreset,
    type CellSize,
    type EngineDisposable,
    type EngineFaultHook,
    type EngineFaultKind,
    type EngineHandle,
    type EngineLoader,
    type ResolvedRendererOptions,
    type TerminalEngine,
    type TerminalKeyInit,
    type TerminalMatchLocation,
    type TerminalRenderer,
    type TerminalRendererFactory,
    type TerminalRendererOptions,
    type TerminalSearchHighlight,
    type TerminalSearchRole,
    type TerminalSearchSpan,
    type TerminalCellRun,
    type ScreenSnapshot,
    type TerminalTheme,
    type XtermLikeTerminal
} from './renderer';
