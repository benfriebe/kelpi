/**
 * The native menu a right-click on a web pane's PAGE gets.
 *
 * Electron gives a page no menu of its own, so until this module a right-click in a web pane did
 * nothing. The rows are the ones a browser shows, and which of them appear depends on what is
 * under the pointer: a link, an image, a video, a text field, a selection, or bare page. A click
 * on two of those at once (a linked image) gets both groups.
 *
 * It is a native menu and not one of the client's DOM menus because the page is a native
 * `WebContentsView` above the client's document: a DOM menu could only be drawn by parking the
 * page behind a still frame first. A page that draws its own menu calls `preventDefault()` on
 * `contextmenu`, and Chromium then never raises the event this is built from, so it keeps it.
 *
 * **The rows call the page's own `webContents`, never a menu `role`.** On macOS a role is a
 * selector sent to whichever view holds the keyboard, and that can still be the client (the caret
 * was in the URL bar, or in another pane). Speech and Services are the exceptions: they exist only
 * as roles, which is why `./index.ts` gives the page the keyboard before it shows the menu.
 *
 * Pure, like `../context-menu.ts`: `./tab.ts` supplies the actions and the live state.
 */

import type { MenuItemConstructorOptions } from 'electron';

import { lookUpLabel } from '../context-menu.js';
import { tabRequestForWindowOpen } from './window-open.js';

/** The `webContents` editing methods the menu calls, by name. */
export type PageEditCommand = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'pasteAndMatchStyle' | 'selectAll';

/**
 * What the menu can do to the `<video>` or `<audio>` under the pointer. Each is what its row said
 * rather than a flip, because a clip can end by itself while the menu is open.
 */
export type PageMediaAction =
    | 'play'
    | 'pause'
    | 'mute'
    | 'unmute'
    | 'loop-on'
    | 'loop-off'
    | 'controls-on'
    | 'controls-off';

/** The `ContextMenuParams` fields this module reads. Structural, so a test can build one. */
export interface PageMenuParams {
    readonly linkURL: string;
    readonly srcURL: string;
    readonly mediaType: string;
    readonly hasImageContents: boolean;
    readonly isEditable: boolean;
    readonly selectionText: string;
    readonly formControlType: string;
    readonly editFlags: {
        readonly canUndo: boolean;
        readonly canRedo: boolean;
        readonly canCut: boolean;
        readonly canCopy: boolean;
        readonly canPaste: boolean;
        readonly canSelectAll: boolean;
    };
    readonly mediaFlags: {
        readonly inError: boolean;
        readonly isPaused: boolean;
        readonly isMuted: boolean;
        readonly hasAudio: boolean;
        readonly isLooping: boolean;
        readonly canLoop: boolean;
        readonly isControlsVisible: boolean;
        readonly canToggleControls: boolean;
    };
}

/** What the tab knows that the event does not carry. */
export interface PageMenuState {
    /** `process.platform`: Look Up, Speech and Services exist only on macOS. */
    readonly platform: string;
    /** The tab's reported address (`TabController.url()`), so the error card names the failed page. */
    readonly url: string;
    readonly canGoBack: boolean;
    readonly canGoForward: boolean;
    /**
     * False when the click was in, or under, a frame with a renderer of its own (a cross-site
     * iframe). `webContents.copyImageAt` only asks the main frame's renderer, and there it copies
     * nothing and says nothing (measured on Electron 43.4), so the row is greyed instead.
     */
    readonly canCopyImage: boolean;
}

export interface PageMenuActions {
    /** A background tab in this pane, exactly as a middle-click asks for one. */
    openInNewTab(url: string): void;
    /** The person's default browser. */
    openInBrowser(url: string): void;
    copyText(text: string): void;
    copyImage(): void;
    /** Download through the page's own session, behind the system's Save dialog. */
    save(url: string): void;
    media(action: PageMediaAction): void;
    edit(command: PageEditCommand): void;
    lookUp(): void;
    back(): void;
    forward(): void;
    reload(): void;
    inspect(): void;
}

/** What was under the pointer. Used for the log line, which must never carry the page's content. */
export type PageMenuTarget = 'link' | 'image' | 'canvas' | 'video' | 'audio' | 'field' | 'selection' | 'page';

type Rows = MenuItemConstructorOptions[];

/** An address a tab or a browser can be sent to: `./window-open.ts`'s http(s) rule. */
function isOpenable(url: string): boolean {
    return tabRequestForWindowOpen({ url, disposition: 'background-tab' }) !== null;
}

/** Characters a terminal acts on: C0 (with newline and escape), DEL and C1. */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * The address(es) in a `mailto:` link, without its subject or body; null for any other link.
 *
 * A page can percent-encode a newline into one, and what is copied here is as likely as not to be
 * pasted into a terminal. Such an address is left encoded, as Copy Link leaves every other one.
 */
export function emailAddress(url: string): string | null {
    const match = /^mailto:([^?]*)/i.exec(url);
    const raw = match?.[1] ?? '';
    if (raw === '') return null;
    try {
        const decoded = decodeURIComponent(raw);
        return CONTROL_CHARACTERS.test(decoded) ? raw : decoded;
    } catch {
        // A stray `%`: what the page wrote is still the best answer.
        return raw;
    }
}

export function pageMenuTargets(params: PageMenuParams): PageMenuTarget[] {
    const targets: PageMenuTarget[] = [];
    if (params.linkURL !== '') targets.push('link');
    switch (params.mediaType) {
        case 'image':
        case 'canvas':
        case 'video':
        case 'audio':
            targets.push(params.mediaType);
            break;
        default:
            break;
    }
    if (params.isEditable) targets.push('field');
    else if (params.selectionText.trim() !== '') targets.push('selection');
    return targets.length === 0 ? ['page'] : targets;
}

function linkRows(url: string, actions: PageMenuActions): Rows {
    const email = emailAddress(url);
    if (email !== null) return [{ label: 'Copy Email Address', click: () => actions.copyText(email) }];
    return [
        ...(isOpenable(url)
            ? [
                  { label: 'Open Link in New Tab', click: () => actions.openInNewTab(url) },
                  { label: 'Open Link in Browser', click: () => actions.openInBrowser(url) }
              ]
            : []),
        { label: 'Copy Link', click: () => actions.copyText(url) }
    ];
}

function imageRows(params: PageMenuParams, state: PageMenuState, actions: PageMenuActions): Rows {
    const url = params.srcURL;
    // A canvas reports no image contents and no address, and copies all the same.
    const canvas = params.mediaType === 'canvas';
    const copy = {
        label: 'Copy Image',
        enabled: state.canCopyImage && (canvas || params.hasImageContents),
        click: () => actions.copyImage()
    };
    if (canvas || url === '') return [copy];
    return [
        ...(isOpenable(url) ? [{ label: 'Open Image in New Tab', click: () => actions.openInNewTab(url) }] : []),
        { label: 'Save Image As…', enabled: params.hasImageContents, click: () => actions.save(url) },
        copy,
        { label: 'Copy Image Address', click: () => actions.copyText(url) }
    ];
}

function playbackRows(params: PageMenuParams, actions: PageMenuActions): Rows {
    const flags = params.mediaFlags;
    return [
        {
            label: flags.isPaused ? 'Play' : 'Pause',
            enabled: !flags.inError,
            click: () => actions.media(flags.isPaused ? 'play' : 'pause')
        },
        {
            label: flags.isMuted ? 'Unmute' : 'Mute',
            enabled: flags.hasAudio,
            click: () => actions.media(flags.isMuted ? 'unmute' : 'mute')
        },
        {
            label: 'Loop',
            type: 'checkbox',
            checked: flags.isLooping,
            enabled: flags.canLoop,
            click: () => actions.media(flags.isLooping ? 'loop-off' : 'loop-on')
        },
        {
            label: 'Show Controls',
            type: 'checkbox',
            checked: flags.isControlsVisible,
            enabled: flags.canToggleControls,
            click: () => actions.media(flags.isControlsVisible ? 'controls-off' : 'controls-on')
        }
    ];
}

function mediaAddressRows(params: PageMenuParams, actions: PageMenuActions): Rows {
    const url = params.srcURL;
    // A streaming player's source is a `blob:` address that means nothing outside its page.
    if (!isOpenable(url)) return [];
    const kind = params.mediaType === 'video' ? 'Video' : 'Audio';
    return [
        { label: `Open ${kind} in New Tab`, click: () => actions.openInNewTab(url) },
        { label: `Copy ${kind} Address`, click: () => actions.copyText(url) }
    ];
}

/** The menu's groups, in order; the template is these with a separator between each. */
function groups(params: PageMenuParams, state: PageMenuState, actions: PageMenuActions): Rows[] {
    const targets = pageMenuTargets(params);
    const mac = state.platform === 'darwin';
    const flags = params.editFlags;
    const edit = (label: string, command: PageEditCommand, enabled: boolean): MenuItemConstructorOptions => ({
        label,
        enabled,
        click: () => actions.edit(command)
    });
    const list: Rows[] = [];

    if (targets.includes('link')) list.push(linkRows(params.linkURL, actions));
    if (targets.includes('image') || targets.includes('canvas')) list.push(imageRows(params, state, actions));
    if (targets.includes('video') || targets.includes('audio')) {
        list.push(playbackRows(params, actions), mediaAddressRows(params, actions));
    }
    if (targets.includes('field')) {
        list.push(
            [edit('Undo', 'undo', flags.canUndo), edit('Redo', 'redo', flags.canRedo)],
            [
                edit('Cut', 'cut', flags.canCut),
                edit('Copy', 'copy', flags.canCopy),
                edit('Paste', 'paste', flags.canPaste),
                edit('Paste and Match Style', 'pasteAndMatchStyle', flags.canPaste),
                edit('Select All', 'selectAll', flags.canSelectAll)
            ]
        );
    }
    if (targets.includes('selection')) list.push([edit('Copy', 'copy', flags.canCopy)]);

    // A password field reports its bullets as the selection, which is nothing to look up or speak.
    const readable = params.selectionText.trim() !== '' && params.formControlType !== 'input-password';
    if (mac && readable) {
        list.push([
            { label: lookUpLabel(params.selectionText), click: () => actions.lookUp() },
            { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] },
            { role: 'services' }
        ]);
    }

    if (targets.includes('page')) {
        const { url } = state;
        list.push(
            [
                { label: 'Back', enabled: state.canGoBack, click: () => actions.back() },
                { label: 'Forward', enabled: state.canGoForward, click: () => actions.forward() },
                { label: 'Reload', click: () => actions.reload() }
            ],
            [
                // A blank tab has no address to give away.
                ...(url === '' || url === 'about:blank'
                    ? []
                    : [{ label: 'Copy Page URL', click: () => actions.copyText(url) }]),
                ...(isOpenable(url)
                    ? [{ label: 'Open Page in Browser', click: () => actions.openInBrowser(url) }]
                    : [])
            ],
            [edit('Select All', 'selectAll', flags.canSelectAll)]
        );
    }

    list.push([{ label: 'Inspect Element', click: () => actions.inspect() }]);
    return list;
}

export function pageMenuTemplate(
    params: PageMenuParams,
    state: PageMenuState,
    actions: PageMenuActions
): MenuItemConstructorOptions[] {
    return groups(params, state, actions)
        .filter((rows) => rows.length > 0)
        .flatMap((rows, index): Rows => (index === 0 ? rows : [{ type: 'separator' }, ...rows]));
}

/**
 * The line `./tab.ts` logs, because a native menu cannot be seen from outside the process. It says
 * what KIND of thing was clicked and never which: an address or a selection is the person's.
 */
export function pageMenuLogLine(paneID: string, targets: readonly PageMenuTarget[]): string {
    return `web pane ${paneID}: right-click menu for ${targets.join(' + ')}`;
}

const MEDIA_STATEMENTS: Readonly<Record<PageMediaAction, string>> = {
    // `play()` rejects when the source cannot play; the page's own player shows that.
    play: 'el.play().catch(() => {});',
    pause: 'el.pause();',
    mute: 'el.muted = true;',
    unmute: 'el.muted = false;',
    'loop-on': 'el.loop = true;',
    'loop-off': 'el.loop = false;',
    'controls-on': 'el.controls = true;',
    'controls-off': 'el.controls = false;'
};

/**
 * The script that runs `action` on the clicked media element, in the frame it was clicked in.
 *
 * Electron has no `executeMediaPlayerActionAt`, so the element is found again from what the event
 * said: its address, and for a click in the top document (whose coordinates these are) the point.
 * Open shadow roots are searched too, since players are often custom elements. Of several with
 * that address, the last one under the point is the one painted on top. When that does not settle
 * it (two alike in a subframe, a player in a closed shadow root) nothing happens, because the
 * alternative is to start somebody else's video.
 *
 * It answers false rather than throwing: this runs in the page's own world, so an error's text is
 * the page's to choose, and a rejection would carry it into the shell log.
 *
 * `point` is in CSS pixels, so the caller divides the event's coordinates by the zoom factor.
 */
export function mediaActionScript(
    action: PageMediaAction,
    srcURL: string,
    point: { readonly x: number; readonly y: number } | null
): string {
    return `(() => {
    try {
        const src = ${JSON.stringify(srcURL)};
        const point = ${JSON.stringify(point)};
        const media = [];
        const visit = (root) => {
            for (const node of root.querySelectorAll('*')) {
                if (node instanceof HTMLMediaElement && node.currentSrc === src) media.push(node);
                if (node.shadowRoot) visit(node.shadowRoot);
            }
        };
        visit(document);
        const under = point === null ? [] : media.filter((node) => {
            const box = node.getBoundingClientRect();
            return point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;
        });
        const el = under.at(-1) ?? (media.length === 1 ? media[0] : undefined);
        if (el === undefined) return false;
        ${MEDIA_STATEMENTS[action]}
        return true;
    } catch {
        return false;
    }
})()`;
}

/**
 * The `Referer` for saving an image, or null for none. `downloadURL` sends none of its own, and a
 * host that refuses images without one then fails the save although the page shows the picture.
 *
 * Never more than the browser's default policy (`strict-origin-when-cross-origin`) would say, and
 * less when the page asked for less.
 */
export function downloadReferrer(frameURL: string, url: string, policy: string): string | null {
    let from: URL;
    let to: URL;
    try {
        from = new URL(frameURL);
        to = new URL(url);
    } catch {
        return null;
    }
    const web = (address: URL): boolean => address.protocol === 'http:' || address.protocol === 'https:';
    if (!web(from) || !web(to)) return null;
    if (policy === 'no-referrer') return null;
    if (from.protocol === 'https:' && to.protocol === 'http:') return null;
    const sameOrigin = from.origin === to.origin;
    if (!sameOrigin && policy === 'same-origin') return null;
    if (!sameOrigin || policy === 'origin' || policy === 'strict-origin') return `${from.origin}/`;
    from.username = '';
    from.password = '';
    from.hash = '';
    return from.href;
}
