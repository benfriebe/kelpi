/**
 * New (DESIGN.md §3.7): the sheet, its three kinds, and the rules behind the Agent kind (#454).
 * docs/phone-ui.md has the rules.
 */

export { PHONE_NEW_KEY, readNewMemory, rememberProfile, rememberStart, restoreNewDraft, writeNewDraft, type PhoneNewMemory } from './create-memory';
export {
    agentWorkspaceDraft,
    agentWorktreeDefault,
    chooseAgentGroup,
    chooseAgentRepo,
    defaultAgentKind,
    defaultAgentPlace,
    defaultAgentWhere,
    defaultCreateHost,
    defaultRepoID,
    repoGroupID,
    sortedRepos,
    type PhoneAgentKind,
    type PhoneAgentPlace,
    type PhoneAgentWhere,
    type PhoneCreateIntent,
    type PhoneCreateKind
} from './create-model';
export { FALLBACK_AGENT_NAME, promptSlug, promptWords, uniqueName } from './create-name';
export { PhoneCreateSheet, type PhoneCreateSheetProps } from './PhoneCreateSheet';
export { AGENT_LAUNCH_WATCH_MS, offerPhonePrompt, watchAgentLaunch } from './undelivered';
