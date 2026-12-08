import { describe, expect, it } from 'vitest';

import {
    DAEMON_STORAGE_KEY,
    TOKEN_HANDOFF_COOKIE,
    TOKEN_STORAGE_KEY,
    describeTarget,
    forgetStoredToken,
    readTokenHandoff,
    rememberToken,
    resolveDaemonTarget,
    sanitizedSearch,
    syncTokenHandoff,
    tokenHandoffContext,
    type CookieJarLike,
    type StorageLike
} from './config';

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { readonly data: Map<string, string> } {
    const data = new Map(Object.entries(initial));
    return {
        data,
        getItem: (key) => data.get(key) ?? null,
        setItem: (key, value) => {
            data.set(key, value);
        },
        removeItem: (key) => {
            data.delete(key);
        }
    };
}

/**
 * `document.cookie`'s two halves, kept honestly: an assignment sets or (with `Max-Age=0`) deletes
 * one cookie and its attributes are remembered, a read lists `name=value` pairs only.
 */
function memoryCookies(initial: Record<string, string> = {}): CookieJarLike & {
    readonly values: Map<string, string>;
    readonly attributes: Map<string, string>;
    readonly writes: string[];
} {
    const values = new Map(Object.entries(initial));
    const attributes = new Map<string, string>();
    const writes: string[] = [];
    return {
        values,
        attributes,
        writes,
        read: () => [...values].map(([name, value]) => `${name}=${value}`).join('; '),
        write: (cookie) => {
            writes.push(cookie);
            const [pair = '', ...rest] = cookie.split(';');
            const separator = pair.indexOf('=');
            const name = pair.slice(0, separator).trim();
            if (/max-age=0(\b|$)/i.test(rest.join(';'))) {
                values.delete(name);
                attributes.delete(name);
                return;
            }
            values.set(name, pair.slice(separator + 1).trim());
            attributes.set(name, rest.map((part) => part.trim()).join('; '));
        }
    };
}

describe('resolveDaemonTarget', () => {
    it('defaults to same-origin with no token', () => {
        const target = resolveDaemonTarget({ search: '', storage: null });
        expect(target).toEqual({ url: undefined, token: undefined, fromQuery: false });
        expect(describeTarget(target)).toContain('origin');
    });

    it('takes the query parameters and remembers them', () => {
        const storage = memoryStorage();
        const target = resolveDaemonTarget({
            search: '?daemon=http://127.0.0.1:19470&token=abc',
            storage
        });

        expect(target).toEqual({ url: 'http://127.0.0.1:19470', token: 'abc', fromQuery: true });
        expect(storage.data.get(DAEMON_STORAGE_KEY)).toBe('http://127.0.0.1:19470');
        expect(storage.data.get(TOKEN_STORAGE_KEY)).toBe('abc');
    });

    it('falls back to the remembered values on a later load', () => {
        const storage = memoryStorage({
            [DAEMON_STORAGE_KEY]: 'http://127.0.0.1:19470',
            [TOKEN_STORAGE_KEY]: 'abc'
        });
        expect(resolveDaemonTarget({ search: '', storage })).toEqual({
            url: 'http://127.0.0.1:19470',
            token: 'abc',
            fromQuery: false
        });
    });

    it('clears a remembered value with an empty parameter', () => {
        const storage = memoryStorage({ [DAEMON_STORAGE_KEY]: 'http://stale', [TOKEN_STORAGE_KEY]: 'old' });
        const target = resolveDaemonTarget({ search: '?daemon=&token=', storage });

        expect(target).toEqual({ url: undefined, token: undefined, fromQuery: true });
        expect(storage.data.has(DAEMON_STORAGE_KEY)).toBe(false);
        expect(storage.data.has(TOKEN_STORAGE_KEY)).toBe(false);
    });

    it('survives a storage that throws (private mode)', () => {
        const hostile: StorageLike = {
            getItem: () => {
                throw new Error('denied');
            },
            setItem: () => {
                throw new Error('denied');
            },
            removeItem: () => {
                throw new Error('denied');
            }
        };
        expect(resolveDaemonTarget({ search: '?token=abc', storage: hostile })).toEqual({
            url: undefined,
            token: 'abc',
            fromQuery: true
        });
    });
});

describe('forgetStoredToken', () => {
    it('drops the remembered token and leaves the daemon override alone', () => {
        const storage = memoryStorage({ [DAEMON_STORAGE_KEY]: 'http://127.0.0.1:19470', [TOKEN_STORAGE_KEY]: 'stale' });
        forgetStoredToken(storage);
        expect(storage.data.has(TOKEN_STORAGE_KEY)).toBe(false);
        // Which daemon to talk to is still right; only the credential was wrong.
        expect(storage.data.get(DAEMON_STORAGE_KEY)).toBe('http://127.0.0.1:19470');
    });

    it('lets the next visit with a good ?token= win', () => {
        const storage = memoryStorage({ [TOKEN_STORAGE_KEY]: 'stale' });
        forgetStoredToken(storage);
        expect(resolveDaemonTarget({ search: '', storage }).token).toBeUndefined();
        expect(resolveDaemonTarget({ search: '?token=fresh', storage }).token).toBe('fresh');
        expect(storage.data.get(TOKEN_STORAGE_KEY)).toBe('fresh');
    });

    it('is a no-op without storage, and survives one that throws', () => {
        expect(() => forgetStoredToken(null)).not.toThrow();
        expect(() =>
            forgetStoredToken({
                getItem: () => null,
                setItem: () => {},
                removeItem: () => {
                    throw new Error('denied');
                }
            })
        ).not.toThrow();
    });
});

describe('sanitizedSearch', () => {
    it('strips the credentials and keeps everything else', () => {
        expect(sanitizedSearch('?daemon=x&token=y')).toBe('');
        expect(sanitizedSearch('?token=y&debug=1')).toBe('?debug=1');
        expect(sanitizedSearch('')).toBe('');
    });
});

describe('the token handoff cookie (#507)', () => {
    it('is adopted when storage has no token, and moved into storage', () => {
        const storage = memoryStorage();
        const cookies = memoryCookies({ other: '1', [TOKEN_HANDOFF_COOKIE]: 'kd_abc' });
        const target = resolveDaemonTarget({ search: '', storage, cookies });

        // Not `fromQuery`: there is nothing in the address bar to strip.
        expect(target).toEqual({ url: undefined, token: 'kd_abc', fromQuery: false });
        expect(storage.data.get(TOKEN_STORAGE_KEY)).toBe('kd_abc');
    });

    it('loses to storage and to the query string', () => {
        const cookies = memoryCookies({ [TOKEN_HANDOFF_COOKIE]: 'from-cookie' });
        expect(resolveDaemonTarget({ search: '', storage: memoryStorage({ [TOKEN_STORAGE_KEY]: 'stored' }), cookies }).token).toBe('stored');
        expect(resolveDaemonTarget({ search: '?token=linked', storage: memoryStorage(), cookies }).token).toBe('linked');
    });

    it('is cleared by an explicitly empty ?token=, like the stored one', () => {
        const storage = memoryStorage({ [TOKEN_STORAGE_KEY]: 'old' });
        const cookies = memoryCookies({ [TOKEN_HANDOFF_COOKIE]: 'old' });
        expect(resolveDaemonTarget({ search: '?token=', storage, cookies }).token).toBeUndefined();
        expect(cookies.values.has(TOKEN_HANDOFF_COOKIE)).toBe(false);
        // And it does not come back on the next plain load.
        expect(resolveDaemonTarget({ search: '', storage, cookies }).token).toBeUndefined();
    });

    it('reads its own cookie among others, decoded, and ignores an empty or garbled one', () => {
        expect(readTokenHandoff(memoryCookies({ a: '1', [TOKEN_HANDOFF_COOKIE]: 'kd_a%2Bb', b: '2' }))).toBe('kd_a+b');
        expect(readTokenHandoff(memoryCookies({ [`${TOKEN_HANDOFF_COOKIE}-x`]: 'nope' }))).toBeUndefined();
        expect(readTokenHandoff(memoryCookies({ [TOKEN_HANDOFF_COOKIE]: '' }))).toBeUndefined();
        expect(readTokenHandoff(memoryCookies({ [TOKEN_HANDOFF_COOKIE]: '%E0%A4%A' }))).toBeUndefined();
        expect(readTokenHandoff(null)).toBeUndefined();
    });

    it('goes when the daemon refuses the token, so it cannot be adopted again', () => {
        const storage = memoryStorage({ [TOKEN_STORAGE_KEY]: 'stale' });
        const cookies = memoryCookies({ [TOKEN_HANDOFF_COOKIE]: 'stale' });
        forgetStoredToken(storage, cookies);
        expect(cookies.values.has(TOKEN_HANDOFF_COOKIE)).toBe(false);
        expect(resolveDaemonTarget({ search: '', storage, cookies }).token).toBeUndefined();
    });

    it('is decided from where the page runs', () => {
        expect(tokenHandoffContext({ shell: false, standalone: false, https: true })).toBe('browser-tab');
        expect(tokenHandoffContext({ shell: false, standalone: true, https: true })).toBe('home-screen');
        // Plain http cannot hold a Secure cookie, and the shell is never added to a Home Screen.
        expect(tokenHandoffContext({ shell: false, standalone: false, https: false })).toBe('none');
        expect(tokenHandoffContext({ shell: true, standalone: false, https: true })).toBe('none');
    });

    it('is written by a browser tab, Secure and SameSite=Strict, on every load', () => {
        const cookies = memoryCookies();
        syncTokenHandoff('kd_a+b', 'browser-tab', cookies);
        syncTokenHandoff('kd_a+b', 'browser-tab', cookies);
        expect(readTokenHandoff(cookies)).toBe('kd_a+b');
        expect(cookies.writes).toHaveLength(2);
        const attributes = cookies.attributes.get(TOKEN_HANDOFF_COOKIE) ?? '';
        expect(attributes).toContain('Path=/');
        expect(attributes).toContain('Secure');
        expect(attributes).toContain('SameSite=Strict');
        expect(attributes).toMatch(/Max-Age=\d{7,}/);
    });

    it('is cleared by a browser tab that has no token', () => {
        const cookies = memoryCookies({ [TOKEN_HANDOFF_COOKIE]: 'old' });
        syncTokenHandoff(undefined, 'browser-tab', cookies);
        expect(cookies.values.has(TOKEN_HANDOFF_COOKIE)).toBe(false);
    });

    it('is deleted by the Home Screen app once it has been adopted, and never written there', () => {
        const storage = memoryStorage();
        const cookies = memoryCookies({ [TOKEN_HANDOFF_COOKIE]: 'kd_abc' });
        const target = resolveDaemonTarget({ search: '', storage, cookies });
        syncTokenHandoff(target.token, 'home-screen', cookies);
        expect(cookies.values.has(TOKEN_HANDOFF_COOKIE)).toBe(false);
        // The relaunch after a force-quit reads the app's own storage.
        expect(resolveDaemonTarget({ search: '', storage, cookies }).token).toBe('kd_abc');
        syncTokenHandoff('kd_abc', 'home-screen', cookies);
        expect(cookies.values.has(TOKEN_HANDOFF_COOKIE)).toBe(false);
    });

    it('is left alone in the shell and on http', () => {
        const cookies = memoryCookies();
        syncTokenHandoff('kd_abc', 'none', cookies);
        expect(cookies.writes).toEqual([]);
    });
});

describe('rememberToken', () => {
    it('keeps a token handed over without a URL, for the next load to find', () => {
        const storage = memoryStorage();
        rememberToken('kd_paired', storage);
        expect(resolveDaemonTarget({ search: '', storage, cookies: null }).token).toBe('kd_paired');
    });
});
