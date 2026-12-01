import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { resetPrompts, type PhonePromptEntry } from '../prompt-capture';
import { parsePrompt } from '../prompts';
import { PhoneTray } from './PhoneTray';
import { SESSION_PANE, createSessionHost, type SessionHost } from './testing';

const hosts: SessionHost[] = [];
afterEach(() => {
    cleanup();
    for (const host of hosts.splice(0)) host.dispose();
    resetPrompts();
});

const GRANT = parsePrompt(['Do you want to proceed?', '❯ 1. Yes', "  2. Yes, and don't ask again for npm test commands", '  3. No'].join('\n'));

function setup(entry: Partial<PhonePromptEntry> = {}, confirmMs = 40) {
    const host = createSessionHost({ agentKind: 'claude', status: 'waitingForInput' });
    hosts.push(host);
    const onTell = vi.fn();
    render(
        <PhoneTray
            target={{ key: `origin/${SESSION_PANE}`, runtime: host.runtime, paneID: SESSION_PANE }}
            entry={{ state: 'ready', prompt: GRANT, revision: 9, sending: false, notice: null, ...entry }}
            asker="Claude"
            place="paddock-api"
            onTell={onTell}
            confirmMs={confirmMs}
        />
    );
    return { host, onTell };
}

describe('the tray', () => {
    it('numbers every answer, makes the first primary, and draws a grant dashed with what it allows', () => {
        setup();
        const buttons = screen.getAllByRole('button');
        expect(buttons.map((button) => button.getAttribute('data-testid'))).toEqual(['phone-tray-answer-1', 'phone-tray-answer-2', 'phone-tray-answer-3']);
        const grant = screen.getByTestId('phone-tray-answer-2');
        expect(grant.style.border).toContain('dashed');
        expect(screen.getByTestId('phone-tray-answer-1').style.border).not.toContain('dashed');
        expect(screen.getByTestId('phone-tray-grant-allows').textContent).toBe('Allows every npm test command in paddock-api. Tap, then confirm.');
        expect(screen.getByRole('region').getAttribute('aria-label')).toBe('Claude is asking');
        expect(screen.getByTestId('phone-tray-wait').textContent).toBe('waiting now');
    });

    it('arms a grant on the first tap and lets it go after the confirm window, sending nothing', async () => {
        const h = setup();
        fireEvent.click(screen.getByTestId('phone-tray-answer-2'));
        expect(screen.getByTestId('phone-tray-answer-2').getAttribute('data-state')).toBe('armed');
        expect(screen.getByTestId('phone-tray-answer-2').textContent).toContain('Tap again to allow always');
        await waitFor(() => expect(screen.getByTestId('phone-tray-answer-2').getAttribute('data-state')).toBe('idle'));
        expect(screen.getByTestId('phone-tray-answer-2').textContent).toContain("Yes, and don't ask again for npm test commands");
        expect(h.host.commands('pane-send-key')).toEqual([]);
    });

    it('disarms a grant when the prompt is read again: one tap never answers what replaced it', () => {
        const host = createSessionHost({ agentKind: 'claude', status: 'waitingForInput' });
        hosts.push(host);
        const target = { key: `origin/${SESSION_PANE}`, runtime: host.runtime, paneID: SESSION_PANE };
        const entry: PhonePromptEntry = { state: 'ready', prompt: GRANT, revision: 9, sending: false, notice: null };
        const view = render(<PhoneTray target={target} entry={entry} asker="Claude" place={null} onTell={() => undefined} confirmMs={10_000} />);
        fireEvent.click(screen.getByTestId('phone-tray-answer-2'));
        expect(screen.getByTestId('phone-tray-answer-2').getAttribute('data-state')).toBe('armed');
        view.rerender(<PhoneTray target={target} entry={{ ...entry, revision: 10, prompt: parsePrompt(['Do you want to proceed?', '❯ 1. Yes', "  2. Yes, and don't ask again for npm test commands", '  3. No'].join('\n')) }} asker="Claude" place={null} onTell={() => undefined} confirmMs={10_000} />);
        expect(screen.getByTestId('phone-tray-answer-2').getAttribute('data-state')).toBe('idle');
    });

    it('disarms a grant when another answer is chosen', () => {
        setup({}, 10_000);
        fireEvent.click(screen.getByTestId('phone-tray-answer-2'));
        fireEvent.click(screen.getByTestId('phone-tray-answer-3'));
        expect(screen.getByTestId('phone-tray-answer-2').getAttribute('data-state')).not.toBe('armed');
    });

    it('offers nothing while the prompt is read again or an answer is on its way', () => {
        setup({ state: 'reading' });
        expect((screen.getByTestId('phone-tray-answer-1') as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByTestId('phone-tray-status').textContent).toBe('Reading the prompt again…');
        cleanup();
        setup({ sending: true });
        expect((screen.getByTestId('phone-tray-answer-1') as HTMLButtonElement).disabled).toBe(true);
        cleanup();
        // A host that reports no revision could not refuse a stale key.
        setup({ revision: null });
        expect((screen.getByTestId('phone-tray-answer-1') as HTMLButtonElement).disabled).toBe(true);
    });

    it('hands the turn to the composer inside the tap for "tell Claude"', () => {
        const prompt = parsePrompt(['Do you want to proceed?', '❯ 1. Yes', '  2. No, and tell Claude what to do differently (esc)'].join('\n'));
        const h = setup({ prompt });
        fireEvent.click(screen.getByTestId('phone-tray-answer-2'));
        expect(h.onTell).toHaveBeenCalledTimes(1);
    });
});
