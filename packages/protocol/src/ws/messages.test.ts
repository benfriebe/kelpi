import { describe, expect, it } from 'vitest';

import { paneTranscriptFromWire } from './messages.js';

import {
    CHOOSE_FOLDER_CAPABILITY,
    CHOOSE_FOLDER_DIALOG_ACTION,
    CHOOSE_FOLDER_TIMEOUT_MS,
    CLIPBOARD_FILES_TIMEOUT_MS,
    DROPPED_FILES_STASH,
    DROPPED_FILES_TIMEOUT_MS,
    MAX_DROPPED_FILES,
    RESOLVE_DROPPED_FILES_ACTION,
    RESOLVE_CLIPBOARD_FILES_ACTION,
    RESOLVE_CLIPBOARD_FILES_CAPABILITY,
    RESOLVE_DROPPED_FILES_CAPABILITY,
    WS_AGENT_LAUNCH_MESSAGE,
    WS_AGENT_LAUNCH_OUTCOMES,
    WS_AGENT_LAUNCH_REASONS,
    WS_CHOOSE_FOLDER_ANSWER_MESSAGE,
    WS_CHOOSE_FOLDER_RESULT_MESSAGE,
    WS_DELTA_KINDS,
    WS_DROPPED_FILES_ANSWER_MESSAGE,
    WS_DROPPED_FILES_RESULT_MESSAGE,
    WS_HOST_EVENTS,
    WS_HOST_REVOKE_REASONS,
    WS_HOST_ROLES,
    WS_PROTOCOL_VERSION,
    WS_REJECTION_CODES,
    WS_REJECTION_REASONS,
    type WsAgentLaunchMessage,
    type WsClientMessage,
    type WsDeltaEvent,
    type WsRejectedMessage,
    type WsServerMessage
} from './messages.js';

describe('client-sync protocol envelope', () => {
    it('pins a positive integer protocol version', () => {
        expect(Number.isInteger(WS_PROTOCOL_VERSION)).toBe(true);
        expect(WS_PROTOCOL_VERSION).toBeGreaterThan(0);
    });

    it('round-trips the hello handshake as JSON', () => {
        const hello: WsClientMessage = {
            type: 'hello',
            protocolVersion: WS_PROTOCOL_VERSION,
            token: 'abc',
            client: { kind: 'browser', name: 'kelpi-web', version: '0.1.0' },
            resumeFromSeq: 12
        };
        expect(JSON.parse(JSON.stringify(hello))).toEqual(hello);
    });

    it('round-trips reports, snapshots and deltas', () => {
        const messages: (WsClientMessage | WsServerMessage)[] = [
            { type: 'attach-pane', paneID: 'A', cols: 120, rows: 40 },
            { type: 'detach-pane', paneID: 'A' },
            { type: 'focus-report', workspaceID: 'W', paneID: null },
            { type: 'visibility-report', workspaceID: 'W', visiblePaneIDs: ['A'], documentVisible: true },
            { type: 'command', id: '1', payload: { command: 'pane-list' } },
            { type: 'snapshot', seq: 7, state: { workspaces: [] } },
            { type: 'delta', seq: 8, events: [{ kind: 'pane-removed', workspaceID: 'W', paneID: 'A' }] },
            { type: 'command-reply', id: '1', reply: { ok: true } },
            {
                type: 'notification',
                kind: 'agent-waiting',
                paneID: 'A',
                workspaceID: 'W',
                title: 'Claude',
                body: 'waiting for input',
                dedupeKey: 'kelpi-A'
            },
            { type: 'pane-exit', paneID: 'A', exitCode: 0 },
            { type: 'resync-required', reason: 'seq-gap' }
        ];
        for (const message of messages) expect(JSON.parse(JSON.stringify(message))).toEqual(message);
    });

    it('names every delta event kind the daemon store emits', () => {
        const events: WsDeltaEvent[] = [
            { kind: 'workspace-upserted', id: 'W', workspace: { name: 'main', recentlyClosedCount: 0 } },
            { kind: 'workspace-removed', id: 'W' },
            { kind: 'pane-upserted', workspaceID: 'W', paneID: 'A', lane: 'visible', index: 0, pane: { type: 'shell' } },
            { kind: 'pane-removed', workspaceID: 'W', paneID: 'A' },
            {
                kind: 'layout-changed',
                workspaceID: 'W',
                layout: { kind: 'leaf', paneID: 'A' },
                zoomedPaneID: null,
                savedLayout: null,
                currentLayoutIndex: null
            },
            { kind: 'focus-changed', workspaceID: 'W', focusedPaneID: 'A', focusHistory: ['A'] },
            {
                kind: 'sync-changed',
                workspaceID: 'W',
                isSyncInputActive: true,
                syncInputExcluded: [],
                syncedPaneIDs: ['A', 'B']
            },
            {
                kind: 'agent-status-changed',
                workspaceID: 'W',
                paneID: 'A',
                status: 'running',
                agentSessionID: null,
                agentKind: 'claude',
                agentStartedAt: 1_700_000_000_000,
                backgroundTaskCount: 0
            },
            { kind: 'group-upserted', id: 'G', index: 0, group: { name: 'projects' } },
            { kind: 'group-removed', id: 'G' },
            {
                kind: 'order-changed',
                workspaceOrder: ['W'],
                groupOrder: ['G'],
                topLevelOrder: [{ kind: 'workspace', id: 'W' }]
            },
            { kind: 'active-workspace-changed', workspaceID: 'W' },
            { kind: 'label-presets-changed', presets: [{ name: 'ship', color: { kind: 'named', color: 'gray' } }] },
            { kind: 'repos-changed', repos: [{ id: 'R', path: '/tmp/repo' }] }
        ];
        expect(events.map((event) => event.kind).sort()).toEqual([...WS_DELTA_KINDS].sort());
        // JSON round-trip: every declared shape must survive the wire unchanged.
        for (const event of events) expect(JSON.parse(JSON.stringify(event))).toEqual(event);
    });

    it('enumerates the handshake rejection codes', () => {
        expect([...WS_REJECTION_CODES]).toEqual(['protocol-mismatch', 'unauthorized', 'server-error']);
    });

    it('carries a machine-readable reason beside the code, and survives the wire', () => {
        expect([...WS_REJECTION_REASONS]).toEqual([
            'bad-token',
            'protocol-mismatch',
            'expected-hello',
            'hello-timeout',
            'revoked'
        ]);
        // `bad-token` is the one a client acts on: stop retrying, and forget the stored token.
        const rejection: WsRejectedMessage = {
            type: 'rejected',
            code: 'unauthorized',
            reason: 'bad-token',
            message: 'invalid or missing daemon token',
            protocolVersion: WS_PROTOCOL_VERSION
        };
        expect(JSON.parse(JSON.stringify(rejection))).toEqual(rejection);
        // Additive: a daemon that predates `reason` still sends a valid rejection.
        const older: WsRejectedMessage = {
            type: 'rejected',
            code: 'unauthorized',
            message: 'token rejected',
            protocolVersion: WS_PROTOCOL_VERSION
        };
        expect(older.reason).toBeUndefined();
    });
});

describe('agent-launch (wire-protocol.md §6.3)', () => {
    it('pins the outcome and reason vocabularies the client and CLI branch on', () => {
        expect(WS_AGENT_LAUNCH_MESSAGE).toBe('agent-launch');
        expect([...WS_AGENT_LAUNCH_OUTCOMES]).toEqual(['launched', 'sent', 'prefilled', 'fallback', 'failed']);
        expect([...WS_AGENT_LAUNCH_REASONS]).toEqual([
            'timeout',
            'no-session-start',
            'pane-exited',
            'agent-exited',
            'user-typed',
            'no-bracketed-paste',
            'unsupported-shell',
            'predicate-error',
            'daemon-stopping'
        ]);
    });

    it('round-trips a success and a broadcast fallback that carries the prompt', () => {
        const frames: WsAgentLaunchMessage[] = [
            { type: 'agent-launch', workspaceID: 'W', paneID: 'A', agent: 'claude', outcome: 'prefilled' },
            {
                type: 'agent-launch',
                workspaceID: 'W',
                paneID: 'A',
                agent: 'codex',
                outcome: 'fallback',
                reason: 'timeout',
                prompt: 'Work on ENG-123',
                promptFile: '/Users/ben/Library/Application Support/kelpid/prompts/0f9c.txt',
                broadcast: true
            }
        ];
        for (const frame of frames) {
            const server: WsServerMessage = frame;
            expect(JSON.parse(JSON.stringify(server))).toEqual(frame);
        }
    });
});


describe('web-pane host channel (M6)', () => {
    it('round-trips every host frame in both directions', () => {
        const messages: (WsClientMessage | WsServerMessage)[] = [
            { type: 'host-register', role: 'web-pane', name: 'kelpi-shell' },
            { type: 'host-unregister', role: 'web-pane' },
            { type: 'host-rpc-reply', id: 'r1', reply: { ok: true, matched: true } },
            {
                type: 'host-event',
                event: 'console',
                paneID: 'P',
                tabID: 'T',
                payload: { level: 'warn', message: 'careful' }
            },
            { type: 'host-registered', role: 'web-pane', hostID: 'H', superseded: false },
            { type: 'host-revoked', role: 'web-pane', hostID: 'H', reason: 'superseded' },
            { type: 'host-rpc', id: 'r1', verb: 'actuate', args: { method: 'click' }, timeoutMs: 5000 },
            { type: 'host-notify', verb: 'tab-open', args: { paneID: 'P', tabID: 'T' } },
            { type: 'web-console-line', paneID: 'P', line: { seq: 1, level: 'log', message: 'x' } }
        ];
        for (const message of messages) expect(JSON.parse(JSON.stringify(message))).toEqual(message);
    });

    it('round-trips the choose-folder answer and result, a cancel included (#283)', () => {
        expect(CHOOSE_FOLDER_DIALOG_ACTION).toBe('choose-folder-dialog');
        expect(CHOOSE_FOLDER_CAPABILITY).toBe('choose-folder');
        expect(WS_CHOOSE_FOLDER_ANSWER_MESSAGE).toBe('choose-folder-answer');
        expect(WS_CHOOSE_FOLDER_RESULT_MESSAGE).toBe('choose-folder-result');
        // Long enough for a person to browse, short enough that a lost answer is not forever.
        expect(CHOOSE_FOLDER_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
        const messages: (WsClientMessage | WsServerMessage)[] = [
            { type: WS_CHOOSE_FOLDER_ANSWER_MESSAGE, requestID: 'R1', path: '/src/app', windowID: 'WIN' },
            { type: WS_CHOOSE_FOLDER_ANSWER_MESSAGE, requestID: 'R2', path: null, windowID: 'WIN' },
            { type: WS_CHOOSE_FOLDER_RESULT_MESSAGE, requestID: 'R1', path: '/src/app', windowID: 'WIN' },
            { type: WS_CHOOSE_FOLDER_RESULT_MESSAGE, requestID: 'R2', path: null }
        ];
        for (const message of messages) expect(JSON.parse(JSON.stringify(message))).toEqual(message);
    });

    it('round-trips the dropped-files answer and result, a failure included (#288)', () => {
        expect(RESOLVE_DROPPED_FILES_ACTION).toBe('resolve-dropped-files');
        expect(RESOLVE_DROPPED_FILES_CAPABILITY).toBe('resolve-dropped-files');
        expect(WS_DROPPED_FILES_ANSWER_MESSAGE).toBe('dropped-files-answer');
        expect(WS_DROPPED_FILES_RESULT_MESSAGE).toBe('dropped-files-result');
        // The page and the shell both name this global; renaming it on one side only would make
        // every drop resolve to nothing.
        expect(DROPPED_FILES_STASH).toBe('__kelpiDroppedFiles');
        // No person in the loop, so seconds rather than the folder panel's minutes.
        expect(DROPPED_FILES_TIMEOUT_MS).toBeLessThan(CHOOSE_FOLDER_TIMEOUT_MS);
        expect(MAX_DROPPED_FILES).toBeGreaterThan(0);
        const messages: (WsClientMessage | WsServerMessage)[] = [
            { type: WS_DROPPED_FILES_ANSWER_MESSAGE, requestID: 'R1', paths: ['/a b.png', '/c'], unresolved: 0, windowID: 'WIN' },
            { type: WS_DROPPED_FILES_ANSWER_MESSAGE, requestID: 'R2', paths: [], unresolved: 0, error: 'no debugger', windowID: 'WIN' },
            { type: WS_DROPPED_FILES_RESULT_MESSAGE, requestID: 'R1', paths: ['/a b.png', '/c'], unresolved: 1, windowID: 'WIN' },
            { type: WS_DROPPED_FILES_RESULT_MESSAGE, requestID: 'R2', paths: [], unresolved: 0, error: 'no debugger' }
        ];
        for (const message of messages) expect(JSON.parse(JSON.stringify(message))).toEqual(message);
    });

    it('names the clipboard-files loop, which shares the drop frames (#382)', () => {
        expect(RESOLVE_CLIPBOARD_FILES_ACTION).toBe('resolve-clipboard-files');
        expect(RESOLVE_CLIPBOARD_FILES_CAPABILITY).toBe('resolve-clipboard-files');
        // A local read answered in milliseconds: well inside a drop's bound, since a path typed
        // long after ⌘V would land in whatever the user typed since.
        expect(CLIPBOARD_FILES_TIMEOUT_MS).toBeLessThan(DROPPED_FILES_TIMEOUT_MS);
    });

    it('pins the role, event and revoke vocabularies the shell codes against', () => {
        expect([...WS_HOST_ROLES]).toEqual(['web-pane']);
        expect([...WS_HOST_EVENTS]).toEqual(['console', 'page-state', 'inspect', 'tab-closed']);
        expect([...WS_HOST_REVOKE_REASONS]).toEqual(['superseded', 'unregistered', 'shutdown']);
    });

    it('round-trips the embedded-view geometry report and the reveal pair', () => {
        const messages: (WsClientMessage | WsServerMessage)[] = [
            {
                type: 'web-geometry-report',
                paneID: 'P',
                tabID: 'T',
                rect: { x: 12, y: 40, w: 800, h: 600 },
                visible: true,
                devicePixelRatio: 2,
                shellWindowID: 'WIN'
            },
            // The hide report is the same message with `visible:false` — no separate verb, so a
            // host that only ever sees this one message can still return the view to its holder.
            {
                type: 'web-geometry-report',
                paneID: 'P',
                rect: { x: 0, y: 0, w: 0, h: 0 },
                visible: false,
                devicePixelRatio: 1
            },
            { type: 'reveal-request', workspaceID: 'W', paneID: 'P', windowID: 'WIN' },
            { type: 'reveal-pane', workspaceID: 'W', paneID: 'P', windowID: 'WIN' }
        ];
        for (const message of messages) expect(JSON.parse(JSON.stringify(message))).toEqual(message);
    });

    it('pairs a shell window with its host connection through windowID', () => {
        const hello: WsClientMessage = {
            type: 'hello',
            protocolVersion: WS_PROTOCOL_VERSION,
            token: 'tok',
            client: {
                kind: 'electron',
                name: 'kelpi-shell',
                capabilities: ['web-pane-host'],
                windowID: 'WIN'
            }
        };
        const register: WsClientMessage = {
            type: 'host-register',
            role: 'web-pane',
            name: 'kelpi-shell',
            windowID: 'WIN'
        };
        expect(JSON.parse(JSON.stringify(hello))).toEqual(hello);
        expect(JSON.parse(JSON.stringify(register))).toEqual(register);
    });

    it('lets a client claim the host role in its hello capabilities', () => {
        const hello: WsClientMessage = {
            type: 'hello',
            protocolVersion: WS_PROTOCOL_VERSION,
            token: 'tok',
            client: { kind: 'electron', name: 'kelpi-shell', capabilities: ['web-pane-host'] }
        };
        expect(JSON.parse(JSON.stringify(hello))).toEqual(hello);
    });
});

describe('paneTranscriptFromWire (phase 2 Chat)', () => {
    it('reads a known agent, and anything else (an older daemon sends no key) as null', () => {
        expect(paneTranscriptFromWire({ transcript: 'claude' })).toBe('claude');
        expect(paneTranscriptFromWire({ transcript: 'codex' })).toBe('codex');
        expect(paneTranscriptFromWire({ transcript: null })).toBeNull();
        expect(paneTranscriptFromWire({})).toBeNull();
        expect(paneTranscriptFromWire({ transcript: '/Users/me/.claude/projects/-w/s.jsonl' })).toBeNull();
        expect(paneTranscriptFromWire(null)).toBeNull();
    });
});
