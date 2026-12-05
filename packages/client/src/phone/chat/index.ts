/**
 * The Chat view (CHAT-VIEW.md, phase 2): an agent's transcript drawn as a conversation, from the
 * normalised items the daemon sends. T3 built the parts; T5 mounts them in the session.
 *
 *   `PhoneChatView`  the session's Chat place: the feed, the list, the dock's bubbles, the viewer
 *   `ChatTransport`  how a transcript is reached (`transport.ts`): over the wire
 *                    (`ws-transport.ts`, the one file that speaks it) or from memory
 *                    (`fake-transport.ts`, for the tests and the lab)
 *   `useChatFeed`    open, follow, page back, resume, reset (`use-chat-feed.ts`, over `feed.ts`)
 *   `Lightbox`       the image viewer, a level of the phone's stack
 *   the dock's sends `sends.ts`: a message from the composer as a bubble until the transcript has it
 *   `ChatList`       the conversation: grouping, folds, the long-list bound, keeping the place,
 *                    the quiet log and its announcements
 *   `layoutChat`     the grouping rules (§2.3) as a pure function, items to rows
 *   `PromptBubble`, `PeerBubble`, `AgentText`, `ThinkingRow`, `ToolRow`, `DiffBlock`,
 *   `ImageTile`, `FileCard`, `FilesStrip`, `FoldRow`, `DurationLine`, `NoticeRow`, `WorkingRow`,
 *   `PendingCard`
 *                    the parts, each usable alone inside `ChatActionsProvider`
 *   `ChatActions`    what a tap asks of the screen around the chat (viewers, Show all, Terminal)
 *   the model        T1's `@kelpi/core/transcript` types (CHAT-VIEW.md §2.1), re-exported by name
 */

export { ChatActionsProvider, ChatFullPartsProvider, DEFAULT_CHAT_ACTIONS, fullPartKey, useChatActions, useFullPart, type ChatActions, type FullPart, type ShowAllItem, type ShowAllPart } from './actions';
export { ChatList, STICK_TO_END_PX, type ChatListProps } from './ChatList';
export { ChatClockProvider, createTickingClock, fixedClock, type ChatClock } from './clock';
export { DIFF_OPEN_LINES, diffView, type DiffRow, type DiffView } from './diff';
export { DiffBlock, type DiffBlockProps } from './DiffBlock';
export { agentWord, formatDuration, imageAlt, type ChatAgent, type ChatFileKind } from './format';
export { BRIEF_TOOL_ROWS, commandFilesKey, earlierFoldKey, FILES_STRIP_CAP, filesMoreKey, layoutChat, workedFoldKey, type ChangedFile, type ChatLayoutInput, type ChatRow } from './layout';
export { AgentText, CodeBlock, rebuildAgentHtml } from './markdown';
export { BUBBLE_THUMB_MAX_PX, Delta, FileCard, FileTile, ImageTile, THUMB_MAX_PX, type FileCardAction, type FileCardProps, type ImageTileProps } from './media';
export type {
    AgentTextItem,
    ChatCursor,
    ChatDelta,
    ChatItem,
    ChatQuestion,
    ChatWindow,
    Diff,
    FileRef,
    Hunk,
    ImageRef,
    NoticeItem,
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
} from '@kelpi/core/transcript';
export { MOUNT_LIMITS, mountRange, pageEarlier, pageLater, type MountLimits, type MountState } from './mount';
export { DurationLine, FilesStrip, FoldRow, NoticeRow, PeerBubble, PendingCard, PromptBubble, ThinkingRow, WorkingRow, type FoldRowProps, type WorkingRowProps } from './parts';
export { CHAT_TEXT_PX, CHAT_TEXT_VAR, chatFont, chatStyle } from './style';
export { OUTPUT_HEAD_LINES, OUTPUT_TAIL_LINES, outputView, summaryParts, toolFact, toolRowLabel, type ToolFact } from './tool-facts';
export { ToolRow, type ToolRowProps } from './ToolRow';
export { EMPTY_FEED, feedAppended, feedFailed, feedGone, feedPaged, feedWindow, imageTurn, lastReply, pendingCall, turnImages, type ChatFeed, type ChatFeedStatus, type LightboxImage } from './feed';
export { Lightbox, browserLightboxDevice, type LightboxDevice, type LightboxProps } from './Lightbox';
export { PhoneChatView, type PhoneChatViewProps } from './PhoneChatView';
export { SEND_MATCH_MS, beginChatSend, chatSends, noteChatPrompts, reconcileSends, settleChatSend, useChatSends, type ChatSend } from './sends';
export {
    ChatTransportError,
    MAIN_THREAD,
    chatErrorCode,
    type ChatAppended,
    type ChatFollow,
    type ChatFollowEvents,
    type ChatFollowRequest,
    type ChatItemPart,
    type ChatItemRequest,
    type ChatResetReason,
    type ChatThread,
    type ChatTransport,
    type ChatTransportErrorCode,
    type ChatWindowRequest
} from './transport';
export { CHAT_FEED_CACHE_SIZE, cachedChatFeed, useChatFeed, type ChatFeedHandle, type UseChatFeedOptions } from './use-chat-feed';
export { chatTransportFor, createWsChatTransport } from './ws-transport';
