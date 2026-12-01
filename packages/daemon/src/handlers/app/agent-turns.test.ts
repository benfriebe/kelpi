import { EMPTY_AGENT_TURN, type AgentTurnMemory } from '@kelpi/core/agent';
import { describe, expect, it } from 'vitest';

import { createStore, findPaneAnywhere } from '../../store/index.js';
import { createAgentTurns, dispatchAgentEvent } from './agent-turns.js';
import { id, NOW, seeded } from './testing.js';

const P1 = id('dddddddd', 1);
const P2 = id('dddddddd', 2);
const W1 = id('aaaaaaaa', 1);
const KEY = 'p1:0123456789abcdef';
const PROMPT = { key: KEY, agentID: null, toolName: 'Bash' };
const ARMED: AgentTurnMemory = { resumeArmed: { sessionID: 's1' }, bannerSinceRun: false, pendingPrompts: [] };

describe('createAgentTurns', () => {
    it('keeps only non-empty memories, so a pane that never prompted costs nothing', () => {
        const turns = createAgentTurns();
        expect(turns.get(P1)).toBe(EMPTY_AGENT_TURN);
        turns.set(P1, ARMED);
        expect(turns.size).toBe(1);
        turns.set(P1, EMPTY_AGENT_TURN);
        expect(turns.size).toBe(0);
        turns.set(P1, { ...EMPTY_AGENT_TURN, pendingPrompts: [PROMPT] });
        expect(turns.size).toBe(1);
    });

    it('records a posted banner without touching an armed resume', () => {
        const turns = createAgentTurns();
        turns.bannerPosted(P1);
        expect(turns.get(P1)).toEqual({ resumeArmed: null, bannerSinceRun: true, pendingPrompts: [] });
        turns.set(P1, ARMED);
        turns.bannerPosted(P1);
        expect(turns.get(P1)).toEqual({ ...ARMED, bannerSinceRun: true });
        turns.forget(P1);
        expect(turns.get(P1)).toBe(EMPTY_AGENT_TURN);
    });

    it('prunes every pane the predicate gives up on', () => {
        const turns = createAgentTurns();
        turns.set(P1, ARMED);
        turns.set(P2, ARMED);
        turns.prune((paneID) => paneID === P2);
        expect(turns.get(P1)).toBe(EMPTY_AGENT_TURN);
        expect(turns.get(P2)).toEqual(ARMED);
    });

    it('forgets the panes of a deleted workspace, which emits no pane-removed', () => {
        const store = createStore(seeded(2));
        const turns = createAgentTurns();
        turns.set(P1, ARMED);
        turns.set(P2, ARMED);
        const kinds: string[] = [];
        // What boot does (`boot/compose.ts`): prune on either removal.
        store.subscribe((events) => {
            kinds.push(...events.map((event) => event.kind));
            if (events.some((event) => event.kind === 'pane-removed' || event.kind === 'workspace-removed')) {
                const state = store.getState();
                turns.prune((paneID) => findPaneAnywhere(state, paneID) !== null);
            }
        });
        store.dispatch({ type: 'delete-workspace', id: W1 });
        expect(kinds).toContain('workspace-removed');
        expect(kinds).not.toContain('pane-removed');
        expect(turns.get(P1)).toBe(EMPTY_AGENT_TURN);
        expect(turns.get(P2)).toEqual(ARMED);
    });
});

describe('the words of an open prompt (the phone push’s body)', () => {
    const OTHER = { key: 'p1:fedcba9876543210', agentID: null, toolName: 'Edit' };

    it('keeps the latest request’s words while its prompt is open, and only then', () => {
        const turns = createAgentTurns();
        turns.asked(P1, KEY, 'Claude wants to run npm test');
        // Not open yet: nothing to describe.
        expect(turns.openAsk(P1)).toBeNull();

        turns.set(P1, { ...EMPTY_AGENT_TURN, pendingPrompts: [PROMPT] });
        turns.asked(P1, KEY, 'Claude wants to run npm test');
        expect(turns.openAsk(P1)).toBe('Claude wants to run npm test');

        turns.set(P1, { ...EMPTY_AGENT_TURN, pendingPrompts: [PROMPT, OTHER] });
        turns.asked(P1, OTHER.key, 'Claude wants to edit a.ts');
        expect(turns.openAsk(P1)).toBe('Claude wants to edit a.ts');
        // The same command asked again (its key already open, so the memory does not move it) is still the latest.
        turns.asked(P1, KEY, 'Claude wants to run npm test');
        expect(turns.openAsk(P1)).toBe('Claude wants to run npm test');
        expect(turns.openAsk(P2)).toBeNull();
    });

    it('drops the words when their prompt closes, the pane is forgotten, or pruned', () => {
        const turns = createAgentTurns();
        turns.set(P1, { ...EMPTY_AGENT_TURN, pendingPrompts: [PROMPT] });
        turns.asked(P1, KEY, 'Claude wants to run npm test');
        // The turn ended (a Stop closes every prompt); a prompt reopened later must not find the old words.
        turns.set(P1, { ...EMPTY_AGENT_TURN, bannerSinceRun: true });
        turns.set(P1, { ...EMPTY_AGENT_TURN, pendingPrompts: [PROMPT] });
        expect(turns.openAsk(P1)).toBeNull();

        turns.asked(P1, KEY, 'Claude wants to run npm test');
        turns.forget(P1);
        expect(turns.openAsk(P1)).toBeNull();

        turns.set(P2, { ...EMPTY_AGENT_TURN, pendingPrompts: [PROMPT] });
        turns.asked(P2, KEY, 'Claude wants to run npm test');
        turns.prune(() => false);
        expect(turns.openAsk(P2)).toBeNull();
    });
});

describe('dispatchAgentEvent', () => {
    it('applies the transition the preview decided and keeps the memory it left', () => {
        const store = createStore(seeded(1));
        const turns = createAgentTurns();
        turns.set(P1, { resumeArmed: { sessionID: 's1' }, bannerSinceRun: true, pendingPrompts: [PROMPT] });
        dispatchAgentEvent(store, turns, P1, { type: 'agentStopped', backgroundTaskCount: 0 }, NOW, W1);

        const preview = dispatchAgentEvent(store, turns, P1, { type: 'agentResumed', sessionID: 's1', promptKey: KEY }, NOW, W1);
        // The stop closed the turn, so the store and the preview agree the resume changed nothing.
        expect(preview?.effects.changed).toBe(false);
        expect(findPaneAnywhere(store.getState(), P1)?.pane.status).toBe('waitingForInput');
        expect(turns.get(P1)).toEqual({ resumeArmed: null, bannerSinceRun: true, pendingPrompts: [] });
    });

    it('applies an answering resume in the store, not only in the preview', () => {
        const store = createStore(seeded(1));
        const turns = createAgentTurns();
        turns.set(P1, { ...EMPTY_AGENT_TURN, pendingPrompts: [PROMPT] });
        dispatchAgentEvent(
            store,
            turns,
            P1,
            { type: 'notification', title: 't', body: 'b', backgroundTaskCount: 0, notificationType: 'permission_prompt', sessionID: 's1' },
            NOW,
            W1
        );
        dispatchAgentEvent(store, turns, P1, { type: 'agentResumed', sessionID: 's1', promptKey: KEY }, NOW, W1);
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
