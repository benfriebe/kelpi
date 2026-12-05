/**
 * `GET /transcript-assets/c/<credential>/<pane>/<thread>/<ref>` (CHAT-VIEW.md §3.4, §4): a
 * picture from inside the pane's own transcript, behind the asset credential, and nothing else.
 * The credential gate is the daemon's real one over a real device registry, so a revoked device
 * is tested the way `kelpid devices revoke` revokes it.
 */

import * as fs from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';

import type { ChatItem, PromptItem } from '@kelpi/core/transcript';
import { ClaudeTranscriptBuilder, claudeResults, paddockPng } from '@kelpi/core/transcript/fixtures';
import { transcriptAssetPath } from '@kelpi/protocol';

import { createAssetCredentialGate, hashDeviceToken, mintDevice, revokeDevice } from '../lifecycle/devices.js';
import { createTranscriptAssetsRoute } from './assets.js';
import { CHAT_PANE, CHAT_SESSION, chatFixture, type ChatFixture } from './chat-testing.js';
import { createThumbnailCache } from './thumbs.js';

const OWNER = 'owner-token-for-the-tests';
const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

interface Route {
    readonly f: ChatFixture;
    readonly app: Hono;
    readonly devices: string;
    readonly ref: string;
    readonly textRef: string;
    readonly png: Buffer;
    readonly converted: string[];
    get(path: string, init?: RequestInit): Promise<Response>;
}

/** A transcript with a pasted 900 x 600 picture (thumbnailed) and a text-only prompt. */
async function route(options: { readonly sips?: string | null; readonly realSips?: boolean } = {}): Promise<Route> {
    const png = paddockPng(900, 600);
    const c = new ClaudeTranscriptBuilder({ seed: 'z', sessionId: CHAT_SESSION });
    c.prompt('Here is the map', { images: [png] });
    c.reply([{ type: 'text', text: 'Thanks.' }]);
    c.prompt('Text only');
    const r = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'cat .env' } }]);
    c.results([{ toolId: r.toolIds[0] as string, content: 'SECRET=hunter2', toolUseResult: claudeResults.bash('SECRET=hunter2') }]);
    const f = chatFixture({ lines: c.lines });
    cleanups.push(() => f.dispose());
    const dir = mkdtempSync(join(tmpdir(), 'kelpi-transcript-assets-'));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const devices = join(dir, 'devices.json');
    const converted: string[] = [];
    const thumbnails = createThumbnailCache({
        directory: join(dir, 'thumbs'),
        ...(options.realSips === true
            ? {}
            : {
                  sips: options.sips === undefined ? '/fake/sips' : options.sips,
                  run: async (_command: string, args: readonly string[]) => {
                      converted.push(args.join(' '));
                      // Stands in for sips: a tiny JPEG at the --out path.
                      fs.writeFileSync(args[args.length - 1] as string, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0xff, 0xd9]));
                      return true;
                  }
              })
    });
    const app = new Hono();
    createTranscriptAssetsRoute({ images: f.service, validateCredential: createAssetCredentialGate(devices, OWNER), thumbnails })(app);
    const window = await f.service.window({ paneID: CHAT_PANE, thread: 'main', before: null, turns: 20 });
    const prompts = (window['items'] as unknown as ChatItem[]).filter((item): item is PromptItem => item.kind === 'prompt');
    const ref = prompts[0]?.images[0]?.ref as string;
    const [offset] = ref.split('.');
    return {
        f,
        app,
        devices,
        ref,
        // The same line, its text block rather than its image block.
        textRef: `${offset}.c1`,
        png,
        converted,
        get: (path, init) => Promise.resolve(app.request(`http://127.0.0.1${path}`, init))
    };
}

const owner = hashDeviceToken(OWNER);

describe('the route', () => {
    it('serves the full picture with the asset credential, immutable and sandboxed', async () => {
        const t = await route();
        const response = await t.get(transcriptAssetPath(owner, CHAT_PANE, 'main', t.ref, 'full'));
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('image/png');
        expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
        expect(response.headers.get('x-content-type-options')).toBe('nosniff');
        expect(response.headers.get('content-security-policy')).toContain('sandbox');
        expect(response.headers.get('etag')).toMatch(/^"[0-9a-f]{64}"$/);
        expect(Buffer.from(await response.arrayBuffer()).equals(t.png)).toBe(true);

        const again = await t.get(transcriptAssetPath(owner, CHAT_PANE, 'main', t.ref, 'full'), { headers: { 'if-none-match': response.headers.get('etag') as string } });
        expect(again.status).toBe(304);
        const head = await t.get(transcriptAssetPath(owner, CHAT_PANE, 'main', t.ref, 'full'), { method: 'HEAD' });
        expect(head.status).toBe(200);
        expect(head.headers.get('content-length')).toBe(String(t.png.length));
    });

    it('serves a thumbnail once made, cached, and the original where none can be made', async () => {
        const t = await route();
        const thumb = await t.get(transcriptAssetPath(owner, CHAT_PANE, 'main', t.ref, 'thumb'));
        expect(thumb.status).toBe(200);
        expect(thumb.headers.get('content-type')).toBe('image/jpeg');
        expect(thumb.headers.get('etag')).toMatch(/-thumb"$/);
        await t.get(transcriptAssetPath(owner, CHAT_PANE, 'main', t.ref, 'thumb'));
        expect(t.converted).toHaveLength(1);
        expect(t.converted[0]).toContain('-Z 640');

        const without = await route({ sips: null });
        const original = await without.get(transcriptAssetPath(owner, CHAT_PANE, 'main', without.ref, 'thumb'));
        expect(original.status).toBe(200);
        expect(original.headers.get('content-type')).toBe('image/png');
    });

    it.runIf(process.platform === 'darwin' && fs.existsSync('/usr/bin/sips'))('makes a real thumbnail with sips', async () => {
        const t = await route({ realSips: true });
        const thumb = await t.get(transcriptAssetPath(owner, CHAT_PANE, 'main', t.ref, 'thumb'));
        expect(thumb.status).toBe(200);
        expect(thumb.headers.get('content-type')).toBe('image/jpeg');
        const bytes = Buffer.from(await thumb.arrayBuffer());
        expect(bytes[0]).toBe(0xff);
        expect(bytes[1]).toBe(0xd8);
    });

    it("answers a live paired device's credential, and stops on the very next request once it is revoked", async () => {
        const t = await route();
        const minted = mintDevice(t.devices, 'phone');
        const credential = hashDeviceToken(minted.token);
        expect((await t.get(transcriptAssetPath(credential, CHAT_PANE, 'main', t.ref, 'full'))).status).toBe(200);
        revokeDevice(t.devices, minted.device.id);
        expect((await t.get(transcriptAssetPath(credential, CHAT_PANE, 'main', t.ref, 'full'))).status).toBe(404);
        // The raw device token is not a credential here either.
        expect((await t.get(transcriptAssetPath(minted.token, CHAT_PANE, 'main', t.ref, 'full'))).status).toBe(404);
    });

    it('is the same plain 404 for everything wrong, so it is no oracle', async () => {
        const t = await route();
        const wrong = [
            transcriptAssetPath('not-a-credential', CHAT_PANE, 'main', t.ref, 'full'),
            transcriptAssetPath(OWNER, CHAT_PANE, 'main', t.ref, 'full'),
            transcriptAssetPath(owner, 'no-such-pane', 'main', t.ref, 'full'),
            transcriptAssetPath(owner, CHAT_PANE, 'some-subagent', t.ref, 'full'),
            transcriptAssetPath(owner, CHAT_PANE, 'main', t.textRef, 'full'),
            transcriptAssetPath(owner, CHAT_PANE, 'main', `${Number(t.ref.split('.')[0]) + 1}.c0`, 'full'),
            `${transcriptAssetPath(owner, CHAT_PANE, 'main', t.ref, 'full').split('?')[0]}?size=huge`,
            `/transcript-assets/c/${owner}/${CHAT_PANE}/main/..%2F..%2F..%2Fetc%2Fpasswd`,
            `/transcript-assets/c/${owner}/${CHAT_PANE}/..%2F..%2F/${t.ref}`,
            `/transcript-assets/${CHAT_PANE}/main/${t.ref}`
        ];
        const bodies = new Set<string>();
        for (const path of wrong) {
            const response = await t.get(path);
            expect(response.status, path).toBe(404);
            bodies.add(await response.text());
        }
        expect([...bodies]).toEqual(['not found\n']);
    });

    it('never serves transcript text, whatever the ref points at', async () => {
        const t = await route();
        const [offset] = t.ref.split('.');
        const size = fs.statSync(t.f.path).size;
        // Every line start in the file, every first block: only the picture ever comes back.
        const lines = fs.readFileSync(t.f.path, 'utf8').split('\n');
        let at = 0;
        const served: string[] = [];
        for (const line of lines) {
            if (at >= size) break;
            for (const steps of ['c0', 'c1', 'c0.i0', 'a0']) {
                const response = await t.get(transcriptAssetPath(owner, CHAT_PANE, 'main', `${at}.${steps}`, 'full'));
                if (response.status === 200) {
                    served.push(`${at}.${steps}`);
                    expect(response.headers.get('content-type')).toMatch(/^image\//);
                    expect(Buffer.from(await response.arrayBuffer()).toString('latin1')).not.toContain('hunter2');
                } else {
                    expect(await response.text()).toBe('not found\n');
                }
            }
            at += Buffer.byteLength(line) + 1;
        }
        expect(served).toEqual([`${offset}.c0`]);
    });

    it('serves nothing on a daemon without a credential gate', async () => {
        const t = await route();
        const app = new Hono();
        createTranscriptAssetsRoute({ images: t.f.service, validateCredential: undefined })(app);
        expect((await app.request(`http://127.0.0.1${transcriptAssetPath(owner, CHAT_PANE, 'main', t.ref, 'full')}`)).status).toBe(404);
    });
});
