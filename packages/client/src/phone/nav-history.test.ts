/**
 * The stack and the browser's history kept the same depth (`nav-history.ts`), over a fake history
 * that traverses asynchronously the way a browser does: `go()` returns at once and the popstate
 * arrives a task later.
 */

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PHONE_NAV_HISTORY_STATE, navHistoryDepth, navHistoryState, usePhoneNavHistory, type PhoneHistoryLike } from './nav-history';

interface FakeHistory extends PhoneHistoryLike {
    readonly entries: unknown[];
    index: number;
    /** The person goes back, as the gesture would. */
    gestureBack(): Promise<void>;
}

function fakeHistory(initial: unknown = null): FakeHistory {
    const listeners = new Set<() => void>();
    const fire = (): void => {
        for (const listener of [...listeners]) listener();
    };
    const fake: FakeHistory = {
        entries: [initial],
        index: 0,
        get state() {
            return fake.entries[fake.index];
        },
        pushState(data: unknown) {
            fake.entries.splice(fake.index + 1);
            fake.entries.push(data);
            fake.index = fake.entries.length - 1;
        },
        go(delta: number) {
            const target = Math.max(0, Math.min(fake.entries.length - 1, fake.index + delta));
            setTimeout(() => {
                fake.index = target;
                fire();
            }, 0);
        },
        addEventListener(_type, listener) {
            listeners.add(listener);
        },
        removeEventListener(_type, listener) {
            listeners.delete(listener);
        },
        async gestureBack() {
            fake.index = Math.max(0, fake.index - 1);
            fire();
            await Promise.resolve();
        }
    };
    return fake;
}

async function settle(): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
    });
}

describe('one history entry per level', () => {
    it('marks each entry with its depth, and reads anything else as the page’s own', () => {
        expect(navHistoryDepth(navHistoryState(3))).toBe(3);
        expect(navHistoryDepth({ [PHONE_NAV_HISTORY_STATE]: 0 })).toBe(0);
        expect(navHistoryDepth(null)).toBe(0);
        expect(navHistoryDepth({ other: 1 })).toBe(0);
        expect(navHistoryDepth({ [PHONE_NAV_HISTORY_STATE]: 'x' })).toBe(0);
    });

    it('pushes an entry per level as the stack grows', () => {
        const history = fakeHistory();
        const onBack = vi.fn();
        const { rerender } = renderHook((props: { depth: number }) => usePhoneNavHistory({ enabled: true, depth: props.depth, onBack, history }), { initialProps: { depth: 0 } });
        expect(history.entries).toHaveLength(1);
        rerender({ depth: 2 });
        expect(history.entries).toHaveLength(3);
        expect(navHistoryDepth(history.state)).toBe(2);
        expect(onBack).not.toHaveBeenCalled();
    });

    it('a level replaced at the same depth costs the history nothing', () => {
        const history = fakeHistory();
        const { rerender } = renderHook((props: { depth: number }) => usePhoneNavHistory({ enabled: true, depth: props.depth, onBack: vi.fn(), history }), { initialProps: { depth: 1 } });
        const pushed = history.entries.length;
        rerender({ depth: 1 });
        expect(history.entries).toHaveLength(pushed);
    });

    it('takes the history back when the stack shrinks from the UI, and does not read that as the person going back', async () => {
        const history = fakeHistory();
        const onBack = vi.fn();
        const { rerender } = renderHook((props: { depth: number }) => usePhoneNavHistory({ enabled: true, depth: props.depth, onBack, history }), { initialProps: { depth: 2 } });
        rerender({ depth: 0 });
        await settle();
        expect(history.index).toBe(0);
        expect(onBack).not.toHaveBeenCalled();
        // And grows again from where it is, not from the stale entries above.
        rerender({ depth: 1 });
        expect(history.index).toBe(1);
        expect(history.entries).toHaveLength(2);
    });

    it('tells the stack how deep the person went back, one level per gesture', async () => {
        const history = fakeHistory();
        const onBack = vi.fn();
        renderHook(() => usePhoneNavHistory({ enabled: true, depth: 2, onBack, history }));
        await act(async () => {
            await history.gestureBack();
        });
        expect(onBack).toHaveBeenLastCalledWith(1);
    });

    it('waits for its own traversal before pushing again, so a quick close-and-open stays one level deep', async () => {
        const history = fakeHistory();
        const { rerender } = renderHook((props: { depth: number }) => usePhoneNavHistory({ enabled: true, depth: props.depth, onBack: vi.fn(), history }), { initialProps: { depth: 1 } });
        rerender({ depth: 0 });
        rerender({ depth: 1 });
        await settle();
        expect(history.index).toBe(1);
        expect(navHistoryDepth(history.state)).toBe(1);
    });

    it('walks back over entries deeper than the stack (a reload, a Forward)', async () => {
        const history = fakeHistory();
        history.pushState(navHistoryState(1), '');
        history.pushState(navHistoryState(2), '');
        const onBack = vi.fn();
        renderHook(() => usePhoneNavHistory({ enabled: true, depth: 1, onBack, history }));
        await settle();
        expect(navHistoryDepth(history.state)).toBe(1);
        expect(onBack).not.toHaveBeenCalled();
    });

    it('touches nothing on a desktop, and ignores its popstates', async () => {
        const history = fakeHistory();
        const onBack = vi.fn();
        renderHook(() => usePhoneNavHistory({ enabled: false, depth: 2, onBack, history }));
        expect(history.entries).toHaveLength(1);
        await act(async () => {
            await history.gestureBack();
        });
        expect(onBack).not.toHaveBeenCalled();
    });

    it('works with no history at all', () => {
        expect(() => renderHook(() => usePhoneNavHistory({ enabled: true, depth: 2, onBack: vi.fn(), history: null }))).not.toThrow();
    });
});

describe('a traversal in flight', () => {
    /*
     * Measured in headless Chrome (2026-11-30): closing the switcher took the phone back TWO
     * levels, to the Inbox. The window's history was wrapped afresh on every render, each render
     * re-subscribed, the re-subscription forgot the traversal was ours, and the depth effect sent a
     * second `go(-1)`. Chrome runs queued traversals one after the other, as this fake does.
     */
    it('survives re-renders that hand it a new wrapper, and sends one traversal, not one per render', async () => {
        const history = fakeHistory();
        const go = vi.spyOn(history, 'go');
        const wrapper = (): PhoneHistoryLike => ({
            get state() {
                return history.state;
            },
            pushState: (data, unused) => history.pushState(data, unused),
            go: (delta) => history.go(delta),
            addEventListener: (type, listener) => history.addEventListener(type, listener),
            removeEventListener: (type, listener) => history.removeEventListener(type, listener)
        });
        const onBack = vi.fn();
        const { rerender } = renderHook((props: { depth: number; tick: number }) => usePhoneNavHistory({ enabled: true, depth: props.depth, onBack, history: wrapper() }), {
            initialProps: { depth: 2, tick: 0 }
        });
        rerender({ depth: 1, tick: 1 });
        rerender({ depth: 1, tick: 2 });
        rerender({ depth: 1, tick: 3 });
        await settle();
        expect(go).toHaveBeenCalledTimes(1);
        expect(navHistoryDepth(history.state)).toBe(1);
        expect(onBack).not.toHaveBeenCalled();
    });

    it('waits for a slow traversal rather than taking its late popstate for the person going back', async () => {
        vi.useFakeTimers();
        try {
            const history = fakeHistory();
            const go = history.go.bind(history);
            let asked = 0;
            // A loaded phone: the traversal lands two and a half seconds after it was asked for.
            history.go = (delta: number) => {
                asked += 1;
                setTimeout(() => go(delta), 2_500);
            };
            const onBack = vi.fn();
            const { rerender } = renderHook((props: { depth: number }) => usePhoneNavHistory({ enabled: true, depth: props.depth, onBack, history }), {
                initialProps: { depth: 2 }
            });
            rerender({ depth: 1 });
            await act(async () => {
                await vi.advanceTimersByTimeAsync(8_000);
            });
            expect(asked).toBe(1);
            expect(navHistoryDepth(history.state)).toBe(1);
            expect(onBack).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('wraps the window’s own history once', async () => {
        const onBack = vi.fn();
        const go = vi.spyOn(window.history, 'go');
        const { rerender } = renderHook((props: { depth: number; tick: number }) => usePhoneNavHistory({ enabled: true, depth: props.depth, onBack }), {
            initialProps: { depth: 2, tick: 0 }
        });
        rerender({ depth: 1, tick: 1 });
        rerender({ depth: 1, tick: 2 });
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 50));
        });
        expect(go).toHaveBeenCalledTimes(1);
        expect(onBack).not.toHaveBeenCalled();
        go.mockRestore();
    });
});
