/**
 * What a tap in the chat asks of the screen around it, as one context rather than props threaded
 * through every part.
 *
 * The parts are not wired to any daemon in this task (T3): every action here is a callback the
 * Chat view (T5) and the file viewers (T6) will fill in. The defaults do the harmless thing, so a
 * part rendered on its own (a test, the lab) works: a link opens in a new browsing context, Copy
 * uses the clipboard, and everything that needs the daemon does nothing.
 *
 *   imageSource     an `ImageRef` to a URL (the daemon's `/transcript-assets/…` route, §3.4); null
 *                   draws the tile's empty frame at the image's size
 *   onOpenImage     a thumbnail was tapped: the image viewer (§5.2, T5)
 *   onOpenFile      a file card, a diff's header, a Files changed chip: the viewer (C5, T6)
 *   onShowAll       "Show all 240 lines": the rest of an item from `transcript-item` (§3.2); the
 *                   Chat view (T5) fetches it and hands the result back as a `FullPart` below
 *   onOpenSubagent  an Agent row's chevron: that thread's chat (§5.2, T8)
 *   onWatchTerminal "Watch in Terminal" in the working row (§5.3, C8)
 *   copyText        a code block's Copy, inside the tap (Safari requires it)
 *   openLink        a link in the agent's text, outside the app (§4 rule 7)
 *   onOpenImagePane the image viewer's "Image pane" (C5, T6); left out, the viewer offers none
 *
 * The rest of an item that "Show all" fetched (`FullPart`) travels in a context of its own, read
 * only by the three parts that can show it (the opened output, the diff, the agent's text), so a
 * fetch landing re-renders those and nothing else.
 */

import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from 'react';

import type { AgentTextItem, Diff, FileRef, ImageRef, ToolItem } from '@kelpi/core/transcript';

export type ShowAllPart = 'output' | 'diff' | 'input' | 'text';

/** An item whose rest "Show all" can ask for: a tool's output, input or diff, the agent's text. */
export type ShowAllItem = ToolItem | AgentTextItem;

/**
 * What "Show all" brought back for one item's part (`transcript-item`, §3.2): loading, the text
 * (capped at 256 KB by the daemon, `truncated` past it), the whole diff, or why it failed.
 */
export type FullPart =
    | { readonly state: 'loading' }
    | { readonly state: 'text'; readonly text: string; readonly truncated: boolean }
    | { readonly state: 'diff'; readonly diff: Diff }
    | { readonly state: 'error'; readonly message: string };

/** The key a fetched part is kept under. */
export function fullPartKey(itemID: string, part: ShowAllPart): string {
    return `${itemID}:${part}`;
}

export interface ChatActions {
    readonly imageSource: (image: ImageRef, size: 'thumb' | 'full') => string | null;
    readonly onOpenImage: (image: ImageRef) => void;
    /**
     * `line`: where to open it, when the part knows (a diff's header: its first change). A Read's
     * card needs none: its `FileRef.lines` says where the Read started.
     */
    readonly onOpenFile: (file: FileRef, line?: number | null) => void;
    readonly onShowAll: (item: ShowAllItem, part: ShowAllPart) => void;
    readonly onOpenSubagent: (item: ToolItem) => void;
    readonly onWatchTerminal: () => void;
    readonly copyText: (text: string) => void;
    readonly openLink: (href: string) => void;
    readonly onOpenImagePane?: ((image: ImageRef) => void) | undefined;
}

function defaultCopy(text: string): void {
    void globalThis.navigator?.clipboard?.writeText(text).catch(() => undefined);
}

function defaultOpenLink(href: string): void {
    globalThis.open?.(href, '_blank', 'noopener,noreferrer');
}

export const DEFAULT_CHAT_ACTIONS: ChatActions = {
    imageSource: () => null,
    onOpenImage: () => undefined,
    onOpenFile: () => undefined,
    onShowAll: () => undefined,
    onOpenSubagent: () => undefined,
    onWatchTerminal: () => undefined,
    copyText: defaultCopy,
    openLink: defaultOpenLink
};

const ChatActionsContext = createContext<ChatActions>(DEFAULT_CHAT_ACTIONS);

export function ChatActionsProvider(props: { readonly actions: Partial<ChatActions> | undefined; readonly children: ReactNode }): ReactElement {
    // One value per `actions` object, so a list re-rendering for a new item does not re-render
    // every part that only reads the actions.
    const value = useMemo(() => (props.actions === undefined ? DEFAULT_CHAT_ACTIONS : { ...DEFAULT_CHAT_ACTIONS, ...props.actions }), [props.actions]);
    return <ChatActionsContext.Provider value={value}>{props.children}</ChatActionsContext.Provider>;
}

export function useChatActions(): ChatActions {
    return useContext(ChatActionsContext);
}

const NO_FULL_PARTS: ReadonlyMap<string, FullPart> = new Map();
const ChatFullPartsContext = createContext<ReadonlyMap<string, FullPart>>(NO_FULL_PARTS);

export function ChatFullPartsProvider(props: { readonly parts: ReadonlyMap<string, FullPart> | undefined; readonly children: ReactNode }): ReactElement {
    return <ChatFullPartsContext.Provider value={props.parts ?? NO_FULL_PARTS}>{props.children}</ChatFullPartsContext.Provider>;
}

/** The rest of `itemID`'s `part`, once "Show all" has asked for it. */
export function useFullPart(itemID: string, part: ShowAllPart): FullPart | undefined {
    return useContext(ChatFullPartsContext).get(fullPartKey(itemID, part));
}
