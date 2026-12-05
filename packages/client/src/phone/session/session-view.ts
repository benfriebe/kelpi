/**
 * How a session draws its pane (DESIGN.md §3.4, CHAT-VIEW.md §5.1): the live terminal, the agent's
 * transcript as a conversation (Chat, `PhoneChatView`), or the pane's screen and scrollback as
 * plain text (`PhoneTextView`). Chat and Text are drawn in the alt-view slot
 * (`PhoneSessionAltView.tsx`), over the content box.
 *
 * ## Places and modes
 *
 * **A place is where a person stays; a mode is an errand.** Terminal and Chat are PLACES: the
 * header's toggle switches between them, switching pushes nothing on the history (Back leaves the
 * session, as it does from either), and the choice is remembered. Text is a MODE the pane's actions
 * open (Find…, Copy last output, Select text), one history entry, never remembered.
 *
 * **Device round 3 (owner, 2026-12-01)** took the old Terminal / Text toggle away: on the owner's
 * phone the two looked the same but for the colours, because the phone claims the pane's size
 * when it opens it (D1), so the terminal is already phone-width and Text had nothing to reflow, and
 * Claude Code and Codex wrap their own paragraphs. What Text is still for is what a terminal canvas
 * cannot do on a phone: Find, native selection, and Copy last output. So those are the pane's
 * actions (⋯), and the Text view is a temporary mode they open:
 *
 *   - it is a `text` entry right above the session in the phone's stack (`nav.ts`): Back (the
 *     gesture) and the view's Done return to the place underneath;
 *   - leaving the session drops it with the session, and showing another pane ends it;
 *   - nothing remembers it, and the per-kind choice the old toggle kept (`localStorage`
 *     `kelpi.phone.session-view`) is never read or written again.
 *
 * **Phase 2 (CHAT-VIEW.md §5.1, task T5) brings a toggle back for Chat**, which unlike Text is a
 * place you stay in:
 *
 *   1. `chat` is a mode, and `sessionPlaces` offers it for an agent pane whose transcript the
 *      daemon found (`PaneModel.transcript`, T2). A shell, a pane with no agent, and an agent pane
 *      whose hooks never named a transcript have the terminal alone (⋯ says why).
 *   2. The header's toggle comes back for a pane with more than one place, left of ⋯.
 *   3. The choice is remembered per agent kind on this phone, under the NEW key
 *      {@link AGENT_VIEW_KEY} (`{claude: 'chat' | 'terminal', codex: …}`), so a phone's old choice
 *      of Text never comes back as a place. C1: Chat is the default for Claude Code and Codex once
 *      a transcript is found.
 *   4. `PhoneSessionAltView` draws Chat in the same slot as Text. Unlike Text, Chat mounts NO
 *      terminal engine under it (C6): the shell's portal renders nothing for the pane while Chat
 *      shows, so nothing attaches the PTY and nothing claims its size (`PhoneShell.tsx`).
 *
 * Raw keys go through Terminal (§5.1): ⌨, the tray's Keys and a tap on the terminal show the
 * terminal in raw mode without changing the remembered place, and Done goes back to it.
 */

import { useCallback, useSyncExternalStore } from 'react';

import { defaultStorage, type StorageLike } from '../../app/config';
import type { PaneModel } from '../../grid';

/** What the session draws: a place (terminal, chat) or the Text view's errand. */
export type PhoneSessionViewMode = 'terminal' | 'text' | 'chat';

/** Where a person stays in a session, and what the header's toggle switches between. */
export type PhoneSessionPlace = 'chat' | 'terminal';

/** The agents Chat can read (the daemon's `WsPaneTranscript`, less null). */
export type ChatAgentKind = 'claude' | 'codex';

type ViewPane = Pick<PaneModel, 'type' | 'agentKind'> & { readonly transcript?: PaneModel['transcript'] };

const TERMINAL_ONLY: readonly PhoneSessionViewMode[] = ['terminal'];
const TERMINAL_AND_TEXT: readonly PhoneSessionViewMode[] = ['terminal', 'text'];
const ALL_MODES: readonly PhoneSessionViewMode[] = ['terminal', 'chat', 'text'];
const TERMINAL_PLACE: readonly PhoneSessionPlace[] = ['terminal'];
const CHAT_AND_TERMINAL: readonly PhoneSessionPlace[] = ['chat', 'terminal'];

/** The agent whose transcript Chat would read for this pane, or null when it offers no Chat. */
export function chatAgentOf(pane: ViewPane | null): ChatAgentKind | null {
    if (pane === null || pane.type !== 'shell') return null;
    if (pane.agentKind !== 'claude' && pane.agentKind !== 'codex') return null;
    const transcript = pane.transcript ?? null;
    return transcript === 'claude' || transcript === 'codex' ? transcript : null;
}

/** What a pane can be shown as: the terminal first, then Chat for an agent with a transcript, then Text. */
export function sessionViewModes(pane: ViewPane | null): readonly PhoneSessionViewMode[] {
    if (pane === null || pane.type !== 'shell') return TERMINAL_ONLY;
    return chatAgentOf(pane) === null ? TERMINAL_AND_TEXT : ALL_MODES;
}

/** The places the header's toggle offers: Chat and Terminal, or the terminal alone (no toggle). */
export function sessionPlaces(pane: ViewPane | null): readonly PhoneSessionPlace[] {
    return chatAgentOf(pane) === null ? TERMINAL_PLACE : CHAT_AND_TERMINAL;
}

/** A terminal pane, agent or shell: its actions offer Find…, Copy last output and Select text. */
export function sessionOffersText(pane: ViewPane | null): boolean {
    return sessionViewModes(pane).includes('text');
}

/**
 * An agent pane that offers no Chat because no transcript was found: the pane's actions say why
 * (§5.1, "⋯ says Chat needs Kelpi's hooks").
 */
export function chatMissingTranscript(pane: ViewPane | null): boolean {
    return pane !== null && pane.type === 'shell' && (pane.agentKind === 'claude' || pane.agentKind === 'codex') && chatAgentOf(pane) === null;
}

// ── The remembered place, per agent kind ─────────────────────────────────────────────────

/**
 * Where the place is kept on this phone: `{claude: 'chat' | 'terminal', codex: …}`. NEW in phase 2,
 * so the old toggle's `kelpi.phone.session-view` (which could hold Text) never comes back.
 */
export const AGENT_VIEW_KEY = 'kelpi.phone.agent-view';

/** C1: Chat for Claude Code and Codex once a transcript is found. */
export const DEFAULT_AGENT_PLACE: PhoneSessionPlace = 'chat';

const listeners = new Set<() => void>();
/** This page's choices, for a store that cannot be read (a private window). */
const memory = new Map<ChatAgentKind, PhoneSessionPlace>();

function readAll(storage: StorageLike | null): Partial<Record<ChatAgentKind, PhoneSessionPlace>> | null {
    if (storage === null) return null;
    let raw: string | null;
    try {
        raw = storage.getItem(AGENT_VIEW_KEY);
    } catch {
        return null;
    }
    if (raw === null) return {};
    try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
        const out: Partial<Record<ChatAgentKind, PhoneSessionPlace>> = {};
        for (const kind of ['claude', 'codex'] as const) {
            const value = (parsed as Record<string, unknown>)[kind];
            // Anything but the two places (an old build's `text`, a typo) is forgotten, not trusted.
            if (value === 'chat' || value === 'terminal') out[kind] = value;
        }
        return out;
    } catch {
        return {};
    }
}

/** The place this phone keeps for an agent kind: what the person last chose, else Chat (C1). */
export function readAgentPlace(kind: ChatAgentKind, storage: StorageLike | null = defaultStorage()): PhoneSessionPlace {
    const all = readAll(storage);
    if (all === null) return memory.get(kind) ?? DEFAULT_AGENT_PLACE;
    return all[kind] ?? DEFAULT_AGENT_PLACE;
}

/** Keep the place for an agent kind; every mounted reader follows at once. */
export function writeAgentPlace(kind: ChatAgentKind, place: PhoneSessionPlace, storage: StorageLike | null = defaultStorage()): void {
    memory.set(kind, place);
    const all = { ...(readAll(storage) ?? {}), [kind]: place };
    try {
        storage?.setItem(AGENT_VIEW_KEY, JSON.stringify(all));
    } catch {
        // Convenience only: the choice holds for this page's life (see `memory`).
    }
    for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** Forget this page's own choices (tests). The store itself is the test's to clear. */
export function resetAgentPlaceMemory(): void {
    memory.clear();
}

/**
 * The remembered place for the shown pane and its setter. A pane that offers no Chat reads as
 * Terminal and writes nothing. `storage` is a test seam.
 */
export function usePhoneAgentPlace(pane: ViewPane | null, storage?: StorageLike | null): readonly [PhoneSessionPlace, (place: PhoneSessionPlace) => void] {
    const store = storage === undefined ? defaultStorage() : storage;
    const kind = chatAgentOf(pane);
    const place = useSyncExternalStore(
        subscribe,
        () => (kind === null ? 'terminal' : readAgentPlace(kind, store)),
        () => 'terminal' as const
    );
    const set = useCallback(
        (next: PhoneSessionPlace): void => {
            if (kind !== null) writeAgentPlace(kind, next, store);
        },
        // `store` is the page's storage or a test's, fixed for the hook's life.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [kind]
    );
    return [place, set] as const;
}
