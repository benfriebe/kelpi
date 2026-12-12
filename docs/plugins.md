# Kelpi plugins

Plugins can add custom panes, replace workbench views, register commands, and run background
code on the daemon machine. They install independently of the Kelpi application build.
Plugins can also define nested UI containers, guard commands, and supply versioned services.
They can contribute conditional menus and native status/header items, publish live context
and badges, group settings, and present shared prompts and actionable notifications. The
[UI contribution guide](plugin-ui.md) and [UI Lab](../examples/plugins/ui-lab) cover these APIs.
The included [Agent Board](../examples/plugins/agent-board) uses the same HTML view as a pane,
sidebar, inspector, bottom panel, workspace, toolbar, status bar, or settings view.

The supported contract is **plugin API version 1** and **Kelpi protocol generation 2**
(WebSocket generation 3).
The [roadmap and progress](plugin-roadmap.md) distinguish implemented capabilities from
remaining work; the [extensibility audit](plugin-extensibility-audit.md) records the original
design. For a practical starting point, use the [development guide](plugin-development.md).

## Try the example

To test this checkout beside your existing Kelpi, start an isolated instance from the
repository root after [preparing the checkout](plugin-development.md#prepare-a-source-checkout),
including its vendored engine and dependencies:

```sh
node scripts/dev-instance.mjs --state out/plugin-playground
```

It builds this tree and uses its own database, sockets, ports, configuration, and Electron
profile. Ctrl-C stops that instance; the named state directory survives for your next test.
Install examples through its Settings → Plugins, or run its CLI from one of its terminal
panes. An external terminal must use the `KELPI_SOCKET` printed by the script and this
checkout's `node packages/cli/dist/kelpi.js`. Set `KELPI_REQUIRE_SOCKET=1` as shown in the
[private-instance setup](plugin-development.md#start-a-private-instance) so a missing route
cannot fall back to the installed app.

Run the following from the repository root in a terminal pane of that private instance:

```sh
kelpi plugin install ./examples/plugins/agent-board --trust
kelpi plugin list
kelpi plugin run example.agent-board.open
kelpi plugin run example.agent-board.history
```

You can also install a local directory or `.kelpi-plugin` file in Settings → Plugins. The source must exist on
the **daemon machine**, including when using Kelpi from another device. Installation requires
an explicit trust acknowledgement. Paired device credentials can use installed plugins;
installing, inspecting revision history, switching revisions, removing, enabling, disabling,
reloading, or selecting service providers requires the daemon owner.

Use **Settings → Plugins → Workbench views** to choose **Workspaces**, **Inspector**, or an
installed plugin on either side. To put Inspector on the left and Workspaces on the right,
set **sidebar.primary** (left) to **Inspector**; the two built-in views trade sides in one
action. Setting **sidebar.secondary** (right) to **Workspaces** does the same. Choosing
Workspaces on the left restores their original arrangement. Inspector and plugin headers
also have a view picker; the Workspaces filter keeps its full width without a picker beside it.

The built-in views keep their width, controls, and keyboard shortcuts when they move.
Workspaces resizes from the edge nearest the pane grid on either side. Each built-in view
has one host; selecting a view already on the other side exchanges the two views when their
placements permit it. Plugin views can still appear on both sides. Plugin sidebars retain
their header picker and **Manage plugins…** shortcut. Choices survive window reloads.

[Sidebar Lab](../examples/plugins/sidebar-lab) provides dedicated Workspaces and Inspector
replacements, including connected-daemon navigation, repository tools and persisted display
preferences. Install `./examples/plugins/sidebar-lab` to try it. The
[feature guide](plugin-features.md) explains the native module contract and navigation scope.

Settings → Plugins → Workbench views also lets you change the other placements, and the root
bands can be hidden; see [hiding bands and Zen Mode](#hiding-bands-and-zen-mode).
The default views are registered native adapters; external contributions use the same slot
selection and fallback rules. Preferences belong to the client and stable daemon identity.
If a plugin is missing, disabled, or its backend fails, the workbench restores the bundled
view. The preferred selection remains saved, so enabling the plugin restores it. The Plugins
management controls and “Restore bundled views” remain reachable through Settings and the
command palette even when a custom view replaces the workspace or top bar.

The command palette, the shared prompts and the notification stack are three further placements
in that list, `interaction.palette`, `interaction.prompts` and `interaction.notifications`,
selected independently of each other. They are Settings-only: all three appear in a plugin's
`ui.getWorkbench().slots`, but `ui.selectView` refuses them, because these presenters render other
plugins' requests. A container cannot declare any of them. A prompts presenter draws modal quick
picks, inputs and dialogs; a notifications presenter draws the corner stack, in a box the host
places and sizes from a height the presenter declares. When a selected presenter fails, the
bundled palette, prompts or notification stack takes the placement
back for the rest of the window session, the live request keeps its ID and is re-presented, a
failure toast is raised, and **Retry presenter** appears beside the selection; the saved
selection is retained as it is for every other slot. Password inputs and native destructive
confirmations are always drawn by the bundled presenter, native toasts are host chrome and are
never projected, and phone windows keep the bundled
presenters. See [selectable interaction presenters](plugin-ui.md#selectable-interaction-presenters).

The Settings dialog is a fourth, `settings.window`. A selected view draws the rail and the panel
inside the host's dialog; the host keeps the frame, backdrop, modal presence, Escape, Close and
focus. It is Settings-only in the same way, and a container cannot declare it. General,
Workspaces and Appearance are projected as closure-free field descriptors, each alongside a
host-drawn remainder the presenter never sees: General's failed TCP bind line, CLI compatibility
note and config-file footer; Workspaces' cross-reference and footer; and Appearance's preset theme
gallery, importer and share codes, chrome colour map and agent-status colours, terminal theme
picker with its background swatch and resolved-appearance readout, group-band fill slider,
per-metric stat toggles, adaptive sparkline colour, search highlight preview and every Reset.
Plugins, Remote, Profiles, Keybindings, Labels, Repositories and Web are drawn by the bundled
panel whatever is selected, and so are both key recorders and every destructive confirmation. A presenter routes and edits; config keys, verbs, file paths, pairing
tokens and profile environment values are never projected. On failure the bundled panel takes the
placement back with every draft intact, **Retry presenter** appears beside the selection, and
phone windows keep the bundled sheet. See
[selectable Settings presenter](plugin-ui.md#selectable-settings-presenter).

Every pane's header band is a fifth, `pane.chrome`. One selected view draws the band of every
visible pane of the displayed workspace, from one frame carrying the panes that fit a 256 KiB budget
and a count of the rest; a withheld pane keeps the bundled header. It is Settings-only in the same
way, and a container cannot declare it. The host keeps the band itself - its height, its fill, the
focus ring around it, the pane context menu, the inline rename field, every destructive
confirmation, the dividers, the resize badge, the terminal's mirror clip wash and the find bar - and
clips the presenter's single frame to the bands it granted, so a click below a header still reaches
the terminal under it. A presenter declares how tall a band it needs and the host clamps it to the
smaller of 96 px and a quarter of that pane's height before the pane's body, a terminal's rows and a
web pane's native bounds are laid out under it. Controls and other plugins' `pane.header` items
arrive as opaque per-frame refs, never as plugin ids or command names. On failure **every** pane is
back on the bundled header in the same commit with every declared band dropped, a failure toast is
raised, **Retry presenter** appears beside the selection, and phone windows keep their own header.
Standing the placement down - the bundled header, a disabled plugin, an uninstalled one - hands
every declared band back in the same commit. The pane-move drag still works from a presented band: a
press inside an iframe never leaves that iframe, so a presenter declares which parts of its band
behave like a title bar and the host lays its own surfaces over them, with a reserved 12 px grip at
the leading edge as the floor.
See [pane chrome](plugin-ui.md#pane-chrome).

The find bar is a sixth, `pane.search`. One selected view draws the bar that ⌘F opens over a SHELL
pane, from one frame about the one pane Kelpi is searching: the needle, the case flag, the total,
the selected match and the rectangle the bar may occupy. It is Settings-only in the same way, and a
container cannot declare it. Markdown and diff previews count matches inside their own sandboxed
frames and a web pane counts inside its page, so both keep their native bars, and opening a search
stays a host gesture - there is no presenter call for it. The needle, the total and the selection
are workspace state on the delta stream, so two windows agree on them and a presenter asks for
changes through calls rather than holding any of it; the reveal and the highlight stay with the
terminal renderer. A presenter declares how big its bar is and the host clamps it to the smaller of
480 px and the pane's inner width, and to the smaller of 96 px and a quarter of the pane. The host
relays exactly four chords into the window - Escape, the toggle-search chord, ⌘G and ⇧⌘G (Ctrl-G and
Shift-Ctrl-G where Ctrl is the primary modifier) - and everything else stays in the frame; ⌘G steps
only while the frame or the searched pane holds the caret. The frame's needle is the one the user
typed last while it is still on its way to the daemon, so a bar that takes over mid-word is handed
what was typed. Scrollback is withheld, but the counts are not: a needle and the `total` it comes
back with say whether that text is in the searched pane's buffer, which is what a find bar is and
is stated rather than bounded. On failure the native bar comes back with the needle intact and its
field focused, the case flag goes back off with the presenter that drew its toggle, a failure toast
is raised, **Retry presenter** appears beside the selection, and phone windows keep the native bar.
See [pane search](plugin-ui.md#pane-search).

Plugin panes participate in normal splits, moves, zoom, parking, and close/reopen. They retain
their descriptor and JSON state when the plugin is missing, disabled, updated, or removed.
Parked plugin panes also survive daemon restarts. A missing plugin never spawns a terminal.

[Chrome Lab](../examples/plugins/chrome-lab) replaces the toolbar and status bar using live
window chrome state and the shared command registry. It preserves other plugins' menu/item
contributions. See the [chrome feature guide](plugin-chrome.md) for commands, status data,
ownership and the isolated development workflow.

[Interaction Lab](../examples/plugins/interaction-lab) presents the command palette and the
shared modal prompts from the public interaction feed, with no build, plus a one-command backend that asks through them. It is
selected per placement in Settings → Plugins → Workbench views; see the
[UI guide](plugin-ui.md#selectable-interaction-presenters) for what a presenter receives, what
is withheld, and how a failed presenter falls back to the bundled one.

[Settings Lab](../examples/plugins/settings-lab) presents the Settings dialog from the public
settings feed, with no backend and no build: the rail from the projected section list, a panel for
every projected field kind, and a note where the host draws a native remainder. It is selected
for `settings.window` in Settings → Plugins → Workbench views; see the
[UI guide](plugin-ui.md#selectable-settings-presenter) for the native sections and the recovery
path, and its README for the diagnostics and the deliberate crash and stall hooks the live
scenario uses.

[Pane Lab](../examples/plugins/pane-lab) draws every pane's header band from the public pane chrome
feed, with no backend and no build: a band per carried pane positioned at the rectangle the frame
gives it, a declared two-line band on wide panes, the host's controls and other plugins' items by
opaque ref, and the withheld count printed. It is selected for `pane.chrome` in Settings → Plugins →
Workbench views; see the [UI guide](plugin-ui.md#pane-chrome) for the geometry, what is withheld and
how a failed presenter puts every bundled header back at once, and its README for the diagnostics
and the deliberate crash and stall hooks the live scenario uses.

[Search Lab](../examples/plugins/search-lab) draws the terminal find bar from the public pane search
feed, with no backend and no build: a needle field, a case toggle, a count read out of the daemon's
own numbers, step and close controls, and a box declared from what it measured. It is selected for
`pane.search` in Settings → Plugins → Workbench views; see the
[UI guide](plugin-ui.md#pane-search) for the four relayed chords, the caret rules and what is
withheld, and its README for the diagnostics and the deliberate crash and stall hooks the live
scenario uses.

[Document Lab](../examples/plugins/document-lab) replaces Markdown, Scratchpad and Diff bodies
while preserving their native pane IDs and buffers (and attaches read-only to CSV tables). The
[document guide](plugin-documents.md) covers shared SDK/CLI source APIs, guarded revisions,
renderer selection and pending-input recovery, including remote and phone views, and the
row-level `documents.csv` API for [CSV table panes](csv-pane.md).

[Terminal Lab](../examples/plugins/terminal-lab) attaches a terminal emulator to an existing
native process; [Browser Lab](../examples/plugins/browser-lab) replaces native browser controls
while keeping the page and its session. See the [terminal](plugin-terminals.md) and
[browser](plugin-browser.md) contracts for attachment and ownership. These dedicated native
placements are separate from Agent Board's general pane and workbench placements.

## Package format

The [development guide](plugin-development.md) covers templates, live editing, portable
artifacts and version controls in Settings using a private instance.

Start a build-free local package with `kelpi plugin init ./my-plugin --id example.my-plugin`.
This command works offline without a daemon and refuses to overwrite an existing directory.

Validate the source and create a portable artifact without executing its code or contacting
a daemon:

```sh
kelpi plugin validate ./my-plugin --json
kelpi plugin pack ./my-plugin --out ./my-plugin.kelpi-plugin --json
kelpi plugin validate ./my-plugin.kelpi-plugin --json
```

Install the artifact through the CLI of the intended running daemon:

```sh
kelpi plugin install ./my-plugin.kelpi-plugin --trust
```

Validation checks API compatibility, manifest declarations, entry files, portable paths,
and package limits. The report includes the manifest version, dependencies, content revision,
and each file's size and SHA-256 digest. Its `warnings` list, also printed to standard error,
names declarations that still validate but are probably mistakes, such as a command `icon`
this build does not draw. Installed dependency availability is checked by the
daemon, rather than by offline validation. Validation never runs the backend or proves that
its code works.

The version 1 `.kelpi-plugin` format is gzip-compressed JSON containing canonical, sorted
paths and base64 file bytes. Packing the same bytes produces the same artifact, independently
of source timestamps or directory enumeration order. The embedded revision is checked when
reading it; this detects corruption, but is not a signature or a trust decision. Packing
creates a local artifact; it does not publish, upload, or install it. Package output
must be outside the source directory and must not already exist. Symlinks, special files,
path traversal, case/Unicode aliases, and file/directory collisions are rejected. Both directory
installs and artifact installs use the same validation and content identity.

Ship prebuilt, self-contained JavaScript and browser assets:

```text
my-plugin/
  kelpi.plugin.json
  backend.mjs          optional Node backend, outside ui/
  ui/
    index.html
    app.js
    style.css
```

```json
{
  "id": "acme.dashboard",
  "name": "Dashboard",
  "version": "1.0.0",
  "apiVersion": 1,
  "trust": "full",
  "backend": "backend.mjs",
  "activation": "startup",
  "contributes": {
    "views": [{
      "id": "acme.dashboard.board",
      "title": "Dashboard",
      "entry": "ui/index.html",
      "stateVersion": 1,
      "placements": ["pane", "sidebar.primary", "panel.bottom"]
    }],
    "commands": [{
      "id": "acme.dashboard.open",
      "title": "Open Dashboard",
      "shortcut": "super+shift+b",
      "menu": "both"
    }],
    "settings": {
      "showIdle": { "title": "Show idle panes", "type": "boolean", "default": true }
    }
  }
}
```

IDs use lowercase dot-separated namespaces; contribution IDs start with the plugin ID.
`kelpi.*` is reserved for bundled features. Commands and views must have unique IDs.
Settings support string, number, or boolean defaults. Declared backend commands must match
the commands registered during activation.

Supported built-in placements are `pane`, `sidebar.primary`, `sidebar.secondary`, `panel.bottom`,
`topbar`, `statusbar`, `workspace`, `settings`, `document.markdown`, `document.scratchpad`,
`document.diff`, `document.csv`, `terminal`, `browser`, `interaction.palette`, `interaction.prompts`,
`interaction.notifications`, `settings.window`, `pane.chrome`, and `pane.search`. A view can support
several placements or a declared custom slot. Document, terminal and browser placements accept
isolated views, not containers. Neither do the palette, prompts, notifications, Settings presenter,
pane chrome and pane search placements: a presenter owns its whole surface.
Workbench chrome placement controls apply to the desktop layout.
Plugin panes and document, terminal and browser renderers also work in phone and secondary-daemon workspaces.

A view or container in `topbar`, `statusbar` or `panel.bottom` may declare its band height with
`bandHeights`, one integer per band it lists in `placements`:

```json
{ "id": "acme.dashboard.bar", "title": "Dashboard bar", "entry": "ui/bar.html",
  "placements": ["topbar", "statusbar"], "bandHeights": { "topbar": 36, "statusbar": 22 } }
```

| Band | Range (px) | Undeclared |
| --- | --- | --- |
| `topbar` | 28 to 64 | 44 |
| `statusbar` | 16 to 48 | 32 |
| `panel.bottom` | 80 to 480, and at most half the window | 220 |

A value outside its range, a fractional value, or a band the view does not list is refused at
install. The height is static on purpose: a band moves the whole pane grid, so a height that
arrived after the view loaded would resize every terminal twice at each launch. The bundled
toolbar and status bar keep their own 32 and 24 px. See
[hiding bands and Zen Mode](#hiding-bands-and-zen-mode).
Browser controls target the owning daemon; native page display requires its Electron host window.
Native window controls, layout/focus ownership,
authentication, and recovery controls remain part of the application kernel.

`startup` activates a backend when the daemon starts, with no UI required. `on-demand`
(the default) activates when a view attaches or a declared command runs. Backends remain
active until disabled, reloaded, removed, replaced, or the daemon stops. View instances have
independent lifetimes. Background work that must outlive a pane belongs in the backend.

The installer validates the manifest and entries, rejects symlinks, copies the exact package
bytes, and gives that revision a SHA-256 identity. It skips `.git` and `node_modules`.
Bundle dependencies into your backend and UI before installing. Limits are 32 MiB of file
content, 2,000 files and 2,000 directories per package, 100 installed plugins, and 100
contributions per contribution array. Archive input and its decompressed JSON envelope are
each limited to 48 MiB; base64 and metadata count toward that envelope limit.
Portable paths are limited to 512 UTF-8 bytes in total and 255 bytes per component.

Reinstalling a package first installed by the older directory-only installer may assign a
new revision to identical files because the new hash uses a portable path order. Existing
installed packages and saved panes remain usable.

To apply edits, build the source directory and **install it again**. Installation switches
the selected revision and refreshes attached views. `kelpi plugin reload <id>` restarts the
installed copy; it does not copy edits from the original directory. Plugin data and settings
survive reinstall and removal.
Reinstalling the same healthy, enabled revision is a no-op; use `reload` when you want to restart it.
For continuous development, `kelpi plugin dev <directory> --trust` validates and applies
stable changed revisions. It keeps watching after invalid edits or failed updates.

### CLI verbs

A plugin can add its own top-level `kelpi` verb, so `kelpi hello a b` runs one of its commands
with the words after the verb and prints plain text, rather than `kelpi plugin run` printing JSON
([#391](https://github.com/benfriebe/kelpi/issues/391)). Map each verb onto a command the plugin
declares:

```json
"contributes": {
  "commands": [{ "id": "acme.dashboard.hello", "title": "Say hello" }],
  "cli": [{ "name": "hello", "command": "acme.dashboard.hello", "summary": "Say hello to the arguments" }]
}
```

- `name` is one lowercase word matching `^[a-z][a-z0-9-]*$`, at most 32 characters, and unique
  within the plugin.
- A built-in verb is refused, as are `help` and `version`: `cli verb "pane" is a built-in kelpi command`.
  The list is `BUILTIN_CLI_VERBS` in [cli-verbs.ts](../packages/protocol/src/cli-verbs.ts).
  `kelpi plugin validate`, `pack`, install, dev-install and rollback all refuse it.
- `command` must be one of this plugin's own `contributes.commands`.
- `summary` is required, at most 120 characters, with no line breaks or other control
  characters; `kelpi --help` prints it as is.
- Install refuses a verb that another installed plugin already declares, enabled or disabled:
  `cli verb "hello" is already provided by plugin acme.other`. The first plugin keeps the name,
  so a second one cannot quietly shadow it. Reinstalling or updating the same plugin keeps its
  verbs. Offline validation cannot see other plugins, so this check happens only at install.

The other rules are manifest errors, so `kelpi plugin validate` reports them without a daemon;
its report lists the declared verbs under `cli`. Verbs sit at the top level rather than under a
prefix. The CLI dispatches its own verbs first without asking the daemon, so if a later Kelpi
release adds a built-in with the same name, the built-in wins: the installed plugin still loads
and keeps working otherwise, but that one verb is no longer listed by `kelpi --help` or
reachable, and `cli` answers `unknown kelpi verb: <verb>` for it.

The command receives a `CliInvocation` as its args:

| Field | Value |
| --- | --- |
| `argv` | Every word after the verb, in order. `--help` is passed through; a `--json` before any `--` is removed and sets `json`. |
| `cwd` | The caller's working directory, on the machine running the CLI. |
| `isTTY` | Whether the CLI's standard output is a terminal. |
| `json` | Whether the caller passed `--json`. |

Its context carries the caller's `paneID` when the CLI runs inside a pane of the daemon it asks,
and that pane's `workspaceID`. A pane ID that daemon does not know, such as one a CLI in another
Kelpi's pane forwards, is left out unless the request also names a `workspaceID`, so a plugin never
acts on a foreign pane. It returns a `CliResult`, `{ text?, json?, exitCode?, stderr? }`:

```js
api.commands.register('acme.dashboard.hello', ({ argv, json }) => {
    if (json) return { json: { argv } };
    return { text: `hello ${argv.join(' ')}`, exitCode: argv.length ? 0 : 2 };
});
```

The CLI prints `stderr` to standard error, then `text` with a trailing newline, or with `--json`
`json` as indented JSON (`{ "text": … }` when the command returned no `json`). It exits with
`exitCode`, 0 when absent. A return value that is not an object prints nothing (`{}` with
`--json`). A result is limited to 256 KiB of JSON, like every plugin result; a larger one fails
only that call with `plugin result exceeds the 256 KiB limit` and the backend keeps running, so a
verb that dumps a log should page or truncate. An unknown verb
still prints `Unknown command`; a verb whose plugin is disabled fails with
`plugin <id> is disabled`. A verb gets no standard input and cannot prompt, so one that needs a
confirmation should take `--yes`. `kelpi --help` lists installed verbs under their plugin's name,
marking disabled ones; see [the CLI reference](cli.md).
The daemon gives each call 30 seconds, activating the plugin's backend included; past that the call
fails, but a handler that is already running is not stopped.

Both requests are actions of the `plugin` envelope. `cli-list` returns
`{ verbs: [{ name, summary, command, pluginID, pluginName, enabled }] }` for every installed plugin,
and `cli` runs one verb:

```json
{"command":"plugin","action":"cli","text":"{\"verb\":\"hello\",\"argv\":[\"a\",\"b\"],\"cwd\":\"/tmp\",\"isTTY\":false,\"json\":false,\"paneID\":\"…\"}"}
```

[CLI Lab](../examples/plugins/cli-lab) adds `kelpi hello` with no views and no build: it prints the
words you pass, sets an exit status, writes to standard error, and with `--json` echoes the
invocation and the pane context it received.

[Run Suggested Command](../examples/plugins/run-suggested) puts a verb beside a window command:
it remembers the `! cmd` line or shell block in Claude's last reply from `agent.event` Stop
events, runs it from ⌃⌥R or a `pane.header` item after a backend dialog, typing into the session
behind `ifRevision`, and adds `kelpi run-suggested`, which cannot prompt, so it prints the
command or runs it with `--yes`.

[Auto-approve](../examples/plugins/auto-approve) adds `kelpi auto-approve on [minutes] | off | status`
the same way, beside a `kelpi.agent.permissions` provider, a status bar item and a palette toggle:
while on, it allows Claude's Bash commands that pass its never-auto-approve list and abstains on
everything else, and `on` and `status` warn on standard error until the provider is selected.

## Updates and recovery

Inspect retained revisions and switch back using their full content identity:

```sh
kelpi plugin history acme.dashboard --json
kelpi plugin rollback acme.dashboard
kelpi plugin rollback acme.dashboard --revision <full-sha256-from-history>
```

Without `--revision`, rollback selects the most recently selected other revision. An explicit
revision can select either an older or newer retained version. Version strings are labels;
two builds with the same version can contain different bytes. History reports the current
selection, original installation time, and compatibility problems for each entry. Up to 100
recently selected revisions are retained in the registry. Older package directories are not
automatically deleted. On upgrade from the old installer, history begins with the currently
selected revision; untracked older directories are not automatically trusted as history.

Before changing a plugin, Kelpi checks contribution ownership, required dependencies and
enabled dependents, and saved state. A revision that removes a saved view or cannot read its
saved `stateVersion` is refused. This covers open, parked and recently closed plugin panes,
and retained state for native document, terminal and browser renderers. A revision declaring
a newer `stateVersion` must handle older saved state when its view attaches; Kelpi does not
invent state migrations.
After a view writes a newer state version, rolling back to code that declares an older version
is blocked, with the saved state retained.

An enabled backend update is checked for activation before the new selection is committed.
An inactive on-demand backend is probed, then stopped after a successful update; its first
installation remains lazy. Startup and already-running backends stay active.
If activation fails, Kelpi restores the previous revision and restarts it when necessary.
Plugin storage and settings writes during this provisional activation are held until it
succeeds; a recovery journal handles a daemon interruption during their commit (it does not
provide a power-loss durability guarantee). Opening panes or
writing pane state from provisional activation is refused; perform those operations after
activation, such as from a registered command or attached view.

Revision switching preserves pane IDs, descriptors, saved state, and native terminal/browser
sessions. It restarts plugin code and remounts its views. Selecting an older revision does
not rewind data written by a previously successful version. Full-trust code can also change
external files, processes and services; revision recovery cannot undo those effects.

## Backend and view APIs

The [SDK declarations](../packages/plugin-sdk/index.d.ts) are standalone and do not import
Kelpi's internal stores or React types. The SDK is available in this checkout as
`@kelpi/plugin-sdk`.

### SDK artifacts

To use the SDK from a project outside this repository, create and install its npm artifact.
This `.tgz` contains the SDK's public types and helpers; a `.kelpi-plugin` contains an
installable plugin. Neither packing command publishes to a registry.

```sh
# From this checkout; choose an existing destination directory.
npm pack ./packages/plugin-sdk --ignore-scripts --pack-destination /tmp
# From your external plugin project.
npm install /tmp/kelpi-plugin-sdk-0.1.0.tgz
```

Use the actual filename printed by `npm pack`; the filename above corresponds to the
checkout's SDK version `0.1.0`.

Bundle imported SDK runtime code with your browser assets before packaging. A build-free view
can use the injected `window.kelpi` without a runtime dependency. Backend types work in a
Node-only TypeScript project; view types additionally require the DOM library. Run
`pnpm --filter @kelpi/plugin-sdk test:package` to pack the actual SDK, install it into a temporary
external project, and verify both type environments and runtime imports without publishing.

### Backend and view entry points

Backends export `activate(api)` from their entry module. Activation may return an async
cleanup function; alternatively export `deactivate()`. Register handlers before activation
resolves. A simple backend is:

```js
export function activate(api) {
    api.commands.register('acme.dashboard.open', () => api.openView('acme.dashboard.board'));
    const off = api.events.on('state.changed', async event => {
        await api.storage.set('lastSequence', event.sequence);
    });
    return () => off();
}
```

Each HTML document receives `window.kelpi` before its scripts run. It can use ordinary HTML,
React, Vue, Svelte, or another framework bundled as browser code. Use relative asset URLs.
The SDK's `getKelpi()` returns the same object if you prefer an imported, typed accessor.

The SDK includes typed `workspaces`, `groups`, `panes`, `layout`, `terminal`, `browser`, `agents`, `git`,
and `appSettings` helpers over Kelpi's existing operations. Their public DTOs use camelCase,
and command failures reject with `KelpiError`; the raw `command()` API retains its original
reply shape. `settings` remains plugin-scoped; `appSettings` targets application settings.
See the [SDK guide](../packages/plugin-sdk/README.md) and [domain types](../packages/plugin-sdk/domain.d.ts)
for operation-specific arguments, results, and dispatch-versus-completion semantics.

```js
const api = window.kelpi;
await api.ready;
const snapshot = await api.snapshot();
document.body.textContent = `${snapshot.state.workspaces.length} workspaces`;
```

| API | Behavior |
| --- | --- |
| `snapshot()` | Daemon state DTO with event epoch and sequence. |
| `command(payload, context?)` | The existing CLI/UI command router, including workspace, pane, agent, git, settings, search, content, and native web-host operations. |
| `openView(viewID, {workspaceID?, state?, focus?})` | Create this plugin's registered pane view in the specified or contextual workspace, beside the contextual pane when there is one. `focus` defaults to true (a click); backend code with no gesture passes `false` so the view opens in the background. Returns pane/workspace IDs. |
| `commands.register(id, handler)` | Backend only. Handler receives JSON arguments and invocation context. |
| `commands.execute(id, args?)` | Invoke a declared command, including another installed plugin's command. |
| `events.on(name, listener)` / `emit(name, data?)` | Subscribe to a named event or `*`; emit an event under this plugin's namespace. Returns an unsubscribe function. |
| `agents.onEvent(listener)` | One `agent.event` per agent hook Kelpi handles, typed `AgentHookEvent`, shown as a notification or not. The listener gets the payload and the raw event. Returns an unsubscribe function. |
| `storage.get(key)` / `storage.set(key, value)` | Persistent JSON belonging to this plugin on this daemon. |
| `settings.get()` / `settings.set(key, value)` | Manifest defaults plus persisted overrides; changes emit `settings.changed`. Overrides outlive `kelpi plugin remove` and a later reinstall inherits them ([#198](https://github.com/benfriebe/kelpi/issues/198)). Nothing clears one: `set` only merges, and writing the manifest default back persists it as an override, so a genuinely clean install means deleting `<db>.plugins/data/<plugin-id>/settings.json`, where `<db>` is the daemon database path. [Service provider preferences](plugin-services.md) survive removal the same way but, unlike settings, do have an explicit clear. |
| `documents.get/edit/save/setMode/refresh/watch/unwatch` | Shared native Markdown, Scratchpad, Diff and CSV source API with guarded revisions. Document views also use `stage/applyDraft` to preserve pending edits; see [document renderers](plugin-documents.md). |
| `documents.csv.state/rows/edit/sort/find/findStep/setHeaderRow/discard` | CSV table rows in view order and generation-guarded row/cell edits, with `CSV_*` error codes; see [CSV tables](plugin-documents.md#csv-tables). |
| `files.read(path)` / `files.write(path, text)` | UTF-8 files on the daemon machine; reads are limited to 256 KiB. |
| `process.exec(file, args?, {cwd?})` | Run a program on the daemon machine; argv is passed directly, without a shell. Returns stdout/stderr. |
| `terminal.watch(paneID)` | Subscribe to an existing PTY and receive its initial base64 snapshot and geometry. `terminal.output` events identify the returned subscription. |
| `terminal.unwatch(subscription)` | Release a terminal subscription. |
| `terminal.attach({cols, rows, onFrame, onAction?})` | Terminal replacement view only. Attach an emulator to this pane's existing process with consumed-frame acknowledgements, raw input, modes, geometry and host actions. See [terminal renderers](plugin-terminals.md). |
| `browser.get/watch/unwatch` | Observe native tabs, navigation, host availability, favourites and inspector revisions on the owning daemon. |
| `browser.attach({element, onPresentation, onAction?})` | Browser replacement view only. Place the existing native page inside a measured slot; retain tabs and sessions across swaps. The [browser guide](plugin-browser.md) covers shared navigation, capture, cookies, inspection and batch APIs. |
| `ui.reveal(paneID)` | Ask the invoking window to reveal a pane; broadcasts when no window context exists. |
| `ui.showDialog(options, target?)` | Ask with a dialog; resolves with the chosen action ID, or null on Escape or dismissal. A view's prompt belongs to the view and takes no `target`. A backend's opens in the invoking window or `target.windowID`, else rejects with code `NO_WINDOW`; see [prompts from a backend](plugin-ui.md#prompts-from-a-backend). |
| `ui.showQuickPick(options, target?)` | Pick one enabled item; resolves with its ID, or null. Same routing as `ui.showDialog`. |
| `ui.showInput(options, target?)` | Ask for text; resolves with the entered string (possibly empty), or null. Same routing as `ui.showDialog`. |
| `ui.showNotification(options, target?)` | Show a notification; resolves with an action ID, or null on dismissal or expiry. Same routing as `ui.showDialog`. |
| `setState(object)` | View only. Persist this pane's state and current manifest state version. |
| `ui.activateWorkspace(id)` / `ui.focusPane(workspaceID, paneID)` | View only. Change selection in the attached client runtime. |
| `ui.getNavigation()` / `ui.onNavigation(listener, onError?)` | View only. Read/watch the primary window's connected hosts, workspace summaries and active selection. Returns opaque host IDs without connection credentials. Embedded remote views require per-host navigation trust in Settings ▸ Remote. |
| `ui.selectWorkspace(hostID, workspaceID)` | View only. Select a connected local or remote workspace in this window; embedded remote views require the same per-host navigation trust. Domain commands retain their owning daemon. |
| `ui.notify(message)` | View only. Show a Kelpi notification. |
| `call(method, args?)` | Generic JSON bridge used by these helpers; method names are in `PluginService.api`. |

Use explicit workspace/pane IDs in raw command payloads, following the
[wire catalog](wire-protocol.md), [socket handlers](socket-handlers.md), and existing
[UI command router](../packages/daemon/src/ws/sync.ts). For example:

```js
const result = await kelpi.command({ command: 'workspace-list' });
if (!result.ok) throw new Error(result.error);
```

Raw commands preserve their existing `{ok, ...}` replies. Bridge errors reject promises;
callers must also inspect a raw command's `ok`. Streaming `follow` commands and content/web
console subscriptions are excluded from the one-shot command API. Use events and
`terminal.watch`, and resnapshot when needed. Plugin administration is excluded from this
API, and so are the remote-access verbs (`remote-status`, `remote-pair`, `remote-revoke`,
`remote-delete`, #455): who may reach this Mac from another device is the owner's call, so a
plugin cannot list, mint or revoke device tokens (`"<verb> is not available to plugins"`).
Full-trust backends can additionally import Node modules and invoke the daemon's CLI.
Backends and managed processes receive this daemon's `KELPI_SOCKET`, its control secret
(`KELPI_SOCKET_SECRET`, which the TCP route asks for first, wire-protocol.md §1.3) and
`KELPI_REQUIRE_SOCKET=1`, so a missing route fails instead of falling back to another local
daemon. Managed processes read the current route at launch; reload a backend after changing
its daemon's control listener if it spawns CLI processes directly from its inherited environment.

Invocation context contains a stable `daemonID` and, when applicable, `clientID`, `windowID`,
`workspaceID`, `paneID`, and `viewID`. Backends inherit command context across async calls.
A sidebar has workspace/view context and does not claim the currently focused terminal as
its own pane. Background callbacks should pass explicit IDs. Remote panes use the remote
runtime: files, processes, commands, and storage execute on that daemon.

## State, events, focus, and appearance

`kelpi.state` and `kelpi.stateVersion` contain the persisted pane state and the version that
wrote it. Migrate your own state when its version differs, then call `setState` to save at
the manifest's current version. Slot views have no pane to write; use plugin storage for
their preferences. JSON values must be finite, acyclic, plain data without prototype keys,
within 256 KiB and 32 levels. The whole storage object also has the 256 KiB limit.

`snapshot()` provides a sequence anchor. Subscribe before taking the snapshot, then discard
events at or before its sequence. `state.changed` contains the same serialized domain events
as client replication; a background workspace create or move to another workspace (#307, #298)
leaves the active workspace alone, so it emits no `active-workspace-changed`. `daemon.<type>`
exposes daemon broadcasts; `settings.changed` and `terminal.output` are plugin service events. Custom emissions are named `<plugin-id>.<name>`.
The epoch changes on every daemon restart, while daemon identity stays stable.

`daemon.notification` and `daemon.attention-request` from a muted workspace still reach
plugins, carrying `muted: true`; the key is absent otherwise. No `notification` or
`attention-request` message reaches a window session, so Kelpi itself shows no banner and
plays no sound, bounce or title flash (agent-lifecycle.md §7.6). Plugin views are the
exception by design: they receive the same event, wrapped in a `plugin-event`, so a conductor
plugin can still react to its muted children. A view must therefore honour `muted` and not
echo such an event as a notification of its own (`ui.showNotification`, `ui.notify`), or it
undoes the owner's mute. `api.workspaces.setMuted(id, muted?)`
sets the flag (omit `muted` to toggle), `api.workspaces.create({ muted: true })` creates a
workspace muted, and `api.workspaces.list()` reports `muted` on every entry. The chrome
snapshot's `agents.muted` and the `muted` bucket of `agentPanes` count the waiting panes of
muted workspaces, which `agents.waiting` leaves out.

`agent.event` is one event per agent hook Kelpi handles (`kelpi event start`, `stop`,
`notification`, `error`, `session-start`, `session-end` and, one per permission decision,
`permission-request`; agent-lifecycle.md §7.7), so a plugin
can react to an agent without reading its screen. `kelpi event resume`, which fires after every
tool call, publishes none: when it puts a pane back to running after an answered prompt, the
change arrives as `state.changed`'s `agent-status-changed`, like any status change. It fires whether or not a desktop
notification is shown: for the focused pane of an active window, in a muted workspace, and
when the pane's status did not change. It is published after Kelpi applied the hook, so
`panes.list` already agrees with it. `api.agents.onEvent(listener)` subscribes to it and passes
the typed payload; `api.events.on('agent.event', ...)` sees the same events in `event.data`.
Kelpi's own carry no `pluginID`, which `agents.onEvent` checks, since a plugin whose ID is
`agent` could emit a look-alike. Nothing fires for a pane whose agent is being restarted on a
new terminal host, or for a pane no workspace owns.
Any applied lifecycle verb publishes one, including a plugin's own `api.agents.*` calls, so a
plugin that answers an event by calling `agents.notify` loops.

| Field | Present |
| --- | --- |
| `type` | Always: the wire verb, `start`, `stop`, `notification`, `error`, `session-start`, `session-end` or `permission-request`. |
| `paneID`, `workspaceID` | Always. |
| `agent` | Always: the pane's agent kind after the event, `claude` when none is recorded. |
| `sessionID` | When the pane is bound to a session after the event, including the one the hook's own `session_id` bound. |
| `status` | Always: the pane's status after the event. |
| `title`, `body` | `notification`. |
| `notificationType` | Claude Notification: `permission_prompt`, `idle_prompt`, `elicitation_dialog`, and so on. |
| `message` | `error`. |
| `lastAssistantMessage` | Claude Stop: the final reply's text, at most 64 KiB of UTF-8. `lastAssistantMessageTruncated: true` when it was cut. |
| `transcriptPath` | `notification`, `stop` and `session-start`, when the hook carried it. |
| `backgroundTasks` | `stop` and `notification`, only when greater than 0. |
| `toolName` | Codex PermissionRequest (`notification --agent codex`). |
| `behavior`, `provider` | `permission-request` (#388): one event per Claude permission decision, `behavior` `allow`, `deny` or `abstain`, `provider` the provider asked (absent when none could be), with `toolName` and, on a deny, `message`. Never the tool input. |
| `muted` | `true` in a muted workspace, absent otherwise, as on `daemon.notification`. Honour it the same way. |

Backend and frame delivery each use a bounded queue (32 events / 512 KiB), with one event
awaiting acknowledgement. Awaited listeners apply backpressure. Overflow emits `gap`:
take a fresh snapshot instead of assuming every intermediate event arrived. Delivery is
ordered within an epoch, with no durable replay or exactly-once promise. `kelpi plugin watch`
streams an initial snapshot followed by events; closing the connection unsubscribes it.

The host forwards visibility, persisted state, theme variables, and claimed Kelpi shortcuts
to a view. Theme variables are `--kelpi-bg`, `--kelpi-fg`, `--kelpi-fg-secondary`,
`--kelpi-fg-tertiary`, `--kelpi-surface`, `--kelpi-border`, and `--kelpi-accent`.
Pane focus follows pointer/focus events inside the frame. When a view's pane is focused, the host
focuses the frame once its document has connected, never while it is still loading. A view with
its own text field passes the caret on itself: listen for the window's `focus` event, which also
fires each time the pane is focused again, and check `document.hasFocus()` once the field exists,
in case the frame was focused before the listener could hear it. Only shortcuts claimed by Kelpi
are forwarded out of it; ordinary typing remains in the custom UI. Built-in shortcuts win
collisions; the first available plugin command wins a collision between plugins. Commands
also appear in the palette, plus the optional pane/workspace menu, and in Help under the
plugin's name, whatever their `when` says, with the chord that runs each one, what runs
instead when a built-in or an earlier plugin takes it, and what a later plugin runs on it while
the command does not apply. Views read the same list as the chrome
snapshot's [`keymap`](plugin-chrome.md#the-keyboard-map). Set a command's `menu` to
`pane.header` to contribute a pane-header action, including the header's overflow behavior.
Its optional `icon` picks the button's glyph from Kelpi's built-in set
([UI contributions](plugin-ui.md)).
Settings → Plugins lets users change, disable, and restore each plugin shortcut. Overrides
belong to the client and stable daemon identity, survive reload, and update mounted views.
Unmodified typing and Shift-only shortcuts are rejected; bundled shortcuts retain priority.
Plugin shortcuts use the same early keyboard capture boundary as native commands so a focused
terminal cannot swallow them. Modal overlays and remote-workspace focus suspend the primary
daemon's plugin keybindings. `onContext(listener)` reports the view's initial environment
after `ready`, then context/state/theme/visibility changes; its return function unsubscribes.

## Hiding bands and Zen Mode

The root of the desktop window is the pane grid with five bands around it: the toolbar
(`topbar`), the Workspaces and Inspector sidebars, the bottom panel (`panel.bottom`) and the
status bar (`statusbar`). Any of the five can be hidden. The grid (`workspace`) never can, and
neither can a presented surface or a container slot.

- **View ▸ Toggle Toolbar, Toggle Status Bar, Toggle Bottom Panel** hide or show one band. The
  keybinding actions `toggle_toolbar`, `toggle_status_bar` and `toggle_bottom_panel` ship
  unbound. The sidebars keep their own toggles (⌘⇧S, ⌘I).
- **Zen Mode** (⌃⌘Return on macOS, View ▸ Toggle Zen Mode, the palette) hides all five and gives
  the grid the window. It records which bands were showing and restores exactly those when it ends, so a
  sidebar shown for a moment inside Zen Mode does not change what comes back.
- **Reset Window Arrangement** (View menu, palette, and Settings → Plugins → Workbench views
  beside **Restore bundled views**) shows the toolbar, status bar, bottom panel and Workspaces
  sidebar, closes the Inspector (the launch state), and ends Zen Mode.

Hiding is a layout flag, not a selection: a hidden band keeps the view selected for it, and
showing the band brings the same view back. A plugin view in a hidden band stays loaded and is
told `visible=false`, as a hidden container tab is, so showing it again costs no reload. Selecting
a view never shows a hidden band; the Workbench views row says "(hidden)" instead, and a status
line there names what is hidden.

While the toolbar is hidden the host draws an 8 px strip across the top of the window. It is
outside every slot, so no plugin can replace or hide it, and in the desktop app it is what the
window is dragged by. Its centred handle grows into a labelled button on hover or keyboard focus
("Exit Zen Mode" with its chord, or "Show Toolbar") and restores on a click. On macOS the window's
traffic lights are hidden for as long as the toolbar is, because they would otherwise sit over the
first pane's header. They come back while the connection to the daemon is down, because the page
cannot report its toolbar then (the handle still works), and hide again when it reconnects.
Entering Zen Mode raises one native toast naming the way out.

The arrangement is the user's. Plugins cannot set it and cannot declare a band hidden by default,
but a view can run the same chrome commands the View menu does (`kelpi.zenMode.toggle`,
`kelpi.toolbar.toggle`, `kelpi.statusbar.toggle`, `kelpi.panel.bottom.toggle`,
`kelpi.window.resetArrangement`), so a replacement toolbar can offer a Zen Mode button; see the
[chrome guide](plugin-chrome.md#shared-commands). Disabling, removing or failing a plugin changes
nothing in the arrangement: a hidden band stays hidden and falls back to the bundled bar, and a
declared height leaves with the view.

The arrangement is saved per client and daemon beside the view selections, and it is per window:
a change in one window does not reach the others, and the last one saved is what the next window
and the next launch open with. Sidebar and Inspector visibility are part of it, so an Inspector
left open reopens. Phone windows keep their own shell and ignore it.

[Layout Lab](../examples/plugins/layout-lab) declares all three band heights and renders the
arrangement commands from the chrome snapshot.

## Custom containers and named slots

`contributes.containers` registers host-rendered view compositions. A container has `id`,
`title`, `placements`, `layout` (`row`, `column`, or `tabs`), and `slots`. Each slot declares
a namespaced `id`, `title`, optional `defaultView`, and optional `weight` (0.1–100). A view
or another container participates by listing that slot ID in its `placements`.
A sidebar with two stacked slots has a draggable divider. Arrow keys also adjust the split when the divider is focused, and Kelpi saves the split for that layout. Double-click the divider to restore the default.

```json
{
  "id": "example.my-plugin.tools",
  "title": "Workspace with tools",
  "placements": ["workspace"],
  "layout": "row",
  "slots": [
    { "id": "example.my-plugin.main", "title": "Workspace", "defaultView": "kelpi.workspace", "weight": 3 },
    { "id": "example.my-plugin.details", "title": "Details", "defaultView": "example.my-plugin.dashboard" }
  ]
}
```

This is a container entry; its accompanying dashboard view must include
`example.my-plugin.details` in `placements`. Select the container in Workbench views.
The slot selectors let users replace, clear, and restore individual child views. Slot choices
and active tabs persist per client/daemon; instances of the same container share those
preferences. Hidden tabs retain their documents while receiving `visible=false`; their
iframes cannot claim host shortcuts or focus. A hidden native grid pauses measurement and
focus handling while retaining its pane instances and terminal streams.

Views can call `ui.getWorkbench()` to discover slots/views/active tabs,
`ui.selectView(slotID, viewID)` to choose a compatible view (empty string clears a custom slot),
and `ui.activateTab(containerID, slotID)` to show a tab. Invalid slots, incompatible views, and
cycles reject without modifying the layout. These are client-local operations and require
the view's owning daemon to match the workbench runtime; remote/headless callers cannot
silently change another daemon's primary layout.

Bundled renderers and external views share a renderer registry. Native adapters stay scoped
to their owning host: a workspace container can wrap `kelpi.workspace`, and a sidebar
container can wrap that sidebar's native view. Each native host renders once. Referencing
an unavailable adapter shows a recoverable placeholder. Containers are workbench views;
individual plugin panes retain their separate descriptor, saved state, and frame ownership.

Container/slot IDs must be unique in the plugin namespace. Foreign slot/default references
require a declared dependency. Cyclic defaults and incompatible local defaults are rejected
at installation; cyclic saved choices are also rejected. Limits are 32 slots per container,
16 nested containers, and 128 mounted views per root host. Disabling or removing a container
plugin restores the bundled root while retaining the user's preferred layout.

The [Workbench Lab example](../examples/plugins/workbench-lab) wraps the native grid in a
row layout with nested dashboard/notes tabs. Install Agent Board first, then Workbench Lab,
and choose **Workspace with tools** for the workspace placement in Settings.

## Dependencies

Declare prerequisites in top-level `dependencies`:

```json
[{ "pluginID": "example.agent-board", "version": "^1.0.0", "optional": false }]
```

Version requirements accept exact semver, `^version`, `~version`, or `*`; other range syntax
is rejected. Prereleases require an explicit matching prerelease requirement. Dependencies
activate before their consumers. New installations or updates with missing, disabled, failed,
incompatible, or cyclic required dependencies are refused before selection changes.
If an installed dependency later becomes unavailable, its consumers report an actionable
plugin error and use bundled UI fallback. Installing or reenabling a dependency recovers
eligible startup consumers. Disabling/reloading a required
dependency stops its dependent backends and revokes their views first. Unavailable optional
dependencies are skipped. Dependency discovery does not download or trust new packages.

## Operation hooks

Declare `contributes.hooks` entries with `id`, `phase` (`before`/`after`), `commands` (exact
names or `*`), optional `priority` (-1000–1000, default 0), and optional `timeoutMs`
(25–5000, default 1000). Register every declared hook during backend activation:

```js
api.hooks.register('example.my-plugin.guard', operation => {
    return operation.payload.name === 'protected'
        ? { allow: false, reason: 'This workspace is protected.' }
        : { allow: true };
});
```

Hooks cover the shared CLI dispatcher and native UI command entry, including UI-only
commands and commands called from plugins. Each invocation identifies its command, immutable
JSON payload, daemon/client/workspace/pane context, source, and correlation ID. A command
crossing both adapters is intercepted once. Ordering is ascending priority, plugin ID, then
hook ID. Existing handlers validate current state after before hooks finish, outside reducers
and database transactions. Recursive invocations carry a bounded trace; a hook does not
reenter itself. Plugin administration and ping remain outside hooks for recovery, and so does
`probe-terminal-target`, the terminal link hover's read-only question (#303).

The workspace-tab verbs (`workspace-tab-*`, `pane-move-to-tab`, `pane-move-to-new-tab`;
socket-handlers.md §4.17) reach a hook in the shape their caller sent. From the CLI the payload
NAMES what it acts on (`{ tab: "3", workspace: "dev", pane_id }`, where `tab` is a number, id or
title and an absent one means the caller's tab), and the context may carry no `workspaceID`;
from the window and the SDK it carries exact ids (`{ workspace_id, tab_id }`). A policy hook that
needs the tab resolves a CLI payload itself, for example by calling `api.tabs.list()` and matching
the number or title as socket-handlers.md §4.17.1 describes.

A before hook must explicitly return allow or refuse; refusal reaches the caller without
performing the operation. Invalid decisions, errors, and timeouts fail the current operation
and fail that backend. Future operations bypass failed/disabled hooks. All before hooks share
a 5-second budget, so adding plugins cannot introduce an unbounded aggregate delay.

After hooks observe the command's first result without delaying or changing it. Legacy
fire-and-forget CLI operations report `completion: "dispatched"`; early acknowledgements and
streaming replies preserve their existing meaning. An after hook is not proof that detached
background work completed. After-hook failures are logged and share a separate 5-second
budget. State/event subscriptions remain available for subsequent domain changes.
Invocation envelopes are limited to 256 KiB; an oversized after observation is logged and
skipped without changing the original command result. Cancelling a view's pending before
hook stops that request without failing an otherwise healthy shared backend.

## Service providers

Declare a versioned service in `contributes.services` with `id`, `title`, positive integer
`version`, and explicit `methods`. Declare implementations in `contributes.providers` with
their own `id`/`title`, `service`, matching `version`, all required `methods`, and optional
`timeoutMs` (25–30000). A provider may implement an owned service, a dependency's service,
or a bundled service. Register its methods with `api.providers.register(id, methods)`.

The daemon exposes four version-1 bundled services:

| Service | Native reach |
| --- | --- |
| `kelpi.git` | Git primitives used by repository discovery/status, worktree commands, graft, and diff generation. Kelpi's command guards and state ownership remain in place. |
| `kelpi.content.render` | HTML generation for native Markdown and diff previews, including already-open previews when the provider changes. Source buffers, editing, watches, and save ownership remain with Kelpi. |
| `kelpi.process` | Managed `api.process.exec` and explicit service calls. This does not replace PTY spawning or arbitrary Node subprocesses. |
| `kelpi.files` | SDK `files.read/write` and explicit service calls, preserving the existing version-1 contract. Internal editor saves and unrelated file access retain their existing behavior. |

Every service supports explicit bundled delegation, for example
`api.services.call('kelpi.git', 1, 'getStatus', args, {provider: 'bundled'})`.
The SDK infers built-in method arguments/results and exports `BuiltinProviderMethods` for
typed implementations. The [native service guide](plugin-services.md) lists exact contracts,
provider examples, and lifecycle boundaries. Built-in adapters validate inputs and provider
results; ordinary high-level SDK helpers retain their command and reply semantics.

Settings → Plugins → Service providers and `kelpi plugin service-select` choose providers
explicitly. Selections are daemon-scoped, persisted, and retained when a provider disappears.
A failed or disabled selection falls back to the bundled implementation where one exists.
Custom services require an explicit provider choice; installation order never picks one.
The failing call returns its error, avoiding an automatic retry of a possibly completed write.
Later calls use the fallback. Explicit requests for an unavailable provider fail.
Native content previews additionally recover from renderer errors or oversized documents by
rendering the complete document with the bundled renderer, retaining the user's selection.

```sh
kelpi plugin services
kelpi plugin service-select kelpi.files example.workbench-lab.files
kelpi plugin service-call kelpi.files read --args '{"path":"/path/to/file.txt"}'
kelpi plugin service-select kelpi.files default
```

The SDK offers `services.list`, `services.call`, and `services.select`. Discovery reports
declared contracts, provider availability, and both preferred and active provider IDs.
Method/version mismatches and recursive provider calls fail with diagnostics. Hook/provider
registrations must match the manifest before activation completes and are revoked on stop.
`services.changed` carries the discovery array; `services.invalidated` carries service keys
such as `['kelpi.git@1']` when selection, reload, failure, or dependencies change the effective
implementation. Native previews, Inspector data, and Git footer data refresh on invalidation.

## Execution and recovery

All installed plugins are **fully trusted code with the daemon account's access**. This
includes UI-only plugins because their API exposes files, processes, and Kelpi commands.
The installation acknowledgement is an access decision, not a declaration of an OS sandbox.

Backends run in separate Node processes, outside the daemon reducer loop. Activation has a
10-second timeout; commands have a 30-second timeout; process execution has a 25-second
timeout and bounded output. There are at most 64 concurrent operations per plugin and 64
pending command invocations per backend. Excessive IPC fails that backend. Errors and a
bounded log are visible in Settings and `kelpi plugin logs <id>`. Disable stops the process,
rejects pending calls, releases views/subscriptions, and kills a backend that will not exit
within one second. Arbitrary subprocesses a trusted backend creates itself remain its own
cleanup responsibility; these limits do not impose an OS CPU/memory sandbox.

Views run in opaque-origin `sandbox="allow-scripts"` frames with a CSP and a private
MessageChannel. They receive neither the owner token nor access to the host DOM. Their
assets are limited to the installed revision's `ui/` directory and a revocable view lease;
the service worker never caches these URLs. Host initialization and uncaught view errors
show a recoverable placeholder. Unmount/disconnect/reload revokes the lease and cancels
direct command/process requests and terminal/browser subscriptions owned by that view.

The supported boundary is registered views/containers, commands, events, operation hooks,
and versioned services. Private functions and arbitrary native OS controls are not plugin
APIs. Further internal replacements require explicit adapters with their own lifecycle and
result contracts. Terminal and browser renderers have explicit SDK attachments; transport,
process/page ownership, authentication and editor save ownership remain native.
Local package updates, retained revision recovery, and SDK npm artifacts are supported.
An untrusted runtime, marketplace, signatures, automatic remote distribution, and an SDK
registry release workflow remain future work in the [roadmap](plugin-roadmap.md).

## Database and protocol upgrade

The daemon defaults to `kelpi-v2.db` in its existing data directory. When upgrading a
generation-1 installation, on first use it
copies a sibling `kelpi.db` into the new generation using SQLite `VACUUM INTO`, then applies
the plugin-pane migration. The snapshot includes committed WAL data; the old database is
unchanged and usable by the old binary. Subsequent boots never overwrite an existing new
generation. Stop the older daemon before switching to the new version: continued edits to
the old database after the copy are independent and are not merged back.

Plugin installations, identity, storage, and settings live in `<db-path>.plugins/`.
The pane descriptor and parking flag live in the main database. Protocol generation 2 uses
`daemon-v2` run files and refuses generation 1 WebSocket clients. WebSocket generation 3
(nested workspaces) keeps the `daemon-v2` run files and refuses generation 2 WebSocket
clients (see the [wire contract](wire-protocol.md#plugin-envelope-and-protocol-generation)).
Upgrade the UI, shell, daemon, and CLI together; refresh installed browser clients.

An explicit `KELPID_DB_PATH` remains authoritative. If you use a custom path, choose a new
path or make a consistent backup before upgrading it; an older daemon must never open the
upgraded custom database. Rolling back the default installation returns to the old database
as it stood at the copy, not the changes subsequently made in generation 2.

## Validation

The [validation guide](plugin-validation.md) records the acceptance checks and their evidence.
For the authoring workflow, run from the repository root:

```sh
pnpm check
pnpm --filter @kelpi/plugin-sdk test:package
node scripts/scenario.mjs plugin-authoring --window hidden
node scripts/scenario.mjs plugin-authoring --window onscreen --no-build
```

The authoring scenario creates a plugin outside the repository and
checks deterministic packaging, live valid/invalid edits, failed activation recovery,
Settings rollback, saved-state compatibility and native session preservation.
Use `--no-build` only when the checkout and generated bundles are unchanged since the
preceding build. Hidden runs verify behavior; inspect an onscreen run for visual quality.

`pnpm check` covers protocol validation, real child activation/failure/recovery, restart and
parked-pane persistence, shared command cancellation, client binding, CLI streams, iframe
isolation, and the existing product tests. The SDK check packs and installs the public npm
artifact into a temporary external consumer. `node scripts/verify.mjs --full` additionally
runs build/package smokes, the UI audit, and all registered real-app scenarios; it is broader
than the targeted authoring checks above.

`node scripts/scenario.mjs plugin-extensions` installs Workbench Lab and its dependency into
an isolated daemon. It covers nested containers, programmatic slot selection, retained tabs,
typed SDK calls, before/after hooks through CLI and UI, provider selection/delegation/fallback,
editable shortcuts, and dependency failure/recovery. `sidebar-swap` checks Inspector on the
left, Workspaces on the right, filtering, resizing, and persisted placement.

`node scripts/scenario.mjs plugin-root-layout` installs Layout Lab and checks the declared band
heights, Zen Mode through the chord, the palette, the strip's handle, the View menu's native
accelerator and a plugin's chrome command, the recovery floor inside Zen Mode, the shell's PTY
growing into the freed space, hidden views staying loaded, persistence across a reload, a disabled
plugin leaving the arrangement alone, Reset Window Arrangement from Settings and the phone.

`node scripts/scenario.mjs plugin-workbench` installs Agent Board into an isolated daemon,
drives the real iframe, opens a terminal through its SDK, checks saved pane state, replaces
the sidebar, forwards Kelpi shortcuts from the iframe, and exercises reload, view errors,
retry, and disable/recovery. It removes its plugin and workspace afterward.

`node scripts/scenario.mjs plugin-remote` uses two isolated daemons to verify remote file,
process, and pane commands; a real daemon restart; stable identity and saved state; the
ordinary browser client; and remote plugin panes in the phone layout.
After packaging the app, `KELPI_PLUGIN_PACKAGED=1` runs that scenario's remote daemon and
backend children from the packaged application's payload.
