/**
 * Desktop gestures the CLI has no vocabulary for: the ⌘O picker, ⌘-clicking a path in a
 * terminal, hosting `$EDITOR` in a markdown pane, the ••• menu's shell items, and rebinding the
 * control socket.
 *
 * WS-only for the usual reason (`WS_ONLY_COMMANDS`): giving any of them a wire verb would be a
 * compatibility surface owed to the shipped Swift CLI forever. They live on their own channel
 * rather than inside `handleWsOnlyCommand` because each one needs something the store alone
 * cannot give — a PTY, the terminal buffer, the broadcast seam, or the control listeners.
 *
 * ## The three shapes, and why all of them go through the daemon
 *
 * The Electron shell has **no preload script** (`shell/src/main.ts` explains why: the renderer
 * surface stays empty and there is no `contextBridge` API for a compromised page to reach), so
 * the page and the main process cannot talk directly. They already have a channel that works in
 * every state — the daemon — and `reveal-path` (client → daemon → shell) and `reveal-request`
 * (shell → daemon → client) are the two one-way shapes it takes. The third closes the loop:
 *
 *   client → daemon → shell   `shell-action` → a `shell-action` broadcast
 *                             (`open-file-dialog`, `install-cli`, `check-for-updates`)
 *   shell  → daemon → client  `menu-request` (`ws/sync.ts`) → a `menu-command` fan-out
 *                             (the Help menu item, ⌘O from the native File menu)
 *   client → shell → client   `shell-action` `choose-folder-dialog` (a `request_id`), answered
 *                             by `choose-folder-answer` → a `choose-folder-result` sent to the
 *                             ONE connection that asked (`ws/sync.ts`); and the same loop for
 *                             `resolve-dropped-files`, answered by `dropped-files-answer` → a
 *                             `dropped-files-result` (#288), and for `resolve-clipboard-files`,
 *                             answered with the same frames (#382)
 *   shell ⇄ daemon ⇄ client   #286's update surface: the shell pushes `update-state` (its update
 *                             flow's current view) to its own window's page, and the page sends
 *                             its buttons back as `shell-action` `update-action`
 *
 * The shell answers `open-file-dialog` with a **native** `dialog.showOpenDialog` and then sends
 * the chosen path back over its own control connection as the ordinary `open` verb — the same
 * path Finder's "Open With" already takes (`shell/src/main.ts` `forwardOpen`). Nothing about the
 * file open is special-cased: the daemon sees one `open` command, whoever raised it.
 *
 * `choose-folder-dialog` (#283) cannot work that way, because a chosen directory means nothing to
 * the daemon: it is an input to whichever surface asked (Settings ▸ Repositories scans or adds
 * it, the inspector's Add Repository sheet fills its field). So it is a request with an id. This
 * channel validates it (an id, and a window, so exactly one shell raises exactly one panel) and
 * broadcasts it like any other action. `ws/sync.ts` owns the rest: it refuses the request from a
 * paired device, or when no shell able to answer is attached for that window; it remembers which
 * session asked; it relays a `choose-folder-answer` to that session alone, and only when it came
 * from the named window's own shell connection; and it answers null itself when that shell goes
 * away, the pending set overflows, or `CHOOSE_FOLDER_TIMEOUT_MS` passes. It is deliberately
 * generic: the answer is a path or null, and what to do with it is the requester's business, so
 * the next surface that needs a folder adds no protocol.
 *
 * `resolve-dropped-files` (#288) is the same loop with a different question. A file dragged from
 * Finder onto a terminal pane reaches the page as a `File` with no path (Chromium keeps file
 * paths out of a drag's `text/uri-list`, and `webUtils.getPathForFile` needs a preload), so the
 * page parks the `File`s on a page global under the request id and asks; the window's shell reads
 * them back over its own `webContents.debugger`, resolves each with `DOM.getFileInfo`, and answers
 * with the paths. Validation, admission, routing, the shell-gone and overflow answers are shared
 * with the folder request (`isAnsweredShellAction` here, one pending map in `ws/sync.ts`); only
 * the answer's shape and its timeout (`DROPPED_FILES_TIMEOUT_MS`, seconds) differ. The page, not
 * this channel, then types the escaped paths with `drop-text`, so a dropped path is a paste in
 * every respect a typed-by-text drop already was.
 *
 * `resolve-clipboard-files` (#382) asks the same question of the pasteboard instead of a drop: a
 * file link copied by CleanShot or Finder is invisible to the page's clipboard API, so ⌘V asks the
 * window's shell, which reads its own pasteboard. Nothing is parked, the answer and result frames
 * are the drop's, and the timeout is `CLIPBOARD_FILES_TIMEOUT_MS` (a local read, so seconds).
 *
 * `update-action` / `update-state` (#286) are the update flow drawn in the page
 * (`protocol/src/ws/update.ts` has the whole contract). Not an answered action: the shell's flow
 * is a state machine the page merely draws, so there is no request to pair an answer with. The
 * guards are the answered actions' all the same, applied in `ws/sync.ts`: a paired device may
 * not press a button, a window with no shell declaring `update-surface` is refused at once, and
 * an `update-state` is accepted only from the named window's own owner Electron session that
 * declared the capability. This channel validates the verb (`UPDATE_USER_ACTIONS`) and the
 * optional `seq`, and requires the window.
 *
 * ## `open-terminal-target` (CONT-122 / TERM-052)
 *
 * `GhosttyApp.swift:267-292` got a URL from libghostty's own link detection. Neither renderer
 * this port ships exposes one, so the split is the same one scrollback search already took: the
 * client computes the clicked **cell** from the pane's grid geometry, and the daemon — which
 * holds the authoritative `@xterm/headless` buffer, decides what is there. Two reads, in order
 * (#83):
 *
 * 1. the **OSC 8 hyperlink** on the cell (`hyperlinkAt`, `term/service.ts`). A TUI that emits
 *    hyperlinks has told us the address outright, and the text under the cursor is only its
 *    title; preferring the attribute is what makes a ⌘-click in a Codex pane work at all.
 * 2. otherwise the **token** at the cell (`cellText` + `tokenAt`), with the Swift trimming
 *    rules, resolved against the pane's working directory.
 *
 * Only a `.md` file opens a markdown pane (and, #324, a `.csv`/`.tsv` file a csv pane, reply
 * `opened: 'csv'`, and an image file an image pane, reply `opened: 'image'`, content-panes.md
 * §12); everything else is reported back so the client can
 * fall through to the system opener, exactly as returning `false` did in Swift. A click that
 * was AIMED at a link and refused carries `reason: 'link-not-http'` so the client can say so;
 * a click on prose or empty screen carries no reason and stays silent, which is the difference
 * between a useful message and a toast on every stray ⌘-click.
 *
 * ## `probe-terminal-target` (#326, #303)
 *
 * `open-terminal-target`'s question without the click: the same two reads and the same answer,
 * no side effects (a `markdown` answer says `probe: true` and opens nothing), plus a `span` (one
 * `{ row, col, width }` run of cells per viewport row) on an `external`, `markdown`, `csv` or
 * `image` answer. The
 * plain-click link menu (#326) offers a menu only for an `external` answer; the hover underline
 * (#303) underlines exactly the `span`. Neither can offer what a ⌘-click would refuse.
 *
 * A probe reads at most `PROBE_MAX_ROWS` rows either side of the cell (a longer line answers
 * none), and its file existence check is asynchronous and bounded (`createProbeFileExists`):
 * the hover runs it on every cell the pointer crosses.
 *
 * A verb of its own rather than a flag on the click's, because a daemon that predates it would
 * ignore the flag and run the click: a hover over a `.md` path on an older remote peer would open
 * panes. An older daemon answers an unknown verb with an error, which the client reads as "no
 * link". Plugin operation hooks do not see it (`plugins/service.ts`), as they do not see `ping`:
 * it runs on every cell the pointer crosses, and it does nothing a hook could police. The one
 * place the underline and the click can then differ: a plugin hook that refuses
 * `open-terminal-target` refuses the click on a link the hover underlined.
 *
 * ## A click in history (#327)
 *
 * Both verbs take two optional fields from a client scrolled into history: `scroll_offset`, how
 * many lines above the live bottom its viewport is, and `row_text`, the rows above, at and below
 * the clicked one as it shows them (`rowFingerprint`, `term/service.ts`). The daemon's buffer
 * never scrolls, so the row is located first (`locateRow`): checked where the offset says, and,
 * when history differs between the two ends for a moment (output that reached one first, a resize
 * before its resync), looked for nearby and taken only where it occurs once. Then both reads run
 * at that offset, and a probe's `span` comes back in the client's viewport rows. A row that cannot
 * be found answers `opened: 'none'`, with `reason: 'history-moved'` when the client's row held
 * something link-shaped (`rowLooksLinked`), so the click says why and a click on prose stays
 * silent. `row_text` is only ever compared and checked for that shape; nothing in it is opened.
 * Malformed or out-of-range fields are ignored (the live row is read, as a daemon older than them
 * does). With neither field nothing changes. Every answer to a question that carried them echoes
 * `scroll_offset`, which is how a client tells this daemon from an older one that ignored them.
 *
 * ## `markdown-external-editor` (CONT-081…091)
 *
 * `open` resolves `$VISUAL`/`$EDITOR` (`content/external-editor.ts`), records the launch command
 * on the pane and gives the pane a PTY running it. The pane is a markdown pane throughout — it
 * is `externalEditorCommand` that makes the client draw a terminal instead of the preview, and
 * the same field is what `paneProcessTerminated` reads to flip the pane back to preview when the
 * editor exits on its own (CONT-091). Sync groups are unaffected by construction: `syncedPaneIDs`
 * admits shell panes only, so an editor pane can never join the broadcast group (CONT-089's
 * sibling rule), and `refreshSyncGroup` is called anyway so the group is recomputed from truth.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    CHOOSE_FOLDER_DIALOG_ACTION,
    RESOLVE_CLIPBOARD_FILES_ACTION,
    RESOLVE_DROPPED_FILES_ACTION,
    UPDATE_ACTION_SHELL_ACTION,
    UPDATE_USER_ACTIONS,
    isCsvPath,
    isImagePath,
    isUpdateUserAction,
    updateSeq,
    type JsonObject
} from '@kelpi/protocol';

import type { EditorResolver } from '../content/external-editor.js';
import { formatEditorCommand } from '../content/external-editor.js';
import { CLOSERS, OPENERS, PROSE_BREAK, TRAILING_PUNCTUATION, urlEnd } from '../content/url-end.js';
import {
    refreshSyncGroup,
    spawnEnvVars,
    type PaneHandlerContext
} from '../handlers/pane/index.js';
import { visiblePane, workspaceByID, workspaceContainingVisiblePane } from '../store/derived.js';
import type { TerminalCellSpan } from '../term/service.js';
import { newUUID } from '@kelpi/core/codec';

export const DESKTOP_COMMANDS = [
    'shell-action',
    'restart-control-server',
    'open-terminal-target',
    'probe-terminal-target',
    'markdown-external-editor',
    'paste-image',
    'drop-text'
] as const;
export type DesktopCommand = (typeof DESKTOP_COMMANDS)[number];

export function isDesktopCommand(command: string): command is DesktopCommand {
    return (DESKTOP_COMMANDS as readonly string[]).includes(command);
}

/** What a client may ask the attached Electron shell to do. Anything else is refused. */
export const SHELL_ACTIONS = [
    'open-file-dialog',
    'install-cli',
    'check-for-updates',
    CHOOSE_FOLDER_DIALOG_ACTION,
    RESOLVE_DROPPED_FILES_ACTION,
    RESOLVE_CLIPBOARD_FILES_ACTION,
    UPDATE_ACTION_SHELL_ACTION
] as const;
export type ShellAction = (typeof SHELL_ACTIONS)[number];

/**
 * The actions that come back with an answer for the page that asked (#283's folder panel, #288's
 * dropped-file paths, #382's copied-file paths). Each carries a `request_id` and names its window, and `ws/sync.ts` routes
 * the shell's answer to the asking connection by that id.
 */
export const ANSWERED_SHELL_ACTIONS = [
    CHOOSE_FOLDER_DIALOG_ACTION,
    RESOLVE_DROPPED_FILES_ACTION,
    RESOLVE_CLIPBOARD_FILES_ACTION
] as const;
export type AnsweredShellAction = (typeof ANSWERED_SHELL_ACTIONS)[number];

export function isAnsweredShellAction(action: unknown): action is AnsweredShellAction {
    return (ANSWERED_SHELL_ACTIONS as readonly unknown[]).includes(action);
}

/**
 * The longest `request_id` an answered action (`choose-folder-dialog`, `resolve-dropped-files`)
 * may carry. A client mints a UUID; anything much longer is not one of ours, and the id is held
 * in the daemon's pending map until answered.
 */
export const MAX_SHELL_ANSWER_REQUEST_ID_LENGTH = 128;

/** The broadcast the shell listens for (`shell/src/status.ts`). */
export const SHELL_ACTION_EVENT = 'shell-action';

/** Extensions the ⌘-click route opens as a markdown pane. Swift: `path.hasSuffix(".md")`. */
export const TERMINAL_MARKDOWN_SUFFIX = '.md';

/** Where a pasted image lands, exactly as `ClipboardImageHelper.swift:10-42` chose. */
export const CLIPBOARD_IMAGE_DIR = 'kelpi-clipboard-images';
/** A pasted image bigger than this is refused rather than buffered (a 32 MB base64 line). */
export const MAX_PASTE_IMAGE_BYTES = 24 * 1024 * 1024;

/**
 * The image types `paste-image` writes, each with its magic number and the extension the file is
 * named with. JPEG is the phone's attachment (CHAT-VIEW.md §3.5): a photo re-encoded on the phone,
 * which also drops its EXIF and so its location.
 */
const PASTE_IMAGE_TYPES: Readonly<Record<string, { readonly extension: string; readonly magic: readonly number[] }>> = {
    'image/png': { extension: 'png', magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
    'image/jpeg': { extension: 'jpg', magic: [0xff, 0xd8, 0xff] }
};

/**
 * The shell-escape set `SurfaceView.swift:29-33` applies before typing a path — the same one the
 * client uses for a dropped path, restated here because this side types the path too.
 */
const SHELL_ESCAPE_CHARACTERS = new Set([...' \t\\()[]{}<>"\'`!#$&;|*?']);

export function shellEscapePath(target: string): string {
    let out = '';
    for (const character of target) {
        if (SHELL_ESCAPE_CHARACTERS.has(character)) out += '\\';
        out += character;
    }
    return out;
}

export interface DesktopChannel {
    run(command: DesktopCommand, payload: Record<string, unknown>): Promise<JsonObject>;
}

export interface DesktopChannelOptions {
    readonly ctx: PaneHandlerContext;
    /** `$VISUAL`/`$EDITOR` resolution + launch-command formatting (CONT-082…088). */
    readonly editor?: EditorResolver | undefined;
    /**
     * Close and re-bind the control listeners (APP-054 / AGNT-006). Absent = the verb answers
     * "not available", which is what a daemon composed without a control server should say.
     */
    readonly restartControl?: (() => Promise<{ socketPath: string; tcpPort?: number | undefined }>) | undefined;
    /** Existence probe; injected by tests so no real file is needed. */
    readonly fileExists?: ((target: string) => boolean) | undefined;
    /**
     * The same question for `probe-terminal-target` (#303), which must never block: a hover runs
     * it on every path the pointer crosses. Defaults to `createProbeFileExists()`; when a test
     * injects only `fileExists`, that is used for both.
     */
    readonly probeFileExists?: ((target: string) => Promise<boolean>) | undefined;
    readonly onError?: ((error: Error, context: string) => void) | undefined;
}

function failure(error: string): JsonObject {
    return { ok: false, error };
}

function text(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function integer(value: unknown): number | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    return Math.trunc(value);
}

/** The largest `scroll_offset` a history click may name (#327); anything else is ignored. */
export const MAX_SCROLL_OFFSET = 1_000_000;
/** The longest `row_text` entry a history click may send, in UTF-16 units (#327). */
export const MAX_ROW_TEXT = 4096;

/**
 * A history click's position (#327): `scroll_offset` (lines above the live bottom) and
 * `row_text` (three row fingerprints, above / at / below the clicked row, `null` for a
 * neighbour past the end of the client's buffer). Either one malformed or out of range is
 * ignored, which reads the live row exactly as a daemon older than the fields does: never a
 * failed click. Undefined at offset 0.
 */
export function historyPosition(
    payload: Record<string, unknown>
): { readonly scrollOffset: number; readonly rowText?: readonly (string | null)[] } | undefined {
    const offset = integer(payload['scroll_offset']);
    if (offset === undefined || offset <= 0 || offset > MAX_SCROLL_OFFSET) return undefined;
    const raw = payload['row_text'];
    const rowText =
        Array.isArray(raw) &&
        raw.length === 3 &&
        raw.every((entry) => entry === null || (typeof entry === 'string' && entry.length <= MAX_ROW_TEXT))
            ? (raw as (string | null)[])
            : undefined;
    return rowText === undefined ? { scrollOffset: offset } : { scrollOffset: offset, rowText };
}

/**
 * Whether a history row the daemon could not find held something a click could have been aimed
 * at (#327): any whitespace-separated token that is a URL, a link with a scheme, or a path Kelpi
 * opens itself. That decides only whether the refusal carries a reason (and the client a toast),
 * as for every other refusal; nothing in the client's text is ever opened.
 */
export function rowLooksLinked(rowText: string): boolean {
    return rowText
        .split(/\s+/)
        .some(
            (token) =>
                token !== '' &&
                (urlFromToken(token) !== null ||
                    looksLikeLink(token) ||
                    isCsvPath(token) ||
                    isImagePath(token) ||
                    token.endsWith(TERMINAL_MARKDOWN_SUFFIX))
        );
}

// ---------------------------------------------------------------------------
// Terminal token extraction (pure — the interesting half of `open-terminal-target`)
// ---------------------------------------------------------------------------

/**
 * Box-drawing and block characters, which are never part of a token either (#83).
 *
 * A full-screen TUI draws its frames out of these, and it draws them with NO padding cell when
 * the content fills the box: ratatui renders `│https://example.com/x│`, and with `│` (U+2502)
 * absent from the break set the token kept the border, `urlFromToken`'s scheme anchor failed and
 * a ⌘-click on a perfectly ordinary URL did nothing at all. The ASCII `|` was already here; its
 * Unicode cousins are what actual TUIs emit.
 *
 * The whole light/heavy/double block (U+2500…U+257F) plus the shade and full blocks a TUI uses
 * for gauges and dividers (U+2588, U+2591…U+2593). None of them appear in a path or a URL, so
 * there is nothing to lose by breaking on all of them.
 */
const BOX_DRAWING_BREAK: ReadonlySet<string> = (() => {
    const characters = new Set<string>();
    for (let code = 0x2500; code <= 0x257f; code += 1) characters.add(String.fromCodePoint(code));
    for (const code of [0x2588, 0x2591, 0x2592, 0x2593]) characters.add(String.fromCodePoint(code));
    return characters;
})();

/**
 * Characters that can never be *inside* a clicked path token.
 *
 * Whitespace ends a token; the quote/bracket/pipe set is the shell-and-prose punctuation that
 * wraps paths in real terminal output (`cat "notes.md"`, `<docs/a.md>`, `foo | bar`), and
 * `PROSE_BREAK` is its typographic cousin (curly quotes, an em dash, an ellipsis) that an agent
 * glues straight onto a link (`(https://…)—it fixes`). Everything else — including `(`, `)`,
 * `[`, `]`, `-`, `_`, `.` — stays, because those appear in real file names; the trims below are
 * what handle them at the edges.
 */
const TOKEN_BREAK = new Set([' ', '\t', '\n', '\r', '"', "'", '`', '<', '>', '|', ...PROSE_BREAK, ...BOX_DRAWING_BREAK]);
/** Trimmed off the end of a path token: sentence punctuation, and `?` and `!` (`did you read notes.md?`). */
const PATH_TRAILING: ReadonlySet<string> = new Set([...TRAILING_PUNCTUATION, '?', '!']);

/**
 * The token under `offset` in `line`, with the Swift trimming rules applied.
 *
 * `GhosttyApp.swift:267-292` trimmed trailing whitespace (ghostty's URL regex pads a match to
 * end-of-line) and then trailing dots. A token here comes from a plain-text scan rather than a
 * URL regex, so it keeps the prose the regex would have excluded, and more comes off:
 *
 * - a token holding a `scheme://` is that link and nothing else. What comes before the scheme
 *   is dropped (`(https://…`, `[docs](https://…`, `foo:https://…`) and `urlEnd` says where the
 *   link stops, which is the markdown preview's rule too;
 * - any other token is a path, and loses brackets and punctuation from its ends (`pathRange`).
 */
export function tokenAt(line: string, offset: number): string | null {
    const range = tokenRangeAt(line, offset);
    return range === null ? null : line.slice(range.start, range.end);
}

/**
 * Where `tokenAt`'s token sits in `line`: `[start, end)` after the same trimming (#303), so the
 * cells under it can be underlined on hover.
 */
export function tokenRangeAt(line: string, offset: number): { start: number; end: number } | null {
    if (offset < 0 || offset >= line.length) return null;
    if (TOKEN_BREAK.has(line[offset] as string)) return null;
    let start = offset;
    while (start > 0 && !TOKEN_BREAK.has(line[start - 1] as string)) start -= 1;
    let end = offset + 1;
    while (end < line.length && !TOKEN_BREAK.has(line[end] as string)) end += 1;
    return linkRange(line, start, end, offset) ?? pathRange(line, start, end);
}

/**
 * The link in the token `[start, end)` that the cell at `offset` belongs to, or null when the
 * token holds no `scheme://`. A token can hold more than one (`[https://a](https://b)`): the cell
 * picks, and a cell before the first link or after the last answers the nearest one, the way a
 * hover over a trimmed full stop answers the URL before it. A scheme inside a link is part of it
 * (`https://x/?next=https://y`), because each link is read to its end before the next is looked for.
 */
function linkRange(line: string, start: number, end: number, offset: number): { start: number; end: number } | null {
    let from = schemeStart(line, start, end);
    if (from < 0) return null;
    for (;;) {
        const to = urlEnd(line, from, end);
        const next = offset < to ? -1 : schemeStart(line, to, end);
        if (next < 0) return { start: from, end: to };
        from = next;
    }
}

/**
 * Where the first `scheme://` in `line[from, to)` starts (the `SCHEME_ANCHOR` rule: a letter,
 * then letters, digits, `+`, `.` or `-`), or -1. Found from each `://` backwards rather than by
 * an unanchored regex, which retries every start position and is quadratic on a long word.
 */
function schemeStart(line: string, from: number, to: number): number {
    for (let colon = line.indexOf('://', from); colon >= 0 && colon + 3 <= to; colon = line.indexOf('://', colon + 1)) {
        let start = colon;
        while (start > from && SCHEME_CHARACTER.test(line[start - 1] as string)) start -= 1;
        while (start < colon && !ASCII_LETTER.test(line[start] as string)) start += 1;
        if (start < colon) return start;
    }
    return -1;
}
const SCHEME_CHARACTER = /[a-zA-Z0-9+.-]/;
const ASCII_LETTER = /[a-zA-Z]/;

/**
 * A path token `[start, end)` with prose taken off its ends, or null when nothing is left.
 *
 * Brackets are paired once over the whole token, so a bracket comes off only when it has no
 * partner (`see notes.md)`, `(draft.md is ready`) or when its partner is at the other end
 * (`(notes.md)`, `((notes.md)).`). Brackets that belong to the name stay: `a(1).md`, `(a)(b)`.
 * Trailing `PATH_TRAILING` comes off too, in any order with the brackets: `see (notes.md),` and
 * `see notes.md.,` both land on `notes.md`. Every step drops a character, so it is one pass.
 */
function pathRange(line: string, start: number, end: number): { start: number; end: number } | null {
    const base = start;
    const partner = new Int32Array(end - start).fill(-1);
    const open: number[] = [];
    for (let index = start; index < end; index += 1) {
        const char = line[index] as string;
        if (OPENERS.has(char)) {
            open.push(index);
        } else if (CLOSERS.has(char)) {
            const top = open[open.length - 1];
            if (top !== undefined && OPENERS.get(line[top] as string) === char) {
                open.pop();
                partner[top - base] = index;
                partner[index - base] = top;
            }
        }
    }
    const partnerOf = (index: number): number => partner[index - base] as number;
    while (end > start) {
        const first = line[start] as string;
        const last = line[end - 1] as string;
        if (PATH_TRAILING.has(last) || (CLOSERS.has(last) && partnerOf(end - 1) < 0)) {
            end -= 1;
        } else if (OPENERS.has(first) && partnerOf(start) < 0) {
            start += 1;
        } else if (OPENERS.has(first) && partnerOf(start) === end - 1) {
            start += 1;
            end -= 1;
        } else {
            return { start, end };
        }
    }
    return null;
}

/**
 * How many rows above and below the hovered one a probe reads of a soft-wrapped line (#303).
 * 32 each way covers any URL or path a person would hover, at any pane width, and bounds a hover
 * over a minified bundle to a few thousand cells.
 */
export const PROBE_MAX_ROWS = 32;

/**
 * A token's cells as one run per viewport row (#303).
 *
 * `cells` names the cell of every UTF-16 unit of the token (`cellText`'s `cellsOf`), so they are
 * grouped by row and each group becomes the run from its first cell to the end of its last
 * character (a wide last character covers two). Rows above the viewport (a logical line that
 * began in history) are dropped: a client paints only the screen. Undefined without cells.
 */
export function cellRuns(cells: readonly TerminalCellSpan[] | undefined): TerminalCellSpan[] | undefined {
    if (cells === undefined) return undefined;
    const runs: TerminalCellSpan[] = [];
    for (const cell of cells) {
        if (cell.row < 0) continue;
        const last = runs[runs.length - 1];
        const reach = cell.col + cell.width;
        if (last !== undefined && last.row === cell.row) {
            runs[runs.length - 1] = { row: last.row, col: last.col, width: Math.max(last.width, reach - last.col) };
        } else {
            runs.push({ row: cell.row, col: cell.col, width: cell.width });
        }
    }
    return runs;
}

/**
 * Did the token under `offset` run FLUSH into a box border, with no space between (#83)?
 *
 * A TUI that hard-wraps a URL inside a frame leaves the head row looking like
 * `│https://example.com/wrapped/pa│`: the token is a perfectly valid URL and it is the WRONG
 * one, because the rest of the address is on the next row and there is no wrap flag to re-join
 * on. Opening it navigates the user somewhere they did not ask to go, which is the "occasionally
 * it opens a wrong, truncated URL" half of the report.
 *
 * The signal is the absence of a padding cell. A TUI that fits a URL inside a box pads it
 * (`│ https://short.example │`); one that fills the box to the border filled it because the text
 * did not fit, which is the definition of the wrap. So this is an observation, not a guess at
 * where the URL continues: nothing is joined and no address is manufactured. The caller reports
 * it rather than opening, and the client says so.
 *
 * The cost is a box sized exactly to a complete URL, which would be declined with a message
 * instead of opened. That is the deliberate trade: a message the user can act on beats a browser
 * on the wrong page. A hyperlinked URL never reaches here at all: `hyperlinkAt` answers first
 * and answers in full.
 */
export function clippedByBorder(line: string, offset: number): boolean {
    if (offset < 0 || offset >= line.length) return false;
    let end = offset;
    while (end + 1 < line.length && !TOKEN_BREAK.has(line[end + 1] as string)) end += 1;
    const next = line[end + 1];
    return next !== undefined && BOX_DRAWING_BREAK.has(next);
}

/** `~` expansion + resolution against the pane's cwd + `standardizingPath`'s normalisation. */
export function resolveTerminalPath(token: string, cwd: string, home: string): string {
    if (token === '~') return home;
    if (token.startsWith('~/')) return path.normalize(path.join(home, token.slice(2)));
    if (path.isAbsolute(token)) return path.normalize(token);
    return path.normalize(path.resolve(cwd, token));
}

/** `scheme://…`: a thing the user was plainly aiming a link click at, whatever it turns out to be. */
const SCHEME_ANCHOR = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

/**
 * A token or an OSC 8 URI that ADDRESSES something, whether or not we will open it (#83).
 *
 * The difference between this and `urlFromToken` is the difference between a silent no-op and a
 * word to the user: `file:///etc/passwd` and `slack://channel` are refused on purpose, and the
 * client says so rather than eating the click, while a ⌘-click on prose or empty screen stays
 * silent because there was nothing to open in the first place.
 */
export function looksLikeLink(token: string): boolean {
    return SCHEME_ANCHOR.test(token);
}


/**
 * §12: the absolute path a local `file:` URL names (`file:///x`, `file://localhost/x`), decoded,
 * or null for any other URI, a file on another host, or one that does not parse.
 */
export function localFileURLPath(uri: string): string | null {
    if (!/^file:/i.test(uri)) return null;
    try {
        const parsed = new URL(uri);
        if (parsed.hostname !== '' && parsed.hostname !== 'localhost') return null;
        const decoded = decodeURIComponent(parsed.pathname);
        return decoded.startsWith('/') && !decoded.includes('\0') ? decoded : null;
    } catch {
        return null;
    }
}

/** A token that is a real URL rather than a path — the client hands these to the OS opener. */
export function urlFromToken(token: string): string | null {
    if (!SCHEME_ANCHOR.test(token)) return null;
    try {
        const parsed = new URL(token);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
    } catch {
        return null;
    }
}

/**
 * Does a `.md` path exist, for a hover (#303)? Asynchronous, bounded and remembered, because a
 * hover asks it of every path the pointer crosses and a ⌘-click's `statSync` would run it on the
 * daemon's one event loop: a path on a hung network mount (an SMB share after the VPN dropped,
 * a stale NFS export) blocks `stat` for as long as the mount takes to time out, and every pane's
 * output would stop with it.
 *
 * - `stat` runs on libuv's thread pool, so the event loop never waits for it;
 * - an answer later than `timeoutMs` is "no" (no underline, the safe direction), and the click
 *   still asks for itself;
 * - answers are kept `ttlMs`, and a question already being asked is shared, so a hung path
 *   holds at most one pool thread however often it is hovered.
 */
export function createProbeFileExists(
    options: {
        readonly stat?: ((target: string) => Promise<{ isFile(): boolean }>) | undefined;
        readonly timeoutMs?: number | undefined;
        readonly ttlMs?: number | undefined;
        readonly now?: (() => number) | undefined;
    } = {}
): (target: string) => Promise<boolean> {
    const stat = options.stat ?? ((target: string) => fs.promises.stat(target));
    const timeoutMs = options.timeoutMs ?? 250;
    const ttlMs = options.ttlMs ?? 2_000;
    const now = options.now ?? Date.now;
    const known = new Map<string, { readonly exists: boolean; readonly at: number }>();
    const asking = new Map<string, Promise<boolean>>();
    return (target) => {
        const answer = known.get(target);
        if (answer !== undefined && now() - answer.at < ttlMs) return Promise.resolve(answer.exists);
        // One `stat` per path at a time, shared; every caller still gets its own deadline.
        let statted = asking.get(target);
        if (statted === undefined) {
            statted = stat(target).then(
                (info) => info.isFile(),
                () => false
            );
            void statted.then((exists) => {
                known.set(target, { exists, at: now() });
                asking.delete(target);
            });
            asking.set(target, statted);
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), timeoutMs);
            timer.unref?.();
        });
        return Promise.race([statted, late]).finally(() => clearTimeout(timer));
    };
}

// ---------------------------------------------------------------------------
// The channel
// ---------------------------------------------------------------------------

export function createDesktopChannel(options: DesktopChannelOptions): DesktopChannel {
    const { ctx } = options;
    const now = (): number => (ctx.clock ?? Date.now)();
    const mint = (): string => (ctx.mintPaneID ?? newUUID)();
    const exists =
        options.fileExists ??
        ((target: string): boolean => {
            try {
                return fs.statSync(target).isFile();
            } catch {
                return false;
            }
        });
    const fileExists = options.fileExists;
    const probeExists =
        options.probeFileExists ??
        (fileExists !== undefined ? async (target: string) => fileExists(target) : createProbeFileExists());

    /** client → shell. The daemon has no window, so it fans out and whichever shell acts. */
    const shellAction = (payload: Record<string, unknown>): JsonObject => {
        const action = text(payload['action']);
        if (action === undefined || !(SHELL_ACTIONS as readonly string[]).includes(action)) {
            return failure(`shell-action requires action ${SHELL_ACTIONS.join(' | ')}`);
        }
        const windowID = text(payload['window_id']);
        const paneID = text(payload['pane_id']);
        const requestID = text(payload['request_id']);
        const answered = isAnsweredShellAction(action);
        if (answered) {
            // #283 / #288: the actions with an answer. The id is how the answer finds its way back
            // (`ws/sync.ts` remembers which connection asked), and the window is REQUIRED rather
            // than optional: an unaddressed request would reach every attached shell window for
            // one gesture (a panel in each, or every window reading its own page for a stash
            // entry only one of them holds), and only one of them can answer it.
            if (requestID === undefined) {
                return failure(`shell-action ${action} requires request_id`);
            }
            if (requestID.length > MAX_SHELL_ANSWER_REQUEST_ID_LENGTH) {
                return failure(
                    `shell-action ${action} request_id is too long (at most ${String(MAX_SHELL_ANSWER_REQUEST_ID_LENGTH)} characters)`
                );
            }
            if (windowID === undefined) {
                return failure(`shell-action ${action} requires window_id`);
            }
        }
        // #286: a button in the update sheet. The window is required for the reason an answered
        // action's is (only that window's shell runs the flow the page is drawing), and the verb
        // must be one the flow knows: anything else would reach the main process unvalidated.
        // `ws/sync.ts` has already refused a paired device, or a window with no update-capable
        // shell attached, before this runs.
        let updateFields: { updateAction: string; seq?: number } | undefined;
        if (action === UPDATE_ACTION_SHELL_ACTION) {
            if (windowID === undefined) return failure(`shell-action ${action} requires window_id`);
            const verb = payload['update_action'];
            if (!isUpdateUserAction(verb)) {
                return failure(`shell-action ${action} requires update_action ${UPDATE_USER_ACTIONS.join(' | ')}`);
            }
            const seq = updateSeq(payload['seq']);
            if (payload['seq'] !== undefined && seq === undefined) {
                return failure(`shell-action ${action} seq must be a non-negative integer`);
            }
            updateFields = { updateAction: verb, ...(seq === undefined ? {} : { seq }) };
        }
        ctx.broadcast({
            type: SHELL_ACTION_EVENT,
            action,
            ...(windowID === undefined ? {} : { windowID }),
            ...(paneID === undefined ? {} : { paneID }),
            ...(answered && requestID !== undefined ? { requestID } : {}),
            ...(updateFields ?? {})
        });
        return { ok: true, action, ...(answered && requestID !== undefined ? { request_id: requestID } : {}) };
    };

    /**
     * APP-054 / AGNT-006. `AppReducer.swift:2454-2464` stops and starts the socket server and
     * re-adds TCP when configured; the dispatcher is a singleton there and the seam here, so a
     * command that arrives a millisecond after the rebind is handled by the same handlers.
     */
    const restartControlServer = async (): Promise<JsonObject> => {
        const restart = options.restartControl;
        if (restart === undefined) return failure('this daemon has no control server to restart');
        try {
            const result = await restart();
            return {
                ok: true,
                socket_path: result.socketPath,
                ...(result.tcpPort === undefined ? {} : { tcp_port: result.tcpPort })
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            options.onError?.(error instanceof Error ? error : new Error(message), 'restart-control-server');
            return failure(`control server could not be rebound: ${message}`);
        }
    };

    /**
     * CONT-122 / TERM-052: what a ⌘-click on a terminal cell resolves to. With `probe` (#303,
     * `probe-terminal-target`), what it WOULD resolve to, with the cells to underline.
     */
    const openTerminalTarget = async (payload: Record<string, unknown>, probe: boolean): Promise<JsonObject> => {
        const verb = probe ? 'probe-terminal-target' : 'open-terminal-target';
        const paneID = text(payload['pane_id']);
        if (paneID === undefined) return failure(`${verb} requires pane_id`);
        const row = integer(payload['row']);
        const col = integer(payload['col']);
        if (row === undefined || col === undefined) {
            return failure(`${verb} requires numeric row and col`);
        }
        const state = ctx.store.getState();
        const workspace = workspaceContainingVisiblePane(state, paneID);
        if (workspace === null) return failure(`pane not found: ${paneID}`);
        const pane = visiblePane(workspace, paneID);
        if (pane === null || pane.type !== 'shell') {
            return failure(`pane '${paneID}' is not a terminal pane`);
        }

        /*
         * #326 / #303: `probe-terminal-target` asks what a ⌘-click here WOULD do, with no side
         * effects. A plain click asks it to decide whether to offer the "where to open this link"
         * menu, and a hover to decide what to underline, so both offer exactly the links a ⌘-click
         * opens and nothing it refuses. The resolution below is the click's own, line for line;
         * a probe stops short of the side effects (no pane opened, no focus moved) and adds
         * `span`, the cells to underline, to the answers a click acts on: `external`, `markdown`
         * and `csv`. It is its own verb, not a flag, so a daemon older than it refuses it as
         * unknown instead of ignoring a flag and opening a markdown pane.
         */
        const withSpan = (span: readonly TerminalCellSpan[] | undefined): JsonObject =>
            probe && span !== undefined && span.length > 0
                ? { span: span.map((run) => ({ row: run.row, col: run.col, width: run.width })) }
                : {};

        type CellLine = {
            text: string;
            offset: number;
            cellsOf?: (start: number, end: number) => readonly TerminalCellSpan[] | undefined;
        };
        type CellOptions = { readonly maxRows?: number; readonly scrollOffset?: number };
        type ScrollOptions = { readonly scrollOffset?: number };
        type LinkRange = { uri: string; segments: readonly TerminalCellSpan[] };
        const reads = ctx.term as Partial<{
            flush(id: string): Promise<void>;
            locateRow(id: string, r: number, at: { scrollOffset: number; rowText?: readonly (string | null)[] }): number | null;
            cellTextAsync(id: string, r: number, c: number, options?: CellOptions): Promise<CellLine | null>;
            cellText(id: string, r: number, c: number, options?: CellOptions): CellLine | null;
            hyperlinkAtAsync(id: string, r: number, c: number): Promise<string | null>;
            hyperlinkAt(id: string, r: number, c: number, options?: ScrollOptions): string | null;
            hyperlinkRangeAtAsync(id: string, r: number, c: number): Promise<LinkRange | null>;
            hyperlinkRangeAt(id: string, r: number, c: number, options?: ScrollOptions): LinkRange | null;
        }>;

        /*
         * #327: a client scrolled into history says how far (`scroll_offset`) and what the rows
         * around the click read (`row_text`). The daemon's buffer never scrolls, so the row is
         * located first (`locateRow`), and every read below takes the offset that found it. One
         * flush, then the location and every read with no await between them: output that lands
         * in between would move history under the offset just checked. At offset 0 nothing here
         * runs and the reads are the live screen's, flushed each, as they always were.
         */
        const history = historyPosition(payload);
        let scrollOffset: number | undefined;
        if (history !== undefined) {
            await reads.flush?.(paneID);
            const located = reads.locateRow === undefined ? history.scrollOffset : reads.locateRow(paneID, row, history);
            if (located === null) {
                const clicked = history.rowText?.[1] ?? '';
                return rowLooksLinked(clicked) ? { ok: true, opened: 'none', reason: 'history-moved' } : { ok: true, opened: 'none' };
            }
            scrollOffset = located;
        }

        /*
         * OSC 8 BEFORE the text scan (#83), because the escape sequence is the author's own
         * statement of where the click goes and the display text is at best a copy of it.
         *
         * A TUI that hyperlinks its output (Codex does, every URL it prints) defeats the scan
         * three separate ways at once: the visible text is a markdown title with no URL in it,
         * the row is hard-wrapped by the TUI so `cellText` has no wrap flag to re-join on, and
         * the box border is glued to the token. Reading the attribute answers all three, from
         * either row of a wrapped link, with no guessing. The scan stays exactly as it was for
         * everything that is not hyperlinked, which is every shell that ever printed a path.
         */
        let hyperlink: string | null;
        let hyperlinkSpan: readonly TerminalCellSpan[] | undefined;
        if (scrollOffset !== undefined) {
            // Synchronous, straight after the flush and the location above.
            if (reads.hyperlinkRangeAt !== undefined) {
                const range = reads.hyperlinkRangeAt(paneID, row, col, { scrollOffset });
                hyperlink = range?.uri ?? null;
                hyperlinkSpan = range?.segments;
            } else {
                hyperlink = reads.hyperlinkAt?.(paneID, row, col, { scrollOffset }) ?? null;
            }
        } else if (probe && reads.hyperlinkRangeAtAsync !== undefined) {
            const range = await reads.hyperlinkRangeAtAsync(paneID, row, col);
            hyperlink = range?.uri ?? null;
            hyperlinkSpan = range?.segments;
        } else {
            hyperlink =
                reads.hyperlinkAtAsync !== undefined
                    ? await reads.hyperlinkAtAsync(paneID, row, col)
                    : (reads.hyperlinkAt?.(paneID, row, col) ?? null);
        }
        /**
         * The file-pane tail both routes share: a path that names a file Kelpi opens itself.
         * `facts` is what the answer says about where the path came from (the token, or the
         * hyperlink), and `span` is what a probe underlines.
         */
        const openFilePane = async (
            resolved: string,
            kind: 'markdown' | 'csv' | 'image',
            facts: JsonObject,
            span: readonly TerminalCellSpan[] | undefined
        ): Promise<JsonObject> => {
            // Deliberate improvement over the Swift path, which opened a pane for any `.md`-suffixed
            // word: a ⌘-click on prose must not leave a broken preview behind. The client says so.
            // #303: a probe asks without blocking on the filesystem (`createProbeFileExists`).
            const found = probe ? await probeExists(resolved) : exists(resolved);
            if (!found) return { ok: true, opened: 'missing', ...facts, path: resolved };
            // A probe stops before the only branch that changes anything.
            if (probe) {
                return { ok: true, opened: kind, probe: true, path: resolved, ...facts, ...withSpan(span) };
            }

            const newPaneID = mint();
            ctx.store.dispatch({ type: 'focus-pane', workspaceID: workspace.id, paneID });
            ctx.store.dispatch({
                type: 'open-markdown-pane',
                workspaceID: workspace.id,
                paneID: newPaneID,
                filePath: resolved,
                now: now(),
                ...(kind !== 'markdown' ? { paneType: kind } : {})
            });
            refreshSyncGroup(ctx, workspace.id);
            return {
                ok: true,
                opened: kind,
                path: resolved,
                ...facts,
                pane_id: newPaneID,
                workspace_id: workspace.id
            };
        };

        if (hyperlink !== null) {
            const hyperlinkURL = urlFromToken(hyperlink);
            if (hyperlinkURL !== null) {
                return { ok: true, opened: 'external', url: hyperlinkURL, source: 'hyperlink', ...withSpan(hyperlinkSpan) };
            }
            // §12: a `file:` hyperlink to an image (`ls --hyperlink`, a TUI listing what it
            // wrote) opens an image pane, exactly as the bare path would.
            const filePath = localFileURLPath(hyperlink);
            if (filePath !== null && isImagePath(filePath)) {
                return openFilePane(filePath, 'image', { link: hyperlink, source: 'hyperlink' }, hyperlinkSpan);
            }
            // A hyperlink we will not hand to the OS (`file:`, `slack:`, a malformed URI) is
            // still a link the user clicked: say so instead of swallowing it.
            return { ok: true, opened: 'none', reason: 'link-not-http', link: hyperlink, source: 'hyperlink' };
        }

        // A probe reads a bounded window of the line (`PROBE_MAX_ROWS`): a hover runs this on
        // every cell the pointer crosses, and a minified bundle or a source map is one logical
        // line of hundreds of kilobytes. A token that long is never underlined; a click still
        // reads the whole line.
        const cellOptions: CellOptions = {
            ...(probe ? { maxRows: PROBE_MAX_ROWS } : {}),
            ...(scrollOffset !== undefined ? { scrollOffset } : {})
        };
        const cell =
            scrollOffset === undefined && reads.cellTextAsync !== undefined
                ? await reads.cellTextAsync(paneID, row, col, cellOptions)
                : (reads.cellText?.(paneID, row, col, cellOptions) ?? null);
        if (cell === null) return { ok: true, opened: 'none' };

        const range = tokenRangeAt(cell.text, cell.offset);
        if (range === null) return { ok: true, opened: 'none' };
        const token = cell.text.slice(range.start, range.end);
        const tokenSpan = probe ? cellRuns(cell.cellsOf?.(range.start, range.end)) : undefined;

        // A real URL is ghostty's default-opener case: report it and let the client hand it to
        // the OS, which is what returning `false` from the Swift action callback did.
        const url = urlFromToken(token);
        if (url !== null) {
            // #83: a URL cut off by a box border is the WRONG url. Decline it, with a reason,
            // rather than opening a truncated address (see `clippedByBorder`).
            if (clippedByBorder(cell.text, cell.offset)) {
                return { ok: true, opened: 'none', reason: 'link-clipped', token, source: 'token' };
            }
            return { ok: true, opened: 'external', url, token, source: 'token', ...withSpan(tokenSpan) };
        }
        // Aimed at a link, refused: a non-http(s) scheme. Reported, not swallowed (see
        // `looksLikeLink`); the client turns this one into a toast and nothing else into one.
        if (looksLikeLink(token)) {
            return { ok: true, opened: 'none', reason: 'link-not-http', token, source: 'token' };
        }

        const resolved = resolveTerminalPath(token, pane.workingDirectory, state.homeDirectory);
        // #324: `.csv`/`.tsv` (case-insensitive, the same rule as the socket `open`) open a csv
        // pane through the same placement path, and an image file an image pane (§12).
        // Case-sensitive `.md`, matching `path.hasSuffix(".md")` in `GhosttyApp.swift:280`.
        const kind: 'markdown' | 'csv' | 'image' | null = isCsvPath(resolved)
            ? 'csv'
            : isImagePath(resolved)
              ? 'image'
              : resolved.endsWith(TERMINAL_MARKDOWN_SUFFIX)
                ? 'markdown'
                : null;
        if (kind === null) {
            return { ok: true, opened: 'none', token, path: resolved };
        }
        return openFilePane(resolved, kind, { token }, tokenSpan);
    };

    /**
     * #327: an answer to a question asked from history says so (`scroll_offset`, echoed), so a
     * client can tell it from the answer of a daemon older than the fields, which reads its live
     * screen's row instead and would underline, or open, a different line's link.
     */
    const answerTerminalTarget = async (payload: Record<string, unknown>, probe: boolean): Promise<JsonObject> => {
        const reply = await openTerminalTarget(payload, probe);
        const history = historyPosition(payload);
        return history === undefined || reply['ok'] !== true ? reply : { ...reply, scroll_offset: history.scrollOffset };
    };

    /** CONT-081…091. `open` hosts the editor; `close` ends the session and returns to preview. */
    const markdownExternalEditor = async (payload: Record<string, unknown>): Promise<JsonObject> => {
        const paneID = text(payload['pane_id']);
        if (paneID === undefined) return failure('markdown-external-editor requires pane_id');
        const action = text(payload['action']) ?? 'open';
        if (action !== 'open' && action !== 'close') {
            return failure("markdown-external-editor requires action 'open' or 'close'");
        }
        const state = ctx.store.getState();
        const workspace = workspaceContainingVisiblePane(state, paneID);
        if (workspace === null) return failure(`pane not found: ${paneID}`);
        const pane = visiblePane(workspace, paneID);
        if (pane === null || pane.type !== 'markdown') {
            return failure(`pane '${paneID}' is not a markdown pane`);
        }

        if (action === 'close') {
            // CONT-090: the surface dies with the mode, or the editor process and its PTY leak.
            ctx.pty.kill(paneID);
            ctx.term.dispose(paneID);
            ctx.store.dispatch({
                type: 'set-markdown-editing',
                workspaceID: workspace.id,
                paneID,
                editing: false
            });
            refreshSyncGroup(ctx, workspace.id);
            return { ok: true, pane_id: paneID, workspace_id: workspace.id, editing: false };
        }

        const filePath = pane.filePath;
        if (filePath === null || filePath === '') {
            return failure(`pane '${paneID}' has no file to edit`);
        }
        const resolver = options.editor;
        if (resolver === undefined) return failure('external editor support is not available');
        // A user-initiated open may wait for the probe; the cached answer makes this instant
        // after boot's warm-up (CONT-086/087).
        const resolution = await resolver.resolve();
        if (resolution === null) {
            return failure('no $VISUAL or $EDITOR is set - set one in your shell profile');
        }
        const command = formatEditorCommand(resolution.editor, filePath, resolution.path);

        // A clean VT per session: re-entering the editor on the same pane must not replay the
        // last one's screen (and `attach` on a live pane would be a no-op otherwise).
        ctx.pty.kill(paneID);
        ctx.term.dispose(paneID);

        ctx.store.dispatch({
            type: 'set-markdown-editing',
            workspaceID: workspace.id,
            paneID,
            editing: true,
            externalEditorCommand: command
        });

        const after = workspaceByID(ctx.store.getState(), workspace.id);
        /**
         * `$EDITOR` is as unreflowable as a shell prompt — vim paints for the grid it was
         * born into — and a markdown pane has never had a terminal, so the geometry cache has
         * nothing for this pane and `sizeFor` answers with the last size some OTHER pane was
         * rendered at. The gate holds the spawn for the client's own measurement of THIS pane,
         * which arrives as soon as the renderer mounts a surface for the editing pane
         * (`pty/spawn-gate.ts`). It declines when nobody is attached, and this is then the
         * immediate spawn it always was.
         */
        const spawnEditor = (size: { cols: number; rows: number } | null): string | null => {
            const cols = size?.cols ?? ctx.spawn?.sizeFor?.(paneID)?.cols ?? ctx.spawn?.cols ?? 80;
            const rows = size?.rows ?? ctx.spawn?.sizeFor?.(paneID)?.rows ?? ctx.spawn?.rows ?? 24;
            try {
                ctx.pty.spawn({
                    paneID,
                    cwd: pane.workingDirectory,
                    // CONT-089: the editor's PTY gets the workspace profile env every terminal
                    // pane gets, same `mergedEnvVars` call, same `KELPI_PANE_ID`, same overlay.
                    env: (after === null ? [] : spawnEnvVars(ctx, paneID, after)).map(
                        (entry) => [entry.key, entry.value] as const
                    ),
                    cols,
                    rows,
                    command,
                    ...(ctx.spawn?.shell === undefined ? {} : { shell: ctx.spawn.shell })
                });
                ctx.term.attach(paneID, cols, rows);
                return null;
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                options.onError?.(error instanceof Error ? error : new Error(message), 'external-editor spawn');
                ctx.store.dispatch({
                    type: 'set-markdown-editing',
                    workspaceID: workspace.id,
                    paneID,
                    editing: false
                });
                return message;
            }
        };
        if (ctx.spawn?.deferSpawn?.(paneID, (size) => void spawnEditor(size)) !== true) {
            const message = spawnEditor(null);
            if (message !== null) return failure(`could not launch ${resolution.editor}: ${message}`);
        }
        refreshSyncGroup(ctx, workspace.id);
        return {
            ok: true,
            pane_id: paneID,
            workspace_id: workspace.id,
            editing: true,
            editor: resolution.editor,
            command
        };
    };

    /**
     * TERM-043 — a pasted image becomes a temp file, and its path is typed.
     *
     * `ClipboardImageHelper.swift:10-42` wrote `NSTemporaryDirectory()/kelpi-clipboard-images/
     * clipboard-<uuid>.png` and pasted the shell-escaped path; the same choice is made here, for
     * the same reason: the agent reading the file runs on the DAEMON's machine, so the bytes have
     * to land on the daemon's filesystem, not the browser's. That is also why the image travels
     * as base64 over the WS command channel rather than being written client-side.
     *
     * PNG, and (phone Chat, CHAT-VIEW.md §3.5) JPEG. The Swift helper accepted TIFF and
     * re-encoded it through `NSBitmapImageRep`; a browser clipboard hands over PNG already
     * (`image/png` is the only type Chromium exposes for a copied screenshot), and a phone
     * re-encodes a photo to PNG or JPEG before it uploads, so there is nothing to re-encode here.
     * The bytes must BE the type named, by their magic number, so an unknown or mislabelled
     * upload is refused rather than written with a lying extension.
     *
     * `type: false` (the phone composer's attachments, C9): write the file and answer
     * `{ok, pane_id, path, bytes}` without typing anything, so the composer decides when the
     * path goes in. Such a file is named `phone-<uuid>.<ext>`. Either way it lands in the
     * daemon's temp folder beside the desktop's pastes, never in the workspace, so nothing
     * appears in `git status`; the name is minted here, never taken from the request.
     */
    const pasteImage = async (payload: Record<string, unknown>): Promise<JsonObject> => {
        const paneID = text(payload['pane_id']);
        if (paneID === undefined) return failure('paste-image requires pane_id');
        const mime = text(payload['mime']) ?? 'image/png';
        const kind = PASTE_IMAGE_TYPES[mime];
        if (kind === undefined) return failure(`paste-image supports image/png and image/jpeg, not '${mime}'`);
        const typed = payload['type'];
        if (typed !== undefined && typeof typed !== 'boolean') return failure('paste-image: type must be true or false');
        const encoded = text(payload['data']);
        if (encoded === undefined) return failure('paste-image requires base64 data');

        const state = ctx.store.getState();
        const workspace = workspaceContainingVisiblePane(state, paneID);
        const pane = workspace === null ? null : visiblePane(workspace, paneID);
        if (pane === null) return failure(`pane not found: ${paneID}`);
        if (pane.type !== 'shell') return failure(`pane '${paneID}' is not a terminal pane`);

        // Refused on the encoded length first, so an oversized upload is never decoded.
        if (Math.floor((encoded.length * 3) / 4) > MAX_PASTE_IMAGE_BYTES + 2) {
            return failure(`pasted image is over the ${String(MAX_PASTE_IMAGE_BYTES)} byte limit`);
        }
        let bytes: Buffer;
        try {
            bytes = Buffer.from(encoded, 'base64');
        } catch {
            return failure('paste-image data is not valid base64');
        }
        if (bytes.byteLength === 0) return failure('paste-image data is empty');
        if (bytes.byteLength > MAX_PASTE_IMAGE_BYTES) {
            return failure(
                `pasted image is ${String(bytes.byteLength)} bytes, over the ${String(MAX_PASTE_IMAGE_BYTES)} byte limit`
            );
        }
        if (bytes.byteLength < kind.magic.length || kind.magic.some((byte, index) => bytes[index] !== byte)) {
            return failure(`paste-image data is not ${mime === 'image/png' ? 'a PNG' : 'a JPEG'}`);
        }

        const directory = path.join(os.tmpdir(), CLIPBOARD_IMAGE_DIR);
        const prefix = typed === false ? 'phone' : 'clipboard';
        const target = path.join(directory, `${prefix}-${mint().toLowerCase()}.${kind.extension}`);
        try {
            fs.mkdirSync(directory, { recursive: true });
            // `wx`: a minted name that somehow exists is never overwritten.
            fs.writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            options.onError?.(error instanceof Error ? error : new Error(message), 'paste-image');
            return failure(`could not write the pasted image: ${message}`);
        }

        // Bare: the path is typed, not submitted — the user is composing a prompt around it.
        if (typed !== false) ctx.input.sendText(paneID, shellEscapePath(target), { bare: true });
        return { ok: true, pane_id: paneID, path: target, bytes: bytes.byteLength };
    };

    /**
     * TERM-040 (issue #51): paths dropped onto a terminal pane, already shell-escaped and
     * space-joined by the client (`app/open-file.ts` `terminalDropText`).
     *
     * Not `pane-send --bare`, which is what the client used to call: terminal-surface.md §12.4
     * says a drop takes the outside-keystroke text path, and §8.2 item 2 says that path is
     * paste-piped AND mirrored to sync siblings, like a Cmd+V paste (the engine's paste rides
     * the mirrored PTY stream). `pane send` is a programmatic send and is exempt from
     * mirroring by §8.2 / §9, so a drop needs its own verb to reach `sendText` with
     * `mirror: true`. Bare, because the user is composing a command around the path, exactly
     * as the Swift drop did (`SurfaceView.swift:660-701`).
     */
    const dropText = async (payload: Record<string, unknown>): Promise<JsonObject> => {
        const paneID = text(payload['pane_id']);
        if (paneID === undefined) return failure('drop-text requires pane_id');
        const dropped = text(payload['text']);
        if (dropped === undefined || dropped === '') return failure('drop-text requires non-empty text');

        const state = ctx.store.getState();
        const workspace = workspaceContainingVisiblePane(state, paneID);
        const pane = workspace === null ? null : visiblePane(workspace, paneID);
        if (pane === null) return failure(`pane not found: ${paneID}`);
        if (pane.type !== 'shell') return failure(`pane '${paneID}' is not a terminal pane`);

        ctx.input.sendText(paneID, dropped, { bare: true, mirror: true });
        return { ok: true, pane_id: paneID };
    };

    return {
        async run(command, payload) {
            if (command === 'shell-action') return shellAction(payload);
            if (command === 'restart-control-server') return restartControlServer();
            if (command === 'open-terminal-target') return answerTerminalTarget(payload, false);
            if (command === 'probe-terminal-target') return answerTerminalTarget(payload, true);
            if (command === 'paste-image') return pasteImage(payload);
            if (command === 'drop-text') return dropText(payload);
            return markdownExternalEditor(payload);
        }
    };
}
