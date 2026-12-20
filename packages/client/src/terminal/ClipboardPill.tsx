import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type SyntheticEvent } from 'react';

import { linkCaption } from '../app/link-click';
import { tokens } from '../chrome/tokens';
import { onClipboardOffer, pageClipboardWriter, type ClipboardOffer } from '../state/clipboard';
import { KEY_BAR_KEY_SIZE_PX } from './KeyBar';
import { DOUBLE_TAP_SLOP_PX } from './touch-scroll';

export const COPY_PILL_ATTR = 'data-terminal-copy-pill';
/** Leave time to notice the offer and tap it while reading the terminal. */
export const COPY_PILL_TIMEOUT_MS = 15_000;

function suppressFocus(event: SyntheticEvent): void {
    event.preventDefault();
}

interface ClipboardPillProps {
    readonly paneID: string;
    readonly writeClipboard?: (text: string) => Promise<void>;
}

/**
 * The phone needs a fresh gesture to open a probed URL or write the clipboard. Keep the
 * offer over the terminal even when the composer or a hardware keyboard hides the key bar.
 */
export function ClipboardPill({ paneID, writeClipboard }: ClipboardPillProps): ReactElement | null {
    const [offer, setOffer] = useState<ClipboardOffer | null>(null);
    const pill = useRef<HTMLDivElement>(null);
    useEffect(() => {
        return onClipboardOffer((incoming) => {
            if (incoming.paneID === paneID) setOffer(incoming);
        });
    }, [paneID]);

    // A quick reply must leave the second tap of a double tap on the terminal.
    useLayoutEffect(() => {
        const row = pill.current;
        if (row === null) return;
        row.style.top = '';
        row.style.bottom = '';
        if (offer?.tapY !== undefined && offer.tapY >= row.getBoundingClientRect().top - DOUBLE_TAP_SLOP_PX) {
            row.style.top = '8px';
            row.style.bottom = 'auto';
        }
    }, [offer]);

    useEffect(() => {
        if (offer === null) return;
        const timer = setTimeout(() => setOffer(null), COPY_PILL_TIMEOUT_MS);
        const dismissLink = (event: TouchEvent): void => {
            if (event.target instanceof Element && event.target.closest('[data-terminal-host]')) setOffer(null);
        };
        if (offer.url !== undefined) document.addEventListener('touchstart', dismissLink, true);
        return () => {
            clearTimeout(timer);
            document.removeEventListener('touchstart', dismissLink, true);
        };
    }, [offer]);

    if (offer === null || offer.paneID !== paneID) return null;
    const { url, text, bytes } = offer;
    const copy = (): void => {
        setOffer(null);
        const write = writeClipboard ?? pageClipboardWriter();
        void write?.(text).catch(() => undefined);
    };

    return (
        <div
            ref={pill}
            data-testid={`terminal-copy-pill-${paneID}`}
            {...{ [COPY_PILL_ATTR]: '' }}
            role="status"
            className="pointer-events-none absolute right-2 bottom-2 left-2 z-10 flex items-center justify-center gap-2"
        >
            {url === undefined ? null : (
                <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid={`terminal-link-pill-open-${paneID}`}
                    aria-label={`Open ${url}`}
                    onPointerDown={suppressFocus}
                    onMouseDown={suppressFocus}
                    onClick={() => setOffer(null)}
                    className="pointer-events-auto flex min-w-0 items-center justify-center rounded-full px-4 text-sm font-medium no-underline shadow-lg"
                    style={{
                        height: KEY_BAR_KEY_SIZE_PX,
                        border: `1px solid ${tokens.divider}`,
                        backgroundColor: tokens.accent,
                        color: tokens.windowBackground
                    }}
                >
                    <span className="truncate">{`Open ${linkCaption(url, 28)}`}</span>
                </a>
            )}
            <button
                type="button"
                data-testid={`terminal-copy-pill-button-${paneID}`}
                aria-label={url === undefined ? `Copy ${String(bytes)} bytes to the clipboard` : 'Copy the link to the clipboard'}
                title={url === undefined ? "Tap to put this text on the phone's clipboard" : undefined}
                onPointerDown={suppressFocus}
                onMouseDown={suppressFocus}
                onClick={copy}
                className="pointer-events-auto flex shrink-0 items-center justify-center rounded-full px-4 text-sm font-medium whitespace-nowrap shadow-lg"
                style={{
                    height: KEY_BAR_KEY_SIZE_PX,
                    border: `1px solid ${tokens.divider}`,
                    backgroundColor: url === undefined ? tokens.accent : tokens.headerBackground,
                    color: url === undefined ? tokens.windowBackground : tokens.textPrimary
                }}
            >
                {url === undefined ? `Copy ${String(bytes)} bytes` : 'Copy link'}
            </button>
        </div>
    );
}
