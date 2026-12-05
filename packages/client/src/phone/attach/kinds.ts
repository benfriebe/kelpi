/**
 * What a file attached from the phone is, in the words and marks its chip and Chat's bubble use
 * (task T9): its kind (for the icon), a short type ("PDF", "CSV"), its size, and whether an agent
 * will take its path as a picture.
 *
 * And where the phone's uploads land on the host, so Chat can draw a prompt's raw upload paths as
 * chips rather than long `/var/folders/…` paths: `kelpi-phone-files/<uuid>/<name>` (`upload-file`)
 * and `kelpi-clipboard-images/phone-<uuid>.jpg` (`paste-image`), both in the daemon's temp folder.
 * The files this phone uploads are remembered for the page's life with their size and type
 * (`rememberUpload`), so a chip can say "1.2 MB" for a file this phone sent.
 *
 * Pure, so the rules are tested without a DOM.
 */

import { PASTED_IMAGES_DIR, PHONE_FILES_DIR } from '@kelpi/protocol';

/** A file chip's icon: a PDF, text or code, a table, an archive, an image sent as a file, or anything else. */
export type AttachFileKind = 'pdf' | 'text' | 'csv' | 'archive' | 'image' | 'other';

const TEXT_EXTENSIONS = new Set([
    'txt', 'text', 'md', 'markdown', 'mdx', 'rst', 'adoc', 'log', 'json', 'jsonl', 'ndjson', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
    'xml', 'html', 'htm', 'css', 'scss', 'less', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'mts', 'cts', 'vue', 'svelte', 'py', 'rb', 'go',
    'rs', 'java', 'kt', 'kts', 'swift', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'm', 'mm', 'cs', 'fs', 'php', 'pl', 'lua', 'r', 'scala',
    'dart', 'ex', 'exs', 'erl', 'hs', 'ml', 'clj', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'sql', 'graphql', 'gql', 'proto', 'diff',
    'patch', 'tex', 'bib', 'srt', 'vtt', 'gradle', 'properties', 'dockerfile', 'makefile', 'env', 'lock'
]);
const TABLE_EXTENSIONS = new Set(['csv', 'tsv']);
const ARCHIVE_EXTENSIONS = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'tbz', 'xz', 'txz', 'zst', '7z', 'rar', 'jar', 'war']);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'avif', 'bmp', 'tif', 'tiff', 'svg', 'dng', 'raw']);
const ARCHIVE_TYPES = new Set([
    'application/zip',
    'application/x-zip-compressed',
    'application/gzip',
    'application/x-gzip',
    'application/x-tar',
    'application/x-bzip2',
    'application/x-xz',
    'application/zstd',
    'application/x-7z-compressed',
    'application/x-rar-compressed',
    'application/vnd.rar',
    'application/java-archive'
]);
const TEXT_TYPES = new Set(['application/json', 'application/xml', 'application/javascript', 'application/x-yaml', 'application/yaml', 'application/x-sh', 'application/sql', 'application/toml']);

/** `pdf` of `Gate survey.PDF`, '' for none. */
export function extensionOf(name: string): string {
    const base = name.slice(name.lastIndexOf('/') + 1);
    const dot = base.lastIndexOf('.');
    return dot <= 0 || dot === base.length - 1 ? '' : base.slice(dot + 1).toLowerCase();
}

/** The kind from the type the phone said, else from the name's extension. */
export function attachFileKind(name: string, mime: string): AttachFileKind {
    const type = mime.toLowerCase();
    if (type === 'application/pdf') return 'pdf';
    if (type === 'text/csv' || type === 'text/tab-separated-values') return 'csv';
    if (ARCHIVE_TYPES.has(type)) return 'archive';
    if (type.startsWith('image/')) return 'image';
    if (type.startsWith('text/') || TEXT_TYPES.has(type)) return 'text';
    const extension = extensionOf(name);
    if (extension === 'pdf') return 'pdf';
    if (TABLE_EXTENSIONS.has(extension)) return 'csv';
    if (ARCHIVE_EXTENSIONS.has(extension)) return 'archive';
    if (IMAGE_EXTENSIONS.has(extension)) return 'image';
    if (TEXT_EXTENSIONS.has(extension)) return 'text';
    return 'other';
}

/**
 * Whether a picked file is an image to prepare as a photo: its type says so, or (no type) its name.
 * Never an SVG: it is a drawing's source, which an agent reads as text, and a JPEG of it would lose
 * that, so it goes as a file.
 */
export function looksLikeImage(file: { readonly name?: string; readonly type: string }): boolean {
    const type = file.type.toLowerCase();
    const extension = extensionOf(file.name ?? '');
    if (type === 'image/svg+xml' || (type === '' && extension === 'svg')) return false;
    if (type !== '') return type.startsWith('image/');
    return IMAGE_EXTENSIONS.has(extension);
}

/** The short type on a file chip: the extension in capitals ("PDF", "CSV"), else the kind in a word. */
export function fileTypeWord(name: string, mime: string): string {
    const extension = extensionOf(name);
    if (extension !== '' && extension.length <= 5) return extension.toUpperCase();
    switch (attachFileKind(name, mime)) {
        case 'pdf':
            return 'PDF';
        case 'csv':
            return 'Table';
        case 'archive':
            return 'Archive';
        case 'image':
            return 'Image';
        case 'text':
            return 'Text';
        case 'other':
            return 'File';
    }
}

/** "312 bytes", "12 KB", "1.2 MB", "24 MB": a size the way a chip says it. */
export function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return bytes === 1 ? '1 byte' : `${String(bytes)} bytes`;
    if (bytes < 1024 * 1024) return `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
    const mb = bytes / (1024 * 1024);
    return mb < 10 ? `${mb.toFixed(1)} MB` : `${String(Math.round(mb))} MB`;
}

/**
 * Whether an agent takes a pasted path as a picture: Claude Code (2.1.337) and Codex (0.172) attach
 * a pasted path ending in `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp` and draw `[Image #N]`; any other
 * path stays text in the prompt. The send waits for the pictures only.
 */
export function isAgentImagePath(path: string): boolean {
    return /\.(?:png|jpe?g|gif|webp)$/i.test(path);
}

// ── the uploads, as a prompt names them ──────────────────────────────────────────────────

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const FILE_MARK = `${PHONE_FILES_DIR}/`;
const PHOTO_MARK = `${PASTED_IMAGES_DIR}/`;
/** From the mark: the folder, the upload's own folder, and the name's first character. */
const FILE_HEAD = new RegExp(`^${PHONE_FILES_DIR}/${UUID}/(?=\\S)`);
/** From the mark: a photo `paste-image` wrote, `phone-<uuid>.jpg`, or the Mac's `clipboard-<uuid>.png`. */
const PHOTO_HEAD = new RegExp(`^${PASTED_IMAGES_DIR}/(?:phone|clipboard)-[0-9A-Za-z-]+\\.(?:jpe?g|png)`);
/** No path the phone made is longer: a scan never looks further than this either side of a mark. */
const PATH_REACH = 4096;
const BACKSLASH = '\\';

/** One upload path in a prompt's words: where it is, and which kind of upload. */
interface FoundPath {
    readonly start: number;
    readonly end: number;
    readonly kind: 'file' | 'photo';
}

const isSpace = (character: string | undefined): boolean => character !== undefined && /\s/.test(character);

/**
 * The upload paths in a prompt's words, in order. A path is pasted shell-escaped
 * (`Gate\ survey.pdf`), so a word runs to the first white space no backslash escapes. Found by the
 * folder's name and read outwards from it, never by a pattern that backtracks over a long word: a
 * prompt can be a 64 KB token with no space in it.
 */
function scanUploadPaths(text: string): FoundPath[] {
    const found: FoundPath[] = [];
    let from = 0;
    let floor = 0;
    for (;;) {
        const file = text.indexOf(FILE_MARK, from);
        const photo = text.indexOf(PHOTO_MARK, from);
        if (file < 0 && photo < 0) break;
        const isFile = file >= 0 && (photo < 0 || file < photo);
        const at = isFile ? file : photo;
        const head = (isFile ? FILE_HEAD : PHOTO_HEAD).exec(text.slice(at, at + 200));
        if (head === null) {
            from = at + 1;
            continue;
        }
        // The word's start: back to white space no backslash escapes.
        let start = at;
        const limit = Math.max(floor, at - PATH_REACH);
        while (start > limit && !(isSpace(text[start - 1]) && text[start - 2] !== BACKSLASH)) start -= 1;
        let end = at + head[0].length;
        if (isFile) {
            // The name: to the end of the word, a backslash taking the character after it.
            const stop = Math.min(text.length, end + PATH_REACH);
            while (end < stop) {
                const character = text[end];
                if (character === BACKSLASH && end + 1 < text.length && text[end + 1] !== '\n') end += 2;
                else if (isSpace(character)) break;
                else end += 1;
            }
        }
        found.push({ start, end, kind: isFile ? 'file' : 'photo' });
        from = end;
        floor = end;
    }
    return found;
}

/** A pasted path back as the path: the shell's backslashes off. */
export function unescapePath(pasted: string): string {
    return pasted.replace(/\\(.)/g, '$1');
}

/** One upload a prompt names. */
export interface PromptUpload {
    /** The path on the host, unescaped. */
    readonly path: string;
    /** What the chip says: the file's own name, or "Photo" for a photo left as a path. */
    readonly name: string;
    readonly kind: AttachFileKind;
    /** Known when this phone sent it this session (`rememberUpload`). */
    readonly bytes: number | null;
    readonly mime: string;
}

interface Remembered {
    readonly name: string;
    readonly bytes: number;
    readonly mime: string;
}

const remembered = new Map<string, Remembered>();
const REMEMBER_LIMIT = 500;

/** An upload this phone made: what Chat can say about its path later (its size and type). */
export function rememberUpload(path: string, file: Remembered): void {
    remembered.delete(path);
    remembered.set(path, file);
    if (remembered.size > REMEMBER_LIMIT) {
        const oldest = remembered.keys().next().value;
        if (oldest !== undefined) remembered.delete(oldest);
    }
}

/** Forget every upload (tests). */
export function resetRememberedUploads(): void {
    remembered.clear();
}

function uploadOf(pasted: string, photo: boolean): PromptUpload {
    const path = unescapePath(pasted);
    const known = remembered.get(path);
    const base = path.slice(path.lastIndexOf('/') + 1);
    if (photo) {
        return { path, name: known?.name ?? (base.startsWith('clipboard-') ? 'Pasted image' : 'Photo'), kind: 'image', bytes: known?.bytes ?? null, mime: known?.mime ?? 'image/jpeg' };
    }
    const name = known?.name ?? base;
    const mime = known?.mime ?? '';
    return { path, name, kind: attachFileKind(name, mime), bytes: known?.bytes ?? null, mime };
}

/**
 * The uploads a prompt's words name, in order, and the words without them. A photo's path counts
 * only when `photos` is true: where the prompt has its pictures drawn (Claude's `[Image #N]`
 * prompts), the path is a picture already, and is only taken out of the words.
 */
export function promptUploads(text: string, photos: boolean): { readonly uploads: readonly PromptUpload[]; readonly rest: string } {
    const found = scanUploadPaths(text);
    if (found.length === 0) return { uploads: [], rest: text };
    const uploads: PromptUpload[] = [];
    let rest = '';
    let at = 0;
    for (const path of found) {
        rest += `${text.slice(at, path.start)} `;
        at = path.end;
        if (path.kind === 'file') uploads.push(uploadOf(text.slice(path.start, path.end), false));
        else if (photos) uploads.push(uploadOf(text.slice(path.start, path.end), true));
    }
    return { uploads, rest: rest + text.slice(at) };
}
