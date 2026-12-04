import * as fs from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { parseProfiles } from '@kelpi/core/config';

import { createStore, emptyDaemonState, findPaneAnywhere, type KelpiStore } from '../store/index.js';
import { serializePane } from '../ws/serialize.js';
import { createTranscriptLocator, DEFAULT_RETRY_DELAYS_MS, REVIVE_AFTER_MS, type TranscriptLocator, type TranscriptTimers } from './locator.js';
import { fakeHome, uuidV7, type FakeHome } from './testing.js';

const W = 'AAAAAAAA-0000-4000-8000-000000000001';
const P = 'DDDDDDDD-0000-4000-8000-000000000001';
const S1 = '0b6f2f1e-3c4d-4e5f-8a9b-0c1d2e3f4a5b';
const S2 = '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d';
const NOW = 1_765_000_000_000;

const homes: FakeHome[] = [];
const locators: TranscriptLocator[] = [];
afterEach(() => {
    for (const locator of locators.splice(0)) locator.dispose();
    for (const created of homes.splice(0)) created.cleanup();
});

/** Timers the test fires by hand; `due()` fires everything scheduled now and lets the lookups settle. */
function manualTimers(): TranscriptTimers & { readonly delays: number[]; due(locator: TranscriptLocator): Promise<void>; readonly size: number } {
    const tasks = new Map<number, () => void>();
    const delays: number[] = [];
    let next = 1;
    return {
        delays,
        set(callback, ms) {
            const id = next;
            next += 1;
            tasks.set(id, callback);
            delays.push(ms);
            return id;
        },
        clear(handle) {
            tasks.delete(handle as number);
        },
        async due(locator) {
            const now = [...tasks.entries()];
            tasks.clear();
            for (const [, callback] of now) callback();
            await locator.idle();
        },
        get size() {
            return tasks.size;
        }
    };
}

interface Setup {
    readonly h: FakeHome;
    readonly store: KelpiStore;
    readonly locator: TranscriptLocator;
    readonly timers: ReturnType<typeof manualTimers>;
    readonly logs: string[];
    clock: number;
    path(): string | null;
    bind(sessionID: string, agent?: 'claude' | 'codex', profileName?: string): void;
}

function setup(options: { readonly config?: string } = {}): Setup {
    const h = fakeHome();
    homes.push(h);
    const store = createStore(emptyDaemonState(h.home));
    store.dispatch({ type: 'create-workspace', id: W, paneID: P, name: 'w', color: 'blue', now: NOW });
    store.dispatch({ type: 'pane-directory-changed', paneID: P, directory: '/work/app', now: NOW });
    const timers = manualTimers();
    const logs: string[] = [];
    const config = (options.config ?? '').replaceAll('<home>', h.home);
    const state: Setup = {
        h,
        store,
        timers,
        logs,
        clock: NOW,
        locator: undefined as unknown as TranscriptLocator,
        path: () => findPaneAnywhere(store.getState(), P)?.pane.agentTranscriptPath ?? null,
        bind(sessionID, agent = 'claude', profileName) {
            store.dispatch({
                type: 'pane-agent-event',
                paneID: P,
                event: { type: 'sessionStarted', sessionID, agent, ...(profileName !== undefined ? { profileName } : {}) },
                now: NOW
            });
        }
    };
    const locator = createTranscriptLocator({
        home: h.home,
        env: {},
        profiles: () => parseProfiles(config, { expandTilde: true, home: h.home }),
        log: (line) => logs.push(line),
        timers,
        now: () => state.clock
    });
    locators.push(locator);
    (state as { locator: TranscriptLocator }).locator = locator;
    store.subscribe((events) => locator.observe(store, events));
    return state;
}

describe('a hook path', () => {
    it('is stored when it passes, and clients see only which agent', () => {
        const t = setup();
        const path = t.h.claude(S1);
        t.bind(S1);
        expect(t.locator.fromHook(t.store, { paneID: P, agent: 'claude', sessionID: S1, path })).toBe('stored');
        expect(t.path()).toBe(fs.realpathSync(path));
        const pane = findPaneAnywhere(t.store.getState(), P)?.pane;
        const wire = serializePane(pane as NonNullable<typeof pane>);
        expect(wire['transcript']).toBe('claude');
        expect('agentTranscriptPath' in wire).toBe(false);
        expect(JSON.stringify(wire)).not.toContain(S1 + '.jsonl');
        // The same path again costs nothing and changes nothing.
        const before = t.store.getState();
        expect(t.locator.fromHook(t.store, { paneID: P, agent: 'claude', sessionID: S1, path })).toBe('kept');
        expect(t.store.getState()).toBe(before);
    });

    it('is refused and logged once when forged, and a forged line cannot take the stored one away', () => {
        const t = setup();
        const good = t.h.claude(S1);
        t.bind(S1);
        t.locator.fromHook(t.store, { paneID: P, agent: 'claude', sessionID: S1, path: good });
        const forged = join(t.h.outside, `${S1}.jsonl`);
        fs.writeFileSync(forged, `{"type":"mode","sessionId":"${S1}"}\n`);
        expect(t.locator.fromHook(t.store, { paneID: P, agent: 'claude', sessionID: S1, path: forged })).toBe('refused');
        expect(t.locator.fromHook(t.store, { paneID: P, agent: 'claude', sessionID: S1, path: forged })).toBe('refused');
        expect(t.logs.filter((line) => line.includes('outside-root'))).toHaveLength(1);
        expect(t.path()).toBe(fs.realpathSync(good));
    });

    it('is ignored when the line names another session than the pane is bound to', () => {
        const t = setup();
        const path = t.h.claude(S2);
        t.bind(S1);
        expect(t.locator.fromHook(t.store, { paneID: P, agent: 'claude', sessionID: S2, path })).toBe('ignored');
        expect(t.path()).toBeNull();
    });

    it('starts no search for a session id that could never name a file, and logs it escaped', () => {
        const t = setup();
        const odd = 'abc\ninjected line';
        t.bind(odd);
        expect(t.locator.pending).toBe(0);
        const path = join(t.h.home, '.claude', 'projects', '-work-app', 'x.jsonl');
        expect(t.locator.fromHook(t.store, { paneID: P, agent: 'claude', sessionID: odd, path })).toBe('refused');
        expect(t.locator.pending).toBe(0);
        expect(t.logs).toHaveLength(1);
        expect(t.logs[0]).toContain('bad-session-id');
        expect(t.logs[0]).not.toContain('\n');
    });

    it('waits for a file the agent has not written yet, then stores it', async () => {
        const t = setup();
        t.bind(S1);
        const future = join(t.h.home, '.claude', 'projects', '-work-app', `${S1}.jsonl`);
        expect(t.locator.fromHook(t.store, { paneID: P, agent: 'claude', sessionID: S1, path: future })).toBe('waiting');
        await t.timers.due(t.locator);
        expect(t.path()).toBeNull();
        t.h.claude(S1);
        await t.timers.due(t.locator);
        expect(t.path()).toBe(fs.realpathSync(future));
        expect(t.locator.pending).toBe(0);
    });
});

describe('the lookup by session id', () => {
    it('finds the transcript of a pane restored after a restart (the path is never persisted)', async () => {
        const t = setup();
        const path = t.h.claude(S1);
        // What an adopted terminal looks like after the load reset: the session put back, no path.
        t.store.dispatch({
            type: 'pane-agent-state-restored',
            paneID: P,
            agent: { status: 'running', agentSessionID: S1, agentStartedAt: null, backgroundTaskCount: 0 }
        });
        t.store.dispatch({ type: 'pane-agent-event', paneID: P, event: { type: 'agentStarted', agent: 'claude' }, now: NOW });
        t.locator.sweep(t.store);
        await t.timers.due(t.locator);
        expect(t.path()).toBe(fs.realpathSync(path));
    });

    it('looks under the pane profile config dir, not another profile', async () => {
        const t = setup({ config: 'profile = claude2:CLAUDE_CONFIG_DIR=<home>/.claude_2' });
        const own = t.h.claude(S1, { configDir: '.claude_2' });
        t.h.claude(S1); // the same id under the default config dir is not this pane's
        t.bind(S1, 'claude', 'claude2');
        await t.timers.due(t.locator);
        expect(t.path()).toBe(fs.realpathSync(own));
    });

    it('finds a Codex rollout by thread id when the hook sent no path', async () => {
        const t = setup();
        const thread = uuidV7(Date.UTC(2026, 11, 5, 8, 0, 0));
        const path = t.h.codex(thread);
        t.bind(thread, 'codex');
        await t.timers.due(t.locator);
        expect(t.path()).toBe(fs.realpathSync(path));
        const pane = findPaneAnywhere(t.store.getState(), P)?.pane;
        expect(serializePane(pane as NonNullable<typeof pane>)['transcript']).toBe('codex');
    });

    it('backs off after misses, rests, and wakes on a nudge at most once a minute', async () => {
        const t = setup();
        t.bind(S1);
        for (let tries = 0; tries <= DEFAULT_RETRY_DELAYS_MS.length; tries += 1) await t.timers.due(t.locator);
        expect(t.timers.size).toBe(0);
        expect(t.timers.delays.slice(1)).toEqual([...DEFAULT_RETRY_DELAYS_MS]);
        t.locator.nudge(t.store, P);
        expect(t.timers.size).toBe(1);
        await t.timers.due(t.locator);
        // Resting again after a miss would take the whole schedule; a second nudge within the minute
        // does not start a search of its own.
        for (let tries = 0; tries < DEFAULT_RETRY_DELAYS_MS.length; tries += 1) await t.timers.due(t.locator);
        t.locator.nudge(t.store, P);
        expect(t.timers.size).toBe(0);
        t.clock += REVIVE_AFTER_MS;
        t.h.claude(S1);
        t.locator.nudge(t.store, P);
        await t.timers.due(t.locator);
        expect(t.path()).not.toBeNull();
    });
});

describe('a new session', () => {
    it('drops the old path, and an old lookup never answers for the new session', async () => {
        const t = setup();
        const first = t.h.claude(S1);
        t.bind(S1);
        t.locator.fromHook(t.store, { paneID: P, agent: 'claude', sessionID: S1, path: first });
        expect(t.path()).not.toBeNull();
        // `/clear`: a new session, its file not written yet.
        t.bind(S2);
        expect(t.path()).toBeNull();
        await t.timers.due(t.locator);
        expect(t.path()).toBeNull();
        const second = t.h.claude(S2);
        await t.timers.due(t.locator);
        expect(t.path()).toBe(fs.realpathSync(second));
    });

    it('a session-end clears the path with the id', () => {
        const t = setup();
        const path = t.h.claude(S1);
        t.bind(S1);
        t.locator.fromHook(t.store, { paneID: P, agent: 'claude', sessionID: S1, path });
        t.store.dispatch({ type: 'pane-agent-event', paneID: P, event: { type: 'sessionEnded', sessionID: S1 }, now: NOW });
        expect(t.path()).toBeNull();
    });
});

describe('resolve', () => {
    it('checks the stored path again and hands out its identity', () => {
        const t = setup();
        const path = t.h.claude(S1);
        t.bind(S1);
        t.locator.fromHook(t.store, { paneID: P, agent: 'claude', sessionID: S1, path });
        const resolved = t.locator.resolve(t.store, P);
        expect(resolved).toMatchObject({ agent: 'claude', sessionID: S1, path: fs.realpathSync(path), ino: fs.statSync(path).ino });
    });

    it('forgets a path whose file was swapped for a link out of the folder, and looks again', async () => {
        const t = setup();
        const path = t.h.claude(S1);
        t.bind(S1);
        t.locator.fromHook(t.store, { paneID: P, agent: 'claude', sessionID: S1, path });
        fs.rmSync(path);
        const secret = join(t.h.outside, 'secret.jsonl');
        fs.writeFileSync(secret, `{"type":"mode","sessionId":"${S1}"}\n`);
        fs.symlinkSync(secret, path);
        expect(t.locator.resolve(t.store, P)).toBeNull();
        expect(t.path()).toBeNull();
        expect(t.logs.some((line) => line.includes('outside-root'))).toBe(true);
        await t.timers.due(t.locator);
        expect(t.path()).toBeNull();
    });
});
