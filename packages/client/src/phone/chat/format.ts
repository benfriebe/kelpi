/**
 * The chat's small words: how long something took, a file's name and folder, what kind of file it
 * is, and what an image is called. Pure functions, so the rules the mockups imply are pinned by
 * tests rather than by eye.
 */

import type { FileRef, ImageRef } from '@kelpi/core/transcript';

/**
 * A duration the way the chat says it: "25s", "1m 52s", "6m", "12m", "1h 5m".
 *
 * Seconds matter for a short turn and are noise for a long one, so they are kept under ten
 * minutes (where "Worked 1m 52s" says something "Worked 2m" does not) and dropped from there on.
 * A whole number of minutes drops its "0s" ("Worked 6m", as the mockup's earlier turn reads).
 * Under a second is "under 1s" rather than "0s", which reads as nothing having happened.
 */
export function formatDuration(ms: number): string {
    if (!Number.isFinite(ms) || ms < 0) return '0s';
    if (ms < 1000) return 'under 1s';
    const totalSeconds = Math.floor(ms / 1000);
    if (totalSeconds < 60) return `${String(totalSeconds)}s`;
    const totalMinutes = Math.floor(totalSeconds / 60);
    if (totalMinutes < 60) {
        const seconds = totalSeconds % 60;
        if (totalMinutes >= 10 || seconds === 0) return `${String(totalMinutes)}m`;
        return `${String(totalMinutes)}m ${String(seconds)}s`;
    }
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes === 0 ? `${String(hours)}h` : `${String(hours)}h ${String(minutes)}m`;
}

/**
 * The same duration as a screen reader should say it, by `formatDuration`'s rules in words: "23
 * seconds", "1 minute 52 seconds", "6 minutes", "1 hour 5 minutes", "under 1 second". A reader
 * given "23s" says "23 s" or "23 seconds" depending on the reader; this says it one way.
 */
export function spokenDuration(ms: number): string {
    if (!Number.isFinite(ms) || ms < 0) return '0 seconds';
    if (ms < 1000) return 'under 1 second';
    const totalSeconds = Math.floor(ms / 1000);
    if (totalSeconds < 60) return plural(totalSeconds, 'second');
    const totalMinutes = Math.floor(totalSeconds / 60);
    if (totalMinutes < 60) {
        const seconds = totalSeconds % 60;
        if (totalMinutes >= 10 || seconds === 0) return plural(totalMinutes, 'minute');
        return `${plural(totalMinutes, 'minute')} ${plural(seconds, 'second')}`;
    }
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes === 0 ? plural(hours, 'hour') : `${plural(hours, 'hour')} ${plural(minutes, 'minute')}`;
}

/**
 * A short duration with a tenth of a second, for a command's own run ("3.1s"), which is where a
 * tenth tells a fast test run from a slow one. A minute or more falls back to `formatDuration`.
 */
export function formatRunTime(ms: number): string {
    if (!Number.isFinite(ms) || ms < 0) return '0s';
    if (ms < 10_000) return `${(Math.round(ms / 100) / 10).toFixed(1)}s`;
    return formatDuration(ms);
}

export function plural(count: number, one: string, many: string = `${one}s`): string {
    return `${String(count)} ${count === 1 ? one : many}`;
}

/**
 * Lines added and removed as `Delta` draws them: "+3 −1", "+14" (a "−0" is noise), "−3" for a
 * change that only removed, and "+0" only for a diff that really changed no line.
 */
export function deltaText(added: number, removed: number): string {
    if (removed === 0) return `+${String(added)}`;
    if (added === 0) return `−${String(removed)}`;
    return `+${String(added)} −${String(removed)}`;
}

/** What a "Files changed" entry says of its file: "new", "deleted", "+3 −1", or nothing when its lines are not known. */
export function changeText(changed: { readonly change: 'create' | 'delete' | 'edit'; readonly lines: { readonly added: number; readonly removed: number } | null }): string {
    if (changed.change === 'create') return 'new';
    if (changed.change === 'delete') return 'deleted';
    return changed.lines === null ? '' : deltaText(changed.lines.added, changed.lines.removed);
}

/** The same, as a screen reader hears it: "new", "deleted", "3 lines added, 1 removed", or "". */
export function changeWords(changed: { readonly change: 'create' | 'delete' | 'edit'; readonly lines: { readonly added: number; readonly removed: number } | null }): string {
    if (changed.change === 'create') return 'new';
    if (changed.change === 'delete') return 'deleted';
    return changed.lines === null ? '' : `${plural(changed.lines.added, 'line')} added, ${String(changed.lines.removed)} removed`;
}

/** "60 files changed by commands", "1 file changed by commands". */
export function commandFilesLabel(count: number): string {
    return `${plural(count, 'file')} changed by commands`;
}

/** The last path segment: "src/grazing.js" is "grazing.js". */
export function baseName(path: string): string {
    const trimmed = path.replace(/\/+$/, '');
    const index = trimmed.lastIndexOf('/');
    return index < 0 ? trimmed : trimmed.slice(index + 1);
}

/**
 * The folder part of a display path, with its trailing slash, as the diff header and the file
 * card show it ("src/"), or "" for a file at the workspace root.
 */
export function folderOf(display: string): string {
    const trimmed = display.replace(/\/+$/, '');
    const index = trimmed.lastIndexOf('/');
    return index < 0 ? '' : trimmed.slice(0, index + 1);
}

/** What a file is, for its tile and its row's icon (§5.2: doc, table, image, code). */
export type ChatFileKind = 'doc' | 'table' | 'image' | 'code';

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'heic', 'avif', 'tif', 'tiff']);
const TABLE_EXTENSIONS = new Set(['csv', 'tsv']);
const DOC_EXTENSIONS = new Set(['md', 'markdown', 'mdx', 'txt', 'rst', 'adoc', 'pdf']);

/**
 * The kind from the viewer the daemon chose when it said one, else from the extension. The
 * viewer wins because it is what a tap will open: a `.md` with viewer `text` is code to read, not
 * a document.
 */
export function fileKind(file: Pick<FileRef, 'display' | 'viewer'>): ChatFileKind {
    if (file.viewer === 'markdown') return 'doc';
    if (file.viewer === 'image') return 'image';
    if (file.viewer === 'csv') return 'table';
    const name = baseName(file.display).toLowerCase();
    const dot = name.lastIndexOf('.');
    const extension = dot <= 0 ? '' : name.slice(dot + 1);
    if (IMAGE_EXTENSIONS.has(extension)) return 'image';
    if (TABLE_EXTENSIONS.has(extension)) return 'table';
    if (DOC_EXTENSIONS.has(extension)) return 'doc';
    return 'code';
}

/**
 * An image's alternative text (§5.6): its source and its size, "Browser screenshot, 1280 by
 * 800". Without a known size it is the source alone.
 */
export function imageAlt(image: ImageRef): string {
    const source = image.source.trim() === '' ? 'Image' : image.source.trim();
    if (image.width === null || image.height === null) return source;
    return `${source}, ${String(image.width)} by ${String(image.height)}`;
}

/** The caption under a thumbnail: "Browser screenshot · 1280 × 800". */
export function imageCaption(image: ImageRef): string {
    const source = image.source.trim() === '' ? 'Image' : image.source.trim();
    if (image.width === null || image.height === null) return source;
    return `${source} · ${String(image.width)} × ${String(image.height)}`;
}

/** The thumb floor (DESIGN.md §5): a sliver of a picture still opens with a thumb. */
const THUMB_MIN = 44;

/**
 * The box a thumbnail is drawn in, from the image's known size, fitted inside `max` by `max`
 * (§5.2: at most 240 by 240 pt, aspect kept, so nothing jumps when it loads). With no known size
 * it is a square, and the image covers it.
 */
export function thumbBox(image: Pick<ImageRef, 'width' | 'height'>, max: number): { readonly width: number; readonly height: number } {
    const { width, height } = image;
    if (width === null || height === null || width <= 0 || height <= 0) {
        const side = Math.round(max * 0.75);
        return { width: side, height: side };
    }
    const scale = Math.min(max / width, max / height, 1);
    // A thumbnail is a tap target too: never under 44 pt a side, the image covering the box.
    return { width: Math.max(THUMB_MIN, Math.round(width * scale)), height: Math.max(THUMB_MIN, Math.round(height * scale)) };
}

/** The agent's name in the chat's sentences. */
export type ChatAgent = 'claude' | 'codex';

export function agentWord(agent: ChatAgent): string {
    return agent === 'codex' ? 'Codex' : 'Claude';
}

/** The first sentence of a reply, for an announcement or a summary line (at most `max` chars). */
export function firstSentence(text: string, max = 140): string {
    const flat = text
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/[#>*_`|]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    const match = /^(.+?[.!?])(\s|$)/.exec(flat);
    const sentence = match === null ? flat : (match[1] ?? flat);
    return sentence.length <= max ? sentence : `${sentence.slice(0, max - 1).trimEnd()}…`;
}
