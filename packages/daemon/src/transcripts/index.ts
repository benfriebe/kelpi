/**
 * Phase 2 Chat, the daemon side of finding a pane's agent transcript (CHAT-VIEW.md §3.1, §4):
 *
 *   roots.ts     where each agent keeps transcripts, per Kelpi profile
 *   validate.ts  the rules a path meets before it is kept or read
 *   lookup.ts    finding a session's file by its id, cheaply, when no hook said
 *   locator.ts   the owner of `Pane.agentTranscriptPath`: hooks in, lookups, re-checks
 *   threads.ts   a subagent's transcript, by thread id, beside the main one
 *   service.ts   the WS `transcript-*` verbs and the image lookup (phone Chat T4)
 *   follower.ts  one shared reader per followed transcript: watch, poll, catch-up
 *   item-index.ts  where each item sent came from, for `transcript-item`
 *   assets.ts    `GET /transcript-assets/…`, the pictures, behind the asset credential
 *   thumbs.ts    their thumbnails, made with `sips` and cached
 *   file-rules.ts  the files a phone may open from Chat (`transcript-file`, §4 rule 4)
 *   viewers.ts   the viewer panes those files open in, outside every layout (C5)
 *
 * The transcript readers (the WS `transcript-*` verbs) take the file from
 * `TranscriptLocator.resolve`, never from a client.
 */

export { claudeProjectFolder, codexDayFolder, createTranscriptLookup, uuidV7Millis } from './lookup.js';
export type { FoundTranscript, TranscriptLookup, TranscriptLookupRequest } from './lookup.js';
export {
    createTranscriptLocator,
    DEFAULT_RETRY_DELAYS_MS,
    INERT_TRANSCRIPT_LOCATOR,
    NUDGE_RETRY_AFTER_MS,
    REVIVE_AFTER_MS
} from './locator.js';
export type {
    HookTranscript,
    HookTranscriptOutcome,
    PaneTranscript,
    TranscriptLocator,
    TranscriptLocatorOptions,
    TranscriptStore,
    TranscriptTimers
} from './locator.js';
export { CLAUDE_CONFIG_DIR_ENV, CODEX_HOME_ENV, rootFor, transcriptRoots } from './roots.js';
export type { TranscriptRoots, TranscriptRootsInput } from './roots.js';
export {
    checkTranscriptPath,
    FIRST_RECORD_READ_BYTES,
    isInside,
    isTranscriptFileName,
    isTranscriptSessionID,
    MAX_TRANSCRIPT_PATH_LENGTH
} from './validate.js';
export type { TranscriptCheck, TranscriptCheckInput, TranscriptRefusal } from './validate.js';
export { createTranscriptAssetsRoute } from './assets.js';
export type { TranscriptAssetsOptions } from './assets.js';
export { DEFAULT_FOLLOW_TIMING } from './follower.js';
export type { FollowTiming, WatchFile } from './follower.js';
export { ItemIndex } from './item-index.js';
export { createTranscriptService, transcriptFailure } from './service.js';
export type {
    TranscriptChannel,
    TranscriptFollowHandle,
    TranscriptFollowSink,
    TranscriptImage,
    TranscriptService,
    TranscriptServiceOptions
} from './service.js';
export { resolveThread } from './threads.js';
export { checkViewerFile, readViewerFile, secretReason, SECRET_EXTENSIONS, SECRET_FILE_NAMES, SECRET_FOLDERS, SECRET_HOME_FOLDERS } from './file-rules.js';
export type { SecretRules, ViewerFileCheck } from './file-rules.js';
export { createViewerPanes, viewerPaneType } from './viewers.js';
export type { ViewerPane, ViewerPanes, ViewerPanesOptions } from './viewers.js';
export { createThumbnailCache, DEFAULT_THUMBNAIL_CACHE_BYTES } from './thumbs.js';
export type { ThumbnailCache, ThumbnailCacheOptions } from './thumbs.js';
