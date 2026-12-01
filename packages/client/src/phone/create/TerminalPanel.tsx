/**
 * The New sheet's Terminal: a new terminal in the workspace on screen, or in one the person picks,
 * on any host (DESIGN.md §3.7: "today's flows, re-skinned"). It opens with `new-pane.ts` like the
 * switcher's + Terminal, and the session it lands in is pushed.
 *
 * The other kinds the stopgap sheet offered (a web page, a scratchpad, a diff, a plugin's pane
 * view) stay here, as chips under it, for the workspace on screen: a web page splits off the pane
 * on screen and a diff compares the folder it is in, so they need that pane.
 */

import { useMemo, useState, type ReactElement } from 'react';
import { useStore } from 'zustand';

import { sidebarWorkspaceOrder } from '@kelpi/daemon/store';

import type { ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import { usePlugins } from '../../plugins/client';
import { selectGroupForWorkspace, type KelpiRuntime } from '../../state';
import { PhoneGlyph, type PhoneGlyphName } from '../glyphs';
import { Chip } from '../kit';
import type { PhoneHostModel, PhoneWorkspaceSelection } from '../model';
import { PHONE_NEW_PANE_OPTIONS, openPhonePane, type PhoneNewPaneKind } from '../new-pane';
import { phoneStyle } from '../style';
import { defaultCreateHost, type PhoneCreateIntent } from './create-model';
import { SelectChip, StartButton } from './parts';
import { hostPickerOptions, workspacePickerOption } from './picker-options';

export interface TerminalPanelProps {
    readonly intent: PhoneCreateIntent;
    readonly hosts: readonly PhoneHostModel[];
    readonly selection: PhoneWorkspaceSelection | null;
    readonly inSession: boolean;
    readonly onOpenWorkspace: (hostKey: string, workspaceID: string) => void;
    /** A pane of another kind in the session's workspace (the shell's own `newPane`). */
    readonly onNewPane: (kind: PhoneNewPaneKind) => void;
    readonly onPluginView: (pluginID: string, viewID: string) => void;
    readonly onProblem: (title: string, body: string) => void;
    readonly onClose: () => void;
    /** The page's light or dark, for the workspaces' avatars in the picker. */
    readonly bucket?: ChromeBucket | undefined;
}

const GLYPH: Readonly<Record<PhoneNewPaneKind, PhoneGlyphName>> = {
    terminal: 'terminal',
    claude: 'agent',
    codex: 'agent',
    web: 'globe',
    scratchpad: 'note',
    diff: 'diff'
};

/** The kinds offered beside a terminal: the agents have their own kind, and a terminal is the button. */
const OTHER_KINDS = PHONE_NEW_PANE_OPTIONS.filter((option) => option.kind === 'web' || option.kind === 'scratchpad' || option.kind === 'diff');

function PluginChips(props: { readonly runtime: KelpiRuntime; readonly onPluginView: (pluginID: string, viewID: string) => void }): ReactElement | null {
    const { plugins } = usePlugins(props.runtime);
    const views = plugins
        .filter((plugin) => plugin.enabled && plugin.status !== 'failed')
        .flatMap((plugin) => plugin.manifest.contributes.views.filter((view) => view.placements.includes('pane')).map((view) => ({ plugin: plugin.manifest.id, view })));
    if (views.length === 0) return null;
    return (
        <>
            {views.map(({ plugin, view }) => (
                <Chip key={`${plugin}/${view.id}`} testID={`phone-create-plugin-${plugin}-${view.id}`} leading={<PhoneGlyph name="plugin" size={15} />} onClick={() => props.onPluginView(plugin, view.id)}>
                    {view.title}
                </Chip>
            ))}
        </>
    );
}

export function TerminalPanel(props: TerminalPanelProps): ReactElement {
    const { hosts, selection } = props;
    const hostKeys = useMemo(() => hosts.map((host) => host.key), [hosts]);
    const [hostKey, setHostKey] = useState(() => defaultCreateHost({ intent: props.intent, hostKeys, selection, inSession: props.inSession, memory: { host: null } }));
    const host = hosts.find((candidate) => candidate.key === hostKey) ?? hosts[0];
    if (host === undefined) throw new Error('the New sheet needs a host');
    const daemonState = useStore(host.runtime.store, (state) => state.daemon.state);
    const workspaces = useMemo(() => {
        const byID = new Map(daemonState.workspaces.map((workspace) => [workspace.id, workspace]));
        return sidebarWorkspaceOrder(daemonState)
            .map((id) => byID.get(id))
            .filter((workspace): workspace is NonNullable<typeof workspace> => workspace !== undefined);
    }, [daemonState]);
    const [workspaceChoice, setWorkspaceChoice] = useState<string | null>(null);
    const lastHere = selection !== null && selection.host === host.key ? selection.workspaceID : null;
    const workspaceID =
        (workspaceChoice !== null && workspaces.some((workspace) => workspace.id === workspaceChoice) ? workspaceChoice : null) ??
        (lastHere !== null && workspaces.some((workspace) => workspace.id === lastHere) ? lastHere : null) ??
        workspaces[0]?.id ??
        null;
    const workspace = workspaces.find((candidate) => candidate.id === workspaceID) ?? null;
    // The session's own workspace: the one the other kinds open in.
    const onScreen = props.inSession && selection !== null && selection.host === host.key && selection.workspaceID === workspaceID;

    const open = (): void => {
        if (workspace === null) return;
        // The shell's own + Terminal, which closes the sheet and pushes the session itself.
        if (onScreen) {
            props.onNewPane('terminal');
            return;
        }
        // Showing the workspace gives the sheet's place to its session (`nav.ts`), so nothing is left to close.
        props.onOpenWorkspace(host.key, workspace.id);
        props.onClose();
        void openPhonePane({ runtime: host.runtime, workspaceID: workspace.id, anchorPaneID: null, repoPath: null }, 'terminal').then((problem) => {
            if (problem !== null) props.onProblem('Could not open the terminal', problem);
        });
    };

    return (
        <div data-testid="phone-create-terminal" className="flex min-h-0 flex-1 flex-col">
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-4 pb-3">
                <p className="m-0 text-[15px] leading-snug" style={{ color: tokens.textSecondary }}>
                    {workspace === null ? 'This host has no workspace to open a terminal in.' : `A new terminal in ${workspace.name}${hosts.length > 1 ? `, on ${host.name}` : ''}.`}
                </p>
                <div className="flex flex-wrap gap-2">
                    <SelectChip
                        testID="phone-create-terminal-host"
                        label="on"
                        display={host.name}
                        ariaLabel="Host"
                        value={host.key}
                        options={hostPickerOptions(hosts)}
                        onChange={(value) => {
                            setHostKey(value);
                            setWorkspaceChoice(null);
                        }}
                    />
                    <SelectChip
                        testID="phone-create-terminal-workspace"
                        label="in"
                        display={workspace?.name ?? 'no workspace'}
                        ariaLabel="Workspace"
                        value={workspace?.id ?? ''}
                        disabled={workspaces.length === 0}
                        options={workspaces.map((candidate) =>
                            workspacePickerOption(candidate, {
                                value: candidate.id,
                                group: selectGroupForWorkspace(host.runtime.store.getState(), candidate.id)?.name ?? null,
                                bucket: props.bucket ?? 'dark'
                            })
                        )}
                        onChange={setWorkspaceChoice}
                    />
                </div>
                {onScreen && workspace !== null ? (
                    <div className="flex flex-col gap-2 border-t pt-3" style={{ borderColor: phoneStyle.cardBorder }}>
                        <span className="text-[12.5px] font-bold tracking-[0.06em] uppercase" style={{ color: tokens.textTertiary }}>
                            {`Or in ${workspace.name}`}
                        </span>
                        <div className="flex flex-wrap gap-2">
                            {OTHER_KINDS.map((option) => (
                                <Chip
                                    key={option.kind}
                                    testID={`phone-create-pane-${option.kind}`}
                                    leading={<PhoneGlyph name={GLYPH[option.kind]} size={15} />}
                                    onClick={() => {
                                        props.onNewPane(option.kind);
                                    }}
                                >
                                    {option.label}
                                </Chip>
                            ))}
                            <PluginChips runtime={host.runtime} onPluginView={props.onPluginView} />
                        </div>
                    </div>
                ) : null}
            </div>
            <div className="flex shrink-0 items-center justify-end border-t px-4 pt-[10px] pb-[10px]" style={{ borderColor: phoneStyle.cardBorder }}>
                <StartButton testID="phone-create-open-terminal" label="Open terminal" disabled={workspace === null} busy={false} onClick={open} />
            </div>
        </div>
    );
}
