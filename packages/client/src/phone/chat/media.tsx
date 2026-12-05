/**
 * Images and files in the chat: the image tile (a thumbnail, a tap target for the image viewer)
 * and the file card (a file the turn read, changed or created, a tap target for its viewer).
 *
 * Both are drawn at their final size before anything loads: a thumbnail's box comes from the
 * image's known width and height (§5.2, "so nothing jumps when they load"), and a card is a fixed
 * two-line block. The image itself loads lazily and decodes off the main thread (§5.7), and its
 * address comes from `ChatActions.imageSource`, so the tile never sees a transcript path or bytes.
 */

import { useState, type ReactElement, type ReactNode } from 'react';
import type { FileRef, ImageRef } from '@kelpi/core/transcript';

import { useChatActions } from './actions';
import { baseName, fileKind, folderOf, imageAlt, imageCaption, thumbBox, type ChatFileKind } from './format';
import { ChatGlyph, type ChatGlyphName } from './glyphs';
import { chatFont, chatStyle } from './style';

/** §5.2: thumbnails are at most 240 by 240 pt. */
export const THUMB_MAX_PX = 240;
/** A pasted image inside your bubble is drawn smaller, as the mockup's 168 pt. */
export const BUBBLE_THUMB_MAX_PX = 168;

export interface ImageTileProps {
    readonly image: ImageRef;
    readonly max?: number;
    /** Draw the caption ("Browser screenshot · 1280 × 800") under the tile. */
    readonly caption?: boolean;
}

/** A thumbnail: a fixed box at the image's aspect, the image lazy inside it, a button to open it. */
export function ImageTile(props: ImageTileProps): ReactElement {
    const actions = useChatActions();
    const { image } = props;
    const box = thumbBox(image, props.max ?? THUMB_MAX_PX);
    const src = actions.imageSource(image, 'thumb');
    const alt = imageAlt(image);
    // The route answers anything wrong with a plain 404 (a ref it cannot find, a revoked
    // device): the tile says the picture is not there rather than drawing the browser's icon.
    const [broken, setBroken] = useState<string | null>(null);
    return (
        <span className="inline-flex max-w-full flex-col items-start" data-chat-part="image">
            <button
                type="button"
                aria-label={`Open the image: ${alt}`}
                className="block max-w-full shrink-0 overflow-hidden rounded-[12px] border p-0"
                style={{ width: box.width, height: box.height, borderColor: chatStyle.thumbBorder, background: chatStyle.thumbFill }}
                onClick={() => actions.onOpenImage(image)}
            >
                {src === null ? (
                    <span role="img" aria-label={alt} className="block h-full w-full" />
                ) : broken === src ? (
                    <span role="img" aria-label={`${alt}, not available`} data-broken="true" className="flex h-full w-full items-center justify-center" style={{ color: chatStyle.dim }}>
                        <ChatGlyph name="image" size={22} weight={1.8} />
                    </span>
                ) : (
                    <img
                        src={src}
                        alt={alt}
                        width={box.width}
                        height={box.height}
                        loading="lazy"
                        decoding="async"
                        draggable={false}
                        className="block h-full w-full object-cover"
                        onError={() => setBroken(src)}
                    />
                )}
            </button>
            {props.caption === false ? null : (
                <span className="mt-[4px]" style={{ fontSize: chatFont(11.5), color: chatStyle.dim }}>
                    {imageCaption(image)}
                </span>
            )}
        </span>
    );
}

const KIND_GLYPH: Readonly<Record<ChatFileKind, ChatGlyphName>> = {
    doc: 'doc',
    table: 'table',
    image: 'image',
    code: 'code'
};

export function fileGlyph(kind: ChatFileKind): ChatGlyphName {
    return KIND_GLYPH[kind];
}

/** The tile with the file's kind on it (doc blue, table green, code violet, image ochre). */
export function FileTile(props: { readonly kind: ChatFileKind; readonly size?: number }): ReactElement {
    const size = props.size ?? 38;
    const colours = chatStyle.tiles[props.kind];
    return (
        <span aria-hidden className="flex shrink-0 items-center justify-center rounded-[10px]" style={{ width: size, height: size, background: colours.fill, color: colours.glyph }}>
            <ChatGlyph name={fileGlyph(props.kind)} size={Math.round(size * 0.5)} weight={1.9} />
        </span>
    );
}

export type FileCardAction = 'read' | 'edit' | 'new';

export interface FileCardProps {
    readonly file: FileRef;
    readonly action: FileCardAction;
    /** What happened, after the folder and the verb: "24 rows", "+12 −4", "42 lines". */
    readonly facts: ReactNode;
    /** The same facts in words, for the card's name ("12 lines added, 4 removed"). */
    readonly factsLabel: string;
    /** A tap on the card. Absent: it opens the file. */
    readonly onActivate?: (() => void) | undefined;
    /** The card toggles something (an edit card's diff): its state, for `aria-expanded`. */
    readonly expanded?: boolean | undefined;
}

const ACTION_WORD: Readonly<Record<FileCardAction, string>> = { read: 'Read', edit: 'Edited', new: 'New' };

/**
 * A file card (§5.2, 04-file-cards): the kind's tile, the name, and "folder · Verb · facts". A new
 * file is highlighted in the accent with an Open pill, since a file the agent just made is the one
 * a person most wants to look at.
 */
export function FileCard(props: FileCardProps): ReactElement {
    const actions = useChatActions();
    const kind = fileKind(props.file);
    const name = baseName(props.file.display);
    const folder = folderOf(props.file.display);
    const fresh = props.action === 'new';
    const verb = ACTION_WORD[props.action];
    const activate = props.onActivate ?? (() => actions.onOpenFile(props.file));
    const toggles = props.expanded !== undefined;
    const label = `${name}${folder === '' ? '' : ` in ${folder}`}, ${verb.toLowerCase()}${props.factsLabel === '' ? '' : `, ${props.factsLabel}`}. ${
        toggles ? (props.expanded === true ? 'Hide the diff.' : 'Show the diff.') : 'Open the file.'
    }`;
    return (
        <button
            type="button"
            data-chat-part="file-card"
            data-action={props.action}
            aria-label={label}
            aria-expanded={toggles ? props.expanded : undefined}
            className="flex min-h-[60px] w-full min-w-0 items-center gap-[11px] rounded-[14px] border px-[11px] py-[10px] text-left"
            style={{ borderColor: fresh ? chatStyle.cardNewBorder : chatStyle.cardBorder, background: fresh ? chatStyle.cardNew : chatStyle.card, color: chatStyle.rowStrong }}
            onClick={activate}
        >
            <FileTile kind={kind} />
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-semibold" style={{ fontSize: chatFont(14.5) }}>
                    {name}
                </span>
                <span className="truncate" style={{ fontSize: chatFont(12.5), color: chatStyle.secondary }}>
                    {folder === '' ? '' : `${folder} · `}
                    {verb}
                    {props.facts === null || props.facts === '' ? null : <> · {props.facts}</>}
                </span>
            </span>
            {fresh ? (
                <span
                    aria-hidden
                    className="flex h-[30px] shrink-0 items-center rounded-[15px] border px-[11px] font-semibold"
                    style={{ background: chatStyle.openPill, borderColor: chatStyle.openPillBorder, fontSize: chatFont(13) }}
                >
                    Open
                </span>
            ) : (
                <span aria-hidden style={{ color: chatStyle.chevron }}>
                    <ChatGlyph name={props.expanded === true ? 'chevron-down' : 'chevron-right'} size={15} />
                </span>
            )}
        </button>
    );
}

/**
 * "+2 −1" in green and red, or "+14" for a new file or a change that removed nothing (a "−0" is
 * noise), or "−3" for one that only removed.
 */
export function Delta(props: { readonly added: number; readonly removed: number | null }): ReactElement {
    const removed = props.removed === 0 ? null : props.removed;
    return (
        <span className="whitespace-nowrap" style={{ fontVariantNumeric: 'tabular-nums' }}>
            {props.added === 0 && removed !== null ? null : <span style={{ color: chatStyle.added }}>+{String(props.added)}</span>}
            {removed === null ? null : (
                <>
                    {props.added === 0 ? null : ' '}
                    <span style={{ color: chatStyle.removed }}>−{String(removed)}</span>
                </>
            )}
        </span>
    );
}
