/**
 * The session's dock: the one row between the content and the toolbar that changes with state
 * (DESIGN.md §3.4: "At the bottom, one dock that changes with state, then one toolbar").
 *
 * Extension point for task B2, which replaces its insides with the prompt tray (the answers word
 * for word, a confirm for persistent grants, sent and accepted states) and the composer. Today it
 * is the strip's old reply chips: when the pane on screen waits on a prompt `prompts.ts` can
 * answer, its answers, each a keypress guarded by the screen revision the prompt was read at
 * (`prompt-capture.ts`). For an agent pane the row is held even with nothing to answer (the
 * reason is at the hold); a shell with nothing to answer gives the terminal the height.
 *
 * Everything it needs arrives as props, read once by the shell (the prompt in particular is read
 * once per wait and shared with the header, which names its kind from it), so B2 changes this
 * file and not the shell.
 */

import { useMemo, type ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import type { PaneModel } from '../../grid';
import type { KelpiRuntime } from '../../state';
import type { PhoneStatusKind } from '../kit';
import type { PhonePromptEntry } from '../prompt-capture';
import { ReplyChips } from '../PhoneReplies';
import type { PhoneSessionViewMode } from './session-view';

export interface PhoneDockProps {
    /** The pane the session shows; null for an empty workspace or before one is known. */
    readonly pane: PaneModel | null;
    /** The host the pane lives on: its key in the phone's host list, and its runtime. */
    readonly hostKey: string | null;
    readonly runtime: KelpiRuntime | null;
    /** What the pane is doing, in the kit's kinds (`kit/status.tsx`). */
    readonly status: PhoneStatusKind;
    /** While the pane waits (and its workspace is not muted): its attention item's key. */
    readonly waitingKey: string | null;
    /** Its prompt, as `prompt-capture.ts` read it for this wait; undefined while it does not wait. */
    readonly prompt: PhonePromptEntry | undefined;
    /** The software keyboard is up and has shrunk the window: the terminal is being typed into. */
    readonly keyboardUp: boolean;
    /** How the session draws the pane (`session-view.ts`). */
    readonly viewMode: PhoneSessionViewMode;
}

/** The dock's height while it is held for an agent pane. */
export const PHONE_DOCK_PX = 56;

/** What the held dock says when there is nothing to answer: where the person's turn happens. */
function hint(status: PhoneStatusKind): string {
    if (status === 'finished') return 'Your turn: tap the terminal to reply.';
    if (status === 'working') return 'Working. Its questions are answered here.';
    if (status === 'permission' || status === 'question') return 'Answer it in the terminal.';
    return '';
}

export function PhoneDock(props: PhoneDockProps): ReactElement | null {
    const target = useMemo(
        () => (props.waitingKey === null || props.runtime === null || props.pane === null ? null : { key: props.waitingKey, runtime: props.runtime, paneID: props.pane.id }),
        [props.waitingKey, props.runtime, props.pane?.id]
    );
    // Under a keyboard the dock steps aside with the toolbar: the person is typing into the pane.
    if (props.keyboardUp || props.pane === null || props.viewMode !== 'terminal') return null;
    const choices = target !== null && (props.prompt?.prompt?.choices.length ?? 0) > 0;
    /*
     * HELD for an agent pane, answers or not. A prompt's answers appearing in a row that was not
     * there would shrink the terminal under the prompt, and a phone that owns the pane's size would
     * resize its PTY: the agent redraws, the screen's revision moves past the one the prompt was
     * read at, and the first tap on an answer is refused as `SCREEN_CHANGED`. A held row moves
     * nothing. A shell rarely waits, so it gets the row only when it has something to answer.
     */
    if (!choices && props.pane.agentKind === null) return null;
    return (
        <div
            data-testid="phone-dock"
            data-status-kind={props.status}
            className="flex shrink-0 items-center px-3"
            style={{ height: PHONE_DOCK_PX }}
        >
            {choices && target !== null ? (
                <ReplyChips target={target} entry={props.prompt} />
            ) : (
                <span data-testid="phone-dock-hint" className="truncate px-1 text-[13px]" style={{ color: tokens.textTertiary }}>
                    {hint(props.status)}
                </span>
            )}
        </div>
    );
}
