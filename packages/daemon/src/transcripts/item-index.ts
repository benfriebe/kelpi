/**
 * Where each item a phone was sent came from (CHAT-VIEW.md §3.2 `transcript-item`).
 *
 * "Show all" names an item by id, and an id says nothing about where in a 500 MB file the item
 * lives. Every item a phone holds was sent by this daemon, in a window or a follow, from a
 * reducer that knew the lines behind it (`sourcesOf`). So whenever items go out, their ids, their
 * source offsets and the little `itemDetail` needs to know about them are kept here, per file
 * identity, and `transcript-item` reads those few lines again instead of searching. An id the
 * index has forgotten (a daemon restart, a long session past the cap) is looked for by paging
 * back from the end, within the same 16 MB budget a window has.
 *
 * Keyed by the file's identity (`<dev>:<inode>:<birth time>`), never by pane: the verb resolves
 * the pane's file first and asks for that identity, so an id from another pane's file, or from
 * the file a pane had before `/clear`, can never answer.
 *
 * Bounded both ways: at most `maxFiles` files (the least recently used goes) and `maxItems` items
 * per file (the least recently recorded goes), each a few hundred bytes, so a few MB at worst. A
 * phone holds a few hundred items at a time; the cap is for a long session paged back far.
 */

import { detailSubject, type ChatItem, type DetailSubject, type TranscriptNormaliser } from '@kelpi/core/transcript';

export interface IndexedItem {
    readonly subject: DetailSubject;
    /** File offsets of the lines that built the item, in file order. */
    readonly sources: readonly number[];
}

/** An item rebuilt from more lines than this keeps its last ones (a reply of hundreds of blocks). */
export const MAX_ITEM_SOURCES = 64;

/** Paths a session named, kept per file (`transcript-file`'s first rule); a session names a few hundred. */
export const MAX_NAMED_PATHS = 20_000;

export class ItemIndex {
    private readonly files = new Map<string, Map<string, IndexedItem>>();
    /**
     * Phone Chat T6: every absolute path the session named in what was read of the file (the
     * reducer's `paths`: a Read, Write or Edit, a Codex file change or image view), so
     * `transcript-file` can tell a file the session named from any other without reading again.
     * Every file reference a phone holds came in an item this index recorded, so the set covers
     * them; one it has forgotten is looked for by paging back, as an item is.
     */
    private readonly named = new Map<string, Set<string>>();

    constructor(
        private readonly maxFiles = 8,
        private readonly maxItems = 10_000
    ) {}

    /** Remembers `items` as `normaliser` built them, for the file with this identity. */
    record(identity: string, normaliser: TranscriptNormaliser, items: readonly ChatItem[]): void {
        if (items.length === 0) return;
        let file = this.files.get(identity);
        if (file === undefined) {
            file = new Map();
            if (this.files.size >= this.maxFiles) {
                const oldest = this.files.keys().next().value;
                if (oldest !== undefined) {
                    this.files.delete(oldest);
                    this.named.delete(oldest);
                }
            }
        } else {
            this.files.delete(identity);
        }
        this.files.set(identity, file);
        this.notePaths(identity, normaliser.paths);
        for (const item of items) {
            const sources = normaliser.sourcesOf(item.id);
            if (sources.length === 0) continue;
            const kept = [...sources].sort((a, b) => a - b).slice(-MAX_ITEM_SOURCES);
            file.delete(item.id);
            file.set(item.id, { subject: detailSubject(item), sources: kept });
        }
        while (file.size > this.maxItems) {
            const oldest = file.keys().next().value;
            if (oldest === undefined) break;
            file.delete(oldest);
        }
    }

    /** Remembers paths the session named in the file with this identity. */
    notePaths(identity: string, paths: Iterable<string>): void {
        let set = this.named.get(identity);
        if (set === undefined) {
            set = new Set();
            this.named.set(identity, set);
        }
        for (const path of paths) {
            if (set.size >= MAX_NAMED_PATHS) break;
            set.add(path);
        }
    }

    /** Did the session in the file with this identity name `path`, in anything read so far? */
    names(identity: string, path: string): boolean {
        return this.named.get(identity)?.has(path) === true;
    }

    get(identity: string, id: string): IndexedItem | undefined {
        return this.files.get(identity)?.get(id);
    }

    /** Files remembered (tests). */
    get size(): number {
        return this.files.size;
    }
}
