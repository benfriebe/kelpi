/**
 * The thumbnail cache (CHAT-VIEW.md §3.4, §3.6): made once per picture, kept under its cap with
 * the least recently served going first, the original served where none can be made.
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createThumbnailCache, type ThumbnailSource } from './thumbs.js';

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
    const dir = fs.mkdtempSync(join(tmpdir(), 'kelpi-thumbs-'));
    dirs.push(dir);
    return join(dir, 'thumbs');
}

function source(seed: string, width = 1200, height = 800): ThumbnailSource {
    const bytes = Buffer.from(`picture ${seed}`);
    return { bytes, hash: createHash('sha256').update(bytes).digest('hex'), width, height };
}

/** A converter that writes a JPEG of `size` bytes at --out. */
function fakeSips(size = 1000): { calls: string[][]; run: (command: string, args: readonly string[]) => Promise<boolean> } {
    const calls: string[][] = [];
    return {
        calls,
        run: async (_command, args) => {
            calls.push([...args]);
            const out = Buffer.alloc(size, 0x20);
            out[0] = 0xff;
            out[1] = 0xd8;
            fs.writeFileSync(args[args.length - 1] as string, out);
            return true;
        }
    };
}

describe('thumbnails', () => {
    it('are made once per picture, even when asked for twice at once', async () => {
        const sips = fakeSips();
        const cache = createThumbnailCache({ directory: folder(), sips: '/fake/sips', run: sips.run });
        const picture = source('a');
        const [one, two] = await Promise.all([cache.thumbnail(picture), cache.thumbnail(picture)]);
        expect(one?.length).toBe(1000);
        expect(two?.equals(one as Buffer)).toBe(true);
        expect(await cache.thumbnail(picture)).not.toBeNull();
        expect(sips.calls).toHaveLength(1);
        expect(sips.calls[0]).toEqual(expect.arrayContaining(['-s', 'format', 'jpeg', '-Z', '640']));
    });

    it('keep under the cap, the least recently served going first', async () => {
        const directory = folder();
        const sips = fakeSips(1000);
        const cache = createThumbnailCache({ directory, maxBytes: 2500, sips: '/fake/sips', run: sips.run });
        await cache.thumbnail(source('a'));
        await new Promise((resolve) => setTimeout(resolve, 5));
        await cache.thumbnail(source('b'));
        await new Promise((resolve) => setTimeout(resolve, 5));
        await cache.thumbnail(source('a'));
        await new Promise((resolve) => setTimeout(resolve, 5));
        await cache.thumbnail(source('c'));
        expect(cache.bytes).toBeLessThanOrEqual(2500);
        const names = fs.readdirSync(directory).sort();
        expect(names).toEqual([`${source('a').hash}.jpg`, `${source('c').hash}.jpg`].sort());
    });

    it('count what an earlier daemon left, and nothing that is not theirs', async () => {
        const directory = folder();
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(join(directory, `${'0'.repeat(64)}.jpg`), Buffer.alloc(700));
        fs.writeFileSync(join(directory, 'notes.txt'), 'not mine');
        const cache = createThumbnailCache({ directory, maxBytes: 1500, sips: '/fake/sips', run: fakeSips(1000).run });
        await cache.thumbnail(source('a'));
        expect(fs.existsSync(join(directory, `${'0'.repeat(64)}.jpg`))).toBe(false);
        expect(fs.existsSync(join(directory, 'notes.txt'))).toBe(true);
    });

    it('fall back to the original: small already, no sips, a failed or bogus conversion, a bad hash', async () => {
        const failing = createThumbnailCache({ directory: folder(), sips: '/fake/sips', run: async () => false });
        expect(await failing.thumbnail(source('a'))).toBeNull();
        const none = createThumbnailCache({ directory: folder(), sips: null });
        expect(await none.thumbnail(source('a'))).toBeNull();
        const small = fakeSips();
        const cache = createThumbnailCache({ directory: folder(), sips: '/fake/sips', run: small.run });
        expect(await cache.thumbnail(source('tiny', 640, 400))).toBeNull();
        expect(small.calls).toHaveLength(0);
        expect(await cache.thumbnail({ ...source('x'), hash: '../../evil' })).toBeNull();
        const bogus = createThumbnailCache({
            directory: folder(),
            sips: '/fake/sips',
            run: async (_c, args) => {
                fs.writeFileSync(args[args.length - 1] as string, 'not a jpeg');
                return true;
            }
        });
        expect(await bogus.thumbnail(source('a'))).toBeNull();
    });
});
