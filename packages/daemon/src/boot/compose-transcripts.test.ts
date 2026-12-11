/**
 * Phase 2 Chat, T2, end to end in a sandbox daemon: hook lines over the pane route (the
 * `tcp:127.0.0.1:<port>` every pane's `KELPI_SOCKET` names) reach the transcript locator boot
 * composed over a fake home, a valid path lands on the pane, a forged one does not, a session the
 * hook gave no path for is looked up by id, and no client snapshot carries a path.
 */

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { controlAuthLine } from '@kelpi/protocol';

import { readControlSecret } from '../control/index.js';
import { findPaneAnywhere } from '../store/index.js';
import { serializeState } from '../ws/serialize.js';
import { createDaemon, type Daemon } from './compose.js';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.();
});

const S1 = '0b6f2f1e-3c4d-4e5f-8a9b-0c1d2e3f4a5b';
const S2 = '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d';

function sandbox(): { readonly root: string; readonly home: string; readonly daemon: Daemon } {
    const root = fs.mkdtempSync(path.join('/tmp', 'kelpid-transcripts-'));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, 'home');
    fs.mkdirSync(home, { recursive: true });
    const daemon = createDaemon({
        env: {},
        home,
        runDir: path.join(root, 'run'),
        controlSocketPath: path.join(root, 'kelpi.sock'),
        dbPath: path.join(root, 'nex.db'),
        configPath: path.join(root, 'config'),
        httpPort: 0,
        settleMs: 0,
        spawn: { cols: 80, rows: 24, shell: '/bin/sh' },
        bootDeferWindowMs: 0
    });
    cleanups.push(() => daemon.stop());
    return { root, home, daemon };
}

function transcript(home: string, sessionID: string): string {
    const file = path.join(home, '.claude', 'projects', '-work-app', `${sessionID}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ type: 'mode', mode: 'default', sessionId: sessionID })}\n`);
    return file;
}

/** One hook line over the pane route, as `kelpi event` sends it; resolves when the daemon hangs up. */
async function hook(daemon: Daemon, line: Record<string, unknown>): Promise<void> {
    const route = daemon.ctx.controlTransport?.().paneRoute ?? '';
    expect(route).toMatch(/^tcp:127\.0\.0\.1:\d+$/);
    const port = Number(route.split(':').pop());
    await new Promise<void>((resolve, reject) => {
        const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
            // The pane route asks for the control secret first (wire-protocol.md §1.3).
            socket.end(`${controlAuthLine(readControlSecret(daemon.paths.dir) ?? '')}${JSON.stringify(line)}\n`);
        });
        socket.on('close', () => resolve());
        socket.on('error', reject);
    });
}

async function eventually<T>(read: () => T, done: (value: T) => boolean, timeoutMs = 5_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    let value = read();
    while (!done(value) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        value = read();
    }
    return value;
}

describe('the transcript locator in a booted daemon', () => {
    it('keeps a hook path that passes, ignores a forged one, looks one up by id, and never sends a path', async () => {
        const { root, home, daemon } = sandbox();
        await daemon.start();
        await daemon.restored;
        const paneID = daemon.store.getState().workspaces[0]?.panes[0]?.id ?? '';
        const stored = (): string | null => findPaneAnywhere(daemon.store.getState(), paneID)?.pane.agentTranscriptPath ?? null;

        // A forged line: a file outside every root, named for the session.
        const forged = path.join(root, `${S1}.jsonl`);
        fs.writeFileSync(forged, `${JSON.stringify({ type: 'mode', sessionId: S1 })}\n`);
        await hook(daemon, { command: 'session-start', pane_id: paneID, session_id: S1, transcript_path: forged });
        await eventually(() => findPaneAnywhere(daemon.store.getState(), paneID)?.pane.agentSessionID, (id) => id === S1);
        expect(stored()).toBeNull();

        // The real one, on the Stop of the same session.
        const real = transcript(home, S1);
        await hook(daemon, { command: 'stop', pane_id: paneID, session_id: S1, transcript_path: real });
        expect(await eventually(stored, (value) => value !== null)).toBe(fs.realpathSync(real));
        const wire = JSON.stringify(serializeState(daemon.store.getState()));
        expect(wire).toContain('"transcript":"claude"');
        expect(wire).not.toContain(`${S1}.jsonl`);

        // A new session whose hook sends no path (an older CLI): found by id under ~/.claude.
        const next = transcript(home, S2);
        await hook(daemon, { command: 'session-start', pane_id: paneID, session_id: S2 });
        expect(await eventually(stored, (value) => value !== null && value.endsWith(`${S2}.jsonl`))).toBe(fs.realpathSync(next));
    }, 20_000);
});
