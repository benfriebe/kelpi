/**
 * The key bar, drawn and inert: the live preview at the top of Settings' Key bar keys editor
 * (`phone/settings/PhoneKeyBarEditor.tsx`, the customisable bar, 2026-12-05).
 *
 * It is the bar's own geometry and the bar's own caps (`KeyBar.tsx` {@link KeyCap}, {@link DoneCap}),
 * so what it shows at the phone's width is what the first screen of the real bar shows: the same
 * zones, gaps, widths and corner symbols, with raw mode's Done after Enter because Auto (the
 * default) draws the bar in raw mode. Nothing in it is a button and nothing in it sends a key. The
 * middle still scrolls, so the person can see the end of a long set, and it is outlined, because
 * it is the part the editor changes: the ends stay where they are.
 */

import { useCallback, useLayoutEffect, useRef, useState, type ReactElement } from 'react';

import { tokens } from '../chrome/tokens';
import {
    DoneCap,
    KEY_ARROW_GAP_PX,
    KEY_BAR_GAP_PX,
    KEY_BAR_HEIGHT_PX,
    KEY_BAR_LEFT_KEYS,
    KEY_BAR_RIGHT_KEYS,
    KeyCap,
    type KeyBarKey,
    type KeyBarSet
} from './KeyBar';

/** The preview's hook, with the set it shows as its value. */
export const KEY_BAR_PREVIEW_ATTR = 'data-key-bar-preview';

export interface KeyBarPreviewProps {
    readonly set: KeyBarSet;
    /** The middle to draw, in order. */
    readonly middle: readonly KeyBarKey[];
    /** Draw raw mode's Done after Enter (the default: Auto shows the bar in raw mode). */
    readonly done?: boolean | undefined;
    readonly testID?: string | undefined;
}

/** "Esc, Ctrl; Tab, Shift, Control C; Left arrow, …, Enter": the preview's accessible name. */
export function keyBarPreviewLabel(middle: readonly KeyBarKey[]): string {
    const names = (keys: readonly KeyBarKey[]): string => keys.map((key) => key.name).join(', ');
    const middleWords = middle.length === 0 ? 'no keys' : names(middle);
    return `Key bar preview. Fixed: ${names(KEY_BAR_LEFT_KEYS)}. Yours: ${middleWords}. Fixed: ${names(KEY_BAR_RIGHT_KEYS)}.`;
}

function Slot(props: { readonly keyDef: KeyBarKey }): ReactElement {
    return (
        <span data-preview-key={props.keyDef.id} className="flex h-full shrink-0 items-center justify-center">
            <KeyCap keyDef={props.keyDef} />
        </span>
    );
}

export function KeyBarPreview(props: KeyBarPreviewProps): ReactElement {
    /*
     * The bar's edge fade, measured the same way (`KeyBar.tsx`, "the middle's edges"): the third key
     * of a set is half under it on a phone, and the preview is only honest if it shows that too.
     */
    const middleRef = useRef<HTMLDivElement | null>(null);
    const [fade, setFade] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });
    const measureFade = useCallback((): void => {
        const middle = middleRef.current;
        if (middle === null) return;
        const left = middle.scrollLeft > 1;
        const right = middle.scrollLeft + middle.clientWidth < middle.scrollWidth - 1;
        setFade((previous) => (previous.left === left && previous.right === right ? previous : { left, right }));
    }, []);
    const signature = props.middle.map((key) => key.id).join(' ');
    useLayoutEffect(() => {
        measureFade();
    }, [signature, measureFade]);
    const maskImage =
        fade.left || fade.right
            ? `linear-gradient(to right, ${fade.left ? 'transparent 0, black 18px' : 'black 0'}, ${fade.right ? 'black calc(100% - 22px), transparent 100%' : 'black 100%'})`
            : undefined;
    const arrows = KEY_BAR_RIGHT_KEYS.filter((key) => key.width === 'arrow');
    const rest = KEY_BAR_RIGHT_KEYS.filter((key) => key.width !== 'arrow');
    return (
        <div
            data-testid={props.testID ?? 'key-bar-preview'}
            {...{ [KEY_BAR_PREVIEW_ATTR]: props.set }}
            role="img"
            aria-label={keyBarPreviewLabel(props.middle)}
            className="flex w-full shrink-0 items-stretch"
            style={{
                height: KEY_BAR_HEIGHT_PX,
                gap: KEY_BAR_GAP_PX,
                paddingLeft: KEY_BAR_GAP_PX,
                paddingRight: KEY_BAR_GAP_PX,
                boxSizing: 'border-box',
                borderTop: `1px solid ${tokens.divider}`,
                borderBottom: `1px solid ${tokens.divider}`,
                backgroundColor: tokens.headerBackground,
                userSelect: 'none',
                WebkitUserSelect: 'none'
            }}
        >
            <div className="flex shrink-0 items-stretch" style={{ gap: KEY_BAR_GAP_PX }}>
                {KEY_BAR_LEFT_KEYS.map((key) => (
                    <Slot key={key.id} keyDef={key} />
                ))}
            </div>
            {/*
             * The bar's own middle box: the 1 px dividers either side, then the scroller. The
             * outline marks the part the editor changes; it is drawn inside the box (so it costs
             * the preview no pixel the real bar has) and outside the scroller (so the fade does not
             * take it with the keys).
             */}
            <div
                className="flex min-w-0 flex-1"
                style={{
                    borderLeft: `1px solid ${tokens.divider}`,
                    borderRight: `1px solid ${tokens.divider}`,
                    boxShadow: `inset 0 0 0 1.5px color-mix(in srgb, ${tokens.accent} 70%, transparent)`,
                    borderRadius: 6
                }}
            >
                <div
                    ref={middleRef}
                    data-preview-middle=""
                    onScroll={measureFade}
                    className="flex h-full min-w-0 flex-1 items-stretch overflow-x-auto"
                    style={{
                        gap: KEY_BAR_GAP_PX,
                        paddingLeft: KEY_BAR_GAP_PX,
                        paddingRight: KEY_BAR_GAP_PX,
                        scrollbarWidth: 'none',
                        overscrollBehaviorX: 'contain',
                        ...(maskImage === undefined ? {} : { maskImage, WebkitMaskImage: maskImage })
                    }}
                >
                    {props.middle.map((key) => (
                        <Slot key={key.id} keyDef={key} />
                    ))}
                </div>
            </div>
            <div className="flex shrink-0 items-stretch" style={{ gap: KEY_BAR_GAP_PX }}>
                <div className="flex shrink-0 items-stretch" style={{ gap: KEY_ARROW_GAP_PX }}>
                    {arrows.map((key) => (
                        <Slot key={key.id} keyDef={key} />
                    ))}
                </div>
                {rest.map((key) => (
                    <Slot key={key.id} keyDef={key} />
                ))}
                {props.done === false ? null : (
                    <span className="flex h-full shrink-0 items-center justify-center">
                        <DoneCap />
                    </span>
                )}
            </div>
        </div>
    );
}
