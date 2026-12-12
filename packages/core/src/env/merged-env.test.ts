import { describe, expect, it } from 'vitest';
import {
    buildPanePath,
    effectiveProfileName,
    isDefinedProfile,
    mergedEnvVars,
    normalizedAssignment,
    paneSpawnEnvVars,
    resolveProfileEnv
} from './merged-env.js';
import { parseProfiles } from '../config/profiles.js';

const PANE_ID = 'AAAAAAAA-0000-4000-8000-00000000000A';

describe('normalizedAssignment', () => {
    it('maps default, empty and whitespace to null', () => {
        expect(normalizedAssignment('default')).toBeNull();
        expect(normalizedAssignment('  default  ')).toBeNull();
        expect(normalizedAssignment('')).toBeNull();
        expect(normalizedAssignment('   ')).toBeNull();
        expect(normalizedAssignment(null)).toBeNull();
        expect(normalizedAssignment(undefined)).toBeNull();
    });

    it('trims a real assignment and stays case-sensitive', () => {
        expect(normalizedAssignment('  work ')).toBe('work');
        expect(normalizedAssignment('Default')).toBe('Default');
    });

    it('round-trips: assigning "default" shows no assignment', () => {
        expect(effectiveProfileName(normalizedAssignment('default'))).toBe('default');
        expect(effectiveProfileName(null)).toBe('default');
        expect(effectiveProfileName('work')).toBe('work');
    });
});

describe('resolveProfileEnv', () => {
    const profiles = parseProfiles(
        [
            'profile = work:CLAUDE_CONFIG_DIR=/home/me/.claude-work',
            'profile = work:KELPI_PROFILE=spoofed',
            'profile = work:FOO=bar'
        ].join('\n')
    );

    it('merges the canonical KELPI_PROFILE marker last, beating a spoofing config line', () => {
        expect(resolveProfileEnv(profiles, 'work')).toEqual({
            CLAUDE_CONFIG_DIR: '/home/me/.claude-work',
            FOO: 'bar',
            KELPI_PROFILE: 'work'
        });
    });

    it('resolves an undefined profile to just the marker', () => {
        expect(resolveProfileEnv(profiles, 'default')).toEqual({ KELPI_PROFILE: 'default' });
        expect(isDefinedProfile(profiles, 'work')).toBe(true);
        expect(isDefinedProfile(profiles, 'default')).toBe(false);
    });
});

describe('mergedEnvVars', () => {
    it('emits KELPI_PANE_ID, PATH, then profile vars sorted by key', () => {
        const merged = mergedEnvVars({
            paneID: PANE_ID,
            path: '/Apps/Nex.app/Contents/Helpers:/usr/bin',
            profileEnv: { ZED: '1', ALPHA: '2', KELPI_PROFILE: 'work' }
        });
        expect(merged).toEqual([
            { key: 'KELPI_PANE_ID', value: PANE_ID },
            { key: 'PATH', value: '/Apps/Nex.app/Contents/Helpers:/usr/bin' },
            { key: 'ALPHA', value: '2' },
            { key: 'KELPI_PROFILE', value: 'work' },
            { key: 'ZED', value: '1' }
        ]);
    });

    it('silently drops profile vars that shadow the reserved built-ins', () => {
        const merged = mergedEnvVars({
            paneID: PANE_ID,
            path: '/helpers:/usr/bin',
            profileEnv: { KELPI_PANE_ID: 'hijacked', PATH: '/evil', KELPI_SOCKET: '/evil.sock', OK: 'yes' }
        });
        expect(merged).toEqual([
            { key: 'KELPI_PANE_ID', value: PANE_ID },
            { key: 'PATH', value: '/helpers:/usr/bin' },
            { key: 'OK', value: 'yes' }
        ]);
    });

    it('injects KELPI_SOCKET between PATH and the profile vars when a route is given', () => {
        const merged = mergedEnvVars({
            paneID: PANE_ID,
            path: '/helpers:/usr/bin',
            socketRoute: 'tcp:127.0.0.1:49213',
            profileEnv: { ALPHA: '2' }
        });
        expect(merged).toEqual([
            { key: 'KELPI_PANE_ID', value: PANE_ID },
            { key: 'PATH', value: '/helpers:/usr/bin' },
            { key: 'KELPI_SOCKET', value: 'tcp:127.0.0.1:49213' },
            { key: 'ALPHA', value: '2' }
        ]);
    });

    it('injects nothing for a null, absent or empty route', () => {
        const expected = [
            { key: 'KELPI_PANE_ID', value: PANE_ID },
            { key: 'PATH', value: '/helpers:/usr/bin' }
        ];
        expect(mergedEnvVars({ paneID: PANE_ID, path: '/helpers:/usr/bin', profileEnv: {} })).toEqual(expected);
        expect(
            mergedEnvVars({ paneID: PANE_ID, path: '/helpers:/usr/bin', socketRoute: null, profileEnv: {} })
        ).toEqual(expected);
        expect(
            mergedEnvVars({ paneID: PANE_ID, path: '/helpers:/usr/bin', socketRoute: '', profileEnv: {} })
        ).toEqual(expected);
    });

    it('injects KELPI_SOCKET_SECRET right after the route, and only beside one', () => {
        const secret = 'ab'.repeat(32);
        expect(
            mergedEnvVars({ paneID: PANE_ID, path: '/helpers:/usr/bin', socketRoute: 'tcp:127.0.0.1:49213', socketSecret: secret, profileEnv: { ALPHA: '2' } })
        ).toEqual([
            { key: 'KELPI_PANE_ID', value: PANE_ID },
            { key: 'PATH', value: '/helpers:/usr/bin' },
            { key: 'KELPI_SOCKET', value: 'tcp:127.0.0.1:49213' },
            { key: 'KELPI_SOCKET_SECRET', value: secret },
            { key: 'ALPHA', value: '2' }
        ]);
        // No route, nothing to present the secret to.
        expect(mergedEnvVars({ paneID: PANE_ID, path: '/p', socketSecret: secret, profileEnv: {} }).map((entry) => entry.key)).toEqual(['KELPI_PANE_ID', 'PATH']);
        // No secret known: the route alone (the CLI then reads the run dir's file).
        expect(mergedEnvVars({ paneID: PANE_ID, path: '/p', socketRoute: 'tcp:127.0.0.1:1', socketSecret: null, profileEnv: {} }).map((entry) => entry.key)).toEqual(['KELPI_PANE_ID', 'PATH', 'KELPI_SOCKET']);
    });

    it('a profile line cannot set or spoof KELPI_SOCKET_SECRET', () => {
        const merged = mergedEnvVars({
            paneID: PANE_ID,
            path: '/p',
            socketRoute: 'tcp:127.0.0.1:1',
            socketSecret: 'cd'.repeat(32),
            profileEnv: { KELPI_SOCKET_SECRET: 'chosen-by-a-profile' }
        });
        expect(merged.filter((entry) => entry.key === 'KELPI_SOCKET_SECRET')).toEqual([{ key: 'KELPI_SOCKET_SECRET', value: 'cd'.repeat(32) }]);
    });

    it('a profile line cannot spoof KELPI_SOCKET even when no route is injected', () => {
        const merged = mergedEnvVars({
            paneID: PANE_ID,
            path: '/helpers:/usr/bin',
            profileEnv: { KELPI_SOCKET: 'tcp:evil.example:1' }
        });
        expect(merged).toEqual([
            { key: 'KELPI_PANE_ID', value: PANE_ID },
            { key: 'PATH', value: '/helpers:/usr/bin' }
        ]);
    });
});

describe('buildPanePath', () => {
    it('prepends the helpers dir so the bundled kelpi CLI wins', () => {
        expect(buildPanePath('/Apps/Nex.app/Contents/Helpers', '/usr/local/bin:/usr/bin')).toBe(
            '/Apps/Nex.app/Contents/Helpers:/usr/local/bin:/usr/bin'
        );
    });

    it('falls back when no PATH was inherited', () => {
        expect(buildPanePath('/helpers')).toBe('/helpers:/usr/local/bin:/usr/bin:/bin');
        expect(buildPanePath('/helpers', '')).toBe('/helpers:/usr/local/bin:/usr/bin:/bin');
        expect(buildPanePath('/helpers', null)).toBe('/helpers:/usr/local/bin:/usr/bin:/bin');
    });
});

describe('paneSpawnEnvVars', () => {
    const profiles = parseProfiles('profile = work:CLAUDE_CONFIG_DIR=/w\nprofile = default:EDITOR=vim');

    it('gives an unassigned workspace the default baseline plus its vars', () => {
        expect(
            paneSpawnEnvVars({
                paneID: PANE_ID,
                helpersDir: '/helpers',
                inheritedPath: '/usr/bin',
                profileName: null,
                profiles
            })
        ).toEqual([
            { key: 'KELPI_PANE_ID', value: PANE_ID },
            { key: 'PATH', value: '/helpers:/usr/bin' },
            { key: 'EDITOR', value: 'vim' },
            { key: 'KELPI_PROFILE', value: 'default' }
        ]);
    });

    it('treats an explicit "default" assignment as unassigned', () => {
        const assigned = paneSpawnEnvVars({
            paneID: PANE_ID,
            helpersDir: '/helpers',
            inheritedPath: '/usr/bin',
            profileName: 'default',
            profiles
        });
        const unassigned = paneSpawnEnvVars({
            paneID: PANE_ID,
            helpersDir: '/helpers',
            inheritedPath: '/usr/bin',
            profileName: null,
            profiles
        });
        expect(assigned).toEqual(unassigned);
    });

    it('injects a named profile', () => {
        expect(
            paneSpawnEnvVars({
                paneID: PANE_ID,
                helpersDir: '/helpers',
                inheritedPath: '/usr/bin',
                profileName: 'work',
                profiles
            })
        ).toEqual([
            { key: 'KELPI_PANE_ID', value: PANE_ID },
            { key: 'PATH', value: '/helpers:/usr/bin' },
            { key: 'CLAUDE_CONFIG_DIR', value: '/w' },
            { key: 'KELPI_PROFILE', value: 'work' }
        ]);
    });
});
