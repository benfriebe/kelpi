/**
 * A file's kind as a small tile with its icon (task T9): the composer's file chips, the share
 * sheet's previews, and Chat's file chips in a sent bubble all draw it, in the colours Chat's file
 * cards use (`chat/style.ts` `tiles`: doc blue, table green, code violet, image ochre), plus red
 * for a PDF and a neutral tile for an archive or anything else.
 *
 * The paths are on the phone's 24 px grid with its stroke.
 */

import type { ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import { chatStyle } from '../chat/style';
import { mix } from '../session/palette';
import { phoneStyle } from '../style';
import type { AttachFileKind } from './kinds';

const PATHS: Readonly<Record<AttachFileKind, string>> = {
    // A page with its corner turned and two lines of text.
    pdf: 'M7 3h7l5 5v13H7zM14 3v5h5M9.5 13h5M9.5 16.5h3.5',
    // A page of lines: text, notes, code.
    text: 'M5 4h14v16H5zM9 9h6M9 13h6M9 17h3',
    // A grid.
    csv: 'M4 5h16v14H4zM4 10h16M4 15h16M10 5v14',
    // A box with a zip down its middle.
    archive: 'M5 3h14v18H5zM12 3v2M12 7v2M12 11v2M10.5 15h3v3h-3z',
    // A picture: a frame, hills and the sun.
    image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01',
    // A page with its corner turned.
    other: 'M7 3h7l5 5v13H7zM14 3v5h5'
};

function colours(kind: AttachFileKind): { readonly fill: string; readonly glyph: string } {
    switch (kind) {
        case 'pdf':
            return { fill: mix(phoneStyle.error, 14, tokens.windowBackground), glyph: mix(phoneStyle.error, 80, tokens.textPrimary) };
        case 'text':
            return chatStyle.tiles.code;
        case 'csv':
            return chatStyle.tiles.table;
        case 'image':
            return chatStyle.tiles.image;
        case 'archive':
        case 'other':
            return { fill: mix(tokens.textPrimary, 10, tokens.windowBackground), glyph: tokens.textSecondary };
    }
}

export function FileKindTile(props: { readonly kind: AttachFileKind; readonly size?: number }): ReactElement {
    const size = props.size ?? 34;
    const { fill, glyph } = colours(props.kind);
    const icon = Math.round(size * 0.55);
    return (
        <span aria-hidden data-file-kind={props.kind} className="flex shrink-0 items-center justify-center rounded-[9px]" style={{ width: size, height: size, background: fill, color: glyph }}>
            <svg width={icon} height={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                <path d={PATHS[props.kind]} />
            </svg>
        </span>
    );
}
