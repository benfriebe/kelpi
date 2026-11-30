/**
 * What the service worker remembers between pushes, and the two things it decides with it: how
 * a finished turn is shown, and what the Home Screen badge says while Kelpi is closed (the phone
 * rebuild's task B5; docs/phone-ui.md "Notifications" and "The app badge").
 *
 * Pure, like `push-payload.ts`, so vitest can run it (`sw.ts` runs in a global vitest cannot
 * mount). **The app must not import this file** (`vite.config.ts` refuses a `sw.js` that shares a
 * chunk with the app): the page's writers are `pwa/push-state.ts`, which restates the names below,
 * and `push-state.test.ts` holds the two spellings together.
 *
 * Both records live in cache storage, because a worker has no `localStorage` and the page can
 * write there too. Not under the shell cache's prefix, which `activate` clears.
 *
 * ## A finished turn, when the person asked for no finished-turn notifications
 *
 * A push says what it is about: `kind` is the daemon's notification kind (`WsNotificationKind`),
 * and a Stop hook, an agent ending its turn, is `agent-waiting`
 * (`daemon/src/handlers/app/events.ts` `NOTIFICATION_KIND`). A permission prompt, a question and an
 * error are `agent-notification` and `agent-error`. So the worker can tell a finished turn from a
 * needs-you push.
 *
 * It cannot DROP one. Every push has to end in a shown notification: Safari revokes the push
 * subscription of a web app after a few pushes that show none (WebKit's silent-push quota, three
 * per subscription), and Chrome shows its own "updated in the background" notice instead. So a
 * finished turn the person did not ask for is shown QUIETLY: `silent` (no sound, no vibration, no
 * heads-up banner where the platform honours it) and no `renotify` (replacing the pane's last
 * notification does not alert again). It still sits in the notification list. Taking it out of the
 * tray entirely is a host's job: it would have to skip `agent-waiting` for a subscription that
 * asked it to, which needs `push-subscribe` to carry the preference (docs/phone-ui.md says what
 * exactly). Not built: B5 does not change the daemon.
 *
 * One finished-turn push still alerts: Claude's own idle reminder (`idle_prompt`, about a turn the
 * Stop already ended) arrives as `agent-notification`, the same kind as a permission prompt, and the
 * payload does not carry the notification type that would tell them apart.
 *
 * ## The badge
 *
 * The page sets the badge to the count the Inbox shows while it is on screen, and writes down WHICH
 * panes it counted (`host/paneID`, the attention model's item keys). A push for a pane that is
 * not in that list, of a kind that leaves a pane waiting, adds it and sets the badge to the new
 * length; one already counted changes nothing. The payload carries no count, so this can only
 * count up: a pane answered at the Mac while the phone was in a pocket stays counted until Kelpi
 * is next on screen, which resets the badge from the hosts themselves. An exact badge would need
 * each push to carry its host's waiting panes (or their count).
 */

import type { PushDisplay, PushNotificationData } from './push-payload';

/** The cache both records live in. */
export const PUSH_STATE_CACHE = 'kelpi-push-state';
/** `{finished: boolean}`: the person's notification choices that the worker applies. */
export const PUSH_PREFS_PATH = '/__kelpi/push-prefs';
/** `{keys: string[]}`: the panes the badge counts. */
export const PUSH_BADGE_PATH = '/__kelpi/badge';

/** The kind a host gives an agent's Stop: its turn is over (`daemon/src/handlers/app/events.ts`). */
export const FINISHED_PUSH_KIND = 'agent-waiting';

/**
 * The kinds that leave a pane needing the person, which is what the Inbox's badge (and so the
 * icon's) counts: a prompt or question (`agent-notification`) and an error (`agent-error`). In step
 * with `phone/badge.ts` `badgeItems`, which counts the Inbox's Needs you: a finished turn
 * (`agent-waiting`, the Stop) is not a summons, so it is not counted here either. Not `osc` (a
 * program's own notification changes no status) and not `test`.
 *
 * One known overcount: Claude's idle reminder (`idle_prompt`) arrives as `agent-notification`
 * too, and the Inbox reads it as a finished turn. The payload does not carry the hook's
 * notification type, so the worker cannot tell them apart; the page corrects the count on its
 * next visit.
 */
export const BADGE_PUSH_KINDS: ReadonlySet<string> = new Set(['agent-notification', 'agent-error']);

export interface PushPrefs {
    /** Alert for a finished turn too. Off unless the person turned it on (DESIGN.md D5). */
    readonly finished: boolean;
}

export const DEFAULT_PUSH_PREFS: PushPrefs = { finished: false };

function record(text: string | null): Record<string, unknown> {
    try {
        const parsed: unknown = text === null ? null : JSON.parse(text);
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

/** The prefs record, or the defaults for a missing or unreadable one. Never throws. */
export function parsePushPrefs(text: string | null): PushPrefs {
    return { finished: record(text)['finished'] === true };
}

/** How a push is shown under the person's choices: a finished turn they did not ask for, quietly. */
export function displayUnderPrefs(display: PushDisplay, prefs: PushPrefs): PushDisplay {
    if (prefs.finished || display.options.data.kind !== FINISHED_PUSH_KIND) return display;
    return { title: display.title, options: { ...display.options, renotify: false, silent: true } };
}

export interface BadgeRecord {
    /** `host/paneID` of every pane the badge counts. */
    readonly keys: readonly string[];
}

/** The badge record, or an empty one. Never throws. */
export function parseBadgeRecord(text: string | null): BadgeRecord {
    const keys = record(text)['keys'];
    return { keys: Array.isArray(keys) ? keys.filter((key): key is string => typeof key === 'string' && key.length > 0) : [] };
}

export function badgeRecordBody(badge: BadgeRecord): string {
    return JSON.stringify({ keys: badge.keys });
}

/**
 * The badge after a push: one more pane when the push leaves a pane waiting that the badge does
 * not count yet, else null (nothing to write, nothing to set).
 */
export function badgeAfterPush(badge: BadgeRecord, data: PushNotificationData): BadgeRecord | null {
    if (!BADGE_PUSH_KINDS.has(data.kind) || data.host === null || data.paneID === null) return null;
    const key = `${data.host}/${data.paneID}`;
    if (badge.keys.includes(key)) return null;
    return { keys: [...badge.keys, key] };
}
