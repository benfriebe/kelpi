/**
 * The phone shell's older primitives: a thumb-sized button, the safe-area insets, and the plain
 * sheet the form sheets (Add host, New workspace, Notifications, Services, Jump to…) are built
 * from. The rebuild's own parts, the detented sheet among them, are the kit (`kit/`).
 *
 * **An owner-directed divergence from the shipped Swift app**, like every phone rule in this
 * program (there is no Swift phone UI; `chrome/form-factor.ts` says so once for all of it).
 *
 * Every sheet registers with `chrome/modal-presence.ts` for as long as it is open, exactly as B5's
 * two full-screen sheets and every desktop dialog do, so a live web pane's view is parked and the
 * assembly's `modalOpen` predicate sees it without being told. A sheet takes DOM focus when it
 * opens: that is what lets Escape reach its own handler, and it is what puts a software keyboard
 * AWAY when a drawer slides over the terminal (the caret leaves the engine's textarea). It does
 * not hand the caret back when it closes - C5's rule (`mayClaimPaneCaret`): on a phone the
 * keyboard rises only when the person taps the terminal.
 */

import { useLayoutEffect, useRef, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject } from 'react';

import { useModalPresence } from '../chrome/modal-presence';
import { tokens } from '../chrome/tokens';
import { phoneStyle } from './style';

/** The smallest box a thumb can hit reliably; the same floor B5's sheets use. */
export const PHONE_ROW_MIN_PX = 44;

/**
 * `calc()`-wrapped so jsdom keeps the declaration (B5 measured that a bare `env()` is dropped by a
 * parser that does not know it, while the `calc()` form round-trips verbatim).
 */
export const PHONE_SAFE_AREA = {
    top: 'calc(env(safe-area-inset-top))',
    bottom: 'calc(env(safe-area-inset-bottom))',
    left: 'calc(env(safe-area-inset-left))',
    right: 'calc(env(safe-area-inset-right))'
} as const;

/**
 * The space under anything docked to the bottom edge: the home indicator's inset, but never less
 * than 16 px.
 *
 * Android reports no safe area for a display's rounded corners, so a control docked flush to the
 * bottom (New's Create, the session toolbar's Next, Search's field) had its corner clipped by the
 * glass on the owner's phone (device round, 2026-12-01). 16 px keeps a pill button inside a corner
 * radius of about 60 px; a phone with a home indicator already reports more and gets that.
 */
export const PHONE_BOTTOM_GUTTER = 'max(env(safe-area-inset-bottom), 16px)';

export interface PhoneButtonProps {
    readonly testID: string;
    readonly onClick: () => void;
    readonly children: ReactNode;
    readonly ariaLabel?: string | undefined;
    readonly ariaExpanded?: boolean | undefined;
    readonly disabled?: boolean | undefined;
    readonly danger?: boolean | undefined;
    readonly buttonRef?: RefObject<HTMLButtonElement | null> | undefined;
    readonly className?: string | undefined;
}

/** A thumb-sized, accent-coloured text/glyph button. */
export function PhoneButton(props: PhoneButtonProps): ReactElement {
    return (
        <button
            ref={props.buttonRef ?? null}
            type="button"
            data-testid={props.testID}
            aria-label={props.ariaLabel ?? undefined}
            aria-expanded={props.ariaExpanded ?? undefined}
            disabled={props.disabled ?? false}
            className={`flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded px-2 text-[15px] ${props.className ?? ''}`}
            style={{
                color: props.danger === true ? '#E5484D' : tokens.accent,
                minHeight: `${String(PHONE_ROW_MIN_PX)}px`,
                minWidth: `${String(PHONE_ROW_MIN_PX)}px`,
                opacity: props.disabled === true ? 0.4 : 1
            }}
            onClick={props.onClick}
        >
            {props.children}
        </button>
    );
}

/**
 * A dialog's focus: taken when it opens, kept inside it while it is up (Tab and Shift-Tab wrap at
 * its ends, so a keyboard or a screen reader cannot walk into the shell behind the scrim), and
 * handed back to whatever opened it when it closes, so VoiceOver lands where the person was.
 */
export function useDialogFocus(open: boolean, panelRef: RefObject<HTMLDivElement | null>): (event: KeyboardEvent<HTMLDivElement>) => void {
    const opener = useRef<Element | null>(null);
    // A layout effect, so it runs before a sheet's own (a child's run first): the opener is still
    // the control that was tapped, and a sheet that focuses a field of its own does so after this.
    useLayoutEffect(() => {
        if (!open) return;
        opener.current = document.activeElement;
        panelRef.current?.focus();
        return () => {
            const back = opener.current as HTMLElement | null;
            opener.current = null;
            // Only back to a control: a text field (a terminal's textarea above all) taking focus
            // raises the software keyboard, which on a phone only a tap may do (C5, above).
            const control = back !== null && (back.tagName === 'BUTTON' || back.tagName === 'A');
            if (control && back.isConnected) back.focus();
        };
    }, [open, panelRef]);

    return (event: KeyboardEvent<HTMLDivElement>): void => {
        if (event.key !== 'Tab') return;
        const panel = panelRef.current;
        if (panel === null) return;
        const focusable = Array.from(panel.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'));
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
            event.preventDefault();
            last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
        }
    };
}

export interface PhoneSheetProps {
    readonly open: boolean;
    /** `bottom` slides up from the home edge; `left` is the drawer. */
    readonly side: 'bottom' | 'left';
    readonly label: string;
    readonly testID: string;
    readonly onClose: () => void;
    readonly children: ReactNode;
    /** A bottom sheet that takes nearly the whole screen (the Needs-you list, Jump's results). */
    readonly tall?: boolean | undefined;
}

/**
 * A modal sheet: a scrim that closes on tap, a panel that closes on Escape, focus on open.
 *
 * `fixed` against the viewport for the reason B5 recorded on the Settings sheet: the phone shell
 * is the assembly and a sheet must not care what box it was mounted in.
 */
export function PhoneSheet(props: PhoneSheetProps): ReactElement | null {
    const panelRef = useRef<HTMLDivElement | null>(null);
    useModalPresence(props.open);
    const trapTab = useDialogFocus(props.open, panelRef);

    if (!props.open) return null;

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        trapTab(event);
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
    };

    const bottom = props.side === 'bottom';
    return (
        <div
            data-testid={props.testID}
            data-phone-sheet-side={props.side}
            className="fixed inset-0 z-40 flex"
            style={{ flexDirection: bottom ? 'column' : 'row-reverse' }}
        >
            {/* The scrim is what "tap outside" hits; the panel is a sibling so its taps stay its own. */}
            <div
                data-testid={`${props.testID}-scrim`}
                className="min-h-0 min-w-0 flex-1"
                style={{ background: phoneStyle.scrim }}
                onClick={props.onClose}
            />
            <div
                ref={panelRef}
                role="dialog"
                aria-modal="true"
                aria-label={props.label}
                tabIndex={-1}
                data-testid={`${props.testID}-panel`}
                className={
                    bottom
                        ? `flex ${props.tall === true ? 'h-[92vh]' : 'max-h-[75vh]'} shrink-0 flex-col overflow-hidden rounded-t-2xl outline-none`
                        : 'flex h-full w-[82vw] max-w-[340px] shrink-0 flex-col overflow-hidden outline-none'
                }
                style={{
                    background: tokens.surfaceBackground,
                    color: tokens.textPrimary,
                    boxShadow: '0 -4px 24px rgba(0, 0, 0, 0.35)',
                    paddingBottom: PHONE_BOTTOM_GUTTER,
                    ...(bottom
                        ? { paddingLeft: PHONE_SAFE_AREA.left, paddingRight: PHONE_SAFE_AREA.right }
                        : { paddingTop: PHONE_SAFE_AREA.top, paddingLeft: PHONE_SAFE_AREA.left })
                }}
                onKeyDown={onKeyDown}
            >
                {props.children}
            </div>
        </div>
    );
}

export interface PhoneSheetHeaderProps {
    readonly title: string;
    readonly testID: string;
    readonly onClose: () => void;
    readonly leading?: ReactNode;
}

/** One header shape for every sheet: a title and Close on the trailing edge. */
export function PhoneSheetHeader(props: PhoneSheetHeaderProps): ReactElement {
    return (
        <div
            data-testid={props.testID}
            className="flex shrink-0 items-center gap-2 border-b px-3"
            style={{ borderColor: tokens.divider, minHeight: `${String(PHONE_ROW_MIN_PX)}px` }}
        >
            {props.leading}
            <span className="truncate text-[15px] font-semibold" style={{ color: tokens.textPrimary }}>
                {props.title}
            </span>
            <span className="ml-auto">
                <PhoneButton testID={`${props.testID}-close`} onClick={props.onClose}>
                    Close
                </PhoneButton>
            </span>
        </div>
    );
}

export interface PhoneRowProps {
    readonly testID: string;
    readonly onClick: () => void;
    readonly children: ReactNode;
    readonly active?: boolean | undefined;
    readonly danger?: boolean | undefined;
    readonly disabled?: boolean | undefined;
    readonly ariaLabel?: string | undefined;
}

/** A full-width list row at the thumb floor. */
export function PhoneRow(props: PhoneRowProps): ReactElement {
    return (
        <button
            type="button"
            data-testid={props.testID}
            data-active={props.active === true ? 'true' : 'false'}
            aria-label={props.ariaLabel ?? undefined}
            disabled={props.disabled ?? false}
            className="flex w-full items-center gap-3 px-4 text-left text-[15px]"
            style={{
                minHeight: `${String(PHONE_ROW_MIN_PX)}px`,
                color: props.danger === true ? '#E5484D' : tokens.textPrimary,
                background: props.active === true ? tokens.selectionFill : 'transparent',
                opacity: props.disabled === true ? 0.4 : 1
            }}
            onClick={props.onClick}
        >
            {props.children}
        </button>
    );
}

/** The pane-status dot the sidebar and the footer draw, at header size. */
export function statusDotColor(status: string): string | null {
    if (status === 'waitingForInput') return tokens.statusWaiting;
    if (status === 'running') return tokens.statusRunning;
    return null;
}
