/**
 * The phone key bar (C1, docs/MOBILE-PLAN.md §4).
 *
 * Two halves, and the first one is the reason the second one is allowed to be small.
 *
 * **The bytes are measured against the REAL engine.** The routing decision in MOBILE-PLAN.md §7
 * says a synthesized `KeyboardEvent` on the engine's own textarea is byte-identical to a physical
 * key; a test that asserts that against a fake proves nothing, because the fake has no encoder.
 * So this file opens the vendored ghostty-web (its WASM loads in Node perfectly well) over a stub
 * 2D context - the ONLY thing jsdom is missing - and reads the bytes off `renderer.onData`. What
 * comes out is libghostty's own key encoder, with DECCKM synced from the live VT, which is the
 * whole claim.
 *
 * The second half is the component: what renders, when, and what a tap does to the caret. That
 * runs on the fake renderer like every other pane test.
 *
 * C9 moved WHERE the bar is mounted and nothing else: it is the window's now, hung off the content
 * row by `PhoneKeyBar`, so the second half's harness renders that composition (a row, a pane, the
 * bar) instead of a pane alone. Every assertion below is the one it was. Where the bar SITS and
 * which pane it acts on are `PhoneKeyBar.test.tsx`'s.
 */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { bindKeyboardViewport } from '../chrome/keyboard-viewport';
import { CLIPBOARD_WRITE_MESSAGE, createClipboardWriteHandler, offerLink, resetClipboardOffersForTests } from '../state/clipboard';
import {
    COPY_PILL_TIMEOUT_MS,
    KEY_BAR_CATALOG,
    KEY_BAR_HEIGHT_PX,
    KEY_BAR_KEYS,
    KEY_CAP_HEIGHT_PX,
    KEY_HOLD_MS,
    KEY_MIDDLE_ATTR,
    KEY_SWIPE_MIN_PX,
    KeyBar,
    MODIFIER_LOCK_WINDOW_MS,
    characterKey,
    dispatchPaste,
    keyBarKeys,
    withSticky,
    type KeyBarProps
} from './KeyBar';
import { KITTY_DISAMBIGUATE, KITTY_REPORT_ALL_KEYS } from './kitty-keyboard';
import { PHONE_CONTENT_AREA_ATTR, PHONE_KEYBOARD_INSET_ATTR, PHONE_KEY_BAR_SLOT_ATTR, PhoneKeyBar } from './PhoneKeyBar';
import { TerminalPane } from './TerminalPane';
import { createTerminalRenderer } from './renderer';
import { createFakePhoneWindow, createFakePtyApi, createFakeRendererFactory, installFakeResizeObserver, type FakePhoneWindow } from './testing';

// ── the stub canvas ─────────────────────────────────────────────────────────────────
//
// jsdom throws "Not implemented: HTMLCanvasElement.prototype.getContext" without the optional
// `canvas` package, and that single hole is all that stops the engine opening here: the WASM
// initialises, the Terminal constructs, the input handler attaches and the encoder runs. A
// no-op context lets `open()` through so the KEY PATH can be measured. Nothing about painting is
// asserted here - the audit's terminal steps own pixels, and this file owns bytes.

let realGetContext: unknown;
let realRaf: unknown;
let realCaf: unknown;

function installStubCanvas(): void {
    const context = new Proxy({} as Record<string, unknown>, {
        get(target, property) {
            if (property in target) return target[property as string];
            if (property === 'measureText') {
                return () => ({ width: 8, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
            }
            if (property === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
            if (property === 'createLinearGradient') return () => ({ addColorStop: () => undefined });
            if (property === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
            return () => undefined;
        },
        set(target, property, value) {
            target[property as string] = value;
            return true;
        }
    });
    realGetContext = HTMLCanvasElement.prototype.getContext;
    (HTMLCanvasElement.prototype as unknown as Record<string, unknown>)['getContext'] = (): unknown => context;
    const global = globalThis as Record<string, unknown>;
    realRaf = global['requestAnimationFrame'];
    realCaf = global['cancelAnimationFrame'];
    global['requestAnimationFrame'] = (callback: FrameRequestCallback): number =>
        setTimeout(() => callback(0), 0) as unknown as number;
    global['cancelAnimationFrame'] = (handle: number): void => clearTimeout(handle);
}

function restoreCanvas(): void {
    (HTMLCanvasElement.prototype as unknown as Record<string, unknown>)['getContext'] = realGetContext;
    const global = globalThis as Record<string, unknown>;
    global['requestAnimationFrame'] = realRaf;
    global['cancelAnimationFrame'] = realCaf;
}

/** Bytes as hex pairs, so a failure reads like a wire dump instead of like mojibake. */
function hex(data: string): string {
    return [...new TextEncoder().encode(data)].map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
}

const ESC = '';

describe('the key bar routes through the ENGINE: bytes off a real ghostty-web', () => {
    beforeAll(installStubCanvas);
    afterAll(restoreCanvas);

    let host: HTMLElement;
    let renderer: ReturnType<typeof createTerminalRenderer>;
    let out: string[];

    beforeEach(async () => {
        host = document.createElement('div');
        document.body.appendChild(host);
        renderer = createTerminalRenderer({ cols: 40, rows: 8 });
        await renderer.open(host);
        out = [];
        renderer.onData((data) => out.push(data));
    });

    afterEach(() => {
        renderer.dispose();
        host.remove();
    });

    /** Let the VT parse a mode change before the next key is encoded. */
    async function writeAndSettle(data: string): Promise<void> {
        renderer.write(data);
        await new Promise((resolve) => setTimeout(resolve, 20));
    }

    it('opens the vendored engine and finds its hidden textarea to dispatch on', () => {
        expect(renderer.engine).toBe('ghostty');
        expect(host.querySelector('textarea')).not.toBeNull();
        expect(host.querySelector('canvas')).not.toBeNull();
    });

    /**
     * The byte table the brief asked for, in NORMAL mode.
     *
     * These are the legacy encodings ghostty produces for a physical key, and every one of them
     * comes out of the WASM encoder here without this repo writing a single escape sequence.
     */
    it.each([
        ['esc', { key: 'Escape', code: 'Escape' }, ESC],
        ['tab', { key: 'Tab', code: 'Tab' }, '\t'],
        ['up', { key: 'ArrowUp', code: 'ArrowUp' }, `${ESC}[A`],
        ['down', { key: 'ArrowDown', code: 'ArrowDown' }, `${ESC}[B`],
        ['right', { key: 'ArrowRight', code: 'ArrowRight' }, `${ESC}[C`],
        ['left', { key: 'ArrowLeft', code: 'ArrowLeft' }, `${ESC}[D`],
        ['home', { key: 'Home', code: 'Home' }, `${ESC}[H`],
        ['end', { key: 'End', code: 'End' }, `${ESC}[F`],
        ['minus', { key: '-', code: 'Minus' }, '-'],
        ['slash', { key: '/', code: 'Slash' }, '/'],
        ['pipe', { key: '|', code: 'Backslash', shiftKey: true }, '|'],
        ['ctrl+c', { key: 'c', code: 'KeyC', ctrlKey: true }, '']
    ])('%s encodes to the bytes a physical key produces', (_id, init, expected) => {
        expect(renderer.dispatchKey(init)).toBe(true);
        expect(hex(out.join(''))).toBe(hex(expected));
    });

    /** Ctrl+C is the interrupt the live step taps, and 0x03 is the only acceptable answer. */
    it('Ctrl+C is one byte, 0x03', () => {
        renderer.dispatchKey({ key: 'c', code: 'KeyC', ctrlKey: true });
        expect(out.join('')).toBe('');
        expect(hex(out.join(''))).toBe('03');
    });

    /**
     * APPLICATION CURSOR MODE, which is the whole reason the bar sends keys and not bytes.
     *
     * `ESC [ ? 1 h` is DECCKM. The engine syncs it into the encoder before every encode
     * (`input-handler.ts:436-439`), so the same tap that produced `CSI A` a moment ago produces
     * `SS3 A` now, and the bar never learns that either mode exists.
     */
    it('ArrowUp follows DECCKM: CSI A normally, SS3 A under application-cursor mode', async () => {
        renderer.dispatchKey({ key: 'ArrowUp', code: 'ArrowUp' });
        expect(hex(out.join(''))).toBe(hex(`${ESC}[A`));

        out.length = 0;
        await writeAndSettle(`${ESC}[?1h`);
        renderer.dispatchKey({ key: 'ArrowUp', code: 'ArrowUp' });
        expect(hex(out.join(''))).toBe(hex(`${ESC}OA`));

        out.length = 0;
        await writeAndSettle(`${ESC}[?1l`);
        renderer.dispatchKey({ key: 'ArrowUp', code: 'ArrowUp' });
        expect(hex(out.join(''))).toBe(hex(`${ESC}[A`));
    });

    it('every arrow follows DECCKM, not just Up', async () => {
        await writeAndSettle(`${ESC}[?1h`);
        for (const [code, letter] of [
            ['ArrowUp', 'A'],
            ['ArrowDown', 'B'],
            ['ArrowRight', 'C'],
            ['ArrowLeft', 'D']
        ] as const) {
            out.length = 0;
            renderer.dispatchKey({ key: code, code });
            expect(hex(out.join(''))).toBe(hex(`${ESC}O${letter}`));
        }
    });

    /**
     * IDENTICAL, not merely equivalent: the same `KeyboardEvent` raised by hand at the textarea -
     * which is what the browser does for a physical key - produces the same bytes.
     */
    it('produces exactly what a hand-raised event on the textarea produces', () => {
        const area = host.querySelector('textarea') as HTMLTextAreaElement;
        for (const key of KEY_BAR_KEYS) {
            if (key.init === undefined) continue;
            out.length = 0;
            renderer.dispatchKey(key.init);
            const viaBar = out.join('');

            out.length = 0;
            area.dispatchEvent(new KeyboardEvent('keydown', { ...key.init, bubbles: true, cancelable: true }));
            const viaDom = out.join('');

            expect(`${key.id}: ${hex(viaBar)}`).toBe(`${key.id}: ${hex(viaDom)}`);
            expect(viaBar.length).toBeGreaterThan(0);
        }
    });

    it('answers false rather than throwing once the renderer is gone', () => {
        renderer.dispose();
        expect(renderer.dispatchKey({ key: 'Escape', code: 'Escape' })).toBe(false);
    });

    /**
     * C4 - PASTE, and the reason it is a `paste` event rather than a `write()`.
     *
     * The bracketed-paste envelope is not the bar's decision and must not be: the vendored
     * engine's textarea paste listener calls `Terminal.paste()`, which asks the live WASM
     * terminal `hasBracketedPaste()` and wraps or does not (`terminal.ts:596-604`, `:724-741`).
     * Both answers are measured here off the same call, with DEC 2004 flipped in between.
     */
    it('pastes bare with DEC 2004 off and wrapped with it on, off one call', async () => {
        const area = host.querySelector('textarea') as HTMLTextAreaElement;

        expect(dispatchPaste(area, 'PAYLOAD')).toBe(true);
        expect(hex(out.join(''))).toBe(hex('PAYLOAD'));

        out.length = 0;
        await writeAndSettle(`${ESC}[?2004h`);
        dispatchPaste(area, 'PAYLOAD');
        expect(hex(out.join(''))).toBe(hex(`${ESC}[200~PAYLOAD${ESC}[201~`));

        out.length = 0;
        await writeAndSettle(`${ESC}[?2004l`);
        dispatchPaste(area, 'PAYLOAD');
        expect(hex(out.join(''))).toBe(hex('PAYLOAD'));
    });

    it('carries a multi-line paste through in one envelope', async () => {
        const area = host.querySelector('textarea') as HTMLTextAreaElement;
        await writeAndSettle(`${ESC}[?2004h`);
        dispatchPaste(area, 'alpha\nbeta\ngamma');
        expect(out.join('')).toBe(`${ESC}[200~alpha\nbeta\ngamma${ESC}[201~`);
    });

    it('is a no-op for empty text and for a target that is gone', () => {
        const area = host.querySelector('textarea') as HTMLTextAreaElement;
        expect(dispatchPaste(area, '')).toBe(false);
        expect(dispatchPaste(null, 'PAYLOAD')).toBe(false);
        expect(out).toEqual([]);
    });

    /**
     * WHY THE RESCUE BELOW IS LOAD-BEARING, and why the owner's phone lost Enter but kept
     * Backspace. Nothing of the bar is mounted here: this is the engine, on its own.
     *
     * A named key with no `code` falls off `KEY_MAP` (`input-handler.ts:389`) and then off the
     * vendor fallback under it, which rescues a single-scalar PRINTABLE and nothing else
     * (`:391-411`); a line-break `beforeinput` is ignored by `handleBeforeInput`, which forwards
     * `insertText` alone. The same key WITH a `code` is encoded normally - so Backspace arriving
     * at the PTY as `^?` on Android is evidence that Chrome sends it with a real `code`, and
     * Enter arriving as nothing is evidence that it does not.
     */
    it('drops a named key that has no code, and takes the same key when it has one', () => {
        const area = host.querySelector('textarea') as HTMLTextAreaElement;
        const press = (init: KeyboardEventInit): void => {
            area.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
        };

        press({ key: 'Enter', code: '' });
        press({ key: 'Backspace', code: '' });
        press({ key: 'ArrowUp', code: '' });
        area.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: null, inputType: 'insertLineBreak' }));
        expect(hex(out.join(''))).toBe('');

        press({ key: 'Backspace', code: 'Backspace' });
        expect(hex(out.join(''))).toBe('7f');
    });

    /**
     * #171'S PREMISE, MEASURED RATHER THAN ASSUMED. Nothing of the bar is mounted here either.
     *
     * The ticket is "an em dash cannot be typed", and the fix is in the kitty encoder alone. That
     * is only correct if a pane with no protocol negotiated already types the character, so it is
     * asserted at the real engine: with ⌥ held, `key` carries the glyph the macOS layout composed
     * and `input-handler.ts` passes it to the WASM encoder as the key's utf8. No ESC prefix joins
     * it, because nothing in this port or the vendored engine ever sets `ALT_ESC_PREFIX` (DEC
     * 1036) - the same measurement the Alt latch case below pins for `x`.
     *
     * `macos-option-as-alt` is not read anywhere on this path and must not be: the legacy path was
     * never broken, so the setting has nothing to gate here (`TerminalPane.kitty.test.tsx` asserts
     * the pane end of that, at both values with the flags at zero).
     */
    it('types an ⌥-composed character as its own UTF-8, which is why only the kitty path needed fixing (#171)', () => {
        const area = host.querySelector('textarea') as HTMLTextAreaElement;
        const press = (init: KeyboardEventInit): void => {
            area.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
        };

        // ⌥⇧- on a US layout: U+2014, the character the ticket asked for.
        press({ key: '\u2014', code: 'Minus', altKey: true, shiftKey: true });
        expect(hex(out.join(''))).toBe('e2 80 94');

        // ⌥b on the same layout, the key the other value of the setting is about.
        out.length = 0;
        press({ key: '\u222B', code: 'KeyB', altKey: true });
        expect(hex(out.join(''))).toBe(hex('\u222B'));
    });
});

// ── the soft keyboard's own shapes, measured at the same engine ──────────────────────

/**
 * THE DEVICE ROUND'S TWO FAILURES, as bytes.
 *
 * On the owner's Android phone (round 2, 2026-09-03, `stty -icanon -echo min 1; cat -v`) a latched
 * Ctrl then the soft keyboard's `c` put a plain `c` at the PTY, and the soft keyboard's Enter put
 * nothing there at all. Both are shapes jsdom can raise exactly: Chrome's IME letter is a
 * `keydown` at keyCode 229 with `key` `'Unidentified'` and an EMPTY `code`, followed by
 * `beforeinput` `insertText` carrying the letter; its Enter is a `keydown` with `key` `'Enter'`
 * and an empty `code`, or a `beforeinput` of `insertLineBreak`.
 *
 * So this block is the whole path with nothing faked in the middle: the real bar component, its
 * capture-phase listeners on a real pane root, and the real vendored engine underneath, with the
 * bytes read off `renderer.onData` the way the first block reads them.
 */
describe('the soft keyboard: Android event shapes, end to end at the engine', () => {
    beforeAll(installStubCanvas);
    afterAll(restoreCanvas);

    let root: HTMLElement;
    let host: HTMLElement;
    let area: HTMLTextAreaElement;
    let renderer: ReturnType<typeof createTerminalRenderer>;
    let out: string[];

    beforeEach(async () => {
        // The pane's shape: a root with the terminal host inside it, which is what makes the
        // bar's capture listener sit ABOVE both the engine's listener and the kitty interceptor.
        root = document.createElement('div');
        document.body.appendChild(root);
        host = document.createElement('div');
        root.appendChild(host);
        renderer = createTerminalRenderer({ cols: 40, rows: 8 });
        await renderer.open(host);
        area = host.querySelector('textarea') as HTMLTextAreaElement;
        out = [];
        renderer.onData((data) => out.push(data));
        render(
            <KeyBar
                paneID="engine"
                sendKey={(init) => renderer.dispatchKey(init)}
                captureRoot={{ current: root }}
                hideKeyboard={() => area.blur()}
                showKeyboard={() => area.focus()}
                // C4's Paste seam, stubbed: this block is about what the SOFT KEYBOARD sends, and
                // nothing in it taps Paste. C4's own tests own the paste path.
                pasteText={() => true}
            />
        );
    });

    afterEach(() => {
        cleanup();
        renderer.dispose();
        root.remove();
    });

    function key(id: string): HTMLElement {
        const button = document.querySelector(`[data-terminal-key="${id}"]`);
        if (button === null) throw new Error(`no key bar button for ${id}`);
        return button as HTMLElement;
    }

    /** Chrome's IME letter: the placeholder keydown, then the letter at `beforeinput`. */
    function softLetter(letter: string): void {
        act(() => {
            fireEvent.keyDown(area, { key: 'Unidentified', code: '', keyCode: 229 });
            fireEvent(area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: letter, inputType: 'insertText' }));
        });
    }

    it('Ctrl from the bar, then the soft keyboard’s c: the interrupt, 0x03', () => {
        tap(key('ctrl'));
        softLetter('c');
        expect(hex(out.join(''))).toBe('03');
        expect(key('ctrl').getAttribute('aria-pressed')).toBe('false');
    });

    /**
     * ALT IS APPLIED, AND WHAT THE ENGINE DOES WITH IT IS THE ENGINE'S BUSINESS.
     *
     * The claim this bar can make is equivalence: a latched Alt plus the soft keyboard's `x`
     * produces exactly the bytes a physical Alt+x produces, which is asserted first and is the
     * contract. What those bytes ARE, measured here on 2026-09-03 while fixing the device round:
     * a plain `x`, no ESC prefix - because nothing in the port or the vendored engine ever sets
     * `KeyEncoderOption.ALT_ESC_PREFIX` (DEC mode 1036), and `input-handler.ts:436-439` syncs only
     * DEC 1 and DEC 66 into the encoder before an encode. That is the same answer a desktop gets
     * today, so it is a port-wide gap and not a phone one; it is pinned rather than worked around
     * because re-encoding bytes here is exactly what C1's routing decision forbids. With the
     * kitty protocol negotiated the modifier is reported in full, which the component block below
     * measures.
     */
    it('Alt from the bar, then the soft keyboard’s x: exactly what a physical Alt+x sends', () => {
        tap(key('alt'));
        softLetter('x');
        const viaBar = out.join('');
        expect(key('alt').getAttribute('aria-pressed')).toBe('false');

        out.length = 0;
        area.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', altKey: true, bubbles: true, cancelable: true }));
        expect(hex(viaBar)).toBe(hex(out.join('')));
        expect(hex(viaBar)).toBe(hex('x'));
    });

    /**
     * …and with nothing latched the same pair is left entirely alone: the engine inserts the
     * letter from `beforeinput` itself, which is why plain typing on the phone always worked.
     */
    it('leaves an unlatched soft-keyboard letter to the engine, once', () => {
        softLetter('c');
        expect(hex(out.join(''))).toBe(hex('c'));
    });

    it('the soft keyboard’s Enter, a keydown with an empty code, is a carriage return', () => {
        act(() => {
            fireEvent.keyDown(area, { key: 'Enter', code: '', keyCode: 13 });
        });
        expect(hex(out.join(''))).toBe('0d');
    });

    it.each(['insertLineBreak', 'insertParagraph'])('a beforeinput of %s is the same carriage return', (inputType) => {
        act(() => {
            fireEvent(area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: null, inputType }));
        });
        expect(hex(out.join(''))).toBe('0d');
    });

    /**
     * BOTH shapes for one keystroke is one carriage return. A phone that sent `\r` twice would
     * run every command twice, which is worse than not running it at all.
     */
    it('sends one carriage return when the keydown and the line break are the same keystroke', () => {
        act(() => {
            fireEvent.keyDown(area, { key: 'Enter', code: '', keyCode: 13 });
            fireEvent(area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: null, inputType: 'insertLineBreak' }));
        });
        expect(hex(out.join(''))).toBe('0d');
    });

    /**
     * WHY BACKSPACE ALREADY WORKED, and the shape of the rescue read back off the engine.
     *
     * `0x7f` has exactly one route through the engine: `KEY_MAP['Backspace']`, which is keyed on
     * `event.code`. The vendor fallback under it (`input-handler.ts:391-411`) rescues only a
     * single-scalar PRINTABLE, so it could never have produced it. The device round measured `^?`
     * arriving, so Chrome must deliver the soft keyboard's Backspace with a real `code` - and
     * that key therefore needs nothing from this bar. Enter, measured arriving with none, needs
     * the rescue; both are pinned here so a future engine bump cannot quietly swap them.
     */
    it('takes the real-code Backspace as it comes, and rescues one with no code the same way', () => {
        act(() => {
            fireEvent.keyDown(area, { key: 'Backspace', code: 'Backspace', keyCode: 8 });
        });
        expect(hex(out.join(''))).toBe('7f');
        out.length = 0;
        act(() => {
            fireEvent.keyDown(area, { key: 'Backspace', code: '', keyCode: 8 });
        });
        expect(hex(out.join(''))).toBe('7f');
    });

    /**
     * The rescue names a `code` and stops. It does not encode: DECCKM is still read off the live
     * VT by the engine, one layer below, exactly as it is for a physical arrow key.
     */
    it('an arrow with no code still follows DECCKM', async () => {
        act(() => {
            fireEvent.keyDown(area, { key: 'ArrowUp', code: '', keyCode: 38 });
        });
        expect(hex(out.join(''))).toBe(hex(`${ESC}[A`));

        out.length = 0;
        renderer.write(`${ESC}[?1h`);
        await new Promise((resolve) => setTimeout(resolve, 20));
        act(() => {
            fireEvent.keyDown(area, { key: 'ArrowUp', code: '', keyCode: 38 });
        });
        expect(hex(out.join(''))).toBe(hex(`${ESC}OA`));
    });

    /**
     * A PHYSICAL KEYBOARD ON THE PHONE IS UNTOUCHED. Every one of these carries a real `code`, so
     * the bar returns on its first branch and the bytes are the engine's own, latch or no latch.
     */
    it('leaves a physical keyboard on the path it is on today', () => {
        act(() => {
            fireEvent.keyDown(area, { key: 'c', code: 'KeyC', keyCode: 67 });
        });
        expect(hex(out.join(''))).toBe(hex('c'));

        out.length = 0;
        act(() => {
            fireEvent.keyDown(area, { key: 'Enter', code: 'Enter', keyCode: 13 });
        });
        expect(hex(out.join(''))).toBe('0d');

        out.length = 0;
        tap(key('ctrl'));
        act(() => {
            fireEvent.keyDown(area, { key: 'c', code: 'KeyC', keyCode: 67 });
        });
        expect(hex(out.join(''))).toBe('03');
    });

    // ── device round 3: the bar never focuses anything ──────────────────────────────

    /**
     * THE CLAIM THE WHOLE ROUND-3 FIX RESTS ON, measured rather than reasoned: a key dispatched
     * at a BLURRED textarea is encoded exactly as one dispatched at a focused one.
     *
     * It holds because of where the engine listens. `input-handler.ts:261` binds `keydown` on the
     * CONTAINER, not on the textarea, and nothing on that path consults focus at all: grepped
     * 2026-09-04, `activeElement` has zero hits in `input-handler.ts` and exactly one in
     * `terminal.ts`, inside a comment about `setFocused`, and `isTrusted` has zero hits in the
     * whole shipped `dist/`. So the event bubbles from the blurred textarea to the container and
     * is encoded there. The one thing focus decides is whether the PLATFORM sends anything, and
     * on the phone the bar is the platform.
     */
    it('encodes a key dispatched at a blurred textarea, byte for byte', () => {
        act(() => area.blur());
        expect(document.activeElement).toBe(document.body);

        for (const [init, expected] of [
            [{ key: 'Escape', code: 'Escape' }, ESC],
            [{ key: 'Enter', code: 'Enter' }, '\r'],
            [{ key: 'ArrowUp', code: 'ArrowUp' }, `${ESC}[A`],
            [{ key: 'c', code: 'KeyC', ctrlKey: true }, '']
        ] as const) {
            out.length = 0;
            expect(renderer.dispatchKey(init)).toBe(true);
            expect(`${init.key}: ${hex(out.join(''))}`).toBe(`${init.key}: ${hex(expected)}`);
        }
        // …and dispatching never took the caret back, which is the bug this replaces.
        expect(document.activeElement).toBe(document.body);
    });

    it('sends the same bytes blurred as focused, key for key', () => {
        for (const key of KEY_BAR_KEYS) {
            if (key.init === undefined) continue;
            act(() => area.focus());
            out.length = 0;
            renderer.dispatchKey(key.init);
            const focused = out.join('');

            act(() => area.blur());
            out.length = 0;
            renderer.dispatchKey(key.init);
            expect(`${key.id}: ${hex(out.join(''))}`).toBe(`${key.id}: ${hex(focused)}`);
        }
    });

    it('taps a key without calling focus on the engine input', () => {
        act(() => area.blur());
        const focus = vi.spyOn(area, 'focus');
        tap(key('esc'));
        tap(key('up'));
        tap(key('ctrl'));
        expect(focus).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(document.body);
        expect(hex(out.join(''))).toBe(hex(`${ESC}${ESC}[A`));
        focus.mockRestore();
    });

    /** The one key that may: the person tapped something that says Show. */
    it('focuses the engine input only through the keyboard toggle, and only to show', () => {
        act(() => area.focus());
        const focus = vi.spyOn(area, 'focus');
        tap(key('hide-keyboard'));
        expect(document.activeElement).toBe(document.body);
        expect(focus).not.toHaveBeenCalled();

        tap(key('hide-keyboard'));
        expect(focus).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(area);
        focus.mockRestore();
    });
});

/**
 * B3's keys, measured where C1's are: as BYTES off the real engine.
 *
 * `KeyBar.gestures.test.tsx` decides what each gesture is; this block is the claim that each answer
 * is the keystroke it names, encoded by libghostty's own encoder and not by the bar. The new keys
 * are new `KeyboardEventInit`s, so each one is pinned here once: Enter and its held ⌃J, the
 * swiped-up PgUp, an F-key from the panel, a typed slash command, and a LOCKED Ctrl, which is the
 * one B3 change that could have looped the bar's own key back through its own listener.
 */
describe('B3: the new keys, end to end at the engine', () => {
    beforeAll(installStubCanvas);
    afterAll(restoreCanvas);

    let root: HTMLElement;
    let host: HTMLElement;
    let area: HTMLTextAreaElement;
    let renderer: ReturnType<typeof createTerminalRenderer>;
    let out: string[];

    function mount(set: 'claude' | 'codex' | 'shell'): void {
        render(
            <KeyBar
                paneID="engine-b3"
                keySet={set}
                sendKey={(init) => renderer.dispatchKey(init)}
                captureRoot={{ current: root }}
                hideKeyboard={() => area.blur()}
                showKeyboard={() => area.focus()}
                pasteText={() => true}
                vibrate={null}
                panelHistory={null}
            />
        );
    }

    beforeEach(async () => {
        root = document.createElement('div');
        document.body.appendChild(root);
        host = document.createElement('div');
        root.appendChild(host);
        renderer = createTerminalRenderer({ cols: 40, rows: 8 });
        await renderer.open(host);
        area = host.querySelector('textarea') as HTMLTextAreaElement;
        out = [];
        renderer.onData((data) => out.push(data));
    });

    afterEach(() => {
        cleanup();
        renderer.dispose();
        root.remove();
    });

    function key(id: string): HTMLElement {
        const button = document.querySelector(`[data-terminal-key="${id}"]`);
        if (button === null) throw new Error(`no key bar button for ${id}`);
        return button as HTMLElement;
    }

    it('Enter is a carriage return, and holding it is a line feed (⌃J) and nothing else', async () => {
        mount('claude');
        tap(key('enter'));
        expect(hex(out.join(''))).toBe('0d');
        out.length = 0;
        act(() => pointer(key('enter'), 'pointerdown'));
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, KEY_HOLD_MS + 40));
        });
        act(() => {
            pointer(key('enter'), 'pointerup');
            fireEvent.click(key('enter'));
        });
        expect(hex(out.join(''))).toBe('0a');
    });

    it('a swipe up on ↑ is Page Up, encoded by the engine', () => {
        mount('shell');
        drag(key('up'), 0, -(KEY_SWIPE_MIN_PX + 10));
        expect(hex(out.join(''))).toBe(hex(`${ESC}[5~`));
    });

    it('a LOCKED Ctrl applies to every bar key exactly once, and to the soft keyboard', () => {
        mount('shell');
        tap(key('ctrl'));
        tap(key('ctrl'));
        expect(key('ctrl').getAttribute('data-modifier-state')).toBe('locked');
        tap(key('up'));
        tap(key('up'));
        expect(hex(out.join(''))).toBe(hex(`${ESC}[1;5A${ESC}[1;5A`));
        out.length = 0;
        act(() => {
            fireEvent.keyDown(area, { key: 'Unidentified', code: '', keyCode: 229 });
            fireEvent(area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: 'c', inputType: 'insertText' }));
        });
        expect(hex(out.join(''))).toBe('03');
        expect(key('ctrl').getAttribute('data-modifier-state')).toBe('locked');
    });

    it('the agent keys are the bytes an agent reads: ⇧ then Tab, ⌃C, ⌃J', () => {
        mount('claude');
        tap(key('shift'));
        tap(key('tab'));
        tap(key('ctrl-c'));
        tap(key('ctrl-j'));
        expect(hex(out.join(''))).toBe(hex(`${ESC}[Z\u0003\n`));
    });

    /** The one-gesture ⇧Tab the Claude set keeps: a swipe up on Tab is back-tab, `ESC [ Z`. */
    it('a swipe up on the Claude set’s Tab is Shift-Tab, ESC [ Z, and a tap is a tab', () => {
        mount('claude');
        drag(key('tab'), 0, -(KEY_SWIPE_MIN_PX + 10));
        expect(hex(out.join(''))).toBe(hex(`${ESC}[Z`));
        out.length = 0;
        tap(key('tab'));
        expect(hex(out.join(''))).toBe('09');
    });

    it('the panel sends F5, and types a slash command without Enter', async () => {
        mount('claude');
        act(() => pointer(key('ctrl'), 'pointerdown'));
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, KEY_HOLD_MS + 40));
        });
        act(() => pointer(key('ctrl'), 'pointerup'));
        act(() => {
            fireEvent.click(document.querySelector('[data-terminal-panel-key="f5"]') as HTMLElement);
        });
        expect(hex(out.join(''))).toBe(hex(`${ESC}[15~`));
        out.length = 0;
        act(() => pointer(key('ctrl'), 'pointerdown'));
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, KEY_HOLD_MS + 40));
        });
        act(() => pointer(key('ctrl'), 'pointerup'));
        act(() => {
            fireEvent.click(document.querySelector('[data-terminal-panel-key="cmd-compact"]') as HTMLElement);
        });
        expect(out.join('')).toBe('/compact');
    });

    it('every key in every set sends the same bytes blurred as focused', () => {
        for (const set of ['claude', 'codex', 'shell'] as const) {
            for (const entry of keyBarKeys(set)) {
                if (entry.init === undefined) continue;
                act(() => area.focus());
                out.length = 0;
                renderer.dispatchKey(entry.init);
                const focused = out.join('');
                act(() => area.blur());
                out.length = 0;
                renderer.dispatchKey(entry.init);
                expect(`${set}/${entry.id}: ${hex(out.join(''))}`).toBe(`${set}/${entry.id}: ${hex(focused)}`);
                // …and every one of them sends SOMETHING: a key with no bytes is a key the
                // engine could not map, which is the `code` rule in the header.
                expect(`${set}/${entry.id}: ${String(focused.length > 0)}`).toBe(`${set}/${entry.id}: true`);
            }
        }
    });
});

/**
 * ⇧, the customisable bar's third sticky modifier (2026-12-05), measured where Ctrl is: as BYTES
 * off the real engine. The owner's "shift tab should be a modifier + tab" is only true if ⇧ then
 * Tab is exactly back-tab, and the latch is only worth having on the other keys if each shifted
 * form is the one a physical Shift raises. Measured 2026-12-05 on this engine: Shift+Tab is
 * `ESC [ Z`, a shifted arrow `ESC [ 1 ; 2 A` (normal mode and DECCKM alike), Home and End
 * `ESC [ 1 ; 2 H` / `F`, PgUp and PgDn `ESC [ 5 ; 2 ~` / `6`, F5 `ESC [ 15 ; 2 ~`. Shift+Enter
 * would be `ESC [ 27 ; 2 ; 13 ~` and Shift+Esc `ESC [ 27 ; 2 ; 27 ~`, which is why the latch leaves
 * both alone (`shiftApplies`).
 */
describe('⇧: the Shift latch, end to end at the engine', () => {
    beforeAll(installStubCanvas);
    afterAll(restoreCanvas);

    let root: HTMLElement;
    let host: HTMLElement;
    let area: HTMLTextAreaElement;
    let renderer: ReturnType<typeof createTerminalRenderer>;
    let out: string[];

    function mount(set: 'claude' | 'codex' | 'shell'): void {
        render(
            <KeyBar
                paneID="engine-shift"
                keySet={set}
                sendKey={(init) => renderer.dispatchKey(init)}
                captureRoot={{ current: root }}
                hideKeyboard={() => area.blur()}
                showKeyboard={() => area.focus()}
                pasteText={() => true}
                vibrate={null}
                panelHistory={null}
            />
        );
    }

    beforeEach(async () => {
        root = document.createElement('div');
        document.body.appendChild(root);
        host = document.createElement('div');
        root.appendChild(host);
        renderer = createTerminalRenderer({ cols: 40, rows: 8 });
        await renderer.open(host);
        area = host.querySelector('textarea') as HTMLTextAreaElement;
        out = [];
        renderer.onData((data) => out.push(data));
    });

    afterEach(() => {
        cleanup();
        renderer.dispose();
        root.remove();
    });

    function key(id: string): HTMLElement {
        const button = document.querySelector(`[data-terminal-key="${id}"]`);
        if (button === null) throw new Error(`no key bar button for ${id}`);
        return button as HTMLElement;
    }

    const state = (): string | null => key('shift').getAttribute('data-modifier-state');

    it('⇧ then Tab is back-tab, ESC [ Z, and the one-shot is spent by it', () => {
        mount('claude');
        tap(key('shift'));
        tap(key('tab'));
        tap(key('tab'));
        expect(hex(out.join(''))).toBe(hex(`${ESC}[Z\t`));
        expect(state()).toBe('off');
    });

    it('a shifted arrow is the xterm modifier form, in normal mode and under DECCKM alike', async () => {
        mount('shell');
        for (const [id, letter] of [
            ['up', 'A'],
            ['down', 'B'],
            ['right', 'C'],
            ['left', 'D']
        ] as const) {
            out.length = 0;
            tap(key('shift'));
            tap(key(id));
            expect(`${id}: ${hex(out.join(''))}`).toBe(`${id}: ${hex(`${ESC}[1;2${letter}`)}`);
        }
        renderer.write(`${ESC}[?1h`);
        await new Promise((resolve) => setTimeout(resolve, 20));
        out.length = 0;
        tap(key('up'));
        expect(hex(out.join(''))).toBe(hex(`${ESC}OA`));
        out.length = 0;
        tap(key('shift'));
        tap(key('up'));
        expect(hex(out.join(''))).toBe(hex(`${ESC}[1;2A`));
    });

    it('a LOCKED ⇧ shifts Home, End, PgUp and PgDn, each once, and stays locked', () => {
        mount('shell');
        tap(key('shift'));
        tap(key('shift'));
        expect(state()).toBe('locked');
        for (const id of ['home', 'end', 'pgup', 'pgdn']) tap(key(id));
        expect(hex(out.join(''))).toBe(hex(`${ESC}[1;2H${ESC}[1;2F${ESC}[5;2~${ESC}[6;2~`));
        expect(state()).toBe('locked');
    });

    it('a swipe up on ↑ with ⇧ latched is Shift+PgUp', () => {
        mount('shell');
        tap(key('shift'));
        drag(key('up'), 0, -(KEY_SWIPE_MIN_PX + 10));
        expect(hex(out.join(''))).toBe(hex(`${ESC}[5;2~`));
    });

    it('Enter is left alone with ⇧ latched: a carriage return, and the one-shot is spent', () => {
        mount('claude');
        tap(key('shift'));
        tap(key('enter'));
        expect(hex(out.join(''))).toBe('0d');
        expect(state()).toBe('off');
        out.length = 0;
        tap(key('tab'));
        expect(hex(out.join(''))).toBe('09');
    });

    it('a bar symbol is the character it shows, and so is Esc', () => {
        mount('shell');
        tap(key('shift'));
        tap(key('slash'));
        tap(key('shift'));
        tap(key('esc'));
        expect(hex(out.join(''))).toBe(hex(`/${ESC}`));
    });

    it('F5 from the Ctrl panel with ⇧ latched is Shift+F5', async () => {
        mount('claude');
        tap(key('shift'));
        act(() => pointer(key('ctrl'), 'pointerdown'));
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, KEY_HOLD_MS + 40));
        });
        act(() => pointer(key('ctrl'), 'pointerup'));
        act(() => {
            fireEvent.click(document.querySelector('[data-terminal-panel-key="f5"]') as HTMLElement);
        });
        expect(hex(out.join(''))).toBe(hex(`${ESC}[15;2~`));
    });

    it('the soft keyboard’s Tab, arriving with no code, is back-tab with ⇧ latched; its letters stay its own', () => {
        mount('shell');
        tap(key('shift'));
        act(() => {
            fireEvent.keyDown(area, { key: 'Tab', code: '', keyCode: 9 });
        });
        expect(hex(out.join(''))).toBe(hex(`${ESC}[Z`));
        out.length = 0;
        tap(key('shift'));
        act(() => {
            fireEvent.keyDown(area, { key: 'Unidentified', code: '', keyCode: 229 });
            fireEvent(area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: 'a', inputType: 'insertText' }));
        });
        expect(hex(out.join(''))).toBe(hex('a'));
        expect(state()).toBe('off');
    });

    /**
     * Every key the catalog offers Settings is a real keystroke: the same bytes as the event a
     * physical key raises, and never none (a key with no bytes is a `code` the engine cannot map).
     */
    it('every catalog key with a keystroke encodes as a hand-raised event does, and to something', () => {
        for (const entry of KEY_BAR_CATALOG.values()) {
            if (entry.init === undefined) continue;
            out.length = 0;
            renderer.dispatchKey(entry.init);
            const viaBar = out.join('');
            out.length = 0;
            area.dispatchEvent(new KeyboardEvent('keydown', { ...entry.init, bubbles: true, cancelable: true }));
            expect(`${entry.id}: ${hex(viaBar)}`).toBe(`${entry.id}: ${hex(out.join(''))}`);
            expect(`${entry.id}: ${String(viaBar.length > 0)}`).toBe(`${entry.id}: true`);
        }
    });
});

// ── the component ───────────────────────────────────────────────────────────────────

/** jsdom reports 0x0 for everything; the pane takes its box through this seam. */
function box(width: number, height: number): () => { width: number; height: number } {
    return () => ({ width, height });
}

let observers: ReturnType<typeof installFakeResizeObserver>;

async function settle(): Promise<void> {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
}

/**
 * `?form=phone` is E1's own test seam (`chrome/form-factor.ts` - the override wins outright), and
 * it is what the phone audit lane keeps in reserve. Using it here keeps these tests about the KEY
 * BAR rather than about media-query plumbing, which `form-factor.test.ts` already owns.
 */
function setFormFactor(value: 'phone' | 'desktop' | null): void {
    const url = new URL(window.location.href);
    if (value === null) url.searchParams.delete('form');
    else url.searchParams.set('form', value);
    window.history.replaceState(null, '', url.toString());
}

interface Harness {
    pty: ReturnType<typeof createFakePtyApi>;
    renderers: ReturnType<typeof createFakeRendererFactory>;
    /** The content row, which is the content area once C9's bar is on it. */
    row: HTMLElement | null;
    /** …and the same row once it carries C9's marker, i.e. only under the phone form factor. */
    contentArea: HTMLElement | null;
    root: HTMLElement;
    host: HTMLElement;
    /** Stands in for the engine's hidden input; the fake renderer has no DOM of its own. */
    area: HTMLTextAreaElement;
    bar: HTMLElement | null;
    key(id: string): HTMLButtonElement;
    rerender(props: { focused?: boolean; visible?: boolean }): Promise<void>;
    setKittyFlags(flags: number): void;
}

/**
 * A pane under the window's key bar host (C9).
 *
 * The bar is mounted once per WINDOW now, by `PhoneKeyBar`, and acts on the focused terminal
 * through the pane registry - so a test of "the bar in a terminal pane" mounts both, which is the
 * composition the app renders. Everything below the harness is unchanged: the same taps, the same
 * engine, the same assertions about what reaches the PTY and what happens to the caret.
 */
function PaneUnderTheBar(props: {
    focused: boolean;
    visible: boolean;
    pty: ReturnType<typeof createFakePtyApi>;
    renderers: ReturnType<typeof createFakeRendererFactory>;
}): React.ReactElement {
    // The app's shape: the content row, with the pane grid inside it and the window's one key bar
    // hanging off its bottom edge (`App.tsx`).
    const row = useRef<HTMLDivElement | null>(null);
    return (
        <div ref={row} className="relative flex min-h-0 flex-1">
            <TerminalPane
                paneID="pane-1"
                ptyApi={props.pty}
                focused={props.focused}
                visible={props.visible}
                createRenderer={props.renderers.factory}
                measure={box(390, 600)}
            />
            <PhoneKeyBar paneID="pane-1" contentRow={row} />
        </div>
    );
}

async function mountPane({ focused = true, visible = true } = {}): Promise<Harness> {
    const pty = createFakePtyApi();
    const renderers = createFakeRendererFactory({ cell: { width: 10, height: 20 } });
    const element = (props: { focused: boolean; visible: boolean }): React.ReactElement => (
        <PaneUnderTheBar focused={props.focused} visible={props.visible} pty={pty} renderers={renderers} />
    );
    const view = render(element({ focused, visible }));
    await settle();
    const root = view.container.querySelector('[data-pane-id="pane-1"]') as HTMLElement;
    const host = root.querySelector('[data-terminal-host]') as HTMLElement;
    const area = document.createElement('textarea');
    host.appendChild(area);
    area.focus();
    return {
        pty,
        renderers,
        root,
        host,
        area,
        get row(): HTMLElement | null {
            return view.container.querySelector('.relative.flex.min-h-0');
        },
        get contentArea(): HTMLElement | null {
            return view.container.querySelector(`[${PHONE_CONTENT_AREA_ATTR}]`);
        },
        get bar(): HTMLElement | null {
            return view.container.querySelector('[data-terminal-key-bar]');
        },
        key(id: string): HTMLButtonElement {
            const button = view.container.querySelector(`[data-terminal-key="${id}"]`);
            if (button === null) throw new Error(`no key bar button for ${id}`);
            return button as HTMLButtonElement;
        },
        async rerender(next): Promise<void> {
            view.rerender(element({ focused: next.focused ?? focused, visible: next.visible ?? visible }));
            await settle();
        },
        setKittyFlags(flags: number): void {
            act(() => {
                pty.last().modes({ kittyKeyboardFlags: flags });
            });
        }
    };
}

/** jsdom has no `navigator.clipboard`, so every clipboard test says what this page's one is. */
function stubClipboard(
    impl: { readText?: () => Promise<string>; writeText?: (text: string) => Promise<void> } | null
): void {
    if (impl === null) {
        Reflect.deleteProperty(navigator as unknown as Record<string, unknown>, 'clipboard');
        return;
    }
    Object.defineProperty(navigator, 'clipboard', { value: impl, configurable: true, writable: true });
}

/**
 * One pointer event at a client point.
 *
 * jsdom has no `PointerEvent`, and `fireEvent.pointerDown` falls back to a bare `Event` that carries
 * no coordinates, which is exactly what B3's gestures read. A `MouseEvent` with the pointer type's
 * name is what React's pointer handlers see in jsdom, coordinates and all.
 */
function pointer(target: HTMLElement, type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', x = 20, y = 20): void {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    Object.defineProperty(event, 'pointerType', { value: 'touch' });
    fireEvent(target, event);
}

/**
 * A tap, in the order a phone raises it: the pointer-down the bar suppresses, the release the bar
 * answers (B3), then the click the browser raises anyway, which the bar must drop.
 */
function tap(button: HTMLElement): void {
    act(() => {
        pointer(button, 'pointerdown');
        fireEvent.mouseDown(button);
        pointer(button, 'pointerup');
        fireEvent.click(button);
    });
}

/** B3: a finger that goes down on a key, moves by `dx`/`dy` in `steps`, and lifts there. No click: a drag raises none. */
function drag(button: HTMLElement, dx: number, dy: number, steps = 4): void {
    act(() => {
        pointer(button, 'pointerdown', 100, 100);
        for (let step = 1; step <= steps; step += 1) pointer(button, 'pointermove', 100 + (dx * step) / steps, 100 + (dy * step) / steps);
        pointer(button, 'pointerup', 100 + dx, 100 + dy);
    });
}

describe('KeyBar in a terminal pane', () => {
    beforeEach(() => {
        observers = installFakeResizeObserver();
        setFormFactor('phone');
    });

    afterEach(() => {
        cleanup();
        observers.restore();
        setFormFactor(null);
        stubClipboard(null);
        resetClipboardOffersForTests();
        vi.restoreAllMocks();
    });

    it('renders above the terminal on a phone, with the keys the brief names', async () => {
        const h = await mountPane();
        const bar = h.bar;
        expect(bar).not.toBeNull();
        expect(bar?.getAttribute('role')).toBe('toolbar');
        // B3: three zones. Esc and Ctrl fixed on the left, the shell set scrolling in the middle
        // (the default with no agent kind), the arrows and Enter fixed on the right.
        expect([...(bar?.querySelectorAll('[data-terminal-key]') ?? [])].map((el) => el.getAttribute('data-terminal-key'))).toEqual([
            'esc',
            'ctrl',
            'tab',
            'shift',
            'alt',
            'pipe',
            'slash',
            'minus',
            'tilde',
            'backtick',
            'ctrl-r',
            'ctrl-d',
            'ctrl-z',
            'ctrl-l',
            'home',
            'end',
            'pgup',
            'pgdn',
            'paste',
            'hide-keyboard',
            'left',
            'down',
            'up',
            'right',
            'enter'
        ]);
        // Only the middle scrolls: the ends are outside it.
        const middle = bar?.querySelector(`[${KEY_MIDDLE_ATTR}]`);
        expect(middle?.getAttribute(KEY_MIDDLE_ATTR)).toBe('shell');
        expect(middle?.querySelector('[data-terminal-key="esc"]')).toBeNull();
        expect(middle?.querySelector('[data-terminal-key="enter"]')).toBeNull();
        expect(middle?.querySelector('[data-terminal-key="hide-keyboard"]')).not.toBeNull();
        // Every key is named and tooltipped, the rule the audit already enforces on pane headers.
        for (const button of bar?.querySelectorAll('button') ?? []) {
            expect(button.getAttribute('aria-label')?.length ?? 0).toBeGreaterThan(0);
            expect(button.getAttribute('title')?.length ?? 0).toBeGreaterThan(0);
        }
    });

    /**
     * B3: the prototype's sizes. The drawn key is 40 px tall on a 50 px bar, and as wide as its kind
     * (device round 3: modifiers 36, arrows 28, Enter 34; `KEY_CAP_WIDTH_PX` has the history); the
     * BUTTON is the bar's full height, so the target a thumb has is 49 px tall whatever the drawn
     * key is.
     */
    it('draws 40 px keys on a 50 px bar, each key a full-height target, at the round-3 widths', async () => {
        const h = await mountPane();
        expect(h.bar?.style.height).toBe(`${KEY_BAR_HEIGHT_PX}px`);
        expect(KEY_BAR_HEIGHT_PX).toBe(50);
        const widths: Record<string, number> = {};
        for (const button of h.bar?.querySelectorAll('[data-terminal-key]') ?? []) {
            expect(button.className).toContain('h-full');
            const cap = button.firstElementChild as HTMLElement;
            expect(cap.style.height).toBe(`${KEY_CAP_HEIGHT_PX}px`);
            widths[button.getAttribute('data-terminal-key') ?? ''] = Number.parseInt(cap.style.minWidth, 10);
        }
        expect(KEY_CAP_HEIGHT_PX).toBe(40);
        expect([widths['esc'], widths['ctrl'], widths['alt']]).toEqual([36, 36, 36]);
        expect([widths['left'], widths['down'], widths['up'], widths['right']]).toEqual([28, 28, 28, 28]);
        expect(widths['enter']).toBe(34);
        // No key narrower than an arrow, the cluster's floor.
        for (const width of Object.values(widths)) expect(width).toBeGreaterThanOrEqual(28);
    });

    /**
     * IN-FLOW, not fixed, at the bottom of the CONTENT AREA (MOBILE-PLAN.md §7, "Keyboard inset
     * ownership", as C9 re-homed it).
     *
     * The area is the column: the pane grid is its growing child and the bar is its fixed one, so
     * the bar's height comes off every pane in the grid through the resize path each pane already
     * has, and the software keyboard's inset is applied to the same box by the same component.
     * `PhoneKeyBar.test.tsx` measures the box; this pins the tree it is made of.
     */
    it('sits at the bottom of the content area, with the area padded by its height', async () => {
        const h = await mountPane();
        const area = h.contentArea;
        expect(area).not.toBeNull();
        // The room the bar takes is the row's padding: its height, and no keyboard.
        expect(area?.style.paddingBottom).toBe(`${String(KEY_BAR_HEIGHT_PX)}px`);
        expect(area?.getAttribute(PHONE_KEYBOARD_INSET_ATTR)).toBe('0');
        // The bar is the LAST child of the row, spanning its bottom edge.
        const slot = area?.lastElementChild as HTMLElement;
        expect(slot.hasAttribute(PHONE_KEY_BAR_SLOT_ATTR)).toBe(true);
        expect(slot.contains(h.bar)).toBe(true);
        expect(slot.className).toContain('absolute');
        expect(slot.className).toContain('bottom-0');
        expect(h.bar?.className).toContain('shrink-0');
        // …and the pane inside the grid is untouched by any of it: no flex column, no shrinking
        // host, which is the whole of C9 (the bar is not a piece of one pane's box any more).
        expect(h.root.className).toBe('relative h-full w-full overflow-hidden ');
        expect(h.host.className).toBe('relative h-full w-full');
    });

    it('AND NOT ON DESKTOP: no bar, nothing written on the row, and the pane renders what it always has', async () => {
        setFormFactor('desktop');
        const h = await mountPane();
        expect(h.bar).toBeNull();
        // C9: on a desktop the component renders nothing and writes nothing - the row carries no
        // padding, no attribute, and no element of the bar's.
        expect(h.contentArea).toBeNull();
        expect(h.row?.style.paddingBottom).toBe('');
        expect(h.row?.querySelector(`[${PHONE_KEY_BAR_SLOT_ATTR}]`)).toBeNull();
        expect(h.root.className).toBe('relative h-full w-full overflow-hidden ');
        expect(h.host.className).toBe('relative h-full w-full');
    });

    it('does not render for an unfocused pane, and comes back when focus returns', async () => {
        const h = await mountPane({ focused: false });
        expect(h.bar).toBeNull();
        await h.rerender({ focused: true });
        expect(h.bar).not.toBeNull();
    });

    it('does not render for a pane that is off screen', async () => {
        const h = await mountPane({ visible: false });
        expect(h.bar).toBeNull();
    });

    it('sends a key through the renderer, as a keydown on the engine input', async () => {
        const h = await mountPane();
        const seen: { key: string; code: string }[] = [];
        h.host.addEventListener('keydown', (event) => seen.push({ key: event.key, code: event.code }));

        tap(h.key('esc'));
        tap(h.key('up'));
        tap(h.key('pipe'));

        expect(h.renderers.last().keys.map((init) => init.key)).toEqual(['Escape', 'ArrowUp', '|']);
        // …and each one really was an event on the engine's input, not a recorded intention.
        expect(seen).toEqual([
            { key: 'Escape', code: 'Escape' },
            { key: 'ArrowUp', code: 'ArrowUp' },
            { key: '|', code: 'Backslash' }
        ]);
    });

    /**
     * THE TAP MUST NOT TAKE THE CARET. A button that steals focus dismisses the software keyboard,
     * so the first tap on Esc would close the thing the bar exists to sit above.
     */
    it('leaves the caret on the engine textarea after a tap', async () => {
        const h = await mountPane();
        expect(document.activeElement).toBe(h.area);
        tap(h.key('esc'));
        expect(document.activeElement).toBe(h.area);
        tap(h.key('ctrl'));
        expect(document.activeElement).toBe(h.area);
    });

    /**
     * …and when the platform moves it anyway, THE BAR LEAVES IT WHERE THE PLATFORM PUT IT.
     *
     * This test used to assert the opposite: the caret was remembered at pointer-down and handed
     * back, which on a desktop is invisible and on Android is the gesture that summons the
     * software keyboard. Device round 3 (2026-09-04) measured the consequence - every tap raised
     * the keyboard, including straight after the person had dismissed it - so the restore is
     * gone. Simulated here by focusing the button in the middle of the tap, which is what the
     * touch recognizer does: the key still lands, and nothing calls `focus()`.
     */
    it('does not hand the caret back when the platform focuses the button', async () => {
        const h = await mountPane();
        const esc = h.key('esc');
        const focus = vi.spyOn(h.area, 'focus');
        act(() => {
            fireEvent.pointerDown(esc);
            esc.focus();
            fireEvent.click(esc);
        });
        expect(document.activeElement).toBe(esc);
        expect(focus).not.toHaveBeenCalled();
        // …and the keystroke landed all the same, which is what makes the restore unnecessary.
        expect(h.renderers.last().keys).toEqual([expect.objectContaining({ key: 'Escape' })]);
    });

    /**
     * The keys are out of the sequential focus order, so Tab never lands on one. B3: a fixed key
     * takes every gesture itself (`none`); a middle key lets a horizontal drag through to the
     * middle's scroll (`pan-x`) and keeps the vertical swipe. Neither allows a double-tap zoom.
     */
    it('gives every key tabIndex -1, and the middle alone a horizontal scroll', async () => {
        const h = await mountPane();
        const middle = h.bar?.querySelector(`[${KEY_MIDDLE_ATTR}]`) as HTMLElement;
        expect(middle.style.touchAction).toBe('pan-x');
        for (const button of h.bar?.querySelectorAll('button') ?? []) {
            expect((button as HTMLButtonElement).tabIndex).toBe(-1);
            expect((button as HTMLElement).style.touchAction).toBe(middle.contains(button) ? 'pan-x' : 'none');
        }
    });

    it('latches Ctrl, applies it to the next bar key, and releases', async () => {
        const h = await mountPane();
        const ctrl = h.key('ctrl');
        expect(ctrl.getAttribute('aria-pressed')).toBe('false');

        tap(ctrl);
        expect(ctrl.getAttribute('aria-pressed')).toBe('true');
        tap(h.key('esc'));
        expect(ctrl.getAttribute('aria-pressed')).toBe('false');

        const [escape, ...rest] = h.renderers.last().keys;
        expect(rest).toEqual([]);
        expect(escape?.ctrlKey).toBe(true);

        // …and the key after it is plain again.
        tap(h.key('esc'));
        expect(h.renderers.last().keys[1]?.ctrlKey).toBe(false);
    });

    /**
     * The case the live step taps: Ctrl from the bar, `c` from the SOFTWARE keyboard. The bar
     * intercepts the next keydown on the pane root, cancels it, and re-raises it with the
     * modifier - which is how a phone gets an interrupt at all.
     */
    it('applies a latched Ctrl to the next key typed on the software keyboard', async () => {
        const h = await mountPane();
        const seen: { key: string; ctrlKey: boolean }[] = [];
        h.host.addEventListener('keydown', (event) => seen.push({ key: event.key, ctrlKey: event.ctrlKey }));

        tap(h.key('ctrl'));
        act(() => {
            fireEvent.keyDown(h.area, { key: 'c', code: 'KeyC' });
        });

        expect(h.renderers.last().keys).toEqual([
            expect.objectContaining({ key: 'c', code: 'KeyC', ctrlKey: true, altKey: false })
        ]);
        // The raw key was cancelled, so the engine sees the modified one and only that one.
        expect(seen).toEqual([{ key: 'c', ctrlKey: true }]);
        expect(h.key('ctrl').getAttribute('aria-pressed')).toBe('false');

        // Spent: the next physical key is untouched and is not re-raised.
        h.renderers.last().keys.length = 0;
        act(() => {
            fireEvent.keyDown(h.area, { key: 'd', code: 'KeyD' });
        });
        expect(h.renderers.last().keys).toEqual([]);
    });

    /**
     * The duplicate the live run found on 2026-09-03: a keystroke whose keydown was consumed can
     * still raise a `beforeinput`, and the engine's own dedupe cannot recognise it (it compares
     * against the BYTES it emitted, `0x03`, not the letter). Without this the PTY got the
     * interrupt AND the letter - `interrupt-me^C` then `sh-3.2$ cprintf …`.
     */
    it('drops the beforeinput belonging to a keystroke it already consumed', async () => {
        const h = await mountPane();
        const inserted: (string | null)[] = [];
        h.area.addEventListener('beforeinput', (event) => inserted.push((event as InputEvent).data));

        tap(h.key('ctrl'));
        act(() => {
            fireEvent.keyDown(h.area, { key: 'c', code: 'KeyC' });
            fireEvent(h.area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: 'c', inputType: 'insertText' }));
        });

        expect(inserted).toEqual([]);
        expect(h.renderers.last().keys).toEqual([expect.objectContaining({ key: 'c', ctrlKey: true })]);
    });

    it('leaves an unrelated beforeinput alone: plain typing is untouched', async () => {
        const h = await mountPane();
        const inserted: (string | null)[] = [];
        h.area.addEventListener('beforeinput', (event) => inserted.push((event as InputEvent).data));

        // Nothing latched: the keystroke goes straight to the engine, insertion and all.
        act(() => {
            fireEvent.keyDown(h.area, { key: 'x', code: 'KeyX' });
            fireEvent(h.area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: 'x', inputType: 'insertText' }));
        });
        expect(inserted).toEqual(['x']);

        // Latched and spent on `c`, then a DIFFERENT character arrives: also untouched.
        tap(h.key('ctrl'));
        act(() => {
            fireEvent.keyDown(h.area, { key: 'c', code: 'KeyC' });
            fireEvent(h.area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: 'y', inputType: 'insertText' }));
        });
        expect(inserted).toEqual(['x', 'y']);
    });

    // ── the Android shapes, as the bar sees them (device round 2) ───────────────────

    /**
     * THE FAILURE THE OWNER MEASURED: Ctrl latched, then `c` on the soft keyboard, arrived as a
     * plain `c`. The letter is not in the keydown at all - that one is Chrome's keyCode 229
     * placeholder with an empty `code` and `key` `'Unidentified'` - so the latch has to be spent
     * on the `beforeinput` that carries it, and the key it re-raises has to be given the `code`
     * the character comes from or the engine's `KEY_MAP` cannot map it.
     */
    it('applies a latched Ctrl to a letter that arrives as beforeinput, the Android shape', async () => {
        const h = await mountPane();
        const inserted: (string | null)[] = [];
        h.area.addEventListener('beforeinput', (event) => inserted.push((event as InputEvent).data));

        tap(h.key('ctrl'));
        act(() => {
            fireEvent.keyDown(h.area, { key: 'Unidentified', code: '', keyCode: 229 });
            fireEvent(h.area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: 'c', inputType: 'insertText' }));
        });

        expect(h.renderers.last().keys).toEqual([
            expect.objectContaining({ key: 'c', code: 'KeyC', ctrlKey: true, altKey: false, shiftKey: false })
        ]);
        // The insertion never reached the engine, so the letter is not sent twice.
        expect(inserted).toEqual([]);
        expect(h.key('ctrl').getAttribute('aria-pressed')).toBe('false');
    });

    it('names the key a shifted character comes from, so the modifier lands on a real key', async () => {
        const h = await mountPane();
        tap(h.key('alt'));
        act(() => {
            fireEvent(h.area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: '|', inputType: 'insertText' }));
        });
        expect(h.renderers.last().keys).toEqual([
            expect.objectContaining({ key: '|', code: 'Backslash', shiftKey: true, altKey: true, ctrlKey: false })
        ]);
    });

    /**
     * A suggestion strip inserting a whole word (Gboard did exactly this in device round 2, and
     * "I do it to" reached the PTY) has no single key to put a modifier on. The latch is released
     * rather than left armed to land on whatever comes next, and the text is left to the engine.
     */
    it('releases the latch and leaves predictive text alone', async () => {
        const h = await mountPane();
        const inserted: (string | null)[] = [];
        h.area.addEventListener('beforeinput', (event) => inserted.push((event as InputEvent).data));

        tap(h.key('ctrl'));
        act(() => {
            fireEvent(h.area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: 'hello', inputType: 'insertText' }));
        });
        expect(inserted).toEqual(['hello']);
        expect(h.renderers.last().keys).toEqual([]);
        expect(h.key('ctrl').getAttribute('aria-pressed')).toBe('false');
    });

    /** …and so does a glyph no US key produces: there is no `code` to name for it. */
    it('releases the latch and leaves a glyph off the US layout alone', async () => {
        const h = await mountPane();
        tap(h.key('ctrl'));
        act(() => {
            fireEvent(h.area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: 'é', inputType: 'insertText' }));
        });
        expect(h.renderers.last().keys).toEqual([]);
        expect(h.key('ctrl').getAttribute('aria-pressed')).toBe('false');
    });

    /**
     * THE OTHER FAILURE: the soft keyboard's Enter never reached the PTY. It arrives with an
     * empty `code`, which the engine cannot map and whose printables-only fallback cannot rescue,
     * so the bar cancels it and re-raises it with the `code` the key would have carried.
     */
    it('re-raises a named key that arrives with no code, with nothing latched', async () => {
        const h = await mountPane();
        let dispatched = true;
        act(() => {
            dispatched = fireEvent.keyDown(h.area, { key: 'Enter', code: '', keyCode: 13 });
        });
        expect(dispatched).toBe(false);
        expect(h.renderers.last().keys).toEqual([expect.objectContaining({ key: 'Enter', code: 'Enter', ctrlKey: false, altKey: false })]);
    });

    it.each([
        ['Backspace', 8],
        ['Tab', 9],
        ['Escape', 27],
        ['Delete', 46],
        ['ArrowUp', 38],
        ['ArrowDown', 40],
        ['ArrowLeft', 37],
        ['ArrowRight', 39],
        ['Home', 36],
        ['End', 35]
    ])('re-raises %s with no code the same way', async (name, keyCode) => {
        const h = await mountPane();
        act(() => {
            fireEvent.keyDown(h.area, { key: name, code: '', keyCode });
        });
        expect(h.renderers.last().keys).toEqual([expect.objectContaining({ key: name, code: name })]);
    });

    it('turns a line-break beforeinput into Enter, and takes the latch with it', async () => {
        const h = await mountPane();
        tap(h.key('ctrl'));
        act(() => {
            fireEvent(h.area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: null, inputType: 'insertLineBreak' }));
        });
        expect(h.renderers.last().keys).toEqual([expect.objectContaining({ key: 'Enter', code: 'Enter', ctrlKey: true })]);
        expect(h.key('ctrl').getAttribute('aria-pressed')).toBe('false');
    });

    it('sends one Enter when the keydown and the line break are the same keystroke', async () => {
        const h = await mountPane();
        act(() => {
            fireEvent.keyDown(h.area, { key: 'Enter', code: '', keyCode: 13 });
            fireEvent(h.area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: null, inputType: 'insertLineBreak' }));
        });
        expect(h.renderers.last().keys).toEqual([expect.objectContaining({ key: 'Enter', code: 'Enter' })]);
    });

    /**
     * A PHYSICAL KEYBOARD ON THE PHONE IS UNTOUCHED. Everything above hangs off an EMPTY `code`;
     * a real keyboard sends one, so with nothing latched the bar never sees these keys at all and
     * the engine gets the event the browser raised, not a copy of it.
     */
    it.each([
        ['Enter', 'Enter'],
        ['Backspace', 'Backspace'],
        ['a', 'KeyA']
    ])('leaves a physical %s alone when nothing is latched', async (name, code) => {
        const h = await mountPane();
        let dispatched = false;
        act(() => {
            dispatched = fireEvent.keyDown(h.area, { key: name, code });
        });
        expect(dispatched).toBe(true);
        expect(h.renderers.last().keys).toEqual([]);
    });

    /**
     * …and the rescued key goes through the PANE's kitty interceptor like any other, because all
     * the bar did was give it a `code`. `ESC [ 13 u` is Enter's CSI u form (§TERM-030), which the
     * protocol reaches once `report all keys` is negotiated - with disambiguation alone Enter
     * keeps its `\r` by the spec's compatibility clause, which is `kitty-keyboard.ts`'s own rule
     * and not something this bar may second-guess.
     */
    it('a rescued Enter with the kitty protocol negotiated is encoded by the pane', async () => {
        const h = await mountPane();
        h.setKittyFlags(KITTY_DISAMBIGUATE | KITTY_REPORT_ALL_KEYS);
        act(() => {
            fireEvent.keyDown(h.area, { key: 'Enter', code: '', keyCode: 13 });
        });
        expect(h.pty.last().input).toEqual(['[13u']);
    });

    /**
     * ⇧ AND ENTER: left alone until the application asks for a protocol in which Shift+Enter is a
     * key of its own. With the kitty protocol negotiated (disambiguation alone is enough: a chorded
     * Enter leaves the legacy clause) the pane encodes it as `ESC [ 13 ; 2 u`, the key an agent can
     * bind to a newline; with nothing negotiated the bar sends Enter, never the engine's
     * `ESC [ 27 ; 2 ; 13 ~`.
     */
    it('⇧ reaches Enter only once the pane’s application has negotiated the kitty protocol', async () => {
        const h = await mountPane();
        tap(h.key('shift'));
        tap(h.key('enter'));
        expect(h.renderers.last().keys).toEqual([expect.objectContaining({ key: 'Enter', code: 'Enter' })]);
        expect(h.renderers.last().keys[0]?.shiftKey).toBeUndefined();
        expect(h.key('shift').getAttribute('data-modifier-state')).toBe('off');

        h.setKittyFlags(KITTY_DISAMBIGUATE);
        tap(h.key('shift'));
        tap(h.key('enter'));
        expect(h.renderers.last().keys.at(-1)).toEqual(expect.objectContaining({ key: 'Enter', code: 'Enter', shiftKey: true }));
        expect(h.pty.last().input.at(-1)).toBe('\u001b[13;2u');
    });

    /** …and a ⇧ latched onto Tab under the same protocol is the protocol's Shift+Tab. */
    it('⇧ then Tab under the kitty protocol is the pane’s own Shift+Tab encoding', async () => {
        const h = await mountPane();
        h.setKittyFlags(KITTY_DISAMBIGUATE);
        tap(h.key('shift'));
        tap(h.key('tab'));
        expect(h.pty.last().input.at(-1)).toBe('\u001b[9;2u');
    });

    it('AND NOT ON DESKTOP: a keydown with no code is nobody’s business', async () => {
        setFormFactor('desktop');
        const h = await mountPane();
        expect(h.bar).toBeNull();
        let dispatched = false;
        act(() => {
            dispatched = fireEvent.keyDown(h.area, { key: 'Enter', code: '', keyCode: 13 });
        });
        expect(dispatched).toBe(true);
        expect(h.renderers.last().keys).toEqual([]);
    });

    it('latches Alt the same way, and the two compose', async () => {
        const h = await mountPane();
        tap(h.key('ctrl'));
        tap(h.key('alt'));
        expect(h.key('alt').getAttribute('aria-pressed')).toBe('true');
        act(() => {
            fireEvent.keyDown(h.area, { key: 'x', code: 'KeyX' });
        });
        expect(h.renderers.last().keys).toEqual([
            expect.objectContaining({ key: 'x', ctrlKey: true, altKey: true })
        ]);
        expect(h.key('ctrl').getAttribute('aria-pressed')).toBe('false');
        expect(h.key('alt').getAttribute('aria-pressed')).toBe('false');
    });

    /**
     * B3: a SLOW second tap still cancels, as it always did; only a second tap inside the lock
     * window locks (the block below).
     */
    it('a second tap on a latched modifier, after the lock window, unlatches it, and adds no listener to the pane', async () => {
        const h = await mountPane();
        const now = vi.spyOn(Date, 'now');
        now.mockReturnValue(10_000);
        tap(h.key('ctrl'));
        now.mockReturnValue(10_000 + MODIFIER_LOCK_WINDOW_MS + 1);
        tap(h.key('ctrl'));
        expect(h.key('ctrl').getAttribute('aria-pressed')).toBe('false');
        expect(h.key('ctrl').getAttribute('data-modifier-state')).toBe('off');
        act(() => {
            fireEvent.keyDown(h.area, { key: 'c', code: 'KeyC' });
        });
        expect(h.renderers.last().keys).toEqual([]);
    });

    it('does not spend the latch on a modifier key held down on a hardware keyboard', async () => {
        const h = await mountPane();
        tap(h.key('ctrl'));
        act(() => {
            fireEvent.keyDown(h.area, { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
        });
        expect(h.key('ctrl').getAttribute('aria-pressed')).toBe('true');
        expect(h.renderers.last().keys).toEqual([]);
    });

    it('leaves a composing key to the IME', async () => {
        const h = await mountPane();
        tap(h.key('ctrl'));
        act(() => {
            fireEvent.keyDown(h.area, { key: 'Process', code: 'KeyA', keyCode: 229 });
        });
        expect(h.key('ctrl').getAttribute('aria-pressed')).toBe('true');
        expect(h.renderers.last().keys).toEqual([]);
    });

    /**
     * THE KEYBOARD KEY IS A TOGGLE (device round 3, 2026-09-04).
     *
     * It used to be a one-way dismiss, on the theory that the way back was the engine's own
     * `touchend` focus (`terminal.ts:490-493`) and the bar never had to focus anything. That is
     * still the way back from the terminal itself, but with the bar no longer restoring the caret
     * a person who has hidden the keyboard needs a way to ask for it that is not "tap the pane
     * you were reading". So the key reads the caret and does the other one.
     */
    it('hides the software keyboard when the engine holds the caret, and shows it when it does not', async () => {
        const h = await mountPane();
        const key = h.key('hide-keyboard');
        expect(document.activeElement).toBe(h.area);
        expect(key.textContent).toBe('Hide');
        expect(key.getAttribute('aria-label')).toBe('Hide keyboard');
        expect(key.getAttribute('aria-pressed')).toBe('true');

        tap(key);
        expect(document.activeElement).not.toBe(h.area);
        expect(key.textContent).toBe('Show');
        expect(key.getAttribute('aria-label')).toBe('Show keyboard');
        expect(key.getAttribute('aria-pressed')).toBe('false');

        // …and back, which is the ONE focus the bar may cause, because the person asked for it.
        tap(key);
        expect(document.activeElement).toBe(h.area);
        expect(key.textContent).toBe('Hide');
        expect(key.getAttribute('aria-pressed')).toBe('true');
    });

    /**
     * The state is READ, not remembered: the engine's own `touchend` focus and the pane's focus
     * effects move the caret without asking the bar, and the key has to say the truth afterwards.
     *
     * This is the FALLBACK lane, and it is what the two tests above are as well: nothing here
     * publishes `data-keyboard-viewport`, which is the state of a desktop, of jsdom and of the
     * tick before `main.tsx` binds C7. The block below owns the case where something does.
     */
    it('follows the caret when something else moves it, where no keyboard viewport is published', async () => {
        const h = await mountPane();
        const key = h.key('hide-keyboard');
        act(() => h.area.blur());
        expect(key.textContent).toBe('Show');
        act(() => h.area.focus());
        expect(key.textContent).toBe('Hide');
    });

    /**
     * ── THE LABEL NAMES THE KEYBOARD, NOT THE CARET (owner device round 6, 2026-09-07) ─────
     *
     * "The hide/show button always starts with Hide, which requires pressing twice to show."
     * Android, Chrome, the installed PWA. The cause is in the two tests above: a focused pane
     * claims the caret the moment it mounts (`app/pane-focus.ts` `armCaretClaim` calls the
     * engine's own `focus()`), and a programmatic focus with no gesture behind it does not
     * summon Android's keyboard - so the app opened with the caret on the textarea, no keyboard
     * on screen, and a key that said Hide.
     *
     * So the state now comes from C7's `data-keyboard-viewport` where it is published, and only
     * from the caret where it is not. These drive it through C7's OWN publisher rather than by
     * writing the attribute here: `bindKeyboardViewport` over `testing.ts`'s fake phone window
     * and this document, so what the bar reads is what `main.tsx` would have written for the
     * same window. The bar hears it through a `MutationObserver` on `<html>`, whose callback is
     * a microtask, which is what every `settle()` below is waiting for.
     */
    describe('the keyboard toggle reads the viewport, not the caret (device round 6)', () => {
        let phone: FakePhoneWindow;
        let unbind: () => void;

        beforeEach(() => {
            phone = createFakePhoneWindow();
            unbind = bindKeyboardViewport(document, phone);
        });

        afterEach(() => {
            // Puts `<html>` back the way the binder's own unsubscribe does, so no later test in
            // any file inherits a keyboard.
            unbind();
        });

        /** What `<html>` says, which is the input the whole block turns on. */
        const mode = (): string => document.documentElement.dataset['keyboardViewport'] ?? '(unset)';

        /**
         * THE OWNER'S REPORT. The pane holds the caret at mount and no keyboard is up, so the
         * key is the way IN to the keyboard and has to say so on the first look.
         */
        it('starts on Show when the pane holds the caret with no keyboard on screen', async () => {
            const h = await mountPane();
            expect(document.activeElement).toBe(h.area);
            expect(mode()).toBe('none');
            const key = h.key('hide-keyboard');
            expect(key.textContent).toBe('Show');
            expect(key.getAttribute('aria-label')).toBe('Show keyboard');
            expect(key.getAttribute('aria-pressed')).toBe('false');
        });

        /** …and with the caret away as well: neither answer comes from the caret any more. */
        it('starts on Show with the caret away too', async () => {
            const h = await mountPane();
            act(() => h.area.blur());
            expect(h.key('hide-keyboard').textContent).toBe('Show');
        });

        /**
         * A keyboard that takes space from the LAYOUT viewport is the owner's Chrome under
         * `interactive-widget=resizes-content`, and one that takes it from the visual viewport
         * alone is iOS and every engine that ignores the key. Both are a keyboard.
         */
        it('reads Hide once a keyboard takes space, in either mode', async () => {
            const h = await mountPane();
            const key = h.key('hide-keyboard');

            await act(async () => {
                phone.raiseKeyboardResizingContent(300);
                await Promise.resolve();
            });
            expect(mode()).toBe('resizes-content');
            expect(key.textContent).toBe('Hide');
            expect(key.getAttribute('aria-label')).toBe('Hide keyboard');
            expect(key.getAttribute('aria-pressed')).toBe('true');

            await act(async () => {
                phone.lowerKeyboard();
                phone.shrinkWindow(0);
                await Promise.resolve();
            });
            expect(key.textContent).toBe('Show');

            await act(async () => {
                phone.raiseKeyboard(300);
                await Promise.resolve();
            });
            expect(mode()).toBe('resizes-visual');
            expect(key.textContent).toBe('Hide');
        });

        /**
         * ANDROID'S BACK GESTURE, which is the shape no focus listener can see: the keyboard
         * goes away and the caret stays exactly where it was. Round 3's rule read that as a
         * keyboard still up and offered to hide it again.
         */
        it('reads Show after a back-gesture dismissal, with the caret still in the textarea', async () => {
            const h = await mountPane();
            const key = h.key('hide-keyboard');
            await act(async () => {
                phone.raiseKeyboard(300);
                await Promise.resolve();
            });
            expect(key.textContent).toBe('Hide');

            // The gesture: the viewport comes back and nothing touches the caret.
            await act(async () => {
                phone.lowerKeyboard();
                await Promise.resolve();
            });
            expect(document.activeElement).toBe(h.area);
            expect(key.textContent).toBe('Show');
        });

        /**
         * …and the converse, which is the same primacy seen from the other side: Android may
         * answer a tap on a 44 px button by moving focus to it, and the keyboard does NOT go
         * down for that. The label must not offer to show what is already there.
         */
        it('stays on Hide when a tap moves the caret off the textarea with the keyboard still up', async () => {
            const h = await mountPane();
            await act(async () => {
                phone.raiseKeyboard(300);
                await Promise.resolve();
            });
            const key = h.key('hide-keyboard');
            expect(key.textContent).toBe('Hide');

            // What the touch recognizer does when `preventDefault` on the pointer-down does not
            // hold: the caret lands on the button, and no viewport moves.
            act(() => {
                fireEvent.pointerDown(h.key('esc'));
                h.key('esc').focus();
                fireEvent.click(h.key('esc'));
            });
            expect(document.activeElement).not.toBe(h.area);
            expect(key.textContent).toBe('Hide');
            expect(h.renderers.last().keys.map((init) => init.key)).toEqual(['Escape']);
        });

        /**
         * TAPPING HIDE, end to end: the caret goes at the tap and the LABEL follows the
         * keyboard, which on a real phone leaves a beat between the two. The bar says Hide until
         * the keyboard is actually gone, because that is when it is gone.
         */
        it('hides on a tap, and turns into Show when the keyboard has actually left', async () => {
            const h = await mountPane();
            await act(async () => {
                phone.raiseKeyboard(300);
                await Promise.resolve();
            });
            const key = h.key('hide-keyboard');
            tap(key);
            expect(document.activeElement).not.toBe(h.area);
            expect(key.textContent).toBe('Hide');

            await act(async () => {
                phone.lowerKeyboard();
                await Promise.resolve();
            });
            expect(key.textContent).toBe('Show');
        });

        /**
         * TAPPING SHOW FROM THE STATE THE OWNER OPENS THE APP IN, which is the half a corrected
         * label alone would not have fixed.
         *
         * `showKeyboard` is `focus()` on the engine's textarea, and a `focus()` on the element
         * that already holds the caret raises no event and summons no keyboard. The pane claimed
         * the caret at mount, so the one tap has to MOVE it: release, then take it back, inside
         * the same tap. That is what the owner's two presses were doing by accident.
         */
        it('makes the Show tap a caret MOVE when the pane is already holding it', async () => {
            const h = await mountPane();
            expect(document.activeElement).toBe(h.area);
            const order: string[] = [];
            const blur = vi.spyOn(h.area, 'blur').mockImplementation(function (this: HTMLTextAreaElement) {
                order.push('blur');
                HTMLElement.prototype.blur.call(this);
            });
            const focus = vi.spyOn(h.area, 'focus').mockImplementation(function (this: HTMLTextAreaElement) {
                order.push('focus');
                HTMLElement.prototype.focus.call(this);
            });

            tap(h.key('hide-keyboard'));
            expect(order).toEqual(['blur', 'focus']);
            expect(blur).toHaveBeenCalledTimes(1);
            expect(focus).toHaveBeenCalledTimes(1);
            expect(document.activeElement).toBe(h.area);
        });

        /** …and from the caret being elsewhere it is the plain focus it always was. */
        it('does not blur anything when the caret is not on the engine', async () => {
            const h = await mountPane();
            act(() => h.area.blur());
            const blur = vi.spyOn(h.area, 'blur');
            const focus = vi.spyOn(h.area, 'focus');
            tap(h.key('hide-keyboard'));
            expect(blur).not.toHaveBeenCalled();
            expect(focus).toHaveBeenCalledTimes(1);
            expect(document.activeElement).toBe(h.area);
        });

        /**
         * The bar goes with the pane's focus and comes back with it, and the keyboard does not
         * wait for either: a bar that mounts into a keyboard that is already up has to say Hide
         * on its first render, which is the same "no initial state to get wrong" as the mount
         * case at the top of this block.
         */
        it('reads the keyboard that arrived while it was unmounted', async () => {
            const h = await mountPane();
            await h.rerender({ focused: false });
            expect(h.bar).toBeNull();
            await act(async () => {
                phone.raiseKeyboard(300);
                await Promise.resolve();
            });
            expect(mode()).toBe('resizes-visual');
            await h.rerender({ focused: true });
            expect(h.key('hide-keyboard').textContent).toBe('Hide');
        });
    });

    /** THE BAR NEVER FOCUSES ANYTHING, except that one key. */
    it('calls focus on nothing at all for an ordinary key, a modifier or Paste', async () => {
        const h = await mountPane();
        const focus = vi.spyOn(h.area, 'focus');
        tap(h.key('esc'));
        tap(h.key('ctrl'));
        tap(h.key('up'));
        tap(h.key('paste'));
        expect(focus).not.toHaveBeenCalled();
    });

    /**
     * …and every key still routes with the caret nowhere near the terminal, which is what makes
     * the paragraph above affordable. The engine binds `keydown` on the CONTAINER, so an event
     * dispatched at a blurred textarea still reaches it (measured against the real engine in the
     * block above); here it is the PANE's own kitty interceptor that has to keep working.
     */
    it('routes every key with the caret on the body', async () => {
        const h = await mountPane();
        act(() => h.area.blur());
        expect(document.activeElement).toBe(document.body);

        tap(h.key('esc'));
        tap(h.key('up'));
        tap(h.key('ctrl'));
        act(() => {
            fireEvent.keyDown(h.area, { key: 'c', code: 'KeyC' });
        });
        expect(h.renderers.last().keys).toEqual([
            expect.objectContaining({ key: 'Escape' }),
            expect.objectContaining({ key: 'ArrowUp' }),
            expect.objectContaining({ key: 'c', ctrlKey: true })
        ]);
        expect(document.activeElement).toBe(document.body);
    });

    it('a blurred pane still encodes through the pane’s kitty interceptor', async () => {
        const h = await mountPane();
        h.setKittyFlags(1);
        act(() => h.area.blur());
        tap(h.key('esc'));
        expect(h.pty.last().input).toEqual([`${ESC}[27u`]);
        expect(document.activeElement).toBe(document.body);
    });

    /**
     * C4 - the pane's half of Paste: whatever the clipboard hands back goes to the ENGINE's own
     * input as a `paste` event, which is where bracketing is decided. The bytes are pinned
     * against the real engine above; what is pinned here is the wiring.
     */
    it('sends the clipboard to the engine input as a paste event', async () => {
        stubClipboard({ readText: () => Promise.resolve('from-the-clipboard') });
        const h = await mountPane();
        const pasted: string[] = [];
        h.area.addEventListener('paste', (event) => {
            pasted.push((event as ClipboardEvent & { clipboardData: { getData(t: string): string } }).clipboardData.getData('text'));
        });

        tap(h.key('paste'));
        await settle();

        expect(pasted).toEqual(['from-the-clipboard']);
        // Paste is a key like any other now: enabled, named, and not a keystroke.
        expect(h.key('paste').disabled).toBe(false);
        expect(h.key('paste').getAttribute('aria-disabled')).toBeNull();
        expect(h.renderers.last().keys).toEqual([]);
    });

    /**
     * THE KITTY CASE (§TERM-030). Nothing in the bar knows the protocol exists: the key is raised
     * at the engine's input, the pane's own capture-phase interceptor on the host recognises it,
     * and `ESC [ 27 u` goes up the pane's PTY stream. A bar that encoded bytes itself would have
     * had to learn this - and would have got it wrong the moment the flags changed.
     */
    it('a bar key with the kitty protocol negotiated is encoded by the PANE, not by the bar', async () => {
        const h = await mountPane();
        h.setKittyFlags(1);
        const atEngine: string[] = [];
        h.area.addEventListener('keydown', (event) => atEngine.push(event.key));

        tap(h.key('esc'));

        expect(h.pty.last().input).toEqual(['[27u']);
        // …and the engine never saw it, which is what the capture-phase interception buys.
        expect(atEngine).toEqual([]);
        // The bar still just asked for a key: no escape sequence was assembled here.
        expect(h.renderers.last().keys).toEqual([expect.objectContaining({ key: 'Escape', code: 'Escape' })]);
    });

    it('a latched Ctrl reaches the kitty encoder too, with the modifier on it', async () => {
        const h = await mountPane();
        h.setKittyFlags(1);
        tap(h.key('ctrl'));
        act(() => {
            fireEvent.keyDown(h.area, { key: 'c', code: 'KeyC' });
        });
        // `ESC [ 99 ; 5 u` - codepoint 99 (`c`), modifier 5 (ctrl+1). The re-raised event goes
        // through the pane's interceptor exactly as a physical Ctrl+C would.
        expect(h.pty.last().input).toEqual(['[99;5u']);
    });

    it('drops the latch when the bar goes away, so the next pane inherits nothing', async () => {
        const h = await mountPane();
        tap(h.key('ctrl'));
        await h.rerender({ focused: false });
        expect(h.bar).toBeNull();
        act(() => {
            fireEvent.keyDown(h.area, { key: 'c', code: 'KeyC' });
        });
        expect(h.renderers.last().keys).toEqual([]);
    });
});

// ── C4: the fallback field and the Copy pill ────────────────────────────────────────
//
// Driven against the bar on its own rather than through a pane: both surfaces are the bar's, the
// pane contributes nothing to either, and mounting the bar directly is what lets the clipboard
// seams be handed in as values instead of patched onto a global.

interface BarHarness {
    root: HTMLElement;
    pasted: string[];
    written: string[];
    query(attr: string): HTMLElement | null;
    key(id: string): HTMLButtonElement;
    field(): HTMLTextAreaElement;
}

function mountBar(props: Partial<KeyBarProps> = {}): BarHarness {
    const root = document.createElement('div');
    root.className = 'relative';
    document.body.appendChild(root);
    const pasted: string[] = [];
    const written: string[] = [];
    render(
        <KeyBar
            paneID="pane-1"
            sendKey={() => true}
            captureRoot={{ current: root }}
            hideKeyboard={() => undefined}
            showKeyboard={() => undefined}
            pasteText={(text) => {
                pasted.push(text);
                return true;
            }}
            writeClipboard={(text) => {
                written.push(text);
                return Promise.resolve();
            }}
            {...props}
        />,
        { container: root }
    );
    return {
        root,
        pasted,
        written,
        query: (attr) => root.querySelector(`[${attr}]`),
        key: (id) => root.querySelector(`[data-terminal-key="${id}"]`) as HTMLButtonElement,
        field: () => root.querySelector('[data-terminal-paste-field] textarea') as HTMLTextAreaElement
    };
}

/** The `clipboard-write` frame the daemon broadcasts for an OSC 52 a pane raised. */
function offerFrame(paneID: string, text: string, bytes = text.length): Record<string, unknown> {
    return { type: CLIPBOARD_WRITE_MESSAGE, paneID, workspaceID: 'ws-1', text, bytes };
}

describe('KeyBar: paste', () => {
    afterEach(() => {
        cleanup();
        stubClipboard(null);
        resetClipboardOffersForTests();
        vi.restoreAllMocks();
    });

    it('reads the clipboard inside the tap and hands the text to the pane', async () => {
        const h = mountBar({ readClipboard: () => Promise.resolve('hello') });
        tap(h.key('paste'));
        await settle();
        expect(h.pasted).toEqual(['hello']);
        expect(h.query('data-terminal-paste-field')).toBeNull();
    });

    it('ignores an empty clipboard rather than pasting nothing', async () => {
        const h = mountBar({ readClipboard: () => Promise.resolve('') });
        tap(h.key('paste'));
        await settle();
        expect(h.pasted).toEqual([]);
        expect(h.query('data-terminal-paste-field')).toBeNull();
    });

    /**
     * The refusal is the interesting case, and it is the common one on a phone: an insecure
     * context has no `navigator.clipboard` at all, iOS raises its own confirmation that can be
     * dismissed, and a browser may simply say no. All three land on the same field.
     */
    it('opens a focused paste field when the clipboard read is refused', async () => {
        const h = mountBar({ readClipboard: () => Promise.reject(new Error('NotAllowedError')) });
        tap(h.key('paste'));
        await settle();
        const field = h.field();
        expect(field).not.toBeNull();
        expect(document.activeElement).toBe(field);

        act(() => {
            const event = new Event('paste', { bubbles: true, cancelable: true });
            Object.defineProperty(event, 'clipboardData', { value: { getData: (): string => 'pasted-by-hand' } });
            field.dispatchEvent(event);
        });
        expect(h.pasted).toEqual(['pasted-by-hand']);
        expect(h.query('data-terminal-paste-field')).toBeNull();
    });

    it('opens the same field when the page has no clipboard read at all', async () => {
        const h = mountBar({ readClipboard: null });
        tap(h.key('paste'));
        await settle();
        expect(h.query('data-terminal-paste-field')).not.toBeNull();
        expect(h.pasted).toEqual([]);
    });

    it('sends what was typed into the field on Enter, and gives up on Escape', async () => {
        const h = mountBar({ readClipboard: null });
        tap(h.key('paste'));
        await settle();
        const field = h.field();
        act(() => {
            fireEvent.change(field, { target: { value: 'typed' } });
            fireEvent.keyDown(field, { key: 'Enter', code: 'Enter' });
        });
        expect(h.pasted).toEqual(['typed']);
        expect(h.query('data-terminal-paste-field')).toBeNull();

        tap(h.key('paste'));
        await settle();
        act(() => {
            fireEvent.keyDown(h.field(), { key: 'Escape', code: 'Escape' });
        });
        expect(h.pasted).toEqual(['typed']);
        expect(h.query('data-terminal-paste-field')).toBeNull();
    });

    it('closes on the cancel button without pasting', async () => {
        const h = mountBar({ readClipboard: null });
        tap(h.key('paste'));
        await settle();
        tap(h.root.querySelector('[data-testid="terminal-paste-cancel-pane-1"]') as HTMLElement);
        expect(h.query('data-terminal-paste-field')).toBeNull();
        expect(h.pasted).toEqual([]);
    });

    it('falls back to navigator.clipboard when no reader is injected', async () => {
        stubClipboard({ readText: () => Promise.resolve('from-navigator') });
        const h = mountBar();
        tap(h.key('paste'));
        await settle();
        expect(h.pasted).toEqual(['from-navigator']);
    });
});

describe('KeyBar: the OSC 52 Copy pill', () => {
    afterEach(() => {
        cleanup();
        stubClipboard(null);
        resetClipboardOffersForTests();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    /**
     * §TERM-046's phone end. The daemon has already parsed the OSC 52 and checked the
     * `clipboard-write` setting; what arrives is a copy the user's own setting allowed. On a
     * phone the silent `navigator.clipboard.writeText` behind it is gated on transient
     * activation that a pane's own output cannot supply, so the pill's tap is the gesture.
     */
    it('shows a pill for a copy made in THIS pane, and writes it on tap', () => {
        const handler = createClipboardWriteHandler({ shellWindowID: null, writeText: null, log: () => undefined });
        const h = mountBar();
        expect(h.query('data-terminal-copy-pill')).toBeNull();

        act(() => {
            handler(offerFrame('pane-1', 'copied-text', 11));
        });
        const pill = h.query('data-terminal-copy-pill');
        expect(pill).not.toBeNull();
        expect(pill?.textContent).toContain('11 bytes');

        tap(h.root.querySelector('[data-testid="terminal-copy-pill-button-pane-1"]') as HTMLElement);
        expect(h.written).toEqual(['copied-text']);
        expect(h.query('data-terminal-copy-pill')).toBeNull();
    });

    it('ignores a copy made in another pane', () => {
        const handler = createClipboardWriteHandler({ shellWindowID: null, writeText: null, log: () => undefined });
        const h = mountBar();
        act(() => {
            handler(offerFrame('pane-2', 'not-mine'));
        });
        expect(h.query('data-terminal-copy-pill')).toBeNull();
    });

    it('stays up long enough for a thumb to find it (owner device round 4)', () => {
        // The number itself, pinned: round 4 missed the pill on the first try at C4's 6 s, and
        // the countdown has to cover noticing it as well as reaching it. The tests below drive
        // the constant, so without this one it could go back to 6 s and stay green.
        expect(COPY_PILL_TIMEOUT_MS).toBeGreaterThanOrEqual(12_000);
        expect(COPY_PILL_TIMEOUT_MS).toBeLessThanOrEqual(20_000);
    });

    it('takes itself away after a few seconds', () => {
        vi.useFakeTimers();
        const handler = createClipboardWriteHandler({ shellWindowID: null, writeText: null, log: () => undefined });
        const h = mountBar();
        act(() => {
            handler(offerFrame('pane-1', 'copied-text'));
        });
        expect(h.query('data-terminal-copy-pill')).not.toBeNull();
        act(() => {
            vi.advanceTimersByTime(COPY_PILL_TIMEOUT_MS + 1);
        });
        expect(h.query('data-terminal-copy-pill')).toBeNull();
        expect(h.written).toEqual([]);
    });

    it('re-arms for a second copy of the same text', () => {
        vi.useFakeTimers();
        const handler = createClipboardWriteHandler({ shellWindowID: null, writeText: null, log: () => undefined });
        const h = mountBar();
        act(() => {
            handler(offerFrame('pane-1', 'same'));
        });
        act(() => {
            vi.advanceTimersByTime(COPY_PILL_TIMEOUT_MS - 100);
        });
        act(() => {
            handler(offerFrame('pane-1', 'same'));
        });
        act(() => {
            vi.advanceTimersByTime(200);
        });
        // The first countdown would have expired by now; the second offer restarted it.
        expect(h.query('data-terminal-copy-pill')).not.toBeNull();
    });

    it('stops listening when the bar goes away', () => {
        const handler = createClipboardWriteHandler({ shellWindowID: null, writeText: null, log: () => undefined });
        mountBar();
        cleanup();
        // No listener, no throw, and nothing rendered anywhere.
        act(() => {
            handler(offerFrame('pane-1', 'copied-text'));
        });
        expect(document.querySelector('[data-terminal-copy-pill]')).toBeNull();
    });
});

/** The same pill for a link a tap landed on (`offerLink`, 2026-10-18). */
describe('KeyBar: the link pill', () => {
    afterEach(() => {
        cleanup();
        stubClipboard(null);
        resetClipboardOffersForTests();
    });

    it('opens the link in this browser from a plain link, and copies it on the other button', () => {
        const h = mountBar();
        act(() => {
            offerLink('pane-1', 'https://example.com/a/long/path/to/somewhere/far/away');
        });
        const open = h.root.querySelector('[data-testid="terminal-link-pill-open-pane-1"]') as HTMLAnchorElement;
        expect(open.getAttribute('href')).toBe('https://example.com/a/long/path/to/somewhere/far/away');
        expect(open.getAttribute('target')).toBe('_blank');
        expect(open.getAttribute('rel')).toBe('noopener noreferrer');
        // The caption the desktop's link menu uses, elided for a phone's width.
        expect(open.textContent).toBe('Open example.com/a/lon…e/far/away');

        const copy = h.root.querySelector('[data-testid="terminal-copy-pill-button-pane-1"]') as HTMLElement;
        expect(copy.textContent).toBe('Copy link');
        tap(copy);
        expect(h.written).toEqual(['https://example.com/a/long/path/to/somewhere/far/away']);
        expect(h.query('data-terminal-copy-pill')).toBeNull();
    });

    it('takes itself down once Open is tapped', () => {
        const h = mountBar();
        act(() => {
            offerLink('pane-1', 'https://example.com/a');
        });
        const open = h.root.querySelector('[data-testid="terminal-link-pill-open-pane-1"]') as HTMLElement;
        // jsdom does not navigate; what is under test is that the pill goes.
        open.addEventListener('click', (event) => event.preventDefault());
        tap(open);
        expect(h.query('data-terminal-copy-pill')).toBeNull();
        expect(h.written).toEqual([]);
    });

    it('ignores a link offered to another pane', () => {
        const h = mountBar();
        act(() => {
            offerLink('pane-2', 'https://example.com/a');
        });
        expect(h.query('data-terminal-copy-pill')).toBeNull();
    });
});

describe('a terminal pane on a DESKTOP has neither surface', () => {
    afterEach(() => {
        cleanup();
        observers.restore();
        setFormFactor(null);
        resetClipboardOffersForTests();
    });

    it('renders no pill and no paste field for an OSC 52 copy', async () => {
        observers = installFakeResizeObserver();
        setFormFactor('desktop');
        const handler = createClipboardWriteHandler({ shellWindowID: null, writeText: null, log: () => undefined });
        const h = await mountPane();
        act(() => {
            handler(offerFrame('pane-1', 'copied-text'));
        });
        expect(h.root.querySelector('[data-terminal-copy-pill]')).toBeNull();
        expect(h.root.querySelector('[data-terminal-key-bar]')).toBeNull();
    });
});

/**
 * The one thing a character cannot tell you about itself: which key it came from. A letter that
 * arrives through `beforeinput` carries no `code`, and the engine maps keys by `code`.
 */
describe('characterKey', () => {
    it.each([
        ['c', 'KeyC', false],
        ['C', 'KeyC', true],
        ['x', 'KeyX', false],
        ['7', 'Digit7', false],
        ['&', 'Digit7', true],
        ['-', 'Minus', false],
        ['_', 'Minus', true],
        ['/', 'Slash', false],
        ['?', 'Slash', true],
        ['|', 'Backslash', true],
        ['\\', 'Backslash', false],
        [' ', 'Space', false]
    ])('names %s as %s', (character, code, shiftKey) => {
        expect(characterKey(character)).toEqual({ code, shiftKey });
    });

    it('answers null for anything off the US layout, which is what leaves it alone', () => {
        for (const character of ['é', '漢', '🙂', '']) expect(characterKey(character)).toBeNull();
    });
});

describe('withSticky', () => {
    it('adds the latched modifiers and never takes a key’s own away', () => {
        expect(withSticky({ key: '|', code: 'Backslash', shiftKey: true }, { ctrl: true, alt: false, shift: false })).toEqual({
            key: '|',
            code: 'Backslash',
            shiftKey: true,
            ctrlKey: true,
            altKey: false
        });
        expect(withSticky({ key: 'c', code: 'KeyC', ctrlKey: true }, { ctrl: false, alt: true, shift: false })).toEqual({
            key: 'c',
            code: 'KeyC',
            ctrlKey: true,
            altKey: true
        });
    });

    it('adds a latched ⇧ to Tab and the arrows, to Enter only under the kitty protocol, and to no printable', () => {
        const shift = { ctrl: false, alt: false, shift: true };
        expect(withSticky({ key: 'Tab', code: 'Tab' }, shift)).toEqual({ key: 'Tab', code: 'Tab', ctrlKey: false, altKey: false, shiftKey: true });
        expect(withSticky({ key: 'ArrowUp', code: 'ArrowUp' }, shift).shiftKey).toBe(true);
        expect(withSticky({ key: 'Enter', code: 'Enter' }, shift).shiftKey).toBeUndefined();
        expect(withSticky({ key: 'Enter', code: 'Enter' }, shift, true).shiftKey).toBe(true);
        expect(withSticky({ key: '/', code: 'Slash' }, shift)).toEqual({ key: '/', code: 'Slash', ctrlKey: false, altKey: false });
        expect(withSticky({ key: 'Escape', code: 'Escape' }, shift).shiftKey).toBeUndefined();
    });
});
