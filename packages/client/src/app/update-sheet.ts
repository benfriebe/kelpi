/**
 * #286: the page's half of the update surface.
 *
 * The update flow runs in this window's shell (`shell/src/update-flow.ts`); the page only draws
 * it. The shell pushes its current view as `update-state` through the daemon, which accepts it
 * only from this window's own shell and renders the release notes (`protocol/src/ws/update.ts`
 * has the contract), and the page sends its buttons back as `shell-action` `update-action`. This
 * module is the bookkeeping: read a frame for THIS window, keep the latest view, open the sheet
 * when the shell asks to reveal one (and say `shown`, so the shell does not fall back to a native
 * dialog), and close it for Later / dismiss or when the flow goes idle.
 *
 * Desktop app only: a browser has no shell window, so `App.tsx` never creates the controller
 * there, and the daemon would not send it the frames anyway (they name a shell window).
 *
 * The title bar's update pill reads the same frames: every view the shell sends, revealed or not,
 * is the pill's state (`updateBadge`), so a known update stays in sight after its sheet closes. A
 * click on the pill asks the shell to reveal the current state (`show`), and a page that has just
 * connected asks for it unrevealed (`sync`), since the daemon keeps no update state to replay.
 */

import {
    MAX_UPDATE_NOTES_LENGTH,
    WS_UPDATE_STATE_MESSAGE,
    normalizeUpdateView,
    updateFailureTitle,
    updateSeq,
    type UpdateUserAction,
    type UpdateView
} from '@kelpi/protocol';

/** What the sheet draws. */
export interface UpdateSheetState {
    readonly view: UpdateView;
    /** The daemon's rendering of `view.notes`; absent when it sent none. */
    readonly notesHTML?: string;
    readonly seq: number;
}

/** An `update-state` frame, decoded. */
export interface UpdateStateFrame extends UpdateSheetState {
    readonly reveal: boolean;
    /** The shell moved this state to a native dialog: close the sheet (one surface at a time). */
    readonly hide: boolean;
}

/**
 * Read an `update-state` frame meant for this window, or null for anything else. The view is
 * validated again here (`normalizeUpdateView`), a frame for another window is not ours, and HTML
 * notes far longer than any rendering of the capped markdown are dropped (the plain text is
 * shown instead).
 */
export function parseUpdateState(message: unknown, windowID: string): UpdateStateFrame | null {
    if (typeof message !== 'object' || message === null) return null;
    const record = message as Record<string, unknown>;
    if (record['type'] !== WS_UPDATE_STATE_MESSAGE || record['windowID'] !== windowID) return null;
    const seq = updateSeq(record['seq']);
    const view = normalizeUpdateView(record['view']);
    if (seq === undefined || view === null || typeof record['reveal'] !== 'boolean') return null;
    const html = record['notesHTML'];
    const notesHTML = typeof html === 'string' && html.length <= MAX_UPDATE_NOTES_LENGTH * 8 && view.notes !== undefined ? html : undefined;
    return { view, seq, reveal: record['reveal'], hide: record['hide'] === true, ...(notesHTML === undefined ? {} : { notesHTML }) };
}

/** The buttons that close the sheet on the page's side; the rest wait for the next state. */
export function closesSheet(action: UpdateUserAction): boolean {
    return action === 'later' || action === 'dismiss';
}

export interface UpdateSheetController {
    /** Offer every message the connection receives. */
    handleMessage(message: unknown): void;
    /**
     * A button: sends it to the shell with the `seq` of the view it was pressed on (the shell
     * ignores a press on a state it has moved on from), and closes the sheet for Later / dismiss.
     */
    act(action: UpdateUserAction): void;
    /**
     * The sheet has painted view `seq`. Only now is a revealed view acknowledged (`shown`): a frame
     * that arrived but never reached the screen must let the shell fall back to its native dialog.
     */
    rendered(seq: number): void;
    /** What the sheet should draw, or null when it is closed. */
    readonly current: UpdateSheetState | null;
    /** The flow's latest view, sheet open or not (the title bar's pill), or null before any frame. */
    readonly view: UpdateView | null;
    /** The pill was clicked: ask the shell to reveal the current state. */
    show(): void;
    /** This page's connection is up: ask the shell for the current state, unrevealed. */
    sync(): void;
}

export interface UpdateSheetOptions {
    readonly windowID: string;
    /** Send `update-action` with the `seq` it answers (the pressed view, or the view a `shown` acknowledges). */
    readonly send: (action: UpdateUserAction, seq: number | undefined) => void;
    /** The sheet opened, closed or changed; `App.tsx` re-renders. */
    readonly onChange: (state: UpdateSheetState | null) => void;
    /** A frame arrived: the flow's latest view, for the title bar's pill. */
    readonly onView?: ((view: UpdateView) => void) | undefined;
}

export function createUpdateSheetController(options: UpdateSheetOptions): UpdateSheetController {
    let latest: UpdateSheetState | null = null;
    let open = false;
    /** The revealed view waiting to be painted before it is acknowledged. */
    let pendingAck: number | null = null;
    const publish = (): void => options.onChange(open ? latest : null);
    return {
        handleMessage(message: unknown): void {
            const frame = parseUpdateState(message, options.windowID);
            if (frame === null) return;
            // Frames arrive in order on one connection, so the latest is the flow's state.
            const { reveal, hide, ...state } = frame;
            latest = state;
            options.onView?.(state.view);
            if (hide || state.view.phase === 'idle') {
                open = false;
                pendingAck = null;
            } else if (reveal) {
                open = true;
                pendingAck = state.seq;
            }
            publish();
        },
        act(action: UpdateUserAction): void {
            options.send(action, latest?.seq);
            if (closesSheet(action)) {
                open = false;
                pendingAck = null;
                publish();
            }
        },
        rendered(seq: number): void {
            if (!open || pendingAck === null || seq < pendingAck) return;
            const acknowledged = pendingAck;
            pendingAck = null;
            options.send('shown', acknowledged);
        },
        show(): void {
            options.send('show', latest?.seq);
        },
        sync(): void {
            options.send('sync', undefined);
        },
        get current(): UpdateSheetState | null {
            return open ? latest : null;
        },
        get view(): UpdateView | null {
            return latest?.view ?? null;
        }
    };
}

// ── the title bar's pill ────────────────────────────────────────────────────────────

/** How loudly the pill speaks: an offer or a download, an update waiting on a restart, a failure. */
export type UpdateBadgeTone = 'offer' | 'ready' | 'warning';

export type UpdateBadgeIcon = 'arrow-up' | 'progress' | 'restart' | 'warning';

export interface UpdateBadge {
    readonly label: string;
    /** The tooltip and accessible name: what the state is and what a click does. */
    readonly title: string;
    readonly tone: UpdateBadgeTone;
    readonly icon: UpdateBadgeIcon;
}

/**
 * What the title bar's pill says for a view, or null when there is nothing to say. Only states
 * about an update the user has not got yet show one: an offer (kept after Later), a download, a
 * downloaded update waiting on a restart (kept after Later, as the menu's row is), and a download
 * or install that did not finish. A check in progress, "up to date" and a failed CHECK are answers
 * to a question the user asked, so they belong to the sheet alone.
 */
export function updateBadge(view: UpdateView | null): UpdateBadge | null {
    if (view === null) return null;
    const version = view.version ?? '';
    switch (view.phase) {
        case 'available':
            return view.location?.blocked === true
                ? {
                      label: `Kelpi ${version} available`,
                      title: `Kelpi ${version} is available, but cannot be installed from where Kelpi is running. Click to see why.`,
                      tone: 'offer',
                      icon: 'arrow-up'
                  }
                : {
                      label: `Update to ${version}`,
                      title: `Kelpi ${version} is available. Click to see what is new and update.`,
                      tone: 'offer',
                      icon: 'arrow-up'
                  };
        case 'downloading':
            return {
                label: `Downloading ${version}…`,
                title: `Downloading Kelpi ${version}. Kelpi asks before it restarts.`,
                tone: 'offer',
                icon: 'progress'
            };
        case 'ready':
            return {
                label: 'Restart to update',
                title: `Kelpi ${version} is ready. Click to restart into it, or it installs the next time you quit.`,
                tone: 'ready',
                icon: 'restart'
            };
        case 'restarting':
            return { label: 'Restarting…', title: `Restarting into Kelpi ${version}.`, tone: 'ready', icon: 'restart' };
        case 'failed':
            if (view.retry !== 'download' && view.retry !== 'install') return null;
            return { label: 'Update did not finish', title: `${updateFailureTitle(view)}. Click for details.`, tone: 'warning', icon: 'warning' };
        case 'idle':
        case 'checking':
        case 'up-to-date':
        case 'unsupported':
            return null;
    }
}
