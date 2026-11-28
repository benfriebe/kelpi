import { describe, expect, it } from 'vitest';

import { FRAME_FOCUS_POLL_MS, watchDocumentFocus, type FocusDocumentLike, type FocusWindowLike } from './window-focus';

/** A window and document whose focus the test moves by hand, with timers it runs by hand. */
function fixture(initiallyFocused = true) {
    const listeners = new Map<string, Set<() => void>>();
    const on = (type: string, listener: () => void): void => {
        const set = listeners.get(type) ?? new Set();
        set.add(listener);
        listeners.set(type, set);
    };
    const off = (type: string, listener: () => void): void => {
        listeners.get(type)?.delete(listener);
    };
    const fire = (type: string): void => {
        for (const listener of [...(listeners.get(type) ?? [])]) listener();
    };
    let focused = initiallyFocused;
    const win: FocusWindowLike = { addEventListener: on, removeEventListener: off };
    const doc: FocusDocumentLike = { hasFocus: () => focused, addEventListener: on, removeEventListener: off };

    let nextHandle = 0;
    const timeouts = new Map<number, () => void>();
    const intervals = new Map<number, { callback: () => void; ms: number }>();
    const reports: boolean[] = [];
    const dispose = watchDocumentFocus(win, doc, (value) => reports.push(value), {
        setTimeout: (callback) => {
            nextHandle += 1;
            timeouts.set(nextHandle, callback);
            return nextHandle;
        },
        clearTimeout: (handle) => timeouts.delete(handle as number),
        setInterval: (callback, ms) => {
            nextHandle += 1;
            intervals.set(nextHandle, { callback, ms });
            return nextHandle;
        },
        clearInterval: (handle) => intervals.delete(handle as number)
    });
    return {
        reports,
        dispose,
        listenerCount: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
        intervals,
        setFocused(value: boolean) {
            focused = value;
        },
        fire,
        runTimeouts() {
            const pending = [...timeouts.values()];
            timeouts.clear();
            for (const callback of pending) callback();
        },
        tick() {
            for (const { callback } of [...intervals.values()]) callback();
        }
    };
}

describe('watchDocumentFocus (#472)', () => {
    it('reports the focus it starts with, then each focus and blur', () => {
        const f = fixture(false);
        expect(f.reports).toEqual([false]);
        f.setFocused(true);
        f.fire('focus');
        f.setFocused(false);
        f.fire('blur');
        // Read back one task later, once the next focus owner has settled.
        expect(f.reports).toEqual([false, true]);
        f.runTimeouts();
        expect(f.reports).toEqual([false, true, false]);
        expect(f.intervals.size).toBe(0);
    });

    it('counts focus that moved into one of the page\'s frames as focused, and polls until the user leaves', () => {
        const f = fixture(true);
        // A click into a plugin view's iframe: the page blurs, but hasFocus() stays true.
        f.fire('blur');
        f.runTimeouts();
        expect(f.reports).toEqual([true, true]);
        expect([...f.intervals.values()].map((entry) => entry.ms)).toEqual([FRAME_FOCUS_POLL_MS]);

        f.tick();
        expect(f.reports).toEqual([true, true]);
        // The user switches apps from inside the frame: the page hears nothing, the poll notices.
        f.setFocused(false);
        f.tick();
        expect(f.reports).toEqual([true, true, false]);
        expect(f.intervals.size).toBe(0);
    });

    it('stops polling when the page\'s own focus comes back', () => {
        const f = fixture(true);
        f.fire('blur');
        f.runTimeouts();
        expect(f.intervals.size).toBe(1);
        f.fire('focus');
        expect(f.intervals.size).toBe(0);
        expect(f.reports.at(-1)).toBe(true);
    });

    it('reads focus back on a visibility change', () => {
        const f = fixture(true);
        f.setFocused(false);
        f.fire('visibilitychange');
        expect(f.reports).toEqual([true, false]);
    });

    it('takes every listener and timer down on dispose', () => {
        const f = fixture(true);
        f.fire('blur');
        f.runTimeouts();
        f.fire('blur');
        f.dispose();
        expect(f.listenerCount()).toBe(0);
        expect(f.intervals.size).toBe(0);
        f.runTimeouts();
        expect(f.reports).toEqual([true, true]);
    });
});
