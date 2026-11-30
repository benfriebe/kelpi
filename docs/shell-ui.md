# Shell UI — behavioral specification

Subsystem: the app shell / chrome of Kelpi — everything the user sees around the terminal
surfaces. This is a UI behavior inventory of the shell as it is: the daemon serves the state
and the web client renders this chrome, inside the Electron shell or in a plain browser tab.
Sizes are given in CSS-pixel-equivalent points; treat them as a starting layout, not a pixel
contract.

This inventory describes bundled chrome and native pane behavior. The
[sidebar](plugin-features.md), [toolbar/status](plugin-chrome.md),
[document](plugin-documents.md), [terminal](plugin-terminals.md) and
[browser](plugin-browser.md) contracts allow replacement views while Kelpi retains native
session ownership and recovery. [Custom plugin panes](plugins.md) participate in the same grid.

Where the behavior lives: the client chrome in `packages/client/src/chrome/` (TopBar,
WorkspaceTabBar, Sidebar,
sidebar-model, SidebarResizer, Inspector, CommandPalette, palette, StatusFooter, HelpOverlay,
ContextMenu, NewWorkspaceSheet, QuitConfirmDialog, theme, presets, icons), the pane grid in
`packages/client/src/grid/` (PaneGrid, PaneHeader, FocusRing, PaneSearchOverlay, divider,
tokens), the menus, sheets and drop routing assembled in `packages/client/src/App.tsx`, and
the Electron shell in `packages/shell/src/` (main, launch, window-state, titlebar, appearance,
quit, quit-prompt, settings, status, agents, icon, menu, notify). Layout math is
`packages/core/src/layout/` (`frames.ts`, `types.ts`); the chrome and suppression settings are
`packages/core/src/config/chrome.ts` and `packages/core/src/config/general.ts`, served by the
daemon (`packages/protocol/src/ws/settings.ts`).

---

## 1. Window structure

One main window. Default vertical stack, with bundled Workspaces on the left and Inspector
on the right; either sidebar can host either feature or a compatible plugin:

```
┌──────────────────────────────────────────────────────────┐
│ WindowTitleBar (32 high, custom-drawn, traffic lights    │
│ float over its left edge; sidebar toggle + ••• menu      │
│ follow them, then the workspace's tabs; inspector        │
│ toggle at its right edge)                                │
├──────────┬───────────────────────────────┬───────────────┤
│ Sidebar  │ Pane grid (active workspace)  │ Inspector     │
│ (optional│                               │ (optional,    │
│ 180–480, │                               │ fixed 280)    │
│ default  │                               │               │
│ 220)     │                               │               │
├──────────┴───────────────────────────────┴───────────────┤
│ StatusBarView (24 high, bottom footer)                   │
└──────────────────────────────────────────────────────────┘
```

- Window minimum size 600 × 400.
- The middle row is clipped to its own bounds so full-height pane dividers can never draw
  up into the title bar.
- Sidebar visibility (`isSidebarVisible`) and inspector visibility (`isInspectorVisible`)
  are app-level booleans toggled by keybindings (`toggle_sidebar`, default ⌘⇧S;
  `toggle_inspector`, default ⌘I) and by the title-bar controls. Toggling animates
  (default ease, ~0.25s).
- Workspaces has a 1px divider line on the edge nearest the pane grid (theme `divider`
  color: its right edge when placed left, or its left edge when placed right) and an
  invisible resize handle at that edge: zero-width strip with a ±3pt hit inset, shows a
  left-right resize cursor on hover, drag adjusts width clamped to **[180, 480]** (measured
  from the width at gesture start, so the edge tracks the cursor). In a narrow window, the
  sidebar leaves space for the Inspector and aims to reserve 160 px for the pane grid,
  down to the 180 px sidebar minimum. The saved width returns when space is available again. The width is client-local
  (persisted per browser/window in `localStorage` under `kelpi.sidebar.width`; never daemon
  state; `packages/client/src/chrome/SidebarResizer.tsx:9-56`). The gesture ends on
  `pointerup`, on `pointercancel`, on the handle unmounting mid-drag, and on the window losing
  the pointer (see "Recovering a stuck window" below); every one of those routes fires
  `onResizeEnd` and commits the width if the drag resized the sidebar.
- When no workspace is active, the pane-grid slot shows an empty state: a large terminal
  glyph (48pt, very faint), "No workspace selected" (secondary text), and a
  "Create Workspace" button that opens the New Workspace sheet.
- A command-palette overlay can cover the middle row (see §7).
- Dropping a `.md` file on the window (outside a terminal) opens it as a markdown pane, a
  `.csv`/`.tsv` file as a csv table pane (issue #324, [csv-pane.md](csv-pane.md) §2), and an
  image as an image pane ([content-panes.md](content-panes.md) §12), the same route as Finder
  Open With; any other drop shows an "Open file" failure toast.
  Dropping onto a **terminal** instead types the dropped path(s), shell-escaped and
  space-separated, into that pane, for every file type (a `.md` included) and for folders. It is
  the only drop route that accepts several files or a non-markdown path (`onDrop` in
  `packages/client/src/App.tsx`; terminal-surface.md §12.4). A drop from Finder carries no path
  the page can read, so in the desktop app the window's shell reads the paths off the dropped
  `File`s through the daemon (`resolve-dropped-files`, #288). In a browser, a Finder drop onto a
  terminal types nothing and shows a "Drop file" toast that says why. No drop highlight is
  painted (UI-FIDELITY H20): the OS drag cursor is the feedback.
  ⌘V of a **copied** file whose clipboard has a file link and no text (CleanShot's Copy) types
  the same path a drop of it would. The page cannot see a file link on the clipboard, so the
  window's shell reads it off the pasteboard through the same loop (`resolve-clipboard-files`,
  #382; terminal-surface.md §12.2 step 3), and a browser shows a "Paste" toast that says why it
  cannot. A Finder Copy also puts the file's name on the clipboard as text, so ⌘V types the name.

### Single-window discipline (macOS)

Kelpi keeps exactly one main window. The Electron shell takes the single-instance lock at
launch (`packages/shell/src/main.ts:1419-1441`): a second launch exits immediately after
handing its arguments to the running shell, which raises its window and forwards any markdown
or csv path among them as a file-open (`OPEN_FILE_EXTENSIONS`: `md`, `markdown`, `csv`, `tsv`).
`open-file` events (Finder Open With) are routed into that same window and other paths are
ignored. The bundle declares a "Markdown Document" type and a "CSV Document" type (system UTIs
`public.comma-separated-values-text` and `public.tab-separated-values-text`), both Editor with
rank Alternate, so Kelpi is offered in Open With without taking anyone's default. Closing the window is not quitting: the app
stays in the Dock and the tray, and a Dock click re-shows the window onto the same sessions.
The web client is naturally single-window per tab.

### Window frame persistence (Electron shell)

The shell persists, outside the DB, in `window-state.json` under the Electron user-data
directory (`packages/shell/src/window-state.ts:43-67`):

- the windowed frame (`bounds`) on every move/resize, debounced ~400ms and **skipping** saves
  while fullscreen or minimised, so the stored frame is always the windowed one
  (`packages/shell/src/main.ts:272-289`);
- a `fullScreen` boolean; on launch the windowed frame is restored first, then fullscreen is
  re-entered if the flag is set;
- a `visibleOnAllWorkspaces` boolean: the tray's "Show on All Desktops" checkbox (§9) toggles
  Electron's `setVisibleOnAllWorkspaces` and persists it here, and it is re-applied when the
  window is created (`packages/shell/src/main.ts:226-251`, `:529-541`). Kelpi owns this toggle
  itself rather than reading the Dock's "Assign To" binding, so an assignment made from the
  Dock menu lasts only for that session while the in-app toggle survives a relaunch.

On restore, the frame is clamped (`clampBoundsToDisplays`,
`packages/shell/src/window-state.ts:120-149`): kept verbatim if some display's work area
fully contains it and shows its top 28pt "drag strip" with at least 80pt of grabbable width;
else shifted (shrunk to fit) into a display that still shows a grabbable slice of the strip;
else recentred on the primary display. This prevents restoring a window whose title bar is
off every remaining display.

---

## 2. Theming (ChromeTheme)

The app chrome (sidebar, title bar, pane headers, footer, sheets, palette) uses its own
palette, deliberately independent of the terminal (ghostty) theme. It is resolved — never
stored in app state — from three inputs:

1. `chromeAppearance` preference: `"system" | "light" | "dark"`. `system` follows the OS
   appearance live; `light`/`dark` force the whole window scheme.
2. The OS color scheme (for the `system` case).
3. Per-appearance user color overrides (Settings ▸ Appearance), stored as
   `"<light|dark>:<key>" → "RRGGBB"` strings in the daemon's `chrome-colors` setting
   (`packages/core/src/config/chrome.ts`).

### Token set and preset values

```ts
interface ChromeTheme {
  // surfaces
  windowBackground: Color;   // gaps between panes / behind empty grid
  sidebarBackground: Color;
  surfaceBackground: Color;  // sheets, palette, popovers, Settings
  headerBackground: Color;   // pane headers, search overlay, resize overlay
  footerBackground: Color;   // bottom status bar AND the title bar
  // text
  textPrimary: Color;
  textSecondary: Color;
  textTertiary: Color;
  // structure
  divider: Color;
  selectionFill: Color;      // sidebar selected/active row fill (accent @ ~0.16/0.24)
  selectionStroke: Color;    // sidebar selected/active row outline
  accent: Color;             // sidebar highlight + global tint
  onAccent: Color;           // text/glyphs on an accent fill (filled buttons, checked boxes)
  paneFocus: Color;          // focused-pane border (independently themable)
  // semantic status
  statusRunning: Color;
  statusWaiting: Color;
  statusInactive: Color;
  activeAgent: Color;        // amber agent badge / elapsed timer
  groupBandOpacity: number;  // fill opacity for group header bands
}
```

| token | light | dark |
|---|---|---|
| windowBackground | `#EAE8E2` | `#0A0A0C` |
| sidebarBackground | `#EFEEE9` | `#0C0C10` |
| surfaceBackground | `#FFFFFF` | `#101013` |
| headerBackground | `#F7F6F2` | `#13131A` |
| footerBackground | `#EFEEE9` | `#0C0C10` |
| textPrimary | `#2B2B2E` | `#E6E6EA` |
| textSecondary | `#6B6C70` | `#9A9AA0` |
| textTertiary | `#9A9A96` | `#6A6A72` |
| divider | `#DEDCD5` | `#24242B` |
| selectionFill | `#5E8AC4` @ 0.16 | `#5276B8` @ 0.24 |
| selectionStroke | `#5E8AC4` | `#5276B8` |
| accent | `#5E8AC4` | `#6F9BD8` |
| onAccent | `#FFFFFF` | `#FFFFFF` |
| paneFocus | `#5E8AC4` | `#6F9BD8` |
| statusRunning | `#4FA46B` | `#5FBE89` |
| statusWaiting | `#5E8AC4` | `#6F9BD8` |
| statusInactive | `#9A9A96` | `#8A8A92` |
| activeAgent | `#A97C17` | `#D3A329` |
| groupBandOpacity | 0.30 | 0.22 |

### Overridable keys

User overrides exist for: `windowBackground`, `sidebarBackground`, `footerBackground`,
`headerBackground`, `surfaceBackground`, `accent`, `paneFocus`, `divider`,
`statusRunning`, `statusWaiting`, `statusInactive` (the last three form a separate
"Agent status" settings section). Overriding `accent` ALSO rewrites `selectionStroke`
(same value), `selectionFill` (accent @ 0.18) and `onAccent` (`#0A0A0C` when the accent's
perceived luminance is above 0.8, so a white accent keeps its button labels; white otherwise,
which every shipped preset gets). `textPrimary/Secondary/Tertiary`,
`activeAgent`, and `groupBandOpacity` are not user-overridable. Overrides are stored per
concrete bucket (`light:` / `dark:`) — a color picked in dark mode never leaks into
light mode.

Resolution algorithm:

```
base   = appearance == system ? (osDark ? darkPreset : lightPreset)
                              : presetFor(appearance)
bucket = concrete bucket string ("light" | "dark") for the resolved appearance
for key in overridableKeys:
    hex = overrides["<bucket>:<key>"]; if valid RRGGBB → apply
```

### Sidebar tint knobs

Additional appearance settings, threaded to the sidebar as environment values:

```ts
interface SidebarFillStroke {
  avatarFill: number;    // default 0.20 — workspace avatar fill opacity
  avatarStroke: number;  // default 0.45 — avatar border opacity
  groupFill: number;     // default -1 = "use theme.groupBandOpacity"
  groupStroke: number;   // default 0.0 — group band border opacity
}
// plus sidebarColorIntensity: number (default 1.0) — multiplies all of the above
```

Effective opacity is always `min(1, value * intensity)`.

### Built-in chrome themes

A preset gallery the user can apply in one click (writes the palette into the matching
bucket's overrides and switches Light/Dark to suit; the terminal theme is untouched).
Eight presets: **Dracula, Nord, Gruvbox Dark, Tokyo Night, Catppuccin Mocha, Monochrome**
(dark) and **Solarized Light, Gruvbox Light** (light). Monochrome is Kelpi's own: a black
ground with white accents, and greys for the running and inactive agent dots. Each specifies the 11 overridable colors
(the exact hex tables are `BUILT_IN_CHROME_THEMES` in `packages/client/src/chrome/presets.ts`).

### Theme sharing

`ChromeStyleTheme` is a shareable JSON bundle:

```json
{
  "version": 1,
  "name": "My Look",
  "colorOverrides": { "dark:accent": "BD93F9", "light:divider": "DEDCD5" },
  "sidebarColorIntensity": 1.0,
  "sidebarAvatarFillOpacity": 0.20,
  "sidebarAvatarStrokeOpacity": 0.45,
  "sidebarGroupFillOpacity": -1,
  "sidebarGroupStrokeOpacity": 0.0,
  "sparklineColorHex": "BD93F9",
  "sparklineWidth": 28,
  "sparklineStyle": "line"
}
```

Two wire forms: a pretty-JSON `.nextheme` file (the pre-port extension, kept so existing
theme files still import; `packages/client/src/chrome/presets.ts:271-276`), and a one-line
share code `kelpi-theme:<base64(compact JSON)>`. Import accepts the prefixed code, bare base64, or raw
JSON pasted directly. A `version` greater than the app's known version is rejected with
"This theme was made with a newer version of Kelpi (vN)."; junk input → "That doesn't look
like a Kelpi theme." Importing restyles chrome only — it never changes the recipient's
light/dark mode or terminal background.

### Terminal-background interplay ("vibrancy")

The ghostty config supplies `backgroundColor` + `backgroundOpacity` (user's terminal
theme, possibly overridden in Settings ▸ Appearance). Rules:

- Non-terminal pane bodies (markdown, scratchpad, diff, csv, web) are painted with
  `ghosttyBackgroundColor` at `ghosttyBackgroundOpacity` so they blend with the terminal
  panes.
- If `backgroundOpacity >= 1`, the window paints an opaque `theme.windowBackground`
  backdrop behind everything.
- If `backgroundOpacity < 1`, the window itself is made non-opaque (Electron: a transparent
  `BrowserWindow`) and the chrome backdrop is **not** painted, so transparent terminal
  cells see through to the desktop. Chrome surfaces (sidebar/headers/footer) still paint
  their own opaque colors.
- Appearance changes re-broadcast the config so open non-terminal panes repaint live.

Window transparency is fixed at creation. Electron cannot toggle `transparent` on an existing
window, so the shell reads `background-opacity` from the ghostty config BEFORE creating the
window (`packages/shell/src/appearance.ts:7-12`, `packages/shell/src/main.ts:396-428`) and
tells the page with `?windowTransparent=1`. At opacity 1 the opaque window's `backgroundColor`
is the theme's `windowBackground`, kept live on appearance changes. A later settings write
that crosses the 1.0 boundary is detected (`transparencyNeedsRelaunch`) and reported once per
run with a desktop notification, "Window transparency changes on next launch"; changes on the
same side of 1.0 apply live (`packages/shell/src/main.ts:749-766`).

### Utility formats used across the chrome

- `chromeHomeAbbreviated(path)`: home dir → `~` (`/Users/x` → `~`, `/Users/x/a` → `~/a`).
- `chromeElapsedLabel(start, now)`: `"Ns"` under a minute, `"Nm Ss"` under an hour,
  `"Nh Mm"` above; negatives clamp to 0.

---

## 3. Title bar

Custom 32pt-high bar drawn as content at the very top (the shell creates the window with
`titleBarStyle: 'hiddenInset'`, `packages/shell/src/titlebar.ts:62-69`; the browser client has
no native bar to hide).
Background = `theme.footerBackground` with a 1px bottom divider.

Left to right: the leading controls (§3.2), then the tabs of the workspace that fills the pane
area (§3.3), this daemon's or a paired daemon's, then the trailing controls (§3.2). With no
workspace the centred identity cluster (§3.1) stands where the tabs would be.

**Drag & double-click:** empty bar area drags the window; double-click in the strip
(excluding the two gutter insets) performs the user's OS "double-click title bar"
preference: Zoom (default), Minimize, or nothing. What counts as empty bar beside the tabs
is in §3.3.

### 3.1 Identity cluster

**Identity cluster** (perfectly centered, non-interactive — clicks fall through to the
drag region):

```
● WorkspaceName · 3 panes
```

- Dot (7pt): if any pane in the active workspace is `waitingForInput` → `statusWaiting`;
  else if any is `running` → `statusRunning`; else the workspace's own color. No active
  workspace → `textTertiary`, and the name falls back to "Kelpi" with no pane count.
- Name: 12pt semibold `textPrimary`; count: `textTertiary`; single line, tail-truncated.
- Horizontal clearance: the identity is centred and bounded on both sides by the wider of
  the two control clusters plus 12pt (measured live with a `ResizeObserver`, 256pt before the
  first measurement; `packages/client/src/chrome/TopBar.tsx:125-150`, `:338-353`), so a long
  name truncates before it runs under the traffic lights or the controls. The 80pt
  traffic-light gutter is only the bar's left padding.

### 3.2 Leading and trailing controls

**Leading controls** (after the traffic-light gutter, clickable;
`packages/client/src/chrome/TopBar.tsx:279-325`):

- Sidebar-toggle button (sidebar glyph), tooltip "Toggle sidebar".
- `•••` menu (`packages/client/src/App.tsx:3484-3510`): "Settings…", "Show Inspector"/"Hide
  Inspector" (toggles inspector), "Kelpi Help", then, inside the desktop shell only, a divider,
  "Install CLI", "Check for Updates…"; then a divider and "Restart Socket Server". The
  shell-only rows are omitted in a browser rather than shown disabled.

Both are tinted `textSecondary`, 13pt, 14pt apart.

**Trailing controls** (top-right, `packages/client/src/chrome/TopBar.tsx:380-563`), in order:

- Layout control: a button showing the current predefined layout's name (or "custom"),
  tooltip "Cycle layout (⇧⌘Space)", plus a chevron that opens a layout menu listing the
  predefined layouts (dismissable; web panes park beneath it).
- Synchronise-input toggle: "sync", or "sync N" with the synced pane count while active
  (accent-tinted); the tooltip explains the two-shell-pane minimum when it cannot engage.
- "take size control" chip, shown only when terminal sizing follows another connected
  window's geometry; clicking sizes the panes to this window.
- Update pill, desktop app only, shown while Kelpi knows of a release that is not installed yet:
  "Update to X" (an offer, kept after Later; "Kelpi X available" when it cannot be installed from
  where Kelpi runs), "Downloading X…", "Restart to update" (stronger accent, kept after Later),
  "Restarting…", or "Update did not finish" in amber. Closing a failed download goes back to
  "Update to X"; closing a failed install clears it. Nothing for a check in progress, "up to
  date" or a failed check (a failed check started from an offer goes back to that offer). The tooltip says what the state is and what a click does; a click
  reopens the update sheet at that state (`update-action` `show`). It reads every `update-state`
  frame, revealed or not, and a page asks for the current one whenever its connection comes up
  (`sync`), since the daemon keeps no update state (`app/update-sheet.ts` ▸ `updateBadge`).
- Connection pill: a dot colored by status plus the label (offline / connecting / connected /
  reconnecting / disconnected / refused); the last error is its tooltip.
- Inspector-toggle button (mirror glyph of the sidebar toggle), tooltip "Toggle inspector
  (⌘I)", last so it sits the same 12pt from the window edge as the sidebar toggle does.

### 3.3 Workspace tabs

The tabs of the workspace that fills the pane area (workspace-feature.md §12), drawn by
`WorkspaceTabBar` (`packages/client/src/chrome/WorkspaceTabBar.tsx`) from one view per tab
(`chrome/workspace-tabs.ts`) and placed by `TopBar.tsx`. Every gesture is a WS verb
(socket-handlers.md §4.17) and nothing is optimistic, so every window shows the daemon's tabs.

**A paired daemon's workspace** (config-keybindings.md §1.7): while one fills the pane area the
bar draws its tabs, read from that daemon's own mirror, and every tab gesture goes over that
daemon's connection (`packages/client/src/app/remote-tabs.ts`): the bar, the tab menu, the native
menu rows, the palette and the tab chords, which pass the window dispatcher even though its pane
chords stand down there. None of them reaches the hidden local workspace. A tab dragged onto a
sidebar row moves only onto that daemon's own rows (its section of the sidebar, marked
`data-remote-daemon`), over its connection; this window's rows and another daemon's take no
drop and do not light up, since a tab cannot change machine. A refused verb toasts only from
the window's own controls: the bar, the tab menu, the native menu rows, the palette and the
chords report it as a local one does, while a pane dropped from the paired daemon's grid (onto
a tab, or its header's Move to New Tab) fails quietly, like that grid's other commands. A
paired daemon always has tabs: its connection is the same handshake as this daemon's, and one
that predates tabs speaks WS generation 3 and is refused (wire-protocol.md, generation 4), so
no control here needs to ask.

**Layout:**

- The leading controls get a section of their own that ends in a full-height separator
  (`divider` color). While the sidebar is shown on the left, that section is exactly the
  sidebar's width, so the separator continues the sidebar's edge and the first tab starts where
  the first pane does; with the sidebar hidden or on the right it is as wide as its controls.
- The tabs follow, 2pt apart, then `+` and its chevron. A tab is 24pt tall in the 32pt bar and
  between 100 and 220pt wide (`TAB_MIN_WIDTH_PX`, `TAB_MAX_WIDTH_PX`), shrinking toward the
  minimum as tabs are added.
- The bar after `+` is empty space, and at least 56pt of it (`TAB_BAR_DRAG_GAP_PX`) always
  comes before the trailing controls, so the window can be grabbed however many tabs there are.
- **Overflow:** the tabs that no longer fit at the minimum width fold into a `+N` button after
  the last one, whose dot is the busiest hidden tab's status (waiting, then running, then
  idle). Its menu lists the hidden tabs by title, the first nine with their ⌥⌘N, and shows the
  one picked. The tab on screen is never folded: it takes the last visible place instead.

**A tab**, left to right:

- **Status dot** (7pt): its busiest pane, `statusWaiting` over `statusRunning` over
  `statusInactive`. A background tab with a pane waiting for input, in a workspace that is not
  muted, needs **attention**: the dot gains a halo (`statusWaiting` @ 0.28) and the title turns
  `textPrimary` semibold. A tab opened in the background and not yet shown (an agent's, under
  `agent-pane-placement = new-tab`) is **unvisited**: a hollow ring instead of the dot, and an
  italic title.
- **Kind glyph** (12pt, 75% opacity) of the pane the tab is named after, its focused pane:
  terminal, agent (a shell with an agent session), globe, document, note (scratchpad) or image.
- **Title**, tail-truncated: the tab's name, else that pane's label, else for a shell the
  agent's kind or the last component of its title (else of its directory), for a web pane its
  active web tab's title, otherwise what the pane's header shows.
- **Split count**: with two or more panes in the tab, a layout glyph and the count in
  `textTertiary`, tooltip "N panes in this tab".
- **ZOOM** badge while a pane of the tab is zoomed.
- While ⌥⌘ is held, the first nine tabs show `⌥⌘1`…`⌥⌘9`.
- **×** (tooltip "Close Tab (⌥⌘W)"): always on the tab on screen, on another tab while the
  pointer is over it, and on no tab while the workspace has only one.

The tab on screen has an accent @ 0.2 fill and a 1px inset accent @ 0.75 ring; the others are
transparent until hovered.

**`+` and its menu:** `+` (tooltip "New Tab (⌥⌘T)") opens what `new-tab-opens` names, where
`new-tab-position` puts it (config-keybindings.md §1.2). The chevron beside it opens New
Terminal Tab, New Agent Tab, New Web Tab, New Scratchpad Tab, a divider and Move Focused Pane to
New Tab (disabled while the tab on screen holds one pane).

**Gestures on a tab:**

- Click shows it; middle-click closes it (never the only tab).
- Double-click renames it in place: a field holding its name, selected (empty, with the title
  as placeholder, while it is named after its pane). Enter or a blur keeps the trimmed text, an
  empty one naming the tab after its pane again; Escape cancels.
- Right-click opens the tab menu: Rename Tab…, New Tab to the Right, Duplicate Tab (a copy just
  after it: the same layout, with new panes of the same kinds), a divider, Give Each Pane
  Its Own Tab (disabled with one pane), Merge Into Previous Tab (disabled on the first tab),
  Move Tab to Workspace ▸ (the other workspaces in sidebar order; disabled when there are none),
  a divider, Close Tab and Close Other Tabs (both disabled while there is one tab).
- Drag (4pt) reorders: the tab dims to 55% and a 2pt accent bar marks where it will land.
  Released over a workspace row in the sidebar, the tab moves there with its panes and becomes
  that workspace's tab on screen. The row lights up while the tab is over it, and only the rows
  of the tab's own daemon take it (`rowDaemon`, `chrome/tab-drop.ts` `TabDragWorkspace`).
- The strip is a `tablist` in which only the tab on screen takes keyboard focus: ← / → show the
  previous / next tab (wrapping), Home / End the first / last, F2 renames the tab on screen,
  and Shift+F10 or the menu key opens the focused tab's menu, which takes the keyboard. A tab
  focused from the keyboard draws the window's focus ring (a press never focuses a tab). Its
  accessible name carries what the dot and badges show: pane count, an agent waiting or
  running, zoomed.
- A tab dragged over its own workspace's row does not light it up: dropping there does nothing.

**Drag region:** a tab opts out of the window's drag region whole, its padding included
(`[role='tab']` in the no-drag list of `packages/client/src/styles.css`), as do `+`, the chevron
and `+N`, which are buttons. The 4pt above and below each tab, the gaps between tabs and the
empty bar after `+` still drag the window. While a pane or a tab is being dragged the bar sets
`data-titlebar-drag='false'` and is no drag region at all, so the whole bar can take the drop
and the OS never reads the release as a title-bar drag.

**A pane dropped on the bar:** a pane dragged by its header (§4.3) can be released on the bar
(`packages/client/src/chrome/tab-drop.ts`, `grid/PaneGrid.tsx`); while it is over the bar the
grid draws no drop zone of its own.

- On a tab: the pane moves into that tab, to the right of its focused pane, and the tab is
  shown. The target tab is drawn with an accent @ 0.14 fill and a dashed accent outline.
- Within 8pt of a tab's side edge (`TAB_EDGE_SLOT_PX`): the pane gets a new tab at that
  position, marked by the accent bar.
- On the "Drop here for a new tab" slot, a dashed box that takes the bar's empty space while a
  pane is in flight: the pane gets a new tab at the end.

A pane alone in its tab, dropped between tabs, moves its tab there instead.

**Spring-loading:** a pane held over a tab that is not on screen for 600ms (`TAB_SPRING_MS`,
`chrome/tab-drop.ts`) opens that tab, and the drag goes on in its grid. The tab fills with an
accent @ 0.22 wash from the left over the hold (a static wash under reduced motion), and moving
off it starts over. Released beside a pane of the opened tab, the pane goes in at that drop zone
(`pane-move-to-tab` with `target_pane_id` and `zone`); released anywhere else over the grid, it
goes into that tab beside its focused pane; released on the bar, the bar's rules above apply.
Escape, a release outside the grid and the bar, a release on the button of the tab the drag
started in, or the window losing the pointer (`chrome/gesture-reset.ts`) show the tab the drag
started in again and move nothing. Neither the tab on screen, the gaps between tabs nor the
new-tab slot springs. Escape cancels any pane drag, sprung or not.

**Fullscreen:** a fullscreen window has no traffic lights, so the page keeps no gutter for them
and the leading controls start 12pt from the edge, tabs or not. The shell adds `&fullscreen=1`
when it loads the page into a window that is already fullscreen, and relays
`window-fullscreen-on` / `window-fullscreen-off` whenever the window enters or leaves
fullscreen, and again when its status socket reconnects (`packages/shell/src/titlebar.ts`,
`packages/shell/src/main.ts`).

**Elsewhere:** the sidebar row counts a workspace's tabs (§5.3); the pane header and its menu
offer Move to New Tab (§4.2); the keyboard has ⌥⌘T, ⌥⌘W, ⌥⌘[ / ⌥⌘], ⇧⌥⌘T and ⌥⌘1…⌥⌘9
(config-keybindings.md §4 "Tabs"), the File and View menus carry all of them but ⌥⌘1…⌥⌘9,
and the command palette offers New Tab, New Agent Tab, New Web Tab, Close Tab, Duplicate Tab and
Move Pane to New Tab (§7). The phone shell shows the same tabs in the session's switcher sheet
(`packages/client/src/phone/switcher/PhoneSwitcherSheet.tsx`): the tab on screen first, then each
other tab as a heading with its pane count and its panes under it; a tap on a heading shows that
tab, a pane in another tab selects the tab first, and a long press or the heading's ⋯ opens the
tab's actions (rename, duplicate, move, close), on a remote daemon's workspace through that
daemon (docs/phone-ui.md).

---

## 4. Pane grid

Renders the active workspace's tab on screen (§3.3): its `PaneLayout` tree as
absolutely-positioned pane views plus divider handles, computed mathematically from the tree (`paneFrames` / `splitDividers` in
`packages/core/src/layout/frames.ts`). Pane view identity is stable across layout changes, 
panes are only moved/resized, never re-created (critical for keeping terminal state alive:
the DOM nodes stay stable across layout mutations, `packages/client/src/grid/PaneGrid.tsx`).
The grid is handed only that tab's panes (`onScreenPanes`, `chrome/workspace-tabs.ts`), although
the workspace holds every tab's: a background tab's panes are unmounted, exactly as another
workspace's are, and come back with their tab.

- Divider thickness: **2pt**.
- Empty layout state: centered terminal glyph (36pt faint), "No panes", and a
  "New Pane" button; pressing **Return** (no modifiers) activates it. Background fills
  with `theme.windowBackground`.

### 4.1 Pane composition

Each pane = vertical stack of **header** + **body**, clamped and clipped to its computed
frame, with these overlays:

- **Focus ring**: when the pane is the workspace's `focusedPaneID`, a 2pt inner border in
  `theme.paneFocus` around the whole pane (header + body). The ring marks the pane keys go to,
  so it is drawn **dimmed** (reduced alpha, same colour) while the keyboard is momentarily
  elsewhere: a chrome text field holds the caret (a rename, the command palette, the pane
  search bar, a Settings field), or the window is not the key window. `focusedPaneID` does not
  change in either case - the pane is still where typing resumes - and the terminal cursor goes
  hollow on exactly the same two terms (ghostty's `isKeyWindow` / `isFirstResponder`).
- **Search overlay** (top-trailing, see §4.5) when this pane is the searching pane.
- **Resize dimensions overlay** (centered, see §4.4) while `isResizing`.
- **Drag translucency**: the pane being header-dragged renders at 50% opacity.
- Background behind non-shell bodies: ghostty background color/opacity (see §2).

Default body by pane type:

- `shell`: the terminal surface (ghostty-web).
- `markdown`: preview (rendered HTML in a sandboxed content frame,
  `packages/client/src/content/ContentFrame.tsx`) or, in edit mode, either the built-in
  plain-text editor or an embedded terminal running the user's `$EDITOR`.
- `scratchpad` — plain-text editor bound to `pane.scratchpadContent`.
- `diff` — rendered `git diff` HTML; takes a `refreshToken` (uint bumped by the header
  refresh button; view-local per grid, not persisted).
- `csv`: a virtualised table grid over the daemon's row index (`CsvPane`/`CsvGrid` in
  `packages/client/src/content/csv/`), or, in raw-text mode (⌘E, files up to 2 MiB), the
  built-in plain-text editor; see [csv-pane.md](csv-pane.md) §6.
- `web` — the embedded browser pane (own subsystem; the grid supplies tabs/activeTab/
  private flag/favourites and ~20 callbacks; see the web-pane spec).
- `plugin` — an isolated plugin view with persisted plugin/view identity and versioned JSON
  state; an unavailable plugin displays recovery controls while retaining that descriptor.

Document, terminal and browser feature hosts can select compatible plugin renderers for
their native bodies. Their pane types and native buffers, PTYs or browser pages remain owned
by Kelpi. The bundled components listed above remain the default and fallback renderers.

Clicking anywhere in any pane body (including web views and editors) emits a
pane-focused event that drives `focusPane` — every pane type participates in the same
focus flow. When a focused shell pane's surface is (re)shown it grabs keyboard focus,
EXCEPT while a sidebar inline rename/filter text field is active (a
`sidebarTextEditingActive` flag suppresses focus stealing so re-renders can't yank the
caret out of the field). That refusal is not the end of the claim: the pane stays armed and
takes the caret the moment the field lets go (issue #35, `armCaretClaim` in
`packages/client/src/app/pane-focus.ts`), so a pane focused without a click - ⌘] / ⌘[, a
sidebar row, `kelpi pane focus`, an agent - never sits there wearing the ring with the
keystrokes going into a field the user has finished with.

### 4.2 Pane header

A slim bar (≈20pt content height; 8pt horizontal, 2pt vertical padding) at the top of
every pane. Background `theme.headerBackground`, 1px bottom divider. Focus is shown by
the pane ring, not the header.

Left-to-right contents:

1. **Type glyph / status dot** (10pt slot):
   - shell → a 10pt circle colored by status: `running` → `statusRunning`,
     `waitingForInput` → `statusWaiting`, `idle` → `textTertiary` (halved opacity when
     the pane isn't focused). Color transitions animate ~0.3s.
   - markdown/plugin → document icon; scratchpad → note icon; diff → `±` icon; csv → table
     icon; web → globe icon; all secondary-colored.
2. **Label chip** (if `pane.label` set and type ≠ markdown): small tag icon + label text
   (10pt monospace), accent-colored text on accent @ 0.12 rounded fill.
3. **Path/title text** (11pt monospace, middle-truncated; `textPrimary` when focused,
   else `textSecondary`). Display string:
   - scratchpad → `"Scratchpad"`
   - markdown, csv → file basename
   - diff → `"diff: <basename of filePath, or of workingDirectory if no filePath>"`
   - shell/web → `pane.title ?? pane.workingDirectory`, home-abbreviated (`~/…`)
   - plugin → `pane.label ?? pane.title ?? "Plugin view"`
4. **ZOOM badge** (only when the workspace is zoomed AND its tab on screen has >1 pane): orange badge
   (expand icon + "ZOOM", 10pt mono, orange @ 0.12 fill); clicking it un-zooms.
   Tooltip "Toggle zoom".
5. **SYNC badges** (synchronise-input, workspace-level flag):
   - sync active AND pane not excluded → orange badge (the same `orange` token as the ZOOM
     badge, deliberately distinct from the agent badge's `activeAgent` amber so a synced pane
     never reads as a pane with a running agent; `packages/client/src/grid/tokens.ts:41-57`,
     `PaneHeader.tsx:901-925`; broadcast icon + "SYNC"); tooltip "Synchronise input is on -
     keystrokes mirror to peer panes". Shown even in a single-pane workspace (deliberate "you
     left it on" cue).
   - sync active AND pane excluded → dimmed gray badge (dashed-rect icon + "SYNC OFF",
     9pt); tooltip "Excluded from the workspace sync group".
6. `Spacer` — everything after is right-aligned.
7. **Agent badge** (shell panes with `agentSessionID != nil` only):
   - `running` → amber (`theme.activeAgent`) badge: `"<agentKind ?? "claude">"`, then
     `" · <elapsed>"` if `agentStartedAt` is known (live 1s ticker, e.g. `claude · 4m 9s`),
     then `" · N running"` if `backgroundTaskCount > 0`.
   - `waitingForInput` → blue-ish (`statusWaiting`) badge `"awaiting input"`.
   - `idle` → nothing.
8. **Git branch badge** (if `pane.gitBranch`): branch icon + name, 10pt mono, secondary
   on gray @ 0.1.
9. **Per-type buttons** (each 20×20 hit target, 10pt secondary icon at 60% opacity):
   - markdown (view mode only): **copy** button (doc-on-doc icon, tooltip "Copy whole
     file") → opens a two-item popup menu at the cursor: "Copy as Markdown" / "Copy as
     Rich Text".
   - markdown: **edit toggle** — pencil icon when previewing (tooltip "Edit (⌘E)"),
     eye icon when editing (tooltip "Preview (⌘E)").
   - diff: **refresh** (circular-arrow icon, tooltip "Refresh diff") → bumps the pane's
     refresh token, re-running `git diff`.
   - csv: **edit toggle** relabelled "Raw text (⌘E)" / "Table (⌘E)" (disabled over the 2 MiB
     raw limit, tooltip says why) and a **header-row toggle** (csv-pane.md §6.8).
   - any pane, only while its tab holds other panes: **move to new tab** (tooltip "Move to new
     tab (⇧⌥⌘T)", `pane-chrome/model.ts`) → takes the pane out into a tab of its own, just after
     this one, and shows it (§3.3). Drawn last of these, just before Split right.
10. **Split right** (2×1 rect icon, tooltip "Split right (⌘D)").
11. **Split down** (1×2 rect icon, tooltip "Split down (⌘⇧D)").
12. **New web pane** (globe icon, tooltip "New web pane (⇧-click splits down)") — click
    opens a fresh web pane split to the right of this pane; shift-click splits below.
13. **Close** (× icon, tooltip "Close pane (⌘W)").

**Narrow headers** (`packages/client/src/grid/PaneHeader.tsx:96-201`, `:756-778`,
`:1029-1055`): the title carries the largest flex-shrink so it truncates first, in the middle,
keeping the last path segment (at most 24 characters) intact; shrinkable badges keep a 2.5ch
text floor. Below that, `badgeFit` computes the width left after the fixed chrome and drops
badges in order: git branch first (the footer and inspector both show it), then the agent
badge (the status dot already carries it), then the label chip. Below that again,
`headerOverflowCount` folds trailing buttons from the ✕ inward (globe, split-down,
split-right, then move to new tab and the per-type buttons; never the ✕, and never just one, because a lone fold
saves nothing) into a `•••` overflow menu whose rows carry the same labels and chords.
Widening the pane un-folds the row and closes an open overflow menu.

Header gestures:

- Single click → focus the pane.
- Double click → toggle zoom (maximise this pane over the grid; state is
  `zoomedPaneID` on the workspace).
- Drag (≥8pt) → pane move drag (§4.3).
- Right-click → context menu (below).

**Header context menu** (all panes unless noted):

```
Rename…                       (turns the header's title into an inline field pre-filled
                               with the label; Enter/blur commit the trimmed value, empty
                               clears the label, Esc cancels; no sheet;
                               packages/client/src/grid/PaneHeader.tsx:620-648, :855-867)
Close Pane                    (destructive)
──────────
Split Right
Split Down
New Web Pane
──────────                    (shell panes only)
Status ▸  Idle / Running / Awaiting Input   (current gets a checkmark;
                                             manual status override)
──────────                    (web panes only; packages/client/src/App.tsx:3420-3432)
Element Pickup                (arms the web pane's element picker)
Toggle Developer Tools        (disabled outside the Electron shell)
──────────
Move to New Tab               (disabled while the pane is alone in its tab; §3.3)
Move to Workspace ▸  <workspace names>       (only when other workspaces exist;
                                             fire-and-forget move)
──────────                    (only while workspace sync is active)
Include in Sync | Exclude from Sync          (toggles this pane's membership)
──────────
Open in Finder                (Electron shell only; markdown/csv/diff w/ filePath → reveal
                               file; otherwise open workingDirectory)
Copy Working Directory        (puts cwd on the clipboard)
```

**Menu-stability requirement:** agent activity mutates pane fields (status, title,
elapsed timer) every second. Those ticks must never rebuild the header's context menu and
dismiss an open submenu, so the menu is a portal whose open state lives outside the header
(`packages/client/src/chrome/ContextMenu.tsx`, `packages/client/src/grid/PaneHeader.tsx:9`):
an open context menu survives high-frequency re-renders of the row/header beneath it.

**Menu-over-a-web-page requirement:** this menu opens from a pane header, and on a web pane
it lands over the page area. The page is a native `WebContentsView` the shell composites
**above** the client's document, so a menu over it is invisible until the view is parked,
and parking it left the pane empty for as long as the menu was up (issue #12). The
requirement, therefore: **the page's content must stay visible while a menu is over it.**
Kelpi meets it with a **POSTER**: it photographs the
page before it parks. The client holds the view on screen, asks the host for one frame
(the `poster` verb, `daemon/src/webpane/HOST_PROTOCOL.md` §3.6), paints it in the hole and
only then hands the view back, so the menu draws over a still frame of the page it was
covering. Every failure (no host, no on-screen view, a frame too large to send, no answer
inside the client's deadline) falls back to the empty hole rather than to a delayed menu,
and **falls back silently** — no error surfaces for a poster nobody asked for.

Two properties are what make the swap invisible, and both were learned by shipping without
them (the owner's follow-up: "it no longer disappears, but it flickers and jumps"):

- **The picture is on screen before the view leaves.** Parking is a socket message the
  shell acts on within a millisecond; an `<img>` committed in the same tick cannot appear
  before the next composited frame, so the pane showed its own background for one to two
  frames. The client holds the view until a decode plus a double `requestAnimationFrame`
  says the frame is painted.
- **The picture stands exactly where the view stood.** The shell rounds and clamps every
  edge when it places the view, and a replaced element sizes itself from its intrinsic
  aspect, so a poster laid out on the pane's own CSS box was 0.76% too large on a 2×
  display: the page grew when the menu opened and snapped back when it closed. The frame
  now carries the box it is a picture of (HOST_PROTOCOL §3.6) and is laid out on that.

- **The page is not re-laid-out for a menu.** A parked view used to go back to the
  off-screen holder, which re-pins its viewport to the automation default (1280x800 @1x):
  the page reflowed on the way out and again on the way back, and the frames between the
  view returning and the page repainting showed that layout clipped into the pane. A menu
  is over in a second and the pane has not moved, so the view is now hidden where it
  stands and the page never learns anything happened.
- **The frame is copied from the compositor, not asked of the page.** A capture served by
  the page's own main thread cannot answer while the page is busy, which is most real
  pages at the moment you right-click, and the pane then parked with nothing at all.

All four are measured frame by frame by `scripts/ui-audit/poster-swap-flicker.mjs` (which
also runs against the packaged app), because neither a jsdom test nor a settled screenshot
can see a swap that is only wrong for two frames, and nothing that samples the CLIENT can
see the guest page's own layout at all.

**Toast-over-a-web-page requirement:** a poster is right for a menu the user opened, and
wrong for a toast nobody asked for. A toast must not take the page away: the page under it
stays live, scrolls, and keeps the keyboard. In the Electron shell the toast stack is drawn
by the shell's **corner layer**, a see-through `WebContentsView` placed over the stack's box
above every page view (`shell/src/corner-layer.ts`, `client/src/chrome/corner-layer.ts`).
The client still lays the stack out, since it is the measurement, but neither paints it nor
registers its box, so nothing parks. A click on the layer does what a click on the card
does, and the layer hands the keyboard straight back to whoever held it. Wherever the layer
is not drawing (a browser, a phone, an older shell, a layer that failed) the stack is drawn
in the page and parks the panes it covers, poster and all, as before. Plugin notifications
share the corner but are still drawn in the page, so they still park, and the toast layer
draws above them where the two overlap. `scripts/scenarios/web-pane-live-under-toast.mjs`
covers the owner's path.

### 4.3 Moving panes by drag (header drag)

- Dragging a header ≥8pt starts a pane move. The source pane dims to 50%.
- On every drag tick, hit-test the cursor against all other panes' frames. If over a
  target pane, compute the **drop zone** = nearest edge by normalized center distance:
  `nx = (x - midX)/(w/2)`, `ny = (y - midY)/(h/2)`; `|nx| > |ny|` → left/right else
  top/bottom.
- Drop-zone preview: the corresponding half of the target pane is overlaid with
  accent @ 0.2 fill + accent @ 0.5 2px border, 4pt corner radius (left zone = left half,
  top zone = top half, etc.). Not hit-testable.
- On release over a valid zone → `movePane(paneID, targetPaneID, zone)`: the reducer
  re-parents the dragged pane adjacent to the target (zone → before/after in a
  horizontal/vertical split). Release over nothing → no-op.
- Over the title bar's tabs the bar is the target instead, and the grid shows no zone: a
  release there moves the pane into a tab or out into a new one (§3.3).

### 4.4 Divider drag & resize overlay

Dividers are 2pt bars in `theme.divider`, overlaid with secondary-text @ 0.2 normally and
system accent @ 0.5 while dragging; the hit area extends ±6pt beyond the visual bar
(`DIVIDER_HIT_INSET` in `packages/core/src/layout/types.ts:61`, a 14pt band; where two
bands overlap at a T-junction the press is re-resolved geometrically and goes to the divider
whose bar is nearest, `packages/client/src/grid/divider.ts:152-184`,
`PaneGrid.tsx:453-491`); hover shows the appropriate resize cursor.

Drag semantics: each divider carries `{splitPath, available, firstSize}` where
`available = containerExtent - dividerThickness`. During drag,
`newRatio = (firstSize + dragDelta) / available` → `updateSplitRatio(splitPath, ratio)`.
The layout engine clamps ratios to **[0.1, 0.9]** and resets any active predefined-layout
index (a manual resize breaks the "even-horizontal etc." association). The drag preview is
per-frame, but ratio commits to the daemon are coalesced to one per 50ms with the last
position flushed on release (`RATIO_COMMIT_INTERVAL_MS`, `packages/client/src/grid/PaneGrid.tsx:85`).

**Resize dimensions overlay:** while any divider is being dragged, OR while the grid
container itself is resizing (window/sidebar/inspector changes), every pane shows a
centered floating chip: 13pt medium monospace text on `headerBackground`, rounded 6,
drop shadow, non-interactive. Text is `"<cols> x <rows>"` computed from the terminal's
cell size for shell panes, falling back to `"<widthPx> x <heightPx>"` for panes without a
cell size. The overlay hides **750ms** after the last resize event (divider release or
last grid-size change).

### 4.5 Search overlay

Floating bar pinned to the pane's top-right corner (4pt top / 8pt trailing padding),
shown when the workspace's `searchingPaneID` equals this pane (opened by the terminal
search keybinding; also used by markdown/web find). Chrome: `headerBackground`, rounded
8, shadow.

Contents:

- Text field, placeholder "Search", 160pt wide, 12pt monospace, auto-focused on appear.
  Every keystroke fires `searchNeedleChanged(needle)` live.
- Match-count label inside the field's trailing edge: `"<selected+1>/<total>"` when a
  selection index exists, `"-/<total>"` when only a total is known; hidden while the
  field is empty.
- **Enter** → navigate next; **Shift+Enter** → navigate previous.
- Two chevron buttons: chevron-up = next, chevron-down = previous (matches terminal
  search moving "up" through scrollback for next). Disabled/dimmed while the field is
  empty.
- × button → `searchClose` (also bound to the `close_search` keybinding, Esc by default).
- A second ⌘F / Ctrl-F while the field has focus also closes the bar. It is the one
  hard-coded chord in the client, because the key dispatcher stands down inside text fields
  and the field is where focus is (`packages/client/src/grid/PaneSearchOverlay.tsx:207-217`).
- The bar's maximum width is the pane width minus twice its inset, and the field yields
  inside it, so a wide match counter cannot push the field's leading edge off the pane
  (`PaneSearchOverlay.tsx:166-188`).

State (`searchNeedle`, `searchTotal`, `searchSelected`) lives on the workspace; results
stream in from the active pane's search engine (terminal, markdown find, or web find —
the web pane drops results from non-active tabs).

### 4.6 Focus & focus-follows-mouse

- `focusPane` updates `focusedPaneID`; the ring moves; the surface grabs keyboard focus.
- **Focus-follows-mouse** (config `focus-follows-mouse`, plus
  `focus-follows-mouse-delay` in ms): hovering over an unfocused pane focuses it —
  immediately at delay 0, else after the delay; moving away before the delay elapses
  cancels. Implemented per pane-hover with a cancelable timer.
- Focusing a pane (or activating the app) schedules a **600ms** timer that clears the
  focused pane's status back to idle (`clearPaneStatus`) — i.e. an "awaiting input"
  badge auto-clears shortly after the user attends to that pane. The timer is
  re-scheduled (canceling the old one) on each focus/activation, and only runs when the
  pane's status ≠ idle.
- The 600ms timer only runs while the window is active. The shell reports focus/blur to the
  daemon as a window-scoped `shell-activation` message (`packages/shell/src/main.ts:556-570`,
  `packages/shell/src/status.ts:361-381`), and the grid's `dwellEnabled` gate tears the
  pending clear down on blur, so a `stop` that lands while nobody is looking keeps its
  "awaiting input" badge; the next focus re-arms a fresh 600ms
  (`packages/client/src/grid/PaneGrid.tsx:131-138`, `:553-562`; `FocusRing.tsx:64-74`).
- App activation additionally clears the dock badge and re-syncs external indicators.

---

## 5. Sidebar (workspace list)

Vertical structure: **filter field** (always on top) → either the main list or the
filtered list → footer. Background `theme.sidebarBackground`.

### 5.1 Filter field

A rounded pill (textPrimary @ 0.05 fill, @ 0.08 border, radius 10) with a magnifier icon
and a plain text field, placeholder **"Filter workspaces or labels"**. Behavior:

- Matching: case-insensitive substring against workspace **name OR any label**;
  whitespace-trimmed needle. Empty needle → normal list.
- Result order: sidebar walk order, but **descends into collapsed groups too** (filtering
  is find-anything).
- **Enter** → activate the first match, clear selection, clear the filter, blur.
- **Esc** → clear the filter and blur (next keystroke goes to the active pane).
- A trailing ×-circle button (visible while non-empty) clears + blurs.
- Filter text is view-local: not persisted, not in app state; keyboard workspace
  shortcuts keep addressing the full set.

**Filtered list**: flat rows (no groups, no drag & drop, no ⌘N badges — the badge index
would be wrong). Each row is the normal workspace row (inset 0) plus, when the workspace
is in a group, a tiny `"in <GroupName>"` caption underneath. Click → activate + clear
filter (find-then-go). Cmd-click AND Shift-click both simply toggle selection here
(range-select is unsupported while filtered because the range basis skips collapsed
groups). Right-click → the same workspace context menu. Empty state: "No matches" /
"Try a different filter or clear the field."

### 5.2 List model

Sidebar order is `topLevelOrder: SidebarID[]` where

```ts
type SidebarID = { workspace: UUID } | { group: UUID };
```

Groups hold `childOrder: UUID[]` and `isCollapsed: boolean`. The rendered list flattens
this into entries:

```ts
type RenderedEntry =
  | { kind: "workspaceRow"; workspaceID: UUID; depth: 0 | 1 }
  | { kind: "groupHeader"; groupID: UUID }
  | { kind: "groupEmpty"; groupID: UUID };   // expanded empty group placeholder
```

A collapsed group emits only its header. `visibleWorkspaceOrder` = the workspaces in
rendered order, **skipping collapsed groups' children** — this drives ⌘1…⌘9 badges,
next/previous workspace cycling, and shift-range selection.

Rows animate reorders with a spring (~0.35s response, 0.8 damping), keyed on the full
flattened layout (top-level order + every group's child order) so cross-container moves
animate too.

The list scrolls with a thin overlay scrollbar. Content has 4pt vertical padding and an
8pt trailing gutter so the ⌘N badges clear the scrollbar. Below the last row, a flexible
spacer absorbs clicks (committing any in-progress inline rename) and offers a
right-click menu: "New Workspace" / "New Group".

### 5.3 Workspace row

Layout: `[avatar 22×22] [name + label chips] …spacer… [⌘N badge]`, 6pt vertical / 8pt
horizontal padding, plus a 2pt outer vertical gap. Nested rows (depth 1) are inset 24pt
from the left (applied outside the background so the selection ring indents too).

- **Avatar**: rounded square (radius 5), fill = workspace color at
  `avatarFill × intensity`, 1px border at `avatarStroke × intensity`. Content by icon:
  - none → first grapheme of the name, uppercased (11pt bold rounded, workspace color);
    empty name → `"?"`.
  - `emoji` icon → the emoji (12pt, native colors).
  - `systemName` icon → the SF-symbol glyph tinted the workspace color.
  - **Status dot** overlaid on the avatar's top-right corner (offset +3,−3): 9pt pulsing
    circle with a 1.5px ring in the sidebar background color. Waiting (any pane
    `waitingForInput`) wins over running; nothing when neither. Pulse = opacity 1 ↔ 0.35,
    1s ease-in-out, auto-reversing forever.
- **Name**: 13pt semibold always (weight never changes with active state so long names
  don't rewrap); `textPrimary` when active, `textSecondary` otherwise; 1 line.
- **Label chips** under the name: at most **3** inline chips, reduced to 2, 1 or 0 when the
  row is too narrow to show them near-whole (a chip is dropped rather than clipped below
  ~80% of its own width; `fitLabelChips`, `packages/client/src/chrome/Sidebar.tsx:633-680`),
  with everything dropped folded into a `"+N"` overflow indicator.
  Chip = capsule, 9pt medium text, 5×1 padding; preset-styled labels use the preset's
  solid background + contrast-computed (or explicit) text color, unstyled labels use a
  neutral gray fill with secondary text.
- **⌘N badge**: `"⌘<index+1>"` (10pt monospace, tertiary) shown only when the row's
  index in `visibleWorkspaceOrder` is 0–8. A negative index (filtered list) suppresses it.
- **Muted icon** (Kelpi addition, agent-lifecycle.md §7.6): a bell-slash glyph (11pt,
  tertiary) just before the ⌘N badge, shown exactly while the workspace is muted, with the
  tooltip and accessible name "Notifications muted" (`data-testid="workspace-muted-<id>"`).
  The avatar's status dot is unaffected, so a muted workspace still shows that its agents
  are waiting. Remote rows show it too, from the remote daemon's mirror.
- **Pull request glyph** (Kelpi addition, workspace-feature.md §11): one 11pt mark before
  the muted bell, shown while the workspace has any PRs, in the aggregate state (open >
  draft > merged > closed): open green, draft tertiary, merged purple, closed red (the
  workspace palette's green, purple and red for the bucket). Each state has its own drawing
  (`pull-request`, `-draft`, `-merged`, `-closed`), so the state never rests on colour alone.
  A 10pt monospace count follows the mark when there is more than one PR. Tooltip and
  accessible name: "Pull request #412 open", or "3 pull requests: 1 open, 2 merged"
  (`data-testid="workspace-pr-<id>"`, `data-pr-state`). Not clickable: a click on it selects
  the row like anywhere else. It is a `shrink-0` sibling on the row's one line, never a
  second line, so the row height is unchanged. Remote rows show their own daemon's answer.
  `packages/client/src/chrome/PullRequestGlyph.tsx`.
- **Tab count** (Kelpi addition, workspace-feature.md §12): once the workspace has two or more
  tabs, a stack glyph and the count (10pt monospace, tertiary) between the muted bell and the
  ⌘N badge, tooltip "N tabs" (`data-testid="workspace-tab-count-<id>"`,
  `packages/client/src/chrome/Sidebar.tsx`). With one tab, nothing.
- **Backgrounds** (rounded 7):
  - selected (multi-select): `selectionFill` fill + `selectionStroke` @ 0.7 1px outline.
  - active: `selectionFill` @ 0.7 fill + `selectionStroke` 1.5px outline (drawn on top
    of the selected style when both apply).

Row interactions:

- Click → clear selection, activate workspace. (Clicking also commits any in-progress
  group rename first, via blur.)
- Cmd-click → toggle this row in `selectedWorkspaceIDs` (multi-select).
- Shift-click → range select from the anchor over `visibleWorkspaceOrder`.
- Double-click (no modifier) → inline rename (§5.4's rules), the same as the context menu's
  "Rename…". Kelpi addition, main list only (a filtered result row has none). Only a row that
  was already active when the gesture's first press went down: on any other row the first
  click switches workspace and the double-click does nothing more, because the incoming
  terminals take the caret as their engines open and would blur the new field; a second
  double-click, on the now-active row, renames it. The second click does not activate the
  workspace again. A double-click with a modifier is two multi-select clicks, one on a control
  inside the row (the nested-workspaces chevron) is two presses of that control, and one that
  begins while the row is being renamed only commits the rename.
- Right-click → context menu (§5.6).
- Drag (≥5pt) → reorder / regroup (§5.5).
- A title-bar tab dragged onto the row and released → the tab moves to this workspace (§3.3).

### 5.4 Group header row

A full-width pill "band" (rounded 8): fill = group color (or neutral tertiary when
colorless) at `groupBandOpacity × intensity` (or the user's `groupFill` override), plus an
optional border (`groupStroke`). Same height as a workspace row.

Contents: `[icon 22×22] [name 13pt bold] [repo indicator] …spacer… [+ on hover] [chevron]`.

- **Repo indicator** (Kelpi addition, app-state-core.md §5.5): only for a group with a
  default repository the registry lists, a small branch glyph and the repo's name at 10pt in
  the tertiary colour, centred on the name's line. The group's "create a worktree from latest
  main" switch draws nothing of its own; the tooltip is the repo's full path, plus "New
  workspaces create a worktree from latest main" when the switch is on. The name keeps
  priority: the indicator gives up its width first (down to its glyph) before the name
  ellipsizes. A group without a repo renders exactly the header it always did, so height and
  layout never change. Remote daemons' groups show it from that daemon's own registry.

- Icon: default = folder glyph tinted group color (`folder.fill` when colored, outlined
  `folder` when not); custom SF symbol (tinted; "folder" auto-upgrades to filled when
  colored); or emoji (native palette). Same pulsing status dot on the icon corner,
  aggregated over the group's children (waiting > running).
- Chevron: right when collapsed, down when expanded.
- **Hover "+"** (Kelpi addition): while the pointer is over the band (and it is not being
  renamed), a `+` in the chevron's ink and 21×21 hit box sits to its left. Under the pointer
  the glyph takes the ••• toggle's hover ink (primary); no box is drawn. Clicking it does exactly
  what the context menu's "New Workspace" does: opens the New Workspace sheet scoped to the
  group (§10.1, so the group's repository/worktree defaults apply); it does not toggle
  collapse. Remote daemons' group headers have no create sheet and show no `+`.
- Click header → toggle collapse. Right-click → group context menu (§5.7).
- **Inline rename**: initiated from the context menu (a workspace row also by double-click,
  §5.3). The name becomes a text field (auto-focused; focus assignment is deferred a tick so
  it reliably lands). Enter with a non-empty trimmed value commits; Esc cancels; blur commits
  silently (unless empty/unchanged → cancel), matching Finder folders. "Unchanged" is against
  the name the field opened with, so a name that changes under an open field (an echo, an
  agent) is never written back over by the untouched field. While renaming, the drag gesture
  is detached (so text selection works) and clicking elsewhere in the sidebar commits
  via blur. Typing an emoji at the start of the name makes it the workspace's icon and
  drops it from the name, as in Figma: `🔥 auth refactor` commits as `auth refactor`
  with a 🔥 icon (the daemon does the lifting, socket-handlers.md §6.8).
- **Expanded group visuals**: children indent 24pt and a 1.5pt vertical guide line runs
  down the left (at 18pt inset, aligned under the folder icon) in the group color (or
  divider color when colorless), spanning all child rows and the empty placeholder.
- **Empty expanded group**: a placeholder row "No workspaces" (12pt tertiary); the whole
  row is right-clickable with the group context menu.

### 5.5 Sidebar drag & drop

This is the most intricate interaction in the shell. Two drag modes share cursor-offset
state: workspace drags and group drags.

**Geometry model.** Every row reports its measured height keyed by `SidebarID`. Drop
resolution walks `topLevelOrder` top-to-bottom (descending into effectively-expanded
groups) accumulating y from the 4pt content padding, producing **zones**:

```ts
type DropZoneKind =
  | { kind: "topLevelWorkspace"; id: UUID; postRemoveTopIndex: number }
  | { kind: "groupHeader"; groupID: UUID; postRemoveTopIndex: number }
  | { kind: "groupChild"; groupID: UUID; childID: UUID; postRemoveChildIndex: number }
  | { kind: "groupEmpty"; groupID: UUID }
  // §2.9, built only while the drag may nest into a row (`nestInto` rides on the
  // topLevelWorkspace and groupChild kinds above):
  | { kind: "nestedChild"; parentID: UUID; childID: UUID; postRemoveChildIndex: number;
      after?: DropTarget }   // `after` only on the parent's last nested row
  | { kind: "fixed"; target: DropTarget };   // a nested row under a non-nestable drag
interface DropZone { kind: DropZoneKind; yTop: number; yBottom: number }
```

Dragged rows are omitted from zones but still advance the y cursor (their slots remain in
the layout flow). Indices are **post-remove** — the position after the source is detached
— so they feed the move reducers directly.

Cursor-Y → target resolution:

```ts
type DropTarget =
  | { kind: "topLevel"; index: number }
  | { kind: "intoGroup"; groupID: UUID; index: number }
  | { kind: "ontoGroupHeader"; groupID: UUID }   // append
  | { kind: "intoParent"; parentID: UUID; index: number }   // app-state-core.md §2.9
  | { kind: "ontoWorkspace"; parentID: UUID };   // nest at the end (§2.9)
```

- top-level workspace zone: top half → before (`index`), bottom half → after (`index+1`).
- nestable drag (none of the dragged workspaces has children of its own; app-state-core.md
  §2.9): a top-level workspace zone and a group child zone split into thirds instead. Top
  third → before it, middle third → `ontoWorkspace` (nest under it), bottom third → after it,
  or its first nested slot (`intoParent`, index 0) when its children are expanded. A slot
  outside a group is therefore the top or bottom third of a row, never its middle.
  While the pointer would auto-scroll the list (see Auto-scroll below), the middle third resolves
  to the nearer slot instead of `ontoWorkspace`: its upper half → the before slot, its lower half
  → whatever the bottom third gives. A drag that does not scroll is unaffected.
- nested row zone, nestable drag: halves → `intoParent` before or after that row; the
  parent's last nested row splits in thirds instead, its bottom third meaning after the
  parent's whole block in the parent's own container. Non-nestable drag: the whole row is
  `kind: 'fixed'`, meaning after the parent's block as a whole.
- group header zone: top half → top-level before the group; bottom half →
  `ontoGroupHeader` (append into it). While the pointer would auto-scroll the list, the bottom
  half resolves to a slot instead: the group's first slot (`intoGroup`, index 0, right under the
  header) when it is expanded, the top-level slot after the group when it is collapsed (#416).
- group child zone: top/bottom half → before/after that child.
- empty-group placeholder zone: → into that group at index 0.
- cursor below every zone: → top level, after the last top-level entry.
- cursor outside all zones otherwise → no target.

**Workspace drag mechanics:**

- Threshold 5pt; the drag doesn't start until all row heights are measured.
- The grabbed row tracks the cursor exactly (offset = cursorY − grabOffset − restingY),
  rendered above siblings, at 80% opacity, scaled 1.03, with a drop shadow. Cursor
  tracking must NOT animate; everything else springs.
- **Live-apply:** every target except `ontoGroupHeader` and `ontoWorkspace` (`topLevel`,
  `intoGroup`, `intoParent`) is applied to state *while dragging*, so sibling rows shift out of the way in real time (the reorder itself is
  the drop indicator). `ontoGroupHeader` is **preview-only** (the cursor transits headers
  constantly): it renders as an accent @ 0.18 tint over the header band, and the grabbed
  row previews a nested indent (depth ≥ 1) while it's the target. `ontoWorkspace` is
  preview-only for the same reason: it tints the target row and the grabbed row previews the
  nested indent, and the order waits for the release. Kelpi never draws an
  insertion line: every between-rows target is live-applied against the client-local shadow
  model, so the gap the reorder opens is the only slot indicator and the header tint is the
  only `ontoGroupHeader` indicator (`packages/client/src/chrome/Sidebar.tsx:903-906`, `:921-937`).
- **Spring-loading:** hovering a *collapsed* group (header or its would-be children) for
  **650ms** transiently expands it for the rest of the drag (persisted `isCollapsed`
  untouched). Leaving the group cancels/collapses. On release the spring-loaded group
  stays visually open through the drop animation, then collapses.
- **Auto-scroll:** when the cursor is within **40pt** of the viewport top/bottom, scroll
  3pt every 15ms (~200pt/s). Because the OS emits no drag events while the pointer is
  stationary, each tick re-derives the content-space cursor position
  (`viewportY + scrollOffset`) and re-runs the whole target/live-apply/spring-load logic.
  While the pointer would auto-scroll (in the 40pt band AND the list can still scroll that way,
  including the move that enters the band) `ontoWorkspace` is never offered: rows sweeping under
  a still pointer would otherwise cycle slot / nest / slot, and a release mid-sweep would nest by
  accident (#412). `ontoGroupHeader` is not offered either: each header passing under the pointer
  would tint for about 85 ms, and a release then would append the workspace to the END of that
  group, which in a long expanded group is far from the pointer (#416). So while the list
  auto-scrolls only slots are offered, and the header's bottom half gives the same pair of answers
  a parent row's lower middle does: the first slot inside when expanded, the slot after when
  collapsed. Once the list hits its end, or the pointer leaves the band, the list is still under
  the pointer and the thirds and the header append apply again. Every slot target, including a
  parent's first-child slot, is unchanged.
  The auto-scroll timer belongs to the gesture, not to one render: a parent re-render mid-hold
  (the 1-second agent-status tick) must not stop it, since a still pointer sends no move to
  restart it (#415).
- **Empty-group placeholder physics:** when a drag live-applies the group's only member
  in/out, the "No workspaces" placeholder stays/reappears under the dragged row so the
  group's total height is constant while the cursor sweeps it (no layout jumps). Walker
  math mirrors this phantom placeholder exactly.
- **Landing animation:** Kelpi plays none. Every release, including a drop onto a
  collapsed group header, seeds one spring settle for the released row
  (`applyDropSettle(settleSeed)`) and commits the move (`commitDrop`), and the row springs
  home while the FLIP pass adds the commit's layout delta on top
  (`packages/client/src/chrome/Sidebar.tsx:2911-2944`). The original's "falls into the
  group" script (row pinned to the header's y, shrinking to 0.2 scale at 15% opacity,
  commit ~400ms later) only ran with its `expandGroupOnWorkspaceDrop` setting off; that
  setting has no client counterpart, and the port drops the script deliberately so the
  default configuration plays a single animation (`Sidebar.tsx:2893-2910`). A drop with
  that setting off is a knowing divergence.
- **Multi-drag:** grabbing a row that belongs to a ≥2 multi-selection drags the whole
  selection: the grabbed row shows a `+N` accent capsule at its trailing edge; the other
  selected rows collapse to zero height (hidden) once the press becomes a drag, never on the
  press itself (a row collapsed before the measure check above reads as unmeasured, and the
  drag would never start). During the drag only
  the grabbed row live-applies (single-row gap keeps the target obvious); on release the
  full selection is consolidated **atomically** via a bulk move
  (`moveWorkspacesToGroup(ids, groupID|null, index)`), computed by re-walking zones with
  the entire selection excluded; if the cursor sits in a vacated slot (walker returns
  nothing), fall back to the grabbed row's current container+index converted to a
  post-bulk-remove index.

**Group drag mechanics:** dragging a group header moves the whole group as a block.
Only top-level positions are valid (groups never nest). The dragged group renders
collapsed for the drag's duration. Resolution uses **spans** — one per top-level entry
covering its full block height (header + children if expanded) — with top-half/bottom-half
→ before/after, and below-everything → end. Targets live-apply via `moveGroup(id, index)`.
Same lift styling and auto-scroll as workspace drags.

### 5.6 Workspace context menu

Single-workspace version (also used in the filtered list):

```
Rename…                          → inline rename in the row (same field behavior as the
                                   group header, §5.4); §10.2's sheet is not used
Color ▸                          → 10 colors (red orange yellow green blue purple pink gray black white)
Profile ▸                        → "default" + config-defined profiles; active one checked;
                                   an assigned-but-deleted profile stays listed so the
                                   check never disappears
Change Icon ▸                    → one flat submenu (submenus are one level deep,
                                   packages/client/src/chrome/ContextMenu.tsx:10-12;
                                   built at Sidebar.tsx:3446-3491):
    Symbol                       (inert caption) over the curated symbols with labels:
                                   Folder, Tray, Archive, Star, Flag, Pin, Bookmark,
                                   Build(hammer), Tests(testtube.2), Terminal,
                                   Package(shippingbox), Docs(book), AI(sparkles);
                                   the current one is checked
    Emoji                        (inert caption) over 📁 📂 ⭐ 🔥 💼 🎯 🧪 🐛 📝 🚀 ☁️ 🎨
    ──────────
    Custom Emoji…                → custom emoji sheet
    Reset to Letter              → clears icon (back to first-letter avatar); disabled
                                   when no icon is set
Labels ▸                         → every preset with a real-color swatch dot
                                   (checkmark drawn inside when applied); click toggles.
                                   Then any applied free-form labels (checkmark, click
                                   removes). Then "Manage Labels…" → Settings ▸ Labels.
Status ▸                         → Idle / Running / Awaiting Input, the pane menu's three
                                   (current one ticked); lights the avatar's status dot
                                   as one more pane would, and a visit clears Awaiting
                                   Input (Kelpi addition, agent-lifecycle.md §5.10).
                                   Primary daemon rows only, and not in the bulk menu
Move to Group ▸                  → "Remove from Group" (when grouped) / each group
                                   (current disabled) / "New Group…" (creates a group
                                   seeded with this workspace, placeholder name,
                                   auto-starts inline rename)
New Nested Workspace…            (rows that are not nested themselves, group members
                                   included; app-state-core.md §2.9)
Nest Under ▸                     (whenever another non-nested workspace exists to take the
                                   row; a nested row shows it with its current parent
                                   ticked and disabled)
Un-nest                          (nested rows only)
──────────
Mute Notifications         [ ]   → a checkbox at the row's trailing edge, ticked while the
                                   workspace is muted; toggles its mute IN PLACE, the menu
                                   staying open with the box showing the new state (Kelpi
                                   addition, agent-lifecycle.md §7.6). A section of its own:
                                   without a mute handler the section and its lower
                                   separator are both absent, never one separator doubled.
                                   Primary daemon rows only: remote rows have no menu here,
                                   and the bulk menu has no mute
──────────
Select All Workspaces            (disabled when everything is selected)
Deselect All                     (only when a selection exists)
──────────
Delete                           (disabled when it's the last workspace; gated by the
                                  workspace-delete confirmation, §12.2)
```

The mute row's checkbox is `MenuItemSpec.control: 'checkbox'`
(`packages/client/src/chrome/ContextMenu.tsx`), an opt-in so every other `checked` row keeps the
leading tick (Profile's list, the label menus' `–` for mixed). It renders as
`role="menuitemcheckbox"` with `aria-checked`. The empty state is an outlined box in the
secondary text colour, legible in both themes and over the row highlight. The checked state is
an accent-filled box with a check in `onAccent` (white, or near-black on a white accent). It is a stop in the keyboard walk like any row.

Selecting a checkbox row (click, Return or Space) toggles it without closing the menu, so the
new state is seen and can be flipped straight back; the keyboard stays on the row. The box is
not a local toggle: the menu's items are re-derived from the live mirror on every render, so it
flips when the daemon's delta lands and always settles to the daemon's state (a command that
fails leaves it where it was). Escape and an outside click close the menu as they close every
menu. Every other row is a command and closes the menu when chosen; Space activates a focused
row like Return, on every row.

Bulk version (row is part of a ≥2 selection):

```
"N workspaces selected"          (inert caption)
Color N Workspaces ▸             → sets color on all
Label N Workspaces ▸             → presets with tri-state swatches: check = on all,
                                   dash = on some, plain = none. Click applies-to-all
                                   unless already on all, then removes-from-all.
                                   Free-form labels found on any selected workspace
                                   listed below a divider with check/minus icons.
                                   "Manage Labels…" at the bottom.
Group N Workspaces…              → New Group sheet (name + optional color), then an
                                   atomic group-create with the selection as children
Move N Workspaces to Group ▸     → Remove from Group / each group (disabled when all
                                   selected rows are already in it); atomic bulk move
──────────
Select All Workspaces / Deselect All
──────────
Delete N Workspaces…             → bulk delete confirmation (§12.3); disabled when the
                                   selection is ALL workspaces
```

The tri-state swatches are real-color circles (11pt) with a contrast-colored check or
dash drawn inside, rendered directly as colored dots in the portal menu
(`packages/client/src/chrome/ContextMenu.tsx`).

### 5.7 Group context menu

```
New Workspace              → New Workspace sheet pre-scoped to this group
──────────
Rename…                    → inline rename in the header row (a leading emoji becomes
                             the group's icon, as for a workspace, §5.4)
Color ▸                    → "None" + the 10 colors
Change Icon ▸              → the same flat submenu as §5.6 (Symbol and Emoji captions,
                             Custom Emoji…), ending in Reset to Folder
Add Repository… | Edit Repository…
                           → the group repository sheet (§10.7; Kelpi addition, below)
Expand | Collapse
──────────
Delete Group…              → group delete confirmation (§12.4)
```

**Add Repository… / Edit Repository…** (app-state-core.md §5.5): a plain item that says what it
will do, **Add Repository…** for a group with no default repository and **Edit Repository…**
for one with a repository. It opens the group repository sheet (§10.7) rather than listing the
registry in a submenu, which did not scale past a handful of repos. The item is absent when
assembly wires no handler.

### 5.8 Selection header & footer

- **Selection header** (pinned above the list whenever `selectedWorkspaceIDs` is
  non-empty): `"N selected"` + "Select All" (hidden when everything is selected) +
  "Clear", on accent @ 0.12.
- **Footer** (pinned at the bottom, opaque sidebar background + top divider):
  `+ New Workspace` (plain button, opens the sheet) · a small chevron-down menu with
  "New Workspace" / "New Group" · right-aligned `⌘N` hint. "New Group" creates a group
  with an auto-unique placeholder name ("New Group", "New Group 2", …) and immediately
  enters inline rename.

### 5.9 Scroll-new-entry-into-view

Creating a workspace/group (UI, palette jump, or CLI) sets a one-shot
`sidebarScrollTarget: SidebarID`. The list consumes it: waits for the new row to be
measured, then scrolls the minimum distance to fully reveal it (honoring the pinned
header/footer insets), animated ~0.22s. A workspace hidden inside a collapsed group
resolves to its group header instead. While the filter is active, the request is dropped.
Command-palette confirms also set this target so a far-away workspace scrolls into view.

---

## 6. Inspector

Inspector is on the right by default and can be placed on the left. It retains its fixed
width **280** and sidebar background, and is only rendered when visible AND
a workspace is active. Header row "Inspector" + ×-circle close button, then a divider,
then a scrollable stack of three sections (12pt padding, dividers between):

**Workspace section** — "Workspace" caption; a 4×16 rounded bar in the workspace color +
the name (click to rename inline; Enter commits, Esc cancels;
`packages/client/src/chrome/Inspector.tsx:382-420`); "N pane(s)" caption; the ten-color
swatch row (the current color outlined); the workspace's applied label chips; a **Profile**
dropdown (built-in `default` first, then config profiles, plus the currently-assigned name
even if it vanished from the config; selecting dispatches `setProfile`, applies to future
pane spawns only); and a **Mute Notifications** checkbox under it
(`data-testid="inspector-muted"`, agent-lifecycle.md §7.6). The header row shows a "reading git…" indicator while a repo-status read
is in flight (`Inspector.tsx:358-362`).

**Repositories section** — "Repositories" caption. Content:

- Graft-orphan banners for any orphaned graft breadcrumbs matching this workspace's
  association paths (graft subsystem).
- "No repositories associated" caption when empty.
- Associations grouped by repo, main checkout first, worktrees indented 12pt beneath:
  - Row = `[git-status dot 8pt: gray unknown / green clean / red dirty]`
    `[icon: drive for main, branch for worktree]`
    `[title: repo name (main) or branch name (worktree)]` with a sub-line of
    `[branch (main rows)]` `[dirty stats: doc icon + file count, "+adds" green,
    "-dels" red, 10pt mono]`; then right-aligned buttons:
    - worktree rows only: the **graft toggle** (graft subsystem).
    - **± diff button** (tooltip "Show diff for this repo") → opens a diff pane for
      that path.
    - **terminal button** (tooltip "Open terminal at this path (Shift: split
      vertical)") → splits a new shell pane at the association path; shift = split
      down instead of right.
  - Row context menu: "Remove" (drops the association), and for worktrees
    "Remove & Delete Worktree" (also deletes the git worktree).
  - When a repo group has worktrees but no main association, a non-interactive repo
    header anchors them.
  - **Pull requests** (workspace-feature.md §11): under each association row that has any,
    one line per PR, indented, in the workspace's order (open first): the state's mark in its
    colour, `#412` (monospace, tertiary) and the title (truncated), the whole line a link
    (`data-testid="inspector-pr-link"`, `target="_blank"`) that the desktop shell opens in
    the system browser. Tooltip: the full title, number and state.
- **Add menu** (borderless "+ Add", always enabled; `packages/client/src/chrome/Inspector.tsx:25-29`,
  `:597-604`): "Add Repository…" → a sheet with a path field (in the Electron shell a
  "Choose…" beside it opens the native folder panel through the daemon's `choose-folder-dialog`
  round trip and FILLS the field, #283; Add stays the user's, because it also submits any
  registry rows picked below) and the multi-select repo picker, with a scan-this-folder row; it is the
  only way to register a repo, so it stays live with an empty registry (there is no Scan
  Directory flow); "New Worktree…" (disabled when no repo is registered) → if the workspace
  (or registry) resolves to exactly one candidate repo, jump straight to the Create Worktree
  sheet, otherwise a single-select repo picker first.
- Add-repository and worktree-creation failures keep their sheet open and show the daemon's
  message inline in red (`SheetError`, `Inspector.tsx:955-960`, `:1163-1183`); there is no
  separate alert.

Inspector icon buttons show a hover background, brighten on hover, and use a pointer
cursor.

**Panes section** — "Panes" caption; one row per pane: terminal icon,
`title ?? label ?? "Shell"`, right-aligned focused-pane indicator (blue arrow-circle) and,
when the workspace has >1 pane, an × close button per row.

---

## 7. Command palette

Toggled by the `command_palette` keybinding (default **⌘P**; also in the app menu).
Overlay covers the content row (not title/status bar) with an almost-invisible backdrop —
clicking anywhere outside dismisses. The panel (440 wide, `surfaceBackground`, radius 10,
big shadow) slides in from the top with a fade (~0.15s), pinned 40pt from the top.

Structure:

- Search row: magnifier icon + plain text field, placeholder
  **"Jump to workspace or pane..."**, auto-focused, 14pt.
- Results list (max height 300, scrollable) or, with a non-empty query and no items,
  a "No results" row.

**Item universe** (rebuilt from state on every read):

- One item per workspace: icon `rectangle.stack`, title = name, subtitle = "N pane(s)".
- One item per pane of the workspace, every tab's, tab by tab in layout order
  (`workspacePaneOrder`): picking a background tab's pane shows its tab (workspace-feature.md
  §12.3). Icon per type (terminal/doc/note/±/globe);
  title = `label ?? title ?? cwd(~)`; subtitle = the terminal title when a distinct label
  exists, the cwd when only a label exists, else empty.
- Then one **command** item per client verb (`PaletteItem.kind = "command"`,
  `packages/client/src/chrome/palette.ts:26-47`, `:101`; built by `paletteCommand(...)` in
  `packages/client/src/App.tsx:4926-4945`), appended after the state-derived items, each with
  an optional shortcut hint (`⌘…`) when the binding map covers its action. New Workspace is
  followed by the workspace tab commands (§3.3): New Tab, New Agent Tab, New Web Tab, Close
  Tab, Duplicate Tab, Move Pane to New Tab, then the tab menu's rows for the tab on screen
  (Close Other Tabs, Merge Into Previous Tab, Give Each Pane Its Own Tab, and one Move Tab to
  <workspace> row per other workspace of the tab's daemon). The next one is titled by the active workspace's state: "Mute
  Workspace Notifications" or "Unmute Workspace Notifications" (agent-lifecycle.md §7.6). Its
  id names that state too (`cmd:mute-workspace` / `cmd:unmute-workspace`) and it sends the
  explicit state, so a row picked after the state changed is refused as unavailable rather
  than doing the opposite of its title.

**Filtering** (substring, not fuzzy):

- Lowercase the query, trim leading whitespace.
- Scope prefixes: `w:` → workspaces only, `p:` → panes only (prefix stripped).
- Split the rest on spaces → terms; every term must be contained in
  `title + " " + subtitle + " " + workspaceName` (lowercased). No terms → whole scope.
- Empty query → everything (workspace, its panes, next workspace, …).

**Row rendering:** workspace-color dot (8pt) · type icon · title (13pt) over subtitle
(11pt secondary) · trailing tag — for workspace items a neutral `"workspace"` chip; for
pane items a chip with the workspace name on the workspace color @ 0.7 with white text.
Command rows show their shortcut in a trailing monospace column
(`packages/client/src/chrome/CommandPalette.tsx:444-452`). Selected row = accent @ 0.2
background.

**Keyboard/mouse:** ↑/↓ move the selection (clamped, scrolls the row to center);
hovering a row selects it; Enter or click confirms; Esc (or backdrop click) dismisses.
Query changes reset the selection to 0.

**Confirm:** close the palette; activate the item's workspace (bumping
`lastAccessedAt`, persisting, refreshing git status); focus the item's pane if it is a
pane item; set the sidebar scroll target; and ~200ms later (after the fade-out) hand
keyboard focus to the destination pane's surface. Dismiss/Esc paths do the same focus
handoff to the previously focused pane so the keyboard never lands nowhere. Confirming
with an empty result list just closes. Confirming a command item runs `item.run()` exactly
once, inside the palette (`CommandPalette.tsx:193-206`), and the focus handoff then follows
the client's live focused pane rather than a captured id.

---

## 8. Bottom status bar

24pt-high footer, `footerBackground`, 1px top divider, 11pt text in `textSecondary`,
12pt horizontal padding.

**Left cluster** (focused pane of the active workspace; empty if none):

1. cwd, home-abbreviated, middle-truncated.
2. Git branch (branch icon + name, tertiary) when known.
3. Working-tree dirty stats for the repo association containing the pane's cwd (longest
   path-prefix match wins): `doc N` files (tertiary) + `+A` green + `-B` red, 10pt mono.
   Hidden when clean/untracked.
4. Agent segment when the pane has an agent session: running → `<agentKind> <elapsed>`
   in `activeAgent` amber (elapsed only when a start time is known; 1s ticker);
   waiting → `awaiting input` in `statusWaiting`; idle → nothing.

**Right cluster** (never wraps): optional system-stat gauges (§8.1), then three agent
counts, then a live hour:minute clock in the viewer's locale short format (`14:52` /
`2:52 PM`; zero-padded 24h only as a fallback when `Intl` is unavailable; 1s ticker, tabular
digits; `clockLabel`, `packages/client/src/chrome/theme.ts:560-592`).

Counts: `● N running` / `● N waiting` / `● N inactive` — dot in the corresponding theme
status color, count right-aligned in a fixed 14pt slot (no jitter at 9→10).
Definitions over ALL workspaces: running = panes with status running; waiting = status
waitingForInput in an unmuted workspace; inactive = attached agent session
(`agentSessionID != null`) with idle status. A fourth chip, `● N muted` with a tertiary
dot, sits after waiting only while a muted workspace has waiting panes, so the row reads
`2 waiting · 5 muted` (agent-lifecycle.md §9.3); its popover is titled "Awaiting input,
muted". A zero count is inert; a non-zero count is a button that opens a popover
(252 wide, `surfaceBackground`): title row (dot + "Running agents" / "Awaiting input" /
"Inactive agents"), then one row per pane — workspace-color dot, workspace name
(secondary), `·`, pane title (primary, middle-truncated), and for running rows a live
elapsed timer in amber. Clicking a row activates that workspace + focuses that pane and
closes the popover (the pane is focused after the workspace switch).

### 8.1 System stat gauges

Gated by `showSystemStats` (master toggle) and a per-metric enabled set. Metric kinds, in
canonical order: `cpu`, `memory`, `load`, `network`, `diskIO`, `diskSpace`. Each gauge:
9pt icon (`cpu`, `memorychip`, gauge, `network`, drive-with-clock, `internaldrive`) +
compact value (monospaced digits) right-aligned in a fixed per-kind slot, in
`textTertiary`; optionally followed by an inline **sparkline** (default width 28,
height 11) when `showSystemStatGraphs` is on and ≥2 samples exist.

- Sampling: every **2s** while enabled; a rolling history of **60 samples** (~2 min) is
  kept per metric (all metrics are sampled so a newly enabled one has history).
- Sparkline styles: `line` (1px trace + 15%-opacity area fill) or `dots` (columns of
  stacked dots, 3pt column / 2.6pt row spacing, filled count tracks the value; unfilled
  dots at 12% opacity). Percentage-bounded metrics (cpu, memory, diskSpace) scale to a
  fixed 0–100; the rest auto-scale to the window max.
- Sparkline color: user hex override (`sparklineColorHex`) or `textSecondary`.
- Hover popover (220 wide): metric name + icon; verbose breakdown line; a larger
  196×52 filled graph in a bordered rounded box; `now / min / max / avg` mini-columns;
  caption `"last N samples · ~2Ns"`. Value formatting: percentages as `NN%`, load as
  `0.00`, network/diskIO as a byte-rate string.
- Width budget: the gauges are the segment the footer gives up first. `useFooterGaugeBudget`
  measures the row, keeps 220px for the left cluster and the counts + clock, and
  `fitStatGauges` renders only the canonical-order prefix that fits (cpu, memory, load, …),
  unmounting later gauges rather than clipping them, because each gauge's hover popover is
  drawn above the footer and cannot be clipped (`packages/client/src/chrome/StatusFooter.tsx:484-506`,
  `:656-692`). Until a measurement exists, all enabled gauges render. Samples come from the
  daemon at 2s with a 60-sample history (`packages/protocol/src/ws/stats.ts:73-76`).

---

## 9. Menu-bar (tray) status item

A 16×16pt menu-bar image (1x and 2x representations; `ICON_BASE_SIZE`,
`packages/shell/src/icon.ts:161`) of the Kelpi mark with a 6px status dot at the top-right
(`icon.ts:257-258`): waiting color when any pane waits (priority), else running color when
any runs, else no dot and the glyph is a template image (tints with the menu bar). A fourth
state, daemon disconnected, carries its own dot color (`trayIndicator`,
`packages/shell/src/agents.ts:302-309`). Dot colors follow the chrome theme's status colors
and re-resolve on settings writes and OS appearance flips.

The tray icon has NO click handler (`packages/shell/src/status.ts:523-548` registers none;
the smoke asserts `handlers=0`): its native context menu is the whole gesture, and a
left-click opens it. Menu shape (`status.ts:428-480`; rows from `trayMenuRows`,
`agents.ts:386-419`):

- Disconnected: a disabled "Daemon not reachable" row. No agents: a disabled "✓  All clear"
  row. Otherwise, per workspace (sorted by name): a disabled header
  `<glyph> <workspace> - N waiting, M running`, then one clickable row per running/waiting
  pane, indented, `<glyph>  <title>` (middle-truncated). Clicking a pane row raises the
  window, then asks this window's client (via the daemon `reveal-request`) to activate the
  workspace and focus the pane.
- Separator; "Show Kelpi"; "Show on All Desktops" (checkbox, persisted in the shell's
  window-state file, §1); "Reconnect to Daemon" (connected) or "Start Daemon" (not connected;
  deliberately never a restart, which would kill every session; it runs the same start as the
  window's daemon-stopped page, §13, and reloads the window); "Install CLI" (packaged
  builds that carry a CLI payload); separator; "Quit Kelpi" (through the quit gate, §12.1).

The tooltip is "Kelpi - N waiting, M running" / "Kelpi - all clear" / "Kelpi - daemon not
reachable" (`trayTooltip`). The menu shape is logged (`tray menu: …`) because it is not
observable from outside the process.

---

## 10. Sheets

All sheets sit on `surfaceBackground`. Enter = default action, Esc = cancel throughout.

### 10.1 New Workspace (360 wide)

Fields, top to bottom:

1. Title "New Workspace".
2. **Name** text field (auto-focused; Enter submits). Create is disabled while the
   trimmed name is empty.
3. **Color** swatch row: the 10 workspace colors as 24pt circles; the selected one gets
   a 2px primary ring. Initial value: random, excluding the color of the current last
   workspace (so neighbors differ). The row is a single keyboard-focus stop; ←/→ cycle
   the selection.
4. **Group** dropdown (only when groups exist): "No group" + each group. Default: a
   pending group scope if the sheet was opened from a group's "New Workspace" item;
   else, when the `inheritGroupOnNewWorkspace` setting is on, the active workspace's
   group; else none.
5. **Profile** dropdown: `default` first, then config-defined profiles.
   **Mute Notifications** checkbox under it (Kelpi addition, default off): the workspace
   is created muted, so its first agent never notifies (agent-lifecycle.md §7.6).
6. **Repositories**: with a non-empty registry, the chosen repos as rows (drive icon +
   name + ×-circle remove) plus "+ Add Repository" → multi-select repo picker sub-sheet;
   with an empty registry the heading is still shown over a single caption saying where
   repositories come from (not a focus stop;
   `packages/client/src/chrome/NewWorkspaceSheet.tsx:49-51`).
7. **Worktree section** (only when exactly ONE repo is selected):
   - "Create git worktree" checkbox; when on:
   - "Worktree name" field; "Branch name" field — the branch mirrors the worktree name
     until the user hand-edits the branch (then mirroring stops; it resumes if they make
     them equal again). Enter in the branch field submits when valid. The worktree name in
     turn follows the workspace NAME (Kelpi addition, app-state-core.md §5.5): lowercased and
     passed through the daemon's own `sanitizedGitName` (`@kelpi/core/git`), so "Fix Login
     Bug" fills `fix-login-bug` and the preview is exactly what git gets; a name that
     sanitizes to nothing leaves the field empty. It follows even while the section is hidden,
     so ticking the toggle (or a group's switch pre-ticking it) shows the fields filled from the
     name already typed. Typing in the worktree field stops the following; clearing it (or
     typing it back to the followed value) resumes it, the same rule as the branch.
   - "Update main first (fetch + branch off origin)" checkbox.
   - Live preview (tertiary caption): `"<resolvedWorktreeBasePath>/<sanitizedName>"` and
     `"branch: <sanitizedBranch>"` — names are git-sanitized (spaces/unsafe chars →
     hyphens); an unsanitizable value renders `<name>`/`<branch>` and disables Create.
   **Group defaults** (Kelpi addition, app-state-core.md §5.5): opened for a group with a
   default repository (from the group's "New Workspace", the inherited group, or a change of
   the Group dropdown), the sheet preselects that repo in the Repositories section; when the
   group's "create a worktree from latest main" switch is on it also turns "Create git
   worktree" on with "Update main first" ticked, leaving the worktree name for the user to
   type. All of it stays editable for a one-off. Until the user edits the repo selection, a
   change of Group swaps the prefill for the new group's (to nothing for a repo-less group);
   after an edit, their selection stands. Likewise the worktree toggle and "Update main first":
   once the user sets either, a Group change (or the group's switch changing while the sheet is
   open) no longer overwrites it. The sheet submits exactly what it shows
   (`group_defaults: false` on `workspace-create`), so a prefilled repo the user removed is
   not added back by the daemon.
   **Prefetch** (Kelpi addition, issue #294): the moment the section shows a worktree with
   "Update main first" ticked for a repo (a group's switch pre-ticking it included), the sheet
   asks the daemon to start fetching that repo's default branch (`repo-prefetch`), once per
   repo per opening. Nothing about it is shown; a create moments later reuses it
   (graft-git.md §8.5.1).
8. **Agent** (Kelpi addition; wire-protocol.md §6.3 `start_agent`): an "Agent" dropdown, None /
   Claude Code / Codex, opening on the `new-workspace-agent` setting (default None;
   config-keybindings.md §1.2). Choosing an agent reveals, indented under it, a **Prompt** text
   area (4 rows, the user may drag it taller, optional, placeholder "Optional: what to ask
   <agent>") and a **Send immediately** checkbox (opening on `new-workspace-send-prompt`, default
   off), with a tertiary caption saying what the box decides: on, the agent starts with the prompt
   and runs it at once; off, the prompt is pasted into the agent's input for the user to edit and
   send. Going back to None hides both and keeps what was typed. The create sends only the kind
   (`start_agent`), the prompt as typed (`agent_prompt`, omitted when blank) and `send_prompt:
   true` when ticked; the command typed into the pane is the daemon's own
   (`agent-claude-command` / `agent-codex-command`). The agent starts in the first pane the create
   opens: the worktree for a worktree create, the one repo's directory for a single-repo create,
   else home. The sheet "New Nested Workspace…" opens (app-state-core.md §2.9) has the same row,
   and its agent starts in the nested workspace's first pane. The row is not drawn at all when
   the daemon's settings snapshot lacks `newWorkspaceAgent` (a daemon that predates agent starts
   would drop `start_agent` and make a plain workspace); and should a create that asked for an
   agent come back without the `start_agent` echo anyway, a toast says "This daemon is too old to
   start agents" and offers the prompt to copy. Not on the New Group sheet (§10.4). The phone
   shell's New sheet has an Agent kind of its own that sends the same three fields, built by the
   same `agentCreateFields`, and opens on the same default (docs/phone-ui.md, New); its Workspace
   kind has no agent row and does not apply the default.
   **Prompt not delivered** (the `agent-launch` frame, `packages/client/src/state/agent-launch.ts`):
   a launch that worked (`launched`, `sent`, `prefilled`) shows nothing. A `fallback` (the agent
   started, the prompt was not pasted) or a `failed` (no agent started) raises a sticky toast,
   one per pane (`agent-launch-<paneID>`), whose body names the reason in plain words and which
   holds the prompt. In the window that sent the create, and only within a minute of it sending
   the create (`AGENT_LAUNCH_AUTO_COPY_MS`; the window notes when it sent each create that asked
   for an agent, by the workspace id the reply names), the prompt is also copied to the clipboard
   at once. A frame broadcast to every window (a CLI create, or a window since closed), one that
   arrives later than that (a trust dialog can hold a launch for up to ten minutes, and by then
   the clipboard holds whatever the user copied since), and any `daemon-stopping` frame copy
   nothing on their own. The title says which: "Prompt not delivered to Claude Code: copied
   to the clipboard", or "...: click to copy it" when the copy was not made or was refused (a
   phone, an unfocused window). Clicking the toast copies the prompt (the click is the user
   gesture a browser asks for) and dismisses it; if even that write is refused, the toast stays,
   shows the prompt's opening and no longer offers a copy. In the Electron shell the click lands
   on the corner layer (§4.2's toast-over-a-web-page requirement), which relays it to the page as
   the toast's `dismiss`: only a `copy` mark crosses to the layer, never the prompt, and the page
   makes the write itself once the layer has handed the keyboard back, without a gesture of its
   own (so the browser may refuse it, as above, when a web page rather than Kelpi held the
   keyboard). A page with no clipboard API at all
   (plain HTTP off localhost) shows the prompt's first 240 characters and the path of the
   daemon's copy instead. A toast that holds a prompt is never pushed out by the toast stack's
   cap of five (`MAX_TOASTS`, `capToasts` in `packages/client/src/state/store.ts`: the oldest
   ordinary toast goes instead, and the newest is always shown), and a toast that is replaced
   (its title turning from "click to copy it" to "copied") keeps its place in the stack.
   **A create that fails** (Kelpi addition): a plain create closes the sheet when it is sent, so
   when its reply is a failure (or never comes) a prompt typed into the Prompt box is no longer
   on screen. If there was one, the failure is reported by a sticky toast, "Workspace not
   created: prompt copied to the clipboard" (or "...: click to copy the prompt"), whose body is
   the daemon's error and which holds the prompt the same way (`offerPromptOfFailedCreate`), in
   place of the usual timed failure toast. A worktree create keeps the sheet open on a failure,
   prompt and all.
9. **Progress** (Kelpi addition, issue #294; `WorktreeCreateProgress.tsx`), a worktree create
   only: from the moment Create is pressed, a compact bordered panel under the fields with a
   headline ("Creating the workspace…", "Cancelling…", "Cancelled", "The workspace was not
   created"), the elapsed time on the right (tabular, `3.4 s` / `12 s` / `1:05`), and one row
   per step the create runs: Find the default branch, Fetch the latest main, Create the
   worktree, Open the workspace (the first two only with update main). Each row has a state
   icon (spinner running, ✓ done, – skipped, ✕ failed, hollow dot pending), the name, and the
   daemon's short detail on the right (`main (from origin/HEAD)`, `prefetched 5.0 s ago`,
   `fix-login off origin/main`). A running step with git's percentage gets a determinate
   4 px bar and `Receiving objects 45%`; a running git step without one gets the update
   sheet's indeterminate sweep (`kelpi-update-progress`). The panel stays after a failure or a
   cancel, with the failed row marked, until the next submit.
   A create that cannot report steps (the daemon's git is a plugin provider's, which sends one
   `detailed: false` frame, or a daemon older than #294, which sends none within a second) gets a
   plain panel instead: the headline, the elapsed time and one indeterminate bar, no checklist;
   Cancel, Escape and the backdrop then close the sheet as they did before, and the create
   finishes on its own.
   While it runs every field is disabled (one `fieldset`), Tab reaches only Cancel, and
   Escape or a backdrop click does NOT close the sheet: a hint under the steps says to press
   Cancel, and that the sheet closes by itself when done (closing over a running create would
   leave it running with nothing on screen).
10. Error line (red caption) when an async worktree creation failed: the daemon's message
   (e.g. `branch 'x' already exists, …`), or "Create cancelled: nothing it made was kept."
   after a cancel. The sheet stays open for retry, with the form re-enabled.
11. Cancel / **Create**. Create is disabled while a worktree submission is in flight
   (double-submit guard) and reads "Creating…". While a worktree create runs, Cancel CANCELS
   it (`workspace-create-cancel` for the request id the sheet minted; the daemon kills git
   and removes the partial worktree and branch, graft-git.md §8.5.2) and reads
   "Cancelling…" until the create's own reply re-enables the form; otherwise it closes the
   sheet. The worktree route dispatches `createWorkspaceWithWorktree(...)`; success dismisses
   the sheet (a cancel that lost the race to success closes it too); failure surfaces the
   inline error. The plain route dispatches
   `createWorkspace(name, color, repos, groupID, profileName)` and shows no progress.

Keyboard: Tab / Shift-Tab cycle through every *visible* control in reading order
(name → color → group → profile → mute → repo removes → add-repo → worktree toggle →
worktree fields → agent → prompt → send immediately → cancel → create), wrapping; the Create
stop is omitted while disabled, the prompt and send stops exist only while an agent is chosen
(Tab moves out of the prompt rather than typing a tab), and while a worktree create runs Cancel
is the only stop (and takes focus).
Return submits from anywhere in the sheet, not only from a text field, with one exception: in
the Prompt text area Return inserts a newline, and ⌘Return (Ctrl+Return off a Mac) submits. A
Return that ends an IME composition (`isComposing`, or WebKit's keyCode 229) submits nothing in
any field (`onFormKeyDown`, `packages/client/src/chrome/NewWorkspaceSheet.tsx`). Likewise an
Escape that cancels an IME composition (the same two tests) is left to the input method: the
sheet's capture-phase Escape handler ignores it, so it cannot close the sheet and discard what was
typed.

### 10.2 Rename Workspace (300 wide)

Title, a text field pre-filled with the current name, Cancel / **Rename** (disabled when
the trimmed value is empty; Enter submits). Not currently mounted: the sidebar row (§5.6) and
the inspector (§6) rename in place instead.

### 10.3 Rename Pane (320 wide)

Title "Rename Pane", field placeholder "Pane label (leave empty to clear)" pre-filled
with the current label; submitting an **empty** string clears the label (falls back to
cwd/title display). Rename dispatches the same `pane-name` wire command as the CLI. Not
currently mounted: the header's Rename… (§4.2) is an inline field with the same semantics.

### 10.4 New Group (320 wide)

Used by "Group N Selected Workspaces…". Title "New Group"; caption
"Group N selected workspace(s)."; name field pre-filled with the unique placeholder name;
a color row of 16pt circles — a "None" stroke-only swatch first, then the 10 colors, the
chosen one showing a small checkmark; Cancel / **Create** (disabled while empty). The sheet
is the shared `NewEntrySheet` in group mode (`packages/client/src/chrome/NewWorkspaceSheet.tsx:91-95`,
`:116-117`); when remote daemons are registered it also carries a "Runs on" dropdown choosing
which daemon creates the group (this one by default; multi-daemon groups). For a group created
on this daemon it also offers an optional **Repository** dropdown ("None" + the registered repos)
with, in the desktop app, a **Choose Folder…** button beside it (the row shows even over an
empty registry then; the folder chosen joins the dropdown), and, once a repo is chosen, the
checkbox "New workspaces create a worktree from latest main" (app-state-core.md §5.5). A
registered repo rides the create itself (`create-group-for-workspaces` with `repo_id` /
`create_worktree`), so the group lands with it in one change; a chosen folder is set with
`group-set-repo` as soon as the create answers, which resolves and registers it. Return submits from anywhere in the sheet.

### 10.5 Custom Emoji (340 wide)

Shared by group icons and workspace icons. Title `Custom Emoji for "<name>"`; caption
explaining input rules; a large-font text field (placeholder 🔥) that hard-truncates its
content to the **first grapheme cluster** on every change (ZWJ sequences / flags / skin
tones survive as one grapheme); the caption reads "Type or paste a single emoji or symbol.
Use the grid below to browse. Letters, digits, and punctuation are rejected."; a browse grid
of the curated emoji beneath the field (clicking one fills it;
`packages/client/src/chrome/Sidebar.tsx:4998-5056`); a red hint line while the input is not
an icon; Cancel / **Set Icon** (disabled unless the grapheme passes the emoji-ish
validation, `normalizeIconEmoji`, `packages/client/src/chrome/icons.tsx:374`). Validation accepts: emoji-presentation base scalars; explicit
U+FE0F on an emoji-capable base (❤️, keycaps); bare non-ASCII `Emoji=Yes` scalars (✂, ©);
non-ASCII symbol-category glyphs (⛙ ♞ → ⌘). It rejects letters, digits, punctuation,
whitespace, ASCII, lone modifiers, and a cluster of more than 16 code points (the longest real
emoji has 10; a ZWJ chain or a pile of combining marks is still one cluster).

### 10.6 Create Worktree (320 wide, inspector flow)

Title "New Worktree"; caption "Create a worktree for **<repo>**" plus a "Change" link
(only when >1 repo is registered) that reopens the repo picker; worktree-name and
branch-name fields with the same mirroring behavior as §10.1; the same sanitized live
preview; Cancel / **Create** (disabled unless both sanitize to something usable; Enter in
the branch field submits).

---

### 10.7 Group repository (380 wide; Kelpi addition)

Raised by the group context menu's Add Repository… / Edit Repository… (§5.7); app-state-core.md
§5.5 has the model. Title **"Add Repository to <group>"** for a group with no repository,
**"Edit Repository for <group>"** for one with a repository, and a caption saying new workspaces
in the group start with it.

- **The list** is the shared repo picker (the New Workspace sheet's and the inspector's, single
  mode, embedded): a filter field ("Filter by name or path", matching name or path
  case-insensitively, Settings ▸ Repositories' rule) over a fixed-height list of registry rows,
  each a name over a middle-truncated path (the full path on hover). ↑/↓ move through it,
  Return saves the highlighted row, a double-click saves that row. It opens with focus in the
  filter and the group's current repository selected. Auto-discovered repos are hidden, as in
  Settings ▸ Repositories, unless one is the current repository; a **Show auto-detected**
  checkbox appears when any are hidden. An empty registry says **No repositories registered**,
  pointing at Choose Folder… in the desktop app and at Settings ▸ Repositories in a browser.
- **Choose Folder…** (desktop app only, #283's native folder panel): the chosen folder becomes
  the selection (shown as a "Folder: …" line, the list's selection cleared); the daemon resolves
  and registers it on save. A cancelled panel changes nothing.
- **Remove Repository**, only when the group has a repository: the selection becomes none.
- **The switch** "New workspaces create a worktree from latest main", disabled (and unticked)
  while nothing is selected, so it can never be saved on without a repository.
- **Cancel / Save.** Nothing is sent until Save, which sends ONE `group-set-repo`: `repo_id` for
  a registry row (taken as is, never re-resolved), `repo` for a chosen folder, `clear` for
  Remove Repository; `create_worktree` rides only with a repository. Save is disabled when there
  is nothing to save (no repository chosen for a group that has none). Cancel, Escape (from
  anywhere, capture phase) and a click on the backdrop discard. Return saves from anywhere but a
  button. On close, focus goes back to where it was when the sheet opened, if that element is
  still there.

## 11. Help window

A modal overlay in the main window, not a second window (`HelpOverlay`,
`packages/client/src/chrome/HelpOverlay.tsx`): max width 720, dimmed backdrop; Escape, the
Close button or a backdrop click dismiss it. Opened by Help ▸ "Kelpi Help" (⌘?), which the
shell relays as a `menu-request` through the daemon (`packages/shell/src/main.ts:1121-1141`),
and by the title bar's ••• ▸ "Kelpi Help". Header: the Kelpi mark + "Kelpi" + "Version X.Y.Z"
(the daemon's reported version). A "Keyboard Shortcuts" section with a "Settings ▸ Keybindings"
link, then every action grouped by settings category with its CURRENT shortcut read from the
live keybinding map ("-" when unbound). Then, when the primary daemon has any enabled, running
plugin with commands, a "Plugin Commands" section with a "Settings ▸ Plugins" link: every
command of each plugin under the plugin's display name, whatever its `when` says, with the chord
that runs it after the user's overrides ("-" when none). A plugin shortcut that a native binding,
⌘, (Settings), ⌘? (Help), the global hotkey or an earlier plugin command claims first is drawn
struck through, with a line under the title naming what runs instead ("⌘D runs Split Right"). A
command that does not apply right now keeps its chord, and when a later plugin command holds that
chord meanwhile a line says so ("⌃⌥B currently runs Run (Other Plugin)").
Both sections render the keymap model (`chrome/keymap.ts`) that the chrome snapshot publishes
(`docs/plugin-chrome.md`), so Help and a plugin view cannot disagree; the body scrolls and long
names wrap. The overlay is host-drawn and not a plugin placement. A "Command Line" section
listing a handful of `kelpi` verbs (`--help`, `doctor`, `md`, `diff`, `pane split|send|capture`,
`workspace create --worktree`). Footer: a "GitHub Repository" link (handed to the system
browser in the shell) and "Press Escape to close".

---

## 12. Confirmation dialogs

All confirmations put **Cancel as the default/Return button** with the destructive action
second, and honor their "Don't ask again" suppression even when Cancel is clicked.

### 12.1 Quit confirmation

Every termination path (menu Quit, ⌘Q, tray Quit, a signal) is intercepted at Electron's
`before-quit` (`packages/shell/src/quit.ts:113-206`). Closing the window is not a
termination path (the app stays in the Dock). The gate first asks the daemon to flush
pending editor autosaves (bounded, `QUIT_FLUSH_TIMEOUT_MS` = 750ms; with the daemon down there
is nothing to send and it is done at once), then, only when
`confirmQuitWhenActive` is on AND at least one pane is running or waiting
(`shouldConfirmQuit`, `packages/shell/src/settings.ts:103-108`), shows the dialog; with
nothing active it quits without asking. The shell never stops the daemon or any session:
quitting only closes the window. The confirmed `app.quit()` always runs on a later turn
(#315): from inside the held `before-quit` it re-entered Electron's quit, which then closed
every window but stayed running.

- Title "Quit Kelpi?".
- Body: "N agent(s) across M workspace(s) are still active. They keep running in the
  background - quitting only closes this window. Reopen Kelpi to attach again."
  (`quitConfirmDetail`, `packages/shell/src/agents.ts:491-498`).
- Buttons Quit (destructive) / Cancel (default; Return and Escape;
  `settings.ts:141-150`). "Don't ask again" writes the daemon's `confirm-quit-when-active`
  setting (falling back to the shell's local settings file when the daemon is unreachable,
  which is also where the policy is read from in that case) and is honored even on Cancel.

"Active agents" = panes with status running or waitingForInput.

Where the dialog is drawn (`promptForQuit`, `packages/shell/src/quit-prompt.ts:164-201`;
`quit.ts:232-245`): the main process probes the page for a versioned `window.__kelpiQuitGate`
global (1s probe timeout) and, when the window is visible, not minimised, not crashed and
not loading, and the page answers, asks the renderer to draw the dialog
(`packages/client/src/chrome/QuitConfirmDialog.tsx`: Quit painted `#E0655C`, Cancel focused).
A hidden window, a missing gate, or a 120s verdict timeout falls back to Electron's
`dialog.showMessageBox` (app-modal when there is no window), so the quit can always ask. The
route taken is logged.

### 12.2 Workspace delete gate

Deleting a single workspace from the sidebar always confirms: `Delete "<name>"?` with
Cancel / Delete (destructive) (`packages/client/src/chrome/Sidebar.tsx:3894-3907`,
`:5175-5217`; Return and Escape both take Cancel via a capture-phase keydown at `:5112-5133`,
which the bulk and group dialogs below share). When the workspace has active agents
(running/waiting panes) AND the
`confirmWorkspaceDeleteWhenActive` setting is on, the dialog adds the line "This workspace
has N active agent(s). Deleting it will terminate it/them." and a "Don't ask again" checkbox
that writes the same setting. With no active agents, or the setting off, the plain
confirmation is shown without the agent line. The ⌘W close-last-pane route is the one
exception: it deletes the workspace silently unless the active-agent alert applies, or the
workspace has linked worktrees to choose from (§12.6). The sidebar Delete item is disabled
when only one workspace remains. (The CLI's `--force` bypass is server-side and
independent.)

### 12.3 Bulk delete confirmation

"Delete N workspace(s)?" with body "This cannot be undone. Panes and surfaces in these
workspaces will be closed." Delete (destructive) / Cancel. Mounted at the sidebar-body
level so it works while the filter view is active.

### 12.4 Group delete confirmation

Title `Delete "<group>"?`. Empty group → body "This group is empty and will be removed."
with a single "Delete Group" action. Non-empty → body explaining the choice, with TWO
destructive options: "Move Workspaces to Top Level" (delete group, promote children) and
"Delete Group and N Workspace(s)" (cascade), plus Cancel.

### 12.5 Graft swap prompt

`Already grafting into <repo>` — body naming the existing graft branch/worktree and the
requested one, options "Stop existing & swap" (destructive) / "Keep existing" (cancel).
(Graft subsystem supplies the state; the shell just presents it.)

### 12.6 Worktrees in the delete dialogs

The workspace, bulk and group delete dialogs, and the ⌘W gate, can remove the deleted
workspaces' linked git worktrees with them (graft-git.md §8.7; the plan and its rules are the
daemon's). What the window does is set by `workspace-delete-worktrees`
(Settings ▸ Workspaces ▸ "Worktrees when deleting a workspace"):

- `ask` (default): when any of the workspaces has a repo row whose path is not its repo's
  own path (`mayHaveLinkedWorktrees`, `packages/client/src/app/worktree-cleanup.ts`), the
  dialog asks the daemon for the plan (`worktree-cleanup-preview`) while it is up, showing
  "Checking worktrees…" until it lands, widens from 320 to 400 px, and lists every candidate
  under "Also remove worktrees" ("Also remove its worktree" for one)
  (`packages/client/src/chrome/WorktreeCleanupList.tsx`), in an inset, scrollable panel.
  Each row is one line: the worktree's folder name, then where it lives (`~`-abbreviated,
  middle-truncated, the first thing to give way; the full path on hover), then its branch
  with the branch glyph when the branch is not the folder's name ("detached HEAD" when
  there is none). A second line appears only when there is something to weigh:
  - "Not created by Kelpi" for one outside the worktree base path, and "N unpushed commits"
    (", branch kept" when it is ticked and branches are being deleted);
  - for one whose only problem is uncommitted changes: "N uncommitted changes" in amber,
    unticked; ticking it turns the line red, "N uncommitted changes will be lost", and the
    delete names it in `force_worktree_paths`;
  - for any other blocked one: the reason ("Also used by workspace …"), on a dimmed row that
    cannot be ticked.

  The clean worktrees Kelpi made start ticked; any other linked worktree is offered unticked.
  Main checkouts never appear, so a workspace that only works in one gets no list and no git
  round trip. Under the panel: "Also delete branches that are pushed or merged" ("its branch"
  for one; starting from `workspace-delete-branches`, disabled while no ticked row has a
  branch) and "Files git ignores, like .env, are deleted too." "Remember my choice" sits at the
  bottom left beside Cancel and Delete (above the stacked buttons in the group dialog) and,
  on Delete, writes `remove` (something was ticked) or `keep`, plus the branch checkbox.
- `remove`: no list; the dialog notes "Clean worktrees Kelpi created are removed too" when a
  workspace may have one, and the delete sends `prune_worktrees`: the daemon takes every
  worktree Kelpi made that is safe, which is what `ask` would have ticked, without a preview.
- `keep`: no list, nothing removed.

A group dialog's list covers every member (as the cascade deletes all of them) and applies
only to "Delete Group and N Workspaces"; "Move Workspaces to Top Level" removes nothing.
A delete confirmed before the plan arrives, or after it failed ("Could not check worktrees
(…); they will be kept."), keeps every worktree.

⌘W on the last pane, with `ask` and a possible worktree, asks for the plan FIRST and raises
the gate (`AgentDeleteGate`, `packages/client/src/App.tsx`) only when there is a worktree to
choose or the agents alert applies; otherwise it deletes at once, as before. Without agents
to warn about, the gate shows no agents line and no "Don't ask again".

The chosen worktrees go by path (`worktree_paths`) on the LAST delete of the gesture, sent
once the others have replied and naming the ones that went (`batch_ids`): the daemon then
plans the whole batch after every member is gone and its shells have exited, which is the
plan the dialog previewed. A member whose delete was refused is not named, still exists, and
still counts as using its worktrees; if the last delete itself is refused, nothing is removed
and a "Worktrees kept" toast says so. A single delete with a choice goes out at once. A
group cascade with worktrees is sent as one delete per member (forced, allowed to reach
zero, as the cascade is) and then the emptied group, since `group-delete` has no reply. A
second ⌘W while its plan is being fetched does nothing. The results come back on
each delete's reply: a "Removed worktree(s)" toast (auto-dismissed) and, for anything kept, a
"Kept on disk" toast with each reason, which stays until clicked, since nothing in the
window points at that directory any more.

---

## 13. App bootstrap & cross-cutting shell behaviors

Once-per-app startup in the Electron shell (`runLaunchSequence`,
`packages/shell/src/launch.ts`, wired from `boot` in `packages/shell/src/main.ts:1341-1414`):
apply the permission policy; build the application menu; then, together, discover or spawn
the daemon and connect to it (the shell never stops one; an unreachable daemon is reported
with an error box and the shell exits) and read the web pane's find-highlight palette; create
the main window (reading the ghostty `background-opacity` first, §2, and restoring the saved
frame, §1); then, together, register the global hotkey from the config file
(`packages/shell/src/hotkey.ts`), run the CLI install policy, refresh the bundled skill and
start the updater; install the quit gate (§12.1). The status socket to the daemon supplies
agent counts, tray rows, notifications and the daemon settings; the tray item and the
web-pane host are started beside it. The daemon owns the socket server and the TCP listener.
Finder file-opens are forwarded as the ordinary `open` control command; cold-launch arrivals
are parked and replayed in arrival order once the daemon connection is up, a parked file
raises no window, and only markdown paths are forwarded (`launch.ts` `createOpenFileQueue`).

### When the daemon stops (issue #312)

Discovery used to run once, at launch. Now any failed connection, the status socket dropping
or the window failing to load the daemon URL, makes the daemon *suspect*, and the shell asks
the run dir directly (`findDaemon` in `packages/shell/src/daemon.ts`, driven by
`packages/shell/src/daemon-watch.ts`) every 2 s:

- **A daemon is serving** (the same one back, a successor on a new port after `kelpid restart`,
  or one started from a terminal): it is adopted. The status and web-host connections are
  re-pointed when they are not already talking to it, and the window is reloaded when the daemon
  moved or the window is not showing the client.
- **Nothing is listening for 8 s** (no socket file, or a refused connect): the window shows a
  page the shell renders itself, "Kelpi's daemon has stopped", with **Start Daemon** and
  **Quit Kelpi** (`packages/shell/src/stopped-page.ts`; a `data:` URL with no script, whose
  buttons are links to `https://kelpi-shell.invalid/…` that `will-navigate` turns into actions).
  The run dir is still checked every 5 s, so a daemon started from a terminal brings the window
  back with no click. **Start Daemon** runs the launch's own adopt-or-spawn (`ensureDaemon`),
  shows "Starting…" meanwhile and the error with its repair hint if it fails.
- **Something holds the socket but is not serving** (a ping that timed out, or one that answered
  before `/healthz` did): keep checking. A busy daemon is not a stopped one.

The shell never starts a daemon on its own: someone who ran `kelpid stop` with the app open may
want it to stay stopped. The window retries a failed load 5 times, 1.5 s apart, and then stops;
Chromium's own error page finishing no longer counts as a successful load (it used to reset the
count, so the window reloaded a dead URL every 1.5 s forever). The status and web-host sockets
log the first failed reconnect, then every 20th with a count, then how many failed once they are
back. Load failures are logged with the token redacted.

Logging (`packages/shell/src/log.ts`, `packages/shell/src/log-file.ts`): every shell line is
`[shell] …` on stdout **and** appended to `<userData>/logs/shell.log` (issue #77), where it also
starts with an ISO timestamp (#314; stdout is unchanged, the smokes match on it): for a
packaged app `~/Library/Application Support/Kelpi/logs/shell.log`, and for a sandboxed one
(the smokes, the audit harness, `dev-instance.mjs`) the `--user-data-dir` that run was given.
The file is opened by the instance that wins the single-instance lock, closed on `will-quit`,
and bounded at 4 MB across two generations (`shell.log`, `shell.log.1`); the live file can
exceed the cap by the one line that crossed it. The sink never throws: a directory it cannot
create or write leaves the shell on stdout alone, which is what it had before the file existed.
The path is printed on stdout at startup (`shell log file: …`). A daemon the shell starts writes
its own output to `<userData>/logs/kelpid.log` unless `KELPID_LOG_FILE` says otherwise (#314;
before, a packaged daemon's output went to /dev/null). The file is created 0600, moved to
`kelpid.log.1` at a spawn once it passes 8 MB, and passed on in `KELPID_LOG_FILE` so a
`kelpid restart` successor appends to it too; its startup block leaves the token out of the
`url:` line unless it is printing to a terminal. `log()`, `warn()` and
`logError()` are the only entry points, so this is invisible to every call site. It exists
because the shell's `web pane <id> view owner=main|holder bounds=… (reason)` line is the only
external evidence of where a web pane's view went, and a report from a user's machine has to be
checkable against it.

Desktop notifications (`packages/shell/src/notify.ts:26-52`,
`packages/shell/src/status.ts:583-654`): the Electron shell makes no permission request
(`Notification.isSupported()` is the whole gate; the browser client asks from a user
gesture). Every agent notification carries the `kelpi-agent` actions Open / Dismiss; a body
click or "Open" raises the window and sends a window-scoped `reveal-request` through the
daemon to activate the workspace and focus the pane; "Dismiss" only dismisses; a pane that
stops waiting withdraws its notification; a repost for the same pane replaces the previous
toast.

Updates (#272, #286; `packages/shell/src/update-flow.ts`, `update-surface.ts`): the update flow
lives in the main process and is drawn by the page in the same window, as a sheet centred on it
(`packages/client/src/chrome/UpdateSheet.tsx`): checking (manual checks only), up to date, an
offer with the current and new versions and the release notes rendered as markdown (raw HTML
escaped by the daemon's `renderReleaseNotes`, then rebuilt from an allowlist by the page; only
http(s) links are kept, and they open in the system browser), downloading (indeterminate, since Squirrel.Mac reports no progress),
ready ("Kelpi X is ready", Restart Now / Later, and that Kelpi reopens by itself), restarting,
failed (the reason and Retry) and unsupported. The page and the main process meet through the
daemon: the status connection pushes `update-state`, accepted only from the named window's own
owner Electron session that declared `update-surface` in its hello, and the page sends
`shell-action` `update-action` (owner only; refused at once with no update-capable shell for the
window). The page acknowledges a revealed state once it has painted it; one it does not
acknowledge within 2.5 s becomes a native dialog parented to the window, and the page is told to
close its sheet so only one surface asks. Every button carries the `seq` of the view it was
pressed on, and the shell ignores a press on a state it has moved on from. A finished download
never quits the app; Restart Now opens the quit gate (`allowQuit`, which tears nothing down: that
waits for `will-quit`) and then calls `quitAndInstall`, leaving the daemon running, and Later
leaves the download for Squirrel to install at the next quit. A restart that fails (Squirrel
reports an error, or Kelpi has not quit after 60 s) re-arms the quit gate and shows "Kelpi could
not finish installing the update. Quit Kelpi and open it again" with a Quit button, since
Squirrel may already have closed the windows. A download past ten minutes is "taking longer than
expected" and still waited for; Squirrel's finish reaches the flow through a standing listener
whenever it comes. A state nobody asked for right now (a launch-check offer, a finished or failed
download) never pulls a hidden window forward: it posts a notification when Kelpi is not in
front, and the sheet waits in the page. Update Now is refused, with the fix, when the app runs
from a translocated or read-only copy. The ready sheet asks the user to give Kelpi a few seconds
before reopening it, since a copy reopened too soon is the old one.

Shell-level event plumbing, delivered to the client as daemon events:

- terminal title change → `surfaceTitleChanged(paneID, title)` (header/status bar text);
- terminal pwd change → `surfaceDirectoryChanged` (header path, git branch refresh);
- terminal child exit → `surfaceProcessExited(paneID)`;
- terminal-emitted desktop notification → notification service;
- OSC/file-open from terminal → `openFileAtPath(path, fromPaneID)`;
- terminal search lifecycle → search overlay open/close/total/selected;
- app became active → clear dock badge, refresh indicators, repaint any surface that
  went blank while occluded, schedule the focused pane's 600ms status clear.

Menu-bar app menus mirror the keybinding map: New Workspace (⌘N), New Group (⌘⇧G),
Open… (⌘O; "Preview Markdown…" before issue #324, whose native panel, titled "Open File",
offers Markdown and CSV), New Web Pane (⌘⇧O), Command Palette (⌘P), workspace switch
(⌘1…⌘9), Select/Deselect All Workspaces, Toggle Sidebar (⌘⇧S), Toggle Inspector (⌘I) —
all shortcuts are user-rebindable, the menu reflects the current binding.

The full application menu (`packages/shell/src/menu.ts`, assembled in
`packages/shell/src/main.ts:1077-1143`): Kelpi ▸ About, Check for Updates… (greyed unless
the build is packaged and updater-capable; `menu.ts:454-469`; #286: while an update is under way
the row names it, "Checking for Updates…", "Downloading Kelpi X…", "Restart to Update to Kelpi
X…", and a click shows that state rather than checking again); File ▸ the rows above plus
Close (⌘W), which asks the focused window's page to run `close_pane` and closes the window
only when the page reports nothing to close or does not answer within 500ms
(`menu.ts:133-169`); Edit (standard roles); View ▸ Toggle Sidebar, Toggle Inspector, Toggle
Toolbar, Toggle Status Bar, Toggle Bottom Panel, Toggle Zen Mode (⌃⌘↩) and Reset Window
Arrangement (the root arrangement's relay rows; the three band toggles ship unbound, and
[plugins.md](plugins.md#hiding-bands-and-zen-mode) has the behaviour), Reload,
Force Reload (⌥⌘R, moved off ⇧⌘R because that chord is `rename_workspace`), Toggle Developer
Tools, Increase / Decrease / Reset Terminal Text Size (#175: relay rows that SHOW the live chord
and do not register it, `registerAccelerator: false`, so the glyph follows a rebind while the
keystroke stays the client dispatcher's and one press is one step without N14's dedup;
config-keybindings.md §7.6 states the decision and the scenario measures it), Toggle Full Screen, Recover Interface (⌃⌥⌘R, see "Recovering a stuck window" below)
(`menu.ts:253-283`); Window (standard); Debug ▸ Seed Test Group
(unpackaged builds only; `menu.ts:493-521`); Help ▸ Kelpi Help (⌘?, §11). Every product row
relays `menu-request` → daemon → `menu-command` → the client's own action, because the shell
has no preload; the menu shape is logged for the smoke test.

### Recovering a stuck window (issue #79)

Two things can leave the window unusable without anything having crashed, and neither used to
have an answer short of relaunching.

**A pointer gesture the app never saw the end of.** The sidebar's resize handle and the pane
grid's divider drag both work by putting `pointermove`/`pointerup` on `window` for the length of
the gesture. A `pointerup` can genuinely go missing: released over a web pane's native
`WebContentsView` (a sibling layer whose events this document never receives), a Space switch
mid-drag, or the handle being unmounted by its own parent when ⇧⌘S closes the sidebar. Left
live, the sidebar tracks the BARE cursor for the rest of the session and re-enters a full grid
resize on every mouse move.

- Each gesture handles `pointercancel` as well as `pointerup`, and tears its listeners (and the
  body's `col-resize` cursor) down on unmount
  (`packages/client/src/chrome/SidebarResizer.tsx`, `packages/client/src/grid/PaneGrid.tsx`).
- Both register with `packages/client/src/chrome/gesture-reset.ts`, which ends every live
  gesture on `window` `blur` and on the document going hidden. A divider COMMITS the ratio the
  user already dragged to; a pane MOVE is CANCELLED, because losing focus is not a drop.
- `SidebarResizer`'s `onResizeEnd` fires whenever the gesture stops owning the width, whatever
  stopped it, so `App.tsx` clears `sidebarResizing` on the gesture rather than on the commit.

**A renderer that is alive and not answering.** `webContents.on('unresponsive')`
(`packages/shell/src/unresponsive.ts`, wired in `main.ts` ▸ `applySecurityPolicy`) logs the
first hang and does nothing else: a workspace switch that starts eight terminal engines against
multi-MB replays blocks the main thread past Chromium's hang monitor as a matter of course. A
SECOND hang inside 60 s parks every native web-pane view back in the off-screen holder
(`webHost.recoverViews('renderer-unresponsive')`), so those rects stop swallowing clicks meant
for the chrome underneath. It never reloads, never quits and never shows a dialog. `responsive`
logs how long the renderer was gone; the strike is still counting inside the window.

**View ▸ Recover Interface (⌃⌥⌘R)** asks for both repairs on purpose. The main process parks
every native view (unconditionally, because a wedged renderer is exactly when the relay goes
unanswered) and the client runs `resetGestures`, which ends every live pointer gesture. Nothing
else happens: no reload, no navigation, no state reset, and nothing goes to the daemon, so the
row is safe to hit at any moment including one where the daemon is the thing that is stuck. It
is in the shipped menu rather than behind the dev-only Debug section, since the state it
recovers from only occurs in a real session.

#### What puts the web panes back (issue #96)

The park either route performs is `webHost.recoverViews`, and the end state it aims at is:

> every view a client still claims, back on screen; every view no client claims, parked.

So it parks with the placement **kept and held** (`webhost/embed.ts` ▸ `parkAllHeld`) and asks
the daemon to broadcast `web-geometry-resync` (`HOST_PROTOCOL.md` §3.5.4), which makes every
client re-state what it is drawing. A pane a client still draws is back in its own box within a
frame or two; a placement nobody re-states within two seconds is dropped and its view stays in
the holder, which is the leaked view a person pressing the chord is trying to shed. The watchdog
asks a second time when the renderer answers again, because a wedged renderer cannot process the
first ask.

Two shapes this deliberately is **not**:

- `releaseViews`, the forgetting release, which is what #79 shipped and what #96 fixed. It
  deleted the placement, so every web pane went blank and stayed blank: the client believes the
  pane is still placed, its geometry reporter drops an identical re-render (Rule 1,
  `packages/client/src/webpane/geometry.ts`), and only a workspace switch produced a fresh
  report. The user's words: "pressing the recover interface button caused the web pane to go
  blank, and was only recovered by going in and out of the workspace."
- `restoreViews`, #75's window restore, which would put every placement back out of the shell's
  own books, including the leaked one. It is the smaller change and it recovers nothing.

A held park is therefore the one park the shell's own reconciler leaves alone (`refresh()` skips
it, `restoreParkedViews` discounts it) until the re-statement lands. A view parked for a hide or
a minimise is untouched by the chord and still comes back the way #75 makes it.

The shell's log tells the whole story of one press:

```
menu: Recover Interface parked 2 web pane view(s) (recover-interface) and asked every client to re-state its placements
web pane <id> view owner=holder bounds=- (recover-interface)
web host asking clients to re-state 2 parked placement(s) (recover-interface)
web pane <id> view owner=main bounds=753,88 525×706 (attached)
web host dropped 1 placement(s) no client re-stated after the recover-interface; those views stay parked
```

### What a packaged app takes from its launcher's environment (issue #313)

`open -a Kelpi.app` hands the app the caller's environment, and a Kelpi pane exports the
variables that route its programs to its own daemon. Relaunched from a dev-instance pane, the
packaged app used to adopt the DEV daemon (an older one it would have handed off and replaced)
and open the dev instance's test-only harness socket. So, as the very first thing the main
process does (`packages/shell/src/shell-env-init.ts`, imported first by `main.ts`), a packaged
app removes every launcher-scoped variable (`launcherScopedKey` in
`packages/shell/src/shell-env.ts`): `KELPID_*`, `KELPI_SOCKET`, `KELPI_PANE_ID`, `KELPI_PROFILE`,
`KELPI_HARNESS*` and `KELPI_AUDIT*`. The log names the ones it ignored (never their values).
`KELPI_SHELL_ENV_OVERRIDES=1` keeps them and logs `using KELPID_RUN_DIR from the environment: …`;
`scripts/ui-audit/lib/stack.mjs` (so `dev-instance.mjs --packaged` and the packaged audit lane)
and `packaged-smoke.mjs` set it. A development shell (`electron .`) always keeps them. The
daemon, for its part, no longer passes `KELPI_HARNESS*` or `KELPI_AUDIT*` on to pane programs
(`inheritableEnvKey`, `packages/daemon/src/pty/manager.ts`).

---

## 14. Data shapes referenced by this spec

```ts
type UUID = string;

type PaneStatus = "idle" | "running" | "waitingForInput";
type AgentKind = "claude" | "codex";
type PaneType = "shell" | "markdown" | "scratchpad" | "diff" | "web";

interface Pane {                      // fields the shell UI reads
  id: UUID;
  type: PaneType;
  label?: string;                     // user tag; header chip + palette title
  title?: string;                     // live terminal title
  workingDirectory: string;
  gitBranch?: string;
  status: PaneStatus;
  filePath?: string;                  // markdown/diff target
  isEditing: boolean;                 // markdown edit mode
  externalEditorCommand?: string;     // when editing in $EDITOR terminal
  scratchpadContent?: string;
  agentSessionID?: string;
  agentKind?: AgentKind;
  agentStartedAt?: number | null;     // epoch MILLISECONDS (Date.now()), NOT the Unix-seconds
                                      // encoding of createdAt/lastActivityAt; drives elapsed
                                      // badges (packages/core/src/layout/pane.ts:78)
  backgroundTaskCount: number;        // transient; "· N running"
  markdownFontSize: number;
}

type WorkspaceColor =
  | "red" | "orange" | "yellow" | "green" | "blue"
  | "purple" | "pink" | "gray" | "black" | "white";
// black/white are adaptive monochromes: black = dark gray in light mode /
// mid gray in dark; white = light gray / near-white — always visible on the chrome.

type GroupIcon =
  | { kind: "systemName"; name: string }   // stored "system:<name>"
  | { kind: "emoji"; grapheme: string };   // stored "emoji:<grapheme>"

interface WorkspaceGroup {
  id: UUID; name: string; color?: WorkspaceColor; icon?: GroupIcon;
  isCollapsed: boolean; childOrder: UUID[];
}

interface LabelPreset { name: string; color: LabelColor; textColor?: LabelColor }
interface ResolvedLabelStyle { background: Color; text: Color }
// text = explicit override, else black/white by sRGB luminance (> 0.6 → black)

interface CommandPaletteItem {   // PaletteItem, packages/client/src/chrome/palette.ts
  id: string;              // "ws:<uuid>" | "pane:<uuid>" | a command's own id
  kind: "workspace" | "pane" | "command";
  icon: string; title: string; subtitle: string;
  workspaceID: UUID | null; workspaceName: string;
  paneID: UUID | null; workspaceColor: WorkspaceColor | null;
  run?: () => void;        // command items only
  shortcut?: string;       // "⌘P" hint, command items only
}

interface ChromeStatusSummary { running: number; waiting: number; inactive: number }

interface WorkspaceTabView {   // one title-bar tab (§3.3), packages/client/src/chrome/workspace-tabs.ts
  id: string; index: number;            // 0-based; ⌥⌘1-9 count from 1
  title: string; named: boolean;        // named = the user gave it a name
  kind: "terminal" | "agent" | "web" | "document" | "scratchpad" | "image";
  status: PaneStatus;                   // the busiest pane: waiting > running > idle
  paneCount: number; paneIDs: UUID[]; active: boolean;
  attention: boolean; unvisited: boolean; zoomed: boolean;
}

interface StatusBarItem {   // status-bar count popover rows (§8)
  workspaceName: string; workspaceColor: WorkspaceColor;
  paneTitle: string; paneID: UUID; workspaceID: UUID; status: PaneStatus;
  agentStartedAt?: number | null;   // epoch milliseconds; elapsed label in the popover row
                                    // (packages/client/src/chrome/StatusFooter.tsx:205-214)
}

// Pane-grid drag & drop
type PaneDropZone = "top" | "bottom" | "left" | "right";

// Sidebar drag & drop — see §5.5 for DropZoneKind / DropTarget.
```

Sidebar/selection state on the app: `topLevelOrder: SidebarID[]`,
`groups`, `selectedWorkspaceIDs: Set<UUID>`, `renamingGroupID?`, `renamingWorkspaceID?`,
`renamingPaneID?`, `sidebarScrollTarget?: SidebarID`, `isCommandPaletteVisible`,
`commandPaletteQuery`, `commandPaletteSelectedIndex`, `isSidebarVisible`,
`isInspectorVisible`, plus the various confirmation-prompt slots
(`bulkDeleteConfirmationIDs`, `groupDeleteConfirmation`, `groupBulkCreatePrompt`,
`groupCustomEmojiPrompt`, `workspaceCustomEmojiPrompt`, `worktreeCreationError`).

---

## 15. Compatibility rationale

These notes record the quirks Kelpi preserves on purpose so the pre-port kelpi CLI, hook
scripts and saved state keep working, and why the code does what it does where that is not
obvious from the sections above.

**Architecture split.** Everything in this doc is client-side rendering over daemon state.
The daemon owns: workspaces/groups/panes/layout, order lists, pane statuses, agent metadata,
git statuses, persistence, and the confirmation *policies* (e.g. last-workspace guard,
active-agent counts). The client owns: selection (ephemeral UI state), filter text, drag
state, row measurements, palette open/query/selection (nothing external reads it), sidebar
width (`localStorage`, §1), hover/focus timers, resize-overlay visibility, diff refresh
tokens.

**Things that are daemon-authoritative** (multiple clients may be attached):
active workspace + focused pane, sync-input group, zoom state, pane labels/statuses,
sidebar order mutations (move/group/reorder are wire commands), workspace/group CRUD.
Group/workspace icon management has daemon verbs (`set-workspace-icon` /
`set-group-icon`, `packages/daemon/src/ws/sync.ts:329-367`; the daemon re-runs
`normalizeIconEmoji` on the wire), and label presets and chrome theme settings live in the
daemon settings store (`packages/protocol/src/ws/settings.ts`), so every attached client
agrees. The client reaches icons through those id-addressed WebSocket verbs only. The CLI has
its own name-or-id control verb for a workspace's icon, `workspace-icon`, plus
`workspace-create`'s `icon` (wire-protocol.md, cli.md §10.9); both run the same check
(`iconRefusal`). Group icons have no control verb and stay a sidebar gesture.

**Live-apply drag model.** Sidebar drags mutate the order state *during* the drag
(live-apply), which as real dispatches would be dozens of
`moveWorkspace/moveWorkspaceToGroup/moveGroup` per drag, spamming persistence and other
clients over the WebSocket. So the client live-applies against a client-local shadow of the
order lists for rendering and commits ONE atomic move (or the bulk move) to the daemon on
release (`packages/client/src/chrome/sidebar-model.ts`). The post-remove-index semantics of
`moveWorkspace(toIndex)` / `moveWorkspaceToGroup(groupID, index)` /
`moveWorkspacesToGroup(ids, groupID, index)` / `moveGroup(toIndex)` are preserved exactly
(remove-then-insert): the shadow's final index IS the post-remove index because the shadow is
built by removing then inserting.

**Menu stability.** Two macOS-app bugs shaped this requirement (issues #124/#227): open
context menus being destroyed by unrelated re-renders (agent status ticks). Kelpi's context
menus are portals with state-independent lifetimes (`packages/client/src/chrome/ContextMenu.tsx`),
which avoids the workaround entirely, and the requirement stands: an open menu/submenu must
survive 1s-cadence status updates in the row beneath it.

**Submenu safe triangle.** Submenus open on hover, and an open submenu must also survive the
pointer travelling into it (issue #279). A submenu hangs from its parent row's top and runs
down past the rows below it, so the straight line to a lower item (a colour near the bottom of
the workspace Color ▸ list) crosses other parent rows. A row entered while a submenu is open
does not switch or close it if the pointer is inside the triangle from its last point on the
submenu's parent row to the submenu's near edge (the right edge of a submenu that flipped left
near the window's edge). The switch is held instead: it happens once the pointer rests, or
stops closing in, for 250ms (`SUBMENU_AIM_GRACE_MS`), or at once when a move leaves the
triangle, and it is dropped when the pointer reaches the submenu or leaves the row. A row
entered from outside the triangle switches immediately, as do the keyboard walk and a click
(which also forget the triangle's apex, so a submenu they open is not aimed at from the last
hover point); a crossed row does not highlight while its switch is held. The cost falls on a
deliberate switch whose move stays inside the triangle: any move aimed at the submenu, and a
move straight down from the right-hand part of the parent row (towards the chevron), where
the triangle is widest, can wait up to 250ms. From the left of the row a straight-down move
leaves the triangle within about 10px and switches at once. Dismissal is unchanged: an outside
press or Escape, never the pointer leaving the menu. Geometry:
`packages/client/src/chrome/safe-triangle.ts`; timing: `useSubmenuAim` in `ContextMenu.tsx`;
real-pointer coverage: `scripts/scenarios/context-menu-safe-triangle.mjs`.

**Focus management.** Keyboard-focus handoff is sequenced deliberately (palette close →
200ms → focus surface; popover row click → focus surface before dismissal; suppression of
focus grabs while sidebar text fields are editing). In the client this collapses to
`element.focus()` ordering, and five rules hold: (a) closing the palette/search always
returns focus to the focused pane; (b) inline editors are never robbed of focus by
re-renders; (c) selecting a pane from tray/status popovers focuses it *after* switching
workspaces; (d) switching workspace hands the caret to the destination's focused pane, and
keeps asking until that pane has mounted, because the switch unmounts the outgoing panes and
mounts the incoming ones - the clicked sidebar row otherwise goes on holding the DOM caret
(issue #74, `handCaretToPaneWhenReady`); (e) a handoff that was declined because a field is
mid-edit is not lost, the pane collects the caret when the field lets go (issue #35).

**Timers to reproduce:** 600ms focused-pane status auto-clear; 750ms resize-overlay
linger; 650ms drag spring-load; 40pt/3pt/15ms drag auto-scroll; 1s pulse animation; 1s
elapsed/clock tickers; 2s system-stat sampling with 60-sample history; 500ms editor
debounces (other subsystem); 0.15s palette transition; ~0.35s spring for sidebar
reorders; 0.22s scroll-reveal; 250ms submenu safe-triangle grace.

**Terminal-surface identity.** The grid's contract — pane DOM/view instances are stable
across every layout mutation, only repositioned, is essential for ghostty-web.
Panes render as absolutely-positioned siblings keyed by pane id, with frames computed from
the layout tree into a flat coordinate space (`packages/core/src/layout/frames.ts`,
`packages/client/src/grid/PaneGrid.tsx`) rather than nested flex containers, so moves/splits
never re-mount a terminal.

**System stats** are sampled by the daemon and streamed to every client
(`packages/protocol/src/ws/stats.ts`, `system-stats` messages, 2s cadence, 60-sample
history); remote/mobile clients therefore show daemon-host stats, which is the more useful
semantic.

**Tray + dock.** The menu-bar item, dock badge, and desktop notifications are Electron
main-process features (`packages/shell/src/status.ts`, `icon.ts`, `notify.ts`); the web-only
client degrades to a favicon badge and the browser notification API
(`packages/client/src/chrome/favicon.ts`). Both keep the waiting-beats-running priority and
theme-colored dots.

**One mark, every surface.** The Dock tile, the menu-bar glyph and the browser tab all
draw the same Kelpi mark: the kelpie head in `core/assets/kelpi-icon.svg`, restated as
path data in `@kelpi/core/icon` and rendered rather than shipped as a binary. The art
lives in core precisely so the browser can draw it too. A client attached over the tailnet
therefore carries the app's identity in its tab, and none of the forms it takes there is a
placeholder glyph or a checked-in image:

- the served document links `/favicon.svg`, `/favicon.png` and `/apple-touch-icon.png`,
  all three printed from that data at build time;
- once the client is running, it replaces the href of *every* `link[rel~="icon"]` with a
  canvas render of the same mark carrying the status dot.

Both raster forms are load-bearing rather than fallbacks. Safari renders no SVG favicon
and re-reads no icon that script swapped in, so on an iPhone `/favicon.png` is the only
icon that ever shows and it is never badged; the mark has to be right without the badge.

Every small render applies the same stroke floor (`KELPIE_MIN_STROKE_FRACTION`: one device
pixel at 16px). The drawing's own hairline is ~1.2% of its square, which at tab size is a
fifth of a pixel, so a form that skipped the floor would render a grey ghost and then
visibly thicken the moment the client mounted.

**Electron equivalents of the macOS-app behaviors:** quit interception with the
flush-then-confirm pipeline (§12.1, `packages/shell/src/quit.ts`); window frame persistence +
off-screen clamping (§1, `window-state.ts`); single instance/window (§1, `main.ts`); Finder
file-open routing (§13, `launch.ts`); the "double-click title bar" preference; the OS emoji
picker, replaced by the sheet's browse grid (§10.5) while the first-grapheme truncation and
emoji validation logic are kept verbatim (`packages/client/src/chrome/icons.tsx`).

**Vibrancy caveat.** Terminal `backgroundOpacity < 1` makes the whole Electron window
transparent to the desktop, and because a `BrowserWindow`'s transparency is fixed at
creation the shell decides it from the config file before the window exists and asks for a
relaunch when the setting crosses 1.0 (§2). A browser tab cannot be transparent, so there the
window is effectively opaque while the non-terminal panes keep their tinted-background
blending (they blend against the chrome, which still looks correct).

**Hex colors are canonical.** All chrome colors are plain sRGB hex and translate to CSS
custom properties directly: `resolve(appearance, system, overrides)` is a pure function
producing a CSS-variable set (`packages/client/src/chrome/theme.ts`,
`ThemeProvider.tsx`), and the two adaptive workspace monochromes (black/white) get their
light/dark variants through the same mechanism.

**Suppression settings** (`confirmQuitWhenActive`, `confirmWorkspaceDeleteWhenActive`)
live in the daemon settings store as `confirm-quit-when-active` and
`confirm-workspace-delete` (`packages/core/src/config/general.ts:15-45`), shared between the
dialog checkboxes and the Settings toggles so they stay in sync across clients. They were
never config keys in the macOS app (it kept them in UserDefaults), so only the literal
`false` turns one off, and the shell migrates its old local `shell-settings.json` quit flag
into the daemon once on first read, keeping the local file as the fallback for a ⌘Q while
the daemon is unreachable (`packages/shell/src/settings.ts`, `quit.ts`).
