/**
 * Assembly tests for the GUI file-open routes, the Help overlay and the ••• menu
 * (CONT-120…122, APP-020/APP-027/APP-053/APP-054/APP-103, TERM-052).
 *
 * The same shape as `App.test.tsx`: the whole client against a scripted daemon socket, so what
 * is asserted is the wire traffic a gesture actually produces — not that a handler was called.
 */

import { decodePtyFrame, PTY_FRAME_TYPES, type JsonObject } from '@kelpi/protocol';
import { createStore as createDaemonStore, emptyDaemonState } from '@kelpi/daemon/store';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';
import { completeHandshake, createFakeSocketFactory, type FakeWebSocket } from './connection';
import { contentState } from './content/testing';
import { createKelpiRuntime, createKelpiStore, type KelpiRuntime } from './state';
import { createFakeRendererFactory } from './terminal/testing';
import { paneHandle, registerTerminalPane, type TerminalLinkCommands } from './terminal/pane-registry';

// jsdom's `Location` is unforgeable, so the menu row is tested through its seam.
vi.mock('./app/reload', () => ({ restartUI: vi.fn() }));
import { restartUI } from './app/reload';

const W1 = 'AAAAAAAA-0000-4000-8000-000000000001';
const PANE_A = 'DDDDDDDD-0000-4000-8000-000000000001';
const PANE_MD = 'DDDDDDDD-0000-4000-8000-000000000002';
const NOW = 1_755_500_000_000;

function snapshotState(options: { markdown?: 'preview' | 'external' } = {}): JsonObject {
    const store = createDaemonStore(emptyDaemonState('/Users/test'));
    store.dispatch({
        type: 'create-workspace',
        id: W1,
        paneID: PANE_A,
        name: 'dev',
        color: 'blue',
        now: NOW
    });
    if (options.markdown !== undefined) {
        store.dispatch({
            type: 'open-markdown-pane',
            workspaceID: W1,
            paneID: PANE_MD,
            filePath: '/repo/README.md',
            now: NOW
        });
    }
    if (options.markdown === 'external') {
        store.dispatch({
            type: 'set-markdown-editing',
            workspaceID: W1,
            paneID: PANE_MD,
            editing: true,
            externalEditorCommand: "/usr/bin/env PATH='/bin' nvim '/repo/README.md'"
        });
    }
    return store.getState() as unknown as JsonObject;
}

interface Harness {
    readonly runtime: KelpiRuntime;
    readonly renderers: ReturnType<typeof createFakeRendererFactory>;
    socket(): FakeWebSocket;
    sent(): Record<string, unknown>[];
    commands(): Record<string, unknown>[];
    lastCommand(name: string): Record<string, unknown> | undefined;
    /** Answer the newest in-flight command with `{ok:true, ...extra}`. */
    reply(extra: Record<string, unknown>): void;
}

function setup(options: { markdown?: 'preview' | 'external' } = {}): Harness {
    const sockets = createFakeSocketFactory();
    const store = createKelpiStore();
    const runtime = createKelpiRuntime({
        url: 'ws://daemon.test/ws',
        token: 'tok',
        socketFactory: sockets.factory,
        store,
        notifications: null,
        tokenStorage: null,
        heartbeatIntervalMs: 0,
        backoff: { initialMs: 10, maxMs: 10, factor: 1, jitter: 0 }
    });
    const renderers = createFakeRendererFactory();
    render(<App runtime={runtime} createRenderer={renderers.factory} />);
    act(() => {
        completeHandshake(sockets.last(), { state: snapshotState(options) });
    });

    const sent = (): Record<string, unknown>[] => sockets.last().messages();
    const commandFrames = (): Record<string, unknown>[] =>
        sent().filter((message) => message['type'] === 'command');
    return {
        runtime,
        renderers,
        socket: () => sockets.last(),
        sent,
        commands: () => commandFrames().map((message) => message['payload'] as Record<string, unknown>),
        lastCommand: (name) =>
            [...commandFrames()]
                .reverse()
                .map((message) => message['payload'] as Record<string, unknown>)
                .find((payload) => payload['command'] === name),
        reply(extra) {
            const frame = [...commandFrames()].reverse()[0];
            if (frame === undefined) throw new Error('no command in flight');
            act(() => {
                sockets.last().emit({ type: 'command-reply', id: frame['id'], reply: { ok: true, ...extra } });
            });
        }
    };
}

function drop(node: Element, entries: Record<string, string>, files = 0): void {
    const dataTransfer = {
        types: Object.keys(entries).concat(files > 0 ? ['Files'] : []),
        files: { length: files },
        dropEffect: 'none',
        getData: (format: string) => entries[format] ?? ''
    };
    fireEvent.drop(node, { dataTransfer });
}

afterEach(cleanup);

describe('drag-and-drop a markdown file (CONT-121 / APP-103)', () => {
    it('opens a dropped .md path through the `open` verb', () => {
        const h = setup();
        drop(screen.getByTestId('kelpi-app'), { 'text/uri-list': 'file:///repo/README.md' });
        expect(h.lastCommand('open')).toMatchObject({ command: 'open', path: '/repo/README.md', focus: true });
    });

    it('opens a dropped .csv path through the same `open` verb (#324)', () => {
        const h = setup();
        drop(screen.getByTestId('kelpi-app'), { 'text/uri-list': 'file:///repo/sales.csv' });
        expect(h.lastCommand('open')).toMatchObject({ command: 'open', path: '/repo/sales.csv', focus: true });
    });

    it('opens a dropped image path through the same `open` verb (§12)', () => {
        const h = setup();
        drop(screen.getByTestId('kelpi-app'), { 'text/uri-list': 'file:///repo/photo.png' });
        expect(h.lastCommand('open')).toMatchObject({ command: 'open', path: '/repo/photo.png', focus: true });
    });

    it('refuses a drop it cannot open with a toast rather than silence', async () => {
        const h = setup();
        drop(screen.getByTestId('kelpi-app'), { 'text/uri-list': 'file:///repo/archive.zip' });
        expect(h.lastCommand('open')).toBeUndefined();
        await waitFor(() => {
            expect(document.body.textContent).toContain('not a .md, .csv, .tsv or image file');
        });
    });

    it('explains a pathless File drop and points at ⌘O', async () => {
        const h = setup();
        drop(screen.getByTestId('kelpi-app'), {}, 1);
        expect(h.lastCommand('open')).toBeUndefined();
        await waitFor(() => {
            expect(document.body.textContent).toContain('⌘O');
        });
    });

    it('classifies a file-shaped drag, and PAINTS nothing for it (TERM-041 / H20)', () => {
        setup();
        const app = screen.getByTestId('kelpi-app');
        fireEvent.dragEnter(app, { dataTransfer: { types: ['application/x-kelpi-pane'], files: { length: 0 } } });
        expect(app.dataset['dropActive']).toBe('false');
        fireEvent.dragEnter(app, { dataTransfer: { types: ['Files'], files: { length: 1 } } });
        expect(app.dataset['dropActive']).toBe('true');
        /*
         * H20 — and there is no overlay, in either state. `ContentView.swift:598-607` takes the
         * drop with `isTargeted: nil`, i.e. with the binding that would paint something
         * explicitly absent, and `SurfaceView.swift:660-666` paints nothing either: the OS drag
         * image is the whole feedback the shipped app gives. What the port drew instead was a
         * full-window wash with a dashed accent border and a "Drop a .md file to open it" chip —
         * on ANY file-shaped drag, including one headed for a terminal pane, where a dropped
         * file types its escaped path (§TERM-040) and the caption was simply wrong.
         */
        expect(screen.queryByTestId('drop-overlay')).toBeNull();
        expect(document.body.textContent).not.toContain('Drop a .md file');
        fireEvent.dragLeave(app);
        fireEvent.dragLeave(app);
        expect(app.dataset['dropActive']).toBe('false');
        expect(screen.queryByTestId('drop-overlay')).toBeNull();
    });
});

describe('⌘O (CONT-120 / APP-020)', () => {
    it('prompts for a path in a browser and sends `open`', () => {
        const h = setup();
        const prompt = vi.spyOn(globalThis, 'prompt').mockReturnValue('  /repo/NOTES.md ');
        fireEvent.keyDown(window, { code: 'KeyO', key: 'o', metaKey: true });
        expect(prompt).toHaveBeenCalledWith(expect.stringContaining('Choose a Markdown, CSV or image file to open'));
        expect(h.lastCommand('open')).toMatchObject({ path: '/repo/NOTES.md' });
        prompt.mockRestore();
    });

    it('sends nothing when the prompt is cancelled', () => {
        const h = setup();
        const prompt = vi.spyOn(globalThis, 'prompt').mockReturnValue(null);
        fireEvent.keyDown(window, { code: 'KeyO', key: 'o', metaKey: true });
        expect(h.lastCommand('open')).toBeUndefined();
        prompt.mockRestore();
    });
});

describe('the shell’s menu relay (`menu-command`)', () => {
    it('opens Help when the shell’s Help menu fires', async () => {
        const h = setup();
        act(() => {
            h.socket().emit({ type: 'menu-command', command: 'help' });
        });
        await waitFor(() => {
            expect(screen.getByTestId('help-overlay')).toBeTruthy();
        });
    });

    it('ignores a relay addressed to a DIFFERENT shell window', () => {
        const h = setup();
        act(() => {
            h.socket().emit({ type: 'menu-command', command: 'help', windowID: 'someone-elses-window' });
        });
        expect(screen.queryByTestId('help-overlay')).toBeNull();
    });

    /**
     * §WS-001: View ▸ Toggle Sidebar. The shell has no preload, so the native menu row reaches
     * the sidebar the same way ⌘O reaches the file picker — and it lands on the same
     * `act.toggleSidebar` the ⌘⇧S chord and the top-bar button use.
     */
    it('hides and shows the sidebar when the shell’s View menu fires', async () => {
        const h = setup();
        expect(screen.getByTestId('sidebar-slot').getAttribute('data-sidebar-phase')).toBe('open');

        act(() => {
            h.socket().emit({ type: 'menu-command', command: 'toggle-sidebar' });
        });
        // It leaves by SLIDING: the panel is still mounted, on its way out, with the slot it
        // pushes the pane grid by already collapsed.
        await waitFor(() => {
            expect(screen.getByTestId('sidebar-slot').getAttribute('data-sidebar-phase')).toBe('closing');
        });
        expect(screen.getByTestId('sidebar-slot').style.width).toBe('0px');
        await waitFor(() => {
            expect(screen.queryByTestId('sidebar-slot')).toBeNull();
        });

        act(() => {
            h.socket().emit({ type: 'menu-command', command: 'toggle-sidebar' });
        });
        await waitFor(() => {
            expect(screen.getByTestId('sidebar-slot').getAttribute('data-sidebar-phase')).toBe('open');
        });
    });

    it('ignores a sidebar toggle addressed to a different shell window', () => {
        const h = setup();
        act(() => {
            h.socket().emit({
                type: 'menu-command',
                command: 'toggle-sidebar',
                windowID: 'someone-elses-window'
            });
        });
        expect(screen.getByTestId('sidebar-slot').getAttribute('data-sidebar-phase')).toBe('open');
    });

    /**
     * §APP-025 / §WS-152: View ▸ Toggle Inspector, the second row in the same submenu. It lands
     * on `act.toggleInspector` — the same state ⌘I, the top-bar button and the ••• menu's
     * Show/Hide Inspector write.
     */
    it('opens and closes the inspector when the shell’s View menu fires', async () => {
        const h = setup();
        expect(screen.queryByTestId('inspector-slot')).toBeNull();

        act(() => {
            h.socket().emit({ type: 'menu-command', command: 'toggle-inspector' });
        });
        expect(await screen.findByTestId('inspector')).toBeTruthy();
        // Wait for the slide to SETTLE before reversing it: a panel still in `opening` has never
        // reached the open geometry, so hiding it lands straight on `hidden` with nothing to
        // play out (`sidebar-reveal.ts`'s mid-flight reversal rule). That is correct behaviour
        // and it is not what this test is about.
        await waitFor(() => {
            expect(screen.getByTestId('inspector-slot').getAttribute('data-inspector-phase')).toBe(
                'open'
            );
        });

        act(() => {
            h.socket().emit({ type: 'menu-command', command: 'toggle-inspector' });
        });
        // §APP-066: it leaves by SLIDING, so it is still mounted on the way out.
        await waitFor(() => {
            expect(screen.getByTestId('inspector-slot').getAttribute('data-inspector-phase')).toBe(
                'closing'
            );
        });
        await waitFor(() => {
            expect(screen.queryByTestId('inspector-slot')).toBeNull();
        });
    });

    it('ignores an inspector toggle addressed to a different shell window', () => {
        const h = setup();
        act(() => {
            h.socket().emit({
                type: 'menu-command',
                command: 'toggle-inspector',
                windowID: 'someone-elses-window'
            });
        });
        expect(screen.queryByTestId('inspector-slot')).toBeNull();
    });

    /**
     * §APP-018: File ▸ New Workspace. The shipped app's ⌘N is `showNewWorkspaceSheet()`, and the
     * menu row is the same gesture by another route — so it must open the SHEET and send no
     * `workspace-create` of its own.
     */
    it('opens the New Workspace sheet when the shell’s File menu fires', async () => {
        const h = setup();
        expect(screen.queryByTestId('new-workspace-form')).toBeNull();

        act(() => {
            h.socket().emit({ type: 'menu-command', command: 'new-workspace' });
        });

        await waitFor(() => {
            expect(screen.getByTestId('new-workspace-form')).toBeTruthy();
        });
        expect(h.lastCommand('workspace-create')).toBeUndefined();
    });

    it('ignores a New Workspace relay addressed to a different shell window', () => {
        const h = setup();
        act(() => {
            h.socket().emit({
                type: 'menu-command',
                command: 'new-workspace',
                windowID: 'someone-elses-window'
            });
        });
        expect(screen.queryByTestId('new-workspace-form')).toBeNull();
    });
});

describe('Help (APP-027 / APP-063)', () => {
    it('⌘? toggles the overlay, and it lists live shortcuts', async () => {
        setup();
        fireEvent.keyDown(window, { code: 'Slash', key: '?', metaKey: true, shiftKey: true });
        const overlay = await screen.findByTestId('help-overlay');
        expect(overlay.textContent).toContain('Keyboard Shortcuts');
        const splitRow = document.querySelector('[data-help-action="split_right"]');
        expect(splitRow?.textContent).toContain('⌘D');
        fireEvent.keyDown(window, { code: 'Slash', key: '/', metaKey: true });
        await waitFor(() => {
            expect(screen.queryByTestId('help-overlay')).toBeNull();
        });
    });
});

describe('the ••• title-bar menu (APP-052/053/054)', () => {
    it('opens with Settings, the state-reflecting Inspector item, Help and Restart Socket Server', () => {
        setup();
        fireEvent.click(screen.getByTestId('titlebar-menu-toggle'));
        const menu = screen.getByTestId('context-menu');
        const labels = [...menu.querySelectorAll('[data-menu-item]')].map((node) =>
            (node.querySelector('span.flex-1')?.textContent ?? '').trim()
        );
        expect(labels).toContain('Settings…');
        expect(labels).toContain('Show Inspector');
        expect(labels).toContain('Kelpi Help');
        expect(labels).toContain('Restart Socket Server');
        expect(labels).toContain('Restart UI');
        // A browser client never shows the two rows only a desktop shell can honour.
        expect(labels).not.toContain('Install CLI');
        expect(labels).not.toContain('Check for Updates…');
    });

    it('Restart Socket Server sends the verb and reports where it came back up', async () => {
        const h = setup();
        fireEvent.click(screen.getByTestId('titlebar-menu-toggle'));
        fireEvent.click(screen.getByText('Restart Socket Server'));
        expect(h.lastCommand('restart-control-server')).toMatchObject({
            command: 'restart-control-server'
        });
        h.reply({ socket_path: '/tmp/sandbox/kelpid.sock' });
        await waitFor(() => {
            expect(document.body.textContent).toContain('/tmp/sandbox/kelpid.sock');
        });
    });

    it('Kelpi Help opens the overlay', async () => {
        setup();
        fireEvent.click(screen.getByTestId('titlebar-menu-toggle'));
        fireEvent.click(screen.getByText('Kelpi Help'));
        expect(await screen.findByTestId('help-overlay')).toBeTruthy();
    });

    it('Restart UI reloads the renderer and asks the daemon for nothing', () => {
        const h = setup();
        fireEvent.click(screen.getByTestId('titlebar-menu-toggle'));
        fireEvent.click(screen.getByText('Restart UI'));
        expect(restartUI).toHaveBeenCalledTimes(1);
        // A reload is the client's own business: no verb goes over the socket for it.
        expect(h.lastCommand('restart-control-server')).toBeUndefined();
    });
});

/**
 * ⌘-click on a terminal cell (CONT-122 / TERM-052, #83).
 *
 * There was no test for this at all, which is how "⌘-click does nothing in a Codex pane" got as
 * far as a user report: the sequencing that has to hold before the daemon is even asked (the
 * root's capture-phase handler fires, the pane is identified, the pane's live grid is consulted,
 * the pixel is divided into a CELL) was only ever exercised by the audit's `cmd-click-path` step,
 * which asserts the OUTCOME and cannot say which link in the chain broke.
 *
 * jsdom gives every element a zero-size box, so the grid has to be staged: the host is given a
 * measurable `clientWidth`/`clientHeight` (which is what `measureGeometry` divides by the
 * engine's cell metrics to publish cols/rows) and a `getBoundingClientRect` (which is what
 * `cellFromPoint` measures the click against). Both are the real code paths; only the numbers
 * are supplied.
 */
describe('⌘-click a terminal cell (CONT-122 / TERM-052)', () => {
    const HOST = { width: 800, height: 340 };
    /** The fake engine's cell, and therefore an 80 × 17 grid in the box staged below. */
    const CELL = { width: 10, height: 20 };

    /** Stage a measurable grid on PANE_A's terminal host and wait for the pane to publish it. */
    async function grid(size: { width: number; height: number } = HOST): Promise<HTMLElement> {
        const host = document.querySelector<HTMLElement>(`[data-pane-id="${PANE_A}"] [data-terminal-host]`);
        if (host === null) throw new Error('the shell pane has no terminal host');
        Object.defineProperty(host, 'clientWidth', { configurable: true, value: size.width });
        Object.defineProperty(host, 'clientHeight', { configurable: true, value: size.height });
        host.getBoundingClientRect = () =>
            ({ left: 0, top: 0, right: size.width, bottom: size.height, x: 0, y: 0, ...size }) as DOMRect;
        // jsdom has no ResizeObserver, so the pane listens for `resize` instead (TerminalPane).
        await act(async () => {
            window.dispatchEvent(new Event('resize'));
            await new Promise((resolve) => setTimeout(resolve, 150));
        });
        // `data-terminal-cell` is published by the same pass that publishes cols/rows, so its
        // presence is the proof the geometry the click will be divided by actually exists. The
        // attribute selector is load-bearing: the pane's OWN root carries it, and the grid wraps
        // that in a container with the same `data-pane-id`.
        await waitFor(() => {
            const cell = document
                .querySelector(`[data-pane-id="${PANE_A}"][data-terminal-cell]`)
                ?.getAttribute('data-terminal-cell');
            if (cell === null || cell === undefined || cell === '') {
                throw new Error('the pane has not published its cell metrics');
            }
            expect(cell).toBe(`${CELL.width.toFixed(2)}x${CELL.height.toFixed(2)}`);
        });
        return host;
    }

    it('sends open-terminal-target for the cell the pixel landed in', async () => {
        const h = setup();
        const host = await grid();

        // Down the middle of the box. `cellFromPoint` is `floor(offset / size * count)`, and
        // the grid staged above is 800/10 = 80 columns by 340/20 = 17 rows.
        fireEvent.click(host, { metaKey: true, button: 0, clientX: HOST.width / 2, clientY: HOST.height / 2 });

        expect(h.lastCommand('open-terminal-target')).toMatchObject({
            command: 'open-terminal-target',
            pane_id: PANE_A,
            col: 40,
            row: 8
        });
        // At the live bottom there is nothing to say about history (#327).
        expect(h.lastCommand('open-terminal-target')).not.toHaveProperty('scroll_offset');
        expect(h.lastCommand('open-terminal-target')).not.toHaveProperty('row_text');
    });

    /**
     * #327: scrolled into history, the cell the pane hands over says where, and the daemon's
     * `history-moved` (it could not find that row again) gets a word, like the other refusals.
     */
    it('sends where a ⌘-click in history is, and says why when the daemon cannot find the row', async () => {
        const h = setup();
        const host = await grid();
        const own = paneHandle(PANE_A);
        if (own === null) throw new Error('the shell pane published no handle');
        const rowText = ['above', 'see https://example.com/old', 'below'];
        registerTerminalPane(PANE_A, { ...own, cellAt: () => ({ row: 2, col: 6, history: { scrollOffset: 40, rowText } }) });
        fireEvent.click(host, { metaKey: true, button: 0, clientX: 100, clientY: 100 });
        expect(h.lastCommand('open-terminal-target')).toMatchObject({ pane_id: PANE_A, row: 2, col: 6, scroll_offset: 40, row_text: rowText });
        await act(async () => {
            h.reply({ opened: 'none', reason: 'history-moved', scroll_offset: 40 });
            await Promise.resolve();
        });
        expect(await screen.findByText(/no longer lines up/)).toBeDefined();
    });

    /**
     * A daemon older than history clicks ignores the two fields and reads its live screen's row,
     * so its answer is about a different line. It echoes no `scroll_offset`, and the window opens
     * nothing and says why rather than opening that other line's link.
     */
    it('opens nothing from a daemon that ignored where the click in history was', async () => {
        const h = setup();
        const host = await grid();
        const open = vi.fn();
        vi.stubGlobal('open', open);
        const own = paneHandle(PANE_A);
        if (own === null) throw new Error('the shell pane published no handle');
        registerTerminalPane(PANE_A, { ...own, cellAt: () => ({ row: 2, col: 6, history: { scrollOffset: 40 } }) });
        fireEvent.click(host, { metaKey: true, button: 0, clientX: 100, clientY: 100 });
        await act(async () => {
            h.reply({ opened: 'external', url: 'https://example.com/live-screen-row' });
            await Promise.resolve();
        });
        expect(open).not.toHaveBeenCalled();
        expect(await screen.findByText(/older than this window/)).toBeDefined();
        vi.unstubAllGlobals();
    });

    /**
     * A real pane's box is never a whole number of cells: the grid is `floor(box / cell)` and the
     * remainder sits along the bottom and right edges. Dividing the BOX by rows and columns
     * stretched every cell by a share of that remainder, so the error grew toward the bottom of
     * the pane, where an agent's newest output (and its links) sits. A click in the top part of a
     * link on a low row asked the daemon about the row above, and nothing opened until the click
     * happened to land lower in the glyph.
     */
    it('measures the cell against the painted grid, not the box with its remainder', async () => {
        const h = setup();
        // 80 × 17 cells of 10 × 20, with 5px and 15px left over.
        const host = await grid({ width: 805, height: 355 });

        // Two pixels into the last row's top edge, one into the last column's left edge.
        fireEvent.click(host, { metaKey: true, button: 0, clientX: 79 * CELL.width + 1, clientY: 16 * CELL.height + 2 });

        expect(h.lastCommand('open-terminal-target')).toMatchObject({ col: 79, row: 16 });
    });

    /**
     * #303: a plain hover asks the same daemon the same question, as `probe-terminal-target`,
     * for the cell a ⌘-click at the same pixel would name, and opens nothing.
     */
    it('asks what a ⌘-click would open when the pointer moves onto a cell, without the click', async () => {
        const h = setup();
        const host = await grid({ width: 805, height: 355 });

        // jsdom has no `PointerEvent`: a real `MouseEvent` under the pointer event's name.
        fireEvent(host, new MouseEvent('pointermove', { bubbles: true, clientX: 79 * CELL.width + 1, clientY: 16 * CELL.height + 2 }));

        expect(h.lastCommand('probe-terminal-target')).toMatchObject({
            command: 'probe-terminal-target',
            pane_id: PANE_A,
            col: 79,
            row: 16
        });
        expect(h.lastCommand('open-terminal-target')).toBeUndefined();
    });

    it('opens the daemon’s URL through the system opener, straight away on a ⌘-click', async () => {
        const h = setup();
        const host = await grid();
        const open = vi.fn();
        vi.stubGlobal('open', open);

        fireEvent.click(host, { metaKey: true, button: 0, clientX: 100, clientY: 100 });
        expect(h.lastCommand('open-terminal-target')).toBeDefined();
        // A ⌘-click opens; it is never the plain click's side-effect-free probe (#326).
        expect(h.lastCommand('probe-terminal-target')).toBeUndefined();
        // #83: the URL the daemon answers is handed over WHOLE. A truncated address was half
        // the user's report.
        await act(async () => {
            h.reply({ opened: 'external', url: 'https://example.com/wrapped/path/that/continues/here' });
            await Promise.resolve();
        });
        expect(open).toHaveBeenCalledWith(
            'https://example.com/wrapped/path/that/continues/here',
            '_blank',
            'noreferrer'
        );
        vi.unstubAllGlobals();
    });

    it('opens the URL in a web pane beside the clicked pane when open-links-in = kelpi (#326)', async () => {
        const h = setup();
        const host = await grid();
        const open = vi.fn();
        vi.stubGlobal('open', open);
        const current = h.runtime.store.getState().settings.value;
        act(() => {
            h.runtime.store.getState().applySettings({ ...current, general: { ...current.general, openLinksIn: 'kelpi' } });
        });
        fireEvent.click(host, { metaKey: true, button: 0, clientX: 100, clientY: 100 });
        await act(async () => {
            h.reply({ opened: 'external', url: 'https://example.com/docs' });
            await Promise.resolve();
        });
        expect(open).not.toHaveBeenCalled();
        expect(h.lastCommand('web-open')).toMatchObject({
            url: 'https://example.com/docs',
            pane_id: PANE_A,
            target: PANE_A,
            direction: 'horizontal',
            focus: true,
            reuse: true
        });
        vi.unstubAllGlobals();
    });

    it('splits a web pane of its own for every link when links-reuse-web-pane is off', async () => {
        const h = setup();
        const host = await grid();
        vi.stubGlobal('open', vi.fn());
        const current = h.runtime.store.getState().settings.value;
        act(() => {
            h.runtime.store.getState().applySettings({
                ...current,
                general: { ...current.general, openLinksIn: 'kelpi', linksReuseWebPane: false }
            });
        });
        fireEvent.click(host, { metaKey: true, button: 0, clientX: 100, clientY: 100 });
        await act(async () => {
            h.reply({ opened: 'external', url: 'https://example.com/docs' });
            await Promise.resolve();
        });
        expect(h.lastCommand('web-open')).toMatchObject({ url: 'https://example.com/docs', focus: true });
        expect(h.lastCommand('web-open')).not.toHaveProperty('reuse');
        vi.unstubAllGlobals();
    });

    /**
     * #83's silent-failure half. A link we refuse to hand the OS gets a word; a ⌘-click on prose
     * or on empty screen deliberately gets nothing, because a toast on every stray ⌘-click is
     * noise rather than help. Two tests rather than one: a toast lives for `ERROR_TOAST_MS`, so
     * "no toast appeared" is only readable on a run that raised none.
     */
    it('says something when the daemon refused a link it was aimed at', async () => {
        const h = setup();
        const host = await grid();

        fireEvent.click(host, { metaKey: true, button: 0, clientX: 100, clientY: 100 });
        await act(async () => {
            h.reply({ opened: 'none', reason: 'link-not-http', link: 'file:///etc/passwd' });
            await Promise.resolve();
        });
        expect((await screen.findByText(/is not an http\(s\) address/)).textContent).toContain('file:///etc/passwd');
    });

    it('stays quiet for a ⌘-click that landed on prose or on empty screen', async () => {
        const h = setup();
        const host = await grid();

        fireEvent.click(host, { metaKey: true, button: 0, clientX: 100, clientY: 100 });
        await act(async () => {
            h.reply({ opened: 'none' });
            await Promise.resolve();
        });
        expect(screen.queryByText(/nothing was opened/)).toBeNull();
        expect(screen.queryByText(/does not exist/)).toBeNull();
    });
});

/**
 * #326: a PLAIN click on a link asks where to open it.
 *
 * Only an `external` probe answer opens the menu after the double-click window. Its rows are
 * the web pane, the system opener, and the clipboard.
 */
describe('a plain click on a terminal link (#326)', () => {
    const HOST = { width: 800, height: 340 };

    async function grid(): Promise<HTMLElement> {
        const host = document.querySelector<HTMLElement>(`[data-pane-id="${PANE_A}"] [data-terminal-host]`);
        if (host === null) throw new Error('the shell pane has no terminal host');
        Object.defineProperty(host, 'clientWidth', { configurable: true, value: HOST.width });
        Object.defineProperty(host, 'clientHeight', { configurable: true, value: HOST.height });
        host.getBoundingClientRect = () =>
            ({ left: 0, top: 0, right: HOST.width, bottom: HOST.height, x: 0, y: 0, ...HOST }) as DOMRect;
        await act(async () => {
            window.dispatchEvent(new Event('resize'));
            await new Promise((resolve) => setTimeout(resolve, 150));
        });
        await waitFor(() => {
            const cell = document
                .querySelector(`[data-pane-id="${PANE_A}"][data-terminal-cell]`)
                ?.getAttribute('data-terminal-cell');
            if (cell === null || cell === undefined || cell === '') throw new Error('no cell metrics yet');
        });
        return host;
    }

    /** A real single click: the press the tracker measures from, then the click. */
    function plainClick(host: HTMLElement, x = 100, y = 100, detail = 1): void {
        fireEvent.mouseDown(host, { button: 0, clientX: x, clientY: y, detail });
        fireEvent.click(host, { button: 0, clientX: x, clientY: y, detail });
    }

    async function probed(h: ReturnType<typeof setup>): Promise<Record<string, unknown>> {
        let probe: Record<string, unknown> | undefined;
        await waitFor(() => {
            probe = h.lastCommand('probe-terminal-target');
            expect(probe).toBeDefined();
        });
        return probe!;
    }

    it('probes the clicked cell, then offers Open in Kelpi, Open in Browser and Copy Link', async () => {
        const h = setup();
        const host = await grid();
        plainClick(host);
        const probe = await probed(h);
        expect(probe).toMatchObject({ command: 'probe-terminal-target', pane_id: PANE_A, col: 10, row: 5 });
        // Probed, never opened: the ⌘-click verb is not sent for a plain click.
        expect(h.lastCommand('open-terminal-target')).toBeUndefined();
        await act(async () => {
            h.reply({ opened: 'external', url: 'https://example.com/docs' });
            await Promise.resolve();
        });
        expect(await screen.findByText('example.com/docs')).toBeDefined();
        expect(screen.getByText('Open in Kelpi')).toBeDefined();
        expect(screen.getByText('Open in Browser')).toBeDefined();
        expect(screen.getByText('Copy Link')).toBeDefined();
    });

    it('captures a Codex OSC 8 click without a prior hover or a second probe', async () => {
        const h = setup();
        const host = await grid();
        act(() => h.socket().emit({
            type: 'pane-modes',
            paneID: PANE_A,
            modes: { applicationCursorKeys: false, bracketedPaste: false, mouseTracking: 'any', mouseFormat: 'sgr' }
        }));
        vi.spyOn(h.renderers.last(), 'hasHyperlinkAt').mockImplementation((row, col) => row === 5 && col === 10);
        const point = { button: 0, clientX: 100, clientY: 100, detail: 1 };
        fireEvent.mouseDown(host, point);
        expect(h.lastCommand('probe-terminal-target')).toMatchObject({ pane_id: PANE_A, row: 5, col: 10 });
        fireEvent.mouseUp(host, point);
        fireEvent.click(host, point);
        expect(h.commands().filter(cmd => cmd['command'] === 'probe-terminal-target')).toHaveLength(1);
        h.reply({ opened: 'external', source: 'hyperlink', url: 'https://example.com/docs' });
        fireEvent.click(await screen.findByText('Open in Kelpi'));
        expect(h.lastCommand('web-open')).toMatchObject({ url: 'https://example.com/docs', pane_id: PANE_A });
        expect(h.socket().frames.some(frame => decodePtyFrame(frame)?.type === PTY_FRAME_TYPES.inputDirect)).toBe(false);
    });

    it('opens the link in a focused web pane beside the clicked pane', async () => {
        const h = setup();
        const host = await grid();
        plainClick(host);
        await probed(h);
        await act(async () => {
            h.reply({ opened: 'external', url: 'https://example.com/docs' });
            await Promise.resolve();
        });
        fireEvent.click(await screen.findByText('Open in Kelpi'));
        expect(h.lastCommand('web-open')).toMatchObject({
            command: 'web-open',
            url: 'https://example.com/docs',
            pane_id: PANE_A,
            target: PANE_A,
            direction: 'horizontal',
            focus: true
        });
        await waitFor(() => expect(screen.queryByText('Open in Kelpi')).toBeNull());
    });

    it('opens the link in the default browser', async () => {
        const h = setup();
        const host = await grid();
        const open = vi.fn();
        vi.stubGlobal('open', open);
        plainClick(host);
        await probed(h);
        await act(async () => {
            h.reply({ opened: 'external', url: 'https://example.com/docs' });
            await Promise.resolve();
        });
        fireEvent.click(await screen.findByText('Open in Browser'));
        expect(open).toHaveBeenCalledWith('https://example.com/docs', '_blank', 'noreferrer');
        vi.unstubAllGlobals();
    });

    it('copies the link', async () => {
        const h = setup();
        const host = await grid();
        const writeText = vi.fn(() => Promise.resolve());
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
        plainClick(host);
        await probed(h);
        await act(async () => {
            h.reply({ opened: 'external', url: 'https://example.com/docs' });
            await Promise.resolve();
        });
        fireEvent.click(await screen.findByText('Copy Link'));
        expect(writeText).toHaveBeenCalledWith('https://example.com/docs');
    });

    it('offers nothing for a click on prose', async () => {
        const h = setup();
        const host = await grid();
        plainClick(host);
        await probed(h);
        await act(async () => {
            h.reply({ opened: 'none' });
            await Promise.resolve();
        });
        expect(screen.queryByText('Open in Kelpi')).toBeNull();
    });

    it('offers no menu for a double-click, which selects the word instead', async () => {
        const h = setup();
        const host = await grid();
        plainClick(host, 100, 100, 1);
        await probed(h);
        await act(async () => {
            h.reply({ opened: 'external', url: 'https://example.com/docs' });
            await Promise.resolve();
        });
        plainClick(host, 100, 100, 2);
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 650));
        });
        expect(screen.queryByText('Open in Kelpi')).toBeNull();
    });

    it('sends no probe for the end of a drag', async () => {
        const h = setup();
        const host = await grid();
        fireEvent.mouseDown(host, { button: 0, clientX: 100, clientY: 100, detail: 1 });
        fireEvent.click(host, { button: 0, clientX: 180, clientY: 100, detail: 1 });
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 650));
        });
        expect(h.lastCommand('probe-terminal-target')).toBeUndefined();
    });

    /**
     * The menu leaves the keyboard where it was. A key aimed at the terminal closes it and is NOT
     * consumed: ↑ still recalls history, and Escape still reaches an agent as its interrupt.
     */
    it.each(['ArrowUp', 'Escape', 'a'])('closes on %s without taking the key from the terminal', async (key) => {
        const h = setup();
        const host = await grid();
        plainClick(host);
        await probed(h);
        await act(async () => {
            h.reply({ opened: 'external', url: 'https://example.com/docs' });
            await Promise.resolve();
        });
        expect(await screen.findByText('Open in Kelpi')).toBeDefined();
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        let reached = false;
        host.addEventListener('keydown', () => {
            reached = true;
        });
        act(() => {
            host.dispatchEvent(event);
        });
        expect(event.defaultPrevented).toBe(false);
        expect(reached).toBe(true);
        await waitFor(() => expect(screen.queryByText('Open in Kelpi')).toBeNull());
        expect(document.activeElement?.closest('[role="menu"]') ?? null).toBeNull();
    });
});

/**
 * #328: a remote workspace's pane resolves its links on its OWN daemon.
 *
 * `RemoteWorkspaceView` gives such a pane the remote runtime's commands, which it publishes on its
 * handle (`linkCommands`). Here PANE_A's real handle is re-published with a stand-in remote
 * daemon, which is exactly what the app reads at click time, so these pin the app's half: the
 * ⌘-click and the plain-click probe go there and never to this window's daemon, where the pane
 * does not exist and the answer was `pane not found`.
 */
describe('a remote workspace pane\'s links (#328)', () => {
    const HOST = { width: 800, height: 340 };

    async function remotePane(answer: JsonObject): Promise<{
        host: HTMLElement;
        remote: { openTerminalTarget: ReturnType<typeof vi.fn>; probeTerminalTarget: ReturnType<typeof vi.fn> };
    }> {
        const host = document.querySelector<HTMLElement>(`[data-pane-id="${PANE_A}"] [data-terminal-host]`);
        if (host === null) throw new Error('the shell pane has no terminal host');
        Object.defineProperty(host, 'clientWidth', { configurable: true, value: HOST.width });
        Object.defineProperty(host, 'clientHeight', { configurable: true, value: HOST.height });
        host.getBoundingClientRect = () =>
            ({ left: 0, top: 0, right: HOST.width, bottom: HOST.height, x: 0, y: 0, ...HOST }) as DOMRect;
        await act(async () => {
            window.dispatchEvent(new Event('resize'));
            await new Promise((resolve) => setTimeout(resolve, 150));
        });
        await waitFor(() => {
            const cell = document.querySelector(`[data-pane-id="${PANE_A}"][data-terminal-cell]`)?.getAttribute('data-terminal-cell');
            if (cell === null || cell === undefined || cell === '') throw new Error('no cell metrics yet');
        });
        const own = paneHandle(PANE_A);
        if (own === null) throw new Error('the shell pane published no handle');
        const remote = {
            openTerminalTarget: vi.fn(async () => ({ ok: true, ...answer })),
            probeTerminalTarget: vi.fn(async () => ({ ok: true, ...answer }))
        };
        registerTerminalPane(PANE_A, { ...own, linkCommands: () => remote as unknown as TerminalLinkCommands });
        return { host, remote };
    }

    it('sends the ⌘-click to the pane\'s own daemon, and opens its URL in this machine\'s browser', async () => {
        const h = setup();
        const open = vi.fn();
        vi.stubGlobal('open', open);
        // Even with links set to open in Kelpi: a web pane on the remote daemon draws there.
        const current = h.runtime.store.getState().settings.value;
        act(() => {
            h.runtime.store.getState().applySettings({ ...current, general: { ...current.general, openLinksIn: 'kelpi' } });
        });
        const { host, remote } = await remotePane({ opened: 'external', url: 'https://remote.example/docs' });
        await act(async () => {
            fireEvent.click(host, { metaKey: true, button: 0, clientX: 100, clientY: 100 });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(remote.openTerminalTarget).toHaveBeenCalledWith({ paneID: PANE_A, row: 5, col: 10 });
        expect(h.lastCommand('open-terminal-target')).toBeUndefined();
        expect(open).toHaveBeenCalledWith('https://remote.example/docs', '_blank', 'noreferrer');
        expect(h.lastCommand('web-open')).toBeUndefined();
        vi.unstubAllGlobals();
    });

    it('still says why for a missing file and a refused link', async () => {
        setup();
        const missing = await remotePane({ opened: 'missing', path: '/remote/notes.md' });
        fireEvent.click(missing.host, { metaKey: true, button: 0, clientX: 100, clientY: 100 });
        expect(await screen.findByText(/\/remote\/notes\.md does not exist/)).toBeDefined();
        cleanup();

        setup();
        const refused = await remotePane({ opened: 'none', reason: 'link-not-http', link: 'ssh://remote.example' });
        fireEvent.click(refused.host, { metaKey: true, button: 0, clientX: 100, clientY: 100 });
        expect(await screen.findByText(/ssh:\/\/remote\.example is not an http\(s\) address/)).toBeDefined();
    });

    it('probes a plain click there too, and leaves Open in Kelpi out of the menu', async () => {
        const h = setup();
        const { host, remote } = await remotePane({ opened: 'external', url: 'https://remote.example/docs' });
        fireEvent.mouseDown(host, { button: 0, clientX: 100, clientY: 100, detail: 1 });
        fireEvent.click(host, { button: 0, clientX: 100, clientY: 100, detail: 1 });
        await waitFor(() => expect(remote.probeTerminalTarget).toHaveBeenCalledWith({ paneID: PANE_A, row: 5, col: 10 }));
        expect(h.lastCommand('probe-terminal-target')).toBeUndefined();
        expect(await screen.findByText('Open in Browser')).toBeDefined();
        expect(screen.getByText('Copy Link')).toBeDefined();
        expect(screen.queryByText('Open in Kelpi')).toBeNull();
    });
});

describe('the external $EDITOR pane (CONT-081 / CONT-090)', () => {
    it('offers the affordance over a markdown preview and sends the verb', async () => {
        const h = setup({ markdown: 'preview' });
        // The preview only exists once the daemon has answered the pane's subscription.
        const subscribe = h
            .sent()
            .find(
                (message) =>
                    message['type'] === 'command' &&
                    (message['payload'] as Record<string, unknown>)['command'] === 'content-subscribe'
            );
        await act(async () => {
            h.socket().emit({
                type: 'command-reply',
                id: subscribe?.['id'] as string,
                reply: {
                    ok: true,
                    pane_id: PANE_MD,
                    state: contentState({ paneID: PANE_MD, html: '<html><body><h1>Readme</h1></body></html>' })
                }
            });
            await Promise.resolve();
        });
        const button = await screen.findByTestId(`open-external-editor-${PANE_MD}`);
        fireEvent.click(button);
        expect(h.lastCommand('markdown-external-editor')).toMatchObject({
            command: 'markdown-external-editor',
            pane_id: PANE_MD,
            action: 'open'
        });
    });

    it('draws a TERMINAL, not the preview, while the editor is hosted', () => {
        setup({ markdown: 'external' });
        // The pane is still a markdown pane in daemon state; the client routes on the command.
        expect(document.querySelector(`[data-pane-id="${PANE_MD}"][data-terminal-status]`)).not.toBeNull();
        expect(screen.queryByTestId(`open-external-editor-${PANE_MD}`)).toBeNull();
    });

    it('⌘E out of external-editor mode ends the session rather than toggling the textarea', () => {
        const h = setup({ markdown: 'external' });
        // Focus the hosted-editor pane the way a user does: click it.
        const pane = document.querySelector(`[data-pane-id="${PANE_MD}"][data-terminal-status]`);
        expect(pane).not.toBeNull();
        fireEvent.mouseDown(pane as Element);
        fireEvent.keyDown(window, { code: 'KeyE', key: 'e', metaKey: true });
        expect(h.lastCommand('markdown-external-editor')).toMatchObject({
            pane_id: PANE_MD,
            action: 'close'
        });
    });
});
