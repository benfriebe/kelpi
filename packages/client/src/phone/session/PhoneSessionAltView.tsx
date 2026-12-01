/**
 * The slot a session's non-terminal view renders in (`session-view.ts`): laid OVER the content box,
 * which keeps the terminal engine mounted and attached under it (hidden, never unmounted), so
 * going back is instant and the PTY never loses its reader.
 *
 * Today the one such view is Text: task C's `PhoneTextView`, the pane's screen and scrollback as
 * selectable, reflowing text, read from the pane's host with `pane-capture` (so it needs no
 * attached stream and works for a paired host's pane too). Since device round 3 it is a temporary
 * mode the pane's actions open for an errand (`opening`), with Done (`onDone`) back to the terminal.
 * Chat (phase 2, DESIGN.md D3) is drawn here too when it lands; `session-view.ts` says how it plugs
 * in.
 */

import type { ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import type { PaneModel } from '../../grid';
import type { KelpiRuntime } from '../../state';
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
    /** The errand the view was opened for (Find… or Select text), read as it mounts. */
    readonly opening?: PhoneTextViewOpening | undefined;
    /** Back to the terminal. */
    readonly onDone?: (() => void) | undefined;
}

export function PhoneSessionAltView(props: PhoneSessionAltViewProps): ReactElement {
    return (
        <div data-testid={`phone-session-${props.mode}-view`} data-pane-id={props.pane.id} className="h-full" style={{ background: tokens.windowBackground }}>
            <PhoneTextView runtime={props.runtime} paneID={props.pane.id} visible onInputFocusChange={props.onInputFocusChange} opening={props.opening} onDone={props.onDone} />
        </div>
    );
}
