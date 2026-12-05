/**
 * What the phone lane's Chat steps (`phone-chat`, `phone-chat-tray`, `phone-chat-long`, `phone-chat-files`) need
 * beyond the audit's own helpers: SYNTHETIC transcripts in the sandbox's own config dir, and a
 * second client that stands in for the Mac.
 *
 *   - `loadChatFixtures` bundles T1's fixture builders (`@kelpi/core/transcript/fixtures`) and the
 *     normaliser from source with the daemon's own esbuild, as the `chat-transcript` scenario
 *     does, so a step writes the very records the unit tests are built from and can count the
 *     items they make. No real transcript is ever read or copied.
 *   - `claudeTranscriptFile` is where Claude Code would keep a session for a working directory,
 *     under the SANDBOX home (`~/.claude/projects/<cwd with / as ->/<session>.jsonl`), which is
 *     the only root the sandbox daemon's locator accepts (its environment is closed: no
 *     `CLAUDE_CONFIG_DIR` from the machine reaches it).
 *   - `openMacClient` is a raw client-sync WebSocket with the run-dir token, the shape a second UI
 *     has from the daemon's side: it attaches one pane at a fixed grid (its first attach claims
 *     size control, as a freshly opened Mac window does), acks every PTY frame so the stream never
 *     pauses, and keeps the grid of every replay it is sent (`replayGrid`, protocol `ws/pty.ts`),
 *     which is the PTY's own size after every settled resize. That is how a phone step reads "the
 *     Mac's pane keeps its size" without a second window.
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** T1's builders, the normaliser and the wire's constants, bundled once per sandbox. */
export async function loadChatFixtures(outDir, repoRoot) {
    const outfile = path.join(outDir, 'chat-audit-fixtures.mjs');
    if (!fs.existsSync(outfile)) {
        const daemonRequire = createRequire(path.join(repoRoot, 'packages/daemon/package.json'));
        const { build } = daemonRequire('esbuild');
        await build({
            stdin: {
                contents: [
                    `export * from ${JSON.stringify(path.join(repoRoot, 'packages/core/src/transcript/fixtures.ts'))};`,
                    `export { createNormaliser } from ${JSON.stringify(path.join(repoRoot, 'packages/core/src/transcript/index.ts'))};`,
                    `export { readTranscriptWindow } from ${JSON.stringify(path.join(repoRoot, 'packages/core/src/transcript/file.ts'))};`,
                    `export { WS_PROTOCOL_VERSION, TRANSCRIPT_COMMANDS } from ${JSON.stringify(path.join(repoRoot, 'packages/protocol/src/index.ts'))};`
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
    }
    return import(pathToFileURL(outfile).href);
}

/** Where Claude Code keeps a session for a working directory, under the sandbox home. */
export function claudeTranscriptFile(home, cwd, sessionID) {
    return path.join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${sessionID}.jsonl`);
}

/**
 * How many distinct items the normaliser makes of these lines (what the phone can be sent).
 *
 * With no cap on the items the reducer holds: its default (`TRANSCRIPT_LIMITS.reducerItems`,
 * 5,000) bounds a FOLLOWER's memory and forgets the oldest items past it, so counting through it
 * said "5,000" for phone-chat-long's 5,200-item fixture while the phone, paging back through every
 * window, rightly held all 5,200 (T8's look at that loose end).
 */
export function countItems(fixtures, lines) {
    const reducer = fixtures.createNormaliser('claude', { maxItems: Number.POSITIVE_INFINITY });
    let offset = 0;
    const ids = new Set();
    for (const line of lines) {
        reducer.feedLine(line, offset);
        offset += Buffer.byteLength(line, 'utf8') + 1;
    }
    const { items, removed } = reducer.take();
    for (const item of items) ids.add(item.id);
    for (const id of removed ?? []) ids.delete(id);
    return ids.size;
}

const ptyFrame = (type, paneID, payload) => Buffer.concat([Buffer.from([type]), Buffer.from(paneID.replaceAll('-', ''), 'hex'), payload]);

/**
 * A second UI of the sandbox daemon (the "Mac" of a phone step), attached to one pane.
 * `grid()` is the grid of the latest replay the daemon sent it: the PTY's size.
 */
export async function openMacClient({ base, runDir, paneID, cols, rows, protocolVersion, name = 'audit-mac-client' }) {
    const tokenFile = fs.readdirSync(runDir).find((entry) => /^daemon-v\d+\.token$/.test(entry));
    if (tokenFile === undefined) throw new Error(`no daemon token in ${runDir}`);
    const token = fs.readFileSync(path.join(runDir, tokenFile), 'utf8').trim();
    const socket = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(token)}`);
    socket.binaryType = 'arraybuffer';
    const grids = [];
    const json = [];
    await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('the Mac client never handshook')), 10_000);
        socket.addEventListener('open', () =>
            socket.send(JSON.stringify({ type: 'hello', protocolVersion, token, client: { kind: 'browser', name } }))
        );
        socket.addEventListener('message', ({ data }) => {
            if (typeof data === 'string') {
                const message = JSON.parse(data);
                json.push(message);
                if (message.type === 'snapshot') {
                    clearTimeout(timeout);
                    resolve();
                }
                return;
            }
            const bytes = Buffer.from(data);
            const type = bytes[0];
            if (type === 0x07 && bytes.length >= 21) {
                grids.push({ cols: bytes.readUInt16BE(17), rows: bytes.readUInt16BE(19), at: Date.now() });
                return;
            }
            // Ack whatever is fed to an engine, so the daemon never pauses this stream mid-step.
            if (type !== 0x01 && type !== 0x05) return;
            const ack = Buffer.alloc(4);
            ack.writeUInt32BE(bytes.length - 17);
            if (socket.readyState === WebSocket.OPEN) socket.send(ptyFrame(0x03, paneID, ack));
        });
        socket.addEventListener(
            'error',
            () => {
                clearTimeout(timeout);
                reject(new Error('the Mac client socket failed'));
            },
            { once: true }
        );
    });
    socket.send(JSON.stringify({ type: 'attach-pane', paneID, cols, rows }));
    return {
        token,
        grid: () => grids.at(-1) ?? null,
        grids: () => [...grids],
        sizeOwner: () => [...json].reverse().find((message) => message.type === 'size-control')?.ownerClientID ?? null,
        /** Every JSON message the daemon sent this client, in order (its snapshot, its deltas). */
        messages: () => [...json],
        clientID: () => json.find((message) => message.type === 'welcome')?.clientID ?? null,
        close() {
            try {
                socket.close();
            } catch {
                // already gone
            }
        }
    };
}

/**
 * A Claude Code permission menu on the pane's screen, as `phone/prompts.ts` reads one: a script
 * the step types into the pane prints it and waits for one key, writes the key it got to `log`,
 * and exits. The tray answers it with that key, so the step reads the answer back off the file.
 */
export function permissionMenuScript() {
    return `import fs from 'node:fs';
const log = process.argv[2];
const out = [
  '\\x1b[2J\\x1b[H',
  ' Edit file',
  '   src/grazing.js',
  '   4 -  return Math.round(days);',
  '   4 +  return Math.floor(days);',
  '',
  ' Do you want to make this edit to grazing.js?',
  ' \\u276f 1. Yes',
  '   2. Yes, allow all edits during this session (shift+tab)',
  '   3. No, and tell Claude what to do differently (esc)',
  ''
].join('\\r\\n');
process.stdout.write(out);
fs.writeFileSync(log, 'READY\\n');
process.stdin.setRawMode?.(true);
process.stdin.resume();
process.stdin.once('data', (chunk) => {
  fs.appendFileSync(log, 'ANSWER ' + JSON.stringify(chunk.toString('utf8')) + '\\n');
  process.stdin.setRawMode?.(false);
  process.stdout.write('\\r\\n');
  process.exit(0);
});
`;
}
