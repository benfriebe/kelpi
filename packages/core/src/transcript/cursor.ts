/**
 * Cursors (CHAT-VIEW.md §2.6): a position in one particular transcript file.
 *
 * Both formats are append-only, so a byte offset stays valid for as long as the file is the
 * same file, which makes it the whole cursor. "The same file" is the identity
 * `<dev>:<inode>:<birth time ms>`: a `/clear`, a resume or an editor's atomic replace makes a
 * new file at the same path, and a different identity, or a size below the offset, means the
 * phone gets a reset rather than a page of somebody else's bytes. Codex's `ordinal` would make
 * a cross-check, but only newer rollouts have it, so it is not part of the cursor.
 *
 * The phone treats the string as opaque; it is readable only so a log line can be.
 */

import type { Cursor } from './types.js';

export interface CursorParts {
    readonly identity: string;
    readonly offset: number;
}

export interface StatIdentity {
    readonly dev: number | bigint;
    readonly ino: number | bigint;
    readonly birthtimeMs: number | bigint;
}

/** A file's identity from its `stat`. */
export function fileIdentity(stat: StatIdentity): string {
    return `${String(stat.dev)}:${String(stat.ino)}:${String(typeof stat.birthtimeMs === 'bigint' ? stat.birthtimeMs : Math.floor(stat.birthtimeMs))}`;
}

export function encodeCursor(identity: string, offset: number): Cursor {
    return `${identity}@${offset}`;
}

const CURSOR = /^(\d+:\d+:\d+)@(\d{1,15})$/;

/** The parts of a cursor, or null for anything this module did not write. */
export function decodeCursor(cursor: Cursor): CursorParts | null {
    const m = CURSOR.exec(cursor);
    if (m === null) return null;
    return { identity: m[1] as string, offset: Number(m[2]) };
}
