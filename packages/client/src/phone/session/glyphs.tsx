/**
 * The few glyphs the composer and the Text view draw, on the phone's 24 px grid.
 *
 * Kept here rather than added to `phone/glyphs.tsx` because this directory is built beside the
 * shell rebuild (task A1 owns every existing file in `phone/`) and must not edit it. The paths are
 * the prototype's (Reply.dc.html, Running.dc.html); when both land these can fold into the shell's
 * set.
 */

import type { ReactElement } from 'react';

export type SessionGlyphName = 'send' | 'stop' | 'chevron-up' | 'chevron-down' | 'x' | 'search' | 'copy' | 'keyboard' | 'plus' | 'check' | 'retry' | 'alert';

const PATHS: Readonly<Record<SessionGlyphName, string>> = {
    send: 'M12 19V5M5 12l7-7 7 7',
    stop: 'M5 5h14v14H5z',
    'chevron-up': 'M6 15l6-6 6 6',
    'chevron-down': 'M6 9l6 6 6-6',
    x: 'M6 6l12 12M18 6L6 18',
    search: 'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14M16.5 16.5L20 20',
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
    // A keyboard: its body, two rows of keys and the space bar (device round 1's ⌨).
    keyboard: 'M3 6h18v12H3zM6.5 9.5h1M10 9.5h1M13.5 9.5h1M17 9.5h.5M6.5 12.5h1M10 12.5h1M13.5 12.5h1M17 12.5h.5M8 15.5h8',
    // Phase 2 attachments (CHAT-VIEW.md §5.5, mockup 07): the composer's +, and a chip's states.
    plus: 'M12 5v14M5 12h14',
    check: 'M5 12.5l4.5 4.5L19 7',
    retry: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
    alert: 'M12 4l9 16H3zM12 10v4M12 17h.01'
};

export function SessionGlyph(props: {
    readonly name: SessionGlyphName;
    readonly size?: number | undefined;
    readonly weight?: number | undefined;
    /** Drawn filled rather than stroked (the Stop square). */
    readonly filled?: boolean | undefined;
}): ReactElement {
    const size = props.size ?? 18;
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill={props.filled === true ? 'currentColor' : 'none'}
            stroke={props.filled === true ? 'none' : 'currentColor'}
            strokeWidth={props.weight ?? 2}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="shrink-0"
            data-glyph={props.name}
            aria-hidden
        >
            <path d={PATHS[props.name]} />
        </svg>
    );
}
