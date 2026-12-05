/**
 * Agent transcripts as a chat (CHAT-VIEW.md §1 to §3, phone UI phase 2, task T1).
 *
 * Claude Code and Codex each write their session to a JSON Lines file. This module reads those
 * files into one small normalised model (`types.ts`) that the daemon sends to a phone and the
 * phone only renders: your prompts, the agent's prose, thinking, one folded line per tool call,
 * turn ends, notices, peers. It is three layers:
 *
 *   - **The model** (`types.ts`): §2.1's items, plus the window and delta shapes around them.
 *   - **One reducer over records** (`normaliser.ts`, with `claude.ts` and `codex.ts` saying
 *     what each agent's records mean): fed line by line in file order, it keeps the item list,
 *     the turns and what changed. A window and a live follower both feed it, so they cannot
 *     disagree.
 *   - **Reading files** (`file.ts`, Node only, `@kelpi/core/transcript/file`): the backward
 *     window finder over a file handle, paging by cursor, and the follower.
 *
 * Supporting pieces: the prefix classifier that sorts a line before any JSON parse
 * (`classify.ts`), the folded summaries (`summary.ts`), output previews (`preview.ts`), diffs
 * (`diff.ts`), image references and their resolution (`images.ts`), cursors (`cursor.ts`) and
 * the caps of §3.6 (`limits.ts`). Synthetic transcripts for tests and scenarios are in
 * `@kelpi/core/transcript/fixtures` (Node only).
 *
 * Everything exported from here is browser-safe: no Node builtins.
 *
 *     const reducer = createNormaliser('claude', { renderMarkdown, root });
 *     for (const [offset, line] of lines) reducer.feedLine(line, offset);
 *     const { items, removed } = reducer.take();
 */

export type {
    AgentTextItem,
    ChatCursor,
    ChatDelta,
    ChatItem,
    ChatQuestion,
    ChatWindow,
    CommandFileRef,
    Cursor,
    Diff,
    FileRef,
    FileViewer,
    Hunk,
    ImageMediaType,
    ImageRef,
    ItemBase,
    NoticeItem,
    NoticeKind,
    OutputPreview,
    PeerItem,
    PromptItem,
    ThinkingItem,
    ToolItem,
    ToolKind,
    ToolResultFacts,
    ToolStatus,
    TranscriptAgent,
    TranscriptWindow,
    TurnEndItem
} from './types.js';

export { TRANSCRIPT_LIMITS } from './limits.js';

export { TranscriptNormaliser, type LineAction, type NormaliserOptions } from './normaliser.js';
export { ClaudeNormaliser, claudeTurnStart, claudeUserKind, type ClaudeUserKind } from './claude.js';
export { CodexNormaliser, codexCommandLine, codexTurnStart } from './codex.js';
export { createNormaliser } from './create.js';

export {
    CLAUDE_KEPT_ATTACHMENTS,
    classifyClaudeLine,
    classifyCodexLine,
    claudeMessageId,
    codexPayloadType,
    linePrefix,
    type ClaudeLineClass,
    type CodexLineClass
} from './classify.js';

export {
    claudeToolKind,
    codexToolKind,
    filesSubject,
    mcpLabel,
    shellDisplay,
    toolSummary,
    urlHost,
    type SummaryFacts
} from './summary.js';

export { outputPreview, stripAnsi } from './preview.js';

export { claudeQuestions, codexQuestions, shellFacts, testTally, withAnswers } from './facts.js';

export {
    diffFromContent,
    diffFromStrings,
    diffFromStructuredPatch,
    diffFromUnified,
    diffsFromApplyPatch,
    type PatchFileChange
} from './diff.js';

export {
    base64ByteLength,
    decodeBase64Prefix,
    formatImageRef,
    imageRefFromBase64,
    imageRefFromDataUrl,
    imageRefFromPath,
    isAllowedImageType,
    locateImage,
    parseDataUrl,
    parseImageRef,
    sniffImage,
    type ImageInfo,
    type LocatedImage,
    type RefStep
} from './images.js';

export { detailSubject, itemDetail, type DetailPart, type DetailRecord, type DetailSubject, type ItemDetail } from './detail.js';

export { decodeCursor, encodeCursor, fileIdentity, type CursorParts, type StatIdentity } from './cursor.js';

export { plainMarkdownHtml, viewerFor } from './text.js';
