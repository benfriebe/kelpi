/**
 * The control secret's file and its comparison (wire-protocol.md §1.3).
 *
 * `<run dir>/control.secret`, 0600 in the 0700 run dir, holding 64 hex characters and a newline.
 * Minted the first time a daemon starts on a run dir and kept from then on: shells outlive their
 * daemon (the terminal host, docs/terminal-host.md §7) and carry the secret in their environment
 * as `KELPI_SOCKET_SECRET`, so a new secret per daemon would strand every surviving pane's `kelpi`
 * and agent hooks. Not protocol-versioned for the same reason `pane-route.port` is not: an update
 * that bumps the protocol still inherits the shells.
 *
 * Why not reuse the run dir's `daemon-v<N>.token`: that file is protocol-versioned (a bump would
 * strand the shells), and it is the owner's bearer token for the HTTP/WS listeners, which may
 * include a tailnet bind. Every pane's environment holds this secret, so it must open the loopback
 * control route and nothing else.
 *
 * Creation is no-clobber: the secret is written to a temporary file and hard-linked into place, so
 * two daemons racing on one run dir agree on whichever link landed first, and a reader never sees
 * a half-written file.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { CONTROL_SECRET_FILE, isControlSecret } from '@kelpi/protocol';

import { RUN_DIR_MODE, RUN_FILE_MODE } from '../lifecycle/rundir.js';

/** `<run dir>/control.secret`. */
export function controlSecretPath(runDir: string): string {
    return path.join(runDir, CONTROL_SECRET_FILE);
}

/** The recorded secret, or undefined when the file is missing, unreadable or malformed. */
export function readControlSecret(runDir: string): string | undefined {
    try {
        const value = fs.readFileSync(controlSecretPath(runDir), 'utf8').trim();
        return isControlSecret(value) ? value : undefined;
    } catch {
        return undefined;
    }
}

export function generateControlSecret(): string {
    return randomBytes(32).toString('hex');
}

/**
 * Read the run dir's secret, or mint and record one. Throws only when the run dir cannot hold the
 * file; the caller then runs on an in-memory secret (panes still get it through their env).
 */
export function ensureControlSecret(runDir: string): string {
    const existing = readControlSecret(runDir);
    if (existing !== undefined) {
        tightenMode(controlSecretPath(runDir));
        return existing;
    }
    fs.mkdirSync(runDir, { recursive: true, mode: RUN_DIR_MODE });
    const target = controlSecretPath(runDir);
    const secret = generateControlSecret();
    const temporary = `${target}.tmp-${String(process.pid)}-${randomBytes(4).toString('hex')}`;
    fs.writeFileSync(temporary, `${secret}\n`, { mode: RUN_FILE_MODE, flag: 'wx' });
    try {
        fs.chmodSync(temporary, RUN_FILE_MODE);
        try {
            fs.linkSync(temporary, target);
            return secret;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
        // Someone else's file is there. A valid one won the race; a malformed one is replaced.
        const winner = readControlSecret(runDir);
        if (winner !== undefined) return winner;
        fs.renameSync(temporary, target);
        return secret;
    } finally {
        fs.rmSync(temporary, { force: true });
    }
}

function tightenMode(file: string): void {
    try {
        if ((fs.statSync(file).mode & 0o077) !== 0) fs.chmodSync(file, RUN_FILE_MODE);
    } catch {
        // Best effort: the 0700 run dir is the real boundary.
    }
}

/**
 * Constant-time comparison. Both sides are hashed first so neither the comparison's timing nor
 * its early exit depends on how long the presented value is.
 */
export function controlSecretMatches(expected: string, presented: unknown): boolean {
    if (typeof presented !== 'string' || expected.length === 0) return false;
    const a = createHash('sha256').update(expected, 'utf8').digest();
    const b = createHash('sha256').update(presented, 'utf8').digest();
    return timingSafeEqual(a, b);
}
