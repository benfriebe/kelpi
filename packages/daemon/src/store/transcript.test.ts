/**
 * Phase 2 Chat: `Pane.agentTranscriptPath` in the store. The reducer does no IO (the caller checked
 * the path, `transcripts/validate.ts`); what it owns is that a path only ever answers for the
 * session and agent it was checked for, and that it never outlives the daemon.
 */

import { describe, expect, it } from 'vitest';

import { workspaceByID } from './derived.js';
import { fromSnapshot, toSnapshot } from './snapshot.js';
import { harness, HOME, id, NOW, seededState, W1 } from './testing.js';
import type { AgentEvent } from '@kelpi/core/agent';
import type { DaemonState, Pane, WorkspaceState } from './types.js';

const P0 = id('dddddddd', 100);
const S1 = 'session-one';
const S2 = 'session-two';
const PATH = '/Users/test/.claude/projects/-work-app/session-one.jsonl';

function pane(state: DaemonState): Pane {
    const workspace = workspaceByID(state, W1) as WorkspaceState;
    return workspace.panes.find((candidate) => candidate.id === P0) as Pane;
}

function bound(sessionID = S1, agent: 'claude' | 'codex' = 'claude') {
    const h = harness(seededState());
    h.dispatch({ type: 'pane-agent-event', paneID: P0, event: { type: 'sessionStarted', sessionID, agent }, now: NOW });
    h.dispatch({ type: 'pane-agent-transcript', paneID: P0, sessionID, agent, path: PATH });
    return h;
}

const event = (value: AgentEvent) => ({ type: 'pane-agent-event' as const, paneID: P0, event: value, now: NOW });

describe('pane-agent-transcript', () => {
    it('stores the path for the session the pane is bound to, as a pane-upserted (no agent-status-changed)', () => {
        const h = harness(seededState());
        h.dispatch(event({ type: 'sessionStarted', sessionID: S1, agent: 'claude' }));
        const before = h.events.length;
        h.dispatch({ type: 'pane-agent-transcript', paneID: P0, sessionID: S1, agent: 'claude', path: PATH });
        expect(pane(h.state()).agentTranscriptPath).toBe(PATH);
        expect(h.events.slice(before).map((change) => change.kind)).toEqual(['pane-upserted']);
    });

    it('changes nothing for another session or agent, or the same path again', () => {
        const h = bound();
        const state = h.state();
        h.dispatch({ type: 'pane-agent-transcript', paneID: P0, sessionID: S2, agent: 'claude', path: '/other.jsonl' });
        h.dispatch({ type: 'pane-agent-transcript', paneID: P0, sessionID: S1, agent: 'codex', path: '/other.jsonl' });
        h.dispatch({ type: 'pane-agent-transcript', paneID: P0, sessionID: S1, agent: 'claude', path: PATH });
        expect(h.state()).toBe(state);
    });

    it('forgets it with null', () => {
        const h = bound();
        h.dispatch({ type: 'pane-agent-transcript', paneID: P0, sessionID: S1, agent: 'claude', path: null });
        expect(pane(h.state()).agentTranscriptPath).toBeNull();
    });
});

describe('a path belongs to its session', () => {
    it('survives the same session re-bound (every hook line dual-fires it) and status changes', () => {
        const h = bound();
        h.dispatch(
            event({ type: 'sessionStarted', sessionID: S1, agent: 'claude' }),
            event({ type: 'agentStarted', agent: 'claude' }),
            event({ type: 'agentStopped', backgroundTaskCount: 0 }),
            event({ type: 'setPaneStatus', status: 'idle' }),
            event({ type: 'sessionEnded', sessionID: 'someone-else' })
        );
        expect(pane(h.state()).agentTranscriptPath).toBe(PATH);
    });

    it('goes with a new session, a matching session end, and the other agent taking the pane', () => {
        const cleared = (dispatch: (h: ReturnType<typeof bound>) => void): string | null => {
            const h = bound();
            dispatch(h);
            return pane(h.state()).agentTranscriptPath;
        };
        expect(cleared((h) => h.dispatch(event({ type: 'sessionStarted', sessionID: S2, agent: 'claude' })))).toBeNull();
        expect(cleared((h) => h.dispatch(event({ type: 'sessionEnded', sessionID: S1 })))).toBeNull();
        expect(cleared((h) => h.dispatch(event({ type: 'sessionStarted', sessionID: S1, agent: 'codex' })))).toBeNull();
        expect(cleared((h) => h.dispatch(event({ type: 'agentStarted', agent: 'codex' })))).toBeNull();
        expect(
            cleared((h) =>
                h.dispatch({
                    type: 'pane-agent-state-restored',
                    paneID: P0,
                    agent: { status: 'idle', agentSessionID: S2, agentStartedAt: null, backgroundTaskCount: 0 }
                })
            )
        ).toBeNull();
    });

    it('is never persisted: a reload starts with none', () => {
        const h = bound();
        const persisted = toSnapshot(h.state());
        expect(JSON.stringify(persisted)).not.toContain(PATH);
        const reloaded = fromSnapshot(persisted, { homeDirectory: HOME });
        expect(pane(reloaded).agentTranscriptPath).toBeNull();
        expect(pane(reloaded).agentSessionID).toBe(S1);
    });
});
