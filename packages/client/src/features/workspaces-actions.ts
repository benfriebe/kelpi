/** Workspaces feature commands. Retained callbacks resolve the current mirror on invocation. */
import type { PaneStatus } from '@kelpi/core/layout';
import type { WorkspaceColor } from '@kelpi/daemon/store';
import type { WsGeneralSettings } from '@kelpi/protocol';
import type { Dispatch, SetStateAction } from 'react';
import {
    DEFAULT_PROFILE_NAME,
    defaultGroupName,
    type GroupRepoChange,
    type NewGroupRepo,
    type WorkspaceAgentRequest,
    type WorkspaceWorktreeRequest
} from '../chrome';
import { parseWorktreeProgress } from '../chrome/worktree';
import type { WorktreeCleanupChoice } from '../chrome/WorktreeCleanupList';
import { targetWorkspaceIDs, worktreeCleanupToasts, type WorktreeCleanupToast } from '../app/worktree-cleanup';
import { isOkReply, replyError, replyText, type CommandClient, type CommandReply } from '../connection';
import {
    noteAgentCreateSent,
    offerPromptOfFailedCreate,
    reportAgentStartUnsupported,
    selectActiveWorkspace,
    selectVisibleWorkspaceIDs,
    type KelpiStoreApi
} from '../state';
import type { WorkspacesFeatureLifecycle } from './workspaces';

export interface WorkspacesActionHost {
    readonly store: KelpiStoreApi;
    readonly commands: Pick<CommandClient, 'addRepoAssociation' | 'cancelWorkspaceCreate' | 'prefetchRepo' | 'createGroup' | 'createGroupForWorkspaces' | 'createWorkspace' | 'deleteGroup' | 'deleteWorkspace' | 'labelWorkspace' | 'moveGroup' | 'moveWorkspace' | 'moveWorkspaces' | 'nestWorkspaces' | 'renameGroup' | 'renameWorkspace' | 'setBulkColor' | 'setBulkLabel' | 'setGroupCollapsed' | 'setGroupColor' | 'setGroupIcon' | 'setGroupRepo' | 'setWorkspaceChildrenCollapsed' | 'setWorkspaceIcon' | 'setWorkspaceMuted' | 'setWorkspaceProfile' | 'setWorkspaceStatus'>;
    readonly run: (label: string, command: Promise<CommandReply>) => boolean;
    readonly notifyFailure: (label: string, message: string) => void;
    readonly activateWorkspaceAndReveal: (workspaceID: string) => void;
    readonly setSidebarVisible: Dispatch<SetStateAction<boolean>>;
    readonly lifecycle: WorkspacesFeatureLifecycle;
}

/** How long a "Removed worktree" toast stays up; a "Kept on disk" one stays until dismissed. */
const WORKTREE_TOAST_MS = 6_000;
/** Module-wide, so a rebuilt actions object never reuses the id of a toast still on screen. */
let worktreeToastSequence = 0;

/**
 * A delete's worktree cleanup (graft-git.md §8.7): the dialog's choice, `null` for none (the
 * list never arrived), or absent to let the `workspace-delete-worktrees` setting decide
 * (`remove` takes every worktree Kelpi made that is safe; `ask` and `keep` take none, since a
 * caller that asked has passed its answer).
 */
export type WorkspaceDeleteCleanup = WorktreeCleanupChoice | null | undefined;

/** The two settings a delete reads when no dialog chose for it (graft-git.md §8.7). */
export type WorkspaceDeleteSettings = Pick<WsGeneralSettings, 'workspaceDeleteWorktrees' | 'workspaceDeleteBranches'>;

/** What one workspace's delete asks for beyond the workspace: the sidebar's and the phone's choices. */
export interface WorkspaceDeleteOptions {
    readonly allowLast?: boolean | undefined;
    readonly cleanup?: WorkspaceDeleteCleanup;
    /** app-state-core.md §2.9: also delete its nested workspaces. */
    readonly cascadeChildren?: boolean | undefined;
    /** docs/running-services.md §6: also stop its services. */
    readonly stopServices?: boolean | undefined;
}

/** `deleteWorkspace`'s input: what one delete puts on the wire. */
export type WorkspaceDeleteInput = Parameters<CommandClient['deleteWorkspace']>[0];

/**
 * The cleanup a delete asks the daemon for: the dialog's ticked worktrees (by path), the
 * `remove` setting's "every worktree Kelpi made that is safe" (`prune_worktrees`, chosen by
 * the daemon, so nothing waits on a preview), or none. `settings` is the HOST's (the daemon the
 * workspace lives on), read at the moment the delete goes out.
 */
export function workspaceDeleteCleanupFields(
    cleanup: WorkspaceDeleteCleanup,
    settings: WorkspaceDeleteSettings
): {
    worktreePaths?: readonly string[];
    forceWorktreePaths?: readonly string[];
    pruneWorktrees?: boolean;
    deleteBranches: boolean;
} | null {
    if (cleanup === null) return null;
    if (cleanup !== undefined) {
        if (cleanup.candidates.length === 0) return null;
        // A ticked row the plan blocked can only be one whose uncommitted changes the user
        // chose to lose (the list never lets any other blocked row be ticked).
        const force = cleanup.candidates.filter((candidate) => candidate.blocked !== null && candidate.forceable);
        return {
            worktreePaths: cleanup.candidates.map((candidate) => candidate.worktreePath),
            ...(force.length > 0 ? { forceWorktreePaths: force.map((candidate) => candidate.worktreePath) } : {}),
            deleteBranches: cleanup.deleteBranches
        };
    }
    return settings.workspaceDeleteWorktrees === 'remove'
        ? { pruneWorktrees: true, deleteBranches: settings.workspaceDeleteBranches }
        : null;
}

/**
 * ONE workspace's delete, as the sidebar's Delete sends it once its dialog has been answered
 * (`deleteWorkspace` below, through `sendDeletes`): forced, because the dialog WAS the "delete
 * anyway?"; `allow_last` only when asked; the cascade and the services stop when chosen; and the
 * cleanup fields. The phone's delete sheet sends exactly this (`phone/workspaces/delete-workspace.ts`).
 */
export function workspaceDeleteInput(workspaceID: string, options: WorkspaceDeleteOptions, settings: WorkspaceDeleteSettings): WorkspaceDeleteInput {
    const fields = workspaceDeleteCleanupFields(options.cleanup, settings);
    return {
        workspace: workspaceID,
        force: true,
        ...(options.allowLast === true ? { allowLast: true } : {}),
        ...(options.cascadeChildren === true ? { cascadeChildren: true } : {}),
        ...(options.stopServices === true ? { stopServices: true } : {}),
        ...(fields ?? {})
    };
}

/**
 * The New Workspace sheet's Agent row on the wire (wire-protocol.md §6.3): `start_agent` with the
 * kind, `agent_prompt` with the prompt as typed, `send_prompt` only when it is true.
 *
 * Nothing at all without an agent, and nothing for a kind other than the two the daemon knows:
 * the request type already rules out "none", and this is the runtime half of that rule, since the
 * daemon refuses `agent_prompt` / `send_prompt` that arrive without `start_agent` and an unknown
 * `start_agent` outright, either of which would fail the whole create. A blank prompt is not sent
 * (the daemon would read it as no prompt anyway), so the reply's `prompt_file` is never one the
 * user did not ask for.
 */
export function agentCreateFields(
    agent: WorkspaceAgentRequest | undefined
): { startAgent?: 'claude' | 'codex'; agentPrompt?: string; sendPrompt?: boolean } {
    if (agent === undefined) return {};
    const kind: string = agent.kind;
    if (kind !== 'claude' && kind !== 'codex') return {};
    return {
        startAgent: kind,
        ...(agent.prompt.trim() === '' ? {} : { agentPrompt: agent.prompt }),
        ...(agent.send ? { sendPrompt: true } : {})
    };
}

export function createWorkspacesActions(host: WorkspacesActionHost) {
    const { store, commands, run, notifyFailure, activateWorkspaceAndReveal, setSidebarVisible } = host;
    const pushCleanupToast = (toast: WorktreeCleanupToast): void => {
        worktreeToastSequence += 1;
        const id = `worktree-cleanup-${String(worktreeToastSequence)}`;
        store.getState().pushToast({
            id,
            kind: 'info',
            title: toast.title,
            body: toast.body,
            paneID: null,
            workspaceID: null,
            createdAt: Date.now()
        });
        if (!toast.sticky) setTimeout(() => store.getState().dismissToast(id), WORKTREE_TOAST_MS);
    };
    /** The cleanup a delete asks for (`workspaceDeleteCleanupFields`), under the setting as it is now. */
    const cleanupFields = (cleanup: WorkspaceDeleteCleanup): ReturnType<typeof workspaceDeleteCleanupFields> =>
        workspaceDeleteCleanupFields(cleanup, store.getState().settings.value.general);
    /** One delete, reported: a refusal as a failure toast, worktree outcomes as their own. */
    const sendDelete = async (
        label: string,
        workspaceID: string,
        allowLast: boolean,
        extra: Partial<Parameters<typeof commands.deleteWorkspace>[0]> = {}
    ): Promise<boolean> => {
        try {
            const reply = await commands.deleteWorkspace({
                workspace: workspaceID,
                force: true,
                ...(allowLast ? { allowLast: true } : {}),
                ...extra
            });
            if (!isOkReply(reply)) {
                notifyFailure(label, replyError(reply));
                return false;
            }
            const home = store.getState().daemon.info?.home ?? '';
            for (const toast of worktreeCleanupToasts(reply, home)) pushCleanupToast(toast);
            return true;
        } catch (error) {
            notifyFailure(label, error instanceof Error ? error.message : String(error));
            return false;
        }
    };
    /**
     * Delete `workspaceIDs` in order (graft-git.md §8.7). Without cleanup every delete goes out
     * at once, as before. With it, the cleanup rides on the LAST delete, sent once the others
     * have replied and naming the ones that went (`batch_ids`): the daemon then plans the whole
     * batch's worktrees after all of them are gone and their shells have exited, and a
     * workspace whose delete was refused is still there, still using its worktrees.
     */
    const sendDeletes = async (
        label: string,
        workspaceIDs: readonly string[],
        cleanup: WorkspaceDeleteCleanup,
        allowLast: boolean,
        /** §2.9: every delete in the batch also takes its nested workspaces. */
        cascadeChildren = false,
        /** docs/running-services.md §6: every delete also stops its workspace's services. */
        stopServices = false
    ): Promise<void> => {
        const fields = cleanupFields(cleanup);
        const last = workspaceIDs.at(-1);
        const cascade = { ...(cascadeChildren ? { cascadeChildren: true } : {}), ...(stopServices ? { stopServices: true } : {}) };
        if (fields === null || last === undefined) {
            await Promise.all(workspaceIDs.map((workspaceID) => sendDelete(label, workspaceID, allowLast, cascade)));
            return;
        }
        const leading = workspaceIDs.slice(0, -1);
        // Single deletes (the common case) go out synchronously, exactly like the plain path.
        const deleted = leading.length === 0 ? [] : await Promise.all(leading.map((workspaceID) => sendDelete(label, workspaceID, allowLast, cascade)));
        const batchIDs = leading.filter((_, index) => deleted[index] === true);
        const ok = await sendDelete(label, last, allowLast, { ...cascade, ...fields, ...(batchIDs.length > 0 ? { batchIDs } : {}) });
        if (!ok && batchIDs.length > 0) {
            notifyFailure('Worktrees kept', 'the delete carrying the worktree cleanup was refused, so no worktree was removed');
        }
    };
    const { setScrollToGroupID, setSidebarRenameRequest, setSidebarCreateRequest, sidebarSelectionRef, pendingSelectAllRef } = host.lifecycle;
    const activeWorkspaceID = (): string | null => selectActiveWorkspace(store.getState())?.id ?? null;
    /** The row menu, the Inspector and the palette all send an explicit state (§7.6). */
    const setWorkspaceMuted = (workspaceID: string, muted: boolean): boolean =>
        run(muted ? 'Mute notifications' : 'Unmute notifications', commands.setWorkspaceMuted({ workspace: workspaceID, muted }));

    const runCreateGroup = (
        promise: Promise<CommandReply>,
        options: { readonly rename?: boolean; readonly then?: ((groupID: string) => void) | undefined } = {}
    ): true => {
        void promise.then(
            (reply) => {
                if (!isOkReply(reply)) {
                    notifyFailure('New group', replyError(reply));
                    return;
                }
                const created = replyText(reply, 'group_id');
                if (created === undefined) return;
                setScrollToGroupID(created);
                options.then?.(created);
                // §WS-052 / §APP-019: the gestures that mint a PLACEHOLDER name drop
                // straight into inline rename on the header the reply named — the id
                // exists nowhere else, so this is the only place the request can be made.
                if (options.rename === true) {
                    setSidebarVisible(true);
                    setSidebarRenameRequest({ kind: 'group', id: created });
                }
            },
            (error: unknown) => {
                notifyFailure('New group', error instanceof Error ? error.message : String(error));
            }
        );
        return true;
    };

    /**
     * §5.5: a group created from the New Group sheet, with its optional repository. A registry
     * row rides the create itself (`repo_id`), so the group lands with it in one change. A
     * folder from the sheet's Choose Folder… has no id yet: the daemon's `group-set-repo`
     * resolves and registers it (the same path the repository sheet's Choose Folder… takes),
     * sent once the create has answered with the new group's id.
     */
    const createGroupWithRepo = (
        name: string,
        workspaceIDs: readonly string[],
        color: WorkspaceColor | null | undefined,
        repo: NewGroupRepo | undefined
    ): true =>
        runCreateGroup(
            commands.createGroupForWorkspaces({
                name,
                workspaceIDs,
                ...(color === undefined || color === null ? {} : { color }),
                ...(repo !== undefined && 'repoID' in repo ? { repoID: repo.repoID, createWorktree: repo.createWorktree } : {})
            }),
            {
                then:
                    repo !== undefined && 'repoPath' in repo
                        ? (groupID) => {
                              run(
                                  'Group repository',
                                  commands.setGroupRepo({ group: groupID, repo: repo.repoPath, createWorktree: repo.createWorktree })
                              );
                          }
                        : undefined
            }
        );

    /**
     * Plan R8: a create that asked for an agent, answered WITHOUT the `start_agent` echo, came
     * from a daemon that predates agent starts. It dropped the field and made a plain workspace,
     * so the user is told, and offered the prompt they wrote, rather than left waiting for an
     * agent that will never appear. (The sheet hides its Agent row over such a daemon, so this is
     * the backstop for a daemon replaced under an open sheet, or a settings snapshot that lied.)
     */
    const checkAgentEcho = (reply: CommandReply, agent: WorkspaceAgentRequest | undefined, sentAt: number): void => {
        if (agent === undefined || agentCreateFields(agent).startAgent === undefined) return;
        const workspaceID = replyText(reply, 'workspace_id') ?? null;
        if (replyText(reply, 'start_agent') !== undefined) {
            // The launch's own frame comes later; it may copy an undelivered prompt by itself only
            // for a while after the create was SENT (`AGENT_LAUNCH_AUTO_COPY_MS`, state/agent-launch.ts).
            if (workspaceID !== null) noteAgentCreateSent(store, workspaceID, sentAt);
            return;
        }
        reportAgentStartUnsupported(store, agent, workspaceID);
    };

    /**
     * A plain create that failed. shell-ui.md §10.1: its sheet closed when it was SENT, so a
     * prompt the user wrote for its agent is no longer on screen anywhere. With one, the failure
     * is told by the toast that offers the prompt back (`offerPromptOfFailedCreate`: sticky, with
     * the daemon's error in it) in place of the usual timed failure toast; without one, as every
     * failed command is. (A worktree create keeps its sheet open on a failure, prompt and all.)
     */
    const createFailed = (agent: WorkspaceAgentRequest | undefined, error: string): void => {
        if (agent !== undefined && agentCreateFields(agent).agentPrompt !== undefined) {
            offerPromptOfFailedCreate(store, agent, error);
            return;
        }
        notifyFailure('New workspace', error);
    };

    const runCreateWorkspace = (
        promise: Promise<CommandReply>,
        repoPaths: readonly string[] = [],
        agent?: WorkspaceAgentRequest | undefined
    ): true => {
        const sentAt = Date.now();
        void promise.then(
            (reply) => {
                if (!isOkReply(reply)) {
                    createFailed(agent, replyError(reply));
                    return;
                }
                checkAgentEcho(reply, agent, sentAt);
                const created = replyText(reply, 'workspace_id');
                if (created !== undefined) {
                    activateWorkspaceAndReveal(created);
                    // §WS-075's Repositories section: one association per chosen repo,
                    // pointing at the repo's own path, once the workspace exists. The
                    // create verb carries no repo list (only `--worktree` does), so these
                    // ride the same `add-repo-association` the inspector uses.
                    for (const path of repoPaths) {
                        void commands
                            .addRepoAssociation({ workspaceID: created, path })
                            .then((association) => {
                                if (!isOkReply(association)) {
                                    notifyFailure('Add repository', replyError(association));
                                }
                            })
                            .catch((error: unknown) => {
                                notifyFailure(
                                    'Add repository',
                                    error instanceof Error ? error.message : String(error)
                                );
                            });
                    }
                }
            },
            (error: unknown) => {
                createFailed(agent, error instanceof Error ? error.message : String(error));
            }
        );
        return true;
    };

    return {
        activateWorkspace(workspaceID: string): boolean {
            activateWorkspaceAndReveal(workspaceID);
            return true;
        },

        switchToIndex(index: number): boolean {
            const id = selectVisibleWorkspaceIDs(store.getState())[index];
            if (id === undefined) return false;
            activateWorkspaceAndReveal(id);
            return true;
        },

        switchRelative(delta: 1 | -1): boolean {
            const ids = selectVisibleWorkspaceIDs(store.getState());
            if (ids.length === 0) return false;
            const at = ids.indexOf(activeWorkspaceID() ?? '');
            // app-state-core.md §3.2: a no-op when the active workspace is not in the
            // visible order (its group just got collapsed) or there is none (issue #57
            // asc-06). Stepping from index 0 instead jumped to an unrelated row at the top
            // of the sidebar.
            if (at < 0) return false;
            const id = ids[(at + delta + ids.length) % ids.length];
            if (id === undefined) return false;
            // §WS-100: next/previous workspace, which is exactly the case where the row
            // being activated can be off the bottom of a long sidebar.
            activateWorkspaceAndReveal(id);
            return true;
        },

        newWorkspace(): boolean {
            setSidebarVisible(true);
            setSidebarCreateRequest((previous) => ({
                kind: 'workspace',
                // null: the SHEET applies §SET-011 itself, through the `inheritGroupID`
                // prop, so scoping the request to a group here would override a user who
                // had turned inheritance off.
                groupID: null,
                seq: (previous?.seq ?? 0) + 1
            }));
            return true;
        },

        createWorkspace(
            name: string,
            groupID: string | null,
            options: {
                color?: WorkspaceColor | undefined;
                profile?: string | null | undefined;
                repoPaths?: readonly string[] | undefined;
                muted?: boolean | undefined;
                groupDefaults?: boolean | undefined;
                /** §2.9: nest the new workspace under this one. */
                parentID?: string | undefined;
                /**
                 * shell-ui.md §10.1's Agent row. The phone's sheet builds its own create
                 * (`phone/new-workspace.ts`) and has no Agent row.
                 */
                agent?: WorkspaceAgentRequest | undefined;
            } = {}
        ): boolean {
            const trimmed = name.trim();
            const repoPaths = options.repoPaths ?? [];
            // Issue #38: with exactly one repo chosen there is no doubt where the shell
            // belongs, so the first pane opens in it. None or several stay at home; a repo
            // gone from disk falls back to home at spawn (`resolveSpawnCwd`).
            const onlyRepo = repoPaths.length === 1 ? repoPaths[0] : undefined;
            return runCreateWorkspace(
                commands.createWorkspace({
                    ...(trimmed.length > 0 ? { name: trimmed } : {}),
                    ...(onlyRepo === undefined ? {} : { path: onlyRepo }),
                    ...(groupID === null ? {} : { group: groupID }),
                    ...(options.color === undefined ? {} : { color: options.color }),
                    // `default` (or null) means "no assignment" — the daemon's own
                    // normalization — so it is simply not sent.
                    ...(options.profile === undefined ||
                    options.profile === null ||
                    options.profile === DEFAULT_PROFILE_NAME
                        ? {}
                        : { profile: options.profile }),
                    ...(options.muted === true ? { muted: true } : {}),
                    // app-state-core.md §5.5: the sheet's repos ARE the user's choice.
                    ...(options.groupDefaults === false ? { groupDefaults: false } : {}),
                    ...(options.parentID === undefined ? {} : { parent: options.parentID }),
                    // A plain multi-repo create opens its first pane at home (issue #38, above),
                    // and the agent starts there: the pane it spawns is the pane it gets.
                    ...agentCreateFields(options.agent)
                }),
                repoPaths,
                options.agent
            );
        },

        deleteWorkspace(
            workspaceID: string,
            options: { allowLast?: boolean; cleanup?: WorkspaceDeleteCleanup; cascadeChildren?: boolean; stopServices?: boolean } = {}
        ): boolean {
            // The sidebar runs its own confirmation first, which is the GUI's
            // "delete anyway?" — so the command goes out forced, as the app's own
            // delete path does once the user has said yes.
            //
            // `allowLast` defaults OFF, so the sidebar's Delete keeps the shipped app's
            // `.disabled(store.workspaces.count <= 1)` rule; only the ⌘W gate passes it on
            // (§WS-156).
            void sendDeletes(
                'Delete workspace',
                [workspaceID],
                options.cleanup,
                options.allowLast === true,
                options.cascadeChildren === true,
                options.stopServices === true
            );
            return true;
        },

        renameWorkspace(workspaceID: string, name: string): boolean {
            const trimmed = name.trim();
            if (trimmed.length === 0) return false;
            return run('Rename workspace', commands.renameWorkspace({ workspaceID, name: trimmed }));
        },

        moveWorkspace(request: { workspaceID: string; groupID: string | null; index: number }): boolean {
            return run(
                'Move workspace',
                commands.moveWorkspace({
                    workspace: request.workspaceID,
                    ...(request.groupID === null ? {} : { group: request.groupID }),
                    index: request.index
                })
            );
        },

        /** app-state-core.md §2.9: a drag onto a workspace, or "Nest Under ▸". */
        nestWorkspaces(request: { workspaceIDs: readonly string[]; parentID: string; index: number }): boolean {
            return run(
                'Nest workspaces',
                commands.nestWorkspaces({
                    workspaceIDs: request.workspaceIDs,
                    parentID: request.parentID,
                    index: request.index
                })
            );
        },

        /** §2.9: a parent row's chevron; the collapsed flag is daemon state. */
        setWorkspaceChildrenCollapsed(workspaceID: string, collapsed: boolean): boolean {
            return run(
                'Collapse nested workspaces',
                commands.setWorkspaceChildrenCollapsed({ workspaceID, collapsed })
            );
        },

        /** The sidebar's group-header drag (§4.7): the group's slot in the top-level order. */
        moveGroup(request: { groupID: string; index: number }): boolean {
            return run('Move group', commands.moveGroup({ group: request.groupID, index: request.index }));
        },

        moveWorkspaces(request: {
            workspaceIDs: readonly string[];
            groupID: string | null;
            index: number;
        }): boolean {
            return run(
                'Move workspaces',
                commands.moveWorkspaces({
                    workspaceIDs: request.workspaceIDs,
                    groupID: request.groupID,
                    index: request.index
                })
            );
        },

        setWorkspaceIcon(workspaceID: string, icon: string | null): boolean {
            return run('Change icon', commands.setWorkspaceIcon({ workspaceID, icon }));
        },

        setGroupIcon(groupID: string, icon: string | null): boolean {
            return run('Change icon', commands.setGroupIcon({ groupID, icon }));
        },

        setGroupColor(groupID: string, color: WorkspaceColor | null): boolean {
            return run('Group color', commands.setGroupColor({ groupID, color }));
        },

        /** app-state-core.md §5.5: the group repository sheet's Save (a refusal surfaces as a toast). */
        setGroupRepo(groupID: string, change: GroupRepoChange): boolean {
            return run(
                'Group repository',
                commands.setGroupRepo({
                    group: groupID,
                    ...(change.repoID === undefined ? {} : { repoID: change.repoID }),
                    ...(change.repoPath === undefined ? {} : { repo: change.repoPath }),
                    ...(change.createWorktree === undefined ? {} : { createWorktree: change.createWorktree })
                })
            );
        },

        toggleWorkspaceLabel(workspaceID: string, label: string, applied: boolean): boolean {
            return run(
                'Label workspace',
                commands.labelWorkspace({
                    workspace: workspaceID,
                    op: applied ? 'add' : 'remove',
                    values: [label]
                })
            );
        },

        createGroup(name: string, color?: WorkspaceColor | null | undefined, repo?: NewGroupRepo | undefined): boolean {
            const trimmed = name.trim();
            if (trimmed.length === 0) return false;
            // §5.5: a group created WITH a repository goes through the verb that can carry one,
            // so it lands with its repo in one change (the CLI's `group-create` cannot).
            if (repo !== undefined) return createGroupWithRepo(trimmed, [], color, repo);
            return runCreateGroup(
                commands.createGroup({
                    name: trimmed,
                    ...(color === undefined || color === null ? {} : { color })
                })
            );
        },

        newGroupWithRename(): boolean {
            const existing = store.getState().daemon.state.groups.map((group) => group.name);
            return runCreateGroup(
                commands.createGroupForWorkspaces({
                    name: defaultGroupName(existing),
                    workspaceIDs: []
                }),
                { rename: true }
            );
        },

        beginRenameActiveWorkspace(): boolean {
            const id = activeWorkspaceID();
            if (id === null) return false;
            setSidebarVisible(true);
            setSidebarRenameRequest({ kind: 'workspace', id });
            return true;
        },

        selectAllWorkspaces(): boolean {
            setSidebarVisible(true);
            if (sidebarSelectionRef.current !== null) return sidebarSelectionRef.current.selectAll();
            // Nothing to ask yet — the sidebar was hidden. It drains this the moment it
            // publishes its handle (see `sidebarSelectionRef`'s setter).
            pendingSelectAllRef.current = true;
            return true;
        },

        deselectAllWorkspaces(): boolean {
            return sidebarSelectionRef.current?.deselectAll() ?? false;
        },

        renameGroup(groupID: string, name: string): boolean {
            const trimmed = name.trim();
            if (trimmed.length === 0) return false;
            return run('Rename group', commands.renameGroup({ group: groupID, newName: trimmed }));
        },

        deleteGroup(groupID: string, cascade: boolean, cleanup?: WorkspaceDeleteCleanup, options: { stopServices?: boolean | undefined } = {}): boolean {
            const stopServices = cascade && options.stopServices === true;
            if (!cascade || (cleanupFields(cleanup) === null && !stopServices)) {
                return run('Delete group', commands.deleteGroup({ group: groupID, cascade }));
            }
            // `group-delete` is fire-and-forget, so it has no reply to carry worktree outcomes
            // on: the members go one delete each (forced and allowed to reach zero, exactly as
            // the cascade is), then the group, empty by then.
            const members = targetWorkspaceIDs(store.getState().daemon.state, { groupID });
            void sendDeletes('Delete group', members, cleanup, true, false, stopServices).then(() => {
                run('Delete group', commands.deleteGroup({ group: groupID, cascade: false }));
            });
            return true;
        },

        setGroupCollapsed(groupID: string, collapsed: boolean): boolean {
            return run('Collapse group', commands.setGroupCollapsed({ groupID, collapsed }));
        },

        toggleSidebar(): boolean {
            setSidebarVisible((visibleNow) => !visibleNow);
            return true;
        },

        setWorkspaceColor(workspaceID: string, color: WorkspaceColor): boolean {
            return run('Workspace color', commands.setBulkColor({ workspaceIDs: [workspaceID], color }));
        },

        setBulkColor(workspaceIDs: readonly string[], color: WorkspaceColor): boolean {
            return run('Workspace color', commands.setBulkColor({ workspaceIDs, color }));
        },

        setBulkLabel(workspaceIDs: readonly string[], label: string, apply: boolean): boolean {
            return run('Label workspaces', commands.setBulkLabel({ workspaceIDs, label, apply }));
        },

        createGroupForWorkspaces(
            name: string,
            workspaceIDs: readonly string[],
            color?: WorkspaceColor | null | undefined,
            repo?: NewGroupRepo | undefined
        ): boolean {
            const trimmed = name.trim();
            if (trimmed.length === 0) return false;
            return createGroupWithRepo(trimmed, workspaceIDs, color, repo);
        },

        newGroupForWorkspace(workspaceID: string): boolean {
            const existing = store.getState().daemon.state.groups.map((group) => group.name);
            return runCreateGroup(
                commands.createGroupForWorkspaces({
                    name: defaultGroupName(existing),
                    workspaceIDs: [workspaceID]
                }),
                { rename: true }
            );
        },

        deleteWorkspaces(workspaceIDs: readonly string[], cleanup?: WorkspaceDeleteCleanup, options: { stopServices?: boolean | undefined } = {}): boolean {
            void sendDeletes('Delete workspaces', workspaceIDs, cleanup, false, false, options.stopServices === true);
            return true;
        },

        setWorkspaceProfile(workspaceID: string, profile: string | null): boolean {
            return run(
                'Workspace profile',
                commands.setWorkspaceProfile({
                    workspace: workspaceID,
                    ...(profile === null ? {} : { profile })
                })
            );
        },

        setWorkspaceMuted,

        /** The row menu's "Status ▸" (agent-lifecycle §5.10). */
        setWorkspaceStatus(workspaceID: string, status: PaneStatus): boolean {
            return run('Set workspace status', commands.setWorkspaceStatus({ workspaceID, status }));
        },

        async createWorkspaceWithWorktree(
            name: string,
            groupID: string | null,
            worktree: WorkspaceWorktreeRequest,
            repoPath: string,
            extras: {
                color?: WorkspaceColor | undefined;
                profile?: string | null | undefined;
                muted?: boolean | undefined;
                groupDefaults?: boolean | undefined;
                /** §2.9: nest the new workspace under this one. */
                parentID?: string | undefined;
                /** shell-ui.md §10.1's Agent row: the agent starts in the worktree's first pane. */
                agent?: WorkspaceAgentRequest | undefined;
            } = {}
        ): Promise<string | null> {
            const onProgress = worktree.onProgress;
            const sentAt = Date.now();
            try {
                const input = {
                    ...(name.trim().length > 0 ? { name: name.trim() } : {}),
                    ...(groupID === null ? {} : { group: groupID }),
                    ...(extras.color === undefined ? {} : { color: extras.color }),
                    ...(extras.profile === undefined ||
                    extras.profile === null ||
                    extras.profile === DEFAULT_PROFILE_NAME
                        ? {}
                        : { profile: extras.profile }),
                    ...(extras.muted === true ? { muted: true } : {}),
                    repo: repoPath,
                    worktree: worktree.name,
                    branch: worktree.branch,
                    updateMain: worktree.updateMain,
                    ...(extras.groupDefaults === false ? { groupDefaults: false } : {}),
                    ...(extras.parentID === undefined ? {} : { parent: extras.parentID }),
                    ...(worktree.requestID !== undefined ? { requestID: worktree.requestID } : {}),
                    ...agentCreateFields(extras.agent)
                };
                const reply = await (onProgress === undefined
                    ? commands.createWorkspace(input)
                    : commands.createWorkspace(input, {
                          // #294: the daemon's step snapshots; a frame this client cannot read is dropped.
                          onProgress: (raw) => {
                              const progress = parseWorktreeProgress(raw);
                              if (progress !== null) onProgress(progress);
                          }
                      }));
                if (!isOkReply(reply)) return replyError(reply);
                checkAgentEcho(reply, extras.agent, sentAt);
                const created = replyText(reply, 'workspace_id');
                if (created !== undefined) activateWorkspaceAndReveal(created);
                return null;
            } catch (error) {
                return error instanceof Error ? error.message : String(error);
            }
        },

        /**
         * #294: stop the worktree create the sheet sent with `requestID`. Fire-and-forget: the
         * create's own reply is what reports the outcome (a cancelled failure, or success when
         * the create was already past the point of no return).
         */
        cancelWorkspaceCreate(requestID: string): void {
            void commands.cancelWorkspaceCreate(requestID).catch(() => {
                // The connection dropped: the create's own promise reports that.
            });
        },

        /**
         * #294: start fetching a repo's default branch while the sheet is open. Silent by design:
         * a prefetch that fails, or is refused, only means the create fetches for itself.
         */
        prefetchWorktreeRepo(repoID: string): void {
            void commands.prefetchRepo(repoID).catch(() => {});
        }
    };
}

export type WorkspacesActions = ReturnType<typeof createWorkspacesActions>;
