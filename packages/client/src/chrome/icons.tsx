/**
 * Chrome glyphs.
 *
 * Two kinds live here and they are deliberately different mechanisms:
 *
 *   1. **Structural chrome icons** (magnifier, chevron, ×, folder …) are hand-rolled inline
 *      SVG — no icon dependency may be added to the client, and these need to scale and take
 *      `currentColor`.
 *   2. **`IconRef` tokens** (workspace / group icons) round-trip through the daemon as opaque
 *      SF Symbol names (PLAN.md: "SF Symbol icon names round-trip as opaque tokens; client
 *      maps known ones, falls back to a generic glyph"). `ICON_TOKEN_GLYPHS` is that map: the
 *      curated set shell-ui.md §5.6 offers in "Change Icon ▸ Symbol", each rendered as a
 *      monochrome text glyph so it can be TINTED the workspace/group color the way the SF
 *      symbol is. `emoji` icons render as themselves (native colors, never tinted).
 */

import { normalizeIconEmoji } from '@kelpi/core/codec';
import type { IconRef } from '@kelpi/daemon/store';
import type { ReactElement } from 'react';

// ── structural chrome icons ─────────────────────────────────────────────────────────

export type ChromeIconName =
    | 'search'
    | 'clear'
    // A plain ×, for closing a workspace tab (`clear` is the search field's circled one).
    | 'close'
    // An agent's tab (workspace-feature.md §12): the diamond the pane header's agent pill wears.
    | 'agent'
    | 'chevron-right'
    | 'chevron-down'
    | 'folder'
    | 'plus'
    | 'branch'
    | 'sidebar'
    // The `sidebar` rectangle mirrored about its own centre line: the divider falls on the
    // RIGHT, so the inspector toggle at the trailing edge reads as the sidebar toggle's twin.
    | 'sidebar-right'
    | 'layout'
    | 'broadcast'
    | 'terminal'
    | 'stack'
    | 'document'
    | 'note'
    | 'plusminus'
    // #324: a csv pane.
    | 'table'
    // An image pane.
    | 'image'
    | 'globe'
    | 'bolt'
    | 'ellipsis'
    | 'gear'
    // The phone's "scan a pairing code": a viewfinder's four corners round a code's square.
    | 'scan'
    // A muted workspace (agent-lifecycle §7.6): the SF `bell.slash` at this grid.
    | 'bell-slash'
    // A workspace's pull request (workspace-feature.md §11), one drawing per state so the state
    // never rests on colour alone: GitHub's open, draft, merged and closed marks at this grid.
    | 'pull-request'
    | 'pull-request-draft'
    | 'pull-request-merged'
    | 'pull-request-closed'
    // Running services (docs/running-services.md): a plug, the way an editor's ports view marks them.
    | 'plug'
    /** docs/running-services.md §7: services left running after their worktree went. */
    | 'warning'
    /** docs/running-services.md §6: stop a service, the media "stop" square. */
    | 'stop'
    // The title bar's update pill (`TopBar`'s `update` prop): an offer, a download, a restart.
    | 'arrow-up'
    | 'progress'
    | 'restart'
    // The six status-bar metric glyphs — `SystemStatKind.systemImage`'s SF Symbols (`cpu`,
    // `memorychip`, `gauge.with.dots.needle.33percent`, `network`,
    // `externaldrive.badge.timemachine`, `internaldrive`) redrawn at this file's 12×12 grid.
    | 'cpu'
    | 'memory'
    | 'gauge'
    | 'network'
    | 'diskio'
    | 'drive';

const PATHS: Record<ChromeIconName, ReactElement> = {
    search: (
        <>
            <circle cx="5.2" cy="5.2" r="3.4" />
            <path d="M7.8 7.8 10.4 10.4" />
        </>
    ),
    close: <path d="M3.4 3.4l5.2 5.2M8.6 3.4l-5.2 5.2" />,
    agent: <path d="M6 1.6 10.4 6 6 10.4 1.6 6z" />,
    clear: (
        <>
            <circle cx="6" cy="6" r="4.4" />
            <path d="M4.4 4.4 7.6 7.6M7.6 4.4 4.4 7.6" />
        </>
    ),
    'chevron-right': <path d="M4.8 2.6 8.2 6l-3.4 3.4" />,
    'chevron-down': <path d="M2.6 4.8 6 8.2l3.4-3.4" />,
    folder: <path d="M1.6 3.4h3.2l1 1.4h4.6v5.4H1.6z" />,
    plus: <path d="M6 2.4v7.2M2.4 6h7.2" />,
    branch: (
        <>
            <circle cx="3.6" cy="3" r="1.3" />
            <circle cx="3.6" cy="9" r="1.3" />
            <circle cx="8.6" cy="4.4" r="1.3" />
            <path d="M3.6 4.3v3.4M4.9 3.6h1.4c1.2 0 1.9.4 1.9 1.4v.6" />
        </>
    ),
    sidebar: (
        <>
            <rect x="1.6" y="2.2" width="8.8" height="7.6" rx="1.2" />
            <path d="M4.6 2.2v7.6" />
        </>
    ),
    // `4.6` reflected through the 12-unit grid's centre (`12 - 4.6`), so the two glyphs are
    // the same drawing seen from opposite ends of the bar rather than two similar ones.
    'sidebar-right': (
        <>
            <rect x="1.6" y="2.2" width="8.8" height="7.6" rx="1.2" />
            <path d="M7.4 2.2v7.6" />
        </>
    ),
    layout: (
        <>
            <rect x="1.6" y="2.2" width="8.8" height="7.6" rx="1.2" />
            <path d="M6 2.2v7.6M6 6h4.4" />
        </>
    ),
    broadcast: (
        <>
            <circle cx="6" cy="6" r="1.3" />
            <path d="M3.4 3.4a3.7 3.7 0 0 0 0 5.2M8.6 3.4a3.7 3.7 0 0 1 0 5.2" />
        </>
    ),
    terminal: (
        <>
            <path d="M2.4 3.2 5 6l-2.6 2.8" />
            <path d="M6 8.8h3.6" />
        </>
    ),
    stack: (
        <>
            <rect x="1.8" y="4.4" width="8.4" height="5.4" rx="1" />
            <path d="M3.2 2.8h5.6" />
        </>
    ),
    document: (
        <>
            <path d="M3 1.6h4l2 2v6.8H3z" />
            <path d="M7 1.6v2h2" />
        </>
    ),
    note: (
        <>
            <rect x="2.4" y="2" width="7.2" height="8" rx="1" />
            <path d="M4 4.6h4M4 6.4h4M4 8.2h2" />
        </>
    ),
    plusminus: (
        <>
            <path d="M3 3.6h3M4.5 2.1v3" />
            <path d="M3 8.6h6" />
            <path d="M7 3.6h2" />
        </>
    ),
    table: (
        <>
            <rect x="1.8" y="2.2" width="8.4" height="7.6" rx="0.8" />
            <path d="M1.8 4.8h8.4M1.8 7.3h8.4M5 2.2v7.6" />
        </>
    ),
    image: (
        <>
            <rect x="1.8" y="2.2" width="8.4" height="7.6" rx="0.8" />
            <circle cx="4.4" cy="4.8" r="0.9" />
            <path d="M1.8 8.7l2.7-2.5 1.9 1.7 1.5-1.2 2.3 2" />
        </>
    ),
    globe: (
        <>
            <circle cx="6" cy="6" r="4.2" />
            <path d="M1.8 6h8.4M6 1.8c1.6 1.8 1.6 6.6 0 8.4-1.6-1.8-1.6-6.6 0-8.4z" />
        </>
    ),
    bolt: <path d="M6.6 1.8 3.2 6.6h2.4l-.6 3.6 3.6-4.8H6.2z" />,
    /** The row-actions affordance: three dots read as "more", where an ✕ reads as "delete". */
    ellipsis: (
        <>
            <circle cx="2.6" cy="6" r="0.85" fill="currentColor" stroke="none" />
            <circle cx="6" cy="6" r="0.85" fill="currentColor" stroke="none" />
            <circle cx="9.4" cy="6" r="0.85" fill="currentColor" stroke="none" />
        </>
    ),
    /** Settings: a hub with four spokes — legible at 12px where real cog teeth are mush. */
    gear: (
        <>
            <circle cx="6" cy="6" r="2" />
            <path d="M6 1.4v1.6M6 9v1.6M1.4 6h1.6M9 6h1.6M2.8 2.8l1.1 1.1M8.1 8.1l1.1 1.1M9.2 2.8 8.1 3.9M3.9 8.1 2.8 9.2" />
        </>
    ),
    /** `qrcode.viewfinder`: four corner brackets and the code they frame. */
    scan: (
        <>
            <path d="M1.6 4V2.4a.8.8 0 0 1 .8-.8H4M8 1.6h1.6a.8.8 0 0 1 .8.8V4M10.4 8v1.6a.8.8 0 0 1-.8.8H8M4 10.4H2.4a.8.8 0 0 1-.8-.8V8" />
            <rect x="4.2" y="4.2" width="3.6" height="3.6" rx="0.4" />
        </>
    ),
    /** `bell.slash`: a bell with its clapper, struck through corner to corner. */
    'bell-slash': (
        <>
            <path d="M3.2 8.2h5.6l-.8-1.1V5.3a2 2 0 0 0-4 0v1.8z" />
            <path d="M6 2.4v.9M5 9.4a1 1 0 0 0 2 0" />
            <path d="M2 2l8 8" />
        </>
    ),
    'pull-request': (
        <>
            <circle cx="3" cy="2.8" r="1.2" />
            <circle cx="3" cy="9.2" r="1.2" />
            <circle cx="9" cy="9.2" r="1.2" />
            <path d="M3 4v4M9 8V5.2c0-1-.6-1.6-1.6-1.6H5.4M6.6 2.4 5.4 3.6l1.2 1.2" />
        </>
    ),
    'pull-request-draft': (
        <>
            <circle cx="3" cy="2.8" r="1.2" />
            <circle cx="3" cy="9.2" r="1.2" />
            <circle cx="9" cy="9.2" r="1.2" />
            <path d="M3 4v4M9 6.4v.4M9 3.6v.4" />
        </>
    ),
    'pull-request-merged': (
        <>
            <circle cx="3" cy="2.8" r="1.2" />
            <circle cx="3" cy="9.2" r="1.2" />
            <circle cx="9" cy="6.4" r="1.2" />
            <path d="M3 4v4M3 4c0 1.5 1.1 2.4 2.6 2.4h2.2" />
        </>
    ),
    'pull-request-closed': (
        <>
            <circle cx="3" cy="2.8" r="1.2" />
            <circle cx="3" cy="9.2" r="1.2" />
            <circle cx="9" cy="9.2" r="1.2" />
            <path d="M3 4v4M9 6.6V8M7.8 2.4l2.4 2.4M10.2 2.4 7.8 4.8" />
        </>
    ),
    /** A die with pins — the SF `cpu` silhouette at 12px. */
    plug: (
        <>
            <path d="M4.6 1.6v2.2M7.4 1.6v2.2" />
            <path d="M3 3.8h6v2.1a2.4 2.4 0 0 1-2.4 2.4H5.4A2.4 2.4 0 0 1 3 5.9z" />
            <path d="M6 8.3v2.1" />
        </>
    ),
    warning: (
        <>
            <path d="M6 1.8 10.8 10H1.2z" />
            <path d="M6 5v2.2M6 8.6v.1" />
        </>
    ),
    stop: <rect x="2.75" y="2.75" width="6.5" height="6.5" rx="1.2" />,
    'arrow-up': <path d="M6 9.6V2.6M3 5.6 6 2.6l3 3" />,
    /** A quarter arc over a faint full ring: a download with no percentage to show. */
    progress: (
        <>
            <circle cx="6" cy="6" r="4" strokeOpacity="0.35" />
            <path d="M6 2a4 4 0 0 1 4 4" />
        </>
    ),
    restart: (
        <>
            <path d="M9.8 6.4A3.9 3.9 0 1 1 8.6 3" />
            <path d="M9 1.4v2.2H6.8" />
        </>
    ),
    cpu: (
        <>
            <rect x="3.2" y="3.2" width="5.6" height="5.6" rx="0.8" />
            <path d="M4.6 1.6v1.6M7.4 1.6v1.6M4.6 8.8v1.6M7.4 8.8v1.6M1.6 4.6h1.6M1.6 7.4h1.6M8.8 4.6h1.6M8.8 7.4h1.6" />
        </>
    ),
    /** `memorychip`: a chip body with contact legs down one side. */
    memory: (
        <>
            <rect x="2.2" y="3" width="7.6" height="6" rx="0.8" />
            <path d="M4.2 9v1.4M6 9v1.4M7.8 9v1.4M4.4 5h3.2v2H4.4z" />
        </>
    ),
    /** `gauge…`: a dial arc with a needle at roughly a third of travel. */
    gauge: (
        <>
            <path d="M1.9 8.4a4.6 4.6 0 1 1 8.2 0" />
            <path d="M6 8.2 4.1 5.4" />
        </>
    ),
    /** `network`: a globe with a latitude and a meridian. */
    network: (
        <>
            <circle cx="6" cy="6" r="4.2" />
            <path d="M1.8 6h8.4M6 1.8c1.7 1.9 1.7 6.5 0 8.4-1.7-1.9-1.7-6.5 0-8.4z" />
        </>
    ),
    /** `externaldrive…`: a drive body with a throughput arrow through it. */
    diskio: (
        <>
            <rect x="1.6" y="3.4" width="8.8" height="5.2" rx="1" />
            <path d="M3.2 6h3.4M5.4 4.8 6.8 6 5.4 7.2" />
            <circle cx="8.7" cy="6" r="0.7" fill="currentColor" stroke="none" />
        </>
    ),
    /** `internaldrive`: a platter enclosure with a spindle. */
    drive: (
        <>
            <rect x="1.6" y="2.6" width="8.8" height="6.8" rx="1.2" />
            <circle cx="6" cy="6" r="1.6" />
            <circle cx="6" cy="6" r="0.4" fill="currentColor" stroke="none" />
        </>
    )
};

export interface ChromeIconProps {
    readonly name: ChromeIconName;
    readonly size?: number | undefined;
    readonly className?: string | undefined;
    readonly title?: string | undefined;
    /**
     * §WS-036: draw the glyph SOLID rather than outlined — this port's stand-in for the SF
     * Symbols `.fill` variants the Swift group header switches to once a group has a colour.
     */
    readonly filled?: boolean | undefined;
    /**
     * L8: an SF Symbol carries a WEIGHT, and the stroke is this glyph set's stand-in for it.
     * 1.2 is the regular face; a caller asking for `.semibold` (`GroupHeaderRow.swift:87`'s
     * collapse chevron) passes a heavier one.
     */
    readonly strokeWidth?: number | undefined;
}

/** A 12×12-viewBox stroke glyph inheriting `currentColor`. */
export function ChromeIcon(props: ChromeIconProps): ReactElement {
    const size = props.size ?? 12;
    const filled = props.filled === true;
    return (
        <svg
            viewBox="0 0 12 12"
            width={size}
            height={size}
            fill={filled ? 'currentColor' : 'none'}
            stroke="currentColor"
            strokeWidth={props.strokeWidth ?? 1.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={props.className}
            aria-hidden={props.title === undefined ? true : undefined}
            role={props.title === undefined ? undefined : 'img'}
            data-icon={props.name}
            data-filled={filled ? 'true' : undefined}
        >
            {props.title === undefined ? null : <title>{props.title}</title>}
            {PATHS[props.name]}
        </svg>
    );
}

// ── IconRef tokens ──────────────────────────────────────────────────────────────────

/** The curated "Change Icon ▸ Symbol" set (§5.6) plus the palette's per-type symbols. */
export const ICON_TOKEN_GLYPHS: Readonly<Record<string, string>> = {
    folder: '❐',
    'folder.fill': '❐',
    tray: '▤',
    'tray.fill': '▤',
    archivebox: '▣',
    'archivebox.fill': '▣',
    star: '★',
    'star.fill': '★',
    flag: '⚑',
    'flag.fill': '⚑',
    pin: '⚲',
    'pin.fill': '⚲',
    bookmark: '❧',
    'bookmark.fill': '❧',
    hammer: '⚒',
    'hammer.fill': '⚒',
    'testtube.2': '⚗',
    terminal: '❯',
    'terminal.fill': '❯',
    shippingbox: '▩',
    'shippingbox.fill': '▩',
    book: '❑',
    'book.fill': '❑',
    sparkles: '✦',
    'rectangle.stack': '❏',
    'doc.text': '≡',
    'note.text': '✎',
    plusminus: '±',
    // #324: the palette's csv pane symbol.
    tablecells: '▦',
    // The palette's image pane symbol.
    photo: '▣',
    globe: '◍',
    gearshape: '⚙'
};

/** Every unmapped SF Symbol name renders as this (PLAN.md's "generic glyph"). */
export const GENERIC_ICON_GLYPH = '◆';

/**
 * The character an `IconRef` draws as. Emoji pass through unchanged; a `system:` token maps
 * through `ICON_TOKEN_GLYPHS`, and an unknown name (a newer app version wrote it, or the user
 * hand-edited the DB) degrades to the generic glyph rather than disappearing.
 */
export function iconGlyph(icon: IconRef | null | undefined): string | null {
    if (icon === null || icon === undefined) return null;
    if (icon.kind === 'emoji') return icon.grapheme;
    return ICON_TOKEN_GLYPHS[icon.name] ?? GENERIC_ICON_GLYPH;
}

/** True when the glyph is an SF-symbol stand-in and may be tinted (emoji must not be). */
export function iconIsTintable(icon: IconRef | null | undefined): boolean {
    return icon !== null && icon !== undefined && icon.kind === 'system';
}

// ── the "Change Icon" picker (§5.6) ─────────────────────────────────────────────────

export interface IconChoice {
    /** The SF Symbol token stored in the DB, kept verbatim so a legacy value round-trips. */
    readonly name: string;
    readonly label: string;
}

/**
 * §5.6's "Change Icon ▸ Symbol" list, in menu order. The TOKEN is what travels; which glyph a
 * client draws for it is `ICON_TOKEN_GLYPHS`'s business, and one it cannot draw falls back —
 * the same contract a value written by a newer app version gets.
 */
export const CURATED_SYMBOL_ICONS: readonly IconChoice[] = [
    { name: 'folder', label: 'Folder' },
    { name: 'tray', label: 'Tray' },
    { name: 'archivebox', label: 'Archive' },
    { name: 'star', label: 'Star' },
    { name: 'flag', label: 'Flag' },
    { name: 'pin', label: 'Pin' },
    { name: 'bookmark', label: 'Bookmark' },
    { name: 'hammer', label: 'Build' },
    { name: 'testtube.2', label: 'Tests' },
    { name: 'terminal', label: 'Terminal' },
    { name: 'shippingbox', label: 'Package' },
    { name: 'book', label: 'Docs' },
    { name: 'sparkles', label: 'AI' }
];

/** §5.6's "Change Icon ▸ Emoji" quick set. */
export const CURATED_EMOJI: readonly string[] = [
    '📁',
    '📂',
    '⭐',
    '🔥',
    '💼',
    '🎯',
    '🧪',
    '🐛',
    '📝',
    '🚀',
    '☁️',
    '🎨'
];

interface SegmenterCtor {
    new (locale?: string | undefined, options?: { granularity: string }): {
        segment(input: string): Iterable<unknown>;
    };
}

/**
 * The "Custom Emoji…" field's validation: exactly ONE grapheme cluster, so a ZWJ family or a
 * flag counts as one character and `ab` does not. `Intl.Segmenter` is the only thing that gets
 * this right — `[...value].length` splits an emoji into its code points — with a conservative
 * code-point fallback for a runtime that lacks it.
 */
export function isSingleGrapheme(value: string): boolean {
    if (value.length === 0) return false;
    const Segmenter = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
    if (Segmenter === undefined) return [...value].length === 1;
    return [...new Segmenter(undefined, { granularity: 'grapheme' }).segment(value)].length === 1;
}

/**
 * Trim, take the first grapheme cluster, and accept it only when it passes §WS-073's
 * accept/reject heuristic — the same `normalizeIconEmoji` the daemon re-runs on the verb
 * (§WS-074), so the field and the wire cannot disagree about what an icon is.
 *
 * `null` keeps Set Icon disabled. Before this it was "any single grapheme", which accepted
 * `a`, `7` and `-` as icons.
 */
export function normalizeEmojiInput(value: string): string | null {
    return normalizeIconEmoji(value);
}

/** The flat DB spelling the wire carries; `null` clears it (§5.6 "Reset to Letter"). */
export function formatIconToken(icon: IconRef | null): string | null {
    if (icon === null) return null;
    return icon.kind === 'emoji' ? `emoji:${icon.grapheme}` : `system:${icon.name}`;
}

/** First grapheme of a name, uppercased — the letter avatar (§5.3); empty name → `"?"`. */
export function avatarLetter(name: string): string {
    const trimmed = name.trim();
    if (trimmed.length === 0) return '?';
    const first = [...trimmed][0] ?? '?';
    return first.toUpperCase();
}
