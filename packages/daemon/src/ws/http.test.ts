import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { Hono } from 'hono';

import { afterEach, describe, expect, it } from 'vitest';

import {
    authorizeUpgrade,
    contentTypeFor,
    createHttpApp,
    createPaneAssetsRoute,
    extractRequestToken,
    parseCredentialedPaneAssetPath,
    resolveClientDistDir,
    resolveStaticPath,
    runDirToken,
    tokensMatch,
    SERVICE_WORKER_PATH,
    SHARE_TARGET_PATH
} from './http.js';

const VERSION = { version: '0.1.0', build: '42', protocol: 1 };

const temporaries: string[] = [];

function distDir(files: Record<string, string>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kelpid-ws-http-'));
    temporaries.push(dir);
    for (const [name, contents] of Object.entries(files)) {
        const target = path.join(dir, name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, contents);
    }
    return dir;
}

/** Enough of an `IncomingMessage` for the upgrade policy. */
function upgradeRequest(url: string, headers: Record<string, string> = {}): IncomingMessage {
    return { url, headers } as unknown as IncomingMessage;
}

afterEach(() => {
    while (temporaries.length > 0) {
        const dir = temporaries.pop() as string;
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe('GET /healthz', () => {
    it('answers with version, build, protocol and pid', async () => {
        const app = createHttpApp({ version: VERSION });
        const response = await app.request('/healthz');
        expect(response.status).toBe(200);
        const body = (await response.json()) as Record<string, unknown>;
        expect(body['ok']).toBe(true);
        expect(body['version']).toBe('0.1.0');
        expect(body['build']).toBe('42');
        expect(body['protocol']).toBe(1);
        expect(body['pid']).toBe(process.pid);
        expect(typeof body['uptime_ms']).toBe('number');
    });

    it('works with no client build present', async () => {
        const app = createHttpApp({ version: VERSION });
        expect((await app.request('/healthz')).status).toBe(200);
    });
});

describe('static client serving', () => {
    it('serves index.html at the root', async () => {
        const dir = distDir({ 'index.html': '<!doctype html><title>kelpi</title>' });
        const app = createHttpApp({ version: VERSION, distDir: dir });
        const response = await app.request('/');
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('text/html');
        expect(await response.text()).toContain('<title>kelpi</title>');
    });

    it('serves hashed assets immutably and the shell document no-cache', async () => {
        const dir = distDir({
            'index.html': '<!doctype html>',
            'assets/app-abc123.js': 'console.log(1)'
        });
        const app = createHttpApp({ version: VERSION, distDir: dir });

        const asset = await app.request('/assets/app-abc123.js');
        expect(asset.status).toBe(200);
        expect(asset.headers.get('content-type')).toContain('text/javascript');
        expect(asset.headers.get('cache-control')).toContain('immutable');

        const shell = await app.request('/');
        expect(shell.headers.get('cache-control')).toBe('no-cache');
    });

    it('falls back to index.html for client-side routes', async () => {
        const dir = distDir({ 'index.html': 'SHELL' });
        const app = createHttpApp({ version: VERSION, distDir: dir });
        const response = await app.request('/workspace/abc/pane/def');
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('SHELL');
    });

    it('serves the "client not built" page when the dist dir is absent', async () => {
        const app = createHttpApp({ version: VERSION, distDir: path.join(os.tmpdir(), 'kelpid-missing-client-dir') });
        const response = await app.request('/');
        expect(response.status).toBe(200);
        expect(response.headers.get('x-kelpi-client')).toBe('not-built');
        expect(await response.text()).toContain('client');
    });

    it('serves the "client not built" page when no dist dir is configured', async () => {
        const app = createHttpApp({ version: VERSION });
        const response = await app.request('/anything');
        expect(response.headers.get('x-kelpi-client')).toBe('not-built');
    });

    it('refuses to escape the dist dir', async () => {
        const dir = distDir({ 'index.html': 'SHELL' });
        fs.writeFileSync(path.join(dir, '..', 'kelpid-secret.txt'), 'secret');
        const app = createHttpApp({ version: VERSION, distDir: dir });
        const response = await app.request('/..%2Fnexd-secret.txt');
        expect(response.status).toBe(404);
        fs.rmSync(path.join(dir, '..', 'kelpid-secret.txt'), { force: true });
    });

    it('rejects traversal at the path resolver', () => {
        const dir = distDir({ 'index.html': 'SHELL' });
        expect(resolveStaticPath(dir, '/../etc/passwd')).toBeUndefined();
        expect(resolveStaticPath(dir, '/index.html')).toBe(path.join(dir, 'index.html'));
        expect(resolveStaticPath(dir, '/%00')).toBeUndefined();
    });

    it('answers a plain GET of the websocket path with 426', async () => {
        const app = createHttpApp({ version: VERSION });
        expect((await app.request('/ws')).status).toBe(426);
    });

    /**
     * Phase 2 (CHAT-VIEW.md §5.5): a share from Android's share sheet is a POST the phone's
     * service worker takes. One that reaches the daemon had no worker to take it, so the photos
     * are gone; the app opens and says so instead of a 404 page sitting in the share's place.
     */
    it('sends a share POST that no worker took to the app, which says the photos did not arrive', async () => {
        const app = createHttpApp({ version: VERSION, distDir: distDir({ 'index.html': 'SHELL' }) });
        const form = new FormData();
        form.append('photos', new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }), 'gate.jpg');
        const response = await app.request(SHARE_TARGET_PATH, { method: 'POST', body: form });
        expect(response.status).toBe(303);
        expect(response.headers.get('location')).toBe('/#kelpi-share=failed');
    });

    /**
     * Phone program A2. Two headers, and the whole update story rests on the second.
     *
     * `Service-Worker-Allowed: /` widens the scope a registration may claim; a worker served
     * from the root already defaults to `/`, so it changes nothing today and is what keeps the
     * registration working the day the file moves under a hashed path. `Cache-Control:
     * no-cache` is what makes an update possible at all: the browser re-fetches this exact URL
     * and compares BYTES to decide whether to install a new worker, so a cached copy is
     * compared against itself and an installed phone keeps its old shell.
     */
    it('serves the service worker with its scope header and no-cache', async () => {
        const dir = distDir({ 'index.html': 'SHELL', 'sw.js': 'self.addEventListener("fetch",()=>{})' });
        const app = createHttpApp({ version: VERSION, distDir: dir });

        const response = await app.request(SERVICE_WORKER_PATH);
        expect(response.status).toBe(200);
        expect(response.headers.get('service-worker-allowed')).toBe('/');
        expect(response.headers.get('cache-control')).toBe('no-cache');
        expect(response.headers.get('content-type')).toContain('text/javascript');
        expect(await response.text()).toContain('addEventListener');
    });

    it('adds the scope header to nothing else', async () => {
        const dir = distDir({
            'index.html': 'SHELL',
            'sw.js': 'SW',
            'assets/app-abc123.js': 'console.log(1)',
            'manifest.webmanifest': '{}'
        });
        const app = createHttpApp({ version: VERSION, distDir: dir });
        for (const requestPath of ['/', '/assets/app-abc123.js', '/manifest.webmanifest', '/index.html']) {
            const response = await app.request(requestPath);
            expect([requestPath, response.headers.get('service-worker-allowed')]).toEqual([
                requestPath,
                null
            ]);
        }
    });

    /**
     * The SPA fallback would otherwise hand a browser `index.html` under the worker's URL, and
     * a registration whose script is an HTML document fails with a MIME error. Nothing here
     * makes that happen - the fallback is the existing behaviour for any missing file - but the
     * headers must not travel with it, or the failure would be reported as a scope problem.
     */
    it('does not dress the index fallback up as a worker when the build has none', async () => {
        const dir = distDir({ 'index.html': 'SHELL' });
        const app = createHttpApp({ version: VERSION, distDir: dir });
        const response = await app.request(SERVICE_WORKER_PATH);
        expect(response.headers.get('service-worker-allowed')).toBeNull();
        expect(await response.text()).toBe('SHELL');
    });
});

describe('content types', () => {
    it('maps the client build extensions', () => {
        expect(contentTypeFor('/x/app.js')).toContain('text/javascript');
        expect(contentTypeFor('/x/app.css')).toContain('text/css');
        expect(contentTypeFor('/x/font.woff2')).toBe('font/woff2');
        expect(contentTypeFor('/x/thing.bin')).toBe('application/octet-stream');
    });

    /**
     * The one extension whose fallback is silent rather than visible.
     *
     * A `.js` served as `application/octet-stream` fails loudly and nothing works; a manifest
     * served that way is fetched, dropped, and the page goes on installing from the document's
     * apple metas alone - the Home Screen icon is right and the app opens in a browser tab.
     * `client/src/pwa/manifest.ts` states the same constant on its side.
     */
    it('gives the web app manifest its own type', () => {
        expect(contentTypeFor('/manifest.webmanifest')).toBe('application/manifest+json');
    });
});

describe('pane-assets gating', () => {
    const resolve = (paneID: string, rel: string): string | null =>
        paneID === 'pane-1' && rel === 'diagram.png' ? __filename : null;

    it('parses the credentialed form and rejects mangled ones', () => {
        expect(parseCredentialedPaneAssetPath('/pane-assets/c/CRED123/pane-1/diagram.png')).toEqual({
            credential: 'CRED123',
            paneID: 'pane-1',
            relativePath: 'diagram.png'
        });
        expect(parseCredentialedPaneAssetPath('/pane-assets/pane-1/diagram.png')).toBeNull();
        expect(parseCredentialedPaneAssetPath('/pane-assets/c//pane-1/diagram.png')).toBeNull();
        expect(parseCredentialedPaneAssetPath('/pane-assets/c/CRED123/')).toBeNull();
    });

    it('serves ONLY the credentialed form when a gate is configured, 404 otherwise', async () => {
        const app = new Hono();
        createPaneAssetsRoute(resolve, { validateCredential: (cred) => cred === 'good' })(app);
        expect((await app.request('/pane-assets/c/good/pane-1/diagram.png')).status).toBe(200);
        // A bad credential and a missing file are indistinguishable — no existence oracle.
        expect((await app.request('/pane-assets/c/bad/pane-1/diagram.png')).status).toBe(404);
        expect((await app.request('/pane-assets/pane-1/diagram.png')).status).toBe(404);
    });

    it('keeps the legacy form working when no gate is configured (dev daemon)', async () => {
        const app = new Hono();
        createPaneAssetsRoute(resolve)(app);
        expect((await app.request('/pane-assets/pane-1/diagram.png')).status).toBe(200);
        expect((await app.request('/pane-assets/c/whatever/pane-1/diagram.png')).status).toBe(200);
    });
});

describe('upgrade authentication', () => {
    it('accepts the token as a query parameter', () => {
        const decision = authorizeUpgrade(upgradeRequest('/ws?token=s3cret'), { token: 's3cret' });
        expect(decision).toMatchObject({ ok: true, authenticated: true, token: 's3cret' });
    });

    it('accepts the token as a bearer header', () => {
        const decision = authorizeUpgrade(upgradeRequest('/ws', { authorization: 'Bearer s3cret' }), {
            token: 's3cret'
        });
        expect(decision).toMatchObject({ ok: true, authenticated: true });
    });

    it('upgrades a missing or wrong token as UNAUTHENTICATED instead of refusing it', () => {
        // The whole point: a browser cannot see a 401/403 on an upgrade — it sees close 1006
        // and retries forever. The socket opens so the handshake can say what is wrong.
        expect(authorizeUpgrade(upgradeRequest('/ws'), { token: 's3cret' })).toMatchObject({
            ok: true,
            authenticated: false,
            token: undefined
        });
        expect(authorizeUpgrade(upgradeRequest('/ws?token=nope'), { token: 's3cret' })).toMatchObject({
            ok: true,
            authenticated: false,
            token: 'nope'
        });
        expect(
            authorizeUpgrade(upgradeRequest('/ws', { authorization: 'Bearer nope' }), { token: 's3cret' })
        ).toMatchObject({ ok: true, authenticated: false });
    });

    it('rejects unknown upgrade paths before looking at the token', () => {
        expect(authorizeUpgrade(upgradeRequest('/socket?token=s3cret'), { token: 's3cret' })).toMatchObject({
            ok: false,
            status: 404
        });
        // Still 404 for an unknown path with no token at all — the relaxation is about
        // authentication, not about answering on paths nothing serves.
        expect(authorizeUpgrade(upgradeRequest('/socket'), { token: 's3cret' })).toMatchObject({
            ok: false,
            status: 404
        });
    });

    it('refuses every upgrade when no token is configured unless anonymous access is explicit', () => {
        // Nothing a hello could present would help: there is no secret to check against, so
        // upgrading would mean accepting everyone.
        expect(authorizeUpgrade(upgradeRequest('/ws'), {})).toMatchObject({ ok: false, status: 401 });
        expect(authorizeUpgrade(upgradeRequest('/ws?token=anything'), {})).toMatchObject({
            ok: false,
            status: 401
        });
        expect(authorizeUpgrade(upgradeRequest('/ws'), { allowAnonymous: true })).toMatchObject({
            ok: true,
            authenticated: true
        });
    });

    it('extracts tokens and compares them in constant time', () => {
        expect(extractRequestToken(upgradeRequest('/ws?token=abc'))).toBe('abc');
        expect(extractRequestToken(upgradeRequest('/ws', { authorization: 'bearer abc' }))).toBe('abc');
        expect(extractRequestToken(upgradeRequest('/ws'))).toBeUndefined();
        expect(tokensMatch('abc', 'abc')).toBe(true);
        expect(tokensMatch('abc', 'abd')).toBe(false);
        expect(tokensMatch('abc', 'abcd')).toBe(false);
    });
});

describe('runDirToken', () => {
    it('reads the run dir token, and mints one on request', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kelpid-ws-run-'));
        temporaries.push(dir);

        expect(runDirToken({ dir })).toBeUndefined();
        const minted = runDirToken({ dir, create: true });
        expect(minted).toBeDefined();
        expect(runDirToken({ dir })).toBe(minted);
        // Stable across calls: a restarted daemon must not invalidate open clients.
        expect(runDirToken({ dir, create: true })).toBe(minted);
    });
});

describe('resolveClientDistDir', () => {
    it('reads KELPID_CLIENT_DIR and absolutizes it', () => {
        expect(resolveClientDistDir({})).toBeUndefined();
        expect(resolveClientDistDir({ KELPID_CLIENT_DIR: '  ' })).toBeUndefined();
        expect(resolveClientDistDir({ KELPID_CLIENT_DIR: '/tmp/client' })).toBe(path.resolve('/tmp/client'));
    });
});
