/**
 * The Chat view's parts (CHAT-VIEW.md, phase 2 task T3): an agent's transcript drawn as a
 * conversation, from the normalised items the daemon will send. Not wired to any daemon yet: T5
 * mounts `ChatList` in the session and feeds it `transcript-window` and `transcript-follow`.
 *
 *   `ChatList`       the conversation: grouping, folds, the long-list bound, keeping the place,
 *                    the quiet log and its announcements
 *   `layoutChat`     the grouping rules (§2.3) as a pure function, items to rows
 *   `PromptBubble`, `PeerBubble`, `AgentText`, `ThinkingRow`, `ToolRow`, `DiffBlock`,
 *   `ImageTile`, `FileCard`, `FilesStrip`, `FoldRow`, `NoticeRow`, `WorkingRow`, `PendingCard`
 *                    the parts, each usable alone inside `ChatActionsProvider`
 *   `ChatActions`    what a tap asks of the screen around the chat (viewers, Show all, Terminal)
 *   `model.ts`       a mirror of §2.1's types until T1's `@kelpi/core/transcript` lands
 */

export { ChatActionsProvider, DEFAULT_CHAT_ACTIONS, useChatActions, type ChatActions, type ShowAllPart } from './actions';
export { ChatList, STICK_TO_END_PX, type ChatListProps } from './ChatList';
export { ChatClockProvider, createTickingClock, fixedClock, type ChatClock } from './clock';
export { DIFF_OPEN_LINES, diffView, type DiffRow, type DiffView } from './diff';
export { DiffBlock, type DiffBlockProps } from './DiffBlock';
export { agentWord, formatDuration, imageAlt, type ChatAgent, type ChatFileKind } from './format';
export { BRIEF_TOOL_ROWS, earlierFoldKey, layoutChat, workedFoldKey, type ChangedFile, type ChatLayoutInput, type ChatRow } from './layout';
export { AgentText, CodeBlock, rebuildAgentHtml } from './markdown';
export { BUBBLE_THUMB_MAX_PX, Delta, FileCard, FileTile, ImageTile, THUMB_MAX_PX, type FileCardAction, type FileCardProps, type ImageTileProps } from './media';
export type * from './model';
export { MOUNT_LIMITS, mountRange, pageEarlier, pageLater, type MountLimits, type MountState } from './mount';
export { FilesStrip, FoldRow, NoticeRow, PeerBubble, PendingCard, PromptBubble, ThinkingRow, WorkingRow, type FoldRowProps, type WorkingRowProps } from './parts';
export { CHAT_TEXT_PX, CHAT_TEXT_VAR, chatFont, chatStyle } from './style';
export { OUTPUT_HEAD_LINES, OUTPUT_TAIL_LINES, outputView, summaryParts, toolFact, toolRowLabel, type ToolFact } from './tool-facts';
export { ToolRow, type ToolRowProps } from './ToolRow';
