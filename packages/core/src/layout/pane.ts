/**
 * The Pane record.
 * Spec: docs/pane-layout.md §13.
 *
 * The layout tree stores pane IDs only; this is the metadata the workspace's
 * pane collection holds alongside it. The two can legitimately disagree
 * (parked panes, `movingPane` edge cases).
 */

import type { PluginPaneDescriptor } from '@kelpi/protocol';
import type { PaneID } from './types.js';

/** Only `shell` panes have terminal surfaces / sync input / can be captured. */
export type PaneType = 'shell' | 'markdown' | 'scratchpad' | 'diff' | 'csv' | 'image' | 'web' | 'plugin';

export const PANE_TYPES: readonly PaneType[] = [
    'shell',
    'markdown',
    'scratchpad',
    'diff',
    'csv',
    'image',
    'web',
    'plugin'
];

/** Persisted as these exact rawValue strings — note camelCase waitingForInput. */
export type PaneStatus = 'idle' | 'running' | 'waitingForInput';

export const PANE_STATUSES: readonly PaneStatus[] = ['idle', 'running', 'waitingForInput'];

export type AgentKind = 'claude' | 'codex';

export const AGENT_KINDS: readonly AgentKind[] = ['claude', 'codex'];

/** Markdown preview body font size; ⌘0 resets to this. */
export const DEFAULT_MARKDOWN_FONT_SIZE = 14;

/** Unix seconds (float) — the persistence encoding for pane timestamps. */
export type EpochSeconds = number;

/**
 * Unix milliseconds — the JS-native clock the transient agent fields use (@kelpi/core/agent's
 * state machine stamps them with `Date.now()`). Named apart from `EpochSeconds` because
 * confusing the two silently renders a "0s" elapsed clock rather than failing.
 */
export type EpochMilliseconds = number;

export interface Pane {
    readonly unavailable?: { readonly type: string; readonly pluginJSON: string | null };
    /** Keys the layout leaf, the PTY surface, `--target`, `KELPI_PANE_ID`. */
    id: PaneID;
    label: string | null;
    type: PaneType;
    plugin?: PluginPaneDescriptor;
    /** Transient: live OSC title, display-only. */
    title: string | null;
    workingDirectory: string;
    /** Transient: recomputed live from workingDirectory. */
    gitBranch: string | null;
    status: PaneStatus;
    /** Markdown file path, or diff scope path; null for shells. */
    filePath: string | null;
    /** Transient: markdown view/edit toggle (⌘E). */
    isEditing: boolean;
    /** Transient: $EDITOR command run in an attached surface instead of the built-in editor. */
    externalEditorCommand: string | null;
    /** Persisted in the `content` column; never written to a file. */
    scratchpadContent: string | null;
    /**
     * Persisted (#324): a csv pane treats its first row as column headers (sticky, excluded from
     * sort). Defaults to true; meaningless for other pane types.
     */
    csvHeaderRow: boolean;
    /**
     * Persisted: a terminal pane's own text size in points, set by ⌘= / ⌘- under
     * `font-size-scope = pane`. Null = no size of its own: the pane follows the daemon-wide
     * ghostty `font-size`.
     */
    terminalFontSize: number | null;
    /**
     * Persisted: a scratchpad soft-wraps its lines to the pane instead of scrolling sideways (the
     * header's wrap toggle). Defaults to false; meaningless for other pane types.
     */
    scratchpadWrap: boolean;
    agentSessionID: string | null;
    /** Restore-only. A saved id alone cannot route Chat input to this shell. */
    pendingCodexSessionID?: string | null;
    /**
     * Transient and daemon-only (phase 2 Chat, agent-lifecycle.md §1.5): the file the bound
     * session's agent writes its transcript to, symlinks resolved, kept only once it was checked
     * to be a regular file inside the profile's transcript folder and named after
     * `agentSessionID` (`daemon/src/transcripts/`). It belongs to that session: the daemon's
     * reducer drops it whenever `agentSessionID` or `agentKind` changes, so a stale file can
     * never answer for a new session.
     *
     * It never leaves the daemon. `serializePane` (`daemon/src/ws/serialize.ts`) removes it and
     * sends `transcript` (the agent, or null) in its place, so no client, plugin or paired phone
     * ever holds a path it could ask for; a client mirror holds null here.
     */
    agentTranscriptPath: string | null;
    /** Persisted; deliberately NOT cleared when agentSessionID is cleared on load. */
    agentKind: AgentKind | null;
    /**
     * Persisted; the effective profile name (`KELPI_PROFILE`) the agent session was launched
     * under, so a resume can rebuild the same environment. Null = unknown → resume uses the
     * workspace's current profile. Last-known value, like `agentKind`.
     */
    agentProfileName: string | null;
    /** Transient: per-pane markdown font size. */
    markdownFontSize: number;
    /** Transient: `kelpi open --here` parked source pane. */
    parkedSourcePaneID: PaneID | null;
    /** Transient: set only on a non-running → running transition. Epoch MILLISECONDS. */
    agentStartedAt: EpochMilliseconds | null;
    /** Transient: in-flight Claude Code background units; non-zero keeps status running. */
    backgroundTaskCount: number;
    createdAt: EpochSeconds;
    lastActivityAt: EpochSeconds;
}

/** Fields that survive a restart, with their DB column names (§13.2). */
export const PANE_PERSISTED_COLUMNS: Readonly<Record<string, string>> = {
    id: 'id',
    label: 'label',
    type: 'type',
    workingDirectory: 'workingDirectory',
    status: 'status',
    filePath: 'filePath',
    scratchpadContent: 'content',
    csvHeaderRow: 'csvHeaderRow',
    terminalFontSize: 'terminalFontSize',
    scratchpadWrap: 'scratchpadWrap',
    agentSessionID: 'agentSessionID',
    pendingCodexSessionID: 'pendingCodexSessionID',
    agentKind: 'agentKind',
    agentProfileName: 'agentProfileName',
    createdAt: 'createdAt',
    lastActivityAt: 'lastActivityAt'
};

export const PANE_PERSISTED_FIELDS: readonly (keyof Pane)[] = [
    'id',
    'label',
    'type',
    'workingDirectory',
    'status',
    'filePath',
    'scratchpadContent',
    'csvHeaderRow',
    'terminalFontSize',
    'scratchpadWrap',
    'agentSessionID',
    'pendingCodexSessionID',
    'agentKind',
    'agentProfileName',
    'createdAt',
    'lastActivityAt'
];

/** Must be reconstructed as empty/defaults on load (§15.10). */
export const PANE_TRANSIENT_FIELDS: readonly (keyof Pane)[] = [
    'title',
    'gitBranch',
    'isEditing',
    'externalEditorCommand',
    'markdownFontSize',
    'parkedSourcePaneID',
    'agentStartedAt',
    'backgroundTaskCount',
    'agentTranscriptPath'
];

export interface NewPaneFields {
    id: PaneID;
    workingDirectory: string;
    createdAt: EpochSeconds;
    lastActivityAt: EpochSeconds;
    label?: string | null;
    type?: PaneType;
    status?: PaneStatus;
    filePath?: string | null;
    scratchpadContent?: string | null;
    csvHeaderRow?: boolean;
    terminalFontSize?: number | null;
    scratchpadWrap?: boolean;
    agentSessionID?: string | null;
    agentKind?: AgentKind | null;
    agentProfileName?: string | null;
}

/** Build a pane with spec defaults; transient fields always start empty. */
export function makePane(fields: NewPaneFields): Pane {
    return {
        id: fields.id,
        label: fields.label ?? null,
        type: fields.type ?? 'shell',
        title: null,
        workingDirectory: fields.workingDirectory,
        gitBranch: null,
        status: fields.status ?? 'idle',
        filePath: fields.filePath ?? null,
        isEditing: false,
        externalEditorCommand: null,
        scratchpadContent: fields.scratchpadContent ?? null,
        csvHeaderRow: fields.csvHeaderRow ?? true,
        terminalFontSize: fields.terminalFontSize ?? null,
        scratchpadWrap: fields.scratchpadWrap ?? false,
        agentSessionID: fields.agentSessionID ?? null,
        pendingCodexSessionID: null,
        agentTranscriptPath: null,
        agentKind: fields.agentKind ?? null,
        agentProfileName: fields.agentProfileName ?? null,
        markdownFontSize: DEFAULT_MARKDOWN_FONT_SIZE,
        parkedSourcePaneID: null,
        agentStartedAt: null,
        backgroundTaskCount: 0,
        createdAt: fields.createdAt,
        lastActivityAt: fields.lastActivityAt
    };
}

/** Reset every transient field to its default (load path, §15.10). */
export function resetTransientPaneFields(pane: Pane): Pane {
    return {
        ...pane,
        title: null,
        gitBranch: null,
        isEditing: false,
        externalEditorCommand: null,
        markdownFontSize: DEFAULT_MARKDOWN_FONT_SIZE,
        parkedSourcePaneID: null,
        agentStartedAt: null,
        backgroundTaskCount: 0,
        agentTranscriptPath: null
    };
}

export function isUsingExternalEditor(pane: Pane): boolean {
    return pane.externalEditorCommand !== null;
}

/** Only shell panes carry a terminal surface. */
export function isTerminalPane(pane: Pane): boolean {
    return pane.type === 'shell';
}
