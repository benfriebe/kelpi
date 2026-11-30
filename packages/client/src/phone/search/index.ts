/**
 * Search (DESIGN.md §3.6): the sheet, what it lists and how it ranks, the phone's curated actions
 * and the recent places it remembers. docs/phone-ui.md has the rules.
 */

export { phoneSearchActions, newAgentInAction, type PhoneSearchAction, type PhoneSearchActionContext, type PhoneSearchActionID } from './actions';
export { fuzzyMatch, matchQuery, queryWords, type FuzzyMatch, type MatchRange, type QueryMatch, type SearchField } from './fuzzy';
export { useKeyboardInset, useSafeAreaBottomPx } from './keyboard-room';
export { PhoneSearchSheet, type PhoneSearchPlace, type PhoneSearchSheetProps } from './PhoneSearchSheet';
export {
    PHONE_RECENT_KEY,
    PHONE_RECENT_MAX,
    readRecentPlaces,
    rememberRecentPlace,
    useRememberRecentPlace,
    withRecentPlace,
    type PhoneRecentPlace,
    type PhoneRecentVisit
} from './recents';
export {
    SECTION_LIMITS,
    phoneSearch,
    searchHosts,
    workspaceBranch,
    type PhoneSearchHost,
    type PhoneSearchInput,
    type PhoneSearchItem,
    type PhoneSearchResults,
    type PhoneSearchSection,
    type PhoneSearchTarget
} from './search-model';
