/**
 * The session's one header row (DESIGN.md §3.4, prototype `Approve` and `Running`): what this pane
 * is and what it is doing, 48 pt tall under the safe area.
 *
 *   [glyph]  Claude                     [Terminal]  [⋯]
 *            ● needs permission · 4m
 *
 * The name follows "words, not paths" (`naming.ts` `phonePaneName`): the pane's name, and for an
 * agent the task it set ("Claude · Fix the flaky tests"). The status is a word in its
 * kind's colour (`kit/status.tsx`), with how long: waiting since the phone first saw it, working
 * since the agent's run began. The toggle (`session-view.ts`) is the prototype's segmented control:
 * `>_` for Terminal and `Aa` for Text, drawn only when the pane offers more than one view. ⋯ opens
 * the pane's actions.
 *
 * In the layout grid the same row says so, and its Done takes the person back to one pane.
 */

import type { ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import { ageWords, useWaitClock, waitedFor } from '../attention';
import { PhoneGlyph, type PhoneGlyphName } from '../glyphs';
import { IconButton, PHONE_STATUS, StatusDot, statusWords, type PhoneStatusKind } from '../kit';
import { phoneStyle } from '../style';
import { PHONE_SAFE_AREA } from '../ui';
import type { PhoneSessionViewMode } from './session-view';

/** The header's own height, under the safe area (DESIGN.md §3.4). */
export const PHONE_SESSION_HEADER_PX = 48;

const VIEW_LABEL: Readonly<Record<PhoneSessionViewMode, string>> = { terminal: 'Terminal view', text: 'Text view', chat: 'Chat view' };
/** Terminal and Chat are icons; Text is the prototype's `Aa` (Reader.dc.html, Mirror.dc.html). */
const VIEW_GLYPH: Readonly<Record<PhoneSessionViewMode, PhoneGlyphName | 'Aa'>> = { terminal: 'terminal', text: 'Aa', chat: 'bubble' };

export interface PhoneSessionHeaderProps {
    /** The pane's type glyph (`parts.ts` `paneTypeGlyph`): the agent's mark for an agent. */
    readonly glyph: PhoneGlyphName;
    readonly title: string;
    readonly status: PhoneStatusKind;
    /** While the pane waits: the attention item's key, for how long it has. */
    readonly waitingKey: string | null;
    /** While it works: when the run began (epoch ms). */
    readonly startedAt: number | null;
    readonly views: readonly PhoneSessionViewMode[];
    readonly view: PhoneSessionViewMode;
    readonly onView: (mode: PhoneSessionViewMode) => void;
    readonly menuOpen: boolean;
    readonly onMenu: () => void;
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
                {/* Drawn as a 32 pt segmented control, but every segment is a full 44 pt target:
                    the well is painted behind the buttons rather than being their box. A pane
                    with one view gets no control at all. */}
                {props.views.length < 2 ? null : (
                <div role="group" aria-label="View" data-testid="phone-session-views" className="relative flex h-[44px] shrink-0 items-center px-[2px]">
                    <span
                        aria-hidden
                        className="absolute inset-x-0 top-[6px] bottom-[6px] rounded-[9px] border"
                        style={{ background: phoneStyle.sunken, borderColor: phoneStyle.cardBorder }}
                    />
                    {props.views.map((mode) => {
                        const glyph = VIEW_GLYPH[mode];
                        return (
                            <button
                                key={mode}
                                type="button"
                                data-testid={`phone-session-view-${mode}`}
                                aria-label={VIEW_LABEL[mode]}
                                aria-pressed={props.view === mode}
                                className="relative flex h-[44px] w-[44px] items-center justify-center"
                                style={{ color: props.view === mode ? tokens.textPrimary : tokens.textSecondary }}
                                onClick={() => props.onView(mode)}
                            >
                                <span
                                    className="flex h-[28px] w-[40px] items-center justify-center rounded-[7px] text-[13px] font-bold"
                                    style={{ background: props.view === mode ? phoneStyle.selected : 'transparent' }}
                                >
                                    {glyph === 'Aa' ? <span aria-hidden>Aa</span> : <PhoneGlyph name={glyph} size={18} weight={2} />}
                                </span>
                            </button>
                        );
                    })}
                </div>
                )}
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
