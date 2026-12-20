import { TerminalFeaturePane } from '../features/TerminalFeaturePane';
import { BrowserFeaturePane } from '../features/BrowserFeaturePane';
import { PluginView } from '../plugins/PluginView';
import { DocumentPane, isDocumentPane } from '../features/DocumentPane';
import { ImagePane } from '../content/ImagePane';
/**
 * A REMOTE host's workspace on the phone.
 *
 * `layout` mode is `app/RemoteWorkspaceView.tsx` unchanged: the same `PaneGrid` the desktop's
 * multi-daemon groups draw, over that host's own mirror, PTY stream and commands. `pane` mode is
 * that view's one-pane half: the focused pane (echo-fast, then the daemon's) filling the box as a
 * terminal or document over the owning remote runtime. Browser controls use that same owner,
 * with native page availability shown explicitly. The remote daemon fans PTY bytes out by what this connection
 * reports, so the report names exactly the pane on screen.
 */

import { useEffect, useRef, type ReactElement } from 'react';
import { useStore } from 'zustand';

import { activeTabIDOf, layoutPaneOrder, type WorkspaceState } from '@kelpi/daemon/store';

import { RemoteWorkspaceView } from '../app/RemoteWorkspaceView';
import { remoteDefaultFontSize } from '../app/text-size';
import { tokens } from '../chrome/tokens';
import type { KelpiRuntime } from '../state';
import type { TerminalRendererFactory } from '../terminal';
import type { PhoneViewMode } from './view';
import { resolveShownPane } from './view';

export interface PhoneRemoteWorkspaceProps {
    readonly hostName: string;
    readonly runtime: KelpiRuntime;
    readonly workspaceID: string;
    readonly mode: PhoneViewMode;
    readonly createRenderer?: TerminalRendererFactory | undefined;
    /**
     * Phase 2 Chat (CHAT-VIEW.md C6): the session shows the pane's Chat over this box, so its
     * terminal is not mounted at all: no `attach-pane` on the paired host, no PTY stream, and no
     * claim on the pane's size until the person picks Terminal or raw keys.
     */
    readonly detached?: boolean | undefined;
}

/** The pane a remote workspace shows in `pane` mode: its focus, echo first. */
export function remoteShownPane(
    workspace: WorkspaceState,
    focusEcho: { readonly workspaceID: string; readonly paneID: string | null } | null
): string | null {
    const focused =
        focusEcho !== null && focusEcho.workspaceID === workspace.id ? focusEcho.paneID : workspace.focusedPaneID;
    return resolveShownPane(focused, layoutPaneOrder(workspace));
}

export function PhoneRemoteWorkspace(props: PhoneRemoteWorkspaceProps): ReactElement {
    const { runtime, workspaceID, mode } = props;
    const workspace = useStore(runtime.store, (state) =>
        state.daemon.state.workspaces.find((entry) => entry.id === workspaceID)
    );
    const focusEcho = useStore(runtime.store, (state) => state.ui.focusEcho);
    const connection = useStore(runtime.store, (state) => state.ui.connection);
    // #267: the pane's own size, else this daemon's, exactly as `RemoteWorkspaceView` draws it.
    const defaultFontSize = useStore(runtime.store, remoteDefaultFontSize);
    const shownPaneID = workspace === undefined || mode !== 'pane' ? null : remoteShownPane(workspace, focusEcho);

    // `layout` mode's activation is `RemoteWorkspaceView`'s own effect; `pane` mode reports the
    // one pane it shows, so the remote daemon streams that pane and not the five beside it.
    useEffect(() => {
        if (mode !== 'pane' || workspace === undefined) return;
        runtime.activateWorkspace(workspaceID, shownPaneID === null ? [] : [shownPaneID]);
    }, [runtime, workspaceID, mode, workspace !== undefined, shownPaneID]);
    // workspace-feature.md §12.6: where this client is follows the tab on screen, record-only
    // (`layout` mode's report is `RemoteWorkspaceView`'s).
    const focusKey = mode !== 'pane' || workspace === undefined ? null : `${workspaceID}#${activeTabIDOf(workspace)}`;
    const reportedFocus = useRef<string | null>(null);
    useEffect(() => {
        if (focusKey === null || reportedFocus.current === focusKey) return;
        reportedFocus.current = focusKey;
        const current = runtime.store.getState().daemon.state.workspaces.find((entry) => entry.id === workspaceID);
        if (current !== undefined) runtime.reportObservedFocus(workspaceID, current.focusedPaneID);
    }, [focusKey, runtime, workspaceID]);

    if (mode === 'layout') {
        return <RemoteWorkspaceView daemonName={props.hostName} runtime={runtime} workspaceID={workspaceID} />;
    }

    if (workspace === undefined) {
        return (
            <div
                className="flex h-full items-center justify-center px-4 text-center text-[13px]"
                data-testid="remote-workspace-missing"
                style={{ color: tokens.textTertiary }}
            >
                {connection === 'connected' ? `This workspace is gone on ${props.hostName}.` : `Connecting to ${props.hostName}…`}
            </div>
        );
    }

    const pane = shownPaneID === null ? undefined : workspace.panes.find((entry) => entry.id === shownPaneID);
    if (pane === undefined) {
        return (
            <div className="flex h-full items-center justify-center text-[13px]" data-testid="phone-remote-empty" style={{ color: tokens.textTertiary }}>
                No panes in this workspace.
            </div>
        );
    }

    return (
        <div
            data-testid={`pane-${pane.id}`}
            data-pane-id={pane.id}
            data-hidden="false"
            data-focused="true"
            data-zoomed="false"
            data-phone-remote-pane={props.hostName}
            className="flex h-full w-full flex-col overflow-hidden"
        >
            <div data-testid={`pane-body-${pane.id}`} className="relative min-h-0 flex-1">
                {pane.type === 'plugin' && pane.plugin ? <PluginView runtime={runtime} pluginID={pane.plugin.pluginID} viewID={pane.plugin.viewID} descriptor={pane.plugin} paneID={pane.id} workspaceID={workspaceID} visible /> : isDocumentPane(pane.type) && pane.externalEditorCommand == null ? <DocumentPane runtime={runtime} workspaceID={workspaceID} paneID={pane.id} kind={pane.type} editing={pane.isEditing} filePath={pane.filePath} wrap={pane.scratchpadWrap} phone focused visible onFocusRequest={id => runtime.focusPane(workspaceID, id)} /> : pane.type === 'web' ? <BrowserFeaturePane runtime={runtime} workspaceID={workspaceID} paneID={pane.id} focused visible embedded={false} onFocusRequest={id => runtime.focusPane(workspaceID, id)} /> : pane.type === 'image' ? <ImagePane runtime={runtime} paneID={pane.id} filePath={pane.filePath} phone focused visible onFocusRequest={id => runtime.focusPane(workspaceID, id)} /> : pane.type !== 'shell' && pane.externalEditorCommand == null ? (
                    <div
                        className="flex h-full items-center justify-center px-4 text-center text-[13px]"
                        data-testid={`remote-pane-placeholder-${pane.id}`}
                        style={{ color: tokens.textTertiary, background: tokens.surfaceBackground }}
                    >
                        {pane.type} panes are not supported on remote daemons yet - open them on the daemon's own machine.
                    </div>
                ) : props.detached === true ? (
                    <div className="h-full" data-testid={`remote-pane-detached-${pane.id}`} />
                ) : (
                    <TerminalFeaturePane
                        runtime={runtime}
                        workspaceID={workspaceID}
                        paneID={pane.id}
                        ptyApi={runtime.pty}
                        focused
                        visible
                        // #172/#170: this is a remote daemon's pane, so the pane answers the
                        // editing chords itself, exactly as `RemoteWorkspaceView` has it do in
                        // `layout` mode above. Every remote render site owes this.
                        editingShortcuts
                        fontSize={pane.terminalFontSize ?? defaultFontSize}
                        // #328: its links resolve on its own daemon (a ⌘-click from an iPad's
                        // keyboard; a phone has no hover and no plain-click link menu).
                        linkCommands={runtime.commands}
                        // The daemon cannot probe a document's external editor. Keep its taps local to the editor.
                        probeLinkURL={pane.type === 'shell' ? undefined : async () => null}
                        onFocusRequest={(id) => runtime.focusPane(workspaceID, id)}
                        createRenderer={props.createRenderer}
                    />
                )}
            </div>
        </div>
    );
}
