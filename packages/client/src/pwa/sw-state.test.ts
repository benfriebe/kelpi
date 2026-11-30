import { describe, expect, it } from 'vitest';

import { parsePushPayload } from './push-payload';
import {
    BADGE_PUSH_KINDS,
    DEFAULT_PUSH_PREFS,
    FINISHED_PUSH_KIND,
    badgeAfterPush,
    badgeRecordBody,
    displayUnderPrefs,
    parseBadgeRecord,
    parsePushPrefs
} from './sw-state';

function push(kind: string, paneID: string | null = 'p1', host = 'origin'): ReturnType<typeof parsePushPayload> {
    return parsePushPayload(JSON.stringify({ v: 1, kind, title: 'api', body: 'Claude needs you', tag: paneID === null ? 'kelpi' : `kelpi-${paneID}`, host, workspaceID: 'w1', ...(paneID === null ? {} : { paneID }) }));
}

describe('the person’s notification choices, in the worker', () => {
    it('reads finished turns as off unless they were turned on, whatever is stored', () => {
        expect(DEFAULT_PUSH_PREFS.finished).toBe(false);
        for (const text of [null, '', 'nope', '[]', '{}', JSON.stringify({ finished: 'yes' })]) expect(parsePushPrefs(text)).toEqual({ finished: false });
        expect(parsePushPrefs(JSON.stringify({ finished: true }))).toEqual({ finished: true });
    });

    it('shows a finished turn quietly while finished turns are off, and never drops it', () => {
        const finished = push(FINISHED_PUSH_KIND);
        const quiet = displayUnderPrefs(finished, { finished: false });
        // Still a notification: same title, body, tag and tap target.
        expect(quiet.title).toBe(finished.title);
        expect(quiet.options.body).toBe(finished.options.body);
        expect(quiet.options.tag).toBe(finished.options.tag);
        expect(quiet.options.data).toEqual(finished.options.data);
        // …but no sound, no vibration, and no second alert when it replaces the pane's last one.
        expect(quiet.options.silent).toBe(true);
        expect(quiet.options.renotify).toBe(false);
    });

    it('alerts for a finished turn once finished turns are on', () => {
        const finished = push(FINISHED_PUSH_KIND);
        expect(displayUnderPrefs(finished, { finished: true })).toBe(finished);
    });

    it('never quiets a push that needs the person, a test, or one it cannot read', () => {
        for (const kind of ['agent-notification', 'agent-error', 'osc', 'test']) {
            const display = push(kind);
            expect(displayUnderPrefs(display, { finished: false })).toBe(display);
        }
        const unreadable = parsePushPayload('not json');
        expect(displayUnderPrefs(unreadable, { finished: false })).toBe(unreadable);
    });
});

describe('the badge, in the worker', () => {
    it('reads an empty record from anything unreadable, and round-trips its own', () => {
        for (const text of [null, '', 'nope', '{}', JSON.stringify({ keys: 'origin/p1' })]) expect(parseBadgeRecord(text)).toEqual({ keys: [] });
        expect(parseBadgeRecord(JSON.stringify({ keys: ['origin/p1', 7, '', 'phone:2/p9'] }))).toEqual({ keys: ['origin/p1', 'phone:2/p9'] });
        const record = { keys: ['origin/p1', 'configured:mac mini/p2'] };
        expect(parseBadgeRecord(badgeRecordBody(record))).toEqual(record);
    });

    it('counts a pane once, by host and pane, for every kind that leaves a pane needing the person', () => {
        expect([...BADGE_PUSH_KINDS].sort()).toEqual(['agent-error', 'agent-notification']);
        const first = badgeAfterPush({ keys: [] }, push('agent-notification', 'p1').options.data);
        expect(first).toEqual({ keys: ['origin/p1'] });
        // The same pane again (its Stop after its prompt): already counted.
        expect(badgeAfterPush(first ?? { keys: [] }, push('agent-waiting', 'p1').options.data)).toBeNull();
        // The same pane id on another host is another pane.
        expect(badgeAfterPush(first ?? { keys: [] }, push('agent-error', 'p1', 'phone:2').options.data)).toEqual({ keys: ['origin/p1', 'phone:2/p1'] });
    });

    it('counts nothing for a finished turn, a program’s own notification, a test, or a push that names no pane', () => {
        expect(badgeAfterPush({ keys: [] }, push('osc').options.data)).toBeNull();
        // A finished turn is not a summons: the Inbox's badge counts Needs you only.
        expect(badgeAfterPush({ keys: [] }, push('agent-waiting', 'p1').options.data)).toBeNull();
        expect(badgeAfterPush({ keys: [] }, push('test', null).options.data)).toBeNull();
        expect(badgeAfterPush({ keys: [] }, push('agent-notification', null).options.data)).toBeNull();
        expect(badgeAfterPush({ keys: [] }, parsePushPayload(null).options.data)).toBeNull();
    });
});
