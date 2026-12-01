import { describe, expect, it, vi } from 'vitest';

import { agentPromptKey } from '@kelpi/protocol';

import { findPaneAnywhere } from '../../store/index.js';
import { createAgentTurns } from './agent-turns.js';
import { harness, id, NOW, seeded } from './testing.js';

const W1 = id('aaaaaaaa', 1);
const W2 = id('aaaaaaaa', 2);
const P1 = id('dddddddd', 1);
const P2 = id('dddddddd', 2);
const PM = id('eeeeeeee', 1);

function paneOf(h: ReturnType<typeof harness>, paneID: string) {
    return findPaneAnywhere(h.state(), paneID)?.pane;
}

describe('start', () => {
    it('sets the pane running, records the agent kind and starts the clock', () => {
        const h = harness({ initial: seeded(1) });
        expect(h.send({ command: 'start', pane_id: P1, agent: 'codex' })).toEqual([]);
        expect(paneOf(h, P1)).toMatchObject({
            status: 'running',
            agentKind: 'codex',
            agentStartedAt: NOW,
            backgroundTaskCount: 0
        });
    });

    it('treats a start while already running as a fresh run (the missed stop is absorbed)', () => {
        let clock = NOW;
        const h = harness({ initial: seeded(1), now: () => clock });
        h.send({ command: 'start', pane_id: P1 });
        h.send({ command: 'stop', pane_id: P1, background_tasks: 3 });
        clock = NOW + 60_000;
        h.send({ command: 'start', pane_id: P1 });
        expect(paneOf(h, P1)).toMatchObject({
            status: 'running',
            agentStartedAt: NOW + 60_000,
            backgroundTaskCount: 0
        });
    });

    it('defaults an absent/unknown agent to claude', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1, agent: 'gemini' });
        expect(paneOf(h, P1)?.agentKind).toBe('claude');
    });

    it('is a total no-op for a pane no workspace owns', () => {
        const h = harness({ initial: seeded(1) });
        const before = h.state();
        h.send({ command: 'start', pane_id: id('9999aaaa', 1) });
        expect(h.state()).toBe(before);
        expect(h.broadcasts).toEqual([]);
    });

    it('reaches a PARKED pane (its agent is still running)', () => {
        const h = harness({ initial: seeded(1) });
        h.dispatch({
            type: 'open-markdown-pane',
            workspaceID: W1,
            paneID: PM,
            filePath: '/docs/a.md',
            reusePaneID: P1,
            now: NOW
        });
        expect(h.state().workspaces[0]?.parkedPanes.map((pane) => pane.id)).toEqual([P1]);
        h.send({ command: 'start', pane_id: P1 });
        expect(paneOf(h, P1)?.status).toBe('running');
    });
});

describe('stop', () => {
    it('flips to waitingForInput and notifies + bounces when nobody is watching', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1 });
        h.send({ command: 'stop', pane_id: P1 });
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
        expect(h.broadcasts).toEqual([
            {
                type: 'notification',
                kind: 'agent-waiting',
                paneID: P1,
                workspaceID: W1,
                title: 'w1',
                body: 'Agent is waiting for input',
                dedupeKey: `kelpi-${P1}`
            },
            { type: 'attention-request', paneID: P1, workspaceID: W1 }
        ]);
    });

    it('uses the pane title over the workspace name', () => {
        const h = harness({ initial: seeded(1) });
        h.dispatch({ type: 'pane-title-changed', paneID: P1, title: 'vim README', now: NOW });
        h.send({ command: 'stop', pane_id: P1 });
        expect(h.broadcasts[0]).toMatchObject({ title: 'vim README' });
    });

    it('suppresses both when the pane is focused in the active workspace of an active client', () => {
        const h = harness({ initial: seeded(1), isAppActive: () => true });
        h.send({ command: 'stop', pane_id: P1 });
        expect(h.broadcasts).toEqual([]);
    });

    it('still notifies (but does not bounce) when a client is active on ANOTHER pane', () => {
        const h = harness({ initial: seeded(1), isAppActive: () => true });
        h.dispatch({ type: 'split-pane', workspaceID: W1, paneID: P2, direction: 'horizontal', now: NOW });
        h.send({ command: 'stop', pane_id: P1 });
        expect(h.broadcasts).toEqual([expect.objectContaining({ type: 'notification' })]);
    });

    it('keeps the pane RUNNING and stays silent while background work is in flight', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1 });
        h.send({ command: 'stop', pane_id: P1, background_tasks: 2 });
        expect(paneOf(h, P1)).toMatchObject({ status: 'running', backgroundTaskCount: 2 });
        expect(h.broadcasts).toEqual([]);

        // The final empty Stop lands once the background units finish.
        h.send({ command: 'stop', pane_id: P1, background_tasks: 0 });
        expect(paneOf(h, P1)).toMatchObject({ status: 'waitingForInput', backgroundTaskCount: 0 });
        expect(h.broadcasts).toHaveLength(2);
    });

    it('defaults background_tasks to 0 when the field is absent', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'stop', pane_id: P1 });
        expect(paneOf(h, P1)?.backgroundTaskCount).toBe(0);
    });
});

describe('notification', () => {
    it('routes through the stop transition and posts the wire title/body', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'notification', pane_id: P1, title: 'Claude', body: 'Approve Bash?' });
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
        expect(h.broadcasts).toEqual([
            {
                type: 'notification',
                kind: 'agent-notification',
                paneID: P1,
                workspaceID: W1,
                title: 'Claude',
                body: 'Approve Bash?',
                dedupeKey: `kelpi-${P1}`
            }
        ]);
    });

    it('is NOT background-suppressed (a permission prompt is actionable) and never bounces', () => {
        const h = harness({ initial: seeded(1) });
        h.send({
            command: 'notification',
            pane_id: P1,
            title: 'Codex',
            body: 'Approval requested: Bash',
            background_tasks: 4
        });
        expect(paneOf(h, P1)).toMatchObject({ status: 'running', backgroundTaskCount: 4 });
        expect(h.broadcasts).toEqual([expect.objectContaining({ kind: 'agent-notification' })]);
    });

    it('is suppressed by focus like the stop path', () => {
        const h = harness({ initial: seeded(1), isAppActive: () => true });
        h.send({ command: 'notification', pane_id: P1, title: 't', body: 'b' });
        expect(h.broadcasts).toEqual([]);
    });

    it('defaults an absent title/body', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'notification', pane_id: P1 });
        expect(h.broadcasts[0]).toMatchObject({ title: 'Agent', body: '' });
    });
});

describe('error', () => {
    it('always posts, focused or not, with the Agent Error title', () => {
        const h = harness({ initial: seeded(1), isAppActive: () => true });
        h.send({ command: 'error', pane_id: P1, message: 'boom' });
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
        expect(h.broadcasts).toEqual([
            {
                type: 'notification',
                kind: 'agent-error',
                paneID: P1,
                workspaceID: W1,
                title: 'Agent Error',
                body: 'boom',
                dedupeKey: `kelpi-${P1}`
            }
        ]);
    });

    it('defaults the message', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'error', pane_id: P1 });
        expect(h.broadcasts[0]).toMatchObject({ body: 'Unknown error' });
    });
});

describe('muted workspace (agent-lifecycle §7.6)', () => {
    it('marks the stop notification and attention request muted, keeping the pane status', () => {
        const h = harness({ initial: seeded(1) });
        h.dispatch({ type: 'set-workspace-muted', id: W1, muted: true });
        h.send({ command: 'start', pane_id: P1 });
        h.send({ command: 'stop', pane_id: P1 });
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
        expect(h.broadcasts).toEqual([
            {
                type: 'notification',
                kind: 'agent-waiting',
                paneID: P1,
                workspaceID: W1,
                title: 'w1',
                body: 'Agent is waiting for input',
                dedupeKey: `kelpi-${P1}`,
                muted: true
            },
            { type: 'attention-request', paneID: P1, workspaceID: W1, muted: true }
        ]);
    });

    it('marks agent notifications and errors muted, errors included while focused', () => {
        const h = harness({ initial: seeded(1), isAppActive: () => true });
        h.dispatch({ type: 'set-workspace-muted', id: W1, muted: true });
        h.send({ command: 'error', pane_id: P1, message: 'boom' });
        expect(h.broadcasts).toEqual([expect.objectContaining({ kind: 'agent-error', muted: true })]);

        const unfocused = harness({ initial: seeded(1) });
        unfocused.dispatch({ type: 'set-workspace-muted', id: W1, muted: true });
        unfocused.send({ command: 'notification', pane_id: P1, title: 't', body: 'b' });
        expect(unfocused.broadcasts).toEqual([expect.objectContaining({ kind: 'agent-notification', muted: true })]);
    });

    it('mutes only the muted workspace, and follows the flag when it changes', () => {
        const h = harness({ initial: seeded(2) });
        h.dispatch({ type: 'set-workspace-muted', id: W2, muted: true });
        h.send({ command: 'stop', pane_id: P1 });
        h.send({ command: 'stop', pane_id: P2 });
        expect(h.broadcasts.filter((message) => message['type'] === 'notification')).toEqual([
            expect.not.objectContaining({ muted: true }),
            expect.objectContaining({ workspaceID: W2, muted: true })
        ]);
        expect(h.broadcasts.filter((message) => message['muted'] === undefined)).toHaveLength(2);

        h.dispatch({ type: 'set-workspace-muted', id: W2, muted: false });
        h.send({ command: 'start', pane_id: P2 });
        h.send({ command: 'stop', pane_id: P2 });
        expect(h.broadcasts.slice(-2).every((message) => !('muted' in message))).toBe(true);
    });
});

describe('session-start / session-end', () => {
    it('binds the session id and kind without touching status', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'session-start', pane_id: P1, session_id: 'abc-123', agent: 'codex' });
        expect(paneOf(h, P1)).toMatchObject({
            agentSessionID: 'abc-123',
            agentKind: 'codex',
            status: 'idle'
        });
        expect(h.broadcasts).toEqual([]);
    });

    it('records the reported launch profile, and keeps the last-known one when a line omits it', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'session-start', pane_id: P1, session_id: 'abc-123', agent: 'claude', profile: 'work' });
        expect(paneOf(h, P1)).toMatchObject({ agentSessionID: 'abc-123', agentProfileName: 'work' });

        // An older CLI's session-start carries no profile: the recorded one survives.
        h.send({ command: 'session-start', pane_id: P1, session_id: 'def-456', agent: 'claude' });
        expect(paneOf(h, P1)).toMatchObject({ agentSessionID: 'def-456', agentProfileName: 'work' });
    });

    it('clears the id ONLY when it still matches, and persists immediately either way', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'session-start', pane_id: P1, session_id: 'live' });
        const persistsBefore = h.persistsNow.length;

        h.send({ command: 'session-end', pane_id: P1, session_id: 'stale' });
        expect(paneOf(h, P1)?.agentSessionID).toBe('live');
        expect(h.persistsNow.length).toBe(persistsBefore + 1);

        h.send({ command: 'session-end', pane_id: P1, session_id: 'live' });
        expect(paneOf(h, P1)?.agentSessionID).toBeNull();
        expect(paneOf(h, P1)?.agentKind).toBe('claude');
        expect(h.persistsNow.length).toBe(persistsBefore + 2);
    });

    it('drops every event for a pane whose agent is being restarted (#372)', () => {
        let muted = false;
        const h = harness({ initial: seeded(1), agentEventsMuted: (paneID) => muted && paneID === P1 });
        h.send({ command: 'session-start', pane_id: P1, session_id: 'live' });

        // The dying agent's hooks: none of them may clear the session the restart resumes.
        muted = true;
        h.send({ command: 'session-end', pane_id: P1, session_id: 'live' });
        h.send({ command: 'start', pane_id: P1 });
        expect(paneOf(h, P1)).toMatchObject({ agentSessionID: 'live', status: 'idle' });

        muted = false;
        h.send({ command: 'session-end', pane_id: P1, session_id: 'live' });
        expect(paneOf(h, P1)?.agentSessionID).toBeNull();
    });

    it('binds the session through the dual-fire on a bare stop', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'stop', pane_id: P1, session_id: 'dual-1', agent: 'codex' });
        expect(paneOf(h, P1)).toMatchObject({
            agentSessionID: 'dual-1',
            agentKind: 'codex',
            status: 'waitingForInput'
        });
    });

    it('does not dual-fire on session-end (its whole purpose is dropping the id)', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'session-start', pane_id: P1, session_id: 'live' });
        h.send({ command: 'session-end', pane_id: P1, session_id: 'live' });
        expect(paneOf(h, P1)?.agentSessionID).toBeNull();
    });
});

describe('routing across workspaces', () => {
    it('targets the workspace that owns the pane, not the active one', () => {
        const h = harness({ initial: seeded(2) });
        expect(h.state().lastActiveWorkspaceID).toBe(W2);
        h.send({ command: 'stop', pane_id: P1 });
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
        expect(paneOf(h, P2)?.status).toBe('idle');
        expect(h.broadcasts[0]).toMatchObject({ workspaceID: W1 });
    });

    it('honors an injected focus predicate over the daemon-canonical one', () => {
        const h = harness({
            initial: seeded(1),
            isAppActive: () => true,
            isPaneFocused: () => false
        });
        h.send({ command: 'stop', pane_id: P1 });
        expect(h.broadcasts).toEqual([expect.objectContaining({ type: 'notification' })]);
    });
});

describe('agent.event plugin events (#387, agent-lifecycle §7.7)', () => {
    /** A line's event is published once its dual-fire applied, or by the next microtask. */
    const settle = (): Promise<void> => new Promise((resolve) => queueMicrotask(resolve));

    it('fires for the focused pane of an active app, where no desktop notification shows', async () => {
        const h = harness({ initial: seeded(1), isAppActive: () => true });
        h.send({ command: 'stop', pane_id: P1 });
        expect(h.broadcasts).toEqual([]);
        await settle();
        // An older CLI's line: none of the optional keys, and no `muted` key either.
        expect(h.agentEvents).toStrictEqual([
            { type: 'stop', paneID: P1, workspaceID: W1, agent: 'claude', status: 'waitingForInput' }
        ]);
    });

    it('marks a muted workspace muted: true', async () => {
        const h = harness({ initial: seeded(1) });
        h.dispatch({ type: 'set-workspace-muted', id: W1, muted: true });
        h.send({ command: 'notification', pane_id: P1, title: 't', body: 'b' });
        await settle();
        expect(h.agentEvents).toStrictEqual([
            {
                type: 'notification',
                paneID: P1,
                workspaceID: W1,
                agent: 'claude',
                status: 'waitingForInput',
                title: 't',
                body: 'b',
                muted: true
            }
        ]);
    });

    it('fires for a notification on a pane already waitingForInput (status unchanged)', async () => {
        const h = harness({ initial: seeded(1), isAppActive: () => true });
        h.send({ command: 'stop', pane_id: P1 });
        await settle();
        h.send({ command: 'notification', pane_id: P1, title: 'Claude', body: 'Approve Bash?' });
        await settle();
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
        expect(h.agentEvents.map((event) => [event.type, event.status])).toEqual([
            ['stop', 'waitingForInput'],
            ['notification', 'waitingForInput']
        ]);
    });

    it('fires for a stop while background tasks keep the pane running', async () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1 });
        h.send({ command: 'stop', pane_id: P1, background_tasks: 2 });
        expect(h.broadcasts).toEqual([]);
        await settle();
        expect(h.agentEvents).toStrictEqual([
            { type: 'start', paneID: P1, workspaceID: W1, agent: 'claude', status: 'running' },
            { type: 'stop', paneID: P1, workspaceID: W1, agent: 'claude', status: 'running', backgroundTasks: 2 }
        ]);
    });

    it('publishes after the store applied the event, so pane state already agrees', async () => {
        const seen: [string, string | undefined][] = [];
        const h = harness({
            initial: seeded(1),
            emitAgentEvent: (event) => {
                seen.push([event.status, paneOf(h, P1)?.status]);
            }
        });
        h.send({ command: 'start', pane_id: P1 });
        await settle();
        h.send({ command: 'stop', pane_id: P1 });
        await settle();
        expect(seen).toEqual([
            ['running', 'running'],
            ['waitingForInput', 'waitingForInput']
        ]);
    });

    it('gives each of two lines in one tick its own event, against the state its line left', async () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1 });
        h.send({ command: 'stop', pane_id: P1 });
        await settle();
        expect(h.agentEvents.map((event) => [event.type, event.status])).toEqual([
            ['start', 'running'],
            ['stop', 'waitingForInput']
        ]);
    });

    it('keeps the state its own line left when a pane-close follows in the same socket chunk', async () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1 });
        h.send({ command: 'stop', pane_id: P1, last_assistant_message: 'Done.' });
        // The next line of the chunk, before any microtask: what `pane-close` does to the store.
        h.dispatch({ type: 'close-pane', workspaceID: W1, paneID: P1 });
        expect(paneOf(h, P1)).toBeUndefined();
        await settle();
        expect(h.agentEvents).toStrictEqual([
            { type: 'start', paneID: P1, workspaceID: W1, agent: 'claude', status: 'running' },
            {
                type: 'stop',
                paneID: P1,
                workspaceID: W1,
                agent: 'claude',
                status: 'waitingForInput',
                lastAssistantMessage: 'Done.'
            }
        ]);
    });

    it('sends nothing for an agentEventsMuted pane (#372) or an unknown pane', async () => {
        const h = harness({ initial: seeded(1), agentEventsMuted: (paneID) => paneID === P1 });
        h.send({ command: 'stop', pane_id: P1, session_id: 'live' });
        h.send({ command: 'notification', pane_id: P1 });
        h.send({ command: 'stop', pane_id: id('9999aaaa', 1), session_id: 'gone' });
        await settle();
        expect(h.agentEvents).toEqual([]);
    });

    it.each(['permission_prompt', 'idle_prompt'])('carries notification_type %s as notificationType', async (kind) => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'notification', pane_id: P1, title: 'Claude Code', body: 'Needs you', notification_type: kind });
        await settle();
        expect(h.agentEvents).toHaveLength(1);
        expect(h.agentEvents[0]).toMatchObject({ type: 'notification', notificationType: kind });
    });

    it('carries the final reply of a stop, and the truncated flag when the CLI cut it', async () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'stop', pane_id: P1, last_assistant_message: 'All 12 tests pass.' });
        h.send({
            command: 'stop',
            pane_id: P1,
            last_assistant_message: 'x'.repeat(100),
            last_assistant_message_truncated: true,
            transcript_path: '/tmp/t.jsonl'
        });
        await settle();
        expect(h.agentEvents[0]).toMatchObject({ lastAssistantMessage: 'All 12 tests pass.' });
        expect(h.agentEvents[0]).not.toHaveProperty('lastAssistantMessageTruncated');
        expect(h.agentEvents[1]).toMatchObject({
            lastAssistantMessage: 'x'.repeat(100),
            lastAssistantMessageTruncated: true,
            transcriptPath: '/tmp/t.jsonl'
        });
    });

    it('is one event per line through the dual-fire, carrying the session and kind it bound', async () => {
        const h = harness({ initial: seeded(1) });
        // A missed SessionStart: the codex stop's dual-fire binds the session.
        h.send({ command: 'stop', pane_id: P1, session_id: 'sess-1', agent: 'codex' });
        expect(h.agentEvents).toHaveLength(1);
        await settle();
        expect(h.agentEvents).toStrictEqual([
            {
                type: 'stop',
                paneID: P1,
                workspaceID: W1,
                agent: 'codex',
                sessionID: 'sess-1',
                status: 'waitingForInput'
            }
        ]);
    });

    it('pairs a dual-fire with its own line, so an unrelated line in the same tick leaves a held stop as built', async () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'stop', pane_id: P1 });
        // The next line of the chunk is no hook, but its session_id dual-fires a session-start.
        h.send({ command: 'ping', pane_id: P1, session_id: 'sess-ping' });
        expect(paneOf(h, P1)?.agentSessionID).toBe('sess-ping');
        await settle();
        expect(h.agentEvents).toStrictEqual([
            { type: 'stop', paneID: P1, workspaceID: W1, agent: 'claude', status: 'waitingForInput' }
        ]);
    });

    it('covers every verb: start, error, notification, session-start and session-end', async () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'session-start', pane_id: P1, session_id: 's1', transcript_path: '/tmp/s1.jsonl' });
        h.send({ command: 'start', pane_id: P1, session_id: 's1' });
        h.send({
            command: 'notification',
            pane_id: P1,
            agent: 'codex',
            title: 'Codex',
            body: 'Approval requested: Bash',
            background_tasks: 1,
            tool_name: 'Bash',
            transcript_path: '/tmp/s1.jsonl'
        });
        h.send({ command: 'error', pane_id: P1, message: 'boom' });
        h.send({ command: 'session-end', pane_id: P1, session_id: 's1' });
        await settle();
        expect(h.agentEvents).toStrictEqual([
            {
                type: 'session-start',
                paneID: P1,
                workspaceID: W1,
                agent: 'claude',
                sessionID: 's1',
                status: 'idle',
                transcriptPath: '/tmp/s1.jsonl'
            },
            { type: 'start', paneID: P1, workspaceID: W1, agent: 'claude', sessionID: 's1', status: 'running' },
            {
                type: 'notification',
                paneID: P1,
                workspaceID: W1,
                agent: 'claude',
                sessionID: 's1',
                status: 'running',
                title: 'Codex',
                body: 'Approval requested: Bash',
                transcriptPath: '/tmp/s1.jsonl',
                backgroundTasks: 1,
                toolName: 'Bash'
            },
            {
                type: 'error',
                paneID: P1,
                workspaceID: W1,
                agent: 'claude',
                sessionID: 's1',
                status: 'waitingForInput',
                message: 'boom'
            },
            // The session it ended is gone from the pane, so no sessionID.
            { type: 'session-end', paneID: P1, workspaceID: W1, agent: 'claude', status: 'waitingForInput' }
        ]);
    });
});

// ── #472 notification_type and #483 resume (agent-lifecycle.md §5.3, §5.11) ──────────

const SESSION = 'abc-123';

function permissionPrompt(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        command: 'notification',
        pane_id: P1,
        title: 'Claude Code',
        body: 'Claude needs your permission to use Bash',
        notification_type: 'permission_prompt',
        session_id: SESSION,
        ...extra
    };
}

function idlePrompt(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        command: 'notification',
        pane_id: P1,
        title: 'Claude Code',
        body: 'Claude is waiting for your input',
        notification_type: 'idle_prompt',
        session_id: SESSION,
        ...extra
    };
}

const notifications = (h: ReturnType<typeof harness>) => h.broadcasts.filter((event) => event['type'] === 'notification');

describe('idle_prompt (#472)', () => {
    it('is silent after the Stop banner for the same turn, and changes no status', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send({ command: 'stop', pane_id: P1, session_id: SESSION });
        expect(notifications(h)).toHaveLength(1);
        const persists = h.persists.length;

        h.send(idlePrompt());
        expect(notifications(h)).toHaveLength(1);
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
        expect(h.persists.length).toBe(persists + 1); // the dual-fire's session refresh, not the reminder
    });

    it('reminds once about a turn whose Stop banner was suppressed because the user was looking', () => {
        let looking = true;
        const h = harness({ initial: seeded(1), isAppActive: () => looking });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send({ command: 'stop', pane_id: P1, session_id: SESSION });
        expect(notifications(h)).toEqual([]);

        // They walked away without clicking in, so the pane still waits.
        looking = false;
        h.send(idlePrompt());
        expect(notifications(h)).toEqual([
            expect.objectContaining({ kind: 'agent-notification', paneID: P1, body: 'Claude is waiting for your input' })
        ]);
        // And only once: the reminder is a banner too.
        h.send(idlePrompt());
        expect(notifications(h)).toHaveLength(1);
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
    });

    it('never raises a pane the user acknowledged back to waiting, and posts nothing for it', () => {
        const h = harness({ initial: seeded(1), isAppActive: () => true });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send({ command: 'stop', pane_id: P1, session_id: SESSION });
        // The 600 ms focus dwell, as `ws/sync.ts` dispatches it.
        h.dispatch({ type: 'pane-agent-event', paneID: P1, event: { type: 'clearPaneStatus' }, now: NOW });
        expect(paneOf(h, P1)?.status).toBe('idle');

        const unattended = harness({ initial: h.state() });
        unattended.send(idlePrompt());
        expect(paneOf(unattended, P1)?.status).toBe('idle');
        expect(unattended.broadcasts).toEqual([]);
    });

    it('stands in for a missed Stop on a running pane, as it always did', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send(idlePrompt());
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
        expect(notifications(h)).toEqual([expect.objectContaining({ kind: 'agent-notification' })]);
    });

    it('a new run clears the banner flag, so its own suppressed Stop is reminded about', () => {
        let looking = false;
        const h = harness({ initial: seeded(1), isAppActive: () => looking });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send({ command: 'stop', pane_id: P1, session_id: SESSION });
        expect(notifications(h)).toHaveLength(1);

        looking = true;
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send({ command: 'stop', pane_id: P1, session_id: SESSION });
        expect(notifications(h)).toHaveLength(1);
        looking = false;
        h.send(idlePrompt());
        expect(notifications(h)).toHaveLength(2);
    });

    it('counts an error banner and a permission banner as the turn\'s banner', () => {
        const errored = harness({ initial: seeded(1) });
        errored.send({ command: 'error', pane_id: P1, message: 'boom' });
        errored.send(idlePrompt());
        expect(notifications(errored).map((event) => event['kind'])).toEqual(['agent-error']);

        const prompted = harness({ initial: seeded(1) });
        prompted.send({ command: 'start', pane_id: P1, session_id: SESSION });
        prompted.send(permissionPrompt());
        prompted.send(idlePrompt());
        expect(notifications(prompted).map((event) => event['kind'])).toEqual(['agent-notification']);
    });

    it('does not count a muted workspace\'s banner, which no window showed', () => {
        const agentTurns = createAgentTurns();
        const h = harness({ initial: seeded(1), agentTurns });
        h.dispatch({ type: 'set-workspace-muted', id: W1, muted: true });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send({ command: 'stop', pane_id: P1, session_id: SESSION });
        expect(notifications(h)).toEqual([expect.objectContaining({ muted: true })]);
        expect(agentTurns.get(P1).bannerSinceRun).toBe(false);
    });
});

/** What Claude's PermissionRequest hook sends for one tool (`kelpi event permission-request`). */
function permissionRequest(tool: { name: string; input: Record<string, unknown>; agent?: string }): Record<string, unknown> {
    return {
        command: 'permission-request',
        pane_id: P1,
        tool_name: tool.name,
        tool_input: tool.input,
        session_id: SESSION,
        ...(tool.agent === undefined ? {} : { agent_id: tool.agent })
    };
}

/** What `kelpi event resume` sends after that tool finished: the identity hashed, and its agent and tool. */
function resumeFor(tool: { name: string; input: Record<string, unknown>; agent?: string }, session = SESSION): Record<string, unknown> {
    return {
        command: 'resume',
        pane_id: P1,
        session_id: session,
        prompt_key: agentPromptKey({ ...(tool.agent === undefined ? {} : { agentID: tool.agent }), toolName: tool.name, toolInput: tool.input }),
        tool_name: tool.name,
        ...(tool.agent === undefined ? {} : { agent_id: tool.agent })
    };
}

const BASH = { name: 'Bash', input: { command: 'rm -rf build', description: 'Clean' } };
const SUB_A = { name: 'Bash', input: { command: 'pnpm test' }, agent: 'agent-a' };
const SUB_B = { name: 'Read', input: { file_path: '/work/app/README.md' }, agent: 'agent-b' };

/** start, a PermissionRequest for `tool`, then its permission_prompt notification ~6 s later. */
function prompted(h: ReturnType<typeof harness>, tool: { name: string; input: Record<string, unknown>; agent?: string } = BASH): void {
    h.send({ command: 'start', pane_id: P1, session_id: SESSION });
    h.send(permissionRequest(tool));
    h.send(permissionPrompt());
}

describe('resume (#483)', () => {
    it('puts a pane back to running when the prompted tool finishes, keeping the turn\'s clock', () => {
        let clock = NOW;
        const h = harness({ initial: seeded(1), now: () => clock });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        clock = NOW + 30_000;
        h.send(permissionRequest(BASH));
        h.send(permissionPrompt());
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');

        clock = NOW + 45_000;
        h.send(resumeFor(BASH));
        expect(paneOf(h, P1)).toMatchObject({ status: 'running', agentStartedAt: NOW, agentSessionID: SESSION });
    });

    it('matches the prompt whatever the key order of its input', () => {
        const h = harness({ initial: seeded(1) });
        prompted(h);
        h.send(resumeFor({ name: 'Bash', input: { description: 'Clean', command: 'rm -rf build' } }));
        expect(paneOf(h, P1)?.status).toBe('running');
    });

    it('still applies after the focus dwell cleared the pane to idle: clicking in is how you answer', () => {
        const h = harness({ initial: seeded(1) });
        prompted(h);
        h.dispatch({ type: 'pane-agent-event', paneID: P1, event: { type: 'clearPaneStatus' }, now: NOW });
        expect(paneOf(h, P1)?.status).toBe('idle');

        h.send(resumeFor(BASH));
        expect(paneOf(h, P1)?.status).toBe('running');
    });

    // The two sequences the review found, each of which marked the pane running while a prompt
    // was still open: a session-only match let any tool result in the same session resume it.
    it('stays waiting when a parallel subagent finishes a tool while another subagent\'s prompt is open', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send(permissionRequest(SUB_A));
        h.send(permissionPrompt());
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');

        // Subagent B was never prompted; its tool result carries the parent's session id.
        h.send(resumeFor(SUB_B));
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
        // Nor does a resume for A's tool as if it came from the main thread count.
        h.send(resumeFor({ name: SUB_A.name, input: SUB_A.input }));
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');

        h.send(resumeFor(SUB_A));
        expect(paneOf(h, P1)?.status).toBe('running');
    });

    it('stays waiting on the second of two queued prompts after the first is answered', () => {
        const first = { name: 'Bash', input: { command: 'git push' } };
        const second = { name: 'Edit', input: { file_path: '/work/app/a.ts', old_string: 'a', new_string: 'b' } };
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send(permissionRequest(first));
        h.send(permissionRequest(second));
        h.send(permissionPrompt());

        h.send(resumeFor(first));
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
        h.send(resumeFor(second));
        expect(paneOf(h, P1)?.status).toBe('running');
    });

    it('ignores the main agent\'s other parallel tool calls while one of them is prompting', () => {
        const h = harness({ initial: seeded(1) });
        prompted(h);
        h.send(resumeFor({ name: 'Read', input: { file_path: '/work/app/package.json' } }));
        h.send(resumeFor({ name: 'Grep', input: { pattern: 'TODO' } }));
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
    });

    it('ignores a parallel call of the prompted tool that never prompted (an allowed npm test beside a prompted rm)', () => {
        const h = harness({ initial: seeded(1) });
        prompted(h);
        h.send(resumeFor({ name: 'Bash', input: { command: 'npm test' } }));
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
        h.send(resumeFor(BASH));
        expect(paneOf(h, P1)?.status).toBe('running');
    });

    it('fails safe for a prompt whose input another hook rewrote (an updatedInput decision): the pane waits for Stop', () => {
        const h = harness({ initial: seeded(1) });
        prompted(h);
        h.send(resumeFor({ name: 'Bash', input: { command: 'rm -rf build/cache' } }));
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
    });

    it('fails safe for a rewritten input from a resume that names no tool (an older CLI)', () => {
        const h = harness({ initial: seeded(1) });
        prompted(h);
        const { tool_name: _tool, ...bare } = resumeFor({ name: 'Bash', input: { command: 'rm -rf build/cache' } });
        h.send(bare);
        h.send({ command: 'stop', pane_id: P1, session_id: SESSION });
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
    });

    // The review's stale-prompt cases: an entry that never gets its own tool result must not switch
    // #483 off for the rest of the turn.
    it('resumes after AskUserQuestion, whose result carries the answers its prompt did not', () => {
        const questions = [{ question: 'Which test runner?', header: 'Runner', options: [{ label: 'vitest' }, { label: 'jest' }], multiSelect: false }];
        const h = harness({ initial: seeded(1) });
        prompted(h, { name: 'AskUserQuestion', input: { questions } });
        h.send(resumeFor({ name: 'AskUserQuestion', input: { questions, answers: { 'Which test runner?': 'vitest' } } }));
        expect(paneOf(h, P1)?.status).toBe('running');
    });

    it('resumes after ExitPlanMode, whose result carries the plan file Claude injected', () => {
        const plan = '1. Add the flag\n2. Wire it\n3. Test it';
        const h = harness({ initial: seeded(1) });
        prompted(h, { name: 'ExitPlanMode', input: { plan } });
        h.send(resumeFor({ name: 'ExitPlanMode', input: { plan, planFilePath: '/Users/dev/.claude/plans/quiet-otter.md' } }));
        expect(paneOf(h, P1)?.status).toBe('running');
    });

    it('resumes on a subagent\'s later approved prompt after it carried on past a declined one', () => {
        const declined = { name: 'Bash', input: { command: 'rm -rf dist' }, agent: 'agent-a' };
        const approved = { name: 'Bash', input: { command: 'pnpm build' }, agent: 'agent-a' };
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        // Esc on the background subagent's prompt: the tool is denied, no result ever comes.
        h.send(permissionRequest(declined));
        h.send(permissionRequest(approved));
        h.send(permissionPrompt());
        h.send(resumeFor(approved));
        expect(paneOf(h, P1)?.status).toBe('running');
    });

    it('stays waiting while the second of one agent\'s two parallel prompts is unanswered', () => {
        const first = { name: 'Bash', input: { command: 'git fetch' } };
        const second = { name: 'Bash', input: { command: 'git push' } };
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send(permissionRequest(first));
        h.send(permissionRequest(second));
        h.send(permissionPrompt());
        h.send(resumeFor(first));
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
        h.send(resumeFor(second));
        expect(paneOf(h, P1)?.status).toBe('running');
    });

    it('ignores a sibling agent\'s result for the same tool', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send(permissionRequest(SUB_A));
        h.send(permissionPrompt());
        h.send(resumeFor({ name: 'Bash', input: { command: 'ls' }, agent: 'agent-b' }));
        h.send(resumeFor({ name: 'Bash', input: { command: 'ls' } }));
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
    });

    it('does nothing for a prompt the daemon never saw (no PermissionRequest hook), which is the old behavior', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send(permissionPrompt());
        h.send(resumeFor(BASH));
        h.send({ command: 'resume', pane_id: P1, session_id: SESSION });
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
    });

    it('arms and opens the prompt from a Codex approval, which names its tool and carries no notification_type', () => {
        const codexTool = { name: 'Bash', input: { command: 'cargo test' } };
        const key = agentPromptKey({ toolName: codexTool.name, toolInput: codexTool.input });
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1, agent: 'codex', session_id: SESSION });
        h.send({ command: 'notification', pane_id: P1, agent: 'codex', title: 'Codex', tool_name: 'Bash', session_id: SESSION, prompt_key: key });
        h.send({ command: 'resume', pane_id: P1, agent: 'codex', session_id: SESSION, prompt_key: agentPromptKey({ toolName: 'Read', toolInput: {} }) });
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
        h.send({ command: 'resume', pane_id: P1, agent: 'codex', session_id: SESSION, prompt_key: key });
        expect(paneOf(h, P1)).toMatchObject({ status: 'running', agentKind: 'codex' });
    });

    it('closes a prompt a provider decided, so it never blocks a later one', async () => {
        const agentTurns = createAgentTurns();
        let behavior: 'allow' | 'deny' | 'abstain' = 'deny';
        const h = harness({
            initial: seeded(1),
            agentTurns,
            decidePermission: () => ({ provider: 'test.provider', result: Promise.resolve({ behavior }) })
        });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send(permissionRequest(SUB_A));
        expect(agentTurns.get(P1).pendingPrompts).toHaveLength(1);
        await vi.waitFor(() => expect(agentTurns.get(P1).pendingPrompts).toEqual([]));

        behavior = 'abstain';
        h.send(permissionRequest(BASH));
        h.send(permissionPrompt());
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(agentTurns.get(P1).pendingPrompts).toHaveLength(1);
        h.send(resumeFor(BASH));
        expect(paneOf(h, P1)?.status).toBe('running');
    });

    it('is a no-op after the turn\'s Stop: a late tool result cannot reopen a finished turn', () => {
        const h = harness({ initial: seeded(1) });
        prompted(h);
        h.send({ command: 'stop', pane_id: P1, session_id: SESSION });
        const before = h.state();
        h.send(resumeFor(BASH));
        expect(h.state()).toBe(before);
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
    });

    it('resumes only once per prompt', () => {
        const h = harness({ initial: seeded(1) });
        prompted(h);
        h.send(resumeFor(BASH));
        // With the pane idle again, the same tool's next result must not run it on the strength
        // of the prompt it already answered.
        h.dispatch({ type: 'pane-agent-event', paneID: P1, event: { type: 'setPaneStatus', status: 'idle' }, now: NOW });
        h.send(resumeFor(BASH));
        expect(paneOf(h, P1)?.status).toBe('idle');
    });

    it('ignores a resume from another session', () => {
        const h = harness({ initial: seeded(1) });
        prompted(h);
        h.send(resumeFor(BASH, 'someone-else'));
        expect(paneOf(h, P1)?.status).toBe('waitingForInput');
    });

    it.each<[string, Record<string, unknown>]>([
        ['start', { command: 'start', pane_id: P1, session_id: SESSION }],
        ['error', { command: 'error', pane_id: P1, message: 'boom' }],
        ['session-end', { command: 'session-end', pane_id: P1, session_id: SESSION }],
        ['a new session', { command: 'session-start', pane_id: P1, session_id: 'next' }]
    ])('is disarmed, its prompt closed, by %s', (_label, line) => {
        const agentTurns = createAgentTurns();
        const h = harness({ initial: seeded(1), agentTurns });
        prompted(h);
        h.send(line);
        expect(agentTurns.get(P1).pendingPrompts).toEqual([]);
        h.dispatch({ type: 'pane-agent-event', paneID: P1, event: { type: 'clearPaneStatus' }, now: NOW });
        const before = h.state();
        h.send(resumeFor(BASH));
        expect(h.state()).toBe(before);
    });

    it('resets the turn memory on start, so the next prompt starts from nothing', () => {
        const agentTurns = createAgentTurns();
        const h = harness({ initial: seeded(1), agentTurns });
        prompted(h);
        expect(agentTurns.get(P1)).toMatchObject({ resumeArmed: { sessionID: SESSION }, bannerSinceRun: true });
        expect(agentTurns.get(P1).pendingPrompts).toHaveLength(1);
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        expect(agentTurns.size).toBe(0);
    });

    it('takes no dual-fire: a profile riding the line binds nothing', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'session-start', pane_id: P1, session_id: SESSION, profile: 'work' });
        prompted(h);
        h.send({ ...resumeFor(BASH), profile: 'other' });
        expect(paneOf(h, P1)).toMatchObject({ status: 'running', agentProfileName: 'work' });
    });

    it('publishes no agent.event and posts nothing, applied or not', () => {
        const h = harness({ initial: seeded(1) });
        prompted(h);
        return new Promise((resolve) => setTimeout(resolve, 0)).then(() => {
            const events = h.agentEvents.length;
            const broadcasts = h.broadcasts.length;
            h.send(resumeFor(BASH));
            h.send(resumeFor(BASH));
            return Promise.resolve().then(() => {
                expect(h.agentEvents.length).toBe(events);
                expect(h.broadcasts.length).toBe(broadcasts);
            });
        });
    });

    it('is a total no-op for a pane no workspace owns', () => {
        const h = harness({ initial: seeded(1) });
        const before = h.state();
        h.send({ command: 'resume', pane_id: id('9999aaaa', 1), session_id: SESSION, prompt_key: 'p1:0' });
        expect(h.state()).toBe(before);
    });
});

describe('notification types that wait on nobody (#483)', () => {
    it.each([['auth_success'], ['quota_auto_resume_fired'], ['plugin_notification'], ['elicitation_response']])(
        'a %s banner leaves a running pane running and counts as no waiting banner',
        (type) => {
            const agentTurns = createAgentTurns();
            const h = harness({ initial: seeded(1), agentTurns });
            h.send({ command: 'start', pane_id: P1, session_id: SESSION });
            h.send({ command: 'notification', pane_id: P1, title: 'Claude Code', body: 'note', notification_type: type, session_id: SESSION });
            expect(paneOf(h, P1)?.status).toBe('running');
            expect(notifications(h)).toEqual([expect.objectContaining({ kind: 'agent-notification', body: 'note' })]);
            expect(agentTurns.get(P1).bannerSinceRun).toBe(false);
        }
    );
});

describe('the phone push’s facts (agent-lifecycle §7.8)', () => {
    const PERMISSION_BANNER = {
        type: 'notification',
        kind: 'agent-notification',
        paneID: P1,
        workspaceID: W1,
        title: 'Claude Code',
        body: 'Claude needs your permission to use Bash',
        dedupeKey: `kelpi-${P1}`
    };

    it('hands the push what a permission prompt asks, and leaves the broadcast as it was', () => {
        const h = harness({ initial: seeded(1) });
        prompted(h, { name: 'Bash', input: { command: './scripts/deploy.sh staging-113443', description: 'Deploy' } });
        expect(notifications(h)).toEqual([PERMISSION_BANNER]);
        expect(h.pushFacts).toEqual([{ agent: 'claude', ask: 'Claude wants to run ./scripts/deploy.sh staging-113443' }]);
    });

    it('has no words for a prompt whose request never came (a config without the PermissionRequest hook)', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send(permissionPrompt());
        expect(notifications(h)).toEqual([PERMISSION_BANNER]);
        expect(h.pushFacts).toEqual([{ agent: 'claude', ask: null }]);
    });

    it('describes the latest request, and nothing but a permission prompt by it', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1, session_id: SESSION });
        h.send(permissionRequest({ name: 'Bash', input: { command: 'git push' } }));
        h.send(permissionRequest({ name: 'Edit', input: { file_path: '/work/app/a.ts', old_string: 'a', new_string: 'b' } }));
        h.send(permissionPrompt({ body: 'Claude needs your permission to use Edit' }));
        // Answered at the desk with no PostToolUse hook: the prompt stays open until the Stop, and
        // a later notification of another type in the turn is not described as it.
        h.send({ command: 'notification', pane_id: P1, title: 'Claude Code', body: 'Signed in', notification_type: 'auth_success', session_id: SESSION });
        h.send({ command: 'stop', pane_id: P1, session_id: SESSION });
        expect(h.broadcasts.map((event) => event['type'])).toEqual(['notification', 'notification', 'notification', 'attention-request']);
        expect(h.pushFacts).toEqual([
            { agent: 'claude', ask: 'Claude wants to edit /work/app/a.ts' },
            { agent: 'claude', ask: null },
            { agent: 'claude', ask: null },
            undefined
        ]);
    });

    it('names the agent of a finished turn and an error, and gives an attention request nothing', () => {
        const h = harness({ initial: seeded(1) });
        h.send({ command: 'start', pane_id: P1, agent: 'codex' });
        h.send({ command: 'stop', pane_id: P1 });
        h.send({ command: 'error', pane_id: P1, message: 'boom' });
        expect(h.broadcasts.map((event) => event['type'])).toEqual(['notification', 'attention-request', 'notification']);
        expect(h.pushFacts).toEqual([{ agent: 'codex', ask: null }, undefined, { agent: 'codex', ask: null }]);
    });
});
