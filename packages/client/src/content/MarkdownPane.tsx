/**
 * A markdown pane: the daemon's rendered preview, or the built-in editor (content-panes.md §3–§4).
 *
 * The pane holds no document of its own. `useContent` mirrors the daemon's snapshot — the
 * rendered HTML, the source text, the light/dark decision, the mode — and the two bodies are
 * just two views of it:
 *
 *   view   the rendered document in a sandboxed frame (`ContentFrame`), which also gives the
 *          copy button and scroll preservation across the reloads the file watcher causes
 *   edit   a plain monospace textarea over the same text; keystrokes go back as
 *          `content-set-text`, and the daemon does the debounced atomic write (§4.2)
 *
 * The mode itself is daemon state (`markdown-set-mode` flips `pane.isEditing` too), so the
 * toggle is a command like any other: the header button, ⌘E in the app, and ⌘E from inside the
 * preview all raise `onToggleEdit`, and the new mode comes back as content state. The pane
 * therefore never guesses which body to show — before the first snapshot it shows neither.
 */

import { type ReactElement } from 'react';

import type { ContentApi } from './client';
import { credentialedAssetBase } from './asset-credential';
import { ContentFrame, ContentStatus } from './ContentFrame';
import type { ClipboardWriter, FindPalette, LinkOpener } from './bridge';
import type { RichClipboardWriter } from './copy';
import { contentPaneLabel } from './labels';
import { PlainTextEditor } from './PlainTextEditor';
import type { ScrollStore } from './scroll';
import { useContent } from './useContent';

export interface MarkdownPaneProps {
    readonly paneID: string;
    readonly content: ContentApi;
    readonly focused?: boolean | undefined;
    readonly visible?: boolean | undefined;
    /** The pane container's fill (may carry the ghostty opacity). */
    readonly background?: string | undefined;
    /** The opaque fill painted inside the sandboxed frame (`bridge.ts` → `frameBaseStyle`). */
    readonly documentBackground?: string | undefined;
    readonly onFocusRequest?: ((paneID: string) => void) | undefined;
    readonly onToggleEdit?: ((paneID: string) => void) | undefined;
    readonly scrollStore?: ScrollStore | undefined;
    readonly writeClipboard?: ClipboardWriter | undefined;
    readonly writeRichClipboard?: RichClipboardWriter | undefined;
    readonly openLink?: LinkOpener | undefined;
    /**
     * §12: open a local image the preview links to, or that was clicked, in an image pane. The
     * path is as the document wrote it, so a relative one resolves against this pane's file.
     */
    readonly onOpenFile?: ((paneID: string, path: string) => void) | undefined;
    /** Bump to open the find bar: the preview's (§3.13), or the editor's in edit mode (§4.4). */
    readonly findToken?: number | undefined;
    /** §TERM-103: bump to open the Copy menu from the pane header's copy button. */
    readonly copyToken?: number | undefined;
    /** SET-219's user-overridable find-highlight colours; absent = the Swift defaults. */
    readonly findPalette?: Partial<FindPalette> | undefined;
    /** H9: the chords the app claims, relayed back out of the sandboxed preview. */
    readonly claimedChords?: readonly string[] | undefined;
    /**
     * CONT-081 — "Open in $EDITOR". Present = the affordance is drawn over the preview.
     *
     * It is a separate gesture from ⌘E rather than a hijack of it: the Swift app preferred the
     * external editor whenever one resolved, but this port ships a real built-in editor the
     * whole audit exercises, and silently swapping it for `vim` on a machine where `$EDITOR`
     * happens to be set would be a worse surprise than an extra button. Both routes end in the
     * same pane state; only the entry points differ (noted in ../kelpi-docs/PARITY.md).
     */
    readonly onOpenExternalEditor?: ((paneID: string) => void) | undefined;
    /**
     * The preview's type, over the daemon's stylesheet: the phone's file viewer passes its phone
     * sizes (`phone/viewer/markdown-type.ts`). Absent, as on every desktop pane, the document is
     * the daemon's alone. The editor (edit mode) is untouched by it.
     */
    readonly documentStyle?: string | undefined;
}

export function MarkdownPane(props: MarkdownPaneProps): ReactElement {
    const { paneID, content } = props;
    const { state, error } = useContent(content, paneID);

    if (state === null) {
        /*
         * §L45 — nothing, not "Loading…".
         *
         * `MarkdownPaneView.swift:64-77` mounts an empty transparent `WKWebView` and lets the
         * first load paint it; on a local file that is a frame or two, so the port's centred
         * placeholder read as a flash rather than as information. The node stays (it carries the
         * pane's fill, and a failed command still renders through it) — only the word is gone.
         */
        return error === null ? (
            <ContentStatus paneID={paneID} text="" />
        ) : (
            <ContentStatus paneID={paneID} text={error} tone="error" />
        );
    }

    if (state.mode === 'edit') {
        return (
            <PlainTextEditor
                paneID={paneID}
                // §L46: the file's name and a four-character id, never the raw UUID.
                ariaLabel={contentPaneLabel('markdown editor', paneID, state.filePath)}
                value={state.text ?? ''}
                isDark={state.isDark}
                focused={props.focused}
                visible={props.visible}
                background={props.background}
                onChange={(text) => content.setText(paneID, text)}
                onFlush={() => void content.flush(paneID)}
                onToggleEdit={props.onToggleEdit}
                onFocusRequest={props.onFocusRequest}
                scrollStore={props.scrollStore}
                showGutter
                /*
                 * §M29: `MarkdownEditorView.swift:38-40` keeps the text container tracking the
                 * view's width, so a markdown buffer wraps to the pane. Opted into here rather
                 * than defaulted in the editor, because the SCRATCHPAD's `wrap="off"` is
                 * ledgered as a deliberate divergence (`CONT-070`).
                 */
                wrap="soft"
                // §4.4: ⌘F in edit mode is the EDITOR's find, over the source text. It is the same
                // token the preview's bar answers, so one binding serves both modes.
                findToken={props.findToken}
                findPalette={props.findPalette}
            />
        );
    }

    const frame = (
        <ContentFrame
            paneID={paneID}
            // §L46: the frame's accessible name — the document, then a short id for uniqueness.
            title={contentPaneLabel('markdown preview', paneID, state.filePath)}
            html={state.html ?? ''}
            // The daemon sends the legacy `/pane-assets/<paneID>/` shape (the mirror is
            // shared, so it cannot carry per-device credentials); each client rewrites it
            // with its OWN derived credential so the gated route serves its fetches.
            assetBase={credentialedAssetBase(state.assetBase)}
            visible={props.visible}
            background={props.background}
            documentBackground={props.documentBackground}
            isDark={state.isDark}
            onFocusRequest={props.onFocusRequest}
            onToggleEdit={props.onToggleEdit}
            scrollStore={props.scrollStore}
            writeClipboard={props.writeClipboard}
            writeRichClipboard={props.writeRichClipboard}
            openLink={props.openLink}
            onOpenFile={props.onOpenFile === undefined ? undefined : (path) => props.onOpenFile?.(paneID, path)}
            findToken={props.findToken}
            copyToken={props.copyToken}
            findPalette={props.findPalette}
            claimedChords={props.claimedChords}
            documentStyle={props.documentStyle}
            // §3.14: both copy commands bail on a failed load — you cannot copy the synthetic
            // "Failed to load file" blockquote, so the affordance is simply absent.
            copySource={state.loaded ? state.text : null}
        />
    );

    if (props.onOpenExternalEditor === undefined) return frame;
    return (
        <div className="relative h-full w-full">
            {frame}
            <button
                type="button"
                data-testid={`open-external-editor-${paneID}`}
                aria-label="Open in $EDITOR"
                title="Open this file in your $VISUAL / $EDITOR, hosted in this pane"
                className="absolute right-2 bottom-2 z-10 rounded text-[11px]"
                style={{
                    padding: '3px 8px',
                    // Inline, like the terminal retry chip. It had to be until S1/S17 moved
                    // `button { padding: 0 }` into `@layer base`; it stays inline because 3/8 is
                    // this chip's own value rather than a utility step.
                    border: '1px solid var(--kelpi-border, #24242B)',
                    color: 'var(--kelpi-fg-secondary, #9A9AA0)',
                    backgroundColor: 'var(--kelpi-header-bg, #13131A)'
                }}
                onClick={() => props.onOpenExternalEditor?.(paneID)}
            >
                $EDITOR
            </button>
        </div>
    );
}
