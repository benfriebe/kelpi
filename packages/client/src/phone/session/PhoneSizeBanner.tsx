/**
 * The wide-pane banner and the horizontal scroll indicator (DESIGN.md 4.3, principle 7: never clip
 * silently; prototype Mirror.dc.html). `size-banner.ts` has the rules; this file reads the facts.
 *
 *   [ Sized for another window. 112 of 160 columns are off to the right.  (Fit to phone)  × ]
 *
 * Shown at the top of the Terminal view (never over Text, which always reflows) while another
 * client owns the PTY size and the pane on screen mirrors that client's grid with cells cut off.
 * Fit to phone sends `take-size-control` on the pane's own host (terminal-surface.md §5.1): the
 * daemon applies this phone's measured grid to every pane it has attached, the mirror ends, and the
 * banner goes with it. × dismisses it for the page's life, until the clip grows.
 *
 * The indicator under the canvas is the mirror's pan position (the engine host's own scroll, which
 * `TerminalPane` drives for a two-finger pan, #178), with a hint for the first few seconds saying
 * how to pan.
 */

import { useCallback, useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';
import { useStore } from 'zustand';

import { tokens } from '../../chrome/tokens';
import type { KelpiRuntime } from '../../state';
import { paneHandle, subscribeTerminalPanes, terminalPanesVersion, TERMINAL_MIRROR_ATTRIBUTE, type TerminalMirrorClip } from '../../terminal';
import { phoneStyle } from '../style';
import { SessionGlyph } from './glyphs';
import { mix } from './palette';
import { dismissSizeBanner, parseMirrorGrid, scrollThumb, sizeBannerDismissed, sizeBannerShows, sizeBannerWords, type MirrorGrid } from './size-banner';

/** How long the pan hint stays up once a clipped mirror is on screen. */
const PAN_HINT_MS = 4000;

/** Whether a client other than this page owns the host's PTY size (`size-control`). */
function ownedElsewhere(runtime: KelpiRuntime): boolean {
    const daemon = runtime.store.getState().daemon;
    return daemon.sizeControlOwnerID !== null && daemon.clientID !== null && daemon.sizeControlOwnerID !== daemon.clientID;
}

export interface PaneMirror {
    readonly clip: TerminalMirrorClip | null;
    readonly grid: MirrorGrid | null;
    /** The engine host the mirror pans in (`[data-terminal-host]`), for the scroll indicator. */
    readonly host: HTMLElement | null;
}

const NO_MIRROR: PaneMirror = { clip: null, grid: null, host: null };

/**
 * The shown pane's mirror, live: subscribed to the terminal registry only while another client
 * owns the host's size (the only state a mirror can exist in), the same gate the shell's Take size
 * control row uses, so a phone that sizes its own PTYs subscribes to nothing.
 */
export function usePaneMirror(runtime: KelpiRuntime, paneID: string | null, enabled: boolean): PaneMirror {
    const elsewhere = useStore(runtime.store, (state) => state.daemon.sizeControlOwnerID !== null && state.daemon.clientID !== null && state.daemon.sizeControlOwnerID !== state.daemon.clientID);
    const live = enabled && elsewhere && paneID !== null;
    const subscribe = useCallback((onChange: () => void): (() => void) => (live ? subscribeTerminalPanes(onChange) : () => undefined), [live]);
    useSyncExternalStore(subscribe, terminalPanesVersion, terminalPanesVersion);
    if (!live) return NO_MIRROR;
    const handle = paneHandle(paneID);
    const clip = handle?.mirrorClip?.() ?? null;
    if (handle === null || clip === null) return NO_MIRROR;
    const root = handle.root();
    return {
        clip,
        grid: parseMirrorGrid(root?.getAttribute(TERMINAL_MIRROR_ATTRIBUTE)),
        host: root?.querySelector<HTMLElement>('[data-terminal-host]') ?? null
    };
}

export interface PhoneSizeBannerProps {
    /** `host/pane`: what a dismissal is remembered under. */
    readonly paneKey: string;
    readonly runtime: KelpiRuntime;
    readonly mirror: PaneMirror;
}

export function PhoneSizeBanner(props: PhoneSizeBannerProps): ReactElement | null {
    const { clip, grid } = props.mirror;
    // Re-rendered by a dismissal, which lives outside React (`size-banner.ts`).
    const [, setDismissals] = useState(0);
    if (clip === null || !sizeBannerShows(clip, sizeBannerDismissed(props.paneKey))) return null;
    const words = sizeBannerWords(clip, grid);
    return (
        <div
            role="status"
            data-testid="phone-size-banner"
            data-clip={`${String(clip.cols)}x${String(clip.rows)}`}
            className="mx-[10px] mt-2 mb-1 flex shrink-0 items-center gap-2 rounded-[14px] py-[6px] pl-[14px]"
            style={{ background: mix(tokens.accent, 10, tokens.windowBackground), border: `1px solid ${mix(tokens.accent, 30, tokens.windowBackground)}` }}
        >
            <span className="min-w-0 flex-1 text-[13.5px] leading-[18px]" style={{ color: mix(tokens.accent, 30, tokens.textPrimary) }}>
                <b className="font-semibold" style={{ color: tokens.textPrimary }}>
                    {words.lead}
                </b>{' '}
                {words.detail}
            </span>
            <button
                type="button"
                data-testid="phone-size-banner-fit"
                className="h-[38px] shrink-0 rounded-full px-[14px] text-[14px] font-bold"
                style={{ background: phoneStyle.accentFill, color: phoneStyle.onAccent }}
                onClick={() => {
                    // Only while it is still someone else's: a stale banner must not send a claim.
                    if (ownedElsewhere(props.runtime)) props.runtime.commands.takeSizeControl();
                }}
            >
                Fit to phone
            </button>
            <button
                type="button"
                data-testid="phone-size-banner-dismiss"
                aria-label="Dismiss"
                className="flex h-[44px] w-[40px] shrink-0 items-center justify-center"
                style={{ color: tokens.textSecondary }}
                onClick={() => {
                    dismissSizeBanner(props.paneKey, clip);
                    setDismissals((n) => n + 1);
                }}
            >
                <SessionGlyph name="x" size={16} weight={2.2} />
            </button>
        </div>
    );
}

/**
 * The mirror's sideways position, under the canvas, while columns are cut off; and, for the first
 * few seconds, how to move it.
 */
export function PhoneMirrorScroll(props: { readonly mirror: PaneMirror; readonly paneKey: string }): ReactElement | null {
    const { host, clip } = props.mirror;
    const cols = clip?.cols ?? 0;
    const [thumb, setThumb] = useState(() => (host === null ? null : scrollThumb(host)));
    useEffect(() => {
        if (host === null || cols === 0) {
            setThumb(null);
            return;
        }
        const read = (): void => setThumb(scrollThumb(host));
        read();
        host.addEventListener('scroll', read, { passive: true });
        return () => host.removeEventListener('scroll', read);
    }, [host, cols]);

    // From the moment the pane starts cutting columns off, not from when it opened.
    const clipped = cols > 0;
    const [hint, setHint] = useState(true);
    useEffect(() => {
        if (!clipped) return;
        setHint(true);
        const timer = setTimeout(() => setHint(false), PAN_HINT_MS);
        return () => clearTimeout(timer);
    }, [props.paneKey, clipped]);

    if (cols === 0 || thumb === null) return null;
    return (
        <>
            {hint ? (
                <div
                    aria-hidden
                    data-testid="phone-mirror-pan-hint"
                    className="pointer-events-none absolute bottom-[24px] left-1/2 z-[5] -translate-x-1/2 rounded-[12px] px-[10px] py-[6px] text-[12.5px] whitespace-nowrap"
                    style={{ color: tokens.textSecondary, background: phoneStyle.card, border: `1px solid ${phoneStyle.cardBorder}` }}
                >
                    Two fingers to pan
                </div>
            ) : null}
            <div
                aria-hidden
                data-testid="phone-mirror-scroll"
                className="pointer-events-none absolute right-[10px] bottom-[10px] left-[10px] z-[5] h-[4px] rounded-[2px]"
                style={{ background: mix(tokens.textPrimary, 12, tokens.windowBackground) }}
            >
                <i
                    data-testid="phone-mirror-scroll-thumb"
                    className="absolute top-0 block h-[4px] rounded-[2px]"
                    style={{ left: `${String(thumb.left * 100)}%`, width: `${String(thumb.width * 100)}%`, background: mix(tokens.textPrimary, 55, tokens.windowBackground) }}
                />
            </div>
        </>
    );
}
