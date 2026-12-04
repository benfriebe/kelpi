/**
 * Where each agent keeps a session's transcript, for one Kelpi profile (CHAT-VIEW.md §3.1).
 *
 *   - Claude Code: `<config dir>/projects/<project folder>/<session id>.jsonl`. The config dir is
 *     the `CLAUDE_CONFIG_DIR` the agent ran with, which is how Kelpi profiles give each account its
 *     own `~/.claude_2` (`profile = claude2:CLAUDE_CONFIG_DIR=~/.claude_2`), else `~/.claude`.
 *   - Codex: `<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<local time>-<thread id>.jsonl`, where
 *     `CODEX_HOME` defaults to `~/.codex`.
 *
 * The environment is worked out the way a pane's own is (`pty/manager.ts`): the daemon's inherited
 * environment, overlaid with the profile's `profile` lines (`resolveProfileEnv`, the spawn path's
 * function, so the two cannot disagree). The roots are the only folders a transcript may live in:
 * a hook's path outside them is refused (`./validate.ts`), and the lookup searches nothing else.
 *
 * A config dir that is not an absolute path (a relative `CLAUDE_CONFIG_DIR`, which the agent
 * would resolve against a working directory the daemon cannot know) gives no root, so nothing is
 * accepted for that agent under that profile rather than something guessed.
 */

import { isAbsolute, join, normalize } from 'node:path';

import type { AgentKind } from '@kelpi/core/agent';
import type { Profile } from '@kelpi/core/config';
import { effectiveProfileName, normalizedAssignment, resolveProfileEnv } from '@kelpi/core/env';

export interface TranscriptRoots {
    /** `<config dir>/projects`, or null when the profile's config dir is not usable. */
    readonly claude: string | null;
    /** `<CODEX_HOME>/sessions`, or null likewise. */
    readonly codex: string | null;
}

export interface TranscriptRootsInput {
    /** The daemon host's home, for the defaults and a profile value's `~`. */
    readonly home: string;
    /** The daemon's own environment, which every pane inherits under its profile's lines. */
    readonly env: Readonly<Record<string, string | undefined>>;
    /** The parsed `profile` lines, `~` already expanded (`createProfileReader`). */
    readonly profiles: readonly Profile[];
    /** The pane's profile: `agentProfileName`, else the workspace's; null is `default`. */
    readonly profileName: string | null;
}

export const CLAUDE_CONFIG_DIR_ENV = 'CLAUDE_CONFIG_DIR';
export const CODEX_HOME_ENV = 'CODEX_HOME';

/** `~` and `~/x` against `home`; the profile parser already did this for profile values. */
function expandHome(value: string, home: string): string {
    if (value === '~') return home;
    if (value.startsWith('~/')) return join(home, value.slice(2));
    return value;
}

function usableDir(value: string | undefined, home: string): string | null {
    if (value === undefined) return null;
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const expanded = expandHome(trimmed, home);
    return isAbsolute(expanded) ? normalize(expanded) : null;
}

/**
 * The two roots for a profile. A variable the profile sets wins over the daemon's inherited one,
 * as it does in the pane; a variable set to something unusable gives no root, not the default,
 * because the agent is not using the default either.
 */
export function transcriptRoots(input: TranscriptRootsInput): TranscriptRoots {
    const name = effectiveProfileName(normalizedAssignment(input.profileName));
    const profileEnv = resolveProfileEnv(input.profiles, name);
    const pick = (key: string, fallback: string): string | null => {
        const value = key in profileEnv ? profileEnv[key] : input.env[key];
        if (value === undefined || value.trim() === '') return fallback;
        return usableDir(value, input.home);
    };
    const claudeDir = pick(CLAUDE_CONFIG_DIR_ENV, join(input.home, '.claude'));
    const codexHome = pick(CODEX_HOME_ENV, join(input.home, '.codex'));
    return {
        claude: claudeDir === null ? null : join(claudeDir, 'projects'),
        codex: codexHome === null ? null : join(codexHome, 'sessions')
    };
}

export function rootFor(roots: TranscriptRoots, agent: AgentKind): string | null {
    return agent === 'claude' ? roots.claude : roots.codex;
}
