/**
 * The kit's small parts, at the sizes DESIGN.md §5 sets: cards with an 18 to 20 pt radius, rows of
 * 54 to 60 pt that are tappable end to end, 13/700 uppercase section labels, chips, and icon
 * buttons no smaller than 44 pt. Colours are tokens (`chrome/tokens.ts`, `phone/style.ts`), so the
 * presets keep working.
 */

import { useEffect, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactElement, type ReactNode } from 'react';

import { tokens } from '../../chrome/tokens';
import { LONG_PRESS_MS } from '../../terminal';
import { phoneStyle } from '../style';

/** The thumb floor for an icon button (DESIGN.md §5: 44 to 48 pt, 48 in bars). */
export const PHONE_ICON_BUTTON_MIN_PX = 44;
/** A list row's height (DESIGN.md §5: 54 to 60 pt). */
export const PHONE_ROW_HEIGHT_PX = 58;

// ── Card ────────────────────────────────────────────────────────────────────────────────

export interface CardProps {
    readonly children: ReactNode;
    readonly testID?: string;
    /** `needsYou` outlines the card in the needs-you colour, for a waiting item. */
    readonly tone?: 'plain' | 'needsYou';
    /** `group` is the list card rows sit in: no padding, its rows draw their own. */
    readonly variant?: 'content' | 'group';
    readonly className?: string;
    readonly style?: CSSProperties;
    readonly dataAttributes?: Readonly<Record<string, string>>;
}

export function Card(props: CardProps): ReactElement {
    const group = props.variant === 'group';
    return (
        <div
            data-testid={props.testID}
            data-tone={props.tone ?? 'plain'}
            {...props.dataAttributes}
            className={`flex flex-col border ${group ? 'overflow-hidden rounded-[18px]' : 'gap-3 rounded-[20px] p-[14px]'} ${props.className ?? ''}`}
            style={{
                background: props.tone === 'needsYou' ? phoneStyle.needsYouCard : phoneStyle.card,
                borderColor: props.tone === 'needsYou' ? phoneStyle.needsYouBorder : phoneStyle.cardBorder,
                color: tokens.textPrimary,
                ...props.style
            }}
        >
            {props.children}
        </div>
    );
}

// ── Row ─────────────────────────────────────────────────────────────────────────────────

/** How long after a held press lifts its stray click may still arrive. */
const GHOST_CLICK_MS = 400;

/**
 * The click a browser may still send when a held press lifts, which lands on whatever the hold
 * opened under it: a sheet's scrim, which closes the sheet the moment it opened. Chromium sends
 * it when the hold raised no contextmenu (measured in the `phone-delete-workspace` scenario: the
 * lift's mousedown, mouseup and click all hit `phone-workspace-actions-scrim`), and iOS does with
 * the callout off. So the next click, if it comes within a moment and lands outside the element
 * that was held, is swallowed in the capture phase; the held element's own click is left to its
 * `consumed()`. The listener goes on that click, on the next press (a stray click always comes
 * before one), or after the moment, whichever is first.
 */
export function swallowGhostClick(held: Element | null): void {
    const doc = (globalThis as { document?: Document }).document;
    if (doc === undefined) return;
    const since = Date.now();
    const done = (): void => {
        doc.removeEventListener('click', swallow, true);
        doc.removeEventListener('pointerdown', done, true);
        doc.removeEventListener('touchstart', done, true);
        clearTimeout(timer);
    };
    const swallow = (event: Event): void => {
        done();
        if (Date.now() - since > GHOST_CLICK_MS) return;
        const target = event.target;
        if (held !== null && target instanceof Node && held.contains(target)) return;
        event.preventDefault();
        event.stopPropagation();
    };
    const timer = setTimeout(done, GHOST_CLICK_MS);
    doc.addEventListener('click', swallow, true);
    doc.addEventListener('pointerdown', done, true);
    doc.addEventListener('touchstart', done, true);
}

/** The long press a row (or a chip) answers: a timer that a move or a release cancels. */
export function useLongPress(onLongPress: (() => void) | undefined): {
    readonly handlers: {
        readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
        readonly onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
        readonly onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
        readonly onPointerCancel: () => void;
        readonly onPointerLeave: () => void;
    };
    /** True once, right after a long press fired: the click that ends that press is not a tap. */
    readonly consumed: () => boolean;
} {
    const press = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
    const fired = useRef(false);
    const cancel = (): void => {
        if (press.current !== null) clearTimeout(press.current.timer);
        press.current = null;
    };
    useEffect(() => cancel, []);
    return {
        handlers: {
            onPointerDown: (event) => {
                if (onLongPress === undefined || event.button > 0) return;
                cancel();
                fired.current = false;
                const timer = setTimeout(() => {
                    press.current = null;
                    fired.current = true;
                    onLongPress();
                }, LONG_PRESS_MS);
                press.current = { x: event.clientX, y: event.clientY, timer };
            },
            onPointerMove: (event) => {
                const pending = press.current;
                // A finger that travels is scrolling the list, never holding the row.
                if (pending !== null && Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > 10) cancel();
            },
            onPointerUp: (event) => {
                cancel();
                // The hold opened something under the finger: its lift is not a tap on that.
                if (fired.current) swallowGhostClick(event.currentTarget);
            },
            onPointerCancel: cancel,
            onPointerLeave: cancel
        },
        consumed: () => {
            const was = fired.current;
            fired.current = false;
            return was;
        }
    };
}

export interface RowProps {
    readonly testID: string;
    readonly onClick: () => void;
    /** A long press (and a right-click): the row's own actions. */
    readonly onLongPress?: (() => void) | undefined;
    readonly leading?: ReactNode;
    readonly title: ReactNode;
    readonly subtitle?: ReactNode;
    readonly subtitleColor?: string;
    readonly trailing?: ReactNode;
    /** The row is where the person is: `aria-current`, and a check is the caller's to draw. */
    readonly current?: boolean;
    /** Out of reach or stale: drawn dimmed, still tappable. */
    readonly dim?: boolean;
    readonly ariaLabel?: string | undefined;
    readonly indent?: number | undefined;
    readonly dataAttributes?: Readonly<Record<string, string>> | undefined;
}

/** A list row: leading mark, a title and a line under it, something on the right, all one button. */
export function Row(props: RowProps): ReactElement {
    const longPress = useLongPress(props.onLongPress);
    return (
        <button
            type="button"
            data-testid={props.testID}
            data-current={props.current === true ? 'true' : 'false'}
            aria-current={props.current === true ? 'true' : undefined}
            aria-label={props.ariaLabel}
            {...props.dataAttributes}
            className="flex w-full min-w-0 items-center gap-3 pr-[14px] text-left"
            style={{
                minHeight: PHONE_ROW_HEIGHT_PX,
                paddingLeft: 14 + (props.indent ?? 0),
                color: tokens.textPrimary,
                opacity: props.dim === true ? 0.55 : 1,
                WebkitTouchCallout: 'none',
                userSelect: 'none'
            } as CSSProperties}
            {...longPress.handlers}
            onContextMenu={(event) => {
                if (props.onLongPress === undefined) return;
                event.preventDefault();
                if (longPress.consumed()) return;
                props.onLongPress();
            }}
            onClick={() => {
                if (longPress.consumed()) return;
                props.onClick();
            }}
        >
            {props.leading}
            <span className="flex min-w-0 flex-1 flex-col gap-[2px] py-2">
                <span className="truncate text-[15.5px] font-semibold leading-tight">{props.title}</span>
                {props.subtitle === undefined || props.subtitle === null ? null : (
                    <span className="truncate text-[12.5px]" style={{ color: props.subtitleColor ?? tokens.textSecondary }}>
                        {props.subtitle}
                    </span>
                )}
            </span>
            {props.trailing}
        </button>
    );
}

/** The thin line between rows in a group card. */
export function RowDivider(): ReactElement {
    return <span aria-hidden className="mx-[14px] block h-px shrink-0" style={{ background: phoneStyle.cardBorder }} />;
}

// ── SectionLabel ────────────────────────────────────────────────────────────────────────

export interface SectionLabelProps {
    readonly children: ReactNode;
    readonly count?: number | undefined;
    readonly tone?: 'plain' | 'needsYou';
    readonly trailing?: ReactNode;
    readonly testID?: string;
    readonly as?: 'h2' | 'h3';
}

export function SectionLabel(props: SectionLabelProps): ReactElement {
    const color = props.tone === 'needsYou' ? phoneStyle.needsYou : tokens.textSecondary;
    const Heading = props.as ?? 'h2';
    return (
        <div data-testid={props.testID} className="flex min-h-[36px] items-center gap-2 px-[18px] pt-[10px] pb-[6px]">
            <Heading className="m-0 text-[13px] font-bold tracking-[0.07em] uppercase" style={{ color }}>
                {props.children}
            </Heading>
            {props.count === undefined ? null : (
                <span className="text-[13px] font-bold" style={{ color }}>
                    {String(props.count)}
                </span>
            )}
            {props.trailing === undefined ? null : <span className="ml-auto flex items-center">{props.trailing}</span>}
        </div>
    );
}

// ── Chip ────────────────────────────────────────────────────────────────────────────────

export interface ChipProps {
    readonly testID: string;
    readonly onClick: () => void;
    readonly children: ReactNode;
    readonly selected?: boolean;
    readonly leading?: ReactNode;
    /** A count after the label, in the running green (Services' "1"). */
    readonly count?: number | undefined;
    readonly ariaLabel?: string;
    readonly disabled?: boolean;
}

/** A pill-shaped action or filter: 38 pt tall, its whole width a target. */
export function Chip(props: ChipProps): ReactElement {
    return (
        <button
            type="button"
            data-testid={props.testID}
            aria-pressed={props.selected === undefined ? undefined : props.selected}
            aria-label={props.ariaLabel}
            disabled={props.disabled ?? false}
            className="flex h-[38px] shrink-0 items-center gap-[7px] rounded-full border px-[13px] text-[13.5px] font-semibold whitespace-nowrap"
            style={{
                background: props.selected === true ? tokens.textPrimary : phoneStyle.raised,
                borderColor: props.selected === true ? tokens.textPrimary : phoneStyle.raisedBorder,
                color: props.selected === true ? tokens.windowBackground : tokens.textPrimary,
                opacity: props.disabled === true ? 0.45 : 1
            }}
            onClick={props.onClick}
        >
            {props.leading}
            {props.children}
            {props.count === undefined ? null : <span style={{ color: tokens.statusRunning }}>{String(props.count)}</span>}
        </button>
    );
}

// ── IconButton ──────────────────────────────────────────────────────────────────────────

export interface IconButtonProps {
    readonly testID: string;
    /** Every icon button says what it does: it is the only label a screen reader gets. */
    readonly label: string;
    readonly onClick: () => void;
    readonly children: ReactNode;
    /** The box: never under 44 (the thumb floor); 48 in bars, 58 for the bottom bar's circles. */
    readonly size?: number;
    /** `plain` is a glyph on nothing; `raised` a circle on the bar's fill; `accent` the primary action. */
    readonly tone?: 'plain' | 'raised' | 'accent';
    readonly expanded?: boolean;
    readonly disabled?: boolean;
    readonly haspopup?: boolean;
}

export function IconButton(props: IconButtonProps): ReactElement {
    const size = Math.max(PHONE_ICON_BUTTON_MIN_PX, props.size ?? PHONE_ICON_BUTTON_MIN_PX);
    const tone = props.tone ?? 'plain';
    return (
        <button
            type="button"
            data-testid={props.testID}
            aria-label={props.label}
            aria-expanded={props.expanded}
            aria-haspopup={props.haspopup === true ? 'dialog' : undefined}
            disabled={props.disabled ?? false}
            className={`flex shrink-0 items-center justify-center ${tone === 'plain' ? 'rounded-[12px]' : 'rounded-full border'}`}
            style={{
                width: size,
                height: size,
                color: tone === 'accent' ? phoneStyle.onAccent : tone === 'raised' ? tokens.textPrimary : tokens.textSecondary,
                background: tone === 'accent' ? phoneStyle.accentFill : tone === 'raised' ? phoneStyle.bar : 'transparent',
                borderColor: tone === 'accent' ? phoneStyle.accentFill : phoneStyle.barBorder,
                boxShadow: tone === 'plain' ? 'none' : phoneStyle.shadow,
                opacity: props.disabled === true ? 0.45 : 1
            }}
            onClick={props.onClick}
        >
            {props.children}
        </button>
    );
}
