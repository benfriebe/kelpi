/**
 * Which groups are folded on the Workspaces root, remembered on THIS phone (DESIGN.md §3.3).
 *
 * The daemon keeps a group's fold too, and the desktop's sidebar draws it. A phone that sent
 * `set-group-collapsed` would fold the desktop's sidebar under the person sitting at it, for a
 * choice made about a 390 pt screen. So the phone keeps its own: a group the phone has never
 * folded or opened starts as the daemon has it (the person's existing choice), and from the first
 * tap on its header the phone's choice wins, here only.
 */

import { useCallback, useState } from 'react';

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

export function useGroupFolds(storage: StorageLike | null | undefined): GroupFolds {
    const store = storage === undefined ? defaultStorage() : storage;
    const [folds, setFolds] = useState<Folds>(() => readFolds(store));
    const isCollapsed = useCallback((hostKey: string, groupID: string, daemonCollapsed: boolean): boolean => folds[foldKey(hostKey, groupID)] ?? daemonCollapsed, [folds]);
    const toggle = useCallback(
        (hostKey: string, groupID: string, daemonCollapsed: boolean): void => {
            setFolds((current) => {
                const key = foldKey(hostKey, groupID);
                const next = { ...current, [key]: !(current[key] ?? daemonCollapsed) };
                writeFolds(store, next);
                return next;
            });
        },
        [store]
    );
    return { isCollapsed, toggle };
}
