/**
 * Key bar keys: the editor for the key bar's middle, per kind of pane (the customisable bar,
 * 2026-12-05). Settings ▸ Terminal on this phone ▸ Key bar keys opens it as one of Settings' own
 * sheets (`settings-key-bar`), so Back and the system's back gesture close it.
 *
 * The owner: "can we also add back tab to the bar, shift tab should be a modifier + tab, but maybe
 * we just build the customisable keybar". What the person can do, top to bottom:
 *
 *   Set       Claude Code, Codex or Shell: each kind of pane has its own middle (`KeyBar.tsx`
 *             `keyBarSetFor`). It opens at the kind of the pane Settings was opened over.
 *   Preview   the bar as it will be (`terminal/KeyBarPreview.tsx`), at the phone's width and in
 *             raw mode, with the middle outlined: the part this sheet changes.
 *   The ends  a line that says the fixed ends stay fixed. Esc and Ctrl, the arrows and Enter were
 *             chosen in device rounds 1 to 3 so any agent menu is answered with the keyboard down,
 *             and they are not in this sheet's list or its palette.
 *   In the bar  the set's keys in order: a drag handle to move one, up and down buttons that do
 *             the same for a screen reader or a careful thumb, and a remove button.
 *   Add a key every key the bar knows that the set does not hold (`KeyBar.tsx`
 *             `KEY_BAR_CATALOG_GROUPS`), grouped. A tap adds it at the end of the set, before the
 *             keyboard toggle when that is the set's last key, so the toggle stays last.
 *   Reset     the set goes back to its default, which is also what a set that was never edited
 *             (and a set edited back to exactly its default) follows as later versions change it.
 *
 * Every change is written at once (`terminal/key-bar-layout.ts`), so the bar under Settings is
 * already the new one when the sheet closes. A drag writes once, when the finger lifts.
 */

import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react';

import type { StorageLike } from '../../app/config';
import { tokens } from '../../chrome/tokens';
import {
    KEY_BAR_CATALOG_GROUPS,
    KEY_BAR_SETS,
    KEY_BAR_SET_LABEL,
    KeyBarPreview,
    KeyCap,
    keyBarMiddleFromIds,
    useKeyBarMiddle,
    writeKeyBarIds,
    type KeyBarKey,
    type KeyBarSet
} from '../../terminal';
import { PhoneGlyph } from '../glyphs';
import { Card, RowDivider, SectionLabel, Sheet } from '../kit';
import { phoneStyle } from '../style';
import { SETTINGS_DANGER, SettingsButton, SettingsNote } from './parts';

/** A row of the list, in CSS px: the drag's unit where a row reports no height (jsdom). */
export const KEY_BAR_EDITOR_ROW_PX = 52;

/** How close to the list's scrolling edge a dragging finger scrolls it, and by how much a move. */
const EDGE_SCROLL_PX = 56;
const EDGE_SCROLL_STEP_PX = 14;

/** The keyboard toggle's id (`KeyBar.tsx` `KEYBOARD_TOGGLE_KEY`). */
const TOGGLE_ID = 'hide-keyboard';

export interface PhoneKeyBarEditorProps {
    readonly open: boolean;
    /** The set it opens at: the kind of the pane Settings was opened over, or Claude Code. */
    readonly initialSet?: KeyBarSet | undefined;
    readonly onClose: () => void;
    /** Test seam: where the layout is kept. The page's own `localStorage` by default. */
    readonly storage?: StorageLike | null | undefined;
}

/** What the list calls a key: its name, except the toggle, whose name is whichever face it wears. */
export function keyBarEditorName(key: KeyBarKey): string {
    return key.action === 'toggleKeyboard' ? 'Show or hide the keyboard' : key.name;
}

/** `ids` with `id` added where the editor adds one: last, or before a toggle that is last. */
export function withKeyAdded(ids: readonly string[], id: string): readonly string[] {
    if (ids.includes(id)) return ids;
    if (id !== TOGGLE_ID && ids.at(-1) === TOGGLE_ID) return [...ids.slice(0, -1), id, TOGGLE_ID];
    return [...ids, id];
}

/** `ids` with the key at `from` moved to `to` (both clamped to the list). */
export function withKeyMoved(ids: readonly string[], from: number, to: number): readonly string[] {
    if (from < 0 || from >= ids.length) return ids;
    const target = Math.max(0, Math.min(ids.length - 1, to));
    if (target === from) return ids;
    const next = [...ids];
    const [moved] = next.splice(from, 1);
    if (moved === undefined) return ids;
    next.splice(target, 0, moved);
    return next;
}

/** One finger on one row's handle. */
interface RowDrag {
    readonly id: string;
    readonly pointerId: number;
    readonly from: number;
    readonly y0: number;
    readonly rowHeight: number;
    /** The list's scroll position when the drag began, so a scroll during it counts as travel. */
    readonly scroll0: number;
    to: number;
    dy: number;
}

function SmallIconButton(props: {
    readonly testID: string;
    readonly label: string;
    readonly disabled?: boolean;
    readonly tone?: 'plain' | 'danger';
    readonly onPress: () => void;
    readonly children: ReactElement;
}): ReactElement {
    const disabled = props.disabled === true;
    return (
        <button
            type="button"
            data-testid={props.testID}
            aria-label={props.label}
            title={props.label}
            disabled={disabled}
            className="flex h-[44px] w-[40px] shrink-0 items-center justify-center rounded-[10px]"
            style={{ color: props.tone === 'danger' ? SETTINGS_DANGER : tokens.textSecondary, opacity: disabled ? 0.3 : 1 }}
            onClick={props.onPress}
        >
            {props.children}
        </button>
    );
}

export function PhoneKeyBarEditor(props: PhoneKeyBarEditorProps): ReactElement | null {
    const [set, setSet] = useState<KeyBarSet>(props.initialSet ?? 'claude');
    // Each opening starts at the set it was opened for, whatever the last one was left on.
    useLayoutEffect(() => {
        if (props.open) setSet(props.initialSet ?? 'claude');
    }, [props.open, props.initialSet]);
    const middle = useKeyBarMiddle(set, { storage: props.storage });
    const [drag, setDrag] = useState<RowDrag | null>(null);
    const dragRef = useRef<RowDrag | null>(null);
    /** What a screen reader hears after a change (a polite live region). */
    const [said, setSaid] = useState('');

    const write = (ids: readonly string[] | null): void => writeKeyBarIds(set, ids, props.storage);

    /** The order on screen: the stored one, with a row in flight where the finger has it. */
    const shownIds = drag === null ? middle.ids : withKeyMoved(middle.ids, drag.from, drag.to);
    const shownKeys = keyBarMiddleFromIds(shownIds);
    const label = KEY_BAR_SET_LABEL[set];

    const move = (index: number, by: number): void => {
        const key = shownKeys[index];
        if (key === undefined) return;
        const next = withKeyMoved(middle.ids, index, index + by);
        write(next);
        setSaid(`${keyBarEditorName(key)} moved to ${String(next.indexOf(key.id) + 1)} of ${String(next.length)}.`);
    };
    const remove = (key: KeyBarKey): void => {
        write(middle.ids.filter((id) => id !== key.id));
        setSaid(`${keyBarEditorName(key)} removed.`);
    };
    const add = (key: KeyBarKey): void => {
        write(withKeyAdded(middle.ids, key.id));
        setSaid(`${keyBarEditorName(key)} added.`);
    };
    const reset = (): void => {
        write(null);
        setSaid(`${label} keys reset.`);
    };

    // ── the drag handle ─────────────────────────────────────────────────────────────
    //
    // The handle takes the finger (`touch-action: none`), so a vertical drag on it moves the row
    // rather than scrolling the sheet; the rest of the row scrolls the sheet as any list does. The
    // row follows the finger and the others make room as it crosses each row's middle; nothing is
    // written until the finger lifts, and a cancelled touch writes nothing.

    const scroller = (element: Element | null): HTMLElement | null => element?.closest<HTMLElement>('[data-testid="phone-key-bar-editor-body"]') ?? null;

    const beginDrag = (key: KeyBarKey, index: number, event: ReactPointerEvent<HTMLElement>): void => {
        if (event.button > 0) return;
        event.preventDefault();
        const row = event.currentTarget.closest<HTMLElement>('[data-key-bar-editor-row]');
        const height = row?.getBoundingClientRect().height ?? 0;
        const next: RowDrag = {
            id: key.id,
            pointerId: event.pointerId,
            from: index,
            y0: event.clientY,
            rowHeight: height > 0 ? height : KEY_BAR_EDITOR_ROW_PX,
            scroll0: scroller(event.currentTarget)?.scrollTop ?? 0,
            to: index,
            dy: 0
        };
        dragRef.current = next;
        setDrag(next);
        try {
            event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
            // A pointer already released: the move and the up still reach the handle.
        }
    };
    const moveDrag = (event: ReactPointerEvent<HTMLElement>): void => {
        const current = dragRef.current;
        if (current === null || current.pointerId !== event.pointerId) return;
        const body = scroller(event.currentTarget);
        if (body !== null) {
            const box = body.getBoundingClientRect();
            if (box.height > 0 && event.clientY < box.top + EDGE_SCROLL_PX) body.scrollTop -= EDGE_SCROLL_STEP_PX;
            else if (box.height > 0 && event.clientY > box.bottom - EDGE_SCROLL_PX) body.scrollTop += EDGE_SCROLL_STEP_PX;
        }
        const dy = event.clientY - current.y0 + ((body?.scrollTop ?? 0) - current.scroll0);
        const to = Math.max(0, Math.min(middle.ids.length - 1, current.from + Math.round(dy / current.rowHeight)));
        const next = { ...current, dy, to };
        dragRef.current = next;
        setDrag(next);
    };
    const endDrag = (event: ReactPointerEvent<HTMLElement>, commit: boolean): void => {
        const current = dragRef.current;
        if (current === null || current.pointerId !== event.pointerId) return;
        dragRef.current = null;
        setDrag(null);
        if (!commit || current.to === current.from) return;
        const next = withKeyMoved(middle.ids, current.from, current.to);
        write(next);
        const key = keyBarMiddleFromIds([current.id])[0];
        if (key !== undefined) setSaid(`${keyBarEditorName(key)} moved to ${String(current.to + 1)} of ${String(next.length)}.`);
    };

    const inSet = new Set(middle.ids);
    const groups = KEY_BAR_CATALOG_GROUPS.map((group) => ({ ...group, keys: group.keys.filter((key) => !inSet.has(key.id)) })).filter((group) => group.keys.length > 0);

    return (
        <Sheet
            open={props.open}
            label="Key bar keys"
            testID="phone-key-bar-editor"
            detent="large"
            onClose={props.onClose}
            header={<span className="text-[18px] font-bold tracking-[-0.01em]">Key bar keys</span>}
        >
            <div className="flex flex-col pb-6" data-key-bar-editor-set={set}>
                {/* Which kind of pane's keys: each has its own middle. */}
                <div className="px-3 pb-[10px]">
                    <span
                        role="radiogroup"
                        aria-label="Keys for"
                        className="flex rounded-[11px] p-[2px]"
                        style={{ background: phoneStyle.well, border: `1px solid ${phoneStyle.raisedBorder}` }}
                    >
                        {KEY_BAR_SETS.map((choice) => (
                            <button
                                key={choice}
                                type="button"
                                role="radio"
                                aria-checked={set === choice}
                                data-testid={`phone-key-bar-editor-set-${choice}`}
                                className="flex h-[44px] min-w-0 flex-1 items-center justify-center rounded-[9px] px-2 text-[14px] font-semibold"
                                style={{
                                    background: set === choice ? phoneStyle.raised : 'transparent',
                                    color: set === choice ? tokens.textPrimary : tokens.textSecondary
                                }}
                                onClick={() => {
                                    setDrag(null);
                                    dragRef.current = null;
                                    setSet(choice);
                                }}
                            >
                                {KEY_BAR_SET_LABEL[choice]}
                            </button>
                        ))}
                    </span>
                </div>

                {/* The bar as it will be, edge to edge, so its first screen is the real one's. */}
                <KeyBarPreview set={set} middle={shownKeys} testID="phone-key-bar-editor-preview" />
                <SettingsNote testID="phone-key-bar-editor-fixed-note">
                    Esc and Ctrl on the left, and the arrows and Enter on the right, stay where they are, so any agent menu can be answered with the keyboard down. You arrange the
                    outlined middle, which scrolls on the bar. {label === 'Shell' ? 'Shell is every pane that runs no agent.' : `${label} panes use these.`}
                </SettingsNote>

                <SectionLabel as="h3" count={shownKeys.length} testID="phone-key-bar-editor-list-label">
                    In the bar
                </SectionLabel>
                <div className="mx-3">
                    <Card variant="group" testID="phone-key-bar-editor-list">
                        {shownKeys.length === 0 ? (
                            <p data-testid="phone-key-bar-editor-empty" className="m-0 px-[14px] py-[14px] text-[14px]" style={{ color: tokens.textSecondary }}>
                                No keys between the fixed ends. Add one below.
                            </p>
                        ) : null}
                        {shownKeys.map((key, index) => {
                            const name = keyBarEditorName(key);
                            const dragging = drag !== null && drag.id === key.id;
                            // The row in flight follows the finger between the slots it crosses.
                            const offset = dragging ? drag.dy - (drag.to - drag.from) * drag.rowHeight : 0;
                            return (
                                <div key={key.id} className="relative" style={dragging ? { zIndex: 1 } : undefined}>
                                    {index === 0 ? null : <RowDivider />}
                                    <div
                                        data-testid={`phone-key-bar-editor-row-${key.id}`}
                                        data-key-bar-editor-row={key.id}
                                        data-dragging={dragging ? 'true' : undefined}
                                        className="flex items-center gap-1 pr-[6px]"
                                        style={{
                                            minHeight: KEY_BAR_EDITOR_ROW_PX,
                                            transform: offset === 0 ? undefined : `translateY(${String(offset)}px)`,
                                            background: dragging ? phoneStyle.raised : undefined,
                                            boxShadow: dragging ? '0 6px 18px rgba(0, 0, 0, 0.35)' : undefined,
                                            borderRadius: dragging ? 12 : undefined
                                        }}
                                    >
                                        <span
                                            data-testid={`phone-key-bar-editor-handle-${key.id}`}
                                            aria-hidden
                                            title={`Drag to move ${name}`}
                                            className="flex h-[44px] w-[40px] shrink-0 cursor-grab items-center justify-center"
                                            style={{ touchAction: 'none', color: tokens.textTertiary }}
                                            onPointerDown={(event) => beginDrag(key, index, event)}
                                            onPointerMove={moveDrag}
                                            onPointerUp={(event) => endDrag(event, true)}
                                            onPointerCancel={(event) => endDrag(event, false)}
                                        >
                                            <PhoneGlyph name="grip" size={20} />
                                        </span>
                                        <span className="flex h-[44px] min-w-[48px] shrink-0 items-center">
                                            <KeyCap keyDef={key} />
                                        </span>
                                        <span className="min-w-0 flex-1 truncate pl-2 text-[14.5px]" style={{ color: tokens.textPrimary }}>
                                            {name}
                                        </span>
                                        <SmallIconButton testID={`phone-key-bar-editor-up-${key.id}`} label={`Move ${name} earlier`} disabled={index === 0} onPress={() => move(index, -1)}>
                                            <PhoneGlyph name="chevron-up" size={20} weight={2.2} />
                                        </SmallIconButton>
                                        <SmallIconButton
                                            testID={`phone-key-bar-editor-down-${key.id}`}
                                            label={`Move ${name} later`}
                                            disabled={index === shownKeys.length - 1}
                                            onPress={() => move(index, 1)}
                                        >
                                            <PhoneGlyph name="chevron-down" size={20} weight={2.2} />
                                        </SmallIconButton>
                                        <SmallIconButton testID={`phone-key-bar-editor-remove-${key.id}`} label={`Remove ${name}`} tone="danger" onPress={() => remove(key)}>
                                            <PhoneGlyph name="minus" size={20} weight={2.4} />
                                        </SmallIconButton>
                                    </div>
                                </div>
                            );
                        })}
                    </Card>
                </div>

                <SectionLabel as="h3" testID="phone-key-bar-editor-palette-label">
                    Add a key
                </SectionLabel>
                <div data-testid="phone-key-bar-editor-palette" className="flex flex-col gap-[10px] px-3">
                    {groups.length === 0 ? (
                        <p className="m-0 px-2 text-[13px]" style={{ color: tokens.textSecondary }}>
                            Every key the bar knows is in it.
                        </p>
                    ) : null}
                    {groups.map((group) => (
                        <div key={group.id} data-key-bar-palette-group={group.id} className="flex flex-col gap-[6px]">
                            <span className="px-2 text-[12px] font-semibold" style={{ color: tokens.textTertiary }}>
                                {group.label}
                            </span>
                            <div className="flex flex-wrap gap-[6px]">
                                {group.keys.map((key) => (
                                    <button
                                        key={key.id}
                                        type="button"
                                        data-testid={`phone-key-bar-editor-add-${key.id}`}
                                        aria-label={`Add ${keyBarEditorName(key)}`}
                                        title={`Add ${keyBarEditorName(key)}`}
                                        className="flex h-[46px] min-w-[46px] items-center justify-center rounded-[11px] px-[3px]"
                                        style={{ background: phoneStyle.well, border: `1px solid ${phoneStyle.raisedBorder}` }}
                                        onClick={() => add(key)}
                                    >
                                        <KeyCap keyDef={key} />
                                    </button>
                                ))}
                            </div>
                        </div>
                    ))}
                </div>

                <div className="px-3 pt-4">
                    <SettingsButton testID="phone-key-bar-editor-reset" className="w-full" disabled={middle.isDefault} onClick={reset}>
                        {`Reset ${label} to default`}
                    </SettingsButton>
                </div>
                <SettingsNote testID="phone-key-bar-editor-note">
                    Kept on this phone. A swipe up on a key with a small symbol in its corner sends that symbol; a swipe up on Tab is Shift-Tab.
                </SettingsNote>
                <span data-testid="phone-key-bar-editor-status" role="status" aria-live="polite" className="sr-only">
                    {said}
                </span>
            </div>
        </Sheet>
    );
}
