/**
 * The phone's file viewer (CHAT-VIEW.md §5.2, C5, mockup `05-file-viewer`; phone Chat T6): a
 * screen pushed over Chat when a file card, a diff's header, a "Files changed" chip or the image
 * viewer's "Image pane" is tapped.
 *
 *   header   "‹ Chat" (Back, one level of the phone's stack, as the image viewer is), the file's
 *            name, and where it came from ("docs · written by Claude"); ⋯ has Copy path, for text
 *            Find… and Wrap lines, and for a table "First row is a header" and Go to row…
 *   body     the file, drawn by the components every client already has: the markdown preview
 *            (`MarkdownPane`, in the phone's type, `markdown-type.ts`), the image pane
 *            (`ImagePane`, which follows the file), the csv grid (`CsvPane`, read only, with its
 *            quiet status line: no desktop bar), and for code and plain text the editor's
 *            read-only view (`PlainTextEditor` with its line numbers, opened at the line the chat
 *            named: a Read's first line, an Edit's first change). A binary file says so.
 *   foot     what it is ("Markdown preview · read only") and "Open on the Mac"
 *
 * Find… and Go to row… draw a bar under the header whose field takes the caret INSIDE the tap
 * (`flushSync`), the only focus iOS raises the keyboard for.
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

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactElement, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';

import type { FileRef, ImageRef } from '@kelpi/core/transcript';
import { TRANSCRIPT_WIRE_LIMITS } from '@kelpi/protocol';

import { tokens } from '../../chrome/tokens';
import { createContentClient, type ContentApi } from '../../content/client';
import { useCsvChromeFacts } from '../../content/csv/chrome-facts';
import { createCsvClient, type CsvApi } from '../../content/csv/csv-client';
import { CsvPane } from '../../content/csv/CsvPane';
import { ImagePane } from '../../content/ImagePane';
import { MarkdownPane } from '../../content/MarkdownPane';
import { PlainTextEditor, type EditorFindBar } from '../../content/PlainTextEditor';
import { useContent } from '../../content/useContent';
import { ChatGlyph } from '../chat/glyphs';
import { baseName, folderOf } from '../chat/format';
import { chatStyle } from '../chat/style';
import { PhoneGlyph } from '../glyphs';
import { PHONE_MARKDOWN_STYLE } from './markdown-type';
import { ViewerError, type ViewerHost, type ViewerOpened } from './viewer-host';

/**
 * What the viewer was opened on: a file the chat named (and the line to open it at, when the chat
 * knows one), or one of its pictures.
 */
export type ViewerTarget =
    | { readonly kind: 'file'; readonly file: FileRef; readonly provenance: string | null; readonly line?: number | null | undefined }
    | { readonly kind: 'image'; readonly image: ImageRef };

/**
 * The line a code or text viewer opens at: the one the chat gave (an Edit's first change, from
 * its diff's line numbers), else a partial Read's first line (`FileRef.lines`, from the Read's
 * `offset`), else none (the top).
 */
export function viewerOpenLine(target: ViewerTarget): number | null {
    if (target.kind !== 'file') return null;
    const line = target.line ?? target.file.lines?.from ?? null;
    return line !== null && Number.isFinite(line) && line >= 1 ? Math.floor(line) : null;
}

/** "42" for Go to row…: a positive whole number, else null. */
export function parseRowNumber(raw: string): number | null {
    const text = raw.replace(/[,\s]/g, '');
    if (!/^\d+$/.test(text)) return null;
    const row = Number.parseInt(text, 10);
    return Number.isSafeInteger(row) && row >= 1 ? row : null;
}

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

    /** The Go to row bar (a table's), keyed by its open request; null when it is not drawn. */
    const [goBar, setGoBar] = useState<number | null>(null);

    // ── Find… (text) ──────────────────────────────────────────────────────────────────────
    // The editor's own find, drawn as the phone's bar: a bump opens it, inside the tap.
    const [findToken, setFindToken] = useState(0);
    const findField = useRef<HTMLInputElement | null>(null);
    const openFind = (): void => {
        flushSync(() => {
            setMenu(false);
            setGoBar(null);
            setFindToken((token) => token + 1);
        });
        // Still inside the tap: the bar is drawn, and its field takes the caret here too.
        findField.current?.focus();
    };

    // ── a table: its header row and Go to row… ────────────────────────────────────────────
    const csvPaneID = viewer === 'csv' ? paneID : null;
    const csvFacts = useCsvChromeFacts(csvPaneID);
    const csvApi = useRef<CsvApi | null>(null);
    const toggleHeaderRow = (): void => {
        setMenu(false);
        const api = csvApi.current;
        if (csvPaneID === null || api === null || csvFacts === null) return;
        api.setHeaderRow(csvPaneID, !csvFacts.headerRow).catch((error: unknown) => {
            setNotice(error instanceof Error ? `Couldn't change the header row: ${error.message}` : "Couldn't change the header row.");
        });
    };
    const [goToRow, setGoToRow] = useState<{ readonly row: number; readonly seq: number } | undefined>(undefined);
    const goField = useRef<HTMLInputElement | null>(null);
    const openGoTo = (): void => {
        flushSync(() => {
            setMenu(false);
            setGoBar((seq) => (seq ?? 0) + 1);
        });
        goField.current?.focus();
    };
    const goTo = (row: number): void => {
        setGoToRow((current) => ({ row, seq: (current?.seq ?? 0) + 1 }));
        goField.current?.blur();
        setGoBar(null);
    };
    // A different file has none of this one's bars.
    useEffect(() => {
        setGoBar(null);
    }, [paneID]);

    const body = (
        <div
            role="dialog"
            aria-modal="true"
            aria-label={`${title}, read only`}
            data-testid="phone-file-viewer"
            data-state={shown.state}
            data-viewer={viewer ?? ''}
            data-viewer-pane={paneID ?? ''}
            data-open-line={viewerOpenLine(target) ?? ''}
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
                    <div role="menu" data-testid="phone-file-viewer-menu-sheet" className="absolute top-[50px] right-[8px] z-20 flex min-w-[220px] flex-col overflow-hidden rounded-[12px] border" style={{ background: tokens.surfaceBackground, borderColor: tokens.divider }}>
                        {viewer === 'text' ? (
                            <MenuItem testID="phone-file-viewer-find" onClick={openFind}>
                                Find…
                            </MenuItem>
                        ) : null}
                        {viewer === 'csv' ? (
                            <>
                                <MenuItem testID="phone-file-viewer-header-row" checked={csvFacts?.headerRow ?? false} disabled={csvFacts === null} onClick={toggleHeaderRow}>
                                    First row is a header
                                </MenuItem>
                                <MenuItem testID="phone-file-viewer-go-to-row" onClick={openGoTo}>
                                    Go to row…
                                </MenuItem>
                            </>
                        ) : null}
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
                <ViewerBody
                    shown={shown}
                    host={host}
                    clients={props.clients}
                    wrap={wrap}
                    name={title}
                    onRetry={() => setGeneration((value) => value + 1)}
                    line={viewerOpenLine(target)}
                    findToken={findToken}
                    findField={findField}
                    csvApi={csvApi}
                    goToRow={goToRow}
                    goBar={goBar === null ? null : <GoToRowBar key={goBar} field={goField} onGo={goTo} onClose={() => setGoBar(null)} />}
                />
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

function MenuItem(props: { readonly testID: string; readonly onClick: () => void; readonly children: ReactNode; readonly checked?: boolean | undefined; readonly disabled?: boolean | undefined }): ReactElement {
    const checkable = props.checked !== undefined;
    return (
        <button
            type="button"
            role={checkable ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked={checkable ? props.checked : undefined}
            data-testid={props.testID}
            disabled={props.disabled === true}
            className="flex h-[44px] items-center gap-[10px] px-[14px] text-left text-[15px] disabled:opacity-50"
            style={{ color: tokens.textPrimary }}
            onClick={props.onClick}
        >
            <span className="min-w-0 flex-1">{props.children}</span>
            {checkable ? (
                <span aria-hidden className="flex w-[18px] shrink-0 justify-center" style={{ color: tokens.accent, visibility: props.checked === true ? 'visible' : 'hidden' }}>
                    <PhoneGlyph name="check" size={18} weight={2.4} />
                </span>
            ) : null}
        </button>
    );
}

/** What the screen hands its body beyond the file: the line, Find, the table's controls. */
interface BodyExtras {
    /** The line a code or text viewer opens at (`viewerOpenLine`). */
    readonly line: number | null;
    /** Bumped by Find…. */
    readonly findToken: number;
    readonly findField: MutableRefObject<HTMLInputElement | null>;
    /** The csv client of the table on screen, for the header row from ⋯. */
    readonly csvApi: MutableRefObject<CsvApi | null>;
    readonly goToRow: { readonly row: number; readonly seq: number } | undefined;
    /** The Go to row bar, when it is open. */
    readonly goBar: ReactNode;
}

/** The file itself, or why it is not here. */
function ViewerBody(props: { readonly shown: Shown; readonly host: ViewerHost; readonly clients: ViewerClients | undefined; readonly wrap: boolean; readonly name: string; readonly onRetry: () => void } & BodyExtras): ReactElement {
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
    return (
        <ViewerPane
            key={opened.pane.paneID}
            opened={opened}
            pane={opened.pane}
            host={props.host}
            clients={props.clients}
            wrap={props.wrap}
            line={props.line}
            findToken={props.findToken}
            findField={props.findField}
            csvApi={props.csvApi}
            goToRow={props.goToRow}
            goBar={props.goBar}
        />
    );
}

/** One viewer pane, drawn by the component its type has everywhere else. */
function ViewerPane(
    props: {
        readonly opened: ViewerOpened;
        readonly pane: NonNullable<ViewerOpened['pane']>;
        readonly host: ViewerHost;
        readonly clients: ViewerClients | undefined;
        readonly wrap: boolean;
    } & BodyExtras
): ReactElement | null {
    const { pane, host, opened, csvApi } = props;
    const runtime = host.runtime;
    const make = props.clients;
    // A content client (and a csv one for a table) per viewer pane, gone with it.
    const [clients, setClients] = useState<{ readonly id: string; readonly content: ContentApi & { dispose(): void }; readonly csv: (CsvApi & { dispose(): void }) | null } | null>(null);
    useEffect(() => {
        const content = make?.content() ?? createContentClient({ connection: runtime.connection, commands: runtime.commands });
        const csv = pane.type !== 'csv' ? null : (make?.csv() ?? createCsvClient({ connection: runtime.connection, commands: runtime.commands }));
        setClients({ id: pane.paneID, content, csv });
        csvApi.current = csv;
        return () => {
            if (csvApi.current === csv) csvApi.current = null;
            content.dispose();
            csv?.dispose();
        };
    }, [runtime, make, pane.paneID, pane.type, csvApi]);

    if (pane.type === 'image') {
        return (
            <div className="h-full" data-testid="phone-file-viewer-image">
                <ImagePane runtime={runtime} paneID={pane.paneID} filePath={pane.filePath} phone focused visible />
            </div>
        );
    }
    if (clients === null || clients.id !== pane.paneID) return null;
    if (pane.type === 'csv' && clients.csv !== null) {
        // The grid's desktop status bar is not drawn: ⋯ has the header row and Go to row.
        return (
            <div className="flex h-full flex-col" data-testid="phone-file-viewer-csv">
                {props.goBar}
                <div className="min-h-0 flex-1">
                    <CsvPane paneID={pane.paneID} csv={clients.csv} content={clients.content} editing={false} filePath={pane.filePath} phone focused visible statusLine="quiet" goToRow={props.goToRow} />
                </div>
            </div>
        );
    }
    if (opened.viewer === 'text') {
        return <ViewerText paneID={pane.paneID} content={clients.content} wrap={props.wrap} name={opened.name} line={props.line} findToken={props.findToken} findField={props.findField} />;
    }
    return (
        <div className="h-full" data-testid="phone-file-viewer-markdown">
            <MarkdownPane paneID={pane.paneID} content={clients.content} focused visible documentStyle={PHONE_MARKDOWN_STYLE} />
        </div>
    );
}

/**
 * Code and plain text: the editor's read-only view, line numbers on, wrapping by default, opened
 * at the chat's line, and its find drawn as the phone's bar under the header.
 */
function ViewerText(props: {
    readonly paneID: string;
    readonly content: ContentApi;
    readonly wrap: boolean;
    readonly name: string;
    readonly line: number | null;
    readonly findToken: number;
    readonly findField: MutableRefObject<HTMLInputElement | null>;
}): ReactElement {
    const { state, error } = useContent(props.content, props.paneID);
    const { findField } = props;
    const renderFindBar = useCallback((bar: EditorFindBar) => <FindBar key={bar.seq} bar={bar} field={findField} />, [findField]);
    if (state === null) return error === null ? <ViewerNote testID="phone-file-viewer-loading" title="Opening…" /> : <ViewerNote testID="phone-file-viewer-error" title="Couldn't read the file" detail={error} />;
    if (!state.loaded) return <ViewerNote testID="phone-file-viewer-error" title="Couldn't read the file" detail={state.error ?? 'The host could not read it.'} />;
    return (
        // A column, so the find bar (drawn after the editor) sits above it and the text gives way.
        <div className="flex h-full flex-col" data-testid="phone-file-viewer-text" data-line={props.line ?? ''}>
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
                revealLine={props.line ?? undefined}
                findToken={props.findToken}
                renderFindBar={renderFindBar}
            />
        </div>
    );
}

/** The bar under the header that Find… and Go to row… draw: thumb-sized, a 16 px field. */
function ViewerBar(props: { readonly testID: string; readonly role: 'search' | 'group'; readonly label: string; readonly children: ReactNode }): ReactElement {
    return (
        <div
            role={props.role}
            aria-label={props.label}
            data-testid={props.testID}
            className="flex shrink-0 items-center gap-[6px] border-b px-[10px] py-[8px]"
            // First in the column whatever order it is drawn in: the editor draws its bar after itself.
            style={{ order: -1, background: chatStyle.barFill, borderColor: tokens.divider }}
        >
            {props.children}
        </div>
    );
}

function BarButton(props: { readonly testID: string; readonly label?: string | undefined; readonly disabled?: boolean | undefined; readonly round?: boolean | undefined; readonly accent?: boolean | undefined; readonly onPress: () => void; readonly children: ReactNode }): ReactElement {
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
            // A press on a button must not take the caret from the field, or the keyboard drops.
            onMouseDown={(event) => event.preventDefault()}
            onClick={props.onPress}
        >
            {props.children}
        </button>
    );
}

const FIELD_STYLE = { fontSize: 16, background: chatStyle.card, color: tokens.textPrimary, border: `1px solid ${chatStyle.cardBorder}`, outline: 'none' } as const;

/** "3 of 7", "No matches", or nothing for an empty field (the chat's own Find words). */
export function findCountLabel(needle: string, total: number, selected: number | null): string {
    if (needle === '') return '';
    if (total === 0) return 'No matches';
    return selected === null ? `${String(total)} found` : `${String(selected + 1)} of ${String(total)}`;
}

/** The editor's find, as the phone draws it (`PlainTextEditor`'s `renderFindBar`). */
function FindBar(props: { readonly bar: EditorFindBar; readonly field: MutableRefObject<HTMLInputElement | null> }): ReactElement {
    const { bar, field } = props;
    // Mounted inside the tap (Find… renders it in `flushSync`): the field takes the caret now.
    useLayoutEffect(() => {
        const input = field.current;
        if (input === null) return;
        input.focus({ preventScroll: true });
        const end = input.value.length;
        input.setSelectionRange(end, end);
    }, [field]);
    const none = bar.total === 0;
    return (
        <ViewerBar testID="phone-file-viewer-find-bar" role="search" label={bar.label}>
            <input
                ref={field}
                type="search"
                data-testid="phone-file-viewer-find-field"
                aria-label="Find in the file"
                placeholder="Find in the file"
                // The editor's needle: a bar asked for again keeps what it had.
                value={bar.needle}
                enterKeyHint="search"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className="h-[38px] min-w-0 flex-1 rounded-[19px] px-[14px]"
                // 16 px, or iOS zooms the page in when the field takes focus.
                style={FIELD_STYLE}
                onChange={(event) => bar.onNeedleChange(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                        event.preventDefault();
                        if (event.shiftKey) bar.onPrevious();
                        else bar.onNext();
                    } else if (event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        bar.onClose();
                    }
                }}
            />
            <span data-testid="phone-file-viewer-find-count" role="status" className="shrink-0 tabular-nums" style={{ fontSize: 12.5, color: tokens.textSecondary }}>
                {findCountLabel(bar.needle, bar.total, bar.selected)}
            </span>
            <BarButton testID="phone-file-viewer-find-previous" label="Previous match" disabled={none} round onPress={bar.onPrevious}>
                <PhoneGlyph name="chevron-up" size={16} weight={2.4} />
            </BarButton>
            <BarButton testID="phone-file-viewer-find-next" label="Next match" disabled={none} round onPress={bar.onNext}>
                <PhoneGlyph name="chevron-down" size={16} weight={2.4} />
            </BarButton>
            <BarButton testID="phone-file-viewer-find-done" label="Close Find" accent onPress={bar.onClose}>
                Done
            </BarButton>
        </ViewerBar>
    );
}

/** Go to row… for a table: a number field, Go, and Done. */
function GoToRowBar(props: { readonly field: MutableRefObject<HTMLInputElement | null>; readonly onGo: (row: number) => void; readonly onClose: () => void }): ReactElement {
    const { field } = props;
    const [draft, setDraft] = useState('');
    const [problem, setProblem] = useState<string | null>(null);
    useLayoutEffect(() => {
        field.current?.focus({ preventScroll: true });
    }, [field]);
    const go = (): void => {
        const row = parseRowNumber(draft);
        if (row === null) {
            setProblem('Enter a row number.');
            return;
        }
        props.onGo(row);
    };
    return (
        <ViewerBar testID="phone-file-viewer-go-bar" role="group" label="Go to row">
            <input
                ref={field}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                data-testid="phone-file-viewer-go-field"
                aria-label="Row number"
                aria-invalid={problem !== null}
                placeholder="Row number"
                value={draft}
                enterKeyHint="go"
                autoComplete="off"
                className="h-[38px] min-w-0 flex-1 rounded-[19px] px-[14px]"
                style={FIELD_STYLE}
                onChange={(event) => {
                    setDraft(event.target.value);
                    setProblem(null);
                }}
                onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                        event.preventDefault();
                        go();
                    } else if (event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        props.onClose();
                    }
                }}
            />
            {problem === null ? null : (
                <span data-testid="phone-file-viewer-go-problem" role="status" className="shrink-0" style={{ fontSize: 12.5, color: chatStyle.error }}>
                    {problem}
                </span>
            )}
            <BarButton testID="phone-file-viewer-go" accent disabled={draft.trim() === ''} onPress={go}>
                Go
            </BarButton>
            <BarButton testID="phone-file-viewer-go-done" label="Close Go to row" onPress={props.onClose}>
                Done
            </BarButton>
        </ViewerBar>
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
