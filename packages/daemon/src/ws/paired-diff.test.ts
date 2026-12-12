/**
 * `diff` from a paired device (socket-handlers.md §8.2.1): the phone's Diff pane runs `git diff`
 * only in a folder of the judging pane's workspace, scoped to nothing outside it and never to a
 * secret, end to end through the sync hub over the real transcript service. The dispatcher
 * records what reaches the `diff` handler; the folders are synthetic, and a `.git` folder stands
 * in for a repository (git itself never runs here).
 *
 *   - a paired device: allowed for the pane's own repository (whole, or scoped to a file, a
 *     folder or a deleted file in it) and a relative folder the pane resolves; scoped to the folder
 *     asked for when the repository begins above the workspace; refused outside the workspace
 *     (without saying whether it exists), for a secret folder or scope (as named and through a
 *     link), for pathspec magic, wildcards and traversal, and for a file where a folder belongs;
 *   - the owner's sessions and a plugin's session: dispatched exactly as sent, as before.
 */

import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { WS_PROTOCOL_VERSION, type JsonObject, type WireMessage } from '@kelpi/protocol';

import { createDeviceValidator, mintDevice } from '../lifecycle/devices.js';
import type { ControlDispatcher } from '../seams.js';
import { CHAT_PANE, chatFixture, eventually, type ChatFixture } from '../transcripts/chat-testing.js';
import { createSyncHub, type SyncHub } from './sync.js';
import { recordingTransport } from './testing.js';

const DAEMON = { version: '0.1.0', build: '42', pid: 4242 };
const OWNER = 'owner-token';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

interface Client {
    send(payload: Record<string, unknown>): Promise<JsonObject>;
}

interface Harness {
    readonly f: ChatFixture;
    readonly hub: SyncHub;
    readonly root: string;
    /** The pane's folder: a repository of its own. */
    readonly repo: string;
    /** A repository outside the workspace. */
    readonly outside: string;
    /** Every message that reached the `diff` handler, in order. */
    readonly diffs: WireMessage[];
    phone(): Client;
    owner(): Client;
}

function harness(options: { readonly transcripts?: boolean } = {}): Harness {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'kelpi-paired-diff-')));
    const write = (file: string, body: string): string => {
        fs.mkdirSync(dirname(file), { recursive: true });
        fs.writeFileSync(file, body);
        return file;
    };
    const repo = join(root, 'paddock-map');
    const outside = join(root, 'elsewhere');
    for (const checkout of [repo, outside]) fs.mkdirSync(join(checkout, '.git'), { recursive: true });
    write(join(repo, 'src', 'rotation.ts'), 'export const paddocks = 4;\n');
    write(join(repo, '.env'), 'TOKEN=synthetic-not-a-secret\n');
    write(join(repo, 'deploy', '.aws', 'config'), '[default]\n');
    write(join(outside, 'diary.md'), '# Never in the workspace\n');

    const f = chatFixture();
    f.store.dispatch({ type: 'pane-directory-changed', paneID: CHAT_PANE, directory: repo, now: 1_765_000_000_000 });
    const devicesDir = fs.mkdtempSync(join(tmpdir(), 'kelpi-paired-diff-devices-'));
    const devices = join(devicesDir, 'devices.json');
    const validateDevice = createDeviceValidator(devices);
    const diffs: WireMessage[] = [];
    const dispatcher: ControlDispatcher = (message, reply) => {
        if (message.command === 'diff') diffs.push(message);
        reply?.send({ ok: true });
        reply?.close();
    };
    const hub = createSyncHub({
        store: f.store,
        dispatcher,
        daemon: DAEMON,
        ...(options.transcripts === false ? {} : { transcripts: f.service }),
        validateToken: (token) => token === OWNER || validateDevice(token)
    });
    cleanups.push(() => {
        hub.close();
        f.dispose();
        fs.rmSync(root, { recursive: true, force: true });
        fs.rmSync(devicesDir, { recursive: true, force: true });
    });

    let next = 0;
    const connect = (token: string): Client => {
        const transport = recordingTransport();
        const session = hub.createSession(transport);
        session.handleMessage(JSON.stringify({ type: 'hello', protocolVersion: WS_PROTOCOL_VERSION, token, client: { kind: 'browser', name: 'kelpi-web' } }));
        return {
            async send(payload) {
                next += 1;
                const id = `c${next}`;
                session.handleMessage(JSON.stringify({ type: 'command', id, payload }));
                await eventually(() => transport.json.some((m) => m['type'] === 'command-reply' && m['id'] === id), 3000, `reply ${id}`);
                return transport.json.find((m) => m['type'] === 'command-reply' && m['id'] === id)?.['reply'] as JsonObject;
            }
        };
    };
    let minted = 0;
    return {
        f,
        hub,
        root,
        repo,
        outside,
        diffs,
        phone() {
            minted += 1;
            return connect(mintDevice(devices, `phone ${String(minted)}`).token);
        },
        owner: () => connect(OWNER)
    };
}

/** The phone's Diff: the pane on screen's folder, routed and judged by that pane. */
const diffOf = (repoPath: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ command: 'diff', repo_path: repoPath, pane_id: CHAT_PANE, focus: true, ...extra });

describe('diff from a paired device', () => {
    it("opens the pane's own repository whole, and scoped to a file, a folder or a deleted file in it", async () => {
        const h = harness();
        const phone = h.phone();
        expect(await phone.send(diffOf(h.repo))).toEqual({ ok: true });
        expect(await phone.send(diffOf(h.repo, { target_path: 'src/rotation.ts' }))).toEqual({ ok: true });
        expect(await phone.send(diffOf(h.repo, { target_path: join(h.repo, 'src') }))).toEqual({ ok: true });
        // A file that is gone is still a scope: its deletion is the diff.
        expect(await phone.send(diffOf(h.repo, { target_path: 'src/removed.ts' }))).toEqual({ ok: true });
        expect(h.diffs).toEqual([
            { command: 'diff', repo_path: h.repo, pane_id: CHAT_PANE, focus: true },
            { command: 'diff', repo_path: h.repo, target_path: join(h.repo, 'src', 'rotation.ts'), pane_id: CHAT_PANE, focus: true },
            { command: 'diff', repo_path: h.repo, target_path: join(h.repo, 'src'), pane_id: CHAT_PANE, focus: true },
            { command: 'diff', repo_path: h.repo, target_path: join(h.repo, 'src', 'removed.ts'), pane_id: CHAT_PANE, focus: true }
        ]);
    });

    it('resolves a relative folder against the pane, and dispatches the real path it checked', async () => {
        const h = harness();
        const phone = h.phone();
        expect(await phone.send(diffOf('src'))).toEqual({ ok: true });
        // A link inside the workspace to a folder inside it is that folder.
        fs.symlinkSync(join(h.repo, 'src'), join(h.repo, 'linked-src'));
        expect(await phone.send(diffOf(join(h.repo, 'linked-src')))).toEqual({ ok: true });
        expect(h.diffs.map((message) => (message as { repo_path: string }).repo_path)).toEqual([join(h.repo, 'src'), join(h.repo, 'src')]);
    });

    it('scopes the diff to the folder asked for when the repository begins above the workspace', async () => {
        const h = harness();
        const inner = join(h.outside, 'packages', 'client');
        fs.mkdirSync(inner, { recursive: true });
        h.f.store.dispatch({ type: 'pane-directory-changed', paneID: CHAT_PANE, directory: inner, now: 1_765_000_000_001 });
        const phone = h.phone();
        expect(await phone.send(diffOf(inner))).toEqual({ ok: true });
        // `git diff` there would list every change in `elsewhere`, the diary included: not with this scope.
        expect(h.diffs).toEqual([{ command: 'diff', repo_path: inner, target_path: inner, pane_id: CHAT_PANE, focus: true }]);
    });

    it('refuses a folder outside the workspace, without saying whether it exists', async () => {
        const h = harness();
        const phone = h.phone();
        expect(await phone.send(diffOf(h.outside))).toEqual({ ok: false, code: 'not-allowed', error: 'elsewhere is not a folder in this workspace.' });
        expect(await phone.send(diffOf(join(h.root, 'no-such-repo')))).toEqual({ ok: false, code: 'not-allowed', error: 'no-such-repo is not a folder in this workspace.' });
        // Through a link planted in the workspace, the same.
        fs.symlinkSync(h.outside, join(h.repo, 'linked-out'));
        expect(await phone.send(diffOf(join(h.repo, 'linked-out')))).toMatchObject({ ok: false, code: 'not-allowed' });
        // A scope outside the workspace, absolute or through a link.
        expect(await phone.send(diffOf(h.repo, { target_path: join(h.outside, 'diary.md') }))).toEqual({ ok: false, code: 'not-allowed', error: 'diary.md is not in this workspace.' });
        expect(await phone.send(diffOf(h.repo, { target_path: 'linked-out/diary.md' }))).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(h.diffs).toEqual([]);
    });

    it('refuses a secret folder or scope, as named and through a link', async () => {
        const h = harness();
        const phone = h.phone();
        expect(await phone.send(diffOf(join(h.repo, 'deploy', '.aws')))).toEqual({
            ok: false,
            code: 'not-allowed',
            error: 'Kelpi does not diff .aws from a paired device: it is inside a .aws folder.'
        });
        expect(await phone.send(diffOf(h.repo, { target_path: '.env' }))).toEqual({
            ok: false,
            code: 'not-allowed',
            error: 'Kelpi does not diff .env from a paired device: files with that name hold secrets.'
        });
        expect(await phone.send(diffOf(h.repo, { target_path: 'deploy/.aws' }))).toMatchObject({ ok: false, code: 'not-allowed' });
        fs.symlinkSync(join(h.repo, '.env'), join(h.repo, 'settings.txt'));
        expect(await phone.send(diffOf(h.repo, { target_path: 'settings.txt' }))).toMatchObject({ ok: false, code: 'not-allowed' });
        fs.symlinkSync(join(h.repo, 'deploy', '.aws'), join(h.repo, 'cloud'));
        expect(await phone.send(diffOf(join(h.repo, 'cloud')))).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(h.diffs).toEqual([]);
    });

    it('refuses pathspec magic, wildcards, traversal and a file where a folder belongs', async () => {
        const h = harness();
        const phone = h.phone();
        const badScope = { ok: false, code: 'bad-request', error: 'diff: target_path must be a plain path, with no . or .., pathspec magic or wildcards in it' };
        for (const scope of [':(top).env', ':!src', 'src/:(glob)*', '*.env', 'src/*', 'src/rotation.t?', '[.]env', 'src\\x']) {
            expect(await phone.send(diffOf(h.repo, { target_path: scope })), scope).toEqual(badScope);
        }
        // The pane resolves a relative scope first, `..` and all; what it names is then judged.
        expect(await phone.send(diffOf(h.repo, { target_path: '../elsewhere' }))).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(await phone.send(diffOf(h.repo, { target_path: 'src/../.env' }))).toMatchObject({ ok: false, code: 'not-allowed' });
        // A pane that is not there: the focused pane of the active workspace resolves and judges it.
        expect(await phone.send({ command: 'diff', repo_path: h.repo, target_path: '../elsewhere', pane_id: 'EEEEEEEE-0000-4000-8000-00000000FFFF' })).toMatchObject({ ok: false });
        expect(await phone.send(diffOf('~/paddock-map'))).toEqual({ ok: false, code: 'bad-request', error: 'diff: repo_path must be a plain absolute path, with no . or .. in it' });
        expect(await phone.send(diffOf(`${h.repo}/../elsewhere`))).toMatchObject({ ok: false, code: 'bad-request' });
        expect(await phone.send(diffOf(join(h.repo, 'src', 'rotation.ts')))).toEqual({ ok: false, code: 'bad-request', error: 'diff: rotation.ts is not a folder.' });
        expect(h.diffs).toEqual([]);
    });

    it('judges a diff with no pane by the focused pane of the workspace it lands in', async () => {
        const h = harness();
        const phone = h.phone();
        expect(await phone.send({ command: 'diff', repo_path: h.repo })).toEqual({ ok: true });
        expect(await phone.send({ command: 'diff', repo_path: h.outside })).toMatchObject({ ok: false, code: 'not-allowed' });
        expect(h.diffs).toEqual([{ command: 'diff', repo_path: h.repo, focus: false }]);
    });

    it('is refused when the daemon has no transcript service to judge it by', async () => {
        const h = harness({ transcripts: false });
        expect(await h.phone().send(diffOf(h.repo))).toEqual({ ok: false, code: 'failed', error: 'diffs on this host are not available to a paired device' });
        expect(h.diffs).toEqual([]);
    });
});

describe('diff from the owner and from plugins, unchanged', () => {
    it("the owner's window diffs any folder and scope exactly as sent", async () => {
        const h = harness({ transcripts: false });
        const mac = h.owner();
        const sent = [diffOf(h.outside), diffOf(h.repo, { target_path: ':(top).env' }), diffOf('~/anything', { target_path: '*.env' })];
        for (const payload of sent) expect(await mac.send(payload)).toEqual({ ok: true });
        expect(h.diffs).toEqual(sent.map((payload) => expect.objectContaining(payload)));
    });

    it("a plugin's session keeps the plugin trust model: dispatched as sent", async () => {
        const h = harness();
        const signal = new AbortController().signal;
        expect(await h.hub.executeCommand({ command: 'diff', repo_path: h.outside, pane_id: CHAT_PANE }, { daemonID: 'D' }, signal)).toEqual({ ok: true });
        expect(h.diffs).toEqual([expect.objectContaining({ command: 'diff', repo_path: h.outside, pane_id: CHAT_PANE })]);
    });
});
