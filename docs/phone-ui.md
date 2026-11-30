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

### The key bar

One bar per window (`terminal/PhoneKeyBar.tsx` mounts `terminal/KeyBar.tsx`), 50 px tall, shown
for a live terminal pane with the keyboard up or down. It has three zones:

    [Esc][Ctrl] | middle: scrolls, chosen by the pane's kind | [←][↓][↑][→][⏎]

- **The ends are fixed.** Esc and Ctrl on the left; the four arrows and Enter on the right, so any
  agent menu can be answered with the keyboard down. Keys are drawn 40 px tall (46 wide for a
  modifier, 34 for an arrow, 40 for Enter); each key's button is the bar's full height.
- **The middle follows the pane's agent kind** (`keyBarSetFor`), which the shell passes to
  `PhoneKeyBar` as `agentKind` (omitted is the shell set). Claude Code: ⇧Tab ⌃C / @ ⌃J ⌃O ⌃R !
  PgUp PgDn. Codex: ⌃C / @ ⌃J ⌃G ⌃O ⌃R. Shell: Tab Alt | / - ~ ` ⌃R ⌃D ⌃Z ⌃L Home End PgUp PgDn.
  Every set ends with Paste and then the keyboard toggle (Show or Hide, by what the viewport
  measures). A fade on the middle's edge says there is more to scroll to.
- **Gestures, decided when the finger lifts**, so a tap stays a tap (under 16 px of travel):
  - hold an arrow to repeat it: after 400 ms, then every 80 ms, then faster;
  - swipe up (16 px, mostly vertical) for the alternate: PgUp, PgDn, Home and End off the arrows,
    and the small symbol in a symbol key's corner (`/` gives `\`, `-` gives `_`, `|` gives `&`);
  - hold Enter for ⌃J, a newline that does not submit (the key shows ⌃J while held);
  - hold Ctrl for the Ctrl panel: ⌃C ⌃D ⌃Z ⌃L ⌃R ⌃A ⌃E ⌃K ⌃U ⌃W, Alt, Paste, F1 to F12, and for an
    agent pane its slash commands (typed, never submitted). It closes on a choice, a tap outside
    it and the back gesture (it owns one history entry while open).
- **Modifiers are one-shot.** A double tap within 400 ms locks one: a locked modifier is filled and
  underlined and applies to every key, the soft keyboard's included, until it is tapped off.
- **Feedback.** Every key draws a pressed state; on Android a key also ticks `navigator.vibrate(8)`
  (iOS has no vibration for a page).
- **A hardware keyboard puts the bar away.** The signal is a trusted keydown of a modifier key on its
  own (Shift, Control, Alt, Meta with a physical `code`), which no phone software keyboard sends;
  the bar comes back when a software keyboard measurably takes space or sends a key
  (`terminal/hardware-keyboard.ts`). The content row gives the bar's height back to the panes
  while it is away, and carries `data-phone-hardware-keyboard`.

### Gestures on the terminal

- One finger drags the scrollback (or sends wheel reports to an application that asked for the
  mouse); a tap raises the keyboard; a long press selects the word under it and offers a Copy pill.
- **A double tap** selects the word under it and offers it the same way. It never pastes: the
  second tap is consumed (`terminal/touch-scroll.ts`).
- **Two fingers** pan a grid sized by another client, or **pinch** to change this phone's text
  size: whichever moves 24 px first, the midpoint (a pan) or the distance between the fingers (a
  pinch). The pinch previews as a scale with "Text size N" over the pane and commits on release,
  clamped to 9 to 20, to `localStorage` only (`terminal/phone-font-size.ts`); the daemon's font
  sizes are shared with the desktop and are never written. A pane this phone sizes gets a new
  grid; a pane sized by another client keeps its grid and only its canvas changes.

## Theming

Colours are mixes of the chrome tokens (`style.ts`), so the shell follows the light and dark presets.
The few things that need a different rule per bucket (the accent fill and the text on it, raised
cards, shadows, the scrim) are CSS variables the shell writes on its root (`phoneThemeVars`).
Workspace avatar letters pick dark or white text by the swatch's luminance.

## Testing

- jsdom: `App.phone-shell.test.tsx` drives the shell through `phone/testing.ts`'s fake phone window;
  the units have their own files beside them. The key bar's bytes are measured against the real
  engine in `terminal/KeyBar.test.tsx`, and its gestures, sets and Ctrl panel in
  `terminal/KeyBar.gestures.test.tsx`.
- Real browser: the UI audit's phone lane (`phone-shell`, `phone-landing`, `phone-keyboard-inset`,
  `phone-key-bar*`) and the phone halves of the plugin scenarios. `phoneToLanding` and
  `phoneRevealWorkspace` in `scripts/ui-audit/lib/workbench.mjs` take a scenario Home and page Home
  to the host that holds a workspace.
- By hand: `node scripts/dev-hmr.mjs --state /tmp/kelpi-hmr` and open the printed URL with
  `&form=phone`. Use a short state path: the daemon's Unix socket lives under it, and macOS caps
  socket paths at 104 bytes.
