/**
 * Where the phone is: two roots, a stack of pushed screens over them, and sheets over any of them
 * (docs/phone-ui.md, "Navigation"; the rebuild's DESIGN.md §3).
 *
 * **An owner-directed divergence from the shipped Swift app**, like every phone rule in this
 * program (there is no Swift phone UI; `chrome/form-factor.ts` says so once for all of it).
 *
 *   root      Inbox or Workspaces, chosen on the bottom bar. A root is not a push: switching
 *             between them moves nothing in the history, the way a tab bar does not.
 *   stack     what is pushed over the root, bottom first:
 *               `session`   one pane (the daemon's focused one, `view.ts` says why)
 *               `layout`    the session's workspace as its full grid, right above the session
 *                           (the owner's request of 2026-09-08, kept out of the main chrome:
 *                           DESIGN.md D2). It is an entry so Back leaves the grid, not the session
 *               `text`      the session's pane read as plain text (the Text view), right above the
 *                           session: a temporary mode the pane's actions open (Find…, Select
 *                           text), never a place (device round 3). It is an entry so Back returns
 *                           to the terminal, not to the root
 *               `lightbox`  Chat's image viewer over the session (phase 2, CHAT-VIEW.md §5.1): an
 *                           entry so Back closes the picture and leaves the chat where it was
 *               `chat-thread` a subagent's chat pushed over the session's Chat (phase 2, §5.1 and
 *                           §5.2 "Subagents"): read only, no dock, and Back returns to the chat
 *                           that opened it, scrolled where it was. One per level, so a subagent's
 *                           own subagent pushes another
 *               `viewer`    Chat's file viewer over the chat that opened it (phase 2 T6, §5.2): a
 *                           file card's file, or a picture's image pane, pushed over the chat
 *                           ("‹ Chat"); an entry so Back closes it, as the image viewer's does. It
 *                           takes the image viewer's place when "Image pane" opens it, so Back lands
 *                           on the chat, and over a subagent's chat Back lands on that subagent's
 *               `settings`  the phone's Settings screen
 *               `sheet`     a sheet over whatever is under it; at most one, always on top
 *               `picker`    a chip's choices, drawn as a sheet of their own over the sheet that
 *                           holds the chip (New's host, group, repo, agent and profile;
 *                           `kit/PickerSheet.tsx`). An entry so the system's Back closes the
 *                           picker and leaves New open, the way a dialog over a dialog goes back
 *                           one at a time (device round 3: the phone stopped using the system's
 *                           own picker dialogs). At most one, only ever on top
 *
 * Every entry owns ONE browser history entry (`nav-history.ts`), so the system's back gesture
 * (Android's back, the iOS edge swipe) goes back exactly one step, and the app closes only from a
 * root. This module is the pure half: values and the moves between them, with no React and no
 * history, so the rules are tested without either.
 */

export type PhoneRoot = 'inbox' | 'workspaces';

export const PHONE_ROOTS: readonly PhoneRoot[] = ['inbox', 'workspaces'];

export function isPhoneRoot(value: unknown): value is PhoneRoot {
    return value === 'inbox' || value === 'workspaces';
}

/** The root a phone opens on when nothing is remembered: what needs the person (DESIGN.md §2.1). */
export const DEFAULT_PHONE_ROOT: PhoneRoot = 'inbox';

export type PhoneNavEntry =
    | { readonly kind: 'session' }
    | { readonly kind: 'layout' }
    /** `pane` is the pane it reads (`host/pane`): the mode ends when the session shows another. */
    | { readonly kind: 'text'; readonly pane: string }
    /**
     * The Chat's image viewer, over the chat that opened it: the pane's (`host/pane`), or a
     * subagent's (`host/pane#thread`, `chatThreadKey`) (CHAT-VIEW.md §5.1).
     */
    | { readonly kind: 'lightbox'; readonly pane: string }
    /**
     * A subagent's chat over the pane's (`host/pane`) Chat: `thread` is the id the daemon resolves
     * (§3.2), `item` the parent's Agent row, whose summary and status the screen's header shows.
     */
    | { readonly kind: 'chat-thread'; readonly pane: string; readonly thread: string; readonly item: string }
    /**
     * The Chat's file viewer (T6), over the chat that opened it: the pane's (`host/pane`), or a
     * subagent's (`host/pane#thread`, `chatThreadKey`), as the image viewer names it.
     */
    | { readonly kind: 'viewer'; readonly pane: string }
    | { readonly kind: 'settings' }
    | { readonly kind: 'sheet'; readonly sheet: string }
    /** `picker` names the chip whose choices are open (a React id): only that chip draws them. */
    | { readonly kind: 'picker'; readonly picker: string };

export interface PhoneNav {
    readonly root: PhoneRoot;
    readonly stack: readonly PhoneNavEntry[];
}

/** The screen on top, ignoring sheets: what the person is looking at under any sheet. */
export type PhoneNavScreen = PhoneRoot | 'session' | 'settings';

export const SESSION_ENTRY: PhoneNavEntry = { kind: 'session' };
export const LAYOUT_ENTRY: PhoneNavEntry = { kind: 'layout' };
export const SETTINGS_ENTRY: PhoneNavEntry = { kind: 'settings' };

export function sheetEntry(sheet: string): PhoneNavEntry {
    return { kind: 'sheet', sheet };
}

export function rootNav(root: PhoneRoot): PhoneNav {
    return { root, stack: [] };
}

export function pickerEntry(picker: string): PhoneNavEntry {
    return { kind: 'picker', picker };
}

/** The stack without a picker on top: what is under a chip's choices. */
function withoutTopPicker(stack: readonly PhoneNavEntry[]): readonly PhoneNavEntry[] {
    return stack[stack.length - 1]?.kind === 'picker' ? stack.slice(0, -1) : stack;
}

/**
 * The open sheet's name, or null. Only the top entry can be a sheet, or the entry right under a
 * picker on top: the sheet whose chip opened it stays open, and drawn, beneath it.
 */
export function navSheet(nav: PhoneNav): string | null {
    const under = withoutTopPicker(nav.stack);
    const top = under[under.length - 1];
    return top?.kind === 'sheet' ? top.sheet : null;
}

/** The open picker (the chip that owns it), or null. Only the top entry can be one. */
export function navPicker(nav: PhoneNav): string | null {
    const top = nav.stack[nav.stack.length - 1];
    return top?.kind === 'picker' ? top.picker : null;
}

/** The screen under any sheet. A `layout` or `text` entry is the session, drawn another way. */
export function navScreen(nav: PhoneNav): PhoneNavScreen {
    for (let at = nav.stack.length - 1; at >= 0; at -= 1) {
        const entry = nav.stack[at];
        if (entry === undefined || entry.kind === 'sheet' || entry.kind === 'picker') continue;
        if (entry.kind === 'settings') return 'settings';
        return 'session';
    }
    return nav.root;
}

/**
 * A session is in the stack: one pane (or the grid) is mounted, under whatever is above it. The
 * phone's Settings screen can sit over a session, and the session stays mounted and streaming
 * beneath it, as it does under a sheet.
 */
export function navInSession(nav: PhoneNav): boolean {
    return nav.stack.some((entry) => entry.kind === 'session');
}

/** The session is showing its workspace's full grid. */
export function navInLayout(nav: PhoneNav): boolean {
    return nav.stack.some((entry) => entry.kind === 'layout');
}

/** The stack without the sheet on top, and without a picker over that sheet. */
function withoutTopSheet(stack: readonly PhoneNavEntry[]): readonly PhoneNavEntry[] {
    const under = withoutTopPicker(stack);
    return under[under.length - 1]?.kind === 'sheet' ? under.slice(0, -1) : under;
}

/** Open a sheet: it replaces the sheet on top (one history entry between them), else it is pushed. */
export function navWithSheet(nav: PhoneNav, sheet: string): PhoneNav {
    if (navSheet(nav) === sheet) return nav;
    return { root: nav.root, stack: [...withoutTopSheet(nav.stack), sheetEntry(sheet)] };
}

/** Close the sheet on top, if one is, and any picker open over it. */
export function navWithoutSheet(nav: PhoneNav): PhoneNav {
    if (navSheet(nav) === null) return nav;
    return { root: nav.root, stack: withoutTopSheet(nav.stack) };
}

/**
 * Open a chip's choices over whatever is on top (today always the New sheet): pushed, so Back
 * closes them and nothing else; a second picker takes the first one's place, in the same entry.
 */
export function navWithPicker(nav: PhoneNav, picker: string): PhoneNav {
    if (navPicker(nav) === picker) return nav;
    return { root: nav.root, stack: [...withoutTopPicker(nav.stack), pickerEntry(picker)] };
}

/**
 * Close the picker on top. Named, so a chip that goes away (or closes late) can only ever close
 * its OWN choices: a picker another chip has open since is left alone.
 */
export function navWithoutPicker(nav: PhoneNav, picker: string): PhoneNav {
    if (navPicker(nav) !== picker) return nav;
    return { root: nav.root, stack: nav.stack.slice(0, -1) };
}

/** One step back: the top entry goes. A root has nothing to go back to. */
export function navBack(nav: PhoneNav): PhoneNav {
    if (nav.stack.length === 0) return nav;
    return { root: nav.root, stack: nav.stack.slice(0, -1) };
}

/** Keep the first `depth` entries: what the history's back gesture lands on. */
export function navTruncated(nav: PhoneNav, depth: number): PhoneNav {
    if (depth >= nav.stack.length) return nav;
    return { root: nav.root, stack: nav.stack.slice(0, Math.max(0, depth)) };
}

/**
 * Show a session: from a root it is pushed; from anywhere above a session the stack goes back to
 * that session (a pane picked in a sheet, or Search, replaces what was on screen rather than
 * stacking a second session the person would have to back out of).
 */
export function navWithSession(nav: PhoneNav): PhoneNav {
    const at = nav.stack.findIndex((entry) => entry.kind === 'session');
    if (at >= 0) return at === nav.stack.length - 1 ? nav : { root: nav.root, stack: nav.stack.slice(0, at + 1) };
    return { root: nav.root, stack: [SESSION_ENTRY] };
}

/**
 * A push notification's pane: the session, with the Inbox beneath it, so Back goes to what else
 * waits rather than to wherever the phone was last put down.
 */
export function navFromPush(): PhoneNav {
    return { root: 'inbox', stack: [SESSION_ENTRY] };
}

/** The session's full grid, right above the session. A no-op with no session. */
export function navWithLayout(nav: PhoneNav): PhoneNav {
    const at = nav.stack.findIndex((entry) => entry.kind === 'session');
    if (at < 0) return nav;
    if (nav.stack[at + 1]?.kind === 'layout' && at + 2 === nav.stack.length) return nav;
    return { root: nav.root, stack: [...nav.stack.slice(0, at + 1), LAYOUT_ENTRY] };
}

/** Back to one pane: the grid and anything above it go. */
export function navWithoutLayout(nav: PhoneNav): PhoneNav {
    const at = nav.stack.findIndex((entry) => entry.kind === 'layout');
    if (at < 0) return nav;
    return { root: nav.root, stack: nav.stack.slice(0, at) };
}

/** The pane the Text view reads (`host/pane`), while the session is in that mode; else null. */
export function navTextPane(nav: PhoneNav): string | null {
    for (const entry of nav.stack) {
        if (entry.kind === 'text') return entry.pane;
    }
    return null;
}

/**
 * The Text view of `pane`, right above the session (device round 3). Like the grid it replaces
 * whatever was above the session, the pane's actions sheet that asked for it above all, so the
 * sheet's history entry becomes the view's and Back from the view lands on the terminal. A no-op
 * with no session.
 */
export function navWithText(nav: PhoneNav, pane: string): PhoneNav {
    const at = nav.stack.findIndex((entry) => entry.kind === 'session');
    if (at < 0) return nav;
    const next = nav.stack[at + 1];
    if (next?.kind === 'text' && next.pane === pane && at + 2 === nav.stack.length) return nav;
    return { root: nav.root, stack: [...nav.stack.slice(0, at + 1), { kind: 'text', pane }] };
}

/** Back to the terminal: the Text view and anything above it go. */
export function navWithoutText(nav: PhoneNav): PhoneNav {
    const at = nav.stack.findIndex((entry) => entry.kind === 'text');
    if (at < 0) return nav;
    return { root: nav.root, stack: nav.stack.slice(0, at) };
}

/** The pane whose chat has its image viewer open (`host/pane`); else null. */
export function navLightboxPane(nav: PhoneNav): string | null {
    for (const entry of nav.stack) {
        if (entry.kind === 'lightbox') return entry.pane;
    }
    return null;
}

/**
 * Chat's image viewer (CHAT-VIEW.md §5.1: what Chat opens on top is "one level of the stack, so
 * Back closes it"), on top of the session and whatever the chat is under. A sheet or a picker
 * cannot be open while a thumbnail is tapped, so it simply goes on the end. A no-op with no
 * session, or when the viewer is already the top.
 */
export function navWithLightbox(nav: PhoneNav, pane: string): PhoneNav {
    if (!navInSession(nav)) return nav;
    const top = nav.stack[nav.stack.length - 1];
    if (top?.kind === 'lightbox' && top.pane === pane) return nav;
    const under = withoutTopSheet(nav.stack).filter((entry) => entry.kind !== 'lightbox');
    return { root: nav.root, stack: [...under, { kind: 'lightbox', pane }] };
}

/** The viewer closed: it and anything above it go. */
export function navWithoutLightbox(nav: PhoneNav): PhoneNav {
    const at = nav.stack.findIndex((entry) => entry.kind === 'lightbox');
    if (at < 0) return nav;
    return { root: nav.root, stack: nav.stack.slice(0, at) };
}

/** Where a subagent's chat is kept, and what its image viewer names: `host/pane#thread`. */
export function chatThreadKey(pane: string, thread: string): string {
    return `${pane}#${thread}`;
}

/** The subagent chat on top of the stack's chat threads (the one on screen), or null. */
export function navChatThread(nav: PhoneNav): Extract<PhoneNavEntry, { kind: 'chat-thread' }> | null {
    for (let at = nav.stack.length - 1; at >= 0; at -= 1) {
        const entry = nav.stack[at];
        if (entry?.kind === 'chat-thread') return entry;
    }
    return null;
}

/**
 * A subagent's chat (CHAT-VIEW.md §5.1: what Chat opens on top is "one level of the stack, so Back
 * closes it"), pushed on top. A sheet, the image viewer or the file viewer cannot be open while a
 * row is tapped, so any of them is let go first; the same thread on top already is a no-op. A
 * no-op with no session.
 */
export function navWithChatThread(nav: PhoneNav, pane: string, thread: string, item: string): PhoneNav {
    if (!navInSession(nav)) return nav;
    const under = withoutTopSheet(nav.stack).filter((entry) => entry.kind !== 'lightbox' && entry.kind !== 'viewer');
    const top = under[under.length - 1];
    if (top?.kind === 'chat-thread' && top.pane === pane && top.thread === thread) return under.length === nav.stack.length ? nav : { root: nav.root, stack: under };
    return { root: nav.root, stack: [...under, { kind: 'chat-thread', pane, thread, item }] };
}

/** Every subagent chat goes, and anything above them: back to the pane's own Chat. */
export function navWithoutChatThreads(nav: PhoneNav): PhoneNav {
    const at = nav.stack.findIndex((entry) => entry.kind === 'chat-thread');
    if (at < 0) return nav;
    return { root: nav.root, stack: nav.stack.slice(0, at) };
}

/** The chat whose file viewer is open (`host/pane`, or `host/pane#thread`); else null. */
export function navViewerPane(nav: PhoneNav): string | null {
    for (const entry of nav.stack) {
        if (entry.kind === 'viewer') return entry.pane;
    }
    return null;
}

/**
 * Chat's file viewer (T6, CHAT-VIEW.md §5.2), one level over the chat like the image viewer. Opened
 * from the image viewer ("Image pane") it takes that one's place, so Back goes to the chat, as the
 * viewer's "‹ Chat" says; a subagent's chat under it stays, so Back from a viewer opened there lands
 * on the subagent's chat. A no-op with no session, or when it is already the top.
 */
export function navWithViewer(nav: PhoneNav, pane: string): PhoneNav {
    if (!navInSession(nav)) return nav;
    const top = nav.stack[nav.stack.length - 1];
    if (top?.kind === 'viewer' && top.pane === pane) return nav;
    const under = withoutTopSheet(nav.stack).filter((entry) => entry.kind !== 'lightbox' && entry.kind !== 'viewer');
    return { root: nav.root, stack: [...under, { kind: 'viewer', pane }] };
}

/** The file viewer closed: it and anything above it go. */
export function navWithoutViewer(nav: PhoneNav): PhoneNav {
    const at = nav.stack.findIndex((entry) => entry.kind === 'viewer');
    if (at < 0) return nav;
    return { root: nav.root, stack: nav.stack.slice(0, at) };
}

/** Push Settings, over whatever screen is under the sheet that asked for it. */
export function navWithSettings(nav: PhoneNav): PhoneNav {
    const at = nav.stack.findIndex((entry) => entry.kind === 'settings');
    if (at >= 0) return { root: nav.root, stack: nav.stack.slice(0, at + 1) };
    return { root: nav.root, stack: [...withoutTopSheet(nav.stack), SETTINGS_ENTRY] };
}

/** A root, with nothing over it: the bottom bar's choice, or the toolbar's "Inbox". */
export function navAtRoot(nav: PhoneNav, root: PhoneRoot = nav.root): PhoneNav {
    if (nav.root === root && nav.stack.length === 0) return nav;
    return { root, stack: [] };
}
