/**
 * Where the client connects, and with what token (WP3.6).
 *
 * The daemon **serves this bundle** (ARCHITECTURE.md: "UI delivery — daemon-served, shell loads
 * URL"), so the honest default is same-origin: no configuration, no CORS, and a remote browser
 * behind `tailscale serve` is version-matched by construction. Everything here exists for the
 * two cases where that is not true:
 *
 *   - **`vite dev`** runs the UI on :5173 while the daemon is on its own ephemeral port, so
 *     `?daemon=http://127.0.0.1:19470` points the socket at it (`vite.config.ts` also proxies
 *     `/ws`, which is the zero-config path; `?daemon=` is the one that survives a proxy that
 *     is pointed somewhere else).
 *   - **the token**. The daemon's run dir holds a 0600 `.token` and the WS upgrade is gated on
 *     it (`daemon/src/ws/http.ts`). A browser cannot set a header on a WebSocket handshake, so
 *     the token rides as `?token=` — which means it also lands in the address bar, history and
 *     any screenshot. Both values are therefore remembered in `localStorage` on first sight and
 *     `sanitizedSearch` strips them from the visible URL.
 *
 * Precedence, per value: query parameter → `localStorage` → nothing (same-origin / no token).
 * An explicitly EMPTY parameter (`?daemon=`) clears the remembered value, which is the escape
 * hatch from a stale override.
 *
 * The token has one more place to come from: the **handoff cookie** (#507). On an iPhone a Home
 * Screen app gets storage of its own, apart from Safari's, so the app a person adds after pairing
 * in Safari starts with an empty `localStorage` and no `?token=` (the manifest's `start_url` is a
 * bare `/`, and the address was stripped anyway). What iOS does carry over, since 17.2, is
 * Safari's cookies: copied once, at the moment the app is added. So a Safari tab keeps the token
 * in a cookie as well (`syncTokenHandoff`), and a page that finds no token in `localStorage`
 * adopts the cookie's. The Home Screen app then moves it into its own `localStorage` and deletes
 * the cookie, so the token is not sent with every request it makes. The token is still never in
 * a URL, the manifest or a cache: a cookie is none of those. The token precedence is therefore
 * query → `localStorage` → handoff cookie → nothing.
 */

export const DAEMON_PARAM = 'daemon';
export const TOKEN_PARAM = 'token';

export const DAEMON_STORAGE_KEY = 'kelpi.daemon-url';
export const TOKEN_STORAGE_KEY = 'kelpi.token';

/** The slice of `Storage` used here; `null` disables persistence (private mode, tests). */
export interface StorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

export interface DaemonTarget {
    /** Base URL for the socket; `undefined` means "this page's origin" (`resolveWsUrl`). */
    readonly url: string | undefined;
    readonly token: string | undefined;
    /** True when either value came from the query string (so the URL wants sanitizing). */
    readonly fromQuery: boolean;
}

export interface ResolveTargetOptions {
    /** `location.search`; defaults to the page's own. */
    readonly search?: string | undefined;
    /** Defaults to `localStorage` where it exists. Pass `null` to skip persistence entirely. */
    readonly storage?: StorageLike | null | undefined;
    /** Where the handoff cookie is read; defaults to `document.cookie`. `null` skips it. */
    readonly cookies?: CookieJarLike | null | undefined;
}

/** The slice of `document.cookie` used here, so the rules can be tested without a document. */
export interface CookieJarLike {
    /** What `document.cookie` reads: `a=1; b=2`. */
    read(): string;
    /** One `document.cookie = …` assignment. */
    write(cookie: string): void;
}

/** The cookie the token rides in across iOS's Add to Home Screen (see the header). */
export const TOKEN_HANDOFF_COOKIE = 'kelpi-token';

/**
 * 400 days, Chrome's ceiling for any cookie. Safari caps a cookie a script wrote at 7 days, which
 * is why a Safari tab writes it again on every load: the copy a Home Screen app is given is then
 * at most a week old, and the page it was added from has just written it.
 */
const TOKEN_HANDOFF_MAX_AGE_S = 400 * 24 * 60 * 60;

/** `document.cookie`, where there is a document. */
export function defaultCookieJar(): CookieJarLike | null {
    const doc = (globalThis as { document?: { cookie: string } }).document;
    if (doc === undefined) return null;
    return {
        read: () => {
            try {
                return doc.cookie;
            } catch {
                return '';
            }
        },
        write: (cookie) => {
            try {
                doc.cookie = cookie;
            } catch {
                // A sandboxed document throws on cookie access; the token still lives in storage.
            }
        }
    };
}

/** The token the handoff cookie holds, if there is one. */
export function readTokenHandoff(cookies: CookieJarLike | null = defaultCookieJar()): string | undefined {
    if (cookies === null) return undefined;
    for (const pair of cookies.read().split(';')) {
        const separator = pair.indexOf('=');
        if (separator < 0 || pair.slice(0, separator).trim() !== TOKEN_HANDOFF_COOKIE) continue;
        let value: string;
        try {
            value = decodeURIComponent(pair.slice(separator + 1).trim());
        } catch {
            return undefined;
        }
        return value.length > 0 ? value : undefined;
    }
    return undefined;
}

/**
 * The cookie's attributes. `Secure` because the token must never cross plain http, and because
 * the pairing link is the tailnet's https anyway. `SameSite=Strict` so no other site's request to
 * the daemon carries it. `Path=/` because the page at `/` has to be able to read it back.
 */
function handoffCookie(value: string, maxAgeSeconds: number): string {
    return `${TOKEN_HANDOFF_COOKIE}=${value}; Path=/; Max-Age=${String(maxAgeSeconds)}; Secure; SameSite=Strict`;
}

export function writeTokenHandoff(token: string, cookies: CookieJarLike | null = defaultCookieJar()): void {
    cookies?.write(handoffCookie(encodeURIComponent(token), TOKEN_HANDOFF_MAX_AGE_S));
}

export function clearTokenHandoff(cookies: CookieJarLike | null = defaultCookieJar()): void {
    cookies?.write(handoffCookie('', 0));
}

/**
 * Where this page stands for the handoff:
 *
 *   - `browser-tab`  a browser tab on https: the page a person adds to the Home Screen from, so
 *                    it keeps the cookie in step with the token (written, or cleared without one);
 *   - `home-screen`  launched from the Home Screen: the cookie has done its job by the time this
 *                    page runs (`resolveDaemonTarget` adopted it), so it is deleted;
 *   - `none`         the Electron shell (its window is handed the token and is never added to a
 *                    Home Screen), or plain http, where a `Secure` cookie cannot be set.
 */
export type TokenHandoffContext = 'browser-tab' | 'home-screen' | 'none';

export function tokenHandoffContext(facts: { readonly shell: boolean; readonly standalone: boolean; readonly https: boolean }): TokenHandoffContext {
    if (facts.shell) return 'none';
    if (facts.standalone) return 'home-screen';
    return facts.https ? 'browser-tab' : 'none';
}

/** Run once per page load, after `resolveDaemonTarget` (`main.tsx`). */
export function syncTokenHandoff(token: string | undefined, context: TokenHandoffContext, cookies: CookieJarLike | null = defaultCookieJar()): void {
    if (context === 'home-screen') {
        if (readTokenHandoff(cookies) !== undefined) clearTokenHandoff(cookies);
        return;
    }
    if (context !== 'browser-tab') return;
    if (token === undefined) {
        if (readTokenHandoff(cookies) !== undefined) clearTokenHandoff(cookies);
    } else {
        writeTokenHandoff(token, cookies);
    }
}

/** `localStorage` when the browser allows it (Safari private mode throws on access). */
export function defaultStorage(): StorageLike | null {
    try {
        const storage = (globalThis as { localStorage?: StorageLike }).localStorage;
        return storage ?? null;
    } catch {
        return null;
    }
}

function currentSearch(): string {
    return (globalThis as { location?: { search?: string } }).location?.search ?? '';
}

function read(storage: StorageLike | null, key: string): string | undefined {
    if (storage === null) return undefined;
    try {
        const value = storage.getItem(key);
        return value !== null && value.length > 0 ? value : undefined;
    } catch {
        return undefined;
    }
}

function write(storage: StorageLike | null, key: string, value: string | undefined): void {
    if (storage === null) return;
    try {
        if (value === undefined) storage.removeItem(key);
        else storage.setItem(key, value);
    } catch {
        // A storage quota / private-mode failure must never stop the client from connecting.
    }
}

/**
 * One parameter's resolution: present-and-non-empty wins and is remembered, present-and-empty
 * clears the memory, absent falls back to what was remembered.
 */
function resolveValue(
    params: URLSearchParams,
    name: string,
    storage: StorageLike | null,
    key: string
): { value: string | undefined; fromQuery: boolean } {
    if (!params.has(name)) return { value: read(storage, key), fromQuery: false };
    const raw = params.get(name)?.trim() ?? '';
    if (raw.length === 0) {
        write(storage, key, undefined);
        return { value: undefined, fromQuery: true };
    }
    write(storage, key, raw);
    return { value: raw, fromQuery: true };
}

/**
 * Forget the remembered token.
 *
 * Called when the daemon rejects the handshake for a token reason: the value we remembered is
 * provably wrong (the daemon restarted with a new run dir, the URL was copied from another
 * machine, the token was truncated), and remembering it would poison **every future visit** —
 * an opened `?token=…` link would work once and then the stale value would win again on the
 * next plain reload. Clearing it makes the next `kelpid url` link the source of truth.
 *
 * The handoff cookie goes with it, for the same reason: left behind, it would be adopted again
 * on the next load and refused again, for ever.
 */
export function forgetStoredToken(storage: StorageLike | null = defaultStorage(), cookies: CookieJarLike | null = defaultCookieJar()): void {
    write(storage, TOKEN_STORAGE_KEY, undefined);
    if (readTokenHandoff(cookies) !== undefined) clearTokenHandoff(cookies);
}

/**
 * Remember a token this page was handed some other way than `?token=`: the phone's "Pair this
 * phone" on the refusal screen (`phone/PhoneOriginPairing.tsx`), which reads it off a scanned or
 * pasted pairing link and must not put it in the address bar to get it here.
 */
export function rememberToken(token: string, storage: StorageLike | null = defaultStorage()): void {
    write(storage, TOKEN_STORAGE_KEY, token);
}

export function resolveDaemonTarget(options: ResolveTargetOptions = {}): DaemonTarget {
    const search = options.search ?? currentSearch();
    const storage = options.storage === undefined ? defaultStorage() : options.storage;
    const cookies = options.cookies === undefined ? defaultCookieJar() : options.cookies;
    const params = new URLSearchParams(search);

    const daemon = resolveValue(params, DAEMON_PARAM, storage, DAEMON_STORAGE_KEY);
    let token = resolveValue(params, TOKEN_PARAM, storage, TOKEN_STORAGE_KEY);
    if (params.has(TOKEN_PARAM) && token.value === undefined) {
        // `?token=` cleared the memory; the cookie is memory too.
        if (readTokenHandoff(cookies) !== undefined) clearTokenHandoff(cookies);
    } else if (token.value === undefined) {
        // A Home Screen app's first launch on iOS: Safari's cookie came over, its storage did not.
        const handed = readTokenHandoff(cookies);
        if (handed !== undefined) {
            write(storage, TOKEN_STORAGE_KEY, handed);
            token = { value: handed, fromQuery: false };
        }
    }

    return {
        url: daemon.value,
        token: token.value,
        fromQuery: daemon.fromQuery || token.fromQuery
    };
}

/**
 * The query string with the connection parameters removed, ready for `history.replaceState`.
 * Returns `''` when nothing is left, so the address bar ends up clean rather than with a bare
 * `?`. Any other parameter is preserved untouched.
 */
export function sanitizedSearch(search: string): string {
    const params = new URLSearchParams(search);
    params.delete(DAEMON_PARAM);
    params.delete(TOKEN_PARAM);
    const rest = params.toString();
    return rest.length === 0 ? '' : `?${rest}`;
}

/** A human-readable target for the connection UI ("same origin" when there is no override). */
export function describeTarget(target: DaemonTarget): string {
    return target.url ?? 'this page’s origin';
}
