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
| Settings (pushed) | Hosts (reachability, Retry, Remove with a second tap, Scan a Mac's code, Paste a link), Notifications, All settings (the desktop Settings as the phone sheet) | `settings/PhoneSettings.tsx` |
| Switcher (sheet) | From the session's pill. The path (host › group › workspace, branch); + Agent, + Terminal, + Tab, Services (with its count, on the origin), Show layout; this tab's panes; the other tabs with their panes; the other workspaces on this host; the other hosts; a field that opens Search. A tab heading's long press or ⋯ opens the tab's actions | `switcher/PhoneSwitcherSheet.tsx` |
| Pane actions (sheet) | ⋯ in the header: Rename, New terminal, New tab, Services (origin), Take size control (when another client owns the size), Settings, Close pane | `PhoneShell.tsx`, `PhoneMenuSheet.tsx` |
| Tab actions (sheet) | Rename tab, Duplicate tab, Move to workspace, Close tab (asks first when the tab holds agents, the desktop's close-tab gate). Every tab verb goes over the connection of the host on screen | `PhoneShell.tsx`, `PhoneMenuSheet.tsx`, `PhonePromptSheet.tsx` |
| Search (full screen) | The field at the bottom, above the keyboard, the results stacked above it. Empty: Waiting, Recent, Hosts. A query: workspaces, panes, tabs and the phone's actions on every host that answers, the top result with a Go chip (below, Search) | `search/` |
| New (sheet) | "What do you want to do?": Agent (a prompt, then where and with what; #454), Terminal, Workspace (below, New) | `create/` |
| Add host, Notifications, Services, Rename | Today's sheets, unchanged, opened from Settings, Search, the switcher and the pane's actions | `PhoneHostSheet.tsx`, `PhoneQrScanSheet.tsx`, `PhoneNotificationsSheet.tsx`, `PhoneServicesSheet.tsx`, `PhonePromptSheet.tsx` |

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

## Search

`search/PhoneSearchSheet.tsx` (DESIGN.md §3.6, prototype Search.dc.html), opened by `openSearch`:
the bottom bar's Search, the switcher's field.

- **The field is at the bottom**, on the keyboard: the screen pads its bottom by the part of the
  window the keyboard covers (`search/keyboard-room.ts`, the visual viewport; iOS ignores
  `interactive-widget`). The results stack above it, the best nearest the thumb: the scroller is
  column-reverse, so the first section and its first row sit right above the field, and the list
  reads upward. It is a full-screen modal rather than a detented sheet: the field is what is being
  used and the results take whatever height the keyboard leaves.
- **The keyboard comes up with it.** `openSearch` opens the screen inside the tap (`flushSync`)
  and the field is focused in a layout effect of that commit, so the focus happens before the
  tap's click has finished; iOS raises the keyboard only for a focus inside the user's gesture.
- **Empty query** (`search/search-model.ts`): **Waiting** (every needs-you item from
  `attention.ts`, with how long it has waited), **Recent** (the last places this phone opened, at
  most 8, `kelpi.phone.recent`, `search/recents.ts`: one per workspace with the pane last shown,
  newest first, the place on screen left out, a workspace gone from a host that answers left out,
  an offline host's places dimmed and named as they were last seen), **Hosts** (each host with its
  workspace count or its reachability; a tap goes to Workspaces and redials one that is down).
- **A query** is matched word by word (`search/fuzzy.ts`: exact, prefix, word start, substring,
  then letters in order, case ignored, camelCase and punctuation splitting words) against, on
  every host that answers:
  - **workspaces**: name, branch (its first repository's, else its panes'), group, and the host's
    name when there are several hosts;
  - **panes**: their name in words (`phonePaneTitle`), a terminal's title, the agent ("Claude",
    "Claude Code", "Codex"), and the workspace's name. A pane found only by its workspace's name is
    listed when it is an agent or waits (the workspace's own row covers the rest);
  - **tabs**: a named tab of a workspace with more than one, by its name;
  - **actions** (`search/actions.ts`), by title and a few other words each.
  Every word has to match; a row's score is the mean of its words' best, a field weighted by how
  much it names the row, and a waiting row gets a little more. Rows rank by score in their
  section and sections by their best row, so the section holding the top result is nearest the
  field. Each section shows at most a handful of rows (`SECTION_LIMITS`).
- **The top result** wears a **Go** chip and is what Return opens. On a hardware keyboard ↑ moves
  the highlight to the next result (up the list, the way it reads) and ↓ back. The field is a
  `combobox` driving a `listbox` (`aria-activedescendant`), so a screen reader hears the
  highlighted row with the caret still in the field. A row's press never takes focus from the
  field, so the keyboard stays up.
- **What a row opens:** a workspace its session; a pane its session on that pane, after asking its
  host to show the pane's tab when it is not the one on screen there (`workspace-tab-select`); a
  tab the same; a host the Workspaces root.
- **The actions** replace the desktop's command palette on the phone with a curated list:
  New agent here (in a session) or New agent (from a root), "New agent in …" for the best two
  workspaces a query found, New terminal (in the session's workspace, else New on Terminal), New
  workspace, Show layout, Rename pane, Close pane, Settings, Add a host, Notifications. The
  session's own are listed only in a session. **Close pane asks first**: the first choice turns its
  row into "Close …?", the second closes; a new query or a move of the highlight forgets it. The
  row names its pane (the pane is in its id), so when focus moves to another pane while it asks,
  it asks again about that one, and it never closes a pane it did not name.

## New

`create/PhoneCreateSheet.tsx` (DESIGN.md §3.7, prototype Create.dc.html): "What do you want to
do?", then **Agent** (the default), **Terminal** or **Workspace**. The bottom bar's New opens it on
Agent; the switcher's + Agent opens it on Agent in this workspace; Search's actions and a host's own
New workspace button open it on their kind (`openCreate(intent)`). It is a large sheet whose chips
and Start sit on the keyboard (its footer is as tall as the part of the keyboard over the panel),
and its kind's field (the prompt, the workspace's name) takes the caret inside the opening tap, as
Search's does; changing kind does the same inside that tap.

### Agent (#454)

A large prompt field, then chips: **on** (host), **repo**, **in** (where) and **agent**, the
switch "Send the prompt now" (on by default), and Start. The pickers are native `<select>`s laid
over the chips, so a tap opens the system's own picker. Their defaults (`create/create-model.ts`):

- **Host:** the workspace the sheet was opened for, else the session's, else the host the last
  start went to, else the workspace the phone was last in, else the origin.
- **Repo:** the host's registered repositories, most recently used first; the current
  workspace's repository, else the last one used on that host, else the first. "No repository"
  is a choice.
- **Where:** a **new worktree from main** (with no repository: a new workspace), **this
  workspace** (offered in a session), or **an existing workspace** of that host. Tapping the chip
  opens its editor: the place, and for a new one its name, its branch and "Start from the latest
  main", with the folder git will make.
- **Agent:** Claude Code or Codex, opening on `new-workspace-agent`, the default the desktop's
  sheet uses ("None" reads as Claude Code: this kind always starts one).

**Start, new worktree.** One `workspace-create` (`new-workspace.ts`) with the desktop sheet's
fields: `repo`, `worktree`, `branch`, `update_main`, `group_defaults: false`, and the agent fields
built by the desktop's own `agentCreateFields` (`start_agent`, `agent_prompt` only when the prompt
is not blank, `send_prompt` only when the switch is on; wire-protocol.md §6.3, #452). The
workspace and its branch are named after the prompt (`create/create-name.ts`): a slug of its first
four meaningful words, at most 32 characters, filler words left out, camelCase split, a fixed
point of the daemon's git-name sanitizer, and `-2`, `-3` when the name is taken on the host. It
goes in the group whose default repository it is (the current workspace's group first). The origin
switches to it (`focus`); another host's own window is left alone. The daemon starts the agent and
delivers the prompt (`agent-lifecycle.md` §6.5); the session is pushed as soon as the reply names
the workspace.

**Start, this workspace or an existing one.** A new terminal tab there (`workspace-tab-new`,
focused), its session pushed at once so the phone attaches the pane and its shell spawns at the
phone's size, then, once the shell has drawn something, the agent's command typed into it, as
`new-pane.ts` does for a new pane (`openPhoneAgentTab`). The command is the host's own
(`agent-claude-command`, `agent-codex-command`, read from its settings). The prompt is normalized
first with the daemon's rule (`normalizeAgentPrompt`), so a NUL or an oversized prompt is refused
before anything opens.

The command is typed alone, never with the prompt, so no shell ever reads the prompt (nothing to
quote for tcsh or nushell, no line-length limit, no tab completion). The prompt goes to the agent
once its input is there:

- **Send on:** pasted (`pane-send` bare), then Enter in a write of its own 30 ms later, the
  composer's sequence, so the Enter is never caught inside the paste. A paste that went in and an
  Enter that did not is a prefill, not a loss.
- **Send off (prefill):** pasted, unsubmitted.
- **When the input is there.** The phone cannot see the terminal's modes or its foreground process
  as the daemon's launcher does, so it waits for the strongest sign it can see and delivers
  nothing on less: for Claude Code, its SessionStart hook binding a session to the new pane (only
  once Claude is the program in the pane, after any trust dialog; as in core's rule, the trust
  dialog's words are read only before the binding, since they can linger after it); for Codex,
  its composer line drawn, no trust dialog up and no "command not found" from the shell; either
  way the screen the same on two looks 300 ms apart. It gives up after 30 s, or 3 minutes while a
  trust dialog is on screen. Claude Code without Kelpi's hooks installed never binds, so its
  prompt is offered back rather than pasted (the desktop's prefill has the same need).
- **Known limit:** the phone has no "typed since the launch" check; text the person types into
  the agent while the phone waits is joined by the paste.

**When it does not work.** Everything before anything exists (a refused create, a tab the host
would not open, a prompt the daemon would refuse) shows inline, and the sheet keeps everything
typed. The prompt being written is kept on the phone as a draft (`kelpi.phone.new`,
`create/create-memory.ts`) and forgotten only once it has been delivered (or handed to the daemon
that delivers it), so a page that dies mid-delivery loses nothing. One start runs at a time
(`create/in-flight.ts`): a sheet opened again while one is under way, its prompt still the draft,
says so and holds Start until it ends, so the same prompt is never started twice. A start whose
sheet was closed (Cancel during a worktree's fetch) and that then fails offers its prompt back on a
toast, since nobody saw the inline error. A prompt that could not be
delivered afterwards follows the composer's rule: it comes back as the draft, and as the sticky
toast whose tap copies it (`state/agent-launch.ts`; the tap is the gesture a phone's browser wants
before a page may write the clipboard):

- a new worktree on the origin: the origin's own bridge raises the toast from the `agent-launch`
  frame; the phone puts the draft back;
- a new worktree on another host: that host's frame would land in that host's store, which the
  phone does not draw, so the phone watches its connection for the workspace's one frame and
  raises the same toast on the origin's (`create/undelivered.ts`);
- a host too old to start agents (no `start_agent` echo): #452's "This daemon is too old" toast;
- an existing workspace: the phone raises the toast itself, in `agentLaunchProblem`'s words.

### Terminal

A new terminal in the workspace on screen (the shell's own + Terminal) or in a workspace picked on
any host (`pane-create`, then its session). In the session's workspace the other kinds the old New
sheet offered stay as chips: Web, Scratch, Diff and the host's plugin pane views.

### Workspace

Today's New workspace flow (a name, a group or a parent, a repository, a git worktree on its own
branch, `new-workspace.ts`), re-skinned with the kit and unchanged in its rules: the §SET-011
group of the workspace the phone was last in, the group's repository and worktree switch as the
prefill, the worktree and branch following the name. It starts no agent and does not apply
`new-workspace-agent`.

## New agent panes

There is no daemon verb that starts an agent in a pane, so a new Claude or Codex pane is a terminal
with the agent's command typed into it. It waits first: a new pane's PTY is spawned only when a
client attaches at its real size (`pty/spawn-gate.ts`), and both `pane-send` and `pane-capture`
force that spawn. The phone gives itself time to attach the pane (it is the focused pane, so it is
the one on screen), then waits for the shell's first output, then types (`new-pane.ts`). New's
Agent in an existing workspace goes this way, in a new tab (above).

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
| Search and New | `openSearch`, `openNew` and `openCreate(intent)` in `PhoneShell.tsx` | One callback each, used by the bottom bar, the switcher's field and anything else that offers them; both open inside the tap (`flushSync`). `openCreate` takes a `PhoneCreateIntent` (`create/create-model.ts`): the kind, the workspace an agent starts in, the host a workspace is made on. Search's rows come back through `onPlace`, `onHost` and `onAction` (the shell runs the phone's verbs) |
| B5, Settings | `settings/PhoneSettings.tsx` | `fleet`, `attention`, `backLabel`, `onBack`, the host verbs (`onRetryHost`, `onRemoveHost`, `onScanHost`, `onPasteHost`), `onNotifications`, `notificationsOn`, `onAllSettings` |
| Everyone | `kit/`, `nav.ts`, `view.ts` | The kit above; the stack's moves (`navWithSheet`, `navWithSession`, …) and `PhoneView`'s verbs (`openSheet`, `closeSheet`, `openSession`, `openSettings`, `showLayout`, `back`, `selectRoot`) |

## Testing

- jsdom: `App.phone-shell.test.tsx` drives the shell through `phone/testing.ts`'s fake phone window
  and the window's real (jsdom) history; the units (`nav.test.ts`, `nav-history.test.ts`,
  `view.test.ts`, `place.test.ts` and the rest) are beside their files. Search and New have their
  own: `search/*.test.ts(x)` (matching, ranking and grouping, the empty query, recent places, every
  action, the keyboard) and `create/*.test.ts(x)` with `new-pane.test.ts` and
  `new-workspace.test.ts` (the agent's create input against the desktop's builder, the worktree's
  name, both delivery paths, the error paths); their hosts are `create/testing.ts`'s, a client
  store holding a state built by the daemon's own reducer.
- Real browser: the UI audit's phone lane (`phone-shell`, `phone-view-toggle`, `phone-landing`,
  `phone-keyboard-inset`, `phone-key-bar*`) and the phone halves of the plugin scenarios.
  `phoneShowLayout` (in `audit.mjs`) reaches the grid the way a person does, and `phoneToRoot` and
  `phoneRevealWorkspace` in `scripts/ui-audit/lib/workbench.mjs` take a scenario back to a root and
  bring a workspace's row on screen. The `phone-new-workspace` scenario drives New's Workspace and
  Agent kinds against real git (a worktree off a freshly fetched main, an agent started in it with
  its prompt, a fake agent standing in for a real one) and Search's field.
- By hand: `node scripts/dev-hmr.mjs --state /tmp/kelpi-hmr` and open the printed URL with
  `&form=phone`. Use a short state path: the daemon's Unix socket lives under it, and macOS caps
  socket paths at 104 bytes.
