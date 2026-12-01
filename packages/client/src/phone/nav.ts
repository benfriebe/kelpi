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
 *               `settings`  the phone's Settings screen
 *               `sheet`     a sheet over whatever is under it; at most one, always on top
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
    | { readonly kind: 'settings' }
    | { readonly kind: 'sheet'; readonly sheet: string };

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

/** The open sheet's name, or null. Only the top entry can be a sheet. */
export function navSheet(nav: PhoneNav): string | null {
    const top = nav.stack[nav.stack.length - 1];
    return top?.kind === 'sheet' ? top.sheet : null;
}

/** The screen under any sheet. A `layout` or `text` entry is the session, drawn another way. */
export function navScreen(nav: PhoneNav): PhoneNavScreen {
    for (let at = nav.stack.length - 1; at >= 0; at -= 1) {
        const entry = nav.stack[at];
        if (entry === undefined || entry.kind === 'sheet') continue;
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

function withoutTopSheet(stack: readonly PhoneNavEntry[]): readonly PhoneNavEntry[] {
    return stack[stack.length - 1]?.kind === 'sheet' ? stack.slice(0, -1) : stack;
}

/** Open a sheet: it replaces the sheet on top (one history entry between them), else it is pushed. */
export function navWithSheet(nav: PhoneNav, sheet: string): PhoneNav {
    if (navSheet(nav) === sheet) return nav;
    return { root: nav.root, stack: [...withoutTopSheet(nav.stack), sheetEntry(sheet)] };
}

/** Close the sheet on top, if one is. */
export function navWithoutSheet(nav: PhoneNav): PhoneNav {
    if (navSheet(nav) === null) return nav;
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
