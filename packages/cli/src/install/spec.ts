/**
 * WHICH hooks get installed — the single table `kelpi install-hooks` writes and `kelpi doctor`
 * checks (AGNT-123, AGNT-124).
 *
 * Order is contract, not taste: it is the order the Swift `install-hooks.sh` heredocs listed,
 * and JSON object key order is insertion order, so keeping it means a file this CLI creates on
 * a fresh machine is **byte-identical** to the one the shell script produced (with the same
 * command prefix). `tests/install-hooks.test.ts` asserts exactly that against fixtures generated
 * by running the real `scripts/install-hooks.sh` / `merge_hooks.py`.
 *
 * The exceptions are the groups new to this installer, with no counterpart in the shell script:
 * Claude's `PermissionRequest` (#388), then its `PostToolUse` and `PostToolUseFailure` and
 * Codex's `PostToolUse` (#483), then Claude's `StopFailure`. They are appended after the script's
 * hooks so those keep their order, and their goldens were extended by hand.
 *
 * Codex differences are not omissions: the Codex CLI hooks Kelpi was built against had **no**
 * `SessionEnd` and **no** `Notification` event, so it gets its own set and `PermissionRequest`,
 * its "waiting on approval" signal, carries the notification. Every Codex command takes
 * `--agent codex`, which is what makes `Pane.agentKind` label the badge "codex" and pick
 * `codex resume` over `claude --resume` (issue #101).
 */

import type { JsonObject, JsonValue } from '../json.js';

export interface HookWiring {
    /** The event name as the agent CLI spells it. */
    readonly event: string;
    /** The `kelpi event <verb>` this event fires. */
    readonly verb: string;
    /** `--agent codex`, or nothing for Claude Code (absent = claude on the wire). */
    readonly agent?: 'codex';
    /** The agent's per-hook `timeout` in seconds; absent keeps the agent's default. */
    readonly timeout?: number;
    /**
     * Run the hook in the background (`"async": true`), so the agent never waits on it. Only
     * where the agent documents it and every version Kelpi supports honours it.
     */
    readonly async?: true;
}

/**
 * The nine Claude Code hooks: `install-hooks.sh`'s five in its order, then PermissionRequest,
 * then the two that resume a pane after an answered prompt, then StopFailure.
 */
export const CLAUDE_HOOK_WIRINGS: readonly HookWiring[] = [
    { event: 'Stop', verb: 'stop' },
    { event: 'Notification', verb: 'notification' },
    { event: 'SessionStart', verb: 'session-start' },
    { event: 'SessionEnd', verb: 'session-end' },
    { event: 'UserPromptSubmit', verb: 'start' },
    // #388: just over the CLI's own 3.5 s ceiling, so a stuck CLI can never approve long
    // after Claude's prompt appeared. Never `onFailure: block`: that turns a timeout into a deny.
    { event: 'PermissionRequest', verb: 'permission-request', timeout: 5 },
    // #483: every tool call fires these, so they run in the background (Claude Code's documented
    // `async`, already honoured by 2.1.23): a tool result is never held up by Kelpi, and a
    // `timeout` would not apply to an async hook. A failed tool still carries the turn on, hence
    // the second one; a denied prompt fires neither, which is right, since the turn then waits.
    { event: 'PostToolUse', verb: 'resume', async: true },
    { event: 'PostToolUseFailure', verb: 'resume', async: true },
    // A turn that ends on an API error (a rate limit, an expired login, a server error) fires
    // StopFailure INSTEAD of Stop, so without it the pane reads `running` after the turn died.
    // `kelpi event error` gives it the waiting status and the error banner, with the reason
    // from stdin (`stopFailureMessage`). Added in Claude Code 2.1.78; an older Claude shows a
    // dialog at start for a hook event it does not know.
    { event: 'StopFailure', verb: 'error' }
];

/** The Codex CLI hooks: `install-hooks.sh`'s four in its order, then PostToolUse (#483). */
export const CODEX_HOOK_WIRINGS: readonly HookWiring[] = [
    { event: 'Stop', verb: 'stop', agent: 'codex' },
    { event: 'PermissionRequest', verb: 'notification', agent: 'codex' },
    { event: 'SessionStart', verb: 'session-start', agent: 'codex' },
    { event: 'UserPromptSubmit', verb: 'start', agent: 'codex' },
    // #483: synchronous, with a short timeout, NOT `async`: Codex 0.142, the oldest Kelpi
    // supports, skips an async hook outright ("async hooks are not supported yet"), so the
    // resume would silently never run there. Codex has no PostToolUseFailure; its PostToolUse
    // also runs after a shell command exits non-zero.
    { event: 'PostToolUse', verb: 'resume', agent: 'codex', timeout: 5 }
];

/** `<prefix> event stop [--agent codex]`. */
export function hookCommand(wiring: HookWiring, commandPrefix: string): string {
    const agent = wiring.agent === undefined ? '' : ` --agent ${wiring.agent}`;
    return `${commandPrefix} event ${wiring.verb}${agent}`;
}

/**
 * The `hooks` map to merge in: one **matcher-less** group per event.
 *
 * Matcher-less is load-bearing for `SessionStart`. A pre-v0.19 installer wrote
 * `"matcher": "startup"`, which never fires for `claude --continue` / `--resume`, so those
 * sessions never bound a session id (issue #181). No matcher = every source.
 */
export function hookPayload(wirings: readonly HookWiring[], commandPrefix: string): JsonObject {
    const payload: JsonObject = {};
    for (const wiring of wirings) {
        const hook: JsonObject = { type: 'command', command: hookCommand(wiring, commandPrefix) };
        if (wiring.timeout !== undefined) hook['timeout'] = wiring.timeout;
        if (wiring.async === true) hook['async'] = true;
        const group: JsonValue = { hooks: [hook] };
        const existing = payload[wiring.event];
        if (Array.isArray(existing)) existing.push(group);
        else payload[wiring.event] = [group];
    }
    return payload;
}

/**
 * Whether a matcher the user put on kelpi's hook for `event` survives a re-run (#472,
 * `./merge.ts`'s second deviation). Every event but `SessionStart`, whose only matcher kelpi ever
 * met was the stale `"startup"` an old installer wrote (issue #181), so it is always normalised.
 */
export function keepsUserMatcher(event: string): boolean {
    return event !== 'SessionStart';
}

/**
 * The bare `kelpi event <verb>` bases, handed to the merge as `extraBases`.
 *
 * They are what lets an install whose command prefix is an absolute path still sweep the bare
 * `kelpi event stop` an older installer wrote (and vice versa) — see `./merge.ts`'s note.
 */
export function canonicalBases(wirings: readonly HookWiring[]): string[] {
    return [...new Set(wirings.map((wiring) => `kelpi event ${wiring.verb}`))];
}
