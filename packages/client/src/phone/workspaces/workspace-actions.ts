/**
 * A workspace's actions, as rows: the ONE builder behind the sheet a row's long press opens on
 * Workspaces (`PhoneWorkspaces.tsx`) and the card the session pill's long press opens over the
 * toolbar (`session/PhoneWorkspaceCard.tsx`), so the two always offer the same verbs, in the same
 * order, under the same rules.
 *
 *   Open            the list only: from inside the workspace there is nowhere to open
 *   New agent here  New on Agent, set to start in this workspace; while the host answers
 *   Rename          when the host's runtime has `renameWorkspace`
 *   Mute / Unmute   when it has `setWorkspaceMuted`
 *   Delete          when it has `deleteWorkspace`: the destructive row, red at the foot, which
 *                   opens the confirmation in this sheet's place. On a host's last workspace (and
 *                   on a host the phone cannot reach) it is drawn disabled and says why
 *
 * Every verb goes over the workspace's OWN host runtime (`reading.host.runtime.commands`).
 */

import type { WorkspaceState } from '@kelpi/daemon/store';

import type { PhoneHostReading } from '../fleet';
import type { PhoneMenuItem } from '../PhoneMenuSheet';
import { workspaceDeleteAvailability } from './delete-workspace';

export interface WorkspaceActionsInput {
    readonly reading: PhoneHostReading;
    readonly workspace: WorkspaceState;
    /** Open the workspace (the list's first row); left out from inside it. */
    readonly onOpen?: (() => void) | undefined;
    /** New on Agent in this workspace; opens a sheet of its own. */
    readonly onNewAgent?: (() => void) | undefined;
    /** Open the rename prompt; it takes this sheet's place. */
    readonly onRename?: (() => void) | undefined;
    /** Open the delete confirmation; it takes this sheet's place. */
    readonly onDelete?: (() => void) | undefined;
}

export function workspaceActionItems(input: WorkspaceActionsInput): readonly PhoneMenuItem[] {
    const { reading, workspace } = input;
    const commands = (reading.host.runtime as { readonly commands?: Partial<PhoneHostReading['host']['runtime']['commands']> }).commands;
    const items: PhoneMenuItem[] = [];
    const open = input.onOpen;
    if (open !== undefined) items.push({ id: 'open', label: 'Open', glyph: 'chevron-right', onSelect: open });
    const newAgent = input.onNewAgent;
    if (newAgent !== undefined && reading.connection === 'connected') {
        // New takes this sheet's place, so Back from it goes to where the sheet was opened.
        items.push({ id: 'new-agent', label: 'New agent here', glyph: 'agent', opensSheet: true, onSelect: newAgent });
    }
    const rename = input.onRename;
    if (rename !== undefined && typeof commands?.renameWorkspace === 'function') {
        items.push({ id: 'rename', label: 'Rename', glyph: 'pencil', opensSheet: true, onSelect: rename });
    }
    const setMuted = commands?.setWorkspaceMuted;
    if (typeof setMuted === 'function') {
        const muted = workspace.muted;
        items.push({
            id: 'mute',
            label: muted ? 'Unmute' : 'Mute',
            glyph: muted ? 'bell' : 'bell-off',
            detail: muted ? 'Its agents can ask for you again' : 'Its agents stop asking for you, everywhere',
            onSelect: () => {
                void setMuted.call(commands, { workspace: workspace.id, muted: !muted }).catch(() => undefined);
            }
        });
    }
    const remove = input.onDelete;
    const availability = remove === undefined ? null : workspaceDeleteAvailability(reading);
    if (remove !== undefined && availability !== null) {
        items.push({
            id: 'delete',
            label: 'Delete workspace',
            glyph: 'trash',
            danger: true,
            disabled: availability.disabledReason !== null,
            detail: availability.disabledReason ?? undefined,
            opensSheet: true,
            onSelect: remove
        });
    }
    return items;
}
