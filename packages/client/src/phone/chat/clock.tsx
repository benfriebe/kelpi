/**
 * The chat's live timers ("Running npm test · 12s", "Working · 2m"), on one shared second.
 *
 * A running row's time is the only thing in the chat that changes on its own, and only a few rows
 * are ever running. So the time is its own tiny component reading a clock through
 * `useSyncExternalStore`: each tick re-renders those few spans, never a row, never the list, and
 * the clock ticks only while at least one span is mounted. A test (or a screenshot) pins the time
 * by giving the list a fixed `now`.
 */

import { createContext, useContext, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';

import { formatDuration } from './format';

export interface ChatClock {
    readonly now: () => number;
    readonly subscribe: (listener: () => void) => () => void;
}

/** A clock that ticks once a second while anything listens. */
export function createTickingClock(intervalMs = 1000, read: () => number = Date.now): ChatClock {
    const listeners = new Set<() => void>();
    let timer: ReturnType<typeof setInterval> | null = null;
    let current = read();
    return {
        now: () => current,
        subscribe: (listener) => {
            listeners.add(listener);
            if (timer === null) {
                current = read();
                timer = setInterval(() => {
                    current = read();
                    for (const each of listeners) each();
                }, intervalMs);
            }
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0 && timer !== null) {
                    clearInterval(timer);
                    timer = null;
                }
            };
        }
    };
}

/** A clock that never moves: tests, the lab's screenshots. */
export function fixedClock(now: number): ChatClock {
    return { now: () => now, subscribe: () => () => undefined };
}

const DEFAULT_CLOCK = createTickingClock();
const ChatClockContext = createContext<ChatClock>(DEFAULT_CLOCK);

export function ChatClockProvider(props: { readonly clock: ChatClock; readonly children: ReactNode }): ReactElement {
    return <ChatClockContext.Provider value={props.clock}>{props.children}</ChatClockContext.Provider>;
}

export function useChatNow(): number {
    const clock = useContext(ChatClockContext);
    return useSyncExternalStore(clock.subscribe, clock.now, clock.now);
}

/** "12s", "2m", counting from `since`. */
export function LiveTime(props: { readonly since: number }): ReactElement {
    const now = useChatNow();
    const elapsed = Math.max(0, now - props.since);
    // A timer that has just started reads "0s", not "under 1s": it is counting, not a result.
    return <>{elapsed < 1000 ? '0s' : formatDuration(elapsed)}</>;
}
