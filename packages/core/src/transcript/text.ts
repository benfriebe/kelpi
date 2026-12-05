/**
 * Small, dependency-free helpers the adapters share: reading untyped JSON safely, capping text
 * by UTF-8 bytes, file paths for display, and the placeholder markdown renderer.
 *
 * Everything here is browser-safe (no Node builtins), because the model and the reducer are
 * exported from `@kelpi/core/transcript`, which a desktop Chat could one day import into the
 * renderer. Only `file.ts` touches the filesystem.
 */

import { isCsvPath, isImagePath } from '@kelpi/protocol';

import type { FileRef, FileViewer } from './types.js';

// ── untyped JSON ────────────────────────────────────────────────────────────────────

/** A parsed JSON object. Transcripts are untrusted input, so every read goes through these. */
export type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function obj(value: unknown): Json | undefined {
    return isObject(value) ? value : undefined;
}

export function str(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
}

export function num(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function arr(value: unknown): readonly unknown[] {
    return Array.isArray(value) ? value : [];
}

/**
 * Epoch ms from a record's time. Claude and Codex both stamp records with ISO strings; Codex's
 * turn events also carry bare numbers, in seconds on the versions surveyed and in ms on the
 * `*_at_ms` fields. A number under 10^12 is read as seconds (that is the year 33658 in ms).
 */
export function timeOf(value: unknown): number {
    if (typeof value === 'string') {
        const ms = Date.parse(value);
        return Number.isFinite(ms) ? ms : 0;
    }
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
    }
    return 0;
}

// ── text ────────────────────────────────────────────────────────────────────────────

/**
 * `text` cut to at most `maxBytes` of UTF-8, never inside a surrogate pair. Counting bytes
 * rather than characters is what §3.6 states, and the walk stops at the cap, so capping a 5 MB
 * output costs as much as capping 2 KB of it.
 */
export function capUtf8(text: string, maxBytes: number): { readonly text: string; readonly cut: boolean } {
    if (text.length * 3 <= maxBytes) return { text, cut: false };
    let bytes = 0;
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        let width: number;
        if (code < 0x80) width = 1;
        else if (code < 0x800) width = 2;
        else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) width = 4;
        else width = 3;
        if (bytes + width > maxBytes) return { text: text.slice(0, i), cut: true };
        bytes += width;
        if (width === 4) i += 1;
    }
    return { text, cut: false };
}

/** The first line, without its terminator. */
export function firstLine(text: string): string {
    const end = text.search(/\r?\n/);
    return end === -1 ? text : text.slice(0, end);
}

/** Collapses runs of whitespace to one space and trims, for one-line summaries. */
export function oneLine(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

/** `text` cut to `max` characters with an ellipsis when it was longer. */
export function ellipsis(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

export function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * The renderer a normaliser uses when the caller supplies none: escaped text in paragraphs.
 * The daemon passes its own (content/markdown.ts with `html: false`, §5.2), which core cannot
 * import because markdown-it is the daemon's dependency. This one exists so the model is
 * always complete and always inert, in tests and anywhere else nothing better is wired.
 */
export function plainMarkdownHtml(markdown: string): string {
    return markdown
        .split(/\n{2,}/)
        .map((para) => para.trim())
        .filter((para) => para !== '')
        .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br>')}</p>`)
        .join('');
}

/** Removes `<tag>` and `</tag>` markers, for the tag-wrapped strings Claude injects. */
export function stripTags(text: string): string {
    return text.replace(/<\/?[a-z][a-z0-9_-]*(?:\s[^>]*)?>/gi, '').trim();
}

/** The inner text of the first `<tag>…</tag>` in `text`, or null. */
export function tagText(text: string, tag: string): string | null {
    const open = text.indexOf(`<${tag}>`);
    if (open === -1) return null;
    const start = open + tag.length + 2;
    const close = text.indexOf(`</${tag}>`, start);
    return (close === -1 ? text.slice(start) : text.slice(start, close)).trim();
}

// ── paths ───────────────────────────────────────────────────────────────────────────

export function basename(path: string): string {
    const trimmed = path.replace(/\/+$/, '');
    const slash = trimmed.lastIndexOf('/');
    return slash === -1 ? trimmed : trimmed.slice(slash + 1);
}

/**
 * `rel` against `base`, with `.` and `..` folded. Agents name files relative to their working
 * directory as often as not (Codex's `parsed_cmd` paths, Claude's `bashEditDiff`), while a
 * `FileRef.path` is absolute so the daemon can check it (§4 rule 4).
 */
export function resolvePath(base: string | null, rel: string): string {
    if (rel.startsWith('/') || base === null || base === '') return normalisePath(rel);
    return normalisePath(`${base}/${rel}`);
}

function normalisePath(path: string): string {
    const absolute = path.startsWith('/');
    const out: string[] = [];
    for (const part of path.split('/')) {
        if (part === '' || part === '.') continue;
        if (part === '..') {
            if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
            else if (!absolute) out.push('..');
            continue;
        }
        out.push(part);
    }
    const joined = out.join('/');
    return absolute ? `/${joined}` : joined === '' ? '.' : joined;
}

/** `path` relative to `root` when inside it, else `path` unchanged. */
export function displayPath(path: string, root: string | null): string {
    if (root === null || root === '') return path;
    const base = root.endsWith('/') ? root.slice(0, -1) : root;
    if (path === base) return basename(path);
    return path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
}

const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown', 'mdown', 'mkd']);

/**
 * Extensions that are certainly not text. Anything else opens as text, because the failure
 * modes are not symmetric: a binary file in the text viewer shows noise the daemon's size and
 * UTF-8 checks will catch (T6), while a text file marked `none` simply cannot be opened.
 */
const BINARY_EXTENSIONS = new Set([
    'pdf', 'zip', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar', 'tar', 'dmg', 'pkg', 'iso',
    'exe', 'dll', 'so', 'dylib', 'o', 'a', 'class', 'jar', 'wasm', 'node', 'bin',
    'sqlite', 'sqlite3', 'db', 'heic', 'heif', 'tif', 'tiff', 'psd', 'raw', 'cr2', 'nef',
    'mp3', 'mp4', 'm4a', 'm4v', 'mov', 'avi', 'mkv', 'wav', 'flac', 'ogg', 'webm', 'aac',
    'woff', 'woff2', 'ttf', 'otf', 'eot', 'icns', 'xls', 'xlsx', 'doc', 'docx', 'ppt', 'pptx',
    'key', 'numbers', 'pages', 'pyc', 'parquet', 'arrow', 'pb'
]);

export function viewerFor(path: string): FileViewer {
    const name = basename(path);
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
    if (MARKDOWN_EXTENSIONS.has(ext)) return 'markdown';
    if (isImagePath(path)) return 'image';
    if (isCsvPath(path)) return 'csv';
    if (BINARY_EXTENSIONS.has(ext)) return 'none';
    return 'text';
}

/** A `FileRef` for an absolute path, shown relative to `root` when inside it. */
export function fileRef(path: string, root: string | null, lines?: { from: number; to: number }): FileRef {
    return lines === undefined
        ? { path, display: displayPath(path, root), viewer: viewerFor(path) }
        : { path, display: displayPath(path, root), viewer: viewerFor(path), lines };
}
