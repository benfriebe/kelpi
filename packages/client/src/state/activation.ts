/**
 * "Is the app the user is looking at?" — the client end of §AGNT-056.
 *
 * The Swift schedules its 600 ms focus-dwell clear from two places: focusing a pane, and
 * `NSApplication.didBecomeActiveNotification`. The second one is the acknowledgment half — a
 * pane that started waiting while you were in another app clears its badge shortly after you
 * come BACK to look at it, not 600 ms after the event you never saw.
 *
 * In this architecture the pane grid is in the renderer and activation is known only to the
 * Electron shell, so the fact arrives as a relayed `shell-activation` message (shell → daemon →
 * this client). Two rules, both here so they can be tested without a socket:
 *
 *   - a report naming a `windowID` is for the client running in THAT shell window only — two
 *     windows on one daemon are independently active, and a browser attached from a phone is
 *     not "inactive" because a desktop window lost focus;
 *   - a report with no `windowID` is for everyone (a single-window dev run, an automation
 *     client, the audit harness standing in for a shell).
 *
 * The browser has no shell to report for it. There, the equivalent signal is the one the client
 * already listens to — `document.visibilitychange` — and the two are combined by
 * `isAppActive`: hidden document OR deactivated window means "nobody is looking".
 */

/** The daemon's relayed message type (protocol `WS_SHELL_ACTIVATION_MESSAGE`). */
export const SHELL_ACTIVATION_MESSAGE = 'shell-activation';

export interface ShellActivationReport {
    readonly active: boolean;
    /** The shell window it is about; null = every client. */
    readonly windowID: string | null;
}

function text(value: unknown): string | null {
    return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Read a `shell-activation` frame, or null when it is not one (or says nothing usable). */
export function parseShellActivation(message: Record<string, unknown>): ShellActivationReport | null {
    if (message['type'] !== SHELL_ACTIVATION_MESSAGE) return null;
    const active = message['active'];
    if (typeof active !== 'boolean') return null;
    return { active, windowID: text(message['windowID']) };
}

/**
 * Whether THIS client should act on it — the same rule `revealAppliesHere` applies to a reveal,
 * and deliberately the same shape so the two cannot drift.
 */
export function activationAppliesHere(report: ShellActivationReport, shellWindowID: string | null): boolean {
    if (report.windowID === null) return true;
    return shellWindowID !== null && shellWindowID === report.windowID;
}

/**
 * The gate the dwell timer runs behind: the window is active AND the document is visible.
 *
 * Both default to true, which is what an unattached browser tab and a client that has never
 * heard from a shell should assume — the port's pre-existing behaviour, unchanged until
 * something says otherwise.
 */
export function isAppActive(state: { readonly appActive: boolean; readonly documentVisible: boolean }): boolean {
    return state.appActive && state.documentVisible;
}

/**
 * #472: the `windowFocused` this client puts on its visibility report, which the daemon's
 * "is this pane being looked at?" requires (agent-lifecycle.md §7.1). Undefined sends none,
 * and the daemon then keeps its old rule.
 *
 * Which signal, and why:
 *
 *   - **inside the Electron shell**, `appActive`: the relayed `shell-activation`, which is the OS
 *     window focus (`BrowserWindow` focus and blur). DOM focus is not usable there. A native web
 *     pane is a sibling `WebContentsView`, so clicking into one blurs this page (and
 *     `document.hasFocus()` turns false) while the window, and the user, never left Kelpi. The
 *     keyless test-lane window, which never gets OS focus, reports itself active on every connect
 *     (`shell/src/audit-window.ts` ▸ `auditWindowReportsActive`), so the lanes keep today's rule;
 *   - **in a plain browser**, the page's own window focus (`./window-focus.ts`, which counts
 *     focus inside one of the page's frames as still focused), and `appActive` too, which there
 *     only an untargeted `shell-activation` (a harness standing in for a shell) can clear;
 *   - **on a phone**, nothing: a phone's focus events say little about whether it is being looked
 *     at, and its visibility already answers that.
 */
export function reportedWindowFocus(input: {
    readonly ui: { readonly appActive: boolean; readonly documentFocused: boolean };
    readonly inShell: boolean;
    readonly phone: boolean;
}): boolean | undefined {
    if (input.phone) return undefined;
    if (input.inShell) return input.ui.appActive;
    return input.ui.appActive && input.ui.documentFocused;
}
