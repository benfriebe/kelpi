/**
 * The photo chips over the composer's field (CHAT-VIEW.md §5.5, mockup 07): each photo's thumbnail,
 * how its upload is going, and ✕ to take it off the message.
 *
 *   - preparing: the thumbnail is not there yet; a dim tile and "…";
 *   - queued and uploading: a percentage over the thumbnail and a bar along its foot (no number
 *     where the link cannot say how far it is);
 *   - uploaded: a green ✓ (the host has it);
 *   - failed: the tile washed red, and a tap retries when the photo is still on the phone; the
 *     composer's notice line says why.
 *
 * Every control is a real button with a name (§5.6). ✕ is 44 pt square with its 20 pt circle drawn
 * in the chip's corner, so the target is honest while the chip stays the mockup's 58 pt.
 */

import type { CSSProperties, ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import { SessionGlyph } from '../session/glyphs';
import { mix, STOP_RED } from '../session/palette';
import { phoneStyle } from '../style';
import type { Attachment } from './attachments';

const CHIP_PX = 58;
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

/** A chip's state, said in words: the chip's accessible name and its title. */
export function chipWords(chip: Attachment, index: number, count: number): string {
    const which = `Photo ${String(index + 1)} of ${String(count)}`;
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

export function AttachChips(props: {
    readonly chips: readonly Attachment[];
    /** Where the field starts, so the chips line up over it (mockup 07). */
    readonly inset: number;
    readonly onRemove: (id: string) => void;
    readonly onRetry: (id: string) => void;
}): ReactElement | null {
    const { chips } = props;
    if (chips.length === 0) return null;
    return (
        <div
            data-testid="phone-attach-chips"
            role="list"
            aria-label="Photos in this message"
            className="flex gap-3 overflow-x-auto pt-[8px] pr-3 pb-[2px]"
            style={{ paddingLeft: props.inset, scrollbarWidth: 'none' }}
        >
            {chips.map((chip, index) => {
                const words = chipWords(chip, index, chips.length);
                const failed = chip.state === 'failed';
                const percent = chip.progress === null ? null : Math.round(chip.progress * 100);
                const tile: CSSProperties = {
                    width: CHIP_PX,
                    height: CHIP_PX,
                    borderRadius: 12,
                    overflow: 'hidden',
                    border: `1px solid ${failed ? mix(STOP_RED, 60, tokens.windowBackground) : phoneStyle.raisedBorder}`,
                    background: phoneStyle.well,
                    position: 'relative',
                    display: 'block'
                };
                const body = (
                    <>
                        {chip.thumb === '' ? null : (
                            <img src={chip.thumb} alt="" draggable={false} className="block h-full w-full object-cover" style={{ opacity: chip.state === 'preparing' ? 0.5 : 1 }} />
                        )}
                        {failed ? <span aria-hidden className="absolute inset-0" style={{ background: mix(STOP_RED, 38, 'transparent') }} /> : null}
                        {chip.state === 'uploaded' ? (
                            <span aria-hidden style={{ ...BADGE, color: tokens.statusRunning }} data-testid="phone-attach-chip-done">
                                <SessionGlyph name="check" size={12} weight={3} />
                            </span>
                        ) : chip.state === 'uploading' || chip.state === 'queued' ? (
                            <>
                                <span aria-hidden style={{ ...BADGE, color: mix(tokens.accent, 40, '#ffffff') }}>
                                    {percent === null || chip.state === 'queued' ? '…' : `${String(percent)}%`}
                                </span>
                                <span aria-hidden className="absolute right-0 bottom-0 left-0 h-[3px]" style={{ background: 'rgba(255,255,255,.12)' }}>
                                    <i className="block h-[3px]" style={{ width: `${String(percent ?? 0)}%`, background: phoneStyle.accentFill }} />
                                </span>
                            </>
                        ) : chip.state === 'preparing' ? (
                            <span aria-hidden style={{ ...BADGE, color: tokens.textSecondary }}>
                                …
                            </span>
                        ) : (
                            <span aria-hidden style={{ ...BADGE, color: mix(STOP_RED, 40, '#ffffff') }}>
                                <SessionGlyph name={chip.retryable ? 'retry' : 'alert'} size={11} weight={2.6} />
                                {chip.retryable ? 'Retry' : ''}
                            </span>
                        )}
                    </>
                );
                return (
                    <div
                        key={chip.id}
                        role="listitem"
                        data-testid="phone-attach-chip"
                        data-state={chip.state}
                        data-attachment-id={chip.id}
                        data-progress={percent ?? ''}
                        className="relative shrink-0"
                        style={{ width: CHIP_PX + 8, height: CHIP_PX + 4, paddingTop: 4 }}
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
                            aria-label={`Remove photo ${String(index + 1)}`}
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
