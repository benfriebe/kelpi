import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    CommandClient,
    CommandDisconnectedError,
    CommandTimeoutError,
    isOkReply,
    replyText,
    unwrapReply
} from './commands';
import { KelpiConnection } from './socket';
import { completeHandshake, createFakeSocketFactory, type FakeWebSocket } from './testing';

const PANE = '11111111-2222-4333-8444-555555555555';

interface Harness {
    readonly connection: KelpiConnection;
    readonly client: CommandClient;
    socket(): FakeWebSocket;
    /** The last `command` frame's payload. */
    lastCommand(): Record<string, unknown>;
    /** Answer the newest in-flight command. */
    answer(reply: Record<string, unknown>): void;
    redial(): void;
}

function harness(): Harness {
    const sockets = createFakeSocketFactory();
    const connection = new KelpiConnection({
        url: 'ws://daemon.test/ws',
        token: 't',
        socketFactory: sockets.factory,
        backoff: { initialMs: 10, maxMs: 10, factor: 1, jitter: 0 },
        heartbeatIntervalMs: 0
    });
    let counter = 0;
    const client = new CommandClient(connection, { newID: () => `id-${++counter}`, timeoutMs: 1000 });
    connection.connect();
    completeHandshake(sockets.last());

    const commandFrames = (): Record<string, unknown>[] =>
        sockets.last().messages().filter((message) => message['type'] === 'command');

    return {
        connection,
        client,
        socket: () => sockets.last(),
        lastCommand(): Record<string, unknown> {
            const frames = commandFrames();
            const last = frames[frames.length - 1];
            if (last === undefined) throw new Error('no command was sent');
            return last['payload'] as Record<string, unknown>;
        },
        answer(reply): void {
            const frames = commandFrames();
            const last = frames[frames.length - 1];
            if (last === undefined) throw new Error('no command was sent');
            sockets.last().emit({ type: 'command-reply', id: last['id'] as string, reply });
        },
        redial(): void {
            sockets.last().serverClose();
            vi.advanceTimersByTime(10);
            completeHandshake(sockets.last());
        }
    };
}

describe('CommandClient RPC', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('sends a wire payload and resolves on the matching reply', async () => {
        const h = harness();
        const pending = h.client.splitPane({ paneID: PANE, direction: 'vertical', name: 'worker' });

        // #295: the client's builders are the window's gestures, so they ask for focus.
        expect(h.lastCommand()).toEqual({
            command: 'pane-split',
            pane_id: PANE,
            direction: 'vertical',
            name: 'worker',
            focus: true
        });

        h.answer({ ok: true, pane_id: 'NEW', workspace_id: 'W', workspace_name: 'dev' });
        const reply = await pending;
        expect(isOkReply(reply)).toBe(true);
        expect(replyText(reply, 'pane_id')).toBe('NEW');
    });

    /**
     * #295: on the wire an absent `focus` opens the pane in the background (the CLI default).
     * Every caller of these builders is one of the window's own gestures (New Pane, ⌘D, the
     * inspector, ⌘O), so they ask for focus unless told otherwise.
     */
    it('asks for focus on every pane-creating builder, unless told otherwise', () => {
        const h = harness();
        void h.client.createPane({ workspace: 'dev' }).catch(() => undefined);
        expect(h.lastCommand()).toEqual({ command: 'pane-create', workspace: 'dev', focus: true });
        void h.client.openFile({ path: '/notes.md', paneID: PANE }).catch(() => undefined);
        expect(h.lastCommand()).toEqual({ command: 'open', path: '/notes.md', pane_id: PANE, reuse: false, focus: true });
        void h.client.splitPane({ paneID: PANE, focus: false }).catch(() => undefined);
        expect(h.lastCommand()).toEqual({ command: 'pane-split', pane_id: PANE, focus: false });
        void h.client.createPane({ workspace: 'dev', focus: false }).catch(() => undefined);
        expect(h.lastCommand()).toEqual({ command: 'pane-create', workspace: 'dev', focus: false });
        // The move builders are gestures too: the keyboard move chords and drag-to-dock.
        void h.client.movePane({ paneID: PANE, direction: 'left' }).catch(() => undefined);
        expect(h.lastCommand()).toEqual({ command: 'pane-move', pane_id: PANE, direction: 'left', focus: true });
        void h.client.movePaneAdjacent({ target: PANE, anchor: 'main', zone: 'below' }).catch(() => undefined);
        expect(h.lastCommand()).toEqual({ command: 'pane-move-adjacent', target: PANE, anchor: 'main', zone: 'below', focus: true });
        void h.client.movePaneAdjacent({ target: PANE, anchor: 'main', zone: 'below', focus: false }).catch(() => undefined);
        expect(h.lastCommand()).toEqual({ command: 'pane-move-adjacent', target: PANE, anchor: 'main', zone: 'below', focus: false });
    });

    it('sends the WS-only verbs with snake_case fields', async () => {
        const h = harness();

        const zoom = h.client.toggleZoom({ paneID: PANE });
        expect(h.lastCommand()).toEqual({ command: 'toggle-zoom', pane_id: PANE });
        h.answer({ ok: true, pane_id: PANE, zoomed_pane_id: PANE });
        expect(isOkReply(await zoom)).toBe(true);

        const collapse = h.client.setGroupCollapsed({ groupID: 'G', collapsed: true });
        expect(h.lastCommand()).toEqual({ command: 'set-group-collapsed', group_id: 'G', collapsed: true });
        h.answer({ ok: true, group_id: 'G', collapsed: true });
        expect(isOkReply(await collapse)).toBe(true);

        const rename = h.client.renameWorkspace({ workspaceID: 'W', name: 'dev' });
        expect(h.lastCommand()).toEqual({ command: 'rename-workspace', workspace_id: 'W', name: 'dev' });
        h.answer({ ok: true, workspace_id: 'W', name: 'dev' });
        expect(isOkReply(await rename)).toBe(true);
    });

    it('sends the nested-workspace verbs (app-state-core.md §2.9)', () => {
        const h = harness();
        void h.client.nestWorkspaces({ workspaceIDs: ['W2'], parentID: 'W1', index: 0 }).catch(() => undefined);
        expect(h.lastCommand()).toEqual({ command: 'nest-workspaces', workspace_ids: ['W2'], parent_id: 'W1', index: 0 });
        void h.client.setWorkspaceChildrenCollapsed({ workspaceID: 'W1', collapsed: true }).catch(() => undefined);
        expect(h.lastCommand()).toEqual({ command: 'set-workspace-children-collapsed', workspace_id: 'W1', collapsed: true });
        void h.client.createWorkspace({ name: 'worker', parent: 'W1' }).catch(() => undefined);
        expect(h.lastCommand()).toEqual({ command: 'workspace-create', name: 'worker', parent: 'W1', focus: true });
        // A cascading delete is GUI-only, so it rides `delete-workspace`, still under the
        // last-workspace guard (no `allow_last`).
        void h.client.deleteWorkspace({ workspace: 'W1', force: true, cascadeChildren: true }).catch(() => undefined);
        expect(h.lastCommand()).toEqual({ command: 'delete-workspace', workspace_id: 'W1', force: true, cascade_children: true });
        void h.client.deleteWorkspace({ workspace: 'W1', force: true }).catch(() => undefined);
        expect(h.lastCommand()).toEqual({ command: 'workspace-delete', name: 'W1', force: true });
    });

    it('routes replies by id, not arrival order', async () => {
        const h = harness();
        const first = h.client.listPanes();
        const second = h.client.listGroups();

        h.socket().emit({ type: 'command-reply', id: 'id-2', reply: { ok: true, groups: [] } });
        expect(await second).toEqual({ ok: true, groups: [] });
        expect(h.client.inFlight).toBe(1);

        h.socket().emit({ type: 'command-reply', id: 'id-1', reply: { ok: true, panes: [] } });
        expect(await first).toEqual({ ok: true, panes: [] });
        expect(h.client.inFlight).toBe(0);
    });

    it('resolves failures as data, and `expect` throws them', async () => {
        const h = harness();
        const pending = h.client.closePane({ target: 'nope' });
        h.answer({ ok: false, error: "no pane matches 'nope'" });
        const reply = await pending;

        expect(isOkReply(reply)).toBe(false);
        expect(() => unwrapReply(reply)).toThrow("no pane matches 'nope'");
    });

    it('times out a command the daemon never answers', async () => {
        const h = harness();
        const pending = h.client.ping();
        const assertion = expect(pending).rejects.toBeInstanceOf(CommandTimeoutError);
        vi.advanceTimersByTime(1000);
        await assertion;
        expect(h.client.inFlight).toBe(0);
    });

    it('rejects everything in flight when the connection drops', async () => {
        const h = harness();
        const pending = h.client.ping();
        const assertion = expect(pending).rejects.toBeInstanceOf(CommandDisconnectedError);
        h.socket().serverClose();
        await assertion;
        expect(h.client.inFlight).toBe(0);
    });

    it('never sends a command that timed out while it waited for the connection', async () => {
        const h = harness();
        h.socket().serverClose();
        vi.advanceTimersByTime(10); // the redial: a new socket, not yet open
        const redialed = h.socket();

        const abandoned = h.client.closePane({ target: 'old' });
        const assertion = expect(abandoned).rejects.toBeInstanceOf(CommandTimeoutError);
        vi.advanceTimersByTime(600);
        const live = h.client.listPanes();
        vi.advanceTimersByTime(400);
        await assertion;
        expect(h.client.inFlight).toBe(1);

        completeHandshake(redialed);
        // The caller was told the close timed out, so it must never run; the one still waiting goes.
        const sent = redialed.messages().filter((message) => message['type'] === 'command');
        expect(sent.map((message) => message['payload'])).toEqual([{ command: 'pane-list' }]);
        h.answer({ ok: true, panes: [] });
        expect(await live).toEqual({ ok: true, panes: [] });
    });

    it('never sends a command rejected as disconnected while it waited for the connection', async () => {
        const sockets = createFakeSocketFactory();
        const connection = new KelpiConnection({
            url: 'ws://daemon.test/ws',
            token: 't',
            socketFactory: sockets.factory,
            backoff: { initialMs: 10, maxMs: 10, factor: 1, jitter: 0 },
            heartbeatIntervalMs: 0
        });
        const client = new CommandClient(connection, { newID: () => 'id-1', timeoutMs: 1000 });
        connection.connect();

        // Queued behind a first dial that then fails: the drop rejects it, and that is final.
        const pending = client.closePane({ target: 'old' });
        const assertion = expect(pending).rejects.toBeInstanceOf(CommandDisconnectedError);
        sockets.last().serverClose();
        await assertion;

        vi.advanceTimersByTime(10);
        completeHandshake(sockets.last());
        expect(sockets.last().messages().filter((message) => message['type'] === 'command')).toEqual([]);
        expect(sockets.sockets[0]?.messages() ?? []).toEqual([]);
    });

    it('encodes the wire quirks the CLI relies on', async () => {
        const h = harness();

        void h.client.movePaneToWorkspace({ paneID: PANE, workspace: 'beta', create: true });
        expect(h.lastCommand()).toEqual({ command: 'pane-move-to-workspace', pane_id: PANE, name: 'beta', text: 'true', focus: true });
        // #298: the window's move is a gesture; a caller can still ask for a background one.
        void h.client.movePaneToWorkspace({ paneID: PANE, workspace: 'beta', focus: false });
        expect(h.lastCommand()).toEqual({ command: 'pane-move-to-workspace', pane_id: PANE, name: 'beta', focus: false });

        void h.client.labelWorkspace({ workspace: 'dev', op: 'add', values: ['a', 'b'] });
        expect(h.lastCommand()).toEqual({
            command: 'workspace-label',
            name: 'dev',
            label_op: 'add',
            label_values: ['a', 'b']
        });

        void h.client.setSplitRatio(PANE, 0.66);
        expect(h.lastCommand()).toEqual({ command: 'pane-resize', target: PANE, ratio: 0.66 });

        // §LAY-061: the split-path spelling, for a divider no pane can name.
        void h.client.setSplitRatioAtPath({ workspaceID: 'W1', splitPath: 'd', ratio: 0.42 });
        expect(h.lastCommand()).toEqual({
            command: 'set-split-ratio',
            workspace_id: 'W1',
            split_path: 'd',
            ratio: 0.42
        });
        // …and with the tab the divider was drawn in, when the caller knows it.
        void h.client.setSplitRatioAtPath({ workspaceID: 'W1', splitPath: 'd', ratio: 0.42, tabID: 'T2' });
        expect(h.lastCommand()).toEqual({
            command: 'set-split-ratio',
            workspace_id: 'W1',
            tab_id: 'T2',
            split_path: 'd',
            ratio: 0.42
        });

        void h.client.moveWorkspace({ workspace: 'dev' });
        // `group` omitted entirely = "move to top level"; never sent as null.
        expect(h.lastCommand()).toEqual({ command: 'workspace-move', name: 'dev' });

        // The group-header drag (#159): the group's own slot, not its member order.
        void h.client.moveGroup({ group: 'squad', index: 0 });
        expect(h.lastCommand()).toEqual({ command: 'group-move', name: 'squad', index: 0 });
    });

    it('speaks `group-set-repo` and carries a group’s repo on create (app-state-core §5.5)', () => {
        const h = harness();

        void h.client.setGroupRepo({ group: 'G1', repo: '/src/app', createWorktree: true });
        expect(h.lastCommand()).toEqual({ command: 'group-set-repo', name: 'G1', repo: '/src/app', create_worktree: true });
        // `repo: null` is the menu's None: the verb's `clear`, never a null field.
        void h.client.setGroupRepo({ group: 'G1', repo: null });
        expect(h.lastCommand()).toEqual({ command: 'group-set-repo', name: 'G1', clear: true });
        // A registry row by id: the daemon takes it as is.
        void h.client.setGroupRepo({ group: 'G1', repoID: 'r1' });
        expect(h.lastCommand()).toEqual({ command: 'group-set-repo', name: 'G1', repo_id: 'r1' });
        void h.client.setGroupRepo({ group: 'G1', createWorktree: false });
        expect(h.lastCommand()).toEqual({ command: 'group-set-repo', name: 'G1', create_worktree: false });

        void h.client.createGroupForWorkspaces({ name: 'app', workspaceIDs: [], repoID: 'r1', createWorktree: true });
        expect(h.lastCommand()).toEqual({
            command: 'create-group-for-workspaces',
            name: 'app',
            workspace_ids: [],
            repo_id: 'r1',
            create_worktree: true
        });
        void h.client.createGroupForWorkspaces({ name: 'plain', workspaceIDs: [] });
        expect(h.lastCommand()).toEqual({ command: 'create-group-for-workspaces', name: 'plain', workspace_ids: [] });

        void h.client.createWorkspace({ name: 'dev', group: 'G1', groupDefaults: false });
        expect(h.lastCommand()).toEqual({ command: 'workspace-create', name: 'dev', group: 'G1', group_defaults: false, focus: true });

        // wire-protocol.md §6.3: the agent start rides the same create, in the wire's spelling,
        // and an absent field is absent (a stray `agent_prompt` without `start_agent` is refused).
        void h.client.createWorkspace({ name: 'dev', startAgent: 'codex', agentPrompt: 'fix it\nplease', sendPrompt: true });
        expect(h.lastCommand()).toEqual({
            command: 'workspace-create',
            name: 'dev',
            start_agent: 'codex',
            agent_prompt: 'fix it\nplease',
            send_prompt: true,
            focus: true
        });
        void h.client.createWorkspace({ name: 'dev', startAgent: 'claude' });
        expect(h.lastCommand()).toEqual({ command: 'workspace-create', name: 'dev', start_agent: 'claude', focus: true });
    });

    /**
     * #307 / #298: on the wire an absent `focus` is a BACKGROUND create, open or move (what an
     * agent's CLI call gets). Every caller of these builders is one of the window's gestures, so
     * they default to `focus: true`; Seed Test Group passes false for its creates.
     */
    it('defaults the gesture verbs to focus: true, and lets a caller ask for the background', () => {
        const h = harness();
        void h.client.createWorkspace({ name: 'dev' });
        expect(h.lastCommand()).toEqual({ command: 'workspace-create', name: 'dev', focus: true });
        void h.client.createWorkspace({ name: 'seed', focus: false });
        expect(h.lastCommand()).toEqual({ command: 'workspace-create', name: 'seed', focus: false });
        void h.client.openDiff({ repoPath: '/repo', paneID: PANE });
        expect(h.lastCommand()).toEqual({ command: 'diff', repo_path: '/repo', pane_id: PANE, focus: true });
        void h.client.openDiff({ repoPath: '/repo', focus: false });
        expect(h.lastCommand()).toEqual({ command: 'diff', repo_path: '/repo', focus: false });
    });

    it('refuses a resize with both or neither directive', async () => {
        const h = harness();
        await expect(h.client.resizePane({ target: PANE })).rejects.toThrow(/exactly one/);
        await expect(h.client.resizePane({ target: PANE, ratio: 0.5, delta: 0.1 })).rejects.toThrow(/exactly one/);
    });
});

describe('CommandClient reports', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    function reports(socket: FakeWebSocket, type: string): Record<string, unknown>[] {
        return socket.messages().filter((message) => message['type'] === type);
    }

    it('sends focus reports and suppresses duplicates', () => {
        const h = harness();
        h.client.reportFocus('W1', PANE);
        h.client.reportFocus('W1', PANE);
        h.client.reportFocus('W1', null);

        expect(reports(h.socket(), 'focus-report')).toEqual([
            { type: 'focus-report', workspaceID: 'W1', paneID: PANE },
            { type: 'focus-report', workspaceID: 'W1', paneID: null }
        ]);
    });

    it('reports visibility and treats the active workspace as a visibility report', () => {
        const h = harness();
        h.client.reportVisibility('W1', [PANE], true);
        h.client.setActiveWorkspaceReport('W2');

        expect(reports(h.socket(), 'visibility-report')).toEqual([
            { type: 'visibility-report', workspaceID: 'W1', visiblePaneIDs: [PANE], documentVisible: true },
            { type: 'visibility-report', workspaceID: 'W2', visiblePaneIDs: [PANE], documentVisible: true }
        ]);
    });

    it('reports window focus as its own message, never re-sending the visibility report (#472)', () => {
        const h = harness();
        h.client.reportVisibility('W1', [PANE], true);
        h.client.reportWindowFocus(true);
        h.client.reportWindowFocus(false);
        h.client.reportWindowFocus(false);
        h.client.reportWindowFocus(undefined);

        // A visibility report re-asserts the active workspace, which opens a collapsed parent
        // group; a window focusing or blurring must not.
        expect(reports(h.socket(), 'visibility-report')).toHaveLength(1);
        expect(reports(h.socket(), 'window-focus-report')).toEqual([
            { type: 'window-focus-report', windowFocused: true },
            { type: 'window-focus-report', windowFocused: false },
            // Back to unknown takes the earlier answer back.
            { type: 'window-focus-report', windowFocused: null }
        ]);
    });

    it('replays a known window focus after a reconnect, and nothing when it is unknown', () => {
        const h = harness();
        h.client.reportVisibility('W1', [PANE], true);
        h.client.reportWindowFocus(false);
        h.redial();
        expect(reports(h.socket(), 'window-focus-report')).toEqual([{ type: 'window-focus-report', windowFocused: false }]);

        h.client.reportWindowFocus(undefined);
        h.redial();
        expect(reports(h.socket(), 'window-focus-report')).toEqual([]);
    });

    it('re-asserts focus and visibility after a reconnect', () => {
        const h = harness();
        h.client.reportVisibility('W1', [PANE], true);
        h.client.reportFocus('W1', PANE);

        h.redial();

        const socket = h.socket();
        expect(reports(socket, 'visibility-report')).toHaveLength(1);
        expect(reports(socket, 'focus-report')).toHaveLength(1);
        // Marked as a replay: the daemon records it but moves nobody's focus (§12.6).
        expect(reports(socket, 'focus-report')[0]).toEqual({ type: 'focus-report', workspaceID: 'W1', paneID: PANE, replay: true });
    });

    it('marks focus this client only observed (a tab it now shows) record-only, so it moves nobody', () => {
        const h = harness();
        h.client.reportFocus('W1', PANE, { force: true, observed: true });
        h.client.reportFocus('W1', null);
        expect(reports(h.socket(), 'focus-report')).toEqual([
            { type: 'focus-report', workspaceID: 'W1', paneID: PANE, replay: true },
            { type: 'focus-report', workspaceID: 'W1', paneID: null }
        ]);
    });

    it('sends a live report after a reconnect unmarked', () => {
        const h = harness();
        h.client.reportFocus('W1', PANE);
        h.redial();
        h.client.reportFocus('W1', null);
        expect(reports(h.socket(), 'focus-report').at(-1)).toEqual({ type: 'focus-report', workspaceID: 'W1', paneID: null });
    });
});

describe('CommandClient close preparation', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    function deferred() {
        let resolve!: () => void;
        const promise = new Promise<void>(accept => { resolve = accept; });
        return { promise, resolve };
    }

    it('waits for every guard before sending a command or starting its reply timeout', async () => {
        const h = harness();
        const first = deferred(), second = deferred();
        h.client.registerCloseGuard(payload => payload['command'] === 'pane-close' ? first.promise : undefined);
        h.client.registerCloseGuard(payload => payload['command'] === 'pane-close' ? second.promise : undefined);
        const closing = h.client.closePane({ target: PANE });
        expect(h.client.inFlight).toBe(0);
        expect(() => h.lastCommand()).toThrow('no command was sent');
        await vi.advanceTimersByTimeAsync(2000);
        first.resolve(); await Promise.resolve();
        expect(() => h.lastCommand()).toThrow('no command was sent');
        second.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(h.lastCommand()).toEqual({ command: 'pane-close', target: PANE });
        expect(h.client.inFlight).toBe(1);
        h.answer({ ok: true }); await closing;
        h.client.dispose(); h.connection.close();
    });

    it('never sends after a rejected guard and resumes ordinary sending after unregistering it', async () => {
        const h = harness();
        const guard = vi.fn(() => Promise.reject(new Error('document is unsaved')));
        const remove = h.client.registerCloseGuard(guard);
        await expect(h.client.closePane({ target: PANE })).rejects.toThrow('document is unsaved');
        expect(() => h.lastCommand()).toThrow('no command was sent');
        expect(h.client.inFlight).toBe(0);
        remove();
        const closing = h.client.closePane({ target: PANE });
        expect(h.lastCommand()).toEqual({ command: 'pane-close', target: PANE });
        expect(guard).toHaveBeenCalledOnce();
        h.answer({ ok: true }); await closing;
        h.client.dispose(); h.connection.close();
    });

    it('rejects a prepared command if its client is disposed while the guard is pending', async () => {
        const h = harness();
        const preparing = deferred();
        const guard = vi.fn(() => preparing.promise);
        h.client.registerCloseGuard(guard);
        const closing = h.client.closePane({ target: PANE });
        const rejection = expect(closing).rejects.toBeInstanceOf(CommandDisconnectedError);
        h.client.dispose();
        preparing.resolve(); await rejection;
        expect(() => h.lastCommand()).toThrow('no command was sent');
        await expect(h.client.closePane({ target: PANE })).rejects.toBeInstanceOf(CommandDisconnectedError);
        expect(guard).toHaveBeenCalledOnce();
        h.connection.close();
    });
});

it('preserves explicit remote navigation trust grants and clears on the settings command wire', async () => {
    const h = harness();
    try {
        for (const trustedForNavigation of [true, false]) {
            const daemon = { name: 'werk', url: 'https://werk/', trustedForNavigation };
            const pending = h.client.setRemoteDaemons({ daemons: [daemon] });
            expect(h.lastCommand()).toEqual({ command: 'set-remote-daemons', daemons: [daemon] });
            h.answer({ ok: true });
            expect(await pending).toEqual({ ok: true });
        }
    } finally { h.client.dispose(); h.connection.close(); }
});

describe('worktree create progress and cancel (#294)', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    const commandFrames = (h: Harness): Record<string, unknown>[] => h.socket().messages().filter((message) => message['type'] === 'command');

    it('names the create, routes its command-progress frames to onProgress, and only its own', async () => {
        const h = harness();
        const seen: unknown[] = [];
        const pending = h.client.createWorkspace(
            { name: 'x', worktree: 'x', repo: '/code/app', updateMain: true, requestID: 'req-1' },
            { onProgress: (progress) => seen.push(progress) }
        );
        expect(h.lastCommand()).toMatchObject({ command: 'workspace-create', request_id: 'req-1', worktree: 'x', update_main: true });
        const id = commandFrames(h).at(-1)?.['id'] as string;
        h.socket().emit({ type: 'command-progress', id, progress: { kind: 'worktree-create', steps: [] } });
        h.socket().emit({ type: 'command-progress', id: 'someone-else', progress: { kind: 'worktree-create', steps: [{ id: 'fetch' }] } });
        expect(seen).toEqual([{ kind: 'worktree-create', steps: [] }]);
        h.answer({ ok: true, workspace_id: 'W' });
        expect(await pending).toEqual({ ok: true, workspace_id: 'W' });
        // After the reply the id is settled: a late frame goes nowhere.
        h.socket().emit({ type: 'command-progress', id, progress: { kind: 'worktree-create', steps: [] } });
        expect(seen).toHaveLength(1);
    });

    it('re-arms the deadline on every progress frame, so a long create that keeps reporting never times out', async () => {
        const h = harness();
        let settled: unknown = null;
        const pending = h.client
            .createWorkspace({ worktree: 'x', repo: '/code/app' }, { onProgress: () => {} })
            .then((reply) => { settled = reply; }, (error: unknown) => { settled = error; });
        const id = commandFrames(h).at(-1)?.['id'] as string;
        // Five minutes of steady progress, far past the 120 s worktree deadline.
        for (let second = 0; second < 300; second += 10) {
            vi.advanceTimersByTime(10_000);
            h.socket().emit({ type: 'command-progress', id, progress: { kind: 'worktree-create', steps: [] } });
        }
        await Promise.resolve();
        expect(settled).toBeNull();
        // …and silence still times out.
        vi.advanceTimersByTime(120_000);
        await pending;
        expect(settled).toBeInstanceOf(CommandTimeoutError);
    });

    it('omits request_id when there is none, and sends the cancel and prefetch verbs', () => {
        const h = harness();
        void h.client.createWorkspace({ worktree: 'x', repo: '/code/app' });
        expect(h.lastCommand()).not.toHaveProperty('request_id');
        void h.client.cancelWorkspaceCreate('req-1');
        expect(h.lastCommand()).toEqual({ command: 'workspace-create-cancel', request_id: 'req-1' });
        void h.client.prefetchRepo('R1');
        expect(h.lastCommand()).toEqual({ command: 'repo-prefetch', repo_id: 'R1' });
    });
});
