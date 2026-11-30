import { describe, expect, it } from 'vitest';

import { CommandTimeoutError, type CommandReply } from '../../connection';
import {
    ENTER_DELAY_MS,
    STEER_WAIT_MS,
    composerAgent,
    composerLayout,
    deliver,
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
                return answer(script.paste);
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
            onPhase: (phase) => phases.push(phase)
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
