import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PushDeviceState } from '../../pwa/push';
import type { PushStateStore } from '../../pwa/push-state';
import type { PhoneAgentSignal } from '../agent-signals';
import { phoneAttention } from '../attention';
import { readHost, type PhoneHostReading } from '../fleet';
import type { PushHostStatus } from '../push-hosts';
import { fakeHost } from '../testing-hosts';
import { HOST_SEEN_KEY, resetHostsSeen } from './host-status';
import { PUSH_FINISHED_KEY } from './notify-prefs';
import { PhoneSettings, type PhoneSettingsProps } from './PhoneSettings';
import {
    PHONE_KEY_BAR_MODE_KEY,
    currentPhoneKeyBarMode,
    currentPhoneTerminalFontSize,
    resetKeyBarLayoutForTests,
    resetPhoneKeyBarModeForTests,
    writeKeyBarIds,
    writePhoneTerminalFontSize
} from '../../terminal';

afterEach(() => {
    resetPhoneKeyBarModeForTests();
    writePhoneTerminalFontSize(null);
    cleanup();
    resetHostsSeen();
    vi.useRealTimers();
});

const OFF: PushDeviceState = { availability: 'available', permission: 'default', wanted: false, registration: null, busy: false, error: null };
const ON: PushDeviceState = {
    ...OFF,
    permission: 'granted',
    wanted: true,
    registration: { endpoint: 'https://push.example/1', p256dh: 'k', auth: 'a', vapidPublicKey: 'v', vapidPrivateKey: 'd' }
};

function memoryStorage(initial: Record<string, string> = {}): { map: Map<string, string>; getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void } {
    const map = new Map(Object.entries(initial));
    return {
        map,
        getItem: (key) => map.get(key) ?? null,
        setItem: (key, value) => {
            map.set(key, value);
        },
        removeItem: (key) => {
            map.delete(key);
        }
    };
}

function memoryStore(): PushStateStore & { readonly map: Map<string, string> } {
    const map = new Map<string, string>();
    return {
        map,
        read: (path) => Promise.resolve(map.get(path) ?? null),
        write: (path, body) => {
            map.set(path, body);
            return Promise.resolve();
        }
    };
}

const waiting = (id: string) => ({ id, status: 'waitingForInput' as const, agentKind: 'claude' as const });

/** Claude's permission request, the agent event that makes a wait Needs you (`attention.ts`). */
const ASKING: PhoneAgentSignal = {
    type: 'permission-request',
    at: 0,
    turn: null,
    notificationType: null,
    title: null,
    body: null,
    message: null,
    lastAssistantMessage: null,
    truncated: false,
    toolName: 'Bash'
};

/**
 * Three hosts: `studio` (the origin, two workspaces, one waiting), `air` (added on this phone,
 * asleep since a time this phone remembers) and `mini` (added, never reached).
 */
function hosts() {
    const studio = { ...fakeHost('origin', [{ id: 'w1', name: 'api', panes: [waiting('p1')] }, { id: 'w2', name: 'web', panes: [{ id: 'p2' }] }]), name: 'studio' };
    studio.runtime.store.getState().setDaemonIdentity('c1', { version: '0.3.0-dev', build: '1', pid: 1 }, null);
    const air = { ...fakeHost('phone:air', [{ id: 'w9', name: 'notes', panes: [] }], false), name: 'air' };
    air.runtime.store.getState().setConnectionStatus('closed');
    const mini = { ...fakeHost('phone:mini', [], false), name: 'mini' };
    // Never reached: no snapshot, still dialling.
    mini.runtime.store.getState().setConnectionStatus('reconnecting');
    return { studio, air, mini };
}

type Setup = PhoneSettingsProps & { readonly storage: ReturnType<typeof memoryStorage>; readonly pushStateStore: ReturnType<typeof memoryStore>; rerender(next?: Partial<PhoneSettingsProps>): void };

function setup(overrides: Partial<PhoneSettingsProps> = {}, storage = memoryStorage()): Setup {
    const { studio, air, mini } = hosts();
    const fleet: readonly PhoneHostReading[] = [readHost(studio), { ...readHost(air), known: true }, { ...readHost(mini), known: false }];
    const store = memoryStore();
    const props: PhoneSettingsProps = {
        fleet,
        // The origin's wait is Claude asking for a permission: Needs you, which a host's line counts.
        attention: phoneAttention(fleet, { signal: () => ASKING, prompt: () => undefined }),
        backLabel: 'Workspaces',
        onBack: vi.fn(),
        onRetryHost: vi.fn(),
        onRemoveHost: vi.fn(),
        onScanHost: vi.fn(),
        onPasteHost: vi.fn(),
        hostURLs: new Map([
            ['origin', 'https://studio.tail1234.ts.net'],
            ['phone:air', 'https://air.tail1234.ts.net/?token=kd_secret']
        ]),
        push: {
            state: OFF,
            statuses: new Map(fleet.map((reading) => [reading.host.key, { state: 'off' } as PushHostStatus] as const)),
            onEnable: vi.fn(),
            onDisable: vi.fn(),
            onTest: vi.fn(() => Promise.resolve([]))
        },
        sheet: null,
        onOpenSheet: vi.fn(),
        onCloseSheet: vi.fn(),
        onAllSettings: vi.fn(),
        onAppearance: vi.fn(),
        storage,
        pushStateStore: store,
        writeClipboard: vi.fn(() => Promise.resolve()),
        ...overrides
    };
    const view = render(<PhoneSettings {...props} />);
    let current = props;
    return {
        ...props,
        storage,
        pushStateStore: store,
        rerender(next = {}) {
            current = { ...current, ...next };
            view.rerender(<PhoneSettings {...current} />);
        }
    };
}

describe('hosts', () => {
    it('counts a host’s Needs you, as the Inbox’s badge does: a finished turn is not waiting on the person', () => {
        const { studio, air, mini } = hosts();
        const fleet: readonly PhoneHostReading[] = [readHost(studio), { ...readHost(air), known: true }, { ...readHost(mini), known: false }];
        const finished: PhoneAgentSignal = { ...ASKING, type: 'stop', toolName: null, lastAssistantMessage: 'Done.' };
        setup({ fleet, attention: phoneAttention(fleet, { signal: () => finished, prompt: () => undefined }) });
        expect(screen.getByTestId('phone-host-summary-origin').textContent).toBe('2 workspaces');
    });

    it('lists every host with its state in words', () => {
        const at = new Date(2026, 10, 30, 14, 2).getTime();
        vi.useFakeTimers({ toFake: ['Date'], now: at + 2 * 3_600_000 });
        setup({}, memoryStorage({ [HOST_SEEN_KEY]: JSON.stringify({ 'phone:air': at }) }));
        const rows = within(screen.getByTestId('phone-settings-hosts')).getAllByTestId(/^phone-host-(origin|phone:\w+)$/);
        expect(rows.map((row) => row.getAttribute('data-host-state'))).toEqual(['connected', 'offline', 'never-connected']);
        expect(screen.getByTestId('phone-host-summary-origin').textContent).toBe('2 workspaces · 1 waiting');
        expect(screen.getByTestId('phone-host-summary-phone:air').textContent).toBe('offline since 14:02');
        expect(screen.getByTestId('phone-host-summary-phone:mini').textContent).toBe('never connected');
        expect(screen.getByTestId('phone-settings-tailnet').textContent).toMatch(/directly over your tailnet/);
    });

    it('offers Retry only where it applies, and retries that host', () => {
        const props = setup();
        expect(screen.queryByTestId('phone-host-retry-origin')).toBeNull();
        fireEvent.click(screen.getByTestId('phone-host-retry-phone:air'));
        expect(props.onRetryHost).toHaveBeenCalledWith('phone:air');
        expect(screen.getByTestId('phone-host-retry-phone:mini')).toBeTruthy();
    });

    it('opens a host’s sheet from its row, as an entry in the stack', () => {
        const props = setup();
        fireEvent.click(screen.getByTestId('phone-host-open-phone:air'));
        expect(props.onOpenSheet).toHaveBeenCalledWith('settings-host');
        // The shell answers by naming the sheet open.
        props.rerender({ sheet: 'settings-host' });
        expect(screen.getByTestId('phone-host-detail-name').textContent).toBe('air');
        expect(screen.getByTestId('phone-host-detail-kind').textContent).toContain('Added on this phone');
        expect(screen.getByTestId('phone-host-detail-push').textContent).toContain('Off on this phone');
        expect(screen.getByTestId('phone-host-detail-version').textContent).toContain('Known once it connects');
        // Back (the shell's) closes it.
        fireEvent.click(screen.getByTestId('phone-host-detail-close'));
        expect(props.onCloseSheet).toHaveBeenCalledTimes(1);
    });

    it('shows and copies the host’s address without its pairing token', async () => {
        const props = setup();
        fireEvent.click(screen.getByTestId('phone-host-open-phone:air'));
        props.rerender({ sheet: 'settings-host' });
        expect(screen.getByTestId('phone-host-detail-address').textContent).toContain('https://air.tail1234.ts.net');
        expect(screen.getByTestId('phone-host-detail').textContent).not.toContain('kd_secret');
        await act(async () => {
            fireEvent.click(screen.getByTestId('phone-host-copy'));
        });
        expect(props.writeClipboard).toHaveBeenCalledWith('https://air.tail1234.ts.net');
        expect(screen.getByTestId('phone-host-copy').textContent).toBe('Copied');
    });

    it('removes a host this phone added only on a second tap, closing its sheet first', () => {
        const props = setup();
        fireEvent.click(screen.getByTestId('phone-host-open-phone:air'));
        props.rerender({ sheet: 'settings-host' });
        fireEvent.click(screen.getByTestId('phone-host-remove-phone:air'));
        expect(props.onRemoveHost).not.toHaveBeenCalled();
        // Cancel takes the question back.
        fireEvent.click(screen.getByTestId('phone-host-remove-cancel'));
        expect(screen.queryByTestId('phone-host-remove-confirm-phone:air')).toBeNull();
        fireEvent.click(screen.getByTestId('phone-host-remove-phone:air'));
        fireEvent.click(screen.getByTestId('phone-host-remove-confirm-phone:air'));
        expect(props.onCloseSheet).toHaveBeenCalledTimes(1);
        expect(props.onRemoveHost).toHaveBeenCalledWith('phone:air');
    });

    it('never offers Remove for the Mac the app came from, and says why', () => {
        const props = setup();
        fireEvent.click(screen.getByTestId('phone-host-open-origin'));
        props.rerender({ sheet: 'settings-host' });
        expect(screen.queryByTestId('phone-host-remove-origin')).toBeNull();
        expect(screen.getByTestId('phone-host-detail-fixed').textContent).toMatch(/opened from/);
        expect(screen.getByTestId('phone-host-detail-version').textContent).toContain('0.3.0-dev');
        expect(screen.getByTestId('phone-host-detail-address').textContent).toContain('https://studio.tail1234.ts.net');
    });

    it('scans and pastes through the shell’s Add a Mac sheet', () => {
        const props = setup();
        fireEvent.click(screen.getByTestId('phone-settings-scan'));
        fireEvent.click(screen.getByTestId('phone-settings-paste'));
        expect(props.onScanHost).toHaveBeenCalledTimes(1);
        expect(props.onPasteHost).toHaveBeenCalledTimes(1);
    });
});

describe('notifications', () => {
    it('turns push on from the tap itself, and off again', () => {
        const props = setup();
        const toggle = screen.getByTestId('phone-notifications-switch');
        expect(toggle.getAttribute('role')).toBe('switch');
        expect(toggle.getAttribute('aria-checked')).toBe('false');
        fireEvent.click(toggle);
        expect(props.push.onEnable).toHaveBeenCalledTimes(1);
        props.rerender({ push: { ...props.push, state: ON } });
        expect(screen.getByTestId('phone-notifications-switch').getAttribute('aria-checked')).toBe('true');
        fireEvent.click(screen.getByTestId('phone-notifications-switch'));
        expect(props.push.onDisable).toHaveBeenCalledTimes(1);
    });

    it('holds the switch while a change is on its way', () => {
        setup({ push: { state: { ...OFF, busy: true }, statuses: new Map(), onEnable: vi.fn(), onDisable: vi.fn(), onTest: vi.fn(() => Promise.resolve([])) } });
        const toggle = screen.getByTestId('phone-notifications-switch') as HTMLButtonElement;
        expect(toggle.disabled).toBe(true);
        expect(toggle.getAttribute('aria-busy')).toBe('true');
    });

    it('tells an iPhone in Safari to add Kelpi to the Home Screen, with no switch to press', () => {
        setup({ push: { state: { ...OFF, availability: 'install-first' }, statuses: new Map(), onEnable: vi.fn(), onDisable: vi.fn(), onTest: vi.fn(() => Promise.resolve([])) } });
        expect(screen.getByTestId('phone-notifications-unavailable').textContent).toMatch(/Add to Home Screen/);
        expect(screen.queryByTestId('phone-notifications-switch')).toBeNull();
        expect(screen.queryByTestId('phone-notifications-finished')).toBeNull();
    });

    it('says when this browser cannot, or the address is not secure', () => {
        setup({ push: { state: { ...OFF, availability: 'insecure' }, statuses: new Map(), onEnable: vi.fn(), onDisable: vi.fn(), onTest: vi.fn(() => Promise.resolve([])) } });
        expect(screen.getByTestId('phone-notifications-unavailable').textContent).toMatch(/https:\/\//);
    });

    it('shows the error it was given', () => {
        setup({ push: { state: { ...OFF, permission: 'denied', error: 'Notifications are blocked for Kelpi.' }, statuses: new Map(), onEnable: vi.fn(), onDisable: vi.fn(), onTest: vi.fn(() => Promise.resolve([])) } });
        expect(screen.getByTestId('phone-notifications-error').textContent).toBe('Notifications are blocked for Kelpi.');
    });

    it('keeps finished turns off by default, remembers the choice on this phone and tells the worker', async () => {
        const t = setup({ push: { state: ON, statuses: new Map(), onEnable: vi.fn(), onDisable: vi.fn(), onTest: vi.fn(() => Promise.resolve([])) } });
        const finished = screen.getByTestId('phone-notifications-finished');
        expect(finished.getAttribute('aria-checked')).toBe('false');
        await waitFor(() => expect(t.pushStateStore.map.get('/__kelpi/push-prefs')).toBe(JSON.stringify({ finished: false })));
        fireEvent.click(finished);
        expect(screen.getByTestId('phone-notifications-finished').getAttribute('aria-checked')).toBe('true');
        expect(t.storage.map.get(PUSH_FINISHED_KEY)).toBe('1');
        await waitFor(() => expect(t.pushStateStore.map.get('/__kelpi/push-prefs')).toBe(JSON.stringify({ finished: true })));
        fireEvent.click(screen.getByTestId('phone-notifications-finished'));
        expect(t.storage.map.has(PUSH_FINISHED_KEY)).toBe(false);
    });

    it('reads a remembered choice back, and holds it still while push is off', () => {
        setup({}, memoryStorage({ [PUSH_FINISHED_KEY]: '1' }));
        const finished = screen.getByTestId('phone-notifications-finished') as HTMLButtonElement;
        expect(finished.getAttribute('aria-checked')).toBe('true');
        expect(finished.disabled).toBe(true);
    });

    it('lists each host’s registration, and sends a test from the ones that are on', async () => {
        const onTest = vi.fn(() => Promise.resolve([{ hostKey: 'origin', ok: true, message: 'Sent' }]));
        const statuses = new Map<string, PushHostStatus>([
            ['origin', { state: 'on' }],
            ['phone:air', { state: 'waiting' }],
            ['phone:mini', { state: 'error', message: "This host's Kelpi is too old for phone notifications." }]
        ]);
        setup({ push: { state: ON, statuses, onEnable: vi.fn(), onDisable: vi.fn(), onTest } });
        const rows = screen.getAllByTestId('phone-notifications-host');
        expect(rows.map((row) => row.getAttribute('data-push-state'))).toEqual(['on', 'waiting', 'error']);
        expect(rows[2]?.textContent).toContain('too old');
        await act(async () => {
            fireEvent.click(screen.getByTestId('phone-notifications-test'));
        });
        expect(onTest).toHaveBeenCalledTimes(1);
        expect(screen.getAllByTestId('phone-notifications-host')[0]?.textContent).toContain('Test sent');
    });

    it('cannot test before any host is on, and lists no hosts while push is off', () => {
        const t = setup({ push: { state: ON, statuses: new Map([['origin', { state: 'registering' }]]), onEnable: vi.fn(), onDisable: vi.fn(), onTest: vi.fn(() => Promise.resolve([])) } });
        expect((screen.getByTestId('phone-notifications-test') as HTMLButtonElement).disabled).toBe(true);
        t.rerender({ push: { ...t.push, state: OFF } });
        expect(screen.queryByTestId('phone-notifications-host')).toBeNull();
        expect(screen.queryByTestId('phone-notifications-test')).toBeNull();
    });
});

describe('more', () => {
    it('opens all settings, and the same at Appearance', () => {
        const props = setup();
        fireEvent.click(screen.getByTestId('phone-settings-all'));
        fireEvent.click(screen.getByTestId('phone-settings-appearance'));
        expect(props.onAllSettings).toHaveBeenCalledTimes(1);
        expect(props.onAppearance).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('phone-settings-appearance').textContent).toContain("Follows studio's theme");
    });

    it('says which Kelpi this phone runs, and each host’s', () => {
        const props = setup();
        expect(screen.getByTestId('phone-settings-about').textContent).toContain('Kelpi 0.3.0-dev');
        fireEvent.click(screen.getByTestId('phone-settings-about'));
        expect(props.onOpenSheet).toHaveBeenCalledWith('settings-about');
        props.rerender({ sheet: 'settings-about' });
        expect(screen.getByTestId('phone-about-app').textContent).toContain('0.3.0-dev');
        expect(screen.getByTestId('phone-about-app').textContent).toContain('Served by studio');
        const rows = screen.getAllByTestId('phone-about-host');
        expect(rows.map((row) => row.getAttribute('data-host-key'))).toEqual(['origin', 'phone:air', 'phone:mini']);
        expect(rows[2]?.textContent).toContain('Not reached yet');
    });

    it('steps this phone’s terminal text size within 9 to 20, from the Mac’s size, and resets it', () => {
        setup({ macFontSize: 13 });
        const row = (): HTMLElement => screen.getByTestId('phone-terminal-text-size');
        expect(screen.getByText('Terminal on this phone')).toBeTruthy();
        expect(row().getAttribute('data-own')).toBe('false');
        expect(screen.getByTestId('phone-terminal-text-size-value').textContent).toBe('13 pt');
        expect(row().textContent).toContain('Same as studio');
        fireEvent.click(screen.getByTestId('phone-terminal-text-larger'));
        expect(currentPhoneTerminalFontSize()).toBe(14);
        expect(screen.getByTestId('phone-terminal-text-size-value').textContent).toBe('14 pt');
        expect(row().getAttribute('data-own')).toBe('true');
        // The bounds are B3's, and the buttons stop at them.
        act(() => writePhoneTerminalFontSize(20));
        expect((screen.getByTestId('phone-terminal-text-larger') as HTMLButtonElement).disabled).toBe(true);
        act(() => writePhoneTerminalFontSize(9));
        expect((screen.getByTestId('phone-terminal-text-smaller') as HTMLButtonElement).disabled).toBe(true);
        // Reset drops the phone's own size, so the panes follow the Mac again.
        fireEvent.click(screen.getByTestId('phone-terminal-text-size-reset'));
        expect(currentPhoneTerminalFontSize()).toBeNull();
        expect(screen.queryByTestId('phone-terminal-text-size-reset')).toBeNull();
    });

    it('keeps the key bar choice on the phone: Auto by default, then Always or Never', () => {
        setup();
        const checked = (): string[] =>
            ['auto', 'always', 'never'].filter((mode) => screen.getByTestId(`phone-terminal-key-bar-${mode}`).getAttribute('aria-checked') === 'true');
        expect(checked()).toEqual(['auto']);
        expect(screen.getByTestId('phone-terminal-key-bar-note').textContent).toContain('type straight into the terminal with ⌨');
        fireEvent.click(screen.getByTestId('phone-terminal-key-bar-never'));
        expect(currentPhoneKeyBarMode()).toBe('never');
        expect(localStorage.getItem(PHONE_KEY_BAR_MODE_KEY)).toBe('never');
        expect(checked()).toEqual(['never']);
        fireEvent.click(screen.getByTestId('phone-terminal-key-bar-always'));
        expect(checked()).toEqual(['always']);
        // Auto is the default, so choosing it again leaves nothing stored.
        fireEvent.click(screen.getByTestId('phone-terminal-key-bar-auto'));
        expect(localStorage.getItem(PHONE_KEY_BAR_MODE_KEY)).toBeNull();
        expect(checked()).toEqual(['auto']);
    });

    /** The customisable bar (2026-12-05): Key bar keys is one of Settings' own sheets. */
    it('opens Key bar keys from Terminal on this phone, at the set it is given, and says which sets are the person’s', () => {
        resetKeyBarLayoutForTests();
        const props = setup({ keyBarSet: 'codex' });
        const row = (): HTMLElement => screen.getByTestId('phone-terminal-key-bar-keys');
        expect(row().textContent).toContain('Key bar keys');
        expect(row().textContent).toContain('for each kind of pane');
        fireEvent.click(row());
        expect(props.onOpenSheet).toHaveBeenCalledWith('settings-key-bar');
        props.rerender({ sheet: 'settings-key-bar' });
        expect(screen.getByTestId('phone-key-bar-editor-set-codex').getAttribute('aria-checked')).toBe('true');
        fireEvent.click(screen.getByTestId('phone-key-bar-editor-remove-ctrl-g'));
        expect(row().getAttribute('data-own-sets')).toBe('codex');
        expect(row().textContent).toContain('Your keys for Codex');
        act(() => writeKeyBarIds('shell', ['tab']));
        expect(row().textContent).toContain('Your keys for Codex and Shell');
        fireEvent.click(screen.getByTestId('phone-key-bar-editor-close'));
        expect(props.onCloseSheet).toHaveBeenCalled();
        resetKeyBarLayoutForTests();
    });
});
