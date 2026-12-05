/**
 * The session's one header row (DESIGN.md §3.4, prototype `Approve` and `Running`): what this pane
 * is and what it is doing, 48 pt tall under the safe area.
 *
 *   [glyph]  Claude                                [⋯]
 *            ● needs permission · 4m
 *
 * The name follows "words, not paths" (`naming.ts` `phonePaneName`): the pane's name, and for an
 * agent the task it set ("Claude · Fix the flaky tests"). The status is a word in its
 * kind's colour (`kit/status.tsx`), with how long: waiting since the phone first saw it, working
 * since the agent's run began. ⋯ opens the pane's actions, which is where Find…, Copy last output
 * and Select text live.
 *
 * Device round 3 took the old `>_` / `Aa` toggle away: Terminal and Text looked the same on a
 * phone-sized pane, and Text is now a temporary mode the pane's actions open. Phase 2 brings a
 * toggle back for Chat (CHAT-VIEW.md §5.1, `session-view.ts`): for an agent pane whose transcript
 * the daemon found, a segmented control left of ⋯ switches between the two PLACES, a speech bubble
 * (Chat) and `>_` (Terminal), 32 pt tall in a 44 pt target. It pushes nothing on the history:
 * places are not levels of the stack.
 *
 * In the layout grid the same row says so, and its Done takes the person back to one pane.
 */

import type { ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import type { PhoneSessionPlace } from './session-view';
import { ageWords, useWaitClock, waitedFor } from '../attention';
import { PhoneGlyph, type PhoneGlyphName } from '../glyphs';
import { IconButton, PHONE_STATUS, StatusDot, statusWords, type PhoneStatusKind } from '../kit';
import { phoneStyle } from '../style';
import { PHONE_SAFE_AREA } from '../ui';

/** The header's own height, under the safe area (DESIGN.md §3.4). */
export const PHONE_SESSION_HEADER_PX = 48;

export interface PhoneSessionHeaderProps {
    /** The pane's type glyph (`parts.ts` `paneTypeGlyph`): the agent's mark for an agent. */
    readonly glyph: PhoneGlyphName;
    readonly title: string;
    readonly status: PhoneStatusKind;
    /** While the pane waits: the attention item's key, for how long it has. */
    readonly waitingKey: string | null;
    /** While it works: when the run began (epoch ms). */
    readonly startedAt: number | null;
    readonly menuOpen: boolean;
    readonly onMenu: () => void;
    /** Chat and Terminal, for a pane that offers both: the place on screen and the switch. */
    readonly places?: { readonly current: PhoneSessionPlace; readonly onChange: (place: PhoneSessionPlace) => void } | undefined;
}

const PLACE_GLYPH: Readonly<Record<PhoneSessionPlace, { readonly glyph: PhoneGlyphName; readonly label: string }>> = {
    chat: { glyph: 'bubble', label: 'Chat' },
    terminal: { glyph: 'terminal', label: 'Terminal' }
};

/**
 * The places toggle (CHAT-VIEW.md §5.1, the prototype's `.seg`): two segments in a 32 pt pill, each
 * a button with a 44 pt target and `aria-pressed`, named in words for a screen reader.
 */
export function PhonePlaceToggle(props: { readonly current: PhoneSessionPlace; readonly onChange: (place: PhoneSessionPlace) => void }): ReactElement {
    return (
        <div role="group" aria-label="Show the pane as" data-testid="phone-place-toggle" data-place={props.current} className="flex h-[44px] shrink-0 items-center">
            <div className="flex h-[32px] items-stretch rounded-[9px] border p-[2px]" style={{ borderColor: phoneStyle.barBorder, background: phoneStyle.sunken }}>
                {(['chat', 'terminal'] as const).map((place) => {
                    const on = props.current === place;
                    return (
                        <button
                            key={place}
                            type="button"
                            data-testid={`phone-place-${place}`}
                            aria-pressed={on}
                            aria-label={PLACE_GLYPH[place].label}
                            className="relative flex w-[38px] items-center justify-center rounded-[7px] before:absolute before:-inset-y-[8px] before:inset-x-0 before:content-['']"
                            style={{ background: on ? phoneStyle.selected : 'transparent', color: on ? tokens.textPrimary : tokens.textSecondary }}
                            onClick={() => {
                                if (!on) props.onChange(place);
                            }}
                        >
                            <PhoneGlyph name={PLACE_GLYPH[place].glyph} size={place === 'chat' ? 15 : 16} weight={2} />
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

function StatusLine(props: { readonly kind: PhoneStatusKind; readonly waitingKey: string | null; readonly startedAt: number | null }): ReactElement {
    const now = useWaitClock();
    const age = props.waitingKey !== null ? waitedFor(props.waitingKey, now) : props.kind === 'working' && props.startedAt !== null ? ageWords(props.startedAt, now) : null;
    const style = PHONE_STATUS[props.kind];
    return (
        <span
            data-testid="phone-pane-status"
            data-status-kind={props.kind}
            data-waiting={style.needsYou ? 'true' : 'false'}
            className="flex min-w-0 items-center gap-[6px] text-[12.5px] font-semibold"
            style={{ color: props.kind === 'idle' ? tokens.textSecondary : style.color }}
        >
            <StatusDot kind={props.kind} size={7} />
            <span className="truncate">{statusWords(props.kind, age)}</span>
        </span>
    );
}

export function PhoneSessionHeader(props: PhoneSessionHeaderProps): ReactElement {
    const style = PHONE_STATUS[props.status];
    return (
        <div data-testid="phone-header" className="shrink-0 border-b" style={{ borderColor: tokens.divider, paddingTop: PHONE_SAFE_AREA.top }}>
            <div className="flex items-center gap-[10px] pr-[6px] pl-[14px]" style={{ height: PHONE_SESSION_HEADER_PX }}>
                <span
                    aria-hidden
                    className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[8px]"
                    style={{ background: props.status === 'idle' ? phoneStyle.well : style.fill, color: props.status === 'idle' ? tokens.textSecondary : style.color }}
                >
                    <PhoneGlyph name={props.glyph} size={16} weight={2} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[15px] font-semibold" data-testid="phone-pane-title" style={{ color: tokens.textPrimary }}>
                        {props.title}
                    </span>
                    <StatusLine kind={props.status} waitingKey={props.waitingKey} startedAt={props.startedAt} />
                </span>
                {props.places === undefined ? null : <PhonePlaceToggle current={props.places.current} onChange={props.places.onChange} />}
                <IconButton testID="phone-more" label="Pane actions" expanded={props.menuOpen} haspopup onClick={props.onMenu}>
                    <PhoneGlyph name="ellipsis" size={22} />
                </IconButton>
            </div>
        </div>
    );
}

export interface PhoneLayoutHeaderProps {
    /** The tab (or workspace) the grid is of. */
    readonly title: string;
    readonly paneCount: number;
    readonly onDone: () => void;
}

/** The header while the session shows its full grid: what this is, and Done. */
export function PhoneLayoutHeader(props: PhoneLayoutHeaderProps): ReactElement {
    return (
        <div data-testid="phone-layout-header" className="shrink-0 border-b" style={{ borderColor: tokens.divider, paddingTop: PHONE_SAFE_AREA.top }}>
            <div className="flex items-center gap-[10px] pr-[6px] pl-[14px]" style={{ height: PHONE_SESSION_HEADER_PX }}>
                <span aria-hidden className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[8px]" style={{ background: phoneStyle.well, color: tokens.textSecondary }}>
                    <PhoneGlyph name="layout" size={16} weight={2} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[15px] font-semibold">{props.title}</span>
                    <span className="truncate text-[12.5px]" style={{ color: tokens.textSecondary }}>
                        {`Layout · ${String(props.paneCount)} ${props.paneCount === 1 ? 'pane' : 'panes'}`}
                    </span>
                </span>
                <button
                    type="button"
                    data-testid="phone-layout-done"
                    className="flex h-[44px] shrink-0 items-center rounded-[12px] px-[14px] text-[15px] font-semibold"
                    style={{ color: tokens.accent }}
                    onClick={props.onDone}
                >
                    Done
                </button>
            </div>
        </div>
    );
}
