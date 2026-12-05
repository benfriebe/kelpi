/**
 * The phone's general file upload (phone UI phase 2, task T9; CHAT-VIEW.md §3.5, C9;
 * docs/socket-handlers.md §15.7a).
 *
 *   upload-file  `pane_id`, `name`, `mime?`, `data` (base64)  → `{ok, pane_id, path, name, bytes}`
 *
 * A file the phone's composer attaches to a message for an agent pane: a PDF, a text file, a zip,
 * an image the phone could not decode. The daemon writes it, unchanged, to
 * `os.tmpdir()/kelpi-phone-files/<uuid>/<safe name>` and answers where, typing nothing; the
 * composer pastes the path ahead of the message's words when it is sent, as it does a photo's.
 * Photos keep `paste-image` (§15.7): Claude Code and Codex attach a pasted `.jpg` path as a
 * picture, and a photo is prepared on the phone first.
 *
 * WS-only, as the `transcript-*` verbs are: the control socket's vocabulary does not change, and
 * the hub matches the verb before the wire decode. It is never a plugin's (the hub refuses a
 * plugin session, and leaves the verb out of the operation hooks, which would see the bytes). This
 * module is the one place its name, request, reply, error codes and limits live, so the daemon and
 * the phone validate the same way.
 */

export const UPLOAD_COMMANDS = ['upload-file'] as const;
export type UploadCommand = (typeof UPLOAD_COMMANDS)[number];

export function isUploadCommand(command: string): command is UploadCommand {
    return (UPLOAD_COMMANDS as readonly string[]).includes(command);
}

/** The folder in the daemon's temp folder that uploaded files go in, each in a folder of its own. */
export const PHONE_FILES_DIR = 'kelpi-phone-files';
/** Where `paste-image` writes photos (and the Mac's ⌘V pastes), beside it in the temp folder. */
export const PASTED_IMAGES_DIR = 'kelpi-clipboard-images';

/**
 * The limits a client can see.
 *
 *   fileBytes   the largest file, decoded (25 MiB). Refused on the base64 length before decoding.
 *   nameBytes   a written name's longest, in UTF-8 bytes; a longer one is shortened, keeping its
 *               extension (`safeUploadName` in the daemon).
 *   nameChars   the longest `name` a request may carry at all, before it is made safe.
 *   mimeChars   the longest `mime`.
 */
export const UPLOAD_LIMITS = {
    fileBytes: 25 * 1024 * 1024,
    nameBytes: 120,
    nameChars: 1024,
    mimeChars: 127
} as const;

/**
 * The `code` of every refusal:
 *
 *   bad-request  a field is missing or malformed, or `data` is not base64 (the sentence says which)
 *   not-allowed  this connection may not upload (a plugin's session)
 *   no-pane      the pane is not there, or is not a terminal pane
 *   too-large    the file is over `UPLOAD_LIMITS.fileBytes`
 *   failed       anything else (the folder or the file could not be written); the sentence says what
 */
export const UPLOAD_ERROR_CODES = ['bad-request', 'not-allowed', 'no-pane', 'too-large', 'failed'] as const;
export type UploadErrorCode = (typeof UPLOAD_ERROR_CODES)[number];

export interface UploadFileRequest {
    readonly paneID: string;
    /** The name the phone gave the file, as it was picked or shared. Made safe by the daemon. */
    readonly name: string;
    /** The type the phone said, lower-cased, or null. Only ever used to name a file with no extension. */
    readonly mime: string | null;
    /** The bytes, base64. Checked by the daemon, which owns the caps. */
    readonly data: string;
}

export interface UploadFileReply {
    readonly ok: true;
    readonly pane_id: string;
    /** Where the daemon wrote it: `<tmp>/kelpi-phone-files/<uuid>/<name>`. */
    readonly path: string;
    /** The name it was written under (the safe name). */
    readonly name: string;
    readonly bytes: number;
}

export interface UploadFailure {
    readonly ok: false;
    readonly error: string;
    readonly code: UploadErrorCode;
}

export type UploadDecoded<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

/**
 * A type as `upload-file` takes it: lower-cased, its parameters (`; charset=…`) dropped. '' for
 * nothing, and null for something that is not a MIME type (which the verb refuses, so the phone
 * sends no type rather than that).
 */
export function uploadMime(value: string): string | null {
    const lowered = value.trim().toLowerCase().split(';')[0]?.trim() ?? '';
    if (lowered === '') return '';
    return lowered.length <= UPLOAD_LIMITS.mimeChars && MIME.test(lowered) ? lowered : null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * `upload-file`'s request, refused before anything is decoded or written: `pane_id` a pane id
 * (not a path), `name` a non-empty string of at most `nameChars`, `mime` absent, empty or a MIME
 * type, `data` a string (empty is an empty file). The base64 itself and the size are the daemon's.
 */
export function decodeUploadFileRequest(payload: unknown): UploadDecoded<UploadFileRequest> {
    const refuse = (error: string): { ok: false; error: string } => ({ ok: false, error });
    if (!isRecord(payload)) return refuse('upload-file requires pane_id');
    const paneID = payload['pane_id'];
    if (typeof paneID !== 'string' || paneID === '') return refuse('upload-file requires pane_id');
    if (paneID.length > 128 || /[/\\\0]/.test(paneID)) return refuse('upload-file: pane_id is not a pane id');
    const name = payload['name'];
    if (typeof name !== 'string' || name === '') return refuse('upload-file requires name');
    if (name.length > UPLOAD_LIMITS.nameChars) return refuse(`upload-file: name is longer than ${String(UPLOAD_LIMITS.nameChars)} characters`);
    const rawMime = payload['mime'];
    if (rawMime !== undefined && rawMime !== null && typeof rawMime !== 'string') return refuse('upload-file: mime must be a MIME type');
    const lowered = typeof rawMime === 'string' ? uploadMime(rawMime) : '';
    if (lowered === null) return refuse('upload-file: mime must be a MIME type');
    const data = payload['data'];
    if (typeof data !== 'string') return refuse('upload-file requires base64 data');
    return { ok: true, value: { paneID, name, mime: lowered === '' ? null : lowered, data } };
}
