/**
 * Test doubles for the terminal layer — a scripted renderer and a scripted PTY API.
 *
 * Exported (not hidden in `__tests__`) for the same reason `connection/testing.ts` is: the
 * grid and assembly work packages need to render a `TerminalPane` in jsdom, where no engine
 * can open (no canvas 2D context), so they inject `createRenderer={fakeRendererFactory()}`.
 */

import type { WsVtModes } from '@kelpi/protocol';

import type { FormFactorWindow } from '../chrome/form-factor';
import type { PtyStreamHandle, PtySubscription } from '../connection';
import { engineKeyTarget } from './renderer';
import type {
    CellSize,
    TerminalEngine,
    TerminalKeyInit,
    TerminalMatchLocation,
    TerminalRenderer,
    TerminalRendererFactory,
    TerminalRendererOptions,
    TerminalCellRun,
    TerminalSearchHighlight,
    TerminalSearchSpan,
    TerminalTheme
} from './renderer';

const decoder = new TextDecoder();

function asText(data: Uint8Array | string): string {
    return typeof data === 'string' ? data : decoder.decode(data);
}

export interface FakeRendererOptions {
    /** Cell metrics the fake reports; cols/rows are measured against these. */
    readonly cell?: CellSize;
    /** Leave `open()` pending until `settleOpen()` is called (engine-load race tests). */
    readonly deferOpen?: boolean;
    /** Reject `open()` (the "no 2D context" failure mode). */
    readonly failOpen?: boolean;
    /**
     * Reject `open()` on the first N renderers a FACTORY builds, then behave. That is the shape
     * of run-F N1: a start that dies on the shared WASM instance and comes straight up on a
     * fresh engine a moment later, which is what the pane's retry has to turn into a hiccup.
     */
    readonly failOpensBefore?: number;
    /** The error a failing `open()` rejects with; defaults to the N1 `RangeError`. */
    readonly openError?: () => Error;
    /**
     * §N35 — model the vendored engine's own `open()`, which ends with `this.focus()`.
     *
     * `Terminal.open()` creates a hidden `<textarea>` inside the host and focuses it —
     * "auto-focus so user can start typing immediately"
     * (`vendor/ghostty-web-patched/source/lib/terminal.ts:636`). It is unconditional, so it goes
     * around `shouldGrabFocus` entirely, and the fake could not express it. Off by default: only
     * the tests about who ends up with the caret ask for it.
     */
    readonly autoFocusOnOpen?: boolean;
    /**
     * Implement `onReplayApplied`, firing it on the first write after a `reset()` (which is how
     * `ingest.replay()` hands a snapshot over). Off by default, which is the shape of a renderer
     * that cannot say: the pane then treats `open()` as the moment the screen is whole.
     */
    readonly replayApplied?: boolean;
    /**
     * Put a canvas in the host on `open()`, the way the real engine does, laid out at this CSS
     * size (and twice it in device pixels). The poster (`poster.ts`) copies it on unmount.
     */
    readonly canvas?: { readonly width: number; readonly height: number };
}

export class FakeRenderer implements TerminalRenderer {
    readonly engine: TerminalEngine = 'xterm';
    cols = 80;
    rows = 24;

    /** Everything written, decoded, in order. */
    readonly writes: string[] = [];
    readonly resizes: { cols: number; rows: number }[] = [];
    /**
     * Every `resize` / `reset` / `write`, interleaved, oldest first (`resize 73x19`, `reset`,
     * `write`).
     *
     * The three lists beside this one cannot express an ORDER between themselves, and #166's
     * claim is an order claim: the engine is resized to the snapshot's grid BEFORE the snapshot is
     * applied, because a resize afterwards would re-wrap what was just painted.
     */
    readonly screenLog: string[] = [];
    readonly themes: TerminalTheme[] = [];
    /** C1 - every `dispatchKey` the key bar asked for, in order. */
    readonly keys: TerminalKeyInit[] = [];
    resets = 0;
    focusCount = 0;
    blurCount = 0;
    /**
     * §N20 — every `setSurfaceFocus` report, in order.
     *
     * A list rather than a counter because the QUESTION is which state the surface is in and
     * how it got there: `[true, false]` (focused, then the window went away) and `[false]` (a
     * background pane that never had it) are different stories about the same final cursor.
     */
    readonly surfaceFocuses: boolean[] = [];
    /** Every `setCopyOnSelect`, in order; the last one is the live state. */
    readonly copyOnSelects: boolean[] = [];
    repaints = 0;
    /** Every `revealMatch` the search overlay asked for, in order. */
    readonly revealed: TerminalMatchLocation[] = [];
    /** #306 - every `setSearchHighlight`, in order; the last one is what the layer shows. */
    readonly searchHighlights: (TerminalSearchHighlight | null)[] = [];
    private readonly searchListeners = new Set<(spans: readonly TerminalSearchSpan[]) => void>();
    disposed = false;
    opened: HTMLElement | null = null;

    readonly ready: Promise<void>;

    /** The engine was abandoned mid-flight (`poison()`); it takes no further bytes. */
    failed = false;

    /**
     * §N24 — a fake has no canvas and no WASM cell storage, so it never holds its paint.
     * Present because `TerminalRenderer` declares it.
     */
    readonly paintHeld = false;
    readonly paintHoldTimeouts = 0;

    onPaintHoldChange(): () => void {
        return () => undefined;
    }

    private readonly dataListeners = new Set<(data: string) => void>();
    private readonly bellListeners = new Set<() => void>();
    private readonly titleListeners = new Set<(title: string) => void>();
    private readonly selectionListeners = new Set<(selection: string) => void>();
    private readonly failureListeners = new Set<(error: unknown) => void>();
    /** What `selection()` reports; driven by `emitSelection` (§TERM-034). */
    private selected = '';
    private cell: CellSize;
    private settle: (() => void) | undefined;
    private fail: ((error: Error) => void) | undefined;
    private replayArmed = false;
    private readonly replayListeners = new Set<() => void>();
    /** Present only with `replayApplied` (see {@link FakeRendererOptions.replayApplied}). */
    readonly onReplayApplied?: (listener: () => void) => () => void;

    constructor(
        readonly options: TerminalRendererOptions | undefined,
        private readonly fake: FakeRendererOptions = {},
        /** Which renderer this is, counting from 1 — `failOpensBefore` reads it. */
        readonly ordinal = 1
    ) {
        this.cell = fake.cell ?? { width: 10, height: 20 };
        if (fake.replayApplied === true) {
            this.onReplayApplied = (listener: () => void): (() => void) => {
                this.replayListeners.add(listener);
                return () => this.replayListeners.delete(listener);
            };
        }
        const openError = fake.openError ?? ((): Error => new RangeError('offset is out of bounds'));
        const rejectThisOne = fake.failOpen === true || this.ordinal <= (fake.failOpensBefore ?? 0);
        if (fake.deferOpen === true) {
            this.ready = new Promise<void>((resolve, reject) => {
                this.settle = resolve;
                this.fail = reject;
            });
        } else if (rejectThisOne) {
            this.ready = Promise.reject(fake.failOpen === true ? new Error('Failed to get 2D rendering context') : openError());
            this.ready.catch(() => undefined);
        } else {
            this.ready = Promise.resolve();
        }
    }

    open(element: HTMLElement): Promise<void> {
        this.opened = element;
        const canvas = this.fake.canvas;
        if (canvas !== undefined) {
            const surface = element.ownerDocument.createElement('canvas');
            surface.width = canvas.width * 2;
            surface.height = canvas.height * 2;
            surface.style.width = `${String(canvas.width)}px`;
            surface.style.height = `${String(canvas.height)}px`;
            element.appendChild(surface);
        }
        if (this.fake.autoFocusOnOpen !== true) return this.ready;
        // The grab is the LAST thing the real `open()` does, so it happens when the engine has
        // finished coming up — not when the call is made. That ordering is the whole point: the
        // pane's own focus effect has long since run by then, which is why a release on
        // `focused === false` cannot cover this and the undo has to.
        return this.ready.then(() => {
            const area = element.ownerDocument.createElement('textarea');
            area.setAttribute('aria-label', 'Terminal input');
            element.appendChild(area);
            area.focus();
            // …and the engine's own delayed BACKUP focus (`terminal.ts:844-860`, "some browsers
            // may need this if DOM isn't fully settled"), which lands after any one-shot undo.
            setTimeout(() => area.focus(), 0);
        });
    }

    /** Resolve a deferred `open()`. */
    settleOpen(): void {
        this.settle?.();
        this.settle = undefined;
    }

    /** Reject a deferred `open()`. */
    failOpen(error = new Error('engine failed')): void {
        this.fail?.(error);
        this.fail = undefined;
    }

    write(data: Uint8Array | string): void {
        if (this.failed) return;
        this.writes.push(asText(data));
        this.screenLog.push('write');
        if (this.replayArmed) {
            this.replayArmed = false;
            for (const listener of [...this.replayListeners]) listener();
        }
        // C3: output snaps the viewport back to the live bottom, which is what both engines do
        // and the constraint the plan names (§7's spike: a scrolled-back phone view is lost on
        // the next chunk of output).
        this.setOffset(0);
        this.changeContent();
    }

    reset(): void {
        if (this.failed) return;
        this.resets += 1;
        this.screenLog.push('reset');
        this.replayArmed = this.fake.replayApplied === true;
        this.changeContent();
    }

    onEngineFailure(listener: (error: unknown) => void): () => void {
        this.failureListeners.add(listener);
        return () => this.failureListeners.delete(listener);
    }

    /**
     * The engine threw from inside itself after it was live — what `AdapterRenderer.poison()`
     * does when a ghostty-web `write()` raises `RangeError: offset is out of bounds`.
     */
    poison(error: unknown = new RangeError('offset is out of bounds')): void {
        if (this.failed) return;
        this.failed = true;
        for (const listener of [...this.failureListeners]) listener(error);
    }

    onData(listener: (data: string) => void): () => void {
        this.dataListeners.add(listener);
        return () => this.dataListeners.delete(listener);
    }

    onBell(listener: () => void): () => void {
        this.bellListeners.add(listener);
        return () => this.bellListeners.delete(listener);
    }

    onTitleChange(listener: (title: string) => void): () => void {
        this.titleListeners.add(listener);
        return () => this.titleListeners.delete(listener);
    }

    selection(): string {
        return this.selected;
    }

    onSelectionChange(listener: (selection: string) => void): () => void {
        this.selectionListeners.add(listener);
        return () => this.selectionListeners.delete(listener);
    }

    clearSelection(): void {
        if (this.selected === '') return;
        this.emitSelection('');
    }

    /**
     * C3 - every long-press, in order, in client coordinates.
     *
     * The fake has no cells, so what it selects is whatever a test put in `wordAtPoint`; empty
     * (the default) is the real "the finger landed on blank space" answer, which is the case the
     * pane must not show a Copy pill for.
     */
    readonly wordPresses: { clientX: number; clientY: number }[] = [];
    wordAtPoint = '';

    selectWordAt(clientX: number, clientY: number): boolean {
        if (this.disposed) return false;
        this.wordPresses.push({ clientX, clientY });
        this.emitSelection(this.wordAtPoint);
        return true;
    }

    // ── C3: the scroll ──────────────────────────────────────────────────────────────
    //
    // Modelled rather than merely recorded: `offset` is clamped at 0 (the live bottom) and grows
    // as the viewport goes back, exactly as both engines behave, so a test can assert where a
    // gesture LEFT the viewport instead of replaying the deltas that got it there. The top is
    // `scrollbackLines`, which a test sets to model a pane with a short history.

    /** Every `scrollLines` delta, in order - the gesture's own arithmetic, unrounded by clamping. */
    readonly scrolls: number[] = [];
    scrollToBottoms = 0;
    /** How far back the fake will let a caller scroll; the engines clamp to their scrollback. */
    scrollbackLines = 1_000;
    private offset = 0;
    private readonly scrollListeners = new Set<(offset: number) => void>();

    scrollLines(delta: number): void {
        if (this.disposed) return;
        this.scrolls.push(delta);
        this.setOffset(this.offset - delta);
    }

    scrollToBottom(): void {
        if (this.disposed) return;
        this.scrollToBottoms += 1;
        this.setOffset(0);
    }

    scrollOffset(): number {
        return this.offset;
    }

    /** What `alternateScreen()` answers; a test flips it to model a full-screen app. */
    alternate = false;
    alternateScreen(): boolean {
        return this.alternate;
    }

    onScrollChange(listener: (offset: number) => void): () => void {
        this.scrollListeners.add(listener);
        return () => this.scrollListeners.delete(listener);
    }

    /**
     * The engines' own rule, modelled: a PTY byte snaps the viewport to the bottom
     * (`vendor/ghostty-web-patched/source/lib/terminal.ts:685-688`). A test drives it with
     * `write()` like everything else, and the listener fires exactly as the engine's would.
     */
    private setOffset(next: number): void {
        const clamped = Math.max(0, Math.min(this.scrollbackLines, Math.round(next)));
        if (clamped === this.offset) return;
        this.offset = clamped;
        for (const listener of [...this.scrollListeners]) listener(clamped);
    }

    resize(cols: number, rows: number): void {
        this.cols = cols;
        this.rows = rows;
        this.resizes.push({ cols, rows });
        this.screenLog.push(`resize ${String(cols)}x${String(rows)}`);
        this.changeContent();
    }

    focus(): void {
        this.focusCount += 1;
    }

    blur(): void {
        this.blurCount += 1;
    }

    /**
     * C1 - the same rule the adapter follows, so a pane test exercises the real event path.
     *
     * The fake has no encoder, so this produces no bytes; what it DOES produce is a real
     * `keydown` on the real element, which is what the pane's capture-phase kitty interceptor
     * and the key bar's sticky-modifier interceptor are made of. Every dispatch is also recorded,
     * for the tests that only care that the bar asked for the right key.
     */
    dispatchKey(init: TerminalKeyInit): boolean {
        if (this.disposed) return false;
        const target = engineKeyTarget(this.opened);
        if (target === null) return false;
        const view = target.ownerDocument.defaultView;
        if (view === null) return false;
        this.keys.push(init);
        target.dispatchEvent(new view.KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
        return true;
    }

    /** §N20 — every surface-focus report, in order; the last one is the live state. */
    setSurfaceFocus(focused: boolean): void {
        this.surfaceFocuses.push(focused);
    }

    setCopyOnSelect(enabled: boolean): void {
        this.copyOnSelects.push(enabled);
    }

    setTheme(theme: TerminalTheme): void {
        this.themes.push(theme);
    }

    /**
     * C2 - every `setTextInputAttributes` call, in order. Empty is the desktop assertion: a
     * desktop pane must never reach the renderer for this at all.
     */
    readonly textInputAttributes: Readonly<Record<string, string | null>>[] = [];

    setTextInputAttributes(attributes: Readonly<Record<string, string | null>>): void {
        this.textInputAttributes.push(attributes);
        // …and onto a real element, so a test can assert the DOM the keyboard would read rather
        // than the call that was made. The adapter finds the engine's own textarea; the fake
        // only has one when `autoFocusOnOpen` built it, which is the case that models the engine.
        const target = this.opened?.querySelector('textarea') ?? null;
        if (target === null) return;
        for (const [name, value] of Object.entries(attributes)) {
            if (value === null) target.removeAttribute(name);
            else target.setAttribute(name, value);
        }
    }

    cellSize(): CellSize {
        return this.cell;
    }

    setCellSize(cell: CellSize): void {
        this.cell = cell;
    }

    repaint(): void {
        this.repaints += 1;
    }

    /** Every `remeasure` call, with the row adjustment it carried (`undefined` when none). */
    readonly remeasures: (number | undefined)[] = [];

    remeasure(cellHeightAdjust?: number): void {
        this.remeasures.push(cellHeightAdjust);
    }

    /**
     * B3 - every live font size change (the phone's pinch), in order.
     *
     * The cell follows it in proportion to the size the renderer was BUILT with (13 when the
     * options named none, which is `DEFAULT_FONT_SIZE`), so the pane's re-measure after a pinch
     * sees a different grid exactly as it would against a real engine.
     */
    readonly fontSizes: number[] = [];

    setFontSize(size: number): void {
        if (this.disposed) return;
        const built = this.options?.fontSize ?? 13;
        const previous = this.fontSizes.at(-1) ?? built;
        this.fontSizes.push(size);
        this.cell = { width: (this.cell.width * size) / previous, height: (this.cell.height * size) / previous };
    }

    /** Every display scale the pane handed over, in order (`display-scale.ts`). */
    readonly devicePixelRatios: number[] = [];

    setDevicePixelRatio(ratio: number): void {
        this.devicePixelRatios.push(ratio);
    }

    revealMatch(match: TerminalMatchLocation): void {
        this.revealed.push(match);
    }

    /** #303: every link underline the pane asked for, in order (`null` clears). */
    readonly linkUnderlines: Array<readonly TerminalCellRun[] | null> = [];
    /** What `setLinkUnderline` answers: false plays an engine with no layer (the xterm fallback). */
    drawsLinkUnderline = true;

    setLinkUnderline(cells: readonly TerminalCellRun[] | null): boolean {
        this.linkUnderlines.push(cells === null ? null : cells.map((cell) => ({ ...cell })));
        return this.drawsLinkUnderline;
    }

    /**
     * #303: what each screen row reads as, for the link hover. Tests write it directly, then
     * `changeContent()` to play the engine applying output.
     */
    readonly screenRows = new Map<number, string>();
    private readonly contentListeners = new Set<() => void>();

    hasHyperlinkAt(_row: number, _col: number): boolean {
        return false;
    }

    screenRowsKey(rows: readonly number[]): string | null {
        return [`${String(this.cols)}x${String(this.rows)}`, ...rows.map((row) => this.screenRows.get(row) ?? '')].join('\n');
    }

    /** #327: the shown rows around `row`, from `screenRows`; null makes it an engine that cannot read them. */
    readsHistoryRows = true;

    historyRows(row: number): readonly [string | null, string, string | null] | null {
        if (!this.readsHistoryRows) return null;
        return [this.screenRows.get(row - 1) ?? '', this.screenRows.get(row) ?? '', this.screenRows.get(row + 1) ?? ''];
    }

    onContentChange(listener: () => void): () => void {
        this.contentListeners.add(listener);
        return () => this.contentListeners.delete(listener);
    }

    /** The engine applied output (or a reset or resize): what `onContentChange` reports. */
    changeContent(): void {
        for (const listener of [...this.contentListeners]) listener();
    }

    setSearchHighlight(highlight: TerminalSearchHighlight | null): void {
        this.searchHighlights.push(highlight);
    }

    onSearchHighlightChange(listener: (spans: readonly TerminalSearchSpan[]) => void): () => void {
        this.searchListeners.add(listener);
        return () => this.searchListeners.delete(listener);
    }

    /** Test hook: announce a painted frame's highlights, as the engine does after a frame. */
    emitSearchHighlights(spans: readonly TerminalSearchSpan[]): void {
        for (const listener of [...this.searchListeners]) listener(spans);
    }

    dispose(): void {
        this.disposed = true;
        // The real engine takes its canvas out of the host when it goes.
        if (this.fake.canvas !== undefined) this.opened?.querySelector('canvas')?.remove();
        this.replayListeners.clear();
        this.dataListeners.clear();
        this.bellListeners.clear();
        this.titleListeners.clear();
        this.selectionListeners.clear();
        this.scrollListeners.clear();
        this.searchListeners.clear();
        this.failureListeners.clear();
    }

    // ── driving from a test ─────────────────────────────────────────────────────────

    /** The engine made (or cleared) a selection — what a drag does when nothing intercepts it. */
    emitSelection(selection: string): void {
        this.selected = selection;
        for (const listener of [...this.selectionListeners]) listener(selection);
    }

    /**
     * The selection goes away and NOTHING is notified.
     *
     * Not a convenience: it is what the vendored engine actually does.
     * `SelectionManager.clearSelection()` does not fire its change emitter
     * (`vendor/ghostty-web-patched/source/lib/selection-manager.ts:227`) and the mousedown that
     * starts a new selection calls it directly (`:439`), so "the highlight is gone and no
     * listener ran" is a real state a pane can be in. #81's read has to survive it.
     */
    clearSelectionSilently(): void {
        this.selected = '';
    }

    /** The user typed: what the engine would emit on `onData`. */
    emitData(data: string): void {
        for (const listener of [...this.dataListeners]) listener(data);
    }

    emitBell(): void {
        for (const listener of [...this.bellListeners]) listener();
    }

    emitTitle(title: string): void {
        for (const listener of [...this.titleListeners]) listener(title);
    }
}

export interface FakeRendererFactory {
    readonly factory: TerminalRendererFactory;
    /** Every renderer built, oldest first. */
    readonly instances: FakeRenderer[];
    last(): FakeRenderer;
}

export function createFakeRendererFactory(fake: FakeRendererOptions = {}): FakeRendererFactory {
    const instances: FakeRenderer[] = [];
    return {
        factory: (options?: TerminalRendererOptions): TerminalRenderer => {
            const renderer = new FakeRenderer(options, fake, instances.length + 1);
            instances.push(renderer);
            return renderer;
        },
        instances,
        last(): FakeRenderer {
            const renderer = instances.at(-1);
            if (renderer === undefined) throw new Error('no renderer was created');
            return renderer;
        }
    };
}

export interface FakePaneStream {
    readonly paneID: string;
    readonly subscription: PtySubscription;
    readonly handle: PtyStreamHandle;
    /** Bytes the pane sent upstream, decoded. */
    readonly input: string[];
    /** Bytes sent on the un-mirrored `inputDirect` frame: mouse reports, kitty releases (#51). */
    readonly directInput: string[];
    readonly resizes: { cols: number; rows: number; force?: boolean }[];
    unsubscribed: boolean;
    /**
     * Push a daemon replay frame at the pane.
     *
     * `grid` is the `replayGrid` frame the daemon sends immediately ahead of it (#166) — the
     * cols/rows the snapshot was serialised at. Omitted models a daemon that predates #166, which
     * is the compatibility case: no grid, no mirror, the behaviour that shipped.
     */
    replay(data: string, grid?: { cols: number; rows: number }): void;
    /** Push live output at the pane. */
    output(data: string): void;
    exit(exitCode: number | null, signal?: string): void;
    resync(reason?: string): void;
    /**
     * Push a `pane-modes` update at the pane (§TERM-037). Partial: only the members a test
     * cares about, on top of "nothing set".
     */
    modes(modes: Partial<WsVtModes>): void;
}

export interface FakePtyApi {
    subscribe(paneID: string, subscription: PtySubscription): PtyStreamHandle;
    /** Every subscribe call, oldest first — a re-attach after eviction appends a new entry. */
    readonly streams: FakePaneStream[];
    last(): FakePaneStream;
}

const encoder = new TextEncoder();

export function createFakePtyApi(): FakePtyApi {
    const streams: FakePaneStream[] = [];
    const api: FakePtyApi = {
        subscribe(paneID: string, subscription: PtySubscription): PtyStreamHandle {
            const input: string[] = [];
            const directInput: string[] = [];
            const resizes: { cols: number; rows: number; force?: boolean }[] = [];
            const stream: FakePaneStream = {
                paneID,
                subscription,
                input,
                directInput,
                resizes,
                unsubscribed: false,
                handle: {
                    paneID,
                    write(data: Uint8Array | string): void {
                        input.push(asText(data));
                    },
                    writeDirect(data: Uint8Array | string): void {
                        directInput.push(asText(data));
                    },
                    resize(cols: number, rows: number, force?: boolean): void {
                        // #166: `force` is "send it even though the numbers have not changed",
                        // which is a claim on the PTY rather than a measurement. The fake has no
                        // short circuit to bypass, so it records the flag instead of acting on it.
                        resizes.push({ cols, rows, ...(force === true ? { force: true } : {}) });
                    },
                    ack(): void {
                        /* the fake has no flow control */
                    },
                    get unacked(): number {
                        return 0;
                    },
                    unsubscribe(): void {
                        stream.unsubscribed = true;
                    }
                },
                replay(data: string, grid?: { cols: number; rows: number }): void {
                    const bytes = encoder.encode(data);
                    if (subscription.onReplay !== undefined) subscription.onReplay(bytes, grid);
                    else subscription.onData(bytes);
                },
                output(data: string): void {
                    subscription.onData(encoder.encode(data));
                },
                exit(exitCode: number | null, signal?: string): void {
                    subscription.onExit?.(exitCode, signal);
                },
                resync(reason = 'flow-control'): void {
                    subscription.onResync?.(reason);
                },
                modes(modes: Partial<WsVtModes>): void {
                    subscription.onModes?.({
                        applicationCursorKeys: false,
                        bracketedPaste: false,
                        mouseTracking: 'none',
                        mouseFormat: 'x10',
                        kittyKeyboardFlags: 0,
                        ...modes
                    });
                }
            };
            streams.push(stream);
            return stream.handle;
        },
        streams,
        last(): FakePaneStream {
            const stream = streams.at(-1);
            if (stream === undefined) throw new Error('no pane stream was subscribed');
            return stream;
        }
    };
    return api;
}

/** jsdom has no `ResizeObserver`; install a controllable one for a test file. */
export interface FakeResizeObservers {
    /** Fire every observer's callback (as a resize would). */
    trigger(): void;
    readonly observed: Element[];
    restore(): void;
}

export function installFakeResizeObserver(): FakeResizeObservers {
    const callbacks: (() => void)[] = [];
    const observed: Element[] = [];
    const original = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;

    class StubResizeObserver {
        constructor(private readonly callback: () => void) {
            callbacks.push(() => this.callback());
        }
        observe(element: Element): void {
            observed.push(element);
        }
        unobserve(): void {
            /* no-op */
        }
        disconnect(): void {
            /* no-op */
        }
    }

    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = StubResizeObserver;
    return {
        trigger(): void {
            for (const callback of [...callbacks]) callback();
        },
        observed,
        restore(): void {
            (globalThis as { ResizeObserver?: unknown }).ResizeObserver = original;
        }
    };
}

// ── a phone with a software keyboard (C2) ───────────────────────────────────────────

/**
 * A `FormFactorWindow` that answers `phone` and whose visual viewport a test can drive.
 *
 * Shared between `keyboard-inset.test.ts` and `TerminalPane.keyboard.test.tsx` because both need
 * exactly the same thing and it is the only way to have a software keyboard at all off a device:
 * jsdom has no layout, no `visualViewport` worth the name and no keyboard. `raiseKeyboard` models
 * what iOS actually does - the viewport shrinks over several ANIMATION frames, each one firing
 * `resize` - which is the input the settle rule exists to absorb.
 */
export interface FakePhoneWindow extends FormFactorWindow {
    /** How far the document has been scrolled, which C7's guard reads (`window.scrollY`). */
    readonly scrollY: number;
    /** What C7's guard calls to ask for the app back at the top of the window. */
    scrollTo(x: number, y: number): void;
    /** Shrink the viewport to `innerHeight - inset` over `frames` resize events. */
    raiseKeyboard(inset: number, frames?: number): void;
    /** Restore it, over `frames` resize events. */
    lowerKeyboard(frames?: number): void;
    /**
     * Take `inset` px off the LAYOUT viewport, in one step, the way Android Chrome does when it
     * catches up with the keyboard at the end of the animation (C6). `0` puts it back.
     *
     * Fires the window's own `resize` and the visual viewport's, because Chrome fires both: the
     * pane's form-factor watcher hears the first and its keyboard watcher the second, and the
     * inset the second one computes is `innerHeight - viewport.height`, i.e. zero once the layout
     * viewport has come down to meet the visual one.
     */
    shrinkWindow(inset: number): void;
    /**
     * Take `inset` px off BOTH viewports together, over `frames` events, which is what Chrome 108+
     * does under C7's `interactive-widget=resizes-content` (`packages/client/index.html`): the
     * layout viewport is shortened by the keyboard, so the app's own box is already the space
     * above it and `readSoftKeyboardInset` never leaves zero. Each frame fires the window's
     * `resize` and the viewport's, because a shorter layout viewport is both.
     */
    raiseKeyboardResizingContent(inset: number, frames?: number): void;
    /**
     * Fire a visual-viewport `scroll` that moves nothing, which iOS does freely while a field is
     * focused. The inset is unchanged, so nothing should follow from it.
     */
    scrollViewport(): void;
    /**
     * Scroll the visual viewport down inside the layout one by `offsetTop` px and fire `scroll`,
     * which is what Chrome does under `resizes-visual` to keep the focused element in view (C7,
     * owner device round 5) and what iOS does to reveal a focused field.
     */
    scrollViewportTo(offsetTop: number): void;
    /**
     * Scroll the DOCUMENT instead, which is the shape iOS uses to reveal a focused field even
     * under `overflow: hidden`. Fires the window's `scroll` and the viewport's.
     */
    scrollDocumentTo(scrollTop: number): void;
    /** How many times something called `scrollTo` on this window. */
    scrollCalls(): number;
    /** Every `resize` event the viewport has fired since the window was made. */
    viewportEvents(): number;
    /** Live listener count, so a test can pin that a desktop pane subscribes to nothing. */
    listenerCount(): number;
    /** Flip `(pointer: coarse)`, as pairing a Bluetooth mouse to an iPad does. */
    setPointer(next: boolean): void;
}

/** iPhone 14/15 in CSS px - the device MOBILE-PLAN.md names, and the audit's phone viewport. */
export const FAKE_PHONE_VIEWPORT = { width: 390, height: 844 };

export function createFakePhoneWindow(
    init: { width?: number; height?: number; coarse?: boolean; honoursScrollTo?: boolean } = {}
): FakePhoneWindow {
    const width = init.width ?? FAKE_PHONE_VIEWPORT.width;
    const height = init.height ?? FAKE_PHONE_VIEWPORT.height;
    // Whether `scrollTo(0, 0)` actually puts the visual viewport back. Both answers are real:
    // Firefox sets both viewport offsets, and whether Chrome does is its own open issue
    // (WICG/visual-viewport#61), so C7's guard is written not to depend on the answer and the
    // tests drive a window that grants it and one that refuses.
    const honoursScrollTo = init.honoursScrollTo ?? true;
    let coarse = init.coarse ?? true;
    let viewportHeight = height;
    let windowHeight = height;
    let viewportOffsetTop = 0;
    let documentScrollTop = 0;
    let scrollCalls = 0;
    let fired = 0;
    const media = new Set<() => void>();
    const windowResize = new Set<() => void>();
    const windowScroll = new Set<() => void>();
    const viewportListeners = new Map<string, Set<() => void>>();
    const bucket = (type: string): Set<() => void> => {
        const existing = viewportListeners.get(type);
        if (existing !== undefined) return existing;
        const created = new Set<() => void>();
        viewportListeners.set(type, created);
        return created;
    };
    const fire = (type: string): void => {
        fired += 1;
        for (const listener of [...bucket(type)]) listener();
    };

    const step = (target: number, frames: number): void => {
        const from = viewportHeight;
        const count = Math.max(1, frames);
        for (let index = 1; index <= count; index += 1) {
            viewportHeight = Math.round(from + ((target - from) * index) / count);
            fire('resize');
        }
    };

    return {
        innerWidth: width,
        get innerHeight(): number {
            return windowHeight;
        },
        visualViewport: {
            width,
            get height(): number {
                return viewportHeight;
            },
            get offsetTop(): number {
                return viewportOffsetTop;
            },
            addEventListener(type: string, listener: () => void): void {
                bucket(type).add(listener);
            },
            removeEventListener(type: string, listener: () => void): void {
                bucket(type).delete(listener);
            }
        },
        get scrollY(): number {
            return documentScrollTop;
        },
        scrollTo(_x: number, _y: number): void {
            scrollCalls += 1;
            // The document scroll is `scrollTo`'s own business in every engine, so it always
            // comes back. The visual viewport's offset is the disputed half.
            const moved = documentScrollTop !== 0 || (honoursScrollTo && viewportOffsetTop !== 0);
            documentScrollTop = 0;
            if (honoursScrollTo) viewportOffsetTop = 0;
            if (moved) fire('scroll');
        },
        location: { search: '' },
        matchMedia(query: string) {
            return {
                get matches(): boolean {
                    return query === '(pointer: coarse)' ? coarse : false;
                },
                addEventListener(_type: 'change', listener: () => void): void {
                    media.add(listener);
                },
                removeEventListener(_type: 'change', listener: () => void): void {
                    media.delete(listener);
                }
            };
        },
        addEventListener(type: string, listener: () => void): void {
            if (type === 'resize') windowResize.add(listener);
            if (type === 'scroll') windowScroll.add(listener);
        },
        removeEventListener(type: string, listener: () => void): void {
            windowResize.delete(listener);
            windowScroll.delete(listener);
        },
        raiseKeyboard(inset: number, frames = 15): void {
            step(height - inset, frames);
        },
        lowerKeyboard(frames = 15): void {
            step(height, frames);
        },
        shrinkWindow(inset: number): void {
            windowHeight = height - inset;
            for (const listener of [...windowResize]) listener();
            fire('resize');
        },
        raiseKeyboardResizingContent(inset: number, frames = 15): void {
            const count = Math.max(1, frames);
            for (let index = 1; index <= count; index += 1) {
                const taken = Math.round((inset * index) / count);
                windowHeight = height - taken;
                viewportHeight = height - taken;
                for (const listener of [...windowResize]) listener();
                fire('resize');
            }
        },
        scrollViewport(): void {
            fire('scroll');
        },
        scrollViewportTo(offsetTop: number): void {
            viewportOffsetTop = offsetTop;
            fire('scroll');
        },
        scrollDocumentTo(scrollTop: number): void {
            documentScrollTop = scrollTop;
            for (const listener of [...windowScroll]) listener();
            fire('scroll');
        },
        scrollCalls(): number {
            return scrollCalls;
        },
        viewportEvents(): number {
            return fired;
        },
        listenerCount(): number {
            let total = media.size + windowResize.size + windowScroll.size;
            for (const set of viewportListeners.values()) total += set.size;
            return total;
        },
        setPointer(next: boolean): void {
            coarse = next;
            for (const listener of [...media]) listener();
        }
    };
}
