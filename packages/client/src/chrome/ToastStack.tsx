/**
 * The corner toast stack, and the cards it draws.
 *
 * The cards are their own component because two documents draw them: this page, and the shell's
 * corner layer (`overlay/corner.tsx`), which draws them above the web pages (`./corner-layer.ts`
 * has the why). One component, one stylesheet, so the two cannot drift.
 */

import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react';

import { useCornerLayer, type CornerAction, type CornerContent, type CornerLeftovers, type CornerOldHosts, type CornerToast } from './corner-layer';
import { LeftoverServicesNotice } from './LeftoverServicesNotice';
import { useOverlayPresence } from './modal-presence';
import { OldTerminalHostNotice } from './OldTerminalHostNotice';
import { toastFloorPx } from './toast-floor';
import { tokens } from './tokens';

export interface ToastCardsProps {
    readonly toasts: readonly CornerToast[];
    /** #372's standing card at the bottom of the stack, or null. */
    readonly oldHosts: CornerOldHosts | null;
    /**
     * A click on toast `id`, here or on the shell's layer. App dismisses it, copying a prompt the
     * toast holds first (`activateToast`): the page's own card is the click's user gesture, and a
     * click relayed from the layer copies from the page without one.
     */
    readonly onDismiss: (id: string) => void;
    readonly onRestartOldHosts: () => void;
    readonly onLaterOldHosts: () => void;
    /** docs/running-services.md §7: stacks left by deleted worktrees, or null. */
    readonly leftovers?: CornerLeftovers | null | undefined;
    readonly onLaterLeftovers?: (() => void) | undefined;
    readonly onReviewLeftovers?: (() => void) | undefined;
    readonly onStopLeftovers?: (() => void) | undefined;
}

export function ToastCards(props: ToastCardsProps): ReactElement {
    return (
        <>
            {props.toasts.map((toast) => (
                <button
                    key={toast.id}
                    type="button"
                    data-testid={`toast-${toast.id}`}
                    className="max-w-[320px] rounded-md px-3 py-2 text-left"
                    style={{
                        background: tokens.surfaceBackground,
                        border: `1px solid ${tokens.divider}`,
                        boxShadow: '0 8px 24px rgba(0,0,0,0.35)'
                    }}
                    {...(toast.copy === true ? { 'data-copy': 'true' } : {})}
                    onClick={() => props.onDismiss(toast.id)}
                >
                    <span className="block text-[12px] font-medium" style={{ color: tokens.textPrimary }}>
                        {toast.title}
                    </span>
                    {/* `break-words`: a body carrying a filesystem path or a URL is one
                        unbreakable token whose min-content width blows straight through
                        `max-w-[320px]`, pushing the toast off the right edge of the window. */}
                    <span className="block break-words text-[11px]" style={{ color: tokens.textSecondary }}>
                        {toast.body}
                    </span>
                </button>
            ))}
            {props.oldHosts === null ? null : (
                <OldTerminalHostNotice
                    hosts={props.oldHosts.hosts}
                    restarting={props.oldHosts.restarting}
                    onRestart={props.onRestartOldHosts}
                    onLater={props.onLaterOldHosts}
                />
            )}
            {props.leftovers === null || props.leftovers === undefined ? null : (
                <LeftoverServicesNotice
                    groups={props.leftovers.groups}
                    canReview={props.leftovers.canReview}
                    onLater={() => props.onLaterLeftovers?.()}
                    onReview={() => props.onReviewLeftovers?.()}
                    onStop={() => props.onStopLeftovers?.()}
                />
            )}
        </>
    );
}

/**
 * A store toast as both documents draw it: what the card shows, and whether a click copies. The
 * text a click copies (`Toast.copyText`) never leaves the page.
 */
function cornerToast(toast: CornerToast & { readonly copyText?: string | undefined }): CornerToast {
    const { id, title, body } = toast;
    return toast.copyText === undefined ? { id, title, body } : { id, title, body, copy: true };
}

/**
 * Laid out but not painted: the layer is drawing these cards, and this copy is still the box it
 * draws them in. Not `visibility: hidden`, which would also drop the cards from hit testing and
 * leave a CDP click on a toast landing on whatever is behind it.
 */
const DRAWN_BY_LAYER: CSSProperties = { opacity: 0 };

/** How often a phone's stack looks again for the chrome it must sit above, while it shows. */
const FLOOR_RECHECK_MS = 400;
/** Before the first look: the bottom bar's clearance, roughly. */
const FLOOR_FALLBACK_PX = 96;

export interface ToastStackProps extends ToastCardsProps {
    /**
     * The phone form factor: the stack sits above the phone's bottom chrome (`toast-floor.ts`)
     * across the screen's width, rather than in the window's corner. False (the default) is the
     * desktop's corner, unchanged.
     */
    readonly phone?: boolean | undefined;
}

/** The in-app fallback for a notification the browser would not (or could not) show. */
export function ToastStack(props: ToastStackProps): ReactElement | null {
    const root = useRef<HTMLDivElement | null>(null);
    const phone = props.phone === true;
    const { toasts, oldHosts } = props;
    const leftovers = props.leftovers ?? null;
    const content = useMemo<CornerContent | null>(
        () =>
            toasts.length === 0 && oldHosts === null && leftovers === null
                ? null
                : { toasts: toasts.map(cornerToast), oldHosts, leftovers },
        [toasts, oldHosts, leftovers]
    );
    const onAction = (action: CornerAction): void => {
        switch (action.kind) {
            case 'dismiss':
                props.onDismiss(action.id);
                return;
            case 'restart-old-hosts':
                props.onRestartOldHosts();
                return;
            case 'later-old-hosts':
                props.onLaterOldHosts();
                return;
            case 'later-leftovers':
                props.onLaterLeftovers?.();
                return;
            case 'review-leftovers':
                props.onReviewLeftovers?.();
                return;
            case 'stop-leftovers':
                props.onStopLeftovers?.();
                return;
        }
    };
    const layer = useCornerLayer(root, content, onAction);
    /*
     * H1: a toast is DOM and a web pane's page is a native view drawn over it, so an unparked page
     * simply eats the notification. Where the shell's corner layer is drawing the stack, the stack
     * is above every page and nothing has to park: the page under it stays live, scrolls, and keeps
     * the keyboard. Everywhere else (a browser, a phone, an older shell, a layer that died) the
     * stack parks the panes it covers, as it always did.
     *
     * §N26: its RECT, not the window. A window modal is also what `interaction/surface.ts` stands a
     * PROMPT down for (§2.3), and a corner box has no business owning the window; an unmeasured rect
     * still parks every pane, so H1's guarantee is unchanged.
     */
    useOverlayPresence(root, content !== null && !layer);
    /*
     * The integration of the phone UI rebuild: on a phone, above the bottom bar, the Undo snackbar
     * and the session's toolbar, dock and key bar (`toast-floor.ts`), looked up again while the
     * stack shows, since those come and go without this component hearing of it.
     */
    const [floor, setFloor] = useState<number | null>(null);
    const showing = content !== null;
    useLayoutEffect(() => {
        if (!phone || !showing || typeof document === 'undefined') return;
        const look = (): void => setFloor(toastFloorPx(root.current?.ownerDocument ?? document));
        look();
        const timer = setInterval(look, FLOOR_RECHECK_MS);
        const win = root.current?.ownerDocument.defaultView ?? null;
        win?.addEventListener('resize', look);
        return () => {
            clearInterval(timer);
            win?.removeEventListener('resize', look);
        };
    }, [phone, showing]);
    if (content === null) return null;
    const placement: CSSProperties | undefined = phone ? { bottom: (floor ?? FLOOR_FALLBACK_PX) + 8, left: 12, right: 12, alignItems: 'flex-end' } : undefined;
    return (
        <div
            ref={root}
            data-testid="toast-stack"
            data-drawn-by={layer ? 'shell' : 'page'}
            data-placement={phone ? 'phone' : 'corner'}
            className={phone ? 'absolute z-40 flex flex-col gap-2' : 'absolute bottom-8 right-3 z-40 flex flex-col gap-2'}
            style={layer ? { ...placement, ...DRAWN_BY_LAYER } : placement}
        >
            <ToastCards {...props} toasts={content.toasts} />
        </div>
    );
}
