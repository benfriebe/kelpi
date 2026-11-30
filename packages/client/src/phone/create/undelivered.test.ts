import { afterEach, describe, expect, it, vi } from 'vitest';

import { createKelpiStore } from '../../state';
import { readNewMemory } from './create-memory';
import { fakeCreateHost, memoryStorage } from './testing';
import { offerPhonePrompt, watchAgentLaunch } from './undelivered';

const frame = (workspaceID: string, outcome: string, extra: Record<string, unknown> = {}) => ({
    type: 'agent-launch',
    workspaceID,
    paneID: 'p1',
    agent: 'codex',
    outcome,
    ...extra
});

const host = (key: string) => fakeCreateHost({ key, build: () => undefined });

afterEach(() => {
    vi.useRealTimers();
});

describe('a prompt the phone could not deliver', () => {
    it('comes back as the draft, and as a sticky toast whose tap copies it', () => {
        const origin = createKelpiStore();
        const storage = memoryStorage();
        offerPhonePrompt(origin, { kind: 'claude', prompt: 'Summarise the notes', paneID: 'p7', workspaceID: 'w1', outcome: 'fallback', reason: 'timeout' }, { storage, writeText: async () => undefined });
        expect(readNewMemory(storage).draft).toBe('Summarise the notes');
        const toast = origin.getState().ui.toasts[0];
        expect(toast).toMatchObject({ id: 'agent-launch-p7', kind: 'agent-error', copyText: 'Summarise the notes', workspaceID: 'w1' });
        expect(toast?.title).toBe('Prompt not delivered to Claude Code: click to copy it');
        expect(toast?.body).toContain('Claude Code started, but was not ready for the prompt in time.');
    });

    it('says the agent never started when its command was not typed', () => {
        const origin = createKelpiStore();
        offerPhonePrompt(origin, { kind: 'codex', prompt: 'x', paneID: 'p7', workspaceID: 'w1', outcome: 'failed', reason: null }, { storage: memoryStorage(), writeText: async () => undefined });
        expect(origin.getState().ui.toasts[0]?.title).toBe('Codex not started: click to copy the prompt');
    });

    it('offers nothing for a blank prompt', () => {
        const origin = createKelpiStore();
        offerPhonePrompt(origin, { kind: 'codex', prompt: '  ', paneID: 'p7', workspaceID: 'w1', outcome: 'failed', reason: null }, { storage: memoryStorage(), writeText: null });
        expect(origin.getState().ui.toasts).toEqual([]);
    });
});

describe('watching a new worktree’s launch', () => {
    it('raises the origin’s toast for another host’s frame, once, for its own workspace only', () => {
        const origin = createKelpiStore();
        const laptop = host('phone:h1');
        const storage = memoryStorage();
        watchAgentLaunch({ runtime: laptop.host.runtime, isOrigin: false }, origin, 'w-new', { storage, writeText: async () => undefined });
        laptop.emit(frame('someone-else', 'fallback', { prompt: 'not mine' }));
        expect(origin.getState().ui.toasts).toEqual([]);
        laptop.emit(frame('w-new', 'fallback', { reason: 'no-session-start', prompt: 'Fix it' }));
        expect(origin.getState().ui.toasts[0]).toMatchObject({ id: 'agent-launch-p1', copyText: 'Fix it' });
        expect(readNewMemory(storage).draft).toBe('Fix it');
        // The launch's one frame has come: nothing after it is read.
        origin.getState().dismissToast('agent-launch-p1');
        laptop.emit(frame('w-new', 'failed', { prompt: 'again' }));
        expect(origin.getState().ui.toasts).toEqual([]);
    });

    it('leaves the origin’s frames to its own bridge, and only puts the draft back', () => {
        const origin = createKelpiStore();
        const studio = host('origin');
        const storage = memoryStorage();
        watchAgentLaunch({ runtime: studio.host.runtime, isOrigin: true }, origin, 'w-new', { storage });
        studio.emit(frame('w-new', 'failed', { reason: 'timeout', prompt: 'Fix it' }));
        expect(origin.getState().ui.toasts).toEqual([]);
        expect(readNewMemory(storage).draft).toBe('Fix it');
    });

    it('does nothing for a launch that delivered, and stops waiting after a while', () => {
        vi.useFakeTimers();
        const origin = createKelpiStore();
        const laptop = host('phone:h1');
        const storage = memoryStorage();
        watchAgentLaunch({ runtime: laptop.host.runtime, isOrigin: false }, origin, 'w-new', { storage, writeText: null });
        laptop.emit(frame('w-new', 'sent'));
        laptop.emit(frame('w-new', 'failed', { prompt: 'late' }));
        expect(origin.getState().ui.toasts).toEqual([]);
        watchAgentLaunch({ runtime: laptop.host.runtime, isOrigin: false }, origin, 'w-later', { storage, writeText: null, timeoutMs: 1000 });
        vi.advanceTimersByTime(1001);
        laptop.emit(frame('w-later', 'failed', { prompt: 'too late' }));
        expect(origin.getState().ui.toasts).toEqual([]);
        expect(readNewMemory(storage).draft).toBe('');
    });
});
