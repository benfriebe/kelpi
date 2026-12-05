/**
 * What the composer remembers on this phone, per pane: the draft, a message that was on its way
 * when the page went away, how the last send ended if nobody has been told, and the last twenty
 * messages sent.
 *
 * DESIGN.md 3.4: "A draft is kept per pane across reloads and app kills". iOS kills a Home Screen
 * app in the background without warning, so the draft is written on every change rather than on
 * blur or `pagehide`, and a send writes the text down as `sending` BEFORE it leaves the field: a
 * page that dies mid-send comes back with the text in the field and a note to check the pane,
 * instead of with nothing (research/agent-clients.md 3.4 item 8, "never lose a message").
 *
 * Keyed by host key and pane id (`origin/<pane>`, `phone:<id>/<pane>`), because a pane id is only
 * unique on its own host and the composer serves every host the phone can reach.
 *
 * Phase 2 (CHAT-VIEW.md §5.5, task T9): the record also holds the draft's attachments, photos and
 * files, each with its path on the host once uploaded (a photo with a small thumbnail too), so
 * leaving the session or reloading the page keeps the chips. A send that carries them writes them
 * down with its text, and a send that fails puts them back with it. The bytes themselves are not
 * here (`attach/photo-cache.ts`).
 *
 * One `localStorage` entry holds every pane's record, capped at `MAX_PANES` by last use, so the
 * drafts of panes closed long ago cannot grow without bound. Storage can be missing or full
 * (private browsing, quota): every read and write is guarded, and the records live in memory as
 * well, so the composer keeps working for the life of the page and only persistence is lost.
 */

import { HISTORY_LIMIT, pushSent } from './composer-history';

export const COMPOSER_STORAGE_KEY = 'kelpi.phone.composer';
/** Panes remembered before the least recently used is forgotten. */
export const MAX_PANES = 100;

export interface ComposerStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

/** What the composer has to tell the person about a send that ended badly. */
export interface PaneNotice {
    readonly text: string;
    /** The text is in the pane's input, unsent: offer Enter rather than the text again. */
    readonly pressEnter: boolean;
}

/**
 * A photo or a file attached to a draft, as the draft remembers it (`attach/attachments.ts` holds
 * the live chip). `path` is where the host wrote it (`paste-image` with `type: false` for a photo,
 * `upload-file` for a file), null until then.
 */
export interface StoredAttachment {
    readonly id: string;
    /**
     * `photo`: prepared on the phone (upright, scaled, no metadata) and uploaded as a JPEG; drawn
     * as a thumbnail. `file`: uploaded unchanged; drawn as a file chip. A record from before files
     * has no kind and is a photo.
     */
    readonly kind: 'photo' | 'file';
    /** The name the file was picked or shared with ("Photo" for one without). */
    readonly name: string;
    /** The type the phone said for a file (for its chip and the host); `image/jpeg` for a photo; may be ''. */
    readonly mime: string;
    readonly path: string | null;
    readonly width: number;
    readonly height: number;
    readonly bytes: number;
    /** A small JPEG as a data URL (at most `MAX_THUMB_CHARS`), or empty. */
    readonly thumb: string;
}

/** Attachments a draft may hold, photos and files together, and the largest thumbnail kept for one. */
export const MAX_ATTACHMENTS = 10;
export const MAX_THUMB_CHARS = 20_000;

export interface PaneMemory {
    /** What is in the field, as the person left it. */
    readonly draft: string;
    /** The photos and files attached to the draft, in the order they were added. */
    readonly attachments: readonly StoredAttachment[];
    /**
     * Text handed to the host whose answer has not come back. Normally cleared within a round
     * trip; still set on load means the page died mid-send, and the text may or may not have
     * reached the pane.
     */
    readonly sending: string | null;
    /** The attachments that went with `sending`: they come back with its text when the send fails. */
    readonly sendingAttachments: readonly StoredAttachment[];
    /**
     * How the last send ended, when it ended badly and nobody has been told yet. The composer
     * that sent it may be gone (the person moved to another pane), so the next one to mount for
     * this pane shows it: a failed send's text never comes back without its reason.
     */
    readonly notice: PaneNotice | null;
    /** Messages sent to this pane, oldest first, at most `HISTORY_LIMIT`. */
    readonly sent: readonly string[];
    /** Last change, epoch ms, for the least-recently-used cap. */
    readonly at: number;
}

const EMPTY: PaneMemory = { draft: '', attachments: [], sending: null, sendingAttachments: [], notice: null, sent: [], at: 0 };

/** The record key for one pane on one host. */
export function composerKey(hostKey: string, paneID: string): string {
    return `${hostKey}/${paneID}`;
}

function defaultStorage(): ComposerStorage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        // Safari throws on touching `localStorage` with storage blocked.
        return null;
    }
}

function parseNotice(value: unknown): PaneNotice | null {
    if (value === null || typeof value !== 'object') return null;
    const raw = value as Record<string, unknown>;
    return typeof raw['text'] === 'string' ? { text: raw['text'], pressEnter: raw['pressEnter'] === true } : null;
}

function parseAttachment(value: unknown): StoredAttachment | null {
    if (value === null || typeof value !== 'object') return null;
    const raw = value as Record<string, unknown>;
    const id = raw['id'];
    if (typeof id !== 'string' || id === '') return null;
    const number = (field: unknown): number => (typeof field === 'number' && Number.isFinite(field) && field >= 0 ? field : 0);
    const thumb = typeof raw['thumb'] === 'string' && raw['thumb'].startsWith('data:image/') && raw['thumb'].length <= MAX_THUMB_CHARS ? raw['thumb'] : '';
    const kind = raw['kind'] === 'file' ? 'file' : 'photo';
    return {
        id,
        kind,
        name: typeof raw['name'] === 'string' ? raw['name'] : kind === 'file' ? 'File' : 'Photo',
        mime: typeof raw['mime'] === 'string' && raw['mime'].length <= 255 ? raw['mime'] : kind === 'photo' ? 'image/jpeg' : '',
        path: typeof raw['path'] === 'string' && raw['path'] !== '' ? raw['path'] : null,
        width: number(raw['width']),
        height: number(raw['height']),
        bytes: number(raw['bytes']),
        thumb
    };
}

function parseAttachments(value: unknown): readonly StoredAttachment[] {
    if (!Array.isArray(value)) return [];
    return value.map(parseAttachment).filter((entry): entry is StoredAttachment => entry !== null).slice(0, MAX_ATTACHMENTS);
}

function parseRecord(value: unknown): PaneMemory | null {
    if (value === null || typeof value !== 'object') return null;
    const raw = value as Record<string, unknown>;
    const draft = typeof raw['draft'] === 'string' ? raw['draft'] : '';
    const sending = typeof raw['sending'] === 'string' ? raw['sending'] : null;
    const notice = parseNotice(raw['notice']);
    const sent = Array.isArray(raw['sent']) ? raw['sent'].filter((entry): entry is string => typeof entry === 'string').slice(-HISTORY_LIMIT) : [];
    const at = typeof raw['at'] === 'number' && Number.isFinite(raw['at']) ? raw['at'] : 0;
    return { draft, attachments: parseAttachments(raw['attachments']), sending, sendingAttachments: parseAttachments(raw['sendingAttachments']), notice, sent, at };
}

function isEmpty(memory: PaneMemory): boolean {
    return (
        memory.draft === '' &&
        memory.attachments.length === 0 &&
        memory.sending === null &&
        memory.sendingAttachments.length === 0 &&
        memory.notice === null &&
        memory.sent.length === 0
    );
}

export interface ComposerMemory {
    get(key: string): PaneMemory;
    setDraft(key: string, draft: string): void;
    /** The draft's attachments as they stand (`attach/attachments.ts` writes on every change). */
    setAttachments(key: string, attachments: readonly StoredAttachment[]): void;
    /**
     * The text leaves the field for the host: written down as `sending`, with the attachments that go
     * with it, and the draft and its attachments emptied.
     */
    beginSend(key: string, text: string, attachments?: readonly StoredAttachment[]): void;
    /**
     * The text reached the pane: `sending` cleared, the text added to the history. A notice is
     * kept when it reached the pane's input but its Enter did not go through.
     */
    sendSucceeded(key: string, text: string, notice?: PaneNotice | null): void;
    /**
     * The host did not take it: `sending` cleared, the draft set to what goes back in the field,
     * and the attachments that went with it back in front of any attached since.
     */
    sendFailed(key: string, draft: string, notice?: PaneNotice | null): void;
    /** The pane's pending notice, removed: whoever takes it is the one who shows it. */
    takeNotice(key: string): PaneNotice | null;
}

/**
 * The memory over a storage. `storage` defaults to `localStorage`; pass `null` for memory only.
 * `now` is a seam for the least-recently-used order in tests.
 *
 * Storage is read again before every read and write, so two tabs (or a Home Screen app and a
 * Safari tab) composing to different panes do not write back each other's stale copies. Only
 * after a write has failed (storage full) does the in-memory copy lead, because it then holds
 * text that storage does not.
 */
export function createComposerMemory(options: { storage?: ComposerStorage | null; now?: () => number } = {}): ComposerMemory {
    const storage = options.storage === undefined ? defaultStorage() : options.storage;
    const now = options.now ?? Date.now;
    let records = new Map<string, PaneMemory>();
    let unsaved = false;

    const load = (): Map<string, PaneMemory> => {
        if (storage === null || unsaved) return records;
        try {
            const raw = storage.getItem(COMPOSER_STORAGE_KEY);
            const parsed = raw === null ? null : (JSON.parse(raw) as unknown);
            const fresh = new Map<string, PaneMemory>();
            if (parsed !== null && typeof parsed === 'object') {
                for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
                    const record = parseRecord(value);
                    if (record !== null) fresh.set(key, record);
                }
            }
            records = fresh;
        } catch {
            // Unreadable or corrupt: keep what this page has rather than refuse to compose.
        }
        return records;
    };

    const save = (all: Map<string, PaneMemory>): void => {
        if (all.size > MAX_PANES) {
            const oldest = [...all.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, all.size - MAX_PANES);
            for (const [key] of oldest) all.delete(key);
        }
        try {
            storage?.setItem(COMPOSER_STORAGE_KEY, JSON.stringify(Object.fromEntries(all)));
            unsaved = false;
        } catch {
            // Full or blocked: the in-memory copy still serves this page, and now leads.
            unsaved = true;
        }
    };

    const update = (key: string, change: (memory: PaneMemory) => Omit<PaneMemory, 'at'>): void => {
        const all = load();
        const next = { ...change(all.get(key) ?? EMPTY), at: now() };
        if (isEmpty(next)) all.delete(key);
        else all.set(key, next);
        save(all);
    };

    return {
        get: (key) => load().get(key) ?? EMPTY,
        setDraft: (key, draft) => {
            if ((load().get(key) ?? EMPTY).draft === draft) return;
            update(key, (memory) => ({ ...memory, draft }));
        },
        setAttachments: (key, attachments) => {
            const current = (load().get(key) ?? EMPTY).attachments;
            if (JSON.stringify(current) === JSON.stringify(attachments)) return;
            update(key, (memory) => ({ ...memory, attachments: attachments.slice(0, MAX_ATTACHMENTS) }));
        },
        beginSend: (key, text, attachments = []) =>
            update(key, (memory) => ({ ...memory, draft: '', attachments: [], sending: text, sendingAttachments: attachments, notice: null })),
        sendSucceeded: (key, text, notice = null) => update(key, (memory) => ({ ...memory, sending: null, sendingAttachments: [], notice, sent: pushSent(memory.sent, text) })),
        sendFailed: (key, draft, notice = null) =>
            update(key, (memory) => ({
                ...memory,
                sending: null,
                draft,
                attachments: [...memory.sendingAttachments, ...memory.attachments.filter((entry) => !memory.sendingAttachments.some((sent) => sent.id === entry.id))].slice(0, MAX_ATTACHMENTS),
                sendingAttachments: [],
                notice
            })),
        takeNotice: (key) => {
            const notice = (load().get(key) ?? EMPTY).notice;
            if (notice !== null) update(key, (memory) => ({ ...memory, notice: null }));
            return notice;
        }
    };
}

let shared: ComposerMemory | null = null;

/** The page's one memory over `localStorage`, shared by every composer on the page. */
export function sharedComposerMemory(): ComposerMemory {
    shared ??= createComposerMemory();
    return shared;
}

/** Test seam: forget the shared memory so the next use reads storage afresh. */
export function resetSharedComposerMemory(): void {
    shared = null;
}

/**
 * Put text back in a field that may have gained new text since it was emptied: the returned text
 * goes first, then whatever the person typed meanwhile, so neither is lost.
 */
export function restoreInto(current: string, returned: string): string {
    if (current.trim() === '') return returned;
    if (returned.trim() === '') return current;
    return `${returned}\n\n${current}`;
}
