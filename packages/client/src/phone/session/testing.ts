/**
 * A host for the session components' tests: a real `KelpiRuntime` over the fake socket, holding
 * one workspace with one terminal pane, whose commands a test answers.
 *
 * The same construction as `PhoneRemoteWorkspace.test.tsx` (the runtime is the real one, only the
 * socket is fake), packaged so each test says what the daemon answers and reads what was asked,
 * without re-deriving the frame format. A command a test leaves unanswered hangs, as one would
 * over a dead link, so a test can hold a send in flight.
 */

import { act } from '@testing-library/react';
import { createStore as createDaemonStore, emptyDaemonState } from '@kelpi/daemon/store';
import type { JsonObject } from '@kelpi/protocol';

import { completeHandshake, createFakeSocketFactory, type FakeWebSocket } from '../../connection/testing';
import { createKelpiRuntime, createKelpiStore, type KelpiRuntime } from '../../state';

export const SESSION_WORKSPACE = 'AAAAAAAA-0000-0000-0000-00000000C001';
export const SESSION_PANE = 'BBBBBBBB-0000-0000-0000-00000000C001';

export interface SessionPaneFields {
    readonly status?: 'idle' | 'running' | 'waitingForInput';
    readonly agentKind?: 'claude' | 'codex' | null;
}

/**
 * What a test answers a command with: a reply, a promise of one (answered when it resolves, so a
 * test can hold a command and let it go), or `hang` (never answered, like a dead link).
 */
export type SessionAnswer = Record<string, unknown> | Promise<Record<string, unknown>> | 'hang';

export interface SessionHost {
    readonly runtime: KelpiRuntime;
    readonly socket: FakeWebSocket;
    /** Every command payload sent, in order; filtered by name when given. */
    commands(name?: string): JsonObject[];
    /** How the daemon answers from now on. The default answers `{ok:true}` to everything. */
    answer(handler: (payload: JsonObject) => SessionAnswer): void;
    /** Change the pane's status or agent, as a daemon snapshot would. */
    setPane(fields: SessionPaneFields): void;
    dispose(): void;
}

export function createSessionHost(fields: SessionPaneFields = {}): SessionHost {
    const daemon = createDaemonStore(emptyDaemonState('/tmp'));
    daemon.dispatch({ type: 'create-workspace', id: SESSION_WORKSPACE, paneID: SESSION_PANE, name: 'api', color: 'blue', now: 1 });
    let pane: SessionPaneFields = { status: 'idle', agentKind: null, ...fields };
    let seq = 0;
    const snapshot = (): JsonObject => {
        const state = JSON.parse(JSON.stringify(daemon.getState())) as { workspaces: { panes: Record<string, unknown>[] }[] };
        for (const workspace of state.workspaces) {
            for (const entry of workspace.panes) {
                if (entry['id'] === SESSION_PANE) Object.assign(entry, pane);
            }
        }
        return state as unknown as JsonObject;
    };

    const sockets = createFakeSocketFactory();
    const runtime = createKelpiRuntime({ store: createKelpiStore(), url: `ws://${crypto.randomUUID()}.test/ws`, socketFactory: sockets.factory, notifications: null });
    runtime.connect();
    completeHandshake(sockets.last(), { state: snapshot() });
    const socket = sockets.last();

    let handler: (payload: JsonObject) => SessionAnswer = () => ({ ok: true });
    const send = socket.send.bind(socket);
    socket.send = (data) => {
        send(data);
        if (typeof data !== 'string') return;
        const frame = JSON.parse(data) as { type: string; id: string; payload: JsonObject };
        if (frame.type !== 'command') return;
        const reply = handler(frame.payload);
        if (reply === 'hang') return;
        if (reply instanceof Promise) {
            void reply.then((value) => socket.emit({ type: 'command-reply', id: frame.id, reply: value }));
            return;
        }
        queueMicrotask(() => socket.emit({ type: 'command-reply', id: frame.id, reply }));
    };

    return {
        runtime,
        socket,
        commands: (name) =>
            socket
                .messages()
                .filter((message) => message['type'] === 'command')
                .map((message) => message['payload'] as JsonObject)
                .filter((payload) => name === undefined || payload['command'] === name),
        answer: (next) => {
            handler = next;
        },
        setPane: (next) => {
            pane = { ...pane, ...next };
            seq += 1;
            act(() => runtime.store.getState().applySnapshot(seq, snapshot()));
        },
        dispose: () => runtime.dispose()
    };
}

/** A `localStorage` stand-in that a test can inspect and make fail. */
export function createMemoryStorage(): {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
    data: Map<string, string>;
    failWrites: boolean;
} {
    const data = new Map<string, string>();
    const storage = {
        data,
        failWrites: false,
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => {
            if (storage.failWrites) throw new Error('QuotaExceededError');
            data.set(key, value);
        },
        removeItem: (key: string) => {
            data.delete(key);
        }
    };
    return storage;
}
