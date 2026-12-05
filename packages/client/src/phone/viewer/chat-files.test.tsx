/**
 * The Chat view's files wired to the file viewer (phone Chat T6, CHAT-VIEW.md §5.2, C5): a file
 * row (a Read), a new file's card, a "Files changed" chip and a diff's header push the viewer over the chat with the
 * file the transcript named and what the agent did to it; the image viewer's "Image pane" opens
 * the picture in it, taking the image viewer's place; with no file viewer (a host from before, the
 * lab) the cards open nothing and "Image pane" is not offered. And the stack's moves for it.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { KelpiRuntime } from '../../state';
import { createFakeChatTransport } from '../chat/fake-transport';
import { fileCardsScene, imageInlineScene } from '../chat/fixtures';
import { PhoneChatView, resetChatOpenCache, type PhoneChatViewProps } from '../chat/PhoneChatView';
import { resetChatSends } from '../chat/sends';
import { resetChatFeedCache } from '../chat/use-chat-feed';
import { navWithLightbox, navWithSession, navWithViewer, navWithoutViewer, navViewerPane, rootNav } from '../nav';
import { fileProvenance } from './provenance';
import type { ViewerHost, ViewerOpenRequest } from './viewer-host';

const PANE = 'p1';

afterEach(() => {
    cleanup();
    resetChatFeedCache();
    resetChatSends();
    resetChatOpenCache();
});

async function settle(rounds = 6): Promise<void> {
    for (let at = 0; at < rounds; at += 1) {
        await act(async () => {
            await Promise.resolve();
        });
    }
}

/**
 * The finished turn's first steps are folded: open them by "2 earlier steps", its only fold (its
 * "Worked 3m 10s · 6 steps" at the end is a summary, not a button).
 */
function openFold(): void {
    expect(screen.queryByRole('button', { name: /^Worked/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^2 earlier steps/ }));
}

function host(): ViewerHost & { readonly opens: ViewerOpenRequest[] } {
    const opens: ViewerOpenRequest[] = [];
    const runtime = { connection: { target: 'ws://h/ws?token=t', isConnected: true, on: () => () => undefined } } as unknown as KelpiRuntime;
    return {
        runtime,
        opens,
        async open(request) {
            opens.push(request);
            // The wiring is under test here, not the bodies (`PhoneFileViewer.test.tsx`): a path
            // opens as a file the phone does not draw, a picture as an image pane.
            if (request.source.kind === 'path') return { path: request.source.path, name: request.source.path.split('/').pop() ?? '', display: request.source.path, viewer: 'none', size: 1, mtime: 0, pane: null };
            return { path: '/cache/ab.png', name: 'ab.png', display: 'ab.png', viewer: 'image', size: 1, mtime: 0, pane: { paneID: `V${String(opens.length)}`, type: 'image', filePath: '/cache/ab.png' } };
        },
        async seen() {
            return true;
        },
        close: () => undefined,
        openOnMac: async () => undefined
    };
}

function draw(extra: Partial<PhoneChatViewProps>, scene = fileCardsScene()) {
    const transport = createFakeChatTransport({ imageURL: (image, size) => `https://h/a/${image.ref}?size=${size}` });
    transport.set(PANE, { agent: 'claude', items: scene.items });
    const props: PhoneChatViewProps = {
        transport,
        hostKey: 'origin',
        paneID: PANE,
        agent: 'claude',
        running: false,
        waiting: false,
        workingSince: null,
        lightboxOpen: false,
        onOpenLightbox: vi.fn(),
        onCloseLightbox: vi.fn(),
        onWatchTerminal: vi.fn(),
        now: scene.now,
        ...extra
    };
    const view = render(
        <div style={{ height: 800 }}>
            <PhoneChatView {...props} />
        </div>
    );
    return {
        props,
        rerender: (next: Partial<PhoneChatViewProps>) =>
            view.rerender(
                <div style={{ height: 800 }}>
                    <PhoneChatView {...props} {...next} />
                </div>
            )
    };
}

describe('file cards open the file viewer', () => {
    it("pushes the viewer for a new file's card, with the path the transcript named and what the agent did", async () => {
        const files = host();
        const onOpenViewer = vi.fn();
        const onCloseViewer = vi.fn();
        const { rerender } = draw({ files, onOpenViewer, onCloseViewer });
        await settle();
        openFold();
        fireEvent.click(screen.getByRole('button', { name: /^rotation\.md in docs\/, new, 42 lines\. Open the file\./ }));
        expect(onOpenViewer).toHaveBeenCalledTimes(1);
        // The shell pushes the entry; the viewer shows while the stack holds it.
        rerender({ files, onOpenViewer, onCloseViewer, viewerOpen: true });
        await settle();
        expect(files.opens).toEqual([{ paneID: PANE, thread: undefined, source: { kind: 'path', path: '/Users/sam/paddock/docs/rotation.md' } }]);
        expect(screen.getByTestId('phone-file-viewer-title').textContent).toBe('rotation.md');
        expect(screen.getByTestId('phone-file-viewer-subtitle').textContent).toBe('docs · written by Claude');
        fireEvent.click(screen.getByTestId('phone-file-viewer-back'));
        expect(onCloseViewer).toHaveBeenCalledTimes(1);
        // The stack let it go: the chat is where it was.
        rerender({ files, onOpenViewer, onCloseViewer, viewerOpen: false });
        expect(screen.queryByTestId('phone-file-viewer')).toBeNull();
        expect(screen.getByTestId('phone-chat-view')).toBeTruthy();
    });

    it("opens a Read's row and a Files changed chip too", async () => {
        const files = host();
        const onOpenViewer = vi.fn();
        const { rerender } = draw({ files, onOpenViewer });
        await settle();
        openFold();
        fireEvent.click(screen.getByRole('button', { name: 'Read paddocks.csv, data/. Open the file.' }));
        rerender({ files, onOpenViewer, viewerOpen: true });
        await settle();
        expect(files.opens.at(-1)?.source).toEqual({ kind: 'path', path: '/Users/sam/paddock/data/paddocks.csv' });
        expect(screen.getByTestId('phone-file-viewer-subtitle').textContent).toBe('data · read by Claude');
        rerender({ files, onOpenViewer, viewerOpen: false });
        fireEvent.click(screen.getByRole('button', { name: /^rotation\.js, 12 lines added, 4 removed\. Open the file\./ }));
        rerender({ files, onOpenViewer, viewerOpen: true });
        await settle();
        expect(files.opens.at(-1)?.source).toEqual({ kind: 'path', path: '/Users/sam/paddock/src/rotation.js' });
        expect(screen.getByTestId('phone-file-viewer-subtitle').textContent).toBe('src · edited by Claude');
        expect(onOpenViewer).toHaveBeenCalledTimes(2);
    });

    it("opens an Edit's file from its diff's header at the change, and a chip at the top", async () => {
        const files = host();
        const onOpenViewer = vi.fn();
        const { rerender } = draw({ files, onOpenViewer });
        await settle();
        // The Edit is the newest diff, open (C3): its row's tap is the diff's, its header the file's.
        expect(screen.getByRole('button', { name: /^Edited rotation\.js, 12 lines added, 4 removed\. Hide the diff\.$/ }).getAttribute('aria-expanded')).toBe('true');
        fireEvent.click(screen.getByRole('button', { name: /^Open rotation\.js in src\/: 12 lines added, 4 removed/ }));
        rerender({ files, onOpenViewer, viewerOpen: true });
        await settle();
        expect(files.opens.at(-1)?.source).toEqual({ kind: 'path', path: '/Users/sam/paddock/src/rotation.js' });
        // The hunk starts at 20 with one line of context: the change is line 21.
        expect(screen.getByTestId('phone-file-viewer').getAttribute('data-open-line')).toBe('21');
        rerender({ files, onOpenViewer, viewerOpen: false });
        fireEvent.click(screen.getByRole('button', { name: /^rotation\.js, 12 lines added, 4 removed\. Open the file\./ }));
        rerender({ files, onOpenViewer, viewerOpen: true });
        await settle();
        expect(screen.getByTestId('phone-file-viewer').getAttribute('data-open-line')).toBe('');
    });

    it("opens the image viewer's picture in an image pane, and offers no Image pane without a file viewer", async () => {
        const scene = imageInlineScene();
        const files = host();
        const onOpenViewer = vi.fn();
        const { rerender } = draw({ files, onOpenViewer }, scene);
        await settle();
        fireEvent.click(screen.getByRole('button', { name: /^Open the image: Browser screenshot, 1280 by 800/ }));
        rerender({ files, onOpenViewer, lightboxOpen: true, lightboxDevice: { shareFile: null, copyImage: null, fetchBlob: async () => new Blob() } });
        fireEvent.click(screen.getByTestId('phone-chat-lightbox-pane'));
        expect(onOpenViewer).toHaveBeenCalledTimes(1);
        // The viewer takes the image viewer's place on the stack.
        rerender({ files, onOpenViewer, lightboxOpen: false, viewerOpen: true });
        await settle();
        expect(files.opens).toHaveLength(1);
        expect(files.opens[0]?.source.kind).toBe('image');
        expect(screen.getByTestId('phone-file-viewer-title').textContent).toBe('Browser screenshot');

        cleanup();
        resetChatFeedCache();
        const bare = draw({}, imageInlineScene());
        await settle();
        fireEvent.click(screen.getByRole('button', { name: /^Open the image: Browser screenshot, 1280 by 800/ }));
        bare.rerender({ lightboxOpen: true, lightboxDevice: { shareFile: null, copyImage: null, fetchBlob: async () => new Blob() } });
        expect(screen.queryByTestId('phone-chat-lightbox-pane')).toBeNull();
    });

    it('opens nothing without a file viewer', async () => {
        draw({});
        await settle();
        openFold();
        fireEvent.click(screen.getByRole('button', { name: /^rotation\.md in docs\/, new/ }));
        expect(screen.queryByTestId('phone-file-viewer')).toBeNull();
    });
});

describe('where a file came from', () => {
    it('is what the agent last did to it', () => {
        const items = fileCardsScene().items;
        expect(fileProvenance(items, '/Users/sam/paddock/docs/rotation.md', 'claude')).toBe('written by Claude');
        expect(fileProvenance(items, '/Users/sam/paddock/src/rotation.js', 'codex')).toBe('edited by Codex');
        expect(fileProvenance(items, '/Users/sam/paddock/data/paddocks.csv', 'claude')).toBe('read by Claude');
        expect(fileProvenance(items, '/nowhere.md', 'claude')).toBeNull();
    });
});

describe("the stack's viewer entry", () => {
    it('sits one level over the session, takes the image viewer\'s place, and Back removes it', () => {
        const session = navWithSession(rootNav('inbox'));
        const viewing = navWithViewer(session, 'origin/p1');
        expect(viewing.stack.map((entry) => entry.kind)).toEqual(['session', 'viewer']);
        expect(navViewerPane(viewing)).toBe('origin/p1');
        expect(navWithViewer(viewing, 'origin/p1')).toBe(viewing);
        const fromLightbox = navWithViewer(navWithLightbox(session, 'origin/p1'), 'origin/p1');
        expect(fromLightbox.stack.map((entry) => entry.kind)).toEqual(['session', 'viewer']);
        expect(navWithoutViewer(viewing).stack.map((entry) => entry.kind)).toEqual(['session']);
        // Nothing to open it over without a session.
        expect(navWithViewer(rootNav('inbox'), 'origin/p1')).toEqual(rootNav('inbox'));
    });
});
