/**
 * Phone Chat T4 (CHAT-VIEW.md §3.2 to §3.6): a fake agent writes a SYNTHETIC transcript in the
 * sandbox's own config dir and sends its hooks through the sandbox's own CLI, and a client reads
 * it the way a phone will: a window of the newest turns, a follow that hears the agent's appends as
 * they land, a page back, one item's whole output, and a picture's thumbnail over HTTP.
 *
 * What this presses, against a real daemon and the real CLI:
 *
 *   - the hooks (`kelpi event session-start` / `stop` with `transcript_path` on stdin, as Claude
 *     Code pipes it) put the file on the pane, and the pane says `transcript: claude` to clients;
 *   - `transcript-window` answers the last turns, title and cursors; `before: older` pages back;
 *   - `transcript-follow` answers the gap and then `transcript-appended` for a tool call, its
 *     result (the same item, now finished) and the reply, as the fake agent writes them;
 *   - `transcript-item` answers a command's whole output, past the window's 12-line preview;
 *   - `/transcript-assets/c/<credential>/…?size=thumb` answers the pasted picture to the asset
 *     credential, and a forged ref or the token in its place is a 404.
 *
 * Every record is invented by `@kelpi/core/transcript/fixtures`, bundled from source here with
 * the daemon's own esbuild. No real transcript is read or copied. The client is a plain WebSocket
 * from this process with the sandbox's run-dir token (T5 wires the phone's own view; this is the
 * wire it will use). Needs the sandbox CLI, so an `--attach` run only notes that it was skipped.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The source this presses (ui-audit/README.md ▸ The rule). */
export const covers = [
    'packages/protocol/src/transcript.ts',
    'packages/core/src/transcript/detail.ts',
    'packages/daemon/src/transcripts/service.ts',
    'packages/daemon/src/transcripts/follower.ts',
    'packages/daemon/src/transcripts/assets.ts',
    'packages/daemon/src/transcripts/thumbs.ts',
    'packages/daemon/src/ws/sync.ts',
    'packages/daemon/src/boot/compose.ts'
];

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SESSION = '5c1e7a2b-9d4f-4e6a-8b3c-2f1d0e9a8b7c';

/** T1's fixture builders and the wire's own constants, bundled from source into the sandbox. */
async function loadFixtures(outDir) {
    const daemonRequire = createRequire(path.join(repoRoot, 'packages/daemon/package.json'));
    const { build } = daemonRequire('esbuild');
    const outfile = path.join(outDir, 'chat-fixtures.mjs');
    await build({
        stdin: {
            contents: [
                `export * from ${JSON.stringify(path.join(repoRoot, 'packages/core/src/transcript/fixtures.ts'))};`,
                `export { WS_PROTOCOL_VERSION, TRANSCRIPT_APPENDED_MESSAGE, transcriptAssetPath } from ${JSON.stringify(path.join(repoRoot, 'packages/protocol/src/index.ts'))};`
            ].join('\n'),
            resolveDir: repoRoot,
            loader: 'ts'
        },
        absWorkingDir: repoRoot,
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        outfile,
        logLevel: 'warning'
    });
    return import(pathToFileURL(outfile).href);
}

/** A WebSocket client of the sandbox daemon, past its hello. */
async function connect(sandbox, protocolVersion, d) {
    const name = fs.readdirSync(sandbox.runDir).find((entry) => /^daemon-v\d+\.token$/.test(entry));
    if (name === undefined) throw new Error(`no token in ${sandbox.runDir}`);
    const token = fs.readFileSync(path.join(sandbox.runDir, name), 'utf8').trim();
    const socket = new WebSocket(`ws://127.0.0.1:${String(sandbox.httpPort)}/ws?token=${encodeURIComponent(token)}`);
    const inbox = [];
    socket.addEventListener('message', (event) => inbox.push(JSON.parse(String(event.data))));
    await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', () => reject(new Error('the socket did not open')), { once: true });
    });
    socket.send(JSON.stringify({ type: 'hello', protocolVersion, token, client: { kind: 'browser', name: 'chat-transcript scenario' } }));
    const welcomed = await d.settle(async () => inbox.some((m) => m.type === 'welcome' || m.type === 'rejected'), { ceilingMs: 5_000, intervalMs: 25 });
    if (!welcomed || !inbox.some((m) => m.type === 'welcome')) throw new Error(`no welcome: ${JSON.stringify(inbox[0] ?? null)}`);
    let next = 0;
    return {
        token,
        inbox,
        close: () => socket.close(),
        async command(payload) {
            next += 1;
            const id = `chat-${String(next)}`;
            socket.send(JSON.stringify({ type: 'command', id, payload }));
            await d.settle(async () => inbox.some((m) => m.type === 'command-reply' && m.id === id), { ceilingMs: 8_000, intervalMs: 25 });
            return inbox.find((m) => m.type === 'command-reply' && m.id === id)?.reply ?? { ok: false, error: 'no reply' };
        }
    };
}

export default async function ({ cli, sandbox, rec, d, sleep }) {
    if (cli === undefined || cli === null || sandbox === undefined || sandbox === null) {
        rec.note('needs the sandbox CLI and its config dir: skipped under --attach');
        return;
    }
    const f = await loadFixtures(sandbox.root);
    let paneID = null;
    let client = null;
    try {
        const created = JSON.parse(await cli.ok(['pane', 'create', '--workspace', 'Default', '--json']));
        paneID = created.pane_id;
        rec.check('created a pane for the fake agent', typeof paneID === 'string' && paneID.length > 0, JSON.stringify(created));
        const env = { KELPI_PANE_ID: paneID };

        // ── the fake agent's transcript, in the sandbox's own ~/.claude ────────────────
        const c = new f.ClaudeTranscriptBuilder({ seed: 's', sessionId: SESSION, cwd: '/work/paddock-map' });
        const picture = f.paddockPng(900, 600);
        c.title('Label the paddocks');
        c.prompt('Add a label to each paddock on this map', { images: [picture] });
        const read = c.reply([
            { type: 'text', text: 'I will read the grazing code first.' },
            { type: 'tool_use', name: 'Read', input: { file_path: '/work/paddock-map/src/grazing.js' } }
        ]);
        c.results([{ toolId: read.toolIds[0], content: f.outputLines(30, 'grazing'), toolUseResult: f.claudeResults.readText('/work/paddock-map/src/grazing.js', 1, 30, 30) }]);
        c.reply([{ type: 'text', text: 'Labels added.' }]);
        c.turnDuration(40_000, 4);
        c.prompt('Now run the tests');
        const tests = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Run the grazing tests' } }]);
        c.results([{ toolId: tests.toolIds[0], content: f.outputLines(200, 'test'), toolUseResult: f.claudeResults.bash(f.outputLines(200, 'test')) }]);
        c.reply([{ type: 'text', text: 'All 200 pass.' }]);
        c.turnDuration(12_000, 2);
        c.prompt('Check the south paddock too');

        const file = path.join(sandbox.home, '.claude', 'projects', '-work-paddock-map', `${SESSION}.jsonl`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${c.lines.join('\n')}\n`);

        const started = await cli.run(['event', 'session-start', '--agent', 'claude'], { env, stdin: JSON.stringify({ session_id: SESSION, transcript_path: file, hook_event_name: 'SessionStart' }) });
        rec.check('the sandbox CLI delivered session-start with the transcript path', started.code === 0, started.stderr || started.stdout);

        // ── a client: the window ────────────────────────────────────────────────────────
        client = await connect(sandbox, f.WS_PROTOCOL_VERSION, d);
        const flagged = await d.settle(
            async () => {
                const reply = await client.command({ command: 'transcript-window', pane_id: paneID });
                return reply.ok === true;
            },
            { ceilingMs: 8_000, intervalMs: 200 }
        );
        rec.check('the pane has its transcript', flagged);
        const window = await client.command({ command: 'transcript-window', pane_id: paneID });
        const items = window.items ?? [];
        rec.check('transcript-window answers the newest turns, newest last', window.ok === true && window.agent === 'claude' && items.at(-1)?.kind === 'prompt' && items.at(-1)?.text === 'Check the south paddock too', JSON.stringify({ ok: window.ok, error: window.error, last: items.at(-1) }));
        rec.check('the window carries the title and both cursors', window.title === 'Label the paddocks' && typeof window.older === 'string' && typeof window.newer === 'string', JSON.stringify({ title: window.title, older: window.older, newer: window.newer }));
        const wire = JSON.stringify(window);
        rec.check('no transcript path and no base64 reach the client', !wire.includes(file) && !wire.includes('.jsonl') && !wire.includes('base64'));

        // ── following the agent's appends ───────────────────────────────────────────
        const follow = await client.command({ command: 'transcript-follow', pane_id: paneID, after: window.newer });
        rec.check('transcript-follow answers an empty gap and the cursor it continues from', follow.ok === true && follow.items?.length === 0 && follow.newer === window.newer, JSON.stringify(follow));

        const appended = () => client.inbox.filter((m) => m.type === f.TRANSCRIPT_APPENDED_MESSAGE);
        const mark = c.lines.length;
        const south = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'node --test test/south.test.js', description: 'Run the south paddock test' } }]);
        fs.appendFileSync(file, `${c.lines.slice(mark).join('\n')}\n`);
        const heardCall = await d.settle(async () => appended().some((m) => m.items.some((item) => item.id === south.toolIds[0])), { ceilingMs: 6_000, intervalMs: 50 });
        const callEvent = appended().find((m) => m.items.some((item) => item.id === south.toolIds[0]));
        rec.check('the call arrives as it is written, running, and named as the pending call', heardCall && callEvent?.items.find((item) => item.id === south.toolIds[0])?.status === 'running' && callEvent?.pending === south.toolIds[0], JSON.stringify(callEvent ?? null));

        await sleep(300);
        const mid = c.lines.length;
        c.results([{ toolId: south.toolIds[0], content: 'ok 1 - south paddock', toolUseResult: f.claudeResults.bash('ok 1 - south paddock\n') }]);
        c.reply([{ type: 'text', text: 'The south paddock passes too.' }]);
        c.turnDuration(6_000, 1);
        fs.appendFileSync(file, `${c.lines.slice(mid).join('\n')}\n`);
        const stopped = await cli.run(['event', 'stop', '--agent', 'claude'], { env, stdin: JSON.stringify({ session_id: SESSION, transcript_path: file, hook_event_name: 'Stop' }) });
        rec.check('the sandbox CLI delivered stop', stopped.code === 0, stopped.stderr || stopped.stdout);
        const heardResult = await d.settle(
            async () => appended().some((m) => m.items.some((item) => item.kind === 'agent-text' && item.markdown === 'The south paddock passes too.')),
            { ceilingMs: 6_000, intervalMs: 50 }
        );
        const finished = appended().flatMap((m) => m.items).filter((item) => item.id === south.toolIds[0]).at(-1);
        rec.check('the result updates the same item in place, and the reply follows', heardResult && finished?.status === 'ok', JSON.stringify(finished ?? null));
        rec.check('each append carries the cursor to continue from', appended().every((m) => typeof m.newer === 'string' && m.paneID === paneID && m.thread === 'main'));

        // ── paging back, one item, a picture ────────────────────────────────────────
        const older = await client.command({ command: 'transcript-window', pane_id: paneID, before: window.older, limit: 1 });
        rec.check('paging back answers the earlier turn', older.ok === true && (older.items ?? []).some((item) => item.kind === 'prompt' && item.images?.length === 1), JSON.stringify({ ok: older.ok, error: older.error, kinds: (older.items ?? []).map((i) => i.kind) }));

        const item = await client.command({ command: 'transcript-item', pane_id: paneID, item_id: tests.toolIds[0], part: 'output' });
        rec.check("transcript-item answers the command's whole output, past the 12-line preview", item.ok === true && String(item.text).split('\n').length === 200 && item.truncated === false, JSON.stringify({ ok: item.ok, error: item.error, lines: String(item.text ?? '').split('\n').length }));

        const all = [...(older.items ?? []), ...items];
        const ref = all.find((candidate) => candidate.kind === 'prompt' && candidate.images?.length > 0)?.images[0];
        rec.check('the pasted picture is a ref with its size, not bytes', ref !== undefined && ref.width === 900 && ref.height === 600 && ref.mediaType === 'image/png', JSON.stringify(ref ?? null));
        const credential = createHash('sha256').update(client.token, 'utf8').digest('base64url');
        const thumb = await fetch(`${sandbox.base}${f.transcriptAssetPath(credential, paneID, 'main', ref?.ref ?? 'x', 'thumb')}`);
        const thumbBytes = Buffer.from(await thumb.arrayBuffer());
        const jpeg = thumbBytes[0] === 0xff && thumbBytes[1] === 0xd8;
        rec.check('the thumbnail is served to the asset credential (a JPEG where sips is, else the original)', thumb.status === 200 && (process.platform !== 'darwin' || (jpeg && thumb.headers.get('content-type') === 'image/jpeg')), `${String(thumb.status)} ${String(thumb.headers.get('content-type'))} ${String(thumbBytes.length)} bytes`);
        const full = await fetch(`${sandbox.base}${f.transcriptAssetPath(credential, paneID, 'main', ref?.ref ?? 'x', 'full')}`);
        rec.check('the full picture is the pasted bytes', full.status === 200 && Buffer.from(await full.arrayBuffer()).equals(picture));
        const [offset, ...steps] = String(ref?.ref ?? '0.c0').split('.');
        const forged = await fetch(`${sandbox.base}${f.transcriptAssetPath(credential, paneID, 'main', `${String(Number(offset) + 1)}.${steps.join('.')}`, 'full')}`);
        const tokenAsCredential = await fetch(`${sandbox.base}${f.transcriptAssetPath(client.token, paneID, 'main', ref?.ref ?? 'x', 'full')}`);
        rec.check('a forged ref and the token in place of the credential are both a plain 404', forged.status === 404 && tokenAsCredential.status === 404, `${String(forged.status)} ${String(tokenAsCredential.status)}`);

        const unfollow = await client.command({ command: 'transcript-unfollow', pane_id: paneID });
        rec.check('transcript-unfollow answers ok', unfollow.ok === true, JSON.stringify(unfollow));
    } finally {
        client?.close();
        if (paneID !== null) await cli.run(['pane', 'close', '--target', paneID]);
    }
}
