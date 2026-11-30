/**
 * The Home Screen app badge: the number on Kelpi's icon is what the Inbox's badge says waits
 * (the phone rebuild's task B5; research: ergonomics-and-pwa.md §6.9).
 *
 * The Badging API (`navigator.setAppBadge`, `clearAppBadge`) exists in an installed web app on iOS
 * and iPadOS 16.4+, where the number shows once notifications are allowed; Android has none (its
 * launcher dots the icon for unread notifications instead). So everything here is feature-checked
 * and a phone without it does nothing at all, not even the bookkeeping.
 *
 * Two writers, one number:
 *
 *   - **the page**, while it is on screen: the badge follows the attention model on every change
 *     (`badgeItems`: Needs you, the same list the bottom bar's Inbox badge counts), cleared at zero;
 *   - **the service worker**, while Kelpi is closed: a push for a pane not counted yet adds one
 *     (`pwa/sw-state.ts` says why it can only count up).
 *
 * They agree through one record in cache storage: the panes counted, as the attention model's item
 * keys (`host/paneID`). The page writes the list it set the badge from; the worker adds to it; the
 * page, back on screen, reads it again and replaces each host's part with what that host says now.
 * A host the page cannot read yet (still dialling, asleep) keeps its part, because a host that is
 * not connected says nothing about what waits there (`attention.ts`), and that is not "nothing".
 */

import { useEffect, useMemo, useRef, useState } from 'react';

import { defaultPushStateStore, readBadgeKeys, writeBadgeKeys, type PushStateStore } from '../pwa/push-state';
import type { PhoneAttention, PhoneAttentionItem } from './attention';
import type { PhoneHostReading } from './fleet';
import { ORIGIN_HOST_KEY } from './model';
import type { DocumentLike } from './push-hosts';

export interface AppBadgeNavigator {
    setAppBadge?: ((count?: number) => Promise<void>) | undefined;
    clearAppBadge?: (() => Promise<void>) | undefined;
}

export function appBadgeSupported(nav: AppBadgeNavigator | null | undefined): nav is AppBadgeNavigator {
    return nav !== null && nav !== undefined && typeof nav.setAppBadge === 'function';
}

/** Show `count` on the icon, or clear it at zero. Never throws; nothing at all without the API. */
export async function applyAppBadge(nav: AppBadgeNavigator | null | undefined, count: number): Promise<void> {
    if (!appBadgeSupported(nav)) return;
    try {
        if (count > 0) await nav.setAppBadge?.(count);
        else if (typeof nav.clearAppBadge === 'function') await nav.clearAppBadge();
        else await nav.setAppBadge?.(0);
    } catch {
        // Refused (not installed, no permission yet): the next change tries again.
    }
}

/**
 * What the badge counts: the Inbox's Needs you (permissions, questions and errors), the very list
 * the bottom bar's Inbox badge counts. A finished turn is not a summons, so it is not counted, and
 * a wait whose kind is still being read joins the count once it is known. One place, so the icon
 * and the app cannot disagree; the worker's `BADGE_PUSH_KINDS` is its other half.
 */
export function badgeItems(attention: PhoneAttention): readonly PhoneAttentionItem[] {
    return attention.needsYou;
}

/** The host part of an item key (`host/paneID`; a pane id has no `/`). */
export function badgeKeyHost(key: string): string {
    const at = key.lastIndexOf('/');
    return at < 0 ? key : key.slice(0, at);
}

export interface BadgeHost {
    readonly key: string;
    /** Connected with its snapshot in: what it says waits is the truth now. */
    readonly live: boolean;
}

/**
 * The panes the badge counts now. A live host counts exactly what waits there; any other host the
 * phone has keeps what was counted for it before. A key whose host is not on the phone any more is
 * dropped, but only once the list is `complete` (the origin has answered, so its configured peers
 * are known): before that, a peer is simply not listed yet.
 */
export function mergeBadgeKeys(previous: readonly string[], hosts: readonly BadgeHost[], waiting: readonly string[], complete: boolean): readonly string[] {
    const live = new Set(hosts.filter((host) => host.live).map((host) => host.key));
    const listed = new Set(hosts.map((host) => host.key));
    const kept = previous.filter((key) => {
        const host = badgeKeyHost(key);
        if (live.has(host)) return false;
        return listed.has(host) || !complete;
    });
    const fresh = waiting.filter((key) => live.has(badgeKeyHost(key)));
    return [...new Set([...kept, ...fresh])];
}

export function badgeHosts(fleet: readonly PhoneHostReading[]): readonly BadgeHost[] {
    return fleet.map((reading) => ({ key: reading.host.key, live: reading.connection === 'connected' && reading.known }));
}

export interface PhoneAppBadgeDeps {
    /** Where the Badging API is; the page's `navigator` by default. */
    readonly nav?: AppBadgeNavigator | null | undefined;
    readonly doc?: DocumentLike | null | undefined;
    /** Where the worker's record is; cache storage by default. */
    readonly store?: PushStateStore | null | undefined;
}

function defaultNavigator(): AppBadgeNavigator | null {
    return ((globalThis as { navigator?: AppBadgeNavigator }).navigator as AppBadgeNavigator | undefined) ?? null;
}

function defaultDocument(): DocumentLike | null {
    return (globalThis as { document?: DocumentLike }).document ?? null;
}

function hidden(doc: DocumentLike | null): boolean {
    return doc !== null && doc.visibilityState === 'hidden';
}

/**
 * Keep the icon's badge on the Inbox's count while the page is visible, and leave the worker a
 * record to count on from while it is not. Mounted once, by the shell.
 */
export function usePhoneAppBadge(fleet: readonly PhoneHostReading[], attention: PhoneAttention, deps: PhoneAppBadgeDeps = {}): void {
    const nav = deps.nav === undefined ? defaultNavigator() : deps.nav;
    const doc = deps.doc === undefined ? defaultDocument() : deps.doc;
    const injectedStore = deps.store;
    const store = useMemo(() => (injectedStore === undefined ? defaultPushStateStore() : injectedStore), [injectedStore]);
    const supported = appBadgeSupported(nav);

    /** The panes counted, as last read or written; null until the worker's record has been read. */
    const counted = useRef<readonly string[] | null>(null);
    /** What the icon was last set to, so an unchanged list costs no write. */
    const applied = useRef<string | null>(null);
    const [reads, setReads] = useState(0);

    // The worker's record, read on mount and every time the page comes back on screen: pushes
    // may have counted panes while it was away.
    useEffect(() => {
        if (!supported) return;
        let live = true;
        const read = (): void => {
            if (hidden(doc)) return;
            void readBadgeKeys(store).then((keys) => {
                if (!live) return;
                counted.current = keys ?? counted.current ?? [];
                applied.current = null;
                setReads((count) => count + 1);
            });
        };
        read();
        doc?.addEventListener('visibilitychange', read);
        return () => {
            live = false;
            doc?.removeEventListener('visibilitychange', read);
        };
    }, [supported, doc, store]);

    useEffect(() => {
        const previous = counted.current;
        if (!supported || previous === null || hidden(doc)) return;
        const hosts = badgeHosts(fleet);
        const complete = hosts.some((host) => host.key === ORIGIN_HOST_KEY && host.live);
        const keys = mergeBadgeKeys(
            previous,
            hosts,
            badgeItems(attention).map((item) => item.key),
            complete
        );
        counted.current = keys;
        const signature = keys.join('\n');
        if (applied.current === signature) return;
        applied.current = signature;
        void applyAppBadge(nav, keys.length);
        void writeBadgeKeys(keys, store);
    }, [supported, fleet, attention, reads, nav, doc, store]);
}
