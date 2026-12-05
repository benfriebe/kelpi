/**
 * Client state: the daemon mirror + this client's UI state, plus the reads over them.
 *
 *   `store.ts`         — the zustand store (daemon slice, ui slice) and wire hydration
 *   `selectors.ts`     — reads, reusing the daemon's own derived helpers
 *   `notifications.ts` — Web Notifications + toast fallback with `kelpi-<paneID>` identity
 *   `bridge.ts`        — subscribes the store to a `KelpiConnection`, and `createKelpiRuntime`,
 *                        the assembled connection + commands + PTY + store object
 *   `activation.ts`    — §AGNT-056's "is anybody looking?", from the shell's relayed
 *                        `shell-activation` plus the document's own visibility, and #472's
 *                        window-focus report built from the same facts
 *   `window-focus.ts`  - #472: a plain browser tab's own window focus
 *   `clipboard.ts`     — §TERM-046's client end: a daemon `clipboard-write` (an OSC 52 the
 *                        `clipboard-write` setting allowed) onto THIS machine's clipboard
 *   `agent-launch.ts`  - wire-protocol.md §6.3's `agent-launch`: a prompt the daemon could not
 *                        deliver to a new workspace's agent, offered back as a copy toast
 */

export {
    SHELL_ACTIVATION_MESSAGE,
    activationAppliesHere,
    isAppActive,
    parseShellActivation,
    reportedWindowFocus,
    type ShellActivationReport
} from './activation';

export { FRAME_FOCUS_POLL_MS, watchDocumentFocus } from './window-focus';

export {
    AGENT_CREATE_FAILED_TOAST_ID,
    AGENT_LAUNCH_AUTO_COPY_MS,
    AGENT_START_UNSUPPORTED_TOAST_ID,
    PROMPT_EXCERPT_CHARS,
    activateToast,
    agentLaunchProblem,
    agentLaunchToastID,
    createAgentLaunchHandler,
    noteAgentCreateSent,
    offerPromptOfFailedCreate,
    parseAgentLaunch,
    promptExcerpt,
    reportAgentStartUnsupported,
    type AgentLaunchHandlerOptions,
    type AgentLaunchReport
} from './agent-launch';

export {
    CLIPBOARD_WRITE_MESSAGE,
    createClipboardWriteHandler,
    offerLink,
    offerSelection,
    onClipboardOffer,
    parseClipboardWrite,
    resetClipboardOffersForTests,
    type ClipboardOffer,
    type ClipboardWriteHandlerOptions,
    type ClipboardWriteOutcome,
    type ClipboardWriteRequest
} from './clipboard';

export {
    DOMAIN_EVENT_KINDS,
    MAX_TOASTS,
    createKelpiStore,
    emptyDaemonState,
    hydrateDomainEvents,
    hydrateSettings,
    hydrateSnapshotState,
    kelpiStateCreator,
    paneTranscript,
    recentlyClosedCount,
    useKelpiStore,
    type DaemonInfo,
    type DaemonSlice,
    type FocusEcho,
    type KelpiActions,
    type KelpiState,
    type KelpiStoreApi,
    type SettingsSlice,
    type Toast,
    type UiSlice
} from './store';

export {
    selectActiveLayout,
    selectActivePaneOrder,
    selectActivePanes,
    selectActiveWorkspace,
    selectActiveWorkspaceID,
    selectAgentSummary,
    selectConnectionStatus,
    selectDaemonState,
    selectFilteredSidebarEntries,
    selectFocusedPaneID,
    selectGroupForWorkspace,
    selectIsReady,
    selectPane,
    selectSidebarEntries,
    selectSidebarWorkspaceIDs,
    selectSyncedPaneIDs,
    selectToasts,
    selectVisibleWorkspaceIDs,
    selectVisibleWorkspaces,
    selectWorkspace,
    selectWorkspaceAgentCount,
    selectZoomedPaneID,
    type AgentSummary,
    type SidebarEntry
} from './selectors';

export {
    browserNotificationApi,
    createNotificationManager,
    dedupeKeyForPane,
    type NotificationApi,
    type NotificationInit,
    type NotificationLike,
    type NotificationManager,
    type NotificationManagerOptions,
    type NotificationPermissionState,
    type NotificationTarget
} from './notifications';

export {
    connectStore,
    createKelpiRuntime,
    isTokenRejection,
    isVersionMismatch,
    type KelpiRuntime,
    type KelpiRuntimeOptions,
    type StoreBridgeOptions
} from './bridge';
