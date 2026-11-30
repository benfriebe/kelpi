# Phone UI

The client's phone shell: what is on each screen, how a person moves between them, the rules behind
the parts that are easy to get wrong, and where the next pieces go. Everything here is gated on
`chrome/form-factor.ts`; a desktop window never mounts any of it. The code is
`packages/client/src/phone/`, assembled by `PhoneShell.tsx`. The design it implements is the phone
UI rebuild's `DESIGN.md` (kelpi-docs, `mobile-ui-rebuild/`); this page says what is built.

## Screens

| Screen | What it shows | Code |
| --- | --- | --- |
| Inbox (root) | The first screen. Needs you: a card per waiting pane on every host, with the question its screen asks and, when `prompts.ts` can read it, its answers. Working: a row per running agent or command, with how long. "All clear" when nothing waits, "Can't reach …" with Retry all when no host answers | `inbox/PhoneInbox.tsx` |
| Workspaces (root) | Every host stacked: its reachability and workspace count, then its sidebar entries in the daemon's order, groups as cards that fold (the daemon's own fold), a row per workspace (avatar, name, branch, what it is doing). Its header button opens Settings | `workspaces/PhoneWorkspaces.tsx` |
| Bottom bar | On the roots only: Inbox (badged with everything waiting, in the needs-you amber) and Workspaces as one capsule, then Search, then New (the accent, trailing) | `PhoneBottomBar.tsx` |
| Session (pushed) | One pane: the 48 pt header (the pane's glyph and name in words, its status in words and colour, the view toggle, ⋯), the content, the dock, and the 52 pt toolbar (Back, the switcher pill, Next) | `PhoneShell.tsx`, `session/` |
| Layout grid | The session's workspace as its `PaneGrid`, from the switcher's Show layout, with Done to go back to one pane (DESIGN.md D2) | `PhoneShell.tsx`, `session/PhoneSessionHeader.tsx` |
| Settings (pushed) | Hosts (a dot and a status line per host, Retry where it applies, a tap for the host's sheet; Scan a Mac's code, Paste a link), Notifications (push on or off, "When an agent finishes", each host's registration, Send a test), a place kept for "Terminal on this phone" (B3), More (All settings, Appearance, About). See [Settings](#settings) | `settings/` |
| A host (sheet) | From a host's row in Settings: its status, address (Copy, without the token), kind, push state and Kelpi version; Remove (a second tap) for a host this phone added | `settings/PhoneHostDetailSheet.tsx` |
| About (sheet) | Kelpi on this phone (the origin's version) and each host's | `settings/PhoneAboutSheet.tsx` |
| Switcher (sheet) | From the session's pill. The path (host › group › workspace, branch); + Agent, + Terminal, + Tab, Services (with its count, on the origin), Show layout; this tab's panes; the other tabs with their panes; the other workspaces on this host; the other hosts; a field that opens Search. A tab heading's long press or ⋯ opens the tab's actions | `switcher/PhoneSwitcherSheet.tsx` |
| Pane actions (sheet) | ⋯ in the header: Rename, New terminal, New tab, Services (origin), Take size control (when another client owns the size), Settings, Close pane | `PhoneShell.tsx`, `PhoneMenuSheet.tsx` |
| Tab actions (sheet) | Rename tab, Duplicate tab, Move to workspace, Close tab (asks first when the tab holds agents, the desktop's close-tab gate). Every tab verb goes over the connection of the host on screen | `PhoneShell.tsx`, `PhoneMenuSheet.tsx`, `PhonePromptSheet.tsx` |
| Search (sheet) | Find a workspace or pane on any host by name. Today's Jump to…, until B4's Search replaces it | `PhoneJumpSheet.tsx` |
| New (sheet) | New workspace, or a pane of any kind (Terminal, Claude Code, Codex, Web, Scratch, Diff, a plugin's view) in the workspace the phone was last in. A stopgap until B4's New sheet | `PhoneNewSheet.tsx` |
| Add a Mac, Scan a Mac's code | The pairing flows, drawn with the kit: a pasted or scanned pairing link and an optional name; the camera over it | `PhoneHostSheet.tsx`, `PhoneQrScanSheet.tsx` |
| New workspace, Services, Rename | Today's sheets, unchanged, opened from New, the switcher and the pane's actions | `PhoneNewWorkspaceSheet.tsx`, `PhoneServicesSheet.tsx`, `PhonePromptSheet.tsx` |

A pane is named in words, never by a path (`parts.tsx` `phonePaneTitle`): the name a person gave
it, else the agent ("Claude"), else a file pane's file and a web pane's page title, else a
terminal's title unless that title is only where the shell is (a path, `~`, `user@host:path`), in
which case it is "Terminal".

## Navigation

The phone has one road (`nav.ts`): two roots, a stack of screens pushed over the root, and at most
one sheet, always on top.

- **Roots.** Inbox and Workspaces, chosen on the bottom bar. Switching roots is not a push and
  leaves nothing in the history. The root is remembered (`kelpi.phone.root`).
- **Session.** Pushed over the root it was opened from (a card, a row, Search, New, a push
  notification). Opening a pane from anything above a session goes back to that session rather
  than stacking a second one, and Next moves the session to another pane in place.
- **Layout grid.** An entry of its own right above the session, so Back leaves the grid for one
  pane, not the session.
- **Settings.** Pushed over a root or over the session; the session stays mounted under it. Its
  two sheets (a host, About) are entries in the same stack (`settings-host`, `settings-about`), so
  Back closes them; Settings draws them itself and the shell only names the one open.
- **Sheets.** One at a time. A sheet opened from a sheet takes its place (the pane's actions to
  Rename, the switcher to a tab's actions), and a sheet that opens a screen gives its place to
  that screen.

### History

Every level owns one browser history entry (`nav-history.ts`), so Android's back and the iOS edge
swipe go back exactly one step, and the app closes only from a root. The history is kept exactly
as deep as the stack: an entry is pushed per new level, marked with its depth in `history.state`
(`kelpi.phone.nav`); a level closed from the UI takes the history back with `go()`, whose popstate
is recognised as the phone's own; a popstate the phone did not cause cuts the stack to the depth it
landed on. Only the depth is written into an entry, so a level replaced at the same depth costs the
history nothing, and an entry deeper than the stack (a reload, a desktop browser's Forward) is
walked back over.

There is deliberately no custom edge swipe: on a phone the screen's edge is the system's back
gesture, and a gesture that races the OS for it loses.

### Where the phone opens

- **Nothing remembered:** the Inbox.
- **A session was open** (`kelpi.phone.last-place`, `{host, workspaceID}`): that session, with the
  remembered root beneath it, so Back goes to the list rather than out of the app. Going back to a
  root forgets the place, because a root is a place too.
- **A push notification:** the pane's session with the Inbox beneath it.
- The place decides the screen, never the daemon: for the origin it only says "the origin", and
  the session shows whatever the daemon's active workspace is then, without activating anything
  (`place.ts` has both rules).

### The shown pane, and nothing streaming on a root

A session shows the daemon's focused pane (`view.ts` says why: one rule, one owner), so the
switcher's pane rows, the pill's swipe and Next all move focus. The visible-pane report
(`phoneVisiblePaneIDs`) names that one pane, the grid's set in the layout, and nothing at all on a
root, so a person reading the Inbox streams nothing from anybody.

The shown pane's body is mounted once and moved between one pane and the grid (B8, issue #120):
`PhoneShell.tsx`'s slot is a DOM node the body is portalled into, so Show layout and Done move a
node and rebuild no terminal. A sheet, Settings or a non-terminal view over the session leave it
where it is.

## The kit

`kit/` is what every phone screen and sheet is built from, at the sizes DESIGN.md §5 sets:

| Part | What it is |
| --- | --- |
| `Sheet` | A bottom sheet with a grabber, `fit`, `medium` and `large` detents, drag down to dismiss (or a flick), drag up to grow, and a Close control. Modal presence, focus trap and Escape as every phone sheet |
| `Card` | A rounded surface (radius 18 to 20); `needsYou` outlines it in amber; `group` holds rows |
| `Row` | A 58 pt list row, tappable end to end, with an optional long press (and right-click) |
| `SectionLabel` | 13/700 uppercase, with a count; `needsYou` in amber |
| `StatusGlyph`, `StatusDot`, `statusWords`, `paneStatusKind` | One kind per thing a pane can be doing (permission, question, error, finished, working, idle), each with a glyph, a colour and a word (`kit/status.tsx`). The kind of a wait is read off the screen: a numbered menu is a permission, a `[y/N]` a question, an agent whose screen asks nothing has finished its turn |
| `Avatar` | A workspace's colour and icon or letter, rounded or round |
| `Chip` | A 38 pt pill, an action or a filter |
| `IconButton` | An icon with a label, never under 44 pt |

## Attention

`attention.ts` derives what needs the person from every host at once (`fleet.ts` reads every host's
store as one value):

- a pane is **waiting** when its status is `waitingForInput`, its workspace is not muted, and its
  host is connected (a disconnected host's mirror is the last thing it said);
- a pane is **running** when its status is `running`.

The Inbox, its badge on the bottom bar, the session's Next and the switcher's rows all read that
one derivation. Next counts what waits elsewhere (the pane on screen is left out) and walks the
waiting panes oldest wait first, from wherever the shown pane sits in that order, so a run of Nexts
visits every one; with nothing else waiting it says Inbox and goes there.

How long something has waited is measured by the phone (the daemon keeps no "waiting since"), from
the moment this page first saw it. One shared ticker (`useWaitClock`) moves those labels every 30 s
while any is on screen and the page is visible.

## Quick replies

A waiting agent's question lives only on its screen, so the phone reads it with `pane-capture`.
"Waiting" is also an agent that simply finished its turn, so most screens read are the agent's last
reply, full of numbered lists, bullets and quoted input. `prompts.ts` therefore offers buttons only
for an unmistakable live prompt:

- a **numbered menu** (Claude Code's and Codex's approval prompts): consecutive `1.` … `n.` lines,
  at most nine, with exactly one marked selected by `❯` or `›`, a question with a `?` above it, and
  nothing below it but blank lines, the box's bottom edge and key hints. A choice is answered with
  its hotkey: the letter in a trailing `(y)` when every choice prints a different one, else its
  number;
- a **`[y/N]` question** as the last line: `y` or `n`, then Enter.

Anything else shows the last lines of the screen with Open only. The question shown runs up to the
box's top edge, so a card asking "Do you want to proceed?" also shows the command that would
proceed. A card too small for the whole menu (the Inbox's) shows its first and last answers, never
the far-reaching ones between ("Yes, and don't ask again"). The session's dock shows them all.

An answer is a KEYPRESS (`pane-send-key` with one printable character, not `pane-send`, which would
wrap it in a bracketed-paste envelope) sent with the revision the capture read (`if_revision`,
#390). If any byte has reached the screen since, the daemon refuses it with `SCREEN_CHANGED`, the
phone reads the screen again and says the prompt changed. A host that reports no revision gets
Open only, and a send that gets no answer at all (a timeout, a dropped link) is never offered again
from the card, because the key may have been typed. Each prompt is read once per wait
(`prompt-capture.ts`) and shared by every surface that shows it; the buttons stand down while an
answer is on its way and while the prompt is being read again.

## Notifications

A phone gets the daemon's notifications by Web Push, so they arrive with Kelpi closed, in the
background or with the phone locked (agent-lifecycle.md §7.8 has the daemon half). Settings'
Notifications section (`settings/PhoneNotificationsSection.tsx`) turns push on and off, holds the
"When an agent finishes" choice, lists each host with its state, and sends a test from each.

- **Where it works.** Any browser with a service worker and `PushManager` on a secure origin
  (`https://`, which `kelpid url --tailnet` gives, or loopback). On an iPhone or iPad only from
  the Home Screen app (iOS 16.4+): Safari in a tab has no push, so the sheet says to add Kelpi to
  the Home Screen first rather than offering a button. Never in the Electron shell
  (`pwa/push.ts` `pushAvailability`).
- **Permission is asked from Settings' switch and nowhere else.** The desktop client asks on
  the first tap in the window; a phone does not, because an unexplained prompt is how push gets
  refused. Safari only shows the prompt inside the tap, so the switch calls `enable` straight
  from its click, and `enable` asks before it awaits anything.
- **One subscription for every host.** A push subscription is bound to one VAPID key, so the
  phone mints the key pair itself (WebCrypto, kept in `localStorage` as `kelpi.push.vapid`),
  subscribes once, and hands the subscription and the pair to every host with `push-subscribe`
  on every connect (`push-hosts.ts`). Each push carries the phone's own key for its host
  (`origin`, `configured:<name>`, `phone:<id>`), which is how a tap knows where to go.
- **Pushed only while the phone is not looking.** The phone tells every host whether its page is
  on screen (`push-presence`); while it is, hosts push it nothing, and the app's own surfaces
  (the Inbox and its badge, Next, the origin's toasts) show what waits. The remote hosts' runtimes also report
  the page hidden now, so a host stops treating a pocketed phone as watching the pane it last
  showed.
- **A tap opens the pane.** The service worker writes the target down in cache storage
  (`kelpi-push-open`, taken by the shell on load and on coming back on screen, for at most a
  minute), then focuses an open window and posts the target to it, or opens a fresh one on
  `#kelpi-open=<host>/<workspace>/<pane>`, which the shell reads once and takes off the address.
  The written-down copy is for iOS: a Home Screen app launched by the tap is already a window
  before it has loaded, so the message reaches a page with nobody listening and no fresh window
  is opened. The shell waits for that host to be dialled and its workspace to arrive, then lands
  on that pane's session with the Inbox beneath it (`nav.ts` `navFromPush`), so Back goes to
  whatever else waits rather than to wherever the phone was put down.
- **Every push alerts, except a finished turn by default.** A newer notification for a pane
  replaces the one in the tray (`renotify`), and still buzzes: the second stop of an agent the
  person answered at the desk is news. A finished turn (the push's `kind` is `agent-waiting`, an
  agent's Stop) alerts only when "When an agent finishes" is on (DESIGN.md D5, off by default);
  otherwise the worker shows it quietly, `silent` and without `renotify` (`pwa/sw-state.ts`).
- **Quietly, not never.** The worker cannot drop a push: Safari takes the subscription away
  from a web app after about three pushes that show nothing (WebKit's silent-push quota), and
  Chrome shows its own "updated in the background" notice instead. So a finished turn still
  lands in the notification list. Whether an iPhone honours `silent` is not verified on a
  device (WebKit bug 254562 asks for it to be passed through); Chrome on Android does. Taking
  finished turns out of the tray entirely needs the host to skip them: `push-subscribe`
  carrying the phone's choice (say `finished: false`, re-sent on every connect as registration
  already is), stored on the `PushRegistration`, and `PushService.deliver` skipping
  `agent-waiting` for a registration that said no. A delay ("after 3 minutes unread", the
  prototype's words) is the host's too: a worker cannot schedule anything. Neither is built;
  the daemon is unchanged.
- **One finished-turn push still alerts:** Claude's idle reminder (`idle_prompt`, about a turn
  the Stop already ended) arrives as `agent-notification`, the kind a permission prompt has. The
  payload would need the hook's notification type to tell them apart.
- **The choice lives on the phone** (`kelpi.push.finished` in `localStorage`), mirrored into
  cache storage (`kelpi-push-state`, `/__kelpi/push-prefs`) for the worker, which has no
  `localStorage`: on every change, and whenever Settings opens.
- **Seen is cleared.** The pane on screen closes its notifications in the tray, as visiting a pane
  clears an in-page one (§7.5).
- **Turning off** is off here at once (a phone put away while the hosts answer stays off), then
  takes the phone off every connected host and drops the browser subscription; a host that was
  offline gets a 410 on its next push and forgets it. Removing a host takes the phone off that
  host; when it cannot say so (asleep, unreachable, too old), the phone moves to a fresh
  subscription instead, registers it with the hosts it keeps, and leaves the removed one pushing
  to an endpoint that answers 410.
- **Presence repeats** every 20 s while the page is visible. A busy phone can say nothing on the
  text channel for longer than the daemon's 45 s silence rule (its heartbeat is skipped while the
  daemon keeps sending, and terminal input is binary), and would be pushed while in use.
- **Known gap.** A browser that rotates the subscription on its own (`pushsubscriptionchange`)
  gets nothing until Kelpi is next opened, which registers the new one: the worker has no
  credentials to tell the hosts itself.

## The app badge

The number on Kelpi's Home Screen icon is the Inbox's count (`badge.ts` `badgeItems`, the very
list the bottom bar's Inbox badge counts), set with `navigator.setAppBadge` and cleared at zero.
The Badging API exists in an installed web app on iOS and iPadOS 16.4+ (it shows once
notifications are allowed); Android has none, its launcher dots the icon for unread
notifications instead. Everything is feature-checked: without the API nothing runs at all.

- **While Kelpi is on screen** the page sets it on every change of the attention model
  (`usePhoneAppBadge`, mounted once by the shell).
- **While it is not**, the service worker counts: a push of a kind that leaves a pane waiting
  (`agent-waiting`, `agent-notification`, `agent-error`), for a pane not counted yet, adds one
  (`pwa/sw-state.ts` `badgeAfterPush`). The payload carries no count, so the worker can only
  count up: a pane answered at the Mac meanwhile stays counted until Kelpi is next on screen.
  An exact badge would need each push to carry its host's waiting panes.
- **They agree through one record** in cache storage (`kelpi-push-state`, `/__kelpi/badge`): the
  panes counted, as `host/paneID`. The page writes what it set the badge from; the worker adds
  to it; the page, back on screen, reads it again and replaces each live host's part with what
  that host says now. A host still dialling or asleep keeps its part, because a host that is
  not connected says nothing about what waits there, and that is not "nothing waits"
  (`mergeBadgeKeys`).

## Settings

`settings/PhoneSettings.tsx`, pushed from the Workspaces header and from a pane's ⋯ (DESIGN.md
§3.8, prototype `Settings.dc.html`).

- **Hosts.** A row per host: a green dot when it answers, a hollow ring when it does not, and
  a status line (`settings/host-status.ts`): "6 workspaces · 3 waiting", "reconnecting…" for a
  drop under a minute old, "offline since 14:02", "never connected", "refused this phone: pair
  it again", "different Kelpi version: update both". The daemon keeps no last-seen time, so the
  phone keeps its own (`kelpi.phone.host-seen`): the shell notes every connected host on each
  change of the fleet, a host at the moment it drops, and the connected ones as the page goes
  out of sight. Every note is read, changed and written back, so a reload or a second tab adds
  to the record rather than writing an older copy over it. Retry shows for a host that is
  neither connected nor being dialled this moment. A tap opens the host's sheet; Remove lives
  there, for a host this phone added, behind a second tap. Then Scan a Mac's code (the Add a
  Mac sheet straight onto the camera), Paste a link, and the tailnet line.
- **Notifications.** See [Notifications](#notifications). On an iPhone in Safari, or on a page
  that is not secure, the section says what to do instead of offering a switch.
- **Terminal on this phone.** Reserved for task B3 (`settings/PhoneTerminalSection.tsx`, which
  draws nothing yet): the phone's own text size and the key bar's Auto, Always or Never.
- **More.** All settings is the desktop Settings as the phone sheet; Appearance is the same
  sheet opened at its Appearance tab (`PhoneShellActions.openSettings('appearance')`), since
  the phone follows the Mac's theme; About lists this app's version (the origin's: the app is
  the bundle the origin serves) and each host's.
- **Not here:** keep a host awake while an agent waits (the prototype's switch). The daemon
  holds no power assertion to keep.

## New agent panes

There is no daemon verb that starts an agent, so a new Claude or Codex pane is a terminal with the
agent's command typed into it. It waits first: a new pane's PTY is spawned only when a client
attaches at its real size (`pty/spawn-gate.ts`), and both `pane-send` and `pane-capture` force that
spawn. The phone
gives itself time to attach the pane (it is the focused pane, so it is the one on screen), then
waits for the shell's first output, then types (`new-pane.ts`). The switcher's + Agent and the New
sheet both go this way.

## The keyboard

The dock, the toolbar and the home indicator's inset sit below the session's content box. A
software keyboard reaches the page in one of two ways:

- **as an inset** (iOS, Chrome's default): the keyboard rises over an unchanged window and covers
  the toolbar and the dock first. `PhoneKeyBar` pads the content box only by the part of the
  keyboard above them (`belowPx`, measured by the shell), so the key bar sits on the keyboard and
  nothing steps aside mid-animation;
- **as a shorter window** (`interactive-widget=resizes-content`, Chrome on Android): the browser is
  resizing the layout anyway, so the shell takes the toolbar away for as long as the window is
  short (`keyboard.ts`), unless a sheet is open. The dock is told (`keyboardUp`) and today steps
  aside too; B2's composer is what will want to stay.

## The dock

The row between the content and the toolbar that changes with state (`session/PhoneDock.tsx`).
Today it carries the waiting pane's answers (the reply chips), each a keypress guarded by the
screen revision its prompt was read at. For an agent pane it is HELD even with nothing to answer:
answers appearing in a row that was not there would shrink the terminal under the prompt, and a
phone that owns the pane's size would resize its PTY, the agent would redraw, and the first tap on
an answer would be refused as `SCREEN_CHANGED`. A shell rarely waits, so it gets the row only when
it has something to answer.

## Theming

Colours are tokens and mixes of the chrome tokens (`style.ts`), so the shell follows the light and
dark presets. The few things that need a different rule per bucket (the accent fill and the text
on it, raised cards, shadows, the scrim, the needs-you amber) are CSS variables the shell writes on
its root (`phoneThemeVars`).

"Needs you" has its own token (DESIGN.md D4): `--kelpi-phone-needs-you`, amber by default and a
deeper amber on a light page, read through `phoneStyle.needsYou` and its mixes. A preset (or a
theme file) that sets `--kelpi-needs-you` overrides it in both buckets. Waiting states use it, so
they no longer share the accent's blue, which stays for actions. Workspace avatar letters pick dark
or white text by the swatch's luminance.

## Extension points

The shell is the one assembly; the screens' insides are their own files, so the next tasks rarely
touch `PhoneShell.tsx`:

| For | Where | What it gets |
| --- | --- | --- |
| B1, the roots | `inbox/PhoneInbox.tsx`, `workspaces/PhoneWorkspaces.tsx` | `fleet` (every host read as one value), `attention`, `bucket`, and callbacks: `onOpenItem(item)`, `onRetryHost(hostKey)`; `onOpenWorkspace(hostKey, workspaceID)`, `onSettings()`, `onNewWorkspace(hostKey)`. Both draw inside `PhoneRootScreen` (the title, the safe area, the bar's clearance) |
| B2, the dock | `session/PhoneDock.tsx` | `pane`, `hostKey`, `runtime` (the pane's host), `status` (its kit kind), `waitingKey`, `prompt` (read once per wait by the shell and shared with the header), `keyboardUp`, `viewMode` |
| B2, the views | `session/session-view.ts`, `session/PhoneSessionAltView.tsx` | `sessionViewModes(pane)` decides what the header's toggle offers (Terminal only today); `usePhoneSessionView` holds the choice per pane kind; the alt view is drawn OVER the content box with the terminal kept mounted and attached under it (`visibility: hidden`), and gets `mode`, `pane`, `runtime`, `hostKey`, `workspaceID` |
| B4, Search and New | `openSearch` and `openNew` in `PhoneShell.tsx` | One callback each, used by the bottom bar, the switcher's field and anything else that offers them. Today they open `PhoneJumpSheet` and `PhoneNewSheet` |
| Settings | `settings/PhoneSettings.tsx` | `fleet`, `attention`, `backLabel`, `onBack`, the host verbs (`onRetryHost`, `onRemoveHost`, `onScanHost`, `onPasteHost`), `hostURLs`, `push` (the device state, each host's registration, `onEnable`, `onDisable`, `onTest`), `sheet` with `onOpenSheet` and `onCloseSheet` for its own two sheets, `onAllSettings`, `onAppearance` |
| B3, the terminal's settings | `settings/PhoneTerminalSection.tsx` | Mounted between Notifications and More, drawing nothing until B3 fills it |
| Everyone | `kit/`, `nav.ts`, `view.ts` | The kit above; the stack's moves (`navWithSheet`, `navWithSession`, …) and `PhoneView`'s verbs (`openSheet`, `closeSheet`, `openSession`, `openSettings`, `showLayout`, `back`, `selectRoot`) |

## Testing

- jsdom: `App.phone-shell.test.tsx` drives the shell through `phone/testing.ts`'s fake phone window
  and the window's real (jsdom) history; the units (`nav.test.ts`, `nav-history.test.ts`,
  `view.test.ts`, `place.test.ts` and the rest) are beside their files. Settings' are in
  `settings/` (the screen with fake hosts and a fake push device, the host states, the
  finished-turn choice); the badge's in `badge.test.ts` (a fake navigator, document and record);
  the worker's decisions in `pwa/sw-state.test.ts`, with `pwa/push-state.test.ts` holding the
  page's and the worker's spellings together and `pwa/sw.test.ts` pinning the push handler's
  order (shown first, counted after).
- Real browser: the UI audit's phone lane (`phone-shell`, `phone-view-toggle`, `phone-landing`,
  `phone-keyboard-inset`, `phone-key-bar*`) and the phone halves of the plugin scenarios.
  `phoneShowLayout` (in `audit.mjs`) reaches the grid the way a person does, and `phoneToRoot` and
  `phoneRevealWorkspace` in `scripts/ui-audit/lib/workbench.mjs` take a scenario back to a root and
  bring a workspace's row on screen.
- By hand: `node scripts/dev-hmr.mjs --state /tmp/kelpi-hmr` and open the printed URL with
  `&form=phone`. Use a short state path: the daemon's Unix socket lives under it, and macOS caps
  socket paths at 104 bytes.
