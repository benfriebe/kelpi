/**
 * The chat's colours and type, as mixes of the chrome tokens (`chrome/tokens.ts`) and the phone's
 * derived colours (`phone/style.ts`), never as the mockup's hex values.
 *
 * The mockups (`phase2/prototype/chat.css`) were drawn dark, over the shipped tokens. Each hex
 * there is written here as the mix that produces it over the dark preset, so the same components
 * follow the light preset (and a theme file) the way every other phone surface does: a text mix
 * toward the foreground turns light on a dark page and dark on a light one, and a wash mixed into
 * the background stays a wash on either. The comments name the mockup's value each one stands for.
 *
 * Type is relative to one size, `--kelpi-chat-text` (15 px, the agent's text), so the Chat text
 * size of §5.6 (A− and A+, T8) scales every part together. Thumb targets stay in pixels.
 */

import { tokens } from '../../chrome/tokens';
import { phoneStyle } from '../style';

function mix(color: string, percent: number, base: string): string {
    return `color-mix(in srgb, ${color} ${String(percent)}%, ${base})`;
}

const BG = tokens.windowBackground;
const FG = tokens.textPrimary;
const ERROR = phoneStyle.error;
const GREEN = tokens.statusRunning;
/** The code tile's violet: not a chrome token, so mixed toward the foreground for the glyph. */
const VIOLET = '#B79BE0';
const OCHRE = '#E3B26A';

/** The chat's base size: the agent's text, 15 px (§5.2). */
export const CHAT_TEXT_PX = 15;
export const CHAT_TEXT_VAR = '--kelpi-chat-text';

/** A font size in the chat's scale: `chatFont(13.5)` is 13.5 px at the default text size. */
export function chatFont(px: number): string {
    return `calc(var(${CHAT_TEXT_VAR}, ${String(CHAT_TEXT_PX)}px) * ${String(Math.round((px / CHAT_TEXT_PX) * 10000) / 10000)})`;
}

/** The terminal font, for commands, output, diffs and code. */
export const CHAT_MONO = 'var(--kelpi-font-mono, ui-monospace, "SF Mono", Menlo, monospace)';

/**
 * The terminal font with ligatures off, as the Text view has it (phone-ui.md, "The Text view"):
 * code is read character by character, and `<=` must read as the two characters it is.
 */
export const CHAT_MONO_STYLE = { fontFamily: CHAT_MONO, fontVariantLigatures: 'none' } as const;

export const chatStyle = {
    /** Your bubble: the accent mixed down (#24324A). */
    bubble: mix(tokens.accent, 28, BG),
    bubbleText: FG,
    /** The agent's prose (#E1E1E6). */
    text: mix(FG, 96, BG),
    /** A tool row's words (#C4C4CB) and the strong file or command in them. */
    rowText: mix(FG, 84, BG),
    rowStrong: FG,
    /** The fact on the right, a caption, a notice (#6A6A72). */
    dim: tokens.textTertiary,
    secondary: tokens.textSecondary,
    /** A fold's words (#8A8A92) and its bold part (#A4A4AC), and its rule (#1E1E25). */
    foldText: mix(FG, 58, BG),
    foldStrong: mix(FG, 70, BG),
    foldRule: mix(FG, 8, BG),
    /** The tile behind a row's glyph (#19191D). */
    tile: phoneStyle.well,
    tileGlyph: tokens.textSecondary,
    chevron: mix(FG, 32, BG),
    /** Failure: the tile, the row's words (#E9A9A3) and the error line (#C98A84). */
    error: ERROR,
    errorFill: phoneStyle.errorFill,
    errorText: mix(ERROR, 62, FG),
    errorLine: mix(ERROR, 72, tokens.textSecondary),
    /** Running: the green tile and its glyph. */
    running: GREEN,
    runningFill: phoneStyle.workingFill,
    runningHalo: phoneStyle.workingHalo,
    /** Waiting for you: the amber tile and card. */
    needsYou: phoneStyle.needsYou,
    needsYouFill: phoneStyle.needsYouFill,
    needsYouCard: phoneStyle.needsYouCard,
    needsYouBorder: phoneStyle.needsYouBorder,
    /** The amber card's inner block (#2A2519 border on #0B0B0E). */
    needsYouWellBorder: mix(phoneStyle.needsYou, 16, BG),
    /** Added and removed: the fact's words. */
    added: GREEN,
    removed: ERROR,
    /** Inline code's chip (#17171D on #26262E). */
    codeChip: mix(FG, 5, BG),
    codeChipBorder: mix(FG, 13, BG),
    /** A code block: its frame (#23232B), fill (#0F0F13), header rule (#1D1D24), text (#C9C9CF). */
    blockBorder: mix(FG, 12, BG),
    blockFill: mix(FG, 2, BG),
    blockRule: mix(FG, 8, BG),
    blockText: mix(FG, 86, BG),
    /** A diff: the hunk header (#6E7FA0 on #111522), gutter (#4E4E57), context (#B9B9C0). */
    hunkText: mix(tokens.accent, 62, tokens.textTertiary),
    hunkFill: mix(tokens.accent, 6, BG),
    gutter: mix(tokens.textTertiary, 75, BG),
    contextText: mix(FG, 80, BG),
    addWash: mix(GREEN, 12, 'transparent'),
    addText: mix(GREEN, 32, FG),
    // Mixed through the tertiary text first, so a light page gets a number it can read.
    addGutter: mix(mix(GREEN, 55, tokens.textTertiary), 75, BG),
    removeWash: mix(ERROR, 12, 'transparent'),
    removeText: mix(ERROR, 30, FG),
    removeGutter: mix(mix(ERROR, 55, tokens.textTertiary), 75, BG),
    /** A thumbnail's frame (#26262E) and the fill behind it while it loads (#15151A). */
    thumbBorder: mix(FG, 13, BG),
    thumbFill: mix(FG, 5, BG),
    /** File cards (#24242C on the card) and the new file's highlight (#3A4D6B on #141B27). */
    cardBorder: mix(FG, 12, BG),
    card: phoneStyle.card,
    cardNewBorder: mix(tokens.accent, 45, BG),
    cardNew: mix(tokens.accent, 8, BG),
    openPill: mix(FG, 9, BG),
    openPillBorder: mix(FG, 15, BG),
    /** The files-changed chips (#2A2A33 on #141418, #CFCFD5). */
    chipBorder: mix(FG, 15, BG),
    chipFill: mix(FG, 4, BG),
    chipText: mix(FG, 88, BG),
    /** The tiles of the file kinds: doc blue, table green, code violet, image ochre. */
    tiles: {
        doc: { fill: mix(tokens.accent, 15, BG), glyph: mix(tokens.accent, 78, FG) },
        table: { fill: mix(GREEN, 12, BG), glyph: mix(GREEN, 85, FG) },
        code: { fill: mix(VIOLET, 14, BG), glyph: mix(VIOLET, 80, FG) },
        image: { fill: mix(OCHRE, 14, BG), glyph: mix(OCHRE, 80, FG) }
    },
    accent: tokens.accent,
    /** The pulse's dot and its halo in the working row. */
    pulse: GREEN,
    /** "↓ 2 new" (§5.3): the accent, floating over the list. */
    pillFill: phoneStyle.accentFill,
    pillText: phoneStyle.onAccent,
    pillShadow: phoneStyle.shadow,
    /** A message still on its way from the dock (§5.4): the bubble, quieter. */
    sendingBubble: mix(tokens.accent, 18, BG),
    /**
     * Find in Chat (T8), as the Text view marks its matches: every occurrence washed with the
     * accent, the current one filled with it, and its row ringed.
     */
    findMark: mix(tokens.accent, 30, 'transparent'),
    findCurrent: phoneStyle.accentFill,
    findCurrentText: phoneStyle.onAccent,
    findRing: mix(tokens.accent, 70, BG),
    /** The strips under the chat (Find, Select text), as the Text view's: sunken, with a well per button. */
    barFill: phoneStyle.sunken,
    barButton: phoneStyle.well
} as const;

/**
 * The chat's own animations: the working dot's breath and a running row's spinner. Reduced
 * motion keeps the dot and the spinner's ring, still (§5.6).
 */
export const CHAT_MOTION_CSS = `
@keyframes kelpi-chat-pulse { from { opacity: 1; } to { opacity: 0.4; } }
@keyframes kelpi-chat-spin { to { transform: rotate(360deg); } }
.kelpi-chat-pulse { animation: kelpi-chat-pulse 1s ease-in-out infinite alternate; }
.kelpi-chat-spin { animation: kelpi-chat-spin 0.9s linear infinite; transform-origin: 50% 50%; }
@media (prefers-reduced-motion: reduce) {
  .kelpi-chat-pulse, .kelpi-chat-spin { animation: none; opacity: 1; }
}
`;
