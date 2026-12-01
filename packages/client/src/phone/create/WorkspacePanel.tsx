/**
 * The New sheet's Workspace: today's New workspace flow (a name, where it goes, the repository it
 * starts in and, for a repository, a git worktree on its own branch), re-skinned with the kit. The
 * rules are `phone/new-workspace.ts`'s; this edits them. It starts no agent: that is the Agent
 * kind's job, and `new-workspace-agent` is not applied here (the phone's phase-1 rule).
 *
 * **An owner-directed divergence from the shipped Swift app**, like every phone rule in this
 * program (there is no Swift phone UI; `chrome/form-factor.ts` says so once for all of it).
 *
 * The workspace is made on the host it was asked for (an empty host's own button), else on the
 * host of the workspace the phone was last in, beside that workspace (§SET-011's inherited group,
 * as the desktop's sheet does). The prefill follows the desktop sheet (app-state-core.md §5.5):
 * the placement's group lends its default repository and worktree switch until the person picks a
 * repository or touches the switch, and it is re-applied when the registry arrives after the sheet
 * opened. The worktree name follows the workspace name, and the branch the worktree name, until
 * each is typed over. A refusal shows inline and keeps everything typed.
 *
 * The Profile field (device round 3) is the desktop sheet's Profile picker: `default` first, then
 * the host's `profile` lines. It opens on the profile of the workspace the phone was last in,
 * else the last one a create on that host used, else `default` (`new-workspace.ts`
 * `defaultProfile`), and a create remembers its choice for the next (`create-memory.ts`). It is
 * shown only when the host defines a profile beyond `default`: with nothing to choose it would be
 * a row of noise on a phone.
 */

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement, type RefObject } from 'react';
import { useStore } from 'zustand';

import type { StorageLike } from '../../app/config';
import { parseRepos } from '../../app/inspector';
import type { ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import type { ChromeRepo, WorktreeCreateProgress } from '../../chrome/types';
import { WORKTREE_STEP_LABELS, worktreeNameFromWorkspace, worktreePreview } from '../../chrome/worktree';
import { selectGroupForWorkspace, selectSidebarEntries } from '../../state';
import type { PhoneHostModel, PhoneWorkspaceSelection } from '../model';
import {
    TOP_PLACEMENT,
    createPhoneWorkspace,
    defaultProfile,
    livePlacement,
    parsePlacementValue,
    placementDefaults,
    placementOptions,
    placementValue,
    profileChoices,
    type PhonePlacement
} from '../new-workspace';
import { phoneStyle } from '../style';
import { readNewMemory, rememberProfile } from './create-memory';
import { Field, InlineError, SelectField, StartButton, Switch } from './parts';
import { placementPickerEntries, profilePickerOptions, repoPickerOptions } from './picker-options';

export interface WorkspacePanelProps {
    /** The host the workspace is created on. */
    readonly host: PhoneHostModel;
    /** Said under the kinds when the phone knows more than one host, so "where" is never a guess. */
    readonly showHostName: boolean;
    readonly selection: PhoneWorkspaceSelection | null;
    /** §SET-011: open in the group of the workspace the phone was last in. */
    readonly inheritGroup: boolean;
    /** The name field, which the sheet focuses inside the tap that opened it. */
    readonly nameRef: RefObject<HTMLInputElement | null>;
    /** Where the New sheet's memory lives: the profile last used on this host. */
    readonly storage?: StorageLike | null | undefined;
    readonly onCreated: (workspaceID: string) => void;
    readonly onClose: () => void;
    /** The page's light or dark, for the group colours in the Location picker. */
    readonly bucket?: ChromeBucket | undefined;
}

const EMPTY_REPOS: readonly ChromeRepo[] = [];

export function WorkspacePanel(props: WorkspacePanelProps): ReactElement {
    const { host } = props;
    const entries = useStore(host.runtime.store, selectSidebarEntries);
    const options = useMemo(() => placementOptions(entries), [entries]);
    const [repos, setRepos] = useState<readonly ChromeRepo[]>(EMPTY_REPOS);
    const storage = props.storage === undefined ? undefined : props.storage;
    const configProfiles = useStore(host.runtime.store, (state) => state.settings.value.profiles);
    // The host's home folder, so a repository's folder reads `~/code/api` in its picker.
    const home = useStore(host.runtime.store, (state) => state.daemon.info?.home ?? '');
    const profiles = useMemo(() => profileChoices(configProfiles.map((entry) => entry.name)), [configProfiles]);
    // Read once per opening, like the Agent's memory.
    const [rememberedProfile] = useState(() => readNewMemory(storage).profiles[host.key]);

    // §SET-011: beside the workspace the phone was last in, when it is on this host.
    const [initialPlacement] = useState<PhonePlacement>(() => {
        if (!props.inheritGroup || props.selection === null || props.selection.host !== host.key) return TOP_PLACEMENT;
        const group = selectGroupForWorkspace(host.runtime.store.getState(), props.selection.workspaceID);
        return group === null ? TOP_PLACEMENT : { kind: 'group', groupID: group.id };
    });

    const [name, setName] = useState('');
    const [placement, setPlacement] = useState(() => placementValue(initialPlacement));
    const [repoID, setRepoID] = useState('');
    const [repoTouched, setRepoTouched] = useState(false);
    const [worktree, setWorktree] = useState(false);
    const [updateMain, setUpdateMain] = useState(false);
    const [worktreeTouched, setWorktreeTouched] = useState(false);
    const [worktreeName, setWorktreeName] = useState<string | null>(null);
    const [branch, setBranch] = useState<string | null>(null);
    const [profileChoice, setProfileChoice] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [progress, setProgress] = useState<WorktreeCreateProgress | null>(null);
    const submitting = useRef(false);
    const mounted = useRef(true);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    // The registry is that host's, read once per opening; a failed read leaves only "None".
    useEffect(() => {
        let cancelled = false;
        host.runtime.commands.listRepos().then(
            (reply) => {
                if (!cancelled && reply['ok'] === true) setRepos(parseRepos(reply));
            },
            () => undefined
        );
        return () => {
            cancelled = true;
        };
    }, [host.runtime]);

    // A placement whose group or parent went away while the sheet was open falls back to top level.
    const live = livePlacement(parsePlacementValue(placement), options);

    // The profile: the last workspace's, else the last used on this host, else `default`.
    const lastWorkspace = useStore(host.runtime.store, (state) =>
        props.selection === null || props.selection.host !== host.key ? null : (state.daemon.state.workspaces.find((workspace) => workspace.id === props.selection?.workspaceID) ?? null)
    );
    const profile = profileChoice !== null && profiles.includes(profileChoice) ? profileChoice : defaultProfile({ choices: profiles, workspace: lastWorkspace, remembered: rememberedProfile });

    const defaults = placementDefaults(live, options, repos);
    const defaultsKey = `${defaults.repoIDs.join(',')}|${String(defaults.worktree)}`;
    const appliedDefaultsKey = useRef('|false');
    useEffect(() => {
        if (appliedDefaultsKey.current === defaultsKey) return;
        appliedDefaultsKey.current = defaultsKey;
        if (repoTouched) return;
        setRepoID(defaults.repoIDs[0] ?? '');
        if (worktreeTouched) return;
        setWorktree(defaults.worktree);
        setUpdateMain(defaults.worktree);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the defaults' content
    }, [defaultsKey]);

    const repo = repos.find((candidate) => candidate.id === repoID) ?? null;
    const makeWorktree = repo !== null && worktree;
    const followedWorktreeName = worktreeName ?? worktreeNameFromWorkspace(name);
    const followedBranch = branch ?? followedWorktreeName;
    const preview = repo === null ? null : worktreePreview({ name: followedWorktreeName, branch: followedBranch, base: repo.worktreeBase });

    // #294: start fetching the base while the person is still typing, once per repository.
    const prefetched = useRef(new Set<string>());
    useEffect(() => {
        if (!makeWorktree || !updateMain || prefetched.current.has(repo.id)) return;
        prefetched.current.add(repo.id);
        void host.runtime.commands.prefetchRepo(repo.id).catch(() => undefined);
    }, [makeWorktree, updateMain, repo, host.runtime]);

    // A refusal answers the draft that was sent: any change to the draft makes it stale, so it goes.
    useEffect(() => {
        setError(null);
    }, [name, placement, repoID, worktree, updateMain, worktreeName, branch, profile]);

    const canSubmit = !busy && name.trim().length > 0 && (!makeWorktree || preview?.valid === true);

    const submit = (event: FormEvent): void => {
        event.preventDefault();
        if (!canSubmit || submitting.current) return;
        submitting.current = true;
        setBusy(true);
        setError(null);
        setProgress(null);
        void createPhoneWorkspace(
            host.runtime.commands,
            {
                name,
                placement: live,
                repo,
                worktree: makeWorktree ? { name: followedWorktreeName, branch: followedBranch, updateMain } : null,
                profile
            },
            {
                focus: host.kind === 'origin',
                onProgress: (next) => {
                    if (mounted.current) setProgress(next);
                }
            }
        ).then((result) => {
            submitting.current = false;
            if (!result.ok) {
                if (!mounted.current) return;
                setBusy(false);
                setError(result.error);
                return;
            }
            rememberProfile(host.key, profile, storage);
            // Closed while it ran: the create finished anyway, and the person asked for it.
            props.onCreated(result.workspaceID);
            if (mounted.current) props.onClose();
        });
    };

    const running = progress?.steps.find((step) => step.status === 'running');

    return (
        // The fields scroll and Create does not: with a worktree's fields open the form is taller
        // than the sheet on a phone, and the one button that matters must not be below the fold.
        <form data-testid="phone-new-workspace-form" className="flex min-h-0 flex-1 flex-col" onSubmit={submit}>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-1 pb-4">
                {props.showHostName ? (
                    <span data-testid="phone-new-workspace-host" className="text-[13px]" style={{ color: tokens.textTertiary }}>
                        On {host.name}
                    </span>
                ) : null}
                <Field testID="phone-new-workspace-name" label="Name" value={name} placeholder="workspace name" inputRef={props.nameRef} enterKeyHint="go" onChange={setName} />
                {options.groups.length > 0 || options.parents.length > 0 ? (
                    <SelectField testID="phone-new-workspace-placement" label="Location" value={placementValue(live)} options={placementPickerEntries(options, props.bucket ?? 'dark')} onChange={setPlacement} />
                ) : null}
                {profiles.length > 1 ? (
                    <SelectField
                        testID="phone-new-workspace-profile"
                        label="Profile"
                        value={profile}
                        options={profilePickerOptions(profiles, configProfiles, home)}
                        onChange={setProfileChoice}
                    />
                ) : null}
                {repos.length > 0 ? (
                    <SelectField
                        testID="phone-new-workspace-repo"
                        label="Repository"
                        value={repo === null ? '' : repo.id}
                        options={repoPickerOptions(repos, home, 'None')}
                        onChange={(value) => {
                            setRepoTouched(true);
                            setRepoID(value);
                        }}
                    />
                ) : null}
                {repo === null ? null : (
                    <Switch
                        testID="phone-new-workspace-worktree"
                        checked={worktree}
                        onChange={(checked) => {
                            setWorktreeTouched(true);
                            setWorktree(checked);
                        }}
                    >
                        Create a git worktree
                    </Switch>
                )}
                {!makeWorktree || preview === null ? null : (
                    <div className="flex flex-col gap-4 rounded-[18px] border p-[14px]" style={{ background: phoneStyle.card, borderColor: phoneStyle.cardBorder }} data-testid="phone-new-workspace-worktree-fields">
                        <Field
                            testID="phone-new-workspace-worktree-name"
                            label="Worktree"
                            value={followedWorktreeName}
                            // Cleared, it follows the workspace name again (the desktop's rule).
                            onChange={(value) => setWorktreeName(value === '' ? null : value)}
                        />
                        <Field testID="phone-new-workspace-branch" label="Branch" value={followedBranch} onChange={(value) => setBranch(value === '' ? null : value)} />
                        <Switch
                            testID="phone-new-workspace-update-main"
                            checked={updateMain}
                            onChange={(checked) => {
                                setWorktreeTouched(true);
                                setUpdateMain(checked);
                            }}
                        >
                            Start from the latest main
                        </Switch>
                        <span data-testid="phone-new-workspace-preview" className="text-[12px] break-all" style={{ color: tokens.textTertiary }}>
                            {preview.path}
                            <br />
                            {preview.branchLine}
                        </span>
                    </div>
                )}
            </div>
            <div className="flex shrink-0 flex-col gap-2 border-t px-4 pt-[10px] pb-[10px]" style={{ borderColor: phoneStyle.cardBorder }}>
                {error === null ? null : <InlineError testID="phone-new-workspace-error">{error}</InlineError>}
                <div className="flex justify-end">
                    <StartButton
                        testID="phone-new-workspace-create"
                        type="submit"
                        label={busy ? (running === undefined ? 'Creating…' : `${WORKTREE_STEP_LABELS[running.id]}…`) : 'Create'}
                        disabled={!canSubmit}
                        busy={busy}
                    />
                </div>
            </div>
        </form>
    );
}
