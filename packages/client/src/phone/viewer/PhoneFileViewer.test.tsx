/**
 * The phone's file viewer (CHAT-VIEW.md §5.2, C5, mockup 05; phone Chat T6) against a fake host:
 * what it asks the daemon for, the header, the body each kind gets, the foot, Back, the viewer
 * pane's life (closed with the screen, said to be seen, opened again when the daemon let it go or
 * the link came back), refusals, "Open on the Mac" and Copy path.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { FileRef, ImageRef } from '@kelpi/core/transcript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFakeCsvApi } from '../../content/csv/testing';
import { contentState, createFakeContentApi, type FakeContentApi } from '../../content/testing';
import type { KelpiRuntime } from '../../state';
import { PHONE_MARKDOWN_STYLE, PHONE_MARKDOWN_TEXT_PX } from './markdown-type';
import { findCountLabel, parseRowNumber, PhoneFileViewer, viewerLabel, viewerOpenLine, viewerSubtitle, type PhoneFileViewerProps, type ViewerClients, type ViewerTarget } from './PhoneFileViewer';
import { ViewerError, type ViewerHost, type ViewerOpenRequest, type ViewerOpened } from './viewer-host';

const AGENT = 'A1';
const ROOT = '/Users/drover/paddock-map';

function file(display: string, viewer: FileRef['viewer'] = 'markdown'): FileRef {
    return { path: `${ROOT}/${display}`, display, viewer };
}

type Listener = (payload: unknown) => void;

function fakeRuntime(): KelpiRuntime & { emit(event: string, payload?: unknown): void } {
    const listeners = new Map<string, Set<Listener>>();
    return {
        connection: {
            target: 'ws://127.0.0.1:7777/ws?token=t',
            isConnected: true,
            on(event: string, listener: Listener) {
                const set = listeners.get(event) ?? new Set<Listener>();
                set.add(listener);
                listeners.set(event, set);
                return () => set.delete(listener);
            }
        },
        emit(event: string, payload?: unknown) {
            act(() => {
                for (const listener of listeners.get(event) ?? []) listener(payload);
            });
        }
    } as unknown as KelpiRuntime & { emit(event: string, payload?: unknown): void };
}

interface FakeHost extends ViewerHost {
    readonly opens: ViewerOpenRequest[];
    readonly closes: string[];
    readonly seens: string[];
    readonly macs: { path: string; pane: string; thread?: string }[];
    macAnswer: (() => Promise<void>) | null;
    answer: (request: ViewerOpenRequest, count: number) => Promise<ViewerOpened>;
    seenAnswer: boolean;
    readonly runtime: KelpiRuntime & { emit(event: string, payload?: unknown): void };
}

function opened(display: string, viewer: ViewerOpened['viewer'], paneID = 'V1'): ViewerOpened {
    const type = viewer === 'image' ? 'image' : viewer === 'csv' ? 'csv' : 'markdown';
    return {
        path: `${ROOT}/${display}`,
        name: display.split('/').pop() ?? display,
        display,
        viewer,
        size: 42,
        mtime: 0,
        pane: viewer === 'none' ? null : { paneID, type, filePath: `${ROOT}/${display}` }
    };
}

function fakeHost(): FakeHost {
    const host: FakeHost = {
        runtime: fakeRuntime(),
        opens: [],
        closes: [],
        seens: [],
        macs: [],
        seenAnswer: true,
        macAnswer: null,
        answer: async (request, count) => opened(request.source.kind === 'path' ? request.source.path.slice(ROOT.length + 1) : 'picture.png', 'markdown', `V${String(count)}`),
        async open(request) {
            host.opens.push(request);
            return host.answer(request, host.opens.length);
        },
        async seen(id) {
            host.seens.push(id);
            return host.seenAnswer;
        },
        close(id) {
            host.closes.push(id);
        },
        async openOnMac(path, pane, thread) {
            host.macs.push({ path, pane, ...(thread === undefined ? {} : { thread }) });
            await host.macAnswer?.();
        }
    };
    return host;
}

let content: FakeContentApi & { dispose(): void };
let clients: ViewerClients;
beforeEach(() => {
    content = Object.assign(createFakeContentApi(), { dispose: vi.fn() });
    clients = { content: () => content, csv: () => { throw new Error('no csv here'); } };
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

async function settle(rounds = 4): Promise<void> {
    for (let at = 0; at < rounds; at += 1) {
        await act(async () => {
            await Promise.resolve();
        });
    }
}

function draw(host: FakeHost, target: ViewerTarget, extra: Partial<PhoneFileViewerProps> = {}) {
    const onBack = vi.fn();
    const view = render(<PhoneFileViewer host={host} agentPaneID={AGENT} target={target} onBack={onBack} clients={clients} {...extra} />);
    return { view, onBack };
}

describe('the words', () => {
    it('says where the file came from and what it is', () => {
        expect(viewerSubtitle({ kind: 'file', file: file('docs/rotation.md'), provenance: 'written by Claude' })).toBe('docs · written by Claude');
        expect(viewerSubtitle({ kind: 'file', file: file('README.md'), provenance: null })).toBe('');
        expect(viewerSubtitle({ kind: 'image', image: { ref: '1.c0', mediaType: 'image/png', bytes: 1, width: 1280, height: 800, source: 'Browser screenshot' } })).toBe('1280 × 800 · a picture in the chat');
        expect(viewerSubtitle({ kind: 'image', image: { ref: '1.c0', mediaType: 'image/png', bytes: 1, width: null, height: null, source: 'Pasted' } })).toBe('a picture in the chat');
        expect(viewerLabel('markdown')).toBe('Markdown preview · read only');
        expect(viewerLabel('text')).toBe('Text · read only');
        expect(viewerLabel('csv')).toBe('Table · read only');
        expect(viewerLabel('none')).toBe("Can't show this file here");
    });
});

describe('the viewer screen', () => {
    it("opens the card's file as a viewer pane and draws it with the markdown preview, under its name and where it came from", async () => {
        const host = fakeHost();
        draw(host, { kind: 'file', file: file('docs/rotation.md'), provenance: 'written by Claude' });
        expect(screen.getByTestId('phone-file-viewer').getAttribute('data-state')).toBe('loading');
        await settle();
        expect(host.opens).toEqual([{ paneID: AGENT, thread: undefined, source: { kind: 'path', path: `${ROOT}/docs/rotation.md` } }]);
        const dialog = screen.getByRole('dialog', { name: 'rotation.md, read only' });
        expect(dialog.getAttribute('data-state')).toBe('ready');
        expect(dialog.getAttribute('data-viewer')).toBe('markdown');
        expect(dialog.getAttribute('data-viewer-pane')).toBe('V1');
        expect(screen.getByTestId('phone-file-viewer-title').textContent).toBe('rotation.md');
        expect(screen.getByTestId('phone-file-viewer-subtitle').textContent).toBe('docs · written by Claude');
        expect(screen.getByTestId('phone-file-viewer-kind').textContent).toBe('Markdown preview · read only');
        expect(screen.getByTestId('phone-file-viewer-back').textContent).toContain('Chat');
        // The existing markdown body, subscribed to the viewer pane.
        expect(screen.getByTestId('phone-file-viewer-markdown')).toBeTruthy();
        expect(content.subscribes).toEqual(['V1']);
    });

    it('goes Back by the stack, and closes its viewer pane when it goes', async () => {
        const host = fakeHost();
        const { view, onBack } = draw(host, { kind: 'file', file: file('docs/rotation.md'), provenance: null });
        await settle();
        // A screen of its own: focus starts at Back, and Escape goes back too.
        expect(document.activeElement).toBe(screen.getByTestId('phone-file-viewer-back'));
        fireEvent.click(screen.getByTestId('phone-file-viewer-back'));
        expect(onBack).toHaveBeenCalledTimes(1);
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onBack).toHaveBeenCalledTimes(2);
        onBack.mockClear();
        expect(host.closes).toEqual([]);
        view.unmount();
        expect(host.closes).toEqual(['V1']);
        expect(content.dispose).toHaveBeenCalled();
    });

    it('closes a viewer pane that arrives after the screen went', async () => {
        const host = fakeHost();
        let release: (value: ViewerOpened) => void = () => undefined;
        host.answer = () => new Promise((resolve) => (release = resolve));
        const { view } = draw(host, { kind: 'file', file: file('docs/rotation.md'), provenance: null });
        view.unmount();
        release(opened('docs/rotation.md', 'markdown', 'LATE'));
        await settle();
        expect(host.closes).toEqual(['LATE']);
    });

    it('shows code and plain text read only, with line numbers, wrapping until told not to', async () => {
        const host = fakeHost();
        host.answer = async () => opened('src/rotation.js', 'text');
        draw(host, { kind: 'file', file: file('src/rotation.js', 'text'), provenance: 'edited by Claude' });
        await settle();
        act(() => content.push(contentState({ paneID: 'V1', text: 'export const days = 8;\n', html: null, loaded: true })));
        const editor = screen.getByLabelText('The text of rotation.js') as HTMLTextAreaElement;
        expect(editor.readOnly).toBe(true);
        expect(screen.getByTestId('phone-file-viewer-kind').textContent).toBe('Text · read only');
        expect(editor.getAttribute('wrap')).toBe('soft');
        fireEvent.click(screen.getByTestId('phone-file-viewer-menu'));
        fireEvent.click(screen.getByTestId('phone-file-viewer-wrap'));
        expect((screen.getByLabelText('The text of rotation.js') as HTMLTextAreaElement).getAttribute('wrap')).toBe('off');
    });

    it('says a binary file is not shown, and still offers the Mac', async () => {
        const host = fakeHost();
        host.answer = async () => opened('bin/tiles.dat', 'none');
        draw(host, { kind: 'file', file: file('bin/tiles.dat', 'none'), provenance: null });
        await settle();
        expect(screen.getByTestId('phone-file-viewer-binary').textContent).toContain('tiles.dat is not text or a picture');
        expect((screen.getByTestId('phone-file-viewer-mac') as HTMLButtonElement).disabled).toBe(false);
    });

    it("says why the host refused, and what to do", async () => {
        const host = fakeHost();
        host.answer = async () => {
            throw new ViewerError('not-allowed', 'Kelpi does not show .env on a phone: files with that name hold secrets.');
        };
        draw(host, { kind: 'file', file: file('.env', 'text'), provenance: 'read by Claude' });
        await settle();
        const error = screen.getByTestId('phone-file-viewer-error');
        expect(error.getAttribute('data-code')).toBe('not-allowed');
        expect(error.textContent).toContain("Kelpi won't show this on a phone");
        expect(error.textContent).toContain('files with that name hold secrets');
        expect(screen.getByTestId('phone-file-viewer-kind').textContent).toBe('Not shown here');
        expect(screen.queryByTestId('phone-file-viewer-retry')).toBeNull();
        // The Mac would refuse it for the same reason (socket-handlers.md §8.1.1): the button is off.
        const mac = screen.getByTestId('phone-file-viewer-mac') as HTMLButtonElement;
        expect(mac.disabled).toBe(true);
        fireEvent.click(mac);
        await settle();
        expect(host.macs).toEqual([]);
    });

    it('still offers the Mac for a file too large to show here, by the path the chat names', async () => {
        const host = fakeHost();
        host.answer = async () => {
            throw new ViewerError('too-large', 'big.log is too large to show on a phone (over 2 MB). Open it on the Mac.');
        };
        draw(host, { kind: 'file', file: file('logs/big.log', 'text'), provenance: 'read by Claude' }, { thread: 'a1b2c3d4' });
        await settle();
        const mac = screen.getByTestId('phone-file-viewer-mac') as HTMLButtonElement;
        expect(mac.disabled).toBe(false);
        fireEvent.click(mac);
        await settle();
        // The thread it came from rides along, so the daemon judges it by that thread's names.
        expect(host.macs).toEqual([{ path: `${ROOT}/logs/big.log`, pane: AGENT, thread: 'a1b2c3d4' }]);
    });

    it("shows the host's words when the Mac refuses", async () => {
        const host = fakeHost();
        host.macAnswer = async () => {
            throw new ViewerError('missing', 'rotation.md is not there any more.');
        };
        draw(host, { kind: 'file', file: file('docs/rotation.md'), provenance: null });
        await settle();
        fireEvent.click(screen.getByTestId('phone-file-viewer-mac'));
        await settle();
        expect(screen.getByTestId('phone-file-viewer-notice').textContent).toBe("Couldn't open it on the Mac: rotation.md is not there any more.");
        expect((screen.getByTestId('phone-file-viewer-mac') as HTMLButtonElement).disabled).toBe(false);
    });

    it('opens on the Mac the path the chat names, not where a link led the viewer', async () => {
        const host = fakeHost();
        // The viewer answers the real path; the chat named a link (as `/tmp` is on macOS).
        host.answer = async () => opened('real/plan.md', 'markdown');
        draw(host, { kind: 'file', file: file('docs/plan.md'), provenance: null });
        await settle();
        fireEvent.click(screen.getByTestId('phone-file-viewer-mac'));
        await settle();
        expect(host.macs).toEqual([{ path: `${ROOT}/docs/plan.md`, pane: AGENT }]);
    });

    it("opens a picture's copy on the Mac, once the viewer has it", async () => {
        const host = fakeHost();
        host.answer = async () => opened('transcript-images/ab.png', 'image');
        draw(host, { kind: 'image', image: { ref: '1834.c2.i0', mediaType: 'image/png', bytes: 9, width: 64, height: 40, source: 'Read map.png' } });
        await settle();
        fireEvent.click(screen.getByTestId('phone-file-viewer-mac'));
        await settle();
        expect(host.macs).toEqual([{ path: `${ROOT}/transcript-images/ab.png`, pane: AGENT }]);
    });

    it('opens a picture of the chat as an image pane, by its ref', async () => {
        const host = fakeHost();
        host.answer = async () => opened('transcript-images/ab.png', 'image');
        const picture: ImageRef = { ref: '1834.c2.i0', mediaType: 'image/png', bytes: 9, width: 64, height: 40, source: 'Read map.png' };
        draw(host, { kind: 'image', image: picture });
        await settle();
        expect(host.opens[0]?.source).toEqual({ kind: 'image', ref: '1834.c2.i0' });
        expect(screen.getByTestId('phone-file-viewer-title').textContent).toBe('Read map.png');
        expect(screen.getByTestId('phone-file-viewer-image')).toBeTruthy();
        expect(screen.getByTestId('phone-file-viewer-kind').textContent).toBe('Image · read only');
    });

    it('says once a minute that it is on screen, and opens the file again once the daemon let it go', async () => {
        vi.useFakeTimers();
        const host = fakeHost();
        draw(host, { kind: 'file', file: file('docs/rotation.md'), provenance: null }, { seenEveryMs: 1000 });
        await settle();
        expect(host.opens).toHaveLength(1);
        await act(async () => {
            vi.advanceTimersByTime(1000);
            await Promise.resolve();
        });
        expect(host.seens).toEqual(['V1']);
        host.seenAnswer = false;
        await act(async () => {
            vi.advanceTimersByTime(1000);
            await Promise.resolve();
        });
        await settle();
        expect(host.opens).toHaveLength(2);
        expect(screen.getByTestId('phone-file-viewer').getAttribute('data-viewer-pane')).toBe('V2');
        expect(host.closes).toContain('V1');
    });

    it('opens the file again when the link comes back (the daemon closed it with the old one)', async () => {
        const host = fakeHost();
        draw(host, { kind: 'file', file: file('docs/rotation.md'), provenance: null });
        await settle();
        host.runtime.emit('welcome');
        await settle();
        expect(host.opens).toHaveLength(2);
        expect(screen.getByTestId('phone-file-viewer').getAttribute('data-viewer-pane')).toBe('V2');
    });

    it('sets the markdown preview in the phone\'s type, over the daemon\'s sheet', async () => {
        const host = fakeHost();
        draw(host, { kind: 'file', file: file('docs/rotation.md'), provenance: 'written by Claude' });
        await settle();
        act(() =>
            content.push(
                contentState({ paneID: 'V1', text: '# Rotation plan\n', html: '<html><head><style>body { font-size: 14px; }</style></head><body><div id="content"><h1>Rotation plan</h1></div></body></html>', loaded: true })
            )
        );
        const frame = screen.getByTestId('phone-file-viewer-markdown').querySelector('iframe');
        const srcdoc = String(frame?.getAttribute('srcdoc') ?? '');
        expect(srcdoc).toContain('data-kelpi-document-style="1"');
        expect(srcdoc).toContain(PHONE_MARKDOWN_STYLE.trim().split('\n')[0]);
        // After the daemon's sheet, so its sizes win.
        expect(srcdoc.indexOf('data-kelpi-document-style')).toBeGreaterThan(srcdoc.indexOf('font-size: 14px'));
        expect(PHONE_MARKDOWN_STYLE).toContain(`body { font-size: ${String(PHONE_MARKDOWN_TEXT_PX)}px;`);
        expect(PHONE_MARKDOWN_STYLE).toContain('h1 { font-size: 22px;');
        expect(PHONE_MARKDOWN_STYLE).toContain('h2 { font-size: 17px;');
    });

    it('opens code at the line the chat named: a partial Read\'s first line, or the line it was given', async () => {
        const host = fakeHost();
        host.answer = async () => opened('src/rotation.js', 'text');
        const read: FileRef = { ...file('src/rotation.js', 'text'), lines: { from: 40, to: 80 } };
        const first = draw(host, { kind: 'file', file: read, provenance: 'read by Claude' });
        await settle();
        act(() => content.push(contentState({ paneID: 'V1', text: 'export const days = 8;\n', html: null, loaded: true })));
        expect(screen.getByTestId('phone-file-viewer-text').getAttribute('data-line')).toBe('40');
        first.view.unmount();
        draw(host, { kind: 'file', file: read, provenance: 'edited by Claude', line: 12 });
        await settle();
        act(() => content.push(contentState({ paneID: 'V1', text: 'export const days = 8;\n', html: null, loaded: true })));
        expect(screen.getByTestId('phone-file-viewer-text').getAttribute('data-line')).toBe('12');
        expect(viewerOpenLine({ kind: 'file', file: file('src/rotation.js', 'text'), provenance: null })).toBeNull();
        expect(viewerOpenLine({ kind: 'file', file: read, provenance: null, line: null })).toBe(40);
    });

    it('finds in code from ⋯, its field focused inside the tap', async () => {
        const host = fakeHost();
        host.answer = async () => opened('src/rotation.js', 'text');
        draw(host, { kind: 'file', file: file('src/rotation.js', 'text'), provenance: 'edited by Claude' });
        await settle();
        act(() => content.push(contentState({ paneID: 'V1', text: 'const graze = 1;\nconst rest = graze + 2;\n', html: null, loaded: true })));
        fireEvent.click(screen.getByTestId('phone-file-viewer-menu'));
        fireEvent.click(screen.getByTestId('phone-file-viewer-find'));
        // No settling: the field holds the caret when the tap's handler has returned.
        const field = screen.getByTestId('phone-file-viewer-find-field') as HTMLInputElement;
        expect(document.activeElement).toBe(field);
        expect(screen.queryByTestId('phone-file-viewer-menu-sheet')).toBeNull();
        expect(Number.parseFloat(field.style.fontSize)).toBeGreaterThanOrEqual(16);
        fireEvent.change(field, { target: { value: 'graze' } });
        expect(screen.getByTestId('phone-file-viewer-find-count').textContent).toBe('1 of 2');
        fireEvent.click(screen.getByTestId('phone-file-viewer-find-next'));
        expect(screen.getByTestId('phone-file-viewer-find-count').textContent).toBe('2 of 2');
        fireEvent.click(screen.getByTestId('phone-file-viewer-find-done'));
        expect(screen.queryByTestId('phone-file-viewer-find-bar')).toBeNull();
        // Find… is for text: a markdown viewer's ⋯ has none.
        expect(findCountLabel('', 0, null)).toBe('');
        expect(findCountLabel('x', 0, null)).toBe('No matches');
    });

    it('shows a table without the desktop status bar; ⋯ has its header row and Go to row', async () => {
        const host = fakeHost();
        host.answer = async () => opened('data/paddocks.csv', 'csv');
        const rows = [['paddock', 'mob'], ...Array.from({ length: 40 }, (_unused, index) => [`P${String(index + 1)}`, 'A'])];
        const csv = Object.assign(createFakeCsvApi(rows), { dispose: vi.fn() });
        clients = { content: () => content, csv: () => csv };
        draw(host, { kind: 'file', file: file('data/paddocks.csv', 'csv'), provenance: 'read by Claude' });
        await settle(8);
        expect(screen.getByTestId('phone-file-viewer-csv')).toBeTruthy();
        expect(screen.queryByTestId('csv-status-V1')).toBeNull();
        expect(screen.queryByTestId('csv-undo-V1')).toBeNull();
        expect(screen.queryByTestId('csv-header-toggle-V1')).toBeNull();
        expect(screen.queryByTestId('csv-goto-V1')).toBeNull();

        // The header row, from ⋯, ticked as the grid has it.
        fireEvent.click(screen.getByTestId('phone-file-viewer-menu'));
        const header = screen.getByTestId('phone-file-viewer-header-row');
        expect(header.getAttribute('role')).toBe('menuitemcheckbox');
        expect(header.getAttribute('aria-checked')).toBe('true');
        expect(header.textContent).toContain('First row is a header');
        fireEvent.click(header);
        await settle();
        expect(csv.headerRows).toEqual([false]);
        fireEvent.click(screen.getByTestId('phone-file-viewer-menu'));
        expect(screen.getByTestId('phone-file-viewer-header-row').getAttribute('aria-checked')).toBe('false');

        // Go to row…, its field focused inside the tap.
        fireEvent.click(screen.getByTestId('phone-file-viewer-go-to-row'));
        const field = screen.getByTestId('phone-file-viewer-go-field') as HTMLInputElement;
        expect(document.activeElement).toBe(field);
        fireEvent.change(field, { target: { value: 'twelve' } });
        fireEvent.click(screen.getByTestId('phone-file-viewer-go'));
        expect(screen.getByTestId('phone-file-viewer-go-problem').textContent).toBe('Enter a row number.');
        fireEvent.change(field, { target: { value: '12' } });
        fireEvent.keyDown(field, { key: 'Enter' });
        await settle();
        expect(screen.queryByTestId('phone-file-viewer-go-bar')).toBeNull();
        expect(parseRowNumber('1,024')).toBe(1024);
        expect(parseRowNumber('0')).toBeNull();
        expect(parseRowNumber('-3')).toBeNull();
    });

    it('opens the file on the Mac beside the agent, and copies its path', async () => {
        const host = fakeHost();
        const copied: string[] = [];
        draw(host, { kind: 'file', file: file('docs/rotation.md'), provenance: null }, { copyText: (text) => copied.push(text) });
        await settle();
        fireEvent.click(screen.getByTestId('phone-file-viewer-mac'));
        await settle();
        expect(host.macs).toEqual([{ path: `${ROOT}/docs/rotation.md`, pane: AGENT }]);
        expect(screen.getByTestId('phone-file-viewer-notice').textContent).toBe('Opened on the Mac, beside the agent.');
        fireEvent.click(screen.getByTestId('phone-file-viewer-menu'));
        fireEvent.click(screen.getByTestId('phone-file-viewer-copy-path'));
        expect(copied).toEqual([`${ROOT}/docs/rotation.md`]);
    });
});
