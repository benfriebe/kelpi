/**
 * Which groups are folded on the Workspaces root, remembered on THIS phone (DESIGN.md §3.3).
 *
 * The daemon keeps a group's fold too, and the desktop's sidebar draws it. A phone that sent
 * `set-group-collapsed` would fold the desktop's sidebar under the person sitting at it, for a
 * choice made about a 390 pt screen. So the phone keeps its own: a group the phone has never
 * folded or opened starts as the daemon has it (the person's existing choice), and from the first
 * tap on its header the phone's choice wins, here only.
 *
 * Device round 1: the switcher sheet draws the same grouped list (`PhoneWorkspaceList.tsx`), and a
 * fold made in either is the other's at once: every reader follows one store.
 */

import { useCallback, useSyncExternalStore } from 'react';

import { defaultStorage, type StorageLike } from '../../app/config';

export const PHONE_GROUP_FOLDS_KEY = 'kelpi.phone.group-folds';

type Folds = Readonly<Record<string, boolean>>;

function foldKey(hostKey: string, groupID: string): string {
    return `${hostKey}/${groupID}`;
}

export function readFolds(storage: StorageLike | null): Folds {
    try {
        const raw = storage?.getItem(PHONE_GROUP_FOLDS_KEY);
        if (raw === null || raw === undefined) return {};
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
        return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'));
    } catch {
        return {};
    }
}

function writeFolds(storage: StorageLike | null, folds: Folds): void {
    try {
        storage?.setItem(PHONE_GROUP_FOLDS_KEY, JSON.stringify(folds));
    } catch {
        // Private mode or a full quota: the fold lasts for this page instead.
    }
}

export interface GroupFolds {
    /** Whether a group is folded here: the phone's choice, else the daemon's. */
    readonly isCollapsed: (hostKey: string, groupID: string, daemonCollapsed: boolean) => boolean;
    readonly toggle: (hostKey: string, groupID: string, daemonCollapsed: boolean) => void;
}

const listeners = new Set<() => void>();
/** This page's folds, used where the store cannot be read or written (a private window). */
let memory: Folds | null = null;

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** The folds as a stable value per change, so `useSyncExternalStore` re-renders only on a change. */
let snapshot: { readonly raw: string | null; readonly folds: Folds } = { raw: null, folds: {} };
function currentFolds(store: StorageLike | null): Folds {
    let raw: string | null = null;
    try {
        raw = store?.getItem(PHONE_GROUP_FOLDS_KEY) ?? null;
    } catch {
        return memory ?? {};
    }
    if (raw === null && memory !== null && store === null) return memory;
    if (raw !== snapshot.raw) snapshot = { raw, folds: readFolds(store) };
    return snapshot.folds;
}

export function useGroupFolds(storage: StorageLike | null | undefined): GroupFolds {
    const store = storage === undefined ? defaultStorage() : storage;
    const folds = useSyncExternalStore(
        subscribe,
        () => currentFolds(store),
        () => currentFolds(store)
    );
    const isCollapsed = useCallback((hostKey: string, groupID: string, daemonCollapsed: boolean): boolean => folds[foldKey(hostKey, groupID)] ?? daemonCollapsed, [folds]);
    const toggle = useCallback(
        (hostKey: string, groupID: string, daemonCollapsed: boolean): void => {
            const current = currentFolds(store);
            const key = foldKey(hostKey, groupID);
            const next = { ...current, [key]: !(current[key] ?? daemonCollapsed) };
            memory = next;
            writeFolds(store, next);
            if (store === null) snapshot = { raw: null, folds: next };
            for (const listener of [...listeners]) listener();
        },
        [store]
    );
    return { isCollapsed, toggle };
}
