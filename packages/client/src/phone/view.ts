/**
 * The phone shell's own view state: where the phone is (`nav.ts`), which host's workspace a
 * session shows, and which pane it shows.
 *
 * **Every phone rule in this program is an owner-directed divergence from the shipped Swift app**
 * (there is no Swift phone UI; `chrome/form-factor.ts` says so once for all of it).
 *
 * Owned by assembly (`App.tsx`) rather than the shell, because the visible-pane report (what the
 * daemon fans PTY bytes out for, what the mount policy may mount) has to know whether a session is
 * on screen, and whether it is one pane or the grid. All of it is CLIENT-LOCAL (plan §3.2: "which
 * pane is in view, which sheet is open ... all client-side, never daemon state"):
 *
 *   1. **The stack** (`nav.ts`): a root, and the screens and sheets pushed over it. Every level
 *      owns one browser history entry (`nav-history.ts`), so the system's back gesture goes back
 *      one step. The root is remembered, and so is an open session (`place.ts`), so a reopen lands
 *      where the person was, with the root beneath it.
 *   2. **Which REMOTE host's workspace a session shows**, if any. Mirrors `App.tsx`'s
 *      `remoteSelection`: null means the origin daemon's active workspace.
 *   3. **The shown pane**, which is deliberately NOT state of its own: it is the daemon-focused
 *      pane, echo-fast (`selectFocusedPaneID`), and the phone's pane switcher FOCUSES. The plan's
 *      B2 sketched a client-local "shown pane" that never wrote focus, but the focus report is
 *      already how every remote client works (a tap in a pane's body calls `act.focusPane`, and
 *      the owner validated exactly that on the device in rounds 4 to 8 under the desktop layout),
 *      the daemon's own focus is what `kelpi pane focus`, a notification's Open and a split's new
 *      pane move, and a second source of truth for "the pane you are looking at" would have had
 *      to be reconciled with all of them. One rule, one owner: the daemon's focus is the shown
 *      pane. What it costs is the ring on a Mac that is being used at the same time, which a
 *      pane tap on the phone already moved.
 *
 * `zoomedPaneID` is never written (plan §2: zoom is daemon state and would zoom the desktop too).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { defaultStorage, type StorageLike } from '../app/config';
import { ORIGIN_HOST_KEY } from './model';
import {
    navAtRoot,
    navBack,
    navFromPush,
    navInLayout,
    navInSession,
    navPicker,
    navScreen,
    navSheet,
    navChatThread,
    navLightboxPane,
    navViewerPane,
    navTextPane,
    navTruncated,
    navWithLayout,
    navWithPicker,
    navWithSession,
    navWithSettings,
    navWithSheet,
    navWithText,
    navWithoutLayout,
    navWithoutPicker,
    navWithoutSheet,
    navWithoutText,
    navWithChatThread,
    navWithLightbox,
    navWithoutChatThreads,
    navWithoutLightbox,
    navWithViewer,
    navWithoutViewer,
    rootNav,
    SESSION_ENTRY,
    type PhoneNav,
    type PhoneNavScreen,
    type PhoneRoot
} from './nav';
import { usePhoneNavHistory, type PhoneHistoryLike } from './nav-history';
import { readStoredPlace, readStoredRoot, writeStoredPlace, writeStoredRoot, type PhonePlace } from './place';

/** How a session draws its workspace: one pane, or the full grid (DESIGN.md D2). */
export type PhoneViewMode = 'pane' | 'layout';

/** A remote host's workspace on screen. `host` is the host's key in the phone's host list. */
export interface PhoneRemoteSelection {
    readonly host: string;
    readonly workspaceID: string;
}

/**
 * The pane a session shows: the focused pane, or the first pane in layout order when nothing
 * holds focus (a workspace whose focused pane was just closed, between the close and the
 * daemon's next focus). Null only for an empty workspace.
 */
export function resolveShownPane(focusedPaneID: string | null, paneOrder: readonly string[]): string | null {
    if (focusedPaneID !== null && paneOrder.includes(focusedPaneID)) return focusedPaneID;
    return paneOrder[0] ?? null;
}

export interface PhoneVisibleInput {
    readonly mode: PhoneViewMode;
    readonly shownPaneID: string | null;
    /** What the desktop rule would report: the layout's own visible set (zoom-aware). */
    readonly layoutVisible: readonly string[];
    /** A remote host's workspace is on screen, so none of the origin's panes are. */
    readonly remoteSelected: boolean;
    /** A session is in the stack. Without one the phone is on a root and NO workspace is on screen. */
    readonly inSession: boolean;
}

/**
 * What the ORIGIN daemon is told this client is showing (`reportVisiblePanes`), and what the
 * mount policy is allowed to mount. A session in `pane` mode shows one pane, so one pane is
 * visible: the daemon fans PTY bytes out only for that one, which on a tailnet is the difference
 * between one stream and six. A root shows none, which is the cheapest screen the phone has: a
 * person reading their Inbox is streaming nothing from anybody.
 *
 * The report is about what is ON SCREEN, not about what has a terminal: a web pane drawn as B7's
 * card and a markdown pane drawn by the desktop's own component are both visible panes, and the
 * daemon's notification suppression is right to treat them as looked at.
 */
export function phoneVisiblePaneIDs(input: PhoneVisibleInput): readonly string[] {
    if (!input.inSession) return EMPTY;
    if (input.remoteSelected) return EMPTY;
    if (input.mode === 'layout') return input.layoutVisible;
    return input.shownPaneID === null ? EMPTY : [input.shownPaneID];
}

const EMPTY: readonly string[] = [];

export interface PhoneView {
    /** The whole stack, for the shell's assembly. The fields below read it. */
    readonly nav: PhoneNav;
    readonly root: PhoneRoot;
    /** The screen under any sheet: a root, the session, or Settings. */
    readonly screen: PhoneNavScreen;
    /** The open sheet's name (the shell's own vocabulary), or null. */
    readonly sheet: string | null;
    /** The chip whose choices are open over the sheet (`kit/PickerSheet.tsx`), or null. */
    readonly picker: string | null;
    /** A session is in the stack (perhaps under Settings or a sheet), so its pane is mounted. */
    readonly inSession: boolean;
    /** How the session draws its workspace. `pane` whenever no session is open. */
    readonly mode: PhoneViewMode;
    /**
     * The pane (`host/pane`) the session is showing as text, while it is in that mode (device
     * round 3: a temporary mode, one history entry, never remembered); null in the terminal.
     */
    readonly textPane: string | null;
    /** The pane (`host/pane`) whose chat has its image viewer open (phase 2), or null. */
    readonly lightboxPane: string | null;
    /** The subagent chat on screen over the session's Chat (phase 2, T8), or null. */
    readonly chatThread: { readonly pane: string; readonly thread: string; readonly item: string } | null;
    /** The chat (`host/pane`, or `host/pane#thread`) whose file viewer is open (phase 2 T6), or null. */
    readonly viewerPane: string | null;
    readonly shownPaneID: string | null;
    readonly remote: PhoneRemoteSelection | null;
    selectRemote(selection: PhoneRemoteSelection | null): void;
    /** The bottom bar: a root, with nothing over it. Remembered. */
    selectRoot(root: PhoneRoot): void;
    /** Show the session (pushed from a root; from above a session, back to it). */
    openSession(): void;
    /** A push notification's pane: the session with the Inbox beneath it. */
    openFromPush(): void;
    /** One step back, as the system's gesture would go. */
    back(): void;
    openSheet(sheet: string): void;
    closeSheet(): void;
    /** A chip's choices over the sheet, as an entry of their own; closing names the same chip. */
    openPicker(picker: string): void;
    closePicker(picker: string): void;
    /** The session's full grid ("Show layout"), and back to one pane ("Done"). */
    showLayout(): void;
    hideLayout(): void;
    /** The Text view of `pane` (`host/pane`), and back to the terminal ("Done", or Back). */
    openText(pane: string): void;
    closeText(): void;
    /** Chat's image viewer over `pane` (`host/pane`), one history entry, and closing it. */
    openLightbox(pane: string): void;
    closeLightbox(): void;
    /** A subagent's chat over `pane`'s (`host/pane`) Chat, from its Agent row `item`; Back closes it. */
    openChatThread(pane: string, thread: string, item: string): void;
    /** Every subagent chat goes (the pane changed under them, or Chat went). */
    closeChatThreads(): void;
    /** Chat's file viewer over `pane`'s chat (T6; a subagent's is `host/pane#thread`), and Back from it. */
    openViewer(pane: string): void;
    closeViewer(): void;
    openSettings(): void;
}

export interface UsePhoneViewOptions {
    /** False on a desktop: the hook then holds defaults and touches no storage and no history. */
    readonly enabled: boolean;
    readonly focusedPaneID: string | null;
    readonly paneOrder: readonly string[];
    /**
     * The ORIGIN's active workspace, so the remembered place can name it. Advisory: a restore
     * shows whatever the daemon's active workspace is then, and never re-activates this one
     * (`phone/place.ts`, rule 2).
     */
    readonly originWorkspaceID?: string | null | undefined;
    /**
     * Where the remembered place and root live: the phone's OWN store, the one that holds the host
     * list, because a place names a host in that list (`phone/place.ts`).
     */
    readonly placeStorage?: StorageLike | null | undefined;
    /** The history the stack owns entries in (`nav-history.ts`); a test hands in a fake. */
    readonly history?: PhoneHistoryLike | null | undefined;
}

/** The stack a phone opens on: the remembered session over the remembered root, or the root. */
function restoredNav(place: PhonePlace | null, root: PhoneRoot): PhoneNav {
    return place === null ? rootNav(root) : { root, stack: [SESSION_ENTRY] };
}

/** The view state, owned by assembly so the visible-pane report can read it. */
export function usePhoneView(options: UsePhoneViewOptions): PhoneView {
    const { enabled, focusedPaneID, paneOrder } = options;
    const placeStorage = options.placeStorage === undefined ? defaultStorage() : options.placeStorage;
    const originWorkspaceID = options.originWorkspaceID ?? null;
    const [nav, setNav] = useState<PhoneNav>(() =>
        enabled ? restoredNav(readStoredPlace(placeStorage), readStoredRoot(placeStorage)) : rootNav('inbox')
    );
    const [remote, setRemote] = useState<PhoneRemoteSelection | null>(() => remoteFromPlace(enabled ? readStoredPlace(placeStorage) : null));

    // A desktop that becomes a phone (the audit's emulation, a tablet losing its mouse) reads the
    // remembered place on that edge; a phone that becomes a desktop drops its remote selection,
    // because the desktop tree has its own.
    const first = useRef(true);
    useEffect(() => {
        if (first.current) {
            first.current = false;
            return;
        }
        if (enabled) {
            const place = readStoredPlace(placeStorage);
            setRemote(remoteFromPlace(place));
            setNav(restoredNav(place, readStoredRoot(placeStorage)));
        } else {
            setRemote(null);
            setNav(rootNav('inbox'));
        }
        // `placeStorage` is a stable handle; the edge is `enabled`.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabled]);

    usePhoneNavHistory({
        enabled,
        depth: nav.stack.length,
        onBack: (depth) => setNav((current) => navTruncated(current, depth)),
        history: options.history
    });

    const inSession = navInSession(nav);

    /*
     * The place, written whenever a session is open and cleared when a root is all there is.
     *
     * Guarded on `enabled`: a DESKTOP window must not touch the phone's storage at all, which is
     * the same rule `PhoneKeyBar` has about the content row.
     */
    useEffect(() => {
        if (!enabled) return;
        if (!inSession) {
            writeStoredPlace(null, placeStorage);
            return;
        }
        const workspaceID = remote?.workspaceID ?? originWorkspaceID;
        // Nothing to remember yet (the origin has no workspace, or the snapshot has not landed):
        // leave whatever is stored alone rather than forgetting a good place on a reconnect.
        if (workspaceID === null || workspaceID.length === 0) return;
        writeStoredPlace({ host: remote?.host ?? ORIGIN_HOST_KEY, workspaceID }, placeStorage);
    }, [enabled, inSession, remote, originWorkspaceID, placeStorage]);

    const selectRoot = useCallback(
        (root: PhoneRoot): void => {
            if (enabled) writeStoredRoot(root, placeStorage);
            setNav((current) => navAtRoot(current, root));
        },
        [enabled, placeStorage]
    );
    const openSession = useCallback((): void => setNav(navWithSession), []);
    const openFromPush = useCallback((): void => setNav(navFromPush()), []);
    const back = useCallback((): void => setNav(navBack), []);
    const openSheet = useCallback((sheet: string): void => setNav((current) => navWithSheet(current, sheet)), []);
    const closeSheet = useCallback((): void => setNav(navWithoutSheet), []);
    const openPicker = useCallback((picker: string): void => setNav((current) => navWithPicker(current, picker)), []);
    const closePicker = useCallback((picker: string): void => setNav((current) => navWithoutPicker(current, picker)), []);
    const showLayout = useCallback((): void => setNav(navWithLayout), []);
    const hideLayout = useCallback((): void => setNav(navWithoutLayout), []);
    const openText = useCallback((pane: string): void => setNav((current) => navWithText(current, pane)), []);
    const closeText = useCallback((): void => setNav(navWithoutText), []);
    const openLightbox = useCallback((pane: string): void => setNav((current) => navWithLightbox(current, pane)), []);
    const closeLightbox = useCallback((): void => setNav(navWithoutLightbox), []);
    const openChatThread = useCallback((pane: string, thread: string, item: string): void => setNav((current) => navWithChatThread(current, pane, thread, item)), []);
    const closeChatThreads = useCallback((): void => setNav(navWithoutChatThreads), []);
    const openViewer = useCallback((pane: string): void => setNav((current) => navWithViewer(current, pane)), []);
    const closeViewer = useCallback((): void => setNav(navWithoutViewer), []);
    const openSettings = useCallback((): void => setNav(navWithSettings), []);

    const shownPaneID = useMemo(() => resolveShownPane(focusedPaneID, paneOrder), [focusedPaneID, paneOrder]);
    const mode: PhoneViewMode = navInLayout(nav) ? 'layout' : 'pane';
    const textPane = navTextPane(nav);
    const lightboxPane = navLightboxPane(nav);
    const threadEntry = navChatThread(nav);
    const threadPane = threadEntry?.pane ?? null;
    const threadID = threadEntry?.thread ?? null;
    const threadItem = threadEntry?.item ?? null;
    const chatThread = useMemo(
        () => (threadPane === null || threadID === null || threadItem === null ? null : { pane: threadPane, thread: threadID, item: threadItem }),
        [threadPane, threadID, threadItem]
    );
    const viewerPane = navViewerPane(nav);

    return useMemo(
        () => ({
            nav,
            root: nav.root,
            screen: navScreen(nav),
            sheet: navSheet(nav),
            picker: navPicker(nav),
            inSession,
            mode,
            textPane,
            lightboxPane,
            chatThread,
            viewerPane,
            shownPaneID,
            remote,
            selectRemote: setRemote,
            selectRoot,
            openSession,
            openFromPush,
            back,
            openSheet,
            closeSheet,
            openPicker,
            closePicker,
            showLayout,
            hideLayout,
            openText,
            closeText,
            openLightbox,
            closeLightbox,
            openChatThread,
            closeChatThreads,
            openViewer,
            closeViewer,
            openSettings
        }),
        [
            nav,
            inSession,
            mode,
            textPane,
            lightboxPane,
            chatThread,
            viewerPane,
            shownPaneID,
            remote,
            selectRoot,
            openSession,
            openFromPush,
            back,
            openSheet,
            closeSheet,
            openPicker,
            closePicker,
            showLayout,
            hideLayout,
            openText,
            closeText,
            openLightbox,
            closeLightbox,
            openChatThread,
            closeChatThreads,
            openViewer,
            closeViewer,
            openSettings
        ]
    );
}

/**
 * The remote selection a remembered place implies. The ORIGIN's place carries no selection: the
 * origin's workspace is the daemon's active one, restored by showing it rather than by asking for
 * it (`phone/place.ts`, rule 2).
 */
function remoteFromPlace(place: PhonePlace | null): PhoneRemoteSelection | null {
    if (place === null || place.host === ORIGIN_HOST_KEY || place.workspaceID.length === 0) return null;
    return { host: place.host, workspaceID: place.workspaceID };
}
