import { workspaceAgentDeleteWarning, type WorkspaceAgentSummary } from '@kelpi/core/agent';
import { TerminalFeaturePane } from './features/TerminalFeaturePane';
import { BrowserFeaturePane } from './features/BrowserFeaturePane';
import { DocumentPane, isDocumentPane } from './features/DocumentPane';
import { ImagePane } from './content/ImagePane';
import { toggleDocumentRenderer } from './plugins/pane-renderers';
import { registerDocumentCloseGuard } from './plugins/document-drafts';
import { createChromeFeatureSource } from './features/chrome-source';
import { bindToolbarFeature, createToolbarActions } from './features/toolbar';
import { createWorkspaceTabActions, tabCloseOwner, type TabCloseOwner } from './features/workspace-tabs-actions';
import { onScreenPanes, tabsAgentSummary, workspaceTabViews, type WorkspaceTabView } from './chrome/workspace-tabs';
import { TabCloseGate } from './chrome/TabCloseGate';
import type { WorkspaceTabBarProps } from './chrome/WorkspaceTabBar';
import { bindStatusbarFeature, statusbarModel, useStatusbarActions } from './features/statusbar';
import { usePluginChrome } from './plugins/use-chrome';
import { createPaletteFeatureSource, type PaletteFeatureHost } from './features/palette-source';
import { InteractionHost, InteractionPaletteSlot } from './interaction/InteractionHost';
import { interactionPresenterChords } from './interaction/presenter-slot';
import { settingsPresenterChords } from './settings/presenter-slot';
// §APP-071's change counts, shared rather than recomputed: the pane chrome frame carries the same
// `doc N +A -B` the status footer draws, resolved by the same longest-worktree-path match.
import { footerGitStats } from './chrome/StatusFooter';
import { boundKeymap, buildKeymap, nativeChordOwners } from './chrome/keymap';
import { useInteractionSurface } from './interaction/use-interaction';
import { createBackendPromptBridge } from './interaction/backend-prompts';
import { pluginRequest } from './plugins/client';
import { createUIServiceAdapter } from './plugins/ui-services';
import { PluginContributionItems } from './plugins/contributions-ui';
import { usePaneHeaderContributions } from './plugins/contributions';
import { bindInspectorFeature, createInspectorActions, useInspectorFeature } from './features/inspector';
import { WorkspacesCreateSheetHost, bindWorkspacesFeature, useWorkspacesFeatureLifecycle, useWorkspacesFeatureModel } from './features/workspaces';
import { createWorkspacesActions } from './features/workspaces-actions';
import { usePluginNavigation } from './plugins/use-navigation';
import { useRemoteWorkspaceSelection } from './app/remote-selection';
import { remoteWorkspaceOf, tabTargetFor, useRemoteWorkspace, type TabTarget } from './app/remote-tabs';
import { actionsDuringGesture, createRecentSwitcher, heldModifiersFromEvent } from './app/recent-switcher';
import { commitTarget, createActivationSequence, recentWorkspaceOrder } from './app/recent-workspaces';
import { RecentWorkspaceSwitcherHost } from './chrome/RecentWorkspaceSwitcher';
import { liveNumbers, portURL, runningByWorkspace, runningFor } from './chrome/running';
import { leftoverCardGroups, nextLeftoverGraceAt, readLaterLeftovers, writeLaterLeftovers } from './chrome/LeftoverServicesNotice';
import { StopServicesDialog, stopPromptFor, type StopPrompt } from './chrome/StopServicesDialog';
import { PluginView } from './plugins/PluginView';
import { WorkbenchProvider, WorkbenchSidebar, WorkbenchSlot, useWorkbenchLayout, type WorkbenchSlotID } from './plugins/Workbench';
import { resolveSidebarViews, resolveSlot, selectWorkbenchView } from './plugins/registry';
import { DEFAULT_ARRANGEMENT, setBandVisible, toggleZenMode, zenModeActive, type ArrangementSlotBand } from './plugins/arrangement';
import { RestoreStrip } from './chrome/RestoreStrip';
import {
    hasWorktreeList,
    useWorktreeCleanup,
    WorktreeCleanupList,
    WorktreeCleanupRemember,
    type WorktreeCleanupCandidate,
    type WorktreeCleanupChoice,
    type WorktreeCleanupSource
} from './chrome/WorktreeCleanupList';
import { createWorktreeCleanupSource, mayHaveLinkedWorktrees, parseWorktreeCleanupPreview } from './app/worktree-cleanup';
import { PluginsTab } from './plugins/PluginsTab';
import { usePluginCommands } from './plugins/commands';
import { renderRegisteredView } from './plugins/renderers';
/**
 * The assembled client (WP3.6).
 *
 * The shell owns window layout, pane lifetimes and shared command routing. Bundled feature
 * modules bind their own models, actions and view lifecycles to the workbench registry;
 * chrome components remain props-driven. The assembly follows these rules:
 *
 *   - **The daemon is the app.** Nothing here mutates domain state. A gesture becomes a command
 *     (`CommandClient`), the daemon answers with a delta, the mirror advances, the UI re-renders.
 *     The only client-owned state is UI state: which workspace THIS client looks at, whether the
 *     sidebar is open, the palette, toasts.
 *   - **Pane identity is sacred.** `renderPane` returns a `TerminalPane` keyed by pane id inside
 *     a grid wrapper that never unmounts, and every callback handed to it is `useCallback`-stable,
 *     so a workspace-wide relayout cannot cost a terminal its scrollback or its PTY.
 *   - **Reads are scalars or memoized.** zustand v5 subscribes through `useSyncExternalStore`,
 *     which spins forever if a selector mints a fresh array per call — so the component
 *     subscribes to the store object once and derives everything else in `useMemo`.
 *   - **Callbacks read the store, not the render.** Anything invoked from an event handler
 *     (key dispatch, palette, menus) resolves the active workspace through `store.getState()`,
 *     which is why the handler set can be built once instead of on every render.
 *
 * Content panes (markdown/diff/scratchpad) are M5's bodies and subscribe through one shared
 * `ContentClient`. A **web pane** is the one body this client cannot draw: it renders the
 * browser chrome and reports where it left the page-area hole, and the Electron shell moves a
 * real `WebContentsView` there (`webpane/`). In any other client the same hole holds an "open in
 * the app" card — the pane is real daemon state either way.
 */

import { canonicalTriggerForPlatform, chordKeyIdentity, parseKeyTrigger, type KelpiAction } from '@kelpi/core/config';
import { MIN_PANE_EXTENT_PX, isUsingExternalEditor, wireEdgeForDropZone, type DropZone, type SplitDirection } from '@kelpi/core/layout';
import { CHOOSE_FOLDER_DIALOG_ACTION, UPDATE_ACTION_SHELL_ACTION, type JsonObject, type RunningServiceEntry, type RunningServicePort, type RunningStopResult, type UpdateView, type WsOldTerminalHost } from '@kelpi/protocol';
import {
    workspaceAgentSummary,
    layoutPaneOrder,
    activeTabIDOf,
    onScreenPaneIDs,
    sidebarWorkspaceOrder,
    syncedPaneIDs,
    workspaceTabs,
    type Pane,
    type WorkspaceState
} from '@kelpi/daemon/store';
import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type DragEvent,
    type MouseEvent as ReactMouseEvent,
    type ReactElement,
    type ReactNode,
    type SetStateAction
} from 'react';
import { useStore } from 'zustand';

import { ConnectionBanner, ConnectionSplash } from './app/ConnectionScreen';
import { ContentPanePlaceholder } from './app/ContentPanePlaceholder';
import { restartUI } from './app/reload';
import {
    PasteSupersededError,
    PasteTargetChangedError,
    browserPasteFocusView,
    copySelection,
    deferredClipboardWriter,
    pasteFailureDetail,
    pasteIntoFocusedPane,
    readClipboardForPaste,
    warnPasteTypedNothing,
    type ClipboardPaste
} from './app/clipboard';
import { createLinkClickTracker, linkCaption, type LinkMenuRequest } from './app/link-click';
import { clearFocusedScreen } from './app/clear-screen';
import { sendLineEdit } from './app/line-editing';
import { TerminalShortcutContext, terminalWindowChords } from './app/terminal-shortcuts';
import type { DaemonTarget, StorageLike } from './app/config';
import {
    BROWSER_FILE_DROP_NOTICE,
    OPEN_PANEL_MESSAGE,
    cellFromPoint,
    dragCarriesFile,
    dropDecision,
    resolvedDropOutcome,
    terminalDropPlan,
    type TerminalCell
} from './app/open-file';
import { createDroppedFilesResolver } from './app/dropped-files';
import {
    ChromeIcon,
    ContextMenu,
    HelpOverlay,
    INSPECTOR_WIDTH_PX,
    QuitGate,
    SidebarResizer,
    ThemeProvider,
    menuAnchorFromEvent,
    clampSidebarWidth,
    readStoredSidebarWidth,
    resetGestures,
    cancelHeldGesture,
    storeSidebarWidth,
    actionForTrigger,
    CLIENT_MAC_LIKE,
    clientKeyBindings,
    createFaviconController,
    createKeyDispatcher,
    flattenOver,
    hoverFill,
    isSidebarMounted,
    normalizeHexColor,
    presetChromeTheme,
    sidebarPhaseAfterSettle,
    sidebarPhaseFor,
    sidebarSettleDelayMs,
    sidebarSlideStyle,
    sidebarTintCssVars,
    installKeyDispatcher,
    shortcutForAction,
    triggerFromEvent,
    tokens as chromeTokens,
    useAnyModalOpen,
    useChromeTheme,
    useHoverKey,
    useModalPresence,
    withAlpha,
    tabNumberHandlers,
    workspaceSwitchHandlers,
    type ChromeAppearance,
    type FaviconController,
    type KeyActionRegistry,
    type KeyEventLike,
    type MenuItemSpec,
    type SidebarPhase,
} from './chrome';
import {
    COMMAND_PALETTE_COMMAND,
    DECREASE_TEXT_SIZE_COMMAND,
    DESELECT_ALL_WORKSPACES_COMMAND,
    CLOSE_TAB_COMMAND,
    INCREASE_TEXT_SIZE_COMMAND,
    MOVE_PANE_TO_NEW_TAB_COMMAND,
    NEW_GROUP_COMMAND,
    NEW_TAB_COMMAND,
    NEW_WEB_PANE_COMMAND,
    NEXT_TAB_COMMAND,
    PREVIOUS_TAB_COMMAND,
    RECOVER_INTERFACE_COMMAND,
    RESET_TEXT_SIZE_COMMAND,
    RESET_WINDOW_ARRANGEMENT_COMMAND,
    SELECT_ALL_WORKSPACES_COMMAND,
    TOGGLE_BOTTOM_PANEL_COMMAND,
    TOGGLE_STATUS_BAR_COMMAND,
    TOGGLE_TOOLBAR_COMMAND,
    TOGGLE_ZEN_MODE_COMMAND,
    switchWorkspacePosition,
    windowChromeReport,
    windowTabsReport,
    workspaceSelectionReport
} from './app/file-menu';
import { createFrameTick, type FrameTick } from './app/frame-tick';
import { createFolderChooser } from './app/folder-chooser';
import { createUpdateSheetController, updateBadge, type UpdateSheetState } from './app/update-sheet';
import { UpdateSheet } from './chrome/UpdateSheet';
import { oldHostKey, readLaterOldHosts, writeLaterOldHosts } from './chrome/OldTerminalHostNotice';
import { ToastStack } from './chrome/ToastStack';
import { createPaneTextSizeStep, createRemoteMenuStep, createTextSizeStep } from './app/text-size';
import { installActivationClick } from './app/activation-click';
import { focusPaneSurface, handCaretToPaneWhenReady, mayClaimPaneCaret, releaseFocusedPaneCaret } from './app/pane-focus';
import { navigationTrustedRuntimes, useRemoteDaemons, type RemoteRuntimeFactory } from './app/remote-daemons';
import { RemoteWorkspaceView } from './app/RemoteWorkspaceView';
import { currentFormFactor, defaultFormFactorWindow, useFormFactor, type FormFactorWindow } from './chrome/form-factor';
import { PhoneShell, phoneVisiblePaneIDs, usePhoneView, type PhoneChatLab, type PhoneChatTransportFactory, type QrCamera } from './phone';
import { createSearchNeedleScheduler, type SearchNeedleScheduler } from './app/search-needle';
import { SEED_TEST_GROUP_COMMAND, seedTestGroup } from './app/seed-test-group';
import { createNewWorkspaceCue, useNewWorkspaceArrivals } from './app/new-workspace-cue';
import {
    CLOSE_PANE_CHORD_COMMAND,
    createShellCloseBridge,
    installShellCloseBridge
} from './app/shell-close';
import {
    isOkReply,
    replyError,
    replyIgnoredHistory,
    replyNumber,
    replySearchMatch,
    replyText,
    type CommandReply,
    type WebGeometryResyncMessage
} from './connection';
import {
    chordKeysForBindings,
    createContentClient,
    type FontSizeStep
} from './content';
import { createCsvClient, csvRawUnavailableReason, flushCsvPane } from './content/csv';
import { PaneGrid, PaneSearchOverlay, paneDisplayTitle, useFocusDwell, type PaneModel, type RenderPane } from './grid';
import type { PaneChromeItemDescriptor } from './pane-chrome';
import {
    isPaneSearchKind,
    paneSearchPresenterChords,
    setPaneSearchBox,
    type PaneSearchActions,
    type PaneSearchSession
} from './pane-search';
import {
    DEFAULT_SETTINGS_TAB,
    SETTINGS_TERMINAL_FONT_SIZE_FIELD_ID,
    SettingsOverlay,
    globalHotkeyErrorFrom,
    settingsTransportStatus,
    useSettingsSurface,
    type SettingsActions,
    type SettingsTabID
} from './settings';
import {
    activateToast,
    isAppActive,
    watchDocumentFocus,
    selectActiveWorkspace,
    selectActiveWorkspaceID,
    selectAgentSummary,
    selectFocusedPaneID,
    selectPane,
    selectSidebarWorkspaceIDs,
    selectWorkspace,
    recentlyClosedCount,
    type KelpiRuntime,
    type Toast
} from './state';
import {
    PhoneKeyBar,
    createMountPolicy,
    DEFAULT_FONT_SIZE,
    forgetTerminalPosters,
    mergeTerminalPalette,
    paneHandle,
    resolveTerminalTheme,
    terminalFontStack,
    configuredTerminalEngine,
    terminalPaletteCssVars,
    terminalThemePreset,
    probeLinkURLVia,
    probeLinkVia,
    visiblePaneIDs,
    type TerminalGeometry,
    type TerminalRendererFactory,
    type TerminalLinkCommands,
    type TerminalSearchHighlight,
    type TerminalTheme
} from './terminal';
import {
    batchDestinations,
    chromeTextIsFocused,
    replayChordCommand,
    createWebPanePriority,
    navStateKey,
    useBlankWebPaneURLFocus,
    useWebPaneUI,
    type BlankURLTarget,
    type FocusedWebPane,
    type WebUIConnection,
    createGeometryReporter,
    createWebPaneCommands,
    parseRevealMessage,
    parseViewFocusMessage,
    readShellWindowID,
    readFullScreen,
    readTrafficLightInset,
    WINDOW_FULLSCREEN_OFF_COMMAND,
    WINDOW_FULLSCREEN_ON_COMMAND,
    readWindowTransparent,
    revealAppliesHere,
    viewFocusAppliesHere,
    webCommandIsSilent,
    type WebPaneTab
} from './webpane';

/** Command-error toasts clear themselves; a failed command is news, not a permanent banner. */
const ERROR_TOAST_MS = 6000;
/** A pane running nothing: one array, so its header's props stay equal between renders. */
const NO_PORTS: readonly RunningServicePort[] = [];

let errorSequence = 0;

/** A plain JSON object (used to read the shell's `menu-command` relay defensively). */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** §WS-151: the "nothing is selected" report, hoisted so the mount-time one is not a new Set. */
const EMPTY_WORKSPACE_SELECTION: ReadonlySet<string> = new Set<string>();

export interface AppProps {
    readonly runtime: KelpiRuntime;
    /** What the connection screens name as the target (main.tsx passes the resolved one). */
    readonly target?: DaemonTarget | undefined;
    /** Engine override for tests; the app uses `VITE_TERMINAL_ENGINE`. */
    readonly createRenderer?: TerminalRendererFactory | undefined;
    /** Live-renderer cap (`terminal/mount-policy.ts`). */
    readonly mountLimit?: number | undefined;
    /** Skip the `runtime.connect()` / `dispose()` lifecycle (a test driving it by hand). */
    readonly autoConnect?: boolean | undefined;
    /**
     * The window the form factor is read from. Assembly never passes it (the page's own window is
     * the default); a jsdom test hands in `phone/testing.ts`'s fake to render the phone shell.
     */
    readonly formFactorWindow?: FormFactorWindow | undefined;
    /** The phone shell's two test seams (`phone/PhoneShell.tsx`): the host list's storage and how a host is dialled. */
    readonly phoneHostStorage?: StorageLike | null | undefined;
    readonly phoneRuntimeFactory?: RemoteRuntimeFactory | undefined;
    /** How the desktop dials a paired daemon (Settings ▸ Remote); a test hands in a fake. */
    readonly remoteRuntimeFactory?: RemoteRuntimeFactory | undefined;
    /** The camera the phone's Add host scans a pairing code with; a test hands in a fake. */
    readonly phoneQrCamera?: QrCamera | undefined;
    /** How the phone's Chat reaches a host's transcripts (`phone/chat/transport.ts`); a test hands in a fake. */
    readonly phoneChatTransport?: PhoneChatTransportFactory | undefined;
    /** DEV ONLY: the chat lab in the real phone shell (`main.tsx`, `phone/chat/lab/shell-lab.ts`). */
    readonly phoneChatLab?: PhoneChatLab | undefined;
}

/**
 * The root provider reads ONE thing from the store: the daemon's synced settings.
 *
 * Light vs dark is the ghostty background's luminance, not the OS scheme (content-panes.md
 * port note 9) — the daemon computes `isDark` from the same color it renders markdown and
 * diff HTML against, so chrome, content panes and terminals cannot disagree. Until settings
 * arrive (an older daemon, or the moment before `welcome`) the OS probe stands in, which is
 * what the client did before M8.
 *
 * `--kelpi-term-bg` is overridden here with the ghostty background AT THE GHOSTTY OPACITY:
 * every pane fill in the tree (terminal, markdown, diff, scratchpad, the placeholder cards)
 * already resolves that variable, so one assignment tints all of them (§3.8).
 */
/** The notification kinds an agent raises, which a phone shows in its Inbox rather than as a toast. */
const PHONE_AGENT_TOAST_KINDS: ReadonlySet<string> = new Set(['agent-waiting', 'agent-notification', 'agent-error']);

export function App(props: AppProps): ReactElement {
    const settings = useStore(props.runtime.store, (state) => state.settings);
    const appearance = settings.value.appearance;
    const paneFill = useMemo(
        () => withAlpha(appearance.backgroundColor, appearance.backgroundOpacity),
        [appearance.backgroundColor, appearance.backgroundOpacity]
    );
    const chromeSettings = settings.value.chrome;
    const style = useMemo(() => {
        if (!settings.loaded) return undefined;
        return {
            '--kelpi-term-bg': paneFill,
            /*
             * §APP-014: the resolved `theme = <name>` palette, as the terminal tokens.
             *
             * `TERMINAL_TOKEN_NAMES` documents these variables as the seam that "unifies the
             * palette" for everything that reads a terminal colour out of CSS; the light/dark
             * preset defines them in `styles.css` and this overlays the theme's own values on
             * top — which is the same layering the engines get through `setTheme` below, so a
             * canvas and the CSS around it cannot disagree. `--kelpi-term-bg` is NOT among them
             * (see `terminalPaletteCssVars`): the pane fill is the background at the ghostty
             * OPACITY, and the theme reaches it daemon-side instead.
             */
            ...terminalPaletteCssVars(appearance.terminalTheme.palette),
            // SET-037/038's sidebar tint knobs. They ride here as CSS variables rather than as
            // props for the reason `sidebarTintCssVars` documents: the three places that read
            // them are deep inside `Sidebar.tsx`, and one assignment on this container reaches
            // all of them without anything in between learning a new prop.
            ...sidebarTintCssVars(
                {
                    intensity: chromeSettings.sidebarColorIntensity,
                    avatarFill: chromeSettings.sidebarAvatarFill,
                    avatarStroke: chromeSettings.sidebarAvatarStroke,
                    groupFill: chromeSettings.sidebarGroupFill,
                    groupStroke: chromeSettings.sidebarGroupStroke
                },
                presetChromeTheme(appearance.isDark ? 'dark' : 'light')
            )
        } as CSSProperties;
    }, [settings.loaded, paneFill, chromeSettings, appearance.isDark, appearance.terminalTheme]);
    /**
     * SET-031: the chrome's light/dark is now a **user preference** (`chrome-appearance`), not
     * a derivation. `'system'` — the shipped default — keeps exactly the behaviour this client
     * has always had: the ghostty background's luminance decides, so chrome, content panes and
     * terminals agree by construction (content-panes.md port note 9). Choosing Light or Dark
     * overrides that for the CHROME only; the terminal palette is untouched, which is the
     * independence §2 promises and SET-031 states outright.
     */
    const chromeAppearance = useMemo<ChromeAppearance>(() => {
        if (!settings.loaded) return 'system';
        if (chromeSettings.appearance !== 'system') return chromeSettings.appearance;
        return appearance.isDark ? 'dark' : 'light';
    }, [settings.loaded, chromeSettings.appearance, appearance.isDark]);

    /**
     * APP-012 / SET-049 — the window fill follows the ghostty opacity, but ONLY inside a shell
     * window the Electron main process actually created transparent (`?windowTransparent=1`).
     * In a browser tab the same rgba would composite over the page's white canvas and wash the
     * chrome out, so a browser keeps the opaque fill it has always had.
     */
    const windowOpacity =
        readWindowTransparent() && settings.loaded ? appearance.backgroundOpacity : 1;

    return (
        <ThemeProvider
            appearance={chromeAppearance}
            // SET-032/033: `"<bucket>:<key>" → "RRGGBB"`, resolved per bucket by
            // `resolveChromeTheme`. An empty map leaves the shipped preset untouched.
            overrides={chromeSettings.colors}
            windowOpacity={windowOpacity}
            applyToDocument
            className="contents"
            {...(style !== undefined ? { style } : {})}
        >
            <Shell {...props} />
        </ThemeProvider>
    );
}

function Shell(props: AppProps): ReactElement {
    const { runtime, createRenderer, mountLimit } = props;
    const store = runtime.store;
    const commands = runtime.commands;
    const workbench = useWorkbenchLayout(runtime);
    // Move the existing hosts so native view state, commands and widths travel with them.
    const sidebarsSwapped = workbench.sidebars['sidebar.primary'].id === 'kelpi.inspector' || workbench.sidebars['sidebar.secondary'].id === 'kelpi.workspaces';
    const workspacesPlacement = sidebarsSwapped ? 'sidebar.secondary' : 'sidebar.primary';
    const inspectorPlacement = sidebarsSwapped ? 'sidebar.primary' : 'sidebar.secondary';
    const { bucket, theme: chromeTheme } = useChromeTheme();

    const kelpi = useStore(store);
    const daemon = kelpi.daemon;
    /** The DAEMON's home, for `~/…` abbreviation (§APP-069) and §TERM-036's accessible name. */
    const daemonHome = daemon.info?.home ?? '';
    const ui = kelpi.ui;
    const settings = kelpi.settings.value;
    /** §SET-200/§SET-201: the shell's last global-hotkey registration outcome, or null. */
    const hotkeyStatus = kelpi.settings.hotkeyStatus;

    /**
     * §1.7 multi-daemon groups: one live runtime per configured `remote-daemon`, and which
     * remote workspace (if any) the workspace area is showing. A LOCAL activation clears the
     * selection (`activateWorkspaceAndReveal`); a vanished daemon clears it below.
     */
    const remoteDaemonRuntimes = useRemoteDaemons(settings.remoteDaemons, props.remoteRuntimeFactory);
    /** The phone shell's configured hosts, as one array that only changes when the runtimes do. */
    const configuredDaemonList = useMemo(() => [...remoteDaemonRuntimes.values()], [remoteDaemonRuntimes]);
    const { selection: remoteSelection, select: setRemoteSelection, activeRemote } = useRemoteWorkspaceSelection(remoteDaemonRuntimes);
    const remoteSelectionRef = useRef(remoteSelection);
    remoteSelectionRef.current = remoteSelection;
    /** The remote daemon behind `remoteSelection`, read at press time by the text-size step (#267). */
    const activeRemoteRef = useRef(activeRemote);
    activeRemoteRef.current = activeRemote;

    /**
     * The Workspaces host's visibility, which now lives in the root arrangement
     * (`plugins/arrangement.ts`) with the toolbar, status bar, bottom panel and Inspector: persisted
     * per daemon, and recorded and restored by Zen Mode. `setSidebarVisible` keeps React's
     * `SetStateAction` shape, so every caller that writes it is unchanged.
     */
    const { arrangement, arrange } = workbench;
    const sidebarVisible = arrangement.visible.sidebar;
    const setSidebarVisible = useCallback(
        (next: SetStateAction<boolean>): void => arrange((current) => setBandVisible(current, 'sidebar', next)),
        [arrange]
    );
    /**
     * §WS-001: the show/hide SLIDE. `sidebarVisible` is still the one boolean everything writes
     * (the keybinding, the top-bar button, the View menu, every gesture that reveals the sidebar
     * before opening a rename field); `sidebarPhase` is the animation's own state, derived from
     * it by `sidebar-reveal.ts`, and it is what keeps the panel mounted while a close plays out.
     * The two are married by the effect below rather than by every caller.
     */
    const [sidebarPhase, setSidebarPhase] = useState<SidebarPhase>(() => (sidebarVisible ? 'open' : 'hidden'));
    /**
     * §WS-002 / §APP-065: the sidebar's width is client-local UI state (the shipped app keeps it
     * in a view-local `@State`), clamped to 180–480 and remembered across reloads.
     */
    const [sidebarWidth, setSidebarWidth] = useState(() => readStoredSidebarWidth());
    /**
     * True while §WS-002's edge handle is being dragged.
     *
     * §WS-001's slide animates the slot's `width` — the same property this drag writes on every
     * pointer move — so with the transition always attached the edge chases the cursor on a
     * 250 ms ease instead of tracking it. The gesture takes the transition off for its length,
     * which is the split SwiftUI makes too: only the visibility toggle is inside `withAnimation`.
     */
    const [sidebarResizing, setSidebarResizing] = useState(false);
    /** §WS-137: the trailing inspector, opened from the top bar or `toggle_inspector`; arranged like the sidebar. */
    const inspectorVisible = arrangement.visible.inspector;
    const setInspectorVisible = useCallback(
        (next: SetStateAction<boolean>): void => arrange((current) => setBandVisible(current, 'inspector', next)),
        [arrange]
    );
    /**
     * §APP-066: the inspector's slide, driven by the SAME phase machine as the sidebar's
     * (`sidebar-reveal.ts`). `inspectorVisible` stays the one boolean everything writes; this is
     * the animation's own state, and it is what keeps the panel mounted while a close plays out.
     */
    const [inspectorPhase, setInspectorPhase] = useState<SidebarPhase>(() =>
        inspectorVisible ? 'open' : 'hidden'
    );
    const [terminalTheme, setTerminalTheme] = useState<TerminalTheme | undefined>(undefined);
    /** The find bar reopens when its per-pane request sequence advances. */
    const [findRequest, setFindRequest] = useState<{ paneID: string; seq: number } | null>(null);
    /** #326: the "where to open this link" menu a plain click on a terminal link raised. */
    const [linkMenu, setLinkMenu] = useState<LinkMenuRequest | null>(null);
    /** #372: old terminal hosts this viewer said "Later" to (`oldHostKey`), and a restart in flight. */
    const [laterOldHosts, setLaterOldHosts] = useState<readonly string[]>(readLaterOldHosts);
    /**
     * The hosts the card showed when Restart was clicked, held until the reply: the daemon drops
     * them from its list as the restart begins, and the card would vanish with nothing to say
     * for the seconds the restart takes.
     */
    const [restartingOldHosts, setRestartingOldHosts] = useState<readonly WsOldTerminalHost[] | null>(null);
    const workspacesLifecycle = useWorkspacesFeatureLifecycle();
    const { setScrollToWorkspaceID, setHighlightWorkspaceID, createSheetOpen, sidebarEscapeRef } = workspacesLifecycle;
    /**
     * §APP-037's second half: the forced `git status` a workspace switch owes.
     *
     * The Swift merges `.refreshGitStatus` into `setActiveWorkspace`'s effects and the palette's
     * confirm sends it inline, so arriving anywhere re-reads git rather than trusting whatever
     * the watcher last knew. Carried as `{ workspaceID, seq }` rather than a bare counter because
     * the mirror's active workspace lags the local activation by a round trip — see
     * `app/inspector.ts` ▸ `forceRefreshFor`, which spends the token only once the named
     * workspace is the one being read.
     */
    const [gitRefreshRequest, setGitRefreshRequest] = useState<{ workspaceID: string; seq: number } | null>(
        null
    );
    /**
     * §WS-100: **every** path that makes a workspace active queues the reveal.
     *
     * The Swift sets `sidebarScrollTarget` inside `setActiveWorkspace` itself, so ⌘1–9,
     * next/previous, a sidebar or filter click, the menu-bar popover, a notification's "Open"
     * and the command palette all inherit it; the port's activation is a bridge call, so the
     * one-shot rides alongside it here and every caller goes through this instead of
     * `runtime.activateWorkspace`. What is deliberately NOT here is the Swift's exclusion list
     * — state restore, deletes and move reflow never call this, exactly as `AppReducer` never
     * sets the target on those paths.
     *
     * §APP-037: the same funnel carries the forced git refresh, for the same reason — the Swift
     * puts it inside `setActiveWorkspace`, so every gesture that lands on a workspace inherits
     * it, the palette's confirm included.
     */
    const activateWorkspaceAndReveal = useCallback(
        (workspaceID: string): void => {
            // §1.7: landing on a LOCAL workspace leaves remote mode; the state setter is
            // identity-stable so the callback's deps are unchanged.
            setRemoteSelection(null);
            runtime.activateWorkspace(workspaceID);
            setScrollToWorkspaceID(workspaceID);
            setGitRefreshRequest((previous) => ({
                workspaceID,
                seq: (previous?.seq ?? 0) + 1
            }));
        },
        [runtime]
    );
    /*
     * The window's one interaction surface (`interaction/surface.ts`), and the palette feed it
     * dispatches through.
     *
     * Both are built HERE, at the top of the body, because the surface is what `WorkbenchProvider`
     * hands the plugin host, while half of what they read (the contribution registry, the action
     * table, the binding hints, `handBackPaneCaret`) is only assembled a thousand lines further
     * down. Every accessor below is therefore a closure the surface calls back into AFTER the
     * render that installed it, and `paletteHostRef` is the same indirection for the feed: one
     * source for the window's life, reading the latest render's host.
     */
    const paletteHostRef = useRef<PaletteFeatureHost | null>(null);
    /*
     * Why the palette feed needs a second wake-up channel.
     *
     * The source's own `subscribe` watches the DAEMON mirror, deliberately narrowly, so a terminal
     * writing a byte does not republish the universe. Plugin contributions are not in that store at
     * all: `usePluginCommands` derives them from React state, so a `when`/`enablement` flip, a
     * plugin disabled or reloaded, or a new `palette` menu changes the rows with no store tick to
     * notice. Left alone, an OPEN palette would keep painting the list it was opened with. So the
     * assembly relays it: a ref-held listener set (stable across renders, because the source
     * subscribes once) fired from an effect keyed on the contributions themselves.
     */
    const paletteContributionListeners = useRef(new Set<() => void>());
    const paletteSource = useMemo(() => createPaletteFeatureSource(() => paletteHostRef.current), []);
    const surface = useInteractionSurface({
        palette: paletteSource,
        // §7: `ui.palette` stays the storage; the surface becomes its only writer.
        paletteState: {
            isOpen: () => store.getState().ui.palette.open,
            getQuery: () => store.getState().ui.palette.query,
            setOpen: (open) => store.getState().setPaletteOpen(open),
            setQuery: (query) => store.getState().setPaletteQuery(query)
        },
        focus: {
            fallbackPaneID: () => selectFocusedPaneID(store.getState()),
            handBackCaret: (paneID) => handBackPaneCaret(paneID),
            /*
             * §10.4's delayed hand-off, with N19's rule intact: the target was captured 200 ms
             * ago, and a verb the palette ran may have MOVED focus since ("New Scratchpad" creates
             * a pane and focuses it), so the client's own focused pane is the authority and the
             * captured id is only the fallback for a window that has not answered yet.
             */
            paneHandoff: (paneID) => {
                if (paneID === null) return;
                const target = selectFocusedPaneID(store.getState()) ?? paneID;
                act.focusPane(target);
                handBackPaneCaret(target);
            }
        },
        remoteWorkspaceSelected: () => remoteSelectionRef.current !== null,
        reportFailure: (label, detail) => notifyFailureRef.current(label, detail)
    });
    /** The plugin host's older vocabulary over the same surface (`plugins/ui-services.ts`). */
    const uiServices = useMemo(() => createUIServiceAdapter(surface), [surface]);
    const pluginNavigation = usePluginNavigation({
        runtime, remotes: remoteDaemonRuntimes, selection: remoteSelection,
        activateLocalWorkspace: activateWorkspaceAndReveal, selectRemoteWorkspace: setRemoteSelection
    });

    /**
     * Where the terminal search's selected match sits, for the pane whose renderer has to scroll
     * to it. The search itself is DAEMON state (needle, total, selected all ride the workspace's
     * delta stream); this is only the reply's transient "and it is here" — carrying a `seq` so
     * pressing Return on the same match twice scrolls back to it (`TerminalPane`'s reveal effect).
     *
     * `selected` is the index the reply stepped to (null from a daemon that did not say). The
     * pane is handed this match as the CURRENT one only while the workspace's `searchSelected`
     * still names it (#306): a new needle drops the selection to `-/N`, and a step from another
     * window moves it to a match this window was never told the position of.
     */
    const [searchReveal, setSearchReveal] = useState<
        {
            paneID: string;
            linesFromBottom: number;
            col: number;
            length: number;
            line: number | null;
            selected: number | null;
            seq: number;
        } | null
    >(null);
    /**
     * The last reveal's `seq`, never reset (#306). A renderer pins a current match only for a
     * `seq` newer than the last one it pinned, so a number that restarted when the bar closed or
     * the case flag flipped would leave the next session's first match unpinned.
     */
    const searchRevealSeqRef = useRef(0);
    /**
     * Whether this window's search is case sensitive, for the length of one session.
     *
     * The daemon does NOT store this: `terminal-search` takes `case_sensitive` per request and
     * keeps nothing (`daemon/src/ws/search.ts`), so there is no workspace field to read it back
     * from and no delta to carry it. The window holds it, sends it with every request, and drops it
     * when the search closes. Two windows therefore agree on the needle, the total and the
     * selection - all three are workspace state - and disagree only about this toggle, which
     * `docs/plugin-ui.md` records as the one thing they can.
     *
     * The native bar has no case control, so nothing sets this except a `pane.search` presenter.
     * `false` is what shipped and what every existing check still measures.
     */
    const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
    /** Read by the needle scheduler, which is created once and must not close over a render. */
    const searchCaseRef = useRef(false);
    searchCaseRef.current = searchCaseSensitive;
    /**
     * The needle this window last typed into the searched pane, while the daemon may not have it.
     *
     * The daemon's `searchNeedle` trails the field by up to a debounce and a round trip, and the
     * two bars change hands mid-search: a presenter that paints while the user is typing into the
     * native bar, the native bar coming back when a presenter fails. The one taking over was seeded
     * with the daemon's needle, which stranded whatever had been typed in the last 300 ms. So both
     * bars are handed this while it is set and the daemon's needle once it has caught up
     * (`SearchNeedleScheduler.inTransit`, which is what sets and clears it). Keyed by the pane it was
     * typed for, so a needle in transit never leaks into a search somewhere else.
     *
     * The REF is the truth and the state is only what re-renders the window, and it is skipped
     * whenever the needle a bar would be handed does not change. So a keystroke costs one render
     * for the needle leaving and none for the answer coming back: by then the daemon's echo has
     * already put the same needle on the workspace. Everything that reads the draft reads the ref,
     * so a render trigger that is left stale can never mask a needle another window set later.
     */
    const [searchDraft, setSearchDraft] = useState<{ paneID: string; needle: string } | null>(null);
    const searchDraftRef = useRef<{ paneID: string; needle: string } | null>(null);
    /** The needle a bar over `paneID` is handed: this window's in transit, else the daemon's. */
    const liveSearchNeedle = (paneID: string, daemonNeedle: string): string => {
        const draft = searchDraftRef.current;
        return draft !== null && draft.paneID === paneID ? draft.needle : daemonNeedle;
    };
    /** Right-click on a pane header: where the menu opened and which pane it acts on. */
    const [paneMenu, setPaneMenu] = useState<{ paneID: string; x: number; y: number } | null>(null);
    /**
     * The close-tab gate (workspace-feature.md §12.5): closing tabs with agents in them asks
     * first, under `confirm-workspace-delete` like the workspace gate below. Null otherwise.
     */
    const [tabCloseGate, setTabCloseGate] = useState<{
        subject: string;
        tabCount: number;
        agents: WorkspaceAgentSummary;
        close: () => boolean;
        /** "Don't ask again", on the daemon the tabs belong to. */
        suppress: () => void;
    } | null>(null);
    /**
     * The ⌘W-on-the-last-pane gate (TERM-077 / WS-109). Closing the last pane deletes the
     * workspace. An alert is shown when the workspace has agent panes (including inactive
     * sessions) and `confirm-workspace-delete` is on — so this is null in every other
     * case and the delete goes straight out.
     */
    const [closeGate, setCloseGate] = useState<{
        workspaceID: string;
        name: string;
        agents: WorkspaceAgentSummary;
        allowLast?: boolean;
        /** Show the agents warning and its "Don't ask again" (`confirm-workspace-delete`). */
        askAgents: boolean;
        /**
         * graft-git.md §8.7: the plan ⌘W fetched before raising the gate. Null = not fetched
         * (the gate asks its source itself, which answers per the setting).
         */
        worktrees: readonly WorktreeCleanupCandidate[] | null;
    } | null>(null);
    /**
     * The Settings window (M8): open flag + which tab, so a deep link ("Manage labels…") can
     * name one. It is client-local UI state like the sidebar's visibility — the daemon owns the
     * SETTINGS, not the window showing them.
     */
    const [settingsTab, setSettingsTab] = useState<SettingsTabID | null>(null);
    /**
     * The Help overlay (APP-027 / APP-063). Client-local like Settings: the Swift app opened a
     * second window scene, and a daemon-served UI that also runs in a browser tab has one
     * document, so the same content is a modal in the window it belongs to.
     */
    const [helpOpen, setHelpOpen] = useState(false);
    /** Pending §8.5 focus hand-offs, cleared on unmount so none fires into a dead tree. */
    const revealTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
    /**
     * Issue #74: the hand-off that keeps asking until the pane has mounted, at most one in
     * flight. A second reveal supersedes the first - its destination is the one the user is
     * being taken to - and unmount cancels whatever is left.
     */
    const revealHandoff = useRef<(() => void) | null>(null);

    // ── §WS-001: the sidebar's show/hide slide ──────────────────────────────────────
    //
    // Two effects, because the animation has two clocks. The first turns a visibility change
    // into a phase; the second is the phase's own settle — one frame for `opening` (the browser
    // needs a paint at the collapsed geometry to transition FROM) and the full slide for
    // `closing` (the panel stays mounted until it has finished travelling).

    useEffect(() => {
        setSidebarPhase((phase) => sidebarPhaseFor(phase, sidebarVisible));
    }, [sidebarVisible]);

    useEffect(() => {
        const delay = sidebarSettleDelayMs(sidebarPhase);
        if (delay === null) return;
        const advance = (): void => setSidebarPhase((phase) => sidebarPhaseAfterSettle(phase));
        // `requestAnimationFrame` for the mount frame — a 0ms timeout can be coalesced into the
        // same paint as the mount, which is precisely the frame the transition needs to see.
        if (delay === 0) {
            if (typeof requestAnimationFrame !== 'function') {
                const immediate = setTimeout(advance, 0);
                return () => clearTimeout(immediate);
            }
            const frame = requestAnimationFrame(() => requestAnimationFrame(advance));
            return () => cancelAnimationFrame(frame);
        }
        const timer = setTimeout(advance, delay);
        return () => clearTimeout(timer);
    }, [sidebarPhase]);

    const sidebarMounted = isSidebarMounted(sidebarPhase);

    // ── §APP-066: the INSPECTOR's show/hide slide, the same machine mirrored ─────────
    //
    // §APP-066 is one sentence — "sidebar and inspector show/hide are animated" — and the
    // sidebar half shipped in burn-down 5 while the inspector still appeared and vanished
    // instantly. This is deliberately not a second animation: the same four phases, the same
    // ~0.25s SwiftUI `.default` curve, the same "keep it mounted for the length of a close"
    // rule, differing only in which edge the panel travels off (`edge: 'trailing'`).
    //
    // No resize opt-out is passed, and that is a property of the panel rather than an oversight:
    // the inspector is a FIXED 280px (`INSPECTOR_WIDTH_PX`), so nothing writes the width the
    // slot transitions and there is none of the chase §WS-002's drag had. The parameter exists
    // on `sidebarSlideStyle` for the day it gains an edge handle.

    useEffect(() => {
        setInspectorPhase((phase) => sidebarPhaseFor(phase, inspectorVisible));
    }, [inspectorVisible]);

    useEffect(() => {
        const delay = sidebarSettleDelayMs(inspectorPhase);
        if (delay === null) return;
        const advance = (): void => setInspectorPhase((phase) => sidebarPhaseAfterSettle(phase));
        if (delay === 0) {
            if (typeof requestAnimationFrame !== 'function') {
                const immediate = setTimeout(advance, 0);
                return () => clearTimeout(immediate);
            }
            const frame = requestAnimationFrame(() => requestAnimationFrame(advance));
            return () => cancelAnimationFrame(frame);
        }
        const timer = setTimeout(advance, delay);
        return () => clearTimeout(timer);
    }, [inspectorPhase]);

    const inspectorMounted = isSidebarMounted(inspectorPhase);
    const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
    const [windowResizing, setWindowResizing] = useState(false);
    useEffect(() => {
        let settle: ReturnType<typeof setTimeout> | undefined;
        const update = (): void => {
            setWindowResizing(true);
            setWindowWidth(window.innerWidth);
            clearTimeout(settle);
            settle = setTimeout(() => setWindowResizing(false), 100);
        };
        window.addEventListener('resize', update);
        return () => {
            window.removeEventListener('resize', update);
            clearTimeout(settle);
        };
    }, []);
    const inspectorSlide = sidebarSlideStyle(inspectorPhase, INSPECTOR_WIDTH_PX, true, sidebarsSwapped ? 'leading' : 'trailing');

    // ── connection lifecycle ────────────────────────────────────────────────────────

    useEffect(() => {
        if (props.autoConnect === false) return;
        runtime.connect();
        return () => runtime.dispose();
    }, [runtime, props.autoConnect]);

    useEffect(() => {
        if (typeof document === 'undefined') return;
        const report = (): void => runtime.setDocumentVisible(document.visibilityState !== 'hidden');
        document.addEventListener('visibilitychange', report);
        report();
        return () => document.removeEventListener('visibilitychange', report);
    }, [runtime]);

    // Browsers only grant notification permission from a user gesture, so the first click in
    // the window is the prompt (agent-lifecycle.md §7 client half). Not on a phone: there the
    // prompt comes from the switch in Settings' Notifications section, which says what it is for
    // (§7.8, `pwa/push.ts`); an unexplained prompt on the first tap is how push gets refused.
    useEffect(() => {
        const ask = (): void => {
            // Still listening on a phone: a window that is phone-shaped now may not be at the next tap.
            if (currentFormFactor(props.formFactorWindow ?? defaultFormFactorWindow()) === 'phone') return;
            window.removeEventListener('pointerdown', ask);
            void runtime.notifications?.request();
        };
        window.addEventListener('pointerdown', ask);
        return () => window.removeEventListener('pointerdown', ask);
    }, [runtime, props.formFactorWindow]);

    // ── web panes ───────────────────────────────────────────────────────────────────

    /**
     * Whether this client IS the page inside a Kelpi shell window (`?shellWindow=`). It decides
     * two things: whether web panes get real pixels (the shell moves a native view into the
     * hole the chrome leaves) and whether a reveal aimed at that window is ours to act on.
     * Read once — the marker cannot change without a reload.
     */
    const shellWindowID = useMemo(() => readShellWindowID(), []);
    /*
     * #472: a plain browser tab reports its own window focus, so a pane only counts as watched
     * while the user is in this window. Not inside the shell: there the OS window focus already
     * arrives as `shell-activation`, and DOM focus is the wrong signal, because a native web
     * pane takes it without the window losing focus (`state/activation.ts` ▸
     * `reportedWindowFocus`).
     */
    useEffect(() => {
        if (shellWindowID !== null || typeof window === 'undefined' || typeof document === 'undefined') return;
        return watchDocumentFocus(window, document, (focused) => runtime.setDocumentFocused(focused));
    }, [runtime, shellWindowID]);
    /**
     * §APP-046: how much leading room the title bar must keep clear for the window's traffic
     * lights. The shell says so with `?trafficLightInset=` — like `shellWindow` and
     * `windowTransparent`, it is something only the party that CREATED the window can know. 0 in
     * a browser tab, and on any platform whose frame has no such buttons.
     */
    const shellTrafficLightInset = useMemo(() => readTrafficLightInset(), []);
    /*
     * shell-ui.md §3.3: a fullscreen window has no traffic lights, so the bar stops keeping their
     * gutter clear and its leading controls move to the edge. The shell says so on the URL for a
     * load made fullscreen, and with a relayed command on every change after that.
     */
    const [fullScreen, setFullScreen] = useState(() => readFullScreen());
    const trafficLightInset = fullScreen ? 0 : shellTrafficLightInset;
    /**
     * The same value, reachable from `act` without putting it in that memo's dependency list.
     * It cannot change without a reload, so a ref is the honest expression of that.
     */
    const shellWindowRef = useRef(shellWindowID);
    shellWindowRef.current = shellWindowID;

    /**
     * §WS-151 — tell the shell how many workspaces the sidebar has multi-selected, so File ▸
     * "Deselect All Workspaces" can be greyed exactly as `.disabled(selectedWorkspaceIDs.isEmpty)`
     * greys it in the shipped app.
     *
     * Deduped against the last value SENT rather than debounced: the count only changes on a
     * click, and what matters is that a shift-click over forty rows produces one report rather
     * than forty. It is deliberately not React state — a ⌘-click must not re-render assembly.
     *
     * The 0 on mount is not redundant. A page RELOAD leaves a shell whose menu still carries
     * the last selection this page reported before it went away, and the reloaded page has no
     * selection at all; the socket queues the frame until the handshake settles, so it costs
     * nothing to state it. (`connection.send` is the queue.)
     */
    const reportedSelectionRef = useRef<number | null>(null);
    const reportWorkspaceSelection = useCallback(
        (ids: ReadonlySet<string>): void => {
            const selected = ids.size;
            if (reportedSelectionRef.current === selected) return;
            reportedSelectionRef.current = selected;
            runtime.connection.send(workspaceSelectionReport(selected, shellWindowID));
        },
        [runtime, shellWindowID]
    );
    useEffect(() => {
        reportWorkspaceSelection(EMPTY_WORKSPACE_SELECTION);
    }, [reportWorkspaceSelection]);

    /**
     * One reporter for the whole client: it dedupes and throttles per pane, so a divider drag
     * across a workspace full of web panes is a handful of frames rather than one per render.
     */
    const webGeometry = useMemo(
        () =>
            createGeometryReporter({
                send: (report) => {
                    runtime.connection.send({
                        type: 'web-geometry-report',
                        paneID: report.paneID,
                        ...(report.tabID === undefined || report.tabID === null
                            ? {}
                            : { tabID: report.tabID }),
                        rect: report.rect,
                        visible: report.visible,
                        devicePixelRatio: report.devicePixelRatio,
                        // The claim the daemon matches against the host's own window id.
                        ...(shellWindowID === null ? {} : { shellWindowID })
                    });
                }
            }),
        [runtime, shellWindowID]
    );
    useEffect(() => () => webGeometry.dispose(), [webGeometry]);

    /**
     * Issue #34 - re-state the placements whenever the party holding them has forgotten them.
     *
     * The reporter's dedupe is a claim about the far end ("the host already has this rect"),
     * and two events falsify it without changing anything this document can see:
     *
     *   - **this socket came back.** The daemon parks every view a closing connection had
     *     placed (`ws/sync.ts` `releaseGeometry`) and expects the NEXT client's first report to
     *     re-place them - but a reconnect is not a next client. The page did not reload, so the
     *     reporter is the same object with the same cache, and a still layout says nothing.
     *   - **a host registered.** Reports arriving while no host is attached are dropped
     *     outright (`webpane/service.ts` `notifyGeometry`), so a `kelpid` restart or the shell
     *     host's own reconnect backoff loses every placement with no drop on this side at all.
     *     Only the daemon can see that happen, so only the daemon can say so.
     *
     * Both leave the same dead state: an empty hole where the page was, with the pane's chrome
     * still drawn around it, that no reload, navigation or resize can recover.
     *
     * `welcome` rather than `status` because it is the frame that proves a daemon is on the
     * other end; the first `welcome` of a page has nothing to re-state, so subscribing after
     * the handshake costs nothing. `reassert` re-sends only what this client believes is
     * PLACED, so a pane parked on purpose (a hidden workspace, a menu over it) stays parked.
     */
    useEffect(() => {
        const offWelcome = runtime.connection.on('welcome', () => webGeometry.reassert());
        const offResync = runtime.connection.on('web-geometry-resync', (message: WebGeometryResyncMessage) => {
            // Scoped like `reveal-pane`: the daemon fans it out unfiltered because the check
            // belongs to the party that knows which window it is running in.
            if (message.windowID !== undefined && message.windowID !== shellWindowID) return;
            webGeometry.reassert();
        });
        return () => {
            offWelcome();
            offResync();
        };
    }, [runtime, shellWindowID, webGeometry]);

    /**
     * #389: a plugin backend's prompts, drawn on this window's one surface like a view's. Every
     * runtime is heard so a remote daemon's prompt is refused rather than left to time out; only
     * the primary runtime presents. Remotes attach separately so a host coming or going never
     * withdraws a prompt the primary daemon is waiting on.
     */
    const backendPrompts = useMemo(
        () => createBackendPromptBridge<KelpiRuntime>({ surface, shellWindowID, isPrimary: (candidate) => candidate === runtime, send: pluginRequest }),
        [surface, shellWindowID, runtime]
    );
    useEffect(() => backendPrompts.attach(runtime), [backendPrompts, runtime]);
    useEffect(() => {
        const detach = [...remoteDaemonRuntimes.values()].map((remote) => backendPrompts.attach(remote.runtime));
        return () => detach.forEach((off) => off());
    }, [backendPrompts, remoteDaemonRuntimes]);

    /**
     * A clicked desktop notification, arriving the long way round: shell → daemon → every
     * client. §8.5's ordering is the reason it is done here rather than in the shell — activate
     * the workspace first, focus the pane LAST (a tick later, after the window has restored its
     * own focus, or the restoration re-selects the pane the user came from).
     */
    useEffect(() => {
        const timers = revealTimers.current;
        const off = runtime.connection.on('message', (message) => {
            const target = parseRevealMessage(message);
            if (target === null || !revealAppliesHere(target, shellWindowID)) return;
            // §WS-100: the SOCKET creation paths reach the sidebar here. The daemon reveals
            // every FOCUSING `workspace create` (`--focus` or a gesture in another window; #307)
            // and every notification "Open" to its clients, and this is the client's
            // `setActiveWorkspace` for that message, so it queues the reveal like the rest. A
            // background create never arrives here: `app/new-workspace-cue.ts` points the
            // sidebar at it instead, without activating it.
            activateWorkspaceAndReveal(target.workspaceID);
            const timer = setTimeout(() => {
                timers.delete(timer);
                runtime.focusPane(target.workspaceID, target.paneID);
                /*
                 * Issue #74 - the hand-off keeps asking until there is a pane to hand it to.
                 *
                 * A reveal that crosses workspaces unmounts the outgoing panes and mounts the
                 * incoming ones, so this `setTimeout(0)` runs while the destination does not
                 * exist yet: `focusPaneSurface` found nothing and returned, silently, and the
                 * agent `kelpi workspace create` had just launched came up wearing the ring with
                 * the keyboard nowhere. The status-popover path knew this and fired twice
                 * (§APP-076); this asks every frame until the surface is there, and is polite
                 * about it, because a declined claim is now armed rather than lost (issue #35).
                 */
                revealHandoff.current?.();
                // The window the form factor is read from, as everywhere else in App: a phone takes no handoff.
                revealHandoff.current = handCaretToPaneWhenReady(target.paneID, props.formFactorWindow);
            }, 0);
            timers.add(timer);
        });
        return () => {
            off();
            for (const timer of timers) clearTimeout(timer);
            timers.clear();
            revealHandoff.current?.();
            revealHandoff.current = null;
        };
    }, [activateWorkspaceAndReveal, runtime, shellWindowID, props.formFactorWindow]);

    // ── derived reads ───────────────────────────────────────────────────────────────

    const workspace = useMemo(() => selectActiveWorkspace(kelpi), [kelpi]);
    const inspectorShown = inspectorMounted && workspace !== null;
    // Leave room for the pane grid while keeping the saved width for larger windows.
    const sidebarLimit = clampSidebarWidth(windowWidth - (inspectorShown ? INSPECTOR_WIDTH_PX : 0) - MIN_PANE_EXTENT_PX);
    const displayedSidebarWidth = Math.min(sidebarWidth, sidebarLimit);
    const animateSidebar = !sidebarResizing && !windowResizing;
    const sidebarSlide = sidebarSlideStyle(sidebarPhase, displayedSidebarWidth, animateSidebar, sidebarsSwapped ? 'trailing' : 'leading');
    const focusedPaneID = useMemo(() => selectFocusedPaneID(kelpi), [kelpi]);
    const workspacesModel = useWorkspacesFeatureModel(kelpi);
    const agentSummary = useMemo(() => selectAgentSummary(kelpi), [kelpi]);
    const inspectorData = useInspectorFeature({
        commands,
        events: runtime.connection,
        workspace,
        repos: daemon.state.repos,
        lifecycle: { visible: inspectorVisible, connection: ui.connection, forceRefreshFor: gitRefreshRequest }
    });

    const panes = workspace?.panes ?? EMPTY_PANES;
    const paneByID = useMemo(() => new Map(panes.map((pane) => [pane.id, pane])), [panes]);
    /*
     * workspace-feature.md §12: the grid draws the tab ON SCREEN. The workspace's lane holds
     * every tab's panes, and the grid mounts (hidden) any pane it is handed that the layout does
     * not place, which is right for a zoom but would keep every background tab's terminals
     * mounted at no size. A background tab's panes are unmounted instead, exactly as another
     * workspace's are, and come back with the tab.
     */
    const gridPanes = workspace === null ? EMPTY_PANES : onScreenPanes(workspace);
    const paneOrder = useMemo(() => (workspace === null ? EMPTY_IDS : layoutPaneOrder(workspace)), [workspace]);
    const synced = useMemo(() => (workspace === null ? EMPTY_IDS : syncedPaneIDs(workspace)), [workspace]);
    /*
     * The phone shell (docs/MOBILE-PLAN.md lane B; `phone/PhoneShell.tsx`). ONE decision, read
     * from the form factor, and everything phone-shaped hangs off it: a desktop window answers
     * `desktop` and renders the tree below byte for byte as it always has. The view state lives
     * here rather than in the shell because the visible-pane report - what the daemon fans PTY
     * bytes out for, what the mount policy may mount - has to know whether the phone is showing
     * one pane or the whole layout.
     */
    const formFactor = useFormFactor(props.formFactorWindow ?? defaultFormFactorWindow());
    const phoneActive = formFactor === 'phone';
    /*
     * The phone's toasts (the integration of the phone UI rebuild): an agent's notification
     * (waiting, a prompt, an error) is what the Inbox, the bottom bar's badge and Web Push are
     * for, so the page draws no toast for it on a phone, where it would sit over the bottom bar
     * and the Undo snackbar until the pane was visited. Everything else (a copy, an error, a
     * program's own OSC notification) still shows, above the phone's bottom chrome.
     */
    const phoneToasts = useMemo(() => ui.toasts.filter((toast) => !PHONE_AGENT_TOAST_KINDS.has(toast.kind)), [ui.toasts]);
    /** Read by the tab actions and the key gate, which are built once. */
    const phoneActiveRef = useRef(phoneActive);
    phoneActiveRef.current = phoneActive;
    const phoneView = usePhoneView({
        enabled: phoneActive,
        focusedPaneID,
        paneOrder,
        // B7: the remembered place names the workspace the phone was on, and it lives in the
        // phone's own store beside the host list it names a host from (`phone/place.ts`).
        originWorkspaceID: workspace?.id ?? null,
        placeStorage: props.phoneHostStorage
    });
    const phoneMode = phoneView.mode;
    const phoneShownPaneID = phoneView.shownPaneID;
    const phoneRemoteSelected = phoneView.remote !== null;
    /** Read by the text-size step, which is built once (#267). */
    const phoneRemoteSelectedRef = useRef(phoneRemoteSelected);
    phoneRemoteSelectedRef.current = phoneRemoteSelected;
    /** No session is open: the phone is on a root (or Settings over one), showing no workspace. */
    const phoneOffSession = !phoneView.inSession;
    const visible = useMemo(() => {
        const layoutVisible = visiblePaneIDs({
            paneOrder,
            zoomedPaneID: workspace?.zoomedPaneID ?? null,
            workspaceActive: true
        });
        if (!phoneActive) return layoutVisible;
        return phoneVisiblePaneIDs({
            mode: phoneMode,
            shownPaneID: phoneShownPaneID,
            layoutVisible,
            remoteSelected: phoneRemoteSelected,
            inSession: !phoneOffSession
        });
    }, [paneOrder, workspace, phoneActive, phoneMode, phoneShownPaneID, phoneRemoteSelected, phoneOffSession]);

    /**
     * The root arrangement's report to this window's shell: the toolbar is hidden, so the macOS
     * traffic lights centred in it should be too (`shell/src/titlebar.ts`). Sent on every change
     * and on every (re)connect, because nothing remembers it: the shell shows the buttons again
     * whenever this page navigates, and a restarted daemon has never heard it. A browser tab has
     * no shell to tell.
     */
    const titleBarHidden = !phoneActive && !arrangement.visible.topbar;
    useEffect(() => {
        if (shellWindowID === null || ui.connection !== 'connected') return;
        runtime.connection.send(windowChromeReport(titleBarHidden, shellWindowID));
    }, [runtime, shellWindowID, titleBarHidden, ui.connection]);

    // ── command plumbing ────────────────────────────────────────────────────────────

    const notifyFailure = useCallback(
        (label: string, detail: string): void => {
            errorSequence += 1;
            const id = `cmd-error-${errorSequence}`;
            const toast: Toast = {
                id,
                kind: 'info',
                title: label,
                body: detail,
                paneID: null,
                workspaceID: null,
                createdAt: Date.now()
            };
            store.getState().pushToast(toast);
            setTimeout(() => store.getState().dismissToast(id), ERROR_TOAST_MS);
        },
        [store]
    );
    /** §TERM-116's scheduler is built once, before `notifyFailure` can be closed over. */
    const notifyFailureRef = useRef(notifyFailure);
    notifyFailureRef.current = notifyFailure;

    // ── #372: terminals still on an older terminal host ──────────────────────────────

    const oldTerminalHosts = daemon.oldTerminalHosts;
    // Memoised: the toast stack publishes it to the shell's corner layer, and an identity that
    // changed every render would re-measure the stack on every render for nothing.
    const oldHostsNotice = useMemo(() => {
        const shown =
            restartingOldHosts ?? oldTerminalHosts.filter((host) => !laterOldHosts.includes(oldHostKey(host)));
        return shown.length === 0 ? null : { hosts: shown, restarting: restartingOldHosts !== null };
    }, [restartingOldHosts, oldTerminalHosts, laterOldHosts]);
    const restartOldTerminals = useCallback((): void => {
        setRestartingOldHosts(oldTerminalHosts.filter((host) => !laterOldHosts.includes(oldHostKey(host))));
        void commands
            .restartOldTerminals()
            .then(
                (reply) => {
                    if (!isOkReply(reply)) {
                        notifyFailure('Restart old terminals', replyError(reply));
                        return;
                    }
                    const panes = replyNumber(reply, 'panes') ?? 0;
                    const resumed = replyNumber(reply, 'resumed') ?? 0;
                    notifyFailure(
                        'Terminals restarted',
                        `${String(panes)} on the current terminal host` +
                            (resumed > 0 ? `, ${String(resumed)} agent session${resumed === 1 ? '' : 's'} resumed` : '') +
                            '. The old one has exited.'
                    );
                },
                (error: unknown) => {
                    notifyFailure('Restart old terminals', error instanceof Error ? error.message : String(error));
                }
            )
            .finally(() => setRestartingOldHosts(null));
    }, [commands, notifyFailure, oldTerminalHosts, laterOldHosts]);
    const laterOldTerminals = useCallback((): void => {
        const keys = [...new Set([...laterOldHosts, ...oldTerminalHosts.map(oldHostKey)])];
        setLaterOldHosts(keys);
        writeLaterOldHosts(keys);
    }, [laterOldHosts, oldTerminalHosts]);
    const showOldTerminalHosts = useCallback((): void => {
        setLaterOldHosts([]);
        writeLaterOldHosts([]);
    }, []);
    /*
     * A click on toast `id`, in this page's stack or relayed from the shell's corner layer. A plain
     * toast is dismissed; one holding an undelivered agent prompt (`copyText`) is copied first and
     * dismissed once the write lands (`activateToast`).
     */
    const clickToast = useCallback(
        (id: string): void => {
            const toast = store.getState().ui.toasts.find((candidate) => candidate.id === id);
            if (toast !== undefined) activateToast(store, toast);
        },
        [store]
    );

    /** Fire a command and surface a failure as a toast; never throw into an event handler. */
    const run = useCallback(
        (label: string, promise: Promise<CommandReply>): true => {
            void promise.then(
                (reply) => {
                    if (!isOkReply(reply)) notifyFailure(label, replyError(reply));
                },
                (error: unknown) => {
                    notifyFailure(label, error instanceof Error ? error.message : String(error));
                }
            );
            return true;
        },
        [notifyFailure]
    );

    /**
     * #283: the native folder panel, for Settings ▸ Repositories' Scan Directory / Add Repo and
     * the inspector's Add Repository ▸ Choose….
     *
     * Only inside the Electron shell (the same `shellWindowID` test ⌘O's `openFile` uses): a
     * browser, or a phone attached to a remote daemon, has no panel to raise and could not name
     * a directory on the daemon's filesystem with one anyway, so there the hook stays undefined
     * and both surfaces keep their typed path field as the only input.
     *
     * The panel is raised the long way round (client → daemon → this window's shell) and its
     * answer comes back as `choose-folder-result`, which `folderChooser` matches to the pending
     * request by id (`app/folder-chooser.ts`; `daemon/src/ws/desktop.ts` has the loop). A
     * refused request is toasted like any other failed command, and a dropped connection settles
     * every pending request as a cancel, since the daemon routes the answer to the connection
     * that asked and that connection is gone.
     */
    const folderChooser = useMemo(
        () =>
            shellWindowID === null
                ? null
                : createFolderChooser({
                      windowID: shellWindowID,
                      send: (request) => commands.shellAction({ action: CHOOSE_FOLDER_DIALOG_ACTION, ...request }),
                      onRefused: (detail) => notifyFailure('Choose folder', detail)
                  }),
        [commands, notifyFailure, shellWindowID]
    );
    useEffect(() => {
        if (folderChooser === null) return;
        const offMessage = runtime.connection.on('message', (message) => {
            folderChooser.handleMessage(message);
        });
        const offStatus = runtime.connection.on('status', (status) => {
            if (status !== 'connected') folderChooser.cancelAll();
        });
        return () => {
            offMessage();
            offStatus();
            folderChooser.cancelAll();
        };
    }, [folderChooser, runtime]);
    const browseForFolder = useMemo(
        () => (folderChooser === null ? undefined : (): Promise<string | null> => folderChooser.choose()),
        [folderChooser]
    );

    /**
     * #286: the update sheet. The update flow runs in this window's shell; it pushes its state as
     * `update-state` (the daemon accepts it only from this window's own shell and renders the
     * release notes), and the sheet's buttons go back as `shell-action` `update-action`
     * (`app/update-sheet.ts`; `protocol/src/ws/update.ts` has the contract). Desktop app only,
     * like the folder panel: a browser has no shell window and never gets the frames.
     *
     * A refused button is toasted like any failed command. The `shown` acknowledgement is not: if
     * it cannot reach the shell, the shell falls back to its native dialog on its own. `shown` is
     * sent once the sheet has painted (`UpdateSheet` ▸ `onShown`), and every button carries the
     * `seq` of the view it was pressed on, so the shell can ignore a press on a stale state.
     *
     * The same frames drive the title bar's update pill (`updateBadge`), sheet open or not. A
     * click on it is `show`; every time this page's connection comes up it sends `sync`, so a
     * reload or a reconnect gets the pill back (the daemon keeps no update state to replay).
     * `sync` is quiet like `shown`: refused, it only means no update-capable shell is attached.
     */
    const [updateSheet, setUpdateSheet] = useState<UpdateSheetState | null>(null);
    const [updateView, setUpdateView] = useState<UpdateView | null>(null);
    const updateSheetController = useMemo(
        () =>
            shellWindowID === null
                ? null
                : createUpdateSheetController({
                      windowID: shellWindowID,
                      send: (action, seq) => {
                          const quiet = action === 'shown' || action === 'sync';
                          void commands
                              .shellAction({
                                  action: UPDATE_ACTION_SHELL_ACTION,
                                  windowID: shellWindowID,
                                  updateAction: action,
                                  ...(seq === undefined ? {} : { seq })
                              })
                              .then(
                                  (reply) => {
                                      if (!quiet && !isOkReply(reply)) notifyFailure('Update', replyError(reply));
                                  },
                                  (error: unknown) => {
                                      if (!quiet) notifyFailure('Update', error instanceof Error ? error.message : String(error));
                                  }
                              );
                      },
                      onChange: setUpdateSheet,
                      onView: setUpdateView
                  }),
        [commands, notifyFailure, shellWindowID]
    );
    useEffect(() => {
        if (updateSheetController === null) return;
        const offMessage = runtime.connection.on('message', (message) => {
            updateSheetController.handleMessage(message);
        });
        const offStatus = runtime.connection.on('status', (status) => {
            if (status === 'connected') updateSheetController.sync();
        });
        if (runtime.connection.status === 'connected') updateSheetController.sync();
        return () => {
            offMessage();
            offStatus();
        };
    }, [runtime, updateSheetController]);
    const topBarUpdate = useMemo(() => {
        const badge = updateBadge(updateView);
        if (badge === null || updateSheetController === null) return undefined;
        return { ...badge, onClick: () => updateSheetController.show() };
    }, [updateSheetController, updateView]);

    /**
     * #288: the paths behind a drop from Finder onto a terminal pane.
     *
     * The page cannot read them (Chromium keeps file paths out of the drag's text, and there is no
     * preload for `webUtils.getPathForFile`), so they are read by this window's shell: the dropped
     * `File`s are parked on the page, the shell resolves them over its own debugger, and the
     * answer comes back as `dropped-files-result` (`app/dropped-files.ts`; `daemon/src/ws/desktop.ts`
     * has the loop). Desktop app only, like the folder panel: in a browser this stays null and a
     * file drop onto a terminal says why nothing was typed.
     */
    const droppedFiles = useMemo(
        () =>
            shellWindowID === null
                ? null
                : createDroppedFilesResolver({
                      windowID: shellWindowID,
                      send: (request) => commands.shellAction(request)
                  }),
        [commands, shellWindowID]
    );
    useEffect(() => {
        if (droppedFiles === null) return;
        const offMessage = runtime.connection.on('message', (message) => {
            droppedFiles.handleMessage(message);
        });
        const offStatus = runtime.connection.on('status', (status) => {
            if (status !== 'connected') droppedFiles.cancelAll();
        });
        return () => {
            offMessage();
            offStatus();
            droppedFiles.cancelAll();
        };
    }, [droppedFiles, runtime]);

    /**
     * The web-pane chrome's verbs, routed through `run` so a refusal (`no web pane host
     * connected` when the desktop app is not there, a tab ref the daemon rejects) surfaces as
     * the same error toast every other command uses — and never as an unhandled rejection,
     * since the buttons deliberately do not await their acks (they are optimistic by design,
     * web-pane.md §17.4).
     *
     * **Except the verbs no one asked for** (`SILENT_WEB_COMMANDS`, issue #12). Every verb above
     * is a gesture, and a refused gesture is news. `web-poster` is asked for by a PANE, once per
     * menu that lands over it, and its refusals are its contract: each one means "park the way
     * you always did", which is behaviour the user already knows and must not also read as an
     * error. Toasting it would put a "Poster" card on screen on every right-click and, wherever
     * the page draws its own toast stack, park the pane a second time on the way, since that stack
     * registers as a floating surface of its own (§N26) and parks every pane its box covers.
     *
     * The rejection guard stays for them: `run` was also what kept a dropped socket from
     * surfacing as an unhandled rejection, and a silent verb still must not.
     */
    const webCommands = useMemo(
        () =>
            createWebPaneCommands({
                raw: (payload) => {
                    const promise = commands.raw(payload);
                    if (webCommandIsSilent(payload)) {
                        void promise.catch(() => undefined);
                        return promise;
                    }
                    run(webCommandLabel(payload), promise);
                    return promise;
                }
            }),
        [commands, run]
    );

    // ── web panes: favourites, batch sessions, and the browser key layer ─────────────
    //
    // Favourites and batch sessions are daemon state that no `DomainEvent` describes, so they
    // arrive on their own broadcasts (`webpane/hooks.ts`) rather than through the mirror.
    const webPaneIDs = useMemo(
        () => panes.filter((pane) => pane.type === 'web').map((pane) => pane.id),
        [panes]
    );
    const webUI = useWebPaneUI({
        connection: runtime.connection as unknown as WebUIConnection,
        commands: webCommands,
        webPaneIDs
    });

    /**
     * ⌘F / ⌘L for a web pane, as per-pane tokens — the same shape a content pane's find uses,
     * because both mean "open the thing and take the caret", which is an event, not a state.
     */
    const [webFindRequest, setWebFindRequest] = useState<{ paneID: string; seq: number } | null>(null);
    const [webURLRequest, setWebURLRequest] = useState<{ paneID: string; seq: number } | null>(null);

    /** WEB-002's input: every web pane on screen, with the URL its active tab is showing. */
    const blankURLTargets = useMemo<readonly BlankURLTarget[]>(
        () =>
            webPaneIDs.map((paneID) => {
                const web = workspace?.webPanes[paneID];
                const tabs = web?.tabs ?? [];
                const tab = tabs.find((candidate) => candidate.id === web?.activeTabID) ?? tabs[0] ?? null;
                return {
                    paneID,
                    activeTabID: tab?.id ?? null,
                    activeURL: tab?.url ?? '',
                    // Every tab, so the rule can tell a CREATED tab from one that just became
                    // active: cycling onto a blank tab is not an opening (issue #33).
                    tabIDs: tabs.map((candidate) => candidate.id)
                };
            }),
        [webPaneIDs, workspace]
    );

    /**
     * The web verbs, each gated on the focused pane actually being a web pane (WEB-155). They
     * back BOTH the bindable `web_*` actions and the hard-coded priority layer, so the two
     * cannot disagree about what ⌘R does.
     */
    const webAct = useMemo(() => {
        const focusedWebPane = (): FocusedWebPane | null => {
            const state = store.getState();
            const paneID = selectFocusedPaneID(state);
            if (paneID === null) return null;
            const pane = selectPane(state, paneID);
            if (pane === null || pane.type !== 'web') return null;
            const active = selectActiveWorkspace(state);
            const web = active?.webPanes[paneID];
            const tabs = web?.tabs ?? [];
            const activeID = web?.activeTabID ?? null;
            const tab = tabs.find((candidate) => candidate.id === activeID) ?? tabs[0] ?? null;
            return { paneID, tabID: tab?.id ?? null, tabCount: tabs.length };
        };
        const bump = (
            setter: (next: { paneID: string; seq: number } | null) => void,
            paneID: string
        ): void => {
            setter(null);
            // Read-modify-write through the setter so two bumps in one tick still differ.
            setter({ paneID, seq: Date.now() });
        };
        return {
            focusedWebPane,
            /** ⌘F over a web pane. Declines (falls through) for every other pane type. */
            openFind(): boolean {
                const pane = focusedWebPane();
                if (pane === null) return false;
                setWebFindRequest((current) =>
                    current?.paneID === pane.paneID
                        ? { paneID: pane.paneID, seq: current.seq + 1 }
                        : { paneID: pane.paneID, seq: 1 }
                );
                return true;
            },
            focusURLBar(paneID: string): void {
                bump(setWebURLRequest, paneID);
            },
            reload: (paneID: string) => void webCommands.reload(paneID),
            back: (paneID: string) => void webCommands.back(paneID),
            forward: (paneID: string) => void webCommands.forward(paneID),
            newTab: (paneID: string) => void webCommands.newTab(paneID),
            closeTab: (paneID: string, tabID: string) => void webCommands.closeTab(paneID, tabID),
            cycleTab(paneID: string, offset: number): void {
                const state = store.getState();
                const web = selectActiveWorkspace(state)?.webPanes[paneID];
                const tabs = web?.tabs ?? [];
                if (tabs.length < 2) return;
                const at = Math.max(
                    0,
                    tabs.findIndex((tab) => tab.id === web?.activeTabID)
                );
                const next = tabs[(at + offset + tabs.length) % tabs.length];
                if (next !== undefined) void webCommands.selectTab(paneID, next.id);
            },
            zoom(paneID: string, direction: 'in' | 'out' | 'reset'): void {
                const pane = focusedWebPane();
                const tabID = pane?.paneID === paneID ? pane.tabID : null;
                if (tabID === null) return;
                void webCommands.zoom(paneID, tabID, direction);
            },
            /** The bindable half (WEB-155): a no-op unless a web pane has focus. */
            run(action: (pane: FocusedWebPane) => void): boolean {
                const pane = focusedWebPane();
                if (pane === null) return false;
                action(pane);
                return true;
            }
        };
    }, [store, webCommands]);

    /**
     * The overlay-close handoff, for every pane type — including the one whose surface is not in
     * this document (§N29, and N19's rule one pane type further on).
     *
     * `focusPaneSurface` resolves a pane's marked surface and focuses it: the terminal host for a
     * shell pane, the textarea for an editor. A WEB pane has no such element — its page is a
     * native view in the shell's process — so every handoff below (Settings, Help, the pane
     * search bar, the palette's §10.4 close, a status-popover jump) was a silent no-op there: the
     * ring stayed on the web pane while the keyboard sat in this renderer, and the user had to
     * click the page again. Handing it back over the wire is the same WEB-043 verb the pane's own
     * focus effect uses.
     *
     * The pane's own effect covers the case where focus MOVED to it; this covers the case it
     * cannot see, where the pane was focused all along and only an overlay went away.
     *
     * Deliberately NOT under WEB-043's chrome-text exemption. That guard protects a caret the
     * user is USING — the URL bar mid-edit, a rename — from a focus transition happening around
     * them. Here the chrome text field holding the caret is the overlay that is closing, which is
     * exactly what the handoff exists to take it back from: `focusPaneSurface` claims it for
     * every other pane type without asking, and a web pane must not be the one that declines.
     *
     * C5 - EXCEPT ON A PHONE, where "hand the caret back" is not a focus change at all: it is a
     * software keyboard over half the screen, raised by an overlay closing rather than by the
     * person asking for it. Measured on the owner's phone (device round 4, 2026-09-07, Android
     * Chrome) and reproduced live by the audit's `phone-caret-owner` step: closing the Settings
     * sheet put the caret straight back on the engine's textarea and the keyboard with it.
     * `mayClaimPaneCaret` (`app/pane-focus.ts`) is the one place that rule is written down; the
     * desktop answer is unconditionally yes, so nothing above changes for a Mac window. The web
     * half below is deliberately outside the guard: it is a native view's keyboard in another
     * process, not this document's caret, and a web pane has no software keyboard to summon.
     */
    const handBackPaneCaret = useCallback(
        (paneID: string | null): void => {
            if (paneID === null) return;
            if (mayClaimPaneCaret()) focusPaneSurface(paneID);
            const state = store.getState();
            if (selectPane(state, paneID)?.type !== 'web') return;
            const web = selectActiveWorkspace(state)?.webPanes[paneID];
            const tabID = web?.activeTabID ?? web?.tabs[0]?.id ?? null;
            if (tabID === null) return;
            void webCommands.focusView(paneID, tabID);
        },
        [store, webCommands]
    );

    /**
     * Issue #33 - `handBackPaneCaret`'s mirror image: the ring has LEFT every web pane, so the
     * window's keyboard has to come back out of the page.
     *
     * A web pane's page is a native view over this document. While it holds the window's
     * keyboard, moving the ring changes nothing about where a keystroke goes: `focusPaneSurface`
     * is DOM focus, and DOM focus cannot outrank a sibling widget. So the ring landed on a
     * terminal and the terminal would not type.
     *
     * It never showed with a mouse, and that is why it lasted: the press that moves the ring also
     * makes this renderer the window's first responder, so the platform did the handoff for free.
     * A KEYBOARD focus move has no such press, and until ⌘[ / ⌥⌘← reached Kelpi from a focused
     * page there was no way to make one.
     *
     * Keyed on leaving, and on the pane we are leaving: firing while a web pane still wears the
     * ring would take the keyboard off a page the user is deliberately typing into, which is the
     * exact defect WEB-043's chrome-text exemption exists to avoid in the other direction.
     */
    const previousWebPaneID = useRef<string | null>(null);
    useEffect(() => {
        const state = store.getState();
        const focusedIsWeb = focusedPaneID !== null && selectPane(state, focusedPaneID)?.type === 'web';
        const leaving = previousWebPaneID.current;
        previousWebPaneID.current = focusedIsWeb ? focusedPaneID : null;
        if (leaving === null || focusedIsWeb) return;
        void webCommands.blurView(leaving, { ringLeft: true });
    }, [focusedPaneID, store, webCommands]);

    // WEB-002: a web pane (or tab) that arrives BLANK hands the caret to the URL bar; one that
    // arrives with a URL is loading a page, so focus belongs to the page. Same token the ⌘L
    // path bumps, so the two cannot disagree about what "focus the URL bar" means.
    //
    // §N35: `hasSnapshot` is what tells the rule an ARRIVAL from an OPENING. A client that
    // reloads is handed every web pane the workspace already had, and none of them was opened
    // here — see the hook's own note.
    //
    // #295: and only for a pane that arrives wearing the ring. A background `kelpi web open`
    // lands blank too, and must leave the caret in the pane the user is typing in.
    useBlankWebPaneURLFocus(blankURLTargets, webAct.focusURLBar, daemon.hasSnapshot, focusedPaneID);

    /*
     * #307: a workspace created in the background (an agent's `kelpi workspace create`) is not
     * revealed, so the sidebar points at it instead: its row scrolls into view and wears a short
     * highlight, and nothing is activated or focused. See `app/new-workspace-cue.ts`.
     */
    const workspaceIDs = useMemo(() => daemon.state.workspaces.map((workspace) => workspace.id), [daemon.state.workspaces]);
    const newWorkspaceCue = useMemo(() => createNewWorkspaceCue(setHighlightWorkspaceID), [setHighlightWorkspaceID]);
    useEffect(() => () => newWorkspaceCue.dispose(), [newWorkspaceCue]);
    useNewWorkspaceArrivals(workspaceIDs, daemon.hasSnapshot, (workspaceID) => {
        // A hidden child has no row to reveal. Queuing a cue here would jump to it when its parent opens.
        if (daemon.state.workspaces.some((parent) => parent.childrenCollapsed && parent.childOrder.includes(workspaceID))) return;
        setScrollToWorkspaceID(workspaceID);
        if (workspaceID !== selectActiveWorkspaceID(store.getState())) newWorkspaceCue.show(workspaceID);
    });

    /**
     * §7.3's tri-state layer, behind a ref so the key dispatcher (rebuilt only on a keybinding
     * change) always calls the current one.
     */
    const webPriority = useMemo(
        () =>
            createWebPanePriority({
                focusedWebPane: webAct.focusedWebPane,
                isChromeTextEditing: () =>
                    chromeTextIsFocused(typeof document === 'undefined' ? null : document.activeElement),
                focusURLBar: webAct.focusURLBar,
                reload: webAct.reload,
                back: webAct.back,
                forward: webAct.forward,
                newTab: webAct.newTab,
                closeTab: webAct.closeTab,
                cycleTab: webAct.cycleTab,
                zoom: webAct.zoom
            }),
        [webAct]
    );
    const webPriorityRef = useRef(webPriority);
    webPriorityRef.current = webPriority;

    /** `run` for anything that is not a raw command reply (the content verbs resolve to void). */
    const runTask = useCallback(
        (label: string, task: Promise<unknown>): true => {
            void task.catch((error: unknown) => {
                notifyFailure(label, error instanceof Error ? error.message : String(error));
            });
            return true;
        },
        [notifyFailure]
    );

    /**
     * One content client for the whole window (M5). It multiplexes the per-pane subscriptions
     * the bodies open, re-subscribes after a reconnect, and owns the typing debounce — so a
     * closing tab still owes the daemon whatever the editor is holding, which is why it is
     * disposed rather than garbage-collected.
     */
    const content = useMemo(
        () =>
            createContentClient({
                connection: runtime.connection,
                commands,
                // A content verb resolves rather than rejects (the pane reads its own error
                // state), so the toast is raised here or a failed refresh is silent. A drop
                // fails every in-flight command at once and the banner already says why, so
                // those are left to it.
                onError: (message, context) => {
                    if (runtime.connection.status !== 'connected') return;
                    notifyFailure(`Content pane (${context})`, message);
                }
            }),
        [runtime, commands, notifyFailure]
    );
    useEffect(() => () => content.dispose(), [content]);
    useEffect(() => registerDocumentCloseGuard(runtime, content), [runtime, content]);

    /**
     * #324: the csv panes' multiplexer, one per window like `content`. A csv pane's GRID speaks
     * only these verbs (rows by range, edit batches, sort, find); its raw-text mode is a content
     * pane and goes through `content` above.
     */
    const csv = useMemo(
        () =>
            createCsvClient({
                connection: runtime.connection,
                commands,
                onError: (message, context) => {
                    if (runtime.connection.status !== 'connected') return;
                    notifyFailure(`CSV pane (${context})`, message);
                }
            }),
        [runtime, commands, notifyFailure]
    );
    useEffect(() => () => csv.dispose(), [csv]);

    /**
     * §TERM-116's timer, owned by the window rather than by the overlay: the bar is unmounted
     * and remounted as it moves between panes, and a debounce that died with it would let a
     * short needle escape the cancel. One scheduler, `store`-scoped, cancelled on unmount.
     */
    const searchNeedleRef = useRef<SearchNeedleScheduler>(
        createSearchNeedleScheduler({
            send: (needle: string) => {
                const id = selectActiveWorkspaceID(store.getState());
                if (id === null) return;
                return commands.setTerminalSearchNeedle({ workspaceID: id, needle, caseSensitive: searchCaseRef.current }).then(
                    (reply) => {
                        if (!isOkReply(reply)) notifyFailureRef.current('Search', replyError(reply));
                    },
                    (error: unknown) => {
                        notifyFailureRef.current(
                            'Search',
                            error instanceof Error ? error.message : String(error)
                        );
                    }
                );
            },
            onTransit: (needle: string | null) => {
                const workspace = selectActiveWorkspace(store.getState());
                const paneID = workspace?.searchingPaneID ?? null;
                const next = needle === null || paneID === null ? null : { paneID, needle };
                searchDraftRef.current = next;
                const handed = (draft: { paneID: string; needle: string } | null): string =>
                    draft !== null && draft.paneID === paneID ? draft.needle : (workspace?.searchNeedle ?? '');
                // Returning the previous state is React's bail-out: no render for a no-op.
                setSearchDraft((previous) => (handed(previous) === handed(next) ? previous : next));
            }
        })
    );
    useEffect(() => {
        const scheduler = searchNeedleRef.current;
        return () => scheduler.cancel();
    }, []);

    /**
     * Every intent the UI can raise, bound once. Each reads the CURRENT mirror through
     * `store.getState()` rather than closing over a render's values, so the object is stable
     * and the key dispatcher / menus never go stale.
     */
    /**
     * graft-git.md §8.7: the workspace whose ⌘W is waiting on its worktree plan. A second ⌘W
     * while it is out does nothing, rather than asking again and deleting twice.
     */
    const closePlanRef = useRef<string | null>(null);
    /**
     * The close-tab gate (workspace-feature.md §12.5) for any tab of any daemon's workspace: the
     * desktop's tab actions and the phone's (each host's own) ask here before closing tabs with
     * agents in them. The gate is one of the overlays both shells share.
     */
    const confirmTabClose = useCallback(
        (workspace: WorkspaceState, tabIDs: readonly string[], close: () => boolean, owner?: TabCloseOwner): boolean => {
            const agents = tabsAgentSummary(workspace, tabIDs);
            // A paired daemon's workspace asks under that daemon's setting; this window's own, under ours.
            const confirm = owner !== undefined ? owner.confirmWhenActive() : store.getState().settings.value.general.confirmWorkspaceDeleteWhenActive;
            if (agents.total === 0 || !confirm) return close();
            const only = tabIDs.length === 1 ? workspaceTabViews(workspace).find((tab) => tab.id === tabIDs[0]) : undefined;
            setTabCloseGate({
                subject: only === undefined ? `${String(tabIDs.length)} tabs` : `“${only.title}”`,
                tabCount: tabIDs.length,
                agents,
                close,
                suppress: owner?.suppress ?? (() => void run('Change setting', runtime.commands.setGeneralSetting({ key: 'confirm-workspace-delete', value: 'false' })))
            });
            return true;
        },
        [store, run, runtime]
    );

    const act = useMemo(() => {
        const activeWorkspace = (): WorkspaceState | null => selectActiveWorkspace(store.getState());
        const activeWorkspaceID = (): string | null => activeWorkspace()?.id ?? null;
        const focused = (): string | null => selectFocusedPaneID(store.getState());
        const toggleMarkdownEdit = (paneID: string): boolean => {
            const pane = selectPane(store.getState(), paneID);
            if (pane === null) return false;
            if (pane.type === 'csv') {
                // #324: the same ⌘E, between the grid and the file as raw text. The daemon refuses
                // raw text over 2 MiB or for a read-only file; when the grid already knows that,
                // the pane says why instead of sending a request that can only fail.
                const known = csv.peek(paneID);
                const reason = pane.isEditing || known === null ? null : csvRawUnavailableReason(known);
                if (reason !== null) {
                    csv.notify(paneID, reason);
                    return true;
                }
                if (pane.isEditing) return runTask('Toggle raw text', content.setMode(paneID, 'view'));
                // The grid's edits go first, the cell being typed included: once the daemon shows
                // raw text it refuses them (CSV_READ_ONLY), so they must all be answered before.
                return runTask('Toggle raw text', flushCsvPane(paneID).then(() => content.setMode(paneID, 'edit')));
            }
            if (pane.type !== 'markdown') return false;
            // CONT-090: ⌘E out of an EXTERNAL editor session ends the session (the PTY dies and
            // the pane goes back to preview) rather than toggling the built-in editor behind it.
            if (pane.externalEditorCommand !== null) {
                return run('Close editor', commands.markdownExternalEditor({ paneID, action: 'close' }));
            }
            return runTask('Toggle markdown edit', content.setMode(paneID, pane.isEditing ? 'view' : 'edit'));
        };

        /**
         * §3.13 / §4.4: open the find bar of a CONTENT pane, a markdown or diff preview's, which
         * searches the rendered document, or the built-in editor's (a scratchpad, a markdown pane
         * in edit mode), which searches the text being edited. The request is a per-pane token
         * the pane body turns into an open bar, so nothing here reaches the daemon.
         *
         * Issue #305: the editors used to decline here (§CONT-051/§CONT-072), leaving ⌘F to "the
         * host's own find" as the stand-in for `NSTextView`'s native find bar. The Electron shell
         * has no find for the key to fall through to, so it did nothing at all; the editor now
         * draws the same bar a preview does.
         *
         * Declined: every other pane type, and a markdown pane whose edit session is an external
         * `$EDITOR` (CONT-090), whose body is a terminal running someone else's program.
         */
        const openContentFind = (paneID: string): boolean => {
            const pane = selectPane(store.getState(), paneID);
            if (pane === null) return false;
            if (pane.type !== 'markdown' && pane.type !== 'diff' && pane.type !== 'scratchpad' && pane.type !== 'csv') return false;
            if (isUsingExternalEditor(pane)) return false;
            setFindRequest((current) =>
                current?.paneID === paneID ? { paneID, seq: current.seq + 1 } : { paneID, seq: 1 }
            );
            return true;
        };

        /**
         * TERM-043's upload, factored out of `pasteImage` so #81's paste action can reach it
         * too: a clipboard holding a PNG and no text takes this route from both entry points.
         */
        const uploadPastedImage = (paneID: string, file: Blob): true => {
            void file
                .arrayBuffer()
                .then(async (buffer) => {
                    const bytes = new Uint8Array(buffer);
                    // Chunked so a multi-megabyte screenshot does not blow the call stack the
                    // way `String.fromCharCode(...bytes)` would.
                    let binary = '';
                    for (let index = 0; index < bytes.length; index += 8192) {
                        binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
                    }
                    const reply = await commands.pasteImage({ paneID, data: btoa(binary) });
                    if (!isOkReply(reply)) notifyFailure('Paste image', replyError(reply));
                })
                .catch((error: unknown) => {
                    notifyFailure('Paste image', error instanceof Error ? error.message : String(error));
                });
            return true;
        };

        /**
         * #81 / #382: terminal-surface.md §12.2's resolution order, run against the real clipboard
         * (`readClipboardForPaste`, the one copy of it, which a remote host's pane runs too).
         *
         * 1. a non-empty string goes through the daemon's paste pipeline (`drop-text`), which is
         *    where the bracketed-paste envelope and the sync-input mirror already are;
         * 2. no text but a PNG takes TERM-043's image route;
         * 3. neither, but files on the pasteboard (CleanShot's Copy: a file link and no text):
         *    this window's shell reads their paths, and they are typed as a drop of the same files
         *    types them (#382);
         * 4. none of those is a toast saying so.
         *
         * A refused or unavailable clipboard is reported rather than swallowed, and so is an empty
         * one: the chord is consumed before the read resolves, so a silent outcome would be a dead
         * paste with no explanation anywhere.
         */
        const pasteClipboardInto = async (paneID: string): Promise<void> => {
            const original = selectPane(store.getState(), paneID);
            // The reads below can take a while (the shell's answer most of all): nothing is typed
            // into a pane closed or replaced meanwhile, which may have kept its id.
            const stillThere = (): boolean => {
                const pane = selectPane(store.getState(), paneID);
                return pane !== null && pane.createdAt === original?.createdAt && pane.type === original.type;
            };
            let found: ClipboardPaste;
            try {
                found = await readClipboardForPaste({
                    clipboard: navigator.clipboard as Clipboard | undefined,
                    readFiles: droppedFiles === null ? null : () => droppedFiles.resolveClipboard(),
                    // #264: a read refused because a window just brought back has not told this
                    // page it is focused yet waits once for the focus, rather than losing the
                    // paste. The wait can outlast the target: after it, paste only into the pane
                    // that is still focused and still a live terminal.
                    focus: { view: browserPasteFocusView(), stillTarget: () => paneHandle(paneID) !== null && focused() === paneID }
                });
            } catch (error: unknown) {
                if (error instanceof PasteSupersededError || error instanceof PasteTargetChangedError) {
                    warnPasteTypedNothing(error.message);
                    return;
                }
                warnPasteTypedNothing('the clipboard read was refused', pasteFailureDetail(error));
                notifyFailure('Paste', error instanceof Error ? error.message : String(error));
                return;
            }
            if (!stillThere()) {
                warnPasteTypedNothing('the pane changed while the clipboard was read');
                return;
            }
            if (found.kind === 'text') run('Paste', commands.dropText({ paneID, text: found.text }));
            else if (found.kind === 'image') uploadPastedImage(paneID, found.image);
            else if (found.kind === 'paths') {
                if (found.text !== null) run('Paste', commands.dropText({ paneID, text: found.text }));
                else warnPasteTypedNothing(found.notice ?? 'no copied file has a path that can be typed');
                if (found.notice !== null) notifyFailure('Paste', found.notice);
            } else {
                warnPasteTypedNothing(found.notice);
                notifyFailure('Paste', found.notice);
            }
        };

        const workspacesActions = createWorkspacesActions({ store, commands, run, notifyFailure, activateWorkspaceAndReveal, setSidebarVisible, lifecycle: workspacesLifecycle });
        const localTabTarget = (): TabTarget => ({
            commands,
            workspace: activeWorkspace(),
            focusedPaneID: focused(),
            workspaces: sidebarWorkspaceOrder(store.getState().daemon.state)
                .map((id) => store.getState().daemon.state.workspaces.find((candidate) => candidate.id === id))
                .filter((candidate): candidate is WorkspaceState => candidate !== undefined)
        });
        /*
         * The phone layout ignores the DESKTOP remote selection: one left over from the desktop
         * layout (an iPad that lost its mouse) must not take the local tab chips, palette and
         * chords to the paired daemon. The phone drives a paired host's tabs through its own host
         * path (`PhoneShell`), so while it shows one these act on nothing rather than on the
         * local workspace hidden behind it.
         */
        const tabTarget = (): TabTarget => {
            if (phoneActiveRef.current) {
                return phoneRemoteSelectedRef.current ? { commands, workspace: null, focusedPaneID: null } : localTabTarget();
            }
            return tabTargetFor(remoteSelectionRef.current, activeRemoteRef.current, localTabTarget);
        };
        return {
            ...createInspectorActions({ commands, activeWorkspace, focusedPaneID: focused, run, refresh: inspectorData.refresh }),
            ...createToolbarActions({ commands, activeWorkspaceID, focusedPaneID: focused, run, setInspectorVisible }),
            /*
             * workspace-feature.md §12: the tab bar, ⌥⌘T and friends, the menus and the palette.
             * They act on whichever workspace fills the pane area: this daemon's, or, while a
             * paired daemon's workspace is selected (§1.7), that one over its own connection
             * (`app/remote-tabs.ts`), so no tab gesture reaches the hidden local workspace.
             */
            ...createWorkspaceTabActions({
                commands: { raw: (payload) => tabTarget().commands.raw(payload) },
                activeWorkspace: () => tabTarget().workspace,
                focusedPaneID: () => tabTarget().focusedPaneID,
                workspaces: () => tabTarget().workspaces ?? [],
                run,
                confirmClose: confirmTabClose,
                closeOwner: () => {
                    const owner = tabTarget().runtime;
                    return owner === undefined ? undefined : tabCloseOwner(owner);
                }
            }),
            ...workspacesActions,
            focusPane(paneID: string | null): boolean {
                const id = activeWorkspaceID();
                if (id === null) return false;
                runtime.focusPane(id, paneID);
                return true;
            },

            focusStep(delta: 1 | -1): boolean {
                const current = activeWorkspace();
                if (current === null) return false;
                const order = layoutPaneOrder(current);
                if (order.length === 0) return false;
                const at = order.indexOf(focused() ?? '');
                const next = order[(((at < 0 ? 0 : at) + delta + order.length) % order.length)];
                if (next === undefined) return false;
                runtime.focusPane(current.id, next);
                return true;
            },

            splitPane(paneID: string, direction: SplitDirection): boolean {
                return run('Split pane', commands.splitPane({ paneID, direction }));
            },

            splitFocused(direction: SplitDirection): boolean {
                const paneID = focused();
                if (paneID === null) return false;
                return run('Split pane', commands.splitPane({ paneID, direction }));
            },

            createPane(): boolean {
                const id = activeWorkspaceID();
                if (id === null) return false;
                return run('New pane', commands.createPane({ workspace: id }));
            },

            closePane(paneID: string): boolean {
                return run('Close pane', commands.closePane({ paneID }));
            },

            /**
             * ⌘W (TERM-077 / WS-109), with the session-aware delete gate (§11).
             *
             * On the LAST pane of a workspace, closing the pane deletes the WORKSPACE instead —
             * anything else leaves an empty workspace showing the grid's "No panes" placeholder,
             * which is the state the sweep found. The alert only comes up when that workspace
             * has agent panes and `confirm-workspace-delete` is on; otherwise ⌘W deletes silently.
             *
             * §WS-156: this is the ONE route that may reach zero workspaces, which is the Swift's
             * own asymmetry (the CLI and the sidebar's Delete both refuse at one) and the only
             * way to arrive at §APP-067's "No workspace selected" state. `allowLast` says so on
             * the wire; the daemon's guard is otherwise unchanged.
             *
             * A workspace that is ALREADY empty (its last shell exited, or its last pane went by
             * the header's ×) takes the same delete: there is no focused pane, but declining
             * here answers the shell's Close row "nothing to close", and it closes the window.
             *
             * For the same reason, several panes and no focus (a workspace mid-delta, or one whose
             * panes fell out of its layout) consumes the chord and closes nothing: there is no
             * pane the user chose, and the window is never the answer while a workspace shows.
             */
            closeFocused(): boolean {
                const workspace = activeWorkspace();
                if (workspace === null) return false;
                if (workspace.panes.length > 1) {
                    const paneID = focused();
                    if (paneID === null) return true;
                    return run('Close pane', commands.closePane({ paneID }));
                }
                const agents = workspaceAgentSummary(workspace);
                const general = store.getState().settings.value.general;
                const askAgents = agents.total > 0 && general.confirmWorkspaceDeleteWhenActive;
                const gate = (worktrees: readonly WorktreeCleanupCandidate[] | null): void => {
                    setCloseGate({ workspaceID: workspace.id, name: workspace.name, agents, allowLast: true, askAgents, worktrees });
                };
                /*
                 * graft-git.md §8.7: with `workspace-delete-worktrees = ask` and a row that could be
                 * a linked worktree, the plan decides whether ⌘W stops to ask: a gate only when
                 * there is something to choose (or agents to warn about). A workspace that only
                 * works in a main checkout still closes at once, without waiting on git.
                 */
                if (general.workspaceDeleteWorktrees === 'ask' && mayHaveLinkedWorktrees(store.getState().daemon.state, [workspace.id])) {
                    if (closePlanRef.current === workspace.id) return true;
                    closePlanRef.current = workspace.id;
                    void commands.worktreeCleanupPreview({ workspaceIDs: [workspace.id] }).then(
                        (reply) => {
                            closePlanRef.current = null;
                            const candidates = parseWorktreeCleanupPreview(reply) ?? [];
                            if (askAgents || candidates.length > 0) gate(candidates);
                            else workspacesActions.deleteWorkspace(workspace.id, { allowLast: true, cleanup: null });
                        },
                        () => {
                            closePlanRef.current = null;
                            // No plan: never remove anything unasked, but do not strand the ⌘W.
                            if (askAgents) gate(null);
                            else workspacesActions.deleteWorkspace(workspace.id, { allowLast: true, cleanup: null });
                        }
                    );
                    return true;
                }
                if (askAgents) {
                    gate(null);
                    return true;
                }
                // `remove` (or nothing to ask): the setting decides inside the action.
                return workspacesActions.deleteWorkspace(workspace.id, { allowLast: true });
            },

            renamePane(paneID: string, name: string): boolean {
                return run('Rename pane', commands.renamePane({ paneID, name }));
            },

            toggleZoom(paneID: string): boolean {
                return run('Zoom pane', commands.toggleZoom({ paneID }));
            },

            toggleZoomFocused(): boolean {
                const paneID = focused();
                if (paneID === null) return false;
                return run('Zoom pane', commands.toggleZoom({ paneID }));
            },

            movePaneDirection(direction: 'left' | 'right' | 'up' | 'down'): boolean {
                const paneID = focused();
                if (paneID === null) return false;
                return run('Move pane', commands.movePane({ paneID, direction }));
            },

            movePaneAdjacent(paneID: string, anchorID: string, zone: DropZone): boolean {
                return run(
                    'Move pane',
                    commands.movePaneAdjacent({
                        target: paneID,
                        anchor: anchorID,
                        zone: wireEdgeForDropZone(zone)
                    })
                );
            },

            setSplitRatio(paneID: string, share: number): boolean {
                return run('Resize pane', commands.setSplitRatio(paneID, share));
            },

            /**
             * §LAY-061 — the same drag, addressed by SPLIT PATH. Used for the dividers
             * `setSplitRatio` cannot express: `pane-resize` names a pane and only ever resolves
             * that pane's *enclosing* split, so a divider whose two children are both splits
             * (the root of a 2×2 `tiled` layout) is unreachable through it.
             */
            setSplitRatioAtPath(splitPath: string, ratio: number): boolean {
                const workspace = activeWorkspace();
                if (workspace === null) return false;
                return run(
                    'Resize pane',
                    commands.setSplitRatioAtPath({ workspaceID: workspace.id, splitPath, ratio, tabID: activeTabIDOf(workspace) })
                );
            },

            /**
             * ⌘E / the header's pencil-eye button (content-panes.md §4.1). The mode lives in the
             * daemon, so the toggle reads the pane's current `isEditing` and asks for the other
             * one; a non-markdown pane declines, which lets the keystroke fall through.
             */
            toggleMarkdownEdit,

            toggleMarkdownEditFocused(): boolean {
                const paneID = focused();
                if (paneID === null) return false;
                return toggleMarkdownEdit(paneID);
            },

            /** The diff header's refresh button (§5.2 trigger 2) — re-runs `git diff`. */
            refreshDiff(paneID: string): boolean {
                return runTask('Refresh diff', content.refresh(paneID));
            },

            /**
             * #324: a csv pane's header-row toggle (the header button). The grid's document state
             * is authoritative when it is on screen; the persisted pane field answers otherwise.
             */
            toggleCsvHeaderRow(paneID: string): boolean {
                const pane = selectPane(store.getState(), paneID);
                if (pane === null || pane.type !== 'csv') return false;
                const on = csv.peek(paneID)?.headerRow ?? pane.csvHeaderRow;
                return runTask('Header row', csv.setHeaderRow(paneID, !on));
            },

            /**
             * A scratchpad's renderer toggle (the header button): plain text, or a plugin
             * renderer, for that pane in this client. Its body offers the toggle; false when none
             * is on screen.
             */
            toggleDocumentRenderer(paneID: string): boolean {
                return toggleDocumentRenderer(paneID);
            },

            /** A scratchpad's wrap toggle (the header button, content-panes.md §7). */
            toggleScratchpadWrap(paneID: string): boolean {
                const pane = selectPane(store.getState(), paneID);
                if (pane === null || pane.type !== 'scratchpad') return false;
                return runTask('Line wrap', content.setWrap(paneID, !pane.scratchpadWrap));
            },

            /**
             * §3.16 — the header's +/- buttons and ⌘= / ⌘- / ⌘0. Only a markdown pane in VIEW
             * mode has a preview font size, so anything else declines and the keystroke falls
             * through to the pane (the same conditional-binding rule ⌘E follows).
             */
            setFontSize(paneID: string, step: FontSizeStep): boolean {
                const pane = selectPane(store.getState(), paneID);
                if (pane === null || pane.type !== 'markdown' || pane.isEditing) return false;
                return runTask('Font size', content.setFontSize(paneID, step));
            },

            setFontSizeFocused(step: FontSizeStep): boolean {
                const paneID = focused();
                if (paneID === null) return false;
                const pane = selectPane(store.getState(), paneID);
                if (pane === null || pane.type !== 'markdown' || pane.isEditing) return false;
                return runTask('Font size', content.setFontSize(paneID, step));
            },

            /**
             * §3.13 / §4.4: ⌘F over a content pane opens ITS find bar. The needle, the marks and
             * the counts are per client (they live in the pane's iframe or editor and its host
             * component), so this only nudges the pane that has focus; a terminal pane declines
             * and the binding falls through to whatever the terminal search will be.
             */
            openFind(): boolean {
                const paneID = focused();
                return paneID !== null && openContentFind(paneID);
            },

            /**
             * The 600 ms focus-dwell acknowledgment (agent-lifecycle.md §5.8). The grid runs the
             * timer (it knows which pane this client shows); the daemon owns the mutation, so a
             * cleared status reaches every other client as a delta.
             */
            dwellClear(paneID: string): boolean {
                return run('Clear pane status', commands.clearPaneStatus({ paneID }));
            },

            /** The same acknowledgment for a workspace's hand-set status (§5.10), on a visit. */
            dwellClearWorkspace(workspaceID: string): boolean {
                return run('Clear workspace status', commands.clearWorkspaceStatus({ workspaceID }));
            },

            // ── terminal search (TERM-113…TERM-120) ─────────────────────────────────
            //
            // The daemon owns everything a person reads off the overlay: which pane hosts the
            // bar, the needle, the total and the selected index all live on the workspace and
            // ride the delta stream, so a second window watching the same pane shows the same
            // counter. What comes back in the REPLY is the one thing that is not state — where
            // the selected match sits — and it is applied to this client's renderer only.

            /**
             * ⌘F. One binding, three backends — the split the Swift reducer makes by pane type
             * (`WorkspaceFeature.swift:1742-1835`): a content pane's find runs in the client (a
             * markdown/diff preview's inside its own sandboxed frame, an editor's over the buffer
             * it holds), a terminal's runs against the daemon's scrollback buffer, and a web
             * pane's runs in the host's `webContents` (`webAct.openFind`, ahead of this).
             */
            toggleSearch(): boolean {
                const paneID = focused();
                if (paneID === null) return false;
                const pane = selectPane(store.getState(), paneID);
                if (pane === null) return false;
                if (openContentFind(paneID)) return true;
                if (pane.type !== 'shell') return false;
                const id = activeWorkspaceID();
                if (id === null) return false;
                setSearchReveal(null);
                // A session's case flag dies with the session: a bar reopened later is the bar the
                // native one always was, insensitive, whoever draws it.
                setSearchCaseSensitive(false);
                // And so does a needle typed into it: a toggle either closes the session or opens
                // a fresh one, and neither may inherit the last one's half-sent needle.
                searchNeedleRef.current.cancel();
                return run('Search', commands.toggleTerminalSearch({ workspaceID: id }));
            },

            /** Escape / the ✕. Declines when no bar is open so the keystroke falls through. */
            closeSearch(): boolean {
                const workspace = activeWorkspace();
                if (workspace === null || workspace.searchingPaneID === null) return false;
                // §TERM-116: a deferred short needle must not land after the bar has gone.
                searchNeedleRef.current.cancel();
                setSearchReveal(null);
                setSearchCaseSensitive(false);
                return run('Search', commands.closeTerminalSearch({ workspaceID: workspace.id }));
            },

            /**
             * §TERM-116. The needle is DEBOUNCED below three characters (300 ms), exactly as
             * `WorkspaceFeature.swift:1775-1781` does, because the port's search is a socket
             * round trip that flushes the pane's write queue and scans up to 10 000 lines: a
             * one-character needle typed into a full buffer used to cost one full scan per
             * keystroke. `search-needle.ts` owns the rule (and the shared cancel-in-flight);
             * the field itself never lags, because the overlay echoes the draft locally.
             */
            setSearchNeedle(needle: string): boolean {
                if (activeWorkspaceID() === null) return false;
                searchNeedleRef.current.push(needle);
                return true;
            },

            stepSearch(direction: 'next' | 'prev'): boolean {
                const workspace = activeWorkspace();
                const paneID = workspace?.searchingPaneID ?? null;
                if (workspace === null || paneID === null) return false;
                void commands.stepTerminalSearch({ workspaceID: workspace.id, direction, caseSensitive: searchCaseRef.current }).then(
                    (reply) => {
                        if (!isOkReply(reply)) {
                            notifyFailure('Search', replyError(reply));
                            return;
                        }
                        const match = replySearchMatch(reply);
                        if (match === null) return;
                        // A fresh seq every time: Return on the SAME match has to scroll back to
                        // it after the user has scrolled away.
                        searchRevealSeqRef.current += 1;
                        setSearchReveal({
                            paneID,
                            linesFromBottom: match.linesFromBottom,
                            col: match.col,
                            length: match.length,
                            line: match.line,
                            selected: replyNumber(reply, 'selected') ?? null,
                            seq: searchRevealSeqRef.current
                        });
                    },
                    (error: unknown) => {
                        notifyFailure('Search', error instanceof Error ? error.message : String(error));
                    }
                );
                return true;
            },

            /**
             * The case toggle a `pane.search` presenter offers, and nothing else reaches.
             *
             * Setting the flag is not enough on its own: `case_sensitive` is a REQUEST parameter,
             * so the counts the daemon already published were computed with the old one. Re-sending
             * the needle is what recounts, and it is sent immediately rather than through the
             * debounce, because a toggle is one gesture rather than a keystroke in a run.
             *
             * THE needle is the one the user typed last, not the one the daemon has. A short needle
             * still waiting out its 300 ms is FLUSHED with the new flag rather than cancelled -
             * cancelling it left the daemon counting the previous needle while the field showed the
             * new one, for good - and a needle already on the wire is re-sent from the draft, because
             * re-sending the daemon's older needle would put it back after the newer one lands.
             */
            setSearchCaseSensitive(on: boolean): boolean {
                const workspace = activeWorkspace();
                if (workspace === null || workspace.searchingPaneID === null) return false;
                if (searchCaseRef.current === on) return true;
                searchCaseRef.current = on;
                setSearchCaseSensitive(on);
                setSearchReveal(null);
                // The scheduler reads `searchCaseRef`, which already carries the new flag.
                if (searchNeedleRef.current.flush()) return true;
                return run(
                    'Search',
                    commands.setTerminalSearchNeedle({
                        workspaceID: workspace.id,
                        needle: liveSearchNeedle(workspace.searchingPaneID, workspace.searchNeedle),
                        caseSensitive: on
                    })
                );
            },

            // ── reopen / scratchpad / pane menu (TERM-075, CONT-113, TERM-107…111) ───

            /** ⇧⌘T. The daemon pops its undo stack and replays the agent resume (AGNT-072). */
            reopenClosedPane(): boolean {
                const workspace = activeWorkspace();
                if (workspace === null) return false;
                // An empty stack is not a failure worth a toast, and the daemon publishes the
                // depth (`recentlyClosedCount`) precisely so the client can stay quiet about it.
                if (recentlyClosedCount(workspace) <= 0) return false;
                return run('Reopen pane', commands.reopenClosedPane({ workspaceID: workspace.id }));
            },

            /** ⇧⌘N — a "Scratchpad" pane split off the focused one, already in edit mode. */
            createScratchpad(): boolean {
                const id = activeWorkspaceID();
                if (id === null) return false;
                return run('New scratchpad', commands.createScratchpad({ workspaceID: id }));
            },

            /**
             * "Copy Working Directory" (TERM-111). The Clipboard API needs a secure context; a
             * menu click supplies the gesture, but a plain-HTTP client has no `clipboard` at
             * all, so a refusal is reported rather than swallowed.
             */
            /**
             * "New Web Pane" — the header's globe button and the context menu's item (WEB-011).
             *
             * `target` is the pane the new one splits off and `direction` which way: the globe
             * splits right on a plain click and DOWN on ⇧-click, and the context menu is always
             * right. Swift does this in-process (`openWebPanePath(url:fromPaneID:direction:)`);
             * here the same two arguments ride the `web-open` verb, which is why the ⇧ is a real
             * vertical split rather than a hint the daemon drops. `pane_id` still scopes which
             * workspace the pane lands in — it is what a CLI caller sends, and it is the only
             * routing input when no anchor is named.
             */
            newWebPane(paneID: string, direction: 'horizontal' | 'vertical' = 'horizontal'): boolean {
                return run(
                    'New web pane',
                    commands.raw({
                        command: 'web-open',
                        url: 'about:blank',
                        private: false,
                        pane_id: paneID,
                        target: paneID,
                        direction,
                        // #295: the wire default is a background open; this one is a gesture.
                        focus: true,
                        // #375: and a person's, so what this pane goes on to load is history.
                        gesture: true
                    })
                );
            },

            /**
             * §SET-145 / §APP-021 / §WEB-154 — `open_web_pane` (⌘⇧O): the keyboard route to the
             * same blank web pane the header globe and the pane context menu open. The anchor is
             * the focused pane, else any pane of the active workspace — `pane_id` only scopes
             * which workspace the new pane lands in, and without one the daemon would fall back
             * to a `lastActiveWorkspaceID` it may never have been told.
             */
            newWebPaneFocused(): boolean {
                const paneID = focused() ?? activeWorkspace()?.panes[0]?.id ?? null;
                if (paneID === null) return false;
                return run(
                    'New web pane',
                    commands.raw({
                        command: 'web-open',
                        url: 'about:blank',
                        private: false,
                        pane_id: paneID,
                        focus: true,
                        gesture: true
                    })
                );
            },

            /**
             * §CONT-133 — `open_diff` (default unbound): a diff pane for the FOCUSED pane's
             * working directory, unscoped (no `target_path`), which is what the Swift menu item
             * does. The inspector's plusminus (`openRepoDiff`) is the same verb scoped to a repo.
             */
            openDiffForFocusedPane(): boolean {
                const paneID = focused() ?? activeWorkspace()?.panes[0]?.id ?? null;
                if (paneID === null) return false;
                const pane = selectPane(store.getState(), paneID);
                if (pane === null || pane.workingDirectory === '') return false;
                return run('Open diff', commands.openDiff({ repoPath: pane.workingDirectory, paneID }));
            },

            copyWorkingDirectory(paneID: string): boolean {
                const pane = selectPane(store.getState(), paneID);
                if (pane === null) return false;
                const clipboard = globalThis.navigator?.clipboard;
                if (clipboard === undefined) {
                    notifyFailure('Copy working directory', 'this browser exposes no clipboard');
                    return true;
                }
                void clipboard.writeText(pane.workingDirectory).catch((error: unknown) => {
                    notifyFailure(
                        'Copy working directory',
                        error instanceof Error ? error.message : String(error)
                    );
                });
                return true;
            },

            /**
             * "Open in Finder" (TERM-110). A markdown/diff/csv/image pane with a file path REVEALS that
             * file inside its folder; everything else opens the pane's working directory. Only
             * the Electron shell can act on it, so the menu item is hidden in a plain browser.
             */
            revealPane(paneID: string): boolean {
                const pane = selectPane(store.getState(), paneID);
                if (pane === null) return false;
                const file =
                    (pane.type === 'markdown' || pane.type === 'diff' || pane.type === 'csv' || pane.type === 'image') &&
                    pane.filePath !== null &&
                    pane.filePath !== ''
                        ? pane.filePath
                        : null;
                return run(
                    'Open in Finder',
                    commands.revealPath({ path: file ?? pane.workingDirectory, select: file !== null })
                );
            },

            /** The context menu's Status submenu (TERM-107 / AGNT-057). Shell panes only. */
            setPaneStatus(paneID: string, status: 'idle' | 'running' | 'waitingForInput'): boolean {
                return run('Set pane status', commands.setPaneStatus({ paneID, status }));
            },

            /** The context menu's "Move to Workspace ▸" (TERM-108). */
            movePaneToWorkspace(paneID: string, workspaceID: string): boolean {
                return run('Move pane', commands.movePaneToWorkspace({ paneID, workspace: workspaceID }));
            },

            /** The context menu's Exclude / Include in Sync (TERM-109). */
            setSyncExcluded(paneID: string, excluded: boolean): boolean {
                const id = activeWorkspaceID();
                if (id === null) return false;
                return run(
                    'Synchronise input',
                    commands.setSyncExcluded({ target: paneID, excluded, workspace: id })
                );
            },

            /** The header's restart button: the daemon types the pane's resume command. */
            restartAgent(paneID: string): boolean {
                return run('Restart agent', commands.restartPaneAgent({ paneID }));
            },

            togglePalette(): boolean {
                // §3.3: the palette is a REQUEST now, owned by whoever raised it: here the
                // window's own keymap (⌘P) and the native menu row that shares this verb.
                surface.palette.toggle({ id: 'native:shortcut', kind: 'native', displayName: 'Command Palette' });
                return true;
            },

            // ── file opening (CONT-120…122, APP-020/APP-103) ─────────────────────────

            /**
             * ⌘O / File ▸ Open… (CONT-120; #324 widened it from markdown to csv/tsv too).
             *
             * Inside the Electron shell this asks the shell for a NATIVE open panel, the long
             * way round: the shell has no preload, so the request travels client → daemon →
             * shell, the shell runs `dialog.showOpenDialog` and sends the chosen path back as an
             * ordinary `open` verb (`daemon/src/ws/desktop.ts` documents the loop).
             *
             * In a plain browser there is no shell to ask and `<input type=file>` is NOT an
             * equivalent — it yields bytes, and the daemon needs a path on ITS filesystem, which
             * may be another machine entirely. So a browser gets an honest prompt for a path.
             */
            openFile(): boolean {
                if (shellWindowRef.current !== null) {
                    return run(
                        'Open file',
                        commands.shellAction({
                            action: 'open-file-dialog',
                            windowID: shellWindowRef.current,
                            paneID: focused()
                        })
                    );
                }
                const typed = globalThis.prompt?.(
                    `${OPEN_PANEL_MESSAGE} - type a path on the machine running kelpid`
                );
                const path = typed?.trim() ?? '';
                if (path === '') return true;
                const caller = focused();
                return run(
                    'Open file',
                    commands.openFile({ path, ...(caller === null ? {} : { paneID: caller }) })
                );
            },

            /** A drop that named a `.md` (CONT-121 / APP-103), `.csv` or `.tsv` (#324) path. */
            openDroppedPath(path: string): boolean {
                return run('Open file', commands.openFile({ path }));
            },

            /**
             * ⌘-click on a terminal cell (CONT-122 / TERM-052).
             *
             * The daemon decides: only a `.md` file that exists becomes a pane. Anything else
             * comes back described, and a URL is handed to the OS opener — which is exactly what
             * returning `false` to ghostty's action callback did in the Swift app — or, with
             * `open-links-in = kelpi` (#326), to a web pane beside the clicked one.
             *
             * #83: a ⌘-click that was AIMED at a link and opened nothing now says so. The gate
             * is the daemon's `reason`, never "opened is none", because a ⌘-click also lands on
             * prose and on empty screen all day long and a toast for those would be noise. Two
             * cases have one: a link with a scheme we refuse to hand the OS, and a URL a TUI's
             * box border cut in half (which used to open the truncated address instead).
             *
             * #328: `via` is the daemon that owns the pane when it is not this window's (a remote
             * workspace's pane, from its handle). Its answer is read the same way, with one
             * difference: a URL always goes to this machine's browser, because a web pane on
             * that daemon would draw its page in that machine's desktop shell, not here. A
             * `markdown`, `csv` or `image` answer opened the pane on that daemon, in its own
             * workspace, which this window already shows.
             */
            openTerminalTarget(paneID: string, cell: TerminalCell, via?: TerminalLinkCommands): boolean {
                void (via ?? commands).openTerminalTarget({ paneID, row: cell.row, col: cell.col, history: cell.history }).then(
                    (reply) => {
                        if (!isOkReply(reply)) {
                            notifyFailure('Open path', replyError(reply));
                            return;
                        }
                        // #327: a daemon older than history clicks read its live screen's row.
                        if (replyIgnoredHistory(reply, cell.history)) {
                            notifyFailure(
                                'Open link',
                                'this pane\'s daemon is older than this window and cannot open links in history; scroll to the bottom and try again'
                            );
                            return;
                        }
                        const opened = replyText(reply, 'opened');
                        if (opened === 'external') {
                            const url = replyText(reply, 'url');
                            if (url === undefined) return;
                            // #326: `open-links-in` picks where; the system browser by default.
                            if (via === undefined && store.getState().settings.value.general.openLinksIn === 'kelpi') {
                                actRef.current.openLinkInWebPane(paneID, url);
                            } else {
                                globalThis.open?.(url, '_blank', 'noreferrer');
                            }
                            return;
                        }
                        if (opened === 'missing') {
                            notifyFailure('Open path', `${replyText(reply, 'path') ?? 'that file'} does not exist`);
                            return;
                        }
                        const reason = replyText(reply, 'reason');
                        if (reason === 'link-not-http') {
                            const link = replyText(reply, 'link') ?? replyText(reply, 'token') ?? 'that link';
                            notifyFailure('Open link', `${link} is not an http(s) address, so nothing was opened`);
                            return;
                        }
                        // #327: a click in history on a row the daemon could not find again.
                        if (reason === 'history-moved') {
                            notifyFailure(
                                'Open link',
                                'that line of history no longer lines up with the pane\'s copy of it, so nothing was opened'
                            );
                            return;
                        }
                        if (reason === 'link-clipped') {
                            const token = replyText(reply, 'token') ?? 'that link';
                            notifyFailure(
                                'Open link',
                                `${token} runs into the box border, so it is probably cut off; nothing was opened`
                            );
                        }
                    },
                    (error: unknown) => {
                        notifyFailure('Open path', error instanceof Error ? error.message : String(error));
                    }
                );
                return true;
            },

            /**
             * #326: the link menu's three actions. "Open in Kelpi" is a new tab of the web pane
             * the workspace already has (`reuse`, unless `links-reuse-web-pane` is off), else a
             * web pane beside the pane the link was clicked in; either way it is shown and focused (a gesture, #295). "Open in Browser"
             * is exactly the ⌘-click path above; "Copy Link" writes the URL, nothing else.
             */
            openLinkInWebPane(paneID: string, url: string): boolean {
                return run(
                    'Open link',
                    commands.raw({
                        command: 'web-open',
                        url,
                        private: false,
                        pane_id: paneID,
                        target: paneID,
                        direction: 'horizontal',
                        focus: true,
                        gesture: true,
                        ...(store.getState().settings.value.general.linksReuseWebPane ? { reuse: true } : {})
                    })
                );
            },

            openLinkInBrowser(url: string): boolean {
                globalThis.open?.(url, '_blank', 'noreferrer');
                return true;
            },

            copyLink(url: string): boolean {
                const clipboard = navigator.clipboard as Clipboard | undefined;
                if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
                    notifyFailure('Copy link', 'this window has no clipboard access');
                    return false;
                }
                void clipboard.writeText(url).catch((error: unknown) => {
                    notifyFailure('Copy link', error instanceof Error ? error.message : String(error));
                });
                return true;
            },

            /** CONT-081: host `$VISUAL`/`$EDITOR` on this markdown pane's file. */
            openExternalEditor(paneID: string): boolean {
                return run('Open in $EDITOR', commands.markdownExternalEditor({ paneID, action: 'open' }));
            },

            /** CONT-090: end the session — the PTY dies and the pane returns to preview. */
            closeExternalEditor(paneID: string): boolean {
                return run('Close editor', commands.markdownExternalEditor({ paneID, action: 'close' }));
            },

            // ── the ••• menu's shell + daemon items (APP-053/APP-054) ────────────────

            /** APP-054: rebind the control listeners. Every PTY survives; only the CLI transport cycles. */
            restartControlServer(): boolean {
                void commands.restartControlServer().then(
                    (reply) => {
                        if (!isOkReply(reply)) {
                            notifyFailure('Restart Socket Server', replyError(reply));
                            return;
                        }
                        notifyFailure(
                            'Socket server restarted',
                            `listening again on ${replyText(reply, 'socket_path') ?? 'the control socket'}`
                        );
                    },
                    (error: unknown) => {
                        notifyFailure(
                            'Restart Socket Server',
                            error instanceof Error ? error.message : String(error)
                        );
                    }
                );
                return true;
            },

            /**
             * TERM-040: a path dropped onto a terminal is TYPED, not opened, whether the drag named
             * it as text or the shell read it off a Finder drop's `File` (#288). Bare, because the
             * user is composing a command around it, and that is what the Swift drop did. Via
             * `drop-text`, not `pane-send --bare`: a drop is mirrored into sync siblings like a
             * paste (terminal-surface.md §8.2 / §12.4), a `pane send` never is (#51).
             */
            typeDroppedPaths(paneID: string, text: string): boolean {
                return run('Drop path', commands.dropText({ paneID, text }));
            },

            /**
             * #81 - ⌘C over a terminal selection.
             *
             * Reads the FOCUSED pane's selection live (`terminal/pane-registry.ts`) and writes it
             * to this machine's clipboard. Two `false` returns, and both are the dispatcher's
             * fall-through rather than a swallow (§7.2 step 7):
             *
             *  - the focused pane has no terminal renderer (markdown, diff, web, or a terminal
             *    whose engine is still opening), so ⌘C keeps meaning the Edit menu's Copy;
             *  - the selection is EMPTY, which is macOS's own answer to ⌘C with nothing
             *    selected: nothing happens.
             *
             * The empty case deliberately does NOT synthesise `0x03`. #81 floated that, and it
             * is unsafe here: mouse reporting clears the selection on every press
             * (`TerminalPane.tsx`, ghostty's `Surface.zig:3850-3852` rule), so in an agent pane
             * the selection is empty far more often than not, and a ⌘C that sometimes sends
             * SIGINT would interrupt the agent the user was trying to copy from. ⌃C is the
             * interrupt and is untouched; the engine passes ⌘C through without encoding it
             * (`input-handler.ts:382-386`), so falling through types nothing.
             */
            copySelection(): boolean {
                const clipboard = navigator.clipboard as Clipboard | undefined;
                return copySelection({
                    focusedPaneID: focused,
                    selectionFor: (paneID) => { const handle = paneHandle(paneID); return handle?.readSelection ? handle.readSelection() : handle?.selection() ?? null; },
                    writeText:
                        clipboard === undefined || typeof clipboard.writeText !== 'function'
                            ? null
                            : (text) => clipboard.writeText(text),
                    writePendingText: deferredClipboardWriter(clipboard),
                    onError: (detail) => notifyFailure('Copy', detail)
                });
            },

            /**
             * #81 - ⌘V into the FOCUSED terminal pane.
             *
             * Kelpi's own paste rather than the Edit menu role's, which pastes into whatever
             * DOM node holds the caret and therefore misses the pane whenever the engine's
             * hidden textarea does not (#35). The bytes go through the daemon's paste pipeline
             * (`daemon/src/pty/input.ts` `sendText`, reached by `drop-text`), which is where the
             * bracketed-paste envelope, the §9.1 paste filter and the sync-input mirror already
             * live and where terminal-surface.md §12.2 says a paste belongs.
             *
             * Asynchronous by necessity: the clipboard cannot be read synchronously, so the
             * chord is consumed first and the resolution order of §12.2 runs after. A clipboard
             * with no text but a PNG takes the image route, which is the same one the window's
             * `paste` listener uses for a drag-dropped or synthetic paste event.
             */
            pasteIntoFocusedPane(): boolean {
                return pasteIntoFocusedPane({
                    focusedPaneID: focused,
                    isTerminalPane: (paneID) => paneHandle(paneID) !== null,
                    deliver: pasteClipboardInto
                });
            },

            /**
             * #82 - the three macOS line-editing chords, as terminal bytes.
             *
             * ⌘⌫ / ⌘← / ⌘→ send `0x15` / `0x01` / `0x05`, which is Ghostty's shipped darwin set
             * (`src/config/Config.zig:7315-7334`). As a BINDING, so it sits above the kitty
             * layer (a bound chord never reaches the pane's interceptor) and so `unbind`
             * restores the fixterm encoding, which is what Ghostty's own comment promises.
             */
            lineEdit(action: KelpiAction): boolean {
                return sendLineEdit(action, {
                    focusedPaneID: focused,
                    writerFor: (paneID) => {
                        const handle = paneHandle(paneID);
                        return handle === null ? null : (data: string) => handle.write(data);
                    }
                });
            },

            /**
             * ⌘K - Clear Screen, Ghostty's darwin `clear_screen`. The daemon clears the pane in its
             * output stream (`daemon/src/term/clear-screen.ts`), so every viewer and every later
             * reattach agree; the window only decides whether the chord is the pane's or the
             * app's (`app/clear-screen.ts` has the alternate-screen rule). A non-terminal pane
             * always gets it.
             */
            clearScreen(): boolean {
                return clearFocusedScreen({
                    focusedPaneID: focused,
                    screenFor: paneHandle,
                    macLike: CLIENT_MAC_LIKE,
                    clear: (paneID) => {
                        run('Clear Screen', commands.clearPane({ paneID }));
                    }
                });
            },

            /** TERM-043 — hand a pasted image to the daemon, which writes it and types its path. */
            pasteImage(paneID: string, file: Blob): boolean {
                return uploadPastedImage(paneID, file);
            },

            /** Install CLI / Check for Updates — things only the Electron shell can do. */
            shellAction(action: 'install-cli' | 'check-for-updates'): boolean {
                return run(
                    action === 'install-cli' ? 'Install CLI' : 'Check for Updates',
                    commands.shellAction({ action, windowID: shellWindowRef.current })
                );
            },

        };
    }, [activateWorkspaceAndReveal, commands, confirmTabClose, content, csv, droppedFiles, inspectorData.refresh, notifyFailure, run, runTask, runtime, store]);

    /**
     * `act` reachable from effects that must not re-subscribe when it is rebuilt (the shell's
     * menu relay). Same pattern as `keyActionsRef` below, and the same reason.
     */
    const actRef = useRef(act);
    actRef.current = act;

    /*
     * agent-lifecycle §5.10: visiting a workspace acknowledges its hand-set Awaiting Input, on
     * the pane's own timer (§5.8) keyed on the active workspace instead of the focused pane. So
     * it arms on a switch or an activation, never on the status change itself, and only while
     * this window is showing that workspace: not a remote daemon's, not one of the phone's roots.
     */
    useFocusDwell({
        paneID: workspace?.id ?? null,
        status: workspace?.status ?? null,
        onDwellClear: act.dwellClearWorkspace,
        enabled: isAppActive(ui) && remoteSelection === null && !(phoneActive && (phoneOffSession || phoneRemoteSelected))
    });

    // ⌃Tab (docs/config-keybindings.md §7.8). The activation
    // sequence breaks same-second ties in the daemon's `lastAccessedAt`. Built once per store and
    // committing through `actRef`: rebuilding it with `act` would drop a gesture in progress.
    const activationSequenceRef = useRef(createActivationSequence());
    const handBackPaneCaretRef = useRef(handBackPaneCaret);
    handBackPaneCaretRef.current = handBackPaneCaret;
    useEffect(() => {
        const note = (): void => activationSequenceRef.current.note(selectActiveWorkspaceID(store.getState()));
        note();
        return store.subscribe(note);
    }, [store]);
    // `useState`, not `useMemo`: the gesture is state, and React may drop a memo. The overlay
    // subscribes to it directly (`RecentWorkspaceSwitcherHost`), so a step does not re-render here.
    const [switcher] = useState(() =>
            createRecentSwitcher({
                order: () => {
                    const state = store.getState();
                    const candidates = selectSidebarWorkspaceIDs(state).flatMap((id) => {
                        const workspace = selectWorkspace(state, id);
                        return workspace === null ? [] : [{ id, lastAccessedAt: workspace.lastAccessedAt }];
                    });
                    return recentWorkspaceOrder(candidates, selectActiveWorkspaceID(state), activationSequenceRef.current.seq);
                },
                commit: (id) => {
                    const state = store.getState();
                    const target = commitTarget(id, selectActiveWorkspaceID(state), (candidate) => selectWorkspace(state, candidate) !== null);
                    // Nothing to activate (back where it started, or the workspace closed): the
                    // switcher held DOM focus and is gone, so the pane needs the caret back.
                    if (target === null) handBackPaneCaretRef.current(selectFocusedPaneID(state));
                    else actRef.current.activateWorkspace(target);
                }
            })
    );
    /**
     * A chord pressed in a web page or a frame arrives here synthesized (`isTrusted` false), and
     * its release follows it on its own: the shell hands a page's keyboard to the window, and a
     * frame passes its keyups on (docs/config-keybindings.md §7.8).
     */
    const stepRecent = (direction: 1 | -1, event: KeyEventLike): boolean => {
        const relayed = event.isTrusted === false;
        const started = switcher.step(direction, heldModifiersFromEvent(event), { relayed });
        // Nothing to switch to, and the chord falls through. A page's chord took the page's
        // keyboard on its way here, so give it back.
        if (!started && relayed) handBackPaneCaretRef.current(selectFocusedPaneID(store.getState()));
        return started;
    };

    // ── terminal mounting ───────────────────────────────────────────────────────────

    const policyRef = useRef(createMountPolicy());
    const [mounted, setMounted] = useState<readonly string[]>(EMPTY_IDS);

    const terminalCandidates = useMemo(
        () =>
            visible.filter((paneID) => {
                const pane = paneByID.get(paneID);
                if (pane === undefined) return false;
                // CONT-081: a markdown pane hosting `$EDITOR` has a real PTY and must be
                // mounted like any terminal — it is `externalEditorCommand`, not the pane type,
                // that decides whether there is a surface to draw.
                return pane.type === 'shell' || pane.externalEditorCommand !== null;
            }),
        [visible, paneByID]
    );
    const candidateKey = terminalCandidates.join(',');

    useEffect(() => {
        const desired = candidateKey.length === 0 ? [] : candidateKey.split(',');
        const decision = policyRef.current.plan({
            desired,
            focusedPaneID,
            ...(mountLimit === undefined ? {} : { limit: mountLimit })
        });
        setMounted((current) => (sameOrder(current, decision.mounted) ? current : decision.mounted));
    }, [candidateKey, focusedPaneID, mountLimit]);

    const mountedSet = useMemo(() => new Set(mounted), [mounted]);

    /*
     * A pane closed while on screen unmounts like any other and leaves a poster behind
     * (`terminal/poster.ts`). Forget the posters of panes that LEAVE this daemon's state, rather
     * than keeping only the ones in it: a remote daemon's panes are never in it, and their
     * posters are as good as any.
     */
    const knownPaneIDsRef = useRef<ReadonlySet<string>>(new Set());
    useEffect(() => {
        const known = new Set(daemon.state.workspaces.flatMap((candidate) => candidate.panes.map((pane) => pane.id)));
        const gone = [...knownPaneIDsRef.current].filter((paneID) => !known.has(paneID));
        knownPaneIDsRef.current = known;
        if (gone.length > 0) forgetTerminalPosters(gone);
    }, [daemon.state.workspaces]);

    // What this client actually shows the user — the daemon uses it for notification
    // suppression and for its "app is active" answer (`ws/sync.ts` `visibilityReport`). It is
    // the LAYOUT-visible set, not the mounted-terminal set: a content pane the user is looking
    // at, and a terminal the mount cap evicted, are both on screen.
    const visibleKey = visible.join(',');
    useEffect(() => {
        if (workspace === null) return;
        runtime.reportVisiblePanes(workspace.id, visibleKey.length === 0 ? [] : visibleKey.split(','));
    }, [runtime, workspace, visibleKey]);

    /*
     * A workspace switch re-asserts focus so the daemon's suppression math knows which pane
     * this client is looking at (its per-connection focus starts empty).
     *
     * Issue #74 - and it is also where the CARET has to be handed over, which is the one
     * cross-workspace jump that never did it. The palette, the status popover, a notification
     * "Open" and the overlay-close paths all hand it explicitly; a switch made by clicking a
     * sidebar row, or by ⌘1 to 9, relied entirely on the incoming panes' own claims, and the
     * clicked ROW goes on holding the DOM caret while they come up (`chrome/Sidebar.tsx`'s
     * mousedown does not `preventDefault`). The hand-off is polite and waits for the destination
     * to mount, so a rename or the filter mid-edit keeps its caret and the pane collects it later
     * through its own armed claim (issue #35).
     */
    const workspaceID = workspace?.id ?? null;
    /*
     * workspace-feature.md §12: a tab switch is the same jump inside a workspace. The daemon's
     * focus already moved with the tab, but this window's report (which notification suppression
     * reads) and the caret have to follow it to the new tab's focused pane, or ⌥⌘] would leave
     * the keyboard in a pane that is no longer on screen.
     */
    const focusKey = workspace === null ? null : `${workspace.id}#${activeTabIDOf(workspace)}`;
    const workspaceFocusRef = useRef<string | null>(null);
    useEffect(() => {
        if (focusKey === null || workspaceFocusRef.current === focusKey) return;
        workspaceFocusRef.current = focusKey;
        const current = selectActiveWorkspace(store.getState());
        if (current === null) return;
        // Observed, not chosen: the daemon already has this focus, so the report is record-only
        // and a late one can never pull another client back to a tab it has left (§12.6).
        runtime.reportObservedFocus(current.id, current.focusedPaneID);
        if (current.focusedPaneID === null) return;
        return handCaretToPaneWhenReady(current.focusedPaneID, props.formFactorWindow);
    }, [focusKey, runtime, store, props.formFactorWindow]);

    /**
     * The engines want concrete colors, so the palette is read off the DOM — but the answer is
     * anchored to the bucket THIS render resolved, never to whatever the stylesheet currently
     * says.
     *
     * Two things make that safe now (run-B L4). `ThemeProvider` stamps `data-kelpi-theme` in a
     * LAYOUT effect, which React flushes before this passive one, so the read sees this
     * commit's bucket rather than the previous one's; and the bucket's own preset is the
     * fallback, so a host that defines no `--kelpi-term-*` variables still gets the right column
     * instead of the dark one. Before both, the first light→dark transition left the terminal
     * painting a `#2B2B2E` foreground on a `#0A0A0C` background — text that reads as SGR-dim.
     */
    /*
     * §APP-014 adds a third layer, and adds it HERE rather than in a parallel path: the
     * daemon's resolved `theme = <name>` palette is merged over the DOM answer, so the theme
     * decides the colours it names and the preset keeps the rest. Because it rides the settings
     * snapshot, a `theme` line edited in the config file (or picked in Settings) re-runs this
     * effect and every mounted renderer takes `setTheme` — live, with no relaunch, which is
     * what libghostty's `ghostty_app_update_config` did for the Swift app.
     */
    const themePalette = settings.appearance.terminalTheme.palette;
    useEffect(() => {
        setTerminalTheme(
            mergeTerminalPalette(resolveTerminalTheme(null, terminalThemePreset(bucket)), themePalette)
        );
    }, [bucket, themePalette]);

    // The ghostty background overrides whatever the chrome palette says, and it must stay an
    // opaque hex: ghostty-web's parser maps `rgba()` (and every other non-hex form) to BLACK.
    // The pane container behind the canvas gets the alpha instead — `paneFill` below — which
    // is exactly the Swift split (renderer takes the color, container takes the opacity, §3.8).
    //
    // APP-012's limit, stated where the reason lives: under a TRANSPARENT window (see the root
    // provider's `windowOpacity`) the desktop shows through the window fill, the grid gutters
    // and the pane padding, but NOT through the terminal's own canvas — the engine paints that
    // with this opaque hex. The Swift app got the other behaviour because libghostty applied
    // `background-opacity` inside the surface; no engine here exposes that, and handing
    // ghostty-web an `rgba()` would paint every terminal black.
    const paneTheme = useMemo<TerminalTheme | undefined>(() => {
        const background = normalizeHexColor(settings.appearance.backgroundColor);
        if (background === null) return terminalTheme;
        return { ...(terminalTheme ?? {}), background };
    }, [terminalTheme, settings.appearance.backgroundColor]);

    /**
     * §N17 — is `paneFill` actually translucent? Then the engine canvas must let it through.
     *
     * The comment above states the port's old limit: "the desktop shows through the window
     * fill, the grid gutters and the pane padding, but NOT through the terminal's own canvas —
     * the engine paints that with this opaque hex". That limit is gone. `ghostty-web`
     * `0.4.0-kelpi.3` implements the `allowTransparency` option it always accepted and never
     * read: with it on, the DEFAULT background is cleared rather than filled, so `paneFill`'s
     * `rgba()` is what shows in every blank cell — the composite libghostty produced inside the
     * surface in the shipped app (`PaneGridView.swift:370-378` leaves a shell pane's wrapper
     * unpainted for exactly that reason). The colour still goes to the engine as an opaque hex
     * (`paneTheme` above): the opacity is the container's job, the palette is the renderer's.
     */
    const paneTransparency = settings.appearance.backgroundOpacity < 1;

    const paneFill = useMemo(
        () => withAlpha(settings.appearance.backgroundColor, settings.appearance.backgroundOpacity),
        [settings.appearance.backgroundColor, settings.appearance.backgroundOpacity]
    );

    /**
     * The fill a CONTENT pane's sandboxed frame paints inside itself (run-B L1).
     *
     * `paneFill` is what the pane container paints, and for a terminal that is the end of it —
     * the canvas composites through it. A markdown/diff document cannot: it is a `srcdoc` frame
     * sandboxed to `allow-scripts`, which gives it an opaque origin, which Chromium isolates
     * into its own process, and an out-of-process frame paints its own surface over a WHITE base
     * rather than inheriting the embedder's transparency (`content/bridge.ts` → `frameBaseStyle`).
     * Flattening the same two colors the container composites — the ghostty background at the
     * ghostty opacity, over the window fill — reproduces that composite as one opaque value, so
     * the document is pixel-identical to the container it can no longer see through.
     */
    const contentDocumentFill = useMemo(
        () =>
            flattenOver(
                settings.appearance.backgroundColor,
                settings.appearance.backgroundOpacity,
                chromeTheme.windowBackground
            ),
        [settings.appearance.backgroundColor, settings.appearance.backgroundOpacity, chromeTheme.windowBackground]
    );

    /**
     * SET-219 / TERM-021 — the user-overridable search-highlight palette.
     *
     * The Swift app laid a Kelpi-managed ghostty defaults file UNDER the user's own config so
     * libghostty resolved `search-background` and friends with the user's value winning. There
     * is no libghostty here: every search highlight this app draws is ours, so the same four
     * colours are kelpi-config keys and this is where they reach the two surfaces that paint a
     * match — the content panes' injected find script, and (below) the terminal's search
     * selection.
     */
    const findPalette = useMemo(
        () => ({
            match: settings.chrome.searchMatchColor,
            matchText: settings.chrome.searchMatchTextColor,
            current: settings.chrome.searchMatchCurrentColor,
            currentText: settings.chrome.searchMatchCurrentTextColor
        }),
        [
            settings.chrome.searchMatchColor,
            settings.chrome.searchMatchTextColor,
            settings.chrome.searchMatchCurrentColor,
            settings.chrome.searchMatchCurrentTextColor
        ]
    );

    /**
     * `paneTheme` with the search-highlight roles filled in (see `renderPane`), for every shell
     * pane whether or not a search is open on it: the colours sit unused until one is, and a
     * theme that does not change when the bar opens is a canvas that is not repainted for it.
     *
     * Undefined while `paneTheme` is, so a pane keeps resolving its palette from the DOM rather
     * than being handed an engine theme that names only these four roles.
     */
    const shellPaneTheme = useMemo<TerminalTheme | undefined>(
        () =>
            paneTheme === undefined
                ? undefined
                : {
                      ...paneTheme,
                      searchBackground: findPalette.match,
                      searchForeground: findPalette.matchText,
                      searchSelectedBackground: findPalette.current,
                      searchSelectedForeground: findPalette.currentText
                  },
        [paneTheme, findPalette]
    );

    // Memoized so `renderPane`'s dependency list only changes when the FONT changes: the
    // engines take a font at construction, so a new object here would rebuild every engine.
    //
    // The user's ghostty `font-family` is the HEAD of a stack, never the whole of it: whatever
    // it is missing — Powerline separators, Nerd Font icons — has to come from the bundled
    // face rather than from tofu, which is exactly what libghostty did for the Swift app
    // (`terminal/fonts.ts`).
    // Primitives, not the settings object: every snapshot builds a new one, and a new object
    // here would rebuild every engine.
    // The xterm engine ignores the key, so it gets none: a change would rebuild its panes for
    // nothing and drop their selection.
    const rowHeightApplies = configuredTerminalEngine() === 'ghostty';
    const cellHeightUnit = rowHeightApplies ? (settings.appearance.cellHeightAdjust?.unit ?? null) : null;
    const cellHeightValue = rowHeightApplies ? (settings.appearance.cellHeightAdjust?.value ?? null) : null;
    const terminalFont = useMemo(
        () => ({
            fontFamily: terminalFontStack(settings.appearance.fontFamily),
            fontSize: settings.appearance.fontSize,
            // ghostty `window-padding-x`/`-y` (Settings ▸ Appearance ▸ Terminal padding);
            // null = the pane's shipped 4px defaults.
            paddingX: settings.appearance.windowPaddingX,
            paddingY: settings.appearance.windowPaddingY,
            // ghostty `adjust-cell-height`; null = rows keep the font's height.
            cellHeightAdjust:
                cellHeightUnit === null || cellHeightValue === null
                    ? null
                    : { unit: cellHeightUnit, value: cellHeightValue }
        }),
        [
            settings.appearance.fontFamily,
            settings.appearance.fontSize,
            settings.appearance.windowPaddingX,
            settings.appearance.windowPaddingY,
            cellHeightUnit,
            cellHeightValue
        ]
    );

    /**
     * #171's ⌥ rule, straight off the snapshot: no memo, because it is one boolean and the pane
     * reads it live rather than rebuilding anything when it changes.
     */
    const optionAsAlt = settings.general.macosOptionAsAlt;

    // ── pane dimensions (the grid's resize badge) ───────────────────────────────────

    const dimensionsRef = useRef(new Map<string, TerminalGeometry>());
    const [, setDimensionsTick] = useState(0);
    /**
     * One App render per FRAME for the pane geometries, however many panes report (issue #78).
     *
     * Both callers land in their own task on a workspace switch: `TerminalPane`'s
     * `setTimeout(0)` visibility effect and its open-resolution handler: so this used to bump
     * App state about 2N times per switch, none of them batched by React because none of them
     * share an event, and every bump is an O(panes) render of the whole tree. The MAP is
     * written synchronously and `getPaneDimensions` reads it through the ref, so no reader ever
     * sees a stale grid; only the paint waits for the frame. See `app/frame-tick.ts`.
     */
    const dimensionsTick = useRef<FrameTick | null>(null);
    dimensionsTick.current ??= createFrameTick(() => setDimensionsTick((tick) => tick + 1));
    useEffect(() => () => dimensionsTick.current?.cancel(), []);

    const onDimensionsChange = useCallback((paneID: string, geometry: TerminalGeometry): void => {
        const previous = dimensionsRef.current.get(paneID);
        if (previous?.cols === geometry.cols && previous.rows === geometry.rows) return;
        dimensionsRef.current.set(paneID, geometry);
        dimensionsTick.current?.request();
    }, []);

    const getPaneDimensions = useCallback(
        (paneID: string): TerminalGeometry | null => dimensionsRef.current.get(paneID) ?? null,
        []
    );

    const onTerminalFocus = useCallback(
        (paneID: string): void => {
            act.focusPane(paneID);
        },
        [act]
    );

    /**
     * §N29 — a click that lands in a web pane's PAGE, arriving the long way round.
     *
     * Every other pane body hears its own click: the DOM delivers a `pointerdown` and the body
     * calls `onFocusRequest`. A web pane's page cannot, because it is a native `WebContentsView`
     * composited over this document — the press reaches Chromium and stops there, and the ring
     * used to sit on whatever pane it was on while the user typed into the page. (The Swift app
     * has no gap, and not by first responder: a click recogniser on the pane's container view
     * reports the gesture itself — `PaneFocusView.swift:35-49` →
     * `SurfaceView.paneFocusedNotification` → `ContentView`'s `.focusPane`. First responder is
     * the TERMINAL's path there, which is why the port's weaker signal needs filtering.)
     *
     * So the shell reports the gesture (`webContents` `focus`, filtered against the two things
     * that fire it and are not the user: its own focus claim, and a committing navigation —
     * `webhost/view-focus.ts`), the daemon fans it out, and this listener runs the
     * SAME path a terminal body click runs: `onTerminalFocus`, i.e. `act.focusPane`. One path
     * means the consequences follow for free — pane-scoped keybindings retarget, the header
     * badge lights, the palette's §10.4 handoff comes back here — rather than a second focus
     * mechanism that has to be kept in step with the first.
     *
     * The caret release before it is the N19/N20 half: the DOM heard nothing, so the pane that
     * is losing focus still holds `document.activeElement` (a terminal's hidden textarea, an
     * editor's field). Left alone, the next keystroke after the renderer gets focus back would
     * go to a pane that no longer wears the ring.
     */
    useEffect(() => {
        const off = runtime.connection.on('message', (message) => {
            const focus = parseViewFocusMessage(message);
            if (focus === null || !viewFocusAppliesHere(focus, shellWindowID)) return;
            // The click can only have landed on a view this window is showing, so a report for
            // another workspace is stale (a switch raced it) — acting on it would move the ring
            // to a pane that is not on screen.
            if (selectActiveWorkspaceID(store.getState()) !== focus.workspaceID) return;
            releaseFocusedPaneCaret();
            onTerminalFocus(focus.paneID);
        });
        return off;
    }, [onTerminalFocus, runtime, shellWindowID, store]);

    /**
     * #339 - the click that brings this window forward focuses the pane it lands in, and does
     * nothing else (`app/activation-click.ts`). The shell turns `acceptFirstMouse` on so the press
     * reaches the page at all; `ui.appActive` is its report of whether this window was the active
     * one, which is what says a press is the activating one. Each `PaneGrid` routes the pane.
     */
    useEffect(() => {
        if (typeof window === 'undefined') return;
        return installActivationClick({
            target: window,
            isActive: () => store.getState().ui.appActive,
            onActiveChange: (listener) =>
                store.subscribe((state, previous) => {
                    if (state.ui.appActive !== previous.ui.appActive) listener(state.ui.appActive);
                })
        });
    }, [store]);

    // ── settings window ─────────────────────────────────────────────────────────────

    /**
     * The Settings verbs, bound once. Every one of them WRITES A FILE (or, for the label
     * presets, the daemon's database) and comes back as a broadcast the store applies — so
     * nothing here echoes optimistically, and a failure is the same toast every other command
     * raises rather than a form that silently did nothing.
     */
    const settingsActions = useMemo<SettingsActions>(
        () => ({
            setKeybinding: (action, trigger) =>
                void run('Set keybinding', commands.setKeybinding({ action, trigger })),
            resetKeybindings: (action) => void run('Reset keybindings', commands.resetKeybindings({ action })),
            setGeneralSetting: (key, value) => void run('Change setting', commands.setGeneralSetting({ key, value })),
            // The ghostty file's five appearance keys (SET-039…041). A separate verb because it
            // is a separate file — one ghostty owns and the daemon only borrows from.
            setGhosttySetting: (key, value) =>
                void run('Change appearance', commands.setGhosttySetting({ key, value })),
            setProfiles: (profiles) => void run('Save profiles', commands.setProfiles({ profiles })),
            setRemoteDaemons: (daemons) => void run('Save remote daemons', commands.setRemoteDaemons({ daemons })),
            addLabelPreset: (input) => void run('Add label preset', commands.addLabelPreset(input)),
            updateLabelPreset: (input) => void run('Update label preset', commands.updateLabelPreset(input)),
            removeLabelPreset: (id) => void run('Delete label preset', commands.removeLabelPreset({ id })),
            moveLabelPreset: (input) => void run('Reorder label presets', commands.moveLabelPreset(input)),
            // Settings ▸ Repositories (§GIT-065…§GIT-072). A registry change lands as a
            // `repos-changed` delta, so nothing here caches a list — the tab re-renders from
            // the mirror the way every other settings surface does.
            addRepo: (input) => void run('Add repository', commands.addRepo(input)),
            removeRepo: (input) => void run('Remove repository', commands.removeRepo(input)),
            renameRepo: (input) => void run('Rename repository', commands.renameRepo(input)),
            scanRepos: (input) => void run('Scan for repositories', commands.scanRepos(input))
        }),
        [commands, run]
    );
    /** graft-git.md §8.7: the delete dialogs' worktree list, read against live settings. */
    const worktreeCleanupSource = useMemo(
        () =>
            createWorktreeCleanupSource({
                store,
                preview: (workspaceIDs) => commands.worktreeCleanupPreview({ workspaceIDs }),
                remember: (choice) => {
                    settingsActions.setGeneralSetting('workspace-delete-worktrees', choice.removeWorktrees ? 'remove' : 'keep');
                    settingsActions.setGeneralSetting('workspace-delete-branches', choice.deleteBranches ? 'true' : 'false');
                }
            }),
        [store, commands, settingsActions]
    );

    // H13: `SettingsView.swift:13` opens the window on `.general`. Every route that does not
    // deep-link a tab (⌘,, the ••• menu, the palette, the sidebar's Settings…) lands there.
    const openSettings = useCallback((tab: SettingsTabID = DEFAULT_SETTINGS_TAB): void => {
        setSettingsTab(tab);
    }, []);

    /**
     * Closing hands the keyboard back to the pane the user came from — the same choreography
     * the palette follows (§10.4). Without it the window is left with focus on a button that
     * no longer exists, and the next keystroke goes nowhere.
     */
    const closeSettings = useCallback((): void => {
        setSettingsTab(null);
        handBackPaneCaret(selectFocusedPaneID(store.getState()));
    }, [handBackPaneCaret, store]);

    /**
     * The window's one settings surface (`settings/surface.ts`).
     *
     * Created ONCE and read through an indirection, like the interaction surface above it, because
     * everything it holds - the routed section, the drafts, the write queue's fences - has to
     * outlive a re-render that changed a callback's identity.
     *
     * `settingsTab` stays this component's state and this component's alone: the surface's routing
     * arm READS it and writes through `openSettings`, so every deep link (⌘,, the ••• menu, the
     * palette, "Manage labels…", Help's keybindings link, "Manage favourites…") still lands on the
     * same one function, and the surface is what refuses a section the catalog does not have.
     *
     * The `transport` arm answers §SET-021's one caption the settings snapshot cannot: what the
     * daemon's TCP listener actually DID. It hands over three STATES, never prose and never
     * `tcp.error`, so the raw OS bind message cannot reach a caption a replaceable presenter will
     * be handed in phase 2; the verbatim error keeps its own native line inside the section.
     */
    const settingsSurface = useSettingsSurface({
        settings: () => settings,
        actions: () => settingsActions,
        section: {
            get: () => settingsTab,
            set: (id) => {
                openSettings(id);
            }
        },
        transport: () => settingsTransportStatus(daemon.transport)
    });

    /*
     * The daemon's `settings-changed` hook, at the one place this window learns about one: the
     * settings snapshot in the store changed.
     *
     * Reconciliation settles the writes a broadcast acknowledges and drops the drafts it makes
     * stale, and it must not be render-driven - a window with Settings CLOSED still has in-flight
     * writes to settle, and nothing would be reading a projection to trigger it.
     */
    useEffect(() => {
        settingsSurface.settingsChanged();
    }, [settingsSurface, settings]);

    /**
     * ⌘= / ⌘- / ⌘0: terminal text size (#175), DAEMON-WIDE.
     *
     * The owner's scope decision (2026-09-15): one size per daemon rather than per pane or per
     * viewer, written through the ordinary settings verb, so every session on that daemon follows
     * and a kelpi-to-kelpi session can drive it. That makes this three lines rather than a
     * feature: the Appearance tab's terminal Font size row already IS the setting, the surface is
     * already the one write path, and the only thing the keyboard adds is which number to ask for.
     *
     * Stepping goes through `stepField` rather than reading the row and committing here, because
     * the value a press starts from is the newest value ASKED for, not the newest broadcast - the
     * surface holds that, and without it a held-down ⌘= would be one step and a queue of stale
     * repeats of it (`settings/surface.ts` ▸ `pendingValue`).
     *
     * Every refusal the surface can raise - the row gone, gone native, off screen, disabled, not
     * a number - answers `false` here, which makes the chord FALL THROUGH rather than raise a
     * toast: the same shape every conditional binding in `keyActions` has. A step that lands on
     * the row's own minimum or maximum is not a refusal; it is the surface's unchanged-commit
     * no-op, and the chord is consumed with nothing written.
     */
    const stepTerminalTextSize = useCallback(
        (step: FontSizeStep): boolean => {
            try {
                if (step === 'reset') settingsSurface.restoreFieldDefault(SETTINGS_TERMINAL_FONT_SIZE_FIELD_ID);
                else settingsSurface.stepField(SETTINGS_TERMINAL_FONT_SIZE_FIELD_ID, step === 'increase' ? 1 : -1);
                return true;
            } catch {
                return false;
            }
        },
        [settingsSurface]
    );

    /**
     * ⌘= / ⌘- / ⌘0 under `font-size-scope = pane`: the focused terminal pane's OWN size, kept on
     * the pane in daemon state (`pane-font-size`) so every viewer draws it alike and it survives a
     * restart. `app/text-size.ts` owns the arithmetic and the held-down-chord bookkeeping.
     */
    const paneTextSizeStep = useMemo(
        () =>
            createPaneTextSizeStep({
                ownSize: (paneID) => {
                    const pane = selectPane(store.getState(), paneID);
                    if (pane === null || !(pane.type === 'shell' || isUsingExternalEditor(pane))) return undefined;
                    // `?? null`: an older daemon's panes carry no such field.
                    return pane.terminalFontSize ?? null;
                },
                defaultSize: () => store.getState().settings.value.appearance.fontSize ?? DEFAULT_FONT_SIZE,
                send: (paneID, size) => {
                    const task = commands.setPaneFontSize({ paneID, size });
                    run('Text size', task);
                    return task;
                }
            }),
        [store, commands, run]
    );

    /**
     * One behaviour, two routes (#175). `app/text-size.ts` states the rules and why they live in
     * a module rather than here: the chord passes the dispatcher's gates on its way in and the
     * View menu's `menu-command` passes none of them, so the remote-workspace gate has to be
     * inside the shared function or the menu row walks past it.
     */
    const textSizeStep = useMemo(
        () =>
            createTextSizeStep({
                // The phone's remote host counts too: its pane answers its own chord, so the step
                // declines here (the phone has no remote selection below) and the chord falls
                // through to that pane, never resizing the hidden local workspace behind it.
                remoteWorkspaceSelected: () => remoteSelectionRef.current !== null || phoneRemoteSelectedRef.current,
                // #267: the View menu row while a paired daemon's workspace is selected. The same
                // function the remote pane's own chord calls, against that daemon's runtime and the
                // pane its focus ring is on. The phone has no menu row, so nothing to step there.
                remoteStep: createRemoteMenuStep({
                    selection: () => remoteSelectionRef.current,
                    remote: () => activeRemoteRef.current,
                    report: (title, message) => notifyFailureRef.current(title, message)
                }),
                previewStep: (step) => act.setFontSizeFocused(step),
                scope: () => store.getState().settings.value.general.fontSizeScope,
                paneStep: (step) => {
                    const paneID = selectFocusedPaneID(store.getState());
                    return paneID !== null && paneTextSizeStep(paneID, step);
                },
                daemonStep: stepTerminalTextSize
            }),
        [act, store, paneTextSizeStep, stepTerminalTextSize]
    );
    /** Read at call time by the `menu-command` listener, which is installed once. */
    const textSizeStepRef = useRef(textSizeStep);
    textSizeStepRef.current = textSizeStep;

    // ── favicon / tab badge ─────────────────────────────────────────────────────────

    const faviconRef = useRef<FaviconController | null>(null);
    useEffect(() => {
        const controller = createFaviconController({ title: 'Kelpi' });
        faviconRef.current = controller;
        return () => {
            controller.dispose();
            faviconRef.current = null;
        };
    }, []);
    useEffect(() => {
        faviconRef.current?.update({ running: agentSummary.running, waiting: agentSummary.waiting });
    }, [agentSummary]);

    // ── keybindings ─────────────────────────────────────────────────────────────────

    /**
     * N14 — the shell's File ▸ Close (⌘W) routes THROUGH this page rather than closing the
     * window, exactly as `KeyBinding.swift:285-296` keeps `close_pane` out of the menu-bar set
     * so the Swift's own monitor always wins. `request()` replays the chord into the dispatcher
     * below; the shell closes the window only if that answers "nothing to close".
     */
    const shellClose = useMemo(
        () => createShellCloseBridge({ replay: () => replayChordCommand(CLOSE_PANE_CHORD_COMMAND) }),
        []
    );
    useEffect(() => installShellCloseBridge(shellClose), [shellClose]);

    /**
     * The root arrangement's verbs (`plugins/arrangement.ts`): one set of handlers behind the
     * chords, the View menu rows, the palette, the chrome commands, the top-edge strip and the
     * Settings button, so every route is the same gesture.
     *
     * Each answers false where it has nothing to do, which lets a chord fall through: on the phone
     * (its own shell draws no root band), and for the bottom panel while no view is selected for it
     * (there is nothing to show). Entering Zen Mode raises one native toast naming the way out;
     * leaving it, and the reset, raise nothing.
     */
    const bottomPanelAvailable = resolveSlot(workbench.views, 'panel.bottom', workbench.selections['panel.bottom']) !== undefined;
    const arrangementGuards = useRef({ phoneActive, bottomPanelAvailable, zenActive: zenModeActive(arrangement) });
    arrangementGuards.current = { phoneActive, bottomPanelAvailable, zenActive: zenModeActive(arrangement) };
    const zenChordRef = useRef<string | undefined>(undefined);
    const zenToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const windowArrangement = useMemo(() => ({
        toggleBand(band: ArrangementSlotBand): boolean {
            const guards = arrangementGuards.current;
            if (guards.phoneActive || (band === 'panel.bottom' && !guards.bottomPanelAvailable)) return false;
            arrange((current) => setBandVisible(current, band, (visible) => !visible));
            return true;
        },
        toggleZenMode(): boolean {
            const guards = arrangementGuards.current;
            if (guards.phoneActive) return false;
            arrange(toggleZenMode);
            if (!guards.zenActive) {
                const chord = zenChordRef.current;
                if (zenToastTimer.current !== null) clearTimeout(zenToastTimer.current);
                store.getState().pushToast({
                    id: 'window:zen-mode', kind: 'info', title: 'Zen Mode',
                    body: chord === undefined ? 'Click the handle at the top of the window to leave Zen Mode.' : `Press ${chord}, or click the handle at the top of the window, to leave Zen Mode.`,
                    paneID: null, workspaceID: null, createdAt: Date.now()
                });
                zenToastTimer.current = setTimeout(() => store.getState().dismissToast('window:zen-mode'), ERROR_TOAST_MS);
            }
            return true;
        },
        reset(): boolean {
            arrange(() => DEFAULT_ARRANGEMENT);
            return true;
        }
    }), [arrange, store]);
    const windowArrangementRef = useRef(windowArrangement);
    windowArrangementRef.current = windowArrangement;
    // The toast says how to leave Zen Mode, so it goes with it: leaving by any route (and a held
    // chord that toggled twice before a render) takes it down rather than letting it linger.
    const zenActive = zenModeActive(arrangement);
    useEffect(() => {
        if (zenActive) return;
        if (zenToastTimer.current !== null) clearTimeout(zenToastTimer.current);
        zenToastTimer.current = null;
        if (store.getState().ui.toasts.some((toast) => toast.id === 'window:zen-mode')) store.getState().dismissToast('window:zen-mode');
    }, [zenActive, store]);

    const keyActions = useMemo<KeyActionRegistry>(
        () => ({
            split_right: () => act.splitFocused('horizontal'),
            split_down: () => act.splitFocused('vertical'),
            // The mark is N14's double-close guard: a menu-routed ⌘W that lands on the heels of
            // this one is answered "already handled" instead of taking a second pane.
            close_pane: () => {
                const closed = act.closeFocused();
                if (closed !== false) shellClose.noteKeyboardClose();
                return closed;
            },
            focus_next_pane: () => act.focusStep(1),
            focus_previous_pane: () => act.focusStep(-1),
            move_pane_left: () => act.movePaneDirection('left'),
            move_pane_right: () => act.movePaneDirection('right'),
            move_pane_up: () => act.movePaneDirection('up'),
            move_pane_down: () => act.movePaneDirection('down'),
            toggle_zoom: () => act.toggleZoomFocused(),
            cycle_layout: () => act.cycleLayout(),
            // Conditional binding (§4.1): only a focused markdown pane consumes ⌘E — anything
            // else returns false and the keystroke falls through to the pane.
            toggle_markdown_edit: () => act.toggleMarkdownEditFocused(),
            // §3.16: same conditional shape, markdown and not editing, or fall through. These
            // three ship UNBOUND since #175 took ⌘= / ⌘- / ⌘0 for the terminal set below; they
            // stay registered so a user who binds one by hand gets exactly the preview's size.
            increase_markdown_font_size: () => act.setFontSizeFocused('increase'),
            decrease_markdown_font_size: () => act.setFontSizeFocused('decrease'),
            reset_markdown_font_size: () => act.setFontSizeFocused('reset'),
            // #175: ⌘= / ⌘- / ⌘0 (and ⇧⌘= , which is ⌘+ on a US layout) step the DAEMON-WIDE
            // terminal font size, after offering a focused markdown preview its own size first.
            increase_terminal_font_size: () => textSizeStep('increase'),
            decrease_terminal_font_size: () => textSizeStep('decrease'),
            reset_terminal_font_size: () => textSizeStep('reset'),
            // §3.13 / §7.14: ⌘F routes by pane type — a markdown/diff pane's own find bar, or
            // the daemon-backed scrollback search for a terminal (TERM-113).
            // A web pane's find is its own (the marks live in a page the host owns), so it is
            // tried first; every other pane type falls through to the content/terminal split.
            toggle_search: () => webAct.openFind() || act.toggleSearch(),
            // Conditional binding: Escape only belongs to the search while one is OPEN, so an
            // idle Escape falls straight through to the terminal (TERM-115).
            close_search: () => act.closeSearch(),
            // #81: both decline when the focused pane has no terminal renderer, so ⌘C / ⌘V keep
            // meaning the Edit menu's Copy / Paste in a markdown pane, a chrome field or a web
            // page. Binding them is also what stops the kitty interceptor encoding them (#80).
            copy: () => act.copySelection(),
            paste: () => act.pasteIntoFocusedPane(),
            // #82: Ghostty's macOS natural-text-editing set, above the kitty layer because a
            // bound chord is consumed before the pane's interceptor runs.
            kill_line_backward: ({ action }) => act.lineEdit(action),
            move_to_line_start: ({ action }) => act.lineEdit(action),
            move_to_line_end: ({ action }) => act.lineEdit(action),
            clear_screen: () => act.clearScreen(),
            reopen_closed_pane: () => act.reopenClosedPane(),
            create_scratchpad: () => act.createScratchpad(),
            // CONT-120 / APP-020. Default ⌘O, and the File menu's "Open…" reaches
            // the same handler through the shell's `menu-command` relay.
            open_file: () => act.openFile(),
            toggle_sync_input: () => act.toggleSyncInput(),
            command_palette: () => act.togglePalette(),
            toggle_sidebar: () => act.toggleSidebar(),
            toggle_inspector: () => act.toggleInspector(),
            // The root arrangement. The dispatcher lets these four through with no local workspace
            // displayed (`WINDOW_ARRANGEMENT_ACTIONS`), so no chord out of Zen Mode can be stranded.
            toggle_zen_mode: () => windowArrangement.toggleZenMode(),
            toggle_toolbar: () => windowArrangement.toggleBand('topbar'),
            toggle_status_bar: () => windowArrangement.toggleBand('statusbar'),
            toggle_bottom_panel: () => windowArrangement.toggleBand('panel.bottom'),
            new_workspace: () => act.newWorkspace(),
            // workspace-feature.md §12: the workspace's own tabs. Each falls through when it has
            // nothing to do (one tab to close or cycle, a pane already alone in its tab).
            new_tab: () => act.newTab(),
            close_tab: () => act.closeActiveTab(),
            next_tab: () => act.selectTabStep(1),
            previous_tab: () => act.selectTabStep(-1),
            move_pane_to_new_tab: () => act.moveFocusedPaneToNewTab(),
            ...tabNumberHandlers((number) => act.selectTabNumber(number)),
            next_workspace: () => act.switchRelative(1),
            previous_workspace: () => act.switchRelative(-1),
            next_recent_workspace: ({ event }) => stepRecent(1, event),
            previous_recent_workspace: ({ event }) => stepRecent(-1, event),
            // The four actions this registry used to advertise and not dispatch (index gap #6):
            // §SET-144/§APP-019, §SET-153, §SET-145/§APP-021/§WEB-154 and §CONT-133. Each has a
            // gesture elsewhere (the sidebar footer, the row menu, the header globe); these are
            // the keyboard halves, and each falls through when its precondition is unmet.
            new_group: () => act.newGroupWithRename(),
            rename_workspace: () => act.beginRenameActiveWorkspace(),
            open_web_pane: () => act.newWebPaneFocused(),
            open_diff: () => act.openDiffForFocusedPane(),
            // The `web_*` family (WEB-154/WEB-155). All ship unbound; each is a no-op unless
            // the focused pane is a web pane, and `web_tab_close` additionally needs a second
            // tab — so an unmet condition falls through instead of swallowing the chord.
            web_focus_url_bar: () => webAct.run((pane) => webAct.focusURLBar(pane.paneID)),
            web_back: () => webAct.run((pane) => webAct.back(pane.paneID)),
            web_forward: () => webAct.run((pane) => webAct.forward(pane.paneID)),
            web_reload: () => webAct.run((pane) => webAct.reload(pane.paneID)),
            web_tab_new: () => webAct.run((pane) => webAct.newTab(pane.paneID)),
            web_tab_close: () => {
                const pane = webAct.focusedWebPane();
                if (pane === null) return false;
                // §WEB-013: the Swift reducer turns a single-tab close into `closePane` (the
                // WIRE keeps refusing it and names `kelpi pane close` instead — a CLI that closes
                // a pane when it was asked to close a tab is a different contract). So the GUI
                // is where the last tab becomes a pane close, exactly as the reducer has it.
                if (pane.tabCount <= 1 || pane.tabID === null) return act.closePane(pane.paneID);
                webAct.closeTab(pane.paneID, pane.tabID);
                return true;
            },
            web_tab_prev: () => webAct.run((pane) => webAct.cycleTab(pane.paneID, -1)),
            web_tab_next: () => webAct.run((pane) => webAct.cycleTab(pane.paneID, 1)),
            web_zoom_in: () => webAct.run((pane) => webAct.zoom(pane.paneID, 'in')),
            web_zoom_out: () => webAct.run((pane) => webAct.zoom(pane.paneID, 'out')),
            web_zoom_reset: () => webAct.run((pane) => webAct.zoom(pane.paneID, 'reset')),
            ...workspaceSwitchHandlers((index) => act.switchToIndex(index))
        }),
        [act, webAct, shellClose, textSizeStep, windowArrangement]
    );

    const keyActionsRef = useRef(keyActions);
    useEffect(() => {
        keyActionsRef.current = keyActions;
    }, [keyActions]);

    /** Read inside the dispatcher's predicates, which are built once and must not go stale. */
    const settingsOpenRef = useRef(settingsTab !== null);
    settingsOpenRef.current = settingsTab !== null;
    const helpOpenRef = useRef(helpOpen);
    helpOpenRef.current = helpOpen;
    /** §WS-075's create sheet is modal too — same gate, same reason (see `createSheetOpen`). */
    const createSheetOpenRef = useRef(createSheetOpen);
    createSheetOpenRef.current = createSheetOpen;
    // SET-187's input, as a ref: the dispatcher is installed once and must see the CURRENT
    // global hotkey, not the one that was configured when it was built.
    const globalHotkeyRef = useRef(settings.general.globalHotkey);
    globalHotkeyRef.current = settings.general.globalHotkey;
    /**
     * SET-186 / APP-109 — Escape clears a sidebar multi-selection before any binding lookup.
     *
     * The sidebar fills this while it is mounted (`SidebarProps.escapeRef`): it is the only
     * place that knows both whether a selection exists and whether one of its own overlays is
     * up and should eat the key instead. Assembly's whole part is to hold the ref and ask.
     */

    /**
     * N14's named residual — ⌘W while a modal overlay owns the keyboard.
     *
     * Before this, step 1 declined the chord, `__kelpiShellClosePane()` answered `false`, and the
     * shell's Close row did the only other thing it knows: it closed the WINDOW. The Swift is no
     * help as a spec — its monitor stands down for the palette too (`NexCommands.swift:200-203`)
     * and `CommandPaletteView.swift:92-105` binds only ↑ / ↓ / Escape, so what happens there is
     * whatever SwiftUI's default File ▸ Close does, which nothing chose. The port states the
     * decision instead: **⌘W closes the topmost closeable overlay, and never the window.**
     *
     * The overlays are mutually exclusive in practice (this same guard is what stops one being
     * opened over another), so the order below is a tie-break rather than a z-order. Each closes
     * exactly the way its own dismiss does, focus handoff included — a window left with the caret
     * on an element that no longer exists types nowhere (the reason `closeSettings` and the Help
     * overlay hand off, §10.4).
     *
     * **Two are deliberately consumed-but-not-closed**, and returning `true` for them is the
     * point: the chord is answered, so the shell's window fallback never runs.
     *
     *   - **Settings**, because its key recorder must be able to record ⌘W. `KeybindingsTab`
     *     arms a capture listener on `window` while a row is recording *precisely* because the
     *     overlay gates the dispatcher, and closing the overlay out from under it would fight
     *     the one gesture the surface exists for. (Our `stopPropagation` does not silence that
     *     listener — same node, registered later — so recording keeps working unchanged.)
     *     Escape and the close button are still its dismiss; ⌘W is a no-op there.
     *   - **The sidebar's create sheet**, because this assembly cannot close it (the sidebar
     *     owns that state; `onCreateSheetOpenChange` only reports it up) — and a swallowed ⌘W is
     *     what AppKit does under a sheet anyway, where File ▸ Close is disabled.
     */
    const closeModalOverlay = useCallback((): boolean => {
        const handOff = (): void => {
            handBackPaneCaret(selectFocusedPaneID(store.getState()));
        };
        // Consumed, not closed — see the two cases in the header.
        if (createSheetOpenRef.current || settingsOpenRef.current) return true;
        // The palette outranks Help, which outranks a prompt: one order, three surfaces, and the
        // interaction surface answers for two of them (it hands the caret back itself).
        if (surface.getSnapshot().palette.open) {
            surface.dismissTopmost();
        } else if (helpOpenRef.current) {
            setHelpOpen(false);
            handOff();
        } else if (!surface.dismissTopmost()) {
            return false; // no overlay after all (a state change raced the keystroke)
        }
        /*
         * The same mark a keyboard `close_pane` leaves. If the native accelerator fires anyway
         * after this preventDefault — a Chromium/AppKit redispatch detail that is not observable
         * from in here — the menu-routed request that follows must not then take a PANE as well.
         */
        shellClose.noteKeyboardClose();
        return true;
    }, [handBackPaneCaret, store, shellClose, surface]);

    // The dispatcher is rebuilt whenever the daemon's `keybind` lines change: `clientKeyBindings`
    // is the seam, `@kelpi/core/config` resolves the same overrides the daemon parsed, and the
    // store only mints a new settings object on a REAL change — so a `settings-changed` that
    // touched only the appearance does not re-install the listener.
    const keybindLines = settings.keybindLines;
    useEffect(() => {
        const bindings = clientKeyBindings(keybindLines);
        const dispatcher = createKeyDispatcher({
            bindings,
            // While a ⌃Tab gesture is open only its own two actions run; every other binding is
            // swallowed, as under a modal (docs/config-keybindings.md §7.8).
            actions: () =>
                switcher.state() === null ? keyActionsRef.current : actionsDuringGesture(keyActionsRef.current, () => true),
            // §7.2 step 1's rule, applied to the Settings window for the same reason: while a
            // modal overlay is up every keystroke belongs to IT — a ⌘D behind the sheet must not
            // split a pane, and the key recorder needs to see combos the map would have eaten.
            isPaletteOpen: () =>
                surface.blocksWindowInput() ||
                settingsOpenRef.current ||
                helpOpenRef.current ||
                createSheetOpenRef.current,
            // N14's residual: the one chord that guard does NOT hand to the overlay's text field.
            onCloseChordWhileModal: closeModalOverlay,
            // §1.7: while a REMOTE workspace fills the area, the local pane keymap stands
            // down — a ⌘D here must not split the hidden local workspace. The remote grid's
            // header buttons carry those gestures; chords fall through to the terminal.
            hasActiveWorkspace: () =>
                // The phone layout answers to its own host, not to the desktop's selection.
                (phoneActiveRef.current ? !phoneRemoteSelectedRef.current : remoteSelectionRef.current === null) &&
                selectActiveWorkspace(store.getState()) !== null,
            // ...except the tab chords: the title bar draws that workspace's tabs, and they act
            // on it over its own daemon's connection (workspace-feature.md §12).
            hasTabWorkspace: () => {
                if (phoneActiveRef.current) return false;
                const selection = remoteSelectionRef.current;
                return selection !== null && remoteWorkspaceOf(activeRemoteRef.current, selection.workspaceID) !== null;
            },
            // §7.2 step 2 (SET-186 / APP-109). Returning false leaves Escape to the normal
            // lookup, which is `close_search` by default.
            // A pane or tab in flight takes Escape first, so the one key cancels the drag and runs
            // nothing else (`chrome/gesture-reset.ts` ▸ `holdEscape`).
            onEscape: () => cancelHeldGesture() || (sidebarEscapeRef.current?.() ?? false),
            /*
             * SET-187 — never dispatch an in-app binding that shadows the system-wide hotkey.
             *
             * Electron's `globalShortcut` consumes the combo at the OS level, so this layer is
             * belt-and-braces exactly as the Swift monitor's was on top of Carbon; it matters
             * when the OS registration was REFUSED (another app owns the combo, SET-083), where
             * the app would otherwise be the only thing that reacts to a hotkey the user
             * believes is global. Read through a ref so a re-recorded hotkey applies without
             * rebuilding the dispatcher.
             */
            globalHotkey: () => {
                const configured = globalHotkeyRef.current;
                return configured === null || configured === '' ? null : parseKeyTrigger(configured);
            },
            // §7.3 / TERM-156: a web pane's browser shortcuts run BEFORE the binding lookup, so
            // every other pane type keeps the global defaults on ⌘W / ⌘R / ⌘= and friends.
            webPanePriority: (trigger, event) => webPriorityRef.current(trigger, event)
        });
        return installKeyDispatcher(window, dispatcher);
    }, [store, keybindLines, closeModalOverlay, surface, switcher]);

    // The ⌃Tab gesture ends on the RELEASE of its modifiers, on Escape (handled here rather than
    // through the dispatcher's `onEscape`, which only sees an unmodified Escape, and ⌃ is still
    // down), or on the window losing focus (a keyup while another app is frontmost never arrives).
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.code !== 'Escape' || !switcher.cancel()) return;
            event.preventDefault();
            event.stopPropagation();
            handBackPaneCaret(selectFocusedPaneID(store.getState()));
        };
        const onKeyUp = (event: KeyboardEvent): void => switcher.keyUp(event);
        const onBlur = (): void => switcher.blur();
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('keyup', onKeyUp, true);
        window.addEventListener('blur', onBlur);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('keyup', onKeyUp, true);
            window.removeEventListener('blur', onBlur);
        };
    }, [switcher, store, handBackPaneCaret]);

    /**
     * ⌘, opens Settings — the platform convention, and NOT a `KelpiAction`: the Swift app reaches
     * it through the OS menu bar (there is no `open_settings` in §4's 51), so inventing one
     * would put a value in the config file the shipped app cannot parse. It therefore lives
     * outside the binding map and, to stay honest about that, yields whenever the user's own map
     * claims ⌘, for something else.
     */
    useEffect(() => {
        const bindings = clientKeyBindings(keybindLines);
        const onKeyDown = (event: KeyboardEvent): void => {
            // #245: the key as the binding map reads it, or any key that typed `,`. French AZERTY
            // types `,` on the M key, which is positional, and its Comma key types `;`; a macOS
            // menu matches ⌘, by character, and so does this, so Settings stays one press away.
            const identity = chordKeyIdentity(event);
            const comma = (identity.code === 'Comma' && !identity.shiftKey) || event.key === ',';
            if (!comma || !event.metaKey || event.ctrlKey || event.altKey) return;
            if (surface.hasActiveModal()) { event.preventDefault(); event.stopPropagation(); return; }
            const trigger = triggerFromEvent(event);
            if (trigger !== null && actionForTrigger(bindings, trigger) !== null) return;
            // Both halves, like `createKeyDispatcher`'s `consume`: `preventDefault` alone stops
            // the browser's default but NOT the terminal engine's own keydown listener, so the
            // character still reaches the PTY (the audit caught this with ⌘? typing "?" into a
            // shell).
            event.preventDefault();
            event.stopPropagation();
            setSettingsTab((current) => (current === null ? DEFAULT_SETTINGS_TAB : current));
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [keybindLines, surface]);

    /**
     * ⌘? / ⌘/ opens Help (APP-027). Same reasoning as ⌘, above: `HelpCommands` in the Swift app
     * binds ⌘? through the OS menu bar and there is no `open_help` among §4's 51 actions, so
     * inventing one would write a line the shipped app cannot parse. It therefore lives outside
     * the binding map and yields whenever the user's own map claims that key.
     *
     * Both ⌘/ and ⌘? (which is ⇧ of the same physical key) are accepted — the Swift shortcut is
     * declared as `?`, and a user pressing the key they see on the keycap should not have to
     * know which one the app meant.
     */
    useEffect(() => {
        const bindings = clientKeyBindings(keybindLines);
        const onKeyDown = (event: KeyboardEvent): void => {
            // #245: German ⌘- is physically `Slash` and must not open Help; its `?` key must.
            if (chordKeyIdentity(event).code !== 'Slash' || !event.metaKey || event.ctrlKey || event.altKey) return;
            if (surface.hasActiveModal()) { event.preventDefault(); event.stopPropagation(); return; }
            const trigger = triggerFromEvent(event);
            if (trigger !== null && actionForTrigger(bindings, trigger) !== null) return;
            event.preventDefault();
            event.stopPropagation();
            setHelpOpen((open) => !open);
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [keybindLines, surface]);

    /**
     * The shell's native menu bar, arriving the long way round: shell → daemon → every client,
     * and only the UI running in the named window acts (`ws/desktop.ts`). It is the mirror of
     * the reveal listener above, and exists for the same reason — no preload, so the daemon is
     * the only channel between the main process and this page.
     */
    useEffect(() => {
        const off = runtime.connection.on('message', (message) => {
            if (!isRecord(message) || message['type'] !== 'menu-command') return;
            const windowID = message['windowID'];
            if (typeof windowID === 'string' && windowID !== shellWindowID) return;
            const command = message['command'];
            // shell-ui.md §3.3: window state, not a gesture, so no modal stands in its way.
            if (command === WINDOW_FULLSCREEN_ON_COMMAND || command === WINDOW_FULLSCREEN_OFF_COMMAND) {
                setFullScreen(command === WINDOW_FULLSCREEN_ON_COMMAND);
                return;
            }
            // Native menu gestures obey the same prompt ownership as in-window shortcuts.
            if (surface.hasActiveModal() && command !== RECOVER_INTERFACE_COMMAND && !(typeof command === 'string' && command.startsWith('web-chord:'))) return;
            if (command === 'help') setHelpOpen(true);
            else if (command === 'open-file') actRef.current.openFile();
            else if (command === 'settings') setSettingsTab((current) => current ?? DEFAULT_SETTINGS_TAB);
            // §WS-001: View ▸ Show/Hide Sidebar. It lands on the SAME `act.toggleSidebar` the
            // ⌘⇧S binding and the top-bar button use, so the menu item and the chord are one
            // state, and the shell never has to know whether the sidebar is out.
            else if (command === 'toggle-sidebar') actRef.current.toggleSidebar();
            // §APP-025 / §WS-152: View ▸ Toggle Inspector, the same shape one row down — ⌘I,
            // the top-bar button, the ••• menu's Show/Hide Inspector and this row are four
            // gestures onto one piece of client-local state.
            else if (command === 'toggle-inspector') actRef.current.toggleInspector();
            // The root arrangement's View rows, onto the handlers their chords run.
            else if (command === TOGGLE_ZEN_MODE_COMMAND) windowArrangementRef.current.toggleZenMode();
            else if (command === TOGGLE_TOOLBAR_COMMAND) windowArrangementRef.current.toggleBand('topbar');
            else if (command === TOGGLE_STATUS_BAR_COMMAND) windowArrangementRef.current.toggleBand('statusbar');
            else if (command === TOGGLE_BOTTOM_PANEL_COMMAND) windowArrangementRef.current.toggleBand('panel.bottom');
            else if (command === RESET_WINDOW_ARRANGEMENT_COMMAND) windowArrangementRef.current.reset();
            // §APP-018: File ▸ New Workspace. It opens the SHEET, exactly as ⌘N does inside the
            // page — the main process never creates a workspace of its own.
            else if (command === 'new-workspace') actRef.current.newWorkspace();
            // workspace-feature.md §12: the tab rows, onto their chords' handlers.
            else if (command === NEW_TAB_COMMAND) actRef.current.newTab();
            else if (command === CLOSE_TAB_COMMAND) actRef.current.closeActiveTab();
            else if (command === NEXT_TAB_COMMAND) actRef.current.selectTabStep(1);
            else if (command === PREVIOUS_TAB_COMMAND) actRef.current.selectTabStep(-1);
            else if (command === MOVE_PANE_TO_NEW_TAB_COMMAND) actRef.current.moveFocusedPaneToNewTab();
            /*
             * §WS-151: the rest of the shipped app's File group. Each row lands on the SAME
             * `act.*` its keybinding does — ⌘⇧G, ⌘⇧O, ⌘P and ⌘1…⌘9 — so a menu click and a
             * chord are one gesture by two routes, and neither can drift from the other.
             *
             * `switch-workspace-N` is parsed with the shell's own parser rather than a second
             * regex here, so the two sides cannot disagree about the format they share.
             */
            else if (command === NEW_GROUP_COMMAND) actRef.current.newGroupWithRename();
            else if (command === NEW_WEB_PANE_COMMAND) actRef.current.newWebPaneFocused();
            else if (command === COMMAND_PALETTE_COMMAND) actRef.current.togglePalette();
            // The two menu-only rows: no binding in the Swift, so none here either.
            /*
             * §79 - View ▸ Recover Interface (⌃⌥⌘R), the client's half.
             *
             * The shell has already parked every native web-pane view by the time this arrives
             * (`shell/src/menu.ts` ▸ `viewMenuTemplate`); this ends every live pointer gesture,
             * which is the half a user cannot reach any other way once a drag has outlived its
             * `pointerup`. Nothing else is touched: no reload, no navigation, no state reset,
             * and nothing goes to the daemon. A run with nothing stuck logs one line and stops.
             */
            else if (command === RECOVER_INTERFACE_COMMAND) {
                const ended = resetGestures('manual');
                console.info(`recover interface: reset ${String(ended)} pointer gesture(s)`);
            }
            /*
             * #175 - View ▸ Increase / Decrease / Reset Terminal Text Size.
             *
             * The same handler the three key actions run, so a click and a chord are one gesture
             * by two routes. These rows carry no accelerator (`shell/src/menu.ts` ▸
             * `TEXT_SIZE_ROWS` states why), so a `menu-command` here is always a real click and
             * can never be the second half of a keystroke the dispatcher has already stepped.
             */
            else if (command === INCREASE_TEXT_SIZE_COMMAND) textSizeStepRef.current('increase');
            else if (command === DECREASE_TEXT_SIZE_COMMAND) textSizeStepRef.current('decrease');
            else if (command === RESET_TEXT_SIZE_COMMAND) textSizeStepRef.current('reset');
            else if (command === SELECT_ALL_WORKSPACES_COMMAND) actRef.current.selectAllWorkspaces();
            else if (command === DESELECT_ALL_WORKSPACES_COMMAND) actRef.current.deselectAllWorkspaces();
            else if (typeof command === 'string' && switchWorkspacePosition(command) !== null) {
                // ⌘1…⌘9 by another route. `switchToIndex` is 0-based over the sidebar's visible
                // order — the same resolution `switch_to_workspace_N` uses, so the row and the
                // chord always land on the same workspace.
                actRef.current.switchToIndex((switchWorkspacePosition(command) as number) - 1);
            }
            /*
             * §APP-028 / §SET-194: Debug ▸ Seed Test Group, a row the shell only builds in a dev
             * build (`shell/src/menu.ts` ▸ `debugMenuSection`). The fixture is composed out of
             * the ordinary create verbs (`app/seed-test-group.ts`).
             *
             * …and the view stays put: the seed's creates are BACKGROUND creates
             * (`focus: false`, #307), so the daemon reveals neither and the user stays where
             * they were, as the Swift seed's reducer append leaves them.
             */
            else if (command === SEED_TEST_GROUP_COMMAND) {
                void seedTestGroup({
                    commands: {
                        createGroup: (input) => commands.createGroup(input),
                        createWorkspace: (input) => commands.createWorkspace(input),
                        // `group-create` is fire-and-forget on the wire and settles as a bare
                        // `{ok:true}` (`ws/sync.ts`), so the group's id is read back rather than
                        // assumed — see the module note.
                        listGroups: () => commands.listGroups()
                    },
                    onFailure: (title, message) => notifyFailureRef.current(title, message)
                });
            }
            // A browser chord an embedded page swallowed, relayed back by the shell
            // (`shell/webhost/keys.ts`). Replayed as a real `keydown`, so the page-focused path
            // and the chrome-focused path go through the very same interceptor.
            else if (typeof command === 'string') replayChordCommand(command);
        });
        return off;
    }, [runtime, shellWindowID, surface]);

    // ── palette ─────────────────────────────────────────────────────────────────────

    /**
     * The binding map the chrome shows hints from. It is the SAME map the interceptor resolves,
     * built from the daemon's `keybind` lines, so a rebound ⌘P is reflected in the palette row
     * rather than the hint claiming a shortcut that no longer fires.
     */
    const bindings = useMemo(() => clientKeyBindings(keybindLines), [keybindLines]);
    const hint = useCallback(
        (action: KelpiAction): string | undefined => shortcutForAction(bindings, action),
        [bindings]
    );
    zenChordRef.current = hint('toggle_zen_mode');

    /**
     * H9 — the chord set a content pane's sandboxed frame hands back.
     *
     * A markdown/diff preview is a cross-origin iframe, so its keydowns never reach the
     * dispatcher installed on this window, and every pane binding died the moment a preview
     * took focus. The Swift has no boundary to cross (`NexCommands.swift:142-155` monitors
     * `NSEvent` for whatever holds first responder, `WKWebView` included), so the frame is
     * given the same map the dispatcher resolves and relays exactly the chords it claims —
     * nothing else, so a ⌘C inside the document still copies its selection.
     *
     * ⌘, and ⌘/ ⌘? ride along because they are dispatched by their own window listeners here
     * (in the Swift they are OS menu-bar items, which fire from any responder). `8/…` is the
     * `chordKey` bitmask for ⌘, `12/…` for ⇧⌘.
     */
    const contentPaneChords = useMemo(
        () => [...new Set([...chordKeysForBindings(bindings), '8/Comma', '8/Slash', '12/Slash'])].sort(),
        [bindings]
    );

    /**
     * What a selected interaction presenter is allowed to relay - and it is NOT `allViewChords`.
     *
     * An Escape pressed inside an iframe never reaches this document, so the three gestures the
     * window guarantees whoever is drawing (cancel, the rebindable close chord, Recover Interface)
     * have to come back through `claimedChords`. Everything else a presenter needs - arrows, Enter,
     * typing, filtering, its own Tab trap - is its own business inside the frame, and granting it
     * the full map would let a presenter claim chords it has no business consuming.
     */
    const presenterChords = useMemo(() => interactionPresenterChords(bindings), [bindings]);
    /*
     * The Settings dialog's own relay. The same two gestures, computed from the same bindings, and
     * a separate list on purpose: the two placements are granted independently, so a change to what
     * one relays must not silently change the other.
     */
    const settingsChords = useMemo(() => settingsPresenterChords(bindings), [bindings]);
    /*
     * The find bar's relay: Escape, the rebindable toggle-search chord, and the two fixed stepping
     * chords. A third separate list, for the reason the second one is separate - the placements are
     * granted independently, and a search presenter has no business consuming `close_pane`.
     */
    const searchChords = useMemo(() => paneSearchPresenterChords(bindings), [bindings]);

    // A plugin shortcut must reserve every native binding, including the copy/paste and
    // text-editing chords intentionally omitted from the sandboxed content-frame relay. The
    // names are what Help says a shadowed plugin shortcut runs instead.
    const nativeChords = useMemo(
        () => nativeChordOwners(bindings, settings.general.globalHotkey, /Mac|iPhone|iPad/.test(navigator.platform)),
        [bindings, settings.general.globalHotkey]
    );
    const reservedPluginChords = useMemo(() => [...nativeChords.keys()].sort(), [nativeChords]);
    // Publish the assembly-owned surfaces so shared plugin prompts wait for their turn. The
    // palette is NOT one of them any more: `InteractionHost` holds the single registration that
    // covers the palette and a painted prompt alike (§2.3).
    useModalPresence(settingsTab !== null || helpOpen || createSheetOpen);
    const anyModalMounted = useAnyModalOpen();
    const pluginCommands = usePluginCommands(runtime, reservedPluginChords, () =>
        surface.blocksWindowInput() || settingsOpenRef.current || helpOpenRef.current ||
        createSheetOpenRef.current || anyModalMounted || remoteSelectionRef.current !== null);
    const allViewChords = useMemo(() => [...contentPaneChords, ...pluginCommands.chords], [contentPaneChords, pluginCommands.chords.join('|')]);
    /**
     * The keyboard map Help draws and the chrome snapshot publishes, bounded, from one build. Plugin
     * rows are the dispatcher's own resolution, which keeps its identity until a shortcut, a name or
     * a command's applicability changes, so neither is rebuilt on an ordinary mirror tick.
     */
    const keymap = useMemo(() => buildKeymap({ bindings, native: nativeChords, plugins: pluginCommands.shortcuts }), [bindings, nativeChords, pluginCommands.shortcuts]);
    const snapshotKeymap = useMemo(() => boundKeymap(keymap), [keymap]);
    const contributionItems = (placement: 'statusbar' | 'workspace.header' | 'pane.header', paneID?: string): ReactNode => {
        const items = placement === 'pane.header' && paneID !== undefined ? paneHeaderItems.items(paneID) : pluginCommands.items(placement, paneID);
        return items.length ? <PluginContributionItems items={items} paneID={paneID} compact={placement === 'pane.header'}
            execute={(_command, target, itemID) => { if (itemID) pluginCommands.runItem(placement, itemID, target); }} /> : null;
    };
    /**
     * One resolution per pane per render, read as chips by the host and as descriptors by the
     * shared model. The two used to walk every manifest separately, on every grid render.
     */
    const paneHeaderItems = usePaneHeaderContributions(pluginCommands.items);

    /**
     * The palette's universe and its dispatch, in one registry outside the assembly.
     *
     * `features/palette-source.ts` holds the native verbs, the plugin `palette` menu and every
     * `run` closure, and emits DESCRIPTORS (strings, booleans and nulls, nothing a presenter could
     * not be handed). Activation goes the other way: the surface hands an ID back and the source
     * re-resolves it against a FRESH read, so a row cannot execute a verb whose enablement, plugin
     * or target went away while the list was on screen. `onPaletteConfirm` (which ran a command a
     * second time after the component had already run it) and `onFocusHandoff` (§10.4's timer) are
     * both gone: the source owns dispatch, the surface owns the hand-off.
     *
     * Assigned on every render rather than memoised: `paletteSource` reads it lazily, so the feed
     * always sees the current registry without being rebuilt.
     */
    paletteHostRef.current = {
        runtime,
        plugins: pluginCommands,
        actions: act,
        shortcut: hint,
        openSettings,
        // #372: the palette row that brings the old-terminal-host notice back after "Later".
        showOldTerminalHosts,
        // docs/running-services.md §6: "Stop Service" rows. A closure, since `requestStop` is
        // declared further down this render and is only read when a row is picked.
        stopServices: (services) => {
            requestStop(services);
        },
        // Phase 4: the leftovers card again, after its Later. Read when picked, like the stop.
        showLeftoverServices: () => {
            showLeftoverServices();
        },
        // Desktop only: the phone shell draws no root band, so there is nothing to arrange.
        arrangement: phoneActive ? null : {
            current: () => workbench.arrangement,
            bottomPanelAvailable: () => arrangementGuards.current.bottomPanelAvailable,
            toggleBand: (band) => windowArrangementRef.current.toggleBand(band),
            toggleZenMode: () => windowArrangementRef.current.toggleZenMode(),
            reset: () => windowArrangementRef.current.reset()
        },
        // §8.5 / §APP-037: activation comes first, and it is the call that also leaves remote mode
        // and queues the sidebar's scroll target.
        activateWorkspace: activateWorkspaceAndReveal,
        focusPane: runtime.focusPane,
        subscribeContributions: (listener) => {
            const listeners = paletteContributionListeners.current;
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        }
    };
    /**
     * The contributions the palette shows, as a value an effect can compare. `run` is a closure and
     * drops out of `JSON.stringify`, which is what we want: only the id, title, hint and enablement
     * a row RENDERS should wake the session.
     */
    const paletteContributionKey = JSON.stringify(
        pluginCommands.menu('palette').map((item) => [item.id, item.title, item.pluginName, item.enabled, item.shortcut])
    );
    useEffect(() => {
        for (const listener of [...paletteContributionListeners.current]) listener();
    }, [paletteContributionKey]);

    const primarySelected = useCallback(() => remoteSelectionRef.current === null, []);
    const statusActions = useStatusbarActions({ runtime, activateWorkspace: activateWorkspaceAndReveal, handBackCaret: handBackPaneCaret, isPrimarySelected: primarySelected });
    const statusModel = useMemo(() => statusbarModel(kelpi, inspectorData.associations), [kelpi, inspectorData.associations]);
    // docs/running-services.md §7: a service's port in a web pane, beside the pane that started
    // it when that pane still exists, else in the service's own workspace (its focused pane),
    // else beside the focused pane. One rule for the row menu, the Inspector and the footer.
    // The window goes to that workspace first: from another workspace's row menu or the footer,
    // the new web pane would otherwise open where nobody is looking.
    const openServicePort = useCallback((service: RunningServiceEntry, port: RunningServicePort): void => {
        const current = store.getState();
        const workspaces = current.daemon.state.workspaces;
        const wanted = service.pane_id?.toUpperCase();
        const started = wanted === undefined ? undefined
            : workspaces.flatMap(workspace => workspace.panes).find(pane => pane.id.toUpperCase() === wanted)?.id;
        const owner = service.workspace_id === null ? undefined
            : workspaces.find(workspace => workspace.id.toUpperCase() === service.workspace_id?.toUpperCase());
        const ownPane = owner === undefined ? undefined
            : owner.panes.find(pane => pane.id === owner.focusedPaneID)?.id ?? owner.panes[0]?.id;
        const anchor = started ?? ownPane ?? selectFocusedPaneID(current);
        if (anchor === null) return;
        const home = workspaces.find(workspace => workspace.panes.some(pane => pane.id === anchor));
        if (home !== undefined && home.id !== selectActiveWorkspace(current)?.id) activateWorkspaceAndReveal(home.id);
        act.openLinkInWebPane(anchor, portURL(port));
    }, [act, activateWorkspaceAndReveal, store]);
    /**
     * docs/running-services.md §6: one stop for every surface. A failed request is a toast; a
     * refused service (a paired device's `OWNER_ONLY`, say) is its own result, for the dialog.
     */
    const stopServices = useCallback(async (
        services: readonly RunningServiceEntry[],
        options: { readonly force?: boolean; readonly member?: string; readonly confirmed?: boolean } = {}
    ): Promise<readonly RunningStopResult[] | null> => {
        const label = services.length === 1 ? `Stop ${services[0]?.name ?? 'service'}` : 'Stop services';
        try {
            const reply = await commands.runningStop({
                ids: services.map(service => service.id),
                ...(options.member === undefined ? {} : { member: options.member }),
                ...(options.force === true ? { force: true } : {}),
                // Every surface that reaches here has asked (the Inspector inline, the dialogs).
                confirmed: options.confirmed ?? true
            });
            if (!isOkReply(reply)) {
                notifyFailure(label, replyError(reply));
                return null;
            }
            const results = (reply as unknown as { readonly results?: readonly RunningStopResult[] }).results ?? [];
            return results;
        } catch (error) {
            notifyFailure(label, error instanceof Error ? error.message : String(error));
            return null;
        }
    }, [commands, notifyFailure]);
    const [stopPrompt, setStopPrompt] = useState<StopPrompt | null>(null);
    /** Every Stop asks first, in the stop dialog: one service, a member of one, or several. */
    const requestStop = useCallback((
        services: readonly RunningServiceEntry[],
        where?: string,
        member?: { readonly id: string; readonly name: string }
    ): void => {
        if (services.length === 0) return;
        setStopPrompt(stopPromptFor(services, where, member));
    }, []);
    /** The Inspector row's Stop and a member's. */
    const stopService = useCallback(
        (service: RunningServiceEntry, member?: { readonly id: string; readonly name: string }) => {
            requestStop([service], undefined, member);
        },
        [requestStop]
    );
    const stopWorkspaceServices = useCallback((workspaceID: string): void => {
        const current = store.getState();
        const workspace = current.daemon.state.workspaces.find(candidate => candidate.id.toUpperCase() === workspaceID.toUpperCase());
        const running = runningFor(runningByWorkspace(current.daemon.runningServices?.services ?? []), workspaceID);
        requestStop(running?.services ?? [], workspace === undefined ? undefined : `in ${workspace.name}`);
    }, [requestStop, store]);

    // ── docs/running-services.md §7: the card for stacks left by deleted worktrees (D7) ──────
    /*
     * Only groups whose worktree folder is gone (a server in a repo's main checkout that no
     * workspace owns is `unattached` too, and deliberate). A stack must have been listed for
     * `LEFTOVER_GRACE_MS` first, so the card does not flash while a delete's "Also stop" is still
     * stopping what the delete left. Later is per viewer and per worktree.
     */
    const [laterLeftovers, setLaterLeftovers] = useState<readonly string[]>(readLaterLeftovers);
    /** Worktrees reviewed in the popover this session: the card would sit on the list it opened. */
    const [reviewedLeftovers, setReviewedLeftovers] = useState<readonly string[]>([]);
    const leftoverFirstSeen = useRef(new Map<string, number>());
    /** Bumped when a leftover stack comes out of its grace, so the card is looked at again then. */
    const [leftoverGraceTick, setLeftoverGraceTick] = useState(0);
    const [servicesPopoverRequest, setServicesPopoverRequest] = useState(0);
    const runningList = daemon.runningServices;
    const runningLive = daemon.runningStats;
    const statusbarShown = workbench.arrangement.visible.statusbar;
    const leftoverCard = useMemo(() => {
        const memoryOf = (services: readonly RunningServiceEntry[]): number | null => {
            const known = services.map(service => liveNumbers(service, runningLive, runningList?.scannedAt ?? null).rss).filter((rss): rss is number => rss !== null);
            return known.length === 0 ? null : known.reduce((sum, rss) => sum + rss, 0);
        };
        // The grace's clock is the store: the live numbers change it every 10 s while visible.
        const card = leftoverCardGroups(runningList?.services ?? [], leftoverFirstSeen.current, [...laterLeftovers, ...reviewedLeftovers], Date.now(), memoryOf);
        return card === null ? null : { content: { groups: card.groups, canReview: statusbarShown }, services: card.services };
        // `leftoverGraceTick` is the clock: a stack's grace ending is not a store change.
    }, [runningList, runningLive, laterLeftovers, reviewedLeftovers, statusbarShown, leftoverGraceTick]);
    useEffect(() => {
        const next = nextLeftoverGraceAt(leftoverFirstSeen.current, Date.now());
        if (next === null) return undefined;
        const timer = setTimeout(() => setLeftoverGraceTick(tick => tick + 1), next - Date.now() + 50);
        return () => clearTimeout(timer);
    }, [runningList, leftoverGraceTick]);
    const laterLeftoverCard = useCallback((): void => {
        if (leftoverCard === null) return;
        const keys = [...new Set([...laterLeftovers, ...leftoverCard.content.groups.map(group => group.key)])];
        setLaterLeftovers(keys);
        writeLaterLeftovers(keys);
    }, [laterLeftovers, leftoverCard]);
    const stopLeftoverCard = useCallback((): void => {
        if (leftoverCard === null) return;
        const groups = leftoverCard.content.groups;
        requestStop(leftoverCard.services, groups.length === 1 ? `left in ${groups[0]?.name ?? ''}` : `left in ${String(groups.length)} deleted worktrees`);
    }, [leftoverCard, requestStop]);
    const reviewLeftoverCard = useCallback((): void => {
        // The popover lists them now; the card would only cover it. Not remembered: next session,
        // or another worktree's stacks, bring it back.
        if (leftoverCard !== null) setReviewedLeftovers(keys => [...new Set([...keys, ...leftoverCard.content.groups.map(group => group.key)])]);
        setServicesPopoverRequest(request => request + 1);
    }, [leftoverCard]);
    const showLeftoverServices = useCallback((): void => {
        setLaterLeftovers([]);
        setReviewedLeftovers([]);
        writeLaterLeftovers([]);
    }, []);
    /** The pane header chip's port, beside its own pane; stable so `memo(PaneHeader)` holds. */
    const openPanePort = useCallback((paneID: string, port: RunningServicePort): void => {
        act.openLinkInWebPane(paneID, portURL(port));
    }, [act]);
    /** The wire's workspace ids are uppercase; the mirror's are whatever the daemon minted. */
    const selectWorkspaceByWireID = useCallback((workspaceID: string): void => {
        const target = store.getState().daemon.state.workspaces.find(workspace => workspace.id.toUpperCase() === workspaceID.toUpperCase());
        if (target !== undefined) activateWorkspaceAndReveal(target.id);
    }, [activateWorkspaceAndReveal, store]);
    // docs/running-services.md §7: each pane header's port chip, from the daemon's last scan.
    const runningServices = kelpi.daemon.runningServices;
    const servicePortsFor = useMemo(() => {
        const byPane = new Map<string, RunningServicePort[]>();
        for (const service of runningServices?.services ?? []) {
            if (service.category === 'agent' || service.pane_id === null) continue;
            const key = service.pane_id.toUpperCase();
            byPane.set(key, [...(byPane.get(key) ?? []), ...service.ports]);
        }
        return (paneID: string): readonly RunningServicePort[] => byPane.get(paneID.toUpperCase()) ?? NO_PORTS;
    }, [runningServices]);

    // ── pane context menu (TERM-106…TERM-111) ───────────────────────────────────────

    /** "Rename…" opens the header's own inline field (TERM-112's accepted divergence). */
    const [renameRequest, setRenameRequest] = useState<{ paneID: string; seq: number } | null>(null);
    const startPaneRename = useCallback((paneID: string): void => {
        setRenameRequest((current) =>
            current?.paneID === paneID ? { paneID, seq: current.seq + 1 } : { paneID, seq: 1 }
        );
    }, []);

    /**
     * §TERM-103: the markdown header's copy button. Same token shape as the rename field — the
     * menu belongs to the content frame (rich text needs its iframe), so the header asks and
     * the frame opens; asking twice re-opens it after the first menu was dismissed.
     */
    const [copyRequest, setCopyRequest] = useState<{ paneID: string; seq: number } | null>(null);
    const onCopyDocument = useCallback((paneID: string): void => {
        setCopyRequest((current) =>
            current?.paneID === paneID ? { paneID, seq: current.seq + 1 } : { paneID, seq: 1 }
        );
    }, []);

    const onPaneContextMenu = useCallback(
        (paneID: string, event: { clientX: number; clientY: number }): void => {
            setPaneMenu({ paneID, ...menuAnchorFromEvent(event) });
        },
        []
    );

    /**
     * The header's right-click menu, item for item from `PaneHeaderView.swift:353-364`:
     * Rename…, Close Pane (destructive), Split Right, Split Down, New Web Pane, Status ▸
     * (shell panes only, current value checkmarked), Move to Workspace ▸ (every OTHER
     * workspace), Exclude/Include in Sync (only while the workspace's sync is on), Open in
     * Finder, Copy Working Directory.
     *
     * Two deliberate differences, both stated where they happen: "Rename…" opens the header's
     * INLINE field rather than a sheet (TERM-112's accepted divergence — the field is already
     * the port's rename affordance), and "Open in Finder" is hidden outside the Electron shell,
     * because a browser tab has no file manager to reveal into and an item that silently does
     * nothing is worse than an absent one.
     */
    const paneMenuItems = useMemo<readonly MenuItemSpec[]>(() => {
        if (paneMenu === null) return [];
        const pane = paneByID.get(paneMenu.paneID);
        if (pane === undefined) return [];
        const paneID = pane.id;
        const others = daemon.state.workspaces.filter((candidate) => candidate.id !== workspace?.id);
        const syncActive = workspace?.isSyncInputActive ?? false;
        const excluded = (workspace?.syncInputExcluded ?? EMPTY_IDS).includes(paneID);
        const items: MenuItemSpec[] = [
            {
                id: 'rename',
                label: 'Rename…',
                onSelect: () => startPaneRename(paneID)
            },
            { id: 'close', label: 'Close Pane', danger: true, onSelect: () => act.closePane(paneID) },
            { id: 'sep-split', label: '', kind: 'separator' },
            {
                id: 'split-right',
                label: 'Split Right',
                onSelect: () => act.splitPane(paneID, 'horizontal')
            },
            {
                id: 'split-down',
                label: 'Split Down',
                onSelect: () => act.splitPane(paneID, 'vertical')
            },
            { id: 'new-web', label: 'New Web Pane', onSelect: () => act.newWebPane(paneID) }
        ];

        // §5.7: status is a shell-only concept, so the submenu is too — the daemon's state
        // machine no-ops for anything else and an inert submenu would be a lie.
        if (pane.type === 'shell') {
            items.push(
                { id: 'sep-status', label: '', kind: 'separator' },
                {
                    id: 'status',
                    label: 'Status',
                    submenu: [
                        {
                            id: 'status-idle',
                            label: 'Idle',
                            checked: pane.status === 'idle',
                            onSelect: () => act.setPaneStatus(paneID, 'idle')
                        },
                        {
                            id: 'status-running',
                            label: 'Running',
                            checked: pane.status === 'running',
                            onSelect: () => act.setPaneStatus(paneID, 'running')
                        },
                        {
                            id: 'status-waiting',
                            label: 'Awaiting Input',
                            checked: pane.status === 'waitingForInput',
                            onSelect: () => act.setPaneStatus(paneID, 'waitingForInput')
                        }
                    ]
                }
            );
        }

        /*
         * SPACING-REVIEW S43 (OWNER-DIRECTED, 2026-08-29) — the two chrome buttons a narrow web
         * pane SHEDS, kept reachable here.
         *
         * `webpane/WebPane.tsx` ▸ `webChromeFit` drops the dev-tools button below ~272 px of
         * pane and the element-pickup button below ~244 px, so the address bar stops collapsing
         * to a 16 px stub. Shedding a control is only honest if it still has a route, and these
         * two had none anywhere else in the client: the `web_*` bindable actions cover
         * back/forward/reload/tabs/zoom/url and neither of these, and the web pane's own menus
         * are bookmarks and element pickup's destination picker.
         *
         * Added at EVERY width, not only while shed: a menu whose contents change as a pane is
         * dragged narrower is a worse affordance than a stable one, and this is also where the
         * shipped app would have put them if it had them (`PaneHeaderView.swift:353-364` is the
         * pane's own menu). A deliberate addition to that list, and the only one.
         */
        if (pane.type === 'web') {
            items.push(
                { id: 'sep-web', label: '', kind: 'separator' },
                {
                    id: 'web-batch-toggle',
                    label: 'Element Pickup',
                    onSelect: () => void webCommands.batchToggle(paneID)
                },
                {
                    id: 'web-devtools',
                    label: 'Toggle Developer Tools',
                    // Only the shell can open dev tools; in a browser the row would lie, exactly
                    // as the button it stands in for is disabled there.
                    disabled: shellWindowID === null,
                    onSelect: () => void webCommands.toggleDevTools(paneID, null)
                }
            );
        }

        /*
         * workspace-feature.md §12: Move to New Tab, next to Move to Workspace. Only offered while
         * the pane shares its tab (alone, it already is a tab of its own).
         */
        const sharesTab = workspace !== null && onScreenPaneIDs(workspace).length > 1;
        items.push(
            { id: 'sep-move-tab', label: '', kind: 'separator' },
            {
                id: 'move-to-new-tab',
                label: 'Move to New Tab',
                disabled: !sharesTab,
                onSelect: () => act.movePaneToNewTab(paneID)
            }
        );

        if (others.length > 0) {
            items.push(
                {
                    id: 'move-to-workspace',
                    label: 'Move to Workspace',
                    submenu: others.map((candidate) => ({
                        id: `move-${candidate.id}`,
                        label: candidate.name,
                        onSelect: () => act.movePaneToWorkspace(paneID, candidate.id)
                    }))
                }
            );
        }

        if (syncActive) {
            items.push(
                { id: 'sep-sync', label: '', kind: 'separator' },
                {
                    id: 'sync-exclude',
                    label: excluded ? 'Include in Sync' : 'Exclude from Sync',
                    onSelect: () => act.setSyncExcluded(paneID, !excluded)
                }
            );
        }

        items.push({ id: 'sep-fs', label: '', kind: 'separator' });
        if (shellWindowID !== null) {
            items.push({ id: 'reveal', label: 'Open in Finder', onSelect: () => act.revealPane(paneID) });
        }
        items.push({
            id: 'copy-cwd',
            label: 'Copy Working Directory',
            onSelect: () => act.copyWorkingDirectory(paneID)
        });
        items.push(...pluginMenuItems(pluginCommands.menu('pane', paneID)));
        return items;
    }, [act, daemon.state.workspaces, paneByID, paneMenu, shellWindowID, startPaneRename, webCommands, workspace, pluginCommands.commands]);

    /**
     * The search overlay, drawn over the pane the DAEMON says is being searched.
     *
     * `searchingPaneID` is workspace state, so a second window watching the same workspace shows
     * the bar in the same place with the same counter — and closing it in one closes it in both.
     */
    const renderPaneOverlay = useCallback(
        (paneID: string): ReactNode => {
            if (workspace === null || workspace.searchingPaneID !== paneID) return null;
            // Markdown/diff panes have their own in-frame find bar (`content/ContentFrame.tsx`);
            // this overlay is the terminal's, and the daemon only counts for a terminal.
            const pane = paneByID.get(paneID);
            if (pane === undefined || pane.type !== 'shell') return null;
            return (
                <PaneSearchOverlay
                    paneID={paneID}
                    // Seeds the field on mount only, so the live needle is read at render and costs
                    // nothing afterwards; it is what a fallback from a presenter mid-word needs.
                    needle={liveSearchNeedle(paneID, workspace.searchNeedle)}
                    total={workspace.searchTotal}
                    selected={workspace.searchSelected}
                    onNeedleChange={act.setSearchNeedle}
                    onNext={() => act.stepSearch('next')}
                    onPrevious={() => act.stepSearch('prev')}
                    onClose={() => {
                        act.closeSearch();
                        handBackPaneCaret(paneID);
                    }}
                />
            );
        },
        // `liveSearchNeedle` reads a ref, so the draft is not a dependency of this callback.
        [act, paneByID, workspace]
    );

    /**
     * The same open search, as a `pane.search` presenter is told about it.
     *
     * Built here rather than in the grid because every fact in it is the assembly's: the workspace
     * mirror carries the needle, the total and the selection, this window carries the case flag, and
     * `searchReveal` carries the last reply's match. The grid adds the one thing it owns, which is
     * where the box goes.
     *
     * Null for every pane kind but a shell, which is the placement's own rule
     * (`pane-search/contract.ts`): a markdown or diff preview counts inside its own frame and a web
     * pane counts inside its page, so neither has a total the daemon could state and both keep the
     * native bar that `renderPaneOverlay` above already declines to draw for them.
     */
    const paneSearchSession = useMemo<PaneSearchSession | null>(() => {
        const paneID = workspace?.searchingPaneID ?? null;
        if (workspace === null || paneID === null) return null;
        const pane = paneByID.get(paneID);
        if (pane === undefined || !isPaneSearchKind(pane.type)) return null;
        const reveal = searchReveal?.paneID === paneID ? searchReveal : null;
        return {
            paneID,
            kind: pane.type,
            // The needle as this window last set it, which leads the daemon's by at most a debounce
            // and a round trip (`searchDraft`): the native bar's field shows the same thing.
            needle: liveSearchNeedle(paneID, workspace.searchNeedle),
            caseSensitive: searchCaseSensitive,
            total: workspace.searchTotal,
            selected: workspace.searchSelected,
            match:
                reveal === null
                    ? null
                    : {
                          line: reveal.line,
                          col: reveal.col,
                          length: reveal.length,
                          linesFromBottom: reveal.linesFromBottom
                      }
        };
        // `searchDraft` is the render trigger for the ref `liveSearchNeedle` reads.
    }, [workspace, paneByID, searchCaseSensitive, searchDraft, searchReveal]);

    /**
     * The write path a search presenter's calls reach: the window's own verbs, unchanged.
     *
     * Each one takes the pane id the presenter named even though the verbs work on the workspace's
     * own searching pane, and that is not redundancy for its own sake: the presenter host has
     * already refused any id but the one the published frame carries, so passing it through is what
     * makes the two agree in the one place a reader would look. `close` hands the caret back with
     * the same call the native bar's ✕ makes, because a closed search that left the caret in a
     * sandbox is the defect this surface is most likely to have.
     */
    const paneSearchActions = useMemo<PaneSearchActions>(
        () => ({
            setNeedle: (_paneID, needle) => {
                act.setSearchNeedle(needle);
            },
            setCaseSensitive: (_paneID, on) => {
                act.setSearchCaseSensitive(on);
            },
            step: (_paneID, direction) => {
                act.stepSearch(direction);
            },
            close: (paneID) => {
                act.closeSearch();
                handBackPaneCaret(paneID);
            },
            declareBox: (paneID, size) => {
                setPaneSearchBox(paneID, size);
            },
            // A withdrawal needs a pane that still exists, not the pane the frame names: see
            // `pane-search/presenter.ts` on why refusing one is a trap.
            knows: (paneID) => paneByID.has(paneID)
        }),
        [act, handBackPaneCaret, paneByID]
    );

    // ── pane bodies ─────────────────────────────────────────────────────────────────

    /**
     * A modal is up, so every embedded web view has to go back to the holder.
     *
     * A web pane's page is a native `WebContentsView` layered ON TOP of this renderer by the
     * Electron shell — it is not part of the DOM and no z-index, backdrop or `opacity` in here
     * can get above it. Left in place, a live page would keep painting over the settings window
     * or the command palette, so the pane reports itself hidden for as long as the modal is open
     * and the shell parks the view off-screen (`webpane/geometry.ts` → `shell/webhost/embed.ts`).
     * The page keeps running; only its placement is suspended. A pane that is on screen is also
     * told `coveredByModal`, so it parks behind a still frame of its page (`webpane/poster.ts`)
     * rather than sitting empty around the modal.
     *
     * **UI-FIDELITY H1** — this used to be only the four modals THIS component owns state for,
     * and every other app-modal surface was missing: the shell's quit dialog, the graft swap
     * prompt, the agent-delete gate, every `ContextMenu`, the toast stack, the inspector's
     * sheets. All of them were therefore painted UNDER a live page —
     * `docs/audit/run-O/53-agent-lifecycle-quit-dialog.png` is "Quit Kelpi?" sliced at the page's
     * left edge with **Cancel entirely off-screen**, and `run-O/83-graft-swap-prompt-prompt.png`
     * is the swap prompt cut to "Kee".
     *
     * So the predicate is the assembly's own state PLUS `useAnyModalOpen()` — the registry each
     * modal surface counts itself into for as long as it is painted
     * (`chrome/modal-presence.ts`). The assembly's four stay written out because they ARE this
     * component's state; everything it cannot see (a dialog the SHELL opens, a prompt rendered
     * inside the inspector, a portal menu) registers instead, which is also why a surface added
     * later cannot be forgotten here.
     *
     * The toast stack in that list has since moved to the finer registration (§N26): it parks the
     * panes its corner box covers by registering its RECT, because a window modal is also what a
     * shared prompt stands down for. It parks the same panes here, where nothing is measurable,
     * and hides nothing that is up. In a shell window it parks nothing at all once the shell's
     * corner layer is drawing it above the pages (`chrome/corner-layer.ts`).
     */
    const modalOpen =
        settingsTab !== null || helpOpen || createSheetOpen || anyModalMounted;

    /**
     * C9 - the content row, for the phone's one key bar (`terminal/PhoneKeyBar.tsx`).
     *
     * The bar sits out of flow at this row's bottom edge and pads the row by its own height, so it
     * needs the node; a ref rather than a wrapper element because a wrapper that exists only on a
     * phone would re-parent (and therefore rebuild) every pane the moment the form factor flipped.
     * Nothing writes to it on a desktop.
     */
    const contentRowRef = useRef<HTMLDivElement | null>(null);

    // ── drag-and-drop + ⌘-click (CONT-121/122, APP-103, TERM-040/041/052) ────────────

    /** Whether a file-shaped drag is over the window (the highlight; TERM-041). */
    const [dropActive, setDropActive] = useState(false);
    /**
     * `dragenter`/`dragleave` fire for every child the pointer crosses, so a plain boolean
     * flickers. Counting enters and leaves is the standard fix and the only state that survives
     * crossing a pane divider mid-drag.
     */
    const dragDepth = useRef(0);

    const onDragOver = useCallback((event: DragEvent<HTMLDivElement>): void => {
        // ALWAYS prevented, even for a drag we will refuse: Chromium's default for a file
        // dropped on a page is to NAVIGATE to it, which would replace the whole app with a text
        // file. `dropEffect` is what actually communicates the refusal to the user.
        event.preventDefault();
        const accepted = dragCarriesFile(event.dataTransfer?.types);
        if (event.dataTransfer !== null) event.dataTransfer.dropEffect = accepted ? 'copy' : 'none';
    }, []);

    const onDragEnter = useCallback((event: DragEvent<HTMLDivElement>): void => {
        event.preventDefault();
        dragDepth.current += 1;
        if (dragCarriesFile(event.dataTransfer?.types)) setDropActive(true);
    }, []);

    const onDragLeave = useCallback((): void => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDropActive(false);
    }, []);

    const onDrop = useCallback(
        (event: DragEvent<HTMLDivElement>): void => {
            event.preventDefault();
            dragDepth.current = 0;
            setDropActive(false);
            const data = event.dataTransfer;
            if (data === null) return;

            // TERM-040: a drop onto a TERMINAL types the paths instead of opening them,
            // shell-escaped and space-separated, exactly what `SurfaceView.swift:660-701` did.
            // It is the only route that handles several files, and the only one that accepts a
            // non-markdown path (a `.md` included: a terminal types what is dropped on it),
            // because a shell or an agent can do something useful with either.
            //
            // The whole terminal pane body counts, not only the engine's host element: its edge
            // padding and anything drawn over the canvas are still "this terminal" to the user.
            const target = event.target;
            const terminalPaneID =
                target instanceof Element
                    ? target.closest('[data-pane-id][data-terminal-status]')?.getAttribute('data-pane-id') ?? null
                    : null;
            if (terminalPaneID !== null) {
                const plan = terminalDropPlan(data);
                // TERM-041: a drag offering none of the accepted types (plain text) is refused
                // outright: nothing is typed, and the window-level route is not consulted either.
                if (plan.kind === 'ignore') return;
                const deliver = (outcome: { readonly text: string | null; readonly notice: string | null }): void => {
                    if (outcome.text !== null) act.typeDroppedPaths(terminalPaneID, outcome.text);
                    if (outcome.notice !== null) notifyFailure('Drop file', outcome.notice);
                };
                if (plan.kind === 'type') {
                    deliver(resolvedDropOutcome({ paths: plan.paths, unresolved: 0, error: null }));
                    return;
                }
                // #288: a drop from Finder, whose paths only the shell can read. A browser has no
                // shell to ask, so it says why nothing was typed rather than doing nothing.
                if (droppedFiles === null) {
                    notifyFailure('Drop file', BROWSER_FILE_DROP_NOTICE);
                    return;
                }
                void droppedFiles.resolve(plan.files).then((resolution) => {
                    deliver(resolvedDropOutcome(resolution));
                });
                return;
            }

            const decision = dropDecision(data);
            if (decision.kind === 'open') act.openDroppedPath(decision.path);
            else if (decision.kind === 'reject') notifyFailure('Open file', decision.reason);
        },
        [act, droppedFiles, notifyFailure]
    );

    /**
     * TERM-043 — pasting an image into a terminal.
     *
     * The rule is the Swift one (`GhosttyApp.swift:92-99`): only when the clipboard carries NO
     * text. The bytes go to the daemon, which writes them next to the other clipboard images and
     * types the escaped path — the file has to exist on the DAEMON's filesystem, which is where
     * the agent reading it runs, so the client cannot do this half itself.
     */
    const onPasteCapture = useCallback(
        (event: ClipboardEvent): void => {
            const data = event.clipboardData;
            if (data === null) return;
            if (data.getData('text/plain') !== '') return;
            const image = [...data.items].find((item) => item.kind === 'file' && item.type.startsWith('image/'));
            if (image === undefined) return;
            const target = event.target;
            const host = target instanceof Element ? target.closest('[data-terminal-host]') : null;
            const paneID = host?.closest('[data-pane-id]')?.getAttribute('data-pane-id')
                ?? selectFocusedPaneID(store.getState());
            if (paneID === null) return;
            const file = image.getAsFile();
            if (file === null) return;
            event.preventDefault();
            event.stopPropagation();
            actRef.current.pasteImage(paneID, file);
        },
        [store]
    );

    useEffect(() => {
        window.addEventListener('paste', onPasteCapture, true);
        return () => window.removeEventListener('paste', onPasteCapture, true);
    }, [onPasteCapture]);

    /**
     * #326: plain clicks on terminal links. The tracker decides when a click was a single,
     * unmodified, undragged click and asks the daemon (`probe-terminal-target`, no side effects)
     * whether the cell is a link a ⌘-click would open; only then does the menu open. See
     * `app/link-click.ts`.
     */
    const linkClicks = useMemo(
        () =>
            createLinkClickTracker({
                // #328: asked of the daemon that owns the pane (a remote workspace's, for its panes).
                probe: async (paneID, cell) => {
                    const reply = await (paneHandle(paneID)?.linkCommands?.() ?? commands).probeTerminalTarget({
                        paneID,
                        row: cell.row,
                        col: cell.col,
                        history: cell.history
                    });
                    if (!isOkReply(reply) || replyIgnoredHistory(reply, cell.history)) return null;
                    return { opened: replyText(reply, 'opened'), url: replyText(reply, 'url') };
                },
                open: (request) => {
                    setLinkMenu({ ...request, remote: paneHandle(request.paneID)?.linkCommands?.() !== undefined });
                }
            }),
        [commands]
    );

    useEffect(() => {
        // A key, a scroll or a blur means the user moved on: a pending menu is dropped, and an
        // open one closes. The menu is passive (`passiveKeys`), so the key itself is NOT consumed
        // and still reaches the terminal: ↑ is history, Escape is the agent's interrupt.
        const dismiss = (event: Event): void => {
            linkClicks.cancel();
            const target = event.target;
            if (event.type === 'keydown' && target instanceof Element && target.closest('[role="menu"]') !== null) return;
            setLinkMenu(null);
        };
        window.addEventListener('keydown', dismiss, true);
        window.addEventListener('wheel', dismiss, { capture: true, passive: true });
        window.addEventListener('blur', dismiss);
        return () => {
            window.removeEventListener('keydown', dismiss, true);
            window.removeEventListener('wheel', dismiss, { capture: true });
            window.removeEventListener('blur', dismiss);
            linkClicks.cancel();
        };
    }, [linkClicks]);

    const onRootMouseDownCapture = useCallback(
        (event: ReactMouseEvent<HTMLDivElement>): void => {
            linkClicks.pointerDown(event.clientX, event.clientY, event.button);
        },
        [linkClicks]
    );

    const onRootMouseMoveCapture = useCallback(
        (event: ReactMouseEvent<HTMLDivElement>): void => {
            if ((event.buttons & 1) !== 0) linkClicks.pointerMove(event.clientX, event.clientY);
        },
        [linkClicks]
    );

    /**
     * ⌘-click a path in a terminal (CONT-122 / TERM-052).
     *
     * The pane answers which cell was clicked from the engine's canvas and real cell size. Only
     * a renderer that cannot (a plugin terminal) falls back to dividing the host box by the grid,
     * which drifts toward the bottom and right edges: the box also holds the sub-cell remainder,
     * so its rows and columns are slightly larger than the ones painted, and a click in the top
     * part of a link on a low row landed on the row above. The daemon reads the token at the
     * cell and decides what it is (`ws/desktop.ts`).
     */

    const onRootClickCapture = useCallback(
        (event: ReactMouseEvent<HTMLDivElement>): void => {
            if (event.button !== 0) return;
            const target = event.target;
            if (!(target instanceof Element)) return;
            const host = target.closest('[data-terminal-host]');
            if (host === null) return;
            const paneID = host.closest('[data-pane-id]')?.getAttribute('data-pane-id') ?? null;
            if (paneID === null) return;
            const handle = paneHandle(paneID);
            const measured = handle?.cellAt;
            let cell: TerminalCell | null;
            if (measured !== undefined) {
                cell = measured(event.clientX, event.clientY);
            } else {
                const geometry = getPaneDimensions(paneID);
                if (geometry === null) return;
                cell = cellFromPoint({
                    rect: host.getBoundingClientRect(),
                    cols: geometry.cols,
                    rows: geometry.rows,
                    clientX: event.clientX,
                    clientY: event.clientY
                });
            }
            if (cell === null) return;
            if (!event.metaKey) {
                // #326: observed, never consumed: a mouse-tracking TUI still gets this click. Not
                // on the phone layout, where a tap is the keyboard's and a split is a card.
                if (arrangementGuards.current.phoneActive) return;
                linkClicks.click({
                    paneID,
                    cell,
                    clientX: event.clientX,
                    clientY: event.clientY,
                    button: event.button,
                    detail: event.detail,
                    metaKey: event.metaKey,
                    ctrlKey: event.ctrlKey,
                    altKey: event.altKey,
                    shiftKey: event.shiftKey
                });
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            act.openTerminalTarget(paneID, cell, handle?.linkCommands?.());
        },
        [act, getPaneDimensions, linkClicks]
    );

    /**
     * #303: what a ⌘-click at this cell would open, as the cells a hover underlines.
     *
     * The question `onRootClickCapture` above asks on a click, asked of the same daemon
     * (`commands`, this window's runtime) as `probe-terminal-target`, which answers it the same
     * way and does none of it. This window's own shell panes; a remote workspace's panes ask
     * their own daemon (`linkCommands`, #328).
     */
    const probeTerminalLink = useMemo(() => probeLinkVia(commands), [commands]);
    /** The same question for a phone's tap on a link, answered with the URL it would open. */
    const probeTerminalLinkURL = useMemo(() => probeLinkURLVia(commands), [commands]);

    const renderPane = useCallback<RenderPane>(
        (paneID, _frame, focused, renderState) => {
            const pane = paneByID.get(paneID);
            if (pane === undefined) return null;
            // A terminal pane's own size (⌘= under `font-size-scope = pane`) over the daemon-wide
            // one. An older daemon's panes carry no such field, which reads the same as null.
            const terminalFontSize = pane.terminalFontSize ?? terminalFont.fontSize;

            // Content bodies subscribe on mount and unsubscribe on unmount, so the daemon only
            // reads and watches files somebody is actually looking at (M5).
            // CONT-081: an external `$EDITOR` session turns a markdown pane into a terminal
            // for as long as the editor runs. Checked BEFORE the type switch, because the pane
            // is still a markdown pane throughout — that is what lets the daemon flip it back
            // to preview when the editor exits (CONT-091) without recreating anything.
            if (pane.externalEditorCommand !== null && mountedSet.has(paneID)) {
                return (
                    <TerminalFeaturePane
                        runtime={runtime}
                        workspaceID={workspace?.id ?? ''}
                        claimedChords={allViewChords}
                        paneID={paneID}
                        ptyApi={runtime.pty}
                        focused={focused}
                        visible={renderState.visible}
                        // §TERM-036: the accessible name is what the header shows, not the id.
                        accessibilityName={paneDisplayTitle(pane, daemonHome)}
                        theme={paneTheme}
                        background={paneFill}
                        allowTransparency={paneTransparency}
                        {...(terminalFont.fontFamily !== null ? { fontFamily: terminalFont.fontFamily } : {})}
                        {...(terminalFontSize !== null ? { fontSize: terminalFontSize } : {})}
                        {...(terminalFont.paddingX !== null ? { paddingX: terminalFont.paddingX } : {})}
                        {...(terminalFont.paddingY !== null ? { paddingY: terminalFont.paddingY } : {})}
                        {...(terminalFont.cellHeightAdjust !== null
                            ? { cellHeightAdjust: terminalFont.cellHeightAdjust }
                            : {})}
                        // #171: whether ⌥ composes a character or is the Alt modifier.
                        macosOptionAsAlt={optionAsAlt}
                        onFocusRequest={onTerminalFocus}
                        onDimensionsChange={onDimensionsChange}
                        reveal={null}
                        createRenderer={createRenderer}
                    />
                );
            }
            const renderDocument = (): ReactNode => isDocumentPane(pane.type) ? <DocumentPane
                runtime={runtime} workspaceID={workspace?.id ?? ''} kind={pane.type}
                paneID={paneID} content={content} csv={csv} editing={pane.isEditing} phone={phoneActive}
                filePath={pane.filePath} wrap={pane.scratchpadWrap} focused={focused} visible={renderState.visible}
                background={paneFill} documentBackground={contentDocumentFill} onFocusRequest={onTerminalFocus}
                onToggleEdit={act.toggleMarkdownEdit} findToken={findRequest?.paneID === paneID ? findRequest.seq : 0}
                copyToken={copyRequest?.paneID === paneID ? copyRequest.seq : 0} findPalette={findPalette}
                claimedChords={allViewChords} onOpenExternalEditor={act.openExternalEditor} /> : null;
            const renderers = {
                [pane.plugin?.viewID ?? 'kelpi.plugin']: () => {
                    return pane.plugin ? <PluginView runtime={runtime} pluginID={pane.plugin.pluginID} viewID={pane.plugin.viewID} descriptor={pane.plugin} focused={focused} paneID={paneID} workspaceID={workspace?.id} visible={renderState.visible} claimedChords={allViewChords} /> : <ContentPanePlaceholder pane={pane} />;
                },
                'kelpi.markdown': renderDocument,
                'kelpi.csv': renderDocument,
                'kelpi.diff': renderDocument,
                'kelpi.scratchpad': renderDocument,
                // §12: an image file, drawn straight from the daemon's `/pane-assets/` route.
                'kelpi.image': () => (
                    <ImagePane
                        runtime={runtime}
                        paneID={paneID}
                        filePath={pane.filePath}
                        focused={focused}
                        visible={renderState.visible}
                        phone={phoneActive}
                        background={paneFill}
                        onFocusRequest={onTerminalFocus}
                    />
                ),
                // The one pane whose body this client cannot draw: the page lives in a native view
                // the Electron shell owns. The chrome is ours, the page area is a measured hole
                // (`webpane/WebPane.tsx`), and in a browser that hole holds an honest card.
                'kelpi.web': () => {
                    const web = workspace?.webPanes[paneID];
                    // WEB-032/WEB-033/WEB-034: the ACTIVE tab's own last report. Reading it per tab
                    // is what makes a switch snap to the new tab's state instead of stranding the
                    // old one's bar.
                    const activeWebTab =
                        (web?.tabs ?? []).find((tab) => tab.id === web?.activeTabID) ?? web?.tabs[0] ?? null;
                    const nav = webUI.navStates[navStateKey(paneID, activeWebTab?.id ?? null)];
                    return (
                        <BrowserFeaturePane
                            runtime={runtime}
                            workspaceID={workspace?.id ?? ''}
                            claimedChords={allViewChords}
                            paneID={paneID}
                            tabs={web?.tabs ?? EMPTY_WEB_TABS}
                            activeTabID={web?.activeTabID ?? null}
                            isPrivate={web?.isPrivate ?? false}
                            loading={nav?.loading ?? false}
                            canGoBack={nav?.canGoBack ?? false}
                            canGoForward={nav?.canGoForward ?? false}
                            focused={focused}
                            visible={renderState.visible && !modalOpen}
                            coveredByModal={renderState.visible && modalOpen}
                            embedded={shellWindowID !== null}
                            commands={webCommands}
                            onGeometry={webGeometry.report}
                            onHidden={webGeometry.hide}
                            onFocusRequest={onTerminalFocus}
                            findToken={webFindRequest?.paneID === paneID ? webFindRequest.seq : 0}
                            focusURLToken={webURLRequest?.paneID === paneID ? webURLRequest.seq : 0}
                            batch={webUI.batches[paneID] ?? null}
                            batchDestinations={batchDestinations(panes, paneID)}
                            favourites={webUI.favourites}
                            /*
                             * Every route into Settings is ONE function (the shared settings
                             * contracts' routing rule). This one used to call `setSettingsTab`
                             * directly, which meant the web pane's "Manage favourites…" bypassed
                             * whatever `openSettings` does on the way in - today the tab, next
                             * phase the surface's section routing.
                             */
                            onManageFavourites={() => {
                                openSettings('web');
                            }}
                        />
                    );
                },
                'kelpi.shell': () => {
                    if (!mountedSet.has(paneID)) {
                        return <ContentPanePlaceholder pane={pane} variant="detached" />;
                    }
                    /*
                     * SET-219 / TERM-021's terminal half, and #306. The engine highlights every
                     * visible match of the needle the daemon is counting in the `search-match-*`
                     * colours, and the selected one in the `-current` pair - ghostty's
                     * `search-background` and `search-selected-background` - on a layer of its own,
                     * so a drag-selection keeps the theme's selection colours throughout.
                     *
                     * The daemon's needle, not this window's draft, so the highlights and the counter
                     * always describe the same needle, in every window attached to the workspace. The
                     * revealed match is the current one only while the daemon's selection still
                     * names it (see `searchReveal`).
                     */
                    const searching = workspace !== null && workspace.searchingPaneID === paneID ? workspace : null;
                    const reveal = searchReveal?.paneID === paneID ? searchReveal : null;
                    const search: TerminalSearchHighlight | null =
                        searching === null || searching.searchNeedle === ''
                            ? null
                            : {
                                  needle: searching.searchNeedle,
                                  caseSensitive: searchCaseSensitive,
                                  current:
                                      reveal !== null &&
                                      searching.searchSelected !== null &&
                                      (reveal.selected === null || reveal.selected === searching.searchSelected)
                                          ? reveal
                                          : null
                              };
                    return (
                        <TerminalFeaturePane
                            runtime={runtime}
                            workspaceID={workspace?.id ?? ''}
                            claimedChords={allViewChords}
                            paneID={paneID}
                            ptyApi={runtime.pty}
                            focused={focused}
                            visible={renderState.visible}
                            // §TERM-036: the accessible name is what the header shows, not the id.
                            accessibilityName={paneDisplayTitle(pane, daemonHome)}
                            theme={shellPaneTheme}
                            background={paneFill}
                            allowTransparency={paneTransparency}
                            {...(terminalFont.fontFamily !== null ? { fontFamily: terminalFont.fontFamily } : {})}
                            {...(terminalFontSize !== null ? { fontSize: terminalFontSize } : {})}
                            {...(terminalFont.paddingX !== null ? { paddingX: terminalFont.paddingX } : {})}
                            {...(terminalFont.paddingY !== null ? { paddingY: terminalFont.paddingY } : {})}
                            {...(terminalFont.cellHeightAdjust !== null
                                ? { cellHeightAdjust: terminalFont.cellHeightAdjust }
                                : {})}
                            // #171: whether ⌥ composes a character or is the Alt modifier.
                            macosOptionAsAlt={optionAsAlt}
                            onFocusRequest={onTerminalFocus}
                            onDimensionsChange={onDimensionsChange}
                            reveal={reveal}
                            search={search}
                            // #303: the hover underline asks the daemon a ⌘-click here goes to.
                            probeLink={probeTerminalLink}
                            // A phone's tap on a link asks the same daemon, to offer it.
                            probeLinkURL={probeTerminalLinkURL}
                            createRenderer={createRenderer}
                        />
                    );
                }
            };
            return renderRegisteredView(renderers, pane.plugin?.viewID ?? `kelpi.${pane.type}`, () => <ContentPanePlaceholder pane={pane} />);
        },
        [
            act,
            content,
            csv,
            phoneActive,
            findRequest,
            // §TERM-103: without this the frame would be frozen at the token it had when the
            // callback was last built, and the header's copy button would open nothing.
            copyRequest,
            // H9: a re-recorded keybinding has to reach a preview that is already open.
            contentPaneChords,
            allViewChords,
            shellPaneTheme,
            searchReveal,
            searchCaseSensitive,
            paneByID,
            workspace,
            mountedSet,
            runtime,
            // §TERM-036: the accessible name is home-abbreviated, so it moves with the answer.
            daemonHome,
            paneTheme,
            paneFill,
            contentDocumentFill,
            terminalFont,
            // #171: a Settings toggle has to reach the pane that is already mounted.
            optionAsAlt,
            onTerminalFocus,
            onDimensionsChange,
            probeTerminalLink,
            probeTerminalLinkURL,
            createRenderer,
            webCommands,
            webGeometry,
            // The web pane's own per-client state: ⌘F / ⌘L tokens, the batch session, the
            // favourites list. Omitting any of them freezes the rendered pane at the value it
            // had when the callback was last built — the find bar simply never opens.
            webFindRequest,
            webURLRequest,
            webUI,
            panes,
            shellWindowID,
            modalOpen
        ]
    );

    // ── render ──────────────────────────────────────────────────────────────────────

    const ready = daemon.hasSnapshot;

    /**
     * The palette's mount, built once for whichever tree is on screen: the desktop's content row
     * (§M53) or the phone shell's content box. `InteractionPaletteSlot` renders the presenter over
     * the window's session (`interaction/PaletteHost.tsx`); the two props left here are window
     * facts the surface does not hold: the theme bucket, and B5's form-factor window.
     */
    const palette = <InteractionPaletteSlot surface={surface} bucket={bucket} formFactorWindow={props.formFactorWindow} presenters={!phoneActive} chords={presenterChords} />;
    const target = props.target ?? { url: undefined, token: undefined, fromQuery: false };
    const selectWorkbench = (slot: WorkbenchSlotID, id: string): void => {
        workbench.select(slot, id);
        if ((slot !== 'sidebar.primary' && slot !== 'sidebar.secondary') || workbench.sidebars[slot].id === id) return;
        const next = resolveSidebarViews(workbench.views, selectWorkbenchView(workbench.views, workbench.selections, slot, id));
        const swapped = next['sidebar.primary'].id === 'kelpi.inspector' || next['sidebar.secondary'].id === 'kelpi.workspaces';
        // Selecting a view reveals its new host, including an Inspector that was closed.
        if (slot === (swapped ? 'sidebar.secondary' : 'sidebar.primary')) setSidebarVisible(true);
        else setInspectorVisible(true);
    };
    const chromeSource = createChromeFeatureSource({
        runtime, sidebars: workbench.sidebars, sidebarVisible, inspectorVisible,
        remoteWorkspaceSelected: () => remoteSelectionRef.current !== null, shellAvailable: shellWindowID !== null,
        associations: { workspaceID: workspace?.id ?? null, values: inspectorData.associations }, plugins: pluginCommands,
        keymap: snapshotKeymap, toggleSidebar: act.toggleSidebar, toggleInspector: act.toggleInspector,
        arrangement, bottomPanelAvailable,
        toggleBand: (band) => { windowArrangement.toggleBand(band); },
        toggleZenMode: () => { windowArrangement.toggleZenMode(); },
        resetArrangement: () => { windowArrangement.reset(); },
        openSettings, openHelp: () => setHelpOpen(true),
        openPalette: () => { surface.palette.open({ id: 'native:chrome-command', kind: 'native', displayName: 'Command Palette' }); },
        shellAction: act.shellAction, restartControlServer: act.restartControlServer, restartUI, selectPane: statusActions.selectPane,
        tabs: { newTab: () => act.newTab(), closeActiveTab: () => act.closeActiveTab(), selectTabStep: (delta) => act.selectTabStep(delta), selectTab: (tabID) => act.selectTab(tabID) }
    });
    const chromeModel = chromeSource.snapshot();
    /*
     * workspace-feature.md §12 / shell-ui.md §3.3: the tabs of the workspace that fills the pane
     * area, in the title bar: this daemon's active workspace, or a paired daemon's while one is
     * selected (§1.7), read from that daemon's mirror and driven over its connection (the tab
     * actions resolve the same target, `app/remote-tabs.ts`). The leading section takes the
     * sidebar's width while the sidebar is open on the left, so the separator ending it
     * continues the sidebar's edge and the first tab starts where the first pane does; any other
     * arrangement leaves it as wide as its controls.
     */
    const remoteWorkspace = useRemoteWorkspace(activeRemote, remoteSelection?.workspaceID ?? null);
    const tabWorkspace = remoteSelection !== null ? remoteWorkspace : workspace;
    const tabViews = useMemo(() => (tabWorkspace === null ? null : workspaceTabViews(tabWorkspace)), [tabWorkspace]);
    // The shell greys its tab rows and hands a web page the tab chords this window cannot use, so
    // it hears the drawn count on every (re)connect and every change (`window-tabs`).
    const drawnTabCount = tabViews?.length ?? 0;
    useEffect(() => {
        if (shellWindowID === null || ui.connection !== 'connected') return;
        runtime.connection.send(windowTabsReport(drawnTabCount, shellWindowID));
    }, [runtime, shellWindowID, drawnTabCount, ui.connection]);
    const tabBar: WorkspaceTabBarProps | undefined =
        tabWorkspace === null || tabViews === null
            ? undefined
            : {
                  tabs: tabViews,
                  onSelect: (tabID, options) => {
                      act.selectTab(tabID, options?.force === true);
                  },
                  onClose: (tabID) => {
                      act.closeTab(tabID);
                  },
                  onRename: (tabID, name) => {
                      act.renameTab(tabID, name);
                  },
                  onMove: (tabID, index) => {
                      act.moveTab(tabID, index);
                  },
                  onNewTab: () => {
                      act.newTab();
                  },
                  // A tab drops on the rows of its own daemon only: this window's, or, for a
                  // paired daemon's workspace, that daemon's section of the sidebar (`rowDaemon`),
                  // and the move goes over that daemon's connection like every tab action.
                  rowDaemon: remoteSelection?.daemon,
                  workspaceID: tabWorkspace.id,
                  onSelectInWorkspace: (workspaceID, tabID) => {
                      act.selectTabInWorkspace(workspaceID, tabID);
                  },
                  onMoveToWorkspace: (tabID, workspaceID) => {
                      const owner = remoteSelection !== null && activeRemote !== null ? activeRemote.runtime.store : store;
                      const known = owner.getState().daemon.state.workspaces.some((candidate) => candidate.id === workspaceID);
                      if (known && workspaceID !== tabWorkspace.id) act.moveTabToWorkspace(tabID, workspaceID);
                  },
                  onReleaseCaret: () => {
                      handBackPaneCaret(
                          remoteSelection !== null ? remoteWorkspaceOf(activeRemote, remoteSelection.workspaceID)?.focusedPaneID ?? null : selectFocusedPaneID(store.getState())
                      );
                  },
                  newTabMenuItems: [
                      { id: 'new-terminal-tab', label: 'New Terminal Tab', onSelect: () => act.newTab('terminal') },
                      { id: 'new-agent-tab', label: 'New Agent Tab', onSelect: () => act.newTab('agent') },
                      { id: 'new-web-tab', label: 'New Web Tab', onSelect: () => act.newTab('web') },
                      { id: 'new-scratchpad-tab', label: 'New Scratchpad Tab', onSelect: () => act.newTab('scratchpad') },
                      { id: 'separator:new-tab', label: '', kind: 'separator' },
                      {
                          id: 'move-focused-pane-to-new-tab',
                          label: 'Move Focused Pane to New Tab',
                          disabled: onScreenPaneIDs(tabWorkspace).length <= 1,
                          onSelect: () => act.moveFocusedPaneToNewTab()
                      }
                  ],
                  tabMenuItems: (tab: WorkspaceTabView) => {
                      // The workspaces of the daemon that owns this one: a tab cannot change machine.
                      const state = (remoteSelection !== null && activeRemote !== null ? activeRemote.runtime.store : store).getState().daemon.state;
                      const others = sidebarWorkspaceOrder(state)
                          .filter((id) => id !== tabWorkspace.id)
                          .map((id) => state.workspaces.find((candidate) => candidate.id === id))
                          .filter((candidate): candidate is WorkspaceState => candidate !== undefined);
                      const only = workspaceTabs(tabWorkspace).length <= 1;
                      return [
                          { id: 'new-tab-right', label: 'New Tab to the Right', onSelect: () => act.newTab(undefined, tab.index + 1) },
                          { id: 'duplicate-tab', label: 'Duplicate Tab', onSelect: () => act.duplicateTab(tab.id) },
                          { id: 'separator:tab-arrange', label: '', kind: 'separator' },
                          {
                              id: 'split-tab-panes',
                              label: 'Give Each Pane Its Own Tab',
                              disabled: tab.paneCount <= 1,
                              onSelect: () => act.splitTabPanes(tab.id)
                          },
                          {
                              id: 'merge-tab-previous',
                              label: 'Merge Into Previous Tab',
                              disabled: tab.index === 0,
                              onSelect: () => act.mergeTabIntoPrevious(tab.id)
                          },
                          {
                              id: 'move-tab-to-workspace',
                              label: 'Move Tab to Workspace',
                              disabled: others.length === 0,
                              submenu: others.map((target) => ({
                                  id: `move-tab-to:${target.id}`,
                                  label: target.name,
                                  onSelect: () => act.moveTabToWorkspace(tab.id, target.id)
                              }))
                          },
                          { id: 'separator:tab-close', label: '', kind: 'separator' },
                          { id: 'close-tab', label: 'Close Tab', disabled: only, onSelect: () => act.closeTab(tab.id) },
                          { id: 'close-other-tabs', label: 'Close Other Tabs', disabled: only, onSelect: () => act.closeOtherTabs(tab.id) }
                      ];
                  }
              };
    // The panel on the left is the sidebar, or the inspector when they are swapped; its slot's
    // width is animated, so the lead takes the same width on the same curve. The lead's
    // separator is its own last pixel, so it continues the edge line where that panel draws it:
    // the inspector's border is its last pixel too, but the sidebar's line is the resizer's,
    // one pixel past the slot (`SidebarResizer`), so the lead is one pixel wider there.
    const leftSlot = sidebarsSwapped
        ? inspectorShown
            ? { width: inspectorSlide.slot.width, animated: true }
            : null
        : sidebarMounted
          ? { width: sidebarSlide.slot.width + 1, animated: animateSidebar }
          : null;
    const tabLeadWidth = leftSlot === null ? undefined : leftSlot.width;
    const tabLeadAnimated = leftSlot?.animated === true;
    const pluginChrome = usePluginChrome(runtime, chromeSource);
    const executeChrome = (id: string, target: { workspaceID?: string; paneID?: string } = workspace ? { workspaceID: workspace.id } : {}): void => {
        const failed = (error: unknown): void => notifyFailure('Window chrome', error instanceof Error ? error.message : String(error));
        try { void Promise.resolve(chromeSource.execute(id, target)).catch(failed); } catch (error) { failed(error); }
    };
    const terminalGlobalHotkey = settings.general.globalHotkey ? parseKeyTrigger(settings.general.globalHotkey) : null;

    return (
        <TerminalShortcutContext.Provider value={{ bindings, windowChords: terminalWindowChords(bindings),
            blocked: () => surface.blocksWindowInput() || settingsOpenRef.current || helpOpenRef.current || createSheetOpenRef.current,
            globalHotkey: terminalGlobalHotkey ? canonicalTriggerForPlatform(terminalGlobalHotkey, /Mac|iPhone|iPad/.test(navigator.platform)) : null,
            onError: notifyFailure,
            // #382: a copied file's paths come from THIS window's shell, whichever host the pane is on.
            readClipboardFiles: droppedFiles === null ? undefined : () => droppedFiles.resolveClipboard() }}>
        <WorkbenchProvider layout={{ ...workbench, select: selectWorkbench }} runtime={runtime} workspaceID={workspace?.id} chords={allViewChords} navigation={pluginNavigation} navigationTrustedRuntimes={navigationTrustedRuntimes(settings.remoteDaemons, remoteDaemonRuntimes)} services={uiServices} chrome={phoneActive ? null : pluginChrome}
            features={[
                bindWorkspacesFeature({
                    model: workspacesModel, actions: act, lifecycle: workspacesLifecycle, store,
                    repos: inspectorData.repos, remotes: remoteDaemonRuntimes, remoteSelection,
                    selectRemote: setRemoteSelection, bucket, reportSelection: reportWorkspaceSelection,
                    suppressDeleteConfirm: () => { settingsActions.setGeneralSetting('confirm-workspace-delete', 'false'); },
                    worktreeCleanup: worktreeCleanupSource,
                    openSettings: section => openSettings(section === 'labels' ? 'labels' : DEFAULT_SETTINGS_TAB),
                    reportFailure: notifyFailure,
                    openServicePort,
                    showServices: (workspaceID: string) => { selectWorkspaceByWireID(workspaceID); setInspectorVisible(true); },
                    stopServices: stopWorkspaceServices,
                    // app-state-core.md §5.5: the group repository sheet's Choose Folder…,
                    // desktop app only (see `browseForFolder`).
                    ...(browseForFolder === undefined ? {} : { onBrowseForFolder: browseForFolder })
                }),
                bindInspectorFeature({ model: inspectorData, actions: act, focusedPaneID,
                    profiles: settings.profiles, labelPresets: daemon.state.labelPresets, bucket,
                    running: daemon.runningServices, homeDirectory: daemon.info?.home ?? '', openServicePort, stopService,
                    runningStats: daemon.runningStats, workspaces: daemon.state.workspaces,
                    // #283: Add Repository ▸ Choose…, desktop app only (see `browseForFolder`).
                    ...(browseForFolder === undefined ? {} : { onBrowseForFolder: browseForFolder }) }),
                bindToolbarFeature({ model: chromeModel, presentation: { panes, bucket, connectionError: ui.connectionError, dragRegion: shellWindowID !== null, tabs: tabBar, leadWidth: tabLeadWidth, leadAnimated: tabLeadAnimated, update: topBarUpdate },
                    contributions: contributionItems('workspace.header'), execute: executeChrome }),
                bindStatusbarFeature({ model: statusModel, presentation: { bucket }, contributions: contributionItems('statusbar'),
                    contributionsKey: JSON.stringify(pluginCommands.items('statusbar')), selectPane: (workspaceID, paneID) => executeChrome('kelpi.pane.focus', { workspaceID, paneID }),
                    // docs/running-services.md §7: the footer's services popover.
                    openServicePort, selectWorkspace: selectWorkspaceByWireID, stopServices: requestStop,
                    openServicesRequest: servicesPopoverRequest })
            ]}>
        <div
            data-testid="kelpi-app"
            data-connection={ui.connection}
            data-drop-active={dropActive ? 'true' : 'false'}
            /* `relative`: the connection banner and the toast stack position against the
               window, not against the pane grid (which is its own positioned container). */
            /* §APP-046: a COLUMN, so the title bar spans the window the way the shipped
               app's does (shell-ui.md §1's diagram: the strip is above the sidebar, not
               beside it) — and so the traffic lights drawn over its leading edge land on the
               strip rather than on the sidebar's filter field. */
            className="relative flex h-full w-full flex-col overflow-hidden"
            /* §N17: `windowFill`, not `windowBackground` — this element is the app's GROUND, the
               port's `RootChromeView` backdrop, and `RootChromeView.swift:32-39` paints that
               backdrop only while `background-opacity >= 1` ("an opaque backdrop here would
               defeat" a non-opaque window). Below 1 the token is `transparent`, so the desktop
               reaches the pane fills instead of being multiplied away by stacked 0.85 grounds. */
            style={{ background: chromeTokens.windowFill, color: chromeTokens.textPrimary }}
            onDragEnter={onDragEnter}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            onMouseDownCapture={onRootMouseDownCapture}
            onMouseMoveCapture={onRootMouseMoveCapture}
            onClickCapture={onRootClickCapture}
        >
            {phoneActive ? (
                /*
                 * The phone shell replaces the title bar, the sidebar, the grid, the inspector and
                 * the footer; the overlays below (banner, Settings, Help, menus, gates, toasts)
                 * are shared, because they are the same surfaces on both form factors (B5 already
                 * draws Settings and the palette as sheets under this form factor).
                 */
                <PhoneShell
                    runtime={runtime}
                    state={kelpi}
                    ready={ready}
                    target={target}
                    workspace={workspace}
                    focusedPaneID={focusedPaneID}
                    view={phoneView}
                    bucket={bucket}
                    homeDirectory={daemonHome}
                    configuredDaemons={configuredDaemonList}
                    renderPane={renderPane}
                    grid={{
                        renderPaneOverlay,
                        renameRequest,
                        getPaneDimensions,
                        onPaneContextMenu,
                        onNewWebPane: act.newWebPane,
                        onFocusPane: act.focusPane,
                        onClosePane: act.closePane,
                        onRenamePane: act.renamePane,
                        onSplitPane: act.splitPane,
                        onToggleZoom: act.toggleZoom,
                        onToggleMarkdownEdit: act.toggleMarkdownEdit,
                        onRefreshDiff: act.refreshDiff,
                        onToggleCsvHeaderRow: act.toggleCsvHeaderRow,
                        onToggleDocumentRenderer: act.toggleDocumentRenderer,
                        onToggleScratchpadWrap: act.toggleScratchpadWrap,
                        onCopyDocument,
                        onSetFontSize: act.setFontSize,
                        onRestartAgent: act.restartAgent,
                        onDwellClear: act.dwellClear,
                        dwellEnabled: isAppActive(ui),
                        onMovePane: act.movePaneAdjacent,
                        onCreatePane: act.createPane,
                        onSetRatio: (splitPath, ratio, commit) => {
                            // Same two spellings as the desktop grid below (§LAY-061).
                            if (commit.paneID === null) {
                                act.setSplitRatioAtPath(splitPath, ratio);
                                return;
                            }
                            act.setSplitRatio(commit.paneID, commit.share);
                        }
                    }}
                    actions={{
                        activateWorkspace: act.activateWorkspace,
                        focusPane: act.focusPane,
                        closePane: act.closePane,
                        renamePane: act.renamePane,
                        createPane: act.createPane,
                        openSettings: (tab) => openSettings(tab),
                        runTabCommand: run,
                        confirmTabClose
                    }}
                    palette={palette}
                    createRenderer={createRenderer}
                    // The shell mounts the key bar on its own content box (the desktop row is not
                    // on screen), so the bar takes this window too; undefined on a device, where
                    // it reads the page's own exactly as the desktop mount does.
                    formFactorWindow={props.formFactorWindow}
                    hostStorage={props.phoneHostStorage}
                    remoteRuntimeFactory={props.phoneRuntimeFactory}
                    qrCamera={props.phoneQrCamera}
                    chatTransport={props.phoneChatTransport}
                    chatLab={props.phoneChatLab}
                />
            ) : (
            <>
            {/*
              * The root arrangement's route back: while the toolbar is hidden (Zen Mode, or View ▸
              * Toggle Toolbar) the host draws an 8 px strip in its place. It is outside every slot,
              * so no plugin can replace or hide it; in a shell window it is the drag region the
              * toolbar was, and its handle restores. `plugins/arrangement.ts` has the model.
              */}
            {arrangement.visible.topbar ? null : (
                <RestoreStrip
                    zen={zenModeActive(arrangement)}
                    chord={hint('toggle_zen_mode')}
                    dragRegion={shellWindowID !== null}
                    onRestore={() => {
                        if (zenModeActive(arrangement)) windowArrangement.toggleZenMode();
                        else windowArrangement.toggleBand('topbar');
                    }}
                />
            )}
            <WorkbenchSlot placement="topbar" trafficLightInset={trafficLightInset} />

            {/*
              * §WS-075's create sheet for the case the sidebar cannot cover: a plugin view
              * occupying the Workspaces placement. It is a window modal either way, and this host
              * renders it only while the bundled view is NOT mounted, so ⌘N, File ▸ New
              * Workspace, the palette row and the empty state's button all land somewhere
              * whatever is in the sidebar (issue #201), and never twice.
              */}
            <WorkspacesCreateSheetHost
                placement={workspacesPlacement}
                model={workspacesModel}
                actions={act}
                lifecycle={workspacesLifecycle}
                repos={inspectorData.repos}
                {...(browseForFolder === undefined ? {} : { onBrowseForFolder: browseForFolder })}
                remotes={remoteDaemonRuntimes}
                bucket={bucket}
                reportFailure={notifyFailure}
            />

            {/*
              * §APP-046 / shell-ui.md §1 — the middle row: sidebar | pane grid | inspector,
              * under one full-width title bar. It is a row inside a column rather than the
              * whole window being a row, which is what puts the drawn strip above the sidebar
              * instead of beside it.
              *
              * `relative` because UI-FIDELITY M53 mounts the command palette's overlay on THIS
              * row (see its block at the row's end) — the Swift hangs it off the content
              * `HStack`, not off the window.
              *
              * C9 (docs/MOBILE-PLAN.md §4, §7) hangs the phone's ONE key bar off this row, as its
              * last child and ONLY under the phone form factor: `PhoneKeyBar` sits out of flow at
              * the row's bottom edge, spanning it, and pads the row by its own height plus the
              * software keyboard's inset - so the bar is above the keyboard, nothing is drawn over
              * a terminal, and every pane in the grid shrinks through the ResizeObserver it already
              * has. The bar used to be mounted inside `TerminalPane`, which is why the owner's
              * phone drew it inside one pane of a split (2026-09-08) rather than across the bottom
              * of the window. On a desktop the component renders NOTHING and writes nothing to this
              * row, which is why the row itself is untouched apart from the ref.
              */}
            <div ref={contentRowRef} className="relative flex min-h-0 flex-1">
            {sidebarMounted ? (
                /* §WS-001: the slot animates its WIDTH (that is what the pane grid is pushed
                   by); the panel inside keeps its full width and translates, so a 220px
                   sidebar never relayouts to 3px and back on the way out. The clip lives on
                   the middle div so the resizer's ±3px overhang is not shaved off with it. */
                <div
                    data-testid="sidebar-slot"
                    data-sidebar-side={sidebarsSwapped ? 'right' : 'left'}
                    data-sidebar-phase={sidebarPhase}
                    className="flex h-full shrink-0"
                    style={{ order: sidebarsSwapped ? 2 : 0, width: sidebarSlide.slot.width, transition: sidebarSlide.slot.transition }}
                >
                    {/* §N31: the clip carries the panel's own ground for the full animated width,
                        so the reveal is the sidebar's colour from the first frame rather than
                        whatever lies behind the row — `<body>`'s ground, which is `transparent`
                        (the desktop) under a window created transparent. */}
                    <div
                        data-testid="sidebar-clip"
                        className="h-full min-w-0 flex-1 overflow-hidden"
                        style={{
                            background: sidebarSlide.clip.background,
                            position: sidebarSlide.clip.position
                        }}
                    >
                    <div
                        data-testid="sidebar-panel"
                        className="h-full"
                        style={{
                            width: sidebarSlide.panel.width,
                            opacity: sidebarSlide.panel.opacity,
                            transform: sidebarSlide.panel.transform,
                            transition: sidebarSlide.panel.transition,
                            pointerEvents: sidebarSlide.panel.pointerEvents,
                            position: sidebarSlide.panel.position,
                            top: sidebarSlide.panel.top,
                            bottom: sidebarSlide.panel.bottom,
                            left: sidebarSlide.panel.left,
                            right: sidebarSlide.panel.right
                        }}
                    >
                <WorkbenchSidebar placement={workspacesPlacement} nativeViewID="kelpi.workspaces" onManagePlugins={() => openSettings('plugins')} onClose={act.toggleSidebar} />
                    </div>
                    </div>
                    {/* §WS-002: the invisible 6 px handle straddling the sidebar's edge. It is
                        rendered only at rest — mid-slide there is no edge to grab. */}
                    {sidebarPhase === 'closing' ? null : (
                        <SidebarResizer
                            side={sidebarsSwapped ? 'right' : 'left'}
                            width={displayedSidebarWidth}
                            maxWidth={sidebarLimit}
                            onResizeStart={() => setSidebarResizing(true)}
                            /* Issue #79: the flag comes off when the GESTURE ends, not when a
                               width is committed. `onCommit` is skipped for a press that never
                               moved, and both are skipped entirely when the handle is unmounted
                               mid-drag (⇧⌘S) - either of which used to leave `sidebarResizing`
                               stuck true, and with it §WS-001's slide transition off the slot. */
                            onResizeEnd={() => setSidebarResizing(false)}
                            onResize={setSidebarWidth}
                            onCommit={(width) => {
                                storeSidebarWidth(width);
                            }}
                        />
                    )}
                </div>
            ) : null}

            <div className="flex min-w-0 flex-1 flex-col" style={{ order: 1 }}>
                <div className="relative min-h-0 flex-1">
                    {/*
                      * §APP-067 / §WS-156 — "No workspace selected".
                      *
                      * It REPLACES the grid rather than sitting over it, which is what the
                      * shipped app does (`ContentView.swift:237-249`: the `else` branch of the
                      * `if let workspace`) and what stops two empty-state placeholders — this one
                      * and the grid's own "No panes" — from being on screen at once.
                      *
                      * `ready &&` because a client with no snapshot yet has no workspace either,
                      * and the honest thing to show THERE is the connection splash below.
                      */}
                    <WorkbenchSlot placement="workspace">
                    {context => remoteSelection !== null && activeRemote !== null ? (
                        /* §1.7: a REMOTE daemon's workspace fills the area — same grid, that
                           daemon's mirror, PTY stream and commands (`RemoteWorkspaceView`). */
                        <RemoteWorkspaceView
                            visible={context.visible}
                            daemonName={activeRemote.name}
                            runtime={activeRemote.runtime}
                            workspaceID={remoteSelection.workspaceID}
                        />
                    ) : ready && workspace === null ? (
                        <NoWorkspaceSelected onCreate={() => act.newWorkspace()} />
                    ) : (
                    <PaneGrid
                        visible={context.visible}
                        servicePortsFor={servicePortsFor}
                        onOpenServicePort={openPanePort}
                        // §10: the daemon's config file drives hover-focus; the grid owns the
                        // cancel-on-re-hover timer semantics.
                        focusFollowsMouse={settings.general.focusFollowsMouse}
                        focusFollowsMouseDelayMs={settings.general.focusFollowsMouseDelay}
                        layout={workspace?.layout ?? EMPTY_LAYOUT}
                        panes={gridPanes}
                        focusedPaneID={focusedPaneID}
                        zoomedPaneID={workspace?.zoomedPaneID ?? null}
                        syncActive={workspace?.isSyncInputActive ?? false}
                        syncExcludedPaneIDs={workspace?.syncInputExcluded ?? EMPTY_IDS}
                        // §H4: the DAEMON's home, the same value the footer gets — without it
                        // `PaneHeader` falls back to `homeDirectory = ''` and prints the raw
                        // `/Users/…` path while the footer, describing the same pane, prints
                        // `~/…` (`PaneHeaderView.swift:503` abbreviates unconditionally).
                        homeDirectory={daemon.info?.home}
                        // Which workspace the bands in the chrome store belong to: switching away
                        // from one hands every declaration back (`usePaneChromeScope`).
                        {...(workspace === null ? {} : { workspaceID: workspace.id })}
                        headerCommandsFor={paneID => pluginCommands.menu('pane.header', paneID)}
                        headerExtras={paneID => contributionItems('pane.header', paneID)}
                        headerItemsFor={paneHeaderItems.descriptors}
                        onRunHeaderItem={(paneID, itemID) => { pluginCommands.runItem('pane.header', itemID, paneID); }}
                        /*
                         * Pane chrome phase B: this is the DESKTOP grid, so a selected
                         * `pane.chrome` presenter may draw its header bands. The phone renders its
                         * own grid through `PhoneShell` and never passes this, which is ratified
                         * decision 8's "phone keeps its own header" said in one prop.
                         */
                        paneChromePresenter
                        /*
                         * §APP-071's counts, for a presenter's frame only: the same
                         * `footerGitStats` the status footer draws `doc N +A -B` from, matched
                         * per pane by working directory against the workspace's associations. The
                         * bundled header draws a branch chip and no counts, exactly as before.
                         */
                        changesFor={paneID => {
                            const target = paneByID.get(paneID);
                            if (target === undefined) return null;
                            /*
                             * `workingDirectoryReal` is a wire-derived projection rather than a
                             * stored pane column (`daemon/src/ws/serialize.ts` adds it on the way
                             * out), so the store's type does not carry it while the object does.
                             * `chrome/types.ts` ▸ `ChromePane` declares the same field optional for
                             * the same reason, and `footerGitStats` falls back to the literal path
                             * when it is absent - which is what a hand-built fixture gets.
                             */
                            const canonical = (target as { readonly workingDirectoryReal?: string }).workingDirectoryReal;
                            return footerGitStats(inspectorData.associations, target.workingDirectory, canonical);
                        }}
                        onRequestRename={startPaneRename}
                        /*
                         * A header band is not a keyboard surface. A click on a control inside the
                         * presenter's frame moves the caret into an iframe that answers no chords,
                         * so it comes straight back to the focused pane - which is exactly what a
                         * bundled header's `<button>` does by leaving it alone.
                         */
                        onReleaseChromeCaret={handBackPaneCaret}
                        onPaneChromeFailure={detail => notifyFailureRef.current('Pane header presenter', detail)}
                        /*
                         * And the find bar over the pane the daemon is searching. Desktop only, for
                         * the same reason: the phone renders its own grid through `PhoneShell` and
                         * never passes this, so a phone window keeps the native bar.
                         */
                        paneSearchPresenter
                        search={paneSearchSession}
                        searchActions={paneSearchActions}
                        searchChords={searchChords}
                        onReleaseSearchCaret={handBackPaneCaret}
                        onPaneSearchFailure={detail => notifyFailureRef.current('Pane search presenter', detail)}
                        renderPane={renderPane}
                        renderPaneOverlay={renderPaneOverlay}
                        renameRequest={renameRequest}
                        getPaneDimensions={getPaneDimensions}
                        onPaneContextMenu={onPaneContextMenu}
                        onNewWebPane={act.newWebPane}
                        onFocusPane={act.focusPane}
                        onClosePane={act.closePane}
                        onRenamePane={act.renamePane}
                        onSplitPane={act.splitPane}
                        onToggleZoom={act.toggleZoom}
                        onToggleMarkdownEdit={act.toggleMarkdownEdit}
                        onRefreshDiff={act.refreshDiff}
                        onToggleCsvHeaderRow={act.toggleCsvHeaderRow}
                        onToggleDocumentRenderer={act.toggleDocumentRenderer}
                        onToggleScratchpadWrap={act.toggleScratchpadWrap}
                        onCopyDocument={onCopyDocument}
                        onSetFontSize={act.setFontSize}
                        onRestartAgent={act.restartAgent}
                        onDwellClear={act.dwellClear}
                        /*
                         * §AGNT-056: the 600 ms clear runs only while somebody is looking, and
                         * is re-scheduled when they come back. `appActive` is the shell's
                         * `shell-activation` relay (about THIS window); `documentVisible` is the
                         * browser's own answer to the same question, for a client with no shell.
                         */
                        dwellEnabled={isAppActive(ui)}
                        onMovePane={act.movePaneAdjacent}
                        onMovePaneToNewTab={(paneID) => {
                            act.movePaneToNewTab(paneID);
                        }}
                        // workspace-feature.md §12: a pane dropped on the title bar's tabs, or into
                        // a tab the drag opened on its way (beside the pane under the release).
                        onMovePaneToTab={(paneID, target) => {
                            act.movePaneOntoTab(paneID, target);
                        }}
                        // ...and Escape cancels such a drag: a web page that holds the window's
                        // keyboard (the press on its header gave it) hands it back for the drag.
                        onPaneDragStart={() => {
                            const state = store.getState();
                            const focusedID = selectFocusedPaneID(state);
                            if (focusedID !== null && selectPane(state, focusedID)?.type === 'web') void webCommands.blurView(focusedID);
                        }}
                        onCreatePane={act.createPane}
                        onSetRatio={(splitPath, ratio, commit) => {
                            // A divider whose two children are BOTH splits has no pane whose
                            // enclosing split it is, so `pane-resize` cannot name it (§LAY-061);
                            // it goes by split path instead, which is what the layout model and
                            // Swift's own GUI use. Everything else keeps the pane spelling, so
                            // a GUI drag and `kelpi pane resize` stay one pipeline.
                            if (commit.paneID === null) {
                                act.setSplitRatioAtPath(splitPath, ratio);
                                return;
                            }
                            act.setSplitRatio(commit.paneID, commit.share);
                        }}
                    />
                    )}
                    </WorkbenchSlot>
                    {ready ? null : <ConnectionSplash runtime={runtime} state={kelpi} target={target} />}
                </div>
            </div>

            {/*
              * §WS-137: the trailing inspector, scoped to the ACTIVE workspace. It is a sibling
              * of the pane column (not an overlay) so it takes width from the grid the way the
              * shipped 280 pt panel does, and it renders nothing when no workspace is active.
              *
              * §APP-066: and it SLIDES, on §WS-001's machine mirrored to the trailing edge — the
              * slot's width is what moves the grid, the panel inside keeps its full 280px and
              * translates, so the inspector's contents never reflow mid-flight. `inspectorMounted`
              * rather than `inspectorVisible` is what keeps it in the tree for the length of a
              * close; a conditional mount has nothing to transition from.
              */}
            {inspectorShown ? (
                <div
                    data-testid="inspector-slot"
                    data-sidebar-side={sidebarsSwapped ? 'left' : 'right'}
                    data-inspector-phase={inspectorPhase}
                    className="flex h-full shrink-0"
                    style={{ order: sidebarsSwapped ? 0 : 2, width: inspectorSlide.slot.width, transition: inspectorSlide.slot.transition }}
                >
                    {/* §N31: the same clip fill and the same edge anchor as the sidebar's. The
                        inspector needed BOTH — its panel travels off the trailing edge while
                        flow lays it out at the clip's leading one, so the first half of every
                        slide revealed a strip the panel was not even inside. */}
                    <div
                        data-testid="inspector-clip"
                        className="h-full min-w-0 flex-1 overflow-hidden"
                        style={{
                            background: inspectorSlide.clip.background,
                            position: inspectorSlide.clip.position
                        }}
                    >
                        <div
                            data-testid="inspector-panel"
                            className="h-full"
                            style={{
                                width: inspectorSlide.panel.width,
                                opacity: inspectorSlide.panel.opacity,
                                transform: inspectorSlide.panel.transform,
                                transition: inspectorSlide.panel.transition,
                                pointerEvents: inspectorSlide.panel.pointerEvents,
                                position: inspectorSlide.panel.position,
                                top: inspectorSlide.panel.top,
                                bottom: inspectorSlide.panel.bottom,
                                left: inspectorSlide.panel.left,
                                right: inspectorSlide.panel.right
                            }}
                        >
                <WorkbenchSidebar placement={inspectorPlacement} nativeViewID="kelpi.inspector" onManagePlugins={() => openSettings('plugins')} onClose={act.toggleInspector} />
                        </div>
                    </div>
                </div>
            ) : null}

            {/*
              * UI-FIDELITY M53 — the palette is an overlay on the CONTENT ROW.
              *
              * `ContentView.swift:262-285` hangs it off the `sidebar | grid | inspector` HStack
              * with `.padding(.top, 40)`, so its card starts 40 pt below the row — 32 + 40 = 72
              * from the window's top, which clears the 24 pt pane header underneath it — and the
              * `Color.black.opacity(0.001)` hit target covers the row ALONE: the title bar and
              * the status footer stay live behind it. Mounted as a sibling of `StatusFooter` the
              * port's `absolute inset-0` measured from the window instead, which put the card at
              * 40 px (flush with the pane header, `docs/audit/run-O/104`) and swallowed both
              * strips. One level in is the whole fix; the panel's own `mt-10` is unchanged.
              */}
            {palette}

            {/*
              * C9 - the phone's one key bar, last in the row so it paints over the grid and under
              * the two overlays above it (the palette's scrim is z-40, the settings sheet z-50).
              * It renders null on a desktop - and this row is only mounted on one: under the
              * phone form factor `PhoneShell` mounts the same component on its own content box.
              */}
            <PhoneKeyBar paneID={focusedPaneID} contentRow={contentRowRef} />
            </div>

            {/*
              * §APP-070 / UI-FIDELITY H2 — the status bar spans the WINDOW.
              *
              * `ContentView.swift:14-16, 609-610`: `StatusBarView` is a sibling of the whole
              * `sidebar | grid | inspector` HStack, so the 24 pt bar and its 1 px top divider run
              * edge to edge UNDER both side panels. The port had it nested inside the centre
              * column, which started it at the sidebar's trailing edge and stopped it at the
              * inspector's leading one — the divider stopped with it, the sidebar's own
              * "New Workspace / New Group" bar sat at the window's bottom instead of above the
              * status bar, and the row lost ~500 px of the width §N7's fitting logic then had to
              * fight over (`docs/audit/run-N/01-fresh-boot.png`).
              *
              * Hoisting it here is the whole fix: same component, same props, one level out. §N7
              * still measures the row it is actually given (`useFooterGaugeBudget` observes the
              * row, not the window), so a wider row simply affords more gauges before it starts
              * dropping them from the tail.
              */}
            <WorkbenchSlot placement="panel.bottom" />
            <WorkbenchSlot placement="statusbar" />
            </>
            )}

            {ready && ui.connection !== 'connected' ? (
                <ConnectionBanner status={ui.connection} error={ui.connectionError} runtime={runtime} overContent={!phoneActive && !arrangement.visible.topbar} />
            ) : null}

            <SettingsOverlay
                pluginContent={<PluginsTab runtime={runtime} />}
                open={settingsTab !== null}
                initialTab={settingsTab ?? DEFAULT_SETTINGS_TAB}
                /* Routing, validated against the catalog; the modal's own behaviour stays in the overlay. */
                surface={settingsSurface}
                /*
                 * Whether the user's selected `settings.window` view may draw the rail and the
                 * panel. Desktop only, like the two interaction presenters: the phone sheet's
                 * two-screen push navigation and its software-keyboard inset are not things a frame
                 * can read. A failure is reported as a toast here and latched in Settings ▸ Plugins,
                 * where the Retry row is.
                 */
                presenters={!phoneActive}
                presenterChords={settingsChords}
                /*
                 * The one modal presence this assembly registers while Settings is open (the
                 * `useModalPresence` above covers Settings, Help and the create sheet, and only one
                 * of the three is ever the reason this dialog is up). Anything above it is a peer -
                 * the palette opened over Settings, a prompt, the quit dialog - which owns the caret
                 * and its own Escape, so the presenter stands down rather than fighting it.
                 */
                modalPresence={1}
                onPresenterFailure={(detail) => {
                    notifyFailure('Settings presenter', detail);
                }}
                settings={settings}
                domain={{
                    labelPresets: daemon.state.labelPresets,
                    workspaces: daemon.state.workspaces,
                    repos: daemon.state.repos
                }}
                actions={settingsActions}
                bucket={bucket}
                /* §SET-021: what the daemon's TCP listener actually did, for Settings ▸ Network. */
                transport={daemon.transport}
                /*
                 * §SET-200/§SET-201/§APP-014: the shell's registration failure, for Settings ▸
                 * Keybindings ▸ Global. Null (no error) until a shell has reported, and cleared
                 * the moment one reports success — so clearing the hotkey, or re-recording a
                 * chord that works, takes the message away without anything having to remember
                 * it was there. The rule lives in `globalHotkeyErrorFrom` rather than in this
                 * ternary because it also has to answer the case the OS gives no reason for.
                 */
                globalHotkeyError={globalHotkeyErrorFrom(hotkeyStatus)}
                onClose={closeSettings}
                formFactorWindow={props.formFactorWindow}
                web={{
                    favourites: webUI.favourites,
                    actions: {
                        renameFavourite: (id, title) => void webCommands.favouriteRename(id, title),
                        removeFavourite: (id) => void webCommands.favouriteRemove(id),
                        moveFavourite: (from, to) => void webCommands.favouriteMove(from, to),
                        // #375: "cleared" only once the daemon says so.
                        clearHistory: () => webCommands.historyClear().then(isOkReply, () => false)
                    }
                }}
                /* Settings ▸ Remote: the pair/devices/tailnet flow (daemon ws/remote.ts). */
                remote={{
                    status: () => commands.remoteStatus(),
                    pair: (name, tailnet) => commands.remotePair(name, tailnet),
                    revoke: (target) => commands.remoteRevoke(target),
                    delete: (target) => commands.remoteDelete(target)
                }}
                /*
                 * #283: the native folder panel, in the desktop app only (`browseForFolder` is
                 * undefined in a browser). With it, Scan Directory and Add Repo on an empty path
                 * field ask for a folder; without it, the typed path is the only input, which is
                 * also the only one that can name a directory on a REMOTE daemon's filesystem.
                 */
                {...(browseForFolder === undefined ? {} : { onBrowseForFolder: browseForFolder })}
            />

            {/*
             * §AGNT-116: the ⌘Q confirmation, for the quits where the shell decides to ask HERE
             * rather than with `dialog.showMessageBox` — the only route on which Quit can be
             * painted destructive with Cancel as the default. Inert until the main process opens
             * one, so a browser tab (which no shell will ever call into) draws nothing.
             */}
            <QuitGate />
            {/* #286: the update flow, drawn as a sheet centred in this window. */}
            {updateSheet === null ? null : (
                <UpdateSheet
                    view={updateSheet.view}
                    seq={updateSheet.seq}
                    notesHTML={updateSheet.notesHTML}
                    onAction={(action) => updateSheetController?.act(action)}
                    onShown={(seq) => updateSheetController?.rendered(seq)}
                />
            )}
            <InteractionHost surface={surface} presenters={!phoneActive} chords={presenterChords} />

            <RecentWorkspaceSwitcherHost
                switcher={switcher}
                // One row per ID in the gesture's snapshot, so the highlight stays aligned when a
                // workspace closes mid-gesture; picking that row activates nothing (`commitTarget`).
                rowFor={(id) => {
                    const workspace = selectWorkspace(store.getState(), id);
                    return workspace === null
                        ? { id, name: 'Closed workspace', color: null }
                        : { id, name: workspace.name, color: workspace.color };
                }}
                bucket={bucket}
            />
            {helpOpen ? (
                <HelpOverlay
                    keymap={keymap}
                    version={daemon.info?.version ?? 'unknown'}
                    onClose={() => {
                        setHelpOpen(false);
                        handBackPaneCaret(selectFocusedPaneID(store.getState()));
                    }}
                    onOpenKeybindings={() => {
                        setHelpOpen(false);
                        openSettings('keybindings');
                    }}
                    onOpenPlugins={() => {
                        setHelpOpen(false);
                        openSettings('plugins');
                    }}
                />
            ) : null}

            {/*
              * UI-FIDELITY H20 — there is no drop overlay, deliberately.
              *
              * `ContentView.swift:598-607` takes the drop with `isTargeted: nil`: the binding
              * that would tell SwiftUI to paint something is explicitly absent, and
              * `SurfaceView.swift:660-666` returns an operation and paints nothing either. The
              * OS drag image is the whole feedback the shipped app gives, and the refusal is
              * communicated the way the OS communicates one — through `dropEffect` (`onDragOver`
              * above), which is `none` for a drag this window will not take.
              *
              * What was here was an invented full-window `#6F9BD8` wash with a 2 px dashed accent
              * border and a "Drop a .md file to open it" chip, fired on any drag carrying
              * `Files` / `text/uri-list` / `text/plain` — so it fired on plain TEXT drags, and on
              * file drags headed for a terminal pane, where its caption was simply wrong (a file
              * dropped on a terminal types its escaped path, §TERM-040). No ledger item claimed
              * it. `dropActive` survives as the classification itself, published on the root as
              * `data-drop-active` for §TERM-041's accept/refuse assertions — it paints nothing.
              */}

            {paneMenu === null || paneMenuItems.length === 0 ? null : (
                <ContextMenu
                    x={paneMenu.x}
                    y={paneMenu.y}
                    items={paneMenuItems}
                    label="Pane"
                    onClose={() => setPaneMenu(null)}
                />
            )}

            {tabCloseGate === null ? null : (
                <TabCloseGate
                    subject={tabCloseGate.subject}
                    tabCount={tabCloseGate.tabCount}
                    agents={tabCloseGate.agents}
                    onCancel={() => setTabCloseGate(null)}
                    onConfirm={() => {
                        tabCloseGate.close();
                        setTabCloseGate(null);
                    }}
                    onSuppress={() => {
                        tabCloseGate.suppress();
                    }}
                />
            )}

            {/* docs/running-services.md §6: the row menu's Stop All, the popover's, the palette's. */}
            {stopPrompt === null ? null : (
                <StopServicesDialog
                    prompt={stopPrompt}
                    bucket={bucket}
                    onStop={(services, force) => stopServices(services, {
                        force,
                        ...(stopPrompt.member === undefined ? {} : { member: stopPrompt.member.id })
                    })}
                    onClose={() => setStopPrompt(null)}
                />
            )}

            {closeGate === null ? null : (
                <AgentDeleteGate
                    name={closeGate.name}
                    agents={closeGate.agents}
                    askAgents={closeGate.askAgents}
                    workspaceID={closeGate.workspaceID}
                    worktrees={closeGate.worktrees}
                    worktreeSource={worktreeCleanupSource}
                    onCancel={() => setCloseGate(null)}
                    onConfirm={(suppress, cleanup) => {
                        if (suppress) settingsActions.setGeneralSetting('confirm-workspace-delete', 'false');
                        // §WS-156: the gate was raised BY ⌘W, so the confirmation inherits ⌘W's
                        // permission to reach zero workspaces. A gate raised anywhere else does
                        // not, and goes through the ordinary sidebar delete.
                        act.deleteWorkspace(closeGate.workspaceID, {
                            allowLast: closeGate.allowLast === true,
                            ...(cleanup === undefined ? {} : { cleanup })
                        });
                        setCloseGate(null);
                    }}
                    onSuppressOnly={() => {
                        settingsActions.setGeneralSetting('confirm-workspace-delete', 'false');
                    }}
                />
            )}

            {linkMenu === null ? null : (
                <ContextMenu
                    x={linkMenu.x}
                    y={linkMenu.y}
                    label="Open link"
                    passiveKeys
                    items={[
                        { id: 'link:caption', label: linkCaption(linkMenu.url), kind: 'caption' },
                        // #328: not for a remote pane, whose web pane would draw on its machine.
                        ...(linkMenu.remote === true
                            ? []
                            : [
                                  {
                                      id: 'link:kelpi',
                                      label: 'Open in Kelpi',
                                      onSelect: () => act.openLinkInWebPane(linkMenu.paneID, linkMenu.url)
                                  }
                              ]),
                        { id: 'link:browser', label: 'Open in Browser', onSelect: () => act.openLinkInBrowser(linkMenu.url) },
                        { id: 'link:sep', label: '', kind: 'separator' },
                        { id: 'link:copy', label: 'Copy Link', onSelect: () => act.copyLink(linkMenu.url) }
                    ]}
                    onClose={() => setLinkMenu(null)}
                />
            )}

            <ToastStack
                // The phone (the integration of its UI rebuild): an agent's toast is the Inbox's,
                // the badge's and Web Push's to show, so the page draws none; the rest sit above
                // the phone's bottom chrome. A desktop window is unchanged.
                toasts={phoneActive ? phoneToasts : ui.toasts}
                phone={phoneActive}
                oldHosts={oldHostsNotice}
                onDismiss={clickToast}
                onRestartOldHosts={restartOldTerminals}
                onLaterOldHosts={laterOldTerminals}
                leftovers={leftoverCard?.content ?? null}
                onLaterLeftovers={laterLeftoverCard}
                onReviewLeftovers={reviewLeftoverCard}
                onStopLeftovers={stopLeftoverCard}
            />
        </div>
        </WorkbenchProvider>
        </TerminalShortcutContext.Provider>
    );
}

interface AgentDeleteGateProps {
    readonly name: string;
    readonly agents: WorkspaceAgentSummary;
    /** The agents warning and its "Don't ask again"; off when only worktrees raised the gate. */
    readonly askAgents: boolean;
    readonly workspaceID: string;
    /** graft-git.md §8.7: the plan ⌘W already fetched; null = no worktree list. */
    readonly worktrees: readonly WorktreeCleanupCandidate[] | null;
    readonly worktreeSource: WorktreeCleanupSource;
    readonly onCancel: () => void;
    /** `cleanup` as the sidebar dialog's (`chrome/types.ts` `onDeleteWorkspace`). */
    readonly onConfirm: (suppress: boolean, cleanup?: WorktreeCleanupChoice | null) => void;
    /** Suppression is honoured on Cancel too (macOS HIG, `WorkspaceDeleteGate.swift:78`). */
    readonly onSuppressOnly: () => void;
}

/**
 * The active-agents delete gate (WS-108 / WS-109) — the port of `WorkspaceDeleteGate`'s NSAlert.
 *
 * Four behaviours are the alert's, not this component's invention: **Cancel is the default**
 * (Return activates it, so an accidental confirm cannot kill a live session), **Delete is
 * destructive** (red), the message names the count ("This workspace has N active agent(s)…"),
 * and **"Don't ask again" is honoured whichever button was clicked** — which is why the
 * suppression is applied on the Cancel path too.
 *
 * **UI-FIDELITY H18** — and it is a real modal now. `WorkspaceDeleteGate.swift:59-81` is
 * `alert.runModal()`: app-modal, click-through blocked, Escape = Cancel. The port drew a bare
 * `fixed left-1/2 top-1/3` panel with no scrim, no `aria-modal`, no key handling and two bare
 * coloured words for buttons — so the most destructive confirmation in the app was
 * click-through onto the live sidebar and panes, and Escape did nothing. This is
 * `QuitConfirmDialog`'s contract (`chrome/QuitConfirmDialog.tsx:228-257`), which was already
 * getting it right two components away: a 0.4 backdrop, capture-phase Escape → Cancel and
 * Return → the default (Cancel, so a stray Return cannot kill a live session), the default
 * button drawn as one, and `useModalPresence` so a live web pane's view is parked (H1).
 */
function AgentDeleteGate(props: AgentDeleteGateProps): ReactElement {
    const [suppress, setSuppress] = useState(false);
    /*
     * graft-git.md §8.7: ⌘W raises this gate for worktrees as well as for agents, with the plan
     * it already fetched; without one (an agents-only gate) the source answers per the setting.
     */
    const cleanup = useWorktreeCleanup(
        props.worktreeSource,
        { workspaceIDs: [props.workspaceID] },
        props.worktrees ?? undefined
    );
    useModalPresence();
    /*
     * H11's fill tone, the same recipe the sidebar's `ConfirmDialog` draws: the global reset
     * strips the user-agent hover response, so without this neither button answered the pointer.
     * Delete takes the `selectionFill` wash with the border lifted to the selection stroke (its
     * red is untouched — the colour is what marks it destructive); Cancel already wears the
     * default button's accent ring and wash, so its wash deepens instead of being repainted in
     * the selection grey, which would read as losing the default state.
     */
    const [hoveredAction, bindHover] = useHoverKey();

    const { onCancel, onSuppressOnly } = props;
    const cancel = useCallback((): void => {
        if (suppress && props.askAgents) onSuppressOnly();
        onCancel();
    }, [onCancel, onSuppressOnly, suppress, props.askAgents]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            // Escape AND Return both take the safe answer: Cancel is the alert's default button,
            // so the key one row from ⌘W cannot confirm a destructive delete by itself.
            if (event.key !== 'Escape' && event.key !== 'Enter') return;
            event.preventDefault();
            event.stopPropagation();
            cancel();
        };
        // Capture, so a pane's own key handling cannot swallow the way out of a modal.
        globalThis.window.addEventListener('keydown', onKeyDown, true);
        return () => {
            globalThis.window.removeEventListener('keydown', onKeyDown, true);
        };
    }, [cancel]);

    return (
        <div
            data-testid="agent-delete-backdrop"
            className="fixed inset-0 z-50"
            style={{ background: 'rgba(0,0,0,0.4)' }}
            /* A destructive alert is not dismissed by a stray click on the dimming — `runModal`
               beeps at one — so the backdrop blocks the window behind and nothing else. */
            onMouseDown={(event) => {
                event.stopPropagation();
            }}
        >
            <div
                data-testid="agent-delete-gate"
                data-active-agents={String(props.askAgents ? props.agents.total : 0)}
                role="dialog"
                aria-modal="true"
                aria-label={props.askAgents ? 'Delete workspace with agents' : 'Delete workspace'}
                className={`fixed left-1/2 top-1/3 z-50 ${hasWorktreeList(cleanup) ? 'w-[400px]' : 'w-[340px]'} -translate-x-1/2 rounded-lg p-4 text-[12px]`}
                style={{
                    background: chromeTokens.surfaceBackground,
                    border: `1px solid ${chromeTokens.divider}`,
                    color: chromeTokens.textPrimary,
                    boxShadow: '0 16px 48px rgba(0,0,0,0.45)'
                }}
            >
                <div className="mb-1 font-semibold">{`Delete “${props.name}”?`}</div>
                {props.askAgents ? (
                    <div className="mb-3 text-[11px]" style={{ color: chromeTokens.textSecondary }}>
                        {workspaceAgentDeleteWarning(props.agents)}
                    </div>
                ) : (
                    <div className="mb-3" />
                )}
                <WorktreeCleanupList state={cleanup} />
                {props.askAgents ? (
                    <label
                        className="mb-3 flex items-center gap-2 text-[11px]"
                        style={{ color: chromeTokens.textSecondary }}
                    >
                        <input
                            type="checkbox"
                            data-testid="agent-delete-suppress"
                            checked={suppress}
                            onChange={(event) => setSuppress(event.target.checked)}
                        />
                        Don&apos;t ask again
                    </label>
                ) : null}
                <div className="flex items-center justify-end gap-2">
                    <WorktreeCleanupRemember state={cleanup} className="mr-auto" />
                    <button
                        type="button"
                        data-testid="agent-delete-cancel"
                        data-default="true"
                        autoFocus
                        className="rounded px-2 py-1"
                        {...bindHover('cancel')}
                        style={{
                            color: chromeTokens.textPrimary,
                            border: `1px solid ${chromeTokens.accent}`,
                            background:
                                hoveredAction === 'cancel' ? 'rgba(111,155,216,0.28)' : 'rgba(111,155,216,0.16)'
                        }}
                        onClick={cancel}
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        data-testid="agent-delete-confirm"
                        data-destructive="true"
                        className="rounded px-2 py-1"
                        {...bindHover('delete')}
                        style={{
                            color: '#E0655C',
                            border: `1px solid ${
                                hoveredAction === 'delete' ? chromeTokens.selectionStroke : 'transparent'
                            }`,
                            background: hoverFill(hoveredAction === 'delete')
                        }}
                        onClick={() => props.onConfirm(props.askAgents && suppress, cleanup.confirm())}
                    >
                        Delete
                    </button>
                </div>
            </div>
        </div>
    );
}

/**
 * §APP-067 / §WS-156 — the detail area with no active workspace.
 *
 * `ContentView.swift:237-249`, one for one: a 48pt terminal glyph at the faintest tint, "No
 * workspace selected" in secondary text, and a "Create Workspace" button that raises the new
 * workspace sheet (`showNewWorkspaceSheet()`, which here is §APP-018's `act.newWorkspace`).
 *
 * It is a real state, not a decoration. ⌘W on the last pane of the last workspace deletes that
 * workspace (§TERM-077 / §WS-109's rule, which the shipped app also lets reach zero) and this is
 * what the window lands on — a window with no workspaces and no way back would otherwise be a
 * dead end, which is exactly why the Swift put a button in it.
 *
 * L30 — three metrics that had drifted from those ten Swift lines, all pulling the same way:
 * this placeholder was louder than the shipped one.
 *
 *  - **Spacing 8, not 12.** `VStack(spacing: 8)` (`ContentView.swift:238`). The one at 12 is the
 *    GRID's "No panes" placeholder (`PaneGridView.swift:493`); the two are deliberately different
 *    sizes and the port had run them together.
 *  - **The glyph is `.quaternary`** (`:241`) — AppKit's quaternaryLabelColor, the label colour at
 *    10%, transcribed here the way the empty grid already transcribes it. `textTertiary` is a
 *    whole tier brighter, which made a ghost read as a solid icon.
 *  - **No `autoFocus`.** `ContentView.swift:244` is a plain `Button` with no `.keyboardShortcut`;
 *    it is the grid's "New Pane" that binds Return (`PaneGridView.swift:504`). Autofocusing here
 *    also meant the first Return after ⌘W-ing the last workspace away raised a sheet.
 */
function NoWorkspaceSelected({ onCreate }: { readonly onCreate: () => void }): ReactElement {
    return (
        <div
            data-testid="no-workspace-empty"
            className="absolute inset-0 flex flex-col items-center justify-center gap-2"
            style={{ background: chromeTokens.windowBackground, color: chromeTokens.textTertiary }}
        >
            <span
                data-testid="no-workspace-glyph"
                style={{ color: `color-mix(in srgb, ${chromeTokens.textPrimary} 10%, transparent)` }}
            >
                <ChromeIcon name="terminal" size={48} />
            </span>
            <span className="text-sm" style={{ color: chromeTokens.textSecondary }}>
                No workspace selected
            </span>
            <button
                type="button"
                data-testid="no-workspace-create"
                className="rounded px-3 py-1 text-sm"
                style={{
                    background: chromeTokens.surfaceBackground,
                    color: chromeTokens.textPrimary,
                    border: `1px solid ${chromeTokens.divider}`
                }}
                onClick={onCreate}
            >
                Create Workspace
            </button>
        </div>
    );
}

// ── helpers ─────────────────────────────────────────────────────────────────────────

const EMPTY_PANES: readonly Pane[] = [];
const EMPTY_IDS: readonly string[] = [];
const EMPTY_LAYOUT = { kind: 'empty' } as const;
/** A web pane whose sidecar has not arrived yet renders its (empty) chrome, not nothing. */
const EMPTY_WEB_TABS: readonly WebPaneTab[] = [];

/** Toast titles for the web verbs: the wire name without its `web-` prefix, sentence-cased. */
function webCommandLabel(payload: JsonObject): string {
    const command = typeof payload['command'] === 'string' ? payload['command'] : 'web';
    const words = command.replace(/^web-/, '').replace(/-/g, ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
}

function sameOrder(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((value, index) => value === b[index]);
}

/*
 * N19 — `focusTerminalElement` was exactly that: it looked for `[data-terminal-host]` and gave
 * up on anything else, so every overlay-close handoff below (Settings, Help, the pane search
 * bar, the palette's §10.4 handoff, a status-popover jump, a socket-driven focus) was a silent
 * no-op when the focused pane was a scratchpad or a markdown editor — the window came back with
 * the caret nowhere. `focusPaneSurface` (app/pane-focus.ts) resolves the pane's marked surface
 * instead, which is the terminal host for a shell pane and the textarea for an editor.
 */

/** Grouped extension menu sections retain their declared ordering and disabled state. */
function pluginMenuItems(commands: readonly { id: string; title: string; group?: string; enabled: boolean; run(): unknown }[]): MenuItemSpec[] {
    const items: MenuItemSpec[] = [];
    let previous: string | undefined;
    for (const command of commands) {
        if (items.length && command.group !== previous) items.push({ id: `separator:${command.id}`, label: '', kind: 'separator' });
        items.push({ id: command.id, label: command.title, disabled: !command.enabled, onSelect: () => { command.run(); } });
        previous = command.group;
    }
    return items;
}
