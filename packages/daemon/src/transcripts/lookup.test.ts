import * as fs from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { claudeProjectFolder, codexDayFolder, createTranscriptLookup, uuidV7Millis } from './lookup.js';
import { CLAUDE_FOLDER, fakeHome, uuidV7, type FakeHome } from './testing.js';

const SESSION = '0b6f2f1e-3c4d-4e5f-8a9b-0c1d2e3f4a5b';

const homes: FakeHome[] = [];
function home(): FakeHome {
    const created = fakeHome();
    homes.push(created);
    return created;
}
afterEach(() => {
    for (const created of homes.splice(0)) created.cleanup();
});

/** A projects folder with `count` other project folders, like a well-used config dir. */
function crowd(h: FakeHome, configDir: string, count: number): void {
    for (let index = 0; index < count; index += 1) {
        fs.mkdirSync(join(h.home, configDir, 'projects', `-work-other-${String(index)}`), { recursive: true });
    }
}

describe('Claude Code: by session id', () => {
    it('names the project folder the way Claude Code does', () => {
        expect(claudeProjectFolder('/Users/me/code/kelpi')).toBe('-Users-me-code-kelpi');
        expect(claudeProjectFolder('/work/my app.v2')).toBe('-work-my-app-v2');
    });

    it('tries the pane working directory first: one probe, no listing', async () => {
        const h = home();
        crowd(h, '.claude', 50);
        const path = h.claude(SESSION);
        const lookup = createTranscriptLookup();
        const found = await lookup.find({ agent: 'claude', sessionID: SESSION, root: join(h.home, '.claude', 'projects'), cwds: ['/work/app'] });
        expect(found?.path).toBe(fs.realpathSync(path));
        expect(lookup.stats).toEqual({ listings: 0, probes: 1 });
    });

    it('falls back to one probe per project folder when the directory gives no hint', async () => {
        const h = home();
        crowd(h, '.claude', 40);
        const path = h.claude(SESSION, { folder: '-somewhere-else' });
        const lookup = createTranscriptLookup();
        const found = await lookup.find({ agent: 'claude', sessionID: SESSION, root: join(h.home, '.claude', 'projects'), cwds: ['/work/app'] });
        expect(found?.path).toBe(fs.realpathSync(path));
        expect(lookup.stats.listings).toBe(1);
        expect(lookup.stats.probes).toBeLessThanOrEqual(43);
    });

    it('searches only the profile root it is given', async () => {
        const h = home();
        h.claude(SESSION, { configDir: '.claude_2' });
        const lookup = createTranscriptLookup();
        expect(await lookup.find({ agent: 'claude', sessionID: SESSION, root: join(h.home, '.claude', 'projects') })).toBeNull();
        const found = await lookup.find({ agent: 'claude', sessionID: SESSION, root: join(h.home, '.claude_2', 'projects') });
        expect(found?.path).toBe(fs.realpathSync(join(h.home, '.claude_2', 'projects', CLAUDE_FOLDER, `${SESSION}.jsonl`)));
    });

    it('keeps what it found: a repeat costs one re-check, no listing and no probe', async () => {
        const h = home();
        crowd(h, '.claude', 20);
        h.claude(SESSION, { folder: '-somewhere-else' });
        const lookup = createTranscriptLookup();
        const request = { agent: 'claude' as const, sessionID: SESSION, root: join(h.home, '.claude', 'projects') };
        await lookup.find(request);
        const before = { ...lookup.stats };
        expect((await lookup.find(request))?.ok).toBe(true);
        expect(lookup.stats).toEqual(before);
    });

    it('does not remember a miss: the file that appears later is found, and the folder list is re-read only when it changed', async () => {
        const h = home();
        crowd(h, '.claude', 5);
        const lookup = createTranscriptLookup();
        const request = { agent: 'claude' as const, sessionID: SESSION, root: join(h.home, '.claude', 'projects') };
        expect(await lookup.find(request)).toBeNull();
        expect(await lookup.find(request)).toBeNull();
        // Same folders: the cached list was reused.
        expect(lookup.stats.listings).toBe(1);
        h.claude(SESSION, { folder: '-work-other-3' });
        expect((await lookup.find(request))?.ok).toBe(true);
    });

    it('refuses what the hooks would refuse: a link out of the root named for the session', async () => {
        const h = home();
        const secret = join(h.outside, `${SESSION}.jsonl`);
        fs.writeFileSync(secret, '{"type":"mode"}\n');
        fs.mkdirSync(join(h.home, '.claude', 'projects', CLAUDE_FOLDER), { recursive: true });
        fs.symlinkSync(secret, join(h.home, '.claude', 'projects', CLAUDE_FOLDER, `${SESSION}.jsonl`));
        const lookup = createTranscriptLookup();
        expect(await lookup.find({ agent: 'claude', sessionID: SESSION, root: join(h.home, '.claude', 'projects'), cwds: ['/work/app'] })).toBeNull();
    });
});

describe('Codex: by thread id', () => {
    it('reads the creation time a UUIDv7 carries', () => {
        const millis = Date.UTC(2026, 11, 5, 8, 0, 0);
        expect(uuidV7Millis(uuidV7(millis))).toBe(millis);
        expect(uuidV7Millis(SESSION)).toBeNull();
    });

    it('goes straight to the day folder of a UUIDv7 thread id', async () => {
        const h = home();
        const thread = uuidV7(Date.UTC(2026, 10, 20, 12, 0, 0));
        // Other days exist; none is listed.
        for (const day of ['01', '02', '03']) fs.mkdirSync(join(h.home, '.codex', 'sessions', '2026', '11', day), { recursive: true });
        const path = h.codex(thread);
        const lookup = createTranscriptLookup();
        const found = await lookup.find({ agent: 'codex', sessionID: thread, root: join(h.home, '.codex', 'sessions') });
        expect(found?.path).toBe(fs.realpathSync(path));
        expect(lookup.stats.listings).toBe(1);
    });

    it('finds a rollout a day off its id (written after midnight)', async () => {
        const h = home();
        const millis = Date.UTC(2026, 10, 20, 12, 0, 0);
        const thread = uuidV7(millis);
        const path = h.codex(thread, { day: codexDayFolder(millis + 24 * 60 * 60 * 1000) });
        const lookup = createTranscriptLookup();
        expect((await lookup.find({ agent: 'codex', sessionID: thread, root: join(h.home, '.codex', 'sessions') }))?.path).toBe(
            fs.realpathSync(path)
        );
    });

    it('walks the date folders newest first for an id that carries no time', async () => {
        const h = home();
        const thread = '5f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f';
        const path = h.codex(thread, { day: ['2025', '03', '04'] });
        for (const [year, month, day] of [['2026', '12', '01'], ['2026', '01', '15'], ['2025', '07', '30']]) {
            fs.mkdirSync(join(h.home, '.codex', 'sessions', year as string, month as string, day as string), { recursive: true });
        }
        const lookup = createTranscriptLookup();
        const request = { agent: 'codex' as const, sessionID: thread, root: join(h.home, '.codex', 'sessions') };
        expect((await lookup.find(request))?.path).toBe(fs.realpathSync(path));
        // Found once, kept: the second costs no listing.
        const listings = lookup.stats.listings;
        expect((await lookup.find(request))?.ok).toBe(true);
        expect(lookup.stats.listings).toBe(listings);
    });

    it('is null for a thread with no rollout yet (Codex writes it at the first prompt)', async () => {
        const h = home();
        const lookup = createTranscriptLookup();
        expect(await lookup.find({ agent: 'codex', sessionID: uuidV7(Date.now()), root: join(h.home, '.codex', 'sessions') })).toBeNull();
    });
});
