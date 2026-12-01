/**
 * A host for the New and Search sheets' tests: a real client store holding a daemon state built
 * with the daemon's own reducer (groups, repositories, tabs, nesting all as the daemon makes them),
 * and commands that record what was sent and answer from a table, or hold a reply until the test
 * releases it. No socket.
 */

import { DEFAULT_WS_SETTINGS } from '@kelpi/protocol';
import { createStore as createDaemonStore, emptyDaemonState } from '@kelpi/daemon/store';

import { createKelpiStore, type KelpiRuntime } from '../../state';
import type { PhoneHostKind, PhoneHostModel } from '../model';

type DaemonStore = ReturnType<typeof createDaemonStore>;

export interface FakeCall {
    readonly command: string;
    readonly input: unknown;
}

export interface FakeCreateHost {
    readonly host: PhoneHostModel;
    readonly daemon: DaemonStore;
    readonly calls: FakeCall[];
    /** The commands sent so far, by name. */
    sent(command: string): readonly unknown[];
    /** Answer every later `command` with `reply` (a function computes it from the input). */
    answer(command: string, reply: unknown): void;
    /** Hold `command`'s replies until `release` is called with what to answer. */
    hold(command: string): { release(reply: unknown): void };
    /** Push the daemon store's state into the client mirror again (after a test dispatches). */
    sync(): void;
    /** A frame on the host's connection, as the socket would emit it. */
    emit(message: Record<string, unknown>): void;
}

export const NOW = 1_755_500_000_000;

export function fakeCreateHost(options: {
    readonly key: string;
    readonly name?: string;
    readonly kind?: PhoneHostKind;
    readonly build: (daemon: DaemonStore) => void;
    readonly settings?: Partial<(typeof DEFAULT_WS_SETTINGS)['general']>;
    /** The config's `profile` names, as the settings snapshot carries them. */
    readonly profiles?: readonly string[];
    readonly connected?: boolean;
}): FakeCreateHost {
    const daemon = createDaemonStore(emptyDaemonState('/Users/test'));
    options.build(daemon);
    const store = createKelpiStore();
    let seq = 0;
    const sync = (): void => {
        seq += 1;
        store.getState().applySnapshot(seq, daemon.getState() as never);
    };
    sync();
    store.getState().setConnectionStatus(options.connected === false ? 'reconnecting' : 'connected');
    store.getState().applySettings({
        ...DEFAULT_WS_SETTINGS,
        profiles: (options.profiles ?? []).map((name) => ({ name, env: { CLAUDE_CONFIG_DIR: `~/.${name}` } })),
        general: { ...DEFAULT_WS_SETTINGS.general, ...(options.settings ?? {}) }
    });

    const calls: FakeCall[] = [];
    const replies = new Map<string, unknown>();
    const held = new Map<string, ((reply: unknown) => void)[]>();
    const listeners = new Set<(message: Record<string, unknown>) => void>();
    const reply = (command: string, input: unknown): Promise<unknown> => {
        calls.push({ command, input });
        const waiting = held.get(command);
        if (waiting !== undefined) return new Promise((resolve) => waiting.push(resolve));
        const value = replies.get(command);
        return Promise.resolve(typeof value === 'function' ? (value as (input: unknown) => unknown)(input) : (value ?? { ok: true }));
    };
    const registry = (): unknown => ({
        ok: true,
        repos: daemon.getState().repos.map((repo) => ({ id: repo.id, name: repo.name, path: repo.path, worktree_base: '/Users/test/worktrees' }))
    });
    replies.set('listRepos', registry);
    const commands = {
        listRepos: () => reply('listRepos', null),
        prefetchRepo: (repoID: string) => reply('prefetchRepo', repoID),
        createWorkspace: (input: unknown) => reply('createWorkspace', input),
        addRepoAssociation: (input: unknown) => reply('addRepoAssociation', input),
        createPane: (input: unknown) => reply('createPane', input),
        capturePane: (input: unknown) => reply('capturePane', input),
        sendText: (input: unknown) => reply('sendText', input),
        sendKey: (input: unknown) => reply('sendKey', input),
        createScratchpad: (input: unknown) => reply('createScratchpad', input),
        raw: (input: Record<string, unknown>) => reply(`raw:${String(input['command'])}`, input)
    };
    const runtime = {
        store,
        commands,
        connection: {
            on: (_event: string, listener: (message: Record<string, unknown>) => void) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            }
        },
        connect: () => undefined,
        focusPane: () => undefined
    };
    const kind: PhoneHostKind = options.kind ?? (options.key === 'origin' ? 'origin' : 'phone');
    return {
        host: { key: options.key, name: options.name ?? options.key, kind, runtime: runtime as unknown as KelpiRuntime, removable: kind === 'phone' },
        daemon,
        calls,
        sent: (command) => calls.filter((call) => call.command === command).map((call) => call.input),
        answer: (command, value) => {
            replies.set(command, value);
        },
        hold: (command) => {
            const waiting: ((reply: unknown) => void)[] = [];
            held.set(command, waiting);
            return {
                release: (value) => {
                    held.delete(command);
                    for (const resolve of waiting.splice(0)) resolve(value);
                }
            };
        },
        sync,
        emit: (message) => {
            for (const listener of [...listeners]) listener(message);
        }
    };
}

/** A storage the memory modules can write, with what they wrote readable. */
export function memoryStorage(initial: Record<string, string> = {}): { map: Map<string, string>; getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void } {
    const map = new Map(Object.entries(initial));
    return {
        map,
        getItem: (key) => map.get(key) ?? null,
        setItem: (key, value) => {
            map.set(key, value);
        },
        removeItem: (key) => {
            map.delete(key);
        }
    };
}
