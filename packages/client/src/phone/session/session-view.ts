/**
 * How a session draws its pane (DESIGN.md §3.4): the live terminal, or the pane's screen and
 * scrollback as plain text (`PhoneTextView`, drawn in the alt-view slot, `PhoneSessionAltView.tsx`).
 * The shell keeps the terminal ENGINE mounted under the text, so going back to the terminal costs
 * nothing (no `detach-pane`, no replay: B8's rule, `PhoneShell.tsx`).
 *
 * **Device round 3 (owner, 2026-12-01): there is no view toggle.** The header used to offer
 * Terminal and Text (`>_` and `Aa`) and remember the choice per pane kind. On the owner's phone the
 * two looked the same but for the colours, and they were right to: the phone claims the pane's size
 * when it opens it (D1), so the terminal is already phone-width and Text had nothing to reflow, and
 * Claude Code and Codex wrap their own paragraphs, so agent output never reflows either. What Text
 * is still for is what a terminal canvas cannot do on a phone: Find, native selection, and Copy last
 * output. So those are the pane's actions (⋯: Find…, Copy last output, Select text), and the Text
 * view is a TEMPORARY MODE they open, never a place:
 *
 *   - it is a `text` entry right above the session in the phone's stack (`nav.ts`), so it is one
 *     history entry like every sheet and screen: Back (the gesture) and the view's Done return to
 *     the terminal;
 *   - leaving the session drops it with the session, and showing another pane ends it (the entry
 *     names the pane it reads, and the shell lets it go when the session shows any other);
 *   - nothing remembers it: a session always opens in the terminal. The per-kind choice the toggle
 *     kept (`localStorage` `kelpi.phone.session-view`) is no longer read or written.
 *
 * What a pane offers (`sessionViewModes`): a terminal pane, agent or shell, can be read as Text;
 * anything else (a markdown preview, a web card, a plugin view) is its own view only, and its
 * actions have no Find, Copy or Select.
 *
 * **Where Chat plugs in (phase 2, DESIGN.md D3).** Chat renders an agent's transcript, which needs a
 * daemon verb that reads it. Unlike Text it is a place you stay, so when it lands:
 *
 *   1. `chat` joins `PhoneSessionViewMode`, and `sessionViewModes` offers it for an agent pane;
 *   2. the header's toggle comes back for a pane that offers more than one PLACE (Terminal and Chat;
 *      Text stays a mode of the pane's actions), drawn where ⋯'s left neighbour was;
 *   3. the choice is remembered per pane kind again, under a NEW key, so a phone's old choice of
 *      Text does not come back as a place;
 *   4. `PhoneSessionAltView` draws it in the same slot, over the still-mounted terminal.
 */

import type { PaneModel } from '../../grid';

export type PhoneSessionViewMode = 'terminal' | 'text';

type ViewPane = Pick<PaneModel, 'type' | 'agentKind'>;

const TERMINAL_ONLY: readonly PhoneSessionViewMode[] = ['terminal'];
const TERMINAL_AND_TEXT: readonly PhoneSessionViewMode[] = ['terminal', 'text'];

/** What a pane can be shown as: the terminal first, then the views its actions can open. */
export function sessionViewModes(pane: ViewPane | null): readonly PhoneSessionViewMode[] {
    if (pane === null || pane.type !== 'shell') return TERMINAL_ONLY;
    return TERMINAL_AND_TEXT;
}

/** A terminal pane, agent or shell: its actions offer Find…, Copy last output and Select text. */
export function sessionOffersText(pane: ViewPane | null): boolean {
    return sessionViewModes(pane).includes('text');
}
