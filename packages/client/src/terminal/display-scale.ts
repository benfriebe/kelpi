/**
 * The display's scale, and the one watcher that says when it changes.
 *
 * `window.devicePixelRatio` is the display's scale times the page zoom. It changes when the
 * window moves to a display of another scale: dragged across, or left on the built-in Retina
 * panel when a 1x external monitor is unplugged. The DOM follows by itself. A terminal's canvas
 * does not: its backing store was sized at the ratio its engine was built with, so after the move
 * the compositor stretches a 1x canvas over a 2x panel and every glyph is blurred until the pane
 * is rebuilt (a reload). `TerminalPane` subscribes here and hands the new ratio to its engine.
 *
 * One watcher serves every pane, armed while anything listens. It has two signals:
 *
 *   - `matchMedia('(resolution: Ndppx)')`, which stops matching when the ratio moves off N. It
 *     answers for ONE value, so it is re-armed at the new ratio every time the ratio changes.
 *   - a window `resize`, which a move between displays of different sizes also causes. It only
 *     compares numbers, so it costs nothing, and it covers a ratio change the query missed.
 */

type DisplayScaleListener = (scale: number) => void;

const listeners = new Set<DisplayScaleListener>();
/** The ratio listeners were last told about (or the one in force when the first subscribed). */
let known = 1;
let disarm: (() => void) | null = null;
let rearmQuery: (() => void) | null = null;

/** The display's scale, or 1 where there is no window or it reports nothing usable. */
export function currentDisplayScale(): number {
    const scale = (globalThis as { devicePixelRatio?: unknown }).devicePixelRatio;
    return typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : 1;
}

function check(): void {
    const scale = currentDisplayScale();
    if (scale === known) return;
    known = scale;
    rearmQuery?.();
    for (const listener of [...listeners]) {
        try {
            listener(scale);
        } catch {
            /* one bad listener must not strand the others */
        }
    }
}

function arm(): () => void {
    if (typeof window === 'undefined') return () => undefined;
    const view = window;
    let query: MediaQueryList | null = null;
    const unwatchQuery = (): void => {
        query?.removeEventListener('change', check);
        query = null;
    };
    rearmQuery = (): void => {
        unwatchQuery();
        if (typeof view.matchMedia !== 'function') return;
        const next = view.matchMedia(`(resolution: ${String(known)}dppx)`);
        // WebKit before Safari 14 has only `addListener`; the resize check still covers it there.
        if (typeof next.addEventListener !== 'function') return;
        query = next;
        query.addEventListener('change', check);
    };
    rearmQuery();
    view.addEventListener('resize', check);
    return () => {
        unwatchQuery();
        rearmQuery = null;
        view.removeEventListener('resize', check);
    };
}

/**
 * Calls `listener` with the new ratio whenever the display's scale changes, until the returned
 * function is called. Not called with the current ratio on subscribing: an engine built now
 * reads that itself.
 */
export function onDisplayScaleChange(listener: DisplayScaleListener): () => void {
    if (listeners.size === 0) {
        known = currentDisplayScale();
        disarm = arm();
    }
    listeners.add(listener);
    return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return;
        disarm?.();
        disarm = null;
    };
}

/** Test seam: drop every listener and the watcher. */
export function resetDisplayScaleForTests(): void {
    listeners.clear();
    disarm?.();
    disarm = null;
    known = 1;
}
