import { describe, expect, it } from 'vitest';

import { KelpiConnection, completeHandshake, createFakeSocketFactory } from '../connection';
import { activationAppliesHere, isAppActive, parseShellActivation, reportedWindowFocus } from './activation';
import { connectStore } from './bridge';
import { createKelpiStore } from './store';

const WINDOW_ID = 'WIN-1';

describe('shell-activation (§AGNT-056)', () => {
    it('reads a well-formed report, with and without a window id', () => {
        expect(parseShellActivation({ type: 'shell-activation', active: false, windowID: WINDOW_ID })).toEqual({
            active: false,
            windowID: WINDOW_ID
        });
        expect(parseShellActivation({ type: 'shell-activation', active: true })).toEqual({
            active: true,
            windowID: null
        });
    });

    it('refuses to read anything that does not carry a boolean `active`', () => {
        expect(parseShellActivation({ type: 'hotkey-status', active: true })).toBeNull();
        expect(parseShellActivation({ type: 'shell-activation' })).toBeNull();
        expect(parseShellActivation({ type: 'shell-activation', active: 'yes' })).toBeNull();
        expect(parseShellActivation({ type: 'shell-activation', active: 1 })).toBeNull();
    });

    it('scopes a targeted report to the window it names, and lets an untargeted one through', () => {
        const targeted = { active: false, windowID: WINDOW_ID };
        expect(activationAppliesHere(targeted, WINDOW_ID)).toBe(true);
        // A second shell window losing focus says nothing about this one…
        expect(activationAppliesHere(targeted, 'WIN-2')).toBe(false);
        // …and a browser tab (no `?shellWindow=`) has no shell reporting for it at all.
        expect(activationAppliesHere(targeted, null)).toBe(false);

        const broadcast = { active: true, windowID: null };
        expect(activationAppliesHere(broadcast, WINDOW_ID)).toBe(true);
        expect(activationAppliesHere(broadcast, null)).toBe(true);
    });

    it('gates the dwell on BOTH the window being active and the document being visible', () => {
        expect(isAppActive({ appActive: true, documentVisible: true })).toBe(true);
        expect(isAppActive({ appActive: false, documentVisible: true })).toBe(false);
        expect(isAppActive({ appActive: true, documentVisible: false })).toBe(false);
        expect(isAppActive({ appActive: false, documentVisible: false })).toBe(false);
    });
});

/**
 * The wire half: a relayed `shell-activation` has to reach the store, because that is what the
 * pane grid reads to gate its 600 ms clear.
 */
describe('the bridge applies a relayed activation', () => {
    const harness = (shellWindowID: string | null) => {
        const store = createKelpiStore();
        const sockets = createFakeSocketFactory();
        const connection = new KelpiConnection({
            url: 'ws://daemon.test/ws',
            token: 't',
            socketFactory: sockets.factory,
            backoff: { initialMs: 10, maxMs: 10, factor: 1, jitter: 0 },
            heartbeatIntervalMs: 0
        });
        const dispose = connectStore({ store, connection, notifications: null, tokenStorage: null, shellWindowID });
        connection.connect();
        completeHandshake(sockets.last());
        return { store, sockets, dispose };
    };

    it('flips appActive for this window, and ignores another window’s report', () => {
        const h = harness(WINDOW_ID);
        // The default is "active": a client that has never heard from a shell behaves exactly
        // as it did before this existed.
        expect(h.store.getState().ui.appActive).toBe(true);

        h.sockets.last().emit({ type: 'shell-activation', active: false, windowID: WINDOW_ID } as never);
        expect(h.store.getState().ui.appActive).toBe(false);

        h.sockets.last().emit({ type: 'shell-activation', active: true, windowID: 'WIN-OTHER' } as never);
        expect(h.store.getState().ui.appActive).toBe(false);

        h.sockets.last().emit({ type: 'shell-activation', active: true, windowID: WINDOW_ID } as never);
        expect(h.store.getState().ui.appActive).toBe(true);
        h.dispose();
    });

    it('leaves a browser client alone unless the report is unscoped', () => {
        const h = harness(null);
        h.sockets.last().emit({ type: 'shell-activation', active: false, windowID: WINDOW_ID } as never);
        expect(h.store.getState().ui.appActive).toBe(true);

        h.sockets.last().emit({ type: 'shell-activation', active: false } as never);
        expect(h.store.getState().ui.appActive).toBe(false);
        h.dispose();
    });
});

describe('reportedWindowFocus (#472)', () => {
    const ui = (appActive: boolean, documentFocused: boolean) => ({ appActive, documentFocused });

    it('is the relayed OS window focus inside the shell, whatever the DOM says', () => {
        expect(reportedWindowFocus({ ui: ui(true, false), inShell: true, phone: false })).toBe(true);
        expect(reportedWindowFocus({ ui: ui(false, true), inShell: true, phone: false })).toBe(false);
    });

    it('is the page\'s own focus in a browser, and an untargeted inactive report clears it too', () => {
        expect(reportedWindowFocus({ ui: ui(true, true), inShell: false, phone: false })).toBe(true);
        expect(reportedWindowFocus({ ui: ui(true, false), inShell: false, phone: false })).toBe(false);
        expect(reportedWindowFocus({ ui: ui(false, true), inShell: false, phone: false })).toBe(false);
    });

    it('is not reported on a phone, in a browser or in the shell', () => {
        expect(reportedWindowFocus({ ui: ui(false, false), inShell: false, phone: true })).toBeUndefined();
        expect(reportedWindowFocus({ ui: ui(false, false), inShell: true, phone: true })).toBeUndefined();
    });
});
