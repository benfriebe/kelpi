import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { JsonObject } from '@kelpi/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetAttachmentSets, setAttachmentDeps } from '../attach/attachments';
import { memoryPhotoCache } from '../attach/photo-cache';
import { PhoneComposer, SHIFT_TAB_BYTES, type PhoneComposerProps } from './PhoneComposer';
import { composerKey, createComposerMemory, resetSharedComposerMemory, type ComposerMemory } from './composer-memory';
import { STEER_WAIT_MS } from './composer-send';
import { SESSION_PANE, createMemoryStorage, createSessionHost, type SessionHost, type SessionPaneFields } from './testing';

const hosts: SessionHost[] = [];
afterEach(() => {
    cleanup();
    for (const host of hosts.splice(0)) host.dispose();
    resetSharedComposerMemory();
    resetAttachmentSets();
});

const instant = (): Promise<void> => Promise.resolve();

function setup(fields: SessionPaneFields = { agentKind: 'claude' }, props: Partial<PhoneComposerProps> = {}) {
    const host = createSessionHost(fields);
    hosts.push(host);
    const memory = props.memory ?? createComposerMemory({ storage: createMemoryStorage() });
    const onSent = vi.fn();
    const view = render(<PhoneComposer runtime={host.runtime} hostKey="origin" paneID={SESSION_PANE} memory={memory} sleep={instant} onSent={onSent} {...props} />);
    const field = () => screen.getByTestId('phone-composer-field') as HTMLTextAreaElement;
    const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
    const sends = () => host.commands().filter((payload) => payload['command'] === 'pane-send' || payload['command'] === 'pane-send-key');
    return { host, memory, onSent, view, field, type, sends };
}

describe('the composer field', () => {
    it('names the pane kind and is a prose field for an agent, a command field for a shell', () => {
        const claude = setup({ agentKind: 'claude' });
        expect(claude.field().placeholder).toBe('Reply to Claude');
        expect(claude.field().getAttribute('enterkeyhint')).toBe('enter');
        expect(claude.field().getAttribute('autocapitalize')).toBe('sentences');
        expect(claude.field().getAttribute('autocorrect')).toBe('on');
        // Under 16 px iOS zooms the page in when the field takes focus.
        expect(claude.field().style.fontSize).toBe('16px');
        cleanup();

        const codex = setup({ agentKind: 'codex' });
        expect(codex.field().placeholder).toBe('Message Codex');
        cleanup();

        const shell = setup({ agentKind: null });
        expect(shell.field().placeholder).toBe('Run a command');
        expect(shell.field().getAttribute('autocapitalize')).toBe('off');
        expect(shell.field().getAttribute('autocorrect')).toBe('off');
    });

    it('lets Return make a new line and sends only from Send', async () => {
        const h = setup();
        h.type('first line');
        fireEvent.keyDown(h.field(), { key: 'Enter' });
        expect(h.sends()).toEqual([]);
        expect((screen.getByTestId('phone-composer-send') as HTMLButtonElement).disabled).toBe(false);
    });

    it('focuses itself when asked to', () => {
        const h = setup({ agentKind: 'claude' }, { autoFocus: true });
        expect(document.activeElement).toBe(h.field());
    });
});

describe('sending', () => {
    it('pastes the text, presses Enter as its own key, then empties the field and forgets the draft', async () => {
        const h = setup();
        h.type('Open a PR, and pin the clock\n\n');
        expect(h.memory.get(composerKey('origin', SESSION_PANE)).draft).toBe('Open a PR, and pin the clock\n\n');
        fireEvent.click(screen.getByTestId('phone-composer-send'));
        await waitFor(() => expect(h.onSent).toHaveBeenCalledWith({ text: 'Open a PR, and pin the clock', mode: 'send' }));
        expect(h.sends()).toEqual([
            { command: 'pane-send', target: SESSION_PANE, text: 'Open a PR, and pin the clock', bare: true },
            { command: 'pane-send-key', target: SESSION_PANE, key: 'enter' }
        ]);
        expect(h.field().value).toBe('');
        expect(h.memory.get(composerKey('origin', SESSION_PANE))).toMatchObject({ draft: '', sending: null, sent: ['Open a PR, and pin the clock'] });
    });

    it('sends nothing for a blank field', () => {
        const h = setup();
        h.type('   \n ');
        expect((screen.getByTestId('phone-composer-send') as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByTestId('phone-composer-send'));
        expect(h.sends()).toEqual([]);
    });

    it('puts a refused message back in the field and says why', async () => {
        const h = setup();
        h.host.answer((payload) => (payload['command'] === 'pane-send' ? { ok: false, error: 'pane not found' } : { ok: true }));
        h.type('use the paddock colour');
        fireEvent.click(screen.getByTestId('phone-composer-send'));
        await waitFor(() => expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Not sent: pane not found.'));
        expect(h.field().value).toBe('use the paddock colour');
        expect(h.memory.get(composerKey('origin', SESSION_PANE))).toMatchObject({ draft: 'use the paddock colour', sending: null, sent: [] });
        expect(h.onSent).not.toHaveBeenCalled();
    });

    it('puts the text back, in front of anything typed since, when the link drops mid-send', async () => {
        const h = setup();
        h.host.answer(() => 'hang');
        h.type('first message');
        fireEvent.click(screen.getByTestId('phone-composer-send'));
        await waitFor(() => expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Sending…'));
        // Written down before it left the field: a page killed now keeps it.
        expect(h.memory.get(composerKey('origin', SESSION_PANE)).sending).toBe('first message');
        h.type('typed while it was sending');
        act(() => h.host.socket.serverClose());
        await waitFor(() => expect(screen.getByTestId('phone-composer-notice').textContent).toMatch(/may have reached the pane/));
        expect(h.field().value).toBe('first message\n\ntyped while it was sending');
        expect(h.sends().filter((payload) => payload['command'] === 'pane-send-key')).toEqual([]);
    });

    it('sends once however fast Send is tapped twice', async () => {
        const h = setup();
        h.type('only once');
        const send = screen.getByTestId('phone-composer-send');
        // Both taps in one batch, before React re-renders and disables the button.
        act(() => {
            send.click();
            send.click();
        });
        await waitFor(() => expect(h.onSent).toHaveBeenCalledTimes(1));
        expect(h.sends().filter((payload) => payload['command'] === 'pane-send')).toHaveLength(1);
    });

    it('waits on a send still in flight when mounted again, and never offers the text twice', async () => {
        const memory = createComposerMemory({ storage: createMemoryStorage() });
        const h = setup({ agentKind: 'claude' }, { memory });
        let release: (reply: Record<string, unknown>) => void = () => {};
        h.host.answer((payload) => (payload['command'] === 'pane-send' ? new Promise((resolve) => (release = resolve)) : { ok: true }));
        h.type('sent from the first composer');
        fireEvent.click(screen.getByTestId('phone-composer-send'));
        await waitFor(() => expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Sending…'));

        // The shell swaps views mid-send: a new composer for the same pane.
        h.view.unmount();
        render(<PhoneComposer runtime={h.host.runtime} hostKey="origin" paneID={SESSION_PANE} memory={memory} sleep={instant} />);
        expect(h.field().value).toBe('');
        expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Sending…');

        act(() => release({ ok: true }));
        await waitFor(() => expect(screen.queryByTestId('phone-composer-notice')).toBeNull());
        expect(h.field().value).toBe('');
        expect(memory.get(composerKey('origin', SESSION_PANE))).toMatchObject({ draft: '', sending: null, sent: ['sent from the first composer'] });
        expect(h.sends().filter((payload) => payload['command'] === 'pane-send')).toHaveLength(1);
    });

    it('puts a failed send back in the composer mounted since, with what was typed there', async () => {
        const memory = createComposerMemory({ storage: createMemoryStorage() });
        const h = setup({ agentKind: 'claude' }, { memory });
        h.host.answer(() => 'hang');
        h.type('first');
        fireEvent.click(screen.getByTestId('phone-composer-send'));
        await waitFor(() => expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Sending…'));
        h.view.unmount();
        render(<PhoneComposer runtime={h.host.runtime} hostKey="origin" paneID={SESSION_PANE} memory={memory} sleep={instant} />);
        h.type('second');
        act(() => h.host.socket.serverClose());
        await waitFor(() => expect(h.field().value).toBe('first\n\nsecond'));
        expect(screen.getByTestId('phone-composer-notice').textContent).toMatch(/may have reached the pane/);
        expect(memory.get(composerKey('origin', SESSION_PANE))).toMatchObject({ draft: 'first\n\nsecond', sending: null, notice: null });
    });

    it('keeps the reason a send failed for when the person comes back to the pane', async () => {
        const memory = createComposerMemory({ storage: createMemoryStorage() });
        const h = setup({ agentKind: 'claude' }, { memory });
        h.host.answer(() => 'hang');
        h.type('sent, then I left');
        fireEvent.click(screen.getByTestId('phone-composer-send'));
        await waitFor(() => expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Sending…'));
        // Off to another pane; the link drops while nobody is looking at this one.
        h.view.unmount();
        act(() => h.host.socket.serverClose());
        await waitFor(() => expect(memory.get(composerKey('origin', SESSION_PANE)).sending).toBeNull());

        render(<PhoneComposer runtime={h.host.runtime} hostKey="origin" paneID={SESSION_PANE} memory={memory} sleep={instant} />);
        expect(h.field().value).toBe('sent, then I left');
        expect(screen.getByTestId('phone-composer-notice').textContent).toMatch(/may have reached the pane/);
        // Shown once: taken from the memory.
        expect(memory.get(composerKey('origin', SESSION_PANE)).notice).toBeNull();
    });

    it('offers Enter on return to a pane whose message was typed but not submitted', async () => {
        const memory = createComposerMemory({ storage: createMemoryStorage() });
        const h = setup({ agentKind: 'claude' }, { memory });
        let release: (reply: Record<string, unknown>) => void = () => {};
        h.host.answer((payload) => (payload['key'] === 'enter' ? new Promise((resolve) => (release = resolve)) : { ok: true }));
        h.type('typed, not submitted');
        fireEvent.click(screen.getByTestId('phone-composer-send'));
        await waitFor(() => expect(h.sends().at(-1)).toMatchObject({ key: 'enter' }));
        h.view.unmount();
        act(() => release({ ok: false, error: 'busy' }));
        await waitFor(() => expect(memory.get(composerKey('origin', SESSION_PANE)).notice?.pressEnter).toBe(true));

        render(<PhoneComposer runtime={h.host.runtime} hostKey="origin" paneID={SESSION_PANE} memory={memory} sleep={instant} />);
        expect(h.field().value).toBe('');
        expect(screen.getByTestId('phone-composer-press-enter')).toBeTruthy();
    });

    it('sends nothing while the link is down, and keeps the text in the field', async () => {
        const h = setup();
        act(() => h.host.socket.serverClose());
        h.type('wait for the link');
        fireEvent.click(screen.getByTestId('phone-composer-send'));
        expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Not connected to the host. Nothing was sent.');
        expect(h.field().value).toBe('wait for the link');
        expect(h.sends()).toEqual([]);
        expect(h.memory.get(composerKey('origin', SESSION_PANE))).toMatchObject({ draft: 'wait for the link', sending: null });
    });

    it('keeps a message whose Enter failed out of the field, and offers Enter', async () => {
        const h = setup();
        h.host.answer((payload) => (payload['command'] === 'pane-send-key' && payload['key'] === 'enter' && h.sends().length < 3 ? { ok: false, error: 'busy' } : { ok: true }));
        h.type('half sent');
        fireEvent.click(screen.getByTestId('phone-composer-send'));
        await waitFor(() => expect(screen.getByTestId('phone-composer-notice').textContent).toMatch(/Typed into the pane, but Enter did not go through/));
        // In the pane already: sending it again would type it twice. ↑ still has it.
        expect(h.field().value).toBe('');
        expect(h.memory.get(composerKey('origin', SESSION_PANE)).sent).toEqual(['half sent']);
        fireEvent.click(screen.getByTestId('phone-composer-press-enter'));
        await waitFor(() => expect(h.sends().at(-1)).toEqual({ command: 'pane-send-key', target: SESSION_PANE, key: 'enter' }));
        await waitFor(() => expect(screen.queryByTestId('phone-composer-notice')).toBeNull());
    });
});

describe('drafts', () => {
    it('keeps a draft per pane across a reload, and never mixes two hosts', () => {
        const memory = createComposerMemory({ storage: createMemoryStorage() });
        const first = setup({ agentKind: 'claude' }, { memory });
        first.type('half a thought');
        first.view.unmount();

        const again = setup({ agentKind: 'claude' }, { memory });
        expect(again.field().value).toBe('half a thought');
        again.view.rerender(<PhoneComposer runtime={again.host.runtime} hostKey="phone:studio" paneID={SESSION_PANE} memory={memory} sleep={instant} />);
        expect(again.field().value).toBe('');
    });

    it('survives a real reload through localStorage', () => {
        const first = setup({ agentKind: 'claude' }, { memory: undefined });
        first.type('kept in localStorage');
        first.view.unmount();
        resetSharedComposerMemory();
        const again = setup({ agentKind: 'claude' }, { memory: undefined });
        expect(again.field().value).toBe('kept in localStorage');
    });

    it('brings back a message a dead page was sending, with a note to check the pane', () => {
        const memory = createComposerMemory({ storage: createMemoryStorage() });
        // The page sent one message, the person kept typing, and the page died.
        memory.beginSend(composerKey('origin', SESSION_PANE), 'the one in flight');
        memory.setDraft(composerKey('origin', SESSION_PANE), 'the next thought');
        const h = setup({ agentKind: 'claude' }, { memory });
        expect(h.field().value).toBe('the one in flight\n\nthe next thought');
        expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Kelpi closed while this was sending. Check the pane before sending it again.');
        expect(memory.get(composerKey('origin', SESSION_PANE)).sending).toBeNull();
    });
});

describe('while the agent works', () => {
    it('offers Stop with an empty field: Esc for an agent', async () => {
        const h = setup({ agentKind: 'claude', status: 'running' });
        expect(screen.queryByTestId('phone-composer-send')).toBeNull();
        expect(screen.getByTestId('phone-composer').getAttribute('data-layout')).toBe('stop');
        fireEvent.click(screen.getByTestId('phone-composer-stop'));
        await waitFor(() => expect(h.sends()).toEqual([{ command: 'pane-send-key', target: SESSION_PANE, key: 'escape' }]));
    });

    it('stops a shell with ⌃C', async () => {
        const h = setup({ agentKind: null, status: 'running' });
        fireEvent.click(screen.getByTestId('phone-composer-stop'));
        await waitFor(() => expect(h.sends()).toEqual([{ command: 'pane-send-key', target: SESSION_PANE, key: 'ctrl-c' }]));
    });

    it('offers Steer now and Queue once there is text, says when Queue is read, and Queue sends at once', async () => {
        const h = setup({ agentKind: 'claude', status: 'running' });
        h.type('also check the labels in dark mode');
        expect(screen.getByTestId('phone-composer').getAttribute('data-layout')).toBe('steer-or-queue');
        expect(screen.getByTestId('phone-composer-steer').textContent).toBe('Steer now');
        // Not "for next turn": Claude Code can absorb a queued message mid-turn.
        expect(screen.getByTestId('phone-composer-queue').textContent).toBe('Queue');
        expect(screen.getByTestId('phone-composer-queue-help').textContent).toBe('Claude reads it at its next step');
        expect(screen.getByTestId('phone-composer-queue').getAttribute('aria-describedby')).toBe(screen.getByTestId('phone-composer-queue-help').id);
        fireEvent.click(screen.getByTestId('phone-composer-queue'));
        await waitFor(() => expect(h.onSent).toHaveBeenCalledWith({ text: 'also check the labels in dark mode', mode: 'queue' }));
        expect(h.sends().map((payload) => payload['command'])).toEqual(['pane-send', 'pane-send-key']);
        expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Queued for Claude');
    });

    it('steers: Esc, then the message as soon as the agent stops', async () => {
        // The steer timeout never fires here, so only the status change can end the wait.
        const h = setup({ agentKind: 'claude', status: 'running' }, { sleep: (ms) => (ms === STEER_WAIT_MS ? new Promise(() => {}) : Promise.resolve()) });
        h.type('use the paddock colour instead');
        fireEvent.click(screen.getByTestId('phone-composer-steer'));
        await waitFor(() => expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Waiting for Claude to stop…'));
        expect(h.sends()).toEqual([{ command: 'pane-send-key', target: SESSION_PANE, key: 'escape' }]);
        h.host.setPane({ status: 'waitingForInput' });
        await waitFor(() => expect(h.onSent).toHaveBeenCalledWith({ text: 'use the paddock colour instead', mode: 'steer' }));
        expect(h.sends().map((payload) => payload['key'] ?? payload['text'])).toEqual(['escape', 'use the paddock colour instead', 'enter']);
    });

    it('steers after 1.5 s when the agent never reports stopping (Claude fires no hook on Esc)', async () => {
        const waited: number[] = [];
        const h = setup({ agentKind: 'claude', status: 'running' }, { sleep: (ms) => (waited.push(ms), Promise.resolve()) });
        h.type('stop and do this instead');
        fireEvent.click(screen.getByTestId('phone-composer-steer'));
        await waitFor(() => expect(h.onSent).toHaveBeenCalled());
        expect(waited).toContain(STEER_WAIT_MS);
        expect(h.sends().map((payload) => payload['key'] ?? payload['text'])).toEqual(['escape', 'stop and do this instead', 'enter']);
    });
});

describe('the accessory row', () => {
    it('shows while the field has focus, and sends Esc and ⌃C straight to the pane', async () => {
        const h = setup();
        expect(screen.queryByTestId('phone-composer-accessory')).toBeNull();
        act(() => h.field().focus());
        expect(screen.getByTestId('phone-composer-accessory')).toBeTruthy();
        fireEvent.click(screen.getByTestId('phone-composer-key-esc'));
        fireEvent.click(screen.getByTestId('phone-composer-key-ctrl-c'));
        await waitFor(() => expect(h.sends().map((payload) => payload['key'])).toEqual(['escape', 'ctrl-c']));
        act(() => h.field().blur());
        expect(screen.queryByTestId('phone-composer-accessory')).toBeNull();
    });

    it('types / and @ into the draft at the caret', () => {
        const h = setup();
        h.type('look at  please');
        act(() => h.field().focus());
        h.field().setSelectionRange(8, 8);
        fireEvent.click(screen.getByTestId('phone-composer-key-at'));
        expect(h.field().value).toBe('look at @ please');
        expect(h.field().selectionStart).toBe(9);
        h.type('');
        fireEvent.click(screen.getByTestId('phone-composer-key-slash'));
        expect(h.field().value).toBe('/');
        expect(h.sends()).toEqual([]);
    });

    it('sends ⇧⇥ as the daemon\'s shift-tab key, which needs no attached terminal', async () => {
        const writes: string[] = [];
        const h = setup({ agentKind: 'claude' }, { writeRaw: (bytes) => (writes.push(bytes), true) });
        act(() => h.field().focus());
        fireEvent.click(screen.getByTestId('phone-composer-key-shift-tab'));
        await waitFor(() => expect(h.sends()).toEqual([{ command: 'pane-send-key', target: SESSION_PANE, key: 'shift-tab' }]));
        // The raw stream is the fallback only.
        expect(writes).toEqual([]);
        expect(screen.queryByTestId('phone-composer-notice')).toBeNull();
    });

    it('falls back to the pane stream for a daemon that does not know shift-tab, and says so when there is none', async () => {
        const writes: string[] = [];
        const old = setup({ agentKind: 'claude' }, { writeRaw: (bytes) => (writes.push(bytes), true) });
        old.host.answer((payload) => (payload['key'] === 'shift-tab' ? { ok: false, error: "unknown key 'shift-tab' (valid: enter, return)" } : { ok: true }));
        act(() => old.field().focus());
        fireEvent.click(screen.getByTestId('phone-composer-key-shift-tab'));
        await waitFor(() => expect(writes).toEqual([SHIFT_TAB_BYTES]));
        cleanup();

        const h = setup();
        h.host.answer((payload) => (payload['key'] === 'shift-tab' ? { ok: false, error: "unknown key 'shift-tab'" } : { ok: true }));
        act(() => h.field().focus());
        fireEvent.click(screen.getByTestId('phone-composer-key-shift-tab'));
        await waitFor(() => expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Open the Terminal view to send ⇧⇥.'));
    });

    it('says why ⇧⇥ did not go through when the host refuses it for another reason', async () => {
        const writes: string[] = [];
        const h = setup({ agentKind: 'claude' }, { writeRaw: (bytes) => (writes.push(bytes), true) });
        h.host.answer(() => ({ ok: false, error: 'no pane with UUID' }));
        act(() => h.field().focus());
        fireEvent.click(screen.getByTestId('phone-composer-key-shift-tab'));
        await waitFor(() => expect(screen.getByTestId('phone-composer-notice').textContent).toBe('⇧⇥ did not go through: no pane with UUID.'));
        expect(writes).toEqual([]);
    });

    it('recalls the last messages with ↑ into an empty field, and never over a draft', () => {
        const memory = createComposerMemory({ storage: createMemoryStorage() });
        const key = composerKey('origin', SESSION_PANE);
        for (const text of ['first', 'second']) {
            memory.beginSend(key, text);
            memory.sendSucceeded(key, text);
        }
        const h = setup({ agentKind: 'claude' }, { memory });
        act(() => h.field().focus());
        fireEvent.click(screen.getByTestId('phone-composer-key-recall'));
        expect(h.field().value).toBe('second');
        fireEvent.click(screen.getByTestId('phone-composer-key-recall'));
        expect(h.field().value).toBe('first');
        h.type('my own words');
        expect((screen.getByTestId('phone-composer-key-recall') as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByTestId('phone-composer-key-recall'));
        expect(h.field().value).toBe('my own words');
    });

    it('recalls with the ↑ key in an empty field, and ↓ walks back to empty', () => {
        const memory = createComposerMemory({ storage: createMemoryStorage() });
        const key = composerKey('origin', SESSION_PANE);
        memory.beginSend(key, 'only one');
        memory.sendSucceeded(key, 'only one');
        const h = setup({ agentKind: 'claude' }, { memory });
        fireEvent.keyDown(h.field(), { key: 'ArrowUp' });
        expect(h.field().value).toBe('only one');
        fireEvent.keyDown(h.field(), { key: 'ArrowDown' });
        expect(h.field().value).toBe('');
    });
});

describe('holding the send', () => {
    it('keeps the field usable but sends nothing while held, and says why', async () => {
        const h = setup({ agentKind: 'claude' }, { holdSend: 'Waiting for Claude to leave the prompt…' });
        h.type('use the paddock colour');
        expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Waiting for Claude to leave the prompt…');
        expect((screen.getByTestId('phone-composer-send') as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByTestId('phone-composer-send'));
        fireEvent.keyDown(h.field(), { key: 'Enter', metaKey: true });
        expect(h.sends()).toEqual([]);

        h.view.rerender(<PhoneComposer runtime={h.host.runtime} hostKey="origin" paneID={SESSION_PANE} memory={h.memory} sleep={instant} holdSend={null} />);
        expect(screen.queryByTestId('phone-composer-notice')).toBeNull();
        fireEvent.click(screen.getByTestId('phone-composer-send'));
        await waitFor(() => expect(h.sends().map((payload) => payload['command'])).toEqual(['pane-send', 'pane-send-key']));
    });

    it('holds Steer and Queue too while the agent works', () => {
        const h = setup({ agentKind: 'claude', status: 'running' }, { holdSend: 'Waiting' });
        h.type('later');
        expect((screen.getByTestId('phone-composer-steer') as HTMLButtonElement).disabled).toBe(true);
        expect((screen.getByTestId('phone-composer-queue') as HTMLButtonElement).disabled).toBe(true);
    });
});

describe('what Queue says', () => {
    it('names who reads a queued message, and what a shell does with it', () => {
        setup({ agentKind: 'codex', status: 'running' }).type('next');
        expect(screen.getByTestId('phone-composer-queue-help').textContent).toBe('Codex reads it at its next step');
        cleanup();
        setup({ agentKind: null, status: 'running' }).type('y');
        expect(screen.getByTestId('phone-composer-queue-help').textContent).toBe('The running command gets it');
    });
});

describe('photos (CHAT-VIEW.md §5.5)', () => {
    const PATH = (n: number): string => `/var/folders/x1/T/kelpi-clipboard-images/phone-${String(n)}.jpg`;
    const FILE_PATH = (n: number, name: string): string => `/var/folders/x1/T/kelpi-phone-files/0b1c2d3e-0000-4000-8000-00000000000${String(n)}/${name}`;
    let made = 0;

    beforeEach(() => {
        made = 0;
        setAttachmentDeps({
            // The browser's canvas is not in jsdom: the pipeline has its own tests (`prepare.test.ts`).
            prepare: async (file) => ({ jpeg: new Uint8Array([0xff, 0xd8, 0xff, (file as File).name.length]), width: 1568, height: 1176, thumb: `data:image/jpeg;base64,T${(file as File).name}` }),
            cache: memoryPhotoCache(),
            newID: () => {
                made += 1;
                return `photo-${String(made)}`;
            }
        });
    });
    afterEach(() => setAttachmentDeps(null));

    const photo = (name: string): File => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/jpeg' });

    /**
     * A host that writes each upload where `paste-image` would and draws an agent's `[Image #N]`
     * for every path pasted, so the send's wait for the attachments ends.
     */
    function photoHost(h: ReturnType<typeof setup>, uploads: (payload: JsonObject) => Record<string, unknown> | Promise<Record<string, unknown>> | 'hang' = () => ({ ok: true })) {
        let uploaded = 0;
        let files = 0;
        h.host.answer((payload) => {
            if (payload['command'] === 'paste-image') {
                const answer = uploads(payload);
                if (answer !== undefined && typeof answer === 'object' && !(answer instanceof Promise) && answer['ok'] === true && answer['path'] === undefined) {
                    uploaded += 1;
                    return { ok: true, pane_id: SESSION_PANE, path: PATH(uploaded), bytes: 4 };
                }
                return answer;
            }
            // T9: a file goes in a folder of its own, under its own name.
            if (payload['command'] === 'upload-file') {
                const answer = uploads(payload);
                if (answer !== undefined && typeof answer === 'object' && !(answer instanceof Promise) && answer['ok'] === true && answer['path'] === undefined) {
                    files += 1;
                    return { ok: true, pane_id: SESSION_PANE, path: FILE_PATH(files, String(payload['name'])), name: payload['name'], bytes: atob(String(payload['data'])).length };
                }
                return answer;
            }
            // The agent draws `[Image #N]` for each picture's path pasted; a file's path stays text.
            if (payload['command'] === 'pane-capture') {
                const pasted = h.host.commands('pane-send').filter((sent) => /^\s*\/var\/.*\.jpg$/.test(String(sent['text']))).length;
                return { ok: true, text: `> ${Array.from({ length: pasted }, (_, index) => `[Image #${String(index + 1)}]`).join(' ')}`, revision: 1 };
            }
            return { ok: true };
        });
    }

    const pick = (...files: File[]): void => {
        fireEvent.change(screen.getByTestId('phone-composer-file'), { target: { files } });
    };
    /** Files, as Android's file picker hands them to the `+`'s Files. */
    const pickFiles = (...files: File[]): void => {
        fireEvent.change(screen.getByTestId('phone-composer-any-file'), { target: { files } });
    };
    const chips = (): string[] => screen.queryAllByTestId('phone-attach-chip').map((chip) => chip.getAttribute('data-state') ?? '');
    const sendButton = (): HTMLButtonElement => screen.getByTestId('phone-composer-send') as HTMLButtonElement;

    it('offers + for Claude and Codex panes, a sheet of Photos or Files, and none for a shell', () => {
        setup({ agentKind: 'claude' });
        const plus = screen.getByTestId('phone-composer-attach');
        expect(plus.getAttribute('aria-label')).toBe('Attach photos or files');
        const photos = screen.getByTestId('phone-composer-file') as HTMLInputElement;
        expect([photos.type, photos.accept, photos.multiple]).toEqual(['file', 'image/*', true]);
        // Files has no `accept`, so the system's file picker can choose anything.
        const anything = screen.getByTestId('phone-composer-any-file') as HTMLInputElement;
        expect([anything.type, anything.hasAttribute('accept'), anything.multiple]).toEqual(['file', false, true]);
        const openedPhotos = vi.spyOn(photos, 'click');
        const openedFiles = vi.spyOn(anything, 'click');

        // The + opens the app's own sheet; nothing is picked yet.
        expect(screen.queryByTestId('phone-attach-menu')).toBeNull();
        fireEvent.click(plus);
        expect(plus.getAttribute('aria-expanded')).toBe('true');
        const options = (): HTMLElement[] => screen.getAllByTestId('phone-attach-menu-option');
        expect(options().map((option) => [option.getAttribute('data-value'), option.getAttribute('data-label')])).toEqual([
            ['photos', 'Photos'],
            ['files', 'Files']
        ]);
        expect(openedPhotos).not.toHaveBeenCalled();
        fireEvent.click(options()[0] as HTMLElement);
        expect(openedPhotos).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('phone-attach-menu')).toBeNull();
        fireEvent.click(plus);
        fireEvent.click(options()[1] as HTMLElement);
        expect(openedFiles).toHaveBeenCalledTimes(1);
        expect(openedPhotos).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('phone-attach-menu')).toBeNull();
        cleanup();
        setup({ agentKind: 'codex' });
        expect(screen.queryByTestId('phone-composer-attach')).not.toBeNull();
        cleanup();
        setup({ agentKind: null });
        expect(screen.queryByTestId('phone-composer-attach')).toBeNull();
        expect(screen.queryByTestId('phone-composer-file')).toBeNull();
        expect(screen.queryByTestId('phone-composer-any-file')).toBeNull();
    });

    it("lets the field go while the +'s sheet is up: the composer does not claim the focus the sheet took", () => {
        const onFocusChange = vi.fn();
        const h = setup({ agentKind: 'claude' }, { onFocusChange });
        act(() => h.field().focus());
        expect(onFocusChange).toHaveBeenLastCalledWith(true);
        fireEvent.click(screen.getByTestId('phone-composer-attach'));
        const sheet = screen.getByTestId('phone-attach-menu');
        // Drawn over the whole screen, outside the dock.
        expect(document.body.contains(sheet)).toBe(true);
        expect(h.view.container.contains(sheet)).toBe(false);
        expect(document.activeElement).not.toBe(h.field());
        expect(onFocusChange).toHaveBeenLastCalledWith(false);
        expect(onFocusChange.mock.calls.filter(([focused]) => focused === true)).toHaveLength(1);
    });

    it('uploads a file picked through Files unchanged with upload-file, shows a file chip, and sends its path then the words (T9)', async () => {
        const onSendStart = vi.fn();
        const h = setup({ agentKind: 'claude' }, { hostName: 'Studio', onSendStart });
        photoHost(h);
        pickFiles(new File(['%PDF-1.4 synthetic'], 'Gate survey.pdf', { type: 'application/pdf' }));
        await waitFor(() => expect(chips()).toEqual(['uploaded']));
        expect(h.host.commands('upload-file')).toEqual([{ command: 'upload-file', pane_id: SESSION_PANE, name: 'Gate survey.pdf', mime: 'application/pdf', data: btoa('%PDF-1.4 synthetic') }]);
        expect(h.host.commands('paste-image')).toEqual([]);
        const chip = screen.getByTestId('phone-attach-chip');
        expect(chip.getAttribute('data-kind')).toBe('file');
        expect(chip.querySelector('[data-testid="phone-attach-file-name"]')?.textContent).toBe('Gate survey.pdf');
        expect(chip.querySelector('[data-testid="phone-attach-file-detail"]')?.textContent).toBe('PDF · 18 bytes');
        expect(chip.querySelector('[data-file-kind]')?.getAttribute('data-file-kind')).toBe('pdf');
        expect(screen.getByRole('button', { name: 'Remove Gate survey.pdf' })).toBeTruthy();
        expect(screen.getByRole('img', { name: 'File 1 of 1, Gate survey.pdf, PDF, 18 bytes, uploaded' })).toBeTruthy();
        expect(screen.getByTestId('phone-attach-hint').textContent).toBe('Sent to Studio · Claude gets the paths');
        expect(h.memory.get(composerKey('origin', SESSION_PANE)).attachments).toMatchObject([{ kind: 'file', name: 'Gate survey.pdf', mime: 'application/pdf', path: FILE_PATH(1, 'Gate survey.pdf') }]);
        expect(h.sends()).toEqual([]);

        h.type('Which gate is this?');
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.onSent).toHaveBeenCalledWith({ text: 'Which gate is this?', mode: 'send' }));
        expect(h.sends()).toEqual([
            { command: 'pane-send', target: SESSION_PANE, text: FILE_PATH(1, 'Gate\\ survey.pdf'), bare: true },
            { command: 'pane-send', target: SESSION_PANE, text: ' Which gate is this?', bare: true },
            { command: 'pane-send-key', target: SESSION_PANE, key: 'enter' }
        ]);
        // No picture went in, so nothing waited for one.
        expect(h.host.commands('pane-capture')).toEqual([]);
        expect(onSendStart).toHaveBeenCalledWith(
            expect.objectContaining({ text: 'Which gate is this?', photos: [], files: [{ name: 'Gate survey.pdf', bytes: 18, mime: 'application/pdf', path: FILE_PATH(1, 'Gate survey.pdf') }] })
        );
        expect(chips()).toEqual([]);
    });

    it('sends a message with photos and files in the order they were attached, waiting for the pictures only', async () => {
        const onSendStart = vi.fn();
        const h = setup({ agentKind: 'claude' }, { onSendStart });
        photoHost(h);
        pick(photo('gate.jpg'));
        await waitFor(() => expect(chips()).toEqual(['uploaded']));
        // Through Files: a text file, then an image, which goes through the photo pipeline.
        pickFiles(new File(['north gate opens left'], 'notes.txt', { type: 'text/plain' }), photo('sketch.jpg'));
        await waitFor(() => expect(chips()).toEqual(['uploaded', 'uploaded', 'uploaded']));
        expect(screen.getAllByTestId('phone-attach-chip').map((chip) => chip.getAttribute('data-kind'))).toEqual(['photo', 'file', 'photo']);
        h.type('Which gate?');
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.onSent).toHaveBeenCalled());
        expect(h.sends().map((sent) => sent['text'] ?? sent['key'])).toEqual([PATH(1), ` ${FILE_PATH(1, 'notes.txt')}`, ` ${PATH(2)}`, ' Which gate?', 'enter']);
        expect(onSendStart).toHaveBeenCalledWith(
            expect.objectContaining({
                photos: [expect.objectContaining({ path: PATH(1) }), expect.objectContaining({ path: PATH(2) })],
                files: [{ name: 'notes.txt', bytes: 21, mime: 'text/plain', path: FILE_PATH(1, 'notes.txt') }]
            })
        );
    });

    it("says a file's failure in its own words, and holds the send until it is retried or removed", async () => {
        let refuse = true;
        const h = setup({ agentKind: 'claude' }, { hostName: 'Studio' });
        photoHost(h, (payload) => (payload['command'] === 'upload-file' && refuse ? { ok: false, error: 'unknown command: upload-file' } : { ok: true }));
        pickFiles(new File(['x'], 'notes.txt', { type: 'text/plain' }));
        await waitFor(() => expect(chips()).toEqual(['failed']));
        expect(screen.getByTestId('phone-attach-hint').textContent).toBe("A file didn't upload: This Mac runs a Kelpi from before file attachments. Update Kelpi on the Mac to send files.");
        h.type('read it');
        fireEvent.keyDown(h.field(), { key: 'Enter', metaKey: true });
        expect(screen.getByTestId('phone-composer-notice').textContent).toBe('A file did not upload. Retry it or remove it first.');
        expect(h.sends()).toEqual([]);
        refuse = false;
        fireEvent.click(screen.getByTestId('phone-attach-retry'));
        await waitFor(() => expect(chips()).toEqual(['uploaded']));
    });

    it('uploads a picked photo at once with type false, shows its chip, and sends the path then the words', async () => {
        const onSendStart = vi.fn();
        const h = setup({ agentKind: 'claude' }, { hostName: 'Studio', onSendStart });
        photoHost(h);
        pick(photo('gate.jpg'));
        await waitFor(() => expect(chips()).toEqual(['uploaded']));
        expect(h.host.commands('paste-image')).toEqual([{ command: 'paste-image', pane_id: SESSION_PANE, data: btoa(String.fromCharCode(0xff, 0xd8, 0xff, 8)), mime: 'image/jpeg', type: false }]);
        expect(screen.getByTestId('phone-attach-hint').textContent).toBe('Sent to Studio · Claude gets the paths');
        // Nothing reached the pane yet: the path waits for Send.
        expect(h.sends()).toEqual([]);

        h.type('Which way does this gate open?');
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.onSent).toHaveBeenCalledWith({ text: 'Which way does this gate open?', mode: 'send' }));
        expect(h.sends()).toEqual([
            { command: 'pane-send', target: SESSION_PANE, text: PATH(1), bare: true },
            { command: 'pane-send', target: SESSION_PANE, text: ' Which way does this gate open?', bare: true },
            { command: 'pane-send-key', target: SESSION_PANE, key: 'enter' }
        ]);
        // It looked at the screen before the path, and again until Claude showed the picture.
        expect(h.host.commands('pane-capture').length).toBeGreaterThanOrEqual(2);
        expect(onSendStart).toHaveBeenCalledWith(expect.objectContaining({ text: 'Which way does this gate open?', photos: [{ thumb: 'data:image/jpeg;base64,Tgate.jpg', width: 1568, height: 1176, path: PATH(1) }] }));
        expect(chips()).toEqual([]);
        expect(h.memory.get(composerKey('origin', SESSION_PANE))).toMatchObject({ attachments: [], sendingAttachments: [], sending: null });
    });

    it('sends photos with no words', async () => {
        const h = setup({ agentKind: 'claude' });
        photoHost(h);
        pick(photo('a.jpg'), photo('bb.jpg'));
        await waitFor(() => expect(chips()).toEqual(['uploaded', 'uploaded']));
        expect(sendButton().disabled).toBe(false);
        fireEvent.click(sendButton());
        await waitFor(() => expect(h.sends().map((sent) => sent['text'] ?? sent['key'])).toEqual([PATH(1), ` ${PATH(2)}`, 'enter']));
    });

    it('holds Send while a photo uploads, and a failed one must be retried or removed', async () => {
        let release: (answer: Record<string, unknown>) => void = () => undefined;
        let refuse = true;
        const h = setup({ agentKind: 'claude' }, { hostName: 'Studio' });
        photoHost(h, () =>
            refuse
                ? new Promise((resolve) => {
                      release = resolve;
                  })
                : { ok: true }
        );
        h.type('see this');
        pick(photo('gate.jpg'));
        await waitFor(() => expect(chips()).toEqual(['uploading']));
        expect(sendButton().disabled).toBe(true);
        expect(screen.getByTestId('phone-attach-hint').textContent).toBe('Uploading to Studio…');
        fireEvent.keyDown(h.field(), { key: 'Enter', metaKey: true });
        expect(h.sends()).toEqual([]);

        act(() => release({ ok: false, error: 'pasted image is over the 25165824 byte limit' }));
        await waitFor(() => expect(chips()).toEqual(['failed']));
        expect(screen.getByTestId('phone-attach-hint').textContent).toBe("A photo didn't upload: The host refused it: pasted image is over the 25165824 byte limit.");
        expect(screen.getByTestId('phone-attach-hint').getAttribute('data-tone')).toBe('error');
        expect(sendButton().disabled).toBe(true);

        refuse = false;
        fireEvent.click(screen.getByTestId('phone-attach-retry'));
        await waitFor(() => expect(chips()).toEqual(['uploaded']));
        expect(sendButton().disabled).toBe(false);
    });

    it('takes a photo off with its ✕', async () => {
        const h = setup({ agentKind: 'claude' });
        photoHost(h);
        pick(photo('a.jpg'), photo('bb.jpg'));
        await waitFor(() => expect(chips()).toEqual(['uploaded', 'uploaded']));
        fireEvent.click(screen.getAllByTestId('phone-attach-remove')[0] as HTMLElement);
        expect(chips()).toEqual(['uploaded']);
        expect(h.memory.get(composerKey('origin', SESSION_PANE)).attachments.map((entry) => entry.id)).toEqual(['photo-2']);
    });

    it('takes an image pasted into the field as a photo, and leaves a paste with words alone', async () => {
        const h = setup({ agentKind: 'claude' });
        photoHost(h);
        fireEvent.paste(h.field(), { clipboardData: { files: [photo('screenshot.png')], getData: () => '' } });
        await waitFor(() => expect(chips()).toEqual(['uploaded']));
        fireEvent.paste(h.field(), { clipboardData: { files: [photo('inline.png')], getData: () => 'some words' } });
        expect(chips()).toEqual(['uploaded']);
    });

    it('keeps the photos when the person leaves the session and comes back, and across a reload', async () => {
        const h = setup({ agentKind: 'claude' });
        photoHost(h);
        h.type('the gate');
        pick(photo('gate.jpg'));
        await waitFor(() => expect(chips()).toEqual(['uploaded']));

        h.view.unmount();
        render(<PhoneComposer runtime={h.host.runtime} hostKey="origin" paneID={SESSION_PANE} memory={h.memory} sleep={instant} />);
        expect(chips()).toEqual(['uploaded']);
        cleanup();

        // A reload: the page's sets are gone; the draft's record is what is left.
        resetAttachmentSets();
        render(<PhoneComposer runtime={h.host.runtime} hostKey="origin" paneID={SESSION_PANE} memory={h.memory} sleep={instant} />);
        expect(chips()).toEqual(['uploaded']);
        expect((screen.getByTestId('phone-composer-field') as HTMLTextAreaElement).value).toBe('the gate');
        expect(screen.getByRole('img', { name: /Photo 1 of 1, uploaded/ }).querySelector('img')?.getAttribute('src')).toBe('data:image/jpeg;base64,Tgate.jpg');
    });

    it('puts the photos back with the words when the send is refused', async () => {
        const h = setup({ agentKind: 'claude' });
        photoHost(h);
        pick(photo('gate.jpg'));
        await waitFor(() => expect(chips()).toEqual(['uploaded']));
        h.host.answer((payload) => (payload['command'] === 'pane-send' ? { ok: false, error: 'pane not found' } : { ok: true }));
        h.type('see this');
        fireEvent.click(sendButton());
        await waitFor(() => expect(screen.getByTestId('phone-composer-notice').textContent).toBe('Not sent: pane not found.'));
        expect(chips()).toEqual(['uploaded']);
        expect(h.field().value).toBe('see this');
    });

    it('brings back the photos a dead page was sending, with its words', () => {
        const storage = createMemoryStorage();
        const memory = createComposerMemory({ storage });
        const key = composerKey('origin', SESSION_PANE);
        memory.beginSend(key, 'which way?', [{ id: 'p1', kind: 'photo', name: 'gate.jpg', mime: 'image/jpeg', path: PATH(1), width: 1568, height: 1176, bytes: 4, thumb: 'data:image/jpeg;base64,AAAA' }]);
        const h = setup({ agentKind: 'claude' }, { memory: createComposerMemory({ storage }) });
        expect(h.field().value).toBe('which way?');
        expect(chips()).toEqual(['uploaded']);
    });
});
