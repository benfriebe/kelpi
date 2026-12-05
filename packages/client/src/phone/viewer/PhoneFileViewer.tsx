/**
 * The phone's file viewer (CHAT-VIEW.md §5.2, C5, mockup `05-file-viewer`; phone Chat T6): a
 * screen pushed over Chat when a file card, a diff's header, a "Files changed" chip or the image
 * viewer's "Image pane" is tapped.
 *
 *   header   "‹ Chat" (Back, one level of the phone's stack, as the image viewer is), the file's
 *            name, and where it came from ("docs · written by Claude"); ⋯ has Copy path and, for
 *            text, Wrap lines
 *   body     the file, drawn by the components every client already has, unchanged: the markdown
 *            preview (`MarkdownPane`), the image pane (`ImagePane`), the csv grid (`CsvPane`, read
 *            only), and for code and plain text the editor's read-only view (`PlainTextEditor`
 *            with its line numbers). A binary file says so.
 *   foot     what it is ("Markdown preview · read only") and "Open on the Mac"
 *
 * What it shows is a VIEWER PANE (`viewer-host.ts`): `transcript-file` checks the file and opens
 * a pane for this connection outside every layout, so the Mac's layout and focus never move. The
 * screen closes it when it goes (`viewer-close`), tells the daemon it is still on screen once a
 * minute while the page is visible (`viewer-seen`; ten minutes unseen and the daemon lets it go),
 * and opens the file again when the link comes back or the daemon says the pane is gone.
 *
 * "Open on the Mac" is the one thing here that changes the Mac: the existing `open` verb, beside the
 * agent's pane, in the background. It is the person's explicit choice. From a paired phone the
 * daemon allows it for exactly the files this viewer may open (socket-handlers.md §8.1.1): it is off
 * when the viewer was refused a file (`not-allowed`), and any other refusal shows as a notice.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import type { FileRef, ImageRef } from '@kelpi/core/transcript';
import { TRANSCRIPT_WIRE_LIMITS } from '@kelpi/protocol';

import { tokens } from '../../chrome/tokens';
import { createContentClient, type ContentApi } from '../../content/client';
import { createCsvClient, type CsvApi } from '../../content/csv/csv-client';
import { CsvPane } from '../../content/csv/CsvPane';
import { ImagePane } from '../../content/ImagePane';
import { MarkdownPane } from '../../content/MarkdownPane';
import { PlainTextEditor } from '../../content/PlainTextEditor';
import { useContent } from '../../content/useContent';
import { ChatGlyph } from '../chat/glyphs';
import { baseName, folderOf } from '../chat/format';
import { chatStyle } from '../chat/style';
import { PhoneGlyph } from '../glyphs';
import { ViewerError, type ViewerHost, type ViewerOpened } from './viewer-host';

/** What the viewer was opened on: a file the chat named, or one of its pictures. */
export type ViewerTarget =
    | { readonly kind: 'file'; readonly file: FileRef; readonly provenance: string | null }
    | { readonly kind: 'image'; readonly image: ImageRef };

export interface PhoneFileViewerProps {
    readonly host: ViewerHost;
    /** The agent pane whose chat opened it. */
    readonly agentPaneID: string;
    readonly thread?: string | undefined;
    readonly target: ViewerTarget;
    /** Back: the stack's way out (`navWithoutViewer`). */
    readonly onBack: () => void;
    /** Test seam: how often it says it is on screen (default one minute). */
    readonly seenEveryMs?: number | undefined;
    /** Test seam: copying the path. */
    readonly copyText?: ((text: string) => void) | undefined;
    /** Test seam: the content and csv clients a viewer pane is read through (default: the host's runtime). */
    readonly clients?: ViewerClients | undefined;
}

/** The content (and csv) client one viewer pane is read through, disposed with it. */
export interface ViewerClients {
    content(): ContentApi & { dispose(): void };
    csv(): CsvApi & { dispose(): void };
}

type Shown =
    | { readonly state: 'loading' }
    | { readonly state: 'ready'; readonly opened: ViewerOpened }
    | { readonly state: 'error'; readonly error: ViewerError };

/** "Markdown preview · read only": the foot's words for each viewer. */
export function viewerLabel(viewer: ViewerOpened['viewer'] | null): string {
    switch (viewer) {
        case 'markdown':
            return 'Markdown preview · read only';
        case 'image':
            return 'Image · read only';
        case 'csv':
            return 'Table · read only';
        case 'text':
            return 'Text · read only';
        case 'none':
            return "Can't show this file here";
        default:
            return 'Read only';
    }
}

/** "docs · written by Claude": the folder it sits in and what the agent did to it; a picture's size. */
export function viewerSubtitle(target: ViewerTarget): string {
    if (target.kind === 'image') {
        const { width, height } = target.image;
        return width === null || height === null ? 'a picture in the chat' : `${String(width)} × ${String(height)} · a picture in the chat`;
    }
    const folder = folderOf(target.file.display).replace(/\/$/, '');
    return [folder, target.provenance].filter((part): part is string => part !== null && part !== '').join(' · ');
}

function viewerTitle(target: ViewerTarget): string {
    return target.kind === 'file' ? baseName(target.file.display) : target.image.source || 'Picture';
}

function defaultCopy(text: string): void {
    void globalThis.navigator?.clipboard?.writeText(text).catch(() => undefined);
}

/** The Mac's glyph, for "Open on the Mac" (the mockup's monitor). */
function MacGlyph(): ReactElement {
    return (
        <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0" data-glyph="mac">
            <path d="M3 5h18v11H3zM8 20h8M12 16v4" />
        </svg>
    );
}

export function PhoneFileViewer(props: PhoneFileViewerProps): ReactElement {
    const { host, agentPaneID, target, onBack } = props;
    const thread = props.thread;
    const runtime = host.runtime;
    const [shown, setShown] = useState<Shown>({ state: 'loading' });
    /** Bumped to open the file again: the link came back, or the daemon let the pane go. */
    const [generation, setGeneration] = useState(0);
    const held = useRef<string | null>(null);

    const source = useMemo(
        () => (target.kind === 'file' ? ({ kind: 'path', path: target.file.path } as const) : ({ kind: 'image', ref: target.image.ref } as const)),
        [target]
    );

    useEffect(() => {
        let live = true;
        setShown({ state: 'loading' });
        host.open({ paneID: agentPaneID, thread, source }).then(
            (opened) => {
                if (!live) {
                    if (opened.pane !== null) host.close(opened.pane.paneID);
                    return;
                }
                held.current = opened.pane?.paneID ?? null;
                setShown({ state: 'ready', opened });
            },
            (error: unknown) => {
                if (!live) return;
                setShown({ state: 'error', error: error instanceof ViewerError ? error : new ViewerError('refused', String(error)) });
            }
        );
        return () => {
            live = false;
            const pane = held.current;
            held.current = null;
            if (pane !== null) host.close(pane);
        };
    }, [host, agentPaneID, thread, source, generation]);

    // A dropped link closed the pane on the daemon: open the file again when it is back.
    useEffect(() => {
        let welcomed = (runtime.connection as { readonly isConnected?: boolean }).isConnected === true;
        return runtime.connection.on('welcome', () => {
            if (welcomed) setGeneration((value) => value + 1);
            welcomed = true;
        });
    }, [runtime]);

    // On screen: say so every minute, and at once when the page comes back into view.
    const paneID = shown.state === 'ready' ? (shown.opened.pane?.paneID ?? null) : null;
    useEffect(() => {
        if (paneID === null) return;
        let live = true;
        const visible = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden';
        const tell = (): void => {
            if (!visible()) return;
            void host.seen(paneID).then((open) => {
                if (live && !open) setGeneration((value) => value + 1);
            });
        };
        const timer = setInterval(tell, props.seenEveryMs ?? TRANSCRIPT_WIRE_LIMITS.viewerSeenEveryMs);
        const onVisibility = (): void => tell();
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            live = false;
            clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [host, paneID, props.seenEveryMs]);

    // A screen of its own: a screen reader starts at Back, and Escape (a keyboard) goes back.
    const backButton = useRef<HTMLButtonElement | null>(null);
    const back = useRef(onBack);
    back.current = onBack;
    useEffect(() => {
        backButton.current?.focus({ preventScroll: true });
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') back.current();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const [menu, setMenu] = useState(false);
    const [wrap, setWrap] = useState(true);
    const [notice, setNotice] = useState<string | null>(null);
    useEffect(() => {
        if (notice === null) return;
        const timer = setTimeout(() => setNotice(null), 2500);
        return () => clearTimeout(timer);
    }, [notice]);

    const path = shown.state === 'ready' ? shown.opened.path : target.kind === 'file' ? target.file.path : null;
    /*
     * What "Open on the Mac" names: a file as the transcript names it (the daemon resolves its
     * links and opens what it checked), a picture by its copy. The daemon holds a phone's open to
     * the viewer's own rules (socket-handlers.md §8.1.1), so a file the viewer was not allowed to
     * show cannot go to the Mac either, and the button says so by being off.
     */
    const macPath = target.kind === 'file' ? target.file.path : shown.state === 'ready' ? shown.opened.path : null;
    const macRefused = shown.state === 'error' && shown.error.code === 'not-allowed';
    const [opening, setOpening] = useState(false);
    const openOnMac = useCallback((): void => {
        if (macPath === null || macRefused || opening) return;
        setOpening(true);
        host.openOnMac(macPath, agentPaneID, thread).then(
            () => {
                setOpening(false);
                setNotice('Opened on the Mac, beside the agent.');
            },
            (error: unknown) => {
                setOpening(false);
                setNotice(error instanceof Error ? `Couldn't open it on the Mac: ${error.message}` : "Couldn't open it on the Mac.");
            }
        );
    }, [host, macPath, macRefused, agentPaneID, thread, opening]);

    const copyPath = (): void => {
        setMenu(false);
        if (path === null) return;
        (props.copyText ?? defaultCopy)(path);
        setNotice('Copied the path.');
    };

    const viewer = shown.state === 'ready' ? shown.opened.viewer : null;
    const title = viewerTitle(target);
    const subtitle = viewerSubtitle(target);

    const body = (
        <div
            role="dialog"
            aria-modal="true"
            aria-label={`${title}, read only`}
            data-testid="phone-file-viewer"
            data-state={shown.state}
            data-viewer={viewer ?? ''}
            data-viewer-pane={paneID ?? ''}
            className="fixed inset-0 z-[60] flex flex-col"
            style={{ background: tokens.windowBackground, color: tokens.textPrimary, paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
        >
            <header className="relative flex h-[56px] shrink-0 items-center border-b px-[6px]" style={{ borderColor: tokens.divider }}>
                <button ref={backButton} type="button" data-testid="phone-file-viewer-back" aria-label="Back to the chat" className="z-10 flex h-[44px] shrink-0 items-center gap-[2px] pr-[10px] pl-[6px] text-[17px]" style={{ color: tokens.accent }} onClick={onBack}>
                    <PhoneGlyph name="chevron-left" size={22} weight={2.2} />
                    Chat
                </button>
                <div className="pointer-events-none absolute inset-x-[96px] top-0 flex h-full min-w-0 flex-col items-center justify-center">
                    <h1 data-testid="phone-file-viewer-title" className="m-0 max-w-full truncate text-[16px] leading-[20px] font-semibold">
                        {title}
                    </h1>
                    {subtitle === '' ? null : (
                        <p data-testid="phone-file-viewer-subtitle" className="m-0 max-w-full truncate text-[12.5px] leading-[16px]" style={{ color: tokens.textSecondary }}>
                            {subtitle}
                        </p>
                    )}
                </div>
                <span className="flex-1" />
                <button type="button" data-testid="phone-file-viewer-menu" aria-label="More" aria-expanded={menu} className="z-10 flex h-[44px] w-[44px] shrink-0 items-center justify-center" style={{ color: tokens.textSecondary }} onClick={() => setMenu((open) => !open)}>
                    <PhoneGlyph name="ellipsis" size={22} weight={3} />
                </button>
                {menu ? (
                    <div role="menu" data-testid="phone-file-viewer-menu-sheet" className="absolute top-[50px] right-[8px] z-20 flex min-w-[200px] flex-col overflow-hidden rounded-[12px] border" style={{ background: tokens.surfaceBackground, borderColor: tokens.divider }}>
                        <MenuItem testID="phone-file-viewer-copy-path" onClick={copyPath}>
                            Copy path
                        </MenuItem>
                        {viewer === 'text' ? (
                            <MenuItem
                                testID="phone-file-viewer-wrap"
                                onClick={() => {
                                    setMenu(false);
                                    setWrap((on) => !on);
                                }}
                            >
                                {wrap ? "Don't wrap lines" : 'Wrap lines'}
                            </MenuItem>
                        ) : null}
                    </div>
                ) : null}
            </header>
            <div data-testid="phone-file-viewer-body" className="relative min-h-0 flex-1">
                <ViewerBody shown={shown} host={host} clients={props.clients} wrap={wrap} name={title} onRetry={() => setGeneration((value) => value + 1)} />
                {notice === null ? null : (
                    <div role="status" data-testid="phone-file-viewer-notice" className="absolute inset-x-[16px] bottom-[12px] rounded-[12px] px-[14px] py-[10px] text-center text-[14px]" style={{ background: tokens.surfaceBackground, border: `1px solid ${tokens.divider}` }}>
                        {notice}
                    </div>
                )}
            </div>
            <footer className="flex h-[60px] shrink-0 items-center gap-[10px] border-t pr-[12px] pl-[16px]" style={{ borderColor: tokens.divider }}>
                <span data-testid="phone-file-viewer-kind" className="min-w-0 flex-1 truncate text-[12.5px]" style={{ color: tokens.textTertiary }}>
                    {shown.state === 'error' ? 'Not shown here' : viewerLabel(viewer)}
                </span>
                <button
                    type="button"
                    data-testid="phone-file-viewer-mac"
                    disabled={macPath === null || macRefused || opening}
                    className="flex h-[44px] shrink-0 items-center gap-[7px] rounded-[22px] border px-[14px] text-[14.5px] font-semibold disabled:opacity-50"
                    style={{ borderColor: tokens.divider, color: tokens.textPrimary }}
                    onClick={openOnMac}
                >
                    <MacGlyph />
                    Open on the Mac
                </button>
            </footer>
        </div>
    );
    return typeof document === 'undefined' ? body : createPortal(body, document.body);
}

function MenuItem(props: { readonly testID: string; readonly onClick: () => void; readonly children: ReactNode }): ReactElement {
    return (
        <button type="button" role="menuitem" data-testid={props.testID} className="flex h-[44px] items-center px-[14px] text-left text-[15px]" style={{ color: tokens.textPrimary }} onClick={props.onClick}>
            {props.children}
        </button>
    );
}

/** The file itself, or why it is not here. */
function ViewerBody(props: { readonly shown: Shown; readonly host: ViewerHost; readonly clients: ViewerClients | undefined; readonly wrap: boolean; readonly name: string; readonly onRetry: () => void }): ReactElement {
    const { shown } = props;
    if (shown.state === 'loading') return <ViewerNote testID="phone-file-viewer-loading" title="Opening…" />;
    if (shown.state === 'error') {
        const { error } = shown;
        const title =
            error.code === 'not-allowed'
                ? "Kelpi won't show this on a phone"
                : error.code === 'too-large'
                  ? 'Too large to show here'
                  : error.code === 'missing'
                    ? 'This file is not there any more'
                    : error.code === 'unsupported'
                      ? 'Viewing files needs a newer Kelpi on this Mac'
                      : error.code === 'disconnected'
                        ? 'Not connected to the host'
                        : "Couldn't open the file";
        return <ViewerNote testID="phone-file-viewer-error" title={title} detail={error.message} code={error.code} onRetry={error.code === 'refused' || error.code === 'disconnected' ? props.onRetry : undefined} />;
    }
    const { opened } = shown;
    if (opened.pane === null || opened.viewer === 'none') {
        return <ViewerNote testID="phone-file-viewer-binary" title={`${props.name} is not text or a picture`} detail="Open it on the Mac to see it." />;
    }
    return <ViewerPane key={opened.pane.paneID} opened={opened} pane={opened.pane} host={props.host} clients={props.clients} wrap={props.wrap} />;
}

/** One viewer pane, drawn by the component its type has everywhere else. */
function ViewerPane(props: {
    readonly opened: ViewerOpened;
    readonly pane: NonNullable<ViewerOpened['pane']>;
    readonly host: ViewerHost;
    readonly clients: ViewerClients | undefined;
    readonly wrap: boolean;
}): ReactElement | null {
    const { pane, host, opened } = props;
    const runtime = host.runtime;
    const make = props.clients;
    // A content client (and a csv one for a table) per viewer pane, gone with it.
    const [clients, setClients] = useState<{ readonly id: string; readonly content: ContentApi & { dispose(): void }; readonly csv: (CsvApi & { dispose(): void }) | null } | null>(null);
    useEffect(() => {
        const content = make?.content() ?? createContentClient({ connection: runtime.connection, commands: runtime.commands });
        const csv = pane.type !== 'csv' ? null : (make?.csv() ?? createCsvClient({ connection: runtime.connection, commands: runtime.commands }));
        setClients({ id: pane.paneID, content, csv });
        return () => {
            content.dispose();
            csv?.dispose();
        };
    }, [runtime, make, pane.paneID, pane.type]);

    if (pane.type === 'image') {
        return (
            <div className="h-full" data-testid="phone-file-viewer-image">
                <ImagePane runtime={runtime} paneID={pane.paneID} filePath={pane.filePath} phone focused visible />
            </div>
        );
    }
    if (clients === null || clients.id !== pane.paneID) return null;
    if (pane.type === 'csv' && clients.csv !== null) {
        return (
            <div className="h-full" data-testid="phone-file-viewer-csv">
                <CsvPane paneID={pane.paneID} csv={clients.csv} content={clients.content} editing={false} filePath={pane.filePath} phone focused visible />
            </div>
        );
    }
    if (opened.viewer === 'text') return <ViewerText paneID={pane.paneID} content={clients.content} wrap={props.wrap} name={opened.name} />;
    return (
        <div className="h-full" data-testid="phone-file-viewer-markdown">
            <MarkdownPane paneID={pane.paneID} content={clients.content} focused visible />
        </div>
    );
}

/** Code and plain text: the editor's read-only view, line numbers on, wrapping by default. */
function ViewerText(props: { readonly paneID: string; readonly content: ContentApi; readonly wrap: boolean; readonly name: string }): ReactElement {
    const { state, error } = useContent(props.content, props.paneID);
    if (state === null) return error === null ? <ViewerNote testID="phone-file-viewer-loading" title="Opening…" /> : <ViewerNote testID="phone-file-viewer-error" title="Couldn't read the file" detail={error} />;
    if (!state.loaded) return <ViewerNote testID="phone-file-viewer-error" title="Couldn't read the file" detail={state.error ?? 'The host could not read it.'} />;
    return (
        <div className="h-full" data-testid="phone-file-viewer-text">
            <PlainTextEditor
                paneID={props.paneID}
                ariaLabel={`The text of ${props.name}`}
                value={state.text ?? ''}
                onChange={() => undefined}
                readOnly
                showGutter
                wrap={props.wrap ? 'soft' : 'off'}
                isDark={state.isDark}
                focused={false}
                visible
            />
        </div>
    );
}

function ViewerNote(props: { readonly testID: string; readonly title: string; readonly detail?: string | undefined; readonly code?: string | undefined; readonly onRetry?: (() => void) | undefined }): ReactElement {
    return (
        <div data-testid={props.testID} data-code={props.code} className="flex h-full flex-col items-center justify-center gap-[10px] px-[28px] text-center">
            <span aria-hidden style={{ color: chatStyle.dim }}>
                <ChatGlyph name="doc" size={28} weight={1.6} />
            </span>
            <p role="status" className="m-0 text-[15px] font-semibold" style={{ color: tokens.textPrimary }}>
                {props.title}
            </p>
            {props.detail === undefined ? null : (
                <p className="m-0 text-[13.5px] leading-[1.45]" style={{ color: tokens.textSecondary }}>
                    {props.detail}
                </p>
            )}
            {props.onRetry === undefined ? null : (
                <button type="button" data-testid="phone-file-viewer-retry" className="mt-[4px] flex h-[44px] items-center rounded-[12px] border px-[16px] text-[14px] font-semibold" style={{ borderColor: tokens.divider, color: tokens.accent }} onClick={props.onRetry}>
                    Try again
                </button>
            )}
        </div>
    );
}
