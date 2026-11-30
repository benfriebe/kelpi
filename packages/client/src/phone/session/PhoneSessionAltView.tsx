/**
 * The slot a session's non-terminal view renders in (`session-view.ts`): laid OVER the content box,
 * which keeps the terminal engine mounted and attached under it (hidden, never unmounted), so
 * switching back is instant and the PTY never loses its reader.
 *
 * Extension point for task B2, which mounts the Text view (task C's `PhoneTextView`) and, until
 * the transcript verb exists (D3), the Chat view as that same Text view. Until then no pane offers
 * anything but the terminal, so the shell never renders this; the placeholder below is what B2
 * replaces.
 */

import type { ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import type { PaneModel } from '../../grid';
import type { KelpiRuntime } from '../../state';
import type { PhoneSessionViewMode } from './session-view';

export interface PhoneSessionAltViewProps {
    /** Never `terminal`: the terminal is the content box itself. */
    readonly mode: Exclude<PhoneSessionViewMode, 'terminal'>;
    readonly pane: PaneModel;
    /** The runtime of the host the pane lives on (the origin's, or a paired daemon's). */
    readonly runtime: KelpiRuntime;
    readonly hostKey: string;
    readonly workspaceID: string;
}

export function PhoneSessionAltView(props: PhoneSessionAltViewProps): ReactElement {
    return (
        <div
            data-testid={`phone-session-${props.mode}-view`}
            data-pane-id={props.pane.id}
            className="flex h-full items-center justify-center px-6 text-center text-[14px]"
            style={{ background: tokens.windowBackground, color: tokens.textSecondary }}
        >
            {props.mode === 'text' ? 'The text view is not built yet.' : 'The chat view is not built yet.'}
        </div>
    );
}
