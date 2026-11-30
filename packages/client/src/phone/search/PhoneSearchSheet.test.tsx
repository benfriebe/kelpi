import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { phoneAttention, resetWaitingClock } from '../attention';
import { fakeCreateHost, memoryStorage, NOW } from '../create/testing';
import { readHost } from '../fleet';
import { createFakePhoneWindow } from '../testing';
import type { PhoneSearchAction } from './actions';
import { PhoneSearchSheet, type PhoneSearchSheetProps } from './PhoneSearchSheet';
import { PHONE_RECENT_KEY } from './recents';

const API = 'AAAAAAAA-0000-4000-8000-000000000001';
const NOTES = 'AAAAAAAA-0000-4000-8000-000000000002';
const P_AGENT = 'DDDDDDDD-0000-4000-8000-000000000001';
const P_NOTES = 'DDDDDDDD-0000-4000-8000-000000000002';

function host() {
    const fake = fakeCreateHost({
        key: 'origin',
        name: 'Studio',
        build: (daemon) => {
            daemon.dispatch({ type: 'create-workspace', id: API, paneID: P_AGENT, name: 'api: grazing days', color: 'red', now: NOW });
            daemon.dispatch({ type: 'create-workspace', id: NOTES, paneID: P_NOTES, name: 'notes', color: 'green', now: NOW });
        }
    });
    const state = fake.daemon.getState();
    fake.host.runtime.store.getState().applySnapshot(9, {
        ...state,
        workspaces: state.workspaces.map((workspace) => ({
            ...workspace,
            panes: workspace.panes.map((pane) => (pane.id === P_AGENT ? { ...pane, status: 'waitingForInput', agentKind: 'claude' } : pane))
        }))
    } as never);
    return fake;
}

const SESSION = { hostKey: 'origin', workspaceID: NOTES, workspaceName: 'notes', paneID: P_NOTES, paneTitle: 'Terminal' };

function setup(overrides: Partial<PhoneSearchSheetProps> = {}) {
    const fake = host();
    const fleet = [readHost(fake.host)];
    const props: PhoneSearchSheetProps = {
        fleet,
        attention: phoneAttention(fleet),
        bucket: 'dark',
        session: SESSION,
        agentName: 'Claude Code',
        storage: memoryStorage({
            [PHONE_RECENT_KEY]: JSON.stringify([{ host: 'origin', workspaceID: API, paneID: P_AGENT, workspaceName: 'api: grazing days', paneTitle: 'Claude', at: NOW }])
        }),
        onPlace: vi.fn(),
        onHost: vi.fn(),
        onAction: vi.fn(),
        onClose: vi.fn(),
        ...overrides
    };
    const view = render(<PhoneSearchSheet {...props} />);
    return Object.assign(props, { rerender: (next: Partial<PhoneSearchSheetProps>) => view.rerender(<PhoneSearchSheet {...props} {...next} />) });
}

const field = (): HTMLInputElement => screen.getByTestId('phone-search-field') as HTMLInputElement;
const type = (text: string): void => {
    fireEvent.change(field(), { target: { value: text } });
};
const key = (name: string): void => {
    fireEvent.keyDown(field(), { key: name });
};
const actionOf = (props: PhoneSearchSheetProps, call = 0): PhoneSearchAction | undefined =>
    (props.onAction as ReturnType<typeof vi.fn>).mock.calls[call]?.[0] as PhoneSearchAction | undefined;

afterEach(() => {
    cleanup();
    resetWaitingClock();
});

describe('Search', () => {
    it('takes the caret as it opens, in the commit that mounts it', () => {
        setup();
        expect(document.activeElement).toBe(field());
        expect(field().getAttribute('role')).toBe('combobox');
    });

    it('opens on Waiting, Recent and Hosts, nearest the field first, with no top result', () => {
        const props = setup();
        const sections = screen.getAllByRole('group').map((group) => group.getAttribute('data-testid'));
        expect(sections).toEqual(['phone-search-section-waiting', 'phone-search-section-recent', 'phone-search-section-hosts']);
        expect(screen.queryByTestId('phone-search-go')).toBeNull();
        expect(within(screen.getByTestId('phone-search-section-recent')).getByText('api: grazing days')).toBeTruthy();
        fireEvent.click(screen.getByTestId(`phone-search-item-waiting:origin/${P_AGENT}`));
        expect(props.onPlace).toHaveBeenCalledWith({ kind: 'place', hostKey: 'origin', workspaceID: API, paneID: P_AGENT, tabID: null });
        fireEvent.click(screen.getByTestId('phone-search-item-host:origin'));
        expect(props.onHost).toHaveBeenCalledWith('origin');
    });

    it('wears a Go chip on the top result, and Return opens it', () => {
        const props = setup();
        type('graz');
        const top = screen.getByTestId(`phone-search-item-workspace:origin/${API}`);
        expect(top.getAttribute('aria-selected')).toBe('true');
        expect(within(top).getByTestId('phone-search-go')).toBeTruthy();
        expect(field().getAttribute('aria-activedescendant')).toBe(top.id);
        key('Enter');
        expect(props.onPlace).toHaveBeenCalledWith({ kind: 'place', hostKey: 'origin', workspaceID: API, paneID: null, tabID: null });
    });

    it('moves the highlight with the arrow keys, up the list and back', () => {
        const props = setup();
        type('graz');
        key('ArrowUp');
        const second = screen.getAllByRole('option').find((option) => option.getAttribute('aria-selected') === 'true');
        expect(second?.getAttribute('data-testid')).not.toBe(`phone-search-item-workspace:origin/${API}`);
        key('ArrowDown');
        key('ArrowDown');
        expect(screen.getByTestId(`phone-search-item-workspace:origin/${API}`).getAttribute('aria-selected')).toBe('true');
        key('ArrowUp');
        key('Enter');
        expect(props.onPlace).not.toHaveBeenCalledWith(expect.objectContaining({ workspaceID: API, paneID: null }));
    });

    it('runs every action, by name, with Return', () => {
        const props = setup();
        const titles = ['New agent here', 'New terminal', 'New workspace', 'Show layout', 'Rename pane', 'Settings', 'Add a host', 'Notifications'];
        titles.forEach((title, at) => {
            type(title);
            key('Enter');
            expect(actionOf(props, at)?.title).toBe(title);
        });
    });

    it('asks before Close pane: the first choice asks, the second closes', () => {
        const props = setup();
        type('close pane');
        key('Enter');
        expect(props.onAction).not.toHaveBeenCalled();
        const row = screen.getByTestId(`phone-search-item-action:close-pane:${P_NOTES}`);
        expect(row.getAttribute('data-armed')).toBe('true');
        expect(row.textContent).toContain('Close Terminal?');
        fireEvent.click(row);
        expect(actionOf(props)?.action).toBe('close-pane');
    });

    it('asks about the pane it names: when focus moves to another pane, it asks again', () => {
        const props = setup();
        type('close pane');
        key('Enter');
        props.rerender({ session: { ...SESSION, paneID: P_AGENT, paneTitle: 'Claude' } });
        key('Enter');
        expect(props.onAction).not.toHaveBeenCalled();
        expect(screen.getByTestId(`phone-search-item-action:close-pane:${P_AGENT}`).textContent).toContain('Close Claude?');
        key('Enter');
        expect(actionOf(props)).toMatchObject({ action: 'close-pane', paneID: P_AGENT });
    });

    it('stops asking when the query changes', () => {
        const props = setup();
        type('close pane');
        key('Enter');
        type('close pan');
        key('Enter');
        expect(props.onAction).not.toHaveBeenCalled();
    });

    it('says so when nothing matches', () => {
        setup();
        type('zzqx');
        expect(screen.getByTestId('phone-search-empty').textContent).toBe('Nothing matches “zzqx” on any host.');
    });

    it('closes from Cancel and from Escape', () => {
        const props = setup();
        fireEvent.click(screen.getByTestId('phone-search-cancel'));
        fireEvent.keyDown(field(), { key: 'Escape' });
        expect(props.onClose).toHaveBeenCalledTimes(2);
    });

    it('rides the keyboard: the field sits on the keyboard’s top edge', () => {
        const win = createFakePhoneWindow();
        setup({ formFactorWindow: win });
        const sheet = screen.getByTestId('phone-search-sheet');
        expect(sheet.style.paddingBottom).not.toBe('300px');
        act(() => win.raiseKeyboard(300));
        expect(sheet.style.paddingBottom).toBe('300px');
    });

    it('keeps the caret in the field when a row is pressed', () => {
        setup();
        type('close pane');
        const row = screen.getByTestId(`phone-search-item-action:close-pane:${P_NOTES}`);
        const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        row.dispatchEvent(press);
        expect(press.defaultPrevented).toBe(true);
    });
});
