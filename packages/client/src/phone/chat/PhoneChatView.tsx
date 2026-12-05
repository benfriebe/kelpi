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
 * The states a transcript can be in each say what they are, in words, with the way out: reading
 * it, nothing in it yet, waiting for its file (Codex writes it lazily, §3.1), gone, a host from
 * before Chat (Terminal only, §3.7), and a failure with Try again. When the link drops, what was
 * read stays and a line says so; the follow resumes from its last cursor when the link is back.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';

import type { FileRef, ImageRef } from '@kelpi/core/transcript';

import { tokens } from '../../chrome/tokens';
import type { ChatActions } from './actions';
import { ChatList } from './ChatList';
import { imageTurn, pendingCall, turnImages, type ChatFeed, type LightboxImage } from './feed';
import { agentWord, type ChatAgent } from './format';
import { Lightbox, type LightboxDevice } from './Lightbox';
import { noteChatPrompts, reconcileChatSends, useChatSends, waitingSends } from './sends';
import { CHAT_MOTION_CSS, CHAT_TEXT_PX, chatFont, chatStyle } from './style';
import { MAIN_THREAD, type ChatTransport } from './transport';
import { useChatFeed } from './use-chat-feed';
import { PhoneFileViewer, type ViewerTarget } from '../viewer/PhoneFileViewer';
import { fileProvenance } from '../viewer/provenance';
import type { ViewerHost } from '../viewer/viewer-host';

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
     * file cards open nothing and the image viewer offers no "Image pane".
     */
    readonly files?: ViewerHost | null | undefined;
    /** The stack holds this chat's file viewer (Back closes it). */
    readonly viewerOpen?: boolean | undefined;
    /** Push the file viewer's stack entry (it takes the image viewer's place); `onCloseViewer` is Back. */
    readonly onOpenViewer?: (() => void) | undefined;
    readonly onCloseViewer?: (() => void) | undefined;
    /** The hooks for what later tasks open (files T6, subagents T8, the image pane C5). */
    readonly actions?: Partial<Pick<ChatActions, 'onOpenFile' | 'onOpenSubagent' | 'onOpenImagePane' | 'openLink' | 'copyText'>> | undefined;
    readonly textSize?: number | undefined;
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
    const cacheKey = `${hostKey}/${paneID}`;
    const { feed, connected, loadEarlier, retry, showAll, fullParts } = useChatFeed({ transport, paneID, cacheKey });

    // §5.4: the dock's messages, matched against the transcript as it catches up.
    const sends = useChatSends(cacheKey);
    useEffect(() => {
        noteChatPrompts(cacheKey, feed.items);
        reconcileChatSends(cacheKey, feed.items);
    }, [cacheKey, feed.items]);
    const settled = sends.some((send) => send.sentAt !== null);
    useEffect(() => {
        if (!settled) return;
        const timer = setInterval(() => reconcileChatSends(cacheKey, feed.items), SEND_SWEEP_MS);
        return () => clearInterval(timer);
    }, [settled, cacheKey, feed.items]);
    const shownSends = useMemo(() => waitingSends(sends), [sends]);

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
        (file: FileRef): void => {
            setViewerTarget({ kind: 'file', file, provenance: fileProvenance(items.current, file.path, agentKind) });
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

    const imageSource = useCallback((image: ImageRef, size: 'thumb' | 'full') => transport.imageURL(paneID, MAIN_THREAD, image, size), [transport, paneID]);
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
    const onOpenChange = useCallback((open: ReadonlyMap<string, boolean>) => rememberOpen(cacheKey, open), [cacheKey]);

    const pending = pendingCall(feed.items, feed.pending, props.waiting && feed.status === 'ready');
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
                        actions={actions}
                        textSize={props.textSize ?? CHAT_TEXT_PX}
                        {...(props.now === undefined ? {} : { now: props.now })}
                        {...(initialOpen === undefined ? {} : { initialOpen })}
                        onOpenChange={onOpenChange}
                    />
                ) : (
                    <ChatEmpty feed={feed} agent={agent} connected={connected} onRetry={retry} onTerminal={props.onWatchTerminal} />
                )}
            </div>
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
                <PhoneFileViewer host={files} agentPaneID={paneID} target={viewerTarget} onBack={() => onCloseViewer?.()} />
            ) : null}
        </div>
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
