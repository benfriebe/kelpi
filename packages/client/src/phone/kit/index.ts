/**
 * The phone kit (the rebuild's DESIGN.md §5): the parts every phone screen and sheet is built
 * from, so the screens the next tasks build (B1's Inbox and Workspaces, B2's dock, B4's Search and
 * New, B5's Settings) agree on sizes, colours and words without agreeing by hand.
 *
 *   `Sheet`         grabber, medium and large detents, drag down to dismiss, a close control
 *   `PickerSheet`   a chip's choices as a sheet stacked over the one holding the chip, its own
 *                   history entry (`usePickerState`), a ✓ on the current value, section headers,
 *                   and a filter on a long list; the phone's pickers, in place of the system's
 *   `Card`          a rounded surface; `needsYou` outlines it in the needs-you amber
 *   `Row`           a 58 pt list row, tappable end to end, with an optional long press
 *   `SectionLabel`  13/700 uppercase, with a count
 *   `StatusGlyph`   one per status kind (permission, question, error, finished, working, idle):
 *                   a glyph, a colour and a word (`status.tsx`), with `StatusDot` and
 *                   `statusWords` for a status line
 *   `Avatar`        a workspace's colour and icon or letter
 *   `Chip`          a pill-shaped action or filter
 *   `IconButton`    an icon with a label, never under 44 pt
 */

export { Avatar, type AvatarProps } from './Avatar';
export {
    Card,
    Chip,
    IconButton,
    PHONE_ICON_BUTTON_MIN_PX,
    PHONE_ROW_HEIGHT_PX,
    Row,
    RowDivider,
    SectionLabel,
    useLongPress,
    type CardProps,
    type ChipProps,
    type IconButtonProps,
    type RowProps,
    type SectionLabelProps
} from './parts';
export {
    PICKER_FILTER_AFTER,
    PhonePickerHostContext,
    PickerSheet,
    filterPickerEntries,
    isPickerGroup,
    pickerOptions,
    usePickerState,
    type PhonePickerHost,
    type PickerEntry,
    type PickerGroup,
    type PickerOption,
    type PickerSheetProps,
    type PickerState
} from './PickerSheet';
export { Sheet, type PhoneSheetDetent, type SheetProps } from './Sheet';
export {
    PHONE_STATUS,
    PHONE_STATUS_KINDS,
    StatusDot,
    StatusGlyph,
    paneStatusKind,
    statusWords,
    type PhoneStatusKind,
    type PhoneStatusStyle,
    type StatusGlyphProps
} from './status';
