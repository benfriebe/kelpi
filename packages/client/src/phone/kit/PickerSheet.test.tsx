/**
 * The kit's picker (`PickerSheet.tsx`): a chip's choices as a sheet of the app's own over the sheet
 * that holds the chip. These pin what the native `<select>` it replaced gave for free (the current
 * value marked, a tap that picks, focus back on the control) and what it could not (a stack entry
 * of its own, so Back closes only the picker; a filter on a long list that never raises a
 * keyboard on its own; dimmed choices that do nothing).
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useMemo, useRef, useState, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { navHistoryDepth, type PhoneHistoryLike } from '../nav-history';
import { usePhoneView } from '../view';
import { PICKER_FILTER_AFTER, PhonePickerHostContext, PickerSheet, Sheet, filterPickerEntries, usePickerState, type PickerEntry, type PhonePickerHost } from './index';

afterEach(() => {
    cleanup();
});

const HOSTS: readonly PickerEntry[] = [
    { value: 'origin', label: 'Studio', detail: 'reachable', mark: <span data-testid="mark-origin" /> },
    { value: 'laptop', label: 'laptop', detail: 'unreachable' },
    { value: 'old', label: 'old-mac', detail: 'refused', disabled: true }
];

const PLACES: readonly PickerEntry[] = [
    { value: 'top', label: 'No group' },
    { label: 'In group', options: [{ value: 'group:a', label: 'paddock' }, { value: 'group:b', label: 'playground' }] },
    { label: 'Nested under', options: [{ value: 'parent:1', label: 'api: grazing days (paddock)' }] }
];

/** Twelve workspaces: a list long enough to be filtered. */
const MANY: readonly PickerEntry[] = [
    { value: 'new', label: 'A new worktree from main' },
    {
        label: 'An existing workspace',
        options: Array.from({ length: 11 }, (_, index) => ({ value: `ws:${String(index)}`, label: index === 7 ? 'release check' : `workspace ${String(index)}`, detail: index === 3 ? 'in deploys' : undefined }))
    }
];

const rows = (testID = 'p'): HTMLElement[] => within(screen.getByTestId(`${testID}-list`)).getAllByRole('option');
const row = (value: string, testID = 'p'): HTMLElement => {
    const found = rows(testID).find((candidate) => candidate.getAttribute('data-value') === value);
    if (found === undefined) throw new Error(`no row ${value}`);
    return found;
};

/** A chip with a picker, as `create/parts.tsx`'s are: the state is `usePickerState`'s. */
function PickerChip(props: { readonly options: readonly PickerEntry[]; readonly initial: string; readonly onPick?: (value: string) => void; readonly testID?: string }): ReactElement {
    const picker = usePickerState();
    const [value, setValue] = useState(props.initial);
    const chip = useRef<HTMLButtonElement | null>(null);
    const testID = props.testID ?? 'p';
    return (
        <>
            <button ref={chip} type="button" data-testid={`${testID}-chip`} data-value={value} aria-haspopup="dialog" aria-expanded={picker.open} onClick={picker.show}>
                {value}
            </button>
            <PickerSheet
                open={picker.open}
                title="Host"
                testID={testID}
                value={value}
                options={props.options}
                onPick={(next) => {
                    picker.hide();
                    setValue(next);
                    props.onPick?.(next);
                }}
                onClose={picker.hide}
                returnFocus={chip}
            />
        </>
    );
}

describe('the picker sheet', () => {
    it('opens over what is on screen, titled with what is picked, on the current value: marked, focused and selected', () => {
        render(<PickerChip options={HOSTS} initial="laptop" />);
        expect(screen.queryByTestId('p')).toBeNull();
        fireEvent.click(screen.getByTestId('p-chip'));
        const dialog = screen.getByRole('dialog');
        expect(dialog.getAttribute('aria-label')).toBe('Host');
        expect(within(dialog).getByRole('heading').textContent).toBe('Host');
        expect(screen.getByTestId('p').getAttribute('data-phone-sheet-detent')).toBe('fit');
        expect(screen.getByRole('listbox').getAttribute('aria-label')).toBe('Host');
        expect(rows().map((option) => option.getAttribute('data-label'))).toEqual(['Studio', 'laptop', 'old-mac']);
        expect(rows().map((option) => option.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
        // The ✓ is on the current row only.
        expect(row('laptop').querySelector('[data-glyph="check"]')).not.toBeNull();
        expect(row('origin').querySelector('[data-glyph="check"]')).toBeNull();
        expect(document.activeElement).toBe(row('laptop'));
        // The second line and the mark.
        expect(row('origin').textContent).toBe('Studioreachable');
        expect(within(row('origin')).getByTestId('mark-origin')).toBeTruthy();
        expect(screen.getByTestId('p-chip').getAttribute('aria-expanded')).toBe('true');
    });

    it('picks on a row’s tap and closes, with focus back on the chip', () => {
        const onPick = vi.fn();
        render(<PickerChip options={HOSTS} initial="laptop" onPick={onPick} />);
        fireEvent.click(screen.getByTestId('p-chip'));
        fireEvent.click(row('origin'));
        expect(onPick).toHaveBeenCalledWith('origin');
        expect(screen.queryByTestId('p')).toBeNull();
        expect(screen.getByTestId('p-chip').getAttribute('data-value')).toBe('origin');
        expect(document.activeElement).toBe(screen.getByTestId('p-chip'));
    });

    it('dims a disabled choice, which a tap leaves alone, and the arrow keys pass over', () => {
        const onPick = vi.fn();
        render(<PickerChip options={HOSTS} initial="laptop" onPick={onPick} />);
        fireEvent.click(screen.getByTestId('p-chip'));
        const old = row('old');
        expect(old.getAttribute('aria-disabled')).toBe('true');
        expect(old.style.opacity).toBe('0.4');
        fireEvent.click(old);
        expect(onPick).not.toHaveBeenCalled();
        expect(screen.getByTestId('p')).toBeTruthy();
        // From laptop, down stays on laptop (old-mac cannot be picked); up goes to Studio.
        fireEvent.keyDown(row('laptop'), { key: 'ArrowDown' });
        expect(document.activeElement).toBe(row('laptop'));
        fireEvent.keyDown(row('laptop'), { key: 'ArrowUp' });
        expect(document.activeElement).toBe(row('origin'));
        fireEvent.keyDown(row('origin'), { key: 'End' });
        expect(document.activeElement).toBe(row('laptop'));
    });

    it('closes on Escape, its scrim and its Close, picking nothing, with focus back on the chip each time', () => {
        const onPick = vi.fn();
        render(<PickerChip options={HOSTS} initial="laptop" onPick={onPick} />);
        for (const close of [
            () => fireEvent.keyDown(screen.getByTestId('p-panel'), { key: 'Escape' }),
            () => fireEvent.click(screen.getByTestId('p-scrim')),
            () => fireEvent.click(screen.getByTestId('p-close'))
        ]) {
            fireEvent.click(screen.getByTestId('p-chip'));
            expect(screen.getByTestId('p')).toBeTruthy();
            close();
            expect(screen.queryByTestId('p')).toBeNull();
            expect(document.activeElement).toBe(screen.getByTestId('p-chip'));
        }
        expect(onPick).not.toHaveBeenCalled();
    });

    it('keeps its keys to itself: an Escape or a Tab meant for it never reaches the sheet it sits in', () => {
        const outer = vi.fn();
        render(
            <div onKeyDown={outer}>
                <PickerChip options={HOSTS} initial="laptop" />
            </div>
        );
        fireEvent.click(screen.getByTestId('p-chip'));
        fireEvent.keyDown(row('laptop'), { key: 'Tab' });
        fireEvent.keyDown(screen.getByTestId('p-panel'), { key: 'Escape' });
        expect(outer).not.toHaveBeenCalled();
    });

    it('draws option groups as section headers, each its own group in the listbox', () => {
        render(<PickerChip options={PLACES} initial="group:b" />);
        fireEvent.click(screen.getByTestId('p-chip'));
        expect(screen.getAllByTestId('p-section').map((header) => header.textContent)).toEqual(['In group', 'Nested under']);
        const groups = within(screen.getByRole('listbox')).getAllByRole('group');
        expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual(['In group', 'Nested under']);
        expect(within(groups[0] as HTMLElement).getAllByRole('option').map((option) => option.getAttribute('data-label'))).toEqual(['paddock', 'playground']);
        expect(row('group:b').getAttribute('aria-selected')).toBe('true');
        // A short list has no filter.
        expect(screen.queryByTestId('p-filter')).toBeNull();
    });

    it('offers a filter on a long list, never focused on its own, which narrows by label and second line', () => {
        expect(MANY.flatMap((entry) => ('options' in entry ? entry.options : [entry])).length).toBeGreaterThan(PICKER_FILTER_AFTER);
        render(<PickerChip options={MANY} initial="ws:7" />);
        fireEvent.click(screen.getByTestId('p-chip'));
        const filter = screen.getByTestId('p-filter') as HTMLInputElement;
        // No keyboard unless the person asks for one: the current row has focus, not the field.
        expect(document.activeElement).not.toBe(filter);
        expect(document.activeElement).toBe(row('ws:7'));
        expect(filter.getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);

        fireEvent.change(filter, { target: { value: 'RELEASE' } });
        expect(rows().map((option) => option.getAttribute('data-label'))).toEqual(['release check']);
        // The group's header stays while one of its options does; the loose row went.
        expect(screen.getAllByTestId('p-section').map((header) => header.textContent)).toEqual(['An existing workspace']);
        fireEvent.change(filter, { target: { value: 'deploys' } });
        expect(rows().map((option) => option.getAttribute('data-value'))).toEqual(['ws:3']);
        fireEvent.change(filter, { target: { value: 'nothing like it' } });
        expect(screen.queryAllByRole('option')).toEqual([]);
        expect(screen.getByTestId('p-empty').textContent).toBe('Nothing matches “nothing like it”.');
        fireEvent.click(screen.getByTestId('p-filter-clear'));
        expect(rows()).toHaveLength(12);
    });

    it('picks the first match on Return in the filter, and never submits a form it sits in', () => {
        const onSubmit = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
        const onPick = vi.fn();
        render(
            <form onSubmit={onSubmit}>
                <PickerChip options={MANY} initial="new" onPick={onPick} />
            </form>
        );
        fireEvent.click(screen.getByTestId('p-chip'));
        const filter = screen.getByTestId('p-filter');
        // Nothing typed: Return picks nothing.
        fireEvent.keyDown(filter, { key: 'Enter' });
        expect(onPick).not.toHaveBeenCalled();
        fireEvent.change(filter, { target: { value: 'workspace 1' } });
        fireEvent.keyDown(filter, { key: 'Enter' });
        expect(onPick).toHaveBeenCalledWith('ws:1');
        expect(screen.queryByTestId('p')).toBeNull();
        expect(onSubmit).not.toHaveBeenCalled();
    });

    it('opens unfiltered every time', () => {
        render(<PickerChip options={MANY} initial="new" />);
        fireEvent.click(screen.getByTestId('p-chip'));
        fireEvent.change(screen.getByTestId('p-filter'), { target: { value: 'release' } });
        fireEvent.click(screen.getByTestId('p-close'));
        fireEvent.click(screen.getByTestId('p-chip'));
        expect((screen.getByTestId('p-filter') as HTMLInputElement).value).toBe('');
        expect(rows()).toHaveLength(12);
    });
});

describe('filterPickerEntries', () => {
    it('keeps every option holding every word typed, in any case and order', () => {
        expect(filterPickerEntries(PLACES, '')).toBe(PLACES);
        expect(filterPickerEntries(PLACES, 'PLAY')).toEqual([{ label: 'In group', options: [{ value: 'group:b', label: 'playground' }] }]);
        expect(filterPickerEntries(PLACES, 'paddock grazing')).toEqual([{ label: 'Nested under', options: [{ value: 'parent:1', label: 'api: grazing days (paddock)' }] }]);
        expect(filterPickerEntries(PLACES, 'no group')).toEqual([{ value: 'top', label: 'No group' }]);
    });
});

// ── in the stack: Back closes only the picker ─────────────────────────────────────────────

interface FakeHistory extends PhoneHistoryLike {
    readonly entries: unknown[];
    index: number;
    /** The person goes back, as the system's gesture would. */
    gestureBack(): void;
}

/** A history that traverses a task later, as a browser's does. */
function fakeHistory(): FakeHistory {
    const listeners = new Set<() => void>();
    const fire = (): void => {
        for (const listener of [...listeners]) listener();
    };
    const fake: FakeHistory = {
        entries: [null],
        index: 0,
        get state() {
            return fake.entries[fake.index];
        },
        pushState(data: unknown) {
            fake.entries.splice(fake.index + 1);
            fake.entries.push(data);
            fake.index = fake.entries.length - 1;
        },
        go(delta: number) {
            const target = Math.max(0, Math.min(fake.entries.length - 1, fake.index + delta));
            setTimeout(() => {
                fake.index = target;
                fire();
            }, 0);
        },
        addEventListener(_type, listener) {
            listeners.add(listener);
        },
        removeEventListener(_type, listener) {
            listeners.delete(listener);
        },
        gestureBack() {
            fake.index = Math.max(0, fake.index - 1);
            fire();
        }
    };
    return fake;
}

async function settle(): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
    });
}

/** The phone's stack and its history, a sheet holding a chip, and the chip's picker over it. */
function StackHarness(props: { readonly history: FakeHistory; readonly chip?: boolean }): ReactElement {
    const view = usePhoneView({ enabled: true, focusedPaneID: null, paneOrder: [], placeStorage: null, history: props.history });
    const host = useMemo<PhonePickerHost>(() => ({ open: view.picker, openPicker: view.openPicker, closePicker: view.closePicker }), [view.picker, view.openPicker, view.closePicker]);
    return (
        <PhonePickerHostContext.Provider value={host}>
            <span data-testid="depth">{String(view.nav.stack.length)}</span>
            <button type="button" data-testid="open-new" onClick={() => view.openSheet('new')}>
                New
            </button>
            <Sheet open={view.sheet === 'new'} label="New" testID="new" onClose={view.closeSheet}>
                {props.chip === false ? null : <PickerChip options={HOSTS} initial="laptop" />}
            </Sheet>
        </PhonePickerHostContext.Provider>
    );
}

describe('the picker in the phone’s stack', () => {
    it('owns a history entry over the sheet: the back gesture closes the picker and leaves the sheet, then closes the sheet', async () => {
        const history = fakeHistory();
        render(<StackHarness history={history} />);
        fireEvent.click(screen.getByTestId('open-new'));
        expect(navHistoryDepth(history.state)).toBe(1);
        fireEvent.click(screen.getByTestId('p-chip'));
        expect(screen.getByTestId('p')).toBeTruthy();
        expect(navHistoryDepth(history.state)).toBe(2);

        act(() => history.gestureBack());
        expect(screen.queryByTestId('p')).toBeNull();
        expect(screen.getByTestId('new')).toBeTruthy();
        expect(screen.getByTestId('depth').textContent).toBe('1');

        act(() => history.gestureBack());
        expect(screen.queryByTestId('new')).toBeNull();
        expect(screen.getByTestId('depth').textContent).toBe('0');
    });

    it('takes only its own entry back when a row picks, leaving the sheet’s', async () => {
        const history = fakeHistory();
        render(<StackHarness history={history} />);
        fireEvent.click(screen.getByTestId('open-new'));
        fireEvent.click(screen.getByTestId('p-chip'));
        expect(navHistoryDepth(history.state)).toBe(2);
        fireEvent.click(row('origin'));
        expect(screen.queryByTestId('p')).toBeNull();
        expect(screen.getByTestId('p-chip').getAttribute('data-value')).toBe('origin');
        await settle();
        expect(navHistoryDepth(history.state)).toBe(1);
        expect(screen.getByTestId('new')).toBeTruthy();
        // And the sheet's own Back is still there.
        act(() => history.gestureBack());
        expect(screen.queryByTestId('new')).toBeNull();
    });

    it('goes with the sheet when the sheet is closed under it, leaving no entry behind', async () => {
        const history = fakeHistory();
        const { rerender } = render(<StackHarness history={history} />);
        fireEvent.click(screen.getByTestId('open-new'));
        fireEvent.click(screen.getByTestId('p-chip'));
        expect(navHistoryDepth(history.state)).toBe(2);
        // The chip goes away with its picker open (its sheet changed what it shows).
        rerender(<StackHarness history={history} chip={false} />);
        expect(screen.getByTestId('depth').textContent).toBe('1');
        await settle();
        expect(navHistoryDepth(history.state)).toBe(1);
        expect(screen.getByTestId('new')).toBeTruthy();
    });
});
