/**
 * The files a phone may open from Chat (CHAT-VIEW.md §4 rule 4, phone Chat T6): the checks
 * behind `transcript-file`, before the daemon opens a viewer pane on anything.
 *
 * A request names a pane and a path the transcript holds, never a free path. The daemon serves it
 * only when ALL of these hold:
 *
 *   1. **No traversal.** Absolute, no `.` or `..` segment, no empty segment, no NUL: exactly the
 *      shape the normaliser writes (`resolvePath`), so a path that needed normalising is not one
 *      the transcript named.
 *   2. **Named or inside.** The pane's session named it (a Read, Write or Edit `file_path`, a
 *      Codex file change or image view: the reader's `paths`), or its real path lies inside one of
 *      the pane's workspace roots (its repositories and worktrees, and the directory the pane
 *      works in) after every root's own symlinks are resolved. A root that is `/` or the home
 *      folder itself is not a root: it would make "inside the workspace" mean "anywhere".
 *   3. **Not a secret.** Neither the path as named nor its real path is in a secret folder or is
 *      a secret file (`secretReason` below), checked on both so a link cannot launder one.
 *   4. **A regular file, opened as checked.** The real path is opened without following a link
 *      and non-blocking (a FIFO cannot hang the daemon), and compared by device and inode to what
 *      was resolved, so nothing is swapped in between. Not a directory, device, FIFO or socket.
 *   5. **Under its viewer's cap** (`TRANSCRIPT_WIRE_LIMITS.viewerBytes`).
 *
 * The order is deliberate: a path that is neither named nor inside the workspace is refused
 * before the daemon looks at the disk, so the verb is no oracle for what exists elsewhere.
 *
 * The same rules 1 to 3 hold for the `open` verb when a paired device sends it ("Open on the
 * Mac", `checkOpenFile`, socket-handlers.md §8.1.1), followed by "a regular file" and nothing
 * else: the Mac's own pane shows the file, so the phone's caps do not apply, and every file the
 * viewer could open can be opened on the Mac too.
 *
 * ## The secret list, and why
 *
 * A paired phone already holds the owner's shells (CHAT-VIEW.md §4, "the trust model"), so this
 * list is defence in depth, not the boundary: it keeps a phone screen, which is looked at in
 * public and screenshotted, from showing a credential because an agent happened to read one, and
 * bounds what a lost phone shows before it is revoked. It names places that hold credentials and
 * nothing a person would want to read on a phone:
 *
 *   - **Folders, anywhere in the path:** `.ssh` (private keys), `.gnupg` (private keys), `.aws`
 *     (`credentials`), `.azure`, `.kube` (cluster tokens and client certificates), `.docker`
 *     (`config.json` holds registry auth), `.password-store` (pass).
 *   - **Folders under the home folder:** `.config/gcloud`, `.config/gh` and `.config/hub` (GitHub
 *     tokens), `.local/share/keyrings`, `Library/Keychains`, `Library/Cookies`.
 *   - **Agent configuration:** every Claude Code config folder (`~/.claude`, `~/.claude_<n>`,
 *     each profile's `CLAUDE_CONFIG_DIR`) and Codex home (`~/.codex`, each profile's
 *     `CODEX_HOME`) except their `projects/` and `sessions/` transcript trees: the rest holds
 *     `.credentials.json`, `auth.json` and API keys.
 *   - **Kelpi's own folders:** the daemon's data folder (the database, `devices.json`) and run
 *     folder (the owner token), wherever the environment puts them.
 *   - **Files by name, anywhere:** `.env` and `.env.<anything>` (but not the committed templates
 *     `.env.example`, `.env.sample`, `.env.template`, `.env.dist`, `.env.defaults`), `.envrc`
 *     (direnv exports), `.netrc` and `_netrc`, `.npmrc`, `.pypirc`, `.git-credentials`, `.pgpass`,
 *     `.htpasswd`, `.credentials.json`, and SSH private keys by their default names (`id_rsa`,
 *     `id_dsa`, `id_ecdsa`, `id_ed25519` and their `_sk` forms; the `.pub` halves are fine).
 *   - **Files by extension:** `.pem`, `.key`, `.p12`, `.pfx`, `.jks`, `.keystore`, `.keychain`,
 *     `.keychain-db`, `.kdbx`: private keys, certificate bundles, key stores and password
 *     databases.
 *
 * Matching is by path segment and case-insensitive (macOS volumes usually are), on both the
 * named and the real path.
 */

import { constants, promises as fsp } from 'node:fs';
import path from 'node:path';

import { sniffImage, viewerFor } from '@kelpi/core/transcript';
import { TRANSCRIPT_WIRE_LIMITS, type TranscriptErrorCode, type ViewerKind } from '@kelpi/protocol';

import { isInside } from './validate.js';

/** Folder names refused wherever they appear in a path. */
export const SECRET_FOLDERS: readonly string[] = ['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.password-store'];

/** Folders refused under the home folder, as segments relative to it. */
export const SECRET_HOME_FOLDERS: readonly string[] = [
    '.config/gcloud',
    '.config/gh',
    '.config/hub',
    '.local/share/keyrings',
    'Library/Keychains',
    'Library/Cookies'
];

/** File names refused anywhere (lower case). */
export const SECRET_FILE_NAMES: readonly string[] = [
    '.env',
    '.envrc',
    '.netrc',
    '_netrc',
    '.npmrc',
    '.pypirc',
    '.git-credentials',
    '.pgpass',
    '.htpasswd',
    '.credentials.json',
    'id_rsa',
    'id_dsa',
    'id_ecdsa',
    'id_ed25519',
    'id_ecdsa_sk',
    'id_ed25519_sk'
];

/** `.env.<x>` templates that are committed on purpose and hold no secret. */
export const ENV_TEMPLATES: readonly string[] = ['.env.example', '.env.sample', '.env.template', '.env.dist', '.env.defaults'];

/** Extensions refused anywhere (lower case, without the dot). */
export const SECRET_EXTENSIONS: readonly string[] = ['pem', 'key', 'p12', 'pfx', 'jks', 'keystore', 'keychain', 'keychain-db', 'kdbx'];

/** The subfolders of an agent's config folder a phone may read: its transcripts. */
const AGENT_TRANSCRIPT_FOLDERS: readonly string[] = ['projects', 'sessions'];

export interface SecretRules {
    readonly home: string;
    /**
     * Agent config folders (Claude Code's and Codex's, every profile's), refused except their
     * transcript trees. `~/.claude`, `~/.claude_<n>` and `~/.codex` are added by `secretReason`.
     */
    readonly agentConfigDirs: readonly string[];
    /** Kelpi's own folders (data, run), refused entirely. */
    readonly kelpiDirs: readonly string[];
}

function lower(value: string): string {
    return value.toLowerCase();
}

/** `child` is `parent` or inside it, compared case-insensitively. */
function within(child: string, parent: string): boolean {
    const a = lower(child.replace(/\/+$/, ''));
    const b = lower(parent.replace(/\/+$/, ''));
    if (b === '') return false;
    return a === b || a.startsWith(`${b}/`);
}

/** The home folder's own agent config folders: `.claude`, `.claude_<anything>`, `.codex`. */
function homeAgentFolder(home: string, file: string): string | null {
    if (!within(file, home)) return null;
    const rest = file.slice(home.replace(/\/+$/, '').length + 1);
    const first = rest.split('/')[0] ?? '';
    if (/^\.claude(_[^/]*)?$/i.test(first) || /^\.codex$/i.test(first)) return path.join(home, first);
    return null;
}

/**
 * Why `file` (absolute) may not be shown on a phone, as a few words for the refusal; null when
 * it may. Pure: it looks at the path, never the disk.
 */
export function secretReason(file: string, rules: SecretRules): string | null {
    const segments = file.split('/').filter((part) => part !== '');
    const folders = segments.slice(0, -1).map(lower);
    for (const folder of SECRET_FOLDERS) {
        if (folders.includes(folder)) return `it is inside a ${folder} folder`;
    }
    for (const folder of SECRET_HOME_FOLDERS) {
        if (within(file, path.join(rules.home, folder))) return `it is inside ~/${folder}`;
    }
    for (const dir of rules.kelpiDirs) {
        if (dir !== '' && within(file, dir)) return "it is one of Kelpi's own files";
    }
    const agentDirs = [...rules.agentConfigDirs];
    const homeAgent = homeAgentFolder(rules.home, file);
    if (homeAgent !== null) agentDirs.push(homeAgent);
    for (const dir of agentDirs) {
        if (dir === '' || !within(file, dir)) continue;
        const allowed = AGENT_TRANSCRIPT_FOLDERS.some((folder) => within(file, path.join(dir, folder)) && lower(file) !== lower(path.join(dir, folder)));
        if (!allowed) return "it is in an agent's settings, which hold its keys";
    }
    const name = lower(segments[segments.length - 1] ?? '');
    if (SECRET_FILE_NAMES.includes(name)) return 'files with that name hold secrets';
    if (name.startsWith('.env.') && !ENV_TEMPLATES.includes(name)) return 'files with that name hold secrets';
    const dot = name.lastIndexOf('.');
    if (dot > 0 && SECRET_EXTENSIONS.includes(name.slice(dot + 1))) return 'files of that kind hold keys';
    return null;
}

/** Exactly the shape the normaliser writes: absolute, no `.`, `..` or empty segment, no NUL. */
export function isPlainAbsolutePath(file: string): boolean {
    if (!file.startsWith('/') || file.includes('\0')) return false;
    if (file === '/') return false;
    const segments = file.slice(1).split('/');
    return segments.every((part) => part !== '' && part !== '.' && part !== '..');
}

/** Roots that are too wide to count as "the workspace": `/` and the home folder itself. */
export function usableRoots(roots: readonly string[], home: string): string[] {
    const out: string[] = [];
    for (const root of roots) {
        const trimmed = root.replace(/\/+$/, '');
        if (trimmed === '' || !path.isAbsolute(trimmed)) continue;
        if (lower(trimmed) === lower(home.replace(/\/+$/, ''))) continue;
        if (!out.includes(trimmed)) out.push(trimmed);
    }
    return out;
}

export type ViewerFileCheck =
    | {
          readonly ok: true;
          /** The checked real path. */
          readonly real: string;
          readonly dev: number;
          readonly ino: number;
          readonly size: number;
          readonly mtimeMs: number;
          readonly viewer: ViewerKind;
      }
    | { readonly ok: false; readonly code: TranscriptErrorCode; readonly error: string };

export interface ViewerFileCheckInput {
    /** As the transcript names it. */
    readonly path: string;
    /** Whether the pane's session named this path (as written; also asked for the real path). */
    readonly named: (file: string) => Promise<boolean>;
    /** The pane's workspace roots (`usableRoots` is applied here). */
    readonly roots: readonly string[];
    readonly rules: SecretRules;
}

const refuse = (code: TranscriptErrorCode, error: string): ViewerFileCheck => ({ ok: false, code, error });

/** How many leading bytes decide "text or binary", and an image's real type. */
const SNIFF_BYTES = 64 * 1024;

/** The real path of each root, so a root behind a link (`/tmp` on macOS) still contains its files. */
async function realRoots(roots: readonly string[]): Promise<string[]> {
    const out: string[] = [];
    for (const root of roots) {
        out.push(root);
        try {
            const real = await fsp.realpath(root);
            if (!out.includes(real)) out.push(real);
        } catch {
            // A root that is gone contains nothing.
        }
    }
    return out;
}

/** The words a refusal is said in: the viewer's (`transcript-file`) or `open`'s. */
interface RuleWords {
    /** The verb a `bad-request` names. */
    readonly verb: string;
    /** The sentence for a secret, as named or as resolved. */
    readonly secret: (name: string, why: string) => string;
}

const VIEWER_WORDS: RuleWords = {
    verb: 'transcript-file',
    secret: (name, why) => `Kelpi does not show ${name} on a phone: ${why}.`
};

const OPEN_WORDS: RuleWords = {
    verb: 'open',
    secret: (name, why) => `Kelpi does not open ${name} from a paired device: ${why}.`
};

type Located = { readonly ok: true; readonly real: string } | { readonly ok: false; readonly code: TranscriptErrorCode; readonly error: string };

/**
 * Rules 1 to 3 of the module note, shared by the viewer and by `open` from a paired device: a
 * plain absolute path, not a secret as named, named by the session or inside the workspace, and
 * not a secret as resolved. Answers the real path, or the refusal in `words`.
 */
async function locate(input: ViewerFileCheckInput, words: RuleWords): Promise<Located> {
    const named = input.path;
    if (!isPlainAbsolutePath(named)) return { ok: false, code: 'bad-request', error: `${words.verb}: path must be a plain absolute path, with no . or .. in it` };
    const name = path.basename(named);
    const lexical = secretReason(named, input.rules);
    if (lexical !== null) return { ok: false, code: 'not-allowed', error: words.secret(name, lexical) };

    const roots = usableRoots(input.roots, input.rules.home);
    const notOurs: Located = { ok: false, code: 'not-allowed', error: `${name} is not a file this session named or one in its workspace.` };
    let real: string;
    try {
        real = await fsp.realpath(named);
    } catch {
        // Existence is said only about a file the session named or one in its workspace.
        if (!roots.some((root) => isInside(root, named)) && !(await input.named(named))) return notOurs;
        return { ok: false, code: 'no-file', error: `${name} is not there any more.` };
    }
    // Inside the workspace needs no search of the transcript; anything else must be named in it.
    const inside = (await realRoots(roots)).some((root) => isInside(root, real));
    if (!inside && !(await input.named(named)) && !(real !== named && (await input.named(real)))) return notOurs;
    const resolved = secretReason(real, input.rules);
    if (resolved !== null) return { ok: false, code: 'not-allowed', error: words.secret(name, resolved) };
    return { ok: true, real };
}

export type OpenFileCheck = { readonly ok: true; readonly real: string } | { readonly ok: false; readonly code: TranscriptErrorCode; readonly error: string };

/**
 * `open` from a paired device (socket-handlers.md §8.1.1): the viewer's rules 1 to 3, then a
 * regular file. No size cap and no sniffing: the Mac's own pane shows it, so "Open on the Mac"
 * works for every file the viewer could open, the ones too large or not text to show on a phone
 * included. Answers the real path, which is what the Mac then opens.
 */
export async function checkOpenFile(input: ViewerFileCheckInput): Promise<OpenFileCheck> {
    const located = await locate(input, OPEN_WORDS);
    if (!located.ok) return located;
    const name = path.basename(input.path);
    // Not followed: a link swapped in since the real path was resolved is not a file.
    const stat = await fsp.lstat(located.real).catch(() => null);
    if (stat === null) return { ok: false, code: 'no-file', error: `${name} is not there any more.` };
    if (!stat.isFile()) return { ok: false, code: 'no-file', error: `${name} is not a regular file.` };
    return { ok: true, real: located.real };
}

/**
 * The checks above, in order. Resolves the real path, opens it to compare, sniffs its first bytes
 * and closes it again: the viewer pane reads the file through `readViewerFile` each time.
 */
export async function checkViewerFile(input: ViewerFileCheckInput): Promise<ViewerFileCheck> {
    const located = await locate(input, VIEWER_WORDS);
    if (!located.ok) return located;
    const { real } = located;
    const name = path.basename(input.path);

    let handle: fsp.FileHandle;
    try {
        handle = await fsp.open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch {
        return refuse('no-file', `${name} could not be opened.`);
    }
    try {
        const opened = await handle.stat();
        if (!opened.isFile()) return refuse('no-file', `${name} is not a regular file.`);
        const now = await fsp.stat(real).catch(() => null);
        if (now === null || now.dev !== opened.dev || now.ino !== opened.ino) return refuse('no-file', `${name} changed while it was opened; try again.`);
        let viewer: ViewerKind = viewerFor(real);
        if (viewer !== 'none') {
            const head = Buffer.alloc(Math.min(SNIFF_BYTES, opened.size));
            const { bytesRead } = head.length === 0 ? { bytesRead: 0 } : await handle.read(head, 0, head.length, 0);
            const bytes = head.subarray(0, bytesRead);
            if (viewer === 'image') {
                if (sniffImage(bytes) === null) viewer = 'none';
            } else if (bytes.includes(0)) {
                viewer = 'none';
            }
        }
        if (viewer !== 'none' && opened.size > TRANSCRIPT_WIRE_LIMITS.viewerBytes[viewer]) {
            const cap = Math.round(TRANSCRIPT_WIRE_LIMITS.viewerBytes[viewer] / (1024 * 1024));
            return refuse('too-large', `${name} is too large to show on a phone (over ${String(cap)} MB). Open it on the Mac.`);
        }
        return { ok: true, real, dev: opened.dev, ino: opened.ino, size: opened.size, mtimeMs: Math.round(opened.mtimeMs), viewer };
    } finally {
        await handle.close();
    }
}

/**
 * Is a viewer pane's file still the one `checkViewerFile` checked? The same test `readViewerFile`
 * makes before it reads, without reading: opened without following a link, a regular file, the
 * same device and inode, at most `cap` bytes. The image watch asks it on each change it sees, since
 * an image viewer's bytes go out over the asset route rather than through a read here.
 */
export async function viewerFileStill(file: { readonly real: string; readonly dev: number; readonly ino: number }, cap: number): Promise<boolean> {
    let handle: fsp.FileHandle;
    try {
        handle = await fsp.open(file.real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch {
        return false;
    }
    try {
        const stat = await handle.stat();
        return stat.isFile() && stat.dev === file.dev && stat.ino === file.ino && stat.size <= cap;
    } catch {
        return false;
    } finally {
        await handle.close().catch(() => undefined);
    }
}

/**
 * A viewer pane's file read again (each load and each change the watch sees): opened without
 * following a link, compared by device and inode to what `checkViewerFile` checked, and read at
 * most `cap` bytes. A file replaced since the check is refused, never read.
 */
export async function readViewerFile(file: { readonly real: string; readonly dev: number; readonly ino: number }, cap: number): Promise<string> {
    const name = path.basename(file.real);
    let handle: fsp.FileHandle;
    try {
        handle = await fsp.open(file.real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch {
        throw new Error(`${name} is not there any more.`);
    }
    try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.dev !== file.dev || stat.ino !== file.ino) throw new Error(`${name} was replaced on disk; open it again from the chat.`);
        if (stat.size > cap) throw new Error(`${name} grew too large to show on a phone. Open it on the Mac.`);
        const buffer = Buffer.alloc(stat.size);
        let got = 0;
        while (got < buffer.length) {
            const { bytesRead } = await handle.read(buffer, got, buffer.length - got, got);
            if (bytesRead <= 0) break;
            got += bytesRead;
        }
        return buffer.subarray(0, got).toString('utf8');
    } finally {
        await handle.close();
    }
}
