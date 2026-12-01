import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonObject } from '@kelpi/protocol';

import { PhoneTextView, SELECT_HINT, type PhoneTextViewProps } from './PhoneTextView';
import { TEXT_SIZE_DEFAULT, TEXT_SIZE_KEY } from './text-view';
import { SESSION_PANE, createMemoryStorage, createSessionHost, type SessionHost } from './testing';

const hosts: SessionHost[] = [];
afterEach(() => {
    cleanup();
    for (const host of hosts.splice(0)) host.dispose();
    vi.restoreAllMocks();
});

const LOG = [
    '$ node --test --watch test/',
    '\u001b[32m✔\u001b[0m feedOnOffer multiplies area by cover (0.4ms)',
    '✔ dailyDemand is head times intake (0.2ms)',
    '✖ grazingDays stops at the residual (1.9ms)',
    '  AssertionError: Expected values to be strictly equal: 3 !== 4',
    'ℹ watching for file changes…'
].join('\n');

/** A pane whose screen a test can change; every capture reads it as the daemon would. */
function pane(initial: string, init: { altScreen?: boolean } = {}) {
    const state = { text: initial, revision: 41, altScreen: init.altScreen === true, refuse: null as string | null };
    const answer = (payload: JsonObject): Record<string, unknown> | 'hang' => {
        if (payload['command'] !== 'pane-capture') return { ok: true };
        if (state.refuse !== null) return { ok: false, error: state.refuse };
        const lines = state.text.split('\n');
        const text = payload['scrollback'] === true ? state.text : typeof payload['lines'] === 'number' ? lines.slice(-payload['lines']).join('\n') : lines.slice(-3).join('\n');
        return { ok: true, text, revision: state.revision, alt_screen: state.altScreen, cursor: { row: 0, col: 0 } };
    };
    return {
        state,
        answer,
        print(more: string) {
            state.text = `${state.text}\n${more}`;
            state.revision += 1;
        }
    };
}

function setup(screenText = LOG, props: Partial<PhoneTextViewProps> = {}, init: { altScreen?: boolean } = {}) {
    const host = createSessionHost({ agentKind: null });
    hosts.push(host);
    const fake = pane(screenText, init);
    host.answer(fake.answer);
    const storage = createMemoryStorage();
    const copied: string[] = [];
    const view = render(
        <PhoneTextView
            runtime={host.runtime}
            paneID={SESSION_PANE}
            visible
            pollMs={20}
            storage={storage}
            copyText={(text) => {
                copied.push(text);
                return Promise.resolve();
            }}
            {...props}
        />
    );
    const captures = () => host.commands('pane-capture');
    const text = () => screen.getByTestId('phone-text-view-text');
    return { host, fake, storage, copied, view, captures, text };
}

describe('reading the pane', () => {
    it('shows the screen and scrollback as plain, selectable, wrapping text', async () => {
        const h = setup();
        await waitFor(() => expect(h.text().textContent).toContain('feedOnOffer multiplies'));
        expect(h.text().textContent).not.toContain('\u001b');
        expect(h.text().style.whiteSpace).toBe('pre-wrap');
        expect(h.text().style.userSelect).toBe('text');
        expect(h.captures()[0]).toEqual({ command: 'pane-capture', target: SESSION_PANE, scrollback: true });
    });

    it('asks for the revision once a second and reads everything again only when it moved', async () => {
        const h = setup();
        await waitFor(() => expect(h.text().textContent).toContain('watching'));
        await waitFor(() => expect(h.captures().filter((payload) => payload['lines'] === 1).length).toBeGreaterThanOrEqual(3));
        // Nothing printed: no second full read.
        expect(h.captures().filter((payload) => payload['scrollback'] === true)).toHaveLength(1);
        act(() => h.fake.print('✔ grazingDays stops at the residual (0.9ms)'));
        await waitFor(() => expect(h.text().textContent).toContain('(0.9ms)'));
        expect(h.captures().filter((payload) => payload['scrollback'] === true)).toHaveLength(2);
    });

    it('asks nothing while it is not visible, and catches up when it is again', async () => {
        const h = setup(LOG, { visible: false });
        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(h.captures()).toEqual([]);
        h.view.rerender(<PhoneTextView runtime={h.host.runtime} paneID={SESSION_PANE} visible pollMs={20} storage={h.storage} />);
        await waitFor(() => expect(h.text().textContent).toContain('watching'));
    });

    it('stops asking while the page is hidden', async () => {
        const h = setup();
        await waitFor(() => expect(h.captures().length).toBeGreaterThan(1));
        const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        act(() => document.dispatchEvent(new Event('visibilitychange')));
        await new Promise((resolve) => setTimeout(resolve, 40));
        const count = h.captures().length;
        await new Promise((resolve) => setTimeout(resolve, 80));
        expect(h.captures().length).toBe(count);
        hidden.mockReturnValue('visible');
        act(() => document.dispatchEvent(new Event('visibilitychange')));
        await waitFor(() => expect(h.captures().length).toBeGreaterThan(count));
    });

    it('says why when the pane cannot be read', async () => {
        const h = setup();
        h.fake.state.refuse = 'pane is not a terminal (type: web)';
        await waitFor(() => expect(screen.getByTestId('phone-text-view-banner').textContent).toBe("Can't read this pane: pane is not a terminal (type: web)."));
    });

    it('keeps the last reading and says when it was read once the host goes away', async () => {
        const h = setup();
        await waitFor(() => expect(h.text().textContent).toContain('watching'));
        h.host.answer(() => 'hang');
        await new Promise((resolve) => setTimeout(resolve, 40));
        act(() => h.host.socket.serverClose());
        await waitFor(() => expect(screen.getByTestId('phone-text-view-banner').textContent).toMatch(/^Can't reach the host\. Showing what was read at \d\d:\d\d\.$/));
        expect(h.text().textContent).toContain('watching');
        // Nothing is asked while the link is down: a queued ask would be flushed on reconnect.
        const asked = h.captures().length;
        await new Promise((resolve) => setTimeout(resolve, 80));
        expect(h.captures().length).toBe(asked);
    });

    it('says a full-screen program has no scrollback', async () => {
        setup('vim screen', {}, { altScreen: true });
        await waitFor(() => expect(screen.getByTestId('phone-text-view-banner').textContent).toBe('This program draws its own screen, so there is no scrollback to show.'));
    });
});

describe('following output', () => {
    function layout(box: HTMLElement, size: { scrollHeight: number; clientHeight: number }) {
        Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => size.scrollHeight });
        Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => size.clientHeight });
    }

    it('follows new output from the bottom, and keeps the reading position above it', async () => {
        const h = setup();
        const box = screen.getByTestId('phone-text-view-scroller');
        const size = { scrollHeight: 1000, clientHeight: 400 };
        layout(box, size);
        await waitFor(() => expect(h.text().textContent).toContain('watching'));
        expect(box.scrollTop).toBe(1000);

        size.scrollHeight = 1200;
        act(() => h.fake.print('more output'));
        await waitFor(() => expect(box.scrollTop).toBe(1200));

        // The reader scrolls up to read; new output arrives and the position stays.
        box.scrollTop = 300;
        fireEvent.scroll(box);
        size.scrollHeight = 1400;
        act(() => h.fake.print('even more'));
        await waitFor(() => expect(h.text().textContent).toContain('even more'));
        expect(box.scrollTop).toBe(300);
    });
});

describe('selecting', () => {
    it('holds new output while a selection is open in the view, then shows the newest', async () => {
        const h = setup();
        await waitFor(() => expect(h.text().textContent).toContain('watching'));
        const node = h.text().querySelector('span')?.firstChild;
        if (node === null || node === undefined) throw new Error('no text node');
        const range = document.createRange();
        range.setStart(node, 2);
        range.setEnd(node, 12);
        document.getSelection()?.removeAllRanges();
        document.getSelection()?.addRange(range);

        act(() => h.fake.print('a line printed while selecting'));
        await waitFor(() => expect(screen.getByTestId('phone-text-view-notice').textContent).toBe('New output is held while you select.'));
        expect(h.text().textContent).not.toContain('a line printed while selecting');
        // The selection survives: its text node was not replaced.
        expect(document.getSelection()?.toString()).toBe(LOG.replace(/\u001b\[[0-9;]*m/g, '').slice(2, 12));

        act(() => {
            document.getSelection()?.removeAllRanges();
            document.dispatchEvent(new Event('selectionchange'));
        });
        await waitFor(() => expect(h.text().textContent).toContain('a line printed while selecting'));
        expect(screen.queryByTestId('phone-text-view-notice')).toBeNull();
    });
});

describe('the tools', () => {
    it('copies the last output: what follows the last prompt', async () => {
        const h = setup();
        await waitFor(() => expect(h.text().textContent).toContain('watching'));
        fireEvent.click(screen.getByTestId('phone-text-view-copy'));
        await waitFor(() => expect(screen.getByTestId('phone-text-view-notice').textContent).toBe('Copied the last output (5 lines)'));
        expect(h.copied[0]?.split('\n')[0]).toBe('✔ feedOnOffer multiplies area by cover (0.4ms)');
        expect(h.copied[0]).not.toContain('$ node');
    });

    it('copies the screen when there is no prompt to go by', async () => {
        const h = setup('Claude: done.\nAll 50 runs passed.\nWant a PR?');
        await waitFor(() => expect(h.text().textContent).toContain('Want a PR?'));
        fireEvent.click(screen.getByTestId('phone-text-view-copy'));
        await waitFor(() => expect(screen.getByTestId('phone-text-view-notice').textContent).toBe('No prompt found, so copied the screen (3 lines)'));
        expect(h.copied).toEqual(['Claude: done.\nAll 50 runs passed.\nWant a PR?']);
    });

    it('finds text, starting at the newest match, and steps both ways', async () => {
        const h = setup();
        await waitFor(() => expect(h.text().textContent).toContain('watching'));
        fireEvent.click(screen.getByTestId('phone-text-view-find-open'));
        const field = screen.getByTestId('phone-text-view-find-field');
        fireEvent.change(field, { target: { value: 'ms)' } });
        expect(screen.getByTestId('phone-text-view-find-count').textContent).toBe('3 of 3');
        expect(h.text().querySelectorAll('mark')).toHaveLength(3);
        expect(h.text().querySelector('mark[data-current="true"]')?.getAttribute('data-match')).toBe('2');
        fireEvent.click(screen.getByTestId('phone-text-view-find-previous'));
        expect(screen.getByTestId('phone-text-view-find-count').textContent).toBe('2 of 3');
        fireEvent.click(screen.getByTestId('phone-text-view-find-next'));
        fireEvent.click(screen.getByTestId('phone-text-view-find-next'));
        expect(screen.getByTestId('phone-text-view-find-count').textContent).toBe('1 of 3');
        fireEvent.change(field, { target: { value: 'nowhere' } });
        expect(screen.getByTestId('phone-text-view-find-count').textContent).toBe('No matches');
        fireEvent.click(screen.getByTestId('phone-text-view-find-done'));
        expect(h.text().querySelectorAll('mark')).toHaveLength(0);
        expect(screen.getByTestId('phone-text-view-tools')).toBeTruthy();
        // The text is untouched by the marks.
        expect(h.text().textContent).toContain('feedOnOffer multiplies area by cover (0.4ms)');
    });

    it('changes the text size and keeps it on the phone', async () => {
        const h = setup();
        await waitFor(() => expect(h.text().textContent).toContain('watching'));
        expect(h.text().style.fontSize).toBe(`${String(TEXT_SIZE_DEFAULT)}px`);
        fireEvent.click(screen.getByTestId('phone-text-view-larger'));
        fireEvent.click(screen.getByTestId('phone-text-view-larger'));
        expect(h.text().style.fontSize).toBe(`${String(TEXT_SIZE_DEFAULT + 2)}px`);
        fireEvent.click(screen.getByTestId('phone-text-view-smaller'));
        expect(h.storage.data.get(TEXT_SIZE_KEY)).toBe(String(TEXT_SIZE_DEFAULT + 1));
        // No daemon state: a size is this phone's, not the pane's.
        expect(h.host.commands().filter((payload) => payload['command'] !== 'pane-capture')).toEqual([]);
    });
});

describe('a temporary mode, opened for an errand (device round 3)', () => {
    it('opened for Find, focuses the field as it mounts, keeps the newest output in view, and its Done is the way back', async () => {
        const onDone = vi.fn();
        const h = setup(LOG, { opening: 'find', onDone });
        const field = screen.getByTestId('phone-text-view-find-field');
        expect(document.activeElement).toBe(field);
        const box = screen.getByTestId('phone-text-view-scroller');
        Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 900 });
        await waitFor(() => expect(h.text().textContent).toContain('watching'));
        // Find is open but holds no query yet: the reading still follows the newest output.
        expect(box.scrollTop).toBe(900);
        fireEvent.change(field, { target: { value: 'ms)' } });
        expect(screen.getByTestId('phone-text-view-find-count').textContent).toBe('3 of 3');
        // Finding was the errand: its Done leaves the view (the strip is never shown).
        expect(screen.getByTestId('phone-text-view-find-done').getAttribute('aria-label')).toBe('Done, back to the terminal');
        fireEvent.click(screen.getByTestId('phone-text-view-find-done'));
        expect(onDone).toHaveBeenCalledTimes(1);
        // Escape in the field is the same way back.
        fireEvent.keyDown(field, { key: 'Escape' });
        expect(onDone).toHaveBeenCalledTimes(2);
    });

    it('opened to select, says how, raises no keyboard, and has Done pinned at the end of its tools', async () => {
        const onDone = vi.fn();
        const h = setup(LOG, { opening: 'select', onDone });
        expect(screen.getByTestId('phone-text-view-notice').textContent).toBe(SELECT_HINT);
        expect(screen.queryByTestId('phone-text-view-find')).toBeNull();
        expect(document.activeElement).toBe(document.body);
        await waitFor(() => expect(h.text().textContent).toContain('watching'));
        // A Find opened from the strip closes back to the strip.
        fireEvent.click(screen.getByTestId('phone-text-view-find-open'));
        expect(screen.getByTestId('phone-text-view-find-done').getAttribute('aria-label')).toBe('Close Find');
        fireEvent.click(screen.getByTestId('phone-text-view-find-done'));
        expect(screen.getByTestId('phone-text-view-tools')).toBeTruthy();
        expect(onDone).not.toHaveBeenCalled();
        const done = screen.getByTestId('phone-text-view-done');
        // Outside the tools' own scroller, so it is never scrolled off a narrow phone.
        expect(done.parentElement).toBe(screen.getByTestId('phone-text-view-tools'));
        fireEvent.click(done);
        expect(onDone).toHaveBeenCalledTimes(1);
    });

    it('draws no Done where nothing takes it (the lab)', () => {
        setup();
        expect(screen.queryByTestId('phone-text-view-done')).toBeNull();
    });

    it('says when there is nothing to copy rather than copying the prompt', async () => {
        const h = setup('studio:api ben$ ');
        await waitFor(() => expect(h.text().textContent).toContain('ben$'));
        fireEvent.click(screen.getByTestId('phone-text-view-copy'));
        expect(screen.getByTestId('phone-text-view-notice').textContent).toBe('Nothing to copy: this pane has no output yet.');
        expect(h.copied).toEqual([]);
    });
});

describe('box-drawn frames', () => {
    const BOXED = [
        '● Now I will run the grazing tests.',
        '',
        `╭${'─'.repeat(58)}╮`,
        `│ Bash command${' '.repeat(45)}│`,
        `│   node --test test/grazing.test.js${' '.repeat(23)}│`,
        `╰${'─'.repeat(58)}╯`,
        'after the box'
    ].join('\n');

    it('keeps a frame whole in its own sideways scroller while the rest reflows, and marks Find inside it', async () => {
        const h = setup(BOXED);
        await waitFor(() => expect(h.text().textContent).toContain('after the box'));
        const frames = screen.getAllByTestId('phone-text-view-frame');
        expect(frames).toHaveLength(1);
        const frame = frames[0];
        if (frame === undefined) throw new Error('no frame');
        expect(frame.style.whiteSpace).toBe('pre');
        expect(frame.className).toContain('overflow-x-auto');
        expect(frame.textContent).toBe(BOXED.split('\n').slice(2, 6).join('\n'));
        // The text around it still wraps, and the whole is exactly what was captured.
        expect(h.text().style.whiteSpace).toBe('pre-wrap');
        expect(h.text().textContent).toBe(BOXED);

        fireEvent.click(screen.getByTestId('phone-text-view-find-open'));
        fireEvent.change(screen.getByTestId('phone-text-view-find-field'), { target: { value: 'grazing' } });
        expect(screen.getByTestId('phone-text-view-find-count').textContent).toBe('2 of 2');
        expect(frame.querySelector('mark[data-current="true"]')?.textContent).toBe('grazing');
    });

    it('says when its Find field takes and leaves the keyboard', async () => {
        const focus: boolean[] = [];
        const h = setup(LOG, { onInputFocusChange: (focused) => focus.push(focused) });
        await waitFor(() => expect(h.text().textContent).toContain('watching'));
        fireEvent.click(screen.getByTestId('phone-text-view-find-open'));
        act(() => (screen.getByTestId('phone-text-view-find-field') as HTMLInputElement).focus());
        expect(focus).toEqual([true]);
        fireEvent.click(screen.getByTestId('phone-text-view-find-done'));
        expect(focus.at(-1)).toBe(false);
    });
});
