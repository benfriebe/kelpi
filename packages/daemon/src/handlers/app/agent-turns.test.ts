import { EMPTY_AGENT_TURN } from '@kelpi/core/agent';
import { describe, expect, it } from 'vitest';

import { createStore, findPaneAnywhere } from '../../store/index.js';
import { createAgentTurns, dispatchAgentEvent } from './agent-turns.js';
import { id, NOW, seeded } from './testing.js';

const P1 = id('dddddddd', 1);
const W1 = id('aaaaaaaa', 1);

describe('createAgentTurns', () => {
    it('keeps only non-empty memories, so a pane that never prompted costs nothing', () => {
        const turns = createAgentTurns();
        expect(turns.get(P1)).toBe(EMPTY_AGENT_TURN);
        turns.set(P1, { resumeArmed: { sessionID: 's1' }, bannerSinceRun: false });
        expect(turns.size).toBe(1);
        turns.set(P1, EMPTY_AGENT_TURN);
        expect(turns.size).toBe(0);
    });

    it('records a posted banner without touching an armed resume', () => {
        const turns = createAgentTurns();
        turns.bannerPosted(P1);
        expect(turns.get(P1)).toEqual({ resumeArmed: null, bannerSinceRun: true });
        turns.set(P1, { resumeArmed: { sessionID: 's1' }, bannerSinceRun: false });
        turns.bannerPosted(P1);
        expect(turns.get(P1)).toEqual({ resumeArmed: { sessionID: 's1' }, bannerSinceRun: true });
        turns.forget(P1);
        expect(turns.get(P1)).toBe(EMPTY_AGENT_TURN);
    });
});

describe('dispatchAgentEvent', () => {
    it('applies the transition the preview decided and keeps the memory it left', () => {
        const store = createStore(seeded(1));
        const turns = createAgentTurns();
        turns.set(P1, { resumeArmed: { sessionID: 's1' }, bannerSinceRun: true });
        dispatchAgentEvent(store, turns, P1, { type: 'agentStopped', backgroundTaskCount: 0 }, NOW, W1);

        const preview = dispatchAgentEvent(store, turns, P1, { type: 'agentResumed', sessionID: 's1' }, NOW, W1);
        // The stop disarmed it, so the store and the preview agree the resume changed nothing.
        expect(preview?.effects.changed).toBe(false);
        expect(findPaneAnywhere(store.getState(), P1)?.pane.status).toBe('waitingForInput');
        expect(turns.get(P1)).toEqual({ resumeArmed: null, bannerSinceRun: true });
    });

    it('applies an armed resume in the store, not only in the preview', () => {
        const store = createStore(seeded(1));
        const turns = createAgentTurns();
        dispatchAgentEvent(
            store,
            turns,
            P1,
            { type: 'notification', title: 't', body: 'b', backgroundTaskCount: 0, notificationType: 'permission_prompt', sessionID: 's1' },
            NOW,
            W1
        );
        dispatchAgentEvent(store, turns, P1, { type: 'agentResumed', sessionID: 's1' }, NOW, W1);
        expect(findPaneAnywhere(store.getState(), P1)?.pane.status).toBe('running');
        expect(turns.size).toBe(0);
    });

    it('returns null and keeps nothing for a pane no workspace holds', () => {
        const store = createStore(seeded(1));
        const turns = createAgentTurns();
        const ghost = id('9999aaaa', 1);
        expect(dispatchAgentEvent(store, turns, ghost, { type: 'agentStarted', agent: 'claude' }, NOW, W1)).toBeNull();
        expect(turns.size).toBe(0);
    });
});
