/**
 * New (DESIGN.md §3.7, prototype Create.dc.html): "What do you want to do?", then Agent (the
 * default), Terminal or Workspace.
 *
 *   Agent      a prompt, then where and with what (`AgentPanel.tsx`; closes #454)
 *   Terminal   a terminal in the workspace on screen or a chosen one (`TerminalPanel.tsx`)
 *   Workspace  today's New workspace flow, re-skinned (`WorkspacePanel.tsx`)
 *
 * The bottom bar's New, the switcher's + Agent (on Agent, in this workspace), Search's actions and
 * a host's own New workspace all open this one sheet, each with its own intent
 * (`create-model.ts` `PhoneCreateIntent`). It is mounted only while open, so every opening starts
 * from the defaults, apart from the prompt being written, which is kept on the phone
 * (`create-memory.ts`).
 *
 * **The keyboard.** The kind's field (the prompt, the workspace's name) is focused in the commit
 * the opening tap made (the shell opens this with `flushSync`; the focus is a layout effect of
 * this component, the parent of the kit's sheet, so it runs after the sheet's own focus), because
 * iOS raises the keyboard only for a focus inside the user's gesture. The chips and Start sit
 * right above the keyboard: the sheet's footer is a spacer as tall as the part of the keyboard
 * that covers the panel (`keyboard-room.ts`). Those two openings are the only focus this sheet
 * moves on its own: a chip inside a kind opens a picker or an editor to be read, and never puts the
 * caret in a field (device round 3: the Where editor's name field used to take it, and the
 * keyboard it raised covered the editor and the chips the person had tapped to see).
 */

import { useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';

import type { StorageLike } from '../../app/config';
import type { FormFactorWindow } from '../../chrome/form-factor';
import type { ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import type { KelpiStoreApi } from '../../state';
import { Chip, Sheet } from '../kit';
import type { PhoneHostModel, PhoneWorkspaceSelection } from '../model';
import type { PhoneNewPaneKind } from '../new-pane';
import { useKeyboardInset, useSafeAreaBottomPx } from '../search/keyboard-room';
import { AgentPanel } from './AgentPanel';
import type { PhoneCreateIntent, PhoneCreateKind } from './create-model';
import { TerminalPanel } from './TerminalPanel';
import { WorkspacePanel } from './WorkspacePanel';

export interface PhoneCreateSheetProps {
    readonly intent: PhoneCreateIntent;
    /** Every host the phone knows, the origin first. */
    readonly hosts: readonly PhoneHostModel[];
    /** The workspace the phone was last in (the one on screen in a session). */
    readonly selection: PhoneWorkspaceSelection | null;
    /** Opened over a session: "this workspace" is offered, and the Terminal's other kinds. */
    readonly inSession: boolean;
    /** §SET-011, for the Workspace kind. */
    readonly inheritGroup: boolean;
    /** The origin's store: the toasts the phone draws, an undelivered prompt's among them. */
    readonly originStore: KelpiStoreApi;
    /** Where the sheet's memory lives (the shell's host storage). */
    readonly storage?: StorageLike | null | undefined;
    readonly formFactorWindow?: FormFactorWindow | undefined;
    /** The page's light or dark: the pickers' marks (a group's colour, a workspace's avatar). */
    readonly bucket?: ChromeBucket | undefined;
    /** Show a workspace's session (a new worktree, a terminal elsewhere). */
    readonly onOpenWorkspace: (hostKey: string, workspaceID: string) => void;
    /** Show one pane's session (an agent's new tab). */
    readonly onOpenPane: (hostKey: string, workspaceID: string, paneID: string) => void;
    /** A pane of another kind in the session's workspace (the shell's own verb). */
    readonly onNewPane: (kind: PhoneNewPaneKind) => void;
    readonly onPluginView: (pluginID: string, viewID: string) => void;
    readonly onProblem: (title: string, body: string) => void;
    readonly onClose: () => void;
}

const KINDS: readonly { readonly kind: PhoneCreateKind; readonly label: string }[] = [
    { kind: 'agent', label: 'Agent' },
    { kind: 'terminal', label: 'Terminal' },
    { kind: 'workspace', label: 'Workspace' }
];

export function PhoneCreateSheet(props: PhoneCreateSheetProps): ReactElement {
    const [kind, setKind] = useState<PhoneCreateKind>(props.intent.kind);
    const promptRef = useRef<HTMLTextAreaElement | null>(null);
    const nameRef = useRef<HTMLInputElement | null>(null);

    const focusKind = (next: PhoneCreateKind): void => {
        if (next === 'agent') promptRef.current?.focus();
        else if (next === 'workspace') nameRef.current?.focus();
    };
    // Runs after the kit sheet's own focus (a child's layout effects run first): the kind's field
    // takes the caret in the commit the opening tap made.
    useLayoutEffect(() => {
        focusKind(props.intent.kind);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening
    }, []);

    const chooseKind = (next: PhoneCreateKind): void => {
        if (next === kind) return;
        // Rendered now, inside the tap, so the new kind's field can take the caret (and the keyboard).
        flushSync(() => setKind(next));
        focusKind(next);
    };

    const inset = useKeyboardInset(props.formFactorWindow);
    const safeBottom = useSafeAreaBottomPx();
    const spacer = Math.max(0, inset - safeBottom);

    const workspaceHost =
        props.hosts.find((host) => host.key === props.intent.hostKey) ?? props.hosts.find((host) => host.key === props.selection?.host) ?? props.hosts[0];

    return (
        <Sheet
            open
            label="Start something new"
            testID="phone-create-sheet"
            detent="large"
            closeControl={false}
            onClose={props.onClose}
            header={
                <div className="flex min-w-0 items-center gap-2">
                    <h2 className="m-0 min-w-0 flex-1 truncate text-[18px] font-bold" style={{ color: tokens.textPrimary }}>
                        What do you want to do?
                    </h2>
                    <button type="button" data-testid="phone-create-cancel" className="flex h-[44px] shrink-0 items-center px-[10px] text-[16px]" style={{ color: tokens.accent }} onClick={props.onClose}>
                        Cancel
                    </button>
                </div>
            }
            footer={<div aria-hidden data-testid="phone-create-keyboard-room" className="shrink-0" style={{ height: spacer }} />}
        >
            <div className="flex min-h-0 flex-1 flex-col" data-phone-create-kind={kind}>
                <div role="group" aria-label="Kind" className="flex shrink-0 gap-2 px-4 pt-[6px] pb-3">
                    {KINDS.map((entry) => (
                        <Chip key={entry.kind} testID={`phone-create-kind-${entry.kind}`} selected={kind === entry.kind} onClick={() => chooseKind(entry.kind)}>
                            {entry.label}
                        </Chip>
                    ))}
                </div>
                {kind === 'agent' ? (
                    <AgentPanel
                        intent={props.intent}
                        hosts={props.hosts}
                        selection={props.selection}
                        inSession={props.inSession}
                        originStore={props.originStore}
                        storage={props.storage}
                        promptRef={promptRef}
                        bucket={props.bucket}
                        onOpenWorkspace={props.onOpenWorkspace}
                        onOpenPane={props.onOpenPane}
                        onClose={props.onClose}
                    />
                ) : kind === 'terminal' ? (
                    <TerminalPanel
                        intent={props.intent}
                        hosts={props.hosts}
                        selection={props.selection}
                        inSession={props.inSession}
                        bucket={props.bucket}
                        onOpenWorkspace={props.onOpenWorkspace}
                        onNewPane={props.onNewPane}
                        onPluginView={props.onPluginView}
                        onProblem={props.onProblem}
                        onClose={props.onClose}
                    />
                ) : workspaceHost === undefined ? null : (
                    <WorkspacePanel
                        host={workspaceHost}
                        showHostName={props.hosts.length > 1}
                        selection={props.selection}
                        inheritGroup={props.inheritGroup}
                        nameRef={nameRef}
                        storage={props.storage}
                        bucket={props.bucket}
                        onCreated={(workspaceID) => props.onOpenWorkspace(workspaceHost.key, workspaceID)}
                        onClose={props.onClose}
                    />
                )}
            </div>
        </Sheet>
    );
}
