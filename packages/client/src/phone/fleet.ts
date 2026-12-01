/**
 * Every host the phone can show, read as ONE value: each host's connection, whether its snapshot
 * has landed, and its workspaces.
 *
 * The Inbox, the Workspaces root, the switcher and Next all answer questions ACROSS hosts
 * ("what is waiting anywhere", "how many workspaces on each"), and each host is its own zustand
 * mirror. Subscribing per host inside each component would mean a component per host just to call
 * `useStore`, so this hook subscribes to all of them at once and hands back one array.
 *
 * That array changes identity only when something the phone DRAWS from it changes, and that is
 * the point of the {@link fleetDigest}: a host's store moves on every delta, and an agent that
 * animates its terminal title sends one a second, but a title is not on the Inbox, on Next or in
 * the switcher's host rows. Rebuilding the shell (and with it the pane on screen) for every frame of
 * some other host's spinner would cost more than the whole feature, so a reading keeps its old
 * workspaces until the digest says a workspace, a pane, a status, a name or a mute has changed.
 *
 * It writes nothing and asks no daemon for anything.
 */

import { useCallback, useRef, useSyncExternalStore } from 'react';

import type { WorkspaceState } from '@kelpi/daemon/store';

import type { ConnectionStatus } from '../connection';
import { isVersionMismatch } from '../state/bridge';
import type { PhoneHostModel } from './model';
import { agentTaskTitle } from './naming';

export interface PhoneHostReading {
    readonly host: PhoneHostModel;
    readonly connection: ConnectionStatus;
    /** Refused for running another Kelpi version (`isVersionMismatch`): only updating fixes it. */
    readonly otherVersion: boolean;
    /** False until the host's first snapshot: its zero workspaces are "not heard from yet". */
    readonly known: boolean;
    readonly workspaces: readonly WorkspaceState[];
    /**
     * When this page saw the host drop (epoch ms), while it is not connected; null while it is, and
     * for a host this page has never reached. Its `workspaces` are then the mirror as of that
     * moment, which is what "offline since 14:02" and the dimmed rows under it say.
     */
    readonly offlineSince: number | null;
}

/**
 * What the phone's cross-host surfaces read off a host's workspaces, as one string: every
 * workspace's id, name, colour, icon, mute and nesting, and every pane's id, type, status, agent,
 * label, branch, run start and background work, and an agent's TASK (its title with the spinner
 * taken off, `naming.ts`), which the Inbox's Working rows show. Not raw titles, directories or
 * layouts: an agent animates its title several times a second, and only the workspace on screen
 * shows those, through its own subscription.
 */
export function fleetDigest(workspaces: readonly WorkspaceState[]): string {
    const parts: string[] = [];
    for (const workspace of workspaces) {
        parts.push(
            `${workspace.id}|${workspace.name}|${workspace.color}|${JSON.stringify(workspace.icon)}|${String(workspace.muted)}|${(workspace.childOrder ?? []).join(',')}|${String(workspace.childrenCollapsed ?? false)}`
        );
        for (const pane of workspace.panes) {
            const task = agentTaskTitle(pane.title, pane.agentKind, pane.workingDirectory, '') ?? '';
            parts.push(
                `.${pane.id}|${pane.type}|${pane.status}|${pane.agentKind ?? ''}|${pane.label ?? ''}|${String(pane.backgroundTaskCount)}|${pane.gitBranch ?? ''}|${String(pane.agentStartedAt ?? '')}|${task}`
            );
        }
    }
    return parts.join('\n');
}

interface CachedReading {
    readonly reading: PhoneHostReading;
    readonly digest: string;
    readonly source: readonly WorkspaceState[];
}

export function readHost(host: PhoneHostModel, offlineSince: number | null = null): PhoneHostReading {
    const state = host.runtime.store.getState();
    const connection = state.ui.connection;
    return {
        host,
        connection,
        otherVersion: isVersionMismatch(state.ui),
        known: state.daemon.hasSnapshot,
        workspaces: state.daemon.state.workspaces,
        offlineSince: connection === 'connected' ? null : offlineSince
    };
}

/**
 * When a host went offline, from what it was before: the moment a connected host drops, kept for
 * as long as it stays down (a reconnect cycling through `connecting` and `reconnecting` is still
 * the same outage), and nothing for a host this page never reached.
 */
export function offlineSinceAfter(before: PhoneHostReading | undefined, connection: ConnectionStatus, now: number): number | null {
    if (connection === 'connected') return null;
    if (before === undefined) return null;
    if (before.connection === 'connected') return now;
    return before.offlineSince;
}

/** All hosts, in the order given, re-read when any host's store moves and changed only when it matters. */
export function usePhoneFleet(hosts: readonly PhoneHostModel[]): readonly PhoneHostReading[] {
    const cache = useRef<{ readonly hosts: readonly PhoneHostModel[]; readonly readings: readonly CachedReading[]; readonly value: readonly PhoneHostReading[] } | null>(null);

    const subscribe = useCallback(
        (onChange: () => void): (() => void) => {
            const stops = hosts.map((host) => host.runtime.store.subscribe(onChange));
            return () => {
                for (const stop of stops) stop();
            };
        },
        [hosts]
    );

    const snapshot = useCallback((): readonly PhoneHostReading[] => {
        const previous = cache.current?.hosts === hosts ? cache.current : null;
        // An outage outlives a change to the host list (a host added or renamed): looked up by key.
        const lastByKey = new Map((cache.current?.readings ?? []).map((entry) => [entry.reading.host.key, entry.reading]));
        let changed = previous === null;
        const readings = hosts.map((host, index): CachedReading => {
            const before = previous?.readings[index];
            const connection = host.runtime.store.getState().ui.connection;
            const fresh = readHost(host, offlineSinceAfter(before?.reading ?? lastByKey.get(host.key), connection, Date.now()));
            const same = (reading: PhoneHostReading): boolean =>
                reading.connection === fresh.connection &&
                reading.known === fresh.known &&
                reading.otherVersion === fresh.otherVersion &&
                reading.offlineSince === fresh.offlineSince;
            if (before !== undefined && before.source === fresh.workspaces && same(before.reading)) {
                return before;
            }
            const digest = before?.source === fresh.workspaces ? before.digest : fleetDigest(fresh.workspaces);
            if (before !== undefined && before.digest === digest && same(before.reading)) {
                // Same picture, newer array: keep the reading the surfaces already drew from.
                return { reading: before.reading, digest, source: fresh.workspaces };
            }
            changed = true;
            return { reading: fresh, digest, source: fresh.workspaces };
        });
        if (!changed && previous !== null) {
            cache.current = { hosts, readings, value: previous.value };
            return previous.value;
        }
        const value = readings.map((entry) => entry.reading);
        cache.current = { hosts, readings, value };
        return value;
    }, [hosts]);

    return useSyncExternalStore(subscribe, snapshot, snapshot);
}
