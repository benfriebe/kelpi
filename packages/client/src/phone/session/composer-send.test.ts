import { describe, expect, it } from 'vitest';

import { CommandTimeoutError, type CommandReply } from '../../connection';
import {
    ATTACH_AGENTS,
    ENTER_DELAY_MS,
    STEER_WAIT_MS,
    attachableAgent,
    attachmentPaste,
    composerAgent,
    composerLayout,
    countImagePlaceholders,
    deliver,
    messageWithAttachments,
    outgoingText,
    placeholderFor,
    stopKeyFor,
    type DeliveryPhase,
    type DeliveryPorts
} from './composer-send';

describe('what the composer shows', () => {
    it('names the pane kind in the placeholder', () => {
        expect(placeholderFor('claude')).toBe('Reply to Claude');
        expect(placeholderFor('codex')).toBe('Message Codex');
        expect(placeholderFor(null)).toBe('Run a command');
        expect(composerAgent('gemini')).toBeNull();
    });

    it('stops an agent with Esc and a shell with ⌃C', () => {
        expect(stopKeyFor('claude')).toBe('escape');
        expect(stopKeyFor('codex')).toBe('escape');
        expect(stopKeyFor(null)).toBe('ctrl-c');
    });

    it('shows Send at rest, Stop while working, and Steer and Queue once there is text', () => {
        expect(composerLayout('idle', '')).toBe('send');
        expect(composerLayout('waitingForInput', 'hi')).toBe('send');
        expect(composerLayout('running', '')).toBe('stop');
        expect(composerLayout('running', '   \n')).toBe('stop');
        expect(composerLayout('running', 'also check dark mode')).toBe('steer-or-queue');
    });

    it('drops trailing blank lines and spaces, and keeps the rest as typed', () => {
        expect(outgoingText('  indented\nsecond line  \n\n')).toBe('  indented\nsecond line');
    });
});

interface Script {
    readonly paste?: CommandReply | Error;
    /** Answers per paste, in order, for a message that pastes more than once. */
    readonly pastes?: readonly (CommandReply | Error)[];
    readonly keys?: Record<string, CommandReply | Error>;
    /** Whether the pane leaves `running` during Steer's wait. */
    readonly stops?: boolean;
}

function ports(script: Script = {}): { ports: DeliveryPorts; calls: string[]; phases: DeliveryPhase[] } {
    const calls: string[] = [];
    const phases: DeliveryPhase[] = [];
    const answer = (value: CommandReply | Error | undefined): Promise<CommandReply> =>
        value instanceof Error ? Promise.reject(value) : Promise.resolve(value ?? { ok: true });
    return {
        calls,
        phases,
        ports: {
            paste: (text) => {
                calls.push(`paste ${text}`);
                const pasted = calls.filter((call) => call.startsWith('paste ')).length;
                return answer(script.pastes !== undefined ? script.pastes[pasted - 1] : script.paste);
            },
            key: (key) => {
                calls.push(`key ${key}`);
                return answer(script.keys?.[key]);
            },
            delay: (ms) => {
                calls.push(`delay ${String(ms)}`);
                return Promise.resolve();
            },
            waitUntilNotRunning: (ms) => {
                calls.push(`wait ${String(ms)}`);
                return Promise.resolve(script.stops === true);
            },
            onPhase: (phase) => phases.push(phase),
            countAttachments: () => {
                calls.push('count');
                return Promise.resolve(3);
            },
            settleAttachments: (baseline, count) => {
                calls.push(`settle ${String(baseline)}+${String(count)}`);
                return Promise.resolve();
            }
        }
    };
}

describe('sending', () => {
    it('pastes the text without Enter, then presses Enter as its own key', async () => {
        const run = ports();
        await expect(deliver('send', 'Open a PR', 'claude', run.ports)).resolves.toEqual({ ok: true });
        expect(run.calls).toEqual(['paste Open a PR', `delay ${String(ENTER_DELAY_MS)}`, 'key enter']);
        expect(run.phases).toEqual(['pasting', 'submitting']);
    });

    it('sends a Queue exactly as a Send: a working agent holds it', async () => {
        const run = ports();
        await expect(deliver('queue', 'also dark mode', 'claude', run.ports)).resolves.toEqual({ ok: true });
        expect(run.calls).toEqual(['paste also dark mode', `delay ${String(ENTER_DELAY_MS)}`, 'key enter']);
    });

    it('steers: Esc, a wait of up to 1.5 s for the agent to stop, then the message', async () => {
        const run = ports();
        await expect(deliver('steer', 'use the paddock colour', 'claude', run.ports)).resolves.toEqual({ ok: true });
        expect(run.calls).toEqual(['key escape', `wait ${String(STEER_WAIT_MS)}`, 'paste use the paddock colour', `delay ${String(ENTER_DELAY_MS)}`, 'key enter']);
        expect(run.phases).toEqual(['interrupting', 'waiting', 'pasting', 'submitting']);
    });

    it('steers a shell with ⌃C', async () => {
        const run = ports({ stops: true });
        await deliver('steer', 'ls', null, run.ports);
        expect(run.calls[0]).toBe('key ctrl-c');
    });

    it('sends nothing when the interrupt fails', async () => {
        const refused = ports({ keys: { escape: { ok: false, error: 'pane not found' } } });
        await expect(deliver('steer', 'x', 'claude', refused.ports)).resolves.toEqual({
            ok: false,
            reach: 'none',
            message: "Couldn't stop Claude: pane not found. Nothing was sent."
        });
        expect(refused.calls).toEqual(['key escape']);

        const silent = ports({ keys: { escape: new CommandTimeoutError('pane-send-key', 15_000) } });
        await expect(deliver('steer', 'x', 'codex', silent.ports)).resolves.toMatchObject({ ok: false, reach: 'none' });
        expect(silent.calls).toEqual(['key escape']);
    });

    it('says nothing reached the pane when the paste is refused', async () => {
        const run = ports({ paste: { ok: false, error: 'pane is not a terminal (type: web)' } });
        await expect(deliver('send', 'x', 'claude', run.ports)).resolves.toEqual({
            ok: false,
            reach: 'none',
            message: 'Not sent: pane is not a terminal (type: web).'
        });
        expect(run.calls).toEqual(['paste x']);
    });

    it('says the text may have arrived when the paste gets no answer, and presses no Enter', async () => {
        const run = ports({ paste: new CommandTimeoutError('pane-send', 15_000) });
        const outcome = await deliver('send', 'x', 'claude', run.ports);
        expect(outcome).toMatchObject({ ok: false, reach: 'maybe' });
        expect(run.calls).toEqual(['paste x']);
    });

    it('says the text is in the pane, unsent, when only the Enter fails', async () => {
        const refused = ports({ keys: { enter: { ok: false, error: 'pane not found' } } });
        await expect(deliver('send', 'x', 'claude', refused.ports)).resolves.toEqual({
            ok: false,
            reach: 'typed',
            message: 'Typed into the pane, but Enter did not go through.'
        });
        const silent = ports({ keys: { enter: new CommandTimeoutError('pane-send-key', 15_000) } });
        await expect(deliver('send', 'x', 'claude', silent.ports)).resolves.toMatchObject({ ok: false, reach: 'typed' });
    });
});

describe('a message with photos (CHAT-VIEW.md §5.5)', () => {
    const A = '/var/folders/x1/T/kelpi-clipboard-images/phone-aaa.jpg';
    const B = '/var/folders/x1/T/kelpi-clipboard-images/phone-bbb.jpg';

    it('pastes each path on its own, waits for the agent to show them, then the text, then Enter', async () => {
        const run = ports();
        await expect(deliver('send', 'Which way does this gate open?', 'claude', run.ports, [A, B])).resolves.toEqual({ ok: true });
        expect(run.calls).toEqual([
            'count',
            `paste ${A}`,
            `delay ${String(ENTER_DELAY_MS)}`,
            `paste  ${B}`,
            `delay ${String(ENTER_DELAY_MS)}`,
            'settle 3+2',
            'paste  Which way does this gate open?',
            `delay ${String(ENTER_DELAY_MS)}`,
            'key enter'
        ]);
        // What a pane that does not attach images receives: `<path> <path> <text>`.
        expect(messageWithAttachments('Which way does this gate open?', [A, B])).toBe(`${A} ${B} Which way does this gate open?`);
    });

    it('sends photos with no words: the paths, the wait, Enter', async () => {
        const run = ports();
        await expect(deliver('send', '', 'claude', run.ports, [A])).resolves.toEqual({ ok: true });
        expect(run.calls).toEqual(['count', `paste ${A}`, 'settle 3+1', `delay ${String(ENTER_DELAY_MS)}`, 'key enter']);
    });

    it('steers with photos: Esc and the wait first, then the paths and the text', async () => {
        const run = ports();
        await deliver('steer', 'use this one', 'claude', run.ports, [A]);
        expect(run.calls.slice(0, 4)).toEqual(['key escape', `wait ${String(STEER_WAIT_MS)}`, 'count', `paste ${A}`]);
    });

    it('shell-escapes a path, as a dropped file is', () => {
        expect(attachmentPaste('/tmp/my photos/gate (1).jpg', 0)).toBe('/tmp/my\\ photos/gate\\ \\(1\\).jpg');
        expect(attachmentPaste('/tmp/b.jpg', 1)).toBe(' /tmp/b.jpg');
    });

    it('sends nothing more after the first path is refused, and calls a later refusal partial', async () => {
        const first = ports({ pastes: [{ ok: false, error: 'pane not found' }] });
        await expect(deliver('send', 'x', 'claude', first.ports, [A, B])).resolves.toEqual({ ok: false, reach: 'none', message: 'Not sent: pane not found.' });
        expect(first.calls).toEqual(['count', `paste ${A}`]);

        const later = ports({ pastes: [{ ok: true }, { ok: false, error: 'pane not found' }] });
        const outcome = await deliver('send', 'x', 'claude', later.ports, [A, B]);
        expect(outcome).toEqual({ ok: false, reach: 'maybe', message: 'Part of this message reached the pane. Clear its input before sending again.' });
        expect(later.calls.filter((call) => call.startsWith('key'))).toEqual([]);

        const silent = ports({ pastes: [{ ok: true }, new CommandTimeoutError('pane-send', 15_000)] });
        await expect(deliver('send', 'x', 'claude', silent.ports, [A])).resolves.toMatchObject({ ok: false, reach: 'maybe' });
    });

    it('offers photos to agent panes only, and counts the placeholders both agents draw', () => {
        expect(ATTACH_AGENTS).toEqual(['claude', 'codex']);
        expect(attachableAgent('claude')).toBe(true);
        expect(attachableAgent('codex')).toBe(true);
        expect(attachableAgent(null)).toBe(false);
        expect(countImagePlaceholders('> [Image #1] [Image #2] which way\n  [Image #12]')).toBe(3);
        expect(countImagePlaceholders('[Image] [image 1x1 PNG]')).toBe(0);
    });

    it('shows Steer and Queue for photos alone while the agent works', () => {
        expect(composerLayout('running', '', 0)).toBe('stop');
        expect(composerLayout('running', '', 1)).toBe('steer-or-queue');
        expect(composerLayout('idle', '', 2)).toBe('send');
    });
});
