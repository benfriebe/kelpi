/**
 * Copy last output from the pane's actions (device round 3): read the pane, copy what the last
 * command printed, and say what happened. The read is the Text view's (`pane-capture` with
 * scrollback, and the viewport for the fallback), against a real runtime over the fake socket.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonObject } from '@kelpi/protocol';

import { copyNotice, copyPaneOutput, copyToast, copyWhenRead, type PaneCopyOutcome } from './copy-output';
import { SESSION_PANE, createSessionHost, type SessionHost } from './testing';

const hosts: SessionHost[] = [];
afterEach(() => {
    for (const host of hosts.splice(0)) host.dispose();
    delete (navigator as { clipboard?: unknown }).clipboard;
    delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
});

const RUN = ['$ npm test', '✔ 12 passed', '✖ 1 failed', '$ '].join('\n');

/** A host whose pane reads as `text` (scrollback and viewport alike), or refuses with `refuse`. */
function host(text: string, refuse: string | null = null): SessionHost {
    const made = createSessionHost();
    hosts.push(made);
    made.answer((payload: JsonObject) => {
        if (payload['command'] !== 'pane-capture') return { ok: true };
        if (refuse !== null) return { ok: false, error: refuse };
        return { ok: true, text, revision: 3, alt_screen: false };
    });
    return made;
}

/** A blob's text, through `FileReader` (jsdom's `Blob` has no `text()`). */
function blobText(blob: Blob | undefined): Promise<string> {
    if (blob === undefined) return Promise.resolve('(no blob)');
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(blob);
    });
}

/** A clipboard seam that records what it was handed, the way the browser's would. */
function recorder(): { readonly copied: string[]; readonly copy: (text: Promise<string>) => Promise<void> } {
    const copied: string[] = [];
    return {
        copied,
        copy: async (text) => {
            copied.push(await text);
        }
    };
}

describe('copying from the pane’s actions', () => {
    it('reads the pane as the Text view does and copies what the last command printed', async () => {
        const h = host(RUN);
        const clip = recorder();
        const outcome = await copyPaneOutput(h.runtime, SESSION_PANE, clip.copy);
        expect(outcome).toEqual({ kind: 'copied', output: { text: '✔ 12 passed\n✖ 1 failed', from: 'prompt', lines: 2 } });
        expect(clip.copied).toEqual(['✔ 12 passed\n✖ 1 failed']);
        expect(h.commands('pane-capture')).toEqual([
            { command: 'pane-capture', target: SESSION_PANE, scrollback: true },
            { command: 'pane-capture', target: SESSION_PANE, scrollback: false }
        ]);
    });

    it('hands the clipboard its write before the pane has answered, so the copy is inside the tap', () => {
        const h = host(RUN);
        h.answer(() => 'hang');
        const copy = vi.fn((_text: Promise<string>) => new Promise<void>(() => undefined));
        void copyPaneOutput(h.runtime, SESSION_PANE, copy);
        // Synchronously, with nothing awaited and the capture still in flight.
        expect(copy).toHaveBeenCalledTimes(1);
        expect(h.commands('pane-capture')).toHaveLength(2);
    });

    it('says there was nothing to copy, and writes nothing, for a pane showing only its prompt', async () => {
        const h = host('studio:api ben$ ');
        const clip = recorder();
        expect(await copyPaneOutput(h.runtime, SESSION_PANE, clip.copy)).toEqual({ kind: 'empty' });
        expect(clip.copied).toEqual([]);
    });

    it('says why when the host will not read the pane, or the browser will not take the text', async () => {
        const refused = host(RUN, 'pane is not a terminal (type: web)');
        expect(await copyPaneOutput(refused.runtime, SESSION_PANE, recorder().copy)).toEqual({ kind: 'unreadable', message: 'pane is not a terminal (type: web)' });
        const h = host(RUN);
        expect(await copyPaneOutput(h.runtime, SESSION_PANE, () => Promise.reject(new Error('NotAllowedError')))).toEqual({ kind: 'refused' });
    });
});

describe('the page’s clipboard', () => {
    it('starts a ClipboardItem write with the text still on its way, where the browser has one', async () => {
        const written: Blob[] = [];
        class FakeItem {
            constructor(readonly items: Record<string, Promise<Blob>>) {}
        }
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
                write: vi.fn(async (items: FakeItem[]) => {
                    const blob = await items[0]?.items['text/plain'];
                    if (blob !== undefined) written.push(blob);
                }),
                writeText: vi.fn(() => Promise.resolve())
            }
        });
        (globalThis as { ClipboardItem?: unknown }).ClipboardItem = FakeItem;
        let resolve = (_text: string): void => undefined;
        const text = new Promise<string>((done) => {
            resolve = done;
        });
        const copying = copyWhenRead(text);
        expect((navigator.clipboard.write as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
        resolve('✔ 12 passed');
        await copying;
        expect(written[0]?.type).toBe('text/plain');
        expect(await blobText(written[0])).toBe('✔ 12 passed');
        expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    });

    it('falls back to writeText once the text is read when the item form is refused', async () => {
        const writeText = vi.fn((_text: string) => Promise.resolve());
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: () => Promise.reject(new TypeError('no promises here')), writeText } });
        (globalThis as { ClipboardItem?: unknown }).ClipboardItem = class {
            constructor(readonly items: unknown) {}
        };
        await copyWhenRead(Promise.resolve('out'));
        expect(writeText).toHaveBeenCalledWith('out');
    });

    it('writes nothing when the text never comes', async () => {
        const writeText = vi.fn((_text: string) => Promise.resolve());
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
        await expect(copyWhenRead(Promise.reject(new Error('nothing to copy')))).rejects.toThrow('nothing to copy');
        expect(writeText).not.toHaveBeenCalled();
    });
});

describe('what a copy says', () => {
    const copied = (from: 'prompt' | 'screen', lines: number): PaneCopyOutcome => ({ kind: 'copied', output: { text: 'x', from, lines } });

    it('says it the same way in the Text view and in the toast', () => {
        expect(copyNotice(copied('prompt', 5))).toEqual({ text: 'Copied the last output (5 lines)', error: false });
        expect(copyToast(copied('prompt', 1))).toEqual({ title: 'Copied the last output', body: '1 line' });
        expect(copyNotice(copied('screen', 3)).text).toBe('No prompt found, so copied the screen (3 lines)');
        expect(copyToast(copied('screen', 3)).title).toBe('Copied the screen');
    });

    it('says clearly when there was nothing to copy, and why a copy failed', () => {
        expect(copyToast({ kind: 'empty' })).toEqual({ title: 'Nothing to copy', body: 'This pane has no output yet. The clipboard is unchanged.' });
        expect(copyNotice({ kind: 'empty' })).toEqual({ text: 'Nothing to copy: this pane has no output yet.', error: false });
        expect(copyToast({ kind: 'unreachable' })).toEqual({ title: "Couldn't copy", body: "Can't reach the host." });
        expect(copyToast({ kind: 'refused' }).body).toBe('The browser refused the clipboard.');
        expect(copyNotice({ kind: 'unreadable', message: 'no such pane' })).toEqual({ text: "Couldn't copy: can't read this pane (no such pane).", error: true });
    });
});
