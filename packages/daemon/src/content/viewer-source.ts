/**
 * Viewer panes as the content and csv services see them (CHAT-VIEW.md C5, phone Chat T6).
 *
 * A viewer pane is a pane the daemon opens for a phone's file viewer OUTSIDE the store: in no
 * workspace's lanes, no layout and no tab, so no client, plugin or persisted snapshot ever sees
 * it and the Mac's layout and focus never move. It belongs to the connection that opened it
 * (`transcripts/viewers.ts` keeps them). The content and csv services find a pane in the store
 * first and, failing that, here, so the existing markdown, image and csv bodies show it through
 * the existing `content-*` and `csv-*` verbs and the `/pane-assets/` route, unchanged.
 *
 * Read only: the services refuse every edit to one, and its file is read through `read`, which
 * opens it without following a link and checks it is still the file that was checked.
 */

import type { ViewerKind } from '@kelpi/protocol';

import type { Pane } from '../store/types.js';

export interface ViewerPaneLocation {
    readonly pane: Pane;
    /** The workspace of the agent pane whose chat opened it (no lane of it holds the viewer). */
    readonly workspaceID: string;
    /** How the phone shows it; `text` is a `markdown` pane whose text is never rendered. */
    readonly viewer: Exclude<ViewerKind, 'none'>;
}

export interface ViewerPaneSource {
    /** The viewer pane with this id, or null. */
    find(paneID: string): ViewerPaneLocation | null;
    /** Its file's text, re-checked (markdown and text viewers). Rejects with a sentence. */
    read(paneID: string): Promise<string>;
    /** What `/pane-assets/<paneID>/<relativePath>` may serve for it; null is a 404. */
    assetPath(paneID: string, relativePath: string): string | null;
    /** Told whenever a viewer pane closes (closed, reaped, its connection gone). */
    onClosed(listener: (paneID: string) => void): () => void;
}

/** The sentence every edit to a viewer pane is refused with. */
export const VIEWER_READ_ONLY = 'a viewer pane is read only';
