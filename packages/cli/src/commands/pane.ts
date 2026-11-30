/**
 * `kelpi pane …` (cli.md §9) — the orchestration surface agents actually drive.
 *
 * Two families of defensive parsing live here and both exist because of real incidents:
 *   - **positional targets are rejected** (`close`, `capture`, `name`, `send-key`): a typo'd
 *     positional used to fall through to "the calling pane", which closed the caller (#108)
 *     or captured the wrong screen (#237);
 *   - **outside-pane guards**: `split`/`create`/`name`/`resize` need `--target`/`--workspace`
 *     when `KELPI_PANE_ID` is absent and say so, while the caller-subject verbs (`close` with no
 *     target, directional `move`, `move-to-workspace`, `list --current`, `capture` with no
 *     target) silently exit 0 instead.
 *
 * Empty replies are a mixed-version shim: `send` treats one as success (pre-request/response
 * servers acted, then closed silently), everything else as "this Kelpi is too old".
 */

import {
    extractPositionalTail,
    hasHelpFlag,
    parseFlag,
    parseIntStrict,
    parseOptionalAmountFlag,
    popSwitch,
    parseDouble,
    rejectBlankValue,
    rejectLeftoverArgs
} from '../args.js';
import { homeDirectory, originPaneID, replyTimeoutSeconds, requirePaneID } from '../env.js';
import { errLine, exit, printLine, writeErr, writeOut } from '../io.js';
import { asBool, asNumber, asString, parseJsonObject, stableStringify, type JsonObject } from '../json.js';
import { decodeReply, parseReplyOrExit } from '../reply.js';
import { printPaneTable, replyArray } from '../table.js';
import { printTransportFailure, sendJSON, sendJSONAndReadReply } from '../transport.js';
import {
    paneCaptureUsage,
    paneCloseUsage,
    paneCreateUsage,
    paneListUsage,
    paneMoveToNewTabUsage,
    paneMoveToTabUsage,
    paneMoveUsage,
    paneNameUsage,
    paneResizeUsage,
    paneSendUsage,
    paneSplitUsage,
    paneSyncUsage
} from '../usage.js';

/** Reply minus `ok`, compact + sorted — the pane-family `--json` shape. */
function printReplyWithoutOk(reply: JsonObject): void {
    const clean: JsonObject = { ...reply };
    delete clean['ok'];
    printLine(stableStringify(clean));
}

/** The shared `split`/`create`/`name` printer: `<verb>: <pane_id> (<label>) in workspace <ws>`. */
async function sendPaneMutationReply(payload: JsonObject, command: string, asJSON: boolean, verb: string): Promise<void> {
    const reply = await decodeReply(payload, `kelpi pane ${command}`);
    if (asJSON) {
        printReplyWithoutOk(reply);
        return;
    }
    const id = asString(reply['pane_id']) ?? '?';
    const label = asString(reply['label']);
    const workspace = asString(reply['workspace_name']);
    let line = `${verb}: ${id}`;
    if (label !== undefined) line += ` (${label})`;
    if (workspace !== undefined) line += ` in workspace ${workspace}`;
    printLine(line);
}

/** The bespoke empty-reply path: "this Kelpi is too old", exit 1 (cli.md §6.5). */
async function readReplyOrEmptyError(
    payload: JsonObject,
    command: string,
    parse: (data: string, command: string) => JsonObject = parseReplyOrExit
): Promise<JsonObject> {
    const data = await sendJSONAndReadReply(payload);
    if (data === null) {
        printTransportFailure(command);
        exit(1);
    }
    if (data.length === 0) {
        errLine(`${command}: empty reply (Kelpi version may not support this command)`);
        exit(1);
    }
    return parse(data, command);
}

/**
 * `send`/`send-key` with `--if-revision` (#390): a `SCREEN_CHANGED` refusal gets its own line,
 * naming the pane's current revision; every other reply goes through `parseReplyOrExit` as is.
 */
function parseSendReplyOrExit(data: string, command: string): JsonObject {
    const json = parseJsonObject(data);
    if (json !== null && asBool(json['ok']) === false && json['code'] === 'SCREEN_CHANGED') {
        errLine(`${command}: screen changed (revision ${asNumber(json['revision']) ?? '?'})`);
        exit(1);
    }
    return parseReplyOrExit(data, command);
}

/**
 * `--if-revision <n>`: null when absent, else a non-negative integer or exit 1. A trailing flag
 * with no value is an error too, so `pane send` never types it as text, unguarded.
 */
function parseIfRevision(args: string[], command: string): number | null {
    const raw = parseFlag('--if-revision', args);
    if (raw === null && !args.includes('--if-revision')) return null;
    const parsed = raw === null ? null : parseIntStrict(raw);
    if (parsed === null || parsed < 0) {
        errLine(`${command}: --if-revision must be a non-negative integer`);
        exit(1);
    }
    return parsed;
}

/**
 * A daemon from before #390 ignores `if_revision` and acks without `revision`, so a guarded
 * send went through unguarded: say so on stderr, keeping the ack and exit code.
 */
function warnIfUnguarded(ifRevision: number | null, reply: JsonObject | null, command: string, what: string): void {
    if (ifRevision === null) return;
    if (reply !== null && asNumber(reply['revision']) !== undefined) return;
    errLine(`${command}: this Kelpi did not check --if-revision; ${what} was sent unguarded`);
}

export async function handlePane(args: string[]): Promise<void> {
    const action = args.shift();
    if (action === undefined) {
        errLine('Usage: kelpi pane split|create|close|name|send|send-key|move|list|capture|sync|id [...]');
        exit(1);
    }

    switch (action) {
        case 'id':
            return handlePaneID();
        case 'split':
            return handlePaneSplit(args);
        case 'create':
            return handlePaneCreate(args);
        case 'close':
            return handlePaneClose(args);
        case 'name':
            return handlePaneName(args);
        case 'resize':
            return handlePaneResize(args);
        case 'send':
            return handlePaneSend(args);
        case 'send-key':
            return handlePaneSendKey(args);
        case 'move':
            return handlePaneMove(args);
        case 'move-to-workspace':
            return handlePaneMoveToWorkspace(args);
        case 'move-to-tab':
            return handlePaneMoveToTab(args);
        case 'move-to-new-tab':
            return handlePaneMoveToNewTab(args);
        case 'list':
            return handlePaneList(args);
        case 'capture':
            return handlePaneCapture(args);
        case 'sync':
            return handlePaneSync(args);
        default:
            errLine(`Unknown pane action: ${action}`);
            errLine(
                'Valid actions: split, create, close, name, send, send-key, move, move-to-workspace, move-to-tab, move-to-new-tab, list, capture, sync, id'
            );
            exit(1);
    }
}

/**
 * Local only, never touches the socket. Reads the same `KELPI_PANE_ID` every other command
 * does (cli.md §9.1, §4): this used to read the pre-rename `NEX_PANE_ID`, which the daemon
 * never injects, so `kelpi pane id` exited 1 inside every Kelpi pane (#46).
 */
function handlePaneID(): void {
    const paneID = originPaneID();
    if (paneID === undefined) exit(1);
    printLine(paneID);
}

async function handlePaneSplit(args: string[]): Promise<void> {
    if (hasHelpFlag(args)) {
        writeOut(paneSplitUsage);
        exit(0);
    }
    const direction = parseFlag('--direction', args);
    const path = parseFlag('--path', args);
    const name = parseFlag('--name', args);
    const target = parseFlag('--target', args);
    const workspace = parseFlag('--workspace', args);
    const asJSON = popSwitch('--json', args);
    const focus = popSwitch('--focus', args);
    rejectLeftoverArgs(args, 'kelpi pane split', { usage: (write) => write(paneSplitUsage) });

    const origin = originPaneID();
    if (target === null && workspace === null && origin === undefined) {
        errLine(
            'kelpi pane split: requires --target <name-or-uuid> or --workspace <name-or-id> when called from outside a Kelpi pane'
        );
        writeErr(paneSplitUsage);
        exit(1);
    }
    const payload: JsonObject = { command: 'pane-split' };
    if (direction !== null) payload['direction'] = direction;
    if (path !== null) payload['path'] = path;
    if (name !== null) payload['name'] = name;
    if (target !== null) payload['target'] = target;
    if (workspace !== null) payload['workspace'] = workspace;
    if (origin !== undefined) payload['pane_id'] = origin;
    // #295: without --focus nothing is sent, and the daemon opens the pane in the background.
    if (focus) payload['focus'] = true;
    await sendPaneMutationReply(payload, 'split', asJSON, 'split pane');
}

async function handlePaneCreate(args: string[]): Promise<void> {
    if (hasHelpFlag(args)) {
        writeOut(paneCreateUsage);
        exit(0);
    }
    const path = parseFlag('--path', args);
    const name = parseFlag('--name', args);
    const target = parseFlag('--target', args);
    const workspace = parseFlag('--workspace', args);
    const asJSON = popSwitch('--json', args);
    const focus = popSwitch('--focus', args);
    rejectLeftoverArgs(args, 'kelpi pane create', { usage: (write) => write(paneCreateUsage) });

    const origin = originPaneID();
    if (target === null && workspace === null && origin === undefined) {
        errLine(
            'kelpi pane create: requires --workspace <name-or-id> or --target <name-or-uuid> when called from outside a Kelpi pane'
        );
        writeErr(paneCreateUsage);
        exit(1);
    }
    const payload: JsonObject = { command: 'pane-create' };
    if (path !== null) payload['path'] = path;
    if (name !== null) payload['name'] = name;
    if (target !== null) payload['target'] = target;
    if (workspace !== null) payload['workspace'] = workspace;
    if (origin !== undefined) payload['pane_id'] = origin;
    if (focus) payload['focus'] = true;
    await sendPaneMutationReply(payload, 'create', asJSON, 'created pane');
}

async function handlePaneClose(args: string[]): Promise<void> {
    if (hasHelpFlag(args)) {
        writeOut(paneCloseUsage);
        exit(0);
    }
    const target = parseFlag('--target', args);
    const workspace = parseFlag('--workspace', args);
    // Issue #108: a positional target is rejected outright so a typo can never fall through
    // to closing the caller.
    const known = new Set(['--target', '--workspace', '--help', '-h']);
    const leftover = args.filter((token) => !known.has(token));
    const first = leftover[0];
    if (first !== undefined) {
        if (first.startsWith('-')) {
            errLine(`kelpi pane close: unknown option ${first}`);
        } else {
            errLine(`kelpi pane close: unexpected argument '${first}' — use --target <name-or-uuid> to address a specific pane`);
        }
        writeErr(paneCloseUsage);
        exit(1);
    }
    if (target === null && workspace !== null) {
        errLine('kelpi pane close: --workspace requires --target <name-or-uuid>');
        writeErr(paneCloseUsage);
        exit(1);
    }

    const payload: JsonObject = { command: 'pane-close' };
    if (target !== null) {
        payload['target'] = target;
        const origin = originPaneID();
        if (origin !== undefined) payload['pane_id'] = origin;
    } else {
        payload['pane_id'] = requirePaneID();
    }
    if (workspace !== null) payload['workspace'] = workspace;

    const reply = await decodeReply(payload, 'kelpi pane close');
    const id = asString(reply['pane_id']) ?? '?';
    const label = asString(reply['label']);
    const workspaceName = asString(reply['workspace_name']);
    let line = `pane deleted: ${id}`;
    if (label !== undefined) line += ` (${label})`;
    if (workspaceName !== undefined) line += ` in workspace ${workspaceName}`;
    printLine(line);
}

async function handlePaneName(args: string[]): Promise<void> {
    if (hasHelpFlag(args)) {
        writeOut(paneNameUsage);
        exit(0);
    }
    const target = parseFlag('--target', args);
    const workspace = parseFlag('--workspace', args);
    const asJSON = popSwitch('--json', args);
    const unknown = args.find((token) => token.startsWith('-'));
    if (unknown !== undefined) {
        errLine(`kelpi pane name: unknown option ${unknown}`);
        writeErr(paneNameUsage);
        exit(1);
    }
    const positionals = args.filter((token) => !token.startsWith('-'));
    const name = positionals[0];
    if (name === undefined || positionals.length !== 1 || name.length === 0) {
        errLine('kelpi pane name: exactly one <name> argument is required');
        writeErr(paneNameUsage);
        exit(1);
    }
    const origin = originPaneID();
    if (target === null && origin === undefined) {
        errLine('kelpi pane name: requires --target <name-or-uuid> when called from outside a Kelpi pane');
        writeErr(paneNameUsage);
        exit(1);
    }
    const payload: JsonObject = { command: 'pane-name', name };
    if (target !== null) payload['target'] = target;
    if (workspace !== null) payload['workspace'] = workspace;
    if (origin !== undefined) payload['pane_id'] = origin;
    await sendPaneMutationReply(payload, 'name', asJSON, 'renamed pane');
}

async function handlePaneResize(args: string[]): Promise<void> {
    if (hasHelpFlag(args)) {
        writeOut(paneResizeUsage);
        exit(0);
    }
    const target = parseFlag('--target', args);
    const workspace = parseFlag('--workspace', args);
    const asJSON = popSwitch('--json', args);
    const ratioText = parseFlag('--ratio', args);
    const grow = parseOptionalAmountFlag('--grow', 0.05, args);
    const shrink = parseOptionalAmountFlag('--shrink', 0.05, args);

    const directives = [ratioText !== null, grow !== null, shrink !== null].filter(Boolean).length;
    if (directives !== 1) {
        errLine('kelpi pane resize: exactly one of --ratio / --grow / --shrink is required');
        writeErr(paneResizeUsage);
        exit(1);
    }
    rejectLeftoverArgs(args, 'pane resize', {
        positionalHint: 'size panes with --ratio / --grow / --shrink',
        usage: (write) => write(paneResizeUsage)
    });

    const origin = originPaneID();
    if (target === null && origin === undefined) {
        errLine('kelpi pane resize: requires --target <name-or-uuid> when called from outside a Kelpi pane');
        writeErr(paneResizeUsage);
        exit(1);
    }

    const payload: JsonObject = { command: 'pane-resize' };
    if (ratioText !== null) {
        const ratio = parseDouble(ratioText);
        if (ratio === null || !(ratio > 0) || !(ratio < 1)) {
            errLine('kelpi pane resize: --ratio must be a number between 0 and 1 (exclusive)');
            exit(1);
        }
        payload['ratio'] = ratio;
    } else if (grow !== null) {
        payload['delta'] = grow;
    } else if (shrink !== null) {
        payload['delta'] = -shrink;
    }
    if (target !== null) payload['target'] = target;
    if (workspace !== null) payload['workspace'] = workspace;
    if (origin !== undefined) payload['pane_id'] = origin;

    const reply = await readReplyOrEmptyError(payload, 'kelpi pane resize');
    if (asJSON) {
        printReplyWithoutOk(reply);
        return;
    }
    const id = asString(reply['pane_id']) ?? '?';
    const label = asString(reply['label']);
    const workspaceName = asString(reply['workspace_name']);
    let ack = `resized ${id}`;
    if (label !== undefined) ack += ` (${label})`;
    const share = asNumber(reply['target_share']);
    if (share !== undefined) ack += ` to ${(share * 100).toFixed(0)}% of its split`;
    if (workspaceName !== undefined) ack += ` in workspace ${workspaceName}`;
    printLine(ack);
}

async function handlePaneSend(args: string[]): Promise<void> {
    if (hasHelpFlag(args)) {
        writeOut(paneSendUsage);
        exit(0);
    }
    // `--to` is the original flag, kept as a quiet alias.
    const target = parseFlag('--target', args) ?? parseFlag('--to', args);
    if (target === null) {
        writeErr(paneSendUsage);
        exit(1);
    }
    const workspace = parseFlag('--workspace', args);
    const bare = popSwitch('--bare', args);
    const asJSON = popSwitch('--json', args);
    const ifRevision = parseIfRevision(args, 'kelpi pane send');

    // Everything left is the text. There is deliberately no `--` terminator here, so a
    // literal `--json` inside the text is eaten as a flag (known, kept for compatibility).
    const text = args.join(' ');
    if (text.length === 0) {
        writeErr(paneSendUsage);
        exit(1);
    }

    const payload: JsonObject = { command: 'pane-send', target, text, bare };
    const origin = originPaneID();
    if (origin !== undefined) payload['pane_id'] = origin;
    if (workspace !== null) payload['workspace'] = workspace;
    if (ifRevision !== null) payload['if_revision'] = ifRevision;

    const data = await sendJSONAndReadReply(payload);
    if (data === null) {
        printTransportFailure('kelpi pane send');
        exit(1);
    }
    // Empty reply = a pre-request/response Kelpi that acted then closed. Treat as success.
    if (data.length === 0) {
        warnIfUnguarded(ifRevision, null, 'kelpi pane send', 'the text');
        return;
    }

    const reply = parseSendReplyOrExit(data, 'kelpi pane send');
    warnIfUnguarded(ifRevision, reply, 'kelpi pane send', 'the text');
    if (asJSON) {
        printReplyWithoutOk(reply);
        return;
    }
    const id = asString(reply['pane_id']) ?? '?';
    const label = asString(reply['label']);
    const workspaceName = asString(reply['workspace_name']);
    const bareAck = asBool(reply['bare']) ?? false;
    let ack = bareAck ? `sent (bare) to ${id}` : `sent to ${id}`;
    if (label !== undefined) ack += ` (${label})`;
    if (workspaceName !== undefined) ack += ` in workspace ${workspaceName}`;
    printLine(ack);
}

const SEND_KEY_USAGE =
    'Usage: kelpi pane send-key [--if-revision <n>] --target <name-or-uuid> [--workspace <name-or-uuid>] <key>';

async function handlePaneSendKey(args: string[]): Promise<void> {
    const target = parseFlag('--target', args);
    const workspace = parseFlag('--workspace', args);
    if (target === null || target.length === 0) {
        errLine(SEND_KEY_USAGE);
        exit(1);
    }
    // Parsed before the unknown-option check, which would otherwise reject it.
    const ifRevision = parseIfRevision(args, 'kelpi pane send-key');
    const unknown = args.find((token) => token.startsWith('-'));
    if (unknown !== undefined) {
        errLine(`kelpi pane send-key: unknown option ${unknown}`);
        errLine(SEND_KEY_USAGE);
        exit(1);
    }
    const keyTokens = args.filter((token) => !token.startsWith('-'));
    const key = keyTokens[0];
    if (key === undefined || keyTokens.length !== 1) {
        errLine(SEND_KEY_USAGE);
        errLine(
            '       <key> is one of: enter, return, tab, escape, esc, space, backspace, up, down, left, right, ctrl-c,\n' +
                '       shift-tab, pageup, pagedown, or one printable character'
        );
        exit(1);
    }

    const payload: JsonObject = { command: 'pane-send-key', target, key };
    const origin = originPaneID();
    if (origin !== undefined) payload['pane_id'] = origin;
    if (workspace !== null && workspace.length > 0) payload['workspace'] = workspace;
    if (ifRevision !== null) payload['if_revision'] = ifRevision;

    const reply = await readReplyOrEmptyError(payload, 'kelpi pane send-key', parseSendReplyOrExit);
    warnIfUnguarded(ifRevision, reply, 'kelpi pane send-key', 'the key');
    const id = asString(reply['pane_id']) ?? '?';
    const label = asString(reply['label']);
    const workspaceName = asString(reply['workspace_name']);
    const resolvedKey = asString(reply['key']) ?? key.toLowerCase();
    let ack = `sent ${resolvedKey} to ${id}`;
    if (label !== undefined) ack += ` (${label})`;
    if (workspaceName !== undefined) ack += ` in workspace ${workspaceName}`;
    printLine(ack);
}

const ZONE_FLAGS: readonly (readonly [string, string])[] = [
    ['above', '--above'],
    ['below', '--below'],
    ['left-of', '--left-of'],
    ['right-of', '--right-of']
];

async function handlePaneMove(args: string[]): Promise<void> {
    if (hasHelpFlag(args)) {
        writeOut(paneMoveUsage);
        exit(0);
    }
    const target = parseFlag('--target', args);
    // #295: without --focus the move happens in the background (focus stays with the user).
    const focus = popSwitch('--focus', args);
    const zones = ZONE_FLAGS.map(([zone, flag]) => [zone, parseFlag(flag, args)] as const);
    const given = zones.filter(([, anchor]) => anchor !== null);

    if (target !== null || given.length > 0) {
        // Adjacent form (issue #241) — the CLI equivalent of GUI drag-and-drop.
        const workspace = parseFlag('--workspace', args);
        const asJSON = popSwitch('--json', args);
        if (target === null) {
            errLine('kelpi pane move: the adjacent form requires --target <name-or-uuid>');
            writeErr(paneMoveUsage);
            exit(1);
        }
        const entry = given[0];
        if (given.length !== 1 || entry === undefined || entry[1] === null) {
            errLine('kelpi pane move: exactly one of --above / --below / --left-of / --right-of <anchor> is required');
            writeErr(paneMoveUsage);
            exit(1);
        }
        const [zoneName, anchor] = entry;
        rejectLeftoverArgs(args, 'pane move', {
            positionalHint: 'dock a pane with --target X --below/--above/--left-of/--right-of Y',
            usage: (write) => write(paneMoveUsage)
        });
        const payload: JsonObject = { command: 'pane-move-adjacent', target, anchor, zone: zoneName };
        if (workspace !== null) payload['workspace'] = workspace;
        const origin = originPaneID();
        if (origin !== undefined) payload['pane_id'] = origin;
        if (focus) payload['focus'] = true;

        const reply = await readReplyOrEmptyError(payload, 'kelpi pane move');
        if (asJSON) {
            printReplyWithoutOk(reply);
            return;
        }
        const movedID = asString(reply['pane_id']) ?? target;
        const anchorID = asString(reply['anchor_id']) ?? anchor;
        const label = asString(reply['label']);
        const workspaceName = asString(reply['workspace_name']);
        let ack = `moved ${movedID}`;
        if (label !== undefined) ack += ` (${label})`;
        ack += ` ${zoneName} ${anchorID}`;
        if (workspaceName !== undefined) ack += ` in workspace ${workspaceName}`;
        printLine(ack);
        return;
    }

    // Directional form (fire-and-forget, caller pane).
    const paneID = requirePaneID();
    const direction = args.shift();
    if (direction === undefined) {
        writeErr(paneMoveUsage);
        exit(1);
    }
    if (!['left', 'right', 'up', 'down'].includes(direction)) {
        errLine(`Invalid direction: ${direction}`);
        errLine('Valid directions: left, right, up, down');
        exit(1);
    }
    const payload: JsonObject = { command: 'pane-move', pane_id: paneID, direction };
    if (focus) payload['focus'] = true;
    await sendJSON(payload);
}

async function handlePaneMoveToWorkspace(args: string[]): Promise<void> {
    const paneID = requirePaneID();
    const destination = parseFlag('--to-workspace', args);
    if (destination === null) {
        errLine('Usage: kelpi pane move-to-workspace --to-workspace <name-or-uuid> [--create] [--focus]');
        exit(1);
    }
    // Legacy field names, kept exactly: `name` for the destination and the STRING "true" for
    // --create (cli.md port note 4).
    const payload: JsonObject = { command: 'pane-move-to-workspace', pane_id: paneID, name: destination };
    if (popSwitch('--create', args)) payload['text'] = 'true';
    // #298: without --focus the move is background (unless it is the pane the user is in).
    if (popSwitch('--focus', args)) payload['focus'] = true;
    await sendJSON(payload);
}

/** The subject of a tab move: `--target`, else the caller; outside a pane one must be named. */
function tabMoveSubject(target: string | null, workspace: string | null, verb: string, usage: string): JsonObject {
    const payload: JsonObject = {};
    const origin = originPaneID();
    if (target === null && origin === undefined) {
        errLine(`kelpi pane ${verb}: requires --target <name-or-uuid> when called from outside a Kelpi pane`);
        writeErr(usage);
        exit(1);
    }
    if (origin !== undefined) payload['pane_id'] = origin;
    if (target !== null) payload['target'] = target;
    if (workspace !== null) payload['workspace'] = workspace;
    return payload;
}

/** `moved pane <id> to tab 2 (<tab-id>) in workspace dev`. */
function printTabMoveAck(reply: JsonObject, fresh: boolean): void {
    const pane = asString(reply['pane_id']) ?? '?';
    const number = asNumber(reply['tab_number']);
    const tab = asString(reply['tab_id']) ?? '?';
    const workspace = asString(reply['workspace_name']);
    let line = `moved pane ${pane} to ${fresh ? 'new ' : ''}tab ${number === undefined ? '?' : String(number)} (${tab})`;
    if (workspace !== undefined) line += ` in workspace ${workspace}`;
    printLine(line);
}

/**
 * `kelpi pane move-to-tab <tab>` (workspace-feature.md §12): into another tab of the pane's
 * workspace, beside its focused pane or on an edge of a named pane of that tab (or of its own
 * tab, which moves it there as `pane move` does). Flags come from the words before a `--`, so
 * a tab can be named `-x`; a blank tab, target or edge pane is an unset variable, refused.
 */
async function handlePaneMoveToTab(args: string[]): Promise<void> {
    const tail = extractPositionalTail(args);
    if (hasHelpFlag(args)) {
        writeOut(paneMoveToTabUsage);
        exit(0);
    }
    const target = parseFlag('--target', args);
    const workspace = parseFlag('--workspace', args);
    const zones = ZONE_FLAGS.map(([zone, flag]) => [zone, parseFlag(flag, args)] as const);
    const given = zones.filter(([, anchor]) => anchor !== null);
    const focus = popSwitch('--focus', args);
    const asJSON = popSwitch('--json', args);
    const words: string[] = [];
    while (args.length > 0 && !(args[0] as string).startsWith('-')) words.push(args.shift() as string);
    const [tab, ...extra] = [...words, ...tail];
    rejectLeftoverArgs([...extra, ...args], 'kelpi pane move-to-tab', { usage: (write) => write(paneMoveToTabUsage) });
    if (tab === undefined) {
        errLine('kelpi pane move-to-tab: name the tab: a number, an id or a title');
        writeErr(paneMoveToTabUsage);
        exit(1);
    }
    rejectBlankValue('kelpi pane move-to-tab', 'the tab', tab);
    rejectBlankValue('kelpi pane move-to-tab', '--target', target);
    rejectBlankValue('kelpi pane move-to-tab', '--workspace', workspace);
    for (const [, anchor] of given) rejectBlankValue('kelpi pane move-to-tab', 'the edge pane', anchor);
    if (given.length > 1) {
        errLine('kelpi pane move-to-tab: at most one of --above / --below / --left-of / --right-of');
        exit(1);
    }
    const payload: JsonObject = { command: 'pane-move-to-tab', ...tabMoveSubject(target, workspace, 'move-to-tab', paneMoveToTabUsage), tab };
    const edge = given[0];
    if (edge !== undefined && edge[1] !== null) {
        payload['anchor'] = edge[1];
        payload['zone'] = edge[0];
    }
    if (focus) payload['focus'] = true;
    // The shared reply path, so a daemon too old for tabs reads as it does for `kelpi tab`.
    const reply = await decodeReply(payload, 'kelpi pane move-to-tab');
    if (asJSON) {
        printReplyWithoutOk(reply);
        return;
    }
    printTabMoveAck(reply, false);
}

/** `kelpi pane move-to-new-tab` (⇧⌥⌘T): out of its tab into a new tab of its own. */
async function handlePaneMoveToNewTab(args: string[]): Promise<void> {
    if (hasHelpFlag(args)) {
        writeOut(paneMoveToNewTabUsage);
        exit(0);
    }
    const target = parseFlag('--target', args);
    const workspace = parseFlag('--workspace', args);
    const atRaw = parseFlag('--at', args);
    const end = popSwitch('--end', args);
    const focus = popSwitch('--focus', args);
    const asJSON = popSwitch('--json', args);
    rejectLeftoverArgs(args, 'kelpi pane move-to-new-tab', { usage: (write) => write(paneMoveToNewTabUsage) });
    rejectBlankValue('kelpi pane move-to-new-tab', '--target', target);
    rejectBlankValue('kelpi pane move-to-new-tab', '--workspace', workspace);
    const at = atRaw === null ? null : parseIntStrict(atRaw);
    if (atRaw !== null && (at === null || at < 1)) {
        errLine('kelpi pane move-to-new-tab: --at takes a position from 1');
        exit(1);
    }
    if (at !== null && end) {
        errLine('kelpi pane move-to-new-tab: --at and --end are mutually exclusive');
        exit(1);
    }
    const payload: JsonObject = { command: 'pane-move-to-new-tab', ...tabMoveSubject(target, workspace, 'move-to-new-tab', paneMoveToNewTabUsage) };
    if (at !== null) payload['index'] = at - 1;
    if (end) payload['at_end'] = true;
    if (focus) payload['focus'] = true;
    const reply = await decodeReply(payload, 'kelpi pane move-to-new-tab');
    if (asJSON) {
        printReplyWithoutOk(reply);
        return;
    }
    printTabMoveAck(reply, true);
}

async function handlePaneList(args: string[]): Promise<void> {
    if (hasHelpFlag(args)) {
        writeOut(paneListUsage);
        exit(0);
    }
    const workspace = parseFlag('--workspace', args);
    const currentOnly = popSwitch('--current', args);
    const asJSON = popSwitch('--json', args);
    const noHeader = popSwitch('--no-header', args);
    rejectLeftoverArgs(args, 'kelpi pane list', { usage: (write) => write(paneListUsage) });

    if (workspace !== null && currentOnly) {
        errLine('pane list: --workspace and --current are mutually exclusive');
        exit(1);
    }

    const payload: JsonObject = { command: 'pane-list' };
    if (workspace !== null) payload['workspace'] = workspace;
    if (currentOnly) {
        payload['pane_id'] = requirePaneID();
        payload['scope'] = 'current';
    }

    const reply = await decodeReply(payload, 'kelpi pane list');
    const panes = replyArray(reply, 'panes');
    if (asJSON) {
        printLine(stableStringify(panes));
        return;
    }
    printPaneTable(panes, noHeader, homeDirectory());
}

/** The daemon's cap on `settle_ms` (`CAPTURE_SETTLE_CAP_MS` in the daemon's term service). */
const CAPTURE_SETTLE_CAP_MS = 10_000;

async function handlePaneCapture(args: string[]): Promise<void> {
    if (hasHelpFlag(args)) {
        writeOut(paneCaptureUsage);
        exit(0);
    }
    const target = parseFlag('--target', args);
    const workspace = parseFlag('--workspace', args);
    const linesArg = parseFlag('--lines', args);
    const scrollback = popSwitch('--scrollback', args);
    const settleArg = parseFlag('--settle', args);
    const asJSON = popSwitch('--json', args);
    rejectLeftoverArgs(args, 'kelpi pane capture', {
        positionalHint: 'target panes with --target <name-or-uuid>',
        usage: (write) => write(paneCaptureUsage)
    });

    let lines: number | null = null;
    if (linesArg !== null) {
        const parsed = parseIntStrict(linesArg);
        if (parsed === null || parsed <= 0) {
            errLine('kelpi pane capture: --lines must be a positive integer');
            exit(1);
        }
        lines = parsed;
    }

    let settleMs: number | null = null;
    if (settleArg !== null) {
        const parsed = parseIntStrict(settleArg);
        if (parsed === null || parsed <= 0) {
            errLine('kelpi pane capture: --settle must be a positive integer');
            exit(1);
        }
        settleMs = parsed;
    }

    const payload: JsonObject = { command: 'pane-capture' };
    if (target !== null) {
        payload['target'] = target;
        const origin = originPaneID();
        if (origin !== undefined) payload['pane_id'] = origin;
    } else {
        payload['pane_id'] = requirePaneID();
    }
    if (workspace !== null) payload['workspace'] = workspace;
    if (lines !== null) payload['lines'] = lines;
    if (scrollback) payload['scrollback'] = true;
    if (settleMs !== null) payload['settle_ms'] = settleMs;

    // The daemon sends nothing while it waits for quiet, and a busy pane is answered only when its
    // cap fires, whatever `settle_ms` asked for, so the read timeout has to cover the whole cap.
    const reply = await decodeReply(
        payload,
        'kelpi pane capture',
        settleMs !== null ? { timeoutSeconds: replyTimeoutSeconds() + Math.ceil(CAPTURE_SETTLE_CAP_MS / 1000) } : {}
    );
    if (asJSON) {
        printReplyWithoutOk(reply);
        return;
    }
    // Raw bytes, no added trailing newline — captured output usually ends in one already.
    writeOut(asString(reply['text']) ?? '');
}

async function handlePaneSync(args: string[]): Promise<void> {
    const mode = args.shift();
    if (mode === undefined) {
        writeErr(paneSyncUsage);
        exit(1);
    }
    if (mode === '-h' || mode === '--help' || mode === 'help') {
        writeOut(paneSyncUsage);
        exit(0);
    }

    // Parsed BEFORE the mode switch, so they may appear anywhere.
    const workspace = parseFlag('--workspace', args);
    const asJSON = popSwitch('--json', args);

    if (mode === 'on' || mode === 'off' || mode === 'toggle' || mode === 'status') {
        const stray = parseFlag('--target', args);
        if (stray !== null) {
            errLine(
                `kelpi pane sync ${mode}: --target ${stray} is not valid here (the toggle is workspace-wide). ` +
                    'Use `kelpi pane sync exclude --target ...` to opt a pane out.'
            );
            exit(1);
        }
        const leftover = args[0];
        if (leftover !== undefined) {
            errLine(`kelpi pane sync ${mode}: unexpected argument '${leftover}'`);
            exit(1);
        }
        const payload: JsonObject = { command: 'pane-sync', action: mode };
        if (workspace !== null && workspace.length > 0) payload['workspace'] = workspace;
        const origin = originPaneID();
        if (origin !== undefined) payload['pane_id'] = origin;
        return sendPaneSyncReply(payload, `sync ${mode}`, asJSON);
    }

    if (mode === 'exclude' || mode === 'include') {
        const target = parseFlag('--target', args);
        if (target === null || target.length === 0) {
            errLine(`Usage: kelpi pane sync ${mode} --target <name-or-uuid> [--workspace <name-or-uuid>]`);
            exit(1);
        }
        const leftover = args[0];
        if (leftover !== undefined) {
            errLine(`kelpi pane sync ${mode}: unexpected argument '${leftover}'`);
            exit(1);
        }
        const payload: JsonObject = { command: 'pane-sync-exclude', target, excluded: mode === 'exclude' };
        if (workspace !== null && workspace.length > 0) payload['workspace'] = workspace;
        const origin = originPaneID();
        if (origin !== undefined) payload['pane_id'] = origin;
        return sendPaneSyncReply(payload, `sync ${mode}`, asJSON);
    }

    errLine(`Unknown sync mode: ${mode}`);
    writeErr(paneSyncUsage);
    exit(1);
}

async function sendPaneSyncReply(payload: JsonObject, command: string, asJSON: boolean): Promise<void> {
    const reply = await readReplyOrEmptyError(payload, `kelpi pane ${command}`);
    if (asJSON) {
        printReplyWithoutOk(reply);
        return;
    }
    const active = asBool(reply['active']) ?? false;
    const synced = replyArrayOfStrings(reply['synced_pane_ids']);
    const excluded = replyArray(reply, 'excluded');
    const workspaceName = asString(reply['workspace_name']) ?? '?';

    printLine(`workspace: ${workspaceName}`);
    printLine(`sync     : ${active ? 'on' : 'off'}`);
    if (active) {
        printLine(`synced   : ${String(synced.length)} pane${synced.length === 1 ? '' : 's'}`);
        if (excluded.length > 0) {
            const labels = excluded.map((entry) => {
                const label = asString(entry['label']);
                if (label !== undefined && label.length > 0) return label;
                return asString(entry['id']) ?? '?';
            });
            printLine(`excluded : ${labels.join(', ')}`);
        }
    }
}

function replyArrayOfStrings(value: JsonObject[string] | undefined): string[] {
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is string => typeof entry === 'string');
}
