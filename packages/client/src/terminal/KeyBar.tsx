/**
 * The phone key bar: the keys a software keyboard does not have (C1, docs/MOBILE-PLAN.md §4).
 *
 * **Owner-directed divergence from the shipped Swift app.** The shipped app is a Mac app; there
 * is no Swift phone UI, so nothing in this file has a parity reference and nothing in it can have
 * one. `chrome/form-factor.ts` says that once for the whole phone program; this is the terminal
 * layer's instance of it.
 *
 * ## ONE bar for the window (C9)
 *
 * This component is mounted once, by `terminal/PhoneKeyBar.tsx`, at the bottom of the content area
 * - and by nothing else. It used to be mounted by `TerminalPane`, inside the pane, which made it a
 * piece of one pane's box: the owner's phone drew it inside the active pane of a split rather than
 * across the bottom of the window (2026-09-08). Nothing in the file below changed for that. What
 * the host supplies is the pane the bar acts on: `sendKey`, `pasteText`, `showKeyboard`,
 * `hideKeyboard` and `captureRoot` all name the FOCUSED pane, re-aimed when the caret moves.
 *
 * ## Keys, not bytes
 *
 * Every key here is delivered as a synthesized `keydown` through `TerminalRenderer.dispatchKey`,
 * never as bytes on the PTY stream. That is the decision recorded in MOBILE-PLAN.md §7 ("Key bar
 * routing", 2026-09-03) and it is what makes a tapped key IDENTICAL to a physical one rather than
 * merely similar: application-cursor mode (DECCKM), the keypad mode (DECNKM), the kitty keyboard
 * protocol and bracketed paste are all decided downstream of the event, by the pane's
 * capture-phase interceptor and the engine's own WASM encoder, and none of them are re-implemented
 * here. Measured in `KeyBar.test.tsx` against the real engine: ArrowUp comes out `ESC [ A` in
 * normal mode and `ESC O A` under DECCKM without this file knowing either mode exists.
 *
 * ## Sticky modifiers reach the SOFTWARE keyboard's next key
 *
 * Ctrl and Alt latch, and the key they apply to is usually not one of ours - "Ctrl then C" means
 * tapping Ctrl here and then C on the phone's own keyboard. So while a modifier is armed the bar
 * intercepts the next `keydown` on the FOCUSED pane's ROOT, cancels it, and re-raises it through
 * `dispatchKey` with the modifier applied.
 *
 * The pane root is the binding point, not the terminal host, and that is load-bearing. The pane's
 * kitty interceptor is a CAPTURE-phase listener on `[data-terminal-host]` (§TERM-030) and the
 * engine's own listener is on the host too; the root is the host's parent, so a capture listener
 * there runs before both, whatever order the effects mounted in. The re-raised event then travels
 * the full path from the textarea up - kitty first, engine second - exactly as a physical Ctrl+C
 * does. Since C9 the root is the FOCUSED pane's rather than this bar's own pane's, and the two
 * effects below rebind when it changes: the bar is one per window and the caret is what it follows.
 *
 * Two bounded limits, recorded rather than papered over:
 *
 *   - the app's own key dispatcher is a WINDOW capture listener (`chrome/keys.ts`
 *     `installKeyDispatcher`), so it is still above this one: a key that is a Kelpi binding is
 *     consumed there and the latch is not spent on it. That is the right way round - a latched
 *     Ctrl must not turn a bound chord into terminal input;
 *   - only the `keydown` is re-raised. The engine registers no `keyup` listener at all, so the
 *     legacy path cannot tell; an application that asked for kitty's report-event-types would see
 *     the release without the modifier.
 *
 * ## …and on Android the next key is not a `keydown` at all
 *
 * Measured on the owner's phone (device round 2, 2026-09-03, Android + Chrome + a Gboard-class
 * keyboard, bytes read at the PTY through `stty -icanon -echo min 1; cat -v`): Esc, Tab, the
 * arrows, Home, End, `-`, `/` and `|` all arrived byte-exact, and two things did not.
 *
 *   - **Ctrl then the soft keyboard's `c` arrived as a plain `c`**, and Alt then `x` as a plain
 *     `x`. A soft keyboard's letter is not a `keydown` carrying that letter: Chrome raises
 *     `keydown` with `keyCode` 229, `key` `'Unidentified'` and an EMPTY `code`, and the letter
 *     itself arrives afterwards as `beforeinput` with `inputType` `'insertText'` and `data` `'c'`
 *     (the engine inserts it from there, `input-handler.ts` `handleBeforeInput`). The latch above
 *     listens on `keydown`, so it saw nothing it could modify and the letter went through plain.
 *   - **The soft keyboard's Enter never arrived** (no `^M` at the PTY), while Backspace did
 *     (`^?`) and typed text did. The engine maps keys by `event.code` through `KEY_MAP`
 *     (`input-handler.ts:389`); Android delivers Enter either as a `keydown` with `key` `'Enter'`
 *     and an empty `code`, or as `beforeinput` with `inputType` `'insertLineBreak'`. The first
 *     falls off the mapped path and then off the vendor fallback below it, which rescues only a
 *     single-scalar PRINTABLE (`:391-411`); the second is ignored, because `handleBeforeInput`
 *     forwards `insertText` and nothing else. Backspace survives for the complementary reason:
 *     the ONLY route in the engine that can emit `0x7f` is `KEY_MAP['Backspace']`, and the
 *     printables-only fallback could never have produced it, so Chrome must be delivering the
 *     soft keyboard's Backspace with a real `code` - which it does, because the engine's textarea
 *     is always empty and Chrome sends a genuine key event for a delete on an empty field rather
 *     than an IME edit. C2's `enterkeyhint="send"` on the textarea did not change any of it.
 *
 * So the bar handles the same keystroke in whichever of its two halves carries it, under the
 * phone form factor only (this component only mounts there):
 *
 *   - a `keydown` with an EMPTY `code` whose `key` is one of {@link NAMED_KEYS_WITHOUT_CODE} is
 *     cancelled and re-raised with the matching `code`, so the engine can map it;
 *   - a `beforeinput` of `insertText` with single-character `data`, while a modifier is latched,
 *     is cancelled and re-raised as the `keydown` that letter would have been, with the latch on
 *     it and the `code` for that character (the engine needs a `code`, and it needs `key` too,
 *     because the encoder takes the ctrl byte from the utf8);
 *   - a `beforeinput` of {@link LINE_BREAK_INPUT_TYPES} becomes Enter the same way.
 *
 * A key that arrives with a real `code` - every physical keyboard, on the phone as much as on a
 * desktop - is untouched by all of it and keeps the path it has today. So is an unmodified
 * single-scalar key with no `code`: the engine's own vendor fallback already rescues that one,
 * which is why plain typing on the phone worked before any of this.
 *
 * ## THE BAR NEVER FOCUSES ANYTHING
 *
 * Device round 3 (2026-09-04, same phone) found the previous cut of this file summoning the
 * software keyboard on EVERY tap, including right after the person had dismissed it: the bar was
 * unusable for driving vim, less, or a prompt with the keyboard down.
 *
 * The mechanism was the caret restore this file used to carry. A tap remembered
 * `document.activeElement` at pointer-down and called `held.focus()` afterwards if the platform
 * had moved focus to the button, which on a desktop is invisible bookkeeping and on Android is
 * the gesture that RAISES the keyboard: focusing an editable element is how a soft keyboard is
 * summoned, and `preventDefault()` on a pointer-down does not reliably keep focus on the textarea
 * for a touch tap. So the bar took the caret and then handed it back, and the keyboard came up.
 *
 * The rule now, and it is absolute: **nothing in the bar calls `focus()` except the keyboard
 * toggle, which exists because the person asked for the keyboard.** Everything else works whether
 * or not the caret is anywhere near the terminal:
 *
 *   - a key is dispatched AT the engine's textarea (`renderer.dispatchKey`, which resolves it
 *     through `engineKeyTarget` and never focuses it). The engine binds `keydown` on the
 *     CONTAINER, so an event dispatched at a blurred textarea still bubbles to it and is encoded
 *     exactly as it would be with the caret there; measured in `KeyBar.test.tsx` against the real
 *     engine with `document.activeElement === document.body`;
 *   - the keys are `tabIndex={-1}` and still cancel their own pointer-down, so a tap leaves the
 *     caret alone as far as a platform allows. **The design does not depend on that**, which is
 *     the whole point of the paragraph above: if Android moves focus to the button anyway, the
 *     keystroke still lands, and the keyboard is the person's to bring back;
 *   - `touch-action: manipulation` on each key, so a fast second tap is a second key and never a
 *     double-tap zoom.
 *
 * The keyboard key is therefore a TOGGLE rather than a one-way dismiss: it hides when a software
 * keyboard is on screen and shows when none is. Which one it is comes from C7's
 * `data-keyboard-viewport` on `<html>` - the keyboard as MEASURED, not as inferred from the caret
 * - with the caret kept as the fallback where nothing publishes that attribute. Device round 6 is
 * what moved it off the caret alone; the rule, both shapes that forced it and the two limits it
 * carries are at the state itself, below. Tapping the terminal still raises the keyboard through
 * the engine's own `touchend` handler
 * (`vendor/ghostty-web-patched/source/lib/terminal.ts:490-493`), which nothing here touches.
 *
 * C4's two transient surfaces keep their own rules: the fallback paste field focuses ITSELF when
 * it opens, because a field nobody can type into is not a paste affordance, and the Copy pill
 * only cancels its pointer-down like every other button here.
 *
 * ## B3: three zones, a set per pane kind, and gestures on the keys
 *
 * The phone UI rebuild (kelpi-docs `mobile-ui-rebuild/DESIGN.md` §4.1) replaced the one fifteen-key
 * scroller, which showed seven keys and broke the arrow cluster across its scroll edge (audit
 * finding 7), with the shape every one-row iOS terminal converged on:
 *
 *     [Esc][Ctrl] | middle: scrolls, chosen by the pane's kind | [←][↓][↑][→][⏎]
 *
 *   - **The ends never scroll.** Esc is the agent interrupt and the arrows plus Enter answer every
 *     agent menu with the software keyboard down, so all seven are always under a thumb. Enter is
 *     new: the old bar had none, so a highlighted choice could not be confirmed from the bar.
 *   - **The middle is chosen by the pane's kind** ({@link keyBarSetFor}): the daemon knows which
 *     panes run Claude Code or Codex, and an agent wants ⇧Tab, ⌃C, `/`, `@` and ⌃J where a shell
 *     wants Tab, `|`, `~` and ⌃R. Alt and Paste live in the middle; the keyboard toggle is its
 *     LAST key, in every set (see {@link KEYBOARD_TOGGLE_KEY} for why a key and not a swipe).
 *   - **Gestures add density without adding rows**, and every one of them is decided by this
 *     file's own pointer handling ({@link classifyKeyGesture}): an arrow repeats while held, a
 *     swipe up on a key sends the small symbol in its corner (or PgUp, PgDn, Home and End off the
 *     arrows), holding Enter sends ⌃J (a newline that does not submit), and holding Ctrl opens the
 *     Ctrl panel (⌃ combos, Paste, F1 to F12 and the agent's slash commands).
 *   - **Modifiers are one-shot, and a double tap locks them** ({@link MODIFIER_LOCK_WINDOW_MS}).
 *     A one-shot modifier is tinted and a locked one is filled. A lock is spent by nothing: it
 *     applies to every key, soft keyboard included, until it is tapped off.
 *
 * Activation moved from `click` to the pointer's release for every key that has a gesture, because
 * a release is where a tap, a swipe and the end of a hold are told apart. `click` still activates a
 * key that was never touched (a screen reader's double tap, an assistive switch), and the click a
 * browser raises after a touch it already handled is dropped ({@link KeyBar}'s `swallowClick`).
 * None of it changes the rule above: still no `focus()` anywhere but the keyboard toggle.
 *
 * ## Shift, the third sticky modifier, and a middle the person chooses
 *
 * The owner, 2026-12-05: "can we also add back tab to the bar, shift tab should be a modifier +
 * tab, but maybe we just build the customisable keybar". So:
 *
 *   - **⇧ latches like Ctrl and Alt** (one tap is one-shot, a double tap locks, a tap on a lit one
 *     releases it) and it is shown the same way. It applies only where a shifted key MEANS
 *     something ({@link shiftApplies}): Tab becomes back-tab (`ESC [ Z`), and the arrows, Home,
 *     End, PgUp, PgDn, Insert, Delete and F1 to F12 take the xterm modifier (`ESC [ 1 ; 2 A`,
 *     `ESC [ 5 ; 2 ~`). Enter is left alone unless the pane's application negotiated the kitty
 *     protocol, where Shift+Enter is a key of its own (`ESC [ 13 ; 2 u`); in the legacy encoding
 *     the engine would send `ESC [ 27 ; 2 ; 13 ~`, which no shell asked for. Esc and Backspace are
 *     left alone, and so is every printable key: a phone keyboard has its own ⇧ for letters, and
 *     a bar symbol is the character it shows. A one-shot ⇧ is still SPENT by such a key, as a
 *     one-shot Ctrl is by a key it cannot apply to: a latch left armed surprises the key after.
 *     Measured against the real engine in `KeyBar.test.tsx`, exactly as Ctrl and Alt are.
 *   - **Tab is back on every set by default**, and the Claude set's dedicated ⇧Tab key became Tab
 *     plus ⇧. A swipe up on Tab is still Shift+Tab in one gesture (the ⇧ in its corner).
 *   - **The middle is the person's** (`key-bar-layout.ts`, Settings ▸ Terminal on this phone ▸
 *     Key bar keys): per set, in their order, from {@link KEY_BAR_CATALOG}. The host passes it as
 *     {@link KeyBarProps.middleKeys}; the default is {@link KEY_BAR_MIDDLE_KEYS}. The ends are not
 *     part of it: Esc and Ctrl, the arrows and Enter stay where device rounds 1 to 3 put them.
 *
 * Isolated renderers (a plugin's terminal in a frame) are told about Ctrl and Alt only
 * ({@link InputModifiers}), which is the plugin SDK's `modifiers` action as it stands. The bar's
 * own keys carry ⇧ to them like any other modifier, through `dispatchKey`; their soft keyboard
 * spends it without applying it.
 */

import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type PointerEvent as ReactPointerEvent,
    type ReactElement,
    type RefObject
} from 'react';

import { linkCaption } from '../app/link-click';
import { readKeyboardViewportMode, watchKeyboardViewportMode } from '../chrome/keyboard-viewport';
import { tokens } from '../chrome/tokens';
import { onClipboardOffer } from '../state/clipboard';
import type { TerminalKeyInit } from './renderer';

/**
 * The touch target of everything ABOVE the bar, in CSS px: the Copy pill, the paste field and the
 * Ctrl panel's keys. 44 is Apple's HIG minimum, applied to both axes.
 *
 * The bar's own keys are drawn smaller (B3, {@link KEY_CAP_HEIGHT_PX}), and keep a thumb-sized
 * target another way: each key's button is the bar's full height, with the drawn cap centred in
 * it, so the target is 49 px tall whatever the cap is.
 */
export const KEY_BAR_KEY_SIZE_PX = 44;

/**
 * The bar's total height in CSS px, the 1 px hairline that separates it from the terminal included.
 * 50 is the prototype's (B3, `prototype/Keys.dc.html`): a 40 px key cap with room around it.
 *
 * Exported because it is the number the pane GRID shrinks by. The bar is in flow at the bottom of
 * the content area (MOBILE-PLAN.md §7, "Keyboard inset ownership", as C9 re-homed it), so the row
 * above it loses this many pixels, every pane in it loses its share through the ResizeObserver each
 * pane already has, and each PTY is told about it once, like any other resize. The software
 * keyboard's inset is applied to the same box, by the same component; the two compose there.
 */
export const KEY_BAR_HEIGHT_PX = 50;

/** The drawn key's height (B3): 40 px on the 50 px bar, as the prototype draws it. */
export const KEY_CAP_HEIGHT_PX = 40;

/**
 * The drawn key's minimum width by kind. The modifiers are the widest of the fixed keys because
 * they carry a word and a state; the four arrows are the narrowest because there are four of them
 * in a fixed cluster and each is one glyph; Enter (and raw mode's Done, which is drawn as a glyph
 * of Enter's width) sits between. `key` is a middle key's floor, which a one-glyph key (`/`, `@`)
 * is drawn at and a word grows past.
 *
 * Every pixel the fixed ends take is a pixel the scrolling middle does not have, so these are the
 * narrowest each kind can be and still be a key:
 *
 *   - B3 drew the prototype's 46, 34 and 40, which left the middle about one and a half keys of an
 *     agent's set at 393 pt; the integration took them to 40, 30 and 36.
 *   - Device round 1 then put **Done** after Enter in raw mode, as a 50 px word, and the middle of
 *     Claude Code's set was down to ONE key (65 px: ⇧Tab and the edge of ⌃C). The owner asked for
 *     "more room for the key bar's scrolling middle" (device round 3).
 *   - Device round 3: modifiers 36 (Esc and Ctrl are 24 and 25 px of text, with
 *     {@link KEY_CAP_PADDING_PX} either side), arrows 28 (the cluster's floor: four one-glyph keys
 *     a thumb still tells apart) {@link KEY_ARROW_GAP_PX} apart, Enter 34, Done a 34 px check
 *     glyph instead of the word, and {@link KEY_BAR_GAP_PX} of 3 rather than 4 everywhere else.
 *     In raw mode at 393 pt that is a 112 px middle: about two and a half of Claude Code's keys
 *     (⇧Tab, ⌃C and most of `/`) and about three of Codex's or a shell's. Out of raw mode, with no
 *     Done, about three and a half.
 *
 * A target is still the bar's full height (49 px), never under 44.
 */
export const KEY_CAP_WIDTH_PX = { modifier: 36, arrow: 28, enter: 34, key: 34 } as const;

/**
 * The text's side padding inside a drawn key that carries a word (an arrow and Enter are one
 * glyph, centred, and have none). Four is the least that still reads as a key around its word
 * (⇧Tab, PgUp, Paste) rather than a label on a fill: round 1's 8 made Claude Code's first key,
 * ⇧Tab, 56 px, and the pixels it gives back are what keeps the third key's edge on screen. A word
 * short enough to fit the kind's width ({@link KEY_CAP_WIDTH_PX}) is centred in it as before.
 */
export const KEY_CAP_PADDING_PX = 4;

/**
 * The right padding of a key whose word shares the key with a corner symbol: the symbol is 9 px
 * text 4 px in from the key's right edge, so 10 px keeps the word out of its column.
 */
export const KEY_CORNER_ROOM_PX = 10;

/**
 * The space between two keys, between the three zones, and between the bar's edge and its first
 * and last key (device round 3: was 4). Three is enough for a 9 px-radius key to read as its own
 * key, and the bar has ten of them on screen at once in raw mode, so the one pixel each is about a
 * fifth of a key more middle.
 */
export const KEY_BAR_GAP_PX = 3;

/**
 * …and between the four arrows, which are one cluster (DESIGN.md §4.1's `[←][↓][↑][→]`): 2 px,
 * which draws them as a group of their own beside Enter and gives the middle the 3 px a uniform
 * gap would have taken.
 */
export const KEY_ARROW_GAP_PX = 2;

/** The stable hook the audit and the sibling lanes query the bar by. */
export const KEY_BAR_ATTR = 'data-terminal-key-bar';

/** …and the one each key carries, e.g. `[data-terminal-key="ctrl"]`. */
export const KEY_ATTR = 'data-terminal-key';

/** B3: the scrolling middle, with the set it is showing (`claude`, `codex` or `shell`) as its value. */
export const KEY_MIDDLE_ATTR = 'data-terminal-key-middle';

/** B3: the Ctrl panel, and the attribute each of its keys carries (`[data-terminal-panel-key="f5"]`). */
export const KEY_PANEL_ATTR = 'data-terminal-key-panel';
export const KEY_PANEL_ITEM_ATTR = 'data-terminal-panel-key';

// ── B3: the gesture numbers ─────────────────────────────────────────────────────────
//
// Every one of these is a constant with a reason, for the reason `touch-scroll.ts` gives: a gesture
// threshold with no reason is a number somebody changes back.

/**
 * How far a finger may wander before a press stops being a HOLD (8 px, Chromium's and Android's own
 * touch slop, as `touch-scroll.ts`'s `TOUCH_SLOP_PX`). Past it the hold timer is cancelled, because
 * a finger on its way somewhere is not asking for a repeat or a panel.
 */
export const KEY_HOLD_SLOP_PX = 8;

/**
 * The shortest swipe, in CSS px. A release closer than this to where the finger went down is a TAP,
 * whichever way it wobbled; that is the "a tap must stay a tap" rule. 16 px is two touch slops: far
 * enough that no tap reaches it, short enough that a key 40 px tall can be swiped off its own face.
 */
export const KEY_SWIPE_MIN_PX = 16;

/**
 * How much more vertical than horizontal a swipe has to be. 1.5 is about 34 degrees either side of
 * straight up: a thumb's arc is not a ruler, and a diagonal that is mostly horizontal belongs to the
 * middle's horizontal scroll (which takes it before this file sees a release at all).
 */
export const KEY_SWIPE_RATIO = 1.5;

/** A hold: Ctrl opens its panel and Enter sends ⌃J after this long. Chromium's long press is 500 ms. */
export const KEY_HOLD_MS = 500;

/** Arrows repeat after this long (Termux and Blink both start at about 400 ms). */
export const KEY_REPEAT_DELAY_MS = 400;

/** …then every 80 ms, getting faster: {@link repeatIntervalMs}. */
export const KEY_REPEAT_INTERVAL_MS = 80;

/**
 * Two taps on the same modifier within this long LOCK it (Moshi's 400 ms). A second tap after it
 * releases a one-shot modifier instead, which is the cancel the bar has always had.
 */
export const MODIFIER_LOCK_WINDOW_MS = 400;

/**
 * The haptic tick, in ms, on platforms that have one (Android: `navigator.vibrate`). 8 ms is the
 * short end of a keyboard click; iOS exposes no vibration to a page at all, which is why every key
 * also has a drawn pressed state. It ticks when a key acts, never on touch-down (see `tick`).
 */
export const KEY_HAPTIC_MS = 8;

/**
 * The repeat interval after `n` repeats: 80 ms for the first eight (about two thirds of a second of
 * held arrow), 50 ms for the next twelve, then 30 ms. Steps rather than a curve so a person learns
 * two speeds, and a ceiling of about 33 keys a second, which a TUI repaints without falling behind.
 */
export function repeatIntervalMs(repeats: number): number {
    if (repeats < 8) return KEY_REPEAT_INTERVAL_MS;
    if (repeats < 20) return 50;
    return 30;
}

/**
 * What a released finger did on a key: a `tap`, a swipe `up`, or `none` (it went somewhere else,
 * which sends nothing). `dx`/`dy` are the release point minus the press point, in CSS px, screen
 * axes (up is negative).
 */
export function classifyKeyGesture(dx: number, dy: number): 'tap' | 'up' | 'none' {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return 'none';
    if (Math.hypot(dx, dy) < KEY_SWIPE_MIN_PX) return 'tap';
    if (dy <= -KEY_SWIPE_MIN_PX && Math.abs(dy) >= KEY_SWIPE_RATIO * Math.abs(dx)) return 'up';
    return 'none';
}

/** C4: the OSC 52 Copy pill, and the fallback paste field. Both sit ABOVE the bar. */
export const COPY_PILL_ATTR = 'data-terminal-copy-pill';
export const PASTE_FIELD_ATTR = 'data-terminal-paste-field';

/**
 * How long the Copy pill stays up before it takes itself away (C4).
 *
 * 15 s, raised from C4's 6 s by the owner's device round 4 (2026-09-07): the pill was missed on
 * the first try on a real phone. 6 s is a reasonable toast, and this is not a toast - it is the
 * only way to get the text a program sent with OSC 52 into the phone's clipboard, because a
 * browser will not write a clipboard without a gesture and the pane's own output is not one. So
 * the countdown is not "long enough to read", it is "long enough to notice, look down at the
 * bottom of the screen, and land a thumb on a 44 px target", and that is a different number:
 * around 5 s of it goes on noticing that anything appeared at all. The upper bound is that the
 * pill sits above the key bar and covers a row of terminal, so it cannot simply stay.
 */
export const COPY_PILL_TIMEOUT_MS = 15_000;

/**
 * Put `text` into the terminal the way the ENGINE's own paste does (C4).
 *
 * A synthesized `paste` ClipboardEvent on the engine's input, for the same reason C1's keys are
 * synthesized `keydown`s: it is the only way to be byte-identical rather than nearly right. The
 * vendored engine binds a `paste` listener on its own textarea
 * (`vendor/ghostty-web-patched/source/lib/terminal.ts:596-604`) which calls `Terminal.paste()`,
 * and THAT is where the bracketed-paste envelope is decided - `hasBracketedPaste()` off the live
 * WASM terminal, wrapping in `ESC [ 200 ~` / `ESC [ 201 ~` when DEC 2004 is set and sending the
 * text bare when it is not (`terminal.ts:724-741`). The listener also `stopPropagation()`s, so
 * the InputHandler's container-level paste path (which would send raw) never runs.
 *
 * Measured against the real engine in `KeyBar.test.tsx`: the same text comes out
 * `1b 5b 32 30 30 7e … 1b 5b 32 30 31 7e` under `ESC [ ? 2004 h` and bare without it.
 *
 * Two event shapes, because the constructor is not everywhere. Where `ClipboardEvent` and
 * `DataTransfer` exist (every browser this ships to) a real one is built. Where they do not
 * - jsdom, and any engine whose `ClipboardEvent` ignores the `clipboardData` init - a plain
 * `Event` carrying a `clipboardData` with the one method the engine calls stands in. Both reach
 * the same listener, which is what the fallback has to be judged on.
 */
export function dispatchPaste(target: HTMLElement | null, text: string): boolean {
    if (target === null || text === '') return false;
    const view = target.ownerDocument.defaultView;
    if (view === null) return false;
    let event: Event | null = null;
    try {
        if (typeof view.ClipboardEvent === 'function' && typeof view.DataTransfer === 'function') {
            const data = new view.DataTransfer();
            data.setData('text/plain', text);
            const real = new view.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
            // Some engines accept the init member and hand back a null `clipboardData` anyway;
            // an event the engine reads nothing off is worse than the stand-in below.
            if (real.clipboardData !== null) event = real;
        }
    } catch {
        // A constructor that refuses the init is the stand-in's case, not an error.
    }
    if (event === null) {
        event = new view.Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', {
            value: { getData: (): string => text }
        });
    }
    target.dispatchEvent(event);
    return true;
}

/** The three modifiers that latch (⇧ since the customisable bar, 2026-12-05). */
export type StickyModifier = 'ctrl' | 'alt' | 'shift';

/** Which modifiers are armed for the next key. */
export interface StickyModifiers {
    readonly ctrl: boolean;
    readonly alt: boolean;
    readonly shift: boolean;
}

/**
 * What an ISOLATED renderer is told is armed: Ctrl and Alt, the plugin SDK's `modifiers` action as
 * it stands (`plugin-sdk/terminal.d.ts`). See the header for what that means for ⇧.
 */
export interface InputModifiers {
    readonly ctrl: boolean;
    readonly alt: boolean;
}

/**
 * B3: one modifier's latch. `once` is armed for the next key and spent by it; `locked` (a double
 * tap) is armed for every key until it is tapped off.
 */
export type ModifierLatch = 'off' | 'once' | 'locked';

/** All three latches. {@link armedModifiers} is the boolean view everything downstream takes. */
export interface ModifierLatches {
    readonly ctrl: ModifierLatch;
    readonly alt: ModifierLatch;
    readonly shift: ModifierLatch;
}

const NO_LATCH: ModifierLatches = { ctrl: 'off', alt: 'off', shift: 'off' };

/** Which modifiers apply to the next key, whichever way they were armed. */
export function armedModifiers(latches: ModifierLatches): StickyModifiers {
    return { ctrl: latches.ctrl !== 'off', alt: latches.alt !== 'off', shift: latches.shift !== 'off' };
}

/** The part of {@link armedModifiers} an isolated renderer is told about (see {@link InputModifiers}). */
export function inputModifiers(latches: ModifierLatches): InputModifiers {
    return { ctrl: latches.ctrl !== 'off', alt: latches.alt !== 'off' };
}

/** What is left after a key spends the latches: a lock survives, a one-shot does not. */
export function spentLatches(latches: ModifierLatches): ModifierLatches {
    const keep = (latch: ModifierLatch): ModifierLatch => (latch === 'locked' ? 'locked' : 'off');
    return { ctrl: keep(latches.ctrl), alt: keep(latches.alt), shift: keep(latches.shift) };
}

/** Whether any latch is armed at all, one-shot or locked. */
function anyLatched(latches: ModifierLatches): boolean {
    return latches.ctrl !== 'off' || latches.alt !== 'off' || latches.shift !== 'off';
}

/**
 * The keys a latched ⇧ is applied to: the named keys whose shifted form is a different key
 * (measured in `KeyBar.test.tsx` against the real engine). Tab is back-tab; the arrows, Home and
 * End take `1;2`; PgUp, PgDn, Insert and Delete take `;2~`; F1 to F12 the same. Enter is not here:
 * see {@link shiftApplies}.
 */
export const SHIFTED_NAMED_KEYS: ReadonlySet<string> = new Set([
    'Tab',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Home',
    'End',
    'PageUp',
    'PageDown',
    'Insert',
    'Delete',
    ...Array.from({ length: 12 }, (_, index) => `F${String(index + 1)}`)
]);

/**
 * Whether a latched ⇧ applies to a key whose `KeyboardEvent.key` is `key`.
 *
 * The keys in {@link SHIFTED_NAMED_KEYS}, and Enter only while the pane's application has
 * negotiated the kitty keyboard protocol (`kitty`), where Shift+Enter is `ESC [ 13 ; 2 u`, a key an
 * agent can bind (a newline that does not submit). Without the protocol the engine encodes
 * Shift+Enter as xterm's `ESC [ 27 ; 2 ; 13 ~`, which nothing on the other end asked for, so Enter
 * stays Enter. Esc, Backspace and every printable key are never shifted by the latch.
 */
export function shiftApplies(key: string, kitty: boolean): boolean {
    if (key === 'Enter') return kitty;
    return SHIFTED_NAMED_KEYS.has(key);
}

/**
 * The next state of a modifier that was tapped: off becomes one-shot, a one-shot tapped again
 * within {@link MODIFIER_LOCK_WINDOW_MS} becomes locked, and anything else goes off. `sinceLastTap`
 * is the time since the previous tap on THIS modifier, or null when there was none.
 */
export function nextModifierLatch(current: ModifierLatch, sinceLastTap: number | null): ModifierLatch {
    if (current === 'off') return 'once';
    if (current === 'once' && sinceLastTap !== null && sinceLastTap <= MODIFIER_LOCK_WINDOW_MS) return 'locked';
    return 'off';
}

/**
 * Something a key sends INSTEAD of its own keystroke: on a swipe up (the small symbol in its corner,
 * or PgUp/PgDn/Home/End off an arrow) or on a hold (Enter's ⌃J).
 */
export interface KeyBarAlternate {
    /** What the key shows for it. A swipe alternate in `corner` is painted small in the key's corner. */
    readonly label: string;
    /** The accessible name of what it sends. */
    readonly name: string;
    readonly init: TerminalKeyInit;
}

/**
 * One key on the bar, or in the Ctrl panel.
 *
 * `init` is a `KeyboardEventInit` and not a byte string, for the reason in the header. `code` is
 * always present because the engine maps `KeyboardEvent.code` to a USB HID key: a named key with
 * no `code` never reaches the encoder at all.
 */
export interface KeyBarKey {
    readonly id: string;
    /** What is painted on the key. */
    readonly label: string;
    /** The accessible name, for the keys whose label is a glyph. */
    readonly name: string;
    readonly title: string;
    /** A key that SENDS something. Mutually exclusive with `modifier`, `action` and `text`. */
    readonly init?: TerminalKeyInit | undefined;
    /** A key that LATCHES. */
    readonly modifier?: StickyModifier | undefined;
    /** A key that does something to the bar or the pane rather than to the terminal. */
    readonly action?: 'paste' | 'toggleKeyboard' | undefined;
    /**
     * B3: a key that TYPES a word (the Ctrl panel's slash commands). Typed key by key, unmodified,
     * and never followed by Enter: the person may want to add an argument, and ⏎ is on the bar.
     */
    readonly text?: string | undefined;
    /** B3: what a swipe up sends instead. */
    readonly up?: KeyBarAlternate | undefined;
    /** B3: paint `up`'s label in the key's corner (the symbol keys; the arrows' are not drawn). */
    readonly corner?: boolean | undefined;
    /** B3: holding repeats the key (the arrows), or sends an alternate once (Enter's ⌃J). */
    readonly hold?: 'repeat' | KeyBarAlternate | undefined;
    /** B3: holding opens the Ctrl panel. */
    readonly panel?: boolean | undefined;
    /** B3: which of {@link KEY_CAP_WIDTH_PX} the drawn key is at least. */
    readonly width?: keyof typeof KEY_CAP_WIDTH_PX | undefined;
}

/**
 * The keyboard key's two faces (device rounds 3 and 6 - see the header).
 *
 * It is one button in one place, and what it does depends on whether a software keyboard is on
 * screen: with one up, tapping hides it; with none, tapping brings one back. The id stays
 * `hide-keyboard` because the audit step and the sibling lanes select on it and a rename would
 * break them for no gain in truth.
 */
export const KEYBOARD_TOGGLE_HIDE = {
    label: 'Hide',
    name: 'Hide keyboard',
    title: 'Hide the software keyboard; this key or a tap on the terminal brings it back'
} as const;

export const KEYBOARD_TOGGLE_SHOW = {
    label: 'Show',
    name: 'Show keyboard',
    title: 'Show the software keyboard; the bar works with it down'
} as const;

// ── B3: the keys ────────────────────────────────────────────────────────────────────

/** ⌃ and a letter: what a physical Ctrl+letter raises, so the encoder (and kitty) decide the bytes. */
function control(letter: string, title: string): KeyBarKey {
    const upper = letter.toUpperCase();
    return {
        id: `ctrl-${letter}`,
        label: `⌃${upper}`,
        name: `Control ${upper}`,
        title: `Control-${upper}: ${title}`,
        init: { key: letter, code: `Key${upper}`, ctrlKey: true }
    };
}

/** A printable character, with the physical key it comes from on a US layout (see `characterKey`). */
function character(id: string, label: string, name: string, code: string, shiftKey: boolean, up?: KeyBarAlternate): KeyBarKey {
    return {
        id,
        label,
        name,
        title: up === undefined ? name : `${name}; swipe up for ${up.name.toLowerCase()}`,
        init: { key: label, code, ...(shiftKey ? { shiftKey: true } : {}) },
        ...(up === undefined ? {} : { up, corner: true })
    };
}

function symbol(label: string, name: string, code: string, shiftKey: boolean): KeyBarAlternate {
    return { label, name, init: { key: label, code, ...(shiftKey ? { shiftKey: true } : {}) } };
}

const PAGE_UP: KeyBarAlternate = { label: 'PgUp', name: 'Page up', init: { key: 'PageUp', code: 'PageUp' } };
const PAGE_DOWN: KeyBarAlternate = { label: 'PgDn', name: 'Page down', init: { key: 'PageDown', code: 'PageDown' } };
const HOME: KeyBarAlternate = { label: 'Home', name: 'Home', init: { key: 'Home', code: 'Home' } };
const END: KeyBarAlternate = { label: 'End', name: 'End', init: { key: 'End', code: 'End' } };
const TAB: KeyBarAlternate = { label: 'Tab', name: 'Tab', init: { key: 'Tab', code: 'Tab' } };
const SHIFT_TAB: KeyBarAlternate = { label: '⇧', name: 'Shift-Tab', init: { key: 'Tab', code: 'Tab', shiftKey: true } };
/** Ctrl+J is a line feed: Claude Code and Codex both read it as "newline, do not submit". */
const NEWLINE: KeyBarAlternate = {
    label: '⌃J',
    name: 'Newline without submitting (Control-J)',
    init: { key: 'j', code: 'KeyJ', ctrlKey: true }
};

/**
 * Every key the bar can show, by id. The ids are the `data-terminal-key` values the audit and the
 * tests select on; the C1 ids kept their names when their keys moved.
 *
 * `|` carries `shiftKey: true` on `Backslash` because that IS the physical key: on a US layout the
 * bar character is Shift+Backslash, and synthesizing the modifier is what makes the tap the same
 * event the hardware raises. `-` and `/` are their own unshifted keys and carry no modifier. Every
 * symbol and its alternate follow the same rule (`@` is Shift+2, `&` is Shift+7, and so on).
 */
const KEY = {
    esc: { id: 'esc', label: 'Esc', name: 'Escape', title: 'Escape', init: { key: 'Escape', code: 'Escape' }, width: 'modifier' },
    ctrl: {
        id: 'ctrl',
        label: 'Ctrl',
        name: 'Control',
        title: 'Control, applied to the next key. Double tap to lock it; hold for more keys',
        modifier: 'ctrl',
        panel: true,
        width: 'modifier'
    },
    alt: {
        id: 'alt',
        label: 'Alt',
        name: 'Alt',
        title: 'Alt, applied to the next key. Double tap to lock it',
        modifier: 'alt',
        width: 'modifier'
    },
    /*
     * ⇧ (2026-12-05): a modifier like Ctrl and Alt, drawn as the glyph at a one-glyph key's floor
     * rather than at a modifier's width, because it shares the first screen with Tab and every
     * pixel there is a pixel of the next key. `shiftApplies` says which keys it reaches.
     */
    shift: {
        id: 'shift',
        label: '⇧',
        name: 'Shift',
        title: 'Shift, applied to the next key: Tab, the arrows, Home, End, PgUp, PgDn. Double tap to lock it',
        modifier: 'shift'
    },
    left: {
        id: 'left',
        label: '←',
        name: 'Left arrow',
        title: 'Left arrow; hold to repeat, swipe up for Home',
        init: { key: 'ArrowLeft', code: 'ArrowLeft' },
        up: HOME,
        hold: 'repeat',
        width: 'arrow'
    },
    down: {
        id: 'down',
        label: '↓',
        name: 'Down arrow',
        title: 'Down arrow; hold to repeat, swipe up for Page down',
        init: { key: 'ArrowDown', code: 'ArrowDown' },
        up: PAGE_DOWN,
        hold: 'repeat',
        width: 'arrow'
    },
    up: {
        id: 'up',
        label: '↑',
        name: 'Up arrow',
        title: 'Up arrow; hold to repeat, swipe up for Page up',
        init: { key: 'ArrowUp', code: 'ArrowUp' },
        up: PAGE_UP,
        hold: 'repeat',
        width: 'arrow'
    },
    right: {
        id: 'right',
        label: '→',
        name: 'Right arrow',
        title: 'Right arrow; hold to repeat, swipe up for End',
        init: { key: 'ArrowRight', code: 'ArrowRight' },
        up: END,
        hold: 'repeat',
        width: 'arrow'
    },
    enter: {
        id: 'enter',
        label: '⏎',
        name: 'Enter',
        title: 'Enter; hold for a newline that does not submit (Control-J)',
        init: { key: 'Enter', code: 'Enter' },
        hold: NEWLINE,
        width: 'enter'
    },
    tab: {
        id: 'tab',
        label: 'Tab',
        name: 'Tab',
        title: 'Tab; swipe up for Shift-Tab',
        init: { key: 'Tab', code: 'Tab' },
        up: SHIFT_TAB,
        corner: true
    },
    /*
     * The dedicated ⇧Tab key the Claude set led with until 2026-12-05, when it became Tab plus ⇧
     * (the owner's "shift tab should be a modifier + tab"). Kept in the catalog, so a person who
     * wants the one-tap key back can add it.
     */
    'shift-tab': {
        id: 'shift-tab',
        label: '⇧Tab',
        name: 'Shift-Tab',
        title: 'Shift-Tab (Claude Code: change the permission mode); swipe up for Tab',
        init: { key: 'Tab', code: 'Tab', shiftKey: true },
        up: TAB
    },
    home: { id: 'home', label: 'Home', name: 'Home', title: 'Home', init: HOME.init },
    end: { id: 'end', label: 'End', name: 'End', title: 'End', init: END.init },
    pgup: { id: 'pgup', label: 'PgUp', name: 'Page up', title: 'Page up', init: PAGE_UP.init },
    pgdn: { id: 'pgdn', label: 'PgDn', name: 'Page down', title: 'Page down', init: PAGE_DOWN.init },
    minus: character('minus', '-', 'Hyphen', 'Minus', false, symbol('_', 'Underscore', 'Minus', true)),
    slash: character('slash', '/', 'Slash', 'Slash', false, symbol('\\', 'Backslash', 'Backslash', false)),
    pipe: character('pipe', '|', 'Pipe', 'Backslash', true, symbol('&', 'Ampersand', 'Digit7', true)),
    tilde: character('tilde', '~', 'Tilde', 'Backquote', true, symbol('`', 'Backtick', 'Backquote', false)),
    backtick: character('backtick', '`', 'Backtick', 'Backquote', false, symbol('"', 'Double quote', 'Quote', true)),
    at: character('at', '@', 'At sign', 'Digit2', true, symbol('#', 'Hash', 'Digit3', true)),
    bang: character('bang', '!', 'Exclamation mark', 'Digit1', true, symbol('?', 'Question mark', 'Slash', true)),
    /*
     * The customisable bar's symbols (2026-12-05): every one a printable on the US layout, so each
     * is the event its physical key raises (`characterKey` names the same code and Shift). No
     * corner alternates: a person who wants both halves of a pair adds both.
     */
    underscore: character('underscore', '_', 'Underscore', 'Minus', true),
    colon: character('colon', ':', 'Colon', 'Semicolon', true),
    semicolon: character('semicolon', ';', 'Semicolon', 'Semicolon', false),
    quote: character('quote', "'", 'Single quote', 'Quote', false),
    'double-quote': character('double-quote', '"', 'Double quote', 'Quote', true),
    less: character('less', '<', 'Less than', 'Comma', true),
    greater: character('greater', '>', 'Greater than', 'Period', true),
    'bracket-left': character('bracket-left', '[', 'Left bracket', 'BracketLeft', false),
    'bracket-right': character('bracket-right', ']', 'Right bracket', 'BracketRight', false),
    'brace-left': character('brace-left', '{', 'Left brace', 'BracketLeft', true),
    'brace-right': character('brace-right', '}', 'Right brace', 'BracketRight', true),
    dollar: character('dollar', '$', 'Dollar sign', 'Digit4', true),
    ampersand: character('ampersand', '&', 'Ampersand', 'Digit7', true),
    asterisk: character('asterisk', '*', 'Asterisk', 'Digit8', true),
    hash: character('hash', '#', 'Hash', 'Digit3', true),
    backslash: character('backslash', '\\', 'Backslash', 'Backslash', false),
    equals: character('equals', '=', 'Equals sign', 'Equal', false),
    percent: character('percent', '%', 'Percent sign', 'Digit5', true),
    caret: character('caret', '^', 'Caret', 'Digit6', true),
    question: character('question', '?', 'Question mark', 'Slash', true),
    'ctrl-c': control('c', 'interrupt'),
    'ctrl-d': control('d', 'end of input'),
    'ctrl-g': control('g', 'open the prompt in an editor (Codex)'),
    'ctrl-j': control('j', 'newline without submitting'),
    'ctrl-l': control('l', 'clear the screen'),
    'ctrl-o': control('o', 'show the transcript'),
    'ctrl-r': control('r', 'search history'),
    'ctrl-z': control('z', 'suspend'),
    paste: { id: 'paste', label: 'Paste', name: 'Paste', title: 'Paste the clipboard into the terminal', action: 'paste' }
} as const satisfies Record<string, KeyBarKey>;

/**
 * The keyboard toggle, the middle's LAST key in every set.
 *
 * DESIGN.md left the choice open between this and a downward swipe on the bar. A key, because:
 *
 *   - it has TWO jobs and a swipe has one. With the keyboard down it is Show (device round 6), and
 *     a bar that shows with the keyboard down needs a way to bring it back that is not "tap the
 *     terminal", which in a mouse-reporting TUI is a click;
 *   - a swipe down on a bar that sits on the keyboard is a drag INTO the keyboard, which is the
 *     reason the research gives for alternates going up rather than down, and it would be the only
 *     downward gesture on the bar;
 *   - a key is visible, labelled and reachable by a screen reader, which a swipe is not.
 *
 * The cost is that it scrolls with the middle. It is the last key so it never pushes an agent's
 * keys off the first screen, and the middle's fade says there is more.
 */
export const KEYBOARD_TOGGLE_KEY: KeyBarKey = {
    id: 'hide-keyboard',
    label: KEYBOARD_TOGGLE_HIDE.label,
    name: KEYBOARD_TOGGLE_HIDE.name,
    title: KEYBOARD_TOGGLE_HIDE.title,
    action: 'toggleKeyboard'
};

/** The middle's key sets (B3): one per pane kind the daemon can name. */
export type KeyBarSet = 'claude' | 'codex' | 'shell';

/**
 * The set for a pane, from its `agentKind` (`claude`, `codex`, or null for a pane that runs no
 * agent). Anything else, including an agent kind this client has never heard of, is the shell set:
 * it is the general-purpose one, and an unknown agent is still a terminal.
 */
export function keyBarSetFor(agentKind: string | null | undefined): KeyBarSet {
    if (agentKind === 'claude') return 'claude';
    if (agentKind === 'codex') return 'codex';
    return 'shell';
}

/** The fixed left end: Esc (the agent interrupt) and Ctrl. */
export const KEY_BAR_LEFT_KEYS: readonly KeyBarKey[] = [KEY.esc, KEY.ctrl];

/** The fixed right end: the four arrows and Enter, which answer any menu with the keyboard down. */
export const KEY_BAR_RIGHT_KEYS: readonly KeyBarKey[] = [KEY.left, KEY.down, KEY.up, KEY.right, KEY.enter];

/**
 * The scrolling middle, per set, BY DEFAULT (DESIGN.md §4.1 as the B3 brief listed it, then the
 * customisable bar, 2026-12-05). A person can reorder, remove and add keys per set on their phone
 * (`key-bar-layout.ts`); these are what a phone that never did shows, and what Reset goes back to.
 *
 * The first screen is the rule. In raw mode at 393 pt the middle is 112 px (see
 * {@link KEY_CAP_WIDTH_PX}): Tab (39 px with the ⇧ in its corner) and two one-glyph keys at the
 * 34 px floor, about 2.9 keys. So every set opens on keys a phone keyboard cannot send at all, and
 * the symbols a keyboard has on its second page come after them:
 *
 *   - **Tab first in every set**, the owner's "add back tab", in the same place whichever pane
 *     is shown. A swipe up on it is Shift+Tab.
 *   - **Claude Code: Tab, ⇧, ⌃C.** The old first key, ⇧Tab (the permission-mode cycle), is now ⇧
 *     then Tab, or one swipe up on Tab; ⌃C keeps its place on the first screen. Then `/`, `@`,
 *     ⌃J, ⌃O, ⌃R, `!`, PgUp, PgDn as before.
 *   - **Codex: Tab, ⌃C, `/`.** ⇧ is left to the catalog here rather than pushing ⌃C to the
 *     first screen's faded edge: Codex's keys are its ⌃ combos. The rest is the set it was.
 *   - **Shell: Tab, ⇧, Alt.** Tab and its modifier together (zsh's and fish's reverse completion
 *     is Shift+Tab; ⇧ with an arrow, Home or End is a selection in an editor), then Alt, then the
 *     symbols and the control keys as before.
 *
 * Paste and then the keyboard toggle end every set. Alt is in the shell's; an agent's is in the
 * Ctrl panel.
 */
export const KEY_BAR_MIDDLE_KEYS: Readonly<Record<KeyBarSet, readonly KeyBarKey[]>> = {
    claude: [
        KEY.tab,
        KEY.shift,
        KEY['ctrl-c'],
        KEY.slash,
        KEY.at,
        KEY['ctrl-j'],
        KEY['ctrl-o'],
        KEY['ctrl-r'],
        KEY.bang,
        KEY.pgup,
        KEY.pgdn,
        KEY.paste,
        KEYBOARD_TOGGLE_KEY
    ],
    codex: [KEY.tab, KEY['ctrl-c'], KEY.slash, KEY.at, KEY['ctrl-j'], KEY['ctrl-g'], KEY['ctrl-o'], KEY['ctrl-r'], KEY.paste, KEYBOARD_TOGGLE_KEY],
    shell: [
        KEY.tab,
        KEY.shift,
        KEY.alt,
        KEY.pipe,
        KEY.slash,
        KEY.minus,
        KEY.tilde,
        KEY.backtick,
        KEY['ctrl-r'],
        KEY['ctrl-d'],
        KEY['ctrl-z'],
        KEY['ctrl-l'],
        KEY.home,
        KEY.end,
        KEY.pgup,
        KEY.pgdn,
        KEY.paste,
        KEYBOARD_TOGGLE_KEY
    ]
};

/** The sets in the order Settings shows them, with the names it shows. */
export const KEY_BAR_SETS: readonly KeyBarSet[] = ['claude', 'codex', 'shell'];
export const KEY_BAR_SET_LABEL: Readonly<Record<KeyBarSet, string>> = { claude: 'Claude Code', codex: 'Codex', shell: 'Shell' };

/** Every key on the bar for a set, left to right: the fixed ends around `middle` (the set's default). */
export function keyBarKeys(set: KeyBarSet, middle: readonly KeyBarKey[] = KEY_BAR_MIDDLE_KEYS[set]): readonly KeyBarKey[] {
    return [...KEY_BAR_LEFT_KEYS, ...middle, ...KEY_BAR_RIGHT_KEYS];
}

/** The shell set's bar, left to right: the bar a pane with no agent shows, and the default. */
export const KEY_BAR_KEYS: readonly KeyBarKey[] = keyBarKeys('shell');

// ── B3: the Ctrl panel ──────────────────────────────────────────────────────────────

/** The common ⌃ combos, in the order the brief lists them. */
export const KEY_PANEL_CONTROL_KEYS: readonly KeyBarKey[] = [
    KEY['ctrl-c'],
    KEY['ctrl-d'],
    KEY['ctrl-z'],
    KEY['ctrl-l'],
    KEY['ctrl-r'],
    control('a', 'start of line'),
    control('e', 'end of line'),
    control('k', 'delete to the end of the line'),
    control('u', 'delete to the start of the line'),
    control('w', 'delete the word before the cursor')
];

/** F1 to F12. */
export const KEY_PANEL_FUNCTION_KEYS: readonly KeyBarKey[] = Array.from({ length: 12 }, (_, index): KeyBarKey => {
    const name = `F${String(index + 1)}`;
    return { id: name.toLowerCase(), label: name, name, title: name, init: { key: name, code: name } };
});

/** Alt and Paste: Alt for the agent sets, whose middles have no room for it, and Paste for every set. */
export const KEY_PANEL_EXTRA_KEYS: readonly KeyBarKey[] = [KEY.alt, KEY.paste];

// ── the catalog: every key a middle can hold (the customisable bar, 2026-12-05) ──────

/** One heading of the catalog, as Settings' palette groups it. */
export interface KeyBarCatalogGroup {
    readonly id: string;
    readonly label: string;
    readonly keys: readonly KeyBarKey[];
}

const PANEL_CONTROL = new Map(KEY_PANEL_CONTROL_KEYS.map((key) => [key.id, key]));

function panelControl(id: string): KeyBarKey {
    const key = PANEL_CONTROL.get(id);
    if (key === undefined) throw new Error(`no panel key ${id}`);
    return key;
}

/**
 * Every key the bar knows that is not one of the fixed ends, grouped as the palette shows them.
 *
 * The ends are deliberately absent: Esc and Ctrl, the arrows and Enter are always on the bar, so a
 * stored layout that names one names a key it cannot place, and `key-bar-layout.ts` drops it like
 * any other unknown id. The Ctrl panel's slash commands are absent too: they are typed words, and
 * which ones exist depends on the agent.
 */
export const KEY_BAR_CATALOG_GROUPS: readonly KeyBarCatalogGroup[] = [
    { id: 'keys', label: 'Keys and modifiers', keys: [KEY.tab, KEY.shift, KEY.alt, KEY['shift-tab']] },
    {
        id: 'control',
        label: 'Control',
        keys: [
            KEY['ctrl-c'],
            KEY['ctrl-d'],
            KEY['ctrl-z'],
            KEY['ctrl-l'],
            KEY['ctrl-r'],
            panelControl('ctrl-a'),
            panelControl('ctrl-e'),
            panelControl('ctrl-k'),
            panelControl('ctrl-u'),
            panelControl('ctrl-w'),
            KEY['ctrl-j'],
            KEY['ctrl-o'],
            KEY['ctrl-g']
        ]
    },
    {
        id: 'symbols',
        label: 'Symbols',
        keys: [
            KEY.slash,
            KEY.pipe,
            KEY.tilde,
            KEY.backtick,
            KEY.minus,
            KEY.underscore,
            KEY.colon,
            KEY.semicolon,
            KEY.quote,
            KEY['double-quote'],
            KEY.less,
            KEY.greater,
            KEY['bracket-left'],
            KEY['bracket-right'],
            KEY['brace-left'],
            KEY['brace-right'],
            KEY.dollar,
            KEY.ampersand,
            KEY.asterisk,
            KEY.at,
            KEY.hash,
            KEY.backslash,
            KEY.bang,
            KEY.question,
            KEY.equals,
            KEY.percent,
            KEY.caret
        ]
    },
    { id: 'moving', label: 'Moving', keys: [KEY.home, KEY.end, KEY.pgup, KEY.pgdn] },
    { id: 'function', label: 'Function keys', keys: KEY_PANEL_FUNCTION_KEYS },
    { id: 'actions', label: 'Actions', keys: [KEY.paste, KEYBOARD_TOGGLE_KEY] }
];

/** The catalog by id: the one place a stored layout's ids are resolved. */
export const KEY_BAR_CATALOG: ReadonlyMap<string, KeyBarKey> = new Map(KEY_BAR_CATALOG_GROUPS.flatMap((group) => group.keys.map((key) => [key.id, key] as const)));

/**
 * A middle from a list of ids, as a stored layout names it: in order, each id at most once, and an
 * id the catalog does not know (a key a later version removed, a fixed end, a typo) dropped.
 */
export function keyBarMiddleFromIds(ids: readonly string[]): readonly KeyBarKey[] {
    const seen = new Set<string>();
    const keys: KeyBarKey[] = [];
    for (const id of ids) {
        const key = KEY_BAR_CATALOG.get(id);
        if (key === undefined || seen.has(id)) continue;
        seen.add(id);
        keys.push(key);
    }
    return keys;
}

/**
 * An agent pane's common slash commands (B3 brief). Typed, never submitted: see {@link KeyBarKey.text}.
 * A shell pane has none.
 */
export const KEY_PANEL_COMMANDS: Readonly<Record<KeyBarSet, readonly string[]>> = {
    claude: ['/clear', '/compact', '/model', '/resume', '/review'],
    codex: ['/new', '/model', '/status'],
    shell: []
};

/** A slash command as a panel key. */
export function commandKey(command: string): KeyBarKey {
    return {
        id: `cmd-${command.replace(/^\//, '')}`,
        label: command,
        name: `Type ${command}`,
        title: `Type ${command} (not sent; ⏎ sends it)`,
        text: command
    };
}

export interface KeyBarProps {
    /**
     * The pane the bar is acting on: the focused terminal (C9). It scopes the Copy pill's offers
     * (`state/clipboard.ts`) and every `data-testid` below.
     */
    readonly paneID: string;
    /**
     * B3: which middle to show, from the pane's agent kind ({@link keyBarSetFor}). Defaults to the
     * shell set, which is the right answer for a pane nobody has said anything about.
     */
    readonly keySet?: KeyBarSet | undefined;
    /**
     * The customisable bar (2026-12-05): the middle to show for `keySet`, as this phone's person
     * arranged it (`key-bar-layout.ts`). Omitted is the set's default, {@link KEY_BAR_MIDDLE_KEYS}.
     * The fixed ends are never part of it.
     */
    readonly middleKeys?: readonly KeyBarKey[] | undefined;
    /**
     * Whether the target pane's application has negotiated the kitty keyboard protocol, read at
     * the moment a key goes: it is what decides whether a latched ⇧ reaches Enter
     * ({@link shiftApplies}). Omitted is no.
     */
    readonly kittyKeyboardActive?: (() => boolean) | undefined;
    /**
     * Raise a key at the engine the way a physical one arrives. Returns false when there was
     * nowhere to send it (an engine that is gone or not yet open), which is how a tap on a dead
     * pane stays a no-op instead of a thrown error.
     */
    readonly sendKey: (init: TerminalKeyInit) => boolean;
    /**
     * Where the sticky-modifier interceptor binds: the FOCUSED pane's ROOT, which is above the
     * host that carries the kitty interceptor and the engine's own listener. See the header.
     *
     * A ref rather than the node, and its IDENTITY is the signal: the host hands over a new object
     * when the bar re-aims at another pane, which is what makes the two capture-phase effects below
     * unbind from the old root and bind to the new one.
     */
    readonly captureRoot: RefObject<HTMLElement | null>;
    /** Isolated renderers apply these modifiers inside their own keyboard event path (Ctrl and Alt). */
    readonly setInputModifiers?: ((modifiers: InputModifiers) => void) | undefined;
    /** Drop the caret inside the pane, which is what dismisses the software keyboard. */
    readonly hideKeyboard: () => void;
    /**
     * Put the caret back on the engine's input, which is what RAISES the software keyboard.
     *
     * The one focus the bar is allowed (device round 3): it happens only from the keyboard
     * toggle, which is the person asking for the keyboard in as many words. Nothing else in this
     * file focuses anything.
     */
    readonly showKeyboard: () => void;
    /**
     * C4 - put text into the terminal through the engine's own paste path (bracketed when the
     * application asked for it). The pane supplies it because the pane owns the host.
     */
    readonly pasteText: (text: string) => boolean;
    /**
     * C4 test seam: how the clipboard is READ, defaulting to `navigator.clipboard.readText`.
     * Null means this page has no clipboard read at all, which is the fallback field's case.
     */
    readonly readClipboard?: (() => Promise<string>) | null | undefined;
    /** C4 test seam: how the Copy pill WRITES, defaulting to `navigator.clipboard.writeText`. */
    readonly writeClipboard?: ((text: string) => Promise<void>) | null | undefined;
    /**
     * B3 test seam: the haptic tick, defaulting to `navigator.vibrate` where it exists (Android).
     * Null turns it off.
     */
    readonly vibrate?: ((ms: number) => void) | null | undefined;
    /**
     * B3 test seam: the history the Ctrl panel pushes its one entry onto, so the system back
     * gesture closes it. Defaults to the window's; null pushes nothing.
     */
    readonly panelHistory?: KeyPanelHistoryLike | null | undefined;
    /**
     * Device round 1, the phone's raw mode: a **Done** key at the bar's trailing end, after Enter
     * (drawn as a check of Enter's width since device round 3, named "Done"),
     * which ends raw typing (the shell blurs the engine, the keyboard goes down and the composer
     * comes back). The keyboard toggle stays at the middle's end beside it: Hide puts the keyboard
     * away and stays in raw mode (a menu still answered with arrows and Enter), Done leaves it.
     */
    readonly onDone?: (() => void) | undefined;
    /**
     * Whether the middle ends with the keyboard toggle (default true). The phone's compose mode
     * leaves it out: there the composer's ⌨ is the one way into raw typing.
     */
    readonly keyboardToggle?: boolean | undefined;
}

/** Device round 1: the raw mode's Done key, after Enter at the bar's trailing end. */
export const KEY_BAR_DONE_ID = 'done';

/** The parts of `window.history` (and the window's `popstate`) the Ctrl panel uses. */
export interface KeyPanelHistoryLike {
    /**
     * The entry the panel opens over. Its state is carried into the panel's own entry, so a shell
     * that keeps its own marks in history state (the phone's navigation depth, `phone/nav-history.ts`)
     * reads the panel's entry as the screen it is on, never as the page's first entry.
     */
    readonly state?: unknown;
    pushState(data: unknown, unused: string): void;
    back(): void;
    addEventListener(type: 'popstate', listener: () => void): void;
    removeEventListener(type: 'popstate', listener: () => void): void;
}

/** The marker on the panel's history entry. */
export const KEY_PANEL_HISTORY_STATE = 'kelpi.phone.key-panel';

function defaultPanelHistory(): KeyPanelHistoryLike | null {
    const win = (globalThis as { window?: Window }).window;
    if (win === undefined || typeof win.history?.pushState !== 'function') return null;
    return {
        get state() {
            return win.history.state;
        },
        pushState: (data, unused) => win.history.pushState(data, unused),
        back: () => win.history.back(),
        addEventListener: (type, listener) => win.addEventListener(type, listener),
        removeEventListener: (type, listener) => win.removeEventListener(type, listener)
    };
}

/** `navigator.vibrate`, or null where there is none (iOS, and any page that has no navigator). */
function defaultVibrate(): ((ms: number) => void) | null {
    const nav = (globalThis as { navigator?: Navigator }).navigator;
    if (typeof nav?.vibrate !== 'function') return null;
    return (ms) => {
        try {
            nav.vibrate(ms);
        } catch {
            // A refused vibration is not an error: the drawn pressed state is the feedback.
        }
    };
}

/** The modifiers that must never be "the next key" - holding one is not spending the latch. */
const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'CapsLock']);

/**
 * The named keys a software keyboard delivers with an empty `code` (device round 2 - see the
 * header). Each one is re-raised carrying its `code`, which for every key in this set is the same
 * string as its `key`: that is the UI Events spec's own naming for the main-block Enter,
 * Backspace, Tab, Escape, Delete, the four arrows, Home and End, and it is why the rescue needs a
 * set rather than a table.
 *
 * Deliberately an ALLOWLIST and not "every key whose name is longer than one character": a key
 * this bar cannot name is left exactly where it is rather than guessed at.
 */
export const NAMED_KEYS_WITHOUT_CODE: ReadonlySet<string> = new Set([
    'Enter',
    'Backspace',
    'Tab',
    'Escape',
    'Delete',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Home',
    'End'
]);

/**
 * The `beforeinput` types that ARE the Enter key when no key event carried it.
 *
 * `insertLineBreak` is what a textarea reports; `insertParagraph` is what a contenteditable does,
 * and some Android keyboards send it for a hidden input anyway. The engine forwards neither
 * (`handleBeforeInput` takes `insertText` alone), so both are dropped today.
 */
export const LINE_BREAK_INPUT_TYPES: ReadonlySet<string> = new Set(['insertLineBreak', 'insertParagraph']);

/**
 * The US layout, as the one thing a character cannot tell you about itself: which physical key it
 * came from.
 *
 * The engine maps `KeyboardEvent.code` to a USB HID key, so a letter arriving through
 * `beforeinput` (which carries no `code` at all, only the character) has to be given one before
 * it can be re-raised with a modifier on it. `shiftKey` comes with it for the same reason
 * `KEY_BAR_KEYS` puts it on `|`: on a US keyboard the bar character IS Shift+Backslash, and the
 * event a physical keyboard raises carries the modifier.
 *
 * US-only, and that is a bounded limit rather than an oversight: a `code` is a physical POSITION,
 * so no table can be right for every layout, and the character itself still travels as `key`,
 * which is what the encoder turns into bytes. The worst a wrong `code` can do here is name the
 * wrong position for a modified punctuation key; the letters and digits, which is what a latched
 * Ctrl or Alt is used with, are the same position on every Latin layout.
 */
const US_CHARACTER_KEYS: readonly (readonly [code: string, plain: string, shifted: string | null])[] = [
    ['Backquote', '`', '~'],
    ['Digit1', '1', '!'],
    ['Digit2', '2', '@'],
    ['Digit3', '3', '#'],
    ['Digit4', '4', '$'],
    ['Digit5', '5', '%'],
    ['Digit6', '6', '^'],
    ['Digit7', '7', '&'],
    ['Digit8', '8', '*'],
    ['Digit9', '9', '('],
    ['Digit0', '0', ')'],
    ['Minus', '-', '_'],
    ['Equal', '=', '+'],
    ['BracketLeft', '[', '{'],
    ['BracketRight', ']', '}'],
    ['Backslash', '\\', '|'],
    ['Semicolon', ';', ':'],
    ['Quote', "'", '"'],
    ['Comma', ',', '<'],
    ['Period', '.', '>'],
    ['Slash', '/', '?'],
    ['Space', ' ', null]
];

/** What a re-raised character needs beyond its own `key`. */
export interface CharacterKey {
    readonly code: string;
    readonly shiftKey: boolean;
}

const CHARACTER_KEYS = ((): ReadonlyMap<string, CharacterKey> => {
    const map = new Map<string, CharacterKey>();
    for (let index = 0; index < 26; index++) {
        const upper = String.fromCharCode(65 + index);
        map.set(upper.toLowerCase(), { code: `Key${upper}`, shiftKey: false });
        map.set(upper, { code: `Key${upper}`, shiftKey: true });
    }
    for (const [code, plain, shifted] of US_CHARACTER_KEYS) {
        map.set(plain, { code, shiftKey: false });
        if (shifted !== null) map.set(shifted, { code, shiftKey: true });
    }
    return map;
})();

/**
 * The key a character comes from on a US layout, or null for anything not on one (an accented
 * letter, an emoji, a CJK glyph). Null means "leave it alone": there is no `code` to give it, and
 * an event with no `code` and a modifier on it is dropped by the engine outright.
 */
export function characterKey(character: string): CharacterKey | null {
    return CHARACTER_KEYS.get(character) ?? null;
}

/**
 * How long after a consumed keydown its paired `beforeinput` is still recognisable as the same
 * keystroke. Deliberately the same order as the engine's own dedupe window
 * (`input-handler.ts` `BEFORE_INPUT_IGNORE_MS`), and for the same reason: it is a pairing
 * heuristic over one keystroke, not a lockout.
 */
export const CONSUMED_INPUT_WINDOW_MS = 100;

/**
 * `init` plus whatever is latched. A key's own modifier (`|`'s Shift) is never taken away. A
 * latched ⇧ is added only where {@link shiftApplies} says it means something; `kitty` is whether
 * the pane's application negotiated the kitty protocol (Enter's case).
 */
export function withSticky(init: TerminalKeyInit, sticky: StickyModifiers, kitty = false): TerminalKeyInit {
    const shift = sticky.shift && shiftApplies(init.key, kitty);
    return {
        ...init,
        ctrlKey: sticky.ctrl || init.ctrlKey === true,
        altKey: sticky.alt || init.altKey === true,
        ...(shift ? { shiftKey: true } : {})
    };
}

/** `navigator.clipboard.readText`, or null on a page that has none (insecure context, old engine). */
function defaultClipboardReader(): (() => Promise<string>) | null {
    const clipboard = (globalThis.navigator as Navigator | undefined)?.clipboard;
    if (clipboard?.readText === undefined) return null;
    return () => clipboard.readText();
}

/** `navigator.clipboard.writeText`, or null. The Copy pill's writer. */
function defaultClipboardWriter(): ((text: string) => Promise<void>) | null {
    const clipboard = (globalThis.navigator as Navigator | undefined)?.clipboard;
    if (clipboard?.writeText === undefined) return null;
    return (text) => clipboard.writeText(text);
}

/**
 * The click a browser raises after a touch the bar already answered at the pointer's release
 * arrives within this long (it is the same task on Chrome and a frame or two later on Safari).
 */
const CLICK_AFTER_RELEASE_MS = 800;

/** One finger on one key, from its pointer-down to its release (B3). */
interface KeyGesture {
    readonly key: KeyBarKey;
    readonly pointerId: number;
    readonly x0: number;
    readonly y0: number;
    dx: number;
    dy: number;
    /** A hold, a repeat or the panel already acted, so the release sends nothing. */
    fired: boolean;
    /** The modifiers the first repeat spent, applied to every repeat of the same hold. */
    latch: StickyModifiers | null;
    /** The pending hold or repeat timer. */
    cancel: (() => void) | null;
}

/** jsdom's stand-in pointer events carry no `pointerId`; one finger is all the bar tracks anyway. */
function pointerIdOf(event: { readonly pointerId?: number | undefined }): number {
    return typeof event.pointerId === 'number' ? event.pointerId : 0;
}

/**
 * The key's fill, as a mix of the chrome tokens so every preset keeps working: a key is a touch
 * lighter than the bar in a dark theme and a touch darker in a light one, which is what makes it
 * read as a key in both. `pressed` is the drawn feedback iOS needs in place of a vibration.
 */
const KEY_FILL = `color-mix(in srgb, ${tokens.textPrimary} 9%, ${tokens.headerBackground})`;
const KEY_FILL_PRESSED = `color-mix(in srgb, ${tokens.textPrimary} 26%, ${tokens.headerBackground})`;
const KEY_FILL_ENTER = `color-mix(in srgb, ${tokens.accent} 24%, ${tokens.headerBackground})`;
const KEY_FILL_ONCE = `color-mix(in srgb, ${tokens.accent} 34%, ${tokens.headerBackground})`;
const KEY_BORDER = `color-mix(in srgb, ${tokens.textPrimary} 16%, ${tokens.headerBackground})`;

/** The drawn key: fill, border and text for the state it is in. */
function capStyle(key: KeyBarKey, state: { readonly down: boolean; readonly latch: ModifierLatch }): CSSProperties {
    const arrowLike = key.width === 'arrow' || key.width === 'enter';
    const locked = state.latch === 'locked';
    const once = state.latch === 'once';
    let fill = key.id === 'enter' ? KEY_FILL_ENTER : KEY_FILL;
    if (once) fill = KEY_FILL_ONCE;
    if (locked) fill = tokens.accent;
    if (state.down && !locked) fill = KEY_FILL_PRESSED;
    return {
        minWidth: KEY_CAP_WIDTH_PX[key.width ?? 'key'],
        height: KEY_CAP_HEIGHT_PX,
        /*
         * A word with a symbol in its corner (the shell's Tab, ⇧ above it) keeps a column for the
         * symbol on its right ({@link KEY_CORNER_ROOM_PX}), so the two do not crowd. A one-glyph
         * key's corner already sits in the room its 34 px floor leaves.
         */
        padding: arrowLike
            ? 0
            : `0 ${String(key.corner === true && Array.from(key.label).length > 1 ? KEY_CORNER_ROOM_PX : KEY_CAP_PADDING_PX)}px 0 ${String(KEY_CAP_PADDING_PX)}px`,
        borderRadius: 9,
        // Longhands only: React warns (and can mis-style on a rerender) when the `border` shorthand
        // and a longhand both change. The 2 px bottom is the key's depth.
        borderStyle: 'solid',
        borderWidth: '1px 1px 2px',
        borderColor: once || locked ? tokens.accent : KEY_BORDER,
        backgroundColor: fill,
        color: locked ? tokens.windowBackground : tokens.textPrimary,
        // The pressed key sinks by its own bottom border, the way a physical key travels.
        transform: state.down ? 'translateY(1px)' : undefined,
        font: '600 14px system-ui, -apple-system, sans-serif',
        lineHeight: 1
    };
}

/**
 * One drawn key: the cap, its label, the alternate in its corner and a lock's underline. The bar's
 * buttons draw it, and so does the preview in Settings (`KeyBarPreview.tsx`), so a key looks the
 * same in both places. Decorative: the button around it (or the preview's own label) carries the
 * name.
 */
export function KeyCap(props: {
    readonly keyDef: KeyBarKey;
    readonly label?: string | undefined;
    readonly down?: boolean | undefined;
    readonly latch?: ModifierLatch | undefined;
}): ReactElement {
    const key = props.keyDef;
    const latch = props.latch ?? 'off';
    return (
        <span aria-hidden className="relative flex items-center justify-center whitespace-nowrap" style={capStyle(key, { down: props.down === true, latch })}>
            {props.label ?? key.label}
            {key.corner === true && key.up !== undefined ? (
                <span
                    className="absolute"
                    style={{
                        top: 3,
                        right: 4,
                        fontSize: 9,
                        fontWeight: 500,
                        lineHeight: 1,
                        color: latch === 'locked' ? tokens.windowBackground : tokens.textSecondary
                    }}
                >
                    {key.up.label}
                </span>
            ) : null}
            {latch === 'locked' ? (
                // Filled AND underlined: a lock must not read as a one-shot that happens to
                // be lit, and a fill alone is a colour, which is not enough on its own.
                <span className="absolute" style={{ left: 12, right: 12, bottom: 5, height: 2, borderRadius: 1, backgroundColor: tokens.windowBackground }} />
            ) : null}
        </span>
    );
}

/**
 * Raw mode's Done, drawn: a check at Enter's width (device round 3). Round 1's word was a 50 px
 * key, which at 393 pt left Claude Code's middle ONE key (see `KEY_CAP_WIDTH_PX`); a check is the
 * platforms' own compact Done and cannot be read as Enter (⏎) or as Hide, the keyboard toggle that
 * stays raw. The accent wash, stronger than Enter's, is unchanged: it is the one key that leaves
 * the bar.
 */
export function DoneCap(): ReactElement {
    return (
        <span
            aria-hidden
            data-done-glyph=""
            className="flex items-center justify-center"
            style={{
                height: KEY_CAP_HEIGHT_PX,
                minWidth: KEY_CAP_WIDTH_PX.enter,
                padding: 0,
                borderRadius: 9,
                background: `color-mix(in srgb, ${tokens.accent} 42%, ${tokens.headerBackground})`,
                border: `1px solid color-mix(in srgb, ${tokens.accent} 70%, ${tokens.headerBackground})`,
                color: tokens.textPrimary
            }}
        >
            <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 12.5l4.5 4.5L19 7" />
            </svg>
        </span>
    );
}

export function KeyBar({
    paneID,
    keySet,
    middleKeys: customMiddle,
    kittyKeyboardActive,
    sendKey,
    captureRoot,
    setInputModifiers,
    hideKeyboard,
    showKeyboard,
    pasteText,
    readClipboard,
    writeClipboard,
    vibrate,
    panelHistory,
    onDone,
    keyboardToggle
}: KeyBarProps): ReactElement {
    const set: KeyBarSet = keySet ?? 'shell';
    // Device round 1: compose mode drops the keyboard toggle (⌨ is the way into raw typing).
    const withToggle = keyboardToggle !== false;
    const setMiddle = customMiddle ?? KEY_BAR_MIDDLE_KEYS[set];
    const middleKeys = withToggle ? setMiddle : setMiddle.filter((key) => key.action !== 'toggleKeyboard');
    /** What the middle holds, as one value: a change of it re-measures the edge fades. */
    const middleSignature = middleKeys.map((key) => key.id).join(' ');
    /** Read at the moment a key goes, never closed over: the protocol can be negotiated mid-hold. */
    const kittyRef = useRef(kittyKeyboardActive);
    kittyRef.current = kittyKeyboardActive;
    const kitty = useCallback((): boolean => kittyRef.current?.() === true, []);
    const [latches, setLatches] = useState<ModifierLatches>(NO_LATCH);
    /**
     * The ref is the AUTHORITY and the state is only for painting. The interceptor below clears
     * the latch and re-raises the key in the same synchronous turn, so the re-raised event
     * re-enters the listener before React has re-rendered; reading state there would see the
     * modifier still armed and apply it twice, forever.
     */
    const stickyRef = useRef<ModifierLatches>(NO_LATCH);
    const modifiersRef = useRef(setInputModifiers); modifiersRef.current = setInputModifiers;
    const sendKeyRef = useRef(sendKey);
    sendKeyRef.current = sendKey;
    /**
     * B3: true while the BAR is raising a key at the engine.
     *
     * Every key the bar sends is a synthesized `keydown` that walks past the bar's own capture
     * listener on its way to the engine (that is the point of binding at the root). Before B3 that
     * was harmless because the latch was spent before the key was raised, so the listener found
     * nothing to apply. A LOCKED modifier is never spent: the listener would find it armed, cancel
     * the bar's own key and re-raise it, which re-enters the listener, forever. So the bar marks
     * its own dispatch and the listener stands aside for it; the key already carries the modifiers
     * it was meant to.
     */
    const dispatchingRef = useRef(false);
    /** B3: the last tap on a modifier, for the double tap that locks it. */
    const lastModifierTapRef = useRef<{ modifier: StickyModifier; at: number } | null>(null);
    /** The last keystroke the interceptor consumed - read by the `beforeinput` effect below. */
    const consumedRef = useRef<{ data: string; at: number } | null>(null);
    /**
     * When an Enter `keydown` last travelled the pane root, consumed here or not.
     *
     * The line-break `beforeinput` below is the SAME keystroke when one has just gone past, and a
     * second `\r` at the PTY is a second command. Recorded for every Enter rather than only for
     * the ones this bar re-raised, so the engine's own handling of a physical Enter (which
     * cancels the keydown, and therefore should raise no `beforeinput` at all) cannot be
     * double-counted if a keyboard raises one anyway - which is exactly what a cancelled keydown
     * was measured doing for the letter case on 2026-09-03.
     */
    const enterSeenRef = useRef<number | null>(null);

    const setLatch = useCallback((next: ModifierLatches): void => {
        stickyRef.current = next;
        setLatches(next);
        // Every time, unchanged or not: an isolated renderer spends its own copy of a modifier on
        // the key it applies it to, and a LOCKED one has to be handed back to it after that.
        modifiersRef.current?.(inputModifiers(next));
    }, []);
    /** A key went through: one-shot modifiers are spent, locked ones stay (B3). */
    const spendLatch = useCallback((): void => {
        const current = stickyRef.current;
        if (!anyLatched(current)) return;
        setLatch(spentLatches(current));
    }, [setLatch]);
    useEffect(() => {
        // A latch belongs to the current renderer. Clear both sides when the bar moves,
        // including a renderer replacement that keeps the same pane ID. A lock too: it was a
        // lock on THAT pane's keys.
        stickyRef.current = NO_LATCH;
        setLatches(NO_LATCH);
        setInputModifiers?.(inputModifiers(NO_LATCH));
        return () => { setInputModifiers?.(inputModifiers(NO_LATCH)); };
    }, [captureRoot, setInputModifiers]);
    useEffect(() => {
        const root = captureRoot.current;
        const consumed = (): void => spendLatch();
        root?.addEventListener('kelpi-terminal-input', consumed);
        return () => { root?.removeEventListener('kelpi-terminal-input', consumed); };
    }, [captureRoot, spendLatch]);

    /**
     * Raise a key at the engine as the BAR's own (see `dispatchingRef`), so the bar's capture
     * listener lets it through untouched.
     */
    const raise = useCallback((init: TerminalKeyInit): boolean => {
        dispatchingRef.current = true;
        try {
            return sendKeyRef.current(init);
        } finally {
            dispatchingRef.current = false;
        }
    }, []);

    /**
     * Ask the platform not to move the caret to the button, and then stop caring.
     *
     * `preventDefault()` on the pointer-down is what SHOULD suppress the focus change, and for a
     * mouse it always does. For a touch it is a weaker promise: focus on a phone is set by the
     * tap GESTURE, which the recognizer builds from touchstart/touchend, and cancelling
     * touchstart instead would take the synthesized `click` with it (Pointer Events exempts
     * `click` from a cancelled pointerdown, `touchstart` does not).
     *
     * This used to be half of a hold-and-restore pair. The restore is GONE (device round 3): a
     * `focus()` back onto the engine's textarea is how Android summons the software keyboard, so
     * the restore raised the keyboard on every tap, including immediately after the person had
     * dismissed it. Nothing replaces it, because nothing needs to: a key is dispatched at the
     * textarea whether or not it holds the caret.
     */
    const suppressFocus = useCallback((event: { preventDefault: () => void }): void => {
        event.preventDefault();
    }, []);

    // ── the keydown interceptor: latched modifiers, and named keys with no `code` ────
    //
    // Bound for the life of the bar AT ONE ROOT, which is the phone form factor and one focused
    // terminal and nothing else: the window renders a bar only when `formFactor === 'phone'`
    // (`PhoneKeyBar`), so a desktop window, an Electron shell and a tablet never reach this
    // listener at all, and `captureRoot` changes identity when the caret moves to another pane, so
    // the listener follows it there. It used to be bound only while a modifier was armed; the soft
    // keyboard's Enter (device round 2) is not a latch problem and arrives with nothing latched, so
    // the binding follows the bar.
    //
    // What it does NOT touch is as load-bearing as what it does: an event that carries a real
    // `code` and finds nothing latched returns on the first branch, so a PHYSICAL keyboard on the
    // phone types exactly the path it types today.
    useEffect(() => {
        const root = captureRoot.current;
        if (root === null) return;

        /** Cancel this keystroke and re-raise it at the engine as `init` says it should be. */
        const reraise = (event: KeyboardEvent, key: string, code: string, shiftKey: boolean, latch: StickyModifiers): void => {
            event.preventDefault();
            // The immediate form, for the same reason §TERM-030 uses it: the engine may hold more
            // than one listener on the way down and only this guarantees none of them runs.
            event.stopImmediatePropagation();
            // Remember the character, so the `beforeinput` this keystroke may still raise can be
            // recognised as the SAME keystroke and dropped - see the effect below.
            consumedRef.current = key.length === 1 ? { data: key, at: Date.now() } : null;
            // Spend BEFORE re-raising, so the latch's state is right by the time anything reads
            // it. The re-raised event walks past this listener again; `raise` marks it as the
            // bar's own, which is what stops a LOCKED modifier applying itself a second time.
            spendLatch();
            raise({
                key,
                code,
                ctrlKey: latch.ctrl || event.ctrlKey,
                altKey: latch.alt || event.altKey,
                shiftKey,
                metaKey: event.metaKey,
                location: event.location,
                repeat: event.repeat
            });
        };

        const onKeyDown = (event: KeyboardEvent): void => {
            // The bar's own key, already carrying what it should (B3, `dispatchingRef`). A
            // synthesized keydown raises no `beforeinput`, so it has nothing to record either.
            if (dispatchingRef.current) return;
            // Before every other early return: the line-break `beforeinput` this keystroke may
            // raise has to know an Enter already went past, whoever ends up handling it.
            if (event.key === 'Enter') enterSeenRef.current = Date.now();
            const latch = armedModifiers(stickyRef.current);
            /** Ctrl or Alt: the latches that apply to every key, printable or not. */
            const latched = latch.ctrl || latch.alt;
            /** ⇧, where it means something for THIS key (see `shiftApplies`). */
            const shifted = latch.shift && shiftApplies(event.key, kitty());
            // A modifier held on a hardware keyboard is not the key the latch is waiting for.
            if (MODIFIER_KEYS.has(event.key)) return;
            // Mid-composition the key belongs to the IME, which owns its own commit; taking it
            // here would break Korean/Japanese input for the sake of a latch nobody armed for it.
            // `keyCode === 229` is also the Android soft keyboard's placeholder for an ordinary
            // letter, and it carries no letter of its own: that keystroke is answered at
            // `beforeinput`, in the effect below, which is where the character actually is.
            if (event.isComposing || event.keyCode === 229) return;

            // A key the engine can already map. Only a latched modifier is a reason to touch it.
            if (event.code !== '') {
                if (latched || shifted) {
                    reraise(event, event.key, event.code, event.shiftKey || shifted, latch);
                    return;
                }
                // A one-shot ⇧ this key cannot use is spent by it all the same (see the header).
                if (latch.shift) spendLatch();
                return;
            }

            // …and from here down the key has NO `code`, which is the soft keyboard's shape.
            if (NAMED_KEYS_WITHOUT_CODE.has(event.key)) {
                // Named keys are rescued whether or not anything is latched: with an empty `code`
                // the engine drops them outright, which is why Enter never reached the PTY.
                reraise(event, event.key, event.key, event.shiftKey || shifted, latch);
                return;
            }
            const character = event.key.length === 1 ? characterKey(event.key) : null;
            if (character !== null && latched) {
                reraise(event, event.key, character.code, event.shiftKey || character.shiftKey, latch);
                return;
            }
            // Nothing this bar can name. An unmodified printable is left to the engine's own
            // fallback (`input-handler.ts:391-411`), which rescues exactly that case; a one-shot
            // latch that cannot be applied is released rather than left armed to surprise the next
            // key. A lock stays: the person asked for it until they tap it off.
            if (latched || latch.shift) spendLatch();
        };
        root.addEventListener('keydown', onKeyDown, true);
        return () => root.removeEventListener('keydown', onKeyDown, true);
    }, [captureRoot, kitty, raise, spendLatch]);

    /**
     * …and the OTHER half of a keystroke, which a cancelled keydown does not always take with it.
     *
     * A key that goes through the interceptor above has already been re-raised with its modifier,
     * so the `beforeinput` the same keystroke may still produce is a duplicate of a key that was
     * handled - and the engine's own dedupe cannot see that, because it compares against the
     * BYTES it last emitted (`input-handler.ts:519-526`), which for a modified key are `0x03`, not
     * `c`. Measured on 2026-09-03 in the `phone-key-bar` audit step: with a latched Ctrl and the
     * letter typed, the PTY received the interrupt AND then the letter, and the capture read
     * `interrupt-me^C` / `sh-3.2$ cprintf …`. The harness makes the pairing explicit by
     * dispatching the `char` itself, and a software keyboard is the class of input that does the
     * same thing for its own reasons.
     *
     * Bound for the life of the bar rather than only while something is latched: the latch is
     * spent inside the keydown, so by the time the `beforeinput` lands nothing is armed any more.
     *
     * It is also where the SOFT keyboard's keystrokes are answered, because for Android that is
     * the half of the keystroke that carries the character at all (device round 2 - see the
     * header): a latched modifier is applied to `insertText`, and a line break becomes Enter.
     * Both re-raise a `keydown` at the engine rather than writing bytes, so DECCKM, the kitty
     * protocol and the pane's own interceptor decide the encoding exactly as they do for a
     * physical key. Everything else - plain typing, an IME's composition, a paste - is left
     * alone, which is why the engine still inserts an unmodified letter itself.
     */
    useEffect(() => {
        const root = captureRoot.current;
        if (root === null) return;
        const onBeforeInput = (event: Event): void => {
            // Never the bar's own (a synthesized keydown raises none), but the guard costs nothing.
            if (dispatchingRef.current) return;
            const input = event as InputEvent;
            const now = Date.now();

            // 1. The other half of a keystroke the keydown listener already consumed.
            const consumed = consumedRef.current;
            if (consumed !== null) {
                if (now - consumed.at > CONSUMED_INPUT_WINDOW_MS) consumedRef.current = null;
                else if (input.data === consumed.data) {
                    consumedRef.current = null;
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    return;
                }
            }

            // 2. A line break: the soft keyboard's Enter when no key event carried it.
            if (LINE_BREAK_INPUT_TYPES.has(input.inputType)) {
                // Cancelled either way. The engine ignores this input type, so letting it through
                // sends nothing and only risks the textarea taking a newline of its own.
                event.preventDefault();
                event.stopImmediatePropagation();
                const seenAt = enterSeenRef.current;
                if (seenAt !== null && now - seenAt <= CONSUMED_INPUT_WINDOW_MS) {
                    // The keydown half of this same keystroke already went past; a second `\r` at
                    // the PTY would be a second command.
                    enterSeenRef.current = null;
                    return;
                }
                const latch = armedModifiers(stickyRef.current);
                spendLatch();
                raise({
                    key: 'Enter',
                    code: 'Enter',
                    ctrlKey: latch.ctrl,
                    altKey: latch.alt,
                    ...(latch.shift && shiftApplies('Enter', kitty()) ? { shiftKey: true } : {})
                });
                return;
            }

            // 3. A letter typed on the soft keyboard while a modifier is latched. This is the
            //    whole of "Ctrl then c": the keydown that preceded it was keyCode 229 with an
            //    empty `code` and `key` `'Unidentified'`, and the letter is here.
            const latch = armedModifiers(stickyRef.current);
            if (input.inputType !== 'insertText') return;
            if (!latch.ctrl && !latch.alt) {
                // ⇧ alone: the soft keyboard's own case is the letter's (it has a ⇧ of its own),
                // so the text goes in as typed and a one-shot ⇧ is spent on it, as a hardware
                // key with a code spends it above.
                if (latch.shift) spendLatch();
                return;
            }
            // A suggestion strip inserting a whole word, or a glyph no US key produces: there is
            // no single key to put a modifier on, so the latch is released and the text is left
            // to the engine, which inserts it itself.
            const data = input.data;
            if (data === null || data.length !== 1) {
                spendLatch();
                return;
            }
            const character = characterKey(data);
            if (character === null) {
                spendLatch();
                return;
            }
            event.preventDefault();
            event.stopImmediatePropagation();
            spendLatch();
            raise({
                key: data,
                code: character.code,
                ctrlKey: latch.ctrl,
                altKey: latch.alt,
                shiftKey: character.shiftKey
            });
        };
        root.addEventListener('beforeinput', onBeforeInput, true);
        return () => root.removeEventListener('beforeinput', onBeforeInput, true);
    }, [captureRoot, kitty, raise, spendLatch]);

    // ── C4: paste ───────────────────────────────────────────────────────────────────

    const pasteTextRef = useRef(pasteText);
    pasteTextRef.current = pasteText;
    /** The fallback field is up, because the clipboard could not be read from a tap. */
    const [pasteFieldOpen, setPasteFieldOpen] = useState(false);
    const pasteFieldRef = useRef<HTMLTextAreaElement | null>(null);

    /**
     * Read the clipboard INSIDE the tap, which is the whole reason this lives on the click and
     * not behind a promise chain that starts later: every browser gates `readText` on transient
     * activation, and on iOS it additionally raises its own one-tap Paste confirmation, which is
     * only offered to a gesture.
     *
     * A refusal is not an error to report, it is a different UI: an insecure context has no
     * `navigator.clipboard` at all, a permission prompt can be dismissed, and a browser can
     * simply say no. All three land on the same fallback - a small field, focused, that takes
     * whatever the platform's own paste puts in it.
     */
    const requestPaste = useCallback((): void => {
        const read = readClipboard === undefined ? defaultClipboardReader() : readClipboard;
        if (read === null) {
            setPasteFieldOpen(true);
            return;
        }
        void read().then(
            (text) => {
                if (text === '') return;
                pasteTextRef.current(text);
            },
            () => setPasteFieldOpen(true)
        );
    }, [readClipboard]);

    // Focus the field the moment it exists: it is the caret's whole purpose, and on a phone a
    // field that is not focused is a field with no keyboard and no paste menu.
    useEffect(() => {
        if (!pasteFieldOpen) return;
        pasteFieldRef.current?.focus();
    }, [pasteFieldOpen]);

    const acceptFallbackPaste = useCallback((text: string): void => {
        setPasteFieldOpen(false);
        if (text === '') return;
        pasteTextRef.current(text);
    }, []);

    // ── C4: the Copy pill ───────────────────────────────────────────────────────────

    /**
     * An OSC 52 copy a program in THIS pane made, waiting for the tap that can put it on the
     * clipboard (`state/clipboard.ts` `onClipboardOffer`).
     *
     * `seq` is what re-arms the timer: two copies of the same text are two offers, and a
     * value-equal object alone would leave the first one's countdown running.
     *
     * `url` is a link a tap landed on (`state/clipboard.ts` `offerLink`): the same pill, with an
     * Open beside the Copy.
     */
    const [offer, setOffer] = useState<{ text: string; bytes: number; seq: number; url: string | undefined } | null>(null);
    useEffect(() => {
        let seq = 0;
        return onClipboardOffer((incoming) => {
            if (incoming.paneID !== paneID) return;
            seq += 1;
            setOffer({ text: incoming.text, bytes: incoming.bytes, seq, url: incoming.url });
        });
    }, [paneID]);

    useEffect(() => {
        if (offer === null) return;
        const timer = setTimeout(() => setOffer(null), COPY_PILL_TIMEOUT_MS);
        return () => clearTimeout(timer);
    }, [offer]);

    const takeOffer = useCallback((): void => {
        const text = offer?.text ?? '';
        setOffer(null);
        if (text === '') return;
        const write = writeClipboard === undefined ? defaultClipboardWriter() : writeClipboard;
        // Best-effort, exactly as `state/clipboard.ts` is: the tap supplies the activation the
        // pane's own output could not, and a browser that still refuses is not worth a modal.
        void write?.(text).catch(() => undefined);
    }, [offer, writeClipboard]);

    /** The link pill's Open is a plain link, so the browser opens it; this only takes the pill down. */
    const dropOffer = useCallback((): void => setOffer(null), []);

    // ── the keyboard toggle's state (device rounds 3 and 6) ─────────────────────────
    //
    // OBSERVED, never assumed - and what is observed is THE KEYBOARD, not the caret.
    //
    // ROUND 6 (2026-09-07, Android, Chrome, installed PWA): "the hide/show button always starts
    // with Hide, which requires pressing twice to show". Round 3 derived the label from
    // `focusin`/`focusout` on the pane root, i.e. from "does the engine's textarea hold the
    // caret". A focused pane claims the caret the moment it mounts (`app/pane-focus.ts`
    // `armCaretClaim`, which calls the engine's own `focus()`), and a programmatic focus with no
    // gesture behind it does not summon Android's keyboard. So the app opened with the caret on
    // the textarea and no keyboard on screen: the label read Hide, and the first tap spent
    // itself releasing a caret whose keyboard was not there.
    //
    // THE RULE, in order:
    //
    //   1. C7's `data-keyboard-viewport` on `<html>` (`chrome/keyboard-viewport.ts`), wherever it
    //      is published. `none` means no keyboard is taking space from either viewport;
    //      `resizes-content` / `resizes-visual` mean one is. That is a MEASUREMENT of the
    //      keyboard - the layout viewport's resting height against what is visible of it - and it
    //      is the thing the label names. It is also the only signal that can see the other shape
    //      the owner's phone produces: Android's back gesture dismisses the keyboard and LEAVES
    //      THE CARET in the textarea, which a focus-derived label reads as a keyboard still up
    //      and the viewport reads as the empty screen it is. The same primacy answers the
    //      converse - a bar tap that Android answers by moving focus to the button takes the
    //      caret off the textarea without taking the keyboard off the screen, and the label has
    //      to stay Hide through it.
    //   2. the caret on the engine's textarea, where that attribute is absent: jsdom, SSR, a
    //      desktop (where the binder deliberately writes nothing and this bar does not mount
    //      anyway) and the tick before `main.tsx` binds it. Round 3's signal, kept as the
    //      fallback rather than as the answer.
    //
    // Two limits, recorded rather than papered over. A keyboard that OVERLAYS the content
    // (`interactive-widget=overlays-content`) takes no viewport space, so nothing can measure it
    // and the label would read Show with a keyboard up; no engine this ships to does that -
    // `index.html` asks for `resizes-content`, Chrome's default is `resizes-visual`, and iOS is
    // `resizes-visual` whatever it is asked for. And a phone browser's URL bar sliding back in
    // shortens the layout viewport with no keyboard anywhere, which C7 names `resizes-content` on
    // purpose (see its header) and this would therefore read as Hide while the bar is in; the
    // owner runs an installed PWA, which has no URL bar to slide.
    //
    // "The engine's input" is a `<textarea>` inside the pane that is not C4's paste field: the
    // engine opens exactly one (`renderer.ts` `engineKeyTarget` resolves the same node), and the
    // paste field is the bar's own surface, which focuses itself on purpose and must not read as
    // the terminal having the caret.
    const isEngineCaret = useCallback((): boolean => {
        const root = captureRoot.current;
        if (root === null || typeof document === 'undefined') return false;
        const active = document.activeElement;
        if (!(active instanceof HTMLElement)) return false;
        if (active === pasteFieldRef.current) return false;
        return active.tagName === 'TEXTAREA' && root.contains(active);
    }, [captureRoot]);

    /** The rule above, in the order it is written in. */
    const isKeyboardUp = useCallback((): boolean => {
        if (typeof document === 'undefined') return false;
        const mode = readKeyboardViewportMode(document);
        if (mode !== null) return mode !== 'none';
        return isEngineCaret();
    }, [isEngineCaret]);

    const [keyboardShown, setKeyboardShown] = useState(false);
    const keyboardShownRef = useRef(false);
    useEffect(() => {
        const root = captureRoot.current;
        if (root === null) return;
        const sync = (): void => {
            const shown = isKeyboardUp();
            keyboardShownRef.current = shown;
            setKeyboardShown(shown);
        };
        // AT MOUNT, before anything has moved: round 3 read this off the caret and defaulted to
        // "the engine has it", which is the Hide the owner opened the app to. It is the same
        // call as every later one now, so there is no initial state to get wrong.
        sync();
        // The attribute is the primary signal, so its mutations are the primary subscription: one
        // callback per keyboard transition, and the only way to see a keyboard that goes away
        // without touching the caret (the back gesture).
        const stopWatchingViewport = typeof document === 'undefined' ? () => undefined : watchKeyboardViewportMode(document, sync);
        // …and the focus traffic, which keeps the FALLBACK current where nothing publishes the
        // attribute. Capture phase, and both events: `focusout` is what says the caret LEFT (its
        // `document.activeElement` is the body mid-dispatch, which is the answer we want), and
        // `focusin` corrects it the moment something else takes the caret. Both bubble, so the
        // pane root sees every move inside the pane, including the engine's own. Where the
        // attribute IS published these cost one attribute read and change nothing.
        root.addEventListener('focusin', sync, true);
        root.addEventListener('focusout', sync, true);
        return () => {
            stopWatchingViewport();
            root.removeEventListener('focusin', sync, true);
            root.removeEventListener('focusout', sync, true);
        };
    }, [captureRoot, isKeyboardUp]);

    // ── B3: what a key sends ────────────────────────────────────────────────────────

    /** A keystroke with whatever is latched on it, spending the one-shot modifiers. */
    const sendWithLatch = useCallback(
        (init: TerminalKeyInit): void => {
            const latch = armedModifiers(stickyRef.current);
            spendLatch();
            raise(withSticky(init, latch, kitty()));
        },
        [kitty, raise, spendLatch]
    );

    /**
     * Type a word key by key, unmodified (the Ctrl panel's slash commands).
     *
     * Keys rather than a paste, because an agent's input box reacts to a TYPED `/` (Claude Code opens
     * its command menu on it) and may treat a bracketed paste as literal text. Every character of
     * the commands this panel offers is on the US layout {@link characterKey} names; a word with a
     * character that is not goes in as one paste instead, which is the one other path that is
     * byte-identical to something a person can do.
     */
    const typeText = useCallback(
        (text: string): void => {
            const keys = [...text].map((char) => ({ char, key: characterKey(char) }));
            if (keys.some((entry) => entry.key === null)) {
                pasteTextRef.current(text);
                return;
            }
            for (const { char, key } of keys) {
                if (key === null) continue;
                raise({ key: char, code: key.code, ...(key.shiftKey ? { shiftKey: true } : {}) });
            }
        },
        [raise]
    );

    /** A modifier was tapped: off, one-shot, or (a double tap) locked. */
    const tapModifier = useCallback(
        (modifier: StickyModifier): void => {
            const now = Date.now();
            const last = lastModifierTapRef.current;
            const since = last !== null && last.modifier === modifier ? now - last.at : null;
            lastModifierTapRef.current = { modifier, at: now };
            const current = stickyRef.current;
            setLatch({ ...current, [modifier]: nextModifierLatch(current[modifier], since) });
        },
        [setLatch]
    );

    // ── B3: the haptic tick ─────────────────────────────────────────────────────────
    //
    // The tick says "a key went", so it comes when a key ACTS (a tap's release, a swipe, a hold or
    // the first repeat firing), never when a finger lands. A finger landing on the middle is as
    // often the start of a scroll as a press, and the browser only says which after it has moved:
    // ticking on the way down buzzed every scroll of the middle with nothing typed (device round 2,
    // 2026-12-01). The drawn pressed state is what answers the finger landing.

    const vibrateRef = useRef<((ms: number) => void) | null>(null);
    vibrateRef.current = vibrate === undefined ? defaultVibrate() : vibrate;
    /** Android only, in practice: iOS has no `navigator.vibrate`, so this is a no-op there. */
    const tick = useCallback((): void => {
        vibrateRef.current?.(KEY_HAPTIC_MS);
    }, []);

    const press = useCallback(
        (key: KeyBarKey): void => {
            tick();
            // THE ONE FOCUS THE BAR IS ALLOWED, and only in one direction: the person tapped a
            // key that says "Show", which is them asking for the keyboard. With a keyboard on
            // screen the same key is a dismiss, exactly as before.
            if (key.action === 'toggleKeyboard') {
                spendLatch();
                if (keyboardShownRef.current) {
                    hideKeyboard();
                    return;
                }
                /*
                 * …and the release below is the FIRST HALF of that one focus, not a dismiss of
                 * its own (device round 6).
                 *
                 * `showKeyboard` is `engineKeyTarget(host).focus()`, and a `focus()` on the
                 * element that already holds the caret is not a focus change at all: no event is
                 * raised and no software keyboard is summoned. That is exactly the state the
                 * label is now honest about - the pane claimed the caret at mount and Android
                 * put no keyboard up for it, or the back gesture took the keyboard and left the
                 * caret - so without this the corrected label would name a key that could not
                 * work. It is also why the owner's broken version needed TWO presses and then
                 * worked: the first press was this blur, and the second was the focus that had
                 * somewhere to move from. Both halves now happen inside the one tap that asked
                 * for the keyboard.
                 */
                if (isEngineCaret()) hideKeyboard();
                showKeyboard();
                return;
            }
            if (key.modifier !== undefined) {
                tapModifier(key.modifier);
                return;
            }
            if (key.action === 'paste') {
                requestPaste();
                return;
            }
            if (key.text !== undefined) {
                typeText(key.text);
                return;
            }
            if (key.action !== undefined || key.init === undefined) return;
            sendWithLatch(key.init);
        },
        [hideKeyboard, isEngineCaret, requestPaste, sendWithLatch, showKeyboard, spendLatch, tapModifier, tick, typeText]
    );

    // ── B3: the Ctrl panel ──────────────────────────────────────────────────────────
    //
    // A long press on Ctrl opens it; a choice, a tap outside it and the system back gesture close
    // it. Back is a history entry, the same mechanism `phone/nav-history.ts` uses for the phone's
    // stack (one entry pushed per level, popped by back or by our own close), restated here rather
    // than imported because `terminal/` sits below `phone/` and must not reach up into it. The entry
    // carries its own marker ({@link KEY_PANEL_HISTORY_STATE}) and no URL, so a shell that routes
    // on history state reads the entry under it as the screen it is on.

    const [panelOpen, setPanelOpen] = useState(false);
    const panelPushedRef = useRef(false);
    const history = useMemo(() => (panelHistory === undefined ? defaultPanelHistory() : panelHistory), [panelHistory]);
    const historyRef = useRef(history);
    historyRef.current = history;

    const openPanel = useCallback((): void => {
        setPanelOpen(true);
        const target = historyRef.current;
        if (target === null || panelPushedRef.current) return;
        try {
            // The entry under it keeps its marks (see `KeyPanelHistoryLike.state`): Back from the
            // panel lands on the very screen the panel was opened over, and the phone's stack reads
            // the panel's own entry at that screen's depth.
            const under = target.state;
            const marks = typeof under === 'object' && under !== null ? (under as Record<string, unknown>) : {};
            target.pushState({ ...marks, [KEY_PANEL_HISTORY_STATE]: true }, '');
            panelPushedRef.current = true;
        } catch {
            panelPushedRef.current = false;
        }
    }, []);

    /** Close NOW, then take the entry off; the popstate that follows finds nothing to close. */
    const closePanel = useCallback((): void => {
        setPanelOpen(false);
        const owned = panelPushedRef.current;
        panelPushedRef.current = false;
        if (owned) historyRef.current?.back();
    }, []);

    useEffect(() => {
        if (history === null) return;
        const onPop = (): void => {
            if (!panelPushedRef.current) return;
            panelPushedRef.current = false;
            setPanelOpen(false);
        };
        history.addEventListener('popstate', onPop);
        return () => history.removeEventListener('popstate', onPop);
    }, [history]);

    // The panel acts on the pane the bar is aimed at; when the aim moves, it closes.
    const panelOpenRef = useRef(false);
    panelOpenRef.current = panelOpen;
    useEffect(() => {
        return () => {
            if (panelOpenRef.current) closePanel();
        };
    }, [captureRoot, closePanel]);

    const pressPanel = useCallback(
        (key: KeyBarKey): void => {
            closePanel();
            press(key);
        },
        [closePanel, press]
    );

    // ── B3: a finger on a key ───────────────────────────────────────────────────────
    //
    // Pointer events, on each key, decide what a touch was: a tap, a swipe up, a hold that repeats,
    // a hold that sends an alternate, or a hold that opens the panel. The release is where a tap
    // and a swipe are told apart, so a tap is answered on `pointerup` rather than on `click`; the
    // click the browser raises afterwards is dropped (`swallowClickRef`), and a click that comes
    // with no pointer before it (a screen reader, a switch) still presses the key.

    const gestureRef = useRef<KeyGesture | null>(null);
    const swallowClickRef = useRef<{ id: string; at: number } | null>(null);
    /** The key under a finger right now: the drawn pressed state. */
    const [pressedId, setPressedId] = useState<string | null>(null);
    /** A key whose hold has fired, which shows what it sent (Enter shows ⌃J). */
    const [heldId, setHeldId] = useState<string | null>(null);

    /** End the gesture in flight, if any, with nothing sent. Returns it. */
    const dropGesture = useCallback((): KeyGesture | null => {
        const gesture = gestureRef.current;
        if (gesture === null) return null;
        gestureRef.current = null;
        gesture.cancel?.();
        gesture.cancel = null;
        setPressedId(null);
        setHeldId(null);
        return gesture;
    }, []);

    // No timer outlives the bar: a repeat must not keep typing into a pane after a re-aim.
    useEffect(
        () => () => {
            gestureRef.current?.cancel?.();
            gestureRef.current = null;
        },
        []
    );

    const beginKey = useCallback(
        (key: KeyBarKey, event: ReactPointerEvent<HTMLElement>): void => {
            // The caret stays where it is (see `suppressFocus`).
            event.preventDefault();
            // A second finger on another key ends the first one's gesture, with nothing sent.
            dropGesture();
            swallowClickRef.current = null;
            const gesture: KeyGesture = {
                key,
                pointerId: pointerIdOf(event),
                x0: event.clientX,
                y0: event.clientY,
                dx: 0,
                dy: 0,
                fired: false,
                latch: null,
                cancel: null
            };
            gestureRef.current = gesture;
            setPressedId(key.id);
            // Touch pointers are captured to their target already; this makes it explicit, so a
            // swipe that leaves the key's box upwards still reports its release here.
            try {
                event.currentTarget.setPointerCapture?.(event.pointerId);
            } catch {
                // A pointer that is already gone, or a platform with no capture: the release
                // still bubbles to the key in the common case, and `click` is the fallback.
            }
            const later = (ms: number, run: () => void): void => {
                const handle = setTimeout(() => {
                    gesture.cancel = null;
                    if (gestureRef.current === gesture) run();
                }, ms);
                gesture.cancel = () => clearTimeout(handle);
            };
            const hold = key.hold;
            if (hold === 'repeat' && key.init !== undefined) {
                const init = key.init;
                const repeat = (count: number): void => {
                    later(count === 0 ? KEY_REPEAT_DELAY_MS : repeatIntervalMs(count), () => {
                        // The first repeat spends the one-shots and every repeat of this hold
                        // keeps them: a held ⌃← is a run of ⌃←, as on a physical keyboard.
                        if (gesture.latch === null) {
                            gesture.latch = armedModifiers(stickyRef.current);
                            spendLatch();
                            // One tick as the hold starts typing, not one per repeat.
                            tick();
                        }
                        gesture.fired = true;
                        raise(withSticky(init, gesture.latch, kitty()));
                        repeat(count + 1);
                    });
                };
                repeat(0);
            } else if (hold !== undefined && hold !== 'repeat') {
                later(KEY_HOLD_MS, () => {
                    gesture.fired = true;
                    tick();
                    setHeldId(key.id);
                    sendWithLatch(hold.init);
                });
            } else if (key.panel === true) {
                later(KEY_HOLD_MS, () => {
                    gesture.fired = true;
                    tick();
                    setPressedId(null);
                    openPanel();
                });
            }
        },
        [dropGesture, kitty, openPanel, raise, sendWithLatch, spendLatch, tick]
    );

    const moveKey = useCallback((event: ReactPointerEvent<HTMLElement>): void => {
        const gesture = gestureRef.current;
        if (gesture === null || pointerIdOf(event) !== gesture.pointerId) return;
        gesture.dx = event.clientX - gesture.x0;
        gesture.dy = event.clientY - gesture.y0;
        // A finger on its way somewhere is not holding: the hold (or the first repeat) is off.
        // A repeat that has started keeps going until the finger lifts.
        if (!gesture.fired && gesture.cancel !== null && Math.hypot(gesture.dx, gesture.dy) > KEY_HOLD_SLOP_PX) {
            gesture.cancel();
            gesture.cancel = null;
        }
    }, []);

    const endKey = useCallback(
        (event: ReactPointerEvent<HTMLElement>): void => {
            const gesture = gestureRef.current;
            if (gesture === null || pointerIdOf(event) !== gesture.pointerId) return;
            gesture.dx = event.clientX - gesture.x0;
            gesture.dy = event.clientY - gesture.y0;
            dropGesture();
            swallowClickRef.current = { id: gesture.key.id, at: Date.now() };
            if (gesture.fired) return;
            const kind = classifyKeyGesture(gesture.dx, gesture.dy);
            if (kind === 'tap') press(gesture.key);
            else if (kind === 'up' && gesture.key.up !== undefined) {
                tick();
                sendWithLatch(gesture.key.up.init);
            }
        },
        [dropGesture, press, sendWithLatch, tick]
    );

    /** The browser took the touch (the middle's horizontal scroll): nothing is sent. */
    const cancelKey = useCallback((): void => {
        dropGesture();
    }, [dropGesture]);

    const clickKey = useCallback(
        (key: KeyBarKey): void => {
            const swallow = swallowClickRef.current;
            swallowClickRef.current = null;
            if (swallow !== null && swallow.id === key.id && Date.now() - swallow.at <= CLICK_AFTER_RELEASE_MS) return;
            const gesture = gestureRef.current;
            if (gesture !== null && gesture.key.id === key.id) {
                // A click with no release before it: a platform that folded the release into the
                // click. The click IS the release, and a hold that already acted sends nothing more.
                dropGesture();
                if (gesture.fired) return;
            }
            press(key);
        },
        [dropGesture, press]
    );

    // ── B3: the middle's edges ──────────────────────────────────────────────────────
    //
    // The middle scrolls, and a fade on an edge says there is more past it (agentboard, Moshpit):
    // without one, a person sees two or three keys and has no reason to think there are twelve.

    const middleRef = useRef<HTMLDivElement | null>(null);
    const [fade, setFade] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });
    const measureFade = useCallback((): void => {
        const middle = middleRef.current;
        if (middle === null) return;
        const left = middle.scrollLeft > 1;
        const right = middle.scrollLeft + middle.clientWidth < middle.scrollWidth - 1;
        setFade((previous) => (previous.left === left && previous.right === right ? previous : { left, right }));
    }, []);
    // A new set starts at its first key: the keys a set leads with are the ones it is for. So does
    // a set the person has just rearranged in Settings.
    useLayoutEffect(() => {
        const middle = middleRef.current;
        if (middle !== null) middle.scrollLeft = 0;
    }, [set, middleSignature]);
    useLayoutEffect(() => {
        measureFade();
    }, [set, middleSignature, keyboardShown, withToggle, measureFade]);
    useEffect(() => {
        const win = (globalThis as { window?: Window }).window;
        win?.addEventListener('resize', measureFade);
        return () => win?.removeEventListener('resize', measureFade);
    }, [measureFade]);

    const maskImage =
        fade.left || fade.right
            ? `linear-gradient(to right, ${fade.left ? 'transparent 0, black 18px' : 'black 0'}, ${fade.right ? 'black calc(100% - 22px), transparent 100%' : 'black 100%'})`
            : undefined;

    /** One key on the bar. `zone` decides what a horizontal drag on it is (see the middle). */
    const renderKey = (key: KeyBarKey, zone: 'end' | 'middle'): ReactElement => {
        // The keyboard key is one button with two faces, and which one it wears comes from
        // whether a keyboard is measurably on screen (device round 6, the state above). Its
        // `aria-pressed` means "the software keyboard is up", which is the state the label
        // describes.
        const toggle = key.action === 'toggleKeyboard';
        const face = !toggle ? key : keyboardShown ? KEYBOARD_TOGGLE_HIDE : KEYBOARD_TOGGLE_SHOW;
        const latch: ModifierLatch = key.modifier === undefined ? 'off' : latches[key.modifier];
        const pressed = toggle ? keyboardShown : key.modifier === undefined ? undefined : latch !== 'off';
        const down = pressedId === key.id;
        // A hold that has fired shows what it sent: Enter reads ⌃J until the finger lifts.
        const alternate = typeof key.hold === 'object' ? key.hold : undefined;
        const label = heldId === key.id && alternate !== undefined ? alternate.label : face.label;
        return (
            <button
                key={key.id}
                type="button"
                data-testid={`terminal-key-${key.id}-${paneID}`}
                {...{ [KEY_ATTR]: key.id }}
                {...(key.modifier !== undefined ? { 'data-modifier-state': latch } : {})}
                // The drawn pressed state, as a fact the audit and the tests can read.
                {...(down ? { 'data-pressed': '' } : {})}
                aria-label={face.name}
                aria-pressed={pressed}
                {...(key.panel === true ? { 'aria-haspopup': 'dialog' as const, 'aria-expanded': panelOpen } : {})}
                title={latch === 'locked' ? `${face.name} is locked; tap to release it` : face.title}
                /*
                 * THE TAP MUST NOT TAKE THE CARET, and if it takes it anyway nothing breaks.
                 * `beginKey` cancels the pointer-down, which is what suppresses the focus change on
                 * every platform that honours it, and `tabIndex={-1}` keeps the key out of the
                 * sequential focus order for the rest. There is no restore behind them any more:
                 * handing the caret back is how the previous cut summoned the software keyboard on
                 * every tap (device round 3), and a key reaches the engine whether or not the
                 * textarea is focused. `onMouseDown` covers a browser with no pointer events.
                 */
                tabIndex={-1}
                onPointerDown={(event) => beginKey(key, event)}
                onPointerMove={moveKey}
                onPointerUp={endKey}
                onPointerCancel={cancelKey}
                onMouseDown={suppressFocus}
                // A long press is a hold here, never the platform's context menu or callout.
                onContextMenu={(event) => event.preventDefault()}
                onClick={() => clickKey(key)}
                className="relative flex h-full shrink-0 items-center justify-center"
                style={{
                    padding: 0,
                    border: 0,
                    background: 'transparent',
                    /*
                     * The fixed ends take every gesture themselves (`none`): a swipe up on an arrow
                     * is the arrow's, and there is nothing under the bar to pan. A middle key lets
                     * a HORIZONTAL drag through to the middle's scroll (`pan-x`), which the browser
                     * then owns (a `pointercancel` here, so nothing is sent), and keeps a vertical
                     * one, which is the swipe up. Neither allows a double-tap zoom, so a fast
                     * second tap is a second key.
                     */
                    touchAction: zone === 'middle' ? 'pan-x' : 'none'
                }}
            >
                <KeyCap keyDef={key} label={label} down={down} latch={latch} />
            </button>
        );
    };

    /** One key in the Ctrl panel: a plain tap target, since the panel has no gestures of its own. */
    const renderPanelKey = (key: KeyBarKey): ReactElement => {
        const latch: ModifierLatch = key.modifier === undefined ? 'off' : latches[key.modifier];
        return (
            <button
                key={key.id}
                type="button"
                data-testid={`terminal-panel-key-${key.id}-${paneID}`}
                {...{ [KEY_PANEL_ITEM_ATTR]: key.id }}
                aria-label={key.name}
                aria-pressed={key.modifier === undefined ? undefined : latch !== 'off'}
                title={key.title}
                tabIndex={-1}
                onPointerDown={(event) => event.preventDefault()}
                onMouseDown={suppressFocus}
                onClick={() => pressPanel(key)}
                className="flex min-w-0 items-center justify-center rounded-lg text-sm font-semibold whitespace-nowrap active:brightness-150"
                style={{
                    height: KEY_BAR_KEY_SIZE_PX,
                    padding: '0 8px',
                    border: `1px solid ${latch === 'off' ? KEY_BORDER : tokens.accent}`,
                    backgroundColor: latch === 'off' ? KEY_FILL : latch === 'once' ? KEY_FILL_ONCE : tokens.accent,
                    color: latch === 'locked' ? tokens.windowBackground : tokens.textPrimary,
                    touchAction: 'manipulation'
                }}
            >
                {key.label}
            </button>
        );
    };

    const commands = KEY_PANEL_COMMANDS[set];

    return (
        <>
            {/*
             * The two transient surfaces sit ABOVE the bar and OVER the terminal, absolutely
             * positioned against the content area's own `relative` (the pane root's, until C9 put
             * one bar at the window's bottom). Deliberately not in flow: the bar's height is a
             * contract C2 and C3 lay out against, and a pill that changed the grid's height would
             * resize every PTY for fifteen seconds and then resize them back.
             */}
            {offer !== null ? (
                <div
                    data-testid={`terminal-copy-pill-${paneID}`}
                    {...{ [COPY_PILL_ATTR]: '' }}
                    role="status"
                    className="absolute right-2 left-2 z-10 flex items-center justify-center gap-2"
                    style={{ bottom: KEY_BAR_HEIGHT_PX + 8 }}
                >
                    {offer.url !== undefined ? (
                        <>
                            {/*
                             * A plain link rather than `window.open` from a handler: the tap on
                             * it is the gesture a phone browser opens a tab for, and it opens in
                             * this phone's browser, not on the daemon's machine.
                             */}
                            <a
                                href={offer.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                data-testid={`terminal-link-pill-open-${paneID}`}
                                aria-label={`Open ${offer.url}`}
                                onPointerDown={suppressFocus}
                                onMouseDown={suppressFocus}
                                onClick={dropOffer}
                                className="flex min-w-0 items-center justify-center overflow-hidden rounded-full px-4 text-sm font-medium text-ellipsis whitespace-nowrap no-underline shadow-lg"
                                style={{
                                    height: KEY_BAR_KEY_SIZE_PX,
                                    border: `1px solid ${tokens.divider}`,
                                    backgroundColor: tokens.accent,
                                    color: tokens.windowBackground
                                }}
                            >
                                {`Open ${linkCaption(offer.url, 28)}`}
                            </a>
                            <button
                                type="button"
                                data-testid={`terminal-copy-pill-button-${paneID}`}
                                aria-label="Copy the link to the clipboard"
                                onPointerDown={suppressFocus}
                                onMouseDown={suppressFocus}
                                onClick={takeOffer}
                                className="flex shrink-0 items-center justify-center rounded-full px-4 text-sm font-medium whitespace-nowrap shadow-lg"
                                style={{
                                    height: KEY_BAR_KEY_SIZE_PX,
                                    border: `1px solid ${tokens.divider}`,
                                    backgroundColor: tokens.headerBackground,
                                    color: tokens.textPrimary
                                }}
                            >
                                Copy link
                            </button>
                        </>
                    ) : (
                        <button
                            type="button"
                            data-testid={`terminal-copy-pill-button-${paneID}`}
                            aria-label={`Copy ${String(offer.bytes)} bytes to the clipboard`}
                            title="A program in this pane copied text; tap to put it on this phone's clipboard"
                            onPointerDown={suppressFocus}
                            onMouseDown={suppressFocus}
                            onClick={takeOffer}
                            className="flex items-center justify-center rounded-full px-4 text-sm font-medium whitespace-nowrap shadow-lg"
                            style={{
                                height: KEY_BAR_KEY_SIZE_PX,
                                border: `1px solid ${tokens.divider}`,
                                backgroundColor: tokens.accent,
                                color: tokens.windowBackground
                            }}
                        >
                            {`Copy ${String(offer.bytes)} bytes`}
                        </button>
                    )}
                </div>
            ) : null}
            {pasteFieldOpen ? (
                <div
                    data-testid={`terminal-paste-field-${paneID}`}
                    {...{ [PASTE_FIELD_ATTR]: '' }}
                    className="absolute right-2 left-2 z-10 flex items-center gap-2 rounded p-2"
                    style={{
                        bottom: KEY_BAR_HEIGHT_PX + 8,
                        border: `1px solid ${tokens.divider}`,
                        backgroundColor: tokens.headerBackground
                    }}
                >
                    <textarea
                        ref={pasteFieldRef}
                        data-testid={`terminal-paste-input-${paneID}`}
                        aria-label="Paste here"
                        placeholder="Paste here"
                        rows={1}
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck={false}
                        className="min-w-0 flex-1 rounded px-2 text-sm"
                        style={{
                            height: KEY_BAR_KEY_SIZE_PX,
                            border: `1px solid ${tokens.divider}`,
                            backgroundColor: tokens.surfaceBackground,
                            color: tokens.textPrimary
                        }}
                        onPaste={(event) => {
                            // The platform's own paste, which is the one gesture that always
                            // works: take the text off the event rather than off the field, so
                            // nothing depends on the insertion having landed yet.
                            const text = event.clipboardData.getData('text/plain');
                            event.preventDefault();
                            acceptFallbackPaste(text);
                        }}
                        onKeyDown={(event) => {
                            // The field is not the terminal, so its keys are its own: Enter sends
                            // what is in it (a platform that inserted without a `paste` event),
                            // Escape gives up. Both stop here.
                            if (event.key === 'Escape') {
                                event.preventDefault();
                                event.stopPropagation();
                                setPasteFieldOpen(false);
                                return;
                            }
                            if (event.key === 'Enter' && !event.shiftKey) {
                                event.preventDefault();
                                event.stopPropagation();
                                acceptFallbackPaste(event.currentTarget.value);
                            }
                        }}
                    />
                    <button
                        type="button"
                        data-testid={`terminal-paste-cancel-${paneID}`}
                        aria-label="Cancel paste"
                        title="Cancel paste"
                        onPointerDown={(event) => event.preventDefault()}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => setPasteFieldOpen(false)}
                        className="flex shrink-0 items-center justify-center rounded"
                        style={{
                            minWidth: KEY_BAR_KEY_SIZE_PX,
                            height: KEY_BAR_KEY_SIZE_PX,
                            border: `1px solid ${tokens.divider}`,
                            backgroundColor: tokens.surfaceBackground,
                            color: tokens.textPrimary
                        }}
                    >
                        {'×'}
                    </button>
                </div>
            ) : null}
            {panelOpen ? (
                <>
                    {/*
                     * The outside tap: a clear layer over the whole window, under the panel. It
                     * CONSUMES the tap that closes the panel, so that tap cannot also reach the
                     * terminal (a click in a mouse-reporting TUI, or a keyboard nobody asked for).
                     */}
                    <div
                        data-testid={`terminal-key-panel-scrim-${paneID}`}
                        aria-hidden
                        className="fixed inset-0"
                        style={{ zIndex: 20, touchAction: 'none' }}
                        onPointerDown={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            closePanel();
                        }}
                    />
                    <div
                        data-testid={`terminal-key-panel-${paneID}`}
                        {...{ [KEY_PANEL_ATTR]: set }}
                        role="dialog"
                        aria-label="More keys"
                        className="absolute right-2 left-2 flex flex-col gap-2 overflow-y-auto rounded-2xl p-2 shadow-lg"
                        style={{
                            zIndex: 30,
                            bottom: KEY_BAR_HEIGHT_PX + 6,
                            maxHeight: '70vh',
                            border: `1px solid ${tokens.divider}`,
                            backgroundColor: tokens.headerBackground,
                            userSelect: 'none',
                            WebkitUserSelect: 'none'
                        }}
                    >
                        {/* ⌃ combos with Alt and Paste at the ends of the two rows: six columns. */}
                        <div className="grid gap-1.5" style={{ gridTemplateColumns: 'repeat(6, minmax(0, 1fr))' }}>
                            {[
                                ...KEY_PANEL_CONTROL_KEYS.slice(0, 5),
                                KEY_PANEL_EXTRA_KEYS[0],
                                ...KEY_PANEL_CONTROL_KEYS.slice(5),
                                KEY_PANEL_EXTRA_KEYS[1]
                            ]
                                .filter((key): key is KeyBarKey => key !== undefined)
                                .map(renderPanelKey)}
                        </div>
                        <div className="grid gap-1.5" style={{ gridTemplateColumns: 'repeat(6, minmax(0, 1fr))' }}>
                            {KEY_PANEL_FUNCTION_KEYS.map(renderPanelKey)}
                        </div>
                        {commands.length > 0 ? (
                            <div className="flex flex-col gap-1">
                                <span className="px-1 text-[11px] font-semibold tracking-wide uppercase" style={{ color: tokens.textTertiary }}>
                                    {set === 'claude' ? 'Claude Code' : 'Codex'}
                                </span>
                                <div className="flex flex-wrap gap-1.5">{commands.map((command) => renderPanelKey(commandKey(command)))}</div>
                            </div>
                        ) : null}
                    </div>
                </>
            ) : null}
            <div
                data-testid={`terminal-key-bar-${paneID}`}
                {...{ [KEY_BAR_ATTR]: '' }}
                data-key-set={set}
                role="toolbar"
                aria-label="Terminal keys"
                aria-orientation="horizontal"
                className="flex w-full shrink-0 items-stretch"
                style={{
                    height: KEY_BAR_HEIGHT_PX,
                    gap: KEY_BAR_GAP_PX,
                    paddingLeft: KEY_BAR_GAP_PX,
                    paddingRight: KEY_BAR_GAP_PX,
                    boxSizing: 'border-box',
                    borderTop: `1px solid ${tokens.divider}`,
                    backgroundColor: tokens.headerBackground,
                    // A hold is a hold: no text selection, no loupe and no iOS callout on the keys.
                    userSelect: 'none',
                    WebkitUserSelect: 'none',
                    WebkitTouchCallout: 'none'
                }}
            >
                <div className="flex shrink-0 items-stretch" style={{ gap: KEY_BAR_GAP_PX }}>
                    {KEY_BAR_LEFT_KEYS.map((key) => renderKey(key, 'end'))}
                </div>
                {/*
                 * The middle: the only part that scrolls. A horizontal drag scrolls it (`pan-x`); a
                 * vertical one is left to the key under the finger, which is the swipe up.
                 */}
                <div
                    className="flex min-w-0 flex-1"
                    style={{ borderLeft: `1px solid ${tokens.divider}`, borderRight: `1px solid ${tokens.divider}` }}
                >
                    <div
                        ref={middleRef}
                        {...{ [KEY_MIDDLE_ATTR]: set }}
                        onScroll={measureFade}
                        className="flex h-full min-w-0 flex-1 items-stretch overflow-x-auto"
                        style={{
                            gap: KEY_BAR_GAP_PX,
                            paddingLeft: KEY_BAR_GAP_PX,
                            paddingRight: KEY_BAR_GAP_PX,
                            touchAction: 'pan-x',
                            scrollbarWidth: 'none',
                            overscrollBehaviorX: 'contain',
                            ...(maskImage === undefined ? {} : { maskImage, WebkitMaskImage: maskImage })
                        }}
                    >
                        {middleKeys.map((key) => renderKey(key, 'middle'))}
                    </div>
                </div>
                <div className="flex shrink-0 items-stretch" style={{ gap: KEY_BAR_GAP_PX }}>
                    <div className="flex shrink-0 items-stretch" style={{ gap: KEY_ARROW_GAP_PX }}>
                        {KEY_BAR_RIGHT_KEYS.filter((key) => key.width === 'arrow').map((key) => renderKey(key, 'end'))}
                    </div>
                    {KEY_BAR_RIGHT_KEYS.filter((key) => key.width !== 'arrow').map((key) => renderKey(key, 'end'))}
                    {onDone === undefined ? null : (
                        <button
                            type="button"
                            data-testid={`terminal-key-${KEY_BAR_DONE_ID}-${paneID}`}
                            {...{ [KEY_ATTR]: KEY_BAR_DONE_ID }}
                            aria-label="Done"
                            title="Done: back to the message field"
                            // Never takes the caret: Done blurs the engine itself.
                            tabIndex={-1}
                            onPointerDown={(event) => event.preventDefault()}
                            onMouseDown={(event) => event.preventDefault()}
                            onContextMenu={(event) => event.preventDefault()}
                            onClick={onDone}
                            className="relative flex h-full shrink-0 items-center justify-center"
                            style={{ padding: 0, border: 0, background: 'transparent', touchAction: 'none' }}
                        >
                            <DoneCap />
                        </button>
                    )}
                </div>
            </div>
        </>
    );
}
