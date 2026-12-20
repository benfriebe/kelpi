/**
 * C3's gesture machine (docs/MOBILE-PLAN.md §4).
 *
 * Everything here is arithmetic, so everything here is driven with numbers: a fake clock, a fake
 * frame loop and a fake timer, and a host that models the engines' clamp (0 is the live bottom,
 * `cap` is the top of the scrollback). No DOM, no engine, no React - the pane's wiring is
 * `TerminalPane.touch.test.tsx`'s subject and the engine's scroll is `renderer.scroll.test.ts`'s.
 */

import { describe, expect, it } from 'vitest';

import {
    DOUBLE_TAP_MS,
    DOUBLE_TAP_SLOP_PX,
    LONG_PRESS_MS,
    MOMENTUM_MIN_VELOCITY,
    PAN_SLOP_PX,
    PINCH_SLOP_PX,
    TOUCH_SLOP_PX,
    classifyTwoFinger,
    createTouchScroll,
    twoFingerSample,
    type TouchEventLike,
    type TouchPointLike
} from './touch-scroll';

/** The cell the phone tests use everywhere else: 10x20 CSS px. */
const CELL = 20;

function at(y: number, x = 100): TouchPointLike {
    return { clientX: x, clientY: y };
}

/** A one-finger event; `changedTouches` carries the point even when `touches` is empty (the end). */
function one(point: TouchPointLike, { down = true } = {}): TouchEventLike {
    return { touches: down ? [point] : [], changedTouches: [point] };
}

function two(a: TouchPointLike, b: TouchPointLike): TouchEventLike {
    return { touches: [a, b], changedTouches: [a, b] };
}

interface Harness {
    readonly scroller: ReturnType<typeof createTouchScroll>;
    /** Every `scrollLines` delta, in the ENGINE's sign. */
    readonly deltas: number[];
    readonly presses: TouchPointLike[];
    /** #123 - every `reportWheel`, in order: the lines and where the finger was. */
    readonly wheels: { lines: number; point: TouchPointLike }[];
    /** #123 - every tap under mouse reporting, in order. */
    readonly clicks: TouchPointLike[];
    /** Every `onTap`, in order, with its latched mouse mode. */
    readonly taps: { point: TouchPointLike; reporting: boolean }[];
    /** Every `onDoubleTap`, when the harness was built with `doubleTap`. */
    readonly doubles: TouchPointLike[];
    offset(): number;
    /** Advance the clock; run the pending frame if one is due. */
    tick(ms: number): void;
    /** Advance the clock without running a frame - what a finger resting does. */
    wait(ms: number): void;
    /** Fire the long-press timer if it is armed and due. */
    hold(ms: number): void;
    frames(): number;
    /** Turn mouse reporting on or off between (or during) gestures - the latch's subject. */
    report(on: boolean): void;
}

function harness({ cell = CELL, cap = 1_000, offset = 0, reporting = false, doubleTap = false } = {}): Harness {
    let time = 0;
    let viewport = offset;
    let reports = reporting;
    let pendingFrame: ((now: number) => void) | null = null;
    let pendingTimer: { at: number; callback: () => void } | null = null;
    let frameCount = 0;
    const deltas: number[] = [];
    const presses: TouchPointLike[] = [];
    const wheels: { lines: number; point: TouchPointLike }[] = [];
    const clicks: TouchPointLike[] = [];
    const taps: { point: TouchPointLike; reporting: boolean }[] = [];
    const doubles: TouchPointLike[] = [];

    const scroller = createTouchScroll(
        {
            scrollLines: (delta) => {
                deltas.push(delta);
                // The engines' own clamp: 0 is the live bottom, `cap` the top of the scrollback.
                viewport = Math.max(0, Math.min(cap, viewport - delta));
            },
            scrollOffset: () => viewport,
            cellHeight: () => cell,
            onLongPress: (point) => presses.push(point),
            reportsMouse: () => reports,
            reportWheel: (lines, point) => wheels.push({ lines, point }),
            onTap: (point, reporting) => {
                taps.push({ point, reporting });
                if (reporting) clicks.push(point);
            },
            ...(doubleTap ? { onDoubleTap: (point: TouchPointLike) => void doubles.push(point) } : {})
        },
        {
            now: () => time,
            frame: (frame) => {
                pendingFrame = frame;
                return () => {
                    pendingFrame = null;
                };
            },
            timer: (callback, ms) => {
                pendingTimer = { at: time + ms, callback };
                return () => {
                    pendingTimer = null;
                };
            }
        }
    );

    return {
        scroller,
        deltas,
        presses,
        wheels,
        clicks,
        taps,
        doubles,
        offset: () => viewport,
        frames: () => frameCount,
        report(on: boolean): void {
            reports = on;
        },
        wait(ms: number): void {
            time += ms;
        },
        tick(ms: number): void {
            time += ms;
            const frame = pendingFrame;
            pendingFrame = null;
            if (frame !== null) {
                frameCount += 1;
                frame(time);
            }
        },
        hold(ms: number): void {
            time += ms;
            const timer = pendingTimer;
            if (timer !== null && timer.at <= time) {
                pendingTimer = null;
                timer.callback();
            }
        }
    };
}

describe('the touch gesture: a drag scrolls the scrollback', () => {
    it('does nothing inside the touch slop, and does not take the event off the engine', () => {
        const h = harness();
        expect(h.scroller.start(one(at(400)))).toBe(false);
        // 8 px is the slop itself, so it is still a press: a hand that wobbles is not a scroll.
        expect(h.scroller.move(one(at(400 + TOUCH_SLOP_PX)))).toBe(false);
        expect(h.deltas).toEqual([]);
        expect(h.scroller.gesture).toBe('press');
    });

    it('a finger DOWN the glass goes BACK through history, in whole lines, keeping the remainder', () => {
        const h = harness();
        h.scroller.start(one(at(400)));
        // Past the slop on the first move: 12 px is 0 whole lines at a 20 px cell.
        expect(h.scroller.move(one(at(412)))).toBe(true);
        expect(h.deltas).toEqual([]);
        // 24 px accumulated: one line, and the 4 px remainder is KEPT rather than dropped.
        h.scroller.move(one(at(424)));
        expect(h.deltas).toEqual([-1]);
        // 4 + 12 = 16 px: still short of the next line.
        h.scroller.move(one(at(436)));
        expect(h.deltas).toEqual([-1]);
        // 16 + 12 = 28: the second line, and the machine has spent 40 of the 48 px dragged.
        h.scroller.move(one(at(448)));
        expect(h.deltas).toEqual([-1, -1]);
        expect(h.offset()).toBe(2);
    });

    it('and a finger UP the glass comes back toward the live bottom', () => {
        const h = harness({ offset: 10 });
        h.scroller.start(one(at(400)));
        h.scroller.move(one(at(360)));
        // The engine's sign, positive = toward the bottom (`TerminalRenderer.scrollLines`).
        expect(h.deltas).toEqual([2]);
        expect(h.offset()).toBe(8);
    });

    it('scrolls nothing while the engine has no cell to divide by', () => {
        const h = harness({ cell: 0 });
        h.scroller.start(one(at(400)));
        h.scroller.move(one(at(300)));
        expect(h.deltas).toEqual([]);
    });

    it('a second finger ends the gesture: two fingers are the pane s, not this machine s', () => {
        const h = harness();
        h.scroller.start(one(at(400)));
        h.scroller.move(one(at(460)));
        expect(h.deltas).toEqual([-3]);
        expect(h.scroller.move(two(at(460), at(500)))).toBe(false);
        expect(h.scroller.gesture).toBe('none');
        // …and a gesture that STARTS with two contacts never becomes one.
        expect(h.scroller.start(two(at(400), at(500)))).toBe(false);
        expect(h.scroller.move(two(at(460), at(600)))).toBe(false);
        expect(h.deltas).toEqual([-3]);
    });
});

describe('the touch gesture: the flick keeps going', () => {
    /** A flick: five 20 px steps, one every 10 ms - 2 px/ms, an unremarkable thumb. */
    function flick(h: Harness): void {
        h.scroller.start(one(at(400)));
        for (let step = 1; step <= 5; step += 1) {
            h.wait(10);
            h.scroller.move(one(at(400 + step * 20)));
        }
        h.wait(10);
        h.scroller.end(one(at(500), { down: false }));
    }

    it('keeps scrolling after the finger is up, and stops on its own', () => {
        const h = harness();
        flick(h);
        const draggedTo = h.offset();
        expect(draggedTo).toBe(5);
        expect(h.scroller.gesture).toBe('momentum');

        // The tail, one 16 ms frame at a time. It must still be moving after the first few…
        for (let frame = 0; frame < 3; frame += 1) h.tick(16);
        const early = h.offset();
        expect(early).toBeGreaterThan(draggedTo);

        // …and it must STOP, rather than run until something else interrupts it.
        for (let frame = 0; frame < 200 && h.scroller.gesture === 'momentum'; frame += 1) h.tick(16);
        expect(h.scroller.gesture).toBe('none');
        const settled = h.offset();
        expect(settled).toBeGreaterThan(early);
        // A 2 px/ms flick decays with a 325 ms time constant, so the tail is worth about
        // `v * decay / cell` lines: 2 * 325 / 20 = 32. Measured here: the tail carries the
        // viewport well past the 5 lines the drag itself moved, and lands inside that budget.
        expect(settled - draggedTo).toBeGreaterThan(10);
        expect(settled - draggedTo).toBeLessThanOrEqual(33);
        // Nothing keeps ticking once it is over.
        const after = h.frames();
        h.tick(16);
        expect(h.frames()).toBe(after);
    });

    it('a finger that STOPPED before it lifted leaves no momentum', () => {
        const h = harness();
        h.scroller.start(one(at(400)));
        h.wait(10);
        h.scroller.move(one(at(460)));
        // Held still for 200 ms: the velocity window has nothing but the resting samples in it.
        h.wait(200);
        h.scroller.move(one(at(460)));
        h.wait(10);
        expect(h.scroller.end(one(at(460), { down: false }))).toBe(true);
        expect(h.scroller.gesture).toBe('none');
        const settled = h.offset();
        h.tick(16);
        expect(h.offset()).toBe(settled);
    });

    it('stops at the end of the scrollback instead of spending a second of frames on a clamp', () => {
        // Two lines of history, and a flick that would carry forty.
        const h = harness({ cap: 2 });
        flick(h);
        expect(h.offset()).toBe(2);
        let frames = 0;
        while (h.scroller.gesture === 'momentum' && frames < 200) {
            h.tick(16);
            frames += 1;
        }
        expect(h.scroller.gesture).toBe('none');
        expect(h.offset()).toBe(2);
        // The give-away number: a tail that ignored the clamp would run the ~90 frames it takes
        // to decay below MOMENTUM_MIN_VELOCITY from 2 px/ms.
        expect(frames).toBeLessThan(10);
        expect(MOMENTUM_MIN_VELOCITY).toBeLessThan(0.1);
    });

    it('a new contact stops the tail where it is', () => {
        const h = harness();
        flick(h);
        h.tick(16);
        const caught = h.offset();
        h.scroller.start(one(at(300)));
        expect(h.scroller.gesture).toBe('press');
        h.tick(16);
        expect(h.offset()).toBe(caught);
    });
});

/**
 * 2026-12-01, the owner in raw typing mode with the keyboard put away: "after any time you scroll it
 * brings back the keyboard". Measured over CDP touch: the touch a person puts down to stop a flick
 * ended as a TAP, which the engine answered by focusing its textarea. A platform scroll view keeps
 * that touch (see the header, "The touch that stops a fling").
 */
describe('the touch that stops a fling', () => {
    /** The same flick as above: 2 px/ms, then one frame of tail so it is moving when caught. */
    function flickAndTail(h: Harness): void {
        h.scroller.start(one(at(400)));
        for (let step = 1; step <= 5; step += 1) {
            h.wait(10);
            h.scroller.move(one(at(400 + step * 20)));
        }
        h.wait(10);
        h.scroller.end(one(at(500), { down: false }));
        h.tick(16);
        expect(h.scroller.gesture).toBe('momentum');
    }

    it('stops the tail, is consumed from its first event, and lifted without moving is no tap', () => {
        const h = harness();
        flickAndTail(h);
        const caught = h.offset();
        // Consumed from the touchstart: the engine sees none of this contact.
        expect(h.scroller.start(one(at(300)))).toBe(true);
        h.tick(16);
        expect(h.offset()).toBe(caught);
        // A thumb's wobble inside the slop is still the same catch, and still consumed.
        expect(h.scroller.move(one(at(303)))).toBe(true);
        h.wait(80);
        // THE OWNER'S GESTURE: consumed, so the engine's own `touchend` never focuses its textarea.
        expect(h.scroller.end(one(at(303), { down: false }))).toBe(true);
        expect(h.taps).toEqual([]);
        expect(h.clicks).toEqual([]);
        expect(h.scroller.gesture).toBe('none');
        h.tick(16);
        expect(h.offset()).toBe(caught);
    });

    it('is never a long press: held still, the person is reading what they stopped on', () => {
        const h = harness();
        flickAndTail(h);
        h.scroller.start(one(at(300)));
        h.hold(LONG_PRESS_MS + 100);
        expect(h.presses).toEqual([]);
        expect(h.scroller.pressed).toBe(false);
        expect(h.scroller.end(one(at(300), { down: false }))).toBe(true);
        expect(h.taps).toEqual([]);
    });

    it('dragged past the slop, it is a drag like any other and scrolls', () => {
        const h = harness();
        flickAndTail(h);
        const caught = h.offset();
        h.scroller.start(one(at(300)));
        expect(h.scroller.move(one(at(360)))).toBe(true);
        expect(h.offset()).toBe(caught + 3);
        h.wait(200);
        h.scroller.move(one(at(360)));
        h.wait(10);
        expect(h.scroller.end(one(at(360), { down: false }))).toBe(true);
        expect(h.taps).toEqual([]);
    });

    it('is not the first half of a double tap, and the next contact is an ordinary tap', () => {
        const h = harness({ doubleTap: true });
        flickAndTail(h);
        h.scroller.start(one(at(300)));
        h.wait(60);
        h.scroller.end(one(at(300), { down: false }));
        // 100 ms later, on the same spot: inside the double tap's window, and still one tap.
        h.wait(100);
        expect(h.scroller.start(one(at(300)))).toBe(false);
        h.wait(60);
        expect(h.scroller.end(one(at(300), { down: false }))).toBe(false);
        expect(h.doubles).toEqual([]);
        expect(h.taps.map((tap) => tap.point)).toEqual([at(300)]);
    });

    it('over an application that reports the mouse, stops the wheel and reports no click', () => {
        const h = harness({ reporting: true });
        flickAndTail(h);
        const wheels = h.wheels.length;
        expect(wheels).toBeGreaterThan(0);
        expect(h.scroller.start(one(at(300)))).toBe(true);
        h.tick(16);
        h.wait(60);
        expect(h.scroller.end(one(at(300), { down: false }))).toBe(true);
        expect(h.wheels.length).toBe(wheels);
        expect(h.clicks).toEqual([]);
        expect(h.taps).toEqual([]);
    });

    it('a contact after the tail has come to rest is an ordinary tap again', () => {
        const h = harness();
        flickAndTail(h);
        for (let frame = 0; frame < 300 && h.scroller.gesture === 'momentum'; frame += 1) h.tick(16);
        expect(h.scroller.gesture).toBe('none');
        expect(h.scroller.start(one(at(300)))).toBe(false);
        h.wait(60);
        expect(h.scroller.end(one(at(300), { down: false }))).toBe(false);
        expect(h.taps.map((tap) => tap.point)).toEqual([at(300)]);
    });

    it('a cancel or a second finger drops the catch, so a later tap is a tap', () => {
        const h = harness();
        flickAndTail(h);
        h.scroller.start(one(at(300)));
        h.scroller.cancel();
        expect(h.scroller.start(one(at(300)))).toBe(false);
        h.wait(60);
        expect(h.scroller.end(one(at(300), { down: false }))).toBe(false);
        expect(h.taps).toHaveLength(1);

        const pinched = harness();
        flickAndTail(pinched);
        pinched.scroller.start(one(at(300)));
        pinched.scroller.move(two(at(300), at(400)));
        pinched.scroller.end(one(at(300), { down: false }));
        expect(pinched.taps).toEqual([]);
        expect(pinched.scroller.start(one(at(300)))).toBe(false);
        pinched.wait(60);
        expect(pinched.scroller.end(one(at(300), { down: false }))).toBe(false);
        expect(pinched.taps).toHaveLength(1);
    });
});

describe('the touch gesture: the long press', () => {
    it('fires once the contact has stayed put, and the release is the machine s to keep', () => {
        const h = harness();
        h.scroller.start(one(at(400)));
        h.hold(LONG_PRESS_MS);
        expect(h.presses).toEqual([{ clientX: 100, clientY: 400 }]);
        expect(h.scroller.pressed).toBe(true);
        // Consumed, so the engine's own `touchend` never runs: it would focus the textarea (and
        // raise the keyboard) over the word the press just selected.
        expect(h.scroller.end(one(at(400), { down: false }))).toBe(true);
        expect(h.scroller.pressed).toBe(false);
    });

    it('does not fire once the finger has moved, and a plain tap is left to the ENGINE', () => {
        const h = harness();
        h.scroller.start(one(at(400)));
        h.scroller.move(one(at(300)));
        h.hold(LONG_PRESS_MS);
        expect(h.presses).toEqual([]);

        // A tap: down, up, nothing in between, well inside the threshold.
        h.scroller.start(one(at(400)));
        h.wait(60);
        // NOT consumed: that `touchend` is how a phone raises its software keyboard, because the
        // engine's canvas listener focuses the hidden textarea on it.
        expect(h.scroller.end(one(at(400), { down: false }))).toBe(false);
        expect(h.presses).toEqual([]);
    });

    it('a cancel takes the armed press with it', () => {
        const h = harness();
        h.scroller.start(one(at(400)));
        h.scroller.cancel();
        h.hold(LONG_PRESS_MS);
        expect(h.presses).toEqual([]);
        expect(h.scroller.gesture).toBe('none');
    });
});

/**
 * The tap the pane asks the daemon about, to offer a link under it (2026-10-18: "you also can't
 * click a link to open it"). Announced in both modes, and it decides nothing about the event.
 */
describe('the touch gesture: a tap is announced', () => {
    it('at its ORIGIN, and is still left to the engine', () => {
        const h = harness();
        h.scroller.start(one(at(400, 100)));
        h.scroller.move(one(at(400 + TOUCH_SLOP_PX, 100)));
        expect(h.scroller.end(one(at(400 + TOUCH_SLOP_PX, 100), { down: false }))).toBe(false);
        expect(h.taps).toEqual([{ point: { clientX: 100, clientY: 400 }, reporting: false }]);
    });

    it('with the mouse reporting mode at the start of the tap', () => {
        const h = harness({ reporting: true });
        h.scroller.start(one(at(400)));
        h.report(false);
        expect(h.scroller.end(one(at(400), { down: false }))).toBe(true);
        expect(h.clicks).toEqual([{ clientX: 100, clientY: 400 }]);
        expect(h.taps).toEqual([{ point: { clientX: 100, clientY: 400 }, reporting: true }]);
    });

    it('never for a long press, a drag, a cancel or an end with no start', () => {
        const h = harness();
        h.scroller.start(one(at(400)));
        h.hold(LONG_PRESS_MS);
        h.scroller.end(one(at(400), { down: false }));

        h.scroller.start(one(at(400)));
        h.scroller.move(one(at(460)));
        h.scroller.end(one(at(460), { down: false }));

        h.scroller.start(one(at(400)));
        h.scroller.cancel();
        h.scroller.end(one(at(400), { down: false }));

        expect(h.taps).toEqual([]);
    });
});

/**
 * #123 - the same machine over an application that reports the mouse.
 *
 * The owner's report is one sentence: on a Claude Code tab, "scrolling down ... can scroll into
 * the lower part of the TUI and open the menus", which is its task line being clicked. Measured on
 * the base by `phone-touch-mouse-reporting`, a 200 px drag ending on the bottom row of a 50-row
 * grid put this on the wire:
 *
 *     ^[[<0;24;16M  ^[[<32;24;18M ... ^[[<32;24;50M  ^[[<0;24;50m
 *     |- press       |- 12 motion reports             |- release, on the LAST ROW
 *
 * A press with a release is a click. Everything below is the rule that replaced it, in the sign
 * and the units this machine speaks; the bytes those turn into are `mouse.ts`'s subject and the
 * wiring between them is `TerminalPane.touch.test.tsx`'s.
 */
describe('the touch gesture over an application that reports the mouse (#123)', () => {
    it('a drag DOWN the glass is wheel reports at the finger, and never a press or a release', () => {
        const h = harness({ reporting: true });
        h.scroller.start(one(at(400)));
        h.scroller.move(one(at(460, 120)));
        expect(h.scroller.end(one(at(460, 120), { down: false }))).toBe(true);

        // 60 px over a 20 px cell: three lines back through history, which is three wheel-UP
        // detents (the engine's negative sign, the same one `scrollLines` takes).
        expect(h.wheels).toEqual([{ lines: -3, point: { clientX: 120, clientY: 460 } }]);
        expect(h.clicks).toEqual([]);
        // …and NOT the pane's own viewport: the application is painting that screen.
        expect(h.deltas).toEqual([]);
        expect(h.offset()).toBe(0);
    });

    it('a drag UP the glass is the other direction, still with no click', () => {
        const h = harness({ reporting: true });
        h.scroller.start(one(at(460)));
        h.scroller.move(one(at(400)));
        h.scroller.end(one(at(400), { down: false }));
        expect(h.wheels).toEqual([{ lines: 3, point: { clientX: 100, clientY: 400 } }]);
        expect(h.clicks).toEqual([]);
    });

    it('THE OWNER-S GESTURE: a drag that ends deep down the glass reports nothing at its end', () => {
        const h = harness({ reporting: true });
        h.scroller.start(one(at(100)));
        // Down to the bottom rows in four moves, the way a thumb runs out of glass.
        for (const y of [200, 400, 600, 800]) h.scroller.move(one(at(y)));
        h.scroller.end(one(at(800), { down: false }));

        expect(h.wheels.map((wheel) => wheel.lines)).toEqual([-5, -10, -10, -10]);
        // The whole fix, in one assertion: the end of a drag is not a click on the bottom row.
        expect(h.clicks).toEqual([]);
    });

    it('a TAP is the one gesture reported as a click, at the point it started', () => {
        const h = harness({ reporting: true });
        // Consumed from the first event: `preventDefault` on `touchstart` is what suppresses the
        // browser's compatibility mouse events, which would otherwise be reported as a SECOND
        // press and release by the pane's own mouse listeners.
        expect(h.scroller.start(one(at(400)))).toBe(true);
        h.wait(60);
        expect(h.scroller.end(one(at(400), { down: false }))).toBe(true);
        expect(h.clicks).toEqual([{ clientX: 100, clientY: 400 }]);
        expect(h.wheels).toEqual([]);
    });

    it('a wobble inside the slop is still a tap, and the click is at the ORIGIN', () => {
        const h = harness({ reporting: true });
        h.scroller.start(one(at(400, 100)));
        // Inside the slop, but across a cell boundary: a click whose press and release named
        // different cells would read as a one-cell drag rather than a click.
        h.scroller.move(one(at(400 + TOUCH_SLOP_PX, 100)));
        h.scroller.end(one(at(400 + TOUCH_SLOP_PX, 100), { down: false }));
        expect(h.clicks).toEqual([{ clientX: 100, clientY: 400 }]);
    });

    it('a LONG PRESS is C3-s word selection here too, and the application is told nothing', () => {
        const h = harness({ reporting: true });
        // Consumed from the first event, as every reported contact is.
        expect(h.scroller.start(one(at(400)))).toBe(true);
        h.hold(LONG_PRESS_MS);
        // The owner, 2026-10-18: with Claude Code reporting the mouse, handing it the press left
        // a phone with no way to copy anything out of the pane.
        expect(h.presses).toEqual([{ clientX: 100, clientY: 400 }]);
        expect(h.scroller.pressed).toBe(true);
        expect(h.scroller.end(one(at(400), { down: false }))).toBe(true);
        // No press, no release: a slow click is nothing a TUI loses.
        expect(h.clicks).toEqual([]);
        expect(h.wheels).toEqual([]);
        expect(h.taps).toEqual([]);
    });

    it('a long press that then drags is a wheel, still with no click', () => {
        const h = harness({ reporting: true });
        h.scroller.start(one(at(400)));
        h.hold(LONG_PRESS_MS);
        h.scroller.move(one(at(460)));
        h.scroller.end(one(at(460), { down: false }));
        expect(h.wheels).toEqual([{ lines: -3, point: { clientX: 100, clientY: 460 } }]);
        expect(h.clicks).toEqual([]);
    });

    it('the momentum tail reports while it moves and reports NOTHING at rest', () => {
        const h = harness({ reporting: true });
        h.scroller.start(one(at(200)));
        h.tick(16);
        h.scroller.move(one(at(300)));
        h.tick(16);
        h.scroller.move(one(at(400)));
        h.scroller.end(one(at(400), { down: false }));
        expect(h.scroller.gesture).toBe('momentum');

        const duringDrag = h.wheels.length;
        for (let frame = 0; frame < 200 && h.scroller.gesture === 'momentum'; frame += 1) h.tick(16);
        expect(h.scroller.gesture).toBe('none');
        expect(h.wheels.length).toBeGreaterThan(duringDrag);
        // Every report is a wheel; a tail that ended in a release would be the defect again.
        expect(h.clicks).toEqual([]);

        // AT REST: more frames, and nothing more on the wire.
        const settled = h.wheels.length;
        for (let frame = 0; frame < 60; frame += 1) h.tick(16);
        expect(h.wheels.length).toBe(settled);
    });

    it('the tail is not clamped by a scrollback it is not scrolling', () => {
        // An application has no end for a fling to run past, so the reporting tail may only end on
        // its own decay. A host whose viewport CANNOT move (cap 0) would stop C3's tail on its
        // first frame; this one has to keep reporting.
        const h = harness({ reporting: true, cap: 0 });
        h.scroller.start(one(at(200)));
        h.tick(16);
        h.scroller.move(one(at(300)));
        h.tick(16);
        h.scroller.move(one(at(400)));
        h.scroller.end(one(at(400), { down: false }));
        for (let frame = 0; frame < 200 && h.scroller.gesture === 'momentum'; frame += 1) h.tick(16);
        expect(h.wheels.length).toBeGreaterThan(2);
    });

    it('the mode is LATCHED at the gesture-s start, tail included', () => {
        const h = harness({ reporting: true });
        h.scroller.start(one(at(200)));
        h.tick(16);
        h.scroller.move(one(at(300)));
        h.tick(16);
        h.scroller.move(one(at(400)));
        h.scroller.end(one(at(400), { down: false }));
        // The application drops mouse reporting mid-flick. The tail it is already receiving must
        // not turn into a scroll of the pane's own viewport underneath it.
        h.report(false);
        for (let frame = 0; frame < 200 && h.scroller.gesture === 'momentum'; frame += 1) h.tick(16);
        expect(h.deltas).toEqual([]);
        expect(h.offset()).toBe(0);

        // …and the NEXT gesture is in the mode that is live when it starts.
        h.scroller.start(one(at(400)));
        h.scroller.move(one(at(460)));
        h.scroller.end(one(at(460), { down: false }));
        expect(h.deltas).toEqual([-3]);
    });

    it('the reverse latch: a gesture that began with nothing asking stays C3-s', () => {
        const h = harness();
        h.scroller.start(one(at(400)));
        h.report(true);
        h.scroller.move(one(at(460)));
        h.scroller.end(one(at(460), { down: false }));
        // A tail that started as a viewport scroll must not start writing bytes halfway through.
        expect(h.wheels).toEqual([]);
        expect(h.clicks).toEqual([]);
        expect(h.deltas).toEqual([-3]);
    });

    it('a cancel mid-drag strands nothing: no click, no release, no bytes at all', () => {
        const h = harness({ reporting: true });
        h.scroller.start(one(at(400)));
        h.scroller.move(one(at(460)));
        const beforeCancel = h.wheels.length;
        h.scroller.cancel();
        expect(h.clicks).toEqual([]);
        expect(h.wheels).toHaveLength(beforeCancel);
        expect(h.scroller.gesture).toBe('none');
    });

    it('a second finger ends the gesture without a click, and is still taken off the engine', () => {
        const h = harness({ reporting: true });
        h.scroller.start(one(at(400)));
        h.scroller.move(one(at(460)));
        // Consumed, because reporting is on and the engine must not turn the contact into a
        // selection either way - but nothing is sent for it.
        expect(h.scroller.move(two(at(460), at(300)))).toBe(true);
        expect(h.clicks).toEqual([]);
        expect(h.scroller.gesture).toBe('none');
    });
});

describe('#123 - a contact this machine never recognised reports nothing', () => {
    it('a two-finger start followed straight by an end reports no click at a stale origin', () => {
        const h = harness({ reporting: true });
        // A real gesture first, so `originX`/`originY` hold a point from it.
        h.scroller.start(one(at(400)));
        h.scroller.end(one(at(400), { down: false }));
        expect(h.clicks).toEqual([{ clientX: 100, clientY: 400 }]);

        // …then a two-finger contact, which is not a gesture this terminal has. It is still
        // consumed (reporting is on, so the engine must not select either way) and it reports
        // NOTHING - a click at the previous gesture's point would be a click nobody made.
        expect(h.scroller.start(two(at(600), at(700)))).toBe(true);
        expect(h.scroller.end(one(at(600), { down: false }))).toBe(false);
        expect(h.clicks).toEqual([{ clientX: 100, clientY: 400 }]);
    });

    it('an end after a cancel reports nothing either', () => {
        const h = harness({ reporting: true });
        h.scroller.start(one(at(400)));
        h.scroller.cancel();
        expect(h.scroller.end(one(at(400), { down: false }))).toBe(false);
        expect(h.clicks).toEqual([]);
    });
});

/**
 * B3: a double tap selects a word and never pastes. The machine's half is recognising it: the
 * second tap of two, close in time and place, is handed to `onDoubleTap` at the FIRST tap's point
 * and consumed, in both mouse modes, with no click and no tap reported for it.
 */
describe('B3: the double tap', () => {
    function doubleTapHarness({ reporting = false } = {}) {
        let time = 0;
        const clicks: TouchPointLike[] = [];
        const taps: TouchPointLike[] = [];
        const doubles: TouchPointLike[] = [];
        const scroller = createTouchScroll(
            {
                scrollLines: () => undefined,
                scrollOffset: () => 0,
                cellHeight: () => CELL,
                reportsMouse: () => reporting,
                onTap: (point, reporting) => {
                    taps.push(point);
                    if (reporting) clicks.push(point);
                },
                onDoubleTap: (point) => doubles.push(point),
                onLongPress: () => undefined
            },
            { now: () => time, frame: () => () => undefined, timer: () => () => undefined }
        );
        const tapAt = (point: TouchPointLike): boolean => {
            scroller.start(one(point));
            time += 60;
            return scroller.end(one(point, { down: false }));
        };
        return { scroller, clicks, taps, doubles, tapAt, wait: (ms: number) => void (time += ms) };
    }

    it('selects at the first tap, consumes the second, and reports neither a tap nor a click for it', () => {
        const h = doubleTapHarness();
        expect(h.tapAt(at(300, 100))).toBe(false);
        h.wait(120);
        expect(h.tapAt(at(306, 104))).toBe(true);
        expect(h.doubles).toEqual([at(300, 100)]);
        expect(h.taps).toEqual([at(300, 100)]);
    });

    it('is consumed and unreported over an application that reports the mouse too', () => {
        const h = doubleTapHarness({ reporting: true });
        h.tapAt(at(300));
        h.wait(100);
        expect(h.tapAt(at(300))).toBe(true);
        // The first tap was a click when it happened; the second is not one.
        expect(h.clicks).toEqual([at(300)]);
        expect(h.doubles).toEqual([at(300)]);
    });

    it('is two taps when they are too slow, too far apart, or a drag came between', () => {
        const slow = doubleTapHarness();
        slow.tapAt(at(300));
        slow.wait(DOUBLE_TAP_MS);
        slow.tapAt(at(300));
        expect(slow.doubles).toEqual([]);

        const far = doubleTapHarness();
        far.tapAt(at(300));
        far.wait(50);
        far.tapAt(at(300 + DOUBLE_TAP_SLOP_PX + 1));
        expect(far.doubles).toEqual([]);

        const dragged = doubleTapHarness();
        dragged.tapAt(at(300));
        dragged.scroller.start(one(at(300)));
        dragged.scroller.move(one(at(300 + TOUCH_SLOP_PX + 20)));
        dragged.scroller.end(one(at(300 + TOUCH_SLOP_PX + 20), { down: false }));
        dragged.tapAt(at(300));
        expect(dragged.doubles).toEqual([]);
    });

    it('a third tap starts over: a double tap is two taps, not every other one', () => {
        const h = doubleTapHarness();
        h.tapAt(at(300));
        h.wait(50);
        h.tapAt(at(300));
        h.wait(50);
        expect(h.tapAt(at(300))).toBe(false);
        expect(h.doubles).toHaveLength(1);
    });
});

describe('B3: two fingers, a pinch or a pan', () => {
    const start = twoFingerSample(at(400, 100), at(400, 200));

    it('measures the distance between the fingers and their midpoint', () => {
        expect(start).toEqual({ distance: 100, x: 150, y: 400 });
    });

    it('is a pinch once the distance changes by the pinch slop, whether or not a pan is possible', () => {
        const spread = twoFingerSample(at(400, 100 - PINCH_SLOP_PX / 2), at(400, 200 + PINCH_SLOP_PX / 2));
        expect(classifyTwoFinger(start, spread, false)).toBe('pinch');
        expect(classifyTwoFinger(start, spread, true)).toBe('pinch');
        const squeeze = twoFingerSample(at(400, 120), at(400, 180));
        expect(classifyTwoFinger(start, squeeze, true)).toBe('pinch');
    });

    it('is a pan when both fingers move together, only where there is something to pan', () => {
        const moved = twoFingerSample(at(400 - PAN_SLOP_PX, 100), at(400 - PAN_SLOP_PX, 200));
        expect(classifyTwoFinger(start, moved, true)).toBe('pan');
        expect(classifyTwoFinger(start, moved, false)).toBe('undecided');
    });

    it('is undecided while neither has moved far enough', () => {
        const wobble = twoFingerSample(at(405, 98), at(396, 206));
        expect(classifyTwoFinger(start, wobble, true)).toBe('undecided');
    });
});
