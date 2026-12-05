/**
 * C9: ONE key bar for the window, at the bottom of the content area (docs/MOBILE-PLAN.md §4, §7).
 *
 * The owner's report, on a real Android phone (2026-09-08): *"the phone button bar renders only
 * inside a single pane; when the panes are split the bar renders only in the active pane, instead
 * of across the bottom."* C1 mounted the bar inside `TerminalPane`, so it was a piece of one pane's
 * box. This file is the jsdom half of the repair: WHERE the bar is, WHICH pane it acts on, and what
 * the software keyboard does to the box it and the pane grid share.
 *
 * What it deliberately does not re-measure is the bar's own behaviour - the keys, the latch, the
 * Android shapes, Paste, the Copy pill, C8's label. Those are `KeyBar.test.tsx`'s, against the real
 * vendored engine, and they are unchanged by C9: the bar is the same component, mounted somewhere
 * else and pointed at a pane it is told about.
 *
 * jsdom has no layout, so "spans the row" and "sits above the keyboard" are pinned here as the
 * box's own arithmetic (the row's padding, the bar's `bottom`) and measured as real rects by the
 * `phone-key-bar-split` audit step, which splits a real pane in a real Chromium.
 */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useRef, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KEY_BAR_HEIGHT_PX } from './KeyBar';
import type { PhoneKeyBarShow } from './PhoneKeyBar';
import {
    PHONE_CONTENT_AREA_ATTR,
    PHONE_HARDWARE_KEYBOARD_ATTR,
    PHONE_KEYBOARD_INSET_ATTR,
    PHONE_KEY_BAR_SLOT_ATTR,
    PhoneKeyBar
} from './PhoneKeyBar';
import { ENGINE_AUTOFOCUS_WINDOW_MS, TerminalPane } from './TerminalPane';
import { isPhysicalKeyEvent, isSoftKeyEvent } from './hardware-keyboard';
import { resetKeyBarLayoutForTests, writeKeyBarIds } from './key-bar-layout';
import { PHONE_KEYBOARD_SETTLE_MS } from './keyboard-inset';
import {
    createFakePhoneWindow,
    createFakePtyApi,
    createFakeRendererFactory,
    installFakeResizeObserver,
    type FakePaneStream,
    type FakePhoneWindow,
    type FakeRenderer
} from './testing';

const CELL = { width: 10, height: 20 };
const WINDOW = { width: 390, height: 844 };
const KEYBOARD_HEIGHT = 300;

let observers: ReturnType<typeof installFakeResizeObserver>;

beforeEach(() => {
    vi.useFakeTimers();
    observers = installFakeResizeObserver();
});

afterEach(() => {
    cleanup();
    observers.restore();
    vi.useRealTimers();
});

/** The fields the hardware-keyboard rule reads, off a jsdom key event. */
function shapeOf(event: KeyboardEvent): { key: string; code: string; keyCode: number; isComposing: boolean } {
    return { key: event.key, code: event.code, keyCode: event.keyCode, isComposing: event.isComposing };
}

async function settle(): Promise<void> {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
}

/**
 * A pane's height, modelled: the window minus whatever the CONTENT ROW has taken off itself.
 *
 * jsdom has no layout, so the seam has to do the one piece of CSS C9 turns on - the row's bottom
 * padding, which is the bar's height plus the keyboard's inset, and which every pane in the grid
 * loses because the grid is what fills the row. Both panes here are full-height siblings, so both
 * lose all of it; a stacked split would divide it, which is a layout fact and therefore the live
 * step's (`phone-key-bar-split`).
 */
function paneHeight(element: HTMLElement, win: FakePhoneWindow): number {
    const row = element.closest(`[${PHONE_CONTENT_AREA_ATTR}]`) as HTMLElement | null;
    const padding = row === null ? 0 : Number.parseFloat(row.style.paddingBottom || '0');
    return win.innerHeight - (Number.isFinite(padding) ? padding : 0);
}

interface Pane {
    readonly id: string;
    /** A terminal pane, or a stand-in for a pane type that has no terminal renderer at all. */
    readonly terminal?: boolean | undefined;
    readonly focused?: boolean | undefined;
    readonly visible?: boolean | undefined;
}

interface Harness {
    readonly win: FakePhoneWindow;
    readonly container: HTMLElement;
    row(): HTMLElement;
    bar(): HTMLElement | null;
    slot(): HTMLElement | null;
    key(id: string): HTMLButtonElement;
    root(paneID: string): HTMLElement;
    host(paneID: string): HTMLElement;
    renderer(paneID: string): FakeRenderer;
    /** The pane's PTY stream, which is what the daemon actually heard. */
    stream(paneID: string): FakePaneStream;
    /** The row's padding in px, which is the bar's height plus whatever the keyboard has taken. */
    padding(): number;
    rerender(panes: Pane[]): Promise<void>;
    /** The commit alone: the new pane is mounted but its engine has not registered yet. */
    rerenderUnsettled(panes: Pane[]): void;
}

/**
 * The app's shape: the content row, with the pane grid in it and C9's bar hanging off its bottom
 * edge (`App.tsx`). `focusedPaneID` is what the app passes; the bar decides for itself whether that
 * pane is a terminal it can act on.
 */
function ContentRow(props: {
    panes: Pane[];
    win: FakePhoneWindow;
    pty: ReturnType<typeof createFakePtyApi>;
    renderers: ReturnType<typeof createFakeRendererFactory>;
    reserve?: boolean | undefined;
    belowPx?: number | undefined;
    agentKind?: string | null | undefined;
    show?: PhoneKeyBarShow | undefined;
}): ReactElement {
    const row = useRef<HTMLDivElement | null>(null);
    const focused = props.panes.find((pane) => pane.focused === true) ?? null;
    return (
        <div ref={row} className="relative flex min-h-0 flex-1">
            {props.panes.map((pane) =>
                pane.terminal === false ? (
                    // A web pane, a markdown pane, a placeholder: something with a pane id and no
                    // terminal renderer, which is exactly what the registry answers null for.
                    <div key={pane.id} data-pane-id={pane.id} />
                ) : (
                    <TerminalPane
                        key={pane.id}
                        paneID={pane.id}
                        ptyApi={props.pty}
                        focused={pane.focused === true}
                        visible={pane.visible !== false}
                        createRenderer={props.renderers.factory}
                        measure={(element) => ({ width: WINDOW.width, height: paneHeight(element, props.win) })}
                        formFactorWindow={props.win}
                    />
                )
            )}
            <PhoneKeyBar
                paneID={focused?.id ?? null}
                contentRow={row}
                formFactorWindow={props.win}
                // The shell reserves for a TERMINAL pane only (`PhoneShell.tsx`); this mirrors it.
                reserve={props.reserve === true && focused !== null && focused.terminal !== false}
                belowPx={props.belowPx}
                agentKind={props.agentKind}
                show={props.show}
                // jsdom's key events are never trusted, so the seams run the real rule on the
                // event as if it were (`hardware-keyboard.ts`).
                isPhysicalKey={(event) => isPhysicalKeyEvent({ ...shapeOf(event), isTrusted: true })}
                isSoftKey={(event) => isSoftKeyEvent({ ...shapeOf(event), isTrusted: true })}
                measure={(element) => ({
                    width: WINDOW.width,
                    height: props.win.innerHeight - Number.parseFloat(element.style.paddingBottom || '0')
                })}
            />
        </div>
    );
}

async function mount(
    panes: Pane[],
    { coarse = true, reserve = false, belowPx = 0, agentKind = undefined as string | null | undefined, show = undefined as PhoneKeyBarShow | undefined } = {}
): Promise<Harness> {
    const win = createFakePhoneWindow({ ...WINDOW, coarse });
    const pty = createFakePtyApi();
    const renderers = createFakeRendererFactory({ cell: CELL });
    const element = (next: Pane[]): ReactElement => (
        <ContentRow panes={next} win={win} pty={pty} renderers={renderers} reserve={reserve} belowPx={belowPx} agentKind={agentKind} show={show} />
    );
    const view = render(element(panes));
    await settle();
    await act(async () => {
        await vi.advanceTimersByTimeAsync(PHONE_KEYBOARD_SETTLE_MS);
    });
    const harness: Harness = {
        win,
        container: view.container,
        row(): HTMLElement {
            return view.container.firstElementChild as HTMLElement;
        },
        bar(): HTMLElement | null {
            return view.container.querySelector('[data-terminal-key-bar]');
        },
        slot(): HTMLElement | null {
            return view.container.querySelector(`[${PHONE_KEY_BAR_SLOT_ATTR}]`);
        },
        key(id: string): HTMLButtonElement {
            const button = view.container.querySelector(`[data-terminal-key="${id}"]`);
            if (button === null) throw new Error(`no key bar button for ${id}`);
            return button as HTMLButtonElement;
        },
        root(paneID: string): HTMLElement {
            return view.container.querySelector(`[data-pane-id="${paneID}"]`) as HTMLElement;
        },
        host(paneID: string): HTMLElement {
            return harness.root(paneID).querySelector('[data-terminal-host]') as HTMLElement;
        },
        renderer(paneID: string): FakeRenderer {
            const index = panes.filter((pane) => pane.terminal !== false).findIndex((pane) => pane.id === paneID);
            const renderer = renderers.instances[index];
            if (renderer === undefined) throw new Error(`no renderer for ${paneID}`);
            return renderer;
        },
        stream(paneID: string): FakePaneStream {
            const stream = pty.streams.findLast((entry) => entry.paneID === paneID);
            if (stream === undefined) throw new Error(`no stream for ${paneID}`);
            return stream;
        },
        padding(): number {
            return Number.parseFloat(harness.row().style.paddingBottom || '0');
        },
        async rerender(next: Pane[]): Promise<void> {
            view.rerender(element(next));
            await settle();
        },
        rerenderUnsettled(next: Pane[]): void {
            // A synchronous `act`: the commit and its effects (the old pane's unregister) run,
            // the new engine's asynchronous start does not.
            act(() => {
                view.rerender(element(next));
            });
        }
    };
    return harness;
}

/**
 * A `touchstart` with a finger in it, built the way `TerminalPane.touch.test.tsx` builds one.
 *
 * jsdom has no `TouchEvent` constructor, so a touch event here is a plain `Event` with the two
 * lists defined on it - and the LISTS are not decoration. C3's gesture machine reads
 * `event.touches` on every touchstart the pane sees (`touch-scroll.ts` `only`), so an event
 * dispatched without one throws inside the pane's own listener, where nothing catches it: vitest
 * reports it as an unhandled error and the run exits non-zero with every test still passing. A
 * browser cannot produce that event (`touches` is required on the interface), so the shape belongs
 * here rather than a defensive read in the gesture machine.
 */
function touchStart(clientX: number, clientY: number): Event {
    const event = new Event('touchstart', { bubbles: true, cancelable: true });
    const points = [{ clientX, clientY }];
    Object.defineProperty(event, 'touches', { value: points });
    Object.defineProperty(event, 'changedTouches', { value: points });
    return event;
}

/** A tap: the pointer-down the bar suppresses, then the click the browser raises anyway. */
function tap(button: HTMLElement): void {
    act(() => {
        fireEvent.pointerDown(button);
        fireEvent.mouseDown(button);
        fireEvent.click(button);
    });
}

describe('the window has ONE key bar', () => {
    it('mounts it once, at the bottom of the content row, however many panes there are', async () => {
        const h = await mount([{ id: 'left', focused: true }, { id: 'right' }]);

        expect(h.container.querySelectorAll('[data-terminal-key-bar]')).toHaveLength(1);
        // …and it is not inside either pane, which is the whole of the owner's report.
        expect(h.root('left').querySelector('[data-terminal-key-bar]')).toBeNull();
        expect(h.root('right').querySelector('[data-terminal-key-bar]')).toBeNull();
        // It is the row's last child, spanning its bottom edge.
        const slot = h.slot() as HTMLElement;
        expect(h.row().lastElementChild).toBe(slot);
        expect(slot.className).toContain('absolute');
        expect(slot.className).toContain('right-0');
        expect(slot.className).toContain('left-0');
        expect(slot.className).toContain('bottom-0');
        expect(slot.contains(h.bar())).toBe(true);
    });

    /**
     * NOTHING IS DRAWN OVER A TERMINAL. The bar is out of flow, so the room it takes is the row's
     * own padding: the bar's height, which every pane in the grid loses through the `ResizeObserver` it
     * already has. The live step measures the rects; this pins the arithmetic.
     */
    it('makes room for itself in the row, so the grid ends where the bar starts', async () => {
        const h = await mount([{ id: 'left', focused: true }, { id: 'right' }]);
        expect(h.padding()).toBe(KEY_BAR_HEIGHT_PX);
        expect(h.row().hasAttribute(PHONE_CONTENT_AREA_ATTR)).toBe(true);
        expect(h.row().getAttribute(PHONE_KEYBOARD_INSET_ATTR)).toBe('0');
    });

    it('AND NOT ON DESKTOP: no bar, no marker, no padding, nothing on the row at all', async () => {
        const h = await mount([{ id: 'left', focused: true }, { id: 'right' }], { coarse: false });
        expect(h.bar()).toBeNull();
        expect(h.slot()).toBeNull();
        expect(h.row().hasAttribute(PHONE_CONTENT_AREA_ATTR)).toBe(false);
        expect(h.row().hasAttribute(PHONE_KEYBOARD_INSET_ATTR)).toBe(false);
        expect(h.row().getAttribute('style')).toBeNull();
    });
});

describe('the bar acts on the pane that holds the caret', () => {
    it('sends a key to the FOCUSED pane and to no other', async () => {
        const h = await mount([{ id: 'left', focused: true }, { id: 'right' }]);

        tap(h.key('esc'));

        expect(h.renderer('left').keys.map((init) => init.key)).toEqual(['Escape']);
        expect(h.renderer('right').keys).toEqual([]);
    });

    it('re-aims when the caret moves to the other pane, in one commit', async () => {
        const h = await mount([{ id: 'left', focused: true }, { id: 'right' }]);
        tap(h.key('esc'));

        await h.rerender([{ id: 'left' }, { id: 'right', focused: true }]);
        tap(h.key('up'));

        expect(h.renderer('left').keys.map((init) => init.key)).toEqual(['Escape']);
        expect(h.renderer('right').keys.map((init) => init.key)).toEqual(['ArrowUp']);
    });

    /**
     * …and so does the sticky-modifier INTERCEPTOR, which is the half a re-render alone would not
     * move: it is a capture listener bound to a pane ROOT (`KeyBar.tsx`'s header - above the host,
     * so it runs before the kitty interceptor and the engine's own), and the host hands the bar a
     * new `captureRoot` when the target changes so the two effects rebind.
     */
    it('latches Ctrl onto a key typed in the newly focused pane, not the old one', async () => {
        const h = await mount([{ id: 'left', focused: true }, { id: 'right' }]);
        await h.rerender([{ id: 'left' }, { id: 'right', focused: true }]);

        tap(h.key('ctrl'));
        // The phone's own keyboard types into the pane that has the caret.
        act(() => {
            fireEvent.keyDown(h.host('right'), { key: 'c', code: 'KeyC' });
        });

        expect(h.renderer('right').keys.at(-1)).toMatchObject({ key: 'c', code: 'KeyC', ctrlKey: true });
        expect(h.renderer('left').keys).toEqual([]);
        // The old root is no longer listened to: a keydown there is nobody's business.
        act(() => {
            fireEvent.keyDown(h.host('left'), { key: 'x', code: 'KeyX' });
        });
        expect(h.renderer('left').keys).toEqual([]);
    });

    it('shows nothing when the focused pane is not a terminal', async () => {
        const h = await mount([{ id: 'web', terminal: false, focused: true }, { id: 'shell' }]);
        expect(h.bar()).toBeNull();
        // …and the row makes no room for a bar that is not there.
        expect(h.padding()).toBe(0);
    });

    it('shows nothing when nothing is focused, and comes back when a terminal is', async () => {
        const h = await mount([{ id: 'left' }, { id: 'right' }]);
        expect(h.bar()).toBeNull();

        await h.rerender([{ id: 'left', focused: true }, { id: 'right' }]);
        expect(h.bar()).not.toBeNull();
        expect(h.padding()).toBe(KEY_BAR_HEIGHT_PX);
    });

    it('shows nothing for a focused pane that is off screen (a sibling is zoomed)', async () => {
        const h = await mount([{ id: 'left', focused: true, visible: false }, { id: 'right' }]);
        expect(h.bar()).toBeNull();
    });

    /**
     * THE BAR NEVER FOCUSES ANYTHING EXCEPT THROUGH SHOW (device round 3), and the one focus it
     * may cause goes to the pane that holds the caret rather than to whichever pane was focused
     * when the bar was built.
     */
    it('puts the caret back on the FOCUSED pane when Show is tapped', async () => {
        const h = await mount([{ id: 'left', focused: true }, { id: 'right' }]);
        const area = document.createElement('textarea');
        h.host('right').appendChild(area);
        await h.rerender([{ id: 'left' }, { id: 'right', focused: true }]);

        // The label reads Show: no keyboard is taking viewport space (C8).
        expect(h.key('hide-keyboard').textContent).toBe('Show');
        tap(h.key('hide-keyboard'));

        expect(h.host('right').contains(document.activeElement)).toBe(true);
    });
});

/**
 * C9 round 9 (owner device, 2026-09-08): "clicking between panes causes the keyboard to briefly
 * hide and show."
 *
 * The mechanism is two focus events with a gesture-length gap between them: the browser's own
 * focus move for a tap parks the caret on nothing (a canvas is not focusable), and the engine's
 * `touchend` puts it back. jsdom moves no focus for a pointer event of its own, so what is pinned
 * here is the half that IS this component's: that the caret is on the tapped pane's engine input
 * SYNCHRONOUSLY, inside the gesture's first event, and that the event is cancelled - which is what
 * takes the browser's own move (and the flicker) away. The ordering a real browser produces is
 * `phone-key-bar-split`'s, where the focus trail is recorded around a real touch.
 */
describe('a tap hands the caret between terminals without letting it touch the body (C9 round 9)', () => {
    /** C7's mode, as `main.tsx` binds it on a phone: the signal the hand-over is gated on. */
    function keyboard(mode: 'none' | 'resizes-visual'): void {
        document.documentElement.dataset['keyboardViewport'] = mode;
    }

    afterEach(() => {
        delete document.documentElement.dataset['keyboardViewport'];
    });

    /** Two panes, each with a stand-in for the engine's hidden input inside its host. */
    async function twoPanes(): Promise<{ h: Harness; left: HTMLTextAreaElement; right: HTMLTextAreaElement }> {
        const h = await mount([{ id: 'left', focused: true }, { id: 'right' }]);
        // Past §N35's engine-autofocus window (`ENGINE_AUTOFOCUS_WINDOW_MS`), which for its own
        // bounded 250 ms answers ANY focus landing in an unfocused pane's host by handing it back -
        // the engine's own `touchend` grab has exactly the same exposure, and neither is what this
        // block is about.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(ENGINE_AUTOFOCUS_WINDOW_MS * 2);
        });
        const inputs = ['left', 'right'].map((id) => {
            const area = document.createElement('textarea');
            h.host(id).appendChild(area);
            return area;
        });
        return { h, left: inputs[0] as HTMLTextAreaElement, right: inputs[1] as HTMLTextAreaElement };
    }

    it('moves the caret from the other pane\'s engine in the same task, and cancels the tap', async () => {
        const { h, left, right } = await twoPanes();
        keyboard('resizes-visual');
        left.focus();
        const trail: string[] = [];
        const record = (event: FocusEvent): void => {
            const target = event.target as HTMLElement | null;
            const pane = target?.closest('[data-pane-id]')?.getAttribute('data-pane-id') ?? 'body';
            trail.push(`${event.type}:${target === document.body ? 'body' : pane}`);
        };
        document.addEventListener('focusin', record as EventListener, true);
        document.addEventListener('focusout', record as EventListener, true);

        const event = new Event('pointerdown', { bubbles: true, cancelable: true });
        act(() => {
            h.host('right').dispatchEvent(event);
        });

        document.removeEventListener('focusin', record as EventListener, true);
        document.removeEventListener('focusout', record as EventListener, true);
        // Synchronously, in the task the gesture opened: no settle, no touchend, no frame.
        expect(document.activeElement).toBe(right);
        // …and the browser's own focus move for this gesture is cancelled, which is the half that
        // stops the caret passing through nothing on a real phone.
        expect(event.defaultPrevented).toBe(true);
        // The caret left one engine for the other, and touched nothing in between.
        expect(trail).toEqual(['focusout:left', 'focusin:right']);
    });

    it('cancels the touchstart of the same gesture too, whichever event the engine acts on', async () => {
        const { h, left, right } = await twoPanes();
        keyboard('resizes-visual');
        left.focus();

        const pointer = new Event('pointerdown', { bubbles: true, cancelable: true });
        const touch = touchStart(120, 400);
        act(() => {
            h.host('right').dispatchEvent(pointer);
            h.host('right').dispatchEvent(touch);
        });

        expect(document.activeElement).toBe(right);
        expect(pointer.defaultPrevented).toBe(true);
        expect(touch.defaultPrevented).toBe(true);
    });

    it('leaves a tap alone when the keyboard is DOWN, so the engine still raises it (C5)', async () => {
        const { h, left, right } = await twoPanes();
        keyboard('none');
        left.focus();

        const event = new Event('pointerdown', { bubbles: true, cancelable: true });
        act(() => {
            h.host('right').dispatchEvent(event);
        });

        // Nothing was taken and nothing was cancelled: the tap keeps the path it has today, where
        // the engine's own `touchend` focuses its textarea and the person gets the keyboard back.
        expect(document.activeElement).toBe(left);
        expect(event.defaultPrevented).toBe(false);
    });

    it('leaves a tap alone when the caret is on nothing: this is a hand-OVER, not a claim', async () => {
        const { h, right } = await twoPanes();
        keyboard('resizes-visual');
        (document.activeElement as HTMLElement | null)?.blur();
        expect(document.activeElement).toBe(document.body);

        const event = new Event('pointerdown', { bubbles: true, cancelable: true });
        act(() => {
            h.host('right').dispatchEvent(event);
        });

        expect(document.activeElement).toBe(document.body);
        expect(event.defaultPrevented).toBe(false);
        expect(right.ownerDocument.activeElement).not.toBe(right);
    });

    it('leaves a tap on the pane that ALREADY holds the caret alone', async () => {
        const { h, left } = await twoPanes();
        keyboard('resizes-visual');
        left.focus();

        const event = new Event('pointerdown', { bubbles: true, cancelable: true });
        act(() => {
            h.host('left').dispatchEvent(event);
        });

        expect(document.activeElement).toBe(left);
        expect(event.defaultPrevented).toBe(false);
    });

    it('AND NOT ON DESKTOP: the same gesture on the same panes moves nothing', async () => {
        const h = await mount([{ id: 'left', focused: true }, { id: 'right' }], { coarse: false });
        const left = document.createElement('textarea');
        h.host('left').appendChild(left);
        keyboard('resizes-visual');
        left.focus();

        const event = new Event('pointerdown', { bubbles: true, cancelable: true });
        act(() => {
            h.host('right').dispatchEvent(event);
        });

        expect(document.activeElement).toBe(left);
        expect(event.defaultPrevented).toBe(false);
    });
});

describe('the software keyboard moves the box the bar and the grid share', () => {
    it('takes the keyboard out of the row and rides it, frame by frame', async () => {
        const h = await mount([{ id: 'left', focused: true }, { id: 'right' }]);
        const slot = h.slot() as HTMLElement;
        expect(slot.style.bottom).toBe('0px');

        // 15 frames at ~16 ms, one `visualViewport` resize each, exactly as iOS animates. Read
        // back inside the same synchronous turn as the event: the box moved IN the frame that
        // carried the number, so it can never be a frame behind (C6, owner device round 4).
        for (let frame = 1; frame <= 15; frame += 1) {
            const inset = (KEYBOARD_HEIGHT * frame) / 15;
            act(() => {
                h.win.raiseKeyboard(inset, 1);
            });
            expect(h.padding()).toBe(KEY_BAR_HEIGHT_PX + inset);
            expect(h.row().getAttribute(PHONE_KEYBOARD_INSET_ATTR)).toBe(String(inset));
            expect(slot.style.bottom).toBe(`${String(inset)}px`);
        }

        // …and gives it back the same way.
        await act(async () => {
            h.win.lowerKeyboard(15);
            await vi.advanceTimersByTimeAsync(PHONE_KEYBOARD_SETTLE_MS);
        });
        expect(h.padding()).toBe(KEY_BAR_HEIGHT_PX);
        expect(slot.style.bottom).toBe('0px');
    });

    /**
     * BOTH panes shrink, and each tells the daemon ONCE (the settle rule, which stays the pane's).
     *
     * This is the arithmetic C9 also fixes: with each pane padding itself, two panes took 300 px
     * of terminal EACH for one 300 px keyboard. The window takes the keyboard's pixels once - both
     * panes here are full-height, so both lose the same 300, and a stacked split would divide them.
     */
    it('shrinks every pane in the grid, one resize each on the DAEMON', async () => {
        const h = await mount([{ id: 'left', focused: true }, { id: 'right' }]);
        const before = { left: h.stream('left').resizes.length, right: h.stream('right').resizes.length };

        await act(async () => {
            h.win.raiseKeyboard(KEYBOARD_HEIGHT, 15);
            await vi.advanceTimersByTimeAsync(PHONE_KEYBOARD_SETTLE_MS);
        });

        // 844 - 45 of bar - 300 of keyboard = 499 px at a 20 px cell.
        expect(h.stream('left').resizes.at(-1)).toEqual({ cols: 39, rows: 24 });
        expect(h.stream('right').resizes.at(-1)).toEqual({ cols: 39, rows: 24 });
        // Fifteen viewport events, one message per pane: the settle rule is still each pane's.
        expect(h.win.viewportEvents()).toBe(15);
        expect(h.stream('left').resizes.length - before.left).toBe(1);
        expect(h.stream('right').resizes.length - before.right).toBe(1);
        // …and the count each pane publishes for the audit agrees with its own stream.
        for (const id of ['left', 'right']) {
            expect(h.root(id).getAttribute('data-terminal-resizes')).toBe(String(h.stream(id).resizes.length));
        }
    });

    /*
     * The phone shell's strip and location bar sit UNDER the content row. A keyboard rising from
     * the window's bottom edge covers them first, so the row gives up only what reaches past them,
     * and the bar lands on the keyboard's top edge rather than a strip's height above it.
     */
    it('leaves out what sits under the row: the keyboard covers that first', async () => {
        const h = await mount([{ id: 'left', focused: true }], { belowPx: 120 });
        act(() => {
            h.win.raiseKeyboard(100, 1);
        });
        // All of it under the strip and the bar: the row does not move.
        expect(h.padding()).toBe(KEY_BAR_HEIGHT_PX);
        expect(h.row().getAttribute(PHONE_KEYBOARD_INSET_ATTR)).toBe('0');
        act(() => {
            h.win.raiseKeyboard(KEYBOARD_HEIGHT, 1);
        });
        expect(h.padding()).toBe(KEY_BAR_HEIGHT_PX + KEYBOARD_HEIGHT - 120);
        expect((h.slot() as HTMLElement).style.bottom).toBe(`${String(KEYBOARD_HEIGHT - 120)}px`);
    });

    it('publishes the same inset on every pane as the row applied', async () => {
        const h = await mount([{ id: 'left', focused: true }, { id: 'right' }]);
        await act(async () => {
            h.win.raiseKeyboard(KEYBOARD_HEIGHT, 15);
            await vi.advanceTimersByTimeAsync(PHONE_KEYBOARD_SETTLE_MS);
        });

        expect(h.row().getAttribute(PHONE_KEYBOARD_INSET_ATTR)).toBe(String(KEYBOARD_HEIGHT));
        for (const id of ['left', 'right']) {
            expect(h.root(id).getAttribute('data-terminal-keyboard-inset')).toBe(String(KEYBOARD_HEIGHT));
        }
    });
});

describe('B1 - a one-pane switch keeps the bar\'s room while the next terminal mounts', () => {
    const A = 'AAAAAAAA-0000-4000-8000-00000000000a';
    const B = 'BBBBBBBB-0000-4000-8000-00000000000b';

    it('with `reserve`, the padding and the bar survive the moment between the old engine and the new', async () => {
        const h = await mount([{ id: A, focused: true }], { reserve: true });
        expect(h.padding()).toBe(KEY_BAR_HEIGHT_PX);
        // The phone shell's switch: A is unmounted and B is mounted in one commit; B's engine
        // registers a few microtasks later. This is the read the flash came from.
        h.rerenderUnsettled([{ id: B, focused: true }]);
        expect(h.padding()).toBe(KEY_BAR_HEIGHT_PX);
        expect(h.bar()).not.toBeNull();
        await settle();
        expect(h.padding()).toBe(KEY_BAR_HEIGHT_PX);
        expect(h.bar()).not.toBeNull();
    });

    // There is deliberately no jsdom control for "without `reserve` the room goes": the fake
    // engine registers inside the same commit that unregisters the old one, so jsdom never has
    // the gap a real engine's asynchronous start opens. The live `phone-shell` step measures it
    // where it exists: the new pane's row count must not change across the switch.
    it('reserves nothing for a pane that is not a terminal, or for no pane', async () => {
        const h = await mount([{ id: A, focused: true, terminal: false }], { reserve: true });
        expect(h.padding()).toBe(0);
        expect(h.bar()).toBeNull();
        await h.rerender([]);
        expect(h.padding()).toBe(0);
    });
});

/**
 * B3: which keys the middle shows, and when there is no bar at all.
 *
 * The middle follows the focused pane's agent kind, which the SHELL passes (this component finds
 * its pane through the registry, which knows nothing about agents), and a hardware keyboard in use
 * puts the bar away and gives its row back to the terminal.
 */
describe('B3: the key set, and a hardware keyboard', () => {
    it('shows the shell set when the shell says nothing, and the agent set it names', async () => {
        const shell = await mount([{ id: 'a', focused: true }]);
        expect(shell.bar()?.getAttribute('data-key-set')).toBe('shell');
        cleanup();
        const claude = await mount([{ id: 'a', focused: true }], { agentKind: 'claude' });
        expect(claude.bar()?.getAttribute('data-key-set')).toBe('claude');
        expect(claude.key('tab')).toBeTruthy();
        expect(claude.key('shift')).toBeTruthy();
        cleanup();
        const codex = await mount([{ id: 'a', focused: true }], { agentKind: 'codex' });
        expect(codex.bar()?.getAttribute('data-key-set')).toBe('codex');
        expect(codex.key('ctrl-g')).toBeTruthy();
    });

    /**
     * The customisable bar (2026-12-05): the middle is the one this phone's person arranged for the
     * set (`key-bar-layout.ts`), read from the store and followed live, so the bar under Settings is
     * already the new one when the sheet closes. A set nobody touched is the default.
     */
    it('draws the middle this phone stored for the set, follows a change live, and goes back on Reset', async () => {
        resetKeyBarLayoutForTests();
        writeKeyBarIds('shell', ['pgup', 'tab', 'nonsense', 'esc', 'dollar']);
        const h = await mount([{ id: 'a', focused: true }]);
        const middle = (): string[] =>
            [...(h.bar()?.querySelector('[data-terminal-key-middle]')?.querySelectorAll('[data-terminal-key]') ?? [])].map((el) => el.getAttribute('data-terminal-key') ?? '');
        // An id the catalog does not know, and a fixed end, are dropped.
        expect(middle()).toEqual(['pgup', 'tab', 'dollar']);
        // The ends are where they always are.
        expect(h.key('esc')).toBeTruthy();
        expect(h.key('enter')).toBeTruthy();
        act(() => writeKeyBarIds('shell', ['tab', 'shift']));
        expect(middle()).toEqual(['tab', 'shift']);
        // Another set's layout is not this one's.
        act(() => writeKeyBarIds('claude', ['paste']));
        expect(middle()).toEqual(['tab', 'shift']);
        act(() => writeKeyBarIds('shell', null));
        expect(middle()[0]).toBe('tab');
        expect(middle()).toContain('alt');
        resetKeyBarLayoutForTests();
    });

    it('puts the bar away on a hardware key, gives the row its height back, and returns for a software one', async () => {
        const h = await mount([{ id: 'a', focused: true }]);
        expect(h.bar()).not.toBeNull();
        expect(h.padding()).toBe(KEY_BAR_HEIGHT_PX);

        // A letter with its physical key in `code` is what the audit's typing looks like, and it
        // proves nothing: the bar stays.
        act(() => {
            fireEvent.keyDown(document.body, { key: 'l', code: 'KeyL', keyCode: 76 });
        });
        expect(h.bar()).not.toBeNull();
        // A modifier on its own is what only a hardware keyboard sends.
        act(() => {
            fireEvent.keyDown(document.body, { key: 'Shift', code: 'ShiftLeft', keyCode: 16 });
        });
        expect(h.bar()).toBeNull();
        expect(h.padding()).toBe(0);
        expect(h.row().hasAttribute(PHONE_HARDWARE_KEYBOARD_ATTR)).toBe(true);
        // …and the pane got the bar's room back, through the resize path it already has.
        await act(async () => {
            observers.trigger();
            await vi.advanceTimersByTimeAsync(200);
        });
        expect(h.renderer('a').rows).toBe(Math.floor(WINDOW.height / CELL.height));

        // A software keystroke (Android's placeholder) means the person is on the glass again.
        act(() => {
            fireEvent.keyDown(document.body, { key: 'Unidentified', code: '', keyCode: 229 });
        });
        expect(h.bar()).not.toBeNull();
        expect(h.padding()).toBe(KEY_BAR_HEIGHT_PX);
        expect(h.row().hasAttribute(PHONE_HARDWARE_KEYBOARD_ATTR)).toBe(false);
    });

    it('comes back when a software keyboard takes space, and ignores a hardware key while one is up', async () => {
        const h = await mount([{ id: 'a', focused: true }]);
        act(() => {
            fireEvent.keyDown(document.body, { key: 'Control', code: 'ControlLeft', keyCode: 17 });
        });
        expect(h.bar()).toBeNull();
        // C7's attribute, which is how the window says a software keyboard is measurably up.
        await act(async () => {
            document.documentElement.setAttribute('data-keyboard-viewport', 'resizes-visual');
            await Promise.resolve();
        });
        expect(h.bar()).not.toBeNull();
        act(() => {
            fireEvent.keyDown(document.body, { key: 'Control', code: 'ControlLeft', keyCode: 17 });
        });
        expect(h.bar()).not.toBeNull();
        document.documentElement.removeAttribute('data-keyboard-viewport');
    });

    it('AND NOT ON DESKTOP: no key listener, so a desktop keyboard changes nothing', async () => {
        const h = await mount([{ id: 'a', focused: true }], { coarse: false });
        expect(h.bar()).toBeNull();
        act(() => {
            fireEvent.keyDown(document.body, { key: 'Shift', code: 'ShiftLeft', keyCode: 16 });
        });
        expect(h.row().hasAttribute(PHONE_HARDWARE_KEYBOARD_ATTR)).toBe(false);
        expect(h.row().style.paddingBottom).toBe('');
    });
});

describe('the integration: when the shell wants a bar at all (`show`)', () => {
    /** The engine's input, as the real engine's `open()` builds it (the fake builds none unasked). */
    function engineInput(h: Harness, paneID: string): HTMLTextAreaElement {
        const existing = h.host(paneID).querySelector('textarea');
        if (existing !== null) return existing;
        const area = document.createElement('textarea');
        h.host(paneID).appendChild(area);
        return area;
    }

    it('never: no bar and no room for one, while the keyboard is still taken out of the row', async () => {
        const h = await mount([{ id: 'a', focused: true }], { show: 'never' });
        expect(h.bar()).toBeNull();
        expect(h.padding()).toBe(0);
        act(() => {
            h.win.raiseKeyboard(KEYBOARD_HEIGHT, 1);
        });
        expect(h.padding()).toBe(KEYBOARD_HEIGHT);
        expect(h.bar()).toBeNull();
    });

    /** A software keyboard up, as raw typing has one (the window is the test's, so it is measured). */
    async function keyboardUp(h: Harness): Promise<void> {
        await act(async () => {
            h.win.raiseKeyboard(KEYBOARD_HEIGHT, 1);
            await vi.advanceTimersByTimeAsync(PHONE_KEYBOARD_SETTLE_MS);
        });
    }

    it('caret: the engine holding the caret with no keyboard up is not raw typing (its own grab as it opens)', async () => {
        const h = await mount([{ id: 'a', focused: true }], { show: 'caret' });
        const input = engineInput(h, 'a');
        act(() => input.focus());
        await act(async () => {
            await vi.advanceTimersByTimeAsync(600);
        });
        expect(h.bar()).toBeNull();
        expect(h.padding()).toBe(0);
        // The keyboard is what makes it raw typing.
        await keyboardUp(h);
        expect(h.bar()).not.toBeNull();
    });

    it('caret: the bar comes with the caret on the terminal, stays while a key holds it, and goes with it', async () => {
        const h = await mount([{ id: 'a', focused: true }], { show: 'caret' });
        expect(h.bar()).toBeNull();
        expect(h.padding()).toBe(0);
        await keyboardUp(h);
        expect(h.bar()).toBeNull();
        const input = engineInput(h, 'a');
        act(() => input.focus());
        expect(h.bar()).not.toBeNull();
        expect(h.padding()).toBe(KEY_BAR_HEIGHT_PX + KEYBOARD_HEIGHT);
        // Android may move focus to a key it was asked not to take: the bar stays under the thumb.
        const esc = h.key('esc');
        await act(async () => {
            esc.focus();
            await vi.advanceTimersByTimeAsync(1);
        });
        expect(h.bar()).not.toBeNull();
        // The caret goes (Hide, a tap on the composer): a task later, so does the bar and its room.
        await act(async () => {
            esc.blur();
            await vi.advanceTimersByTimeAsync(1);
        });
        expect(h.bar()).toBeNull();
        expect(h.padding()).toBe(KEYBOARD_HEIGHT);
        // Android's back gesture: the keyboard goes and the caret stays. No bar either.
        act(() => input.focus());
        expect(h.bar()).not.toBeNull();
        await act(async () => {
            h.win.lowerKeyboard(1);
            await vi.advanceTimersByTimeAsync(PHONE_KEYBOARD_SETTLE_MS);
        });
        expect(document.activeElement).toBe(input);
        expect(h.bar()).toBeNull();
    });

    it('caret: a focus that leaves and comes straight back does not take the bar away', async () => {
        const h = await mount([{ id: 'a', focused: true }], { show: 'caret' });
        // Well after the engine opened: its own-grab window (§N35) has closed, as it has long
        // before anyone is typing.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(ENGINE_AUTOFOCUS_WINDOW_MS + 50);
        });
        await keyboardUp(h);
        const input = engineInput(h, 'a');
        act(() => input.focus());
        const other = document.createElement('input');
        document.body.appendChild(other);
        try {
            await act(async () => {
                other.focus();
                input.focus();
                await vi.advanceTimersByTimeAsync(1);
            });
            expect(h.bar()).not.toBeNull();
        } finally {
            other.remove();
        }
    });

    it('caret: a renderer in a frame holding the caret counts, read on the slow clock (no focusin reaches this document)', async () => {
        const h = await mount([{ id: 'a', focused: true }], { show: 'caret' });
        await keyboardUp(h);
        const frame = document.createElement('iframe');
        h.host('a').appendChild(frame);
        // What a browser does when the caret goes inside a frame: this document's activeElement is
        // the frame, and nothing here hears a focusin.
        const active = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(frame);
        expect(h.bar()).toBeNull();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(600);
        });
        expect(h.bar()).not.toBeNull();
        active.mockRestore();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(600);
        });
        expect(h.bar()).toBeNull();
    });

    it('always (the default): the bar with the caret anywhere, as before', async () => {
        const h = await mount([{ id: 'a', focused: true }]);
        expect(document.activeElement === document.body || document.activeElement === null).toBe(true);
        expect(h.bar()).not.toBeNull();
    });
});
