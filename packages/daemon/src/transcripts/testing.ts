/**
 * Fixtures for the transcript tests: a fake home in a temp folder with Claude Code config dirs and
 * a Codex home, and synthetic transcripts in the shapes the survey found (CHAT-VIEW.md §1.1). Every
 * record is invented; no real transcript is read or copied.
 *
 * Not part of the runtime path (nothing outside `*.test.ts` imports it), but a real module so the
 * validation, lookup, locator and handler tests build the same fixtures.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';

import { codexDayFolder } from './lookup.js';

export interface FakeHome {
    /** The fake home, as created (on macOS a `/var/...` path whose real form is `/private/var/...`). */
    readonly home: string;
    /** `realpathSync(home)`: what a checked path starts with. */
    readonly real: string;
    /** A folder outside every root, for escapes. */
    readonly outside: string;
    /** `<home>/<configDir>/projects/<folder>/<sessionID>.jsonl`, written; returns the path. */
    claude(sessionID: string, options?: ClaudeTranscriptOptions): string;
    /** `<home>/.codex/sessions/YYYY/MM/DD/rollout-<time>-<threadID>.jsonl`, written; returns the path. */
    codex(threadID: string, options?: CodexRolloutOptions): string;
    cleanup(): void;
}

export interface ClaudeTranscriptOptions {
    /** Default `.claude`. */
    readonly configDir?: string | undefined;
    /** The project folder; default the folder Claude Code would name for `/work/app`. */
    readonly folder?: string | undefined;
    /** The first line, verbatim; default a `mode` record naming the session. */
    readonly firstLine?: string | undefined;
}

export interface CodexRolloutOptions {
    /** Default `.codex`. */
    readonly codexHome?: string | undefined;
    /** Which day folder; default the id's own day when it is a UUIDv7, else 2026-12-05. */
    readonly day?: readonly [string, string, string] | undefined;
    readonly firstLine?: string | undefined;
}

export const CLAUDE_FOLDER = '-work-app';

export function claudeFirstLine(sessionID: string): string {
    return JSON.stringify({ type: 'mode', mode: 'default', sessionId: sessionID });
}

export function codexFirstLine(threadID: string): string {
    return JSON.stringify({
        timestamp: '2026-12-05T08:00:00.000Z',
        type: 'session_meta',
        payload: { id: threadID, session_id: threadID, cwd: '/work/app', cli_version: '0.172.0', base_instructions: 'x'.repeat(20_000) }
    });
}

/** A UUIDv7 whose time field is `millis`, as Codex mints thread ids. */
export function uuidV7(millis: number, tail = '7abc-8def-0123456789ab'): string {
    const hex = millis.toString(16).padStart(12, '0');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${tail}`;
}

export function fakeHome(prefix = 'kelpi-transcripts-'): FakeHome {
    const home = fs.mkdtempSync(join(os.tmpdir(), prefix));
    const outside = fs.mkdtempSync(join(os.tmpdir(), `${prefix}outside-`));
    const write = (path: string, lines: readonly string[]): string => {
        fs.mkdirSync(join(path, '..'), { recursive: true });
        fs.writeFileSync(path, lines.map((line) => `${line}\n`).join(''));
        return path;
    };
    return {
        home,
        real: fs.realpathSync(home),
        outside,
        claude(sessionID, options = {}) {
            const path = join(home, options.configDir ?? '.claude', 'projects', options.folder ?? CLAUDE_FOLDER, `${sessionID}.jsonl`);
            return write(path, [
                options.firstLine ?? claudeFirstLine(sessionID),
                JSON.stringify({ type: 'user', sessionId: sessionID, message: { role: 'user', content: 'Label each paddock' } })
            ]);
        },
        codex(threadID, options = {}) {
            const millis = Number.parseInt(threadID.replace(/-/g, '').slice(0, 12), 16);
            const day = options.day ?? (threadID[14] === '7' ? codexDayFolder(millis) : (['2026', '12', '05'] as const));
            const path = join(home, options.codexHome ?? '.codex', 'sessions', ...day, `rollout-2026-12-05T08-00-00-${threadID}.jsonl`);
            return write(path, [options.firstLine ?? codexFirstLine(threadID), JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } })]);
        },
        cleanup() {
            fs.rmSync(home, { recursive: true, force: true });
            fs.rmSync(outside, { recursive: true, force: true });
        }
    };
}
