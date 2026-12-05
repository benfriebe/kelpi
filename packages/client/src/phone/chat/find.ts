/**
 * Find in Chat (CHAT-VIEW.md §5.1: "in Chat those three act on the chat (Find searches the loaded
 * items …)", task T8), as pure functions, so the rules are tested without a DOM.
 *
 * What is searched is what the phone holds and can show: your prompts, the agent's text, thinking
 * that has words, every tool's folded line, its command, its loaded output (the 12 head and 4 tail
 * lines a window carries, or all of it once "Show all" fetched it; not a file row's, which opens
 * the file instead of showing them), the lines of a loaded diff, the
 * notices with their folded detail, other agents' messages, and the names of the files a turn
 * changed (its "Files changed" strip, the ones behind "+N more" and behind the commands chip too).
 * Nothing is fetched to search: the Find bar offers "Search earlier" to page back when the loaded
 * part has no more.
 *
 * Matches are counted per occurrence, case-insensitively, in file order (the order the chat draws
 * items), and each knows the item, the part of it that holds the occurrence, and which occurrence
 * of that item it is. The part says what the list must open to show it (`revealFor`): a fold over
 * the step, the row itself for its output or diff, a thinking row, a notice's detail.
 *
 * The agent's text is searched as the reader sees it (its rendered HTML as text), not as its
 * markdown source, so `**grazing**` is found by "grazing" and a query never matches the `**`.
 */

import type { ChatItem } from '@kelpi/core/transcript';

import type { FullPart } from './actions';
import { fullPartKey } from './actions';
import { baseName, folderOf } from './format';
import { FILES_STRIP_CAP } from './layout';
import { shownPromptText } from './sends';
import { toolOpens } from './tool-facts';

/**
 * Where in an item an occurrence is, which says what has to be opened to see it. A turn's end has
 * three: the edited files its strip shows (`files`), the ones behind "+N more" (`files-more`), and
 * the ones only commands changed, behind their chip (`command-files`).
 */
export type ChatFindPart =
    | 'prompt'
    | 'text'
    | 'thinking'
    | 'summary'
    | 'command'
    | 'output'
    | 'diff'
    | 'notice'
    | 'detail'
    | 'peer'
    | 'files'
    | 'files-more'
    | 'command-files';

export interface ChatFindMatch {
    readonly item: string;
    readonly part: ChatFindPart;
    /** Which occurrence of the query this is within its item, in the item's own order. */
    readonly occurrence: number;
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Rendered HTML to the text a reader sees: tags gone, block ends as line breaks, entities decoded. */
export function htmlText(html: string): string {
    return html
        .replace(/<(?:br|\/p|\/li|\/h[1-6]|\/pre|\/tr|\/blockquote)\b[^>]*>/gi, '\n')
        .replace(/<[^>]*>/g, '')
        .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
            if (name.startsWith('#x') || name.startsWith('#X')) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
            if (name.startsWith('#')) return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
            return ENTITIES[name.toLowerCase()] ?? whole;
        });
}

/** The texts of an item that Find reads, part by part, in the order the item draws them. */
export function searchableParts(item: ChatItem, fullParts?: ReadonlyMap<string, FullPart>): readonly { readonly part: ChatFindPart; readonly text: string }[] {
    switch (item.kind) {
        case 'prompt':
            return [{ part: 'prompt', text: shownPromptText(item) }];
        case 'agent-text': {
            const full = fullParts?.get(fullPartKey(item.id, 'text'));
            return [{ part: 'text', text: full?.state === 'text' ? full.text : htmlText(item.html) }];
        }
        case 'thinking':
            return item.text === null ? [] : [{ part: 'thinking', text: item.text }];
        case 'tool': {
            const parts: { part: ChatFindPart; text: string }[] = [{ part: 'summary', text: item.summary }];
            // A file row opens its file, not its command or a preview under it: only its line shows.
            if (toolOpens(item) === 'file') return parts;
            if (item.command !== undefined && item.command !== '') parts.push({ part: 'command', text: item.command });
            const full = fullParts?.get(fullPartKey(item.id, 'output'));
            if (full?.state === 'text') parts.push({ part: 'output', text: full.text });
            else if (item.output !== undefined) parts.push({ part: 'output', text: [item.output.head, item.output.tail ?? ''].filter((text) => text !== '').join('\n') });
            if (item.diff !== undefined) {
                const lines = item.diff.hunks.flatMap((hunk) => hunk.lines.map((line) => line.slice(1)));
                if (lines.length > 0) parts.push({ part: 'diff', text: lines.join('\n') });
            }
            return parts;
        }
        case 'notice':
            return item.detail === undefined ? [{ part: 'notice', text: item.text }] : [{ part: 'notice', text: item.text }, { part: 'detail', text: item.detail }];
        case 'peer':
            return [{ part: 'peer', text: `${item.from}\n${item.text}` }];
        case 'turn-end': {
            // The "Files changed" strip as it draws them: edited names, then those past the cap,
            // then each command-changed file's name and folder. A file's count is not searched.
            const parts: { part: ChatFindPart; text: string }[] = [];
            const names = item.filesChanged.map((file) => baseName(file.display));
            if (names.length > 0) parts.push({ part: 'files', text: names.slice(0, FILES_STRIP_CAP).join('\n') });
            if (names.length > FILES_STRIP_CAP) parts.push({ part: 'files-more', text: names.slice(FILES_STRIP_CAP).join('\n') });
            const commands = (item.commandFiles ?? []).map((file) => `${baseName(file.display)} ${folderOf(file.display)}`.trim());
            if (commands.length > 0) parts.push({ part: 'command-files', text: commands.join('\n') });
            return parts;
        }
    }
}

/** How many times `needle` (already lower-cased, not empty) occurs in `text` (lower-cased). */
function occurrences(text: string, needle: string): number {
    let count = 0;
    let at = text.indexOf(needle);
    while (at !== -1) {
        count += 1;
        at = text.indexOf(needle, at + needle.length);
    }
    return count;
}

/**
 * Each item's searchable parts, lower-cased, kept per item object (T8's performance pass): an item
 * is replaced, never changed, when it updates, so the object is the version, and a query typed
 * a key at a time over 5,200 items reads each item's text once instead of on every key. An item
 * whose rest "Show all" fetched is read afresh, since that changes what it holds.
 */
const LOWERED = new WeakMap<ChatItem, readonly { readonly part: ChatFindPart; readonly text: string }[]>();

function loweredParts(item: ChatItem, fullParts: ReadonlyMap<string, FullPart> | undefined): readonly { readonly part: ChatFindPart; readonly text: string }[] {
    const fetched = fullParts !== undefined && (fullParts.has(fullPartKey(item.id, 'output')) || fullParts.has(fullPartKey(item.id, 'text')));
    const held = fetched ? undefined : LOWERED.get(item);
    if (held !== undefined) return held;
    const parts = searchableParts(item, fullParts).map(({ part, text }) => ({ part, text: text.toLowerCase() }));
    if (!fetched) LOWERED.set(item, parts);
    return parts;
}

/** Every occurrence of `query` in the loaded items, in file order. An empty query finds nothing. */
export function findInChat(items: readonly ChatItem[], query: string, fullParts?: ReadonlyMap<string, FullPart>): ChatFindMatch[] {
    const needle = query.trim().toLowerCase();
    if (needle === '') return [];
    const matches: ChatFindMatch[] = [];
    for (const item of items) {
        let occurrence = 0;
        for (const { part, text } of loweredParts(item, fullParts)) {
            const count = occurrences(text, needle);
            for (let at = 0; at < count; at += 1) matches.push({ item: item.id, part, occurrence: occurrence++ });
        }
    }
    return matches;
}

/** The match `direction` steps from `current`, wrapping around the ends. */
export function stepFind(current: number, count: number, direction: 1 | -1): number {
    if (count === 0) return 0;
    return (((current + direction) % count) + count) % count;
}

/** "3 of 17", "No matches", or nothing before a query. */
export function findCount(query: string, current: number, count: number): string {
    if (query.trim() === '') return '';
    if (count === 0) return 'No matches';
    return `${String(current + 1)} of ${String(count)}`;
}

/**
 * What a row must have open for a match in `part` to be on screen: the row itself (`open`, its
 * output, its diff, a thinking row's words), a notice's folded detail (`detail`), or a part of a
 * turn's "Files changed": "+N more" (`files-more`) or the commands chip's list (`command-files`).
 * A prompt, the agent's text, a summary, a peer's message or a shown file chip are as they are.
 */
export function revealFor(part: ChatFindPart): 'none' | 'open' | 'detail' | 'files-more' | 'command-files' {
    switch (part) {
        case 'command':
        case 'output':
        case 'diff':
        case 'thinking':
            return 'open';
        case 'detail':
            return 'detail';
        case 'files-more':
        case 'command-files':
            return part;
        default:
            return 'none';
    }
}
