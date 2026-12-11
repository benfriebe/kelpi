/**
 * The session's workspace as a list of panes, for the Panes popover (`PhonePanesPopover.tsx`), the
 * Panes button's count and dot (`PhoneSessionToolbar.tsx`) and the header's swipe between panes
 * (`PhoneSessionHeader.tsx`). One reading, so the three never disagree about what is there, in
 * what order, or what each pane is doing.
 *
 *   order    tabs in their order, each tab's panes in layout order (`workspaceTabViews`, the
 *            order `pane list` reports): the header's swipe walks it, and the popover draws one
 *            tab of it at a time
 *   kind     the attention model's kind for a pane it knows (`attention.ts`: the same reading the
 *            Inbox and Next use, which has already looked at the screen of every wait once), and
 *            the pane's own status otherwise (`kit/status.tsx` `paneStatusKind` with no screen:
 *            a wait is a question until its session names it). Nothing here reads a screen
 *   word     the workspace rows' short words (`workspaces/describe.ts`): "needs you", "error",
 *            "your turn", "working", and "idle 4m" from the pane's last activity
 *   elsewhere  the panes OTHER than the one on screen that need the person (`attention.needsYou`,
 *            what the Inbox lists and badges): the Panes button's dot and a tab pill's
 */

import type { WorkspaceState } from '@kelpi/daemon/store';

import type { WorkspaceTabView } from '../../chrome/workspace-tabs';
import type { PaneModel } from '../../grid';
import type { PhoneAttention } from '../attention';
import { paneStatusKind, type PhoneStatusKind } from '../kit';
import { kindWord, sinceWords } from '../workspaces/describe';

/** One pane of the workspace, with the tab that holds it. */
export interface PhoneWorkspacePane {
    readonly pane: PaneModel;
    readonly tab: WorkspaceTabView;
}

/** Every pane of the workspace, tab by tab in the tabs' order, each tab's in layout order. */
export function workspacePanesInOrder(workspace: WorkspaceState, tabs: readonly WorkspaceTabView[]): PhoneWorkspacePane[] {
    const byID = new Map(workspace.panes.map((pane) => [pane.id, pane]));
    const out: PhoneWorkspacePane[] = [];
    for (const tab of tabs) {
        for (const id of tab.paneIDs) {
            const pane = byID.get(id);
            if (pane !== undefined) out.push({ pane, tab });
        }
    }
    return out;
}

/** What a pane is doing: the attention model's kind where it has one, the pane's own status otherwise. */
export function workspacePaneKind(attention: PhoneAttention, hostKey: string, pane: PaneModel, muted: boolean): PhoneStatusKind {
    const key = `${hostKey}/${pane.id}`;
    const waiting = attention.waiting.find((item) => item.key === key);
    if (waiting !== undefined) return waiting.kind;
    if (attention.running.some((item) => item.key === key)) return 'working';
    return paneStatusKind(pane, undefined, muted);
}

/** When the pane last did anything (epoch ms), from the mirror's `lastActivityAt` (epoch seconds). */
function lastActive(pane: PaneModel): number | null {
    const at = (pane as { readonly lastActivityAt?: number }).lastActivityAt;
    return typeof at === 'number' && Number.isFinite(at) && at > 0 ? at * 1000 : null;
}

/** "needs you", "working", "your turn", "idle 4m": short enough for a tile in two columns. */
export function workspacePaneWord(kind: PhoneStatusKind, pane: PaneModel, now: number): string {
    if (kind !== 'idle') return kindWord(kind);
    const since = lastActive(pane);
    if (since === null) return 'idle';
    const ago = sinceWords(since, now);
    return ago === 'now' ? 'idle' : `idle ${ago}`;
}

/** The panes of this workspace, other than `shownPaneID`, that need the person (the Inbox's Needs you). */
export function needsYouElsewhere(attention: PhoneAttention, hostKey: string, workspaceID: string, shownPaneID: string | null): ReadonlySet<string> {
    const out = new Set<string>();
    for (const item of attention.needsYou) {
        if (item.hostKey === hostKey && item.workspaceID === workspaceID && item.paneID !== shownPaneID) out.add(item.paneID);
    }
    return out;
}
