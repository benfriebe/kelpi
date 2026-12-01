/**
 * The New sheet's Agent (DESIGN.md §3.7, prototype Create.dc.html, issue #454): a large prompt
 * field, then chips for the host, the group, the repository, where the agent starts, which agent
 * and which profile, a "Send the prompt now" switch, and Start.
 *
 *   - **A new worktree** (the default) is one `workspace-create` with the desktop sheet's agent
 *     fields (#452: `start_agent`, `agent_prompt`, `send_prompt`), named after the prompt
 *     (`create-name.ts`), off the latest main, in the group the Group chip names, under the
 *     profile the Profile chip names. The daemon starts the agent and delivers the prompt; what
 *     became of it arrives on `agent-launch` (`undelivered.ts`).
 *   - **This workspace / an existing one** opens a new tab there and starts the agent in it from
 *     the phone (`openPhoneAgentTab`, the way `new-pane.ts` starts one in a new pane), then hands
 *     the prompt to the agent once its input is there: pasted and sent, or pasted unsent. The tab
 *     is that workspace's, in its group and under its profile, so those two chips (and the
 *     repository's) say what it has and cannot be changed from here.
 *
 * The session it lands in is pushed as soon as there is one. Errors before anything exists show
 * here, and the sheet keeps everything typed; a prompt that could not be delivered afterwards
 * comes back as the draft and as a toast whose tap copies it.
 *
 * **Device round 3** (the owner, on an Android phone): "I couldn't find the playground group",
 * so the Group chip names where a new worktree lands and choosing a group brings its repository
 * and worktree switch (`create-model.ts` has the follow rule); a `default` profile whose login had
 * expired started every agent "Not logged in", so the Profile chip; and the Where chip's editor
 * no longer puts the caret in the name: the keyboard it raised covered the editor and the chips
 * the person had tapped to see. The editor opens scrolled into view, the keyboard down, and its
 * fields take the caret only when tapped.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type RefObject } from 'react';
import { useStore } from 'zustand';

import { sidebarWorkspaceOrder } from '@kelpi/daemon/store';

import type { StorageLike } from '../../app/config';
import { parseRepos } from '../../app/inspector';
import type { ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import { AGENT_DISPLAY_NAMES, type ChromeRepo, type WorkspaceAgentRequest, type WorktreeCreateProgress } from '../../chrome/types';
import { WORKTREE_STEP_LABELS, worktreePreview } from '../../chrome/worktree';
import { noteAgentCreateSent, reportAgentStartUnsupported, selectGroupForWorkspace, selectSidebarEntries, type KelpiStoreApi } from '../../state';
import { PhoneGlyph } from '../glyphs';
import type { PhoneHostModel, PhoneWorkspaceSelection } from '../model';
import { openPhoneAgentTab } from '../new-pane';
import {
    PHONE_DEFAULT_PROFILE,
    createPhoneWorkspace,
    defaultProfile,
    livePlacement,
    parsePlacementValue,
    placementGroupID,
    placementOptions,
    placementValue,
    placementWords,
    profileChoices,
    workspaceProfile,
    type PhonePlacement
} from '../new-workspace';
import { phoneStyle } from '../style';
import { readNewMemory, rememberStart, restoreNewDraft, writeNewDraft } from './create-memory';
import {
    agentWorkspaceDraft,
    agentWorktreeDefault,
    chooseAgentGroup,
    chooseAgentRepo,
    defaultAgentKind,
    defaultAgentPlace,
    defaultAgentWhere,
    defaultCreateHost,
    sortedRepos,
    type PhoneAgentKind,
    type PhoneAgentPlace,
    type PhoneAgentWhere,
    type PhoneCreateIntent
} from './create-model';
import { promptSlug, uniqueName } from './create-name';
import { ButtonChip, Field, InlineError, SelectChip, StartButton, Switch, type PickerEntry } from './parts';
import { agentPickerOptions, hostPickerOptions, placementPickerEntries, profilePickerOptions, repoPickerOptions, workspacePickerOption } from './picker-options';
import { beginStart, useStartInFlight } from './in-flight';
import { offerPhonePrompt, offerPromptOfFailedStart, watchAgentLaunch } from './undelivered';

export interface AgentPanelProps {
    readonly intent: PhoneCreateIntent;
    readonly hosts: readonly PhoneHostModel[];
    readonly selection: PhoneWorkspaceSelection | null;
    readonly inSession: boolean;
    readonly originStore: KelpiStoreApi;
    readonly storage: StorageLike | null | undefined;
    /** The prompt field, which the sheet focuses inside the tap that opened it. */
    readonly promptRef: RefObject<HTMLTextAreaElement | null>;
    readonly onOpenWorkspace: (hostKey: string, workspaceID: string) => void;
    readonly onOpenPane: (hostKey: string, workspaceID: string, paneID: string) => void;
    readonly onClose: () => void;
    /** The page's light or dark, for the marks in the pickers (a group's colour, an avatar). */
    readonly bucket?: ChromeBucket | undefined;
}

const NEW_VALUE = 'new';
const EXISTING_PREFIX = 'workspace:';
const EMPTY_REGISTRY: readonly ChromeRepo[] = [];

function whereValue(where: PhoneAgentWhere): string {
    return where.kind === 'new' ? NEW_VALUE : `${EXISTING_PREFIX}${where.workspaceID}`;
}

/** A textarea as tall as its text: the field grows with the prompt, and the panel scrolls past it. */
function useAutoHeight(ref: RefObject<HTMLTextAreaElement | null>, value: string): void {
    useLayoutEffect(() => {
        const field = ref.current;
        if (field === null) return;
        field.style.height = 'auto';
        if (field.scrollHeight > 0) field.style.height = `${String(field.scrollHeight)}px`;
    }, [ref, value]);
}

/**
 * Give up the caret if a text field has it, so a phone's keyboard goes down. A tap on a button
 * does not always take the focus itself (iOS leaves it in the field), so the field is told.
 */
function dropTextFocus(): void {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) active.blur();
}

/** What the person has chosen of the place, once they have touched the Group or Repo chip. */
interface PlaceChoice {
    readonly place: PhoneAgentPlace;
    readonly placeTouched: boolean;
    readonly repoTouched: boolean;
}

export function AgentPanel(props: AgentPanelProps): ReactElement {
    const { hosts, selection, storage } = props;
    const storageArg = storage === undefined ? undefined : storage;
    // Read once per opening: a draft typed in another tab must not jump into this field mid-word.
    const [memory] = useState(() => readNewMemory(storageArg));
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    // ── host ──
    const hostKeys = useMemo(() => hosts.map((host) => host.key), [hosts]);
    const [hostKey, setHostKey] = useState(() => defaultCreateHost({ intent: props.intent, hostKeys, selection, inSession: props.inSession, memory }));
    const host = hosts.find((candidate) => candidate.key === hostKey) ?? hosts[0];
    if (host === undefined) throw new Error('the New sheet needs a host');
    const store = host.runtime.store;
    const daemonState = useStore(store, (state) => state.daemon.state);
    const entries = useStore(store, selectSidebarEntries);
    const agentSetting = useStore(store, (state) => state.settings.value.general.newWorkspaceAgent);
    const configProfiles = useStore(store, (state) => state.settings.value.profiles);
    // The host's home folder, so a repository's folder reads `~/code/api` in its picker.
    const home = useStore(store, (state) => state.daemon.info?.home ?? '');
    const bucket = props.bucket ?? 'dark';
    const options = useMemo(() => placementOptions(entries), [entries]);
    const workspaces = useMemo(() => {
        const byID = new Map(daemonState.workspaces.map((workspace) => [workspace.id, workspace]));
        return sidebarWorkspaceOrder(daemonState)
            .map((id) => byID.get(id))
            .filter((workspace): workspace is NonNullable<typeof workspace> => workspace !== undefined);
    }, [daemonState]);
    const sessionHere = props.inSession && selection !== null && selection.host === host.key ? selection.workspaceID : null;
    const lastHere = selection !== null && selection.host === host.key ? (workspaces.find((workspace) => workspace.id === selection.workspaceID) ?? null) : null;
    const groupOf = (workspaceID: string): { readonly id: string; readonly name: string } | null => selectGroupForWorkspace(store.getState(), workspaceID);
    const lastHereGroupID = lastHere === null ? null : (groupOf(lastHere.id)?.id ?? null);

    // ── repositories: the mirror's registry at once, the host's `repo-registry` for worktree bases ──
    const [registry, setRegistry] = useState<{ readonly host: string; readonly repos: readonly ChromeRepo[] } | null>(null);
    useEffect(() => {
        let cancelled = false;
        host.runtime.commands.listRepos().then(
            (reply) => {
                if (!cancelled && reply['ok'] === true) setRegistry({ host: host.key, repos: parseRepos(reply) });
            },
            () => undefined
        );
        return () => {
            cancelled = true;
        };
    }, [host]);
    const repos = useMemo(() => {
        const mirror = sortedRepos(daemonState.repos.map((repo) => ({ id: repo.id, name: repo.name, path: repo.path, worktreeBase: '', lastAccessedAt: repo.lastAccessedAt })));
        const listed = registry?.host === host.key ? registry.repos : EMPTY_REGISTRY;
        if (listed.length === 0) return mirror;
        // The mirror's order (most recently used first), with the registry's worktree bases.
        const bases = new Map(listed.map((repo) => [repo.id, repo]));
        const merged = mirror.map((repo) => ({ ...repo, worktreeBase: bases.get(repo.id)?.worktreeBase ?? '' }));
        for (const repo of listed) if (!merged.some((entry) => entry.id === repo.id)) merged.push({ ...repo, lastAccessedAt: 0 });
        return merged;
    }, [daemonState.repos, registry, host.key]);

    // ── place: the group and the repository, each following the other until chosen ──
    const fallbackPlace = defaultAgentPlace({
        options,
        repos,
        workspace: lastHere === null ? null : { repoAssociations: lastHere.repoAssociations, groupID: lastHereGroupID },
        inSession: sessionHere !== null,
        remembered: { place: memory.places[host.key], repoID: memory.repos[host.key] }
    });
    const [placeChoice, setPlaceChoice] = useState<PlaceChoice | null>(null);
    const place: PhoneAgentPlace = placeChoice === null ? fallbackPlace : { placement: livePlacement(placeChoice.place.placement, options), repoID: placeChoice.place.repoID };
    const placement = place.placement;
    const repo = repos.find((candidate) => candidate.id === place.repoID) ?? null;
    const chooseGroup = (next: PhonePlacement): void => {
        const touched = { placeTouched: true, repoTouched: placeChoice?.repoTouched ?? false };
        setPlaceChoice({ ...touched, place: chooseAgentGroup(place, next, { options, repos, repoTouched: touched.repoTouched }) });
    };
    const chooseRepo = (repoID: string | null): void => {
        const touched = { placeTouched: placeChoice?.placeTouched ?? false, repoTouched: true };
        setPlaceChoice({
            ...touched,
            place: chooseAgentRepo(place, repoID, { options, placeTouched: touched.placeTouched, preferredGroupID: placementGroupID(placement, options) ?? lastHereGroupID })
        });
    };

    // ── where ──
    const [whereChoice, setWhereChoice] = useState<PhoneAgentWhere | null>(null);
    const where: PhoneAgentWhere = (() => {
        const chosen = whereChoice ?? defaultAgentWhere(props.intent, host.key, workspaces.map((workspace) => workspace.id));
        // A workspace that went away while the sheet was open falls back to a new one.
        return chosen.kind === 'existing' && !workspaces.some((workspace) => workspace.id === chosen.workspaceID) ? { kind: 'new' } : chosen;
    })();
    const existing = where.kind === 'existing' ? (workspaces.find((workspace) => workspace.id === where.workspaceID) ?? null) : null;
    const [editingWhere, setEditingWhere] = useState(false);
    const editorRef = useRef<HTMLDivElement | null>(null);

    // ── agent, prompt, send ──
    const [agentChoice, setAgentChoice] = useState<PhoneAgentKind | null>(null);
    const agent = agentChoice ?? defaultAgentKind(agentSetting);
    const agentName = AGENT_DISPLAY_NAMES[agent];
    const [prompt, setPrompt] = useState(memory.draft);
    const [send, setSend] = useState(true);

    // ── profile: the workspace's, else the last used here, else `default` ──
    const profiles = useMemo(() => profileChoices(configProfiles.map((entry) => entry.name)), [configProfiles]);
    const [profileChoice, setProfileChoice] = useState<string | null>(null);
    const newProfile =
        profileChoice !== null && profiles.includes(profileChoice) ? profileChoice : defaultProfile({ choices: profiles, workspace: lastHere, remembered: memory.profiles[host.key] });
    const profile = existing === null ? newProfile : workspaceProfile(existing);
    // Nothing to choose and nothing to say: a host with no profiles of its own keeps the row short.
    const showProfile = profiles.length > 1 || profile !== PHONE_DEFAULT_PROFILE;

    // ── names: the prompt's slug until typed over; the branch follows the name ──
    const [nameTyped, setNameTyped] = useState<string | null>(null);
    const [branchTyped, setBranchTyped] = useState<string | null>(null);
    const [updateMain, setUpdateMain] = useState(true);
    const [worktreeChoice, setWorktreeChoice] = useState<boolean | null>(null);
    const worktree = repo !== null && (worktreeChoice ?? agentWorktreeDefault({ placement, repoID: repo.id }, options, repos));
    const takenNames = useMemo(() => daemonState.workspaces.map((workspace) => workspace.name), [daemonState.workspaces]);
    const name = nameTyped ?? uniqueName(promptSlug(prompt), takenNames);
    const branch = branchTyped ?? name;
    const preview = repo === null || !worktree ? null : worktreePreview({ name, branch, base: repo.worktreeBase });
    const placeWords = placementWords(placement, options);

    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [progress, setProgress] = useState<WorktreeCreateProgress | null>(null);
    const submitting = useRef(false);

    // A refusal answers the start that was asked for: any change to it makes the words stale.
    const placeKey = placementValue(placement);
    useEffect(() => {
        setError(null);
    }, [hostKey, placeKey, repo?.id, where.kind, existing?.id, agent, prompt, send, nameTyped, branchTyped, updateMain, worktree, profile]);

    // #294: a worktree off the latest main starts fetching while the prompt is still being written.
    const prefetched = useRef(new Set<string>());
    useEffect(() => {
        if (where.kind !== 'new' || repo === null || !worktree || !updateMain || prefetched.current.has(`${host.key}/${repo.id}`)) return;
        prefetched.current.add(`${host.key}/${repo.id}`);
        void host.runtime.commands.prefetchRepo(repo.id).catch(() => undefined);
    }, [where.kind, repo, worktree, updateMain, host]);

    // The editor opens to be read: scrolled into view, with no field taking the caret (above).
    useLayoutEffect(() => {
        const editor = editorRef.current;
        if (editingWhere && editor !== null && typeof editor.scrollIntoView === 'function') editor.scrollIntoView({ block: 'nearest' });
    }, [editingWhere]);

    const promptBlank = prompt.trim().length === 0;
    const nameUsable = where.kind !== 'new' || !worktree ? name.trim().length > 0 : preview?.valid === true;
    // A new workspace is named after its prompt, so it needs one (or a typed name); a new tab does not.
    // A start this page has under way (this sheet's, or one a closed sheet left running): Start waits for it.
    const inFlight = useStartInFlight();
    const canStart = !busy && inFlight === null && nameUsable && (where.kind === 'existing' || !promptBlank || nameTyped !== null);

    useAutoHeight(props.promptRef, prompt);

    const onPrompt = (value: string): void => {
        setPrompt(value);
        writeNewDraft(value, storageArg);
    };

    /**
     * Start. The prompt stays the draft until it has been delivered (or handed to the daemon that
     * delivers it), so a page that dies meanwhile loses nothing; `beginStart` keeps a sheet opened
     * again in that time from starting the same prompt twice.
     */
    const start = (): void => {
        if (!canStart || submitting.current) return;
        submitting.current = true;
        setBusy(true);
        setError(null);
        setProgress(null);
        const request: WorkspaceAgentRequest = { kind: agent, prompt, send };
        const startedOn = host;

        if (where.kind === 'existing') {
            const workspaceID = where.workspaceID;
            // The tab is the workspace's, in its place and under its profile: nothing was chosen to remember.
            const remembered = { host: startedOn.key, repoID: null };
            const end = beginStart({ label: `Starting ${agentName} in ${existingName === '' ? 'a new tab' : existingName}` });
            void openPhoneAgentTab(
                { runtime: startedOn.runtime, workspaceID },
                request,
                {
                    onTab: (paneID) => {
                        props.onOpenPane(startedOn.key, workspaceID, paneID);
                        if (mounted.current) props.onClose();
                    }
                }
            ).then((result) => {
                submitting.current = false;
                end();
                if (result.ok) {
                    rememberStart(remembered, storageArg);
                    return;
                }
                if (!result.opened) {
                    if (mounted.current) {
                        setBusy(false);
                        setError(result.error);
                    } else {
                        offerPromptOfFailedStart(props.originStore, { kind: agent, prompt, error: result.error, newWorkspace: false }, { storage: storageArg });
                    }
                    return;
                }
                offerPhonePrompt(props.originStore, { kind: agent, prompt, paneID: result.paneID, workspaceID, outcome: result.outcome, reason: result.reason }, { storage: storageArg });
            });
            return;
        }

        const remembered = { host: startedOn.key, repoID: repo?.id ?? null, place: placementValue(placement), profile };
        const sentAt = Date.now();
        const end = beginStart({ label: `Starting ${agentName} in a new ${worktree ? 'worktree' : 'workspace'}` });
        void createPhoneWorkspace(startedOn.runtime.commands, agentWorkspaceDraft({ name, branch, repo, worktree, updateMain, placement, agent: request, profile }), {
            focus: startedOn.kind === 'origin',
            onProgress: (next) => {
                if (mounted.current) setProgress(next);
            }
        }).then((result) => {
            submitting.current = false;
            end();
            if (!result.ok) {
                if (mounted.current) {
                    setBusy(false);
                    setError(result.error);
                } else {
                    // Cancelled while it ran, and then refused: nobody saw the error, so say it.
                    offerPromptOfFailedStart(props.originStore, { kind: agent, prompt, error: result.error, newWorkspace: true }, { storage: storageArg });
                }
                return;
            }
            rememberStart(remembered, storageArg);
            if (result.agentEcho === false) {
                // #452's R8: a daemon that predates agent starts made a plain workspace.
                restoreNewDraft(prompt, storageArg);
                reportAgentStartUnsupported(props.originStore, request, result.workspaceID);
            } else if (result.agentEcho === true) {
                noteAgentCreateSent(startedOn.runtime.store, result.workspaceID, sentAt);
                if (request.prompt.trim().length > 0) watchAgentLaunch({ runtime: startedOn.runtime, isOrigin: startedOn.kind === 'origin' }, props.originStore, result.workspaceID, { storage: storageArg });
            }
            // Closed while it ran: the create finished anyway, and the person asked for it.
            props.onOpenWorkspace(startedOn.key, result.workspaceID);
            if (mounted.current) props.onClose();
        });
    };

    // ── the chips' words ──
    const otherWorkspaces = workspaces.filter((workspace) => workspace.id !== sessionHere);
    const existingName = existing?.name ?? '';
    const newLabel = repo === null ? 'a new workspace' : !worktree ? 'new workspace in its checkout' : updateMain ? 'new worktree from main' : 'new worktree from its checkout';
    const whereDisplay = where.kind === 'new' ? newLabel : where.workspaceID === sessionHere ? 'this workspace' : existingName;
    const whereOptions: PickerEntry[] = [
        {
            value: NEW_VALUE,
            label: repo === null ? 'A new workspace' : !worktree ? 'A new workspace in its checkout' : 'A new worktree from main',
            mark: <PhoneGlyph name="plus" size={20} weight={2} />,
            ...(repo === null ? {} : { detail: `of ${repo.name}` })
        }
    ];
    const here = sessionHere === null ? undefined : workspaces.find((workspace) => workspace.id === sessionHere);
    if (here !== undefined) {
        whereOptions.push(workspacePickerOption(here, { value: `${EXISTING_PREFIX}${here.id}`, label: `This workspace (${here.name})`, group: groupOf(here.id)?.name ?? null, bucket }));
    }
    if (otherWorkspaces.length > 0) {
        whereOptions.push({
            label: 'An existing workspace',
            options: otherWorkspaces.map((workspace) => workspacePickerOption(workspace, { value: `${EXISTING_PREFIX}${workspace.id}`, group: groupOf(workspace.id)?.name ?? null, bucket }))
        });
    }
    // An existing workspace's chips say what it has: its group, its repository, its profile.
    const existingRepo =
        existing === null ? null : (existing.repoAssociations.map((association) => repos.find((candidate) => candidate.id === association.repoID)).find((candidate) => candidate !== undefined) ?? null);
    const groupChip = existing === null ? placeWords : { label: 'group', display: groupOf(existing.id)?.name ?? 'none' };
    const repoChip = existing === null ? repo : existingRepo;
    const profileOptions = profilePickerOptions(profiles.includes(profile) ? profiles : [...profiles, profile], configProfiles, home);
    const running = progress?.steps.find((step) => step.status === 'running');
    const startLabel = busy ? (running === undefined ? 'Starting…' : `${WORKTREE_STEP_LABELS[running.id]}…`) : 'Start';
    const hint =
        where.kind === 'new'
            ? !worktree
                ? 'Names the new workspace. Edit it with the chips below.'
                : 'Becomes the branch name and the workspace name. Edit either with the chips below.'
            : `${agentName} starts in a new tab of ${whereDisplay === 'this workspace' ? 'this workspace' : existingName}.`;

    return (
        <div data-testid="phone-create-agent" className="flex min-h-0 flex-1 flex-col">
            <div
                className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4"
                // The empty room under the prompt is the prompt's too: a tap there puts the caret in it.
                onClick={(event) => {
                    if (event.target === event.currentTarget) props.promptRef.current?.focus();
                }}
            >
                <textarea
                    ref={props.promptRef}
                    data-testid="phone-create-prompt"
                    aria-label="Prompt"
                    placeholder={`What should ${agentName} do?`}
                    rows={3}
                    // As tall as its text (`useAutoHeight`), so the hint sits right under it.
                    className="min-h-[96px] w-full shrink-0 resize-none overflow-hidden bg-transparent text-[18px] leading-[1.45] outline-none"
                    style={{ color: tokens.textPrimary }}
                    value={prompt}
                    autoCapitalize="sentences"
                    autoCorrect="on"
                    spellCheck
                    enterKeyHint="enter"
                    onChange={(event) => onPrompt(event.target.value)}
                />
                <p data-testid="phone-create-hint" className="m-0 mt-[10px] mb-3 shrink-0 text-[13px] leading-snug" style={{ color: tokens.textTertiary }}>
                    {hint}
                </p>
                {editingWhere ? (
                    <div
                        ref={editorRef}
                        data-testid="phone-create-where-editor"
                        // The bottom margin keeps the editor's last line off the footer's border when scrolled into view.
                        className="mb-3 flex shrink-0 scroll-mb-3 flex-col gap-3 rounded-[18px] border p-[14px]"
                        style={{ background: phoneStyle.card, borderColor: phoneStyle.cardBorder }}
                    >
                        <div className="flex">
                            <SelectChip
                                testID="phone-create-where-place"
                                label="in"
                                display={whereDisplay}
                                ariaLabel="Where the agent starts"
                                value={whereValue(where)}
                                options={whereOptions}
                                onChange={(value) => setWhereChoice(value === NEW_VALUE ? { kind: 'new' } : { kind: 'existing', workspaceID: value.slice(EXISTING_PREFIX.length) })}
                            />
                        </div>
                        {where.kind === 'new' ? (
                            <>
                                <Field
                                    testID="phone-create-name"
                                    label={worktree ? 'Workspace and worktree' : 'Workspace'}
                                    value={name}
                                    // Cleared, it follows the prompt again.
                                    onChange={(value) => setNameTyped(value === '' ? null : value)}
                                />
                                {repo === null ? null : (
                                    <Switch testID="phone-create-worktree" checked={worktree} onChange={setWorktreeChoice}>
                                        Create a git worktree
                                    </Switch>
                                )}
                                {repo === null || !worktree ? null : (
                                    <>
                                        <Field testID="phone-create-branch" label="Branch" value={branch} onChange={(value) => setBranchTyped(value === '' ? null : value)} />
                                        <Switch testID="phone-create-update-main" checked={updateMain} onChange={setUpdateMain}>
                                            Start from the latest main
                                        </Switch>
                                        {preview === null || repo.worktreeBase === '' ? null : (
                                            <span data-testid="phone-create-preview" className="text-[12px] break-all" style={{ color: tokens.textTertiary }}>
                                                {preview.path}
                                                <br />
                                                {preview.branchLine}
                                                {placement.kind === 'top' ? null : (
                                                    <>
                                                        <br />
                                                        {placement.kind === 'group' ? `in ${placeWords.display}` : `under ${placeWords.display}`}
                                                    </>
                                                )}
                                            </span>
                                        )}
                                    </>
                                )}
                            </>
                        ) : null}
                    </div>
                ) : null}
            </div>
            <div className="flex shrink-0 flex-col gap-[6px] border-t px-4 pt-[6px] pb-[10px]" style={{ borderColor: phoneStyle.cardBorder }}>
                {error === null ? null : <InlineError testID="phone-create-error">{error}</InlineError>}
                {inFlight === null || busy ? null : (
                    <span data-testid="phone-create-in-flight" className="text-[13px] leading-snug" style={{ color: tokens.textSecondary }}>
                        {`${inFlight.label}… Start waits for it.`}
                    </span>
                )}
                {/* The chips wrap: each is a 44 pt target round a smaller pill, so the rows need no gap of their own. */}
                <div data-testid="phone-create-chips" className="flex flex-wrap gap-x-2">
                    <SelectChip
                        testID="phone-create-host"
                        label="on"
                        display={host.name}
                        ariaLabel="Host"
                        value={host.key}
                        options={hostPickerOptions(hosts)}
                        onChange={(value) => {
                            setHostKey(value);
                            setPlaceChoice(null);
                            setWhereChoice(null);
                            setWorktreeChoice(null);
                            setProfileChoice(null);
                        }}
                    />
                    <SelectChip
                        testID="phone-create-place"
                        label={groupChip.label}
                        display={groupChip.display}
                        ariaLabel="Group"
                        value={placeKey}
                        disabled={where.kind === 'existing'}
                        options={placementPickerEntries(options, bucket)}
                        onChange={(value) => chooseGroup(parsePlacementValue(value))}
                    />
                    <SelectChip
                        testID="phone-create-repo"
                        label="repo"
                        display={repoChip?.name ?? 'none'}
                        ariaLabel="Repository"
                        value={repo?.id ?? ''}
                        disabled={where.kind === 'existing'}
                        options={repoPickerOptions(repos, home, 'No repository')}
                        onChange={(value) => chooseRepo(value === '' ? null : value)}
                    />
                    <ButtonChip
                        testID="phone-create-where-chip"
                        label="in"
                        display={whereDisplay}
                        expanded={editingWhere}
                        onClick={() => {
                            const opening = !editingWhere;
                            // Opened to be read, never to type: the keyboard would cover the editor and these chips.
                            if (opening) dropTextFocus();
                            setEditingWhere(opening);
                        }}
                    />
                    <SelectChip
                        testID="phone-create-agent-kind"
                        label="agent"
                        display={agentName}
                        ariaLabel="Agent"
                        value={agent}
                        options={agentPickerOptions()}
                        onChange={(value) => setAgentChoice(value === 'codex' ? 'codex' : 'claude')}
                    />
                    {showProfile ? (
                        <SelectChip
                            testID="phone-create-profile"
                            label="profile"
                            display={profile}
                            ariaLabel="Profile"
                            value={profile}
                            disabled={where.kind === 'existing'}
                            options={profileOptions}
                            onChange={setProfileChoice}
                        />
                    ) : null}
                </div>
                <div className="flex items-center gap-[10px]">
                    <div className="min-w-0 flex-1">
                        <Switch testID="phone-create-send" checked={send} onChange={setSend}>
                            Send the prompt now
                        </Switch>
                    </div>
                    <StartButton testID="phone-create-start" label={startLabel} disabled={!canStart} busy={busy} onClick={start} />
                </div>
            </div>
        </div>
    );
}
