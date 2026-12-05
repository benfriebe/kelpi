/**
 * Thumbnails of transcript images (CHAT-VIEW.md §3.4 `?size=thumb`, §3.6).
 *
 * A phone shows a transcript's pictures as tiles at most 240 pt wide; a pasted screenshot is
 * 1170 by 2532 and a few MB. So the image route offers a thumbnail: a JPEG at most 640 px on its
 * long edge, made once with macOS's own `sips` and kept in a cache folder under the daemon's data
 * dir, named by the sha256 of the original bytes. The bytes at an offset of an append-only file
 * never change, so a thumbnail never goes stale, and two transcripts holding the same picture
 * share one.
 *
 * Where a thumbnail cannot be made the original is served instead: no `sips` (another OS), a
 * picture `sips` refuses, a conversion that takes too long. A picture already no larger than the
 * edge is served as it is, since a thumbnail of it would only lose quality.
 *
 * Bounded: the folder is kept under 200 MB, the least recently served going first; at most two
 * conversions run at once, and each is stopped after 15 s. The folder holds only files this
 * module named (`<64 hex>.jpg`); anything else in it is left alone and not counted.
 */

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';

import { TRANSCRIPT_WIRE_LIMITS } from '@kelpi/protocol';

export interface ThumbnailSource {
    readonly bytes: Buffer;
    readonly hash: string;
    readonly width: number | null;
    readonly height: number | null;
}

export interface ThumbnailCacheOptions {
    readonly directory: string;
    /** Default 200 MB (§3.6). */
    readonly maxBytes?: number | undefined;
    /** The long edge, default 640. */
    readonly edge?: number | undefined;
    /** The `sips` binary; null when there is none (default: `/usr/bin/sips` on macOS, else null). */
    readonly sips?: string | null | undefined;
    /** Runs the converter; resolves true when it succeeded (tests stub it). */
    readonly run?: ((command: string, args: readonly string[], timeoutMs: number) => Promise<boolean>) | undefined;
    readonly log?: ((line: string) => void) | undefined;
}

export interface ThumbnailCache {
    /** A JPEG of `source` at most `edge` px on its long edge, or null to serve the original. */
    thumbnail(source: ThumbnailSource): Promise<Buffer | null>;
    /** Bytes held (tests). */
    readonly bytes: number;
}

export const DEFAULT_THUMBNAIL_CACHE_BYTES = 200 * 1024 * 1024;
const CONVERT_TIMEOUT_MS = 15_000;
const CONCURRENT_CONVERSIONS = 2;
const NAME = /^[0-9a-f]{64}\.jpg$/;

const runFile = (command: string, args: readonly string[], timeoutMs: number): Promise<boolean> =>
    new Promise((resolve) => {
        execFile(command, [...args], { timeout: timeoutMs, windowsHide: true }, (error) => resolve(error === null));
    });

export function createThumbnailCache(options: ThumbnailCacheOptions): ThumbnailCache {
    const directory = options.directory;
    const maxBytes = options.maxBytes ?? DEFAULT_THUMBNAIL_CACHE_BYTES;
    const edge = options.edge ?? TRANSCRIPT_WIRE_LIMITS.thumbEdge;
    const sips = options.sips === undefined ? (process.platform === 'darwin' ? '/usr/bin/sips' : null) : options.sips;
    const run = options.run ?? runFile;
    const log = options.log ?? (() => {});
    /** name → [size, last served]; insertion order is not relied on, `used` is. */
    const entries = new Map<string, { size: number; used: number }>();
    let total = 0;
    let loaded: Promise<void> | null = null;
    const inFlight = new Map<string, Promise<Buffer | null>>();
    let running = 0;
    const waiting: (() => void)[] = [];
    let warned = false;

    const load = (): Promise<void> => {
        loaded ??= (async () => {
            await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
            for (const name of await fsp.readdir(directory)) {
                if (!NAME.test(name)) continue;
                try {
                    const info = await fsp.stat(join(directory, name));
                    entries.set(name, { size: info.size, used: info.mtimeMs });
                    total += info.size;
                } catch {
                    // gone meanwhile
                }
            }
        })().catch((error: unknown) => {
            log(`transcript thumbnails: cannot use ${directory}: ${error instanceof Error ? error.message : String(error)}`);
        });
        return loaded;
    };

    const evict = async (): Promise<void> => {
        while (total > maxBytes && entries.size > 0) {
            let oldest: string | null = null;
            let at = Infinity;
            for (const [name, entry] of entries) {
                if (entry.used < at) {
                    at = entry.used;
                    oldest = name;
                }
            }
            if (oldest === null) break;
            const entry = entries.get(oldest);
            entries.delete(oldest);
            total -= entry?.size ?? 0;
            await fsp.rm(join(directory, oldest), { force: true }).catch(() => undefined);
        }
    };

    const slot = async (): Promise<() => void> => {
        if (running >= CONCURRENT_CONVERSIONS) await new Promise<void>((resolve) => waiting.push(resolve));
        running += 1;
        return () => {
            running -= 1;
            waiting.shift()?.();
        };
    };

    const make = async (source: ThumbnailSource, name: string): Promise<Buffer | null> => {
        await load();
        const target = join(directory, name);
        const known = entries.get(name);
        if (known !== undefined) {
            try {
                const bytes = await fsp.readFile(target);
                known.used = Date.now();
                return bytes;
            } catch {
                entries.delete(name);
                total -= known.size;
            }
        }
        if (sips === null) return null;
        const release = await slot();
        const stem = join(directory, `${source.hash}.${randomUUID()}`);
        try {
            await fsp.writeFile(`${stem}.src`, source.bytes, { mode: 0o600 });
            // -Z: fit the long edge, keeping the aspect; never enlarges.
            const ok = await run(sips, ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-Z', String(edge), `${stem}.src`, '--out', `${stem}.jpg`], CONVERT_TIMEOUT_MS);
            if (!ok) {
                if (!warned) log(`transcript thumbnails: sips could not convert an image (${source.hash}); serving originals where it fails`);
                warned = true;
                return null;
            }
            const bytes = await fsp.readFile(`${stem}.jpg`);
            if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
            await fsp.rename(`${stem}.jpg`, target);
            entries.set(name, { size: bytes.length, used: Date.now() });
            total += bytes.length;
            await evict();
            return bytes;
        } catch (error) {
            log(`transcript thumbnails: ${error instanceof Error ? error.message : String(error)}`);
            return null;
        } finally {
            release();
            await fsp.rm(`${stem}.src`, { force: true }).catch(() => undefined);
            await fsp.rm(`${stem}.jpg`, { force: true }).catch(() => undefined);
        }
    };

    return {
        async thumbnail(source) {
            if (!/^[0-9a-f]{64}$/.test(source.hash)) return null;
            if (source.width !== null && source.height !== null && Math.max(source.width, source.height) <= edge) return null;
            const name = `${source.hash}.jpg`;
            let pending = inFlight.get(name);
            if (pending === undefined) {
                pending = make(source, name).finally(() => inFlight.delete(name));
                inFlight.set(name, pending);
            }
            return pending;
        },
        get bytes() {
            return total;
        }
    };
}
