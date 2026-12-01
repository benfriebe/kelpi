import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { StorageLike } from '../app/config';
import { PHONE_PLACE_KEY, PHONE_ROOT_KEY } from './place';
import { phoneVisiblePaneIDs, resolveShownPane, usePhoneView, type UsePhoneViewOptions } from './view';

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { readonly map: Map<string, string> } {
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

/** No history: these pin the stack and the storage; `nav-history.test.ts` pins the history. */
function view(options: Partial<UsePhoneViewOptions> & { readonly placeStorage: StorageLike | null }): UsePhoneViewOptions {
    return { enabled: true, focusedPaneID: 'a', paneOrder: ['a'], history: null, ...options };
}

const AT_ORIGIN = JSON.stringify({ host: 'origin', workspaceID: 'w1' });

describe('the shown pane', () => {
    it('is the focused pane while it is in the layout', () => {
        expect(resolveShownPane('b', ['a', 'b', 'c'])).toBe('b');
    });

    it('falls back to the first pane when nothing (or something gone) holds focus', () => {
        expect(resolveShownPane(null, ['a', 'b'])).toBe('a');
        expect(resolveShownPane('zzz', ['a', 'b'])).toBe('a');
    });

    it('is null for an empty workspace', () => {
        expect(resolveShownPane(null, [])).toBeNull();
        expect(resolveShownPane('a', [])).toBeNull();
    });
});

describe('the visible-pane report on a phone', () => {
    const layoutVisible = ['a', 'b', 'c'];

    it('names the one pane on screen in a session', () => {
        expect(phoneVisiblePaneIDs({ mode: 'pane', shownPaneID: 'b', layoutVisible, remoteSelected: false, inSession: true })).toEqual(['b']);
        expect(phoneVisiblePaneIDs({ mode: 'pane', shownPaneID: null, layoutVisible, remoteSelected: false, inSession: true })).toEqual([]);
    });

    it('is the layout’s own set while the session shows its grid', () => {
        expect(phoneVisiblePaneIDs({ mode: 'layout', shownPaneID: 'b', layoutVisible, remoteSelected: false, inSession: true })).toBe(layoutVisible);
    });

    it('is empty while a remote host’s workspace is on screen, whatever the mode', () => {
        expect(phoneVisiblePaneIDs({ mode: 'layout', shownPaneID: 'b', layoutVisible, remoteSelected: true, inSession: true })).toEqual([]);
        expect(phoneVisiblePaneIDs({ mode: 'pane', shownPaneID: 'b', layoutVisible, remoteSelected: true, inSession: true })).toEqual([]);
    });

    it('is empty on a root, whatever was last shown: a person reading their Inbox streams nothing', () => {
        expect(phoneVisiblePaneIDs({ mode: 'pane', shownPaneID: 'b', layoutVisible, remoteSelected: false, inSession: false })).toEqual([]);
        expect(phoneVisiblePaneIDs({ mode: 'layout', shownPaneID: 'b', layoutVisible, remoteSelected: false, inSession: false })).toEqual([]);
    });
});

describe('usePhoneView', () => {
    it('holds defaults and touches no storage on a desktop', () => {
        const storage = memoryStorage({ [PHONE_PLACE_KEY]: JSON.stringify({ host: 'phone:h1', workspaceID: 'w9' }), [PHONE_ROOT_KEY]: 'workspaces' });
        const getItem = vi.spyOn(storage, 'getItem');
        const setItem = vi.spyOn(storage, 'setItem');
        const removeItem = vi.spyOn(storage, 'removeItem');
        const { result } = renderHook(() => usePhoneView(view({ enabled: false, originWorkspaceID: 'w1', placeStorage: storage })));
        expect(result.current.mode).toBe('pane');
        expect(result.current.remote).toBeNull();
        expect(result.current.shownPaneID).toBe('a');
        expect(result.current.inSession).toBe(false);
        expect(getItem).not.toHaveBeenCalled();
        expect(setItem).not.toHaveBeenCalled();
        expect(removeItem).not.toHaveBeenCalled();
    });

    it('opens on the Inbox when nothing is remembered', () => {
        const { result } = renderHook(() => usePhoneView(view({ placeStorage: memoryStorage() })));
        expect(result.current.root).toBe('inbox');
        expect(result.current.screen).toBe('inbox');
        expect(result.current.inSession).toBe(false);
        expect(result.current.sheet).toBeNull();
    });

    it('opens on the root last chosen, and remembers a new choice', () => {
        const storage = memoryStorage({ [PHONE_ROOT_KEY]: 'workspaces' });
        const { result } = renderHook(() => usePhoneView(view({ placeStorage: storage })));
        expect(result.current.screen).toBe('workspaces');
        act(() => result.current.selectRoot('inbox'));
        expect(result.current.screen).toBe('inbox');
        expect(storage.map.get(PHONE_ROOT_KEY)).toBe('inbox');
    });

    it('reopens a session where the phone was, on the origin, with its root beneath it', () => {
        const storage = memoryStorage({ [PHONE_PLACE_KEY]: AT_ORIGIN, [PHONE_ROOT_KEY]: 'workspaces' });
        const { result } = renderHook(() => usePhoneView(view({ placeStorage: storage })));
        expect(result.current.screen).toBe('session');
        expect(result.current.inSession).toBe(true);
        // The origin's active workspace has one owner (the daemon); the place only says "the
        // origin", never "activate w1".
        expect(result.current.remote).toBeNull();
        act(() => result.current.back());
        expect(result.current.screen).toBe('workspaces');
    });

    it('reopens a session on a remote host, restored as a selection', () => {
        const storage = memoryStorage({ [PHONE_PLACE_KEY]: JSON.stringify({ host: 'phone:h1', workspaceID: 'w9' }) });
        const { result } = renderHook(() => usePhoneView(view({ placeStorage: storage })));
        expect(result.current.inSession).toBe(true);
        expect(result.current.remote).toEqual({ host: 'phone:h1', workspaceID: 'w9' });
    });

    it('remembers the place while a session is open, and forgets it on the way back to a root', () => {
        const storage = memoryStorage();
        const { result } = renderHook(() => usePhoneView(view({ originWorkspaceID: 'w1', placeStorage: storage })));
        expect(storage.map.has(PHONE_PLACE_KEY)).toBe(false);
        act(() => result.current.openSession());
        expect(JSON.parse(storage.map.get(PHONE_PLACE_KEY) ?? 'null')).toEqual({ host: 'origin', workspaceID: 'w1' });
        act(() => result.current.selectRemote({ host: 'phone:h1', workspaceID: 'w9' }));
        expect(JSON.parse(storage.map.get(PHONE_PLACE_KEY) ?? 'null')).toEqual({ host: 'phone:h1', workspaceID: 'w9' });
        act(() => result.current.back());
        expect(result.current.screen).toBe('inbox');
        expect(storage.map.has(PHONE_PLACE_KEY)).toBe(false);
    });

    it('lands a push notification on the session with the Inbox beneath, from wherever it was', () => {
        const { result } = renderHook(() => usePhoneView(view({ placeStorage: memoryStorage({ [PHONE_ROOT_KEY]: 'workspaces' }) })));
        act(() => result.current.openSettings());
        expect(result.current.screen).toBe('settings');
        act(() => result.current.openFromPush());
        expect(result.current.screen).toBe('session');
        act(() => result.current.back());
        expect(result.current.screen).toBe('inbox');
    });

    it('shows the layout grid over the session and Done (or Back) returns to one pane', () => {
        const { result } = renderHook(() => usePhoneView(view({ placeStorage: memoryStorage({ [PHONE_PLACE_KEY]: AT_ORIGIN }) })));
        act(() => result.current.openSheet('switcher'));
        expect(result.current.sheet).toBe('switcher');
        act(() => result.current.showLayout());
        expect(result.current.mode).toBe('layout');
        expect(result.current.sheet).toBeNull();
        act(() => result.current.hideLayout());
        expect(result.current.mode).toBe('pane');
        act(() => result.current.showLayout());
        act(() => result.current.back());
        expect(result.current.mode).toBe('pane');
        expect(result.current.screen).toBe('session');
    });

    it('shows a pane as text over the session until Done, Back or a fresh session, and never remembers it (device round 3)', () => {
        const storage = memoryStorage({ [PHONE_PLACE_KEY]: AT_ORIGIN });
        const { result, unmount } = renderHook(() => usePhoneView(view({ placeStorage: storage })));
        expect(result.current.textPane).toBeNull();
        act(() => result.current.openSheet('menu'));
        act(() => {
            result.current.closeSheet();
            result.current.openText('origin/a');
        });
        expect(result.current.textPane).toBe('origin/a');
        expect(result.current.screen).toBe('session');
        expect(result.current.mode).toBe('pane');
        expect(result.current.nav.stack).toHaveLength(2);
        act(() => result.current.closeText());
        expect(result.current.textPane).toBeNull();
        act(() => result.current.openText('origin/a'));
        act(() => result.current.back());
        expect(result.current.textPane).toBeNull();
        expect(result.current.screen).toBe('session');
        act(() => result.current.openText('origin/a'));
        act(() => result.current.openSession());
        expect(result.current.textPane).toBeNull();
        // Only the place is stored: a reopen is the terminal.
        act(() => result.current.openText('origin/a'));
        unmount();
        expect(renderHook(() => usePhoneView(view({ placeStorage: storage }))).result.current.textPane).toBeNull();
    });

    it('keeps the session mounted under Settings, and under a sheet', () => {
        const { result } = renderHook(() => usePhoneView(view({ placeStorage: memoryStorage({ [PHONE_PLACE_KEY]: AT_ORIGIN }) })));
        act(() => result.current.openSheet('menu'));
        act(() => result.current.openSettings());
        expect(result.current.screen).toBe('settings');
        expect(result.current.sheet).toBeNull();
        expect(result.current.inSession).toBe(true);
        act(() => result.current.back());
        expect(result.current.screen).toBe('session');
    });

    it('re-reads the place on the desktop-to-phone edge, and drops the remote selection on the way back', () => {
        const storage = memoryStorage({ [PHONE_PLACE_KEY]: JSON.stringify({ host: 'phone:h1', workspaceID: 'w9' }) });
        const { result, rerender } = renderHook(({ enabled }: { enabled: boolean }) => usePhoneView(view({ enabled, placeStorage: storage })), {
            initialProps: { enabled: false }
        });
        expect(result.current.remote).toBeNull();
        expect(result.current.inSession).toBe(false);
        rerender({ enabled: true });
        expect(result.current.remote).toEqual({ host: 'phone:h1', workspaceID: 'w9' });
        expect(result.current.inSession).toBe(true);
        rerender({ enabled: false });
        expect(result.current.remote).toBeNull();
    });

    it('follows the focused pane, and the first pane when focus is gone', () => {
        const { result, rerender } = renderHook(
            ({ focused, order }: { focused: string | null; order: readonly string[] }) => usePhoneView(view({ focusedPaneID: focused, paneOrder: order, placeStorage: null })),
            { initialProps: { focused: 'b' as string | null, order: ['a', 'b'] as readonly string[] } }
        );
        expect(result.current.shownPaneID).toBe('b');
        rerender({ focused: 'b', order: ['a'] });
        expect(result.current.shownPaneID).toBe('a');
        rerender({ focused: null, order: [] });
        expect(result.current.shownPaneID).toBeNull();
    });
});
