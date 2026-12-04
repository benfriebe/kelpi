/**
 * Phase 2 Chat, the daemon side of finding a pane's agent transcript (CHAT-VIEW.md §3.1, §4):
 *
 *   roots.ts     where each agent keeps transcripts, per Kelpi profile
 *   validate.ts  the rules a path meets before it is kept or read
 *   lookup.ts    finding a session's file by its id, cheaply, when no hook said
 *   locator.ts   the owner of `Pane.agentTranscriptPath`: hooks in, lookups, re-checks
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
