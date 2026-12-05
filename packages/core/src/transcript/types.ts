/**
 * The normalised chat model (CHAT-VIEW.md §2.1): what a phone renders for an agent's transcript.
 *
 * Claude Code and Codex write very different JSON Lines, and neither format is a documented,
 * stable interface. Everything that reads them lives in this folder and ends here, in one small
 * vocabulary of items that the daemon sends and the phone only draws. The phone never sees raw
 * JSONL, base64 or a transcript path: an image is an `ImageRef` the daemon resolves over HTTP,
 * a file is a `FileRef` the daemon checks before it opens anything, and every long thing
 * (command output, a diff, agent prose) arrives capped, with `more` saying the rest is one
 * `transcript-item` request away.
 *
 * The interfaces below are §2.1 as approved, name for name and field for field, because the
 * phone's chat components (T3) mirror them while the two are built in parallel. Where §2.1
 * names something without spelling it out (`PeerItem`, the window, a delta, a cursor), the
 * shape is defined here and called out in its own comment, so a reader can tell the approved
 * part from the filled-in part.
 *
 * Every field is `readonly` and every item is a plain JSON value: no class instances, no
 * `undefined`-valued keys (optional fields are left off rather than set to undefined), so an
 * item round-trips through `JSON.stringify` unchanged and two items can be compared by their
 * serialisation. The reducer relies on that to send an update only when something changed.
 */

/** Which agent wrote a transcript. The same strings as `AgentKind` in `../agent`. */
export type TranscriptAgent = 'claude' | 'codex';

export type ChatItem =
    | PromptItem // you, or a queued message
    | AgentTextItem // the agent's prose
    | ThinkingItem // "Thought for 12s"
    | ToolItem // one tool call with its result
    | TurnEndItem // "Worked 9m · 14 steps"
    | NoticeItem // compaction, new session, away summary, error, slash command, interrupt
    | PeerItem; // a message from another agent

export interface ItemBase {
    /** Stable across windows and updates (§2.6): an update to an item reuses its id. */
    readonly id: string;
    /** The turn it belongs to. Items of one turn share this string; the phone groups by it. */
    readonly turn: string;
    /** Epoch ms. 0 when the record carried no usable time. */
    readonly at: number;
}

export interface PromptItem extends ItemBase {
    readonly kind: 'prompt';
    readonly text: string;
    readonly images: readonly ImageRef[];
    readonly origin: 'typed' | 'queued' | 'command' | 'shell' | 'other';
    /**
     * Set only for a message typed while the agent worked. `waiting` sits at the end of the
     * conversation until the agent takes it; it is then REMOVED (a `ChatDelta.removed` id) and,
     * when Claude absorbed it mid-turn, a separate `delivered` prompt appears where it landed.
     */
    readonly queued?: 'waiting' | 'delivered';
}

export interface AgentTextItem extends ItemBase {
    readonly kind: 'agent-text';
    /** The source, for Copy and Find. Capped at 64 KB (§3.6). */
    readonly markdown: string;
    /** Rendered by the daemon with raw HTML escaped (§5.2). */
    readonly html: string;
    /**
     * NOT IN §2.1: true when `markdown` was cut at the 64 KB cap, so the phone can offer
     * "Show all" (`transcript-item`, part `text`) without guessing from the length. Left off
     * entirely when the text is whole. Named `more` like `OutputPreview.more` and `Diff.more`,
     * which mean the same thing: the rest is one `transcript-item` request away.
     */
    readonly more?: boolean;
}

export interface ThinkingItem extends ItemBase {
    readonly kind: 'thinking';
    readonly durationMs: number | null;
    /** Null when only a signature or encrypted content exists. */
    readonly text: string | null;
}

export type ToolKind =
    | 'read'
    | 'write'
    | 'edit'
    | 'shell'
    | 'search'
    | 'fetch'
    | 'agent'
    | 'question'
    | 'image-view'
    | 'mcp'
    | 'other';

export type ToolStatus = 'running' | 'pending-permission' | 'ok' | 'error' | 'denied' | 'interrupted';

export interface ToolItem extends ItemBase {
    readonly kind: 'tool';
    readonly tool: ToolKind;
    /** The agent's own tool name ("Bash", "exec", "mcp__x__y"). */
    readonly name: string;
    /** The folded line (§2.2). */
    readonly summary: string;
    readonly status: ToolStatus;
    readonly durationMs: number | null;
    /** Shell, capped at 2 KB. */
    readonly command?: string;
    readonly output?: OutputPreview;
    readonly file?: FileRef;
    readonly diff?: Diff;
    readonly images: readonly ImageRef[];
    readonly subagent?: { readonly thread: string; readonly type: string; readonly steps: number | null };
    /**
     * NOT IN §2.1: the URL a fetch reads (Claude's WebFetch), so the pending card (§5.4) can show
     * "the URL for a fetch" rather than only the summary's host.
     */
    readonly url?: string;
    /**
     * NOT IN §2.1: the questions an ask-the-user call put (Claude's AskUserQuestion, Codex's
     * `request_user_input`), with their options, and your answer once given: the pending card's
     * "questions and options" (§5.4), and the opened row afterwards.
     */
    readonly questions?: readonly ChatQuestion[];
    /**
     * NOT IN §2.1: counts read from the result for the meta on the right of a row ("4 passed",
     * "7 matches"). Exit code and duration are not repeated here: they are `output.exitCode`
     * and `durationMs`, and "+2 −1" is the `diff`. Left off when nothing was counted.
     */
    readonly facts?: ToolResultFacts;
}

/** NOT IN §2.1: one question of an ask-the-user call. */
export interface ChatQuestion {
    readonly question: string;
    /** Claude's short chip label for the question, when it gave one. */
    readonly header: string | null;
    readonly options: readonly { readonly label: string; readonly description: string | null }[];
    readonly multiSelect: boolean;
    /** Your answer, once the result arrived; null before, or when the agent did not record it. */
    readonly answer: string | null;
}

/** NOT IN §2.1: what a result counted. Every field is optional and present only when found. */
export interface ToolResultFacts {
    /** A test run's tally, read from the summary line the common runners print at the end. */
    readonly tests?: { readonly passed: number; readonly failed: number; readonly skipped: number };
    /** Matching lines a search reported. */
    readonly matches?: number;
    /** Files a search or a listing found. */
    readonly files?: number;
}

export interface OutputPreview {
    /** First 12 lines, at most 2 KB. */
    readonly head: string;
    /** Last 4 lines when the output is longer. */
    readonly tail: string | null;
    readonly lines: number;
    readonly exitCode: number | null;
    /** The rest is a `transcript-item` away. */
    readonly more: boolean;
}

export type FileViewer = 'markdown' | 'image' | 'csv' | 'text' | 'none';

export interface FileRef {
    /** Absolute, on the pane's host. */
    readonly path: string;
    /** Relative to the workspace root when inside it ("src/grazing.js"). */
    readonly display: string;
    readonly viewer: FileViewer;
    /** A partial Read. */
    readonly lines?: { readonly from: number; readonly to: number };
}

export interface Diff {
    readonly path: string;
    readonly change: 'edit' | 'create' | 'delete' | 'move';
    readonly added: number;
    readonly removed: number;
    /** At most 400 lines in a window; `more` past that. */
    readonly hunks: readonly Hunk[];
    readonly more: boolean;
}

export interface Hunk {
    readonly oldStart: number;
    readonly newStart: number;
    /** ' ', '-' or '+' first, as in a unified diff. */
    readonly lines: readonly string[];
}

export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export interface ImageRef {
    /** Opaque, resolved by the daemon (§3.4). See `images.ts` for the grammar. */
    readonly ref: string;
    readonly mediaType: ImageMediaType;
    readonly bytes: number;
    readonly width: number | null;
    readonly height: number | null;
    /** "Pasted", "Read map-labels.png", "Browser screenshot". */
    readonly source: string;
}

export interface TurnEndItem extends ItemBase {
    readonly kind: 'turn-end';
    readonly durationMs: number;
    /** Tool items in the turn. */
    readonly steps: number;
    /**
     * Files an EDIT TOOL changed (Claude's Edit, Write, MultiEdit and NotebookEdit; Codex's
     * patches and file changes), each carrying its diff on its own tool item, in the order the
     * turn first changed them. A file a shell command changed too is here, and only here: an edit
     * is the better account of it.
     *
     * A daemon from before `commandFiles` put the files its commands changed here as well, so a
     * phone reading one cannot tell them apart and treats every file here as edited.
     */
    readonly filesChanged: readonly FileRef[];
    /**
     * NOT IN §2.1: files only a shell command was seen to change (Claude's Bash `bashEditDiff`:
     * a `git checkout`, a `git merge`, a formatter), in the order first changed, and never one in
     * `filesChanged`. Kept apart because a command's change has no tool item of its own to show,
     * and one `git merge` can name hundreds, so the phone collapses them into one quiet chip
     * rather than a chip each. At most `TRANSCRIPT_LIMITS.commandFiles`; `commandFilesMore`
     * counts the rest. Left off when there are none, so an older phone, which never reads it,
     * shows the turn's edited files alone. Codex records no such change (its rollouts name the
     * files a command reads, never the ones it writes), so it is Claude's only.
     */
    readonly commandFiles?: readonly CommandFileRef[];
    /**
     * NOT IN §2.1: files the turn's commands changed beyond those `commandFiles` names: past the
     * cap, or past the 200 paths Claude names for one command (its `moreFiles`). A command's
     * unnamed files cannot be told apart, so two commands that changed the same ones count them
     * twice. Left off when nothing is unnamed.
     */
    readonly commandFilesMore?: number;
    readonly outcome: 'done' | 'interrupted' | 'error';
}

/**
 * NOT IN §2.1: a file a shell command changed (`TurnEndItem.commandFiles`), with what the
 * command's own diff said of it.
 */
export interface CommandFileRef extends FileRef {
    /** The command created it, or deleted it. Left off for a change to a file that stays. */
    readonly change?: 'create' | 'delete';
    /**
     * Lines added and removed over every command of the turn that changed it, present only when
     * each of them carried the file's hunks (Claude sends hunks for the first five files of a
     * command). Left off when any did not: an unknown count is never shown as "+0".
     */
    readonly added?: number;
    readonly removed?: number;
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
    /** A compaction summary, a recap: folded. */
    readonly detail?: string;
}

/**
 * NOT SPELLED OUT IN §2.1, which lists `PeerItem` in the union without a body. A message from
 * another agent: Claude Code's `turnOrigin: 'peer'` prompts (the sender's name from
 * `origin.name`) and Codex's inter-agent `agent_message` (the sender from `author`). §5.2 draws
 * it as a left bubble with the sender's name above it, so that is all it carries.
 */
export interface PeerItem extends ItemBase {
    readonly kind: 'peer';
    /** The sender's display name. */
    readonly from: string;
    readonly text: string;
}

/**
 * An opaque position in one transcript file (§2.6). The phone stores it and sends it back,
 * never parses it. `cursor.ts` owns the encoding.
 */
export type Cursor = string;

/** The phone's name for a cursor (the T3 mirror's `ChatCursor`). */
export type ChatCursor = Cursor;

/**
 * A window as §2.1's last paragraph has it, and as the phone holds it. `older` pages back
 * (null at the start of the file); `newer` is where following starts. `pending` names the
 * tool item that is the agent's newest unanswered call when the window reaches the end of
 * the file: the daemon shows it as awaiting permission only while the pane is waiting (a call
 * is in the file before its permission prompt, §1.5 point 6), so the file alone never sets
 * `status: 'pending-permission'`.
 */
export interface ChatWindow {
    readonly items: readonly ChatItem[];
    readonly older: ChatCursor | null;
    readonly newer: ChatCursor;
    readonly pending: string | null;
}

/** A window with what §3.2's `transcript-window` reply adds: whose transcript, and its title. */
export interface TranscriptWindow extends ChatWindow {
    readonly agent: TranscriptAgent;
    readonly title: string | null;
}

/**
 * NOT IN §2.1: what one step of reading (a window, or a follower's read of appended bytes)
 * changed. `items` are new items and updated ones, in list order: an item whose id the phone
 * already holds replaces it (§3.2 `transcript-appended`). `removed` names items that are gone,
 * which only a withdrawn or delivered queued prompt does today. A delivered queued prompt that
 * Claude absorbed mid-turn arrives as a NEW item, so the phone never has to move one.
 */
export interface ChatDelta {
    readonly items: readonly ChatItem[];
    readonly removed: readonly string[];
}
