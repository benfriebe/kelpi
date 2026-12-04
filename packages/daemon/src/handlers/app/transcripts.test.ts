/**
 * Phase 2 Chat, T2: the hook handlers keep a pane's transcript path from fake hooks over fake
 * config dirs (`transcripts/testing.ts`), refuse forged ones, and look it up when no hook said.
 * The hook behaviour the other suites pin (`events.test.ts`) runs with the inert default locator
 * and is unchanged; this suite hands the harness a real one.
 */

import * as fs from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { parseProfiles } from '@kelpi/core/config';

import { findPaneAnywhere } from '../../store/index.js';
import { createTranscriptLocator, type TranscriptLocator, type TranscriptTimers } from '../../transcripts/index.js';
import { fakeHome, uuidV7, type FakeHome } from '../../transcripts/testing.js';
import { serializeState } from '../../ws/serialize.js';
import { harness, id, seeded, type Harness } from './testing.js';

const P1 = id('dddddddd', 1);
const S1 = '0b6f2f1e-3c4d-4e5f-8a9b-0c1d2e3f4a5b';
const S2 = '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d';

const homes: FakeHome[] = [];
const locators: TranscriptLocator[] = [];
afterEach(() => {
    for (const locator of locators.splice(0)) locator.dispose();
    for (const created of homes.splice(0)) created.cleanup();
});

interface Rig {
    readonly h: Harness;
    readonly home: FakeHome;
    readonly locator: TranscriptLocator;
    readonly logs: string[];
    /** Fire every retry scheduled now and let the lookups settle. */
    due(): Promise<void>;
    path(): string | null;
}

function rig(options: { readonly config?: string } = {}): Rig {
    const home = fakeHome();
    homes.push(home);
    const tasks = new Map<number, () => void>();
    let next = 1;
    const timers: TranscriptTimers = {
        set(callback) {
            const handle = next;
            next += 1;
            tasks.set(handle, callback);
            return handle;
        },
        clear(handle) {
            tasks.delete(handle as number);
        }
    };
    const logs: string[] = [];
    const config = (options.config ?? '').replaceAll('<home>', home.home);
    const locator = createTranscriptLocator({
        home: home.home,
        env: {},
        profiles: () => parseProfiles(config, { expandTilde: true, home: home.home }),
        log: (line) => logs.push(line),
        timers
    });
    locators.push(locator);
    const h = harness({ initial: seeded(1, { home: home.home }), transcripts: locator });
    // What boot's store subscription does (`boot/compose.ts`).
    h.store.subscribe((events) => locator.observe(h.store, events));
    return {
        h,
        home,
        locator,
        logs,
        async due() {
            const now = [...tasks.values()];
            tasks.clear();
            for (const callback of now) callback();
            await locator.idle();
        },
        path: () => findPaneAnywhere(h.state(), P1)?.pane.agentTranscriptPath ?? null
    };
}

describe('stored from the hooks', () => {
    it('session-start: its own transcript_path, checked against its session id', () => {
        const r = rig();
        const path = r.home.claude(S1);
        r.h.send({ command: 'session-start', pane_id: P1, session_id: S1, transcript_path: path });
        expect(r.path()).toBe(fs.realpathSync(path));
    });

    it('stop: the path is checked against the session its dual-fire binds (a missed SessionStart heals)', () => {
        const r = rig();
        const path = r.home.claude(S1);
        r.h.send({ command: 'stop', pane_id: P1, session_id: S1, transcript_path: path });
        expect(findPaneAnywhere(r.h.state(), P1)?.pane.agentSessionID).toBe(S1);
        expect(r.path()).toBe(fs.realpathSync(path));
    });

    it('notification from Codex (its PermissionRequest): a rollout named for the thread', () => {
        const r = rig();
        const thread = uuidV7(Date.UTC(2026, 11, 5, 8, 0, 0));
        const path = r.home.codex(thread);
        r.h.send({ command: 'notification', pane_id: P1, agent: 'codex', session_id: thread, tool_name: 'Bash', transcript_path: path });
        expect(r.path()).toBe(fs.realpathSync(path));
    });

    it('a stop with a path but no session id keeps nothing: there is no session to check it against', () => {
        const r = rig();
        const path = r.home.claude(S1);
        r.h.send({ command: 'stop', pane_id: P1, transcript_path: path });
        expect(r.path()).toBeNull();
    });

    it('clients see only which agent; the path is in no snapshot', () => {
        const r = rig();
        const path = r.home.claude(S1);
        r.h.send({ command: 'session-start', pane_id: P1, session_id: S1, transcript_path: path });
        const wire = JSON.stringify(serializeState(r.h.state()));
        expect(wire).toContain('"transcript":"claude"');
        expect(wire).not.toContain('agentTranscriptPath');
        expect(wire).not.toContain(`${S1}.jsonl`);
    });

    it('the plugin agent.event still carries the hook path exactly as sent (#387)', async () => {
        const r = rig();
        const path = r.home.claude(S1);
        r.h.send({ command: 'session-start', pane_id: P1, session_id: S1, transcript_path: path });
        await Promise.resolve();
        expect(r.h.agentEvents.at(-1)).toMatchObject({ type: 'session-start', transcriptPath: path });
    });

    it('session-end clears it with the id; a new session replaces it', () => {
        const r = rig();
        const first = r.home.claude(S1);
        const second = r.home.claude(S2);
        r.h.send({ command: 'session-start', pane_id: P1, session_id: S1, transcript_path: first });
        r.h.send({ command: 'session-start', pane_id: P1, session_id: S2, transcript_path: second });
        expect(r.path()).toBe(fs.realpathSync(second));
        r.h.send({ command: 'session-end', pane_id: P1, session_id: S2 });
        expect(r.path()).toBeNull();
    });
});

describe('a forged path is refused', () => {
    it('traversal', () => {
        const r = rig();
        r.home.claude(S1);
        const projects = join(r.home.home, '.claude', 'projects');
        r.h.send({ command: 'session-start', pane_id: P1, session_id: S1, transcript_path: `${projects}/-work-app/../-work-app/${S1}.jsonl` });
        r.h.send({ command: 'session-start', pane_id: P1, session_id: S1, transcript_path: `${projects}/../../../../etc/${S1}.jsonl` });
        expect(r.path()).toBeNull();
        expect(r.logs.filter((line) => line.includes('malformed'))).toHaveLength(2);
    });

    it('a symlink escaping the projects folder', () => {
        const r = rig();
        const secret = join(r.home.outside, 'notes.jsonl');
        fs.writeFileSync(secret, `{"type":"mode","sessionId":"${S1}"}\n`);
        const folder = join(r.home.home, '.claude', 'projects', '-work-app');
        fs.mkdirSync(folder, { recursive: true });
        fs.symlinkSync(secret, join(folder, `${S1}.jsonl`));
        r.h.send({ command: 'session-start', pane_id: P1, session_id: S1, transcript_path: join(folder, `${S1}.jsonl`) });
        expect(r.path()).toBeNull();
        expect(r.logs.some((line) => line.includes('outside-root'))).toBe(true);
    });

    it('a wrong session id: another session file, named for the line', () => {
        const r = rig();
        const other = r.home.claude(S2);
        r.h.send({ command: 'stop', pane_id: P1, session_id: S1, transcript_path: other });
        expect(r.path()).toBeNull();
        expect(r.logs.some((line) => line.includes('wrong-name'))).toBe(true);
    });

    it('a file outside the roots, logged once however often it is sent', () => {
        const r = rig();
        const elsewhere = join(r.home.outside, `${S1}.jsonl`);
        fs.writeFileSync(elsewhere, `{"type":"mode","sessionId":"${S1}"}\n`);
        for (let line = 0; line < 3; line += 1) {
            r.h.send({ command: 'notification', pane_id: P1, session_id: S1, title: 'Claude Code', body: 'x', transcript_path: elsewhere });
        }
        expect(r.path()).toBeNull();
        expect(r.logs.filter((entry) => entry.includes('outside-root'))).toHaveLength(1);
    });

    it('another profile config dir than the pane profile', () => {
        const r = rig({ config: 'profile = claude2:CLAUDE_CONFIG_DIR=<home>/.claude_2' });
        const other = r.home.claude(S1, { configDir: '.claude_2' });
        // The pane runs under `default`, so `~/.claude_2` is not its folder.
        r.h.send({ command: 'session-start', pane_id: P1, session_id: S1, transcript_path: other });
        expect(r.path()).toBeNull();
        // Under the profile that owns it, it is.
        r.h.send({ command: 'session-start', pane_id: P1, session_id: S1, profile: 'claude2', transcript_path: other });
        expect(r.path()).toBe(fs.realpathSync(other));
    });
});

describe('looked up when the hooks have not said', () => {
    it('after a restart: an adopted terminal session is found by id, per profile', async () => {
        const r = rig({ config: 'profile = claude2:CLAUDE_CONFIG_DIR=<home>/.claude_2' });
        const path = r.home.claude(S1, { configDir: '.claude_2' });
        // An older CLI (no transcript_path) bound the session under the profile before the restart.
        r.h.send({ command: 'session-start', pane_id: P1, session_id: S1, profile: 'claude2' });
        await r.due();
        expect(r.path()).toBe(fs.realpathSync(path));
        // The restart: the path is transient, so the reloaded pane has none; the adopted
        // terminal's session is put back, and the sweep finds the file again.
        r.h.dispatch({ type: 'pane-agent-transcript', paneID: P1, sessionID: S1, agent: 'claude', path: null });
        expect(r.path()).toBeNull();
        r.locator.sweep(r.h.store);
        await r.due();
        expect(r.path()).toBe(fs.realpathSync(path));
    });

    it('Codex by thread id: SessionStart sent no path (its rollout did not exist yet)', async () => {
        const r = rig();
        const thread = uuidV7(Date.UTC(2026, 11, 5, 8, 0, 0));
        r.h.send({ command: 'session-start', pane_id: P1, agent: 'codex', session_id: thread });
        await r.due();
        expect(r.path()).toBeNull();
        const path = r.home.codex(thread);
        // The first prompt (UserPromptSubmit) nudges; the retry finds the rollout.
        r.h.send({ command: 'start', pane_id: P1, agent: 'codex', session_id: thread });
        await r.due();
        expect(r.path()).toBe(fs.realpathSync(path));
        expect(JSON.stringify(serializeState(r.h.state()))).toContain('"transcript":"codex"');
    });
});
