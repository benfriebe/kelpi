# Config & Keybindings Subsystem — Behavioral Specification

Implementation this spec describes (TypeScript, current Kelpi):
- `packages/core/src/config/lines.ts`, `general.ts`, `keys.ts`, `actions.ts`, `bindings.ts`,
  `keybinds.ts`, `profiles.ts`, `write.ts`, `chrome.ts`, `themes.ts` (parsers, writers, the
  binding model)
- `packages/core/src/env/merged-env.ts` (profile env resolution and the spawn-time merge)
- `packages/daemon/src/boot/config.ts` + `packages/daemon/src/settings/service.ts` (the daemon
  as config owner: file location, reads, the watcher, write-through, the settings snapshot)
- `packages/shell/src/hotkey.ts` + `packages/shell/src/main.ts` (system-wide global hotkey)
- `packages/shell/src/menu.ts` (the native menu bar)
- `packages/client/src/chrome/keys.ts` (the client's keydown interceptor)
- `packages/client/src/settings/*` (Settings UI surface)
- `packages/daemon/src/handlers/pane/support.ts` + `packages/daemon/src/boot/resume.ts` (env
  injection at PTY spawn)

This document specifies: the `~/.config/kelpi/config` file format and its parser/writer, the
keybinding data model (triggers, actions, the binding map, defaults), keyboard dispatch and
its conditional rules, the system-wide global hotkey, workspace profiles (named env-var sets
injected into PTYs), and the Settings UI that edits all of it.

---

## 1. The config file: `~/.config/kelpi/config`

A single plain-text file, Ghostty-style `key = value` syntax. It is the ONLY Kelpi config
file; the terminal's own appearance keys (`theme`, `background`, `font-*`, …) live in
ghostty's `~/.config/ghostty/config` (see section 13), but this file is the canonical store
for:

- general settings: `focus-follows-mouse`, `focus-follows-mouse-delay`, `theme`,
  `tcp-port`, `global-hotkey`, `global-hotkey-hide-on-repress`, plus the additive keys of
  section 1.2
- keybinding overrides: `keybind = <trigger>=<action>`
- workspace profiles: `profile = <name>:<KEY>=<value>`
- remote daemons: `remote-daemon = <name>:<url>` (section 1.7)

Path resolution: literally `~/.config/kelpi/config` with `~` expanded to `$HOME`
(`packages/daemon/src/boot/config.ts:47-56`). It is NOT XDG-aware beyond that (no
`$XDG_CONFIG_HOME` lookup). `KELPID_CONFIG_PATH` overrides the location for the daemon and
the shell alike (tilde-expanded, then resolved; `packages/shell/src/hotkey.ts:38-50`). It is
a dev/test affordance so a dev daemon or a test never reads the developer's real config. The
pre-rename `~/.config/nex/config` is read by the shell's hotkey loader only until the kelpi
file exists, and is copied (never over an existing file) by `kelpid import`
(`packages/daemon/src/main.ts:895-911`); the daemon itself never reads it. Two sibling
overrides cover the other files the settings service touches: `KELPID_GHOSTTY_CONFIG` names
the ghostty config (`packages/daemon/src/settings/service.ts:75-76`) and
`KELPID_GHOSTTY_THEME_DIRS` replaces the theme search path (section 11).

### 1.1 Line syntax (shared by all parsers)

Every parser walks the file line-by-line (`split on newline`, `parseConfigLines` in
`packages/core/src/config/lines.ts`), and for each line:

1. Trim leading/trailing whitespace.
2. Skip if empty or starts with `#` (comment). Comments must be whole-line; there is no
   inline-comment support (`focus-follows-mouse = true # hi` would parse the value as
   `true # hi` and therefore NOT equal `"true"` — i.e. it disables the setting).
3. Find the FIRST `=`. No `=` → skip the line.
4. `key` = trimmed text before the first `=`; `rawValue` = trimmed text after it.
5. Dispatch on `key`. Unknown keys are silently ignored (forward compatibility).

Values are compared lowercased for general settings, EXCEPT `theme`, which preserves the
original case (theme names are case-sensitive filenames).

When the same key appears multiple times, later lines win (the loop just keeps
overwriting) — except `keybind` and `profile`, which accumulate (see below).

If the file does not exist or is unreadable, every parser returns its defaults / empty
result without error.

### 1.2 General settings

Parsed into this shape (defaults shown):

```ts
interface GeneralSettings {
  focusFollowsMouse: boolean;          // default false
  focusFollowsMouseDelay: number;      // ms, default 100
  theme: string | null;                // default null; original case preserved
  tcpPort: number;                     // default 0 = disabled
  globalHotkey: KeyTrigger | null;     // default null
  globalHotkeyHideOnRepress: boolean;  // default true
}
```

Per-key parse rules:

| key | rule |
|---|---|
| `focus-follows-mouse` | `true` (lowercased) → `true`; anything else → `false` |
| `focus-follows-mouse-delay` | integer; clamped to `max(0, n)`; non-integer values are ignored (keeps prior/default value) |
| `theme` | raw value stored verbatim (case preserved). Consumed at launch: matched by exact string against the built-in terminal theme ids (see section 11); unknown names are ignored |
| `tcp-port` | integer; accepted only if in `1..65535`, else ignored (stays 0/prior) |
| `global-hotkey` | value `none`, `unbind`, or empty → cleared (null). Otherwise parsed as a trigger string (section 3.2); unparseable values are silently ignored (stays null/prior) |
| `global-hotkey-hide-on-repress` | `false` (lowercased) → `false`; ANY other value (incl. garbage) → `true` |

Additive keys (`parseGeneralSettings`, `packages/core/src/config/general.ts:11-208` and
`packages/core/src/config/general.ts:252-372`; `parseChromeSettings`,
`packages/core/src/config/chrome.ts`). These have no pre-port equivalent in the file: the
pre-port app kept them in macOS UserDefaults, which a multi-client daemon has no equivalent
of, so they live in this file so every attached client agrees. Every one of them is writable
through `set-general-setting` (section 1.3; `WS_WRITABLE_GENERAL_KEYS`,
`packages/protocol/src/ws/settings.ts:528-600`):

| key | rule |
|---|---|
| `confirm-workspace-delete` | default true; only the literal `false` (lowercased) disables. The GUI workspace-delete gate (section 4, `close_pane`) |
| `workspace-delete-worktrees` | `ask` (default), `remove` or `keep`; any other value keeps the prior one. What deleting a workspace from a window does with its linked git worktrees: `ask` lists them in the delete dialog (and ⌘W on the last pane raises the gate when there is one to choose), `remove` takes the clean ones Kelpi made without asking, `keep` leaves every one (graft-git.md §8.7). The dialog's "Remember my choice" writes `remove` or `keep` |
| `workspace-delete-branches` | default true; only `false` disables. Also delete a removed worktree's branch when every commit on it is on another branch, a remote-tracking ref or a tag. The dialog's branch checkbox starts from it |
| `open-links-in` | `browser` (default) or `kelpi`; any other value keeps the prior one. Where a ⌘-click on a link in a terminal pane opens it: the system's default browser, or a web pane (see `links-reuse-web-pane`) (#326). A plain click's link menu offers both either way. Settings ▸ General ▸ Links writes it |
| `web-tab-discard-minutes` | `60` (default), any whole number of minutes up to `10080` (a week), or `0` for never; anything else keeps the prior value. A web tab that has been neither on screen nor driven by a verb for this long is discarded: its view is closed and its address, history, scroll position and form values are kept to rebuild it when it is next shown or driven. Tabs playing audio, with dev tools open, with unsaved changes (the page's own `beforeunload`), on screen or held by the shell while the window is hidden, or with a console follower stay loaded. Read by the Electron shell's web host. web-pane.md section 5.3. Settings ▸ General ▸ Web panes ("Unload tabs unused for (minutes)") writes it |
| `links-reuse-web-pane` | `true` (default) or `false`; only the literal `false` turns it off. A link opened in Kelpi (the link menu's "Open in Kelpi", or a ⌘-click with `open-links-in = kelpi`) becomes a new tab of the workspace's web pane (the one used most recently, never a private one), which is shown and focused; with no web pane, or with this off, it splits a web pane to the right of the clicked pane. Settings ▸ General ▸ Links writes it |
| `font-size-scope` | `pane` (default) or `all`; any other value keeps the prior one. What ⌘= / ⌘- / ⌘0 resize over a terminal: the focused pane's own size (`pane`), or the daemon-wide ghostty `font-size` every terminal follows (`all`). Section 7.6. Settings ▸ Appearance ▸ Terminal writes it |
| `confirm-quit-when-active` | default true; only `false` disables. The ⌘Q dialog; both the dialog's "Don't ask again" and Settings write it |
| `auto-detect-repos` | default true; only `false` disables |
| `workspace-pr-status` | default true; only `false` disables. The daemon looks up each workspace's GitHub pull requests with the `gh` CLI and shows their state on the sidebar row and in the inspector (workspace-feature.md section 11). Off, no `gh` process is spawned and every row's PR glyph clears at once. Settings ▸ General ▸ Repositories "Show pull request status" writes it |
| `inherit-group-on-new-workspace` | default true; only `false` disables |
| `expand-group-on-workspace-drop` | default true; only `false` disables |
| `copy-on-select` | default true; only the literal `false` disables. Ghostty's key of the same name: selecting text in a terminal pane (a drag, a double-click's word, a triple-click's line) copies it on release. `false` leaves the selection highlighted for ⌘C (`copy`) to copy. Ghostty's `clipboard` value reads as `true`: a browser has no selection clipboard, so a selection has only ever gone to the system clipboard. Client-side; terminal-surface.md section 12.1. Settings ▸ Workspaces ▸ Panes writes it |
| `middle-click-paste` | default true; only the literal `false` disables. A middle-click in a terminal pane pastes the text last selected in any Kelpi terminal (whether or not `copy-on-select` copied it), or the clipboard when nothing has been selected yet. An application with mouse reporting on gets the click instead; Shift+middle-click pastes there. A Kelpi key (ghostty's middle-click always pastes). Client-side; terminal-surface.md section 12.2. Settings ▸ Workspaces ▸ Panes writes it |
| `clipboard-write` | default false; only the literal `true` enables (the OSC 52 write gate; there is no `clipboard-read` twin, reads are refused outright) |
| `macos-option-as-alt` | default false; only the literal `true` enables. Ghostty's key of the same name, at ghostty's own default: `false` leaves ⌥ to the macOS layout (⌥⇧- types an em dash), `true` reports it as the Alt modifier. Section 7.5; client-side, macOS-only, `true`/`false` only (no `left` / `right`) |
| `worktree-base-path` | stored verbatim, case preserved; a blank value means the shipped default `~/kelpi/worktrees/<repo>` rather than the filesystem root |
| `agent-claude-command`, `agent-codex-command` | defaults `claude` / `codex`; stored as written (trimmed, case preserved, an `=` inside kept), and a blank value means the default. The shell text the DAEMON types into a new workspace's first pane to start that agent (wire-protocol.md §6.3 `start_agent`), so an alias, a wrapper script or extra flags all work (`env FOO=1 claude --model opus`). Read when the launch line is typed, so an edit applies to the next create. A client never sends a command, only the agent kind. The phone's New sheet, starting an agent in a new tab of a workspace that exists (no daemon verb starts one there), types the same command into the tab's shell itself, read from the host's settings, and then hands the prompt to the agent rather than to the shell (docs/phone-ui.md, New). Resume and restart still type their own `claude --resume <id>` / `codex resume <id>` (agent-lifecycle.md §6.1, §6.4); these keys do not reach them yet |
| `new-workspace-agent` | `none` (default), `claude` or `codex` (lowercased); any other value keeps the prior one. The agent the New Workspace sheet preselects. Client-side: a create starts an agent only when its request names one, so `kelpi workspace create` starts nothing without `--agent`. The phone shell's New sheet opens its Agent kind on it (reading `none` as Claude Code, since that kind always starts one), and its Workspace kind (no agent row) ignores it |
| `new-workspace-send-prompt` | default false; only the literal `true` enables. Whether the sheet's "Send immediately" starts checked: the prompt goes on the launch line and is submitted at once, rather than being pasted into the agent's input for the user to edit and submit |
| `new-workspace-placement`, `new-group-placement` | `end-of-list` (default) or `near-selection` (lowercased); anything else ignored |
| `new-tab-opens` | `terminal` (default), `same` or `agent` (lowercased); any other value keeps the prior one. What a new workspace tab opens when the gesture names no kind: ⌥⌘T (`new_tab`), the tab bar's + (shell-ui.md §3.3), File ▸ New Tab and New Tab to the Right. `terminal` is a shell in the workspace's folder (its first repository association's checkout, else the focused pane's directory); `same` is the focused pane's kind (a web pane or a scratchpad as such, anything else a terminal, in the focused shell's directory); `agent` is a terminal in the workspace's folder that starts the agent `new-workspace-agent` names (Claude when it is `none`). Read by the DAEMON when it opens the tab (`workspace-tab-new`, socket-handlers.md §4.17). Settings ▸ Workspaces ▸ Tabs writes it |
| `new-tab-position` | `after-current` (default) or `end` (lowercased); any other value keeps the prior one. Where a new tab goes when the gesture names no place: just after the tab on screen, or at the end of the bar. Under `agent-pane-placement = new-tab` it places an agent's new tab too: just after the agent's own tab, or at the end. Daemon-side. Settings ▸ Workspaces ▸ Tabs writes it |
| `agent-pane-placement` | `own-tab` (default) or `new-tab` (lowercased); any other value keeps the prior one. Where a BACKGROUND `pane-split` / `pane-create` (an agent's `kelpi pane split` or `kelpi pane create` without `--focus`) puts its pane: beside its source in the source's own tab, or as the first pane of a new background tab, unvisited (socket-handlers.md §4.1). A focusing create, and the first pane of an empty workspace, ignore it. Daemon-side. Settings ▸ Workspaces ▸ Tabs writes it |
| chrome and status-bar family | `chrome-appearance`, `chrome-colors`, `sidebar-color-intensity`, `sidebar-avatar-fill`, `sidebar-avatar-stroke`, `sidebar-group-fill`, `sidebar-group-stroke`, `show-system-stats`, `system-stats`, `show-system-stat-graphs`, `sparkline-style`, `sparkline-color`, `sparkline-width`, `search-match-color`, `search-match-text-color`, `search-match-current-color`, `search-match-current-text-color` (parse rules and defaults in `packages/core/src/config/chrome.ts`; shell-ui.md §2, §8.1) |

Example file:

```
# Kelpi config
focus-follows-mouse = true
focus-follows-mouse-delay = 150
theme = Catppuccin Mocha
tcp-port = 19400
global-hotkey = ctrl+alt+space
global-hotkey-hide-on-repress = true

keybind = super+shift+d=split_down
keybind = super+e=unbind

profile = work:CLAUDE_CONFIG_DIR=~/.claude-accounts/work
profile = work:FOO=bar
profile = personal:CLAUDE_CONFIG_DIR=~/.claude-accounts/personal
```

### 1.3 Writing a general setting (`setGeneralSetting(key, value)`)

Used when the user changes a general setting in the Settings UI (WS verb
`set-general-setting`, applied by the daemon's `SettingsService` with the writer in
`packages/core/src/config/write.ts:29`). Behavior:

1. Read the existing file (if any). For each line: if the line's key (text before its first
   `=`, trimmed) equals the target key, replace the entire line with `<key> = <value>`
   (canonical spacing); otherwise keep the line verbatim (comments, blanks, keybinds,
   profiles all preserved byte-for-byte).
   - Edge: if the key appears on multiple lines, EVERY one of those lines is replaced
     with the same new line (duplicates persist as duplicates).
2. If no line matched: strip trailing blank lines, then append `<key> = <value>`.
3. Ensure the output ends with a trailing newline.
4. Create the parent directory if needed; write atomically; re-read the file and broadcast
   the resulting snapshot (the daemon trusts the file, not what it just wrote). An IO
   failure is a `SettingsError` (`could not write …`) returned to the caller as an error
   reply, which the Settings UI surfaces; it is not swallowed
   (`packages/daemon/src/settings/service.ts:485-505`).

Settings written through this path (`WS_WRITABLE_GENERAL_KEYS`,
`packages/protocol/src/ws/settings.ts:528-600`): `focus-follows-mouse`,
`focus-follows-mouse-delay`, `tcp-port`, `global-hotkey` (value = trigger config string, or
`none` when cleared), `global-hotkey-hide-on-repress`, and every additive key of section 1.2,
the four agent keys included (Settings ▸ General ▸ Agents). The daemon refuses a value with a line
break or any other control character (`requireSingleLine`), which is what keeps
`agent-claude-command` / `agent-codex-command` to the one line the daemon types; writing them
grants nothing new, since any client that can write settings can already type into any pane.
Note `theme` is NEVER written to this file by Kelpi: the config `theme` key is a read-only
input (section 11); the terminal theme picked in Settings ▸ Appearance is written to
`~/.config/ghostty/config` instead (`set-ghostty-setting`).

### 1.4 `keybind` lines

```
keybind = <trigger>=<action>
```

Parsing (per matching line, in file order, accumulated into a list of overrides):

1. Line key must be exactly `keybind` (lines are pre-filtered by prefix `keybind` and then
   verified `key == "keybind"` — so e.g. `keybindx = ...` is skipped).
2. The value (`super+shift+d=split_down`) is split at its LAST `=`:
   text before = trigger string, text after = action string. (Last-`=` split is what lets
   the `=` key itself be bound: `keybind = super+==increase_terminal_font_size` →
   trigger `super+=`, action `increase_terminal_font_size`.)
   No `=` in the value → warn + skip.
3. Trigger string parsed per section 3.2; unknown key/modifier → warn + skip line.
4. Action string must be a known `KelpiAction` raw value (section 4) or `unbind`;
   unknown → warn + skip line.

The result is an ordered override list applied ON TOP of the hardcoded defaults
(section 5.2): a trigger mapped to `unbind` removes that trigger; any other action
replaces/adds the trigger→action mapping. Later lines win for the same trigger.

Load-time behavior (daemon `SettingsService`, `packages/daemon/src/settings/service.ts`, at
daemon start and on every change):

```
if config file missing/unreadable -> defaults
overrides = parseKeybindings(file)
if overrides empty -> defaults
else -> defaults.applying(overrides)
```

The daemon WATCHES the file (`packages/daemon/src/settings/watch.ts`: `fs.watch` with a 60 ms
debounce, rename re-attach for editor saves, and a parent-directory watch while the file does
not yet exist) and re-reads it together with `~/.config/ghostty/config` on any change
(`packages/daemon/src/settings/service.ts:397-422`), broadcasting `settings-changed` only when
the resulting snapshot differs. Hand-edits to `keybind` lines therefore apply live in every
attached client; no restart is needed. Settings-UI edits write through the daemon to the file
and arrive back the same way; there is no in-memory map a hand-edit could contradict.

**One chord, two spellings** (#175). A line claiming either `super+=` or `shift+super+=` drops
the other spelling's shipped default, so an `unbind` or a rebind of ⌘+ moves the whole chord
rather than half of it. The rule is derived from the default map and is scoped to two DEFAULT
bindings that share a key code and an action and differ by exactly `shift`; it therefore never
touches an action whose triggers are genuinely different shortcuts (`focus_next_pane`'s ⌘] and
⌥⌘→). Section 7.6 states it in full.

### 1.5 `profile` lines

```
profile = <name>:<KEY>=<value>
```

One environment variable per line. Split rules on the value:

1. Split at the FIRST `:` → profile name (trimmed) | assignment. Missing `:` → warn + skip.
2. Split the assignment at its FIRST `=` → env key (trimmed) | env value (trimmed).
   Missing `=` → warn + skip.
3. Empty name or empty env key → warn + skip.
4. Values MAY contain both `:` and `=` (e.g. `profile = work:URL=http://x:8080/a=b` gives
   key `URL`, value `http://x:8080/a=b`). Names cannot contain `:` or `=` (the first one
   terminates the name / key).
5. Quotes are literal — no stripping, ever.
6. Tilde expansion: a value that is exactly `~` or starts with `~/` is expanded against the
   daemon's `$HOME` (`~user/…` is left verbatim; `expandLeadingTilde`,
   `packages/core/src/config/profiles.ts:25-31`), but only when the caller requests it
   (`expandTilde: true`, the default, together with a `home`; expansion is a no-op without
   one, and the daemon passes `os.homedir()` at boot and per spawn,
   `packages/daemon/src/boot/config.ts:92,106`). The settings snapshot the Settings profile
   editor reads carries the UNEXPANDED parse (`expandTilde: false`) so a UI round-trip never
   rewrites the user's `~` paths in the file. Env resolution at PTY spawn uses the expanding
   parse.

Merge rules: repeated lines with the same profile name merge into one profile; on env-key
collision, the LATER line wins. Profiles are ordered by first appearance in the file
(this order drives the profile pickers).

Result shape:

```ts
interface Profile {
  name: string;
  env: Record<string, string>;
}
// parseProfiles(contents, { expandTilde = true, home }): Profile[]  (order = first appearance)
```

### 1.6 Writing profiles (`writeProfiles(profiles[])`)

Full-replacement write of the profile section (`packages/core/src/config/write.ts:51`,
reached over the WS as `set-profiles`), preserving everything else:

1. Read the existing file; DROP every line whose key is `profile`; keep all other lines
   verbatim. Strip trailing blank lines.
2. Serialize the given profiles: for each profile in ARRAY order, one
   `profile = <name>:<KEY>=<value>` line per env var, env keys sorted alphabetically
   within each profile.
   - A profile whose trimmed name is empty is skipped entirely.
   - Vars with an empty key are skipped.
   - Consequence: a profile needs at least one valid var to survive a round-trip (the
     Settings editor guarantees this by always serializing a `KELPI_PROFILE=<name>` marker
     var — see section 9.5).
3. If any profile lines were produced: append one blank separator line (only when the
   preserved section is non-empty), then the profile lines.
4. Ensure trailing newline; mkdir -p the parent; write atomically; an IO failure is a
   `SettingsError` returned to the caller (section 1.3 step 4). (If both the preserved
   section and profile lines are empty, the file is written empty.)

### 1.7 `remote-daemon` lines — multi-daemon groups

`remote-daemon = <name>:<url>` registers ANOTHER kelpi daemon this client may attach to.
The value splits at its FIRST `:` (the name — therefore colon-free); the remainder is the
URL verbatim, which is exactly the pairing URL the other daemon's Settings ▸ Remote hands
out (`https://host[:port]/?token=kd_…` — origin plus per-device credential in one string).
Merge rules are `profile`'s: repeated names, the LATER line wins; order is first
appearance. Writing is `writeRemoteDaemons` — `writeProfiles`' twin, full-replacement with
every unrelated line preserved — reached over the WS as `set-remote-daemons`
(`setProfiles`' twin; names must be non-blank and colon-free, URLs non-blank).

Navigation trust is opt-in per saved host. Settings ▸ Remote's **Trust plugins with navigation**
checkbox persists `remote-daemon-navigation-trust = <name>:<url>` beside the corresponding
`remote-daemon` line. Both the name and complete pairing URL must match; an old grant does not
trust a replacement endpoint. The full-replacement writer removes obsolete grants along with
host records. `remoteDaemons` entries and `set-remote-daemons` accept the optional boolean
`trustedForNavigation`; only `true` grants access, omission/false clears it, and non-booleans
are rejected on writes. The permission lets that host's plugin views read/watch and select
this window's navigation, without granting chrome or shared window UI access.

The registry rides the settings snapshot (`remoteDaemons`, additive — older daemons omit
it and the hydrator fills `[]`). The client builds one full runtime per entry — its own
connection, command RPC, PTY streams and store mirror (`app/remote-daemons.ts`) — and:

- the sidebar renders each remote daemon as a trailing section (name, connection dot, its
  workspaces; `RemoteDaemonSections` through the Sidebar's `trailingSections` slot);
- selecting a remote workspace swaps the workspace area to `RemoteWorkspaceView`: the same
  grid + terminal surfaces, fed by the REMOTE runtime, with focus/split/close/rename/zoom
  and divider drags routed to the remote daemon's commands. That grid reads
  `focus-follows-mouse` (with its delay) and the `~` home off the REMOTE daemon's own
  handshake, so both describe the daemon whose panes are on screen, while appearance and
  the terminal theme stay the local window's (#216). Content and web panes render
  an honest placeholder there (staged); while a remote workspace is showing, the LOCAL
  pane keymap stands down (`hasActiveWorkspace` answers false) so a ⌘D cannot split the
  hidden local workspace. The title bar draws that workspace's tabs, and the "Tabs" actions
  (section 4) act on it over its daemon's connection, menu rows included (shell-ui.md §3.3,
  `packages/client/src/app/remote-tabs.ts`);
- the New Group sheet gains a "Runs on" picker (rendered only when the registry is
  non-empty, defaulting to "This Mac"): choosing a remote creates the group ON that daemon
  over its own connection — no local row exists;
- Settings ▸ Remote's "Daemons" card manages the registry (add by pasting a pairing URL,
  remove; rows elide the token). The credential lives in the config file only — never in
  localStorage — with the same same-UID trust the run dir has.

#### Remote workspace reorder gesture (#237)

A left-button drag past five vertical pixels may reorder a remote workspace within its
current top-level list or group. Release on the upper/lower half of a visible sibling row
to insert before/after it. Headers, blank space, other groups, other hosts, and the local
list are not drop targets. Top-level command indices include intervening group slots.
The command uses that remote runtime; daemon persistence and snapshot/delta echoes supply
the rendered order for all connected clients, without an optimistic local reorder.

Escape, pointer cancellation, loss of the held button, window blur/hidden state, recovery,
host collapse, and component teardown cancel the gesture. A remote disconnect, source
removal/reparenting, group collapse, or changed source-container order also cancels it;
unrelated snapshots do not. Membership is checked again against the live mirror at release.
An ordinary click still selects the workspace; a completed drag suppresses its trailing click.

---

## 2. Data model summary (TS shapes)

```ts
// A key combination. Matching is by PHYSICAL KEY (macOS virtual keyCode), except that a
// punctuation key's chord follows the character it types (section 3.1, #245). Clients map
// `KeyboardEvent.code` onto the same codes (`CODE_TO_KEY_CODE`, packages/client/src/chrome/keys.ts).
interface KeyTrigger {
  keyCode: number;      // macOS virtual key code (see table, section 3.4)
  modifiers: ModSet;    // set of "super" | "shift" | "alt" | "ctrl"
}

type KelpiActionId = string;  // one of the 80 raw values in section 4, or "unbind"

// trigger -> action dictionary. One action per trigger; an action may own
// multiple triggers.
type KeyBindingMap = Map<KeyTriggerKey, KelpiActionId>;

interface ConfigHotkeyState {
  keybindings: KeyBindingMap;               // starts = defaults
  focusFollowsMouse: boolean;               // false
  focusFollowsMouseDelay: number;           // 100 (ms)
  tcpPort: number;                          // 0 = off
  tcpPortError: string | null;              // "Port N is unavailable"
  globalHotkey: KeyTrigger | null;
  globalHotkeyHideOnRepress: boolean;       // true
  globalHotkeyRegistrationError: string | null;
  // derived: collision of globalHotkey with an in-app binding (section 8.5)
  globalHotkeyConflictWithInApp: Conflict | null;
}
```

In Kelpi this state is split across processes rather than held in one reducer: the daemon's
settings snapshot (`WsSettingsSnapshot`, `packages/protocol/src/ws/settings.ts`) carries the
`keybind` lines and the general settings to every attached client and is rebuilt from the
file on every change (section 1.4); `globalHotkeyRegistrationError` is the `error` of the
shell's `hotkey-status` report (section 8.4); `tcpPortError` is derived client-side from
`welcome.transport.tcp` (section 12); and `globalHotkeyConflictWithInApp` is computed
client-side from the current map and hotkey (`inAppConflict`,
`packages/client/src/settings/GlobalHotkeySection.tsx`).

---

## 3. KeyTrigger: encoding, parsing, serialization

### 3.1 Normalization / matching

A trigger is `(keyCode, modifierSet)`. When constructing a trigger from a real key event,
and when matching an event against a trigger, the following modifier-like flags are
ALWAYS stripped and never distinguish triggers:

- `numericPad` and `function` — so arrow keys (which carry these flags on macOS) match
  cleanly against user-written triggers like `super+left`.
- `capsLock` — a binding must fire regardless of Caps Lock state (AppKit menu shortcuts
  ignore it; VNC servers synthesize uppercase by wrapping keypresses in CapsLock
  toggles).

Only `command`(super)/`shift`/`option`(alt)/`control` participate. Matching is EXACT set
equality of the remaining modifiers plus keyCode equality — `super+d` does not fire on
`super+shift+d`. In the client this falls out of `modifiersFromEvent`
(`packages/client/src/chrome/keys.ts`), which reads only `ctrlKey`/`altKey`/`shiftKey`/
`metaKey`; Caps Lock, Num Lock and fn state never enter the trigger, and a key whose
`KeyboardEvent.code` has no config-file name yields no trigger at all.

Hash/equality key: `(keyCode, modifierBits)`.

#### Which key a chord is (#245)

The key is the PHYSICAL key (`KeyboardEvent.code`), with one exception: a key in a punctuation
position is matched by the **character it typed**, when that character belongs to one of the
character keys. The character is translated to the US keystroke that types it, so the map's
vocabulary does not change, and a German ⌘+ is `shift+super+=`, the shipped twin of `super+=`.

| | |
|---|---|
| Source keys (the character may decide) | `Equal Minus BracketLeft BracketRight Semicolon Quote Backquote Comma Period Slash Backslash` |
| Character keys (what a character can name) | `=` `-` `;` `'` `` ` `` `,` `.` `/` `\` and their shifted characters `+` `_` `:` `"` `~` `<` `>` `?` `\|` |
| Positional, always | letters, digits, `[` and `]`, Return, Tab, Space, Escape, Delete, arrows, F-keys, the keypad |

It applies only when all of these hold, and otherwise the physical key decides, with Shift as held:

- ⌥ is not held. ⌥ (and AltGr, which is ⌃⌥ off mac) chooses another character layer, so
  translating its character and also keeping the held ⌥ would count the modifier twice;
- `key` is a single character in the table above. A dead key, `Unidentified`, a non-Latin
  character (`ü`, `ß`, `ю`) or no `key` at all (a replayed chord) leaves the physical key;
- that character's US key is a DIFFERENT key from the one pressed. This is what leaves a US
  keyboard exactly as it was, held Shift included, and also any engine that reports the
  unshifted character under ⌘⇧.

When it applies, Shift is the US keystroke's own (`+` has it, `-` does not): the layout spent
the held Shift choosing the character. The brackets are positional because `[` / `]` name a place
beside each other (focus previous / next pane) rather than a character. The letters and digits
are positional because the AZERTY digit row types `&` `é` `"` and must still switch workspaces.

Every ⌥ chord is therefore a physical-key chord, which is what keeps the workspace tab chords of
section 4 (`alt+super+[` / `alt+super+]`, `alt+super+1`…`9`) on the same keys on every layout:
on German, ⌥⌘ on the `+` key (`BracketRight`) is `next_tab` and ⌥⌘ on the `ü` key
(`BracketLeft`) is `previous_tab`.

| layout | key pressed | before #245 | now |
|---|---|---|---|
| German | ⌘ on the `+` key (`BracketRight`) | ⌘] focus next pane | ⌘+ increase text size |
| German | ⌘ on the `-` key (`Slash`) | ⌘/ opened Help | ⌘- decrease text size |
| German | ⌘ on the `ü` key (`BracketLeft`) | ⌘[ focus previous pane | unchanged |
| Swedish / Nordic | ⌘ on the `+` key (`Minus`) | ⌘- decrease | ⌘+ increase |
| French Mac | ⌘ on the `-` key (`Equal`) | ⌘= increase | ⌘- decrease |
| French AZERTY | ⌘ on the `&`/`1` key (`Digit1`) | workspace 1 | unchanged |

One function owns the rule, `@kelpi/core/config` ▸ `layout.ts` (`chordKeyIdentity`), and every
place that turns a keystroke into a chord applies it: the window dispatcher and everything built
on `triggerFromEvent` (the remote terminal and browser seams, the Settings recorder, the web-pane
priority layer of section 7.3), the ⌘, and ⌘/ listeners, plugin command shortcuts, the preview
frame's chord relay (its injected script carries the two tables as JSON) and the shell's
web-page relay, which forwards the TRANSLATED key so the client's code-only replay agrees.

Known limits:

- On German, the `]` position now types text size, so `focus_next_pane` is reachable there
  through ⌥⌘→ (German `]` is ⌥6, and ⌥⌘6 is `alt+super+6`, which is `go_to_tab_6`).
- On Dvorak (not "Dvorak - QWERTY ⌘"), the physical `[` and `]` keys type `/` and `=`, so ⌘ on
  them is Help and increase, and the pane-focus brackets are reachable through ⌥⌘← / ⌥⌘→.
- A physical key whose character translates elsewhere cannot be bound by its position any more,
  and the recorder records the character's chord.
- A character key's character typed on a LETTER or DIGIT key (French AZERTY types `,` on the M
  key and `;` on the Comma key) is not translated, so a chord on that character is reached only
  through its US position's character, if the layout has it on a punctuation key. ⌘, (Settings)
  is the exception: its listener also accepts any key that typed `,`, as a macOS menu would.
- `IntlBackslash` (the ISO key beside left Shift) is not a source key.
- Help and Settings ▸ Keybindings still label chords with the US key (⌘= for increase).
- Plugin iframes and presenter frames claim chords by physical key, through the plugin SDK.
- The macOS application menu matches its own shortcuts by character, so a menu row displaying
  ⌘- (section 7.6) now meets German ⌘- exactly as it already met US ⌘-.

### 3.2 Parsing a trigger string (`KeyTrigger.parse`)

`parseKeyTrigger` in `packages/core/src/config/keys.ts`, shared by the daemon, the shell and
the client. Input examples: `"super+shift+d"`, `"ctrl+alt+space"`, `"escape"`, `"super+="`.

Algorithm:

```
s = input.lowercased()
parts = s.split("+", dropping empty parts)     // "super+=" -> ["super", "="]
if parts empty -> null
keyName = parts.last
modifierNames = parts[0..last)
keyCode = keyNameToCode[keyName]  ?? return null
flags = {}
for m in modifierNames:
  flag = modifierNameToFlag[m]    ?? return null
  flags.insert(flag)
return { keyCode, flags }
```

Notes:
- Case-insensitive (whole string lowercased first).
- The literal `+` key is not representable (splitting on `+` consumes it), and `+` is not
  in the key table anyway.
- Zero-modifier triggers are legal from the config file (e.g. `keybind = escape=close_search`
  is the shipped default for Escape). The Settings recorder additionally REQUIRES a
  modifier except for Escape and F1–F12 (section 13.2), but the file format does not.

Modifier name aliases (all map into the 4-flag set):

| names | flag |
|---|---|
| `super`, `cmd`, `command` | command (⌘) |
| `ctrl`, `control` | control (⌃) |
| `alt`, `opt`, `option` | option (⌥) |
| `shift` | shift (⇧) |

### 3.3 Serialization

Two output formats:

**Config string** (`configString`; `keyTriggerConfigString` and `KEY_CODE_TO_CONFIG_NAME`,
`packages/core/src/config/keys.ts:53-73`): what gets written to the file. Modifiers in the
fixed order `ctrl`, `alt`, `shift`, `super`, joined with `+`, then the key name:

- printable keys use their character (`d`, `1`, `[`, `=`, `-`, `;`, `'`, `` ` ``, `,`,
  `.`, `/`, `\`). Note that the last seven are written as characters the PARSER does not
  accept (it knows only `semicolon`, `quote`, `backquote`/`grave`, `comma`, `period`,
  `slash`, `backslash`; `KEY_NAME_TO_CODE`, `keys.ts:45-48`), so a binding on one of those
  keys does not survive a Settings-driven rewrite of the keybind section: `ctrl+semicolon`
  serializes as `ctrl+;`, which `parseKeyTrigger` rejects, and the line is dropped on the
  next write. Quirk preserved on purpose (Compatibility rationale, item 1).
- named keys use: `return`, `tab`, `escape`, `delete`, `space`, `forward_delete`,
  `left`, `right`, `down`, `up`, `f1`…`f12`
- unknown keyCode serializes as `unknown` (will not re-parse; effectively lost on
  round-trip)

Example: ⌘⇧D → `shift+super+d`. ⌃⌥Space → `ctrl+alt+space`.

Note the asymmetry: the parser accepts many aliases (`cmd`, `command`, `opt`, `enter`,
`esc`, `backspace`, `one`…`zero`, `open_bracket`, `equals`, …) but the writer always
emits the canonical names above. Round-trip through the Settings UI therefore normalizes
alias spellings.

**Display string** (`displayString`; `keyTriggerDisplayString`, `MODIFIER_DISPLAY_ORDER`,
`packages/core/src/config/keys.ts:84-119`): for UI. macOS symbol order `⌃ ⌥ ⇧ ⌘`
concatenated (no separator), then the key: uppercased character, or display name (`Return`,
`Tab`, `Esc`, `Delete`, `Space`, `Fwd Del`, `←`, `→`, `↓`, `↑`, `F1`…`F12`), or `?` for
unknown. Example: the chord ⌘⇧D renders as `⇧⌘D`; ⌃⌥Space renders as `⌃⌥Space`.

**The one-chord hint prefers the unshifted spelling** (#175). Where an action holds both halves
of a two-spelling chord (`super+=` and `shift+super+=`, section 7.6), the single chord a Help row,
a palette entry or a menu row shows is the unshifted one, even though the shifted spelling sorts
first by config string. Display only, scoped to that same-key ±shift pair, and shared by every
reader through `displayTriggerForAction` so a menu glyph and a Help row cannot disagree. The full
trigger list is untouched: Settings ▸ Keybindings shows every chip.

### 3.4 Complete key-name → macOS keyCode table

(These are the ANSI-layout macOS virtual key codes; parsing accepts every name below;
`KEY_NAME_TO_CODE` in `packages/core/src/config/keys.ts`. The client maps
`KeyboardEvent.code` onto the same codes, `CODE_TO_KEY_CODE` in
`packages/client/src/chrome/keys.ts`, so a trigger parsed from the file and one built from a
DOM event share one identity; the codes never appear on the wire or in storage, only the
names do.)

Letters: `a`=0 `b`=11 `c`=8 `d`=2 `e`=14 `f`=3 `g`=5 `h`=4 `i`=34 `j`=38 `k`=40 `l`=37
`m`=46 `n`=45 `o`=31 `p`=35 `q`=12 `r`=15 `s`=1 `t`=17 `u`=32 `v`=9 `w`=13 `x`=7 `y`=16
`z`=6

Digits (both spellings): `1`/`one`=18 `2`/`two`=19 `3`/`three`=20 `4`/`four`=21
`5`/`five`=23 `6`/`six`=22 `7`/`seven`=26 `8`/`eight`=28 `9`/`nine`=25 `0`/`zero`=29

Special: `return`/`enter`=36 `tab`=48 `escape`/`esc`=53 `space`=49
`delete`/`backspace`=51 `forward_delete`=117

Arrows: `left`=123 `right`=124 `down`=125 `up`=126

Punctuation: `[`/`open_bracket`=33 `]`/`close_bracket`=30 `semicolon`=41 `quote`=39
`backquote`/`grave`=50 `comma`=43 `period`=47 `slash`=44 `backslash`=42
`-`/`minus`=27 `=`/`equal`/`equals`=24

Function keys: `f1`=122 `f2`=120 `f3`=99 `f4`=118 `f5`=96 `f6`=97 `f7`=98 `f8`=100
`f9`=101 `f10`=109 `f11`=103 `f12`=111

Reverse (keyCode → printable char, used by both serializers): the exact inverse of the
letters/digits/punctuation rows above (e.g. 41→`;` 39→`'` 50→`` ` `` 43→`,` 47→`.`
44→`/` 42→`\`).

### 3.5 Platform semantics: `super` is the primary chord modifier

`super` names the platform's PRIMARY chord modifier, not a physical key: ⌘ on macOS,
**Ctrl on Windows and Linux**. The shell's Electron accelerators have always applied this
rule (`acceleratorForTrigger` spells `super` as `CommandOrControl`); the client's DOM
matcher applies the same rule by **canonicalization**
(`canonicalTriggerForPlatform` / `canonicalKeyBindingsForPlatform`):

- On a mac-like platform the map is untouched.
- On a Ctrl-primary platform (`macLikePlatform` answers false for `Win*`, `Linux*`, and
  the BSDs; the empty/unknown strings a test DOM reports stay mac), every trigger's
  `super` is rewritten to `ctrl` (deduped, `MODIFIER_ORDER`ed) before the map is keyed.
  `super+d=split_right` therefore fires on Ctrl+D there, one config file works on every
  platform, and the physical Super/Win key — which the OS largely owns — matches nothing.
- When canonicalization makes two triggers identical (both `super+x` and `ctrl+x`
  bound), the LAST one in map order wins. Overrides are applied after defaults, so a
  user's explicit `ctrl+x` line beats a shipped `super+x` default deterministically.

**AltGr is text, never a chord.** Windows reports AltGr as Ctrl+Alt, so on a Ctrl-primary
platform a `super+alt` default (the tab chords: ⌥⌘T, ⌥⌘W, ⌥⌘[ / ⌥⌘], ⌥⌘1 to ⌥⌘9) would
otherwise fire whenever a Czech user types `|` (AltGr+W) or a German one types `{ [ ]`
(AltGr+7, 8, 9). The client dispatcher skips a keystroke whose AltGraph modifier state is set,
and, as a backstop, a letter or digit key that typed a symbol under Ctrl+Alt
(`typesAltGraphText` in `packages/client/src/chrome/keys.ts`). A real Ctrl+Alt chord still
fires, a symbol key's included (US Ctrl+Alt+[ is Previous Tab). Linux desktops that reserve a
Ctrl+Alt chord (GNOME opens a terminal on Ctrl+Alt+T) take it before Kelpi sees it; rebind
`new_tab` there.

Display follows the platform too (`keyTriggerDisplayStringForPlatform`): the §3.3 glyph
form (`⇧⌘D`) on macOS, `+`-joined text names (`Ctrl+Shift+D`, `MODIFIER_TEXT_NAMES`, in
`MODIFIER_DISPLAY_ORDER`) elsewhere. The config-file serialization (§3.3 `configString`)
is platform-independent and always spells what the user wrote.

---

## 4. KelpiAction: the complete action list

80 bindable actions + the pseudo-action `unbind` (config-file only; removes a default
trigger, never appears in UI lists). `KELPI_ACTIONS` and `MENU_BAR_ACTIONS` in
`packages/core/src/config/actions.ts`; the handlers are the `keyActions` table in
`packages/client/src/App.tsx`.

Legend:
- **Layer**: `menu` = one of the 25 `MENU_BAR_ACTIONS` (section 7.1: carried by the shell's
  native menu, and the only actions the client dispatcher fires while a chrome text field has
  focus), `monitor` = dispatched only by the client's keydown interceptor (section 7.2).
- **Condition** — extra runtime condition in the monitor before the action fires; when the
  condition fails the keystroke is NOT consumed and falls through (usually to the
  terminal).
- Actions listed with default `unbound` ship UNBOUND (19 of them): `open_diff`,
  `toggle_sync_input`, the three `*_markdown_font_size` actions (#175 spent ⌘= / ⌘- / ⌘0 on
  the terminal set; see section 7.6), the three single-band toggles `toggle_toolbar`,
  `toggle_status_bar` and `toggle_bottom_panel` (section 7.7), and all 11 `web_*` per-pane
  actions.

### Category "Pane Management" (visible in Settings)

| raw value | display name | default | layer | condition / effect |
|---|---|---|---|---|
| `split_right` | Split Right | ⌘D | monitor | split focused pane horizontally |
| `split_down` | Split Down | ⌘⇧D | monitor | split focused pane vertically |
| `close_pane` | Close Pane | ⌘W | monitor | needs a focused pane. If it's the LAST pane in the workspace: runs the workspace-delete gate (confirmation dialog when the workspace has active agents and the "confirm delete" setting is on) and deletes the whole workspace; consume either way. Otherwise closes the focused pane |
| `reopen_closed_pane` | Reopen Closed Pane | ⌘⇧T | monitor | unconditional |
| `toggle_zoom` | Toggle Zoom | ⌘⇧Return | monitor | unconditional |
| `cycle_layout` | Cycle Layout | ⌘⇧Space | monitor | unconditional |
| `move_pane_left` | Move Pane Left | ⌃⇧← | monitor | unconditional |
| `move_pane_right` | Move Pane Right | ⌃⇧→ | monitor | unconditional |
| `move_pane_up` | Move Pane Up | ⌃⇧↑ | monitor | unconditional |
| `move_pane_down` | Move Pane Down | ⌃⇧↓ | monitor | unconditional |
| `create_scratchpad` | New Scratchpad | ⌘⇧N | monitor | unconditional |
| `toggle_sync_input` | Toggle Synchronise Input | unbound | monitor | toggles workspace-wide input sync |
| `open_web_pane` | Open Web Pane | ⌘⇧O | menu | opens a fresh web pane with a blank URL, URL bar focused |

### Category "Navigation" (visible)

| raw value | display name | default | layer | condition |
|---|---|---|---|---|
| `focus_next_pane` | Focus Next Pane | ⌘] and ⌘⌥→ | monitor | unconditional |
| `focus_previous_pane` | Focus Previous Pane | ⌘[ and ⌘⌥← | monitor | unconditional |
| `command_palette` | Command Palette | ⌘P | menu | toggles the palette |

### Category "Workspaces" (visible)

| raw value | display name | default | layer |
|---|---|---|---|
| `new_workspace` | New Workspace | ⌘N | menu |
| `next_workspace` | Next Workspace | ⌘⌥↓ | monitor |
| `previous_workspace` | Previous Workspace | ⌘⌥↑ | monitor |
| `next_recent_workspace` | Next Recent Workspace | ⌃Tab | monitor (hold-and-release gesture, §7.8) |
| `previous_recent_workspace` | Previous Recent Workspace | ⌃⇧Tab | monitor (hold-and-release gesture, §7.8) |
| `rename_workspace` | Rename Workspace | ⌘⇧R | monitor (begins inline rename of active workspace) |
| `new_group` | New Group | ⌘⇧G | menu (creates group with unique placeholder name "New Group"/"New Group 2"/… and enters inline rename) |
| `switch_to_workspace_1`…`switch_to_workspace_9` | Switch to Workspace N | ⌘1…⌘9 | menu (switches by sidebar index 0–8) |

### Category "Tabs" (visible)

The tabs of the workspace in the pane area (workspace-feature.md §12, shell-ui.md §3.3), a
paired daemon's included (section 1.7), not a web pane's,
which are the `web_tab_*` actions and section 7.3's ⌘T / ⌘⇧[ / ⌘⇧]. All of them are on ⌥⌘
because those chords, and ⌘1…⌘9, were taken. A web page hands them to the window like its
other claimed chords, with one exception: a tab chord the window could not use stays with the
page, because the shell takes a chord from a page before the window is asked. So ⌥⌘N past the
last tab, and ⌥⌘[, ⌥⌘] and ⌥⌘W while the workspace has one tab, reach the page (a document
editor's heading shortcuts, an editor's folding). The window tells its shell how many tabs it
draws (`window-tabs`, on every connect and every change); the shell greys Close Tab and Show
Next / Previous Tab with one tab, which also frees their accelerators, and its web relay
(`shell/src/webhost/keys.ts`, `tabChordNeeds`) hands the rest back.

| raw value | display name | default | layer | condition / effect |
|---|---|---|---|---|
| `new_tab` | New Tab | ⌥⌘T | menu | opens a tab of the `new-tab-opens` kind where `new-tab-position` puts it (section 1.2), and shows it |
| `close_tab` | Close Tab | ⌥⌘W | menu | closes the tab on screen and every pane in it (each one reopenable with ⌘⇧T); falls through when it is the workspace's only tab |
| `next_tab` | Next Tab | ⌥⌘] | menu | shows the next tab, wrapping; falls through when there is one tab |
| `previous_tab` | Previous Tab | ⌥⌘[ | menu | the previous tab, wrapping; same condition |
| `move_pane_to_new_tab` | Move Pane to New Tab | ⇧⌥⌘T | menu | takes the focused pane out into a new tab just after its own, and shows it; falls through when the pane is alone in the tab on screen |
| `go_to_tab_1`…`go_to_tab_9` | Go to Tab N | ⌥⌘1…⌥⌘9 | monitor | shows the Nth tab in bar order; falls through when there is no Nth tab |

### Category "View" (visible)

| raw value | display name | default | layer |
|---|---|---|---|
| `toggle_sidebar` | Toggle Sidebar | ⌘⇧S | menu |
| `toggle_inspector` | Toggle Inspector | ⌘I | menu |
| `toggle_zen_mode` | Toggle Zen Mode | ⌃⌘Return | menu (section 7.7; also fires with no local workspace displayed) |
| `toggle_toolbar` | Toggle Toolbar | unbound | menu (section 7.7) |
| `toggle_status_bar` | Toggle Status Bar | unbound | menu (section 7.7) |
| `toggle_bottom_panel` | Toggle Bottom Panel | unbound | menu (section 7.7; falls through while no view is selected for the bottom panel) |

### Category "Files" (visible)

| raw value | display name | default | layer | condition |
|---|---|---|---|---|
| `open_file` | Preview Markdown | ⌘O | menu | opens the native file picker (File ▸ Open…, title "Open File") with "Markdown, CSV and Images", "Markdown", "CSV" and "Images" filters; a `.csv`/`.tsv` opens a csv table pane (issue #324, csv-pane.md §2), an image an image pane (content-panes.md §12) |
| `toggle_markdown_edit` | Toggle Markdown Edit | ⌘E | monitor | only when focused pane is a markdown pane, or a csv pane (grid vs raw text, offered up to 2 MiB; csv-pane.md §6.7); else falls through |
| `increase_markdown_font_size` | Increase Markdown Font Size | unbound | monitor | only when focused pane is markdown AND not in edit mode; else falls through. Ships UNBOUND since #175: ⌘= / ⌘- / ⌘0 are the Terminal rows below, and those offer a focused preview this same font size first, so the preview's behaviour on the three chords is unchanged (section 7.6) |
| `decrease_markdown_font_size` | Decrease Markdown Font Size | unbound | monitor | same condition, same note |
| `reset_markdown_font_size` | Reset Markdown Font Size | unbound | monitor | same condition, same note |
| `open_diff` | Open Diff | unbound | monitor | needs a focused pane; opens a diff pane for that pane's working directory |

### Category "Search" (visible)

| raw value | display name | default | layer | condition |
|---|---|---|---|---|
| `toggle_search` | Toggle Search | ⌘F | monitor | unconditional |
| `close_search` | Close Search | Escape (no modifiers) | monitor | only when a pane search is active in the workspace; else falls through (Escape reaches the terminal) |

### Category "Clipboard" (visible)

| raw value | display name | default | layer | condition |
|---|---|---|---|---|
| `copy` | Copy | ⌘C | monitor | only when the focused pane has a live terminal renderer AND its selection is non-empty; else falls through (to the Edit menu's Copy, or to nothing) |
| `paste` | Paste | ⌘V | monitor | only when the focused pane has a live terminal renderer; else falls through (to the Edit menu's Paste) |

Both are Kelpi's own rather than the shell's `{ role: 'editMenu' }` alone, for two reasons
(#81, #80). The Edit menu's Copy copies the DOM selection, and a terminal pane's DOM selection
is the engine's hidden textarea, which is always empty: ⌘C therefore left the clipboard holding
its previous contents and the next ⌘V pasted the old text. And an unbound ⌘ chord reaches the
pane's kitty interceptor, which encoded it (terminal-surface.md section 10.2.1); a BOUND chord
is consumed by the dispatcher in the window capture phase and never gets there.

The Edit menu keeps both roles and stays the fallback: whenever the condition fails the chord is
not consumed, so a chrome text field, a markdown editor, a diff pane and a web page all keep the
native Copy and Paste. Nothing double-fires, because the page consumes the chord first (section
7.1's ordering, `packages/shell/src/menu.ts`); an Edit-menu Copy that also ran would overwrite
what the `copy` action just wrote, which is exactly what the live scenario asserts it does not.

`copy` on an EMPTY selection declines rather than sending `0x03`: mouse reporting clears the
selection on every press (terminal-surface.md section 12.1), so an agent pane meets that case
constantly, and a ⌘C that sometimes interrupted the agent would be worse than the bug being
fixed. ⌃C is the interrupt and is untouched.

### Category "Terminal" (visible)

| raw value | display name | default | layer | condition / effect |
|---|---|---|---|---|
| `kill_line_backward` | Delete to Line Start | ⌘⌫ | monitor | writes `0x15` (⌃U) to the focused terminal pane; falls through when the focused pane has no terminal renderer |
| `move_to_line_start` | Move to Line Start | ⌘← | monitor | writes `0x01` (⌃A); same condition |
| `move_to_line_end` | Move to Line End | ⌘→ | monitor | writes `0x05` (⌃E); same condition |
| `clear_screen` | Clear Screen | ⌘K | monitor | Ghostty's darwin `clear_screen`: the daemon clears the focused terminal pane's screen and scrollback in its output stream, so every viewer agrees (wire-protocol.md `pane-clear`); with the pane's shell at its prompt the shell is also sent `0x0c` (⌃L) to redraw the prompt at the top; otherwise the rows above the cursor are removed and the cursor's row becomes the top row. On the alternate screen nothing is cleared: on macOS the chord is taken and does nothing (Ghostty's encoder writes nothing for a ⌘ chord, where Kelpi's would type `k`), and it falls through when the app has negotiated the kitty keyboard protocol or off macOS, where it is Ctrl+K. Falls through when the focused pane has no terminal renderer |
| `increase_terminal_font_size` | Increase Terminal Text Size | ⌘= and ⌘⇧= (one chord, two spellings; the keypad's `+` too) | monitor | under `font-size-scope = pane` (the default), steps the FOCUSED terminal pane's own size up one point, clamped to 32, and falls through when the focused pane is not a terminal; under `all`, steps the DAEMON-WIDE ghostty `font-size` up by the Appearance row's own step, clamped to its maximum. A focused markdown preview gets its own font size instead either way (section 7.6) |
| `decrease_terminal_font_size` | Decrease Terminal Text Size | ⌘- (the keypad's `-` too) | monitor | the same, down, clamped to 8 |
| `reset_terminal_font_size` | Reset Terminal Text Size | ⌘0 (the keypad's `0` too) | monitor | `pane`: drops the focused pane's own size, so it follows the Font size row again; `all`: writes the Appearance row's shipped default (13) |

**Ghostty's macOS defaults, matched exactly** (#82). `ghostty-org/ghostty`,
`src/config/Config.zig:7315-7334`, darwin branch of `Keybinds.init`, under the comment "Natural
text editing keybinds": `super+arrow_right` -> `text: "\x05"`, `super+arrow_left` ->
`text: "\x01"`, `super+backspace` -> `text: "\x15"`. The same block also ships
`alt+arrow_left` -> `esc: "b"` and `alt+arrow_right` -> `esc: "f"`; those are Option chords, not
the ⌘ set #82 is about, and are deliberately not shipped here.

**Why three named actions rather than a `text:` payload.** Ghostty spells these as text
bindings. Kelpi's grammar cannot: a `keybind` value is split at its last `=` and the right side
must be a known `KelpiAction` (section 1.4). Adding a payload would change the parser, the
config writer's diff algorithm (section 5.3), the Settings recorder and the action vocabulary,
for three chords. Named actions cost one line each and keep every existing mechanism: they can
be rebound, unbound, listed in Settings and shown in the Help overlay.

**Why bindings rather than a terminal-encoder rule.** Two reasons, and the second is Ghostty's
own. A bound chord is consumed by the client's window-level dispatcher before the pane's
capture-phase kitty interceptor runs, so the mapping sits above the kitty layer and an
application that negotiated the protocol still gets `0x15` rather than `CSI 127;9u`. And
`unbind` has to be able to reach it: Config.zig:7315-7319 says "This forces these keys to go
back to legacy encoding (not fixterms) [...] If people want to get back to the fixterm encoding
they can set the keybinds to `unbind`." With `keybind = super+backspace=unbind` in the config
file, ⌘Backspace is unclaimed again and terminal-surface.md section 10.2 encodes it as before.

Inside a **web pane** all three stay with the page (`packages/shell/src/webhost/keys.ts`
`PAGE_OWNED_ACTIONS`): ⌘⌫ is macOS's own delete-to-line-start in a text field, and ⌘← / ⌘→ are
Back and Forward through the priority layer of section 7.3, which runs first either way.
Inside a **content pane's preview frame** they stay with the frame for the same reason
(`packages/client/src/content/bridge.ts` `FRAME_UNCLAIMED_ACTIONS`).

Risk, stated: a user whose shell rebinds ⌃U sees that binding fire on ⌘⌫. That is exactly what
Ghostty and iTerm users see.

### Category "Web Pane (active when web pane focused)" (HIDDEN from Settings)

These 11 ship unbound and are NOT rendered in the Settings keybindings table (the table
renders only the nine categories above). They exist so a user can bind them in the config
file if they want, but the primary delivery mechanism for web-pane shortcuts is the
hard-coded priority layer (section 7.3). Each is dispatched by the monitor ONLY when the
focused pane is a web pane; otherwise the trigger falls through to whatever else it means.

| raw value | display name | effect |
|---|---|---|
| `web_focus_url_bar` | Web: Focus URL Bar | focus the pane's URL bar |
| `web_back` | Web: Back | history back |
| `web_forward` | Web: Forward | history forward |
| `web_reload` | Web: Reload | reload (non-hard) |
| `web_tab_new` | Web: New Tab | new tab in the pane |
| `web_tab_close` | Web: Close Tab | close active tab; with a single tab (or no tab yet) it closes the PANE itself rather than falling through (`packages/client/src/App.tsx:2772-2781`, the `closePane` fallback of §WEB-013). The hard-coded ⌘W of section 7.3 is the one that declines on a single tab |
| `web_tab_prev` | Web: Previous Tab | cycle tab −1 |
| `web_tab_next` | Web: Next Tab | cycle tab +1 |
| `web_zoom_in` | Web: Zoom In | zoom +0.1 |
| `web_zoom_out` | Web: Zoom Out | zoom −0.1 |
| `web_zoom_reset` | Web: Reset Zoom | zoom → default |

### `unbind`

Raw value `unbind`. Not bindable, not listed. Only meaningful as the ACTION side of a
`keybind` line: it deletes the trigger from the map (used to disable a default).

### Menu-bar action set

`MENU_BAR_ACTIONS` (`packages/core/src/config/actions.ts`) is exactly: `new_workspace`,
`new_tab`, `close_tab`, `next_tab`, `previous_tab`, `move_pane_to_new_tab`,
`open_file`, `open_web_pane`, `new_group`, `switch_to_workspace_1..9`, `toggle_sidebar`,
`toggle_inspector`, `command_palette`, `toggle_zen_mode`, `toggle_toolbar`,
`toggle_status_bar`, `toggle_bottom_panel` (25 actions). The five tab actions are File ▸ New
Tab, Move Pane to New Tab and Close Tab, and View ▸ Show Next Tab and Show Previous Tab
(section 7.1); `go_to_tab_1..9` stay off the menu. The shell's native menu carries their
chords; the client dispatcher fires them too (there is no separate OS layer in the client),
and they are the only actions that fire while a chrome text field has focus (section 7).

---

## 5. KeyBindingMap semantics

### 5.1 Operations

(`packages/core/src/config/bindings.ts`: `actionForTrigger`, `triggersForAction`,
`setBinding`, `removeBinding`, `removeAllBindings`, `applyKeybindOverrides`.)

```ts
action(trigger)          // lookup; null if unbound
triggers(action)         // ALL triggers bound to the action, sorted by configString
                         // (deterministic order across launches; the FIRST one is used
                         // for the menu shortcut)
setBinding(trigger, action)   // upsert; steals the trigger from any other action
removeBinding(trigger)
removeAllBindings(action)
applying(overrides: [trigger, action][])  // section 1.4 semantics
```

One trigger maps to at most one action. One action may own any number of triggers
(defaults give `focus_next_pane`/`focus_previous_pane` two each, and
`increase_terminal_font_size` two that are one chord in two spellings, section 7.6).

### 5.2 The default map (64 triggers)

Exactly the defaults listed in section 4's tables. (`super` here is the primary chord
modifier — ⌘ on macOS, Ctrl on Windows/Linux; §3.5.)

```
super+n=new_workspace                super+o=open_file
shift+super+o=open_web_pane          super+1..super+9=switch_to_workspace_1..9
alt+super+t=new_tab                  alt+super+w=close_tab
alt+super+]=next_tab                 alt+super+[=previous_tab
alt+shift+super+t=move_pane_to_new_tab
alt+super+1..alt+super+9=go_to_tab_1..9
shift+super+s=toggle_sidebar         super+i=toggle_inspector
super+d=split_right                  shift+super+d=split_down
super+w=close_pane
super+]=focus_next_pane              alt+super+right=focus_next_pane
super+[=focus_previous_pane          alt+super+left=focus_previous_pane
alt+super+down=next_workspace        alt+super+up=previous_workspace
ctrl+tab=next_recent_workspace       ctrl+shift+tab=previous_recent_workspace
shift+super+r=rename_workspace       super+e=toggle_markdown_edit
super+==increase_terminal_font_size  shift+super+==increase_terminal_font_size
super+-=decrease_terminal_font_size  super+0=reset_terminal_font_size
shift+super+return=toggle_zoom       ctrl+super+return=toggle_zen_mode
shift+super+t=reopen_closed_pane     super+f=toggle_search
escape=close_search                  shift+super+space=cycle_layout
super+p=command_palette              shift+super+n=create_scratchpad
shift+super+g=new_group
ctrl+shift+left=move_pane_left       ctrl+shift+right=move_pane_right
ctrl+shift+down=move_pane_down       ctrl+shift+up=move_pane_up
super+c=copy                         super+v=paste
super+backspace=kill_line_backward   super+k=clear_screen
super+left=move_to_line_start        super+right=move_to_line_end
```

The ⌥⌘ lines are physical-key chords (section 3.1: with ⌥ held the typed character never
decides), so ⌥⌘[ and ⌥⌘] are the two bracket keys on every layout; on a German layout ⌥⌘ on
the `+` key is `next_tab`.

### 5.3 Writing keybinding overrides (`writeKeybindings(map)`)

`packages/core/src/config/write.ts:111`. The config file stores only the DIFF from
defaults. Algorithm:

```
defaults = the hardcoded default map
preserved = all lines of the existing file EXCEPT lines starting with "keybind" that
            contain "=", trailing blanks stripped
lines = []

// pass 1: for every bindable action A:
//   (a) triggers now bound to A that don't map to A in defaults
for A in bindableActions:
  for t in map.triggers(A):
    if defaults.action(t) != A:
      lines += "keybind = {t.configString}={A.rawValue}"
//   (b) default triggers of A that are no longer bound to anything
  for t in defaults.triggers(A):
    if map.action(t) == null:
      lines += "keybind = {t.configString}=unbind"

// pass 2: default triggers REBOUND to a different action — normally already
// emitted by pass 1(a) for the new action; dedup by trigger configString.
written = set of trigger strings already in `lines`
for A in bindableActions:
  for t in defaults.triggers(A):
    newA = map.action(t)
    if newA != null and newA != A and t.configString not in written:
      lines += "keybind = {t.configString}={newA.rawValue}"

if lines empty and preserved empty: DELETE the file; return
output = preserved (+ one blank separator if both non-empty) + lines + trailing newline
mkdir -p; write atomically; an IO failure (write or delete) is a SettingsError
returned to the caller (section 1.3 step 4)
```

Consequences worth preserving:
- Resetting everything to defaults writes a file with zero `keybind` lines (all prior
  keybind lines dropped, everything else kept), or deletes the file entirely if nothing
  else is in it.
- Hand-written alias spellings (`cmd+d=...`) are rewritten in canonical form on the next
  Settings-driven write.
- A default trigger rebound to another action appears once as `trigger=newAction`
  (no separate `unbind` line needed — applying that override replaces the mapping).

### 5.4 Mutation actions (Settings UI → state + file)

The daemon exposes two WS-only verbs (`packages/protocol/src/ws/settings.ts:422-448`;
`packages/daemon/src/settings/service.ts:119-129` and `:454-481`). Each resolves the map
from the file, applies the change, rewrites the keybind section with the full diff algorithm
above and replies with the re-read snapshot (which also reaches every other client as
`settings-changed`):

- `set-keybinding {action, trigger}`: upsert (steals the trigger from whatever held it; the
  recorder UI prevents this by rejecting conflicts first, but the op itself would steal).
  `trigger: null` removes ALL of the action's triggers (`removeAllBindings`). An unknown
  action or an unparseable trigger is a `SettingsError` reply.
- `reset-keybindings {action}`: `resetBindingsForAction`, removes all the action's current
  triggers, then re-adds its default triggers. NOTE: this can steal a default trigger back
  from another action the user had rebound it to. `action: null` → `resetKeybindings`, the
  whole map back to defaults.

There is no per-trigger remove verb. The little "×" next to a chip in Settings
(`removeTrigger`, `packages/client/src/settings/KeybindingsTab.tsx:437-450`) sends
`set-keybinding(action, null)` followed by one `set-keybinding` per remaining trigger, so the
file (and every client) passes through a momentary all-unbound state for that action: two or
more writes, one visible result, and the file ends with exactly the lines section 5.3 would
have produced.

---

## 6. Startup / bootstrap sequence

At daemon start (`packages/daemon/src/boot/compose.ts`):

1. `loadDaemonConfig()` (`packages/daemon/src/boot/config.ts`) reads the file once for boot:
   `parseGeneralSettings` picks the TCP listener port (`configuredTcpPort`; `KELPID_TCP_PORT`
   or an explicit option outranks the file) and `parseProfiles` (expanded) feeds the restore
   path's PTY spawns from a single per-launch read (section 9.3).
2. `createSettingsService` parses the file again into the settings snapshot (`keybind`
   lines, general settings, unexpanded profiles, remote daemons, and the terminal theme
   resolved per section 11) and attaches the watcher (section 1.4). The snapshot reaches
   every attached client and is re-broadcast as `settings-changed` after every change; the
   binding map is resolved client-side from the snapshot's `keybindLines`
   (`clientKeyBindings`, `packages/client/src/chrome/keys.ts`).
3. The Electron shell reads `global-hotkey` and `global-hotkey-hide-on-repress` from the
   same file (`readGlobalHotkeySettings`, `packages/shell/src/hotkey.ts:115`) and attempts
   registration (`registerGlobalHotkey('launch')`, `packages/shell/src/main.ts:681-713`); on
   failure it KEEPS the configured value and reports the error as `hotkey-status` so the
   user can see and fix it in Settings (section 8.4).
4. TCP listener start is driven separately by the control-server lifecycle from the port
   chosen in step 1 (section 12).

The binding map (daemon snapshot) and the global hotkey (shell report) reach a client
independently and in either order, this is why the "global hotkey shadows an in-app
binding" warning is a DERIVED/computed value, not set at load time (section 8.5).

---

## 7. The two dispatch layers

Every keystroke in the main window can be seen by two surfaces; the division of labor:

- **Layer 1, menu bar**: the Electron shell's native menu items
  (`packages/shell/src/menu.ts`), whose keyboard shortcuts are DERIVED from the binding map.
  Carries the 25 `MENU_BAR_ACTIONS`. A native accelerator outranks the page, so a real key
  press on one of these chords reaches the shell first; each row relays to the client
  (`menu-request` → daemon → `menu-command`), which answers through the same `act.*` entry
  point the keybinding and the on-screen button use. A browser tab has no such layer.
- **Layer 2, the client's keydown interceptor** (`createKeyDispatcher`,
  `packages/client/src/chrome/keys.ts`, installed on `window` by `App.tsx`): a key-down
  handler that runs BEFORE normal key handling, used for everything that needs
  focused-pane context. It dispatches the menu-bar actions as well (section 7.2), so both
  surfaces land on one handler. Returning "consumed" swallows the event (the terminal never
  sees it); "not consumed" lets the event continue (to the focused text field or the
  terminal PTY).

### 7.1 Menu bar layer

Menus and their items (`packages/shell/src/menu.ts`, assembled in
`packages/shell/src/main.ts`; shortcut = FIRST trigger of the action, in configString sort
order, derived from the daemon's `keybindLines` by `menuAccelerators` in `menu.ts`, the same
override list and parser the client dispatcher resolves its map from; an action left with no
trigger (an `unbind` line) has no displayed shortcut, and so does one whose first trigger has
no Electron accelerator spelling (`acceleratorForTrigger`, `packages/shell/src/hotkey.ts`),
and either way the binding still fires through the client dispatcher, which handles menu-bar
actions too, section 7.2):

- **File-ish group (replaces "New")**: New Workspace, New Group, Open… ("Preview Markdown…"
  before issue #324),
  New Web Pane, Command Palette, divider, Switch to Workspace 1–9, divider,
  Select All Workspaces (no binding), Deselect All Workspaces (disabled when no
  multi-selection), divider, New Tab (⌥⌘T), Move Pane to New Tab (⇧⌥⌘T), divider, Close Tab
  (⌥⌘W), just above File ▸ Close.
- **View group**: Toggle Sidebar, Toggle Inspector, Toggle Toolbar, Toggle Status Bar,
  Toggle Bottom Panel, divider, Show Next Tab (⌥⌘]), Show Previous Tab (⌥⌘[), divider,
  Toggle Zen Mode (⌃⌘Return), Reset Window Arrangement (no binding; section 7.7).
- **Help**: "Kelpi Help" hard-bound ⌘? (not part of the binding map); opens the client's
  Help overlay through the daemon.
- App menu: "Check for Updates…" (unbound; #286: the row's label names an update in progress,
  "Downloading Kelpi X…" or "Restart to Update to Kelpi X…", and a click shows it).
- Unpackaged (dev) builds only (`app.isPackaged` is false): Debug ▸ Seed Test Group.
- Rows outside the map, whose chords are FIXED: File ▸ Close (⌘W: it routes to the page's
  `close_pane`, which is deliberately not a menu-bar action, and keeps the platform's Close
  chord whatever `close_pane` is bound to; shell-ui.md §13) and View ▸ Reload, Force Reload
  (⌥⌘R), Toggle Developer Tools, Toggle Full Screen (Electron roles).

Behavior details:
- "New Group" creates immediately with a unique placeholder name (`New Group`,
  `New Group 2`, …) and drops into inline rename.
- "New Web Pane" opens a fresh web pane with empty URL and the URL bar focused.
- Menu shortcuts update live when bindings change (they read the current map): the shell
  re-derives the set on the `welcome` handshake and on every `settings-changed`, and rebuilds
  the application menu only when a menu-bar chord actually moved (a rebuild drops an open
  menu). Until the daemon has spoken, the launch-time menu carries the shipped defaults.

### 7.2 Pane-shortcut monitor pipeline

Pseudocode of the key-down handler (return `true` = consume). Implementation:
`createKeyDispatcher` (`packages/client/src/chrome/keys.ts:320-367`), wired in
`packages/client/src/App.tsx:2879-2917`; the overlay gate and its close-chord exception are
`closeModalOverlay` (`App.tsx:2819-2870`):

```
handleKeyDown(event):
  // 0/1. Modal overlays own their keys. While the command palette, Settings, Help or the
  //      New Workspace sheet is open, return false for everything EXCEPT the chord the map
  //      resolves to `close_pane` (⌘W by default): that closes the palette or Help overlay,
  //      and is swallowed (consumed, not closed) over Settings and the create sheet, so the
  //      shell's File ▸ Close never falls back to closing the window. Settings keeps its
  //      Escape/close-button dismiss; the create sheet is owned by the sidebar.
  if a modal overlay is open:
     if trigger resolves to close_pane -> closeModalOverlay(); return true
     return false

  // 2. Escape clears an active workspace multi-selection (before any binding).
  if event.keyCode == 53 (Escape) and workspaceMultiSelection is non-empty:
     clearSelection; return true

  // 3. Need an active workspace for anything pane-related. A REMOTE workspace showing in
  //    the area counts as none (section 1.7), so a ⌘D cannot split the hidden local one.
  //    The four window-arrangement actions (WINDOW_ARRANGEMENT_ACTIONS, section 7.7) are not
  //    pane work and pass: Zen Mode over an empty daemon still needs its chord out. The
  //    "Tabs" actions (WORKSPACE_TAB_ACTIONS) pass while a remote workspace's tabs are in
  //    the title bar (hasTabWorkspace): they act on that workspace, not the hidden local one.
  if activeWorkspaceID == null and keybindings.action(trigger) not in WINDOW_ARRANGEMENT_ACTIONS
     and not (keybindings.action(trigger) in WORKSPACE_TAB_ACTIONS and hasTabWorkspace)
     -> return false

  trigger = KeyTrigger(event)   // normalized per section 3.1

  // 4. Global hotkey shadowing guard: if the trigger equals the configured global
  //    hotkey, never dispatch the in-app binding (the OS normally consumes it first
  //    anyway; this keeps behavior consistent if it doesn't).
  if trigger == globalHotkey -> return false

  // 5. Web pane priority layer (section 7.3). Tri-state:
  //    consumed / deliberately-not-consumed / not-applicable.
  r = webPanePriority(trigger)
  if r != notApplicable -> return r

  // 6. Normal lookup. There is ONE layer here: menu-bar actions dispatch through it too.
  //    While a CHROME text field (sidebar filter, inline rename, palette field) has focus
  //    only menu-bar actions fire; a pane's own surface (terminal host, scratchpad or
  //    markdown textarea) is not chrome text, so the full pane keymap stays live there.
  action = keybindings.action(trigger)
  if action == null -> return false
  if chromeTextFieldFocused and action not in MENU_BAR_ACTIONS -> return false

  // 7. Dispatch with per-action conditions (section 4 tables). Handlers return
  //    false (fall through) when their condition fails.
  return dispatch(action)
```

### 7.3 Web-pane priority layer (hard-coded)

Runs ONLY when the focused pane of the active workspace is a web pane. It consults a
hard-coded table BEFORE the user's binding map, so browser-style shortcuts work in web
panes while the same keys keep their global meaning in every other pane type. (This is
why the 11 `web_*` actions can ship unbound.)

`urlBarIsEditing` = a chrome text field has focus (the URL bar; `isChromeTextEditing` in
`packages/client/src/webpane/priority.ts`): i.e. the user is typing in the URL bar.

| keys | effect | notes |
|---|---|---|
| ⌘L | focus URL bar | |
| ⌘R | reload (non-hard) | |
| ⌘← | history back | if `urlBarIsEditing`, NOT handled → falls through so ⌘← moves the text cursor |
| ⌘→ | history forward | same URL-bar exception |
| ⌘T | new tab | |
| ⌘W | close active tab | ONLY when the pane has >1 tab; with a single tab it is not-applicable → falls to the normal map, where ⌘W = `close_pane` |
| ⌘⇧[ | previous tab | URL-bar exception applies |
| ⌘⇧] | next tab | URL-bar exception applies |
| ⌘= or ⌘⇧= | zoom in +0.1 | |
| ⌘- | zoom out −0.1 | |
| ⌘0 | reset zoom | |

Design decision (issue #229): back/forward are ⌘←/⌘→, NOT ⌘[/⌘], so ⌘[/⌘] keep meaning
focus-previous/next-pane even inside a web pane.

Modifier matching in this table: entries marked ⌘ require modifiers == exactly
`{command}`; ⌘⇧ rows require exactly `{command, shift}`; the ⌘= row also accepts
`{command, shift}` (so ⌘+ works on layouts where + is shift-=). The key is the trigger's, which
section 3.1 resolves by character for the zoom keys, so a German ⌘+ and ⌘- zoom too (#245).

Everything not in the table is "not applicable" and proceeds to the normal binding map —
which itself can then hit a `web_*` action (each guarded on pane.type == web).

### 7.4 The chords the platform owns (#95)

Five chords belong to macOS, and Kelpi's menu carries every one of them as an Electron `role`
row whose work happens in Cocoa rather than in any handler of ours:

| chord | role | accelerator Electron gives it | where the row is |
|---|---|---|---|
| ⌘H | `hide` | `Command+H` | Kelpi ▸ Hide Kelpi (`menu.ts` ▸ `appMenuTemplate`) |
| ⌥⌘H | `hideOthers` | `Command+Alt+H` | Kelpi ▸ Hide Others |
| ⌃⌘F | `togglefullscreen` | `Control+Command+F` | View ▸ Toggle Full Screen |
| ⌘M | `minimize` | `CommandOrControl+M` | Window ▸ Minimize (Electron's `{ role: 'windowMenu' }`) |
| ⌘Q | `quit` | `CommandOrControl+Q` | Kelpi ▸ Quit Kelpi |

The set is stated once, in `packages/core/src/config/platform-chords.ts`
(`PLATFORM_CHORDS`, `isPlatformChord`), and read by both sides: the app menu builds its Hide /
Hide Others / Quit rows from it, and the client's terminal layers hand these events back rather
than encoding them (terminal-surface.md section 10.2.2).

**They are NOT bindable actions, and they are not in section 4's list.** There is no
`hide_app` or `minimize_window`, for the same reason there is no `open_settings`: the shipped
Swift app reaches all of them through the OS menu bar, so inventing an action name would put a
line in the config file the shipped app cannot parse.

**A user binding to one of them still wins.** These chords reach the platform only because
nothing claims them, and the ordering is what enforces it: the client's dispatcher is a
window-level capture listener (section 7.2), so

```
keybind = super+m=split_right
```

makes ⌘M split. Step 6 finds the action, the dispatcher consumes the event with
`preventDefault()` + `stopPropagation()`, and a prevented key is never redispatched to a native
accelerator, so Minimize does not also fire. Remove the line and ⌘M is the platform's again.
This is Ghostty's own rule: a keybind is consumed before its key encoder runs.

**The converse, stated because it is the surprising half:** an action whose handler DECLINES
(section 7.2 step 7, "the condition failed") leaves the event unconsumed, so a platform chord
bound to a conditional action reaches the platform on the presses where the condition does not
hold. Bind one of these five only if you mean it.

**Not in the set, deliberately:**

- **⌘Z ⌘X ⌘C ⌘V ⌘A**, the Edit menu's roles. They are handled one layer up and for a different
  reason: their fallbacks live INSIDE the page (terminal-surface.md section 10.2.1), and #81
  binds ⌘C / ⌘V to the real `copy` / `paste` actions.
- **⌘R, ⌥⌘R, ⌥⌘I** (Reload, Force Reload, Toggle Developer Tools). Chromium developer
  affordances over Kelpi's own renderer, not platform conventions. A keystroke typed into a
  shell that throws away every piece of view state the window is holding is a hazard, and
  Ghostty has no such rows.
- **⌘, and ⌘? / ⌘/** (Settings, Help). Kelpi's own, dispatched by their own window-level
  capture listeners in `client/src/App.tsx` (section 4's note on both), which run before any
  pane and consume the event. They already work from a focused terminal, and there is no `role`
  row behind either.
- **⌘W** (Close). Routed by Kelpi to close a PANE rather than the window, and in the map as
  `close_pane`.

### 7.5 The ⌥ key in a terminal pane (`macos-option-as-alt`, #171)

macOS composes characters from ⌥ the way no other platform does: ⌥⇧- is an em dash, ⌥8 is a
bullet, ⌥e is the acute accent, and on a German layout ⌥l is `@`. Whether ⌥ does that or acts as
the Alt modifier is one choice for both, because a keystroke cannot be both at once. Ghostty
settles it with `macos-option-as-alt`; Kelpi ships the same key name and the same default.

| value | what ⌥ does | what it costs |
|---|---|---|
| `false` (default, ghostty's) | belongs to the keyboard layout: the composed character is typed | the alt bit on ⌥+letter, so an application that reads one as a chord stops seeing it |
| `true` | reported as a held modifier BESIDE whatever the layout composed, and nothing is typed: the bytes panes sent before this key existed, which is all it promises | every ⌥-composed character; ⌥⇧- sends `CSI 8212;4u` instead of typing an em dash |

**What `true` is not.** It does not make ⌥b a readline meta chord, and nothing in Kelpi ever did.
A legacy pane has always typed `∫` (the utf8 rule above), and a kitty pane has always sent
`CSI 8747;3u`, the alt bit beside `∫` rather than beside `b`; no readline binding matches either.
So what `false` actually costs, end to end, is that ⌥+letter on a kitty-negotiating application
goes from an unbindable alt-plus-glyph to that glyph as text. The rest of the ⌥ vocabulary is
byte-identical at both values (points 2 and 3 below).

Written by Settings ▸ Workspaces ▸ Panes ▸ "Option as Alt", or by hand in
`~/.config/kelpi/config`. Four facts about the scope, each of them measured rather than assumed:

1. **Only the kitty path ever read ⌥ as a modifier.** A pane with no protocol negotiated has
   always typed the composed character: the vendored engine puts `KeyboardEvent.key` in the key's
   utf8 and nothing in this port sets `ALT_ESC_PREFIX` (DEC 1036), so an ⌥-composed glyph reaches
   the PTY as its own UTF-8 whatever this key says (`packages/client/src/terminal/KeyBar.test.tsx`,
   the `#171` case, measures it at the real engine). The setting is consulted in exactly one
   place, `packages/client/src/terminal/kitty-keyboard.ts`, which is where #171's `CSI 8212;4u`
   came from.
2. **Text keys only.** ⌥ plus a key that produces no character keeps its alt bit at either value,
   so ⌥← / ⌥→ word motion is `CSI 1;3D` / `CSI 1;3C` as before, and so are ⌥Enter, the keypad and
   the ⌥ key itself under `report all keys`. This is a deliberate narrowing of ghostty's rule,
   which clears the modifier for every key.
3. **⌥ alone.** ⌃⌥ and ⌥⌘ chords are not composition on any layout and are untouched, which is
   also what keeps ⌥⌘H reaching the platform (section 7.4).
4. **macOS only**, by the same platform read section 3.5 uses. Nowhere else composes from Alt.

Two honest limits, because they are the difference between this port and ghostty:

- **`true` cannot recover the unmodified letter.** Cocoa re-translates the keystroke without the
  option modifier and hands ghostty the `b` under ⌥b; a browser reports only the composed glyph,
  so `true` reports alt beside THAT glyph (`CSI 8747;3u` for ⌥b on a US layout). Those are the
  bytes Kelpi sent before this key existed, which is all `true` promises: today's behaviour.
  Recovering the `b` is possible on a US layout by reading `event.code`, and a `code` to
  base-character table already exists one module over (`KeyBar.tsx` ▸ `characterKey`). It is
  declined here as policy, not as physics: such a table is wrong for AZERTY, QWERTZ and Dvorak,
  where `code: 'KeyQ'` is not `q`, and being wrong there means silently sending the wrong letter.
  A follow-up, not an impossibility.
- **No `left` / `right`.** Ghostty's key also takes those, and a `KeyboardEvent` for a composed
  character says only that alt was down, never which one. A value this port cannot honour is
  better refused than half-kept, so anything other than `true` reads as `false`.

Three more facts worth stating because each one has surprised somebody:

- **A key the on-screen key bar raises keeps its ⌥.** The bar's Alt latch is not composition:
  nothing was typed on a layout, so the modifier is the one the person tapped. The pane flags
  every key it synthesizes (`TerminalPane` ▸ `sendKey`) and the encoder reads ⌥ as Alt for those,
  at either value. That is what keeps the latch working on an iPad, where the bar is the only
  keyboard there is.
- **Under `report all keys` the Shift bit survives a composition that spent it.** ⌥⇧- reports
  `CSI 8212;2u`: alt is dropped as spent, shift is not, although shift was just as much a part of
  composing U+2014 on a US layout. That is the same divergence the encoder already documents for
  shifted punctuation (it reports the produced glyph, not the layout's base key), not an oversight.
- **A pane attached to a REMOTE daemon takes the shipped default** and composes, whatever either
  config file says. The remote-workspace views thread no settings at all, exactly as they thread
  no font family or padding today.

Bindings are unaffected either way. The window dispatcher matches on `event.code` (section 7.2)
and runs before any pane, so the four shipped ⌥ bindings (`alt+super+left` / `right` / `up` /
`down`) still fire with ⌥ composing, and an arrow composes nothing in the first place.

### 7.6 Terminal text size (⌘= / ⌘- / ⌘0, #175)

The report was "⌘+ and ⌘- do not change the terminal text size in a remote session". The cause
was smaller and wider than that: **there was no terminal font-size action at all**, on any
client. Terminal text size existed only as the Appearance tab's Font size row, and the three
chords resolved to the markdown preview's own font size, whose handler declines for a terminal
and lets the keystroke fall through, to nothing, because ghostty-web's input handler
`preventDefault`s every mapped chord, so the browser's own zoom never fired either.

**The owner's scope decision (2026-09-15) was the shape of the fix.** Terminal text size stayed
ONE DAEMON-WIDE setting (the ghostty `font-size` key Settings ▸ Appearance already writes) and
the chords became three ordinary `KelpiAction`s that change it through the ordinary settings
write. Not per pane, and not per viewer. So every session on that daemon follows, a second
window agrees without being told, and a remote kelpi-to-kelpi session can drive it.

**Per pane by default since 2026-10-05.** The Swift app gave each libghostty surface its own
size, and the owner wanted that back as the default without losing the daemon-wide shape. So the
kelpi config key `font-size-scope` picks which of the two sizes the chords move, and Settings ▸
Appearance ▸ Terminal shows it as a segmented row under Font size ("⌘+ and ⌘- resize": Focused
pane / All panes, `data-testid="terminal-font-size-scope"`):

| `font-size-scope` | ⌘= / ⌘- | ⌘0 |
|---|---|---|
| `pane` (default) | the FOCUSED terminal pane's own size, one point up or down from whatever it is drawn at, clamped to 8-32 | drops the pane's own size; it follows the Font size row again |
| `all` | the daemon-wide ghostty `font-size`, exactly as below | writes the row's default (13), exactly as below |

- **The size is the pane's, in daemon state, not the viewer's.** `Pane.terminalFontSize`
  (pane-layout.md §13.2) is written by `pane-font-size` (wire-protocol.md §6.2), persisted
  (`v24_pane_terminal_font_size`), snapshotted on close and restored on reopen. Every viewer of
  the pane draws it alike, which matters because they share one PTY whose columns follow the
  cell, and a restart keeps it. Null means none of its own: the pane is drawn at the Font size
  row's value and follows it when it changes.
- **Landing back on the default stores null.** A pane zoomed in and back out follows the Font
  size row again instead of pinning today's number. ⌘0 on a pane with no size of its own, and a
  step at 8 or 32, are consumed with nothing sent.
- **Only a terminal takes it.** A shell does, and so does a markdown pane while an external
  `$EDITOR` runs in it. Any other focused pane declines and the chord falls through: under
  `pane`, nothing ever resizes every terminal behind the person's back. A focused markdown
  PREVIEW still takes the chords for its own size first, under either scope.
- **Repeats compose here too.** The window keeps the size it last asked for, per pane, while any
  earlier ask is in flight, and starts each press from that (`client/src/app/text-size.ts` ▸
  `createPaneTextSizeStep`), for the same reason `stepField` does below. The window does the
  arithmetic, so the wire carries a finished size, never a step.
- **A split inherits it.** ⌘D (and `kelpi pane split`) gives the new pane the source pane's own
  size, as a ghostty split does; a split of a pane on the default is on the default too. A new
  workspace's first pane starts with none.
- **An older daemon** sends no `fontSizeScope` and has no `pane-font-size`; the window reads the
  missing key as `all`, so the chords keep resizing every terminal there.

The rest of this section is the `all` path, #175's shape, unchanged.

| | |
|---|---|
| The setting | `font-size` in `~/.config/ghostty/config`, written by `set-ghostty-setting` (section 12's allowlist still applies) |
| The row | Settings ▸ Appearance ▸ Terminal ▸ Font size, `data-testid="terminal-font-size"`: min 8, max 32, step 1, default 13 |
| The write path | `client/src/settings/surface.ts` ▸ `stepField` / `restoreFieldDefault`, both of which go through `commitField`: the same re-resolve, the same two validation funnels and the same at-most-once queue a dragged slider uses |
| Increase | steps up by the row's own step, clamped to its maximum. At the bound it is a NO-OP: nothing written, nothing refused, no toast |
| Decrease | the same, down, clamped to the minimum |
| Reset | writes the row's shipped **default** (13), which is also the value the row shows when the key is absent. It does not delete the key: the row's encoder has no null to write (unlike Font family, where a blank field removes it), and making 13 mean "remove" would change what dragging the slider to 13 does |

**Repeats compose, and that is not free.** Between a press and the `settings-changed` that
answers it, the daemon's snapshot still holds the OLD number. A step computed from the snapshot
would ask for the same value ten times for ten presses, the write queue would dedup them as the
same ask, and a held-down ⌘= would move the size by one. `stepField` starts each step from the
newest value the queue has been ASKED for instead (its `desired`, else its in-flight value, else
the snapshot), so ten presses land ten steps and the config file is written twice: once for the
first press and once for the coalesced remainder.

**⌘+ is a shifted `=`.** `shift+super+=` is a second default trigger for
`increase_terminal_font_size`, which is the same reading the web-pane priority layer gives it
(section 7.3). Settings ▸ Keybindings shows both chips; the Help overlay's one-chord hint shows
`⇧⌘=`, because `triggersForAction` sorts by config string and every multiply-bound action is
shown that way already (⌥⌘→ for Focus Next Pane).

**A focused markdown preview still wins its own chord.** `increase/decrease/reset_terminal_font_size`
offer the focused pane's preview font size first and step the daemon's only when that declines,
which is the same precedence `toggle_search` uses to route ⌘F by pane type. So nothing a person can see
changed for a markdown pane when the three chords moved to these actions. The three
`*_markdown_font_size` actions stay in the vocabulary, stay in Settings and ship unbound; binding
one by hand gives a chord that is the preview's alone, and it really is alone, because a line
claiming either spelling of ⌘+ takes the other spelling's default with it (below).

**The two spellings of ⌘+ go together.** `super+=` and `shift+super+=` are not two shortcuts;
they are one chord typed on one physical key, split in two only because ⌘+ on a US layout is a
shifted `=` and the map matches the physical key. So a `keybind` line that claims EITHER spelling
drops the other spelling's default: `keybind = super+==unbind` really does take ⌘+ away, and
`keybind = super+==increase_markdown_font_size` gives the whole chord back to the preview rather
than leaving ⇧⌘= still resizing every terminal on the daemon. The rule is derived, not listed
(`core/config/bindings.ts` ▸ `shiftTwinBinding`): two DEFAULT bindings pair when they carry the
same key code and the same action and their modifier sets differ by exactly `shift`. It therefore
cannot touch an action whose triggers are genuinely different shortcuts, which is the case it
exists to be distinguished from: unbinding `focus_next_pane`'s ⌘] leaves ⌥⌘→ exactly where it was.
A user who spells BOTH lines out keeps both, because the twin is dropped only while it is still
the shipped binding.

Section 3.3's one-chord hint (the Help overlay, the palette, a menu row) prefers the unshifted
half of such a pair, so Increase Terminal Text Size is shown as ⌘= rather than the ⇧⌘= that sorts
first by config string. It is display only: Settings ▸ Keybindings still shows both chips, and no
action whose triggers are two different shortcuts moves (`displayTriggerForAction`).

**The keypad works, by aliasing rather than by a fourth default.** `NumpadAdd`, `NumpadSubtract`
and `Numpad0` are given the key codes of `Equal`, `Minus` and `Digit0` in the client's
`CODE_TO_KEY_CODE` table, exactly as `NumpadEnter` has always been given `Enter`'s. A keypad press
therefore resolves to the very binding `super+=` names, so an `unbind` or a rebind of that line
moves the keypad with it, which a separate default line could not have promised. Section 3.4's
key-name table is unchanged: the config file still has no name for a keypad key, and did not need
one.

**A non-US layout follows the keycap (#245).** A punctuation chord is matched by the character it
types (section 3.1), so on a German or Nordic layout ⌘+ and ⌘- reach these actions from the keys
that type `+` and `-`, wherever those keys are. A German ⌘+ arrives as `shift+super+=`, the
shifted twin, so it follows an `unbind` of ⌘= exactly as a US ⌘⇧= does.

**What each surface does with them:**

- **Chrome text field** (sidebar filter, an inline rename, the palette): they do NOT fire. They
  are not in `MENU_BAR_ACTIONS`, deliberately, because that is the one set that survives a
  focused text field (section 7.1), and a ⌘- typed into the filter must stay a `-`.
- **The Settings window**, recorder included: the dispatcher stands down entirely while it is
  open (`isPaletteOpen`), so the recorder can capture ⌘= and rebind the action to something else.
- **A focused web pane**: unchanged. The priority layer of section 7.3 claims ⌘= / ⌘⇧= / ⌘- / ⌘0
  as the page's zoom and runs BEFORE the map, so a web pane zooms and never resizes a terminal.
- **The shell's View menu** carries Increase / Decrease / Reset Terminal Text Size as relay rows
  that **show the chord and do not register it** (`registerAccelerator: false`). The glyph is the
  LIVE one, derived through `menuAccelerators` like every other row (#47), so a rebind moves it
  and an `unbind` removes it; the unshifted spelling is preferred, because ⌘= is what is on the
  keycap. Not registering is what keeps one press one step: whether a macOS accelerator ALSO
  reaches the renderer "is not observable from inside the app"
  (`client/src/app/shell-close.ts`), which is why File ▸ Close needs N14's 400 ms coalescing
  bridge, and a registered ⌘= here would owe the same bridge and would fire again while a focused
  web pane zooms its page on the same chord. The three actions are still NOT in
  `MENU_BAR_ACTIONS`: the derivation reads `MENU_ACCELERATOR_ACTIONS` instead, which is that set
  plus these three, so a row may display a chord the dispatch layer does not claim. Electron
  documents the flag as Linux/Windows only, so `scripts/scenarios/terminal-text-size-shortcuts.mjs`
  measures it on a real window under `font-size-scope = all`: it reads the accelerator off the
  live menu and asserts a single ⌘= moved the daemon's `font-size` by exactly one step.
  `terminal-text-size-per-pane.mjs` measures the `pane` default the same way.
- **An embedded remote workspace** (`RemoteWorkspaceView`, a second daemon paired in Settings ▸
  Remote, and the phone's remote hosts; #267): they change **that daemon's** size, never this
  window's. The window dispatcher stands down there (section 1.7's rule, `hasActiveWorkspace`),
  and on the phone its text-size step declines while a remote host is shown, so the remote
  terminal pane answers its own chord (`app/terminal-shortcuts.tsx`, beside copy and paste), and
  the View menu row reaches the same function (`app/text-size.ts` ▸ `stepRemoteTextSize`):

  | the REMOTE daemon's `font-size-scope` | ⌘= / ⌘- / ⌘0 |
  |---|---|
  | `pane` | that pane's own size on its daemon (`pane-font-size`), stepped from that daemon's default |
  | `all` (or absent, an older daemon) | that daemon's ghostty `font-size` (`set-ghostty-setting`): this window writes the paired daemon's `~/.config/ghostty/config`, which is what "All panes" means there |

  The `all` step is the Font size row's own arithmetic (`steppedSettingsValue`, clamped and on its
  grid), and repeats compose from the size last asked for. A focused remote pane that is not a
  terminal declines under either scope, so the menu row and the chord agree, and so does a press
  before that daemon's settings have arrived. A refused or failed write toasts; the menu row's
  toast names the daemon. A remote markdown preview's own size is not stepped from here.

  A remote terminal with no size of its own is drawn at that daemon's ghostty `font-size`, not at
  13: every viewer of one PTY draws it alike, which is also what makes the remote daemon's "All
  panes" size visible in this window at all.

  A browser or a second Kelpi attached **directly** to the remote daemon over a tailnet is the
  other case: that daemon is the primary runtime for that window, so the chord changes its size
  exactly as on the daemon's own machine.

---

### 7.7 The window arrangement: Zen Mode and the band toggles

Four actions act on the WINDOW rather than on a pane (`WINDOW_ARRANGEMENT_ACTIONS`,
`packages/core/src/config/actions.ts`); the model is `packages/client/src/plugins/arrangement.ts`
and the plugin-facing contract is [plugins.md](plugins.md#hiding-bands-and-zen-mode).

- `toggle_zen_mode` (⌃⌘Return) hides the toolbar, the status bar, the bottom panel and both
  sidebars and gives the pane grid the window. It records which of those five were showing
  and restores exactly them when pressed again, whatever was toggled in between. ⌃⌘Return is
  pane zoom's (⇧⌘Return) window-level sibling. ⌃⌘F was not used because it is the platform's
  Toggle Full Screen (section 7.4).
  Off macOS it ships unbound: `super` is Ctrl there (section 3.5), so a chord naming both
  would collapse onto plain Ctrl+Return and take it from every terminal and page. Any trigger
  naming both `ctrl` and `super` is left unbound on a Ctrl-primary platform, by the client's
  map, the shell's menu and the web-pane chord relay (`triggerExpressibleOnPlatform`). That
  includes a user's own `keybind` line: before this change `ctrl+super+k=...` fired on plain
  Ctrl+K on Windows and Linux, and now it fires on nothing there. There is no config diagnostic
  for it; rebind such an action to a chord without `super` on those platforms.
- `toggle_toolbar`, `toggle_status_bar` and `toggle_bottom_panel` toggle one band each and ship
  unbound. `toggle_bottom_panel` declines, and the chord falls through, while no view is
  selected for the bottom panel.
- All four are menu-bar actions: each has a View menu row whose accelerator follows the map
  (section 7.1), so the native accelerator reaches them even while a web page has focus. The
  View menu also has **Reset Window Arrangement**, which has no binding.
- They skip the monitor's step 3 (section 7.2): with no local workspace displayed, or a remote
  one, every other binding stands down but these still fire. A browser tab has no native menu
  to fall back on, so without this a Zen Mode entered there could strand its own chord.
- Bindable and unbindable like everything else. If `toggle_zen_mode` is unbound, the strip the
  host draws while the toolbar is hidden, the View menu, the palette and Settings ▸ Plugins ▸
  Reset window arrangement still leave it.

### 7.8 The recent-workspace gesture (⌃Tab)

`next_recent_workspace` / `previous_recent_workspace` are the one place a binding acts on a key
RELEASE (`packages/client/src/app/recent-switcher.ts`). The first press snapshots the local
workspaces — active first, then by the daemon's `lastAccessedAt` (seconds; same-second ties by
this window's own activation order, then sidebar order) — and highlights the previous one
(`previous_…` starts on the least recent). Further presses move the highlight, wrapping. Releasing
every non-Shift modifier of the trigger commits; Escape cancels and hands the caret back; window
blur commits; clicking a row commits it. The switcher paints only after 150 ms, so a quick ⌃Tab
toggles the last two workspaces with no flash. With fewer than two local workspaces the chord is
not consumed.

Nothing about the gesture is timed except the 150 ms before the switcher paints, so it waits
on the release wherever it started; that needs the release to reach the window:

- **A web page.** The chord arrives through the shell's relay (`webhost/keys.ts`), and the page
  cannot pass the release on: once the browser has taken a view's keydown, Chromium suppresses
  that view's keyups, ⌃'s included. So the relay hands the window the keyboard
  (`holdGestureChords`, `webhost/index.ts`) while it is still handling the keydown, and the
  release lands in the window. The relayed chord travels through the daemon and can arrive
  after a quick tap's release, so a relayed press commits at once when the window saw the
  release in the last 300 ms (`RELAYED_RELEASE_GRACE_MS`). When the chord falls through (fewer
  than two workspaces) the page gets its keyboard back.
- **A content or plugin frame** (markdown preview, diff, a plugin pane). The frame relays the
  claimed chord's keydown as it always has, and then its keyups until ⌘ ⌃ ⌥ are all up
  (`content/bridge.ts`, `plugin-sdk/browser.js`); the host replays them on the window.

Releasing on the current workspace, or on a workspace closed mid-gesture, activates nothing and
hands the caret back.

While a gesture is open every other bound chord is swallowed, as under a modal: nothing acts on
the workspace behind the switcher, and nothing falls through to the pane (`actionsDuringGesture`).

⌃Tab is no longer delivered to terminal programs (kitty keyboard protocol apps read it), nor to
web pages, which lose their own ⌃Tab / ⌃⇧Tab (tab or sheet switching in a web app): the shell's
relay takes every claimed chord from the page. `keybind = ctrl+tab=unbind` and
`keybind = ctrl+shift+tab=unbind` give both back.

## 8. Global hotkey (system-wide)

A single app-wide hotkey that summons Kelpi from any application. Implemented in the
Electron shell with the OS global-hotkey facility (`globalShortcut.register`,
`packages/shell/src/main.ts:646-713`; the pure half, config read and accelerator
translation, is `packages/shell/src/hotkey.ts`). It requires NO Accessibility permission,
and the Settings UI advertises this ("Works from any app. No Accessibility permission
required."). The trigger is translated to an Electron accelerator (`acceleratorForTrigger`,
`hotkey.ts:81`; `super` spells `CommandOrControl`).

### 8.1 Config keys

```
global-hotkey = ctrl+alt+space        # any trigger string; "none"/"unbind"/"" clears
global-hotkey-hide-on-repress = true  # default true
```

### 8.2 Press behavior (`toggleAppFrontmost`)

```
if hideOnRepress and any Kelpi window is focused:      // BrowserWindow.isFocused()
    hide the app          // toggle semantics: macOS app.hide(); the main window's hide() elsewhere
else:
    present the main window: build it if it was closed, restore it if minimized,
    show, focus, focus its web contents, then app.focus({steal: true}) on macOS
```

Kelpi has one main window, so there is no "pick a window" step (`toggleFrontmost`,
`packages/shell/src/main.ts:653-662`; `presentWindow`,
`packages/shell/src/window-present.ts:74-92`).

### 8.3 Registration lifecycle

- Registered at launch from the parsed config value, and re-registered on every
  `settings-changed` the daemon broadcasts (`packages/shell/src/main.ts:1276-1283`), so a
  value recorded or cleared in Settings, or hand-edited into the file, applies without a
  restart. `swapGlobalHotkey` short-circuits when the accelerator is unchanged, so an
  unrelated settings write never touches `globalShortcut`.
- Registering `null` unregisters.
- **Staged swap**: the new trigger is registered FIRST; only after the OS accepts it is
  the previous registration dropped. If the OS rejects it (typically: another app already
  owns the combo), the old registration stays live and the call fails.
- Re-registering the identical trigger is a no-op.
- Error messages (`swapGlobalHotkey`, `packages/shell/src/hotkey.ts:229-243`): OS rejection
  (`globalShortcut.register` answers false) → "This shortcut is already claimed by another
  app."; a thrown registration error → its own message; a trigger with no Electron
  accelerator spelling (an unmapped keyCode) → "“<configString>” cannot be registered as a
  system shortcut on this platform.", reported as a failure without a registration attempt
  (`hotkey.ts:181-186`, `main.ts:694-698`).

### 8.4 State transitions on set/failure

- Recording or clearing in Settings writes `global-hotkey = <configString>` (or `none`)
  through the daemon FIRST (`set-general-setting`,
  `packages/client/src/settings/GlobalHotkeySection.tsx:143-145`); the shell re-registers on
  the resulting `settings-changed` (staged swap, section 8.3) and reports the outcome to
  every client as `hotkey-status` (`accelerator`, `configString`, `ok`, `error`,
  `source: launch | settings`; `registerGlobalHotkey`, `packages/shell/src/main.ts:681-713`).
  On failure the previous accelerator stays registered (the user's working hotkey is never
  silently dropped) but the config file KEEPS the new, failing value and Settings shows the
  error: there is no rollback; the user edits or clears it.
- Launch-path failure behaves the same (value kept, error surfaced, so the user can see and
  edit the bad value in Settings). The launch report is remembered and replayed on every
  (re)connect of the shell's status socket (`main.ts:1206-1211`), so it is never lost to a
  socket that was not up yet.
- `global-hotkey-hide-on-repress` is written the same way (`set-general-setting`); the shell
  re-reads it on every `settings-changed`.

### 8.5 Conflicts with in-app bindings

Conflict check (shared helper):

```
check(trigger, map, globalHotkey, excluding?, ignoreGlobalHotkey?):
  if !ignoreGlobalHotkey and globalHotkey == trigger -> conflict "globalHotkey"
       // message: 'Already bound to the global hotkey'
  if map.action(trigger) exists and != excluding    -> conflict "action(A)"
       // message: 'Already bound to "<A.displayName>"'
  else null
```

- Recording an in-app binding: reject if it equals the global hotkey OR is owned by a
  DIFFERENT action (`excluding` = the action being recorded, so re-recording an action's
  own combo is a no-op, not a self-collision).
- Recording the global hotkey: `ignoreGlobalHotkey = true` (re-recording the same global
  combo is fine), reject if any in-app action owns it.
- A conflict can still ARISE (e.g. hand-edited config): the derived conflict
  (`inAppConflict`, `packages/client/src/settings/GlobalHotkeySection.tsx:99-111`)
  re-computes from the current map and hotkey on every render and Settings shows an amber
  advisory: *"This is also bound to “X” in the app. While Kelpi is frontmost the global
  hotkey wins and the in-app shortcut won't fire."* Runtime behavior matches: the client
  dispatcher skips in-app dispatch for the global-hotkey trigger (section 7.2 step 4).

---

## 9. Workspace profiles

Named environment-variable sets defined in the config file and assigned per workspace.
Flagship use case: multi-account Claude Code — one workspace per `CLAUDE_CONFIG_DIR`.

### 9.1 Model & resolution

```ts
interface WorkspaceProfilesAPI {
  // env dict for a workspace assigned profile `name`
  resolveEnv(name: string): Record<string, string>;
  // profile names in config-file first-appearance order (drives pickers)
  listProfiles(): string[];
}
```

`resolveEnv(name)` (`resolveProfileEnv`, `packages/core/src/env/merged-env.ts:57-65`, over
the daemon's `createProfileReader`, `packages/daemon/src/boot/config.ts:99-109`):

```
profiles = parseProfiles(configFile, expandTilde = true, home)   // fresh read, every spawn
env = profiles.find(p => p.name == name)?.env ?? {}
if env empty and name != "default": log warning (undefined profile)
env["KELPI_PROFILE"] = name    // merged LAST: a config line spoofing KELPI_PROFILE loses
return env
```

The config file is re-read and re-parsed at EVERY spawn, with no cache (the settings watcher of
section 1.4 plays no part in this path). This is deliberate: newly spawned panes always see
fresh definitions; live PTYs are unaffected because env is injected only at spawn. Boot
restore is the one exception: it resolves every restored pane from a single per-launch read
(section 9.3).

### 9.2 The built-in `default` baseline

Profile name `"default"` is reserved and always exists:

- A workspace with NO explicit assignment (stored `profileName == null`) resolves the
  `default` profile at spawn. So every pane, always, gets `KELPI_PROFILE` (= `default`
  unless assigned) plus any vars the user chose to define under `default`.
- `default` is "virtual" until the user gives it vars — it has no lines in the config
  file, resolves to just `{KELPI_PROFILE: "default"}`, and the empty-env warning is
  suppressed for it.
- **normalizedAssignment(raw)** (`packages/core/src/env/merged-env.ts:33-41`; applied by the
  `set-workspace-profile` reducer, `packages/daemon/src/store/reducers/workspaces.ts:346-350`):
  applied to every user-supplied assignment (CLI `kelpi workspace profile`,
  `workspace create --profile`, socket, UI picker):

  ```
  trim(raw); if empty or == "default" -> null; else the trimmed name
  ```

  So `default`, `--clear`, empty string, and a fresh workspace are ONE stored state
  (null). Round-trip invariant: assigning "default" then listing shows no assignment.

### 9.3 Spawn-time injection (the ONLY injection point)

Environment is injected when a terminal surface/PTY is created, never later. Live PTYs
keep their birth env; profile edits and re-assignment affect only panes spawned
afterwards (the Settings UI states this verbatim).

Merged env order for a new PTY (`mergedEnvVars`,
`packages/core/src/env/merged-env.ts:89-106`):

```
mergedEnvVars(paneID, path, socketRoute, profileEnv):
  result = [
    ("KELPI_PANE_ID", paneID-uuid-string),
    ("PATH", helpersDir + ":" + inheritedPATH),
        // helpersDir = the bundled-CLI directory the shell hands the daemon
        // (KELPID_HELPERS_DIR, packages/daemon/src/boot/compose.ts:909-918), prepended
        // so the `kelpi` CLI shadows the `Kelpi` app binary on case-insensitive
        // filesystems; when unset PATH is just inheritedPATH, never a leading ':'
        // (an empty PATH element means "the current directory" to every shell);
        // inheritedPATH = process PATH, fallback "/usr/local/bin:/usr/bin:/bin"
    ("KELPI_SOCKET", socketRoute),   // only when the control server has a tcp: route
                                     // (`tcp:127.0.0.1:<port>`), so the pane's `kelpi`
                                     // reaches the daemon that spawned it
  ]
  for (k, v) in profileEnv sorted by key:       // deterministic order
    if k in {"KELPI_PANE_ID", "KELPI_SOCKET", "PATH"}: skip   // reserved — built-ins always win
    result.append((k, v))
```

Reserved keys: `KELPI_PANE_ID`, `KELPI_SOCKET`, `PATH`. A profile line defining any of them
is silently ignored. (`KELPI_PROFILE` is not in the reserved set, but `resolveEnv` merges it
last, which has the same effect: the marker is always canonical.) No `NEX_*` variable is
injected: Kelpi and the pre-port app run side by side with no shared environment, and moving
data between the two is `kelpid import`'s job, not the environment's. The `kelpi` CLI reads
`KELPI_PANE_ID` and `KELPI_PROFILE` (`packages/cli/src/env.ts:35-37,62-65`).

Every spawn path threads the profile env: the pane-creation handlers (`spawnEnvVars`,
`packages/daemon/src/handlers/pane/support.ts:151-192`), the socket workspace/group create
paths, and the restart-restore path (`restoreEnvVars`,
`packages/daemon/src/boot/resume.ts:95-111`; `claude --resume` must land in a PTY already on
the right account). Profile resolution at each site is:

```
env = resolveEnv(normalizedAssignment(sessionProfileName ?? workspace.profileName) ?? "default")
```

`sessionProfileName` is the profile a recorded agent session was launched under (the
`KELPI_PROFILE` the hook observed beside the session id, stored on the resume tuple). It
overrides the workspace's CURRENT assignment for that one spawn, so a pane about to type a
resume command gets the environment the session actually knows rather than whatever the
workspace points at now. On restore it is honoured only for a tuple whose session id
produces a typed resume command (`resume.ts:128-137`); every other pane belongs to the
workspace's current assignment. A non-`default` name with no `profile` lines behind it is
logged as a warning (the marker is still injected; an empty `default` is never warned
about). Ordinary spawns re-read the file (section 9.1); boot restore instead resolves every
restored pane from a single per-launch read (`packages/daemon/src/boot/config.ts:9-20`).

### 9.4 Assignment surfaces

- Workspace inspector picker (`packages/client/src/chrome/Inspector.tsx:322-328,458-467`)
  and workspace context menu: list = `["default"] + listProfiles() minus "default"`, plus
  the workspace's assigned name when it is no longer in the config (so the picker never
  renders blank after a profile leaves the file); displayed selection =
  `profileName ?? "default"`. Choosing `default` sends null; the reducer stores
  `normalizedAssignment(profile)` (section 9.2).
- CLI: `kelpi workspace profile <ws> (<name> | --clear)` (fire-and-forget wire command
  `workspace-profile`), `kelpi workspace create --profile <name>`.
- Persistence: `profileName` (nullable) is stored on the workspace record.

### 9.5 Settings ▸ Profiles editor behavior

Master–detail editor over the config file (`packages/client/src/settings/ProfilesTab.tsx`,
rules in `packages/client/src/settings/model.ts`). The file is the source of truth in both
directions: drafts seed from the daemon snapshot's profiles, every commit sends the WHOLE
set through `set-profiles`, and the broadcast that follows re-seeds the drafts; nothing is
stored client-side:

- **Load**: the snapshot's UNEXPANDED parse (`expandTilde: false`, section 1.5) so `~`
  values round-trip unmodified. The stored `KELPI_PROFILE` var is filtered out of the
  editable rows (it's rendered as a locked, derived row instead). Vars display sorted by
  key. The `default` profile is pinned FIRST in the list, moved there if present in the
  file, synthesized (empty) if not. The marker name is the daemon's own constant
  (`PROFILE_MARKER_VAR = KELPI_PROFILE_ENV_KEY`, `model.ts`), so the editor and section 9.3
  cannot drift; a pre-port `NEX_PROFILE` line (an imported Nex config) is an ordinary var
  to the daemon and is shown as one, editable and deletable, never hidden or rewritten.
- **Locked marker row**: every profile's var list is headed by a non-editable
  `KELPI_PROFILE = <name>` row with a lock icon and tooltip "Injected automatically, 
  always matches the profile name".
- **Name field**: characters `:` and `=` are stripped as typed (they'd break the line
  format). Renaming any profile TO the literal name `default` is refused (input
  rejected). The `default` profile's own name field is disabled, and it shows the caption
  "Built-in baseline — applies to every workspace without an explicit profile."
- **Var rows**: key field strips `=` as typed; value field placeholder notes "leading ~
  expands at spawn". Add Variable appends an empty row; minus button removes a row.
- **Add profile**: generates a unique name `profile-<n>` (n starts at count+1, bumped past
  collisions), zero vars, selects it.
- **Remove profile**: disabled for `default`; otherwise removes and selects the previous
  row (index − 1, which is `default` at the lowest).
- **Write-through** (on a field's blur or Enter, and on any add/remove of a profile or var,
  not per keystroke, so a rename does not produce one daemon write, one file write and one
  broadcast per character typed; `ProfilesTab.tsx:15-18`): serialize all editor profiles →
  - drop vars with blank keys (keys trimmed); duplicate keys → last wins;
  - the `default` profile is OMITTED from the file while it has no vars (it's
    re-synthesized on load — keeps the file free of a redundant marker-only line);
  - every other profile gets `KELPI_PROFILE = <trimmed name>` added to its env so a
    name-only profile still has one line and survives the round-trip (resolveEnv
    overrides it with the canonical name at spawn regardless);
  - `writeProfiles` (section 1.6) rewrites the file's profile section.
  A rename to a name another profile already has is refused at the field with
  "“X” already exists" (repeated `profile` lines with one name would silently merge), as
  is a rename to `default` ("“default” is the built-in baseline"; `profileNameError`,
  `model.ts:168-180`). Escape in a name field reverts the draft.
- **Deselect**: clicking the rail's empty space, or Escape while focus is in the rail with
  a selection, clears the selection and shows the "No profile selected" placeholder; with
  nothing selected Escape falls through and closes Settings (`ProfilesTab.tsx:160-176`).
- Footer: "Config: ~/.config/kelpi/config" + "Changes apply to panes opened afterwards, 
  live panes keep the env they were born with."
- Empty state copy explains what a profile is and points at the workspace context
  menu/inspector for assignment.

---

## 10. Focus follows mouse

Config: `focus-follows-mouse` (bool, default false) + `focus-follows-mouse-delay`
(ms, default 100, clamp ≥0; Settings slider range 0–500 step 25).

Behavior (per pane, on mouse-enter/leave; `packages/client/src/grid/PaneGrid.tsx`, read
off the daemon's settings snapshot):

```
onHover(pane, hovering):
  if !focusFollowsMouse: return
  cancel any pending focus timer                 // for any pane
  if hovering and pane != focusedPane:
    if delay > 0: schedule focusPane(pane) after delay ms (cancellable)
    else:         focusPane(pane) immediately
```

Moving the mouse across several panes within the delay window focuses only the last one
(each new hover cancels the previous timer); leaving all panes before the delay elapses
focuses nothing.

Both values are editable in Settings ▸ Workspaces ▸ Panes (toggle + slider, slider only
visible while enabled; `packages/client/src/settings/WorkspacesTab.tsx`; Settings ▸ General
points there, section 13) and write through to the config file immediately.

---

## 11. `theme` config key

`theme = <id>` in the kelpi config is a FALLBACK that selects a built-in TERMINAL theme by
exact id match: a `theme` line in `~/.config/ghostty/config` wins whenever present
(`resolveTerminalTheme`, `packages/daemon/src/settings/service.ts:174-203`). Known ids
(id → display name; `BUILT_IN_TERMINAL_THEMES`, `packages/core/src/config/themes.ts:24-50`):

```
"Dracula", "Catppuccin Mocha", "Catppuccin Latte", "Catppuccin Macchiato",
"Catppuccin Frappe" (displayed "Catppuccin Frappé"), "Nord", "Gruvbox Dark",
"Gruvbox Light", "iTerm2 Solarized Dark" (displayed "Solarized Dark"),
"iTerm2 Solarized Light" (displayed "Solarized Light")
```

The ids are ghostty theme filenames. The kelpi value is honoured only when it names one of
the ten ids above (exact, case-sensitive: `dracula` and a typo select nothing, leaving the
terminal on whatever ghostty already resolved); ghostty's own `dark:X,light:Y` form is
reduced to one name by the config background's light/dark verdict (`selectThemeName`,
`packages/daemon/src/settings/theme.ts:114`). The daemon then resolves the name to a theme
FILE (`packages/daemon/src/settings/theme.ts:141-200`), searching in order: the `themes/`
dir beside the ghostty config it actually read, `$XDG_CONFIG_HOME/ghostty/themes`,
`~/.config/ghostty/themes`, `~/Library/Application Support/com.mitchellh.ghostty/themes`,
`$GHOSTTY_RESOURCES_DIR/themes`, the Ghostty.app bundles (per-user and `/Applications`) and
the two Unix share paths; `KELPID_GHOSTTY_THEME_DIRS` (colon-separated) replaces the whole
list. It parses only the keys the file defines (the six document colours plus
`palette = N=#hex`; `config-file` includes are not followed) and carries the result on the
settings snapshot as `appearance.terminalTheme` (`name`, `path`, `palette`, `error`;
`packages/protocol/src/ws/settings.ts:263-297`). It reaches every client live through
`settings-changed`; nothing is persisted elsewhere and no relaunch is involved, so a
hand-edit to either file repaints the terminal. A name that resolves to no file (or an
unreadable file, or one with nothing colour-shaped in it) leaves the terminal palette
unchanged and carries a reason string in `error`, which Settings ▸ Appearance renders. A
theme's `background` becomes the resolved terminal background only when the ghostty config
names no explicit `background` line. Kelpi never writes the kelpi `theme` key: it is a
read-only input from the file's perspective; the terminal-theme picker in Settings ▸
Appearance ▸ Terminal writes `theme` to the GHOSTTY config (`set-ghostty-setting`,
`packages/protocol/src/ws/settings.ts:517-534`), or removes the line for "None".

---

## 12. TCP port

`tcp-port = <port>` (1–65535) enables the localhost TCP transport for the CLI wire
protocol (dev containers / SSH tunnels; binds 127.0.0.1 only). 0/absent = disabled.

Settings ▸ General ▸ Network (`packages/client/src/settings/GeneralTab.tsx:207-260`): an
on/off toggle (turning on seeds port 19400; turning off writes `0`) + port field with an
Apply button (shown when the field differs from the applied port; blur/Enter commit too). A
non-numeric or out-of-range entry falls back to 19400 rather than writing a value the parser
would silently ignore.

Writing the key re-binds the listener live: `tcp-port` is the one general setting whose
effect is a listener, so the daemon's settings subscriber applies every change rather than
filing it away for the next start (`applyTcpPortSetting`,
`packages/daemon/src/boot/compose.ts:595`, `:723-761`). The re-bind is `stopTCP` then a fresh
bind on the control server that owns the configured port
(`packages/daemon/src/control/server.ts:427-451`); only the TCP listener moves, the Unix
socket and the connections it is serving stay up, which is what makes it safe under a
connected CLI. `tcp-port` is written regardless of whether the port can bind: a failed bind
is not an error, it lands on the listener status. The bind OUTCOME travels separately from
`settings-changed` (which carries what the FILE says), on `welcome.transport.tcp` at attach
and `transport-changed` after each re-bind (`requested`, `bound`, `host`, `error`;
`compose.ts:761`), and the row renders it (`tcpListenerDetail`, `GeneralTab.tsx:59-84`):
"Listening on 127.0.0.1:N", "Port N unavailable: …" (destructive tone; Unix-socket clients
are unaffected), "Disabled" when the file asks for nothing and nothing is bound, or "takes
effect on the next daemon start" only when the daemon reports no TCP listener at all
(`GeneralTab.tsx:83`). `KELPID_TCP_PORT` (or an explicit option) outranks the file for a dev
daemon, at boot and afterwards: a config write never tears down an env-requested listener
(`compose.ts:729`), so a listener can be up that the config file does not name; the row says
so rather than reporting "Disabled". When no compat server exists, the configured port shares
the run-dir server with the pane route, so disabling it re-binds an ephemeral port instead of
stranding the injected `KELPI_SOCKET` (`compose.ts:752-757`).

---

## 13. Settings UI inventory (behavior level)

Settings is an in-client modal overlay (`packages/client/src/settings/SettingsOverlay.tsx`:
Escape or a backdrop click closes it, Tab is trapped inside it, width
`clamp(560px, 92%, 880px)`, height `min(620px, 90%)`) with nine tabs (`SETTINGS_TABS`,
`packages/client/src/settings/catalog.ts:174-184`): the shipped seven, General,
Appearance, Repositories, Labels, Profiles, Keybindings, Web, in that order, then the
Kelpi-only **Workspaces** and **Remote** appended at the end of the rail. Every settings
control persists to `~/.config/kelpi/config` or, for Appearance's terminal keys, to
`~/.config/ghostty/config` (the Repositories, Labels and Web tabs edit daemon-owned
registries instead); nothing persists to a per-app preferences store.

1. **General** (`packages/client/src/settings/GeneralTab.tsx`; every row is a section 1.2
   key written through `set-general-setting`)
   - *Worktrees*: base path text field (supports a `<repo>` placeholder — at the start of
     the path it resolves to the full repo path, elsewhere to the repo directory name;
     `worktree-base-path`).
   - *Repositories*: "Auto-detect from pane directories" toggle (auto-associate a repo
     with the workspace when a pane's cwd is inside it; auto-removed a few seconds after
     no pane remains; manual associations never auto-removed; `auto-detect-repos`).
   - *Workspaces*: "Inherit group when creating a new workspace" toggle; "New workspace
     placement" picker (Next to selection / End of list); "New group placement" picker
     (same options).
   - *Agents*: "Agent for new workspaces" picker (None / Claude Code / Codex;
     `new-workspace-agent`), "Send the prompt immediately" toggle (`new-workspace-send-prompt`),
     and "Claude Code command" / "Codex command" text fields (`agent-claude-command` /
     `agent-codex-command`; blank writes the default). The first two are what the New Workspace
     sheet's Agent row opens on (shell-ui.md §10.1); the commands are what the daemon types to
     start each agent (wire-protocol.md §6.3).
   - *Network*: TCP listener toggle + port (section 12).
   - The Panes rows (focus-follows-mouse), the "Expand group when a workspace is dropped
     into it" toggle and both confirmation toggles live on the Workspaces tab (item 8); a
     note at the foot of General points there rather than duplicating a control (two
     switches for one value is how they drift).
   - Persistence: every row → the config file via this subsystem.
2. **Appearance** (`packages/client/src/settings/AppearanceTab.tsx`), chrome theming,
   persisted to the config file's chrome family (section 1.2; the `chrome-*` and
   `sidebar-*` keys are Kelpi-owned and never reach the ghostty file): preset chrome-theme
   gallery; export/import as `.nextheme` file or copy/paste share code; light/dark/system
   chrome appearance; per-color chrome overrides (separate light/dark buckets, editing the
   currently-resolved scheme); agent status dot colors; sidebar color intensity +
   fill/stroke opacities; TERMINAL theme picker ("None (Custom)" + the 10 built-ins of
   section 11; writes `theme` to the GHOSTTY config, or removes it) with custom background
   color when no theme + background opacity slider (ghostty keys, `set-ghostty-setting`);
   search-highlight colours (`search-match-*`); status-bar system stats (per-metric
   toggles, sparkline style/color/width).
3. **Repositories**: the repo registry (`packages/client/src/settings/RepositoriesTab.tsx`):
   a filter field and a "Show auto-detected" toggle (`:212-236`), a path field beside Scan
   Directory and Add Repo (`:238-293`), an editable name per row (`:328`) and the
   "Auto-detect from pane directories" toggle (`:429-435`). In the desktop app (#283) the two
   buttons pressed with the path field EMPTY open the native folder panel, as the shipped
   app's `NSOpenPanel` did, and then scan or add the folder chosen; a cancel does nothing and a
   typed path is used as typed (`:131-198`). In a browser there is no panel and the buttons stay
   disabled until a path is typed. The panel's answer comes back through the daemon's
   `choose-folder-dialog` round trip (`packages/daemon/src/ws/desktop.ts`). No branch control
   exists: the default branch is not a registry field, the git service resolves it on demand
   for worktree creation (`defaultBranch`, `packages/daemon/src/git/service.ts:74`, `:287`).
4. **Labels** — label presets (name + color) management; every label applied anywhere
   must exist here (gray default when CLI-created). With no presets, the placeholder sits
   at the vertical centre of the panel below the header row; the caption and the
   "Labels not defined here" adoption section settle at the foot of the tab, and the
   placeholder holds centre until that copy needs more than half of the free height,
   then gives way upward rather than overlapping. With presets the list reads top-down.
5. **Profiles** — the workspace-profile editor (section 9.5). Storeless: reads/writes the
   config file directly.
6. **Keybindings** — see 13.1.
7. **Web** — web-pane favourites: list with inline rename, delete, drag reorder; empty
   state points at the star button in a web pane's URL bar and sits at the vertical
   centre of the panel below the heading (the caption and the footer note settle at the
   foot of the tab). Deep-linkable from a web pane's "Manage favourites…" menu.
8. **Workspaces** (Kelpi-only; `packages/client/src/settings/WorkspacesTab.tsx`): a
   *Workspaces* section: "Confirm before deleting a workspace or closing a tab with active agents" (the GUI
   delete gate; CLI `--force` bypasses regardless), "Expand group when a workspace is
   dropped into it", "Confirm before quitting with active agents" (the ⌘Q dialog; a
   browser client has no ⌘Q and the row says so); a *Tabs* section (workspace-feature.md §12;
   hint "Every workspace has tabs in the title bar, and you can split inside any of them."):
   "A new tab opens" (A terminal in the workspace folder / The same kind as the focused pane /
   An agent; `new-tab-opens`), "New tabs go" (Next to the current tab / At the end;
   `new-tab-position`) and "Panes an agent creates go" (Into the agent's own tab / Into a new
   tab each; `agent-pane-placement`); a *Panes* section: focus-follows-mouse
   toggle + 0–500/25 delay slider, shown only while the toggle is on (section 10); the
   "Copy on select" toggle (`copy-on-select`, default on); the "Middle-click paste" toggle
   (`middle-click-paste`, default on); the `clipboard-write` toggle (OSC 52; the row states that clipboard reads are refused
   regardless); and the "Option as Alt" toggle (`macos-option-as-alt`, section 7.5, default
   off, whose caption states what each value costs because neither is the safe one). Values
   are read straight off the daemon snapshot with no optimistic local state, so two windows
   cannot disagree about what the file says.
9. **Remote** (Kelpi-only): device pairing (`kelpid pair` / `devices` / `url --tailnet`
   in-app) and the section 1.7 daemon registry.

### 13.1 Keybindings tab

- **Global section** (`packages/client/src/settings/GlobalHotkeySection.tsx`):
  global-hotkey row, recorded combo shown as a chip (`⌃⌥Space` style) with an "x" clear
  button (writes `global-hotkey = none`), or "—" when unset; a Record button; subtitle
  "Works from any app. No Accessibility permission required."; "Press again to hide"
  toggle (bound to `global-hotkey-hide-on-repress`, disabled while no hotkey is set); a
  destructive-toned `role="alert"` error when registration failed (the `hotkey-status`
  error string of section 8.3, cleared by any later `ok` report); an amber advisory when
  the hotkey shadows an in-app binding (section 8.5).
- **Action table** (`packages/client/src/settings/KeybindingsTab.tsx`): sections in fixed
  order `Pane Management, Navigation, Workspaces, Tabs, View, Files, Search, Clipboard, Terminal`
  (the web-pane category and `unbind` are excluded). Each row: display name; ALL bound trigger chips
  (configString-sorted), each with an "x" to remove that one trigger (section 5.4); a
  Record button (the inline recorder of section 13.2); a Reset button enabled only when the
  action's trigger list differs from its default list (`reset-keybindings {action}`).
- **Footer**: "Config: ~/.config/kelpi/config" + "Reset All to Defaults" button
  (`reset-keybindings {action: null}`), disabled while no visible action differs from its
  default (`KeybindingsTab.tsx:423-431`).

### 13.2 Recorder sheets

Two recorders, each inline in its own row rather than a sheet (`recordKeyEvent`,
`packages/client/src/settings/recorder.ts`, driven by `KeybindingsTab.tsx:104-140` and
`GlobalHotkeySection.tsx`): arming a row installs a capture-phase `keydown` listener on
`window` that calls `preventDefault`, so the browser's own ⌘W/⌘D never fire and the client
dispatcher (already gated by the Settings overlay, section 7.2) never sees the combo. Both
capture the next key-down as a trigger:

- Acceptance rule: the combo must include ≥1 modifier, UNLESS the key is Escape or an
  F-key (F1–F12) — those are accepted bare.
- A bare key is refused with "Add at least one modifier (⌘, ⌃, ⌥ or ⇧)"
  (`NEEDS_MODIFIER_MESSAGE`, `recorder.ts:92-100`); the row stays armed.
- On capture, run the conflict check (section 8.5). Conflict → show the message in red
  ("Already bound to "X"" / "Already bound to the global hotkey") and stay open for
  another attempt. An action conflict carries a "Rebind it" link that scrolls to the owning
  row and arms it instead (`KeybindingsTab.tsx:248-278`). No conflict → commit and close.
- Action recorder: `excluding` = the action being recorded (re-recording its own combo is
  a silent no-op commit). Commit dispatches `set-keybinding`; the captured chord is shown in
  the row's Record button for 700 ms (`CAPTURED_FEEDBACK_MS`) before the row disarms, or
  sooner when the daemon's broadcast lands first, and a second keystroke during that beat
  does not record again.
- Global recorder: `ignoreGlobalHotkey = true` (structural: the in-app map is the only
  conflict source it consults, and the hotkey is not in it). Commit dispatches
  `set-general-setting('global-hotkey', …)`, which may still fail at OS registration → the
  value is kept and the error label shown, section 8.4.
- Cancel button (also bound to Escape... via the standard cancel action) closes without
  change.

---

## 14. Invariants & edge cases checklist

- One trigger → one action; action → many triggers; menu shows only the FIRST
  (configString-sorted) trigger.
- Trigger matching is exact-modifier-set, physical-key based; capsLock/numpad/fn flags
  never matter.
- The config file stores only the diff from default bindings; "all defaults" = zero
  keybind lines; empty file gets deleted by the keybinding writer.
- Unknown config keys, unknown actions, unparseable triggers, malformed profile lines:
  warn (log) + skip, never fail the parse.
- `close_search` (Escape) falls through to the terminal when no search is active;
  workspace multi-selection intercepts Escape before everything else.
- The client dispatcher fires menu-bar actions too; while a modal overlay (palette,
  Settings, Help, create sheet) is open it consumes only the `close_pane` chord; while a
  chrome text field has focus it fires only menu-bar actions; it never consumes the
  global-hotkey trigger.
- Web priority layer beats the user's map only when a web pane is focused; URL-bar
  editing exempts ⌘←/⌘→/⌘⇧[/⌘⇧]; single-tab ⌘W falls to close_pane.
- Global hotkey registration is transactional (old registration survives a failed swap);
  neither a Settings-set failure nor a launch failure rolls the file back: the configured
  value is kept and the error surfaced as `hotkey-status`.
- Profile assignment storage: null ⇔ "default" ⇔ cleared; `KELPI_PROFILE` always injected,
  always canonical; `KELPI_PANE_ID`/`KELPI_SOCKET`/`PATH` unoverridable; injection is
  spawn-time only; definitions re-read from disk at every spawn (boot restore: one read per
  launch); a recorded agent session's profile overrides the workspace's for its resume
  spawn.
- Profile write-through preserves every non-profile config line; keybinding write-through
  preserves every non-keybind line; general-setting writes preserve everything else
  line-for-line. The three writers are mutually safe on the shared file, and the daemon is
  the single writer; every write is followed by a re-read and a broadcast, and hand-edits
  arrive through the watcher (section 1.4).

---

## Compatibility rationale

These items record the quirks Kelpi preserves on purpose so the pre-port `kelpi` CLI, hook
scripts and saved state (the config file above all) keep working, and where each concern
lives now:

1. **KeyCode encoding is macOS-specific.** `KeyTrigger.keyCode` uses macOS virtual key
   codes (physical, ANSI layout), which don't exist in the browser. The CONFIG-FILE names
   (section 3.4) are the canonical identity (they are stable strings that existing config
   files already contain), and the client maps browser `KeyboardEvent.code` values onto
   them (`"d"` ↔ `KeyD`, `"left"` ↔ `ArrowLeft`, `"["` ↔ `BracketLeft`, `"="` ↔ `Equal`,
   …; `CODE_TO_KEY_CODE`, `packages/client/src/chrome/keys.ts`), preserving physical-key
   matching. The alias table on parse and the canonical names on write are kept, including
   the punctuation asymmetry of section 3.3, so existing config files round-trip
   identically. The numeric keyCodes never appear on the wire or in storage.
2. **Modifier naming**: `super` = ⌘ on macOS and the primary chord modifier (Ctrl) on
   Windows and Linux, applied by canonicalization at match time (section 3.5); the config
   format keeps distinct `ctrl` and `super` names, and storage never conflates them.
3. **Ignored-flag semantics** are re-created in the client: CapsLock, NumLock-style and fn
   state never enter a trigger, and the exact remaining modifier set is compared
   (section 3.1).
4. **Two dispatch layers collapse into one** in the client (a browser tab has no OS menu
   bar). All 80 actions go through a single keydown interceptor, and three behaviors of the
   original split survive: (a) shortcuts do not fire while a modal/palette/secondary
   surface has focus (the one exception is the `close_pane` chord, which closes the
   overlay, section 7.2); (b) conditional actions FALL THROUGH to the terminal when their
   condition fails (markdown-only keys, close_search with no search, web keys on non-web
   panes); (c) the web-pane hard-coded priority table runs before the user map, with the
   URL-bar-editing exemptions and single-tab ⌘W falling to `close_pane`. The Electron
   shell's native menu is meant to derive its accelerators from the binding map (first
   trigger per action) so the map stays the single source of truth (section 7.1).
5. **Browser-reserved shortcuts**: ⌘W/⌘N/⌘T/⌘L etc. are meaningful to the browser chrome
   for the plain web client. The Electron shell intercepts them; a plain browser tab
   cannot always (⌘W especially). The defaults table stays as specified for the shell, and
   the web client is where the browser may steal a default.
6. **Config ownership lives in the daemon.** Parsing/writing `~/.config/kelpi/config` is
   daemon-side (single writer, `SettingsService`), and the three surgical writers keep
   their preservation guarantees (sections 1.3, 1.6, 5.3): users hand-edit this file, and
   the writers never clobber unrelated lines or comments outside their own key family. The
   daemon watches the file (section 1.4; a deliberate departure from the pre-port app,
   whose long-lived clients could be asked to relaunch), and profiles are re-read fresh at
   every PTY spawn.
7. **Keybindings are client-relevant state**: the daemon exposes the `keybind` lines to
   clients over the WS protocol so web and Electron clients render and dispatch from the
   same map, and accepts the mutation verbs of section 5.4 (`set-keybinding`,
   `reset-keybindings`) plus `set-general-setting`, each persisting with the same
   diff-vs-defaults file format so the file stays compatible with hand edits and with the
   pre-port app. The verbs are WS-only, not `WIRE_COMMANDS`: the pre-port CLI has no way
   to send them, and a new CLI verb would be a compatibility surface owed forever.
8. **Global hotkey is host-OS functionality.** It belongs to the Electron shell
   (`globalShortcut.register`), not the daemon or web client. Kept: staged-swap error
   handling (registration failure never loses the previous working hotkey), keep-and-warn
   on both the Settings-set and the launch path (section 8.4), the hide-on-repress toggle
   behavior (a Kelpi window focused + hideOnRepress → hide; else present the main window),
   and the shadowing guard (an in-app binding equal to the global hotkey never fires). The
   trigger still serializes as `global-hotkey = <configString>` in the shared file; the
   shell translates it to an Electron accelerator string.
9. **Profiles: PTY env injection lives in the daemon.** The daemon owns PTY spawn, so it
   implements `mergedEnvVars`: `KELPI_PANE_ID` first, `PATH` with the bundled `kelpi`
   CLI's directory prepended, `KELPI_SOCKET` when there is a TCP route, then sorted profile
   vars minus reserved keys, and `KELPI_PROFILE` forced last. Tilde expansion of profile
   values happens at resolution time (daemon-side, against the daemon's `$HOME`).
   `normalizedAssignment` (null ⇔ "default") is preserved in the daemon's workspace state
   and in the `workspace-profile` / `workspace create --profile` wire handling: the CLI
   contract depends on it. The pre-port app injected `NEX_PANE_ID` and `NEX_PROFILE`; Kelpi
   injects only `KELPI_*` so the two can run side by side with no shared environment.
10. **The `theme` config key** maps to ghostty theme filenames. It matches the same 10 ids,
    the daemon resolves the theme file to a palette itself (there is no libghostty) and
    serves it live (section 11). The key stays read-only-from-file, and the user's own
    ghostty `theme` line wins over it.
11. **Focus-follows-mouse and its delay** are client-side view behavior (hover timers per
    section 10) but the SETTING is stored in the shared config file; the daemon serves it
    to clients with the rest of general settings.
12. **tcp-port** keeps its key for CLI back-compat. The daemon IS the network server, so the
    key names the control socket's optional `127.0.0.1` listener, bound once at daemon
    start; the port is written whether or not it could bind, and the bind outcome is
    reported separately (section 12).
13. **Settings UI parity**: the Settings surface keeps the recorder semantics
    (capture-next-chord, modifier requirement except Escape/F-keys, inline conflict
    message with retry), per-trigger remove chips, per-action reset (enabled only when
    differing from default), reset-all, and the profiles master-detail editor with the
    locked `KELPI_PROFILE` row, `:`/`=` input stripping, reserved `default` name, and
    write-through (on blur, Enter and structural change) against the config file.
14. **Count sanity for tests**: 81 enum cases total; 80 bindable (excludes `unbind`);
    19 ship unbound (`open_diff`, `toggle_sync_input`, the three `*_markdown_font_size`,
    the three single-band toggles, 11 `web_*`); the default map has exactly 64 trigger
    entries (61 distinct actions bound; focus next/prev and `increase_terminal_font_size`
    own two triggers each). The Settings table shows 69 actions (80 minus the 11 hidden web
    actions).
