// @vitest-environment node
/**
 * Phone Chat end to end at the wire (wave 2 integration): the CLIENT's own adapter
 * (`ws-transport.ts`, over the client's real runtime: `KelpiConnection`, `CommandClient` and the
 * store bridge) against a REAL booted daemon (`@kelpi/daemon` `createDaemon`) serving a SYNTHETIC
 * transcript from a fake home. Everything the Chat view does with a transcript goes through this
 * adapter, so this is the view's whole conversation with the daemon, minus the DOM:
 *
 *   - the hooks put the transcript on the pane, and the client's pane model says so
 *     (`transcript: 'claude'`), which is what opens it in Chat (C1);
 *   - the window arrives with its title and cursors, and the view's reducer holds it;
 *   - the agent's appends arrive live through the follow, a call and then its result in place;
 *   - paging back answers the earlier turn;
 *   - an image's thumbnail loads from the address the adapter builds, through the route;
 *   - Show all answers a command's whole output (`transcript-item`);
 *   - the pending call is a wait only while the pane is `waitingForInput`.
 *
 * No real transcript is read or copied: every record is `@kelpi/core/transcript/fixtures`'.
 */

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import type { ChatItem, PromptItem, ToolItem } from '@kelpi/core/transcript';
import { ClaudeTranscriptBuilder, claudeResults, outputLines, paddockPng } from '@kelpi/core/transcript/fixtures';
import { createDaemon, type Daemon } from '@kelpi/daemon';
import { readToken } from '@kelpi/daemon/lifecycle';
import { CONTROL_SECRET_FILE, controlAuthLine } from '@kelpi/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { createKelpiRuntime, createKelpiStore, type KelpiRuntime } from '../../state';
import { chatAgentOf, DEFAULT_AGENT_PLACE } from '../session/session-view';
import { EMPTY_FEED, feedAppended, feedPaged, feedWindow, pendingCall } from './feed';
import type { ChatAppended } from './transport';
import { createWsChatTransport } from './ws-transport';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.();
});

const SESSION = '7a3e1c2b-4d5f-4a6b-9c8d-1e2f3a4b5c6d';

async function hook(daemon: Daemon, line: Record<string, unknown>): Promise<void> {
    const route = daemon.ctx.controlTransport?.().paneRoute ?? '';
    const port = Number(route.split(':').pop());
    await new Promise<void>((resolve, reject) => {
        // The pane route asks for the control secret first (wire-protocol.md §1.3).
        const auth = controlAuthLine(fs.readFileSync(path.join(daemon.paths.dir, CONTROL_SECRET_FILE), 'utf8').trim());
        const socket = net.createConnection({ host: '127.0.0.1', port }, () => socket.end(`${auth}${JSON.stringify(line)}\n`));
        socket.on('close', () => resolve());
        socket.on('error', reject);
    });
}

async function until(check: () => boolean, label: string, timeoutMs = 8000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
        if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

describe("the phone's Chat adapter against a booted daemon", () => {
    it('opens, follows, pages back, loads a thumbnail, shows all, and waits only while the pane waits', async () => {
        // Short, as T4's test does: a unix socket path has a 104-byte limit on macOS.
        const root = fs.mkdtempSync(path.join('/tmp', 'kelpi-chat-e2e-'));
        cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
        const home = path.join(root, 'home');
        fs.mkdirSync(home, { recursive: true });
        const daemon = createDaemon({
            // Never the developer's own device registry, config or socket.
            env: { KELPID_DEVICES_PATH: path.join(root, 'devices.json') },
            home,
            runDir: path.join(root, 'run'),
            controlSocketPath: path.join(root, 'kelpi.sock'),
            dbPath: path.join(root, 'kelpi.db'),
            configPath: path.join(root, 'config'),
            httpPort: 0,
            settleMs: 0,
            spawn: { cols: 80, rows: 24, shell: '/bin/sh' },
            bootDeferWindowMs: 0
        });
        cleanups.push(() => daemon.stop());
        await daemon.start();
        await daemon.restored;
        const paneID = daemon.store.getState().workspaces[0]?.panes[0]?.id ?? '';
        expect(paneID).not.toBe('');

        // ── a synthetic session: two finished turns, then a prompt the agent is on ──────
        const c = new ClaudeTranscriptBuilder({ seed: 'w2', sessionId: SESSION, cwd: '/work/paddock-map' });
        const picture = paddockPng(900, 600);
        c.title('Round grazing days down');
        c.prompt('Label each paddock on this map', { images: [picture] });
        c.reply([{ type: 'text', text: 'Labels added.' }]);
        c.turnDuration(20_000, 1);
        c.prompt('Now run the tests');
        const tests = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } }]);
        c.results([{ toolId: tests.toolIds[0] as string, content: outputLines(200, 'test'), toolUseResult: claudeResults.bash(outputLines(200, 'test')) }]);
        c.reply([{ type: 'text', text: 'All 200 pass.' }]);
        c.turnDuration(12_000, 2);
        c.prompt('Round the grazing days down');
        const file = path.join(home, '.claude', 'projects', '-work-paddock-map', `${SESSION}.jsonl`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${c.lines.join('\n')}\n`);
        await hook(daemon, { command: 'session-start', pane_id: paneID, session_id: SESSION, transcript_path: file, agent: 'claude' });

        // ── the client's own runtime, over a real socket ────────────────────────────────
        const token = readToken(daemon.paths) ?? '';
        const port = daemon.ws?.port ?? 0;
        const runtime: KelpiRuntime = createKelpiRuntime({
            url: `ws://127.0.0.1:${String(port)}/ws`,
            token,
            client: { kind: 'browser', name: 'chat e2e' },
            store: createKelpiStore(),
            notifications: null,
            shellWindowID: null,
            tokenStorage: null,
            heartbeatIntervalMs: 0
        });
        cleanups.push(() => runtime.dispose());
        runtime.connect();
        await until(() => runtime.connection.isConnected, 'the runtime connected');

        // C1: the client's own pane model carries the transcript, so the phone opens it in Chat.
        const clientPane = () => runtime.store.getState().daemon.state.workspaces.flatMap((workspace) => workspace.panes).find((pane) => pane.id === paneID) ?? null;
        await until(() => chatAgentOf(clientPane()) === 'claude', 'the pane says transcript: claude');
        expect(DEFAULT_AGENT_PLACE).toBe('chat');

        const transport = createWsChatTransport(runtime);
        expect(transport.connected()).toBe(true);

        // ── the window ──────────────────────────────────────────────────────────────
        const window = await transport.window({ paneID, limit: 1 });
        expect(window.agent).toBe('claude');
        expect(window.title).toBe('Round grazing days down');
        expect(window.items.at(-1)).toMatchObject({ kind: 'prompt', text: 'Round the grazing days down' });
        expect(window.older).not.toBeNull();
        let feed = feedWindow(EMPTY_FEED, window);
        expect(feed.status).toBe('ready');
        expect(feed.title).toBe('Round grazing days down');

        // ── following: a call as it is written, then its result in place ─────────────
        const heard: ChatAppended[] = [];
        const follow = await transport.follow({ paneID, after: window.newer }, { appended: (event) => heard.push(event), reset: () => undefined });
        cleanups.push(() => follow.unfollow());
        feed = feedAppended(feed, follow);
        expect(follow.items).toEqual([]);

        let mark = c.lines.length;
        const edit = c.reply([{ type: 'tool_use', name: 'Edit', input: { file_path: '/work/paddock-map/src/grazing.js', old_string: 'Math.round(days)', new_string: 'Math.floor(days)' } }]);
        const editID = edit.toolIds[0] as string;
        fs.appendFileSync(file, `${c.lines.slice(mark).join('\n')}\n`);
        await until(() => heard.some((event) => event.items.some((item) => item.id === editID)), 'the call arrives live');
        for (const event of heard.splice(0)) feed = feedAppended(feed, event);
        const call = feed.items.find((item): item is ToolItem => item.id === editID);
        expect(call?.status).toBe('running');
        expect(feed.pending).toBe(editID);

        // The pending call is the amber card only while the pane waits on the person.
        const paneStatus = () => clientPane()?.status ?? null;
        expect(pendingCall(feed.items, feed.pending, paneStatus() === 'waitingForInput')).toBeNull();
        await hook(daemon, { command: 'notification', pane_id: paneID, session_id: SESSION, agent: 'claude', title: 'Claude Code', body: 'Claude needs your permission to use Edit', notification_type: 'permission_prompt' });
        await until(() => paneStatus() === 'waitingForInput', 'the pane waits');
        expect(pendingCall(feed.items, feed.pending, paneStatus() === 'waitingForInput')).toBe(editID);

        // Answered: the result lands on the same item, and the pane works again.
        mark = c.lines.length;
        c.results([{ toolId: editID, content: 'The file has been updated.', toolUseResult: claudeResults.edit('/work/paddock-map/src/grazing.js', 'Math.round(days)', 'Math.floor(days)', [{ oldStart: 4, oldLines: 1, newStart: 4, newLines: 1, lines: ['-  return Math.round(days);', '+  return Math.floor(days);'] }]) }]);
        c.reply([{ type: 'text', text: 'Rounded down.' }]);
        fs.appendFileSync(file, `${c.lines.slice(mark).join('\n')}\n`);
        await hook(daemon, { command: 'start', pane_id: paneID, session_id: SESSION, agent: 'claude' });
        await until(() => paneStatus() === 'running', 'the pane works again');
        await until(() => heard.some((event) => event.items.some((item) => item.kind === 'agent-text' && item.markdown === 'Rounded down.')), 'the reply arrives live');
        const rows = feed.items.length;
        for (const event of heard.splice(0)) feed = feedAppended(feed, event);
        expect(feed.items.find((item) => item.id === editID)).toMatchObject({ status: 'ok' });
        // In place: the call's row did not move or double, the reply went on the end.
        expect(feed.items.filter((item) => item.id === editID)).toHaveLength(1);
        expect(feed.items.length).toBeGreaterThan(rows);
        expect(pendingCall(feed.items, feed.pending, paneStatus() === 'waitingForInput')).toBeNull();

        // ── paging back ────────────────────────────────────────────────────────────
        const earlier = await transport.window({ paneID, before: window.older as string, limit: 2 });
        feed = feedPaged(feed, earlier);
        const prompt = feed.items.find((item): item is PromptItem => item.kind === 'prompt' && item.images.length > 0);
        expect(prompt?.text).toBe('Label each paddock on this map');
        expect(feed.items[0]?.kind).toBe('prompt');

        // ── an image through the route, at the address the adapter builds ─────────────
        const ref = prompt?.images[0];
        expect(ref).toMatchObject({ width: 900, height: 600, mediaType: 'image/png' });
        const thumbURL = transport.imageURL(paneID, 'main', ref as NonNullable<typeof ref>, 'thumb');
        expect(thumbURL).not.toBeNull();
        expect(thumbURL).not.toContain(token);
        const thumb = await fetch(thumbURL as string);
        expect(thumb.status).toBe(200);
        expect(thumb.headers.get('content-type')).toMatch(/^image\/(jpeg|png)$/);
        const fullURL = transport.imageURL(paneID, 'main', ref as NonNullable<typeof ref>, 'full') as string;
        expect(Buffer.from(await (await fetch(fullURL)).arrayBuffer()).equals(picture)).toBe(true);

        // ── Show all: the command's whole output, past the window's preview ──────────
        const all = await transport.item({ paneID, itemID: tests.toolIds[0] as string, part: 'output' });
        expect(all.kind).toBe('text');
        expect(all.kind === 'text' ? all.text.split('\n') : []).toHaveLength(200);
        await expect(transport.item({ paneID, itemID: 'toolu_nothing_here', part: 'output' })).rejects.toMatchObject({ code: 'refused' });

        // Nothing carried a path or base64 to the client.
        const wire = JSON.stringify(feed.items satisfies readonly ChatItem[]);
        expect(wire).not.toContain(file);
        expect(wire).not.toContain('base64');
    }, 40_000);
});
