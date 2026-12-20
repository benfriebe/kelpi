/**
 * C3: the pane under a thumb (docs/MOBILE-PLAN.md §4).
 *
 * A separate file from `TerminalPane.test.tsx` and `TerminalPane.keyboard.test.tsx` for the reason
 * C2 gives in its own header: several lanes are editing this component in the same hours, and one
 * 1,800-line test file is a merge conflict per assertion.
 *
 * The gesture's arithmetic is `touch-scroll.test.ts`'s subject and the engine's scroll is
 * `renderer.scroll.test.ts`'s. What is left - and it is the part the owner's device round is
 * about - is the WIRING: that a drag reaches the renderer, that a touch reaches the PTY only when
 * an application asked for the mouse, that a long press ends in a Copy pill, and that a desktop
 * pane is the pane it has always been.
 */

import { act, cleanup, render } from '@testing-library/react';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { onClipboardOffer, resetClipboardOffersForTests, type ClipboardOffer } from '../state/clipboard';
import { ClipboardPill } from './ClipboardPill';
import { PhoneKeyBar } from './PhoneKeyBar';
import { ENGINE_AUTOFOCUS_WINDOW_MS, PINCH_ATTRIBUTE, TerminalPane } from './TerminalPane';
import {
    createFakePhoneWindow,
    createFakePtyApi,
    createFakeRendererFactory,
    installFakeResizeObserver,
    type FakePhoneWindow,
    type FakeRenderer
} from './testing';
import { PHONE_TERMINAL_FONT_SIZE_KEY, resetPhoneTerminalFontSizeForTests, writePhoneTerminalFontSize } from './phone-font-size';
import { PHONE_TYPING_ATTR, PHONE_TYPING_REQUEST_EVENT, type PhoneTypingRequestDetail } from './phone-typing';
import { TERMINAL_SCROLL_ATTRIBUTE } from './touch-scroll';

/** The cell every phone test in this directory uses: 10x20 CSS px. */
const CELL = { width: 10, height: 20 };
const PANE = { width: 390, height: 844 };

let observers: ReturnType<typeof installFakeResizeObserver>;

beforeEach(() => {
    vi.useFakeTimers();
    observers = installFakeResizeObserver();
    resetClipboardOffersForTests();
});

afterEach(() => {
    cleanup();
    observers.restore();
    resetClipboardOffersForTests();
    resetPhoneTerminalFontSizeForTests();
    vi.useRealTimers();
});

async function settle(): Promise<void> {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
}

interface Harness {
    readonly win: FakePhoneWindow;
    readonly pty: ReturnType<typeof createFakePtyApi>;
    /** The content row, where the session shows link and copy offers. */
    readonly row: HTMLElement;
    readonly root: HTMLElement;
    readonly host: HTMLElement;
    /** A stand-in for the engine's own canvas: below the host, where both engines put theirs. */
    readonly engine: HTMLElement;
    readonly engineEvents: string[];
    /** Every typing mode the pane asked the shell stand-in for (`phone-typing.ts`), in order. */
    readonly typingRequests: string[];
    renderer(): FakeRenderer;
}

type ProbeLinkURL = (paneID: string, row: number, col: number) => Promise<string | null>;

async function mountPane({
    coarse = true,
    probeLinkURL,
    typing,
    autoFocusOnOpen
}: {
    coarse?: boolean;
    probeLinkURL?: ProbeLinkURL;
    /** Device round 1: the phone session's typing mode around the pane (`phone-typing.ts`). */
    typing?: 'compose' | 'raw';
    autoFocusOnOpen?: boolean;
} = {}): Promise<Harness> {
    const typingRequests: string[] = [];
    const win = createFakePhoneWindow({ ...PANE, coarse });
    const renderers = createFakeRendererFactory({ cell: CELL, ...(autoFocusOnOpen === undefined ? {} : { autoFocusOnOpen }) });
    const pty = createFakePtyApi();
    function Row(): ReactElement {
        const row = useRef<HTMLDivElement | null>(null);
        const [mode, setMode] = useState(typing);
        /*
         * A stand-in for `PhoneShell`'s answer to a pane's typing request: the mode is committed
         * synchronously and, for raw, the caret goes to the engine inside the same event, as the
         * shell's `enterRawMode` does; Done (compose) lets it go.
         */
        useEffect(() => {
            const box = row.current;
            if (box === null || typing === undefined) return;
            const onRequest = (event: Event): void => {
                const wanted = (event as CustomEvent<PhoneTypingRequestDetail>).detail.mode;
                typingRequests.push(wanted);
                event.preventDefault();
                flushSync(() => setMode(wanted));
                const area = box.querySelector('[data-terminal-host] textarea');
                if (!(area instanceof HTMLElement)) return;
                if (wanted === 'raw') area.focus();
                else area.blur();
            };
            box.addEventListener(PHONE_TYPING_REQUEST_EVENT, onRequest);
            return () => box.removeEventListener(PHONE_TYPING_REQUEST_EVENT, onRequest);
        }, []);
        return (
            <div ref={row} className="relative flex min-h-0 flex-1" {...(mode === undefined ? {} : { [PHONE_TYPING_ATTR]: mode })}>
                <TerminalPane
                    paneID="pane-touch"
                    ptyApi={pty}
                    focused
                    visible
                    createRenderer={renderers.factory}
                    measure={() => ({ width: PANE.width, height: PANE.height })}
                    formFactorWindow={win}
                    probeLinkURL={probeLinkURL}
                />
                {coarse ? <ClipboardPill paneID="pane-touch" /> : null}
                <PhoneKeyBar paneID="pane-touch" contentRow={row} formFactorWindow={win} show={mode === 'compose' ? 'never' : 'always'} />
            </div>
        );
    }
    const view = render(<Row />);
    await settle();
    const row = view.container.firstElementChild as HTMLElement;
    const root = view.container.querySelector('[data-pane-id="pane-touch"]') as HTMLElement;
    const host = root.querySelector('[data-terminal-host]') as HTMLElement;
    const engine = document.createElement('div');
    const engineEvents: string[] = [];
    for (const type of ['touchstart', 'touchmove', 'touchend']) {
        engine.addEventListener(type, () => engineEvents.push(type));
    }
    host.appendChild(engine);
    return { win, pty, row, root, host, engine, engineEvents, typingRequests, renderer: () => renderers.last() };
}

/**
 * One touch frame, dispatched at the engine stand-in so it travels the host's capture listeners
 * exactly as a real one does.
 *
 * Built by hand rather than through `fireEvent.touchStart`: jsdom has no `TouchEvent` constructor,
 * and what the pane reads is only `touches` / `changedTouches`.
 */
function touch(
    target: HTMLElement,
    type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
    points: { clientX: number; clientY: number }[]
): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    const list = type === 'touchend' || type === 'touchcancel' ? [] : points;
    Object.defineProperty(event, 'touches', { value: list });
    Object.defineProperty(event, 'changedTouches', { value: points });
    act(() => {
        target.dispatchEvent(event);
    });
    return event;
}

const finger = (y: number, x = 120): { clientX: number; clientY: number } => ({ clientX: x, clientY: y });

describe('a phone pane scrolls its scrollback under a finger', () => {
    it('turns a drag into whole lines on the RENDERER, and sends nothing to the PTY', async () => {
        const h = await mountPane();
        touch(h.engine, 'touchstart', [finger(400)]);
        // 60 px down a 20 px cell: three lines BACK through history (the engine's negative).
        touch(h.engine, 'touchmove', [finger(460)]);
        touch(h.engine, 'touchend', [finger(460)]);

        expect(h.renderer().scrolls).toEqual([-3]);
        expect(h.renderer().scrollOffset()).toBe(3);
        // THE SPIKE'S RULE: with no application asking for the mouse, a touch is pure gesture.
        expect(h.pty.last().input).toEqual([]);
        expect(h.pty.last().directInput).toEqual([]);
    });

    it('publishes how far back it is, and follows the engine when output snaps it home', async () => {
        const h = await mountPane();
        expect(h.root.getAttribute(TERMINAL_SCROLL_ATTRIBUTE)).toBe('0');
        touch(h.engine, 'touchstart', [finger(400)]);
        touch(h.engine, 'touchmove', [finger(500)]);
        touch(h.engine, 'touchend', [finger(500)]);
        expect(h.root.getAttribute(TERMINAL_SCROLL_ATTRIBUTE)).toBe('5');

        // The constraint the plan names: the next chunk of output puts the viewport back at the
        // bottom, and the attribute must say so rather than report the last drag.
        act(() => {
            h.renderer().write('a line of output\r\n');
        });
        expect(h.root.getAttribute(TERMINAL_SCROLL_ATTRIBUTE)).toBe('0');
    });

    it('keeps the drag off the ENGINE, and leaves a plain tap to it', async () => {
        const h = await mountPane();
        touch(h.engine, 'touchstart', [finger(400)]);
        const move = touch(h.engine, 'touchmove', [finger(460)]);
        const end = touch(h.engine, 'touchend', [finger(460)]);
        // Consumed in the capture phase, so the engine's canvas listeners never run: its own
        // `touchend` focuses the hidden textarea, which on a phone raises the software keyboard -
        // reading your scrollback must not do that.
        expect(move.defaultPrevented).toBe(true);
        expect(end.defaultPrevented).toBe(true);
        // The `touchstart` is deliberately let through: a contact that has not moved yet may still
        // turn out to be a tap, and nothing the engine does on a `touchstart` is destructive. The
        // two that decide the gesture are the ones taken away.
        expect(h.engineEvents).toEqual(['touchstart']);

        // That drag took no time at all, so it was a flick, and a contact on its moving tail would
        // only stop it (`touch-scroll.ts`, "The touch that stops a fling"). Let the tail end.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(2000);
        });
        // A TAP is a different gesture and belongs to the engine, because its `touchend` focus is
        // the only way a phone gets its keyboard back.
        const tapStart = touch(h.engine, 'touchstart', [finger(400)]);
        const tapEnd = touch(h.engine, 'touchend', [finger(400)]);
        expect(tapStart.defaultPrevented).toBe(false);
        expect(tapEnd.defaultPrevented).toBe(false);
        expect(h.engineEvents).toEqual(['touchstart', 'touchstart', 'touchend']);
    });

    it('scrolls for a drag DOWN and comes back for a drag UP', async () => {
        const h = await mountPane();
        touch(h.engine, 'touchstart', [finger(400)]);
        touch(h.engine, 'touchmove', [finger(600)]);
        touch(h.engine, 'touchend', [finger(600)]);
        expect(h.renderer().scrollOffset()).toBe(10);

        touch(h.engine, 'touchstart', [finger(600)]);
        touch(h.engine, 'touchmove', [finger(520)]);
        touch(h.engine, 'touchend', [finger(520)]);
        expect(h.renderer().scrollOffset()).toBe(6);
    });
});

describe('a phone pane selects a word on a long press', () => {
    it('selects it, mirrors the length, and offers it to the Copy pill', async () => {
        const h = await mountPane();
        h.renderer().wordAtPoint = 'ripgrep';
        const offers: ClipboardOffer[] = [];
        const off = onClipboardOffer((offer) => offers.push(offer));

        touch(h.engine, 'touchstart', [finger(400)]);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(600);
        });

        expect(h.renderer().wordPresses).toEqual([{ clientX: 120, clientY: 400 }]);
        // §TERM-034's mirror, which is also what the audit reads.
        expect(h.root.getAttribute('data-terminal-selection')).toBe('7');
        // C4's pill, reused: the press cannot write the clipboard itself (no transient
        // activation), so the offer is what puts a tap on the screen that can.
        expect(offers).toEqual([{ paneID: 'pane-touch', text: 'ripgrep', bytes: 7 }]);
        expect(h.row.querySelector('[data-terminal-copy-pill]')).not.toBeNull();
        // And still nothing on the wire.
        expect(h.pty.last().input).toEqual([]);
        expect(h.pty.last().directInput).toEqual([]);
        off();
    });

    it('offers nothing for a press on blank space', async () => {
        const h = await mountPane();
        const offers: ClipboardOffer[] = [];
        const off = onClipboardOffer((offer) => offers.push(offer));
        touch(h.engine, 'touchstart', [finger(400)]);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(600);
        });
        expect(h.renderer().wordPresses).toHaveLength(1);
        expect(offers).toEqual([]);
        expect(h.row.querySelector('[data-terminal-copy-pill]')).toBeNull();
        off();
    });

    it('does not fire for a drag, and the next contact drops the highlight', async () => {
        const h = await mountPane();
        h.renderer().wordAtPoint = 'ripgrep';
        touch(h.engine, 'touchstart', [finger(400)]);
        touch(h.engine, 'touchmove', [finger(460)]);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(600);
        });
        expect(h.renderer().wordPresses).toEqual([]);

        // A press that DID select, and then a new contact: the engine's `clearSelection()` fires
        // no change event (#81), so the pane has to mirror the clear itself.
        touch(h.engine, 'touchstart', [finger(300)]);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(600);
        });
        expect(h.root.getAttribute('data-terminal-selection')).toBe('7');
        touch(h.engine, 'touchstart', [finger(300)]);
        expect(h.renderer().selection()).toBe('');
        expect(h.root.getAttribute('data-terminal-selection')).toBe('0');
    });
});

/**
 * #123 - the same pane, over an application that reports the mouse.
 *
 * This describe block used to pin the defect. It asserted that a touchstart, a touchmove and a
 * touchend became a press, a motion report and a release of button 0 - which is a CLICK, and on
 * the owner's phone it was a click on Claude Code's task line at the bottom of the pane. The
 * measurement is in `touch-scroll.ts`'s header and in `phone-touch-mouse-reporting`; what is left
 * here is the WIRING, which is this file's subject: that the gesture machine now owns the contact
 * in both modes, and that the bytes it earns are the ones the mouse reporter already encodes.
 */
describe('a phone pane under an application that asked for the mouse (#123)', () => {
    /** Turn on what Claude Code turns on: 1002 (motion while a button is down) in SGR. */
    const asksForTheMouse = (h: Harness): void => {
        act(() => {
            h.pty.last().modes({ mouseTracking: 'drag', mouseFormat: 'sgr' });
        });
    };

    it('a DRAG is wheel reports at the finger, and never a press or a release', async () => {
        const h = await mountPane();
        asksForTheMouse(h);

        touch(h.engine, 'touchstart', [finger(61, 45)]);
        touch(h.engine, 'touchmove', [finger(81, 85)]);
        touch(h.engine, 'touchend', [finger(81, 85)]);

        // 20 px down a 20 px cell: ONE line back through history, which is one SGR button-64
        // (wheel up) report at the cell under the finger. Not a press, not a motion report, and
        // above all not a release - the release is what a TUI reads as the click.
        expect(h.pty.last().directInput).toEqual(['\x1b[<64;9;5M']);
        expect(h.pty.last().input).toEqual([]);
        // The pane scrolled no scrollback of its own: the application is painting that screen.
        expect(h.renderer().scrolls).toEqual([]);
        expect(h.renderer().scrollOffset()).toBe(0);
        // …and every event of the gesture was taken off the engine, exactly as before: the
        // `touchstart` too, because `preventDefault` there is what suppresses the browser's
        // compatibility mouse events, which the pane's own `mousedown`/`mouseup` listeners would
        // otherwise report as the press and release this change exists to stop sending.
        expect(h.engineEvents).toEqual([]);
    });

    it('dragging the other way is the other wheel button', async () => {
        const h = await mountPane();
        asksForTheMouse(h);
        touch(h.engine, 'touchstart', [finger(81, 45)]);
        touch(h.engine, 'touchmove', [finger(61, 85)]);
        touch(h.engine, 'touchend', [finger(61, 85)]);
        expect(h.pty.last().directInput).toEqual(['\x1b[<65;9;4M']);
    });

    it('THE OWNER S GESTURE: a drag that ends on the bottom rows sends no click there', async () => {
        const h = await mountPane();
        asksForTheMouse(h);

        // Down the whole pane, the way a thumb runs out of glass on a 844 px phone.
        touch(h.engine, 'touchstart', [finger(61, 45)]);
        touch(h.engine, 'touchmove', [finger(400, 45)]);
        touch(h.engine, 'touchmove', [finger(800, 45)]);
        touch(h.engine, 'touchend', [finger(800, 45)]);

        const trail = h.pty.last().directInput;
        expect(trail.length).toBeGreaterThan(0);
        // Every byte on the wire is a wheel report. On the base this trail ended
        // `\x1b[<0;5;40m` - a release of button 0 on the pane's bottom row.
        expect(trail.every((report) => /^\x1b\[<6[4-7];\d+;\d+M$/.test(report))).toBe(true);
        expect(trail.some((report) => report.endsWith('m'))).toBe(false);
    });

    it('a TAP is the one gesture reported as a click', async () => {
        const h = await mountPane();
        asksForTheMouse(h);
        touch(h.engine, 'touchstart', [finger(61, 45)]);
        touch(h.engine, 'touchend', [finger(61, 45)]);
        // A press and a release at the same cell: what an application that turned mouse reporting
        // on asked to be told about.
        expect(h.pty.last().directInput).toEqual(['\x1b[<0;5;4M', '\x1b[<0;5;4m']);
        expect(h.renderer().scrolls).toEqual([]);
    });

    it('a LONG PRESS is still the word and the Copy pill, and the application is told nothing', async () => {
        const h = await mountPane();
        h.renderer().wordAtPoint = 'ripgrep';
        const offers: ClipboardOffer[] = [];
        const off = onClipboardOffer((offer) => offers.push(offer));
        asksForTheMouse(h);

        touch(h.engine, 'touchstart', [finger(61, 45)]);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(600);
        });
        // The owner, 2026-10-18, on a Claude Code pane (which reports the mouse): "copying on
        // mobile no longer seems to work, you cant long hold press anymore".
        expect(h.renderer().wordPresses).toEqual([{ clientX: 45, clientY: 61 }]);
        expect(offers).toEqual([{ paneID: 'pane-touch', text: 'ripgrep', bytes: 7 }]);
        expect(h.row.querySelector('[data-terminal-copy-pill]')).not.toBeNull();

        touch(h.engine, 'touchend', [finger(61, 45)]);
        // No press and no release on the wire, and the engine saw none of the contact.
        expect(h.pty.last().directInput).toEqual([]);
        expect(h.pty.last().input).toEqual([]);
        expect(h.engineEvents).toEqual([]);
        off();
    });

    it('a touchcancel mid-drag strands nothing on the wire', async () => {
        const h = await mountPane();
        asksForTheMouse(h);
        touch(h.engine, 'touchstart', [finger(61, 45)]);
        touch(h.engine, 'touchmove', [finger(81, 45)]);
        const during = h.pty.last().directInput.length;
        touch(h.engine, 'touchcancel', [finger(81, 45)]);
        // No release for a press that was never sent - and none invented for the cancel either.
        expect(h.pty.last().directInput).toHaveLength(during);
    });

    it('and goes back to scrolling the moment the application stops asking', async () => {
        const h = await mountPane();
        asksForTheMouse(h);
        touch(h.engine, 'touchstart', [finger(400)]);
        touch(h.engine, 'touchmove', [finger(460)]);
        touch(h.engine, 'touchend', [finger(460)]);
        expect(h.renderer().scrolls).toEqual([]);

        act(() => {
            h.pty.last().modes({ mouseTracking: 'none', mouseFormat: 'sgr' });
        });
        const before = h.pty.last().directInput.length;
        touch(h.engine, 'touchstart', [finger(400)]);
        touch(h.engine, 'touchmove', [finger(460)]);
        touch(h.engine, 'touchend', [finger(460)]);
        expect(h.renderer().scrolls).toEqual([-3]);
        expect(h.pty.last().directInput).toHaveLength(before);
    });

    it('the mode is latched at the gesture s start: a mid-gesture change does not split it', async () => {
        const h = await mountPane();
        asksForTheMouse(h);
        touch(h.engine, 'touchstart', [finger(61, 45)]);
        // The application drops reporting with the finger still down. The rest of THIS gesture is
        // still its own - a contact must not be half a wheel and half a viewport scroll, and a
        // drag that started over a TUI must not suddenly start moving the scrollback the TUI is
        // painting over.
        act(() => {
            h.pty.last().modes({ mouseTracking: 'none', mouseFormat: 'sgr' });
        });
        touch(h.engine, 'touchmove', [finger(81, 85)]);
        touch(h.engine, 'touchend', [finger(81, 85)]);
        expect(h.renderer().scrolls).toEqual([]);
        expect(h.renderer().scrollOffset()).toBe(0);
        // The wheel still goes to the reporter, and the reporter is the authority on the wire: it
        // declines to encode for a mode nothing is asking for any more, which is the same answer
        // a real mouse gets when a TUI turns reporting off under its drag.
        expect(h.pty.last().directInput).toEqual([]);

        // The NEXT gesture is in the mode that is live when it starts, and scrolls again.
        touch(h.engine, 'touchstart', [finger(400)]);
        touch(h.engine, 'touchmove', [finger(460)]);
        touch(h.engine, 'touchend', [finger(460)]);
        expect(h.renderer().scrolls).toEqual([-3]);
    });
});

/**
 * A tap on a link offers it (the owner, 2026-10-18: "you also can't click a link to open it").
 * The pane asks the daemon at the tap. A web link stays on the phone even when a terminal
 * application is listening for clicks and the local replay has lost the OSC 8 attribute.
 */
describe('a phone pane offers the link a tap lands on', () => {
    const probing = (answer: string | null) => {
        const asked: { paneID: string; row: number; col: number }[] = [];
        const probeLinkURL: ProbeLinkURL = (paneID, row, col) => {
            asked.push({ paneID, row, col });
            return Promise.resolve(answer);
        };
        return { asked, probeLinkURL };
    };

    it('asks about the tapped cell, and offers a link with Open and Copy link', async () => {
        const { asked, probeLinkURL } = probing('https://example.com/abc');
        const h = await mountPane({ probeLinkURL });
        const offers: ClipboardOffer[] = [];
        const off = onClipboardOffer((offer) => offers.push(offer));

        touch(h.engine, 'touchstart', [finger(61, 45)]);
        touch(h.engine, 'touchend', [finger(61, 45)]);
        await settle();

        // The cell a mouse report at that point names: column 5, row 4 (one-based), as below.
        expect(asked).toEqual([{ paneID: 'pane-touch', row: 3, col: 4 }]);
        expect(offers).toEqual([
            { paneID: 'pane-touch', text: 'https://example.com/abc', bytes: 23, url: 'https://example.com/abc', tapY: 61 }
        ]);
        const open = h.row.querySelector('[data-testid="terminal-link-pill-open-pane-touch"]') as HTMLAnchorElement | null;
        expect(open?.getAttribute('href')).toBe('https://example.com/abc');
        expect(open?.getAttribute('target')).toBe('_blank');
        expect(open?.textContent).toBe('Open example.com/abc');
        expect(h.row.querySelector('[data-terminal-copy-pill] button')?.textContent).toBe('Copy link');
        // The tap was still the engine's: it is how a phone raises its keyboard.
        expect(h.engineEvents).toEqual(['touchstart', 'touchend']);
        off();
    });

    it('dismisses the previous link as soon as the next terminal touch starts', async () => {
        const { probeLinkURL } = probing('https://example.com/abc');
        const h = await mountPane({ probeLinkURL });
        touch(h.engine, 'touchstart', [finger(61, 45)]);
        touch(h.engine, 'touchend', [finger(61, 45)]);
        await settle();
        expect(h.row.querySelector('[data-terminal-copy-pill] a')).not.toBeNull();
        touch(h.engine, 'touchstart', [finger(61, 125)]);
        expect(h.row.querySelector('[data-terminal-copy-pill]')).toBeNull();
        touch(h.engine, 'touchcancel', [finger(61, 125)]);
    });

    it('offers nothing for a tap on no link', async () => {
        const { asked, probeLinkURL } = probing(null);
        const h = await mountPane({ probeLinkURL });
        touch(h.engine, 'touchstart', [finger(61, 45)]);
        touch(h.engine, 'touchend', [finger(61, 45)]);
        await settle();
        expect(asked).toHaveLength(1);
        expect(h.row.querySelector('[data-terminal-copy-pill]')).toBeNull();
    });

    it('reserves a web link for the phone even if the renderer sees plain text', async () => {
        const { asked, probeLinkURL } = probing('https://example.com/abc');
        const h = await mountPane({ probeLinkURL, typing: 'compose' });
        act(() => {
            h.pty.last().modes({ mouseTracking: 'drag', mouseFormat: 'sgr' });
        });
        touch(h.engine, 'touchstart', [finger(61, 45)]);
        touch(h.engine, 'touchend', [finger(61, 45)]);
        await settle();
        expect(h.pty.last().directInput).toEqual([]);
        expect(asked).toEqual([{ paneID: 'pane-touch', row: 3, col: 4 }]);
        expect(h.row.querySelector('[data-terminal-key-bar]')).toBeNull();
        expect(h.row.querySelector('[data-testid="terminal-link-pill-open-pane-touch"]')).not.toBeNull();
    });

    it('delivers ordinary taps in order even if the second probe finishes first', async () => {
        const answers: ((url: string | null) => void)[] = [];
        const h = await mountPane({ probeLinkURL: () => new Promise((resolve) => answers.push(resolve)) });
        act(() => h.pty.last().modes({ mouseTracking: 'any', mouseFormat: 'sgr' }));
        for (const x of [45, 125]) {
            touch(h.engine, 'touchstart', [finger(61, x)]);
            touch(h.engine, 'touchend', [finger(61, x)]);
        }
        answers[1]!(null);
        await settle();
        expect(h.pty.last().directInput).toEqual([]);
        answers[0]!(null);
        await settle();
        expect(h.pty.last().directInput).toEqual(['\x1b[<0;5;4M', '\x1b[<0;5;4m', '\x1b[<0;13;4M', '\x1b[<0;13;4m']);
        expect(h.row.querySelector('[data-terminal-copy-pill]')).toBeNull();
    });

    it.each([null, 'https://example.com/a'])('discards a late tap after a scroll changes the screen (%s)', async (answer) => {
        const { probeLinkURL } = probing(answer);
        const h = await mountPane({ probeLinkURL });
        act(() => h.pty.last().modes({ mouseTracking: 'drag', mouseFormat: 'sgr' }));
        touch(h.engine, 'touchstart', [finger(61, 45)]);
        touch(h.engine, 'touchend', [finger(61, 45)]);
        touch(h.engine, 'touchstart', [finger(81, 85)]);
        touch(h.engine, 'touchmove', [finger(61, 85)]);
        touch(h.engine, 'touchend', [finger(61, 85)]);
        await settle();
        expect(h.pty.last().directInput).toEqual(['\x1b[<65;9;4M']);
        expect(h.row.querySelector('[data-terminal-copy-pill]')).toBeNull();
    });

    it('does not click a clamped edge cell when the tap missed the surface', async () => {
        const { asked, probeLinkURL } = probing(null);
        const h = await mountPane({ probeLinkURL });
        act(() => h.pty.last().modes({ mouseTracking: 'drag', mouseFormat: 'sgr' }));
        touch(h.engine, 'touchstart', [finger(61, PANE.width + 40)]);
        touch(h.engine, 'touchend', [finger(61, PANE.width + 40)]);
        await settle();
        expect(asked).toEqual([]);
        expect(h.pty.last().directInput).toEqual([]);
    });

    it.each(['exit', 'resync', 'typing', 'tracking off'])('forgets pending taps on %s', async (change) => {
        const { probeLinkURL } = probing(null);
        const h = await mountPane({ probeLinkURL });
        const pty = h.pty.last();
        act(() => pty.modes({ mouseTracking: 'drag', mouseFormat: 'sgr' }));
        touch(h.engine, 'touchstart', [finger(61, 45)]);
        touch(h.engine, 'touchend', [finger(61, 45)]);
        act(() => {
            if (change === 'exit') pty.exit(0, undefined);
            else if (change === 'typing') h.renderer().emitData('a');
            else if (change === 'resync') {
                pty.resync();
                pty.replay('new screen');
            } else pty.modes({ mouseTracking: 'none', mouseFormat: 'sgr' });
        });
        await settle();
        expect(pty.directInput).toEqual([]);
    });

    it('does not turn a failed lookup into a click on the host', async () => {
        const h = await mountPane({ probeLinkURL: () => Promise.reject(new Error('timeout')) });
        act(() => h.pty.last().modes({ mouseTracking: 'drag', mouseFormat: 'sgr' }));
        touch(h.engine, 'touchstart', [finger(61, 45)]);
        touch(h.engine, 'touchend', [finger(61, 45)]);
        await settle();
        expect(h.pty.last().directInput).toEqual([]);
        expect(h.row.querySelector('[data-terminal-copy-pill]')).toBeNull();
    });

    it('keeps a completed tap when a later touch is cancelled', async () => {
        const { probeLinkURL } = probing(null);
        const h = await mountPane({ probeLinkURL });
        act(() => h.pty.last().modes({ mouseTracking: 'drag', mouseFormat: 'sgr' }));
        touch(h.engine, 'touchstart', [finger(61, 45)]);
        touch(h.engine, 'touchend', [finger(61, 45)]);
        touch(h.engine, 'touchstart', [finger(61, 125)]);
        touch(h.engine, 'touchcancel', [finger(61, 125)]);
        await settle();
        expect(h.pty.last().directInput).toEqual(['\x1b[<0;5;4M', '\x1b[<0;5;4m']);
    });

    it('keeps the double tap selection when the first tap’s link arrives late', async () => {
        const { probeLinkURL } = probing('https://example.com/abc');
        const h = await mountPane({ probeLinkURL });
        h.renderer().wordAtPoint = 'review';
        for (let tap = 0; tap < 2; tap++) {
            touch(h.engine, 'touchstart', [finger(61, 45)]);
            touch(h.engine, 'touchend', [finger(61, 45)]);
        }
        await settle();
        expect(h.row.querySelector('[data-terminal-copy-pill]')?.textContent).toBe('Copy 6 bytes');
    });

    it('asks nothing for a drag or a long press', async () => {
        const { asked, probeLinkURL } = probing('https://example.com/abc');
        const h = await mountPane({ probeLinkURL });
        touch(h.engine, 'touchstart', [finger(400)]);
        touch(h.engine, 'touchmove', [finger(460)]);
        touch(h.engine, 'touchend', [finger(460)]);
        touch(h.engine, 'touchstart', [finger(400)]);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(600);
        });
        touch(h.engine, 'touchend', [finger(400)]);
        await settle();
        expect(asked).toEqual([]);
    });
});

describe('AND NOT ON DESKTOP', () => {
    it('has no touch listener, no scroll attribute and the same host layout as a phone', async () => {
        // The same 390x844 window; a FINE pointer is what makes it a desktop, which is the
        // form-factor rule's own "a narrow window is still a desktop" case.
        const h = await mountPane({ coarse: false });

        touch(h.engine, 'touchstart', [finger(400)]);
        const move = touch(h.engine, 'touchmove', [finger(600)]);
        touch(h.engine, 'touchend', [finger(600)]);

        expect(h.renderer().scrolls).toEqual([]);
        expect(h.renderer().scrollOffset()).toBe(0);
        // Nothing was consumed, so every event reached the engine exactly as it does today.
        expect(move.defaultPrevented).toBe(false);
        expect(h.engineEvents).toEqual(['touchstart', 'touchmove', 'touchend']);
        expect(h.root.hasAttribute(TERMINAL_SCROLL_ATTRIBUTE)).toBe(false);
        // Both form factors use the same positioned host (#178); touch adds no wrapper or class.
        expect(h.root.className).toBe('relative h-full w-full overflow-hidden ');
        expect(h.host.className).toBe('relative h-full w-full');
    });

    it('and a long press on a desktop selects nothing and offers nothing', async () => {
        const h = await mountPane({ coarse: false });
        h.renderer().wordAtPoint = 'ripgrep';
        const offers: ClipboardOffer[] = [];
        const off = onClipboardOffer((offer) => offers.push(offer));
        touch(h.engine, 'touchstart', [finger(400)]);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(600);
        });
        expect(h.renderer().wordPresses).toEqual([]);
        expect(offers).toEqual([]);
        off();
    });
});

/**
 * B3: a double tap selects the word under it and offers it, exactly as a long press does, and it
 * never pastes: the second tap is consumed, so the engine (whose own `touchend` would focus its
 * textarea, and on iOS offer the platform's Paste) never sees it.
 */
describe('a phone pane selects a word on a double tap (B3)', () => {
    it('selects at the first tap, offers it on the Copy pill, and keeps the second tap off the engine', async () => {
        const h = await mountPane();
        h.renderer().wordAtPoint = 'grazingDays';
        const offers: ClipboardOffer[] = [];
        const off = onClipboardOffer((offer) => offers.push(offer));

        touch(h.engine, 'touchstart', [finger(400)]);
        const first = touch(h.engine, 'touchend', [finger(400)]);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(120);
        });
        touch(h.engine, 'touchstart', [finger(404, 124)]);
        const second = touch(h.engine, 'touchend', [finger(404, 124)]);

        // The first tap was a tap: the engine had it. The second is the selection's.
        expect(first.defaultPrevented).toBe(false);
        expect(second.defaultPrevented).toBe(true);
        expect(h.engineEvents).toEqual(['touchstart', 'touchend', 'touchstart']);
        expect(h.renderer().wordPresses).toEqual([{ clientX: 120, clientY: 400 }]);
        expect(offers).toEqual([{ paneID: 'pane-touch', text: 'grazingDays', bytes: 11 }]);
        // Nothing was pasted or typed.
        expect(h.pty.last().input).toEqual([]);
        off();
    });

    it('is two taps when the second comes too late', async () => {
        const h = await mountPane();
        h.renderer().wordAtPoint = 'grazingDays';
        touch(h.engine, 'touchstart', [finger(400)]);
        touch(h.engine, 'touchend', [finger(400)]);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(400);
        });
        touch(h.engine, 'touchstart', [finger(400)]);
        const second = touch(h.engine, 'touchend', [finger(400)]);
        expect(second.defaultPrevented).toBe(false);
        expect(h.renderer().wordPresses).toEqual([]);
    });
});

/**
 * B3: a pinch sets THIS PHONE's text size: a live scale while the fingers move, the size in words
 * over the pane, and on release the size is committed to the phone's store (never the daemon's),
 * the live engine is re-measured at it, and the scale comes off.
 */
describe('a pinch sets this phone s text size (B3)', () => {
    /** A two-finger frame: both fingers in `touches`, as a browser reports them. */
    function twoFingers(target: HTMLElement, type: 'touchstart' | 'touchmove' | 'touchend', points: { clientX: number; clientY: number }[], changed = points): Event {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'touches', { value: points });
        Object.defineProperty(event, 'changedTouches', { value: changed });
        act(() => {
            target.dispatchEvent(event);
        });
        return event;
    }
    const spread = (half: number): { clientX: number; clientY: number }[] => [
        { clientX: 195 - half, clientY: 400 },
        { clientX: 195 + half, clientY: 400 }
    ];

    async function pinch(h: Awaited<ReturnType<typeof mountPane>>, from: number, to: number): Promise<void> {
        twoFingers(h.engine, 'touchstart', spread(from).slice(0, 1));
        twoFingers(h.engine, 'touchstart', spread(from), spread(from).slice(1));
        twoFingers(h.engine, 'touchmove', spread(to));
        twoFingers(h.engine, 'touchend', spread(to).slice(0, 1), spread(to).slice(1));
        twoFingers(h.engine, 'touchend', [], spread(to).slice(0, 1));
        await act(async () => {
            await vi.advanceTimersByTimeAsync(200);
        });
    }

    it('previews with a scale and the size in words, before anything is committed', async () => {
        const h = await mountPane();
        twoFingers(h.engine, 'touchstart', spread(50).slice(0, 1));
        twoFingers(h.engine, 'touchstart', spread(50), spread(50).slice(1));
        // Under the pinch slop it is nobody's yet: nothing scales.
        twoFingers(h.engine, 'touchmove', spread(55));
        expect(h.host.style.transform).toBe('');
        twoFingers(h.engine, 'touchmove', spread(65));
        // 13 x 130/100 is 16.9, which is 17.
        expect(h.host.style.transform).toMatch(/^scale\(1\.3/);
        expect(h.root.getAttribute(PINCH_ATTRIBUTE)).toBe('17');
        expect(h.root.querySelector('[data-testid="terminal-pinch-size-pane-touch"]')?.textContent).toBe('Text size 17');
        expect(h.renderer().fontSizes).toEqual([]);
        expect(localStorage.getItem(PHONE_TERMINAL_FONT_SIZE_KEY)).toBeNull();
    });

    it('commits on release: the phone store, the live engine, and a new grid on a pane this phone sizes', async () => {
        const h = await mountPane();
        const resizesBefore = h.pty.last().resizes.length;
        const rowsBefore = h.renderer().rows;
        await pinch(h, 50, 65);
        expect(localStorage.getItem(PHONE_TERMINAL_FONT_SIZE_KEY)).toBe('17');
        expect(h.renderer().fontSizes).toEqual([17]);
        // The pane owns its PTY, so the bigger cell is fewer rows, and the daemon is told.
        expect(h.renderer().rows).toBeLessThan(rowsBefore);
        expect(h.pty.last().resizes.length).toBeGreaterThan(resizesBefore);
        expect(h.pty.last().resizes.at(-1)).toEqual(expect.objectContaining({ rows: h.renderer().rows, cols: h.renderer().cols }));
        // …and the preview is gone, in words and in scale.
        expect(h.host.style.transform).toBe('');
        expect(h.root.hasAttribute(PINCH_ATTRIBUTE)).toBe(false);
        expect(h.root.querySelector('[data-testid="terminal-pinch-size-pane-touch"]')).toBeNull();
        // A pinch is not input: nothing went to the PTY and the engine never saw the second finger.
        expect(h.pty.last().input).toEqual([]);
        expect(h.engineEvents).toEqual(['touchstart']);
    });

    it('clamps to 9 and 20', async () => {
        const h = await mountPane();
        await pinch(h, 40, 160);
        expect(localStorage.getItem(PHONE_TERMINAL_FONT_SIZE_KEY)).toBe('20');
        await pinch(h, 160, 20);
        expect(localStorage.getItem(PHONE_TERMINAL_FONT_SIZE_KEY)).toBe('9');
    });

    it('a pinch that ends where it started commits nothing and pins nothing', async () => {
        const h = await mountPane();
        twoFingers(h.engine, 'touchstart', spread(50).slice(0, 1));
        twoFingers(h.engine, 'touchstart', spread(50), spread(50).slice(1));
        twoFingers(h.engine, 'touchmove', spread(70));
        twoFingers(h.engine, 'touchmove', spread(50));
        twoFingers(h.engine, 'touchend', spread(50).slice(0, 1), spread(50).slice(1));
        twoFingers(h.engine, 'touchend', [], spread(50).slice(0, 1));
        expect(localStorage.getItem(PHONE_TERMINAL_FONT_SIZE_KEY)).toBeNull();
        expect(h.renderer().fontSizes).toEqual([]);
        expect(h.host.style.transform).toBe('');
    });

    it('a cancelled pinch commits nothing', async () => {
        const h = await mountPane();
        twoFingers(h.engine, 'touchstart', spread(50).slice(0, 1));
        twoFingers(h.engine, 'touchstart', spread(50), spread(50).slice(1));
        twoFingers(h.engine, 'touchmove', spread(80));
        touch(h.engine, 'touchcancel', []);
        expect(localStorage.getItem(PHONE_TERMINAL_FONT_SIZE_KEY)).toBeNull();
        expect(h.host.style.transform).toBe('');
        expect(h.root.hasAttribute(PINCH_ATTRIBUTE)).toBe(false);
    });

    it('follows a size set elsewhere on the phone (Settings), live, without a rebuild', async () => {
        const h = await mountPane();
        const built = h.renderer();
        act(() => writePhoneTerminalFontSize(11));
        await settle();
        expect(h.renderer()).toBe(built);
        expect(built.fontSizes).toEqual([11]);
    });
});

describe('AND NOT ON DESKTOP: no pinch, and no phone text size', () => {
    it('ignores the phone size and builds at the size it was given', async () => {
        writePhoneTerminalFontSize(18);
        const h = await mountPane({ coarse: false });
        expect(h.renderer().options?.fontSize).toBeUndefined();
        expect(h.renderer().fontSizes).toEqual([]);
    });

    /**
     * The live size change is the phone's alone. A desktop font change (⌘=, Settings) is answered
     * the way it always was, by a rebuild, and the engine being thrown away is never resized first.
     */
    it('answers a desktop font change with a rebuild, as before, never the live change', async () => {
        const win = createFakePhoneWindow({ ...PANE, coarse: false });
        const renderers = createFakeRendererFactory({ cell: CELL });
        const pty = createFakePtyApi();
        const pane = (fontSize: number): ReactElement => (
            <TerminalPane
                paneID="pane-desktop"
                ptyApi={pty}
                focused
                visible
                fontSize={fontSize}
                createRenderer={renderers.factory}
                measure={() => ({ width: PANE.width, height: PANE.height })}
                formFactorWindow={win}
            />
        );
        const view = render(pane(13));
        await settle();
        const first = renderers.last();
        const resizesBefore = pty.streams[0]?.resizes.length ?? 0;
        view.rerender(pane(15));
        await settle();
        expect(first.fontSizes).toEqual([]);
        expect(first.disposed).toBe(true);
        expect(renderers.last()).not.toBe(first);
        expect(renderers.last().options?.fontSize).toBe(15);
        // Nothing was sent on the old engine's stream for a size it never drew.
        expect(pty.streams[0]?.resizes.length ?? 0).toBe(resizesBefore);
    });
});

/**
 * Device round 1 ("Composer only, Keys toggle") and the owner's two answers of 2026-12-01: in the
 * text box mode a tap on the terminal should "Switch to raw keys", and in raw mode "after any time
 * you scroll it brings back the keyboard" was the bug. A tap is how a person asks to type, in both
 * modes; a scroll, its tail, the touch that stops it, a long press, a double tap, the pinch and a
 * click to a TUI that asked for the mouse never are (`phone-typing.ts`).
 */
describe('device round 1: what a touch does in a phone session that types through its composer', () => {
    afterEach(() => {
        delete document.documentElement.dataset['keyboardViewport'];
    });

    /** C7's reading, as `main.tsx` publishes it on a phone: `none` is "no keyboard on screen". */
    const keyboard = (mode: 'none' | 'resizes-visual'): void => {
        document.documentElement.dataset['keyboardViewport'] = mode;
    };
    /** The engine's hidden textarea, which the fake renderer does not draw unless it grabs. */
    const textarea = (h: Harness): HTMLTextAreaElement => {
        const area = document.createElement('textarea');
        area.setAttribute('aria-label', 'Terminal input');
        h.host.insertBefore(area, h.host.firstChild);
        return area;
    };
    /** Every caret move on the textarea: what raises (`focus`) or drops (`blur`) a keyboard. */
    const caretMoves = (area: HTMLElement): string[] => {
        const moves: string[] = [];
        area.addEventListener('blur', () => moves.push('blur'));
        area.addEventListener('focus', () => moves.push('focus'));
        return moves;
    };
    const wait = async (ms: number): Promise<void> => {
        await act(async () => {
            await vi.advanceTimersByTimeAsync(ms);
        });
    };
    const tap = (h: Harness, y = 400, x = 120): Event => {
        touch(h.engine, 'touchstart', [finger(y, x)]);
        return touch(h.engine, 'touchend', [finger(y, x)]);
    };
    /** A flick: 2 px/ms down the glass, released moving, so the tail is running when it returns. */
    const flick = async (h: Harness): Promise<void> => {
        touch(h.engine, 'touchstart', [finger(300)]);
        for (let step = 1; step <= 5; step += 1) {
            await wait(10);
            touch(h.engine, 'touchmove', [finger(300 + step * 20)]);
        }
        await wait(10);
        touch(h.engine, 'touchend', [finger(400)]);
    };
    type Point = { clientX: number; clientY: number };
    /** A two-finger frame, as a browser reports one. */
    const twoFingers = (h: Harness, type: 'touchstart' | 'touchmove' | 'touchend', touches: Point[], changed: Point[]): Event => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'touches', { value: touches });
        Object.defineProperty(event, 'changedTouches', { value: changed });
        act(() => {
            h.engine.dispatchEvent(event);
        });
        return event;
    };
    /** Every gesture that is not a tap, each one well apart from the others; their final `touchend`s. */
    const everythingButATap = async (h: Harness): Promise<Event[]> => {
        const ends: Event[] = [];
        // A slow drag.
        touch(h.engine, 'touchstart', [finger(300)]);
        touch(h.engine, 'touchmove', [finger(360)]);
        await wait(200);
        touch(h.engine, 'touchmove', [finger(360)]);
        ends.push(touch(h.engine, 'touchend', [finger(360)]));
        await wait(400);
        // A flick left to run, then THE OWNER'S GESTURE: a flick and the touch that stops it.
        await flick(h);
        await wait(2000);
        await flick(h);
        touch(h.engine, 'touchstart', [finger(250)]);
        await wait(60);
        ends.push(touch(h.engine, 'touchend', [finger(250)]));
        await wait(400);
        // A long press.
        touch(h.engine, 'touchstart', [finger(400)]);
        await wait(600);
        ends.push(touch(h.engine, 'touchend', [finger(400)]));
        await wait(400);
        // A pinch that ends where it started, so it commits no size.
        const pair = (half: number): Point[] => [finger(400, 195 - half), finger(400, 195 + half)];
        twoFingers(h, 'touchstart', pair(50).slice(0, 1), pair(50).slice(0, 1));
        twoFingers(h, 'touchstart', pair(50), pair(50).slice(1));
        twoFingers(h, 'touchmove', pair(80), pair(80));
        twoFingers(h, 'touchmove', pair(50), pair(50));
        twoFingers(h, 'touchend', pair(50).slice(0, 1), pair(50).slice(1));
        ends.push(twoFingers(h, 'touchend', [], pair(50).slice(0, 1)));
        await wait(800);
        return ends;
    };

    describe('in compose mode (the text box)', () => {
        it('a plain tap switches the pane to raw keys and takes the caret inside the tap, as ⌨ does', async () => {
            const h = await mountPane({ typing: 'compose' });
            const area = textarea(h);
            const moves = caretMoves(area);
            const end = tap(h);
            // Never the engine's: its own focus would take the caret without the mode.
            expect(end.defaultPrevented).toBe(true);
            expect(h.engineEvents).toEqual(['touchstart']);
            // The shell was asked, and its focus landed INSIDE the tap's `touchend`: on a phone
            // that is the only focus that raises a keyboard.
            expect(h.typingRequests).toEqual(['raw']);
            expect(h.row.getAttribute(PHONE_TYPING_ATTR)).toBe('raw');
            expect(moves).toEqual(['focus']);
            expect(document.activeElement).toBe(area);
        });

        it('a textarea still holding the caret is let go first, so the focus the tap makes is a real one', async () => {
            const h = await mountPane({ typing: 'compose' });
            // Past the window in which compose mode undoes an engine's own grab as it opens, so
            // the caret stays where it is put (a pane brought back to compose by "Reply to Claude").
            await wait(ENGINE_AUTOFOCUS_WINDOW_MS + 50);
            const area = textarea(h);
            act(() => area.focus());
            expect(document.activeElement).toBe(area);
            const moves = caretMoves(area);
            tap(h);
            expect(moves).toEqual(['blur', 'focus']);
            expect(document.activeElement).toBe(area);
        });

        it('a drag, a flick, the touch that stops one, a long press and a pinch switch nothing and take no caret', async () => {
            const h = await mountPane({ typing: 'compose' });
            const area = textarea(h);
            const moves = caretMoves(area);
            const ends = await everythingButATap(h);
            expect(ends.every((end) => end.defaultPrevented)).toBe(true);
            expect(h.typingRequests).toEqual([]);
            expect(h.row.getAttribute(PHONE_TYPING_ATTR)).toBe('compose');
            expect(moves).toEqual([]);
            expect(h.host.contains(document.activeElement)).toBe(false);
            // …and the drag and the flicks did scroll.
            expect(h.renderer().scrollOffset()).toBeGreaterThan(0);
        });

        it('a double tap selects the word and ends where it started: compose, the caret away', async () => {
            const h = await mountPane({ typing: 'compose' });
            h.renderer().wordAtPoint = 'grazingDays';
            const area = textarea(h);
            const offers: ClipboardOffer[] = [];
            const off = onClipboardOffer((offer) => offers.push(offer));
            tap(h);
            await wait(120);
            const second = tap(h, 404, 124);
            expect(second.defaultPrevented).toBe(true);
            // The first tap asked to type, as any tap does when it lifts; the second, which is the
            // selection, put that back.
            expect(h.typingRequests).toEqual(['raw', 'compose']);
            expect(h.row.getAttribute(PHONE_TYPING_ATTR)).toBe('compose');
            expect(document.activeElement).not.toBe(area);
            expect(offers).toEqual([{ paneID: 'pane-touch', text: 'grazingDays', bytes: 11 }]);
            off();
        });

        it('over a TUI that asked for the mouse, a tap is the application s click and switches nothing', async () => {
            const h = await mountPane({ typing: 'compose' });
            const area = textarea(h);
            act(() => {
                h.pty.last().modes({ mouseTracking: 'drag', mouseFormat: 'sgr' });
            });
            const end = tap(h, 61, 45);
            expect(end.defaultPrevented).toBe(true);
            expect(h.pty.last().directInput).toEqual(['\x1b[<0;5;4M', '\x1b[<0;5;4m']);
            expect(h.typingRequests).toEqual([]);
            expect(h.row.getAttribute(PHONE_TYPING_ATTR)).toBe('compose');
            expect(document.activeElement).not.toBe(area);
        });

        it('an end the gesture machine never saw begin is no tap, and switches nothing', async () => {
            const h = await mountPane({ typing: 'compose' });
            textarea(h);
            // A lift with no touchstart of its own: a contact from before the listeners were bound
            // (an engine rebuilt mid-gesture), or an end after a touchcancel.
            touch(h.engine, 'touchend', [finger(400)]);
            touch(h.engine, 'touchstart', [finger(400)]);
            touch(h.engine, 'touchcancel', [finger(400)]);
            touch(h.engine, 'touchend', [finger(400)]);
            expect(h.typingRequests).toEqual([]);
            expect(h.host.contains(document.activeElement)).toBe(false);
        });

        it('still offers a tapped link', async () => {
            const asked: string[] = [];
            const h = await mountPane({
                typing: 'compose',
                probeLinkURL: (paneID, row, col) => {
                    asked.push(`${paneID}:${String(row)}:${String(col)}`);
                    return Promise.resolve(null);
                }
            });
            tap(h);
            expect(asked.length).toBe(1);
        });
    });

    describe('in raw mode', () => {
        it('THE OWNER S REPORT: with the keyboard put away by Android s back, no scroll gesture moves the caret', async () => {
            const h = await mountPane({ typing: 'raw' });
            const area = textarea(h);
            act(() => area.focus());
            keyboard('none');
            const moves = caretMoves(area);
            const ends = await everythingButATap(h);
            // Consumed, so the engine's own `touchend` focus never ran either.
            expect(ends.every((end) => end.defaultPrevented)).toBe(true);
            expect(moves).toEqual([]);
            expect(document.activeElement).toBe(area);
            expect(h.row.getAttribute(PHONE_TYPING_ATTR)).toBe('raw');
            expect(h.renderer().scrollOffset()).toBeGreaterThan(0);
        });

        it('…and with it put away by the bar s Hide (the caret let go) the same gestures leave it down', async () => {
            const h = await mountPane({ typing: 'raw' });
            const area = textarea(h);
            keyboard('none');
            const moves = caretMoves(area);
            const ends = await everythingButATap(h);
            expect(ends.every((end) => end.defaultPrevented)).toBe(true);
            expect(moves).toEqual([]);
            expect(h.host.contains(document.activeElement)).toBe(false);
        });

        it('a plain tap brings a keyboard put away back: a textarea that kept the caret is let go and taken again inside the tap', async () => {
            const h = await mountPane({ typing: 'raw' });
            const area = textarea(h);
            act(() => area.focus());
            keyboard('none');
            const moves = caretMoves(area);
            const end = tap(h);
            // The engine has the tap too; its own focus is a no-op on a caret already there.
            expect(end.defaultPrevented).toBe(false);
            expect(moves).toEqual(['blur', 'focus']);
            expect(document.activeElement).toBe(area);
            expect(h.typingRequests).toEqual([]);
        });

        it('with the keyboard up, a tap types where it always did: the engine s, and no caret moves', async () => {
            const h = await mountPane({ typing: 'raw' });
            const area = textarea(h);
            act(() => area.focus());
            keyboard('resizes-visual');
            const moves = caretMoves(area);
            const end = tap(h);
            expect(end.defaultPrevented).toBe(false);
            expect(h.engineEvents).toEqual(['touchstart', 'touchend']);
            expect(moves).toEqual([]);
            expect(document.activeElement).toBe(area);
        });

        it('a double tap with the keyboard put away selects the word and leaves the keyboard down', async () => {
            const h = await mountPane({ typing: 'raw' });
            h.renderer().wordAtPoint = 'grazingDays';
            const area = textarea(h);
            act(() => area.focus());
            keyboard('none');
            tap(h);
            await wait(120);
            const second = tap(h, 404, 124);
            expect(second.defaultPrevented).toBe(true);
            expect(h.renderer().wordPresses).toEqual([{ clientX: 120, clientY: 400 }]);
            expect(document.activeElement).not.toBe(area);
            expect(h.row.getAttribute(PHONE_TYPING_ATTR)).toBe('raw');
        });
    });

    it('undoes the engine’s own grab as it opens in compose mode, and keeps it in raw mode', async () => {
        const compose = await mountPane({ typing: 'compose', autoFocusOnOpen: true });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(50);
        });
        expect(compose.host.contains(document.activeElement)).toBe(false);
        cleanup();

        const raw = await mountPane({ typing: 'raw', autoFocusOnOpen: true });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(50);
        });
        expect(raw.host.contains(document.activeElement)).toBe(true);
    });
});
