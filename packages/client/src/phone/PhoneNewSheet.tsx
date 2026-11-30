/**
 * New, for now: today's two creation flows behind the bottom bar's New circle, as one actions
 * sheet. A new workspace (the New workspace sheet), or a new pane of any kind the old picker's New
 * pane grid offered (a terminal, Claude, Codex, a web page, a scratchpad, a diff, a plugin's view) in
 * the workspace the phone was last in.
 *
 * A stopgap with a short life: task B4 replaces it with the design's New sheet ("What do you want
 * to do?": an agent with a prompt, in a fresh worktree; DESIGN.md §3.7). The shell opens it from
 * one callback (`openNew` in `PhoneShell.tsx`), so B4 swaps what that opens and deletes this file.
 */

import type { ReactElement } from 'react';

import { usePlugins } from '../plugins/client';
import type { KelpiRuntime } from '../state';
import type { PhoneGlyphName } from './glyphs';
import { PHONE_NEW_PANE_OPTIONS, type PhoneNewPaneKind } from './new-pane';
import { PhoneMenuSheet, type PhoneMenuItem } from './PhoneMenuSheet';

export interface PhoneNewSheetProps {
    readonly open: boolean;
    readonly onClose: () => void;
    /** The workspace a new pane would open in, and its host's runtime; null offers workspaces only. */
    readonly workspaceName: string | null;
    readonly runtime: KelpiRuntime | null;
    /** Only the agents (the switcher's + Agent): no workspace row, no other kinds. */
    readonly agentsOnly?: boolean;
    readonly onNewWorkspace: () => void;
    readonly onNewPane: (kind: PhoneNewPaneKind) => void;
    readonly onPluginView: (pluginID: string, viewID: string) => void;
}

const GLYPH: Readonly<Record<PhoneNewPaneKind, PhoneGlyphName>> = {
    terminal: 'terminal',
    claude: 'agent',
    codex: 'agent',
    web: 'globe',
    scratchpad: 'note',
    diff: 'diff'
};

function items(props: PhoneNewSheetProps, plugins: readonly PhoneMenuItem[]): readonly PhoneMenuItem[] {
    const where = props.workspaceName === null ? undefined : `In ${props.workspaceName}`;
    const panes: PhoneMenuItem[] =
        props.workspaceName === null
            ? []
            : PHONE_NEW_PANE_OPTIONS.filter((option) => props.agentsOnly !== true || option.kind === 'claude' || option.kind === 'codex').map((option) => ({
                  id: `pane-${option.kind}`,
                  label: option.kind === 'claude' ? 'Claude Code' : option.label,
                  glyph: GLYPH[option.kind],
                  detail: where,
                  onSelect: () => props.onNewPane(option.kind)
              }));
    if (props.agentsOnly === true) return panes;
    return [
        { id: 'workspace', label: 'New workspace', glyph: 'folder', detail: 'With its first pane, in a group or a repository', opensSheet: true, onSelect: props.onNewWorkspace },
        ...panes,
        ...plugins
    ];
}

function WithPlugins(props: PhoneNewSheetProps & { readonly runtime: KelpiRuntime }): ReactElement | null {
    const { plugins } = usePlugins(props.runtime);
    const views: PhoneMenuItem[] = plugins
        .filter((plugin) => plugin.enabled && plugin.status !== 'failed')
        .flatMap((plugin) =>
            plugin.manifest.contributes.views
                .filter((view) => view.placements.includes('pane'))
                .map((view) => ({
                    id: `plugin-${plugin.manifest.id}-${view.id}`,
                    label: view.title,
                    glyph: 'plugin' as const,
                    detail: props.workspaceName === null ? undefined : `In ${props.workspaceName}`,
                    onSelect: () => props.onPluginView(plugin.manifest.id, view.id)
                }))
        );
    return <Sheet {...props} plugins={views} />;
}

function Sheet(props: PhoneNewSheetProps & { readonly plugins: readonly PhoneMenuItem[] }): ReactElement | null {
    return (
        <PhoneMenuSheet
            open={props.open}
            testID={props.agentsOnly === true ? 'phone-new-agent' : 'phone-new-sheet'}
            title={props.agentsOnly === true ? 'New agent' : 'Start something new'}
            subtitle={props.workspaceName ?? undefined}
            glyph={props.agentsOnly === true ? 'agent' : 'plus'}
            items={items(props, props.plugins)}
            onClose={props.onClose}
        />
    );
}

export function PhoneNewSheet(props: PhoneNewSheetProps): ReactElement | null {
    if (!props.open) return null;
    if (props.runtime === null || props.workspaceName === null || props.agentsOnly === true) return <Sheet {...props} plugins={[]} />;
    return <WithPlugins {...props} runtime={props.runtime} />;
}
