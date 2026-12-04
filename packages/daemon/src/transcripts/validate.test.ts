import * as fs from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

import { afterEach, describe, expect, it } from 'vitest';

import { claudeFirstLine, fakeHome, uuidV7, type FakeHome } from './testing.js';
import { checkTranscriptPath, isInside, isTranscriptFileName } from './validate.js';

const SESSION = '0b6f2f1e-3c4d-4e5f-8a9b-0c1d2e3f4a5b';
const OTHER = '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d';
const THREAD = uuidV7(Date.UTC(2026, 11, 5, 8, 0, 0));

const homes: FakeHome[] = [];
function home(): FakeHome {
    const created = fakeHome();
    homes.push(created);
    return created;
}
afterEach(() => {
    for (const created of homes.splice(0)) created.cleanup();
});

const claudeRoot = (h: FakeHome, configDir = '.claude'): string => join(h.home, configDir, 'projects');
const codexRoot = (h: FakeHome): string => join(h.home, '.codex', 'sessions');

describe('checkTranscriptPath: what passes', () => {
    it('takes a Claude transcript named for the session inside the profile projects folder, symlinks resolved', () => {
        const h = home();
        const path = h.claude(SESSION);
        const check = checkTranscriptPath({ path, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) });
        expect(check).toMatchObject({ ok: true, path: fs.realpathSync(path) });
        if (check.ok) expect(check.path.startsWith(h.real)).toBe(true);
    });

    it('takes a Codex rollout named for the thread inside sessions, its session_meta naming the thread', () => {
        const h = home();
        const path = h.codex(THREAD);
        expect(checkTranscriptPath({ path, agent: 'codex', sessionID: THREAD, root: codexRoot(h) })).toMatchObject({
            ok: true,
            path: fs.realpathSync(path)
        });
    });

    it('takes an empty file: the agent has just created it', () => {
        const h = home();
        const path = h.claude(SESSION);
        fs.writeFileSync(path, '');
        expect(checkTranscriptPath({ path, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) }).ok).toBe(true);
    });

    it('takes a first line still being written when its start is the agent format', () => {
        const h = home();
        const path = h.codex(THREAD);
        fs.writeFileSync(path, `{"timestamp":"2026-12-05T08:00:00Z","type":"session_meta","payload":{"id":"${THREAD}"`);
        expect(checkTranscriptPath({ path, agent: 'codex', sessionID: THREAD, root: codexRoot(h) }).ok).toBe(true);
    });

    it('takes a link INSIDE the folder to the right file, and keeps the real path', () => {
        const h = home();
        const real = h.claude(SESSION);
        const link = join(h.outside, `${SESSION}.jsonl`);
        fs.symlinkSync(real, link);
        expect(checkTranscriptPath({ path: link, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })).toMatchObject({
            ok: true,
            path: fs.realpathSync(real)
        });
    });

    it('takes a transcript under a config dir reached through a symlinked folder', () => {
        const h = home();
        const path = h.claude(SESSION, { configDir: '.claude_2' });
        const aliased = join(h.home, 'alias');
        fs.symlinkSync(join(h.home, '.claude_2'), aliased);
        const viaAlias = join(aliased, 'projects', '-work-app', `${SESSION}.jsonl`);
        expect(checkTranscriptPath({ path: viaAlias, agent: 'claude', sessionID: SESSION, root: claudeRoot(h, '.claude_2') })).toMatchObject({
            ok: true,
            path: fs.realpathSync(path)
        });
    });
});

describe('checkTranscriptPath: a forged path is refused', () => {
    it('refuses traversal outright, even when it would land on the right file', () => {
        const h = home();
        expect(fs.existsSync(h.claude(SESSION))).toBe(true);
        // String concatenation, not `join`, which would resolve the `..` away before the check.
        const raw = `${claudeRoot(h)}/-work-app/../-work-app/${SESSION}.jsonl`;
        expect(checkTranscriptPath({ path: raw, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })).toEqual({ ok: false, reason: 'malformed' });
        expect(
            checkTranscriptPath({ path: `${claudeRoot(h)}/../../../../etc/${SESSION}.jsonl`, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })
        ).toEqual({ ok: false, reason: 'malformed' });
    });

    it('refuses a symlink named for the session that escapes the folder', () => {
        const h = home();
        const secret = join(h.outside, 'secret.jsonl');
        fs.writeFileSync(secret, `${claudeFirstLine(SESSION)}\n`);
        const folder = join(claudeRoot(h), '-work-app');
        fs.mkdirSync(folder, { recursive: true });
        const link = join(folder, `${SESSION}.jsonl`);
        fs.symlinkSync(secret, link);
        expect(checkTranscriptPath({ path: link, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })).toEqual({
            ok: false,
            reason: 'outside-root'
        });
    });

    it('refuses a project folder that is a symlink out of the root', () => {
        const h = home();
        fs.writeFileSync(join(h.outside, `${SESSION}.jsonl`), `${claudeFirstLine(SESSION)}\n`);
        fs.mkdirSync(claudeRoot(h), { recursive: true });
        fs.symlinkSync(h.outside, join(claudeRoot(h), '-escape'));
        expect(
            checkTranscriptPath({ path: join(claudeRoot(h), '-escape', `${SESSION}.jsonl`), agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })
        ).toEqual({ ok: false, reason: 'outside-root' });
    });

    it('refuses a symlink named for this session that points at another session inside the folder', () => {
        const h = home();
        const other = h.claude(OTHER);
        const link = join(claudeRoot(h), '-work-app', `${SESSION}.jsonl`);
        fs.symlinkSync(other, link);
        expect(checkTranscriptPath({ path: link, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })).toEqual({
            ok: false,
            reason: 'wrong-name'
        });
    });

    it('refuses another session id: by name, and by a first record naming another session', () => {
        const h = home();
        const other = h.claude(OTHER);
        expect(checkTranscriptPath({ path: other, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })).toEqual({
            ok: false,
            reason: 'wrong-name'
        });
        const renamed = h.claude(SESSION, { firstLine: claudeFirstLine(OTHER) });
        expect(checkTranscriptPath({ path: renamed, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })).toEqual({
            ok: false,
            reason: 'not-a-transcript'
        });
        const thread = uuidV7(Date.UTC(2026, 11, 5, 9, 0, 0));
        const rollout = h.codex(thread, { firstLine: JSON.stringify({ type: 'session_meta', payload: { id: THREAD } }) });
        expect(checkTranscriptPath({ path: rollout, agent: 'codex', sessionID: thread, root: codexRoot(h) })).toEqual({
            ok: false,
            reason: 'not-a-transcript'
        });
    });

    it('refuses a file outside the roots, and another profile root than the pane profile', () => {
        const h = home();
        const elsewhere = join(h.outside, `${SESSION}.jsonl`);
        fs.writeFileSync(elsewhere, `${claudeFirstLine(SESSION)}\n`);
        expect(checkTranscriptPath({ path: elsewhere, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })).toEqual({
            ok: false,
            reason: 'outside-root'
        });
        const otherProfile = h.claude(SESSION, { configDir: '.claude_2' });
        expect(checkTranscriptPath({ path: otherProfile, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })).toEqual({
            ok: false,
            reason: 'outside-root'
        });
        // A Claude transcript is not a Codex one, even named for the thread.
        expect(checkTranscriptPath({ path: h.claude(THREAD), agent: 'codex', sessionID: THREAD, root: codexRoot(h) }).ok).toBe(false);
    });

    it('refuses what is not a regular file: a directory, a FIFO (without hanging)', () => {
        const h = home();
        const dir = join(claudeRoot(h), '-work-app', `${SESSION}.jsonl`);
        fs.mkdirSync(dir, { recursive: true });
        expect(checkTranscriptPath({ path: dir, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })).toEqual({
            ok: false,
            reason: 'not-a-file'
        });
        const fifo = join(claudeRoot(h), '-fifo', `${SESSION}.jsonl`);
        fs.mkdirSync(join(fifo, '..'), { recursive: true });
        execFileSync('mkfifo', [fifo]);
        expect(checkTranscriptPath({ path: fifo, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })).toEqual({
            ok: false,
            reason: 'not-a-file'
        });
        const loop = join(claudeRoot(h), '-loop', `${SESSION}.jsonl`);
        fs.mkdirSync(join(loop, '..'), { recursive: true });
        fs.symlinkSync(loop, loop);
        expect(checkTranscriptPath({ path: loop, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })).toEqual({
            ok: false,
            reason: 'not-a-file'
        });
    });

    it('refuses malformed paths and session ids', () => {
        const h = home();
        const root = claudeRoot(h);
        const refuse = (path: string, sessionID = SESSION): unknown => checkTranscriptPath({ path, agent: 'claude', sessionID, root });
        expect(refuse(`relative/${SESSION}.jsonl`)).toEqual({ ok: false, reason: 'malformed' });
        expect(refuse(`${root}/-work-app/${SESSION}.json`)).toEqual({ ok: false, reason: 'malformed' });
        expect(refuse(`${root}/-work-app/${SESSION}\0.jsonl`)).toEqual({ ok: false, reason: 'malformed' });
        expect(refuse(`${root}/${'x'.repeat(5000)}/${SESSION}.jsonl`)).toEqual({ ok: false, reason: 'malformed' });
        expect(refuse(`${root}/-work-app/...jsonl`, '..')).toEqual({ ok: false, reason: 'bad-session-id' });
        expect(refuse(`${root}/-work-app/x.jsonl`, 'a/b')).toEqual({ ok: false, reason: 'bad-session-id' });
        expect(checkTranscriptPath({ path: `${root}/-work-app/${SESSION}.jsonl`, agent: 'claude', sessionID: SESSION, root: null })).toEqual({
            ok: false,
            reason: 'no-root'
        });
    });
});

describe('checkTranscriptPath: no file yet', () => {
    it('is missing (waited for) when right by name and place', () => {
        const h = home();
        const path = join(claudeRoot(h), '-work-app', `${SESSION}.jsonl`);
        expect(checkTranscriptPath({ path, agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })).toEqual({ ok: false, reason: 'missing' });
    });

    it('is refused when it would be outside the folder', () => {
        const h = home();
        expect(
            checkTranscriptPath({ path: join(h.outside, 'nope', `${SESSION}.jsonl`), agent: 'claude', sessionID: SESSION, root: claudeRoot(h) })
        ).toEqual({ ok: false, reason: 'outside-root' });
    });
});

describe('names', () => {
    it('matches each agent file name to its id', () => {
        expect(isTranscriptFileName('claude', SESSION, `${SESSION}.jsonl`)).toBe(true);
        expect(isTranscriptFileName('claude', SESSION, `agent-${SESSION}.jsonl`)).toBe(false);
        expect(isTranscriptFileName('codex', THREAD, `rollout-2026-12-05T08-00-00-${THREAD}.jsonl`)).toBe(true);
        expect(isTranscriptFileName('codex', THREAD, `rollout-${THREAD}.jsonl`)).toBe(false);
        expect(isTranscriptFileName('codex', THREAD, `${THREAD}.jsonl`)).toBe(false);
    });

    it('isInside is strict and not fooled by a sibling with the same prefix', () => {
        expect(isInside('/a/projects', '/a/projects/x/y.jsonl')).toBe(true);
        expect(isInside('/a/projects', '/a/projects')).toBe(false);
        expect(isInside('/a/projects', '/a/projects-evil/y.jsonl')).toBe(false);
        expect(isInside('/a/projects', '/a/projects/..foo/y.jsonl')).toBe(true);
    });
});
