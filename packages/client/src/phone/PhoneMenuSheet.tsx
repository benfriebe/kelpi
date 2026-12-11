/**
 * An actions sheet: the pane's actions (⋯ in the session header), a tab's actions (a long press on
 * its heading in the switcher), Move to workspace, and the two stopgap choosers the switcher's
 * + Agent and the bottom bar's New open until B4's New sheet replaces them.
 *
 * Laid out as the handoff's actions sheet, on the kit's `Sheet` (grabber, drag down to dismiss,
 * Close): what the sheet acts on at the top, a row per verb with what it does underneath and its
 * current value on the right, and the destructive row set apart at the foot because it is the one
 * that cannot be taken back. Each row calls the SAME daemon command the desktop verb calls. A row
 * that opens another sheet (Rename) hands the sheet over rather than closing first, so the one
 * history entry the sheets share stays with the sheet on screen (`nav-history.ts`).
 *
 * The rows themselves are `PhoneMenuList`, which the session's workspace card (a long press on
 * the toolbar's pill, `session/PhoneWorkspaceCard.tsx`) draws too, so a workspace's actions read
 * alike on the list's sheet and over the toolbar.
 */

import type { ReactElement } from 'react';

import { tokens } from '../chrome/tokens';
import { PhoneGlyph, type PhoneGlyphName } from './glyphs';
import { Sheet } from './kit';
import { GlyphTile } from './parts';
import { phoneStyle } from './style';

/** The red of the phone's destructive actions (Close pane, Delete workspace). */
export const PHONE_DANGER = '#E5484D';

export interface PhoneMenuItem {
    readonly id: string;
    readonly label: string;
    readonly onSelect: () => void;
    readonly danger?: boolean | undefined;
    readonly disabled?: boolean | undefined;
    /** The row's glyph; a destructive row draws an x unless it names its own (Delete's bin). */
    readonly glyph?: PhoneGlyphName | undefined;
    /**
     * One line under the label: what the row does, when the label alone does not say. Under a
     * destructive row it is said beneath the button, which is where a disabled one says why.
     */
    readonly detail?: string | undefined;
    /** The row's current value, on the right ("Off", "Desktop"). */
    readonly value?: string | undefined;
    /** The row opens a sheet of its own, which takes this one's place rather than following a close. */
    readonly opensSheet?: boolean | undefined;
    /**
     * A row of two steps instead of one verb (Chat's text size, T8: A− and A+). Each press acts and
     * the sheet STAYS, so the size can be stepped and watched; `value` says where it is.
     */
    readonly stepper?: PhoneMenuStepper | undefined;
}

export interface PhoneMenuStepper {
    readonly down: { readonly label: string; readonly words: string; readonly disabled: boolean; readonly onPress: () => void };
    readonly up: { readonly label: string; readonly words: string; readonly disabled: boolean; readonly onPress: () => void };
}

export interface PhoneMenuSheetProps {
    readonly open: boolean;
    readonly title: string;
    /** Where the pane is: "mobile-ui · this Mac". */
    readonly subtitle?: string | undefined;
    readonly glyph?: PhoneGlyphName | undefined;
    readonly items: readonly PhoneMenuItem[];
    /** A note at the foot, above the destructive row: what a choice here does to other screens. */
    readonly note?: string | undefined;
    readonly onClose: () => void;
    /** Defaults to `phone-menu`; each row is `<testID>-<item id>`. */
    readonly testID?: string | undefined;
}

export function PhoneMenuSheet(props: PhoneMenuSheetProps): ReactElement | null {
    const testID = props.testID ?? 'phone-menu';
    return (
        <Sheet
            open={props.open}
            label={props.title}
            testID={testID}
            detent="fit"
            onClose={props.onClose}
            header={
                <div className="flex min-w-0 items-center gap-3" data-testid={`${testID}-head`}>
                    <GlyphTile name={props.glyph ?? 'terminal'} size={36} />
                    <span className="flex min-w-0 flex-1 flex-col gap-[1px]">
                        <span className="truncate text-[16px] font-semibold" style={{ color: tokens.textPrimary }}>
                            {props.title}
                        </span>
                        {props.subtitle === undefined || props.subtitle.length === 0 ? null : (
                            <span className="truncate text-[12.5px]" style={{ color: tokens.textSecondary }}>
                                {props.subtitle}
                            </span>
                        )}
                    </span>
                </div>
            }
        >
            <PhoneMenuList items={props.items} note={props.note} testID={testID} onClose={props.onClose} className="px-3 pt-1 pb-3" />
        </Sheet>
    );
}

export interface PhoneMenuListProps {
    readonly items: readonly PhoneMenuItem[];
    /** A note at the foot, above the destructive row. */
    readonly note?: string | undefined;
    /** Each row is `<testID>-<item id>`. */
    readonly testID: string;
    /** What a row that does not open a sheet of its own does first: close what holds the list. */
    readonly onClose: () => void;
    readonly className?: string | undefined;
}

/**
 * The rows of an actions sheet, without the sheet: a card of verbs, then the destructive rows at
 * the foot in red. `PhoneMenuSheet` draws it in a bottom sheet; the session's workspace card draws
 * it over the toolbar.
 */
export function PhoneMenuList(props: PhoneMenuListProps): ReactElement {
    const { testID } = props;
    const select = (item: PhoneMenuItem): void => {
        if (item.opensSheet !== true) props.onClose();
        item.onSelect();
    };
    const rows = props.items.filter((item) => item.danger !== true);
    const danger = props.items.filter((item) => item.danger === true);
    return (
        <div className={`flex flex-col ${props.className ?? ''}`} data-testid={`${testID}-items`}>
            {rows.length === 0 ? null : (
                <div className="flex flex-col overflow-hidden rounded-[16px] border" style={{ background: phoneStyle.card, borderColor: phoneStyle.cardBorder }}>
                    {rows.map((item, index) =>
                        item.stepper !== undefined ? (
                            <StepperRow key={item.id} item={item} stepper={item.stepper} testID={testID} first={index === 0} />
                        ) : (
                            <button
                                key={item.id}
                                type="button"
                                data-testid={`${testID}-${item.id}`}
                                disabled={item.disabled ?? false}
                                className="flex min-h-[56px] items-center gap-3 px-[14px] py-2 text-left"
                                style={{
                                    color: tokens.textPrimary,
                                    borderTop: index === 0 ? 'none' : `1px solid ${phoneStyle.cardBorder}`,
                                    opacity: item.disabled === true ? 0.45 : 1
                                }}
                                onClick={() => select(item)}
                            >
                                <span className="flex shrink-0" style={{ color: tokens.textSecondary }}>
                                    <PhoneGlyph name={item.glyph ?? 'chevron-right'} size={19} />
                                </span>
                                <span className="flex min-w-0 flex-1 flex-col gap-[1px]">
                                    <span className="truncate text-[15.5px]">{item.label}</span>
                                    {item.detail === undefined ? null : (
                                        <span className="truncate text-[12.5px]" style={{ color: tokens.textSecondary }}>
                                            {item.detail}
                                        </span>
                                    )}
                                </span>
                                {item.value === undefined ? null : (
                                    <span className="shrink-0 text-[13px]" style={{ color: tokens.textSecondary }}>
                                        {item.value}
                                    </span>
                                )}
                            </button>
                        )
                    )}
                </div>
            )}
            {props.note === undefined ? null : (
                <p className="m-0 flex gap-2 px-2 pt-3 text-[12.5px] leading-[17px]" style={{ color: tokens.textSecondary }} data-testid={`${testID}-note`}>
                    {props.note}
                </p>
            )}
            {danger.map((item) => (
                <div key={item.id} className="flex flex-col">
                    <button
                        type="button"
                        data-testid={`${testID}-${item.id}`}
                        disabled={item.disabled ?? false}
                        className="mt-3 flex min-h-[48px] items-center justify-center gap-2 rounded-[14px] border text-[15px] font-semibold"
                        style={{
                            color: PHONE_DANGER,
                            borderColor: `color-mix(in srgb, ${PHONE_DANGER} 35%, transparent)`,
                            background: `color-mix(in srgb, ${PHONE_DANGER} 8%, transparent)`,
                            opacity: item.disabled === true ? 0.45 : 1
                        }}
                        onClick={() => select(item)}
                    >
                        <PhoneGlyph name={item.glyph ?? 'x'} size={16} weight={2.2} />
                        {item.label}
                    </button>
                    {item.detail === undefined ? null : (
                        <span data-testid={`${testID}-${item.id}-detail`} className="px-2 pt-[6px] text-center text-[12.5px] leading-[17px]" style={{ color: tokens.textSecondary }}>
                            {item.detail}
                        </span>
                    )}
                </div>
            ))}
        </div>
    );
}

/** A row of two steps: the label and value, then − and + buttons that leave the sheet open. */
function StepperRow(props: { readonly item: PhoneMenuItem; readonly stepper: PhoneMenuStepper; readonly testID: string; readonly first: boolean }): ReactElement {
    const { item, stepper } = props;
    const step = (side: 'down' | 'up'): ReactElement => {
        const button = stepper[side];
        return (
            <button
                type="button"
                data-testid={`${props.testID}-${item.id}-${side}`}
                aria-label={button.label}
                disabled={button.disabled}
                className="flex h-[44px] w-[52px] shrink-0 items-center justify-center rounded-[12px] border text-[15px] font-semibold"
                style={{ background: phoneStyle.well, borderColor: phoneStyle.cardBorder, color: tokens.textPrimary, opacity: button.disabled ? 0.4 : 1 }}
                onClick={button.onPress}
            >
                {button.words}
            </button>
        );
    };
    return (
        <div
            role="group"
            aria-label={item.label}
            data-testid={`${props.testID}-${item.id}`}
            className="flex min-h-[56px] items-center gap-3 px-[14px] py-2"
            style={{ color: tokens.textPrimary, borderTop: props.first ? 'none' : `1px solid ${phoneStyle.cardBorder}` }}
        >
            <span className="flex shrink-0" style={{ color: tokens.textSecondary }}>
                <PhoneGlyph name={item.glyph ?? 'chevron-right'} size={19} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-[1px]">
                <span className="truncate text-[15.5px]">{item.label}</span>
                {item.value === undefined ? null : (
                    <span data-testid={`${props.testID}-${item.id}-value`} className="truncate text-[12.5px]" style={{ color: tokens.textSecondary }}>
                        {item.value}
                    </span>
                )}
            </span>
            {step('down')}
            {step('up')}
        </div>
    );
}
