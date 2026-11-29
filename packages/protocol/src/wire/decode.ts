/**
 * The type-strict request decoder (wire-protocol.md §2.2, §3, §6).
 *
 * Contract, in order:
 *   1. one JSON object per line (leading/trailing whitespace trimmed);
 *   2. a known key with the wrong JSON type poisons the whole message; unknown keys are
 *      ignored; JSON `null` reads as absent;
 *   3. listed optional string fields normalize an empty string to absent;
 *   4. explicit-chain commands are matched BEFORE the mandatory-`pane_id` guard;
 *   5. per-command guards decide drop-vs-error semantics.
 *
 * A rejection is a *typed* value rather than an exception: the Swift server drops these
 * lines silently, while the daemon may answer allowlisted commands with
 * `{"ok":false,"error":…}` (PLAN.md "deliberate fixes"). Keeping the command name on the
 * rejection is what makes that choice possible.
 */

import { createFieldAccess, validateWireFields, type WireFieldAccess, type WireFieldName } from './fields.js';
import {
    EXPLICIT_CHAIN_COMMANDS,
    PANE_FONT_SIZE_MAX,
    PANE_FONT_SIZE_MIN,
    PANE_ID_REQUIRED_COMMANDS,
    RUNNING_STOP_MAX_IDS,
    RUNNING_STOP_MAX_WAIT_MS,
    isWireCommand,
    type PaneTargetScope,
    type TabScope,
    type WireCommandName,
    type WireMessage
} from './messages.js';
import { parseAgentKind, parseDropZone, parseMoveDirection, parseSplitDirection, parseWorkspaceColor, type AgentKind } from './vocab.js';

export type WireRejectionReason =
    | 'invalid-json'
    | 'not-an-object'
    | 'missing-command'
    | 'unknown-command'
    | 'field-type'
    | 'guard';

export interface WireRejection {
    readonly ok: false;
    readonly reason: WireRejectionReason;
    readonly detail: string;
    /** Present whenever the `command` key was readable — lets the daemon decide to reply. */
    readonly command?: string | undefined;
    readonly field?: string | undefined;
}

/** Fields that ride on any command and feed the `session_id` dual-fire (§3.1). */
export interface WireHookFields {
    readonly pane_id?: string | undefined;
    readonly session_id?: string | undefined;
    readonly agent: AgentKind;
    /** `KELPI_PROFILE` as reported by the hook; rides the dual-fire beside `session_id`. */
    readonly profile?: string | undefined;
}

export interface WireDecodeSuccess {
    readonly ok: true;
    readonly message: WireMessage;
    readonly hook: WireHookFields;
}

export type WireDecodeResult = WireDecodeSuccess | WireRejection;

function reject(
    reason: WireRejectionReason,
    detail: string,
    extra?: { command?: string | undefined; field?: string | undefined }
): WireRejection {
    return {
        ok: false,
        reason,
        detail,
        command: extra?.command,
        field: extra?.field
    };
}

/** Parse one newline-delimited request line. */
export function parseWireLine(line: string): WireDecodeResult {
    const trimmed = line.trim();
    if (trimmed.length === 0) return reject('invalid-json', 'empty line');
    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        return reject('invalid-json', 'line is not valid JSON');
    }
    return decodeWireObject(parsed);
}

/** Decode an already-parsed JSON value into a wire message. */
export function decodeWireObject(raw: unknown): WireDecodeResult {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return reject('not-an-object', 'request must be a JSON object');
    }
    const object = raw as Record<string, unknown>;

    const typeError = validateWireFields(object);
    if (typeError !== undefined) {
        const commandValue = object['command'];
        return reject('field-type', `field '${typeError.field}' must be ${typeError.kind}`, {
            command: typeof commandValue === 'string' ? commandValue : undefined,
            field: typeError.field
        });
    }

    const commandValue = object['command'];
    if (typeof commandValue !== 'string') return reject('missing-command', 'missing "command" key');
    if (!isWireCommand(commandValue)) {
        return reject('unknown-command', `unknown command '${commandValue}'`, { command: commandValue });
    }
    const command: WireCommandName = commandValue;

    const fields = createFieldAccess(object);
    const paneId = fields.paneId();
    const hook: WireHookFields = {
        pane_id: paneId,
        session_id: fields.rawText('session_id'),
        agent: parseAgentKind(fields.rawText('agent')),
        profile: fields.nonEmpty('profile')
    };

    if (PANE_ID_REQUIRED_COMMANDS.has(command) && paneId === undefined) {
        return reject('guard', `${command} requires a valid pane_id`, { command, field: 'pane_id' });
    }

    const message = decodeCommand(command, fields, paneId);
    if ('ok' in message) return message;
    return { ok: true, message, hook };
}

function guard(command: WireCommandName, detail: string, field?: string): WireRejection {
    return reject('guard', detail, { command, field });
}

/** A field read by name or by exact id, with blank and doubled spellings already refused. */
type NamedField = (name: WireFieldName, byID: WireFieldName) => { name?: string; id?: string } | WireRejection;

/** The workspace-tab verbs (socket-handlers.md §4.17.1), once their scope has decoded. */
function decodeTabVerb(command: WireCommandName, where: TabScope, fields: WireFieldAccess, named: NamedField): WireMessage | WireRejection {
    switch (command) {
        case 'workspace-tab-list':
            return { command, ...where, all: fields.flag('all', false) };
        case 'workspace-tab-new':
            return {
                command,
                ...where,
                kind: fields.text('kind'),
                name: fields.nonEmpty('name'),
                index: fields.int('index'),
                at_end: fields.flag('at_end', false),
                focus: fields.flag('focus', false),
                url: fields.nonEmpty('url')
            };
        case 'workspace-tab-rename': {
            const name = fields.nonEmpty('name');
            const clear = fields.flag('clear', false);
            if (name === undefined && !clear) return guard(command, 'workspace-tab-rename requires name or clear', 'name');
            return { command, ...where, name, clear };
        }
        case 'workspace-tab-move': {
            const index = fields.int('index');
            const atEnd = fields.flag('at_end', false);
            if (index === undefined && !atEnd) return guard(command, 'workspace-tab-move requires index or at_end', 'index');
            return { command, ...where, index, at_end: atEnd };
        }
        case 'workspace-tab-duplicate':
            return { command, ...where, focus: fields.flag('focus', false) };
        case 'workspace-tab-close':
            return { command, ...where, force: fields.flag('force', false) };
        case 'workspace-tab-close-others':
            return { command, ...where, force: fields.flag('force', false) };
        case 'workspace-tab-move-to-workspace': {
            const destination = named('to_workspace', 'to_workspace_id');
            if ('ok' in destination) return destination;
            if (destination.name === undefined && destination.id === undefined) {
                return guard(command, 'workspace-tab-move-to-workspace requires to_workspace', 'to_workspace');
            }
            return { command, ...where, to_workspace: destination.name, to_workspace_id: destination.id, focus: fields.flag('focus', false) };
        }
        default:
            return { command, ...where } as WireMessage;
    }
}

/** Returns the decoded message, or a rejection when a command guard fails. */
function decodeCommand(
    command: WireCommandName,
    fields: WireFieldAccess,
    paneId: string | undefined
): WireMessage | WireRejection {
    const scope = (): PaneTargetScope => ({
        pane_id: paneId,
        target: fields.text('target'),
        workspace: fields.text('workspace')
    });
    /**
     * A field the tab verbs read by name OR by the WS shape's exact id (socket-handlers.md
     * §4.17.1). Present but blank is refused, never read as absent: absent means "the caller's
     * own tab" (or workspace), so an unset variable in `kelpi tab close "$T"` would otherwise act
     * on the caller's own. Both spellings at once are refused rather than one silently winning.
     */
    const named = (name: WireFieldName, byID: WireFieldName): { name?: string; id?: string } | WireRejection => {
        for (const key of [name, byID]) {
            const value = fields.rawText(key);
            if (value !== undefined && value.trim() === '') return guard(command, `${key} is empty (an unset variable?)`, key);
        }
        const text = fields.rawText(name);
        const id = fields.rawText(byID);
        if (text !== undefined && id !== undefined) return guard(command, `give ${name} or ${byID}, not both`, byID);
        return { ...(text !== undefined ? { name: text } : {}), ...(id !== undefined ? { id } : {}) };
    };
    const tabScope = (): TabScope | WireRejection => {
        const workspace = named('workspace', 'workspace_id');
        if ('ok' in workspace) return workspace;
        const tab = named('tab', 'tab_id');
        if ('ok' in tab) return tab;
        return { pane_id: paneId, workspace: workspace.name, workspace_id: workspace.id, tab: tab.name, tab_id: tab.id };
    };
    /** §5.7 shared parse-time guard: at least one of pane_id / target. */
    const requireTargetable = (): WireRejection | undefined =>
        paneId === undefined && fields.text('target') === undefined
            ? guard(command, `${command} requires pane_id or target`, 'target')
            : undefined;
    /**
     * #375: the GUI marks a navigation the user made (`gesture`). Emitted only when true, so the
     * decoded shape of every CLI call, which never sends it, is unchanged.
     */
    const gesture = (): { gesture?: true } => (fields.flag('gesture', false) ? { gesture: true } : {});
    const requireSelector = (): string | WireRejection => {
        const selector = fields.text('selector');
        return selector ?? guard(command, `${command} requires a non-empty selector`, 'selector');
    };

    switch (command) {
        case 'plugin':
            return { command, action: fields.text('action') ?? 'list', text: fields.rawText('text') ?? '{}' };
        // ── 6.1 agent lifecycle (pane_id already validated) ──────────────────────────
        case 'start':
            return { command, pane_id: paneId as string, agent: parseAgentKind(fields.rawText('agent')) };
        case 'stop': {
            // #387: optional hook fields, spread only when present so an older CLI's line
            // decodes to exactly the shape it always did.
            const lastAssistantMessage = fields.nonEmpty('last_assistant_message');
            const transcriptPath = fields.nonEmpty('transcript_path');
            return {
                command,
                pane_id: paneId as string,
                background_tasks: fields.int('background_tasks') ?? 0,
                ...(lastAssistantMessage !== undefined ? { last_assistant_message: lastAssistantMessage } : {}),
                ...(lastAssistantMessage !== undefined && fields.bool('last_assistant_message_truncated') === true
                    ? { last_assistant_message_truncated: true as const }
                    : {}),
                ...(transcriptPath !== undefined ? { transcript_path: transcriptPath } : {})
            };
        }
        case 'error':
            return { command, pane_id: paneId as string, message: fields.rawText('message') ?? 'Unknown error' };
        case 'notification': {
            const notificationType = fields.nonEmpty('notification_type');
            const transcriptPath = fields.nonEmpty('transcript_path');
            const toolName = fields.nonEmpty('tool_name');
            // #483: the session a permission prompt arms `resume` for. The dual-fire still reads
            // it off the hook record, so it is carried here as well rather than moved.
            const sessionId = fields.nonEmpty('session_id');
            const promptKey = fields.nonEmpty('prompt_key');
            const agentId = fields.nonEmpty('agent_id');
            return {
                command,
                pane_id: paneId as string,
                title: fields.rawText('title') ?? 'Agent',
                body: fields.rawText('body') ?? '',
                background_tasks: fields.int('background_tasks') ?? 0,
                ...(notificationType !== undefined ? { notification_type: notificationType } : {}),
                ...(transcriptPath !== undefined ? { transcript_path: transcriptPath } : {}),
                ...(toolName !== undefined ? { tool_name: toolName } : {}),
                ...(sessionId !== undefined ? { session_id: sessionId } : {}),
                ...(promptKey !== undefined ? { prompt_key: promptKey } : {}),
                ...(agentId !== undefined ? { agent_id: agentId } : {})
            };
        }
        case 'resume': {
            // #483: fire-and-forget like the other lifecycle verbs; whether it applies is the
            // daemon's call (agent-lifecycle.md §5.11), so there is nothing to guard here.
            const sessionId = fields.nonEmpty('session_id');
            const promptKey = fields.nonEmpty('prompt_key');
            const agentId = fields.nonEmpty('agent_id');
            const toolName = fields.nonEmpty('tool_name');
            return {
                command,
                pane_id: paneId as string,
                ...(sessionId !== undefined ? { session_id: sessionId } : {}),
                ...(promptKey !== undefined ? { prompt_key: promptKey } : {}),
                ...(agentId !== undefined ? { agent_id: agentId } : {}),
                ...(toolName !== undefined ? { tool_name: toolName } : {})
            };
        }
        case 'session-start': {
            const sessionId = fields.nonEmpty('session_id');
            if (sessionId === undefined) return guard(command, 'session-start requires session_id', 'session_id');
            const profile = fields.nonEmpty('profile');
            const transcriptPath = fields.nonEmpty('transcript_path');
            return {
                command,
                pane_id: paneId as string,
                session_id: sessionId,
                agent: parseAgentKind(fields.rawText('agent')),
                ...(profile !== undefined ? { profile } : {}),
                ...(transcriptPath !== undefined ? { transcript_path: transcriptPath } : {})
            };
        }
        case 'session-end': {
            const sessionId = fields.nonEmpty('session_id');
            if (sessionId === undefined) return guard(command, 'session-end requires session_id', 'session_id');
            return { command, pane_id: paneId as string, session_id: sessionId };
        }
        // ── 6.1.1 permission-request (#388; pane_id already validated) ──────────────────
        case 'permission-request': {
            const toolName = fields.nonEmpty('tool_name');
            if (toolName === undefined) return guard(command, 'permission-request requires tool_name', 'tool_name');
            const mcpServer = fields.nonEmpty('mcp_server');
            const cwd = fields.nonEmpty('cwd');
            const permissionMode = fields.nonEmpty('permission_mode');
            const sessionId = fields.nonEmpty('session_id');
            const agentId = fields.nonEmpty('agent_id');
            return {
                command,
                pane_id: paneId as string,
                tool_name: toolName,
                tool_input: fields.object('tool_input') ?? {},
                ...(mcpServer !== undefined ? { mcp_server: mcpServer } : {}),
                ...(cwd !== undefined ? { cwd } : {}),
                ...(permissionMode !== undefined ? { permission_mode: permissionMode } : {}),
                ...(sessionId !== undefined ? { session_id: sessionId } : {}),
                ...(agentId !== undefined ? { agent_id: agentId } : {})
            };
        }

        // ── 6.2 pane commands ────────────────────────────────────────────────────────
        case 'pane-split': {
            const workspace = fields.text('workspace');
            if (paneId === undefined && fields.text('target') === undefined && workspace === undefined) {
                return guard(command, 'pane-split requires pane_id, target or workspace');
            }
            return {
                command,
                ...scope(),
                direction: parseSplitDirection(fields.rawText('direction')),
                path: fields.rawText('path'),
                name: fields.rawText('name'),
                // #295: absent is BACKGROUND, the default for every caller but the window.
                focus: fields.flag('focus', false)
            };
        }
        case 'pane-create': {
            const workspace = fields.text('workspace');
            if (paneId === undefined && fields.text('target') === undefined && workspace === undefined) {
                return guard(command, 'pane-create requires pane_id, target or workspace');
            }
            return {
                command,
                ...scope(),
                path: fields.rawText('path'),
                name: fields.rawText('name'),
                focus: fields.flag('focus', false)
            };
        }
        case 'pane-close': {
            const failure = requireTargetable();
            if (failure) return failure;
            return { command, ...scope() };
        }
        case 'pane-name': {
            const failure = requireTargetable();
            if (failure) return failure;
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'pane-name requires a non-empty name', 'name');
            return { command, ...scope(), name };
        }
        case 'pane-send': {
            const target = fields.text('target');
            if (target === undefined) return guard(command, 'pane-send requires target', 'target');
            const text = fields.nonEmpty('text');
            if (text === undefined) return guard(command, 'pane-send requires non-empty text', 'text');
            const ifRevision = fields.int('if_revision');
            return { command, ...scope(), target, text, bare: fields.flag('bare', false), ...(ifRevision === undefined ? {} : { if_revision: ifRevision }) };
        }
        case 'pane-send-key': {
            const target = fields.text('target');
            if (target === undefined) return guard(command, 'pane-send-key requires target', 'target');
            const key = fields.nonEmpty('key');
            if (key === undefined) return guard(command, 'pane-send-key requires key', 'key');
            const ifRevision = fields.int('if_revision');
            return { command, ...scope(), target, key, ...(ifRevision === undefined ? {} : { if_revision: ifRevision }) };
        }
        case 'pane-resize': {
            const failure = requireTargetable();
            if (failure) return failure;
            const ratio = fields.number('ratio');
            const delta = fields.number('delta');
            if ((ratio === undefined) === (delta === undefined)) {
                return guard(command, 'pane-resize requires exactly one of ratio / delta');
            }
            return { command, ...scope(), ratio, delta };
        }
        case 'pane-font-size': {
            const failure = requireTargetable();
            if (failure) return failure;
            const size = fields.int('size');
            const reset = fields.flag('reset', false);
            if ((size === undefined) === !reset) {
                return guard(command, 'pane-font-size requires exactly one of size / reset');
            }
            if (size !== undefined && (size < PANE_FONT_SIZE_MIN || size > PANE_FONT_SIZE_MAX)) {
                return guard(command, `pane-font-size size must be ${String(PANE_FONT_SIZE_MIN)}-${String(PANE_FONT_SIZE_MAX)}`, 'size');
            }
            return { command, ...scope(), size, reset };
        }
        case 'pane-clear': {
            const failure = requireTargetable();
            if (failure) return failure;
            return { command, ...scope() };
        }
        case 'pane-move': {
            const direction = parseMoveDirection(fields.rawText('direction'));
            if (direction === undefined) {
                return guard(command, 'pane-move requires direction left|right|up|down', 'direction');
            }
            return { command, pane_id: paneId as string, direction, focus: fields.flag('focus', false) };
        }
        case 'pane-move-adjacent': {
            const target = fields.text('target');
            if (target === undefined) return guard(command, 'pane-move-adjacent requires target', 'target');
            const anchor = fields.nonEmpty('anchor');
            if (anchor === undefined) return guard(command, 'pane-move-adjacent requires anchor', 'anchor');
            const zone = parseDropZone(fields.rawText('zone'));
            if (zone === undefined) {
                return guard(command, 'pane-move-adjacent requires zone above|below|left-of|right-of', 'zone');
            }
            return { command, ...scope(), target, anchor, zone, focus: fields.flag('focus', false) };
        }
        case 'pane-move-to-workspace': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'pane-move-to-workspace requires name', 'name');
            const text = fields.rawText('text');
            return {
                command,
                pane_id: paneId as string,
                name,
                text,
                create: text === 'true',
                // #298: absent is BACKGROUND, the default for every caller but the window.
                focus: fields.flag('focus', false)
            };
        }
        case 'pane-list':
            return {
                command,
                pane_id: paneId,
                workspace: fields.text('workspace'),
                scope: fields.text('scope')
            };
        // ── workspace tabs (workspace-feature.md §12, socket-handlers.md §4.17) ──────────────
        case 'workspace-tab-list':
        case 'workspace-tab-new':
        case 'workspace-tab-select':
        case 'workspace-tab-close':
        case 'workspace-tab-close-others':
        case 'workspace-tab-split-panes':
        case 'workspace-tab-merge-previous':
        case 'workspace-tab-rename':
        case 'workspace-tab-move':
        case 'workspace-tab-duplicate':
        case 'workspace-tab-move-to-workspace': {
            const where = tabScope();
            if ('ok' in where) return where;
            return decodeTabVerb(command, where, fields, named);
        }
        case 'pane-move-to-new-tab': {
            const failure = requireTargetable();
            if (failure) return failure;
            return {
                command,
                ...scope(),
                index: fields.int('index'),
                at_end: fields.flag('at_end', false),
                focus: fields.flag('focus', false)
            };
        }
        case 'pane-move-to-tab': {
            const failure = requireTargetable();
            if (failure) return failure;
            const tab = named('tab', 'tab_id');
            if ('ok' in tab) return tab;
            if (tab.name === undefined && tab.id === undefined) return guard(command, 'pane-move-to-tab requires tab', 'tab');
            const anchor = named('anchor', 'target_pane_id');
            if ('ok' in anchor) return anchor;
            const zoneText = fields.rawText('zone');
            const zone = parseDropZone(zoneText);
            if (zoneText !== undefined && zone === undefined) {
                return guard(command, 'pane-move-to-tab zone must be above|below|left-of|right-of', 'zone');
            }
            return {
                command,
                ...scope(),
                tab: tab.name,
                tab_id: tab.id,
                anchor: anchor.name,
                anchor_id: anchor.id,
                zone,
                focus: fields.flag('focus', false)
            };
        }
        case 'pane-capture': {
            const failure = requireTargetable();
            if (failure) return failure;
            const settleMs = fields.int('settle_ms');
            return {
                command,
                ...scope(),
                lines: fields.int('lines'),
                scrollback: fields.flag('scrollback', false),
                ...(settleMs === undefined ? {} : { settle_ms: settleMs })
            };
        }
        case 'pane-sync': {
            const action = fields.rawText('action');
            if (action === undefined) return guard(command, 'pane-sync requires action', 'action');
            return { command, pane_id: paneId, workspace: fields.text('workspace'), action };
        }
        case 'pane-sync-exclude': {
            const target = fields.text('target');
            if (target === undefined) return guard(command, 'pane-sync-exclude requires target', 'target');
            const excluded = fields.bool('excluded');
            if (excluded === undefined) return guard(command, 'pane-sync-exclude requires excluded', 'excluded');
            return { command, ...scope(), target, excluded };
        }

        // ── 6.3 workspace commands ───────────────────────────────────────────────────
        case 'workspace-list':
            return { command, group: fields.text('group'), parent: fields.text('parent') };
        case 'workspace-create':
            return {
                command,
                name: fields.rawText('name'),
                path: fields.rawText('path'),
                color: parseWorkspaceColor(fields.rawText('color')),
                group: fields.text('group'),
                profile: fields.text('profile'),
                worktree: fields.text('worktree'),
                branch: fields.text('branch'),
                // Kept tri-state (app-state-core.md §5.5): absent lets a group's worktree
                // switch decide, where an explicit false is `--no-update-main`.
                update_main: fields.bool('update_main'),
                repo: fields.text('repo'),
                muted: fields.flag('muted', false),
                icon: fields.rawText('icon'),
                keep_emoji: fields.bool('keep_emoji'),
                group_defaults: fields.flag('group_defaults', true),
                parent: fields.text('parent'),
                // Verbatim: a malformed id must fail the create (no such pane), not silently un-nest it.
                parent_pane_id: fields.text('parent_pane_id'),
                collapse_parent: fields.bool('collapse_parent'),
                // #307: absent is BACKGROUND, the default for every caller but the window.
                focus: fields.flag('focus', false),
                // Raw on purpose (§6.3): `parseAgentKind` would turn a typo
                // into `claude`, and the handler has to be able to refuse it before any effect.
                start_agent: fields.text('start_agent'),
                agent_prompt: fields.rawText('agent_prompt'),
                send_prompt: fields.flag('send_prompt', false)
            };
        case 'workspace-move': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'workspace-move requires name', 'name');
            return { command, name, group: fields.text('group'), index: fields.int('index') };
        }
        case 'workspace-nest': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'workspace-nest requires name', 'name');
            const parent = fields.text('parent');
            if (parent === undefined) return guard(command, 'workspace-nest requires parent', 'parent');
            return { command, name, parent, index: fields.int('index') };
        }
        case 'workspace-delete': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'workspace-delete requires name', 'name');
            // `allow_last` is deliberately NOT decoded here: it is not a wire field, it has no
            // entry in §7's dictionary, and nothing arriving over the control socket may set it.
            // The GUI's own `delete-workspace` verb constructs it (`ws/sync.ts`); see
            // `WorkspaceDeleteMessage`.
            return {
                command,
                name,
                force: fields.flag('force', false),
                // §2.9: absent = the nested workspaces promote into the deleted one's slot.
                cascade: fields.flag('cascade', false),
                // Worktree cleanup (graft-git.md §8.7): all absent = the delete touches no worktree.
                worktree_paths: fields.list('worktree_paths'),
                force_worktree_paths: fields.list('force_worktree_paths'),
                prune_worktrees: fields.bool('prune_worktrees'),
                delete_branches: fields.bool('delete_branches'),
                batch_ids: fields.list('batch_ids'),
                ...(fields.bool('stop_services') === true ? { stop_services: true } : {})
            };
        }
        case 'workspace-profile': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'workspace-profile requires name', 'name');
            return { command, name, profile: fields.text('profile') };
        }
        case 'workspace-label': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'workspace-label requires name', 'name');
            const labelOp = fields.nonEmpty('label_op');
            if (labelOp === undefined) return guard(command, 'workspace-label requires label_op', 'label_op');
            return { command, name, label_op: labelOp, label_values: fields.list('label_values') ?? [] };
        }
        case 'workspace-mute': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'workspace-mute requires name', 'name');
            return { command, name, muted: fields.bool('muted') };
        }
        case 'workspace-rename': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'workspace-rename requires name', 'name');
            const newName = fields.nonEmpty('new_name');
            if (newName === undefined) return guard(command, 'workspace-rename requires new_name', 'new_name');
            return { command, name, new_name: newName, keep_emoji: fields.bool('keep_emoji') };
        }
        case 'workspace-icon': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'workspace-icon requires name', 'name');
            // Verbatim, empty string included: the handler refuses what is not an icon, so the
            // reply can say why, where absent (or null) is the explicit "clear".
            return { command, name, icon: fields.rawText('icon') };
        }
        case 'workspace-color': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'workspace-color requires name', 'name');
            // Verbatim, not `parseWorkspaceColor`: that drops an unknown colour to "absent" (right
            // for create, which then picks one), where this verb must refuse it and say why.
            return { command, name, color: fields.rawText('color') };
        }

        // ── 6.4 group commands ───────────────────────────────────────────────────────
        case 'group-list':
            return { command };
        case 'group-create': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'group-create requires name', 'name');
            return {
                command,
                name,
                color: parseWorkspaceColor(fields.rawText('color')),
                keep_emoji: fields.bool('keep_emoji')
            };
        }
        case 'group-rename': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'group-rename requires name', 'name');
            const newName = fields.nonEmpty('new_name');
            if (newName === undefined) return guard(command, 'group-rename requires new_name', 'new_name');
            return { command, name, new_name: newName, keep_emoji: fields.bool('keep_emoji') };
        }
        case 'group-delete': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'group-delete requires name', 'name');
            return { command, name, cascade: fields.flag('cascade', false) };
        }
        case 'group-move': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'group-move requires name', 'name');
            const index = fields.int('index');
            // Unlike `workspace-move` (whose index is optional because `group` alone is a
            // meaningful move), a group has one axis: without a slot there is nothing to do.
            if (index === undefined) return guard(command, 'group-move requires index', 'index');
            return { command, name, index };
        }
        case 'group-set-repo': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'group-set-repo requires name', 'name');
            const repo = fields.text('repo');
            const repoID = fields.text('repo_id');
            const clear = fields.flag('clear', false);
            const createWorktree = fields.bool('create_worktree');
            // `repo`, `repo_id` and `clear` are three answers to one question; two at once is a
            // caller bug, and none with no switch either is a request that changes nothing.
            if ([repo !== undefined, repoID !== undefined, clear].filter(Boolean).length > 1) {
                return guard(command, 'group-set-repo takes one of repo, repo_id or clear', 'clear');
            }
            // The switch acts on the group's repository, so it cannot be turned ON while the
            // same request removes that repository.
            if (clear && createWorktree === true) {
                return guard(command, 'group-set-repo cannot turn create_worktree on while clearing the repo', 'create_worktree');
            }
            if (repo === undefined && repoID === undefined && !clear && createWorktree === undefined) {
                return guard(command, 'group-set-repo requires repo, repo_id, clear or create_worktree', 'repo');
            }
            return { command, name, repo, repo_id: repoID, clear, create_worktree: createWorktree };
        }
        case 'group-reorder': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'group-reorder requires name', 'name');
            return { command, name, order: fields.list('order') ?? [] };
        }
        case 'group-sort': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'group-sort requires name', 'name');
            const by = fields.nonEmpty('by');
            if (by === undefined) return guard(command, 'group-sort requires by', 'by');
            return { command, name, by, descending: fields.flag('descending', false) };
        }

        // ── 6.5 layout commands (pane_id already validated) ──────────────────────────
        case 'layout-cycle':
            return { command, pane_id: paneId as string };
        case 'layout-select': {
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'layout-select requires name', 'name');
            return { command, pane_id: paneId as string, name };
        }

        // ── 6.6 file / diff ──────────────────────────────────────────────────────────
        case 'open': {
            const path = fields.nonEmpty('path');
            if (path === undefined) return guard(command, 'open requires path', 'path');
            // #324: `kelpi md` forces a markdown pane even for a `.csv`/`.tsv` path.
            const asRaw = fields.text('as');
            if (asRaw !== undefined && asRaw !== '' && asRaw !== 'markdown') {
                return guard(command, "open as must be 'markdown'", 'as');
            }
            return {
                command,
                path,
                pane_id: paneId,
                reuse: fields.flag('reuse', false),
                focus: fields.flag('focus', false),
                ...(asRaw === 'markdown' ? { as: 'markdown' as const } : {})
            };
        }
        case 'diff': {
            const repoPath = fields.nonEmpty('repo_path');
            if (repoPath === undefined) return guard(command, 'diff requires repo_path', 'repo_path');
            return {
                command,
                repo_path: repoPath,
                target_path: fields.text('target_path'),
                pane_id: paneId,
                focus: fields.flag('focus', false)
            };
        }

        // ── 6.7 graft ────────────────────────────────────────────────────────────────
        // Grouped cases below share one identical shape per group, so the single
        // `as WireMessage` keeps the literal from widening across the union members.
        case 'graft-start':
        case 'graft-stop':
            return {
                command,
                workspace: fields.text('workspace'),
                repo: fields.text('repo'),
                pane_id: paneId
            } as WireMessage;
        case 'graft-status':
            return { command };

        // ── 6.8 ping ─────────────────────────────────────────────────────────────────
        case 'ping':
            return { command };
        case 'restart-old-terminals':
            return { command };

        // ── 6.11 running services ────────────────────────────────────────────────────
        case 'running-list':
            // A bad scope or an unknown workspace is the handler's refusal, so its reply can say
            // which, the way `pane-list` does.
            return {
                command,
                pane_id: paneId,
                workspace: fields.text('workspace'),
                scope: fields.text('scope'),
                all: fields.flag('all', false)
            };
        case 'running-stop': {
            const ids = fields.list('ids')?.filter((id) => id.trim().length > 0);
            const port = fields.int('port');
            const hasIDs = ids !== undefined && ids.length > 0;
            if (hasIDs === (port !== undefined)) return guard(command, 'running-stop requires ids or port, not both', 'ids');
            if (ids !== undefined && ids.length > RUNNING_STOP_MAX_IDS) {
                return guard(command, `running-stop takes at most ${String(RUNNING_STOP_MAX_IDS)} ids`, 'ids');
            }
            if (port !== undefined && (port < 1 || port > 65_535)) return guard(command, 'port must be between 1 and 65535', 'port');
            const member = fields.text('member');
            if (member !== undefined && !/^(\d{1,10}|[0-9a-f]{12,64})$/.test(member)) {
                return guard(command, 'member must be a process id or a container id', 'member');
            }
            if (member !== undefined && hasIDs && ids.length > 1) return guard(command, 'member takes one service', 'member');
            const waitMs = fields.int('wait_ms');
            return {
                command,
                ...(hasIDs ? { ids } : {}),
                ...(port === undefined ? {} : { port }),
                ...(member === undefined ? {} : { member }),
                force: fields.flag('force', false),
                confirmed: fields.flag('confirmed', false),
                // Clamped rather than refused: a caller cannot hold the handler open for long.
                ...(waitMs === undefined ? {} : { wait_ms: Math.min(Math.max(waitMs, 0), RUNNING_STOP_MAX_WAIT_MS) })
            };
        }

        // ── 6.9 web pane commands ────────────────────────────────────────────────────
        case 'web-open': {
            const url = fields.nonEmpty('url');
            if (url === undefined) return guard(command, 'web-open requires a non-empty url', 'url');
            // WEB-011: `target` names the pane to split off and `direction` which way. Both are
            // optional and only the GUI sends them; an unrecognized direction reads as absent
            // (the reducer's own default is horizontal), so a typo can never drop the open.
            return {
                command,
                url,
                private: fields.flag('private', false),
                pane_id: paneId,
                target: fields.text('target'),
                direction: parseSplitDirection(fields.text('direction')),
                focus: fields.flag('focus', false),
                ...gesture(),
                ...(fields.flag('reuse', false) ? { reuse: true as const } : {})
            };
        }
        case 'web-navigate': {
            const failure = requireTargetable();
            if (failure) return failure;
            const url = fields.nonEmpty('url');
            if (url === undefined) return guard(command, 'web-navigate requires a non-empty url', 'url');
            return {
                command,
                ...scope(),
                url,
                ...gesture(),
                ...(fields.flag('typed', false) ? { typed: true as const } : {})
            };
        }
        case 'web-back':
        case 'web-forward': {
            const failure = requireTargetable();
            if (failure) return failure;
            return { command, ...scope(), ...gesture() } as WireMessage;
        }
        case 'web-url':
        case 'web-tabs':
        case 'web-cookies-list': {
            const failure = requireTargetable();
            if (failure) return failure;
            return { command, ...scope() } as WireMessage;
        }
        case 'web-reload': {
            const failure = requireTargetable();
            if (failure) return failure;
            return { command, ...scope(), hard: fields.flag('hard', false), ...gesture() };
        }
        case 'web-capture': {
            const failure = requireTargetable();
            if (failure) return failure;
            return { command, ...scope(), mode: fields.text('mode') ?? 'meta' };
        }
        case 'web-tab-new': {
            const failure = requireTargetable();
            if (failure) return failure;
            return {
                command,
                ...scope(),
                url: fields.rawText('url') ?? '',
                make_active: fields.flag('make_active', true),
                ...gesture(),
                focus: fields.flag('focus', false)
            };
        }
        case 'web-tab-close':
        case 'web-tab-select': {
            const failure = requireTargetable();
            if (failure) return failure;
            const tab = fields.nonEmpty('tab');
            if (tab === undefined) return guard(command, `${command} requires a non-empty tab`, 'tab');
            return { command, ...scope(), tab } as WireMessage;
        }
        case 'web-console': {
            const failure = requireTargetable();
            if (failure) return failure;
            return {
                command,
                ...scope(),
                since: fields.int('since') ?? 0,
                level: fields.text('level'),
                clear: fields.flag('clear', false),
                follow: fields.flag('follow', false)
            };
        }
        case 'web-inspect': {
            const failure = requireTargetable();
            if (failure) return failure;
            return {
                command,
                ...scope(),
                send_to: fields.text('send_to'),
                submit: fields.flag('submit', false),
                disarm: fields.flag('disarm', false)
            };
        }
        case 'web-inspect-result': {
            const failure = requireTargetable();
            if (failure) return failure;
            return { command, ...scope(), clear: fields.flag('clear', false) };
        }
        case 'web-private': {
            const failure = requireTargetable();
            if (failure) return failure;
            const isPrivate = fields.bool('private');
            if (isPrivate === undefined) return guard(command, 'web-private requires private', 'private');
            return { command, ...scope(), private: isPrivate };
        }
        case 'web-cookies-clear': {
            const failure = requireTargetable();
            if (failure) return failure;
            return { command, ...scope(), domain: fields.text('domain'), all: fields.flag('all', false) };
        }
        case 'web-cookies-delete': {
            const failure = requireTargetable();
            if (failure) return failure;
            const name = fields.nonEmpty('name');
            if (name === undefined) return guard(command, 'web-cookies-delete requires name', 'name');
            return { command, ...scope(), name, domain: fields.text('domain') };
        }
        case 'web-click': {
            const failure = requireTargetable();
            if (failure) return failure;
            const selector = requireSelector();
            if (typeof selector !== 'string') return selector;
            return {
                command,
                ...scope(),
                selector,
                double: fields.flag('double', false),
                right: fields.flag('right', false),
                at_x: fields.number('at_x'),
                at_y: fields.number('at_y')
            };
        }
        case 'web-type': {
            const failure = requireTargetable();
            if (failure) return failure;
            const selector = requireSelector();
            if (typeof selector !== 'string') return selector;
            const text = fields.rawText('text');
            if (text === undefined) return guard(command, 'web-type requires text', 'text');
            return {
                command,
                ...scope(),
                selector,
                text,
                submit: fields.flag('submit', false),
                replace: fields.flag('replace', true)
            };
        }
        case 'web-q-text':
        case 'web-q-dom': {
            const failure = requireTargetable();
            if (failure) return failure;
            const selector = requireSelector();
            if (typeof selector !== 'string') return selector;
            return { command, ...scope(), selector, max_bytes: fields.int('max_bytes') } as WireMessage;
        }
        case 'web-q-attr': {
            const failure = requireTargetable();
            if (failure) return failure;
            const selector = requireSelector();
            if (typeof selector !== 'string') return selector;
            const attribute = fields.nonEmpty('attribute');
            if (attribute === undefined) return guard(command, 'web-q-attr requires attribute', 'attribute');
            return { command, ...scope(), selector, attribute };
        }
        case 'web-q-count':
        case 'web-q-exists':
        case 'web-hover': {
            const failure = requireTargetable();
            if (failure) return failure;
            const selector = requireSelector();
            if (typeof selector !== 'string') return selector;
            return { command, ...scope(), selector } as WireMessage;
        }
        case 'web-wait': {
            const failure = requireTargetable();
            if (failure) return failure;
            const selector = fields.text('selector');
            const urlMatch = fields.text('url_match');
            if ((selector === undefined) === (urlMatch === undefined)) {
                return guard(command, 'web-wait requires exactly one of selector / url_match');
            }
            return {
                command,
                ...scope(),
                selector,
                url_match: urlMatch,
                for: fields.text('for'),
                timeout_ms: fields.int('timeout_ms') ?? 0
            };
        }
        case 'web-select': {
            const failure = requireTargetable();
            if (failure) return failure;
            const selector = requireSelector();
            if (typeof selector !== 'string') return selector;
            const valueOrLabel = fields.rawText('value_or_label');
            if (valueOrLabel === undefined) return guard(command, 'web-select requires value_or_label', 'value_or_label');
            return { command, ...scope(), selector, value_or_label: valueOrLabel };
        }
        case 'web-scroll': {
            const failure = requireTargetable();
            if (failure) return failure;
            const selector = requireSelector();
            if (typeof selector !== 'string') return selector;
            return {
                command,
                ...scope(),
                selector,
                block: fields.text('block') ?? 'center',
                behavior: fields.text('behavior') ?? 'instant'
            };
        }
        case 'web-key': {
            const failure = requireTargetable();
            if (failure) return failure;
            const key = fields.nonEmpty('key');
            if (key === undefined) return guard(command, 'web-key requires a non-empty key', 'key');
            return { command, ...scope(), key, selector: fields.text('selector') };
        }
        case 'web-exec': {
            const failure = requireTargetable();
            if (failure) return failure;
            const script = fields.nonEmpty('script');
            if (script === undefined) return guard(command, 'web-exec requires a non-empty script', 'script');
            return { command, ...scope(), script };
        }
    }
}

/** True when the command is matched before the mandatory-`pane_id` guard (§3 stage 1). */
export function isExplicitChainCommand(command: string): boolean {
    return EXPLICIT_CHAIN_COMMANDS.has(command as WireCommandName);
}
