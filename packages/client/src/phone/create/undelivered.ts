/**
 * A prompt the New sheet could not deliver is never lost (the composer's rule, and #452's): it is
 * written back as the sheet's draft (`create-memory.ts`), so the next New opens with it, and it is
 * offered on a sticky toast whose tap copies it (`state/agent-launch.ts`: the tap is the gesture a
 * phone's browser wants before it lets a page write the clipboard).
 *
 * The toast goes to the ORIGIN's store, the one the phone draws (`App`'s `ToastStack`), whichever
 * host the agent was started on:
 *
 *   - a new worktree on the origin: the origin's own bridge already raises it from the daemon's
 *     `agent-launch` frame, so this only puts the draft back;
 *   - a new worktree on another host: that host's frame lands in that host's store, which nothing
 *     on the phone draws, so the frame is watched here and handed to the same handler over the
 *     origin's store;
 *   - an existing workspace: the phone started the agent itself (`openPhoneAgentTab`), so it
 *     raises the toast itself, in the same words (`agentLaunchProblem`).
 */

import type { AgentKind } from '@kelpi/protocol';

import type { StorageLike } from '../../app/config';
import { AGENT_DISPLAY_NAMES } from '../../chrome/types';
import { agentLaunchProblem, agentLaunchToastID, createAgentLaunchHandler, parseAgentLaunch, type KelpiRuntime, type KelpiStoreApi } from '../../state';
import { offerUndeliveredPrompt, type ClipboardWriter } from '../../state/agent-launch';
import { pageClipboardWriter } from '../../state/clipboard';
import { restoreNewDraft } from './create-memory';

/** How long a create's `agent-launch` frame is waited for (the daemon's longest wait, and a margin). */
export const AGENT_LAUNCH_WATCH_MS = 11 * 60 * 1000;

export interface UndeliveredPromptOptions {
    readonly storage?: StorageLike | null | undefined;
    readonly writeText?: ClipboardWriter | null | undefined;
}

/**
 * The phone started the agent itself and the prompt did not reach it: the draft comes back, and
 * the toast offers the prompt.
 */
export function offerPhonePrompt(
    originStore: KelpiStoreApi,
    report: {
        readonly kind: AgentKind;
        readonly prompt: string;
        readonly paneID: string;
        readonly workspaceID: string;
        readonly outcome: 'failed' | 'fallback';
        readonly reason: 'timeout' | 'pane-exited' | null;
    },
    options: UndeliveredPromptOptions = {}
): void {
    if (report.prompt.trim().length === 0) return;
    restoreNewDraft(report.prompt, options.storage);
    const name = AGENT_DISPLAY_NAMES[report.kind];
    const failed = report.outcome === 'failed';
    offerUndeliveredPrompt(
        originStore,
        {
            id: agentLaunchToastID(report.paneID),
            headline: failed ? `${name} not started` : `Prompt not delivered to ${name}`,
            headlineNamesPrompt: !failed,
            problem: agentLaunchProblem({ agent: report.kind, outcome: report.outcome, reason: report.reason }),
            advice: failed ? `Start ${name} and paste it in.` : 'Paste it in yourself.',
            prompt: report.prompt,
            promptFile: null,
            workspaceID: report.workspaceID,
            kind: 'agent-error'
        },
        // A phone's browser refuses a write that is not inside a tap, so the toast's tap copies it.
        { autoCopy: false, writeText: options.writeText === undefined ? pageClipboardWriter() : options.writeText }
    );
}

/**
 * A start that failed before anything existed, after its sheet was closed (Cancel while a create
 * or a tab was still being made): nobody sees the inline error, so the prompt is offered back the
 * way the desktop offers a failed create's (`offerPromptOfFailedCreate`).
 */
export function offerPromptOfFailedStart(
    originStore: KelpiStoreApi,
    report: { readonly kind: AgentKind; readonly prompt: string; readonly error: string; readonly newWorkspace: boolean },
    options: UndeliveredPromptOptions = {}
): void {
    if (report.prompt.trim().length === 0) return;
    restoreNewDraft(report.prompt, options.storage);
    const name = AGENT_DISPLAY_NAMES[report.kind];
    offerUndeliveredPrompt(
        originStore,
        {
            id: 'phone-agent-start-failed',
            headline: report.newWorkspace ? 'Workspace not created' : `${name} not started`,
            headlineNamesPrompt: false,
            problem: `${report.error.replace(/\.?$/, '.')} ${name} was not started.`,
            advice: 'Start it again from New, where the prompt is waiting.',
            prompt: report.prompt,
            promptFile: null,
            workspaceID: null,
            kind: 'agent-error'
        },
        { autoCopy: false, writeText: options.writeText === undefined ? pageClipboardWriter() : options.writeText }
    );
}

/**
 * Wait for the `agent-launch` frame of a workspace the New sheet just created on `host`, and when
 * it says the prompt did not arrive, put the draft back and (for a host other than the origin)
 * raise the origin's toast from it. Returns the way to stop waiting.
 */
export function watchAgentLaunch(
    host: { readonly runtime: KelpiRuntime; readonly isOrigin: boolean },
    originStore: KelpiStoreApi,
    workspaceID: string,
    options: UndeliveredPromptOptions & { readonly timeoutMs?: number | undefined } = {}
): () => void {
    const connection = host.runtime.connection as KelpiRuntime['connection'] | undefined;
    if (connection === undefined || typeof connection.on !== 'function') return () => undefined;
    // The origin's bridge already toasts its own frames; another host's are handed to the same handler.
    const toast = host.isOrigin ? null : createAgentLaunchHandler({ store: originStore, writeText: options.writeText === undefined ? pageClipboardWriter() : options.writeText });
    let stop = (): void => undefined;
    const off = connection.on('message', (message: Record<string, unknown>) => {
        const report = parseAgentLaunch(message);
        if (report === null || report.workspaceID !== workspaceID) return;
        stop();
        if (report.outcome !== 'fallback' && report.outcome !== 'failed') return;
        if (report.prompt !== null) restoreNewDraft(report.prompt, options.storage);
        toast?.(message);
    });
    const timer = setTimeout(() => stop(), options.timeoutMs ?? AGENT_LAUNCH_WATCH_MS);
    stop = (): void => {
        clearTimeout(timer);
        off();
    };
    return stop;
}
