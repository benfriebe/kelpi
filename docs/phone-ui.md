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
| Workspaces (root) | Every host stacked ([below](#workspaces)): its dot and workspace count, or "offline since 14:02" with Retry and its rows dimmed as they were. Its sidebar entries in the daemon's order: groups as blocks that fold on the phone, with what their workspaces are doing summed; a row per workspace (avatar, name, branch · size · agent, a status word or, idle, how long ago). A long press opens its actions, Delete workspace in red at their foot. Its header button opens Settings | `workspaces/` |
| Bottom bar | On the roots only: Inbox (badged with its Needs you count, in the needs-you amber) and Workspaces as one capsule, then Search, then New (the accent, trailing) | `PhoneBottomBar.tsx` |
| Session (pushed) | One pane: the 48 pt header (the pane's glyph and name in words, its status in words and colour, for an agent pane with a transcript the Chat and Terminal toggle, ⋯ for the pane's actions, which start with Find…, Copy last output and Select text; a sideways swipe on it steps to the previous or next pane of the workspace, [below](#the-switcher)), the content (the live terminal, with the wide-pane banner when it is sized for another window; or the agent's Chat, [below](#chat); or the Text view while Find… or Select text has it open, [below](#reading-the-pane-find-copy-select)), the dock (the composer, and the prompt tray over it while a prompt waits; in raw mode the key bar with Done instead, [below](#one-way-to-type)), and the 52 pt toolbar (Back, the switcher pill showing the group on a small line above the workspace, which a sideways swipe flips to the previous or next workspace and a long press opens the workspace's actions on, the Panes button with the workspace's pane count and a needs-you dot, Next) | `PhoneShell.tsx`, `session/` |
| Panes (popover) | From the toolbar's Panes button ([below](#the-switcher)): a card above the toolbar, its caret on the button, over a scrim. "mobile-ui · 5 panes", Layout (the layout grid) and + (+ Agent, + Terminal, + Tab, Services); with more than one tab a pill per tab, this one first, which filters the grid; a two-column grid of the panes as tiles (type glyph, name, a status word in its kind's colour), the one on screen filled. A tile's tap shows the pane, its long press (or a pill's) opens its tab's actions | `session/PhonePanesPopover.tsx`, `session/workspace-panes.ts` |
| Workspace actions (card) | From a long press (or a right-click) on the toolbar's pill ([below](#the-switcher)): a card above the toolbar, its caret on the pill, over a scrim. The workspace's avatar, name and its row's line (with the host when there is more than one), then the list's actions less Open: New agent here, Rename, Mute or Unmute, Delete workspace in red | `session/PhoneWorkspaceCard.tsx`, `workspaces/workspace-actions.ts` |
| Delete workspace (sheet) | From the list's long press, the pill's card or ⋯ ([below](#deleting-a-workspace)): `Delete “flaky tests”?` with the avatar, "Its 4 panes close. This can’t be undone.", the agents that stop in an amber box, the nested workspaces and services switches, the worktree section, then Delete workspace in solid red and Cancel | `workspaces/PhoneWorkspaceDeleteSheet.tsx`, `workspaces/delete-workspace.ts` |
| Layout grid | The session's workspace as its `PaneGrid`, from Layout in the Panes popover, with Done to go back to one pane (DESIGN.md D2) | `PhoneShell.tsx`, `session/PhoneSessionHeader.tsx` |
| Image viewer (pushed) | A chat's pictures full screen on black, with Share, Copy and Image pane ([Chat](#chat)) | `chat/Lightbox.tsx` |
| File viewer (pushed) | A file the chat names (a file step's row, a new file's card, a diff's header, a Files changed chip, Image pane), drawn by the desktop's own bodies over a viewer pane the Mac never sees, with Open on the Mac ([below](#the-file-viewer)) | `viewer/PhoneFileViewer.tsx` |
| Subagent chat (pushed) | A subagent's chat from its Agent row, read only, under "Explore · subagent" and its status ([Chat](#chat)) | `chat/PhoneChatThreadScreen.tsx` |
| Settings (pushed) | Hosts (a dot and a status line per host, Retry where it applies, a tap for the host's sheet; Scan a Mac's code, Paste a link), Notifications (push on or off, "When an agent finishes", each host's registration, Send a test), Terminal on this phone (the phone's text size, the key bar's Auto, Always or Never), More (All settings, Appearance, About). See [Settings](#settings) | `settings/` |
| A host (sheet) | From a host's row in Settings: its status, address (Copy, without the token), kind, push state and Kelpi version; Remove (a second tap) for a host this phone added | `settings/PhoneHostDetailSheet.tsx` |
| About (sheet) | Kelpi on this phone (the origin's version) and each host's | `settings/PhoneAboutSheet.tsx` |
| Switcher (sheet) | From the session's pill ([below](#the-switcher)). The path (host › group › workspace, branch); Recent (the last five workspaces this phone opened, across hosts); All workspaces, grouped exactly as the Workspaces root groups them (one shared component); a field that opens Search. The workspace's own panes are the Panes popover's | `switcher/PhoneSwitcherSheet.tsx`, `workspaces/PhoneWorkspaceList.tsx` |
| Pane actions (sheet) | ⋯ in the header: Rename, New terminal, New tab, Services (origin), Take size control (when another client owns the size), Settings, Close pane, Delete workspace (where the host has the verb; dimmed with its reason on a host's last workspace); over Chat, Chat text size with A− and A+ | `PhoneShell.tsx`, `PhoneMenuSheet.tsx` |
| Attach to… (sheet) | Photos and files shared from another app (Android), and the agent panes to attach them to ([Photos and files](#photos-and-files)) | `attach/PhoneShareSheet.tsx` |
| Tab actions (sheet) | Rename tab, Duplicate tab, Move to workspace, Close tab (asks first when the tab holds agents, the desktop's close-tab gate). Every tab verb goes over the connection of the host on screen | `PhoneShell.tsx`, `PhoneMenuSheet.tsx`, `PhonePromptSheet.tsx` |
| Search (full screen) | The field at the bottom, above the keyboard, the results stacked above it. Empty: Waiting, Recent, Hosts. A query: workspaces, panes, tabs and the phone's actions on every host that answers, the top result with a Go chip (below, Search) | `search/` |
| New (sheet) | "What do you want to do?": Agent (a prompt, then where and with what; #454), Terminal, Workspace (below, New) | `create/` |
| Add a Mac, Scan a Mac's code | The pairing flows, drawn with the kit: a pasted or scanned pairing link and an optional name; the camera over it | `PhoneHostSheet.tsx`, `PhoneQrScanSheet.tsx` |
| Pair this phone (sheet) | The same sheet for the app's own Mac, from the connection splash when that Mac refuses the token: the link alone, no name, and a scanned code goes straight through ([below](#the-home-screen-apps-token)) | `PhoneOriginPairing.tsx`, `PhoneHostSheet.tsx` |
| Services, Rename | Today's sheets, unchanged, opened from the Panes popover's + and the pane's actions | `PhoneServicesSheet.tsx`, `PhonePromptSheet.tsx` |

A pane is named in words, never by a path (`naming.ts`, over `parts.tsx` `phonePaneTitle`):

- **name**: the name a person gave it, else the agent ("Claude"), else a file pane's file and a web
  pane's page title, else a terminal's title unless that title is only where the shell is (a path,
  `~`, `user@host:path`), in which case it is "Terminal";
- **task**: for an agent, the title it set on its terminal with the spinner and status marks taken
  off ("✳ Fix the flaky tests" is "Fix the flaky tests"), and nothing when that title is only the
  agent's name, a shell, a path or a command line (`phonePaneName`, `phonePaneLine` for "Claude ·
  Fix the flaky tests"). A command line is a title holding `;`, `&&` or `|`, starting with `/` or
  `~/`, or the shell integration's echo of what it runs (a program a shell runs and its arguments,
  or a command and its flags: `titleIsACommand`), so `clear; cat …` is never a task. A Working row
  falls back to the agent's name, and for a pane that is no agent's to "Working" when its name is
  itself a command line (`phoneWorkingTitle`, device round 1);
- **context**: the workspace, the branch, then the host when there is more than one
  (`phonePaneContext`).

Every surface names a pane through `naming.ts`: the Inbox and Workspaces, Search, the Panes
popover's tiles (the name alone, with a status word under it) and the session header (the name and
the task on one line, "Claude · Fix the flaky tests", as the prototype's Reply screen has it;
Back's label, the pane's actions, Rename and the header swipe's overlay take the name alone).

## Navigation

The phone has one road (`nav.ts`): two roots, a stack of screens pushed over the root, and at most
one sheet, always on top, with at most one picker over that sheet.

- **Roots.** Inbox and Workspaces, chosen on the bottom bar. Switching roots is not a push and
  leaves nothing in the history. The root is remembered (`kelpi.phone.root`).
- **Session.** Pushed over the root it was opened from (a card, a row, Search, New, a push
  notification). Opening a pane from anything above a session goes back to that session rather
  than stacking a second one, and Next moves the session to another pane in place.
- **Layout grid.** An entry of its own right above the session, so Back leaves the grid for one
  pane, not the session.
- **Chat and Terminal are places, not entries** ([Chat](#chat)): the header's toggle switches
  between them and pushes nothing, so Back from either leaves the session. What Chat opens on top
  of itself is an entry: the image viewer (`lightbox`), the file viewer (`viewer`, T6) and a
  subagent's chat (`chat-thread`, T8). The two viewers name the chat that opened them: the pane's
  `host/pane`, or a subagent's `host/pane#thread`, so the system's Back closes the picture or the
  file and leaves that chat where it was. The file viewer opened from the image viewer's "Image
  pane" takes its place, so Back from it lands on the chat, as its "‹ Chat" says. A subagent's
  chat is one entry per level, so Back returns to the chat that opened it, and a viewer opened over
  it returns to it. All of them go when the session shows another pane or leaves Chat.
- **Text view.** The same: an entry right above the session, opened from the pane's actions (Find…,
  Select text), so Back returns to the terminal. It names the pane it reads and ends when the
  session shows another, and it is never remembered ([Reading the
  pane](#reading-the-pane-find-copy-select)).
- **Settings.** Pushed over a root or over the session; the session stays mounted under it. Its
  two sheets (a host, About) are entries in the same stack (`settings-host`, `settings-about`), so
  Back closes them; Settings draws them itself and the shell only names the one open.
- **Sheets.** One at a time. A sheet opened from a sheet takes its place (the pane's actions to
  Rename, the Panes popover to a tab's actions), and a sheet that opens a screen gives its place
  to that screen. The Panes popover is one of them (`panes`), drawn in the toolbar rather than as
  a sheet, so it owns one history entry and Back closes it; so is the pill's workspace card
  (`workspace-card`), whose Rename and Delete take its place. Deleting the workspace on screen
  empties the stack: the phone lands on the Workspaces root with nothing left to go back to.
- **Pickers.** A chip's choices (New's host, group, repo, where, agent and profile;
  [the kit's picker](#pickers)) are a sheet stacked over the sheet that holds the chip, and an
  entry of their own (`picker`, named after the chip), so Back closes the picker and leaves the
  sheet open. One at a time, closed only by its own chip, and gone with the sheet under it.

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

### The Home Screen app's token

The page keeps the origin's token in `localStorage` and strips `?token=` from the address
(`app/config.ts`), and the manifest's `start_url` is a bare `/`. That is enough on Android, where an
installed app shares the browser's storage, and not on iOS, where a Home Screen app has storage of
its own and opened with no token at all (#507). Two things cover it:

- **The handoff cookie.** A browser tab on https also keeps the token in a cookie
  (`kelpi-token`: `Secure`, `SameSite=Strict`, `Path=/`), written again on every load. iOS 17.2 and
  later copy Safari's cookies (and nothing else) into a Home Screen app as it is added, so the app's
  first launch finds the cookie, moves the token into its own `localStorage` and deletes the cookie
  (`syncTokenHandoff`). The token is still never in a URL, the manifest or a cache. A refused token
  takes the cookie with it (`forgetStoredToken`), so a stale one cannot come back on the next load.
- **Pair this phone.** When the origin refuses the token (missing, wrong or revoked: the
  `unauthorized` refusal), the phone's connection splash says to pair again instead of pointing at
  `kelpid url`, which an installed app cannot open, and offers Scan code and Paste link
  (`PhoneOriginPairing.tsx`). Only a link for this app's own Mac is taken (the `?daemon=` override's
  when there is one); its token goes to `localStorage` and the page reloads. This covers an iPhone
  before iOS 17.2, a phone revoked and paired again (the cookie is copied once, at install, so a new
  pairing in Safari never reaches an installed app), and an app added before Safari had the token.
  The desktop's splash is unchanged.

### The shown pane, and nothing streaming on a root

A session shows the daemon's focused pane (`view.ts` says why: one rule, one owner), so the Panes
popover's tiles, the header's swipe and Next move focus (a pane in another tab selects that tab
first). The pill's swipe moves between WORKSPACES, the header's between the panes of this one.
The visible-pane report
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
| `PickerSheet` | A chip's choices as a `Sheet` stacked over the one that holds the chip, with its own history entry (`usePickerState`); a ✓ on the current value, a second line and a mark per row, section headers, and a filter on a long list. [Pickers](#pickers) says why the phone draws its own |
| `Card` | A rounded surface (radius 18 to 20); `needsYou` outlines it in amber; `group` holds rows |
| `Row` | A 58 pt list row, tappable end to end, with an optional long press (and right-click). The click a browser may still send as a held finger lifts (Chromium when the hold raised no contextmenu, iOS with the callout off) is swallowed if it lands outside the row, so it never closes the sheet the hold just opened under the finger (`swallowGhostClick`) |
| `SectionLabel` | 13/700 uppercase, with a count; `needsYou` in amber |
| `StatusGlyph`, `StatusDot`, `statusWords`, `paneStatusKind` | One kind per thing a pane can be doing (permission, question, error, finished, working, idle), each with a glyph, a colour and a word (`kit/status.tsx`). The kind of a wait is read off the screen: a numbered menu is a permission, a `[y/N]` a question, an agent whose screen asks nothing has finished its turn |
| `Avatar` | A workspace's colour and icon or letter, rounded or round |
| `Chip` | A 38 pt pill, an action or a filter |
| `IconButton` | An icon with a label, never under 44 pt |

### Pickers

The phone draws its own pickers (`kit/PickerSheet.tsx`). Every picker used to be a native
`<select>`, and on Android a tap on one opened the system's own picker dialog: a list in the
system's type and colours, centred over its own scrim, that looked nothing like the app and was the
only system dialog the phone UI raised. It could also say one line per choice and no more, so a
repository was a bare name, a group a bare word, and "an existing workspace" an unfilterable list of
every workspace on the host. The owner asked for a sheet of the app's own on the device (round 3,
2026-12-01). The earlier reason for native (no hand-built menu matches the system's size) was about
a desktop dropdown; on a phone the system's picker is a dialog anyway, so a sheet costs no reach.

- **Stacked.** It is a sheet at the `fit` detent (up to large, the list scrolling inside), titled
  with what is picked, with a scrim of its own over the sheet beneath. It is a level of the stack
  ([above](#navigation)), so the system's Back closes the picker alone; the shell hands the stack
  in through `PhonePickerHostContext`, and says `data-phone-picker="true"` while one is open.
- **Rows** are 52 pt: the label, an optional second line in smaller, dimmer text, and an optional
  mark before them. New's say what each choice is, from what New already holds
  (`create/picker-options.tsx`, no daemon call): a host's status, a group's colour (a ring for No
  group), a repository's folder from the host's home down, a workspace's avatar and group, the
  agent's glyph, the Claude config dir a profile line sets. A ✓ marks the current value, which has
  focus and sits mid-list when the picker opens. Option groups are small section headers. A
  disabled choice is dimmed and does nothing.
- **A tap picks** and closes the picker, back to the sheet, with focus on the chip again.
- **A long list** (more than eight) gets a filter field pinned under the list, where Search's and
  the switcher's are. It is never focused on its own: no keyboard comes up unless the person asks
  for one. Return in it picks the first match.
- **Accessibility.** A listbox of options with `aria-selected` on the current one; the arrow keys,
  Home and End move between the choices that can be picked. The chip says `aria-haspopup` and
  `aria-expanded`, and its accessible name says what it picks and what it is now ("Repository:
  paddock-api").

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
phone: its kind is read off the screen. Its Finished card's words come from the agent's transcript
instead (C10, phase 2 task T8, `inbox/transcript-reply.ts`): one `transcript-window` of the newest
turn, and its last agent text; only a pane with no transcript, or one with no reply in reach,
falls back to the screen's last lines.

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
  - **question**: a `[y/N]` is one compact row with No and Yes (each the key, then Enter; the
    prompt's default filled); any other question is the same row with Open.
  - **error**: the agent's message, and Open.
- **Finished** (`inbox/FinishedCard.tsx`): the agent's last message clamped to three lines (the
  Stop's `lastAssistantMessage`; when this page heard no Stop with words, the transcript's last
  agent text, C10, one `transcript-window` of the newest turn per pane and run, paging back at most
  twice; else the screen's last lines; `data-excerpt-source` says `agent`, `transcript` or
  `screen`), how long it worked when the phone saw the Stop, and a "Reply to Claude" field-button
  that opens the session with the composer focused.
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
- **Groups** are blocks that fold, with the group's colour, its name and what its workspaces are
  doing summed in the header (needs you, finished, working). The fold is remembered on the phone
  (`workspaces/folds.ts`, `kelpi.phone.group-folds`): a group the phone never touched starts as the
  daemon has it, and folding it here never folds the desktop's sidebar. One store, so a fold made in
  the switcher is the root's at once.
- **One list for both.** The hosts, groups and rows are `workspaces/PhoneWorkspaceList.tsx`, which
  the switcher sheet draws too (with host sections only when there is more than one host, and the
  current workspace marked), so the two can never disagree about what is where.
- **A row** is the avatar, the name, then "branch · 3 tabs · Claude" (`workspaces/describe.ts`), and
  on the right a dot and a word ("needs you", "your turn", "working", "error"), or, idle, how long
  ago anything in it moved ("1h", "yesterday"). A muted workspace wears a bell-off mark.
- **A long press** (or a right-click) opens the workspace's actions: Open, New agent here, Rename,
  Mute or Unmute, and Delete workspace in red at the foot, each over that workspace's own host, and
  each only when the host's runtime has the verb. New agent here (offered while the host answers)
  opens New on Agent set to start in that workspace (`openCreate`, as the Panes popover's + Agent
  does), in the actions sheet's place, so Back from New goes to the list. Delete workspace opens
  the confirmation in the sheet's place ([below](#deleting-a-workspace)); on a host's last
  workspace it is dimmed and says why ("The last workspace on studio can’t be deleted"), as it is
  while the host does not answer. The rows are one builder (`workspaces/workspace-actions.ts`),
  which the pill's card draws too.

### Deleting a workspace

From three places, all to one confirmation (`workspaces/PhoneWorkspaceDeleteSheet.tsx`, the
`workspace-delete` sheet, drawn by the shell): the list's long press, the pill's card and ⋯. It
always asks (a phone has no "Don't ask again"), and it is the desktop's dialog in the phone's kit,
its rules and words shared rather than copied:

- **The title** `Delete “flaky tests”?` beside the avatar, and "Its 4 panes close. This can’t be
  undone." (`deleteMessage`). The count takes in the nested workspaces' panes once the nested
  switch is on, since they close too.
- **The agents that stop**, in an amber box: the desktop's `workspaceAgentDeleteWarning` words
  ("This workspace has 2 running agents and 1 agent waiting for input. Deleting it will close all
  3."), a pill per
  agent pane (its name and its status word in its kind's colour) and "+ 3 terminals" for the rest. Parked panes count. The desktop shows this only
  when its confirm setting is on; the phone always asks, so always shows it.
- **Nested workspaces**, when there are any: "Also delete 2 nested workspaces", off, "Off: they
  move up to take its place". On, the panes, agents and worktrees counted are theirs too, and the
  command carries `cascadeChildren`. Dimmed when that would take every workspace on the host.
- **Services**, only where the host's running services can be read (today, the origin's): "Also
  stop 2 services (182 MB)", off by default.
- **The worktree**, the desktop's `useWorktreeCleanup` over the host's own
  `worktreeCleanupPreview`, honouring the host's "Worktrees when deleting a workspace" setting:
  `ask` lists each worktree with a switch ("Also remove its worktree", on for a clean one), its
  name, where it is and the desktop's status line (`worktreeRowStatus`: uncommitted changes in
  amber, in red once a forceable one is switched on; why a blocked one is kept), with "Also delete
  its branch if pushed or merged" beneath; "Could not check worktrees (…); they will be kept." when
  the preview fails; under `remove`, the desktop's note that clean worktrees Kelpi created go too;
  nothing under `keep`. A host without the preview verb keeps every worktree under `ask`.
- **The buttons**: Delete workspace in solid red (`#E5484D`), "Delete and remove worktree" when a
  worktree goes with it, then Cancel.

The command is the desktop's, field for field (`workspaceDeleteInput` in
`features/workspaces-actions.ts`: `force`, `cascadeChildren`, `stopServices`, `worktreePaths`,
`forceWorktreePaths`, `pruneWorktrees`, `deleteBranches`), over the workspace's own host. Deleting
the workspace on screen leaves for the Workspaces root at once, with no history left behind; from
the list, the sheet closes and the row goes. When the daemon answers, a snackbar says what went
("Deleted “flaky tests” and removed its worktree"; no Undo: nothing can bring it back), a worktree
git kept raises the desktop's sticky "Kept on disk" toast, and a refusal is the phone's usual "Could
not delete the workspace" toast. When the workspace on screen is deleted from elsewhere (the Mac,
another phone, the CLI), the phone leaves the session for the root beneath it and says "“flaky
tests” was deleted", rather than showing whichever workspace the client falls back to.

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
- a **`[y/N]` question** as the last line: `y` or `n`, then Enter. The capital letter is the
  prompt's default (what a bare Enter gives), recorded as the choice's `isDefault`: `[y/N]` is No,
  `[Y/n]` is Yes, and both letters in one case mark none. The tray and the Inbox's row offer No,
  then Yes, and fill the default (`yesNoPrimary`). A prompt that marks none fills neither: both
  answers have the same weight, so a tap is always a choice. A numbered menu is unchanged: its
  first answer, the one its cursor is on, is filled.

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
  (the Inbox and its badge, Next) show what waits. The remote hosts' runtimes also report
  the page hidden now, so a host stops treating a pocketed phone as watching the pane it last
  showed.
- **No agent toasts on a phone.** The page's in-page notification toasts for an agent
  (`agent-waiting`, `agent-notification`, `agent-error`) are not drawn on the phone form factor:
  the Inbox, the badge and Web Push say the same thing, and a toast sat over the bottom bar and
  the Undo snackbar until the pane was visited. Every other toast (a copy, an error, a program's
  own OSC notification, New's undelivered prompt) still shows, across the screen's width and above
  the phone's bottom chrome: the bottom bar, the snackbar, and in a session the toolbar, the dock
  and the key bar, each of which carries `data-toast-floor` (`chrome/toast-floor.ts`). A desktop
  window keeps every toast in its corner.
- **What a push says.** An agent's push names the workspace and says what the agent wants,
  because a locked phone has nothing else to go on: the desktop banner's "Claude Code" over
  "Claude needs your permission to use Bash" names neither. The host words it
  (`daemon/src/push/words.ts`, agent-lifecycle.md §7.8); the worker shows `title` and `body` as
  they come, and the payload's shape is unchanged.
  - **Title:** the workspace's name ("deploy"), or "parent › child" for a nested one while that
    fits in 40 characters, else the child's name alone. A workspace deleted before the push is
    built keeps the event's own title.
  - **Body:** for a permission prompt, what it asks: "Claude wants to run ./scripts/deploy.sh
    staging-113443", "Claude wants to edit src/app.ts", "Claude asks: Which runner?". That needs
    Claude's PermissionRequest hook (`kelpi event permission-request`); with only the
    Notification hook the host knows Claude's own words, and the body is those ("Claude needs
    your permission to use Bash"). A command is put on one line and cut at 160 characters, a
    path at 80 from its start. A finished turn is "Claude is waiting for input", an error
    "Claude stopped with an error: …", any other agent notification its own body, with the
    banner's title in front when the body does not already name it ("Codex: Approval requested:
    Bash").
  - **Unchanged:** a program's own OSC notification and a csv save failure are pushed as before,
    with their own title and body: no agent stands behind them, and a csv notice's title is its
    message ("Couldn't save data.csv"). The desktop banners keep the event's words, and the
    `kelpi-<paneID>` tag still makes a newer push for a pane replace the older one.
  - **On a lock screen** a command shows to whoever holds the phone, unless the phone hides
    notification content while locked (Android's "Hide sensitive content", iOS's "Show
    Previews: When Unlocked").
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

The number on Kelpi's Home Screen icon is the Inbox's Needs you count (`badge.ts` `badgeItems`,
the very list the bottom bar's Inbox badge counts: permissions, questions and errors, never a
finished turn), set with `navigator.setAppBadge` and cleared at zero.
The Badging API exists in an installed web app on iOS and iPadOS 16.4+ (it shows once
notifications are allowed); Android has none, its launcher dots the icon for unread
notifications instead. Everything is feature-checked: without the API nothing runs at all.

- **While Kelpi is on screen** the page sets it on every change of the attention model
  (`usePhoneAppBadge`, mounted once by the shell).
- **While it is not**, the service worker counts: a push of a kind that leaves a pane needing the
  person (`agent-notification`, `agent-error`; not `agent-waiting`, the Stop), for a pane not
  counted yet, adds one (`pwa/sw-state.ts` `badgeAfterPush`). The payload carries no count, so
  the worker can only count up: a pane answered at the Mac meanwhile stays counted until Kelpi is
  next on screen. An exact badge would need each push to carry its host's waiting panes. Claude's
  idle reminder also arrives as `agent-notification` and is counted while Kelpi is closed, though
  the Inbox files it under Finished; the payload does not carry the hook's notification type.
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
- **Terminal on this phone** (`settings/PhoneTerminalSection.tsx`), both kept on the phone:
  - **Text size**: B3's phone-local size (`terminal/phone-font-size.ts`, which a pinch also
    writes), with − and + inside 9 to 20, starting from the Mac's size (its ghostty `font-size`)
    when the phone has none of its own. "Use Studio's size" drops the phone's size, so the panes
    follow the daemon again.
  - **Key bar**: Auto (the default), Always or Never (`terminal/phone-key-bar-mode.ts`,
    `kelpi.phone.key-bar`), with a line under it saying what the choice does. See
    [The key bar](#the-key-bar) for what the shell does with it.
  - **Key bar keys** (`settings/PhoneKeyBarEditor.tsx`, one of Settings' own sheets,
    `settings-key-bar`, so Back closes it): the bar's middle for Claude Code, Codex and Shell,
    each arranged on its own. It opens at the kind of the pane Settings came from (Claude Code from
    the Workspaces root). From the top: the three sets; a live preview of the bar at the phone's
    width in raw mode, with the middle outlined; a line saying that Esc and Ctrl, and the arrows
    and Enter, stay where they are; the set's keys in order, each with a drag handle, up and down
    buttons (the accessible way to move one) and a remove button; **Add a key**, every key the
    bar knows that the set does not hold, grouped (keys and modifiers, Control, Symbols, Moving,
    Function keys, Actions), added before the keyboard toggle when that is the set's last key;
    and **Reset Shell to default** (or the set on screen). The row in the Terminal section says
    which sets are the person's own. Kept on the phone; see
    [The key bar](#the-key-bar), "The middle is yours".
- **More.** All settings is the desktop Settings as the phone sheet; Appearance is the same
  sheet opened at its Appearance tab (`PhoneShellActions.openSettings('appearance')`), since
  the phone follows the Mac's theme; About lists this app's version (the origin's: the app is
  the bundle the origin serves) and each host's.
- **Not here:** keep a host awake while an agent waits (the prototype's switch). The daemon
  holds no power assertion to keep.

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
  workspace, Show layout, Rename pane, Close pane, Settings, Add a host, Notifications (Settings,
  where the Notifications section lives). The
  session's own are listed only in a session. **Close pane asks first**: the first choice turns its
  row into "Close …?", the second closes; a new query or a move of the highlight forgets it. The
  row names its pane (the pane is in its id), so when focus moves to another pane while it asks,
  it asks again about that one, and it never closes a pane it did not name.

## New

`create/PhoneCreateSheet.tsx` (DESIGN.md §3.7, prototype Create.dc.html): "What do you want to
do?", then **Agent** (the default), **Terminal** or **Workspace**. The bottom bar's New opens it on
Agent; the Panes popover's + Agent opens it on Agent in this workspace; Search's actions and a
host's own New workspace button open it on their kind (`openCreate(intent)`). It is a large sheet whose chips
and Start sit on the keyboard (its footer is as tall as the part of the keyboard over the panel),
and its kind's field (the prompt, the workspace's name) takes the caret inside the opening tap, as
Search's does; changing kind does the same inside that tap.

### Agent (#454)

A large prompt field, then chips: **on** (host), **group**, **repo**, **in** (where), **agent**
and **profile**, the switch "Send the prompt now" (on by default), and Start. A chip's tap opens
[the kit's picker](#pickers) over New, never the system's dialog: its rows say each host's
status, each group's colour, each repository's folder and each profile's config dir, and a tap on
one picks it and returns to New. Each chip is a 44 pt target round a 36 pt pill, and the row
wraps, so at 393 pt it is three rows with no gap between them but the targets' own
(`create/parts.tsx`). Their defaults (`create/create-model.ts`):

- **Host:** the workspace the sheet was opened for, else the session's, else the host the last
  start went to, else the workspace the phone was last in, else the origin.
- **Group and repo** (where a new worktree lands, and what it is a worktree of;
  `defaultAgentPlace`): in a session, beside the workspace on screen; else where the last start on
  that host went (the group or parent it went to, with the repository it used), while that group
  or parent still exists; else beside the workspace the phone was last in; else the host's most
  recently used repository. "Beside a workspace" is its repository (else the last one used on
  that host, else the first), in the group whose default repository that is (its own group
  first). The Group chip lists No group, every group and every workspace a new one can nest under
  (`placementChoices`, the Workspace kind's Location list), and says "group playground", "group
  none" or "under api". "No repository" is a choice.
- **The two follow each other until each is chosen.** Choosing a group applies its defaults the
  way the desktop sheet does (`groupSheetDefaults`, app-state-core.md §5.5): its repository and its
  worktree switch, unless a repository was chosen by hand (the desktop's `repoTouched`); a group
  with no default repository keeps the repository in effect. Choosing a repository moves the group
  to the one whose default repository it is (top level when none is), unless a group was chosen by
  hand. Nested under a workspace, the parent's group lends its defaults.
- **Where:** a **new worktree from main** (with no repository: a new workspace; in a group whose
  worktree switch is off: a **new workspace in its checkout**, as that group's desktop sheet would
  make it), **this workspace** (offered in a session), or **an existing workspace** of that host.
  Tapping the chip opens its editor: the place (a picker whose existing workspaces wear their
  avatar and group, with a filter once there are more than eight choices), and for a new one its
  name, "Create a git worktree" (with a repository), its branch and "Start from the latest main",
  with the folder git will make. **The editor opens with the keyboard down:** no field takes the caret, a prompt that
  had it gives it up, and the editor scrolls into view. The keyboard it used to raise for the name
  covered the very editor and chips the person had tapped to see (device round 3); the name and
  branch take the caret when tapped.
- **Agent:** Claude Code or Codex, opening on `new-workspace-agent`, the default the desktop's
  sheet uses ("None" reads as Claude Code: this kind always starts one).
- **Profile** (`new-workspace.ts`): `default` first, then the host's `profile` lines, as the
  desktop's Profile picker lists them. The names are the host's settings snapshot
  (`settings.value.profiles`), which the daemon parses from its config on every read and sends
  every client on `welcome` and `settings-changed`: the desktop's own source, so no new verb. It
  opens on the profile of the workspace the phone was last in when one is assigned, else the last
  one a create on that host used, else `default`, each only while the host still defines it (a
  group carries no profile in Kelpi). It is shown only when the host defines a profile beyond
  `default`. An agent in an existing workspace runs under that workspace's profile, so there the
  chip says which and cannot change it, as the Group and Repo chips say that workspace's group and
  repository.

What a start chose is remembered per host (`kelpi.phone.new`, `create/create-memory.ts`): the
host, the repository, the place and the profile, so the next New (the bottom bar's, on a root)
opens where the last one went. A start in an existing workspace chose none of them and changes
none of them.

**Start, new worktree.** One `workspace-create` (`new-workspace.ts`) with the desktop sheet's
fields: `group` or `parent`, `repo`, `worktree`, `branch`, `update_main`, `profile` (left off for
`default`, the daemon's "unassigned", as the desktop sends it), `group_defaults: false`, and the agent fields
built by the desktop's own `agentCreateFields` (`start_agent`, `agent_prompt` only when the prompt
is not blank, `send_prompt` only when the switch is on; wire-protocol.md §6.3, #452). The
workspace and its branch are named after the prompt (`create/create-name.ts`): a slug of its first
four meaningful words, at most 32 characters, filler words left out, camelCase split, a fixed
point of the daemon's git-name sanitizer, and `-2`, `-3` when the name is taken on the host. It
goes where the Group chip says. With the worktree switch off it is the desktop's plain create in
the repository instead (`path`, then `add-repo-association`). The origin switches to it (`focus`);
another host's own window is left alone. The daemon starts the agent and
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
`new-workspace-agent`. Its **Profile** field is the Agent's profile rule as a full-width picker
under Location (the desktop sheet's order), shown when the host defines a profile beyond
`default`; a create remembers its choice for the next on that host. Its three pickers (Location,
Profile, Repository) are full-width fields (`SelectField`) that open the same picker sheet, so
none of New's kinds raises a system dialog.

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
  short (`keyboard.ts`), unless a sheet is open. The dock is told (`keyboardUp`): it steps aside
  while the keyboard is the terminal's, and stays while it is the composer's.

That is the TERMINAL's keyboard. A field in the session's chrome (the composer, or the Text view's
Find) is the other case, and the shell answers it differently (`PhoneShell.tsx`,
`session/PhoneKeyboardSpacer.tsx`). Focus alone says nothing about the keyboard: Android's back puts
the keyboard away and leaves the field focused. So what follows happens only while a software
keyboard is actually up (`keyboard.ts` `useSoftKeyboardUp`: the window shrank, or the visual
viewport's inset is a keyboard's worth), and when the keyboard goes away while the field still has
the focus, the shell blurs the field, the session is back to its normal layout with the toolbar, and
the next back is an ordinary back (the sheet, then the session). A field focused with no keyboard
(a hardware one) is left alone and changes nothing but the key bar (device round 1):

- the toolbar steps aside;
- the terminal's key bar is unmounted, so its keys never type into a pane the person is not typing
  into, and its keyboard padding never fights the field's;
- `PhoneKeyboardSpacer` takes the place of the home indicator's inset under the dock, as tall as
  the keyboard's inset (`useSoftKeyboardInset`, the visual viewport, read on every frame), so the
  field rides the keyboard's top edge. Under `resizes-content` the inset reads zero and the window
  already ends at the keyboard. `visualViewport` is the rule everywhere because iOS ignores
  `interactive-widget` (DESIGN.md 3.4). Not yet checked on an iPhone: iOS may also scroll the visual
  viewport to reveal a focused field, which the inset accounts for but which moves the header.

## The dock

The row between the content and the toolbar that changes with state (`session/PhoneDock.tsx`,
prototype Approve.dc.html and Running.dc.html). It is the same in the Terminal, Chat and Text
views (Chat has no composer of its own, C2).

- **For every terminal pane, agent or shell, it is the composer** (below). Other panes (a markdown
  preview, a web card, a plugin view) have no dock.
- **When the pane waits on a prompt `prompts.ts` can answer, the tray rises over it**
  (`session/PhoneTray.tsx`, the rules in `session/prompt-tray.ts`):
  - a title from the prompt: "Run this command?" for Claude Code's `Bash command` box, Claude
    Code's older `Bash(…)` header or Codex's `$ command` line; otherwise the screen's own question
    ("Do you want to make this edit to grazing.js?"), or, when that is only "Do you want to
    proceed?", the box's header said as a question ("Edit this file?"). Beside it, how long it has
    waited ("waiting 4m", the shared wait clock);
  - the command in mono when the prompt has one: the lines between Claude Code's header and its
    question, less the last (the command's one-line description);
  - every answer, the screen's own words in its order and with its number, each at least 48 pt
    tall, the first filled. A `[y/N]` question is offered as No, then Yes, as the Inbox's row
    offers it, and the prompt's default is the filled one: No for `[y/N]`, Yes for `[Y/n]`, and
    neither when the prompt marks none (Quick replies, above);
  - a **persistent grant** ("don't ask again", "allow all … during this session", "always") is
    outlined dashed and says what it allows, from its own words and the place: "Allows every
    node --test command in paddock-api." The place is the directory Claude Code names in the
    answer when it names one, else the last folder of the pane's working directory, else (at the
    home folder) the workspace's name. It takes two taps: the first turns it amber, "Tap again to
    allow always", which goes back after 4 s; another answer, a new reading of the prompt, or
    another pane's wait (the tray is keyed by it) disarms it;
  - after a tap the chosen answer is marked, the rest dim, and the tray says "Sending…", then
    "Sent". It goes when the screen moves on: the pane stops waiting (its prompt entry is dropped),
    or the prompt read again 1.5 s later is another one;
  - a refusal because the screen moved says "The prompt changed. Check it again." and reads it
    again, buttons down meanwhile (`prompt-capture.ts`);
  - 0.9 s and 2.7 s after the tray appears it reads the prompt again, quietly (`refreshPrompt`): a reading
    taken before the phone attached the pane (the Inbox's, or one taken as the session opened)
    predates the resize the attach makes, which moves the screen's revision, and without this the
    first tap after opening a waiting pane was refused as `SCREEN_CHANGED` (seen on the sandbox).
    It takes the new reading only if the revision moved, and only over the very entry it set out
    to refresh, so it never overrides an answer in flight, a re-read, or a failed answer. Two
    timed looks are a guess at when the attach's resize has landed; a resize later than that
    still costs one "The prompt changed";
  - `prompts.ts` keeps up to 16 question lines (it kept 8), so a multi-line command keeps its
    `Bash command` header. The command's last line is dropped as its description only when it
    reads as prose (a capital, then lower case, a space, no shell operators), and Claude Code's
    "Permission rule … requires confirmation" note is not part of the command;
  - an answer that got no reply at all (a timeout, a dropped link) is never offered again for this
    wait: the tray says "No answer from the host. Check the terminal before answering again." with
    no buttons, and the composer stays hidden too, because the menu may still be up.
- **Typing into a permission menu is never offered.** While the tray is up the composer under it is
  hidden and `inert`, so nothing can be typed or sent into the menu (a menu acts on keys: a `y`
  typed there answers it, and the Enter after a pasted message confirms the highlighted answer).
  While the pane waits and its screen has not been read as something other than a menu (before
  the first reading lands, while it is read again, or after a reading failed), the composer stays
  usable but holds Send and every key that goes to the pane ("Reading the screen before anything
  is sent…"). The prompt is read for the shown pane even in a muted workspace, which attention
  leaves out: muting quiets the Inbox, Next and the badge, and a muted agent's menu is still a
  menu. One gap stays: a host from before #390 reports no revision, `prompt-capture.ts` offers
  its menus no buttons, and the dock cannot tell such a menu from a finished turn.
- **The tray moves nothing.** It is drawn OVER the content box, rising from the dock's bottom edge,
  and the composer under it keeps the height it had (`visibility: hidden`, its last height held).
  Answers appearing in a row that was not there would shrink the terminal under the prompt; a phone
  that owns the pane's size would resize its PTY, the agent would redraw, and the first tap would
  be refused as `SCREEN_CHANGED`. The composer therefore stays mounted under the tray rather than
  coming and going, and the row's height never depends on whether something is asked.
- **"No, and tell Claude what to do"** sends its key and, in the same tap, gives the composer the
  focus (iOS raises the keyboard only inside a tap). The composer holds its Send ("Waiting for
  Claude to leave the prompt…") until that answer's prompt entry stops sending: the pane stops
  waiting, or the prompt read again is not a menu. The hand-off holds through that re-read (which
  shows the old prompt while it reads), so the field keeps its focus; a re-read that carries "The
  prompt changed" means the key was refused, and the tray comes straight back.
- **The engine does not take the composer's caret.** A terminal engine focuses its own textarea
  as it opens (§N35), and a phone keeps that grab for the shown pane, since a tap would have put
  the caret there. When a chrome field held the caret as the engine opened (the composer, focused
  by "Reply to Claude" a moment before the engine finished loading), the grab is undone and the
  caret goes back to the field (`app/pane-focus.ts` `engineGrabTookChrome`). Otherwise the reply
  went into the terminal as raw keys. A desktop window's claims are unchanged.
- **`autoFocusComposer`**: the shell's `openItem(item, { autoFocusComposer: true })` (and
  `openPane`'s same option) opens the session with the composer focused, for an Inbox card's
  "Reply to Claude" (task B1). The shell keeps the request for that host and pane until the dock
  has offered the focus, then forgets it, and forgets it on any other open and on the way back to a
  root. A tray up over a prompt keeps the field hidden, and the request is spent without focusing.
  On iOS the keyboard rises only if the focus lands inside the card's tap, so a session whose pane
  arrives later than the tap gets the focus without the keyboard.

## The composer

`phone/session/PhoneComposer.tsx`: the session dock's text field (DESIGN.md 3.4), mounted by the
dock for every terminal pane; the phone lab also shows it (below).

- **The field** is a real textarea, 16 px so iOS does not zoom, growing from one line to six and
  then scrolling. Return is a newline (`enterkeyhint="enter"`) and Send sends; ⌘↩ or ⌃↩ sends from
  a hardware keyboard. For an agent it is a prose field (`autocapitalize="sentences"`, autocorrect
  and spellcheck on, so dictation works); for a shell it is a command field with all three off.
  The placeholder says who it talks to: "Reply to Claude", "Message Codex", "Run a command".
- **Sending** pastes the text with `pane-send` and `bare`, then presses Enter 30 ms later with
  `pane-send-key enter`. It does not use one `pane-send` that pastes and presses Enter in the same
  daemon turn. The bundled `kelpi-agentic` skill warns that with a bracketed-paste TUI the Enter
  from one `pane send` is "intermittently captured inside the paste envelope", so the message lands
  without being submitted. Claude Code does the same split itself: when it types a reply into
  another Claude Code's PTY it writes `ESC[200~text ESC[201~` and then `\r` 10 ms later in a
  separate write (read from the installed 2.1.332 binary). Trailing blank lines and spaces are
  dropped before sending.
- **While the agent works** (the pane is `running`) the trailing button is **Stop**: Esc for Claude
  and Codex, ⌃C for a shell. Once the field has text, **Steer now** and **Queue** appear under it
  (prototype Running.dc.html), with what Queue means under its button: "Claude reads it at its
  next step" ("Codex …" for Codex, "The running command gets it" for a shell).
  - Queue sends at once, exactly like Send. Claude Code accepts typed input while it works: Enter
    puts the message in its command queue and shows it under the input ("Press up to edit queued
    messages"). It does not always wait for the end of the turn: the binary consumes queued prompts
    with the reason `absorbed_mid_turn` and attaches them as `queued_command`, so Claude can read a
    queued message at its next tool round. That is why the button is "Queue" and not the
    prototype's "Queue for next turn". A queued message that is absorbed and then interrupted
    shortly after is put back in the queue (`requeueIfInterruptedWithinMs`). Codex gets the same
    sentence; how Codex takes a message typed mid-turn was not checked against a running Codex.
    Nothing here was tried against a running agent.
  - Steer sends the stop key, waits until the pane leaves `running` or 1.5 s pass, then sends.
    Claude Code runs no hook when it is interrupted (its Stop hook skips user interrupts, and
    agent-lifecycle.md §5.1 already treats a missed `stop` as an interrupted agent), so a Claude
    pane stays `running` and the wait is the full 1.5 s. Esc takes effect at once, so the
    message arrives at Claude's "what should Claude do instead" prompt. If messages were queued,
    Claude Code moves them back into its input when it is interrupted (`input_queue_pop_to_edit`),
    and the steer text joins them there.
- **Never lose text.**
  - The draft is written to `localStorage` on every change (`kelpi.phone.composer`, keyed by host
    key and pane id), because iOS kills a backgrounded Home Screen app without a `pagehide`. The
    store keeps at most 100 panes, dropping the least recently used.
  - A send writes the text down as `sending` before the field empties. A page that dies mid-send
    comes back with the text in the field and "Kelpi closed while this was sending. Check the pane
    before sending it again." A composer mounted again for the same pane while this page still
    has the send in flight (the shell swapped views) waits on that send instead, and then shows
    what it came to, so the text is never offered twice. A second tap on Send before the first
    has settled does nothing.
  - If the host refuses the paste, nothing was typed: the text goes back in the field, ahead of
    anything typed since, with the reason under it.
  - If the paste gets no answer (a timeout or a dropped link), the text goes back too, with "It may
    have reached the pane, so check before sending again".
  - If the paste went in but its Enter failed, the text is in the pane's input, unsent. It does not
    go back in the field, because sending it again would type it twice. The dock says so and offers
    **Press Enter**.
  - The reason a send failed is kept with the pane's record until it is shown, so a person who
    moved to another pane mid-send sees it on coming back, instead of text that silently
    reappeared.
  - Nothing is sent, and no key is pressed, while the host's link is down: the composer says "Not
    connected to the host. Nothing was sent." and keeps the text. The connection queues a command
    sent while it reconnects and flushes it when the link returns, even after the command has
    timed out, so a paste sent then could arrive after its text was handed back, and a second
    Send would type it twice. (The connection layer could drop a queued command when it times
    out; that is outside this change.)
- **History.** The last 20 messages sent to each pane (consecutive repeats kept once). ↑ in the
  accessory row, or the ↑ key on the first line of an empty field, recalls them newest first, and
  ↓ walks back to an empty field. ↑ never replaces text the person typed: it only acts on an empty
  field or on an entry it recalled that has not been edited.
- **⌨** leads the field's row ("Type into the terminal", `onKeys`, when the shell offers it): raw
  mode ([One way to type](#one-way-to-type)). It replaced the accessory row's Keys key.
- **The accessory row** shows while the field has focus AND a software keyboard is up (device round
  1: a field Android's back left focused shows none): Esc, ⌃C, ⇧⇥, `/`, `@`, ↑. Esc and ⌃C go to
  the pane with `pane-send-key`. `/` and `@` go into the draft at the caret. Every key keeps the
  field focused, so a tap does not drop the keyboard. ⇧⇥ is the daemon's `shift-tab` named key
  (`ESC [ Z`, wire-protocol.md §5.6), so it works with the Text view on and no terminal attached. A
  daemon from before that key answers "unknown key", and only then does ⇧⇥ write `ESC [ Z` to the
  pane's PTY stream, which works only while this page has the pane attached (the Terminal view);
  otherwise the composer says "Open the Terminal view to send ⇧⇥". (A `pane-send` of `ESC [ Z`
  would lose its ESC to the paste filter.)
- **Holding the send** (`holdSend`): the field stays usable but Send, Queue, Steer, ⌘↩ and every
  key that goes to the pane (Esc, ⌃C, ⇧⇥, Press Enter) do nothing, and the reason shows where a
  notice would; `/`, `@` and ↑ still edit the draft. The dock holds it after "No, and tell Claude
  what to do" until the agent has left its menu, and while a waiting pane's screen is unread.
- **Props**: `runtime` (the host's), `hostKey`, `paneID`; optional `agentKind` and `status`
  (read from the runtime's store when left out), `autoFocus`, `onSent`, `onFocusChange`,
  `holdSend`, `writeRaw` (⇧⇥'s fallback), and test seams `memory` and `sleep`.
- **Photos and files** (phase 2): for an agent pane, `+` (Photos or Files), a pasted image, chips
  over the field, and the paths ahead of the words when the message is sent. [Photos and
  files](#photos-and-files) has the rules.
- **Code**: the rules are plain modules with their own tests: `composer-send.ts` (layout, stop
  key, the send sequence including Steer, photos and files), `composer-memory.ts` (drafts and their
  attachments, in-flight sends, history storage), `composer-history.ts` (the ↑ walk).

## Photos and files

Phase 2 (kelpi-docs `mobile-ui-rebuild/phase2/CHAT-VIEW.md` §3.5, §5.5 and §8, tasks T7 and T9; C2
and C9): the composer of a Claude Code or Codex pane takes photos and files, which go to the pane's
host at once, and a message carries their paths ahead of its words. The code is `phone/attach/`,
wired into `PhoneComposer.tsx`; Chat and Terminal share it, as they share the composer.

- **The `+`** sits between ⌨ and the field for an agent pane (`composer-send.ts` `ATTACH_AGENTS`:
  Claude and Codex; a shell has none). A tap opens a small sheet of the app's own (the kit's
  `PickerSheet`, sheet `phone-attach-menu`, a level of the phone's stack so Back closes it) with two
  rows:
  - **Photos** opens the system's photo picker (`<input type="file" accept="image/*" multiple>`):
    on an iPhone its menu offers Photo Library, Take Photo and Choose File; on Android, the photo
    picker. Every photo is prepared (below).
  - **Files** opens the system's file picker (`<input type="file" multiple>`, no `accept`), so
    Android's own picker can choose anything: a PDF, a text file, a zip. An image chosen here goes
    through the photo pipeline when it decodes; one that will not decode on the phone (a HEIC on
    most Android browsers) is sent as a file, unchanged, metadata and all, and its chip says "As a
    file". Anything else is sent as a file, unchanged, an SVG included (a drawing's source, which
    an agent reads as text).

  The sheet is drawn in `document.body`, over the whole screen whatever the dock is doing; the `+`
  never takes the focus, and the field lets it go while the sheet is up (the composer does not
  claim the focus the sheet took, so the shell's toolbar comes back), so the sheet gives nothing
  back to a field when it closes. A system Paste of an
  image into the field (a `paste` event with files and no text) becomes a photo too. Ten
  attachments at most in one message, photos and files together ("Up to 10 photos and files go in
  one message").
- **Prepared on the phone** (`attach/prepare.ts`), before a photo leaves it:
  - **Size.** Scaled to at most **1568 px on the long edge**, re-encoded as **JPEG at 0.85**, a
    screenshot included (a transparent PNG is laid on white). An image costs a model about
    `width × height / 750` tokens. Claude's high-resolution models read up to 2576 px and 3.75 MP,
    and older ones scale anything over 1568 px down, so a 12 MP photo at 1568 × 1176 is about 2,460
    tokens instead of about 4,800, on every turn it stays in the conversation, and half the upload.
    Codex's models read a high-detail image at most 768 px on its short side.
  - **Orientation, then no metadata.** The photo is decoded as the browser draws it, turned
    upright where the decoder did not (checked from the sizes, and for flips by a two-pixel probe:
    `decoderOrients`), drawn into a canvas and encoded. A canvas holds pixels, so the file carries
    no EXIF: no GPS position, no camera, no time. `attach/jpeg.ts` `stripJpegMetadata` then walks
    the result and drops every APP segment but a JFIF header, and every comment (EXIF, XMP, ICC,
    IPTC, MPF), so that holds whatever a browser's encoder writes; `jpeg.test.ts` proves it on a
    fixture with GPS tags, and the lane step below on the file the host wrote.
  - A thumbnail (160 px, at most 20 KB as a data URL, stripped as well) for the chip and the
    chat's bubble.
- **A file is not prepared**: its bytes are read as they are (`attach/kinds.ts` says what kind it
  is, from its type, else its extension: PDF, text or code, a table, an archive, an image sent as a
  file, or anything else). One over **25 MB** (the host's limit) fails at once on its chip, "This
  file is 31.2 MB. Files up to 25 MB can be sent.", with nothing to retry.
- **Uploaded at once** (`attach/attachments.ts`), on the pane's own host, typing nothing:
  - a photo with `paste-image`, `mime: "image/jpeg"` and `type: false` (socket-handlers.md §15.7),
    which writes `os.tmpdir()/kelpi-clipboard-images/phone-<uuid>.jpg`;
  - a file with `upload-file` (socket-handlers.md §15.7a), which writes
    `os.tmpdir()/kelpi-phone-files/<uuid>/<safe name>`: a folder of its own each, so the agent sees
    the name the person knows the file by (`Gate survey.pdf`), made safe (the base name only, no
    control characters, no leading dots, at most 120 bytes), the file 0600 and its folder 0700.

  Both land in the daemon's temp folder (C9: as ⌘V on the Mac does, so nothing appears in the
  workspace or in `git status`) and answer the path. One upload at a time across the page.
  Progress is real: how much of the command's one large frame has left the phone
  (`KelpiConnection.bufferedAmount`), held short of 100% until the host answers. The command's
  deadline is 30 s of silence plus 25 KB a second. A Mac whose Kelpi is from before files answers
  `unknown command`, and the file's chip says "This Mac runs a Kelpi from before file attachments.
  Update Kelpi on the Mac to send files."
- **Chips** over the field (mockup 07), in the order they were attached:
  - a photo is its thumbnail, 58 pt square;
  - a file is as tall and wider: its kind's icon on a tile (`attach/FileKindTile.tsx`), its name,
    and "PDF · 1.2 MB" (or "As a file · 2.1 MB" for an image sent unchanged).

  Then "…" while preparing or waiting, a percentage and a bar while uploading, a green ✓ once the
  host has it, and a red wash with Retry when it failed (the reason under the field). ✕ removes a
  chip (a 44 pt target round a 20 pt circle; "Remove photo 1", "Remove Gate survey.pdf"). The line
  under the field says "Sent to Studio · Claude gets the paths", "Uploading to Studio…", or why a
  photo or a file did not upload.
- **Send waits** while any upload is unfinished or failed: Send, Steer and Queue are disabled, and
  ⌘↩ says what is holding it ("Wait for the files to upload.", "A file did not upload. Retry it or
  remove it first."). Attachments with no words can be sent. A working agent with attachments and
  no words shows Steer and Queue.
- **The send** (`composer-send.ts` `deliver`): each attachment's path in the chips' order, photos
  and files alike, shell-escaped, as its own `pane-send` paste 30 ms apart (the space between them
  leads the next paste); then the words; then Enter, 30 ms later. A pane that does not attach
  images receives `<path> <path> <text>`. Claude Code 2.1.337 (read from the binary) turns a paste
  that is nothing but an image path (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`) into an attachment,
  `[Image #1]`, reading the file asynchronously; an Enter that arrived before that read finished
  would submit the message without the picture. Any other path stays text in its input, and the
  agent reads the file when it acts on the message. So the send waits for pictures only: before
  anything that is not a picture's path (a file's path, or the words) it reads the pane's screen
  (`pane-capture`) until it shows the pictures pasted so far as `[Image #N]`, at most 2.5 s (0.8 s
  with no screen to read), so a picture read late never lands after what follows it. A message of
  files alone does not wait at all. Codex 0.172 attaches a pasted image path the same way and draws
  `[Image #N]` at once. A paste refused after a path went in counts as partly typed: words and
  attachments come back with "Part of this message reached the pane. Clear its input before sending
  again."
- **Claude may ask before it reads a file.** In its default permission mode, Claude Code asks for
  permission before reading a file outside its project, and the temp folder is outside every
  project. A pasted picture is attached as `[Image #N]` without asking (Claude reads it itself, as a
  paste), but for a file the agent's first Read of the path can stop on a permission prompt, which
  Chat shows as the amber card above the tray. Allowing it once, or for the session, lets the
  agent read it. Codex reads files under its own sandbox rules.
- **Chat** draws the sent message at once (`SendingBubble`): the photos' thumbnails, then a file
  chip for each file (its icon, its name, its size), then the words. The transcript's prompt for it
  reads `[Image #1] text` for a picture, and names each file's path on the host as it was pasted
  (`…/kelpi-phone-files/<uuid>/Gate\ survey.pdf`); matching sets both aside (`chat/sends.ts`
  `promptWords`). `PromptBubble` draws such a prompt (`promptParts`): the pictures, a file chip for
  every upload path the words name (`kelpi-phone-files/<uuid>/<name>`, and a photo's
  `kelpi-clipboard-images/phone-<uuid>.jpg` where no picture is drawn for it), then the words with
  the placeholders and the paths taken out, so a long `/var/folders/…` path is never shown. A chip
  knows the file's size when this phone sent it (`attach/kinds.ts` `rememberUpload`, for the page's
  life). Find and Copy all read what is drawn (`shownPromptText`): each chip's name on a line of its
  own, then the words; the size is drawn from `data-size` by CSS, never as text, so Find's matches
  and the bubble's text agree. The paths are found by the folder's name and read outwards, never by
  a pattern that backtracks, so a prompt that is one long token stays quick.
- **Never lost.** The draft's record (`composer-memory.ts`, `kelpi.phone.composer`) keeps each
  attachment's id, kind (`photo` or `file`), name, type, size, a photo's thumbnail and, once
  uploaded, its path (a record from before files has no kind and reads as photos); a send writes
  its attachments down with its text and a failed send puts both back. The bytes, a prepared photo
  or a file as it is, wait in cache storage (`attach/photo-cache.ts`, cache `kelpi-attach`) until
  the host has them. Leaving the session keeps the chips and their uploads running (the set lives
  in the page); a reload shows uploaded chips as they were and restarts the others from the cache;
  one whose bytes did not survive says "Kelpi closed before this photo was uploaded. Remove it and
  attach it again." ("this file" for a file). A removed or sent attachment's file stays in the
  host's temp folder, as the Mac's pasted images do (macOS clears its temp folder of files nobody
  has opened for three days).
- **Shared from another app** (Android; iOS has no share target for web apps, so there a person
  taps `+`). The manifest's `share_target` (`pwa/manifest.ts`) is a POST of `multipart/form-data`
  to `/share-target`, files of any type (`accept: ["*/*"]`) under `photos` (the field kept its name
  from when only photos were taken: an installed app's share target is the manifest Chrome last
  read, and a renamed field would lose a share until Chrome reads it again). The service worker
  answers it (`pwa/share-target.ts` `receiveShare`, called first in `sw.ts`'s fetch handler): at
  most ten files, none empty and none over 80 MB, each kept in cache storage `kelpi-share` with a
  record naming them and their types, then a 303 to `/#kelpi-share=<id>`. The shell
  (`attach/use-share.ts`) reads the shares on load and whenever the app comes back on screen and
  opens **Attach to…** (`attach/PhoneShareSheet.tsx`, sheet `attach-to`), titled by what was shared
  ("Attach 3 photos to…", "Attach 1 file to…", "Attach 2 photos and 1 file to…"): a picture of each
  photo and a tile with the name of each file across the top, then the Claude and Codex panes on
  every host with a live link, the ones waiting for the person first and the pane last opened on
  this phone next (`kelpi.phone.last-agent-pane`). A tap puts them on that pane's draft, already
  uploading, each by what it is (an image prepared as a photo when it decodes, anything else sent
  as it is), and opens its session. Closing the sheet drops the share; one never answered is
  offered again, and dropped after a day. Anything that goes wrong in the worker lands at
  `#kelpi-share=failed`, and the sheet says "Kelpi couldn't keep what was shared"; a share POST that
  reaches the daemon (no worker in control) is answered the same way (`ws/http.ts`, a 303 to
  `/#kelpi-share=failed`). Chrome updates an installed app's share target when it next reads the
  manifest, which can take a day; until then Kelpi is offered for images only.
- **What the agents do with it** (§8, checked in a sandbox: a throwaway HOME and config dir, a
  dummy API key, the installed binaries, this exact paste sequence):
  - Claude Code 2.1.337 shows each path as `[Image #N]` at once, and its transcript's prompt is a
    `user` record with `imagePasteIds`, a text block `[Image #1] [Image #2] Which way…` and one
    base64 `image` block per photo, then an `isMeta` record `[Image: source: <path>]`. T1 draws it
    as a prompt with the pictures (served from the transcript like any pasted image) and ignores
    the meta record.
  - Codex 0.172 shows `[Image #N]` too. Its rollout has the pictures twice: inline as
    `input_image` data URLs in the user `response_item`, and as `local_image` paths in the
    `UserMessage` item, which is the one T1 reads. The transcript image route never serves a path
    (T4), so the reader points each `local_image` at its picture in the `response_item`
    (chat-transcripts.md §4), and Chat draws Codex's prompt with the photos, served from the
    transcript as Claude's are. Codex stays in `ATTACH_AGENTS` for C4's device check.
  - A file's pasted path stays text in both agents' input; the prompt in the transcript names it as
    it was pasted.
  - Still for a device: an iPhone's picker handing over JPEG or HEIC, an image paste reaching the
    field in a Home Screen app, Android's file picker and share sheet with a PDF, and both agents on
    the owner's real sessions.
- **The lane steps.** `phone-chat-attach` picks a synthetic 4032 × 3024 photo, stored sideways
  with EXIF orientation 6, a maker and a GPS position, into the photo input, and asserts the chip,
  the file the host wrote (1176 × 1568, upright, no EXIF or GPS, mode 0600), `<path> <text>` in the
  pane, and the sent bubble's thumbnail. `phone-chat-attach-files` taps `+`, then Files (the system's
  chooser, intercepted and answered with a synthetic PDF named with a space and a synthetic text
  file), and asserts the two file chips, the files the host wrote (`kelpi-phone-files/<uuid>/<name>`,
  the bytes unchanged, 0600 in a 0700 folder), `<path> <path> <text>` in the pane with no wait for
  pictures, the sent bubble's file chips, and the transcript's prompt drawn as file chips with no
  upload path in the chat's text.

## One way to type

Device round 1, the owner's "Composer only, Keys toggle": the composer is where you type, for
agents and shells, and the terminal takes keys when you ask (`session/typing-mode.ts`,
`terminal/phone-typing.ts`). There are two ways to ask: the composer's ⌨, and (the owner,
2026-12-01, "Switch to raw keys") a plain tap on the terminal.

- **Compose mode**, every terminal pane's default. The shell marks the session's content box
  `data-phone-typing="compose"`, and `TerminalPane` on a phone reads it where the engine took the
  caret on its own: the engine's grab as it opens is undone (`phoneGrabTookChrome`), C9's hand-over
  between panes does not fire, and the engine's own `touchend` focus never sees a tap.
- **A plain tap on the terminal is ⌨.** The pane raises `PHONE_TYPING_REQUEST_EVENT` on itself and
  the shell answers it with the same `enterRawMode` ⌨ calls, synchronously, so the mode is committed
  and the caret is on the engine inside the tap's `touchend`. That is the only focus that raises a
  phone's keyboard. A tap is a contact that never moved more than 8 px (the platform's own slop)
  and lifted before 500 ms. Tapping a web link offers **Open** and **Copy link** over the terminal
  even when the key bar is hidden.
- **What never switches a mode or raises a keyboard**, in either mode: a drag (or wheel reports
  to an application that asked for the mouse), its momentum, **the touch that stops a fling**, a
  long press and its selection, a double tap's word, the pinch, and a tap over a TUI that asked
  for the mouse (the application receives the click only if the daemon confirms a non-link).
  The touch that stops a fling is the one the owner's report found ("after any time you scroll
  it brings back the keyboard"): it used to
  end as a tap. It is now the scroll's from its first event, as a platform scroll view's is
  (`terminal/touch-scroll.ts`, "The touch that stops a fling"). The first tap of a double tap
  cannot be told from a tap when it lifts, so it acts; the second, which selects the word, puts
  back what it did (compose again, or the keyboard down again).
- **Raw mode**, from ⌨, the tray's Keys or a tap. In one tap the Terminal view comes back if Text
  was on, the mode is committed, and the caret goes to the engine, so the keyboard comes up. The
  dock (composer and tray) steps aside, the key bar shows with **Done** (a check, named Done for a
  screen reader) after Enter, and Android's shorter window takes the toolbar away while the
  keyboard is up (iOS's keyboard covers it, and the bar rides the keyboard). Done blurs the engine,
  the keyboard goes down and the composer is back. With the keyboard put away (Android's back, or
  the bar's Hide) the pane stays raw, so a menu can still be answered with arrows and Enter. A
  scroll never brings the keyboard back; a tap on the terminal does (a textarea that kept the
  caret is let go and taken again inside the tap, as the bar's Show does), and so does Show. With
  the keyboard up a tap is the engine's, and moves no caret. The keyboard toggle stays at the end
  of the middle: Hide puts the keyboard away and stays raw, Done leaves raw mode.
- **Remembered per pane** on the phone (`kelpi.phone.typing-mode`, a list of `host/pane` keys, at
  most 100), so a pane left in vim reopens raw, whichever way it got there. The Text view is always
  compose; the layout grid has no composer and no mode, and a tap there raises the keyboard as
  before.
- **The tray.** While a prompt's tray covers the composer, its foot offers **Keys**, which enters raw
  mode (so does a tap on the terminal). The tray stays until the prompt is answered: raw mode hides
  it with the dock, and Done brings it back while the prompt still waits.

## The switcher

Device round 1, the owner's "Swipe pill + grouped list": quickly switching between workspaces, and
understanding their groups, is what the pill and its sheet are for. The panes of the workspace on
screen are one level down (the owner's "G with the swipe header", 2026-12-11): the toolbar's Panes
button and its popover, and a sideways swipe on the header. They were the sheet's "This workspace"
chip row, which was often scrolled off the top of the sheet.

- **The pill** (`session/PhoneSessionToolbar.tsx`): two lines (device round 3). The group is the
  small one on top (11.5 px, semibold, dimmed) with a mark in its colour; the workspace's name is
  under it in bold, as before. Each line truncates on its own, so a long workspace name no longer
  cuts the group to "pad…" (round 1's one line, "paddock › web: map page", did). A workspace in no
  group shows its name alone, centred. The two lines fit the pill's 44 pt with 5 px to spare above
  and below, so neither the pill's target nor the toolbar's 52 pt changed. Its label still reads the
  path ("paddock › web: map page. Switch workspace; …"). The pill sits inside the toolbar's 12 px
  sides, above `PHONE_BOTTOM_GUTTER`, and takes what the row leaves (127 pt at 360 wide beside
  "Next 3", where each line truncates). The pane dots are gone: panes are the Panes button's.
- **A long press on the pill** (half a second held within the swipe's 12 px slop, or a
  right-click) opens the workspace's actions as a card right above the toolbar, its caret on the
  pill, over a scrim, like the Panes popover (`session/PhoneWorkspaceCard.tsx`): the avatar, the
  name and "group · host", then New agent here, Rename, Mute or Unmute and Delete workspace in red
  (the list's rows less Open). It is the `workspace-card` sheet, one history entry: Back, the
  scrim, Escape and its close each close it. A move past the slop cancels the press, so a swipe
  stays a swipe; a press that fired abandons the swipe under way and is never also a tap; Android
  ticks `navigator.vibrate(10)`. The pill sets `-webkit-touch-callout: none` and `user-select:
  none`, so iOS draws no callout and selects nothing. Its label ends "; long press for its
  actions". Only offered when the host on screen is known.
- **A sideways swipe on the pill** (at least 40 px, mostly horizontal, decided on release so a tap
  stays a tap, and never one that starts within 24 px of either edge of the screen, where the
  system's back and forward gestures live) flips to the next (left) or previous (right) workspace
  on the same host in sidebar order (`sidebarWorkspaceOrder`: groups and nested children flattened
  as the desktop shows them), opening its focused pane exactly as its row would. While the finger
  moves and for a second after, an overlay over the toolbar says where: "paddock › web: map page",
  "3 of 7" and what it is doing, and a polite live region reads it once the finger lifts. At either
  end nothing wraps: the pill bumps and says First or Last. Android ticks `navigator.vibrate(8)`
  (feature-checked; iOS has none). Under reduced motion the pill does not slide or bump; the
  overlay still shows. The pill and the header share this one gesture (`session/side-swipe.tsx`).
- **The sheet** (`switcher/PhoneSwitcherSheet.tsx`), from a tap on the pill:
  - **Recent**: the last five workspaces this phone opened, across hosts, newest first, the one on
    screen left out. It is Search's own record (`search/recents.ts`, `kelpi.phone.recent`), not a
    second one. Each chip has the avatar, the name and a status dot, and one tap goes back (to the
    pane it was left on), so two workspaces are one tap apart;
  - **All workspaces**: `workspaces/PhoneWorkspaceList.tsx`, the Workspaces root's own list, with a
    section per host only when there is more than one, group headers with colour, name and counts,
    folds shared with the root, rows with avatar, name, branch and a status word or how long ago,
    the current workspace marked (and its folded group too) and scrolled into view as the sheet
    opens;
  - the field at the foot opens Search, as before.
- **The Panes button** (`session/PhoneSessionToolbar.tsx`), 52 by 44 between the pill and Next: a
  2×2 grid glyph and the workspace's pane count (every tab's), always there in a session, even with
  one pane (the popover is where + Agent and Layout live). An amber dot on it when a pane of this
  workspace OTHER than the one on screen needs the person: the attention model's `needsYou`
  (`attention.ts`), what the Inbox lists and badges and Next counts. Its label says it ("Panes in
  mobile-ui, 5, 1 needs you").
- **The Panes popover** (`session/PhonePanesPopover.tsx`), from the button: a card right above the
  toolbar with its caret on the button, at most half the viewport tall, over a scrim that covers
  everything above the toolbar. It is drawn inside the toolbar, so the toolbar stays in reach: Back
  there is one step back (it closes the popover first), the pill opens the switcher in its place,
  and the button closes it again. It is a level of the stack (the `panes` sheet), so it owns one
  history entry and the system's Back closes it; a scrim tap, Escape and picking a pane do too.
  - **The label row**: "mobile-ui · 5 panes", then **Layout** (the layout grid) and **+**, which
    shows + Agent, + Terminal, + Tab and, where the host on screen can read them, Services. What +
    opens takes the popover's place.
  - **Tabs**, with more than one: a pill per tab in the tabs' own order, never reordered, this tab
    selected as it opens and lit where it stands, the
    others dashed, each with its pane count and the needs-you dot when one of its panes (other than
    the one on screen) needs the person. A pill FILTERS the grid; it switches no tab, so looking
    costs nothing. Its long press opens the tab's actions.
  - **The grid**: two columns of 52 pt tiles, the pane's type glyph, its name (`naming.ts`) and a
    status word in its kind's colour: "needs you", "working", "your turn", "idle 4m" (the
    workspace rows' words, `workspaces/describe.ts`, and the attention model's kind, so no screen
    is read for it; `session/workspace-panes.ts`). A pane that needs the person is tinted in its
    kind's colour. The pane on screen is the filled light tile, "Here · working". A tap shows the
    pane, selecting its tab first when that is not the tab on screen; a long press opens its tab's
    actions. Many panes scroll inside the card.
- **A sideways swipe on the header** (`session/PhoneSessionHeader.tsx`) steps to the previous or
  next pane of this workspace: tabs in their order, each tab's panes in layout order
  (`workspacePanesInOrder`, the popover's order), and a step into another tab selects that tab.
  The pill's rules, all of them: 40 px, decided on release, never from the screen's edges, an
  overlay under the header while the finger moves and for a second after ("Codex, 2 of 5, needs
  you", with the tab first when there is more than one, "tests › Terminal"), a polite live region,
  a bump and First or Last at the ends with no wrap, the tick on Android, and no slide under reduced
  motion. The glyph and the name slide; the Chat and Terminal toggle and ⋯ stay put, and the click a
  swipe's lift becomes never reaches either of them. None in the layout grid, which shows every
  pane at once.

## Reading the pane: Find, Copy, Select

Device round 3 (owner, 2026-12-01): **there is no view toggle.** The header used to offer a terminal
pane as Terminal and Text (the prototype's `>_` and `Aa`), and on the owner's phone the two looked
the same but for the colours. They were right: the phone claims the pane's size when it opens it
(D1), so the terminal is already phone-width and Text had nothing to reflow, and Claude Code and
Codex wrap their own paragraphs, so agent output never reflows either. What Text is still for is
what a terminal canvas cannot do on a phone, so those are now the pane's first actions (⋯, in
`PhoneShell.tsx`'s `menuItems`; `session/session-view.ts` has the rule), for a terminal pane, agent
or shell, and for no other kind:

- **Find…** opens the Text view with Find's field open and focused. The view mounts inside the tap
  (`flushSync`), so the field takes the caret where iOS allows the keyboard to come up. Finding was
  the errand, so Find's own Done (or Escape) goes straight back to the terminal.
- **Copy last output** copies without opening anything (`session/copy-output.ts`): it reads the
  pane with the Text view's two captures, applies the same rule, and says what happened in a toast
  for 3 s ("Copied the last output · 2 lines", "Copied the screen", "Nothing to copy · This pane has
  no output yet. The clipboard is unchanged.", or why it could not). The clipboard write starts
  inside the tap with the text still a promise (`ClipboardItem`, which Safari needs for a write
  that follows a round trip), and falls back to `writeText` once the text is read (Chrome on
  Android allows that) or to `execCommand('copy')` on a page that is not a secure context.
- **Select text** opens the Text view for the system's own selection, with a hint for 3 s ("Touch
  and hold the text to select it."). No field takes the caret, so no keyboard comes up.

**The Text view is a temporary mode, not a place.**

- It is a `text` entry right above the session in the phone's stack (`nav.ts` `navWithText`, which
  names the pane it reads), so it is ONE history entry: the menu's entry becomes the view's, and the
  system's Back returns to the terminal. ‹ in the toolbar does the same, as it does for the layout
  grid ("Back to the terminal").
- **Done**, pinned at the end of the view's tool strip (outside the tools' own sideways scroll, so
  it is never scrolled off a 393 pt phone), returns to the terminal. A Find opened from the strip
  closes back to the strip.
- Leaving the session drops it with the session, and showing another pane (a Panes tile, a swipe
  on the header, a flip of the pill, Next, a pane closed under it, the desktop moving focus) is the
  terminal at once; the
  shell then lets the entry go so Back does not land on a view that is gone. ⌨ from the Text view
  brings the terminal back first, so raw typing has a terminal to type into.
- Nothing remembers it: a session opens in its place (the terminal, or [Chat](#chat)). The old
  toggle's per-kind memory (`localStorage` `kelpi.phone.session-view`) is never read or written.
- It is drawn in the alt-view slot (`PhoneSessionAltView.tsx`) OVER the content box, a fresh view per
  errand. The terminal stays mounted and attached under it, hidden. The slot covers the key bar's
  strip too rather than unmounting the bar, so the terminal's box never changes when the text
  opens, and a PTY the phone sizes is never resized (its agent never redrawn) by a look at the text.
- The dock (the composer, the tray) is the same over the text as over the terminal. The session
  marks which is on screen as `data-session-view` (`terminal` or `text`) for the audit and tests.

**The view toggle came back with Chat in phase 2** ([Chat](#chat)): Chat is a place you stay, so
an agent pane with a transcript has a Chat and Terminal toggle again, and Text stays a mode of the
pane's actions over the terminal. Over Chat the three act on the chat itself (T8, §5.1): Find…
searches the chat's items, Copy last output copies the agent's last reply, and Select text makes
the chat's own words selectable ([Chat](#chat)); none of them mounts a terminal.

## The Text view

`phone/session/PhoneTextView.tsx`: the pane's screen and scrollback as selectable, wrapping text
(DESIGN.md 3.4 "Text" and 4.3, prototype Reader.dc.html), the session's Text view, opened from the
pane's actions ([above](#reading-the-pane-find-copy-select)).

- **Reading.** `pane-capture` with `scrollback`. The daemon already joins soft-wrapped rows
  (`term/service.ts` `readRegion` appends every `isWrapped` row to the one before it), so the text
  arrives as the lines the program printed, and the view reflows them with `pre-wrap`. The join
  keeps a space that fell on the wrap: xterm trims only cells nothing was written to. Measured on a
  sandbox daemon: 79 `a`s, a space and `bbbb` at 80 columns capture as one 84-character line. ANSI
  sequences are stripped if any arrive (today's capture has none), and nothing is coloured.
  Ligatures are off, so `<=` reads as two characters.
- **What it cannot reflow.** A TUI that lays out its own text has no soft wraps to join. Claude
  Code draws with Ink and Codex with ratatui: each wraps a paragraph itself and starts every row
  with a cursor move. Their paragraphs therefore come back as rows of the width the pane had when
  they were drawn, and on a phone those rows wrap again, raggedly. A full-screen program (the
  alternate screen) has no scrollback, and the view says so. Reflowing agent output properly needs
  the daemon to keep the text the program meant: either the transcript (the planned Chat view, D3)
  or a capture mode that reports each row's hard and soft line ends together with the width it
  was drawn at.
- **Box-drawn frames stay whole.** Claude Code's permission box, a table, a rule: each is drawn as
  wide as the pane, so under `pre-wrap` every border folds onto lines of its own and the frame
  comes apart into a ladder of dashes. So a run of consecutive FRAME LINES holding at least one
  EDGE is drawn as a block that does not wrap and scrolls sideways on its own (`text-view.ts`
  `textBlocks`); everything around it still reflows. An edge is a line whose non-space characters
  are at least half box drawing (U+2500 to U+257F), three or more of them; a framed line starts and
  ends with a vertical bar. A run with no edge is left to wrap. The block is an inline-block inside
  the same text, so the newlines either side stay in the text, a copied selection across it is
  exactly what was captured, and Find marks (and scrolls to) matches inside it. Reading inside a
  frame wider than the phone needs a sideways pan, which principle 7 would rather avoid; the
  alternative, a frame torn into dashes, reads worse, and the transcript view (D3) is the real
  answer for agents.
- **Staying current.** The client has no cheap per-pane output signal. The only one is the pane's
  PTY stream, and attaching it replays the screen and claims a size, which is a renderer's job.
  So while the view and the page are both visible it asks once a second, cheaply: a one-line
  viewport capture whose only use is the screen `revision`, the daemon's per-pane counter that
  moves with every byte of output. Only when the revision moves does it read the whole buffer
  again, together with the viewport. While hidden, or while `visible` is false, it asks nothing and
  keeps what it read. When the host stops answering, or the link is down (when it asks nothing,
  so no stale asks pile up for the reconnect), it keeps the text and says "Showing what was read
  at 14:02".
- **Selecting.** A new reading replaces the text, which would collapse a selection, and a working
  agent changes its screen every second. So while a selection is open inside the view, new
  readings are held ("New output is held while you select", shown below the text so nothing above
  the selection moves) and the newest is shown when the selection closes.
- **Scrolling** follows new output while the reader is within a line of the bottom. Otherwise the
  reading position stays where it is.
- **Copy last output** copies the text after the last shell prompt line. A prompt line has a prompt
  glyph (`$ % # ❯ ➜ λ »`) followed by a space or the end of the line, within its first 80
  characters. Before the glyph there is either nothing at all, so the glyph starts the line (and
  is not `#`, which on its own is a comment or a heading; an indented glyph is usage text such as
  `  $ npm install`, curl's `  % Total` header or a menu's `❯ 1. Yes`), or at most four words
  including a `user@host`, a `host:folder` (macOS
  bash's default) or a trailing path, or a shell's version tag, or a virtualenv's `(name)`. When
  the last line is a prompt (the shell is waiting), the output is the lines between the last two
  prompts. Otherwise (a command still running) it is everything after the last prompt. With no
  prompt, or nothing between the two, it copies the last screenful, minus the idle prompt at its
  foot. A `clear` before the command lands there, because the clear took the command's own prompt
  line with it. A screen that is only the prompt (a fresh shell, a command that has printed nothing
  yet) has nothing to copy, and the view says "Nothing to copy: this pane has no output yet." rather
  than putting the prompt on the clipboard. The copy happens inside the tap, which Safari requires.
  The words are `session/copy-output.ts`'s, shared with the pane's actions.
- **Find** marks every case-insensitive match (at most 2000), starts at the newest, and steps with
  ↑ and ↓, wrapping at both ends. Enter in the field steps to the previous (older) match. While the
  field is empty the view still follows new output, so Find opened from the pane's actions starts
  on the newest text.
- **Done** ends the mode (`onDone`): the strip's, pinned at its end in the accent, and Find's when
  the view was opened for Find (`opening: 'find'`). Without `onDone` (the lab) there is no Done.
- **A− and A+** set the text size from 10 to 24 px (default 14). The size is kept on this phone
  (`kelpi.phone.text-view.size`), never in daemon state.
- **Props**: `runtime`, `paneID`, `visible`; optional `onInputFocusChange` (Find's field took or
  left the keyboard, so the shell steps its chrome aside), `opening` (`find` or `select`, read once
  as the view mounts), `onDone`; test seams `pollMs`, `storage`, `copyText`.

## Chat

Phase 2 (kelpi-docs `mobile-ui-rebuild/phase2/CHAT-VIEW.md` §5.1 to §5.7, task T5, on the daemon's
transcript verbs from task T4 since the wave 2 integration): an agent pane's own transcript drawn
as a conversation, in the session's alt-view slot. The parts are [below](#chat-parts); this is how
the session uses them.

- **Places** (`session/session-view.ts`). For a Claude Code or Codex pane whose transcript the
  daemon found (`PaneModel.transcript`, never a path), the header has a segmented control left of
  ⋯: a speech bubble (Chat) and `>_` (Terminal), 32 pt tall in 44 pt targets, `aria-pressed`. A
  shell, and an agent pane whose hooks named no transcript, has the terminal alone; for the latter
  ⋯ says "Chat needs Kelpi's hooks". C1: Chat is the default for both agents. The choice is
  remembered per agent kind on the phone under a new key, `kelpi.phone.agent-view`
  (`{"claude": "chat" | "terminal", "codex": …}`); the old `kelpi.phone.session-view` is never
  read, so an old choice of Text never comes back as a place. Switching places pushes nothing.
- **No terminal under Chat (C6).** While Chat is the place, the shell's B8 slot holds no body for
  the pane (`PhoneShell.tsx`, at the slot): no engine is mounted, nothing subscribes to the PTY
  (no `attach-pane`, no `resize-pane`), so an agent working in the pane streams nothing to the
  phone and the phone claims no size on the Mac's pane (terminal-surface.md §5.1: a connection's
  first attach takes size control). A paired host's pane is the same (`PhoneRemoteWorkspace`'s
  `detached`). Terminal, raw keys and "Watch in Terminal" mount the body, which attaches it as
  opening a session does (a phone's first attach takes size control, so the pane takes the phone's
  grid). Back to Chat unmounts it again and the PTY client sends `detach-pane`, and **the pane goes
  back to the Mac's grid at once**: the size owner sizes only the panes it renders, so the
  daemon hands a pane the phone stops rendering to the most recent other client that still
  renders it, at that client's cached geometry (terminal-surface.md §5.1, `ws/sync.ts`
  `paneSizer`). Nobody takes size control back, and the Mac's later resizes of that pane apply
  too, until the phone shows its terminal again. Once the phone has rendered no terminal for 2 s,
  size control itself goes back to the Mac and the Mac's "Take size control" chip goes with it
  (terminal-surface.md §5.1, "an owner that renders nothing lets go"); a quicker Terminal, Chat,
  Terminal moves nothing. The phone's next Terminal claims size control again, as a first attach.
- **The header** says the agent and the transcript's title while Chat shows ("Claude · Round
  grazing days down", the mockups' header): the chat tells the shell its window's `title`
  (Claude's `ai-title`), and the shell uses what this page last read for the pane while the chat
  mounts, so the header does not flicker on a pane switch. A transcript with no title, and the
  Terminal place, keep the pane's own heading (its name and the task from its terminal title).
- **Raw keys go through Terminal.** ⌨, the tray's Keys and a tap on the terminal show the terminal
  in raw mode without changing the remembered place (the toggle says Terminal meanwhile); Done
  goes back to Chat. From Chat the engine is not mounted when ⌨ is tapped, so its textarea does
  not exist inside the tap, and iOS raises a keyboard only for a focus made inside one. So the tap
  focuses a hidden text field of the shell's own (`session/keyboard-proxy.tsx`, T8), which raises
  the keyboard, and the field hands the caret to the engine's textarea as soon as the pane's
  renderer registers (iOS keeps a keyboard up while focus moves between text fields); anything
  typed meanwhile follows as a paste, and with no engine within 4 s the field lets go. Where the
  engine is already there, the caret goes straight to it. To be confirmed on an iPhone.
- **"Watch in Terminal"** (C8, the working row's link, and the empty states' Show the terminal)
  shows the terminal for this visit to the pane, without changing what is remembered.
- **Reading** (`chat/use-chat-feed.ts`, `chat/feed.ts`): `transcript-window`, then
  `transcript-follow` from its `newer`; appends apply in place (an id the chat holds replaces that
  item where it is). The last window of the last four panes is kept in the page, so coming back
  to a pane is instant and the follow resumes from its cursor with the gap. A dropped link keeps
  what was read ("Not connected to the host. Showing what was read.") and follows again from the
  last cursor when the link is back. `transcript-reset` with `new-session` or `replaced` fetches a
  fresh window below a "New conversation" divider, under the old items; `gone` keeps what was
  read and says so. Every pane switch unfollows the pane it left.
- **States with nothing to draw**, each in words with its way out: reading, "No messages yet",
  "Waiting for the transcript" (the file is not there yet, §3.1; asked again every 4 s), gone,
  "Chat needs a newer Kelpi on this Mac" (`unknown command`), "Chat can't find this pane's
  transcript", and an error with Try again. The last four offer Show the terminal.
- **The list** (`ChatList`): at the end it stays at the end; away from it new items leave the
  reader where they are and a pill above the dock says "↓ 2 new" (a tap goes to the end).
  Anchoring is by hand (`overflow-anchor: none`): the first row the reader can see is noted on every
  scroll and after every layout, and put back after any change above it (an older page, a row's
  real height). A fold the reader taps, opening or closing, stays under the finger: it is held
  where it was while what it holds appears or goes around it, and where the scroll cannot move
  that far (a list shorter than the screen, whose rows sit at its foot; a fold closed near the
  end) the list makes blank room above or below its rows (`ListRoom`), which goes as soon as that
  moves nothing on screen (the reader scrolls past it, new rows fill it, the rows fit the screen
  again). The row a layout holds in place stays the
  reader's place until they scroll (`chat/keep-place.ts`): a page is mounted with its rows at
  guessed heights (`content-visibility: auto`) and the next frame draws those near the screen at
  their real ones, so every row before the held one that changes moves the scroll, and each row's
  height is noted as it mounts so the first correction counts. A render that comes between a
  scroll and its event reads where the reader is first, so it never takes them to an end they
  have left. "Load earlier", "Loading earlier…" and "Start of the conversation" are one height,
  so asking moves nothing. The audit's `phone-chat-long` measures all of it page by page. Within one screen of the top it asks for the
  page before (`transcript-window` with `before`), says "Loading earlier…", and ends at "Start of
  the conversation"; a page that failed offers itself again. When the dock under the list grows (a
  photo's chips coming in, the draft taking another line), a reader at the end is held at the end,
  and one further up keeps their place (`keep-place.ts` observes the list's own box too).
- **Paging** asks the daemon for the wire's twenty turns a page (`CHAT_PAGE_TURNS`; items still
  capped at 200), the first window two. Two at a time made a chat of short turns (a peer's
  message is a turn of its own) one round trip per handful of rows. The audit's `phone-chat-perf`
  records the costs under CDP CPU throttling 4x: a 5,200-item chat and a 100 MB transcript.
- **The pending card over the tray** (§5.4). While the pane waits, its newest unanswered call (the
  window's `pending`, or the last call of the turn with no result: the file alone never says a
  call waits) is drawn last as the amber card: the diff for an Edit or Write, the command for a
  shell, the address for a fetch, the questions and their options for AskUserQuestion. The tray
  is the dock's own, rising over the content box; the dock reports how far it rises
  (`onTrayCover`) and the chat keeps that much room at its end, so the card sits just above it.
  A new wait brings the list to its end.
- **The dock's bubbles** (C2, `chat/sends.ts`). A message sent from the composer while Chat shows
  is a bubble on the end at once, "Sending…" then "Sent" (`PhoneComposer`'s `onSendStart` and
  `onSendSettled`), until the transcript's own prompt with the same text arrives and takes its
  place (a queued message's prompt is the dashed "Queued" bubble). A prompt the chat already held
  when the send began never matches, so "yes" twice waits for two. A failed send follows the
  composer's rules and the bubble goes; one the transcript never shows goes 30 s after it was sent.
  A message with photos shows their thumbnails over its words, and one with files a file chip for
  each ([Photos and files](#photos-and-files)); its prompt's `[Image #N]` placeholders and upload
  paths are set aside when it is matched, and a prompt's upload paths are drawn as file chips.
- **Show all** (`transcript-item`): a long output, a diff past the window's 400 lines and an agent
  text past 64 KB (T1's `more`) fetch the rest and show it in place, an output in a box of its own
  that scrolls.
- **The image viewer** (`chat/Lightbox.tsx`, mockup 03): a thumbnail opens the turn's pictures full
  screen on black, "2 of 3", the dots, the caption and time, Share (the picture as a file, never
  its credentialed address), Copy (PNG on the clipboard) and Image pane (C5: the picture in [the
  file viewer](#the-file-viewer), offered when the host has file viewers), each only where the
  browser can. A sideways swipe moves between the turn's pictures, a
  swipe down closes, a pinch or a double tap zooms and one finger pans a zoomed picture
  (`chat/lightbox-gestures.ts`). It is the stack's `lightbox` entry, so Back, ✕ and Escape close
  it; it is let go when the session shows another pane or leaves Chat. The arrow keys and hidden Previous and
  Next buttons do what a swipe does; reduced motion turns off the easing.
- **Copy last output** in Chat copies the agent's last reply, inside the tap.
- **Find in Chat** (T8, `chat/find.ts`). Find… in ⋯ opens a Find bar under the chat, its field
  focused inside the tap. It searches what the phone holds: prompts, the agent's text as the
  reader sees it (its rendered HTML as text, so `**word**` is found by "word"), thinking with
  words, each tool's folded line, its command, its loaded output (or all of it once Show all
  fetched it; not a file row's, whose tap opens the file instead of showing them), a loaded diff's lines, notices and their detail, other agents' messages, and the names of the files a turn changed,
  case-insensitively, counting every occurrence ("3 of 17"). It starts on the newest match; ⌃ and
  ⌄ (and Return, Shift-Return) step round the ends. The list brings the match on screen: it opens
  the fold that holds it, by its state (a turn's one fold: an earlier turn's Worked, the newest turn's "N earlier steps") and the row itself
  for an output, a command, a diff or thinking (or a turn's "+N more" or its commands list for a file behind them), mounts the run around it, scrolls it to the middle
  and rings it; the words are marked with the CSS Custom Highlight API where the browser has it,
  so the rows' DOM is never touched. "Earlier" pages back, a page at a time, until the part read
  holds an older match or the conversation starts. Done or Escape closes it.
- **Select text over Chat** (T8). Select text in ⋯ makes every word of the chat selectable with
  the system's handles, and stops taps opening folds, rows, pictures or subagents while it lasts;
  a bar under the chat offers Copy all (the loaded chat as plain text, `chat/plain-text.ts`: who
  said what, each tool as its line, a turn's files changed by the strip's rules, thinking left out) and Done.
- **Text size** (§5.6, T8, `chat/text-size.ts`). Chat's own, kept on the phone as
  `kelpi.phone.chat-size` the way the terminal's pinch size is (one number for the phone, read
  through `useSyncExternalStore`, another window's change arriving by the `storage` event):
  "Chat text size" in ⋯ steps it with A− and A+ without closing the sheet, and two fingers on the
  chat pinch it live, kept when they lift (`touch-action: pan-y` keeps the browser from zooming
  the page). Steps from 12 px to 30 px, 200% of the default 15; every part scales from
  `--kelpi-chat-text`.
- **Subagent chats** (§5.2 "Subagents", T8, `chat/PhoneChatThreadScreen.tsx`). An Agent row whose
  subagent's thread is known (Claude's Agent call once its result names its agent id; Codex's
  `spawn_agent` from its `SubAgentActivity`) says the subagent's kind, steps and time on the right
  ("Explore · 41 steps · 2m"), the first line of its report under it once it finished, and its
  chevron pushes that subagent's chat: the `chat-thread` entry, over the whole session. It is the
  same view with the subagent's `thread` on every verb (`transcript-window`, `-follow`, `-item`,
  the image route; the daemon finds the file beside the pane's transcript, T4), read only (no
  dock, no bubbles of the dock's, no waiting card), under a header that says "Explore · subagent"
  and the parent row's summary and status, live from the pane's chat as it follows ("Working ·
  1m 12s", "Finished · 3 steps · 1m 35s", "Failed", "Stopped"). The pane's chat stays mounted and
  following under it, so ‹ (or the system's Back) returns to it exactly where it was. A running
  Claude subagent opens too: the parent's file names its agent only in the result, so the row
  asks for the thread by its Agent call id (`toolu_…`), which the daemon resolves through the
  subagent's `agent-<id>.meta.json` (`toolUseId`) in the session's own `subagents` folder. An older
  Codex child, which names its parent only in `source.subagent.thread_spawn`, is accepted too. A
  subagent's pictures and files open the image viewer and [the file viewer](#the-file-viewer) over
  its chat (named `host/pane#thread`, the file asked for with its `thread`), and Back from either
  lands on the subagent's chat.
- **Notices** (§5.2): centred, dim and small ("Context compacted · 182k to 31k tokens" with Show
  summary, "New conversation" between rules, "Stopped by you", a background task's line); an API
  error in red; a slash command as a chip; an away summary as a card titled "While you were away"
  whose body is the recap, a long one cut with Show more. Another agent's message is a left bubble
  with its name.
- **The wire** is one file, `chat/ws-transport.ts`, typed by `@kelpi/protocol`'s `transcript.ts`
  (socket-handlers.md §15): `TranscriptWindowReply`, `TranscriptFollowReply`,
  `TranscriptAppendedMessage` and `TranscriptItemReply` over T1's `ChatItem` and `Diff`, the verbs
  checked against `TranscriptCommand`, the codes against `TRANSCRIPT_ERROR_CODES`.
  `transcript-window`, `transcript-follow`, `transcript-unfollow` and `transcript-item` go over the
  host's command channel, the events `transcript-appended` and `transcript-reset` come only to the
  connection that follows, and images load from `transcriptAssetPath`'s
  `/transcript-assets/c/<credential>/<pane>/<thread>/<ref>?size=thumb|full` with the image pane's
  asset credential, never the token (a host reached without a token has no address for them, and
  the tile draws its frame; a 404 draws a broken-image tile). The refusal codes become the view's
  words: `no-transcript` is "Waiting for the transcript" when the daemon says the pane has no
  transcript "yet" (asked again every 4 s), a fresh window when it says the file changed while it
  was opened ("try again"), and "Chat can't find this pane's transcript" otherwise; `replaced`
  takes a fresh window below a divider, `stale` and `bad-cursor` a fresh window of the same
  conversation; a daemon from before Chat (`unknown command`) is "Chat needs a newer Kelpi on this
  Mac", and a code this phone does not know is a refusal in the daemon's words. `pending` arrives
  with every window, follow and append, and is drawn as the amber card only while the pane waits
  (and not on a finished turn). Everything else talks to `chat/transport.ts`'s interface, and the
  tests and the lab to `chat/fake-transport.ts`.
- **The lab in the real shell** (dev only): `?chat-lab=<scene>` on a dev-hmr sandbox's address
  makes every agent pane show that scene through the fake transport (`chat/lab/shell-lab.ts`,
  loaded by `main.tsx` behind `import.meta.env.DEV`, so a production build carries none of it).
  The scenes are the chat lab's (`01-claude-chat`, `02-image-inline`, `04-file-cards`,
  `06-permission-tray`, `08-codex-chat`, `parts`, `long`, `read-turn`) and T1's own synthetic transcripts
  through T1's normaliser (`t1-claude`, `t1-codex`, kept as `chat/lab/t1-scenes.json` and checked
  against the normaliser by `chat/t1-scenes.test.ts`); `&chat-lab-live=1` replays the last turn a
  step a second.

### The file viewer

Phase 2 T6 (CHAT-VIEW.md §3.4, §5.2, C5; mockup `05-file-viewer`; `phone/viewer/`): a file the
chat names, shown on the phone with the components every client already has, in a pane the Mac
never sees.

- **What opens it.** A file step's row (a Read, or a Write or Edit whose diff never came; an Edit's
  row opens its diff, and the diff's header opens the file at the change), a new file's card, a
  "Files changed" chip, and the image viewer's "Image pane". `PhoneChatView` holds what is open (its `files` prop is the host's
  `viewer/viewer-host.ts`; with none, as in the lab or on a host from before, the rows and cards open
  nothing and "Image pane" is not offered) and the shell holds that it is open: the stack's
  `viewer` entry, naming the chat that opened it (the pane's, or a subagent's, whose `thread` the
  request carries), let go when the session shows another pane or leaves Chat.
- **The screen** (`viewer/PhoneFileViewer.tsx`), full screen over the session, its dock and the
  bottom bar:
  - the header: "‹ Chat" (Back), the file's name, and where it came from: its folder and what the
    agent last did to it in the chat the phone holds ("docs · written by Claude", "src · edited by
    Codex", "data · read by Claude"; `viewer/provenance.ts`), or a picture's caption; ⋯ has, for
    text, **Find…**, for a table **First row is a header** (ticked as the grid has it) and **Go to
    row…**, then Copy path and, for text, Wrap lines;
  - the body, by the kind the daemon found: the **markdown preview** (`MarkdownPane`, in the
    phone's type: below), the **image pane** (`ImagePane`, its fit and actual size, reloaded when
    the file changes: below), the **csv grid** (`CsvPane` with the quiet status line, so none of
    the desktop's bar: no size, Undo, Redo, Header or Go to row field; only an error, a notice, the
    scan's progress or a sort, when there is one), and for code and plain text the **editor's
    read-only view** (`PlainTextEditor` with `readOnly`, line numbers, wrapping until told not to,
    opened at the chat's line: below). A binary file says "… is not text or a picture" and offers
    the Mac. A refusal says why in the daemon's words ("Kelpi won't show this on a phone", "Too
    large to show here", "This file is not there any more"), with Try again where trying again can
    help;
  - the foot: what it is ("Markdown preview · read only", "Text · read only", "Table · read only",
    "Image · read only") and **Open on the Mac**.
- **The viewer pane.** The screen asks `transcript-file` (socket-handlers.md §15.9) with the agent
  pane and the path the transcript holds, or the picture's ref, and the daemon answers with a
  viewer pane it opened for this connection outside every layout: the content and csv verbs and
  the `/pane-assets/` route reach it like any pane, so the components above run unchanged. The
  screen closes it when it goes (`viewer-close`), says once a minute that it is on screen while the
  page is visible, and at once when the page comes back (`viewer-seen`; a viewer pane nobody has
  seen for ten minutes is closed), and opens the file again when the daemon answers that the pane
  is gone, or when the link comes back (a dropped connection closes its viewer panes).
- **Open on the Mac** is the existing `open` verb, beside the agent's pane, without moving the
  Mac's focus (`focus: false`): the one thing in the viewer that changes the Mac, because the
  person asked for it. "Opened on the Mac, beside the agent." says it happened. It names the path
  as the chat does (the daemon resolves links and opens what it checked) and the subagent's
  `thread` for a subagent's file. The daemon holds a paired phone's `open` to the viewer's own
  rules (socket-handlers.md §8.1.1): every file the viewer could open goes to the Mac, the ones
  too large or not text included, and nothing else. So the button is off when the viewer was
  refused the file (`not-allowed`), and any other refusal shows as "Couldn't open it on the Mac:
  <the daemon's sentence>".
- **The markdown in phone type** (`viewer/markdown-type.ts`, mockup 05): the daemon renders one
  document at the desktop preview's sizes, so the viewer lays its own sheet over it inside the
  frame (`MarkdownPane`'s `documentStyle`, placed after the daemon's sheet by
  `prepareContentDocument`): 15 px text at 1.55, a 22 px title with no rule, 17 px section heads
  with one, 13.5 px tables, 13 px code, 16 px by 18 px of padding. Type and spacing only: the
  colours stay the document's, and no desktop preview passes a sheet.
- **Code opens at the line** the chat named (`viewerOpenLine`): an Edit's first changed line when
  the file is opened from its diff's header (`chat/diff.ts`, `diffOpenLine`, from the hunk's
  line numbers), a partial Read's first line (`FileRef.lines.from`, from the Read's `offset`), or
  the top (a whole Read, a new file, a Files changed chip, a diff with no line numbers yet). The
  phone passes it on its open call; `transcript-file` is unchanged. The editor shows the line
  under three whole lines of context, its number in the accent (`PlainTextEditor`'s `revealLine`), once:
  a reader who scrolled away keeps their place when the file changes.
- **Find… and Go to row…** draw a bar under the header: a 16 px field (so iOS does not zoom),
  ▲ ▼ and Done for Find with "3 of 7", Go and Done for a row. The field takes the caret INSIDE
  the tap: the menu renders the bar in `flushSync` and focuses it before the handler returns, and
  the editor opens its find in a layout effect, so its bar (`renderFindBar`, the editor's own find
  drawn the phone's way) is there in the same commit. Go to row takes a whole number from 1 (past
  the end goes to the last row) and the grid scrolls to it (`CsvPane`'s `goToRow`).
- **An image viewer follows its file**: when the agent rewrites the picture, the daemon's image
  watch (now over viewer panes too, socket-handlers.md §15.10) checks it is still the file that
  was checked and tells this phone alone, and the image pane loads it again in place. A replaced
  file is told once and then refused, and the caption says it could not be reloaded.
- **Tests.** `viewer/PhoneFileViewer.test.tsx` (the screen against a fake host, the phone type,
  the line, Find and Go to row focused inside the tap, the table's header row),
  `viewer/chat-files.test.tsx` (a Read's row, a new file's card, the chip and Image pane wired to it, a diff's header
  opening at its change, the stack's entry), `viewer/viewer-host.daemon.test.ts` (the adapter and
  the content verbs against a booted daemon: the Mac's state and the client's mirror never change;
  a rewritten picture reaches the phone that opened it and not the Mac),
  `content/editor-viewer.test.tsx` (`revealLine`, `renderFindBar`), `content/csv/CsvGrid.test.tsx`
  (the quiet line, `goToRow`), and the audit's `phone-chat-files` step (the doc's Read row opens the markdown
  viewer in the real shell in phone type, Back and the system's back close it, a table has no
  desktop bar, a diff's header opens the code at its change, Find finds, an image refreshes, and
  the Mac is told nothing).

## Chat parts

`phone/chat/`: the parts of the Chat view (phase 2, kelpi-docs `mobile-ui-rebuild/phase2/
CHAT-VIEW.md`, task T3), which draws an agent's transcript as a conversation. [Chat](#chat) above
says how the session mounts them; the parts themselves fetch nothing.

- **The model** is T1's, imported from `@kelpi/core/transcript` (its browser-safe entry) and
  re-exported by name from `chat/index.ts`. Where T1 filled in what §2.1 left open, the parts use
  it: an agent text cut at 64 KB says so with `more` (Show all); a row's count ("4 passed", "7
  matches") is T1's `facts` when the daemon counted, the phone's own reading of the preview
  otherwise; the pending card shows a fetch's `url` and an ask's `questions`.
- **Grouping** is `chat/layout.ts`'s `layoutChat`, a pure function from the flat items to rows
  (§2.3). An earlier finished turn folds to its prompt, "Worked 9m · 14 steps", the agent's last
  text and the files it changed; the fold holds every tool, thinking item and intermediate text.
  The newest turn is brief: its last three tool rows under "N earlier steps: read grazing.js, …",
  then the working row while the pane works, or, once it has finished, its summary "Worked 1m 52s
  · 5 steps" and the files (as the mockup's newest turn reads). Opening an earlier turn's Worked
  fold, under its prompt, draws the whole turn directly below it, and it stays a toggle. **The
  newest turn's summary is not a control** (the owner's report of 2026-12-05: a tap on it, under a
  long reply, opened steps far above it, off screen): it stays at the turn's end, above the files,
  drawn as the quiet "Worked 6s" line is (`DurationLine`) with the step count added when the turn
  has steps, never "0 steps"; no chevron, not a button, no `aria-expanded`, and a screen reader
  hears it as plain words ("Worked 1 minute 52 seconds, 5 steps"). **"N earlier steps" is the
  newest turn's only fold**, kept under `worked:<turn>` (so it stays open when the turn becomes an
  earlier one and its Worked row takes over; a state kept under the old `earlier:<turn>` is still
  read as open until a tap writes the turn's own key): a tap opens or closes the steps it holds
  right under it, where they belong; it stays as the head of what it holds and, open, says only "N
  earlier steps" (its list of summaries goes, since the steps themselves show), and no step is
  drawn twice. The row tapped is held in place (`holdRow`). **A step looks the same whether a fold
  is open or closed** (the owner's report of 2026-12-05: opening Worked turned the rows above it
  into cards): opening a fold only adds the steps it held, and every row already drawn keeps its
  glyph, size, words and order, the "Files changed" strip under it too (its heading is for a screen
  reader, open or closed). A fold with nothing in it is not a fold: a turn with nothing to unfold
  says how long it took in a quiet line where its Worked row would be ("Worked 6s"), and a newest
  turn with nothing hidden (three tools or fewer) has no "N earlier steps" and ends in the same
  summary ("Worked 6s · 2 steps"). Neither has a chevron or is a button, and no row ever says "0
  steps". Prompts,
  notices and other agents' messages never fold. The tool the window names as `pending` is drawn
  last as the amber card (§5.4), and a running tool at the very end becomes the working row's line.
  Every row's key is its item's id (or `worked:<turn>`, `earlier:<turn>`, `files:<turn>`), so an
  update replaces one row in place.
- **Files changed** (`FilesStrip`, the owner's report of a `git merge` that filled a turn with
  about 60 chips, nearly all "+0"). The turn-end says where each change came from
  ([chat-transcripts.md](chat-transcripts.md#files-a-command-changed)): `filesChanged` for an edit
  tool, `commandFiles` for a shell command. The strip draws them by these rules:
  - **An edited file is a chip** that opens it. It says "new" for a new file. It shows "+3 −1"
    when every change of it the phone holds carried a diff (`editedFile`), counting only finished
    ones. Otherwise it shows nothing: never a "+0" for a count it never had, only for a diff that
    really changed no line.
  - **Six at most** (`FILES_STRIP_CAP`), then "+N more". It opens the rest in place and becomes
    "Show fewer".
  - **The files only commands changed** are one quieter chip, last: dashed, unfilled, with the
    terminal glyph ("60 files changed by commands", "1 file changed by commands"). Its tap lists
    them under the chips. Each entry has its name, its folder (a merge repeats names across
    folders), "new", "deleted" or the command's own count where Claude sent hunks. Each opens in
    the file viewer under its usual rules. Files a command did not name end the list as "and 400
    more, not listed".
  - **The toggles keep what was tapped under the finger** (`holdRow`, through `data-hold-key`, in
    `keep-place.ts`). An opening "+N more" holds the row, as what it adds comes after. "Show
    fewer" holds its chip, as what goes was above it. The commands chip holds itself.
  - **Their open states** are kept with the folds, under `files-more:<turn-end id>` and
    `files-commands:<turn-end id>`.
  - **An older daemon** sends every file in `filesChanged`, so they are all edited chips, capped,
    with no counts but their diffs'.
  - **The same rules everywhere.** The strip under an opened Worked fold is the same strip, drawn
    the same. An Edit or Write whose diff never came is a file row that says "Edited a.js" with
    no count, and opens the file. Find reads each file's name and opens "+N more" or the commands list for a match
    behind it. Copy all ends the turn with "Files changed: PLAN.md (+14), grazing.js (+3 −1),
    rotation.md (new), and 60 files changed by commands". The Inbox's Finished card lists no files.
- **The parts** (§5.2): `PromptBubble` (images above the text, the dashed queued bubble, a slash
  command's chip, a `!` line), `PeerBubble`, `AgentText`, `ThinkingRow` (C7: one closed row,
  "Thought for 12s", opening to the text when there is any), `ToolRow` (the kind's icon, the
  summary with its object strong, the fact on the right: "4 passed", "+2 −1", "exit 1 · 12s",
  "lines 40 to 82"; a spinner and a live timer while running; a failure's first error line under it
  without opening; opened, the command and the output's first 12 and last 4 lines, then "Show all
  240 lines", C3; a file step, CHAT-VIEW.md "File cards", is the same row with its file's kind as
  its icon in the kind's colours, doc blue, table green, code violet, image ochre, and one with no
  diff to show, a Read or a change whose diff never came, opens the file in the viewer with a ›,
  at a partial Read's first line), `DiffBlock` (one line number in the gutter, the old side's for a removed line,
  as the mockups draw it; washes; each hunk scrolling sideways; the newest diff of the newest turn
  open; 40 lines then "Show all 212 lines", in place when the window holds every line),
  `ImageTile` (a fixed box at the image's aspect, at most 240 pt, lazy and async, a button for the
  viewer), `FileCard` (a new file that is not the open diff, and wherever else a card is drawn: the
  folder and the facts, highlighted with Open; never a step a fold opened), `FilesStrip`, `FoldRow`, `DurationLine`, `NoticeRow`, `WorkingRow` ("Running npm run lint · 12s",
  "Writing…" or "Working · 2m", with Watch in Terminal) and `PendingCard`. A tap that leaves the
  chat (a file, an image, Show all past the window, a subagent, Terminal, a link) is a callback in
  `ChatActions`, which T5 and T6 fill in; the defaults do nothing that needs a daemon.
- **The agent's text** arrives as the daemon's HTML (the preview's renderer with raw HTML escaped,
  §5.2). The chat is the app's own page, so it is never inserted with `innerHTML`: `markdown.tsx`
  parses it into an inert document and rebuilds it from the element contract of
  content-panes.md §3.3, as the update sheet's release notes are rebuilt (`chrome/release-notes.tsx`):
  headings, lists, task lists (marks, never controls), tables and code blocks scrolling sideways in
  regions of their own, inline code as chips, links (http(s) and mailto only) opening outside the
  app, images as links that are never fetched, and nothing else. The daemon's escaping and this
  rebuild are two independent defences.
- **The list** is `ChatList`. It keeps the folds' open state per key for as long as it is mounted
  (`initialOpen` restores one), gives every row `content-visibility: auto` with a height guess by
  kind, and mounts only a bounded run of rows (`chat/mount.ts`: the newest 200, 200 more each time
  the reader reaches the top, never more than 1,000, remembered by row key so a fold or a new page
  moves nothing out of the window), so a 5,000-item session is a few hundred DOM rows (§5.7). It
  sets `overflow-anchor: none` and keeps the reader's place itself (`chat/keep-place.ts`): at the
  end it stays at the end, a row taking its real height above the reader is compensated, a page
  mounted above and a fold opened or closed keep their row where it was (with blank room above or
  below the rows where the scroll alone cannot), and only the reader's own scrolling
  (never the echo of the list's) decides whether they are at the end.
- **Speech** (§5.6): the list is a `log` region with `aria-live="off"`, and a separate status line
  announces a turn ending ("Claude finished: Added the label to each paddock.") and a new wait,
  nothing else (`chat/announce.ts`). Every row, fold, chip and thumbnail is a button with a name
  ("Edited grazing.js, 2 lines added, 1 removed. Show the diff."), folds carry `aria-expanded`,
  diff lines carry hidden "added" and "removed", images have alt text from their source and size.
  A quiet Worked line (the newest turn's summary among them) is plain text, not a control, and is
  heard in words: "Worked 23 seconds, 5 steps", not "23s".
- **Type and colour**: every size is relative to `--kelpi-chat-text` (15 px; `textSize` on the
  list, which T8's A− and A+ will set), and every colour is a mix of the chrome tokens and
  `phone/style.ts` in `chat/style.ts`, so both presets work. Monospace text has ligatures off, as
  the Text view's does. Targets are 44 pt even where a part is drawn shorter (a 36 pt row gives
  the difference back with a negative margin).

## Wide panes

PTY geometry follows one client at a time (terminal-surface.md §5.1). When another client owns it
and the pane on screen is wider or taller than the phone can show, the phone MIRRORS that client's
grid, clipped at its edge (#166, #178). The session says so rather than clipping silently
(DESIGN.md 4.3 and principle 7, prototype Mirror.dc.html; `session/PhoneSizeBanner.tsx`, rules in
`session/size-banner.ts`):

- **The banner**, in flow at the top of the Terminal view: "Sized for another window. 112 of 160
  columns are off to the right." (or "6 of 50 rows are off the bottom", or both). The hidden count
  is the pane's own `mirrorClip()` (its registry handle) and the total is its root's
  `data-terminal-mirror`, the grid it mirrors. The owner is named only as "another window": the
  daemon's `size-control` broadcast carries a client id, no name.
- **Fit to phone** sends `take-size-control` on the pane's own host (a paired host's pane claims on
  that host): the daemon applies this phone's measured grid to every pane it has attached, the
  mirror ends, and the banner goes with it. The pane's actions keep their "Take size control" row.
- **×** dismisses it for the page's life, per pane, until the clip GROWS on either axis (a wider
  owner window, a narrower phone): then it is news again.
- **The scroll indicator** under the canvas shows the mirror's sideways pan (the engine host's
  scroll, which a two-finger drag moves), with "Two fingers to pan" for its first 4 s on a pane.
- Shown only in the Terminal view: the Text view always reflows, so reading never needs Fit. The
  registry is subscribed to only while another client owns the host's size, the only state a
  mirror can exist in.
- **Only where the owner shows the pane too.** The owner sizes the panes it renders; a pane it is
  not showing (one in another workspace on the Mac) follows the most recent client that does, so
  the phone sizes it as it attaches and nothing is clipped. The phone still mirrors (it is not
  the owner), at its own grid, so no banner is drawn. When the phone lets a pane go (Chat, or
  another pane), the pane goes back to the Mac's grid if the Mac shows it (terminal-surface.md
  §5.1).

## The phone lab

`phone/session/lab/` renders the composer and the Text view at phone size against a real daemon,
outside the shell. It is a second HTML page rather than a flag inside the app:
nothing in `App.tsx` or `main.tsx` changes, so it cannot affect a shipped build. Vite's dev server
serves any HTML file under the client's root. The production build lists its entries by name (the
app, the overlay and the service worker), and the lab is not one of them, so it never ships. It
also refuses to render on a desktop window. With `node scripts/dev-hmr.mjs --state /tmp/<dir>`
running, open:

- `/src/phone/session/lab/index.html?token=<token>&form=phone&phone-lab=composer` to pick a
  terminal pane, then the Text view with the composer under it (`&pane=<id>` goes straight there);
- `&phone-lab=text` for the Text view alone;
- `&focus=1` to focus the composer, so its accessory row shows;
- `&fault=refuse` or `&fault=timeout` to make the lab's `pane-send` fail, to see the failure states.

`phone/chat/lab/` is the chat lab, the same kind of page for the Chat view's parts. It talks to no
daemon (the items are `chat/fixtures.ts`'s invented "paddock" conversations), so it needs no
token. Open `/src/phone/chat/lab/index.html?form=phone&chat-lab=<scene>`, where the scene is one
of the mockups' (`01-claude-chat`, `02-image-inline`, `04-file-cards`, `06-permission-tray`,
`08-codex-chat`), `parts` (one of every part), `long` (5,000 items, `&count=` for more) or
`read-turn` (a turn that only read, the shape of the owner's report of a fold that restyled its steps,
ending in its summary) or `read-turn-then` (the same turn once a short one follows it: its Worked
toggle under its prompt); add
`&theme=light` for the light preset and `&size=21` for a larger Chat text size. The header is the
shell's own; the lab's controls sit where the dock will be, with a strip that names what a tap
outside the chat would have opened.

### The key bar

One bar per window (`terminal/PhoneKeyBar.tsx` mounts `terminal/KeyBar.tsx`), 50 px tall, for a
live terminal pane. When it is drawn is the person's choice (Settings, Terminal on this phone),
which the shell turns into `PhoneKeyBar`'s `show`:

- **Auto** (the default): with the session's composer on screen, the bar shows in RAW mode only
  ([One way to type](#one-way-to-type)), keyboard up or down, so an agent's session is the composer
  and the toolbar, not key bar, composer, Steer and Queue, and toolbar. With no composer on screen
  (the layout grid, a content pane hosting `$EDITOR`) Auto keeps the Always rule.
- **Always**: raw mode too, and in compose mode the bar shows above the composer with the keyboard
  down (a composer that has the keyboard unmounts it, as below). Elsewhere a live terminal pane,
  keyboard up or down, the rule before Auto.
- **Never**: no bar, even in raw mode. The terminal still takes the keyboard's inset.

`PhoneKeyBar` still has its `caret` rule (the caret on the terminal with a keyboard up); the phone
shell no longer asks for it.

A bar that is not wanted takes no room in the content row, exactly like one a hardware keyboard put
away. While the composer or Find has the keyboard the bar is unmounted altogether (B2's rule, under
[The keyboard](#the-keyboard)). The bar's middle follows the shown pane's agent kind, which the
shell passes (`agentKind`). It has three zones:

    [Esc][Ctrl] | middle: scrolls, chosen by the pane's kind | [←][↓][↑][→][⏎]

- **The ends are fixed.** Esc and Ctrl on the left; the four arrows and Enter on the right, so any
  agent menu can be answered with the keyboard down. Keys are drawn 40 px tall; each key's button
  is the bar's full height (49 px), so no target is under 44.
- **The ends are as narrow as a key can be, so the middle has the room** (`KEY_CAP_WIDTH_PX` and
  its siblings in `KeyBar.tsx`; the bar is phone-only, so nothing on a desktop or tablet moves).
  B3 drew the prototype's 46, 34 and 40, and the integration 40, 30 and 36. Device round 1's raw
  mode then added a 50 px Done word after Enter, which at 393 pt left Claude Code's middle one key
  (65 px). Device round 3, the owner's "more room for the key bar's scrolling middle":

  | | Esc, Ctrl | Arrows | Enter | Done | Between keys | Middle, raw mode at 393 pt |
  |---|---|---|---|---|---|---|
  | Round 1 | 40 | 30 | 36 | 50, the word | 4 | 65 px: 1.0 key of Claude Code's |
  | Round 3 | 36 | 28, 2 apart | 34 | 34, a check | 3 | 112 px: 2.6 of Claude Code's, 3.0 of Codex's, 2.8 of a shell's |

  A word on a key has 4 px either side (8 before); Tab keeps a 10 px column on its right for the
  ⇧ in its corner, about 42 px in all. Since the customisable bar (2026-12-05) every default set
  opens on Tab and two keys at the 34 px floor, so the raw-mode middle at 393 pt shows about 2.8
  keys (Claude Code: Tab, ⇧ and most of ⌃C; Codex: Tab, ⌃C and most of `/`; Shell: Tab, ⇧ and most
  of Alt). Out of raw mode there is no Done, and the middle is 149 px (about three and a half
  keys). The audit's `phone-key-bar` measures the raw-mode middle at 390 px and fails under two
  and a half keys.
- **The middle follows the pane's agent kind** (`keyBarSetFor`), which the shell passes to
  `PhoneKeyBar` as `agentKind` (omitted is the shell set). The defaults (`KEY_BAR_MIDDLE_KEYS`,
  2026-12-05, the owner's "add back tab to the bar, shift tab should be a modifier + tab"):
  Claude Code: Tab ⇧ ⌃C / @ ⌃J ⌃O ⌃R ! PgUp PgDn. Codex: Tab ⌃C / @ ⌃J ⌃G ⌃O ⌃R. Shell: Tab ⇧ Alt |
  / - ~ `` ` `` ⌃R ⌃D ⌃Z ⌃L Home End PgUp PgDn. Tab is first in every set, in the same place whatever the
  pane. Claude Code's old first key, ⇧Tab (its permission-mode cycle), is now ⇧ then Tab, or one
  swipe up on Tab. The first screen holds keys a phone keyboard cannot send at all; the symbols a
  keyboard has on its second page come after. Codex leaves ⇧ to the catalog rather than pushing
  ⌃C to the first screen's faded edge.
  Every set ends with Paste and then the keyboard toggle (Show or Hide, by what the viewport
  measures), except in the session's compose mode, where ⌨ is the way into raw typing and the bar
  has no toggle. In raw mode a **Done** key follows Enter at the trailing end: a check at Enter's
  width, in a stronger accent wash than Enter's, named "Done" for a screen reader. A fade on the
  middle's edge says there is more to scroll to.
- **Gestures, decided when the finger lifts**, so a tap stays a tap (under 16 px of travel):
  - hold an arrow to repeat it: after 400 ms, then every 80 ms, then faster;
  - swipe up (16 px, mostly vertical) for the alternate: PgUp, PgDn, Home and End off the arrows,
    the small symbol in a symbol key's corner (`/` gives `\`, `-` gives `_`, `|` gives `&`), and
    Shift-Tab off Tab (the ⇧ in its corner), the one-gesture ⇧Tab;
  - hold Enter for ⌃J, a newline that does not submit (the key shows ⌃J while held);
  - hold Ctrl for the Ctrl panel: ⌃C ⌃D ⌃Z ⌃L ⌃R ⌃A ⌃E ⌃K ⌃U ⌃W, Alt, Paste, F1 to F12, and for an
    agent pane its slash commands (typed, never submitted). It closes on a choice, a tap outside
    it and the back gesture: it owns one history entry while open, and that entry carries the
    state of the one under it, so the shell's stack (`nav-history.ts`) reads it at the session's
    depth. Back therefore closes the panel first, then a sheet, then the session.
- **The middle is yours** (`terminal/key-bar-layout.ts`, edited in Settings ▸ Terminal on this
  phone ▸ Key bar keys). Per set and per phone, in `localStorage` under
  `kelpi.phone.key-bar-layout.v1` as `{ "sets": { "shell": ["tab", …] } }`: only a set the person
  changed is kept, so the rest follow the defaults as they change, and a set edited back to its
  default (or Reset) is removed. A stored id the catalog (`KEY_BAR_CATALOG`) does not know, a
  repeat, or a fixed end is dropped. Every read and write is wrapped: a store that throws keeps
  the page's last write in memory. The catalog is every key the bar knows: Tab, ⇧, Alt, the old
  ⇧Tab key; ⌃C ⌃D ⌃Z ⌃L ⌃R ⌃A ⌃E ⌃K ⌃U ⌃W ⌃J ⌃O ⌃G; the symbols
  `` / | ~ ` - _ : ; ' " < > [ ] { } $ & * @ # \ ! ? = % ^ ``; Home End PgUp PgDn; F1 to F12;
  Paste and the keyboard toggle. **The ends are not in it:** Esc
  and Ctrl, the arrows and Enter stay where device rounds 1 to 3 put them, and the editor says so.
- **Modifiers are one-shot.** A double tap within 400 ms locks one: a locked modifier is filled and
  underlined and applies to every key, the soft keyboard's included, until it is tapped off.
- **⇧ is the third modifier** (2026-12-05), latched, locked and drawn as Ctrl and Alt are. It
  applies where a shifted key is a key of its own (`shiftApplies`), from the bar and from the soft
  keyboard alike: Tab is back-tab, `ESC [ Z`; an arrow `ESC [ 1 ; 2 A` (B, C, D), DECCKM or not;
  Home and End `ESC [ 1 ; 2 H` and `F`; PgUp and PgDn `ESC [ 5 ; 2 ~` and `6`; Insert, Delete and
  F1 to F12 their `;2` forms (F5 `ESC [ 15 ; 2 ~`). Under the kitty protocol the pane encodes them
  (Shift+Tab `ESC [ 9 ; 2 u`). **Enter is left alone** unless the pane's application negotiated
  the kitty protocol, where Shift+Enter is `ESC [ 13 ; 2 u`; the legacy encoding would be
  `ESC [ 27 ; 2 ; 13 ~`, which no shell asked for. Esc, Backspace and every printable are never
  shifted by it (a soft keyboard has its own ⇧ for letters, and a bar symbol is the character it
  shows), but a one-shot ⇧ is spent by them. An isolated (plugin) renderer is told about Ctrl and
  Alt only, the plugin SDK's `modifiers` action as it stands.
- **Feedback.** Every key draws a pressed state; on Android a key also ticks `navigator.vibrate(8)`
  (iOS has no vibration for a page).
- **A hardware keyboard puts the bar away.** The signal is a trusted keydown of a modifier key on its
  own (Shift, Control, Alt, Meta with a physical `code`), which no phone software keyboard sends;
  the bar comes back when a software keyboard measurably takes space or sends a key
  (`terminal/hardware-keyboard.ts`). The content row gives the bar's height back to the panes
  while it is away, and carries `data-phone-hardware-keyboard`.

### Gestures on the terminal

- One finger drags the scrollback (or sends wheel reports to an application that asked for the
  mouse); a long press selects the word under it and offers a Copy pill. A touch that lands while
  a flick is still moving only stops it: lifted without moving it is no tap, held it is no long
  press, dragged it scrolls. A tap types: in the session's compose mode it switches the pane to
  raw keys as ⌨ does, in raw mode and the layout grid it raises the keyboard ([One way to
  type](#one-way-to-type)). When an application requests mouse clicks, web links stay on the
  phone and other taps go to the application.
- **A double tap** selects the word under it and offers it the same way. It never pastes: the
  second tap is consumed (`terminal/touch-scroll.ts`).
- **Two fingers** pan a grid sized by another client, or **pinch** to change this phone's text
  size: whichever moves 24 px first, the midpoint (a pan) or the distance between the fingers (a
  pinch). The pinch previews as a scale with "Text size N" over the pane and commits on release,
  clamped to 9 to 20, to `localStorage` only (`terminal/phone-font-size.ts`); the daemon's font
  sizes are shared with the desktop and are never written. A pane this phone sizes gets a new
  grid; a pane sized by another client keeps its grid and only its canvas changes.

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
| B1, the roots | `inbox/`, `workspaces/` | `fleet` (every host read as one value), `attention` (`usePhoneAttention`: the kinds, Needs you, Finished, pending), `bucket`, `storage` (the shell's host storage seam), and callbacks: `onOpenItem(item, options?)` (`options.autoFocusComposer: true` opens the session with its composer focused, for the Finished card's "Reply to Claude" and a permission card's "No, tell Claude…"; `PhoneOpenPaneOptions`), `onOpenWorkspace(hostKey, workspaceID)`, `onRetryHost(hostKey)`; `onSettings()`, `onNewWorkspace(hostKey)`, `onDeleteWorkspace(hostKey, workspaceID)` (the shell's confirmation), and the stack's `sheet`, `onOpenSheet`, `onCloseSheet`, so a root's own sheets (`workspace-actions`, `workspace-rename`) are history entries too. Both draw inside `PhoneRootScreen` (the title, the safe area, the bar's clearance) |
| Anyone naming a pane | `naming.ts` | `phonePaneName(pane, home)` (`{ name, task }`), `phonePaneLine` ("Claude · Fix the flaky tests"), `phonePaneContext({ workspaceName, branch, hostName, hostCount })`, `agentTaskTitle` |
| Anyone reading an agent's words | `agent-signals.ts` | `signalFor(key, agentStartedAt)`: the agent's last hook event in the pane's current turn (a Stop's `lastAssistantMessage`, a notification's type, title and body, an error's message) |
| The dock | `session/PhoneDock.tsx` | `pane`, `hostKey`, `runtime` (the pane's host), `status` (its kit kind), `waitingKey`, `prompt` (read once per wait by the shell and shared with the header), `keyboardUp`, `softKeyboard` (any software keyboard up: the accessory row rides it), `viewMode`, `workspaceName`, `home`, `autoFocusComposer` with `onAutoFocusComposerDone`, `onComposerFocusChange`, `onKeys` (⌨ and the tray's Keys: raw mode), `raw` (the dock steps aside) |
| The views | `session/session-view.ts`, `session/PhoneSessionAltView.tsx`, `nav.ts` | `sessionViewModes(pane)`, `sessionPlaces(pane)`, `chatAgentOf(pane)` and `sessionOffersText(pane)` say what a pane can be shown as (Terminal; Chat for an agent pane with a transcript; Text for a terminal pane); `usePhoneAgentPlace(pane)` is the remembered place (`kelpi.phone.agent-view`); the Text view is the stack's `text` entry (`PhoneView`'s `textPane`, `openText(pane)`, `closeText()`) and Chat's image viewer its `lightbox` entry (`lightboxPane`, `openLightbox(pane)`, `closeLightbox()`) and its file viewer its `viewer` entry (`viewerPane`, `openViewer(pane)`, `closeViewer()`), each naming the chat that opened it (`host/pane`, or a subagent's `chatThreadKey(pane, thread)`), and a subagent's chat its `chat-thread` entry (`chatThread`, `openChatThread(pane, thread, item)`, `closeChatThreads()`); the alt view is drawn OVER the content box and gets `mode`, `pane`, `runtime`, `hostKey`, `workspaceID`, `onInputFocusChange`, `opening`, `onDone`, and for Chat `chat` (`PhoneChatView`'s props). Text keeps the terminal mounted and attached under it; Chat mounts none (C6) |
| Chat | `chat/transport.ts`, `chat/PhoneChatView.tsx`, `chat/actions.tsx` | A `ChatTransport` (the shell's `chatTransport` seam, else `chatTransportFor(runtime)`); `ChatActions`' hooks for what the chat opens: `onOpenFile` and `onOpenImagePane` (filled by the file viewer when `files` is given), `onOpenSubagent` (the shell's, pushing `chat-thread`); `findRequest`, `selectRequest` and `textSize` for ⋯'s Find…, Select text and text size (T8). A subagent's chat is `chat/PhoneChatThreadScreen.tsx`, the same view with its `thread` and read only |
| The file viewer | `viewer/viewer-host.ts`, `viewer/PhoneFileViewer.tsx`, `nav.ts` | A `ViewerHost` (`viewerHostFor(runtime)`: `transcript-file`, `viewer-seen`, `viewer-close`, and `open` for Open on the Mac), passed to the chat as `files`; the stack's `viewer` entry (`PhoneView`'s `viewerPane`, `openViewer(pane)`, `closeViewer()`), passed as `viewerOpen`, `onOpenViewer`, `onCloseViewer`. Test seams: `clients` (the content and csv clients), `seenEveryMs`, `copyText` |
| Search and New | `openSearch`, `openNew` and `openCreate(intent)` in `PhoneShell.tsx` | One callback each, used by the bottom bar, the switcher's field and anything else that offers them; both open inside the tap (`flushSync`). `openCreate` takes a `PhoneCreateIntent` (`create/create-model.ts`): the kind, the workspace an agent starts in, the host a workspace is made on. Search's rows come back through `onPlace`, `onHost` and `onAction` (the shell runs the phone's verbs) |
| Settings | `settings/PhoneSettings.tsx` | `fleet`, `attention`, `backLabel`, `onBack`, the host verbs (`onRetryHost`, `onRemoveHost`, `onScanHost`, `onPasteHost`), `hostURLs`, `push` (the device state, each host's registration, `onEnable`, `onDisable`, `onTest`), `sheet` with `onOpenSheet` and `onCloseSheet` for its own two sheets, `onAllSettings`, `onAppearance` |
| The terminal's settings | `settings/PhoneTerminalSection.tsx` | `macFontSize`, `originName`; reads and writes `terminal/phone-font-size.ts` and `terminal/phone-key-bar-mode.ts` |
| A workspace's panes | `session/workspace-panes.ts`, `session/side-swipe.tsx` | `workspacePanesInOrder(workspace, tabs)` (tab by tab, layout order: the Panes popover's grid and the header swipe's order), `workspacePaneKind(attention, hostKey, pane, muted)` and `workspacePaneWord(kind, pane, now)` (a tile's state, read from no screen), `needsYouElsewhere(attention, hostKey, workspaceID, shownPaneID)` (the Panes button's dot and a tab pill's); `useSideSwipe({ neighbours, onStep, noun, where })` and `SideSwipeOverlayCard`, the pill's and the header's one gesture |
| A workspace's actions | `workspaces/workspace-actions.ts`, `workspaces/delete-workspace.ts`, `workspaces/PhoneWorkspaceDeleteSheet.tsx` | `workspaceActionItems({ reading, workspace, onOpen?, onNewAgent?, onRename?, onDelete? })` (the list's sheet and the pill's card: each verb only where the host's runtime has it); `workspaceDeleteAvailability(reading)` (null without the verb, else the reason it is dimmed); `PhoneWorkspaceDeleteSheet` takes `host`, `workspaceID`, `attention`, `bucket`, `onClose` and `onConfirm(request)`, where `request.input` is `workspaceDeleteInput`'s (`features/workspaces-actions.ts`), the desktop's own command |
| The grouped list | `workspaces/PhoneWorkspaceList.tsx` | `fleet`, `attention`, `bucket`, `now`, `folds` (`useGroupFolds`), `onOpenWorkspace`, optional `onRetryHost`, `onNewWorkspace`, `onActions`, `hostHeaders` (`always` or `several`), `current`, `surface` (the test-id prefix). The Workspaces root and the switcher both draw it |
| How a pane is typed into | `session/typing-mode.ts`, `terminal/phone-typing.ts` | `usePhoneTypingMode(key)` (`compose` or `raw`, per host and pane), `PHONE_TYPING_ATTR` on the content box, `phoneComposeOnly(element)` and `phoneRawTyping(element)` for the terminal |
| Everyone | `kit/`, `nav.ts`, `view.ts` | The kit above; the stack's moves (`navWithSheet`, `navWithPicker`, `navWithSession`, …) and `PhoneView`'s verbs (`openSheet`, `closeSheet`, `openPicker`, `closePicker`, `openSession`, `openSettings`, `showLayout`, `back`, `selectRoot`) |
| A picker | `kit/PickerSheet.tsx`, `create/parts.tsx` | `SelectChip` (a chip) and `SelectField` (a full-width field) take `value`, `options` and `onChange` as a `<select>` did; an option may add a `detail` (the second line), a `mark` and `disabled`, and a `PickerGroup` is a section. A new picker anywhere under the shell is a history entry by using either, or `usePickerState` with `PickerSheet` directly |

## Testing

- jsdom: `App.phone-shell.test.tsx` drives the shell through `phone/testing.ts`'s fake phone window
  and the window's real (jsdom) history; the units (`nav.test.ts`, `nav-history.test.ts`,
  `view.test.ts`, `place.test.ts` and the rest) are beside their files. Search and New have their
  own: `search/*.test.ts(x)` (matching, ranking and grouping, the empty query, recent places, every
  action, the keyboard) and `create/*.test.ts(x)` with `new-pane.test.ts` and
  `new-workspace.test.ts` (the agent's create input against the desktop's builder, the worktree's
  name, both delivery paths, the error paths); their hosts are `create/testing.ts`'s, a client
  store holding a state built by the daemon's own reducer. They pick the way a person does, a tap
  on the chip and one on the row. The picker itself is `kit/PickerSheet.test.tsx` (the current
  value, a pick, disabled rows, Escape, the filter, focus back on the chip, and Back closing only
  the picker over a real stack and a fake history), and the shell file drives Back over New's
  pickers through the window's history. The roots have their own:
  `inbox/PhoneInbox.test.tsx` runs the real attention pipeline over `testing-hosts.ts` hosts with a
  fake connection (the agents' events) and fake `pane-capture` and `pane-send-key` (each card kind,
  the answer path, swipe and Undo), and `workspaces/PhoneWorkspaces.test.tsx` covers hosts, an
  offline host, folds and the long press (Delete in red, hidden without the verb, dimmed on a
  host's last workspace). Deleting a workspace has `workspaces/delete-workspace.test.ts` (when it is
  offered, the words, the nested cascade and the command's fields against a fake runtime's
  settings) and `workspaces/PhoneWorkspaceDeleteSheet.test.tsx` (plain, agents, nested on and
  off, services, every worktree case under `ask`, `remove` and `keep`, a failed preview, no preview
  verb, the workspace gone under it). The session's parts (`session/`) test against a real
  runtime over a fake socket (`session/testing.ts`): the dock, the tray, the composer, the Text
  view, the pane's Copy last output (`copy-output.test.ts`) and the banner's rules each have their
  own file, and the shell file drives them together (the tray's grant confirm, Sent and "The prompt
  changed", the composer stepping the toolbar and key bar aside, Find…, Copy last output and Select
  text from the pane's actions, the Text view's Done, Back and a pane switch, the banner with Fit).
  The Panes design has three of its own: `PhonePanesPopover.test.tsx` (a workspace built by the
  daemon's reducer with three tabs and a hand-made attention model: the pills, the filter, the
  tiles' words, a tap with and without its tab, the long presses, + and Services, Escape, the
  scrim, the caret), `PhoneSessionToolbar.test.tsx` (the pill's swipe, its long press kept apart
  from a tap and a swipe, and the Panes button: its place, size, count, dot and label) and `PhoneSessionHeader.test.tsx` (the header's swipe: the
  overlay, the announcement, the ends, the edges, a swipe's click kept off ⋯ and the toggle); the
  shell file drives them together (the popover's history entry, a tile in another tab selecting
  it, the dot for another pane's permission, the swipe across tabs). The shell file also drives
  deleting a workspace: the pill's card as one history entry (Back, the scrim, Escape, its close,
  the toolbar's Back), Rename from it, Delete from the card, ⋯ and the list, landing on Workspaces
  with no history left, the snackbar, the kept toast, a refused delete, and the workspace on screen
  deleted elsewhere on the origin and on a paired host. Settings' are in
  `settings/` (the screen with fake hosts and a fake push device, the host states, the
  finished-turn choice); the badge's in `badge.test.ts` (a fake navigator, document and record);
  the worker's decisions in `pwa/sw-state.test.ts`, with `pwa/push-state.test.ts` holding the
  page's and the worker's spellings together and `pwa/sw.test.ts` pinning the push handler's
  order (shown first, counted after). The key bar's bytes are measured against the real engine in
  `terminal/KeyBar.test.tsx`, and its gestures, sets and Ctrl panel in
  `terminal/KeyBar.gestures.test.tsx`. The chat's parts test beside their files in `chat/`: the
  rules as pure functions (`layout.test.ts` for the grouping and the keys, `tool-facts.test.ts` for
  the summaries' emphasis, the facts, the C3 head and tail and the error line, `diff.test.ts` for
  the numbering and the 40-line cap, `mount.test.ts` for the long list's window,
  `announce.test.ts`, `keep-place.test.ts`), `markdown.test.tsx` for the HTML rebuild's edge cases
  and hostile input, `ChatList.test.tsx` and `parts.test.tsx` for the parts in place (5,000 items
  among them), and `a11y.test.tsx`, axe-style checks written out (names, nesting, alt text,
  `aria-expanded`, ids, roles, keyboard-reachable scrolling, 44 pt targets) over every lab scene.
  Chat in the session: `feed.test.ts` (windows, appends in place, pages, resets, the pending call),
  `sends.test.ts` (the dock's bubbles and their matching), `ChatList.follow.test.tsx` (following,
  the "N new" pill, anchoring and paging over a laid-out list), `PhoneChatView.test.tsx` (the view
  against the fake transport: opening, coming back, reconnects, resets, every empty state, paging,
  the pending card and the tray's room, bubbles, Show all, the working row, the image viewer),
  `lightbox-gestures.test.ts`, `ws-transport.test.ts` (the wire over a real runtime and a fake
  socket), `ws-transport.daemon.test.ts` (the client's own runtime and adapter against a booted
  daemon serving a synthetic transcript: the pane's `transcript` for C1, the window and its title,
  a live append in place, the pending call only while the pane waits, paging back, a thumbnail and
  the full picture through the route, and Show all), `t1-scenes.test.ts` (T1's own transcripts through the fake transport, and the lab's JSON
  of them kept current) and `session/session-view.test.ts` (places and their memory). At the
  assembly, `App.phone-chat.test.tsx`: the default place, the toggle and its memory, C6 (no
  `attach-pane` or `resize-pane` while Chat shows, attach on Terminal, detach back in Chat, none
  under a Text view over Chat), raw keys through Terminal, Watch in Terminal, the image viewer as a
  history entry, the dock's bubble and a failed send, Copy last output and a pane switch. Wave 3
  adds `PhoneChatView.t8.test.tsx` (subagent chats, Find in Chat, Select text, the text size),
  `find.test.ts`, `plain-text.test.ts`, `text-size.test.ts`, `session/keyboard-proxy.test.tsx`
  and `inbox/transcript-reply.test.ts` (C10); the file viewer's own ([The file
  viewer](#the-file-viewer)); and the attachments' `attach/*.test.ts` (preparation, the metadata
  strip, the routing of photos and files, uploads, file kinds and the upload paths in a prompt, the
  share target with a PDF), `session/PhoneComposer.test.tsx`, `composer-send.test.ts` and
  `composer-memory.test.ts` (the `+` and its sheet, the chips, the send order for mixed
  attachments, the draft), `chat/sends.test.ts` and `chat/parts.test.tsx` (the bubbles' file chips
  and `shownPromptText`), with `pwa/manifest.test.ts` and `pwa/sw.test.ts` for the share target's
  manifest and worker; the daemon's `ws/upload.test.ts` (the safe name, the caps, the modes, a
  plugin refused).
- Real browser: the UI audit's phone lane (`phone-shell`, `phone-view-toggle`, `phone-landing`,
  `phone-keyboard-inset`, `phone-key-bar*`, and Chat's `phone-chat`, `phone-chat-tray`,
  `phone-chat-attach`, `phone-chat-attach-files`, `phone-chat-long`, `phone-chat-threads`, `phone-chat-perf` and
  `phone-chat-files`, `scripts/ui-audit/lib/chat-steps.mjs`) and the phone halves of the plugin
  scenarios. The Chat steps write SYNTHETIC transcripts (T1's fixture builders) into the audit
  sandbox's own `~/.claude/projects/`, send the hooks through the sandbox CLI, and stand a raw
  second client in for the Mac: `phone-chat` drives C1, the header's title, the window, the
  thumbnail on the route, Show all, paging, a live append, the image viewer and Back, the folds held in place (the newest turn's summary a quiet line that is no button and opens nothing, its "3 earlier steps" alone opening and closing it, an earlier turn's Worked still a toggle, and every step that showed keeping its glyph, height and words as it opens and closes), a merge turn's "Files changed" (three edited chips with their lines, no "+0", the 60 files of a synthetic `bashEditDiff` as one "60 files changed by commands" chip whose list opens and closes in place), and C6 both
  ways (no attach in Chat, attach on Terminal, the Mac's grid back on the way back);
  `phone-chat-tray` the amber card above the real tray only while the pane waits on a permission
  menu drawn on its screen; `phone-chat-attach` a synthetic photo picked into the composer,
  uploaded, prepared (upright, no EXIF or GPS) and sent, and `phone-chat-attach-files` a synthetic
  PDF and text file chosen through `+` then Files, uploaded unchanged, sent and drawn as file chips
  ([Photos and files](#photos-and-files)); `phone-chat-long` a
  transcript of over 5,000 items paged to its start with at most 1,000 rows mounted and the
  reader's row held through every page; `phone-chat-threads` a subagent's chat pushed and Back,
  Find in Chat to a folded match, the text size, and C10's Finished card from the transcript;
  `phone-chat-perf` the long session's costs under CPU throttling, written to
  `phone-chat-perf.json`; `phone-chat-files` the file steps as rows with their kinds' icons, a doc's Read row to its markdown viewer, Back both ways, and
  the Mac told nothing ([The file viewer](#the-file-viewer)).
  `phoneShowLayout` (in `audit.mjs`) reaches the grid the way a person does, and `phoneToRoot` and
  `phoneRevealWorkspace` in `scripts/ui-audit/lib/workbench.mjs` take a scenario back to a root and
  bring a workspace's row on screen. The `phone-new-workspace` scenario drives New's Workspace and
  Agent kinds against real git (a worktree off a freshly fetched main, an agent started in it with
  its prompt, a fake agent standing in for a real one) and Search's field; its pickers are tapped
  open and picked from by touch, and the system's Back is checked to close the Location picker and
  leave New. The audit's `phone-shell` step only opens and cancels Delete (the list's long press,
  the pill's card, ⋯), since its roster must come out unchanged; the `phone-delete-workspace`
  scenario does the real deletes against its own sandbox daemon: from the list, from the pill's card
  and from ⋯, and one with a worktree holding uncommitted changes (made under the sandbox's temp
  directory) removed with its switch on, checked on disk and through the CLI.
- By hand: `node scripts/dev-hmr.mjs --state /tmp/kelpi-hmr` and open the printed URL with
  `&form=phone`. Use a short state path: the daemon's Unix socket lives under it, and macOS caps
  socket paths at 104 bytes.
