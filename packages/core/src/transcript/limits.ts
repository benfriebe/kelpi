/**
 * The caps of CHAT-VIEW.md §3.6, in one place.
 *
 * A transcript is written by another program and read on behalf of a phone, so every cost is
 * bounded by a number here rather than by the file: a 500 MB rollout, a 5 MB line or a
 * 10,000-line diff costs the daemon the same bounded memory and time as a small one. The
 * numbers are the approved ones; anything not in §3.6 (the chunk size, the prefix length, the
 * turn search) is a reading detail and says why it is what it is.
 */

const KiB = 1024;
const MiB = 1024 * KiB;

export const TRANSCRIPT_LIMITS = {
    /** Bytes of file one `transcript-window` may scan backwards before it stops (§3.3). */
    scanBytes: 16 * MiB,
    /** Items in one window. Past it the window starts later and `older` continues. */
    windowItems: 200,
    /** Turns in one window by default (§3.2 `limit`). */
    windowTurns: 2,
    /** A single line longer than this is never parsed; a kept record that size becomes a notice. */
    lineBytes: 8 * MiB,
    /** Agent prose per item, in UTF-8 bytes. */
    agentTextBytes: 64 * KiB,
    /** A shell command shown on a tool item, in UTF-8 bytes. */
    commandBytes: 2 * KiB,
    /** Output preview: lines from the start. */
    previewHeadLines: 12,
    /** Output preview: bytes of those lines at most. */
    previewHeadBytes: 2 * KiB,
    /** Output preview: lines from the end, when the output is longer than the head. */
    previewTailLines: 4,
    /** Diff lines per file in a window. */
    diffLines: 400,
    /**
     * NOT IN §3.6: files one turn-end names as changed by commands (`TurnEndItem.commandFiles`);
     * `commandFilesMore` counts the rest. Claude names at most 200 for one command, so a single
     * `git checkout` fits, and a turn of several cannot grow an item without bound.
     */
    commandFiles: 200,
    /** `transcript-item` text, in UTF-8 bytes. */
    detailBytes: 256 * KiB,
    /** `transcript-item` diff lines. */
    detailDiffLines: 5000,
    /** A notice's text (an API error, a background task's summary), in UTF-8 bytes. */
    noticeBytes: 2 * KiB,
    /** A folded detail (a compaction summary, an away recap), in UTF-8 bytes. */
    noticeDetailBytes: 64 * KiB,
    /**
     * Read size when walking a file. 256 KB is §3.3's number: large enough that a 16 MB scan
     * is 64 reads, small enough that a window near the end of a file reads little more than it
     * shows.
     */
    chunkBytes: 256 * KiB,
    /**
     * Bytes of a line the classifier looks at. Every type marker the classifier needs sits in
     * the first 400 bytes of the records surveyed (Claude's `tool_result` marker is the
     * latest, under 384), so 512 is the first round number with room to spare.
     */
    prefixBytes: 512,
    /**
     * When a window has to start inside a turn longer than `scanBytes`, the reader keeps
     * walking back with the cheap prefix test (no parsing) to find where that turn began, so
     * its items carry the same turn id as they will on the page that holds the turn's start.
     * This bounds that walk. Past it the turn id is provisional (`~<offset>`).
     */
    turnSearchBytes: 256 * MiB,
    /**
     * Items a reducer holds before it forgets the oldest. A follower lives as long as a phone
     * follows a pane; this keeps a days-long session from growing it without bound. Forgotten
     * items can no longer be updated, which only matters for a tool result arriving thousands
     * of items after its call.
     */
    reducerItems: 5000,
    /** Bytes at the start of a Codex `compacted` line searched for its summary `message`. */
    compactedPrefixBytes: 64 * KiB
} as const;
