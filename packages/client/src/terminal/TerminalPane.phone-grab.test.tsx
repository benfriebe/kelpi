/**
 * The phone UI rebuild's integration: the engine's own caret grab as it opens (§N35) must not
 * take the caret from a CHROME field on a phone.
 *
 * Found in the integrated build: the Inbox's "Reply to Claude" opens the session with the composer
 * focused, the engine finishes loading a moment later, and its `open()` focused its textarea. On a
 * phone `TerminalPane` kept that grab for the shown pane (C5: nothing claims the caret there, and
 * the grab is where a tap would have put it), so the reply went into the terminal as raw keys.
 * Now a grab that took a chrome field's caret is undone on a phone; with nothing in use, the grab
 * stands as before, and a desktop is unchanged.
 */

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { createFakePhoneWindow } from '../phone/testing';
import { TerminalPane } from './TerminalPane';
import { createFakePtyApi, createFakeRendererFactory } from './testing';

afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
});

async function flush(): Promise<void> {
    await act(async () => {
        for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

function setup(coarse: boolean) {
    const win = createFakePhoneWindow({ coarse });
    const renderers = createFakeRendererFactory({ cell: { width: 10, height: 20 }, deferOpen: true, autoFocusOnOpen: true });
    const pty = createFakePtyApi();
    // The composer: a chrome field outside the pane.
    const composer = document.createElement('textarea');
    composer.setAttribute('data-testid', 'composer');
    document.body.appendChild(composer);
    const view = render(
        <TerminalPane
            paneID="pane-grab"
            ptyApi={pty}
            focused
            visible
            createRenderer={renderers.factory}
            measure={() => ({ width: 390, height: 700 })}
            formFactorWindow={win}
        />
    );
    const engineInput = (): HTMLTextAreaElement | null => view.container.querySelector('[data-terminal-host] textarea');
    return { renderers, composer, engineInput };
}

describe('TerminalPane: the engine grab and a chrome field on a phone', () => {
    it('gives the caret back to the composer that had it when the engine opened', async () => {
        const h = setup(true);
        await flush();
        act(() => h.composer.focus());
        expect(document.activeElement).toBe(h.composer);
        await act(async () => {
            h.renderers.instances[0]?.settleOpen();
        });
        await flush();
        expect(h.engineInput()).not.toBeNull();
        expect(document.activeElement).toBe(h.composer);
    });

    it('keeps the grab when nothing was in use, as a phone always did (where a tap would put it)', async () => {
        const h = setup(true);
        await flush();
        await act(async () => {
            h.renderers.instances[0]?.settleOpen();
        });
        await flush();
        expect(document.activeElement).toBe(h.engineInput());
    });
});
