/**
 * The phone's New workspace: where it goes, which repository it starts in, and the worktree it
 * makes, as plain data the New sheet (`create/WorkspacePanel.tsx`, and its Agent's new worktree)
 * edits and one create sends.
 *
 * **An owner-directed divergence from the shipped Swift app**, like every phone rule in this
 * program (there is no Swift phone UI; `chrome/form-factor.ts` says so once for all of it).
 *
 * The desktop's sheet (`chrome/NewWorkspaceSheet.tsx`) is the model for every rule here: a group
 * or a parent to put the workspace in (app-state-core.md §2.9: a nested workspace follows its
 * parent, so it has no group of its own), the group's default repository and worktree switch as
 * the prefill (§5.5, `groupSheetDefaults`), and the worktree and branch names following the
 * workspace name until typed over, and the profile (§SET-214's `default` leading, as the desktop's
 * Profile picker does; device round 3 added it, because an agent started under a `default` whose
 * login has expired comes up "Not logged in" and the phone had no way round it). What the phone
 * leaves out is what a thumb does not need on the way to a shell: the colour (the daemon assigns
 * one), mute, and more than one repository. A workspace can take more repositories from the
 * Mac's inspector afterwards.
 *
 * The create goes to the host the sheet was opened on, over that host's own connection: a phone
 * looking at a remote host's workspace makes the new one THERE, beside it, with that host's groups,
 * workspaces and registry.
 *
 * The New sheet's Agent (`create/`) sends the same create with the desktop sheet's agent fields
 * (#452, wire-protocol.md §6.3): `start_agent`, `agent_prompt` and `send_prompt`, built by the very
 * function the desktop uses (`agentCreateFields`), so the two cannot come to send different wire.
 * The Workspace kind sends none of them.
 */

import type { WorkspaceState } from '@kelpi/daemon/store';

import { groupSheetDefaults, type GroupSheetDefaults } from '../chrome/NewWorkspaceSheet';
import { DEFAULT_PROFILE_NAME, type ChromeGroup, type ChromeRepo, type WorkspaceAgentRequest, type WorktreeCreateProgress } from '../chrome/types';
import { parseWorktreeProgress } from '../chrome/worktree';
import { isOkReply, replyError, replyText, type CommandClient, type CommandReply } from '../connection';
import { agentCreateFields } from '../features/workspaces-actions';
import type { SidebarEntry } from '../state';

/** Where the new workspace goes: top level, a group, or nested under a workspace (§2.9). */
export type PhonePlacement =
    | { readonly kind: 'top' }
    | { readonly kind: 'group'; readonly groupID: string }
    | { readonly kind: 'parent'; readonly workspaceID: string };

export const TOP_PLACEMENT: PhonePlacement = { kind: 'top' };

/** One value per placement, so a placement is one choice in one picker (`kit/PickerSheet.tsx`). */
export function placementValue(placement: PhonePlacement): string {
    if (placement.kind === 'group') return `group:${placement.groupID}`;
    if (placement.kind === 'parent') return `parent:${placement.workspaceID}`;
    return 'top';
}

export function parsePlacementValue(value: string): PhonePlacement {
    if (value.startsWith('group:')) return { kind: 'group', groupID: value.slice('group:'.length) };
    if (value.startsWith('parent:')) return { kind: 'parent', workspaceID: value.slice('parent:'.length) };
    return TOP_PLACEMENT;
}

export interface PhoneParentOption {
    readonly id: string;
    readonly name: string;
    /** The group the parent sits in, which a child created under it takes its defaults from. */
    readonly groupID: string | null;
    readonly groupName: string | null;
}

export interface PhonePlacementOptions {
    readonly groups: readonly ChromeGroup[];
    /** In sidebar order. Only a workspace that is not itself nested can take children (§2.9). */
    readonly parents: readonly PhoneParentOption[];
}

/**
 * Every group and every workspace that can be a parent, read off the host's sidebar entries. A
 * nested workspace lives only in its parent's `nested` map, never in an entry's own list, so
 * walking the lists is exactly "every workspace without a parent".
 */
export function placementOptions(entries: readonly SidebarEntry[]): PhonePlacementOptions {
    const groups: ChromeGroup[] = [];
    const parents: PhoneParentOption[] = [];
    const parent = (workspace: WorkspaceState, groupID: string | null, groupName: string | null): PhoneParentOption => ({
        id: workspace.id,
        name: workspace.name,
        groupID,
        groupName
    });
    for (const entry of entries) {
        if (entry.kind === 'workspace') {
            parents.push(parent(entry.workspace, null, null));
            continue;
        }
        groups.push(entry.group);
        for (const workspace of entry.workspaces) parents.push(parent(workspace, entry.group.id, entry.group.name));
    }
    return { groups, parents };
}

/**
 * The group whose defaults a placement takes (§5.5): the group itself, a parent's group for a
 * nested create, none at top level. A placement naming something gone reads as top level.
 */
export function placementGroupID(placement: PhonePlacement, options: PhonePlacementOptions): string | null {
    if (placement.kind === 'group') return options.groups.some((group) => group.id === placement.groupID) ? placement.groupID : null;
    if (placement.kind === 'parent') return options.parents.find((candidate) => candidate.id === placement.workspaceID)?.groupID ?? null;
    return null;
}

/** §5.5's prefill for a placement: the repository, and whether a worktree off latest main is ticked. */
export function placementDefaults(
    placement: PhonePlacement,
    options: PhonePlacementOptions,
    repos: readonly ChromeRepo[]
): GroupSheetDefaults {
    return groupSheetDefaults(placementGroupID(placement, options), options.groups, repos);
}

/**
 * A placement that names something gone (a group deleted, a parent removed while the sheet was
 * open, a remembered place from last week) reads as top level, so nothing is ever sent to a group
 * or parent the host no longer has.
 */
export function livePlacement(placement: PhonePlacement, options: PhonePlacementOptions): PhonePlacement {
    if (placement.kind === 'group' && !options.groups.some((group) => group.id === placement.groupID)) return TOP_PLACEMENT;
    if (placement.kind === 'parent' && !options.parents.some((parent) => parent.id === placement.workspaceID)) return TOP_PLACEMENT;
    return placement;
}

/** One entry of a placement picker: an option, or a titled run of them (a section of the picker). */
export type PlacementChoice =
    | { readonly value: string; readonly label: string }
    | { readonly label: string; readonly options: readonly { readonly value: string; readonly label: string }[] };

/**
 * The placement picker's entries, the same list for the Workspace kind's Location field and the
 * Agent's group chip: No group, then every group, then every workspace that can be a parent (a
 * parent in a group says which, since two groups can hold workspaces of one name).
 */
export function placementChoices(options: PhonePlacementOptions): readonly PlacementChoice[] {
    const choices: PlacementChoice[] = [{ value: placementValue(TOP_PLACEMENT), label: 'No group' }];
    if (options.groups.length > 0) {
        choices.push({ label: 'In group', options: options.groups.map((group) => ({ value: placementValue({ kind: 'group', groupID: group.id }), label: group.name })) });
    }
    if (options.parents.length > 0) {
        choices.push({
            label: 'Nested under',
            options: options.parents.map((parent) => ({
                value: placementValue({ kind: 'parent', workspaceID: parent.id }),
                label: parent.groupName === null ? parent.name : `${parent.name} (${parent.groupName})`
            }))
        });
    }
    return choices;
}

/**
 * How a chip says a placement: the small word before it and the name. "group playground",
 * "group none" at top level, "under api" for a nested create (its group is the parent's, §2.9).
 */
export function placementWords(placement: PhonePlacement, options: PhonePlacementOptions): { readonly label: string; readonly display: string } {
    if (placement.kind === 'group') return { label: 'group', display: options.groups.find((group) => group.id === placement.groupID)?.name ?? 'none' };
    if (placement.kind === 'parent') return { label: 'under', display: options.parents.find((parent) => parent.id === placement.workspaceID)?.name ?? '' };
    return { label: 'group', display: 'none' };
}

// ── profiles ───────────────────────────────────────────────────────────────────────────

/**
 * §SET-214's built-in profile: always there, never in the config's list, and "no assignment" on
 * the wire (the daemon normalizes `default` to none, so a create naming it sends nothing).
 */
export const PHONE_DEFAULT_PROFILE = DEFAULT_PROFILE_NAME;

/**
 * The profiles a host offers, as the desktop's Profile picker lists them: `default` first, then
 * the config's `profile` lines in the order they first appear. The names come from the host's
 * settings snapshot (`settings.value.profiles`), which the daemon parses from its config on every
 * read and sends every client in its `welcome` and on each `settings-changed`: the same list the
 * desktop's sheet and inspector read, so the phone needs no verb of its own for it.
 */
export function profileChoices(names: readonly string[]): readonly string[] {
    const seen = new Set<string>([PHONE_DEFAULT_PROFILE]);
    const list = [PHONE_DEFAULT_PROFILE];
    for (const name of names) {
        if (name.length === 0 || seen.has(name)) continue;
        seen.add(name);
        list.push(name);
    }
    return list;
}

/**
 * The profile a new workspace opens on (device round 3). A group carries no profile in Kelpi (only
 * a workspace does, `profileName`), so the order is:
 *
 *   1. the profile of the workspace the phone was last in on this host, when one is assigned
 *      (null is "default, by not choosing", which says nothing, so it falls through);
 *   2. the last profile a create on this host used (`create-memory.ts`), `default` included;
 *   3. `default`.
 *
 * Each only while the host still defines it: a profile removed from the config since is skipped
 * rather than sent, since the daemon would spawn it as `default` with a warning anyway.
 */
export function defaultProfile(input: {
    /** `profileChoices` for the host. */
    readonly choices: readonly string[];
    /** The workspace the phone was last in, when it is on this host. */
    readonly workspace: Pick<WorkspaceState, 'profileName'> | null;
    /** The last profile a create on this host used. */
    readonly remembered: string | null | undefined;
}): string {
    const known = (name: string | null | undefined): name is string => name !== null && name !== undefined && input.choices.includes(name);
    if (known(input.workspace?.profileName)) return input.workspace.profileName;
    if (known(input.remembered)) return input.remembered;
    return PHONE_DEFAULT_PROFILE;
}

/** The profile a workspace runs under, as a choice: its assignment, else `default`. */
export function workspaceProfile(workspace: Pick<WorkspaceState, 'profileName'> | null | undefined): string {
    const name = workspace?.profileName ?? null;
    return name === null || name.length === 0 ? PHONE_DEFAULT_PROFILE : name;
}

/** Everything the sheet submits. */
export interface PhoneNewWorkspaceDraft {
    readonly name: string;
    readonly placement: PhonePlacement;
    /** The one repository the workspace starts in, or null for none. */
    readonly repo: ChromeRepo | null;
    /** Set only with a repo: make a worktree of it, on this branch, for the workspace. */
    readonly worktree: { readonly name: string; readonly branch: string; readonly updateMain: boolean } | null;
    /** The agent to start in its first pane, with its prompt (the New sheet's Agent); absent for none. */
    readonly agent?: WorkspaceAgentRequest | undefined;
    /** The profile its panes spawn under; absent or `default` sends none (the daemon's "unassigned"). */
    readonly profile?: string | null | undefined;
}

export type PhoneCreateCommands = Pick<CommandClient, 'createWorkspace' | 'addRepoAssociation'>;

export type PhoneCreateResult =
    | {
          readonly ok: true;
          readonly workspaceID: string;
          /**
           * Asked for an agent: did the reply echo `start_agent`? False is a daemon that predates
           * agent starts and made a plain workspace (#452's R8). Null when no agent was asked for.
           */
          readonly agentEcho: boolean | null;
      }
    | { readonly ok: false; readonly error: string };

/**
 * The `workspace-create` input for a draft. `groupDefaults: false` because the sheet has already
 * shown the group's repository and worktree switch, so what it sends is the person's final choice,
 * "no repository" included (the desktop sheet sends the same).
 *
 * `focus` is the host's to decide: the origin is the daemon this page belongs to, so a create there
 * switches to it as every create from a window does. A REMOTE host's active workspace is what that
 * Mac's own window shows, and a phone looking in should not move it; the phone switches its own
 * view instead.
 */
export function phoneCreateInput(draft: PhoneNewWorkspaceDraft, focus: boolean): Parameters<CommandClient['createWorkspace']>[0] {
    const name = draft.name.trim();
    const placement = draft.placement;
    const profile = draft.profile ?? null;
    return {
        ...(name.length > 0 ? { name } : {}),
        ...(placement.kind === 'group' ? { group: placement.groupID } : {}),
        ...(placement.kind === 'parent' ? { parent: placement.workspaceID } : {}),
        // The desktop's rule (`workspaces-actions.ts` createWorkspace): `default` is "no
        // assignment", the daemon's own normalization, so it is simply not sent.
        ...(profile === null || profile.length === 0 || profile === PHONE_DEFAULT_PROFILE ? {} : { profile }),
        ...(draft.repo === null
            ? {}
            : draft.worktree === null
              ? // Issue #38: one repository is where the first shell belongs.
                { path: draft.repo.path }
              : {
                    repo: draft.repo.path,
                    worktree: draft.worktree.name,
                    branch: draft.worktree.branch,
                    updateMain: draft.worktree.updateMain
                }),
        groupDefaults: false,
        focus,
        ...agentCreateFields(draft.agent)
    };
}

/**
 * Send the create, then (for a plain repository, which the create verb does not carry) associate
 * the repository with the new workspace, the same `add-repo-association` the desktop sheet sends.
 * A worktree create associates its own worktree daemon-side.
 */
export async function createPhoneWorkspace(
    commands: PhoneCreateCommands,
    draft: PhoneNewWorkspaceDraft,
    options: { readonly focus: boolean; readonly onProgress?: ((progress: WorktreeCreateProgress) => void) | undefined }
): Promise<PhoneCreateResult> {
    const input = phoneCreateInput(draft, options.focus);
    const onProgress = options.onProgress;
    let reply: CommandReply;
    try {
        reply = await (draft.worktree === null || onProgress === undefined
            ? commands.createWorkspace(input)
            : commands.createWorkspace(input, {
                  onProgress: (raw) => {
                      const progress = parseWorktreeProgress(raw);
                      if (progress !== null) onProgress(progress);
                  }
              }));
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!isOkReply(reply)) return { ok: false, error: replyError(reply) };
    const workspaceID = replyText(reply, 'workspace_id');
    if (workspaceID === undefined) return { ok: false, error: 'the host did not say which workspace it created' };
    if (draft.repo !== null && draft.worktree === null) {
        // The workspace exists either way, so a failed association does not fail the create:
        // its shell already opened in the repository, and the inspector can add it again.
        await commands.addRepoAssociation({ workspaceID, path: draft.repo.path }).catch(() => undefined);
    }
    const askedAgent = agentCreateFields(draft.agent).startAgent !== undefined;
    return { ok: true, workspaceID, agentEcho: askedAgent ? replyText(reply, 'start_agent') !== undefined : null };
}
