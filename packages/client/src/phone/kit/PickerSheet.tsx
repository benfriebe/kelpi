/**
 * The kit's picker: a chip's choices as a sheet of the app's own, stacked over the sheet that holds
 * the chip (DESIGN.md §3.5's sheet: a grabber, swipe down or Back to close).
 *
 * **Why the phone draws its own.** Every picker on the phone used to be a native `<select>` (New's
 * host, group, repo, where, agent and profile, the Terminal's two, the Workspace kind's Location,
 * Profile and Repository). On Android a tap on one opens the system's own picker dialog: a list in
 * the system's type and colours, centred over its own scrim, which looks nothing like the app and
 * was the only system dialog the phone UI still raised. It can also carry nothing but one line of
 * text per choice: no second line saying which folder a repository is, no group colour, no host
 * status, and no way to filter a list of every workspace. The owner, on the device (round 3,
 * 2026-12-01): "can we build our own sheet instead of using the native ones". The earlier rule
 * (native, because no hand-built menu matches the system's size) was about a dropdown; on a phone
 * the system's picker is a dialog anyway, so a sheet of the app's own costs no reach and gains the
 * room to say what each choice is.
 *
 *   - **Stacked, and Back closes only it.** It is a sheet over New, with its own scrim above New's,
 *     and an entry of its own in the phone's stack (`nav.ts` `picker`), so the system's Back closes
 *     the picker and leaves New open, exactly as the stack's other levels go back one at a time.
 *     The shell hands the stack in through {@link PhonePickerHostContext}; a sheet rendered without
 *     one (a test of the sheet on its own) keeps the open state to itself and owns no history.
 *   - **A tap picks.** A row's tap picks it, closes the picker and returns to New: no Done.
 *   - **Rows** are 52 px, a label and an optional second line in smaller, dimmer text, with an
 *     optional mark before them (a group's colour, an agent's glyph, a host's status). A ✓ marks
 *     the current value, which is scrolled to the middle when the picker opens. Option groups (the
 *     old `<optgroup>`s) are small section headers. A disabled choice is dimmed and does nothing.
 *   - **A long list** (more than {@link PICKER_FILTER_AFTER} choices) gets a filter field, pinned
 *     under the list where the thumb is, as Search's and the switcher's are. It is never focused on
 *     its own: round 3's rule is that no keyboard comes up unless the person asks for one, and a
 *     keyboard over New was a bug the owner reported. While a filter is there the list keeps the
 *     height it opened at, so narrowing it does not drop the field down the screen.
 *   - **Height:** `fit`, up to the large detent (in `dvh`, `Sheet.tsx` says why), the list
 *     scrolling inside it, above the bottom gutter Android's rounded corners need.
 *   - **Accessibility:** a listbox of options, `aria-selected` on the current one; arrow keys,
 *     Home and End move between the choices, and focus starts on the current one. The chip that
 *     opens it says `aria-haspopup` and `aria-expanded`, and focus goes back to it on close.
 */

import {
    createContext,
    useContext,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent,
    type ReactElement,
    type ReactNode,
    type RefObject
} from 'react';

import { tokens } from '../../chrome/tokens';
import { PhoneGlyph } from '../glyphs';
import { useKeyboardInset, useSafeAreaBottomPx } from '../search/keyboard-room';
import { phoneStyle } from '../style';
import { Card, RowDivider } from './parts';
import { Sheet } from './Sheet';

// ── what a picker lists ─────────────────────────────────────────────────────────────────

export interface PickerOption {
    readonly value: string;
    readonly label: string;
    /**
     * A second line, smaller and dimmer: a repository's folder, a profile's config dir, a host's
     * reachability. Text is matched by the filter as the label is.
     */
    readonly detail?: ReactNode;
    /** A mark before the label: a group's colour dot, an agent's glyph, a host's status. Decoration. */
    readonly mark?: ReactNode;
    /** Drawn dimmed; a tap does nothing. */
    readonly disabled?: boolean | undefined;
}

/** A titled run of options: a section header in the picker (the old `<optgroup>`). */
export interface PickerGroup {
    readonly label: string;
    readonly options: readonly PickerOption[];
}

export type PickerEntry = PickerOption | PickerGroup;

export function isPickerGroup(entry: PickerEntry): entry is PickerGroup {
    return 'options' in entry;
}

/** Every option, groups flattened, in the order the picker lists them. */
export function pickerOptions(entries: readonly PickerEntry[]): readonly PickerOption[] {
    return entries.flatMap((entry) => (isPickerGroup(entry) ? entry.options : [entry]));
}

/** More choices than this and the picker offers a filter field ("more than about eight"). */
export const PICKER_FILTER_AFTER = 8;

/**
 * The entries whose label (or text detail) holds every word typed, in any order and any case; a
 * group keeps its header only while one of its options is left.
 */
export function filterPickerEntries(entries: readonly PickerEntry[], query: string): readonly PickerEntry[] {
    const words = query.trim().toLowerCase().split(/\s+/).filter((word) => word.length > 0);
    if (words.length === 0) return entries;
    const matches = (option: PickerOption): boolean => {
        const text = `${option.label} ${typeof option.detail === 'string' ? option.detail : ''}`.toLowerCase();
        return words.every((word) => text.includes(word));
    };
    const kept: PickerEntry[] = [];
    for (const entry of entries) {
        if (!isPickerGroup(entry)) {
            if (matches(entry)) kept.push(entry);
            continue;
        }
        const options = entry.options.filter(matches);
        if (options.length > 0) kept.push({ label: entry.label, options });
    }
    return kept;
}

// ── who owns the open state ─────────────────────────────────────────────────────────────

/**
 * The phone's stack, as a picker needs it: which chip's choices are open (`nav.ts` `navPicker`),
 * and the two moves. The shell provides it, so a picker is a history entry like every other level.
 */
export interface PhonePickerHost {
    readonly open: string | null;
    openPicker(picker: string): void;
    closePicker(picker: string): void;
}

export const PhonePickerHostContext = createContext<PhonePickerHost | null>(null);

export interface PickerState {
    readonly open: boolean;
    show(): void;
    hide(): void;
}

/**
 * One chip's picker: open while the stack's picker entry names this chip. A chip that goes away
 * with its choices open takes their entry with it, so Back never has to close something nobody can
 * see. Outside the shell (no host) the state is the chip's own and owns no history.
 */
export function usePickerState(): PickerState {
    const id = useId();
    const host = useContext(PhonePickerHostContext);
    const [local, setLocal] = useState(false);
    const hostRef = useRef(host);
    hostRef.current = host;
    useEffect(() => () => hostRef.current?.closePicker(id), [id]);
    return useMemo(
        () =>
            host === null
                ? { open: local, show: () => setLocal(true), hide: () => setLocal(false) }
                : { open: host.open === id, show: () => host.openPicker(id), hide: () => host.closePicker(id) },
        [host, id, local]
    );
}

// ── the sheet ───────────────────────────────────────────────────────────────────────────

export interface PickerSheetProps {
    readonly open: boolean;
    /** What is being picked: the sheet's title and the listbox's name ("Host", "Repository"). */
    readonly title: string;
    /** The sheet's id; rows are `<testID>-option` with their value in `data-value`. */
    readonly testID: string;
    /** The current value: its row wears the ✓. */
    readonly value: string;
    readonly options: readonly PickerEntry[];
    /** A row was tapped: the caller takes the value and closes the picker. */
    readonly onPick: (value: string) => void;
    readonly onClose: () => void;
    /** Where focus goes when the picker closes: the chip that opened it. */
    readonly returnFocus?: RefObject<HTMLElement | null> | undefined;
}

const OPTION_SELECTOR = '[role="option"]:not([aria-disabled="true"])';

/** Scroll `row` to the middle of `body`, moving nothing else (`scrollIntoView` may scroll New too). */
function centreIn(body: HTMLElement, row: HTMLElement): void {
    const box = body.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    const delta = at.top - box.top - (box.height - at.height) / 2;
    if (Number.isFinite(delta)) body.scrollTop += delta;
}

/**
 * Mounted only while open, so every opening starts unfiltered, at its own height, on the current
 * value, and its keyboard and safe-area listeners exist only while a picker is up (a New sheet
 * holds half a dozen closed ones).
 */
export function PickerSheet(props: PickerSheetProps): ReactElement | null {
    return props.open ? <OpenPickerSheet {...props} /> : null;
}

function OpenPickerSheet(props: PickerSheetProps): ReactElement {
    const listID = useId();
    const listRef = useRef<HTMLDivElement | null>(null);
    const [query, setQuery] = useState('');
    /** The list's height as it opened, kept while a filter narrows it (see the header). */
    const [pinned, setPinned] = useState<number | null>(null);
    const total = pickerOptions(props.options).length;
    const filterable = total > PICKER_FILTER_AFTER;
    const shown = filterable ? filterPickerEntries(props.options, query) : props.options;
    const marked = pickerOptions(props.options).some((option) => option.mark !== undefined && option.mark !== null);
    const inset = useKeyboardInset(undefined);
    const safeBottom = useSafeAreaBottomPx();

    // The current value, focused (the Sheet focused its panel first: a child's layout effect runs
    // before its parent's) and in the middle of the list.
    useLayoutEffect(() => {
        const list = listRef.current;
        const body = list?.parentElement ?? null;
        if (list === null || body === null) return;
        if (filterable && body.clientHeight > 0) setPinned(body.clientHeight);
        const rows = Array.from(list.querySelectorAll<HTMLElement>(OPTION_SELECTOR));
        const current = list.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
        const first = current !== null && current.getAttribute('aria-disabled') !== 'true' ? current : (rows[0] ?? null);
        if (current !== null) centreIn(body, current);
        first?.focus({ preventScroll: true });
        // Once per opening: the list's later changes are the filter's.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Focus back on the chip as the picker goes. This runs before the Sheet's own hand-back (a
    // parent's cleanup runs first), which returns focus only to a control that had it; on iOS a
    // tapped button never takes focus, so the chip is named outright.
    const returnFocus = props.returnFocus;
    useLayoutEffect(
        () => () => {
            const chip = returnFocus?.current ?? null;
            if (chip !== null && chip.isConnected) chip.focus({ preventScroll: true });
        },
        [returnFocus]
    );

    const pick = (option: PickerOption): void => {
        if (option.disabled === true) return;
        props.onPick(option.value);
    };

    /** Arrow keys, Home and End move focus between the choices that can be picked. */
    const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        const list = listRef.current;
        if (list === null) return;
        const rows = Array.from(list.querySelectorAll<HTMLElement>(OPTION_SELECTOR));
        if (rows.length === 0) return;
        const at = rows.findIndex((row) => row === document.activeElement);
        let next: HTMLElement | undefined;
        if (event.key === 'ArrowDown') next = rows[at < 0 ? 0 : Math.min(rows.length - 1, at + 1)];
        else if (event.key === 'ArrowUp') next = rows[at < 0 ? 0 : Math.max(0, at - 1)];
        else if (event.key === 'Home') next = rows[0];
        else if (event.key === 'End') next = rows[rows.length - 1];
        if (next === undefined) return;
        event.preventDefault();
        next.focus();
    };

    const onFilterKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
        if (event.key === 'Enter') {
            // Never a form's submit (the Workspace kind's pickers sit inside its form): Return
            // picks the first choice left, the way Search's Return opens its top result.
            event.preventDefault();
            const first = pickerOptions(shown).find((option) => option.disabled !== true);
            if (query.trim().length > 0 && first !== undefined) pick(first);
            return;
        }
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            listRef.current?.querySelector<HTMLElement>(OPTION_SELECTOR)?.focus();
        }
    };

    const rows = (options: readonly PickerOption[]): ReactNode =>
        options.map((option, index) => {
            const current = option.value === props.value;
            const disabled = option.disabled === true;
            return (
                <div key={option.value} className="flex flex-col">
                    {index > 0 ? <RowDivider /> : null}
                    <button
                        type="button"
                        role="option"
                        aria-selected={current}
                        aria-disabled={disabled ? true : undefined}
                        tabIndex={current ? 0 : -1}
                        data-testid={`${props.testID}-option`}
                        data-value={option.value}
                        data-label={option.label}
                        className="flex min-h-[52px] w-full min-w-0 items-center gap-3 px-[14px] text-left"
                        style={{ color: tokens.textPrimary, opacity: disabled ? 0.4 : 1, cursor: disabled ? 'default' : 'pointer', WebkitTouchCallout: 'none' }}
                        onClick={() => pick(option)}
                    >
                        {marked ? (
                            <span aria-hidden className="flex h-[24px] w-[24px] shrink-0 items-center justify-center" style={{ color: tokens.textSecondary }}>
                                {option.mark}
                            </span>
                        ) : null}
                        <span className="flex min-w-0 flex-1 flex-col gap-[2px] py-[9px]">
                            <span className="truncate text-[16px] leading-tight" style={{ fontWeight: current ? 650 : 500 }}>
                                {option.label}
                            </span>
                            {option.detail === undefined || option.detail === null || option.detail === '' ? null : (
                                <span className="text-[12.5px] leading-snug [overflow-wrap:anywhere]" style={{ color: tokens.textTertiary }}>
                                    {option.detail}
                                </span>
                            )}
                        </span>
                        <span aria-hidden className="flex h-[22px] w-[22px] shrink-0 items-center justify-center" style={{ color: phoneStyle.accentFill }}>
                            {current ? <PhoneGlyph name="check" size={20} weight={2.4} /> : null}
                        </span>
                    </button>
                </div>
            );
        });

    // Options outside a group run together in one card; a group is a header and a card of its own.
    const sections: ReactNode[] = [];
    let loose: PickerOption[] = [];
    const flushLoose = (): void => {
        if (loose.length === 0) return;
        sections.push(
            <Card key={`loose-${String(sections.length)}`} variant="group">
                {rows(loose)}
            </Card>
        );
        loose = [];
    };
    for (const entry of shown) {
        if (!isPickerGroup(entry)) {
            loose.push(entry);
            continue;
        }
        flushLoose();
        sections.push(
            <div key={`group-${entry.label}`} role="group" aria-label={entry.label} className="flex flex-col">
                <div aria-hidden data-testid={`${props.testID}-section`} className="px-[6px] pt-3 pb-[6px] text-[12.5px] font-bold tracking-[0.06em] uppercase" style={{ color: tokens.textTertiary }}>
                    {entry.label}
                </div>
                <Card variant="group">{rows(entry.options)}</Card>
            </div>
        );
    }
    flushLoose();
    const trimmed = query.trim();

    return (
        // The picker's keys are its own: New (the sheet it sits in) must not also take a Tab, an
        // Escape or a Return meant for it. `contents`, so this wrapper takes no room in a chip row.
        <div className="contents" onKeyDown={(event) => event.stopPropagation()}>
            <Sheet
                open
                label={props.title}
                testID={props.testID}
                detent="fit"
                onClose={props.onClose}
                header={
                    <h2 className="m-0 truncate text-[17px] font-bold" style={{ color: tokens.textPrimary }}>
                        {props.title}
                    </h2>
                }
                footer={
                    filterable ? (
                        <div className="flex shrink-0 flex-col border-t px-3 pt-2" style={{ borderColor: phoneStyle.cardBorder }}>
                            <label
                                className="flex h-[48px] min-w-0 items-center gap-[10px] rounded-full border px-[14px]"
                                style={{ background: phoneStyle.card, borderColor: phoneStyle.raisedBorder, color: tokens.textSecondary }}
                            >
                                <PhoneGlyph name="search" size={18} weight={2} />
                                <input
                                    data-testid={`${props.testID}-filter`}
                                    type="text"
                                    aria-label={`Filter ${props.title}`}
                                    aria-controls={listID}
                                    placeholder="Filter"
                                    // 16 px, so iOS does not zoom the page to the field.
                                    className="min-w-0 flex-1 bg-transparent text-[16px] outline-none"
                                    style={{ color: tokens.textPrimary }}
                                    value={query}
                                    autoCapitalize="off"
                                    autoCorrect="off"
                                    autoComplete="off"
                                    spellCheck={false}
                                    enterKeyHint="done"
                                    onChange={(event) => setQuery(event.target.value)}
                                    onKeyDown={onFilterKeyDown}
                                />
                                {query.length === 0 ? null : (
                                    <button
                                        type="button"
                                        data-testid={`${props.testID}-filter-clear`}
                                        aria-label="Clear the filter"
                                        className="-mr-[6px] flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-full"
                                        style={{ color: tokens.textTertiary }}
                                        // The field keeps the caret, so the keyboard stays where it is.
                                        onMouseDown={(event) => event.preventDefault()}
                                        onClick={() => setQuery('')}
                                    >
                                        <PhoneGlyph name="x" size={16} weight={2.2} />
                                    </button>
                                )}
                            </label>
                            {/* iOS raises its keyboard over the window: the field rides it (`keyboard-room.ts`). */}
                            <div aria-hidden className="shrink-0" style={{ height: Math.max(0, inset - safeBottom) }} />
                        </div>
                    ) : undefined
                }
            >
                <div
                    ref={listRef}
                    id={listID}
                    role="listbox"
                    aria-label={props.title}
                    data-testid={`${props.testID}-list`}
                    className="flex shrink-0 flex-col px-3 pt-1 pb-3"
                    style={pinned === null ? undefined : { minHeight: pinned }}
                    onKeyDown={onListKeyDown}
                >
                    {sections}
                    {filterable && trimmed.length > 0 && sections.length === 0 ? (
                        <p data-testid={`${props.testID}-empty`} className="m-0 px-3 py-6 text-center text-[14px]" style={{ color: tokens.textSecondary }}>
                            {`Nothing matches “${trimmed}”.`}
                        </p>
                    ) : null}
                </div>
            </Sheet>
        </div>
    );
}
