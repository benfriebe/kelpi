/**
 * The session's Chat place (CHAT-VIEW.md §5.1 to §5.4, task T5): an agent pane's transcript as a
 * conversation, drawn in the session's alt-view slot (`session/PhoneSessionAltView.tsx`) with NO
 * terminal under it (C6, `PhoneShell.tsx` says how).
 *
 * It joins three things the chat's parts do not know about:
 *
 *   - **the transcript**, through a `ChatTransport` (`use-chat-feed.ts`): the window, the follow,
 *     paging back, resets, reconnects and "Show all";
 *   - **the pane**, through the shell: whether it works (the working row, "Writing…" and "Watch
 *     in Terminal", C8) or waits (the pending call drawn last as the amber card, §5.4), and how far
 *     the prompt tray rises over the chat's bottom edge, so that card sits just above it;
 *   - **the dock**, which stays the shell's (C2): a message sent from it is a bubble on the end at
 *     once (`sends.ts`), until the transcript's own prompt takes its place.
 *
 * What the chat opens on top of itself is a level of the phone's stack, so Back closes it: the
 * image viewer (`Lightbox.tsx`, the stack's `lightbox` entry, which the shell owns and says is
 * open with `lightboxOpen`) and the file viewer (T6, `../viewer/PhoneFileViewer.tsx`, the stack's
 * `viewer` entry, `viewerOpen`): a file card, a diff's header or a "Files changed" chip opens the
 * file, and the image viewer's "Image pane" opens the picture, through `files` (the host's
 * `transcript-file`). A subagent's chat (T8) arrives through `actions` (`onOpenSubagent`).
 *
 * T8 adds what the pane's ⋯ does over Chat (§5.1: "in Chat those three act on the chat"):
 *
 *   - **Find…** (`findRequest`) opens a Find bar under the chat, its field focused inside the tap.
 *     It searches the loaded items (`find.ts`), starts on the newest match, steps with ⌃ and ⌄
 *     (and Return), and brings each match on screen through the list. When the loaded part has
 *     nothing more, "Earlier" pages back until it finds one or reaches the start.
 *   - **Select text** (`selectRequest`) makes every word of the chat selectable with the system's
 *     handles and stops taps opening anything, with Copy all (the loaded chat as plain text) and
 *     Done on a bar under it.
 *   - **Text size** (§5.6): `textSize` when the shell gives one, else this phone's own
 *     (`text-size.ts`); a pinch on the list sets it.
 *
 * The states a transcript can be in each say what they are, in words, with the way out: reading
 * it, nothing in it yet, waiting for its file (Codex writes it lazily, §3.1), gone, a host from
 * before Chat (Terminal only, §3.7), and a failure with Try again. When the link drops, what was
 * read stays and a line says so; the follow resumes from its last cursor when the link is back.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';

import type { ChatItem, FileRef, ImageRef } from '@kelpi/core/transcript';

import { tokens } from '../../chrome/tokens';
import type { ChatActions } from './actions';
import { ChatList, type ChatListFind } from './ChatList';
import { findCount, findInChat, stepFind, type ChatFindMatch } from './find';
import { imageTurn, pendingCall, turnImages, type ChatFeed, type LightboxImage } from './feed';
import { agentWord, type ChatAgent } from './format';
import { Lightbox, type LightboxDevice } from './Lightbox';
import { noteChatPrompts, reconcileChatSends, useChatSends, waitingSends, type ChatSend } from './sends';
import { ChatGlyph } from './glyphs';
import { CHAT_MOTION_CSS, chatFont, chatStyle } from './style';
import { MAIN_THREAD, type ChatThread, type ChatTransport } from './transport';
import { chatPlainText } from './plain-text';
import { useChatTextSize, writeChatTextSize } from './text-size';
import { useChatFeed } from './use-chat-feed';
import { PhoneFileViewer, type ViewerTarget } from '../viewer/PhoneFileViewer';
import { fileProvenance } from '../viewer/provenance';
import type { ViewerHost } from '../viewer/viewer-host';

const NO_SENDS: readonly ChatSend[] = [];

/** How often settled bubbles are looked at again, so one the transcript never matched goes. */
const SEND_SWEEP_MS = 2_000;
/** Fold states kept per pane for the page's life (§5.2: "kept per item for the phone's session"). */
const OPEN_CACHE_SIZE = 8;
const openCache = new Map<string, ReadonlyMap<string, boolean>>();

function rememberOpen(key: string, open: ReadonlyMap<string, boolean>): void {
    openCache.delete(key);
    openCache.set(key, open);
    while (openCache.size > OPEN_CACHE_SIZE) {
        const oldest = openCache.keys().next().value;
        if (oldest === undefined) break;
        openCache.delete(oldest);
    }
}

/** Forget the kept fold states (tests). */
export function resetChatOpenCache(): void {
    openCache.clear();
}

function prefersReducedMotion(): boolean {
    try {
        return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    } catch {
        return false;
    }
}

export interface PhoneChatViewProps {
    readonly transport: ChatTransport;
    /** The host's key in the phone's list and the pane: together, where this chat is kept. */
    readonly hostKey: string;
    readonly paneID: string;
    /**
     * `main`, or a subagent's id (T8): every verb names it, and the daemon finds the file beside
     * the pane's transcript (§3.2). A thread's chat is kept under `host/pane#thread`.
     */
    readonly thread?: ChatThread | undefined;
    /**
     * A subagent's chat (§5.2 "read-only, no dock"): nothing the dock sent is drawn on its end, and
     * no call is drawn as waiting for the person, whose answers go to the pane's own chat.
     */
    readonly readOnly?: boolean | undefined;
    readonly agent: ChatAgent;
    /** The pane works: the live turn ends in the working row (§5.3). */
    readonly running: boolean;
    /** The pane waits on the person: its newest unanswered call is the amber card (§5.4). */
    readonly waiting: boolean;
    /** When the agent's run began, for "Working · 2m". */
    readonly workingSince: number | null;
    /** How far the prompt tray rises over the chat's bottom edge, in px. */
    readonly bottomInset?: number | undefined;
    /** The stack holds this chat's image viewer (Back closes it). */
    readonly lightboxOpen: boolean;
    /** Push the viewer's stack entry; `onCloseLightbox` is the stack's back. */
    readonly onOpenLightbox: () => void;
    readonly onCloseLightbox: () => void;
    /** "Watch in Terminal" (C8), and the way out of a state Chat cannot show. */
    readonly onWatchTerminal: () => void;
    /**
     * T6: the file viewer's daemon side (`transcript-file` on the pane's own host). Absent or null,
     * file rows and cards open nothing and the image viewer offers no "Image pane".
     */
    readonly files?: ViewerHost | null | undefined;
    /** The stack holds this chat's file viewer (Back closes it). */
    readonly viewerOpen?: boolean | undefined;
    /** Push the file viewer's stack entry (it takes the image viewer's place); `onCloseViewer` is Back. */
    readonly onOpenViewer?: (() => void) | undefined;
    readonly onCloseViewer?: (() => void) | undefined;
    /** The hooks for what later tasks open (files T6, subagents T8, the image pane C5). */
    readonly actions?: Partial<Pick<ChatActions, 'onOpenFile' | 'onOpenSubagent' | 'onOpenImagePane' | 'openLink' | 'copyText'>> | undefined;
    /** The chat's text size (px); this phone's own (`text-size.ts`) when left out, and a pinch sets that. */
    readonly textSize?: number | undefined;
    /** Find… from the pane's ⋯: each new number opens the Find bar with its field focused (T8). */
    readonly findRequest?: number | undefined;
    /** Select text from the pane's ⋯: each new number puts the chat in select mode (T8). */
    readonly selectRequest?: number | undefined;
    /** Told when Find's field gains or loses focus, so the shell lets the keyboard have the screen. */
    readonly onInputFocusChange?: ((focused: boolean) => void) | undefined;
    /** Test seams: a fixed clock for timers, the viewer's browser abilities. */
    readonly now?: number | undefined;
    readonly lightboxDevice?: LightboxDevice | undefined;
    /**
     * Told the transcript's title (Claude's `ai-title`, null when it has none) whenever it changes,
     * so the session header can say it ("Claude · Round grazing days down", the mockups' header).
     */
    readonly onTitle?: ((title: string | null) => void) | undefined;
}

export function PhoneChatView(props: PhoneChatViewProps): ReactElement {
    const { transport, hostKey, paneID } = props;
    const thread = props.thread ?? MAIN_THREAD;
    const readOnly = props.readOnly === true;
    const cacheKey = thread === MAIN_THREAD ? `${hostKey}/${paneID}` : `${hostKey}/${paneID}#${thread}`;
    const { feed, connected, loadEarlier, retry, showAll, fullParts } = useChatFeed({ transport, paneID, thread, cacheKey });

    // §5.4: the dock's messages, matched against the transcript as it catches up. A subagent's
    // chat has no dock (§5.2), so nothing sent is drawn on it.
    const sends = useChatSends(cacheKey);
    useEffect(() => {
        if (readOnly) return;
        noteChatPrompts(cacheKey, feed.items);
        reconcileChatSends(cacheKey, feed.items);
    }, [cacheKey, feed.items, readOnly]);
    const settled = !readOnly && sends.some((send) => send.sentAt !== null);
    useEffect(() => {
        if (!settled) return;
        const timer = setInterval(() => reconcileChatSends(cacheKey, feed.items), SEND_SWEEP_MS);
        return () => clearInterval(timer);
    }, [settled, cacheKey, feed.items]);
    const shownSends = useMemo(() => (readOnly ? NO_SENDS : waitingSends(sends)), [sends, readOnly]);

    // The image viewer: its pictures are this chat's to hold, its being open is the stack's.
    const [lightbox, setLightbox] = useState<{ readonly images: readonly LightboxImage[]; readonly index: number } | null>(null);
    const items = useRef(feed.items);
    items.current = feed.items;
    const { onOpenLightbox, onCloseLightbox, lightboxOpen } = props;
    const openImage = useCallback(
        (image: ImageRef): void => {
            const turn = imageTurn(items.current, image.ref);
            const images = turn === null ? [{ image, at: 0 }] : turnImages(items.current, turn);
            const index = Math.max(0, images.findIndex((entry) => entry.image.ref === image.ref));
            setLightbox({ images, index });
            onOpenLightbox();
        },
        [onOpenLightbox]
    );
    useEffect(() => {
        if (!lightboxOpen) setLightbox(null);
    }, [lightboxOpen]);

    // T6, the file viewer: what it shows is this chat's to hold, its being open is the stack's.
    const [viewerTarget, setViewerTarget] = useState<ViewerTarget | null>(null);
    const { files, onOpenViewer, onCloseViewer } = props;
    const viewerOpen = props.viewerOpen === true;
    const agentKind = props.agent;
    const openFile = useCallback(
        (file: FileRef, line?: number | null): void => {
            setViewerTarget({ kind: 'file', file, provenance: fileProvenance(items.current, file.path, agentKind), line: line ?? null });
            onOpenViewer?.();
        },
        [onOpenViewer, agentKind]
    );
    const openImagePane = useCallback(
        (image: ImageRef): void => {
            setViewerTarget({ kind: 'image', image });
            onOpenViewer?.();
        },
        [onOpenViewer]
    );
    useEffect(() => {
        if (!viewerOpen) setViewerTarget(null);
    }, [viewerOpen]);
    const viewing = files !== undefined && files !== null && onOpenViewer !== undefined;

    const imageSource = useCallback((image: ImageRef, size: 'thumb' | 'full') => transport.imageURL(paneID, thread, image, size), [transport, paneID, thread]);
    const extra = props.actions;
    const { onWatchTerminal } = props;
    const actions = useMemo<Partial<ChatActions>>(
        () => ({
            imageSource,
            onOpenImage: openImage,
            onShowAll: showAll,
            onWatchTerminal,
            ...(extra?.onOpenFile !== undefined ? { onOpenFile: extra.onOpenFile } : viewing ? { onOpenFile: openFile } : {}),
            ...(extra?.onOpenSubagent === undefined ? {} : { onOpenSubagent: extra.onOpenSubagent }),
            ...(extra?.openLink === undefined ? {} : { openLink: extra.openLink }),
            ...(extra?.copyText === undefined ? {} : { copyText: extra.copyText })
        }),
        [imageSource, openImage, showAll, onWatchTerminal, extra, viewing, openFile]
    );

    const [initialOpen] = useState(() => openCache.get(cacheKey));

    // ── text size (§5.6) ──────────────────────────────────────────────────────────────────
    const phoneSize = useChatTextSize();
    const textSize = props.textSize ?? phoneSize;
    const onPinchTextSize = useCallback((size: number) => writeChatTextSize(size), []);

    // ── Find (T8) ─────────────────────────────────────────────────────────────────────────
    const [findOpen, setFindOpen] = useState(false);
    const [query, setQuery] = useState('');
    /** The match on screen, by identity, so a page arriving above or an append keeps it. */
    const [target, setTarget] = useState<ChatFindMatch | null>(null);
    const [findSeq, setFindSeq] = useState(0);
    const [seeking, setSeeking] = useState(0);
    const findField = useRef<HTMLInputElement | null>(null);
    const focusFind = useRef(false);
    const inputFocus = useRef(props.onInputFocusChange);
    inputFocus.current = props.onInputFocusChange;
    const matches = useMemo(() => (findOpen ? findInChat(feed.items, query, fullParts) : []), [findOpen, feed.items, query, fullParts]);
    const shown = target === null ? -1 : matches.findIndex((match) => match.item === target.item && match.occurrence === target.occurrence && match.part === target.part);
    const current = shown >= 0 ? shown : matches.length - 1;
    const currentMatch = current >= 0 ? (matches[current] ?? null) : null;
    const listFind = useMemo<ChatListFind | null>(() => (findOpen ? { query, match: currentMatch, seq: findSeq } : null), [findOpen, query, currentMatch, findSeq]);
    const goTo = useCallback((match: ChatFindMatch | null) => {
        setTarget(match);
        setFindSeq((seq) => seq + 1);
    }, []);
    const changeQuery = (next: string): void => {
        setQuery(next);
        setSeeking(0);
        // Start at the newest occurrence: the end of a conversation is what is being read.
        goTo(findInChat(feed.items, next, fullParts).at(-1) ?? null);
    };
    const step = (direction: 1 | -1): void => {
        if (matches.length === 0) return;
        goTo(matches[stepFind(current, matches.length, direction)] ?? null);
    };
    const closeFind = (): void => {
        inputFocus.current?.(false);
        setFindOpen(false);
        setQuery('');
        setTarget(null);
        setSeeking(0);
    };
    // Find… from ⋯: open with the field focused, inside the tap (the shell renders it in `flushSync`).
    const findRequest = props.findRequest ?? 0;
    const seenFind = useRef(findRequest);
    useLayoutEffect(() => {
        if (findRequest === seenFind.current) return;
        seenFind.current = findRequest;
        setSelecting(false);
        setFindOpen(true);
        focusFind.current = true;
    }, [findRequest]);
    useLayoutEffect(() => {
        if (!findOpen || !focusFind.current) return;
        focusFind.current = false;
        findField.current?.focus();
    }, [findOpen]);
    /*
     * "Earlier": page back until the part read holds a match older than the first one, or the start
     * of the conversation. One page at a time, as the list's own paging does.
     */
    const firstMatch = matches[0] ?? null;
    const seekFrom = useRef<ChatFindMatch | null>(null);
    const searchEarlier = (): void => {
        seekFrom.current = firstMatch;
        setSeeking(1);
        loadEarlier();
    };
    useEffect(() => {
        if (seeking === 0 || feed.paging === 'loading') return;
        const before = seekFrom.current;
        const at = before === null ? matches.length : matches.findIndex((match) => match.item === before.item && match.occurrence === before.occurrence && match.part === before.part);
        if (at > 0) {
            setSeeking(0);
            goTo(matches[at - 1] ?? null);
            return;
        }
        if (feed.older === null || feed.paging === 'error' || seeking > 40) {
            setSeeking(0);
            return;
        }
        setSeeking((count) => count + 1);
        loadEarlier();
        // `seeking` moves on with each page, which is what runs this again.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [feed.items.length, feed.paging, feed.older]);

    // ── Select text (T8) ──────────────────────────────────────────────────────────────────
    const [selecting, setSelecting] = useState(false);
    /** While selecting, a press on a thumbnail, a file or an Agent row opens nothing. */
    const selectingActions = useMemo<Partial<ChatActions>>(
        () => ({ ...actions, onOpenImage: () => undefined, onOpenFile: () => undefined, onOpenSubagent: () => undefined }),
        [actions]
    );
    const [copied, setCopied] = useState<string | null>(null);
    const selectRequest = props.selectRequest ?? 0;
    const seenSelect = useRef(selectRequest);
    useLayoutEffect(() => {
        if (selectRequest === seenSelect.current) return;
        seenSelect.current = selectRequest;
        setFindOpen(false);
        setSelecting(true);
        setCopied(null);
    }, [selectRequest]);
    const copyAll = (): void => {
        const text = chatPlainText(feed.items, props.agent);
        const copy = props.actions?.copyText;
        if (copy !== undefined) {
            copy(text);
            setCopied('Copied the chat as text');
            return;
        }
        void (globalThis.navigator?.clipboard?.writeText(text) ?? Promise.reject(new Error('no clipboard'))).then(
            () => setCopied('Copied the chat as text'),
            () => setCopied("Couldn't copy: this browser did not let the page use the clipboard")
        );
    };
    const onOpenChange = useCallback((open: ReadonlyMap<string, boolean>) => rememberOpen(cacheKey, open), [cacheKey]);

    const pending = pendingCall(feed.items, feed.pending, !readOnly && props.waiting && feed.status === 'ready');
    const start = feed.boundary > 0 ? null : feed.older === null ? (feed.status === 'ready' ? 'start' : null) : feed.paging === 'loading' ? 'loading' : feed.paging === 'error' ? 'error' : 'more';
    const agent = props.agent;
    const showList = feed.items.length > 0 || shownSends.length > 0;

    const { onTitle } = props;
    useEffect(() => {
        onTitle?.(feed.title);
    }, [onTitle, feed.title]);

    return (
        <div data-testid="phone-chat-view" data-chat-status={feed.status} data-chat-items={feed.items.length} data-connected={connected ? 'true' : 'false'} className="relative flex h-full min-h-0 flex-col" style={{ background: tokens.windowBackground }}>
            {!connected && showList ? <ChatNote testID="phone-chat-offline">Not connected to the host. Showing what was read.</ChatNote> : null}
            {feed.status === 'gone' && showList ? <ChatNote testID="phone-chat-gone">This conversation's transcript is gone. What was read stays here.</ChatNote> : null}
            {feed.status === 'error' && showList ? (
                <ChatNote testID="phone-chat-error" action={{ label: 'Try again', onClick: retry }}>
                    {`Couldn't follow the transcript: ${feed.message ?? 'the host said no'}`}
                </ChatNote>
            ) : null}
            <div className="min-h-0 flex-1">
                {showList ? (
                    <ChatList
                        items={feed.items}
                        agent={agent}
                        pending={pending}
                        running={props.running && feed.status === 'ready'}
                        workingSince={props.workingSince}
                        start={start}
                        onLoadEarlier={loadEarlier}
                        sends={shownSends}
                        bottomInset={props.bottomInset ?? 0}
                        fullParts={fullParts}
                        actions={selecting ? selectingActions : actions}
                        textSize={textSize}
                        onPinchTextSize={props.textSize === undefined ? onPinchTextSize : undefined}
                        find={listFind}
                        selecting={selecting}
                        {...(props.now === undefined ? {} : { now: props.now })}
                        {...(initialOpen === undefined ? {} : { initialOpen })}
                        onOpenChange={onOpenChange}
                    />
                ) : (
                    <ChatEmpty feed={feed} agent={agent} connected={connected} onRetry={retry} onTerminal={props.onWatchTerminal} />
                )}
            </div>
            {findOpen ? (
                <ChatBar testID="phone-chat-find" role="search">
                    <input
                        ref={findField}
                        type="search"
                        data-testid="phone-chat-find-field"
                        aria-label="Find in the chat"
                        placeholder="Find in the chat"
                        value={query}
                        enterKeyHint="search"
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck={false}
                        className="h-[38px] min-w-0 flex-1 rounded-[19px] px-[14px]"
                        // 16 px, or iOS zooms the page in when the field takes focus.
                        style={{ fontSize: 16, background: chatStyle.card, color: tokens.textPrimary, border: `1px solid ${chatStyle.cardBorder}`, outline: 'none' }}
                        onChange={(event) => changeQuery(event.target.value)}
                        onFocus={() => inputFocus.current?.(true)}
                        onBlur={(event) => {
                            // The window losing focus leaves the field the active element: not a leave.
                            if (event.currentTarget.ownerDocument.activeElement === event.currentTarget) return;
                            inputFocus.current?.(false);
                        }}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                                event.preventDefault();
                                step(event.shiftKey ? 1 : -1);
                            } else if (event.key === 'Escape') {
                                closeFind();
                            }
                        }}
                    />
                    <span data-testid="phone-chat-find-count" role="status" className="shrink-0 tabular-nums" style={{ fontSize: 12.5, color: tokens.textSecondary }}>
                        {seeking > 0 ? 'Searching…' : findCount(query, current, matches.length)}
                    </span>
                    {query.trim() !== '' && feed.older !== null && (matches.length === 0 || current === 0) ? (
                        <BarButton testID="phone-chat-find-earlier" label="Search earlier messages" disabled={seeking > 0} onPress={searchEarlier}>
                            Earlier
                        </BarButton>
                    ) : null}
                    <BarButton testID="phone-chat-find-previous" label="Previous match" disabled={matches.length === 0} round onPress={() => step(-1)}>
                        <ChatGlyph name="chevron-up" size={16} weight={2.4} />
                    </BarButton>
                    <BarButton testID="phone-chat-find-next" label="Next match" disabled={matches.length === 0} round onPress={() => step(1)}>
                        <ChatGlyph name="chevron-down" size={16} weight={2.4} />
                    </BarButton>
                    <BarButton testID="phone-chat-find-done" label="Close Find" accent onPress={closeFind}>
                        Done
                    </BarButton>
                </ChatBar>
            ) : null}
            {selecting ? (
                <ChatBar testID="phone-chat-select" role="toolbar" label="Select text">
                    <span className="min-w-0 flex-1" role="status" style={{ fontSize: 13, color: tokens.textSecondary }}>
                        {copied ?? 'Press and hold any words to select them.'}
                    </span>
                    <BarButton testID="phone-chat-select-copy" disabled={feed.items.length === 0} onPress={copyAll}>
                        Copy all
                    </BarButton>
                    <BarButton testID="phone-chat-select-done" label="Done selecting" accent onPress={() => setSelecting(false)}>
                        Done
                    </BarButton>
                </ChatBar>
            ) : null}
            {lightboxOpen && lightbox !== null ? (
                <Lightbox
                    images={lightbox.images}
                    index={lightbox.index}
                    onIndex={(index) => setLightbox((current) => (current === null ? null : { ...current, index }))}
                    onClose={onCloseLightbox}
                    agent={agent}
                    source={imageSource}
                    onOpenImagePane={extra?.onOpenImagePane ?? (viewing ? openImagePane : undefined)}
                    device={props.lightboxDevice}
                    reducedMotion={prefersReducedMotion()}
                />
            ) : null}
            {viewerOpen && viewerTarget !== null && files !== undefined && files !== null ? (
                <PhoneFileViewer host={files} agentPaneID={paneID} thread={thread === MAIN_THREAD ? undefined : thread} target={viewerTarget} onBack={() => onCloseViewer?.()} />
            ) : null}
        </div>
    );
}

/** A strip under the chat: Find's field and steps, or Select text's words and Copy all. */
function ChatBar(props: { readonly testID: string; readonly role: 'search' | 'toolbar'; readonly label?: string; readonly children: ReactNode }): ReactElement {
    return (
        <div
            role={props.role}
            aria-label={props.label}
            data-testid={props.testID}
            className="flex shrink-0 items-center gap-[6px] px-[10px] py-2"
            style={{ background: chatStyle.barFill, borderTop: `1px solid ${tokens.divider}` }}
        >
            {props.children}
        </div>
    );
}

function BarButton(props: {
    readonly testID: string;
    readonly label?: string | undefined;
    readonly disabled?: boolean | undefined;
    readonly round?: boolean | undefined;
    readonly accent?: boolean | undefined;
    readonly onPress: () => void;
    readonly children: ReactNode;
}): ReactElement {
    const accent = props.accent === true;
    return (
        <button
            type="button"
            data-testid={props.testID}
            aria-label={props.label}
            disabled={props.disabled === true}
            className={`flex h-[38px] shrink-0 items-center justify-center rounded-full font-semibold ${props.round === true ? 'w-[38px]' : 'px-[14px]'}`}
            style={{
                fontSize: 13.5,
                background: accent ? chatStyle.pillFill : chatStyle.barButton,
                border: `1px solid ${accent ? 'transparent' : chatStyle.cardBorder}`,
                color: accent ? chatStyle.pillText : tokens.textPrimary,
                opacity: props.disabled === true ? 0.4 : 1
            }}
            onClick={props.onPress}
        >
            {props.children}
        </button>
    );
}

/** A line over the conversation: the link is down, the transcript went, a follow failed. */
function ChatNote(props: { readonly testID: string; readonly children: string; readonly action?: { readonly label: string; readonly onClick: () => void } }): ReactElement {
    return (
        <div data-testid={props.testID} role="status" className="flex shrink-0 items-center gap-[10px] border-b px-[14px] py-[6px]" style={{ borderColor: tokens.divider, fontSize: chatFont(12.5), color: chatStyle.secondary }}>
            <span className="min-w-0 flex-1">{props.children}</span>
            {props.action === undefined ? null : (
                <button type="button" className="-my-[6px] flex min-h-[44px] shrink-0 items-center font-semibold" style={{ color: chatStyle.accent }} onClick={props.action.onClick}>
                    {props.action.label}
                </button>
            )}
        </div>
    );
}

/** What Chat says when it has no conversation to draw, and the way out of each state. */
function ChatEmpty(props: { readonly feed: ChatFeed; readonly agent: ChatAgent; readonly connected: boolean; readonly onRetry: () => void; readonly onTerminal: () => void }): ReactElement {
    const { feed } = props;
    const name = agentWord(props.agent);
    let title: string;
    let detail: string | null = null;
    let retry = false;
    if (!props.connected && feed.status === 'loading') {
        title = 'Not connected to the host';
        detail = 'The conversation shows here when the link is back.';
    } else {
        switch (feed.status) {
            case 'loading':
                title = 'Reading the conversation…';
                break;
            case 'ready':
                title = 'No messages yet';
                detail = `What you send to ${name} from here shows up as the conversation.`;
                break;
            case 'missing':
                title = 'Waiting for the transcript';
                detail = `${name} has not written it yet. It shows here as soon as it does.`;
                break;
            case 'gone':
                title = "This conversation's transcript is gone";
                detail = 'The terminal still has the pane.';
                break;
            case 'unsupported':
                title = 'Chat needs a newer Kelpi on this Mac';
                detail = 'Update Kelpi there to read this conversation here. The terminal works as it is.';
                break;
            case 'no-transcript':
                title = "Chat can't find this pane's transcript";
                detail = "It needs Kelpi's hooks in the agent. The terminal works as it is.";
                break;
            case 'error':
                title = "Couldn't read the conversation";
                detail = feed.message;
                retry = true;
                break;
        }
    }
    return (
        <div data-testid="phone-chat-empty" data-chat-status={feed.status} className="flex h-full flex-col items-center justify-center gap-[10px] px-[28px] text-center">
            <style>{CHAT_MOTION_CSS}</style>
            {feed.status === 'loading' ? <span aria-hidden className="kelpi-chat-pulse h-[8px] w-[8px] rounded-full" style={{ background: chatStyle.pulse }} /> : null}
            <p className="m-0 font-semibold" role="status" style={{ fontSize: chatFont(15), color: tokens.textPrimary }}>
                {title}
            </p>
            {detail === null ? null : (
                <p className="m-0" style={{ fontSize: chatFont(13.5), lineHeight: 1.45, color: tokens.textSecondary }}>
                    {detail}
                </p>
            )}
            <div className="mt-[4px] flex gap-[10px]">
                {retry ? (
                    <button type="button" data-testid="phone-chat-retry" className="flex h-[44px] items-center rounded-[12px] border px-[16px] font-semibold" style={{ borderColor: tokens.divider, color: chatStyle.accent, fontSize: chatFont(14) }} onClick={props.onRetry}>
                        Try again
                    </button>
                ) : null}
                {feed.status === 'loading' || feed.status === 'ready' ? null : (
                    <button type="button" data-testid="phone-chat-terminal" className="flex h-[44px] items-center rounded-[12px] border px-[16px] font-semibold" style={{ borderColor: tokens.divider, color: chatStyle.accent, fontSize: chatFont(14) }} onClick={props.onTerminal}>
                        Show the terminal
                    </button>
                )}
            </div>
        </div>
    );
}
