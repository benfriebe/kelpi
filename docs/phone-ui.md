# Phone UI

The client's phone shell: what is on each screen, the rules behind the parts that are easy to get
wrong, and where the code lives. Everything here is gated on `chrome/form-factor.ts`; a desktop
window never mounts any of it. The code is `packages/client/src/phone/`, assembled by
`PhoneShell.tsx`.

## Screens

| Screen | What it shows | Code |
| --- | --- | --- |
| Home | Needs you (or All clear, or "Can't reach any host"), a pager with a card per host, and the workspaces of the host the pager is on as tiles | `PhoneHome.tsx` |
| Pane | The pane's header (name, status, view toggle, actions), the pane itself, the key bar for a terminal, the strip (pane pager, reply chips, attention pill) and the location bar | `PhoneShell.tsx`, `PhonePaneChrome.tsx` |
| Tab chips | Once the workspace has a second tab, a row of chips under the pane header, one per tab in bar order with its status dot, then a +; a tap shows that tab (workspace-feature.md §12) and the pane follows the daemon's focus into it, + opens a new tab (the host's "A new tab opens"), and a long press opens the tab sheet. Every tab verb goes over the connection of the host on screen, the origin or a paired one (`createWorkspaceTabActions` per host). The row scrolls the tab on screen into view, steps aside while the software keyboard is up (as the strip and the bar do), and keeps + beside the `tablist` rather than in it | `PhoneTabChips.tsx` |
| Tab sheet | A chip's long press (or right-click): Rename tab (the one-field prompt), Duplicate tab, Move to workspace (that host's other workspaces), Close tab (asks first when the tab holds agents, the desktop's close-tab gate) | `PhoneShell.tsx`, `PhoneMenuSheet.tsx`, `PhonePromptSheet.tsx` |
| Location bar | `host › workspace › pane` at the bottom; each segment opens the picker at its level. On Home: the host and Jump to… | `PhoneLocationBar.tsx` |
| Picker | One card above the bar with three levels: Hosts (with Scan code, Paste URL, Notifications, Settings), Workspaces (groups fold as the daemon has them; New workspace), Panes (New pane: Terminal, Claude, Codex, Web, Scratch, Diff, and any plugin pane views) | `PhonePicker.tsx` |
| Needs you | Every waiting agent, grouped by host, filterable by host, with Running folded at the foot | `PhoneNeedsYouSheet.tsx` |
| Jump to… | Find a workspace or pane on any host by name | `PhoneJumpSheet.tsx` |
| Pane actions | New terminal, New tab (the way to a second tab, before the chips appear), Rename, Sync input, Take size control, Command palette, Settings, Close pane | `PhoneMenuSheet.tsx` |
| Add host | Paste a pairing URL or scan the Mac's pairing code | `PhoneHostSheet.tsx`, `PhoneQrScanSheet.tsx` |
| Notifications | Turn push on or off for this phone, each host's registration, Send a test notification | `PhoneNotificationsSheet.tsx` |

Home is the shell's `landing` screen (`view.ts`): where the phone starts when nothing is
remembered, and nothing of any host streams while it is up. The header's ‹ goes Home in one tap;
picking a host in the bar goes Home on that host. Which host Home's pager is on is remembered
(`place.ts`, `kelpi.phone.home-host`).

## Attention

`attention.ts` derives what needs the person from every host at once (`fleet.ts` reads every host's
store as one value):

- a pane is **waiting** when its status is `waitingForInput`, its workspace is not muted, and its
  host is connected (a disconnected host's mirror is the last thing it said);
- a pane is **running** when its status is `running`.

Home's row, the host card badges and pager dots, the outlined tiles, the bar's workspace dot, the
picker badges, the Needs-you sheet and the pill all read that one derivation. The pill counts what
waits elsewhere: the pane on screen is left out.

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
proceed. A card too small for the whole menu (Home's) shows its first and last answers, never the
far-reaching ones between ("Yes, and don't ask again").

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
background or with the phone locked (agent-lifecycle.md §7.8 has the daemon half). The picker's
Hosts level has a Notifications row; its sheet turns push on, lists each host with its state, and
sends a test from each.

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
  (Home, the pill, the origin's toasts) show what waits. The remote hosts' runtimes also report
  the page hidden now, so a host stops treating a pocketed phone as watching the pane it last
  showed.
- **A tap opens the pane.** The service worker writes the target down in cache storage
  (`kelpi-push-open`, taken by the shell on load and on coming back on screen, for at most a
  minute), then focuses an open window and posts the target to it, or opens a fresh one on
  `#kelpi-open=<host>/<workspace>/<pane>`, which the shell reads once and takes off the address.
  The written-down copy is for iOS: a Home Screen app launched by the tap is already a window
  before it has loaded, so the message reaches a page with nobody listening and no fresh window
  is opened. The shell waits for that host to be dialled and its workspace to arrive.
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

There is no daemon verb that starts an agent, so New pane → Claude or Codex opens a terminal and
types the command. It waits first: a new pane's PTY is spawned only when a client attaches at its
real size (`pty/spawn-gate.ts`), and both `pane-send` and `pane-capture` force that spawn. The phone
gives itself time to attach the pane (it is the focused pane, so it is the one on screen), then
waits for the shell's first output, then types (`new-pane.ts`).

## The keyboard

The strip and the bar sit below the content row. A software keyboard reaches the page in one of two
ways:

- **as an inset** (iOS, Chrome's default): the keyboard rises over an unchanged window and covers
  the strip and the bar first. `PhoneKeyBar` pads the content row only by the part of the keyboard
  above them (`belowPx`, measured by the shell), so the key bar sits on the keyboard and nothing
  steps aside mid-animation;
- **as a shorter window** (`interactive-widget=resizes-content`, Chrome on Android): the browser is
  resizing the layout anyway, so the shell takes the strip and the bar away for as long as the
  window is short (`keyboard.ts`), unless a sheet is open.

## The composer (built, not yet mounted)

`phone/session/PhoneComposer.tsx`: the session dock's text field (DESIGN.md 3.4). Nothing mounts it
yet; task B2 puts it in the session dock. Until then the phone lab shows it (below).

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
  and Codex, ⌃C for a shell. Once the field has text, **Steer now** and **Queue for next turn**
  appear under it (prototype Running.dc.html).
  - Queue sends at once, exactly like Send. Claude Code accepts typed input while it works: Enter
    puts the message in its command queue and shows it under the input ("Press up to edit queued
    messages"). It does not always wait for the end of the turn: the binary consumes queued prompts
    with the reason `absorbed_mid_turn` and attaches them as `queued_command`, so Claude can read a
    queued message at its next tool round. A queued message that is absorbed and then interrupted
    shortly after is put back in the queue (`requeueIfInterruptedWithinMs`). For Codex the phone
    makes no claim. Nothing here was tried against a running agent.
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
- **The accessory row** shows while the field has focus: Esc, ⌃C, ⇧⇥, `/`, `@`, ↑. Esc and ⌃C go to
  the pane with `pane-send-key`. `/` and `@` go into the draft at the caret. Every key keeps the
  field focused, so a tap does not drop the keyboard. ⇧⇥ has no `pane-send-key` name: the daemon
  takes `enter, tab, escape, space, backspace, arrows, ctrl-c` and single printable characters, and
  a `pane-send` of `ESC [ Z` would lose its ESC to the paste filter. So ⇧⇥ writes `ESC [ Z` to the
  pane's PTY stream, which works only while this page has the pane attached (the Terminal view is
  mounted); otherwise the composer says "Open the Terminal view to send ⇧⇥". Adding a `shift-tab`
  named key to the daemon (`NAMED_KEYS`, `encodeNamedKey`) would make it work everywhere.
- **Props**: `runtime` (the host's), `hostKey`, `paneID`; optional `agentKind` and `status`
  (read from the runtime's store when left out), `autoFocus`, `onSent`, `onFocusChange`,
  `writeRaw` (the ⇧⇥ path), and test seams `memory` and `sleep`.
- **Code**: the rules are plain modules with their own tests: `composer-send.ts` (layout, stop
  key, the send sequence including Steer), `composer-memory.ts` (drafts, in-flight sends, history
  storage), `composer-history.ts` (the ↑ walk).

## The Text view (built, not yet mounted)

`phone/session/PhoneTextView.tsx`: the pane's screen and scrollback as selectable, wrapping text
(DESIGN.md 3.4 "Text" and 4.3, prototype Reader.dc.html). Nothing mounts it yet; task B2 makes it
the session's Text view, and Chat shows it until the transcript view exists.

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
  they were drawn, and on a phone those rows wrap again, raggedly. Box-drawn regions fare worst:
  Claude Code's permission box is drawn as wide as the pane, so each border line is longer than
  the phone's width and wraps onto a line of its own. Keeping runs of box-drawing lines unwrapped
  inside a horizontally scrolling block would fix the frame, at the cost of panning to read what
  is inside it (DESIGN.md principle 7), so it is left for B2 to decide. A full-screen program (the
  alternate screen) has no scrollback, and the view says so. Reflowing agent output properly needs
  the daemon to keep the text the program meant: either the transcript (the planned Chat view, D3)
  or a capture mode that reports each row's hard and soft line ends together with the width it
  was drawn at.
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
  line with it. The copy happens inside the tap, which Safari requires.
- **Find** marks every case-insensitive match (at most 2000), starts at the newest, and steps with
  ↑ and ↓, wrapping at both ends. Enter in the field steps to the previous (older) match.
- **A− and A+** set the text size from 10 to 24 px (default 14). The size is kept on this phone
  (`kelpi.phone.text-view.size`), never in daemon state.
- **Props**: `runtime`, `paneID`, `visible`; test seams `pollMs`, `storage`, `copyText`.

## The phone lab

`phone/session/lab/` renders the composer and the Text view at phone size against a real daemon,
before they are mounted in the shell. It is a second HTML page rather than a flag inside the app:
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

## Theming

Colours are mixes of the chrome tokens (`style.ts`), so the shell follows the light and dark presets.
The few things that need a different rule per bucket (the accent fill and the text on it, raised
cards, shadows, the scrim) are CSS variables the shell writes on its root (`phoneThemeVars`).
Workspace avatar letters pick dark or white text by the swatch's luminance.

## Testing

- jsdom: `App.phone-shell.test.tsx` drives the shell through `phone/testing.ts`'s fake phone window;
  the units have their own files beside them.
- Real browser: the UI audit's phone lane (`phone-shell`, `phone-landing`, `phone-keyboard-inset`,
  `phone-key-bar*`) and the phone halves of the plugin scenarios. `phoneToLanding` and
  `phoneRevealWorkspace` in `scripts/ui-audit/lib/workbench.mjs` take a scenario Home and page Home
  to the host that holds a workspace.
- By hand: `node scripts/dev-hmr.mjs --state /tmp/kelpi-hmr` and open the printed URL with
  `&form=phone`. Use a short state path: the daemon's Unix socket lives under it, and macOS caps
  socket paths at 104 bytes.
