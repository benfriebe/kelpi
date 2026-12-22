# Terminal Surface Subsystem — Behavioral Specification

This document specifies Kelpi's terminal layer: how a PTY is spawned and torn down, how its
emulator state is kept server-side, how programmatic and interactive input reach it, and how the
events it raises (title, pwd, exit, notifications, clipboard) flow back into app state. The layer
is split across a headless TypeScript daemon owning PTYs + terminal state (node-pty +
`@xterm/headless`), a web client rendering with ghostty-web, and thin Electron/remote shells. Each
section ends with a **Location** note saying where the capability lives
(`daemon/PTY`, `daemon/vt`, `client`, or split).

Implementation index:

- `packages/daemon/src/pty/manager.ts`: PtyManager: spawn/kill, inherited env, cwd, resize, sync-input byte mirroring
- `packages/core/src/env/merged-env.ts`: spawn-time environment composition (`mergedEnvVars`, `resolveProfileEnv`)
- `packages/daemon/src/term/service.ts`: server-side terminal state (`@xterm/headless`): capture, snapshot, modes, OSC parsing
- `packages/daemon/src/pty/input.ts`: `pane send` / `pane send-key` encoding (paste pipeline, named keys)
- `packages/daemon/src/ws/streams.ts`: PTY streams to attached clients: attach replay, resize, flow control
- `packages/daemon/src/ws/desktop.ts`: ⌘-click targets, image paste, drop text, external-editor hosting, and the
  shell round trips (the dropped-file lookup of section 12.4)
- `packages/daemon/src/handlers/app/osc-notifications.ts`, `clipboard.ts`: OSC 9/777 and OSC 52 delivery
- `packages/client/src/terminal/TerminalPane.tsx`: the pane host: keyboard/mouse/IME, resize measurement, focus, accessibility
- `packages/client/src/app/open-file.ts`: drag-drop onto a terminal, shell escaping
- `packages/client/src/app/dropped-files.ts`, `packages/shell/src/dropped-files.ts`: reading a
  Finder drop's paths through the shell (#288)
- `packages/daemon/src/seams.ts`: the internal interfaces (section 14)
- `packages/daemon/src/host/`: the terminal host, which owns the PTYs so shells outlive a daemon
  restart; specified separately in [terminal-host.md](terminal-host.md)

---

## 1. Concepts and ownership model

Kelpi has exactly one **surface** per terminal pane. A surface bundles:

1. A PTY with a spawned child process (login shell by default, or an explicit command).
2. Terminal emulator state (grid, scrollback, modes like DECCKM/bracketed-paste, selection).
3. A renderer (a ghostty-web canvas in the client) presenting that state.
4. An input translator (browser key events → terminal byte sequences / control functions).

The four are split between the daemon and the client:

| Responsibility | Owner |
|---|---|
| PTY spawn/kill, env, cwd, command, SIGWINCH | **daemon** (node-pty, `packages/daemon/src/pty/manager.ts`) |
| Terminal emulation state (grid, scrollback, modes, title/pwd OSC parsing) | **daemon** (`@xterm/headless`, `packages/daemon/src/term/service.ts`), kept server-side so capture, sync-input, and multiple attached clients all see one truth |
| Rendering | **client** (ghostty-web, `packages/client/src/terminal/renderer.ts`) |
| Key-event → bytes translation | split: the client translates for interactive typing (the engine, plus the pane's own kitty-keyboard and mouse encoders, sections 10.2 and 11); the **daemon also translates** for `pane send-key` / sync-input so those work with zero clients attached (`packages/daemon/src/pty/input.ts`) |
| Focus / occlusion / scale | client (render concerns only); the daemon keeps a "focused pane" notion per attached client for notification suppression (`packages/daemon/src/ws/sync.ts:2609-2616`) |

### 1.1 Key identity: `paneID`

Every surface is keyed by the pane UUID (`paneID`). All cross-layer routing —
socket commands, sync groups, notifications, capture — resolves through this key.
Every event raised by the terminal state service (`packages/daemon/src/term/service.ts`) and
by the PTY manager natively carries the `paneID`; there is no reverse lookup from a raw
surface handle anywhere in the system.

### 1.2 Registry semantics (`SurfaceManager`)

A single process-wide registry `Map<paneID, PtyEntry>` (`PtyManagerImpl.entries`,
`packages/daemon/src/pty/manager.ts:128`) with these behavioral guarantees:

- **Duplicate-create guard**: `spawn({paneID, ...})` is a no-op if a PTY for that paneID
  already exists (`manager.ts:155`). Racing creators exist by design: a CLI `pane create`
  can race boot restore (`packages/daemon/src/boot/resume.ts:122-127`); *first caller wins*
  and the second never replaces the live PTY. `spawnPaneIfShell`
  (`packages/daemon/src/handlers/pane/support.ts:200-253`) and the terminal state service's
  `attach` are idempotent in the same way.
- **Persistence across workspace switches**: switching workspaces unmounts the pane's renderer
  in the client but never destroys the surface. The PTY keeps running and the emulator keeps
  consuming output: PTY + vt state live server-side regardless of what any client shows, and
  the client never tears down / re-spawns on workspace switch; it re-attaches to the existing
  server-side surface and receives a replay (section 4.1).
- **Destroy is explicit**: only `kill(paneID)` (pane closed, shell exited, workspace deleted,
  external editor finished) frees the surface. `killAll()` on daemon shutdown.
- Registry also holds per-workspace **sync groups** (section 8).

### 1.3 Surface lifecycle state machine

```
                createSurface(paneID, cwd, opts)
    (none) ─────────────────────────────────────────▶ ALIVE
                                                        │
       child process exits (shell `exit`, editor quits) │──▶ emits "process exited" event
                                                        │    app decides: close pane /
                                                        │    flip markdown pane out of
                                                        │    external-editor mode / evict
                                                        │    parked pane  → destroySurface
                                                        │
                destroySurface(paneID)                  ▼
    ALIVE ─────────────────────────────────────────▶ (freed: PTY killed, state dropped)
```

Events that trigger `kill` (all initiated by daemon logic, not by the surface itself):

- `closePane` (user ⌘W, CLI `pane close`, process-exit auto-close)
- workspace deleted (all its panes' surfaces)
- markdown external editor exits (`pane-process-terminated` on a markdown pane using `$EDITOR`
  in a surface → release that surface's terminal state, keep the pane, flip back to preview
  mode; section 7.3)
- a *parked* pane's process dies → evict from parked lane + destroy
- daemon shutdown (`killAll`)

**Teardown**: `kill` sends `SIGHUP`, waits a short grace (`DEFAULT_KILL_GRACE_MS`, 300 ms)
and escalates to `SIGKILL` for a child that traps or ignores SIGHUP
(`packages/daemon/src/pty/manager.ts:279-296`). The pane leaves the registry immediately, so
`has()` is false and a fresh spawn may reuse the id while the old child is still being reaped
(a stale exit from that child is then ignored, `manager.ts:404-417`). Teardown never blocks the
daemon event loop waiting for a stubborn child, and one stuck teardown never serializes every
later teardown behind it (the pre-port app accepted that head-of-line-blocking flaw,
issue #136; Kelpi does not). `killAll()` resolves within `DEFAULT_KILL_ALL_TIMEOUT_MS` (2 s)
even if a child never reaps.

**Location**: daemon owns the registry and lifecycle. `spawn`/`kill` are `PtyManager`
operations; process-exit is a node-pty `onExit` event.

---

## 2. PTY spawn configuration

`PtyManager.spawn` (`packages/daemon/src/seams.ts:33-51`) takes:

```ts
interface PtySpawnOptions {
  paneID: string;            // UUID; key for everything
  cwd: string;               // absolute path; default when the pane model created it: os.homedir()
  env: ReadonlyArray<readonly [string, string]>; // the ORDERED overlay from section 2.1
                             // (already includes KELPI_PROFILE)
  cols: number;              // birth grid (section 2.4)
  rows: number;
  shell?: string;            // login shell resolved by the caller; undefined = user's default shell
  command?: string;          // optional; when set, run this instead of the login shell.
                             // Only used for markdown external-editor panes
                             // (e.g. `vim '/path/to/file.md'`, packages/daemon/src/content/external-editor.ts).
}
```

Background opacity is a render concern only (section 3.2) and never reaches the PTY.

### 2.1 Environment injection

The spawned PTY environment = inherited daemon env (see the inheritance rule below), overlaid
with an **ordered** list built as follows (`mergedEnvVars`,
`packages/core/src/env/merged-env.ts:89-106`, pure function, unit-tested):

```
1. KELPI_PANE_ID = <paneID UUID string>            (uppercase-hyphen UUID, e.g. "8F14E45F-...")
2. PATH          = <helpersDir> + ":" + <inherited PATH or "/usr/local/bin:/usr/bin:/bin">
3. KELPI_SOCKET  = tcp:127.0.0.1:<port>             (only when the daemon has a TCP control listener;
                                                     routes the pane's `kelpi` CLI back to THIS daemon
                                                     rather than the shared default socket)
4. ...profile vars, sorted by key ascending, EXCLUDING reserved keys
```

- **Reserved keys**: `KELPI_PANE_ID`, `KELPI_SOCKET`, `PATH` (`RESERVED_ENV_KEYS`,
  `merged-env.ts:18-23`). Profile entries with these names are silently dropped, built-ins
  always win.
- `helpersDir` is the directory containing the bundled `kelpi` CLI, handed to the daemon by
  the shell as `KELPID_HELPERS_DIR` (`packages/daemon/src/boot/compose.ts`). Its purpose: the
  `kelpi` binary must be found on PATH inside every pane (on macOS it also disambiguates from
  the `Kelpi` app binary on case-insensitive filesystems). It is prepended to the PATH the pane
  starts with, but the pane is a login shell (#280), so `path_helper` and the user's rc files
  decide the final order and an earlier `kelpi` (such as `/usr/local/bin/kelpi`) can come
  first. Routing never depends on it: the pane's `KELPI_SOCKET` names its own daemon. With no
  helpers dir (headless/dev boot) PATH is the inherited PATH untouched, never a leading `:`
  (`packages/daemon/src/handlers/pane/support.ts:164-171`).
- The `KELPI_SOCKET` route is read at env-build time, not captured, so it exists only once the
  run-dir control server has bound its TCP listener and survives a live re-bind
  (`compose.ts:916-920`). The CLI honours the `tcp:` form and silently falls back to the
  default socket for anything else.
- The profile env dict arrives with `KELPI_PROFILE=<profileName>` already merged in by the
  profile resolver (`resolveProfileEnv`, `merged-env.ts:57-66`): the profile reader
  (`createProfileReader`, `packages/daemon/src/boot/config.ts:100-107`) reads
  `~/.config/kelpi/config` fresh on every call (no caching), the resolver takes the named
  profile's vars (empty for the virtual `default` profile unless the user defined vars), and
  sets `KELPI_PROFILE=<name>` **last** so a config line spoofing `KELPI_PROFILE` loses.
  Unassigned workspaces resolve profile name `"default"` — so **every** pane ends up with
  `KELPI_PROFILE` set (the CLI reads `KELPI_PANE_ID` / `KELPI_PROFILE`,
  `packages/cli/src/env.ts:36-64`). A non-`default` name with no `profile` lines behind it is
  still injected but logged once as a probable typo (`support.ts:173-190`). No `NEX_*`
  variable is injected: Kelpi and the pre-port app share no environment by design
  (`merged-env.ts:2-7`).
- **Inheritance rule** (`buildEnv`, `packages/daemon/src/pty/manager.ts:369-401`): the daemon's
  `process.env` is copied minus every key matching `CLAUDE_*`, plus `CLAUDECODE` and
  `AI_AGENT` (`inheritableEnvKey`, `manager.ts:96-98`). Those describe whatever Claude session
  happened to launch the daemon, and leaking them into a pane made every `claude --resume`
  think it was a child of a session that no longer existed. The daemon's own `$TERM` is never
  inherited: the pane gets the configured default (`xterm-256color`) unless the overlay carries
  a `TERM` of its own. `COLORTERM=truecolor` is set when absent. The overlay applies after the
  filter, so a profile that deliberately sets `CLAUDE_CONFIG_DIR` still lands. On macOS, if
  neither the daemon nor the pane/profile provides `LC_ALL`, `LC_CTYPE`, or `LANG`, the pane
  gets `LC_CTYPE=UTF-8`; this keeps Unicode prompt widths correct for daemons launched without
  a locale (such as from Finder) while preserving every explicit locale choice.
- **zsh integration** (`applyShellIntegration`, `packages/daemon/src/pty/shell-integration.ts`):
  an interactive zsh (the resolved shell's basename is `zsh` and there is no `command`) gets
  `ZDOTDIR=<data dir>/shell-integration/zsh`, applied after the overlay. Whatever `ZDOTDIR` the
  inherited env or the profile set travels in `KELPI_ZSH_ZDOTDIR` (absent when there was none).
  zsh reads the daemon's `.zshenv` from there first; it restores `ZDOTDIR` (or unsets it),
  sources the user's own `.zshenv`, and in an interactive shell adds the `precmd` / `chpwd`
  hooks that report the directory (section 7.2; `chpwd` stays quiet until the first `precmd`). zsh then reads `.zprofile`, `.zshrc` and
  `.zlogin` from the user's `ZDOTDIR` as usual. The daemon writes the file at boot
  (`installShellIntegration`, rewritten only when its content changed); a `:memory:` daemon,
  a failed write and `KELPID_SHELL_INTEGRATION=0` all spawn without it. Other shells and
  nested zsh instances get no directory reporter.
- **Local Codex sessions** (agent-lifecycle.md §2.2). If `codex` is executable on the pane's
  `PATH`, the integration prepends its private `codex-bin` directory. zsh checks in
  `preexec` before a command containing `codex`, after startup files and project loaders
  have set the search path. Other interactive shells get the launcher on their
  initial `PATH`, which their startup files can change. The launcher removes itself from
  `PATH`, checks for `--no-daemon` support at invocation time and executes the user's CLI.
  Absolute paths, custom functions and startup files that replace `PATH` in other
  shells can bypass it. `KELPI_CODEX_ISOLATION=0` disables just this part.
- `PWD` is the pane's resolved cwd: node-pty sets it on every spawn. This is what keeps a
  shell on the logical path it was given (`/var/folders/…`) instead of `getcwd()`'s physical
  one, which its first OSC 7 would otherwise store.
- Injection is **spawn-time only**. Live PTYs keep their birth env; changing a workspace's
  profile affects only later spawns.

Every spawn path injects this env identically through `spawnEnvVars` / `restoreEnvVars`
(`support.ts:156-192`, `packages/daemon/src/boot/resume.ts:98-119`):

1. workspace create → first pane
2. split / `pane create` (GUI or CLI)
3. daemon-restart restore of persisted shell panes (per-workspace profile; profiles are read
   once per launch batch, and a pane with a recorded resume tuple spawns under the tuple's
   profile instead, see 2.3)
4. markdown external-editor surface (with `command`): spawned by the "$EDITOR" chip's wire
   command `markdown-external-editor {pane_id, action:'open'}`
   (`packages/daemon/src/ws/desktop.ts:338-341`), never by ⌘E, whose binding only toggles
   the built-in editor or closes a running session (`packages/client/src/App.tsx:1186-1195`)
5. reopen-closed-pane (restores a shell pane; then, if an agent session id was captured,
   types the resume command — see 2.3)
6. ~~lazy view-mount fallback~~ (none: a client's `attach-pane` never creates a PTY; it only
   sizes, snapshots and subscribes (`packages/daemon/src/ws/streams.ts:351-397`,
   `packages/daemon/src/ws/sync.ts:1943-1970`), and a pane with no terminal state replays an
   empty snapshot. Its first geometry report may release a deferred spawn (section 2.4). The
   duplicate-create guard still matters for a CLI `pane create` racing boot restore.)

### 2.2 Working directory and command

- `workingDirectory` is passed straight to the PTY spawn as `cwd`. Defaults: new pane model
  defaults to the user's home directory; splits inherit the source pane's current
  `workingDirectory` (which tracks live pwd via OSC, section 7.2); `pane create --path` /
  `pane split --path` override. A requested directory that is missing or not a directory
  would make the child die instantly (the spawn's chdir fails), so `resolveSpawnCwd`
  (`packages/daemon/src/pty/manager.ts:100-110`) falls back to `$HOME`, then to `/` if even
  that is gone.
- `command == undefined` → spawn the user's login shell: the explicit `shell` option, else
  `$SHELL` from the merged env, else `/bin/sh` (`resolveShell`, `manager.ts`), started **as a
  login shell** with `-l` (`LOGIN_SHELL_ARGS`, #280), as macOS terminals do. A daemon started by
  the app inherits launchd's bare `PATH=/usr/bin:/bin:/usr/sbin:/sbin`; only a login shell reads
  `~/.zprofile`, where Homebrew and most PATH setup live.
  `command` set → the command is hosted as `<shell> -c <command>` (`manager.ts:165-170`); an
  empty or whitespace-only command is ignored so a blank field can never turn an interactive
  pane into `sh -c ''` (an instant exit). When the command exits the surface reports
  child-exit (section 7.3) rather than lingering: node-pty `onExit` is the signal uniformly.
- A spawn that throws on a shell other than `/bin/sh` (a broken `$SHELL`) is retried once on
  `/bin/sh` (`manager.ts:172-195`). If that also throws, the manager reports the error and
  emits a synthetic exit with code `-1` on the next tick (`reportSpawnFailure`,
  `manager.ts:420-427`), so the normal process-exited path (section 7.3) runs instead of the
  pane waiting forever.
- Font size and scale factor are render concerns (the client reads them from the resolved
  appearance, section 3.2).

### 2.3 Post-spawn typed commands (restore/resume)

After restoring surfaces on daemon relaunch (and on reopen-closed-pane), the daemon *types* an
agent resume command into the pane rather than spawning with it:

```
sleep 2 seconds   // let the shell finish printing its prompt (RESUME_SETTLE_DELAY_MS)
sendText(paneID, "claude --resume <sessionID>", {bare: false})     // or "codex resume <sessionID>"
```

- `sendText` with `bare=false` = write text + press Enter (section 9.1).
- The session id passes a shell-safety allowlist first (`isSafeSessionID`,
  `packages/core/src/agent/session.ts:31-42`): non-empty, ≤128 chars, ASCII alphanumerics
  plus `.`, `_`, `-` only. Fails → `resumeCommand` returns null and the resume is skipped
  entirely (never typed).
- The 2-second delay (`RESUME_SETTLE_DELAY_MS`, `session.ts:87`) is a heuristic that lets the
  shell finish printing its prompt.
- **Profile of a resumed pane**: a resume tuple carries the `KELPI_PROFILE` the session was
  launched under. When present, and the id passes the allowlist, the pane's env is resolved
  from that profile (`sessionProfileName`) rather than the workspace's current assignment,
  so the resumed agent lands in the environment it knows
  (`packages/daemon/src/boot/resume.ts:110-150`,
  `packages/daemon/src/handlers/pane/support.ts:149-160`). A tuple whose id will never
  produce a typed command does not drag its profile into the pane. A resume into a pane the
  spawn gate (section 2.4) is still holding flushes the spawn first.

**Location**: daemon (node-pty `spawn({file, args, cwd, env, cols, rows})`). The env-merge
function is a pure, tested function with contractual ordering and reserved-key filtering
(`mergedEnvVars`).

### 2.4 Spawn geometry: last-known grid and the deferred spawn gate

The server emulator does not reflow on a column change (section 5.2), so a shell born at
80×24 and resized a moment later leaves a wrongly-wrapped prompt in scrollback forever. Every
spawn path therefore settles the birth grid before it spawns:

- **Last-known geometry** (`packages/daemon/src/pty/geometry.ts`): every client attach and
  every resize records the pane's grid, persisted to `pane-geometry.json` beside the database
  (memory-only for a `:memory:` daemon), debounced 750 ms and capped at 500 panes. Every spawn
  path asks `sizeFor(paneID)` first: the pane's own last size, else the most recent size any
  pane reported. The file is a cache, never a source of truth; a missing or corrupt one costs
  exactly the fixed-grid behaviour, and nothing here throws into a spawn path.
- **Deferred spawn** (`packages/daemon/src/pty/spawn-gate.ts`): a pane the cache has never
  seen (a fresh install's first pane, a split's child, a markdown pane's first "$EDITOR"
  session) is offered to the gate, which holds the spawn until the client's first geometry
  report for that pane (`report()` runs it synchronously at that size, before the attach that
  carried it snapshots),
  a hard timeout (`DEFAULT_SPAWN_DEFER_TIMEOUT_MS`, 2 s, then the caller's fallback size), or a
  demand (`flush()`: a keystroke, a `pane send`, a resume command, or a `pane capture`, which
  flushes explicitly, `packages/daemon/src/handlers/pane/input.ts:95-98`). `cancel()` is wired
  to `pty.kill`, so a pane closed while deferred never spawns. Exactly one spawn runs per pane
  and a throwing callback is reported and swallowed.
- **Policy** (`packages/daemon/src/boot/compose.ts:443-448`): the gate defers only while a
  client is attached or inside the boot window where one is expected; the fallback-to-latest
  read is a good guess but not a reason to skip waiting, so a pane whose own size is unknown
  is deferred even when `latest()` has an answer (`compose.ts:921-928`). A headless daemon
  (the CLI-only flows) spawns immediately as before.
- Fallback grid: `DEFAULT_COLS`/`DEFAULT_ROWS` = 80×24. Both `spawnPaneIfShell`
  (`packages/daemon/src/handlers/pane/support.ts:222-253`) and boot restore
  (`packages/daemon/src/boot/resume.ts:159-195`) re-read store state when the deferred spawn
  finally runs, since the pane may have been closed or retyped in the meantime.

---

## 3. Ghostty configuration

### 3.1 Config sources and precedence (low → high)

1. The client renderer's compiled-in defaults (ghostty-web).
2. **Kelpi defaults the user can override**: the four search-highlight colours are kelpi-config
   keys in `~/.config/kelpi/config` (`packages/core/src/config/chrome.ts:52-66`, defaults at
   `chrome.ts:75-78`, parsed at `chrome.ts:253-268`):

   ```
   search-match-color = #F2D027
   search-match-text-color = #000000
   search-match-current-color = #FF7A00
   search-match-current-text-color = #000000
   ```

   (High-contrast in-terminal search match colors, aligned with the markdown find overlay.)
   Every search highlight in Kelpi is drawn by Kelpi itself (the terminal's search-highlight
   layer, the injected markdown/diff find script, the web pane's find script), so there is no
   defaults file laid under the user's ghostty config; an unparseable or blank value keeps the
   default. In a terminal the first pair paints every visible match and the `-current` pair the
   selected one: they reach the engine as the theme's `searchBackground` / `searchForeground` /
   `searchSelectedBackground` / `searchSelectedForeground` (ghostty's `search-background` and
   `search-selected-*` roles, section 7.7), never as the selection colours, so a drag-selection
   keeps the theme's own.
3. User's `~/.config/ghostty/config` (or whatever `KELPID_GHOSTTY_CONFIG` names,
   `packages/daemon/src/settings/service.ts:85-93`): the daemon parses it and serves the
   resolved appearance to every client, so the user's existing Ghostty setup (font, theme,
   colors, padding) applies to Kelpi terminals. `config-file` includes are not followed
   (`packages/daemon/src/settings/ghostty.ts:1-24`). `theme = <name>` is resolved by the
   daemon against the ghostty theme search directories (`packages/daemon/src/settings/theme.ts`;
   `KELPID_GHOSTTY_THEME_DIRS` replaces the search path): a theme file's six document colours
   and `palette = N=#hex` lines are understood, includes inside a theme are not followed, and
   nothing here ships a palette. A name that resolves to nothing keeps the current palette and
   the reason is shown in Settings ▸ Appearance.
4. There is **no override file**. When the user changes background color/theme/opacity in
   Kelpi Settings, the daemon writes the key (`theme`, `background`, `background-opacity`, …)
   straight into the user's ghostty config, atomically and preserving every unrelated line
   (`commitGhostty`, `service.ts:465-473`; the file is created only when a write needs
   somewhere to land, never removed). Both config files are watched; any change re-reads both
   and, only when the resulting snapshot actually differs, broadcasts `settings-changed`, so
   **live surfaces re-theme without respawn** (`service.ts:1-24`).

### 3.2 Config keys Kelpi itself reads

The daemon reads these keys out of the user's ghostty config (`parseGhosttyAppearance`,
`packages/daemon/src/settings/ghostty.ts:11-70`) and serves them on the settings snapshot's
`appearance` object (`packages/daemon/src/settings/service.ts:310-328`):

- `background` (RGB color) — note this is the *resolved* value, i.e. after any `theme` is
  applied, so reading it back after a theme change yields the theme's background. A resolved
  theme's background applies only when the config names no `background` line of its own
  (`hasExplicitBackground`); an explicit line always wins (`service.ts:226-239`).
- `background-opacity` (double, 0..1; default 1.0)
- `font-family` (repeated lines accumulate into a fallback stack; `font-family = ""` clears
  it) and `font-size`
- `theme` (verbatim, it may be `dark:X,light:Y`; resolved as in section 3.1)
- `window-padding-x`, `window-padding-y` (whole pixels, rounded and clamped to 0–64; unset
  means the client's shipped default)
- `adjust-cell-height` (pixels or percentages of the measured row, for local Ghostty-rendered
  panes). A pixel count is in device pixels, as in Ghostty, so the client divides it by the
  display's scale and rounds to a whole CSS pixel; a fractional pixel count is refused, as
  Ghostty refuses it. The daemon keeps the configured value within -64 to 64 pixels or -100% to
  200%. The client is the one place a shrink is limited: a row can lose its 2 pixels of padding
  and no more, whichever unit asked. Settings ▸ Appearance ▸ Row height writes a percentage
  (-20% to 100%, where 0 removes the key).

`isDark` is computed once from the resolved background by the daemon so its rendered
markdown/diff HTML and the client chrome cannot disagree.

These drive: pane container fill, markdown/scratchpad/diff pane backgrounds (so non-terminal
panes match the terminal), window transparency compositing, and layer opacity
(`opacity >= 1.0` → opaque layers). On appearance change the daemon updates the snapshot and
broadcasts `settings-changed` so terminal and non-terminal panes re-render.

There is no separate app-side store for appearance: a Settings change is written into the
ghostty config itself (section 3.1), so the file is the single source of truth at startup and
after a hand edit alike.

**One exception, on a phone only: the phone's own text size** (phone UI rebuild B3). A pinch on a
phone's terminal sets a size for THAT PHONE, kept in its `localStorage`
(`kelpi.phone.terminal-font-size`, whole sizes from 9 to 20; `packages/client/src/terminal/phone-font-size.ts`)
and never written to the ghostty config or sent as `pane-font-size`, both of which are shared with
the desktop. Under the phone form factor `TerminalPane` draws every terminal at that size over the
per-pane and daemon-wide sizes; with none stored, or on any other form factor, the order above is
unchanged. A change of the phone's size is applied to the LIVE engine (`renderer.setFontSize`, the
engine's own option setter) and the pane then re-measures its grid, rather than rebuilding the
engine as a config font change does (section 5.1 says what the re-measure means for a mirrored
pane).

**Location**: split. The daemon parses the user's ghostty config and the kelpi config and
serves font/theme/colors to ghostty-web clients as a "resolved appearance" object shared by
every client, so terminal and non-terminal panes agree. Live re-theme = the daemon pushes
`settings-changed`; clients re-style without touching PTYs.

---

## 4. Rendering & visibility management (client-side concerns)

The web client's rendering obligations:

- **Draw on output**: when the emulator processes new PTY output, the visible view repaints.
  (A surface created while hidden/occluded once got zero draws and stayed blank, issue #194.
  The client subscribes to the pane's PTY stream and paints whenever bytes arrive, and a
  re-attach always brings a full replay, section 4.1.)
- **Zero-size guard**: never propagate a zero-size layout to the renderer or the PTY;
  transient zero bounds occur during re-parenting/layout. Skip, and sync when real bounds
  arrive (the "initial-size rescue": first non-zero layout pass forces a size-sync + draw).
  The daemon enforces the same guard on its side (`packages/daemon/src/ws/streams.ts:405-410`,
  `packages/daemon/src/pty/manager.ts:257-264`).
- **Reattach re-sync**: when a pane's view re-enters the visible hierarchy (workspace switch
  back, split collapse), re-assert its pixel size and request a repaint after layout settles.
- **Occlusion**: hidden panes have no renderer at all (the mount policy in section 4.1
  unmounts them), so no render loop runs for them; the daemon keeps consuming PTY output
  regardless.
- **Opacity**: layer opacity flips with `backgroundOpacity >= 1.0`; sub-1.0 opacity makes the
  window composite translucently, as CSS alpha on the terminal background.

**Location**: client (ghostty-web). None of this touches the daemon except that the daemon
keeps consuming PTY output for invisible surfaces (backpressure: it never pauses the PTY
because no client is watching, section 4.1).

### 4.1 Attach replay, flow control and renderer mounting

- **Attach contract** (`packages/daemon/src/ws/streams.ts:8-40`, `:351-397`): an attaching
  client gets exactly one `replayGrid` frame immediately followed by exactly one `replay` frame
  (the serialized server-side VT snapshot, taken through `snapshotAsync` so bytes fed but not yet
  parsed are included), and then gapless `output`. The one case with no grid ahead of it is a pane
  the emulator has already disposed, which snapshots as `{cols: 0, rows: 0}`: the replay goes alone
  rather than telling a client to resize an engine to nothing.
  The pane is registered as "attaching" first (live bytes for it are ignored while it is), the
  snapshot is taken, and the continuation flips the pane live **synchronously**, so no I/O
  callback can run between the snapshot settling and the first live byte. The pane's VT modes
  (`pane-modes`, section 10.2) follow right behind the replay.
- **The replay states its own grid** (`replayGrid`, `packages/protocol/src/ws/pty.ts`; issue
  #166). A serialized screen is not width-independent: `@xterm/addon-serialize` writes a
  soft-wrapped row and its continuation with no newline between them, because the row's
  `isWrapped` says a terminal replaying it at the same width will wrap it again at the same
  column. PTY geometry follows exactly ONE client (section 5.1), so every other attached client
  is replaying a snapshot taken at somebody else's width and nothing on the wire used to carry
  the number. The frame is `[cols][rows]` as two uint16 BE — the same payload a `resize` carries,
  read back with `decodeResizePayload` — and the daemon emits the pair from one synchronous
  function at all THREE replay sites: the attach, the settled-resize resync (section 5.2) and the
  flow-control re-seed below. Its bytes are **not** charged to the flow-control window, because a
  client acks what it feeds its engine and it never feeds this frame to anything. Compatibility
  runs both ways and needs no version bump (it is additive within protocol generation 2): an older
  client drops an unknown frame type whole, and a newer client against an older daemon simply
  receives no grid and keeps its own measurement. A client must never apply a grid that arrives
  without its replay — resizing an engine that is then not re-seeded leaves it holding a grid it
  has never been told the contents of — so the grid is held until the replay lands
  (`packages/client/src/connection/pty.ts`).
- Re-attaching an already-attached pane is a geometry update, not a second replay.
- **Flow control** (`PTY_FLOW_CONTROL_WINDOW_BYTES`, 512 KiB,
  `packages/protocol/src/ws/pty.ts:34`): the daemon counts unacked payload bytes per
  (client, pane). Past the window it stops sending to THAT client and queues; past
  `DEFAULT_CLIENT_QUEUE_BYTES` (1 MiB, `streams.ts:73`) it drops the queue, re-seeds the client
  with a fresh `replay`. The `pty-resync` JSON notice precedes that replay, after the snapshot
  succeeds, so clients invalidate old parser state and byte credit before consuming it. The PTY is never
  paused and other viewers are never slowed down: a slow phone must not stall an agent.
- **Renderer mount cap** (`packages/client/src/terminal/mount-policy.ts`): only the active
  workspace's visible panes get a live engine, LRU-capped at `DEFAULT_MOUNT_LIMIT` (12), where
  "used" means focused or newly appeared. Eviction disposes the engine and detaches the PTY
  stream; re-mounting re-attaches and the daemon replays the snapshot, so the pane comes back
  with its screen intact.
- **Posters** (`packages/client/src/terminal/poster.ts`): a terminal pane that unmounts with a
  complete screen leaves a copy of its canvas behind, and when it mounts again (a workspace switch
  back, a pane the cap evicted) the copy stands over the host from the mounting commit until the
  new engine has parsed its whole replay (`TerminalRenderer.onReplayApplied`) and drawn a frame of
  it, or `TERMINAL_POSTER_MAX_MS` (3 s) passes. Without it every switch showed each incoming
  pane's bare fill until its engine caught up. The cache is LRU under a byte budget (128 MB, 32 MB
  on a phone, where iOS caps a page's canvas memory), holds copies rather than the engines' own
  canvases (those keep the engine's listeners and so its WASM memory), and forgets a pane when
  it leaves the daemon's state.
- **Chunked replays** (`packages/client/src/terminal/ingest.ts`): a replay is applied in
  `REPLAY_CHUNK_BYTES` (64 KiB) writes under an `REPLAY_TICK_BUDGET_MS` (8 ms) budget per task,
  so a multi-megabyte snapshot cannot wedge the main thread and stall the flow-control acks.
  A second replay always resets the engine first, a newer replay supersedes one still being
  applied (a CAN byte aborts any escape sequence the cut left open), and live bytes that
  arrive while a replay is pending are held (up to 256 KiB) and released after it painted.
- **The mount flush is budgeted too** (`packages/client/src/terminal/renderer.ts`, issue #78):
  bytes that arrive before the engine exists are queued by the adapter, and that queue is
  drained on the same pump: 64 KiB writes, 8 ms per task, then a `setTimeout(0)` yield, not
  in one loop at `open()`. A pane whose replay beats its engine (a launch, a relaunch, a
  reload, a workspace switch that mounts up to `DEFAULT_MOUNT_LIMIT` panes at once) therefore
  paints its history progressively instead of parsing megabytes in one synchronous WASM call.
  A `reset()` on a live engine abandons whatever the flush had left, for the same reason a
  newer replay supersedes an older one in `ingest.ts`; live bytes that arrive mid-drain go to
  the back of the same queue so ordering is preserved; and a dispose or a poison cancels the
  drain with its timer. The queue's own ceiling is `PENDING_WRITE_LIMIT_BYTES` (1 MiB, the
  daemon's `DEFAULT_CLIENT_QUEUE_BYTES`), and it is trimmed from the oldest chunks BEHIND the
  leading RIS, never by dropping the reset that makes the snapshot behind it the whole screen.
- **Engine startup serialization** (`serializeEngineStartup`, run-F N1): every startup in the
  page runs one at a time, holding the WASM load, `open()`, the geometry and the flush's FIRST
  budgeted tick. The rest of the flush drains outside the gate: once the shared instance exists there is
  only one of it, so a second pane coming up cannot be handed a terminal from another instance,
  and holding a whole parse in the critical section is what made a switch N sequential parses.

---

## 5. Resize handling

- The client measures the pane host in CSS pixels (times `devicePixelRatio` for the canvas),
  the engine derives cols×rows from its cell metrics, and the client reports the grid
  (`attach-pane` sizes and `resize-pane`); the daemon applies it to the server VT and the
  PTY, which delivers SIGWINCH to the child.
- **Debounce**: interactive resizes (split drag, maximize, window resize) fire many
  intermediate sizes. The client debounces 100 ms (`DEFAULT_RESIZE_DEBOUNCE_MS`,
  `packages/client/src/terminal/TerminalPane.tsx:57-70`) so a settled resize sends only the
  final size and the shell gets a single SIGWINCH instead of a redraw storm. The debounce has
  a 100 ms max-wait ceiling (`RESIZE_MAX_WAIT_MS`): a pure trailing debounce starved under a
  continuous divider drag, so the geometry is republished about 10 times a second while the
  drag runs, as a native terminal does. The daemon applies `pty.resize(cols, rows)` and the vt
  dimensions (section 5.2 for the ordering).
- **Scale changes** (the window moves to a display of another scale, for example when an
  external monitor is unplugged): one watcher in the client
  (`packages/client/src/terminal/display-scale.ts`, a `(resolution: Ndppx)` media query re-armed
  at each new ratio plus a window `resize` check) tells every open pane, and the pane hands the
  ratio to ghostty-web's `setDevicePixelRatio` (`0.4.0-kelpi.27`), which reallocates the canvas's
  backing store and repaints. Cells are CSS pixels, so the grid does not change and nothing is
  sent to the daemon, except where `adjust-cell-height` is a pixel count: that is re-resolved at
  the new scale, which can change the row height (and then, like any row height change, clears a
  selection). The xterm fallback follows the ratio itself.
  Before this, a canvas kept the ratio its engine was built with and the text stayed soft until
  a reload.
- **Grid/cell queries**:
  - `gridSize(paneID) → {cols, rows} | null` is answered by the daemon's terminal state
    service (`packages/daemon/src/term/service.ts:690`), and
  - cell size in CSS pixels is client-reported (the engine's font metrics), never known to
    the daemon.

  These are used by the resize overlay: while dragging a divider over a terminal pane it shows
  `"<cols> x <rows>"` from the pane's measured grid; over a pane with no cell size it falls
  back to pixel dimensions `"<w> x <h>"` (`packages/client/src/grid/PaneGrid.tsx:177-182`).
  The `pane resize` CLI reply needs these numbers server-side, so the daemon's vt layer owns
  cols/rows and cell metrics are reported by the rendering client.

**Location**: split. Client measures and debounces; daemon applies to node-pty and vt state;
daemon answers grid-size queries.

### 5.1 Size control: one owner per daemon

With several UIs attached (a desktop window plus a remote/tailnet browser), each measures
its own window and they disagree — and a PTY has exactly one size. PTY geometry therefore
follows exactly **one client at a time**, the *size owner*:

- **Implicit claim**: a connection's FIRST `attach-pane` claims ownership — a freshly
  opened UI sizes the panes, which is the last-connected-wins behaviour that always held.
  Later attaches (workspace switches remounting panes) do NOT move ownership. The one re-arm:
  an owner that let go for rendering nothing (below) claims again on its next attach, so a phone
  back in Terminal from Chat sizes the pane again.
- **Explicit take-back**: the `take-size-control` client message claims ownership at any
  time. The daemon applies the taker's cached geometry to every pane it is attached to in
  one step — no re-measure round trip.
- **Caching**: every client's geometry reports (`attach-pane` sizes and `resize-pane`) are
  always CACHED per connection; only the pane's SIZER's are APPLIED (next rule). The cache
  mirrors what the client currently renders (entries drop on `detach-pane`).
- **The owner sizes what it renders** (phone Chat, CHAT-VIEW.md C6; `ws/sync.ts` `paneSizer`).
  A pane follows the owner while the owner renders it (has a cached geometry for it). A pane the
  owner does NOT render follows the most recent other ready client that does, and that client's
  reports for it apply. Whenever a pane's sizer changes (the owner detaches it, a takeover, a
  claim, a client going away) the pane is put at its new sizer's cached geometry at once. The
  case that made this a rule: a phone that showed an agent's terminal (its first attach claimed
  size control) and went back to Chat detaches the pane, and the pane returns to the Mac's grid
  straight away instead of keeping the phone's until someone takes size control back.
  A detach moves no ownership by itself: while the owner still renders some pane, the broadcast,
  the chip and the phone's menu row are unchanged, and the owner's grid applies again the moment
  it renders the pane again. A pane nobody else renders keeps the grid it has.
- **An owner that renders nothing lets go** (`ws/sync.ts` `reviewSizeOwner`). "Renders nothing"
  means no cached geometry for any pane: it detached them all, or every pane it has attached was
  attached without a measurement and none has come since. When the owner has rendered nothing for
  `SIZE_RELEASE_GRACE_MS` (2 s) without a break, ownership goes to the **most recent other ready
  client that renders any pane**, by connection order, which is the candidate rule of the owner
  disconnect below and the same "most recent renderer" `paneSizer` already gave each of those
  panes, so the release resizes no PTY: it only moves the label. With no such client the owner is
  null (no chip anywhere) and the next claim takes it. The released client's first-attach claim
  is re-armed, so its next `attach-pane` claims ownership again. One `size-control` broadcast
  says all of this. The case it exists for: a phone that took a pane for Terminal and went back
  to Chat renders nothing, and after the grace the Mac owns sizing again and its "Take size
  control" chip goes, where before the phone kept a nominal ownership of panes it no longer showed.
  - **No flapping.** The grace is a debounce on the owner's "renders nothing" state, never on a
    claim: it starts when the owner stops rendering (a later detach does not push it back), and a
    rendered pane (an attach with a size, any `resize-pane`), a take or a departure cancels it.
    Claims stay immediate, because a client that just lost sizing must mirror at once (#166).
    So Terminal → Chat → Terminal inside the grace broadcasts nothing, and an owner lets go at
    most once per stay away; every claim after that is a person opening a terminal.
  - **Why 2 s.** Below it are the machine-speed gaps that are not "rendering nothing": a
    workspace switch detaches the old panes and attaches the new ones in one commit, a pane can
    attach before its first measurement (the 100 ms resize debounce plus layout), and a phone
    remounts its engine on the way back to Terminal. Inside it is a person's quick look, two taps
    on the place toggle with a glance between them. Above it, the Mac's chip is gone before anyone
    has turned from the phone to the Mac. Waiting costs nothing meanwhile: the panes went back to
    the Mac's grid at the detach, by the rule above, and only the chip lingers.
  - A take inside the grace is just a take: ownership moves, the release is cancelled, and the
    deposed owner's claim stays spent, as for any deposed owner. Only a release re-arms.
- **Owner disconnect**: ownership transfers to the most recent remaining ready client that
  has reported any geometry, and that client's cached layout applies immediately — panes
  must not stay frozen at a window that no longer exists. With no candidate the owner is
  null and the next geometry report from anyone claims. A pane the new owner does not render
  goes to its own most recent renderer, by the rule above. A disconnect is immediate, with no
  grace: a release the departing owner was counting down to ends with it.
- **Broadcast**: every ownership change fans out as `size-control
  {ownerClientID}`, and the standing value is replayed to each client at handshake
  completion. A client compares it against its own `welcome.clientID`.
- **UI rule**: the take-back affordance (top bar, `take-size-control` chip) renders ONLY on
  a client that knows the owner is someone else. The owner — and a client with no owner
  known — sees nothing.
- A non-owner's `attach-pane` subscribes at the pane's **current** geometry (its measured
  size is cached, not applied), so the replay it receives matches what the owner set. The one
  exception is the rule above: attaching a pane the owner does not render makes this client
  that pane's sizer, and its size applies as it attaches. Its renderer still mirrors (it is
  not the owner), and since the grid it mirrors is its own, nothing is clipped.
- **The bundled non-owner renderer MIRRORS the owner's grid** (issue #166, `packages/client/src/terminal/TerminalPane.tsx`
  ▸ `ownsSize` / `adoptReplayGrid`). Every replay states the grid it was serialized at (section
  4.1), and the bundled client that does not own PTY sizing resizes its ENGINE to that grid before applying
  the bytes, because the bytes are only meaningful at it: the serializer glues a soft-wrapped row
  to its continuation, and every byte the PTY emits afterwards was composed for the owner's
  screen. The engine sizes its own canvas from cols×rows, so the result is letterboxed top-left
  inside the pane where the box is bigger and **pannable** inside the engine host where it
  is smaller (#178). The host uses explicitly driven `scrollLeft` / `scrollTop` with
  `overflow: hidden` only while mirroring; the pane root, padding, chrome and indicators stay
  fixed. The host is also the containing block for the engine's absolute IME textarea and
  composition overlay, so they pan with the canvas. Engine and selection focus use
  `preventScroll` to keep a click or phone tap from revealing an offscreen caret by moving
  the viewport. The canvas remains unscaled, and pointer coordinates use its scroll-aware client rect.
  Scaling remains rejected, and the owner's rows never re-wrap. Taking size control is still
  available on every form factor: the top bar's chip on a desktop, the overflow menu's "Take size control"
  on a phone (`packages/client/src/phone/PhoneShell.tsx`), and
  `kelpi.window.takeSizeControl` for a plugin chrome.
- **Pan gestures** (#178): horizontal wheel/trackpad deltas pan the mirrored canvas. Vertical
  deltas pan only when the canvas is taller than the host; otherwise they retain the terminal's
  scrollback or application mouse-wheel behavior, including the vertical part of a diagonal
  gesture. The horizontal part likewise reaches the application when columns fit and only
  the vertical axis pans. Pixel, line and page deltas are normalized; control-wheel stays on its existing path.
  A pan axis consumes its gesture even at the edge, so it cannot unexpectedly send terminal
  input there. On phones, a two-finger drag pans in the same axes; vertical movement when rows
  fit goes to scrollback or mouse-wheel reports, with mouse mode latched at gesture start.
  Two-finger pans do not generate clicks, long presses or momentum; the existing one-finger
  gestures keep their behavior. Two fingers are a pan only when their midpoint travels 24 px
  with the distance between them holding; when the distance changes by 24 px first they are a
  PINCH (phone UI rebuild B3, `touch-scroll.ts` `classifyTwoFinger`), which sets the phone's own
  text size (section 3.2) and pans nothing. On a mirrored pane the engine stays on the owner's
  grid through a pinch, so only the canvas changes size and the clip and pan edges follow it; on
  a pane this client sizes, the new cell is a new grid and the PTY is resized once. Offsets clamp when the owner grid or viewer box shrinks and
  reset when mirroring ends, including taking size control and rebuilding the renderer.
  Pixel-only resizes refresh those offsets and indicators even when the measured whole-cell
  grid is unchanged; they do not send redundant PTY size reports.
- **What a mirror does NOT change**: the pane keeps measuring its own box and keeps reporting it,
  because that report is the daemon's takeover cache and the request for this viewer's own fresh
  snapshot. It reports a measurement, never the mirrored grid.
- **The two hand-offs.** Taking size control moves the engine back to this pane's own last
  measurement at once — not through the pane's measure-and-report path, which idles for a hidden
  pane and for a zero-sized box, and would leave the engine stranded on the ex-owner's grid — and
  re-sends that geometry with `force` so the claim reaches the PTY (`resize-pane.force`,
  `packages/protocol/src/ws/messages.ts`). A pane with no measurement at all keeps the mirror
  armed until its first real measurement. Losing size control normally needs nothing: the taker's
  grid change arms the settled-resize resync for every client (section 5.2) and that replay
  establishes the mirror. The exception is a replay that arrived BEFORE the `size-control`
  broadcast reached the view, which the client detects by comparing the last replay's stated grid
  against its engine's, and repairs with one forced `resize-pane` — the daemon treats a forced
  report from a non-owner as "re-seed me" and replays it. One request per hand-off, never a poll.
- **DOM contract** (`data-terminal-mirror` on the pane root, `TerminalPane.tsx`): `<cols>x<rows>`
  while this pane is mirroring another client's grid, absent otherwise. It and
  `data-terminal-clip` below are the two attributes that describe what is ON THE SCREEN when the
  pane's box is not what the engine is drawing; `data-terminal-rows` (phone,
  `terminal/keyboard-inset.ts`) and `data-terminal-cell` keep describing the pane's own
  MEASUREMENT, so the two kinds disagreeing is the mirror working.
- **The clipped side is visible** (#178, `data-terminal-clip` on the pane root): `<cols>x<rows>`
  of the mirrored grid this pane's box is CUTTING OFF, in whole cells, absent when nothing is cut
  off. The mirror attribute says what the canvas is; this says how much of it the user cannot
  see, and the count stays constant while panning (hidden cells on either side combined). Each
  clipped side draws an edge marker inside the fixed pane; panning can reveal left/top markers
  and clear right/bottom markers at the far edge
  (`data-testid="terminal-clip-<left|right|top|bottom>-<paneID>"`), all
  `pointer-events-none` and `aria-hidden` so neither the engine's pointer arithmetic nor the
  pane's accessible content changes. The count is repeated where it can be acted on: the desktop
  take-size-control chip's tooltip (`chrome/TopBar.tsx`) and the phone's take-size-control menu
  row (`phone/PhoneShell.tsx`). A pane that sizes its own PTY, and a mirror that fits inside its
  box, have none of it.

The plugin bridge carries both facts to a replacement renderer as well: every SDK replay frame
states this grid (`grid`, null when the daemon stated none) and presentation states ownership
(`ownsSize`), with the host issuing the two hand-offs' forced reports itself, so a plugin
renderer mirrors the grid exactly as the bundled one does. One difference is deliberate: the
bridge withholds a hidden view's hand-off report until its reveal, where the bundled pane's
ownership effect reports at once (`packages/client/src/plugins/terminal.ts`;
[replay geometry and size ownership](plugin-terminals.md#replay-geometry-and-size-ownership)).

### 5.2 Applying a resize: VT before PTY, the settled resync, and no column reflow

- **Order** (`packages/daemon/src/ws/streams.ts:399-435`): a resize is applied to the
  server-side VT first, then to the PTY, then recorded in the geometry cache (section 2.4).
  The PTY resize is the ioctl that raises SIGWINCH and the shell starts repainting for the
  new geometry the moment it lands; doing the VT first means a repaint emitted for geometry N
  is never parsed at geometry N-1.
- **Post-resize resync** (`DEFAULT_RESIZE_RESYNC_MS`, 150 ms, `streams.ts:74-92`): a pane has
  two emulators, the daemon's and the client's, and a resize is the one event that makes them
  disagree over identical bytes. Once a pane's grid has held still for 150 ms the daemon
  re-snapshots and sends a fresh `replay` to every live attached client. It is server-initiated
  (no new wire verb; the client applies a mid-stream replay by resetting and rewriting) and
  cannot loop, because a replay provokes no resize and an unchanged grid arms no timer. The
  150 ms sits behind the client's 100 ms debounce so a drag storm becomes exactly one resync
  per settled gesture. The client renderer suspends its paint before the resize and resumes
  when the replay lands, so the canvas keeps the last good frame across the window
  (`packages/client/src/terminal/renderer.ts:918-940`).
- **No column reflow** (`NO_REFLOW`, `packages/daemon/src/term/service.ts:56-120`): the server
  emulator is configured not to reflow on a column change (xterm's `windowsPty` policy). A
  shell's line editor repaints on SIGWINCH assuming the terminal did not move its text; with
  reflow on, each shrink inserted a row under zle's arithmetic and a 90-step width drag left 13
  stale prompt copies in the buffer, against 1 with reflow off (measured). Rows keep xterm's
  stock behaviour, applied first at the old width, so a taller viewport still pulls history
  down out of scrollback (`applyGrid`, `service.ts:706-745`); a column shrink hand-trims the
  cells it stranded past the grid, keeping a copy of what it cut on the bottom 1000 lines of
  each buffer, and a later widen puts the cut cells back on every one of those lines that nothing
  has written since (a write drops the copy; comparing cells cannot tell a rewrite with the same
  start). Every buffer read (capture, search, ⌘-click) is bounded to `min(cols, line.length)`
  for the same reason.

---

## 6. Focus handling

- Clicking a terminal pane focuses it (mouse-down grabs keyboard focus before the click is
  forwarded as mouse input).
- Gaining focus: tell the engine `focus=true` (affects cursor style/blink and focus reporting
  mode `CSI I`/`CSI O` if the app enabled it) and send `focus-report {workspaceID, paneID}`
  to the daemon (`packages/protocol/src/ws/messages.ts:84-92`). Focus is **daemon-canonical**
  (`focusReport`, `packages/daemon/src/ws/sync.ts:1756-1769`): the report records that
  client's focused pane, activates the reported workspace for that client
  (`setActiveWorkspace`, which may dispatch `set-active-workspace`), and dispatches
  `focus-pane` unless the workspace already has that pane focused. The last report from any
  client wins, with no active-workspace guard, so focused-pane-dependent CLI commands keep
  their semantics whichever window the user is in. The exception is a reconnect's replay of the
  last report (`replay: true`), which only records the connection's focus
  (workspace-feature.md §12.6).
- Losing focus: `focus=false`.
- **Authoritative focus** (`focus-pane` dispatched by the daemon): handler effects (e.g.
  keyboard pane navigation, notification "Open" action, status bar pane selection, a ⌘-click
  that opens a markdown pane) forcibly move focus to a pane even if something else holds it;
  the client follows the store's `focusedPaneID`.
- **Polite focus** (view-mount path, `shouldGrabFocus`,
  `packages/client/src/app/pane-focus.ts`): when the focused pane's surface (re)mounts
  it grabs focus *unless* a text editor outside any pane currently holds it (sidebar rename
  field, command palette input): two guards: an app-level "sidebar editing" flag suppresses
  the grab, and a final check bails if the current focus owner is an editable element that is
  not another pane's surface. Prevents re-renders from stealing the caret mid-typing.
- **Armed focus** (issue #35, `armCaretClaim`, `packages/client/src/app/pane-focus.ts`): a
  claim the rule above DECLINED is not dropped, it stays armed and is made the moment the
  caret it deferred to is let go. The pane's own effect deps (`[focused, visible, status]`
  for a terminal, `[claimable]` for an editor) never change when a sidebar filter is
  dismissed, so without this a pane focused by ⌘] / ⌘[, a sidebar row, `kelpi pane focus` or
  an agent wore the ring and drew a blinking cursor while the keystrokes went to the field,
  until the user clicked the pane (a click takes the caret whatever holds it: the engine's
  canvas `mousedown` listener focuses its textarea, and while an application tracks the mouse
  the reporter makes the same claim for the pane that wears the ring, section 11). The gain is
  spent only when the claim is actually MADE; losing pane focus disarms it, so an armed claim
  never outlives the ring that justified it. The engine
  focusing its own host is not an answer (that is `Terminal.open()`'s auto-focus, which the
  arbiter is about to undo), and a `focusout` is answered one task later, because the caret
  is dropped to `<body>` for the length of a focus move. The web pane has carried the same
  rule since §N30's residual (`webpane/WebPane.tsx`).
- **The caret arbiter** (`openEngineFocusWindow` / `undoSurfaceAutoFocus`,
  `packages/client/src/app/pane-focus.ts`): while any engine is inside its autofocus window
  there is ONE owner of the caret for the whole window, and an engine that grabbed the caret
  without being entitled to it hands it back to that owner. An owner is a caret that can be
  IN USE, which is the same test polite focus makes: an editable element, not `<body>`, and
  not one inside a host whose engine is still grabbing (that caret IS the grab). A button, a
  sidebar row or the workspace switcher is therefore **not** an owner (issue #74) and the
  caret goes to the pane wearing the ring instead. A rename or the palette still outranks the
  ring.
- **Cross-workspace handoff** (issue #74, `handCaretToPaneWhenReady`): a jump that crosses
  workspaces unmounts the outgoing panes and mounts the incoming ones, so a handoff made in
  the same turn as the activation has nothing to aim at. The workspace-switch effect and the
  `reveal-pane` path therefore keep asking (bounded, ~30 frames) until the destination pane
  has a surface, and are polite about it: a field mid-edit keeps its caret and the pane
  collects it through its own armed claim.
- **The cursor is drawn from PANE focus, not from who holds the caret**
  (`surfaceFocused = focused && visible && windowFocused`,
  `packages/client/src/terminal/TerminalPane.tsx`), a deliberate simplification of ghostty's
  `isFirstResponder` term so the ring and the cursor always agree. Issues #35 and #74 are the
  counter-example that made it visible (a ring and a blinking cursor over a pane with no
  keyboard), and they are fixed at the source instead: the pane that wears the ring gets the
  caret, or asks again when the field that declined it lets go. Following `activeElement`
  here would re-decide on every focusin/focusout - including the transient blurs the engine's
  own copy path performs - and would hollow the cursor while a rename borrows the caret,
  which is exactly the divergence the simplification removes.
- Focus-related quirk worth preserving: raising the window restores its previous
  focus owner first, so programmatic pane selection applies *after* that restoration
  (the focus dispatch is deferred one turn).

**Location**: mostly client (DOM focus), but the daemon tracks the focused pane and active
workspace per attached client (`attends`, `packages/daemon/src/ws/sync.ts:2609-2616`) because
desktop-notification suppression (section 7.4) and status clearing depend on it.

---

## 7. Events from the terminal (ghostty → app)

The daemon's terminal state service (`packages/daemon/src/term/service.ts:760-815`) parses
OSC sequences off the PTY stream and node-pty reports exit; each becomes a `paneID`-keyed
event that boot (`packages/daemon/src/boot/compose.ts`) routes into the store. Full inventory
with app behavior:

### 7.1 Title change (`SET_TITLE`, from OSC 0/2)

→ `pane-title-changed` (`packages/daemon/src/store/reducers/agent.ts:73-83`; xterm routes
OSC 0 and OSC 2 to the one `onTitleChange` hook, `service.ts:777`):
- sets `pane.title = title`
- bumps `pane.lastActivityAt = now`
- a repeat of the current title is dropped before the dispatch, so an app that re-asserts
  its title every redraw does not become a delta per frame (`compose.ts:1067-1076`)
- (title shows in pane header chrome; `lastActivityAt` drives workspace sorting/`last_activity_at` in `workspace list`)

### 7.2 Working-directory change (`PWD`, from OSC 7 via shell integration)

The producer is the shell. Stock zsh and bash report nothing to a terminal they do not
recognise, so the daemon injects its own zsh integration (section 2.1): at every prompt and
on every `cd` after the first prompt, it writes `ESC ] 7 ; file://$HOST<percent-encoded $PWD>
BEL`. It stays quiet in a subshell and when stdout is not the terminal, and a `cd` made before
the first prompt (by `.zprofile` or `.zshrc`) is not reported on its own: the first prompt
reports wherever the rc files left the shell. So the first report a pane's zsh sends is the one
right before its first real prompt, which the agent launcher waits for (agent-lifecycle.md
§6.5.1). Any other shell, and zsh under
`KELPID_SHELL_INTEGRATION=0` or after `exec zsh`, keeps its spawn directory in the store
unless something in it emits OSC 7. A split does not rely on the store alone: it asks the OS
where the source's shell is and opens there (socket-handlers.md §4.1, step 0), keeping the
stored path when both name the same directory.

→ `pane-directory-changed` (`packages/daemon/src/store/reducers/agent.ts:84-94`, dispatched
by `onPaneDirectory`, `compose.ts:1047-1065`; an unchanged directory is dropped):
- sets `pane.workingDirectory = directory` (this is why splits inherit the *live* cwd)
- bumps `pane.lastActivityAt`
- async: re-detects the git branch for the new directory → `pane.gitBranch`
- additionally, app-level: if the new pwd falls inside any repo-association worktree of the
  pane's workspace (exact-or-prefix match on canonicalized paths, `isPathInside`), immediately
  refresh that association's git HEAD status, branch and dirtiness (instant sidebar update on
  `cd ../other-worktree`). The auto-detect store reconciler spots the move and calls its
  `refreshAssociation` hook, which compose.ts wires to `repoWatch.refresh` (the same read a
  HEAD change makes); it is not gated on the auto-detect setting (issue #48).

### 7.3 Close / child exit

One source: node-pty `onExit`, surfaced as `PtyManager.onExit(paneID, exitCode)`
(`packages/daemon/src/pty/manager.ts:360-365`, `:404-417`). It fires for a shell that exited
normally, for a command-backed surface whose command finished, and (with exit code `-1`) for a
spawn that failed outright (section 2.2). A pane killed and re-spawned before its old child
was reaped does not report the stale exit. Boot's exit listener
(`packages/daemon/src/boot/compose.ts:890-900`) dispatches `pane-process-terminated`; during
shutdown the exits of the children being killed are ignored so the panes about to be persisted
stay open. Attached clients additionally receive `pane-exit {paneID, exitCode, signal?}` on
the JSON channel (`packages/protocol/src/ws/messages.ts:621-626`).

Behavior on `pane-process-terminated` (`paneProcessTerminated`,
`packages/daemon/src/store/reducers/panes.ts:288-317`):
1. If the pane is a **parked** pane (hidden original of a `kelpi open --here` markdown
   takeover): evict it from the parked lane, null out any `parkedSourcePaneID` references,
   destroy the surface. Pane restore is no longer possible.
2. Else if the pane is a **markdown pane using an external editor** (`$EDITOR` in a bound
   surface): flip the pane back to preview mode (`isEditing=false`,
   `externalEditorCommand=null`), destroy the surface, keep the pane. (The markdown file
   watcher then reloads any changes the editor wrote.)
3. Else, if the pane is a **shell** pane: **close the pane** (the normal `closePane` flow,
   `closePaneInWorkspace`, `panes.ts:185-229`: collapses the split, destroys the surface).
   The reducer never deletes the workspace: when the exiting shell was its last pane the
   workspace is left with `panes = []`, an empty layout and `focusedPaneID = null`
   (`panes.ts:314`; boot's exit listener dispatches nothing further,
   `compose.ts:890-899`). Only the client's close-pane keybinding maps "close the last
   pane" to workspace deletion (`closeFocused`, `packages/client/src/App.tsx:1364-1380`).
   A non-shell pane whose PTY exits after it has already left external-editor mode
   (⌘E out of a live editor session) is left untouched (`panes.ts:305-315`); boot's exit
   listener only releases its terminal state (`term.dispose`) so the next `$EDITOR` session
   starts from a clean screen rather than replaying the last one's.

**Location**: daemon. node-pty `onExit` is the single source; the branch logic above lives in
the daemon's workspace reducer.

### 7.4 Desktop notification (OSC 9 / OSC 777)

→ `createOscNotificationSink` (`packages/daemon/src/handlers/app/osc-notifications.ts:41-63`,
parsed by `packages/daemon/src/term/osc-notify.ts:56-111`):
- **Suppressed** iff some attached client whose document is visible has the pane's workspace
  as its active workspace AND that pane as its focused pane (AND, when that client reported a
  visibility set, the pane is in it) AND at least one attached client's document is visible
  (`attends` / `isPaneAttended` / `presence`, `packages/daemon/src/ws/sync.ts:2609-2616`,
  `:2752-2764`; the matrix is `notificationDecision('osc')`,
  `packages/core/src/agent/notifications.ts:25-46`). With no client attached nothing is
  attended, so a headless daemon posts. i.e. you don't get notified about the terminal
  someone is looking at. A pane in a background workspace can never be attended, so it always
  notifies.
- Otherwise broadcast `notification {kind: 'osc', paneID, workspaceID, title, body,
  dedupeKey}` to every client:
  - body from the OSC payload; title from OSC 777, else (OSC 9 carries none) the pane's
    title, else the workspace name. Both fields have C0/DEL controls stripped and are capped
    at 512 characters (`OSC_NOTIFY_MAX_LENGTH`, truncated rather than dropped). An empty body,
    an OSC 777 whose verb is not `notify`, or an OSC 9 that ghostty parses as one of ConEmu's
    commands (`CONEMU_COMMAND`: the `9;4` progress bar, the `9;9` working directory and the
    rest) raises nothing; one that only starts like a command (`9;4`, `9;4;5`) still notifies,
    as it does in ghostty, and a message starting `5` or `12` is swallowed, as it is there.
    `lastActivityAt` is not bumped: a notification is a message *about* the pane, not activity
    in it.
  - `dedupeKey` `"kelpi-<paneID>"` → posting again for the same pane **replaces** the previous
    notification (dedup per pane)
  - two action buttons: **Open** (also the default click action) and **Dismiss**
  - **Open** → activate the app, switch to the pane's workspace, focus the pane
  - **Dismiss** → nothing
  - notifications are shown even when the app is foreground (banner + sound) — suppression is
    purely the focus rule above
  - there is no `removeNotification` on the wire: the daemon publishes a notification but
    never a retraction (`packages/shell/src/agents.ts:443-452`). Each client withdraws its
    own. The Electron shell closes the live `kelpi-<paneID>` notification only when the pane
    leaves the waiting set (`noLongerWaitingPanes`, `packages/shell/src/status.ts:583-591`),
    so a native OSC toast on an idle pane is never retracted by visiting it. The browser
    client closes its notification and toast when the user focuses the pane
    (`packages/client/src/state/bridge.ts:390-391`,
    `packages/client/src/state/notifications.ts:187-199`).

**Location**: daemon parses the OSC (`term/osc-notify.ts`) and applies the suppression rule
using its per-client focus knowledge, then fans out to clients: Electron shell → native
notification; web/mobile → Web Notifications; the "Open" action round-trips to
workspace-switch + focus. Open/Dismiss presentation is the shell's.

### 7.5 Bell (`RING_BELL`)

**Ignored.** The daemon's emulator registers no BEL handler, and although the client renderer
exposes an `onBell` hook (`packages/client/src/terminal/TerminalPane.tsx:260`, `:626`) nothing
above the pane subscribes to it. No visual bell, no sound, no badge. The contract is: nothing
happens.

### 7.6 Open URL / CMD-click on `.md` path (`OPEN_URL`)

A ⌘-click on a terminal cell is a daemon round-trip (`open-terminal-target`,
`packages/daemon/src/ws/desktop.ts`; the client sends the clicked cell from
`packages/client/src/App.tsx` `onRootClickCapture`, which asks the pane for it: the mouse
reporter's `cellAt`, measured against the engine's canvas and real cell size, with
`cellFromPoint` only for a renderer that cannot answer). The client sends `pane_id`, `row`,
`col` (and, scrolled into history, where: see **A click in history** below); the daemon makes
**two reads at that cell, in this order**:

**1. The OSC 8 hyperlink on the cell** (`hyperlinkAt`, `packages/daemon/src/term/service.ts`).
A TUI that emits `ESC ] 8 ; ; URI ST title ST` has stated the address outright and the cells
hold only its title, so the attribute wins over anything the text scan could say. It is read
from the emulator's own buffer (through private xterm internals, behind a try/catch that falls
back to the scan; `packages/daemon/src/term/hyperlink.test.ts` drives a real OSC 8 sequence
through the real emulator so an upgrade breaks the test rather than the feature). An `http(s)`
URI → `opened: "external", url, source: "hyperlink"`; any other scheme →
`opened: "none", reason: "link-not-http"`.

**2. Otherwise the token under the cell.** The daemon reads the wrap-joined logical line
(`cellText`, `packages/daemon/src/term/service.ts`) and takes the token at that offset:
- a token that holds a `scheme://` is that link and nothing else (`tokenAt`, `desktop.ts`).
  Whatever comes before the scheme is dropped (`(https://…`, `[docs](https://…`,
  `PR:https://…`), and the link ends where `urlEnd` (`packages/daemon/src/content/url-end.ts`)
  says, the same rule as the markdown preview's autolinks (content-panes.md §3.4): at the first
  closing bracket with no opener inside the link (`(https://x/a).`, `[docs](https://x/a)`,
  `（https://x/a）`; `https://en.wikipedia.org/wiki/A_(b)` keeps its paren), with trailing
  `.,;:` and full-width `。、，；：！？` trimmed, and a trailing `?` trimmed only when it would
  open an empty query. A `!` stays (`…/wiki/Yahoo!` is its own page). A token holding two links
  (`[https://a](https://b)`) answers the one under the cell; a scheme inside a link's query is
  part of that link;
- any other token is a path. Its brackets are paired once (`()`, `[]`, `{}` and the full-width
  and CJK pairs), and from its ends come off: trailing `.,;:?!` and their full-width forms, a
  bracket with no partner (`see notes.md)`, `(draft.md is ready` opens `draft.md`), and a pair
  around the whole token (`(notes.md)`, `((notes.md)).`), in any order until none applies.
  Brackets that belong to the name stay (`a(1).md`, `(a)(b)`). Quotes and `<>` never reach
  this, because they break the token;
- a token breaks on whitespace, on the shell-and-prose punctuation (double quote, apostrophe,
  backtick, `<`, `>`, `|`), on curly quotes, the em dash and the ellipsis (an agent glues them
  straight onto a link), **and on the box-drawing and block characters**
  U+2500…U+257F, U+2588 and U+2591…U+2593. A TUI draws its
  frames out of those and glues them straight onto the content when the box is full
  (`│https://example.com/x│`), and with `│` absent from the break set the border stayed on the
  token and the click did nothing;
- an `http(s)://` URL → reply `opened: "external", url, source: "token"` and the client hands
  it to the OS opener (`urlFromToken`, `desktop.ts`);
- **unless that URL runs flush into a box border**, with no padding cell between them
  (`clippedByBorder`, `desktop.ts`) → `opened: "none", reason: "link-clipped"`. A TUI pads a URL
  that fits inside its frame; one that touches the border filled the frame, which means the rest
  of the address is on the next row. Nothing is joined and no address is invented: the click is
  declined with a message instead of opening a truncated URL, which is the "occasionally it opens
  a wrong, truncated URL" half of the report. The cost is a box sized exactly to a complete URL,
  which is declined with a message rather than opened; a hyperlinked URL never reaches this rule,
  because read 1 answered it in full;
- a token with some other `scheme://` → `opened: "none", reason: "link-not-http"`;
- otherwise the token is resolved against the pane's `workingDirectory` (with `~` expansion
  and path normalisation, `resolveTerminalPath`, `desktop.ts`); if it ends in `.md`
  (case-sensitive) **and the file exists** → open a markdown pane beside the source pane and
  focus the source pane first (`opened: "markdown"`); a `.md` token whose file is missing
  answers `opened: "missing"` and nothing opens (deliberate: a ⌘-click on prose must not leave
  a broken preview behind); issue #324: a `.csv`/`.tsv` token (case-insensitive, the socket
  `open` rule) opens a csv table pane the same way (`opened: "csv"`, csv-pane.md §2), and an
  image token (`isImagePath`, case-insensitive) an image pane (`opened: "image"`,
  content-panes.md §12). An OSC 8 hyperlink to a local `file:` URL of an image opens an image
  pane too (any other `file:` hyperlink is still `link-not-http`);
- anything else → `opened: "none"`, with no `reason`.

**A `reason` is what the client is allowed to speak about.** `opened: "missing"`,
`reason: "link-not-http"` and `reason: "link-clipped"` raise a short toast; a bare
`opened: "none"` raises nothing, because a ⌘-click lands on prose and on empty screen all day
long and a toast for each would be noise.

**Hard-wrapped rows are NOT re-joined.** A full-screen TUI positions the cursor per row, so
autowrap never fires and `isWrapped` is false on both rows of a URL it split; `cellText` joins
only across `isWrapped`. Where the URL is hyperlinked, read 1 answers the whole address from
either row and there is nothing to fix. Where it is plain text inside a frame, the head row is
declined as `link-clipped` and the tail row is not a URL at all, so nothing opens either way.
Re-joining was considered and rejected: there is no wrap flag to key off, so a join would be a
guess that manufactures URLs out of box interiors. **The remaining gap**: a URL hard-wrapped at
the pane's right margin with no border to touch. Its head row is a valid URL with nothing after
it, and the daemon cannot tell it from one that genuinely ends there, so it opens the head
fragment. Emit OSC 8 (or print the URL on its own line) if you need that case to work.

**A ⌘-click under mouse reporting is not also sent to the TUI.** `mouse.ts` treats `metaKey`
as a report bypass exactly as it treats `shiftKey` (section 11), because the DEC protocol has
no bit for ⌘ and the application would otherwise see a plain press it was never aimed at.
Ghostty does the same. Plain clicks under reporting are unchanged.

**A plain click on a link asks where to open it (#326).** A left click with no modifiers, that
followed a press the window saw, is a single click (a second press of any button within macOS's
default double-click interval, 500 ms, cancels it) and is not a drag (the press never travelled
more than 4 px from where it started, even on the way back; the pane's selection cannot say, since
the engine leaves a one-cell selection behind a click), sends `probe-terminal-target` with the
same `pane_id`, `row`, `col`. That verb is `open-terminal-target`'s two reads with **no side
effects**: the markdown branch reports `opened: "markdown", probe: true` and opens no pane. It is
a separate verb rather than a flag so a daemon older than it refuses it as unknown instead of
running the markdown branch. The probe runs immediately. After 500 ms an `external`
answer raises a menu at the pointer, so it offers exactly the links a ⌘-click opens and nothing a
⌘-click refuses:

- **Open in Kelpi**: `web-open` with the URL and `reuse`, so it opens as a new tab of the web pane
  the workspace already has (the one used most recently, never a private one), shown and focused;
  with no web pane, or with `links-reuse-web-pane = false` (Settings ▸ General ▸ Links), it splits
  the clicked pane to the right instead, focused;
- **Open in Browser**: the system opener, the ⌘-click path;
- **Copy Link**: the URL to the clipboard.

When a terminal app requests mouse reports, a plain press on an OSC 8 hyperlink starts the
probe immediately. Kelpi holds the press and release until the daemon identifies the target.
For a web link the menu uses that same answer and the app receives neither report. Otherwise
Codex could open the system browser before the menu appears. Other targets receive the mouse
reports in order. Dragging past 4 px sends the original press and continues the drag in the app.
Clicks on ordinary text still reach the app immediately.

The menu is passive. The caret stays in the terminal, and a key, a wheel
scroll or a window blur closes it (or drops a pending one) without consuming the key, so ↑ is
still history and Escape still reaches an agent. Not on the phone layout, where a tap belongs to
the soft keyboard. The logic is `packages/client/src/app/link-click.ts`.

**A tap on a link on a phone** asks `probe-terminal-target` about the tapped cell. When an
application requests mouse reports, the phone holds each tap until the daemon answers. A
restored terminal can show the title without its OSC 8 attribute, so only the daemon can
tell whether tapping it would make Codex launch a browser on the host. Web links stay on the
phone. Confirmed non-link taps reach the application in order. A failed lookup sends no
click. Scrolling, typing or replacing the screen cancels pending clicks so they cannot
land on a different target. With mouse reporting off, a tap still raises the keyboard.

An `external` answer offers **Open** and **Copy link** over the terminal, even with the key
bar hidden. Open is a `target="_blank"` link. Either action gives the phone browser a fresh
gesture after the daemon replies. A long press is the word selection and Copy pill in both modes:
over an application that reports the mouse (Claude Code's fullscreen renderer) it is sent nothing
for it, which is the phone's counterpart to Shift on a desktop. A double tap (two taps within
300 ms and 24 px) is the same word and the same pill, at the first tap's cell, and never a paste:
the second tap is consumed, so it neither reaches the engine (no focus, no synthesized click, no
platform Paste callout) nor is reported to an application. The first tap stays an ordinary tap,
because telling it apart would mean holding every tap for 300 ms. A touch that lands while a
flick's momentum is still moving only stops it, as on a platform scroll view: it is consumed from
its first event, so lifted without moving it is no tap (no focus, so no keyboard; no link offer;
no click reported to an application), held still it is no long press, and dragged it scrolls. What
a tap then does with the caret in a phone session (switch a compose pane to raw keys, raise a
keyboard put away in raw mode) is the phone UI's rule (`docs/phone-ui.md`, One way to type). The
gestures are `packages/client/src/terminal/touch-scroll.ts`; the offer is `state/clipboard.ts`
`offerLink`.

**Where a ⌘-click opens a link** is the `open-links-in` setting (Settings ▸ General ▸ Links):
`browser`, the default, hands an `external` answer to the system opener as above; `kelpi` opens
it with the same `web-open` as the menu's "Open in Kelpi". It only changes ⌘-click: the plain
click's menu always offers both, except in a remote workspace (below).

**A click in history (#327).** The daemon's buffer never scrolls, so a row number alone names a
row of its LIVE screen, and a ⌘-click in a pane scrolled back used to read that: usually nothing
opened, sometimes the wrong link did. Scrolled back, the pane's `cellAt` adds where the cell is
(`TerminalHistoryAt`): `scroll_offset`, the lines above the live bottom (the engine's
`viewportY`), and `row_text`, the shown rows above, at and below the clicked one as fingerprints
(each cell's first codepoint, an empty cell a space, a wide character's spacer skipped, format
characters such as ZWSP dropped, trailing spaces trimmed: `cellsFingerprint` in `renderer.ts`,
`rowFingerprint` in the daemon's `term/service.ts`), with `null` for a neighbour past the end of
the engine's buffer. The same two fields go with the plain click's probe and the hover's. At the
live bottom neither is sent and nothing changes.

The daemon locates the row first (`locateRow`): the three rows at `baseY - scroll_offset + row`.
A `null` neighbour is left out of the match: the engine keeps history by bytes and the daemon by
lines, so the top row the engine still holds can have a row above it in the daemon only. The rows
match unless the two ends count history differently at that moment: output can reach one
before the other, and a column change reflows the engine's history and not the daemon's
(`NO_REFLOW`) until the settled-resize resync (section 5.2) replays the daemon's buffer into the
engine 150 ms later. Then the block of three
is looked for within 1 000 lines either side and taken only where it occurs exactly once (a row
alone is not enough: two rows that read the same can continue into different wrapped lines or
carry different OSC 8 addresses). Found, both reads run at that offset with no await between the
check and the reads, and a probe's `span` comes back in the client's viewport rows. Not found, or
found twice, the answer is `opened: "none"`, with `reason: "history-moved"` when the clicked row
held anything link-shaped, which the client turns into "that line of history no longer lines up
with the pane's copy of it, so nothing was opened"; a click on prose stays silent. A row the
engine made by reflowing a long line, before the resync, has no copy in the daemon, so it
refuses. A line the daemon has already dropped from its 10 000 lines of history refuses too. An offset
with no `row_text` (the xterm fallback cannot read its rows) is trusted; an offset on the
alternate screen, which has no history, refuses. `row_text` is only compared and checked for
that link shape; nothing in it is ever opened. The fields are validated (`scroll_offset` an
integer up to 1 000 000, `row_text` three strings, or `null`, of at most 4 096 units) and ignored
when malformed, which reads the live row exactly as a daemon older than them does.

Every answer to a question that carried history echoes `scroll_offset`. A daemon older than the
fields (a paired machine on an older build, now that a remote pane asks its own daemon) ignores
them and answers about its live screen's row; its answer has no echo, so the client takes it as
no answer: no underline, no menu, and a ⌘-click that opens nothing and says the pane's daemon is
too old to open links in history (`replyIgnoredHistory`, `connection/commands.ts`). One thing it
cannot take back: such a daemon opens a `.md`, csv or image pane for whatever path is on its live
row before it answers.

**A remote workspace's pane asks its own daemon (#328).** A remote workspace (a paired daemon's
panes, drawn in this window by `app/RemoteWorkspaceView.tsx`, or `phone/PhoneRemoteWorkspace.tsx`)
is not in this window's daemon, which used to answer its ⌘-click with `pane not found`. Both
render sites pass the remote runtime's commands to the pane (`linkCommands`), which publishes them
on its handle (`terminal/pane-registry.ts`); the ⌘-click, the plain click's probe and the hover
underline all go there. The answer is read the same way, with two differences, both because a
web pane on the remote daemon would draw its page in that machine's desktop shell, not here: an
`external` answer always goes to this machine's browser, whatever `open-links-in` says, and the
link menu leaves out "Open in Kelpi". A `markdown`, `csv` or `image` answer opens the pane on the
remote daemon, in its own workspace, and focuses it there, which this window already shows.

**A hover underlines exactly what a ⌘-click there would open (#303).** A plain hover (no
modifier) over a shell pane asks the same `probe-terminal-target` as the plain click above and
underlines the cells the reply's `span` names, with a pointer cursor (a plain click there raises
the link menu, a ⌘-click opens it):
one `{ row, col, width }` run per viewport row, given only for `opened: "external"`,
`opened: "markdown"`, `opened: "csv"` (an existing `.csv`/`.tsv` path, #324) and `opened: "image"`
(an existing image path or `file:` image hyperlink, content-panes.md §12). So a URL refused
as `link-not-http` or `link-clipped`, a missing `.md`, `.csv` or image path and prose get no underline; a soft-wrapped URL is underlined on every row it covers; an OSC 8
link is underlined on every row that carries its URI (matched by URI rather than link id,
because xterm gives each OSC 8 without an `id=` its own id and a TUI that hard-wraps a link emits
one per row), with the box border between them left out. A probe has no side effects: no pane is
opened and no focus moves.

- **An older daemon** refuses the verb as unknown, which the client reads as "no link". Plugin
  operation hooks do not see it, as they do not see `ping`
  (`packages/daemon/src/plugins/service.ts`), so a hook that refuses `open-terminal-target`
  refuses the click on a link the hover underlined.
- **Cheap and never blocking on the daemon**, because a hover asks on every cell the pointer
  rests on. A probe reads at most `PROBE_MAX_ROWS` (32) rows either side of the cell and answers
  "none" for a longer line (a minified bundle is one logical line of hundreds of kilobytes); a
  ⌘-click still reads the whole line, so on such a line neither the underline nor the plain-click
  menu appears where a ⌘-click would still open. Its `.md` existence check is
  `createProbeFileExists`: an asynchronous `stat` with a 250 ms deadline (late is "no"), answers
  kept 2 s, and one `stat` per path at a time, so a path on a hung network mount can never stall
  the event loop every pane shares (a ⌘-click's `statSync` is unchanged).
- **The cells.** `cellText` returns `cellsOf(start, end)`, which walks only the rows the token
  touches and names the viewport cell of every UTF-16 unit, a wide character's two cells
  included; the right half of a wide character is read as that character, for the click too.
  The OSC 8 span comes from `hyperlinkRangeAt`. Both OSC 8 reads take a cell's link only
  while the cell's own attributes still say it has one (`linkIDAt`): xterm never deletes a
  link id from a row when the cell is erased or overwritten, so text a TUI printed over a link
  (Claude Code's transcript over its /login URL) was underlined as that link, and a ⌘-click on
  it opened the old address.
- **The client** (`packages/client/src/terminal/link-hover.ts`, wired in `TerminalPane.tsx`).
  It listens at the pane root in capture, passive, so a mode-1003 pane (Claude Code) still
  reports every hover to the application. The cell is the reporter's `cellAt`, the same cell a
  ⌘-click at that pixel names. One probe is out at a time, a cell on the underlined link asks
  nothing (the hovered cell counts even where the answer trimmed it off, like a full stop after
  a URL), and a "no link" answer stands for 2 s while its row reads the same. After output the
  engine has APPLIED (`TerminalRenderer.onContentChange`, which also fires for a reset and a
  resize, and for bytes held behind a mount flush or a replay), the controller compares
  `screenRowsKey` for the hovered and underlined rows: each cell's character, whether it carries
  an OSC 8 link, and the grid size, read in one engine pass. Unchanged, it does nothing, so an
  agent's spinner costs nothing; changed, it takes the underline down and asks again. Not
  visible to the key: a different OSC 8 address swapped in under identical text (the engine
  reuses the cell's link id). Leaving the grid, a scroll, a pan of a mirrored grid and the pane
  going off screen clear it. Nothing is asked while a button is held. Scrolled into history, it
  asks as a ⌘-click there does, with where the cell is (below, #327), and the screen key reads the
  rows shown, history included.
- **The engine.** ghostty-web's own link detection is off (`linkDetection: false`); it
  underlined a plain hover in blue on its own rules (any scheme, one row, no paths). The
  underline is `setLinkUnderline` (`0.4.0-kelpi.18`), drawn in each cell's foreground colour as
  SGR 4 is, with a pointer cursor while it shows.
- **Where it does not run.** An external-editor terminal (not a shell pane), the build-time
  xterm fallback engine (no underline layer, so no probes either), and a phone (no hover). A
  remote workspace's panes do get it, asked of their own daemon (below).
- **Character widths.** The daemon's emulator counts cells with the engine's widths (#329):
  `@xterm/addon-unicode-graphemes`, `15-graphemes` (`term/service.ts` `UNICODE_VERSION`), so an
  emoji such as `✅`, a variation-selector emoji (`❤️`) and a ZWJ sequence are two cells, as
  ghostty-web draws them, and the click and the underline after one land on the right cell.
  Measured over every codepoint to U+3FFFF it still differs from the engine on 823, none of them
  an emoji an agent prints: Unicode 16 additions (U+2630..2637, U+1D300..1D356), a lone regional
  indicator or skin-tone modifier, and zero-width format characters. After one of those the
  column is off by one, as every emoji was before.

### 7.7 In-terminal search actions (`START_SEARCH`, `END_SEARCH`, `SEARCH_TOTAL`, `SEARCH_SELECTED`)

Search runs on the daemon over the pane's server-side buffer
(`packages/daemon/src/ws/search.ts`, `packages/daemon/src/term/search.ts`, dispatched at
`packages/daemon/src/ws/sync.ts:2125-2149`): one buffer, one match list, identical counts in
every attached window, and it works for a pane whose renderer was evicted (section 4.1).
Neither renderer exposes a find API, which is why it moved server-side.

One WS-only verb, `terminal-search`, with an `action`:

- `toggle` (`workspace_id`) → open/close the bar (the reducer's own rule)
- `set` (`pane_id`/`workspace_id`, `needle`) → new needle; counts recomputed
- `next` / `prev` → advance / step back the selection; both directions wrap. With nothing
  selected yet `next` lands on the first match and `prev` on the last, so the counter reads
  `-/N` until navigated
- `close` → clear the bar and every count
- `status` → read-only snapshot

`searchingPaneID`, `searchNeedle`, `searchTotal` and `searchSelected` are **workspace state**
and ride the delta stream as part of `workspace-upserted`, so every window agrees. The reply
additionally carries the selected match's position as `linesFromBottom`, since absolute line
indices do not survive the crossing between the two engines; each client's engine turns it
into its own viewport coordinates. Soft-wrapped rows are re-joined before matching and every
row is read bounded to the grid (section 5.2). Counts are computed only for **shell** panes: a
markdown/diff pane's find runs inside its own sandboxed frame and a web pane's in the host's
`webContents`, so for those the reply reports `total: null` and the client's own backend counts.

**Highlights (#306).** While the bar is open, every visible match of the daemon's needle is
highlighted in the pane, and the selected match is painted distinctly; typing a needle
highlights straight away, with the counter still at `-/N`. The client hands its engine the
needle (the daemon's, so every attached window highlights the same one and the highlights always
describe the needle the counter counts; the case flag is the window's own, the one thing two
windows can disagree about, so a window whose flag differs from the last request's paints its own
reading of the needle), the window's case flag, and the selected match as the
step reply stated it. The engine (ghostty-web `0.4.0-kelpi.16`, `lib/search-highlight.ts`) finds the
matches itself in the rows it paints, by the same rules as the daemon (wrap-joined rows, case
folding that never changes a string's length so offsets agree, overlapping occurrences, UTF-16
offsets into each row's text mapped back to cells), so the highlights follow scrolling, output and
resizes without a round trip. It is a layer of its own, not the selection: copy, a drag and the
selection's own tracking are untouched, and a selection over a match draws as the selection.

The selected match is painted only while the workspace's `searchSelected` still names the match the
reply did. Each reply carries a `seq` that only grows for the window's lifetime, and a renderer
pins a reply at most once, never an older one, and never while a replay is still being parsed. The
pin is to an absolute row, so later output leaves it on its text, and only where the needle really
is (`setSearchCurrent` answers false otherwise, and the renderer tries again when the next replay
completes). A pinned row that trimmed history or a replay moves is followed by its text, or the
current match ends: it is never painted on text that is not the needle. Return / ⇧Return scroll the
match to the middle of the viewport. Closing the bar clears every highlight.

Limits, stated: the highlight layer knows a soft wrap only where its continuation row is on the
screen (it reads `ghostty_terminal_is_row_wrapped`; since `-kelpi.17` the WASM can also answer for
history rows, which this layer does not consult yet), so a needle straddling the wrap of a line
further back in history is counted by the daemon but not painted as an ordinary match; stepping
to it still paints it as the selected match, after the text it covers has been checked against
the needle. The `@xterm/xterm` fallback engine has no highlight layer and shows the selected match
by selecting it, as every engine did before #306, in the `-current` colours while a search is
open. A replacement (plugin) terminal renderer gets the reveal through its own contract and no
highlight query.

Match highlight colors come from the kelpi-config keys in section 3.1. Each pane publishes what
its engine painted as `data-terminal-search-matches` (painted spans) and
`data-terminal-search-current` (`row:startCol-endCol` of the selected match, empty when none is on
screen).

**Location**: daemon (`ws/search.ts`, `term/search.ts`) for the counts and the selection; client
(`App.tsx` → `TerminalPane` → `renderer.setSearchHighlight` / `revealMatch`) and the vendored
engine for the highlights and the scroll.

### 7.8 Render wakeup (`RENDER`)

Emulator processed output → the client repaints (see section 4). The daemon pushes `output`
frames on the pane's PTY stream (`packages/daemon/src/ws/streams.ts`); the client's ingest
(`packages/client/src/terminal/ingest.ts`) writes them into the engine, which schedules its
own frame. A pane with no mounted renderer is detached from the stream (section 4.1), so
nothing is drawn for it and nothing is lost. Purely a client concern.

### 7.9 Wakeup / tick

There is no host tick: node's event loop drives the daemon, and the client engine schedules
its own frames.

---

## 8. Synchronise input (tmux-style, issue #121)

### 8.1 State

`PtyManager` holds `syncGroups: Map<workspaceID, Set<paneID>>`
(`packages/daemon/src/pty/manager.ts:129`):

- Replaced **wholesale** per workspace on every sync-state change by the handlers
  (`setSyncGroup(workspaceID, paneIDs)`, called through `refreshSyncGroup`,
  `packages/daemon/src/handlers/pane/support.ts:140-146`); empty set removes the entry.
- The group is computed as: all `.shell` panes of the workspace, minus the excluded set,
  and **only when ≥2 qualify** (a lone terminal never syncs with itself).
- The group is refreshed on every action that mutates the pane set while sync is active
  (create/split/close/open/reopen/process-terminated), so new panes join and dead panes drop
  out automatically.
- `isSyncing(paneID)`: membership query for the pane-header badge (`KelpiPtyManager`,
  `manager.ts:50-61`).
- `syncTargetIDs(sourcePaneID)` — union of all groups containing the source, minus the
  source. (Groups are per-workspace, so in practice at most one group matches.)

### 8.2 Broadcast mechanics

One mirror path, **best-effort** (targets whose PTYs are gone or have exited are silently
skipped; membership lookup and the writes happen in one synchronous call so they can't drift):
`PtyManager.write(paneID, bytes)` (`packages/daemon/src/pty/manager.ts:239-246`) writes the
bytes to the source PTY and then the *exact same bytes* to every sibling from
`syncTargetIDs`. `writeDirect` is the un-mirrored path. What rides the mirrored path:

1. **Key events**: the bytes the client engine produced for a key press, sent on the pane's
   PTY stream as an `input` frame and written with `write`. The event is translated once,
   against the source pane, and the same result is replayed into each sibling. keyUp and
   modifier-only transitions carry no bytes in the legacy encoding, so only the press that
   carries the input is mirrored; a kitty-protocol release (section 10.2) does carry bytes
   and is kept off the mirror by the frame type below.
2. **Text payloads**: text committed outside a keystroke is mirrored the same way: an IME
   composition through the engine's paste path, a drag-drop through the `drop-text` desktop
   command (`packages/daemon/src/ws/desktop.ts`), which paste-pipes the text and then calls
   `sendText(..., {bare: true, mirror: true})`, the one `TerminalInput` call that uses `write`
   rather than `writeDirect` (`packages/daemon/src/pty/input.ts`, section 12.4).

Not mirrored: mouse input, kitty key releases, scroll, IME preedit updates, programmatic
sends (`pane send` / `pane send-key` target one pane only and use `writeDirect`,
`packages/daemon/src/pty/input.ts:7-10`), replay, resume typing, and the kitty keyboard
query reply (section 10.2). Mouse reports and kitty releases are encoded on the client and
would be indistinguishable from keystrokes by their bytes, so the client sends them as a
separate `inputDirect` PTY frame (`packages/protocol/src/ws/pty.ts`,
`PtyStreamHandle.writeDirect`), which the stream handler routes to `writeDirect`
(`packages/daemon/src/ws/streams.ts`); the `input` frame is the only client frame that
mirrors. A sibling in another mouse mode (or none) would otherwise receive the source's cell
coordinates as typed text (issue #51).

Overhead when sync is off: a single map lookup per keystroke.

**Location**: daemon. Kelpi mirrors the **bytes written to the source PTY** to sibling PTYs
rather than translating per pane: the event is translated **once** (against the source
surface) and the same result is written to all siblings, so siblings in different terminal
modes (e.g. one in DECCKM) receive the source's encoding.

---

## 9. Programmatic input (CLI-driven)

These are the daemon-critical paths, they work with **no client attached**. Both are
implemented by `TerminalInput` (`packages/daemon/src/pty/input.ts`) from the pane's live VT
modes, and both use `writeDirect` so nothing here is mirrored to sync siblings (section 8.2).
A send into a pane whose first spawn the gate is still holding flushes the spawn first
(section 2.4).

### 9.1 `pane send` — text + Enter (`sendCommand`)

Wire: `pane-send` → resolve target → reply → then:

- `bare=false` (default): `sendText(text, {bare: false})` = paste, then Enter.
- `bare=true` (`--bare`): the paste only.

`sendText` goes through the daemon's own **paste pipeline** (`encodePasteText`,
`packages/daemon/src/pty/input.ts:82-111`), keyed off the pane's live vt modes:
- embedded `ESC[200~` / `ESC[201~` are removed, so pasted text can never close (or fake) its
  own envelope;
- CRLF and LF are normalised to CR (the byte a terminal receives for Enter);
- remaining C0 controls (TAB excepted) and DEL are dropped, so a payload cannot smuggle
  escape sequences into the pane (the daemon does this filtering itself in place of an
  unsafe-paste prompt; there is no confirmation dialog, section 12.2);
- if the foreground app enabled **bracketed paste**, the result is wrapped in
  `ESC[200~ ... ESC[201~` — this is why TUIs like Claude Code / vim receive `pane send`
  text as a paste (safe, not auto-executed).

A payload that filters down to nothing writes nothing (the Enter below still follows,
`input.ts:131-135`).

The Enter is deliberately NOT part of the paste: it is a second, separate `writeDirect` of
the single byte `\r` (`ENTER_BYTES`), so it lands **outside** the bracketed-paste envelope.
For a plain shell this executes the line; for a bracketed-paste TUI the Enter is a real
submit keystroke after the paste. This ordering/framing is the load-bearing contract:
**text-as-paste, then Enter-as-keystroke**.

### 9.2 `pane send-key` — named keystrokes (`sendNamedKey`)

Wire: `pane-send-key` with a key name. The handler validates the name against the allowlist
**before** resolving the target (unknown key → `UnknownNamedKeyError`, `input.ts:33-45`,
which the handler turns into the structured error
`unknown key '<k>' (valid: enter, return, tab, escape, esc, space, backspace, up, down, left, right, ctrl-c, shift-tab, pageup, pagedown)`).
Names are lowercased for lookup (`Enter`/`ENTER`/`enter` all work).

Each named key is written straight to the PTY with `writeDirect` (`encodeNamedKey`,
`input.ts:46-80`): byte-mapped keys as their raw byte(s), arrows encoded from the pane's live
DECCKM state. The full table:

| name(s) | bytes sent | notes |
|---|---|---|
| `enter`, `return` | `"\r"` | |
| `tab` | `"\t"` | |
| `escape`, `esc` | `"\x1B"` | |
| `space` | `" "` | |
| `backspace` | `"\x7F"` | DEL byte, the PTY byte for the Delete key |
| `ctrl-c` | `"\x03"` | see below |
| `shift-tab` | `ESC [ Z` | back tab; the phone composer's ⇧⇥ (Claude Code's mode cycle) |
| `pageup` | `ESC [ 5 ~` | the same in both cursor-key modes |
| `pagedown` | `ESC [ 6 ~` | |
| `up` | `ESC [ A` / `ESC O A` | mode-dependent, see below |
| `down` | `ESC [ B` / `ESC O B` | |
| `left` | `ESC [ D` / `ESC O D` | |
| `right` | `ESC [ C` / `ESC O C` | |

Two crucial nuances:

- **`ctrl-c` is the raw ETX byte**, never a modifier-encoded key. A CSI-u/kitty keyboard
  encoding (`\x1b[3;5u`) would never reach the line discipline as ETX, and the foreground
  process would never get SIGINT. Sending the raw byte lets the kernel line discipline
  deliver SIGINT. Rule: for byte-mapped keys, write the raw byte(s) to the PTY.
- **Arrow keys are encoded by terminal mode**: application cursor keys (DECCKM on) →
  `ESC O A/B/D/C`; normal mode → `ESC [ A/B/D/C`. The daemon consults the pane's live
  DECCKM state (`modes()` on the terminal state service) when encoding arrows, hardcoding
  `\x1b[A` breaks TUIs that enable DECCKM (vim, less, claude). A pane with no terminal state
  yet encodes with both modes off (`DEFAULT_VT_MODES`).
- Why not send these via the paste path: the paste pipeline drops control bytes and applies
  bracketed-paste wrapping, exactly what a keystroke must not get.

### 9.3 Capture — `pane capture` (`captureContents` / `readText`)

Reads the pane's terminal contents as **plain text** (no colors/attributes):

- `includeScrollback=false` (default): the **viewport** region — exactly what's visible.
- `includeScrollback=true` (`--scrollback`): the **screen** region — full history including
  scrollback.
- Implemented as a region read from top-left to bottom-right of the chosen region
  (viewport vs screen coordinate space), non-rectangular (`readRegion`,
  `packages/daemon/src/term/service.ts:856-905`):
  - the **active** buffer is read, so an app on the alternate screen captures that screen
    (which has no scrollback);
  - soft-wrapped rows (`isWrapped`) are re-joined into one logical line, so a wrapped command
    line does not come back with a spurious newline;
  - each row is read bounded to `min(cols, line.length)` (required under the no-reflow
    policy, section 5.2, so cells a shrink stranded past the grid never appear) and its
    trailing run of blanks is dropped; interior blanks are preserved;
  - trailing blank lines are trimmed.
- The handler flushes a deferred spawn first (section 2.4) and reads through `captureAsync`,
  which awaits every queued VT write, so bytes fed moments earlier are included
  (`packages/daemon/src/handlers/pane/input.ts:95-98`, `:129-135`).
- Fails if the surface is gone / read throws → CLI gets
  `{"ok":false,"error":"pane closed during capture"}`.
- Empty region → empty string (not null).
- The socket layer then optionally tails the last N lines (`--lines N`, must be > 0 —
  `lines <= 0` from a raw socket client is rejected with
  `"lines must be a positive integer (got N)"`), and rejects non-`shell` panes with
  `"pane is not a terminal (type: <t>)"` **before** reading (`input.ts:79`, `:91`).
- Reply shape:

  ```json
  {"ok":true,"pane_id":"<uuid>","workspace_id":"<uuid>","workspace_name":"main",
   "text":"...captured text...","label":"worker-1"}
  ```
  (`label` only when the pane has one.)

**Location**: daemon/vt. The terminal state service exposes "read region as text" for
viewport and full screen. This does not require any client to be attached.

### 9.4 Selection read

Selection is client-side: the engine owns it, the renderer exposes `onSelectionChange`
(`packages/client/src/terminal/renderer.ts:897`) and the pane forwards it to the app
(`packages/client/src/terminal/TerminalPane.tsx:266`, `:632`). The daemon holds no selection
state; nothing else in the system consumes selection besides the client's copy-on-select
behaviour (section 12.1).

**The text a copy gets (#323).** A selection is read row by row, and a row that the next selected
row continues (a soft wrap: the program printed one line and the terminal ran out of columns) is
joined to it with no newline and keeps its trailing spaces, so a wrapped command or URL copies as
the one line it was. Rows that end in a newline the program printed are trimmed of trailing
padding and separated by `\n`, as before. This holds in history too: the engine answers "is this
row a wrap continuation" for any absolute row (`ghostty_terminal_is_screen_row_wrapped`, vendor
`-kelpi.17`), not just for rows on the screen. Line breaks a full-screen program draws itself
(an editor, a pager, an agent's TUI) are real cursor moves, not soft wraps, and are copied as
breaks, as in Ghostty. The join follows the engine's wrap flag and nothing else, which is also
Ghostty's rule (`Screen.selectionString` adds a newline only `if (!row.wrap)`): a program that moves
the cursor back and overwrites a continuation row without erasing it leaves the flag set, so that
row still copies joined to the one above it.

**Double-click and drag selects words.** The second press of a double-click selects the word under
it straight away, and a drag that follows extends the selection a whole word at a time from that
word, as in Ghostty, Terminal.app and iTerm2: dragging forward runs from the pressed word's start to
the end of the word under the pointer, dragging backward from the start of the word under the
pointer to the pressed word's end. A word is a run of letters, digits, `_` and `-`; blank space
under the pointer ends the selection at that cell. Before vendor `-kelpi.19` the word was selected
only on the release, so a held double-click dragged cell by cell from the pressed cell (from the
middle of "quick", "ick brown fox"). A single-click drag still runs cell by cell. With the view
scrolled back, the word is measured on the row on screen (also `-kelpi.19`).

**Triple-click selects a line.** The third press (and any after it) selects the whole line: every
column of the pressed row and of every row it soft-wraps across, so a long command or URL the
terminal wrapped is one line, as its copy is (#323). A drag from it extends a whole line at a time,
forward from the pressed line's start or backward from its end. Before `-kelpi.19` a triple-click
selected nothing. Any of these drags scrolls
the view only once the pointer leaves the terminal above or below it; before `-kelpi.19` a band
30 px deep inside the top and bottom edges (two rows at a 15 px cell) auto-scrolled and pulled the
selection's end to a corner cell every 50 ms, so a drag along those rows jumped between lines.

---

## 10. Interactive keyboard input path (client-side spec)

How a physical keystroke becomes terminal bytes. The client engine (ghostty-web, behind
`packages/client/src/terminal/renderer.ts`) owns key translation for the legacy encoding; the
pane host (`packages/client/src/terminal/TerminalPane.tsx`) intercepts ahead of it only for
the kitty keyboard protocol (section 10.2). The observable contract:

1. **keydown** arrives at the pane host. The app's own key dispatcher is a window-level
   capture listener that has already run and consumed anything that is a Kelpi binding, so a
   bound ⌘ chord never reaches the terminal. Modifier handling such as `option-as-alt`
   follows the ghostty config the engine was given. The pane's own capture-phase listener then
   takes two families away from the engine before step 2: what the kitty encoder consumes
   (section 10.2) and the five chords the platform owns (section 10.2.2), the latter without
   preventing their default, which is the only reason ⌘H can still reach the menu.
2. The engine's `keydown` listener takes it (the vendored engine,
   `vendor/ghostty-web-patched/source/lib/input-handler.ts:260-283`, registers `keydown`,
   `paste`, `beforeinput` and the three composition events, and no `keyup`). A keystroke the
   browser marks as composing (`event.isComposing` or `keyCode === 229`) is dropped
   (`:338-340`); the key that ends a composition is queued and replayed after
   `compositionend`, as text and only when it is a single character (`:345-350`,
   `:579-590`).
3. **Browser-owned chords**: Ctrl/Cmd+V is left to the browser so the `paste` event fires
   (section 12.2) and Cmd+C is left to the selection manager (`:374-385`); neither is
   encoded.
4. **Encode**: `event.code` is mapped to a ghostty key (`mapKeyCode`, `:389`). An event with
   no mappable code (a synthetic or virtual-keyboard event) is written as text only when it
   is an unmodified single Unicode scalar, else dropped (`:390-412`). Otherwise the engine
   calls the WASM key encoder with `{action: PRESS, key, mods, utf8}` (`:461-466`): `mods`
   is read off the event (`extractModifiers`, `:314`, `:414`) and `utf8` is `event.key` only
   when that is a single Unicode scalar, so named keys (`Enter`, `ArrowUp`, `F1`, `Dead`)
   carry none (`:424-429`). DECCKM and DECNKM are synced into the encoder before every
   encode (`:436-439`). There is no text filter and no consumed-modifier computation:
   `KeyEvent.consumedMods` exists in the type
   (`vendor/ghostty-web-patched/source/lib/types.ts:346`) but nothing in the engine
   populates it. A mapped key always has its browser default prevented, even when the
   encoding comes back empty (`:456-457`); non-empty output is written to the PTY
   (`:473-475`).
5. **Text outside the encoder**: composed text is written by `compositionend` (`:562-567`),
   and any other text the hidden textarea inserts (`beforeinput` with `inputType ===
   'insertText'`) is written by a bridge that skips it when the last keydown already emitted
   the same bytes within 100 ms (`:515-530`). No `keyup` listener exists, so the legacy path
   never sees a release; a release is encoded only by Kelpi's own kitty layer when an
   application negotiated `report event types` (section 10.2).
6. After local delivery, the bytes written to the source PTY are mirrored to sync siblings
   (section 8).

### 10.1 IME / preedit

- Marked text (preedit) is tracked client-side. The engine's key path never encodes a
  composing keystroke (section 10, step 2); `compositionstart` / `compositionend` on the pane
  host bracket it (`TerminalPane.tsx:929-963`), and the kitty encoder is bypassed for the whole
  composition (`event.isComposing` or `keyCode === 229` counts as composing too).
- Committed text arriving **outside** a keystroke (a composed string committed by
  `compositionend`, drag-drop) goes through the plain text path.
- The IME candidate window is positioned at the terminal cursor by the engine's hidden
  textarea.
- The daemon never sees a preedit: only committed bytes cross the socket.

**Location**: client (ghostty-web owns key translation + IME using DOM composition events;
the pane's own encoders cover kitty keyboard and mouse reporting). The daemon needs the
resulting bytes only, EXCEPT the named-key and sync-broadcast paths (sections 9.2, 8.2),
which are reproduced server-side.

### 10.2 Kitty keyboard protocol

The engine registers one `keydown` listener and no `keyup` listener, and never calls its own
`setKittyFlags`, so a protocol whose subject is press/repeat/**release** is implemented in
Kelpi's own layer on both sides of the wire:

- **Daemon** (`packages/daemon/src/term/kitty-keyboard.ts`): the negotiated flags are read
  off the VT stream the daemon already parses: `CSI > flags u` pushes onto the active
  screen's stack, `CSI < n u` pops, `CSI = flags ; mode u` sets in place, and RIS clears both
  screens' flags and stacks. The alternate screen has its own stack, so a full-screen app that
  dies without popping cannot leave the shell underneath in a protocol it never asked for.
  Every incoming value is masked with `SUPPORTED_KITTY_FLAGS` (disambiguate | report event
  types | report all keys; `report alternate keys` and `report associated text` are not
  advertised because a browser cannot supply the layout data they need).
- **Query reply**: `CSI ? u` is answered with `CSI ? flags u` written to the PTY through
  `writeDirect` (`onKittyReply`, `packages/daemon/src/term/service.ts:279-291`,
  `packages/daemon/src/boot/compose.ts:524-535`), the one place where parsing output owes the
  PTY input; it is never mirrored into a synchronise-input sibling. The same sink carries the
  device queries `@xterm/headless` answers itself (#349): DA1 (`CSI c`), DA2 (`CSI > c`) and DSR
  (`CSI 5n` status, `CSI 6n` / `CSI ? 6n` cursor position), forwarded from `term.onData` through
  the allowlist `isForwardedQueryReply` (`packages/protocol/src/ws/pty.ts`), for live output
  only, with a cursor report's column kept on the screen (xterm's pending wrap would report one
  past the last). No renderer sends these too: the bundled renderer drops what its engine emits
  while parsing output (ghostty-web answers inside `write()`; the xterm.js fallback, which answers
  later, is kept from answering at its parser by `leaveDaemonQueriesUnanswered`), and the plugin
  host takes a plugin renderer's matching responses out of what it sends. Colour queries
  (OSC 4 / 10 / 11) are deliberately left unanswered: the daemon's VT does not know the window's
  theme. Without a DA1 reply, crossterm-style probes (`CSI ? u` then `CSI c`) hang at startup.
- **Streaming**: the flags ride `VtModes.kittyKeyboardFlags` (`packages/daemon/src/seams.ts:77-96`)
  alongside DECCKM, bracketed paste and the mouse modes. `pane-modes` is sent right after
  every replay (`packages/daemon/src/ws/streams.ts:396`) and on every real transition
  (`onModesChange`, `service.ts:268-277`, fires only when the modes actually changed).
- **Client** (`packages/client/src/terminal/kitty-keyboard.ts`,
  `TerminalPane.tsx:922-963`): the pane intercepts `keydown` / `keyup` in the capture phase
  and encodes `CSI number ; modifiers : event u` (and the `~` / letter functional forms)
  itself, calling `stopImmediatePropagation` so the engine never sees a consumed event. With
  `flags === 0` nothing is intercepted, and even with flags set a key whose kitty encoding is
  its legacy encoding is handed back to the engine (only the engine knows whether DECCKM
  applies), so plain typing stays byte-identical by construction. Lock modifiers (caps/num
  lock) are never reported. Composition bypasses the encoder entirely (section 10.1). A
  press or repeat encoding is written as a mirrored `input` frame; a release encoding
  (`:3u`) is written as the un-mirrored `inputDirect` frame, so only the press that carries
  the input reaches a synchronise-input sibling (section 8.2).

#### 10.2.1 The chords Kelpi keeps for itself (#80)

Five ⌘ chords are **never** encoded, at any flag set, and are handed to the layers below the
interceptor exactly as if the protocol were off:

| chord | who gets it instead |
|---|---|
| ⌘V | the paste path (section 12.2) |
| ⌘C | the copy path (section 12.1) |
| ⌘X | the shell's Edit menu |
| ⌘A | the shell's Edit menu |
| ⌘Z | the shell's Edit menu |

`isSystemEditingChord` (`packages/client/src/terminal/kitty-keyboard.ts`) is the test: **super
held, ctrl and alt not**, and the produced key lowercased is one of `v c x a z`. Shift is
tolerated (⌘⇧Z is Redo), ctrl and alt never are, so `ctrl+c` stays the interrupt and `ctrl+i`
stays distinguishable from Tab.

Why: the interceptor `preventDefault()`s everything it consumes, and `preventDefault()` on ⌘V
is the end of paste. Both fallbacks live below the page. The engine deliberately returns from
its `keydown` handler without preventing ⌘V and ⌘C so the browser's own `paste` / `copy`
events fire (`vendor/ghostty-web-patched/source/lib/input-handler.ts:373-386`), and the
shell's `{ role: 'editMenu' }` is downstream of the renderer
(`packages/shell/src/main.ts`). Encoding `CSI 118;9u` instead is what made ⌘V stop
pasting for as long as an application had the protocol on, which was the user's report in #80.

The cost, stated rather than hidden: an application that legitimately wants a super chord does
not get these five. **Ghostty makes the same trade on macOS** - `super+v` and `super+c` are
`paste_from_clipboard` / `copy_to_clipboard` in its shipped darwin defaults
(`src/config/Config.zig`, the `Keybinds.init` darwin block), and a Ghostty binding is consumed
before its key encoder ever runs.

Every other ⌘ chord still encodes (`⌘B` is `CSI 98;9u`), except the five in section 10.2.2.
Chords Kelpi has a *binding* for never reach this layer at all: the app's dispatcher is a
window-level capture listener and has already consumed them
(`packages/client/src/chrome/keys.ts`, `installKeyDispatcher`). ⌘Backspace is deliberately NOT
in this table: section 10.3 maps it in the binding layer instead, so `unbind` restores its
fixterm encoding, which is Ghostty's own rule for its natural-text-editing defaults.

#### 10.2.2 The chords the platform owns (#95)

Five more ⌘ chords are never encoded and, unlike section 10.2.1's, are also kept from the
ENGINE, because their fallback is not in the page at all:

| chord | who gets it instead | Electron accelerator |
|---|---|---|
| ⌘H | `{ role: 'hide' }`, Kelpi ▸ Hide Kelpi | `Command+H` |
| ⌥⌘H | `{ role: 'hideOthers' }`, Kelpi ▸ Hide Others | `Command+Alt+H` |
| ⌃⌘F | `{ role: 'togglefullscreen' }`, View ▸ Toggle Full Screen | `Control+Command+F` |
| ⌘M | `{ role: 'minimize' }`, Window ▸ Minimize | `CommandOrControl+M` |
| ⌘Q | `{ role: 'quit' }`, Kelpi ▸ Quit Kelpi | `CommandOrControl+Q` |

`isPlatformChord` (`packages/core/src/config/platform-chords.ts`) is the test, and the SET lives
there rather than in this package, because the shell's application menu builds its Hide / Hide
Others / Quit rows from the same list (`packages/shell/src/menu.ts` ▸ `platformRoleRows`). The
match is on `event.code` (the physical key; all five are letters, which config-keybindings.md §3.1 keeps positional), ⌘ is required, ⌥ and ⌃
must match the chord's own exactly, and ⇧ is never tolerated: ⇧⌘M is no role's accelerator and a
terminal keeps encoding it. That is the deliberate difference from `isSystemEditingChord`, which
tolerates shift and refuses ctrl and alt outright.

**Why it takes two layers.** A native accelerator on a role row fires only for a key the PAGE
did not consume: Chromium reports an unhandled keydown back to the browser process, and
Electron's macOS handler is `[[NSApp mainMenu] performKeyEquivalent:]` on that event. A terminal
pane consumed the chord twice over. With the protocol on, the pane's interceptor encoded ⌘H as
`CSI 104;9u` and called `preventDefault()`. With it off, the engine mapped `KeyH` and called
`preventDefault()` itself (`vendor/ghostty-web-patched/source/lib/input-handler.ts`, the
"mapKeyCode succeeded → we own this key" branch). So:

- **the encoder** returns `null` for these, exactly as it does for section 10.2.1's five;
- **the pane's interceptor** then calls `stopImmediatePropagation()` **without**
  `preventDefault()`, the opposite pairing to the branch that consumes a key, so the engine
  never sees the event and nothing marks it handled (`TerminalPane.tsx`). Keydown only: the
  engine registers no `keyup` listener, so a release has nothing below it to be protected from.

**Precedence: a user binding wins**, by ordering rather than by a check. The app's dispatcher is
a window-level capture listener and consumes a bound chord before the pane's listener runs, so
`keybind = super+m=split_right` splits and does not minimise. See config-keybindings.md section
7.4 for the full rule and for the chords deliberately left out of this table (the Edit roles,
Reload / DevTools, ⌘, and ⌘?, ⌘W).

**Ghostty is the reference**: with a terminal focused, ⌘H hides the app. Its macOS defaults bind
`super+ctrl+f` to `toggle_fullscreen`, and a Ghostty binding is consumed before its key encoder
runs, which is the same trade in the same direction.

**What this cannot be tested with, measured.** A CDP-injected key event carries no backing
`NSEvent`, so the `performKeyEquivalent:` hop never runs for one, and neither
`harness.press('Cmd+H')` (a macOS-native role row's work is in Cocoa, not in its JavaScript
click) nor a driver key press can make the window actually hide.
`scripts/scenarios/terminal-leaves-platform-chords.mjs` therefore asserts the two ends it can
reach: the live menu carries the five role rows with these accelerators, and the chord reaches
the end of dispatch with `defaultPrevented === false` and nothing on the PTY. Its header records
the measurement.

#### 10.2.3 The ⌥ key: `macos-option-as-alt` (#171)

macOS composes a character from ⌥ (⌥⇧- is an em dash, ⌥8 a bullet, ⌥l `@` on a German layout)
and the browser hands that composed glyph over as `KeyboardEvent.key` with `altKey` still true.
The encoder cannot report alt AND let the character through, so which one happens is the user's
choice, spelled as ghostty spells it: `macos-option-as-alt`, default **false** (the layout keeps
⌥, the character is typed), `true` for the pre-#171 behaviour where alt is reported and ⌥⇧- sends
`CSI 8212;4u`. The rule and its limits are config-keybindings.md section 7.5; what belongs here
is where it applies:

- **only this encoder reads it.** The legacy path already typed the composed character, because
  the vendored engine puts `KeyboardEvent.key` in the key's utf8 and nothing sets
  `ALT_ESC_PREFIX`. A pane with `flags === 0` is byte-identical at either value.
- **text keys only**, so ⌥← / ⌥→ stay `CSI 1;3D` / `CSI 1;3C` and ⌥Enter, the keypad and the ⌥
  key itself under `report all keys` are untouched. Ghostty clears the modifier for every key;
  this port deliberately does not.
- **⌥ alone**, so ⌃⌥ and ⌥⌘ chords are untouched and section 10.2.2's ⌥⌘H still reaches the
  platform.
- **macOS only**, by `CLIENT_MAC_LIKE` (config-keybindings.md section 3.5), which the pane passes
  in rather than the encoder sniffing for itself.
- **typed keys only.** A key the pane SYNTHESIZES carries the modifiers its sender meant, because
  no layout composed it: `sendKey` flags every dispatch it makes and the encoder reads ⌥ as Alt
  for its duration, so the on-screen key bar's ⌥ latch (one-shot or locked) still encodes a chord
  at either value.
  That funnel covers `PhoneKeyBar`, the plugin `dispatchKey` action and the shortcut interrupt.

The value rides the settings snapshot and reaches the pane as a prop read live, so a Settings
toggle governs the next keystroke rather than the next pane. **In the assembly's own panes only:**
the remote-workspace views (`client/src/app/RemoteWorkspaceView.tsx`,
`client/src/phone/PhoneRemoteWorkspace.tsx`) pass no settings at all, so a pane attached to a
remote daemon takes the shipped default and composes, exactly as it takes the default font family
and padding.

### 10.3 The macOS line-editing chords (#82)

Three ⌘ chords are mapped to terminal bytes in the **binding layer**, above everything in
section 10:

| chord | action | byte | what it is |
|---|---|---|---|
| ⌘⌫ | `kill_line_backward` | `0x15` | ⌃U, readline `unix-line-discard` |
| ⌘← | `move_to_line_start` | `0x01` | ⌃A, beginning-of-line |
| ⌘→ | `move_to_line_end` | `0x05` | ⌃E, end-of-line |

This is Ghostty's shipped macOS set, byte for byte (`src/config/Config.zig:7315-7334`; the
defaults table and the reasoning live in docs/config-keybindings.md section 4, category
"Terminal"). Before it, ⌘Backspace was byte-identical to a bare Backspace, because the legacy
encoder drops super: `super+Backspace` -> `0x7f`, verified by driving the vendored
`ghostty-vt.wasm` key encoder directly. Under the kitty protocol it was `CSI 127;9u`, which a
TUI ignores. That is the whole of #82's "sometimes": one character in a shell pane, nothing at
all in an agent pane.

**Where the bytes go.** The action writes to the focused pane's PTY through the pane's own
registered handle (`packages/client/src/terminal/pane-registry.ts`, `write`), on the **mirrored
`input` frame**, because what the chord stands in for is a keystroke (section 8.2). Not the
daemon's `pane send` path: that is programmatic, is never mirrored, and runs the section 9.1
paste filter, which strips the C0 byte this exists to send.

**Above the kitty layer, by construction.** The client's key dispatcher is a window-level
capture listener, so a BOUND chord is consumed before the pane's capture-phase interceptor sees
it (section 10.2). An application that negotiated the protocol therefore receives `0x15` rather
than a super chord it has no meaning for. `keybind = super+backspace=unbind` gives the fixterm
encoding back, which is what section 10.2.1's table means by leaving ⌘Backspace out of the
encoder's own exemptions.

Backspace with any other modifier is unchanged: bare `0x7f`, `ctrl` `0x08`, `alt` `ESC 0x7f`,
and the kitty forms when a pane has negotiated the protocol.

---

## 11. Mouse input (client-side spec)

- Coordinates are top-left-origin, in CSS pixels relative to the pane.
- Left button: position update + press/release (with mods). Mouse-down also focuses
  the pane first.
- Right button: position + press/release (with mods). No app context menu on terminal panes:
  right-click goes to the terminal (which may report it to the PTY app or do its own
  thing, e.g. selection extension per ghostty config).
- Drag / move: position updates with mods (enables hover reporting + drag-selection).
- Scroll: delta x/y, with trackpad pixel-precise scrolling distinguished from wheel-line
  scrolling. Mirror pan axes are consumed first (section 5.1). For the remaining deltas,
  when no mouse mode is set the engine scrolls its own scrollback; when a mouse
  mode is set the wheel becomes button 64/65 reports (horizontal 66/67), accumulated against
  the cell height so each whole cell is one press.
- **Mouse reporting** is implemented in Kelpi's own layer, not the engine's
  (`packages/client/src/terminal/mouse.ts`; the engine parses the DECSET modes and then
  ignores them). The daemon tracks DEC mouse tracking (9 / 1000 / 1002 / 1003) and format
  (1005 / 1006 / 1015 / 1016) off the VT stream (`packages/daemon/src/term/mouse-modes.ts`)
  and streams them as `pane-modes` (section 10.2); the pane intercepts pointer events in the
  capture phase before the engine's canvas handlers (`TerminalPane.tsx:408-410`, `:844`) and
  encodes the reports itself, transcribing ghostty's encoding: `shouldReport` per mode,
  button codes with the `+4/+8/+16` modifier bits and the `+32` motion bit, motion reported
  only when the cell changed, X10's 223-cell ceiling, and raw bytes (not UTF-8) on the wire
  for the X10 and URXVT formats. Turning reporting on suppresses the engine's selection for
  the same events, which is what a real terminal does, with ghostty's
  `mouse-shift-capture = false` default as the escape hatch (`mouse.ts` ▸ `bypassed`): a
  shift-held button press or release is recorded as held but not reported and is handed to
  the engine, so shift-drag still selects while an application owns the mouse; shift-held
  motion bypasses reporting only while a button is down, so a bare shift+move under mode 1003
  still reports; shift+wheel is still reported, with the shift bit set. **⌘ is the second
  bypass, and it is Kelpi's own** (#83): ⌘-click is the link-and-path gesture (section 7.6) and
  the DEC protocol has no bit for ⌘, so a ⌘-held press or release is recorded as held and not
  reported, which is what stops a TUI seeing a plain click the user never aimed at it. Ghostty
  captures ⌘ the same way. The plain-click menu reserves OSC 8 web links as described in
  section 7.6. `mouseTracking: 'none'` resets the reporter. Consuming a press also keeps it
  from the engine's canvas `mousedown → textarea.focus()`, the only thing that re-focuses a
  pane that is already the focused one, so the reporter makes that claim itself (#158), the
  way the listener it replaces does: whatever holds the caret, a rename or the sidebar filter
  mid-edit included (the click is the user's, so section 6's polite rule does not apply), for
  the pane that wears the ring, and never on a phone.
- No mouse mirroring to sync groups: every report is written as the un-mirrored
  `inputDirect` PTY frame (section 8.2), never as `input`.

**Location**: client. Encoded reports are produced against daemon-side mode state, which the
daemon streams to every attached client so the engine and the daemon vt agree.

---

## 12. Clipboard

### 12.1 Copy (terminal → clipboard)

Two client-side paths write the clipboard, and until #81 only the first existed:

1. **Copy-on-select.** The engine copies on mouse-up, a double-click's word or word drag
   included, and on a `dblclick` no press already handled (the long press's)
   (`vendor/ghostty-web-patched/source/lib/selection-manager.ts`, `boundMouseUpHandler` and the
   `dblclick` listener, through `copyToClipboard`). It writes the browser/Electron clipboard
   directly.

   **It can be turned off**: kelpi config key `copy-on-select` (default `true`; only the literal
   `false` disables; Settings ▸ Workspaces ▸ Panes ▸ "Copy on select"). Off, the engine still
   makes, highlights and announces the selection but never writes the clipboard by itself
   (vendor `copyOnSelect`, `0.4.0-kelpi.21`), so path 2 below is the only desktop copy and the
   phone's long-press Copy pill is unaffected. The pane reads the setting off the store of the
   runtime that feeds it (`features/TerminalFeaturePane.tsx`), so a remote workspace's panes
   follow that daemon's config, as its hover-focus does. The renderer is told before its engine
   opens and the engine reads the option at every copy, so a toggle governs the next selection.
   Ghostty's `clipboard` value means `true` here: ghostty's `true` prefers a selection clipboard
   that middle-click pastes from, and a browser has none.
2. **The `copy` binding** (default ⌘C, `packages/core/src/config/bindings.ts`;
   docs/config-keybindings.md section 4). The action reads the FOCUSED pane's live selection
   through `renderer.selection()` and writes it with `navigator.clipboard.writeText`
   (`packages/client/src/app/clipboard.ts`, reached through
   `packages/client/src/terminal/pane-registry.ts`).

   **A live read, never a cached one.** The registry pulls the focused renderer's answer at
   the moment the chord is pressed, including a remote embedded workspace through its selection
   bridge (#226). Older engines did not announce `clearSelection()`, so a cached selection could
   survive a click that visibly cleared it. Since `0.4.0-kelpi.14`, clearing announces the change,
   but that notification is not the authority for copying.

   **It declines rather than swallows** in two cases, and a decline is the dispatcher's
   fall-through (docs/config-keybindings.md section 7.2 step 7): the focused pane has no live
   terminal renderer, or the selection is empty. The empty case is deliberately NOT an interrupt:
   mouse reporting clears the selection on every press (section 12.1's Shift+drag note below), so
   an agent pane meets it constantly. ⌃C remains the only interrupt.

**Selection across output and history trimming** (`0.4.0-kelpi.14`, #170). Selection endpoints
are tracked by native buffer pins during each output write, then the copy reader and highlight
use those pins' updated coordinates. A retained conversation row stays selected when older
scrollback pages are discarded, including a trim hidden by net growth in the same output chunk.
If either endpoint is discarded, the whole selection clears and announces that change; it never
silently selects the replacement rows. This also applies when output rotates rows off the
alternate screen or a scrolling region, including colored output and reverse scrolling.
Surviving endpoints follow the moved text; cursor and viewport pins keep their native behavior.
Selections on footer rows below a top-anchored scrolling region stay attached when the engine
internally rotates those rows to grow history, including across page boundaries and pruning.
Resetting the VT, changing screens, and erasing selected history also clear the selection.
This is a reproduced engine defect and regression fix, not
confirmation that trimming caused the original remote Codex session's failure; that session
still needs a retest after the already-merged remote dispatch fix and this engine update.

The engine's own claim that `SelectionManager` handles ⌘C (`input-handler.ts:382-386`) is wrong:
that class registers no `keydown` and no `copy` listener at all (`:420-661`). Before #81 the
chord therefore fell to the shell's `{ role: 'editMenu' }` Copy, which copies the hidden
textarea's DOM selection. That is always empty in a terminal pane, so the clipboard kept its
previous contents and the next ⌘V pasted the old text.

**Selecting while an application owns the mouse: Shift+drag.** Once mouse reporting is on
(section 11), a press inside the pane is reported to the application instead of starting a
selection, and any selection made before it asked is cleared
(`packages/client/src/terminal/mouse.ts:459-476`, `TerminalPane.tsx:859-867`; ghostty's rule,
`Surface.zig:3850-3852`). **Shift is the bypass**, which is ghostty's `mouse-shift-capture =
false` default: a shift-held press or release is recorded as held but not reported and is handed
to the engine (`mouse.ts:440-450`, `:459-465`, `:503-510`), so shift+drag still selects. Without
it, dragging inside `vim`, `less` or an agent pane highlights nothing at all, which is what
"I can't copy text from a terminal session" turned out to mean. The gesture is listed in the
Help overlay's Mouse section (`packages/client/src/chrome/HelpOverlay.tsx`,
`HELP_MOUSE_ENTRIES`).

**OSC 52 writes** are parsed by the daemon's vt
(`packages/daemon/src/term/osc52.ts`, registered at
`packages/daemon/src/term/service.ts:796-815`, which claims the sequence) and honoured by
`createClipboardWriteSink` (`packages/daemon/src/handlers/app/clipboard.ts:57-107`) only when
the `clipboard-write` setting is on (default **off**; read live at event time, so a Settings
toggle or a hand edit of `~/.config/kelpi/config` governs the very next sequence). A dropped
write leaves one log line naming the setting. Only the clipboard selection (`c`, or omitted)
is honoured: `p`/`s` are ignored with a log, since there is no primary selection to write and
silently redirecting to the clipboard would overwrite what the user copied. An empty payload
(ghostty's clipboard *clear*) and anything over 100 KiB decoded
(`OSC_52_MAX_DECODED_BYTES`, dropped rather than truncated) are dropped with a reason;
`52;cs;…` (a multi-byte selection field) is malformed. An accepted write is broadcast as
`clipboard-write {paneID, workspaceID, text, bytes}` to every attached client
(`packages/protocol/src/ws/messages.ts:594-620`), parked panes and background workspaces
included, and each client writes the text to its **own** machine's clipboard
(`packages/client/src/state/clipboard.ts`: the Electron main process for a shell window,
`navigator.clipboard` best-effort in a browser). Logs carry the pane id and byte count,
never the text.

### 12.2 Paste (clipboard → terminal)

**OSC 52 reads** (`OSC 52 ; c ; ?`, any selection) are refused unconditionally
(`clipboard.ts:59-68`): nothing is written back to the PTY, the refusal is logged, and no
setting enables them. A terminal that answers hands the developer's clipboard to whatever
runs in the pane, which in this architecture can be an agent, an `ssh` session on another
machine, or a `cat` of a file someone else wrote. The refusal is structural: the sink has no
PTY reference and the service subscribes to no `onData`, so nothing can turn a read into a
reply.

The `paste` binding (default ⌘V, docs/config-keybindings.md section 4) is client-side and is
Kelpi's own action rather than the Edit menu role's (#81). It resolves against the **focused
pane**, not against whatever DOM node holds the caret, which is what makes it land in the pane
the user is looking at whether or not the engine's hidden textarea has focus. It declines (and
falls through to the Edit menu's Paste) when the focused pane has no live terminal renderer, so
chrome fields, markdown editors, diff panes and web pages are untouched.

Resolution order (`readClipboardForPaste`, `packages/client/src/app/clipboard.ts`, the one copy
of it: `pasteClipboardInto` in `packages/client/src/App.tsx` runs it for this window's panes and
`pasteIntoOwner` in `app/terminal-shortcuts.tsx` for a remote host's or a plugin renderer's):

1. Clipboard has a non-empty **string** → the text goes to the daemon over `drop-text`, which
   runs the paste pipeline (`packages/daemon/src/pty/input.ts` `sendText`): the section 9.1
   filter, the bracketed-paste envelope when the foreground app asked for it, and the **mirrored**
   write, so a paste reaches synchronise-input siblings (section 8.2 item 2). Before #81 the
   bytes went the engine's way instead (`terminal.ts:723-739`), which wrapped the envelope but
   applied no filter and never reached the daemon's own paste protection.
2. Clipboard has **no text** but has a PNG image → the bytes are uploaded (`paste-image`, base64
   over the WS command channel, `App.tsx`; PNG only, since a browser clipboard already hands
   over PNG, and an unknown type is refused rather than written with a lying extension); the
   daemon (`packages/daemon/src/ws/desktop.ts:449-505`) caps it at `MAX_PASTE_IMAGE_BYTES`
   (24 MiB), writes `<tmpdir>/kelpi-clipboard-images/clipboard-<uuid>.png` **on the machine
   the PTY runs on** and types the **shell-escaped file path** bare (no Enter) through the
   same paste pipeline as `pane send --bare`, i.e. pasting a screenshot into a terminal
   pastes a path to a PNG. (Built for agent workflows: paste an image to Claude Code.)
   The window's capture-phase `paste` listener keeps the same route for a paste event that
   arrives without the chord (a drag-drop, a Services menu, the context menu's Paste).
3. Neither, but **files on the pasteboard** (#382) → the paths are typed exactly as a drop of the
   same files types them (section 12.4: escaped, space-separated, no Enter, through `drop-text`,
   control-character paths left out and counted in a toast). CleanShot's Copy puts one item with
   `public.png` and `public.file-url` on the clipboard, and a Finder Copy of a file puts its link
   beside the file's icon. Chromium's async clipboard hides both once a file link is present
   (`clipboard.read()` answers one item with `types: []`, measured on Electron 43), so the page
   cannot see the image or the file, and asks this window's shell, which reads its own pasteboard
   (`packages/shell/src/clipboard-files.ts`: the `NSFilenamesPboardType` list of every file, else
   `public.file-url`, else `text/uri-list`). The loop is section 12.4's drop loop without the
   stash: `shell-action` `resolve-clipboard-files`, answered with the same
   `dropped-files-answer` / `dropped-files-result` frames, owner-only, refused at once by a
   window whose shell predates it, and bounded at 3 s (`CLIPBOARD_FILES_TIMEOUT_MS`), since a
   path typed long after ⌘V would land in whatever was typed since. No PNG copy is written: the
   file already exists, and typing its own path is what dragging the same screenshot does. For a
   remote host's pane the path names a file on this Mac, as it does for a drop. A browser has no
   shell to ask, so a clipboard item it cannot read gets a toast saying a browser cannot learn
   where a copied file lives.
4. None of those → nothing is typed, and a toast says the clipboard holds no text, image or file
   to paste. A silent ⌘V reads as a dead key. Middle-click (below) stays quiet here, because a
   stray middle press over an empty clipboard is not a request to paste.

A clipboard that cannot be read at all is reported as an error toast rather than swallowed: the
chord is consumed before the asynchronous read resolves, so a silent failure would be a dead ⌘V
with nothing anywhere to explain it.

Not covered by step 3: the window's capture-phase `paste` listener (the Edit menu's Paste, a
Services paste) reads only the `paste` event's own data, which is just as blind to a file link,
so those routes still type nothing for CleanShot's clipboard. A Finder Copy also carries the
file's NAME as text, so step 1 wins and ⌘V types the bare name (Ghostty would type the path):
preferring a file link over text would put a shell round trip in front of every paste.

Kelpi never shows a paste-confirmation dialog: the daemon's paste filter (section 9.1) does
the unsafe-paste protection instead.

**Middle-click paste** (`middle-click-paste`, default `true`; only the literal `false` disables;
Settings ▸ Workspaces ▸ Panes ▸ "Middle-click paste"). A middle press in a terminal pane pastes the
text last selected in any Kelpi terminal, X11's PRIMARY by another name. It comes from the
client's **selection buffer** (`packages/client/src/terminal/selection-buffer.ts`), not the system
clipboard, so with `copy-on-select` off a selection can be middle-clicked somewhere without
replacing what ⌘C copied. With nothing selected yet, it pastes the clipboard exactly as ⌘V reads it
(text, else a PNG, else a copied file's path), except that an empty clipboard says nothing. Either
way the text goes over the pane's own connection through `drop-text`
(`app/terminal-shortcuts.tsx` ▸ `pasteSelectionIntoOwner`), so the paste filter, bracketed paste
and the sync-input mirror apply as they do to ⌘V, and a remote host's pane is pasted on that host.

- **What feeds the buffer**: a pane records its selection whenever the selected TEXT changes to
  something non-empty (a drag, a double- or triple-click, a long press). The engine also
  re-announces a selection whose rows moved under output; that is not a new selection and does
  not make an older one the newest. A clear is not recorded, so the buffer keeps the last text.
  Nothing is recorded while the setting is off.
- **Across windows**: every Kelpi window is a page on one origin, so a `BroadcastChannel` shares
  the buffer between them and reaches nothing else (a web pane is its own origin; a plugin view is
  a `sandbox="allow-scripts"` iframe with an opaque origin). A window hears while it has a terminal
  mounted. A window opened after the last selection starts empty and falls back to the clipboard.
- **Mouse reporting**: a press an application asked for is reported to it, middle included
  (section 11). Shift is the bypass, as it is for a drag: Shift+middle-click pastes.
- **Where**: `TerminalPane.tsx`'s capture-phase `mousedown`, the same listener that routes reports,
  so a press is either the application's or a paste, never both. The engine never sees it.

No selection clipboard is exposed to programs (OSC 52 `p`/`s` are ignored, section 12.1); the
selection buffer above is the client's own and nothing in a pane can read it.

### 12.3 Shell escaping

Used for image-paste paths and drag-dropped files (`shellEscapePath` / `terminalDropPathsText`,
`packages/client/src/app/open-file.ts`; the daemon's image paste applies the same
set, `packages/daemon/src/ws/desktop.ts:94-100`). Escape by prefixing `\` before every
character in the set:

```
space \ ( ) [ ] { } < > " ' ` ! # $ & ; | * ? tab
```

### 12.4 Drag-and-drop onto a terminal pane

Dropping files onto a terminal types their paths, the way Terminal.app, iTerm2 and Ghostty do,
so an agent (Claude Code, Codex) receives a dropped screenshot's path as a paste. The target is
the whole terminal pane body (`[data-pane-id][data-terminal-status]`, edge padding included),
not only the engine's host element. The decision is `terminalDropPlan`
(`packages/client/src/app/open-file.ts`), and the handler is `onDrop` in
`packages/client/src/App.tsx`. The drop goes one of three ways:

- **The drag names its paths as text** → typed at once:
  - `text/uri-list` entries that are `file://` URLs (empty or `localhost` host): each decoded
    path is escaped with `shellEscape(path)` and the results are joined with single spaces.
    Every entry is typed, in order (the window-level markdown route takes only the first).
  - Otherwise, path-shaped `text/plain` lines (`/`, `~/`, `./`, `../` or `file://` prefixes)
    get the same escape-and-join.
- **The drag carries `File`s and no path as text** (a drop from Finder, #288) → the paths are
  read by the main process, then typed the same way. Chromium keeps file paths out of a Finder
  drag's `text/uri-list` and `text/plain` (`web_drag_dest_mac.mm`, "To avoid exposing file
  system paths to web content"). Electron removed `File.path`, and `webUtils.getPathForFile`
  needs a preload, which the shell deliberately does not have. The loop goes through the daemon
  (`packages/daemon/src/ws/desktop.ts`):
  1. The page parks the `File`s on `globalThis.__kelpiDroppedFiles` under a fresh id and sends
     `shell-action` `resolve-dropped-files` (`app/dropped-files.ts`).
  2. That window's shell attaches `webContents.debugger`, takes the entry out of the stash, and
     resolves each `File` with `DOM.getFileInfo` (`packages/shell/src/dropped-files.ts`).
  3. The shell answers `dropped-files-answer`, and the daemon relays `dropped-files-result` to
     the asking connection only.

  A `File` with no path on disk (an image dragged out of a web page) is left out, and so is
  anything past the 256-path cap; every item left out is counted, and a toast says how many. A
  browser client has no main process to ask, so it types nothing and shows a toast explaining
  why. So does a desktop shell from before #288 (the daemon refuses the request at once; the
  toast words the refusal for a person rather than quoting the window's id) and a lookup that
  fails. The shell bounds each lookup at 8 s (`DROPPED_FILES_LOOKUP_DEADLINE_MS`, inside the
  page's 15 s): a CDP command that never settles (DevTools paused, a wedged renderer) answers
  with an error and detaches rather than holding every later drop in that window.
- **A drag offering neither** (an `http(s)://` URL, arbitrary text) is refused. Nothing is
  typed, and the window-level open route is not consulted either.

More rules for every route:

- **Every file type is typed**, `.md` included. A terminal types what is dropped on it. Only a
  drop outside a terminal opens a markdown (or, for `.csv`/`.tsv`, a csv, or for an image, an
  image) pane
  (content-panes.md §2.1, CONT-121).
- **Folders are typed like files.** Several items are typed in drop order, space-separated, with
  no trailing newline: the user presses Enter.
- **A path containing a control character is never typed** (`isTypeablePath`). A newline in a
  filename, or a `%0A` in a `file://` URL, would reach the PTY as a carriage return and run the
  rest of the name in a program without bracketed paste. It is left out and counted in the
  toast, on either route.
- **Insertion uses the outside-keystroke text path**, so it is paste-piped AND mirrored to sync
  siblings (section 8.2). The client sends the joined text as the `drop-text` desktop command
  (`commands.dropText`, `packages/daemon/src/ws/desktop.ts`), never as `pane-send --bare`,
  because `pane send` is a programmatic send and is exempt from mirroring (section 9). The
  daemon applies the section 9.1 paste pipeline, which puts the text in a bracketed-paste
  envelope when the program asked for one. It writes bare (no Enter) with `mirror: true`.
- **There is no drop highlight**, on purpose (shell-ui.md, UI-FIDELITY H20). The shipped app
  painted nothing, and the OS drag cursor's copy badge (`dropEffect = 'copy'`) is the feedback.
- **The paths are the desktop machine's.** When the pane's shell runs on another machine (a
  remote daemon, or `ssh` inside the pane), the typed path names a file on this Mac, exactly as
  it would in Terminal.app.

**Location**: split. Copy/paste UX is client-side (browser clipboard API); image paste
round-trips through the daemon because the temp PNG must exist on the machine where the PTY
runs. OSC 52 writes surface in the daemon's vt layer and are bridged to every attached
client's clipboard behind the `clipboard-write` gate; OSC 52 reads are refused.

---

## 13. Accessibility

The terminal host is exposed as a multi-line text-area element (`role="textbox"` with the
multi-line attribute, since `textbox` alone reads as a single-line field) carrying the help
text "Terminal content area" as its description (`TERMINAL_ACCESSIBILITY_HELP`,
`packages/client/src/terminal/TerminalPane.tsx:135-155`, `:1204`), plus whatever ghostty-web
offers for screen-reader output.

---

## 14. App-level surface API summary (the daemon's internal interface)

The surface API the rest of the daemon consumes is three seams in
`packages/daemon/src/seams.ts:30-118`:

```ts
interface PtyManager {                                    // packages/daemon/src/pty/manager.ts
  // lifecycle
  spawn(opts: PtySpawnOptions): void;                     // idempotent per paneID (section 2)
  has(paneID: string): boolean;
  kill(paneID: string): void;                             // SIGHUP → grace → SIGKILL, never blocks
  killAll(): Promise<void>;

  // input
  write(paneID: string, data: Uint8Array | string): void;       // mirrors the bytes to sync siblings
  writeDirect(paneID: string, data: Uint8Array | string): void; // no mirroring: programmatic sends,
                                                                // replay, resume typing, kitty reply
  resize(paneID: string, cols: number, rows: number): void;

  // sync input
  setSyncGroup(workspaceID: string, paneIDs: ReadonlySet<string>): void; // wholesale replace; empty = off

  // events
  onData(cb: (paneID: string, data: Uint8Array) => void): () => void;
  onExit(cb: (paneID: string, exitCode: number) => void): () => void;   // = processExited
}
// The widened KelpiPtyManager (manager.ts:50-61) adds pid(paneID), count() (= the old
// activeSurfaceCount), paneIDs(), isSyncing(paneID), syncTargetIDs(sourcePaneID).

interface TerminalStateService {                          // packages/daemon/src/term/service.ts
  attach(paneID: string, cols: number, rows: number): void;
  feed(paneID: string, data: Uint8Array): void;
  resize(paneID: string, cols: number, rows: number): void;
  capture(paneID: string, opts: { scrollback: boolean }): string;   // section 9.3
  snapshot(paneID: string): { data: Uint8Array; cols: number; rows: number };
  modes(paneID: string): VtModes;                         // DECCKM, bracketed paste, mouse, kitty flags
  dispose(paneID: string): void;
}
// The implementation adds captureAsync / snapshotAsync / modesAsync / flush (await pending
// writes first), cellText (section 7.6), search (section 7.7) and gridSize (section 5).

interface TerminalInput {                                 // packages/daemon/src/pty/input.ts
  sendText(paneID: string, text: string, opts: { bare: boolean }): void; // paste pipeline, then Enter unless bare
  sendNamedKey(paneID: string, key: string): void;        // throws UnknownNamedKeyError for a name outside the vocabulary
}
```

Events (all paneID-keyed) are callbacks on the terminal state service and the PTY manager:
`onTitleChange`, `onDirectoryChange`, `onOscNotification`, `onClipboardRequest` (OSC 52),
`onModesChange` (real transitions only), `onKittyReply`; `processExited` is
`PtyManager.onExit(paneID, exitCode)`. Clients learn of an exit as `pane-exit {exitCode}`
(`packages/protocol/src/ws/messages.ts:621-626`); the store action `pane-process-terminated`
carries only the `paneID`. Focus arrives from clients as `focus-report` (section 6); cmd-click
is the `open-terminal-target` round-trip and the hover underline its `probe-terminal-target`
twin (section 7.6); search state rides the workspace
deltas (section 7.7); render is the PTY stream itself (section 7.8).

`focus`, `resyncVisibleSurfaces`, `setAllSurfacesOpaque` and `cellSize` are client concerns
and have no daemon member. There is no reverse lookup: events carry the `paneID` natively.

Wire-level socket handlers already specced elsewhere sit on top of this:
`pane-send` (→ `sendText`), `pane-send-key` (→ `sendNamedKey`, with allowlist validation
*before* target resolution), `pane-capture` (→ `captureAsync` + tail + type guard).

---

## 15. Invariants & edge cases checklist

1. `createSurface` is idempotent per paneID; the first creator wins.
2. Env order is deterministic: `KELPI_PANE_ID`, `PATH`, `KELPI_SOCKET` (when the daemon has
   a TCP control route), then profile vars sorted by key; `KELPI_PANE_ID`/`KELPI_SOCKET`/
   `PATH` can never be overridden by a profile; `KELPI_PROFILE` is always present and always
   wins over a spoofed config line. `CLAUDE_*` session markers and the daemon's own `TERM`
   are never inherited.
3. Surfaces (PTY + emulator state) outlive UI attachment; only explicit destroy ends them.
4. Never size a surface/renderer to zero; coalesce resize storms to one final size
   (~100 ms debounce) so the PTY sees one SIGWINCH.
5. `pane send` text = paste semantics (bracketed-paste envelope when the app enabled it);
   the trailing Enter (when not `--bare`) is a keystroke outside the envelope.
6. `pane send-key` byte-mapped keys deliver raw bytes with mods=NONE (ctrl-c ⇒ 0x03 ⇒
   SIGINT via line discipline); arrow keys are encoded from live terminal mode (DECCKM).
7. Unknown send-key names are rejected before target resolution; capture rejects
   non-shell panes and `lines <= 0`; capture of a vanished pane errors
   `"pane closed during capture"`, not empty success.
8. Sync broadcast: press events + outside-keystroke text only; one translation, fan-out to
   all live siblings; dead siblings skipped silently; groups per workspace; group exists
   only when ≥2 eligible shell panes; wholesale replacement on every change.
9. Desktop notifications: suppressed only when some visible attached client has (active
   workspace ∧ focused pane) and some client is visible; a headless daemon always posts;
   per-pane dedup id `kelpi-<paneID>`; Open ⇒ activate + workspace switch + focus.
10. Title/pwd changes bump `lastActivityAt`; pwd change re-detects git branch and pings
    matching repo-association HEAD refresh.
11. Process exit: parked pane → evict; markdown external editor → back to preview (pane
    survives); otherwise a shell pane closes (a non-shell pane is left open and only its
    terminal state is released).
12. Resume commands are typed (not spawned), ~2 s after surface creation, and only if the
    session id matches `^[A-Za-z0-9._-]{1,128}$`; the pane spawns under the profile the
    session was launched with when the tuple recorded one.
13. Clipboard: OSC 52 reads are always refused with no reply; OSC 52 writes need
    `clipboard-write = true` and go to every attached client's own clipboard. Paste order:
    string → (no text) PNG image as a temp-PNG path on the PTY host (shell-escaped, typed
    bare) → nothing; there is no paste-confirmation dialog.
14. Cmd-click intercepts only existing `.md` paths (and, issue #324, `.csv`/`.tsv` paths,
    opened as a csv pane, and image paths, opened as an image pane, content-panes.md §12)
    after trailing-dot/punctuation/wrapper trim, resolved against the
    pane's cwd; `http(s)` URLs are handed to the OS opener; a missing file opens nothing.
15. Bell is a no-op.
16. Appearance changes are written through into the user's ghostty config (no override
    file) and re-theme live surfaces without respawning PTYs; `background` read-back is from
    the *resolved* config (theme-aware, explicit line wins); the daemon serves seven keys.
17. Kelpi search-color defaults are kelpi-config keys the user can override (user wins).
18. PTY teardown never blocks other work and escalates SIGHUP → SIGKILL for children that
    trap SIGHUP (the pre-port app's accepted head-of-line-blocking flaw is gone).
19. Spawn geometry: a pane spawns at its last-known grid, or waits for the first client
    geometry report (bounded by a 2 s timeout, released early by any demand), and only
    falls back to 80×24 when nothing is attached; the server emulator never reflows columns.
20. Attach = one replay, then gapless output; a slow client is queued and re-seeded, never
    the PTY paused; focus is daemon-canonical, last report from any client wins.

---

## Compatibility rationale

These notes record the quirks Kelpi preserves on purpose so that the pre-port `kelpi` CLI,
hook scripts and saved state keep working, and why the layer is split the way it is.

**Where things live**

- **daemon / node-pty**: spawn (cwd, merged env, shell-or-command), resize (cols/rows),
  kill with SIGHUP→SIGKILL escalation, exit events. Section 2 is the spec; `mergedEnvVars`
  is a pure tested function (`packages/core/src/env/merged-env.ts`).
- **daemon / `@xterm/headless` (server-side emulator state, non-negotiable)**: grid +
  scrollback, modes (DECCKM, bracketed paste, mouse reporting, kitty keyboard flags), OSC
  parsing (title, pwd, desktop notification, OSC 52 clipboard), region text reads for
  `pane capture`, search over the buffer. Server-side emulation is what makes capture,
  sync-input, named keys, and multi-client attach work with zero clients connected, the
  defining constraint of the architecture.
- **daemon logic**: registry + idempotent create, sync groups + byte mirroring, named-key
  table (with DECCKM-aware arrows), `sendText` (paste framing + Enter-as-keystroke),
  desktop-notification suppression rule (the daemon tracks the focused pane per client and
  "a client is visible"), resume typing, temp-PNG image paste bridging, spawn geometry.
- **client / ghostty-web**: rendering, focus/occlusion, resize measurement + debounce,
  interactive key/mouse/IME translation (with Kelpi's own kitty-keyboard and mouse
  encoders), selection, clipboard UX, visibility re-sync, accessibility. The client sends
  *bytes* to the daemon, consistently (see decision 1).

**Decisions, and how they were taken**

1. **Where interactive key translation happens.** The pre-port app translated in-process
   against live terminal state. Kelpi translates client-side: the engine encodes the legacy
   forms, and mode state the client needs (DECCKM, bracketed paste, mouse modes, kitty
   flags) is mirrored to the client as `pane-modes`. Sync-input mirrors the **bytes written
   to the source PTY** to sibling PTYs (`PtyManager.write`, matching the old "translate once,
   replay to siblings" semantics), and `pane send-key` is encoded entirely server-side
   (`packages/daemon/src/pty/input.ts`).
2. **Bracketed paste for `pane send`.** Reproduced exactly: text through the paste pipeline
   (envelope when the app requested it, control-byte filtering), Enter as a separate
   keystroke. The daemon implements envelope + control-byte filtering itself, keyed off vt
   mode state (`encodePasteText`, `input.ts:82-111`), because the emulator exposes no paste
   entry point of its own.
3. **Notification transport.** OSC 9/777 → daemon event → per-client presentation
   (Electron native / Web Notifications), with the suppression rule evaluated using the
   daemon's per-client focused-pane + visibility knowledge; "Open" round-trips to
   workspace-switch + focus. Per-pane replace-on-repost dedup (`kelpi-<paneID>`) is kept.
4. **Clipboard bridging.** OSC 52 events surface in the daemon but the clipboard belongs to
   the *client machine*. The bridge is a broadcast: an accepted write goes to every attached
   client, and each writes its own clipboard. Writes are gated by `clipboard-write` (default
   off) and reads are refused outright, which is stricter than the pre-port app (it honoured
   OSC 52 unconditionally in both directions, auto-confirming every read); the only consent
   rule that survives a daemon whose clipboard lives on a different machine from the PTY is
   "no". Image paste round-trips through the daemon because the temp PNG must exist on the
   PTY host's filesystem.
5. **macOS keycodes in the named-key table** were an implementation detail of the pre-port
   encoder — what matters downstream are the byte mappings (`\r`, `\t`, `\x1B`, space,
   `\x7F`, `\x03`) and mode-aware arrows. The daemon's encoder writes those bytes directly
   and carries no keycodes. The unknown-key error string is byte-for-byte the old CLI's, so
   scripts that match on it keep working.
6. **Search.** Neither renderer exposes find, so the daemon implements text search over its
   own grid/scrollback (`packages/daemon/src/term/search.ts`) and publishes the same
   searching/needle/total/selected state as workspace deltas; highlight rendering is
   client-side: the engine paints every visible match of the daemon's needle and the selected
   match the daemon's reply names (section 7.7). The Kelpi default match colors stay overridable
   by user config as kelpi-config keys.
7. **`cellSize` provenance.** The renderer (client) owns font metrics; the daemon holds
   cols/rows authoritatively (it drives PTY size), while cell-pixel size is client-reported.
   The client is the source of "px per cell" and the daemon the source of "cols × rows".
8. **Multi-client focus.** "Focused pane" is per-client, and workspace focus is
   daemon-canonical (last report wins); notification suppression suppresses only when *some*
   visible client has the pane focused in its active workspace (section 7.4).

**Things deliberately NOT in this subsystem** (specced elsewhere): pane/workspace layout
and split-ratio math, socket wire framing and target resolution
(`resolvePaneTarget`), agent status lifecycle, markdown/diff/web panes, keybinding maps.
This doc covers only what those layers *call into* the surface layer for.
