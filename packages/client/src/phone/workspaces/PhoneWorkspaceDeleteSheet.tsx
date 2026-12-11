/**
 * Delete “flaky tests”? The phone's confirmation for deleting a workspace, opened from its row's
 * long press on Workspaces, the session pill's long press and the ⋯ menu. It takes the place of
 * the sheet or card it was opened from (one history entry), and it always asks: there is no
 * "Don't ask again" here, whatever the desktop's `confirm-workspace-delete` says, because a phone
 * has no other moment to show what a delete takes with it.
 *
 * Top to bottom, as the sidebar's `ConfirmDialog` (`chrome/Sidebar.tsx`) has it, in the phone's
 * shapes (the mocks of 2026-12-11):
 *
 *   title      the workspace's avatar, `Delete “<name>”?`, and "Its 4 panes close. This can’t be
 *              undone."
 *   agents     the desktop's warning sentence (`workspaceAgentDeleteWarning`) in an amber box,
 *              then a pill per agent with what it is doing, and "+ 2 terminals" for the rest.
 *              Always shown when there are agents: the phone always asks
 *   nested     "Also delete 2 nested workspaces", off: "Off: they move up to take its place".
 *              Not offered when it would take every workspace on the host
 *   services   "Also stop 1 service (182 MB)", off, and only where the host's services can be
 *              read (the origin's, today)
 *   worktree   `workspace-delete-worktrees` exactly as the desktop reads it (`useWorktreeCleanup`
 *              over `createWorktreeCleanupSource`, the host's own setting): `ask` fetches the plan
 *              and lists it, `remove` says what will happen, `keep` says nothing. The rows' rules
 *              and words are the desktop list's (`worktreeRowStatus`): a clean worktree Kelpi made
 *              starts on; one with only uncommitted changes starts off with an amber count that
 *              turns red ("3 uncommitted changes will be lost") when switched on; a blocked one
 *              says why and cannot be switched on. While the plan loads, or when it fails, the
 *              sheet still works and the delete keeps every worktree
 *   buttons    a solid red "Delete workspace" ("Delete and remove worktree" with the worktree
 *              switch on), then Cancel
 *
 * The command is built by `workspaceDeleteInput`, the same fields the sidebar sends. The sheet
 * does not send it: it hands it to `onConfirm`, and the shell sends it over the host's runtime,
 * moves the screen and says what happened (`PhoneShell.tsx`).
 */

import { useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { useStore } from 'zustand';

import type { WorkspaceState } from '@kelpi/daemon/store';
import { workspaceAgentDeleteWarning } from '@kelpi/core/agent';

import { createWorktreeCleanupSource } from '../../app/worktree-cleanup';
import { memoryText, runningByWorkspace, runningOfWorkspaces, shortServiceName } from '../../chrome/running';
import { homeAbbreviated, type ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import {
    WORKTREE_CHECKING_TEXT,
    WORKTREE_IGNORED_FILES_NOTE,
    isSelectable,
    useWorktreeCleanup,
    worktreeBaseName,
    worktreeBranchesLabel,
    worktreeParentDir,
    worktreePreviewErrorText,
    worktreeRowStatus,
    type WorktreeCleanupCandidate,
    type WorktreeCleanupSource,
    type WorktreeCleanupState,
    type WorktreeRowTone
} from '../../chrome/WorktreeCleanupList';
import { workspaceDeleteInput, type WorkspaceDeleteInput } from '../../features/workspaces-actions';
import type { KelpiRuntime } from '../../state';
import type { PhoneAttention } from '../attention';
import { PhoneGlyph, type PhoneGlyphName } from '../glyphs';
import { Avatar, PHONE_STATUS, Sheet } from '../kit';
import type { PhoneHostModel } from '../model';
import { PHONE_DANGER } from '../PhoneMenuSheet';
import { Switch } from '../settings/parts';
import { phoneStyle } from '../style';
import {
    cascadeAllowed,
    deleteAgentPills,
    deleteAgentSummary,
    deleteMessage,
    nestedLabel,
    nestedWorkspaces,
    othersWords,
    servicesLabel
} from './delete-workspace';

const TEST_ID = 'phone-workspace-delete';
const MONO = 'var(--kelpi-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)';

/** What the person confirmed: the command to send, and the workspace's name to say afterwards. */
export interface PhoneWorkspaceDeleteRequest {
    readonly hostKey: string;
    readonly workspaceID: string;
    readonly name: string;
    readonly input: WorkspaceDeleteInput;
}

export interface PhoneWorkspaceDeleteSheetProps {
    /** Open with a host and a workspace on it; closed otherwise. */
    readonly host: PhoneHostModel | null;
    readonly workspaceID: string | null;
    readonly attention: PhoneAttention;
    readonly bucket: ChromeBucket;
    readonly onClose: () => void;
    readonly onConfirm: (request: PhoneWorkspaceDeleteRequest) => void;
}

/**
 * The plan's source for one host: its own setting, its own mirror, its own daemon. No "Remember
 * my choice" on the phone, so nothing is ever written back. Without the preview verb there is no
 * list to ask from, so `ask` asks nothing (and keeps every worktree) while `remove` still says
 * what it will do: that one needs no plan from here.
 */
export function phoneWorktreeCleanupSource(runtime: KelpiRuntime): WorktreeCleanupSource {
    const commands = (runtime as { readonly commands?: Partial<KelpiRuntime['commands']> }).commands;
    const preview = commands?.worktreeCleanupPreview;
    const source = createWorktreeCleanupSource({
        store: runtime.store,
        preview: (workspaceIDs) =>
            typeof preview === 'function' ? preview.call(commands, { workspaceIDs }) : Promise.reject(new Error('this host cannot plan worktree cleanup')),
        remember: () => undefined
    });
    if (typeof preview === 'function') return source;
    return {
        preview: () => null,
        automaticNote: (target) => source.automaticNote?.(target) ?? null,
        get deleteBranchesDefault() {
            return source.deleteBranchesDefault;
        },
        get home() {
            return source.home;
        },
        remember: () => undefined
    };
}

export function PhoneWorkspaceDeleteSheet(props: PhoneWorkspaceDeleteSheetProps): ReactElement | null {
    if (props.host === null || props.workspaceID === null) return null;
    // Keyed, so each opening plans afresh and starts from the defaults.
    return <DeleteSheet key={`${props.host.key}/${props.workspaceID}`} {...props} host={props.host} workspaceID={props.workspaceID} />;
}

function DeleteSheet(props: PhoneWorkspaceDeleteSheetProps & { readonly host: PhoneHostModel; readonly workspaceID: string }): ReactElement | null {
    const { host, workspaceID, onClose } = props;
    const store = host.runtime.store;
    const hostState = useStore(store, (state) => state.daemon.state);
    const general = useStore(store, (state) => state.settings.value.general);
    const runningList = useStore(store, (state) => state.daemon.runningServices);
    const workspace = hostState.workspaces.find((entry) => entry.id === workspaceID);

    const nested = useMemo(() => (workspace === undefined ? [] : nestedWorkspaces(hostState, workspace)), [hostState, workspace]);
    const canCascade = nested.length > 0 && cascadeAllowed(hostState.workspaces.length, nested.length);
    const [cascadeOn, setCascade] = useState(false);
    const cascade = canCascade && cascadeOn;
    const doomedIDs = useMemo(() => (cascade ? [workspaceID, ...nested.map((entry) => entry.id)] : [workspaceID]), [cascade, workspaceID, nested]);

    const source = useMemo(() => phoneWorktreeCleanupSource(host.runtime), [host.runtime]);
    const cleanup = useWorktreeCleanup(source, { workspaceIDs: doomedIDs });

    // docs/running-services.md §6: what the deleted workspaces run, where this host's scan reaches.
    const services = useMemo(
        () => (runningList === null ? undefined : runningOfWorkspaces(runningByWorkspace(runningList.services), doomedIDs)),
        [runningList, doomedIDs]
    );
    const servicesOffered = services !== undefined && services.services.length > 0;
    const [stopOn, setStop] = useState(false);

    // Deleted from somewhere else while the sheet was up: there is nothing left to ask about.
    const gone = workspace === undefined;
    useEffect(() => {
        if (gone) onClose();
    }, [gone, onClose]);
    if (workspace === undefined) return null;

    const doomed: readonly WorkspaceState[] = cascade ? [workspace, ...nested] : [workspace];
    // Every pane that closes: the nested workspaces' too once they go with it.
    const paneCount = doomed.reduce((count, entry) => count + entry.panes.length, 0);
    const agents = deleteAgentSummary(workspace, nested, cascade);
    const pills = deleteAgentPills(doomed, props.attention, host.key);
    const selectedCount = cleanup.status.kind === 'ready' ? cleanup.status.candidates.filter((candidate) => isSelectable(candidate) && cleanup.selected.has(candidate.worktreePath)).length : 0;
    const confirmLabel = selectedCount === 0 ? 'Delete workspace' : selectedCount === 1 ? 'Delete and remove worktree' : `Delete and remove ${String(selectedCount)} worktrees`;

    const confirm = (): void => {
        const input = workspaceDeleteInput(
            workspace.id,
            {
                cleanup: cleanup.confirm(),
                cascadeChildren: cascade,
                stopServices: servicesOffered && stopOn
            },
            general
        );
        props.onConfirm({ hostKey: host.key, workspaceID: workspace.id, name: workspace.name, input });
    };

    const switches: ReactNode[] = [];
    if (nested.length > 0) {
        switches.push(
            <SwitchRow
                key="nested"
                testID={`${TEST_ID}-nested`}
                glyph="nested"
                label={nestedLabel(nested.length)}
                detail={cascade ? nested.map((entry) => entry.name).join(', ') : 'Off: they move up to take its place'}
                detailTestID={cascade ? undefined : `${TEST_ID}-nested-note`}
                on={cascade}
                disabled={!canCascade}
                onChange={setCascade}
            />
        );
    }
    if (servicesOffered) {
        switches.push(
            <SwitchRow
                key="services"
                testID={`${TEST_ID}-services`}
                glyph="plug"
                label={servicesLabel(services.services.length, services.rssBytes > 0 ? memoryText(services.rssBytes) : null)}
                detail={services.services.map((service) => shortServiceName(service)).join(', ')}
                on={stopOn}
                onChange={setStop}
            />
        );
    }

    return (
        <Sheet
            open
            label={`Delete ${workspace.name}`}
            testID={TEST_ID}
            detent="fit"
            closeControl={false}
            onClose={onClose}
            footer={
                <div className="flex shrink-0 flex-col gap-2 px-3 pt-3">
                    <button
                        type="button"
                        data-testid={`${TEST_ID}-confirm`}
                        className="flex h-[52px] items-center justify-center gap-2 rounded-[14px] text-[16px] font-semibold"
                        style={{ background: PHONE_DANGER, color: '#FFFFFF' }}
                        onClick={confirm}
                    >
                        <PhoneGlyph name="trash" size={18} weight={2.2} />
                        {confirmLabel}
                    </button>
                    <button
                        type="button"
                        data-testid={`${TEST_ID}-cancel`}
                        className="h-[52px] rounded-[14px] border text-[16px] font-semibold"
                        style={{ background: phoneStyle.well, borderColor: phoneStyle.cardBorder, color: tokens.textPrimary }}
                        onClick={onClose}
                    >
                        Cancel
                    </button>
                </div>
            }
        >
            <div className="flex flex-col px-3" data-testid={`${TEST_ID}-content`} data-workspace-id={workspace.id} data-active-agents={String(agents.total)}>
                <div className="flex items-start gap-3 pt-2 pr-1 pl-[6px]">
                    <span className="mt-[2px]">
                        <Avatar workspace={workspace} bucket={props.bucket} size={34} />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                        <h2 data-testid={`${TEST_ID}-title`} className="m-0 text-[19px] leading-[24px] font-bold break-words">
                            {`Delete “${workspace.name}”?`}
                        </h2>
                        <p data-testid={`${TEST_ID}-message`} className="m-0 mt-[6px] text-[14.5px] leading-[20px]" style={{ color: tokens.textSecondary }}>
                            {deleteMessage(paneCount)}
                        </p>
                    </span>
                </div>
                {agents.total === 0 ? null : (
                    <>
                        <div
                            data-testid={`${TEST_ID}-agents`}
                            className="mt-3 flex gap-[10px] rounded-[14px] border px-[14px] py-3 text-[14px] leading-[19px]"
                            style={{
                                background: `color-mix(in srgb, ${phoneStyle.needsYou} 8%, transparent)`,
                                borderColor: `color-mix(in srgb, ${phoneStyle.needsYou} 28%, transparent)`,
                                color: `color-mix(in srgb, ${phoneStyle.needsYou} 40%, ${tokens.textPrimary})`
                            }}
                        >
                            <span className="mt-[1px] flex shrink-0" style={{ color: phoneStyle.needsYou }}>
                                <PhoneGlyph name="alert" size={18} weight={2} />
                            </span>
                            <span>{workspaceAgentDeleteWarning(agents)}</span>
                        </div>
                        <div className="mx-[2px] mt-[10px] flex flex-wrap gap-2" data-testid={`${TEST_ID}-pills`}>
                            {pills.agents.map((pill) => (
                                <span
                                    key={pill.paneID}
                                    data-testid={`${TEST_ID}-agent-${pill.paneID}`}
                                    data-kind={pill.kind}
                                    className="flex h-[30px] items-center gap-[6px] rounded-[15px] border px-[10px] text-[13px] font-semibold"
                                    style={{ background: phoneStyle.well, borderColor: phoneStyle.cardBorder }}
                                >
                                    <span className="flex" style={{ color: PHONE_STATUS[pill.kind].color }}>
                                        <PhoneGlyph name={PHONE_STATUS[pill.kind].glyph} size={14} weight={2.2} />
                                    </span>
                                    {pill.name}
                                    <span style={{ color: PHONE_STATUS[pill.kind].color }}>{pill.word}</span>
                                </span>
                            ))}
                            {pills.others === 0 ? null : (
                                <span
                                    data-testid={`${TEST_ID}-others`}
                                    className="flex h-[30px] items-center rounded-[15px] border px-[10px] text-[13px] font-semibold"
                                    style={{ background: phoneStyle.well, borderColor: phoneStyle.cardBorder, color: tokens.textSecondary }}
                                >
                                    {othersWords(pills.others, pills.othersAreTerminals)}
                                </span>
                            )}
                        </div>
                    </>
                )}
                {switches.length === 0 ? null : (
                    <div className="mt-[14px] flex flex-col overflow-hidden rounded-[16px] border" style={{ background: phoneStyle.card, borderColor: phoneStyle.cardBorder }}>
                        {switches.map((row, index) => (
                            <div key={index} style={{ borderTop: index === 0 ? 'none' : `1px solid ${phoneStyle.cardBorder}` }}>
                                {row}
                            </div>
                        ))}
                    </div>
                )}
                <WorktreeSection state={cleanup} />
                <div className="h-2 shrink-0" />
            </div>
        </Sheet>
    );
}

function SwitchRow(props: {
    readonly testID: string;
    readonly glyph: PhoneGlyphName;
    readonly label: string;
    readonly detail?: string | undefined;
    readonly detailTestID?: string | undefined;
    readonly on: boolean;
    readonly disabled?: boolean | undefined;
    readonly onChange: (on: boolean) => void;
}): ReactElement {
    return (
        <div className="flex min-h-[56px] items-center gap-[14px] py-[6px] pr-[10px] pl-4" style={{ opacity: props.disabled === true ? 0.55 : 1 }}>
            <span className="flex w-[22px] shrink-0 justify-center self-start pt-[12px]" style={{ color: tokens.textSecondary }}>
                <PhoneGlyph name={props.glyph} size={19} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col py-[3px]">
                <span className="text-[15.5px] leading-[20px]" style={{ color: tokens.textPrimary }}>
                    {props.label}
                </span>
                {props.detail === undefined || props.detail.length === 0 ? null : (
                    <span data-testid={props.detailTestID} className="mt-[2px] truncate text-[13px] leading-[17px]" style={{ color: tokens.textSecondary }}>
                        {props.detail}
                    </span>
                )}
            </span>
            <Switch testID={props.testID} label={props.label} on={props.on} onChange={props.onChange} disabled={props.disabled === true} onColor={PHONE_DANGER} />
        </div>
    );
}

function toneColor(tone: WorktreeRowTone): string {
    switch (tone) {
        case 'destructive':
            return PHONE_DANGER;
        case 'caution':
            return phoneStyle.needsYou;
        case 'reason':
            return tokens.textSecondary;
        case 'note':
            return tokens.textTertiary;
    }
}

/** A grey line where the worktree section would be: the plan on its way, a failure, or `remove`'s note. */
function WorktreeLine(props: { readonly testID: string; readonly children: ReactNode }): ReactElement {
    return (
        <p data-testid={props.testID} className="m-0 mt-[14px] px-1 text-[13px] leading-[18px]" style={{ color: tokens.textSecondary }}>
            {props.children}
        </p>
    );
}

/** The worktree's folder, where it lives and what the person should weigh, under its switch. */
function WorktreeBox(props: { readonly candidate: WorktreeCleanupCandidate; readonly checked: boolean; readonly deleteBranches: boolean; readonly home: string }): ReactElement {
    const { candidate } = props;
    const status = worktreeRowStatus(candidate, props.checked, props.deleteBranches);
    return (
        <div
            data-testid={`${TEST_ID}-worktree-box`}
            className="mx-[14px] mb-3 flex items-center gap-3 rounded-[12px] border px-3 py-[10px]"
            style={{ background: phoneStyle.raised, borderColor: phoneStyle.cardBorder }}
            title={homeAbbreviated(candidate.worktreePath, props.home)}
        >
            <span className="flex shrink-0 self-start pt-[2px]" style={{ color: tokens.textSecondary }}>
                <PhoneGlyph name="folder" size={18} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
                <span data-testid={`${TEST_ID}-worktree-name`} className="truncate text-[14.5px] font-semibold" style={{ color: tokens.textPrimary }}>
                    {worktreeBaseName(candidate.worktreePath)}
                </span>
                <span data-testid={`${TEST_ID}-worktree-where`} className="mt-[1px] truncate text-[12px]" style={{ color: tokens.textSecondary, fontFamily: MONO }}>
                    {homeAbbreviated(worktreeParentDir(candidate.worktreePath), props.home)}
                </span>
                {status === null ? null : (
                    <span data-testid={`${TEST_ID}-worktree-status`} data-tone={status.tone} className="mt-1 text-[13px] font-semibold" style={{ color: toneColor(status.tone) }}>
                        {status.text}
                    </span>
                )}
            </span>
        </div>
    );
}

/** graft-git.md §8.7 on the phone: the plan as switches, or a line saying why there is none. */
function WorktreeSection(props: { readonly state: WorktreeCleanupState }): ReactElement | null {
    const { state } = props;
    const { status } = state;
    if (status.kind === 'none') return status.note === null ? null : <WorktreeLine testID={`${TEST_ID}-worktree-note`}>{status.note}</WorktreeLine>;
    if (status.kind === 'loading') return <WorktreeLine testID={`${TEST_ID}-worktree-loading`}>{WORKTREE_CHECKING_TEXT}</WorktreeLine>;
    if (status.kind === 'error') return <WorktreeLine testID={`${TEST_ID}-worktree-error`}>{worktreePreviewErrorText(status.message)}</WorktreeLine>;
    if (status.candidates.length === 0) return null;
    const home = state.home ?? '';
    const one = status.candidates.length === 1;
    const branchRows = status.candidates.filter((candidate) => isSelectable(candidate) && candidate.branch !== null);
    const anySelectedBranch = branchRows.some((candidate) => state.selected.has(candidate.worktreePath));
    const onlyBranch = branchRows.length === 1 ? (branchRows[0]?.branch ?? undefined) : undefined;
    return (
        <section data-testid={`${TEST_ID}-worktree`} aria-label={one ? 'Its worktree' : 'Its worktrees'}>
            <div className="mx-1 mt-4 mb-2 text-[12px] font-bold tracking-[0.07em] uppercase" style={{ color: tokens.textSecondary }}>
                {one ? 'Its worktree' : 'Its worktrees'}
            </div>
            <div className="flex flex-col overflow-hidden rounded-[16px] border" style={{ background: phoneStyle.card, borderColor: phoneStyle.cardBorder }}>
                {status.candidates.map((candidate, index) => {
                    const selectable = isSelectable(candidate);
                    const checked = selectable && state.selected.has(candidate.worktreePath);
                    return (
                        <div
                            key={candidate.worktreePath}
                            data-testid={`${TEST_ID}-worktree-row`}
                            data-path={candidate.worktreePath}
                            data-blocked={candidate.blocked?.kind}
                            style={{ borderTop: index === 0 ? 'none' : `1px solid ${phoneStyle.cardBorder}` }}
                        >
                            <SwitchRow
                                testID={`${TEST_ID}-worktree-switch`}
                                glyph="trash"
                                label={one ? 'Also remove its worktree' : `Also remove ${worktreeBaseName(candidate.worktreePath)}`}
                                on={checked}
                                disabled={!selectable}
                                onChange={(next) => state.toggle(candidate.worktreePath, next)}
                            />
                            <WorktreeBox candidate={candidate} checked={checked} deleteBranches={state.deleteBranches} home={home} />
                        </div>
                    );
                })}
                {branchRows.length === 0 ? null : (
                    <div style={{ borderTop: `1px solid ${phoneStyle.cardBorder}` }}>
                        <SwitchRow
                            testID={`${TEST_ID}-branches`}
                            glyph="branch"
                            label={worktreeBranchesLabel(branchRows.length)}
                            detail={onlyBranch}
                            on={state.deleteBranches}
                            disabled={!anySelectedBranch}
                            onChange={state.setDeleteBranches}
                        />
                    </div>
                )}
            </div>
            <p className="m-0 mt-2 px-1 text-[12.5px] leading-[17px]" style={{ color: tokens.textTertiary }}>
                {WORKTREE_IGNORED_FILES_NOTE}
            </p>
        </section>
    );
}
