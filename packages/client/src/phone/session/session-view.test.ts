import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { SESSION_VIEW_KEY, readSessionViews, sessionViewKind, sessionViewModes, usePhoneSessionView } from './session-view';
import { createMemoryStorage } from './testing';

const SHELL = { type: 'shell', agentKind: null } as const;
const CLAUDE = { type: 'shell', agentKind: 'claude' } as const;
const CODEX = { type: 'shell', agentKind: 'codex' } as const;
const MARKDOWN = { type: 'markdown', agentKind: null } as const;

describe('what a pane can be shown as', () => {
    it('offers a terminal pane, agent or shell, as Terminal and Text, and no Chat until the transcript exists', () => {
        expect(sessionViewModes(SHELL)).toEqual(['terminal', 'text']);
        expect(sessionViewModes(CLAUDE)).toEqual(['terminal', 'text']);
        expect(sessionViewModes(MARKDOWN)).toEqual(['terminal']);
        expect(sessionViewModes(null)).toEqual(['terminal']);
    });

    it('remembers a choice per kind: every agent alike, every shell alike', () => {
        expect(sessionViewKind(CLAUDE)).toBe('agent');
        expect(sessionViewKind(CODEX)).toBe('agent');
        expect(sessionViewKind(SHELL)).toBe('shell');
    });
});

describe('the remembered view', () => {
    it('keeps the choice per kind on the phone, across a reload', () => {
        const storage = createMemoryStorage();
        const first = renderHook(({ pane }) => usePhoneSessionView(pane, storage), { initialProps: { pane: CLAUDE as typeof CLAUDE | typeof SHELL | typeof CODEX } });
        expect(first.result.current.mode).toBe('terminal');
        act(() => first.result.current.setMode('text'));
        expect(first.result.current.mode).toBe('text');
        expect(JSON.parse(storage.data.get(SESSION_VIEW_KEY) ?? '{}')).toEqual({ agent: 'text' });
        // Another agent is text too; a shell is still the terminal.
        first.rerender({ pane: CODEX });
        expect(first.result.current.mode).toBe('text');
        first.rerender({ pane: SHELL });
        expect(first.result.current.mode).toBe('terminal');
        first.unmount();

        const reloaded = renderHook(() => usePhoneSessionView(CLAUDE, storage));
        expect(reloaded.result.current.mode).toBe('text');
    });

    it('falls back to the first view a pane offers, and forgets what it cannot read', () => {
        const storage = createMemoryStorage();
        storage.setItem(SESSION_VIEW_KEY, JSON.stringify({ markdown: 'text', agent: 'sideways', shell: 'text' }));
        expect(readSessionViews(storage)).toEqual({ markdown: 'text', shell: 'text' });
        expect(renderHook(() => usePhoneSessionView(MARKDOWN, storage)).result.current.mode).toBe('terminal');
        storage.setItem(SESSION_VIEW_KEY, 'not json');
        expect(readSessionViews(storage)).toEqual({});
        expect(readSessionViews(null)).toEqual({});
    });

    it('holds the choice for the page when storage refuses it', () => {
        const storage = createMemoryStorage();
        storage.failWrites = true;
        const view = renderHook(() => usePhoneSessionView(SHELL, storage));
        act(() => view.result.current.setMode('text'));
        expect(view.result.current.mode).toBe('text');
    });
});
