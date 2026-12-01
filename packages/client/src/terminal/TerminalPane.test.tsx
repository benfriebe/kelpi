import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useLayoutEffect, useRef, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    DEFAULT_RESIZE_DEBOUNCE_MS,
    RESIZE_MAX_WAIT_MS,
    TERMINAL_EDGE_PADDING,
    TERMINAL_EDGE_PADDING_TOP,
    TERMINAL_START_ATTEMPTS,
    TERMINAL_START_RETRY_MS,
    TerminalPane,
    measureGeometry,
    shouldGrabFocus
} from './TerminalPane';
import { PhoneKeyBar } from './PhoneKeyBar';
import { restartUI } from '../app/reload';
import { registerModal } from '../chrome/modal-presence';
import { TERMINAL_FONT_WAIT_MS, resetTerminalFontsForTests } from './fonts';
import { paneHandle, type TerminalLinkCommands } from './pane-registry';
import type { TerminalHistoryAt } from '../connection';
import { lastSelection, recordSelection, resetSelectionBufferForTests } from './selection-buffer';
import {
    createFakePhoneWindow,
    createFakePtyApi,
    createFakeRendererFactory,
    installFakeResizeObserver,
    type FakePaneStream,
    type FakeRenderer,
    type FakePhoneWindow
} from './testing';

/**
 * jsdom has no canvas, so no engine can `open()` here (verified: ghostty-web throws
 * "Failed to get 2D rendering context"; ../kelpi-docs/research/ghostty-web-spike.md). Every component
 * test therefore injects the fake renderer behind the adapter interface — the seam exists for
 * exactly this reason.
 */

// The placeholder's Restart UI reloads the page; jsdom's `Location` is unforgeable, so the
// seam is replaced (the same one `app/file-menu.test.ts` replaces).
vi.mock('../app/reload', () => ({ restartUI: vi.fn() }));

/** jsdom reports 0×0 for everything; the pane takes its box through this seam. */
function box(width: number, height: number): (element: HTMLElement) => { width: number; height: number } {
    return () => ({ width, height });
}

let observers: ReturnType<typeof installFakeResizeObserver>;

beforeEach(() => {
    vi.useFakeTimers();
    observers = installFakeResizeObserver();
});

afterEach(() => {
    cleanup();
    observers.restore();
    vi.useRealTimers();
    // Console spies are per-test: several of the retry cases assert exact call counts, and a
    // spy left installed by an earlier test would carry its calls into the next one.
    vi.restoreAllMocks();
});

/** Flush the renderer's `open()` promise continuation (a real microtask, not a timer). */
async function settle(): Promise<void> {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
}

/** Run one retry backoff to completion, then let the new engine's `open()` settle (run-F N1). */
async function runBackoff(): Promise<void> {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(TERMINAL_START_RETRY_MS * 2 ** TERMINAL_START_ATTEMPTS);
        await Promise.resolve();
        await Promise.resolve();
    });
}

/** Burn the whole start budget: every attempt fails and the pane lands on the placeholder. */
async function exhaustStartAttempts(): Promise<void> {
    await settle();
    for (let index = 1; index < TERMINAL_START_ATTEMPTS; index += 1) await runBackoff();
}

describe('TerminalPane — replay before live', () => {
    it('paints the daemon replay snapshot first, then live bytes', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();

        const stream = pty.last();
        stream.replay('SNAPSHOT');
        stream.output('live-1');
        stream.output('live-2');

        expect(renderers.last().writes).toEqual(['SNAPSHOT', 'live-1', 'live-2']);
    });

    it('holds output that races ahead of the replay', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();

        const stream = pty.last();
        stream.output('early');
        expect(renderers.last().writes).toEqual([]);

        stream.replay('SNAPSHOT');
        expect(renderers.last().writes).toEqual(['SNAPSHOT', 'early']);
    });

    it('resets before the re-seeded replay a resync announces', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();

        const stream = pty.last();
        stream.replay('FIRST');
        stream.output('output');
        stream.resync('flow-control');
        stream.replay('SECOND');

        const renderer = renderers.last();
        // One per replay: the re-seed supersedes a live screen, and the first one cannot
        // assume the engine it was handed is blank (see `ingest.ts`).
        expect(renderer.resets).toBe(2);
        expect(renderer.writes).toEqual(['FIRST', 'output', 'SECOND']);
    });

    it('queues replay bytes written before the engine finished loading', async () => {
        const renderers = createFakeRendererFactory({ deferOpen: true });
        const pty = createFakePtyApi();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );

        // The adapter owns the queue; the pane must not gate the stream on `open()`.
        const stream = pty.last();
        stream.replay('SNAPSHOT');
        stream.output('live');
        renderers.last().settleOpen();
        await settle();

        expect(renderers.last().writes).toEqual(['SNAPSHOT', 'live']);
    });
});

describe('TerminalPane — mount ordering', () => {
    /**
     * The reattach-duplication bug in one assertion.
     *
     * The engines take their grid at construction and default to 80×24. If the pane attaches
     * at its measured 120 columns but leaves the engine at 80, the daemon's replay —
     * serialized for 120 columns — is PARSED at 80, wraps, and is then reflowed by the first
     * resize: the stacked half-width prompt copies a re-attach used to paint. The engine must
     * therefore hold the measured grid before a single replay byte reaches it.
     */
    it('sizes the engine to the measured grid before the stream can replay', async () => {
        const renderers = createFakeRendererFactory({ cell: { width: 10, height: 20 } });
        const pty = createFakePtyApi();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(1200, 480)}
            />
        );

        const renderer = renderers.last();
        // Sized at mount, synchronously — before `subscribe`, therefore before any replay.
        expect(renderer.cols).toBe(120);
        expect(renderer.rows).toBe(24);
        expect(pty.streams.length).toBe(1);
        expect(pty.last().subscription.cols).toBe(120);

        await settle();
        pty.last().replay('SNAPSHOT');
        expect(renderer.writes).toEqual(['SNAPSHOT']);
        // Nothing re-wrapped the replay afterwards.
        expect(renderer.resizes.filter((size) => size.cols !== 120)).toEqual([]);
    });

    it('attaches at the same grid it hands the engine', async () => {
        const renderers = createFakeRendererFactory({ cell: { width: 8, height: 17 } });
        const pty = createFakePtyApi();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(1354, 810)}
            />
        );
        await settle();

        const renderer = renderers.last();
        const subscription = pty.last().subscription;
        // One grid, three places: the engine, the attach, and therefore the daemon's snapshot.
        expect({ cols: renderer.cols, rows: renderer.rows }).toEqual({
            cols: subscription.cols,
            rows: subscription.rows
        });
        expect(subscription.cols).toBe(169);
        expect(subscription.rows).toBe(47);
    });
});

describe('TerminalPane — resize', () => {
    it('attaches with the measured geometry', async () => {
        const renderers = createFakeRendererFactory({ cell: { width: 10, height: 20 } });
        const pty = createFakePtyApi();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();

        expect(pty.last().subscription.cols).toBe(80);
        expect(pty.last().subscription.rows).toBe(24);
    });

    it('publishes live geometry while a resize gesture keeps going', async () => {
        // run-B L5: a divider drag fires a ResizeObserver callback per frame, and a pure
        // trailing debounce pushed its timer out on every one — so the engine, the PTY and the
        // grid's `cols × rows` overlay all kept the PRE-DRAG numbers until the mouse stopped.
        // The debounce now has a ceiling, so a gesture longer than it republishes as it runs.
        const renderers = createFakeRendererFactory({ cell: { width: 10, height: 20 } });
        const pty = createFakePtyApi();
        const dimensions: { cols: number; rows: number }[] = [];
        let width = 800;

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={() => ({ width, height: 480 })}
                onDimensionsChange={(_, geometry) => dimensions.push(geometry)}
            />
        );
        await settle();
        act(() => vi.advanceTimersByTime(RESIZE_MAX_WAIT_MS)); // mount-time size sync
        const stream = pty.last();
        const before = stream.resizes.length;
        dimensions.length = 0;

        // 20 frames, 25 ms apart: a 500 ms drag that never pauses long enough to settle.
        for (let frame = 1; frame <= 20; frame++) {
            width = 800 - frame * 10;
            act(() => observers.trigger());
            act(() => vi.advanceTimersByTime(25));
        }

        expect(dimensions.length).toBeGreaterThan(1);
        expect(stream.resizes.length).toBeGreaterThan(before);
        // …and what it publishes is the CURRENT size, not the one the gesture started from.
        expect(dimensions.at(-1)).toEqual({ cols: 60, rows: 24 });
    });

    it('debounces a resize storm into one cols/rows update', async () => {
        const renderers = createFakeRendererFactory({ cell: { width: 10, height: 20 } });
        const pty = createFakePtyApi();
        const dimensions: { cols: number; rows: number }[] = [];
        let width = 800;

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={() => ({ width, height: 480 })}
                onDimensionsChange={(_, geometry) => dimensions.push(geometry)}
            />
        );
        await settle();
        act(() => vi.advanceTimersByTime(DEFAULT_RESIZE_DEBOUNCE_MS)); // mount-time size sync

        const stream = pty.last();
        const before = stream.resizes.length;

        // Four frames inside one ceiling window (4 × 20 ms < RESIZE_MAX_WAIT_MS): a burst,
        // not a gesture, so nothing is published until it settles.
        for (const next of [790, 700, 640, 600]) {
            width = next;
            act(() => observers.trigger());
            act(() => vi.advanceTimersByTime(20));
        }
        expect(stream.resizes.length).toBe(before); // still coalescing

        act(() => vi.advanceTimersByTime(DEFAULT_RESIZE_DEBOUNCE_MS));

        expect(stream.resizes.slice(before)).toEqual([{ cols: 60, rows: 24 }]);
        expect(renderers.last().resizes.at(-1)).toEqual({ cols: 60, rows: 24 });
        expect(dimensions.at(-1)).toEqual({ cols: 60, rows: 24 });
    });

    it('never sends a zero-size measurement to the daemon', async () => {
        const renderers = createFakeRendererFactory({ cell: { width: 10, height: 20 } });
        const pty = createFakePtyApi();
        let width = 800;

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={() => ({ width, height: 480 })}
            />
        );
        await settle();

        const stream = pty.last();
        const before = stream.resizes.length;
        width = 0; // transient re-parenting pass
        act(() => observers.trigger());
        act(() => vi.advanceTimersByTime(DEFAULT_RESIZE_DEBOUNCE_MS * 2));

        expect(stream.resizes.length).toBe(before);
    });

    it('stays idle while hidden and re-measures when it becomes visible again', async () => {
        const renderers = createFakeRendererFactory({ cell: { width: 10, height: 20 } });
        const pty = createFakePtyApi();
        let width = 800;

        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={() => ({ width, height: 480 })}
            />
        );
        await settle();

        const stream = pty.last();
        const renderer = renderers.last();
        const before = stream.resizes.length;
        const repaintsBefore = renderer.repaints;

        view.rerender(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible={false}
                createRenderer={renderers.factory}
                measure={() => ({ width, height: 480 })}
            />
        );
        width = 400; // the grid re-laid out while this pane was off screen
        act(() => observers.trigger());
        act(() => vi.advanceTimersByTime(DEFAULT_RESIZE_DEBOUNCE_MS * 2));

        // Hidden: no measuring, no resize traffic — and the renderer is still alive.
        expect(stream.resizes.length).toBe(before);
        expect(renderer.disposed).toBe(false);
        expect(stream.unsubscribed).toBe(false);

        view.rerender(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={() => ({ width, height: 480 })}
            />
        );
        act(() => vi.advanceTimersByTime(1));

        expect(stream.resizes.at(-1)).toEqual({ cols: 40, rows: 24 });
        expect(renderer.repaints).toBeGreaterThan(repaintsBefore);
    });
});

describe('TerminalPane — row height adjustment', () => {
    function pane(
        renderers: ReturnType<typeof createFakeRendererFactory>,
        pty: ReturnType<typeof createFakePtyApi>,
        cellHeightAdjust: { unit: 'px' | 'percent'; value: number } | undefined
    ): React.ReactElement {
        return (
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
                {...(cellHeightAdjust === undefined ? {} : { cellHeightAdjust })}
            />
        );
    }

    it('applies row height changes and removal without replacing the renderer', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();
        const view = render(pane(renderers, pty, { unit: 'px', value: 6 }));
        await settle();
        expect(renderers.instances).toHaveLength(1);
        expect(renderers.last().options?.cellHeightAdjust).toBe(6);

        // A fresh object with the same values, as every settings snapshot builds one.
        view.rerender(pane(renderers, pty, { unit: 'px', value: 6 }));
        await settle();
        expect(renderers.instances).toHaveLength(1);

        view.rerender(pane(renderers, pty, { unit: 'px', value: 8 }));
        await settle();
        expect(renderers.instances).toHaveLength(1);
        expect(renderers.last().remeasures.at(-1)).toBe(8);

        view.rerender(pane(renderers, pty, undefined));
        await settle();
        expect(renderers.instances).toHaveLength(1);
        expect(renderers.last().remeasures.at(-1)).toBe(0);
    });

    it('turns a percentage into pixels of the measured row, and passes nothing it was not given', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();
        render(pane(renderers, pty, { unit: 'percent', value: 50 }));
        await settle();
        // jsdom has no 2D context, so the row is the font-derived fallback (13px font: 18px).
        expect(renderers.last().options?.cellHeightAdjust).toBe(9);

        cleanup();
        const plain = createFakeRendererFactory();
        render(pane(plain, pty, undefined));
        await settle();
        expect(plain.last().options?.cellHeightAdjust).toBe(0);
    });

    describe('when the bundled font arrives after the pane opened', () => {
        // One pending load per font weight; `finishLoad` lets them all go.
        const loads: (() => void)[] = [];
        const finishLoad = (): void => {
            for (const release of loads.splice(0)) release();
        };

        beforeEach(() => {
            resetTerminalFontsForTests();
            loads.length = 0;
            // A FontFaceSet whose loads stay pending until the test lets them go.
            Object.defineProperty(document, 'fonts', {
                configurable: true,
                value: {
                    load: () =>
                        new Promise<unknown[]>((resolve) => {
                            loads.push(() => resolve([]));
                        }),
                    ready: Promise.resolve()
                }
            });
        });

        afterEach(() => {
            Reflect.deleteProperty(document, 'fonts');
            resetTerminalFontsForTests();
        });

        async function openOnFallbackFont(
            renderers: ReturnType<typeof createFakeRendererFactory>,
            cellHeightAdjust: { unit: 'px' | 'percent'; value: number } | undefined
        ): Promise<void> {
            render(pane(renderers, createFakePtyApi(), cellHeightAdjust));
            // The pane waits for the font, gives up after the bounded wait, and opens anyway.
            await act(async () => {
                await vi.advanceTimersByTimeAsync(TERMINAL_FONT_WAIT_MS);
            });
            await settle();
            expect(renderers.instances).toHaveLength(1);
        }

        it('resolves the row height again against the real font, not the fallback it opened on', async () => {
            const renderers = createFakeRendererFactory();
            let ascent = 8;
            const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
                measureText: () => ({ width: 8, actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: 2 })
            } as unknown as CanvasRenderingContext2D);
            try {
                await openOnFallbackFont(renderers, { unit: 'percent', value: 50 });
                expect(renderers.last().options?.cellHeightAdjust).toBe(6);
                expect(renderers.last().remeasures).toEqual([]);

                ascent = 12;
                await act(async () => {
                    finishLoad();
                    await Promise.resolve();
                    await Promise.resolve();
                });
                expect(renderers.last().remeasures).toEqual([8]);
            } finally {
                canvas.mockRestore();
            }
        });

        it('leaves the row height alone when none was configured', async () => {
            const renderers = createFakeRendererFactory();
            await openOnFallbackFont(renderers, undefined);
            await act(async () => {
                finishLoad();
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(renderers.last().remeasures).toEqual([undefined]);
        });
    });
});

describe('TerminalPane: display scale', () => {
    // jsdom has no `matchMedia`, so the watcher's window `resize` check is what sees the move.
    function moveToScale(scale: number): void {
        vi.stubGlobal('devicePixelRatio', scale);
        act(() => {
            window.dispatchEvent(new Event('resize'));
        });
    }

    function pane(
        renderers: ReturnType<typeof createFakeRendererFactory>,
        pty: ReturnType<typeof createFakePtyApi>,
        cellHeightAdjust?: { unit: 'px' | 'percent'; value: number }
    ): React.ReactElement {
        return (
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
                {...(cellHeightAdjust === undefined ? {} : { cellHeightAdjust })}
            />
        );
    }

    beforeEach(() => {
        vi.stubGlobal('devicePixelRatio', 1);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('hands the new scale to the engine and leaves the grid alone', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();
        render(pane(renderers, pty));
        await settle();
        const resizes = pty.last().resizes.length;
        // The font-ready hook re-measures once at mount; the move must add nothing to that.
        const remeasures = renderers.last().remeasures.length;

        // The external monitor is unplugged: the window lands on the 2x panel.
        moveToScale(2);
        expect(renderers.instances).toHaveLength(1);
        expect(renderers.last().devicePixelRatios).toEqual([2]);
        expect(renderers.last().remeasures).toHaveLength(remeasures);
        expect(pty.last().resizes).toHaveLength(resizes);

        // A resize that keeps the scale is not a move.
        moveToScale(2);
        expect(renderers.last().devicePixelRatios).toEqual([2]);
        moveToScale(1);
        expect(renderers.last().devicePixelRatios).toEqual([2, 1]);
    });

    it('resolves a row height in device pixels again at the new scale', async () => {
        const renderers = createFakeRendererFactory();
        render(pane(renderers, createFakePtyApi(), { unit: 'px', value: 4 }));
        await settle();
        expect(renderers.last().options?.cellHeightAdjust).toBe(4);
        const remeasures = renderers.last().remeasures.length;

        // Four device pixels are four CSS pixels at 1x and two at 2x.
        moveToScale(2);
        expect(renderers.last().devicePixelRatios).toEqual([2]);
        expect(renderers.last().remeasures.slice(remeasures)).toEqual([2]);
    });

    it('leaves a percentage row height alone, since it is already CSS pixels', async () => {
        const renderers = createFakeRendererFactory();
        render(pane(renderers, createFakePtyApi(), { unit: 'percent', value: 50 }));
        await settle();
        const remeasures = renderers.last().remeasures.length;

        moveToScale(2);
        expect(renderers.last().devicePixelRatios).toEqual([2]);
        expect(renderers.last().remeasures).toHaveLength(remeasures);
    });

    it('stops watching the display when the last pane goes away', async () => {
        // Asserted on the watcher itself, not on the renderer: an unmounted pane's renderer ref is
        // already null, so a listener left subscribed would record nothing there either.
        // Only the resolution queries count: the form-factor hook watches its own pointer query.
        const armed = new Set<() => void>();
        vi.stubGlobal('matchMedia', (media: string) => {
            const ours = media.startsWith('(resolution:');
            return {
                media,
                matches: !ours,
                addEventListener: (_type: string, listener: () => void) => {
                    if (ours) armed.add(listener);
                },
                removeEventListener: (_type: string, listener: () => void) => {
                    if (ours) armed.delete(listener);
                }
            };
        });
        const renderers = createFakeRendererFactory();
        render(pane(renderers, createFakePtyApi()));
        await settle();
        expect(armed.size).toBe(1);

        cleanup();
        expect(armed.size).toBe(0);
    });
});

describe('TerminalPane — input and focus', () => {
    it('forwards engine output upstream as pane input', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();

        renderers.last().emitData('ls -la\r');
        renderers.last().emitData('');

        expect(pty.last().input).toEqual(['ls -la\r', '']);
    });

    it('focuses the engine when focused, blurs it when not, and asks for focus on click', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();
        const requested: string[] = [];

        const props = {
            paneID: 'pane-1',
            ptyApi: pty,
            visible: true,
            createRenderer: renderers.factory,
            measure: box(800, 480),
            onFocusRequest: (id: string) => requested.push(id)
        };

        const view = render(<TerminalPane {...props} focused={false} />);
        await settle();
        const renderer = renderers.last();
        expect(renderer.focusCount).toBe(0);

        view.rerender(<TerminalPane {...props} focused />);
        expect(renderer.focusCount).toBe(1);

        view.rerender(<TerminalPane {...props} focused={false} />);
        expect(renderer.blurCount).toBeGreaterThan(0);

        fireEvent.mouseDown(view.container.querySelector('[data-pane-id="pane-1"]') as HTMLElement);
        expect(requested).toEqual(['pane-1']);
    });

    /**
     * N15 — the caret comes back when the WINDOW does.
     *
     * A window rebuilt after a close (the Dock reopen) renders a live grid with nothing holding
     * the caret, and the focus effect cannot help: none of `focused`, `visible` or the engine's
     * status changes when the OS hands the window back, so the pane stays keyboard-dead — and
     * clicking it does not help either, because it is already the focused pane and nothing
     * re-renders. The window's own `focus` event is the signal that does arrive.
     */
    it('re-grabs the caret when the window takes focus (N15)', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();
        const renderer = renderers.last();
        const before = renderer.focusCount;

        fireEvent.focus(window);

        expect(renderer.focusCount).toBe(before + 1);
    });

    it.each(['focus', 'visibilitychange'] as const)(
        'keeps a modal iframe-to-search transition out of terminal %s resync',
        async (event) => {
            const renderers = createFakeRendererFactory();
            render(
                <TerminalPane paneID="pane-1" ptyApi={createFakePtyApi()} focused visible
                    createRenderer={renderers.factory} measure={box(800, 480)} />
            );
            await settle();
            await act(async () => { await vi.advanceTimersByTimeAsync(1); });
            const renderer = renderers.last();
            const area = document.createElement('textarea');
            renderer.opened!.appendChild(area);
            const dialog = document.createElement('div');
            dialog.setAttribute('role', 'dialog');
            const frame = document.createElement('iframe');
            const search = document.createElement('input');
            dialog.append(frame, search);
            document.body.append(dialog);
            const release = registerModal();
            // Real ghostty focus first claims its textarea, then repeats on a zero-delay timer.
            // The browser reports parent-window focus before its iframe-to-input move finishes.
            const focus = vi.spyOn(renderer, 'focus').mockImplementation(() => {
                area.focus();
                setTimeout(() => area.focus(), 0);
            });
            try {
                frame.focus();
                const repaints = renderer.repaints;
                fireEvent(event === 'focus' ? window : document, new Event(event));
                search.focus(); // Complete the browser's pending pointer-driven focus move.
                await act(async () => { await vi.advanceTimersByTimeAsync(0); });
                expect(document.activeElement).toBe(search);
                expect(focus).not.toHaveBeenCalled();
                expect(renderer.repaints).toBe(repaints + 1);

                release();
                dialog.remove();
                fireEvent.focus(window);
                expect(focus).toHaveBeenCalledTimes(1);
                expect(document.activeElement).toBe(area);
            } finally {
                release();
                dialog.remove();
                area.remove();
            }
        }
    );

    it('leaves the caret alone on window focus when a chrome field holds it', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();
        const renderer = renderers.last();
        const before = renderer.focusCount;

        // A sidebar rename or the palette field, mid-type when the window came back.
        const input = document.createElement('input');
        document.body.appendChild(input);
        input.focus();
        fireEvent.focus(window);
        expect(renderer.focusCount).toBe(before);

        input.remove();
    });

    it('does not re-grab the caret for a pane that is not the focused one', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();

        fireEvent.focus(window);

        expect(renderers.last().focusCount).toBe(0);
    });

    /**
     * §N20 — the CURSOR's focus, which is a different question from the caret's.
     *
     * libghostty draws a focused surface's cursor as the terminal asked for it (blinking, if it
     * asked) and every other surface's as a steady hollow block, and `ghostty_surface_set_focus`
     * is the only input to that decision. The port had no equivalent call at all, so every pane
     * on screen blinked a filled block — the owner's report.
     */
    it('tells the engine which surface is focused, and follows the pane (§N20)', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();
        const props = {
            paneID: 'pane-1',
            ptyApi: pty,
            visible: true,
            createRenderer: renderers.factory,
            measure: box(800, 480)
        };

        const view = render(<TerminalPane {...props} focused={false} />);
        await settle();
        const renderer = renderers.last();
        expect(renderer.surfaceFocuses.at(-1)).toBe(false);
        expect(view.container.querySelector('[data-pane-id="pane-1"]')?.getAttribute('data-terminal-cursor-focus')).toBe('false');

        view.rerender(<TerminalPane {...props} focused />);
        expect(renderer.surfaceFocuses.at(-1)).toBe(true);
        expect(view.container.querySelector('[data-pane-id="pane-1"]')?.getAttribute('data-terminal-cursor-focus')).toBe('true');

        // A pane parked off-screen (another workspace) is nobody's focused surface.
        view.rerender(<TerminalPane {...props} focused visible={false} />);
        expect(renderer.surfaceFocuses.at(-1)).toBe(false);
    });

    /**
     * `copy-on-select`. The renderer is told before its engine opens, so the first selection a
     * user makes in a pane whose setting is off is already kept off the clipboard, and a Settings
     * toggle reaches a pane that is already live. Omitted means on.
     */
    it('tells the renderer whether a selection copies itself, from creation on', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();
        const props = {
            paneID: 'pane-1',
            ptyApi: pty,
            focused: true,
            visible: true,
            createRenderer: renderers.factory,
            measure: box(800, 480)
        };

        const view = render(<TerminalPane {...props} copyOnSelect={false} />);
        await settle();
        const renderer = renderers.last();
        expect(renderer.copyOnSelects[0]).toBe(false);
        expect(renderer.copyOnSelects.at(-1)).toBe(false);

        view.rerender(<TerminalPane {...props} copyOnSelect />);
        expect(renderer.copyOnSelects.at(-1)).toBe(true);

        view.rerender(<TerminalPane {...props} />);
        expect(renderer.copyOnSelects.at(-1)).toBe(true);

        const fresh = render(<TerminalPane {...props} paneID="pane-2" />);
        await settle();
        expect(renderers.last().copyOnSelects.length).toBeGreaterThan(0);
        expect(renderers.last().copyOnSelects.every((enabled) => enabled)).toBe(true);
        fresh.unmount();
    });

    /**
     * §N20 — and the WINDOW is half the answer.
     *
     * AppKit does not resign a view's first-responder status when its window stops being key,
     * so ghostty computes surface focus as `window.isKeyWindow && … && isFirstResponder`
     * (`BaseTerminalController.syncFocusToSurfaceTree`): a Kelpi window in the background has no
     * blinking cursor anywhere in it. Nothing about `focused`, `visible` or the engine's status
     * changes when the OS takes the window away, so the window's own event is the only signal.
     */
    it('unfocuses the cursor when the WINDOW loses focus, and restores it (§N20)', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();
        const renderer = renderers.last();
        expect(renderer.surfaceFocuses.at(-1)).toBe(true);

        fireEvent.blur(window);
        expect(renderer.surfaceFocuses.at(-1)).toBe(false);

        fireEvent.focus(window);
        expect(renderer.surfaceFocuses.at(-1)).toBe(true);
    });

    /**
     * Issue #174 - and ghostty's THIRD term, `isFirstResponder`, which the port left out.
     *
     * A sidebar rename, the command palette or the pane search bar taking the caret means the
     * keystrokes are not this surface's, so the Swift app draws a hollow cursor. Kelpi used to
     * keep the blinking one (and a full-strength ring) throughout, which is the misleading
     * indicator the report is about.
     */
    it('hollows the cursor while a CHROME text field holds the caret (#174)', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();
        const renderer = renderers.last();
        expect(renderer.surfaceFocuses.at(-1)).toBe(true);

        const rename = document.createElement('input');
        document.body.append(rename);
        try {
            act(() => {
                rename.focus();
            });
            expect(renderer.surfaceFocuses.at(-1)).toBe(false);

            // The rename ends; the pane is still the focused one, so the cursor comes back.
            act(() => {
                rename.blur();
            });
            // `focusout` lands with the caret already dropped to `<body>`; the answer is taken
            // one task later so a move between two chrome fields does not flash it back.
            act(() => {
                vi.advanceTimersByTime(1);
            });
            expect(renderer.surfaceFocuses.at(-1)).toBe(true);
        } finally {
            rename.remove();
        }
    });

    it('reports process exit, bell and title to the host', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();
        const exits: (number | null)[] = [];
        const bells: string[] = [];
        const titles: string[] = [];

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
                onExit={(_, code) => exits.push(code)}
                onBell={(id) => bells.push(id)}
                onTitleChange={(_, title) => titles.push(title)}
            />
        );
        await settle();

        pty.last().exit(0, undefined);
        renderers.last().emitBell();
        renderers.last().emitTitle('~/src — zsh');

        expect(exits).toEqual([0]);
        expect(bells).toEqual(['pane-1']);
        expect(titles).toEqual(['~/src — zsh']);
    });

    it('surfaces an engine that cannot start, and detaches rather than feeding a dead pane', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const renderers = createFakeRendererFactory({ failOpen: true });
        const pty = createFakePtyApi();

        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await exhaustStartAttempts();

        const host = view.container.querySelector('[data-pane-id="pane-1"]') as HTMLElement;
        expect(host.dataset['terminalStatus']).toBe('error');
        // Detach, not kill: `unsubscribe` sends `detach-pane`, exactly as a mount-policy
        // eviction does, so the PTY and its scrollback stay alive daemon-side and Retry
        // re-attaches to the same session. Before the retry work this pane stayed attached
        // forever with nothing to paint into.
        expect(pty.last().unsubscribed).toBe(true);
        expect(pty.streams).toHaveLength(TERMINAL_START_ATTEMPTS);
    });
});

/**
 * run-F N1 — "terminal renderer failed to start", and the pane never recovering.
 *
 * ghostty-web 0.4 shares one WASM instance across every terminal in the tab, so a pane that
 * starts while another engine is still instantiating can have its first write land outside the
 * heap it was measured against (`RangeError: offset is out of bounds`, thrown from inside
 * `Uint8Array.set`). Two occurrences in four full audit runs — and one rejected `open()` was
 * terminal: the placeholder stayed until the pane was closed.
 *
 * The failure is a race, so the same pane on a FRESH engine comes straight up. These tests are
 * that claim, with the failure injected instead of waited for.
 */
describe('TerminalPane — renderer start retry (run-F N1)', () => {
    it('rebuilds on a fresh engine when the first start fails, and never shows the placeholder', async () => {
        const renderers = createFakeRendererFactory({ failOpensBefore: 1 });
        const pty = createFakePtyApi();

        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();

        const host = view.container.querySelector('[data-pane-id="pane-1"]') as HTMLElement;
        // Not 'error': the pane is between engines, which is a hiccup, not a dead pane.
        expect(host.dataset['terminalStatus']).toBe('loading');

        await runBackoff();

        expect(renderers.instances).toHaveLength(2);
        expect(renderers.instances[0]?.disposed).toBe(true);
        expect(host.dataset['terminalStatus']).toBe('live');
        expect(host.dataset['terminalAttempts']).toBe('2');
        // A fresh engine means a fresh attach: the daemon replays the screen onto it.
        expect(pty.streams).toHaveLength(2);
        expect(pty.streams[0]?.unsubscribed).toBe(true);
        expect(pty.last().unsubscribed).toBe(false);
    });

    it('keeps the console clean when it recovers — a retried start is not a renderer error', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const renderers = createFakeRendererFactory({ failOpensBefore: 1 });
        const pty = createFakePtyApi();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();
        await runBackoff();

        // The audit's closing step counts every renderer console error AND warning; a pane that
        // healed itself must not read as a defect there.
        expect(error).not.toHaveBeenCalled();
        expect(info).toHaveBeenCalledTimes(1);
        error.mockRestore();
        info.mockRestore();
    });

    it('gives up after the attempt budget and says why, once', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const renderers = createFakeRendererFactory({ failOpensBefore: 99 });
        const pty = createFakePtyApi();

        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await exhaustStartAttempts();

        const host = view.container.querySelector('[data-pane-id="pane-1"]') as HTMLElement;
        expect(renderers.instances).toHaveLength(TERMINAL_START_ATTEMPTS);
        expect(host.dataset['terminalStatus']).toBe('error');
        expect(error).toHaveBeenCalledTimes(1);
        expect(String(error.mock.calls[0]?.[0])).toContain('pane-1');
        error.mockRestore();
    });

    it('offers a Retry button on the placeholder that starts over on a fresh engine', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        // Mutable on purpose: the injected fault is cleared before the human retries, which is
        // what a real transient race looks like.
        const fake: { failOpensBefore: number } = { failOpensBefore: 99 };
        const renderers = createFakeRendererFactory(fake);
        const pty = createFakePtyApi();

        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await exhaustStartAttempts();

        const host = view.container.querySelector('[data-pane-id="pane-1"]') as HTMLElement;
        expect(host.dataset['terminalStatus']).toBe('error');

        const retry = view.container.querySelector('[data-testid="terminal-retry-pane-1"]');
        expect(retry).not.toBeNull();

        fake.failOpensBefore = 0;
        await act(async () => {
            fireEvent.click(retry as HTMLElement);
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(renderers.instances).toHaveLength(TERMINAL_START_ATTEMPTS + 1);
        expect(host.dataset['terminalStatus']).toBe('live');
        // The budget starts over, so a person can keep asking.
        expect(host.dataset['terminalAttempts']).toBe('1');
    });

    it('rebuilds when a LIVE engine dies, and seals the stream off the dead one', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();

        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();

        const first = renderers.last();
        pty.last().replay('SNAPSHOT');
        expect(first.writes).toEqual(['SNAPSHOT']);

        // ghostty-web threw `RangeError: offset is out of bounds` from inside `write()`.
        await act(async () => {
            first.poison();
            await Promise.resolve();
        });

        // Bytes that arrive between the throw and the teardown must not reach the dead engine.
        pty.streams[0]?.output('after-the-throw');
        expect(first.writes).toEqual(['SNAPSHOT']);

        await runBackoff();

        expect(renderers.instances).toHaveLength(2);
        expect(first.disposed).toBe(true);
        const host = view.container.querySelector('[data-pane-id="pane-1"]') as HTMLElement;
        expect(host.dataset['terminalStatus']).toBe('live');
        info.mockRestore();
    });

    it('does not restart a pane that is being unmounted', async () => {
        const renderers = createFakeRendererFactory({ failOpensBefore: 99 });
        const pty = createFakePtyApi();

        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();
        view.unmount();
        await runBackoff();

        expect(renderers.instances).toHaveLength(1);
        expect(renderers.instances[0]?.disposed).toBe(true);
        expect(pty.last().unsubscribed).toBe(true);
    });
});

describe('TerminalPane — eviction and re-attach', () => {
    it('disposes the engine and detaches on unmount, and re-subscribes on re-mount', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();

        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();
        pty.last().replay('SNAPSHOT');

        // Mount-policy eviction: the pane leaves the tree entirely.
        view.unmount();

        expect(renderers.last().disposed).toBe(true);
        expect(pty.last().unsubscribed).toBe(true);
        expect(pty.streams).toHaveLength(1);

        // Re-mounting re-attaches; the daemon replays the server-side snapshot into the new
        // engine, which is what makes eviction cheap.
        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();

        expect(pty.streams).toHaveLength(2);
        expect(renderers.instances).toHaveLength(2);

        pty.last().replay('SNAPSHOT AGAIN');
        expect(renderers.last().writes).toEqual(['SNAPSHOT AGAIN']);
        // The re-mounted engine is reset before the snapshot lands on it: "fresh" is not
        // something a client can verify (ghostty-web shares one WASM instance across panes,
        // and a pane mounted where another was just torn down came up wearing its screen).
        expect(renderers.last().resets).toBe(1);
    });

    it('re-subscribes when the pane id changes', async () => {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();
        const props = {
            ptyApi: pty,
            focused: false,
            visible: true,
            createRenderer: renderers.factory,
            measure: box(800, 480)
        };

        const view = render(<TerminalPane {...props} paneID="pane-1" />);
        await settle();
        view.rerender(<TerminalPane {...props} paneID="pane-2" />);
        await settle();

        expect(pty.streams.map((stream) => stream.paneID)).toEqual(['pane-1', 'pane-2']);
        expect(pty.streams[0]?.unsubscribed).toBe(true);
    });
});

describe('TerminalPane — helpers', () => {
    it('derives cols/rows from the body box and the engine cell metrics', () => {
        const renderer = createFakeRendererFactory({ cell: { width: 8, height: 17 } }).factory();
        const element = document.createElement('div');

        expect(measureGeometry(element, renderer, box(801, 340))).toEqual({ cols: 100, rows: 20 });
        expect(measureGeometry(element, renderer, box(0, 340))).toBeNull();
        expect(measureGeometry(element, renderer, box(4, 4))).toEqual({ cols: 1, rows: 1 });
    });

    /**
     * The audit's residual "column 1 is clipped": the focused pane's 2px ring is an `inset-0`
     * overlay painted over this element, so the pane root has to inset the grid by the same
     * amount — and it has to be the ROOT, because the host's `clientWidth` IS the column
     * arithmetic and padding there would inflate the cols the PTY is told about.
     */
    it('insets the grid from the pane edge so the focus ring cannot clip column 1', async () => {
        const pty = createFakePtyApi();
        const { factory } = createFakeRendererFactory();
        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused
                visible
                createRenderer={factory}
                measure={box(800, 340)}
            />
        );
        await settle();

        const root = view.container.querySelector('[data-pane-id="pane-1"]') as HTMLElement;
        const host = root.querySelector('[data-terminal-host]') as HTMLElement;
        expect(root.style.paddingLeft).toBe(`${String(TERMINAL_EDGE_PADDING)}px`);
        expect(root.style.paddingRight).toBe(`${String(TERMINAL_EDGE_PADDING)}px`);
        // Row 1 gets the same breathing room from the top edge (ghostty's `window-padding-y`).
        expect(root.style.paddingTop).toBe(`${String(TERMINAL_EDGE_PADDING_TOP)}px`);
        // The inset belongs to the root, never to the element the geometry is measured from.
        expect(host.style.paddingLeft).toBe('');
        expect(host.style.paddingTop).toBe('');
    });

    it('honors configured window-padding over the shipped defaults (Settings ▸ Appearance)', async () => {
        const pty = createFakePtyApi();
        const { factory } = createFakeRendererFactory();
        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused
                visible
                createRenderer={factory}
                measure={box(800, 340)}
                paddingX={8}
                paddingY={0}
            />
        );
        await settle();

        const root = view.container.querySelector('[data-pane-id="pane-1"]') as HTMLElement;
        const host = root.querySelector('[data-terminal-host]') as HTMLElement;
        expect(root.style.paddingLeft).toBe('8px');
        expect(root.style.paddingRight).toBe('8px');
        // 0 is a real answer, not "use the default": the user asked for a flush top edge.
        expect(root.style.paddingTop).toBe('0px');
        // Still the root's inset, never the measured host's.
        expect(host.style.paddingLeft).toBe('');
        expect(host.style.paddingTop).toBe('');
    });

    it('never steals the caret from a text field outside the pane', () => {
        const input = document.createElement('input');
        document.body.appendChild(input);
        input.focus();

        expect(shouldGrabFocus(document.createElement('div'))).toBe(false);

        input.blur();
        expect(shouldGrabFocus(document.createElement('div'))).toBe(true);
        input.remove();
    });

    /**
     * N19 — losing pane focus has to RELEASE the caret, not just tell the engine.
     *
     * `Terminal.blur()` blurs the container (`vendor/…/terminal.ts:808-812`) while `focus()`
     * focuses the hidden `<textarea>` inside it, so the DOM caret survived `renderer.blur()`
     * and the whole window went on reading as "a text field is focused". The next surface's
     * claim — a scratchpad born from ⇧⌘N — was declined on those grounds. This is the port of
     * the editors' `releaseFirstResponderIfHeld` (`ScratchpadEditorView.swift:113-115`).
     */
    it('releases the DOM caret when the pane loses focus, so the next surface can claim it', async () => {
        const pty = createFakePtyApi();
        const { factory } = createFakeRendererFactory();
        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused
                visible
                createRenderer={factory}
                measure={box(800, 340)}
            />
        );
        await settle();

        // Stand in for the engine's hidden input: the fake renderer has no DOM of its own.
        const host = view.container.querySelector('[data-terminal-host]') as HTMLElement;
        expect(host.hasAttribute('data-pane-surface')).toBe(true);
        const engineInput = document.createElement('textarea');
        host.appendChild(engineInput);
        engineInput.focus();
        expect(document.activeElement).toBe(engineInput);

        view.rerender(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={factory}
                measure={box(800, 340)}
            />
        );
        await settle();

        expect(document.activeElement).not.toBe(engineInput);
        expect(shouldGrabFocus(document.createElement('div'))).toBe(true);
    });

    /**
     * §N35 — the ENGINE grabs the caret on `open()`, and an unfocused pane has to hand it back.
     *
     * `Terminal.open()` ends with `this.focus()` (`vendor/…/terminal.ts:636`), unconditionally,
     * so the politeness rule the pane applies to its own `renderer.focus()` is bypassed
     * completely. Live, that is a client reload handing the keyboard to whichever engine
     * finished loading last, whatever pane wears the ring
     * (`docs/audit/n34-n35-reveal-focus/`).
     */
    it('hands the caret back when an UNFOCUSED pane’s engine focuses itself on open (N35)', async () => {
        const pty = createFakePtyApi();
        const { factory } = createFakeRendererFactory({ autoFocusOnOpen: true });
        const input = document.createElement('input');
        document.body.appendChild(input);
        input.focus();

        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={factory}
                measure={box(800, 340)}
            />
        );
        await settle();

        const host = view.container.querySelector('[data-terminal-host]') as HTMLElement;
        expect(host.querySelector('textarea')).not.toBeNull();
        expect(document.activeElement).toBe(input);
        input.remove();
    });

    it('…and answers the engine’s DELAYED backup grab too (N35)', async () => {
        const pty = createFakePtyApi();
        const { factory } = createFakeRendererFactory({ autoFocusOnOpen: true });
        const input = document.createElement('input');
        document.body.appendChild(input);
        input.focus();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={factory}
                measure={box(800, 340)}
            />
        );
        await settle();
        // `Terminal.focus()` schedules the same focus again on a `setTimeout(0)`; a one-shot
        // undo catches only the first, and the packaged stack measured exactly that. Fake
        // timers here, so the backup is advanced rather than waited for.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1);
        });
        await settle();
        expect(document.activeElement).toBe(input);
        input.remove();
    });

    /**
     * Issue #35 - a claim the politeness rule DECLINED asks again.
     *
     * The pane is focused (⌘], a sidebar row, `kelpi pane focus`, an agent), and a chrome text
     * field - the sidebar filter, a rename, the palette - holds the caret. Declining is right;
     * dropping the claim is not. The effect's deps are `[focused, visible, status]` and none of
     * them changes when the field is let go, so the pane wore the ring and drew a blinking cursor
     * while every keystroke went to the field, until a second click on the pane blurred the field
     * before the pane's own handler ran.
     */
    it('re-claims the caret when the chrome field that declined it lets go (issue #35)', async () => {
        const pty = createFakePtyApi();
        const renderers = createFakeRendererFactory();
        const filter = document.createElement('input');
        document.body.appendChild(filter);
        filter.focus();

        render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused
                visible
                createRenderer={renderers.factory}
                measure={box(800, 340)}
            />
        );
        await settle();

        // Declined, and the field keeps its caret: the half that was already right.
        expect(renderers.last().focusCount).toBe(0);
        expect(document.activeElement).toBe(filter);

        // Escape in the sidebar filter blurs it (`chrome/Sidebar.tsx`). Nothing else re-runs the
        // effect; the armed claim is what answers.
        await act(async () => {
            filter.blur();
            await vi.advanceTimersByTimeAsync(1);
        });
        expect(renderers.last().focusCount).toBe(1);
        filter.remove();
    });

    it('…and a pane that lost the ring does not collect the caret later (issue #35)', async () => {
        const pty = createFakePtyApi();
        const renderers = createFakeRendererFactory();
        const filter = document.createElement('input');
        document.body.appendChild(filter);
        filter.focus();

        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused
                visible
                createRenderer={renderers.factory}
                measure={box(800, 340)}
            />
        );
        await settle();
        expect(renderers.last().focusCount).toBe(0);

        // The ring moves on while the claim is still armed: the cleanup disarms it, so the field
        // letting go afterwards is somebody else's business.
        view.rerender(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 340)}
            />
        );
        await act(async () => {
            filter.blur();
            await vi.advanceTimersByTimeAsync(1);
        });
        expect(renderers.last().focusCount).toBe(0);
        filter.remove();
    });

    it('…and a FOCUSED pane keeps what its engine took (N35)', async () => {
        const pty = createFakePtyApi();
        const { factory } = createFakeRendererFactory({ autoFocusOnOpen: true });
        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused
                visible
                createRenderer={factory}
                measure={box(800, 340)}
            />
        );
        await settle();

        const host = view.container.querySelector('[data-terminal-host]') as HTMLElement;
        expect(host.contains(document.activeElement)).toBe(true);
    });
});

/**
 * C5 - a phone pane makes no claim on the caret, because the caret IS the software keyboard
 * (docs/MOBILE-PLAN.md §4, owner device round 4, 2026-09-07, Android Chrome).
 *
 * **Owner-directed divergence from the shipped Swift app**, like every phone rule: the shipped
 * app is a Mac app, so nothing here has a parity reference (`chrome/form-factor.ts` says that
 * once for the whole program).
 *
 * The three sites that used to call `renderer.focus()` on this pane's behalf now go through one
 * seam, `claimCaret`, and the seam asks `mayClaimPaneCaret`. The interesting one is the ARMED
 * claim (issue #35): a claim that was declined because a chrome field held the caret stays armed
 * and fires on the next focus move - and on a phone the next focus move is very often a key bar
 * BUTTON, because Android moves focus to a tapped button whatever the button does about its own
 * pointer-down (`KeyBar.tsx`'s header records that measurement). A button is not a caret worth
 * protecting, so the armed claim answered it and the keyboard came back up.
 *
 * Every case below has its "and NOT on desktop" twin, which is what says the desktop paths are
 * unchanged.
 */
describe('TerminalPane - who may summon the software keyboard (C5)', () => {
    /** A chrome text field OUTSIDE any pane: the caret `shouldGrabFocus` declines to take. */
    function mountChromeField(): HTMLInputElement {
        const input = document.createElement('input');
        document.body.appendChild(input);
        return input;
    }

    /**
     * Mount a pane whose claim is DECLINED, so the claim is left armed (issue #35), and then move
     * the caret the way Android does when a bar key is tapped: onto a button.
     *
     * Returns the renderer's focus count across the move, which is the whole question - it is
     * `renderer.focus()` that puts the caret in the engine's textarea and the keyboard on screen.
     */
    async function claimsAfterAButtonTakesTheCaret(win: FakePhoneWindow): Promise<number> {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();
        const field = mountChromeField();
        field.focus();
        render(
            <TerminalPane
                paneID="pane-c5"
                ptyApi={pty}
                focused
                visible
                createRenderer={renderers.factory}
                measure={box(390, 844)}
                formFactorWindow={win}
            />
        );
        await settle();
        const renderer = renderers.last();
        // The field still has it, so the claim was declined and is armed.
        expect(document.activeElement).toBe(field);
        const before = renderer.focusCount;

        const button = document.createElement('button');
        button.tabIndex = -1;
        document.body.appendChild(button);
        await act(async () => {
            button.focus();
            await Promise.resolve();
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(20);
        });
        return renderer.focusCount - before;
    }

    it('does not answer an armed claim with the keyboard when a bar key takes the caret', async () => {
        expect(await claimsAfterAButtonTakesTheCaret(createFakePhoneWindow())).toBe(0);
    });

    it('and NOT on desktop: the same armed claim still collects the caret the field let go of', async () => {
        expect(await claimsAfterAButtonTakesTheCaret(createFakePhoneWindow({ coarse: false }))).toBe(1);
    });

    /**
     * N15's resync - the caret comes back with the window. On a desktop that is the difference
     * between a window that types and one that does not; on a phone it is the software keyboard
     * coming up because the person switched back to the browser.
     */
    async function claimsWhenTheWindowComesBack(win: FakePhoneWindow): Promise<number> {
        const renderers = createFakeRendererFactory();
        const pty = createFakePtyApi();
        render(
            <TerminalPane
                paneID="pane-c5-window"
                ptyApi={pty}
                focused
                visible
                createRenderer={renderers.factory}
                measure={box(390, 844)}
                formFactorWindow={win}
            />
        );
        await settle();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(20);
        });
        const renderer = renderers.last();
        const before = renderer.focusCount;
        await act(async () => {
            fireEvent(window, new Event('focus'));
            await Promise.resolve();
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(20);
        });
        return renderer.focusCount - before;
    }

    it('does not take the caret back when the window regains focus on a phone', async () => {
        expect(await claimsWhenTheWindowComesBack(createFakePhoneWindow())).toBe(0);
    });

    it('and NOT on desktop: a window handed back still gets its caret (N15)', async () => {
        expect(await claimsWhenTheWindowComesBack(createFakePhoneWindow({ coarse: false }))).toBe(1);
    });

    /**
     * The one way up that stays: the key bar's key when it reads Show, which is the person
     * asking. It focuses the engine's own input node directly rather than through
     * `renderer.focus()`, and that is deliberate (see `showKeyboard`), so it is measured on the
     * DOM rather than on the renderer's counter.
     *
     * C9: the bar is the WINDOW's now, so the pane is mounted the way the app mounts it - inside
     * the content row, with `PhoneKeyBar` hanging off the row's bottom edge and finding this pane
     * through the registry. What the key does to the caret is unchanged, which is the point.
     */
    it('the key bar’s Show key still raises the keyboard, which is the whole point of the rule', async () => {
        const renderers = createFakeRendererFactory({ autoFocusOnOpen: true });
        const pty = createFakePtyApi();
        const win = createFakePhoneWindow();
        function Row(): ReactElement {
            const row = useRef<HTMLDivElement | null>(null);
            return (
                <div ref={row} className="relative flex min-h-0 flex-1">
                    <TerminalPane
                        paneID="pane-c5-show"
                        ptyApi={pty}
                        focused
                        visible
                        createRenderer={renderers.factory}
                        measure={box(390, 844)}
                        formFactorWindow={win}
                    />
                    <PhoneKeyBar paneID="pane-c5-show" contentRow={row} formFactorWindow={win} />
                </div>
            );
        }
        const view = render(<Row />);
        await settle();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(20);
        });
        const root = view.container.querySelector('[data-pane-id="pane-c5-show"]') as HTMLElement;
        const host = root.querySelector('[data-terminal-host]') as HTMLElement;
        const toggle = view.container.querySelector('[data-terminal-key="hide-keyboard"]') as HTMLButtonElement;

        // Down, by the only key that may do it…
        await act(async () => {
            fireEvent.click(toggle);
            await Promise.resolve();
        });
        expect(host.contains(document.activeElement)).toBe(false);
        expect(toggle.textContent).toBe('Show');

        // …and back up, by the same key, which is the person asking for it.
        await act(async () => {
            fireEvent.click(toggle);
            await Promise.resolve();
        });
        expect(host.contains(document.activeElement)).toBe(true);
        expect(toggle.textContent).toBe('Hide');
    });
});

/**
 * §N35's two residuals, filed by the run-AK verifier in the FIXED tree and closed here.
 *
 * (a) the storm: with three panes a reload logged ~50 synchronous `focusin` events inside one
 *     millisecond where the pre-§N35 tree logged 3, because two unfocused panes each recorded
 *     the OTHER's textarea as "who the engine took the caret from" and then handed it back and
 *     forth. It settled correctly every time; its depth follows the pane count.
 * (b) the one-commit window: `latest` was published in a passive effect, so a pane that took the
 *     ring in this commit still read as unfocused until after paint — and an engine grab landing
 *     in that window made the pane give its own caret away.
 *
 * Both are measured here in the units the live probe measures them in: `focusin` events raised,
 * and which element holds the caret at the moment of the grab.
 */
describe('the engine-autofocus window, at scale (§N35 residuals)', () => {
    /**
     * Count every `focusin` in the document, with a breaker.
     *
     * The breaker is not the measurement — it is what keeps the pre-fix corner from running the
     * stack out before the count can be read. A capture-phase `stopPropagation` at the document
     * keeps the event from reaching the panes' own bubble-phase `answerEngineGrab`, which is the
     * only thing that continues the recursion.
     */
    function watchFocusStorm(breaker = 120): {
        total: () => number;
        tripped: () => boolean;
        stop: () => void;
    } {
        let total = 0;
        let tripped = false;
        const onFocusIn = (event: Event): void => {
            total += 1;
            if (total < breaker) return;
            tripped = true;
            event.stopPropagation();
        };
        document.addEventListener('focusin', onFocusIn, true);
        return {
            total: () => total,
            tripped: () => tripped,
            stop: () => document.removeEventListener('focusin', onFocusIn, true)
        };
    }

    /** The grid's own pane wrapper: `data-pane-id` + `data-focused`, which is what the ring is. */
    function paneShell(paneID: string, focused: boolean): HTMLElement {
        const shell = document.createElement('div');
        shell.setAttribute('data-pane-id', paneID);
        shell.setAttribute('data-focused', focused ? 'true' : 'false');
        document.body.appendChild(shell);
        return shell;
    }

    /**
     * A reload, in the shape that produced the storm: every pane remounts at once, the pane
     * wearing the RING is still loading (its engine has built no focusable yet — the case
     * `undoSurfaceAutoFocus` deliberately leaves alone), and every other pane's engine grabs the
     * caret twice on the way up (`open()` plus its `setTimeout(0)` backup).
     */
    async function reloadWithPanes(
        count: number,
        /**
         * Issue #74's shape of the same reload: the ringed pane's engine DOES auto-focus (its
         * wasm landed first, so it claims the caret correctly), and the caret started on
         * something that is not a text field - a sidebar row after the click that switched
         * workspace. The unfocused engines still finish last, which is the whole defect.
         */
        options: { readonly ringAutoFocuses?: boolean } = {}
    ): Promise<{ storm: ReturnType<typeof watchFocusStorm>; shells: HTMLElement[] }> {
        const storm = watchFocusStorm();
        const shells: HTMLElement[] = [];
        // The ringed pane first, and by default WITHOUT the engine's auto-focus: on a reload it
        // is the pane whose wasm has not landed yet that wears the ring, which is precisely why
        // the losers had nowhere obviously right to put the caret and started trading it.
        const ring = paneShell('pane-ring', true);
        shells.push(ring);
        render(
            <TerminalPane
                paneID="pane-ring"
                ptyApi={createFakePtyApi()}
                focused
                visible
                createRenderer={
                    createFakeRendererFactory(options.ringAutoFocuses === true ? { autoFocusOnOpen: true } : {}).factory
                }
                measure={box(800, 340)}
            />,
            { container: ring }
        );
        for (let index = 0; index < count - 1; index += 1) {
            const id = `pane-${String(index)}`;
            const shell = paneShell(id, false);
            shells.push(shell);
            render(
                <TerminalPane
                    paneID={id}
                    ptyApi={createFakePtyApi()}
                    focused={false}
                    visible
                    createRenderer={createFakeRendererFactory({ autoFocusOnOpen: true }).factory}
                    measure={box(800, 340)}
                />,
                { container: shell }
            );
        }
        await settle();
        // The engines' delayed backup grabs — the second half of every grab, and the half a
        // one-shot undo never saw.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1);
        });
        await settle();
        return { storm, shells };
    }

    /**
     * The claim is about GROWTH, not about a magic number: every grab is answered at most once,
     * so the traffic a reload raises is a small multiple of the pane count. Six per pane is
     * roomy for the two grabs each engine makes plus one hand-off apiece; the mutual recursion
     * blows through it at any pane count and trips the breaker.
     *
     * Measured either side, same harness: **4 events at three panes and 14 at eight** with the
     * arbiter; the breaker's own 120 at both counts without it.
     */
    const linearBound = (panes: number): number => 6 * panes;

    it('answers each engine grab ONCE instead of trading the caret between panes (§N35 residual a)', async () => {
        const { storm, shells } = await reloadWithPanes(3);
        const total = storm.total();
        const tripped = storm.tripped();
        storm.stop();
        for (const shell of shells) shell.remove();

        // Pre-fix this is the breaker's own number: two unfocused panes hand the caret back and
        // forth until something stops them.
        expect(tripped).toBe(false);
        expect(total).toBeLessThanOrEqual(linearBound(3));
    });

    /** The scaling case: the defect's depth followed the pane count, so the fix is measured there. */
    it('…and the traffic still follows the pane count at EIGHT panes (§N35 residual a)', async () => {
        const { storm, shells } = await reloadWithPanes(8);
        const total = storm.total();
        const tripped = storm.tripped();
        storm.stop();
        for (const shell of shells) shell.remove();

        expect(tripped).toBe(false);
        expect(total).toBeLessThanOrEqual(linearBound(8));
    });

    /**
     * §N35 residual (b) — the one-commit window, made observable.
     *
     * `GrabProbe` is a sibling rendered after the pane, so its layout effect runs in the SAME
     * commit, after the pane's own layout effects and before any passive effect. That is exactly
     * the window: the DOM already says this pane wears the ring, and with `latest` published
     * passively the pane's `answerEngineGrab` still reads `focused: false` and hands the caret
     * it was just given to the arbiter's previous owner.
     */
    function GrabProbe({ armed, grab }: { armed: boolean; grab: () => void }): null {
        useLayoutEffect(() => {
            if (!armed) return;
            grab();
        });
        return null;
    }

    /**
     * Issue #74 - the workspace switch, in the units this file measures §N35 in.
     *
     * Clicking a workspace's sidebar row leaves the caret on the ROW (`<div role="option"
     * tabIndex={-1}>`, whose mousedown does not `preventDefault`), then unmounts every outgoing
     * pane and mounts the incoming ones. The pane wearing the ring claims the caret as it should;
     * the LAST engine to finish its wasm load then grabs it, is told it is not entitled, and hands
     * it to the arbiter's owner - which was the row. The window drew a ring and a blinking cursor
     * and took no keystrokes until the user clicked another pane and clicked back.
     */
    it('gives the caret to the ringed pane, not to the sidebar ROW that had it (issue #74)', async () => {
        const row = document.createElement('div');
        row.setAttribute('role', 'option');
        row.setAttribute('tabindex', '-1');
        row.setAttribute('data-testid', 'workspace-row');
        document.body.appendChild(row);
        row.focus();
        expect(document.activeElement).toBe(row);

        const { storm, shells } = await reloadWithPanes(3, { ringAutoFocuses: true });
        const ringHost = shells[0]?.querySelector('[data-terminal-host]') as HTMLElement;
        const held = document.activeElement;
        storm.stop();

        expect(ringHost.contains(held)).toBe(true);
        expect(held).not.toBe(row);
        for (const shell of shells) shell.remove();
        row.remove();
    });

    /**
     * …and the caret a person is USING is still untouchable, which is the same click one field
     * over: a rename in flight when the switch happens keeps it, and the pane collects it when
     * the rename ends (issue #35, below).
     */
    it('…and a rename in flight still outranks the ring (issue #74)', async () => {
        const renaming = document.createElement('input');
        document.body.appendChild(renaming);
        renaming.focus();

        const { storm, shells } = await reloadWithPanes(3, { ringAutoFocuses: true });
        const held = document.activeElement;
        storm.stop();

        expect(held).toBe(renaming);
        for (const shell of shells) shell.remove();
        renaming.remove();
    });

    it('keeps the caret when the pane takes the ring in the SAME commit as the grab (§N35 residual b)', async () => {
        const pty = createFakePtyApi();
        const { factory } = createFakeRendererFactory({ autoFocusOnOpen: true });
        const chrome = document.createElement('input');
        document.body.appendChild(chrome);
        chrome.focus();

        const shell = paneShell('pane-window', false);
        const seen: (Element | null)[] = [];
        const tree = (focused: boolean, armed: boolean): ReactElement => (
            <>
                <TerminalPane
                    paneID="pane-window"
                    ptyApi={pty}
                    focused={focused}
                    visible
                    createRenderer={factory}
                    measure={box(800, 340)}
                />
                <GrabProbe
                    armed={armed}
                    grab={() => {
                        // The engine's backup grab, landing inside the commit that hands this
                        // pane the ring.
                        shell.querySelector('textarea')?.focus();
                        seen.push(document.activeElement);
                    }}
                />
            </>
        );
        const view = render(tree(false, false), { container: shell });
        await settle();
        // The unfocused pane's engine grabbed and the arbiter gave the caret back to chrome.
        expect(document.activeElement).toBe(chrome);

        // Now the pane takes the ring — the DOM ring and the grab land in one commit.
        shell.setAttribute('data-focused', 'true');
        view.rerender(tree(true, true));

        const host = shell.querySelector('[data-terminal-host]') as HTMLElement;
        const area = shell.querySelector('textarea');
        expect(area).not.toBeNull();
        // Read INSIDE the window, not after it: this is the state the grab produced, before any
        // passive effect could paper over it.
        expect(seen.at(-1)).toBe(area);
        expect(host.contains(document.activeElement)).toBe(true);

        chrome.remove();
        shell.remove();
    });
});

// ── mouse reporting (§TERM-037…§TERM-039) ───────────────────────────────────────────
//
// The pane, not the engine, turns pointer events into DEC mouse reports. What is asserted here
// is the wiring the encoder's own unit tests cannot see: that the daemon's `pane-modes` reaches
// the reporter, that the bytes go up the pane's PTY stream, and — the half that mattered most —
// that the ENGINE never sees an event that was reported, so its selection cannot fight the
// application for the same drag.

/** `\e` written out, so the expectations below read like the wire. */
const esc = (rest: string): string => `\u001B${rest}`;

/** Mount a pane with 10×20 cells, plus a stand-in for the engine's own canvas listener. */
async function mouseHarness(
    modes: { mouseTracking?: string; mouseFormat?: string } = {},
    options: { focused?: boolean; formFactorWindow?: FakePhoneWindow; onMiddleClickPaste?: () => void } = {}
): Promise<{
    pty: ReturnType<typeof createFakePtyApi>;
    renderers: ReturnType<typeof createFakeRendererFactory>;
    root: HTMLElement;
    host: HTMLElement;
    engine: HTMLElement;
    engineEvents: string[];
}> {
    const pty = createFakePtyApi();
    const renderers = createFakeRendererFactory({ cell: { width: 10, height: 20 } });
    const view = render(
        <TerminalPane
            paneID="pane-1"
            ptyApi={pty}
            focused={options.focused ?? true}
            visible
            createRenderer={renderers.factory}
            measure={box(800, 480)}
            formFactorWindow={options.formFactorWindow}
            onMiddleClickPaste={options.onMiddleClickPaste}
        />
    );
    await settle();
    const root = view.container.querySelector('[data-pane-id="pane-1"]') as HTMLElement;
    const host = root.querySelector('[data-terminal-host]') as HTMLElement;
    // Below the host in the tree, exactly where both engines put their canvas — so an event
    // that reaches it is an event the engine would have acted on.
    const engine = document.createElement('div');
    const engineEvents: string[] = [];
    for (const type of ['mousedown', 'mousemove', 'mouseup', 'wheel']) {
        engine.addEventListener(type, () => engineEvents.push(type));
    }
    host.appendChild(engine);
    if (Object.keys(modes).length > 0) {
        act(() => {
            pty.last().modes(modes as Parameters<FakePaneStream['modes']>[0]);
        });
    }
    return { pty, renderers, root, host, engine, engineEvents };
}

describe('TerminalPane - middle-click paste', () => {
    afterEach(() => resetSelectionBufferForTests());

    it('pastes on a middle press, which the engine never sees, and leaves other buttons alone', async () => {
        const paste = vi.fn();
        const h = await mouseHarness({}, { onMiddleClickPaste: paste });

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 1 });
        expect(paste).toHaveBeenCalledTimes(1);
        expect(h.engineEvents).toEqual([]);

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0 });
        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 2 });
        expect(paste).toHaveBeenCalledTimes(1);
        expect(h.engineEvents).toEqual(['mousedown', 'mousedown']);
    });

    it('does nothing with a middle press when the setting is off, as before it existed', async () => {
        const h = await mouseHarness();
        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 1 });
        expect(h.engineEvents).toEqual(['mousedown']);
        expect(h.pty.last().input).toEqual([]);
    });

    it('sends the press to an application that asked for the mouse, unless Shift is held', async () => {
        const paste = vi.fn();
        const h = await mouseHarness({ mouseTracking: 'vt200', mouseFormat: 'sgr' }, { onMiddleClickPaste: paste });

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 1 });
        fireEvent.mouseUp(h.engine, { clientX: 45, clientY: 61, button: 1 });
        expect(h.pty.last().directInput).toEqual([esc('[<1;5;4M'), esc('[<1;5;4m')]);
        expect(paste).not.toHaveBeenCalled();

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 1, shiftKey: true });
        fireEvent.mouseUp(h.engine, { clientX: 45, clientY: 61, button: 1, shiftKey: true });
        expect(paste).toHaveBeenCalledTimes(1);
        expect(h.pty.last().directInput).toHaveLength(2);
    });

    it("feeds the buffer a selection when its text changes, and only while the setting is on", async () => {
        const h = await mouseHarness({}, { onMiddleClickPaste: vi.fn() });
        const renderer = h.renderers.last();
        act(() => renderer.emitSelection('first'));
        expect(lastSelection()).toBe('first');

        // Another window (or pane) selects something newer…
        recordSelection('newer');
        // …and output moving this pane's rows re-announces the same text: still not the newest.
        act(() => renderer.emitSelection('first'));
        expect(lastSelection()).toBe('newer');
        // A clear, then the same word selected again, IS a new selection.
        act(() => renderer.emitSelection(''));
        act(() => renderer.emitSelection('first'));
        expect(lastSelection()).toBe('first');

        resetSelectionBufferForTests();
        const off = await mouseHarness();
        act(() => off.renderers.last().emitSelection('private'));
        expect(lastSelection()).toBeNull();
    });
});

describe('TerminalPane — mouse reporting', () => {
    it('reports a press → drag → release as SGR bytes on the pane stream', async () => {
        const h = await mouseHarness({ mouseTracking: 'drag', mouseFormat: 'sgr' });

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0 });
        fireEvent.mouseMove(h.engine, { clientX: 85, clientY: 81, button: 0 });
        fireEvent.mouseUp(h.engine, { clientX: 85, clientY: 81, button: 0 });

        // On the UN-mirrored frame (terminal-surface.md §8.2 / §11, #51): a report carries this
        // pane's cell coordinates and must never fan out to a sync sibling, so the mirrored
        // `input` stream stays empty.
        expect(h.pty.last().directInput).toEqual([esc('[<0;5;4M'), esc('[<32;9;5M'), esc('[<0;9;5m')]);
        expect(h.pty.last().input).toEqual([]);
    });

    it('the engine never sees an event that was reported', async () => {
        const h = await mouseHarness({ mouseTracking: 'drag', mouseFormat: 'sgr' });

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0 });
        fireEvent.mouseMove(h.engine, { clientX: 85, clientY: 81, button: 0 });
        fireEvent.mouseUp(h.engine, { clientX: 85, clientY: 81, button: 0 });

        expect(h.engineEvents).toEqual([]);
    });

    it('a 1003 hover reaches the application AND the engine, for its link underline', async () => {
        // What a full-screen Claude Code session asks for. The engine's only use of bare motion
        // is link hover, so it sees the hover; the drag after it stays the application's.
        const h = await mouseHarness({ mouseTracking: 'any', mouseFormat: 'sgr' });

        fireEvent.mouseMove(h.engine, { clientX: 45, clientY: 61 });
        expect(h.pty.last().directInput).toEqual([esc('[<35;5;4M')]);
        expect(h.engineEvents).toEqual(['mousemove']);

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0 });
        fireEvent.mouseMove(h.engine, { clientX: 85, clientY: 81, button: 0 });
        fireEvent.mouseUp(h.engine, { clientX: 85, clientY: 81, button: 0 });
        expect(h.engineEvents).toEqual(['mousemove']);
    });

    it('leaves every event alone while no application asked for the mouse', async () => {
        // The default: a pane with no mouse mode selects text exactly as it always did.
        const h = await mouseHarness();

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0 });
        fireEvent.mouseMove(h.engine, { clientX: 85, clientY: 81, button: 0 });
        fireEvent.mouseUp(h.engine, { clientX: 85, clientY: 81, button: 0 });
        fireEvent.wheel(h.engine, { clientX: 45, clientY: 61, deltaX: 0, deltaY: -60 });

        expect(h.pty.last().input).toEqual([]);
        expect(h.pty.last().directInput).toEqual([]);
        expect(h.engineEvents).toEqual(['mousedown', 'mousemove', 'mouseup', 'wheel']);
        expect(h.root.dataset['terminalMouse']).toBe('none');
    });

    it('shift-click bypasses reporting and reaches the engine for selection', async () => {
        const h = await mouseHarness({ mouseTracking: 'drag', mouseFormat: 'sgr' });

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0, shiftKey: true });
        fireEvent.mouseMove(h.engine, { clientX: 85, clientY: 81, button: 0, shiftKey: true });
        fireEvent.mouseUp(h.engine, { clientX: 85, clientY: 81, button: 0, shiftKey: true });

        expect(h.pty.last().input).toEqual([]);
        expect(h.pty.last().directInput).toEqual([]);
        expect(h.engineEvents).toEqual(['mousedown', 'mousemove', 'mouseup']);
    });

    it('reports the wheel as buttons 64/65 and keeps it off the engine', async () => {
        const h = await mouseHarness({ mouseTracking: 'drag', mouseFormat: 'sgr' });

        fireEvent.wheel(h.engine, { clientX: 45, clientY: 61, deltaX: 0, deltaY: -40 });

        expect(h.pty.last().directInput).toEqual([esc('[<64;5;4M'), esc('[<64;5;4M')]);
        expect(h.engineEvents).toEqual([]);
    });

    it('publishes the live tracking mode on the pane root', async () => {
        const h = await mouseHarness({ mouseTracking: 'any', mouseFormat: 'sgr' });
        expect(h.root.dataset['terminalMouse']).toBe('any');

        act(() => {
            h.pty.last().modes({ mouseTracking: 'none' });
        });
        expect(h.root.dataset['terminalMouse']).toBe('none');
    });

    it('follows a drag that leaves the pane, and the release outside it', async () => {
        const h = await mouseHarness({ mouseTracking: 'drag', mouseFormat: 'sgr' });
        const outside = document.createElement('div');
        document.body.appendChild(outside);

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0 });
        fireEvent.mouseMove(outside, { clientX: 2000, clientY: 61, button: 0 });
        fireEvent.mouseUp(outside, { clientX: 2000, clientY: 61, button: 0 });

        expect(h.pty.last().directInput).toEqual([esc('[<0;5;4M'), esc('[<32;80;4M'), esc('[<0;80;4m')]);
        outside.remove();
    });

    it('stops reporting when the application turns tracking back off mid-drag', async () => {
        const h = await mouseHarness({ mouseTracking: 'drag', mouseFormat: 'sgr' });

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0 });
        act(() => {
            h.pty.last().modes({ mouseTracking: 'none' });
        });
        fireEvent.mouseMove(h.engine, { clientX: 85, clientY: 81, button: 0 });

        expect(h.pty.last().directInput).toEqual([esc('[<0;5;4M')]);
        expect(h.engineEvents).toEqual(['mousemove']);
    });
});

/**
 * #158 - a press the application is sent still gives the pane the caret.
 *
 * Consuming the press is what keeps the engine's selection off a TUI's drag, and it also took
 * away the engine's canvas `mousedown → textarea.focus()` (`vendor/…/terminal.ts:486-489`). For a
 * pane that is ALREADY the focused one that listener was the only way back: the click moves no
 * prop, so the focus effect does not run. A pane running `vim` whose textarea had lost the caret
 * to a sidebar row wore the ring and took no keystrokes until the user clicked another pane and
 * came back.
 */
describe('TerminalPane - a reported press and the caret (#158)', () => {
    /** A sidebar row: `tabIndex={-1}` and not editable, so clicking it leaves the caret on it. */
    function focusSidebarRow(): HTMLElement {
        const row = document.createElement('div');
        row.tabIndex = -1;
        document.body.appendChild(row);
        row.focus();
        return row;
    }

    it.each(['x10', 'vt200', 'drag', 'any'])('the focused pane claims it back under %s tracking', async (mouseTracking) => {
        const h = await mouseHarness({ mouseTracking, mouseFormat: 'sgr' });
        const row = focusSidebarRow();
        const before = h.renderers.last().focusCount;

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0 });

        // Still reported and still kept off the engine: the claim replaces the listener the
        // consume took away, it does not hand the event back.
        expect(h.pty.last().directInput).toHaveLength(1);
        expect(h.engineEvents).toEqual([]);
        expect(h.renderers.last().focusCount).toBe(before + 1);
        row.remove();
    });

    it('leaves it to the engine while no application asked for the mouse', async () => {
        const h = await mouseHarness();
        const row = focusSidebarRow();
        const before = h.renderers.last().focusCount;

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0 });

        // The engine's own listener sees the press, and focusing its textarea is its job.
        expect(h.engineEvents).toEqual(['mousedown']);
        expect(h.renderers.last().focusCount).toBe(before);
        row.remove();
    });

    it('makes no claim for a pane that does not wear the ring', async () => {
        const h = await mouseHarness({ mouseTracking: 'drag', mouseFormat: 'sgr' }, { focused: false });

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0 });

        // That pane's claim belongs to the focus effect, when the ring arrives.
        expect(h.engineEvents).toEqual([]);
        expect(h.renderers.last().focusCount).toBe(0);
    });

    it('takes it from a chrome text field mid-edit, like the engine listener it stands in for', async () => {
        const h = await mouseHarness({ mouseTracking: 'drag', mouseFormat: 'sgr' });
        const filter = document.createElement('input');
        document.body.appendChild(filter);
        filter.focus();
        const before = h.renderers.last().focusCount;

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0 });
        // Before the assertions, so a failure here cannot leave a focused field to the next test.
        filter.remove();

        // The user's own click, so not polite (§6): with tracking off the engine's listener takes
        // the caret from the field whatever it is, and so must the claim that replaces it. The
        // fake only counts; the real `focus()` is `textarea.focus()`, which moves the caret even
        // though the press's default was prevented.
        expect(h.pty.last().directInput).toHaveLength(1);
        expect(h.renderers.last().focusCount).toBe(before + 1);
    });

    /** The claim across one reported press, in a window of the given form factor. */
    async function claimsOnAReportedPress(win: FakePhoneWindow): Promise<number> {
        const h = await mouseHarness({ mouseTracking: 'drag', mouseFormat: 'sgr' }, { formFactorWindow: win });
        const before = h.renderers.last().focusCount;

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0 });

        // Reported either way: the form factor decides whether the caret comes with the press.
        expect(h.pty.last().directInput).toHaveLength(1);
        return h.renderers.last().focusCount - before;
    }

    it('makes no claim on a phone, where the claim would be the software keyboard (C5)', async () => {
        expect(await claimsOnAReportedPress(createFakePhoneWindow({ coarse: true }))).toBe(0);
    });

    it('and NOT on desktop: the same window with a fine pointer still claims', async () => {
        expect(await claimsOnAReportedPress(createFakePhoneWindow({ coarse: false }))).toBe(1);
    });
});

describe('TerminalPane — selection read (§TERM-034)', () => {
    it('publishes the engine selection length, and registers a LIVE read of the text (#81)', async () => {
        const pty = createFakePtyApi();
        const renderers = createFakeRendererFactory();
        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();
        const root = view.container.querySelector('[data-pane-id="pane-1"]') as HTMLElement;
        expect(root.dataset['terminalSelection']).toBe('0');
        expect(paneHandle('pane-1')?.selection()).toBe('');

        act(() => {
            renderers.last().emitSelection('total 48');
        });

        expect(root.dataset['terminalSelection']).toBe('8');
        expect(paneHandle('pane-1')?.selection()).toBe('total 48');

        act(() => {
            renderers.last().emitSelection('');
        });
        expect(root.dataset['terminalSelection']).toBe('0');
        expect(paneHandle('pane-1')?.selection()).toBe('');
    });

    /**
     * #81's whole reason for a pull rather than a push. The engine's `clearSelection()` fires no
     * change event, so the pushed value would still say "total 48" here while the pane's own
     * `selection()` correctly says nothing is selected.
     */
    it('reads through to the renderer even when the engine cleared without an event', async () => {
        const pty = createFakePtyApi();
        const renderers = createFakeRendererFactory();
        render(
            <TerminalPane
                paneID="pane-quiet"
                ptyApi={pty}
                focused
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();
        act(() => {
            renderers.last().emitSelection('total 48');
        });
        expect(paneHandle('pane-quiet')?.selection()).toBe('total 48');
        // The silent clear: the renderer's selection goes away with no listener called.
        act(() => {
            renderers.last().clearSelectionSilently();
        });
        expect(paneHandle('pane-quiet')?.selection()).toBe('');
    });

    it('unregisters on unmount, so a closed pane cannot be copied from', async () => {
        const pty = createFakePtyApi();
        const renderers = createFakeRendererFactory();
        const view = render(
            <TerminalPane
                paneID="pane-gone"
                ptyApi={pty}
                focused
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();
        expect(paneHandle('pane-gone')).not.toBeNull();
        view.unmount();
        await settle();
        expect(paneHandle('pane-gone')).toBeNull();
    });

    it('publishes the cell metrics the audit computes expected report cells with', async () => {
        const h = await mouseHarness({ mouseTracking: 'drag', mouseFormat: 'sgr' });
        expect(h.root.dataset['terminalCell']).toBe('10.00x20.00');
    });

    it('clears a stale selection the moment reporting takes a gesture', async () => {
        // Ghostty clears it too (`Surface.zig:3850-3852`): the highlight would otherwise sit
        // over a TUI that is now handling the same drag itself.
        const h = await mouseHarness({ mouseTracking: 'drag', mouseFormat: 'sgr' });
        act(() => {
            h.renderers.last().emitSelection('left over from before');
        });
        expect(h.root.dataset['terminalSelection']).toBe('21');

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0 });
        expect(h.root.dataset['terminalSelection']).toBe('0');
    });

    it('a reported drag leaves the engine with no selection at all', async () => {
        // The §TERM-037 invariant, stated as a pane-level fact rather than as bytes: while an
        // application is being sent mouse reports the engine sees nothing, so it can make no
        // selection — which is exactly what a real terminal does and what the audit asserts on
        // the real engine.
        const h = await mouseHarness({ mouseTracking: 'drag', mouseFormat: 'sgr' });

        fireEvent.mouseDown(h.engine, { clientX: 45, clientY: 61, button: 0 });
        fireEvent.mouseMove(h.engine, { clientX: 85, clientY: 81, button: 0 });
        fireEvent.mouseUp(h.engine, { clientX: 85, clientY: 81, button: 0 });

        expect(h.pty.last().directInput.length).toBeGreaterThan(0);
        expect(h.root.dataset['terminalSelection']).toBe('0');
    });
});

/**
 * The failure that is NOT a race: V8 has no address space left for another WebAssembly memory
 * (`Cannot allocate Wasm memory for new instance`). Every engine in the process fails the same
 * way until the UI restarts, so a retry is three more of the same failure and the placeholder
 * has to say what actually helps. Seen across a whole window on 2026-09-10.
 */
describe('TerminalPane — the renderer is out of WebAssembly address space', () => {
    const exhausted = (): Error =>
        new Error(
            'Failed to open terminal: RangeError: WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance'
        );

    it('does not retry, names the cause once, and offers Restart UI beside Retry', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const renderers = createFakeRendererFactory({ failOpensBefore: 99, openError: exhausted });
        const pty = createFakePtyApi();

        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();

        const host = view.container.querySelector('[data-pane-id="pane-1"]') as HTMLElement;
        expect(host.dataset['terminalStatus']).toBe('error');
        expect(host.dataset['terminalFailure']).toBe('wasm-address-space');
        expect(host.dataset['terminalAttempts']).toBe('1');
        // No backoff was armed: the budget is not spent on a failure that cannot clear itself.
        await runBackoff();
        await runBackoff();
        expect(renderers.instances).toHaveLength(1);
        expect(info).not.toHaveBeenCalled();
        expect(error).toHaveBeenCalledTimes(1);
        expect(String(error.mock.calls[0]?.[0])).toContain('WebAssembly address space');
        expect(view.container.textContent).toContain('restart the UI');

        const restart = view.container.querySelector('[data-testid="terminal-restart-ui-pane-1"]') as HTMLButtonElement;
        expect(restart).not.toBeNull();
        fireEvent.click(restart);
        expect(vi.mocked(restartUI)).toHaveBeenCalledTimes(1);
        // Retry is still there: a person may know the process has been relieved since.
        expect(view.container.querySelector('[data-testid="terminal-retry-pane-1"]')).not.toBeNull();
    });

    it('clears the failure when a Retry brings a fresh engine up', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const fake: { failOpensBefore: number; openError: () => Error } = { failOpensBefore: 99, openError: exhausted };
        const renderers = createFakeRendererFactory(fake);
        const pty = createFakePtyApi();

        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused={false}
                visible
                createRenderer={renderers.factory}
                measure={box(800, 480)}
            />
        );
        await settle();
        const host = view.container.querySelector('[data-pane-id="pane-1"]') as HTMLElement;
        expect(host.dataset['terminalFailure']).toBe('wasm-address-space');

        fake.failOpensBefore = 0;
        fireEvent.click(view.container.querySelector('[data-testid="terminal-retry-pane-1"]') as HTMLButtonElement);
        await settle();

        expect(host.dataset['terminalStatus']).toBe('live');
        expect(host.dataset['terminalFailure']).toBeUndefined();
        expect(view.container.querySelector('[data-testid="terminal-restart-ui-pane-1"]')).toBeNull();
    });
});

// ── #303: the hover underline over a link ────────────────────────────────────────────
//
// The pane asks `probeLink` (the daemon, in assembly) what a ⌘-click at the hovered cell would
// open and hands the cells it names to the renderer. These pin the wiring; when to ask is
// `link-hover.test.ts`'s, and what the engine draws is `link-underline.wasm.test.ts`'s.

describe('TerminalPane: link hover (#303)', () => {
    const LINK = [{ row: 3, col: 2, width: 12 }];

    async function hoverHarness(options: {
        modes?: { mouseTracking?: string; mouseFormat?: string };
        probe?: boolean;
        drawsLinkUnderline?: boolean;
        measure?: (element: HTMLElement) => { width: number; height: number };
    } = {}) {
        const pty = createFakePtyApi();
        const renderers = createFakeRendererFactory({ cell: { width: 10, height: 20 } });
        const asked: Array<{
            paneID: string;
            row: number;
            col: number;
            history: TerminalHistoryAt | undefined;
            answer: (cells: typeof LINK | null) => void;
        }> = [];
        const probeLink = (paneID: string, row: number, col: number, history?: TerminalHistoryAt) =>
            new Promise<typeof LINK | null>((resolve) => asked.push({ paneID, row, col, history, answer: resolve }));
        const original = renderers.factory;
        const factory: typeof original = (rendererOptions) => {
            const renderer = original(rendererOptions);
            if (options.drawsLinkUnderline === false) (renderer as FakeRenderer).drawsLinkUnderline = false;
            return renderer;
        };
        const view = render(
            <TerminalPane
                paneID="pane-1"
                ptyApi={pty}
                focused
                visible
                createRenderer={factory}
                measure={options.measure ?? box(800, 480)}
                {...(options.probe === false ? {} : { probeLink })}
            />
        );
        await settle();
        const root = view.container.querySelector('[data-pane-id="pane-1"]') as HTMLElement;
        const host = root.querySelector('[data-terminal-host]') as HTMLElement;
        const engine = document.createElement('div');
        const engineEvents: string[] = [];
        engine.addEventListener('mousemove', () => engineEvents.push('mousemove'));
        host.appendChild(engine);
        if (options.modes !== undefined) {
            act(() => {
                pty.last().modes(options.modes as Parameters<FakePaneStream['modes']>[0]);
            });
        }
        // jsdom has no `PointerEvent` (and Testing Library's stand-in drops `clientX`), so the
        // pointer move is a real `MouseEvent` under the pointer event's name, as
        // `webpane/chrome-polish.test.tsx` does; the mouse move after it is what the reporter sees.
        const move = (clientX: number, clientY: number, buttons = 0): void => {
            fireEvent(engine, new MouseEvent('pointermove', { clientX, clientY, buttons, bubbles: true }));
            fireEvent.mouseMove(engine, { clientX, clientY, buttons });
        };
        const answer = async (cells: typeof LINK | null): Promise<void> => {
            await act(async () => {
                asked.at(-1)?.answer(cells);
                await Promise.resolve();
            });
        };
        return { pty, renderer: renderers.last(), root, host, engineEvents, asked, move, answer };
    }

    it('underlines what the daemon names on a plain hover, with a pointer, and clears off it', async () => {
        const h = await hoverHarness();
        h.move(45, 61);
        expect(h.asked.map(({ paneID, row, col }) => ({ paneID, row, col }))).toEqual([{ paneID: 'pane-1', row: 3, col: 4 }]);
        await h.answer(LINK);
        expect(h.renderer.linkUnderlines.at(-1)).toEqual(LINK);
        expect(h.host.style.cursor).toBe('pointer');
        expect(h.root.getAttribute('data-terminal-link-underline')).toBe('3:2+12');

        // Along the link: no new question.
        h.move(105, 61);
        expect(h.asked).toHaveLength(1);

        // Off it: cleared at once.
        h.move(45, 201);
        expect(h.renderer.linkUnderlines.at(-1)).toBeNull();
        expect(h.host.style.cursor).toBe('');
        expect(h.root.hasAttribute('data-terminal-link-underline')).toBe(false);
    });

    it('still hands a 1003 hover to the application, and to the engine, while it asks', async () => {
        const h = await hoverHarness({ modes: { mouseTracking: 'any', mouseFormat: 'sgr' } });
        h.move(45, 61);
        expect(h.pty.last().directInput).toEqual([esc('[<35;5;4M')]);
        expect(h.engineEvents).toEqual(['mousemove']);
        expect(h.asked).toHaveLength(1);
    });

    it('asks nothing while a button is held', async () => {
        const h = await hoverHarness();
        h.move(45, 61, 1);
        expect(h.asked).toHaveLength(0);
    });

    /**
     * #327: scrolled into history, it asks too, saying where: how far up the viewport is and the
     * rows around the cell, which the daemon finds its own copy of the row by. At the live bottom
     * it says nothing, as before.
     */
    it('asks while the viewport is in history, with where the cell is', async () => {
        const h = await hoverHarness();
        h.move(45, 61);
        expect(h.asked.at(-1)?.history).toBeUndefined();
        await h.answer(null);
        h.renderer.screenRows.set(2, 'above');
        h.renderer.screenRows.set(3, 'see https://example.com/old');
        act(() => h.renderer.scrollLines(-3));
        h.move(45, 61);
        expect(h.asked.at(-1)).toMatchObject({ row: 3, col: 4, history: { scrollOffset: 3, rowText: ['above', 'see https://example.com/old', ''] } });
        await h.answer(LINK);
        expect(h.renderer.linkUnderlines.at(-1)).toEqual(LINK);
    });

    it('says only how far up on an engine that cannot read its rows', async () => {
        const h = await hoverHarness();
        h.renderer.readsHistoryRows = false;
        act(() => h.renderer.scrollLines(-2));
        h.move(45, 61);
        expect(h.asked.at(-1)?.history).toEqual({ scrollOffset: 2 });
    });

    it('publishes where a ⌘-click in history is on the cell it hands the app', async () => {
        const h = await hoverHarness();
        h.renderer.screenRows.set(3, 'row three');
        expect(paneHandle('pane-1')?.cellAt?.(45, 61)).toEqual({ row: 3, col: 4 });
        act(() => h.renderer.scrollLines(-5));
        expect(paneHandle('pane-1')?.cellAt?.(45, 61)).toEqual({
            row: 3,
            col: 4,
            history: { scrollOffset: 5, rowText: ['', 'row three', ''] }
        });
    });

    it('takes the underline down when the engine scrolls under it', async () => {
        const h = await hoverHarness();
        h.move(45, 61);
        await h.answer(LINK);
        act(() => h.renderer.scrollLines(-3));
        expect(h.renderer.linkUnderlines.at(-1)).toBeNull();
    });

    it('takes the underline down when output rewrites its row, and not for other output', async () => {
        const h = await hoverHarness();
        // Live bytes wait for the attach replay (`ingest.ts`), as they do in the app.
        act(() => h.pty.last().replay('SNAPSHOT'));
        h.renderer.screenRows.set(3, '  https://example.com/x');
        h.move(45, 61);
        await h.answer(LINK);
        const painted = h.renderer.linkUnderlines.length;

        // The comparison runs a moment after output (`link-hover.ts`, `checkMs`).
        const landed = (): Promise<void> =>
            act(async () => {
                await vi.advanceTimersByTimeAsync(60);
            });
        h.renderer.screenRows.set(9, 'spinner frame');
        act(() => h.pty.last().output('x'));
        await landed();
        expect(h.renderer.linkUnderlines).toHaveLength(painted);
        expect(h.asked).toHaveLength(1);

        h.renderer.screenRows.set(3, 'something else');
        act(() => h.pty.last().output('y'));
        await landed();
        expect(h.renderer.linkUnderlines.at(-1)).toBeNull();
        expect(h.asked).toHaveLength(2);
    });

    it('takes the underline down when the grid changes under a still pointer', async () => {
        let width = 800;
        const h = await hoverHarness({ measure: () => ({ width, height: 480 }) });
        act(() => vi.advanceTimersByTime(RESIZE_MAX_WAIT_MS)); // mount-time size sync
        h.move(45, 61);
        await h.answer(LINK);
        expect(h.renderer.linkUnderlines.at(-1)).toEqual(LINK);

        // The pane narrows (a split, a sidebar drag): the engine is resized, the pointer is not moved.
        width = 600;
        act(() => observers.trigger());
        await act(async () => {
            await vi.advanceTimersByTimeAsync(RESIZE_MAX_WAIT_MS + 60);
        });
        expect(h.renderer.cols).toBe(60);
        expect(h.renderer.linkUnderlines.at(-1)).toBeNull();
    });

    it('drops the hover when the pane goes off screen', async () => {
        const pty = createFakePtyApi();
        const renderers = createFakeRendererFactory({ cell: { width: 10, height: 20 } });
        const asked: Array<(cells: typeof LINK | null) => void> = [];
        const probeLink = () => new Promise<typeof LINK | null>((resolve) => asked.push(resolve));
        const tree = (visible: boolean): ReactElement => (
            <TerminalPane paneID="pane-1" ptyApi={pty} focused visible={visible} createRenderer={renderers.factory} measure={box(800, 480)} probeLink={probeLink} />
        );
        const view = render(tree(true));
        await settle();
        const host = view.container.querySelector('[data-terminal-host]') as HTMLElement;
        fireEvent(host, new MouseEvent('pointermove', { clientX: 45, clientY: 61, bubbles: true }));
        await act(async () => {
            asked[0]?.(LINK);
            await Promise.resolve();
        });
        expect(renderers.last().linkUnderlines.at(-1)).toEqual(LINK);
        view.rerender(tree(false));
        expect(renderers.last().linkUnderlines.at(-1)).toBeNull();
    });

    it('asks nothing without a probe, or on an engine that cannot draw the underline', async () => {
        const none = await hoverHarness({ probe: false });
        none.move(45, 61);
        expect(none.renderer.linkUnderlines).toEqual([]);
        cleanup();

        const xterm = await hoverHarness({ drawsLinkUnderline: false });
        xterm.move(45, 61);
        expect(xterm.asked).toHaveLength(0);
    });

    /**
     * #328: a remote workspace's pane is given its own daemon's commands. They are published on
     * the pane's handle, where the app's ⌘-click finds them, and the hover asks them when no
     * `probeLink` was given, rather than asking nothing.
     */
    it('publishes linkCommands on the handle and asks them for the hover', async () => {
        const pty = createFakePtyApi();
        const renderers = createFakeRendererFactory({ cell: { width: 10, height: 20 } });
        const probeTerminalTarget = vi.fn(async () => ({ ok: true, opened: 'external', url: 'https://remote.example/', span: LINK }));
        const openTerminalTarget = vi.fn(async () => ({ ok: true }));
        const linkCommands = { probeTerminalTarget, openTerminalTarget } as unknown as TerminalLinkCommands;
        const view = render(
            <TerminalPane paneID="pane-1" ptyApi={pty} focused visible createRenderer={renderers.factory} measure={box(800, 480)} linkCommands={linkCommands} />
        );
        await settle();
        expect(paneHandle('pane-1')?.linkCommands?.()).toBe(linkCommands);
        const host = view.container.querySelector('[data-terminal-host]') as HTMLElement;
        await act(async () => {
            fireEvent(host, new MouseEvent('pointermove', { clientX: 45, clientY: 61, bubbles: true }));
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(probeTerminalTarget).toHaveBeenCalledWith({ paneID: 'pane-1', row: 3, col: 4 });
        expect(renderers.last().linkUnderlines.at(-1)).toEqual(LINK);
        expect(openTerminalTarget).not.toHaveBeenCalled();
    });

    it('publishes no linkCommands for a pane of this window\'s own daemon', async () => {
        await hoverHarness();
        expect(paneHandle('pane-1')?.linkCommands?.()).toBeUndefined();
    });
});
