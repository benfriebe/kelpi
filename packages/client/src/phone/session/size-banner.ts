/**
 * The wide-pane banner's rules (DESIGN.md 4.3 and principle 7, prototype Mirror.dc.html): when
 * another client owns the PTY size and the pane on screen is MIRRORING that client's grid with
 * columns or rows cut off at the phone's edge, the terminal says so and offers Fit to phone.
 *
 * The facts come from the pane's own renderer (`terminal/TerminalPane.tsx`, #166 and #178): its
 * registry handle's `mirrorClip()` is how many whole cells this box cuts off, and the pane root's
 * `data-terminal-mirror` attribute (terminal-surface.md §5.1, "DOM contract") is the grid it is
 * mirroring. Nothing here reads the daemon: the banner says exactly what the screen is hiding.
 *
 * Who owns the size is a client id only (the daemon's `size-control` broadcast carries no name),
 * so the banner says "another window".
 */

import type { TerminalMirrorClip } from '../../terminal';

export interface MirrorGrid {
    readonly cols: number;
    readonly rows: number;
}

/** `data-terminal-mirror`'s `<cols>x<rows>`, or null when absent or unreadable. */
export function parseMirrorGrid(value: string | null | undefined): MirrorGrid | null {
    const match = /^(\d+)x(\d+)$/.exec(value ?? '');
    if (match === null) return null;
    const cols = Number(match[1]);
    const rows = Number(match[2]);
    return cols > 0 && rows > 0 ? { cols, rows } : null;
}

function count(n: number, noun: string, total: number | null): string {
    const of = total === null ? '' : ` of ${String(total)}`;
    return `${String(n)}${of} ${noun}${(total ?? n) === 1 ? '' : 's'}`;
}

/**
 * "Sized for another window." then what is off screen: "112 of 160 columns are off to the
 * right.", "6 of 50 rows are off the bottom.", or "40 of 160 columns and 6 of 50 rows are off
 * screen."
 */
export function sizeBannerWords(clip: TerminalMirrorClip, grid: MirrorGrid | null): { readonly lead: string; readonly detail: string } {
    const lead = 'Sized for another window.';
    const cols = clip.cols > 0 ? count(clip.cols, 'column', grid?.cols ?? null) : null;
    const rows = clip.rows > 0 ? count(clip.rows, 'row', grid?.rows ?? null) : null;
    // "1 of 160 columns is", "112 of 160 columns are": the count is the subject.
    const verb = (n: number): string => (n === 1 ? 'is' : 'are');
    // Both axes in one short sentence: the banner is slim, and the counts are what matter.
    if (cols !== null && rows !== null) return { lead, detail: `${cols} and ${rows} are off screen.` };
    if (cols !== null) return { lead, detail: `${cols} ${verb(clip.cols)} off to the right.` };
    if (rows !== null) return { lead, detail: `${rows} ${verb(clip.rows)} off the bottom.` };
    return { lead, detail: '' };
}

/**
 * Whether the banner shows: something is clipped, and it was not dismissed at this clip or a
 * bigger one. A dismissal holds for the page's life, until the clip GROWS on either axis (a wider
 * owner window, a narrower phone): then it is news again.
 */
export function sizeBannerShows(clip: TerminalMirrorClip | null, dismissed: TerminalMirrorClip | undefined): boolean {
    if (clip === null || (clip.cols <= 0 && clip.rows <= 0)) return false;
    if (dismissed === undefined) return true;
    return clip.cols > dismissed.cols || clip.rows > dismissed.rows;
}

/** The horizontal scroll indicator's thumb, as fractions of its track; null when nothing scrolls. */
export function scrollThumb(box: { readonly scrollLeft: number; readonly scrollWidth: number; readonly clientWidth: number }): { readonly left: number; readonly width: number } | null {
    if (box.scrollWidth <= 0 || box.clientWidth <= 0 || box.scrollWidth <= box.clientWidth + 1) return null;
    const width = Math.max(0.08, Math.min(1, box.clientWidth / box.scrollWidth));
    const travel = box.scrollWidth - box.clientWidth;
    const at = Math.max(0, Math.min(1, box.scrollLeft / travel));
    return { left: at * (1 - width), width };
}

// ── dismissals, for the page's life ─────────────────────────────────────────────────────────────

const dismissals = new Map<string, TerminalMirrorClip>();

export function sizeBannerDismissed(key: string): TerminalMirrorClip | undefined {
    return dismissals.get(key);
}

export function dismissSizeBanner(key: string, clip: TerminalMirrorClip): void {
    dismissals.set(key, clip);
}

/** Test seam: forget every dismissal. */
export function resetSizeBannerDismissals(): void {
    dismissals.clear();
}
