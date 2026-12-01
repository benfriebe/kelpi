import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PaneModel } from '../../grid';
import { selectPane } from '../../state';
import type { PhonePromptEntry } from '../prompt-capture';
import { parsePrompt } from '../prompts';
import { resetSharedComposerMemory } from './composer-memory';
import { PhoneDock, type PhoneDockProps } from './PhoneDock';
import { SESSION_PANE, createSessionHost, type SessionHost } from './testing';

const hosts: SessionHost[] = [];
afterEach(() => {
    cleanup();
    for (const host of hosts.splice(0)) host.dispose();
    resetSharedComposerMemory();
});

const MENU = parsePrompt(['Do you want to proceed?', '❯ 1. Yes', '  2. No'].join('\n'));

function ready(revision = 4): PhonePromptEntry {
    return { state: 'ready', prompt: MENU, revision, sending: false, notice: null };
}

function setup(props: Partial<PhoneDockProps> = {}, agentKind: 'claude' | null = 'claude') {
    const host = createSessionHost({ agentKind, status: 'waitingForInput' });
    hosts.push(host);
    const pane = selectPane(host.runtime.store.getState(), SESSION_PANE) as unknown as PaneModel;
    const base: PhoneDockProps = {
        pane,
        hostKey: 'origin',
        runtime: host.runtime,
        status: 'finished',
        waitingKey: `origin/${SESSION_PANE}`,
        prompt: undefined,
        keyboardUp: false,
        viewMode: 'terminal',
        workspaceName: 'api'
    };
    const view = render(<PhoneDock {...base} {...props} />);
    const rerender = (next: Partial<PhoneDockProps>): void => view.rerender(<PhoneDock {...base} {...props} {...next} />);
    const field = (): HTMLTextAreaElement => screen.getByTestId('phone-composer-field') as HTMLTextAreaElement;
    return { host, pane, view, rerender, field };
}

describe('the dock', () => {
    it('is the composer for a terminal pane, and nothing for any other pane', () => {
        const h = setup();
        expect(screen.getByTestId('phone-dock').getAttribute('data-dock')).toBe('composer');
        expect(h.field().placeholder).toBe('Reply to Claude');
        h.rerender({ pane: { ...h.pane, type: 'markdown' } });
        expect(screen.queryByTestId('phone-dock')).toBeNull();
    });

    it('raises the tray over a hidden, inert composer whose height it holds', () => {
        const h = setup();
        const box = screen.getByTestId('phone-dock-composer');
        expect(box.hasAttribute('inert')).toBe(false);
        h.rerender({ prompt: ready() });
        expect(screen.getByTestId('phone-dock').getAttribute('data-dock')).toBe('tray');
        expect(screen.getByTestId('phone-tray')).toBeTruthy();
        // Still mounted (no remount, no height change), but hidden and out of reach.
        expect(screen.getByTestId('phone-dock-composer')).toBe(box);
        expect(box.hasAttribute('inert')).toBe(true);
        expect(box.getAttribute('aria-hidden')).toBe('true');
        expect(box.style.visibility).toBe('hidden');
        expect(box.style.height).not.toBe('');
    });

    it('keeps the composer hidden after an answer that got no reply, and offers nothing again', () => {
        setup({ prompt: { state: 'failed', prompt: null, revision: null, sending: false, notice: 'No answer from the host. Open the pane to check.' } });
        expect(screen.getByTestId('phone-tray-status').textContent).toBe('No answer from the host. Check the terminal before answering again.');
        expect(screen.queryByTestId('phone-tray-answer-1')).toBeNull();
        expect(screen.getByTestId('phone-dock-composer').hasAttribute('inert')).toBe(true);
    });

    it('holds the composer’s Send while a waiting pane’s screen is unread, being read, or unreadable', () => {
        const h = setup({ prompt: undefined });
        fireEvent.change(h.field(), { target: { value: '2' } });
        // Not read yet: a draft must not land in a menu that may be up.
        expect(screen.getByTestId('phone-dock').getAttribute('data-dock')).toBe('composer');
        expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Reading the screen before anything is sent…');
        expect((screen.getByTestId('phone-composer-send') as HTMLButtonElement).disabled).toBe(true);
        h.rerender({ prompt: { state: 'reading', prompt: null, revision: null, sending: false, notice: null } });
        expect((screen.getByTestId('phone-composer-send') as HTMLButtonElement).disabled).toBe(true);
        h.rerender({ prompt: { state: 'failed', prompt: null, revision: null, sending: false, notice: null } });
        expect(screen.getByTestId('phone-composer-notice').textContent).toBe("Couldn't read the screen, so nothing is sent from here. Type into the terminal with ⌨.");
        expect((screen.getByTestId('phone-composer-send') as HTMLButtonElement).disabled).toBe(true);
        // Read, and not a menu: Send is live.
        h.rerender({ prompt: { state: 'ready', prompt: parsePrompt('Done. Anything else?\n> '), revision: 3, sending: false, notice: null } });
        expect(screen.queryByTestId('phone-composer-notice')).toBeNull();
        expect((screen.getByTestId('phone-composer-send') as HTMLButtonElement).disabled).toBe(false);
        // A pane that is not waiting has nothing to hold for.
        h.rerender({ waitingKey: null, prompt: undefined });
        expect((screen.getByTestId('phone-composer-send') as HTMLButtonElement).disabled).toBe(false);
    });

    it('holds the keys that go to the pane with the send', () => {
        const h = setup({ prompt: undefined });
        act(() => h.field().focus());
        for (const key of ['esc', 'ctrl-c', 'shift-tab']) expect((screen.getByTestId(`phone-composer-key-${key}`) as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByTestId('phone-composer-key-esc'));
        expect(h.host.commands('pane-send-key')).toEqual([]);
        // `/` and `@` only touch the draft.
        expect((screen.getByTestId('phone-composer-key-slash') as HTMLButtonElement).disabled).toBe(false);
    });

    it('says when the composer takes and loses focus, and when a rising tray takes it', () => {
        const focus = vi.fn();
        const h = setup({ onComposerFocusChange: focus });
        act(() => h.field().focus());
        expect(focus).toHaveBeenLastCalledWith(true);
        act(() => h.field().blur());
        expect(focus).toHaveBeenLastCalledWith(false);
        act(() => h.field().focus());
        h.rerender({ onComposerFocusChange: focus, prompt: ready() });
        expect(focus).toHaveBeenLastCalledWith(false);
        expect(document.activeElement).not.toBe(h.field());
    });

    it('focuses the composer once when asked (an Inbox card’s "Reply to Claude"), and spends the ask', () => {
        const done = vi.fn();
        const h = setup({ autoFocusComposer: true, onAutoFocusComposerDone: done });
        expect(document.activeElement).toBe(h.field());
        expect(done).toHaveBeenCalledTimes(1);
    });

    it('spends the ask without focusing when a prompt is up', () => {
        const done = vi.fn();
        const h = setup({ autoFocusComposer: true, onAutoFocusComposerDone: done, prompt: ready() });
        expect(document.activeElement).not.toBe(h.field());
        expect(done).toHaveBeenCalledTimes(1);
    });

    it('steps aside for a keyboard that is the terminal’s, and stays for its own', () => {
        const h = setup();
        h.rerender({ keyboardUp: true });
        expect(screen.queryByTestId('phone-dock')).toBeNull();
        h.rerender({ keyboardUp: false });
        act(() => h.field().focus());
        h.rerender({ keyboardUp: true });
        expect(screen.getByTestId('phone-dock')).toBeTruthy();
        expect(document.activeElement).toBe(h.field());
    });

    it('keeps the composer focused through the re-read after "tell Claude", and lets go of its Send once the menu has gone', () => {
        const tellMenu = parsePrompt(['Do you want to proceed?', '❯ 1. Yes', '  2. No, and tell Claude what to do differently (esc)'].join('\n'));
        const asked: PhonePromptEntry = { state: 'ready', prompt: tellMenu, revision: 7, sending: false, notice: null };
        const h = setup({ prompt: asked });
        fireEvent.click(screen.getByTestId('phone-tray-answer-2'));
        // The answer is on its way (`answerPrompt` marks the entry sending in the same tap).
        h.rerender({ prompt: { ...asked, sending: true } });
        expect(screen.queryByTestId('phone-tray')).toBeNull();
        expect(document.activeElement).toBe(h.field());
        expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Waiting for Claude to leave the prompt…');
        // The re-read: the old prompt is kept while it reads. No tray, no lost focus.
        h.rerender({ prompt: { ...asked, state: 'reading', sending: false } });
        expect(screen.queryByTestId('phone-tray')).toBeNull();
        expect(document.activeElement).toBe(h.field());
        // Read: Claude's own input, not a menu. The composer is live, still focused.
        h.rerender({ prompt: { state: 'ready', prompt: parsePrompt('What should Claude do instead?\n> '), revision: 8, sending: false, notice: null } });
        expect(screen.getByTestId('phone-dock').getAttribute('data-dock')).toBe('composer');
        expect(document.activeElement).toBe(h.field());
        expect(screen.queryByTestId('phone-composer-notice')).toBeNull();
    });

    it('gives the dock back to the tray when the re-read after "tell Claude" finds a menu still up', () => {
        const tellMenu = parsePrompt(['Do you want to proceed?', '❯ 1. Yes', '  2. No, and tell Claude what to do differently (esc)'].join('\n'));
        const asked: PhonePromptEntry = { state: 'ready', prompt: tellMenu, revision: 7, sending: false, notice: null };
        const h = setup({ prompt: asked });
        fireEvent.click(screen.getByTestId('phone-tray-answer-2'));
        h.rerender({ prompt: { ...asked, sending: true } });
        expect(document.activeElement).toBe(h.field());
        // Refused (the screen moved): the re-read carries the notice, and the menu may still be
        // up, so the tray is back at once, before the reading lands.
        h.rerender({ prompt: { ...asked, state: 'reading', sending: false, notice: 'The prompt changed. Check it again.' } });
        expect(screen.getByTestId('phone-dock').getAttribute('data-dock')).toBe('tray');
        expect(document.activeElement).not.toBe(h.field());
        h.rerender({ prompt: { ...asked, state: 'ready', revision: 9, sending: false, notice: 'The prompt changed. Check it again.' } });
        expect(screen.getByTestId('phone-dock').getAttribute('data-dock')).toBe('tray');
    });

    it('starts a fresh tray for another pane’s wait: an armed grant does not carry over', () => {
        const grantMenu = parsePrompt(['Do you want to proceed?', '❯ 1. Yes', "  2. Yes, and don't ask again for npm test commands", '  3. No'].join('\n'));
        const asked: PhonePromptEntry = { state: 'ready', prompt: grantMenu, revision: 7, sending: false, notice: null };
        const h = setup({ prompt: asked });
        fireEvent.click(screen.getByTestId('phone-tray-answer-2'));
        expect(screen.getByTestId('phone-tray-answer-2').getAttribute('data-state')).toBe('armed');
        // The same reading object, so only the wait's key differs.
        h.rerender({ waitingKey: 'origin/another-pane', prompt: asked });
        expect(screen.getByTestId('phone-tray-answer-2').getAttribute('data-state')).toBe('idle');
    });

    it('stays in the Text view, the same dock', () => {
        setup({ viewMode: 'text' });
        expect(screen.getByTestId('phone-dock').getAttribute('data-view')).toBe('text');
        expect(screen.getByTestId('phone-composer')).toBeTruthy();
    });
});
