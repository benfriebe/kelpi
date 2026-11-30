/**
 * The composer's sent-message history: what a pane was last sent from this phone, and the ↑ walk
 * back through it.
 *
 * Pure on purpose. The rules are small but easy to get wrong in a component (which entry ↑ lands
 * on, when ↑ is allowed to replace what is in the field), and every one of them is a rule about
 * text the person typed, so it is pinned by unit tests rather than by rendering.
 *
 * The one rule that matters most: **↑ never replaces text the person typed.** It recalls into an
 * empty field, or over an entry it recalled itself and that has not been edited since. Anything
 * else is a draft, and a draft is never lost (DESIGN.md 3.4, research/agent-clients.md 3.4 item 8).
 */

/** How many sent messages each pane keeps (DESIGN.md 3.4, "Drafts and history"). */
export const HISTORY_LIMIT = 20;

/**
 * The history after `text` was sent: newest last, at most `limit` entries. Sending the same text
 * twice in a row keeps one entry, the way a shell's `ignoredups` does, so ↑ does not step through
 * a run of identical retries. Blank text is not history.
 */
export function pushSent(history: readonly string[], text: string, limit = HISTORY_LIMIT): readonly string[] {
    if (text.trim() === '') return history;
    const next = history[history.length - 1] === text ? [...history] : [...history, text];
    return next.length > limit ? next.slice(next.length - limit) : next;
}

/**
 * Where a recall walk stands: the index of the entry on screen, or null when the field holds the
 * person's own text (nothing recalled).
 */
export type RecallCursor = number | null;

export interface RecallStep {
    readonly cursor: RecallCursor;
    /** The field's new text. */
    readonly text: string;
}

/**
 * Whether ↑ may act on the field as it stands: the field is empty, or it still shows exactly the
 * entry the walk put there. A field with anything else in it is a draft, and ↑ leaves it alone.
 */
export function canRecall(value: string, history: readonly string[], cursor: RecallCursor): boolean {
    if (history.length === 0) return false;
    if (value === '') return true;
    return cursor !== null && history[cursor] === value;
}

/**
 * One step of the walk. `older` from nothing recalled lands on the newest entry, and stops at the
 * oldest; `newer` past the newest entry ends the walk with an empty field (which is where it began,
 * because a walk can only start from an empty field). Null when the step goes nowhere, so the
 * caller leaves the field alone.
 */
export function recallStep(history: readonly string[], cursor: RecallCursor, direction: 'older' | 'newer'): RecallStep | null {
    if (history.length === 0) return null;
    if (direction === 'older') {
        const next = cursor === null ? history.length - 1 : cursor - 1;
        if (next < 0) return null;
        return { cursor: next, text: history[next] ?? '' };
    }
    if (cursor === null) return null;
    const next = cursor + 1;
    if (next >= history.length) return { cursor: null, text: '' };
    return { cursor: next, text: history[next] ?? '' };
}
