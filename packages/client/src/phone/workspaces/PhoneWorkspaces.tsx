/**
 * Workspaces: the desktop sidebar, stacked for a phone (DESIGN.md §3.3, prototype `HomeMore`).
 *
 * One section per host, in host order: its reachability dot, its name and its workspace count,
 * or, for a host that dropped, "offline since 14:02" with Retry and its rows dimmed as they were at
 * that moment (the fleet keeps the host's last mirror; nothing on it is counted as waiting, because
 * it is not known to be). Under it the host's sidebar entries in the daemon's own order: groups as
 * blocks that fold, with what their workspaces are doing summed in the header, and the top-level
 * workspaces together in a block of their own.
 *
 * A group's fold is remembered on this phone (`folds.ts`): folding a group here must not fold the
 * desktop's sidebar. The list itself is `PhoneWorkspaceList.tsx`, the one the session's switcher
 * draws too (device round 1), so the two can never disagree.
 *
 * A workspace is one row: its avatar, its name, then "branch · 3 tabs · Claude", and on the right
 * what it is doing as a dot and a word ("needs you", "your turn", "working"), or, idle, how long
 * ago anything in it moved. Tapping a row opens the session on the workspace's focused pane. A long
 * press (or a right-click) opens the workspace's actions: Open, New agent here, Rename, and Mute or Unmute when the
 * host's runtime has those verbs. The header's button opens Settings.
 */

import { useMemo, useState, type ReactElement } from 'react';

import type { StorageLike } from '../../app/config';
import type { ChromeBucket } from '../../chrome/theme';
import { useWaitClock, type PhoneAttention } from '../attention';
import type { PhoneHostReading } from '../fleet';
import { PhoneGlyph } from '../glyphs';
import { IconButton } from '../kit';
import { PhoneMenuSheet, type PhoneMenuItem } from '../PhoneMenuSheet';
import { PhonePromptSheet } from '../PhonePromptSheet';
import { PhoneRootScreen } from '../PhoneRootScreen';
import { workspaceDetail } from './describe';
import { useGroupFolds } from './folds';
import { PhoneWorkspaceList, type PhoneWorkspaceTarget } from './PhoneWorkspaceList';

/** The sheets this root opens, by the names they have in the shell's stack (`nav.ts`). */
export const WORKSPACE_ACTIONS_SHEET = 'workspace-actions';
export const WORKSPACE_RENAME_SHEET = 'workspace-rename';

export interface PhoneWorkspacesProps {
    readonly fleet: readonly PhoneHostReading[];
    readonly attention: PhoneAttention;
    readonly bucket: ChromeBucket;
    /** Open the session on a workspace's focused pane, on any host. */
    readonly onOpenWorkspace: (hostKey: string, workspaceID: string) => void;
    readonly onSettings: () => void;
    readonly onRetryHost: (hostKey: string) => void;
    /** A host with no workspaces offers to make one there. */
    readonly onNewWorkspace: (hostKey: string) => void;
    /**
     * The long press's "New agent here": New on Agent, set to start in this workspace (the shell's
     * `openCreate`, as the switcher's + Agent does). Offered for a host the phone can reach.
     */
    readonly onNewAgent?: ((hostKey: string, workspaceID: string) => void) | undefined;
    /**
     * The sheet on top of the shell's stack, and the verbs that open and close one, so this root's
     * sheets are history entries like every other (Back closes them). Without them (a test rendering
     * the root alone) the root keeps its sheet in its own state.
     */
    readonly sheet?: string | null | undefined;
    readonly onOpenSheet?: ((sheet: string) => void) | undefined;
    readonly onCloseSheet?: (() => void) | undefined;
    /** Where the group folds are remembered; the page's `localStorage` by default. */
    readonly storage?: StorageLike | null | undefined;
}

type ActionTarget = PhoneWorkspaceTarget;

export function PhoneWorkspaces(props: PhoneWorkspacesProps): ReactElement {
    const now = useWaitClock();
    const folds = useGroupFolds(props.storage);
    // The sheet: the shell's stack when it is handed one, else this root's own state.
    const [ownSheet, setOwnSheet] = useState<string | null>(null);
    const sheet = props.onOpenSheet === undefined ? ownSheet : (props.sheet ?? null);
    const openSheet = props.onOpenSheet ?? setOwnSheet;
    const closeSheet = props.onCloseSheet ?? ((): void => setOwnSheet(null));
    const [target, setTarget] = useState<ActionTarget | null>(null);

    const reading = target === null ? undefined : props.fleet.find((entry) => entry.host.key === target.hostKey);
    const workspace = target === null ? undefined : reading?.workspaces.find((entry) => entry.id === target.workspaceID);
    const commands = reading?.host.runtime.commands;
    const items = useMemo<readonly PhoneMenuItem[]>(() => {
        if (target === null || workspace === undefined) return [];
        const list: PhoneMenuItem[] = [{ id: 'open', label: 'Open', glyph: 'chevron-right', onSelect: () => props.onOpenWorkspace(target.hostKey, target.workspaceID) }];
        const newAgent = props.onNewAgent;
        if (newAgent !== undefined && reading?.connection === 'connected') {
            // New takes this sheet's place, so Back from it goes to the list, not to these actions.
            list.push({ id: 'new-agent', label: 'New agent here', glyph: 'agent', opensSheet: true, onSelect: () => newAgent(target.hostKey, target.workspaceID) });
        }
        if (typeof commands?.renameWorkspace === 'function') {
            list.push({ id: 'rename', label: 'Rename', glyph: 'pencil', opensSheet: true, onSelect: () => openSheet(WORKSPACE_RENAME_SHEET) });
        }
        if (typeof commands?.setWorkspaceMuted === 'function') {
            const muted = workspace.muted;
            list.push({
                id: 'mute',
                label: muted ? 'Unmute' : 'Mute',
                glyph: muted ? 'bell' : 'bell-off',
                detail: muted ? 'Its agents can ask for you again' : 'Its agents stop asking for you, everywhere',
                onSelect: () => {
                    void commands.setWorkspaceMuted({ workspace: workspace.id, muted: !muted }).catch(() => undefined);
                }
            });
        }
        return list;
        // `openSheet` and the open callback are the shell's stable verbs.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [target, workspace, commands, reading?.connection]);

    return (
        <PhoneRootScreen
            testID="phone-workspaces"
            title="Workspaces"
            action={
                <IconButton testID="phone-workspaces-settings" label="Settings and hosts" onClick={props.onSettings}>
                    <PhoneGlyph name="sliders" size={22} weight={1.8} />
                </IconButton>
            }
        >
            {/* The one grouped list, shared with the session's switcher (device round 1). */}
            <PhoneWorkspaceList
                fleet={props.fleet}
                attention={props.attention}
                bucket={props.bucket}
                now={now}
                folds={folds}
                surface="phone-workspaces"
                hostHeaders="always"
                onOpenWorkspace={props.onOpenWorkspace}
                onRetryHost={props.onRetryHost}
                onNewWorkspace={props.onNewWorkspace}
                onActions={(next) => {
                    setTarget(next);
                    openSheet(WORKSPACE_ACTIONS_SHEET);
                }}
            />
            <PhoneMenuSheet
                open={sheet === WORKSPACE_ACTIONS_SHEET && workspace !== undefined}
                testID="phone-workspace-actions"
                title={workspace?.name ?? 'Workspace'}
                subtitle={[workspace === undefined ? null : workspaceDetail(workspace), props.fleet.length > 1 ? (reading?.host.name ?? null) : null].filter((part) => part !== null && part.length > 0).join(' · ')}
                glyph="folder"
                items={items}
                onClose={closeSheet}
            />
            <PhonePromptSheet
                open={sheet === WORKSPACE_RENAME_SHEET && workspace !== undefined}
                title="Rename workspace"
                initial={workspace?.name ?? ''}
                placeholder="workspace name"
                onSubmit={(name) => {
                    if (workspace === undefined || typeof commands?.renameWorkspace !== 'function') return;
                    void commands.renameWorkspace({ workspaceID: workspace.id, name }).catch(() => undefined);
                }}
                onClose={closeSheet}
            />
        </PhoneRootScreen>
    );
}
