/**
 * The New sheet's Agent, as rules over plain data: which host, repository, place and agent the
 * chips open on, and the create a new worktree sends (DESIGN.md §3.7, issue #454).
 *
 *   Host   the host of the workspace the sheet was opened for, else the session's, else the last
 *          one a start went to (`create-memory.ts`), else the workspace the phone was last in,
 *          else the origin
 *   Repo   the current workspace's repository, else the last one used on that host, else the
 *          host's most recently used registered repository; none when the host has none
 *   Where  a new worktree from main (with no repository: a new workspace), unless the sheet was
 *          opened for a workspace (the switcher's + Agent, Search's "New agent in …")
 *   Agent  `new-workspace-agent`, the default the desktop's sheet opens on ("None" reads as
 *          Claude Code here: this sheet always starts one)
 *
 * A new worktree is the desktop sheet's create with its Agent row filled in: the worktree and its
 * branch named after the prompt (`create-name.ts`), off the latest main, in the group whose
 * default repository it is, and the agent fields `agentCreateFields` builds for the desktop
 * (`start_agent`, `agent_prompt`, `send_prompt`; wire-protocol.md §6.3).
 */

import type { WorkspaceState } from '@kelpi/daemon/store';

import type { ChromeGroup, ChromeRepo, WorkspaceAgentRequest } from '../../chrome/types';
import { TOP_PLACEMENT, type PhoneNewWorkspaceDraft } from '../new-workspace';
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
    readonly updateMain: boolean;
    readonly groupID: string | null;
    readonly agent: WorkspaceAgentRequest;
}): PhoneNewWorkspaceDraft {
    return {
        name: input.name,
        placement: input.groupID === null ? TOP_PLACEMENT : { kind: 'group', groupID: input.groupID },
        repo: input.repo,
        worktree: input.repo === null ? null : { name: input.name, branch: input.branch, updateMain: input.updateMain },
        agent: input.agent
    };
}
