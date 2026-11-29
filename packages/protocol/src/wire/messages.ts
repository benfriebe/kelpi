/**
 * Request shapes for every wire command (wire-protocol.md §6).
 *
 * Field names are the snake_case keys as they appear on the wire. Fields the decoder
 * defaults (per §6's "defaults" columns) are non-optional here and always carry the
 * documented default; fields with handler-chosen defaults stay optional/absent.
 *
 * `session_id` / `agent` ride along on any command for the dual-fire (§3.1); they live on
 * the decode result's `hook` record rather than on the individual message shapes, so a
 * daemon can only act on them through the dual-fire path (except `session-start` /
 * `session-end`, where the id IS the payload).
 */

import type { JsonObject } from '../json.js';
import type { PluginWireMessage } from '../plugins.js';
import type { AgentKind, DropZone, MoveDirection, SplitDirection, WorkspaceColor } from './vocab.js';

/** The shared pane-target triple (§5.7). */
export interface PaneTargetScope {
    pane_id?: string | undefined;
    target?: string | undefined;
    workspace?: string | undefined;
}

// ── 6.1 Agent lifecycle events (fire-and-forget; `pane_id` mandatory) ────────────────

export interface AgentStartMessage {
    command: 'start';
    pane_id: string;
    agent: AgentKind;
}

export interface AgentStopMessage {
    command: 'stop';
    pane_id: string;
    background_tasks: number;
    /**
     * #387: the text of the agent's final reply (Claude's Stop `last_assistant_message`),
     * non-empty, capped by the CLI at 64 KiB of UTF-8. Optional: absent from older CLIs.
     */
    last_assistant_message?: string | undefined;
    /** #387: present (and `true`) only when the CLI cut `last_assistant_message` to its cap. */
    last_assistant_message_truncated?: true | undefined;
    /** #387: the hook's `transcript_path`, non-empty. Optional: absent from older CLIs. */
    transcript_path?: string | undefined;
}

export interface AgentErrorMessage {
    command: 'error';
    pane_id: string;
    message: string;
}

export interface AgentNotificationMessage {
    command: 'notification';
    pane_id: string;
    title: string;
    body: string;
    background_tasks: number;
    /**
     * #387: Claude's Notification `notification_type` (`permission_prompt`, `idle_prompt`,
     * `elicitation_dialog`, ...), non-empty. Optional: absent from older CLIs.
     */
    notification_type?: string | undefined;
    /** #387: the hook's `transcript_path`, non-empty. Optional: absent from older CLIs. */
    transcript_path?: string | undefined;
    /** #387: the tool a Codex PermissionRequest asks about, non-empty. Optional. */
    tool_name?: string | undefined;
    /**
     * #483: the hook's own session id, non-empty, when the line carried one. A permission or
     * elicitation notification arms `resume` for this session (agent-lifecycle.md §5.11); its
     * §3.1 dual-fire still binds it to the pane, as on every other verb.
     */
    session_id?: string | undefined;
    /**
     * #483: the prompt this notification is about (`agentPromptKey`), sent by the CLI for a
     * Codex PermissionRequest, whose payload names the tool. The daemon records it as pending.
     */
    prompt_key?: string | undefined;
    /** #483: with `prompt_key`, the hook's `agent_id`, non-empty; absent on the main thread. */
    agent_id?: string | undefined;
}

/**
 * #483: a tool finished inside the agent's turn (Claude's PostToolUse / PostToolUseFailure,
 * Codex's PostToolUse). Puts a pane back to running after an answered permission prompt, and
 * only then: the daemon drops it unless a prompt for the same session armed it. Excluded from
 * the §3.1 dual-fire, whose synthetic session-start would zero the background count a resume
 * keeps.
 */
export interface AgentResumeMessage {
    command: 'resume';
    pane_id: string;
    /** The hook's session id, non-empty; absent only for a line with no stdin payload. */
    session_id?: string | undefined;
    /**
     * The finished tool as a prompt identity (`agentPromptKey` over the hook's `agent_id`,
     * `tool_name` and `tool_input`). A resume only applies by removing the pending prompt it
     * names; absent or unknown, it is ignored.
     */
    prompt_key?: string | undefined;
    /**
     * The hook's `agent_id` (absent on the main thread) and `tool_name`, both non-empty. When the
     * key matches nothing because Claude changed the input between prompt and result
     * (AskUserQuestion, ExitPlanMode), the daemon answers the oldest open prompt of this agent and
     * tool instead (agent-lifecycle.md §5.11).
     */
    agent_id?: string | undefined;
    tool_name?: string | undefined;
}

export interface SessionStartMessage {
    command: 'session-start';
    pane_id: string;
    session_id: string;
    agent: AgentKind;
    /**
     * The effective profile name (`KELPI_PROFILE`) of the environment the session runs in,
     * reported by the hook so a later resume can rebuild the same environment. Optional —
     * absent from older CLIs.
     */
    profile?: string | undefined;
    /** #387: the hook's `transcript_path`, non-empty. Optional: absent from older CLIs. */
    transcript_path?: string | undefined;
}

export interface SessionEndMessage {
    command: 'session-end';
    pane_id: string;
    session_id: string;
}

// ── 6.1.1 Agent permission requests (request/response; `pane_id` mandatory) ──────────

/**
 * #388: Claude's PermissionRequest hook, asking the selected `kelpi.agent.permissions`
 * provider for a decision. The reply carries it; the CLI prints Claude's decision JSON.
 */
export interface PermissionRequestMessage {
    command: 'permission-request';
    pane_id: string;
    /** Required non-empty: a line without it is dropped by the decode guard. */
    tool_name: string;
    /** The tool's arguments, a plain JSON object. Absent reads as `{}`. */
    tool_input: JsonObject;
    /** Present for MCP tools only. Optional non-empty strings, as are the two below. */
    mcp_server?: string | undefined;
    cwd?: string | undefined;
    permission_mode?: string | undefined;
    /**
     * #483: the hook's `agent_id` (a subagent or teammate), non-empty. With `tool_name` and
     * `tool_input` it names the prompt (`agentPromptKey`) a later `resume` must answer.
     */
    agent_id?: string | undefined;
    /**
     * The hook's own session id, when the line carried one. Its §3.1 dual-fire binds it to the
     * pane only after this message is handled, so the provider is told this one over the pane's
     * earlier binding.
     */
    session_id?: string | undefined;
}

// ── 6.2 Pane commands ───────────────────────────────────────────────────────────────

export interface PaneSplitMessage extends PaneTargetScope {
    command: 'pane-split';
    direction?: SplitDirection | undefined;
    path?: string | undefined;
    name?: string | undefined;
    /**
     * #295: take focus. Absent (or false) opens the new pane in the BACKGROUND: it joins the
     * layout and the workspace's focused pane does not change, so a user typing in another pane
     * keeps typing there. The window's own gestures send `true`; `kelpi ... --focus` does too.
     */
    focus?: boolean | undefined;
}

export interface PaneCreateMessage extends PaneTargetScope {
    command: 'pane-create';
    path?: string | undefined;
    name?: string | undefined;
    /** #295: as on `pane-split`; absent means background. */
    focus?: boolean | undefined;
}

export interface PaneCloseMessage extends PaneTargetScope {
    command: 'pane-close';
}

export interface PaneNameMessage extends PaneTargetScope {
    command: 'pane-name';
    name: string;
}

export interface PaneSendMessage extends PaneTargetScope {
    command: 'pane-send';
    target: string;
    text: string;
    bare: boolean;
    /** Refuse (`SCREEN_CHANGED`) unless the pane's screen revision is still this one (#390). */
    if_revision?: number | undefined;
}

export interface PaneSendKeyMessage extends PaneTargetScope {
    command: 'pane-send-key';
    target: string;
    /** Raw wire value: validated (lowercased) by the handler, which errors rather than drops. */
    key: string;
    /** Refuse (`SCREEN_CHANGED`) unless the pane's screen revision is still this one (#390). */
    if_revision?: number | undefined;
}

export interface PaneResizeMessage extends PaneTargetScope {
    command: 'pane-resize';
    /** Exactly one of `ratio` / `delta` is present (both or neither drops the message). */
    ratio?: number | undefined;
    delta?: number | undefined;
}

/** The range `pane-font-size` accepts: the Appearance tab's terminal Font size row's own. */
export const PANE_FONT_SIZE_MIN = 8;
export const PANE_FONT_SIZE_MAX = 32;

/**
 * A terminal pane's own text size (⌘= / ⌘- / ⌘0 under `font-size-scope = pane`). Exactly one of
 * `size` / `reset` is present: `size` is the pane's size in points (8-32), `reset` drops it so
 * the pane follows the daemon-wide ghostty `font-size` again.
 */
export interface PaneFontSizeMessage extends PaneTargetScope {
    command: 'pane-font-size';
    size?: number | undefined;
    reset: boolean;
}

/**
 * Clear a terminal pane's screen and scrollback (⌘K, Ghostty's `clear_screen`). The daemon
 * does the clearing, in the pane's output stream, so every viewer and the daemon's own copy of
 * the screen agree. A no-op on the alternate screen, where a full-screen app owns the grid.
 */
export interface PaneClearMessage extends PaneTargetScope {
    command: 'pane-clear';
}

export interface PaneMoveMessage {
    command: 'pane-move';
    pane_id: string;
    direction: MoveDirection;
    /**
     * #295: leave the moved pane focused. Absent (or false) moves it in the BACKGROUND: the
     * workspace's focused pane and history do not change and the caller is not focused first.
     * The window's keyboard move sends `true`; `kelpi pane move --focus` does too.
     */
    focus?: boolean | undefined;
}

export interface PaneMoveAdjacentMessage extends PaneTargetScope {
    command: 'pane-move-adjacent';
    target: string;
    anchor: string;
    zone: DropZone;
    /** #295: as on `pane-move`; absent means background (drag-to-dock sends `true`). */
    focus?: boolean | undefined;
}

export interface PaneMoveToWorkspaceMessage {
    command: 'pane-move-to-workspace';
    pane_id: string;
    /** Destination workspace name-or-id. */
    name: string;
    /** Raw wire field: the create flag rides here as the literal string `"true"`. */
    text?: string | undefined;
    /** Decoded quirk (§6.2): `text === "true"`, a string comparison, not a boolean. */
    create: boolean;
    /**
     * #298: follow the pane to its new workspace. Absent (or false) moves it in the BACKGROUND
     * (no reveal, the active workspace stays), unless it is the pane the user is typing in.
     */
    focus?: boolean | undefined;
}

export interface PaneListMessage {
    command: 'pane-list';
    pane_id?: string | undefined;
    workspace?: string | undefined;
    /** Raw wire value; an unknown scope is a handler error (`unknown scope: <scope>`). */
    scope?: string | undefined;
}

// ── workspace tabs on the control socket (workspace-feature.md §12, socket-handlers.md §4.17) ──

/**
 * The workspace a tab verb acts in, and the tab. The same verbs ride the window's WS channel
 * with exact ids (`workspace_id`, `tab_id`); here both are named, as every other control verb
 * names what it touches. The WS shape's ids are accepted too, and resolve by id only, so a
 * line written for the window acts on the tab it names and never on the caller's own.
 */
export interface TabScope {
    /** The caller's pane: its workspace, and its tab for a verb that takes one, when none is named. */
    pane_id?: string | undefined;
    /** Name-or-id; absent = the caller's workspace, else the active one. */
    workspace?: string | undefined;
    /** The workspace by exact id (the WS shape); never with `workspace`. */
    workspace_id?: string | undefined;
    /** A 1-based number, an id, or the title the tab bar shows. */
    tab?: string | undefined;
    /** The tab by exact id, in whichever workspace holds it (the WS shape); never with `tab`. */
    tab_id?: string | undefined;
}

export interface WorkspaceTabListMessage extends TabScope {
    command: 'workspace-tab-list';
    /** Every workspace's tabs rather than one workspace's. */
    all: boolean;
}

export interface WorkspaceTabNewMessage extends TabScope {
    command: 'workspace-tab-new';
    /** `terminal|same|agent|web|scratchpad`; absent = Settings "A new tab opens". */
    kind?: string | undefined;
    /** Names the new tab; absent leaves it named after its pane. */
    name?: string | undefined;
    /** 0-based insertion position; absent = Settings "New tabs go". */
    index?: number | undefined;
    /** After the last tab, whatever "New tabs go" says. */
    at_end: boolean;
    /** #295: show the new tab. Absent (or false) opens it in the BACKGROUND. */
    focus?: boolean | undefined;
    /** A web tab's address (`kind` web only); absent opens a blank page. */
    url?: string | undefined;
}

export interface WorkspaceTabSelectMessage extends TabScope {
    command: 'workspace-tab-select';
}

export interface WorkspaceTabRenameMessage extends TabScope {
    command: 'workspace-tab-rename';
    name?: string | undefined;
    /** Drop the name, so the tab is named after its focused pane again. */
    clear: boolean;
}

export interface WorkspaceTabMoveMessage extends TabScope {
    command: 'workspace-tab-move';
    /** The tab's 0-based position once moved. */
    index?: number | undefined;
    at_end: boolean;
}

export interface WorkspaceTabCloseMessage extends TabScope {
    command: 'workspace-tab-close';
    /**
     * Close even when the tab's panes hold agent sessions. Absent, the control socket refuses
     * such a close with the counts, as `workspace-delete` does; the WS verb never asks (the
     * window raises its own confirmation).
     */
    force: boolean;
}

export interface WorkspaceTabCloseOthersMessage extends TabScope {
    command: 'workspace-tab-close-others';
    /** As `workspace-tab-close`'s: close the other tabs even when they hold agent sessions. */
    force: boolean;
}

export interface WorkspaceTabSplitPanesMessage extends TabScope {
    command: 'workspace-tab-split-panes';
}

export interface WorkspaceTabMergePreviousMessage extends TabScope {
    command: 'workspace-tab-merge-previous';
}

export interface WorkspaceTabDuplicateMessage extends TabScope {
    command: 'workspace-tab-duplicate';
    /** #295: show the copy. Absent (or false) opens it in the BACKGROUND. */
    focus?: boolean | undefined;
}

export interface WorkspaceTabMoveToWorkspaceMessage extends TabScope {
    command: 'workspace-tab-move-to-workspace';
    /** Destination workspace: a name (any case), a slug or an id. One of this or `to_workspace_id`. */
    to_workspace?: string | undefined;
    /** Destination workspace by exact id (the WS shape). */
    to_workspace_id?: string | undefined;
    /** Follow the tab to its new workspace. Absent (or false) moves it in the BACKGROUND. */
    focus?: boolean | undefined;
}

export interface PaneMoveToNewTabMessage extends PaneTargetScope {
    command: 'pane-move-to-new-tab';
    /** 0-based position of the new tab; absent = just after the pane's own tab. */
    index?: number | undefined;
    at_end: boolean;
    /** #295: show the new tab. Absent (or false) moves the pane in the BACKGROUND. */
    focus?: boolean | undefined;
}

export interface PaneMoveToTabMessage extends PaneTargetScope {
    command: 'pane-move-to-tab';
    /** A 1-based number, an id, or a title, in the pane's workspace. One of this or `tab_id`. */
    tab?: string | undefined;
    /** The tab by exact id (the WS shape). */
    tab_id?: string | undefined;
    /** Dock beside this pane of the tab (name-or-uuid), on `zone`; absent = beside its focused pane. */
    anchor?: string | undefined;
    /** The same by exact pane id (the WS shape's `target_pane_id`). */
    anchor_id?: string | undefined;
    zone?: DropZone | undefined;
    /** #295: show the tab the pane went to. Absent (or false) moves it in the BACKGROUND. */
    focus?: boolean | undefined;
}

export interface PaneCaptureMessage extends PaneTargetScope {
    command: 'pane-capture';
    lines?: number | undefined;
    scrollback: boolean;
    /** Wait for this many ms of no output before reading, up to the daemon's cap (#390). */
    settle_ms?: number | undefined;
}

export interface PaneSyncMessage {
    command: 'pane-sync';
    pane_id?: string | undefined;
    workspace?: string | undefined;
    /** Raw wire value (`on|off|toggle|status`); validated by the handler. */
    action: string;
}

export interface PaneSyncExcludeMessage extends PaneTargetScope {
    command: 'pane-sync-exclude';
    target: string;
    excluded: boolean;
}

// ── 6.3 Workspace commands ──────────────────────────────────────────────────────────

export interface WorkspaceListMessage {
    command: 'workspace-list';
    group?: string | undefined;
    /** app-state-core.md §2.9: list only the workspaces nested under this one (name-or-id). */
    parent?: string | undefined;
}

export interface WorkspaceCreateMessage {
    command: 'workspace-create';
    name?: string | undefined;
    path?: string | undefined;
    color?: WorkspaceColor | undefined;
    group?: string | undefined;
    profile?: string | undefined;
    worktree?: string | undefined;
    branch?: string | undefined;
    /**
     * Absent is NOT false (app-state-core.md §5.5): a worktree created in a group whose
     * `createWorktree` switch is on defaults to updating main, so the handler needs to tell
     * "not said" from "said no" (`--no-update-main`). Absent everywhere else still means false.
     */
    update_main?: boolean | undefined;
    repo?: string | undefined;
    /** Create the workspace already muted (agent-lifecycle §7.6). */
    muted?: boolean | undefined;
    /**
     * Create the workspace with this icon, in `workspace-icon`'s spelling and with its
     * validation; absent = the letter avatar.
     */
    icon?: string | undefined;
    /**
     * Store the name exactly as given: a leading emoji stays in the name instead of becoming
     * the icon (socket-handlers.md §6.8). Absent or false lifts it.
     */
    keep_emoji?: boolean | undefined;
    /**
     * §5.5: apply the group's default repository (and its worktree switch) to what the request
     * leaves unsaid. Defaults to true. The New Workspace sheet sends false: it has already shown
     * the group's defaults and the user's final choice is in the request, including "no repo".
     */
    group_defaults: boolean;
    /**
     * app-state-core.md §2.9: nest the new workspace under this one (name-or-id). The child
     * follows its parent's placement, so it cannot be combined with `group`.
     */
    parent?: string | undefined;
    /**
     * §2.9: nest under the workspace holding this pane (`kelpi workspace create --nested`
     * forwards `KELPI_PANE_ID`). Exclusive with `parent`.
     */
    parent_pane_id?: string | undefined;
    /** On a background nested create, start a childless parent collapsed; otherwise keep its state. */
    collapse_parent?: boolean | undefined;
    /**
     * #307: switch to the new workspace. Absent (or false) creates it in the BACKGROUND: no
     * window is revealed to it and the daemon's active workspace does not move. The window's
     * own gestures send `true`; `kelpi workspace create --focus` does too.
     */
    focus?: boolean | undefined;
    /**
     * Start an agent in the workspace's first pane (§6.3, agent-lifecycle.md §6.5). The RAW
     * string, never `parseAgentKind`'s answer: that maps an unknown value to `claude`, and a typo
     * must reach the handler so it can refuse it (`parseStartAgent` / `unknownStartAgentError`)
     * before anything is created. Empty string = absent. The daemon owns the command it types
     * (`agent-claude-command` / `agent-codex-command`); a request only ever names the kind.
     */
    start_agent?: string | undefined;
    /**
     * Text for the agent, verbatim from the wire (no empty-string normalization): the handler
     * normalizes it once (`@kelpi/core/agent`'s `normalizeAgentPrompt`) for both delivery modes.
     * Present without `start_agent` is an error, even when empty.
     */
    agent_prompt?: string | undefined;
    /**
     * True = pass the prompt on the launch line, so the agent submits it at once ("send");
     * false (the default) = paste it into the agent's input once it is ready ("prefill"). True
     * without `start_agent` is an error.
     */
    send_prompt: boolean;
}

/**
 * app-state-core.md §2.9: nest an existing workspace under another, or reorder it among that
 * parent's children. Request/response, unlike `workspace-move`, because nesting can be refused
 * (one level deep) and the caller needs to hear why. Un-nesting is `workspace-move`.
 */
export interface WorkspaceNestMessage {
    command: 'workspace-nest';
    name: string;
    parent: string;
    /** Post-remove index among the parent's children; absent = append. */
    index?: number | undefined;
}

export interface WorkspaceMoveMessage {
    command: 'workspace-move';
    name: string;
    /** Absent = move to top level. */
    group?: string | undefined;
    index?: number | undefined;
}

export interface WorkspaceDeleteMessage {
    command: 'workspace-delete';
    name: string;
    force: boolean;
    /**
     * §WS-156 / §APP-067 — may this delete leave ZERO workspaces behind?
     *
     * **Not a wire field.** It has no entry in wire-protocol.md §7's dictionary and `decode.ts`
     * never reads it, so nothing arriving over the control socket can set it: `kelpi workspace
     * delete` is byte-identical and still refuses the last workspace. It exists on this message
     * because the GUI's own `delete-workspace` verb — WS-only, like `rename-workspace`, and
     * therefore outside the CLI's vocabulary forever — CONSTRUCTS this message directly
     * (`daemon/src/ws/sync.ts`) rather than decoding one.
     *
     * The shipped app is deliberately asymmetric here: the CLI and the sidebar's Delete both
     * refuse at one workspace (`.disabled(store.workspaces.count <= 1)`), while ⌘W closing the
     * last pane of the last workspace may reach zero — and the window lands on the "No workspace
     * selected" empty state, which exists precisely because it can. The port put that guard in
     * the one handler both routes share, which made the GUI stricter than the Swift and the empty
     * state unreachable by any gesture. This is that asymmetry, restored.
     */
    allow_last?: boolean | undefined;
    /**
     * app-state-core.md §2.9: delete the workspace's nested workspaces with it. Absent or false
     * promotes them into the parent's sidebar slot instead.
     */
    cascade?: boolean | undefined;
    /**
     * Worktree cleanup (graft-git.md §8.7): the linked worktrees (paths, as the preview named
     * them) that go with this workspace and its batch: a delete dialog's ticked rows. Only a
     * worktree one of those workspaces had a row for is planned; the daemon re-plans each at
     * delete time and removes only what is still safe, never forcing.
     */
    worktree_paths?: readonly string[] | undefined;
    /**
     * Of `worktree_paths`, the ones the user agreed to lose uncommitted changes in: removed
     * with `git worktree remove --force` when uncommitted changes are the ONLY thing keeping
     * them (never one another workspace uses, one with a worktree inside it, or a detached
     * HEAD holding commits no branch has). Ignored with `prune_worktrees`, which never forces.
     */
    force_worktree_paths?: readonly string[] | undefined;
    /**
     * `kelpi workspace delete --prune-worktree`, and the window's `remove` setting: every
     * worktree Kelpi made (inside the worktree base path) that the workspace, or its batch, had
     * a row for or a shell in, and that is safe to remove. Chosen by the daemon, on its own host.
     */
    prune_worktrees?: boolean | undefined;
    /** Also delete a removed worktree's branch when every commit on it is reachable elsewhere. */
    delete_branches?: boolean | undefined;
    /**
     * Workspaces deleted EARLIER in the same gesture (a bulk or group delete) whose worktrees
     * this delete's cleanup covers too. Only ones the daemon actually deleted, within the last
     * two minutes, count; any other id is ignored, so a workspace a plugin hook kept is still
     * a sharer.
     */
    batch_ids?: readonly string[] | undefined;
    /**
     * Also stop the services the deleted workspaces own (docs/running-services.md §6, D3): found
     * before the delete, stopped after it succeeds, so a refused delete stops nothing. Owner-only
     * over WebSocket.
     */
    stop_services?: boolean | undefined;
}

export interface WorkspaceProfileMessage {
    command: 'workspace-profile';
    name: string;
    /** Absent (or empty on the wire) = clear the assignment. */
    profile?: string | undefined;
}

export interface WorkspaceLabelMessage {
    command: 'workspace-label';
    name: string;
    /** Raw wire value (`set|add|remove|clear`); an unknown op is a handler error. */
    label_op: string;
    label_values: readonly string[];
}

export interface WorkspaceMuteMessage {
    command: 'workspace-mute';
    name: string;
    /** Absent = toggle the current state. */
    muted?: boolean | undefined;
}

/**
 * The CLI's spelling of the sidebar's inline rename (#266). The GUI keeps its WS-only
 * `rename-workspace`, which addresses the workspace by id; this one takes a name-or-id like
 * every other `workspace-*` verb, so it resolves (and refuses) the way they do.
 */
export interface WorkspaceRenameMessage {
    command: 'workspace-rename';
    name: string;
    /** Required non-empty on the wire; the handler trims it and refuses whitespace only. */
    new_name: string;
    /**
     * Store the name exactly as given: a leading emoji stays in the name instead of becoming
     * the icon (socket-handlers.md §6.8). Absent or false lifts it.
     */
    keep_emoji?: boolean | undefined;
}

/**
 * The CLI's spelling of the sidebar's "Change Icon". The GUI keeps its WS-only
 * `set-workspace-icon`, which addresses the workspace by id; this one takes a name-or-id like
 * every other `workspace-*` verb, so it resolves (and refuses) the way they do.
 */
export interface WorkspaceIconMessage {
    command: 'workspace-icon';
    name: string;
    /**
     * The flat DB spelling (`"emoji:🔥"` / `"system:star"`), kept verbatim for the handler,
     * which validates it; absent (or `null`) clears the icon back to the letter avatar.
     */
    icon?: string | undefined;
}

/**
 * The CLI's spelling of the sidebar's colour picker (#393). The GUI keeps its WS-only
 * `set-bulk-color`, which addresses workspaces by id; this one takes a name-or-id like every
 * other `workspace-*` verb, so it resolves (and refuses) the way they do.
 */
export interface WorkspaceColorMessage {
    command: 'workspace-color';
    name: string;
    /**
     * One of the ten `WORKSPACE_COLORS`, kept verbatim for the handler, which trims, lowercases
     * and validates it, so a refusal can say why. There is no "clear": a workspace always has a
     * colour.
     */
    color?: string | undefined;
}

// ── 6.4 Group commands ──────────────────────────────────────────────────────────────

export interface GroupListMessage {
    command: 'group-list';
}

export interface GroupCreateMessage {
    command: 'group-create';
    name: string;
    color?: WorkspaceColor | undefined;
    /**
     * Store the name exactly as given: a leading emoji stays in the name instead of becoming
     * the icon (socket-handlers.md §6.8). Absent or false lifts it.
     */
    keep_emoji?: boolean | undefined;
}

export interface GroupRenameMessage {
    command: 'group-rename';
    name: string;
    new_name: string;
    /**
     * Store the name exactly as given: a leading emoji stays in the name instead of becoming
     * the icon (socket-handlers.md §6.8). Absent or false lifts it.
     */
    keep_emoji?: boolean | undefined;
}

export interface GroupDeleteMessage {
    command: 'group-delete';
    name: string;
    cascade: boolean;
}

/**
 * The group's own slot in the SIDEBAR's top-level order (app-state-core.md §4.7), which is the
 * header drag. `group-reorder` is the other axis: it rewrites a group's `childOrder`, and cannot
 * express this move.
 */
export interface GroupMoveMessage {
    command: 'group-move';
    name: string;
    index: number;
}

/**
 * app-state-core.md §5.5: a group's default repository and its "new workspaces create a
 * worktree from latest main" switch. `repo` (a path; registered if the registry lacks it),
 * `repo_id` (a registry row, taken as is) and `clear` are mutually exclusive, and
 * `create_worktree` may ride with any of them or alone.
 */
export interface GroupSetRepoMessage {
    command: 'group-set-repo';
    name: string;
    repo?: string | undefined;
    repo_id?: string | undefined;
    clear: boolean;
    create_worktree?: boolean | undefined;
}

export interface GroupReorderMessage {
    command: 'group-reorder';
    name: string;
    order: readonly string[];
}

export interface GroupSortMessage {
    command: 'group-sort';
    name: string;
    /** Raw wire value (`name|last-activity|last-accessed|last-modified`). */
    by: string;
    descending: boolean;
}

// ── 6.5 Layout commands ─────────────────────────────────────────────────────────────

export interface LayoutCycleMessage {
    command: 'layout-cycle';
    pane_id: string;
}

export interface LayoutSelectMessage {
    command: 'layout-select';
    pane_id: string;
    /** Raw layout name; validated silently by the handler. */
    name: string;
}

// ── 6.6 File / diff commands ────────────────────────────────────────────────────────

export interface OpenMessage {
    command: 'open';
    path: string;
    pane_id?: string | undefined;
    reuse: boolean;
    /** #295: as on `pane-split`; absent means background. */
    focus?: boolean | undefined;
    /**
     * #324: `'markdown'` forces a markdown pane (`kelpi md data.csv`). Absent, the daemon picks
     * by extension: `.csv`/`.tsv` open as a csv pane, everything else as markdown.
     */
    as?: 'markdown' | undefined;
}

export interface DiffMessage {
    command: 'diff';
    repo_path: string;
    target_path?: string | undefined;
    pane_id?: string | undefined;
    /** #298: as on `pane-split`; absent means background. */
    focus?: boolean | undefined;
}

// ── 6.7 Graft commands ──────────────────────────────────────────────────────────────

export interface GraftStartMessage {
    command: 'graft-start';
    workspace?: string | undefined;
    repo?: string | undefined;
    pane_id?: string | undefined;
}

export interface GraftStopMessage {
    command: 'graft-stop';
    workspace?: string | undefined;
    repo?: string | undefined;
    pane_id?: string | undefined;
}

export interface GraftStatusMessage {
    command: 'graft-status';
}

// ── 6.8 ping ────────────────────────────────────────────────────────────────────────

export interface PingMessage {
    command: 'ping';
}

/**
 * #372: restart every terminal still on an older terminal host on the current one, resuming
 * their agents, so the old host can exit. Replies `{ panes, resumed }`.
 */
export interface RestartOldTerminalsMessage {
    command: 'restart-old-terminals';
}

// ── 6.11 Running services ───────────────────────────────────────────────────────────

/**
 * The dev servers, listening processes and Docker containers running on the daemon's host,
 * each attributed to the workspace whose pane started it (docs/running-services.md). A read:
 * the daemon scans on demand. With neither `workspace` nor `scope: 'current'`, every service
 * that belongs to a workspace or to a worktree is listed; `all` adds the ones started outside
 * Kelpi and agents' own local ports. Replies `{ services, scanned_at, warnings }`.
 */
export interface RunningListMessage {
    command: 'running-list';
    /** The requesting pane, for `scope: 'current'`. */
    pane_id?: string | undefined;
    /** Only services owned by this workspace (name or id, strictly resolved). */
    workspace?: string | undefined;
    /** `current` = the requesting pane's workspace. Any other value is refused. */
    scope?: string | undefined;
    all: boolean;
}

/** `running-stop` limits: services per request, and the longest wait for them to exit. */
export const RUNNING_STOP_MAX_IDS = 100;
export const RUNNING_STOP_MAX_WAIT_MS = 30_000;
export const RUNNING_STOP_DEFAULT_WAIT_MS = 5_000;

/**
 * Stop running services (docs/running-services.md §6): `ids` from `running-list`, or the one
 * service listening on `port`. A pane's foreground job gets Ctrl-C; a process stack SIGTERM
 * (SIGKILL with `force`); a compose project or container Docker's stop (kill with `force`).
 * Replies `{ results }`, one per service, after waiting up to `wait_ms` for them to exit.
 * Owner-only over WebSocket: a paired device is refused.
 */
export interface RunningStopMessage {
    command: 'running-stop';
    /** Services by `running-list` id. Exactly one of `ids` and `port`. */
    ids?: readonly string[] | undefined;
    /** The service with a listener on this port (1 to 65535). */
    port?: number | undefined;
    /** One member instead of the whole service: a process id, or a container id. One service only. */
    member?: string | undefined;
    /** SIGKILL a process stack, kill a container. */
    force: boolean;
    /** The caller asked its user: required to stop a service started outside Kelpi (D2). */
    confirmed: boolean;
    /** How long to wait for the stopped processes to exit; 0 = do not wait. Default 5000, at most 30000. */
    wait_ms?: number | undefined;
    /**
     * **Not a wire field** (like `workspace-delete`'s `allow_last`): `decode.ts` never reads it.
     * The WebSocket session sets it for a paired device (a phone), which may stop what belongs to
     * a workspace or a deleted worktree but not what was started outside Kelpi
     * (docs/running-services.md §6, phase 5).
     */
    paired?: boolean | undefined;
}

// ── 6.9 Web pane commands ───────────────────────────────────────────────────────────

export interface WebOpenMessage {
    command: 'web-open';
    url: string;
    private: boolean;
    /** Informational only: scopes which workspace the new pane lands in. */
    pane_id?: string | undefined;
    /**
     * WEB-011: the pane the new one splits off, and which way it splits.
     *
     * The CLI never sends either — `kelpi web open` splits the *focused* pane, exactly as Swift's
     * `handleWebOpen` does. They exist for the two GUI gestures Swift performs in-process and
     * this port has to express on the wire: the pane header's globe button (click = split right,
     * ⇧-click = split down) and the pane context menu's "New Web Pane". Both names are already
     * in the wire field dictionary (§7), so nothing new rides the protocol.
     */
    target?: string | undefined;
    direction?: SplitDirection | undefined;
    /** #295: as on `pane-split`; absent means background. */
    focus?: boolean | undefined;
    /**
     * #375: the GUI sent this for the user's own gesture. Only then can the page it loads go into
     * the browsing history; the CLI never sends it, so nothing an agent loads is recorded.
     */
    gesture?: true | undefined;
    /**
     * A link clicked in a terminal opens as a new tab of a web pane the workspace already has,
     * rather than splitting off another pane. Ignored for a private open, and when the workspace
     * has no (non-private) web pane, which is when a pane is split as usual.
     */
    reuse?: true | undefined;
}

export interface WebNavigateMessage extends PaneTargetScope {
    command: 'web-navigate';
    url: string;
    /**
     * #375: the GUI sent this for the user's own gesture. Only then can the page it loads go into
     * the browsing history; the CLI never sends it, so nothing an agent loads is recorded.
     */
    gesture?: true | undefined;
    /** #375: the URL bar's submit or a picked suggestion, which history ranks as typed. */
    typed?: true | undefined;
}

export interface WebUrlMessage extends PaneTargetScope {
    command: 'web-url';
}

export interface WebBackMessage extends PaneTargetScope {
    command: 'web-back';
    /** #375: as on `web-navigate`. */
    gesture?: true | undefined;
}

export interface WebForwardMessage extends PaneTargetScope {
    command: 'web-forward';
    /** #375: as on `web-navigate`. */
    gesture?: true | undefined;
}

export interface WebReloadMessage extends PaneTargetScope {
    command: 'web-reload';
    hard: boolean;
    /** #375: as on `web-navigate`. */
    gesture?: true | undefined;
}

export interface WebCaptureMessage extends PaneTargetScope {
    command: 'web-capture';
    /** Raw wire value, defaulted to `meta`; an unknown mode is a handler error. */
    mode: string;
}

export interface WebTabsMessage extends PaneTargetScope {
    command: 'web-tabs';
}

export interface WebTabNewMessage extends PaneTargetScope {
    command: 'web-tab-new';
    /** Empty string = blank tab. */
    url: string;
    make_active: boolean;
    /** #375: as on `web-navigate`. */
    gesture?: true | undefined;
    /**
     * #298: focus the pane first, so a blank tab's URL bar may take the caret. Absent (or
     * false) leaves focus alone. Independent of `gesture`, which says who drives the tab.
     */
    focus?: boolean | undefined;
}

export interface WebTabCloseMessage extends PaneTargetScope {
    command: 'web-tab-close';
    tab: string;
}

export interface WebTabSelectMessage extends PaneTargetScope {
    command: 'web-tab-select';
    tab: string;
}

export interface WebConsoleMessage extends PaneTargetScope {
    command: 'web-console';
    since: number;
    level?: string | undefined;
    clear: boolean;
    follow: boolean;
}

export interface WebInspectMessage extends PaneTargetScope {
    command: 'web-inspect';
    send_to?: string | undefined;
    submit: boolean;
    disarm: boolean;
}

export interface WebInspectResultMessage extends PaneTargetScope {
    command: 'web-inspect-result';
    clear: boolean;
}

export interface WebPrivateMessage extends PaneTargetScope {
    command: 'web-private';
    private: boolean;
}

export interface WebCookiesListMessage extends PaneTargetScope {
    command: 'web-cookies-list';
}

export interface WebCookiesClearMessage extends PaneTargetScope {
    command: 'web-cookies-clear';
    domain?: string | undefined;
    all: boolean;
}

export interface WebCookiesDeleteMessage extends PaneTargetScope {
    command: 'web-cookies-delete';
    name: string;
    domain?: string | undefined;
}

export interface WebClickMessage extends PaneTargetScope {
    command: 'web-click';
    selector: string;
    double: boolean;
    right: boolean;
    /** `at_x`/`at_y` only apply when BOTH are present; otherwise the element center is used. */
    at_x?: number | undefined;
    at_y?: number | undefined;
}

export interface WebTypeMessage extends PaneTargetScope {
    command: 'web-type';
    selector: string;
    /** Required present; an empty string is allowed. */
    text: string;
    submit: boolean;
    replace: boolean;
}

export interface WebQueryTextMessage extends PaneTargetScope {
    command: 'web-q-text';
    selector: string;
    max_bytes?: number | undefined;
}

export interface WebQueryAttrMessage extends PaneTargetScope {
    command: 'web-q-attr';
    selector: string;
    attribute: string;
}

export interface WebQueryCountMessage extends PaneTargetScope {
    command: 'web-q-count';
    selector: string;
}

export interface WebQueryExistsMessage extends PaneTargetScope {
    command: 'web-q-exists';
    selector: string;
}

export interface WebQueryDomMessage extends PaneTargetScope {
    command: 'web-q-dom';
    selector: string;
    max_bytes?: number | undefined;
}

export interface WebWaitMessage extends PaneTargetScope {
    /** Exactly one of `selector` / `url_match` is present. */
    command: 'web-wait';
    selector?: string | undefined;
    url_match?: string | undefined;
    for?: string | undefined;
    /** 0 (or absent) means "the JS-side default", currently 10000 ms. */
    timeout_ms: number;
}

export interface WebSelectMessage extends PaneTargetScope {
    command: 'web-select';
    selector: string;
    /** Required present; an empty string is allowed. */
    value_or_label: string;
}

export interface WebScrollMessage extends PaneTargetScope {
    command: 'web-scroll';
    selector: string;
    /** Raw wire value defaulted to `center` (`start|center|end`). */
    block: string;
    /** Raw wire value defaulted to `instant` (`instant|smooth`). */
    behavior: string;
}

export interface WebHoverMessage extends PaneTargetScope {
    command: 'web-hover';
    selector: string;
}

export interface WebKeyMessage extends PaneTargetScope {
    command: 'web-key';
    key: string;
    /** Absent = `document.activeElement`. */
    selector?: string | undefined;
}

export interface WebExecMessage extends PaneTargetScope {
    command: 'web-exec';
    script: string;
}

// ── Union ───────────────────────────────────────────────────────────────────────────

export type WireMessage =
    | PluginWireMessage
    | AgentStartMessage
    | AgentStopMessage
    | AgentErrorMessage
    | AgentNotificationMessage
    | AgentResumeMessage
    | SessionStartMessage
    | SessionEndMessage
    | PermissionRequestMessage
    | PaneSplitMessage
    | PaneCreateMessage
    | PaneCloseMessage
    | PaneNameMessage
    | PaneSendMessage
    | PaneSendKeyMessage
    | PaneResizeMessage
    | PaneFontSizeMessage
    | PaneClearMessage
    | PaneMoveMessage
    | PaneMoveAdjacentMessage
    | PaneMoveToWorkspaceMessage
    | PaneListMessage
    | PaneCaptureMessage
    | PaneSyncMessage
    | PaneSyncExcludeMessage
    | WorkspaceTabListMessage
    | WorkspaceTabNewMessage
    | WorkspaceTabSelectMessage
    | WorkspaceTabRenameMessage
    | WorkspaceTabMoveMessage
    | WorkspaceTabCloseMessage
    | WorkspaceTabCloseOthersMessage
    | WorkspaceTabSplitPanesMessage
    | WorkspaceTabMergePreviousMessage
    | WorkspaceTabDuplicateMessage
    | WorkspaceTabMoveToWorkspaceMessage
    | PaneMoveToNewTabMessage
    | PaneMoveToTabMessage
    | WorkspaceListMessage
    | WorkspaceCreateMessage
    | WorkspaceMoveMessage
    | WorkspaceNestMessage
    | WorkspaceDeleteMessage
    | WorkspaceProfileMessage
    | WorkspaceLabelMessage
    | WorkspaceMuteMessage
    | WorkspaceRenameMessage
    | WorkspaceIconMessage
    | WorkspaceColorMessage
    | GroupListMessage
    | GroupCreateMessage
    | GroupRenameMessage
    | GroupDeleteMessage
    | GroupMoveMessage
    | GroupSetRepoMessage
    | GroupReorderMessage
    | GroupSortMessage
    | LayoutCycleMessage
    | LayoutSelectMessage
    | OpenMessage
    | DiffMessage
    | GraftStartMessage
    | GraftStopMessage
    | GraftStatusMessage
    | PingMessage
    | RunningListMessage
    | RunningStopMessage
    | RestartOldTerminalsMessage
    | WebOpenMessage
    | WebNavigateMessage
    | WebUrlMessage
    | WebBackMessage
    | WebForwardMessage
    | WebReloadMessage
    | WebCaptureMessage
    | WebTabsMessage
    | WebTabNewMessage
    | WebTabCloseMessage
    | WebTabSelectMessage
    | WebConsoleMessage
    | WebInspectMessage
    | WebInspectResultMessage
    | WebPrivateMessage
    | WebCookiesListMessage
    | WebCookiesClearMessage
    | WebCookiesDeleteMessage
    | WebClickMessage
    | WebTypeMessage
    | WebQueryTextMessage
    | WebQueryAttrMessage
    | WebQueryCountMessage
    | WebQueryExistsMessage
    | WebQueryDomMessage
    | WebWaitMessage
    | WebSelectMessage
    | WebScrollMessage
    | WebHoverMessage
    | WebKeyMessage
    | WebExecMessage;

export type WireCommandName = WireMessage['command'];

/**
 * Stage 1 of the parse pipeline (§3): commands matched by name BEFORE the mandatory
 * `pane_id` guard, which is why they work from a plain shell with no `KELPI_PANE_ID`.
 */
export const EXPLICIT_CHAIN_COMMANDS: ReadonlySet<WireCommandName> = new Set([
    'plugin',
    'workspace-create',
    'workspace-list',
    'workspace-move',
    'workspace-nest',
    'workspace-delete',
    'workspace-profile',
    'workspace-label',
    'workspace-mute',
    'workspace-rename',
    'workspace-icon',
    'workspace-color',
    'group-list',
    'group-create',
    'group-rename',
    'group-delete',
    'group-move',
    'group-set-repo',
    'group-reorder',
    'group-sort',
    'open',
    'diff',
    'pane-close',
    'pane-list',
    'pane-capture',
    'graft-start',
    'graft-stop',
    'graft-status',
    'ping',
    'restart-old-terminals',
    'running-list',
    'running-stop',
    'pane-sync',
    'pane-sync-exclude',
    'pane-send-key',
    'pane-send',
    'pane-split',
    'pane-create',
    'pane-name',
    'pane-resize',
    'pane-font-size',
    'pane-clear',
    'pane-move-adjacent',
    'workspace-tab-list',
    'workspace-tab-new',
    'workspace-tab-select',
    'workspace-tab-rename',
    'workspace-tab-move',
    'workspace-tab-close',
    'workspace-tab-close-others',
    'workspace-tab-split-panes',
    'workspace-tab-merge-previous',
    'workspace-tab-duplicate',
    'workspace-tab-move-to-workspace',
    'pane-move-to-new-tab',
    'pane-move-to-tab',
    'web-open',
    'web-navigate',
    'web-url',
    'web-back',
    'web-forward',
    'web-reload',
    'web-capture',
    'web-tabs',
    'web-tab-new',
    'web-tab-close',
    'web-tab-select',
    'web-console',
    'web-inspect',
    'web-inspect-result',
    'web-private',
    'web-cookies-list',
    'web-cookies-clear',
    'web-cookies-delete',
    'web-click',
    'web-type',
    'web-q-text',
    'web-q-attr',
    'web-q-count',
    'web-q-exists',
    'web-q-dom',
    'web-wait',
    'web-select',
    'web-scroll',
    'web-hover',
    'web-key',
    'web-exec'
]);

/**
 * Stage 3 of the parse pipeline (§3): reached only after the mandatory-`pane_id` guard,
 * so a missing or syntactically invalid `pane_id` drops these messages.
 */
export const PANE_ID_REQUIRED_COMMANDS: ReadonlySet<WireCommandName> = new Set([
    'start',
    'stop',
    'error',
    'notification',
    'resume',
    'session-start',
    'session-end',
    'permission-request',
    'pane-move',
    'pane-move-to-workspace',
    'layout-cycle',
    'layout-select'
]);

export const WIRE_COMMANDS: readonly WireCommandName[] = [
    ...EXPLICIT_CHAIN_COMMANDS,
    ...PANE_ID_REQUIRED_COMMANDS
];

export function isWireCommand(command: string): command is WireCommandName {
    return (
        EXPLICIT_CHAIN_COMMANDS.has(command as WireCommandName) ||
        PANE_ID_REQUIRED_COMMANDS.has(command as WireCommandName)
    );
}
