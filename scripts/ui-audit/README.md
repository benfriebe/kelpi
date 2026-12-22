# Driving Kelpi from a script or an agent

Three things live here, for three jobs:

| | what | when |
|---|---|---|
| `audit.mjs` | the regression battery: ~127 fixed steps of real gestures against a real window, with screenshots, run by `verify.mjs --full` and every promote | proving the app has not regressed |
| `lib/driver.mjs` | one import that boots or attaches to an instance and gives you the page, the shell's native surfaces and the helpers | testing the change you are making |
| `../scenario.mjs` + `../scenarios/*.mjs` | a runner and the scenarios written with the driver, one per behaviour, selected and run by `verify.mjs` in both tiers | the same, as a repeatable file |

The audit measures. A scenario checks one thing, is written by whoever changes that thing, and runs against the tree that carries the change. Issues #47, #53 and #55 were fixed with unit tests only, because the only way to exercise them for real was to add a step to a 29,000-line file; the scenarios beside this README are what those fixes should have shipped with.

## Running a scenario

```bash
node scripts/scenario.mjs                      # every scenario, in a fresh sandbox (builds first)
node scripts/scenario.mjs confirm-dialog-keys  # one, by name, --no-build to skip the build
node scripts/scenario.mjs --keep <name>        # leave the sandbox up to poke at afterwards
node scripts/scenario.mjs --window hidden      # without taking the screen (runs serialize; below)
```

Against a dev instance you already have up (`node scripts/dev-instance.mjs` prints both values):

```bash
node scripts/scenario.mjs --attach <debugPort> --harness <state>/harness.sock <name>
```

Results go to `docs/audit/scenarios/<stamp>/results.json` with screenshots beside it. Exit code 1 if any check failed.

A sandbox is private: its own run dir, control socket, database and ephemeral ports, torn down at the end. It never touches the daemon or app you are using. By default it opens a real window on your screen; `--window hidden` is the functional lane below, which does not.

## Writing one

A scenario is an ES module with a default export:

```js
export default async function ({ page, harness, cli, sandbox, shell, daemon, rec, d, sleep }) {
    const created = JSON.parse(await cli.ok(['pane', 'create', '--workspace', 'Default', '--json']));
    await d.settleDom(page, `document.querySelector('[data-testid="pane-header-${created.pane_id}"]')`);
    await d.openSidebarMenu(page, d.PAGE.workspaceRows, 'Default');
    await d.clickMenuItem(page, 'Rename');
    rec.check('a rename field appeared', await d.settleDom(page, `document.activeElement?.tagName === 'INPUT'`));
    await rec.shot(page, 'renaming');
}
```

- `page` is `lib/cdp.mjs`'s page: `eval(js)`, `waitFor(js)`, `click(selector)`, `clickAt(x, y)`, `rightClick`, `key(code, { modifiers: d.MOD.meta | d.MOD.shift })`, `type(text)`, `drag`, `box(selector)`, `screenshot(file)`.
- `harness` is the shell's native-surface channel (below).
- `cli` is the sandbox's `kelpi`: `run(args, { env })` gives `{ code, stdout, stderr }`; `ok(args)` requires exit 0 and returns stdout. Pass `env: { KELPI_PANE_ID }` to speak as a pane. An invocation the CLI cannot PARSE throws out of `run` as well as `ok`, because that is a bug in the caller and never a product outcome. All five shapes, read off the first line of stderr: `Unknown command:`, `Unknown <group> action:`, `Unknown option for <command>:`, and `rejectLeftoverArgs`'s `<command>: unknown option <flag>` and `<command>: unexpected argument '<x>'`, which is how every command other than `workspace delete` refuses a flag it does not know. #202 is what one costs when it resolves instead: `workspace delete --name <name>` (delete takes positional names; its sibling `create` takes `--name`) exited 1 into a result nobody read, and the workspace stayed active for the next 28 steps and blanked four of them.
- `shell` is the shell process this runner launched: `lines` (every stdout/stderr line so far), `text()`, `waitForLine(pattern, label, timeoutMs)`. It is `null` under `--attach`, where the runner did not start the shell and cannot read its pipe, so a scenario that needs it must check and say so. Use it only for behaviour whose sole external evidence is a log line: the web-pane placement trail (`web pane <id> view owner=main|holder bounds=… (reason)`) is the case it was added for, because a native view is composited by the window and never appears in the renderer's own frames.
- `daemon` is the sandbox's own daemon, restartable in place: `stop()`, `start()`, `restart()`, plus `pid`, `child`, `generation` (how many processes this sandbox has had), `exited`, `text()` (which spans restarts) and `lastStopMs` / `lastStartMs`. `null` under `--attach`, where the daemon belongs to whoever started the instance and stopping it would take their session down, so an arm that needs one checks for null and says so. See [the daemon handle](#the-daemon-handle-stopping-the-primary-daemon) below.
- `rec.check(label, ok, detail)` is the assertion; `rec.note`, `rec.shot(page, label)`.
- `d` is the driver module: `PAGE` (the testid anchors), `settle`, `settleDom`, `domPaneIDs`, `clickPaneHeader`, `focusPaneBody`, `runInTerminal`, `openSettingsRoot`, `openSettingsTab`, `clickMenuItem`, `openSubmenu`, `clickSubmenuItem`, `openSidebarMenu`, `contextMenuRows`, `clickDialogButton`, `findMenuItem`.

`openSidebarMenu` (shared with the audit, in `lib/aim.mjs`) scrolls its row into view, re-measures it immediately before pressing, refuses a point outside the sidebar's scroller, waits for the menu rather than sleeping past it and retries once. A row measured where it could no longer be clicked is what #204 was: in a full run the list outgrew the scroller, the press landed on the footer, and all the harness could say was `(no-menu)`. It now names the point, both rects and what `elementFromPoint` found there.

Rules that keep scenarios honest: wait on a condition (`settle`, `settleDom`, `page.waitFor`), not on a sleep, except where the wait IS the assertion (a negative check needs a dwell). Prefer `data-testid` anchors; add one to the client rather than matching on text or CSS. A scenario that fails should say what it saw: pass the detail to `rec.check`.

Every instance returned by `d.boot()` carries `rendererErrors`. Boot sets
`KELPI_HARNESS_DEFER_LOAD=1` alongside the private harness socket: the shell loads an inert
`about:blank` document, giving CDP a running renderer while holding the first client document.
The driver waits for that blank target and subscribes to `Runtime.exceptionThrown` and
`console.error` before enabling Runtime, then releases the first app navigation through
`harness.loadClient()` only after Runtime acknowledges. A refused or timed-out watcher setup
rejects boot and tears down the private instance; it cannot substitute for app readiness.
A failed first mount therefore reaches the first scenario's named renderer check even when no
app root appears. `beforeLoad(page)` is an optional boot hook for CDP setup after the watcher is
armed and before navigation; `renderer-errors-at-boot` uses it to inject a failing first document.
Failed boots close their partial private instances.

The runner calls `instance.rendererErrors.finish(rec)` after each scenario, consuming that
instance's accumulated lines once. Dedicated placement instances get their own watcher from
boot. The shared lane continues watching while a dedicated instance runs; its idle-period errors
remain attributed to the next shared-lane scenario, preserving the existing attribution rule. `d.attach()` starts watching as soon as it connects, but cannot recover errors that
predate attachment. Callers that boot additional instances can drain those watchers into their own
recorders. The standalone audit has its own startup and console collector; it does not call
`driver.boot()` and does not opt into the deferred-load gate.


### The daemon handle: stopping the primary daemon

A window that has lost its daemon is a state a great deal of the client is written for, and nothing in the DOM can put it there: the plugin views draw "Connecting to daemon…", the presenter slots fall back to their bundled children, the reconnect backs off from 500 ms to 15 s, and every promise a plugin was awaiting is settled by the scope that is being disposed. `daemon` is how a scenario reaches it (#199):

```js
const before = daemon.pid;
await daemon.restart();                       // stop, start, wait for /healthz
await d.settleDom(page, `document.querySelector('[data-testid="kelpi-app"]')?.getAttribute('data-connection') === 'connected'`, { ceilingMs: 30_000 });
rec.check('the daemon really was replaced', daemon.pid !== before && daemon.generation === 2);
```

The restart is IN PLACE: `makeSandbox` fixes the run dir, the socket, the ports and the database, and the token is minted once and re-read on every later start, so the daemon that comes back is the same identity at the same address and the client's saved token is still good. What the window does in between is therefore the behaviour under test rather than an artefact of a new address.

Four things to know before writing a check against it:

- **`/healthz` is not "the client reconnected".** `start()` waits for the daemon's HTTP listener and stops there. The window's own `data-connection` on `[data-testid="kelpi-app"]` is the authority, and it is worth OBSERVING rather than polling for: a `MutationObserver` installed before the restart catches the disconnected state whatever the backoff does, where a poll can miss a fast reconnect and report that the window never noticed.
- **Every PTY dies with the old process, in the WHOLE instance.** A restart is a real daemon death, not a handover, so a pane's shell is a new process with an empty scrollback afterwards. `scenario.mjs` runs every scenario of a run in one instance, so that is every pane the earlier scenarios made, not only the restarting scenario's, and a generation that ends in SIGKILL (below) also loses `persistence.close()` and the run files. So put a restart arm LATE in a scenario, leave the instance able to boot a fresh pane afterwards, and never let a later step lean on a pane created before the restart. A check that reads pane text across a restart has to say which side of it each reading came from.
- **A plugin view's iframe is destroyed and rebuilt.** `PluginView`'s main effect depends on the connection status, so its cleanup disposes the view's UI scope and the document is cleared; nothing a scenario left inside that frame survives. Instrument the HOST page, not the frame, for anything that has to be read after the restart.
- **`--attach` has no handle.** It is `null` there, and for a stronger reason than `shell` is: that instance belongs to whoever started it.

Print `lastStopMs` and `lastStartMs` beside a restart rather than only its total. A stop at or above 8000 ms is `startDaemon`'s SIGTERM window elapsing and the SIGKILL behind it, which was **issue #212**, now FIXED: a reading at the cap is a regression to report, not a known bug. What it used to be: `ws/server.ts` ▸ `stop()` closed the WebSockets it tracks and then awaited `server.close()`, whose callback waits for every connection to drain, so the renderer's leftover keep-alive HTTP sockets (the client document, and the `/plugin-assets/...` fetches that build each plugin view's srcDoc) held the listener open; `boot/compose.ts` sat in `ws.stop()` until the SIGKILL, which lands after `persistence.flush()` and `pty.killAll()` and so skipped `persistence.close()`, `clearRunFiles(paths)` and the final `kelpid stopped` line. Measured before the fix, on 2026-09-13: `plugin-interaction-presenters`, which rebuilds plugin views shortly before its restart, hit it in nine runs of fourteen (stops of 8002 to 8005 ms against 12 to 14 ms in the other five) with the arm green each time, while all nine `plugin-settings-presenter` runs and five standalone probes never did. `closeAsync` now sweeps the idle connections the moment the listener closes and destroys whatever is left 250 ms later, so it always resolves; measured after, on 2026-09-14: five runs of `node scripts/scenario.mjs plugin-interaction-presenters plugin-settings-presenter --window hidden` on the #212 fix, ten restarts in all, stops of 9 to 20 ms, no run anywhere near the cap, and every replaced daemon logging `kelpid stopped`.

`stop()` alone leaves the sandbox daemonless for as long as the scenario wants (the state the fallbacks are written for); `start()` brings it back; `restart()` is the pair. The instance's own `stop()` stops whichever process is current, so a run that restarted the daemon still tears its sandbox down. `scripts/scenarios/plugin-interaction-presenters.mjs` and `plugin-settings-presenter.mjs` each end with an arm that uses it.

## The native surfaces: the shell's harness channel

CDP reaches the client, which is a web page. The application menu, native accelerators, native dialogs and the dock are Electron main-process surfaces, and a scenario reaches them through a Unix socket the shell opens only when `KELPI_HARNESS_SOCKET` names a path (`packages/shell/src/harness.ts`; a user's shell never carries it and is byte-identical without it). `driver.boot` sets it; `dev-instance.mjs` sets it and prints the path.

| op | does |
|---|---|
| `harness.menu()` | the application menu as a tree: `{ id, label, accelerator, enabled, visible, type, role, checked, submenu }` |
| `harness.menuClick({ id })` or `({ path: ['View', 'Toggle Sidebar'] })` | fires that item's click handler as Electron would |
| `harness.contextMenu()`, `contextMenuClick({ path: ['Copy Link'] })` | the last native right-click menu, as the same tree (`{ items: null }` once a row was chosen, or before there was one), and a click on one of its rows, which takes it down. The shell holds the menu INSTEAD of showing it (`packages/shell/src/menu-present.ts`): a real popup opens at the machine's own pointer and is modal there. `dev-instance.mjs` sets `KELPI_HARNESS_SHOW_MENUS=1`, which shows it as well. `role` rows (Speech, Services) are refused, as for `menuClick` |
| `harness.press('Cmd+Alt+S')` | lands a native accelerator: clicks the first enabled item bound to it (Electron spellings normalised) |
| `harness.counters()` | `{ dockBounces, lastBounce, dialogs, lastDialog: { title, message, buttons, response }, notifications, lastNotification, recentNotifications, externalOpens, lastExternalUrl }` |
| `harness.armDialog({ response: 1 })` | the next native `dialog.showMessageBox` resolves with that instead of showing; one-shot |
| `harness.notificationClick({ index, action })` | fires that notification's click handler, or the named action button's ("Open" / "Dismiss"), exactly as the OS would |
| `harness.notificationClose({ index })` | fires its close handler, as a swiped-away banner does |
| `harness.window()`, `focus()`, `blur()` | the main window's focus, bounds, `visible` and `minimized`; the dock only bounces while it is unfocused. `minimized` is there so a scenario can OBSERVE what a chord did without calling `minimize()` and being the thing that did it (#95) |
| `harness.hide()`, `minimize()`, `restore()` | what ⌘H and ⌘M do to the window, and the two events that undo them; each answers `{ visible, minimized }` read back after the call. Real `BrowserWindow` calls, because the behaviour they exist for is the shell parking every web pane's view on `hide`/`minimize` and restoring it on `show`/`restore` (issue #75), which a synthesised event would not reproduce. They cannot be reached through `menuClick`/`press`: those are `role` rows, which `menu-click` refuses |
| `harness.crash(paneID)` | kills the renderer behind that web pane's active tab (`webContents.forcefullyCrashRenderer`), as macOS does under memory pressure. Answers `{ paneID, tabID, crashed: true }`, or refuses with `no live view for pane <id>` when the pane has no view and `this shell has no web pane host` when there is no web host at all |
| `harness.clipboardRead()`, `clipboardWrite(text)` | the system clipboard, through the MAIN process. Both answer `{ text }`, and the write's `text` is the pasteboard READ BACK afterwards, so a seed is proven in one round trip. Use these and never `navigator.clipboard` in the page: the page's version throws `NotAllowedError: Document is not focused` the moment the window is not focused, which is a state most of this battery puts it in on purpose (issue #109) |

Newline-delimited JSON on the socket, `{ id, op, ... }` in, `{ id, ok, result | error }` out, if you want to speak it without the driver.

### Crashing a pane on purpose

`crash` exists because issue #76's recovery is three processes wide (a renderer dies in the shell, the shell disposes and re-places the view, the daemon re-announces the pane, the client draws a card if it does not) and only the last of those is reachable from a renderer. CDP's `Page.crash` is not an alternative: it needs a debugger attached to the PANE's own target, and `--remote-debugging-port` exposes the shell window's page, not the `WebContentsView` inside it.

It kills a real process, so it is the one op that changes the instance under the test rather than reading it. Keep it to a sandbox (which is all `KELPI_HARNESS_SOCKET` ever reaches), and remember the daemon rebuilds the pane automatically for the FIRST death in 30 s: to see the "This page stopped responding" card, wait for the rebuild and crash it again (web-pane.md §5.2). `scripts/ui-audit/web-view-rebuild.mjs` and `scripts/scenarios/web-pane-crashed-card.mjs` both do exactly that.

### External opens

`externalOpens` / `lastExternalUrl` are every `shell.openExternal` the shell asked for this run and the last URL it named, whole (#83). They exist because "the browser opened, at this address" is otherwise invisible to a driver: the URL goes to the OS and nothing about it comes back through CDP, the DOM or the CLI, which is what left the ⌘-click path (terminal-surface.md §7.6) with no live coverage of the thing it is for.

**Under the channel the real open does NOT happen.** The wrapper records and swallows, exactly the way an armed `dialog.showMessageBox` is answered without being shown, and the caller's promise resolves as it always did. This is not a nicety: a battery that popped a browser window onto the machine every time a step ⌘-clicked a link would be unrunnable, and several sandboxes at once would fight over the foreground. A user's shell has no wrapper and opens links for real (`packages/shell/src/harness.ts` ▸ `wrapExternalOpen`). See `../scenarios/cmd-click-codex-links.mjs`.

### Notifications

`new Notification(...)` is a class import, so there is no property to replace the way `app.dock.bounce` and `dialog.showMessageBox` are replaced. Every notification the shell posts therefore goes through one seam instead (`packages/shell/src/notify-present.ts`; `notify.ts` has the request shape and `harness-protocol.ts` the recording rules), and the channel swaps the presenter behind it. A user's shell is unchanged: the seam builds the same options object each call site built, passes on only the keys it was given, and registers only the listeners the caller supplied, `notify-present.test.ts` pins that.

A notification is recorded when it is SHOWN, not when it is built, and each record is:

```
{ seq, title, body, actions: string[], paneID: string|null, silent, key: string|null, displayed, closed }
```

`seq` is its ordinal in the run; `key` is agent-lifecycle.md §7.5's identifier (`kelpi-<paneID>`), which is what makes replace-on-repost assertable, a pane never has two records with the same `key` and `closed: false`. `counters().notifications` is the exact count for the whole run and `recentNotifications` is the last 20, oldest first. The `index` both ops take is a position in THAT list (negatives count from the end), and omitting it means the most recent one.

Both ops call the call site's own handler, so what a scenario exercises is the shipped path: `notificationClick()` runs §7.5's default click (activate, switch to that workspace, focus that pane) and `notificationClick({ action: 'Open' })` runs the button that §AGNT-073 registers alongside it. See `../scenarios/notification-shown-and-opened.mjs`.

Under the channel the shell still posts for real, which is harmless. `KELPI_HARNESS_QUIET_NOTIFICATIONS=1` (forwarded to the sandbox by `lib/stack.mjs`, like the throttle flag) records without posting, for a machine running several sandboxes at once or one whose Notification Centre a human is also reading; it changes nothing else, and `displayed` on the record says which way a run went.

## The functional lane: no screen, several at once

`--window hidden | offscreen | onscreen` places the scenario's window somewhere other than in front of you. Unset, nothing changes: the shell builds the window it has always built, and a run today is byte-identical to a run before the lane existed. The shell-side gate is two variables, `KELPI_HARNESS_SOCKET` (already set for every sandbox) **and** `KELPI_HARNESS_WINDOW`, read by `packages/shell/src/audit-window.ts`, which is where the audit's placement mechanics already lived; the audit's own `KELPI_AUDIT` gate is untouched and neither lane can open the other. A user's shell, a packaged build and every existing probe get the shipped window, pinned by `audit-window.test.ts`.

```bash
node scripts/scenario.mjs --no-build --window hidden                  # every scenario, no screen
node scripts/scenario.mjs --no-build --window hidden a & \
node scripts/scenario.mjs --no-build --window hidden b ; wait         # queued, own sandbox each
```

Each run gets its own run dir, socket, database and ephemeral ports. **The desktop and clipboard are still shared.** The earlier four-run measurement (4 × 23 checks green) did not establish clipboard isolation. Scenario runners (including `--attach`), audit runs and the five shell smokes now acquire one machine-wide desktop test slot before starting their work (#207), across worktrees and window placements. A waiting run prints its wait every 30 seconds and fails after 30 minutes without starting a desktop test. `verify.mjs` invokes these guarded runners; it does not hold a second slot. Audit shard children acquire individually, and their parent never owns the slot.

`lib/desktop-slot.mjs` reserves loopback TCP port **19735** for the runner lifetime, through teardown and `--keep`. Binding is atomic; process exit releases the reservation in the kernel. `lib/desktop-lifecycle.mjs` installs SIGINT/SIGTERM handling before private resources start, registers partial boots and each shared/dedicated/restarted process, and holds the slot until their teardown settles. Repeated signals do not bypass cleanup; a failed cleanup retains the slot with an explicit diagnostic. New process creation is refused once teardown begins. `--keep` remains protected until cancellation finishes cleanup. There is no inherited bypass or stale lock file to delete. An unrelated listener on that port also blocks tests and yields the same explicit timeout; the harness never stops it. This cooperative guard cannot isolate the pasteboard from a person, an older checkout, a standalone driver probe or another unguarded tool. SIGKILL and runtime crashes cannot run this cleanup and may leave orphan descendants after the kernel releases the slot; there is no PID-based recovery of a dead runner. Coordinate those uses separately. Non-desktop unit tests and typechecks do not acquire it.

**Issue #207 remains an unconfirmed intermittent failure.** Serialization removes an allowed source of interference; it does not prove what caused the historical missing paste or lone `/`. PR #228's clipboard-at-press, caret, toast and full-capture diagnostics remain in `terminal-copy-paste-chords`. The image-paste path is specified product behavior and is unchanged. A green run under the guard is not a reproduction or a root-cause finding.

The results directory is stamped to the millisecond and disambiguated by pid, so queued runs never write over each other.

**Safe for**: everything a scenario asserts, which is DOM state, CDP input, the CLI, the harness channel's menu / accelerators / dialogs / dock counters / notification records, and the app's own activity signalling. **Not safe for**: anything that measures pixels. Under `hidden` a screenshot comes back blank white (`Page.captureScreenshot` composites the window's alpha), under `offscreen` it comes back at half resolution with sub-pixel geometry quantised differently. `rec.shot` writes that caveat into the note it records, and `results.json` carries the placement, so a picture is never silently worth less than it looks. Pixel checks belong in the audit.

### A scenario can declare the placement it needs (`windowPlacement`)

Two of the lane's properties fight each other. `hidden` is the same window at zero opacity, which is what gives the machine's owner their screen back — and AppKit counts a zero-opacity frame as visible **only while nothing is in front of it**. Put the owner's own window over the lane's rectangle and the frame is occluded. Nothing in the DOM notices; two things do:

- a scenario that drives a real native page. Chromium treats the window's `WebContentsView`s as hidden, throttles them and **drops the CDP input dispatched to them**. `plugin-browser-features`, measured on 2026-09-13 on one tree minutes apart: `hidden` 37/44 and an abort in 86 s, with `clicks: 0` and `cookies: ""` in the fixture page's own state; `offscreen` 65/66 in 20 s. That is almost certainly the unexplained cause in issue #206, "a click that never reached the page", where a concurrent visible audit window is recorded as a possible factor.
- a scenario whose precondition is the app going inactive. `dock-bounce-stop-only` behind `confirm-dialog-keys`: `hidden` 5/7 (the page still reads `visible` 8 s after `harness.hide()`), `offscreen` 7/7 in 1.8 s, run for run. Issue #109 filed the same scenario as "a scenario whose occlusion precondition the environment could not meet" and it cost a promote.

So a scenario may declare the weakest placement it can be trusted at:

```js
export const windowPlacement = 'offscreen';
```

`scripts/scenario.mjs` honours it by giving that scenario an instance of its own at the declared placement, because a placement is fixed when the shell builds its window and "raise it" can only mean a second instance. The rule is a **floor, never a ceiling** (`lib/placement.mjs`, unit-tested in `lib/placement.test.mjs`):

| the run | the declaration | what runs |
| --- | --- | --- |
| `--window hidden` | none | the lane's window |
| `--window hidden` | `offscreen` | its own `offscreen` instance |
| `--window onscreen` | `offscreen` | the lane's window (never lowered) |
| no `--window` | `offscreen` | the shipped window, untouched, with a warning |
| any | not a placement | the lane's window, with a warning |

The placement each scenario ran at is printed beside its name (`▶ name  [window offscreen, its own instance]`) and written into `results.json`. A scenario on its own instance cannot leak into the shared sandbox, so the runner records its post-condition as `leaked: null` rather than as an empty list. Declare it only from a measurement: the cost is a 20 s boot, and `offscreen` also halves the screenshots' resolution.

### An audit flow can declare the placement it needs

The full audit normally uses one visible `default` window because its screenshots are visual evidence. That window can still be covered, which makes Chromium drop CDP input sent to a native `WebContentsView`. A flow declares its floor in `lib/shards.mjs`; `web-batch-pickup`, `web-batch-internals`, and `web-console-frames` declare `offscreen` after #206's reproduced occlusion evidence.

When the audit is at `default` or `hidden`, the parent runs those declarations in one private offscreen process and runs each chain writer there as setup. Placement children run serially, each finishing cleanup before the next starts, because private instances still share the machine's screen and clipboard. The aggregate retains the normal process's canonical writer entry and omits successful setup duplicates; failed duplicates remain as attributed `web-pane-setup-shard-N` entries, including their assertions, errors and artifacts. A narrow `--only` run starts only groups containing requested steps and runs their chain writers in that same process; `--no-chain` explicitly disables that setup. An audit already requested at `offscreen` or `onscreen` is not split; those placements cannot be covered, and `onscreen` keeps its higher-fidelity screenshots. Before pickup clicks, both batch flows check the native page’s `document.visibilityState`; a hidden page produces one environmental step error naming occlusion and an actionable `--window onscreen` rerun, while retaining the existing post-click diagnostics for races.

### What was measured

One second of each, per placement, blurred as well as focused, because `dock-bounce-stop-only` blurs the window on purpose (`BrowserWindow.blur()` is `orderBack:` on macOS):

| placement | rAF focused | rAF blurred | timers/s blurred | `visibilityState` blurred | dpr | screenshot | the three scenarios |
|---|---|---|---|---|---|---|---|
| unset (shipped) | not measured | not measured | not measured | hidden (inferred: the bounce fires, so the daemon saw an inactive app) | 2 | 2560×1640 real | **3/3** |
| `hidden` | 121 | 0 | 6 | hidden | 2 | 2560×1640 **blank white** | **3/3** |
| `offscreen` | 76 | 76 | 220 | visible | **1** | 1280×820 real | 2/3 |
| `onscreen` | 121 | 121 | 208 | visible | 2 | 2560×1640 real | 2/3 |
| `hidden`, `KELPI_HARNESS_WINDOW_THROTTLE=0` | 121 | 121 | 220 | visible | 2 | blank | 2/3 |

The table is that measurement, and it was taken over the three scenarios that existed then. Its last column is now history: issue #109 replaced `dock-bounce-stop-only`'s wait-for-occlusion with a driven `harness.hide()`, and it passes 3/3 at every placement in the table (the `visibilityState blurred` column is unchanged, and still the reason the old shape could not work). `notification-shown-and-opened` (#67) came later: 20/20 at `hidden` and 20/20 at `offscreen`, which is the difference between it and `dock-bounce-stop-only`. Its preconditions are the daemon's suppression matrix (§7.1/§7.2 need `!isFocused || !isAppActive`, and it parks the agent's pane in a workspace that is not the active one), not the window's occlusion, so a placement nothing ever covers costs it nothing. It has not been run at `onscreen`, which takes the screen.

Two findings decided the design.

**The lane keeps Chromium's background throttling on**, which is the opposite of what the audit's lane does. Turning it off keeps the renderer at full speed while the window is buried, but Electron implements it by pinning the render widget out of the hidden state, so the page reports `visibilityState: 'visible'` for ever. The client reports exactly that to the daemon, the daemon's `isAppActive` is `presence().anyVisible`, and the stop-only dock bounce is gated on the app being *inactive* (agent-lifecycle §7.1). So a lane with throttling off tells the product that somebody is always watching, and `dock-bounce-stop-only` fails at *every* placement, `onscreen` included. A test lane that changes the thing under test is the mistake `audit-window.ts` rejects `hide()` and `minimize()` for; this is the same mistake in a quieter costume. `KELPI_HARNESS_WINDOW_THROTTLE=0` is there for a run that wants the audit's behaviour anyway, and so that "what does the flag buy?" stays a question you answer by running the scenarios twice.

**Throttling costs a scenario nothing**, which is why keeping it is free: a scenario waits from Node over CDP (`settle`, `settleDom`, `page.waitFor`), and `Runtime.evaluate` is answered by a throttled renderer as promptly as by a busy one. The audit needed the flag because its animation steps advance on double-rAF gates *inside* the page; nothing in a scenario does.

### No placement makes a blurred window look inactive (and what the scenario does instead)

A blurred window is not an inactive app. `BrowserWindow.blur()` is `orderBack:` on macOS, so the renderer only goes `hidden` when something is then in FRONT of the frame: never at `onscreen` or `offscreen`, where nothing ever covers it, and (measured on 2026-09-07, correcting the table above) not reliably at `hidden` either, because AppKit still counts a zero-opacity frame as visible. What used to decide it was whatever else happened to be on the machine's screen: `dock-bounce-stop-only` passed inside two daytime promotes on 2026-09-07 because the owner's own Kelpi window covered the harness frame, and failed 5/7 in every run that had nothing in front of it, on main included (issue #109).

So the scenario no longer waits for occlusion, it DRIVES the state: `harness.hide()` is `app.hide()` on macOS, exactly what ⌘H does, and it takes the window out of AppKit's visible set with nothing needing to cover it. It stays hidden across the notification and the stop (the whole window in which the daemon has to believe the app inactive) and calls `restore()` then `focus()` before it returns, so the sandbox is handed on as it was found. Measured after that change: 7/7 at `hidden`, `offscreen` and `onscreen`, with nothing covering the window in any of them.

The blur assertion stayed: window focus is the SHELL's half of the gate (`status.ts`) and hiding is not a substitute for it. What is still true of `onscreen` and `offscreen` is the fact underneath, so a scenario that wants an inactive app has to ask for one rather than assume the placement gave it one.

That is a property of those two placements, not a scenario bug and not a product bug, but it is worth noting that the daemon's "is anyone looking?" is the renderer's document visibility alone, so a window that is visible but not the frontmost app counts as active. `client/src/state/activation.ts` already distinguishes the two (`appActive && documentVisible`) for the client's own dwell timer; the daemon does not. Out of scope here, and left alone deliberately.

### Hiding the app is not enough while the screen is locked (#500)

`harness.hide()` takes the window out of AppKit's visible set, but the PAGE only hears about it from macOS: Electron's window delegate turns an occlusion-state notification into `WasOccluded()`, and macOS posts one only when the window's occlusion state changes. A lane window is shown with `showInactive()`, which marks the page shown whatever macOS thinks, so a window macOS never counted as visible starts out `visible` in the page and stays that way through the hide. That is the case whenever the screen is locked or the display asleep while the run boots. Measured on 2026-12-05 on one tree, one machine, one display arrangement and the same `offscreen` placement: `workspace-mute-silences-notifications` 22/22 at 16:43 with the screen awake, then 20/22 twice after the display slept at 16:48:42 (the page still `visible` 8 s after the hide, so no bounce); `dock-bounce-stop-only` 6/8 the same way. A plain AppKit window ordered front with `orderFrontRegardless` on the locked screen reported `occlusionState` 8192 (no visible bit) on both displays, before and after `NSApp.hide`, and received no occlusion notification at all. `harness.minimize()` does no better.

So a scenario that needs an inactive app calls `driver.mjs` ▸ `hideApp(page, harness, { note })` instead of `harness.hide()`, and `showApp(page, harness)` (in a `finally`) instead of `restore()` + `focus()`. `hideApp` makes the same ⌘H and waits the same 8 s for the page to hear it from the OS. Only if it does not, and only once the shell confirms the hide took (`harness.window().visible` true before and false after, AppKit's own `isVisible`), it tells the page what AppKit says: `document.visibilityState` reads `hidden` and the page hears a real `visibilitychange`, so the client's own listener reports it to the daemon. The record says which way the page learned it (`via: 'os'` or `'page-told'`, with the console lock state). Everything after the page is the product either way, and a hide that did not take is never papered over. `dock-bounce-stop-only` and `workspace-mute-silences-notifications` use it.

### No lane window is ever the key window (#109)

**The rule: a lane window (`hidden`, `offscreen`, `onscreen`) never becomes the key window on its own, and the machine's real keyboard never reaches it.** Every keystroke a lane delivers goes through CDP (`Input.dispatchKeyEvent` and friends), which the render widget answers directly and which needs no key status, so the window has nothing to gain from being key and one very expensive thing to lose by it.

What it used to lose. `hidden` paints the window at zero opacity and makes it click-through, and it was still shown with `show()`, which on macOS is `makeKeyAndOrderFront:` plus an app activation. Measured on the base tree at `--window hidden`, three questions answered from outside CDP:

| | before | after |
|---|---|---|
| frontmost app right after boot | `Electron` | the person's own app |
| `harness.focus()` with the person typing in TextEdit | took the key window: frontmost `Electron` | left it: frontmost `TextEdit` |
| a CGEvent keystroke posted the way a physical one arrives, while CDP typed `echo caret-ok` | `sh-3.2$ echstructoure caret-ok` → `sh: echstructoure: command not found` | `sh-3.2$ echo caret-ok` → `caret-ok` |

That is the machine's owner typing into an invisible test terminal while their own keystrokes vanish from wherever they thought they were typing, and it is the shape PR #113 recorded and could not attribute (`sh-3.2$ ortecho caret-ok`, `stctureecho caret-ok`), and the shape the phone program recorded as "`terminal-ls` can mangle its own typed fixture on a first run" (`cd <path>` arriving as ` to bcd <path>`).

Every lane placement is `focusable: false` now, and so is the audit's own `default` window (the full run `verify.mjs --full` starts; same bounds and pixels, it just never becomes key) (`packages/shell/src/audit-window.ts` ▸ `auditWindowFocusable`), which on macOS makes the frame refuse key status, so AppKit has nowhere to route a key event even when the app is frontmost and `show()`, `focus()` and `Page.bringToFront` all stop being able to steal it. The window is shown with `showInactive()`. The shell's log line carries `focusable=` so the policy is checkable from outside the process.

What key status was buying is the page's own belief that it is focused, which the client genuinely reads (`TerminalPane.tsx` seeds `windowFocused` from `document.hasFocus()`, `chrome/attention.ts` gates on it) and which CDP key routing needs. The lane pays that back through `Emulation.setFocusEmulationEnabled` instead of through the OS, so **in the lane `harness.focus()` means "make the page believe it is focused" and `harness.blur()` the reverse**, rather than "make the OS window key". `driver.mjs` ▸ `boot` turns emulation on at boot and wraps the two ops; `audit.mjs` does the same for every audit run. The page-level half in the main process is `focusOnWebView()`, not `webContents.focus()`: on macOS the latter activates the app even for a keyless window (`window-present.ts` ▸ `focusWindowContents`). Its reverse is `blurWebView()`, which `harness.blur()` adds in the lane: `BrowserWindow.blur()` is a no-op on a window that was never key, and emulation turned off cannot clear the real page focus `focusOnWebView()` set, so without it the page never heard a `blur` (`window-present.ts` ▸ `blurWindowContents`). Focus emulation does not touch `document.visibilityState`, so `harness.hide()` still drives the app inactive exactly as the section above describes.

`harness.window().focused` is `false` for the whole of a lane run and says so honestly. No scenario asserts `focused === true`; the two that read the field (`dock-bounce-stop-only`, `notification-shown-and-opened`) assert `focused === false`, which is the state a keyless window is already in.

The same goes for the window's activation report (§AGNT-056 `shell-activation`, which #340's activation click reads): a keyless lane window reports itself **active** on every status socket connect (`audit-window.ts` ▸ `auditWindowReportsActive`). Reported by its real focus it said `inactive`, and whether the page heard that was a race. At boot the shell connects before the page exists, so the report was lost and the page kept its default of active. After `daemon.restart()` the shell and the page reconnect on the same backoff, and when the page won, the next press in the host page was consumed as the click that brought the window forward (#348, #373). Only the report changes: the dock-bounce gate still reads the real focus, so `harness.window().focused` and the two scenarios above are unaffected. The shell logs `activation report: active` after each `status ws connected`, which is what `plugin-pane-chrome` and `plugin-settings-presenter` assert after their restart.

A scenario run with no `--window` is the shipped window, and that one reports its REAL activation, so the same consumed press can happen at any moment of a run, not only after a restart: the machine's owner moves to another app, the shell reports `inactive`, and the next press into the host page is taken as the click that brings the window forward. CDP still reports the press as delivered, and the pointer move before it does reach the page. Measured on 2026-12-01: `plugin-terminal-features` lost its take-size-control press this way in most runs on a machine in use, on `main` as on the branch under test, and activating Finder just before the press reproduced it every time. So every press a scenario makes into the host page goes through `driver.mjs` ▸ `bringWindowForward` first: `scenario.mjs` hands each scenario its page wrapped by `pressesInFront`, which routes a left click (`click`, `clickAt`, `mouse`'s `mousePressed`, `drag`) and the start of a touch (`tap`, `longPress`, `swipe`, `touch`) through it, the driver's helpers and a scenario's cleanup included. It does nothing in a lane (the page is handed over unwrapped) or when the window is focused, and otherwise brings the window forward and waits for the page to hear `active`, with a note in the record. A scenario does not call it itself; `page.click(selector, { what })` names the control in that note.

Every user launch keeps `focusable: true` (and reports its real focus) and is unchanged: a visible window that could not be typed into would be a worse lie than the one this fixes. Measured: `fresh-boot,terminal-ls,terminal-cursor-focus` at the default placement is assertion-identical either side of the change, `terminal-cursor-focus`'s window-blur half included.

## The rule

**A change to a UI surface ships with a scenario (or an audit step) that exercises it against the real app, and `verify.mjs` runs it.** Unit tests pin the reducer; they do not press the key. The rule was social until it was not: #47, #53 and #55 were each fixed with unit tests alone, the promote's "full audit passed" never pressed what they changed, and all three shipped broken.

A UI surface is everything under `packages/client/src/` and `packages/shell/src/` (the client's rendered surfaces, and the main process that owns the menu, the accelerators, the native dialogs, the dock and the window). Documentation and this harness are never UI. A `SURFACES` entry in `verify.mjs` can add `ui: true` to claim a path outside those two trees. The decision is one pure module, `lib/verify-plan.mjs`, unit-tested under the root vitest's `harness` project.

**What verify does now.** On a diff that touches a UI surface it refuses, naming the files, unless one of these is true:

- a scenario **`covers`** the file (below), in which case verify RUNS that scenario;
- the diff writes or edits a scenario under `scripts/scenarios/` (untracked ones count: `git diff` cannot see a new file, so verify asks git for those separately), in which case verify runs it;
- the diff edits `audit.mjs`, i.e. it added an audit step;
- you opted out, out loud (below).

Both tiers run scenarios at `--no-build --window hidden`, so a battery never takes the screen for them and never races another run:

| tier | what runs |
|---|---|
| `verify.mjs` (impact-scoped) | the scenario files the diff touched, plus every scenario whose `covers` intersects the diff. Before the scoped audit, because a scenario is seconds and the audit is minutes. |
| `verify.mjs --full` | every scenario, after the shell tests and before the audit. `self-upgrade.mjs` runs `--full`, so this is on the path of every promote. |

Bundles are built once by verify (content-hashed, ~0.05 s when the tree has not moved) because both the scenario step and the audit run `--no-build`, and `dist/` is gitignored.

### `covers`

A scenario names the source it drives, and verify re-runs it whenever that source moves:

```js
export const covers = ['packages/client/src/chrome/Sidebar.tsx', 'packages/shell/src/menu.ts'];
```

Entries are exact paths or directory prefixes (`packages/core/src/config/`), matched on path segments, so `chrome` never claims `chromeless.ts`. Without it the only scenarios a diff could select are the ones it happens to edit, which is the wrong set twice over: a `Sidebar.tsx` change would re-run nothing, and a scenario nobody touched would never guard anything again. Declare what the scenario actually presses, not everything it transitively depends on; the three scenarios here say why they chose theirs, in a comment above the export.

### The opt-out

```bash
node scripts/verify.mjs --no-scenario "why this change cannot be exercised"
```

Explicit, and never silent: the reason is printed when the plan is printed, printed again on the last line of the run, and written to `docs/audit/verify-latest/verify-report.json` beside the list of UI files it left unexercised. A reason is required; `--no-scenario` on its own exits 2.

**A pure refactor that touches UI files still needs it**, and that is the point rather than an oversight: "this one cannot break anything" is the sentence every diff says about itself, and a rule that accepts it exempts everything. What the flag buys is that the claim is on the record with a name against it.

## The battery runs to the end, and retries once (#109)

`verify.mjs` used to exit on the first nonzero status, so one flaky check cost a 20-minute battery and, because `self-upgrade.mjs` gates a promote on `verify.mjs --full`, the release with it. Four promote attempts died that way on 2026-09-07 and 2026-09-08, each on a single wobble that passed in isolation minutes later: `dock-bounce-stop-only` (an occlusion precondition the environment could not meet), `stuck-drag-teardown` (a mid-gesture cursor read), `App.filemenu.test.tsx` at load average 37, and two daemon tests at load average 90.

Two rules now, both in `lib/battery.mjs` and unit-tested there with a fake component runner:

1. **Every component runs, whatever the one before it did**, and the run ends with a table of component, result, wall time and whether it was retried. The one exception is `build bundles`, which is a precondition rather than a check: the scenario lane, the audit and the smoke all drive what it produces, so past a red build the rest are marked `not run` instead of measuring a stale tree.
2. **A red component is retried once, in isolation, and only what failed.** A vitest component re-runs the FILES it failed on, parsed out of the run's own `--reporter=json` report (never scraped from the terminal); the scenario lane re-runs the SCENARIOS it failed, one process and one sandbox each, read out of the lane's `results.json`; the packaged smoke re-runs itself. Green on that retry passes the component and the summary says which ones needed it. Red on the retry fails the battery and names the check that was red both times.

A retry cannot launder a regression: a deterministic failure fails alone too, and the retry runs once, never twice. What it removes is the class of failure that is a property of the battery's own load rather than of the tree.

**The one failure a single retry cannot judge is an ordering failure, so the lane keeps a history (#215).** A scenario that goes red only because of what ran before it passes alone every time, which is indistinguishable from a wobble inside one battery: that is how three deterministic ordering failures were filed as load-sensitive and laundered into passes for a fortnight (#205). So the FULL lane's per-scenario outcomes are appended to `docs/audit/battery-retry-history.json` (gitignored, kept beside the run's own output rather than inside `verify-latest/battery/`, which every run empties), and a scenario that has failed N consecutive full lanes and passed every isolated retry is printed as `ordering-dependent` instead of `load-sensitive`, naming the scenario that ran immediately before it and, when the runner's leak post-condition blamed one, the scenario it says left the state behind. N is `KELPI_ORDERING_LANES`, default 2, and anything that is not a positive integer reads as the default rather than silently turning the rule off or on. A green lane ends the streak, and a scoped `--only`-style scenario run records nothing: a different order is a different question.

Housekeeping, so the file can be trusted after a rename: only the scenarios the lane actually ran are reported, a scenario the lane has not run for twelve folds is dropped from the store, the store is written to a temp file and renamed over (a torn read would otherwise parse as an empty history and get written back, resetting every streak), and a store that is corrupt, half-written or written by a later version reads as no history. A streak that fills the twelve-run window prints as "at least 12", and a streak whose predecessor changed between lanes keeps its verdict but says so: `it runs after c (it ran after b when the streak started)`.

The battery also caps its vitest runs at `--maxWorkers=8`, and the reason is not the worker count. Every daemon a test boots builds an editor resolver (`boot/compose.ts` ▸ `content/external-editor.ts`, CONT-082/084) and that resolver asks the user's LOGIN shell, so each boot forks a full `zsh -l -i -c`. Measured on a 16-core machine, root suite, two passes per cap, machine idle before each (run queue 2 to 8, load 12 to 14):

| cap | wall | peak run queue | peak 1-minute load | peak login-shell probes |
|---|---|---|---|---|
| default (16) | 27.6, 27.6 s | 84, 92 | 23.6, 28.6 | 59, 32 |
| `--maxWorkers=8` | 29.5, 29.1 s | 43, 37 | 22.2, 18.0 | 35, 35 |
| `--maxWorkers=4` | 48.0, 47.5 s | 57, 185 (a neighbour landed in that pass) | 16.8, 15.9 | 32, 24 |

Eight is the knee: it halves the run queue for 1.7 s, 6% of the suite and 0.14% of a 20-minute battery, while four costs another 18 s for a reduction the battery does not need. The cap is on the battery's commands rather than in `vitest.config.ts`, because a person running `npx vitest run` by hand wants every core: it is the battery's concurrency, running beside a scenario sandbox and an Electron audit, that is the hazard.

Its machine-readable evidence lands in `docs/audit/verify-latest/battery/` (the vitest JSON reports and the lane's results, emptied at the start of every run), and the per-component records go into `verify-report.json` under `components`.

## Where this stops

- **A native menu accelerator cannot be pressed from here at all** (#95, measured on this
  Electron). A CDP-injected key event has no backing `NSEvent`, and Electron's macOS handler for
  an unhandled key is `[[NSApp mainMenu] performKeyEquivalent:event.os_event]`, a message to nil
  for a synthetic event. A probe that pressed ⌘H and ⌘M through CDP with `document.body` focused,
  i.e. with nothing consuming them, left `harness.window()` at `visible: true, minimized: false`
  every time. `harness.press('Cmd+H')` is not a way round it either: it finds the row and calls
  its handler, and a macOS-native `role` row's work happens in Cocoa rather than in that click,
  so the app stays up. `menu()` reads the row and its accelerator, `hide()`/`minimize()` do the
  window call, and what happens between a chord and the accelerator is unreachable. A scenario
  about such a chord asserts the two ends: the row exists with that accelerator, and the page
  left the key un-prevented (`terminal-leaves-platform-chords.mjs`).
- The functional lane is scenarios only. The AUDIT is still one visible window per run: 107 of its 118 steps are `needs-eyes`, so a placement that costs the pictures costs it its product (`audit-window.ts` has that table; offscreen reproduced 113 of 118 steps and turned two green assertions red).
- A scenario that opens an external editor must write its fixture at the shared path `<sandbox.root>/scenario-external-editor` before it presses "Open in $EDITOR". The daemon resolves `$VISUAL`/`$EDITOR` through a login shell and caches the answer for its whole lifetime (`daemon/src/content/external-editor.ts`, CONT-086), so in one sandbox the FIRST scenario to open an editor decides the command string every later one gets. `plugin-authoring` used to name a script inside the temp directory it deleted on the way out, and `plugin-terminal-features`' press then ran a file that no longer existed — its third lane failure, red in every full lane and green alone (#205). Sharing the path makes the cached command run whichever scenario is running.
- A multi-scenario run checks a short post-condition after every scenario and NAMES the one that broke it: the active workspace, the phone's remembered place (`kelpi.phone.last-place`), any workbench slot still holding a plugin view, stray web panes and workspaces, an open Settings overlay, a lingering modal, whether the page still believes it is focused, the viewport, and the URL. It is a warning, never a failure — `⚠ scenario <name> leaked: <what>` in the log, per-scenario `leaked` and a top-level `leaks` array in `results.json`. It exists because three deterministic ordering failures were filed as load-sensitive flakes and laundered into passes by the battery's isolated retry for a fortnight (issue #205): a phone left on a shut-down remote host, an engine count leftover web panes could never reach, and a ⌘C that could not run because an earlier scenario had told the page it was not focused. A scenario on its own instance (`windowPlacement`) records `leaked: null`: its sandbox went with it, so there was nothing to check.
- Nothing enforces the lane's caveat. A scenario can still take a screenshot under `--window hidden` and assert on it; the note says the pixels are worthless, and no code stops you.
- A scenario that needs an INACTIVE app has to drive the window there; no placement grants it. `driver.mjs` ▸ `hideApp` is the gesture (`harness.hide()`, which is `app.hide()`, i.e. ⌘H, plus the page hearing it while the screen is locked, #500), and a scenario that uses it calls `showApp` before it returns because the battery runs every scenario in one sandbox. `dock-bounce-stop-only` is the worked example, and it now passes at all three placements (issue #109) and with the screen locked (#500); before those, that scenario read the screen's weather and called it a product verdict.
- The channel sees the notifications the SHELL posts. The browser client's own `Notification` (`client/src/state/notifications.ts`) is a different presenter on the other side of CDP, and §7.5's two halves withdraw on different triggers; a scenario that wants the client's toast asserts on the page.
- The helpers in `driver.mjs` are copies of the audit's private ones, not shared with it. The audit can be pointed at the driver once the phone campaign stops touching `audit.mjs`.
- **The rule checks that something exercises the surface, never that it exercises YOUR change.** A `covers` entry is a claim by whoever wrote it, and nothing verifies the claim: once `confirm-dialog-keys` covers `Sidebar.tsx`, every future `Sidebar.tsx` change is discharged by it, including the ones it does not press. That is the same bargain the surface map already makes (maintained, not inferred), and it is why the PR still says which scenario ran and what it asserted.
- Discharging is per DIFF, not per file: one scenario written anywhere in `scripts/scenarios/`, or one edit to `audit.mjs`, satisfies the rule for every UI file in that diff. `verify.mjs` prints the files no `covers` entry names, so the gap is visible; it does not refuse on it.
- `git diff` drives all of this, so an untracked source file is invisible to the tier AND to the rule. Untracked SCENARIOS are looked up separately (that false refusal was worth the extra call); untracked client or shell files are a pre-existing hole in `verify.mjs`, unchanged here.
- Nothing runs the rule at commit or push time. It is a `verify.mjs` gate, which means it is on the promote path (`--full`) and on the path of anyone who runs verify, and nowhere else.
- The retry is per COMPONENT, not per check. A vitest run that dies without naming a failed file (a crash, a config error, an OOM-killed worker) has nothing to isolate, so it is not retried and it is not excused: the battery fails and the summary says the report named nothing. The full audit is not retried at all, because its exit status is not its verdict: it exits 0 with failed assertions, and the REPORT read against the previous one with `compare-runs` is the gate.
- A retry that goes green is a pass, and nothing files an issue about it. The run says which components needed one, twice, and `verify-report.json` keeps the record, but a check that wobbles every battery will keep wobbling until a person reads that line. A scenario that keeps needing the retry is now named for what it is on the second consecutive lane (`ordering-dependent`, above), which is the one case where the wobble was never a wobble.

The shell-spawned-daemon phases in `smoke.mjs` and `packaged-smoke.mjs` use a fresh private owner channel (`KELPI_TEST_OWNER_PORT` / `KELPI_TEST_OWNER_TOKEN`). The daemon authenticates before startup and consumes these variables so panes and plugins cannot inherit the capability. The channel outlives the shell: the test still exercises the real detached spawn and bundled Node selection, and quitting the app still leaves its daemon running. Cleanup requests shutdown through that live channel; foreground test daemons queue that request (and catchable signals) until startup settles, then await their own resource cleanup. They acknowledge successful teardown explicitly, including startup failures after cleanup and cancellation before boot. Startup and teardown never run concurrently: a stuck startup retains the slot rather than allowing resources to appear after cleanup. Ordinary daemon launches keep their existing signal handling. Logs and PID files remain diagnostic evidence and never authorize a kill. The runner requires the teardown receipt, channel closure and process disappearance; PID reuse can conservatively block cleanup but cannot cause an unrelated process to be signalled. If a shell launch dies before ownership can be established, cleanup reports the unknown state and retains the desktop slot; it does not guess that no daemon was started. This includes partial startup before the channel handshake. An unresponsive owned daemon likewise retains the slot instead of inviting a recovery PID kill.

Direct helper subprocesses (including plugin development and document-watch CLIs, build/CLI probes) use `spawnDesktopHelper`, which registers them before the first await, refuses launches during cancellation, and shares one awaited stop with ordinary scenario cleanup. Fixture servers use `listenDesktopServer` for the same reason. A cancelled scenario's eventual `finally` is not the owner of these resources: the leaf scope stops them even when its cancellation race finishes first.
