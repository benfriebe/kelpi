/**
 * The normalised message model the Chat view renders (CHAT-VIEW.md §2.1), MIRRORED here.
 *
 * TEMPORARY. The model's home is `@kelpi/core` (`core/src/transcript/`), where task T1 builds it
 * with the Claude Code and Codex adapters, and the daemon sends exactly these items. T1 and this
 * task (T3, the chat parts) run in parallel, so until they are integrated the phone renders a
 * local copy of §2.1, field for field. At integration this file becomes a re-export of T1's
 * types (or is deleted and its importers point at `@kelpi/core/transcript`), and the type checker
 * shows any place the two disagree.
 *
 * Two things here are not spelled out in §2.1, and are marked where they appear:
 *
 *   - `PeerItem` is named in the `ChatItem` union ("a message from another agent") but has no
 *     interface in §2.1. §5.2 draws it as "a left bubble with the sender's name above it", so the
 *     mirror gives it the two fields that drawing needs, `from` and `text`.
 *   - The window's cursor is "sent as an opaque string" (§2.6), so `ChatCursor` is a string.
 *
 * Nothing in `phone/chat/` reaches past these types: the parts never see raw JSONL, base64 or a
 * transcript path, only what the daemon would send (§0, "the phone never sees raw JSONL").
 */

export type ChatItem =
    | PromptItem // you, or a queued message
    | AgentTextItem // the agent's prose
    | ThinkingItem // "Thought for 12s"
    | ToolItem // one tool call with its result
    | TurnEndItem // "Worked 9m · 14 steps"
    | NoticeItem // compaction, new session, away summary, error, slash command, interrupt
    | PeerItem; // a message from another agent

export interface ItemBase {
    readonly id: string; // stable across windows and updates (§2.6)
    readonly turn: string; // the turn it belongs to
    readonly at: number; // epoch ms
}

export interface PromptItem extends ItemBase {
    readonly kind: 'prompt';
    readonly text: string;
    readonly images: readonly ImageRef[];
    readonly origin: 'typed' | 'queued' | 'command' | 'shell' | 'other';
    readonly queued?: 'waiting' | 'delivered';
}

export interface AgentTextItem extends ItemBase {
    readonly kind: 'agent-text';
    readonly markdown: string; // the source, for Copy and Find
    readonly html: string; // rendered by the daemon, raw HTML escaped (§5.2)
}

export interface ThinkingItem extends ItemBase {
    readonly kind: 'thinking';
    readonly durationMs: number | null;
    readonly text: string | null; // null when only a signature or encrypted content exists
}

export type ToolKind = 'read' | 'write' | 'edit' | 'shell' | 'search' | 'fetch' | 'agent' | 'question' | 'image-view' | 'mcp' | 'other';

export type ToolStatus = 'running' | 'pending-permission' | 'ok' | 'error' | 'denied' | 'interrupted';

export interface ToolItem extends ItemBase {
    readonly kind: 'tool';
    readonly tool: ToolKind;
    readonly name: string; // the agent's own tool name ("Bash", "exec", "mcp__x__y")
    readonly summary: string; // the folded line (§2.2)
    readonly status: ToolStatus;
    readonly durationMs: number | null;
    readonly command?: string; // shell, capped at 2 KB
    readonly output?: OutputPreview;
    readonly file?: FileRef;
    readonly diff?: Diff;
    readonly images: readonly ImageRef[];
    readonly subagent?: { readonly thread: string; readonly type: string; readonly steps: number | null };
}

export interface OutputPreview {
    readonly head: string; // first 12 lines, at most 2 KB
    readonly tail: string | null; // last 4 lines when the output is longer
    readonly lines: number;
    readonly exitCode: number | null;
    readonly more: boolean; // the rest is a `transcript-item` away
}

export interface FileRef {
    readonly path: string; // absolute, on the pane's host
    readonly display: string; // relative to the workspace root when inside it ("src/grazing.js")
    readonly viewer: 'markdown' | 'image' | 'csv' | 'text' | 'none';
    readonly lines?: { readonly from: number; readonly to: number }; // a partial Read
}

export interface Diff {
    readonly path: string;
    readonly change: 'edit' | 'create' | 'delete' | 'move';
    readonly added: number;
    readonly removed: number;
    readonly hunks: readonly Hunk[]; // at most 400 lines in a window; `more` past that
    readonly more: boolean;
}

export interface Hunk {
    readonly oldStart: number;
    readonly newStart: number;
    readonly lines: readonly string[]; // ' ', '-' or '+' first, as in a unified diff
}

export interface ImageRef {
    readonly ref: string; // opaque, resolved by the daemon (§3.4)
    readonly mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
    readonly bytes: number;
    readonly width: number | null;
    readonly height: number | null;
    readonly source: string; // "Pasted", "Read map-labels.png", "Browser screenshot"
}

export interface TurnEndItem extends ItemBase {
    readonly kind: 'turn-end';
    readonly durationMs: number;
    readonly steps: number; // tool items in the turn
    readonly filesChanged: readonly FileRef[];
    readonly outcome: 'done' | 'interrupted' | 'error';
}

export type NoticeKind =
    | 'compacted'
    | 'new-session'
    | 'away-summary'
    | 'api-error'
    | 'interrupted'
    | 'slash-command'
    | 'background-task'
    | 'edited-by-you'
    | 'info';

export interface NoticeItem extends ItemBase {
    readonly kind: 'notice';
    readonly notice: NoticeKind;
    readonly text: string;
    readonly detail?: string; // a compaction summary, a recap: folded
}

/**
 * NOT IN §2.1: the union names `PeerItem` without defining it. §5.2 draws "another agent's
 * message" as a left bubble with the sender's name above it, so these are the fields that needs.
 * T1's definition replaces this at integration.
 */
export interface PeerItem extends ItemBase {
    readonly kind: 'peer';
    readonly from: string; // the sending agent's name, as the bubble's caption
    readonly text: string;
}

/** §2.6: a cursor is `{ file, offset }` on the daemon, and "sent as an opaque string". */
export type ChatCursor = string;

/**
 * A window (§2.1): `pending` names the tool item awaiting permission, if the file shows one.
 */
export interface ChatWindow {
    readonly items: readonly ChatItem[];
    readonly older: ChatCursor | null;
    readonly newer: ChatCursor;
    readonly pending: string | null;
}
