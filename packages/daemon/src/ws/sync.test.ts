import { isWireCommand, WS_PROTOCOL_VERSION, type WireMessage } from '@kelpi/protocol';
import { enclosingSplitPath, ratioAtPath, type PaneLayout } from '@kelpi/core/layout';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ControlDispatcher, ReplyHandle } from '../seams.js';
import { G1, harness as storeHarness, HOME, NOW, seededState, W1, W2 } from '../store/testing.js';
import {
    BAD_TOKEN_MESSAGE,
    createSyncHub,
    isWsOnlyCommand,
    SIZE_RELEASE_GRACE_MS,
    WS_CLOSE_CODES,
    WS_ONLY_COMMANDS,
    type SyncHub,
    type SyncPaneBridge,
    type SyncSession
} from './sync.js';
import { PANE_A, PANE_B, recordingTransport, type RecordedTransport } from './testing.js';

const DAEMON = { version: '0.1.0', build: '42', pid: 4242 };

interface Recorded {
    readonly message: WireMessage;
    readonly reply: ReplyHandle | null;
}

interface Fixture {
    readonly hub: SyncHub;
    readonly store: ReturnType<typeof storeHarness>;
    readonly calls: Recorded[];
    readonly paneID: string;
    connect(): { session: SyncSession; transport: RecordedTransport };
}

function fixture(answer?: (message: WireMessage, reply: ReplyHandle) => void): Fixture {
    const paneID = PANE_A;
    const store = storeHarness(seededState(W1, paneID));
    const calls: Recorded[] = [];
    const dispatcher: ControlDispatcher = (message, reply) => {
        calls.push({ message, reply });
        if (reply === null) return;
        if (answer !== undefined) {
            answer(message, reply);
            return;
        }
        reply.send({ ok: true, command: message.command });
        reply.close();
    };
    const hub = createSyncHub({ store: store.store, dispatcher, daemon: DAEMON, now: () => 1_700_000_000_000 });
    return {
        hub,
        store,
        calls,
        paneID,
        connect() {
            const transport = recordingTransport();
            const session = hub.createSession(transport);
            return { session, transport };
        }
    };
}

function hello(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
        type: 'hello',
        protocolVersion: WS_PROTOCOL_VERSION,
        token: 'tok',
        client: { kind: 'browser', name: 'kelpi-web' },
        ...overrides
    });
}

describe('handshake', () => {
    it('answers hello with welcome then a snapshot', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello());

        expect(transport.json.map((m) => m['type'])).toEqual(['welcome', 'snapshot']);
        const welcome = transport.json[0] as Record<string, unknown>;
        expect(welcome['protocolVersion']).toBe(WS_PROTOCOL_VERSION);
        expect(welcome['clientID']).toBe(session.clientID);
        // §APP-069: `home` rides the identity so the client can abbreviate the DAEMON's paths
        // to `~`. It is display-only, and deliberately still absent from the mirror below.
        expect(welcome['daemon']).toEqual({ version: '0.1.0', build: '42', pid: 4242, home: HOME });

        const snapshot = transport.json[1] as Record<string, unknown>;
        expect(snapshot['seq']).toBe(0);
        const state = snapshot['state'] as Record<string, unknown>;
        expect(state['homeDirectory']).toBeUndefined();
        expect((state['workspaces'] as unknown[]).length).toBe(1);
        expect(session.ready).toBe(true);
        expect(session.client?.kind).toBe('browser');
    });

    it('rejects a protocol mismatch and closes', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello({ protocolVersion: WS_PROTOCOL_VERSION + 1 }));

        expect(transport.json).toHaveLength(1);
        expect(transport.json[0]).toMatchObject({
            type: 'rejected',
            code: 'protocol-mismatch',
            protocolVersion: WS_PROTOCOL_VERSION
        });
        expect(transport.closes[0]?.code).toBe(WS_CLOSE_CODES.protocolMismatch);
        expect(session.ready).toBe(false);
        expect(f.hub.sessions).toHaveLength(0);
    });

    /** A hub whose token is `good` — the shape the daemon builds when a run-dir token exists. */
    function tokenHub(): SyncHub {
        return createSyncHub({
            store: storeHarness(seededState()).store,
            dispatcher: () => {},
            daemon: DAEMON,
            validateToken: (token) => token === 'good'
        });
    }

    it('rejects a bad token with an actionable reason and a coded close', () => {
        const hub = tokenHub();
        const transport = recordingTransport();
        const session = hub.createSession(transport);
        session.handleMessage(hello({ token: 'bad' }));
        expect(transport.json[0]).toMatchObject({
            type: 'rejected',
            code: 'unauthorized',
            reason: 'bad-token',
            message: BAD_TOKEN_MESSAGE
        });
        // The message has to tell a person what to do, not just what failed.
        expect(BAD_TOKEN_MESSAGE).toContain('kelpid url');
        expect(transport.closes[0]?.code).toBe(WS_CLOSE_CODES.unauthorized);
        expect(session.ready).toBe(false);
    });

    it('rejects a hello with no token at all (the tokenless browser case)', () => {
        const hub = tokenHub();
        const transport = recordingTransport();
        const session = hub.createSession(transport);
        // No `token` key whatsoever — what a client built from a bare origin sends.
        session.handleMessage(JSON.stringify({ type: 'hello', protocolVersion: WS_PROTOCOL_VERSION, client: {} }));
        expect(transport.json[0]).toMatchObject({ type: 'rejected', reason: 'bad-token' });
        expect(session.ready).toBe(false);
    });

    it('exempts an upgrade-authenticated connection that omits the hello token', () => {
        const hub = tokenHub();
        const transport = recordingTransport();
        // The Electron shell's bearer-header path (`shell/src/hello.ts` documents the rule).
        const session = hub.createSession(transport, undefined, { authenticated: true });
        session.handleMessage(JSON.stringify({ type: 'hello', protocolVersion: WS_PROTOCOL_VERSION, client: {} }));
        expect(transport.json.map((m) => m['type'])).toEqual(['welcome', 'snapshot']);
        expect(session.ready).toBe(true);
    });

    it('still checks a hello token that an upgrade-authenticated connection does present', () => {
        const hub = tokenHub();
        const transport = recordingTransport();
        const session = hub.createSession(transport, undefined, { authenticated: true });
        session.handleMessage(hello({ token: 'bad' }));
        expect(transport.json[0]).toMatchObject({ type: 'rejected', reason: 'bad-token' });
        expect(session.ready).toBe(false);
    });

    it('accepts anything when the daemon has no token (allowAnonymous / dev)', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello({ token: '' }));
        expect(transport.json.map((m) => m['type'])).toEqual(['welcome', 'snapshot']);
        expect(session.ready).toBe(true);
    });

    it('refuses anything before the handshake', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(JSON.stringify({ type: 'focus-report', workspaceID: W1, paneID: f.paneID }));
        expect(transport.json[0]).toMatchObject({
            type: 'rejected',
            code: 'server-error',
            reason: 'expected-hello'
        });
        expect(session.ready).toBe(false);
    });

    it('closes a connection that never says hello, and lets one that does live', async () => {
        const store = storeHarness(seededState());
        const hub = createSyncHub({
            store: store.store,
            dispatcher: () => {},
            daemon: DAEMON,
            helloTimeoutMs: 20
        });

        const idle = recordingTransport();
        const idleSession = hub.createSession(idle);
        const helloed = recordingTransport();
        hub.createSession(helloed).handleMessage(hello());

        await new Promise((resolve) => setTimeout(resolve, 60));

        expect(idle.json[0]).toMatchObject({ type: 'rejected', reason: 'hello-timeout' });
        expect(idle.closes[0]?.code).toBe(WS_CLOSE_CODES.serverError);
        expect(idleSession.ready).toBe(false);
        // The deadline is disarmed by a successful handshake, not merely by time passing.
        expect(helloed.ofType('rejected')).toHaveLength(0);
        expect(helloed.closes).toHaveLength(0);
    });

    it('tells a resuming client to resync until instance ids exist', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello({ resumeFromSeq: 7 }));
        expect(transport.json.map((m) => m['type'])).toEqual(['welcome', 'resync-required', 'snapshot']);
        expect(transport.json[1]).toMatchObject({ reason: 'seq-gap' });
    });

    it('ignores malformed frames and unknown message types', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello());
        const before = transport.json.length;
        session.handleMessage('not json');
        session.handleMessage(JSON.stringify({ type: 'from-the-future', payload: 1 }));
        session.handleMessage(JSON.stringify(['array']));
        expect(transport.json).toHaveLength(before);
    });
});

describe('delta stream', () => {
    it('streams store events in order with monotonic seq', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello());

        f.store.dispatch({ type: 'rename-workspace', id: W1, name: 'renamed' });
        f.store.dispatch({ type: 'set-workspace-color', id: W1, color: 'red' });

        const deltas = transport.ofType('delta');
        expect(deltas.map((delta) => delta['seq'])).toEqual([1, 2]);
        const first = deltas[0]?.['events'] as Record<string, unknown>[];
        expect(first[0]?.['kind']).toBe('workspace-upserted');
        expect((first[0]?.['workspace'] as Record<string, unknown>)['name']).toBe('renamed');
        expect(f.hub.seq).toBe(2);
    });

    it('gives a late client a snapshot anchored at the current seq, then the next delta', () => {
        const f = fixture();
        const early = f.connect();
        early.session.handleMessage(hello());
        f.store.dispatch({ type: 'rename-workspace', id: W1, name: 'first' });

        const late = f.connect();
        late.session.handleMessage(hello());
        const snapshot = late.transport.ofType('snapshot')[0] as Record<string, unknown>;
        expect(snapshot['seq']).toBe(1);
        const workspaces = (snapshot['state'] as Record<string, unknown>)['workspaces'] as Record<string, unknown>[];
        expect(workspaces[0]?.['name']).toBe('first');

        f.store.dispatch({ type: 'rename-workspace', id: W1, name: 'second' });
        expect(late.transport.ofType('delta').map((delta) => delta['seq'])).toEqual([2]);
        expect(early.transport.ofType('delta').map((delta) => delta['seq'])).toEqual([1, 2]);
    });

    it('stops sending to a closed session', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello());
        session.close();
        f.store.dispatch({ type: 'rename-workspace', id: W1, name: 'after' });
        expect(transport.ofType('delta')).toHaveLength(0);
        expect(f.hub.sessions).toHaveLength(0);
    });
});

describe('reports', () => {
    it('routes a focus report into the store and tracks the client active workspace', () => {
        const f = fixture();
        const { session } = f.connect();
        session.handleMessage(hello());

        session.handleMessage(JSON.stringify({ type: 'focus-report', workspaceID: W1, paneID: f.paneID }));

        expect(f.store.state().workspaces[0]?.focusedPaneID).toBe(f.paneID);
        expect(f.store.state().lastActiveWorkspaceID).toBe(W1);
        expect(session.activeWorkspaceID).toBe(W1);
        expect(session.focusedPaneID).toBe(f.paneID);
    });

    it('records a replayed focus report without moving anyone (workspace-feature.md §12.6)', () => {
        const f = fixture();
        const { session } = f.connect();
        session.handleMessage(hello());
        // A second tab, on screen: the first tab's pane is in the background now.
        f.store.dispatch({
            type: 'create-tab',
            workspaceID: W1,
            tabID: '0000000F-0000-0000-0000-000000000001',
            create: { type: 'create-pane', workspaceID: W1, paneID: PANE_B, now: NOW }
        });
        const before = f.store.state().workspaces[0];
        expect(before?.activeTabID).toBe('0000000F-0000-0000-0000-000000000001');

        session.handleMessage(JSON.stringify({ type: 'focus-report', workspaceID: W1, paneID: f.paneID, replay: true }));

        expect(f.store.state().workspaces[0]).toBe(before);
        expect(session.focusedPaneID).toBe(f.paneID);
        expect(session.activeWorkspaceID).toBe(W1);

        // The same report live follows the pane into its tab, as a click in the palette does.
        session.handleMessage(JSON.stringify({ type: 'focus-report', workspaceID: W1, paneID: f.paneID }));
        expect(f.store.state().workspaces[0]?.focusedPaneID).toBe(f.paneID);
        expect(f.store.state().workspaces[0]?.activeTabID).toBe(W1);
    });

    it('accepts a null focus report (nothing focused)', () => {
        const f = fixture();
        const { session } = f.connect();
        session.handleMessage(hello());
        session.handleMessage(JSON.stringify({ type: 'focus-report', workspaceID: W1, paneID: f.paneID }));
        session.handleMessage(JSON.stringify({ type: 'focus-report', workspaceID: W1, paneID: null }));
        expect(f.store.state().workspaces[0]?.focusedPaneID).toBeNull();
        expect(session.focusedPaneID).toBeNull();
    });

    it('tracks visibility for the notification suppression rule', () => {
        const f = fixture();
        const { session } = f.connect();
        session.handleMessage(hello());
        expect(f.hub.presence()).toMatchObject({ clients: 1, visibleClients: 0, anyVisible: false });

        session.handleMessage(
            JSON.stringify({
                type: 'visibility-report',
                workspaceID: W1,
                visiblePaneIDs: [f.paneID],
                documentVisible: true
            })
        );

        expect(session.documentVisible).toBe(true);
        expect([...session.visiblePaneIDs]).toEqual([f.paneID]);
        expect(f.hub.presence()).toMatchObject({ visibleClients: 1, anyVisible: true });
    });

    it('lets an unchanged visibility report pull the last-active workspace back (run-B L3)', () => {
        // The audit's "the daemon and the window disagree indefinitely": a `kelpi workspace
        // create` from a terminal moves the daemon's last-active, and the window that is still
        // showing the OLD workspace then clicks its row — an unchanged report for this
        // connection, but the only signal the daemon gets. While `setActiveWorkspace` returned
        // early on its own value being unchanged, that click could never pull the answer back
        // and `kelpi workspace list`'s ACTIVE column stayed wrong for the rest of the session.
        const f = fixture();
        const { session } = f.connect();
        session.handleMessage(hello());
        const report = JSON.stringify({
            type: 'visibility-report',
            workspaceID: W1,
            visiblePaneIDs: [f.paneID],
            documentVisible: true
        });

        session.handleMessage(report);
        expect(f.store.state().lastActiveWorkspaceID).toBe(W1);

        // Something else moves it — this is what a CLI `workspace create` does.
        f.store.dispatch({ type: 'create-workspace', id: W2, paneID: PANE_B, name: 'other', now: NOW });
        expect(f.store.state().lastActiveWorkspaceID).toBe(W2);

        // The same client re-asserts the workspace it never stopped showing.
        session.handleMessage(report);
        expect(f.store.state().lastActiveWorkspaceID).toBe(W1);
    });

    /**
     * §WS-112 — activation opens the group the destination is hidden in, EVERY time.
     *
     * The churn guard ("this workspace is already the last-active, do nothing") used to swallow
     * the whole action, including the expand. A workspace can be the last-active and still be
     * inside a group the user collapsed after arriving: re-activating it (⌘1–9, the palette, a
     * status-popover row) then did nothing at all and the sidebar kept the group shut around the
     * workspace it had just said the user was in.
     */
    it('expands a collapsed parent group even when the workspace is already active', () => {
        const f = fixture();
        const { session } = f.connect();
        session.handleMessage(hello());
        const report = JSON.stringify({ type: 'focus-report', workspaceID: W1, paneID: f.paneID });
        session.handleMessage(report);
        expect(f.store.state().lastActiveWorkspaceID).toBe(W1);

        // The user files the active workspace into a group and collapses it.
        f.store.dispatch(
            { type: 'create-group', id: G1, name: 'Client', now: NOW },
            { type: 'move-workspace-to-group', id: W1, groupID: G1, index: null },
            { type: 'set-group-collapsed', id: G1, collapsed: true }
        );
        expect(f.store.state().groups[0]?.isCollapsed).toBe(true);

        // …and activates it again. Same id as the last-active: the guard must still let the
        // expand through.
        session.handleMessage(report);
        expect(f.store.state().groups[0]?.isCollapsed).toBe(false);
        expect(f.store.state().lastActiveWorkspaceID).toBe(W1);
    });

    it('still says nothing when the re-assert has no work to do', () => {
        // The other half of the guard, unchanged: an idempotent report for a workspace whose
        // group is already open produces no dispatch at all, so a client that reports on every
        // click does not churn the delta stream.
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello());
        const report = JSON.stringify({ type: 'focus-report', workspaceID: W1, paneID: f.paneID });
        session.handleMessage(report);
        const before = transport.ofType('delta').length;
        session.handleMessage(report);
        session.handleMessage(report);
        expect(transport.ofType('delta').length).toBe(before);
    });

    it('answers ping with pong', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello());
        session.handleMessage(JSON.stringify({ type: 'ping', id: 'p1' }));
        expect(transport.ofType('pong')).toEqual([{ type: 'pong', id: 'p1' }]);
    });
});

describe('commands', () => {
    it('dispatches an allowlisted command and returns its reply', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello());
        session.handleMessage(JSON.stringify({ type: 'command', id: 'c1', payload: { command: 'ping' } }));

        expect(f.calls.map((call) => call.message.command)).toEqual(['ping']);
        expect(f.calls[0]?.reply).not.toBeNull();
        expect(transport.ofType('command-reply')).toEqual([
            { type: 'command-reply', id: 'c1', reply: { ok: true, command: 'ping' } }
        ]);
    });

    it('acknowledges fire-and-forget commands so the client RPC settles', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello());
        session.handleMessage(
            JSON.stringify({ type: 'command', id: 'c2', payload: { command: 'stop', pane_id: f.paneID } })
        );

        expect(f.calls.map((call) => call.message.command)).toEqual(['stop']);
        expect(f.calls[0]?.reply).toBeNull();
        expect(transport.ofType('command-reply')).toEqual([{ type: 'command-reply', id: 'c2', reply: { ok: true } }]);
    });

    it('replays the session_id dual-fire without a second reply', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello());
        session.handleMessage(
            JSON.stringify({
                type: 'command',
                id: 'c3',
                payload: { command: 'stop', pane_id: f.paneID, session_id: 'abc' }
            })
        );

        expect(f.calls.map((call) => call.message.command)).toEqual(['stop', 'session-start']);
        expect(f.calls.every((call) => call.reply === null)).toBe(true);
        expect(transport.ofType('command-reply')).toHaveLength(1);
    });

    it('answers a malformed command instead of dropping it', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello());
        session.handleMessage(JSON.stringify({ type: 'command', id: 'c4', payload: { command: 'nonsense' } }));

        expect(f.calls).toHaveLength(0);
        const reply = transport.ofType('command-reply')[0]?.['reply'] as Record<string, unknown>;
        expect(reply['ok']).toBe(false);
        expect(typeof reply['error']).toBe('string');
    });

    it('never leaves a client hanging when a handler answers nothing', () => {
        const f = fixture((_message, reply) => {
            reply.close();
        });
        const { session, transport } = f.connect();
        session.handleMessage(hello());
        session.handleMessage(JSON.stringify({ type: 'command', id: 'c5', payload: { command: 'ping' } }));
        expect(transport.ofType('command-reply')[0]?.['reply']).toMatchObject({ ok: false });
    });

    it('fires reply-handle disconnect callbacks when the connection goes away', () => {
        let disconnected = false;
        const f = fixture((_message, reply) => {
            reply.onDisconnect(() => {
                disconnected = true;
            });
            reply.send({ ok: true });
            // deliberately left open: this is the web-console --follow shape
        });
        const { session } = f.connect();
        session.handleMessage(hello());
        session.handleMessage(JSON.stringify({ type: 'command', id: 'c6', payload: { command: 'ping' } }));
        expect(disconnected).toBe(false);
        session.close();
        expect(disconnected).toBe(true);
    });
});

describe('the session a request came from (wire-protocol.md §6.3 agent-launch routing)', () => {
    const frame = { type: 'agent-launch', workspaceID: W1, paneID: PANE_A, agent: 'claude', outcome: 'launched' };

    it('marks a WS request with the session that sent it', () => {
        const f = fixture();
        const { session } = f.connect();
        session.handleMessage(hello());
        session.handleMessage(
            JSON.stringify({ type: 'command', id: 'c1', payload: { command: 'workspace-create', name: 'x', start_agent: 'claude' } })
        );
        expect(f.calls[0]?.reply?.originClientID).toBe(session.clientID);
    });

    it("marks a plugin view's request with the window session hosting the view", async () => {
        const origins: (string | undefined)[] = [];
        const hub = createSyncHub({
            store: storeHarness(seededState(W1, PANE_A)).store,
            dispatcher: (_message, reply) => {
                origins.push(reply?.originClientID);
                reply?.send({ ok: true });
                reply?.close();
            },
            daemon: DAEMON
        });
        try {
            const window = hub.createSession(recordingTransport());
            window.handleMessage(hello());
            const run = (clientID?: string) =>
                hub.executeCommand(
                    { command: 'workspace-create', start_agent: 'codex' },
                    { daemonID: 'D', ...(clientID !== undefined ? { clientID } : {}) },
                    new AbortController().signal
                );
            await run(window.clientID);
            // No window behind the view: the internal session's own id, which nothing can reach,
            // so the outcome falls back to a broadcast.
            await run();
            expect(origins[0]).toBe(window.clientID);
            expect(origins[1]).not.toBe(window.clientID);
            expect(hub.sendToClient(origins[1] ?? '', frame)).toBe(false);
        } finally {
            hub.close();
        }
    });

    it('sendToClient reaches exactly one ready session, and says false once it cannot', () => {
        const f = fixture();
        const a = f.connect();
        const b = f.connect();
        a.session.handleMessage(hello());
        b.session.handleMessage(hello());
        expect(f.hub.sendToClient(a.session.clientID, frame)).toBe(true);
        expect(a.transport.ofType('agent-launch')).toEqual([frame]);
        expect(b.transport.ofType('agent-launch')).toEqual([]);
        expect(f.hub.sendToClient('no-such-client', frame)).toBe(false);

        // Before its hello, a session takes no frames.
        const c = f.connect();
        expect(f.hub.sendToClient(c.session.clientID, frame)).toBe(false);
        expect(c.transport.ofType('agent-launch')).toEqual([]);

        // Once closed, it is gone.
        a.session.close();
        expect(f.hub.sendToClient(a.session.clientID, frame)).toBe(false);
        expect(a.transport.ofType('agent-launch')).toHaveLength(1);

        f.hub.close();
        expect(f.hub.sendToClient(b.session.clientID, frame)).toBe(false);
    });
});

describe('WS-only commands', () => {
    /** Sends one WS-only command and returns its reply object. */
    function send(f: Fixture, payload: Record<string, unknown>): Record<string, unknown> {
        const { session, transport } = f.connect();
        session.handleMessage(hello());
        session.handleMessage(JSON.stringify({ type: 'command', id: 'ws1', payload }));
        // Never reaches the CLI dispatcher: these verbs are not wire commands.
        expect(f.calls).toHaveLength(0);
        return transport.ofType('command-reply')[0]?.['reply'] as Record<string, unknown>;
    }

    it('zooms the named pane, focusing it first', () => {
        const f = fixture();
        f.store.dispatch({
            type: 'split-pane',
            workspaceID: W1,
            paneID: PANE_B,
            direction: 'horizontal',
            now: 1
        });
        f.store.dispatch({ type: 'focus-pane', workspaceID: W1, paneID: PANE_B });

        const reply = send(f, { command: 'toggle-zoom', pane_id: f.paneID });
        expect(reply).toMatchObject({ ok: true, pane_id: f.paneID, zoomed_pane_id: f.paneID });
        const workspace = f.store.state().workspaces[0];
        expect(workspace?.zoomedPaneID).toBe(f.paneID);
        expect(workspace?.focusedPaneID).toBe(f.paneID);
        expect(workspace?.layout).toEqual({ kind: 'leaf', paneID: f.paneID });
    });

    it('un-zooms on a second toggle and restores the saved layout', () => {
        const f = fixture();
        f.store.dispatch({
            type: 'split-pane',
            workspaceID: W1,
            paneID: PANE_B,
            direction: 'horizontal',
            now: 1
        });
        const before = f.store.state().workspaces[0]?.layout;

        send(f, { command: 'toggle-zoom', pane_id: f.paneID });
        send(f, { command: 'toggle-zoom', pane_id: f.paneID });

        const workspace = f.store.state().workspaces[0];
        expect(workspace?.zoomedPaneID).toBeNull();
        expect(workspace?.layout).toEqual(before);
    });

    it('rejects a zoom for an unknown pane', () => {
        const f = fixture();
        const reply = send(f, { command: 'toggle-zoom', pane_id: 'nope' });
        expect(reply['ok']).toBe(false);
        expect(reply['error']).toContain('nope');
    });

    it('sets and clears a workspace status, the pane pair addressed to a workspace (agent-lifecycle §5.10)', () => {
        const f = fixture();
        const status = (): string | undefined => f.store.state().workspaces[0]?.status;

        expect(send(f, { command: 'set-workspace-status', workspace_id: W1, status: 'waitingForInput' })).toEqual({
            ok: true,
            workspace_id: W1,
            status: 'waitingForInput'
        });
        expect(status()).toBe('waitingForInput');
        expect(send(f, { command: 'clear-workspace-status', workspace_id: W1 })).toEqual({
            ok: true,
            workspace_id: W1,
            status: 'idle'
        });

        // The clear never touches `running`, and answers with what is left.
        send(f, { command: 'set-workspace-status', workspace_id: W1, status: 'running' });
        expect(send(f, { command: 'clear-workspace-status', workspace_id: W1 })).toMatchObject({ status: 'running' });
        expect(status()).toBe('running');
    });

    it('refuses a workspace status with no workspace, an unknown one or a bad status', () => {
        const f = fixture();
        expect(send(f, { command: 'set-workspace-status', status: 'running' })['error']).toContain('requires workspace_id');
        expect(send(f, { command: 'clear-workspace-status', workspace_id: 'ghost' })['error']).toContain('ghost');
        const bad = send(f, { command: 'set-workspace-status', workspace_id: W1, status: 'exploded' });
        expect(bad['ok']).toBe(false);
        expect(bad['error']).toContain("'idle', 'running' or 'waitingForInput'");
        expect(f.store.state().workspaces[0]?.status).toBe('idle');
    });

    it('collapses and expands a group', () => {
        const f = fixture();
        f.store.dispatch({ type: 'create-group', id: G1, name: 'projects', now: 1 });

        expect(send(f, { command: 'set-group-collapsed', group_id: G1, collapsed: true })).toEqual({
            ok: true,
            group_id: G1,
            collapsed: true
        });
        expect(f.store.state().groups[0]?.isCollapsed).toBe(true);

        send(f, { command: 'set-group-collapsed', group_id: G1, collapsed: false });
        expect(f.store.state().groups[0]?.isCollapsed).toBe(false);
    });

    /**
     * §LAY-061 — the divider drag's split-path spelling.
     *
     * The `tiled` tree below is the shape that had no wire spelling at all: the ROOT split's
     * two children are themselves splits, so no pane's `enclosingSplitPath` is `"d"` and
     * `pane-resize` — which addresses a PANE — cannot move that divider.
     */
    describe('set-split-ratio', () => {
        const PANE_C = '22222222-3333-4444-8555-666666666666';
        const PANE_D = '33333333-4444-4555-8666-777777777777';

        function tiled(): Fixture {
            const f = fixture();
            for (const paneID of [PANE_B, PANE_C, PANE_D]) {
                f.store.dispatch({
                    type: 'split-pane',
                    workspaceID: W1,
                    paneID,
                    direction: 'horizontal',
                    now: NOW
                });
            }
            // `tiled` over four panes is split(h, split(v, …), split(v, …)) — root children
            // are both splits, and the action stamps `currentLayoutIndex`.
            f.store.dispatch({ type: 'select-layout', workspaceID: W1, kind: 'tiled' });
            return f;
        }

        const layoutOf = (f: Fixture): PaneLayout =>
            f.store.state().workspaces[0]?.layout ?? { kind: 'empty' };

        it('moves a divider no pane can address, and clears the layout index', () => {
            const f = tiled();
            // The premise: every pane's enclosing split is a CHILD of the root, never the root.
            for (const paneID of [PANE_A, PANE_B, PANE_C, PANE_D]) {
                expect(enclosingSplitPath(layoutOf(f), paneID)?.path).not.toBe('d');
            }
            expect(f.store.state().workspaces[0]?.currentLayoutIndex).not.toBeNull();

            const reply = send(f, {
                command: 'set-split-ratio',
                workspace_id: W1,
                split_path: 'd',
                ratio: 0.7
            });
            expect(reply).toEqual({ ok: true, workspace_id: W1, split_path: 'd', ratio: 0.7 });
            expect(ratioAtPath(layoutOf(f), 'd')).toBeCloseTo(0.7);
            // A manual resize breaks the tracked predefined layout (LAY-048's rule).
            expect(f.store.state().workspaces[0]?.currentLayoutIndex).toBeNull();
        });

        it('reports the STORED ratio, so a drag past the clamp is corrected', () => {
            const f = tiled();
            const reply = send(f, {
                command: 'set-split-ratio',
                workspace_id: W1,
                split_path: 'dR',
                ratio: 0.02
            });
            expect(reply).toMatchObject({ ok: true, ratio: 0.1 });
            expect(ratioAtPath(layoutOf(f), 'dR')).toBeCloseTo(0.1);
        });

        it('refuses a stale path instead of silently no-op’ing', () => {
            const f = tiled();
            const before = layoutOf(f);
            // "dLL" is a LEAF, not a split: in the model that is a no-op, which over a wire
            // would read as success.
            expect(
                send(f, { command: 'set-split-ratio', workspace_id: W1, split_path: 'dLL', ratio: 0.7 })
            ).toEqual({ ok: false, error: "no split at path 'dLL'" });
            expect(layoutOf(f)).toEqual(before);
        });

        /*
         * workspace-feature.md §12.6: the path names a split in the tab the client drew. If
         * another client switched tabs before the drag landed, the same path can name a split
         * in the tab now on screen, and that is not the divider anybody moved.
         */
        it('refuses a drag drawn in a tab that is no longer on screen, rather than move another tab\'s divider', () => {
            const f = tiled();
            const drawnIn = f.store.state().workspaces[0]?.activeTabID as string;
            const other = 'FFFFFFFF-0000-4000-8000-0000000000EE';
            const PANE_E = '44444444-5555-4666-8777-888888888888';
            const PANE_F = '55555555-6666-4777-8888-999999999999';
            f.store.dispatch({
                type: 'create-tab',
                workspaceID: W1,
                tabID: other,
                create: { type: 'create-pane', workspaceID: W1, paneID: PANE_E, now: NOW }
            });
            f.store.dispatch({ type: 'split-pane', workspaceID: W1, paneID: PANE_F, sourcePaneID: PANE_E, direction: 'horizontal', now: NOW });
            // The other tab is on screen now, with a split of its own at the root.
            expect(f.store.state().workspaces[0]?.activeTabID).toBe(other);
            const before = ratioAtPath(layoutOf(f), 'd');
            expect(before).not.toBeNull();

            expect(
                send(f, { command: 'set-split-ratio', workspace_id: W1, tab_id: drawnIn, split_path: 'd', ratio: 0.8 })
            ).toEqual({ ok: false, error: `tab '${drawnIn}' is no longer on screen` });
            expect(ratioAtPath(layoutOf(f), 'd')).toBe(before);

            // Naming the tab on screen moves its divider as before.
            expect(
                send(f, { command: 'set-split-ratio', workspace_id: W1, tab_id: other, split_path: 'd', ratio: 0.8 })
            ).toMatchObject({ ok: true, ratio: 0.8 });
        });

        it('refuses an unknown workspace, a missing path and a non-numeric ratio', () => {
            const f = tiled();
            expect(
                send(f, { command: 'set-split-ratio', workspace_id: 'nope', split_path: 'd', ratio: 0.5 })['ok']
            ).toBe(false);
            expect(send(f, { command: 'set-split-ratio', workspace_id: W1, split_path: 'd' })['ok']).toBe(false);
            expect(
                send(f, { command: 'set-split-ratio', workspace_id: W1, split_path: 'd', ratio: 'wide' })['ok']
            ).toBe(false);
            expect(send(f, { command: 'set-split-ratio', workspace_id: W1, ratio: 0.5 })['ok']).toBe(false);
        });
    });

    it('renames a workspace', () => {
        const f = fixture();
        const reply = send(f, { command: 'rename-workspace', workspace_id: W1, name: '  renamed  ' });
        expect(reply).toEqual({ ok: true, workspace_id: W1, name: 'renamed' });
        expect(f.store.state().workspaces[0]?.name).toBe('renamed');
    });

    it('reports the stored name when a leading emoji was lifted into the icon', () => {
        const f = fixture();
        const reply = send(f, { command: 'rename-workspace', workspace_id: W1, name: '🔥 renamed' });
        expect(reply).toEqual({ ok: true, workspace_id: W1, name: 'renamed' });
        expect(f.store.state().workspaces[0]).toMatchObject({ name: 'renamed', icon: { kind: 'emoji', grapheme: '🔥' } });
    });

    it('keeps the emoji in the name and the icon as it was when the rename says keep_emoji', () => {
        const f = fixture();
        const reply = send(f, { command: 'rename-workspace', workspace_id: W1, name: '🔥 renamed', keep_emoji: true });
        expect(reply).toEqual({ ok: true, workspace_id: W1, name: '🔥 renamed' });
        expect(f.store.state().workspaces[0]).toMatchObject({ name: '🔥 renamed', icon: null });
    });

    it('refuses an empty rename and an unknown workspace', () => {
        const f = fixture();
        expect(send(f, { command: 'rename-workspace', workspace_id: W1, name: '   ' })['ok']).toBe(false);
        expect(send(f, { command: 'rename-workspace', workspace_id: 'nope', name: 'x' })['ok']).toBe(false);
        expect(f.store.state().workspaces[0]?.name).toBe('dev');
    });

    it('keeps its vocabulary out of the CLI wire vocabulary', () => {
        expect([...WS_ONLY_COMMANDS].every((command) => isWsOnlyCommand(command))).toBe(true);
        expect(isWsOnlyCommand('pane-list')).toBe(false);
        for (const command of WS_ONLY_COMMANDS) expect(isWireCommand(command)).toBe(false);
    });

    // ── label presets (M8 Settings ▸ Labels, app-state-core.md §6.4) ─────────────────

    describe('label presets', () => {
        const presets = (f: Fixture): { name: string; color: unknown }[] =>
            f.store.state().labelPresets.map((preset) => ({ name: preset.name, color: preset.color }));

        it('adds a preset with §6.2’s one-string color, defaulting to gray', () => {
            const f = fixture();
            expect(send(f, { command: 'add-label-preset', name: '  ship  ', color: 'blue' })).toMatchObject({
                ok: true,
                name: 'ship'
            });
            send(f, { command: 'add-label-preset', name: 'wip' });
            send(f, { command: 'add-label-preset', name: 'custom', color: '#FF8800' });
            expect(presets(f)).toEqual([
                { name: 'ship', color: { kind: 'named', color: 'blue' } },
                { name: 'wip', color: { kind: 'named', color: 'gray' } },
                { name: 'custom', color: { kind: 'custom', hex: '#ff8800' } }
            ]);
        });

        it('tells the caller about a duplicate instead of no-op’ing silently', () => {
            const f = fixture();
            send(f, { command: 'add-label-preset', name: 'ship' });
            expect(send(f, { command: 'add-label-preset', name: 'ship' })).toEqual({
                ok: false,
                error: "label preset 'ship' already exists"
            });
            expect(send(f, { command: 'add-label-preset', name: '  ' })['ok']).toBe(false);
        });

        it('recolors without touching the name, and renames without touching the color', () => {
            const f = fixture();
            send(f, { command: 'add-label-preset', name: 'ship', color: 'blue' });
            send(f, { command: 'update-label-preset', id: 'ship', color: 'purple' });
            expect(presets(f)).toEqual([{ name: 'ship', color: { kind: 'named', color: 'purple' } }]);
            send(f, { command: 'update-label-preset', id: 'ship', name: 'shipped' });
            expect(presets(f)).toEqual([{ name: 'shipped', color: { kind: 'named', color: 'purple' } }]);
        });

        it('refuses a rename onto another preset, and an unknown id', () => {
            const f = fixture();
            send(f, { command: 'add-label-preset', name: 'ship' });
            send(f, { command: 'add-label-preset', name: 'wip' });
            expect(send(f, { command: 'update-label-preset', id: 'ship', name: 'wip' })['ok']).toBe(false);
            expect(send(f, { command: 'update-label-preset', id: 'nope', color: 'blue' })).toEqual({
                ok: false,
                error: "no label preset matches 'nope'"
            });
            expect(presets(f).map((preset) => preset.name)).toEqual(['ship', 'wip']);
        });

        // §6.4: deleting a preset never touches the workspaces wearing the label.
        it('removes a preset and leaves the workspace’s label string alone', () => {
            const f = fixture();
            f.store.dispatch({ type: 'workspace-labels', id: W1, op: 'set', values: ['ship'] });
            send(f, { command: 'add-label-preset', name: 'ship' });
            expect(send(f, { command: 'remove-label-preset', id: 'ship' })).toMatchObject({ ok: true, id: 'ship' });
            expect(presets(f)).toEqual([]);
            expect(f.store.state().workspaces[0]?.labels).toEqual(['ship']);
            expect(send(f, { command: 'remove-label-preset', id: 'ship' })['ok']).toBe(false);
        });

        // SET-062: the text colour is the other half of §6.2's encoding, with two meanings
        // `color` does not have — absent leaves it alone, `null`/`auto` is the luminance rule.
        it('stores a text colour, and takes null (or "auto") back to the luminance rule', () => {
            const f = fixture();
            send(f, { command: 'add-label-preset', name: 'ship', color: 'blue', text_color: '#ffffff' });
            expect(f.store.state().labelPresets[0]?.textColor).toEqual({ kind: 'custom', hex: '#ffffff' });
            send(f, { command: 'update-label-preset', id: 'ship', text_color: null });
            expect(f.store.state().labelPresets[0]?.textColor).toBeNull();
            send(f, { command: 'update-label-preset', id: 'ship', text_color: '#000000' });
            send(f, { command: 'update-label-preset', id: 'ship', text_color: 'auto' });
            expect(f.store.state().labelPresets[0]?.textColor).toBeNull();
            // Absent = unchanged: a recolor must not silently reset the text colour.
            send(f, { command: 'update-label-preset', id: 'ship', text_color: 'white' });
            send(f, { command: 'update-label-preset', id: 'ship', color: 'purple' });
            expect(f.store.state().labelPresets[0]?.textColor).toEqual({ kind: 'named', color: 'white' });
        });

        // SET-059: "the chosen text colour is only applied when the add actually creates a new
        // preset", so a duplicate name cannot recolour the preset that already holds it.
        it('never lets a duplicate add recolour the existing preset', () => {
            const f = fixture();
            send(f, { command: 'add-label-preset', name: 'ship', color: 'blue', text_color: '#ffffff' });
            expect(send(f, { command: 'add-label-preset', name: 'ship', text_color: '#000000' })['ok']).toBe(
                false
            );
            expect(f.store.state().labelPresets[0]?.textColor).toEqual({ kind: 'custom', hex: '#ffffff' });
        });

        // A rename moves the preset's identity, so the text colour has to follow it.
        it('applies a text colour to the RENAMED preset when both arrive together', () => {
            const f = fixture();
            send(f, { command: 'add-label-preset', name: 'ship', color: 'blue' });
            send(f, { command: 'update-label-preset', id: 'ship', name: 'shipped', text_color: '#ffffff' });
            expect(f.store.state().labelPresets).toEqual([
                {
                    name: 'shipped',
                    color: { kind: 'named', color: 'blue' },
                    textColor: { kind: 'custom', hex: '#ffffff' }
                }
            ]);
        });

        // SET-065's reorder: by NAME plus a target index, so a stale client index cannot
        // scramble the list, and an index off either end clamps rather than failing.
        it('reorders by name and target index, clamping to the list', () => {
            const f = fixture();
            send(f, { command: 'add-label-preset', name: 'a' });
            send(f, { command: 'add-label-preset', name: 'b' });
            send(f, { command: 'add-label-preset', name: 'c' });
            expect(send(f, { command: 'move-label-preset', id: 'c', index: 0 })).toMatchObject({
                ok: true,
                id: 'c',
                index: 0
            });
            expect(presets(f).map((preset) => preset.name)).toEqual(['c', 'a', 'b']);
            send(f, { command: 'move-label-preset', id: 'c', index: 99 });
            expect(presets(f).map((preset) => preset.name)).toEqual(['a', 'b', 'c']);
            expect(send(f, { command: 'move-label-preset', id: 'nope', index: 0 })['ok']).toBe(false);
            expect(send(f, { command: 'move-label-preset', id: 'a' })['ok']).toBe(false);
        });

        it('answers with the post-mutation list so a client can render the reply', () => {
            const f = fixture();
            const reply = send(f, { command: 'add-label-preset', name: 'ship', color: 'blue' });
            expect(reply['label_presets']).toEqual([
                { name: 'ship', color: { kind: 'named', color: 'blue' }, textColor: null }
            ]);
        });
    });
});

describe('broadcast', () => {
    it('fans a notification out to every ready client', () => {
        const f = fixture();
        const a = f.connect();
        const b = f.connect();
        a.session.handleMessage(hello());
        b.session.handleMessage(hello());

        f.hub.broadcast({
            type: 'notification',
            kind: 'agent-waiting',
            paneID: f.paneID,
            workspaceID: W1,
            title: 'dev',
            body: 'Agent is waiting for input',
            dedupeKey: `kelpi-${f.paneID}`
        });

        expect(a.transport.ofType('notification')).toHaveLength(1);
        expect(b.transport.ofType('notification')).toHaveLength(1);
    });

    it('suppresses a pane notification for the client that shows that pane focused', () => {
        const f = fixture();
        const focused = f.connect();
        const other = f.connect();
        focused.session.handleMessage(hello());
        other.session.handleMessage(hello());

        focused.session.handleMessage(JSON.stringify({ type: 'focus-report', workspaceID: W1, paneID: f.paneID }));
        focused.session.handleMessage(
            JSON.stringify({
                type: 'visibility-report',
                workspaceID: W1,
                visiblePaneIDs: [f.paneID],
                documentVisible: true
            })
        );

        expect(f.hub.isPaneAttended(W1, f.paneID)).toBe(true);

        f.hub.broadcast({
            type: 'notification',
            kind: 'agent-waiting',
            paneID: f.paneID,
            workspaceID: W1,
            title: 'dev',
            body: 'Agent is waiting for input',
            dedupeKey: `kelpi-${f.paneID}`
        });

        expect(focused.transport.ofType('notification')).toHaveLength(0);
        expect(other.transport.ofType('notification')).toHaveLength(1);
    });

    describe('window focus (#472)', () => {
        function attending(windowFocused?: boolean | null) {
            const f = fixture();
            const client = f.connect();
            client.session.handleMessage(hello());
            client.session.handleMessage(JSON.stringify({ type: 'focus-report', workspaceID: W1, paneID: f.paneID }));
            client.session.handleMessage(
                JSON.stringify({ type: 'visibility-report', workspaceID: W1, visiblePaneIDs: [f.paneID], documentVisible: true })
            );
            const focus = (focused: unknown): void =>
                client.session.handleMessage(JSON.stringify({ type: 'window-focus-report', windowFocused: focused }));
            if (windowFocused !== undefined) focus(windowFocused);
            return { f, client, focus };
        }

        it('keeps the old rule for a client that never reports it (an older client, a phone)', () => {
            const { f, client } = attending();
            expect(client.session.windowFocused).toBeNull();
            expect(f.hub.isPaneAttended(W1, f.paneID)).toBe(true);
        });

        it('attends while the window has focus', () => {
            const { f, client } = attending(true);
            expect(client.session.windowFocused).toBe(true);
            expect(f.hub.isPaneAttended(W1, f.paneID)).toBe(true);
        });

        it('does not attend a visible window the user switched away from, and lets its banner through', () => {
            const { f, client } = attending(false);
            expect(f.hub.isPaneAttended(W1, f.paneID)).toBe(false);
            // Visibility is untouched: presence (the bounce rule's input) still counts it.
            expect(f.hub.presence().anyVisible).toBe(true);
            f.hub.broadcast({
                type: 'notification',
                kind: 'agent-waiting',
                paneID: f.paneID,
                workspaceID: W1,
                title: 'dev',
                body: 'Agent is waiting for input',
                dedupeKey: `kelpi-${f.paneID}`
            });
            expect(client.transport.ofType('notification')).toHaveLength(1);
        });

        it('follows each report; null or a non-boolean takes it back to unknown', () => {
            const { f, focus, client } = attending(false);
            focus(true);
            expect(f.hub.isPaneAttended(W1, f.paneID)).toBe(true);
            focus(false);
            expect(f.hub.isPaneAttended(W1, f.paneID)).toBe(false);
            focus(null);
            expect(client.session.windowFocused).toBeNull();
            expect(f.hub.isPaneAttended(W1, f.paneID)).toBe(true);
            focus(false);
            focus('no');
            expect(client.session.windowFocused).toBeNull();
        });

        it('leaves a collapsed parent group collapsed across a blur and a focus', () => {
            // A visibility report re-asserts the active workspace, which opens a collapsed parent
            // (§WS-112). Window focus must not: it rides its own message for exactly this reason.
            const { f, focus, client } = attending();
            f.store.dispatch(
                { type: 'create-group', id: G1, name: 'Client', now: NOW },
                { type: 'move-workspace-to-group', id: W1, groupID: G1, index: null },
                { type: 'set-group-collapsed', id: G1, collapsed: true }
            );
            const deltas = client.transport.ofType('delta').length;
            focus(false);
            focus(true);
            focus(false);
            expect(f.store.state().groups[0]?.isCollapsed).toBe(true);
            expect(client.transport.ofType('delta').length).toBe(deltas);
        });
    });

    it('hands a muted workspace\'s notification and attention request to plugins only', () => {
        const observed: Record<string, unknown>[] = [];
        const hub = createSyncHub({
            store: storeHarness(seededState(W1, PANE_A)).store,
            dispatcher: () => {},
            daemon: DAEMON,
            plugins: { run() {}, observe: (event) => observed.push(event) }
        });
        try {
            const transport = recordingTransport();
            hub.createSession(transport).handleMessage(hello());
            const notification = {
                type: 'notification',
                kind: 'agent-waiting',
                paneID: PANE_A,
                workspaceID: W1,
                title: 'dev',
                body: 'Agent is waiting for input',
                dedupeKey: `kelpi-${PANE_A}`
            };

            hub.broadcast({ ...notification, muted: true });
            hub.broadcast({ type: 'attention-request', paneID: PANE_A, workspaceID: W1, muted: true });
            expect(observed.map((event) => [event['type'], event['muted']])).toEqual([
                ['notification', true],
                ['attention-request', true]
            ]);
            expect(transport.ofType('notification')).toHaveLength(0);
            expect(transport.ofType('attention-request')).toHaveLength(0);

            hub.broadcast(notification);
            hub.broadcast({ type: 'attention-request', paneID: PANE_A, workspaceID: W1 });
            expect(observed).toHaveLength(4);
            expect(transport.ofType('notification')).toHaveLength(1);
            expect(transport.ofType('attention-request')).toHaveLength(1);
        } finally {
            hub.close();
        }
    });

    it('drops only notification and attention-request for muted, never another broadcast', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello());
        f.hub.broadcast({ type: 'pane-exit', paneID: f.paneID, exitCode: 0, muted: true });
        expect(transport.ofType('pane-exit')).toEqual([expect.objectContaining({ muted: true })]);
    });

    it('does not suppress non-notification events', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello());
        session.handleMessage(JSON.stringify({ type: 'focus-report', workspaceID: W1, paneID: f.paneID }));
        session.handleMessage(
            JSON.stringify({
                type: 'visibility-report',
                workspaceID: W1,
                visiblePaneIDs: [f.paneID],
                documentVisible: true
            })
        );
        f.hub.broadcast({ type: 'pane-exit', paneID: f.paneID, exitCode: 0 });
        expect(transport.ofType('pane-exit')).toHaveLength(1);
    });

    it('says nobody is attended when no client is connected (headless notifies)', () => {
        const f = fixture();
        expect(f.hub.isPaneAttended(W1, f.paneID)).toBe(false);
        expect(f.hub.presence().anyVisible).toBe(false);
    });

    it('closes every session on hub close', () => {
        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello());
        f.hub.close();
        expect(transport.closes.at(-1)?.code).toBe(1001);
        expect(f.hub.sessions).toHaveLength(0);
    });
});

/**
 * §SET-200 / §SET-201: the global-hotkey registration outcome, relayed.
 *
 * The daemon registers nothing and has no opinion about accelerators — the Electron shell owns
 * `globalShortcut`. What it owns is being the only thing every window shares, so it relays the
 * shell's report and REMEMBERS the last one: a claimed hotkey is a standing condition, and a
 * Settings window opened an hour later still has to be able to explain the dead chord.
 */
describe('running-services replay', () => {
    it('sends the last scan right after the snapshot, and nothing without a monitor', () => {
        const store = storeHarness(seededState(W1, PANE_A));
        const running = { type: 'running-services' as const, services: [], scannedAt: '2026-11-15T03:00:00.000Z', warnings: [] };
        const hub = createSyncHub({ store: store.store, dispatcher: () => {}, daemon: DAEMON, runningServices: () => running });
        const transport = recordingTransport();
        hub.createSession(transport).handleMessage(hello());
        const types = transport.json.map((m) => m['type']);
        expect(types.slice(0, 2)).toEqual(['welcome', 'snapshot']);
        expect(transport.ofType('running-services')).toEqual([running]);

        const plain = fixture();
        const { session, transport: bare } = plain.connect();
        session.handleMessage(hello());
        expect(bare.ofType('running-services')).toEqual([]);
    });
});

describe('hotkey-status relay', () => {
    const report = (overrides: Record<string, unknown> = {}): string =>
        JSON.stringify({
            type: 'hotkey-status',
            accelerator: null,
            configString: 'ctrl+alt+n',
            ok: false,
            error: 'This shortcut is already claimed by another app.',
            source: 'launch',
            ...overrides
        });

    it('fans a shell report out to every attached client', () => {
        const f = fixture();
        const shell = f.connect();
        const window = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        window.session.handleMessage(hello());

        shell.session.handleMessage(report());
        const relayed = window.transport.ofType('hotkey-status')[0] as Record<string, unknown>;
        expect(relayed).toEqual({
            type: 'hotkey-status',
            accelerator: null,
            configString: 'ctrl+alt+n',
            ok: false,
            error: 'This shortcut is already claimed by another app.',
            source: 'launch'
        });
    });

    it('replays the last report to a client that attaches afterwards', () => {
        const f = fixture();
        const shell = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        shell.session.handleMessage(report());

        const late = f.connect();
        late.session.handleMessage(hello());
        expect(late.transport.ofType('hotkey-status')).toHaveLength(1);
        // …and after the handshake, not before it: a client must have its snapshot first.
        expect(late.transport.json.map((m) => m['type'])).toEqual([
            'welcome',
            'snapshot',
            'hotkey-status'
        ]);
    });

    it('replaces the remembered report, so a success clears a standing failure', () => {
        const f = fixture();
        const shell = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        shell.session.handleMessage(report());
        shell.session.handleMessage(
            report({ ok: true, error: null, accelerator: 'Control+Alt+N', source: 'settings' })
        );

        const late = f.connect();
        late.session.handleMessage(hello());
        const replayed = late.transport.ofType('hotkey-status')[0] as Record<string, unknown>;
        expect(replayed['ok']).toBe(true);
        expect(replayed['error']).toBeNull();
    });

    it('drops a malformed report rather than remembering it', () => {
        const f = fixture();
        const shell = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        // No `ok` field: nothing can be concluded, and a stored bad frame would be re-sent to
        // every future client.
        shell.session.handleMessage(JSON.stringify({ type: 'hotkey-status', error: 'nope' }));

        const late = f.connect();
        late.session.handleMessage(hello());
        expect(late.transport.ofType('hotkey-status')).toHaveLength(0);
    });

    it('normalizes an unknown source rather than passing it through', () => {
        const f = fixture();
        const shell = f.connect();
        const window = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        window.session.handleMessage(hello());
        shell.session.handleMessage(report({ source: 'whatever' }));
        expect(
            (window.transport.ofType('hotkey-status')[0] as Record<string, unknown>)['source']
        ).toBe('settings');
    });
});

/**
 * §AGNT-056: `shell-activation`, relayed.
 *
 * The Swift reads `NSApplication.didBecomeActiveNotification` in the same process as the pane
 * grid; here the grid is in the renderer and activation is known only to the shell, so the fact
 * travels the one channel both share. The daemon's job is fan-out and nothing else — and,
 * unlike the hotkey outcome, it must NOT remember: a replayed "window W is inactive" would
 * suspend a fresh client's dwell timers on a premise about a window that may not exist any more.
 */
describe('shell-activation relay', () => {
    it('fans a shell report out to every attached client, windowID intact', () => {
        const f = fixture();
        const shell = f.connect();
        const window = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        window.session.handleMessage(hello());

        shell.session.handleMessage(JSON.stringify({ type: 'shell-activation', active: false, windowID: 'WIN-1' }));
        expect(window.transport.ofType('shell-activation')[0]).toEqual({
            type: 'shell-activation',
            active: false,
            windowID: 'WIN-1'
        });

        shell.session.handleMessage(JSON.stringify({ type: 'shell-activation', active: true, windowID: 'WIN-1' }));
        expect(window.transport.ofType('shell-activation')[1]).toEqual({
            type: 'shell-activation',
            active: true,
            windowID: 'WIN-1'
        });
    });

    it('relays an unscoped report without inventing a window id', () => {
        const f = fixture();
        const shell = f.connect();
        const window = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        window.session.handleMessage(hello());

        shell.session.handleMessage(JSON.stringify({ type: 'shell-activation', active: true }));
        expect(window.transport.ofType('shell-activation')[0]).toEqual({ type: 'shell-activation', active: true });
    });

    it('never replays activation to a client that attaches afterwards', () => {
        const f = fixture();
        const shell = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        shell.session.handleMessage(JSON.stringify({ type: 'shell-activation', active: false, windowID: 'WIN-1' }));

        const late = f.connect();
        late.session.handleMessage(hello());
        expect(late.transport.ofType('shell-activation')).toHaveLength(0);
    });

    it('drops a report with no boolean `active` rather than guessing one', () => {
        const f = fixture();
        const shell = f.connect();
        const window = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        window.session.handleMessage(hello());

        shell.session.handleMessage(JSON.stringify({ type: 'shell-activation', windowID: 'WIN-1' }));
        shell.session.handleMessage(JSON.stringify({ type: 'shell-activation', active: 'yes' }));
        expect(window.transport.ofType('shell-activation')).toHaveLength(0);
    });
});

/**
 * §WS-151: `workspace-selection`, relayed — `shell-activation` with the arrow reversed.
 *
 * The shipped app's File ▸ "Deselect All Workspaces" is `.disabled(selectedWorkspaceIDs.isEmpty)`,
 * one reducer read away from the menu that shows it. Here the menu is in the main process and
 * the selection is the sidebar's client-local state, so the count travels the one channel both
 * share. The daemon's job is fan-out and nothing else, and — like activation, unlike the hotkey
 * outcome — it must NOT remember: a replayed "3 selected" would un-grey the row for a window
 * whose page has since reloaded with nothing selected.
 */
/**
 * The root arrangement's `window-chrome` report: the page's toolbar is hidden, so the shell that
 * owns the window hides the traffic lights that would otherwise sit over the first pane's header.
 * Relayed exactly as `workspace-selection` is, and for the same reason never remembered: the
 * shell shows the buttons again when its page navigates, so a replay could only ever be stale.
 */
describe('window-chrome relay', () => {
    it('fans a report out to every attached party, windowID intact, and replays nothing', () => {
        const f = fixture();
        const shell = f.connect();
        const window = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        window.session.handleMessage(hello());

        window.session.handleMessage(JSON.stringify({ type: 'window-chrome', titleBarHidden: true, windowID: 'WIN-1' }));
        window.session.handleMessage(JSON.stringify({ type: 'window-chrome', titleBarHidden: false }));
        expect(shell.transport.ofType('window-chrome')).toEqual([
            { type: 'window-chrome', titleBarHidden: true, windowID: 'WIN-1' },
            { type: 'window-chrome', titleBarHidden: false }
        ]);

        const late = f.connect();
        late.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        expect(late.transport.ofType('window-chrome')).toHaveLength(0);
    });

    it('drops a report whose flag is not a boolean', () => {
        const f = fixture();
        const shell = f.connect();
        const window = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        window.session.handleMessage(hello());

        window.session.handleMessage(JSON.stringify({ type: 'window-chrome', windowID: 'WIN-1' }));
        window.session.handleMessage(JSON.stringify({ type: 'window-chrome', titleBarHidden: 'true' }));
        window.session.handleMessage(JSON.stringify({ type: 'window-chrome', titleBarHidden: 1 }));
        // A window scope that is there but unusable is not "every shell".
        window.session.handleMessage(JSON.stringify({ type: 'window-chrome', titleBarHidden: true, windowID: 7 }));
        window.session.handleMessage(JSON.stringify({ type: 'window-chrome', titleBarHidden: true, windowID: '' }));
        expect(shell.transport.ofType('window-chrome')).toHaveLength(0);
    });
});

/** The window's `window-tabs` report: how many tabs it draws, for its shell's menu and web relay. */
describe('window-tabs relay', () => {
    it('fans a report out to every attached party, windowID intact, and replays nothing', () => {
        const f = fixture();
        const shell = f.connect();
        const window = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        window.session.handleMessage(hello());

        window.session.handleMessage(JSON.stringify({ type: 'window-tabs', tabs: 3, windowID: 'WIN-1' }));
        window.session.handleMessage(JSON.stringify({ type: 'window-tabs', tabs: 0 }));
        expect(shell.transport.ofType('window-tabs')).toEqual([
            { type: 'window-tabs', tabs: 3, windowID: 'WIN-1' },
            { type: 'window-tabs', tabs: 0 }
        ]);

        const late = f.connect();
        late.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        expect(late.transport.ofType('window-tabs')).toHaveLength(0);
    });

    it('drops a report whose count is not a whole number, or whose window id is unusable', () => {
        const f = fixture();
        const shell = f.connect();
        const window = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        window.session.handleMessage(hello());

        for (const tabs of [-1, 1.5, '2', null]) {
            window.session.handleMessage(JSON.stringify({ type: 'window-tabs', tabs }));
        }
        window.session.handleMessage(JSON.stringify({ type: 'window-tabs', tabs: 2, windowID: '' }));
        expect(shell.transport.ofType('window-tabs')).toHaveLength(0);
    });
});

describe('workspace-selection relay', () => {
    it('fans a client report out to every attached party, windowID intact', () => {
        const f = fixture();
        const shell = f.connect();
        const window = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        window.session.handleMessage(hello());

        window.session.handleMessage(
            JSON.stringify({ type: 'workspace-selection', selected: 3, windowID: 'WIN-1' })
        );
        expect(shell.transport.ofType('workspace-selection')[0]).toEqual({
            type: 'workspace-selection',
            selected: 3,
            windowID: 'WIN-1'
        });

        window.session.handleMessage(
            JSON.stringify({ type: 'workspace-selection', selected: 0, windowID: 'WIN-1' })
        );
        expect(shell.transport.ofType('workspace-selection')[1]).toEqual({
            type: 'workspace-selection',
            selected: 0,
            windowID: 'WIN-1'
        });
    });

    it('relays an unscoped report without inventing a window id', () => {
        const f = fixture();
        const shell = f.connect();
        const window = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        window.session.handleMessage(hello());

        window.session.handleMessage(JSON.stringify({ type: 'workspace-selection', selected: 1 }));
        expect(shell.transport.ofType('workspace-selection')[0]).toEqual({
            type: 'workspace-selection',
            selected: 1
        });
    });

    it('never replays a selection to a party that attaches afterwards', () => {
        const f = fixture();
        const window = f.connect();
        window.session.handleMessage(hello());
        window.session.handleMessage(
            JSON.stringify({ type: 'workspace-selection', selected: 2, windowID: 'WIN-1' })
        );

        const late = f.connect();
        late.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        expect(late.transport.ofType('workspace-selection')).toHaveLength(0);
    });

    it('drops an unusable count rather than guessing one', () => {
        const f = fixture();
        const shell = f.connect();
        const window = f.connect();
        shell.session.handleMessage(hello({ client: { kind: 'electron', name: 'kelpi-shell' } }));
        window.session.handleMessage(hello());

        window.session.handleMessage(JSON.stringify({ type: 'workspace-selection', windowID: 'WIN-1' }));
        window.session.handleMessage(JSON.stringify({ type: 'workspace-selection', selected: '2' }));
        window.session.handleMessage(JSON.stringify({ type: 'workspace-selection', selected: -1 }));
        expect(shell.transport.ofType('workspace-selection')).toHaveLength(0);
    });
});

/**
 * §WS-156 / §APP-067 — the GUI's own workspace delete.
 *
 * The clause it exists for is the shipped app's asymmetry: `kelpi workspace delete` refuses at one
 * workspace, ⌘W on the last pane of the last one does not, and the window lands on "No workspace
 * selected". The port had one verb for both, so the GUI inherited the CLI's refusal.
 *
 * What is asserted here is the SEAM, because that is where the safety is: the flag that waives
 * the guard reaches the handler only on a message this layer CONSTRUCTED, and it is not a field
 * anything decoded off the control socket could carry (`decode.ts` never reads `allow_last`; the
 * dictionary in wire-protocol.md §7 has no entry for it).
 */
describe('the GUI’s delete-workspace (§WS-156)', () => {
    function drive(payload: Record<string, unknown>): Fixture {
        const f = fixture();
        const { session } = f.connect();
        session.handleMessage(hello());
        session.handleMessage(JSON.stringify({ type: 'command', id: 'del1', payload }));
        return f;
    }

    it('constructs a workspace-delete carrying allow_last, and dispatches it', () => {
        const f = drive({ command: 'delete-workspace', workspace_id: W1, force: true, allow_last: true });

        expect(f.calls).toHaveLength(1);
        expect(f.calls[0]?.message).toEqual({
            command: 'workspace-delete',
            name: W1,
            force: true,
            allow_last: true
        });
        // Request/response, like the CLI's own delete: the caller's promise settles on a reply.
        expect(f.calls[0]?.reply).not.toBeNull();
    });

    it('carries the worktree cleanup fields when the window sends them (graft-git §8.7)', () => {
        const f = drive({
            command: 'delete-workspace',
            workspace_id: W1,
            force: true,
            allow_last: true,
            worktree_paths: ['/w/a', 7, ''],
            force_worktree_paths: ['/w/a'],
            prune_worktrees: true,
            delete_branches: true,
            batch_ids: ['W0']
        });
        expect(f.calls[0]?.message).toEqual({
            command: 'workspace-delete',
            name: W1,
            force: true,
            allow_last: true,
            worktree_paths: ['/w/a'],
            force_worktree_paths: ['/w/a'],
            prune_worktrees: true,
            delete_branches: true,
            batch_ids: ['W0']
        });
    });

    it('carries cascade_children as the delete’s cascade (app-state-core §2.9)', () => {
        const f = drive({ command: 'delete-workspace', workspace_id: W1, cascade_children: true });
        expect(f.calls[0]?.message).toMatchObject({ command: 'workspace-delete', name: W1, cascade: true });
        expect(drive({ command: 'delete-workspace', workspace_id: W1 }).calls[0]?.message).not.toHaveProperty('cascade');
    });

    it('never asserts allow_last on its own — the caller has to say so', () => {
        const f = drive({ command: 'delete-workspace', workspace_id: W1 });
        expect(f.calls[0]?.message).toMatchObject({ allow_last: false, force: false });
    });

    it('accepts `name` as well as `workspace_id`, and refuses neither', () => {
        expect(drive({ command: 'delete-workspace', name: 'w1' }).calls[0]?.message).toMatchObject({
            command: 'workspace-delete',
            name: 'w1'
        });

        const f = fixture();
        const { session, transport } = f.connect();
        session.handleMessage(hello());
        session.handleMessage(JSON.stringify({ type: 'command', id: 'del2', payload: { command: 'delete-workspace' } }));
        expect(f.calls).toHaveLength(0);
        expect(transport.ofType('command-reply')[0]?.['reply']).toEqual({
            ok: false,
            error: 'delete-workspace requires workspace_id'
        });
    });

    it('is NOT a wire command, so the CLI can never send it', () => {
        // The whole safety argument in one line: `allow_last` rides a verb the control socket's
        // decoder does not know, on a message the decoder never builds.
        expect(isWireCommand('delete-workspace')).toBe(false);
        expect(isWireCommand('workspace-delete')).toBe(true);
    });
});

describe('size control (terminal-surface.md §5.1)', () => {
    interface BridgeLog {
        readonly attaches: { paneID: string; size: { cols: number; rows: number } | undefined }[];
        readonly resizes: { paneID: string; cols: number; rows: number }[];
        readonly replays: string[];
    }

    function paneBridge(): BridgeLog & { bridge: SyncPaneBridge } {
        const attaches: BridgeLog['attaches'] = [];
        const resizes: BridgeLog['resizes'] = [];
        const replays: string[] = [];
        return {
            attaches,
            resizes,
            replays,
            bridge: {
                attach(paneID, size) {
                    attaches.push({ paneID, size });
                },
                detach() {},
                resize(paneID, cols, rows) {
                    resizes.push({ paneID, cols, rows });
                },
                requestReplay(paneID) {
                    replays.push(paneID);
                },
                close() {}
            }
        };
    }

    function connectWithBridge(f: ReturnType<typeof fixture>) {
        const transport = recordingTransport();
        const log = paneBridge();
        const session = f.hub.createSession(transport, log.bridge);
        session.handleMessage(hello());
        return { session, transport, ...log };
    }

    const send = (session: SyncSession, message: Record<string, unknown>): void => {
        session.handleMessage(JSON.stringify(message));
    };

    const controlMessages = (transport: RecordedTransport): (string | null)[] =>
        transport.json
            .filter((m) => m['type'] === 'size-control')
            .map((m) => m['ownerClientID'] as string | null);

    it("a connection's FIRST attach claims ownership; the next client's first attach takes it over", () => {
        const f = fixture();
        const a = connectWithBridge(f);
        send(a.session, { type: 'attach-pane', paneID: f.paneID, cols: 120, rows: 40 });
        // The claim is broadcast, and the owner attached WITH its measured size.
        expect(controlMessages(a.transport)).toEqual([a.session.clientID]);
        expect(a.attaches).toEqual([{ paneID: f.paneID, size: { cols: 120, rows: 40 } }]);

        const b = connectWithBridge(f);
        // The standing owner is replayed at B's handshake completion.
        expect(controlMessages(b.transport)).toEqual([a.session.clientID]);
        send(b.session, { type: 'attach-pane', paneID: f.paneID, cols: 80, rows: 24 });
        // B's first attach takes over (last-connected-wins), and everyone hears it.
        expect(controlMessages(b.transport)).toEqual([a.session.clientID, b.session.clientID]);
        expect(controlMessages(a.transport)).toEqual([a.session.clientID, b.session.clientID]);
        expect(b.attaches).toEqual([{ paneID: f.paneID, size: { cols: 80, rows: 24 } }]);

        // A's LATER attaches do not steal ownership back — only take-size-control does.
        send(a.session, { type: 'attach-pane', paneID: f.paneID, cols: 120, rows: 40 });
        expect(controlMessages(a.transport)).toEqual([a.session.clientID, b.session.clientID]);
        // …and a non-owner attaches at the pane's CURRENT geometry (no size applied).
        expect(a.attaches[1]).toEqual({ paneID: f.paneID, size: undefined });
    });

    it('decodes an attachment without geometry and applies only a later visible measurement', () => {
        const f = fixture();
        const viewer = connectWithBridge(f);
        send(viewer.session, { type: 'attach-pane', paneID: f.paneID });
        expect(viewer.attaches).toEqual([{ paneID: f.paneID, size: undefined }]);
        expect(viewer.resizes).toEqual([]);
        // A takeover must not manufacture a default 80x24 size for this hidden attachment.
        send(viewer.session, { type: 'take-size-control' });
        expect(viewer.resizes).toEqual([]);
        send(viewer.session, { type: 'resize-pane', paneID: f.paneID, cols: 120, rows: 40 });
        expect(viewer.resizes).toEqual([{ paneID: f.paneID, cols: 120, rows: 40 }]);
    });

    it("a non-owner's resize is cached, never applied; take-size-control applies the cache in one step", () => {
        const f = fixture();
        const a = connectWithBridge(f);
        send(a.session, { type: 'attach-pane', paneID: f.paneID, cols: 120, rows: 40 });
        const b = connectWithBridge(f);
        send(b.session, { type: 'attach-pane', paneID: f.paneID, cols: 80, rows: 24 });

        // A (non-owner now) needs a local replay, but cannot change the PTY's geometry…
        send(a.session, { type: 'resize-pane', paneID: f.paneID, cols: 200, rows: 60 });
        expect(a.resizes).toEqual([]);
        expect(a.replays).toEqual([f.paneID]);
        expect(b.replays).toEqual([]);

        // …until A takes control, which applies its LAST-reported geometry immediately.
        send(a.session, { type: 'take-size-control' });
        expect(a.resizes).toEqual([{ paneID: f.paneID, cols: 200, rows: 60 }]);
        expect(controlMessages(b.transport).at(-1)).toBe(a.session.clientID);

        // The owner's resizes apply directly.
        send(a.session, { type: 'resize-pane', paneID: f.paneID, cols: 201, rows: 61 });
        expect(a.resizes).toHaveLength(2);
        expect(a.replays).toEqual([f.paneID]);
        // And the deposed owner's stop applying.
        send(b.session, { type: 'resize-pane', paneID: f.paneID, cols: 81, rows: 25 });
        expect(b.resizes).toEqual([]);
        expect(b.replays).toEqual([f.paneID]);
    });

    it("re-seeds a non-owner whose grid did NOT change when the report says force (#166)", () => {
        /*
         * The "re-seed me" path, and the only one the protocol has. A client that has just LOST
         * size control may be holding a replay it applied at its own grid: the `size-control`
         * broadcast can reach its view a render behind a big chunked replay, and by the time it
         * knows it is a non-owner the snapshot is already on screen at the wrong width. Its box has
         * not moved, so the clause below would not fire; the daemon replays on a CHANGED grid, and
         * a replay provokes no replay. `force` is the client saying "I know my numbers are the same
         * and I still need the screen", which is exactly one message per hand-off.
         */
        const f = fixture();
        const a = connectWithBridge(f);
        send(a.session, { type: 'attach-pane', paneID: f.paneID, cols: 120, rows: 40 });
        const b = connectWithBridge(f);
        send(b.session, { type: 'attach-pane', paneID: f.paneID, cols: 80, rows: 24 });

        // A is the deposed owner, reporting the grid it has been reporting all along.
        send(a.session, { type: 'resize-pane', paneID: f.paneID, cols: 120, rows: 40 });
        expect(a.replays).toEqual([]);

        send(a.session, { type: 'resize-pane', paneID: f.paneID, cols: 120, rows: 40, force: true });
        expect(a.replays).toEqual([f.paneID]);
        // Still a cache write and never a PTY resize: `force` buys a replay, not the geometry.
        expect(a.resizes).toEqual([]);
        expect(b.replays).toEqual([]);

        // And for the OWNER it is an ordinary apply: a forced report is how the client that has
        // just TAKEN control claims the PTY, which must not also re-seed anybody.
        send(b.session, { type: 'resize-pane', paneID: f.paneID, cols: 80, rows: 24, force: true });
        expect(b.resizes).toEqual([{ paneID: f.paneID, cols: 80, rows: 24 }]);
        expect(b.replays).toEqual([]);
    });

    it('requests a non-owner replay only when its cached local grid changes', () => {
        const f = fixture();
        const a = connectWithBridge(f);
        send(a.session, { type: 'attach-pane', paneID: f.paneID, cols: 120, rows: 40 });
        const b = connectWithBridge(f);
        send(b.session, { type: 'attach-pane', paneID: f.paneID, cols: 80, rows: 24 });
        const owners = controlMessages(a.transport);

        send(a.session, { type: 'resize-pane', paneID: f.paneID, cols: 120, rows: 40 });
        expect(a.replays).toEqual([]);
        send(a.session, { type: 'resize-pane', paneID: f.paneID, cols: 120, rows: 41 });
        send(a.session, { type: 'resize-pane', paneID: f.paneID, cols: 120, rows: 41 });
        send(a.session, { type: 'resize-pane', paneID: f.paneID, cols: 0, rows: 41 });

        expect(a.replays).toEqual([f.paneID]);
        expect(a.resizes).toEqual([]);
        expect(b.replays).toEqual([]);
        expect(controlMessages(a.transport)).toEqual(owners);
    });

    it('the departing owner hands control to the most recent remaining client, whose cache applies', () => {
        const f = fixture();
        const a = connectWithBridge(f);
        send(a.session, { type: 'attach-pane', paneID: f.paneID, cols: 120, rows: 40 });
        const b = connectWithBridge(f);
        send(b.session, { type: 'attach-pane', paneID: f.paneID, cols: 80, rows: 24 });

        b.session.close();
        // A is promoted and its cached layout applies — panes must not stay frozen at a
        // window that no longer exists.
        expect(controlMessages(a.transport).at(-1)).toBe(a.session.clientID);
        expect(a.resizes).toEqual([{ paneID: f.paneID, cols: 120, rows: 40 }]);

        // With nobody left, the owner clears; the next report from a new client claims.
        a.session.close();
        const c = connectWithBridge(f);
        expect(controlMessages(c.transport)).toEqual([]);
        send(c.session, { type: 'resize-pane', paneID: f.paneID, cols: 90, rows: 30 });
        expect(controlMessages(c.transport)).toEqual([c.session.clientID]);
        expect(c.resizes).toEqual([{ paneID: f.paneID, cols: 90, rows: 30 }]);
    });

    describe('a pane the owner stops rendering goes back to a client that renders it (C6)', () => {
        /** Every PTY resize any client's bridge made, in order: the PTY has one size whoever asks. */
        const ptyResizes = (...clients: ReadonlyArray<{ resizes: BridgeLog['resizes'] }>) => clients.flatMap((client) => client.resizes);

        it("the phone's detach on the way back to Chat puts the pane at the Mac's grid at once", () => {
            const f = fixture();
            // The Mac sizes the pane; then a phone opens it in Terminal, and its first attach claims.
            const mac = connectWithBridge(f);
            send(mac.session, { type: 'attach-pane', paneID: f.paneID, cols: 160, rows: 48 });
            const phone = connectWithBridge(f);
            send(phone.session, { type: 'attach-pane', paneID: f.paneID, cols: 44, rows: 30 });
            expect(controlMessages(mac.transport).at(-1)).toBe(phone.session.clientID);
            expect(phone.attaches).toEqual([{ paneID: f.paneID, size: { cols: 44, rows: 30 } }]);

            // Back to Chat: the phone detaches, and the pane returns to the Mac's cached grid.
            send(phone.session, { type: 'detach-pane', paneID: f.paneID });
            expect(mac.resizes).toEqual([{ paneID: f.paneID, cols: 160, rows: 48 }]);
            expect(phone.resizes).toEqual([]);
            // Ownership stays where it was for now: the hand-off is per pane, and no broadcast
            // goes out inside the release grace (the next describe has what happens after it).
            expect(controlMessages(mac.transport).at(-1)).toBe(phone.session.clientID);

            // While the phone reads Chat, the Mac's own reports for that pane apply.
            send(mac.session, { type: 'resize-pane', paneID: f.paneID, cols: 150, rows: 46 });
            expect(mac.resizes.at(-1)).toEqual({ paneID: f.paneID, cols: 150, rows: 46 });
            expect(mac.replays).toEqual([]);

            // Terminal again: the phone (still the owner) renders the pane, so its size applies.
            send(phone.session, { type: 'attach-pane', paneID: f.paneID, cols: 44, rows: 30 });
            expect(phone.attaches.at(-1)).toEqual({ paneID: f.paneID, size: { cols: 44, rows: 30 } });
            // …and the Mac is a non-owner again: cached and re-seeded, never applied.
            send(mac.session, { type: 'resize-pane', paneID: f.paneID, cols: 140, rows: 44 });
            expect(mac.resizes).toHaveLength(2);
            expect(mac.replays).toEqual([f.paneID]);
        });

        it("a phone that never attached (Chat shown first) leaves the Mac's pane alone", () => {
            const f = fixture();
            const mac = connectWithBridge(f);
            send(mac.session, { type: 'attach-pane', paneID: f.paneID, cols: 160, rows: 48 });
            const phone = connectWithBridge(f);
            // Chat mounts no engine: no attach, no geometry, so nothing moves and nobody claims.
            send(phone.session, { type: 'detach-pane', paneID: f.paneID });
            expect(ptyResizes(mac, phone)).toEqual([]);
            expect(controlMessages(phone.transport)).toEqual([mac.session.clientID]);
        });

        it("a pane nobody else renders keeps the phone's grid (there is no other window to fit)", () => {
            const f = fixture();
            const phone = connectWithBridge(f);
            send(phone.session, { type: 'attach-pane', paneID: f.paneID, cols: 44, rows: 30 });
            send(phone.session, { type: 'detach-pane', paneID: f.paneID });
            expect(phone.resizes).toEqual([]);
        });

        it('a pane the owner never rendered follows the most recent client that renders it', () => {
            const f = fixture();
            // Every first attach claims, so each client claims once on a pane of its own; the
            // phone claims last and owns sizing, and it never shows f.paneID.
            const mac = connectWithBridge(f);
            send(mac.session, { type: 'attach-pane', paneID: 'pane-b', cols: 80, rows: 48 });
            const browser = connectWithBridge(f);
            send(browser.session, { type: 'attach-pane', paneID: 'pane-c', cols: 100, rows: 30 });
            const phone = connectWithBridge(f);
            send(phone.session, { type: 'attach-pane', paneID: 'other-pane', cols: 44, rows: 30 });
            expect(controlMessages(mac.transport).at(-1)).toBe(phone.session.clientID);

            // The Mac opens a pane the owner is not showing: its own grid applies as it attaches.
            send(mac.session, { type: 'attach-pane', paneID: f.paneID, cols: 160, rows: 48 });
            expect(mac.attaches.at(-1)).toEqual({ paneID: f.paneID, size: { cols: 160, rows: 48 } });
            // A more recent client that renders it too sizes it while it does…
            send(browser.session, { type: 'attach-pane', paneID: f.paneID, cols: 100, rows: 30 });
            expect(browser.attaches.at(-1)).toEqual({ paneID: f.paneID, size: { cols: 100, rows: 30 } });
            send(mac.session, { type: 'resize-pane', paneID: f.paneID, cols: 161, rows: 48 });
            expect(mac.resizes).toEqual([]);
            expect(mac.replays).toEqual([f.paneID]);
            // …and when it lets go, the pane is back at the Mac's latest cached grid.
            send(browser.session, { type: 'detach-pane', paneID: f.paneID });
            expect(mac.resizes).toEqual([{ paneID: f.paneID, cols: 161, rows: 48 }]);
            // A client going away hands its panes on the same way.
            send(browser.session, { type: 'attach-pane', paneID: f.paneID, cols: 100, rows: 30 });
            browser.session.close();
            expect(mac.resizes.at(-1)).toEqual({ paneID: f.paneID, cols: 161, rows: 48 });
            expect(mac.resizes).toHaveLength(2);
            expect(controlMessages(mac.transport).at(-1)).toBe(phone.session.clientID);
        });

        it("taking size control hands the old owner's other panes to their own renderers", () => {
            const f = fixture();
            const mac = connectWithBridge(f);
            send(mac.session, { type: 'attach-pane', paneID: f.paneID, cols: 160, rows: 48 });
            send(mac.session, { type: 'attach-pane', paneID: 'pane-b', cols: 80, rows: 48 });
            const phone = connectWithBridge(f);
            send(phone.session, { type: 'attach-pane', paneID: 'pane-b', cols: 44, rows: 30 });
            const viewer = connectWithBridge(f);
            send(viewer.session, { type: 'attach-pane', paneID: f.paneID, cols: 120, rows: 40 });
            // The viewer's first attach claimed; the Mac takes control back, then a third takes it.
            send(mac.session, { type: 'take-size-control' });
            const before = ptyResizes(mac, phone, viewer).length;
            send(phone.session, { type: 'take-size-control' });
            // The phone's cache applies (pane-b), and f.paneID, which the phone does not render,
            // follows its most recent renderer, the viewer, rather than staying at the Mac's grid.
            expect(ptyResizes(mac, phone, viewer).slice(before)).toEqual([
                { paneID: 'pane-b', cols: 44, rows: 30 },
                { paneID: f.paneID, cols: 120, rows: 40 }
            ]);
        });
    });

    describe('an owner that renders nothing lets go after the grace (§5.1, the chip clears)', () => {
        beforeEach(() => {
            vi.useFakeTimers();
        });
        afterEach(() => {
            vi.useRealTimers();
        });

        const ptyResizes = (...clients: ReadonlyArray<{ resizes: BridgeLog['resizes'] }>) => clients.flatMap((client) => client.resizes);

        /** The Mac sizes the pane, then a phone opens it in Terminal: its first attach claims. */
        function macThenPhone() {
            const f = fixture();
            const mac = connectWithBridge(f);
            send(mac.session, { type: 'attach-pane', paneID: f.paneID, cols: 160, rows: 48 });
            const phone = connectWithBridge(f);
            send(phone.session, { type: 'attach-pane', paneID: f.paneID, cols: 44, rows: 30 });
            expect(controlMessages(mac.transport).at(-1)).toBe(phone.session.clientID);
            return { f, mac, phone };
        }

        it("the phone's last detach hands size control back to the Mac once the grace runs out", () => {
            const { f, mac, phone } = macThenPhone();
            const macHeard = controlMessages(mac.transport).length;
            const phoneHeard = controlMessages(phone.transport).length;

            // Back to Chat: the pane is at the Mac's grid at once (C6), but the label waits.
            send(phone.session, { type: 'detach-pane', paneID: f.paneID });
            expect(mac.resizes).toEqual([{ paneID: f.paneID, cols: 160, rows: 48 }]);
            vi.advanceTimersByTime(SIZE_RELEASE_GRACE_MS - 1);
            expect(controlMessages(mac.transport)).toHaveLength(macHeard);

            // The grace runs out: ONE broadcast, naming the Mac, to everyone. The Mac now owns,
            // so its top bar has no chip; the phone hears it too.
            vi.advanceTimersByTime(1);
            expect(controlMessages(mac.transport).slice(macHeard)).toEqual([mac.session.clientID]);
            expect(controlMessages(phone.transport).slice(phoneHeard)).toEqual([mac.session.clientID]);
            // Nothing changes size: the pane already followed the Mac.
            expect(ptyResizes(mac, phone)).toEqual([{ paneID: f.paneID, cols: 160, rows: 48 }]);

            // The Mac is the owner in every sense: its reports apply, and nothing more is said.
            send(mac.session, { type: 'resize-pane', paneID: f.paneID, cols: 150, rows: 46 });
            expect(mac.resizes.at(-1)).toEqual({ paneID: f.paneID, cols: 150, rows: 46 });
            vi.advanceTimersByTime(10 * SIZE_RELEASE_GRACE_MS);
            expect(controlMessages(mac.transport).slice(macHeard)).toEqual([mac.session.clientID]);
        });

        it('a phone that still renders some pane keeps ownership, however long', () => {
            const { f, mac, phone } = macThenPhone();
            send(phone.session, { type: 'attach-pane', paneID: 'pane-b', cols: 44, rows: 30 });
            const heard = controlMessages(mac.transport).length;
            send(phone.session, { type: 'detach-pane', paneID: f.paneID });
            vi.advanceTimersByTime(10 * SIZE_RELEASE_GRACE_MS);
            expect(controlMessages(mac.transport)).toHaveLength(heard);
            expect(controlMessages(mac.transport).at(-1)).toBe(phone.session.clientID);
            // The pane it let go of is the Mac's to size (C6); the one it shows is still its own.
            send(mac.session, { type: 'resize-pane', paneID: f.paneID, cols: 150, rows: 46 });
            expect(mac.resizes.at(-1)).toEqual({ paneID: f.paneID, cols: 150, rows: 46 });
            send(phone.session, { type: 'resize-pane', paneID: 'pane-b', cols: 45, rows: 30 });
            expect(phone.resizes.at(-1)).toEqual({ paneID: 'pane-b', cols: 45, rows: 30 });
        });

        it('the next attach re-claims through the first-attach rule, every time round', () => {
            const { f, mac, phone } = macThenPhone();
            for (let round = 0; round < 2; round += 1) {
                send(phone.session, { type: 'detach-pane', paneID: f.paneID });
                vi.advanceTimersByTime(SIZE_RELEASE_GRACE_MS);
                expect(controlMessages(mac.transport).at(-1)).toBe(mac.session.clientID);

                // Terminal again: the claim is armed again, so this attach is a first one.
                const heard = controlMessages(mac.transport).length;
                send(phone.session, { type: 'attach-pane', paneID: f.paneID, cols: 44, rows: 30 });
                expect(controlMessages(mac.transport).slice(heard)).toEqual([phone.session.clientID]);
                expect(phone.attaches.at(-1)).toEqual({ paneID: f.paneID, size: { cols: 44, rows: 30 } });
                // …and the Mac is a non-owner again: its report is cached and re-seeds, never applied.
                const macResizes = mac.resizes.length;
                send(mac.session, { type: 'resize-pane', paneID: f.paneID, cols: 140 + round, rows: 44 });
                expect(mac.resizes).toHaveLength(macResizes);
            }
        });

        it('no flapping: Terminal, Chat, Terminal inside the grace broadcasts nothing', () => {
            const { f, mac, phone } = macThenPhone();
            const heard = controlMessages(mac.transport).length;
            // Five quick round trips, each away for most of the grace.
            for (let round = 0; round < 5; round += 1) {
                send(phone.session, { type: 'detach-pane', paneID: f.paneID });
                vi.advanceTimersByTime(SIZE_RELEASE_GRACE_MS - 100);
                send(phone.session, { type: 'attach-pane', paneID: f.paneID, cols: 44, rows: 30 });
                vi.advanceTimersByTime(50);
            }
            vi.advanceTimersByTime(10 * SIZE_RELEASE_GRACE_MS);
            expect(controlMessages(mac.transport)).toHaveLength(heard);
            expect(controlMessages(phone.transport).at(-1)).toBe(phone.session.clientID);
        });

        it('the grace runs from when the owner STOPPED rendering: a later detach does not push it back', () => {
            const { f, mac, phone } = macThenPhone();
            send(phone.session, { type: 'detach-pane', paneID: f.paneID });
            vi.advanceTimersByTime(SIZE_RELEASE_GRACE_MS / 2);
            // A second detach (a pane it was not showing) changes nothing it renders.
            send(phone.session, { type: 'detach-pane', paneID: 'pane-b' });
            vi.advanceTimersByTime(SIZE_RELEASE_GRACE_MS / 2);
            expect(controlMessages(mac.transport).at(-1)).toBe(mac.session.clientID);
        });

        it('an owner that claimed with no geometry lets go unless a measurement follows inside the grace', () => {
            const f = fixture();
            const mac = connectWithBridge(f);
            send(mac.session, { type: 'attach-pane', paneID: f.paneID, cols: 160, rows: 48 });
            // A hidden attach still claims (it is the first), but renders nothing yet…
            const measured = connectWithBridge(f);
            send(measured.session, { type: 'attach-pane', paneID: f.paneID });
            vi.advanceTimersByTime(SIZE_RELEASE_GRACE_MS / 2);
            // …until its first measurement, which keeps the claim.
            send(measured.session, { type: 'resize-pane', paneID: f.paneID, cols: 120, rows: 40 });
            vi.advanceTimersByTime(10 * SIZE_RELEASE_GRACE_MS);
            expect(controlMessages(mac.transport).at(-1)).toBe(measured.session.clientID);

            // One that never measures renders nothing, and lets go after the grace.
            const hidden = connectWithBridge(f);
            send(hidden.session, { type: 'attach-pane', paneID: 'pane-b' });
            expect(controlMessages(mac.transport).at(-1)).toBe(hidden.session.clientID);
            vi.advanceTimersByTime(SIZE_RELEASE_GRACE_MS);
            expect(controlMessages(mac.transport).at(-1)).toBe(measured.session.clientID);
        });

        it('with several clients, control goes to the most recent OTHER client that renders a pane', () => {
            const f = fixture();
            const mac = connectWithBridge(f);
            send(mac.session, { type: 'attach-pane', paneID: f.paneID, cols: 160, rows: 48 });
            const browser = connectWithBridge(f);
            send(browser.session, { type: 'attach-pane', paneID: 'pane-b', cols: 100, rows: 30 });
            // More recent than both, but it renders nothing (a content-only workspace), so it is skipped.
            const idle = connectWithBridge(f);
            const phone = connectWithBridge(f);
            send(phone.session, { type: 'attach-pane', paneID: f.paneID, cols: 44, rows: 30 });
            const resizesBefore = ptyResizes(mac, browser, idle, phone).length;

            send(phone.session, { type: 'detach-pane', paneID: f.paneID });
            vi.advanceTimersByTime(SIZE_RELEASE_GRACE_MS);
            for (const client of [mac, browser, idle, phone]) {
                expect(controlMessages(client.transport).at(-1)).toBe(browser.session.clientID);
            }
            // The release itself resizes nothing: f.paneID went to the Mac on the detach (C6),
            // and pane-b was already following the browser, its only renderer.
            expect(ptyResizes(mac, browser, idle, phone).slice(resizesBefore)).toEqual([{ paneID: f.paneID, cols: 160, rows: 48 }]);

            // The browser in turn shows nothing: control goes on to the Mac, the one renderer left.
            send(browser.session, { type: 'detach-pane', paneID: 'pane-b' });
            vi.advanceTimersByTime(SIZE_RELEASE_GRACE_MS);
            expect(controlMessages(idle.transport).at(-1)).toBe(mac.session.clientID);
        });

        it('with nobody else rendering, the owner clears to null: no chip anywhere until the next claim', () => {
            const f = fixture();
            const idle = connectWithBridge(f);
            const phone = connectWithBridge(f);
            send(phone.session, { type: 'attach-pane', paneID: f.paneID, cols: 44, rows: 30 });
            send(phone.session, { type: 'detach-pane', paneID: f.paneID });
            vi.advanceTimersByTime(SIZE_RELEASE_GRACE_MS);
            expect(controlMessages(idle.transport).at(-1)).toBeNull();
            expect(controlMessages(phone.transport).at(-1)).toBeNull();
            // The phone's next Terminal claims again.
            send(phone.session, { type: 'attach-pane', paneID: f.paneID, cols: 44, rows: 30 });
            expect(controlMessages(idle.transport).at(-1)).toBe(phone.session.clientID);
        });

        it('a take inside the grace wins, and nothing is released after it', () => {
            const { f, mac, phone } = macThenPhone();
            send(phone.session, { type: 'detach-pane', paneID: f.paneID });
            vi.advanceTimersByTime(SIZE_RELEASE_GRACE_MS / 2);
            const heard = controlMessages(phone.transport).length;
            send(mac.session, { type: 'take-size-control' });
            vi.advanceTimersByTime(10 * SIZE_RELEASE_GRACE_MS);
            expect(controlMessages(phone.transport).slice(heard)).toEqual([mac.session.clientID]);
            // An explicit take is not a release: the phone's claim stays spent, as for any deposed owner.
            send(phone.session, { type: 'attach-pane', paneID: f.paneID, cols: 44, rows: 30 });
            expect(controlMessages(phone.transport).at(-1)).toBe(mac.session.clientID);
        });

        it('an owner that disconnects inside the grace hands off at once, and the grace ends with it', () => {
            const { f, mac, phone } = macThenPhone();
            send(phone.session, { type: 'detach-pane', paneID: f.paneID });
            const heard = controlMessages(mac.transport).length;
            phone.session.close();
            expect(controlMessages(mac.transport).slice(heard)).toEqual([mac.session.clientID]);
            vi.advanceTimersByTime(10 * SIZE_RELEASE_GRACE_MS);
            expect(controlMessages(mac.transport).slice(heard)).toEqual([mac.session.clientID]);
        });

        it('closing the hub cancels a pending release', () => {
            const { f, phone } = macThenPhone();
            send(phone.session, { type: 'detach-pane', paneID: f.paneID });
            f.hub.close();
            expect(vi.getTimerCount()).toBe(0);
        });
    });
});

describe('plugin revision management — owner-only', () => {
    it.each(['history', 'rollback', 'dev-install'])('reserves %s for the owner while paired devices can still list installed views', action => {
        const calls: string[] = [];
        const hub = createSyncHub({ store: storeHarness(seededState()).store, dispatcher: () => {}, daemon: DAEMON,
            validateToken: token => token === 'tok' || token.startsWith('kd_'),
            plugins: { run(action, _input, reply) { calls.push(action); reply.send({ ok: true, result: [] }); reply.close(); } } });
        try {
            const owner = recordingTransport(), paired = recordingTransport();
            const ownerSession = hub.createSession(owner), pairedSession = hub.createSession(paired);
            ownerSession.handleMessage(hello({ token: 'tok' })); pairedSession.handleMessage(hello({ token: 'kd_device' }));
            const command = (action: string) => JSON.stringify({ type: 'command', id: action, payload: { command: 'plugin', action, text: JSON.stringify({ pluginID: 'sample.revisions' }) } });
            pairedSession.handleMessage(command(action));
            expect(calls).toEqual([]);
            expect(paired.json.find(event => event['type'] === 'command-reply')?.['reply']).toEqual({ ok: false, error: 'plugin management requires the daemon owner' });
            ownerSession.handleMessage(command(action)); pairedSession.handleMessage(command('list'));
            expect(calls).toEqual([action, 'list']);
            expect(owner.json.find(event => event['type'] === 'command-reply')?.['reply']).toMatchObject({ ok: true });
        } finally { hub.close(); }
    });
});

describe('stopping services from a paired device (docs/running-services.md §6, phase 5)', () => {
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

    it("marks a paired device's running-stop for the stopper, and passes a delete that stops services", async () => {
        const dispatched: Record<string, unknown>[] = [];
        const hub = createSyncHub({
            store: storeHarness(seededState()).store,
            dispatcher: (message) => {
                dispatched.push({ ...message });
            },
            daemon: DAEMON,
            validateToken: (token) => token === 'tok' || token.startsWith('kd_')
        });
        try {
            const owner = recordingTransport();
            const paired = recordingTransport();
            const ownerSession = hub.createSession(owner);
            const pairedSession = hub.createSession(paired);
            ownerSession.handleMessage(hello({ token: 'tok' }));
            pairedSession.handleMessage(hello({ token: 'kd_device' }));
            const stop = JSON.stringify({ type: 'command', id: 's1', payload: { command: 'running-stop', port: 3000 } });
            const guiDelete = JSON.stringify({ type: 'command', id: 's3', payload: { command: 'delete-workspace', workspace_id: 'w1', stop_services: true } });
            pairedSession.handleMessage(stop);
            pairedSession.handleMessage(guiDelete);
            await settle();
            // The stopper refuses a paired device only what was started outside Kelpi.
            expect(dispatched.map((message) => [message['command'], message['paired'] ?? null, message['stop_services'] ?? null])).toEqual([
                ['running-stop', true, null],
                ['workspace-delete', null, true]
            ]);
            ownerSession.handleMessage(stop);
            await settle();
            expect(dispatched[2]).not.toHaveProperty('paired');
            // Nothing on the control socket can set the mark: the decoder never reads it.
        } finally {
            hub.close();
        }
    });
});

describe('remote-access commands (ws/remote.ts) — owner-only', () => {
    function remoteHub() {
        const calls: string[] = [];
        const hub = createSyncHub({
            store: storeHarness(seededState()).store,
            dispatcher: () => {},
            daemon: DAEMON,
            // Owner token 'tok'; any `kd_…` is a paired device (the classifier under test).
            validateToken: (token) => token === 'tok' || token.startsWith('kd_'),
            remote: {
                status() {
                    calls.push('status');
                    return Promise.resolve({ ok: true, devices: [], tailnet: { available: false, serving: false } });
                },
                pair(name, tailnet) {
                    calls.push(`pair:${name}:${String(tailnet)}`);
                    return Promise.resolve({ ok: true, url: 'https://x/?token=kd_1', device: { id: 'a', name, created_at: '' }, notes: [] });
                },
                revoke(target) {
                    calls.push(`revoke:${target}`);
                    return Promise.resolve({ ok: true, device: { id: target, name: 'x', created_at: '' } });
                },
                delete(target) {
                    calls.push(`delete:${target}`);
                    return Promise.resolve({
                        ok: true,
                        device: { id: target, name: 'x', created_at: '', revoked_at: '2026-09-01T00:00:00Z' }
                    });
                }
            }
        });
        return { hub, calls };
    }

    const replyFor = (transport: RecordedTransport, id: string): Record<string, unknown> | undefined =>
        transport.json.find((m) => m['type'] === 'command-reply' && m['id'] === id) as
            | Record<string, unknown>
            | undefined;

    async function settle(): Promise<void> {
        await new Promise((resolve) => setTimeout(resolve, 0));
    }

    it('routes the family for the OWNER session', async () => {
        const { hub, calls } = remoteHub();
        const transport = recordingTransport();
        const session = hub.createSession(transport);
        session.handleMessage(hello({ token: 'tok' }));
        session.handleMessage(JSON.stringify({ type: 'command', id: 'r1', payload: { command: 'remote-status' } }));
        session.handleMessage(
            JSON.stringify({ type: 'command', id: 'r2', payload: { command: 'remote-pair', name: 'phone', tailnet: true } })
        );
        session.handleMessage(
            JSON.stringify({ type: 'command', id: 'r3', payload: { command: 'remote-revoke', target: 'a1' } })
        );
        session.handleMessage(
            JSON.stringify({ type: 'command', id: 'r4', payload: { command: 'remote-delete', target: 'a1' } })
        );
        await settle();
        expect(calls).toEqual(['status', 'pair:phone:true', 'revoke:a1', 'delete:a1']);
        expect(replyFor(transport, 'r1')?.['reply']).toMatchObject({ ok: true });
        expect(replyFor(transport, 'r2')?.['reply']).toMatchObject({ ok: true, url: 'https://x/?token=kd_1' });
        expect(replyFor(transport, 'r4')?.['reply']).toMatchObject({ ok: true, device: { id: 'a1' } });
    });

    it('refuses a targetless mutation before the channel is reached', async () => {
        const { hub, calls } = remoteHub();
        const transport = recordingTransport();
        const session = hub.createSession(transport);
        session.handleMessage(hello({ token: 'tok' }));
        session.handleMessage(JSON.stringify({ type: 'command', id: 't1', payload: { command: 'remote-delete' } }));
        // An empty string is not a target either (`text()` rejects it), which is what keeps a
        // blank field from being sent as a device id.
        session.handleMessage(
            JSON.stringify({ type: 'command', id: 't2', payload: { command: 'remote-delete', target: '' } })
        );
        await settle();
        expect(calls).toEqual([]);
        expect(replyFor(transport, 't1')?.['reply']).toEqual({ ok: false, error: 'remote-delete requires target' });
        expect(replyFor(transport, 't2')?.['reply']).toEqual({ ok: false, error: 'remote-delete requires target' });
    });

    it('refuses a session that authenticated with a PAIRED-DEVICE token', async () => {
        const { hub, calls } = remoteHub();
        const transport = recordingTransport();
        const session = hub.createSession(transport);
        session.handleMessage(hello({ token: 'kd_guest-token' }));
        expect(session.ready).toBe(true);
        session.handleMessage(JSON.stringify({ type: 'command', id: 'g1', payload: { command: 'remote-status' } }));
        session.handleMessage(
            JSON.stringify({ type: 'command', id: 'g2', payload: { command: 'remote-revoke', target: 'a1' } })
        );
        session.handleMessage(
            JSON.stringify({ type: 'command', id: 'g3', payload: { command: 'remote-delete', target: 'a1' } })
        );
        await settle();
        // The channel was never reached: the registry, mint, revoke and delete are the owner's.
        expect(calls).toEqual([]);
        expect(replyFor(transport, 'g1')?.['reply']).toEqual({ ok: false, error: 'remote-status is owner-only' });
        expect(replyFor(transport, 'g2')?.['reply']).toEqual({ ok: false, error: 'remote-revoke is owner-only' });
        // A guest must not be able to erase the record of its own device having been cut.
        expect(replyFor(transport, 'g3')?.['reply']).toEqual({ ok: false, error: 'remote-delete is owner-only' });
    });

    it("refuses a plugin view's executeCommand, which runs with the owner's credential (#455)", async () => {
        const { hub, calls } = remoteHub();
        const signal = new AbortController().signal;
        const context = { daemonID: 'D', clientID: 'window-1' };
        expect(await hub.executeCommand({ command: 'remote-pair', name: 'from-a-plugin', tailnet: true }, context, signal)).toEqual({
            ok: false,
            error: 'remote-pair is not available to plugins'
        });
        expect(await hub.executeCommand({ command: 'remote-status' }, context, signal)).toEqual({ ok: false, error: 'remote-status is not available to plugins' });
        expect(await hub.executeCommand({ command: 'remote-revoke', target: 'a1' }, context, signal)).toEqual({ ok: false, error: 'remote-revoke is not available to plugins' });
        expect(await hub.executeCommand({ command: 'remote-delete', target: 'a1' }, context, signal)).toEqual({ ok: false, error: 'remote-delete is not available to plugins' });
        // No device was minted, listed, revoked or deleted.
        expect(calls).toEqual([]);
        // The owner's own window still pairs.
        const transport = recordingTransport();
        const session = hub.createSession(transport);
        session.handleMessage(hello({ token: 'tok' }));
        session.handleMessage(JSON.stringify({ type: 'command', id: 'o1', payload: { command: 'remote-pair', name: 'phone' } }));
        await settle();
        expect(calls).toEqual(['pair:phone:false']);
        hub.close();
    });

    it('answers "not available" when no channel is composed', async () => {
        const hub = createSyncHub({ store: storeHarness(seededState()).store, dispatcher: () => {}, daemon: DAEMON });
        const transport = recordingTransport();
        const session = hub.createSession(transport);
        session.handleMessage(hello());
        session.handleMessage(JSON.stringify({ type: 'command', id: 'n1', payload: { command: 'remote-status' } }));
        await settle();
        expect(replyFor(transport, 'n1')?.['reply']).toEqual({ ok: false, error: 'remote access is not available' });
    });
});
