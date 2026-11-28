import { describe, expect, it } from 'vitest';
import { reduceAgentEvent } from './machine.js';
import { EMPTY_AGENT_TURN, initialPaneAgentState } from './types.js';
import type { AgentEvent, AgentTurnMemory, PaneAgentState, PaneStatus } from './types.js';

const T0 = 1_000;
const T1 = 5_000;

function run(
    state: PaneAgentState,
    event: AgentEvent,
    now = T1,
    paneKind?: 'shell' | 'markdown'
): ReturnType<typeof reduceAgentEvent> {
    return reduceAgentEvent(state, event, paneKind === undefined ? { now } : { now, paneKind });
}

function withStatus(status: PaneStatus, extra: Partial<PaneAgentState> = {}): PaneAgentState {
    return { ...initialPaneAgentState, status, agentStartedAt: T0, ...extra };
}

describe('agentStarted', () => {
    it('starts the elapsed clock on a fresh run and records the kind', () => {
        const { state, effects } = run(initialPaneAgentState, {
            type: 'agentStarted',
            agent: 'codex'
        });
        expect(state).toEqual({
            status: 'running',
            agentSessionID: null,
            agentKind: 'codex',
            agentProfileName: null,
            agentStartedAt: T1,
            backgroundTaskCount: 0
        });
        expect(effects.persist).toBe(true);
        expect(effects.refreshIndicators).toBe(true);
        expect(effects.notification).toBeNull();
    });

    it('restarts the clock when a start arrives mid-run (the missed-stop reset)', () => {
        const { state } = run(withStatus('running'), { type: 'agentStarted', agent: 'claude' });
        expect(state.status).toBe('running');
        expect(state.agentStartedAt).toBe(T1);
    });

    it('clears a stale background count', () => {
        const { state, effects } = run(withStatus('running', { backgroundTaskCount: 4 }), {
            type: 'agentStarted',
            agent: 'claude'
        });
        expect(state.backgroundTaskCount).toBe(0);
        expect(effects.hasBackgroundWork).toBe(false);
    });
});

describe('agentStopped', () => {
    it('goes to waitingForInput when no background work remains', () => {
        const { state, effects } = run(withStatus('running'), {
            type: 'agentStopped',
            backgroundTaskCount: 0
        });
        expect(state.status).toBe('waitingForInput');
        expect(state.agentStartedAt).toBe(T0);
        expect(effects.hasBackgroundWork).toBe(false);
        expect(effects.notification).toEqual({
            source: 'stop',
            title: null,
            body: 'Agent is waiting for input'
        });
    });

    it('forces running while background work is in flight (issues #215/#220)', () => {
        const { state, effects } = run(withStatus('running'), {
            type: 'agentStopped',
            backgroundTaskCount: 2
        });
        expect(state.status).toBe('running');
        expect(state.backgroundTaskCount).toBe(2);
        expect(state.agentStartedAt).toBe(T0);
        expect(effects.hasBackgroundWork).toBe(true);
    });

    it('is idempotent across the repeat Stops that fire as units complete', () => {
        const first = run(withStatus('running'), { type: 'agentStopped', backgroundTaskCount: 3 });
        const second = run(first.state, { type: 'agentStopped', backgroundTaskCount: 1 }, 9_000);
        expect(second.state.status).toBe('running');
        expect(second.state.backgroundTaskCount).toBe(1);
        expect(second.state.agentStartedAt).toBe(T0);
        const final = run(second.state, { type: 'agentStopped', backgroundTaskCount: 0 }, 9_500);
        expect(final.state.status).toBe('waitingForInput');
        expect(final.effects.hasBackgroundWork).toBe(false);
    });

    it('starts the clock when background work arrives on a non-running pane', () => {
        const { state } = run(withStatus('idle', { agentStartedAt: null }), {
            type: 'agentStopped',
            backgroundTaskCount: 1
        });
        expect(state.status).toBe('running');
        expect(state.agentStartedAt).toBe(T1);
    });
});

describe('notification', () => {
    it('takes the agentStopped transition and carries the agent message', () => {
        const { state, effects } = run(withStatus('running'), {
            type: 'notification',
            title: 'Claude',
            body: 'Approval requested: Bash',
            backgroundTaskCount: 2
        });
        expect(state.status).toBe('running');
        expect(state.backgroundTaskCount).toBe(2);
        expect(effects.notification).toEqual({
            source: 'agentNotification',
            title: 'Claude',
            body: 'Approval requested: Bash'
        });
    });
});

describe('agentError', () => {
    it('surfaces as waitingForInput with a cleared count and an always-posted notification', () => {
        const { state, effects } = run(withStatus('running', { backgroundTaskCount: 5 }), {
            type: 'agentError',
            message: 'boom'
        });
        expect(state.status).toBe('waitingForInput');
        expect(state.backgroundTaskCount).toBe(0);
        expect(effects.notification).toEqual({
            source: 'error',
            title: 'Agent Error',
            body: 'boom'
        });
    });

    it('defaults the message', () => {
        const { effects } = run(initialPaneAgentState, { type: 'agentError' });
        expect(effects.notification?.body).toBe('Unknown error');
    });
});

describe('sessionStarted / sessionEnded', () => {
    it('binds the id and kind without touching status or the clock', () => {
        const { state, effects } = run(withStatus('running', { backgroundTaskCount: 2 }), {
            type: 'sessionStarted',
            sessionID: 'sess-1',
            agent: 'codex'
        });
        expect(state).toEqual({
            status: 'running',
            agentSessionID: 'sess-1',
            agentKind: 'codex',
            agentProfileName: null,
            agentStartedAt: T0,
            backgroundTaskCount: 0
        });
        expect(effects.refreshIndicators).toBe(false);
        expect(effects.persist).toBe(true);
    });

    it('records the reported launch profile, and keeps the last-known one when absent', () => {
        const bound = run(initialPaneAgentState, {
            type: 'sessionStarted',
            sessionID: 'sess-1',
            agent: 'claude',
            profileName: 'work'
        });
        expect(bound.state.agentProfileName).toBe('work');

        // An older CLI reports no profile: the previous value survives (same PTY, same env).
        const rebound = run(bound.state, {
            type: 'sessionStarted',
            sessionID: 'sess-2',
            agent: 'claude'
        });
        expect(rebound.state.agentProfileName).toBe('work');

        // Blank reports are treated as absent, never stored.
        const blank = run(bound.state, {
            type: 'sessionStarted',
            sessionID: 'sess-3',
            agent: 'claude',
            profileName: '   '
        });
        expect(blank.state.agentProfileName).toBe('work');

        // A concrete new report replaces the old one — including the built-in default.
        const moved = run(bound.state, {
            type: 'sessionStarted',
            sessionID: 'sess-4',
            agent: 'claude',
            profileName: 'default'
        });
        expect(moved.state.agentProfileName).toBe('default');
    });

    it('clears only a matching session id, and persists immediately either way', () => {
        const bound = withStatus('running', {
            agentSessionID: 'sess-1',
            agentKind: 'claude',
            agentProfileName: 'work'
        });
        const matching = run(bound, { type: 'sessionEnded', sessionID: 'sess-1' });
        expect(matching.state.agentSessionID).toBeNull();
        expect(matching.state.agentKind).toBe('claude');
        // The profile dies with the session it described: a survivor would pin the pane to
        // the stale profile forever if the next session never reports one (older CLI).
        expect(matching.state.agentProfileName).toBeNull();
        expect(matching.effects.changed).toBe(true);
        expect(matching.effects.persistImmediately).toBe(true);

        const stale = run(bound, { type: 'sessionEnded', sessionID: 'sess-0' });
        expect(stale.state.agentSessionID).toBe('sess-1');
        expect(stale.state.agentProfileName).toBe('work');
        expect(stale.effects.changed).toBe(false);
        expect(stale.effects.persistImmediately).toBe(true);
    });

    it('survives an out-of-order /clear (SessionEnd(old) after SessionStart(new))', () => {
        const bound = withStatus('running', { agentSessionID: 'old' });
        const restarted = run(bound, {
            type: 'sessionStarted',
            sessionID: 'new',
            agent: 'claude'
        });
        const ended = run(restarted.state, { type: 'sessionEnded', sessionID: 'old' });
        expect(ended.state.agentSessionID).toBe('new');
    });
});

describe('setPaneStatus', () => {
    it('overrides the status, resets the count and starts the clock on entering running', () => {
        const { state } = run(withStatus('waitingForInput'), {
            type: 'setPaneStatus',
            status: 'running'
        });
        expect(state.status).toBe('running');
        expect(state.agentStartedAt).toBe(T1);
        expect(state.backgroundTaskCount).toBe(0);
    });

    it('keeps the clock when already running', () => {
        const { state } = run(withStatus('running'), { type: 'setPaneStatus', status: 'running' });
        expect(state.agentStartedAt).toBe(T0);
    });

    it('is a complete no-op for non-shell panes', () => {
        const before = withStatus('idle', { backgroundTaskCount: 2 });
        const { state, effects } = run(before, { type: 'setPaneStatus', status: 'running' }, T1, 'markdown');
        expect(state).toBe(before);
        expect(effects).toEqual({
            changed: false,
            persist: false,
            persistImmediately: false,
            refreshIndicators: false,
            hasBackgroundWork: true,
            notification: null,
            removeDeliveredNotification: false
        });
    });
});

describe('clearPaneStatus', () => {
    it('clears waitingForInput and withdraws the delivered notification', () => {
        const { state, effects } = run(withStatus('waitingForInput'), { type: 'clearPaneStatus' });
        expect(state.status).toBe('idle');
        expect(effects.changed).toBe(true);
        expect(effects.removeDeliveredNotification).toBe(true);
    });

    it('never clobbers a run that restarted during the focus dwell', () => {
        const { state, effects } = run(withStatus('running'), { type: 'clearPaneStatus' });
        expect(state.status).toBe('running');
        expect(effects.changed).toBe(false);
        expect(effects.removeDeliveredNotification).toBe(true);
    });
});

describe('transition table', () => {
    const cases: ReadonlyArray<readonly [PaneStatus, AgentEvent, PaneStatus]> = [
        ['idle', { type: 'agentStarted', agent: 'claude' }, 'running'],
        ['running', { type: 'agentStarted', agent: 'claude' }, 'running'],
        ['waitingForInput', { type: 'agentStarted', agent: 'claude' }, 'running'],
        ['running', { type: 'agentStopped', backgroundTaskCount: 0 }, 'waitingForInput'],
        ['running', { type: 'agentStopped', backgroundTaskCount: 1 }, 'running'],
        ['idle', { type: 'agentStopped', backgroundTaskCount: 0 }, 'waitingForInput'],
        ['idle', { type: 'agentStopped', backgroundTaskCount: 2 }, 'running'],
        ['idle', { type: 'agentError' }, 'waitingForInput'],
        ['running', { type: 'agentError' }, 'waitingForInput'],
        ['running', { type: 'sessionStarted', sessionID: 's', agent: 'claude' }, 'running'],
        ['waitingForInput', { type: 'sessionEnded', sessionID: 's' }, 'waitingForInput'],
        ['waitingForInput', { type: 'clearPaneStatus' }, 'idle'],
        ['running', { type: 'clearPaneStatus' }, 'running'],
        ['idle', { type: 'clearPaneStatus' }, 'idle']
    ];

    it.each(cases)('%s + %o -> %s', (from, event, to) => {
        expect(run(withStatus(from), event).state.status).toBe(to);
    });

    it('keeps backgroundTaskCount > 0 implying running', () => {
        for (const event of [
            { type: 'agentStarted', agent: 'claude' } as const,
            { type: 'sessionStarted', sessionID: 's', agent: 'claude' } as const,
            { type: 'agentError' } as const,
            { type: 'setPaneStatus', status: 'idle' } as const
        ]) {
            const { state } = run(withStatus('running', { backgroundTaskCount: 7 }), event);
            expect(state.backgroundTaskCount).toBe(0);
        }
    });
});

// ── the turn memory (agent-lifecycle.md §5.11; #472, #483) ──────────────────────────

const SESSION = 'abc-123';
const ARMED: AgentTurnMemory = { resumeArmed: { sessionID: SESSION }, bannerSinceRun: false };
const BANNERED: AgentTurnMemory = { resumeArmed: null, bannerSinceRun: true };

function withTurn(state: PaneAgentState, event: AgentEvent, turn: AgentTurnMemory, paneKind?: 'shell' | 'markdown') {
    return reduceAgentEvent(state, event, { now: T1, turn, ...(paneKind === undefined ? {} : { paneKind }) });
}

function notification(notificationType?: string, extra: Partial<{ sessionID: string; backgroundTaskCount: number }> = {}): AgentEvent {
    return {
        type: 'notification',
        title: 'Claude Code',
        body: notificationType === 'idle_prompt' ? 'Claude is waiting for your input' : 'Claude needs your permission',
        backgroundTaskCount: extra.backgroundTaskCount ?? 0,
        ...(notificationType === undefined ? {} : { notificationType }),
        ...(extra.sessionID === undefined ? {} : { sessionID: extra.sessionID })
    };
}

describe('notification_type (#472)', () => {
    it('an idle_prompt on a waiting pane changes nothing but reminds once when no banner went out', () => {
        const before = withStatus('waitingForInput');
        const { state, effects, turn } = withTurn(before, notification('idle_prompt'), EMPTY_AGENT_TURN);
        expect(state).toBe(before);
        expect(effects).toMatchObject({ changed: false, persist: false, refreshIndicators: false });
        expect(effects.notification).toEqual({
            source: 'agentNotification',
            title: 'Claude Code',
            body: 'Claude is waiting for your input'
        });
        expect(turn).toBe(EMPTY_AGENT_TURN);
    });

    it('an idle_prompt after a banner for the same turn is silent', () => {
        const { state, effects } = withTurn(withStatus('waitingForInput'), notification('idle_prompt'), BANNERED);
        expect(state.status).toBe('waitingForInput');
        expect(effects.notification).toBeNull();
    });

    it('an idle_prompt never raises an acknowledged (idle) pane back to waiting, and posts nothing', () => {
        const before = withStatus('idle');
        const { state, effects } = withTurn(before, notification('idle_prompt'), EMPTY_AGENT_TURN);
        expect(state).toBe(before);
        expect(effects.changed).toBe(false);
        expect(effects.notification).toBeNull();
    });

    it('an idle_prompt on a running pane stands in for the missed Stop, as today, and disarms', () => {
        const { state, effects, turn } = withTurn(withStatus('running'), notification('idle_prompt'), ARMED);
        expect(state.status).toBe('waitingForInput');
        expect(effects.notification?.source).toBe('agentNotification');
        expect(turn.resumeArmed).toBeNull();
    });

    it('keeps an idle_prompt on a running pane with background work running, like any notification', () => {
        const { state } = withTurn(withStatus('running'), notification('idle_prompt', { backgroundTaskCount: 1 }), EMPTY_AGENT_TURN);
        expect(state).toMatchObject({ status: 'running', backgroundTaskCount: 1 });
    });

    it.each([['permission_prompt'], ['elicitation_dialog'], ['auth_success'], [undefined]])(
        'a %s notification takes the stop transition as it always has',
        (type) => {
            const { state, effects } = withTurn(withStatus('running'), notification(type), EMPTY_AGENT_TURN);
            expect(state.status).toBe('waitingForInput');
            expect(effects.changed).toBe(true);
            expect(effects.notification?.source).toBe('agentNotification');
        }
    );
});

describe('arming a resume (#483)', () => {
    it.each([['permission_prompt'], ['elicitation_dialog'], ['elicitation_url_dialog'], [undefined]])(
        'a %s notification arms it for its own session',
        (type) => {
            const { turn } = withTurn(withStatus('running'), notification(type, { sessionID: SESSION }), EMPTY_AGENT_TURN);
            expect(turn.resumeArmed).toEqual({ sessionID: SESSION });
        }
    );

    it('a notification with no session arms it for none', () => {
        expect(withTurn(withStatus('running'), notification('permission_prompt'), EMPTY_AGENT_TURN).turn.resumeArmed).toEqual({
            sessionID: null
        });
    });

    it('a later notification with no session (a plugin\'s agents.notify) keeps the session already armed', () => {
        expect(withTurn(withStatus('waitingForInput'), notification(), ARMED).turn.resumeArmed).toEqual({ sessionID: SESSION });
        expect(
            withTurn(withStatus('waitingForInput'), notification('permission_prompt', { sessionID: 'next' }), ARMED).turn.resumeArmed
        ).toEqual({ sessionID: 'next' });
    });

    it.each([['idle_prompt'], ['auth_success'], ['agent_needs_input']])('a %s notification does not arm it', (type) => {
        const { turn } = withTurn(withStatus('waitingForInput'), notification(type, { sessionID: SESSION }), EMPTY_AGENT_TURN);
        expect(turn.resumeArmed).toBeNull();
    });

    it('an unrelated type keeps an armed resume armed', () => {
        expect(withTurn(withStatus('waitingForInput'), notification('auth_success'), ARMED).turn).toEqual(ARMED);
    });

    it.each<[string, AgentEvent]>([
        ['start', { type: 'agentStarted', agent: 'claude' }],
        ['stop', { type: 'agentStopped', backgroundTaskCount: 0 }],
        ['stop with background work', { type: 'agentStopped', backgroundTaskCount: 2 }],
        ['error', { type: 'agentError', message: 'boom' }],
        ['session end', { type: 'sessionEnded', sessionID: SESSION }],
        ['another session ending', { type: 'sessionEnded', sessionID: 'other' }],
        ['another session starting', { type: 'sessionStarted', sessionID: 'other', agent: 'claude' }],
        ['a manual status override', { type: 'setPaneStatus', status: 'idle' }],
        ['an applied resume', { type: 'agentResumed', sessionID: SESSION }]
    ])('is disarmed by %s', (_label, event) => {
        expect(withTurn(withStatus('waitingForInput'), event, ARMED).turn.resumeArmed).toBeNull();
    });

    it.each<[string, AgentEvent]>([
        ['the focus dwell clear', { type: 'clearPaneStatus' }],
        ["the arming line's own dual-fire", { type: 'sessionStarted', sessionID: SESSION, agent: 'claude' }]
    ])('stays armed through %s', (_label, event) => {
        expect(withTurn(withStatus('waitingForInput'), event, ARMED).turn.resumeArmed).toEqual({ sessionID: SESSION });
    });

    it('stays armed through a status override on a non-shell pane, which is a total no-op', () => {
        expect(withTurn(withStatus('idle'), { type: 'setPaneStatus', status: 'running' }, ARMED, 'markdown').turn).toBe(ARMED);
    });
});

describe('agentResumed (#483)', () => {
    it('puts an armed waiting pane back to running, keeping the clock and the background count', () => {
        const before = withStatus('waitingForInput', { backgroundTaskCount: 2 });
        const { state, effects, turn } = withTurn(before, { type: 'agentResumed', sessionID: SESSION }, ARMED);
        expect(state).toEqual({ ...before, status: 'running', agentStartedAt: T0, backgroundTaskCount: 2 });
        expect(effects).toMatchObject({ changed: true, persist: true, refreshIndicators: true, notification: null });
        expect(turn).toEqual(EMPTY_AGENT_TURN);
    });

    it('resumes a pane the focus dwell already cleared to idle (answering means clicking in)', () => {
        const dwell = withTurn(withStatus('waitingForInput'), { type: 'clearPaneStatus' }, ARMED);
        expect(dwell.state.status).toBe('idle');
        const { state } = withTurn(dwell.state, { type: 'agentResumed', sessionID: SESSION }, dwell.turn);
        expect(state).toMatchObject({ status: 'running', agentStartedAt: T0 });
    });

    it.each<[string, PaneAgentState, AgentTurnMemory, string | undefined]>([
        ['nothing armed it (a tool result after the Stop)', withStatus('waitingForInput'), EMPTY_AGENT_TURN, SESSION],
        ['another session', withStatus('waitingForInput'), ARMED, 'other'],
        ['no session when one was armed', withStatus('waitingForInput'), ARMED, undefined],
        ['a pane already running', withStatus('running'), ARMED, SESSION]
    ])('is a silent no-op for %s', (_label, before, turn, sessionID) => {
        const result = withTurn(before, { type: 'agentResumed', ...(sessionID === undefined ? {} : { sessionID }) }, turn);
        expect(result.state).toBe(before);
        expect(result.effects).toMatchObject({ changed: false, persist: false, refreshIndicators: false, notification: null });
        expect(result.turn).toBe(turn);
    });

    it('matches an arming notification that carried no session only with a resume that carries none', () => {
        const turn: AgentTurnMemory = { resumeArmed: { sessionID: null }, bannerSinceRun: false };
        expect(withTurn(withStatus('waitingForInput'), { type: 'agentResumed' }, turn).state.status).toBe('running');
        expect(withTurn(withStatus('waitingForInput'), { type: 'agentResumed', sessionID: SESSION }, turn).state.status).toBe(
            'waitingForInput'
        );
    });

    it('treats an absent turn memory as nothing armed', () => {
        const before = withStatus('waitingForInput');
        expect(run(before, { type: 'agentResumed', sessionID: SESSION }).state).toBe(before);
    });
});

describe('bannerSinceRun (#472)', () => {
    it.each<[string, PaneAgentState, AgentEvent]>([
        ['start', withStatus('waitingForInput'), { type: 'agentStarted', agent: 'claude' }],
        ['a start while already running (the missed stop)', withStatus('running'), { type: 'agentStarted', agent: 'claude' }],
        ['a stop with background work on a waiting pane', withStatus('waitingForInput'), { type: 'agentStopped', backgroundTaskCount: 1 }],
        ['a manual Running', withStatus('waitingForInput'), { type: 'setPaneStatus', status: 'running' }]
    ])('is cleared when the pane enters running: %s', (_label, before, event) => {
        expect(withTurn(before, event, BANNERED).turn.bannerSinceRun).toBe(false);
    });

    it('is cleared by an applied resume, so the resumed turn earns its own banner', () => {
        const turn: AgentTurnMemory = { resumeArmed: { sessionID: SESSION }, bannerSinceRun: true };
        expect(withTurn(withStatus('idle'), { type: 'agentResumed', sessionID: SESSION }, turn).turn.bannerSinceRun).toBe(false);
    });

    it.each<[string, PaneAgentState, AgentEvent]>([
        ['a stop', withStatus('running'), { type: 'agentStopped', backgroundTaskCount: 0 }],
        ['a repeat stop on a running pane', withStatus('running'), { type: 'agentStopped', backgroundTaskCount: 1 }],
        ['an error', withStatus('waitingForInput'), { type: 'agentError' }],
        ['the dwell clear', withStatus('waitingForInput'), { type: 'clearPaneStatus' }],
        ['a session start', withStatus('waitingForInput'), { type: 'sessionStarted', sessionID: 'x', agent: 'claude' }]
    ])('survives %s (the machine never sets it; only a posted banner does)', (_label, before, event) => {
        expect(withTurn(before, event, BANNERED).turn.bannerSinceRun).toBe(true);
        expect(withTurn(before, event, EMPTY_AGENT_TURN).turn.bannerSinceRun).toBe(false);
    });
});
