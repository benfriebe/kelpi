/**
 * "When an agent finishes": the phone's own choice of whether a finished turn alerts (DESIGN.md
 * D5, off unless turned on). A phone-local preference: no host is told, every host still pushes
 * the finished turn, and the service worker shows it quietly when this is off (`pwa/sw-state.ts`
 * says why quietly and not at all).
 *
 * Remembered in `localStorage` for the page, beside `kelpi.push.enabled`, and mirrored into cache
 * storage for the worker, which has no `localStorage` (`pwa/push-state.ts`). The mirror is written
 * on every change and again whenever Settings opens, so a cache the browser evicted heals the next
 * time the person looks.
 */

import { useCallback, useEffect, useState } from 'react';

import { defaultStorage, type StorageLike } from '../../app/config';
import { defaultPushStateStore, writePushPrefs, type PushStateStore } from '../../pwa/push-state';

export const PUSH_FINISHED_KEY = 'kelpi.push.finished';

export function readFinishedAlerts(storage: StorageLike | null): boolean {
    try {
        return storage?.getItem(PUSH_FINISHED_KEY) === '1';
    } catch {
        return false;
    }
}

/** The choice and its setter. `storage` and `store` are test seams; the app uses the page's. */
export function useFinishedAlerts(storage?: StorageLike | null, store?: PushStateStore | null): readonly [boolean, (on: boolean) => void] {
    const held = storage === undefined ? defaultStorage() : storage;
    const [on, setOn] = useState(() => readFinishedAlerts(held));

    useEffect(() => {
        void writePushPrefs({ finished: on }, store === undefined ? defaultPushStateStore() : store);
    }, [on, store]);

    const set = useCallback(
        (next: boolean): void => {
            try {
                if (next) held?.setItem(PUSH_FINISHED_KEY, '1');
                else held?.removeItem(PUSH_FINISHED_KEY);
            } catch {
                // Kept for this page's life.
            }
            setOn(next);
        },
        [held]
    );

    return [on, set] as const;
}
