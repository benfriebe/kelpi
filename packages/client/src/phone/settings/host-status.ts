/**
 * A host's state in words, for Settings' host rows and the host's sheet (DESIGN.md §3.8;
 * research: agent-clients.md §3.4 item 12, "per-host states with a next step: never paired,
 * offline since 14:02, reconnecting, connected").
 *
 * The daemon keeps no "last seen", so the phone keeps its own: the last moment it saw each host
 * connected, by host key, in `localStorage` (`kelpi.phone.host-seen`). The shell notes it on every
 * change of the fleet, at the moment a host drops, and as the page goes out of sight, so a phone
 * reopened tomorrow still says when it last reached the Mac. A host it has never reached says so.
 *
 * It also notes which hosts have FAILED in this page's life (dropped, or a dial that did not
 * answer), so the first dial after the app opens says "connecting…" rather than "offline since
 * yesterday" for the second it takes.
 */

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import { defaultStorage, type StorageLike } from '../../app/config';
import type { ConnectionStatus } from '../../connection';
import type { PhoneHostReading } from '../fleet';
import type { PhoneHostKind, PhoneHostModel } from '../model';

export const HOST_SEEN_KEY = 'kelpi.phone.host-seen';

/** A drop shorter than this is "reconnecting…", not yet "offline since". */
export const RECONNECTING_GRACE_MS = 60_000;

// ── when each host was last seen ────────────────────────────────────────────────────

let seen: Map<string, number> | null = null;
let seenVersion = 0;
const seenListeners = new Set<() => void>();
/** Hosts that have dropped or failed a dial in this page's life, and not answered since. */
const failed = new Set<string>();

const FAILING: ReadonlySet<ConnectionStatus> = new Set<ConnectionStatus>(['reconnecting', 'closed', 'rejected']);

/** This page has seen the host fail since it last answered. */
export function hostFailedThisPage(hostKey: string): boolean {
    return failed.has(hostKey);
}

function readStored(storage: StorageLike | null): Map<string, number> {
    const stored = new Map<string, number>();
    try {
        const raw = storage?.getItem(HOST_SEEN_KEY);
        const parsed: unknown = raw === null || raw === undefined ? null : JSON.parse(raw);
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
            for (const [key, at] of Object.entries(parsed as Record<string, unknown>)) {
                if (typeof at === 'number' && Number.isFinite(at)) stored.set(key, at);
            }
        }
    } catch {
        // Nothing remembered: every host not reached yet is "never connected".
    }
    return stored;
}

function load(storage: StorageLike | null): Map<string, number> {
    seen ??= readStored(storage);
    return seen;
}

function changed(): void {
    seenVersion += 1;
    for (const listener of [...seenListeners]) listener();
}

/**
 * Note these hosts seen at `at`. Read, changed and written back in one go: what is stored is the
 * truth, so a second tab, or this page's own last moments as a reload replaces it, adds to the
 * record rather than writing an older copy over it.
 */
function noteSeen(storage: StorageLike | null, keys: readonly string[], at: number): void {
    if (keys.length === 0) return;
    const next = readStored(storage);
    for (const [key, value] of load(storage)) if (!next.has(key)) next.set(key, value);
    for (const key of keys) next.set(key, at);
    try {
        storage?.setItem(HOST_SEEN_KEY, JSON.stringify(Object.fromEntries(next)));
    } catch {
        // Remembered for this page's life only.
    }
    seen = next;
    changed();
}

/**
 * Note, from the shell, when each host was last seen connected: now for every connected host,
 * now for a host that has just dropped (it was connected until this moment), and now again for
 * the connected ones as the page goes out of sight.
 */
export function useNoteHostsSeen(fleet: readonly PhoneHostReading[], storage?: StorageLike | null, doc: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'> | null = globalThis.document ?? null): void {
    const held = storage === undefined ? defaultStorage() : storage;
    const before = useRef(new Map<string, ConnectionStatus>());
    const latest = useRef(fleet);
    latest.current = fleet;

    useEffect(() => {
        const keys: string[] = [];
        let failures = false;
        for (const reading of fleet) {
            const key = reading.host.key;
            if (reading.connection === 'connected' || before.current.get(key) === 'connected') keys.push(key);
            before.current.set(key, reading.connection);
            const failing = FAILING.has(reading.connection);
            if (failing !== failed.has(key)) {
                if (failing) failed.add(key);
                else if (reading.connection === 'connected') failed.delete(key);
                else continue;
                failures = true;
            }
        }
        noteSeen(held, keys, Date.now());
        if (failures && keys.length === 0) changed();
    }, [fleet, held]);

    useEffect(() => {
        if (doc === null) return;
        const onHide = (): void => {
            if (doc.visibilityState !== 'hidden') return;
            const connected = latest.current.filter((reading) => reading.connection === 'connected').map((reading) => reading.host.key);
            noteSeen(held, connected, Date.now());
        };
        doc.addEventListener('visibilitychange', onHide);
        return () => doc.removeEventListener('visibilitychange', onHide);
    }, [doc, held]);
}

/** When each host was last seen connected (epoch ms), live. */
export function useHostsSeen(storage?: StorageLike | null): ReadonlyMap<string, number> {
    const held = storage === undefined ? defaultStorage() : storage;
    useSyncExternalStore(
        (listener) => {
            seenListeners.add(listener);
            return () => seenListeners.delete(listener);
        },
        () => seenVersion,
        () => seenVersion
    );
    return load(held);
}

/** Test seam: forget every host. */
export function resetHostsSeen(): void {
    seen = null;
    failed.clear();
    changed();
}

// ── the words ───────────────────────────────────────────────────────────────────────

export type PhoneHostState = 'connected' | 'loading' | 'connecting' | 'reconnecting' | 'offline' | 'never-connected' | 'refused' | 'other-version';

export type HostReadingFacts = Pick<PhoneHostReading, 'connection' | 'known' | 'otherVersion'>;

/**
 * `failedThisPage`: this page has seen the host drop or fail a dial since it last answered. A
 * first dial that has not failed yet is "connecting…", whatever was remembered.
 */
export function hostState(reading: HostReadingFacts, seenAt: number | undefined, now: number, failedThisPage = true): PhoneHostState {
    if (reading.connection === 'connected') return reading.known ? 'connected' : 'loading';
    if (reading.otherVersion) return 'other-version';
    if (reading.connection === 'rejected') return 'refused';
    if (reading.connection === 'connecting' && !failedThisPage) return 'connecting';
    if (seenAt === undefined) return reading.connection === 'connecting' ? 'connecting' : 'never-connected';
    const dialling = reading.connection === 'connecting' || reading.connection === 'reconnecting';
    return dialling && now - seenAt < RECONNECTING_GRACE_MS ? 'reconnecting' : 'offline';
}

/** Retry: for a host that is neither reachable nor already being dialled this moment. */
export function hostCanRetry(reading: Pick<PhoneHostReading, 'connection'>): boolean {
    return reading.connection !== 'connected' && reading.connection !== 'connecting';
}

function pad(value: number): string {
    return String(value).padStart(2, '0');
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "14:02" today, "29 Nov" before (the prototype's clock, on the phone's own time zone). */
export function seenClock(at: number, now: number): string {
    const then = new Date(at);
    const today = new Date(now);
    const sameDay = then.getFullYear() === today.getFullYear() && then.getMonth() === today.getMonth() && then.getDate() === today.getDate();
    return sameDay ? `${pad(then.getHours())}:${pad(then.getMinutes())}` : `${String(then.getDate())} ${MONTHS[then.getMonth()] ?? ''}`;
}

function plural(count: number, one: string): string {
    return `${String(count)} ${one}${count === 1 ? '' : 's'}`;
}

/** The line under a host's name: what it holds when it answers, what to expect when it does not. */
export function hostStatusLine(state: PhoneHostState, facts: { readonly workspaces: number; readonly waiting: number; readonly seenAt: number | undefined; readonly now: number }): string {
    switch (state) {
        case 'connected':
            return [plural(facts.workspaces, 'workspace'), facts.waiting > 0 ? `${String(facts.waiting)} waiting` : null].filter((part) => part !== null).join(' · ');
        case 'loading':
            return 'connected, loading…';
        case 'connecting':
            return 'connecting…';
        case 'reconnecting':
            return 'reconnecting…';
        case 'offline':
            return facts.seenAt === undefined ? 'offline' : `offline since ${seenClock(facts.seenAt, facts.now)}`;
        case 'never-connected':
            return 'never connected';
        case 'refused':
            return 'refused this phone: pair it again';
        case 'other-version':
            return 'different Kelpi version: update both';
    }
}

/** What kind of host it is, in a sentence for its sheet. */
export function hostKindWords(kind: PhoneHostKind, originName: string): string {
    switch (kind) {
        case 'origin':
            return 'The Mac this app was opened from';
        case 'configured':
            return `A remote host in ${originName}'s settings`;
        case 'phone':
            return 'Added on this phone';
    }
}

/**
 * A pairing URL as an address to show and copy: the token is the phone's credential for that
 * host and stays out of both. Null for text that is not a URL.
 */
export function hostAddress(url: string): string | null {
    try {
        const parsed = new URL(url);
        parsed.searchParams.delete('token');
        parsed.hash = '';
        return parsed.pathname === '/' && parsed.search === '' ? parsed.origin : parsed.toString();
    } catch {
        return null;
    }
}

// ── each host's Kelpi version ───────────────────────────────────────────────────────

/**
 * Each host's Kelpi version, as its welcome said (`daemon.info.version`), by host key; a host not
 * heard from yet is absent. Live: a host that connects later fills in.
 */
export function useHostVersions(hosts: readonly PhoneHostModel[]): ReadonlyMap<string, string> {
    const subscribe = useCallback(
        (onChange: () => void): (() => void) => {
            const stops = hosts.map((host) => host.runtime.store.subscribe(onChange));
            return () => {
                for (const stop of stops) stop();
            };
        },
        [hosts]
    );
    const snapshot = useCallback(
        (): string => JSON.stringify(hosts.map((host) => [host.key, host.runtime.store.getState().daemon.info?.version ?? null])),
        [hosts]
    );
    const text = useSyncExternalStore(subscribe, snapshot, snapshot);
    return useMemo(() => {
        const versions = new Map<string, string>();
        for (const [key, version] of JSON.parse(text) as [string, string | null][]) if (version !== null && version.length > 0) versions.set(key, version);
        return versions;
    }, [text]);
}
