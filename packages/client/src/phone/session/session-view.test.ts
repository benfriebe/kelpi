import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
    AGENT_VIEW_KEY,
    chatAgentOf,
    chatMissingTranscript,
    readAgentPlace,
    resetAgentPlaceMemory,
    sessionOffersText,
    sessionPlaces,
    sessionViewModes,
    usePhoneAgentPlace,
    writeAgentPlace
} from './session-view';
import { createMemoryStorage } from './testing';

const SHELL = { type: 'shell', agentKind: null, transcript: null } as const;
const CLAUDE = { type: 'shell', agentKind: 'claude', transcript: 'claude' } as const;
const CODEX = { type: 'shell', agentKind: 'codex', transcript: 'codex' } as const;
/** An agent pane whose hooks never named a transcript (or an older daemon, which sends none). */
const CLAUDE_NO_TRANSCRIPT = { type: 'shell', agentKind: 'claude', transcript: null } as const;
const CLAUDE_OLD_DAEMON = { type: 'shell', agentKind: 'claude' } as const;
const MARKDOWN = { type: 'markdown', agentKind: null } as const;

afterEach(() => resetAgentPlaceMemory());

describe('what a pane can be shown as', () => {
    it('offers Chat only to an agent pane whose transcript was found, and Text to every terminal pane', () => {
        expect(sessionViewModes(SHELL)).toEqual(['terminal', 'text']);
        expect(sessionViewModes(CLAUDE)).toEqual(['terminal', 'chat', 'text']);
        expect(sessionViewModes(CODEX)).toEqual(['terminal', 'chat', 'text']);
        expect(sessionViewModes(CLAUDE_NO_TRANSCRIPT)).toEqual(['terminal', 'text']);
        expect(sessionViewModes(CLAUDE_OLD_DAEMON)).toEqual(['terminal', 'text']);
        expect(sessionViewModes(MARKDOWN)).toEqual(['terminal']);
        expect(sessionViewModes(null)).toEqual(['terminal']);
    });

    it('offers the header toggle (two places) only where Chat is offered; Text is never a place', () => {
        expect(sessionPlaces(CLAUDE)).toEqual(['chat', 'terminal']);
        expect(sessionPlaces(CODEX)).toEqual(['chat', 'terminal']);
        expect(sessionPlaces(SHELL)).toEqual(['terminal']);
        expect(sessionPlaces(CLAUDE_NO_TRANSCRIPT)).toEqual(['terminal']);
        expect(sessionPlaces(MARKDOWN)).toEqual(['terminal']);
    });

    it('names the agent Chat reads, and says when an agent pane has no transcript to read', () => {
        expect(chatAgentOf(CLAUDE)).toBe('claude');
        expect(chatAgentOf(CODEX)).toBe('codex');
        expect(chatAgentOf(SHELL)).toBeNull();
        expect(chatMissingTranscript(CLAUDE_NO_TRANSCRIPT)).toBe(true);
        expect(chatMissingTranscript(CLAUDE_OLD_DAEMON)).toBe(true);
        expect(chatMissingTranscript(CLAUDE)).toBe(false);
        expect(chatMissingTranscript(SHELL)).toBe(false);
    });

    it('gives Find, Copy last output and Select text to terminal panes only', () => {
        expect(sessionOffersText(SHELL)).toBe(true);
        expect(sessionOffersText(CLAUDE)).toBe(true);
        expect(sessionOffersText(MARKDOWN)).toBe(false);
        expect(sessionOffersText(null)).toBe(false);
    });
});

describe('the place, remembered per agent kind (C1)', () => {
    it('defaults to Chat for Claude Code and Codex, and keeps a choice per kind under the new key', () => {
        const storage = createMemoryStorage();
        expect(readAgentPlace('claude', storage)).toBe('chat');
        expect(readAgentPlace('codex', storage)).toBe('chat');
        writeAgentPlace('claude', 'terminal', storage);
        expect(readAgentPlace('claude', storage)).toBe('terminal');
        expect(readAgentPlace('codex', storage)).toBe('chat');
        expect(JSON.parse(storage.data.get(AGENT_VIEW_KEY) ?? '{}')).toEqual({ claude: 'terminal' });
    });

    it("never reads the old toggle's key, and forgets anything in the new one that is not a place", () => {
        const storage = createMemoryStorage();
        storage.setItem('kelpi.phone.session-view', JSON.stringify({ claude: 'text', shell: 'text' }));
        expect(readAgentPlace('claude', storage)).toBe('chat');
        storage.setItem(AGENT_VIEW_KEY, JSON.stringify({ claude: 'text', codex: 'terminal' }));
        expect(readAgentPlace('claude', storage)).toBe('chat');
        expect(readAgentPlace('codex', storage)).toBe('terminal');
        storage.setItem(AGENT_VIEW_KEY, 'not json');
        expect(readAgentPlace('codex', storage)).toBe('chat');
    });

    it('holds a choice for the page when the store refuses writes', () => {
        const storage = createMemoryStorage();
        storage.failWrites = true;
        writeAgentPlace('codex', 'terminal', null);
        expect(readAgentPlace('codex', null)).toBe('terminal');
        expect(() => writeAgentPlace('codex', 'terminal', storage)).not.toThrow();
    });

    it('is read by the hook for the shown pane, follows a write at once, and is terminal for a pane with no Chat', () => {
        const storage = createMemoryStorage();
        const claude = renderHook(() => usePhoneAgentPlace(CLAUDE, storage));
        const other = renderHook(() => usePhoneAgentPlace(CLAUDE, storage));
        const shell = renderHook(() => usePhoneAgentPlace(SHELL, storage));
        expect(claude.result.current[0]).toBe('chat');
        act(() => claude.result.current[1]('terminal'));
        expect(claude.result.current[0]).toBe('terminal');
        expect(other.result.current[0]).toBe('terminal');
        expect(shell.result.current[0]).toBe('terminal');
        act(() => shell.result.current[1]('chat'));
        expect(storage.data.get(AGENT_VIEW_KEY)).toBe(JSON.stringify({ claude: 'terminal' }));
    });
});
