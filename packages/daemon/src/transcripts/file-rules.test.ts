/**
 * The files a phone may open from Chat (`transcript-file`, CHAT-VIEW.md §4 rule 4, phone Chat
 * T6): the secret list, the path shape, and the whole check over a real folder of synthetic
 * files: named or inside the workspace, symlinks out and into secrets, traversal, size caps,
 * what is not a regular file, and the kind each file is shown as. And `checkOpenFile`, the same
 * rules for a paired device's `open` ("Open on the Mac"): no cap and no sniffing, a regular file.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { TRANSCRIPT_WIRE_LIMITS } from '@kelpi/protocol';

import { checkDiffTarget, checkOpenFile, checkViewerFile, isPlainAbsolutePath, readViewerFile, secretFolderReason, secretReason, usableRoots, type SecretRules } from './file-rules.js';

const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFUlEQVR4nGP8z8Dwn4GBgYGJAQoAKAkBAQ1ZYWkAAAAASUVORK5CYII=',
    'base64'
);

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A home with a workspace and an outside folder, all synthetic, real paths throughout. */
function sandbox() {
    const home = fs.realpathSync(fs.mkdtempSync(join(os.tmpdir(), 'kelpi-files-')));
    cleanups.push(() => fs.rmSync(home, { recursive: true, force: true }));
    const workspace = join(home, 'paddock-map');
    const outside = join(home, 'elsewhere');
    fs.mkdirSync(join(workspace, 'docs'), { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    const write = (file: string, body: string | Buffer): string => {
        fs.mkdirSync(join(file, '..'), { recursive: true });
        fs.writeFileSync(file, body);
        return file;
    };
    const rules: SecretRules = { home, agentConfigDirs: [join(home, '.claude_2')], kelpiDirs: [join(home, 'Library', 'Application Support', 'kelpid')] };
    return { home, workspace, outside, write, rules };
}

const never = async (): Promise<boolean> => false;
const namedSet =
    (...paths: string[]) =>
    async (file: string): Promise<boolean> =>
        paths.includes(file);

describe('the secret list', () => {
    const rules: SecretRules = { home: '/Users/drover', agentConfigDirs: ['/Users/drover/.claude_2', '/opt/codex-home'], kelpiDirs: ['/Users/drover/Library/Application Support/kelpid'] };
    const refused = [
        '/Users/drover/.ssh/id_rsa',
        '/Users/drover/.ssh/config',
        '/srv/app/.ssh/deploy',
        '/Users/drover/.gnupg/pubring.kbx',
        '/Users/drover/.aws/credentials',
        '/Users/drover/.kube/config',
        '/Users/drover/.docker/config.json',
        '/Users/drover/.config/gh/hosts.yml',
        '/Users/drover/.config/gcloud/credentials.db',
        '/Users/drover/Library/Keychains/login.keychain-db',
        '/Users/drover/Library/Cookies/Cookies.binarycookies',
        '/Users/drover/Library/Application Support/kelpid/devices.json',
        '/Users/drover/.claude/.credentials.json',
        '/Users/drover/.claude/settings.json',
        '/Users/drover/.claude_2/settings.json',
        '/Users/drover/.claude_7/statsig/cache',
        '/Users/drover/.codex/auth.json',
        '/opt/codex-home/auth.json',
        '/Users/drover/paddock-map/.env',
        '/Users/drover/paddock-map/.env.local',
        '/Users/drover/paddock-map/.ENV.production',
        '/Users/drover/paddock-map/.envrc',
        '/Users/drover/.netrc',
        '/Users/drover/.npmrc',
        '/Users/drover/paddock-map/.git-credentials',
        '/Users/drover/paddock-map/certs/server.pem',
        '/Users/drover/paddock-map/certs/server.key',
        '/Users/drover/paddock-map/signing.p12',
        '/Users/drover/vault.kdbx',
        '/Users/drover/keys/id_ed25519'
    ];
    for (const file of refused) {
        it(`refuses ${file}`, () => {
            expect(secretReason(file, rules)).not.toBeNull();
        });
    }
    const allowed = [
        '/Users/drover/paddock-map/docs/rotation.md',
        '/Users/drover/paddock-map/.env.example',
        '/Users/drover/paddock-map/.env.sample',
        '/Users/drover/keys/id_ed25519.pub',
        '/Users/drover/paddock-map/src/ssh.ts',
        '/Users/drover/paddock-map/docs/aws.md',
        '/Users/drover/.claude/projects/-Users-drover-paddock-map/0b6f2f1e.jsonl',
        '/Users/drover/.claude_2/projects/x/memory/MEMORY.md',
        '/Users/drover/.codex/sessions/2026/12/05/rollout-x.jsonl',
        '/Users/drover/.config/paddock/settings.json',
        '/Users/drover/.claudeignore/notes.md'
    ];
    for (const file of allowed) {
        it(`allows ${file}`, () => {
            expect(secretReason(file, rules)).toBeNull();
        });
    }
    it('allows no transcript folder itself, only what is in it', () => {
        expect(secretReason('/Users/drover/.claude/projects', rules)).not.toBeNull();
    });
});

describe('the path shape', () => {
    it('takes only plain absolute paths', () => {
        expect(isPlainAbsolutePath('/a/b.md')).toBe(true);
        for (const bad of ['a/b.md', '/a/../b.md', '/a/./b.md', '/a//b.md', '/', '/a/b\0.md', '/a/b/']) expect(isPlainAbsolutePath(bad)).toBe(false);
    });

    it('never counts / or the home folder as a workspace root', () => {
        expect(usableRoots(['/', '/Users/drover', '/Users/drover/', '/Users/drover/paddock-map', 'relative'], '/Users/drover')).toEqual(['/Users/drover/paddock-map']);
    });
});

describe('checkViewerFile', () => {
    it('opens a file the session named, outside the workspace, and says how it shows', async () => {
        const s = sandbox();
        const file = s.write(join(s.outside, 'notes.md'), '# Notes\n');
        const checked = await checkViewerFile({ path: file, named: namedSet(file), roots: [s.workspace], rules: s.rules });
        expect(checked).toMatchObject({ ok: true, real: file, viewer: 'markdown', size: 8 });
    });

    it('opens any file inside the workspace, named or not', async () => {
        const s = sandbox();
        const file = s.write(join(s.workspace, 'docs', 'rotation.md'), '# Rotation\n');
        expect(await checkViewerFile({ path: file, named: never, roots: [s.workspace], rules: s.rules })).toMatchObject({ ok: true, viewer: 'markdown' });
    });

    it('refuses a file neither named nor inside, before saying whether it exists', async () => {
        const s = sandbox();
        const there = s.write(join(s.outside, 'diary.txt'), 'dear diary');
        const missing = join(s.outside, 'nothing-here.txt');
        expect(await checkViewerFile({ path: there, named: never, roots: [s.workspace], rules: s.rules })).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(await checkViewerFile({ path: missing, named: never, roots: [s.workspace], rules: s.rules })).toMatchObject({ ok: false, code: 'not-allowed' });
        // Named, a missing file is said to be missing.
        expect(await checkViewerFile({ path: missing, named: namedSet(missing), roots: [], rules: s.rules })).toMatchObject({ ok: false, code: 'no-file' });
    });

    it('refuses traversal, even when it would land inside the workspace', async () => {
        const s = sandbox();
        s.write(join(s.workspace, 'docs', 'rotation.md'), '# Rotation\n');
        const sneaky = `${s.workspace}/docs/../docs/rotation.md`;
        expect(await checkViewerFile({ path: sneaky, named: namedSet(sneaky), roots: [s.workspace], rules: s.rules })).toMatchObject({ ok: false, code: 'bad-request' });
        expect(await checkViewerFile({ path: 'docs/rotation.md', named: never, roots: [s.workspace], rules: s.rules })).toMatchObject({ ok: false, code: 'bad-request' });
    });

    it('follows a link to where it really goes: out of the workspace is refused', async () => {
        const s = sandbox();
        const secret = s.write(join(s.outside, 'private.md'), '# private');
        const link = join(s.workspace, 'docs', 'looks-fine.md');
        fs.symlinkSync(secret, link);
        expect(await checkViewerFile({ path: link, named: never, roots: [s.workspace], rules: s.rules })).toMatchObject({ ok: false, code: 'not-allowed' });
    });

    it('refuses a named link that lands in a secret folder, and a link with a secret name', async () => {
        const s = sandbox();
        const key = s.write(join(s.home, '.ssh', 'config'), 'Host *');
        const link = join(s.workspace, 'ssh-config.txt');
        fs.symlinkSync(key, link);
        const viaLink = await checkViewerFile({ path: link, named: namedSet(link), roots: [s.workspace], rules: s.rules });
        expect(viaLink).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(viaLink.ok ? '' : viaLink.error).toContain('.ssh');
        const env = s.write(join(s.workspace, '.env'), 'TOKEN=synthetic');
        expect(await checkViewerFile({ path: env, named: namedSet(env), roots: [s.workspace], rules: s.rules })).toMatchObject({ ok: false, code: 'not-allowed' });
        const agentSettings = s.write(join(s.home, '.claude', 'settings.json'), '{}');
        expect(await checkViewerFile({ path: agentSettings, named: namedSet(agentSettings), roots: [], rules: s.rules })).toMatchObject({ ok: false, code: 'not-allowed' });
    });

    it('refuses a folder and a FIFO', async () => {
        const s = sandbox();
        expect(await checkViewerFile({ path: join(s.workspace, 'docs'), named: never, roots: [s.workspace], rules: s.rules })).toMatchObject({ ok: false, code: 'no-file' });
        const fifo = join(s.workspace, 'pipe.txt');
        execFileSync('mkfifo', [fifo]);
        // Opened non-blocking, so a FIFO nobody writes cannot hang the check.
        expect(await checkViewerFile({ path: fifo, named: never, roots: [s.workspace], rules: s.rules })).toMatchObject({ ok: false, code: 'no-file' });
    });

    it('caps each viewer: markdown and text at 2 MB, an image at 20 MB', async () => {
        const s = sandbox();
        const big = s.write(join(s.workspace, 'big.md'), 'a'.repeat(TRANSCRIPT_WIRE_LIMITS.viewerBytes.markdown + 1));
        const checked = await checkViewerFile({ path: big, named: never, roots: [s.workspace], rules: s.rules });
        expect(checked).toMatchObject({ ok: false, code: 'too-large' });
        const fits = s.write(join(s.workspace, 'fits.txt'), 'a'.repeat(TRANSCRIPT_WIRE_LIMITS.viewerBytes.text));
        expect(await checkViewerFile({ path: fits, named: never, roots: [s.workspace], rules: s.rules })).toMatchObject({ ok: true, viewer: 'text' });
    });

    it('shows each kind by what it is: markdown, image, csv, text, and binary as none', async () => {
        const s = sandbox();
        const cases: [string, string | Buffer, string][] = [
            ['docs/rotation.md', '# Rotation\n', 'markdown'],
            ['map.png', PNG, 'image'],
            ['data/paddocks.csv', 'paddock,mob\nCreek,B\n', 'csv'],
            ['src/rotation.js', 'export const days = 8;\n', 'text'],
            ['notes', 'no extension, plain text', 'text'],
            ['fake.png', 'not a picture at all', 'none'],
            ['blob.dat', Buffer.from([0x00, 0x01, 0x02, 0x00]), 'none'],
            ['archive.zip', 'PK', 'none']
        ];
        for (const [name, body, viewer] of cases) {
            const file = s.write(join(s.workspace, name), body);
            expect(await checkViewerFile({ path: file, named: never, roots: [s.workspace], rules: s.rules }), name).toMatchObject({ ok: true, viewer });
        }
    });

    it('reads the checked file again by inode, and refuses one replaced since', async () => {
        const s = sandbox();
        const file = s.write(join(s.workspace, 'docs', 'rotation.md'), '# Rotation\n');
        const checked = await checkViewerFile({ path: file, named: never, roots: [s.workspace], rules: s.rules });
        if (!checked.ok) throw new Error(checked.error);
        expect(await readViewerFile(checked, 1024)).toBe('# Rotation\n');
        // Replaced with a link to something else: the same name is not the same file.
        const other = s.write(join(s.outside, 'other.md'), '# Other');
        fs.rmSync(file);
        fs.symlinkSync(other, file);
        await expect(readViewerFile(checked, 1024)).rejects.toThrow(/not there|replaced/);
        // Grown past the cap.
        fs.rmSync(file);
        fs.writeFileSync(file, 'x');
        const again = await checkViewerFile({ path: file, named: never, roots: [s.workspace], rules: s.rules });
        if (!again.ok) throw new Error(again.error);
        fs.appendFileSync(file, 'y'.repeat(64));
        await expect(readViewerFile(again, 16)).rejects.toThrow(/too large/);
    });
});

describe('checkOpenFile (open from a paired device)', () => {
    it("takes what the viewer takes, in the open verb's words", async () => {
        const s = sandbox();
        const named = s.write(join(s.outside, 'notes.md'), '# Notes\n');
        const inside = s.write(join(s.workspace, 'docs', 'rotation.md'), '# Rotation\n');
        expect(await checkOpenFile({ path: named, named: namedSet(named), roots: [s.workspace], rules: s.rules })).toEqual({ ok: true, real: named });
        expect(await checkOpenFile({ path: inside, named: never, roots: [s.workspace], rules: s.rules })).toEqual({ ok: true, real: inside });
        expect(await checkOpenFile({ path: named, named: never, roots: [s.workspace], rules: s.rules })).toEqual({ ok: false, code: 'not-allowed', error: 'notes.md is not a file this session named or one in its workspace.' });
        expect(await checkOpenFile({ path: `${s.workspace}/docs/../docs/rotation.md`, named: never, roots: [s.workspace], rules: s.rules })).toEqual({
            ok: false,
            code: 'bad-request',
            error: 'open: path must be a plain absolute path, with no . or .. in it'
        });
        const env = s.write(join(s.workspace, '.env.production'), 'TOKEN=synthetic');
        expect(await checkOpenFile({ path: env, named: namedSet(env), roots: [s.workspace], rules: s.rules })).toEqual({
            ok: false,
            code: 'not-allowed',
            error: 'Kelpi does not open .env.production from a paired device: files with that name hold secrets.'
        });
    });

    it('resolves links and answers the real path; a secret behind one is refused', async () => {
        const s = sandbox();
        const target = s.write(join(s.workspace, 'docs', 'rotation.md'), '# Rotation\n');
        const link = join(s.workspace, 'plan.md');
        fs.symlinkSync(target, link);
        expect(await checkOpenFile({ path: link, named: never, roots: [s.workspace], rules: s.rules })).toEqual({ ok: true, real: target });
        const key = s.write(join(s.home, '.aws', 'credentials'), '[default]');
        const toKey = join(s.workspace, 'aws-notes.txt');
        fs.symlinkSync(key, toKey);
        expect(await checkOpenFile({ path: toKey, named: namedSet(toKey), roots: [s.workspace], rules: s.rules })).toEqual({
            ok: false,
            code: 'not-allowed',
            error: 'Kelpi does not open aws-notes.txt from a paired device: it is inside a .aws folder.'
        });
    });

    it('has no size cap and opens binary files: the Mac shows them', async () => {
        const s = sandbox();
        const big = s.write(join(s.workspace, 'big.md'), 'a'.repeat(TRANSCRIPT_WIRE_LIMITS.viewerBytes.markdown + 1));
        expect(await checkOpenFile({ path: big, named: never, roots: [s.workspace], rules: s.rules })).toMatchObject({ ok: true });
        const blob = s.write(join(s.workspace, 'blob.dat'), Buffer.from([0, 1, 2, 0]));
        expect(await checkOpenFile({ path: blob, named: never, roots: [s.workspace], rules: s.rules })).toMatchObject({ ok: true });
    });

    it('refuses a folder, a FIFO and a named file that is gone', async () => {
        const s = sandbox();
        expect(await checkOpenFile({ path: join(s.workspace, 'docs'), named: never, roots: [s.workspace], rules: s.rules })).toEqual({ ok: false, code: 'no-file', error: 'docs is not a regular file.' });
        const fifo = join(s.workspace, 'pipe.txt');
        execFileSync('mkfifo', [fifo]);
        expect(await checkOpenFile({ path: fifo, named: never, roots: [s.workspace], rules: s.rules })).toMatchObject({ ok: false, code: 'no-file' });
        const gone = join(s.outside, 'gone.md');
        expect(await checkOpenFile({ path: gone, named: namedSet(gone), roots: [], rules: s.rules })).toEqual({ ok: false, code: 'no-file', error: 'gone.md is not there any more.' });
    });
});

describe('checkDiffTarget (diff from a paired device)', () => {
    it('reads every segment of a folder as a folder', () => {
        const rules: SecretRules = { home: '/Users/drover', agentConfigDirs: [], kelpiDirs: ['/Users/drover/Library/Application Support/kelpid'] };
        expect(secretReason('/srv/app/.ssh', rules)).toBeNull();
        expect(secretFolderReason('/srv/app/.ssh', rules)).toBe('it is inside a .ssh folder');
        expect(secretFolderReason('/Users/drover/.config/gh', rules)).toBe('it is inside ~/.config/gh');
        expect(secretFolderReason('/Users/drover/.claude', rules)).toBe("it is in an agent's settings, which hold its keys");
        expect(secretFolderReason('/Users/drover/Library/Application Support/kelpid', rules)).toBe("it is one of Kelpi's own files");
        expect(secretFolderReason('/Users/drover/paddock-map', rules)).toBeNull();
    });

    it('never counts the home folder itself as the workspace', async () => {
        const s = sandbox();
        fs.mkdirSync(join(s.home, '.git'));
        expect(await checkDiffTarget({ repoPath: s.home, roots: [s.home], rules: s.rules })).toMatchObject({ ok: false, code: 'not-allowed' });
        // A workspace inside a home that is a checkout: the home's repository is scoped away.
        expect(await checkDiffTarget({ repoPath: s.workspace, roots: [s.home, s.workspace], rules: s.rules })).toEqual({ ok: true, repoPath: s.workspace, targetPath: s.workspace });
    });

    it('takes a scope in a folder that is gone, judged by the nearest folder that is not', async () => {
        const s = sandbox();
        fs.mkdirSync(join(s.workspace, '.git'));
        expect(await checkDiffTarget({ repoPath: s.workspace, targetPath: 'removed/deeper/plan.md', roots: [s.workspace], rules: s.rules })).toEqual({
            ok: true,
            repoPath: s.workspace,
            targetPath: join(s.workspace, 'removed', 'deeper', 'plan.md')
        });
        expect(await checkDiffTarget({ repoPath: s.workspace, targetPath: 'removed/.ssh/id_ed25519', roots: [s.workspace], rules: s.rules })).toMatchObject({ ok: false, code: 'not-allowed' });
    });

    it('diffs the whole repository only when it begins inside the workspace', async () => {
        const s = sandbox();
        fs.mkdirSync(join(s.workspace, '.git'));
        const docs = join(s.workspace, 'docs');
        // The pane works in docs/, and the workspace's repository root is a root too.
        expect(await checkDiffTarget({ repoPath: docs, roots: [s.workspace, docs], rules: s.rules })).toEqual({ ok: true, repoPath: docs });
        // Only docs/ is the workspace: the repository above it is scoped away.
        expect(await checkDiffTarget({ repoPath: docs, roots: [docs], rules: s.rules })).toEqual({ ok: true, repoPath: docs, targetPath: docs });
        // No repository at all: git will say so; the scope keeps it to the folder regardless.
        expect(await checkDiffTarget({ repoPath: s.outside, roots: [s.outside], rules: s.rules })).toEqual({ ok: true, repoPath: s.outside, targetPath: s.outside });
    });
});
