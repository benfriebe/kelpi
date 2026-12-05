/**
 * Viewer panes (CHAT-VIEW.md C5, phone Chat T6): the panes a phone's file viewer shows.
 *
 * When a phone opens a file from Chat (`transcript-file`), the daemon opens a pane for it here,
 * and the phone shows that pane with the components every client already has (the markdown
 * preview, the image pane, the csv grid) over the existing `content-*` and `csv-*` verbs and the
 * `/pane-assets/` route. What makes it a viewer pane rather than a pane:
 *
 *   - **Outside every layout.** It is not in the store at all: no workspace lane, no tab, no
 *     split. So the Mac's layout and focus never move, no client's state sync carries it, no
 *     plugin lists it, and nothing persists it. The content and csv services find it through
 *     `ViewerPaneSource` (`content/viewer-source.ts`) when the store has no pane by that id.
 *   - **Owned.** It belongs to the connection that opened it (its `clientID`). Only that
 *     connection can subscribe to it, say it is seen, or close it; to anything else its id names
 *     no pane. A plugin's session never owns one (`transcript-file` refuses plugins).
 *   - **Short-lived.** It closes when the viewer closes (`viewer-close`), when its connection goes
 *     (a phone that drops its link reopens the file when it is back), and when nobody has said it
 *     is on screen for 10 minutes (`viewer-seen`, which the phone sends every minute while the
 *     viewer is visible; any content or csv verb on it, and every asset served for it, count too).
 *     A connection holds at most 8: opening a ninth closes its oldest.
 *   - **Read only.** Its file was checked by `checkViewerFile` (`./file-rules.ts`) and is read
 *     again by device and inode through `readViewerFile`; the services refuse every edit to it.
 *   - **Followed.** A markdown or text viewer reads its file again on each change (the content
 *     service's watch). An image viewer's file is watched by the image watch (`content/image.ts`,
 *     through `imageViewers`), checked again by `stillChecked` before a change is told, and the
 *     `image-changed` goes to its owner alone; the asset route serves it only while it is still
 *     the file that was checked and under the image cap.
 *
 * A picture from inside a transcript (the image viewer's "Image pane") has no file of its own, so
 * its decoded bytes are copied once into a cache folder under the daemon's data dir, named by
 * their hash (`<sha256>.<png|jpg|gif|webp>`, mode 0600, at most 200 MB, the oldest going first),
 * and the viewer pane shows the copy.
 */

import { randomUUID } from 'node:crypto';
import fs, { constants, promises as fsp } from 'node:fs';
import path from 'node:path';

import { makePane } from '@kelpi/core/layout';
import { isImagePath, TRANSCRIPT_WIRE_LIMITS, type ViewerKind } from '@kelpi/protocol';

import { imageAssetPath, type ImageViewerRef, type ImageViewerSource } from '../content/image.js';
import type { ViewerPaneLocation, ViewerPaneSource } from '../content/viewer-source.js';
import type { Pane } from '../store/types.js';
import { readViewerFile, secretReason, viewerFileStill, type SecretRules } from './file-rules.js';
import { isInside } from './validate.js';

export interface ViewerFile {
    readonly real: string;
    readonly dev: number;
    readonly ino: number;
}

export interface ViewerPane extends ViewerPaneLocation {
    /** The connection that opened it. */
    readonly owner: string;
    /** The agent pane whose chat opened it. */
    readonly sourcePaneID: string;
    readonly file: ViewerFile;
    readonly openedAt: number;
    lastSeen: number;
}

export interface OpenViewer {
    readonly owner: string;
    readonly sourcePaneID: string;
    readonly workspaceID: string;
    readonly viewer: Exclude<ViewerKind, 'none'>;
    readonly file: ViewerFile;
}

export interface ViewerPanesOptions {
    /** The secret rules, for a markdown viewer's sibling pictures. */
    readonly rules: () => SecretRules;
    /** Where a transcript picture's copy goes (`transcript-images` beside the database). */
    readonly imageCacheDir: string;
    readonly now?: (() => number) | undefined;
    /** Default `TRANSCRIPT_WIRE_LIMITS.viewerUnseenMs` (10 minutes). */
    readonly unseenMs?: number | undefined;
    /** How often the reaper looks; default one minute. Zero turns the timer off (tests reap by hand). */
    readonly reapEveryMs?: number | undefined;
    /** Default `TRANSCRIPT_WIRE_LIMITS.viewersPerConnection`. */
    readonly perOwner?: number | undefined;
    /** The picture cache's cap, default 200 MB. */
    readonly imageCacheBytes?: number | undefined;
    readonly log?: ((line: string) => void) | undefined;
}

/**
 * Also the image watch's source (`content/image.ts`): an image viewer's file is watched like an
 * image pane's, re-checked before a change is told, and the change goes to its owner alone.
 */
export interface ViewerPanes extends ViewerPaneSource, ImageViewerSource {
    /** Open a viewer pane over a checked file; closes the owner's oldest past the cap. */
    open(input: OpenViewer): ViewerPane;
    /**
     * A picture's bytes, copied once into the cache folder: the file an image viewer pane shows.
     * `hash` is the sha256 of `bytes` (hex), `extension` from its sniffed type.
     */
    storeImage(bytes: Buffer, hash: string, extension: 'png' | 'jpg' | 'gif' | 'webp'): Promise<ViewerFile & { readonly size: number; readonly mtimeMs: number }>;
    /**
     * Is `file` exactly one of those copies (`<cache>/<sha256>.<ext>`, a regular file and not a
     * link)? "Open on the Mac" from an image viewer opens the copy, which sits in Kelpi's own
     * data folder (socket-handlers.md §8.1.1).
     */
    isCachedPicture(file: string): Promise<boolean>;
    /** Close it; with `owner`, only if that connection owns it. True when it was open. */
    close(paneID: string, owner?: string): boolean;
    /** Every viewer pane `owner` holds goes (its connection closed). */
    closeOwnedBy(owner: string): number;
    /** The owner says it is on screen. False when it is not open, or not theirs. */
    seen(paneID: string, owner: string): boolean;
    /** Anything else that shows it is in use (a content or csv verb, an asset served). */
    touch(paneID: string): void;
    /** Is this a viewer pane, and whose? */
    ownerOf(paneID: string): string | null;
    /** Close every viewer pane nobody has seen for `unseenMs`; how many went. */
    reap(): number;
    /** Open viewer panes (tests, diagnostics). */
    list(): readonly ViewerPane[];
    dispose(): void;
}

const IMAGE_CACHE_BYTES = 200 * 1024 * 1024;
const IMAGE_NAME = /^[0-9a-f]{64}\.(png|jpg|gif|webp)$/;

/** The pane type a viewer is shown through. */
export function viewerPaneType(viewer: Exclude<ViewerKind, 'none'>): 'markdown' | 'image' | 'csv' {
    if (viewer === 'image') return 'image';
    if (viewer === 'csv') return 'csv';
    return 'markdown';
}

export function createViewerPanes(options: ViewerPanesOptions): ViewerPanes {
    const now = options.now ?? Date.now;
    const unseenMs = options.unseenMs ?? TRANSCRIPT_WIRE_LIMITS.viewerUnseenMs;
    const perOwner = options.perOwner ?? TRANSCRIPT_WIRE_LIMITS.viewersPerConnection;
    const log = options.log ?? (() => {});
    const panes = new Map<string, ViewerPane>();
    const listeners = new Set<(paneID: string) => void>();
    /** The image watch's: any open or close. */
    const changeListeners = new Set<() => void>();
    let disposed = false;

    const changed = (): void => {
        for (const listener of [...changeListeners]) {
            try {
                listener();
            } catch (error) {
                log(`viewer: a change listener failed: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    };

    const closeOne = (paneID: string, why: string): boolean => {
        const viewer = panes.get(paneID);
        if (viewer === undefined) return false;
        panes.delete(paneID);
        log(`viewer: closed ${viewer.viewer} viewer ${paneID} for pane ${viewer.sourcePaneID} (${why})`);
        for (const listener of [...listeners]) {
            try {
                listener(paneID);
            } catch (error) {
                log(`viewer: a close listener failed: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        changed();
        return true;
    };

    /** A transcript picture's copy, which never changes. */
    const isCachedPicture = (viewer: ViewerPane): boolean => isInside(options.imageCacheDir, viewer.file.real);

    const reap = (): number => {
        const cutoff = now() - unseenMs;
        let closed = 0;
        for (const viewer of [...panes.values()]) {
            if (viewer.lastSeen <= cutoff && closeOne(viewer.pane.id, 'unseen for 10 minutes')) closed += 1;
        }
        return closed;
    };

    const every = options.reapEveryMs ?? 60_000;
    const timer = every > 0 ? setInterval(reap, every) : null;
    timer?.unref?.();

    /** A markdown viewer's sibling picture: inside its folder after links, an image, no secret. */
    const siblingPicture = (viewer: ViewerPane, relativePath: string): string | null => {
        if (path.isAbsolute(relativePath) || !isImagePath(relativePath)) return null;
        const directory = path.dirname(viewer.file.real);
        const resolved = path.resolve(directory, relativePath);
        if (!isInside(directory, resolved)) return null;
        // Synchronous like `ContentService.assetPath`, which the route calls per request.
        try {
            const real = fs.realpathSync(resolved);
            const realDirectory = fs.realpathSync(directory);
            if (!isInside(realDirectory, real)) return null;
            if (secretReason(real, options.rules()) !== null || secretReason(resolved, options.rules()) !== null) return null;
            return fs.statSync(real).isFile() ? real : null;
        } catch {
            return null;
        }
    };

    const trimCache = async (keep: string): Promise<void> => {
        const cap = options.imageCacheBytes ?? IMAGE_CACHE_BYTES;
        const names = (await fsp.readdir(options.imageCacheDir).catch(() => [] as string[])).filter((name) => IMAGE_NAME.test(name));
        const entries: { name: string; size: number; used: number }[] = [];
        for (const name of names) {
            const stat = await fsp.stat(path.join(options.imageCacheDir, name)).catch(() => null);
            if (stat !== null) entries.push({ name, size: stat.size, used: stat.mtimeMs });
        }
        let total = entries.reduce((sum, entry) => sum + entry.size, 0);
        entries.sort((a, b) => a.used - b.used);
        for (const entry of entries) {
            if (total <= cap) break;
            if (entry.name === keep) continue;
            // An open viewer's copy stays until its viewer closes.
            const file = path.join(options.imageCacheDir, entry.name);
            if ([...panes.values()].some((viewer) => viewer.file.real === file)) continue;
            await fsp.rm(file, { force: true }).catch(() => undefined);
            total -= entry.size;
        }
    };

    return {
        open(input) {
            if (disposed) throw new Error('viewer panes are shut down');
            const owned = [...panes.values()].filter((viewer) => viewer.owner === input.owner).sort((a, b) => a.openedAt - b.openedAt);
            for (const old of owned.slice(0, Math.max(0, owned.length - perOwner + 1))) closeOne(old.pane.id, 'its connection opened too many');
            const at = now();
            const id = randomUUID().toUpperCase();
            const pane: Pane = makePane({
                id,
                type: viewerPaneType(input.viewer),
                workingDirectory: path.dirname(input.file.real),
                filePath: input.file.real,
                label: null,
                createdAt: Math.floor(at / 1000),
                lastActivityAt: Math.floor(at / 1000)
            });
            const viewer: ViewerPane = {
                pane,
                workspaceID: input.workspaceID,
                viewer: input.viewer,
                owner: input.owner,
                sourcePaneID: input.sourcePaneID,
                file: input.file,
                openedAt: at,
                lastSeen: at
            };
            panes.set(id, viewer);
            log(`viewer: opened ${input.viewer} viewer ${id} for pane ${input.sourcePaneID}`);
            changed();
            return viewer;
        },

        async storeImage(bytes, hash, extension) {
            if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('not a picture hash');
            await fsp.mkdir(options.imageCacheDir, { recursive: true, mode: 0o700 });
            const file = path.join(options.imageCacheDir, `${hash}.${extension}`);
            try {
                await fsp.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
                await trimCache(path.basename(file));
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
                // Seen again: it is the newest, for the cap's order.
                const at = new Date(now());
                await fsp.utimes(file, at, at).catch(() => undefined);
            }
            const handle = await fsp.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            try {
                const stat = await handle.stat();
                if (!stat.isFile() || stat.size !== bytes.length) throw new Error('the cached picture is not the picture');
                return { real: file, dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: Math.round(stat.mtimeMs) };
            } finally {
                await handle.close();
            }
        },

        async isCachedPicture(file) {
            if (path.dirname(file) !== options.imageCacheDir || !IMAGE_NAME.test(path.basename(file))) return false;
            const stat = await fsp.lstat(file).catch(() => null);
            return stat !== null && stat.isFile();
        },

        close(paneID, owner) {
            const viewer = panes.get(paneID);
            if (viewer === undefined || (owner !== undefined && viewer.owner !== owner)) return false;
            return closeOne(paneID, 'the viewer closed');
        },

        closeOwnedBy(owner) {
            let closed = 0;
            for (const viewer of [...panes.values()]) {
                if (viewer.owner === owner && closeOne(viewer.pane.id, 'its connection closed')) closed += 1;
            }
            return closed;
        },

        seen(paneID, owner) {
            const viewer = panes.get(paneID);
            if (viewer === undefined || viewer.owner !== owner) return false;
            viewer.lastSeen = Math.max(viewer.lastSeen, now());
            return true;
        },

        touch(paneID) {
            const viewer = panes.get(paneID);
            if (viewer !== undefined) viewer.lastSeen = Math.max(viewer.lastSeen, now());
        },

        ownerOf(paneID) {
            return panes.get(paneID)?.owner ?? null;
        },

        reap,

        list() {
            return [...panes.values()];
        },

        find(paneID) {
            const viewer = panes.get(paneID);
            return viewer === undefined ? null : { pane: viewer.pane, workspaceID: viewer.workspaceID, viewer: viewer.viewer };
        },

        async read(paneID) {
            const viewer = panes.get(paneID);
            if (viewer === undefined) throw new Error('the viewer was closed');
            const cap = viewer.viewer === 'image' ? 0 : TRANSCRIPT_WIRE_LIMITS.viewerBytes[viewer.viewer];
            return readViewerFile(viewer.file, cap);
        },

        assetPath(paneID, relativePath) {
            const viewer = panes.get(paneID);
            if (viewer === undefined || relativePath === '' || relativePath.includes('\0')) return null;
            viewer.lastSeen = Math.max(viewer.lastSeen, now());
            if (viewer.viewer === 'image') {
                const served = imageAssetPath(viewer.pane, relativePath);
                if (served === null) return null;
                // Still the file that was checked, and still under the image cap: a replaced
                // file, or one rewritten past the cap since, is not served.
                try {
                    const stat = fs.lstatSync(served);
                    return stat.isFile() && stat.dev === viewer.file.dev && stat.ino === viewer.file.ino && stat.size <= TRANSCRIPT_WIRE_LIMITS.viewerBytes.image ? served : null;
                } catch {
                    return null;
                }
            }
            if (viewer.viewer === 'markdown') return siblingPicture(viewer, relativePath);
            return null;
        },

        onClosed(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },

        imageViewers() {
            const out: ImageViewerRef[] = [];
            for (const viewer of panes.values()) {
                if (viewer.viewer !== 'image' || isCachedPicture(viewer)) continue;
                out.push({ paneID: viewer.pane.id, workspaceID: viewer.workspaceID, owner: viewer.owner, filePath: viewer.file.real });
            }
            return out;
        },

        async stillChecked(paneID) {
            const viewer = panes.get(paneID);
            if (viewer === undefined || viewer.viewer !== 'image') return false;
            return viewerFileStill(viewer.file, TRANSCRIPT_WIRE_LIMITS.viewerBytes.image);
        },

        onViewersChanged(listener) {
            changeListeners.add(listener);
            return () => {
                changeListeners.delete(listener);
            };
        },

        dispose() {
            if (disposed) return;
            disposed = true;
            if (timer !== null) clearInterval(timer);
            for (const paneID of [...panes.keys()]) closeOne(paneID, 'the daemon is stopping');
            listeners.clear();
            changeListeners.clear();
        }
    };
}
