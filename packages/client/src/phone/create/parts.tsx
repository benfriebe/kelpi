/**
 * The New sheet's small parts, at the kit's sizes (DESIGN.md §5) and in its colours: a chip that
 * opens a picker, a picker as a full-width field, a switch that is a real checkbox, a labelled
 * field, the Start button.
 *
 * The pickers open the kit's own picker sheet (`kit/PickerSheet.tsx`), stacked over New, never the
 * system's: on Android a native `<select>` raised the system's own dialog, which looked nothing
 * like the app and could say no more than one line per choice (device round 3, the owner: "can we
 * build our own sheet instead of using the native ones"). The sheet's file says what it does
 * instead. The switch is a real checkbox under its track, so it toggles from a tap, a label, a
 * keyboard and a screen reader alike.
 */

import { useRef, type ReactElement, type ReactNode, type Ref } from 'react';

import { tokens } from '../../chrome/tokens';
import { PhoneGlyph } from '../glyphs';
import { PickerSheet, pickerOptions, usePickerState, type PickerEntry } from '../kit';
import { phoneStyle } from '../style';

export type { PickerEntry, PickerGroup, PickerOption } from '../kit';

export interface SelectChipProps {
    readonly testID: string;
    /** The small word before the value ("on", "repo", "agent"). */
    readonly label: string;
    /** What the chip says the choice is. */
    readonly display: string;
    /** What is being picked ("Host", "Repository"): the chip's accessible name and the picker's title. */
    readonly ariaLabel: string;
    readonly value: string;
    readonly options: readonly PickerEntry[];
    readonly onChange: (value: string) => void;
    readonly disabled?: boolean | undefined;
}

/**
 * The chips' shared box: a 44 pt target (DESIGN.md §5's thumb floor) round a 36 pt pill. The
 * target is the whole box, so a row of wrapped chips needs no gap between its rows: the 8 pt
 * between two rows of pills is the targets' own margin, and a thumb anywhere in it lands on a chip.
 */
const CHIP_TARGET = 'relative flex h-[44px] max-w-full min-w-0 shrink-0 items-center';
const CHIP_PILL = 'flex h-[36px] max-w-full min-w-0 items-center gap-[6px] overflow-hidden rounded-full border px-3 text-[13.5px] font-medium';

/**
 * The picker a chip or a field opens: its own stack entry (`usePickerState`), and a pick that
 * closes it and reports a CHANGE, as a native select did (the current row again changes nothing).
 */
function usePicker(props: { readonly value: string; readonly onChange: (value: string) => void }): {
    readonly open: boolean;
    readonly show: () => void;
    readonly hide: () => void;
    readonly pick: (value: string) => void;
} {
    const picker = usePickerState();
    return {
        open: picker.open,
        show: picker.show,
        hide: picker.hide,
        pick: (value) => {
            picker.hide();
            if (value !== props.value) props.onChange(value);
        }
    };
}

/** A chip whose tap opens the kit's picker sheet over New. */
export function SelectChip(props: SelectChipProps): ReactElement {
    const picker = usePicker(props);
    const chipRef = useRef<HTMLButtonElement | null>(null);
    const disabled = props.disabled === true;
    return (
        <>
            <button
                ref={chipRef}
                type="button"
                data-testid={props.testID}
                // The value picked, for a test or an audit to read as a select's `value` was.
                data-value={props.value}
                // The name says what it picks and what it is now: "Repository: paddock-api".
                aria-label={`${props.ariaLabel}: ${props.display}`}
                aria-haspopup="dialog"
                aria-expanded={picker.open}
                disabled={disabled}
                className={CHIP_TARGET}
                style={{ opacity: disabled ? 0.5 : 1, cursor: disabled ? 'default' : 'pointer' }}
                onClick={picker.show}
            >
                <span data-testid={`${props.testID}-chip`} className={CHIP_PILL} style={{ background: phoneStyle.card, borderColor: phoneStyle.raisedBorder, color: tokens.textPrimary }}>
                    <span className="shrink-0" style={{ color: tokens.textSecondary }}>
                        {props.label}
                    </span>
                    <span data-testid={`${props.testID}-value`} className="min-w-0 truncate">
                        {props.display}
                    </span>
                </span>
            </button>
            <PickerSheet
                open={picker.open}
                title={props.ariaLabel}
                testID={`${props.testID}-picker`}
                value={props.value}
                options={props.options}
                onPick={picker.pick}
                onClose={picker.hide}
                returnFocus={chipRef}
            />
        </>
    );
}

export interface ButtonChipProps {
    readonly testID: string;
    readonly label: string;
    readonly display: string;
    readonly expanded?: boolean | undefined;
    readonly onClick: () => void;
}

/** A chip that opens something in the sheet itself (the Where editor), with the same 44 pt target. */
export function ButtonChip(props: ButtonChipProps): ReactElement {
    return (
        <button type="button" data-testid={props.testID} aria-expanded={props.expanded} className={CHIP_TARGET} onClick={props.onClick}>
            <span
                className={CHIP_PILL}
                style={{
                    background: props.expanded === true ? `color-mix(in srgb, ${tokens.accent} 16%, ${phoneStyle.card})` : phoneStyle.card,
                    borderColor: props.expanded === true ? phoneStyle.accentFill : phoneStyle.raisedBorder,
                    color: tokens.textPrimary
                }}
            >
                <span className="shrink-0" style={{ color: tokens.textSecondary }}>
                    {props.label}
                </span>
                <span className="min-w-0 truncate">{props.display}</span>
            </span>
        </button>
    );
}

export interface SwitchProps {
    readonly testID: string;
    readonly checked: boolean;
    readonly onChange: (checked: boolean) => void;
    readonly children: ReactNode;
    readonly disabled?: boolean | undefined;
}

/** A labelled switch: the label is the target too, and the box is a real checkbox. */
export function Switch(props: SwitchProps): ReactElement {
    return (
        <label className="flex min-h-[44px] min-w-0 cursor-pointer items-center gap-[10px] text-[14px]" style={{ color: tokens.textSecondary, opacity: props.disabled === true ? 0.5 : 1 }}>
            <span className="relative block h-[26px] w-[42px] shrink-0 rounded-full" style={{ background: props.checked ? phoneStyle.accentFill : phoneStyle.raisedBorder, transition: 'background 120ms' }}>
                <span
                    aria-hidden
                    className="absolute top-[3px] block h-[20px] w-[20px] rounded-full"
                    style={{ left: props.checked ? 19 : 3, background: props.checked ? phoneStyle.onAccent : tokens.textPrimary, transition: 'left 120ms' }}
                />
                <input
                    type="checkbox"
                    role="switch"
                    data-testid={props.testID}
                    checked={props.checked}
                    disabled={props.disabled ?? false}
                    className="absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0"
                    onChange={(event) => props.onChange(event.target.checked)}
                />
            </span>
            <span className="min-w-0">{props.children}</span>
        </label>
    );
}

export interface FieldProps {
    readonly testID: string;
    readonly label: string;
    readonly value: string;
    readonly onChange: (value: string) => void;
    readonly placeholder?: string | undefined;
    readonly inputRef?: Ref<HTMLInputElement> | undefined;
    readonly enterKeyHint?: 'go' | 'next' | 'done' | undefined;
}

/** A labelled one-line field for a name: no capitals, no autocorrect, 16 px so iOS does not zoom. */
export function Field(props: FieldProps): ReactElement {
    return (
        <label className="flex min-w-0 flex-col gap-[6px]">
            <span className="text-[12.5px] font-bold tracking-[0.06em] uppercase" style={{ color: tokens.textTertiary }}>
                {props.label}
            </span>
            <input
                ref={props.inputRef}
                data-testid={props.testID}
                className="h-[46px] min-w-0 rounded-[14px] border px-[14px] text-[16px] outline-none"
                style={{ background: phoneStyle.card, borderColor: phoneStyle.raisedBorder, color: tokens.textPrimary }}
                value={props.value}
                placeholder={props.placeholder}
                autoCapitalize="off"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                enterKeyHint={props.enterKeyHint}
                onChange={(event) => props.onChange(event.target.value)}
            />
        </label>
    );
}

/**
 * A labelled picker as a full-width field (the Workspace kind's Location, Profile and Repository):
 * the current choice with its mark, a chevron, and the kit's picker sheet on a tap. The label is
 * the picker's title.
 */
export function SelectField(props: {
    readonly testID: string;
    readonly label: string;
    readonly value: string;
    readonly options: readonly PickerEntry[];
    readonly onChange: (value: string) => void;
}): ReactElement {
    const picker = usePicker(props);
    const fieldRef = useRef<HTMLButtonElement | null>(null);
    const current = pickerOptions(props.options).find((option) => option.value === props.value);
    return (
        <div className="flex min-w-0 flex-col gap-[6px]">
            <span className="text-[12.5px] font-bold tracking-[0.06em] uppercase" style={{ color: tokens.textTertiary }}>
                {props.label}
            </span>
            <button
                ref={fieldRef}
                type="button"
                data-testid={props.testID}
                data-value={props.value}
                aria-label={`${props.label}: ${current?.label ?? 'none'}`}
                aria-haspopup="dialog"
                aria-expanded={picker.open}
                className="flex h-[46px] min-w-0 items-center gap-[10px] rounded-[14px] border pr-[10px] pl-[14px] text-left text-[16px]"
                style={{ background: phoneStyle.card, borderColor: phoneStyle.raisedBorder, color: tokens.textPrimary }}
                onClick={picker.show}
            >
                {current?.mark === undefined || current.mark === null ? null : (
                    <span aria-hidden className="flex shrink-0 items-center justify-center" style={{ color: tokens.textSecondary }}>
                        {current.mark}
                    </span>
                )}
                <span data-testid={`${props.testID}-value`} className="min-w-0 flex-1 truncate">
                    {current?.label ?? ''}
                </span>
                <span aria-hidden className="shrink-0" style={{ color: tokens.textTertiary }}>
                    <PhoneGlyph name="chevron-down" size={18} weight={2} />
                </span>
            </button>
            <PickerSheet
                open={picker.open}
                title={props.label}
                testID={`${props.testID}-picker`}
                value={props.value}
                options={props.options}
                onPick={picker.pick}
                onClose={picker.hide}
                returnFocus={fieldRef}
            />
        </div>
    );
}

/** The sheet's primary action: an accent pill, 46 pt, with an up arrow (prototype Create). */
export function StartButton(props: {
    readonly testID: string;
    readonly label: string;
    readonly disabled: boolean;
    readonly busy: boolean;
    readonly onClick?: (() => void) | undefined;
    readonly type?: 'button' | 'submit';
}): ReactElement {
    return (
        <button
            type={props.type ?? 'button'}
            data-testid={props.testID}
            disabled={props.disabled}
            className="flex h-[46px] shrink-0 items-center gap-2 rounded-full px-5 text-[15px] font-bold whitespace-nowrap"
            style={{ background: phoneStyle.accentFill, color: phoneStyle.onAccent, opacity: props.disabled && !props.busy ? 0.45 : 1 }}
            onClick={props.onClick}
        >
            {props.label}
            {props.busy ? null : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M12 19V5M5 12l7-7 7 7" />
                </svg>
            )}
        </button>
    );
}

/** An error the host gave, inline, in the words it gave them. */
export function InlineError(props: { readonly testID: string; readonly children: ReactNode }): ReactElement {
    return (
        <span data-testid={props.testID} role="alert" className="text-[13px] leading-snug" style={{ color: phoneStyle.error }}>
            {props.children}
        </span>
    );
}
