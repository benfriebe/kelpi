/**
 * Recent places: the last workspaces the phone opened, newest first, at most eight, remembered on
 * the phone (DESIGN.md §3.6: Search's empty query shows "recent places").
 *
 * **An owner-directed divergence from the shipped Swift app**, like every phone rule in this
 * program (there is no Swift phone UI; `chrome/form-factor.ts` says so once for all of it).
 *
 * One entry per workspace (opening it again moves it to the front), with the pane last shown in
 * it, so a recent place opens on the pane the person left. The names are kept too, as they were
 * when the place was last seen, so a place on a host that is offline still reads as words rather
 * than an id; a place whose workspace has gone from a host that answers, or whose host the phone
 * no longer knows, is left out when shown (`search-model.ts`).
 *
 * It lives in `localStorage` (`kelpi.phone.recent`) through the same storage seam as the host
 * list and the last place (`place.ts`), because a recent place NAMES a host in that list. It is a
 * convenience: a blocked or corrupt store reads as no recents and a failed write is dropped.
 */

import { useEffect } from 'react';

import { defaultStorage, type StorageLike } from '../../app/config';

export const PHONE_RECENT_KEY = 'kelpi.phone.recent';

/** How many places are kept. */
export const PHONE_RECENT_MAX = 8;

export interface PhoneRecentPlace {
    /** A host key from `phone/model.ts`. */
    readonly host: string;
    readonly workspaceID: string;
    /** The pane last shown there, or null. */
    readonly paneID: string | null;
    /** The workspace's name and the pane's title when it was last seen, for an offline host. */
    readonly workspaceName: string;
    readonly paneTitle: string | null;
    /** Epoch ms of the last visit. */
    readonly at: number;
}

function isRecentPlace(value: unknown): value is PhoneRecentPlace {
    if (typeof value !== 'object' || value === null) return false;
    const record = value as Record<string, unknown>;
    return (
        typeof record['host'] === 'string' &&
        record['host'].length > 0 &&
        typeof record['workspaceID'] === 'string' &&
        record['workspaceID'].length > 0 &&
        (record['paneID'] === null || typeof record['paneID'] === 'string') &&
        typeof record['workspaceName'] === 'string' &&
        (record['paneTitle'] === null || typeof record['paneTitle'] === 'string') &&
        typeof record['at'] === 'number'
    );
}

/** The remembered places, newest first; empty when none, or when the store is blocked or corrupt. */
export function readRecentPlaces(storage: StorageLike | null = defaultStorage()): readonly PhoneRecentPlace[] {
    try {
        const raw = storage?.getItem(PHONE_RECENT_KEY);
        if (raw === null || raw === undefined || raw.length === 0) return [];
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(isRecentPlace).slice(0, PHONE_RECENT_MAX);
    } catch {
        return [];
    }
}

function writeRecentPlaces(places: readonly PhoneRecentPlace[], storage: StorageLike | null): void {
    try {
        storage?.setItem(PHONE_RECENT_KEY, JSON.stringify(places.slice(0, PHONE_RECENT_MAX)));
    } catch {
        // Convenience only.
    }
}

/** `places` with `place` at the front, its workspace's older entry dropped, cut to the cap. */
export function withRecentPlace(places: readonly PhoneRecentPlace[], place: PhoneRecentPlace): readonly PhoneRecentPlace[] {
    const rest = places.filter((entry) => !(entry.host === place.host && entry.workspaceID === place.workspaceID));
    return [place, ...rest].slice(0, PHONE_RECENT_MAX);
}

/** Remember a visit: the place moves to the front. */
export function rememberRecentPlace(place: PhoneRecentPlace, storage: StorageLike | null = defaultStorage()): void {
    const places = readRecentPlaces(storage);
    const first = places[0];
    // The same visit again (a re-render, a status change) writes nothing.
    if (
        first !== undefined &&
        first.host === place.host &&
        first.workspaceID === place.workspaceID &&
        first.paneID === place.paneID &&
        first.workspaceName === place.workspaceName &&
        first.paneTitle === place.paneTitle
    ) {
        return;
    }
    writeRecentPlaces(withRecentPlace(places, place), storage);
}

/** The place a session shows now, for `useRememberRecentPlace`; null on a root. */
export interface PhoneRecentVisit {
    readonly host: string;
    readonly workspaceID: string;
    readonly paneID: string | null;
    readonly workspaceName: string;
    readonly paneTitle: string | null;
}

/**
 * Remember each place a session shows, as it is shown (the shell calls this once with what is on
 * screen). Written when the workspace, the pane or their names change, never on a root.
 */
export function useRememberRecentPlace(visit: PhoneRecentVisit | null, storage: StorageLike | null | undefined): void {
    const host = visit?.host ?? null;
    const workspaceID = visit?.workspaceID ?? null;
    const paneID = visit?.paneID ?? null;
    const workspaceName = visit?.workspaceName ?? null;
    const paneTitle = visit?.paneTitle ?? null;
    useEffect(() => {
        if (host === null || workspaceID === null || workspaceName === null) return;
        rememberRecentPlace({ host, workspaceID, paneID, workspaceName, paneTitle, at: Date.now() }, storage === undefined ? defaultStorage() : storage);
    }, [host, workspaceID, paneID, workspaceName, paneTitle, storage]);
}
