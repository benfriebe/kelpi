/**
 * What New's pickers list, with the second line and the mark the kit's picker sheet has room for
 * (`kit/PickerSheet.tsx`): the system's picker could say one line per choice, so a repository was
 * a bare name and a group a bare word.
 *
 *   host        its status: the dot and the word the Settings screen uses ("reachable")
 *   group       the group's own colour; a ring for No group; a nested-under workspace wears its
 *               group's colour, so the eye sorts the list by group
 *   repository  its folder, from the home folder down (`~/code/paddock-api`)
 *   where       a workspace's avatar and its group; a new one a plus
 *   agent       the agent's glyph
 *   profile     the Claude config dir its `profile` line sets, when it sets one
 *
 * Everything here is what New already holds (the host's mirror, its settings snapshot, the
 * repository registry): nothing asks a daemon for more.
 */

import type { ReactElement } from 'react';
import { useStore } from 'zustand';

import type { WorkspaceState } from '@kelpi/daemon/store';

import { homeAbbreviated, workspaceColorHex, type ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import type { ChromeRepo } from '../../chrome/types';
import { AGENT_DISPLAY_NAMES } from '../../chrome/types';
import { PhoneGlyph } from '../glyphs';
import { Avatar, type PickerEntry, type PickerOption } from '../kit';
import type { PhoneHostModel } from '../model';
import { parsePlacementValue, placementChoices, type PhonePlacementOptions } from '../new-workspace';
import { HostDot, hostReachability } from '../parts';

/** A group's colour as a dot; with no colour (No group, a workspace at top level) a hollow ring. */
export function GroupDot(props: { readonly color: string | null }): ReactElement {
    return (
        <span
            aria-hidden
            data-group-dot={props.color ?? 'none'}
            className="block h-[12px] w-[12px] shrink-0 rounded-full"
            style={props.color === null ? { border: `1.5px solid ${tokens.textTertiary}` } : { background: props.color }}
        />
    );
}

/**
 * The placement picker's entries (the Agent's Group chip, the Workspace kind's Location field):
 * `placementChoices`' list, each with its group's colour.
 */
export function placementPickerEntries(options: PhonePlacementOptions, bucket: ChromeBucket): readonly PickerEntry[] {
    const colourOf = (groupID: string | null): string | null => {
        const group = groupID === null ? undefined : options.groups.find((candidate) => candidate.id === groupID);
        return group === undefined ? null : workspaceColorHex(group.color, bucket);
    };
    const mark = (value: string): ReactElement => {
        const placement = parsePlacementValue(value);
        if (placement.kind === 'group') return <GroupDot color={colourOf(placement.groupID)} />;
        if (placement.kind === 'parent') return <GroupDot color={colourOf(options.parents.find((parent) => parent.id === placement.workspaceID)?.groupID ?? null)} />;
        return <GroupDot color={null} />;
    };
    return placementChoices(options).map((choice) =>
        'options' in choice ? { label: choice.label, options: choice.options.map((option) => ({ ...option, mark: mark(option.value) })) } : { ...choice, mark: mark(choice.value) }
    );
}

/** A host's live status, as the dot the phone draws for a host everywhere else. */
function HostStatusMark(props: { readonly host: PhoneHostModel }): ReactElement {
    const status = useStore(props.host.runtime.store, (state) => state.ui.connection);
    return <HostDot status={status} size={10} />;
}

function HostStatusWords(props: { readonly host: PhoneHostModel }): ReactElement {
    const status = useStore(props.host.runtime.store, (state) => state.ui.connection);
    return <>{hostReachability(status)}</>;
}

export function hostPickerOptions(hosts: readonly PhoneHostModel[]): readonly PickerOption[] {
    return hosts.map((host) => ({ value: host.key, label: host.name, mark: <HostStatusMark host={host} />, detail: <HostStatusWords host={host} /> }));
}

/** Repositories by name, each with its folder from the home folder down; `none` first, named by the caller. */
export function repoPickerOptions(repos: readonly Pick<ChromeRepo, 'id' | 'name' | 'path'>[], home: string, none: string): readonly PickerOption[] {
    return [
        { value: '', label: none },
        ...repos.map((repo) => ({ value: repo.id, label: repo.name, ...(repo.path.length > 0 ? { detail: homeAbbreviated(repo.path, home) } : {}) }))
    ];
}

/** The config dir a profile's line sets for Claude Code (`profile = claude2:CLAUDE_CONFIG_DIR=~/.claude_2`). */
export function profileConfigDir(profiles: readonly { readonly name: string; readonly env: Readonly<Record<string, string>> }[], name: string, home: string): string | undefined {
    const dir = profiles.find((profile) => profile.name === name)?.env['CLAUDE_CONFIG_DIR'];
    return dir === undefined || dir.length === 0 ? undefined : homeAbbreviated(dir, home);
}

export function profilePickerOptions(
    names: readonly string[],
    profiles: readonly { readonly name: string; readonly env: Readonly<Record<string, string>> }[],
    home: string
): readonly PickerOption[] {
    return names.map((name) => {
        const dir = profileConfigDir(profiles, name, home);
        return { value: name, label: name, ...(dir === undefined ? {} : { detail: dir }) };
    });
}

export function agentPickerOptions(): readonly PickerOption[] {
    const mark = <PhoneGlyph name="agent" size={20} weight={2} />;
    return [
        { value: 'claude', label: AGENT_DISPLAY_NAMES.claude, mark },
        { value: 'codex', label: AGENT_DISPLAY_NAMES.codex, mark }
    ];
}

/** A workspace as a choice: its avatar, its name, and the group it is in. */
export function workspacePickerOption(
    workspace: Pick<WorkspaceState, 'id' | 'name' | 'color' | 'icon'>,
    input: { readonly value: string; readonly label?: string; readonly group: string | null; readonly bucket: ChromeBucket }
): PickerOption {
    return {
        value: input.value,
        label: input.label ?? workspace.name,
        mark: <Avatar workspace={workspace} bucket={input.bucket} size={24} />,
        ...(input.group === null ? {} : { detail: `in ${input.group}` })
    };
}
