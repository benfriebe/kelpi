/**
 * The merge engine, against goldens produced by the REAL Swift-era `merge_hooks.py`
 * (`../../tests/fixtures/hooks/`, regenerable with its `generate.sh`).
 *
 * Every case here is a situation a user is actually in when they run the installer — a fresh
 * machine, a config full of their own hooks, a pre-v0.19 install with absolute paths and a
 * `"startup"` matcher — and the assertion is byte equality with what the Python wrote. That is
 * the only claim worth making about a port of a merge algorithm: not "it looks right", but
 * "same input, same bytes".
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { parseJsonObject, type JsonObject } from '../json.js';
import { baseCommand, mergeHooks, kelpiInvocationPattern, renderHookFile } from './merge.js';
import { CLAUDE_HOOK_WIRINGS, CODEX_HOOK_WIRINGS, canonicalBases, hookPayload, keepsUserMatcher } from './spec.js';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'tests', 'fixtures', 'hooks');

function fixture(name: string): string {
    return fs.readFileSync(path.join(fixtures, name), 'utf8');
}

function parse(name: string): JsonObject {
    const parsed = parseJsonObject(fixture(name));
    if (parsed === null) throw new Error(`fixture ${name} is not a JSON object`);
    return parsed;
}

const claudePayload = hookPayload(CLAUDE_HOOK_WIRINGS, 'kelpi');
const claudeBases = canonicalBases(CLAUDE_HOOK_WIRINGS);
const codexPayload = hookPayload(CODEX_HOOK_WIRINGS, 'kelpi');
const codexBases = canonicalBases(CODEX_HOOK_WIRINGS);

function installClaude(settings: JsonObject): string {
    return renderHookFile(mergeHooks(settings, claudePayload, claudeBases));
}

describe('baseCommand', () => {
    it('is the prefix before the first " --", trimmed', () => {
        expect(baseCommand('kelpi event stop')).toBe('kelpi event stop');
        expect(baseCommand('kelpi event stop --agent codex')).toBe('kelpi event stop');
        expect(baseCommand('/Applications/Nex.app/Contents/Helpers/nex event start  ')).toBe(
            '/Applications/Nex.app/Contents/Helpers/nex event start'
        );
        // A `-x` short flag is NOT a boundary — only the literal " --" is.
        expect(baseCommand('kelpi event stop -v')).toBe('kelpi event stop -v');
    });
});

describe('against the Python goldens', () => {
    it('creates a fresh Claude settings.json byte-for-byte', () => {
        expect(installClaude({})).toBe(fixture('expected-claude-fresh.json'));
    });

    it('creates a fresh Codex hooks.json byte-for-byte', () => {
        expect(renderHookFile(mergeHooks({}, codexPayload, codexBases))).toBe(fixture('expected-codex-fresh.json'));
    });

    it('is idempotent: a re-run over its own output changes nothing', () => {
        const once = installClaude({});
        const twice = installClaude(parse('expected-claude-fresh.json'));
        expect(twice).toBe(once);
        expect(twice).toBe(fixture('expected-claude-rerun.json'));
    });

    it('preserves the user\'s own hooks and appends a matcher-less kelpi group', () => {
        const merged = installClaude(parse('input-claude-usermerge.json'));
        expect(merged).toBe(fixture('expected-claude-usermerge.json'));
        // Spelled out, because these are the two halves of the trade-off:
        expect(merged).toContain('"command": "say done"'); // unrelated user hook survives
        expect(merged).toContain('"command": "~/.claude/audit.sh"'); // unrelated event untouched
        expect(merged).not.toContain('notify.sh'); // composite embedding a kelpi base is swept
        expect(merged).toContain('"model": "opus"'); // non-hook settings untouched
    });

    it('migrates a pre-v0.19 install: absolute paths swept, "startup" matcher normalised', () => {
        const before = fixture('input-claude-stale.json');
        expect(before).toContain('"matcher": "startup"');
        expect(before).toContain('/Applications/Nex.app/Contents/Helpers/nex event stop');

        const merged = installClaude(parse('input-claude-stale.json'));
        expect(merged).toBe(fixture('expected-claude-stale-migrated.json'));
        expect(merged).not.toContain('startup'); // SessionStart now fires for resume/clear/compact
        expect(merged).not.toContain('/Applications/Nex.app'); // no double-firing absolute variant
        // The events the old installer never wrote are appended at the END of the map.
        expect(Object.keys(JSON.parse(merged).hooks)).toEqual([
            'Stop',
            'Notification',
            'SessionStart',
            'UserPromptSubmit',
            'SessionEnd',
            'PermissionRequest',
            'PostToolUse',
            'PostToolUseFailure',
            'StopFailure'
        ]);
    });

    it('dedupes a bare claude command and a stale matcher out of the Codex file', () => {
        const merged = renderHookFile(mergeHooks(parse('input-codex-stale.json'), codexPayload, codexBases));
        expect(merged).toBe(fixture('expected-codex-stale-migrated.json'));
        // The hand-wired `kelpi event stop` (no --agent) shared the base, so it was replaced
        // rather than left to double-fire alongside the codex-flagged one.
        expect(merged.match(/kelpi event stop/g)).toHaveLength(1);
        expect(merged).toContain('kelpi event stop --agent codex');
    });
});

describe('the PermissionRequest hook (#388)', () => {
    /** A fresh install from before #388: the first five groups, none of the later ones. */
    function fiveHookInstall(): JsonObject {
        const settings = parse('expected-claude-fresh.json');
        for (const event of ['PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'StopFailure']) {
            delete (settings['hooks'] as JsonObject)[event];
        }
        return settings;
    }

    it('is written after the script\'s five, with its 5 s timeout', () => {
        const hooks = JSON.parse(installClaude({})).hooks as Record<string, unknown>;
        expect(Object.keys(hooks).indexOf('PermissionRequest')).toBe(5);
        expect(hooks['PermissionRequest']).toEqual([
            { hooks: [{ type: 'command', command: 'kelpi event permission-request', timeout: 5 }] }
        ]);
    });

    it('is added to an install from before it, once', () => {
        expect(installClaude(fiveHookInstall())).toBe(fixture('expected-claude-fresh.json'));
        expect(installClaude(parse('expected-claude-fresh.json'))).toBe(fixture('expected-claude-fresh.json'));
    });

    it('joins, and never replaces, a PermissionRequest hook of the user\'s own', () => {
        const settings = fiveHookInstall();
        const own = { matcher: '*', hooks: [{ type: 'command', command: '~/bin/agent-hook.sh', timeout: 10 }] };
        (settings['hooks'] as JsonObject)['PermissionRequest'] = [own];
        const merged = JSON.parse(installClaude(settings)).hooks.PermissionRequest;
        expect(merged).toEqual([
            own,
            { hooks: [{ type: 'command', command: 'kelpi event permission-request', timeout: 5 }] }
        ]);
    });

    it('sweeps the bare command when re-installed with an absolute prefix', () => {
        const absolute = '/Users/dev/new_nex/packages/cli/dist/kelpi.js';
        const payload = hookPayload(CLAUDE_HOOK_WIRINGS, absolute);
        const merged = JSON.parse(renderHookFile(mergeHooks(parse('expected-claude-fresh.json'), payload, claudeBases)));
        expect(merged.hooks.PermissionRequest).toEqual([
            { hooks: [{ type: 'command', command: `${absolute} event permission-request`, timeout: 5 }] }
        ]);
    });
});

describe('the resume hooks (#483)', () => {
    it('are written after PermissionRequest, in the background, for both of Claude\'s tool-result events', () => {
        const hooks = JSON.parse(installClaude({})).hooks as Record<string, unknown>;
        expect(Object.keys(hooks).slice(-3, -1)).toEqual(['PostToolUse', 'PostToolUseFailure']);
        for (const event of ['PostToolUse', 'PostToolUseFailure']) {
            expect(hooks[event]).toEqual([{ hooks: [{ type: 'command', command: 'kelpi event resume', async: true }] }]);
        }
    });

    it('are synchronous with a short timeout for Codex, whose oldest supported release skips async hooks', () => {
        const hooks = JSON.parse(renderHookFile(mergeHooks({}, codexPayload, codexBases))).hooks as Record<string, unknown>;
        expect(Object.keys(hooks).at(-1)).toBe('PostToolUse');
        expect(hooks['PostToolUse']).toEqual([
            { hooks: [{ type: 'command', command: 'kelpi event resume --agent codex', timeout: 5 }] }
        ]);
        expect(hooks['PostToolUseFailure']).toBeUndefined();
    });

    it('join, and never replace, a PostToolUse hook of the user\'s own', () => {
        const own = { matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'prettier --write' }] };
        const merged = JSON.parse(installClaude({ hooks: { PostToolUse: [own] } })).hooks.PostToolUse;
        expect(merged).toEqual([own, { hooks: [{ type: 'command', command: 'kelpi event resume', async: true }] }]);
    });

    it('share one canonical base, listed once', () => {
        expect(claudeBases.filter((base) => base === 'kelpi event resume')).toHaveLength(1);
    });
});

describe('the StopFailure hook', () => {
    it('is written last, synchronously, as `kelpi event error`', () => {
        const hooks = JSON.parse(installClaude({})).hooks as Record<string, unknown>;
        expect(Object.keys(hooks).at(-1)).toBe('StopFailure');
        expect(hooks['StopFailure']).toEqual([{ hooks: [{ type: 'command', command: 'kelpi event error' }] }]);
    });

    it('is added to an install from before it, once', () => {
        const settings = parse('expected-claude-fresh.json');
        delete (settings['hooks'] as JsonObject)['StopFailure'];
        expect(installClaude(settings)).toBe(fixture('expected-claude-fresh.json'));
        expect(installClaude(parse('expected-claude-fresh.json'))).toBe(fixture('expected-claude-fresh.json'));
    });

    it('joins, and never replaces, a StopFailure hook of another tool', () => {
        const own = { matcher: '*', hooks: [{ type: 'command', command: '~/bin/agent-hook.sh StopFailure' }] };
        const merged = JSON.parse(installClaude({ hooks: { StopFailure: [own] } })).hooks.StopFailure;
        expect(merged).toEqual([own, { hooks: [{ type: 'command', command: 'kelpi event error' }] }]);
    });

    it('is not written for Codex, which has no StopFailure event', () => {
        const hooks = JSON.parse(renderHookFile(mergeHooks({}, codexPayload, codexBases))).hooks as Record<string, unknown>;
        expect(hooks['StopFailure']).toBeUndefined();
    });
});

describe('a matcher the user put on kelpi\'s own hook (#472)', () => {
    const userNotification = (): JsonObject => {
        const settings = parse('expected-claude-fresh.json');
        (settings['hooks'] as JsonObject)['Notification'] = [
            { matcher: 'permission_prompt|elicitation_dialog', hooks: [{ type: 'command', command: 'kelpi event notification' }] }
        ];
        return settings;
    };
    const keep = { keepsUserMatcher };

    it('survives a re-run, in place', () => {
        const merged = JSON.parse(renderHookFile(mergeHooks(userNotification(), claudePayload, claudeBases, keep)));
        expect(merged.hooks.Notification).toEqual([
            { matcher: 'permission_prompt|elicitation_dialog', hooks: [{ type: 'command', command: 'kelpi event notification' }] }
        ]);
        expect(Object.keys(merged.hooks)).toEqual(Object.keys(JSON.parse(fixture('expected-claude-fresh.json')).hooks));
        // And the re-run after that is byte for byte the same.
        const again = renderHookFile(mergeHooks(JSON.parse(renderHookFile(merged)), claudePayload, claudeBases, keep));
        expect(again).toBe(renderHookFile(merged));
    });

    it('was dropped by the Python, which the option-less merge still reproduces', () => {
        const merged = JSON.parse(renderHookFile(mergeHooks(userNotification(), claudePayload, claudeBases)));
        expect(merged.hooks.Notification).toEqual([{ hooks: [{ type: 'command', command: 'kelpi event notification' }] }]);
    });

    it('is never kept on SessionStart, whose "startup" matcher is the #181 bug', () => {
        const merged = renderHookFile(mergeHooks(parse('input-claude-stale.json'), claudePayload, claudeBases, keep));
        expect(merged).toBe(fixture('expected-claude-stale-migrated.json'));
        expect(keepsUserMatcher('SessionStart')).toBe(false);
        expect(keepsUserMatcher('Notification')).toBe(true);
    });

    it('is not kept for a group that also holds the user\'s own hooks (kelpi\'s moves out, as before)', () => {
        const settings = parse('expected-claude-fresh.json');
        (settings['hooks'] as JsonObject)['Notification'] = [
            {
                matcher: 'permission_prompt',
                hooks: [
                    { type: 'command', command: '~/bin/ping.sh' },
                    { type: 'command', command: 'kelpi event notification' }
                ]
            }
        ];
        const merged = JSON.parse(renderHookFile(mergeHooks(settings, claudePayload, claudeBases, keep)));
        expect(merged.hooks.Notification).toEqual([
            { matcher: 'permission_prompt', hooks: [{ type: 'command', command: '~/bin/ping.sh' }] },
            { hooks: [{ type: 'command', command: 'kelpi event notification' }] }
        ]);
    });

    it('leaves every Python golden unchanged', () => {
        expect(renderHookFile(mergeHooks(parse('input-claude-usermerge.json'), claudePayload, claudeBases, keep))).toBe(
            fixture('expected-claude-usermerge.json')
        );
        expect(renderHookFile(mergeHooks(parse('input-codex-stale.json'), codexPayload, codexBases, keep))).toBe(
            fixture('expected-codex-stale-migrated.json')
        );
        expect(renderHookFile(mergeHooks(parse('expected-claude-fresh.json'), claudePayload, claudeBases, keep))).toBe(
            fixture('expected-claude-rerun.json')
        );
    });
});

describe('kelpiInvocationPattern', () => {
    const stop = kelpiInvocationPattern('kelpi event stop');

    it('recognises every shape the CLI can be invoked as', () => {
        expect(stop).not.toBeNull();
        for (const command of [
            'kelpi event stop',
            '/usr/local/bin/kelpi event stop',
            '/Applications/Nex.app/Contents/Helpers/nex event stop',
            '/Users/x/new_nex/packages/cli/dist/kelpi.js event stop',
            "'/Users/x/my apps/Kelpi.app/Contents/Resources/cli/kelpi' event stop",
            'node /opt/kelpi/dist/kelpi.mjs event stop',
            'notify.sh && kelpi event stop'
        ]) {
            expect(stop?.test(command), command).toBe(true);
        }
    });

    it('does not claim someone else\'s command', () => {
        for (const command of [
            'annex event stop', // a different binary that merely ends in "kelpi"
            'kelpi event start', // a different verb
            'kelpi-helper event stop',
            'echo kelpi event stopped'
        ]) {
            expect(stop?.test(command), command).toBe(false);
        }
    });

    it('has no pattern for a command that is not a kelpi event invocation', () => {
        expect(kelpiInvocationPattern('say done')).toBeNull();
    });
});

describe('absolute-path command prefixes', () => {
    const absolute = '/Users/dev/new_nex/packages/cli/dist/kelpi.js';

    it('sweeps a bare install written by the old script (extraBases, both directions)', () => {
        const payload = hookPayload(CLAUDE_HOOK_WIRINGS, absolute);
        const merged = renderHookFile(mergeHooks(parse('expected-claude-fresh.json'), payload, claudeBases));
        const hooks = JSON.parse(merged).hooks as Record<string, { hooks: { command: string }[] }[]>;
        for (const wiring of CLAUDE_HOOK_WIRINGS) {
            const commands = (hooks[wiring.event] ?? []).flatMap((group) => group.hooks.map((h) => h.command));
            expect(commands).toEqual([`${absolute} event ${wiring.verb}`]);
        }
    });

    it('and the reverse: a bare re-install sweeps the absolute variant', () => {
        const payload = hookPayload(CLAUDE_HOOK_WIRINGS, absolute);
        const withAbsolute = mergeHooks({}, payload, claudeBases);
        const merged = installClaude(withAbsolute);
        expect(merged).toBe(fixture('expected-claude-fresh.json'));
    });
});

describe('malformed and hostile shapes', () => {
    it('leaves a non-object group alone instead of destroying it', () => {
        const settings: JsonObject = { hooks: { Stop: ['nonsense'] } };
        const merged = JSON.parse(installClaude(settings));
        expect(merged.hooks.Stop[0]).toBe('nonsense');
        expect(merged.hooks.Stop[1].hooks[0].command).toBe('kelpi event stop');
    });

    it('replaces a non-object `hooks` value rather than merging into it', () => {
        const settings: JsonObject = { hooks: 'nope' };
        expect(JSON.parse(installClaude(settings)).hooks.Stop).toHaveLength(1);
    });

    it('prunes a group whose hooks list empties, and one that never had a list', () => {
        const settings: JsonObject = {
            hooks: {
                Stop: [
                    { matcher: 'startup', hooks: [{ type: 'command', command: 'kelpi event stop' }] },
                    { matcher: 'other' }
                ]
            }
        };
        const merged = JSON.parse(installClaude(settings));
        expect(merged.hooks.Stop).toHaveLength(1);
        expect(merged.hooks.Stop[0].matcher).toBeUndefined();
    });

    it('joins an existing matcher-less group rather than adding a second one', () => {
        const settings: JsonObject = {
            hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] }
        };
        const merged = JSON.parse(installClaude(settings));
        expect(merged.hooks.Stop).toHaveLength(1);
        expect(merged.hooks.Stop[0].hooks.map((h: { command: string }) => h.command)).toEqual([
            'say done',
            'kelpi event stop'
        ]);
    });

    it('does not alias the incoming payload (a second merge cannot corrupt the first)', () => {
        const first = JSON.parse(installClaude({}));
        first.hooks.Stop[0].hooks[0].command = 'tampered';
        expect(installClaude({})).toBe(fixture('expected-claude-fresh.json'));
    });
});
