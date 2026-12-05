/**
 * The phone's stack (`nav.ts`): two roots, the session and Settings pushed over them, the layout
 * grid right above a session, and at most one sheet, always on top. These pin the moves between
 * them, which are the whole of "Back always goes back".
 */

import { describe, expect, it } from 'vitest';

import {
    LAYOUT_ENTRY,
    SESSION_ENTRY,
    SETTINGS_ENTRY,
    isPhoneRoot,
    navAtRoot,
    navBack,
    navFromPush,
    navInLayout,
    navInSession,
    navLightboxPane,
    navPicker,
    navScreen,
    navSheet,
    navTruncated,
    navWithLayout,
    navWithPicker,
    navWithSession,
    navWithSettings,
    navTextPane,
    navWithSheet,
    navWithText,
    navWithLightbox,
    navWithoutLayout,
    navWithoutPicker,
    navWithoutSheet,
    navWithoutText,
    navWithoutLightbox,
    chatThreadKey,
    navChatThread,
    navWithChatThread,
    navWithoutChatThreads,
    navViewerPane,
    navWithViewer,
    navWithoutViewer,
    pickerEntry,
    rootNav,
    sheetEntry,
    type PhoneNav
} from './nav';

const inbox = rootNav('inbox');
const session: PhoneNav = { root: 'inbox', stack: [SESSION_ENTRY] };

describe('roots', () => {
    it('are Inbox and Workspaces, with nothing over them', () => {
        expect(isPhoneRoot('inbox')).toBe(true);
        expect(isPhoneRoot('workspaces')).toBe(true);
        expect(isPhoneRoot('landing')).toBe(false);
        expect(navScreen(inbox)).toBe('inbox');
        expect(navInSession(inbox)).toBe(false);
        expect(navSheet(inbox)).toBeNull();
    });

    it('switch without a push, and a switch drops whatever was over the old one', () => {
        expect(navAtRoot(inbox, 'workspaces')).toEqual({ root: 'workspaces', stack: [] });
        expect(navAtRoot(session, 'workspaces')).toEqual({ root: 'workspaces', stack: [] });
        expect(navAtRoot(inbox)).toBe(inbox);
    });

    it('have nothing to go back to', () => {
        expect(navBack(inbox)).toBe(inbox);
    });
});

describe('the session', () => {
    it('is pushed over the root it was opened from', () => {
        const pushed = navWithSession(rootNav('workspaces'));
        expect(pushed).toEqual({ root: 'workspaces', stack: [SESSION_ENTRY] });
        expect(navScreen(pushed)).toBe('session');
        expect(navInSession(pushed)).toBe(true);
        expect(navBack(pushed)).toEqual(rootNav('workspaces'));
    });

    it('replaces a sheet that opened it, rather than stacking over the sheet', () => {
        const fromSearch = navWithSession(navWithSheet(inbox, 'jump'));
        expect(fromSearch.stack).toEqual([SESSION_ENTRY]);
    });

    it('is gone back to, not pushed again, from anything above it', () => {
        const above: PhoneNav = { root: 'inbox', stack: [SESSION_ENTRY, LAYOUT_ENTRY, sheetEntry('jump')] };
        expect(navWithSession(above).stack).toEqual([SESSION_ENTRY]);
        expect(navWithSession(session)).toBe(session);
    });

    it('opens from a push notification with the Inbox beneath it, wherever the phone was', () => {
        const pushed = navFromPush();
        expect(pushed).toEqual({ root: 'inbox', stack: [SESSION_ENTRY] });
        expect(navBack(pushed)).toEqual(rootNav('inbox'));
    });
});

describe('the layout grid', () => {
    it('sits right above the session, and Back (or Done) leaves it for one pane', () => {
        const grid = navWithLayout(session);
        expect(grid.stack).toEqual([SESSION_ENTRY, LAYOUT_ENTRY]);
        expect(navInLayout(grid)).toBe(true);
        expect(navScreen(grid)).toBe('session');
        expect(navBack(grid)).toEqual(session);
        expect(navWithoutLayout(grid)).toEqual(session);
    });

    it('replaces the switcher that asked for it', () => {
        const grid = navWithLayout(navWithSheet(session, 'switcher'));
        expect(grid.stack).toEqual([SESSION_ENTRY, LAYOUT_ENTRY]);
    });

    it('needs a session', () => {
        expect(navWithLayout(inbox)).toBe(inbox);
        expect(navWithoutLayout(session)).toBe(session);
    });
});

describe('the Text view (device round 3)', () => {
    const PANE = 'origin/p1';

    it('sits right above the session, naming its pane, and Back (or Done) returns to the terminal', () => {
        const text = navWithText(session, PANE);
        expect(text.stack).toEqual([SESSION_ENTRY, { kind: 'text', pane: PANE }]);
        expect(navTextPane(text)).toBe(PANE);
        expect(navScreen(text)).toBe('session');
        expect(navInSession(text)).toBe(true);
        expect(navInLayout(text)).toBe(false);
        expect(navBack(text)).toEqual(session);
        expect(navWithoutText(text)).toEqual(session);
        expect(navTextPane(session)).toBeNull();
    });

    it('takes the place of the pane’s actions sheet that opened it, so the two share one history entry', () => {
        const fromMenu = navWithText(navWithoutSheet(navWithSheet(session, 'menu')), PANE);
        expect(fromMenu.stack).toHaveLength(2);
        expect(navWithText(navWithSheet(session, 'menu'), PANE).stack).toEqual([SESSION_ENTRY, { kind: 'text', pane: PANE }]);
    });

    it('is opened again for another pane in place, and not twice for the same one', () => {
        const text = navWithText(session, PANE);
        expect(navWithText(text, PANE)).toBe(text);
        expect(navWithText(text, 'origin/p2').stack).toEqual([SESSION_ENTRY, { kind: 'text', pane: 'origin/p2' }]);
    });

    it('goes with the session, gives way to the grid, and is never part of a session opened afresh', () => {
        const text = navWithText(session, PANE);
        expect(navAtRoot(text)).toEqual(inbox);
        expect(navWithLayout(text).stack).toEqual([SESSION_ENTRY, LAYOUT_ENTRY]);
        expect(navWithSession(text)).toEqual(session);
        // A sheet over it (the switcher) closes back to it; its going takes the sheet too.
        const sheet = navWithSheet(text, 'switcher');
        expect(navWithoutSheet(sheet)).toEqual(text);
        expect(navWithoutText(sheet)).toEqual(session);
    });

    it('needs a session', () => {
        expect(navWithText(inbox, PANE)).toBe(inbox);
        expect(navWithoutText(session)).toBe(session);
    });
});

describe('sheets', () => {
    it('push one entry, and a second sheet takes the first one’s place', () => {
        const one = navWithSheet(session, 'switcher');
        expect(one.stack).toHaveLength(2);
        expect(navSheet(one)).toBe('switcher');
        expect(navScreen(one)).toBe('session');
        const two = navWithSheet(one, 'tab');
        expect(two.stack).toHaveLength(2);
        expect(navSheet(two)).toBe('tab');
        expect(navWithSheet(two, 'tab')).toBe(two);
    });

    it('close by popping their entry, and closing with none open changes nothing', () => {
        expect(navWithoutSheet(navWithSheet(session, 'menu'))).toEqual(session);
        expect(navWithoutSheet(session)).toBe(session);
    });
});

describe('a picker over a sheet (device round 3)', () => {
    const withNew = navWithSheet(session, 'new');

    it('is pushed over the sheet holding its chip, which stays open and drawn under it', () => {
        const picking = navWithPicker(withNew, 'host-chip');
        expect(picking.stack).toEqual([SESSION_ENTRY, sheetEntry('new'), pickerEntry('host-chip')]);
        expect(navPicker(picking)).toBe('host-chip');
        expect(navSheet(picking)).toBe('new');
        expect(navScreen(picking)).toBe('session');
        expect(navPicker(withNew)).toBeNull();
    });

    it('is the one level Back takes: the picker goes and the sheet stays', () => {
        const picking = navWithPicker(withNew, 'host-chip');
        expect(navBack(picking)).toEqual(withNew);
        expect(navTruncated(picking, 2)).toEqual(withNew);
    });

    it('takes another picker’s place rather than stacking a second, and is not pushed twice', () => {
        const picking = navWithPicker(withNew, 'host-chip');
        expect(navWithPicker(picking, 'repo-chip').stack).toEqual([SESSION_ENTRY, sheetEntry('new'), pickerEntry('repo-chip')]);
        expect(navWithPicker(picking, 'host-chip')).toBe(picking);
    });

    it('is closed only by the chip it belongs to', () => {
        const picking = navWithPicker(withNew, 'host-chip');
        expect(navWithoutPicker(picking, 'host-chip')).toEqual(withNew);
        expect(navWithoutPicker(picking, 'repo-chip')).toBe(picking);
        expect(navWithoutPicker(withNew, 'host-chip')).toBe(withNew);
    });

    it('goes with its sheet: closed, replaced, or given way to a screen', () => {
        const picking = navWithPicker(withNew, 'host-chip');
        expect(navWithoutSheet(picking)).toEqual(session);
        expect(navWithSheet(picking, 'search').stack).toEqual([SESSION_ENTRY, sheetEntry('search')]);
        expect(navWithSession(picking)).toEqual(session);
        expect(navWithSettings(picking).stack).toEqual([SESSION_ENTRY, SETTINGS_ENTRY]);
    });
});

describe('Settings', () => {
    it('is pushed over a root or over the session, replacing the sheet that asked for it', () => {
        expect(navWithSettings(rootNav('workspaces')).stack).toEqual([SETTINGS_ENTRY]);
        const fromMenu = navWithSettings(navWithSheet(session, 'menu'));
        expect(fromMenu.stack).toEqual([SESSION_ENTRY, SETTINGS_ENTRY]);
        expect(navScreen(fromMenu)).toBe('settings');
        // The session stays in the stack under it, mounted and streaming.
        expect(navInSession(fromMenu)).toBe(true);
        expect(navBack(fromMenu)).toEqual(session);
    });

    it('is not pushed twice', () => {
        const once = navWithSettings(inbox);
        expect(navWithSettings(navWithSheet(once, 'notifications'))).toEqual(once);
    });
});

describe('the history’s back gesture', () => {
    it('keeps the first levels the history landed on', () => {
        const deep: PhoneNav = { root: 'inbox', stack: [SESSION_ENTRY, LAYOUT_ENTRY, sheetEntry('menu')] };
        expect(navTruncated(deep, 2).stack).toEqual([SESSION_ENTRY, LAYOUT_ENTRY]);
        expect(navTruncated(deep, 0)).toEqual(inbox);
        expect(navTruncated(deep, 5)).toBe(deep);
    });
});

describe("Chat's image viewer (phase 2)", () => {
    const PANE = 'origin/p1';

    it('is a level over the session, naming the pane whose chat opened it, and Back closes it alone', () => {
        const box = navWithLightbox(session, PANE);
        expect(box.stack).toEqual([SESSION_ENTRY, { kind: 'lightbox', pane: PANE }]);
        expect(navLightboxPane(box)).toBe(PANE);
        expect(navScreen(box)).toBe('session');
        expect(navInSession(box)).toBe(true);
        expect(navBack(box)).toEqual(session);
        expect(navWithoutLightbox(box)).toEqual(session);
        expect(navLightboxPane(session)).toBeNull();
    });

    it('is not pushed twice, needs a session, and goes with the session', () => {
        const box = navWithLightbox(session, PANE);
        expect(navWithLightbox(box, PANE)).toBe(box);
        expect(navWithLightbox(inbox, PANE)).toBe(inbox);
        expect(navAtRoot(box)).toEqual(inbox);
        expect(navWithSession(box)).toEqual(session);
        expect(navTruncated(box, 1)).toEqual(session);
    });
});

describe("a subagent's chat (phase 2, T8)", () => {
    const PANE = 'origin/p1';
    const entry = (thread: string, item = `call-${thread}`) => ({ kind: 'chat-thread' as const, pane: PANE, thread, item });

    it('is a level over the session, Back takes it away, and it is the session underneath', () => {
        const thread = navWithChatThread(session, PANE, 'a1b2', 'call-a1b2');
        expect(thread.stack).toEqual([SESSION_ENTRY, entry('a1b2')]);
        expect(navChatThread(thread)).toEqual(entry('a1b2'));
        expect(navScreen(thread)).toBe('session');
        expect(navInSession(thread)).toBe(true);
        expect(navBack(thread)).toEqual(session);
        expect(navChatThread(session)).toBeNull();
    });

    it("a subagent's own subagent pushes another, and each Back takes one away", () => {
        const one = navWithChatThread(session, PANE, 'a1', 'call-a1');
        const two = navWithChatThread(one, PANE, 'b2', 'call-b2');
        expect(two.stack).toEqual([SESSION_ENTRY, entry('a1', 'call-a1'), entry('b2', 'call-b2')]);
        expect(navChatThread(two)?.thread).toBe('b2');
        expect(navBack(two)).toEqual(one);
        // Opening the one on top again is no new level.
        expect(navWithChatThread(two, PANE, 'b2', 'call-b2')).toBe(two);
        // Every one goes at once when the chat they belong to goes.
        expect(navWithoutChatThreads(two)).toEqual(session);
    });

    it('needs a session, lets an image viewer or a sheet over the chat go first, and goes with the session', () => {
        expect(navWithChatThread(inbox, PANE, 'a1', 'x')).toBe(inbox);
        const viewer = navWithLightbox(session, PANE);
        expect(navWithChatThread(viewer, PANE, 'a1', 'x').stack).toEqual([SESSION_ENTRY, { kind: 'chat-thread', pane: PANE, thread: 'a1', item: 'x' }]);
        const sheet = navWithSheet(session, 'menu');
        expect(navWithChatThread(sheet, PANE, 'a1', 'x').stack).toEqual([SESSION_ENTRY, { kind: 'chat-thread', pane: PANE, thread: 'a1', item: 'x' }]);
        const thread = navWithChatThread(session, PANE, 'a1', 'x');
        expect(navWithSession(thread)).toEqual(session);
        expect(navAtRoot(thread)).toEqual(inbox);
    });

    it("keys the thread's chat and its image viewer apart from the pane's", () => {
        expect(chatThreadKey(PANE, 'a1')).toBe('origin/p1#a1');
        const thread = navWithChatThread(session, PANE, 'a1', 'x');
        const viewer = navWithLightbox(thread, chatThreadKey(PANE, 'a1'));
        expect(navLightboxPane(viewer)).toBe('origin/p1#a1');
        // Back closes the picture and leaves the subagent's chat.
        expect(navBack(viewer)).toEqual(thread);
    });
});

describe("Chat's file viewer (phase 2, T6), over the pane's chat or a subagent's", () => {
    const PANE = 'origin/p1';
    const SUB = chatThreadKey(PANE, 'a1');

    it('is a level over the chat that opened it, and Back closes it alone', () => {
        const viewer = navWithViewer(session, PANE);
        expect(viewer.stack).toEqual([SESSION_ENTRY, { kind: 'viewer', pane: PANE }]);
        expect(navViewerPane(viewer)).toBe(PANE);
        expect(navScreen(viewer)).toBe('session');
        expect(navBack(viewer)).toEqual(session);
        expect(navWithoutViewer(viewer)).toEqual(session);
        expect(navWithViewer(viewer, PANE)).toBe(viewer);
        expect(navWithViewer(inbox, PANE)).toBe(inbox);
    });

    it("takes the image viewer's place from Image pane, so Back lands on the chat", () => {
        const picture = navWithLightbox(session, PANE);
        const viewer = navWithViewer(picture, PANE);
        expect(viewer.stack).toEqual([SESSION_ENTRY, { kind: 'viewer', pane: PANE }]);
        expect(navBack(viewer)).toEqual(session);
    });

    it("opened over a subagent's chat, Back returns to that subagent's chat", () => {
        const thread = navWithChatThread(session, PANE, 'a1', 'call-a1');
        const viewer = navWithViewer(thread, SUB);
        expect(viewer.stack).toEqual([SESSION_ENTRY, { kind: 'chat-thread', pane: PANE, thread: 'a1', item: 'call-a1' }, { kind: 'viewer', pane: SUB }]);
        expect(navViewerPane(viewer)).toBe(SUB);
        expect(navChatThread(viewer)?.thread).toBe('a1');
        expect(navBack(viewer)).toEqual(thread);
        // From the subagent's image viewer, Image pane replaces it and keeps the subagent under it.
        const picture = navWithLightbox(thread, SUB);
        expect(navWithViewer(picture, SUB)).toEqual(viewer);
        // The subagent's chat going takes its viewer with it.
        expect(navWithoutChatThreads(viewer)).toEqual(session);
    });

    it('lets go when a subagent chat is pushed, as the image viewer does, and goes with the session', () => {
        const viewer = navWithViewer(session, PANE);
        expect(navWithChatThread(viewer, PANE, 'a1', 'x').stack).toEqual([SESSION_ENTRY, { kind: 'chat-thread', pane: PANE, thread: 'a1', item: 'x' }]);
        expect(navWithSession(viewer)).toEqual(session);
        expect(navAtRoot(viewer)).toEqual(inbox);
        expect(navTruncated(viewer, 1)).toEqual(session);
    });
});
