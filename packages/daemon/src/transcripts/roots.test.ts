import { describe, expect, it } from 'vitest';

import { parseProfiles } from '@kelpi/core/config';

import { rootFor, transcriptRoots } from './roots.js';

const HOME = '/Users/test';
const CONFIG = [
    'profile = claude2:CLAUDE_CONFIG_DIR=~/.claude_2',
    'profile = work:CODEX_HOME=/opt/codex-work',
    'profile = broken:CLAUDE_CONFIG_DIR=relative/dir',
    'profile = plain:SOME_TOKEN=abc'
].join('\n');
const profiles = parseProfiles(CONFIG, { expandTilde: true, home: HOME });

describe('transcriptRoots', () => {
    it('defaults to ~/.claude/projects and ~/.codex/sessions', () => {
        expect(transcriptRoots({ home: HOME, env: {}, profiles, profileName: null })).toEqual({
            claude: '/Users/test/.claude/projects',
            codex: '/Users/test/.codex/sessions'
        });
        expect(transcriptRoots({ home: HOME, env: {}, profiles, profileName: 'plain' })).toEqual({
            claude: '/Users/test/.claude/projects',
            codex: '/Users/test/.codex/sessions'
        });
    });

    it('follows each profile own config dir, as the pane environment does', () => {
        expect(transcriptRoots({ home: HOME, env: {}, profiles, profileName: 'claude2' }).claude).toBe('/Users/test/.claude_2/projects');
        expect(transcriptRoots({ home: HOME, env: {}, profiles, profileName: 'work' }).codex).toBe('/opt/codex-work/sessions');
    });

    it('lets the daemon inherited environment set the default, and a profile override it', () => {
        const env = { CLAUDE_CONFIG_DIR: '/srv/claude', CODEX_HOME: '~/codex-home' };
        expect(transcriptRoots({ home: HOME, env, profiles, profileName: null })).toEqual({
            claude: '/srv/claude/projects',
            codex: '/Users/test/codex-home/sessions'
        });
        expect(transcriptRoots({ home: HOME, env, profiles, profileName: 'claude2' }).claude).toBe('/Users/test/.claude_2/projects');
    });

    it('gives no root for a config dir that is not absolute, rather than guessing', () => {
        const roots = transcriptRoots({ home: HOME, env: {}, profiles, profileName: 'broken' });
        expect(roots.claude).toBeNull();
        expect(rootFor(roots, 'claude')).toBeNull();
        expect(rootFor(roots, 'codex')).toBe('/Users/test/.codex/sessions');
    });

    it('reads an undefined profile as its bare environment', () => {
        expect(transcriptRoots({ home: HOME, env: {}, profiles, profileName: 'nobody' }).claude).toBe('/Users/test/.claude/projects');
    });
});
