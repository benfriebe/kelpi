/**
 * The chat's glyphs: the phone's own set (`phone/glyphs.tsx`) plus the few only the chat draws,
 * on the same 24 px grid with the same stroke.
 *
 * The chat-only paths are the mockups' (`phase2/prototype/01-claude-chat.html`'s symbol sheet).
 * They are kept here rather than added to `phone/glyphs.tsx`, as `session/glyphs.tsx` keeps the
 * composer's, so this directory can be built beside the shell without editing a shared file; they
 * can fold into the shell's set when Chat is wired in.
 */

import type { ReactElement } from 'react';

import { PhoneGlyph, type PhoneGlyphName } from '../glyphs';

type ChatOnlyGlyph = 'bulb' | 'code' | 'copy' | 'arrow-down' | 'share';

export type ChatGlyphName = PhoneGlyphName | ChatOnlyGlyph;

const CHAT_PATHS: Readonly<Record<ChatOnlyGlyph, string>> = {
    bulb: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0 0 12 3z',
    code: 'M8 8l-4 4 4 4M16 8l4 4-4 4',
    copy: 'M9 9h10v11H9zM5 15V4h10',
    'arrow-down': 'M12 5v14M5 12l7 7 7-7',
    share: 'M12 3v12M8 7l4-4 4 4M5 12v8h14v-8'
};

function isChatOnly(name: ChatGlyphName): name is ChatOnlyGlyph {
    return Object.hasOwn(CHAT_PATHS, name);
}

export function ChatGlyph(props: { readonly name: ChatGlyphName; readonly size?: number; readonly weight?: number }): ReactElement {
    const size = props.size ?? 15;
    if (!isChatOnly(props.name)) return <PhoneGlyph name={props.name} size={size} weight={props.weight ?? 2} />;
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={props.weight ?? 2}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="shrink-0"
            data-glyph={props.name}
            aria-hidden
        >
            <path d={CHAT_PATHS[props.name]} />
        </svg>
    );
}

/** A running row's spinner: a ring with a quarter drawn bright, turning unless motion is reduced. */
export function ChatSpinner(props: { readonly size?: number }): ReactElement {
    const size = props.size ?? 13;
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" className="kelpi-chat-spin shrink-0" aria-hidden data-glyph="spinner">
            <path d="M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18" opacity={0.25} />
            <path d="M12 3a9 9 0 0 1 9 9" />
        </svg>
    );
}
