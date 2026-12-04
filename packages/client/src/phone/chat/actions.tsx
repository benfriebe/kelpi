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
 *   onShowAll       "Show all 240 lines": the rest of an item from `transcript-item` (§3.2)
 *   onOpenSubagent  an Agent row's chevron: that thread's chat (§5.2, T8)
 *   onWatchTerminal "Watch in Terminal" in the working row (§5.3, C8)
 *   copyText        a code block's Copy, inside the tap (Safari requires it)
 *   openLink        a link in the agent's text, outside the app (§4 rule 7)
 */

import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from 'react';

import type { FileRef, ImageRef, ToolItem } from './model';

export type ShowAllPart = 'output' | 'diff' | 'input' | 'text';

export interface ChatActions {
    readonly imageSource: (image: ImageRef, size: 'thumb' | 'full') => string | null;
    readonly onOpenImage: (image: ImageRef) => void;
    readonly onOpenFile: (file: FileRef) => void;
    readonly onShowAll: (item: ToolItem, part: ShowAllPart) => void;
    readonly onOpenSubagent: (item: ToolItem) => void;
    readonly onWatchTerminal: () => void;
    readonly copyText: (text: string) => void;
    readonly openLink: (href: string) => void;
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
