/**
 * The slot a session's non-terminal view renders in (`session-view.ts`): laid OVER the content box,
 * which keeps the terminal engine mounted and attached under it (hidden, never unmounted), so
 * switching back is instant and the PTY never loses its reader.
 *
 * Today the one such view is Text: task C's `PhoneTextView`, the pane's screen and scrollback as
 * selectable, reflowing text, read from the pane's host with `pane-capture` (so it needs no
 * attached stream and works for a paired host's pane too). No pane offers Chat until the
 * transcript verb exists (DESIGN.md D3); if a mode this slot does not draw ever reaches it, it says
 * so rather than drawing nothing.
 */

import type { ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import type { PaneModel } from '../../grid';
import type { KelpiRuntime } from '../../state';
import { PhoneTextView } from './PhoneTextView';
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
}

export function PhoneSessionAltView(props: PhoneSessionAltViewProps): ReactElement {
    return (
        <div data-testid={`phone-session-${props.mode}-view`} data-pane-id={props.pane.id} className="h-full" style={{ background: tokens.windowBackground }}>
            {props.mode === 'text' ? (
                <PhoneTextView runtime={props.runtime} paneID={props.pane.id} visible onInputFocusChange={props.onInputFocusChange} />
            ) : (
                <div className="flex h-full items-center justify-center px-6 text-center text-[14px]" style={{ color: tokens.textSecondary }}>
                    The chat view is not built yet.
                </div>
            )}
        </div>
    );
}
