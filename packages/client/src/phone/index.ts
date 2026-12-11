/**
 * The phone shell (docs/phone-ui.md; the rebuild's DESIGN.md). Everything here is gated on
 * `chrome/form-factor.ts`; a desktop never mounts any of it.
 *
 *   `nav.ts`                   the stack: two roots, a pushed session and Settings, sheets over any
 *   `nav-history.ts`           one browser history entry per level, so Back goes back one step
 *   `view.ts`                  the stack, the remote selection and the shown pane, owned by assembly
 *   `place.ts`                 where the phone was when it was last put down
 *   `hosts.ts`                 the phone's own host list, remembered on the phone
 *   `model.ts`                 one shape for every host the shell can show
 *   `PhoneShell.tsx`           the assembly's phone branch
 *   `fleet.ts`                 every host's connection and workspaces, read as one value
 *   `attention.ts`             what waits for the person, across every host
 *   `kit/`                     Sheet, Card, Row, SectionLabel, StatusGlyph, Avatar, Chip, IconButton
 *   `PhoneBottomBar.tsx`       the roots' bar: Inbox | Workspaces, Search, New
 *   `inbox/PhoneInbox.tsx`     the Inbox root
 *   `workspaces/PhoneWorkspaces.tsx`  the Workspaces root
 *   `settings/PhoneSettings.tsx`      the Settings screen
 *   `session/`                 the session's header (and its swipe between panes), dock, toolbar,
 *                              the toolbar's Panes popover and its view slot
 *   `switcher/PhoneSwitcherSheet.tsx` recent places, workspaces and hosts, from the session's pill
 *   `search/`                  Search: the field at the bottom, recent places, the phone's actions
 *   `create/`                  New: an agent with a prompt (#454), a terminal, a workspace
 *   `new-pane.ts`              the kinds of pane a phone can open, and how
 *   `keyboard.ts`              whether the software keyboard is up, for the toolbar to step aside
 *   `PhoneRemoteWorkspace.tsx` a remote host's workspace, one pane or the grid
 *   `PhoneWebCard.tsx`         a web pane on a phone (MOBILE-PLAN.md §9)
 *   `PhoneQrScanSheet.tsx`     Add host's camera, reading the pairing code the Mac draws
 *   `qr-camera.ts`             the camera and the QR reader behind it
 *   `ui.tsx`                   the older sheet, the thumb button, the safe-area insets
 *   `testing.ts`               a fake phone window for jsdom
 */

export {
    phoneVisiblePaneIDs,
    resolveShownPane,
    usePhoneView,
    type PhoneRemoteSelection,
    type PhoneView,
    type PhoneViewMode,
    type PhoneVisibleInput,
    type UsePhoneViewOptions
} from './view';

export {
    DEFAULT_PHONE_ROOT,
    PHONE_ROOTS,
    isPhoneRoot,
    navAtRoot,
    navBack,
    navFromPush,
    navInLayout,
    navInSession,
    navScreen,
    navSheet,
    navTruncated,
    navWithLayout,
    navWithSession,
    navWithSettings,
    navWithSheet,
    navWithoutLayout,
    navWithoutSheet,
    rootNav,
    type PhoneNav,
    type PhoneNavEntry,
    type PhoneNavScreen,
    type PhoneRoot
} from './nav';

export {
    PHONE_NAV_HISTORY_STATE,
    defaultPhoneHistory,
    navHistoryDepth,
    navHistoryState,
    usePhoneNavHistory,
    type PhoneHistoryLike,
    type UsePhoneNavHistoryOptions
} from './nav-history';

export {
    PHONE_PLACE_KEY,
    PHONE_ROOT_KEY,
    isPhonePlace,
    readStoredPlace,
    readStoredRoot,
    writeStoredPlace,
    writeStoredRoot,
    type PhonePlace
} from './place';

export {
    PHONE_HOSTS_KEY,
    originHostName,
    parsePairingURL,
    readStoredHosts,
    suggestedHostName,
    usePhoneHosts,
    writeStoredHosts,
    type PairingURLParse,
    type PhoneHostEntry,
    type PhoneHosts
} from './hosts';

export { ORIGIN_HOST_KEY, type PhoneHostKind, type PhoneHostModel, type PhoneWorkspaceSelection } from './model';

export {
    PhoneShell,
    type PhoneChatLab,
    type PhoneChatTransportFactory,
    type PhoneGridProps,
    type PhoneOpenPaneOptions,
    type PhoneShellActions,
    type PhoneShellProps
} from './PhoneShell';

export { ageWords, noteWaiting, phoneAttention, resetWaitingClock, waitedFor, waitingSince, type PhoneAttention, type PhoneAttentionItem } from './attention';
export { usePhoneFleet, type PhoneHostReading } from './fleet';
export { PHONE_NEW_PANE_OPTIONS, openPhonePane, type PhoneNewPaneKind } from './new-pane';
export { PhoneRemoteWorkspace, remoteShownPane, type PhoneRemoteWorkspaceProps } from './PhoneRemoteWorkspace';
export { PhoneWebCard, phoneWebCardTab, type PhoneWebCardProps, type PhoneWebCardTab } from './PhoneWebCard';
export { PhoneHostSheet, type PhoneHostSheetProps } from './PhoneHostSheet';
export { NOT_A_PAIRING_CODE, PhoneQrScanSheet, type PhoneQrScanSheetProps } from './PhoneQrScanSheet';
export {
    QR_CAMERA_MESSAGES,
    QrCameraError,
    defaultQrCamera,
    qrCameraError,
    type QrCamera,
    type QrCameraErrorKind
} from './qr-camera';
export { PhoneMenuSheet, type PhoneMenuItem, type PhoneMenuSheetProps } from './PhoneMenuSheet';
export { PhonePromptSheet, type PhonePromptSheetProps } from './PhonePromptSheet';
export { PHONE_ROW_MIN_PX, PHONE_SAFE_AREA, PhoneButton, PhoneRow, PhoneSheet, PhoneSheetHeader, statusDotColor } from './ui';
export * as PhoneKit from './kit';
export { PhoneInbox, type PhoneInboxProps } from './inbox/PhoneInbox';
export { PhoneWorkspaces, type PhoneWorkspacesProps } from './workspaces/PhoneWorkspaces';
export { PhoneSettings, type PhoneSettingsProps } from './settings/PhoneSettings';
export { PhoneDock, type PhoneDockProps } from './session/PhoneDock';
export { PhoneSessionAltView, type PhoneSessionAltViewProps } from './session/PhoneSessionAltView';
export {
    AGENT_VIEW_KEY,
    chatAgentOf,
    sessionOffersText,
    sessionPlaces,
    sessionViewModes,
    type PhoneSessionPlace,
    type PhoneSessionViewMode
} from './session/session-view';
export { PhoneChatView, type PhoneChatViewProps } from './chat/PhoneChatView';
export { chatTransportFor, createWsChatTransport } from './chat/ws-transport';
export type { ChatTransport } from './chat/transport';
export { PhoneSwitcherSheet, type PhoneSwitcherSheetProps } from './switcher/PhoneSwitcherSheet';
export { PhoneBottomBar, type PhoneBottomBarProps } from './PhoneBottomBar';

export { FAKE_PHONE_VIEWPORT, createFakePhoneWindow, type FakePhoneWindow, type FakePhoneWindowInit } from './testing';
