# Plugin implementation validation

Phase-by-phase record for **2026-09-08 through 2026-09-11**, including merged main `0fe093d`.
Documentation and current-state reconciliation were updated on **2026-09-12** against
`ab9be92`; that review is not a new full product test run.
The [roadmap](plugin-roadmap.md) tracks overall status and PRs; the
[plugin guide](plugins.md) defines the supported API. Work used isolated implementation
checkouts and private daemons, databases, sockets, ports and Electron profiles on macOS
arm64 with Node 24.15.0 and pnpm 10.28.1.

## Reading the evidence

Each section records its own tested revision and scope. The latest
[authoring review](#package-and-recovery-review-fixes-2026-09-11) reports all typechecks,
**8,369 passing tests** and **70/70 hidden live checks**. The preceding authoring table and
committed screenshots/JSON are the pre-review baseline. Older results are not new validation
of the latest merged tree. The documentation refresh's focused setup checks are recorded
separately below; it did not repeat full product validation.

Durable evidence is checked into [document](audit/plugin-documents/README.md),
[terminal](audit/plugin-terminals/README.md), [browser](audit/plugin-browser/README.md) and
[authoring](audit/plugin-authoring/README.md) audit directories. Their READMEs identify which
reports and images were retained. Other logs and reports were generated only in the named
implementation worktree; references shown as `out/...` or unlinked `docs/audit/...` paths
are historical local artifact locations and may no longer exist. A recorded result without
a committed report remains a narrative record, not a downloadable report.

The sections below preserve failed full-audit assertions, successful focused repeats and
gates that were not rerun. A completed verification process does not itself establish that
every UI-audit assertion passed. Phone emulation is distinct from physical-device testing.

## Phase index

- [CSV document placement and API](#csv-document-placement-and-api-2026-10-03) (#324, in progress).
- [Merge and promote of #262, #261 and #263](#merge-and-promote-of-262-261-and-263-2026-09-24).
- [Root layout: hidden bands, Zen Mode and band heights](#root-layout-hidden-bands-zen-mode-and-band-heights-2026-09-24).
- [Help lists plugin commands and shortcuts](#help-lists-plugin-commands-and-shortcuts-2026-09-24).
- [Selectable search presenter](#selectable-search-presenter-2026-09-20).
- [Selectable pane chrome presenter](#selectable-pane-chrome-presenter-2026-09-19).
- [Pane chrome shared model](#pane-chrome-shared-model-2026-09-18).
- [Lane hygiene: phone remote-workspace flake and the remembered-place leak](#lane-hygiene-phone-remote-workspace-flake-and-the-remembered-place-leak-2026-09-18).
- [Selectable notification presenter](#selectable-notification-presenter-2026-09-13).
- [Daemon disconnect coverage](#daemon-disconnect-coverage-2026-09-13).
- [Settings Lab and live acceptance](#settings-lab-and-live-acceptance-2026-09-12).
- [Selectable Settings presenter](#selectable-settings-presenter-2026-09-12).
- [Shared settings contracts](#shared-settings-contracts-2026-09-12).
- [Interaction Lab and live acceptance](#interaction-lab-and-live-acceptance-2026-09-12).
- [Selectable interaction presenters](#selectable-interaction-presenters-2026-09-12).
- [Shared interaction contracts](#shared-interaction-contracts-2026-09-12).
- [Terminal SDK geometry parity](#terminal-sdk-geometry-parity-2026-09-12).
- [Documentation baseline and handoff checks](#documentation-and-handoff-refresh-2026-09-12).
- [Packages, recovery and authoring](#plugin-packages-recovery-and-authoring-2026-09-10), including [merged review fixes](#package-and-recovery-review-fixes-2026-09-11).
- [Browser replacement](#browser-pane-replacement-2026-09-10).
- [Terminal replacement](#terminal-renderer-replacement-2026-09-10).
- [Toolbar and status](#window-chrome-features-2026-09-10).
- [Native service providers](#native-service-replacement-2026-09-09).
- [Foundation](#initial-implementation-2026-09-08) and [extended contracts](#extensibility-follow-up-2026-09-09).
- [Bundled sidebars](#bundled-sidebar-features-and-window-navigation-2026-09-09), [shared UI](#reactive-contributions-and-shared-window-ui-2026-09-09) and [their integrated PR checks](#pr-publication-validation-2026-09-10).
- [Reproduction commands](#reproduce).

## CSV document placement and API (2026-10-03)

The plugin-facing half of the native CSV table pane ([#324](https://github.com/benfriebe/kelpi/issues/324),
[csv pane](csv-pane.md)), on branch `issue-324-csv-editor-pane` over the contract commit `12d5609`.
Every change is additive under plugin API version 1 ([roadmap](plugin-roadmap.md)): the
`document.csv` placement, the reserved `kelpi.csv` view id, `csv` in `pane.type` conditions and the
SDK's `PaneType`/`PaneChromeKind`, `kind: 'csv'` and `truncated` on `DocumentSnapshot`, and the
`documents.csv` sub-API with its `CSV_*` error codes.

**Focused checks only; this is not a battery and not a live run.** On the working tree (uncommitted,
the daemon engine and client grid still being written in parallel):

- `npx vitest run packages/cli/ packages/protocol packages/plugin-sdk`: 44 files, 793 tests passed.
  New cases: `document.csv` decodes as a document placement and refuses a container, `kelpi.csv` is
  refused as a container slot default, `pane.type: 'csv'` decodes; the SDK maps every
  `documents.csv` call to its `csv-*` method with camelCase arguments (a `null` sort column is sent,
  absent options are not) and surfaces each `CSV_*` prefix as a `KelpiError` code; a renderer
  declaring `document.csv` attaches to a csv pane while a markdown-only or "all three" renderer is
  refused (`document-renderers.test.ts`); the `document` scaffold template declares `document.csv`
  and renders a csv table's first rows through `documents.csv.rows`; the CLI's `kelpi document
  rows|csv-edit|sort|find|header-row|csv-state` payloads and twelve local refusals.
- `node scripts/verify-plugin-sdk.mjs`: the packed SDK artifact typechecks from an external consumer.
- `tsc -p packages/plugin-sdk` (including the new csv usage in `typecheck.ts`) passes.

**Not yet run:** `plugin-document-features` and the other live scenarios, an onscreen check of a
plugin renderer on a csv pane, and the full verification battery. Document Lab now lists
`document.csv` and shows a read-only note there; its live behaviour on a csv pane is unverified.

## Merge and promote of #262, #261 and #263 (2026-09-24)

The three UI composition branches merged into `main` on 2026-09-24, in this order, each as a squash
merge whose tree is identical to the head its evidence was taken on (compared with
`git rev-parse <commit>^{tree}` after each merge):

| PR | Merge commit | Head merged | Full battery on the branch |
| --- | --- | --- | --- |
| [#262](https://github.com/benfriebe/kelpi/pull/262) pane search | `39e6f5b` | `9bbe84d` | Passed unretried at `a209603` (code `68c2b0d`), 26.4 min, audit 0 failed |
| [#261](https://github.com/benfriebe/kelpi/pull/261) plugin commands in Help | `37703e6` | `c32cabe` (rebased onto `39e6f5b`, docs only) | Passed unretried at `6fde921`, 25.6 min, audit 1 failed (AGNT-055, attributed to load) |
| [#263](https://github.com/benfriebe/kelpi/pull/263) root layout and Zen Mode | `058c8f4` | `a3c7cff` (rebased onto `37703e6`) | Passed unretried at `e7d9de1`, 25.9 min, audit 0 failed; `819da74` failed first |

Before any merge the three branches were merged together on a local, never-pushed branch,
`integration/ui-composition-20260924`, for one combined test. Its conflicts were additive: docs, and
in code `App.tsx` (the chrome host takes Help's `keymap` and root layout's arrangement fields),
`plugins/Workbench.tsx` (Settings keeps the pane search presenter row and gains the window
arrangement row with both **Restore bundled views** and **Reset window arrangement**) and one test
fixture. Typecheck then found the one semantic conflict: root layout's Layout Lab test built a
`ChromeSnapshot` without the `keymap` field Help made required, fixed by adding it (`6d318ca`). On
that combined tree `pnpm typecheck` passed, root vitest ran **557 files: 8,838 passed, 1 skipped**,
shell **890 passed**, and `plugin-pane-search` 34/34, `plugin-pane-chrome` 41/41,
`plugin-root-layout` 25/25, `plugin-chrome-features` 38/38, `plugin-workbench` 24/24,
`sidebar-swap` 12/12 and `plugin-terminal-features` 59/59 passed in one hidden run. The owner then
ran the combined manual checklist (search, Help, root layout and their interplay) on a private
instance of that tree with Search Lab, Pane Lab, Terminal Lab, Layout Lab, Chrome Lab, UI Lab and
Agent Board installed, and reported it fine.

#261's rebase onto `39e6f5b` conflicted in docs only; its code diff is line for line the tested one.
#263's rebase reproduced the combined build's code resolutions and fixture fix, and its code tree is
identical to the combined tree's (`6d318ca`); after it, `plugin-root-layout` 25/25,
`plugin-workbench` 24/24 and `plugin-chrome-features` 38/38 passed again.

**No battery has run on `main` at `058c8f4`.** One was started on a clean worktree at `058c8f4` and
stopped mid-run, in its scenario lane, when the owner asked to promote without it; it produced no
result. `058c8f4` was packaged from that clean worktree, the installed bundle was moved aside as
`Kelpi-darwin-arm64.pre-promote-20260924T213102` (the `225ef73` build), and the promote ran with
`--no-package --skip-verify`. `last-promote.json` reads `"phase": "promoted"` at
`2026-09-24T11:31:52Z`. The last battery on `main` itself remains the `225ef73` run of 2026-09-23
(passed in 25.9 minutes, root **8,651 passed, 1 skipped**, shell **882**, audit **0 failed** of
1,716, smoke **69/69**). A battery on `main` at or after `058c8f4` is owed before the next promote.

The merge gate at the time was the "Kelpi PR readiness" ruleset, a required `kelpi/pr-readiness`
status posted by the owner on each head (`9bbe84d`, `c32cabe`, `a3c7cff`); the owner disabled that
ruleset after the merges.

## Root layout: hidden bands, Zen Mode and band heights (2026-09-24)

The last root composition item, implemented on `feature/plugin-root-layout` from main `225ef73`
against sixteen decisions the owner ratified before any code (one amendment: the feature is **Zen
Mode**, not Focus Mode). Tested revision: **`a12e558`** (code `3f1fff2`, Layout Lab and the scenario
`59b3faa`, the independent review's fixes and the two added live checks `826609a`, and the
`plugin-workbench` synchronization fix `a12e558`, which changes no product code).

**Full verification battery (`node scripts/verify.mjs --full`): passed unretried at `e7d9de1` in 25.9
min**, whose code and scripts are `a12e558`'s (the commits after it amend documentation only):
typecheck, root tests 8,697 passed with 1 skipped (the existing optional database skip), shell 890,
all scenarios hidden in 6.4 min with `plugin-workbench` 24/24, `plugin-root-layout` 25/25 in its own
offscreen instance and `sidebar-swap` 12/12, the full audit (132 steps, 1,716 assertions, 0 failed,
0 step errors, 113 steps flagged for eyes) and packaged smoke 69/69. The coordinator ran it.

**Rebased onto `c32cabe` (#261's head, over merged main `39e6f5b` with
[#262](https://github.com/benfriebe/kelpi/pull/262)) on 2026-09-24.** The hashes in this record are
the branch before the rebase (tip `a7bceaa`). The code conflicts, in `App.tsx`, `plugins/Workbench.tsx`
and `features/chrome-source.test.tsx`, were resolved exactly as in the owner-tested integration build
(the chrome host and its test fixture take Help's `keymap` beside the arrangement fields; the Settings
section keeps the pane search presenter row, then the arrangement status and one row holding both
**Restore bundled views** and **Reset window arrangement**), and Layout Lab's chrome fixture gains the
`keymap` field Help made required; the code tree is identical to the integration build's. After the
rebase `pnpm typecheck` passes, root vitest runs **557 files: 8,838 passed, 1 skipped** and shell **890
passed**, and `plugin-root-layout` 25/25 (its own offscreen instance), `plugin-workbench` 24/24 and
`plugin-chrome-features` 38/38 passed once each. No battery was rerun; the integration battery on main
after the merges was stopped at the owner's request (see [the merge and promote record](#merge-and-promote-of-262-261-and-263-2026-09-24)).

**The first battery FAILED at `819da74`**, kept here as history (the same product code as
`826609a`): root tests 8,697 passed with 1 skipped, shell 890, the full audit (132 steps, 1,716
assertions, 0 failed, 0 step errors), packaged smoke 69/69 and every other scenario passed, but
`plugin-workbench` went 23/24 in the lane and again alone on the isolated retry: "the right plugin
header restores the working Inspector". The failure, traced live, was the scenario's
synchronization and not the product, and the passing battery above is the re-run:

- After its reload, the scenario opens the right sidebar's view picker and presses the Inspector
  row. The menu draws over the right sidebar's plugin iframe. Chromium routes pointer input by its
  own hit-test data, which lags the host DOM, and the press, sent 15 ms after the menu drew, was
  delivered to that iframe: a trace inside the frame recorded the `pointerdown`, the host recorded a
  window `blur` with the iframe focused, and the picker (which closes on window blur) closed with
  nothing chosen. In runs that passed, the press reached the menu row.
- Nothing in the host moved focus: a wrapper on `focus()` in the host recorded no call, and none
  in the frame either.
- Why now: before this branch the Inspector always started closed after a reload, so the scenario
  first clicked the toolbar to open it and waited for the slide, which happened to give Chromium the
  time it needed. The Inspector's visibility is persisted now, it comes back open, and that click
  and wait are gone. The scenario's two-animation-frame wait was never a guarantee.
- The fix, in the scenario: the pointer hovers the row until the host itself receives it there
  (the routing the press will get), and only then presses. On the pre-fix scenario the step failed
  in two of every three runs; after it, **`plugin-workbench` passed 5/5**, `sidebar-swap` 12/12 and
  `plugin-root-layout` 25/25 (hidden, hidden, offscreen; the first run rebuilt the client).
- A first hypothesis (a pane's caret hand-off stealing focus from the open menu) led to a change
  in `app/pane-focus.ts`; the trace disproved it and the change was reverted before this commit. Everything below ran on the implementation worktree with
private sandboxes only, on a machine shared with two other worktrees under a UI lock. Plugin API
version stays **1** and wire generation stays **2**: the manifest's `bandHeights` is optional and
ignored by an older daemon, the four actions and five chrome commands are additive, and
`window-chrome` is a new client-to-shell report relayed like `workspace-selection`.

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Passes (protocol, core, daemon, cli, plugin-sdk, client, shell). |
| `pnpm test` | At `826609a`: root vitest **8,697 passed, 1 skipped** (the existing optional database skip) in 549 files; shell **890 passed**. Every client test now starts from an empty `localStorage` (`packages/client/src/test-setup.ts`), because the sidebar and Inspector visibility persist there. New suites: `plugins/arrangement` (the model: Zen Mode's snapshot and restore, toggles inside it, a corrupt store), `plugins/Workbench.arrangement` (hidden bands, a hidden plugin view kept mounted and told `visible=false`, declared heights and the bottom panel's 50vh, the Settings status and reset, the address-keyed mirror, a change made before the daemon's identity carried over to its key, no live sync between windows), `chrome/RestoreStrip`, `App.arrangement` (the chord with and without a workspace, the menu relay, the handle, the toast, persistence, the Inspector reopening, the `window-chrome` report) and `plugins/layout-lab`, plus cases in the protocol (`bandHeights` ranges and refusals), core (the actions, ⌃⌘Return, and a ctrl+super chord left unbound off macOS), daemon (the relay), shell (the View rows and their accelerators, the traffic-light rule, the report parser), keys (the dispatcher exemption), chrome-source, palette-source and the connection banner. |
| Live acceptance | At `826609a`: `node scripts/scenario.mjs plugin-root-layout --window offscreen`: **25/25** twice, 0 failed. The two checks the review found missing are in: ⌃⌘Return pressed inside a focused web page (through its own debug target) toggles Zen Mode exactly once each way, and the shell's log shows exactly one relayed chord per press; and with a remote daemon's workspace displayed, ⌘D splits nothing locally while ⌃⌘Return still toggles Zen Mode both ways. A real ⌃⌘Return with a page focused goes to the View menu's accelerator instead, which a CDP key event cannot reach (`terminal-leaves-platform-chords.mjs` measured that); the native accelerator is its own check. The scenario declares `windowPlacement = 'offscreen'` for the web page. The first cut (`59b3faa`) ran 23/23 after one fix: it had clicked Settings' Reset window arrangement below the fold, and a CDP click lands where the box is. The four screenshots were read: Layout Lab's 36, 22 and 180 px bands; Zen Mode with the grid under the 8 px strip and no traffic lights; the handle expanded to "Exit Zen Mode ⌃⌘Return"; and the restored window. |
| Neighbours | At `59b3faa`: `sidebar-swap --window hidden`: **12/12** (updated: the Inspector's visibility is persisted now, so it comes back open after the reload instead of being toggled open). `plugin-chrome-features --window hidden`: **35/35** (Chrome Lab's bars at the undeclared 44 and 32 px, untouched). |
| Second review | An independent review of `3f1fff2..74b4562` found no high issue, one medium (the two live checks above) and eight lows, all applied in `826609a`: the shell shows the traffic lights while its status connection is down (a toolbar restored from the handle during an outage no longer sits beside an empty gutter); an unreadable Zen Mode snapshot reads as the default arrangement; adopting the daemon's saved arrangement also refreshes the address copy; the daemon drops a `window-chrome` report whose `windowID` is present but malformed; the web-pane relay no longer claims a ctrl+super chord the client leaves unbound off macOS, and a user's own such `keybind` line is documented as dropped there; the Reset wording says it closes the Inspector; client tests start from an empty store; and one comment's count. |
| First review | A review of the code commit found seven issues and all were fixed before the first live run: a change made before the daemon's identity arrived was undone when it arrived; off macOS ⌃⌘Return canonicalized to plain Ctrl+Return (now left unbound there, by the map and by the shell's menu); a cancelled external link click showed the traffic lights in Zen Mode (the reset moved from `did-start-navigation` to the committed `did-navigate`); the entry toast could outlive Zen Mode; the connection banner registered its rect over a showing toolbar; and `sidebar-swap` assumed a closed Inspector after a reload. |

### What this phase contains

- `packages/client/src/plugins/arrangement.ts`: the five visibilities and Zen Mode's snapshot, their
  store (`kelpi.workbench.layout.v1:<id>`, mirrored to the address key read before the daemon's
  identity arrives, never live-synced), `Workbench.tsx` (hidden bands, declared heights, the
  Settings row and reset) and `registry.ts` (`bandHeights` on a contribution).
- `App.tsx`: sidebar and Inspector visibility moved into the arrangement; the verbs behind the
  chord, menu, palette, chrome commands, strip and Settings; the `window-chrome` report; the toast.
- `chrome/RestoreStrip.tsx` and the dispatcher's exemption for `WINDOW_ARRANGEMENT_ACTIONS`;
  `features/chrome-source.ts` and `features/palette-source.ts`; the banner's overlay rect.
- `core/src/config`: `toggle_zen_mode` (⌃⌘Return) and three unbound band toggles as menu-bar
  actions, and `triggerExpressibleOnPlatform`.
- `protocol`: `bandHeights` with `PLUGIN_BAND_HEIGHTS`, and `window-chrome`; `daemon` relays it;
  `shell` hides the traffic lights (`titlebar.ts`), carries the View rows (`menu.ts`) and routes
  the report (`status.ts`, `main.ts`).
- `examples/plugins/layout-lab/`, `scripts/scenarios/plugin-root-layout.mjs`, and the runner's
  post-condition reporting a leaked arrangement.

## Help lists plugin commands and shortcuts (2026-09-24)

The Help row of the remaining UI composition work, implemented on `feature/help-plugin-shortcuts`
(based on main `225ef73`). Tested revision: **`f5135c0`** (the code `69febad` with its review
follow-up `585d547`, the scenario `41b13a3` with `f5135c0`). The table below is the first cut at
`41b13a3`; the [review follow-up](#help-keymap-review-follow-up) re-ran it at `f5135c0`. Full
verification battery: `node scripts/verify.mjs --full` **passed at `6fde921` in 25.6 min with no
component retried** (typecheck, root tests 8,677 passed with 1 skipped in 545 files, shell tests 882,
bundle build, all 41 scenarios hidden in 6.4 min with only the three inert workbench-slot leak
warnings, the full audit in 18.3 min with **132 steps, 1,716 assertions, 1 failed, 0 step errors,
113 need eyes**, and a packaged smoke of **69/69**). The one failed assertion is `agent-lifecycle`
AGNT-055 (the focus dwell, `status=waitingForInput`). Run alone on `6fde921` with
`node scripts/ui-audit/audit.mjs --only agent-lifecycle --window hidden` it passed 3/3, and the
search branch's battery at `12c12b9` had no failed assertion, so it is attributed to load rather
than to this branch, which touches no agent status code; that attribution is an inference, not a
measurement. `6fde921` is the roadmap commit over the tested tree, and this paragraph was amended
into the docs commit afterwards, docs only.

**Rebased onto merged main `39e6f5b` ([#262](https://github.com/benfriebe/kelpi/pull/262)) on
2026-09-24.** The hashes in this record are the branch before the rebase (pushed tip `4dac107`). The
rebase conflicted in the docs only, this record and the roadmap, both beside #262's own additions;
`App.tsx` and `plugin-sdk/typecheck.ts` merged without conflict and every code change is line for
line the one that was tested. After the rebase `pnpm typecheck` passes, root vitest runs **551 files:
8,792 passed, 1 skipped** (#262's 8,766 plus this branch's 26) and shell **882 passed**. No scenario
or battery was rerun; the integration battery on main after the three merges was stopped at the owner's
request (see [the merge and promote record](#merge-and-promote-of-262-261-and-263-2026-09-24)). Plugin API version stays
**1** and wire generation stays **2**: the change is one additive field on the chrome snapshot and
its SDK types. Help is not a placement and gains no presenter; it stays host-drawn, opened by its
own window listener, the shell menu and `kelpi.window.openHelp`, which stays in the recovery floor.

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Passes (protocol, core, daemon, cli, plugin-sdk, client, shell). The SDK's new `chrome.typecheck.ts` asserts at the type level that the snapshot's `keymap` and a command row are read-only. |
| Root vitest | **8,672 passed, 1 skipped** in 544 files (the existing optional database skip). The branch adds **21** (**8,651** on main): `chrome/keymap` (14: native rows from the live map with rebinds and unbinds, plugin grouping by identity under the display name, the non-mac spelling, conditional and disabled commands listed with their chord, unbound and never-firing shortcuts, shadowing by a native action, ⌘,, ⌘?, the global hotkey and a user rebind, a freed chord after a native unbind, plugin-vs-plugin priority including an earlier command that does not apply, the reserved set, the 64 KiB prefix bound and its `withheld` count, the worst case kept deliverable inside the 256 KiB frame and frozen, and `usePluginCommands` over a disabled and a failed plugin with a user override agreeing with the dispatcher's chords), `HelpOverlay` (5), `chrome-source` (1) and `App.plugin-ui` (1: Help and a view's `ui.getChrome()` list the same row, follow a user rebind into a shadowed chord, and the Settings ▸ Plugins link lands on the Plugins tab). One earlier full run on this branch, taken while the other two workers were testing on the machine, failed `cli/src/commands/plugin-dev.test.ts`'s file-watcher timing case once; it passed 3/3 alone and in the full run above, and nothing here touches it. |
| Shell | **882 passed** in 47 files. |
| Live acceptance | `node scripts/scenario.mjs plugin-chrome-features --window offscreen --no-build`: **38/38** in 11.9 s, three of them new: the snapshot lists UI Lab's three commands and Increment's live chord, Help lists the same row with the same chord under "UI Lab" after `kelpi.window.openHelp`, and Escape closes Help with the replacements still operational. Run at `offscreen` rather than `hidden` so the screenshot is real; it was read, and shows the Plugin Commands section with its Settings ▸ Plugins link, UI Lab's group, `UI Lab: Increment ⌃⌥U` (listed although its `when` is false) and a dash for the two unbound commands. |

### Decisions

- **One source of truth.** `chrome/keymap.ts` builds the whole map; Help draws it unbounded and the
  snapshot carries it bounded. The plugin half is the dispatcher's own resolution, extracted from
  `usePluginCommands` as `resolvePluginChords`, so neither surface can name a chord the window would
  not honour. The reserved set comes from `nativeChordOwners`, the same set as before with a name
  for each chord.
- **What is listed.** Every declared command of every enabled, running primary-daemon plugin. Kelpi
  has no hidden-command flag (every command is palette-listed when its `when` holds), so nothing is
  held back; `when` and `enablement` are ignored because Help is reference. Disabled and failed
  plugins contribute nothing, and a secondary daemon's plugins are not listed, as in the palette.
- **Collisions.** A shadowed plugin shortcut is shown struck through with what runs instead: the
  native action's title, `Settings`, `Kelpi Help`, `Global hotkey`, or an earlier plugin command
  and its plugin. Between plugins the dispatcher's rule applies with the current context: a command
  claims only while it applies. A command that does not apply keeps its chord in Help, because it
  takes it back the moment it applies, and when a later plugin command holds that chord meanwhile
  the row says what pressing it runs now ("⌃⌥B currently runs Run (Other Plugin)").
- **Bound.** 64 KiB of the 256 KiB frame for the whole keymap, the native half always carried and
  the plugin commands carried as a prefix with `withheld` counting the rest. Without it a hundred plugins of a hundred long commands would
  make every chrome frame undeliverable and fail every replacement toolbar.
- **No identity leak beyond the palette's.** Rows carry command IDs and plugin display names, the
  palette rule; no `pluginID` field.

### Known gaps

- Help has no search or filter, so there was nothing to extend; many plugins scroll.
- The palette still shows a plugin shortcut in its raw config spelling (`ctrl+alt+b`) where Help
  now shows `⌃⌥B`. Pre-existing and left alone.
- The plugin dispatcher decides "mac" with `/Mac|iPhone|iPad/` while native bindings use
  `macLikePlatform`; they agree on every real platform string and disagree on an empty one, which
  is why the App-level test uses a chord without `super`. Pre-existing; the model reports whatever
  the dispatcher does.

### Help keymap review follow-up

The independent review found no high or medium issues; the six lows it asked for are in `585d547`
(code and tests) and `f5135c0` (scenario).

| Finding | Change |
| --- | --- |
| A plugin-vs-plugin collision where the first command's `when` is false showed both rows bound with nothing to say that pressing the chord runs the second one now. | The resolution gains `heldBy`, the model a `currently` field (`{ by, plugin }`), and Help a line under the title: "⌃⌥B currently runs Run (Other Plugin)". The row keeps its chord, since the command takes it back the moment it applies. |
| `App.tsx` stringified every plugin command row on every render to key the keymap. | `usePluginCommands` keys its resolution on plugins, overrides, the reserved chords and a per-command applicability string, so an ordinary mirror tick keeps its identity; App builds the keymap from that identity and the key is gone. |
| The keymap was re-walked, copied and stringified on every chrome publish. | `createPluginChrome` copies, freezes, serializes and measures the keymap once per identity and still bounds the whole message exactly as one `pluginJSON` measure would; an equal keymap under a new identity delivers nothing new. |
| The docs said "palette order". | Plugin and declaration order, the order that wins a collision, in the SDK types, `keymap.ts` and `plugin-chrome.md`. |
| The docs said the plugin half was bounded; the code bounds the whole keymap, and its base was measured with `withheld: 0`, so a four-digit count could overshoot the budget by a byte. | Wording fixed, and the base is measured with the largest count the cut could report. A byte-by-byte budget sweep over one group of 1,200 commands fails on the old base (4,564 bytes against a 4,563 budget) and passes now. |
| The reserved-set test only checked containment, and the scenario only checked that Help and the snapshot agreed. | The test pins the set to the previous formula exactly over four binding and platform cases; the scenario requires UI Lab's manifest default `⌃⌥U` with no `shadowed` or `currently` note. |

| Check | Result at `f5135c0` |
| --- | --- |
| `pnpm typecheck` | Passes. |
| Root vitest | **8,677 passed, 1 skipped** in 544 files. Five more than the first cut, **26** over main: `chrome/keymap` +2 (the byte-by-byte budget sweep and the resolution's identity across a mirror tick), `HelpOverlay` +1 (the `currently` line) and `plugins/chrome` +2 (the exact 256 KiB boundary with the keymap counted, and one copy per keymap identity with no redelivery for equal content). |
| Shell | **882 passed** in 47 files. |
| Live acceptance | `node scripts/scenario.mjs plugin-chrome-features --window offscreen --no-build`: **38/38** in 12.4 s, the snapshot and Help checks now requiring `⌃⌥U` with no `shadowed` or `currently` note. The Help screenshot was read again and is unchanged. |
| Full battery | Passed at `6fde921` in 25.6 min, nothing retried; see the paragraph at the top of this record for the audit's one load-attributed failed assertion. |

## Selectable search presenter (2026-09-20)

The search surface of the UI composition audit, implemented on `feature/plugin-pane-search`, first
on merged main `c719f9c` (2026-09-20), then rebased onto merged main **`225ef73`** (#260) and
brought through two independent reviews (2026-09-24). Tested revision: **`68c2b0d`**, the tip of the
second review's fixes. The runs below were taken on a working tree whose code is identical to it
(the commits were reordered afterwards so the documentation commits stay last; no test reads
`docs/`). `origin/main` was at `225ef73` when this was written. The rebase conflicted in two places,
both additive (`PaneGrid`'s props beside the new rename hand-back docstring, and `PluginView`'s feed
attachment beside #253's navigation trust recheck), and main still called `usePaneChromePainted`
behind a short circuit, so the latch fix stays the branch's first commit. Private sandboxes only.
Plugin API version stays **1** and wire generation stays **2**: everything added is additive - a
`PLUGIN_PLACEMENTS` entry, a `ROOT_SLOTS` entry, a bundled feature definition, eight `ui.*` methods
behind one placement grant, one nullable field on a reply the client already parsed, and one optional
`pointer` flag on the SDK's existing `focus` message.

**The full battery passed unretried at `a209603`** - the branch tip, whose code is `68c2b0d`'s and
whose two further commits are this documentation - in a quiet window, in **26.4 min**. Two earlier
batteries are history:

| Battery | Revision | Result |
| --- | --- | --- |
| The tested revision | `a209603` (code of `68c2b0d`) | **Passed in 26.4 min, no component retried**: typecheck, root tests **8,766 passed, 1 skipped**, shell tests **882**, bundle build, all scenarios hidden in 7.0 min (`plugin-pane-search` **34/34**, `plugin-pane-chrome` **41/41**, `plugin-terminal-features` **59/59**), the full audit at **132 steps, 1,716 assertions, 0 failed, 0 step errors, 113 need eyes** in 18.3 min, and a packaged smoke of **69/69**. The only warnings are the three inert workbench-slot leaks already on record (`plugin-document-features`, `plugin-terminal-features`, `plugin-terminal-geometry`). |
| The rebase and first review | `12c12b9` | **Passed unretried in 26.3 min**: typecheck, root tests, shell tests, all scenarios in 6.9 min, the full audit at 132 steps and 1,716 assertions with **0 failed**, and a packaged smoke of **69/69**. Superseded by the second review's fixes. |
| Before the rebase | `bf835a1` | Finished with exit 0 on 2026-09-20. Superseded by the rebase and both reviews. |

| Check | Result at `68c2b0d` |
| --- | --- |
| `pnpm typecheck` | Passes (protocol, core, daemon, cli, plugin-sdk, client, shell). |
| `pnpm test` | Root vitest **550 files: 8,766 passed, 1 skipped** (the existing optional database skip); shell **47 files: 882 passed**. |
| The pane search suites | **101** tests (93 after the first review, 80 before it): `pane-search/contract` 14, `pane-search/projection` 9, `pane-search/presenter` 19, `pane-search/presenter-slot` **22** (the relay grant with its Ctrl-primary form, where ⌘G is answered, the painted gate, the withdrawal, the native bar's mount focus, the stranded-case rule, and ten on the fallback's caret re-assertion: its bound, its cancellation, a user who moved the caret, a pointer or key press, a press inside a plugin renderer's frame, typing into the field, Tab, Escape and modifier chords, and a second fallback replacing the first), `features/search-lab` **32** (the fit order, the height ratchet, the hand-over, the held boot, the focus gating, the focus hop), `plugin-sdk/tests/pane-search` 5. Beside them: `app/search-needle` 15 (`flush()` and the needle in transit), `App.pane-search-draft` **3** (the in-transit needle in the frame and the native seed, the case-toggle flush, the re-send from the draft, a skipped render), `daemon/ws/search` **22** (four on recounts finishing out of order), and one more each in `plugins/PluginView` and the SDK's browser test for the press relay. |
| SDK artifact | `node scripts/verify-plugin-sdk.mjs` passes. |
| Live acceptance | `node scripts/scenario.mjs --window hidden plugin-pane-search`: **34/34**, 0 failed, in 26.7 s. The scenario declares `windowPlacement = 'offscreen'`, so the hidden run gives it its own instance at that placement (check 11 presses ⌘F over a real native `WebContentsView`), and its five screenshots are real: all five read. |
| Pane chrome, because the latch fix touches it | `node scripts/scenario.mjs --window hidden --no-build plugin-pane-chrome`: **41/41**, 0 failed, in 25.2 s. |
| Plugin terminal renderers, because the press relay rides their frames | `node scripts/scenario.mjs --window hidden --no-build plugin-terminal-features`: **59/59**, 0 failed, in 18.6 s. |
| After the first review, at `930b44b` (history) | Root **8,750 passed, 1 skipped**, shell 882, the search scenario **34/34** and pane chrome **41/41**. |
| At `bf835a1`, before the rebase (history) | `pnpm check` (root **8,348 passed, 1 skipped**, shell 874), the SDK artifact, `plugin validate` on the example, the scenario at **30/30** hidden and onscreen, the pair with `plugin-remote` twice (**30/30 + 13/13**), and the chain with `plugin-pane-chrome` and `terminal-copy-paste-chords` (**30/30 + 41/41 + 16/16**). |

### The live acceptance, check by check

`scripts/scenarios/plugin-pane-search.mjs`, 34 checks. Search Lab is the presenter; UI Lab is
installed beside it so there is an ordinary plugin frame to call `ui.getWorkbench` and
`ui.selectView` from, Pane Lab so the two per-pane placements can be selected together, and Terminal
Lab so the reveal has a renderer that publishes what it did.

- **Selection.** The `pane.search` select offers the lab and names its bundled entry
  **"Pane search (bundled)"**; the lab attaches as **one** isolated view for the whole grid and
  reports it has painted. `ui.getWorkbench().slots` lists the placement and `ui.selectView` refuses
  it with "Workbench slot is not registered."
- **The bar, where the bar goes.** ⌘F over a shell pane opens the LAB's bar and the native bar is
  gone. The rectangle is measured against the NATIVE bar's own box on the same pane, taken moments
  earlier from the bundled bar rather than from a constant: same trailing edge, same top, same
  width. The lab's element measures WIDER than that, which is the host's clip doing its job.
- **No bar-less frame, and the sampler must see the boot.** The search is opened with the lab
  disabled and the lab is enabled under it; every 25 ms sample until the swap has to find the native
  bar or the lab's, and at least one has to catch the lab mounted and not yet painted, or the check
  fails: **20 of 21** did at the tested revision (26 of 27 at `930b44b`). The reload sampler waits
  for the reload to land before it waits for the repaint, under the same floor: **35 of 36**. The first version pressed ⌘F after the lab had
  painted, so the swap and the open were one commit and "no bar-less sample" held vacuously.
- **The hand-over, in transit.** The boot is HELD (`searchLab.holdNextBoot()`, kept in plugin
  storage for the new document the enable creates), so the lab paints behind the native bar without
  reporting readiness. `NE` is typed into the native bar, and one evaluation inside the frame waits
  for the handed needle and releases the boot inside the 300 ms debounce. The lab has to report ready
  holding `NE` in both its field and its frame, with its own field NOT typed into, less than 300 ms
  after the typing - before the daemon can have been sent the needle - so only the host's in-transit
  hand-over can have put it there. (A first cut that read the host and polled the frame from the
  harness spent 421 ms on round trips and missed the window; the check itself is unchanged.) The
  first version typed and then waited ~650 ms for an unheld boot, by which time the daemon had the
  needle; it passed with the hand-over wiring deleted (second review, M3). Live: ready **12 ms**
  after the typing. The boot is released only once the lab's paint wait is over (`paintedAt`): in
  this lane that wait is throttled and took most of a second, and two runs that released during it
  measured 624 and 665 ms and failed the bound, correctly.
- **The needle is the daemon's.** The scenario prints twelve `NEEDLEFIND` marker lines BEFORE the
  bar exists, so the count has a number to be right about; typing `NEEDLEFIND` into the plugin's own
  `<input>` sets the daemon's needle and the frame comes back with a total of at least twelve.
- **Stepping.** The lab's next button moves the daemon's selection to 0, **⌘G** to 1 and **⇧⌘G**
  back to 0. ⌘G has no bound action anywhere in the client, so a wrong grant or a wrong listener
  would do nothing at all rather than something else.
- **The reveal, with a plugin renderer underneath.** With Terminal Lab selected as the shell's
  renderer, stepping raises its own `revealCount` and leaves a real xterm selection. The bundled
  renderer scrolls inside a canvas and publishes nothing to the document, which is a stated limit.
- **Case sensitivity reaches the recount.** A lower-case `needlefind` matches the buffer at least
  twelve times; pressing `Aa` takes the total to **0**, which is the only honest proof the flag
  reached the daemon's scan rather than a checkbox.
- **Daemon authority.** Handing the same LIVE session to the native bar mid-search finds the native
  field holding the same needle and a counter with the same shape.
- **The caret.** Escape closes the search and a marker typed immediately afterwards appears in
  `pane capture`; ⌘F does the same. It is measured in the shell's own buffer rather than in a focus
  read, because what matters is where the next keystroke LANDS.
- **An unrelayed chord leaks nowhere.** With `document.activeElement` asserted to be the lab's field,
  ⌘D (`split_right`, bound and wired) splits nothing, closes nothing and changes no needle.
- **The clamp, and two refusals.** A declared 99999 x 99999 box is clamped in both axes and stays
  inside the pane, compared in one coordinate space. A call naming another pane and a forged pane id
  are refused with "That pane is not the one being searched" and the needle is re-read to prove
  nothing ran; a call while the search is CLOSED is refused with "No search is open for this
  presenter" and no bar opens, which is what stops a presenter opening a search of its own.
- **The two bars that stay native.** ⌘F over a markdown preview opens `content-find-input-…` and
  ⌘F over a web pane opens `web-find-input-…`, with the presenter drawing nothing in either case.
- **Failure.** `crash('uncaught')`, riding in on the frame the `Aa` toggle produces over a lower-case
  `needlefind`, puts the NATIVE bar back holding the daemon's needle, with its own field focused and a
  counter of **-/12**: the case flag went back off with the presenter, so the native bar, which has no
  toggle, is not left counting case-sensitively. A failure toast reads "Pane search presenter".
  Settings reports `Failed: …` on the `pane.search` row, keeps the selection, and **Retry presenter**
  brings the presenter back with its toggle dark. `stall()` then does the same through the
  acknowledgement watchdog, armed on the next frame that OPENS a session.
- **Stand-down and lifecycle.** Choosing the bundled bar withdraws the declared box and the native
  bar is its own size again; the row reads `Bundled`. Disable, enable and reload each keep the
  selection and end with the lab drawing. A real primary-daemon restart stands the placement down
  while the window is disconnected and the lab re-attaches afterwards with nothing latched.
- **The two per-pane placements together.** With Pane Lab drawing a 96 px band on the same pane, the
  Search Lab bar is above it and the needle still reaches the daemon. The frames are at z 2 and z 4,
  which is the native bar's own order restated.
- **The bar fits its box.** Measured in the frame rather than eyeballed: on a 247 px box the bar is
  `full` with `1 of 13` whole and `Aa` and `×` inside the box; on the 114 px box the band leaves it,
  `tight`, with a 49 px field and `Aa` and `×` inside.
- **The phone** keeps the native bar with the lab still selected.

### What this scenario cannot prove

Four limits, all in the scenario's own notes as well as here.

- **The 240-calls-per-second budget breach is not pressed live.** Driving 240 calls through the
  frame from CDP measures the harness. `pane-search/presenter.test.ts` owns it.
- **The bundled terminal renderer's reveal is not observable.** ghostty-web scrolls inside a canvas
  and publishes no scroll offset or selection to the document, so with the bundled renderer the
  scenario asserts the daemon's selection moving and says no more. Terminal Lab is where the reveal
  itself is measured.
- **Cross-document focus transfer cannot be reproduced through CDP**, which hit-tests every
  synthesized event and keeps no per-frame focus model. "The caret is in the lab's field" is asserted
  through the lab's own `document.activeElement` and through the consequence - a marker typed after a
  close landing in the shell - rather than through the host's idea of who has focus.
- **No second attached client is opened.** Daemon authority is proved the cheaper way, by handing the
  same live session to the native bar and reading the needle back out of it.

**What the owner should try by hand**, on a private instance with `examples/plugins/search-lab`
installed and selected for `pane.search` (reinstall the path after every edit: an installed example
is a copy). The 2026-09-24 result file for this branch carries the fuller keyboard list, with Pane
Lab and Terminal Lab installed alongside:

1. ⌘F over a shell pane and type immediately, with no click first. The caret should already be in
   the plugin's field.
2. Click the terminal under the bar while the bar is open, then type. The caret should move to the
   shell, and the bar should stay up holding its needle.
3. Press Return and ⇧Return in the field, then ⌘G and ⇧⌘G, and watch the terminal scroll to each
   match.
4. Press Tab in the field, and any chord you have bound, and confirm nothing in the window answers.
5. Close with Escape and type a command straight away. It should land in the shell.
6. Crash it (`searchLab.crash('uncaught')` from the view's console, or just disable the plugin
   mid-search) and keep typing. Kelpi's own bar should be there with your needle and your caret.
   Crash it again with `Aa` lit: Kelpi's bar should count insensitively.
7. Drag the pane divider until the pane is very narrow, and watch the bar give way whole: the ↑ ↓
   buttons first, then the counter, never `Aa` or `×`, and never a field narrower than a few
   characters until nothing else is left.
8. Reload the plugin (`kelpi plugin reload example.search-lab`) and press ⌘F straight away, then type
   two letters before the lab appears. They should be in the lab's field when it does.

### What the onscreen screenshots caught

Two presentation defects, both in Search Lab and neither in the host, and both the same shape: **a
clip is not a layout**.

- **The controls were cut off.** The bar laid itself out to its content and the host clipped it, so
  on a 131 px pane the screenshot showed the needle and nothing else - no next, no previous, no case
  toggle, no close, which is a find bar a user cannot step or dismiss. What a flex row loses to a cut
  on its trailing edge is the trailing end. The bar now takes the granted width as a `max-width` and
  lets the FIELD yield, which is the native bar's own answer, while still declaring the width it
  wants so a pane that widens gets the whole bar back. `features/search-lab.test.ts` holds it.
- **The counter won over the buttons.** With the field shrinking but the counter fixed, a very
  narrow box still pushed the controls out. The second cut let the counter yield too, meant to go
  after the field and before any control; that was not an order a flex row keeps, and it was
  reversed on 2026-09-24 (below): the counter is `flex: none` and gives way whole.

A third finding was in the scenario rather than the code: the "native bars" shot was taken after the
Escape that closed them, so it was a picture of nothing. It is taken while the bar is up now, which
is the rule `plugin-pane-chrome` already states.

**The second fix was not an order either**, which the lead's read of the 2026-09-20 onscreen shots
showed: a flex row shares a shortfall out by size, so with the counter shrinking beside the field a
246 px box cut the counter to "1 of" (the total gone), and a 112 px box left the field an empty square
with the `×` past the clip. Search Lab now lets the needle alone yield, down to a 72 px floor, and then
drops whole controls in a fixed order (the step buttons, then the counter, whose text moves to the
field's tooltip), never the case toggle or the `×`. The 2026-09-24 shots show `1 of 13` whole on the
wide pane and a usable field with `Aa` and `×` on the narrow one, and the scenario measures both.

### Review follow-up (2026-09-24)

An independent review of `bf835a1` reported one high, three medium, one medium-low and four low
findings. All nine are resolved at the tested revision.

| Finding | Resolution |
| --- | --- |
| 1 (high): the fallback's caret re-assertion kept no timer, was never cancelled and could steal the caret from a user who had moved it | It keeps its timer; the grid stops it when the search closes or moves and when it unmounts; a second fallback replaces the first; and it stops for good on a pointer press, a key press, or the caret arriving anywhere but the native field or the searched pane's own surface. Stopping on ANY foreign `focusin` would stop on the pane's own caret claim, which is the race it exists to win, so that one exemption is kept and a user moving the caret into that pane is caught by the press that does it. |
| 2 (medium): the case toggle dropped a short needle still in its debounce | The scheduler's new `flush()` sends it at once with the new flag; a needle already on the wire is re-sent from the one in transit rather than the daemon's older one. |
| 3 (medium): a failure or stand-down left the native bar counting case-sensitively with no indicator | Whenever the native bar is drawing an open, case-sensitive search on a connected window, the flag goes back off and the needle is recounted. First edge-triggered on the stand-down; the second review made it a state (L1), so a presenter that stood down while disconnected and never came back is answered when the connection returns. Live: check 12. |
| 4 (medium): the no-bar-gap checks could not fail | Both samplers must catch the presenter mounted and unpainted; the attach sampler runs with the lab enabled under an open search. Live: 26 and 36 boot samples at `930b44b`, 20 and 35 at `68c2b0d`. |
| 5 (medium-low): keystrokes lost in the hand-over | Both bars are handed the needle still in transit (`SearchNeedleScheduler.inTransit`), the lab follows it until the user types into its own field, and it takes the caret into its field the moment its frame gains focus. Live: the `NE` check. |
| 6 (low): needles plus `total` are an undocumented scrollback oracle | Documented where the withheld list is (`docs/plugin-ui.md`, the projection, the SDK types) rather than bounded: installed plugins are fully trusted, and it is a count per needle rather than text. |
| 7 (low): ⌘G was consumed window-wide and the Ctrl forms were never relayed | Answered only while the frame or the searched pane holds the caret, on the platform's primary modifier; Ctrl-G and Shift-Ctrl-G are relayed where Ctrl is primary. |
| 8 (low): surface-count drift | Search is the sixth presented surface in the feature definitions, the contract, the scenario header and the roadmap. |
| 9 (low): no test pinned the re-assertion | Six tests in `pane-search/presenter-slot.test.tsx`. |

### Second review follow-up (2026-09-24)

A follow-up review of the fix commits found no high, three medium and five low findings, and
verdicts of partial on 1 and 5 and mostly on 3. All eight are applied, each with a test.

| Finding | Resolution |
| --- | --- |
| M1: the re-assertion still stole from a plugin-rendered searched pane | A press inside a child document never reaches the host, and the renderer's iframe counted as the pane. The SDK now marks the focus it reports for a `pointerdown` with `pointer: true`, and `PluginView` relays exactly that through `plugins/frame-gesture.ts`, which the re-assertion listens to. A `focusin` is not relayed: a frame can be focused programmatically, which is the race. |
| M2: a keystroke into the native field ended the protection | Plain typing into the field no longer stops it; Tab, Escape, a modifier chord, or a key pressed anywhere else does. |
| M3: the live hand-over check never exercised the in-transit needle | The held boot above, released inside the debounce, with the timing asserted; plus `App.pane-search-draft.test.tsx`, which pins the in-transit needle in the frame and the native bar's seed, the flush on the case toggle, the re-send from the draft, and a needle from elsewhere never masked by an old draft. |
| L1: the case reset was edge-triggered | `paneSearchCaseStranded`, a state the grid answers whenever it holds. |
| L2: Search Lab's height ratcheted down on a short pane | `fit()` lifts the height ceiling as well as the width one while it measures. |
| L3: the daemon's recounts raced | A per-workspace count generation that `set`, `toggle` and `close` move; a recount publishes only if its generation is still current, and steps do not move it, so two quick ⌘G presses both land. Its own commit, tested with a backend whose searches finish in an order the test picks. |
| L4: two renders per keystroke | The in-transit needle is a ref and the state only a render trigger, skipped when the needle a bar would be handed does not change: the daemon's answer costs no render (asserted by counting grid renders). |
| L5: "the counter now yields too" | Reworded above. |

Found while applying M3: Search Lab's seed called `field.focus()` on the session's first frame, which
arrives while the native bar is still drawing, so a presenter painting behind the host's clip could
pull the caret out of the bar the user was typing into. The seed now places the caret and takes focus
only when the lab's own document has it; the frame gaining focus takes the caret when the bar is
shown. And readiness is reported from a detached routine: the SDK acknowledges a frame only once its
listener settles, so a held report inside the listener would have held every frame after it.

### Two host defects this surface found

Both were found by the live scenario rather than by a suite, and both are fixed here with a test.

- **A hook behind a short circuit.** `const shown = painted && usePaneSearchPainted(generation)`
  reads well and is a conditionally called hook: the call is skipped on every render where `painted`
  is false, so the first render that flips it adds a hook to the list and React tears the tree down
  mid-commit. The evidence is a blank window and
  `TypeError: Cannot read properties of undefined (reading 'length')` on the first ⌘F of the first
  live run. **`pane-chrome/presenter-slot.tsx` had the same line**, merged in #244: its `painted`
  flips on a selection change, a dropped connection and the grid being hidden, so the order was
  stable there only by luck. Both now read the latch unconditionally and combine afterwards.
- **The terminal takes the caret off the native bar on a fallback.** Removing the failed presenter's
  iframe moves focus to `<body>`, and the focused pane's own caret claim answers that by taking it
  into the terminal's hidden textarea - measured as `document.activeElement` reading `TEXTAREA` while
  the bar sat there holding the user's needle and no caret. The bar's own mount effect has already
  run by then, so it has nothing left to do about it. The host now re-asserts that field for a
  bounded window after a fallback, selecting it by its `role="search"` landmark rather than by a test
  id. A single re-assert was not enough under load, which the three-scenario chain caught.

### One harness lesson worth keeping

`page.type` doubles every character in a real `<input>`: CDP's key-at-a-time path dispatches a
`keyDown` carrying text AND a `char` event, and a text field inserts on both - measured here as
`NNEEEEDDLLEEFFIINNDD` for a ten-character needle. `page.type` is for a TERMINAL, which is a canvas
and consumes the key event itself; a text field takes `insertText`. And a click aimed at a point the
browser hit-tests to something else reports success and does nothing, which is how the first run of
this scenario "retried" a presenter that never came back: every host click here now scrolls its
target into view, asks `elementFromPoint` who is actually there, and notes a fallback rather than
silently pressing the wrong thing.

## Selectable pane chrome presenter (2026-09-19)

Phase B of pane chrome composition, implemented on `feature/plugin-pane-chrome-presenter` (based on
merged main `fde1c35`, which is phase A as [#243](https://github.com/benfriebe/kelpi/pull/243)).
Tested revision: **`1a5fe5d`** (the presenter host `bd9cd3e`, Pane Lab and the scenario `8549556`, the review follow-up `3467866`, the host drag grip `6d70e6e` and presenter-declared drag regions `1a5fe5d`). Full verification battery: `node scripts/verify.mjs --full` **passed unretried at `1a5fe5d` in 25.3 min** (typecheck, root tests 8,228 passed with 1 skipped, shell tests, build bundles, all scenarios hidden 5.8 min, full audit 18.7 min, packaged smoke 69/69) with nothing else running on the machine; the only leak warnings are the three inert workbench-slot ones. Earlier batteries on this branch, kept for the record: `3467866` passed unretried in 25.2 min; the first cut `8549556` passed in a lane that needed the isolated retry (`plugin-pane-chrome`, `plugin-browser-features`, `terminal-scrollback-resize` and `dock-bounce-stop-only` red together once and green alone); and `6d70e6e` **failed**: its scenario lane went red twice on `dock-bounce-stop-only` and `plugin-browser-features` (plus one `plugin-terminal-features` clipboard check) while the owner was actively testing a second Kelpi window on the same machine, with `plugin-pane-chrome` green in both lanes. Both scenarios passed alone minutes later and in the quiet run at `1a5fe5d`, so the failure is attributed to competition for window focus and native input, not to the branch; that attribution is an inference, not a measurement. Two rounds of manual testing by the owner on a private instance found the drag defects recorded in the follow-up table; the third round passed.
bundle with the node_modules already in place; private sandboxes only. Plugin API version stays **1**
and wire generation stays **2**: everything added is additive - a `ROOT_SLOTS` entry, a bundled
feature definition, eleven `ui.*` methods behind one placement grant, and two fields on a frame
nothing was reading yet. `origin/main` was at `fde1c35` when this was written and again when it was
reported, with no parallel change to the pane chrome module, `PaneHeader`, `PaneGrid`, the presenter
hosts or the plugin placements.

| Check | Result |
| --- | --- |
| `pnpm check` | All typechecks pass (protocol, core, daemon, cli, plugin-sdk, client, shell). Root vitest **8,228 passed, 1 skipped** (the existing optional database skip); shell **870 passed**. The new tests add exactly **56** (**8,172** before them, which is phase A's own number): `pane-chrome/presenter` (22: the band rectangle's three-sided ring inset and its short-band floor, the clip path's union and its empty case, the window's failure and painted latches, `retainPaneChromeHeights`, the grip never overlapping the presenter's rectangle at any width and standing down on a band with no room for both, the drag region's clamp, its empty and non-finite refusals and its band containment, the declaration store handing regions back on every path a band goes back on, and the ref minter's per-key stability, list separation, pane scoping and opacity), `features/pane-lab` (29, the shipped example driven through the real presenter host over the real projection and the real per-pane surface), and `plugin-sdk/tests/pane-chrome` (5, the packaged `browser.js` marshalling every call, keeping `ui.focusPane`'s two-argument form, and staying independent of the settings feed). |
| PaneHeader and grid suites | `npx vitest run packages/client/src/grid` **12 files, 208 tests, 0 failed**, byte-for-byte phase A's count, with not one grid test file modified. |
| SDK artifact | `node scripts/verify-plugin-sdk.mjs` passes. Its external view fixture now reads a frame, declares a band from a pane's own rect, presses a control and an item by ref, opens the host's rename field, and asserts at the type level that a control has no `key` and that `renamePane` takes no name. |
| Live acceptance, hidden | `node scripts/scenario.mjs plugin-pane-chrome --window hidden --no-build`: **41/41**, 0 failed, in 26.3 s. The scenario declares `windowPlacement = 'offscreen'`, so a hidden run gives it its own instance at that placement: check 5 drives a real native `WebContentsView`, and `ui-audit/lib/placement.mjs` records that a zero-opacity frame with anything in front of it has its native views' input dropped. |
| The pair, twice | `node scripts/scenario.mjs plugin-pane-chrome plugin-remote --window hidden --no-build` run twice: **41/41 + 13/13** and **41/41 + 13/13**, 0 failed, with the runner's leak post-condition clean both times. |
| The native path is unchanged | `node scripts/scenario.mjs plugin-terminal-geometry plugin-terminal-features --window hidden --no-build`: **31/31** and **59/59**, 0 failed. Nothing declares a band with no presenter selected, so the bundled header, the body rect and every PTY are exactly what they were. |
| Onscreen | `node scripts/scenario.mjs plugin-pane-chrome --window onscreen --no-build`: **41/41**, nine screenshots read, including one of a pane dragged by its title. Reading them caught one presentation defect in the EXAMPLE and nothing in the host: Pane Lab drew another plugin's items on its second line, which a one-line 21 px band clips away, so a narrow pane's header silently lost somebody else's extension point. The items moved to the first line beside the controls and the second line now exists only on a band tall enough to have one. |
| The geometry measurement | Below. |

### The geometry choice, measured

The brief named two shapes. An absolutely positioned iframe per pane cannot be drawn by one view, so
the second is N view instances.

| | One frame over the grid, host-clipped (**chosen**) | One frame per pane |
| --- | --- | --- |
| View instances | **1**, measured live: `document.querySelectorAll('[data-testid="pane-chrome-presenter"] iframe').length === 1` in a six-pane workspace | one per visible pane |
| Plugin attaches, leases, sandboxed documents, feeds | **1** | N |
| Readiness watchdogs and failure latches | **1** | N, coordinated for an all-or-nothing fallback |
| A narrow pane's header can take its neighbours into account | yes, one frame carries them all | no |
| Whole live scenario (attach, 41 checks, two failure-and-retry cycles, a daemon restart, a phone round trip) | **22.1 s hidden / 22.5 s onscreen** | not measured; by construction one attach, one document and one feed per pane |

Chosen: **one frame, host-clipped per pane**. `PaneGrid` mounts one `PluginView` inside its own
container, so the frame's coordinate space is the grid's; each pane's band rectangle travels in the
frame and the host builds a `clip-path` from those same rectangles, which removes the frame from
paint and from hit testing everywhere else. The two costs, both stated in the guide: the frame
carries the band rectangles (the layout the user is already looking at), and the pane-move drag,
which is raised from the bundled header's `onPointerDown`, is unavailable while a presenter draws a
band.

Measured live with a **96 px** declaration (the clamp ceiling) on a focused shell pane and on a web
pane, in the same run:

| Measurement | Before | With a 96 px band |
| --- | --- | --- |
| Header band | 24 px | 96 px |
| Body rect top | y=56 | y=128 (down exactly 72 px, the difference) |
| The shell's own `stty size` | **47** rows | **44** rows at 15 cols |
| Web pane's page hole | `64x708` at y=88 | `64x636` at y=160 (down exactly 72 px) |
| Web pane `data-visible` / `data-overlay-covered` | `true` / `false` | `true` / `false` |
| A click in the page area | n/a | still reaches the pane, page still live |
| Band on a HIDDEN (zoomed-out) pane | n/a | the call is **refused** (the frame does not carry it), the band does not move and no page's `data-visible` changes |

The PTY measurement is the shell's own answer rather than a DOM readout: the scenario echoes a
marker with `stty size` through `kelpi pane send` and reads it back with `kelpi pane capture`, so
what is asserted is what the process inside the pane believes after the SIGWINCH.

### The live acceptance, check by check

`scripts/scenarios/plugin-pane-chrome.mjs`, 27 checks. Pane Lab is the presenter and UI Lab is
installed beside it so there is another plugin's `pane.header` item to activate, another plugin's id
to be absent, and an ordinary plugin frame to call `ui.getWorkbench` and `ui.selectView` from.

- **Selection.** The `pane.chrome` select offers the lab and names its bundled entry
  **"Pane header (bundled)"**; the lab attaches as **one** isolated view for the whole grid and
  reports it has painted. `ui.getWorkbench().slots` lists the placement and `ui.selectView` refuses
  it with "Workbench slot is not registered."
- **Every pane drawn, one withheld.** Every visible pane carries a Pane Lab band with the bundled
  header's content gone (`data-presented="true"`, no `pane-title-…`, no `pane-close-…`, no
  `pane-split-right-…`) while the band itself stays. A six-pane workspace whose shells each wrote a
  40 KiB OSC title overruns the 256 KiB frame: the panes the budget could not carry are counted in
  `withheld` and keep their bundled header in full, which the onscreen shot shows as three Pane Lab
  bands beside three bundled ones.
- **The gestures.** A press on a band focuses that pane; a double click zooms it; the host's
  split-right control activated **by ref** adds a pane through the host's own verb; UI Lab's
  `pane.header` item activated **by ref** reaches UI Lab's backend with the right `paneID` and its
  counter moves; `renamePane` opens the **host's** inline field and the name typed into it reaches
  the daemon; `openPaneMenu` opens the **host's** own pane menu.
- **Withholding.** Neither the sandbox's paths, nor any `/Users/` path, nor the other plugin's id,
  nor the command name behind its item, nor the bundled header's test ids, nor the daemon's pid
  appear anywhere in the presenter's document or in any frame; a pane entry carries no
  `workingDirectory`, `url`, `pid` or `testID`, and an agent carries no session id. A forged ref, an
  invented ref, a cross-pane ref, an item ref used as a control ref and a control ref used as an
  item ref are all refused, with the pane count unchanged.
- **Failure.** `crash('uncaught')` puts the bundled header back on **every** pane in the same
  commit, with every declared band dropped (each header measured back at 24 px) and a failure toast
  reading "Pane header presenter". Settings reports `Failed: …` on the `pane.chrome` row, keeps the
  selection, and **Retry presenter** brings the presenter back. `stall()` then does the same through
  the acknowledgement watchdog.
- **Lifecycle.** Disable, enable and reload each keep the selection and end with the lab drawing.
  A real primary-daemon restart hands every band back while the window is disconnected and the lab
  re-attaches afterwards with nothing latched. A phone window keeps its own header with the lab
  still selected.

Two limits are on the record in the scenario's own notes. The **240-calls-per-second budget breach**
is not pressed live, because driving 240 calls through the frame from CDP measures the harness;
`features/pane-lab.test.ts` owns it. And the **workspace-delete confirmation** is on the ⌘W path
(`closeFocused`, the last pane of a workspace with running agents), not on the header ✕ a presenter
activates: both headers reach the same `act.closePane`, so ratified decision 6 is kept by
inheritance - the presenter draws no dialog of its own and gets exactly the host's behaviour, which
the scenario asserts by counting dialogs inside the presenter frame.

### One contract name had to change

Phase A's `pane-chrome.d.ts` declared the focus call as `focusPane(paneID)`. `ViewAPI['ui']` already
has `focusPane(workspaceID, paneID)`, so intersecting the two would have produced one name with two
overloads and left `browser.js` dispatching on argument count - a plugin that passed one argument by
mistake would silently have called the other verb. The presenter's call is **`focusChromePane`** for
that reason, and only that one: nothing else in the contract collides.


### Phase B review follow-up

An independent review of phase B, plus one finding from the onscreen screenshots, landed the changes
below. Each row names the test that now holds it, because a defect without one is a defect waiting
to come back.

| Found | What it was | Held by |
| --- | --- | --- |
| **H1** Declared bands survived every stand-down | The slot is mounted only while a presenter is selected, so the stand-down that dropped the declarations lived in a render branch that could never run. Choosing the bundled header, disabling or uninstalling the plugin left every pane wearing the band its departed presenter had declared, bundled 24 px header floating inside it, every PTY still sized against it. The declarations now go back in the slot's unmount cleanup. | Scenario: "choosing the bundled header hands every declared band back, and the PTY with it" (the band and the shell's own `stty size` both measured back), and "disable, enable and reload …" measures the band after a disable. |
| **H2** Every carried pane was headerless from selection until the first paint | The header stood down the moment a plugin was selected, so every pane lost its title, close, split and zoom for the plugin's boot, its attach and its first frame - and for the whole 5 s readiness window if the view never painted, which is the case the fallback exists for. The swap now waits for the presenter's own readiness report, per generation. | `pane-chrome/presenter.test.ts` "the window painted latch"; scenario: "no pane is ever headerless while a reloading presenter boots", which samples the reload at ~30 ms and asserts every sample taken before the swap still had a native title. |
| **H3** The terminal find bar was painted over by the band | `PaneSearchOverlay` is `absolute right-2 top-2 z-30` inside a pane wrapper at `zIndex: 1`, which cannot reach past the presenter's frame at 2: covered at the native band, invisible and dead under a declared one. A pane carrying an overlay is now lifted, exactly as a renaming one is. The pane menu is a body-level portal and was never affected; the mirror clip wash lives in the pane BODY, under the band. | Scenario: "the terminal find bar is on top of a declared band, clickable, and counts its matches" - an `elementFromPoint` hit test on the bar under a 96 px band, then a real type and a real match count. |
| **M4** Focus that landed in the iframe was a dead end | The slot grants no chords and the presenter answers none, so after clicking a control every keystroke was swallowed until the user clicked the pane body. The host now hands the caret back to the focused pane on the window blur that moving focus into the frame causes. | Scenario: "the caret goes back to the pane after a click on the presenter's own control", and the find bar check immediately after it, which only opens if ⌘F reaches the host again. |
| **M5** A stale ref replay ran a different command | Refs were row POSITIONS, and a click is always painted from a frame at least one commit old, so a plugin command arriving at the head of the row made a press on Split right run Close. The comments claimed a refusal that did not exist. Tokens are now assigned per (pane, key) and kept for the pane's life. | `pane-chrome/presenter.test.ts` "createPaneChromeRefs" (4 cases); `features/pane-lab.test.ts` "replays a stale ref onto the control it was minted for"; scenario: "a ref painted from an older frame still names the control it was drawn on", which disables UI Lab to shorten the row live. |
| **M6** A band could never be withdrawn once its pane left the frame | Every call for a non-carried pane was refused, the hand-back included. A withdrawal now needs only a pane with a live header, and the host withdraws on its own account for every pane the frame does not carry. | `pane-chrome/presenter.test.ts` "retainPaneChromeHeights"; `features/pane-lab.test.ts` "lets a band be handed back for a pane that has LEFT the frame" and "refuses a hand-back for a pane with no header left at all". |
| **M7** Several scenario checks were vacuous | "Selection retained" and "nothing latched" read Settings controls after the dialog had closed; the web-input check re-read the host's own attribute; the hidden-pane parking pair enumerated web panes before one existed and never re-measured after the unzoom; all three "ref" cases were the same forgery with `#` appended; the fallback's `every` had no length floor; the toast check asserted only presence; `agentShape` was empty on a plain shell. Every one is now an assertion with something behind it. | The scenario itself: Settings rows read with the dialog open, the web click proved by the caret leaving the host document and the focus arriving at the web pane, the parking pair measured before, during and after the zoom, refusals asserted by MESSAGE with UI Lab's counter re-read to prove nothing ran, a `>= 3` floor on the fallback list, the toast's text matched, and the withheld walk over every key of the whole frame. |
| **L8** A failure latch survived switching to bundled | It was cleared in the slot, which unmounts on exactly that move, so the Settings row read `Failed` forever. Cleared in `usePaneChromeSelection`, which the grid calls whatever is selected. | Scenario: "the pane.chrome row reports Bundled once the placement is handed back". |
| **L10** The frame was rebuilt on every grid render | A projection, a `pluginJSON` round trip, a deep freeze and a `JSON.stringify` per render, at pointer rate during a divider drag. The host now compares the projection, form factor and paint decision by identity and returns before building anything when none has moved. | Covered by construction (`PaneGrid` memoises the projection on the facts it is built from); no test asserts the saving, which is stated rather than claimed. |
| **DRAG** The pane-move gesture was lost | Reported as an unavoidable cost of the geometry; it is not, but the first answer was wrong and the user's manual test found it (row below). | See the row below. |
| **Onscreen shot 02** The withheld notice was painted over a pane's title | The lab drew "N panes on the bundled header" as a floating element, and the host clips the frame to the bands - so it landed on whichever band was under it. It is now a chip in the first carried band's own row. | `features/pane-lab.test.ts` "prints the withheld count inside the first carried band, never over it"; the onscreen shot `02-withheld-pane` shows it beside the title rather than on it. |
| **Found by the user's manual test, round two** A 12 px grip at the edge is not where anyone reaches | The routing fix was right and the affordance was not: the user grabbed the header itself, as they would on a bundled pane, and the reserved strip is not where a hand goes. A presenter now declares which parts of its band behave like a title bar (`setPaneDragRegions`, up to eight band-local rectangles, the same idea as Electron's draggable app regions) and the host lays its own transparent surfaces over them; the grip stays as the floor for a presenter that declares nothing. Also in that round: the text highlight the user still saw was the private instance running the OLD installed copy of Pane Lab, which is now a sentence in the example's README and in `plugin-development.md`. | `pane-chrome/presenter.test.ts` "paneChromeDragRegion" (4 cases: clamping, dropping an empty rectangle, refusing a non-number, and never leaving the band) and "the declaration store, bands and regions together" (2); `features/pane-lab.test.ts` "declares a drag region that covers its title and no control or item", "clamps a region that reaches outside the band, and refuses more than eight", "hands its regions back for a pane whose header is still mounted"; scenario: "a drag from the middle of the lab's title moves the pane, in the daemon's own order" (with the drop zone seen mid-drag), "a double click on the title zooms the pane and un-zooms it", "a right click on the title opens the host's own pane menu", "a lab control is still pressable: the declared region does not cover the row", "a region reaching outside the band is clamped to it, and a ninth is refused by message", and "the fallback leaves no drag surface behind". |
| **Found by the user's manual test** Dragging a band selected text and moved no pane | Two defects. Pane Lab's band had no `user-select: none` and did not default its press away, so the browser started a native text selection across the header. And `beginPaneDrag(paneID)` - a presenter saying "this press started a move", with the host taking pointer events off every frame and waiting for the next one - **cannot work**: Chromium settles where a mouse gesture is routed when the button goes DOWN, so a press inside the presenter's iframe keeps every later move and the release inside that iframe's document, and a host acting on a message about the press is acting after the routing was decided. The call is withdrawn; the host now reserves a 12 px grip at the leading edge of every presented band, cut out of the rectangle the presenter is given, and raises the bundled header's own gesture from a press there. | `pane-chrome/presenter.test.ts` "never overlaps the grip, at any width the two have to share" and "gives the header the band when there is no room for both"; `features/pane-lab.test.ts` "starts no text selection from a press on a band, and asks for no drag call"; `plugin-sdk/tests/pane-chrome` "offers no pane-move verb"; scenario: "a press inside the presenter's frame selects nothing and moves no pane" and "a drag from the host's grip moves the pane, and leaves no selection in the frame", the second measured as the daemon's own pane ORDER changing. |
| **Doc nit** | The roadmap said twelve presenter calls and eleven pane chrome methods; `ui.reportPresenterReady` pre-existed and `beginPaneDrag` has since been withdrawn, so ten are new. | The roadmap now says so. |

**Why the first drag check passed against a design a real mouse could not drive**, recorded because
it is a trap for any live check over an iframe: `Input.dispatchMouseEvent` hit-tests every
synthesized event on its own and keeps no per-frame capture, so a CDP pointer teleports between
documents where a real one cannot. Measured here after a real press sequence inside the frame: the
frame saw **0** moves with the button down, the host's gesture armed **false**, the pane moved
**false**, selection **empty**. The cross-document capture itself is therefore NOT reproducible
through this harness and is not asserted; what the scenario asserts is that a press in the frame
selects nothing and moves nothing, and that a press on the host's grip moves the pane, with the drop
zone shown and the daemon's pane order changed.

Two further presentation defects were caught by the checks themselves rather than by the review, and
both are in the EXAMPLE: Pane Lab drew other plugins' items on a second line that a one-line band
clips away (so a narrow pane silently lost somebody else's extension point), and its drag grip
squeezed to zero width on a 131 px pane (so that pane could not be dragged by its header at all).
The items moved to the first row and the grip now has a floor.

### What this phase contains

- `packages/client/src/pane-chrome/`: `presenter.ts` (the frame DTO, the twelve `ui.*` methods, the
  per-call re-validation, the 240-call budget and the window's failure latch), `presenter-slot.tsx`
  (the mount, the band rectangle and clip-path geometry, the two watchdogs and the recovery floor),
  `registry.ts` (where each header publishes its descriptor and its surface, so the frame is
  provably the header that would otherwise have been drawn rather than a second computation of it),
  plus `rect` and the per-key ref minter on the projection, `retainPaneChromeHeights` on the height
  store, the drag regions beside the bands in the same store, and the presenter budgets, the grip's
  width and the drag region clamp on the contract.
- `grid/PaneHeader.tsx` gains `presented` (the band keeps the box and gives up everything it
  painted) and `changes`; `grid/PaneGrid.tsx` builds the projection, decides which headers stand
  down, mounts the slot and lifts a renaming pane above it.
- `plugins/Workbench.tsx` registers the slot and its status row with Retry;
  `features/definitions.ts` adds the bundled `kelpi.pane.chrome` recovery floor;
  `plugins/PluginView.tsx` grants the host and runs the `pane-chrome` feed.
- `plugin-sdk`: `WindowPaneChromeAPI` on `ViewAPI.ui`, the calls in `browser.js`, `rect` and
  `visible` on the frame, and the renamed focus call.
- `examples/plugins/pane-lab/` and `scripts/scenarios/plugin-pane-chrome.mjs`.

## Pane chrome shared model (2026-09-18)

Phase A of pane chrome composition, implemented on `feature/plugin-pane-chrome-model` (based on
merged main `5831fa2`, first cut committed as `e56ce6d`). Tested revision: **`74efce9`** (`e56ce6d` plus the review follow-up). Full verification battery: `node scripts/verify.mjs --full` **passed unretried at `e56ce6d` in 24.6 min and again at `74efce9` in 24.7 min** (typecheck, root tests 8,172 passed with 1 skipped, shell tests, build bundles, all scenarios hidden, full audit, packaged smoke 69/69); the only leak warnings are the three inert workbench-slot ones.
The worktree was bootstrapped from the verified vendor bundle at the same revision
(`vendor-engine.test.ts` 20/20) with the node_modules already in place; private sandboxes only.
Plugin API version stays **1** and wire generation stays **2**: the protocol changes are the
additive `pane.chrome` entry in `PLUGIN_PLACEMENTS` and the container refusal that comes with it.
The placement validates in a manifest, has no bundled default, no `ROOT_SLOTS` entry and no
Settings row, so nothing can be selected into it, and a container cannot declare it at all. No
presenter is mounted in this phase.

An independent review of the first cut found seven rules stated one way and implemented another,
and two cleanups; all nine are in the tree this record measures. They are listed under
[Review follow-up](#review-follow-up) below and in
[the guide](plugin-ui.md#review-follow-up).

| Check | Result |
| --- | --- |
| `pnpm check` | All typechecks pass (protocol, core, daemon, cli, plugin-sdk, client, shell). Root vitest **8,172 passed, 1 skipped** (the existing optional database skip); shell **870 passed**. The new tests add exactly **51** (**8,121** before them): `pane-chrome/contract` (12), `model` (8), `surface` (10), `height` (12), `projection` (8, including a 200-pane workspace of maximal titles that really does overrun the budget), plus one `protocol/plugins` case for the container refusal. |
| PaneHeader and grid suites | `npx vitest run packages/client/src/grid` **12 files, 208 tests, 0 failed**, byte-for-byte the base tree's count, with not one test file modified. |
| SDK artifact | `node scripts/verify-plugin-sdk.mjs` passes with `pane-chrome.d.ts` in the published `files`: browser types, Node-only backend types and runtime imports all check. `pane-chrome.typecheck.ts` asserts the withheld list at the type level (no `command`, no `testID`, no `pluginID`, no absolute `workingDirectory`, no `agentSessionID`, no page `url`, no name on `renamePane`, and neither a control's `key` nor an item's `id` - both are addressed by opaque ref). |
| Geometry and web panes, hidden | `node scripts/scenario.mjs plugin-terminal-geometry plugin-terminal-features web-pane-comes-back-after-hide --window hidden`: **31/31**, **59/59** and **8/8**, 0 failed, run again unchanged after the review follow-up. The terminal still measures 132x47 in a 1048x708 body and the web pane's native view still lands at `753,88 525x706`, which is what "nothing declares a height, so nothing moved" means in numbers. `web-batch-pickup` is a UI-audit step rather than a scenario (and a pre-existing failure of that battery), so the nearest web-pane scenario was run in its place. |
| Header fidelity, onscreen | A temporary capture scenario built the same three-pane grid (a labelled shell pane, a second shell pane, a web pane) on the base tree and on this one at `--window onscreen`, dumping each header's `outerHTML` with pane ids normalised. **All three headers are byte-identical across the two runs** (10,405 bytes compared) and the three header boxes are identical (`264x24`, `529x24`, `264x24` at y=32). The screenshot pair differs in **684 of 4,198,400 pixels (0.016%)**, all of them inside one 140x9 CSS-pixel box in the status footer: the live system stats, which read `26% / 59% / 4.45` in the first run and `17% / 58% / 4.22` in the second. Nothing in the pane-header band differs at all. |
| Parking measurement | Below. |

### The parking measurement (ratified decision 5)

A temporary `setPaneChromeHeight` hook was exposed on `globalThis`, a scenario declared **96 px**
(the clamp ceiling) on a live web pane, and the shell's own placement line was the instrument,
because a native `WebContentsView` is composited by the window and a screenshot of the hole shows
nothing either way. **9/9 checks.** The hook has been removed.

| Measurement | Before | With a 96 px band |
| --- | --- | --- |
| Header box | `529x24` at y=32 | `529x96` at y=32 |
| Body box | y=56, h=740 | y=128, h=668 (down exactly 72 px) |
| Page hole (DOM) | `529x708` at y=88 | `529x636` at y=160 |
| Native view | `753,88 525x706`, owner `main` | `753,160 525x634`, owner `main`, reason `moved` |
| Park transitions | n/a | **0 parks, 1 re-attach** |
| `data-visible` / `data-overlay-covered` | `true` / `false` | `true` / `false` |
| Band settled | n/a | 2 ms from the declaration to the painted 96 px |
| Click in the page area | n/a | still focuses the pane, view still in the window |
| Withdrawing the declaration | n/a | back to `529x24` and `753,88 525x706` |

The page never parked. The band and the page hole are **adjacent, not overlapping** (the hole
begins where the band ends), so the enrolled rect never intersected the pane's hole and
`overlayCovers` never reported a cover; the shell moved the view down in a single `moved`
placement rather than parking and re-attaching it. The measurement was taken before the review's
visibility gate and still holds: the measured pane was on screen throughout, so the gate returns
exactly what it returned, and the change can only ever remove a registration. The registration costs one overlay entry and
one re-render of the window's web panes per band change, and buys the frames between the band
growing and the shell following it, which is the window in which the new chrome would otherwise be
sliced by a live page. **Decision 5's fallback - web panes keeping the native header in phase one -
is not needed, and the frame does not have to say so per pane.**

### What this phase contains

- `packages/client/src/pane-chrome/`: `contract.ts` (vocabulary, budgets, the height clamp, the
  parking predicate), `model.ts` (the per-pane descriptor and the private run-target table, plus
  the display strings and both width ladders moved unchanged out of `PaneHeader.tsx`),
  `surface.ts` (one write path, every call re-resolved against a fresh model), `height.ts` (the
  per-pane band store and the parking enrolment), `projection.ts` (the bounded frame), `index.ts`,
  and five test files.
- `grid/PaneHeader.tsx` draws from the descriptor and acts through the surface, and re-exports the
  moved functions so every existing import still resolves. `grid/PaneGrid.tsx` reads the band store
  once for the whole grid and lays each pane's body out under that pane's own band.
- `packages/plugin-sdk/pane-chrome.d.ts` plus its typecheck: types only, exported from `index.d.ts`
  and deliberately **not** on `ViewAPI.ui`.
- One defect closed on the way: the two new grid props were primary-window only, which
  `App.remote-grid-parity.test.tsx` (#144/#216) refuses. Rather than listing them as gaps they were
  wired into `RemoteWorkspaceView` too, which already resolves and runs `pane.header` contributions
  through its own `usePluginCommands`. The third new prop, `workspaceID`, went into both mounts for
  the same reason.

### Review follow-up

Nine changes on top of `e56ce6d`, each with the test that would have caught it:

| Finding | What it was | Now |
| --- | --- | --- |
| Hidden pane parks a visible one | The band enrolled in the overlay registry unconditionally, and `PaneGrid` keeps a hidden pane mounted at its last rect. Two web panes declaring a band with one zoomed put the hidden one's band inside the visible one's page hole and parked the page being looked at, for the length of the zoom. | `paneChromeParks` takes `visible`, `PaneGrid` passes each pane's own visibility, and a band nobody can see registers nothing. `contract.test.ts` covers the predicate, `height.test.tsx` the hook across a zoom in and out. |
| The frame's ref was the command id | A control's `key` and an item's `id` were published verbatim, and for another plugin's contribution both are `<pluginID>.<name>` - the owner's namespace and the command's name, which the header and the docs both list as withheld. | The frame carries a per-frame, pane-scoped `ref`; the mapping back is a private table that leaves with the frame. A recursive key-and-value scan in `projection.test.ts` asserts no `example.board` string and no `key` field survives, and that a ref from another pane or an invented one resolves to nothing. |
| Controls had no activation path | `runItem` resolved `descriptor.items` only, so `copy`, `edit`, `refresh`, both splits, the globe, the ✕ and every plugin `pane.header` command button were published with no call that could press them. | `activatePaneControl(paneID, ref)` in the SDK and `surface.activateRef` behind it, resolved against the frame's table and then re-resolved against a fresh model. Two calls rather than one, so a control ref cannot reach an item or the reverse. |
| Declarations were never withdrawn | The store only ever grew on a closed pane; a workspace switched away from and back would re-apply the stale band on the first frame, resizing a live PTY. | Every pane withdraws on unmount (`usePaneChromeWithdrawal`), and the store is emptied when the grid changes workspace or goes (`usePaneChromeScope`, wired in both grid mounts). Both unit-tested. |
| Containers could declare `pane.chrome` | The refusal list named the interaction placements and `settings.window` and stopped there. | Refused, with the test beside the `settings.window` one. |
| The store and the clamp disagreed | The store refused a negative declaration while `contract.ts` documented it as 0, so what -40 meant depended on which you read. | One rule: `null` withdraws, negative is 0, non-finite is refused and the previous band stands. `setPaneChromeHeight` in the SDK takes `number | null`, so withdrawal is in the contract. |
| The budget cut was not a prefix | `continue` let a smaller later pane be carried after a bigger one was dropped, while the frame promised "the panes that fit, in order, and a count of the rest". | `break`, `withheld` counts the dropped pane and everything after it, and a test with a wide pane between narrow ones proves it. |
| Items resolved twice per pane per render | Both grid mounts asked `resolveContributionItems` separately for the chips and for the descriptors, and `PaneGrid` calls those accessors on every render, divider drags included. | One `usePaneHeaderContributions` cache keyed on the resolver's own identity, so it cannot outlive the facts it resolved from. |
| The contributions box had two sources | Presence came from the rendered node, the count from `items.length`. | Both from the items. An empty list is no box and no charge, which is what the host's own renderer already did with one. |

Not established here: physical devices; the full UI audit battery; and phase B (a selectable
`pane.chrome` presenter, its fallback and watchdog, and a Pane Lab example), which is not started.

## Lane hygiene: phone remote-workspace flake and the remembered-place leak (2026-09-18)

The runner's leak post-condition ([#205](https://github.com/benfriebe/kelpi/issues/205)) and the
lane's share of the phone flake ([#235](https://github.com/benfriebe/kelpi/issues/235)), implemented
on `fix/lane-phone-flakes`, based on merged main `b4a966a` and shipped as
[#240](https://github.com/benfriebe/kelpi/pull/240). Tested revision: **`2b46ba0`** (the lane fixes `165230b` plus the review follow-up `2b46ba0`; `pnpm check` on the final tree: root vitest **8,121 passed, 1 skipped** including the new harness suite, shell **870 passed**; both scenario chains green with only the three inert workbench-slot warnings).
This branch is lane-only. It changes eight harness files and no product file:
`scripts/ui-audit/lib/workbench.mjs`, and the `plugin-browser-features`, `plugin-chrome-features`,
`plugin-document-features`, `plugin-terminal-features`, `plugin-interaction-presenters`,
`plugin-settings-presenter` and `plugin-remote` scenarios. Plugin API version stays **1** and wire
protocol generation stays **2**. The product fix for #235 shipped separately in
[#238](https://github.com/benfriebe/kelpi/pull/238) and is already in the `b4a966a` this branch sits
on; what is left here is the shared `phoneToLanding` retry (renamed `phoneToRoot` when the phone
rebuild replaced the landing page with two roots) with its recorder note and bounded rounds,
the cleanup ordering in four scenarios, two private helper copies replaced by the shared one, and
the analysis of the three inert workbench-slot warnings below. Private sandboxes only, never the
user's daemon; the vendored engine bundle was verified first (`pnpm vitest run vendor-engine`, 20
passing) and the four bundles were rebuilt from this tree before any scenario ran, so `--no-build`
below always drove the source under test. The per-scenario check counts recorded below were taken
before the rebase and so predate the named renderer-error check #238 added to every scenario; the
totals a scenario reports on `b4a966a` are higher by that check.

### #235, reached independently here and fixed in #238

This lane's investigation arrived at the same diagnosis as #238 ("Notify the pane registry when a
plugin terminal's presentation changes, not on every render, and make a renderer exception a named
scenario failure", merged 2026-09-17, closing #235), by its own route, and is recorded as
corroboration rather than as work this branch does.

What the lane saw. Ten lone runs of `plugin-terminal-features` at `f9c8598` were **0 of 10 green**,
eight of them in the #235 shape (`click: no element matches [data-testid="phone-view-toggle"]`,
`Phone layout renderer did not attach`, `Remote terminal has no phone key bar`). The failure
diagnostics said the same thing from the other side: in every red run `failure-diagnostics.json`
recorded `host.text` as the empty string, `host.terminals` as `[]`, and every pane's renderer as
`unavailable: evalInFrame: no iframe matches [data-testid="plugin-view-<paneID>"] iframe`, i.e. no
body at all rather than one pane that had not finished mounting. The four PTYs behind those panes
were still alive in the same reading, so nothing about the daemon or the processes was involved.

The mechanism the lane traced. `features/TerminalFeaturePane.tsx` builds the terminal props fresh on
every render, so `PluginView`'s effect on `[props.terminal]` was keyed on "this rendered again"
rather than on "the presentation moved", and `notifyTerminalPanes()` went out unconditionally,
bumping the version every `useSyncExternalStore` reader of `terminal/pane-registry.ts` had
snapshotted. The reader that closes the loop is the take-size-control read
[#231](https://github.com/benfriebe/kelpi/pull/231) added to `phone/PhoneShell.tsx`, an ANCESTOR of
the pane (it renders `PhoneRemoteWorkspace`, which renders `TerminalFeaturePane` with no memo
between them), so each announcement re-rendered the pane and the re-rendered pane announced again,
until React cut the cycle off at fifty nested updates and the throw took the window down to a blank
page. `terminal/PhoneKeyBar.tsx` reads the same registry but is a sibling of the grid, which is why
the desktop and the split grid never showed this. Load is not the cause and only decides how many
turns of the crank land in one commit cascade, which is why the rate reads as one run in five on an
idle machine and as eight in ten here. #238 keyed the effect on the presentation's value and gated
the `terminal-metrics` announcement on the cell height moving; nothing on this branch touches that
code or its tests.

The before and after counts below are evidence that this gate works, not a measurement of the
merged tree: the after runs were taken on this branch when it still carried its own equivalent
of #238's guard, and the rebase dropped that in favour of the shipped one.

| Check | Command | Result |
| --- | --- | --- |
| Reproduction, before any fix | `node scripts/scenario.mjs plugin-terminal-features --no-build --window hidden`, ten runs at `f9c8598` | **0 of 10 green.** Eight reds have the #235 shape: `click: no element matches [data-testid="phone-view-toggle"]` (runs 1, 3, 8, 9), `Phone layout renderer did not attach` (runs 4, 10) and `Remote terminal has no phone key bar` (runs 6, 7), each 31.2 to 36.4 s and 44 or 45 checks of 46 or 47. The other two (runs 2 and 5) passed the phone section whole and failed a clipboard check instead, at 57/58 in 18.2 and 22.5 s: `cleared selection cannot copy a stale cached value` and `remote platform Copy resolves the remote renderer selection`. Those two are a separate, pre-existing shape. |
| After the gate, on this branch's own copy of it | `node scripts/scenario.mjs plugin-terminal-features --no-build --window hidden`, ten runs, then ten more | **Zero reds of the #235 shape in 20 runs**, and the second block of ten was **10 of 10 green at 58/58**, 17.3 to 18.6 s. The first block was 9 of 10: its run 8 failed the same pre-existing clipboard check the before-block's run 5 did (`remote platform Copy resolves the remote renderer selection`, 57/58 at 22.8 s), having passed the whole phone section. That shape is independent of the #235 fix, reproduces identically either side of it, and belongs with [#207](https://github.com/benfriebe/kelpi/issues/207)'s family rather than here. |

### The remembered-place leak in `plugin-document-features`

`phone/place.ts` remembers one `{host, workspaceID}` in `kelpi.phone.last-place`, and the only
gesture that forgets it is a tap on the Hosts button, which needs the shell mounted (the viewport
still narrow) and the host it names still present. When the tap does not land, the runner prints
`scenario plugin-document-features leaked: the phone's remembered place is still set
({"host":"configured:DocumentRemote", ...})` and the next phone scenario pays for it: in every run
recorded here where the warning appeared, `plugin-remote` then went red at **10/12** on `the phone
host picker includes the plugin workspace`, because its phone opened on a remote host
`plugin-document-features` had already shut down. That is #205's shape exactly, and it is what the
post-condition exists to name.

Two scenario faults, no product defect. The host does offer the gesture while a remote host is
configured, and the scenario's own body proves it on the runs that pass.

**The tap was being spent on a sheet.** `scripts/ui-audit/lib/workbench.mjs` tapped
`phone-open-landing` once and then waited five seconds for the landing page. The button sits in the
top-left corner of the phone header, and a phone sheet is a `fixed inset-0` overlay whose scrim
covers that corner (`phone/ui.tsx`: the scrim is what "tap outside" hits), so a scenario that
arrives with a sheet still on screen spends its one tap closing the sheet and none on the button.
Measured, not supposed: in one instrumented chain run of four, `document.elementFromPoint` at the
button's own centre answered `phone-pane-sheet-scrim` with `phone-pane-sheet` still in the DOM;
after the tap the sheet was gone, the button was the hit-test target again, the shell was still on
the pane screen and the place was still set. `phoneToLanding` now does up to three rounds of "wait
for the button, tap it, wait for the landing page", re-checking on each round the two states that
mean the work is already done. A person whose tap dismissed a sheet taps again. Waiting for the
button to be the hit-test target INSTEAD of tapping would deadlock on this very case, since nothing
else in a cleanup path closes that sheet.

**And the cleanup could never have caught it.** `plugin-document-features`'s `finally` restored the
config (dropping `DocumentRemote` out of the navigation), cleared the device metrics (unmounting
the shell) and only then called `phoneToLanding`, which by that point could only no-op. It is now
the first statement in the block, before the config restore, before the widening and before
`remoteDaemon.stop()`, which is the order the comment there now states and the reason for each
step.

How often it was: **3 of 8** multi-scenario runs at this revision left the place set (one of two
`plugin-document-features plugin-remote` chains, one of four instrumented chains, and the
four-scenario run), each costing about 4.5 s of scenario time, which is the one five-second ceiling
expiring. The same scenario alone left it set in **0 of 6** runs, which is why it reads as a flake
rather than as the ordering fault it is.

| Check | Command | Result |
| --- | --- | --- |
| The chain, four times | `node scripts/scenario.mjs plugin-document-features plugin-remote --window hidden --no-build` | **4 of 4 with no remembered-place warning**, `plugin-document-features` 28/28 in 7.9 to 8.1 s (the leaking runs took 12.8 to 13.1 s) and `plugin-remote` 12/12 every time. The only warning left is the workbench slot below. |
| The four named scenarios | `node scripts/scenario.mjs plugin-terminal-features plugin-document-features plugin-terminal-geometry plugin-remote --window hidden --no-build` | **58/58 + 28/28 + 30/30 + 12/12, all green.** Three leak warnings, all of them the workbench-slot one below: `plugin-terminal-features` and `plugin-terminal-geometry` on `terminal` naming `example.terminal-lab.terminal`, `plugin-document-features` on `document.markdown` naming `example.document-lab.editor`, each in a stopped remote daemon's store. No remembered-place warning, no viewport, focus, overlay, workspace or web-pane warning. Before the fixes the same command left `plugin-document-features` leaking the place and `plugin-remote` red at 10/12. |
| Full verification battery | `node scripts/verify.mjs --full` | **Passed at `165230b` in 25.1 min and again at `2b46ba0` in 24.8 min, no component retried either time**: typecheck, root tests, shell tests, build bundles, all scenarios (hidden, 5.4 min), full audit (18.7 min) and the packaged smoke (69/69). No remembered-place warning; the only leak warnings are the three inert workbench-slot ones. |

### Review follow-up (same day)

An independent review of the lane work asked for three things, all applied here. `phoneToLanding`
now takes a `note` callback and every one of its thirteen call sites passes its recorder's, so a
first tap that is always eaten shows up in the run's notes instead of being absorbed silently; its
rounds are 5 s then 2 s then 2 s under a 12 s cap, so the worst case rises from about 10 s (main's
single round of a 5 s button settle plus a 5 s landing settle) to the 12 s cap, paid only by a
cleanup whose button never appears. The byte-identical private copies of the pre-fix helper in
`plugin-settings-presenter.mjs` and `plugin-interaction-presenters.mjs` are gone, both now importing
the shared one; those two tapped through their own hit-tested `clickHost`, so a Hosts button covered
by a sheet used to THROW out of the cleanup and redden the run, and now costs a second tap and a
note. The browser, terminal and chrome feature scenarios restored the config before going home, the
same hazard the document scenario's comment describes, and a second review round found
`plugin-remote` doing it too, which matters most there because that is the scenario the leak
reddens; the landing call is now the first step of every phone scenario's cleanup, and the document
scenario's comment says what was unique to it (this was the one that ran after the widening, on a
host its own body had already stopped and restarted).

That second round also corrected the note and pinned the helper. The count was of ROUNDS, so a
button that painted at 6 s and then took one successful tap reported "2 taps ... drawn over the
Hosts button": wrong count, and a cause it had not observed. It counts `page.click` calls now,
writes nothing below two, and names the scrim as the known case this guards rather than as
something it saw. `scripts/ui-audit/lib/workbench.test.mjs` holds both halves down against a fake
page and a fake clock, so neither can drift without a red: a late button with one tap writes
nothing, an eaten first tap writes a note saying two, a button that never paints gives up in 9 s
having tapped nothing, and a phone that eats every tap stops exactly at the 12 s cap with its last
round clamped. It is in the `harness` vitest project beside the other lib suites.

Re-verified on the review tree: `node scripts/scenario.mjs plugin-terminal-features --no-build
--window hidden` **10 of 10 green at 58/58**, 17.3 to 17.8 s, no clipboard red this time; the
four-scenario chain **58/58 + 28/28 + 30/30 + 12/12** with the same three workbench-slot warnings
and nothing else; and the four scenarios this follow-up edited but the chain above did not run,
`node scripts/scenario.mjs plugin-chrome-features plugin-settings-presenter
plugin-interaction-presenters plugin-browser-features --window hidden --no-build`, **34/34 + 34/34 +
51/51 + 66/66 with zero leak warnings**. No run printed the new multi-tap note, so the first tap
landed in all of them.

After the second round, on the rebase onto `b4a966a` (lane only; the product fix is main's, from
[#238](https://github.com/benfriebe/kelpi/pull/238)): the harness suites **10 files, 122 passing**,
which is the new `workbench.test.mjs` and the nine that were there; `node scripts/scenario.mjs
plugin-document-features plugin-remote --window hidden` **29/29 + 13/13 green**, no
remembered-place warning, the workbench slot the only one left; and `node scripts/scenario.mjs
plugin-terminal-features --window hidden --no-build` **59/59 green**. That last run is the first to
print the note this branch added, from the in-body tap: `the phone took 2 taps to reach its landing
page`. A tap really was eaten there, the retry recovered it, and the run stayed green and said so,
which before this branch would have been a silent remembered-place leak handed to whatever ran
next.

### The remaining workbench-slot warnings are left as they are

`plugin-terminal-features` and `plugin-terminal-geometry` both end with `cleanup: a stopped
daemon's store still holds terminal=example.terminal-lab.terminal`, the runner reports the same
fact as a leak, and `plugin-document-features` has the identical one for `document.markdown`. None
of the three is a reorder away. The key is `kelpi.workbench.v1:<remote daemonID>` in the PRIMARY
window's storage, written when a scenario picks a plugin renderer for a REMOTE pane, and the only
two surfaces that can write it back are that pane's own renderer picker and Settings ▸ Plugins,
both of which act on the daemon whose workspace the window is looking at
(`scripts/ui-audit/lib/workbench.mjs` header). By the time any of those `finally` blocks reaches
its `restoreBundledSlots` the window has navigated back to the local shell and the remote host's
config line has been removed, so silencing the warning means re-selecting the remote host and
workspace during cleanup and driving Settings a second time against it: a new multi-step sequence
with its own settle ceilings in the path that runs after a failure, not a reordering of steps that
are already there. The warning names a store nothing can read again, since that sandbox is stopped
and deleted on the way out, so all three are left in place and reported.

## Selectable notification presenter (2026-09-13)

Issue [#194](https://github.com/benfriebe/kelpi/issues/194), implemented on
`feature/plugin-notification-presenter`, stacked on `fix/runner-daemon-handle` ([#213](https://github.com/benfriebe/kelpi/pull/213), itself on main `2f5e728`). Tested revision: **`90bb534`** (the unit suites, SDK checks and the scenario runs in the table were taken on the pre-rebase tree `e5e2744`, whose product code is byte-identical; the last row was taken on `90bb534`). Same bootstrapped worktree; private sandboxes only, never the user's
daemon. The placement and the one new presenter call are additive: plugin API version stays **1**
and wire protocol generation stays **2**.

The notification stack becomes its own placement, `interaction.notifications`, rather than a field
filled in on `interaction.prompts`: a prompts presenter written against a field documented as always
empty would swallow every notice the moment the host started filling it, and a modal frame and a
corner box cannot honestly be the same frame. The host keeps the corner rect, the overlay
registration, the 10 second expiry, result validation and the recovery floor; the presenter declares
only its box height, which the host clamps.

| Check | Result |
| --- | --- |
| `pnpm check` | All typechecks pass. Root vitest **7,934 passed, 1 skipped** (the existing optional database skip); shell **870 passed**. New coverage: the notifications projection, the cross-placement `respondInteraction` refusal, the host-owned expiry drop, the acknowledgement arming on an added notice, the bounded frame and the box-height call and its two ceilings in `interaction/presenter.test.ts`; the corner box, its rect-not-modal registration, the unpainted empty frame, the declared-and-clamped height, the declaration dropped when the placement changes hands, the fallback under the same request ids and the phone floor in `interaction/InteractionHost.test.tsx`; eight Interaction Lab notification cases driving the shipped `notifications.js` through the real presenter host in `features/interaction-lab.test.ts`; and the third placement added to `surface.test.ts`, `Workbench.test.tsx`, `registry.test.ts`, `registration.test.tsx`, `protocol/src/plugins.test.ts` and the SDK's `interaction.test.ts`. |
| SDK artifact | `node scripts/verify-plugin-sdk.mjs` and `pnpm --filter @kelpi/plugin-sdk test:package` pass; the external fixture now settles a notice and declares a box height against the published types. |
| Manifest | `node packages/cli/dist/kelpi.js plugin validate examples/plugins/interaction-lab` passes: 9 files, `example.interaction-lab.notifications` declared for `interaction.notifications`. |
| `plugin-interaction-presenters`, hidden | **44/44** (`docs/audit/scenarios/2026-09-13T07-50-06-223Z`, local artifact, after the review fixes), up from 34 checks. |
| `plugin-interaction-presenters`, onscreen | **44/44** (`2026-09-13T07-23-54-088Z`); all six screenshots inspected by eye and described below. |
| Paired with `plugin-remote` | **44/44 + 12/12** twice (`2026-09-13T07-51-31-685Z` and `2026-09-13T07-52-49-854Z`, local artifacts, after the review fixes), proving no residual sandbox state. |
| After stacking on #213 | `node scripts/scenario.mjs plugin-interaction-presenters plugin-remote plugin-settings-presenter --window hidden` at `90bb534`: **51/51 + 12/12 + 34/34** with no leak warning (`2026-09-13T08-19-32-234Z`, local artifact). The 51 checks are the 44 above plus #213's daemon restart arm as check 11, extended so all three lab presenters must re-attach and the notifications selection must be retained across the restart. |
| Full verification battery | `node scripts/verify.mjs --full` at `4377290` | **passed in 24.4 min with no component retried**: typecheck, root tests, shell tests, build bundles, all scenarios (hidden, 5.6 min), full audit (18.0 min) and the packaged smoke (69/69). Three non-fatal leak warnings, identical to the #213 battery at `59cbba2` and so pre-existing: `plugin-document-features` leaves the phone's remembered place set, and `plugin-terminal-features` and `plugin-terminal-geometry` leave the terminal slot naming the lab view in the store of a second daemon they have already stopped. |
| Onscreen after stacking | `node scripts/scenario.mjs plugin-interaction-presenters --window onscreen --no-build` at `4377290`: **51/51** (`2026-09-13T08-48-49-496Z`, local artifact); all seven screenshots inspected by eye, the seventh being the window after its daemon restart with the marker printed exactly once in the new shell, the fresh dialog settled with `confirm`, the title bar reading connected and no toast, dialog or palette on screen. |
| Live geometry | Measured in the real window, not asserted from a class: the presenter's first frame drew at `right 12, bottom 40, width 360` against a 1280x820 viewport - the bundled stack's own rect - a one-line notice measured 61 px, and a declared 100000 px clamped to 200 px with one notice up (the per-notice ceiling) and to 369 px with two (45% of that window). The expiry settled null after 9,998 ms. |

What the onscreen screenshots show: the lab's corner stack badged "UI Lab" with its Acknowledge
button in the bottom-right while UI Lab still reads "Waiting…" and no bundled card is anywhere
(03); the bundled dialog re-presenting the same request after the prompts crash with both failure
toasts beside it rather than instead of it (04); Settings with the third select ("Interaction Lab
notifications") and three presenter status rows, the prompts one reading "Failed: …" with **Retry
presenter** (05); and the idle window with an empty corner, which is the notifications frame not
being painted at all (06). The palette and prompt shots (01, 02) are unchanged.

Scenario defects found and fixed while writing the acceptance, both in the harness rather than the
product: the notifications status row was read after Settings had already closed, so the retained
selection came back null; and the palette-crash arm typed its query once, so a keystroke that did
not reach the field inside the frame produced no frame for the armed crash to ride and the check
reported a presenter that never crashed (twice in seven hidden runs, with the diagnostic showing
the lab palette still painted). The type is retried now, as `openPaletteOn` already retries ⌘P. One
product affordance was added for the acceptance: the bundled notification card carries
`data-request-id`, as the bundled dialog always has, so "the same notice, re-presented after a
failure" is checkable from the DOM instead of guessed from a message that could have been raised
again.

Independent review, applied before the commit. Four findings, all fixed with tests that fail on
the pre-fix code:

- **The frame cap was reachable and the code said it was not.** The option limits are CHARACTER
  limits and JSON expands a control character to six bytes, so one maximal notice serializes to
  77,449 bytes and a four-notice frame to 309,957, past the 256 KiB `pluginJSON` cap (measured).
  An oversized frame with live work in it FAILED the placement, so one plugin's notifications could
  latch the user's chosen presenter out, raise a toast and leave **Retry presenter** re-failing
  until the notices expired. The projection is now bounded: it carries the notices that fit in
  visible order and counts the rest in `queued`, and a withheld notice keeps its id and its clock,
  cannot be answered by a presenter that was not shown it, and arrives in a later frame. The new
  unit case raises four maximal notices and proves the frame delivers, the presenter is not
  latched, and the withheld one arrives once a carried one is settled.
- **The declared box height outlived its presenter.** It survived a crash and Retry, a reload and a
  different selection, so the next view's first painted frame drew at the dead one's height. The
  slot now clears it on a generation change and on a stand-down. The lab also declared a measured
  zero from its first hidden empty frame, which replaced the host's 96 px per notice default; it
  declares nothing for an empty stack now, and both are tested.
- **A declaration could claim the corner.** A presenter is a plugin and can raise its own
  notification every ten seconds, so a declared height alone could hold a transparent,
  click-swallowing, pane-parking rect over the corner, including over the native toast stack that
  shares `z-40` and carries the failure toast. The clamp is now the smaller of 45% of the window
  and 200 px per visible notice; the ceiling and the reason are stated in the UI guide and in the
  SDK comment.
- **Scenario flake.** The clamp block reused one notice across two measurements, a declaration and
  a settle, all inside that notice's ten seconds, so a slow settle expired it and the following
  crash check went red. The block now dismisses its own notices and the crash arm raises a fresh
  one, and the scenario's `finally` clears every remaining notification and toast from the corner
  so nothing leaks into the next scenario.

Recorded limits: daemon disconnect and reconnect is pressed by check 11, which this branch takes from
[#213](https://github.com/benfriebe/kelpi/pull/213) and extends to the notifications presenter; the call budget breach is covered by unit
tests only; phone checks use emulation; physical devices are not covered. The full verification
battery and the packaged smoke for this branch are the lead's to run.
## Daemon disconnect coverage (2026-09-13)

Issue [#199](https://github.com/benfriebe/kelpi/issues/199), implemented on
`fix/runner-daemon-handle` (based on merged main `2f5e728`). Tested revision: **`a98aa3f`**. Private sandboxes only; no product code changed, so plugin API version and wire protocol
are untouched.

The scenario runner now hands a scenario `t.daemon`, the sandbox's own daemon with `stop()`,
`start()` and `restart()` (`scripts/ui-audit/lib/stack.mjs` ▸ `restartableDaemon`,
`scripts/ui-audit/README.md` ▸ The daemon handle). A restart reuses the sandbox's run dir, ports,
database and token, so the daemon that comes back is the same identity at the same address and the
window's reconnect is the behaviour under test. Both presenter scenarios gained an arm that stops
the PRIMARY daemon under a live window, which is what recovery-floor rule 3 exists for and what
both scenarios previously recorded as a limit.

| Check | Command | Result |
| --- | --- | --- |
| Typecheck and tests | `pnpm check` | All typechecks pass. Root vitest **7,915 passed, 1 skipped** (511 files, the existing optional database skip); shell **870 passed**. |
| Interaction presenters, hidden, built | `node scripts/scenario.mjs plugin-interaction-presenters --window hidden` | **41/41** (`docs/audit/scenarios/2026-09-13T07-41-37-934Z`, local artifact), up from 34/34 before the arm. |
| Settings presenter, hidden | `node scripts/scenario.mjs plugin-settings-presenter --window hidden --no-build` | **34/34** (`2026-09-13T07-42-43-361Z`), up from 30/30 before the arm. |
| Interaction presenters, onscreen | `node scripts/scenario.mjs plugin-interaction-presenters --window onscreen --no-build` | **41/41** (`2026-09-13T07-43-28-392Z`); all six screenshots inspected. |
| Settings presenter, onscreen | `node scripts/scenario.mjs plugin-settings-presenter --window onscreen --no-build` | **34/34** (`2026-09-13T07-44-20-507Z`); all five screenshots inspected. |
| Nothing leaks into the next scenario | `node scripts/scenario.mjs plugin-interaction-presenters plugin-remote plugin-settings-presenter --window hidden --no-build` | **41/41 + 12/12 + 34/34** with **zero** leak warnings (`2026-09-13T07-45-07-147Z`). |
| Scenarios after a restart still pass | `node scripts/scenario.mjs plugin-interaction-presenters plugin-settings-presenter plugin-authoring terminal-copy-paste-chords plugin-terminal-features --window hidden --no-build` | **41/41 + 34/34 + 25/25 + 14/14 + 58/58**, one leak warning (`2026-09-13T07-46-32-004Z`): `plugin-terminal-features` leaving its terminal workbench slot selected, which is pre-existing and reproduces identically in a control chain of `plugin-authoring plugin-terminal-features` with no restart in it. |
| Full verification battery | `node scripts/verify.mjs --full` at `59cbba2` | **passed in 24.0 min with no component retried**: typecheck, root tests, shell tests, build bundles, all scenarios (hidden, 5.2 min), full audit (18.0 min) and the packaged smoke (69/69). |

A restart is a whole-instance event, which is why the chain above is part of the gate: `scenario.mjs`
runs every scenario of a run in one instance, so the restart kills every PTY any earlier scenario
made, and a generation that ends in SIGKILL also loses `persistence.close()` and the run files. The
rule that follows is in the README: put a restart arm late in a scenario, and never let a later step
lean on a pane created before it.

What the two arms assert. `plugin-interaction-presenters` check 10 restarts the daemon under a live
palette session drawn by the lab and a dialog queued behind it: the window leaves `connected` and
comes back to it (the assertion is "not connected", and every run recorded here read
`reconnecting`); while it is down every `data-interaction-presenter` reads `bundled`, no
failure toast appears, no placement latches and both selections are retained; both presenters
re-attach and report they have painted; the palette session is kept or dropped but activates
nothing (the pane set is identical either side); the queued request leaves no pending prompt on the
surface, nothing queued behind it and no dialog drawn under any id; a prompt raised after the
reconnect is presented by the lab and settles with its action; and a shell pane takes input again
with the pre-restart marker reading exactly zero afterwards, which is the reading that fails if
buffered pre-restart input is ever replayed into the new shell. `plugin-settings-presenter` check 11 restarts it with the
dialog open on Appearance and a half-typed draft: the bundled dialog takes the same section still
holding the draft, the presenter comes back with the draft and the section, nothing latches, and
both the Kelpi and ghostty config files are byte-identical across the restart with no key written
twice.

Two things measured rather than assumed, both recorded in the scenario headers. A plugin view's
iframe is destroyed and rebuilt on a disconnect (`PluginView`'s main effect depends on the
connection), and its `pagehide` fires about 30 ms into the restart, so a queued prompt's promise
cannot be watched resolving inside the frame that raised it and nothing read out of that frame
afterwards can fail; the arm claims only what the host can answer and keeps the frame readings in
its detail as an observation. And the window is disconnected for well under a second in an idle
sandbox, so the disconnected state is recorded with a `MutationObserver` installed before the
restart rather than polled for afterwards.

The runner's handle also proves what it restarted. `kelpid start --foreground` probes first and,
finding a live daemon, prints "already running" and exits 0, so a stop that silently failed would
leave a healthz check satisfied by the survivor and every later pid and generation assertion
passing on a restart that never happened. `start()` therefore refuses a launcher that has already
exited and then calls `assertSandboxDaemon`, which pings the control port and compares the pid.
Negative control on this tree: with a daemon started behind the handle's back, `start()` refuses
with `WRONG DAEMON on 127.0.0.1:<port>: ping answered by pid 7700, but this harness spawned pid
7705`.

### The shutdown stall this exposed ([#212](https://github.com/benfriebe/kelpi/issues/212))

A restart is bimodal: the daemon either stops in 12 to 14 ms or takes 8002 to 8005 ms and is
SIGKILLed by `startDaemon`'s SIGTERM window. Measured over every run of this branch: nine of
fourteen `plugin-interaction-presenters` runs stalled and five did not; all nine
`plugin-settings-presenter` runs stopped in 11 to 13 ms; five standalone probes covering shell
PTYs, plugin backends, reloads and disable/enable stopped in 8 to 19 ms.

This is a daemon bug and not the runner's handle. `ws/server.ts` ▸ `stop()` closes the WebSockets
it tracks (its `sockets` set holds WebSockets only) and then awaits `closeAsync`, which calls
`server.close()` with no `closeIdleConnections()` or `closeAllConnections()`, so the renderer's
keep-alive HTTP sockets hold the listener open; `boot/compose.ts` sits in `ws.stop()` until the
SIGKILL. Because `persistence.flush()` and `pty.killAll()` run before `ws.stop()`, what the kill
skips is `persistence.close()`, `clearRunFiles(paths)` and the final `kelpid stopped` log line.

Evidence taken on 2026-09-13, both from `plugin-interaction-presenters`, one stalling run and one
not:

- **The kill lands inside the shutdown.** The stalling run's replaced daemon never logged
  `kelpid stopped`: its output goes straight from the last running line to the next daemon's
  `kelpid listening` banner. The fast runs log it. The scenario now records this either way, so
  the reason for a slow stop is in the run's own notes.
- **`lsof -p <daemon pid> -a -i -P -n` immediately before the restart** (temporary instrumentation,
  not kept): the stalling run held three listeners and **six** ESTABLISHED sockets on the HTTP
  port, three of them at freshly allocated ephemeral ports (the plugin-asset fetches that had just
  rebuilt the presenter views); the fast run held **five**, none of them recent.

Not established: one idle keep-alive socket from a plain `fetch` against a bare sandbox daemon did
NOT reproduce the stall (stop stayed at 5 to 8 ms), so which socket population actually holds
`server.close()` open is #212's to pin down rather than this branch's. No daemon code was changed
here; `lastStopMs` / `lastStartMs` and the shutdown-line note exist so the next reader can tell a
hung shutdown from a slow machine.

**Fixed (#212, 2026-09-14).** The population the note above left
open is a connection whose RESPONSE is still in flight, not an idle one. Node 19 and later already
sweep genuinely idle keep-alive connections inside `close()` itself, which is why the plain `fetch`
probe never reproduced the stall; what that sweep deliberately spares is a fetch the peer stopped
reading, such as an abandoned `/plugin-assets/...` request left behind when a plugin view is
rebuilt. An upgraded socket is a second hole: Node drops it from the list behind
`closeIdleConnections()` and `closeAllConnections()` while still counting it as an open connection.
`ws/server.ts` ▸ `closeAsync` now calls `server.closeIdleConnections()` the moment the listener
closes and, after a 250 ms grace, `server.closeAllConnections()` plus a destroy of every accepted
socket (collected from the server's own `connection` event), so it always resolves; the WebSocket
goodbye path is unchanged. `packages/daemon/src/ws/server.test.ts` pins all three populations: one
idle keep-alive socket and one carrying a 4 MB response the client never drains, and, in a second
case, a hand-rolled upgrade whose client never answers the goodbye (the only one the raw-socket
destroy reaches). Each asserts `stop()` resolves inside two seconds and reports that timeout rather
than hanging the suite when the sweep it covers is removed. Measured live:
five runs of `node scripts/scenario.mjs plugin-interaction-presenters plugin-settings-presenter
--window hidden`, **51/51 + 34/34 every time**, ten restarts in all, `lastStopMs` of **13, 9, 13,
10, 13, 10, 20, 10, 14 and 10 ms** with every replaced daemon logging `kelpid stopped`, against nine
of fourteen interaction runs at the 8 s cap before. `pnpm check` passes: all typechecks, root vitest
**7,935 passed, 1 skipped** (511 files, the same optional database skip), shell **870 passed**.

Shipped as [#218](https://github.com/benfriebe/kelpi/pull/218) from `fix/daemon-close-idle-connections`. Tested revision
**`ec8a928`** (the fix `2a82f8c`, the upgraded-socket test and per-listener socket set `6c93d7b`,
and the unconditional bound with outcome-independent tests `ec8a928`; `server.test.ts` 25/25, root
vitest **7,936 passed, 1 skipped**). `node scripts/verify.mjs --full` at `ec8a928` **passed in 24.0 min
with no component retried** (all scenarios hidden 5.3 min, full audit 17.8 min, packaged smoke
69/69), and at `2a82f8c` before the amendments in 24.9 min, also unretried; the lane's two daemon
restarts stopped in 14 and 10 ms. The three leak warnings are the pre-existing ones recorded for
#213 and #214.

Not established here: physical devices; the phone form factor for either arm (a phone is granted
no presenter at all, so rule 3 has nothing to do there that the phone's own rule has not already
done); the 240-calls-per-second budget breach, which remains a unit test.

## Settings Lab and live acceptance (2026-09-12)

Phase 3 of full Settings presentation, implemented on `feature/plugin-settings-lab` (based on
the presenter branch at `39ab84b`). Tested revision: **`c4001f3`**. Same bootstrapped worktree;
private sandboxes only. Retained onscreen screenshots are in
[the Settings evidence directory](audit/plugin-settings/README.md).

| Check | Result at `c4001f3` |
| --- | --- |
| `pnpm check` | All typechecks pass. Root vitest **7,904 passed, 1 skipped** (the existing optional database skip); shell **868 passed**. New suite `features/settings-lab.test.ts` (25 tests) drives the shipped views through the real presenter host and surface; the host fixes below carry regression tests proven against the pre-fix code. The fidelity suites and the `SettingsOverlay` snapshots pass unmodified. |
| SDK artifact | `pnpm --filter @kelpi/plugin-sdk test:package` and `node scripts/verify-plugin-sdk.mjs` pass. |
| `plugin-settings-presenter`, hidden, built | **30/30** (`docs/audit/scenarios/2026-09-12T13-38-49-704Z`, local artifact); 30/30 again in the four-scenario gate run after the final host and example fixes. |
| `plugin-settings-presenter`, onscreen | **30/30** (`2026-09-12T13-39-35-869Z`); all four screenshots inspected and retained. |
| Paired with `plugin-remote` | **30/30 + 12/12** twice (`2026-09-12T13-40-35-296Z`, `2026-09-12T13-41-20-494Z`), proving no residual sandbox state. |
| Settings audit steps, hidden | The fourteen `settings-*`, `keybinding-record` and `phone-settings-sheet` steps: **15 steps, 98 assertions, 0 failed, 0 step errors**. |
| Regression gates, hidden | `plugin-ui-services` 30/30, `plugin-workbench` 22/22, `plugin-interaction-presenters` 34/34. |
| Host defects found by acceptance | A section a presenter routed to was never published back to it: the frame was rebuilt in a microtask that read the pre-commit window state and was dropped as unchanged, so the presenter kept drawing the previous section and a route could never arm the acknowledgement watchdog. Fixed by letting the surface own the requested section and refreshing the host on a routed change, with presenter and overlay tests that fail on the pre-fix code. The presenter frame and the native remainder also split the dialog evenly whatever they held; the remainder now sizes to its content. |
| Independent review | One Opus review of the example. Applied before `c4001f3`: accessible names on switches, commits and resets; clamped or snapped drafts reflected back into the control on change and blur; local refusal notes pruned per frame; per-frame control attributes; coalesced slider and number drafts; the README's crash claim corrected in both labs. Its tests were verified with negative controls. |

### Full verification battery at `c4001f3`

`node scripts/verify.mjs --full` on the Settings Lab branch (which contains the contracts and
presenter phases) passed in 27.1 minutes: typecheck, root tests, shell tests and bundle build
passed; the scenario lane passed on the battery's isolated retry (`dock-bounce-stop-only`,
`plugin-chrome-features`, `plugin-document-features`, `plugin-terminal-features` and
`workspace-switch-keeps-the-caret` red under the battery, green alone; `plugin-settings-presenter`
and `plugin-interaction-presenters` passed in the battery's own run); the full UI audit completed
with **132 steps, 1,653 assertions, 6 failed, 4 step errors, 113 need eyes**, the pre-existing
`web-batch-pickup`, `appearance-system-stats`, `agent-start`, `agent-lifecycle`,
`footer-git-stats`, `sidebar-remaining` and `workspace-edges` findings tracked as issues #192 to
#205, with every `settings-*` and `phone-settings-sheet` step green; the packaged smoke
repackaged and passed **61 checks**.

Recorded limits: the call budget breach is covered by unit tests only; phone checks use
emulation; physical devices are not covered. Daemon disconnect and reconnect was not pressed
by the scenario at this revision; it was added later and is recorded in
[daemon disconnect coverage](#daemon-disconnect-coverage-2026-09-13).

## Selectable Settings presenter (2026-09-12)

Phase 2 of full Settings presentation, implemented on `feature/plugin-settings-presenter`
(based on main `49efde6`). Tested revision: **`d52f6c2`**. Same bootstrapped worktree; private
sandboxes only. The placement is additive; plugin API version and wire protocol are unchanged.

| Check | Result at `d52f6c2` |
| --- | --- |
| `pnpm check` | All typechecks pass. Root vitest **7,875 passed, 1 skipped** (the existing optional database skip); shell **868 passed**. New suites: `settings/presenter.test.ts`, `SettingsOverlay.presenter.test.tsx`, `AppearanceTab.projected.test.tsx`, `plugin-sdk/tests/settings.test.ts`, `settings.typecheck.ts`, plus new cases in `PluginView.ui.test.tsx`, `Workbench.test.tsx`, `registry.test.ts`, `registration.test.tsx`, `redaction.test.ts`, `sections.test.ts`, `surface.test.ts`, `protocol/src/plugins.test.ts`, and daemon `settings/service.test.ts` and `ws.test.ts`. The fidelity suites and the `SettingsOverlay` snapshots pass unmodified. |
| SDK artifact | `pnpm --filter @kelpi/plugin-sdk test:package` and `node scripts/verify-plugin-sdk.mjs` pass; the external fixture reads a projection, routes, drafts, commits and closes, and proves no write target exists on the published types. |
| Settings audit steps, hidden | The fourteen `settings-*`, `keybinding-record` and `phone-settings-sheet` steps: **15 steps, 98 assertions, 0 failed, 0 step errors** (`--only`, local artifact). |
| Settings audit steps, onscreen | `settings-open`, `settings-tab-general`, `settings-tab-appearance`, `settings-tab-workspaces`, `settings-close`: **6 steps, 28 assertions, 0 failed**; the General, Appearance and Workspaces screenshots were inspected and match the previous rendering. |
| Scenario gates, hidden | `plugin-ui-services` 30/30, `plugin-workbench` 22/22, `plugin-interaction-presenters` 34/34, `plugin-authoring` 25/25, `plugin-extensions` 23/23 alone (it fails in a five-scenario sequence after `plugin-workbench`, tracked as issue #201 on main), `plugin-chrome-features` 34/34 alone. |
| Independent review | One adversarial Opus review of the working tree. Applied before `d52f6c2`: a config-line injection through a newline in a projected text field (refused in both client funnels and in the daemon for general, ghostty, profile and remote-daemon values, with tests that the file stays byte-identical); General and Workspaces declared as sections with host-drawn remainders so the bind-error and compatibility notes and footers survive a presenter; `resetField` routed through resolution; slider `step` enforced; the presenter slot's painted flag and modal-peer baseline made structural; disabled-field, undeliverable-frame, bundled-DOM-equality and Appearance behaviour tests; watchdog wording aligned with the field-set rule. |

No plugin Settings presenter is exercised live in this phase: the Settings Lab example and its
scenario are phase 3, and the full verification battery and packaged smoke for this branch are
scheduled with it. Physical devices are not covered.

## Shared settings contracts (2026-09-12)

Phase 1 of full Settings presentation, implemented on `feature/plugin-settings-contracts`
(based on the Interaction Lab branch at `900627e`). Tested revision: **`bc73a3d`**. The worktree
was bootstrapped from the verified vendor bundle at the same revision (`vendor-engine.test.ts`
20/20) with a frozen-lockfile install; private sandboxes only. No plugin API and no protocol
change in this phase.

| Check | Result at `bc73a3d` |
| --- | --- |
| `pnpm check` | All typechecks pass. Root vitest **7,815 passed, 1 skipped** (the existing optional database skip); shell **868 passed**. New suites: `settings/contract`, `sections`, `surface`, `redaction`, `FieldRenderer` tests, plus surface-routed cases in `SettingsOverlay.test.tsx` and a guard that every rail tab draws a panel. `settings-parity`, `settings-density`, `settings-low-fidelity`, `roundtrip`, `tabs` and the byte-identical `SettingsOverlay.phone` snapshots pass unmodified. |
| Settings audit steps, hidden | `settings-open`, `settings-tab-general`, `-appearance`, `-labels`, `-profiles`, `-keybindings`, `-web`, `-workspaces`, `keybinding-record`, `settings-close`, `settings-tcp-state`, `settings-repositories`, `settings-live-apply`, `phone-settings-sheet`: **15 steps, 98 assertions, 0 failed, 0 step errors** (`--only`, local artifact). |
| Settings audit steps, onscreen | `settings-open`, `settings-tab-general`, `settings-tab-workspaces`, `settings-tcp-state`, `settings-close`: **6 steps, 32 assertions, 0 failed**; the General and Workspaces screenshots were inspected and match the previous rendering. |
| Scenario gates, hidden | `plugin-ui-services` 30/30, `plugin-workbench` 22/22, `plugin-interaction-presenters` 34/34, `plugin-authoring` 25/25, `plugin-chrome-features` 34/34 alone; `plugin-extensions` 23/23 alone and after `plugin-authoring` on this tree and on the base tree (one earlier five-scenario run had it at 4/5 on the new-workspace sheet, not reproduced in three reruns). |
| Independent review | One Opus review of the working tree. Applied before `bc73a3d`: the tabs now commit through the surface only (the first draft had a second write path in the renderer), the renderer draws held drafts and errors, reconciliation runs from the settings broadcast rather than a render, the TCP caption is composed from a structured status so no OS error text is projected, the snapshot cache key includes the disabled state, number drafts keep the old parseInt leniency, and the rail-versus-panel guard test. The review confirmed the copied captions are byte-identical to the originals. |

### Full verification battery at `bc73a3d`

`node scripts/verify.mjs --full` on the Settings contracts branch passed in 25.1 minutes:
typecheck, root tests, shell tests and bundle build passed; the scenario lane passed on the
battery's isolated retry (`plugin-document-features`, `plugin-terminal-features` and
`workspace-switch-keeps-the-caret` red under the battery, green alone, the known
load-sensitive set); the full UI audit completed with **132 steps, 1,653 assertions, 5 failed,
4 step errors, 113 need eyes**, the same pre-existing `web-batch-pickup`, `appearance-system-stats`,
`agent-start`, `agent-lifecycle`, `footer-git-stats`, `sidebar-remaining` and `workspace-edges`
findings recorded for the earlier branches and every `settings-*` and `phone-settings-sheet`
step green; the packaged smoke repackaged and passed **61 checks**.

Not established here: physical devices. Phase 2 (a selectable `settings.window` presenter)
and phase 3 (Settings Lab) are not started.

## Interaction Lab and live acceptance (2026-09-12)

Step 3 of the palette and shared-prompt phase, implemented on `feature/plugin-interaction-lab`
(based on the presenters branch at `b292d53`). Tested revision: **`54ef523`**. Same bootstrapped
worktree; private sandboxes only. Retained onscreen screenshots are in
[the interaction evidence directory](audit/plugin-interaction/README.md).

| Check | Result at `54ef523` |
| --- | --- |
| `pnpm check` | All typechecks pass. Root vitest **7,702 passed, 1 skipped** (the existing optional database skip); shell **868 passed**. New suite `features/interaction-lab.test.ts` (15 tests) drives the shipped views through the real presenter host and surface. |
| SDK artifact | `pnpm --filter @kelpi/plugin-sdk test:package` and `node scripts/verify-plugin-sdk.mjs` pass. |
| `plugin-interaction-presenters`, hidden, built | **34/34** in the twelve-scenario gate run (`docs/audit/scenarios/2026-09-12T06-06-43-007Z`, local artifact), and 34/34 in two solo hidden runs and two paired runs with `plugin-remote` after the cleanup fix below. |
| `plugin-interaction-presenters`, onscreen | **34/34** (`2026-09-12T06-19-25-771Z`); all five screenshots inspected, four retained. |
| Regression gates, hidden | `plugin-ui-services` 30/30, `confirm-dialog-keys` 10/10, `plugin-workbench` 22/22, `plugin-preview-shortcuts` 6/6, `recover-interface-keeps-web-panes` 8/8, `workspace-switch-keeps-the-caret` 14/14, `web-pane-comes-back-after-hide` 7/7, `sidebar-swap` 11/11, `plugin-extensions` 23/23, `plugin-authoring` 25/25; `plugin-chrome-features` 34/34 alone; `plugin-remote` **12/12** alone and after the presenter scenario (`2026-09-12T06-18-11-971Z`, `2026-09-12T06-18-39-966Z`). The gate run before the cleanup fix had `plugin-remote` at 10/12 after the presenter scenario, because that scenario left the phone's remembered place set; its cleanup now returns the phone shell to its landing page, restores the bundled views for both placements, clears emulation and returns to the starting workspace. |
| Independent review | One Opus review of the working tree. Applied before `54ef523`: the failure screenshot note and gating, the stall arm asserting the acknowledgement watchdog message, the live "(bundled)" label check, an aim-checked notification click, wider `covers`, quick-pick arrow navigation matching the bundled presenter, and stale comments about toast modal presence. |

Recorded limits: phone checks use emulation; physical devices are not covered; selectable
notification presentation is not part of this phase. Daemon disconnect and reconnect was not
pressed by the scenario at this revision, because the runner exposed no primary-daemon handle;
both were added later and are recorded in
[daemon disconnect coverage](#daemon-disconnect-coverage-2026-09-13).

### Full verification battery at `54ef523`

`node scripts/verify.mjs --full` on the Interaction Lab branch (which contains the contracts and
presenters steps) passed in 25.7 minutes:

| Component | Result |
| --- | --- |
| Typecheck, root tests, shell tests, bundle build | Passed. |
| Scenarios (all, hidden) | Passed on the battery's isolated retry. Four scenarios were red under the battery and green alone: `plugin-chrome-features`, `plugin-document-features`, `plugin-terminal-features`, `workspace-switch-keeps-the-caret`, the same load-sensitive set recorded for the geometry branch. `plugin-interaction-presenters` and `plugin-remote` passed in the battery's own run. |
| Full UI audit (hidden) | Completed: **132 steps, 1,653 assertions, 5 failed, 4 step errors, 113 need eyes**. The failures and step errors are the pre-existing `web-batch-pickup`, `appearance-system-stats`, `agent-start`, `agent-lifecycle`, `footer-git-stats`, `sidebar-remaining` and `workspace-edges` findings already recorded for the geometry branch; the Settings, palette, prompt, phone and web steps passed. |
| Packaged smoke | Repackaged and passed **61 checks**. |

The battery's scenario lane ran with only a read-only planning agent active on the machine;
its audit ran while two implementation agents executed unit suites in a sibling worktree.

## Selectable interaction presenters (2026-09-12)

Step 2 of the palette and shared-prompt phase, implemented on
`feature/plugin-interaction-presenters` (based on the contracts branch at `a0fd497`).
Tested revision: **`c841f3a`**. Same bootstrapped worktree as step 1; private sandboxes only.

| Check | Result at `c841f3a` |
| --- | --- |
| `pnpm check` | All typechecks pass. Root vitest **7,684 passed, 1 skipped** (the existing optional database skip); shell **868 passed**. New suites: `interaction/presenter.test.ts`, the presenter cases in `InteractionHost.test.tsx`, `PaletteHost.test.tsx`, `surface.test.ts`, `Workbench.test.tsx` (the `ui.selectView` refusal), `registry.test.ts`, `registration.test.tsx`, `PluginView.ui.test.tsx` (grant, refusal, feed, matched acknowledgement), `plugin-sdk/tests/interaction.test.ts`, `protocol/src/plugins.test.ts`. |
| SDK artifact | `pnpm --filter @kelpi/plugin-sdk test:package` and `node scripts/verify-plugin-sdk.mjs` pass; the external fixture reads a snapshot, reports readiness, sets a palette query, answers a quick pick, and proves `owner.pluginID` does not exist on the published types. |
| Scenario gates, hidden, built | `plugin-ui-services` 30/30, `confirm-dialog-keys` 10/10, `plugin-workbench` 22/22, `plugin-preview-shortcuts` 6/6, `plugin-remote` 12/12, `recover-interface-keeps-web-panes` 8/8, `workspace-switch-keeps-the-caret` 14/14, `web-pane-comes-back-after-hide` 7/7, `sidebar-swap` 11/11, `plugin-extensions` 23/23, `plugin-authoring` 25/25 (`docs/audit/scenarios/2026-09-12T04-37-58-568Z`, local artifact); `plugin-chrome-features` **34/34** alone. |
| Independent review | One adversarial Opus review of the working tree. Applied before `c841f3a`: an undeliverable frame now fails the presenter outright instead of arming a watchdog the acknowledgement cleared; notifications stay bundled in this release (the corner geometry had no page parking and no definite height); Escape dismisses a presenter-drawn palette host-side; palette focus containment yields to Settings and other native modal peers; acknowledgements count only for the outstanding frame; the `ui.selectView` refusal and the slot listing are asserted; a non-failure fallback reports that the bundled presenter draws. |

No plugin presenter is exercised live in this step: the Interaction Lab example and its
scenario are step 3, and the full verification battery, packaged smoke and onscreen
inspection for this branch are scheduled with it. Phone keeps the bundled presenters.

## Shared interaction contracts (2026-09-12)

Step 1 of the palette and shared-prompt phase, implemented on
`feature/plugin-interaction-contracts` (based on the terminal geometry branch at `44292eb`).
Tested revision: **`cacbdae`**. The worktree was bootstrapped from the geometry worktree's
verified vendor bundle at the same revision (`vendor-engine.test.ts` 20/20) with a
frozen-lockfile install. Private sandboxes only.

| Check | Result at `cacbdae` |
| --- | --- |
| `pnpm check` | All typechecks pass. Root vitest **7,640 passed, 1 skipped** (the existing optional database skip); shell **868 passed**. New suites: `packages/client/src/interaction` (60 tests), `features/palette-source.test.ts` (8), the moved UI service and host tests, and `App.palette-jump` "runs a confirmed command exactly once" unchanged. |
| Scenario gates, hidden, built | `plugin-ui-services` 30/30, `confirm-dialog-keys` 10/10, `plugin-preview-shortcuts` 6/6, `plugin-workbench` 22/22, `plugin-remote` 12/12, `recover-interface-keeps-web-panes` 8/8, `workspace-switch-keeps-the-caret` 14/14, `web-pane-comes-back-after-hide` 7/7, `sidebar-swap` 11/11, `plugin-extensions` 23/23, `plugin-authoring` 25/25 (`docs/audit/scenarios/2026-09-12T03-23-58-989Z`, local artifact). |
| `plugin-chrome-features` | **34/34** alone and after `confirm-dialog-keys`; **33/34** when it follows `plugin-ui-services` in the same sandbox ("clicking a contributed status item executes its declared command"). The base tree `44292eb` fails that check in the same order, so it is a pre-existing interaction between the two scenarios' UI Lab state, not a change on this branch. It is recorded here for the next agent rather than fixed. |
| Independent review | One Opus review of the working tree. Its findings were applied before `cacbdae`: palette rows now republish on plugin contribution changes while open (a liveness regression in the first draft), focus restore refuses the document body, the unused store toggle was removed, and dead exports and stale references were cleaned up. |

Not established here: the full verification battery, the packaged smoke and onscreen
inspection for this branch, scheduled with step 2 (selectable presenters); phone emulation
beyond the existing scenarios; physical devices.

## Terminal SDK geometry parity (2026-09-12)

Implemented on `feature/plugin-terminal-geometry`, stacked on `docs/plugin-roadmap` (`03192d1`,
which is main `ab9be92` plus the documentation review). Tested revision: **`fe671ed`**
(`888b116` contract and bridge, `fe671ed` Terminal Lab and live acceptance). The worktree was
bootstrapped fresh: the vendored engine bundle rebuilt from tracked source and the tracked WASM
(SHA-256 `7de61fbc80d6e2a2ea74c241e22f41eca77ca2fd5a7885acd1e2789b4e49233f`), frozen-lockfile
install, and `vendor-engine.test.ts` **20/20** before any change. Node 24.15.0, pnpm 10.28.1,
macOS arm64. Private sandboxes only; the installed Kelpi was not touched.

| Check | Result at `fe671ed` |
| --- | --- |
| `pnpm check` | All typechecks pass. Root vitest **7,601 passed, 1 skipped** (the existing optional database skip); shell **868 passed**. |
| Focused suites | `packages/client/src/plugins`, `packages/plugin-sdk/tests`, `packages/client/src/features`: 548 tests pass, including the new bridge transition, SDK validation, per-runtime ownership and Terminal Lab mirror tests. |
| SDK artifact | `pnpm --filter @kelpi/plugin-sdk test:package` and `node scripts/verify-plugin-sdk.mjs` pass; the external fixture type-checks `TerminalGrid`, replay `grid`, presentation `ownsSize`, and rejects `grid` on an output frame. |
| `plugin-terminal-geometry`, hidden, built | **30/30** in 5.4 s (`docs/audit/scenarios/2026-09-12T02-03-24-527Z`, local artifact). |
| `plugin-terminal-geometry`, onscreen | **30/30** in 6.7 s (`2026-09-12T02-04-01-214Z`). All five screenshots inspected; three retained in [the terminal evidence directory](audit/plugin-terminals/README.md#replay-geometry-and-size-ownership-2026-09-12) with the owner-width capture. |
| `terminal-mirrors-owner-grid`, hidden | **15/15**: the bundled renderer's behaviour is unchanged. |
| `plugin-terminal-features`, hidden | **58/58** in 17.3 s run alone (`2026-09-12T02-04-44-478Z`). A first run concurrent with the full `pnpm check` scored 56/58: the two platform Copy and paste chord checks, which need window focus, failed while the shell tests were launching Electron beside it. Nothing in this branch touches those paths. |
| Independent review | Two Opus reviews (contract/bridge; Terminal Lab/scenario) found no behavioural defects. Their test-gap, vacuous-check, `covers`, `overflow: clip` and wording findings were applied before `fe671ed`. |

The geometry scenario proves, through the public contract only: an owning renderer fits its
measured box; a 40x12 owner letterboxes the emulator top-left with the long line wrapped at
the owner's 40th column on three rows and equal to `kelpi pane capture`; a mirroring renderer
keeps reporting its measurement while the PTY stays at the owner's grid; a 120x30 owner in a
900px window is clipped with `overflow: clip` on both axes and no re-wrap; a click inside the
letterbox reports the mirrored grid's cell (`ESC[<0;5;3M`) to the process; hidden/revealed and
bundled/SDK renderer swaps keep the same process and re-establish the mirror; taking size
control clears the mirror and the PTY follows the window's measurement; owner disconnect hands
sizing to the window without the chip and a fresh owner mirrors again; a disposed session
refuses to resize or write; and an embedded remote workspace mirrors its own daemon's owner
while the local pane does not. The PTY proof reads the fixture's `stdout.columns` rather than
`tput cols`, and the remote and local halves are asserted in sequence; the scenario header
records both.

### Full verification battery at `fe671ed`

`node scripts/verify.mjs --full` ran for 25.7 minutes. Its per-component results:

| Component | Result |
| --- | --- |
| Typecheck, root tests, shell tests, bundle build | Passed. |
| Scenarios (all, hidden) | The lane failed twice by the battery's own rule. Five scenarios failed under the battery and were retried alone: `plugin-document-features`, `plugin-remote`, `plugin-terminal-features` and `workspace-switch-keeps-the-caret` passed on that retry; `plugin-chrome-features` failed once more (a Settings tab button not found in time) and then passed **34/34** when rerun alone afterwards. The battery ran while two implementation agents executed test suites in a sibling worktree, which is the load these focus- and timing-sensitive checks are known to fail under. No failed check is on the terminal renderer or plugin bridge surface. |
| Full UI audit (hidden) | Completed: **132 steps, 1,653 assertions, 6 failed, 4 step errors, 113 need eyes**. The failures sit in `web-batch-pickup`, `appearance-system-stats`, `agent-start`, `agent-lifecycle`, `footer-git-stats`, `sidebar-remaining` and `workspace-edges`, the same pane-header, agent-status and sidebar steps the [initial full-audit findings](#initial-full-audit-findings) already record as full-run failures that pass in isolation. |
| Packaged smoke | Repackaged and passed **61 checks**. |

An isolated repeat of those seven audit steps (`--only`, hidden: 8 steps, 130 assertions)
left two failures, both repeated onscreen: `web-batch-pickup` "a web pane exists", which is
a `--only` provisioning artifact (the step expects an earlier step's web pane) rather than the
full run's assertion; and `agent-lifecycle` "with the app active, the 600 ms dwell clears the
focused pane", which fails because [PR #182](https://github.com/benfriebe/kelpi/pull/182) moved
the dwell to arm on focus rather than on a status change and did not update this step, which
raises a status on an already focused pane. That mismatch is on `main` and is unrelated to this
branch; it needs either an audit-step update or a product decision. Hidden-window screenshots
were not used as visual evidence.

Not established here: physical devices, and phone emulation beyond the existing
`plugin-terminal-features` phone section and the audit's phone steps.

## Documentation and handoff refresh (2026-09-12)

The documentation branch `docs/plugin-roadmap` was rebased onto merged main `ab9be92`
for [PR #164](https://github.com/benfriebe/kelpi/pull/164). The [handoff](plugin-handoff.md)
records the current worktree/PR, newer native fixes, source entrypoints, setup and acceptance
for the next agent. Source review found that native replay geometry still stops at the plugin
bridge; the terminal guides now describe this limitation and the roadmap prioritizes it.
Palette/prompt presentation remains proposed and unimplemented.

Focused validation on the rebased worktree used Node 24.15.0 and pnpm 10.28.1:

| Check | Result and scope |
| --- | --- |
| Fresh worktree bootstrap | Rebuilt the ignored Ghostty bundle from tracked source and WASM in a unique temporary directory, then installed the checkout with the frozen lockfile. No other worktree's generated bundle or `node_modules` was reused. |
| Embedded engine identity | Both vendor bundles and the installed client's embedded WASM match the tracked 423,289-byte binary, SHA-256 `7de61fbc80d6e2a2ea74c241e22f41eca77ca2fd5a7885acd1e2789b4e49233f`. |
| Vendor regression checks | `pnpm exec vitest run packages/client/src/terminal/vendor-engine.test.ts`: **20/20 pass**. |
| Application builds | Daemon, CLI, client and shell builds pass from that worktree. No app was launched or installed over the user's current Kelpi. |
| SDK artifact | `pnpm --filter @kelpi/plugin-sdk test:package` passes: packed public files, external browser and Node-only type consumers, and runtime imports. No registry publication. |
| Documentation | **437 local links**, **20 repository links/anchors** mapped to the checkout, and **79 Markdown tables** checked across **41 documents**. Setup shell syntax passes; the built CLI's global help includes all plugin command groups. |

The vendor build emitted the four previously documented Bun/`fs/promises` declaration
diagnostics and completed successfully; that is not a clean upstream typecheck claim.
Initial installation warned about daemon CLI links before its bundle existed, and the client
build reported chunk-size warnings. Subsequent app builds and the focused vendor checks passed.

Logs remain local in the docs worktree: `out/handoff-vendor-bootstrap.log`,
`out/handoff-vendor-hash-check.log`, `out/handoff-vendor-tests.log`,
`out/handoff-{daemon,cli,client,shell}-build.log`, `out/handoff-sdk-package.log` and
`out/documentation-link-check.json`. These are not committed evidence artifacts.

The previously reported **8,369 tests** and **70 hidden checks** belong to the authoring review
through `0fe093d`. The newer main changes through PR #185 have their own PR histories; no
aggregate full-suite, live-scenario, packaged-app or physical-device result for `ab9be92`
is established by this documentation update. Existing evidence files retain their revisions.

## Plugin packages, recovery and authoring (2026-09-10)

Implemented in `out/worktrees/plugin-packaging` from main `7ba942a`, with packaging,
revision recovery and authoring workflow as three dependent PR layers. The table below
records the pre-review baseline at `fbfe204`. The
[development guide](plugin-development.md) covers external projects, templates, private
instances, live editing and Settings version selection.

| Gate | Result | Evidence |
| --- | --- | --- |
| Complete checks | All typechecks; **8,357 tests** pass (7,489 root + 868 shell). One existing optional database test skipped. | [Summary](audit/plugin-authoring/summary.json) |
| Independent packaging layer | All typechecks and **828** tests pass at `cafd51d`. Includes packing/installing the actual SDK into an external browser/Node-only consumer. | [Layer checks](audit/plugin-authoring/lower-layer-validation.json) |
| Independent recovery layer | All typechecks and **933** tests pass at `ed8d56c`, including identity-bound dev installs, cancellation, activation/storage recovery, interrupted commits and saved-state guards. | [Layer checks](audit/plugin-authoring/lower-layer-validation.json) |
| Final live scenarios | **66/66 hidden and 66/66 onscreen**: external authoring 21, extensions 23, workbench 22 per run. | [Hidden](audit/plugin-authoring/hidden/results.json), [Onscreen](audit/plugin-authoring/onscreen/results.json) |
| Build and visual review | All **13** recorded hashes matched both baseline runs and their build outputs. Pane, version picker and blocked rollback screenshots inspected. | [Hashes](audit/plugin-authoring/onscreen/build-manifest.json), [Visual review](audit/plugin-authoring/README.md) |

The authoring project is created outside the repository. Updates, failed edits and rollback
preserve plugin notes, native renderer preferences, the original shell PID/variable and the
same native browser page with unsaved DOM state. Lower layers resolve workspace modules
only within their own clean exports. The [evidence](audit/plugin-authoring/README.md) records
the checked behaviors and limits; full UI audit, packaged smoke and physical-device checks
were not repeated in this phase.

### Package and recovery review fixes (2026-09-11)

PR #160 now bounds complete package paths to 512 UTF-8 bytes during directory and archive
validation, so multibyte paths cannot pass validation and then fail macOS extraction.
PR #161 checks retained native renderer state against stable pane types and declared
placements. Closing a document's external editor no longer blocks compatible updates,
reinstalls or rollback; removal of its supported placement and older state versions remain
rejected. Live renderer attachment still requires the appropriate current pane mode.

Twelve new automated regression cases cover path boundaries, rejection before extraction,
active and parked document panes, retained state, and incompatible revisions. The combined
`pnpm check` passes all workspace typechecks and **8,369 tests** (7,501 root + 868 shell),
with one existing optional database test skipped. The Settings compatibility test now
controls the response and distinguishes loading from a completed compatibility rejection.

`node scripts/scenario.mjs plugin-authoring plugin-extensions plugin-workbench --window hidden`
rebuilt the daemon, CLI, client and shell and passed **70/70 live checks**: authoring 25,
extensions 23 and workbench 22. The added checks save terminal renderer state inside a real
external editor, close it before development updates and Settings rollback, and reopen it
with the saved state intact. The original shell PID and native browser page survive these
transitions. All **14** recorded build and fixture hashes match the tested files.

Validation used private daemon state and Electron profiles. This run verifies behavior;
hidden-window screenshots are not visual evidence. The earlier screenshot record remains
the explicitly labeled pre-review baseline.

## Browser pane replacement (2026-09-10)

Implemented in `out/worktrees/plugin-browser` from merged main `24b19c9`. The review layers
are `feature/plugin-browser-contract` → `feature/plugin-browser-features` →
`feature/plugin-browser-lab`. Browser chrome is replaceable while the daemon and its native
host retain tabs, live pages and storage sessions. The [browser guide](plugin-browser.md)
documents shared operations, local surface attachment, ownership and private installation;
[Browser Lab](../examples/plugins/browser-lab) is a build-free SDK-only example.

| Gate | Result | Evidence |
| --- | --- | --- |
| Complete workspace checks | All typechecks pass; 7,357 root tests and 868 shell tests pass (**8,225 total**). One existing optional database test is skipped. | Check log (local artifact: `out/plugin-browser-validation/check.log`) |
| Contract PR in isolation | All typechecks and **491 tests** pass in an export containing only the 27 foundational files. | Typechecks (local artifact: `out/plugin-browser-validation/contract-typecheck.log`), Tests (local artifact: `out/plugin-browser-validation/contract-tests.log`) |
| UI PR in isolation | All typechecks and **663 tests** pass in a second export without Browser Lab. The 19 UI files match the export byte-for-byte. | Typechecks (local artifact: `out/plugin-browser-validation/features-typecheck.log`), Tests (local artifact: `out/plugin-browser-validation/features-tests.log`) |
| Production outputs | Daemon, CLI, client and shell builds pass. All **18 artifact hashes** match across both final live runs and current outputs. | [Build hashes](audit/plugin-browser/live-hidden/build-manifest.json) |
| Browser Lab hidden | **59/59** pass against owned loopback pages, including native page identity, navigation, shortcuts, private mode, inspection/batch watches, remote controls and host loss. | [Results](audit/plugin-browser/live-hidden/results.json) |
| Browser Lab onscreen | **59/59** pass on the same build. Desktop, Tools, Settings coverage and the 390px phone UI were visually inspected. | [Results](audit/plugin-browser/live-onscreen/results.json), [Visual review](audit/plugin-browser/README.md) |
| Existing native regressions | **20/20** pass: hide/restore 7/7 and crash recovery 13/13. | [Results](audit/plugin-browser/native-regressions/results.json) |

The final live runs total **138 assertions**. Native CDP target IDs and in-page JavaScript,
unsaved text, cookies and local storage establish that renderer swaps retain the actual
page. Bounds are compared with the plugin's measured slot and native focus gutter.
Inspection watches cover actual native picks, queue clears and same-count batch comment
edits. Private/session and host changes invalidate obsolete picker arms. The control API
also passes canonical operation-hook veto, delayed-target and released-view tests.

Review found and fixed deferred focus stealing, stale actions after hide/focus loss, old
renderer teardown parking a newly mounted page, and native workspace moves recreating
pages. Native UI state reads remain independent of plugin JSON size limits. The full suite
then required six legacy App checks to answer the new ownership query from their fake
daemon; their existing geometry/reconnect/poster assertions remain intact. These final
fixture changes do not alter the product artifacts used by the live runs.

The ignored Ghostty bundle was rebuilt from this checkout's exact vendored source; no
source or lockfile changed. All validation used private state, sockets and Electron
profiles; the installed Kelpi was preserved and the live harness shut down cleanly.
Versioned screenshots, result summaries and hashes are in the
[review record](audit/plugin-browser/README.md); raw logs and target/placement diagnostics
remain under `out/plugin-browser-validation`.

Phone coverage uses Chromium emulation. Physical-device software keyboards/IME, packaged
release validation and the full UI audit were not repeated. Native page streaming and
multiple simultaneous browser hosts per daemon remain outside this contract; remote and
phone clients control the owning daemon's page and show its availability accurately.
Browser Lab demonstrates the replacement boundary without reproducing every bundled tool.

### Browser PR review fixes (2026-09-10)

PRs #154–#156 now preserve pending Find queries when next/previous overlaps their reply,
populate remote bundled pickup sessions and destinations, and preserve Browser Lab's
private-mode confirmation intent, reopened Find query and capture result ownership.

Thirty new automated regressions cover reply ordering and cancellation, session/host changes,
remote reconnects and owner changes, shared private-mode updates, and obsolete captures.
The combined `pnpm check` passes all workspace typechecks, **7,387 root tests and 868 shell
tests (8,255 total)**; the existing optional database test remains skipped.

`node scripts/scenario.mjs plugin-browser-features --window hidden` rebuilt all four app
bundles and passed **66/66 live assertions** in private daemons and Electron profiles.
The added live checks verify native Find marks after reopening, an Enable confirmation
after another client enables private mode, and remote pickup start, native picks and Cancel.
This run validates behavior; hidden-window screenshots are not visual evidence.

## Terminal renderer replacement (2026-09-10)

Implemented in `out/worktrees/plugin-terminals` from merged main `021e193`. The review
layers are `feature/plugin-terminal-contract` → `feature/plugin-terminal-features` →
`feature/plugin-terminal-lab`. Terminal views attach to the owning window's existing PTY
connection; switching renderers preserves native pane/process ownership. Primary, embedded
remote, phone and external-editor bodies share the replacement host. The
[terminal guide](plugin-terminals.md) documents the public contract and private-instance
installation; [Terminal Lab](../examples/plugins/terminal-lab) is an SDK-only xterm example.
The [review record and screenshots](audit/plugin-terminals/README.md) are versioned;
raw logs, JSON results and hash manifests below are local validation artifacts.

The transport regressions cover acknowledged consumption, stale sessions and credits,
bounded output, hidden geometry, and parser replies during visual resync. The daemon sends
the flow-control reset notice before its replacement screen, preventing a late notice from
invalidating the replay and stalling the stream. Clipboard shortcuts capture the exact
owning pane/runtime, and the phone bar clears modifiers when its renderer changes.

| Gate | Result | Evidence |
| --- | --- | --- |
| Complete workspace checks | All typechecks pass; 7,198 root tests and 868 shell tests pass (**8,066 total**). One existing optional database test is skipped. | Check log (local artifact: `out/plugin-terminals-validation/check.log`) |
| First PR in isolation | All typechecks and 247 focused contract tests pass in an export containing only the foundational layer. | Typechecks (local artifact: `out/plugin-terminals-validation/contract-typecheck.log`), Tests (local artifact: `out/plugin-terminals-validation/contract-tests.log`) |
| Second PR in isolation | All typechecks and 35 focused integration tests pass without Terminal Lab. Its 20 UI files match the validated export byte-for-byte. | Typechecks (local artifact: `out/plugin-terminals-validation/features-typecheck.log`), Tests (local artifact: `out/plugin-terminals-validation/features-tests.log`) |
| Production outputs | Daemon, CLI, client and shell builds pass; cached outputs are checked against their source hashes. The example builds from pinned local dependencies. | Coherent build/run log (local artifact: `out/plugin-terminals-validation/final-coherent-build.log`), Artifact hashes (local artifact: `docs/audit/plugin-terminals/live-hidden/build-manifest.json`) |
| Terminal Lab in a hidden instance | 49/49 checks pass, including three four-MiB bursts, resync, renderer handoff/fallback, live search, external-editor save/return, remote clipboard ownership, retained hidden sessions, phone modifiers, direct mouse input and PTY size ownership. | Results (local artifact: `docs/audit/plugin-terminals/live-hidden/results.json`), Resync evidence (local artifact: `docs/audit/plugin-terminals/live-hidden/recovered-resync-diagnostics.json`) |
| Terminal Lab in an onscreen instance | 49/49 checks pass against the same 14 artifact hashes. Desktop, external-editor and phone screenshots were inspected; terminal backgrounds and the complete phone key bar fit their hosts. | Results (local artifact: `docs/audit/plugin-terminals/live-onscreen/results.json`), Run log (local artifact: `out/plugin-terminals-validation/live-onscreen.log`), [Visual record](audit/plugin-terminals/README.md) |
| Existing native regressions | All 48 checks pass: workspace focus 14/14, platform shortcuts 20/20, Copy/Paste 14/14. | Focus/shortcuts (local artifact: `out/plugin-terminals-validation/native-regressions/results.json`), Clipboard (local artifact: `out/plugin-terminals-validation/native-clipboard/results.json`) |

Local workspace/zoom eviction and remote phone mode changes retain their native detach/reattach
behavior; the same pane/process is replayed on return. Remote desktop zoom retains an actual
hidden iframe and is the live retention/input/geometry test. A second protocol client owns
geometry during the live size-control check, then the real window reclaims it through the
native **Take Size Control** action. Raw input/PID diagnostics and artifact hashes accompany
the results. Hidden-window screenshots are not used as visual evidence.
The two Terminal Lab runs and existing native scenarios total 146 live assertions.

Phone checks use browser emulation. Physical keyboards/IME candidate windows, actual mobile
software keyboards and simultaneous native-window ownership remain device/manual checks;
the automated transport and daemon suites cover window size policy. Terminal Lab retains
Kitty mode metadata but does not implement the bundled renderer's custom Kitty encoder.
Packaged-release validation and the complete UI audit were not repeated for this phase.

### Terminal PR review fixes (2026-09-10)

The follow-up fixes queued device-query loss during replay, Windows/Linux empty-selection
Ctrl+C interruption, attachment focus stealing, empty-message fallback, and phone modifier
character encoding. SDK dispatch support stays in #149; pane integration stays in #150;
the example and expanded live scenario stay in #151. Work was isolated from the existing
checkouts, and the retained-query change also received an independent review.

| Gate | Result | Evidence |
| --- | --- | --- |
| Complete workspace checks | All typechecks pass; 7,233 root tests and 868 shell tests pass (**8,101 total**). One existing optional database test is skipped. | Check log (local artifact: `out/plugin-terminal-review-validation/check.log`) |
| Terminal Lab live regressions | **58/58** checks pass in a private background instance. New checks exercise queued queries across resize, delayed attachment caret ownership, empty error recovery, four phone modifier combinations, and exactly one Ctrl+C byte through a browser emulating Linux. | Results (local artifact: `out/plugin-terminal-review-validation/live-terminal-final/results.json`), Build hashes (local artifact: `out/plugin-terminal-review-validation/live-terminal-final/build-manifest.json`) |
| Existing native regressions | **41/41** checks pass: deferred pane focus 7/7, Copy/Paste 14/14, and platform shortcuts 20/20. | Combined results (local artifact: `out/plugin-terminal-review-validation/live/results.json`) |

The first live run passed every new regression but exposed a timing assumption in the old
slow-parser test: it waited for the renderer's resync callback before removing its parser
delay, although that callback now follows retained live data. The scenario now observes the
daemon's resync notice first, restores parser speed, and then requires the renderer notice
and exact screen convergence. The final Terminal Lab run passes all checks. Initial results
remain in the combined-run artifact above. Across the final Terminal Lab and native runs,
**99 distinct live checks** pass against the same product changes.

The ignored Ghostty build was copied from the existing terminal worktree only after all
32 tracked vendor files matched the isolated checkout. Phone and Linux coverage uses browser
emulation; physical-device, packaged-release, and full UI-audit checks were not repeated.

## Window chrome features (2026-09-10)

This phase was implemented and validated in `out/worktrees/plugin-chrome`, based on
`9248790`. Toolbar and Status now have registered native feature bindings, a shared live
chrome model and command declarations, and a public browser SDK bridge. The build-free
[Chrome Lab](../examples/plugins/chrome-lab) replaces both bars and retains other plugins'
menu and item contributions. The [chrome guide](plugin-chrome.md) documents targeting,
bounded subscriptions, primary/remote ownership, desktop-only availability and recovery.

| Gate | Result | Evidence |
| --- | --- | --- |
| Final typechecks and automated tests | All workspace typechecks pass; 6,967 root tests and 868 shell tests pass. One existing optional real-Swift-database test remains skipped. | Final log (local artifact: `out/plugin-chrome-validation/final-check.log`) |
| Production builds | Daemon, client, CLI and shell build successfully. The isolated Electron runs below use those outputs. | Final client build (local artifact: `out/plugin-chrome-validation/build-client.log`) |
| Chrome Lab live scenario | 33/33 checks pass onscreen and 33/33 in a separate background instance. | Onscreen (local artifact: `out/plugin-chrome-validation/chrome-live/results.json`), Background (local artifact: `out/plugin-chrome-validation/chrome-hidden/results.json`) |
| Existing UI regressions | 79 checks pass across UI services, sidebar swaps, confirmation keys, preview shortcuts and workbench replacement. Nested extensions pass all 23 checks in a fresh instance; the combined-run limitation is recorded below. | Combined run (local artifact: `out/plugin-chrome-validation/regression/results.json`), Isolated extensions (local artifact: `out/plugin-chrome-validation/extensions-isolated/results.json`) |
| Contract and feature checks | 50 focused contract tests and 1,619 feature/plugin/App/chrome tests pass. These are also covered by the final full test suite. | Contracts (local artifact: `out/plugin-chrome-validation/contracts-tests.log`), Features (local artifact: `out/plugin-chrome-validation/features-tests.log`) |
| Diff hygiene | `git diff --check` passes before committing the validated implementation in logical phases. | Git history |

The live scenario exercises real sidebar swaps, layout/input commands, stale target rejection,
cross-workspace agent navigation, Git changes, daemon metric samples, live contribution
conditions, shared menus, two clients competing for size control, secondary-daemon isolation,
direct browser attachment, phone panes, view/window reload, Restart UI and native fallback.
The onscreen result (local artifact: `out/plugin-chrome-validation/chrome-live/plugin-chrome-features-01-chrome-lab-ready.png`)
was visually inspected: replacement bars fit their hosts, preserve the native window controls,
and show other plugins' contributions. Hidden screenshots are not used as visual evidence.

The combined regression run stopped during the nested extension scenario because its expected
New Workspace field was absent. That scenario then passed in a fresh instance without source
or fixture changes. Both results are retained; the combined run is not reported as globally
green. Chrome Lab's initial fixture iterations corrected iframe navigation lifetime, canonical
temporary paths, Git/metric setup and touch emulation before both final 33-check runs passed.

All testing used private daemons, state, sockets and Electron profiles. The installed Kelpi
was not replaced. This phase did not rerun the full UI audit or packaged application smoke;
the records below describe those gates for the preceding phases. Native document-pane
extraction and local plugin packaging/recovery were implemented in later phases; see the
[current roadmap](plugin-roadmap.md).

### PR #142 review follow-up

Chrome Lab now bounds quick-pick labels and descriptions, maps short picker IDs back to
the original commands, and paginates lists above 200 entries. Disabled entries, captured
workspace/pane targets, cancellation and view disposal retain their existing behavior.

The 10 new integration tests pass against the fixed example; the same tests fail in nine
cases against the original PR assets. They exercise the real window UI validator and
check that every paginated entry remains reachable. See the fixed results (local artifact: `out/plugin-chrome-review-validation/kelpi-pr142-chrome-lab-fixed.log`)
and original results (local artifact: `out/plugin-chrome-review-validation/kelpi-pr142-chrome-lab-baseline.log`).

The complete workspace check (local artifact: `out/plugin-chrome-review-validation/check.log`) passes all
typechecks and 7,845 tests (6,977 root and 868 shell); one existing optional test is skipped.
All four production builds (local artifact: `out/plugin-chrome-review-validation/build.log`) pass. The updated
Chrome Lab scenario (local artifact: `out/plugin-chrome-review-validation/live/results.json`) passes 34/34
checks in a private hidden instance, including a long agent label and exact pane selection.

## Native service replacement (2026-09-09)

The daemon now registers native adapters for Git, content rendering, managed processes, and
the existing files contract. Git selection reaches repository discovery, Inspector/footer
status, worktree operations, graft, branch/HEAD watchers, and native diff sources. Rendering
selection updates existing Markdown/diff previews inside their original sandboxed frames.
Managed SDK processes use the same selected-service dispatch. The SDK includes typed native
contracts and the build-free [Service Lab](../examples/plugins/service-lab) example.

The implementation retains bundled fast paths when no available external provider is selected.
Provider transitions invalidate cached data and cancel obsolete preview generations. Failed
mutations are not retried. Regression tests cover malformed/oversized results, cancellation
during activation, delayed Markdown reads against dirty/saved/closed/replaced buffers, and
concurrent status refreshes. A real daemon shutdown test verifies that the selected Git
provider restores an active graft before deactivation, preserving tracked/untracked edits,
the original branch/HEAD, and an unrelated pre-existing stash.

| Gate | Result | Evidence |
| --- | --- | --- |
| Typechecks and automated tests | All workspace typechecks pass; 6,661 root tests and 868 shell tests pass. One existing optional real-Swift-database test remains skipped. | Verification log (local artifact: `out/plugin-native-full-verification.log`) |
| Live native-service scenario | 22/22 checks pass onscreen and in two separate concurrent background instances. Includes actual CLI worktree creation, Inspector-opened diffs, graft/restore/removal, native previews, process execution, reload/fallback, and saved text. | Onscreen (local artifact: `out/plugin-native-services-live/results.json`), Background (local artifact: `out/plugin-native-services-hidden/results.json`), Background repeat (local artifact: `out/plugin-native-services-hidden-repeat/results.json`) |
| Full scenario lane | All 264 checks across 20 scenarios pass on the first attempt against the final source. | Results (local artifact: `docs/audit/verify-latest/battery/scenarios/results.json`) |
| Full verification battery | All components completed in 21.6 minutes, without component retries. The full audit findings are recorded below; its exit status does not mean every assertion passed. | Battery report (local artifact: `docs/audit/verify-latest/verify-report.json`) |
| Packaged application smoke | 67/67 checks pass against the rebuilt application. | Verification log (local artifact: `out/plugin-native-full-verification.log`) |
| Packaged plugin runtime | 12/12 checks pass with the remote daemon and plugin children using the rebuilt application's bundled payload and Node. Includes files/processes, CLI routing, restart, and browser/phone clients. | Results (local artifact: `out/plugin-native-packaged-validation/results.json`) |
| Audit follow-up | All 9 steps / 146 assertions pass, with zero step errors or renderer warnings. Covers every failing/errored step from the full audit, plus its web-pane prerequisite and console check. | Report (local artifact: `out/plugin-native-audit-followup/index.md`) |
| Shutdown ownership | The real-daemon regression confirms provider restoration completes before backend deactivation. | Focused log (local artifact: `out/plugin-native-shutdown-tests.log`) |
| Concurrent status completion | The original failure was reproduced deterministically; 76 focused Git/watcher/WS repository tests pass after the fix. | Reproduction (local artifact: `out/plugin-status-refresh-red.log`), Tests (local artifact: `out/plugin-status-refresh-tests.log`) |
| Source and diff hygiene | The validated product, SDK, example, and test sources match the SHA-256 manifest captured before the final battery. Only this validation record changed afterward. `git diff --check` passes. | Source verification (local artifact: `out/plugin-native-source-verification.json`) |

The full UI audit ran **131 steps / 1,636 assertions**, with **4 failed assertions and
4 step errors**. Every finding matches the preserved pre-native-service baseline, including
error messages after normalizing ephemeral pane IDs. There are no new failed assertions or
error steps. The comparison (local artifact: `out/plugin-native-baseline-comparison.json`) records the exact
findings; the full audit is not reported as globally green.

All seven affected steps pass in the fresh-instance **146-assertion follow-up**, without
application or audit-fixture changes after the full battery. Both reports are retained so the
isolated results do not hide the long-run findings.

The final onscreen provider preview (local artifact: `out/plugin-native-services-live/plugin-native-services-01-native-inspector-markdown-and-diff-providers.png`)
was visually inspected. It shows the custom renderer in native Markdown and Diff panes and
provider-supplied status in Inspector/footer, with the native Workspaces filter unchanged.
The [service guide](plugin-services.md) records supported contracts and the remaining native
lifecycle boundaries. This does not replace editor save ownership, terminal streams,
authentication, or persistence formats.

## Extensibility follow-up (2026-09-09)

This follow-up adds nested row/column/tab containers with named slots, native renderer
adapters, programmatic workbench selection, retained hidden tabs, editable plugin shortcuts,
and pane-header commands. The daemon adds before/after operation hooks, versioned services,
explicit provider selection with fallback, and dependency activation/recovery. Browser views
and daemon backends share typed SDK helpers, caller-context defaults, and standalone public
types. The CLI can scaffold a build-free plugin and inspect/call/select services.

The new Workbench Lab example exercises the native pane grid inside a contributed layout,
custom tools and panes, typed workspace commands, guarded operations, and a delegating file
provider. The implementation boundaries and failure semantics are in the current plugin guide.

| Gate | Result | Evidence |
| --- | --- | --- |
| Typechecks and automated tests | All workspace typechecks pass; 6,583 root tests and 868 shell tests pass. The existing optional real-Swift-database test remains skipped. | Full verification log (local artifact: `out/plugin-extension-full-verification.log`) |
| Full scenario lane | 242 checks across 19 scenarios pass after the corrected extension scenario is retried in isolation. | Initial lane (local artifact: `out/plugin-before-native-verification/battery/scenarios/results.json`), Corrected retry (local artifact: `out/plugin-before-native-verification/battery/scenario-retry-plugin-extensions/results.json`) |
| Extension scenario | 23/23 checks pass in both onscreen and hidden modes. | Onscreen (local artifact: `out/plugin-extension-final-live/results.json`), Hidden (local artifact: `out/plugin-extension-final-hidden/results.json`) |
| Full verification battery | All components completed in 21.7 minutes. The UI audit findings are recorded below; its exit status does not mean every assertion passed. | Battery report (local artifact: `out/plugin-before-native-verification/verify-report.json`) |
| Packaged application smoke | 67/67 checks pass against the rebuilt application. | Full verification log (local artifact: `out/plugin-extension-full-verification.log`) |
| Packaged plugin runtime | 12/12 checks pass with the remote daemon and plugin children running from the new application's bundled payload and Node. | Results (local artifact: `out/plugin-extension-packaged-validation/results.json`) |
| Audit follow-up | All 9 steps / 146 assertions pass, with zero step errors or renderer warnings. Covers every step that failed in the full audit, plus its web-pane prerequisite and console check. | Report (local artifact: `out/plugin-extension-audit-followup/index.md`) |
| Diff hygiene | `git diff --check` passed before committing. The commit series preserves the validated implementation; this record's commit-status wording was updated afterward. | Git history |

The shortcut scenario initially appended its replacement text because its macOS CDP key event
did not perform Select All. The fixture now supplies Chromium's `selectAll` edit command,
clicks the actual Save button, and checks the stored override, normalized input, and validation
state before exercising the new shortcut. No application change was needed for this fixture
correction. Both modes pass with the corrected input sequence.

The onscreen composition (local artifact: `out/plugin-extension-final-live/plugin-extensions-01-nested-workbench-and-plugin-pane.png`)
was visually inspected: the native terminal grid and custom pane render beside the contributed
tab container, and Workspaces retains its full-width filter. The preceding live run also
passed all 22 workbench checks and all 11 native sidebar-swap checks with this same product
build; the full scenario lane confirms those results.

That full UI audit ran **131 steps / 1,636 assertions**, with **4 failed assertions and
4 step errors**. Every failed assertion and error matches the recorded baseline; there are
no new assertion failures, error steps, or changed error messages (ignoring ephemeral pane
IDs). The baseline had 5 failed assertions and the same 4 errors. The earlier `sidebar-spring`
and `phone-settings-sheet` fixture corrections pass in this full run.
The comparison (local artifact: `out/plugin-extension-baseline-comparison.json`) preserves the exact findings;
the full audit is not reported as globally green.

All seven failing/errored steps pass in the **146-assertion isolated follow-up**, without
application or audit-fixture changes after the full run. This provides a fresh-instance
check of each finding while retaining the long-run report and its baseline comparison.
The final product build passed all checks above; subsequent changes only added example and
validation documentation.

## Initial implementation (2026-09-08)

| Gate | Result | Evidence |
| --- | --- | --- |
| Plugin implementation `pnpm check` | Typechecks pass; 6,483 root tests + 868 shell tests pass. One existing optional real-Swift-database test is skipped. | Log (local artifact: `out/plugin-final-check.log`) |
| Plugin workbench scenario | 15/15 checks: installation, real iframe, host DOM isolation, commands, fresh bridges on reload, state, shortcuts, sidebar replacement, view-error recovery, disable/enable. | Results (local artifact: `out/plugin-final-scenarios/results.json`) |
| Plugin remote scenario | 12/12 checks: two real daemons, files/processes/CLI routing, local-state isolation, daemon process restart, state/identity, browser client, phone single-pane view. | Results (local artifact: `out/plugin-final-scenarios/results.json`) |
| Packaged plugin scenario | 12/12 checks with the remote daemon and plugin children running from the packaged application's payload and bundled Node. | Results (local artifact: `out/plugin-packaged-validation/results.json`) |
| Packaged application smoke | 67/67 checks, including real PTYs, daemon persistence after app quit, and served client assets. | Full battery log (local artifact: `out/plugin-full-validation.log`) |
| Full verification battery | Completed all components in 21.3 minutes; all original scenario checks passed. The audit report has the caveats below. | Preserved battery report (local artifact: `out/plugin-extension-previous-audit/verify-report.json`) |
| Audit follow-up | 11 steps, 195 assertions, zero failed assertions or step errors. Covers every step that failed or errored in the full run. | Report (local artifact: `out/plugin-audit-followup/index.md`) |
| Diff hygiene | `git diff --check` passes. | Git working tree |
| Sidebar picker follow-up | Client typecheck passes; 216 focused client tests and 22/22 live workbench checks pass. | Tests (local artifact: `out/plugin-sidebar-tests.log`), Scenario (local artifact: `out/plugin-sidebar-validation/results.json`) |
| Native sidebar placement follow-up | Client typecheck and all 3,221 client tests pass. 45/45 onscreen checks; 33/33 background checks. | Tests (local artifact: `out/plugin-sidebar-swap-tests.log`), Onscreen (local artifact: `out/plugin-sidebar-swap-validation/results.json`), Background (local artifact: `out/plugin-sidebar-swap-hidden/results.json`) |
| Workspaces filter cleanup | Client typecheck, 219 focused client tests, and 33/33 onscreen checks pass. | Tests (local artifact: `out/plugin-filter-cleanup-tests.log`), Scenarios (local artifact: `out/plugin-filter-cleanup-validation/results.json`) |

The final CLI subprocess-routing fix was made during the long audit. Afterward, the complete
`pnpm check` suite and both plugin scenarios were rerun against the final daemon build.
The packaged smoke subsequently rebuilt the application, and the packaged plugin scenario
verified that payload directly. The final audit-only fixture corrections were checked in
the focused follow-up; the entire 21-minute battery was not repeated for those corrections.

## Sidebar picker follow-up

The initial picker implementation added a picker beside the Workspaces filter and in the
Inspector title. A plugin sidebar retains a host-owned picker and close button. Both menus
offer bundled views, compatible installed plugins, and a shortcut to plugin management.
They use the existing menu component, including keyboard navigation and Escape dismissal.

The follow-up checks cover independent left/right changes, restoring either bundled view,
preferences after a window reload, and disable/re-enable recovery. The real-app scenario uses
pointer input to select menu entries and keyboard input for Escape, and its screenshot was
visually inspected. Its opening wait measures the Inspector's actual bounds because the
`open` phase starts before the slide animation finishes. Inspector visibility retains its
existing behavior of starting closed on reload; the selected view is restored when reopened.

Focused tests cover plugin hosting/registry, Sidebar, Inspector, ContextMenu, and App assembly.
Only the client build changed for this follow-up; the full battery and packaging checks above
describe the earlier plugin implementation and were not rerun for these sidebar controls.

## Native sidebar placement follow-up

Workspaces and Inspector can now occupy either side. Selecting Inspector on the left or
Workspaces on the right exchanges the built-in views in one action. Their existing hosts move
with their state, widths, command refs, and visibility controls. The resize handle moves to the
inside edge and reverses its drag direction on the right. Toolbar buttons follow their physical
edge; the Inspector and Workspaces commands continue to target their respective views.

The registry prevents duplicate native hosts, including when a missing plugin needs a fallback,
and only transfers a plugin to the opposite side when its manifest supports that placement.
The picker menu is clamped inside the viewport so the right Workspaces picker stays reachable.

Validation covers all 3,221 client tests, the 22-check plugin workbench scenario, a new 11-check
native sidebar scenario, and 12 resize-recovery checks. The native scenario verifies filtering,
resizing, close/reopen, New Workspace, persisted placement/width after reload, and swapping back
from either picker. Its onscreen screenshot (local artifact: `out/plugin-sidebar-swap-validation/sidebar-swap-01-inspector-left-workspaces-right.png`)
was visually inspected. Both sidebar scenarios also pass in the background mode used by the
verification runner; screenshots from that mode are not used as visual evidence.

The scenario waits for menus to paint before clicking above plugin frames: Chromium updates
the iframe hit-test regions after the menu reaches the DOM. Text-field input uses the harness's
`insertText` method; its terminal typing method sends two text events per character to HTML
inputs. These are test synchronization/input corrections, without replacing pointer-driven
menu selections with scripted state changes. The full application battery and packaging were
not repeated for this client-only follow-up.

## Workspaces filter cleanup

The Workspaces picker beside the filter has been removed, restoring the filter's full width
on either side. Placement controls remain in Settings → Plugins → Workbench views and in
Inspector/plugin headers. The existing scenarios now use the Settings selects to replace
Workspaces; they dispatch native select change events and still use pointer input for header
menus. Both scenarios pass, including saved placement, native swaps, filtering, resizing,
and plugin recovery. The updated screenshot (local artifact: `out/plugin-filter-cleanup-validation/sidebar-swap-01-inspector-left-workspaces-right.png`)
was visually inspected with Inspector on the left and the full-width Workspaces filter on the
right. Client typechecking and 219 focused tests pass. The full battery was not repeated for
this control removal.

## Initial full-audit findings

`verify.mjs` treats the audit's process exit status as completion; its JSON report is the
source of truth for individual assertions. A successful verification command alone does
not mean the full UI audit has no failed assertions.

The full run executed **131 steps / 1,636 assertions**, reporting **7 failed assertions and
4 step errors**. The existing baseline report, produced from the same `084a2bb` commit at
07:48 UTC, already had **5 failed assertions and the same 4 step errors**. The matching
baseline cases are `web-batch-pickup`, `appearance-system-stats`, `agent-start`,
`agent-notification`, `footer-git-stats`, `sidebar-remaining`, and `workspace-edges`.

The two additional findings were:

- `phone-settings-sheet` expected the old nine-tab catalog. Its expected catalog now includes
  Plugins; the row-height, navigation, and desktop-restoration checks are unchanged.
- `sidebar-spring` aimed at a group header inside the sidebar's 40-pixel auto-scroll edge.
  The recorded drop target was `none`, so the gesture had not returned to the group when
  the test inspected its styling. The fixture now centers the header before aiming and
  retains the original assertion. The original isolated check also passed before this fix.

All those cases passed in the **195-assertion follow-up**, with no application changes to
the existing sidebar, agent, or workspace behavior. The full audit is therefore not recorded
as globally green: its baseline failures remain visible, alongside the successful follow-up
and the two fixture corrections. The baseline comparison (local artifact: `out/plugin-baseline-comparison.json`)
preserves the exact assertion names and step errors for review.

## Reproduce

First [prepare the checkout](plugin-development.md#prepare-a-source-checkout), including
the vendored engine and installed-copy hash verification.

```sh
pnpm check
node scripts/verify.mjs --full
node scripts/scenario.mjs plugin-extensions --window onscreen
node scripts/scenario.mjs plugin-remote plugin-workbench
node scripts/scenario.mjs plugin-workbench sidebar-swap stuck-drag-teardown --window onscreen
node scripts/scenario.mjs plugin-interaction-presenters plugin-remote plugin-settings-presenter --window hidden --no-build
KELPI_PLUGIN_PACKAGED=1 node scripts/scenario.mjs plugin-remote --no-build
```

The last command requires a packaged app built from the revision being tested. The original
implementation worktree initially lacked
the vendored Ghostty engine's ignored `dist/` (the bundle is tracked since
[#6](https://github.com/benfriebe/kelpi/issues/6)); validation built it from the checked-in
vendor source and refreshed the local file dependency. No tracked vendor runtime source
was changed. `out/` is local output. `docs/audit/` is ignored by default, but selected evidence
has been explicitly committed; see [Reading the evidence](#reading-the-evidence).

## Bundled sidebar features and window navigation (2026-09-09)

This phase was implemented in `out/worktrees/plugin-ui-features` on
`feature/plugin-bundled-features`, based on merged main `8f234ed`. Workspaces and Inspector
now bind their models, actions and lifecycles through registered feature modules. The public
browser SDK adds window navigation, and Sidebar Lab supplies independent replacements for
both sidebars. The [feature guide](plugin-features.md) documents ownership and lifetime rules.

| Gate | Result | Evidence |
| --- | --- | --- |
| Full typechecks and tests | `pnpm check` passes: 6,781 root tests and 868 shell tests, 7,649 total. One existing optional real-Swift-database test is skipped. | Check log (local artifact: `out/sidebar-feature-validation/check.log`) |
| Development builds | Daemon, client, CLI and shell builds pass in the isolated worktree. | Build log (local artifact: `out/sidebar-feature-validation/build.log`) |
| Replacement Sidebar Lab | 30/30 live checks pass with real pointer clicks, text entry and Enter submission. Covers repository errors/status/refresh/diff, terminal create/split/send/capture, workspace create/rename/select, persisted preferences, both placements, reload, disable/fallback/re-enable, remote navigation and separate owner storage. Computed styles and overflow are checked. | Results (local artifact: `out/sidebar-feature-validation/sidebar-lab/results.json`) |
| Native sidebar regression | 11/11 checks pass for swapped views, filter, resizing, picker controls and restoration. | Results (local artifact: `out/sidebar-feature-swap/results.json`) |
| Existing plugin workbench | 22/22 checks pass against the final build. | Results (local artifact: `out/sidebar-feature-regression/plugin-workbench/results.json`) |
| Existing remote plugins | 12/12 checks pass against the final build. | Results (local artifact: `out/sidebar-feature-regression/plugin-remote/results.json`) |
| Source consistency | Built client/SDK source remained unchanged through final scenarios. The example script matches the final live run after its pointer interaction fix. Whitespace and JavaScript syntax checks pass. | Verification (local artifact: `out/sidebar-feature-validation/source-verification.json`), Hashes (local artifact: `out/sidebar-feature-validation/source-hashes.json`) |

The final onscreen screenshot (local artifact: `out/sidebar-feature-validation/sidebar-lab/plugin-sidebar-features-01-sidebar-lab-inspector-left-workspaces-right.png`)
was visually inspected: Inspector is on the left, Workspaces on the right, with styled controls
and repository/terminal content in the native pane grid. The other three scenarios use hidden
private instances; their screenshots are not used as visual evidence. All scenario instances
were stopped without changing the installed Kelpi application's state.

Validation found and fixed three behavior issues: replacing a selected remote URL could
silently display a different runtime; the iframe document wrapper placed authored head assets
in the body, where rendering could remove stylesheets; and live example updates could replace
a pressed button before its click arrived. Regression coverage now exercises these paths.
Example forms use explicit actions and Enter handling under the existing form sandbox policy.

This phase's validation consists of the full automated suite, development builds and the four
focused live scenarios above. Earlier full UI-audit and packaged-installer records describe the
previous merged phases.

## Reactive contributions and shared window UI (2026-09-09)

This follow-up continues `feature/plugin-bundled-features` from `c9d260e` in the same isolated
worktree. Plugins now declare conditional menus, status/header items and grouped settings;
backends and views publish bounded, atomic contribution state. The CLI can inspect that
state. The browser SDK adds shared quick picks, inputs, dialogs and actionable notifications.
The [UI guide](plugin-ui.md) documents conditions, validation, runtime scope and lifetime.

| Gate | Result | Evidence |
| --- | --- | --- |
| Full typechecks and tests | `pnpm check` passes: 6,915 root tests and 868 shell tests, **7,783 total**. One existing optional real-Swift-database test is skipped. | Final check (local artifact: `out/plugin-ui-validation/check-complete.log`) |
| Development builds | Daemon, client, CLI and shell builds pass against the final source. | Build log (local artifact: `out/plugin-ui-validation/build.log`) |
| UI Lab live scenario | 30/30 checks pass onscreen. Covers real item clicks and caller context, live badges/visibility/enablement, iframe shortcuts, disabled palette rows, grouped settings/ranges, every shared prompt, native shortcut protection, Settings queueing, reload cancellation, reset and recovery. | Final live results (local artifact: `out/plugin-ui-validation/verified-live/results.json`) |
| Preview shortcuts | 6/6 checks pass onscreen against the final build: Markdown/diff iframe focus, exactly one invocation and correct pane/workspace context. | Final live results (local artifact: `out/plugin-ui-validation/verified-live/results.json`) |
| Existing UI regressions | Workbench 22/22, remote plugins 12/12, swapped sidebars 11/11 and native confirmation dialogs 10/10 pass in a private background instance. | Regression results (local artifact: `out/plugin-ui-validation/regression/results.json`) |
| Actual example backend | 6/6 checks pass through a real PluginService child: activation, concurrent increments, settings, context/item updates, settings events without a mounted view, and reload/persistence. | Backend results (local artifact: `out/ui-lab-backend-validation.json`) |
| Source consistency | The committed product, SDK, examples and validation sources match the final hash manifest. Whitespace checks pass. | Verification (local artifact: `out/plugin-ui-validation/source-verification.json`), Hashes (local artifact: `out/plugin-ui-validation/source-hashes.json`) |

The final dialog screenshot (local artifact: `out/plugin-ui-validation/verified-live/plugin-ui-services-01-shared-dialog-and-native-contributions.png`)
and restored UI Lab (local artifact: `out/plugin-ui-validation/verified-live/plugin-ui-services-02-ui-lab-ready.png`)
were visually inspected. Native header/footer items fit beside the existing controls, and the
shared dialog remains legible over the themed example. Hidden-instance screenshots are not
used as visual evidence. All instances use private state and were stopped afterward.

Review found and fixed invocation-time manifest staleness, an overly short prompt-owner ID
limit, and missing modal coordination with native Settings/shortcuts/menu commands. Remote
pane headers now resolve and invoke contributions on their own daemon. Focused tests cover
these boundaries, shared-state sequencing/reset, disposed iframe channels, input drafts,
settings races, cancellation, queue limits and notification timers.

The initial UI Lab run passed 23/26 checks. Its three failures were scenario assumptions:
numeric drafts use a text input, and broad button selectors clicked the dialog/notification
dismiss control. Corrected selectors and four additional modal checks produce the final
30/30 run. The original run (local artifact: `out/plugin-ui-validation/live/results.json`) is retained.

The first full check caught an incomplete phone test runtime fixture and unnecessary enabled
palette-row markup. Both were corrected. A later full check exposed an existing terminal
test race: its wait accepted echoed input before the output line arrived. The test now waits
for the actual shell output; the final full suite passes. The initial mixed regression run
passed 60/61 checks because its first Markdown click did not retain iframe focus; command
delivery still passed. A fresh onscreen repeat and the final combined live run both pass
all six preview checks without changing that scenario or the preview implementation.

This phase validates the complete automated suite, development builds and 91 distinct live
scenario checks. Packaged-release and full UI-audit results above apply to the earlier phases;
those larger batteries were not repeated for this follow-up.

## PR publication validation (2026-09-10)

The six implementation commits were rebased onto current main `92de0aa`, including its
terminal WASM-instance fix. `git range-diff` confirms every implementation patch is unchanged.
The four review layers are `feature/plugin-sidebar-modules` → `feature/plugin-ui-contracts`
→ `feature/plugin-ui-host` → `feature/plugin-bundled-features`. The previously tested tip is
retained locally as `backup/plugin-ui-before-pr-20260910`.

The worktree's local Ghostty package was refreshed to `0.4.0-kelpi.10` after checking all 32
tracked vendor files against the existing build's source. The installed bundle matches that
artifact, and the terminal vendor guard passes in the complete suite.

| Gate | Result | Evidence |
| --- | --- | --- |
| Full typechecks and tests | `pnpm check` passes: 6,916 root tests and 868 shell tests, **7,784 total**. One existing optional database test is skipped. | Check log (local artifact: `out/plugin-pr-validation/check.log`) |
| Development builds | Daemon, client, CLI and shell builds pass. | Build log (local artifact: `out/plugin-pr-validation/build.log`) |
| Onscreen scenarios | UI Lab 30/30, replacement Sidebar Lab 30/30, Markdown/diff preview shortcuts 6/6. | Live results (local artifact: `out/plugin-pr-validation/live/results.json`) |
| Background regressions | Plugin workbench 22/22, remote plugins 12/12, swapped sidebars 11/11, native confirmation dialogs 10/10. | Regression results (local artifact: `out/plugin-pr-validation/regression/results.json`) |
| User smoke test | The user ran the isolated development instance and reported the features working. | Session feedback |

All **121 live checks** passed on the first post-rebase run. This validates the integrated
stack; the earlier sections preserve the original per-phase results and investigation history.
The validation-record update is documentation only. No installed Kelpi state was migrated.
