# Phone UI

The client's phone shell: what is on each screen, how a person moves between them, the rules behind
the parts that are easy to get wrong, and where the next pieces go. Everything here is gated on
`chrome/form-factor.ts`; a desktop window never mounts any of it. The code is
`packages/client/src/phone/`, assembled by `PhoneShell.tsx`. The design it implements is the phone
UI rebuild's `DESIGN.md` (kelpi-docs, `mobile-ui-rebuild/`); this page says what is built.

## Screens

| Screen | What it shows | Code |
| --- | --- | --- |
| Inbox (root) | The first screen ([below](#the-inbox)). Host chips when there is more than one host. Needs you: a card per permission, question or error on every host, longest wait first, answered on the card where it can be. Finished: an agent's last message and "Reply to Claude"; swipe left marks it seen, with Undo. Working: a row per running agent or command, with its task and how long. "All clear" (and, with nothing going on, the recently active workspaces) when nothing needs the person; "Can't reach …" with Retry all when no host in view answers | `inbox/` |
| Workspaces (root) | Every host stacked ([below](#workspaces)): its dot and workspace count, or "offline since 14:02" with Retry and its rows dimmed as they were. Its sidebar entries in the daemon's order: groups as blocks that fold on the phone, with what their workspaces are doing summed; a row per workspace (avatar, name, branch · size · agent, a status word or, idle, how long ago). A long press opens its actions. Its header button opens Settings | `workspaces/` |
| Bottom bar | On the roots only: Inbox (badged with everything waiting, in the needs-you amber) and Workspaces as one capsule, then Search, then New (the accent, trailing) | `PhoneBottomBar.tsx` |
| Session (pushed) | One pane: the 48 pt header (the pane's glyph and name in words, its status in words and colour, the view toggle, ⋯), the content, the dock, and the 52 pt toolbar (Back, the switcher pill, Next) | `PhoneShell.tsx`, `session/` |
| Layout grid | The session's workspace as its `PaneGrid`, from the switcher's Show layout, with Done to go back to one pane (DESIGN.md D2) | `PhoneShell.tsx`, `session/PhoneSessionHeader.tsx` |
| Settings (pushed) | Hosts (reachability, Retry, Remove with a second tap, Scan a Mac's code, Paste a link), Notifications, All settings (the desktop Settings as the phone sheet) | `settings/PhoneSettings.tsx` |
| Switcher (sheet) | From the session's pill. The path (host › group › workspace, branch); + Agent, + Terminal, + Tab, Services (with its count, on the origin), Show layout; this tab's panes; the other tabs with their panes; the other workspaces on this host; the other hosts; a field that opens Search. A tab heading's long press or ⋯ opens the tab's actions | `switcher/PhoneSwitcherSheet.tsx` |
| Pane actions (sheet) | ⋯ in the header: Rename, New terminal, New tab, Services (origin), Take size control (when another client owns the size), Settings, Close pane | `PhoneShell.tsx`, `PhoneMenuSheet.tsx` |
| Tab actions (sheet) | Rename tab, Duplicate tab, Move to workspace, Close tab (asks first when the tab holds agents, the desktop's close-tab gate). Every tab verb goes over the connection of the host on screen | `PhoneShell.tsx`, `PhoneMenuSheet.tsx`, `PhonePromptSheet.tsx` |
| Search (sheet) | Find a workspace or pane on any host by name. Today's Jump to…, until B4's Search replaces it | `PhoneJumpSheet.tsx` |
| New (sheet) | New workspace, or a pane of any kind (Terminal, Claude Code, Codex, Web, Scratch, Diff, a plugin's view) in the workspace the phone was last in. A stopgap until B4's New sheet | `PhoneNewSheet.tsx` |
| Add host, Notifications, New workspace, Services, Rename | Today's sheets, unchanged, opened from Settings, New, the switcher and the pane's actions | `PhoneHostSheet.tsx`, `PhoneQrScanSheet.tsx`, `PhoneNotificationsSheet.tsx`, `PhoneNewWorkspaceSheet.tsx`, `PhoneServicesSheet.tsx`, `PhonePromptSheet.tsx` |

A pane is named in words, never by a path (`naming.ts`, over `parts.tsx` `phonePaneTitle`):

- **name**: the name a person gave it, else the agent ("Claude"), else a file pane's file and a web
  pane's page title, else a terminal's title unless that title is only where the shell is (a path,
  `~`, `user@host:path`), in which case it is "Terminal";
- **task**: for an agent, the title it set on its terminal with the spinner and status marks taken
  off ("✳ Fix the flaky tests" is "Fix the flaky tests"), and nothing when that title is only the
  agent's name, a shell or a path (`phonePaneName`, `phonePaneLine` for "Claude · Fix the flaky
  tests");
- **context**: the workspace, the branch, then the host when there is more than one
  (`phonePaneContext`).

The switcher and the session header already show the name, which is the prototype's choice; a
surface that wants the task adopts `phonePaneLine` or `phonePaneName(…).task`.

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
- **Settings.** Pushed over a root or over the session; the session stays mounted under it.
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

### The kind of a wait

The daemon says only `waitingForInput`, so the phone tells the kinds apart (`classifyWait`) from two
readings: the agent's last hook event and the pane's screen. An error or a Stop in this turn
decides outright: a Stop ends the turn, so a menu read earlier in the same wait (answered at the
desk) is over, and that reading is read again. Otherwise the screen is what is true now, so a live
prompt on it decides, and the event decides when the screen has nothing to say:

| Kind | When |
| --- | --- |
| error | the agent's last event was an API error (`kelpi event error`) |
| permission | Claude's `permission_prompt` notification (or a `permission-request` the provider abstained from), or a numbered menu that is an approval: it opens on a Yes and ends on a No |
| question | a `[y/N]`, any other numbered menu, an elicitation, a typeless notification (Codex's approvals) whose screen has no menu the phone can read, a shell waiting, and a screen that could not be read at all (Needs you with Open is the safe failure) |
| finished | the agent ended its turn: a stop event, or an agent waiting with no live prompt on its screen |

**Needs you** is permission, question and error; **Finished** is its own list. A wait whose screen
is still being read and whose event says nothing is `pending`: it is held back from both lists
(the Inbox says "Checking…" rather than "All clear") so a card never appears in one section and
moves to another a moment later. The model also carries each workspace's busiest kind
(`kindByWorkspace`) for the Workspaces rows. `usePhoneAttention` keeps one value while nothing a
reader draws has changed (`attentionDigest`), and asks for the screen of every wait once.

**The agents' events** (`agent-signals.ts`). The daemon publishes every agent hook line as an
`agent.event` on the plugin event bus (#387), and that rides the `plugin-event` frame every window
session already receives, so the phone listens to its own connection and keeps the newest event per
pane: the Stop's `lastAssistantMessage`, a notification's type, title and body, an error's message,
the tool a permission is for. No daemon or protocol change. Claude's `idle_prompt` reminder never
replaces the Stop it reminds about (that Stop carries the reply), and where no Stop was heard in
the turn (it was lost, and the daemon took the reminder as the turn's end) it is kept as one. The
notification types that change no status are kept out.
An event is trusted only in the turn it was heard in (it carries the pane's `agentStartedAt`) and
while its host's link stays up: a host that says hello again starts afresh.

**The gap.** Events are live. One sent before this page connected is gone, and the daemon keeps no
history of them, so a turn that ended before the phone looked has no `lastAssistantMessage` on the
phone: its kind is read off the screen and its Finished card shows the screen's last lines instead.
Closing it needs the daemon to keep the last event per pane (or the Chat view's transcript read,
D3).

### Counts, order and how long

The badge on the bottom bar counts **Needs you** only: a finished turn is not a summons. Next and
the switcher's rows still count every wait (`waiting`, `waitingByHost`, `waitingByWorkspace`). Next
counts what waits elsewhere (the pane on screen is left out) and walks the waiting panes oldest wait
first, from wherever the shown pane sits in that order, so a run of Nexts visits every one; with
nothing else waiting it says Inbox and goes there. The session header takes its kind from the same
model, so it never disagrees with the card.

How long something has waited is measured by the phone (the daemon keeps no "waiting since"), from
the moment this page first saw it. Needs you and Finished keep the order their cards joined them in,
then the longest wait, so a new arrival (or a wait whose kind took a moment to read) joins the foot
of its section and nothing above it moves when output arrives. One shared
ticker (`useWaitClock`) moves those labels every 30 s while any is on screen and the page is
visible.

## The Inbox

`inbox/PhoneInbox.tsx`, prototype `Main`. Top to bottom:

- **Host chips** (`All`, then one per host with its dot), only with more than one host. They filter
  every section; narrowed to a host that is out of reach, the Inbox says so instead of "All clear".
- **Needs you**, one card per kind (`inbox/cards.tsx`), each with its glyph:
  - **permission**: the workspace; what the agent wants in words ("Claude wants to run a
    command", from the event's tool or Claude's "needs your permission to use Bash", else the
    prompt box's header); the model's reason and the command in mono, from the screen
    (`inbox/permission.ts`); then "No, tell Claude…" and Yes. A link under them ("Always allow
    node --test…") opens the session, where the tray explains the grant and asks for a confirm.
    **A persistent grant is never an answer on a card**: the card answers with the menu's first
    choice only when it is a plain yes (a plan approval that opens on "Yes, and auto-accept edits"
    gets no Yes here), and its last. "No, tell Claude…" answers, then opens the session with the
    composer focused.
  - **question**: a `[y/N]` is one compact row with No and Yes (each the key, then Enter); any other
    question is the same row with Open.
  - **error**: the agent's message, and Open.
- **Finished** (`inbox/FinishedCard.tsx`): the agent's last message clamped to three lines (the
  Stop's `lastAssistantMessage`, else the screen's last lines), how long it worked when the phone
  saw the Stop, and a "Reply to Claude" field-button that opens the session with the composer
  focused.
- **Working**: a row per running pane with a breathing dot (still under reduced motion), its task
  (`naming.ts`) and how long it has run.
- **All clear** when nothing needs the person; with nothing finished or working either, the five
  most recently active workspaces under it. "Checking…" while a wait is still being read.

Every answer is `prompt-capture.ts` `answerPrompt`: the hotkey, under the revision the screen was
read at, never offered again after a send with no answer. After a tap the chosen answer says
Sending, then Sent, the other dims, and the card leaves when the pane stops waiting.

**Seen** (`inbox/seen.ts`). A swipe left on a Finished card (or the check beside its reply field,
the gesture's visible control) hides it and offers Undo in a snackbar for five seconds. The mark is
kept in `localStorage` (`kelpi.phone.inbox-seen`) with the pane's turn (`agentStartedAt`), so it
outlives a reload and lapses when the agent runs again; while the page is open it also lapses as
soon as the pane leaves its finished wait. Seen is the phone's alone: the desktop still shows the
pane as waiting. Nothing that answers an agent is ever a swipe.

A polite live region reads out each new Needs you item ("api: grazing days, needs permission");
what was already waiting when the Inbox opened is not news.

## Workspaces

`workspaces/PhoneWorkspaces.tsx`, prototype `HomeMore`.

- **Hosts** stacked, each with its dot and workspace count. A host that dropped says "offline since
  14:02" with Retry (`fleet.ts` notes the moment, `offlineSince`), and its rows stay, dimmed, as its
  last mirror had them: a wait there is "waiting", not a kind the phone could read.
- **Groups** are blocks that fold, with what their workspaces are doing summed in the header (needs
  you, finished, working). The fold is remembered on the phone (`workspaces/folds.ts`,
  `kelpi.phone.group-folds`): a group the phone never touched starts as the daemon has it, and
  folding it here never folds the desktop's sidebar.
- **A row** is the avatar, the name, then "branch · 3 tabs · Claude" (`workspaces/describe.ts`), and
  on the right a dot and a word ("needs you", "your turn", "working", "error"), or, idle, how long
  ago anything in it moved ("1h", "yesterday"). A muted workspace wears a bell-off mark.
- **A long press** (or a right-click) opens the workspace's actions: Open, Rename, and Mute or
  Unmute, each over that workspace's own host, and each only when the host's runtime has the verb.
  "New agent here" is not offered: the shell's `openNew` takes no workspace yet (B4).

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

Anything else is offered Open only. The question runs up to the box's top edge, so a card asking
"Do you want to proceed?" also shows the command that would proceed. The Inbox's cards show a
menu's first and last answers, never the far-reaching ones between ("Yes, and don't ask again"),
and no first answer that is itself a grant; the session's dock shows them all.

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
background or with the phone locked (agent-lifecycle.md §7.8 has the daemon half). Settings has a
Notifications row; its sheet turns push on, lists each host with its state, and sends a test from
each.

- **Where it works.** Any browser with a service worker and `PushManager` on a secure origin
  (`https://`, which `kelpid url --tailnet` gives, or loopback). On an iPhone or iPad only from
  the Home Screen app (iOS 16.4+): Safari in a tab has no push, so the sheet says to add Kelpi to
  the Home Screen first rather than offering a button. Never in the Electron shell
  (`pwa/push.ts` `pushAvailability`).
- **Permission is asked from the sheet's button and nowhere else.** The desktop client asks on
  the first tap in the window; a phone does not, because an unexplained prompt is how push gets
  refused. Safari only shows the prompt inside the tap, so `enable` asks before it awaits
  anything.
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
- **Every push alerts.** A newer notification for a pane replaces the one in the tray
  (`renotify`), and still buzzes: the second stop of an agent the person answered at the desk
  is news.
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
| B1, the roots | `inbox/`, `workspaces/` | `fleet` (every host read as one value), `attention` (`usePhoneAttention`: the kinds, Needs you, Finished, pending), `bucket`, `storage` (the shell's host storage seam), and callbacks: `onOpenItem(item, { autoFocusComposer })`, `onOpenWorkspace(hostKey, workspaceID)`, `onRetryHost(hostKey)`; `onSettings()`, `onNewWorkspace(hostKey)`, and the stack's `sheet`, `onOpenSheet`, `onCloseSheet`, so a root's own sheets (`workspace-actions`, `workspace-rename`) are history entries too. Both draw inside `PhoneRootScreen` (the title, the safe area, the bar's clearance) |
| B2, the composer's focus | `composer-focus.ts` | The Finished card's "Reply to Claude" and a permission card's "No, tell Claude…" open the session with `autoFocusComposer`: the shell leaves a request keyed `host/pane` (`requestComposerFocus`). The composer calls `takeComposerFocus(key)` once when it mounts for a pane and focuses itself when it returns true; a request nobody takes lapses after 5 s |
| Anyone naming a pane | `naming.ts` | `phonePaneName(pane, home)` (`{ name, task }`), `phonePaneLine` ("Claude · Fix the flaky tests"), `phonePaneContext({ workspaceName, branch, hostName, hostCount })`, `agentTaskTitle` |
| Anyone reading an agent's words | `agent-signals.ts` | `signalFor(key, agentStartedAt)`: the agent's last hook event in the pane's current turn (a Stop's `lastAssistantMessage`, a notification's type, title and body, an error's message) |
| B2, the dock | `session/PhoneDock.tsx` | `pane`, `hostKey`, `runtime` (the pane's host), `status` (its kit kind), `waitingKey`, `prompt` (read once per wait by the shell and shared with the header), `keyboardUp`, `viewMode` |
| B2, the views | `session/session-view.ts`, `session/PhoneSessionAltView.tsx` | `sessionViewModes(pane)` decides what the header's toggle offers (Terminal only today); `usePhoneSessionView` holds the choice per pane kind; the alt view is drawn OVER the content box with the terminal kept mounted and attached under it (`visibility: hidden`), and gets `mode`, `pane`, `runtime`, `hostKey`, `workspaceID` |
| B4, Search and New | `openSearch` and `openNew` in `PhoneShell.tsx` | One callback each, used by the bottom bar, the switcher's field and anything else that offers them. Today they open `PhoneJumpSheet` and `PhoneNewSheet` |
| B5, Settings | `settings/PhoneSettings.tsx` | `fleet`, `attention`, `backLabel`, `onBack`, the host verbs (`onRetryHost`, `onRemoveHost`, `onScanHost`, `onPasteHost`), `onNotifications`, `notificationsOn`, `onAllSettings` |
| Everyone | `kit/`, `nav.ts`, `view.ts` | The kit above; the stack's moves (`navWithSheet`, `navWithSession`, …) and `PhoneView`'s verbs (`openSheet`, `closeSheet`, `openSession`, `openSettings`, `showLayout`, `back`, `selectRoot`) |

## Testing

- jsdom: `App.phone-shell.test.tsx` drives the shell through `phone/testing.ts`'s fake phone window
  and the window's real (jsdom) history; the units (`nav.test.ts`, `nav-history.test.ts`,
  `view.test.ts`, `place.test.ts` and the rest) are beside their files. The roots have their own:
  `inbox/PhoneInbox.test.tsx` runs the real attention pipeline over `testing-hosts.ts` hosts with a
  fake connection (the agents' events) and fake `pane-capture` and `pane-send-key` (each card kind,
  the answer path, swipe and Undo), and `workspaces/PhoneWorkspaces.test.tsx` covers hosts, an
  offline host, folds and the long press.
- Real browser: the UI audit's phone lane (`phone-shell`, `phone-view-toggle`, `phone-landing`,
  `phone-keyboard-inset`, `phone-key-bar*`) and the phone halves of the plugin scenarios.
  `phoneShowLayout` (in `audit.mjs`) reaches the grid the way a person does, and `phoneToRoot` and
  `phoneRevealWorkspace` in `scripts/ui-audit/lib/workbench.mjs` take a scenario back to a root and
  bring a workspace's row on screen.
- By hand: `node scripts/dev-hmr.mjs --state /tmp/kelpi-hmr` and open the printed URL with
  `&form=phone`. Use a short state path: the daemon's Unix socket lives under it, and macOS caps
  socket paths at 104 bytes.
