/**
 * The chat's smaller parts (§5.2): your bubble, another agent's bubble, the thinking row, the
 * folds, notices, the files-changed strip, the working row and the pending permission card. The
 * tool row, the diff and the agent's text have files of their own (`ToolRow.tsx`, `DiffBlock.tsx`,
 * `markdown.tsx`).
 *
 * Every part that does something on a tap is a real button with a name (§5.6), and every fold
 * says whether it is open with `aria-expanded`. Sizes follow the mockups (`phase2/prototype/
 * chat.css`) in the chat's type scale (`chatFont`), and targets never go under 44 pt: a part drawn
 * shorter than that (a 32 pt fold, a 36 pt row) keeps a 44 pt button and gives the difference back
 * with a negative margin, so the rhythm of the mockup holds.
 */

import { memo, useId, type ReactElement } from 'react';
import type { NoticeItem, PeerItem, PromptItem, ThinkingItem, ToolItem, TurnEndItem } from '@kelpi/core/transcript';

import { useChatActions } from './actions';
import { LiveTime } from './clock';
import { DiffBlock } from './DiffBlock';
import { agentWord, baseName, changeWords, commandFilesLabel, fileKind, folderOf, formatDuration, plural, spokenDuration, thumbBox, type ChatAgent } from './format';
import { ChatGlyph } from './glyphs';
import { commandFilesKey, FILES_STRIP_CAP, filesMoreKey, type ChangedFile, type FilesRowFields } from './layout';
import { BUBBLE_THUMB_MAX_PX, Delta, ImageTile, fileGlyph } from './media';
import { CHAT_MONO_STYLE, chatFont, chatStyle } from './style';
import { promptParts, type ChatFileChip, type ChatSendPhoto } from './sends';
import { FileKindTile } from '../attach/FileKindTile';
import { formatBytes } from '../attach/kinds';
import { summaryParts, toolKindWord } from './tool-facts';

// ── Your bubble ──────────────────────────────────────────────────────────────────────────

/**
 * The files a message carried (T9), one chip each inside your bubble: the kind's icon, the name,
 * and the size where the phone knows it. The name is the chip's only text, so Find and Copy all
 * read what `shownPromptText` says; the size is drawn from `data-size` by CSS, never as text.
 */
function FileChips(props: { readonly files: readonly ChatFileChip[] }): ReactElement | null {
    if (props.files.length === 0) return null;
    return (
        <div data-chat-part="file-chips" className="flex max-w-full flex-col gap-[5px]">
            {props.files.map((file, index) => {
                const size = file.bytes === null ? '' : formatBytes(file.bytes);
                return (
                    <span
                        key={index}
                        role="img"
                        aria-label={`File: ${file.name}${size === '' ? '' : `, ${size}`}`}
                        data-chat-part="file-chip"
                        data-kind={file.kind}
                        className="flex min-w-0 items-center gap-[8px] rounded-[12px] border px-[8px] py-[6px]"
                        style={{ borderColor: chatStyle.thumbBorder, background: chatStyle.thumbFill, minWidth: 168 }}
                    >
                        <FileKindTile kind={file.kind} size={30} />
                        <span className="flex min-w-0 flex-1 flex-col text-left">
                            <span className="truncate font-semibold" style={{ fontSize: chatFont(13.5), lineHeight: 1.3 }}>
                                {file.name}
                            </span>
                            {size === '' ? null : (
                                <span
                                    aria-hidden
                                    data-size={size}
                                    className="after:content-[attr(data-size)]"
                                    style={{ fontSize: chatFont(11.5), lineHeight: 1.3, color: chatStyle.secondary }}
                                />
                            )}
                        </span>
                    </span>
                );
            })}
        </div>
    );
}

/**
 * Your prompt (§5.2): a bubble on the right, the accent mixed down, at most 82% wide, with pasted
 * images as thumbnails above the text. A queued message is a dashed bubble until the agent takes
 * it; a slash command is a chip; a `!` shell line is a command in the terminal font.
 */
export const PromptBubble = memo(function PromptBubble(props: { readonly item: PromptItem; readonly agent: ChatAgent }): ReactElement {
    const { item } = props;
    if (item.origin === 'command') return <CommandChip text={item.text} />;
    if (item.origin === 'shell') {
        return (
            <div data-chat-part="prompt" data-origin="shell" className="flex max-w-[82%] self-end rounded-[14px] px-[12px] py-[7px]" style={{ background: chatStyle.bubble }}>
                <span className="sr-only">You ran: </span>
                <code className="break-all whitespace-pre-wrap" style={{ ...CHAT_MONO_STYLE, fontSize: chatFont(13), color: chatStyle.bubbleText }}>
                    <span aria-hidden style={{ color: chatStyle.secondary }}>
                        !{' '}
                    </span>
                    {item.text}
                </code>
            </div>
        );
    }
    const waiting = item.queued === 'waiting';
    const images = item.images;
    const single = images.length === 1 ? images[0] : undefined;
    // With the pictures drawn, the agents' `[Image #1]` placeholders say nothing more (§5.5); the
    // paths of files the phone uploaded are drawn as file chips (T9). Find and Copy all read the
    // same (`shownPromptText`).
    const { files, words } = promptParts(item);
    const attached = images.length > 0 || files.length > 0;
    return (
        <div data-chat-part="prompt" data-origin={item.origin} data-queued={item.queued ?? 'no'} className="flex max-w-[82%] flex-col items-end self-end">
            <div
                className="flex max-w-full flex-col gap-[5px] rounded-[18px] rounded-br-[6px]"
                style={{
                    background: waiting ? 'transparent' : chatStyle.bubble,
                    border: waiting ? `1.5px dashed ${chatStyle.cardNewBorder}` : undefined,
                    padding: attached ? '5px 5px 9px' : '9px 13px',
                    color: chatStyle.bubbleText
                }}
            >
                {images.length === 0 ? null : (
                    <div className="flex flex-wrap gap-[5px]">
                        {images.map((image) => (
                            <ImageTile key={image.ref} image={image} max={images.length === 1 ? BUBBLE_THUMB_MAX_PX : 96} caption={false} />
                        ))}
                    </div>
                )}
                <FileChips files={files} />
                {words === '' ? null : (
                    <p className="m-0 break-words whitespace-pre-wrap" style={{ fontSize: chatFont(15), lineHeight: 1.4, padding: attached ? '1px 8px 0' : 0, overflowWrap: 'anywhere' }}>
                        <span className="sr-only">You said: </span>
                        {words}
                    </p>
                )}
            </div>
            {waiting ? (
                <span className="mt-[3px]" style={{ fontSize: chatFont(11.5), color: chatStyle.dim }}>
                    Queued · {agentWord(props.agent)} reads it at its next step
                </span>
            ) : single !== undefined ? (
                <span className="mt-[3px]" style={{ fontSize: chatFont(11.5), color: chatStyle.dim }}>
                    {single.source === 'Pasted' ? 'Pasted image' : single.source}
                    {single.width === null || single.height === null ? '' : ` · ${String(single.width)} × ${String(single.height)}`}
                </span>
            ) : images.length > 1 ? (
                <span className="mt-[3px]" style={{ fontSize: chatFont(11.5), color: chatStyle.dim }}>
                    {plural(images.length, 'image')}
                </span>
            ) : null}
        </div>
    );
});

/**
 * A message the dock sent that the transcript has not shown yet (§5.4, `sends.ts`): your bubble,
 * a little quieter, marked "Sending…" and then "Sent" until the agent's own record of it takes its
 * place.
 */
export const SendingBubble = memo(function SendingBubble(props: {
    readonly text: string;
    readonly phase: 'sending' | 'sent';
    /** The photos that went with it (§5.5), drawn from the phone's own thumbnails. */
    readonly photos?: readonly ChatSendPhoto[] | undefined;
    /** The files that went with it (T9), as chips with their names and sizes. */
    readonly files?: readonly ChatFileChip[] | undefined;
}): ReactElement {
    const photos = props.photos ?? [];
    const files = props.files ?? [];
    const attached = photos.length > 0 || files.length > 0;
    return (
        <div data-chat-part="sending" data-phase={props.phase} data-photos={photos.length} data-files={files.length} className="flex max-w-[82%] flex-col items-end self-end">
            <div
                className="flex max-w-full flex-col gap-[5px] rounded-[18px] rounded-br-[6px]"
                style={{ background: chatStyle.sendingBubble, color: chatStyle.bubbleText, padding: attached ? '5px 5px 9px' : '9px 13px' }}
            >
                {photos.length === 0 ? null : (
                    <div className="flex flex-wrap gap-[5px]">
                        {photos.map((photo, index) => {
                            const box = thumbBox(photo, photos.length === 1 ? BUBBLE_THUMB_MAX_PX : 96);
                            return (
                                <span
                                    key={index}
                                    role="img"
                                    aria-label={`Photo ${String(index + 1)}, ${String(photo.width)} by ${String(photo.height)}`}
                                    data-chat-part="sending-photo"
                                    className="block shrink-0 overflow-hidden rounded-[12px] border"
                                    style={{ width: box.width, height: box.height, borderColor: chatStyle.thumbBorder, background: chatStyle.thumbFill }}
                                >
                                    {photo.thumb === '' ? null : <img src={photo.thumb} alt="" width={box.width} height={box.height} draggable={false} className="block h-full w-full object-cover" />}
                                </span>
                            );
                        })}
                    </div>
                )}
                <FileChips files={files} />
                {props.text === '' ? null : (
                    <p className="m-0 break-words whitespace-pre-wrap" style={{ fontSize: chatFont(15), lineHeight: 1.4, padding: attached ? '1px 8px 0' : 0, overflowWrap: 'anywhere' }}>
                        <span className="sr-only">You said: </span>
                        {props.text}
                    </p>
                )}
            </div>
            <span className="mt-[3px]" role="status" style={{ fontSize: chatFont(11.5), color: chatStyle.dim }}>
                {props.phase === 'sending' ? 'Sending…' : 'Sent'}
            </span>
        </div>
    );
});

function CommandChip(props: { readonly text: string }): ReactElement {
    return (
        <div data-chat-part="command" className="flex h-[26px] max-w-[82%] items-center self-end rounded-[13px] border px-[10px]" style={{ borderColor: chatStyle.chipBorder, background: chatStyle.chipFill }}>
            <span className="sr-only">You ran the command </span>
            <code className="truncate" style={{ ...CHAT_MONO_STYLE, fontSize: chatFont(12.5), color: chatStyle.chipText }}>
                {props.text}
            </code>
        </div>
    );
}

/** Another agent's message (§5.2): a left bubble with the sender's name above it. */
export const PeerBubble = memo(function PeerBubble(props: { readonly item: PeerItem }): ReactElement {
    return (
        <div data-chat-part="peer" className="flex max-w-[82%] flex-col items-start self-start">
            <span className="mb-[3px] font-semibold" style={{ fontSize: chatFont(11.5), color: chatStyle.secondary }}>
                {props.item.from}
            </span>
            <p
                className="m-0 rounded-[18px] rounded-bl-[6px] border px-[13px] py-[9px] break-words whitespace-pre-wrap"
                style={{ fontSize: chatFont(15), lineHeight: 1.4, background: chatStyle.card, borderColor: chatStyle.cardBorder, color: chatStyle.text, overflowWrap: 'anywhere' }}
            >
                <span className="sr-only">{props.item.from} said: </span>
                {props.item.text}
            </p>
        </div>
    );
});

// ── Thinking ─────────────────────────────────────────────────────────────────────────────

/**
 * C7: thinking is one dim row, "Thought for 12s", closed. Opened, the summary text when the
 * transcript has any; with none (only a signature, or encrypted content) the row opens nothing,
 * so it is not a button.
 */
export const ThinkingRow = memo(function ThinkingRow(props: { readonly item: ThinkingItem; readonly open: boolean; readonly onToggle: (key: string, open: boolean) => void }): ReactElement {
    const { item, open } = props;
    const words = item.durationMs === null ? 'Thought' : `Thought for ${formatDuration(item.durationMs)}`;
    const hasText = item.text !== null && item.text.trim() !== '';
    const content = (
        <>
            <span aria-hidden className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[7px]" style={{ background: chatStyle.tile, color: chatStyle.tileGlyph }}>
                <ChatGlyph name="bulb" size={13} weight={2.2} />
            </span>
            <span className="min-w-0 flex-1 truncate">{words}</span>
            {hasText ? (
                <span aria-hidden style={{ color: chatStyle.chevron }}>
                    <ChatGlyph name={open ? 'chevron-down' : 'chevron-right'} size={13} weight={2.2} />
                </span>
            ) : null}
        </>
    );
    const className = 'flex min-h-[44px] w-full min-w-0 items-center gap-[9px] text-left';
    const style = { fontSize: chatFont(13.5), color: chatStyle.rowText, marginBlock: -4 };
    return (
        <div data-chat-part="thinking" className="flex flex-col">
            {hasText ? (
                <button type="button" className={className} style={style} aria-expanded={open} onClick={() => props.onToggle(item.id, !open)}>
                    {content}
                </button>
            ) : (
                <div className={className} style={style}>
                    {content}
                </div>
            )}
            {open && hasText ? (
                <p className="mt-[4px] mb-[2px] border-l-2 pl-[10px] whitespace-pre-wrap" style={{ marginLeft: 11, fontSize: chatFont(13), lineHeight: 1.5, color: chatStyle.secondary, borderColor: chatStyle.foldRule }}>
                    {item.text}
                </p>
            ) : null}
        </div>
    );
});

// ── Folds ────────────────────────────────────────────────────────────────────────────────

/** What an interrupted or failed turn adds to its Worked row, after `separator`. */
function outcomeWords(end: TurnEndItem, separator = ' · '): string {
    return end.outcome === 'interrupted' ? `${separator}stopped` : end.outcome === 'error' ? `${separator}ended in an error` : '';
}

/** "Worked 9m · 14 steps", and what an interrupted or failed turn adds to it. Never "0 steps". */
export function workedWords(end: TurnEndItem): { readonly lead: string; readonly rest: string } {
    const steps = end.steps > 0 ? ` · ${plural(end.steps, 'step')}` : '';
    return { lead: `Worked ${formatDuration(end.durationMs)}`, rest: `${steps}${outcomeWords(end)}` };
}

/**
 * A quiet Worked line's words: "Worked 6s" for a turn with nothing to unfold, and "Worked 23s · 5
 * steps" for the newest finished turn's summary at its end, which says its `steps` (nothing when
 * there are none, so never "0 steps"), and then what an interrupted or failed turn adds.
 */
export function durationWords(end: TurnEndItem, steps = 0): string {
    const count = steps > 0 ? ` · ${plural(steps, 'step')}` : '';
    return `Worked ${formatDuration(end.durationMs)}${count}${outcomeWords(end)}`;
}

/** The same line as a screen reader says it, in plain words: "Worked 23 seconds, 5 steps". */
export function spokenDurationWords(end: TurnEndItem, steps = 0): string {
    const count = steps > 0 ? `, ${plural(steps, 'step')}` : '';
    return `Worked ${spokenDuration(end.durationMs)}${count}${outcomeWords(end, ', ')}`;
}

/**
 * "2 earlier steps: read grazing.js, searched for "feedOnOffer"" (§2.3, the newest turn's fold).
 * Open, the steps themselves show under it, so it says only how many ("2 earlier steps").
 */
export function earlierWords(steps: number, summaries: readonly string[], open = false): string {
    const head = `${plural(steps, 'earlier step')}`;
    if (summaries.length === 0 || open) return head;
    const named = summaries.map((summary) => summary.charAt(0).toLowerCase() + summary.slice(1));
    return `${head}: ${named.join(', ')}`;
}

export interface FoldRowProps {
    /** The row's key: what stays under the finger when it is tapped (`holdRow`). */
    readonly rowKey: string;
    /** The key its open state is kept under: its turn's (`worked:<turn>`), "N earlier steps" too. */
    readonly fold: string;
    readonly variant: 'worked' | 'earlier';
    readonly open: boolean;
    readonly end: TurnEndItem | null;
    readonly steps: number;
    readonly summaries: readonly string[];
    readonly onToggle: (key: string, open: boolean, hold?: string) => void;
}

/**
 * A fold (§5.2 "Folds"): a button with `aria-expanded`, a chevron, the words and a rule to the
 * edge. Its open state is the list's, per fold, for the phone's session. An earlier turn's Worked
 * row, under its prompt, opens what it holds directly below it. The newest turn's only fold is "N
 * earlier steps", kept under its turn's key, so it is still open when the turn becomes an earlier
 * one (`layout.ts`). The row tapped is the one held in place.
 */
export const FoldRow = memo(function FoldRow(props: FoldRowProps): ReactElement {
    const worked = props.variant === 'worked' && props.end !== null ? workedWords(props.end) : null;
    return (
        <button
            type="button"
            data-chat-part="fold"
            data-variant={props.variant}
            aria-expanded={props.open}
            className="flex min-h-[44px] w-full min-w-0 items-center gap-[7px] text-left"
            style={{ fontSize: chatFont(13), color: chatStyle.foldText, marginBlock: -6 }}
            onClick={() => props.onToggle(props.fold, !props.open, props.rowKey)}
        >
            <span aria-hidden className="flex w-[15px] shrink-0 justify-center">
                <ChatGlyph name={props.open ? 'chevron-down' : 'chevron-right'} size={13} weight={2.2} />
            </span>
            {worked === null ? (
                <span className="line-clamp-2 min-w-0">{earlierWords(props.steps, props.summaries, props.open)}</span>
            ) : (
                <span className="shrink-0">
                    <span className="font-semibold" style={{ color: chatStyle.foldStrong }}>
                        {worked.lead}
                    </span>
                    {worked.rest}
                </span>
            )}
            <span aria-hidden className="h-px min-w-[16px] flex-1" style={{ background: chatStyle.foldRule }} />
        </button>
    );
});

/**
 * A quiet Worked line (`layout.ts`), not a fold: no chevron, not a button, no `aria-expanded`.
 * Dimmer than a fold's words and never bold, so it does not read as one. Two lines are drawn so:
 *
 *   - a turn with nothing to unfold says how long it took ("Worked 6s") where its fold would be;
 *   - the newest finished turn sums itself up at its end, above its files: how long it took and,
 *     when it has steps, how many ("Worked 23s · 5 steps"). Its steps open from "N earlier
 *     steps", where they appear, not from here (the owner's report of 2026-12-05: a tap on this
 *     line opened steps far above it, off screen).
 *
 * A screen reader hears it as plain words ("Worked 23 seconds, 5 steps"), not "23s".
 */
export const DurationLine = memo(function DurationLine(props: { readonly end: TurnEndItem; readonly steps: number }): ReactElement {
    return (
        <p data-chat-part="duration" className="m-0 flex min-h-[32px] w-full min-w-0 items-center gap-[7px]" style={{ fontSize: chatFont(13), color: chatStyle.dim }}>
            <span aria-hidden className="shrink-0">
                {durationWords(props.end, props.steps)}
            </span>
            <span className="sr-only">{spokenDurationWords(props.end, props.steps)}</span>
            <span aria-hidden className="h-px min-w-[16px] flex-1" style={{ background: chatStyle.foldRule }} />
        </p>
    );
});

// ── Notices ──────────────────────────────────────────────────────────────────────────────

/**
 * Notices (§5.2): centred, dim and small. A compaction offers its summary, an away summary is a
 * card titled "While you were away", an API error is red, and a slash command is your chip.
 */
export const NoticeRow = memo(function NoticeRow(props: { readonly item: NoticeItem; readonly open: boolean; readonly onToggle: (key: string, open: boolean) => void }): ReactElement {
    const { item, open } = props;
    const detailKey = `detail:${item.id}`;
    if (item.notice === 'slash-command') return <CommandChip text={item.text} />;
    if (item.notice === 'away-summary') {
        // §5.2: a card titled "While you were away" whose body is the recap itself. The normaliser
        // keeps the recap as the notice's `detail` (its `text` is the title); a long one shows its
        // first lines and Show more.
        const recap = item.detail ?? (item.text === AWAY_TITLE ? '' : item.text);
        const long = recap.length > AWAY_FOLD_CHARS || recap.split('\n').length > AWAY_FOLD_LINES;
        const shown = long && !open ? awayExcerpt(recap) : recap;
        return (
            <section data-chat-part="notice" data-notice={item.notice} aria-label={AWAY_TITLE} className="rounded-[14px] border px-[12px] py-[10px]" style={{ borderColor: chatStyle.cardBorder, background: chatStyle.card }}>
                <h3 className="m-0 font-bold tracking-[0.04em] uppercase" style={{ fontSize: chatFont(11.5), color: chatStyle.dim }}>
                    {AWAY_TITLE}
                </h3>
                {shown === '' ? null : (
                    <p data-chat-part="away-recap" className="mt-[5px] mb-0 whitespace-pre-wrap" style={{ fontSize: chatFont(14), lineHeight: 1.45, color: chatStyle.text }}>
                        {shown}
                    </p>
                )}
                {long ? <DetailToggle open={open} onToggle={() => props.onToggle(detailKey, !open)} label="Show more" /> : null}
            </section>
        );
    }
    const error = item.notice === 'api-error';
    const glyph = error ? 'alert' : item.notice === 'background-task' ? 'check' : item.notice === 'edited-by-you' ? 'pencil' : null;
    return (
        <div data-chat-part="notice" data-notice={item.notice} className="flex flex-col items-center">
            <div className="flex max-w-full items-center justify-center gap-[7px] py-[2px] text-center" style={{ fontSize: chatFont(12), color: error ? chatStyle.errorLine : chatStyle.dim }}>
                {item.notice === 'new-session' ? <span aria-hidden className="h-px w-[28px]" style={{ background: chatStyle.foldRule }} /> : null}
                {glyph === null ? null : (
                    <span aria-hidden>
                        <ChatGlyph name={glyph} size={12} />
                    </span>
                )}
                <span className="min-w-0">{item.text}</span>
                {item.detail === undefined ? null : (
                    <button
                        type="button"
                        aria-expanded={open}
                        className="-my-[12px] flex min-h-[44px] shrink-0 items-center px-[4px] font-semibold"
                        style={{ color: chatStyle.accent }}
                        onClick={() => props.onToggle(detailKey, !open)}
                    >
                        {item.notice === 'compacted' ? (open ? 'Hide summary' : 'Show summary') : open ? 'Hide' : 'Show'}
                    </button>
                )}
                {item.notice === 'new-session' ? <span aria-hidden className="h-px w-[28px]" style={{ background: chatStyle.foldRule }} /> : null}
            </div>
            {open && item.detail !== undefined ? <Detail text={item.detail} /> : null}
        </div>
    );
});

const AWAY_TITLE = 'While you were away';
/** A recap longer than this shows its start and Show more. */
const AWAY_FOLD_CHARS = 480;
const AWAY_FOLD_LINES = 6;

/** The start of a long recap: its first lines, cut at a word, with an ellipsis. */
function awayExcerpt(recap: string): string {
    const lines = recap.split('\n').slice(0, AWAY_FOLD_LINES).join('\n');
    if (lines.length <= AWAY_FOLD_CHARS) return `${lines.trimEnd()}…`;
    const cut = lines.slice(0, AWAY_FOLD_CHARS);
    const space = cut.lastIndexOf(' ');
    return `${(space > AWAY_FOLD_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function DetailToggle(props: { readonly open: boolean; readonly onToggle: () => void; readonly label: string }): ReactElement {
    return (
        <button type="button" aria-expanded={props.open} className="-mb-[10px] flex min-h-[44px] items-center font-semibold" style={{ color: chatStyle.accent, fontSize: chatFont(12.5) }} onClick={props.onToggle}>
            {props.open ? 'Show less' : props.label}
        </button>
    );
}

function Detail(props: { readonly text: string }): ReactElement {
    return (
        <p className="mt-[6px] mb-0 w-full rounded-[10px] border px-[11px] py-[8px] text-left whitespace-pre-wrap" style={{ fontSize: chatFont(13), lineHeight: 1.5, color: chatStyle.secondary, borderColor: chatStyle.blockBorder, background: chatStyle.blockFill }}>
            {props.text}
        </p>
    );
}

// ── Files changed ────────────────────────────────────────────────────────────────────────

/** What a changed file says after its name: "new", "deleted", "+3 −1", or nothing when not known. */
function ChangeMark(props: { readonly changed: ChangedFile }): ReactElement | null {
    const { changed } = props;
    if (changed.change === 'create') return <span style={{ color: chatStyle.added }}>new</span>;
    if (changed.change === 'delete') return <span style={{ color: chatStyle.removed }}>deleted</span>;
    return changed.lines === null ? null : <Delta added={changed.lines.added} removed={changed.lines.removed} />;
}

/** A tap that opens a file's name: "grazing.js, 3 lines added, 1 removed. Open the file." */
function openLabel(changed: ChangedFile, where: string): string {
    const words = changeWords(changed);
    return `${baseName(changed.file.display)}${where}${words === '' ? '' : `, ${words}`}. Open the file.`;
}

/** The strip's chip: 30 pt drawn, a 44 pt target. */
const CHIP_CLASS = 'flex h-[30px] max-w-full items-center gap-[6px] rounded-[15px] border pr-[10px] pl-[8px] whitespace-nowrap';

export interface FilesStripProps extends FilesRowFields {
    /** The files row's key: the row held in place while "+N more" opens. */
    readonly rowKey: string;
    /** `hold` names what stays under the finger: the row, or the chip that was tapped. */
    readonly onToggle: (key: string, open: boolean, hold?: string) => void;
}

/**
 * "Files changed" at a finished turn's end (§2.3). Each file an edit tool changed is a chip that
 * opens it, saying "new" for a new file, its lines ("+3 −1") when the phone knows them all, and
 * nothing when it does not: never a "+0" for a count it never had. The first six show, then
 * "+N more", which opens the rest in place and becomes "Show fewer". The files only commands
 * changed (a `git merge`, a formatter) are one quieter chip last, "60 files changed by commands",
 * whose tap opens a list of them under the chips, each a tap to open it in the viewer under its
 * usual rules. Each toggle keeps what was tapped under the finger: an opening "+N more" holds the
 * row (what it adds comes after), "Show fewer" holds its chip (what goes was above it), and the
 * commands chip holds itself (its list is below it).
 */
export const FilesStrip = memo(function FilesStrip(props: FilesStripProps): ReactElement {
    const actions = useChatActions();
    const id = useId();
    const listID = useId();
    const hidden = props.files.length - FILES_STRIP_CAP;
    const shown = props.moreOpen || hidden <= 0 ? props.files : props.files.slice(0, FILES_STRIP_CAP);
    const commandCount = props.commands.length + props.commandsMore;
    const moreKey = filesMoreKey(props.end);
    const commandsKey = commandFilesKey(props.end);
    return (
        <div data-chat-part="files" className="flex flex-col gap-[6px]">
            {/* For a screen reader: open or closed, a turn's fold never changes how its strip looks. */}
            <h3 id={id} className="sr-only">
                Files changed
            </h3>
            <ul aria-labelledby={id} className="m-0 flex list-none flex-wrap gap-[6px] p-0">
                {shown.map((changed) => (
                    <li key={changed.file.path} className="min-w-0 max-w-full">
                        <button
                            type="button"
                            data-chat-part="file-chip"
                            data-change={changed.change}
                            aria-label={openLabel(changed, '')}
                            className="-my-[7px] flex h-[44px] max-w-full items-center"
                            onClick={() => actions.onOpenFile(changed.file)}
                        >
                            <span className={CHIP_CLASS} style={{ borderColor: chatStyle.chipBorder, background: chatStyle.chipFill, color: chatStyle.chipText, fontSize: chatFont(12.5) }}>
                                <span aria-hidden style={{ color: chatStyle.secondary }}>
                                    <ChatGlyph name={fileGlyph(fileKind(changed.file))} size={13} weight={2.2} />
                                </span>
                                <span className="truncate">{baseName(changed.file.display)}</span>
                                <ChangeMark changed={changed} />
                            </span>
                        </button>
                    </li>
                ))}
                {hidden > 0 ? (
                    <li className="min-w-0 max-w-full">
                        <button
                            type="button"
                            data-chat-part="files-more"
                            data-hold-key={moreKey}
                            aria-expanded={props.moreOpen}
                            aria-label={props.moreOpen ? 'Show fewer files' : `Show ${plural(hidden, 'more file')}`}
                            className="-my-[7px] flex h-[44px] max-w-full items-center"
                            // Opening adds chips after it: the row stays. Closing takes away chips above it: its chip stays.
                            onClick={() => props.onToggle(moreKey, !props.moreOpen, props.moreOpen ? moreKey : props.rowKey)}
                        >
                            <span className={`${CHIP_CLASS} font-semibold`} style={{ borderColor: chatStyle.chipBorder, color: chatStyle.accent, fontSize: chatFont(12.5) }}>
                                {props.moreOpen ? 'Show fewer' : `+${String(hidden)} more`}
                            </span>
                        </button>
                    </li>
                ) : null}
                {commandCount > 0 ? (
                    <li className="min-w-0 max-w-full">
                        <button
                            type="button"
                            data-chat-part="files-commands"
                            data-hold-key={commandsKey}
                            aria-expanded={props.commandsOpen}
                            aria-controls={props.commandsOpen ? listID : undefined}
                            className="-my-[7px] flex h-[44px] max-w-full items-center"
                            onClick={() => props.onToggle(commandsKey, !props.commandsOpen, commandsKey)}
                        >
                            <span className={`${CHIP_CLASS} border-dashed`} style={{ borderColor: chatStyle.chipBorder, color: chatStyle.secondary, fontSize: chatFont(12.5) }}>
                                <span aria-hidden>
                                    <ChatGlyph name="terminal" size={13} weight={2.2} />
                                </span>
                                <span className="truncate">{commandFilesLabel(commandCount)}</span>
                                <span aria-hidden style={{ color: chatStyle.dim }}>
                                    <ChatGlyph name={props.commandsOpen ? 'chevron-down' : 'chevron-right'} size={12} />
                                </span>
                            </span>
                        </button>
                    </li>
                ) : null}
            </ul>
            {props.commandsOpen && commandCount > 0 ? (
                <ul
                    id={listID}
                    data-chat-part="command-files"
                    aria-label="Files changed by commands"
                    className="m-0 mt-[2px] flex list-none flex-col overflow-hidden rounded-[12px] border p-0"
                    style={{ borderColor: chatStyle.blockBorder, background: chatStyle.blockFill }}
                >
                    {props.commands.map((changed) => {
                        const folder = folderOf(changed.file.display);
                        return (
                            <li key={changed.file.path} className="min-w-0">
                                <button
                                    type="button"
                                    data-chat-part="command-file"
                                    data-change={changed.change}
                                    aria-label={openLabel(changed, folder === '' ? '' : ` in ${folder}`)}
                                    className="flex min-h-[44px] w-full min-w-0 items-center gap-[8px] px-[10px] text-left"
                                    style={{ fontSize: chatFont(12.5), color: chatStyle.chipText }}
                                    onClick={() => actions.onOpenFile(changed.file)}
                                >
                                    <span aria-hidden className="shrink-0" style={{ color: chatStyle.secondary }}>
                                        <ChatGlyph name={fileGlyph(fileKind(changed.file))} size={13} weight={2.2} />
                                    </span>
                                    <span className="flex min-w-0 flex-1 items-baseline gap-[6px]">
                                        <span className="shrink-0">{baseName(changed.file.display)}</span>
                                        {folder === '' ? null : (
                                            <span className="min-w-0 truncate" style={{ color: chatStyle.dim, fontSize: chatFont(11.5) }}>
                                                {folder}
                                            </span>
                                        )}
                                    </span>
                                    <span className="shrink-0 whitespace-nowrap">
                                        <ChangeMark changed={changed} />
                                    </span>
                                </button>
                            </li>
                        );
                    })}
                    {props.commandsMore > 0 ? (
                        <li className="flex min-h-[36px] items-center px-[10px]" style={{ fontSize: chatFont(12), color: chatStyle.dim }}>
                            {props.commands.length === 0 ? `${plural(props.commandsMore, 'file')}, not listed` : `and ${String(props.commandsMore)} more, not listed`}
                        </li>
                    ) : null}
                </ul>
            ) : null}
        </div>
    );
});

// ── The working row ──────────────────────────────────────────────────────────────────────

export interface WorkingRowProps {
    readonly mode: 'tool' | 'writing' | 'working';
    readonly tool: ToolItem | null;
    /** When the pane started working, for "Working · 2m". */
    readonly since: number | null;
}

/**
 * The last row while the pane works (§5.3, C8): a pulse, then the running tool's line and its
 * time, or "Writing…" when the agent has started an answer the file cannot show yet, or "Working ·
 * 2m". "Watch in Terminal" beside it is the way to the live text.
 */
export const WorkingRow = memo(function WorkingRow(props: WorkingRowProps): ReactElement {
    const actions = useChatActions();
    return (
        <div data-chat-part="working" data-mode={props.mode} className="flex min-h-[36px] min-w-0 items-center gap-[9px]" style={{ fontSize: chatFont(13.5), color: chatStyle.rowText }}>
            <span aria-hidden className="kelpi-chat-pulse mx-[8px] h-[8px] w-[8px] shrink-0 rounded-full" style={{ background: chatStyle.pulse, boxShadow: `0 0 0 4px ${chatStyle.runningHalo}` }} />
            <span className="min-w-0 flex-1 truncate">
                {props.mode === 'tool' && props.tool !== null ? (
                    <>
                        {summaryParts(props.tool.summary).map((part, index) => (
                            <span key={index} style={part.strong ? { color: chatStyle.rowStrong } : undefined}>
                                {part.text}
                            </span>
                        ))}
                        <span style={{ color: chatStyle.dim }}>
                            {' · '}
                            <LiveTime since={props.tool.at} />
                        </span>
                    </>
                ) : props.mode === 'writing' ? (
                    'Writing…'
                ) : (
                    <>
                        Working
                        {props.since === null ? null : (
                            <span style={{ color: chatStyle.dim }}>
                                {' · '}
                                <LiveTime since={props.since} />
                            </span>
                        )}
                    </>
                )}
            </span>
            <button type="button" className="-my-[4px] flex min-h-[44px] shrink-0 items-center pl-[6px] font-semibold" style={{ color: chatStyle.accent, fontSize: chatFont(12.5) }} onClick={() => actions.onWatchTerminal()}>
                Watch in Terminal
            </button>
        </div>
    );
});

// ── The pending card ─────────────────────────────────────────────────────────────────────

/**
 * The tool call awaiting permission (§5.4), drawn last, outlined in amber, open, under "Waiting
 * for you": the diff for an Edit or Write, the full command for a shell, and the call's own line
 * for anything else. It adds context to the tray below; the answers stay the tray's.
 */
export const PendingCard = memo(function PendingCard(props: { readonly item: ToolItem; readonly agent: ChatAgent }): ReactElement {
    const { item } = props;
    const headingID = useId();
    const agent = agentWord(props.agent);
    const word = toolKindWord(item);
    const questions = item.questions ?? [];
    const why =
        item.diff !== undefined
            ? `${agent}'s proposed ${item.diff.change === 'create' ? 'new file' : 'edit'}. Answer below.`
            : item.tool === 'shell'
              ? `${agent} wants to run this. Answer below.`
              : item.url !== undefined
                ? `${agent} wants to read this page. Answer below.`
                : questions.length > 0
                  ? `${agent} is asking you. Answer below.`
                  : `${agent} is asking to go ahead. Answer below.`;
    return (
        <section
            data-chat-part="pending"
            aria-labelledby={headingID}
            className="rounded-[14px] px-[11px] pt-[10px] pb-[11px]"
            style={{ border: `1.5px solid ${chatStyle.needsYouBorder}`, background: chatStyle.needsYouCard }}
        >
            <h3 id={headingID} className="m-0 flex items-center gap-[7px] font-bold tracking-[0.02em] uppercase" style={{ fontSize: chatFont(12), color: chatStyle.needsYou }}>
                <ChatGlyph name="shield" size={13} weight={2.2} />
                Waiting for you · {word}
            </h3>
            {item.diff !== undefined ? (
                <div className="mt-[8px]">
                    <DiffBlock diff={item.diff} item={item} file={item.file} />
                </div>
            ) : (
                <>
                    <p className="mt-[6px] mb-[7px] font-semibold" style={{ fontSize: chatFont(14.5), color: chatStyle.rowStrong }}>
                        {item.summary}
                    </p>
                    {item.command === undefined ? null : (
                        <pre
                            className="m-0 rounded-[9px] border px-[10px] py-[8px] break-all whitespace-pre-wrap"
                            style={{ ...CHAT_MONO_STYLE, fontSize: chatFont(12), lineHeight: 1.55, color: chatStyle.blockText, background: chatStyle.blockFill, borderColor: chatStyle.needsYouWellBorder }}
                        >
                            {item.command}
                        </pre>
                    )}
                    {/* §5.4: "the URL for a fetch" (T1's `url`), whole, since the summary keeps only its host. */}
                    {item.url === undefined ? null : (
                        <p
                            data-chat-part="pending-url"
                            className="m-0 rounded-[9px] border px-[10px] py-[8px] break-all"
                            style={{ ...CHAT_MONO_STYLE, fontSize: chatFont(12), lineHeight: 1.55, color: chatStyle.blockText, background: chatStyle.blockFill, borderColor: chatStyle.needsYouWellBorder }}
                        >
                            {item.url}
                        </p>
                    )}
                    {/* §5.4: "the questions and options for AskUserQuestion" (T1's `questions`). The
                        answers are the tray's; this is what each one means. */}
                    {questions.length === 0 ? null : (
                        <ol data-chat-part="pending-questions" className="m-0 flex list-none flex-col gap-[8px] p-0">
                            {questions.map((question, index) => (
                                <li key={index} className="rounded-[9px] border px-[10px] py-[8px]" style={{ background: chatStyle.blockFill, borderColor: chatStyle.needsYouWellBorder }}>
                                    {question.header === null ? null : (
                                        <span className="block font-bold tracking-[0.03em] uppercase" style={{ fontSize: chatFont(11), color: chatStyle.dim }}>
                                            {question.header}
                                        </span>
                                    )}
                                    <span className="block font-semibold" style={{ fontSize: chatFont(14), color: chatStyle.rowStrong }}>
                                        {question.question}
                                    </span>
                                    {question.options.length === 0 ? null : (
                                        <ul className="mt-[5px] mb-0 flex list-none flex-col gap-[3px] p-0" aria-label={question.multiSelect ? 'Options, pick any' : 'Options'}>
                                            {question.options.map((option, at) => (
                                                <li key={at} style={{ fontSize: chatFont(13), color: chatStyle.text }}>
                                                    <span aria-hidden style={{ color: chatStyle.dim }}>
                                                        {question.multiSelect ? '☐ ' : `${String(at + 1)}. `}
                                                    </span>
                                                    {option.label}
                                                    {option.description === null ? null : <span style={{ color: chatStyle.secondary }}>{` · ${option.description}`}</span>}
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </li>
                            ))}
                        </ol>
                    )}
                </>
            )}
            <p className="mt-[7px] mb-0" style={{ fontSize: chatFont(12.5), color: chatStyle.secondary }}>
                {why}
            </p>
        </section>
    );
});
