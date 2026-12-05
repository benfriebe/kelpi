/**
 * The preview↔host bridge: what runs *inside* a content pane's iframe, and how the host reads
 * what it says (content-panes.md §3.10, §3.11, §3.15, port notes 3–5).
 *
 * The rendered document is untrusted: markdown passes raw HTML through (users rely on inline
 * HTML in notes), so it is displayed in an iframe sandboxed to **`allow-scripts` only**. That
 * combination gives the document an opaque origin — it can run the copy-button script but it
 * cannot reach `window.parent`'s DOM, cookies or storage. `allow-scripts` together with
 * `allow-same-origin` would let a note script the app shell, so the two are never both set.
 *
 * Because the frame is cross-origin, everything the host needs travels as `postMessage`:
 *
 *   frame → host   `ready` (document parsed), `scroll` (position tracking), `copy` (a code
 *                  block's raw text), `link` (a click the host must open externally, or a
 *                  local image it opens in an image pane), `open-image` (a click on a local
 *                  image, content-panes.md §12),
 *                  `focus` (a press inside the pane), `toggle-edit` (⌘E inside the preview),
 *                  `key` (any OTHER chord the app claims — see below)
 *   host  → frame  `scroll-to` (restore a saved position), `chords` (which chords to relay)
 *
 * **The chord relay (H9)** is the general form of the ⌘E hop. `NexCommands.swift:142-155` is an
 * `NSEvent.addLocalMonitorForEvents(matching: .keyDown)`, which fires for whatever holds first
 * responder — inside a `WKWebView` included — so in the shipped app every binding works with a
 * preview focused, and a chord the map does NOT claim falls straight through to the document
 * (⌘C still copies the selection). A cross-origin iframe gives the host no such monitor: its
 * keydowns never reach `window`, so forwarding two hard-coded chords left ⌘W, ⌘D, ⌘[, ⌘],
 * ⇧⌘Space, the font-size trio and zoom dead in a markdown or diff pane. The host therefore
 * tells the frame WHICH chords the app claims (`chords`), and the frame relays exactly those
 * and preventDefaults exactly those — the two halves of what the Swift monitor does by
 * returning `nil` or the event.
 *
 * **N14 hardened two of that relay's edges**, because ⌘W is the one claimed chord whose escape
 * is destructive (the native menu's answer to it used to be "close the window"):
 *
 *   - the claimed set is **seeded into the script** as well as messaged, so a document that has
 *     just been re-injected (a watcher write, a theme swap, a font change) relays from its first
 *     keystroke instead of from its first answered `ready`;
 *   - the listener is **capture-phase on `window`**, so a script inside the rendered note — the
 *     markdown pipeline passes raw HTML through — cannot `stopPropagation()` a chord back off
 *     the relay and hand it to the menu.
 *
 * The `copy` hop replaces the Swift app's `copyCodeBlock` webkit message handler; the host
 * writes the text with `navigator.clipboard.writeText`. The button's own 1.5 s `copied` window
 * and `aria-label` swap stay inside the frame, exactly as §3.10 specifies.
 *
 * The document has its own CSP permitting only the hash of our injected bridge script.
 * Raw HTML may render, but its scripts, event handlers, nested frames and network APIs cannot
 * run. The iframe's opaque origin alone would not protect the privileged message bridge.
 * Any future CSP on the embedder must also permit this trusted script: srcdoc inherits it.
 */

import { CHARACTER_CHORD_SOURCE_CODES, CHARACTER_KEYSTROKES, chordKeyIdentity } from '@kelpi/core/config';
import type { KelpiAction, KeyBindingMap, KeyTrigger } from '@kelpi/core/config';

import { isImagePath } from '@kelpi/protocol';

import { CODE_TO_KEY_CODE } from '../chrome/keys';
import { sha256 } from './asset-credential';

/** Marks a message as coming from a pane document (host → frame uses the other marker). */
export const CONTENT_BRIDGE_SOURCE = 'kelpi-content';
export const CONTENT_HOST_SOURCE = 'kelpi-host';

/** §3.10: how long the copy button shows its checkmark. */
export const COPY_FEEDBACK_MS = 1500;

/**
 * §3.13's highlight palette — the Swift `KelpiGhosttyDefaults` search colours.
 *
 * These are the DEFAULTS, not the values: SET-219/TERM-021 make all four user-overridable
 * through the kelpi config (`search-match-color`, `search-match-text-color`,
 * `search-match-current-color`, `search-match-current-text-color`), and `FindPalette` is how
 * an override reaches the injected script. A caller that passes none gets exactly these, which
 * is what the Swift defaults file gave a user who never edited their ghostty config.
 */
export const FIND_MATCH_COLOR = '#F2D027';
export const FIND_MATCH_TEXT_COLOR = '#000000';
export const FIND_CURRENT_COLOR = '#FF7A00';
export const FIND_CURRENT_TEXT_COLOR = '#000000';

/** The four colours the injected find script paints its marks with. */
export interface FindPalette {
    readonly match: string;
    readonly matchText: string;
    readonly current: string;
    readonly currentText: string;
}

export const DEFAULT_FIND_PALETTE: FindPalette = {
    match: FIND_MATCH_COLOR,
    matchText: FIND_MATCH_TEXT_COLOR,
    current: FIND_CURRENT_COLOR,
    currentText: FIND_CURRENT_TEXT_COLOR
};

/**
 * A colour safe to interpolate into the injected stylesheet.
 *
 * The values arrive from a config FILE the daemon parsed, and they are pasted into a `<style>`
 * inside a sandboxed document — so anything that is not a plain `#rrggbb` is replaced by the
 * default rather than escaped. There is no legitimate search colour that needs a `;` in it.
 */
function safeCssColor(value: string | undefined, fallback: string): string {
    if (typeof value !== 'string') return fallback;
    const trimmed = value.trim();
    return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed : fallback;
}

/** The palette with every field validated; unusable entries fall back to the Swift default. */
export function resolveFindPalette(palette?: Partial<FindPalette> | undefined): FindPalette {
    return {
        match: safeCssColor(palette?.match, FIND_MATCH_COLOR),
        matchText: safeCssColor(palette?.matchText, FIND_MATCH_TEXT_COLOR),
        current: safeCssColor(palette?.current, FIND_CURRENT_COLOR),
        currentText: safeCssColor(palette?.currentText, FIND_CURRENT_TEXT_COLOR)
    };
}

/** What the host asks the document's `__kelpiFind` namespace to do (§3.13). */
export type FindOp = 'search' | 'next' | 'prev' | 'clear';

/** Every operation answers with this; `current` is -1 when there are no matches. */
export interface FindResult {
    readonly total: number;
    readonly current: number;
}

/** A chord as it left the frame, in the shape `replayFrameChord` needs to rebuild it (H9). */
export interface ContentChordEvent {
    readonly code: string;
    readonly key: string;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    readonly shiftKey: boolean;
    readonly metaKey: boolean;
}

export type ContentBridgeMessage =
    | { readonly kind: 'ready' }
    | { readonly kind: 'focus' }
    /** H9: a chord the app claims, pressed inside the frame. The host replays it. */
    | ({ readonly kind: 'key' } & ContentChordEvent)
    /**
     * A keyup after a relayed chord, until ⌘ ⌃ ⌥ are all up: the ⌃Tab gesture ends on the
     * release, which the host never sees while the frame holds the keyboard (§7.8).
     */
    | ({ readonly kind: 'key-up' } & ContentChordEvent)
    | { readonly kind: 'scroll'; readonly top: number; readonly fraction: number }
    | { readonly kind: 'copy'; readonly text: string }
    /** `raw` is the `href` attribute as written (§12 reads a local image path from it). */
    | { readonly kind: 'link'; readonly href: string; readonly raw?: string | undefined }
    /** §12: a click on a local image (its `src` attribute as written, never a URL). */
    | { readonly kind: 'open-image'; readonly src: string }
    | { readonly kind: 'toggle-edit' }
    /** ⌘F inside the preview — the host's key interceptor cannot see through the iframe. */
    | { readonly kind: 'find-open' }
    | { readonly kind: 'find-result'; readonly total: number; readonly current: number }
    /**
     * Right-click inside the preview; the host opens the copy menu at these coordinates.
     *
     * `selection` rides along so the host menu can *append* WebKit's Copy row under its own two
     * commands (H10) — the frame is cross-origin, so the selection is not readable any other
     * way, and `MarkdownPaneView.swift:457-494` inserts rather than replaces.
     */
    | { readonly kind: 'context-menu'; readonly x: number; readonly y: number; readonly selection: string }
    /** §3.14 "Copy as Rich Text": the cleaned `#content` HTML plus its flattened text. */
    | { readonly kind: 'rich-text'; readonly token: string; readonly html: string; readonly text: string };

/** Host → frame. `top` wins when both are present (§3.11 same-document reload precedence). */
export type ContentHostMessage =
    | {
          readonly source: typeof CONTENT_HOST_SOURCE;
          readonly kind: 'scroll-to';
          readonly top?: number | undefined;
          readonly fraction?: number | undefined;
      }
    | {
          readonly source: typeof CONTENT_HOST_SOURCE;
          readonly kind: 'find';
          readonly op: FindOp;
          readonly needle?: string | undefined;
      }
    | {
          readonly source: typeof CONTENT_HOST_SOURCE;
          readonly kind: 'collect-rich-text';
          readonly token: string;
      }
    /** Whether a right-click has a host menu to show; false leaves the native menu alone. */
    | {
          readonly source: typeof CONTENT_HOST_SOURCE;
          readonly kind: 'copy-menu';
          readonly enabled: boolean;
      }
    /** H9: the chords the app's binding map claims, as `chordKey` strings. */
    | {
          readonly source: typeof CONTENT_HOST_SOURCE;
          readonly kind: 'chords';
          readonly chords: readonly string[];
      };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * Decode a `message` event payload. `paneID` must match: one host listens for every pane, and a
 * frame may only speak for itself.
 */
export function parseBridgeMessage(data: unknown, paneID: string): ContentBridgeMessage | null {
    if (!isRecord(data)) return null;
    if (data['source'] !== CONTENT_BRIDGE_SOURCE) return null;
    if (data['paneID'] !== paneID) return null;

    switch (data['kind']) {
        case 'ready':
            return { kind: 'ready' };
        case 'focus':
            return { kind: 'focus' };
        case 'toggle-edit':
            return { kind: 'toggle-edit' };
        case 'scroll':
            return { kind: 'scroll', top: finite(data['top']), fraction: finite(data['fraction']) };
        case 'copy': {
            const text = data['text'];
            return typeof text === 'string' && text.length > 0 ? { kind: 'copy', text } : null;
        }
        case 'link': {
            const href = data['href'];
            if (typeof href !== 'string' || href.length === 0) return null;
            const raw = data['raw'];
            return typeof raw === 'string' && raw.length > 0 ? { kind: 'link', href, raw } : { kind: 'link', href };
        }
        case 'open-image': {
            const src = data['src'];
            return typeof src === 'string' && src.length > 0 ? { kind: 'open-image', src } : null;
        }
        case 'key':
        case 'key-up': {
            const code = data['code'];
            if (typeof code !== 'string' || code.length === 0) return null;
            const key = data['key'];
            return {
                kind: data['kind'],
                code,
                key: typeof key === 'string' ? key : '',
                ctrlKey: data['ctrlKey'] === true,
                altKey: data['altKey'] === true,
                shiftKey: data['shiftKey'] === true,
                metaKey: data['metaKey'] === true
            };
        }
        case 'find-open':
            return { kind: 'find-open' };
        case 'find-result':
            return { kind: 'find-result', total: finite(data['total']), current: finite(data['current']) };
        case 'context-menu': {
            const selection = data['selection'];
            return {
                kind: 'context-menu',
                x: finite(data['x']),
                y: finite(data['y']),
                selection: typeof selection === 'string' ? selection : ''
            };
        }
        case 'rich-text': {
            const token = data['token'];
            const html = data['html'];
            const text = data['text'];
            if (typeof token !== 'string' || typeof html !== 'string') return null;
            return { kind: 'rich-text', token, html, text: typeof text === 'string' ? text : '' };
        }
        default:
            return null;
    }
}

// ── the chord relay (H9) ────────────────────────────────────────────────────────────

/**
 * The identity of a chord, in a form BOTH sides can compute.
 *
 * The frame is plain ES5 in a string with no imports, so it cannot build a `KeyTrigger` (that
 * needs the `code` → macOS key-code table). `event.code` plus a modifier bitmask is the same
 * information and needs no table: the host converts its binding map into these once, the frame
 * compares against them on every keydown. Bits are `MODIFIER_ORDER`'s: ctrl 1, alt 2, shift 4,
 * super 8 — the same order `keyTriggerKey` packs, so the two stay legible side by side.
 *
 * The key and Shift are `chordKeyIdentity`'s (#245), so a German ⌘- (physically `Slash`, typing
 * `-`) is `8/Minus` here exactly as it is `super+-` to the dispatcher. The frame computes the
 * same answer from the same two tables (`contentBridgeScript`), and every claimed set is built
 * from US keys (`chordKeysForTrigger`), so both sides compare like with like.
 */
export function chordKey(event: {
    readonly code: string;
    readonly key?: string | undefined;
    readonly ctrlKey?: boolean;
    readonly altKey?: boolean;
    readonly shiftKey?: boolean;
    readonly metaKey?: boolean;
}): string {
    const identity = chordKeyIdentity(event);
    let bits = 0;
    if (event.ctrlKey === true) bits |= 1;
    if (event.altKey === true) bits |= 2;
    if (identity.shiftKey) bits |= 4;
    if (event.metaKey === true) bits |= 8;
    return `${String(bits)}/${identity.code}`;
}

/** macOS key code → every `KeyboardEvent.code` that produces it (Enter has two: 36). */
const KEY_CODE_TO_CODES: ReadonlyMap<number, readonly string[]> = (() => {
    const map = new Map<number, string[]>();
    for (const [code, keyCode] of CODE_TO_KEY_CODE) {
        const existing = map.get(keyCode);
        if (existing === undefined) map.set(keyCode, [code]);
        else existing.push(code);
    }
    return map;
})();

/** Every `chordKey` a trigger can arrive as — two for `Enter`/`NumpadEnter`. */
export function chordKeysForTrigger(trigger: KeyTrigger): string[] {
    const codes = KEY_CODE_TO_CODES.get(trigger.keyCode);
    if (codes === undefined) return [];
    const present = new Set(trigger.modifiers);
    let bits = 0;
    if (present.has('ctrl')) bits |= 1;
    if (present.has('alt')) bits |= 2;
    if (present.has('shift')) bits |= 4;
    if (present.has('super')) bits |= 8;
    return codes.map((code) => `${String(bits)}/${code}`);
}

/**
 * Actions a content frame must NEVER claim, whatever the binding map says (#81, #82).
 *
 * `copy`, `paste` and the three line-editing chords are bound by default (⌘C, ⌘V, ⌘⌫, ⌘←, ⌘→)
 * and every one of them is a TERMINAL action: the host's handlers decline the moment the focused
 * pane has no terminal renderer, which a markdown or diff preview never has. Relaying them would
 * be strictly destructive, because the frame's half of the relay calls `preventDefault()` BEFORE
 * the host gets to decline: the frame's own document would stop copying its own selection and
 * nothing would copy it instead. A preview's Copy belongs to the preview.
 */
const FRAME_UNCLAIMED_ACTIONS: ReadonlySet<KelpiAction> = new Set<KelpiAction>([
    'copy',
    'paste',
    // #82: the same argument. ⌘⌫ / ⌘← / ⌘→ are macOS text-editing chords inside a document, and
    // the host's line-editing actions decline for a content pane, so relaying them would cancel
    // the frame's own handling and put nothing in its place.
    'kill_line_backward',
    'move_to_line_start',
    'move_to_line_end',
    // ⌘K clears a terminal and declines for a content pane, so it stays the frame's.
    'clear_screen'
]);

/**
 * The whole claimed set for a binding map, deduped and sorted (so the message a frame gets is
 * stable across renders and a test can read it).
 */
export function chordKeysForBindings(bindings: KeyBindingMap): string[] {
    const keys = new Set<string>();
    for (const binding of bindings.values()) {
        if (FRAME_UNCLAIMED_ACTIONS.has(binding.action)) continue;
        for (const key of chordKeysForTrigger(binding.trigger)) keys.add(key);
    }
    return [...keys].sort();
}

/**
 * The claimed set as the injected script's own lookup object (N14's seed).
 *
 * A plain object literal for the same reason the message handler builds one: the frame is ES5
 * in a string and has no `Set`. Only well-formed `bits/Code` keys are let through — every chord
 * key carries a `/`, which is what keeps `constructor` (truthy on a bare object) out of the
 * table, and it means a malformed entry cannot smuggle anything into the document's script.
 */
export function chordSeedObject(chords: readonly string[]): Record<string, true> {
    const seed: Record<string, true> = {};
    for (const chord of chords) {
        if (typeof chord !== 'string' || !/^\d+\/[A-Za-z0-9]+$/.test(chord)) continue;
        seed[chord] = true;
    }
    return seed;
}

/**
 * Replay a relayed chord into the host document, where the app's own capture-phase dispatcher
 * (`chrome/keys.ts` → `installKeyDispatcher`) is listening.
 *
 * Dispatched on the window rather than on any element, which is also what makes it safe: the
 * dispatcher's `isEditableTarget(event.target)` test sees the window, not a text field, so a
 * relayed ⌘D splits rather than being swallowed as "the user is typing".
 */
export function replayFrameChord(
    chord: ContentChordEvent,
    target?: EventTarget | undefined,
    type: 'keydown' | 'keyup' = 'keydown'
): boolean {
    const view = target ?? (globalThis as { window?: EventTarget }).window;
    if (view === undefined) return false;
    const Ctor = (globalThis as { KeyboardEvent?: typeof KeyboardEvent }).KeyboardEvent;
    if (Ctor === undefined) return false;
    view.dispatchEvent(
        new Ctor(type, {
            code: chord.code,
            key: chord.key,
            ctrlKey: chord.ctrlKey,
            altKey: chord.altKey,
            shiftKey: chord.shiftKey,
            metaKey: chord.metaKey,
            bubbles: true,
            cancelable: true
        })
    );
    return true;
}

// ── document preparation ────────────────────────────────────────────────────────────

export interface PrepareDocumentOptions {
    readonly paneID: string;
    /** `/pane-assets/<paneID>/` — the daemon's sibling-file route (port note 4). */
    readonly assetBase?: string | null | undefined;
    /**
     * An OPAQUE color painted on the document's own `<html>` (see `frameBaseStyle`). Absent
     * leaves the daemon's transparent document alone, which is only correct for a frame that
     * is not sandboxed into its own process.
     */
    readonly background?: string | null | undefined;
    /** `dark`/`light` for the frame's `color-scheme` (UA widgets, scrollbars, form controls). */
    readonly colorScheme?: 'dark' | 'light' | undefined;
    /** SET-219's overridable find-highlight colours; absent = the Swift defaults. */
    readonly findPalette?: Partial<FindPalette> | undefined;
    /**
     * N14 — the claimed chord set, baked into the script the document carries.
     *
     * The `chords` MESSAGE stays (a rebind has to reach a frame that is already open), but the
     * relay must not depend on a handshake having completed: a document is re-injected on every
     * watcher write, theme swap and font change, and until its `ready` is answered its claimed
     * set is empty — a ⌘W pressed in that window falls straight past the frame to the native
     * menu, which is exactly the escape N14 is about. Seeding the set at injection time makes
     * the first keystroke after a reload as safe as the thousandth.
     */
    readonly claimedChords?: readonly string[] | undefined;
    /**
     * A surface's own type over the daemon's stylesheet: the phone's file viewer sets the preview
     * in phone sizes (`phone/viewer/markdown-type.ts`). Client CSS, never document content; placed
     * after the daemon's `<style>` (and the frame base), so a rule of the same specificity wins.
     * Absent, the document is the daemon's alone, which is every desktop preview.
     */
    readonly documentStyle?: string | null | undefined;
}

/** The surface's own stylesheet (`PrepareDocumentOptions.documentStyle`), as a tag. */
export function documentStyleTag(css: string): string {
    // Client CSS, but a `</style` in it would still end the tag early: refuse to emit one.
    return `<style data-kelpi-document-style="1">${css.replace(/<\/style/gi, '')}</style>`;
}

/**
 * The one stylesheet the CLIENT adds to the daemon's document, and the reason it has to exist.
 *
 * content-panes.md §3.8 makes the document transparent and has the **pane container** paint
 * `rgba(ghostty-bg, opacity)` behind it, so a content pane blends with the terminal beside it.
 * That contract is written for a WKWebView, which can be non-opaque. This client shows the
 * document in an iframe sandboxed to `allow-scripts` — an **opaque origin**, which Chromium
 * isolates into its own process. An out-of-process frame composites its own surface and does not
 * inherit the embedder's transparency: it paints over Chromium's **white base background**, and
 * `background: transparent` on the `<iframe>` element cannot reach across the process boundary.
 * The result was a dark-theme document (dark ink, dark table headers) on a white canvas.
 *
 * So the client gives the FRAME a real background instead: the same two colors the pane
 * container composites (`--kelpi-term-bg` = ghostty background at ghostty opacity, over the window
 * fill), flattened to one opaque value by `chrome/theme.ts`'s `flattenOver` and painted on
 * `<html>`. `body { background-color: transparent }` then propagates it to the canvas, so the
 * daemon's HTML contract is untouched — a client that CAN composite (a future non-sandboxed
 * embedder, another app) simply does not pass a background and gets the transparent document.
 *
 * `color-scheme` rides along because it is the same question asked of the UA: it decides the
 * default canvas, the scrollbars and any form control the document contains.
 */
export function frameBaseStyle(background: string, colorScheme: 'dark' | 'light'): string {
    // `html` rather than `body`: the daemon's stylesheet owns `body`, and a document whose body
    // is shorter than the viewport would leave the rest of the canvas unpainted.
    return `<style data-kelpi-frame-base="1">html{background-color:${background};color-scheme:${colorScheme};}</style>`;
}

function escapeAttribute(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function hasBaseTag(html: string): boolean {
    return /<base\s[^>]*href/i.test(html);
}

/**
 * The daemon's rendered document + the bridge script, and a `<base href>` when the document
 * lacks one.
 *
 * The base matters because the frame is loaded through `srcdoc`: without it a relative
 * `<img src="diagram.png">` would resolve against the *client page's* URL rather than the
 * markdown file's directory, and every sibling image in every note would 404 (port note 4).
 * The daemon already emits the tag for markdown panes; this is the belt to that braces (an
 * older daemon, a diff document, a hand-built fixture).
 */
export function prepareContentDocument(html: string, options: PrepareDocumentOptions): string {
    const base = options.assetBase ?? null;
    let document = html;

    if (base !== null && base.length > 0 && !hasBaseTag(document)) {
        const tag = `<base href="${escapeAttribute(base)}">\n`;
        const head = /<head[^>]*>/i.exec(document);
        if (head !== null) {
            const at = head.index + head[0].length;
            document = `${document.slice(0, at)}\n${tag}${document.slice(at)}`;
        } else {
            document = tag + document;
        }
    } else if (base !== null && base.length > 0) {
        /*
         * The daemon embeds the shared, uncredentialed `/pane-assets/<paneID>/` base, and a daemon
         * with a token 404s it (`ws/http.ts`). This client's credentialed form of that SAME base
         * (`asset-credential.ts`) replaces it, or every sibling image in every note is broken. Any
         * other base the document carries is left alone.
         */
        const legacy = /^\/pane-assets\/c\/[^/]+\/(.+)$/.exec(base);
        if (legacy !== null) {
            document = document.replace(
                `<base href="${escapeAttribute(`/pane-assets/${legacy[1] ?? ''}`)}">`,
                `<base href="${escapeAttribute(base)}">`
            );
        }
    }

    const background = options.background ?? null;
    if (background !== null && background.length > 0) {
        // AFTER the daemon's `<style>`, so a future rule of the same specificity resolves our
        // way — the frame being opaque is a correctness requirement here, not a preference.
        const style = `${frameBaseStyle(background, options.colorScheme ?? 'dark')}\n`;
        const headEnd = document.search(/<\/head\s*>/i);
        if (headEnd >= 0) document = document.slice(0, headEnd) + style + document.slice(headEnd);
        else document = style + document;
    }

    const own = options.documentStyle ?? null;
    if (own !== null && own.length > 0) {
        // Last in the head, after the daemon's sheet and the frame base: the surface's type wins.
        const style = `${documentStyleTag(own)}\n`;
        const headEnd = document.search(/<\/head\s*>/i);
        if (headEnd >= 0) document = document.slice(0, headEnd) + style + document.slice(headEnd);
        else document = style + document;
    }

    // Parse inertly, then put the policy before ALL document content. String insertion at
    // a guessed <head> could put the policy after an attacker-provided executable element.
    const parsed = new DOMParser().parseFromString(document, 'text/html');
    for (const meta of parsed.querySelectorAll('meta[http-equiv]')) meta.remove();
    const source = `\n${contentBridgeScript(options.paneID, options.findPalette, options.claimedChords)}\n`;
    const digest = sha256(new TextEncoder().encode(source));
    const hash = btoa(String.fromCharCode(...digest));
    const policy = parsed.createElement('meta');
    policy.httpEquiv = 'Content-Security-Policy';
    policy.content = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; ` +
        "img-src http: https: data: blob:; font-src http: https: data:; media-src http: https: data:; " +
        "connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri http: https:";
    parsed.head.prepend(policy);
    const script = parsed.createElement('script');
    script.textContent = source;
    parsed.body.append(script);
    return '<!DOCTYPE html>\n' + parsed.documentElement.outerHTML;
}

/**
 * The injected script (§3.10 copy button verbatim, plus scroll tracking, link interception and
 * the focus/⌘E forwarding the iframe boundary would otherwise swallow).
 *
 * Written as ES5-flavored plain DOM so it runs unchanged in any engine that renders a pane, and
 * guarded by `__kelpiContentBridge` so a re-injection is a no-op.
 *
 * `seedChords` (N14) is the claimed set as of injection time; the `chords` message still
 * replaces it, so a rebind reaches an open frame, but the relay is armed from the first
 * keystroke rather than from the first answered handshake.
 */
export function contentBridgeScript(
    paneID: string,
    findPalette?: Partial<FindPalette> | undefined,
    seedChords?: readonly string[] | undefined
): string {
    const id = JSON.stringify(paneID).replace(/</g, '\\u003c');
    const find = resolveFindPalette(findPalette);
    const seed = JSON.stringify(chordSeedObject(seedChords ?? []));
    // #245's two tables, for the frame's copy of `chordKeyIdentity` (it has no imports).
    const characterSources = JSON.stringify(Object.fromEntries(CHARACTER_CHORD_SOURCE_CODES.map((code) => [code, true])));
    const characterKeystrokes = JSON.stringify(CHARACTER_KEYSTROKES).replace(/</g, '\\u003c');
    return `(function () {
  if (window.__kelpiContentBridge) return;
  window.__kelpiContentBridge = true;
  var PANE = ${id};
  var post = function (message) {
    message.source = ${JSON.stringify(CONTENT_BRIDGE_SOURCE)};
    message.paneID = PANE;
    try { parent.postMessage(message, '*'); } catch (error) { /* host is gone */ }
  };

  // §3.10 — one delegated listener; the copied window and the aria-label swap stay local.
  document.addEventListener('click', function (event) {
    var target = event.target;
    var button = target && target.closest ? target.closest('.code-copy-btn') : null;
    if (!button) return;
    if (button.classList.contains('copied')) return;
    var wrap = button.parentNode;
    var code = wrap && wrap.querySelector ? wrap.querySelector(':scope > pre > code') : null;
    var text = code ? code.textContent : '';
    if (!text) return;
    post({ kind: 'copy', text: text });
    button.classList.add('copied');
    var original = button.getAttribute('aria-label') || 'Copy code';
    button.setAttribute('aria-label', 'Copied');
    setTimeout(function () {
      button.classList.remove('copied');
      button.setAttribute('aria-label', original);
    }, ${COPY_FEEDBACK_MS});
  });

  // §3.15 — links never navigate the pane; the host opens them. 'raw' is the attribute as
  // written: a link to a local image (§12) is a path relative to the FILE, which the resolved
  // href cannot say once a '../' has climbed out of the asset base.
  document.addEventListener('click', function (event) {
    if (event.defaultPrevented) return;
    var target = event.target;
    var anchor = target && target.closest ? target.closest('a[href]') : null;
    if (!anchor) {
      // §12: a click on a local image (no scheme in its src) opens it in an image pane.
      var image = target && target.closest ? target.closest('img[src]') : null;
      var src = image ? image.getAttribute('src') || '' : '';
      if (src === '' || src.indexOf(':') !== -1) return;
      event.preventDefault();
      post({ kind: 'open-image', src: src });
      return;
    }
    var href = anchor.getAttribute('href') || '';
    if (href.charAt(0) === '#') return;
    event.preventDefault();
    post({ kind: 'link', href: anchor.href || href, raw: href });
  });
  (function () {
    var head = document.head || document.documentElement;
    if (!head) return;
    var style = document.createElement('style');
    style.textContent = 'img:not([src*=":"]){cursor:zoom-in}a img{cursor:pointer}';
    head.appendChild(style);
  })();

  // §4.3 — a press inside the frame focuses the pane (the host never sees the event).
  document.addEventListener('mousedown', function () { post({ kind: 'focus' }); }, true);

  // ⌘E / ctrl+E inside the preview: the host's key interceptor cannot see it either.
  // ⌘F is the same problem for the find bar, and Escape closes it from inside the document.
  //
  // Everything else the app claims rides the generic relay below (H9): the host sends the
  // chord set, and a claimed chord is preventDefaulted and posted for the host's dispatcher to
  // replay — while an UNCLAIMED one is left entirely alone, so ⌘C still copies the selection,
  // exactly as an unmatched event falls past the Swift's local monitor into the WKWebView.
  //
  // N14: the set is SEEDED at injection (below) as well as sent, so a document that has just
  // been re-injected relays from its first keystroke rather than from its first answered
  // handshake — the window in which a ⌘W would otherwise reach the native menu.
  var claimedChords = ${seed};
  var relayingKeyUps = false;
  var keyMessage = function (kind, event) {
    return {
      kind: kind,
      code: event.code,
      key: event.key,
      ctrlKey: !!event.ctrlKey,
      altKey: !!event.altKey,
      shiftKey: !!event.shiftKey,
      metaKey: !!event.metaKey
    };
  };
  // #245: the host's \`chordKeyIdentity\`, restated. A punctuation key that typed a character
  // key's character is matched as the US keystroke for it (German ⌘- is 8/Minus), unless ⌥ is
  // held or the character's US key is the one pressed.
  var characterSources = ${characterSources};
  var characterKeystrokes = ${characterKeystrokes};
  var chordKey = function (event) {
    var code = event.code;
    var shift = !!event.shiftKey;
    var key = event.key;
    if (!event.altKey && characterSources[code] === true && typeof key === 'string' && key.length === 1 &&
        Object.prototype.hasOwnProperty.call(characterKeystrokes, key) && characterKeystrokes[key].code !== code) {
      shift = characterKeystrokes[key].shift;
      code = characterKeystrokes[key].code;
    }
    var bits = 0;
    if (event.ctrlKey) bits += 1;
    if (event.altKey) bits += 2;
    if (shift) bits += 4;
    if (event.metaKey) bits += 8;
    return String(bits) + '/' + code;
  };
  // CAPTURE, on the window (N14): the relay is the app's key monitor, and the Swift's runs
  // before any responder gets the event. On \`document\` in the bubble phase a script inside the
  // rendered note — markdown passes raw HTML through — could stopPropagation() a keydown and
  // silently take ⌘W back off the relay, handing it to the native menu.
  window.addEventListener('keydown', function (event) {
    if ((event.metaKey || event.ctrlKey) && (event.key === 'e' || event.key === 'E')) {
      event.preventDefault();
      post({ kind: 'toggle-edit' });
      return;
    }
    if ((event.metaKey || event.ctrlKey) && (event.key === 'f' || event.key === 'F')) {
      event.preventDefault();
      post({ kind: 'find-open' });
      return;
    }
    // Every key carries a '/', so no chord can collide with an Object.prototype member.
    if (!claimedChords[chordKey(event)]) return;
    event.preventDefault();
    relayingKeyUps = true;
    post(keyMessage('key', event));
  }, true);
  // The keyups after a relayed chord, until ⌘ ⌃ ⌥ are all up (config-keybindings.md §7.8): the
  // ⌃Tab gesture ends on the ⌃ release, and the host never sees a key this frame holds.
  window.addEventListener('keyup', function (event) {
    if (!relayingKeyUps) return;
    if (!event.ctrlKey && !event.altKey && !event.metaKey) relayingKeyUps = false;
    post(keyMessage('key-up', event));
  }, true);
  window.addEventListener('blur', function () {
    relayingKeyUps = false;
  });

  // §3.14 — the two copy commands are also reachable from the preview's context menu; the
  // host owns the menu because the frame has no chrome of its own to draw one in.
  //
  // The suppression is CONDITIONAL on the host actually having a menu to show (it says so
  // with a copy-menu message): a diff pane, or a markdown pane whose load failed, has no copy
  // commands, and taking the browser's own menu away there would leave a right-click doing
  // nothing at all.
  //
  // The SELECTION rides along (H10): the host menu appends WebKit's own Copy row under its two
  // commands rather than replacing the menu, and a cross-origin host cannot read the selection
  // any other way. When there is no host menu the browser's own is left alone — and the shell
  // now answers that one with the WebKit set (shell/src/context-menu.ts), so a diff pane's
  // right-click is a menu again instead of nothing at all.
  var copyMenuEnabled = false;
  document.addEventListener('contextmenu', function (event) {
    if (!copyMenuEnabled) return;
    event.preventDefault();
    var box = { left: 0, top: 0 };
    try { box = document.documentElement.getBoundingClientRect(); } catch (error) { /* detached */ }
    var selected = '';
    try { selected = String(window.getSelection() || ''); } catch (error) { /* no selection api */ }
    post({
      kind: 'context-menu',
      x: event.clientX - box.left,
      y: event.clientY - box.top,
      selection: selected
    });
  });

  // §3.14 "Copy as Rich Text": the RENDERED DOM, minus the front-matter table (it breaks the
  // RTF conversion) and the copy buttons (they leak in as a stray glyph). Relative URLs are
  // absolutized against the document's own base so a sibling image survives the paste.
  var collectRichText = function (token) {
    var source = document.getElementById('content') || document.body;
    var clone = source ? source.cloneNode(true) : null;
    if (!clone) { post({ kind: 'rich-text', token: token, html: '', text: '' }); return; }
    var drop = clone.querySelectorAll('.frontmatter, .frontmatter-raw, .frontmatter-nested, .code-copy-btn');
    for (var i = 0; i < drop.length; i += 1) {
      if (drop[i].parentNode) drop[i].parentNode.removeChild(drop[i]);
    }
    var resolve = function (selector, attribute) {
      var nodes = clone.querySelectorAll(selector);
      for (var j = 0; j < nodes.length; j += 1) {
        var raw = nodes[j].getAttribute(attribute);
        if (!raw) continue;
        try { nodes[j].setAttribute(attribute, new URL(raw, document.baseURI).href); }
        catch (error) { /* leave an unresolvable value as-is */ }
      }
    };
    resolve('[src]', 'src');
    resolve('a[href]', 'href');
    post({ kind: 'rich-text', token: token, html: clone.innerHTML, text: clone.textContent || '' });
  };

  // §3.13 — find-in-page. The host owns the overlay and the needle; this owns the marks.
  var findState = { marks: [], current: -1 };
  var FIND_STYLE_ID = '__kelpi-find-style';
  var ensureFindStyle = function () {
    if (document.getElementById(FIND_STYLE_ID)) return;
    var head = document.head || document.documentElement;
    if (!head) return;
    var style = document.createElement('style');
    style.id = FIND_STYLE_ID;
    style.textContent =
      'mark.kelpi-find-match{background:${find.match};color:${find.matchText};border-radius:2px;padding:0}' +
      'mark.kelpi-find-match.kelpi-find-current{background:${find.current};color:${find.currentText}}';
    head.appendChild(style);
  };
  var clearMarks = function () {
    for (var m = 0; m < findState.marks.length; m += 1) {
      var mark = findState.marks[m];
      var parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      if (parent.normalize) parent.normalize();
    }
    findState.marks = [];
    findState.current = -1;
  };
  var reportFind = function () {
    post({ kind: 'find-result', total: findState.marks.length, current: findState.current });
  };
  var showCurrent = function () {
    for (var i = 0; i < findState.marks.length; i += 1) {
      var mark = findState.marks[i];
      if (i === findState.current) mark.classList.add('kelpi-find-current');
      else mark.classList.remove('kelpi-find-current');
    }
    var active = findState.marks[findState.current];
    // §L44: 'nearest' pins the HORIZONTAL axis, as \`MarkdownFindScript.swift:65\` does. Without
    // it, stepping through matches inside a wide code block or table also scrolls the document
    // sideways under the reader.
    if (active && active.scrollIntoView) active.scrollIntoView({ block: 'center', inline: 'nearest' });
  };
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1 };
  var textNodes = function () {
    var found = [];
    if (!document.body || !document.createTreeWalker) return found;
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
    var node = walker.nextNode();
    while (node) {
      var parent = node.parentNode;
      var skip = false;
      while (parent && parent !== document.body) {
        if (SKIP[parent.nodeName]) { skip = true; break; }
        // §L43: OUR OWN highlights, not every <mark>. \`MarkdownFindScript.swift:69-79\` skips a
        // subtree carrying \`.kelpi-find-match\`; skipping the MARK tag outright made the text of a
        // note's own \`<mark>\` permanently unsearchable.
        if (parent.classList && parent.classList.contains('kelpi-find-match')) { skip = true; break; }
        parent = parent.parentNode;
      }
      if (!skip && node.nodeValue) found.push(node);
      node = walker.nextNode();
    }
    return found;
  };
  var search = function (needle) {
    clearMarks();
    if (!needle) { reportFind(); return; }
    ensureFindStyle();
    // Literal substring with case folding done by the engine: lowercasing the haystack would
    // drift the offsets for characters whose case change alters their length.
    var escaped = needle.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
    var nodes = textNodes();
    for (var n = 0; n < nodes.length; n += 1) {
      var node = nodes[n];
      var value = node.nodeValue || '';
      var pattern = new RegExp(escaped, 'gi');
      var pieces = document.createDocumentFragment();
      var last = 0;
      var match = pattern.exec(value);
      var any = false;
      while (match) {
        if (match[0].length === 0) { pattern.lastIndex += 1; match = pattern.exec(value); continue; }
        any = true;
        if (match.index > last) pieces.appendChild(document.createTextNode(value.slice(last, match.index)));
        var mark = document.createElement('mark');
        mark.className = 'kelpi-find-match';
        mark.appendChild(document.createTextNode(match[0]));
        pieces.appendChild(mark);
        findState.marks.push(mark);
        last = match.index + match[0].length;
        match = pattern.exec(value);
      }
      if (!any) continue;
      if (last < value.length) pieces.appendChild(document.createTextNode(value.slice(last)));
      if (node.parentNode) node.parentNode.replaceChild(pieces, node);
    }
    findState.current = findState.marks.length > 0 ? 0 : -1;
    showCurrent();
    reportFind();
  };
  var step = function (delta) {
    if (findState.marks.length === 0) { reportFind(); return; }
    findState.current = (findState.current + delta + findState.marks.length) % findState.marks.length;
    showCurrent();
    reportFind();
  };
  window.__kelpiFind = {
    search: search,
    next: function () { step(1); },
    prev: function () { step(-1); },
    clear: function () { clearMarks(); reportFind(); }
  };

  // §3.11 / §9 — continuous position reporting, coalesced to one frame.
  var pending = false;
  var report = function () {
    pending = false;
    var height = document.documentElement ? document.documentElement.scrollHeight : 0;
    var max = Math.max(0, height - window.innerHeight);
    post({ kind: 'scroll', top: window.scrollY, fraction: max > 0 ? window.scrollY / max : 0 });
  };
  window.addEventListener('scroll', function () {
    if (pending) return;
    pending = true;
    if (window.requestAnimationFrame) window.requestAnimationFrame(report);
    else setTimeout(report, 16);
  }, { passive: true });

  window.addEventListener('message', function (event) {
    if (event.source !== parent) return;
    var data = event.data;
    if (!data || data.source !== ${JSON.stringify(CONTENT_HOST_SOURCE)}) return;
    if (data.kind === 'find') {
      if (data.op === 'search') search(typeof data.needle === 'string' ? data.needle : '');
      else if (data.op === 'next') step(1);
      else if (data.op === 'prev') step(-1);
      else if (data.op === 'clear') { clearMarks(); reportFind(); }
      return;
    }
    if (data.kind === 'collect-rich-text') {
      collectRichText(typeof data.token === 'string' ? data.token : '');
      return;
    }
    if (data.kind === 'copy-menu') {
      copyMenuEnabled = data.enabled === true;
      return;
    }
    if (data.kind === 'chords') {
      claimedChords = {};
      var chords = data.chords;
      if (chords && chords.length) {
        for (var c = 0; c < chords.length; c += 1) claimedChords[chords[c]] = true;
      }
      return;
    }
    if (data.kind !== 'scroll-to') return;
    var height = document.documentElement ? document.documentElement.scrollHeight : 0;
    var max = Math.max(0, height - window.innerHeight);
    var top = typeof data.top === 'number' && data.top > 0
      ? data.top
      : (typeof data.fraction === 'number' ? data.fraction * max : 0);
    window.scrollTo(0, top);
  });

  post({ kind: 'ready' });
})();`;
}

// ── host-side effects ───────────────────────────────────────────────────────────────

/** Schemes a pane document may ask the host to open. `javascript:` is the reason this exists. */
const OPENABLE_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:']);

export interface LinkOpener {
    (href: string): void;
}

/**
 * §3.15: a link click opens outside the pane. The href comes from untrusted content, so the
 * scheme is checked *before* it reaches `window.open` — the host page is the daemon's own
 * origin, and `window.open('javascript:…')` there would execute in it.
 */
export function openExternalLink(href: string, open?: LinkOpener | undefined): boolean {
    let url: URL;
    try {
        url = new URL(href, globalThis.location?.href ?? 'http://localhost/');
    } catch {
        return false;
    }
    if (!OPENABLE_PROTOCOLS.has(url.protocol)) return false;
    if (open !== undefined) {
        open(url.toString());
        return true;
    }
    globalThis.open?.(url.toString(), '_blank', 'noopener,noreferrer');
    return true;
}

/**
 * §12: the local image a markdown link or image source names, as a path, or null.
 *
 * `raw` is the attribute as the document wrote it. A relative path stays relative (the daemon's
 * `open` resolves it against the markdown pane, whose directory is the file's), an absolute path
 * and a local `file:` URL become absolute paths, and anything with another scheme, a
 * protocol-relative URL or a bare fragment is not a local file. The query and fragment are
 * dropped and percent-escapes decoded, as a browser would before reading the file. Only an
 * `isImagePath` file qualifies: the other links keep opening the way they always have.
 */
export function localImagePath(raw: string): string | null {
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('//')) return null;
    let filePath: string;
    if (/^file:/i.test(trimmed)) {
        let url: URL;
        try {
            url = new URL(trimmed);
        } catch {
            return null;
        }
        if (url.hostname !== '' && url.hostname !== 'localhost') return null;
        filePath = url.pathname;
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
        return null;
    } else {
        filePath = trimmed.replace(/[?#].*$/, '');
    }
    try {
        filePath = decodeURIComponent(filePath);
    } catch {
        // A stray `%` is a literal character in a file name, not an escape.
    }
    return filePath !== '' && isImagePath(filePath) ? filePath : null;
}

export interface ClipboardWriter {
    (text: string): void | Promise<unknown>;
}

/** The host half of the copy button (port note 5). An empty string is ignored (§3.10). */
export function writeClipboardText(text: string, write?: ClipboardWriter | undefined): boolean {
    if (text.length === 0) return false;
    const writer =
        write ??
        ((value: string) => (globalThis.navigator as Navigator | undefined)?.clipboard?.writeText(value));
    try {
        const result = writer(text);
        if (result instanceof Promise) result.catch(() => undefined);
        return true;
    } catch {
        return false;
    }
}
