/**
 * The image viewer (CHAT-VIEW.md §5.2, mockup 03-image-full): a turn's images, full screen on
 * black, one at a time.
 *
 *   - **The top**: ✕ to close, and "2 of 3". **The foot**: the dots, the caption ("Browser
 *     screenshot", then "1280 × 800 · Claude, 14:32 · pinch or double-tap to zoom") and the
 *     actions the browser allows: Share (the system's sheet with the picture as a file), Copy (the
 *     picture on the clipboard) and Image pane (C5's viewer, task T6, offered only when wired).
 *   - **Gestures** (`lightbox-gestures.ts`): a sideways swipe to the turn's other images, a swipe
 *     down to close, a pinch or a double tap to zoom, one finger to pan a zoomed image. The stage
 *     takes every touch (`touch-action: none`), so the page under it never scrolls or zooms.
 *   - **Back closes it.** It is a level of the phone's stack (`nav.ts` `lightbox`), one history
 *     entry, so the system's back (Android's, the iOS edge swipe) closes it and leaves the chat
 *     where it was. ✕ and Escape go back the same way (`onClose` is the stack's back).
 *   - **A dialog** for a screen reader: named for the image ("Browser screenshot, 1280 by 800, 2
 *     of 3"), the caret on ✕ as it opens and back where it was as it closes, and the arrow keys
 *     and buttons a swipe would be. Reduced motion turns off the zoom's and the swipe's easing.
 *
 * The picture comes from the daemon's image route at full size (§3.4), with the thumbnail as a
 * stand-in until it has decoded. The asset address carries a credential (§4), so Share hands the
 * system the picture itself, never its address, and the address is never copied as text.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react';
import { createPortal } from 'react-dom';

import type { ImageRef } from '@kelpi/core/transcript';

import type { LightboxImage } from './feed';
import { agentWord, imageAlt, type ChatAgent } from './format';
import { ChatGlyph } from './glyphs';
import { DOUBLE_TAP_MS, DOUBLE_TAP_PX, FITTED, TAP_SLOP_PX, clampZoom, doubleTapZoom, fittedBox, swipeOutcome, zoomAbout, type Zoom } from './lightbox-gestures';

/** What the browser can do with a picture; a test hands in a fake. */
export interface LightboxDevice {
    /** `navigator.share` with files, when `navigator.canShare` says files can go. */
    readonly shareFile: ((file: File) => Promise<void>) | null;
    /** `navigator.clipboard.write` with a `ClipboardItem`, when the browser has both. */
    readonly copyImage: ((png: Promise<Blob>) => Promise<void>) | null;
    /** Fetch a picture's bytes. */
    readonly fetchBlob: (url: string) => Promise<Blob>;
}

export function browserLightboxDevice(): LightboxDevice {
    const nav = globalThis.navigator as (Navigator & { canShare?: (data: ShareData) => boolean }) | undefined;
    let shareFile: LightboxDevice['shareFile'] = null;
    try {
        if (nav !== undefined && typeof nav.share === 'function' && typeof nav.canShare === 'function' && typeof File !== 'undefined') {
            const probe = new File([new Uint8Array(1)], 'probe.png', { type: 'image/png' });
            if (nav.canShare({ files: [probe] })) shareFile = (file) => nav.share({ files: [file] });
        }
    } catch {
        shareFile = null;
    }
    const Item = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
    const copyImage: LightboxDevice['copyImage'] =
        Item !== undefined && typeof nav?.clipboard?.write === 'function' ? (png) => nav.clipboard.write([new Item({ 'image/png': png })]) : null;
    return {
        shareFile,
        copyImage,
        fetchBlob: async (url) => {
            const response = await fetch(url, { credentials: 'omit' });
            if (!response.ok) throw new Error(`The host answered ${String(response.status)}`);
            return response.blob();
        }
    };
}

/** A clipboard takes PNG everywhere; anything else is drawn again as one. */
async function asPng(blob: Blob): Promise<Blob> {
    if (blob.type === 'image/png') return blob;
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
    return new Promise<Blob>((resolve, reject) => canvas.toBlob((png) => (png === null ? reject(new Error('Could not draw the picture')) : resolve(png)), 'image/png'));
}

function extensionOf(mediaType: ImageRef['mediaType']): string {
    return mediaType === 'image/jpeg' ? 'jpg' : mediaType.slice('image/'.length);
}

function clock(at: number): string {
    if (at <= 0) return '';
    const date = new Date(at);
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export interface LightboxProps {
    readonly images: readonly LightboxImage[];
    readonly index: number;
    readonly onIndex: (index: number) => void;
    /** The stack's back: Back, ✕, Escape and a swipe down all close it the same way. */
    readonly onClose: () => void;
    readonly agent: ChatAgent;
    /** An image's address on the daemon's route, at a size. */
    readonly source: (image: ImageRef, size: 'thumb' | 'full') => string | null;
    /** C5's image pane (T6). Left out, the viewer offers none. */
    readonly onOpenImagePane?: ((image: ImageRef) => void) | undefined;
    readonly device?: LightboxDevice | undefined;
    /** Under reduced motion nothing eases (§5.6). */
    readonly reducedMotion?: boolean | undefined;
}

interface Pointer {
    readonly x: number;
    readonly y: number;
}

export function Lightbox(props: LightboxProps): ReactElement | null {
    const { images, index } = props;
    const shown = images[Math.min(Math.max(0, index), images.length - 1)];
    const [device] = useState(() => props.device ?? browserLightboxDevice());
    const [zoom, setZoom] = useState<Zoom>(FITTED);
    const [drag, setDrag] = useState<{ readonly dx: number; readonly dy: number } | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [loaded, setLoaded] = useState<ReadonlySet<string>>(() => new Set());
    const stage = useRef<HTMLDivElement | null>(null);
    const close = useRef<HTMLButtonElement | null>(null);
    const pointers = useRef(new Map<number, Pointer>());
    const gesture = useRef<{
        start: Pointer;
        last: Pointer & { readonly t: number };
        velocity: Pointer;
        zoom: Zoom;
        pinch: { readonly distance: number; readonly zoom: Zoom } | null;
        moved: boolean;
    } | null>(null);
    const lastTap = useRef<{ readonly x: number; readonly y: number; readonly t: number } | null>(null);
    const blobs = useRef(new Map<string, Promise<Blob>>());
    const ease = props.reducedMotion === true ? 'none' : 'transform 180ms ease-out';

    // The caret on ✕ as the viewer opens, and back on whatever had it when it closes.
    useLayoutEffect(() => {
        const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        close.current?.focus({ preventScroll: true });
        return () => {
            if (before?.isConnected === true) before.focus({ preventScroll: true });
        };
    }, []);

    // A new image starts fitted.
    useEffect(() => {
        setZoom(FITTED);
        setDrag(null);
        setNotice(null);
    }, [index]);

    const go = useCallback(
        (next: number): void => {
            if (next >= 0 && next < images.length && next !== index) props.onIndex(next);
        },
        [images.length, index, props]
    );

    useEffect(() => {
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') {
                event.preventDefault();
                props.onClose();
            } else if (event.key === 'ArrowRight') go(index + 1);
            else if (event.key === 'ArrowLeft') go(index - 1);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [go, index, props]);

    const fullURL = shown === undefined ? null : props.source(shown.image, 'full');
    const thumbURL = shown === undefined ? null : props.source(shown.image, 'thumb');
    const blobFor = useCallback(
        (url: string): Promise<Blob> => {
            const held = blobs.current.get(url);
            if (held !== undefined) return held;
            const fetched = device.fetchBlob(url);
            fetched.catch(() => blobs.current.delete(url));
            blobs.current.set(url, fetched);
            return fetched;
        },
        [device]
    );
    // Fetched ahead (from the browser's cache: the route's answers are immutable), so Share can
    // hand the file over inside the tap, which Safari requires.
    useEffect(() => {
        if (fullURL !== null && device.shareFile !== null) void blobFor(fullURL).catch(() => undefined);
    }, [fullURL, device, blobFor]);

    if (shown === undefined) return null;
    const { image } = shown;
    const name = imageAlt(image);
    const position = `${String(index + 1)} of ${String(images.length)}`;
    const meta = [image.width === null || image.height === null ? null : `${String(image.width)} × ${String(image.height)}`, `${agentWord(props.agent)}${clock(shown.at) === '' ? '' : `, ${clock(shown.at)}`}`, 'pinch or double-tap to zoom'].filter(
        (part): part is string => part !== null
    );

    const stageBox = (): { width: number; height: number } => {
        const rect = stage.current?.getBoundingClientRect();
        return { width: rect?.width ?? 0, height: rect?.height ?? 0 };
    };
    const relative = (point: Pointer): Pointer => {
        const rect = stage.current?.getBoundingClientRect();
        return { x: point.x - (rect?.left ?? 0) - (rect?.width ?? 0) / 2, y: point.y - (rect?.top ?? 0) - (rect?.height ?? 0) / 2 };
    };

    const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
        event.currentTarget.setPointerCapture?.(event.pointerId);
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        const points = [...pointers.current.values()];
        const now = event.timeStamp;
        if (points.length === 1) {
            gesture.current = { start: points[0] as Pointer, last: { ...(points[0] as Pointer), t: now }, velocity: { x: 0, y: 0 }, zoom, pinch: null, moved: false };
        } else if (points.length === 2 && gesture.current !== null) {
            const [a, b] = points as [Pointer, Pointer];
            gesture.current.pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y), zoom };
            gesture.current.moved = true;
            setDrag(null);
        }
    };

    const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
        if (!pointers.current.has(event.pointerId) || gesture.current === null) return;
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        const state = gesture.current;
        const points = [...pointers.current.values()];
        if (points.length >= 2 && state.pinch !== null) {
            const [a, b] = points as [Pointer, Pointer];
            const middle = relative({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
            const next = zoomAbout(state.pinch.zoom, (state.pinch.zoom.scale * Math.hypot(a.x - b.x, a.y - b.y)) / Math.max(1, state.pinch.distance), middle.x, middle.y);
            setZoom(clampZoom(next, stageBox(), fittedBox(image, stageBox())));
            return;
        }
        const point = points[0] as Pointer;
        const dt = Math.max(1, event.timeStamp - state.last.t);
        state.velocity = { x: (point.x - state.last.x) / dt, y: (point.y - state.last.y) / dt };
        state.last = { ...point, t: event.timeStamp };
        const dx = point.x - state.start.x;
        const dy = point.y - state.start.y;
        if (!state.moved && Math.hypot(dx, dy) < TAP_SLOP_PX) return;
        state.moved = true;
        if (state.zoom.scale > 1) setZoom(clampZoom({ scale: state.zoom.scale, x: state.zoom.x + dx, y: state.zoom.y + dy }, stageBox(), fittedBox(image, stageBox())));
        else setDrag({ dx, dy });
    };

    const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
        if (!pointers.current.has(event.pointerId)) return;
        pointers.current.delete(event.pointerId);
        const state = gesture.current;
        if (state === null) return;
        if (pointers.current.size > 0) {
            // A finger left a pinch: what stays is a pan from here.
            const rest = [...pointers.current.values()][0] as Pointer;
            gesture.current = { start: rest, last: { ...rest, t: event.timeStamp }, velocity: { x: 0, y: 0 }, zoom, pinch: null, moved: true };
            return;
        }
        gesture.current = null;
        if (!state.moved) {
            const tap = { x: event.clientX, y: event.clientY, t: event.timeStamp };
            const previous = lastTap.current;
            if (previous !== null && tap.t - previous.t < DOUBLE_TAP_MS && Math.hypot(tap.x - previous.x, tap.y - previous.y) < DOUBLE_TAP_PX) {
                lastTap.current = null;
                const at = relative(tap);
                setZoom(clampZoom(doubleTapZoom(zoom, at.x, at.y), stageBox(), fittedBox(image, stageBox())));
            } else {
                lastTap.current = tap;
            }
            return;
        }
        if (state.zoom.scale > 1 || state.pinch !== null) return;
        const outcome = swipeOutcome({ dx: event.clientX - state.start.x, dy: event.clientY - state.start.y, vx: state.velocity.x, vy: state.velocity.y }, stageBox().width, { index, count: images.length });
        setDrag(null);
        if (outcome === 'next') go(index + 1);
        else if (outcome === 'previous') go(index - 1);
        else if (outcome === 'close') props.onClose();
    };

    const onPointerCancel = (event: ReactPointerEvent<HTMLDivElement>): void => {
        pointers.current.delete(event.pointerId);
        if (pointers.current.size === 0) {
            gesture.current = null;
            setDrag(null);
        }
    };

    const share = (): void => {
        if (device.shareFile === null || fullURL === null) return;
        const file = blobFor(fullURL).then((blob) => new File([blob], `${(image.source || 'image').replace(/[^\w.-]+/g, '-').toLowerCase()}.${extensionOf(image.mediaType)}`, { type: blob.type || image.mediaType }));
        void file
            .then((made) => device.shareFile?.(made))
            .catch((error: unknown) => {
                // The person closing the system's sheet is not a failure.
                if (error instanceof Error && error.name === 'AbortError') return;
                setNotice("Couldn't share the picture.");
            });
    };
    const copy = (): void => {
        if (device.copyImage === null || fullURL === null) return;
        // The write starts inside the tap with the picture still a promise, as Safari needs.
        void device
            .copyImage(blobFor(fullURL).then(asPng))
            .then(() => setNotice('Copied the picture.'))
            .catch(() => setNotice("Couldn't copy the picture."));
    };

    // A drag at the fitted size moves the picture along the way it is going: sideways to the next,
    // down to close (never up).
    const vertical = drag !== null && Math.abs(drag.dy) > Math.abs(drag.dx);
    const translate =
        drag === null
            ? `translate3d(${String(zoom.x)}px, ${String(zoom.y)}px, 0) scale(${String(zoom.scale)})`
            : vertical
              ? `translate3d(0, ${String(Math.max(0, drag.dy))}px, 0)`
              : `translate3d(${String(drag.dx)}px, 0, 0)`;
    const imageStyle: CSSProperties = {
        transform: translate,
        transition: drag === null && gesture.current === null ? ease : 'none',
        objectFit: 'contain'
    };
    const src = fullURL !== null && loaded.has(fullURL) ? fullURL : (thumbURL ?? fullURL);
    const fading = drag === null || !vertical ? 1 : Math.max(0.35, 1 - Math.max(0, drag.dy) / 400);

    const body = (
        <div
            role="dialog"
            aria-modal="true"
            aria-label={`${name}, ${position}`}
            data-testid="phone-chat-lightbox"
            data-index={String(index)}
            className="fixed inset-0 z-[60] flex flex-col"
            style={{ background: `rgba(0, 0, 0, ${String(fading)})`, color: '#FFFFFF', paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
        >
            <div className="flex h-[64px] shrink-0 items-center justify-between px-[12px]">
                <button ref={close} type="button" data-testid="phone-chat-lightbox-close" aria-label="Close the picture" className="flex h-[44px] w-[44px] items-center justify-center rounded-full" style={{ background: 'rgba(255, 255, 255, 0.12)' }} onClick={props.onClose}>
                    <ChatGlyph name="x" size={18} weight={2.2} />
                </button>
                <span className="text-[15px] font-semibold" data-testid="phone-chat-lightbox-position" aria-live="polite">
                    {position}
                </span>
                <span className="h-[44px] w-[44px]" aria-hidden />
            </div>
            <div
                ref={stage}
                data-testid="phone-chat-lightbox-stage"
                className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
                style={{ touchAction: 'none' }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerCancel}
            >
                {src === null ? (
                    <div className="text-[13px]" style={{ color: 'rgba(255, 255, 255, 0.6)' }}>
                        This picture is not available from here.
                    </div>
                ) : (
                    <img
                        key={image.ref}
                        src={src}
                        alt={name}
                        draggable={false}
                        decoding="async"
                        className="block h-full w-full select-none"
                        style={imageStyle}
                        onLoad={() => {
                            if (fullURL !== null && src === fullURL) setLoaded((held) => new Set(held).add(fullURL));
                        }}
                    />
                )}
                {/* A full image decodes off screen, then takes the thumbnail's place. */}
                {fullURL !== null && src !== fullURL ? <img aria-hidden alt="" src={fullURL} className="hidden" onLoad={() => setLoaded((held) => new Set(held).add(fullURL))} /> : null}
            </div>
            <div className="shrink-0 px-[18px] pt-[8px] pb-[14px]">
                {images.length > 1 ? (
                    <div className="mb-[12px] flex items-center justify-center gap-[2px]">
                        <button type="button" className="sr-only" aria-label="Previous picture" disabled={index === 0} onClick={() => go(index - 1)} />
                        {images.map((entry, at) => (
                            <span key={entry.image.ref} aria-hidden className="mx-[3px] block h-[7px] w-[7px] rounded-full" style={{ background: at === index ? '#FFFFFF' : 'rgba(255, 255, 255, 0.35)' }} />
                        ))}
                        <button type="button" className="sr-only" aria-label="Next picture" disabled={index === images.length - 1} onClick={() => go(index + 1)} />
                    </div>
                ) : null}
                <p className="m-0 truncate text-[17px] font-semibold" data-testid="phone-chat-lightbox-caption">
                    {image.source.trim() === '' ? 'Image' : image.source}
                </p>
                <p className="mt-[2px] mb-0 truncate text-[13px]" style={{ color: 'rgba(255, 255, 255, 0.6)' }}>
                    {meta.join(' · ')}
                </p>
                <p className="mt-[4px] mb-0 h-[18px] truncate text-[12.5px]" role="status" style={{ color: 'rgba(255, 255, 255, 0.75)' }}>
                    {notice ?? ''}
                </p>
                <div className="mt-[6px] flex gap-[10px]">
                    {device.shareFile === null ? null : (
                        <LightboxAction testID="phone-chat-lightbox-share" glyph="share" label="Share" onClick={share} />
                    )}
                    {device.copyImage === null ? null : <LightboxAction testID="phone-chat-lightbox-copy" glyph="copy" label="Copy" onClick={copy} />}
                    {props.onOpenImagePane === undefined ? null : (
                        <LightboxAction testID="phone-chat-lightbox-pane" glyph="image" label="Image pane" onClick={() => props.onOpenImagePane?.(image)} />
                    )}
                </div>
            </div>
        </div>
    );
    return typeof document === 'undefined' ? body : createPortal(body, document.body);
}

function LightboxAction(props: { readonly testID: string; readonly glyph: 'share' | 'copy' | 'image'; readonly label: string; readonly onClick: () => void }): ReactElement {
    return (
        <button
            type="button"
            data-testid={props.testID}
            className="flex h-[48px] min-w-0 flex-1 items-center justify-center gap-[8px] rounded-[14px] text-[15px] font-semibold"
            style={{ background: 'rgba(255, 255, 255, 0.12)', color: '#FFFFFF' }}
            onClick={props.onClick}
        >
            <ChatGlyph name={props.glyph} size={16} weight={2} />
            {props.label}
        </button>
    );
}
