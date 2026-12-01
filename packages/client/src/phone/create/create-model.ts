/**
 * The New sheet's Agent, as rules over plain data: which host, place, repository, profile and
 * agent the chips open on, and the create a new worktree sends (DESIGN.md §3.7, issue #454).
 *
 *   Host     the host of the workspace the sheet was opened for, else the session's, else the
 *            last one a start went to (`create-memory.ts`), else the workspace the phone was last
 *            in, else the origin
 *   Group    where a new worktree lands (`defaultAgentPlace`): beside the session's workspace in
 *   + Repo   a session; else where the last start on that host went, with the repository it used;
 *            else beside the workspace the phone was last in; else the host's most recently used
 *            repository. "Beside" is today's rule: that workspace's repository (else the last
 *            used, else the first), in the group whose default repository it is
 *   Where    a new worktree from main (with no repository: a new workspace), unless the sheet was
 *            opened for a workspace (the switcher's + Agent, Search's "New agent in …")
 *   Profile  `new-workspace.ts`'s `defaultProfile`: the workspace's, else the last used, else
 *            `default`
 *   Agent    `new-workspace-agent`, the default the desktop's sheet opens on ("None" reads as
 *            Claude Code here: this sheet always starts one)
 *
 * **The group and the repository follow each other until each is chosen** (device round 3: the
 * owner thinks in groups, and "couldn't find the playground group"). Choosing a group applies its
 * defaults the way the desktop sheet does (`groupSheetDefaults`, app-state-core.md §5.5): its
 * repository and its worktree switch, unless a repository was chosen by hand, which stays (the
 * desktop's `repoTouched`). Choosing a repository moves the group to the one whose default
 * repository it is (`repoGroupID`, top level when none is), unless a group was chosen by hand.
 * A group with no default repository keeps the repository in effect: the Agent's job is a
 * worktree, and "no repository" is a choice the Repo chip offers on its own.
 *
 * A new worktree is the desktop sheet's create with its Agent row filled in: the worktree and its
 * branch named after the prompt (`create-name.ts`), off the latest main, in the place above, and
 * the agent fields `agentCreateFields` builds for the desktop (`start_agent`, `agent_prompt`,
 * `send_prompt`; wire-protocol.md §6.3). With the group's worktree switch off it is the desktop's
 * plain create in the repository's checkout instead, as that group's own sheet would make it.
 */

import type { WorkspaceState } from '@kelpi/daemon/store';

import type { ChromeGroup, ChromeRepo, WorkspaceAgentRequest } from '../../chrome/types';
import {
    TOP_PLACEMENT,
    livePlacement,
    parsePlacementValue,
    placementDefaults,
    placementValue,
    type PhoneNewWorkspaceDraft,
    type PhonePlacement,
    type PhonePlacementOptions
} from '../new-workspace';
import type { PhoneNewMemory } from './create-memory';

export type PhoneCreateKind = 'agent' | 'terminal' | 'workspace';

export interface PhoneCreateIntent {
    readonly kind: PhoneCreateKind;
    /** The host to create on (an empty host's own New workspace button); else the default. */
    readonly hostKey?: string | null | undefined;
    /** Start the agent in a new tab of this workspace: the switcher's + Agent, Search's actions. */
    readonly workspace?: { readonly hostKey: string; readonly workspaceID: string } | null | undefined;
}

/** Where an agent starts: a new workspace (a worktree when there is a repository), or a new tab of one. */
export type PhoneAgentWhere = { readonly kind: 'new' } | { readonly kind: 'existing'; readonly workspaceID: string };

export type PhoneAgentKind = WorkspaceAgentRequest['kind'];

/** The host the Agent opens on. */
export function defaultCreateHost(input: {
    readonly intent: PhoneCreateIntent;
    readonly hostKeys: readonly string[];
    /** The workspace the phone was last in (the session's, when one is on screen). */
    readonly selection: { readonly host: string } | null;
    readonly inSession: boolean;
    readonly memory: Pick<PhoneNewMemory, 'host'>;
}): string {
    const known = (key: string | null | undefined): key is string => key !== null && key !== undefined && input.hostKeys.includes(key);
    const { intent } = input;
    if (known(intent.workspace?.hostKey)) return intent.workspace.hostKey;
    if (known(intent.hostKey)) return intent.hostKey;
    if (input.inSession && known(input.selection?.host)) return input.selection.host;
    if (known(input.memory.host)) return input.memory.host;
    if (known(input.selection?.host)) return input.selection.host;
    return input.hostKeys[0] ?? '';
}

/** The repository the Repo chip opens on, as a registry id; null for none. */
export function defaultRepoID(input: {
    readonly repos: readonly ChromeRepo[];
    /** The workspace the phone was last in, when it is on this host. */
    readonly workspace: Pick<WorkspaceState, 'repoAssociations'> | null;
    /** The last repository a start used on this host. */
    readonly remembered: string | null;
}): string | null {
    const has = (id: string | null | undefined): id is string => id !== null && id !== undefined && input.repos.some((repo) => repo.id === id);
    for (const association of input.workspace?.repoAssociations ?? []) if (has(association.repoID)) return association.repoID;
    if (has(input.remembered)) return input.remembered;
    return input.repos[0]?.id ?? null;
}

/**
 * The group a new worktree of `repoID` goes in: the group whose default repository it is. When
 * several are, the group of the workspace the phone was last in wins, else the first in the
 * sidebar. Null when no group has it.
 */
export function repoGroupID(repoID: string | null, groups: readonly ChromeGroup[], preferredGroupID: string | null): string | null {
    if (repoID === null) return null;
    const owning = groups.filter((group) => group.repoID === repoID);
    if (owning.length === 0) return null;
    return owning.find((group) => group.id === preferredGroupID)?.id ?? owning[0]?.id ?? null;
}

/** Where a new worktree goes, and what it is a worktree of. */
export interface PhoneAgentPlace {
    readonly placement: PhonePlacement;
    /** A registry id; null for no repository (a plain new workspace). */
    readonly repoID: string | null;
}

/** The workspace a default is taken beside: its repositories and the group it sits in. */
export interface PhoneAgentNeighbour {
    readonly repoAssociations: WorkspaceState['repoAssociations'];
    readonly groupID: string | null;
}

/** Today's rule, beside a workspace: its repository (else the last used, else the first), in that repository's group. */
function besidePlace(input: {
    readonly options: PhonePlacementOptions;
    readonly repos: readonly ChromeRepo[];
    readonly workspace: PhoneAgentNeighbour | null;
    readonly rememberedRepo: string | null;
}): PhoneAgentPlace {
    const repoID = defaultRepoID({ repos: input.repos, workspace: input.workspace, remembered: input.rememberedRepo });
    const groupID = repoGroupID(repoID, input.options.groups, input.workspace?.groupID ?? null);
    return { placement: groupID === null ? TOP_PLACEMENT : { kind: 'group', groupID }, repoID };
}

/**
 * Where a new worktree goes when nothing has been chosen, as the host rule orders its sources (a
 * session first, then memory, then the workspace the phone was last in):
 *
 *   1. in a session on this host: beside the workspace on screen (today's rule);
 *   2. where the last start on this host went (device round 3: "the next New opens where the
 *      last one went"), while that group or parent still exists: that place, with the repository
 *      it used, else the place's group's default repository, else the first;
 *   3. beside the workspace the phone was last in, on this host;
 *   4. the host's most recently used repository (or the last used), in its group.
 *
 * The bottom bar's New lives on the roots, so 2 is what it opens on once a start has been made;
 * a sheet raised over a session (Search's "New agent") keeps to the session's own place.
 */
export function defaultAgentPlace(input: {
    readonly options: PhonePlacementOptions;
    readonly repos: readonly ChromeRepo[];
    /** The workspace the phone was last in, when it is on this host. */
    readonly workspace: PhoneAgentNeighbour | null;
    /** Opened over that workspace's session. */
    readonly inSession: boolean;
    /** The last start on this host: its `placementValue` and its repository. */
    readonly remembered: { readonly place: string | null | undefined; readonly repoID: string | null | undefined };
}): PhoneAgentPlace {
    const rememberedRepo = input.remembered.repoID ?? null;
    if (input.inSession && input.workspace !== null) return besidePlace({ ...input, rememberedRepo });
    const place = input.remembered.place;
    if (place !== null && place !== undefined && place.length > 0) {
        const parsed = parsePlacementValue(place);
        // A remembered place that names something gone is no place: the next source decides.
        if (placementValue(livePlacement(parsed, input.options)) === placementValue(parsed)) {
            const listed = (id: string | null | undefined): id is string => id !== null && id !== undefined && input.repos.some((repo) => repo.id === id);
            const groupRepo = placementDefaults(parsed, input.options, input.repos).repoIDs[0];
            const repoID = listed(rememberedRepo) ? rememberedRepo : listed(groupRepo) ? groupRepo : (input.repos[0]?.id ?? null);
            return { placement: parsed, repoID };
        }
    }
    return besidePlace({ ...input, rememberedRepo });
}

/**
 * The Group chip's choice (see the header): the place moves, and the repository takes the group's
 * default (§5.5's prefill) unless one was chosen by hand (`repoTouched`, the desktop's rule) or the
 * group has none the registry lists, when the repository in effect stays.
 */
export function chooseAgentGroup(
    current: PhoneAgentPlace,
    placement: PhonePlacement,
    context: { readonly options: PhonePlacementOptions; readonly repos: readonly ChromeRepo[]; readonly repoTouched: boolean }
): PhoneAgentPlace {
    if (context.repoTouched) return { placement, repoID: current.repoID };
    const groupRepo = placementDefaults(placement, context.options, context.repos).repoIDs[0];
    return { placement, repoID: groupRepo ?? current.repoID };
}

/**
 * The Repo chip's choice: the repository moves, and the group follows it to the one whose default
 * repository it is (`repoGroupID`, top level when none is), unless a group was chosen by hand
 * (`placeTouched`), when the place stays: both were chosen, and both are kept.
 */
export function chooseAgentRepo(
    current: PhoneAgentPlace,
    repoID: string | null,
    context: { readonly options: PhonePlacementOptions; readonly placeTouched: boolean; readonly preferredGroupID: string | null }
): PhoneAgentPlace {
    if (context.placeTouched) return { placement: current.placement, repoID };
    const groupID = repoGroupID(repoID, context.options.groups, context.preferredGroupID);
    return { placement: groupID === null ? TOP_PLACEMENT : { kind: 'group', groupID }, repoID };
}

/**
 * Whether a new workspace of the place's repository is a git worktree, until the person sets the
 * switch: the group's worktree switch when the repository is that group's default (§5.5, as the
 * desktop sheet prefills it), else yes, a worktree, which is what the Agent has always made.
 */
export function agentWorktreeDefault(place: PhoneAgentPlace, options: PhonePlacementOptions, repos: readonly ChromeRepo[]): boolean {
    if (place.repoID === null) return false;
    const defaults = placementDefaults(place.placement, options, repos);
    return defaults.repoIDs[0] === place.repoID ? defaults.worktree : true;
}

/** `new-workspace-agent` as this sheet reads it: "None" is Claude Code, the agent it always starts. */
export function defaultAgentKind(setting: string | null | undefined): PhoneAgentKind {
    return setting === 'codex' ? 'codex' : 'claude';
}

/** Where the Agent opens: the workspace the sheet was opened for, else a new one. */
export function defaultAgentWhere(intent: PhoneCreateIntent, hostKey: string, workspaceIDs: readonly string[]): PhoneAgentWhere {
    const target = intent.workspace;
    if (target !== null && target !== undefined && target.hostKey === hostKey && workspaceIDs.includes(target.workspaceID)) {
        return { kind: 'existing', workspaceID: target.workspaceID };
    }
    return { kind: 'new' };
}

/** The repositories a registry lists, most recently used first (the store's `lastAccessedAt`). */
export function sortedRepos<T extends ChromeRepo & { readonly lastAccessedAt?: number | undefined }>(repos: readonly T[]): readonly T[] {
    return [...repos].sort((a, b) => (b.lastAccessedAt ?? 0) - (a.lastAccessedAt ?? 0) || a.name.localeCompare(b.name));
}

/** The create a new agent worktree sends: the desktop sheet's, with its Agent row filled in. */
export function agentWorkspaceDraft(input: {
    /** The workspace's name: the prompt's slug, or what the person typed over it. */
    readonly name: string;
    readonly branch: string;
    readonly repo: ChromeRepo | null;
    /** A git worktree of the repository (the default), or the repository's own checkout. */
    readonly worktree?: boolean | undefined;
    readonly updateMain: boolean;
    readonly placement: PhonePlacement;
    readonly agent: WorkspaceAgentRequest;
    /** The profile its panes spawn under; `default` (or none) sends nothing. */
    readonly profile?: string | null | undefined;
}): PhoneNewWorkspaceDraft {
    return {
        name: input.name,
        placement: input.placement,
        repo: input.repo,
        worktree: input.repo === null || input.worktree === false ? null : { name: input.name, branch: input.branch, updateMain: input.updateMain },
        agent: input.agent,
        profile: input.profile ?? null
    };
}
