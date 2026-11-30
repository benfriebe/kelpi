/**
 * What Search lists (DESIGN.md §3.6), as plain data the sheet draws: sections of rows, each row a
 * target to open, ranked so the best answer is the TOP result (the one Return opens).
 *
 *   empty query   Waiting (what needs the person, from `attention.ts`), Recent (the places this
 *                 phone opened, `recents.ts`), Hosts
 *   a query       Workspaces (name, branch, group), Panes (name, title, agent, workspace), Tabs
 *                 (a named tab), Actions (`actions.ts`), across every host that answers
 *
 * A query is matched word by word (`fuzzy.ts`). Rows are ranked by score, sections by their best
 * row, so the section holding the best answer comes first; a tie between sections keeps the order
 * above. The sheet draws the first section nearest the thumb.
 *
 * A host that does not answer has nothing searched: its mirror is the last thing it said, and a
 * result that opens a session on it would open "Connecting…". Its recent places still show, dimmed.
 */

import type { WorkspaceState } from '@kelpi/daemon/store';

import { workspaceTabViews } from '../../chrome/workspace-tabs';
import type { ConnectionStatus } from '../../connection';
import type { PaneModel } from '../../grid';
import { selectGroupForWorkspace } from '../../state';
import { waitedFor, type PhoneAttention } from '../attention';
import type { PhoneHostReading } from '../fleet';
import type { PhoneGlyphName } from '../glyphs';
import { phonePaneTitle } from '../naming';
import { agentName, hostReachability, paneTypeGlyph } from '../parts';
import { newAgentInAction, type PhoneSearchAction } from './actions';
import { matchQuery, queryWords, type MatchRange, type SearchField } from './fuzzy';
import type { PhoneRecentPlace } from './recents';

/** A piece of text in a row, with the letters a query matched. */
export interface SearchText {
    readonly text: string;
    readonly ranges: readonly MatchRange[];
}

export type PhoneSearchLead =
    | { readonly kind: 'avatar'; readonly workspace: Pick<WorkspaceState, 'name' | 'color' | 'icon'> }
    | { readonly kind: 'glyph'; readonly glyph: PhoneGlyphName; readonly tone: 'plain' | 'agent' | 'needsYou' | 'danger' }
    | { readonly kind: 'host'; readonly connection: ConnectionStatus };

export type PhoneSearchTarget =
    | {
          readonly kind: 'place';
          readonly hostKey: string;
          readonly workspaceID: string;
          /** The pane to show; null shows the workspace's focused pane. */
          readonly paneID: string | null;
          /** The tab to show first, when it is not the one on screen there; null leaves it. */
          readonly tabID: string | null;
      }
    | { readonly kind: 'host'; readonly hostKey: string }
    | { readonly kind: 'action'; readonly action: PhoneSearchAction };

export type PhoneSearchItemKind = 'workspace' | 'pane' | 'tab' | 'action' | 'waiting' | 'recent' | 'host';

export interface PhoneSearchItem {
    /** Unique across one result set. */
    readonly id: string;
    readonly kind: PhoneSearchItemKind;
    readonly title: SearchText;
    /** Joined by " · " under the title. */
    readonly subtitle: readonly SearchText[];
    readonly lead: PhoneSearchLead;
    /** A short word on the trailing edge: "waiting", "4m". */
    readonly trailing?: { readonly text: string; readonly tone: 'needsYou' | 'plain' } | undefined;
    /** Out of reach (an offline host's recent place): drawn dimmed, still tappable. */
    readonly dim?: boolean | undefined;
    readonly score: number;
    readonly target: PhoneSearchTarget;
}

export type PhoneSearchSectionID = 'waiting' | 'recent' | 'hosts' | 'workspaces' | 'panes' | 'tabs' | 'actions';

export interface PhoneSearchSection {
    readonly id: PhoneSearchSectionID;
    readonly label: string;
    readonly items: readonly PhoneSearchItem[];
}

export interface PhoneSearchResults {
    /** In rank order: the first holds the top result. */
    readonly sections: readonly PhoneSearchSection[];
    /** Every row in rank order, the order the arrow keys walk. */
    readonly items: readonly PhoneSearchItem[];
    /** What Return opens: the best match, or null for an empty query or no match. */
    readonly top: PhoneSearchItem | null;
}

/** One host as Search reads it: the fleet's reading plus what the rows say about it. */
export interface PhoneSearchHost {
    readonly key: string;
    readonly name: string;
    readonly connection: ConnectionStatus;
    readonly otherVersion: boolean;
    readonly homeDirectory: string;
    readonly workspaces: readonly WorkspaceState[];
    /** The group each workspace sits in (a nested one, its parent's), by workspace id. */
    readonly groups: ReadonlyMap<string, string>;
}

/** Read the fleet for Search: each host's home directory and group names, from its own mirror. */
export function searchHosts(fleet: readonly PhoneHostReading[]): readonly PhoneSearchHost[] {
    return fleet.map((reading) => {
        const state = reading.host.runtime.store.getState();
        const groups = new Map<string, string>();
        for (const workspace of reading.workspaces) {
            const group = selectGroupForWorkspace(state, workspace.id);
            if (group !== null) groups.set(workspace.id, group.name);
        }
        return {
            key: reading.host.key,
            name: reading.host.name,
            connection: reading.connection,
            otherVersion: reading.otherVersion,
            homeDirectory: state.daemon.state.homeDirectory,
            workspaces: reading.workspaces,
            groups
        };
    });
}

export interface PhoneSearchInput {
    readonly query: string;
    readonly hosts: readonly PhoneSearchHost[];
    readonly attention: PhoneAttention;
    readonly recents: readonly PhoneRecentPlace[];
    readonly actions: readonly PhoneSearchAction[];
    /** The session on screen, which Recent leaves out (the person is already there). */
    readonly current: { readonly hostKey: string; readonly workspaceID: string } | null;
    /** The agent the New sheet opens on, for "New agent in …". */
    readonly agentName: string;
    readonly now: number;
}

/** How many rows a section shows at most. */
export const SECTION_LIMITS: Readonly<Record<PhoneSearchSectionID, number>> = {
    waiting: 6,
    recent: 8,
    hosts: 6,
    workspaces: 6,
    panes: 8,
    tabs: 4,
    actions: 6
};

const SECTION_LABELS: Readonly<Record<PhoneSearchSectionID, string>> = {
    waiting: 'Waiting',
    recent: 'Recent',
    hosts: 'Hosts',
    workspaces: 'Workspaces',
    panes: 'Panes',
    tabs: 'Tabs',
    actions: 'Actions'
};

/** The order a tie between sections is broken in. */
const SECTION_ORDER: readonly PhoneSearchSectionID[] = ['workspaces', 'panes', 'tabs', 'actions'];

/** "New agent in …" is offered for this many of the best workspace matches. */
const NEW_AGENT_IN_LIMIT = 2;

const EMPTY: PhoneSearchResults = { sections: [], items: [], top: null };

function plain(text: string): SearchText {
    return { text, ranges: [] };
}

function marked(text: string, ranges: ReadonlyMap<string, readonly MatchRange[]>, field: string): SearchText {
    return { text, ranges: ranges.get(field) ?? [] };
}

/** A workspace's branch: its first repository's, else the branch its panes are on. */
export function workspaceBranch(workspace: WorkspaceState): string | null {
    for (const association of workspace.repoAssociations ?? []) {
        if (association.branchName !== null && association.branchName.length > 0) return association.branchName;
    }
    const focused = workspace.panes.find((pane) => pane.id === workspace.focusedPaneID);
    if (focused?.gitBranch !== null && focused?.gitBranch !== undefined && focused.gitBranch.length > 0) return focused.gitBranch;
    for (const pane of workspace.panes) if (pane.gitBranch !== null && pane.gitBranch.length > 0) return pane.gitBranch;
    return null;
}

function isWaiting(pane: Pick<PaneModel, 'status'>, workspace: Pick<WorkspaceState, 'muted'>): boolean {
    return pane.status === 'waitingForInput' && !workspace.muted;
}

function rankOf(items: readonly PhoneSearchItem[]): PhoneSearchItem[] {
    // A stable sort: equal scores keep the host and sidebar order they were found in.
    return items
        .map((item, at) => ({ item, at }))
        .sort((a, b) => b.item.score - a.item.score || a.at - b.at)
        .map((entry) => entry.item);
}

function section(id: PhoneSearchSectionID, items: readonly PhoneSearchItem[]): PhoneSearchSection | null {
    if (items.length === 0) return null;
    return { id, label: SECTION_LABELS[id], items: items.slice(0, SECTION_LIMITS[id]) };
}

// ── the empty query ─────────────────────────────────────────────────────────────────────

function zeroState(input: PhoneSearchInput): PhoneSearchResults {
    const many = input.hosts.length > 1;
    const sections: PhoneSearchSection[] = [];

    const waiting = input.attention.waiting.map<PhoneSearchItem>((item) => ({
        id: `waiting:${item.key}`,
        kind: 'waiting',
        title: plain(item.paneTitle),
        subtitle: [plain(item.workspaceName), ...(many ? [plain(item.hostName)] : [])],
        lead: { kind: 'glyph', glyph: item.agentKind !== null ? 'agent' : 'question', tone: 'needsYou' },
        trailing: { text: waitedFor(item.key, input.now), tone: 'needsYou' },
        score: 0,
        target: { kind: 'place', hostKey: item.hostKey, workspaceID: item.workspaceID, paneID: item.paneID, tabID: null }
    }));
    const waitingSection = section('waiting', waiting);
    if (waitingSection !== null) sections.push(waitingSection);

    const recent: PhoneSearchItem[] = [];
    for (const place of input.recents) {
        if (input.current !== null && place.host === input.current.hostKey && place.workspaceID === input.current.workspaceID) continue;
        const host = input.hosts.find((candidate) => candidate.key === place.host);
        // A host the phone no longer knows: nothing to open it on.
        if (host === undefined) continue;
        const connected = host.connection === 'connected';
        const workspace = host.workspaces.find((candidate) => candidate.id === place.workspaceID);
        // Gone from a host that answers: closed since.
        if (connected && workspace === undefined) continue;
        const pane = workspace?.panes.find((candidate) => candidate.id === place.paneID);
        const paneTitle = pane === undefined ? place.paneTitle : phonePaneTitle(pane, host.homeDirectory);
        recent.push({
            id: `recent:${place.host}/${place.workspaceID}`,
            kind: 'recent',
            title: plain(workspace?.name ?? place.workspaceName),
            subtitle: [...(paneTitle === null ? [] : [plain(paneTitle)]), ...(many ? [plain(host.name)] : [])],
            lead: { kind: 'avatar', workspace: workspace ?? { name: place.workspaceName, color: 'gray', icon: null } },
            dim: !connected,
            score: 0,
            target: { kind: 'place', hostKey: place.host, workspaceID: place.workspaceID, paneID: pane === undefined ? null : pane.id, tabID: null }
        });
    }
    const recentSection = section('recent', recent);
    if (recentSection !== null) sections.push(recentSection);

    const hosts = input.hosts.map<PhoneSearchItem>((host) => {
        const count = host.workspaces.length;
        const reach = host.connection === 'connected' ? `${String(count)} workspace${count === 1 ? '' : 's'}` : hostReachability(host.connection, host.otherVersion);
        return {
            id: `host:${host.key}`,
            kind: 'host',
            title: plain(host.name),
            subtitle: [plain(reach)],
            lead: { kind: 'host', connection: host.connection },
            dim: host.connection !== 'connected',
            score: 0,
            target: { kind: 'host', hostKey: host.key }
        };
    });
    const hostSection = section('hosts', hosts);
    if (hostSection !== null) sections.push(hostSection);

    return { sections, items: sections.flatMap((entry) => entry.items), top: null };
}

// ── a query ─────────────────────────────────────────────────────────────────────────────

/** A little more for something that is waiting: it is what a person is most likely looking for. */
const WAITING_BOOST = 1.04;

export function phoneSearch(input: PhoneSearchInput): PhoneSearchResults {
    const words = queryWords(input.query);
    if (words.length === 0) return zeroState(input);
    const many = input.hosts.length > 1;

    const workspaces: PhoneSearchItem[] = [];
    const panes: PhoneSearchItem[] = [];
    const tabs: PhoneSearchItem[] = [];
    const workspaceMatches: { readonly hostKey: string; readonly workspace: WorkspaceState; readonly score: number; readonly ranges: readonly MatchRange[] }[] = [];

    for (const host of input.hosts) {
        if (host.connection !== 'connected') continue;
        for (const workspace of host.workspaces) {
            const branch = workspaceBranch(workspace);
            const group = host.groups.get(workspace.id) ?? null;
            const waitingHere = workspace.panes.filter((pane) => isWaiting(pane, workspace)).length;

            // ── the workspace ──
            const fields: SearchField[] = [{ id: 'name', text: workspace.name, weight: 1 }];
            if (branch !== null) fields.push({ id: 'branch', text: branch, weight: 0.85 });
            if (group !== null) fields.push({ id: 'group', text: group, weight: 0.75 });
            if (many) fields.push({ id: 'host', text: host.name, weight: 0.5 });
            const match = matchQuery(words, fields);
            if (match !== null) {
                const score = match.score * (waitingHere > 0 ? WAITING_BOOST : 1);
                workspaces.push({
                    id: `workspace:${host.key}/${workspace.id}`,
                    kind: 'workspace',
                    title: marked(workspace.name, match.ranges, 'name'),
                    subtitle: [
                        ...(many ? [marked(host.name, match.ranges, 'host')] : []),
                        ...(group === null ? [] : [marked(group, match.ranges, 'group')]),
                        ...(branch === null ? [] : [marked(branch, match.ranges, 'branch')])
                    ],
                    lead: { kind: 'avatar', workspace },
                    trailing: waitingHere > 0 ? { text: 'waiting', tone: 'needsYou' } : undefined,
                    score,
                    target: { kind: 'place', hostKey: host.key, workspaceID: workspace.id, paneID: null, tabID: null }
                });
                workspaceMatches.push({ hostKey: host.key, workspace, score, ranges: match.ranges.get('name') ?? [] });
            }

            // ── its tabs, and which tab each pane is in ──
            const tabViews = workspaceTabViews(workspace);
            const tabOf = new Map<string, { readonly id: string; readonly label: string; readonly active: boolean }>();
            for (const tab of tabViews) {
                const label = tab.named ? tab.title : `tab ${String(tab.index + 1)}`;
                for (const paneID of tab.paneIDs) tabOf.set(paneID, { id: tab.id, label, active: tab.active });
            }
            if (tabViews.length > 1) {
                for (const tab of tabViews) {
                    if (!tab.named) continue;
                    const tabMatch = matchQuery(words, [
                        { id: 'title', text: tab.title, weight: 1 },
                        { id: 'workspace', text: workspace.name, weight: 0.6 }
                    ]);
                    // Found only by its workspace's name: the workspace's own row is the answer.
                    if (tabMatch === null || onlyWorkspace(tabMatch.ranges)) continue;
                    tabs.push({
                        id: `tab:${host.key}/${workspace.id}/${tab.id}`,
                        kind: 'tab',
                        title: marked(tab.title, tabMatch.ranges, 'title'),
                        subtitle: [
                            marked(workspace.name, tabMatch.ranges, 'workspace'),
                            plain(`${String(tab.paneCount)} pane${tab.paneCount === 1 ? '' : 's'}`),
                            ...(many ? [plain(host.name)] : [])
                        ],
                        lead: { kind: 'glyph', glyph: 'layout', tone: tab.attention ? 'needsYou' : 'plain' },
                        trailing: tab.attention ? { text: 'waiting', tone: 'needsYou' } : undefined,
                        score: tabMatch.score,
                        target: { kind: 'place', hostKey: host.key, workspaceID: workspace.id, paneID: null, tabID: tab.active ? null : tab.id }
                    });
                }
            }

            // ── its panes ──
            for (const pane of workspace.panes) {
                const title = phonePaneTitle(pane, host.homeDirectory);
                const raw = pane.title?.trim() ?? '';
                const paneFields: SearchField[] = [{ id: 'title', text: title, weight: 1 }];
                if (raw.length > 0 && raw !== title) paneFields.push({ id: 'raw', text: raw, weight: 0.8 });
                if (pane.agentKind !== null) {
                    paneFields.push({ id: 'agent', text: agentName(pane.agentKind), weight: 0.8 });
                    paneFields.push({ id: 'agent-full', text: pane.agentKind === 'claude' ? 'Claude Code' : 'OpenAI Codex', weight: 0.7 });
                }
                paneFields.push({ id: 'workspace', text: workspace.name, weight: 0.6 });
                const paneMatch = matchQuery(words, paneFields);
                if (paneMatch === null) continue;
                const waiting = isWaiting(pane, workspace);
                // Found only by its workspace's name, a pane is worth its own row when it is an
                // agent or waits (the prototype's "Claude · api: grazing days"); a plain terminal
                // there is one tap away through the workspace's row.
                if (onlyWorkspace(paneMatch.ranges) && pane.agentKind === null && !waiting) continue;
                const tab = tabOf.get(pane.id);
                // The second part says why the pane is here: the title it matched by, else its tab.
                const why =
                    paneMatch.ranges.has('raw') ? [marked(raw, paneMatch.ranges, 'raw')] : tabViews.length > 1 && tab !== undefined ? [plain(tab.label)] : [];
                panes.push({
                    id: `pane:${host.key}/${pane.id}`,
                    kind: 'pane',
                    title: marked(title, paneMatch.ranges, 'title'),
                    subtitle: [marked(workspace.name, paneMatch.ranges, 'workspace'), ...why, ...(many ? [plain(host.name)] : [])],
                    lead: { kind: 'glyph', glyph: paneTypeGlyph(pane), tone: waiting ? 'needsYou' : pane.agentKind !== null ? 'agent' : 'plain' },
                    trailing: waiting ? { text: 'waiting', tone: 'needsYou' } : undefined,
                    // A pane found only by its workspace's name ranks under the workspace itself.
                    score: paneMatch.score * (waiting ? WAITING_BOOST : 1),
                    target: { kind: 'place', hostKey: host.key, workspaceID: workspace.id, paneID: pane.id, tabID: tab === undefined || tab.active ? null : tab.id }
                });
            }
        }
    }

    // ── actions ──
    const actions: PhoneSearchItem[] = [];
    for (const action of input.actions) {
        const actionMatch = matchQuery(words, [
            { id: 'title', text: action.title, weight: 0.95 },
            ...action.keywords.map((keyword, at) => ({ id: `keyword:${String(at)}`, text: keyword, weight: 0.7 }))
        ]);
        if (actionMatch === null) continue;
        actions.push(actionItem(action, actionMatch.ranges.get('title') ?? [], actionMatch.score));
    }
    // "New agent in …" for the best workspaces the query found, but not the one on screen ("here").
    const best = rankOf(workspaces).slice(0, NEW_AGENT_IN_LIMIT);
    for (const item of best) {
        if (item.target.kind !== 'place') continue;
        const target = item.target;
        if (input.current !== null && input.current.hostKey === target.hostKey && input.current.workspaceID === target.workspaceID) continue;
        const found = workspaceMatches.find((entry) => entry.hostKey === target.hostKey && entry.workspace.id === target.workspaceID);
        if (found === undefined) continue;
        const action = newAgentInAction({ hostKey: found.hostKey, workspaceID: found.workspace.id, name: found.workspace.name }, input.agentName);
        const offset = 'New agent in '.length;
        actions.push(actionItem(action, found.ranges.map(([start, end]) => [start + offset, end + offset] as const), found.score * 0.8));
    }

    const ranked = new Map<PhoneSearchSectionID, PhoneSearchItem[]>([
        ['workspaces', rankOf(workspaces)],
        ['panes', rankOf(panes)],
        ['tabs', rankOf(tabs)],
        ['actions', rankOf(actions)]
    ]);
    const sections = SECTION_ORDER.map((id) => section(id, ranked.get(id) ?? []))
        .filter((entry): entry is PhoneSearchSection => entry !== null)
        .map((entry, at) => ({ entry, at }))
        .sort((a, b) => (b.entry.items[0]?.score ?? 0) - (a.entry.items[0]?.score ?? 0) || a.at - b.at)
        .map(({ entry }) => entry);
    if (sections.length === 0) return EMPTY;
    const items = sections.flatMap((entry) => entry.items);
    return { sections, items, top: items[0] ?? null };
}

/** Every word matched the workspace's name, and nothing of the row's own. */
function onlyWorkspace(ranges: ReadonlyMap<string, readonly MatchRange[]>): boolean {
    return ranges.size === 1 && ranges.has('workspace');
}

function actionItem(action: PhoneSearchAction, titleRanges: readonly MatchRange[], score: number): PhoneSearchItem {
    return {
        id: `action:${action.id}`,
        kind: 'action',
        title: { text: action.title, ranges: titleRanges },
        subtitle: [plain(action.detail)],
        lead: { kind: 'glyph', glyph: action.glyph, tone: action.danger === true ? 'danger' : 'plain' },
        score,
        target: { kind: 'action', action }
    };
}
