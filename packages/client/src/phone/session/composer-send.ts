/**
 * The composer's rules: what it is called, which buttons it shows, and how a message reaches the
 * pane, including Steer (DESIGN.md 3.4, "Composer").
 *
 * Kept free of React so the send sequence, which is where text could be lost or typed twice, is
 * tested step by step with fake ports.
 *
 * HOW A MESSAGE IS TYPED. The text goes as a paste without Enter (`pane-send` with `bare`), then,
 * after `ENTER_DELAY_MS`, Enter goes as its own keystroke (`pane-send-key enter`). Not one
 * `pane-send` that pastes and presses Enter in the same daemon turn, for two reasons found in the
 * evidence (docs/phone-ui.md, "The composer", has the full account):
 *
 *   - the bundled `kelpi-agentic` skill warns that with a bracketed-paste TUI (Claude Code, vim)
 *     the Enter from one `pane send` is "intermittently captured inside the paste envelope and the
 *     message lands as pasted text without submitting", and tells agents to send Enter apart;
 *   - Claude Code itself, when it types a reply into another Claude Code's PTY, writes
 *     `ESC[200~text ESC[201~` and then `\r` 10 ms later in a separate write (read from the
 *     installed 2.1.332 binary), so its own authors keep the two apart too.
 *
 * Splitting them also makes the failure honest: a paste the host refused typed nothing, and the
 * text goes back in the field; a paste that went in but whose Enter failed is in the pane's input,
 * unsent, and the composer says so and offers Enter rather than typing it a second time.
 */

import { isOkReply, replyError, type CommandReply } from '../../connection';

export type ComposerAgent = 'claude' | 'codex' | null;
export type ComposerPaneStatus = 'idle' | 'running' | 'waitingForInput';

/** How long Steer waits for the agent to stop before it sends anyway. */
export const STEER_WAIT_MS = 1500;
/**
 * The gap between the paste and its Enter. Claude Code leaves 10 ms when it does the same thing;
 * the phone's own round trip already separates the two writes, and this keeps them apart on a
 * host so close that the round trip is under a millisecond.
 */
export const ENTER_DELAY_MS = 30;

/** The pane's agent, from the daemon's `agentKind` (anything unknown is treated as a shell). */
export function composerAgent(kind: string | null | undefined): ComposerAgent {
    return kind === 'claude' || kind === 'codex' ? kind : null;
}

/** "Claude", "Codex", or "the shell": who the composer is talking to, in a sentence. */
export function agentName(agent: ComposerAgent): string {
    return agent === 'claude' ? 'Claude' : agent === 'codex' ? 'Codex' : 'the shell';
}

/** The field's placeholder by pane kind (DESIGN.md 3.4). */
export function placeholderFor(agent: ComposerAgent): string {
    return agent === 'claude' ? 'Reply to Claude' : agent === 'codex' ? 'Message Codex' : 'Run a command';
}

/**
 * The key that stops the pane's work: Esc interrupts Claude Code and Codex mid-turn without
 * leaving them, while a shell's foreground program gets ⌃C (SIGINT).
 */
export function stopKeyFor(agent: ComposerAgent): 'escape' | 'ctrl-c' {
    return agent === null ? 'ctrl-c' : 'escape';
}

/**
 * Which buttons the dock shows (prototype Reply.dc.html and Running.dc.html):
 *
 *   - `send`: the pane is not working. The field and Send.
 *   - `stop`: the pane is working and the field is empty. The field and Stop.
 *   - `steer-or-queue`: the pane is working and the field has text. The field and Stop, then
 *     "Steer now" and "Queue for next turn" under them.
 */
export type ComposerLayout = 'send' | 'stop' | 'steer-or-queue';

export function composerLayout(status: ComposerPaneStatus, text: string): ComposerLayout {
    if (status !== 'running') return 'send';
    return text.trim() === '' ? 'stop' : 'steer-or-queue';
}

/**
 * The text as it is sent: trailing blank lines and spaces dropped, because a paste that ends in a
 * newline leaves an agent's input one line taller and a shell with an empty line to run. Leading
 * text is the person's and is kept as typed.
 */
export function outgoingText(text: string): string {
    return text.replace(/\s+$/u, '');
}

/** How a message is sent: plain Send, Queue (send now while the agent works), Steer (stop, then send). */
export type SendMode = 'send' | 'queue' | 'steer';

/** What the send is doing now, for the dock to say. */
export type DeliveryPhase = 'interrupting' | 'waiting' | 'pasting' | 'submitting';

/** The host operations a send needs, so the sequence can be driven without a socket. */
export interface DeliveryPorts {
    /** `pane-send` with `bare`: the text as a paste, no Enter. */
    paste(text: string): Promise<CommandReply>;
    /** `pane-send-key`. */
    key(key: string): Promise<CommandReply>;
    /** Resolves true once the pane leaves `running`, or false after `ms`. */
    waitUntilNotRunning(ms: number): Promise<boolean>;
    delay(ms: number): Promise<void>;
    onPhase?(phase: DeliveryPhase): void;
}

/**
 * How far a failed send got:
 *
 *   - `none`: nothing reached the pane (a refusal, or a Steer whose Esc failed). The text goes
 *     back in the field;
 *   - `maybe`: the paste got no answer (a timeout, a dropped link), so it may or may not have been
 *     typed. The text goes back in the field with a note to check the pane first;
 *   - `typed`: the paste went in and its Enter did not. The text sits in the pane's input, unsent,
 *     so it does NOT go back in the field (sending it again would type it twice); the dock offers
 *     Enter instead.
 */
export type DeliveryReach = 'none' | 'maybe' | 'typed';

export type DeliveryOutcome =
    | { readonly ok: true }
    | { readonly ok: false; readonly reach: DeliveryReach; readonly message: string };

function refusal(reply: CommandReply): string {
    return replyError(reply);
}

/**
 * Send one message. Steer interrupts first: the stop key, then a wait until the pane leaves
 * `running` or `STEER_WAIT_MS` pass, then the message. Claude Code fires no hook when it is
 * interrupted (its Stop hook skips user interrupts), so for Claude the pane usually stays
 * `running` and the wait runs its full 1.5 s; Esc is handled at once, so the message lands at the
 * "What should Claude do instead?" prompt.
 */
export async function deliver(mode: SendMode, text: string, agent: ComposerAgent, ports: DeliveryPorts): Promise<DeliveryOutcome> {
    const name = agentName(agent);
    if (mode === 'steer') {
        ports.onPhase?.('interrupting');
        try {
            const reply = await ports.key(stopKeyFor(agent));
            if (!isOkReply(reply)) {
                return { ok: false, reach: 'none', message: `Couldn't stop ${name}: ${refusal(reply)}. Nothing was sent.` };
            }
        } catch {
            return { ok: false, reach: 'none', message: `No answer from the host while stopping ${name}. Nothing was sent.` };
        }
        ports.onPhase?.('waiting');
        await ports.waitUntilNotRunning(STEER_WAIT_MS);
    }

    ports.onPhase?.('pasting');
    try {
        const reply = await ports.paste(text);
        if (!isOkReply(reply)) return { ok: false, reach: 'none', message: `Not sent: ${refusal(reply)}.` };
    } catch {
        return { ok: false, reach: 'maybe', message: 'No answer from the host. It may have reached the pane, so check before sending again.' };
    }

    ports.onPhase?.('submitting');
    await ports.delay(ENTER_DELAY_MS);
    try {
        const reply = await ports.key('enter');
        if (isOkReply(reply)) return { ok: true };
    } catch {
        // Falls through: the text is in the pane either way.
    }
    return { ok: false, reach: 'typed', message: 'Typed into the pane, but Enter did not go through.' };
}
