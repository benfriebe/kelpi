/**
 * Search (DESIGN.md §3.6, prototype Search.dc.html): one field at the BOTTOM of the screen, above
 * the keyboard, with the results stacked above it, the best nearest the thumb.
 *
 *   - **Opening** focuses the field in the same task as the tap that opened it (the shell opens
 *     this with `flushSync`, and the focus is a layout effect), because iOS raises the keyboard
 *     only for a focus inside the user's gesture.
 *   - **Empty query:** Waiting (what needs the person), Recent (the places this phone opened) and
 *     Hosts (`search-model.ts`).
 *   - **A query** matches workspaces, panes, tabs and the phone's actions (`actions.ts`, which
 *     stand in for the desktop's command palette) on every host that answers, grouped under
 *     section labels. The top result wears a Go chip and Return opens it; ↑ and ↓ on a hardware
 *     keyboard move that highlight (↑ goes away from the field, the way the list reads).
 *   - **Close pane** asks first: the first choice turns its row into "Close …?", the second does it.
 *
 * It is a full-screen modal rather than a detented sheet: the field is what the person is using,
 * the results are as tall as the space the keyboard leaves, and there is nothing behind it worth
 * keeping in view. Escape and Cancel close it; the history entry it owns is the shell's.
 *
 * The rows are a listbox the field drives (`role="combobox"`, `aria-activedescendant`), so a
 * screen reader hears the highlighted result while the caret stays in the field. A tap on a row
 * keeps the field focused (its `mousedown` is not allowed to move focus), so the keyboard does not
 * drop under a Close pane that is only asking.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';

import type { StorageLike } from '../../app/config';
import type { FormFactorWindow } from '../../chrome/form-factor';
import { useModalPresence } from '../../chrome/modal-presence';
import type { ChromeBucket } from '../../chrome/theme';
import { tokens } from '../../chrome/tokens';
import { useWaitClock, type PhoneAttention } from '../attention';
import type { PhoneHostReading } from '../fleet';
import { PhoneGlyph } from '../glyphs';
import { Avatar, Card, RowDivider } from '../kit';
import { HostDot } from '../parts';
import { phoneStyle } from '../style';
import { PHONE_BOTTOM_GUTTER, PHONE_SAFE_AREA, useDialogFocus } from '../ui';
import { phoneSearchActions, type PhoneSearchAction, type PhoneSearchActionContext } from './actions';
import type { MatchRange } from './fuzzy';
import { useKeyboardInset } from './keyboard-room';
import { readRecentPlaces } from './recents';
import { phoneSearch, searchHosts, type PhoneSearchItem, type PhoneSearchLead, type PhoneSearchTarget, type SearchText } from './search-model';

export type PhoneSearchPlace = Extract<PhoneSearchTarget, { readonly kind: 'place' }>;

export interface PhoneSearchSheetProps {
    readonly fleet: readonly PhoneHostReading[];
    readonly attention: PhoneAttention;
    readonly bucket: ChromeBucket;
    /** The session on screen (for the session's actions and to leave it out of Recent); null on a root. */
    readonly session: PhoneSearchActionContext['session'];
    /** The agent the New sheet opens on, for the agent actions' words. */
    readonly agentName: string;
    /** Where recent places are remembered (`recents.ts`); the shell's host storage. */
    readonly storage?: StorageLike | null | undefined;
    /** The window the keyboard is read from; the page's own when absent. */
    readonly formFactorWindow?: FormFactorWindow | undefined;
    readonly onPlace: (target: PhoneSearchPlace) => void;
    readonly onHost: (hostKey: string) => void;
    readonly onAction: (action: PhoneSearchAction) => void;
    readonly onClose: () => void;
}

const LISTBOX_ID = 'phone-search-results';

function optionID(item: PhoneSearchItem): string {
    return `phone-search-option-${item.id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

/** The query's marks: matched letters in the accent, nothing else changed. */
function Marked(props: { readonly text: string; readonly ranges: readonly MatchRange[] }): ReactElement {
    if (props.ranges.length === 0) return <>{props.text}</>;
    const parts: ReactNode[] = [];
    let at = 0;
    for (const [start, end] of props.ranges) {
        if (start > at) parts.push(props.text.slice(at, start));
        parts.push(
            <mark key={start} style={{ background: 'transparent', color: tokens.accent }}>
                {props.text.slice(start, end)}
            </mark>
        );
        at = end;
    }
    if (at < props.text.length) parts.push(props.text.slice(at));
    return <>{parts}</>;
}

function Subtitle(props: { readonly parts: readonly SearchText[] }): ReactElement {
    return (
        <>
            {props.parts.map((part, index) => (
                <span key={index}>
                    {index > 0 ? ' · ' : null}
                    <Marked text={part.text} ranges={part.ranges} />
                </span>
            ))}
        </>
    );
}

/** An agent's mark in a list: the warm tint the prototype draws Claude's star in. */
const AGENT_TINT = '#E8A36B';

function Lead(props: { readonly lead: PhoneSearchLead; readonly bucket: ChromeBucket }): ReactElement {
    const { lead } = props;
    if (lead.kind === 'avatar') return <Avatar workspace={lead.workspace} bucket={props.bucket} size={30} />;
    const tile = (glyph: Parameters<typeof PhoneGlyph>[0]['name'], background: string, color: string, extra?: ReactNode): ReactElement => (
        <span aria-hidden className="relative flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[9px]" style={{ background, color }}>
            <PhoneGlyph name={glyph} size={16} weight={2.1} />
            {extra}
        </span>
    );
    if (lead.kind === 'host') {
        return tile(
            'server',
            phoneStyle.well,
            tokens.textSecondary,
            <span className="absolute -right-[2px] -bottom-[2px] rounded-full p-[2px]" style={{ background: phoneStyle.card }}>
                <HostDot status={lead.connection} size={7} />
            </span>
        );
    }
    switch (lead.tone) {
        case 'agent':
            return tile(lead.glyph, `color-mix(in srgb, ${AGENT_TINT} 16%, ${tokens.windowBackground})`, AGENT_TINT);
        case 'needsYou':
            return tile(lead.glyph, phoneStyle.needsYouFill, phoneStyle.needsYou);
        case 'danger':
            return tile(lead.glyph, phoneStyle.errorFill, phoneStyle.error);
        default:
            return tile(lead.glyph, phoneStyle.well, tokens.textSecondary);
    }
}

interface ResultRowProps {
    readonly item: PhoneSearchItem;
    readonly active: boolean;
    readonly armed: boolean;
    readonly bucket: ChromeBucket;
    readonly onChoose: (item: PhoneSearchItem) => void;
}

function ResultRow(props: ResultRowProps): ReactElement {
    const { item } = props;
    const confirm = props.armed && item.target.kind === 'action' ? item.target.action.confirm : undefined;
    return (
        <div
            role="option"
            id={optionID(item)}
            aria-selected={props.active}
            data-testid={`phone-search-item-${item.id}`}
            data-kind={item.kind}
            data-active={props.active ? 'true' : 'false'}
            data-armed={confirm === undefined ? undefined : 'true'}
            className="flex min-h-[54px] w-full min-w-0 cursor-pointer items-center gap-3 px-[14px] text-left"
            style={{
                background: props.active ? `color-mix(in srgb, ${tokens.accent} 14%, ${phoneStyle.card})` : 'transparent',
                opacity: item.dim === true ? 0.55 : 1,
                color: tokens.textPrimary,
                WebkitTouchCallout: 'none',
                userSelect: 'none'
            }}
            // The field keeps focus, so the keyboard stays up under a row that only asks.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => props.onChoose(item)}
        >
            <Lead lead={item.lead} bucket={props.bucket} />
            <span className="flex min-w-0 flex-1 flex-col gap-[1px] py-2">
                <span className="truncate text-[15.5px] leading-tight font-semibold" style={confirm === undefined ? undefined : { color: phoneStyle.error }}>
                    {confirm === undefined ? <Marked text={item.title.text} ranges={item.title.ranges} /> : confirm.title}
                </span>
                {confirm === undefined && item.subtitle.length === 0 ? null : (
                    <span className="truncate text-[12.5px]" style={{ color: tokens.textSecondary }}>
                        {confirm === undefined ? <Subtitle parts={item.subtitle} /> : confirm.detail}
                    </span>
                )}
            </span>
            {item.trailing === undefined ? null : (
                <span className="shrink-0 text-[12.5px] font-semibold" style={{ color: item.trailing.tone === 'needsYou' ? phoneStyle.needsYou : tokens.textSecondary }}>
                    {item.trailing.text}
                </span>
            )}
            {props.active ? (
                <span
                    data-testid="phone-search-go"
                    aria-hidden
                    className="shrink-0 rounded-[6px] border px-[6px] py-[2px] text-[12px]"
                    style={{ color: tokens.accent, borderColor: `color-mix(in srgb, ${tokens.accent} 45%, transparent)` }}
                >
                    Go
                </span>
            ) : null}
        </div>
    );
}

export function PhoneSearchSheet(props: PhoneSearchSheetProps): ReactElement {
    const panelRef = useRef<HTMLDivElement | null>(null);
    const fieldRef = useRef<HTMLInputElement | null>(null);
    useModalPresence(true);
    const trapTab = useDialogFocus(true, panelRef);
    // After the dialog's own focus (declared above, so it runs first): the field takes the caret
    // in the commit the opening tap made, which is what lets iOS raise the keyboard.
    useLayoutEffect(() => {
        fieldRef.current?.focus();
    }, []);

    const [query, setQuery] = useState('');
    /** The row the arrow keys moved to, by rank; null follows the top result. */
    const [highlight, setHighlight] = useState<number | null>(null);
    /** The destructive action whose row is asking "Close …?". */
    const [armed, setArmed] = useState<string | null>(null);

    const storage = props.storage;
    const recents = useMemo(() => readRecentPlaces(storage === undefined ? undefined : storage), [storage]);
    const hosts = useMemo(() => searchHosts(props.fleet), [props.fleet]);
    const actions = useMemo(() => phoneSearchActions({ session: props.session, agentName: props.agentName }), [props.session, props.agentName]);
    const now = useWaitClock();
    const current = props.session === null ? null : { hostKey: props.session.hostKey, workspaceID: props.session.workspaceID };
    const currentHost = current?.hostKey ?? null;
    const currentWorkspace = current?.workspaceID ?? null;
    const results = useMemo(
        () =>
            phoneSearch({
                query,
                hosts,
                attention: props.attention,
                recents,
                actions,
                current: currentHost === null || currentWorkspace === null ? null : { hostKey: currentHost, workspaceID: currentWorkspace },
                agentName: props.agentName,
                now
            }),
        [query, hosts, props.attention, recents, actions, currentHost, currentWorkspace, props.agentName, now]
    );

    const activeIndex = highlight !== null && highlight < results.items.length ? highlight : results.top === null ? -1 : 0;
    const active = activeIndex < 0 ? null : (results.items[activeIndex] ?? null);

    // A new query starts from its own top result, and asks nothing it has not been asked again.
    useEffect(() => {
        setHighlight(null);
        setArmed(null);
    }, [query]);

    // The highlighted row stays in view as the arrows walk past the list's edge.
    useEffect(() => {
        if (active === null) return;
        document.getElementById(optionID(active))?.scrollIntoView?.({ block: 'nearest' });
    }, [active]);

    const choose = (item: PhoneSearchItem): void => {
        const target = item.target;
        if (target.kind === 'action') {
            if (target.action.confirm !== undefined && armed !== item.id) {
                setArmed(item.id);
                setHighlight(results.items.indexOf(item));
                return;
            }
            props.onAction(target.action);
            return;
        }
        if (target.kind === 'host') {
            props.onHost(target.hostKey);
            return;
        }
        props.onPlace(target);
    };

    const move = (delta: 1 | -1): void => {
        if (results.items.length === 0) return;
        const from = activeIndex < 0 ? (delta > 0 ? -1 : 0) : activeIndex;
        const next = Math.min(results.items.length - 1, Math.max(0, from + delta));
        setHighlight(next);
        setArmed(null);
    };

    const onFieldKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') {
            event.preventDefault();
            if (active !== null) choose(active);
            return;
        }
        // The list reads upward from the field: ↑ is the next result, ↓ comes back towards the top one.
        if (event.key === 'ArrowUp') {
            event.preventDefault();
            move(1);
        } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            move(-1);
        }
    };

    const onDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        trapTab(event);
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
    };

    const inset = useKeyboardInset(props.formFactorWindow);
    const trimmed = query.trim();

    return (
        <div
            data-testid="phone-search-sheet"
            data-phone-search-query={trimmed}
            className="fixed inset-0 z-40 flex flex-col"
            style={{
                background: tokens.windowBackground,
                color: tokens.textPrimary,
                paddingTop: `calc(${PHONE_SAFE_AREA.top} + 8px)`,
                // Above the keyboard while it is up; above the home indicator while it is not.
                paddingBottom: inset > 0 ? `${String(inset)}px` : PHONE_BOTTOM_GUTTER,
                paddingLeft: PHONE_SAFE_AREA.left,
                paddingRight: PHONE_SAFE_AREA.right
            }}
        >
            <div ref={panelRef} role="dialog" aria-modal="true" aria-label="Search" tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none" onKeyDown={onDialogKeyDown}>
                {/* Column-reverse: the first section, and in it the first row, sit nearest the field. */}
                <div
                    id={LISTBOX_ID}
                    role="listbox"
                    aria-label="Results"
                    data-testid="phone-search-results"
                    className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto overscroll-contain px-3 pb-2"
                >
                    {results.sections.map((section) => (
                        <div
                            key={section.id}
                            role="group"
                            aria-labelledby={`phone-search-label-${section.id}`}
                            data-testid={`phone-search-section-${section.id}`}
                            className="flex shrink-0 flex-col-reverse"
                        >
                            <Card variant="group">
                                <div className="flex flex-col-reverse">
                                    {section.items.map((item, index) => (
                                        // The divider is under its row: between it and the better row below.
                                        <div key={item.id} className="flex flex-col-reverse">
                                            {index > 0 ? <RowDivider /> : null}
                                            <ResultRow item={item} active={active?.id === item.id} armed={armed === item.id} bucket={props.bucket} onChoose={choose} />
                                        </div>
                                    ))}
                                </div>
                            </Card>
                            <h3
                                id={`phone-search-label-${section.id}`}
                                className="m-0 px-[6px] pt-3 pb-[6px] text-[12.5px] font-bold tracking-[0.06em] uppercase"
                                style={{ color: section.id === 'waiting' ? phoneStyle.needsYou : tokens.textTertiary }}
                            >
                                {section.label}
                            </h3>
                        </div>
                    ))}
                    {trimmed.length > 0 && results.items.length === 0 ? (
                        <p data-testid="phone-search-empty" className="m-0 px-3 py-6 text-center text-[14px]" style={{ color: tokens.textSecondary }}>
                            {`Nothing matches “${trimmed}” on any host.`}
                        </p>
                    ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-[10px] border-t px-3 pt-2 pb-[10px]" style={{ background: phoneStyle.sunken, borderColor: phoneStyle.cardBorder }}>
                    <label
                        className="flex h-[48px] min-w-0 flex-1 items-center gap-[10px] rounded-full border px-[14px]"
                        style={{ background: phoneStyle.card, borderColor: phoneStyle.accentFill, color: tokens.textSecondary }}
                    >
                        <PhoneGlyph name="search" size={19} weight={2} />
                        <input
                            ref={fieldRef}
                            data-testid="phone-search-field"
                            role="combobox"
                            aria-label="Search workspaces, panes and actions"
                            aria-expanded={results.items.length > 0}
                            aria-controls={LISTBOX_ID}
                            aria-autocomplete="list"
                            aria-activedescendant={active === null ? undefined : optionID(active)}
                            placeholder="Workspaces, panes, actions"
                            className="min-w-0 flex-1 bg-transparent text-[16.5px] outline-none"
                            style={{ color: tokens.textPrimary }}
                            value={query}
                            autoCapitalize="off"
                            autoCorrect="off"
                            autoComplete="off"
                            spellCheck={false}
                            enterKeyHint="go"
                            onChange={(event) => setQuery(event.target.value)}
                            onKeyDown={onFieldKeyDown}
                        />
                        {query.length === 0 ? null : (
                            <button
                                type="button"
                                data-testid="phone-search-clear"
                                aria-label="Clear"
                                className="-mr-[6px] flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-full"
                                style={{ color: tokens.textTertiary }}
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => setQuery('')}
                            >
                                <PhoneGlyph name="x" size={16} weight={2.2} />
                            </button>
                        )}
                    </label>
                    <button type="button" data-testid="phone-search-cancel" className="flex h-[44px] shrink-0 items-center px-1 text-[16px] font-medium" style={{ color: tokens.accent }} onClick={props.onClose}>
                        Cancel
                    </button>
                </div>
            </div>
        </div>
    );
}
