/**
 * The phone's fuzzy match: how well one query word matches one piece of text, and which letters
 * of the text it matched (for the marks in a result row).
 *
 * A thumb types a few letters of a name, often not from its start ("graz" for "api: grazing
 * days", "gd" for the same), and the list has to put the obvious answer first. So a match is
 * graded by HOW it matched, from best to worst:
 *
 *   exact        the whole text                                             1000
 *   prefix       the start of the text                                       900
 *   word start   the start of a word in the text ("graz" in "api: grazing")  800
 *   substring    anywhere, a little worse the further in it starts            600 to 500
 *   subsequence  the letters in order with gaps ("gd" in "grazing days"),    400 to 100
 *                better when they land on word starts and run together
 *
 * Case never matters. A word start is the first letter, a letter after a non-alphanumeric
 * character, or an upper-case letter after a lower-case one (`grazingDays` has two words), so
 * branch names, camelCase titles and `api: grazing days` all split the way a person reads them.
 *
 * A query of several words (`api days`) is matched word by word by `matchQuery`: every word has to
 * match one of the candidate's fields, and the score is the average of each word's best.
 */

/** A half-open range of matched characters, `[start, end)`. */
export type MatchRange = readonly [number, number];

export interface FuzzyMatch {
    readonly score: number;
    readonly ranges: readonly MatchRange[];
}

export const SCORE_EXACT = 1000;
export const SCORE_PREFIX = 900;
export const SCORE_WORD_START = 800;
export const SCORE_SUBSTRING = 600;
export const SCORE_SUBSEQUENCE = 400;

function isAlphanumeric(char: string): boolean {
    return /[\p{L}\p{N}]/u.test(char);
}

/** Does a word start at `index` of `text`? */
export function isWordStart(text: string, index: number): boolean {
    if (index === 0) return true;
    const previous = text.charAt(index - 1);
    const current = text.charAt(index);
    if (!isAlphanumeric(previous)) return isAlphanumeric(current);
    // camelCase: a capital after a small letter starts a word.
    return previous !== previous.toUpperCase() && current !== current.toLowerCase() && current === current.toUpperCase();
}

/** Merge touching ranges, so a run of matched letters is one mark. */
function joined(indices: readonly number[]): MatchRange[] {
    const ranges: [number, number][] = [];
    for (const index of indices) {
        const last = ranges[ranges.length - 1];
        if (last !== undefined && last[1] === index) last[1] = index + 1;
        else ranges.push([index, index + 1]);
    }
    return ranges;
}

/**
 * The letters of `needle` in order in `haystack` (both already lower case), preferring word
 * starts: each letter is taken at the next word start that has it when one comes before the next
 * plain occurrence would leave the rest unmatchable, else at its next occurrence. Null when the
 * letters are not all there, in order.
 */
function subsequence(needle: string, haystack: string, original: string): number[] | null {
    const picked: number[] = [];
    let from = 0;
    for (let at = 0; at < needle.length; at += 1) {
        const char = needle.charAt(at);
        const plain = haystack.indexOf(char, from);
        if (plain < 0) return null;
        let chosen = plain;
        // A later word start with the same letter reads better ("gd" in "grazing days" takes the
        // d of "days", not the one inside a word), as long as the rest still fits after it.
        if (!isWordStart(original, plain)) {
            for (let probe = haystack.indexOf(char, plain + 1); probe >= 0; probe = haystack.indexOf(char, probe + 1)) {
                if (!isWordStart(original, probe)) continue;
                if (fits(needle.slice(at + 1), haystack, probe + 1)) chosen = probe;
                break;
            }
        }
        picked.push(chosen);
        from = chosen + 1;
    }
    return picked;
}

function fits(rest: string, haystack: string, from: number): boolean {
    let at = from;
    for (const char of rest) {
        const found = haystack.indexOf(char, at);
        if (found < 0) return false;
        at = found + 1;
    }
    return true;
}

/**
 * `text` in lower case, one code unit for one: a character whose lower case is longer (`İ` is
 * `i̇`) keeps its own, so every index into the result is an index into `text`, which is what the
 * row's marks are drawn by.
 */
export function alignedLowerCase(text: string): string {
    let out = '';
    for (let at = 0; at < text.length; at += 1) {
        const char = text.charAt(at);
        const lower = char.toLowerCase();
        out += lower.length === 1 ? lower : char;
    }
    return out;
}

/** How one query word matches `text`, or null when it does not. */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
    const needle = query.trim().toLowerCase();
    if (needle.length === 0 || text.length === 0) return null;
    const haystack = alignedLowerCase(text);
    if (haystack === needle) return { score: SCORE_EXACT, ranges: [[0, text.length]] };
    if (haystack.startsWith(needle)) {
        // A prefix that covers more of the text is the better one ("dev" beats "dev server").
        const cover = needle.length / haystack.length;
        return { score: SCORE_PREFIX + Math.round(cover * 50), ranges: [[0, needle.length]] };
    }
    // The first occurrence at a word start, else the first occurrence at all.
    let first = -1;
    for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) {
        if (first < 0) first = at;
        if (isWordStart(text, at)) {
            return { score: SCORE_WORD_START - Math.min(50, at), ranges: [[at, at + needle.length]] };
        }
    }
    if (first >= 0) return { score: SCORE_SUBSTRING - Math.min(100, first), ranges: [[first, first + needle.length]] };
    if (needle.length < 2) return null;
    const picked = subsequence(needle, haystack, text);
    if (picked === null) return null;
    // Graded by how tight and how word-aligned the letters are.
    const span = (picked[picked.length - 1] ?? 0) - (picked[0] ?? 0) + 1;
    const tightness = needle.length / span;
    const aligned = picked.filter((index) => isWordStart(text, index)).length / picked.length;
    const score = 100 + Math.round(150 * tightness + 150 * aligned);
    return { score: Math.min(SCORE_SUBSEQUENCE, score), ranges: joined(picked) };
}

/** One searchable field of a candidate: an id the row's parts refer to, its text, its weight. */
export interface SearchField {
    readonly id: string;
    readonly text: string;
    /** 1 for the name the row is titled by, less for a branch, a group, a host. */
    readonly weight: number;
}

export interface QueryMatch {
    readonly score: number;
    /** The matched letters, per field id, for the marks wherever the row shows that field. */
    readonly ranges: ReadonlyMap<string, readonly MatchRange[]>;
    /** The field the best-scoring word matched. */
    readonly bestField: string;
}

/** The query's words: whitespace splits, case and repeats do not matter. */
export function queryWords(query: string): readonly string[] {
    const seen = new Set<string>();
    for (const word of query.trim().toLowerCase().split(/\s+/)) if (word.length > 0) seen.add(word);
    return [...seen];
}

/**
 * Match every word of the query against a candidate's fields. Every word must match some field;
 * the score is the mean of each word's best weighted score, so "api days" ranks "api: grazing
 * days" by both words, and a word that matches nothing rules the candidate out.
 */
export function matchQuery(words: readonly string[], fields: readonly SearchField[]): QueryMatch | null {
    if (words.length === 0) return null;
    let total = 0;
    let best: { readonly field: string; readonly score: number } | null = null;
    const ranges = new Map<string, MatchRange[]>();
    for (const word of words) {
        let wordBest: { readonly field: SearchField; readonly match: FuzzyMatch; readonly score: number } | null = null;
        for (const field of fields) {
            const match = fuzzyMatch(word, field.text);
            if (match === null) continue;
            const score = match.score * field.weight;
            if (wordBest === null || score > wordBest.score) wordBest = { field, match, score };
        }
        if (wordBest === null) return null;
        total += wordBest.score;
        if (best === null || wordBest.score > best.score) best = { field: wordBest.field.id, score: wordBest.score };
        const list = ranges.get(wordBest.field.id) ?? [];
        list.push(...wordBest.match.ranges);
        ranges.set(wordBest.field.id, list);
    }
    if (best === null) return null;
    const merged = new Map<string, readonly MatchRange[]>();
    for (const [id, list] of ranges) merged.set(id, normalized(list));
    return { score: total / words.length, ranges: merged, bestField: best.field };
}

/** Sorted, overlaps merged. */
export function normalized(ranges: readonly MatchRange[]): readonly MatchRange[] {
    const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
    const out: [number, number][] = [];
    for (const [start, end] of sorted) {
        const last = out[out.length - 1];
        if (last !== undefined && start <= last[1]) last[1] = Math.max(last[1], end);
        else out.push([start, end]);
    }
    return out;
}
