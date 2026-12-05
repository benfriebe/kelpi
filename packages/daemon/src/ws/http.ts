/**
 * The daemon's HTTP surface (WP2.7): health, the web client's static build, and the token
 * gate in front of the `/ws` upgrade.
 *
 * ARCHITECTURE.md: "the web client is served BY the daemon, so UI and daemon logic always
 * update atomically together and remote browsers are version-matched by construction".
 * That makes this module deliberately boring — a hono app on `node:http`:
 *
 *   GET /healthz   → `{ok:true, version, build, protocol, pid, uptime_ms}`
 *   GET /*         → the client build from `distDir`, with an index.html fallback so
 *                    client-side routes deep-link; when `distDir` is missing or has no
 *                    index.html the daemon still answers, with a plain "client not built"
 *                    page (a dev daemon running against `vite dev` is a normal state).
 *
 * Auth: the run dir's 0600 `.token` (`lifecycle/rundir.ts`) authenticates local WS clients;
 * tailnet clients are authenticated by being on the tailnet. The static bundle is ungated —
 * it has to load before a client can present a token — and the HTTP listener is loopback +
 * explicitly configured binds only.
 *
 * The `/ws` upgrade **classifies** rather than refuses (`authorizeUpgrade`): a valid token
 * upgrades authenticated, a missing/wrong one upgrades anonymous, and the handshake in
 * `ws/sync.ts` is what refuses — a browser can read a `rejected` frame, but it can never see
 * why an upgrade returned 401.
 */

import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';

import { Hono } from 'hono';

import { PANE_ASSETS_PREFIX } from '../content/index.js';
import { ensureToken, readToken, resolveRunPaths } from '../lifecycle/rundir.js';

/** The single WS endpoint; everything else on the listener is plain HTTP. */
export const WS_PATH = '/ws';

/** Env override for the client build directory (dev convenience). */
export const CLIENT_DIR_ENV = 'KELPID_CLIENT_DIR';

export interface DaemonVersionInfo {
    readonly version: string;
    readonly build: string;
    readonly protocol: number;
}

export interface HttpAppOptions {
    readonly version: DaemonVersionInfo;
    /** Directory holding the built client (index.html + assets). */
    readonly distDir?: string | undefined;
    /** Epoch ms the daemon started; defaults to now. */
    readonly startedAt?: number | undefined;
    /** Non-fatal problems (unreadable asset, …). */
    readonly onError?: ((error: Error, context: string) => void) | undefined;
    /** Extra routes registered BEFORE the static catch-all (M5 content-pane assets). */
    readonly routes?: ((app: Hono) => void) | undefined;
}

const CONTENT_TYPES: ReadonlyMap<string, string> = new Map([
    ['.html', 'text/html; charset=utf-8'],
    ['.htm', 'text/html; charset=utf-8'],
    ['.js', 'text/javascript; charset=utf-8'],
    ['.mjs', 'text/javascript; charset=utf-8'],
    ['.css', 'text/css; charset=utf-8'],
    ['.json', 'application/json; charset=utf-8'],
    ['.map', 'application/json; charset=utf-8'],
    // The web app manifest, emitted by the client's build (`client/src/pwa/manifest.ts`). It
    // needs its own row: a manifest served as `application/octet-stream` is fetched and dropped,
    // and the page installs from whatever the document alone implies, which on iOS is the apple
    // metas - so the icon looks right and the app still opens in a browser tab.
    ['.webmanifest', 'application/manifest+json'],
    ['.txt', 'text/plain; charset=utf-8'],
    ['.svg', 'image/svg+xml'],
    ['.png', 'image/png'],
    // An image pane serves any `IMAGE_OPEN_EXTENSIONS` file (`@kelpi/protocol` `image.ts`).
    ['.apng', 'image/apng'],
    ['.bmp', 'image/bmp'],
    ['.jpg', 'image/jpeg'],
    ['.jpeg', 'image/jpeg'],
    ['.gif', 'image/gif'],
    ['.webp', 'image/webp'],
    ['.avif', 'image/avif'],
    ['.ico', 'image/x-icon'],
    ['.woff', 'font/woff'],
    ['.woff2', 'font/woff2'],
    ['.ttf', 'font/ttf'],
    ['.wasm', 'application/wasm']
]);

export function contentTypeFor(filePath: string): string {
    return CONTENT_TYPES.get(path.extname(filePath).toLowerCase()) ?? 'application/octet-stream';
}

/** `KELPID_CLIENT_DIR`, expanded and absolute; undefined when unset. */
export function resolveClientDistDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
    const raw = env[CLIENT_DIR_ENV]?.trim();
    if (raw === undefined || raw.length === 0) return undefined;
    return path.resolve(raw);
}

const NOT_BUILT_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>kelpid - client not built</title></head>
<body style="font-family: ui-sans-serif, system-ui, sans-serif; margin: 3rem auto; max-width: 40rem; line-height: 1.5">
<h1>kelpid is running</h1>
<p>The web client build was not found, so there is nothing to serve here yet.</p>
<p>The daemon itself is healthy: the control socket, the WebSocket endpoint and
<code>/healthz</code> all work. Build the client (or point the daemon at an existing build
with <code>KELPID_CLIENT_DIR</code>) and reload.</p>
</body></html>
`;

function notBuiltResponse(): Response {
    return new Response(NOT_BUILT_PAGE, {
        status: 200,
        headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'x-kelpi-client': 'not-built'
        }
    });
}

interface ResolvedFile {
    readonly path: string;
    readonly size: number;
    readonly mtimeMs: number;
}

async function statFile(candidate: string): Promise<ResolvedFile | undefined> {
    try {
        const stats = await fs.promises.stat(candidate);
        if (!stats.isFile()) return undefined;
        return { path: candidate, size: stats.size, mtimeMs: stats.mtimeMs };
    } catch {
        return undefined;
    }
}

/**
 * Map a request path onto a file inside `distDir`, refusing anything that escapes it
 * (`..`, absolute paths, NUL bytes, encoded separators).
 */
export function resolveStaticPath(distDir: string, requestPath: string): string | undefined {
    let decoded: string;
    try {
        decoded = decodeURIComponent(requestPath);
    } catch {
        return undefined;
    }
    if (decoded.includes('\0')) return undefined;
    const root = path.resolve(distDir);
    const resolved = path.resolve(root, `.${decoded.startsWith('/') ? decoded : `/${decoded}`}`);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) return undefined;
    return resolved;
}

/** Documents served as pane assets must never acquire the app's storage or scripting rights. */
export const PANE_ASSET_HEADERS: Readonly<Record<string, string>> = {
    'content-security-policy': "sandbox; default-src 'none'; img-src http: https: data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer'
};

async function fileResponse(
    file: ResolvedFile,
    request: Request,
    options: { immutable: boolean; extraHeaders?: Readonly<Record<string, string>> | undefined }
): Promise<Response> {
    const etag = `W/"${file.size.toString(16)}-${Math.trunc(file.mtimeMs).toString(16)}"`;
    const headers = new Headers({
        'content-type': contentTypeFor(file.path),
        'content-length': String(file.size),
        'cache-control': options.immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        etag,
        'last-modified': new Date(file.mtimeMs).toUTCString(),
        ...(options.extraHeaders ?? {})
    });
    const noneMatch = request.headers.get('if-none-match');
    const modifiedSince = request.headers.get('if-modified-since');
    const unchanged = noneMatch !== null
        ? noneMatch.split(',').some(tag => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === etag.replace(/^W\//, ''))
        : modifiedSince !== null && Math.floor(file.mtimeMs / 1000) * 1000 <= Date.parse(modifiedSince);
    if (unchanged) {
        headers.delete('content-length');
        return new Response(null, { status: 304, headers });
    }
    if (request.method === 'HEAD') return new Response(null, { headers });

    // Open asynchronously before committing headers so permission/open failures remain HTTP
    // errors. The stream owns the handle and closes it on EOF, errors or request cancellation.
    const handle = await fs.promises.open(file.path, 'r');
    const body = Readable.toWeb(handle.createReadStream(), {
        // The adapter otherwise counts chunks, allowing thousands of 64 KiB reads to queue.
        strategy: { highWaterMark: 64 * 1024, size: chunk => chunk.byteLength }
    }) as ReadableStream<Uint8Array>;
    return new Response(body, { headers });
}

/**
 * Where the phone's web app manifest sends photos shared to Kelpi from another app (CHAT-VIEW.md
 * §5.5, `client/src/pwa/share-target.ts`). The client's service worker answers that POST and the
 * daemon never sees it; one that reaches here came with no worker in control (an install whose
 * worker was cleared), so the photos are gone. The app is opened at `#kelpi-share=failed`, where
 * it says so, rather than leaving a browser error page in the share sheet's place. The body is
 * never read.
 */
export const SHARE_TARGET_PATH = '/share-target';
export const SHARE_FAILED_LANDING = '/#kelpi-share=failed';

/** Hashed bundle output lives under /assets/ — safe to cache forever. */
function isImmutableAsset(requestPath: string): boolean {
    return requestPath.startsWith('/assets/');
}

// ── the service worker (phone program A2) ───────────────────────────────────────────

/**
 * Where the client's build puts its service worker (`client/vite.config.ts`), at the site root
 * and with no content hash.
 */
export const SERVICE_WORKER_PATH = '/sw.js';

/**
 * The two headers a service worker needs that an ordinary static file does not.
 *
 * `Service-Worker-Allowed: /` widens the maximum scope a registration may claim. A worker
 * served from the root already defaults to `/`, so today this header changes nothing - it is
 * here because the day the file moves under `/assets/` (a content hash would be the obvious
 * reason to want that) the registration starts failing with a scope error and nothing else,
 * and the fix is a header the client cannot send.
 *
 * `Cache-Control: no-cache` is what makes updates work at all. The browser re-fetches this
 * exact URL to decide whether to install a new worker, and it compares BYTES; a cached copy is
 * compared against itself, so an installed phone would keep an old shell until the HTTP cache
 * expired. The static handler already answers everything outside `/assets/` `no-cache`, so this
 * is a restatement, made explicit here and pinned by a test because the whole update story
 * rests on it.
 */
const SERVICE_WORKER_HEADERS: Readonly<Record<string, string>> = {
    'service-worker-allowed': '/',
    'cache-control': 'no-cache'
};

// ── content-pane assets (M5) ────────────────────────────────────────────────────────

export interface PaneAssetRequest {
    readonly paneID: string;
    /** Path relative to the pane's open file, still un-normalized. */
    readonly relativePath: string;
}

/**
 * `/pane-assets/<paneID>/<relpath>` → its two parts, or null when the shape is wrong.
 * Percent-decoding happens here (hono keeps the pathname encoded), so an encoded separator
 * cannot smuggle a second path segment past the parse.
 */
export function parsePaneAssetPath(pathname: string): PaneAssetRequest | null {
    const prefix = `${PANE_ASSETS_PREFIX}/`;
    if (!pathname.startsWith(prefix)) return null;
    const rest = pathname.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash <= 0 || slash === rest.length - 1) return null;
    let paneID: string;
    let relativePath: string;
    try {
        paneID = decodeURIComponent(rest.slice(0, slash));
        relativePath = decodeURIComponent(rest.slice(slash + 1));
    } catch {
        return null;
    }
    if (paneID === '' || relativePath === '') return null;
    if (paneID.includes('\0') || relativePath.includes('\0')) return null;
    if (paneID.includes('/') || paneID.includes('\\')) return null;
    return { paneID, relativePath };
}

/**
 * The credentialed asset path: `/pane-assets/c/<credential>/<paneID>/<file>`.
 *
 * The credential is a path segment (not a query/header) because the fetches come from a
 * sandboxed `srcdoc` iframe with an OPAQUE origin — no cookies attach, and `<base href>`
 * propagates only path segments to relative URLs. The client derives it from its own token
 * (sha256, base64url — `content/asset-credential.ts`), so what enters the preview document
 * is an assets-scoped credential, never the token itself.
 */
export function parseCredentialedPaneAssetPath(
    pathname: string
): (PaneAssetRequest & { credential: string }) | null {
    const prefix = `${PANE_ASSETS_PREFIX}/c/`;
    if (!pathname.startsWith(prefix)) return null;
    const rest = pathname.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash <= 0 || slash === rest.length - 1) return null;
    const credential = decodeURIComponent(rest.slice(0, slash));
    if (credential.includes('/') || credential.includes('\\') || credential.includes('\0')) return null;
    const inner = parsePaneAssetPath(`${PANE_ASSETS_PREFIX}/${rest.slice(slash + 1)}`);
    if (inner === null) return null;
    return { ...inner, credential };
}

/**
 * The sibling-asset route (content-panes.md port note 4): a markdown preview is loaded with
 * a `/pane-assets/…` `<base href>`, so `![](diagram.png)` next to the file resolves.
 *
 * The route itself only parses, GATES, and serves; `resolve` (the `ContentService`) decides
 * what the pane may expose and rejects anything that escapes the file's directory — this
 * route can therefore never reach a file the service did not hand back.
 *
 * Gating: when a `validateCredential` is configured (a daemon with an owner token), ONLY the
 * credentialed form is served, and a bad credential is a plain 404 — indistinguishable from
 * a missing file, so the route is not an existence oracle. Without one (dev daemon, no
 * token), the legacy uncredentialed form keeps working. This is what makes `kelpid devices
 * revoke` cover the file surface too, not just the WS: the validator re-reads the registry,
 * so a revoked device's next asset fetch 404s.
 */
export function createPaneAssetsRoute(
    resolve: (paneID: string, relativePath: string) => string | null,
    options: { readonly validateCredential?: ((credential: string) => boolean) | undefined } = {}
): (app: Hono) => void {
    const gate = options.validateCredential;
    return (app) => {
        app.on(['GET', 'HEAD'], `${PANE_ASSETS_PREFIX}/*`, async (c) => {
            const pathname = new URL(c.req.url).pathname;
            let request: PaneAssetRequest | null;
            if (gate !== undefined) {
                const credentialed = parseCredentialedPaneAssetPath(pathname);
                if (credentialed === null || !gate(credentialed.credential)) return c.text('not found\n', 404);
                request = credentialed;
            } else {
                request = parseCredentialedPaneAssetPath(pathname) ?? parsePaneAssetPath(pathname);
            }
            if (request === null) return c.text('not found\n', 404);
            const resolved = resolve(request.paneID, request.relativePath);
            if (resolved === null) return c.text('not found\n', 404);
            const file = await statFile(resolved);
            if (file === undefined) return c.text('not found\n', 404);
            return fileResponse(file, c.req.raw, { immutable: false, extraHeaders: PANE_ASSET_HEADERS });
        });
    };
}

export function createHttpApp(options: HttpAppOptions): Hono {
    const app = new Hono();
    const startedAt = options.startedAt ?? Date.now();
    const distDir = options.distDir !== undefined ? path.resolve(options.distDir) : undefined;

    app.get('/healthz', (c) =>
        c.json({
            ok: true,
            version: options.version.version,
            build: options.version.build,
            protocol: options.version.protocol,
            pid: process.pid,
            uptime_ms: Math.max(0, Date.now() - startedAt)
        })
    );

    options.routes?.(app);

    // The WS endpoint never reaches hono (the upgrade is handled on the raw server); a
    // plain GET of it is a client that forgot to upgrade.
    app.get(WS_PATH, (c) => c.text('expected a websocket upgrade\n', 426));

    app.post(SHARE_TARGET_PATH, (c) => c.redirect(SHARE_FAILED_LANDING, 303));

    app.on(['GET', 'HEAD'], '*', async (c) => {
        if (distDir === undefined) return notBuiltResponse();

        const requestPath = new URL(c.req.url).pathname;
        const resolved = resolveStaticPath(distDir, requestPath);
        if (resolved === undefined) return c.text('not found\n', 404);

        try {
            const direct = await statFile(resolved) ?? await statFile(path.join(resolved, 'index.html'));
            if (direct !== undefined) {
                const immutable = isImmutableAsset(requestPath) && !direct.path.endsWith('index.html');
                // A special case in the static handler rather than a route before the catch-all
                // (the shape the pane-assets routes use): the worker IS a file in `distDir` and
                // wants every other thing this handler does - the path safety check, the stat,
                // the etag, the "client not built" answer when there is no build. Only two
                // headers differ, so only two headers are added.
                return await fileResponse(direct, c.req.raw, {
                    immutable,
                    ...(requestPath === SERVICE_WORKER_PATH ? { extraHeaders: SERVICE_WORKER_HEADERS } : {})
                });
            }

            // SPA deep link: anything that isn't a file falls back to the shell document.
            const index = await statFile(path.join(distDir, 'index.html'));
            if (index === undefined) return notBuiltResponse();
            return await fileResponse(index, c.req.raw, { immutable: false });
        } catch (error) {
            options.onError?.(error instanceof Error ? error : new Error(String(error)), 'static');
            return c.text('internal error\n', 500);
        }
    });

    return app;
}

// ── upgrade authentication ──────────────────────────────────────────────────────────

export interface UpgradeAuthOptions {
    /** The run dir's shared secret. Required unless `allowAnonymous` is set. */
    readonly token?: string | undefined;
    /** Explicit opt-out (tests, tailnet-only deployments that trust the network). */
    readonly allowAnonymous?: boolean | undefined;
    /** Path the WS endpoint lives on; default `/ws`. */
    readonly path?: string | undefined;
}

export type UpgradeDecision =
    | {
          readonly ok: true;
          /**
           * False when the upgrade carried no token, or the wrong one. The socket is still
           * upgraded (see `authorizeUpgrade`), but its `hello` MUST present a valid token.
           */
          readonly authenticated: boolean;
          readonly token: string | undefined;
      }
    | { readonly ok: false; readonly status: number; readonly reason: string };

/** Constant-time string compare that never leaks length through an early return. */
export function tokensMatch(expected: string, presented: string): boolean {
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(presented, 'utf8');
    if (a.length !== b.length) {
        // Still burn a comparison so the timing profile does not depend on the length.
        timingSafeEqual(a, a);
        return false;
    }
    return timingSafeEqual(a, b);
}

/** `?token=…` or `Authorization: Bearer …` (the two forms browsers can actually send). */
export function extractRequestToken(request: IncomingMessage): string | undefined {
    const header = request.headers.authorization;
    if (typeof header === 'string') {
        const match = /^Bearer\s+(.+)$/i.exec(header.trim());
        const bearer = match?.[1]?.trim();
        if (bearer !== undefined && bearer.length > 0) return bearer;
    }
    const target = request.url ?? '/';
    const query = new URL(target, 'http://localhost').searchParams.get('token');
    if (query !== null && query.length > 0) return query;
    return undefined;
}

export function requestPathname(request: IncomingMessage): string {
    return new URL(request.url ?? '/', 'http://localhost').pathname;
}

/**
 * The whole upgrade policy, transport-free so it is unit-testable without a socket.
 *
 * **A bad token does not refuse the upgrade.** A browser cannot see WHY a WebSocket upgrade
 * failed — every refusal surfaces as `onerror` + close code 1006, indistinguishable from a
 * network drop — so a 401 here turned a wrong/missing `?token=` into an infinite reconnect
 * loop with no diagnosis anywhere. The upgrade therefore succeeds *unauthenticated* and the
 * handshake refuses instead (`ws/sync.ts`), which can say what went wrong in a `rejected`
 * message the client can read and act on before a clean, coded close.
 *
 * Two refusals remain, because neither is an authentication answer a hello could improve:
 *   - an unknown path (404) — nothing there speaks this protocol;
 *   - a daemon with no token configured and no explicit `allowAnonymous` (401) — there is no
 *     secret for a hello to present, so upgrading would mean accepting everyone.
 */
export function authorizeUpgrade(request: IncomingMessage, options: UpgradeAuthOptions): UpgradeDecision {
    const wsPath = options.path ?? WS_PATH;
    const pathname = requestPathname(request);
    if (pathname !== wsPath && pathname !== `${wsPath}/`) {
        return { ok: false, status: 404, reason: 'unknown upgrade path' };
    }

    const presented = extractRequestToken(request);
    if (options.token === undefined || options.token.length === 0) {
        if (options.allowAnonymous === true) return { ok: true, authenticated: true, token: presented };
        return { ok: false, status: 401, reason: 'daemon has no token configured' };
    }
    if (presented !== undefined && tokensMatch(options.token, presented)) {
        return { ok: true, authenticated: true, token: presented };
    }
    // Missing or wrong: upgrade anyway, but the connection stays anonymous until its hello
    // presents the real token.
    return { ok: true, authenticated: false, token: presented };
}

export interface RunDirTokenOptions {
    /** Run directory override (otherwise the platform default / `KELPID_RUN_DIR`). */
    readonly dir?: string | undefined;
    readonly protocol?: number | undefined;
    readonly env?: NodeJS.ProcessEnv | undefined;
    /** Mint + persist a token when the run dir has none (the daemon's own start path). */
    readonly create?: boolean | undefined;
}

/**
 * The WS token as clients find it: the run dir's 0600 `daemon-v<PROTO>.token`
 * (`lifecycle/rundir.ts`). Boot passes `create: true`; a probe passes nothing and gets
 * `undefined` when no daemon of this protocol has ever run.
 */
export function runDirToken(options: RunDirTokenOptions = {}): string | undefined {
    const paths = resolveRunPaths({
        ...(options.dir !== undefined ? { dir: options.dir } : {}),
        ...(options.protocol !== undefined ? { protocol: options.protocol } : {}),
        ...(options.env !== undefined ? { env: options.env } : {})
    });
    return options.create === true ? ensureToken(paths) : readToken(paths);
}

const STATUS_TEXT: ReadonlyMap<number, string> = new Map([
    [401, 'Unauthorized'],
    [403, 'Forbidden'],
    [404, 'Not Found']
]);

/** Refuse an upgrade on the raw socket (there is no `Response` to return at this point). */
export function writeUpgradeRejection(socket: NodeJS.WritableStream & { destroy(): void }, decision: { status: number; reason: string }): void {
    const text = STATUS_TEXT.get(decision.status) ?? 'Bad Request';
    const body = `${decision.reason}\n`;
    try {
        socket.write(
            `HTTP/1.1 ${decision.status} ${text}\r\n` +
                'connection: close\r\n' +
                'content-type: text/plain; charset=utf-8\r\n' +
                `content-length: ${Buffer.byteLength(body)}\r\n` +
                '\r\n' +
                body
        );
    } catch {
        // The peer already went away; destroying is all that is left.
    }
    socket.destroy();
}
