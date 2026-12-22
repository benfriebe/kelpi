import { describe, expect, it } from 'vitest';
import { MAX_PENDING_PROMPTS, answeredPrompt, reduceAgentEvent, withPendingPrompt, withoutPendingPrompt } from './machine.js';
import { EMPTY_AGENT_TURN, initialPaneAgentState } from './types.js';
import type { AgentEvent, AgentTurnMemory, PaneAgentState, PaneStatus, PendingPrompt } from './types.js';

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
    it('drops a resumed Codex id and profile when a different agent starts without an id', () => {
        const bound = withStatus('idle', { agentKind: 'codex', agentSessionID: 'old', agentProfileName: 'work' });
        expect(run(bound, { type: 'agentStarted', agent: 'claude' }).state).toMatchObject({
            agentKind: 'claude', agentSessionID: null, agentProfileName: null
        });
        expect(run(bound, { type: 'agentStarted', agent: 'codex' }).state).toMatchObject({
            agentKind: 'codex', agentSessionID: 'old', agentProfileName: 'work'
        });
    });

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
const KEY_A = 'p1:aaaaaaaaaaaaaaaa';
const KEY_B = 'p1:bbbbbbbbbbbbbbbb';
const PROMPT_A: PendingPrompt = { key: KEY_A, agentID: null, toolName: 'Bash' };
const PROMPT_B: PendingPrompt = { key: KEY_B, agentID: null, toolName: 'Edit' };
const ARMED: AgentTurnMemory = { resumeArmed: { sessionID: SESSION }, bannerSinceRun: false, pendingPrompts: [] };
const BANNERED: AgentTurnMemory = { resumeArmed: null, bannerSinceRun: true, pendingPrompts: [] };
/** A prompt for `KEY_A` opened, then its notification armed the pane. */
const PROMPTED: AgentTurnMemory = { resumeArmed: { sessionID: SESSION }, bannerSinceRun: false, pendingPrompts: [PROMPT_A] };

function withTurn(state: PaneAgentState, event: AgentEvent, turn: AgentTurnMemory, paneKind?: 'shell' | 'markdown') {
    return reduceAgentEvent(state, event, { now: T1, turn, ...(paneKind === undefined ? {} : { paneKind }) });
}

function notification(
    notificationType?: string,
    extra: Partial<{ sessionID: string; backgroundTaskCount: number; promptKey: string; toolName: string; agentID: string }> = {}
): AgentEvent {
    return {
        type: 'notification',
        title: 'Claude Code',
        body: notificationType === 'idle_prompt' ? 'Claude is waiting for your input' : 'Claude needs your permission',
        backgroundTaskCount: extra.backgroundTaskCount ?? 0,
        ...(notificationType === undefined ? {} : { notificationType }),
        ...(extra.sessionID === undefined ? {} : { sessionID: extra.sessionID }),
        ...(extra.promptKey === undefined ? {} : { promptKey: extra.promptKey }),
        ...(extra.toolName === undefined ? {} : { toolName: extra.toolName }),
        ...(extra.agentID === undefined ? {} : { agentID: extra.agentID })
    };
}

/** `sessionID: null` sends none; `from` names the agent and tool, for the fallback. */
function resume(promptKey?: string, sessionID: string | null = SESSION, from: { agentID?: string; toolName?: string } = {}): AgentEvent {
    return {
        type: 'agentResumed',
        ...(sessionID === null ? {} : { sessionID }),
        ...(promptKey === undefined ? {} : { promptKey }),
        ...from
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

    it('an idle_prompt on a running pane stands in for the missed Stop, as today, and closes the turn', () => {
        const { state, effects, turn } = withTurn(withStatus('running'), notification('idle_prompt'), PROMPTED);
        expect(state.status).toBe('waitingForInput');
        expect(effects.notification?.source).toBe('agentNotification');
        expect(turn.resumeArmed).toBeNull();
        expect(turn.pendingPrompts).toEqual([]);
    });

    it('keeps an idle_prompt on a running pane with background work running, like any notification', () => {
        const { state } = withTurn(withStatus('running'), notification('idle_prompt', { backgroundTaskCount: 1 }), EMPTY_AGENT_TURN);
        expect(state).toMatchObject({ status: 'running', backgroundTaskCount: 1 });
    });

    it.each([
        ['auth_success'],
        ['auth_storage_failure'],
        ['elicitation_complete'],
        ['elicitation_response'],
        ['agent_completed'],
        ['quota_auto_resume_fired'],
        ['plugin_notification']
    ])('a %s notification posts as usual but leaves a running pane running, and arms nothing', (type) => {
        const before = withStatus('running');
        const { state, effects, turn } = withTurn(before, notification(type, { sessionID: SESSION }), PROMPTED);
        expect(state).toBe(before);
        expect(effects.changed).toBe(false);
        expect(effects.notification).toMatchObject({ source: 'agentNotification' });
        expect(turn).toBe(PROMPTED);
    });

    it.each([['permission_prompt'], ['elicitation_dialog'], ['elicitation_url_dialog'], [undefined], ['agent_needs_input'], ['quota_auto_resume_stale'], ['a_future_type']])(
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

    it.each([['idle_prompt'], ['auth_success'], ['agent_needs_input'], ['elicitation_complete'], ['elicitation_response']])(
        'a %s notification does not arm it',
        (type) => {
            const { turn } = withTurn(withStatus('waitingForInput'), notification(type, { sessionID: SESSION }), EMPTY_AGENT_TURN);
            expect(turn.resumeArmed).toBeNull();
        }
    );

    it('an unrelated type keeps an armed resume armed', () => {
        expect(withTurn(withStatus('waitingForInput'), notification('agent_needs_input'), PROMPTED).turn).toEqual(PROMPTED);
    });

    it('a notification naming its prompt (a Codex approval) opens it as pending, once', () => {
        const codex = { sessionID: SESSION, promptKey: KEY_A, toolName: 'Bash' };
        const first = withTurn(withStatus('running'), notification(undefined, codex), EMPTY_AGENT_TURN);
        expect(first.turn).toEqual({ resumeArmed: { sessionID: SESSION }, bannerSinceRun: false, pendingPrompts: [PROMPT_A] });
        const again = withTurn(first.state, notification(undefined, codex), first.turn);
        expect(again.turn.pendingPrompts).toEqual([PROMPT_A]);
    });

    it.each<[string, AgentEvent]>([
        ['start', { type: 'agentStarted', agent: 'claude' }],
        ['stop', { type: 'agentStopped', backgroundTaskCount: 0 }],
        ['stop with background work', { type: 'agentStopped', backgroundTaskCount: 2 }],
        ['error', { type: 'agentError', message: 'boom' }],
        ['session end', { type: 'sessionEnded', sessionID: SESSION }],
        ['another session ending', { type: 'sessionEnded', sessionID: 'other' }],
        ['another session replacing the bound one', { type: 'sessionStarted', sessionID: 'other', agent: 'claude' }],
        ['a manual status override', { type: 'setPaneStatus', status: 'idle' }]
    ])('is disarmed, and its pending prompts cleared, by %s', (_label, event) => {
        const { turn } = withTurn(withStatus('waitingForInput', { agentSessionID: SESSION }), event, PROMPTED);
        expect(turn.resumeArmed).toBeNull();
        expect(turn.pendingPrompts).toEqual([]);
    });

    it.each<[string, AgentEvent, string | null]>([
        ['the focus dwell clear', { type: 'clearPaneStatus' }, SESSION],
        ["a hook line's dual-fire re-binding the bound session", { type: 'sessionStarted', sessionID: SESSION, agent: 'claude' }, SESSION],
        ["the arming line's dual-fire after a missed SessionStart", { type: 'sessionStarted', sessionID: SESSION, agent: 'claude' }, 'stale'],
        ['a first binding (no session bound yet)', { type: 'sessionStarted', sessionID: SESSION, agent: 'claude' }, null]
    ])('stays armed, its prompts pending, through %s', (_label, event, bound) => {
        expect(withTurn(withStatus('waitingForInput', { agentSessionID: bound }), event, PROMPTED).turn).toMatchObject({
            resumeArmed: { sessionID: SESSION },
            pendingPrompts: [PROMPT_A]
        });
    });

    it('keeps an open prompt through its own dual-fire before any notification armed the pane', () => {
        const opened = withPendingPrompt(EMPTY_AGENT_TURN, PROMPT_A);
        const { turn } = withTurn(
            withStatus('running', { agentSessionID: SESSION }),
            { type: 'sessionStarted', sessionID: SESSION, agent: 'claude' },
            opened
        );
        expect(turn.pendingPrompts).toEqual([PROMPT_A]);
    });

    it('stays armed through a status override on a non-shell pane, which is a total no-op', () => {
        expect(withTurn(withStatus('idle'), { type: 'setPaneStatus', status: 'running' }, PROMPTED, 'markdown').turn).toBe(PROMPTED);
    });
});

describe('pending prompts (#483)', () => {
    it('record each prompt once, oldest first, bounded', () => {
        let turn = withPendingPrompt(EMPTY_AGENT_TURN, PROMPT_A);
        turn = withPendingPrompt(turn, PROMPT_B);
        expect(withPendingPrompt(turn, PROMPT_A)).toBe(turn);
        expect(turn.pendingPrompts).toEqual([PROMPT_A, PROMPT_B]);
        for (let index = 0; index < MAX_PENDING_PROMPTS + 5; index += 1) {
            turn = withPendingPrompt(turn, { key: `p1:${String(index)}`, agentID: null, toolName: 'Bash' });
        }
        expect(turn.pendingPrompts).toHaveLength(MAX_PENDING_PROMPTS);
        expect(turn.pendingPrompts.at(-1)?.key).toBe(`p1:${String(MAX_PENDING_PROMPTS + 4)}`);
    });

    it('drop a prompt decided without asking the user', () => {
        const turn = withPendingPrompt(withPendingPrompt(EMPTY_AGENT_TURN, PROMPT_A), PROMPT_B);
        expect(withoutPendingPrompt(turn, KEY_A).pendingPrompts).toEqual([PROMPT_B]);
        expect(withoutPendingPrompt(turn, 'p1:unknown')).toBe(turn);
    });

    it('match a tool result by exact key, else, for a tool Claude changes the input of, the oldest open prompt of the same agent and tool', () => {
        const sub = (key: string, toolName: string, agentID: string | null): PendingPrompt => ({ key, agentID, toolName });
        const pending = [
            sub('p1:1', 'AskUserQuestion', 'x'),
            sub('p1:2', 'AskUserQuestion', null),
            sub('p1:3', 'AskUserQuestion', null),
            sub('p1:4', 'Bash', null),
            sub('p1:5', 'ExitPlanMode', null)
        ];
        expect(answeredPrompt(pending, { promptKey: 'p1:3', toolName: 'AskUserQuestion' })).toBe(2);
        expect(answeredPrompt(pending, { promptKey: 'p1:4', toolName: 'Bash' })).toBe(3);
        // Claude added the answers or the plan: the oldest main-thread prompt of that tool, never
        // subagent x's.
        expect(answeredPrompt(pending, { promptKey: 'p1:changed', toolName: 'AskUserQuestion' })).toBe(1);
        expect(answeredPrompt(pending, { promptKey: 'p1:changed', toolName: 'AskUserQuestion', agentID: 'x' })).toBe(0);
        expect(answeredPrompt(pending, { promptKey: 'p1:changed', toolName: 'ExitPlanMode' })).toBe(4);
        // Any other tool must match exactly: a Bash call that never prompted is not the open
        // Bash prompt.
        expect(answeredPrompt(pending, { promptKey: 'p1:changed', toolName: 'Bash' })).toBe(-1);
        // Another agent, another tool, or no tool named: nothing.
        expect(answeredPrompt(pending, { promptKey: 'p1:changed', toolName: 'AskUserQuestion', agentID: 'y' })).toBe(-1);
        expect(answeredPrompt(pending, { promptKey: 'p1:changed', toolName: 'Read' })).toBe(-1);
        expect(answeredPrompt(pending, { promptKey: 'p1:changed' })).toBe(-1);
        expect(answeredPrompt(pending, {})).toBe(-1);
    });
});

describe('agentResumed (#483)', () => {
    it('answers the pending prompt and puts the armed pane back to running, keeping the clock and background count', () => {
        const before = withStatus('waitingForInput', { backgroundTaskCount: 2 });
        const { state, effects, turn } = withTurn(before, resume(KEY_A), PROMPTED);
        expect(state).toEqual({ ...before, status: 'running', agentStartedAt: T0, backgroundTaskCount: 2 });
        expect(effects).toMatchObject({ changed: true, persist: true, refreshIndicators: true, notification: null });
        expect(turn).toEqual(EMPTY_AGENT_TURN);
    });

    it('ignores a parallel call of the prompted tool that never prompted, while the prompt is still open', () => {
        // An allowed `npm test` finishing beside a prompted `rm`: same agent, same tool, another
        // input. Only the prompted call's own result may answer the prompt.
        const before = withStatus('waitingForInput');
        const parallel = withTurn(before, resume('p1:npm-test', SESSION, { toolName: 'Bash' }), PROMPTED);
        expect(parallel.state).toEqual(before);
        expect(parallel.turn).toBe(PROMPTED);
        const answered = withTurn(parallel.state, resume(KEY_A, SESSION, { toolName: 'Bash' }), parallel.turn);
        expect(answered.state.status).toBe('running');
    });

    it('resumes a pane the focus dwell already cleared to idle (answering means clicking in)', () => {
        const dwell = withTurn(withStatus('waitingForInput'), { type: 'clearPaneStatus' }, PROMPTED);
        expect(dwell.state.status).toBe('idle');
        const { state } = withTurn(dwell.state, resume(KEY_A), dwell.turn);
        expect(state).toMatchObject({ status: 'running', agentStartedAt: T0 });
    });

    it('ignores, entirely, a resume from another agent or tool while a prompt is open', () => {
        const before = withStatus('waitingForInput');
        const result = withTurn(before, resume(KEY_B), PROMPTED);
        expect(result.state).toBe(before);
        expect(result.effects.changed).toBe(false);
        expect(result.turn).toBe(PROMPTED);
    });

    it('answering one of two open prompts keeps the pane waiting on the other', () => {
        const two: AgentTurnMemory = { ...PROMPTED, pendingPrompts: [PROMPT_A, PROMPT_B] };
        const first = withTurn(withStatus('waitingForInput'), resume(KEY_A), two);
        expect(first.state.status).toBe('waitingForInput');
        expect(first.effects.changed).toBe(false);
        expect(first.turn).toEqual({ ...PROMPTED, pendingPrompts: [PROMPT_B] });
        const second = withTurn(first.state, resume(KEY_B), first.turn);
        expect(second.state.status).toBe('running');
    });

    it('answers a prompt whose input Claude changed (ExitPlanMode adds the plan) by agent and tool, and resumes', () => {
        const plan: AgentTurnMemory = { ...PROMPTED, pendingPrompts: [{ key: 'p1:plan', agentID: null, toolName: 'ExitPlanMode' }] };
        const { state, turn } = withTurn(
            withStatus('waitingForInput'),
            resume('p1:plan-with-file', SESSION, { toolName: 'ExitPlanMode' }),
            plan
        );
        expect(state.status).toBe('running');
        expect(turn.pendingPrompts).toEqual([]);
    });

    it('fails safe for any other tool whose input changed: the pane waits for the turn\'s Stop', () => {
        const before = withStatus('waitingForInput');
        const { state, turn } = withTurn(before, resume('p1:rewritten', SESSION, { toolName: 'Bash' }), PROMPTED);
        expect(state).toEqual(before);
        expect(turn).toBe(PROMPTED);
    });

    it('drops the agent\'s older prompts it carried on past, and keeps other agents\'', () => {
        const declined: PendingPrompt = { key: 'p1:declined', agentID: 'sub-x', toolName: 'Bash' };
        const other: PendingPrompt = { key: 'p1:other', agentID: 'sub-y', toolName: 'Bash' };
        const approved: PendingPrompt = { key: 'p1:approved', agentID: 'sub-x', toolName: 'Write' };
        const turn: AgentTurnMemory = { ...PROMPTED, pendingPrompts: [declined, other, approved] };
        const result = withTurn(withStatus('waitingForInput'), resume('p1:approved', SESSION, { agentID: 'sub-x', toolName: 'Write' }), turn);
        expect(result.turn.pendingPrompts).toEqual([other]);
        expect(result.state.status).toBe('waitingForInput');
    });

    it.each<[string, PaneAgentState, AgentTurnMemory, AgentEvent]>([
        ['no prompt pending (a tool result after the Stop, or a prompt it never saw)', withStatus('waitingForInput'), ARMED, resume(KEY_A)],
        ['a resume that names no prompt (an input that changed between prompt and result)', withStatus('waitingForInput'), PROMPTED, resume(undefined)],
        ['another session', withStatus('waitingForInput'), PROMPTED, resume(KEY_A, 'other')],
        ['no session when one was armed', withStatus('waitingForInput'), PROMPTED, resume(KEY_A, null)],
        ['a pane already running', withStatus('running'), PROMPTED, resume(KEY_A)],
        ['a prompt that never armed the pane (answered before its notification)', withStatus('running'), { ...EMPTY_AGENT_TURN, pendingPrompts: [PROMPT_A] }, resume(KEY_A)],
        ['another agent\'s result for the same tool', withStatus('waitingForInput'), PROMPTED, resume('p1:sibling', SESSION, { agentID: 'sub-b', toolName: 'Bash' })]
    ])('changes no status for %s', (_label, before, turn, event) => {
        const result = withTurn(before, event, turn);
        expect(result.state).toBe(before);
        expect(result.effects).toMatchObject({ changed: false, persist: false, refreshIndicators: false, notification: null });
    });

    it('still consumes its prompt when the pane cannot resume, so it never blocks a later one', () => {
        const turn: AgentTurnMemory = { ...EMPTY_AGENT_TURN, pendingPrompts: [PROMPT_A] };
        expect(withTurn(withStatus('running'), resume(KEY_A), turn).turn.pendingPrompts).toEqual([]);
    });

    it('matches an arming notification that carried no session only with a resume that carries none', () => {
        const turn: AgentTurnMemory = { resumeArmed: { sessionID: null }, bannerSinceRun: false, pendingPrompts: [PROMPT_A] };
        expect(withTurn(withStatus('waitingForInput'), resume(KEY_A, null), turn).state.status).toBe('running');
        expect(withTurn(withStatus('waitingForInput'), resume(KEY_A), turn).state.status).toBe('waitingForInput');
    });

    it('treats an absent turn memory as nothing armed', () => {
        const before = withStatus('waitingForInput');
        expect(run(before, resume(KEY_A)).state).toBe(before);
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
        const turn: AgentTurnMemory = { ...PROMPTED, bannerSinceRun: true };
        expect(withTurn(withStatus('idle'), resume(KEY_A), turn).turn.bannerSinceRun).toBe(false);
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
