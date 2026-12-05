/**
 * The chips over the composer's field (CHAT-VIEW.md §5.5, mockup 07; task T9): each photo's
 * thumbnail and each file's icon, name and size, how its upload is going, and ✕ to take it off the
 * message.
 *
 *   - preparing: a photo's thumbnail is not there yet (a dim tile and "…"); a file is being read;
 *   - queued and uploading: a percentage (on a photo) and a bar along the chip's foot (no number
 *     where the link cannot say how far it is);
 *   - uploaded: a green ✓ (the host has it);
 *   - failed: the chip washed red, and a tap retries when its bytes are still on the phone; the
 *     composer's line under the field says why.
 *
 * A photo chip is the mockup's 58 pt square. A file chip is as tall and wider: the kind's icon on a
 * tile (a PDF, text or code, a table, an archive, an image sent as a file, anything else), the name,
 * and "PDF · 1.2 MB". An image the phone could not open as a photo (a HEIC) is a file chip that
 * says so: "As a file · 2.1 MB", sent unchanged.
 *
 * Every control is a real button with a name (§5.6). ✕ is 44 pt square with its 20 pt circle drawn
 * in the chip's corner, so the target is honest while the chip stays small.
 */

import type { CSSProperties, ReactElement, ReactNode } from 'react';

import { tokens } from '../../chrome/tokens';
import { SessionGlyph } from '../session/glyphs';
import { mix, STOP_RED } from '../session/palette';
import { phoneStyle } from '../style';
import type { Attachment } from './attachments';
import { FileKindTile } from './FileKindTile';
import { attachFileKind, fileTypeWord, formatBytes } from './kinds';

const CHIP_PX = 58;
/** A file chip's width: room for a name of about fifteen characters ("Gate survey.pdf") beside its icon. */
const FILE_CHIP_PX = 190;
const BADGE: CSSProperties = {
    position: 'absolute',
    left: 3,
    bottom: 3,
    height: 18,
    borderRadius: 9,
    padding: '0 6px',
    fontSize: 10.5,
    fontWeight: 700,
    display: 'flex',
    alignItems: 'center',
    gap: 3,
    background: 'rgba(10,10,12,.78)'
};

/** A file chip's second line: its type and size, or that an image goes as a file. */
export function fileChipDetail(chip: Pick<Attachment, 'name' | 'mime' | 'bytes'>): string {
    const size = chip.bytes > 0 ? formatBytes(chip.bytes) : '';
    const what = attachFileKind(chip.name, chip.mime) === 'image' ? 'As a file' : fileTypeWord(chip.name, chip.mime);
    return size === '' ? what : `${what} · ${size}`;
}

/** A chip's state, said in words: the chip's accessible name and its title. */
export function chipWords(chip: Attachment, index: number, count: number): string {
    const position = `${String(index + 1)} of ${String(count)}`;
    const which =
        chip.kind === 'file'
            ? `File ${position}, ${chip.name}, ${attachFileKind(chip.name, chip.mime) === 'image' ? 'an image sent as a file, unchanged' : fileTypeWord(chip.name, chip.mime)}${chip.bytes > 0 ? `, ${formatBytes(chip.bytes)}` : ''}`
            : `Photo ${position}`;
    switch (chip.state) {
        case 'preparing':
            return `${which}, getting it ready`;
        case 'queued':
            return `${which}, waiting to upload`;
        case 'uploading':
            return chip.progress === null ? `${which}, uploading` : `${which}, uploading, ${String(Math.round(chip.progress * 100))}%`;
        case 'uploaded':
            return `${which}, uploaded`;
        case 'failed':
            return `${which}, didn't upload: ${chip.error ?? 'no reason given'}${chip.retryable ? ' Tap to retry.' : ''}`;
    }
}

/** The state over a chip: ✓, a percentage or "…", Retry or the alert. */
function StateBadge(props: { readonly chip: Attachment; readonly percent: number | null; readonly style?: CSSProperties }): ReactElement {
    const { chip, percent } = props;
    if (chip.state === 'uploaded') {
        return (
            <span aria-hidden style={{ ...BADGE, ...props.style, color: tokens.statusRunning }} data-testid="phone-attach-chip-done">
                <SessionGlyph name="check" size={12} weight={3} />
            </span>
        );
    }
    if (chip.state === 'uploading' || chip.state === 'queued') {
        return (
            <span aria-hidden style={{ ...BADGE, ...props.style, color: mix(tokens.accent, 40, '#ffffff') }}>
                {percent === null || chip.state === 'queued' ? '…' : `${String(percent)}%`}
            </span>
        );
    }
    if (chip.state === 'preparing') {
        return (
            <span aria-hidden style={{ ...BADGE, ...props.style, color: tokens.textSecondary }}>
                …
            </span>
        );
    }
    return (
        <span aria-hidden style={{ ...BADGE, ...props.style, color: mix(STOP_RED, 40, '#ffffff') }}>
            <SessionGlyph name={chip.retryable ? 'retry' : 'alert'} size={11} weight={2.6} />
            {chip.retryable ? 'Retry' : ''}
        </span>
    );
}

/** The bar along a chip's foot while it waits or uploads. */
function ProgressBar(props: { readonly percent: number | null }): ReactElement {
    return (
        <span aria-hidden className="absolute right-0 bottom-0 left-0 h-[3px]" style={{ background: 'rgba(255,255,255,.12)' }}>
            <i className="block h-[3px]" style={{ width: `${String(props.percent ?? 0)}%`, background: phoneStyle.accentFill }} />
        </span>
    );
}

function PhotoBody(props: { readonly chip: Attachment; readonly percent: number | null }): ReactElement {
    const { chip } = props;
    return (
        <>
            {chip.thumb === '' ? null : (
                <img src={chip.thumb} alt="" draggable={false} className="block h-full w-full object-cover" style={{ opacity: chip.state === 'preparing' ? 0.5 : 1 }} />
            )}
            {chip.state === 'failed' ? <span aria-hidden className="absolute inset-0" style={{ background: mix(STOP_RED, 38, 'transparent') }} /> : null}
            <StateBadge chip={chip} percent={props.percent} />
            {chip.state === 'uploading' || chip.state === 'queued' ? <ProgressBar percent={props.percent} /> : null}
        </>
    );
}

function FileBody(props: { readonly chip: Attachment; readonly percent: number | null }): ReactElement {
    const { chip } = props;
    return (
        <>
            {chip.state === 'failed' ? <span aria-hidden className="absolute inset-0" style={{ background: mix(STOP_RED, 24, 'transparent') }} /> : null}
            <span className="relative flex h-full min-w-0 items-center gap-[9px] pr-[22px] pl-[9px]" style={{ opacity: chip.state === 'preparing' ? 0.6 : 1 }}>
                <FileKindTile kind={attachFileKind(chip.name, chip.mime)} size={34} />
                <span className="flex min-w-0 flex-1 flex-col text-left">
                    <span data-testid="phone-attach-file-name" className="truncate text-[13px] leading-[17px] font-semibold" style={{ color: tokens.textPrimary }}>
                        {chip.name}
                    </span>
                    <span data-testid="phone-attach-file-detail" className="truncate text-[11.5px] leading-[15px]" style={{ color: tokens.textSecondary }}>
                        {fileChipDetail(chip)}
                    </span>
                </span>
            </span>
            {/* Bottom right: clear of the name, and of the ✕ above it. */}
            <StateBadge chip={chip} percent={chip.state === 'uploading' ? props.percent : null} style={{ left: 'auto', right: 3, bottom: 3, padding: '0 5px' }} />
            {chip.state === 'uploading' || chip.state === 'queued' ? <ProgressBar percent={props.percent} /> : null}
        </>
    );
}

export function AttachChips(props: {
    readonly chips: readonly Attachment[];
    /** Where the field starts, so the chips line up over it (mockup 07). */
    readonly inset: number;
    readonly onRemove: (id: string) => void;
    readonly onRetry: (id: string) => void;
}): ReactElement | null {
    const { chips } = props;
    if (chips.length === 0) return null;
    const files = chips.filter((chip) => chip.kind === 'file').length;
    return (
        <div
            data-testid="phone-attach-chips"
            role="list"
            aria-label={files === 0 ? 'Photos in this message' : files === chips.length ? 'Files in this message' : 'Photos and files in this message'}
            className="flex gap-3 overflow-x-auto pt-[8px] pr-3 pb-[2px]"
            style={{ paddingLeft: props.inset, scrollbarWidth: 'none' }}
        >
            {chips.map((chip, index) => {
                const words = chipWords(chip, index, chips.length);
                const failed = chip.state === 'failed';
                const percent = chip.progress === null ? null : Math.round(chip.progress * 100);
                const file = chip.kind === 'file';
                const width = file ? FILE_CHIP_PX : CHIP_PX;
                const tile: CSSProperties = {
                    width,
                    height: CHIP_PX,
                    borderRadius: 12,
                    overflow: 'hidden',
                    border: `1px solid ${failed ? mix(STOP_RED, 60, tokens.windowBackground) : phoneStyle.raisedBorder}`,
                    background: phoneStyle.well,
                    position: 'relative',
                    display: 'block'
                };
                const body: ReactNode = file ? <FileBody chip={chip} percent={percent} /> : <PhotoBody chip={chip} percent={percent} />;
                return (
                    <div
                        key={chip.id}
                        role="listitem"
                        data-testid="phone-attach-chip"
                        data-kind={chip.kind}
                        data-state={chip.state}
                        data-attachment-id={chip.id}
                        data-progress={percent ?? ''}
                        className="relative shrink-0"
                        style={{ width: width + 8, height: CHIP_PX + 4, paddingTop: 4 }}
                    >
                        {failed && chip.retryable ? (
                            <button
                                type="button"
                                data-testid="phone-attach-retry"
                                aria-label={words}
                                title={words}
                                style={tile}
                                // Never takes the focus: the field keeps the keyboard.
                                onPointerDown={(event) => event.preventDefault()}
                                onClick={() => props.onRetry(chip.id)}
                            >
                                {body}
                            </button>
                        ) : (
                            <span role="img" aria-label={words} title={words} style={tile}>
                                {body}
                            </span>
                        )}
                        <button
                            type="button"
                            data-testid="phone-attach-remove"
                            aria-label={file ? `Remove ${chip.name}` : `Remove photo ${String(index + 1)}`}
                            className="absolute flex items-start justify-end"
                            // The circle sits 3 pt inside the chip's corner; the target reaches past it.
                            style={{ top: -6, right: -12, width: 44, height: 44, padding: '13px 23px 0 0' }}
                            onPointerDown={(event) => event.preventDefault()}
                            onClick={() => props.onRemove(chip.id)}
                        >
                            <span
                                aria-hidden
                                className="flex items-center justify-center"
                                style={{ width: 20, height: 20, borderRadius: 10, background: 'rgba(10,10,12,.78)', color: '#E6E6EA' }}
                            >
                                <SessionGlyph name="x" size={12} weight={2.6} />
                            </span>
                        </button>
                    </div>
                );
            })}
        </div>
    );
}
