import { describe, expect, it } from 'vitest';

import source from './sw.ts?raw';

/**
 * `sw.ts` runs in a `ServiceWorkerGlobalScope`. vitest cannot mount one, jsdom does not have
 * one, and a hand-rolled fake of `caches` + `FetchEvent` would be a test of the fake. So the
 * behaviour is tested in two other places instead: the decisions are pure functions in
 * `sw-routing.ts` with their own tests, and the whole worker runs against a real daemon in a
 * real Chromium in `packages/shell/scripts/pwa-smoke.mjs` (`phone-pwa-shell`).
 *
 * What is left, and what this file pins, are two properties of the worker that are invariants of
 * its SOURCE rather than of any one request, and whose violation is silent. Reading the source
 * for a rule that cannot be reached any other way is the shape `web-smoke.mjs` already uses for
 * `POSTER_DEADLINE_MS`.
 */
describe('the worker, as source', () => {
    /**
     * **The cache is written once, at install, and never again.**
     *
     * Every strategy returns network responses without storing them, and that is not a
     * simplification: the `/` in the cache belongs to the same build as the `/assets/*` beside
     * it, so writing a newer daemon's `index.html` over it would leave a document naming asset
     * hashes the cache does not hold - the exact offline failure the cache exists to prevent.
     * The device round adds a second reason: with the daemon dead behind `tailscale serve` the
     * responses arriving here are the proxy's 502 pages, and a `put` anywhere in a strategy
     * would quietly persist one under `/` or `/icon-192.png`. Nothing would notice until an
     * installed app opened to a Bad Gateway page it was serving to itself.
     *
     * The two `put`s there are go to other caches and hold no response from anywhere: the tap
     * on a notification, written down for the page to take (`push-payload.ts` `PUSH_OPEN_CACHE`),
     * and the panes the Home Screen badge counts (`sw-state.ts` `PUSH_STATE_CACHE`, a cache the
     * push handler opens by that name and nothing else).
     */
    it('writes to the cache exactly once, in install, and never puts', () => {
        expect(source.match(/\.put\s*\(/g)).toHaveLength(2);
        expect(source).toMatch(/const records = await caches\.open\(PUSH_OPEN_CACHE\);\s*await records\.put\(PUSH_OPEN_RECORD_PATH, new Response\(pushOpenRecord\(/);
        expect(source).toMatch(/await cache\.put\(PUSH_BADGE_PATH, new Response\(badgeRecordBody\(next\)/);
        expect(source).toMatch(/const state = await caches\.open\(PUSH_STATE_CACHE\)/);
        expect(source.match(/caches\.open\(/g)?.length).toBe(source.match(/caches\.open\((CACHE_NAME|PUSH_OPEN_CACHE|PUSH_STATE_CACHE)\)/g)?.length);
        expect(source.match(/\.addAll\s*\(/g)).toHaveLength(1);
        const install = source.slice(source.indexOf("addEventListener('install'"), source.indexOf("addEventListener('activate'"));
        expect(install).toMatch(/\.addAll\s*\(/);
    });

    /**
     * Both placeholders have to survive verbatim into the built chunk for `vite.config.ts` to
     * replace them; the plugin throws when they do not. This is the other half of that contract,
     * on the source side: a rename here without a rename there fails the build, and a rename
     * here alone fails this test with the reason.
     */
    it('carries the two tokens the build injects', () => {
        expect(source).toContain("JSON.parse('__KELPI_SW_PRECACHE__')");
        expect(source).toContain('__KELPI_SW_VERSION__');
    });

    /**
     * Every push ends in a shown notification (iOS takes the subscription away after a few that
     * do not), inside `waitUntil`, and before anything else that could fail: the badge is counted
     * after it, and a failure there is swallowed. `sw-state.ts` decides how it is shown.
     */
    it('shows every push, inside waitUntil, before counting it on the badge', () => {
        const handler = source.slice(source.indexOf("addEventListener('push'"), source.indexOf('async function readText'));
        expect(handler).toMatch(/event\.waitUntil\(/);
        const show = handler.indexOf('await worker.registration.showNotification(shown.title, shown.options);');
        const count = handler.indexOf('await countOnBadge(state, shown.options.data).catch(() => undefined);');
        expect(show).toBeGreaterThan(0);
        expect(count).toBeGreaterThan(show);
        expect(handler).toMatch(/const shown = displayUnderPrefs\(display, prefs\);/);
        expect(handler).not.toMatch(/return;/);
    });

    /**
     * Phase 2 (CHAT-VIEW.md §5.5): a share from another app is a POST the routing would pass by, so
     * the fetch handler takes it first and hands it to `share-target.ts` `receiveShare` (tested
     * end to end in `phone/attach/share.test.ts`) with the worker's own cache storage and origin.
     */
    it('takes a share before the routing, and nothing else before it', () => {
        const handler = source.slice(source.indexOf("addEventListener('fetch'"), source.indexOf('async function shellResponse'));
        const share = handler.indexOf('if (isShareTargetPost({ method: event.request.method, url: event.request.url, origin: worker.location.origin })) {');
        const respond = handler.indexOf('event.respondWith(receiveShare(event.request, caches, worker.location.origin, Date.now(), Math.random()));');
        const route = handler.indexOf('const route = routeRequest(');
        expect(share).toBeGreaterThan(0);
        expect(respond).toBeGreaterThan(share);
        expect(route).toBeGreaterThan(respond);
    });

    /** The bypass rule is a `return` with no `respondWith`, not a fetch-and-return. */
    it('lets a bypassed request leave the worker untouched', () => {
        expect(source).toMatch(/if \(route === 'bypass'\) return;/);
    });
});
