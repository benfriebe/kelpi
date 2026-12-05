/**
 * Which rows the list keeps mounted (§5.7), as a pure function of the rows and two remembered
 * keys, so the long-list rules are tested without a browser.
 *
 * §5.7 asks for no list library: windows are small, finished turns are one fold row each, and
 * every row is `content-visibility: auto`, so a long session is a few hundred DOM rows that cost
 * no layout off screen. What is left is a bound on how many rows are MOUNTED at all, for the
 * session that runs for hours:
 *
 *   - the list opens on its newest `initial` rows;
 *   - reaching the top mounts `page` more above (and the list keeps the reader's place);
 *   - never more than `max` at once: past it, the end away from the reader is dropped, the oldest
 *     when new rows arrive at the bottom, the newest when the reader pages far back (and a row at
 *     the bottom offers them again).
 *
 * The window is remembered by row KEYS, not indices, so a fold opening above, a page of older
 * items arriving or a tool's result landing moves no row out of the window by accident.
 */

export interface MountLimits {
    readonly initial: number;
    readonly page: number;
    readonly max: number;
}

/** §5.7: "Over 1,000 items mounted, the oldest windows are dropped". */
export const MOUNT_LIMITS: MountLimits = { initial: 200, page: 200, max: 1000 };

export interface MountState {
    /** The first mounted row, once the reader has paged back; null: count from the end. */
    readonly top: string | null;
    /** The last mounted row, once paging back dropped the newest; null: through the end. */
    readonly bottom: string | null;
}

export const INITIAL_MOUNT: MountState = { top: null, bottom: null };

export interface MountRange {
    readonly start: number;
    /** Exclusive. */
    readonly end: number;
}

function indexOfKey(keys: readonly string[], key: string | null): number {
    return key === null ? -1 : keys.indexOf(key);
}

export function mountRange(keys: readonly string[], state: MountState, limits: MountLimits = MOUNT_LIMITS): MountRange {
    const length = keys.length;
    const bottomIndex = indexOfKey(keys, state.bottom);
    const end = bottomIndex < 0 ? length : bottomIndex + 1;
    const topIndex = indexOfKey(keys, state.top);
    let start = topIndex < 0 || topIndex >= end ? Math.max(0, end - limits.initial) : topIndex;
    start = Math.max(start, end - limits.max, 0);
    return { start, end };
}

/** The reader reached the top: `page` more rows above, the newest dropped past `max`. */
export function pageEarlier(keys: readonly string[], state: MountState, limits: MountLimits = MOUNT_LIMITS): MountState {
    const range = mountRange(keys, state, limits);
    if (range.start === 0) return state;
    const start = Math.max(0, range.start - limits.page);
    const end = Math.min(range.end, start + limits.max);
    return { top: keys[start] ?? null, bottom: end >= keys.length ? null : (keys[end - 1] ?? null) };
}

/** The reader reached the bottom of a window that dropped the newest: `page` more below. */
export function pageLater(keys: readonly string[], state: MountState, limits: MountLimits = MOUNT_LIMITS): MountState {
    const range = mountRange(keys, state, limits);
    if (range.end >= keys.length) return { top: state.top, bottom: null };
    const end = Math.min(keys.length, range.end + limits.page);
    const start = Math.max(range.start, end - limits.max);
    return { top: keys[start] ?? null, bottom: end >= keys.length ? null : (keys[end - 1] ?? null) };
}

/**
 * A window around row `index` (Find in Chat, T8): the row with half a first window either side, so
 * a match far back is mounted without mounting everything between it and the end.
 */
export function mountAround(keys: readonly string[], index: number, limits: MountLimits = MOUNT_LIMITS): MountState {
    const half = Math.floor(limits.initial / 2);
    const start = Math.max(0, index - half);
    const end = Math.min(keys.length, Math.max(index + half, start + limits.initial));
    return { top: keys[start] ?? null, bottom: end >= keys.length ? null : (keys[end - 1] ?? null) };
}
