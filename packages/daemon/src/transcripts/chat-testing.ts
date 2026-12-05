/**
 * Fixtures for the Chat verbs' tests (phone Chat T4): a fake home (`./testing.ts`) with an agent
 * pane bound to a session whose transcript is a SYNTHETIC one from `@kelpi/core/transcript/
 * fixtures`, a real store, a real locator and the transcript service over them. No real
 * transcript is ever read: every record is invented by the builders.
 *
 * Not part of the runtime path (only `*.test.ts` imports it), but a real module so the service,
 * the route and the hub specs build the same thing.
 */

import * as fs from 'node:fs';
import { join } from 'node:path';

import type { JsonObject } from '@kelpi/protocol';

import { createStore, emptyDaemonState, type KelpiStore } from '../store/index.js';
import { createTranscriptLocator, type HookTranscriptOutcome, type TranscriptLocator } from './locator.js';
import { createTranscriptService, type TranscriptFollowSink, type TranscriptService, type TranscriptServiceOptions } from './service.js';
import { fakeHome, type FakeHome } from './testing.js';

export const CHAT_WORKSPACE = 'AAAAAAAA-0000-4000-8000-0000000000C1';
export const CHAT_PANE = 'DDDDDDDD-0000-4000-8000-0000000000C1';
export const CHAT_SESSION = '0b6f2f1e-3c4d-4e5f-8a9b-0c1d2e3f4a5b';
export const CHAT_SESSION_2 = '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d';
export const CHAT_CODEX_THREAD = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

export interface ChatFixture {
    readonly h: FakeHome;
    readonly store: KelpiStore;
    readonly locator: TranscriptLocator;
    readonly service: TranscriptService;
    readonly logs: string[];
    /** The bound session's transcript, as written (the fake home's own spelling). */
    readonly path: string;
    /** Writes `lines` as the whole transcript. */
    write(lines: readonly string[]): void;
    /** Appends whole lines. */
    append(lines: readonly string[]): void;
    /** Binds the pane to `sessionID` (a `session-start`). */
    bind(sessionID: string, agent?: 'claude' | 'codex'): void;
    /** A hook line naming `path` for the bound session. */
    hook(path: string, sessionID?: string, agent?: 'claude' | 'codex'): HookTranscriptOutcome;
    /** A Claude transcript path for another session under the same project folder. */
    claudePath(sessionID: string): string;
    dispose(): void;
}

export interface ChatFixtureOptions {
    readonly agent?: 'claude' | 'codex';
    readonly lines?: readonly string[];
    readonly service?: Partial<TranscriptServiceOptions>;
}

export function chatFixture(options: ChatFixtureOptions = {}): ChatFixture {
    const agent = options.agent ?? 'claude';
    const h = fakeHome('kelpi-chat-');
    const store = createStore(emptyDaemonState(h.home));
    store.dispatch({ type: 'create-workspace', id: CHAT_WORKSPACE, paneID: CHAT_PANE, name: 'w', color: 'blue', now: 1_765_000_000_000 });
    store.dispatch({ type: 'pane-directory-changed', paneID: CHAT_PANE, directory: '/work/app', now: 1_765_000_000_000 });
    const logs: string[] = [];
    const locator = createTranscriptLocator({ home: h.home, env: {}, profiles: () => [], log: (line) => logs.push(line) });
    const unobserve = store.subscribe((events) => locator.observe(store, events));
    const service = createTranscriptService({
        store,
        locator,
        home: h.home,
        env: {},
        profiles: () => [],
        log: (line) => logs.push(line),
        timing: { pollMs: 25, coalesceMs: 5, lingerMs: 80 },
        watch: null,
        ...options.service
    });
    const sessionID = agent === 'claude' ? CHAT_SESSION : CHAT_CODEX_THREAD;
    const path = agent === 'claude' ? h.claude(sessionID) : h.codex(sessionID);
    const write = (lines: readonly string[]): void => {
        fs.writeFileSync(path, lines.length === 0 ? '' : `${lines.join('\n')}\n`);
    };
    if (options.lines !== undefined) write(options.lines);
    const fixture: ChatFixture = {
        h,
        store,
        locator,
        service,
        logs,
        path,
        write,
        append(lines) {
            fs.appendFileSync(path, `${lines.join('\n')}\n`);
        },
        bind(session, kind = agent) {
            store.dispatch({ type: 'pane-agent-event', paneID: CHAT_PANE, event: { type: 'sessionStarted', sessionID: session, agent: kind }, now: 1_765_000_000_000 });
        },
        hook(target, session = sessionID, kind = agent) {
            return locator.fromHook(store, { paneID: CHAT_PANE, agent: kind, sessionID: session, path: target });
        },
        claudePath(session) {
            const target = join(h.home, '.claude', 'projects', '-work-app', `${session}.jsonl`);
            fs.mkdirSync(join(target, '..'), { recursive: true });
            return target;
        },
        dispose() {
            service.dispose();
            unobserve();
            locator.dispose();
            h.cleanup();
        }
    };
    fixture.bind(sessionID);
    const outcome = fixture.hook(path);
    if (outcome !== 'stored') throw new Error(`the fixture's transcript was not stored: ${outcome}`);
    return fixture;
}

/** A follow sink that records what it is told. */
export interface RecordedSink extends TranscriptFollowSink {
    readonly replies: JsonObject[];
    readonly events: JsonObject[];
}

export function recordedSink(): RecordedSink {
    const replies: JsonObject[] = [];
    const events: JsonObject[] = [];
    return {
        replies,
        events,
        reply: (reply) => replies.push(reply),
        event: (message) => events.push(message)
    };
}

/** Polls `predicate` until it holds or `timeoutMs` passes. */
export async function eventually(predicate: () => boolean, timeoutMs = 3000, label = 'condition'): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}
