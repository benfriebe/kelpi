/**
 * The name a new agent's worktree gets from its prompt (DESIGN.md §3.7, prototype Create: "Becomes
 * the branch name and the workspace name").
 *
 * A short slug of the prompt's first meaningful words: lower case, words joined by `-`, filler
 * words left out, camelCase split, at most four words and 32 characters, cut at a word. It is the
 * workspace's name, the worktree's folder and the branch, the same way the desktop's sheet makes
 * the worktree and branch follow the workspace name (`worktreeNameFromWorkspace`), so all three
 * read alike. The person can type over it (the Where chip); a name that is taken on the host gets
 * `-2`, `-3`.
 *
 *   "Add a \"rest days\" field to each paddock and stop grazingDays …"   add-rest-days-field
 *   "Fix the flaky rotation test"                                      fix-flaky-rotation-test
 *   "?"                                                                new-agent
 *
 * The result is a fixed point of the daemon's own sanitizer (`sanitizeGitName`), so the folder and
 * the branch git makes are exactly what the sheet shows.
 */

import { sanitizeGitName } from '../../chrome/worktree';

/** What a prompt with no usable word is called. */
export const FALLBACK_AGENT_NAME = 'new-agent';

/** The most words, and characters, a slug takes. */
export const SLUG_MAX_WORDS = 4;
export const SLUG_MAX_CHARS = 32;

/** Words that carry no meaning in a name ("a", "the", "please", …). */
const FILLER = new Set([
    'a',
    'an',
    'the',
    'to',
    'of',
    'and',
    'or',
    'for',
    'in',
    'on',
    'at',
    'by',
    'with',
    'from',
    'into',
    'onto',
    'that',
    'this',
    'these',
    'those',
    'it',
    'its',
    'is',
    'are',
    'be',
    'so',
    'as',
    'each',
    'every',
    'some',
    'any',
    'please',
    'can',
    'could',
    'would',
    'should',
    'you',
    'we',
    'i',
    'me',
    'my',
    'our',
    'your',
    'then',
    'also',
    'just',
    'there',
    'here',
    'which',
    'what',
    'when',
    'where',
    'how',
    'why',
    'do',
    'does',
    'did'
]);

/** The prompt's words, camelCase split, lower case, letters and digits only. */
export function promptWords(prompt: string): readonly string[] {
    const split = prompt.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2');
    return (split.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word.length > 0);
}

/** The slug for a prompt, before any `-2` for a name that is taken. */
export function promptSlug(prompt: string): string {
    const words = promptWords(prompt).filter((word) => !FILLER.has(word));
    const kept: string[] = [];
    let length = 0;
    for (const word of words) {
        if (kept.length >= SLUG_MAX_WORDS) break;
        const next = length === 0 ? word.length : length + 1 + word.length;
        if (next > SLUG_MAX_CHARS) {
            // One long word still makes a name, cut to fit.
            if (kept.length === 0) kept.push(word.slice(0, SLUG_MAX_CHARS));
            break;
        }
        kept.push(word);
        length = next;
    }
    const slug = sanitizeGitName(kept.join('-'));
    return slug === null || slug.length === 0 ? FALLBACK_AGENT_NAME : slug;
}

/** `name`, or `name-2`, `name-3` …, whichever no workspace in `taken` is called (case ignored). */
export function uniqueName(name: string, taken: Iterable<string>): string {
    const lower = new Set<string>();
    for (const entry of taken) lower.add(entry.toLowerCase());
    if (!lower.has(name.toLowerCase())) return name;
    for (let suffix = 2; ; suffix += 1) {
        const candidate = `${name}-${String(suffix)}`;
        if (!lower.has(candidate.toLowerCase())) return candidate;
    }
}
