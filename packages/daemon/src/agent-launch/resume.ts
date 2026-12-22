import { displayAgentKind, resumeCommand, type ResumeTuple } from '@kelpi/core/agent';
import type { PaneHandlerContext } from '../handlers/pane/context.js';
import { findPaneAnywhere } from '../store/derived.js';
import { isTypedInput } from './launcher.js';

type Context = Pick<PaneHandlerContext, 'pty' | 'input' | 'store'>;

/**
 * Only the latest request for a fresh shell may write into it. Boot, reopen and
 * host replacement share this queue. A pane id can outlive several terminals.
 */
export class ShellResumes {
    private readonly waiting = new Map<string, Promise<boolean>>();
    private stopped = false;

    constructor(
        private readonly ctx: Context,
        private readonly shellInForeground?: (paneID: string) => Promise<boolean>
    ) {}

    schedule(tuple: ResumeTuple, settled: Promise<void>): Promise<boolean> {
        if (this.stopped) return Promise.resolve(false);
        const { paneID, kind, sessionID } = tuple;
        const { store, pty, input } = this.ctx;
        const before = findPaneAnywhere(store.getState(), paneID)?.pane;
        const current = () => this.waiting.get(paneID) === attempt;
        const attempt: Promise<boolean> = settled.then(async () => {
            const command = resumeCommand(kind, sessionID);
            if (!current() || !before || command === null || !pty.has(paneID)) return false;
            // A slow login helper or a host that hasn't reported its PID yet
            // can prevent a safe write. Keep the id available for a later boot.
            if (this.shellInForeground && !(await this.shellInForeground(paneID))) return false;
            // Input or a new host can win while the OS samples the foreground process.
            if (!current() || !pty.has(paneID)) return false;
            const pane = findPaneAnywhere(store.getState(), paneID)?.pane;
            if (pane?.type !== 'shell' || pane.status !== 'idle' || displayAgentKind(pane.agentKind) !== kind) return false;
            if (pane.agentSessionID !== before.agentSessionID) return false;
            if (kind === 'codex') {
                if (pane.agentSessionID !== null || pane.pendingCodexSessionID !== sessionID) return false;
            } else if (pane.agentSessionID !== null && pane.agentSessionID !== sessionID) return false;

            // Retire before writing so our own bytes cannot cancel this attempt.
            // The shell accepting a command is no proof that Codex started. Its
            // retry id stays separate until a hook confirms the live binding.
            this.waiting.delete(paneID);
            return input.sendText(paneID, command, { bare: false }) !== false;
        }).finally(() => {
            if (current()) this.waiting.delete(paneID);
        });
        this.waiting.set(paneID, attempt);
        return attempt;
    }

    inputWritten(paneID: string, data: Uint8Array | string): void {
        if (this.waiting.has(paneID) && isTypedInput(data)) this.cancel(paneID);
    }

    /** The user took the terminal. Do not retry this resume on their next restart. */
    private cancel(paneID: string): void {
        this.waiting.delete(paneID);
        const { store } = this.ctx;
        const pane = findPaneAnywhere(store.getState(), paneID)?.pane;
        if (pane?.pendingCodexSessionID == null) return;
        store.dispatch({
            type: 'pane-agent-state-restored',
            paneID,
            agent: {
                agentSessionID: pane.agentSessionID,
                pendingCodexSessionID: null,
                status: pane.status,
                agentStartedAt: pane.agentStartedAt,
                backgroundTaskCount: pane.backgroundTaskCount
            }
        });
    }

    /** Losing a terminal invalidates the writer, but the replacement needs the id. */
    forget(paneID: string): void {
        this.waiting.delete(paneID);
    }

    stop(): void {
        this.stopped = true;
        this.waiting.clear();
    }

    /** A handoff adopts live shells and will never type these commands again. */
    async drain(): Promise<void> {
        // The host can be replaced or a pane reopened while a previous
        // attempt settles. The handoff caller bounds the whole wait.
        while (this.waiting.size > 0) await Promise.allSettled(this.waiting.values());
    }
}
