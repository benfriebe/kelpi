/**
 * The phone shell: the rebuild's navigation (DESIGN.md §2, §3), assembled.
 *
 * **Every phone rule in this program is an owner-directed divergence from the shipped Swift app**
 * (there is no Swift phone UI; `chrome/form-factor.ts` says so once for all of it).
 *
 * Assembly (`App.tsx`) renders this INSTEAD of the desktop's title bar, sidebar, grid, inspector
 * and footer when the form factor is `phone`, and it renders it inside the same root with the
 * same store, the same `act` verbs, the same `renderPane` and the same overlays. Nothing here
 * reaches into App's internals: everything arrives as props, collected into one object at the
 * one place App builds it. The desktop branch is untouched.
 *
 * ## Two roots, a pushed session, sheets over anything (`nav.ts`)
 *
 *   Inbox       what needs the person on every host, and what is working (`inbox/PhoneInbox.tsx`)
 *   Workspaces  every host's workspaces, stacked (`workspaces/PhoneWorkspaces.tsx`)
 *   Session     pushed over a root: ONE pane, the daemon's focused one (`view.ts` says why), with
 *               a header, a dock and a toolbar (`session/`); "Show layout" draws the workspace's
 *               grid in its place until Done
 *   Settings    pushed from Workspaces or a pane's ⋯ (`settings/PhoneSettings.tsx`)
 *   sheets      the switcher (`switcher/PhoneSwitcherSheet.tsx`), the toolbar's Panes popover
 *               (`session/PhonePanesPopover.tsx`, a level of the stack like a sheet), the pane's
 *               actions, Search (`search/`), New (`create/`), Add host, a tab's actions, Services,
 *               Rename, and Settings' own two (a host, About), which Settings draws
 *
 * The roots carry the bottom bar (`PhoneBottomBar.tsx`). Every pushed screen and every sheet is
 * one browser history entry (`nav-history.ts`), so Android's back and the iOS edge swipe go back
 * one step. The stack lives in `view.ts`, owned by assembly, because the visible-pane report has to
 * know whether a session is on screen.
 *
 * This file is the ASSEMBLY: it owns the hosts, the attention model, the verbs and the one mounted
 * pane body, and hands each screen what it draws. The screens' insides are their own files, which
 * is where the next tasks work (B1 the roots, B2 the dock and the view slot, B4 Search and New, B5
 * Settings); docs/phone-ui.md lists the seams.
 *
 * Hosts: the origin (this page's daemon), the origin's configured `remote-daemon` peers (already
 * dialled by assembly, §1.7), and the phone's own list (`phone/hosts.ts`), each with its own
 * runtime. A remote host's workspace renders through `PhoneRemoteWorkspace`.
 *
 * ## Every pane type passes through (B7)
 *
 * The origin's panes are drawn by assembly's own `renderPane`, in BOTH views, so a markdown
 * preview, a diff, a scratchpad and a markdown pane hosting `$EDITOR` are the very components the
 * Mac draws, unchanged - the shell filters nothing by type on the way in. Exactly one type is
 * answered here instead: a `web` pane becomes `PhoneWebCard` (MOBILE-PLAN.md §9, "web panes stay
 * a card on the phone"), because the page is a native view the Electron shell composites over the
 * document and there is no such shell behind a phone browser; that file carries the full reason.
 * The wrapper is what the grid gets too, so the two views agree.
 *
 * The key bar (C9) is a TERMINAL's bar and belongs to the session's content box:
 * `terminal/pane-registry.ts` is the pane-type test (a handle exists only for a live terminal
 * renderer), so a web card or a content pane on screen leaves the bar off and gives its 45 px back
 * to the pane.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useStore } from 'zustand';

import type { ToolItem } from '@kelpi/core/transcript';
import { groupIDForWorkspace, layoutPaneOrder, sidebarWorkspaceOrder, type WorkspaceState } from '@kelpi/daemon/store';
import type { RunningServiceEntry, RunningStopResult } from '@kelpi/protocol';

import type { DaemonTarget, StorageLike } from '../app/config';
import { ConnectionSplash } from '../app/ConnectionScreen';
import { useRemoteDaemons, type RemoteDaemonRuntime, type RemoteRuntimeFactory } from '../app/remote-daemons';
import { defaultFormFactorWindow, type FormFactorWindow } from '../chrome/form-factor';
import { ChromeIcon } from '../chrome/icons';
import { idleDays, liveNumbers, runningByWorkspace, runningFor, scanClock } from '../chrome/running';
import type { ChromeBucket } from '../chrome/theme';
import { tokens } from '../chrome/tokens';
import { AGENT_DISPLAY_NAMES } from '../chrome/types';
import { onScreenPanes, workspaceTabViews, type WorkspaceTabView } from '../chrome/workspace-tabs';
import { isOkReply, replyError, type CommandReply } from '../connection/commands';
import { createWorkspaceTabActions, tabCloseOwner, type TabCloseOwner } from '../features/workspace-tabs-actions';
import { PaneGrid, type PaneGridProps, type RenderPane } from '../grid';
import { pushDevice as defaultPushDevice, readPushOpenHash, readPushOpenMessage, takePushOpenRecord, type PushDevice, type PushOpenTarget } from '../pwa/push';
import type { SettingsTabID } from '../settings';
import { selectGroupForWorkspace, type KelpiRuntime, type KelpiState } from '../state';
import {
    ClipboardPill,
    DEFAULT_FONT_SIZE,
    PhoneKeyBar,
    keyBarSetFor,
    mirrorClipPhrase,
    mirroredPaneClip,
    paneHandle,
    subscribeTerminalPanes,
    terminalPanesVersion,
    usePhoneKeyBarMode,
    type PhoneKeyBarShow,
    type TerminalRendererFactory
} from '../terminal';
import { PhoneShareSheet } from './attach/PhoneShareSheet';
import { usePhoneShare } from './attach/use-share';
import { noteWaiting, usePhoneAttention, waitingSince, type PhoneAttentionItem } from './attention';
import { usePhoneAppBadge } from './badge';
import { lastReply } from './chat/feed';
import { PhoneChatThreadScreen } from './chat/PhoneChatThreadScreen';
import { CHAT_TEXT_PX } from './chat/style';
import { subagentThread } from './chat/tool-facts';
import { CHAT_TEXT_MAX, CHAT_TEXT_MIN, stepChatTextSize, useChatTextSize, writeChatTextSize } from './chat/text-size';
import { beginChatSend, settleChatSend } from './chat/sends';
import type { ChatTransport } from './chat/transport';
import { cachedChatFeed } from './chat/use-chat-feed';
import { chatTransportFor } from './chat/ws-transport';
import { viewerHostFor, type ViewerHost } from './viewer/viewer-host';
import { PhoneCreateSheet, defaultAgentKind, type PhoneCreateIntent } from './create';
import { usePhoneFleet } from './fleet';
import { originHostName, usePhoneHosts } from './hosts';
import { PhoneInbox } from './inbox/PhoneInbox';
import { Snackbar } from './inbox/parts';
import { useSoftKeyboardUp, useWindowKeyboard } from './keyboard';
import { PhonePickerHostContext, paneStatusKind, type PhonePickerHost } from './kit';
import { ORIGIN_HOST_KEY, type PhoneHostModel, type PhoneWorkspaceSelection } from './model';
import { openPhonePane, openPhonePluginView, type PhoneNewPaneKind } from './new-pane';
import { phonePaneName } from './naming';
import { paneTypeGlyph } from './parts';
import { PhoneBottomBar } from './PhoneBottomBar';
import { PhoneHostSheet } from './PhoneHostSheet';
import { PhoneOriginPairing, pairingOrigin } from './PhoneOriginPairing';
import { PhoneMenuSheet, type PhoneMenuItem } from './PhoneMenuSheet';
import { chatThreadKey } from './nav';
import { PhonePromptSheet } from './PhonePromptSheet';
import { useWaitingPrompt } from './PhoneReplies';
import { PhoneRemoteWorkspace, remoteShownPane } from './PhoneRemoteWorkspace';
import { PhoneServicesSheet } from './PhoneServicesSheet';
import { PhoneWebCard, phoneWebCardTab } from './PhoneWebCard';
import { forgetPrompts } from './prompt-capture';
import { PhoneSearchSheet, useRememberRecentPlace, type PhoneSearchAction, type PhoneSearchPlace } from './search';
import { sendPushTests, turnPushOff, unregisterPushHost, useHostsDocumentVisibility, usePushDeviceState, usePushHosts } from './push-hosts';
import type { QrCamera } from './qr-camera';
import type { PhoneComposerSending } from './session/PhoneComposer';
import { PhoneDock } from './session/PhoneDock';
import { attachableAgent, composerAgent } from './session/composer-send';
import { KeyboardProxyField, useKeyboardProxy } from './session/keyboard-proxy';
import { PhoneKeyboardSpacer } from './session/PhoneKeyboardSpacer';
import {
    PHONE_TYPING_ATTR,
    PHONE_TYPING_REQUEST_EVENT,
    typingModeKey,
    usePhoneTypingMode,
    writeTypingMode,
    type PhoneTypingRequestDetail
} from './session/typing-mode';
import { PhoneSessionAltView } from './session/PhoneSessionAltView';
import { PhonePanesPopover } from './session/PhonePanesPopover';
import { PhoneWorkspaceCard } from './session/PhoneWorkspaceCard';
import { PhoneLayoutHeader, PhoneSessionHeader, type PhonePaneStep, type PhonePaneStepTarget } from './session/PhoneSessionHeader';
import { PhoneSessionToolbar, type PhoneFlipTarget, type PhoneWorkspaceFlip } from './session/PhoneSessionToolbar';
import { needsYouElsewhere, workspacePaneKind, workspacePanesInOrder, workspacePaneWord } from './session/workspace-panes';
import { PhoneMirrorScroll, PhoneSizeBanner, usePaneMirror } from './session/PhoneSizeBanner';
import { copyPaneOutput, copyToast, pageCopy } from './session/copy-output';
import type { PhoneTextViewOpening } from './session/PhoneTextView';
import { chatAgentOf, chatMissingTranscript, sessionOffersText, usePhoneAgentPlace, type PhoneSessionPlace } from './session/session-view';
import { useNoteHostsSeen } from './settings/host-status';
import { PHONE_SETTINGS_SHEETS, PhoneSettings } from './settings/PhoneSettings';
import { phoneStyle, phoneThemeVars } from './style';
import { PhoneGlyph } from './glyphs';
import { PhoneSwitcherSheet } from './switcher/PhoneSwitcherSheet';
import { PHONE_BOTTOM_GUTTER, PHONE_SAFE_AREA, PhoneButton } from './ui';
import type { PhoneView } from './view';
import { WORKSPACE_DELETE_SHEET, deletedWords, keptWorktreeToasts, workspaceDeleteAvailability } from './workspaces/delete-workspace';
import { kindWord, sinceWords, workspaceDetail, workspaceLastActive } from './workspaces/describe';
import { groupColor, workspaceRowKind } from './workspaces/PhoneWorkspaceList';
import { PhoneWorkspaceDeleteSheet, type PhoneWorkspaceDeleteRequest } from './workspaces/PhoneWorkspaceDeleteSheet';
import { PhoneWorkspaces, WORKSPACE_RENAME_SHEET } from './workspaces/PhoneWorkspaces';
import { workspaceActionItems } from './workspaces/workspace-actions';

/** The origin's verbs the shell needs, bound by assembly to its `act`. */
export interface PhoneShellActions {
    activateWorkspace(workspaceID: string): void;
    focusPane(paneID: string): void;
    closePane(paneID: string): void;
    renamePane(paneID: string, name: string): void;
    createPane(): void;
    /** The desktop Settings, as the phone sheet; at a tab when one is named (Appearance). */
    openSettings(tab?: SettingsTabID): void;
    /**
     * workspace-feature.md §12: the tab verbs go out over the connection of whichever host is on
     * screen (`createWorkspaceTabActions`); assembly supplies only what is the window's own: how a
     * failed command is reported, and the close-tab gate that asks before closing agents.
     */
    runTabCommand(label: string, command: Promise<CommandReply>): boolean;
    confirmTabClose(workspace: WorkspaceState, tabIDs: readonly string[], close: () => boolean, owner?: TabCloseOwner): boolean;
}

/**
 * How a pane is opened from a list (`openItem`, docs/phone-ui.md "Extension points"):
 * `autoFocusComposer` focuses the session's composer as it opens, for an Inbox card's "Reply to
 * Claude"; `fromPush` lands it from a notification, with the Inbox beneath.
 */
export interface PhoneOpenPaneOptions {
    readonly fromPush?: boolean;
    readonly autoFocusComposer?: boolean;
}

/**
 * How the phone's Chat reaches a host's transcripts (`chat/transport.ts`). Assembly passes none and
 * the shell uses the host's own runtime (`chat/ws-transport.ts`); a test hands in a fake.
 */
export type PhoneChatTransportFactory = (host: PhoneHostModel) => ChatTransport;

/**
 * DEV ONLY (`chat/lab/shell-lab.ts`, from `main.tsx` behind `import.meta.env.DEV`): the chat lab
 * inside the real shell, for screenshots on a sandbox whose agent panes have no transcript. Every
 * Claude Code and Codex pane is treated as having one, read through `transport`.
 */
export interface PhoneChatLab {
    readonly transport: PhoneChatTransportFactory;
    readonly assumeTranscripts: boolean;
}

/** The desktop grid's props that are NOT the workspace itself: assembly's bindings pass through. */
export type PhoneGridProps = Omit<
    PaneGridProps,
    'layout' | 'panes' | 'focusedPaneID' | 'zoomedPaneID' | 'syncActive' | 'syncExcludedPaneIDs' | 'homeDirectory' | 'renderPane' | 'focusFollowsMouse' | 'focusFollowsMouseDelayMs'
>;

export interface PhoneShellProps {
    readonly runtime: KelpiRuntime;
    /** The whole client state, for the connection splash; `ready` is its `daemon.hasSnapshot`. */
    readonly state: KelpiState;
    readonly ready: boolean;
    readonly target: DaemonTarget;
    readonly workspace: WorkspaceState | null;
    /** Assembly's echo-aware focused pane (`selectFocusedPaneID`). */
    readonly focusedPaneID: string | null;
    readonly view: PhoneView;
    readonly bucket: ChromeBucket;
    readonly homeDirectory: string;
    /** The origin's configured `remote-daemon` runtimes, alive in assembly. */
    readonly configuredDaemons: readonly RemoteDaemonRuntime[];
    readonly renderPane: RenderPane;
    readonly grid: PhoneGridProps;
    readonly actions: PhoneShellActions;
    /** The command palette element, rendered by assembly with its own props. */
    readonly palette: ReactNode;
    readonly createRenderer?: TerminalRendererFactory | undefined;
    /**
     * The window the KEY BAR reads its form factor and its software keyboard from. Undefined on a
     * device, where the bar reads the page's own window exactly as the desktop's mount does; a
     * jsdom test hands in the fake phone window it drives everything else through, which is what
     * lets an assembly test see the bar go when a web pane takes the screen.
     */
    readonly formFactorWindow?: FormFactorWindow | undefined;
    /** Test seams: where the host list is remembered, how a host runtime is built, the page's host. */
    readonly hostStorage?: StorageLike | null | undefined;
    readonly remoteRuntimeFactory?: RemoteRuntimeFactory | undefined;
    readonly location?: { readonly hostname: string } | null | undefined;
    /** The camera Add host scans a pairing code with (`qr-camera.ts`); a test hands in a fake. */
    readonly qrCamera?: QrCamera | undefined;
    /** This phone's push (`pwa/push.ts`); a test hands in a fake browser behind one. */
    readonly pushDevice?: PushDevice | undefined;
    /** Phase 2 Chat: how a host's transcripts are read. Left out, over the host's own runtime. */
    readonly chatTransport?: PhoneChatTransportFactory | undefined;
    /** DEV ONLY: the chat lab in the real shell (`PhoneChatLab`). */
    readonly chatLab?: PhoneChatLab | undefined;
}

/**
 * The shell's sheets, by the name each has in the stack (`nav.ts` holds them as strings).
 * `host-scan` is the Add host sheet opened straight onto its camera.
 */
type Sheet =
    | 'switcher'
    // The toolbar's Panes popover (`session/PhonePanesPopover.tsx`): not a bottom sheet, but a
    // level of the stack like one, so it owns a history entry and Back closes it.
    | 'panes'
    | 'menu'
    | 'search'
    | 'new'
    | 'host'
    | 'host-scan'
    | 'rename'
    | 'tab'
    | 'rename-tab'
    | 'move-tab'
    | 'services'
    | 'attach-to'
    // A long press on the toolbar's pill: the workspace's actions in a card over the toolbar
    // (`session/PhoneWorkspaceCard.tsx`), a level of the stack like the Panes popover.
    | 'workspace-card'
    // The workspace's rename prompt, from that card. On the Workspaces root the root draws its own.
    | 'workspace-rename'
    // Delete workspace's confirmation (`workspaces/PhoneWorkspaceDeleteSheet.tsx`), from the list's
    // long press, the pill's card or the ⋯ menu, in the place of whichever opened it.
    | 'workspace-delete'
    | (typeof PHONE_SETTINGS_SHEETS)[number];

const SHEETS: ReadonlySet<string> = new Set<Sheet>([
    'switcher',
    'panes',
    'menu',
    'search',
    'new',
    'host',
    'host-scan',
    'rename',
    'tab',
    'rename-tab',
    'move-tab',
    'services',
    'attach-to',
    'workspace-card',
    'workspace-rename',
    'workspace-delete',
    ...PHONE_SETTINGS_SHEETS
]);

const ZERO_RECT = { x: 0, y: 0, width: 0, height: 0 } as const;
const EMPTY_IDS: readonly string[] = [];
/** The pane actions' Copy last output says what it did here: one toast, replaced by the next copy. */
const PHONE_COPY_TOAST = 'phone-copy-output';
const PHONE_COPY_TOAST_MS = 3000;

function defaultLocation(): { readonly hostname: string } | null {
    const loc = (globalThis as { location?: { hostname: string } }).location;
    return loc ?? null;
}

export function PhoneShell(props: PhoneShellProps): ReactElement {
    const { view, actions } = props;
    const sheet: Sheet | null = view.sheet !== null && SHEETS.has(view.sheet) ? (view.sheet as Sheet) : null;
    const inSession = view.inSession;
    /*
     * Opening a sheet pushes its history entry and closing it takes that entry back
     * (`nav-history.ts`); a sheet opened from another sheet takes its place in the same entry.
     * There is deliberately NO edge swipe to open anything: on the owner's phone the edge is the
     * system's back gesture (device round, 2026-09-08), and a gesture that races the OS for the
     * same edge loses on the days it matters.
     */
    const openSheet = useCallback((next: Sheet): void => view.openSheet(next), [view]);
    const closeSheet = view.closeSheet;
    /*
     * A chip's choices (New's host, group, repo… `kit/PickerSheet.tsx`) are a level of the stack
     * too: a picker over the sheet that holds its chip, with its own history entry, so the system's
     * Back closes the picker and leaves the sheet open. The chips reach the stack through this.
     */
    const { picker: openPicker, openPicker: showPicker, closePicker: hidePicker } = view;
    const pickerHost = useMemo<PhonePickerHost>(() => ({ open: openPicker, openPicker: showPicker, closePicker: hidePicker }), [openPicker, showPicker, hidePicker]);
    /**
     * C9 - the session's content box, for the phone's ONE key bar (`terminal/PhoneKeyBar.tsx`).
     * The bar sits out of flow at this box's bottom edge and pads the box by its own height plus
     * the software keyboard's inset, so whatever is on screen - one pane or the whole grid, the
     * origin's or a remote host's - shrinks above it.
     */
    const contentRef = useRef<HTMLDivElement | null>(null);

    // ── hosts ───────────────────────────────────────────────────────────────────────

    const phoneHosts = usePhoneHosts(props.hostStorage);
    const phoneEntries = useMemo(() => phoneHosts.hosts.map((entry) => ({ name: entry.id, url: entry.url })), [phoneHosts.hosts]);
    const phoneRuntimes = useRemoteDaemons(phoneEntries, props.remoteRuntimeFactory);

    const builtHosts = useMemo<readonly PhoneHostModel[]>(() => {
        const origin: PhoneHostModel = {
            key: ORIGIN_HOST_KEY,
            name: originHostName(props.location === undefined ? defaultLocation() : props.location),
            kind: 'origin',
            runtime: props.runtime,
            removable: false
        };
        const configured = props.configuredDaemons.map<PhoneHostModel>((held) => ({
            key: `configured:${held.name}`,
            name: held.name,
            kind: 'configured',
            runtime: held.runtime,
            removable: false
        }));
        const own: PhoneHostModel[] = [];
        for (const entry of phoneHosts.hosts) {
            const held = phoneRuntimes.get(entry.id);
            if (held === undefined) continue;
            own.push({ key: `phone:${entry.id}`, name: entry.name, kind: 'phone', runtime: held.runtime, removable: true });
        }
        return [origin, ...configured, ...own];
    }, [props.location, props.runtime, props.configuredDaemons, phoneHosts.hosts, phoneRuntimes]);
    /*
     * The same list, kept by identity while nothing in it has changed. Every host surface reads
     * through `usePhoneFleet`, which subscribes per host: a new array would resubscribe them all
     * and rebuild every reading, so a rebuild that says the same thing hands back the last one.
     */
    const lastHosts = useRef<readonly PhoneHostModel[]>(builtHosts);
    const sameHosts =
        lastHosts.current.length === builtHosts.length &&
        lastHosts.current.every((host, index) => {
            const next = builtHosts[index];
            return next !== undefined && host.key === next.key && host.name === next.name && host.runtime === next.runtime && host.removable === next.removable;
        });
    if (!sameHosts) lastHosts.current = builtHosts;
    const hosts = lastHosts.current;
    /** Each host's URL, for Settings' host sheet (which shows and copies it without the token). */
    const hostURLs = useMemo(() => {
        const urls = new Map<string, string>();
        const origin = (globalThis as { location?: { origin?: string } }).location?.origin;
        if (origin !== undefined && origin !== 'null') urls.set(ORIGIN_HOST_KEY, origin);
        for (const held of props.configuredDaemons) urls.set(`configured:${held.name}`, held.url);
        for (const entry of phoneHosts.hosts) urls.set(`phone:${entry.id}`, entry.url);
        return urls;
    }, [props.configuredDaemons, phoneHosts.hosts]);

    /** This phone's push (`pwa/push.ts`, §7.8 below); a desktop never mounts any of it. */
    const push = props.pushDevice ?? defaultPushDevice();

    /** Forget one of the phone's OWN hosts; the origin and the configured peers are not the phone's to drop. */
    const removeHost = useCallback(
        (hostKey: string): void => {
            const entry = phoneHosts.hosts.find((candidate) => `phone:${candidate.id}` === hostKey);
            if (entry === undefined) return;
            // It stops pushing here first: a host the phone forgets would otherwise keep the subscription.
            const host = hosts.find((candidate) => candidate.key === hostKey);
            if (host !== undefined) void unregisterPushHost(host, push);
            phoneHosts.remove(entry.id);
        },
        [phoneHosts, hosts, push]
    );

    const remoteHost = view.remote === null ? null : (hosts.find((host) => host.key === view.remote?.host) ?? null);

    /*
     * Every host read as one value, and what waits on each (`fleet.ts`, `attention.ts`). The Inbox,
     * the bottom bar's badge, Next and the switcher all read these, so they agree on every count.
     */
    const fleet = usePhoneFleet(hosts);
    // B1: the kinds of wait come from the agents' events and the panes' screens too (`attention.ts`).
    const attention = usePhoneAttention(fleet);
    /*
     * B2 - the session's own waiting pane, kept read even in a MUTED workspace (which attention
     * leaves out): the dock must know whether a menu is up before it lets the composer send.
     * Written during render, below, and read by the effect after it.
     */
    const dockPromptKey = useRef<string | null>(null);
    useEffect(() => {
        noteWaiting(attention.waiting, Date.now());
        // A prompt is read once per wait (`prompt-capture.ts`); a pane that stopped waiting
        // drops its reading, so its next wait reads the screen afresh.
        const live = new Set(attention.waiting.map((item) => item.key));
        if (dockPromptKey.current !== null) live.add(dockPromptKey.current);
        forgetPrompts(live);
    }, [attention]);
    // B5: the Home Screen badge follows the same count, and Settings' "offline since" needs each
    // host's last connected moment noted from the start (`badge.ts`, `settings/host-status.ts`).
    usePhoneAppBadge(fleet, attention);
    useNoteHostsSeen(fleet, props.hostStorage);

    /*
     * The host keys this phone KNOWS about, read straight from the lists rather than from the
     * dialled runtimes.
     *
     * B7: a remembered place (`phone/place.ts`) can name a remote host, and `useRemoteDaemons`
     * builds its runtimes in an effect, so on the first commit after a reopen the runtime map is
     * empty and `remoteHost` is null for a host that is perfectly real. Dropping the selection on
     * that reading would throw the restore away one frame after making it. The names are known
     * synchronously - the phone's list comes out of `localStorage` and the configured peers out of
     * assembly - so the "this host is gone" test asks the LISTS, and the runtime's absence is just
     * "not dialled yet".
     */
    const knownHostKeys = useMemo(() => {
        const keys = new Set<string>([ORIGIN_HOST_KEY]);
        for (const held of props.configuredDaemons) keys.add(`configured:${held.name}`);
        for (const entry of phoneHosts.hosts) keys.add(`phone:${entry.id}`);
        return keys;
    }, [props.configuredDaemons, phoneHosts.hosts]);

    // A host that is gone (removed from the phone, dropped from the origin's config) takes its
    // selection with it: the shell falls back to the origin's active workspace, which is the one
    // host that cannot go away.
    useEffect(() => {
        if (view.remote !== null && !knownHostKeys.has(view.remote.host)) view.selectRemote(null);
    }, [view, knownHostKeys]);

    // ── the workspace a session shows ───────────────────────────────────────────────

    const activeStore = (remoteHost ?? hosts[0] ?? { runtime: props.runtime }).runtime.store;
    const remoteWorkspaceID = view.remote?.workspaceID ?? null;
    const remoteWorkspace = useStore(activeStore, (state) =>
        remoteHost === null || remoteWorkspaceID === null ? null : (state.daemon.state.workspaces.find((entry) => entry.id === remoteWorkspaceID) ?? null)
    );
    const remoteEcho = useStore(activeStore, (state) => state.ui.focusEcho);

    const workspace = view.remote !== null ? remoteWorkspace : props.workspace;
    const shownPaneID = remoteHost === null ? view.shownPaneID : remoteWorkspace === null ? null : remoteShownPane(remoteWorkspace, remoteEcho);
    const panes = workspace?.panes ?? [];
    const shownPane = shownPaneID === null ? null : (panes.find((pane) => pane.id === shownPaneID) ?? null);
    /*
     * The host a session is on. While a remembered remote host is still being dialled there is
     * none: the origin's workspace is NOT what is on screen then ("Connecting…" is), so nothing
     * acts on it.
     */
    const dialling = view.remote !== null && remoteHost === null;
    const onScreenHost = dialling ? null : (remoteHost ?? hosts[0] ?? null);

    const selection: PhoneWorkspaceSelection | null =
        remoteHost !== null && remoteWorkspaceID !== null
            ? { host: remoteHost.key, workspaceID: remoteWorkspaceID }
            : props.workspace === null
              ? null
              : { host: ORIGIN_HOST_KEY, workspaceID: props.workspace.id };

    /** The verbs for whichever host is on screen: assembly's for the origin, the runtime's for a remote. */
    const verbs = useMemo(() => {
        if (remoteHost === null) {
            return {
                focusPane: actions.focusPane,
                createPane: actions.createPane,
                closePane: actions.closePane,
                renamePane: actions.renamePane
            };
        }
        const runtime = remoteHost.runtime;
        const workspaceID = remoteWorkspaceID;
        return {
            focusPane: (paneID: string): void => {
                if (workspaceID !== null) runtime.focusPane(workspaceID, paneID);
            },
            createPane: (): void => {
                if (workspaceID !== null) void runtime.commands.createPane({ workspace: workspaceID });
            },
            closePane: (paneID: string): void => {
                void runtime.commands.closePane({ paneID });
            },
            renamePane: (paneID: string, name: string): void => {
                void runtime.commands.renamePane({ paneID, name });
            }
        };
    }, [remoteHost, remoteWorkspaceID, actions]);

    /*
     * workspace-feature.md §12: the tabs of the workspace on screen, driven over its own host's
     * connection (the origin's or a paired daemon's), so the switcher, the tab sheet and the ⋯
     * menu's New tab act on exactly the tabs drawn. Read through refs: the actions outlive a render.
     */
    const tabWorkspaceRef = useRef(workspace);
    tabWorkspaceRef.current = workspace;
    const tabFocusRef = useRef(shownPaneID);
    tabFocusRef.current = shownPaneID;
    const tabActions = useMemo(
        () =>
            createWorkspaceTabActions({
                commands: (remoteHost?.runtime ?? props.runtime).commands,
                activeWorkspace: () => tabWorkspaceRef.current,
                focusedPaneID: () => tabFocusRef.current,
                run: actions.runTabCommand,
                confirmClose: actions.confirmTabClose,
                // A paired host's tabs ask under that host's own setting.
                closeOwner: () => (remoteHost === null || remoteHost === undefined ? undefined : tabCloseOwner(remoteHost.runtime))
            }),
        [remoteHost, props.runtime, actions]
    );
    const tabViews = useMemo(() => (workspace === null ? [] : workspaceTabViews(workspace)), [workspace]);
    /** The tab the tab sheet (and its rename and move sheets) is about, while one is open. */
    const [sheetTabID, setSheetTabID] = useState<string | null>(null);
    const sheetTab = sheetTabID === null ? null : (tabViews.find((tab) => tab.id === sheetTabID) ?? null);
    const onTabMenu = useCallback(
        (tab: WorkspaceTabView): void => {
            setSheetTabID(tab.id);
            openSheet('tab');
        },
        [openSheet]
    );
    /** Move to workspace: the on-screen host's other workspaces, in its sidebar's order. */
    const hostState = useStore(activeStore, (state) => state.daemon.state);
    const tabMoveTargets = useMemo(
        () =>
            workspace === null
                ? []
                : sidebarWorkspaceOrder(hostState)
                      .filter((id) => id !== workspace.id)
                      .map((id) => hostState.workspaces.find((candidate) => candidate.id === id))
                      .filter((candidate): candidate is WorkspaceState => candidate !== undefined),
        [hostState, workspace]
    );
    const groupName = workspace === null || onScreenHost === null ? null : (selectGroupForWorkspace(onScreenHost.runtime.store.getState(), workspace.id)?.name ?? null);

    /**
     * Show a workspace's session, on any host. A push notification's pane lands with the Inbox
     * beneath it (`nav.ts` `navFromPush`); everything else pushes the session over the root it is
     * on, or replaces what a session shows.
     */
    const onSelectWorkspace = useCallback(
        (next: PhoneWorkspaceSelection, options: { readonly fromPush?: boolean } = {}): void => {
            if (options.fromPush === true) view.openFromPush();
            else view.openSession();
            if (next.host === ORIGIN_HOST_KEY) {
                view.selectRemote(null);
                actions.activateWorkspace(next.workspaceID);
                return;
            }
            view.selectRemote({ host: next.host, workspaceID: next.workspaceID });
        },
        [view, actions]
    );

    /*
     * New (`create/`): one sheet for an agent, a terminal and a workspace, opened with an intent
     * that says which kind and, for an agent, which workspace (the switcher's + Agent, Search's
     * "New agent in …") or, for a workspace, which host (an empty host's own button). It is
     * opened inside the tap (`flushSync`), so its field can take the caret and iOS raises the
     * keyboard.
     */
    const [createIntent, setCreateIntent] = useState<PhoneCreateIntent>({ kind: 'agent' });
    const openCreate = useCallback(
        (intent: PhoneCreateIntent): void => {
            flushSync(() => {
                setCreateIntent(intent);
                openSheet('new');
            });
        },
        [openSheet]
    );
    const openNewWorkspace = useCallback((hostKey: string | null): void => openCreate({ kind: 'workspace', hostKey }), [openCreate]);

    // ── size control, services, the pane's actions ──────────────────────────────────

    /*
     * #178 - the hidden-cell count, on the row rather than in a tooltip.
     *
     * The desktop says this in the chip's `title` (`chrome/TopBar.tsx`), and a `title` is the one
     * affordance a touch device has no way to reach - while the phone is the viewer the ticket
     * names as worst affected, because it is the narrowest box the owner's grid gets mirrored
     * into. So the phone gets the same number where it can read it: in the label of the row that
     * undoes the clip.
     *
     * Same gated read as the chip's, which is the same one `PhoneKeyBar` uses to follow panes from
     * another tree: subscribed only while another client owns sizing, which is the only state a
     * mirror can exist in, so a phone that owns its own PTY sizing subscribes to nothing. The
     * label is derived to a STRING here rather than inside the memo below, because a fresh clip
     * object every render would defeat that memo's dependency list.
     */
    const sizeOwnedElsewhere =
        props.state.daemon.sizeControlOwnerID !== null && props.state.daemon.clientID !== null && props.state.daemon.sizeControlOwnerID !== props.state.daemon.clientID;
    const subscribeClip = useCallback(
        (onChange: () => void): (() => void) => (sizeOwnedElsewhere ? subscribeTerminalPanes(onChange) : () => undefined),
        [sizeOwnedElsewhere]
    );
    useSyncExternalStore(subscribeClip, terminalPanesVersion, terminalPanesVersion);
    const clip = sizeOwnedElsewhere ? mirroredPaneClip() : null;
    const takeSizeControlLabel = clip === null ? 'Take size control' : `Take size control (${mirrorClipPhrase(clip)} hidden)`;

    // docs/running-services.md §7 (phase 5): the workspace on screen's services, for the sheet.
    const runningList = props.state.daemon.runningServices;
    // Null until the first scan has arrived, which is not the same as nothing running.
    const workspaceServices = useMemo(
        () => (workspace === null || runningList === null ? null : (runningFor(runningByWorkspace(runningList.services), workspace.id)?.services ?? [])),
        [runningList, workspace]
    );
    // Its services are on this Mac's daemon: a remote host's workspace has its own.
    const servicesHere = workspace !== null && inSession && remoteHost === null;
    const commands = props.runtime.commands;
    const stopService = useCallback(
        async (service: RunningServiceEntry, force: boolean): Promise<readonly RunningStopResult[]> => {
            const failed = (error: string): readonly RunningStopResult[] => [
                { id: service.id, name: service.name, ports: [], action: null, signal: null, signalled: 0, skipped: [], failed: [], remaining: null, stopped: null, restarted_by: null, error }
            ];
            try {
                const reply = await commands.runningStop({ ids: [service.id], confirmed: true, ...(force ? { force: true } : {}) });
                if (!isOkReply(reply)) return failed(replyError(reply));
                return (reply as unknown as { readonly results?: readonly RunningStopResult[] }).results ?? [];
            } catch (error) {
                return failed(error instanceof Error ? error.message : String(error));
            }
        },
        [commands]
    );

    /** A phone action the daemon refused, as the same toast the desktop's commands raise. */
    const reportProblem = useCallback(
        (title: string, body: string): void => {
            props.runtime.store.getState().pushToast({ id: `phone-${String(Date.now())}`, kind: 'info', title, body, paneID: null, workspaceID: null, createdAt: Date.now() });
        },
        [props.runtime]
    );

    // ── deleting a workspace ────────────────────────────────────────────────────────

    /*
     * Delete workspace (2026-12-11): from a row's long press on Workspaces, the pill's card and the
     * ⋯ menu, one confirmation (`workspaces/PhoneWorkspaceDeleteSheet.tsx`) in the place of
     * whichever opened it. The shell owns it because two of the three are inside the workspace,
     * and what happens next depends on where the person is:
     *
     *   - from the list, the sheet closes and the row goes when the daemon deletes it;
     *   - from inside, the phone lands on the Workspaces root at once (`selectRoot`, which takes
     *     every history entry above the root back), rather than show a workspace on its way out.
     *
     * Either way a snackbar says what went once the reply is in ("Deleted “flaky tests” and removed
     * its worktree"), with no Undo: there is none. A refusal is reported as every other failed
     * phone command is (`reportProblem`), and a worktree git kept raises the desktop's own sticky
     * "Kept on disk" toast.
     */
    const [deleteTarget, setDeleteTarget] = useState<{ readonly hostKey: string; readonly workspaceID: string } | null>(null);
    const deleteHost = deleteTarget === null ? null : (hosts.find((host) => host.key === deleteTarget.hostKey) ?? null);
    const [snack, setSnack] = useState<{ readonly text: string; readonly seq: number } | null>(null);
    const say = useCallback((text: string): void => setSnack((current) => ({ text, seq: (current?.seq ?? 0) + 1 })), []);
    const clearSnack = useCallback((): void => setSnack(null), []);
    const openDeleteWorkspace = useCallback(
        (hostKey: string, workspaceID: string): void => {
            setDeleteTarget({ hostKey, workspaceID });
            openSheet(WORKSPACE_DELETE_SHEET as Sheet);
        },
        [openSheet]
    );
    /** The workspace a session shows, as it was last seen: what "was deleted" names when it goes. */
    const shownWorkspace = useRef<{ readonly hostKey: string; readonly workspaceID: string; readonly name: string } | null>(null);
    const onScreenKey = inSession && onScreenHost !== null && workspace !== null ? `${onScreenHost.key}/${workspace.id}` : null;
    const confirmDelete = useCallback(
        (request: PhoneWorkspaceDeleteRequest): void => {
            const host = hosts.find((candidate) => candidate.key === request.hostKey);
            if (host === undefined) return;
            if (onScreenKey === `${request.hostKey}/${request.workspaceID}`) {
                // Out of the workspace before it goes: the Workspaces root, nothing stacked above it.
                shownWorkspace.current = null;
                if (view.remote !== null) view.selectRemote(null);
                view.selectRoot('workspaces');
            } else {
                closeSheet();
            }
            const failed = (message: string): void => reportProblem('Could not delete the workspace', message);
            void host.runtime.commands.deleteWorkspace(request.input).then(
                (reply) => {
                    if (!isOkReply(reply)) {
                        failed(replyError(reply));
                        return;
                    }
                    say(deletedWords(request.name, reply));
                    const home = host.runtime.store.getState().daemon.info?.home ?? '';
                    const store = props.runtime.store.getState();
                    for (const toast of keptWorktreeToasts(reply, home)) {
                        store.pushToast({ id: `phone-kept-${String(Date.now())}`, kind: 'info', title: toast.title, body: toast.body, paneID: null, workspaceID: null, createdAt: Date.now() });
                    }
                },
                (error: unknown) => failed(error instanceof Error ? error.message : String(error))
            );
        },
        [hosts, onScreenKey, view, closeSheet, reportProblem, say, props.runtime]
    );

    /*
     * The workspace on screen deleted from somewhere else (the desktop's sidebar, the CLI, another
     * phone). Left alone, the origin's session would quietly show whichever workspace the client
     * falls back to (`reconcileActiveWorkspace`), and a paired host's would say "This workspace is
     * gone", each with the session's history entries still stacked above the root. Instead the
     * phone goes back to the root beneath and says so, the same way its own delete ends.
     *
     * Only on a host that answers with a snapshot: a host that dropped has a mirror as of that
     * moment, which says nothing about what has gone since.
     */
    useEffect(() => {
        if (!inSession || onScreenHost === null) {
            shownWorkspace.current = null;
            return;
        }
        const reading = fleet.find((entry) => entry.host.key === onScreenHost.key);
        if (reading === undefined || !reading.known || reading.connection !== 'connected') return;
        const last = shownWorkspace.current;
        if (last !== null && last.hostKey === onScreenHost.key && !reading.workspaces.some((entry) => entry.id === last.workspaceID)) {
            shownWorkspace.current = null;
            if (view.remote !== null) view.selectRemote(null);
            view.selectRoot(view.root);
            say(`“${last.name}” was deleted`);
            return;
        }
        if (workspace !== null && reading.workspaces.some((entry) => entry.id === workspace.id)) {
            shownWorkspace.current = { hostKey: onScreenHost.key, workspaceID: workspace.id, name: workspace.name };
        }
    }, [inSession, onScreenHost, fleet, workspace, view, say]);

    /** A new pane in the session's workspace; from a root, the session it lands in is pushed. */
    const newPane = useCallback(
        (kind: PhoneNewPaneKind): void => {
            closeSheet();
            if (onScreenHost === null || workspace === null) return;
            view.openSession();
            void openPhonePane(
                { runtime: onScreenHost.runtime, workspaceID: workspace.id, anchorPaneID: shownPaneID, repoPath: shownPane?.workingDirectory ?? null },
                kind
            ).then((problem) => {
                if (problem !== null) reportProblem('Could not open the pane', problem);
            });
        },
        [closeSheet, onScreenHost, workspace, shownPaneID, shownPane?.workingDirectory, reportProblem, view]
    );
    const newPluginPane = useCallback(
        (pluginID: string, viewID: string): void => {
            closeSheet();
            if (onScreenHost === null || workspace === null) return;
            view.openSession();
            void openPhonePluginView({ runtime: onScreenHost.runtime, workspaceID: workspace.id, anchorPaneID: shownPaneID, repoPath: null }, pluginID, viewID).then((problem) => {
                if (problem !== null) reportProblem('Could not open the view', problem);
            });
        },
        [closeSheet, onScreenHost, workspace, shownPaneID, reportProblem, view]
    );

    /*
     * Phase 2 (CHAT-VIEW.md §5.1, task T5) - where the session's pane is shown: the TERMINAL, or
     * the agent's CHAT, two places the header's toggle switches between, remembered per agent kind
     * on this phone (`session/session-view.ts`; C1: Chat by default once a transcript is found).
     * Two things show the terminal whatever the place says: raw keys (⌨, the tray's Keys, a tap on
     * the terminal: "raw keys go through Terminal", and Done goes back to the place), and "Watch in
     * Terminal" (C8), which shows it for this visit to the pane without changing what is
     * remembered. The Text view is a mode over either place.
     *
     * Read here, ahead of the pane's actions (Copy last output copies the chat's last reply) and the
     * slot (the place decides whether the slot holds a terminal).
     */
    const placeHostKey = onScreenHost?.key ?? ORIGIN_HOST_KEY;
    const placePaneKey = shownPane === null ? null : `${placeHostKey}/${shownPane.id}`;
    const textShown = view.mode === 'pane' && view.textPane !== null && view.textPane === placePaneKey;
    const composerOn = inSession && view.mode === 'pane' && shownPane !== null && shownPane.type === 'shell' && onScreenHost !== null;
    const [typingMode, setTypingMode] = usePhoneTypingMode(composerOn ? placePaneKey : null);
    const rawOn = composerOn && typingMode === 'raw' && !textShown;
    // The dev lab treats an agent pane as having a transcript (`PhoneChatLab`); nothing else does.
    const chatPane =
        props.chatLab?.assumeTranscripts === true && shownPane !== null && (shownPane.agentKind === 'claude' || shownPane.agentKind === 'codex')
            ? { ...shownPane, transcript: shownPane.agentKind }
            : shownPane;
    const chatAgent = inSession && view.mode === 'pane' && onScreenHost !== null ? chatAgentOf(chatPane) : null;
    const [rememberedPlace, setRememberedPlace] = usePhoneAgentPlace(chatAgent === null ? null : chatPane);
    const [placeOverride, setPlaceOverride] = useState<{ readonly pane: string; readonly place: PhoneSessionPlace } | null>(null);
    const place: PhoneSessionPlace = chatAgent === null ? 'terminal' : placeOverride !== null && placeOverride.pane === placePaneKey ? placeOverride.place : rememberedPlace;
    /** Chat is the place: NO terminal is mounted for the pane (C6), under Chat or a Text view over it. */
    const chatPlace = chatAgent !== null && place === 'chat' && !rawOn;
    /** …and it is on screen: the alt slot draws it. */
    const chatOn = chatPlace && !textShown;
    // "Watch in Terminal" holds for this visit to the pane only.
    useEffect(() => {
        if (placeOverride !== null && placeOverride.pane !== placePaneKey) setPlaceOverride(null);
    }, [placeOverride, placePaneKey]);

    /*
     * Device round 3 - reading the pane: Find…, Copy last output and Select text, the pane's first
     * actions. The header's Terminal/Text toggle is gone (`session/session-view.ts` says why), and
     * the Text view is a temporary mode these open: a `text` entry over the session (`nav.ts`), so
     * one history entry that Back and the view's Done take away. Each open mounts a fresh view for
     * its errand (`textOpening.seq` is its key), inside the tap (`flushSync`), so Find…'s field
     * takes the caret where iOS allows it to raise the keyboard. Copy last output reads and copies
     * without opening anything, and says what it did in a toast.
     */
    const textPaneKey = inSession && onScreenHost !== null && sessionOffersText(shownPane) && shownPane !== null ? `${onScreenHost.key}/${shownPane.id}` : null;
    const [textOpening, setTextOpening] = useState<{ readonly kind: PhoneTextViewOpening; readonly seq: number }>({ kind: 'select', seq: 0 });
    const openTextView = useCallback(
        (kind: PhoneTextViewOpening): void => {
            if (textPaneKey === null) return;
            flushSync(() => {
                setTextOpening((current) => ({ kind, seq: current.seq + 1 }));
                view.openText(textPaneKey);
            });
        },
        [textPaneKey, view]
    );
    // Not cleared when the shell unmounts: the toast is the store's and outlives the phone (a
    // window that becomes a desktop), so its dismissal must too, or it would stay for good.
    const copyToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const copyRuntime = onScreenHost?.runtime ?? null;
    const copyPaneID = shownPane?.id ?? null;
    /*
     * In Chat, Copy last output copies the agent's last reply (§5.1), from the chat this page holds,
     * inside the tap; on the terminal it is the Text view's rule, below.
     */
    const copyChatKey = chatOn ? placePaneKey : null;
    const copyAgentName = shownPane?.agentKind === 'codex' ? 'Codex' : 'Claude';
    const copyLastOutput = useCallback((): void => {
        if (copyChatKey !== null) {
            const reply = lastReply(cachedChatFeed(copyChatKey)?.items ?? []);
            const store = props.runtime.store.getState();
            const toast = (title: string, body: string): void => {
                store.pushToast({ id: PHONE_COPY_TOAST, kind: 'info', title, body, paneID: null, workspaceID: null, createdAt: Date.now() });
                if (copyToastTimer.current !== null) clearTimeout(copyToastTimer.current);
                copyToastTimer.current = setTimeout(() => props.runtime.store.getState().dismissToast(PHONE_COPY_TOAST), PHONE_COPY_TOAST_MS);
            };
            if (reply === null) {
                toast('Nothing to copy', `${copyAgentName} has not replied yet. The clipboard is unchanged.`);
                return;
            }
            const lines = reply.split('\n').length;
            void (globalThis.navigator?.clipboard?.writeText(reply) ?? Promise.reject(new Error('no clipboard'))).then(
                () => toast(`Copied ${copyAgentName}'s last reply`, `${String(lines)} ${lines === 1 ? 'line' : 'lines'}`),
                () => toast("Couldn't copy", 'This browser did not let the page use the clipboard.')
            );
            return;
        }
        if (copyRuntime === null || copyPaneID === null) return;
        // Inside the tap: the clipboard write starts before the pane is read (`copy-output.ts`).
        void copyPaneOutput(copyRuntime, copyPaneID).then((outcome) => {
            const words = copyToast(outcome);
            const store = props.runtime.store.getState();
            store.pushToast({ id: PHONE_COPY_TOAST, kind: 'info', title: words.title, body: words.body, paneID: null, workspaceID: null, createdAt: Date.now() });
            if (copyToastTimer.current !== null) clearTimeout(copyToastTimer.current);
            copyToastTimer.current = setTimeout(() => props.runtime.store.getState().dismissToast(PHONE_COPY_TOAST), PHONE_COPY_TOAST_MS);
        });
    }, [copyRuntime, copyPaneID, props.runtime, copyChatKey, copyAgentName]);

    /*
     * T8 - over Chat, the three reading actions act on the chat (§5.1): Find… opens the chat's own
     * Find bar with its field focused inside the tap (`flushSync`, as the Text view's does), Select
     * text makes the chat's words selectable, and the chat's text size steps with A− and A+ here
     * (§5.6) or a pinch on the chat, kept on the phone (`chat/text-size.ts`).
     */
    const [chatFindRequest, setChatFindRequest] = useState(0);
    const [chatSelectRequest, setChatSelectRequest] = useState(0);
    const openChatFind = useCallback((): void => flushSync(() => setChatFindRequest((count) => count + 1)), []);
    const openChatSelect = useCallback((): void => setChatSelectRequest((count) => count + 1), []);
    const chatTextSize = useChatTextSize();

    /*
     * The pane's actions: the verbs that make sense with a thumb and one pane on screen. Sync input
     * and the command palette are the desktop's and stay there (the palette is still a keyboard
     * chord away, which is how a hardware keyboard on a tablet reaches it).
     */
    const menuItems = useMemo<readonly PhoneMenuItem[]>(() => {
        const items: PhoneMenuItem[] = [];
        if (chatOn) {
            items.push({ id: 'find', label: 'Find…', glyph: 'search', detail: 'Search this chat', onSelect: openChatFind });
            items.push({ id: 'copy-output', label: 'Copy last output', glyph: 'clipboard', detail: `${copyAgentName}'s last reply`, onSelect: copyLastOutput });
            items.push({ id: 'select-text', label: 'Select text', glyph: 'text-cursor', detail: "Select and copy the chat's words", onSelect: openChatSelect });
            items.push({
                id: 'chat-text-size',
                label: 'Chat text size',
                glyph: 'sliders',
                value: chatTextSize === CHAT_TEXT_PX ? `${String(chatTextSize)} px, the default` : `${String(chatTextSize)} px`,
                onSelect: () => undefined,
                stepper: {
                    down: { label: 'Smaller chat text', words: 'A−', disabled: chatTextSize <= CHAT_TEXT_MIN, onPress: () => writeChatTextSize(stepChatTextSize(chatTextSize, -1)) },
                    up: { label: 'Larger chat text', words: 'A+', disabled: chatTextSize >= CHAT_TEXT_MAX, onPress: () => writeChatTextSize(stepChatTextSize(chatTextSize, 1)) }
                }
            });
        } else if (textPaneKey !== null) {
            items.push({ id: 'find', label: 'Find…', glyph: 'search', detail: "Search this pane's output", onSelect: () => openTextView('find') });
            items.push({ id: 'copy-output', label: 'Copy last output', glyph: 'clipboard', detail: 'What the last command printed, or the screen', onSelect: copyLastOutput });
            items.push({ id: 'select-text', label: 'Select text', glyph: 'text-cursor', detail: 'The pane as plain text, to select and copy', onSelect: () => openTextView('select') });
        }
        // §5.1: an agent pane with no transcript offers no Chat, and says why.
        if (inSession && !chatOn && chatMissingTranscript(chatPane)) {
            items.push({ id: 'chat-needs-hooks', label: "Chat needs Kelpi's hooks", glyph: 'bubble', detail: 'No transcript was found for this agent', disabled: true, onSelect: () => undefined });
        }
        if (workspace !== null && inSession) {
            if (shownPane !== null) items.push({ id: 'rename-pane', label: 'Rename', glyph: 'pencil', opensSheet: true, onSelect: () => openSheet('rename') });
            items.push({ id: 'new-pane', label: 'New terminal', glyph: 'plus', detail: 'A terminal beside this pane', onSelect: verbs.createPane });
            items.push({ id: 'new-tab', label: 'New tab', glyph: 'layout', detail: `Another tab in ${workspace.name}`, onSelect: () => tabActions.newTab() });
            // docs/running-services.md §7 (phase 5): what this workspace runs, on this Mac's daemon.
            if (servicesHere) {
                const count = workspaceServices?.length ?? 0;
                items.push({
                    id: 'services',
                    label: 'Services',
                    glyph: 'plug',
                    detail: workspaceServices === null ? 'Checking what runs' : count === 0 ? 'Nothing running' : `Dev servers and containers in ${workspace.name}`,
                    value: count === 0 ? undefined : String(count),
                    opensSheet: true,
                    onSelect: () => openSheet('services')
                });
            }
            /*
             * #166 - the phone's route to size control.
             *
             * PTY geometry follows exactly ONE client (terminal-surface.md §5.1). A phone claims it
             * on its first `attach-pane`, so it is normally the owner and this row never appears;
             * when a desktop window takes it back, the phone becomes a MIRROR of that window's grid
             * (`terminal/TerminalPane.tsx`) - the owner's screen, clipped at the phone's edge,
             * because a viewer narrower than the owner cannot show every column and re-wrapping the
             * owner's rows is the defect #166 closed. Clipped is honest and recoverable; clipped
             * with no way back is not. So the verb lives here, under the same rule as the desktop's
             * chip: shown only to a client that knows another one owns sizing.
             */
            if (sizeOwnedElsewhere) {
                items.push({
                    id: 'take-size-control',
                    // #178: with the count when there is one.
                    label: takeSizeControlLabel,
                    glyph: 'resize',
                    detail: 'Fit the terminal to this phone',
                    value: 'Desktop',
                    onSelect: () => props.runtime.commands.takeSizeControl()
                });
            }
        }
        items.push({ id: 'settings', label: 'Settings', glyph: 'gear', detail: 'Hosts, notifications, all settings', onSelect: view.openSettings });
        if (shownPane !== null && inSession) items.push({ id: 'close-pane', label: 'Close pane', danger: true, onSelect: () => verbs.closePane(shownPane.id) });
        /*
         * The workspace's own delete, beside the pane's close: the desktop's name for it, and the
         * same confirmation the list's long press and the pill's card open, in this sheet's place.
         */
        const deleteReading = workspace === null || onScreenHost === null || !inSession ? undefined : fleet.find((entry) => entry.host.key === onScreenHost.key);
        const deletable = deleteReading === undefined ? null : workspaceDeleteAvailability(deleteReading);
        if (workspace !== null && onScreenHost !== null && deletable !== null) {
            items.push({
                id: 'delete-workspace',
                label: 'Delete workspace',
                glyph: 'trash',
                danger: true,
                disabled: deletable.disabledReason !== null,
                detail: deletable.disabledReason ?? undefined,
                opensSheet: true,
                onSelect: () => openDeleteWorkspace(onScreenHost.key, workspace.id)
            });
        }
        return items;
    }, [workspace, shownPane, verbs, tabActions, inSession, sizeOwnedElsewhere, props.runtime, takeSizeControlLabel, workspaceServices, servicesHere, openSheet, view.openSettings, textPaneKey, openTextView, copyLastOutput, chatOn, openChatFind, openChatSelect, chatTextSize, copyAgentName, chatPane, fleet, onScreenHost, openDeleteWorkspace]);

    // ── the one mounted pane body (B8) ──────────────────────────────────────────────

    /**
     * B7 - the origin's panes, with the ONE type this client cannot draw answered here.
     *
     * Everything else goes to assembly's `renderPane` untouched, which is how a markdown preview,
     * a diff, a scratchpad and a markdown pane hosting `$EDITOR` reach the phone as the very
     * components the Mac draws. A `web` pane becomes `PhoneWebCard` instead: `PhoneWebCard.tsx`
     * carries the reason (the page is a native view the Electron shell composites over this
     * document, and there is no such shell behind a phone browser), and MOBILE-PLAN.md §9 is the
     * rule. Wrapping rather than branching at the two call sites is what keeps one pane and the
     * grid agreeing about what a web pane looks like.
     */
    const originWorkspace = props.workspace;
    const originPaneTypes = useMemo(() => {
        const types = new Map<string, string>();
        for (const pane of originWorkspace?.panes ?? []) types.set(pane.id, pane.type);
        return types;
    }, [originWorkspace]);
    const appRenderPane = props.renderPane;
    const paneBody = useCallback<RenderPane>(
        (paneID, frame, focused, renderState) => {
            if (originPaneTypes.get(paneID) !== 'web') return appRenderPane(paneID, frame, focused, renderState);
            return <PhoneWebCard paneID={paneID} tab={phoneWebCardTab(originWorkspace, paneID)} />;
        },
        [appRenderPane, originPaneTypes, originWorkspace]
    );

    /**
     * B8 - the shown pane's body is mounted ONCE and MOVED between one pane and the grid (#120).
     *
     * Owner, real Android phone, device round 10: "there is still garbage landing into the console
     * when swapping between single and multi pane view." Measured in the harness on the base
     * commit, with a split workspace and a ruler on screen (`docs/audit/b8/`):
     *
     *     pane mode    box 390x754   data-terminal-rows 50   data-terminal-resizes 3   live
     *     +75 ms       box     -     data-terminal-rows  0   data-terminal-resizes 0   LOADING, 0 canvases
     *     layout mode  box 194x730   data-terminal-rows 48   data-terminal-resizes 2   live
     *
     * The resize count going DOWN is the whole story: it counts resizes since the pane MOUNTED, so
     * it can only fall if the pane unmounted. One pane renders the shown pane's body in a box of
     * the shell's own and the grid renders it in a `PaneGrid` cell, which are different positions
     * in the React tree, so one switch destroyed the pane's engine and built another: `detach-pane`,
     * then `attach-pane` at the other view's grid, then a fresh WASM terminal, a fresh server-side
     * snapshot and a fresh replay. In between the pane is blank for ~75 ms and NOTHING is attached
     * to the PTY, so a query the application asks in that window (DA, DSR, a kitty flags read) is
     * answered by nobody and its reply never arrives.
     *
     * `grid/PaneGrid.tsx` already holds exactly the invariant this broke - "Pane identity is
     * sacred" - so the fix is to give the shown pane ONE position for both views. It cannot be a
     * React position: the session's box and the grid's cell have different ancestors. What CAN
     * stay the same is a DOM node. `slot` below is created once per shell, the body is rendered
     * into it through a portal that never changes container, and the two views each render an
     * empty host that the node is appended into. Moving a DOM node is not an unmount: the engine's
     * canvas keeps its bitmap and its listeners, the registry keeps its handle (so C9's key bar
     * keeps its target), and the PTY stream is never detached.
     *
     * The rebuild keeps this exactly: "Show layout" and Done move the node, and a sheet, the
     * Settings screen or a non-terminal view over the session leave it where it is.
     */
    const [slot] = useState<HTMLDivElement | null>(() => {
        if (typeof document === 'undefined') return null;
        const node = document.createElement('div');
        // The host it lands in is `absolute inset-0` (one pane) or the grid's `relative` body,
        // so filling the host is all this has to do. `TerminalPane`'s root is `h-full w-full`.
        node.className = 'absolute inset-0';
        return node;
    });
    /**
     * The empty host each view renders where the body goes; the ref moves `slot` into it.
     *
     * A ref callback rather than an effect, because React detaches the outgoing host's ref and
     * attaches the incoming one's inside the SAME commit's layout phase - before the browser lays
     * anything out and long before it paints. Nothing is removed on the null call: the outgoing
     * host has already been taken out of the document by the mutation phase.
     */
    const mountPaneSlot = useCallback(
        (node: HTMLDivElement | null): void => {
            if (node === null || slot === null) return;
            if (slot.parentNode !== node) node.appendChild(slot);
        },
        [slot]
    );

    /**
     * The pane whose body rides the slot, and it changes hands as SELDOM as possible.
     *
     * Null on a root and on a remote host, where the origin has nothing on screen - exactly the
     * cases whose branches below draw no pane of the origin's at all, so the portal renders nothing
     * and the body unmounts.
     *
     * Otherwise one pane has one answer: the pane it shows. The grid has a cell for EVERY pane, so
     * the slot keeps the pane it already holds - or a focus move in the grid would take that pane
     * out of the slot and put another one in, remounting TWO engines to spare the switch one. It
     * falls back to the shown pane when the pane it holds has been closed.
     *
     * The ref is read and written during render on purpose: this is "which pane does the slot hold
     * now", derived from the props of this very render, and a state update would apply it one
     * commit late. It is idempotent, so a double render (StrictMode) leaves the same answer.
     *
     * C6 - while Chat is the place, the pane's terminal is DETACHED: the slot holds no body at
     * all, so no engine is mounted, nothing subscribes to the pane's PTY stream (no
     * `attach-pane`), and the phone sends no geometry for it. That matters twice (CHAT-VIEW.md §5.1): an attached working
     * agent streams a redraw several times a second to a canvas nobody sees (battery and data for
     * nothing), and a connection's first `attach-pane` claims the daemon's size control
     * (terminal-surface.md §5.1), which would shrink the Mac's pane while the person only reads.
     * Terminal, raw keys and "Watch in Terminal" put the body back, which attaches it exactly as
     * opening a session does.
     *
     * Going back to Chat unmounts it again, and the PTY client's last unsubscribe sends
     * `detach-pane`, so the stream stops. What a detach cannot do is give the Mac its size back:
     * the daemon applies the size owner's geometry when it is reported and has no "release" on a
     * detach (`ws/sync.ts` only forgets the cached size), so a pane this phone sized stays at the
     * phone's grid until the Mac takes size control or this phone disconnects. Only Chat shown
     * FIRST leaves the Mac's pane untouched. A Text view opened over Chat (Find…, Select text)
     * reads with `pane-capture` and needs no terminal either, so it mounts none.
     */
    const slotRef = useRef<string | null>(null);
    const slotEligible = remoteHost === null && inSession && props.workspace !== null && !chatPlace;
    const heldStillOpen = slotRef.current !== null && panes.some((pane) => pane.id === slotRef.current);
    const slotPaneID = !slotEligible ? null : view.mode === 'layout' && heldStillOpen ? slotRef.current : (shownPane?.id ?? null);
    slotRef.current = slotPaneID;
    const paneSlot = <div ref={mountPaneSlot} className="absolute inset-0" data-testid={`phone-pane-slot-${slotPaneID ?? ''}`} />;

    /** What the grid draws for a pane: the slot's empty host for the shown one, the body for the rest. */
    const renderPane = useCallback<RenderPane>(
        (paneID, frame, focused, renderState) => (paneID === slotPaneID ? paneSlot : paneBody(paneID, frame, focused, renderState)),
        // `paneSlot` is one element with a stable ref callback; it is rebuilt on every render like
        // the rest of the tree and carries no state of its own.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [paneBody, slotPaneID, mountPaneSlot]
    );

    /**
     * The pane the key bar aims at: the shown pane, or the grid's focused one on the origin, and
     * NOTHING on a root, where no pane is on screen at all.
     */
    const keyBarPaneID = !inSession ? null : view.mode === 'pane' || remoteHost !== null ? shownPaneID : props.focusedPaneID;
    const keyBarPane = keyBarPaneID === null ? null : (panes.find((pane) => pane.id === keyBarPaneID) ?? null);
    /*
     * C9's `reserve` holds the bar's 45 px across a pane switch so the incoming terminal attaches
     * at the grid it will keep (owner device round 9: "garbage symbols flash into a pane when
     * swapping"). It is asked of a pane with a TERMINAL, which is `shell` OR a content pane hosting
     * `$EDITOR` (CONT-081) - the same test `App.tsx`'s `terminalCandidates` uses.
     */
    const keyBarReserve = keyBarPane !== null && (keyBarPane.type === 'shell' || keyBarPane.externalEditorCommand !== null);

    /** The home directory paths are abbreviated against: the host on screen's own. */
    const screenHome = onScreenHost === null ? props.homeDirectory : onScreenHost.runtime.store.getState().daemon.state.homeDirectory;
    /*
     * What the pane is called, by `naming.ts` (DESIGN.md §2.4, "Words, not paths"), as the Inbox,
     * Workspaces, the switcher and Search call it: its name, and for an agent the task it set as its
     * terminal title. The header says both ("Claude · Fix the flaky tests"); everything that only
     * needs the name (Back's label, the pane's actions, Rename) takes the name.
     */
    const shownName = shownPane === null ? null : phonePaneName(shownPane, screenHome);
    const paneTitle = shownName?.name ?? null;
    const paneHeading = shownName === null ? null : shownName.task === null ? shownName.name : `${shownName.name} · ${shownName.task}`;
    const workspaceLabel = workspace?.name ?? (props.ready ? 'No workspace' : 'Kelpi');
    // `keyboard.ts`: a keyboard that shrinks the WINDOW takes the toolbar with it, unless a sheet is
    // up (the sheet is what the keyboard is for, and the layout under it holds still).
    const windowKeyboard = useWindowKeyboard(props.formFactorWindow ?? defaultFormFactorWindow(), true);
    const keyboardUp = windowKeyboard && sheet === null;
    // Device round 1: any software keyboard, the window's (Android) or an inset over it (iOS).
    const softKeyboard = useSoftKeyboardUp(props.formFactorWindow ?? defaultFormFactorWindow(), windowKeyboard);

    /*
     * How much of the window is under the content box (the dock, the toolbar and the home
     * indicator's inset), for the key bar to leave out of the keyboard's padding (`PhoneKeyBar`'s
     * `belowPx`). Measured after layout, and only written when it changes.
     */
    const shellRef = useRef<HTMLDivElement | null>(null);
    const [belowPx, setBelowPx] = useState(0);
    useLayoutEffect(() => {
        const shell = shellRef.current;
        const content = contentRef.current;
        if (shell === null || content === null) return;
        const below = Math.max(0, Math.round(shell.getBoundingClientRect().bottom - content.getBoundingClientRect().bottom));
        if (below !== belowPx) setBelowPx(below);
    });

    // ── moving around ───────────────────────────────────────────────────────────────

    /*
     * B2 - the pane whose composer takes the focus as its session opens (`PhoneDock`'s
     * `autoFocusComposer`): the Inbox card's "Reply to Claude" opens the session this way. Keyed by
     * host and pane, because the session shows the daemon's focused pane and the focus arrives a
     * moment after the open; spent by the dock once it has offered the focus, and forgotten on any
     * other open and on the way back to a root.
     */
    const [composerFocusFor, setComposerFocusFor] = useState<string | null>(null);

    /** Open a workspace on any host and show one of its panes there. */
    const openPane = useCallback(
        (hostKey: string, workspaceID: string, paneID: string, options: PhoneOpenPaneOptions = {}): void => {
            const host = hosts.find((entry) => entry.key === hostKey);
            if (host === undefined) return;
            setComposerFocusFor(options.autoFocusComposer === true ? `${hostKey}/${paneID}` : null);
            // "Reply to Claude" asks for the composer: a pane left in raw mode comes back to it.
            if (options.autoFocusComposer === true) writeTypingMode(typingModeKey(hostKey, paneID), 'compose');
            onSelectWorkspace({ host: hostKey, workspaceID }, options);
            host.runtime.focusPane(workspaceID, paneID);
        },
        [hosts, onSelectWorkspace]
    );
    /*
     * Photos shared to Kelpi from another app (CHAT-VIEW.md §5.5, Android's share sheet): the
     * service worker kept them, and "Attach to…" asks which agent pane they go to
     * (`attach/use-share.ts`). The agent pane on screen is noted as the last one opened.
     */
    const share = usePhoneShare({
        fleet,
        hosts,
        ready: props.ready,
        shownAgentPane: inSession && view.mode === 'pane' && shownPane !== null && shownPane.type === 'shell' && attachableAgent(composerAgent(shownPane.agentKind)) ? placePaneKey : null,
        openSheet: () => openSheet('attach-to'),
        closeSheet,
        openPane
    });
    /**
     * An Inbox item's pane. `{ autoFocusComposer: true }` (the Finished card's "Reply to Claude", a
     * "No, tell Claude…") opens the session with its composer focused, through `openPane` above.
     */
    const openItem = useCallback(
        (item: PhoneAttentionItem, options?: PhoneOpenPaneOptions): void => openPane(item.hostKey, item.workspaceID, item.paneID, options),
        [openPane]
    );

    // ── push (agent-lifecycle.md §7.8) ──────────────────────────────────────────────

    /*
     * This phone's push subscription, registered with every host (`push-hosts.ts`), and a tap on
     * a notification opening its pane. `pwa/push.ts` owns the device; a desktop never mounts it.
     */
    const pushState = usePushDeviceState(push);
    const pushStatuses = usePushHosts(hosts, push);
    useHostsDocumentVisibility(hosts);
    useEffect(() => {
        void push.refresh();
        // Coming back from the phone's own Settings, where a blocked permission is changed.
        const onVisible = (): void => {
            if (document.visibilityState === 'visible') void push.refresh();
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => document.removeEventListener('visibilitychange', onVisible);
    }, [push]);

    /*
     * Where a tapped notification goes: the fragment a fresh window opened on (read once, then
     * taken off the address), the message the worker posts to a window already open, or the tap
     * the worker wrote down, taken on load and on coming back on screen (on iOS a cold start gets
     * neither of the others). It waits for its host to be dialled and its workspace to arrive,
     * which on a cold start is a while, then lands on the pane's session with the Inbox beneath it.
     */
    const [pendingOpen, setPendingOpen] = useState<PushOpenTarget | null>(() => readPushOpenHash(globalThis.location?.hash ?? ''));
    useEffect(() => {
        const loc = globalThis.location;
        if (loc === undefined || readPushOpenHash(loc.hash) === null) return;
        try {
            window.history.replaceState(window.history.state, '', `${loc.pathname}${loc.search}`);
        } catch {
            // The fragment stays; it is read only on this mount.
        }
    }, []);
    useEffect(() => {
        const container = (globalThis as { navigator?: Navigator }).navigator?.serviceWorker;
        if (container === undefined) return;
        const onMessage = (event: MessageEvent): void => {
            const target = readPushOpenMessage(event.data);
            if (target === null) return;
            setPendingOpen(target);
            // The same tap, written down: taken now so a later look does not open it again.
            void takePushOpenRecord();
        };
        container.addEventListener('message', onMessage);
        return () => container.removeEventListener('message', onMessage);
    }, []);
    useEffect(() => {
        let live = true;
        const take = (): void => {
            if (document.visibilityState === 'hidden') return;
            void takePushOpenRecord().then((target) => {
                if (live && target !== null) setPendingOpen(target);
            });
        };
        take();
        document.addEventListener('visibilitychange', take);
        return () => {
            live = false;
            document.removeEventListener('visibilitychange', take);
        };
    }, []);
    // A target that never opens (its workspace closed since the push, its host gone) is given up on.
    useEffect(() => {
        if (pendingOpen === null) return;
        const timer = setTimeout(() => setPendingOpen(null), 20_000);
        return () => clearTimeout(timer);
    }, [pendingOpen]);
    useEffect(() => {
        if (pendingOpen === null) return;
        // The origin's configured peers are only known from its welcome; until then an unknown
        // host may be one of them.
        if (props.ready && !knownHostKeys.has(pendingOpen.host)) {
            setPendingOpen(null);
            return;
        }
        // Not dialled yet: the host list changes when it is, and this runs again.
        const host = hosts.find((entry) => entry.key === pendingOpen.host);
        if (host === undefined) return;
        const target = pendingOpen;
        const hostStore = host.runtime.store;
        const tryOpen = (): boolean => {
            if (!hostStore.getState().daemon.state.workspaces.some((entry) => entry.id === target.workspaceID)) return false;
            setPendingOpen(null);
            openPane(target.host, target.workspaceID, target.paneID, { fromPush: true });
            return true;
        };
        if (tryOpen()) return;
        const unsubscribe = hostStore.subscribe(() => {
            if (tryOpen()) unsubscribe();
        });
        return unsubscribe;
    }, [pendingOpen, props.ready, hosts, knownHostKeys, openPane]);

    /*
     * The pane on screen acknowledges its notification (§7.5 removal, as `bridge.ts` `focusPane`
     * does for the in-page ones): the banner a push left in the notification centre goes.
     */
    const pushShownHost = inSession ? (onScreenHost?.key ?? null) : null;
    useEffect(() => {
        if (pushShownHost === null || shownPaneID === null || pushState.availability !== 'available') return;
        const close = (): void => {
            if (document.visibilityState === 'hidden') return;
            void push.closeNotifications((data) => data.host === pushShownHost && data.paneID === shownPaneID);
        };
        close();
        document.addEventListener('visibilitychange', close);
        return () => document.removeEventListener('visibilitychange', close);
    }, [push, pushShownHost, shownPaneID, pushState.availability]);

    const retryHost = useCallback(
        (hostKey: string): void => {
            hosts.find((host) => host.key === hostKey)?.runtime.connect();
        },
        [hosts]
    );

    /** The panes of the tab on screen, in layout order (the layout header's count). */
    const paneOrder = useMemo(() => (workspace === null ? [] : layoutPaneOrder(workspace)), [workspace]);

    /*
     * Search and New: ONE callback each, from the bottom bar, the switcher's field and anywhere
     * else that offers them. Both open inside the tap (`flushSync`): the sheet's field is focused
     * in that commit, and iOS raises the keyboard only for a focus inside the user's gesture.
     */
    const openSearch = useCallback((): void => flushSync(() => openSheet('search')), [openSheet]);
    const openNew = useCallback((): void => openCreate({ kind: 'agent' }), [openCreate]);

    /*
     * What Search's rows do (`search/`). A place on another tab of its workspace asks its host to
     * show that tab first; an action is one of the phone's own verbs. The session on screen is
     * remembered as a recent place as it is shown (`search/recents.ts`).
     */
    const searchSession = useMemo(
        () =>
            !inSession || workspace === null || onScreenHost === null
                ? null
                : { hostKey: onScreenHost.key, workspaceID: workspace.id, workspaceName: workspace.name, paneID: shownPane?.id ?? null, paneTitle },
        [inSession, workspace, onScreenHost, shownPane?.id, paneTitle]
    );
    useRememberRecentPlace(
        searchSession === null
            ? null
            : { host: searchSession.hostKey, workspaceID: searchSession.workspaceID, paneID: searchSession.paneID, workspaceName: searchSession.workspaceName, paneTitle: searchSession.paneTitle },
        props.hostStorage
    );
    const searchAgentName = AGENT_DISPLAY_NAMES[defaultAgentKind(props.state.settings.value.general.newWorkspaceAgent)];
    const openSearchPlace = useCallback(
        (target: PhoneSearchPlace): void => {
            const host = hosts.find((entry) => entry.key === target.hostKey);
            if (host === undefined) return;
            closeSheet();
            if (target.tabID !== null) {
                void host.runtime.commands.raw({ command: 'workspace-tab-select', workspace_id: target.workspaceID, tab_id: target.tabID }).catch(() => undefined);
            }
            if (target.paneID === null) onSelectWorkspace({ host: target.hostKey, workspaceID: target.workspaceID });
            else openPane(target.hostKey, target.workspaceID, target.paneID);
        },
        [hosts, closeSheet, onSelectWorkspace, openPane]
    );
    const openSearchHost = useCallback(
        (hostKey: string): void => {
            const reading = fleet.find((entry) => entry.host.key === hostKey);
            if (reading !== undefined && reading.connection !== 'connected') retryHost(hostKey);
            view.selectRoot('workspaces');
        },
        [fleet, retryHost, view]
    );
    const runSearchAction = useCallback(
        (action: PhoneSearchAction): void => {
            switch (action.action) {
                case 'new-agent-here':
                case 'new-agent-in':
                    openCreate({ kind: 'agent', workspace: action.workspace === undefined ? null : { hostKey: action.workspace.hostKey, workspaceID: action.workspace.workspaceID } });
                    return;
                case 'new-agent':
                    openCreate({ kind: 'agent' });
                    return;
                case 'new-terminal':
                    if (inSession && workspace !== null) newPane('terminal');
                    else openCreate({ kind: 'terminal' });
                    return;
                case 'new-workspace':
                    openNewWorkspace(null);
                    return;
                case 'show-layout':
                    view.showLayout();
                    return;
                case 'rename-pane':
                    openSheet('rename');
                    return;
                case 'close-pane':
                    // The pane the row named, which may no longer be the one on screen.
                    closeSheet();
                    if (action.paneID !== undefined) verbs.closePane(action.paneID);
                    return;
                case 'settings':
                    view.openSettings();
                    return;
                case 'add-host':
                    openSheet('host');
                    return;
                case 'notifications':
                    // B5 folded the Notifications sheet into Settings.
                    view.openSettings();
                    return;
            }
        },
        [openCreate, inSession, workspace, newPane, openNewWorkspace, view, openSheet, closeSheet, shownPane, verbs]
    );

    // ── the session's pane: its status, its prompt, what Next goes to ───────────────

    const sessionHostKey = onScreenHost?.key ?? ORIGIN_HOST_KEY;
    const shownWaiting = shownPane !== null && shownPane.status === 'waitingForInput' && workspace !== null && !workspace.muted;
    const shownKey = shownWaiting && shownPane !== null ? `${sessionHostKey}/${shownPane.id}` : null;
    /*
     * B2 - the prompt is read for the shown pane whenever it waits, muted or not. Muting quiets
     * the Inbox, Next and the badge (they read `shownKey`), but a muted agent's permission menu is
     * still a menu, and the dock needs to know it is there before it lets the composer send.
     */
    const dockKey = shownPane !== null && shownPane.status === 'waitingForInput' && workspace !== null && inSession ? `${sessionHostKey}/${shownPane.id}` : null;
    dockPromptKey.current = dockKey;
    const replyTarget = useMemo(
        () => (dockKey !== null && shownPane !== null && onScreenHost !== null ? { key: dockKey, runtime: onScreenHost.runtime, paneID: shownPane.id } : null),
        [dockKey, shownPane?.id, onScreenHost]
    );
    // Read once per wait and shared by the header (which names the wait from it) and the dock.
    const prompt = useWaitingPrompt(replyTarget);
    // The Inbox's kind for this wait when it has one (an error, a permission the agent's event
    // named), so the header and the card never disagree; the screen's reading otherwise.
    const shownItem = shownKey === null ? undefined : attention.waiting.find((item) => item.key === shownKey && item.resolved);
    const statusKind = shownItem?.kind ?? (shownPane === null ? 'idle' : paneStatusKind(shownPane, prompt, workspace?.muted ?? false));

    /*
     * Device round 3 - the Text view is on while the stack holds it for the pane on screen. It names
     * the pane it reads, so showing any other pane (the switcher, a pill flip, a pane closed under
     * it, the desktop moving focus) is the terminal at once, and the entry is let go so Back does not
     * land on a view that is gone. A pane that is missing for a moment (a snapshot on a reconnect)
     * keeps it.
     */
    const shownPaneKey = placePaneKey;
    const textOn = textShown;
    const sessionViewMode = chatOn ? 'chat' : textOn ? 'text' : 'terminal';
    const textPane = view.textPane;
    const closeText = view.closeText;
    useEffect(() => {
        if (textPane !== null && shownPaneKey !== null && textPane !== shownPaneKey) closeText();
    }, [textPane, shownPaneKey, closeText]);

    /*
     * B2 - a field in the session's chrome has the keyboard: the composer (`PhoneDock`), or the
     * Text view's Find. While it does, the toolbar steps aside, the terminal's key bar goes (its keys
     * would type into a pane the person is not typing into), and `PhoneKeyboardSpacer` takes the
     * keyboard's height under the dock so the field rides the keyboard. The key bar's own keyboard
     * rule (`PhoneKeyBar`: pad the content row by the part of the keyboard above the chrome) is
     * for the TERMINAL's keyboard, and it is not mounted to fight this one.
     *
     * Device round 1: the toolbar steps aside (and the spacer comes) only while a software keyboard
     * is actually UP (`chromeKeyboard`), and a field whose keyboard went away is let go. Android's
     * back puts the keyboard away and leaves the field focused; the toolbar stayed hidden behind a
     * focus nobody could see, with the accessory keys and the field alone on screen. Now the field
     * is blurred as its keyboard goes, the session is back to its normal layout, and the next back
     * is an ordinary back (the sheet, then the session).
     */
    const [composerFocused, setComposerFocused] = useState(false);
    const [viewInputFocused, setViewInputFocused] = useState(false);
    const chromeInputFocused = inSession && view.mode === 'pane' && (composerFocused || viewInputFocused);
    const chromeKeyboard = chromeInputFocused && softKeyboard;
    const sessionRef = useRef<HTMLDivElement | null>(null);
    // Whether a keyboard has been up during this field's focus: only its going away lets the field go
    // (a field focused with no keyboard yet, or a hardware keyboard's, is left alone).
    const chromeKeyboardSeen = useRef(false);
    useEffect(() => {
        if (!chromeInputFocused) {
            chromeKeyboardSeen.current = false;
            return;
        }
        if (softKeyboard) {
            chromeKeyboardSeen.current = true;
            return;
        }
        if (!chromeKeyboardSeen.current) return;
        chromeKeyboardSeen.current = false;
        const active = document.activeElement;
        if (active instanceof HTMLElement && sessionRef.current?.contains(active) === true) active.blur();
        // A field that is gone or inert loses its focus without a blur; say so either way.
        setComposerFocused(false);
        setViewInputFocused(false);
    }, [chromeInputFocused, softKeyboard]);
    useEffect(() => {
        if (!inSession) setComposerFocusFor(null);
    }, [inSession]);
    const composerAutoFocusDone = useCallback((): void => setComposerFocusFor(null), []);

    /*
     * B2 - the wide-pane banner (DESIGN.md 4.3): the shown pane mirroring another client's grid
     * with cells cut off, on its own host's size control. Terminal view only: Text reflows.
     */
    const terminalView = inSession && view.mode === 'pane' && !textOn && !chatOn && shownPane !== null;
    const mirror = usePaneMirror(onScreenHost?.runtime ?? props.runtime, shownPane?.id ?? null, terminalView);

    /*
     * Device round 1, "Composer only, Keys toggle" (`session/typing-mode.ts`). Every terminal pane
     * in the one-pane session is typed into through its composer (COMPOSE): a tap on the terminal
     * only scrolls, selects, or clicks in a TUI, and never raises the keyboard (the content box's
     * `data-phone-typing`, read by `TerminalPane`). The composer's ⌨ (or the tray's Keys) is RAW
     * mode: the composer goes, the key bar comes with Done, and the caret goes to the engine inside
     * the tap. Remembered per pane on this phone. The Text view is always compose (it has no
     * terminal to type into); the layout grid has no composer and no mode.
     */
    const composerOnScreen = composerOn;
    const rawMode = rawOn;
    const typingAttr = composerOnScreen && !chatPlace ? (rawMode ? 'raw' : 'compose') : undefined;

    /*
     * When the key bar is drawn (Settings ▸ Terminal on this phone, stored on the phone). With the
     * composer on screen: Auto draws it in raw mode only; Always also in compose mode, above the
     * composer, with the keyboard down (a composer with the keyboard unmounts it, B2); Never never.
     * With no composer (the layout grid, a content pane hosting `$EDITOR`) Auto and Always draw it,
     * today's rule. Raw mode's bar ends with Done after Enter, its keyboard toggle (Hide, Show)
     * kept at the middle's end; compose mode's has no toggle, since ⌨ is the way into raw typing.
     */
    const keyBarMode = usePhoneKeyBarMode();
    // Chat has no terminal to type into (C6): no bar, and no room held for one.
    const keyBarShow: PhoneKeyBarShow = keyBarMode === 'never' || chatPlace ? 'never' : !composerOnScreen || rawMode || keyBarMode === 'always' ? 'always' : 'never';
    /*
     * Into raw mode, from the composer's ⌨ or the tray's Keys: the Terminal view comes back first
     * when the Text view is on (a hidden terminal cannot take the caret), the mode is committed in
     * the same tap (so the engine's opening rule reads `raw`), and the caret goes to the engine, so
     * iOS raises the keyboard inside the gesture.
     */
    const keysPaneID = shownPane?.id ?? null;
    /*
     * T8 - from Chat there is no engine to take the caret inside the tap (C6 mounts none), so the
     * keyboard proxy (`session/keyboard-proxy.tsx`) takes it, which is what lets iOS raise the
     * keyboard, and hands it to the engine as soon as the pane's renderer is up.
     */
    const keyboardProxy = useKeyboardProxy();
    const enterRawMode = useCallback((): void => {
        if (keysPaneID === null) return;
        flushSync(() => {
            if (textOn) closeText();
            setTypingMode('raw');
            setComposerFocused(false);
        });
        keyboardProxy.raise(keysPaneID);
    }, [keysPaneID, textOn, closeText, setTypingMode, keyboardProxy]);
    /** Done: the engine lets go (the keyboard goes down with it) and the composer is back. */
    const exitRawMode = useCallback((): void => {
        keyboardProxy.cancel();
        if (keysPaneID !== null) paneHandle(keysPaneID)?.hideKeyboard();
        setTypingMode('compose');
    }, [keysPaneID, setTypingMode, keyboardProxy]);
    /*
     * Phase 2 - the header's toggle: the place is remembered for the agent kind (C1), raw keys end
     * (Chat has nothing to type into: the composer is the way to type there), and a Text view over
     * the old place closes. "Watch in Terminal" (C8) shows the terminal for this visit only.
     */
    const choosePlace = useCallback(
        (next: PhoneSessionPlace): void => {
            setPlaceOverride(null);
            setRememberedPlace(next);
            if (textOn) closeText();
            if (next === 'chat' && rawMode) exitRawMode();
        },
        [setRememberedPlace, textOn, closeText, rawMode, exitRawMode]
    );
    const watchInTerminal = useCallback((): void => {
        if (shownPaneKey !== null) setPlaceOverride({ pane: shownPaneKey, place: 'terminal' });
    }, [shownPaneKey]);
    const lightboxPane = view.lightboxPane;
    const closeLightbox = view.closeLightbox;
    // The image viewer belongs to the chat that opened it (the pane's, or one of its subagents'):
    // another pane, or no Chat, lets it go.
    useEffect(() => {
        if (lightboxPane === null || shownPaneKey === null) return;
        if ((lightboxPane !== shownPaneKey && !lightboxPane.startsWith(`${shownPaneKey}#`)) || !chatOn) closeLightbox();
    }, [lightboxPane, shownPaneKey, chatOn, closeLightbox]);
    const openLightbox = view.openLightbox;
    const chatOpenLightbox = useCallback((): void => {
        if (shownPaneKey !== null) openLightbox(shownPaneKey);
    }, [openLightbox, shownPaneKey]);
    /*
     * T8 - a subagent's chat (§5.2 "Subagents"), pushed over the pane's Chat by its Agent row, one
     * level of the stack so Back returns to the chat where it was. It belongs to the pane's Chat:
     * another pane, or leaving Chat, lets every subagent chat go.
     */
    const chatThread = view.chatThread;
    const closeChatThreads = view.closeChatThreads;
    useEffect(() => {
        if (chatThread === null || shownPaneKey === null) return;
        if (chatThread.pane !== shownPaneKey || !chatOn) closeChatThreads();
    }, [chatThread, shownPaneKey, chatOn, closeChatThreads]);
    const openChatThread = view.openChatThread;
    const chatOpenSubagent = useCallback(
        (item: ToolItem): void => {
            const thread = subagentThread(item);
            if (shownPaneKey !== null && thread !== null) openChatThread(shownPaneKey, thread, item.id);
        },
        [openChatThread, shownPaneKey]
    );
    const chatActions = useMemo(() => ({ onOpenSubagent: chatOpenSubagent }), [chatOpenSubagent]);
    const threadChatKey = chatThread === null ? null : chatThreadKey(chatThread.pane, chatThread.thread);
    const threadOpenLightbox = useCallback((): void => {
        if (threadChatKey !== null) openLightbox(threadChatKey);
    }, [openLightbox, threadChatKey]);
    /*
     * T6 - the file viewer: like the image viewer it belongs to the chat that opened it, the pane's
     * (`host/pane`) or a subagent's (`host/pane#thread`), and goes with it. Opened over a subagent's
     * chat it sits above that chat in the stack, so Back lands on the subagent's chat.
     */
    const viewerPane = view.viewerPane;
    const closeViewer = view.closeViewer;
    useEffect(() => {
        if (viewerPane === null || shownPaneKey === null) return;
        if ((viewerPane !== shownPaneKey && !viewerPane.startsWith(`${shownPaneKey}#`)) || !chatOn) closeViewer();
    }, [viewerPane, shownPaneKey, chatOn, closeViewer]);
    const openViewer = view.openViewer;
    const chatOpenViewer = useCallback((): void => {
        if (shownPaneKey !== null) openViewer(shownPaneKey);
    }, [openViewer, shownPaneKey]);
    const threadOpenViewer = useCallback((): void => {
        if (threadChatKey !== null) openViewer(threadChatKey);
    }, [openViewer, threadChatKey]);
    /** How far the prompt tray rises over the content box: Chat keeps that much room at its end (§5.4). */
    const [trayCover, setTrayCover] = useState(0);
    /*
     * §5.4 (C2): a message sent from the dock while Chat shows is a bubble on the chat's end at
     * once (`chat/sends.ts`), until the transcript's own prompt takes its place.
     */
    const chatSendIDs = useRef(new Map<number, { readonly pane: string; readonly bubble: number }>());
    const onSendStart = useCallback(
        (send: PhoneComposerSending): void => {
            if (!chatOn || shownPaneKey === null) return;
            chatSendIDs.current.set(send.id, { pane: shownPaneKey, bubble: beginChatSend(shownPaneKey, send.text, send.photos, send.files) });
        },
        [chatOn, shownPaneKey]
    );
    const onSendSettled = useCallback((send: PhoneComposerSending, ok: boolean): void => {
        const held = chatSendIDs.current.get(send.id);
        if (held === undefined) return;
        chatSendIDs.current.delete(send.id);
        settleChatSend(held.pane, held.bubble, ok);
    }, []);
    /*
     * The transcript's title in the header while Chat shows (the mockups: "Claude · Round grazing
     * days down"): what the chat says it is, else what this page last read for the pane, else the
     * pane's own heading. Terminal keeps the pane's heading, whose task is the terminal's own title.
     */
    const [chatTitle, setChatTitle] = useState<{ readonly pane: string; readonly title: string | null } | null>(null);
    const onChatTitle = useCallback(
        (title: string | null): void => {
            if (shownPaneKey === null) return;
            setChatTitle((current) => (current !== null && current.pane === shownPaneKey && current.title === title ? current : { pane: shownPaneKey, title }));
        },
        [shownPaneKey]
    );
    const transcriptTitle = !chatOn || shownPaneKey === null ? null : chatTitle !== null && chatTitle.pane === shownPaneKey ? chatTitle.title : (cachedChatFeed(shownPaneKey)?.title ?? null);
    const sessionHeading = shownName !== null && transcriptTitle !== null && transcriptTitle.trim().length > 0 ? `${shownName.name} · ${transcriptTitle.trim()}` : paneHeading;
    const chatTransportFactory = props.chatLab?.transport ?? props.chatTransport;
    // T6: the file viewer speaks to the pane's own host too (`viewer/viewer-host.ts`); the chat lab
    // has no daemon, so no files.
    const chatFiles = useMemo<ViewerHost | null>(
        () => (onScreenHost === null || chatAgent === null || props.chatLab !== undefined ? null : viewerHostFor(onScreenHost.runtime)),
        [onScreenHost, chatAgent, props.chatLab]
    );
    const chatTransport = useMemo<ChatTransport | null>(
        () => (onScreenHost === null || chatAgent === null ? null : (chatTransportFactory?.(onScreenHost) ?? chatTransportFor(onScreenHost.runtime))),
        [onScreenHost, chatAgent, chatTransportFactory]
    );

    /*
     * The terminal's own way in (the owner, 2026-12-01, asked what a tap should do in the text box
     * mode: "Switch to raw keys"). A plain tap on the terminal raises `PHONE_TYPING_REQUEST_EVENT`
     * on itself (`terminal/phone-typing.ts`), and it is answered here exactly as ⌨ and Done are.
     * The event is dispatched synchronously from the tap's `touchend`, so `enterRawMode`'s focus
     * lands inside the gesture, which is what raises the keyboard. Scrolls, flings and the touch
     * that stops one, long presses, double taps, the pinch and a click to a TUI that asked for the
     * mouse never raise it. Read through refs: the listener is bound once per content box.
     */
    const typingRequests = useRef({ composerOnScreen, enterRawMode, exitRawMode });
    useLayoutEffect(() => {
        typingRequests.current = { composerOnScreen, enterRawMode, exitRawMode };
    });
    useEffect(() => {
        const content = contentRef.current;
        if (content === null) return;
        const onRequest = (event: Event): void => {
            const latest = typingRequests.current;
            if (!latest.composerOnScreen || !(event instanceof CustomEvent)) return;
            const mode = (event.detail as PhoneTypingRequestDetail | null)?.mode;
            if (mode !== 'raw' && mode !== 'compose') return;
            event.preventDefault();
            if (mode === 'raw') latest.enterRawMode();
            else latest.exitRawMode();
        };
        content.addEventListener(PHONE_TYPING_REQUEST_EVENT, onRequest);
        return () => content.removeEventListener(PHONE_TYPING_REQUEST_EVENT, onRequest);
    }, [inSession]);
    /*
     * Raw mode with the keyboard put away (Android's back, or the bar's Hide) stays raw: the key bar
     * stays, so a menu can still be answered with arrows and Enter, and a tap on the terminal raises
     * the keyboard again (`TerminalPane` lets go of a caret the textarea kept and takes it back in
     * the tap). A scroll never does: the touch that stops a fling is no tap (`touch-scroll.ts`).
     */

    /*
     * Next: straight to the next waiting pane, oldest wait first, from wherever this one sits in
     * that order (so a run of Nexts walks the whole list rather than bouncing between the two
     * oldest). Its count is everything else that waits.
     */
    const ordered = useMemo(
        () =>
            attention.waiting
                .map((item, at) => ({ item, at, since: waitingSince(item.key) ?? Number.POSITIVE_INFINITY }))
                .sort((a, b) => a.since - b.since || a.at - b.at)
                .map((entry) => entry.item),
        [attention.waiting]
    );
    const nextCount = ordered.filter((item) => item.key !== shownKey).length;
    const goNext = useCallback((): void => {
        const at = ordered.findIndex((item) => item.key === shownKey);
        const next = at < 0 ? ordered[0] : ordered[(at + 1) % ordered.length];
        if (next === undefined || next.key === shownKey) {
            view.selectRoot('inbox');
            return;
        }
        openPane(next.hostKey, next.workspaceID, next.paneID);
    }, [ordered, shownKey, view, openPane]);

    /*
     * Device round 1: the pill's swipe flips between this host's workspaces in sidebar order
     * (`sidebarWorkspaceOrder`: groups and nested children flattened as the desktop sidebar shows
     * them), and opens the one it reaches exactly as its row in the list would. The toolbar shows
     * where it lands ("paddock › web: map page", "3 of 7", what it is doing) as the finger moves.
     */
    const flip = useMemo<PhoneWorkspaceFlip | null>(() => {
        if (workspace === null || onScreenHost === null) return null;
        const order = sidebarWorkspaceOrder(hostState);
        const at = order.indexOf(workspace.id);
        if (at < 0) return null;
        const reachable = fleet.find((entry) => entry.host.key === onScreenHost.key)?.connection === 'connected';
        const target = (index: number): PhoneFlipTarget | null => {
            const id = order[index];
            const candidate = id === undefined ? undefined : hostState.workspaces.find((entry) => entry.id === id);
            if (candidate === undefined) return null;
            const groupID = groupIDForWorkspace(hostState, candidate.id);
            const kind = workspaceRowKind(attention, onScreenHost.key, candidate, reachable);
            const lastActive = kind === 'idle' ? workspaceLastActive(candidate) : null;
            return {
                workspaceID: candidate.id,
                name: candidate.name,
                group: groupID === null ? null : (hostState.groups.find((group) => group.id === groupID)?.name ?? null),
                position: index + 1,
                kind,
                word: kind === 'idle' ? (lastActive === null ? 'idle' : sinceWords(lastActive, Date.now())) : kindWord(kind)
            };
        };
        return { position: at + 1, count: order.length, previous: target(at - 1), next: target(at + 1) };
    }, [workspace, onScreenHost, hostState, fleet, attention]);
    const flipTo = useCallback(
        (workspaceID: string): void => {
            if (onScreenHost !== null) onSelectWorkspace({ host: onScreenHost.key, workspaceID });
        },
        [onScreenHost, onSelectWorkspace]
    );
    /*
     * Show a pane of the workspace on screen, selecting its tab first when that tab is not the one
     * on screen: the Panes popover's tiles and the header's swipe take this one path (and Search's
     * and the Inbox's rows take `openPane`, which comes to the same focus).
     */
    const showPaneHere = useCallback(
        (paneID: string, tabID: string | null): void => {
            if (tabID !== null) tabActions.selectTab(tabID);
            verbs.focusPane(paneID);
        },
        [tabActions, verbs]
    );

    /*
     * The Panes design's header swipe (2026-12-11), the pill's twin one level down: a sideways
     * swipe on the header steps to the previous or next pane of this workspace, tabs in their
     * order and each tab's panes in layout order (`session/workspace-panes.ts`), and a step into
     * another tab selects that tab. None in the layout grid, which shows every pane at once.
     */
    const paneStep = useMemo<PhonePaneStep | null>(() => {
        if (workspace === null || onScreenHost === null || shownPaneID === null || view.mode !== 'pane') return null;
        const order = workspacePanesInOrder(workspace, tabViews);
        const at = order.findIndex((entry) => entry.pane.id === shownPaneID);
        if (at < 0) return null;
        const severalTabs = tabViews.length > 1;
        const home = onScreenHost.runtime.store.getState().daemon.state.homeDirectory;
        const now = Date.now();
        const target = (index: number): PhonePaneStepTarget | null => {
            const entry = order[index];
            if (entry === undefined) return null;
            const kind = workspacePaneKind(attention, onScreenHost.key, entry.pane, workspace.muted);
            return {
                paneID: entry.pane.id,
                tabID: entry.tab.active ? null : entry.tab.id,
                tab: severalTabs ? entry.tab.title : null,
                name: phonePaneName(entry.pane, home).name,
                position: index + 1,
                kind,
                word: workspacePaneWord(kind, entry.pane, now)
            };
        };
        return { position: at + 1, count: order.length, previous: target(at - 1), next: target(at + 1) };
    }, [workspace, onScreenHost, shownPaneID, view.mode, tabViews, attention]);
    const stepTo = useCallback((target: PhonePaneStepTarget): void => showPaneHere(target.paneID, target.tabID), [showPaneHere]);

    /** The Panes button: every pane here, and how many others need the person (its dot). */
    const panesCount = useMemo(() => (workspace === null ? 0 : workspacePanesInOrder(workspace, tabViews).length), [workspace, tabViews]);
    const panesNeedYou = workspace === null || onScreenHost === null ? 0 : needsYouElsewhere(attention, onScreenHost.key, workspace.id, shownPaneID).size;

    /** The pill's group: its name and colour, or none for a workspace in no group. */
    const pillGroup = useMemo(() => {
        if (workspace === null) return null;
        const groupID = groupIDForWorkspace(hostState, workspace.id);
        const group = groupID === null ? undefined : hostState.groups.find((entry) => entry.id === groupID);
        return group === undefined ? null : { name: group.name, color: groupColor(group, props.bucket) };
    }, [workspace, hostState, props.bucket]);

    /*
     * The pill's long press: the workspace's actions in a card over the toolbar, the same rows the
     * list's long press offers less Open (`workspaces/workspace-actions.ts`), over this host.
     */
    const onScreenReading = onScreenHost === null ? undefined : fleet.find((entry) => entry.host.key === onScreenHost.key);
    const cardItems = useMemo(() => {
        if (workspace === null || onScreenHost === null || onScreenReading === undefined) return [];
        const hostKey = onScreenHost.key;
        const workspaceID = workspace.id;
        return workspaceActionItems({
            reading: onScreenReading,
            workspace,
            onNewAgent: () => openCreate({ kind: 'agent', workspace: { hostKey, workspaceID } }),
            onRename: () => openSheet(WORKSPACE_RENAME_SHEET as Sheet),
            onDelete: () => openDeleteWorkspace(hostKey, workspaceID)
        });
    }, [workspace, onScreenHost, onScreenReading, openCreate, openSheet, openDeleteWorkspace]);
    const cardSubtitle =
        workspace === null ? '' : [workspaceDetail(workspace), fleet.length > 1 ? (onScreenHost?.name ?? null) : null].filter((part): part is string => part !== null && part.length > 0).join(' · ');

    // ── render ──────────────────────────────────────────────────────────────────────

    let content: ReactNode = null;
    if (!inSession) {
        content = null;
    } else if (view.remote !== null && remoteHost === null) {
        // The remembered host is real but its runtime is one effect away (see `knownHostKeys`).
        content = (
            <div className="flex h-full items-center justify-center text-[13px]" data-testid="phone-host-dialling" style={{ color: tokens.textTertiary }}>
                Connecting…
            </div>
        );
    } else if (remoteHost !== null && remoteWorkspaceID !== null) {
        content = <PhoneRemoteWorkspace hostName={remoteHost.name} runtime={remoteHost.runtime} workspaceID={remoteWorkspaceID} mode={view.mode} createRenderer={props.createRenderer} detached={chatPlace} />;
    } else if (props.workspace === null) {
        content = props.ready ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center" data-testid="phone-no-workspace">
                <span className="text-[15px]" style={{ color: tokens.textSecondary }}>
                    No workspace selected
                </span>
                <PhoneButton testID="phone-no-workspace-create" onClick={() => openNewWorkspace(null)}>
                    <ChromeIcon name="plus" size={12} />
                    New workspace
                </PhoneButton>
            </div>
        ) : null;
    } else if (view.mode === 'layout') {
        content = (
            <PaneGrid
                {...props.grid}
                layout={props.workspace.layout}
                // §12: the tab on screen; the lane also holds every background tab's panes.
                panes={onScreenPanes(props.workspace)}
                focusedPaneID={props.focusedPaneID}
                zoomedPaneID={props.workspace.zoomedPaneID ?? null}
                syncActive={props.workspace.isSyncInputActive}
                syncExcludedPaneIDs={props.workspace.syncInputExcluded ?? EMPTY_IDS}
                homeDirectory={props.homeDirectory}
                renderPane={renderPane}
            />
        );
    } else if (shownPane === null) {
        content = (
            <div className="flex h-full items-center justify-center text-[13px]" data-testid="phone-empty-workspace" style={{ color: tokens.textTertiary }}>
                No panes in this workspace.
            </div>
        );
    } else {
        // The same attributes the grid's wrapper carries (`data-pane-id`, `data-focused`,
        // `pane-body-<id>`): the audit's phone lane finds the pane it borrowed by them.
        content = (
            <div
                data-testid={`pane-${shownPane.id}`}
                data-pane-id={shownPane.id}
                data-hidden="false"
                data-focused="true"
                data-zoomed="false"
                className="flex h-full w-full flex-col overflow-hidden"
            >
                <div data-testid={`pane-body-${shownPane.id}`} className="relative min-h-0 flex-1">
                    {/* B8 (#120) - the empty host the ONE mounted body is moved into. The body
                        itself is rendered by the portal below, in both views. */}
                    {paneSlot}
                </div>
            </div>
        );
    }

    /*
     * B2's slot: a non-terminal view (Text) drawn OVER the content box, with the terminal kept
     * mounted and attached under it, hidden rather than removed. It covers the key bar's strip too
     * (z-20 over the bar's z-10) rather than unmounting the bar: the bar's 45 px stay in the row,
     * so opening the text never changes the terminal's box, and a PTY the phone sizes is never
     * resized (and its agent never redrawn) by a look at the text. A fresh view per errand (`key`),
     * so Find… always opens on Find and Select text never does; Done is the stack's way back.
     */
    const altView =
        shownPane === null || onScreenHost === null || workspace === null ? null : textOn ? (
            <div className="absolute inset-0 z-20">
                <PhoneSessionAltView
                    key={textOpening.seq}
                    mode="text"
                    pane={shownPane}
                    runtime={onScreenHost.runtime}
                    hostKey={onScreenHost.key}
                    workspaceID={workspace.id}
                    onInputFocusChange={setViewInputFocused}
                    opening={textOpening.kind}
                    onDone={closeText}
                />
            </div>
        ) : chatOn && chatAgent !== null && chatTransport !== null && shownPaneKey !== null ? (
            /*
             * Phase 2 - Chat, in the same slot, with NOTHING under it (C6, at the slot above). A
             * fresh view per pane: going to another pane unfollows this one, and coming back is
             * instant from the feed this page keeps (`chat/use-chat-feed.ts`).
             */
            <div className="absolute inset-0 z-20">
                <PhoneSessionAltView
                    key={`chat:${shownPaneKey}`}
                    mode="chat"
                    pane={shownPane}
                    runtime={onScreenHost.runtime}
                    hostKey={onScreenHost.key}
                    workspaceID={workspace.id}
                    chat={{
                        transport: chatTransport,
                        agent: chatAgent,
                        running: shownPane.status === 'running',
                        // T4: the file's pending call is a wait only while the pane waits, and a
                        // finished turn (also `waitingForInput`) asks nothing.
                        waiting: shownPane.status === 'waitingForInput' && statusKind !== 'finished',
                        workingSince: shownPane.status === 'running' ? (shownPane.agentStartedAt ?? null) : null,
                        bottomInset: trayCover,
                        lightboxOpen: lightboxPane === shownPaneKey,
                        onOpenLightbox: chatOpenLightbox,
                        onCloseLightbox: closeLightbox,
                        files: chatFiles,
                        viewerOpen: viewerPane === shownPaneKey,
                        onOpenViewer: chatOpenViewer,
                        onCloseViewer: closeViewer,
                        onWatchTerminal: watchInTerminal,
                        onTitle: onChatTitle,
                        actions: chatActions,
                        findRequest: chatFindRequest,
                        selectRequest: chatSelectRequest,
                        onInputFocusChange: setViewInputFocused
                    }}
                />
            </div>
        ) : null;

    /*
     * T8 - the subagent's chat on top, over the whole session (its header, the chat, the dock and the
     * toolbar): read only, so no dock of its own, and its own ‹ is the stack's back. The pane's chat
     * stays mounted and following under it.
     */
    const threadScreen =
        chatThread === null || !chatOn || chatAgent === null || chatTransport === null || onScreenHost === null || shownPane === null || chatThread.pane !== shownPaneKey ? null : (
            <div className="fixed inset-0 z-30 flex flex-col" style={{ paddingLeft: PHONE_SAFE_AREA.left, paddingRight: PHONE_SAFE_AREA.right }}>
                <PhoneChatThreadScreen
                    key={`${chatThread.pane}#${chatThread.thread}`}
                    transport={chatTransport}
                    hostKey={onScreenHost.key}
                    paneID={shownPane.id}
                    thread={chatThread.thread}
                    item={chatThread.item}
                    agent={chatAgent}
                    paneRunning={shownPane.status === 'running'}
                    backLabel={shownName?.name ?? 'Chat'}
                    onBack={view.back}
                    lightboxOpen={lightboxPane === threadChatKey}
                    onOpenLightbox={threadOpenLightbox}
                    onCloseLightbox={closeLightbox}
                    files={chatFiles}
                    viewerOpen={viewerPane === threadChatKey}
                    onOpenViewer={threadOpenViewer}
                    onCloseViewer={closeViewer}
                    onWatchTerminal={watchInTerminal}
                    actions={chatActions}
                />
            </div>
        );

    const backTo = view.root === 'inbox' ? 'Inbox' : 'Workspaces';
    const session = !inSession ? null : (
        <div ref={sessionRef} data-testid="phone-session" data-chrome-keyboard={chromeKeyboard ? 'true' : undefined} data-session-view={sessionViewMode} className="flex min-h-0 flex-1 flex-col">
            {view.mode === 'layout' ? (
                <PhoneLayoutHeader title={workspaceLabel} paneCount={paneOrder.length} onDone={view.hideLayout} />
            ) : (
                <PhoneSessionHeader
                    glyph={shownPane === null ? 'layout' : paneTypeGlyph(shownPane)}
                    title={sessionHeading ?? workspaceLabel}
                    status={statusKind}
                    waitingKey={shownKey}
                    startedAt={shownPane?.status === 'running' ? shownPane.agentStartedAt : null}
                    menuOpen={sheet === 'menu'}
                    onMenu={() => openSheet('menu')}
                    places={chatAgent === null ? undefined : { current: rawMode ? 'terminal' : place, onChange: choosePlace }}
                    step={paneStep}
                    onStep={stepTo}
                />
            )}
            <div ref={contentRef} data-testid="phone-content" {...{ [PHONE_TYPING_ATTR]: typingAttr }} className="relative flex min-h-0 flex-1 flex-col">
                {/* B2 - "Sized for another window", in flow above the terminal (DESIGN.md 4.3). */}
                {terminalView && onScreenHost !== null && shownPaneKey !== null ? (
                    <PhoneSizeBanner paneKey={shownPaneKey} runtime={onScreenHost.runtime} mirror={mirror} />
                ) : null}
                <div className="relative min-h-0 w-full flex-1" data-testid="phone-session-content" style={altView === null ? undefined : { visibility: 'hidden' }}>
                    {content}
                    {terminalView && shownPaneKey !== null ? <PhoneMirrorScroll mirror={mirror} paneKey={shownPaneKey} /> : null}
                    {altView === null && keyBarPaneID !== null && keyBarReserve ? (
                        <ClipboardPill key={`${onScreenHost?.key}/${keyBarPaneID}`} paneID={keyBarPaneID} writeClipboard={pageCopy} />
                    ) : null}
                </div>
                {altView}
                {/*
                 * B8 (#120) - the shown pane's body, mounted ONCE for both views.
                 *
                 * Its React position is this one line in every mode, and its DOM container is the
                 * `slot` node above, which never changes identity - so "Show layout" and Done move
                 * the node and unmount nothing.
                 *
                 * The render state is the one the view it is standing in would have passed: as one
                 * pane it is the only thing on screen, so it is focused and visible by construction;
                 * in the grid it is one cell among many, so it holds the ring only when it is the
                 * focused pane and it is hidden when the daemon has zoomed a sibling.
                 */}
                {slot === null || slotPaneID === null
                    ? null
                    : createPortal(
                          paneBody(slotPaneID, ZERO_RECT, view.mode === 'pane' || props.focusedPaneID === slotPaneID, {
                              visible: view.mode === 'pane' || (props.workspace?.zoomedPaneID ?? null) === null || props.workspace?.zoomedPaneID === slotPaneID,
                              zoomed: view.mode === 'layout' && props.workspace?.zoomedPaneID === slotPaneID,
                              dragging: false
                          }),
                          slot
                      )}
                {/* Last in the box, so it paints over the pane. The bar aims at the pane that holds
                    the caret's claim: the shown pane, or the focused one in the grid, on whichever
                    host is on screen. Not while a field in the chrome has the keyboard (B2). */}
                {chromeInputFocused ? null : (
                    <PhoneKeyBar
                        paneID={keyBarPaneID}
                        contentRow={contentRef}
                        reserve={keyBarReserve}
                        formFactorWindow={props.formFactorWindow}
                        belowPx={belowPx}
                        // B3's middle by the pane's kind: Claude's, Codex's or the shell's keys.
                        agentKind={keyBarPane?.agentKind ?? null}
                        show={keyBarShow}
                        onDone={rawMode ? exitRawMode : undefined}
                        keyboardToggle={!composerOnScreen || rawMode}
                    />
                )}
            </div>
            {view.mode === 'pane' ? (
                <PhoneDock
                    pane={shownPane}
                    hostKey={onScreenHost?.key ?? null}
                    runtime={onScreenHost?.runtime ?? null}
                    status={statusKind}
                    waitingKey={dockKey}
                    prompt={prompt}
                    keyboardUp={keyboardUp}
                    softKeyboard={softKeyboard}
                    viewMode={sessionViewMode}
                    workspaceName={workspace?.name ?? null}
                    home={onScreenHost?.runtime.store.getState().daemon.info?.home ?? screenHome}
                    autoFocusComposer={composerFocusFor !== null && composerFocusFor === shownPaneKey}
                    onAutoFocusComposerDone={composerAutoFocusDone}
                    onComposerFocusChange={setComposerFocused}
                    onKeys={enterRawMode}
                    raw={rawMode}
                    onSendStart={onSendStart}
                    onSendSettled={onSendSettled}
                    onTrayCover={setTrayCover}
                    hostName={onScreenHost?.name}
                />
            ) : null}
            {/* Under a keyboard that shrinks the window (the terminal's in raw mode included), or
                while a field in the chrome has a keyboard that is actually up, the toolbar steps
                aside (`keyboard.ts`, B2, device round 1). A keyboard over an unchanged window (iOS)
                covers it, and the key bar rides that keyboard (`belowPx`). */}
            {keyboardUp || chromeKeyboard ? null : (
                <PhoneSessionToolbar
                    // ‹ goes back one step, as the gesture does: from the Text view, to the terminal.
                    backTo={textOn ? (chatPlace ? 'the chat' : 'the terminal') : backTo}
                    onBack={view.back}
                    workspaceLabel={workspaceLabel}
                    group={pillGroup}
                    paneID={shownPaneID}
                    switcherOpen={sheet === 'switcher'}
                    // With no workspace there is nothing to switch between, so no sheet to open.
                    onSwitcher={() => {
                        if (workspace !== null) openSheet('switcher');
                    }}
                    flip={flip}
                    onFlip={flipTo}
                    onWorkspaceActions={workspace === null || onScreenHost === null ? undefined : () => openSheet('workspace-card')}
                    workspaceCard={
                        sheet !== 'workspace-card' || workspace === null
                            ? null
                            : (caretX) => <PhoneWorkspaceCard workspace={workspace} subtitle={cardSubtitle} bucket={props.bucket} items={cardItems} caretX={caretX} onClose={closeSheet} />
                    }
                    panes={
                        workspace === null
                            ? null
                            : {
                                  workspaceName: workspace.name,
                                  count: panesCount,
                                  needsYou: panesNeedYou,
                                  open: sheet === 'panes',
                                  onToggle: () => {
                                      if (sheet === 'panes') closeSheet();
                                      else openSheet('panes');
                                  }
                              }
                    }
                    panesPopover={
                        sheet !== 'panes' || workspace === null || onScreenHost === null
                            ? null
                            : (caretX) => (
                                  <PhonePanesPopover
                                      hostKey={onScreenHost.key}
                                      workspace={workspace}
                                      tabs={tabViews}
                                      attention={attention}
                                      shownPaneID={shownPaneID}
                                      homeDirectory={screenHome}
                                      services={servicesHere ? (workspaceServices?.length ?? 0) : null}
                                      caretX={caretX}
                                      onClose={closeSheet}
                                      onPane={(paneID, tabID) => {
                                          closeSheet();
                                          showPaneHere(paneID, tabID);
                                      }}
                                      onTabMenu={onTabMenu}
                                      onShowLayout={view.showLayout}
                                      onNewAgent={() => openCreate({ kind: 'agent', workspace: { hostKey: onScreenHost.key, workspaceID: workspace.id } })}
                                      onNewTerminal={() => newPane('terminal')}
                                      onNewTab={() => {
                                          closeSheet();
                                          tabActions.newTab();
                                      }}
                                      onServices={() => openSheet('services')}
                                  />
                              )
                    }
                    nextCount={nextCount}
                    onNext={goNext}
                />
            )}
            <KeyboardProxyField proxy={keyboardProxy} />
            {/* The home indicator's inset, in the toolbar's own colour; the keyboard's height while
                a field in the chrome has it (B2). */}
            {chromeKeyboard ? (
                <PhoneKeyboardSpacer formFactorWindow={props.formFactorWindow} />
            ) : (
                <div aria-hidden className="shrink-0" style={{ height: keyboardUp ? PHONE_SAFE_AREA.bottom : PHONE_BOTTOM_GUTTER, background: keyboardUp ? 'transparent' : phoneStyle.sunken }} />
            )}
        </div>
    );

    const root = inSession ? null : (
        <div data-testid="phone-root" data-phone-root={view.root} className="relative min-h-0 flex-1">
            {view.root === 'inbox' ? (
                <PhoneInbox
                    fleet={fleet}
                    attention={attention}
                    bucket={props.bucket}
                    chatTransport={chatTransportFactory}
                    onOpenItem={openItem}
                    onOpenWorkspace={(hostKey, workspaceID) => onSelectWorkspace({ host: hostKey, workspaceID })}
                    onRetryHost={retryHost}
                    storage={props.hostStorage}
                />
            ) : (
                <PhoneWorkspaces
                    fleet={fleet}
                    attention={attention}
                    bucket={props.bucket}
                    onOpenWorkspace={(hostKey, workspaceID) => onSelectWorkspace({ host: hostKey, workspaceID })}
                    onSettings={view.openSettings}
                    onRetryHost={retryHost}
                    onNewWorkspace={(hostKey) => openNewWorkspace(hostKey)}
                    onNewAgent={(hostKey, workspaceID) => openCreate({ kind: 'agent', workspace: { hostKey, workspaceID } })}
                    onDeleteWorkspace={openDeleteWorkspace}
                    sheet={view.sheet}
                    onOpenSheet={view.openSheet}
                    onCloseSheet={closeSheet}
                    storage={props.hostStorage}
                />
            )}
            {/* The badge counts what NEEDS the person (Needs you), not every wait: a finished turn is not a summons. */}
            <PhoneBottomBar root={view.root} onRoot={view.selectRoot} waiting={attention.needsYou.length} onSearch={openSearch} onNew={openNew} />
        </div>
    );

    const shell = (
        <div
            ref={shellRef}
            data-testid="phone-shell"
            // What is on screen, as one value each, for the audit and the tests: the screen under
            // any sheet (`inbox`, `workspaces`, `session`, `settings`), how a session draws its
            // workspace (`pane` or `layout`), the root beneath, and the open sheet.
            data-phone-screen={view.screen}
            data-phone-mode={view.mode}
            data-phone-root={view.root}
            // `view.sheet`, not the shell's own: a root's sheet (Workspaces' actions) is one too.
            data-phone-sheet={view.sheet ?? ''}
            // A chip's choices open over that sheet (`nav.ts` `picker`): Back closes them first.
            data-phone-picker={view.picker === null ? 'false' : 'true'}
            data-phone-host={remoteHost?.key ?? ORIGIN_HOST_KEY}
            className="relative flex min-h-0 flex-1 flex-col"
            // The phone's own light/dark rules (`style.ts`), for everything under it, sheets included.
            style={{ ...phoneThemeVars(props.bucket), paddingLeft: PHONE_SAFE_AREA.left, paddingRight: PHONE_SAFE_AREA.right }}
        >
            {session}
            {threadScreen}
            {root}
            {props.ready ? null : (
                <ConnectionSplash
                    runtime={props.runtime}
                    state={props.state}
                    target={props.target}
                    pairing={<PhoneOriginPairing origin={pairingOrigin(props.target.url)} camera={props.qrCamera} />}
                />
            )}

            {view.screen === 'settings' ? (
                <div className="fixed inset-0 z-30 flex flex-col" style={{ paddingLeft: PHONE_SAFE_AREA.left, paddingRight: PHONE_SAFE_AREA.right }}>
                    <PhoneSettings
                        fleet={fleet}
                        attention={attention}
                        backLabel={inSession ? (paneTitle ?? workspaceLabel) : backTo}
                        onBack={view.back}
                        onRetryHost={retryHost}
                        onRemoveHost={removeHost}
                        onScanHost={() => openSheet('host-scan')}
                        onPasteHost={() => openSheet('host')}
                        hostURLs={hostURLs}
                        push={{
                            state: pushState,
                            statuses: pushStatuses,
                            onEnable: () => void push.enable(),
                            onDisable: () => void turnPushOff(hosts, push),
                            onTest: () => sendPushTests(hosts, pushStatuses)
                        }}
                        sheet={sheet}
                        onOpenSheet={openSheet}
                        onCloseSheet={closeSheet}
                        onAllSettings={() => actions.openSettings()}
                        onAppearance={() => actions.openSettings('appearance')}
                        macFontSize={props.state.settings.value.appearance.fontSize ?? DEFAULT_FONT_SIZE}
                        // Key bar keys opens at the kind of the pane Settings came from.
                        keyBarSet={inSession && keyBarPane !== null ? keyBarSetFor(keyBarPane.agentKind) : 'claude'}
                        storage={props.hostStorage}
                    />
                </div>
            ) : null}

            {props.palette}

            {workspace === null || onScreenHost === null || !inSession ? null : (
                <PhoneSwitcherSheet
                    open={sheet === 'switcher'}
                    onClose={closeSheet}
                    fleet={fleet}
                    attention={attention}
                    bucket={props.bucket}
                    host={onScreenHost}
                    workspace={workspace}
                    groupName={groupName}
                    shownPaneID={shownPaneID}
                    storage={props.hostStorage}
                    onWorkspace={(hostKey, workspaceID) => {
                        closeSheet();
                        onSelectWorkspace({ host: hostKey, workspaceID });
                    }}
                    onRecent={(place) => openSearchPlace({ kind: 'place', hostKey: place.host, workspaceID: place.workspaceID, paneID: place.paneID, tabID: null })}
                    onRetryHost={retryHost}
                    onSearch={openSearch}
                />
            )}
            {workspace === null || !servicesHere ? null : (
                <PhoneServicesSheet
                    open={sheet === 'services'}
                    workspaceName={workspace.name}
                    services={workspaceServices}
                    scannedAt={scanClock(props.state.daemon.runningServices)}
                    numbers={(service) => liveNumbers(service, props.state.daemon.runningStats, props.state.daemon.runningServices?.scannedAt ?? null)}
                    idle={(service) => idleDays(service, props.state.daemon.state.workspaces, Date.now())}
                    onStop={stopService}
                    onClose={closeSheet}
                />
            )}
            <PhoneShareSheet
                open={sheet === 'attach-to'}
                files={share.files}
                targets={share.targets}
                looking={share.looking}
                failed={share.failed}
                hostCount={share.hostCount}
                onPick={share.onPick}
                onClose={share.onClose}
            />
            {sheet === 'search' ? (
                <PhoneSearchSheet
                    fleet={fleet}
                    attention={attention}
                    bucket={props.bucket}
                    session={searchSession}
                    agentName={searchAgentName}
                    storage={props.hostStorage}
                    formFactorWindow={props.formFactorWindow}
                    onPlace={openSearchPlace}
                    onHost={openSearchHost}
                    onAction={runSearchAction}
                    onClose={closeSheet}
                />
            ) : null}
            {sheet === 'new' ? (
                <PhoneCreateSheet
                    intent={createIntent}
                    hosts={hosts}
                    selection={selection}
                    inSession={inSession}
                    inheritGroup={props.state.settings.value.general.inheritGroupOnNewWorkspace}
                    originStore={props.runtime.store}
                    storage={props.hostStorage}
                    formFactorWindow={props.formFactorWindow}
                    bucket={props.bucket}
                    onOpenWorkspace={(hostKey, workspaceID) => onSelectWorkspace({ host: hostKey, workspaceID })}
                    onOpenPane={openPane}
                    onNewPane={newPane}
                    onPluginView={newPluginPane}
                    onProblem={reportProblem}
                    onClose={closeSheet}
                />
            ) : null}
            <PhoneMenuSheet
                open={sheet === 'menu'}
                title={paneTitle ?? workspaceLabel}
                subtitle={[workspace?.name, onScreenHost?.name].filter((part) => part !== undefined).join(' · ')}
                glyph={shownPane === null ? 'gear' : paneTypeGlyph(shownPane)}
                items={menuItems}
                note={remoteHost === null && shownPane !== null ? 'Panes on this host share focus with its desktop: showing one here moves the focus ring there too.' : undefined}
                onClose={closeSheet}
            />
            <PhoneHostSheet
                open={sheet === 'host' || sheet === 'host-scan'}
                scanOnOpen={sheet === 'host-scan'}
                camera={props.qrCamera}
                existingNames={hosts.map((host) => host.name)}
                onAdd={(name, url) => {
                    phoneHosts.add(name, url);
                }}
                onClose={closeSheet}
            />
            {/*
              * workspace-feature.md §12: a tab heading's long press (or its ⋯) in the switcher. The
              * rows are the desktop tab menu's, minus the ones that arrange panes (a phone shows one
              * pane at a time); Close asks first when the tab holds agents (the close-tab gate).
              */}
            <PhoneMenuSheet
                open={sheet === 'tab' && sheetTab !== null}
                testID="phone-tab-menu"
                title={sheetTab?.title ?? 'Tab'}
                subtitle={[workspace?.name, onScreenHost?.name].filter((part) => part !== undefined).join(' · ')}
                glyph="layout"
                items={
                    sheetTab === null
                        ? []
                        : [
                              { id: 'rename-tab', label: 'Rename tab', glyph: 'pencil', opensSheet: true, onSelect: () => openSheet('rename-tab') },
                              { id: 'duplicate-tab', label: 'Duplicate tab', glyph: 'clipboard', detail: 'A copy of its panes, right after it', onSelect: () => tabActions.duplicateTab(sheetTab.id) },
                              { id: 'move-tab', label: 'Move to workspace', glyph: 'folder', opensSheet: true, disabled: tabMoveTargets.length === 0, onSelect: () => openSheet('move-tab') },
                              { id: 'close-tab', label: 'Close tab', danger: true, disabled: tabViews.length <= 1, onSelect: () => tabActions.closeTab(sheetTab.id) }
                          ]
                }
                onClose={closeSheet}
            />
            <PhoneMenuSheet
                open={sheet === 'move-tab' && sheetTab !== null}
                testID="phone-move-tab"
                title={`Move ${sheetTab?.title ?? 'tab'} to`}
                subtitle={onScreenHost?.name}
                glyph="folder"
                items={tabMoveTargets.map((target) => ({
                    id: target.id,
                    label: target.name,
                    glyph: 'folder' as const,
                    onSelect: () => {
                        if (sheetTab !== null) tabActions.moveTabToWorkspace(sheetTab.id, target.id);
                    }
                }))}
                onClose={closeSheet}
            />
            <PhonePromptSheet
                open={sheet === 'rename-tab' && sheetTab !== null}
                title="Rename tab"
                initial={sheetTab?.named === true ? sheetTab.title : ''}
                placeholder={sheetTab?.title ?? 'tab name'}
                onSubmit={(name) => {
                    if (sheetTab !== null) tabActions.renameTab(sheetTab.id, name);
                }}
                onClose={closeSheet}
            />
            <PhonePromptSheet
                open={sheet === 'rename'}
                title="Rename pane"
                initial={shownPane?.label ?? paneTitle ?? ''}
                placeholder="pane name"
                onSubmit={(name) => {
                    if (shownPane !== null) verbs.renamePane(shownPane.id, name);
                }}
                onClose={closeSheet}
            />
            {/* The pill card's Rename; on the Workspaces root, the root draws its own. */}
            <PhonePromptSheet
                open={sheet === 'workspace-rename' && inSession && workspace !== null}
                title="Rename workspace"
                initial={workspace?.name ?? ''}
                placeholder="workspace name"
                onSubmit={(name) => {
                    const commands = onScreenHost?.runtime.commands;
                    if (workspace === null || typeof commands?.renameWorkspace !== 'function') return;
                    void commands.renameWorkspace({ workspaceID: workspace.id, name }).catch(() => undefined);
                }}
                onClose={closeSheet}
            />
            <PhoneWorkspaceDeleteSheet
                host={sheet === 'workspace-delete' ? deleteHost : null}
                workspaceID={sheet === 'workspace-delete' ? (deleteTarget?.workspaceID ?? null) : null}
                attention={attention}
                bucket={props.bucket}
                onClose={closeSheet}
                onConfirm={confirmDelete}
            />
            {snack === null ? null : (
                <Snackbar
                    key={snack.seq}
                    testID="phone-snackbar"
                    text={snack.text}
                    leading={
                        <span aria-hidden className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full" style={{ background: phoneStyle.workingFill, color: tokens.statusRunning }}>
                            <PhoneGlyph name="check" size={16} weight={2.4} />
                        </span>
                    }
                    onDone={clearSnack}
                />
            )}
        </div>
    );

    return <PhonePickerHostContext.Provider value={pickerHost}>{shell}</PhonePickerHostContext.Provider>;
}
