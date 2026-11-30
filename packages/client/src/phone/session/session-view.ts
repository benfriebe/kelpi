/**
 * How a session draws its pane (DESIGN.md §3.4, "View toggle"): the live terminal, the pane's
 * scrollback reflowed as text, or the agent's chat. The header's toggle picks one; the shell keeps
 * the terminal ENGINE mounted under whichever is chosen, so going back to the terminal costs
 * nothing (no `detach-pane`, no replay: B8's rule, `PhoneShell.tsx`).
 *
 * Extension point for task B2. Today only `terminal` is offered (`sessionViewModes`), so the toggle
 * shows one segment and the slot (`PhoneSessionAltView.tsx`) never renders. B2 widens
 * `sessionViewModes` (an agent pane: Chat and Terminal; a shell: Terminal and Text), mounts its
 * views in the slot, and may remember the choice per pane kind here; nothing in the shell changes.
 */

import { useCallback, useState } from 'react';

import type { PaneModel } from '../../grid';

export type PhoneSessionViewMode = 'terminal' | 'text' | 'chat';

/** What a pane can be shown as, in toggle order. Terminal only, until B2's views land. */
export function sessionViewModes(pane: Pick<PaneModel, 'type' | 'agentKind'> | null): readonly PhoneSessionViewMode[] {
    void pane;
    return TERMINAL_ONLY;
}

const TERMINAL_ONLY: readonly PhoneSessionViewMode[] = ['terminal'];

/** The kind a choice is remembered under: every agent pane alike, every shell alike. */
export function sessionViewKind(pane: Pick<PaneModel, 'type' | 'agentKind'> | null): string {
    if (pane === null) return 'none';
    if (pane.agentKind !== null) return 'agent';
    return pane.type;
}

export interface PhoneSessionView {
    /** The view to draw: the chosen one when this pane offers it, else the first it offers. */
    readonly mode: PhoneSessionViewMode;
    readonly modes: readonly PhoneSessionViewMode[];
    readonly setMode: (mode: PhoneSessionViewMode) => void;
}

/**
 * The session's view, chosen per pane KIND for this page's life (an agent pane shown as text
 * stays text when the next agent pane opens). B2 decides whether it outlives the page.
 */
export function usePhoneSessionView(pane: Pick<PaneModel, 'type' | 'agentKind'> | null): PhoneSessionView {
    const [chosen, setChosen] = useState<Readonly<Record<string, PhoneSessionViewMode>>>({});
    const kind = sessionViewKind(pane);
    const modes = sessionViewModes(pane);
    const wanted = chosen[kind];
    const mode = wanted !== undefined && modes.includes(wanted) ? wanted : (modes[0] ?? 'terminal');
    const setMode = useCallback((next: PhoneSessionViewMode): void => setChosen((current) => ({ ...current, [kind]: next })), [kind]);
    return { mode, modes, setMode };
}
