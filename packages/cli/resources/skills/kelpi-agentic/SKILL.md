---
name: kelpi-agentic
description: >
  Use the Kelpi terminal multiplexer and its CLI to orchestrate multi-agent
  development workflows. Enables spawning named child panes, starting Claude
  agents in them, farming out parallel work, coordinating results via markdown
  files and direct pane messaging, AND driving / observing a web app from an
  agent via the `kelpi web` pane (open URL, capture page text or screenshot,
  drain console buffer, arm element picker to paste structured payloads into
  an agent pane). Trigger when: the user asks to "spawn agents", "fan out
  work", "create worker panes", "orchestrate panes", "use kelpi to coordinate",
  "multi-agent", "farm out tasks", or any variation of parallelizing work
  across Kelpi panes. Also trigger when an agent needs to "drive the browser",
  "watch the page console", "capture a screenshot of the app", "pick an
  element from the page", or coordinate with the web pane in any way.
---

# Kelpi Agentic Development Skill

Orchestrate multi-agent work in the Kelpi terminal multiplexer: spawn named panes and workspaces,
start agents in them, hand out tasks, collect results, and drive a web app in a web pane.

This file holds the workflow and the rules. The CLI holds the flags: `kelpi --help 2>&1` lists every
command (it prints on stderr), and `kelpi <command> --help` or `kelpi <command> <subcommand> --help`
gives options, output and exit codes. Read a command's help before you first use it; do not guess
flags. `kelpi --skill` prints this manual from the CLI you are about to drive.

## Prerequisites

`kelpi pane id` prints your pane's UUID and exits 0 inside Kelpi; exit 1 with no output means there
is no calling pane. It is purely local (no socket), so it allowlists cleanly as
`Bash(kelpi pane id)`. Commands given an explicit `--target` / `--workspace` still work from an
external terminal, and offline plugin authoring needs no daemon. The CLI reaches the daemon through
the pane's injected `KELPI_SOCKET`, or the default `/tmp/kelpi.sock`. To target a private
development instance from outside its panes, use its printed TCP route with
`KELPI_REQUIRE_SOCKET=1`.

## Ask before spawning

Before spawning panes, confirm two choices in one `AskUserQuestion` call (skip a question only when
the prompt already answers it; do not assume defaults) and reuse the answers for every worker.

1. **Execution mode.** Headless (`claude -p "<prompt>"`) runs to completion and exits: best for
   fan-out, where workers write result files. Interactive (`claude`, then send the prompt) stays
   open for follow-ups: use it when the user wants to supervise, iterate or intervene.
2. **Permission mode** (`--permission-mode`): `default`, `acceptEdits`, `plan`, `auto`,
   `bypassPermissions` (aka `--dangerously-skip-permissions`, for trusted fan-outs in worktrees or
   sandboxes) or `dontAsk` (anything not allowlisted fails silently).

```bash
kelpi pane send --target worker-1 claude -p --permission-mode <mode> "<prompt>"    # headless
kelpi pane send --target worker-1 claude --permission-mode <mode>                  # interactive
sleep 2
kelpi pane send --target worker-1 "<prompt>"
```

## Command index

```text
kelpi pane id|split|create|close|name|resize|send|send-key|capture|list|sync
kelpi pane move|move-to-workspace|move-to-tab|move-to-new-tab
kelpi workspace list|create|move|delete|rename|icon|color|label|mute|profile
kelpi tab list|new|select|rename|move|duplicate|merge|split|move-to-workspace|close|close-others
kelpi group list|create|rename|delete|reorder|sort|set-repo    kelpi layout cycle|select
kelpi open <path-or-url>    kelpi md <file>    kelpi diff [<path>]
kelpi document get|watch|edit|save|refresh|mode|csv-state|rows|csv-edit|sort|find|header-row
kelpi web open|navigate|url|back|forward|reload|capture|tabs|tab-new|tab-close|tab-select
kelpi web click|type|select|scroll|hover|key|text|attr|count|exists|dom|wait|exec
kelpi web console|inspect|inspect-result|private|cookies
kelpi ps    kelpi kill    kelpi doctor    kelpi install-hooks    kelpi graft start|stop|status
kelpi event start|stop|error|notification|resume|session-start|session-end|permission-request
kelpi plugin init|validate|pack|dev|install|list|contributions|enable|disable|reload|remove
kelpi plugin history|rollback|logs|open|run|settings|watch|services|service-call|service-select
```

Not yours to run unless the user asks: `kelpi daemon` (`daemon stop` ends every terminal and agent)
and `kelpi graft` (it runs git in the parent repository).

## Topics

Detail that only some tasks need lives in topics, printed by the CLI. Read the topic before you
start that kind of work:

- `kelpi --skill web`: driving or observing a page in a web pane (selectors, waits, exec, console,
  the element picker).
- `kelpi --skill plugins`: authoring, installing and rolling back plugins.
- `kelpi --skill profiles`: workspace profiles (per-workspace env vars, such as a Claude account).
- `kelpi --skill documents`: reading and editing open markdown and csv panes.

## Never take the user's focus

The user is often typing elsewhere while you work. Everything you create (`pane split`,
`pane create`, `web open`, `open`, `md`, `diff`, `plugin open`, `web tab-new`, `tab new`,
`workspace create`) and every move (`pane move`, `pane move-to-workspace`) happens in the
**background**: it shows in the layout, but focus and the keyboard stay where the user left them,
and your own pane is not focused either.

- **Do not pass `--focus`** unless the user asked to be taken there ("open it and put me there"). It
  moves the keyboard (or every window) and interrupts their typing.
- **Name the workspace in follow-ups.** A new workspace does not become ACTIVE, so after
  `workspace create` pass `--workspace <id>` (or `--target`) to `pane create` / `pane split`; a bare
  `pane create` from outside that workspace lands in the user's workspace.
- **Place panes with `--target`, not with focus.** `pane split` splits your own pane unless
  `--target` names another. Dock a pane elsewhere afterwards with
  `kelpi pane move --target <new> --right-of <anchor>` (or `--below`, ...).
- `kelpi web open` still splits the workspace's *focused* pane (often the user's, not yours). If it
  lands somewhere awkward, move it with `kelpi pane move`.
- **Your panes land in your own tab.** Every workspace has tabs, each with its own split layout, and
  the user may be looking at another tab. A pane you create joins YOUR tab, so it can appear where
  nobody is looking; that is expected, not lost. (Settings ▸ Tabs "Panes an agent creates go" can
  make each split a new background tab instead.)

## Addressing panes

- `--target` takes a label or a UUID. UUIDs match globally. Labels are scoped to the sender's
  workspace (via `KELPI_PANE_ID`) unless `--workspace <name-or-id>` is passed; a bare label with
  neither scope is rejected, so a coordinator can't silently route into the wrong workspace. Never
  assume which pane is focused. From a plain shell, use a UUID, or
  `--target <label> --workspace <ws>`; `pane create` and `pane split` also accept `--workspace`
  alone.
- `--name` on `pane split` / `pane create` labels the new pane so it can be targeted at once.
  `pane name` relabels your pane, or the one `--target` names. `pane close` works the same way.
- Pane commands are request/response: success prints the resolved or new pane id, failure exits
  non-zero with an `Error: ...` / `Repair: ...` pair. Add `--json` for a machine-readable reply.
- `pane capture` reads a pane's screen (`--scrollback`, `--lines N`, `--settle <ms>` to wait for
  quiet output). WITHOUT `--target` it captures the CALLING pane, and the target is flag-only:
  `kelpi pane capture <uuid>` is rejected. Its `--json` reply carries a `revision`; pass it as
  `--if-revision <n>` to `pane send` / `pane send-key` to refuse the send if the screen changed.

## Sending text

`pane send` types the text into the target's PTY and presses Enter: a shell runs it as a command, an
interactive agent takes it as a prompt. `--bare` omits the Enter (autocomplete, partial input).

**TUI submit caveat.** When the target uses bracketed-paste mode (Claude Code, vim, ...), the
trailing Enter is intermittently swallowed by the paste and the message sits unsubmitted. For
interactive agents prefer the explicit two-step:

```bash
kelpi pane send     --target worker-1 "<prompt>"
kelpi pane send-key --target worker-1 enter
```

`pane send-key` accepts `enter`, `return`, `tab`, `escape`/`esc`, `space`, `backspace`,
`up`/`down`/`left`/`right` and `ctrl-c`, with the same targeting.

`pane sync on|off|toggle|status` mirrors keystrokes across every pane of your workspace (or
`--workspace`), e.g. `/compact` or an interrupt to all workers at once.
`pane sync exclude --target coordinator` opts one pane out (`include` undoes it); new panes join
while it is on.

## Keep the layout readable

`pane split` bisects its target 50/50 with no rebalancing, so looping the same split against the
same pane gives a half, a quarter, an eighth: unreadable slivers after 4 or 5 workers. Do NOT do
that. Spawn, then reflow:

```bash
kelpi layout select tiled                              # balanced grid
kelpi pane resize --target coordinator --ratio 0.65    # coordinator > its sibling
```

- `layout select main-vertical` / `main-horizontal` give one large pane plus the rest tiled, but
  "main" is the **focused** pane: whatever the user last focused, not necessarily the coordinator.
  There is no `kelpi pane focus`, and you should not steal focus to fix a layout: use `main-*` only
  when you know the coordinator is focused.
- `pane resize` addresses the pane by name, so it is focus-independent. `--ratio` is the pane's
  share of its split (above 0.5 makes it the larger side); `--grow` / `--shrink` nudge. It only
  rebalances the pane's *immediate* split, not the whole grid, and the share clamps to `[0.1, 0.9]`.

## Inventory: `pane list`, `workspace list`, `group list`

Panes get closed, crash, or move. Reconcile with `pane list` before sending and while polling, so
you skip dead workers instead of hanging. Use `--json` in scripts (`--current` for your workspace,
`--workspace` for another). The table's ID column is the full pane UUID, usable as `--target`; the
SESSION column is an agent session id, never a target.

Each `pane list --json` entry has `id`, `label`, `type` (`shell` / `markdown` / `scratchpad` /
`diff` / `csv` / `web`), `title`, `workspace_id`, `workspace_name`, `group_name`,
`working_directory`, `git_branch`, `status` (`idle` / `running` / `waitingForInput`),
`agent_session_id`, `agent`, `background_tasks`, `is_focused` and timestamps; with several tabs also
`tab_id`, `tab_number` and `is_active_tab`, and `is_focused` is then only true in the tab on screen.

```bash
# Which workers are alive, and what are they doing?
kelpi pane list --json | jq -r '.[] | select(.label | startswith("worker-")) | "\(.label)\t\(.status)"'
# A pane's UUID by label
uuid=$(kelpi pane list --json | jq -r '.[] | select(.label == "build") | .id')
```

`workspace list` inventories every workspace in sidebar order (collapsed groups included): `id`,
`name`, `pane_count`, `is_active`, optional `group_name` (`.group_name // "top-level"`),
`tab_count`, and `parent_id` / `parent_name` for a nested workspace. With the user's `gh` logged in,
entries whose branches have pull requests carry `pull_requests` (`number`, `title`, `url`, `state`,
`repo_id`, `branch`). `--parent <ws>` lists only one parent's nested workspaces, which is how an
orchestrator inventories its workers. It never falls back to listing everything (an empty `--parent`
is refused), so it is safe to pipe into `workspace delete`.

`group list` shows only *grouped* workspaces: each group's `id`, `name`, optional `color`, and
ordered `workspaces` (`id`, `name`). `group create`, `rename`, `delete`, `reorder`, `sort` and
`set-repo` rearrange the user's sidebar: use them only when asked.

## Tabs

A `<tab>` is its 1-based number, its id, or its name; without one, a verb acts on YOUR tab.
`pane move-to-tab` and `pane move-to-new-tab` move panes between tabs.

- **Leave the user's screen alone.** New tabs, copies and moves open in the background unless
  `--focus`. But `tab select` (alias `tab show`), `tab close-others` and closing the tab on screen
  DO change what the user sees and where their keyboard goes; do them only when asked.
- **Address destructive verbs by id.** Tab numbers shift whenever the user drags or opens a tab.
  Read the id from `kelpi tab list --json` (or the reply of `tab new`) and pass it to `tab close`,
  `close-others`, `tab merge` and `tab move-to-workspace`.
- **Closing asks about agents.** `tab close` and `close-others` refuse, with the counts, when the
  tabs hold agent sessions (your own pane is not counted), as `workspace delete` does. Pass
  `--force` only when the user asked for those agents to go.
- `tab new` lands just after your tab (or at the end, per the user's setting); `--kind same` copies
  YOUR pane, a shell opening where it is now.

## Workspaces

```bash
# Capture the id: a new workspace is not ACTIVE, so target it explicitly afterwards.
WS=$(kelpi workspace create --name api --path /dir --json | jq -r '.workspace_id')
```

- `--worktree <name>` creates a git worktree and opens the first pane in it (`--branch`, `--repo`,
  `--update-main` refine it): the way to isolate a worker on its own branch. The reply adds
  `worktree_path` and `branch`.
- `--nested` nests the workspace under yours (`--parent <ws>` under another): how an orchestrator
  spawns workers. Nesting is one level deep and exclusive with `--group`. `--collapse-parent` starts
  the parent collapsed with its first background worker.
- `--group <name>` creates the group if missing, except with `--worktree`, where it must exist.
- `--muted` stops a worker pinging the user (the coordinator watches it); `workspace mute` does it
  later. `--icon <emoji>` (or `workspace icon`) takes ONE emoji: give the workspaces you make an
  icon that says what they are for.
- `workspace rename` when a workspace's purpose has become clearer than its name; do not fake a
  rename with a label (`workspace label` sets sidebar labels). `workspace color` only when the user
  asked, or told you what a color means to them. Prefer the id over the name: a name another
  workspace shares is refused as ambiguous.
- `workspace move <ws> --parent <ws>` nests an existing workspace; `--group` / `--top-level` take it
  back out. Those two and `workspace profile` are fire-and-forget: an unknown name is a silent
  no-op.
- `workspace delete` deletes outright (no prompt), closing remaining panes, and refuses the last
  workspace. It refuses a workspace with agent sessions unless `--force`: pass that only when those
  agents may go. `--cascade` also deletes nested workspaces (without it they move up into its
  place). `--prune-worktree` also removes the worktree, never forced: a dirty or locked one is kept
  with a warning, and the exit code reflects deletes only. An *empty* workspace has no directory to
  prune, so delete it before closing its panes. `--stop-services` also stops its dev servers.

**Profiles.** `workspace create --profile <name>` or `workspace profile <ws> <name>` puts a
workspace on a named env-var set (for example a Claude account). It applies only to panes spawned
afterwards. See `kelpi --skill profiles`.

## Dev servers: `kelpi ps` and `kelpi kill`

Before you start a dev server, check whether your workspace already runs one, and on which port:

```bash
kelpi ps --current --json | jq -r '.[] | "\(.name)\t\([.ports[].port | tostring] | join(" "))"'
```

If it is listed, use it at that port instead of starting a second copy. Entries have `name`, `kind`
(`process`, `compose`, `container`), `ports` (`port`, `address`, `exposed`), `started_by`,
`foreground`, `directory` and `pane_id`. Plain `kelpi ps` covers every workspace; `--all` adds
services started outside Kelpi. Outside a pane, `--current --json` prints `[]`.

Stop your own servers when done, or before starting a fresh one on the same port:
`kelpi kill :3000`. A port names the whole service (every server of a turbo stack); `--member <pid>`
stops one process. If it reports "still running" after its 5 s wait (exit 1),
`kelpi kill <id> --force` ends it. A service started outside Kelpi is refused unless you pass
`--yes`: **ask the user first**, naming the process, and pass `--yes` only once they agree.

## Opening files

`kelpi open <path-or-url>` routes by type into the caller's workspace: a URL or host (`scheme://`,
`host:port`, `localhost`, an IPv4, a dotted host with a known TLD) opens a web pane; `.md` a
markdown preview; `.csv` / `.tsv` an editable table; images an image pane; `.html` / `.htm` / `.pdf`
a web pane; anything else is a usage error. Explicit paths (`./x`, `/x`, `~/x`) and existing files
stay local, and a bare word or unknown TLD is NOT a host: use `kelpi web open` for those. `--here`
reuses the calling pane (markdown, csv, image). Only the web route prints `open ok: <pane-uuid>`;
the others are fire-and-forget.

`kelpi md <file>` forces a markdown preview whatever the extension (a `.log`, a `.html` you want as
source). `kelpi diff [<path>]` opens a git diff pane for the cwd repo. Use these to show a worker's
output to the human.

`kelpi document` reads and edits open markdown and csv panes as JSON, guarded by a revision (or a
csv `generation`) so a stale write is refused. See `kelpi --skill documents`.

## Web panes

A `web` pane is an in-pane browser you can drive and observe from another pane: action verbs
(`web click`, `type`, `select`, `scroll`, `hover`, `key`), query verbs (`web text`, `attr`, `count`,
`exists`, `dom`), `web wait`, and `web exec` for custom JS. **Run `kelpi --skill web` before you
drive a page**: it covers selectors, waits, exec, the console and the element picker.

- `web open <url>` always creates a NEW pane and prints `open ok: <uuid>`; keep the UUID as
  `--target` for every other verb. `--private` keeps exploration out of the user's real session.
- Use `web wait` instead of shell sleep loops, and `web console` to read page errors.
- The verbs need a real `http(s)://` or `file://` page; injected scripts are unreliable on `data:`
  URLs.

## Agent lifecycle events

`kelpi event` is the hook entrypoint that keeps pane status current. `kelpi install-hooks` wires
Claude Code and Codex hooks to `event start`, `event stop`, `event resume`, `event session-start`,
`event session-end` and `event permission-request`; do not run those by hand. They exit 0 even when
Kelpi is unreachable. Workers may run `kelpi event error --message "..."` and
`kelpi event notification --title "Done" --body "..."`.

- While a Claude pane still has background shells or subagents in flight after its turn ends, it
  stays **running** rather than "waiting for input"; the count is `background_tasks` in
  `pane list --json`.
- `agent` in `pane list --json` (`"claude"` / `"codex"`) is the *last-known* kind, not proof an
  agent is attached now.
- Run Codex workers in their **own** panes. Codex hooks inherit `KELPI_PANE_ID`, so `codex exec`
  inside a Claude pane overwrites that pane's session id and kind.

## Plugins

Plugins add panes, views, commands, hooks and services. `plugin init`, `plugin validate` and
`plugin pack` work offline; `plugin dev` and `plugin install` run trusted code on the daemon's
machine. Read `kelpi --skill plugins` before authoring or installing one.

## When commands fail: `kelpi doctor`

If `kelpi` commands fail with `cannot reach Kelpi` or `no response from Kelpi`, run `kelpi doctor`
(`--json` for a report) before anything else. It prints `[PASS|FAIL|WARN] <name>: <detail>` and a
repair line per failure, for `transport`, `socket` / `resolve`, `ping`, `process`, `version`,
`hooks` and `codex-hooks`. It exits non-zero only on a FAIL.

- `ping` FAIL with `process` up means the app is wedged; no process means Kelpi is not running. Tell
  the user; do not restart their app or daemon yourself.
- `hooks` WARN means resumed sessions (`claude --continue` / `--resume`) never bind a session id, so
  scripts gating on `agent_session_id != null` skip them. Repair: `kelpi install-hooks`.
- `codex-hooks` passing while Codex panes never change status means the hooks are untrusted: run
  `/hooks` inside Codex and trust the Kelpi hooks.

Fire-and-forget commands print a `Warning:` on stderr and still exit 0 (`KELPI_SILENT=1` suppresses
it); `kelpi event` is silent by default (`KELPI_VERBOSE_HOOKS=1` shows it).

## Patterns

### Fan-out with markdown task and result files (recommended)

The coordinator writes one task file per worker (with the Write tool), spawns named panes, starts an
agent in each, and collects result files.

```bash
set -e
PROJECT_DIR="$(pwd)"
TASK_DIR="$PROJECT_DIR/.kelpi-tasks"; RESULT_DIR="$PROJECT_DIR/.kelpi-results"
WORKERS=("worker-1" "worker-2" "worker-3")
kelpi pane name coordinator
mkdir -p "$TASK_DIR" "$RESULT_DIR" && rm -f "$RESULT_DIR"/*.md     # clean previous results
for worker in "${WORKERS[@]}"; do             # each splits YOUR pane, in the background
  kelpi pane split --name "$worker"
  sleep 2                                     # let the surface initialise
done
kelpi layout select tiled
kelpi pane resize --target coordinator --ratio 0.65
for worker in "${WORKERS[@]}"; do
  kelpi pane send --target "$worker" "cd $PROJECT_DIR && claude -p 'Read $TASK_DIR/$worker.md and complete the task. Write results to $RESULT_DIR/$worker.md'"
  sleep 1
done
while true; do                                # wait, but stop if a worker pane vanished
  all_done=true
  for worker in "${WORKERS[@]}"; do
    [ -f "$RESULT_DIR/$worker.md" ] || { all_done=false; break; }
  done
  $all_done && break
  alive=$(kelpi pane list --json | jq -r '.[].label')
  for worker in "${WORKERS[@]}"; do
    if ! echo "$alive" | grep -qx "$worker" && [ ! -f "$RESULT_DIR/$worker.md" ]; then
      echo "worker $worker disappeared before producing output" >&2; exit 1
    fi
  done
  sleep 5
done
```

Then read each result file, synthesize, and close the workers
(`kelpi pane send --target worker-1 exit`). Add a timeout (say 5 minutes) and report which workers
did not finish. For more than 4 workers, spawn in batches of 3 or 4.



### Orchestrator with nested worker workspaces

When each worker needs a whole workspace (its own worktree, several panes, a web pane), nest the
workers under the orchestrator's workspace. A collapsed orchestrator row still shows when a worker
is running or waiting. Address each worker by the id you captured.

```bash
ORCH=$(kelpi pane list --current --json | jq -r '.[0].workspace_id')
WS=$(kelpi workspace create --nested --name worker-auth --worktree worker-auth --muted --collapse-parent --json \
  | jq -r '.workspace_id')
# The new workspace's first pane has no label; name it, then start the agent.
PANE=$(kelpi pane list --workspace "$WS" --json | jq -r '.[0].id')
kelpi pane name --target "$PANE" worker
kelpi pane send --target worker --workspace "$WS" claude
sleep 2
kelpi pane send --target worker --workspace "$WS" "Do the task in .kelpi-tasks/auth.md and write the result to .kelpi-results/auth.md"
kelpi workspace list --parent "$ORCH" --json                # inventory the workers
kelpi workspace delete "$WS" --force --prune-worktree       # one worker
kelpi workspace delete "$ORCH" --cascade --force            # the orchestrator and all its workers
```

A worker cannot nest workspaces of its own (its `--nested` create is refused); it splits panes
inside its workspace instead.

### Task and result files

Workers start with no shared context, so keep each task file self-contained, with absolute paths or
paths relative to the project root: `# Task`, then `## Context`, `## Objective`, `## Inputs`,
`## Expected Output` (write results to `.kelpi-results/<worker-name>.md`) and `## Constraints`. Have
workers answer with `# Result`, then `## Status` (completed | partial | failed), `## Summary`,
`## Changes Made` and `## Notes`. `.kelpi-tasks/` and `.kelpi-results/` are easy to `.gitignore`.
