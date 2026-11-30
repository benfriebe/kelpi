/**
 * How a session draws its pane (DESIGN.md §3.4, "View toggle"): the live terminal, the pane's
 * scrollback reflowed as text, or the agent's chat. The header's toggle picks one; the shell keeps
 * the terminal ENGINE mounted under whichever is chosen, so going back to the terminal costs
 * nothing (no `detach-pane`, no replay: B8's rule, `PhoneShell.tsx`).
 *
 * What a pane offers (`sessionViewModes`):
 *
 *   - a terminal pane, agent or shell: Terminal and Text. The Text view is `PhoneTextView`, mounted
 *     in the alt-view slot (`PhoneSessionAltView.tsx`).
 *   - anything else (a markdown preview, a web card, a plugin view): its own view only, and the
 *     header draws no toggle.
 *
 * Chat (the agent's transcript, DESIGN.md D3) needs a daemon verb that reads it; until that lands
 * no pane offers it, rather than offering a Chat segment that shows the Text view under another
 * name.
 *
 * The choice is remembered per pane KIND (every agent pane alike, every shell alike) on this phone,
 * in `localStorage` (`kelpi.phone.session-view`), never in daemon state: reading agents as text on
 * the phone says nothing about how a desk wants them.
 */

import { useCallback, useState } from 'react';

import type { PaneModel } from '../../grid';

export type PhoneSessionViewMode = 'terminal' | 'text' | 'chat';

type ViewPane = Pick<PaneModel, 'type' | 'agentKind'>;

/** Where the choice per kind is kept on this phone. */
export const SESSION_VIEW_KEY = 'kelpi.phone.session-view';

const TERMINAL_ONLY: readonly PhoneSessionViewMode[] = ['terminal'];
const TERMINAL_AND_TEXT: readonly PhoneSessionViewMode[] = ['terminal', 'text'];
const MODES: ReadonlySet<string> = new Set<PhoneSessionViewMode>(['terminal', 'text', 'chat']);

/** What a pane can be shown as, in toggle order. */
export function sessionViewModes(pane: ViewPane | null): readonly PhoneSessionViewMode[] {
    if (pane === null || pane.type !== 'shell') return TERMINAL_ONLY;
    return TERMINAL_AND_TEXT;
}

/** The kind a choice is remembered under: every agent pane alike, every shell alike. */
export function sessionViewKind(pane: ViewPane | null): string {
    if (pane === null) return 'none';
    if (pane.agentKind !== null) return 'agent';
    return pane.type;
}

export interface SessionViewStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

function defaultStorage(): SessionViewStorage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        return null;
    }
}

/** The remembered choices, by kind; anything unreadable is forgotten rather than trusted. */
export function readSessionViews(storage: SessionViewStorage | null): Readonly<Record<string, PhoneSessionViewMode>> {
    try {
        const raw = storage?.getItem(SESSION_VIEW_KEY);
        if (raw === null || raw === undefined) return {};
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
        const out: Record<string, PhoneSessionViewMode> = {};
        for (const [kind, mode] of Object.entries(parsed as Record<string, unknown>)) {
            if (typeof mode === 'string' && MODES.has(mode)) out[kind] = mode as PhoneSessionViewMode;
        }
        return out;
    } catch {
        return {};
    }
}

function writeSessionViews(storage: SessionViewStorage | null, views: Readonly<Record<string, PhoneSessionViewMode>>): void {
    try {
        storage?.setItem(SESSION_VIEW_KEY, JSON.stringify(views));
    } catch {
        // Blocked or full storage: the choice holds for this page only.
    }
}

export interface PhoneSessionView {
    /** The view to draw: the chosen one when this pane offers it, else the first it offers. */
    readonly mode: PhoneSessionViewMode;
    readonly modes: readonly PhoneSessionViewMode[];
    readonly setMode: (mode: PhoneSessionViewMode) => void;
}

/**
 * The session's view, chosen per pane KIND and kept on this phone: an agent pane shown as text
 * stays text when the next agent pane opens, and after a reload. `storage` is a test seam
 * (`null` keeps the choice for the page's life only).
 */
export function usePhoneSessionView(pane: ViewPane | null, storage?: SessionViewStorage | null): PhoneSessionView {
    const store = storage === undefined ? defaultStorage() : storage;
    const [chosen, setChosen] = useState<Readonly<Record<string, PhoneSessionViewMode>>>(() => readSessionViews(store));
    const kind = sessionViewKind(pane);
    const modes = sessionViewModes(pane);
    const wanted = chosen[kind];
    const mode = wanted !== undefined && modes.includes(wanted) ? wanted : (modes[0] ?? 'terminal');
    const setMode = useCallback(
        (next: PhoneSessionViewMode): void =>
            setChosen((current) => {
                const updated = { ...current, [kind]: next };
                writeSessionViews(store, updated);
                return updated;
            }),
        // `store` is the page's storage or a test's, fixed for the hook's life.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [kind]
    );
    return { mode, modes, setMode };
}
