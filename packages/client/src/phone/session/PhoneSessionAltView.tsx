/**
 * The slot a session's non-terminal views render in (`session-view.ts`), laid OVER the content box.
 * Two views use it, and they differ in what is under them:
 *
 *   - **Text** (task C's `PhoneTextView`): the pane's screen and scrollback as selectable,
 *     reflowing text, read from the pane's host with `pane-capture`. A temporary mode the pane's
 *     actions open for an errand (`opening`), with Done (`onDone`) back to the place underneath.
 *     The terminal engine stays mounted and attached under it (hidden, never unmounted), so going
 *     back is instant and the PTY never loses its reader.
 *   - **Chat** (phase 2, `chat/PhoneChatView.tsx`): the agent's transcript as a conversation, a
 *     PLACE a person stays in. Nothing is under it (C6): the shell's portal renders no terminal for
 *     the pane while Chat shows, so the pane's PTY is not attached, nothing streams to a canvas
 *     nobody sees, and the phone claims no size on the Mac's pane. Terminal (the toggle), raw keys
 *     and "Watch in Terminal" mount and attach it, as opening a session does.
 *
 * Both need no attached stream, so both work for a paired host's pane through that host's runtime.
 */

import type { ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import type { PaneModel } from '../../grid';
import type { KelpiRuntime } from '../../state';
import { PhoneChatView, type PhoneChatViewProps } from '../chat/PhoneChatView';
import { PhoneTextView, type PhoneTextViewOpening } from './PhoneTextView';
import type { PhoneSessionViewMode } from './session-view';

export interface PhoneSessionAltViewProps {
    /** Never `terminal`: the terminal is the content box itself. */
    readonly mode: Exclude<PhoneSessionViewMode, 'terminal'>;
    readonly pane: PaneModel;
    /** The runtime of the host the pane lives on (the origin's, or a paired daemon's). */
    readonly runtime: KelpiRuntime;
    readonly hostKey: string;
    readonly workspaceID: string;
    /** Told when a field in the view (Text's Find) gains or loses focus. */
    readonly onInputFocusChange?: ((focused: boolean) => void) | undefined;
    /** The errand the Text view was opened for (Find… or Select text), read as it mounts. */
    readonly opening?: PhoneTextViewOpening | undefined;
    /** Text's Done: back to the place underneath. */
    readonly onDone?: (() => void) | undefined;
    /** What Chat needs beyond the pane and its host (`mode: 'chat'` only). */
    readonly chat?: Omit<PhoneChatViewProps, 'hostKey' | 'paneID'> | undefined;
}

export function PhoneSessionAltView(props: PhoneSessionAltViewProps): ReactElement {
    return (
        <div data-testid={`phone-session-${props.mode}-view`} data-pane-id={props.pane.id} className="h-full" style={{ background: tokens.windowBackground }}>
            {props.mode === 'chat' && props.chat !== undefined ? (
                <PhoneChatView {...props.chat} hostKey={props.hostKey} paneID={props.pane.id} />
            ) : (
                <PhoneTextView runtime={props.runtime} paneID={props.pane.id} visible onInputFocusChange={props.onInputFocusChange} opening={props.opening} onDone={props.onDone} />
            )}
        </div>
    );
}
