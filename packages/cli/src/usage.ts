/**
 * Usage blocks preserve the legacy CLI's output conventions and include Kelpi extensions.
 *
 * Which STREAM a block goes to is part of the contract and differs per command: help flags
 * print to stdout and exit 0, error paths print the same block to stderr and exit 1 — except
 * the top-level usage and `graft --help`, which go to stderr even on the success path (a
 * shipped quirk, kept).
 */

export type Writer = (text: string) => void;

export const globalUsage = `Usage:
  kelpi --version
  kelpi --skill [<topic>]                               # the agent manual; agents: read it first
  kelpi document get|watch|edit|save|refresh|mode|csv-state|rows|csv-edit|sort|find|header-row [--help]
  kelpi plugin init|validate|pack|dev [--help]
  kelpi plugin list|contributions|install|enable|disable|reload|remove|history|rollback|logs [--help]
  kelpi plugin open|run|settings|watch|services|service-call|service-select [--help]
  kelpi event stop|start|error|notification|resume|session-start|session-end|permission-request [--agent claude|codex] [--message ...] [--title ...] [--body ...]
  kelpi pane split [--direction horizontal|vertical] [--path /dir] [--name <label>] [--target <name-or-uuid>] [--focus]
  kelpi pane create [--path /dir] [--name <label>] [--target <name-or-uuid>] [--focus]
  kelpi pane close [--target <name-or-uuid>] [--workspace <name-or-uuid>]
  kelpi pane name <name>
  kelpi pane resize [--target <name-or-uuid>] [--workspace <name-or-uuid>] (--ratio <0..1> | --grow [amt] | --shrink [amt])
  kelpi pane send [--bare] [--if-revision <n>] --target <name-or-uuid> [--workspace <name-or-uuid>] <command...>
  kelpi pane send-key [--if-revision <n>] --target <name-or-uuid> [--workspace <name-or-uuid>] <key>
  kelpi pane move [--focus] [left|right|up|down]
  kelpi pane move --target X (--above|--below|--left-of|--right-of) Y [--focus]
  kelpi pane move-to-workspace --to-workspace <name-or-uuid> [--create] [--focus]
  kelpi pane move-to-tab <tab> [--target <name-or-uuid>] [--above|--below|--left-of|--right-of <pane>] [--focus]
  kelpi pane move-to-new-tab [--target <name-or-uuid>] [--at <n> | --end] [--focus]
  kelpi pane list [--workspace <name-or-id> | --current] [--json] [--no-header]
  kelpi pane capture [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--lines N] [--scrollback] [--settle <ms>] [--json]
  kelpi pane sync (on|off|toggle|status) [--workspace <name-or-uuid>] [--json]
  kelpi pane sync exclude --target <name-or-uuid> [--workspace <name-or-uuid>]
  kelpi pane sync include --target <name-or-uuid> [--workspace <name-or-uuid>]
  kelpi pane id
  kelpi workspace list [--json] [--no-header]
  kelpi workspace create [--name "..."] [--path /dir] [--color blue] [--group <name>] [--profile <name>] [--muted] [--icon <emoji>] [--focus] [--json]
  kelpi workspace create --worktree <name> [--branch <name>] [--repo <path>] [--update-main] [--group <existing>] [--muted] [--icon <emoji>] [--focus]
  kelpi workspace create ... --agent claude|codex [--prompt "..." | --prompt-file <path|->] [--send]
  kelpi workspace move <name-or-id> (--group <name> | --top-level) [--index N]
  kelpi workspace delete <name-or-id> [<name-or-id> ...] [--force|-y] [--prune-worktree [--delete-branch]] [--stop-services] [--json]
  kelpi workspace profile <name-or-id> (<profile> | --clear)
  kelpi workspace label <name-or-id> (--set v | --add v | --remove v | --clear) [--json]
  kelpi workspace mute <name-or-id> [--off | --toggle] [--json]
  kelpi workspace rename <name-or-id> <new-name> [--json]
  kelpi workspace icon <name-or-id> (<emoji> | --clear) [--json]
  kelpi workspace color <name-or-id> <color> [--json]
  kelpi tab list [--workspace <name-or-id> | --all] [--json] [--no-header]
  kelpi tab new [--kind terminal|same|agent|web|scratchpad] [--url <url-or-path>] [--name <name>] [--at <n> | --end] [--workspace <name-or-id>] [--focus] [--json]
  kelpi tab select|duplicate|merge|split [<tab>] [--workspace <name-or-id>] [--json]
  kelpi tab close|close-others [<tab>] [--workspace <name-or-id>] [--force|-y] [--json]
  kelpi tab rename [<tab>] (<new-name> | --clear) [--json]
  kelpi tab move [<tab>] (--to <n> | --end) [--json]
  kelpi tab move-to-workspace [<tab>] --to-workspace <name-or-id> [--focus] [--json]
  kelpi group list [--json] [--no-header]
  kelpi group create <name> [--color blue]
  kelpi group rename <name-or-id> <new-name>
  kelpi group delete <name-or-id> [--cascade]
  kelpi group reorder <name-or-id> --order <id1,id2,...> [--json]
  kelpi group sort <name-or-id> --by name|last-activity|last-accessed [--desc] [--json]
  kelpi layout cycle
  kelpi layout select <name>
  kelpi open [--here] [--focus] <filepath>   # routes by file type: .md→markdown, .csv/.tsv→table, .html/.pdf/images→web pane
  kelpi md [--here] [--focus] <filepath>     # always opens a markdown preview pane
  kelpi diff [--focus] [<path>]
  kelpi graft start [--workspace <name-or-uuid>] [--repo <name-or-path>]
  kelpi graft stop [--workspace <name-or-uuid>] [--repo <name-or-path>]
  kelpi graft status [--json]
  kelpi web open [--private] [--focus] <url>
  kelpi web navigate <url> [--target <name-or-uuid>] [--workspace <name-or-uuid>]
  kelpi web url|back|forward|reload [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--hard]
  kelpi web capture [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--mode meta|text|screenshot]
  kelpi web private on|off [--target <name-or-uuid>] [--workspace <name-or-uuid>]
  kelpi web cookies list|clear|delete [...]
  kelpi web click <selector> [--target X] [--workspace Y] [--double] [--right] [--at x,y] [--json]
  kelpi web type <selector> <text> [--target X] [--workspace Y] [--submit] [--no-replace] [--json]
  kelpi web text <selector> [--target X] [--workspace Y] [--max-bytes N] [--json]
  kelpi web attr <selector> <attribute> [--target X] [--workspace Y] [--json]
  kelpi web count <selector> [--target X] [--workspace Y] [--json]
  kelpi web exists <selector> [--target X] [--workspace Y]   # exit 0 = yes, 1 = no
  kelpi web dom <selector> [--target X] [--workspace Y] [--max-bytes N] [--json]
  kelpi web wait (--selector <sel> | --url-match <substr-or-regex>) [--for visible|hidden|exists|count=N|text=X] [--timeout 10] [--target X] [--workspace Y] [--json]
  kelpi web select <selector> <value-or-label> [--target X] [--workspace Y] [--json]
  kelpi web scroll <selector> [--top|--bottom|--smooth] [--target X] [--workspace Y] [--json]
  kelpi web hover <selector> [--target X] [--workspace Y] [--json]
  kelpi web key <key-name> [--selector <sel>] [--target X] [--workspace Y] [--json]
  kelpi web console [--since N] [--level log|debug|info|warn|error] [--clear] [--follow] [--json]
  kelpi web exec (--file <path> | <js>) [--timeout 30] [--target X] [--workspace Y] [--json]
  kelpi ps [--workspace <name-or-id> | --current] [--all] [--json] [--no-header]   # dev servers, ports, containers
  kelpi kill <:port | id...> [--member <pid>] [--force] [--yes] [--no-wait] [--json]  # stop a service
  kelpi doctor [--json]                                   # IPC health check
  kelpi daemon restart|status|start                      # restart keeps running terminals and agents
  kelpi daemon stop [--force]                            # ends every terminal and agent; asks first
  kelpi daemon restart-old-terminals [--force]           # moves terminals off an older terminal host
  kelpi daemon import [--dry-run] [--force]              # brings workspaces over from the Nex app
  kelpi install-hooks [--claude-dir <dir>] [--codex-dir <dir>] [--link] [--dry-run] [--json]

`;

export const daemonUsage = `Usage:
  kelpi daemon status [--json]   Is the daemon running? Version, pid, ports, run dir
  kelpi daemon start             Start the daemon if it is not running
  kelpi daemon restart           Restart the daemon. Running terminals and agents are kept
  kelpi daemon stop [--force]    Stop the daemon. Every terminal and agent in it ends, so
                                 at a terminal it asks first; --force does not ask
  kelpi daemon restart-old-terminals [--force]
                                 Restart the terminals still on an older terminal host
                                 (status shows one) on the current host, resuming their
                                 agents, so the old host exits. Asks first at a terminal
  kelpi daemon import [--dry-run] [--force] [--from <db>] [--to <db>] [--json]
                                 Bring workspaces, panes and agent sessions over from the
                                 Nex app. Needs the daemon stopped, so run it from
                                 Terminal.app (a --dry-run works while it runs). A used
                                 Kelpi needs --force. kelpid --help has the details

Runs the kelpid bundled with this kelpi, so it works on the daemon's own machine.
To pick up a new daemon build, or to get a stuck one going again, use restart.

`;

export const installHooksUsage = `Usage:
  kelpi install-hooks [--claude-dir <dir>] [--codex-dir <dir>] [--command <prefix>] \\
                    [--link [--install-dir <dir>]] [--dry-run] [--json]

Wires the kelpi lifecycle hooks into Claude Code and (when present) Codex CLI, so
panes track agent status and session ids. Safe to re-run: it MERGES, preserving
unrelated hooks, deduping kelpi-managed ones (absolute-path and --agent variants
included) and normalising stale matchers.

Options:
  --claude-dir <dir>   Claude Code config directory (default ~/.claude).
  --codex-dir <dir>    Codex CLI config directory (default ~/.codex). Skipped
                       when the directory does not exist.
  --command <prefix>   What the hooks invoke (default: bare \`kelpi\` when this
                       binary is on PATH, else its absolute path).
  --link               Also symlink this CLI into the install directory.
  --install-dir <dir>  Where --link puts the symlink (default /usr/local/bin,
                       or \$KELPI_INSTALL_DIR). Never uses sudo: an unwritable
                       directory prints the command to run by hand.
  --skill-source <dir> Directory holding the bundled kelpi-agentic SKILL.md
                       (default: beside this binary; skipped when absent).
  --dry-run            Report what would change; write nothing.
  --json               Print one structured result object instead of progress.
  -h, --help           Show this help.

Writes nine Claude hooks (UserPromptSubmit/Stop/Notification/SessionStart,
matcher-less so resumed sessions bind too; SessionEnd; PermissionRequest with a
5 s timeout; PostToolUse and PostToolUseFailure, async, which put a pane back to
running after an answered prompt; and StopFailure, for a turn that ended on an
API error) and five Codex hooks with --agent codex (Codex has no SessionEnd or
Notification event; PermissionRequest carries the approval signal, and
PostToolUse resumes). An existing file is copied to
<file>.kelpi-backup before it changes; a file that is not valid JSON is refused,
never overwritten. The bundled kelpi-agentic skill is copied to
<claude-dir>/skills/kelpi-agentic/ when this build carries one.

Codex problems never fail the run: exit code follows the Claude half.

`;

export const paneCloseUsage = `Usage:
  kelpi pane close                          # close the calling pane (requires KELPI_PANE_ID)
  kelpi pane close --target <name-or-uuid>  # close a specific pane by label or UUID

Options:
  --workspace <name-or-uuid>  Scope label resolution to a specific workspace.
  -h, --help                  Show this help.

A bare positional argument is rejected on purpose — addressing a pane
other than the caller always goes through --target so a typo cannot
silently close the calling pane.

Exit codes: 0 on success, non-zero on failure (unknown target, ambiguous label,
transport failure, etc).

`;

export const paneSendUsage = `Usage:
  kelpi pane send [--bare] [--json] [--if-revision <n>] --target <name-or-uuid> [--workspace <name-or-uuid>] <command...>

Writes text to a pane's PTY and (unless --bare) presses Enter so it runs.

Options:
  --target <name-or-uuid>     Pane to write to. A UUID resolves globally; a
                              label needs a workspace scope (KELPI_PANE_ID or
                              --workspace) so it can't route to the wrong pane.
  --workspace <name-or-uuid>  Scope label resolution to a specific workspace.
  --bare                      Write the text without the trailing Enter (pair
                              with \`kelpi pane send-key\` to submit).
  --json                      Print the structured reply instead of the ack.
  --if-revision <n>           Send only if the pane's screen revision is still n
                              (from \`kelpi pane capture --json\`); otherwise write
                              nothing and exit 1 with "screen changed".
  -h, --help                  Show this help.

Works from outside a Kelpi pane (no KELPI_PANE_ID needed) when --target is a UUID
or --workspace is given. Exit codes: 0 on success, non-zero on failure.

`;

export const paneSplitUsage = `Usage:
  kelpi pane split [--direction horizontal|vertical] [--path /dir] [--name <label>] \\
                 [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--focus] [--json]

Splits a pane, creating a new one beside it. The new pane opens in the
background: focus stays where it is unless --focus is given.

Options:
  --target <name-or-uuid>     Pane to split (UUID = global, label needs scope).
  --workspace <name-or-uuid>  Scope label resolution, or (alone) split that
                              workspace's focused pane.
  --direction h|v             Split direction (default horizontal).
  --path /dir                 Working directory for the new pane.
  --name <label>              Label for the new pane.
  --focus                     Move focus to the new pane (default: background).
  --json                      Print the structured reply (incl. the new pane id).
  -h, --help                  Show this help.

Works from outside a Kelpi pane when --target or --workspace is given. The reply
carries the new pane's id. Exit codes: 0 on success, non-zero on failure.

`;

export const paneCreateUsage = `Usage:
  kelpi pane create [--path /dir] [--name <label>] [--workspace <name-or-uuid>] \\
                  [--target <name-or-uuid>] [--focus] [--json]

Adds a pane to a workspace (splitting the calling or focused pane, or creating
the first pane if the workspace is empty). The new pane opens in the
background: focus stays where it is unless --focus is given.

Options:
  --workspace <name-or-uuid>  Workspace to create the pane in.
  --target <name-or-uuid>     A pane whose workspace to create in (alternative
                              to --workspace).
  --path /dir                 Working directory for the new pane.
  --name <label>              Label for the new pane.
  --focus                     Move focus to the new pane (default: background).
  --json                      Print the structured reply (incl. the new pane id).
  -h, --help                  Show this help.

Works from outside a Kelpi pane when --workspace or --target is given. The reply
carries the new pane's id. Exit codes: 0 on success, non-zero on failure.

`;

export const paneNameUsage = `Usage:
  kelpi pane name <name>                              # rename the calling pane
  kelpi pane name --target <name-or-uuid> <name>      # rename a specific pane

Options:
  --target <name-or-uuid>     Pane to rename (UUID = global, label needs scope).
  --workspace <name-or-uuid>  Scope label resolution to a specific workspace.
  --json                      Print the structured reply instead of the ack.
  -h, --help                  Show this help.

Without --target the calling pane is renamed (requires KELPI_PANE_ID). The new
label is the sole positional argument. Exit codes: 0 on success, non-zero on
failure.

`;

export const paneMoveUsage = `Usage:
  kelpi pane move [--focus] <left|right|up|down>          # move the calling pane
  kelpi pane move --target X --below Y [--focus]          # dock pane X under pane Y
  kelpi pane move --target X --right-of Y [--focus]       # dock pane X beside pane Y

The directional form moves the calling pane (requires KELPI_PANE_ID) toward its
neighbour. The adjacent form is the CLI equivalent of GUI drag-and-drop: it
re-parents pane X onto an edge of pane Y (both name-or-uuid, resolved in the
same workspace). Either way the move happens in the background: focus stays
where it is unless --focus is given, which focuses the moved pane.

Adjacent options:
  --target <name-or-uuid>     Pane to move (X). Required for the adjacent form.
  --above <name-or-uuid>      Dock X above the anchor (Y).
  --below <name-or-uuid>      Dock X below the anchor.
  --left-of <name-or-uuid>    Dock X to the left of the anchor.
  --right-of <name-or-uuid>   Dock X to the right of the anchor.
  --workspace <name-or-uuid>  Scope label resolution to a specific workspace.
  --focus                     Focus the moved pane (default: background).
  --json                      Print the structured reply instead of the ack.
  -h, --help                  Show this help.

Exactly one edge (--above / --below / --left-of / --right-of) is required for
the adjacent form. Exit codes: 0 on success, non-zero on failure.

`;

export const paneMoveToTabUsage = `Usage:
  kelpi pane move-to-tab <tab> [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--focus] [--json]
  kelpi pane move-to-tab <tab> --target X (--above|--below|--left-of|--right-of) Y [--focus]

Moves a pane into another tab of its workspace (workspace-feature.md §12).
<tab> is the tab's number (as in kelpi tab list and ⌥⌘1-9), its id, or its
title. Without --target the calling pane moves (requires KELPI_PANE_ID). The
pane lands beside the tab's focused pane, or on an edge of the pane you name;
naming its own tab with an edge pane moves it there as kelpi pane move does.
The move happens in the background unless --focus is given, which shows the
tab and focuses the pane. Words after -- are tab names, even with a dash.

Options:
  --target <name-or-uuid>     Pane to move.
  --workspace <name-or-uuid>  Scope label resolution to a specific workspace.
  --above|--below|--left-of|--right-of <pane>
                              Dock beside this pane of the tab (name-or-uuid).
  --focus                     Show the tab and focus the pane.
  --json                      Print the structured reply instead of the ack.
  -h, --help                  Show this help.

Exit codes: 0 on success, non-zero on failure.

`;

export const paneMoveToNewTabUsage = `Usage:
  kelpi pane move-to-new-tab [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--at <n> | --end] [--focus] [--json]

Takes a pane out of its tab into a new tab of its own (⇧⌥⌘T in the window).
Without --target the calling pane moves (requires KELPI_PANE_ID). The new tab
goes just after the pane's tab unless --at or --end says otherwise. The move
happens in the background unless --focus is given.

Options:
  --target <name-or-uuid>     Pane to move.
  --workspace <name-or-uuid>  Scope label resolution to a specific workspace.
  --at <n>                    Put the new tab at position n (1 is first).
  --end                       Put the new tab after the last one.
  --focus                     Show the new tab.
  --json                      Print the structured reply instead of the ack.
  -h, --help                  Show this help.

A pane alone in its tab is refused (move the tab with kelpi tab move).
Exit codes: 0 on success, non-zero on failure.

`;

export const paneResizeUsage = `Usage:
  kelpi pane resize --ratio <0..1>                      # resize the calling pane
  kelpi pane resize --target <name-or-uuid> --ratio 0.4 # resize a specific pane
  kelpi pane resize --target coordinator --grow         # enlarge by a step
  kelpi pane resize --target worker-1 --shrink 0.1      # shrink by 0.1

Adjusts a pane's share of its immediate split against its sibling. Without
--target the calling pane is resized (requires KELPI_PANE_ID).

Options:
  --target <name-or-uuid>     Pane to resize (UUID = global, label needs scope).
  --workspace <name-or-uuid>  Scope label resolution to a specific workspace.
  --ratio <0..1>              Set the pane's share of its split exactly.
  --grow [amount]             Enlarge the pane's share (default step 0.05).
  --shrink [amount]           Shrink the pane's share (default step 0.05).
  --json                      Print the structured reply instead of the ack.
  -h, --help                  Show this help.

Exactly one of --ratio / --grow / --shrink is required. The effective share
is clamped to [0.1, 0.9]. Exit codes: 0 on success, non-zero on failure.

`;

export const paneCaptureUsage = `Usage:
  kelpi pane capture [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--lines N] [--scrollback] [--settle <ms>] [--json]

Prints a pane's terminal contents to stdout. Without --target, captures the
calling pane (requires KELPI_PANE_ID).

Options:
  --target <name-or-uuid>     Pane to read (UUID = global, label needs scope).
  --workspace <name-or-uuid>  Scope label resolution to a specific workspace.
  --lines N                   Limit to the last N lines (positive integer).
  --scrollback                Include the full scrollback, not just the viewport.
  --settle <ms>               Wait until the pane has had no output for <ms>
                              (positive integer) before reading, giving up after
                              10 s and reading the screen as it is then.
  --json                      Print the structured reply (text, revision, cursor,
                              alt_screen, settled) instead of the raw text.
  -h, --help                  Show this help.

The target is flag-only: a bare positional argument is rejected on purpose so
\`kelpi pane capture <uuid>\` can't silently fall back to capturing the caller.
Pass the --json revision to \`kelpi pane send --if-revision\` (or send-key) to
refuse the send if the screen changed since the capture.
Exit codes: 0 on success, non-zero on failure.

`;

export const paneListUsage = `Usage:
  kelpi pane list [--workspace <name-or-uuid> | --current] [--json] [--no-header]

Lists panes as a table (or a JSON array with --json), every tab's panes, tab
by tab. Once a workspace has more than one tab, the table gains a TAB column
(the tab's number, * on the tab on screen) and the JSON entries carry tab_id,
tab_number and is_active_tab.

Options:
  --workspace <name-or-uuid>  Only panes in this workspace.
  --current                   Only the calling pane's workspace (requires KELPI_PANE_ID).
  --json                      Print a JSON array instead of the table.
  --no-header                 Omit the table header row.
  -h, --help                  Show this help.

--workspace and --current are mutually exclusive. This command takes no
positional arguments. Exit codes: 0 on success, non-zero on failure.

`;

export const psUsage = `Usage:
  kelpi ps [--workspace <name-or-uuid> | --current] [--all] [--json] [--no-header]

Lists the dev servers, listening processes and Docker containers running on the
daemon's machine, each under the workspace whose pane started it: by following
the process back to the pane's shell, else by the folder it runs in. A process
stack (pnpm, turbo and its servers) is one row; so is a compose project.

By default it lists every workspace's services, plus services in a worktree or
repo folder that no workspace owns (a deleted worktree's stack, say).

Options:
  --workspace <name-or-uuid>  Only this workspace's services.
  --current                   Only the calling pane's workspace (requires KELPI_PANE_ID;
                              outside a pane it lists nothing: [] with --json).
  --all                       Also list services started outside Kelpi, and
                              agents' own local ports.
  --json                      Print a JSON array instead of the table.
  --no-header                 Omit the table header row.
  -h, --help                  Show this help.

Columns: WORKSPACE, SERVICE, PORTS, UP, MEM (resident memory of the whole
process stack; for containers, Docker's figure once a Kelpi window has asked
for it), CPU (percent of one core over the last scan interval; - before a
second scan, or when none ran in the last two minutes), STARTED BY (claude or codex for an agent's
background task, pane, pane (foreground), compose, agent for an agent's own
port, - when nothing is known), NOTE (the folder it runs in when that is not
its workspace's own, a deleted folder, a port other machines can reach).

A probe that could not run (lsof missing, Docker not answering) is a warning on
stderr; the rest of the list is still printed. --workspace and --current are
mutually exclusive. Exit codes: 0 on success, non-zero on failure.

`;

export const killUsage = `Usage:
  kelpi kill <:port | id> [<id> ...] [--member <pid-or-container>] [--force] [--yes] [--no-wait] [--json]

Stops a service that \`kelpi ps\` lists: by a port it listens on (:3000 or 3000),
or by its id (\`kelpi ps --json\`). A port names the whole service: :3000 on a
turbo stack stops every server in it, and the output names its ports.

  A pane's foreground job      Ctrl-C to that pane.
  A process stack              SIGTERM to every process in it (SIGKILL with --force).
  A compose project            Docker's stop for each container (kill with --force);
                               never \`down\`, so volumes and data stay.

It waits up to 5 s and says what is still running; \`kelpi kill --force <id>\`
then ends it, even after the stack's first process has exited. Kelpi itself,
its terminal hosts, pane shells, an agent's own port and other users'
processes are never stopped.

Options:
  --member <pid-or-container>  Only this process (and what runs under it) or this
                               container. A supervisor such as turbo may restart it.
  --force                      SIGKILL; Docker's kill.
  --yes                        Required to stop a service started outside Kelpi.
                               Agents: ask the user first.
  --no-wait                    Send the signals and return.
  --json                       Print the results as JSON.
  -h, --help                   Show this help.

Exit codes: 0 when everything stopped, 1 when something was refused or is still
running.

`;

export const paneSyncUsage = `Usage:
  kelpi pane sync (on|off|toggle|status) [--workspace <name-or-uuid>] [--json]
  kelpi pane sync exclude --target <name-or-uuid> [--workspace <name-or-uuid>]
  kelpi pane sync include --target <name-or-uuid> [--workspace <name-or-uuid>]

When \`on\`, every keystroke typed in any pane of the workspace is mirrored
to the other panes in the workspace. Use \`exclude\` / \`include\` to opt a
specific pane out of (or back into) the sync group. \`status\` reports the
current sync state without mutating it.

Excludes are ephemeral within a single on-cycle: any \`on\` / \`off\` /
\`toggle\` clears the exclusion set. Sequence is \`sync on\` first, then
\`sync exclude --target <pane>\`; running exclude while sync is off has
no effect on the next on-cycle.

Workspace defaults to the calling pane's workspace (via KELPI_PANE_ID)
when --workspace is not supplied.

`;

export const workspaceUsage = `Usage:
  kelpi workspace list|create|move|delete|profile|label|mute|rename|icon|color [...]

Subcommands:
  list      List every workspace (grouped + top-level).
  create    Create a new workspace (optionally with a git worktree, or nested
            under another workspace).
  move      Move a workspace into a group, to the top level, or under another
            workspace.
  delete    Delete one or more workspaces.
  profile   Assign or clear a workspace's profile.
  label     Set/add/remove/clear a workspace's labels.
  mute      Mute or unmute a workspace's notifications.
  rename    Rename a workspace.
  icon      Set or clear a workspace's sidebar icon.
  color     Set a workspace's color.

Run \`kelpi workspace <subcommand> --help\` for subcommand-specific usage.

`;

export const workspaceListUsage = `Usage:
  kelpi workspace list [--group <name-or-id>] [--parent <name-or-id>] [--json] [--no-header]

Lists workspaces as a table, or a JSON array with --json. Each entry
carries id, name, group, color, pane count, created_at, last_accessed_at,
last_activity_at, labels, muted, and the icon, agent session id and parent
(parent_id, parent_name) when present. Nested workspaces follow their parent,
and the table gains a PARENT column when any workspace is nested. A workspace
with more than one tab carries tab_count and active_tab_id, and the table
gains a TABS column.

Options:
  --group <name-or-id>  Only list workspaces in this group (with the
                        workspaces nested under them).
  --parent <name-or-id> Only list the workspaces nested under this one.
  --json                Print a JSON array instead of the table.
  --no-header           Omit the table header row.
  -h, --help            Show this help.

Exit codes: 0 on success, non-zero on failure.

`;

export const workspaceCreateUsage = `Usage:
  kelpi workspace create [--name "..."] [--path /dir] [--color blue] \\
                       [--group <name> | --parent <name-or-id> | --nested] \\
                       [--profile <name>] [--repo <path> | --no-repo] \\
                       [--muted] [--icon <emoji>] [--keep-emoji] [--focus | --collapse-parent] [--json]
  kelpi workspace create --worktree <name> [--branch <name>] [--repo <path>] \\
                       [--update-main | --no-update-main] \\
                       [--group <existing> | --parent <name-or-id> | --nested] [--muted] \\
                       [--icon <emoji>] [--keep-emoji] [--focus | --collapse-parent] [--json]
  kelpi workspace create ... --agent claude|codex \\
                       [--prompt "..." | --prompt-file <path|->] [--send]

Creates a new workspace and returns its id. The workspace is created in the
background: every window stays where it is (the sidebar points at the new row)
unless --focus is given.

Options:
  --name <name>      Workspace name. A name that starts with an emoji makes it
                     the icon: "🔥 auth" is stored as "auth" with a 🔥 icon,
                     unless --icon or --keep-emoji is given.
  --path /dir        Working directory for the workspace's first pane; with
                     --worktree, the source repo when neither --repo nor the
                     group's repository gives one.
  --color <color>    Workspace color.
  --group <name>     Place the workspace in this group (created if missing,
                     unless --worktree is given, which requires an existing group).
                     A group with a repository (\`kelpi group set-repo\`) starts the
                     workspace with that repository associated.
  --parent <ws>      Nest the workspace under this one (name or id) in the
                     sidebar. Nesting is one level deep, and a nested workspace
                     follows its parent's group (and that group's repository).
  --nested           Nest the workspace under the one this pane belongs to
                     (KELPI_PANE_ID): an orchestrator spawning its workers.
  --collapse-parent  On a background create, start the parent collapsed if
                     this is its first child; otherwise leave it as it is.
                     Requires --parent or --nested.
  --profile <name>   Assign a workspace profile at creation.
  --repo <path>      Repository to associate; with --worktree, the source repo
                     (defaults to the group's repository, then --path, then
                     the cwd).
  --no-repo          Ignore the group's repository for this workspace.
  --worktree <name>  Create a git worktree and open the first pane in it.
  --branch <name>    Branch for the worktree (defaults to the worktree name).
  --update-main      Fetch and branch off origin/<default> for the worktree (the
                     default in a group whose worktree switch is on).
  --no-update-main   Branch off the current HEAD even in such a group.
  --muted            Create the workspace with its notifications muted.
  --icon <emoji>     Give the workspace this sidebar icon (one emoji or symbol)
                     instead of its first letter.
  --keep-emoji       Keep a leading emoji in the name instead of making it the
                     icon.
  --focus            Switch every window to the new workspace (default: background).
  --agent <agent>    Start claude or codex in the first pane, with the command
                     the Kelpi host's settings name for it.
  --prompt <text>    Text for the agent. By default it is pasted into the
                     agent's input once the agent is ready, unsubmitted, for
                     you to edit and send.
  --prompt-file <path>
                     Read the prompt from a file (UTF-8); \`-\` reads stdin.
  --send             Submit the prompt at launch instead of pasting it.
  --json             Print the structured reply (incl. the new workspace id
                     and, with a prompt, prompt_file).
  -h, --help         Show this help.

--prompt, --prompt-file and --send need --agent. The command returns once
the workspace exists, without waiting for the agent: a prompt that could
not be delivered is reported in Kelpi windows, not here. The daemon keeps a
copy of the prompt for a day and the command prints its path
("prompt file: <path>").

Examples:
  kelpi workspace create --worktree eng-123 --agent claude --prompt "Fix the login timeout"
  gh issue view 42 | kelpi workspace create --name issue-42 --agent codex --prompt-file - --send

Exit codes: 0 on success, non-zero on failure; 1 also when the daemon
predates --muted or --agent and created the workspace without it.

`;

export const workspaceMoveUsage = `Usage:
  kelpi workspace move <name-or-id> (--group <name> | --top-level | --parent <ws>) [--index N]

Moves a workspace into a group, detaches it to the top level, or nests it
under another workspace. --group and --top-level also take a nested
workspace back out of its parent.

Options:
  --group <name>   Destination group (must already exist).
  --top-level      Detach the workspace from its current group or parent.
  --parent <ws>    Nest it under this workspace (name or id), or reorder it
                   among that workspace's nested ones. Refused, with the
                   reason, when that would nest more than one level deep.
  --index N        Position within the destination (0-based).
  -h, --help       Show this help.

Exactly one of --group / --top-level / --parent is required. Exit codes: 0 on
success, non-zero on failure (--group and --top-level are fire-and-forget, so
only --parent reports a refusal).

`;

export const workspaceDeleteUsage = `Usage:
  kelpi workspace delete <name-or-id> [<name-or-id> ...] [--force|-y] [--cascade] \\
                       [--prune-worktree [--delete-branch]] [--stop-services] [--json]

Deletes one or more workspaces (closing any remaining panes). Refuses to
delete the last remaining workspace.

Options:
  --force, -y        Delete even with running, waiting or inactive agent sessions.
  --cascade          Also delete the workspaces nested under it (their agents
                     count toward --force, and --prune-worktree covers them).
                     Without it, they move up into its place in the sidebar.
  --prune-worktree   Also remove the git worktrees Kelpi created for the
                     workspace (inside the worktree base path), on the Kelpi
                     host. Never forced: a worktree with uncommitted changes,
                     another worktree inside it, or another workspace using it
                     is kept, with a warning.
  --delete-branch    With --prune-worktree, also delete each removed worktree's
                     branch when every commit on it is on another branch or a
                     remote.
  --stop-services    Also stop the dev servers and containers the workspace runs
                     (what \`kelpi ps --workspace\` lists; nested ones too with
                     --cascade), once the delete has gone through.
  --json             Print a per-id JSON result array.
  -h, --help         Show this help.

Exit codes: 0 on success, non-zero if any delete failed.

`;

export const workspaceProfileUsage = `Usage:
  kelpi workspace profile <name-or-id> (<profile> | --clear)

Assigns or clears a workspace's profile.

Options:
  --clear        Clear the workspace's profile assignment.
  -h, --help     Show this help.

Exactly one of <profile> / --clear is required. Exit codes: 0 on success,
non-zero on failure.

`;

export const workspaceLabelUsage = `Usage:
  kelpi workspace label <name-or-id> --set <label> [--set <label> ...]
  kelpi workspace label <name-or-id> --add <label> [--add <label> ...]
  kelpi workspace label <name-or-id> --remove <label> [--remove <label> ...]
  kelpi workspace label <name-or-id> --clear

Reads, then rewrites a workspace's labels. Changes render live in the
sidebar and persist. Exactly one operation per invocation.

Options:
  --set <label>      Replace all labels with the given value(s).
  --add <label>      Add the given label(s), preserving existing ones.
  --remove <label>   Remove the given label(s).
  --clear            Remove all labels.
  --json             Print the structured reply (incl. resulting labels).
  -h, --help         Show this help.

Exit codes: 0 on success, non-zero on failure (unknown/ambiguous
workspace, etc).

`;

export const workspaceMuteUsage = `Usage:
  kelpi workspace mute <name-or-id> [--off | --toggle] [--json]

Mutes a workspace's notifications. A muted workspace's agents keep their
pane status (\`kelpi pane list --json\` still reports waitingForInput) but
post no desktop notification, play no sound and bounce no dock. The
setting persists and syncs to every attached client.

Options:
  --off          Unmute instead.
  --toggle       Flip the current state; prints the state it produced.
  --json         Print the structured reply (incl. the resulting muted state).
  -h, --help     Show this help.

Exit codes: 0 on success, non-zero on failure (unknown/ambiguous
workspace, --off together with --toggle).

`;

export const workspaceRenameUsage = `Usage:
  kelpi workspace rename <name-or-id> <new-name> [--json] [--keep-emoji]

Renames a workspace, like the sidebar's inline rename (Shift-Cmd-R). The
new name is trimmed; it may not be empty, and another workspace may
already have it (a name that matches two workspaces then needs the id).
Renaming to the current name succeeds and changes nothing. The new name
syncs to every attached client.

A new name that starts with an emoji makes it the workspace's icon,
replacing the icon it had: "🔥 auth" is stored as "auth" with a 🔥 icon,
and that stored name is what the reply reports. Afterwards the workspace
answers to "auth", and to "🔥 auth" as well.

Options:
  --keep-emoji   Keep a leading emoji in the name and leave the icon alone.
  --json         Print the structured reply (workspace_id, workspace_name,
                 old_name).
  -h, --help     Show this help.

Exit codes: 0 on success, non-zero on failure (unknown/ambiguous
workspace, empty new name).

`;

export const workspaceIconUsage = `Usage:
  kelpi workspace icon <name-or-id> (<emoji> | --clear) [--json]

Sets a workspace's sidebar icon, like the sidebar's Change Icon. The icon
is one emoji or symbol; a ZWJ sequence, flag or skin tone counts as one.
--clear goes back to the workspace's first letter. Setting the icon it
already has succeeds and changes nothing. The icon syncs to every
attached client.

Options:
  --clear        Remove the icon instead.
  --json         Print the structured reply (workspace_id, workspace_name,
                 icon, old_icon).
  -h, --help     Show this help.

Exit codes: 0 on success, non-zero on failure (unknown/ambiguous
workspace, not one emoji, an emoji together with --clear).

`;

export const workspaceColorUsage = `Usage:
  kelpi workspace color <name-or-id> <color> [--json]

Sets a workspace's color, like the sidebar's and the inspector's color
picker. The color is one of red, orange, yellow, green, blue, purple,
pink, gray, black, white. A workspace always has a color, so there is no
--clear. Setting the color it already has succeeds and changes nothing.
The color syncs to every attached client.

Options:
  --json         Print the structured reply (workspace_id, workspace_name,
                 color, old_color).
  -h, --help     Show this help.

Exit codes: 0 on success, non-zero on failure (unknown/ambiguous
workspace, not one of the ten colors).

`;

/** Shared by every `kelpi tab` verb that acts on one tab. */
const TAB_ADDRESSING = `<tab> is the tab's number (1 is first, as ⌥⌘1-9 count), its id, or the title
the tab bar shows (exactly, then ignoring case; two tabs with one title are
refused). A number in range is always the position; past the last tab it is
tried as a title. A tab id is found in any workspace. Without <tab> the calling
pane's own tab is meant (requires KELPI_PANE_ID); a blank <tab> is refused.
--workspace names the workspace (name or id); without it the calling pane's
workspace, else the one on screen. Words after -- are names, even with a dash.`;

export const tabUsage = `Usage:
  kelpi tab list|new|select|rename|move|close|close-others|duplicate|merge|split|move-to-workspace [...]

Every workspace has tabs in the title bar, and each tab its own split layout
(workspace-feature.md §12).

Subcommands:
  list               List a workspace's tabs, or every workspace's with --all.
  new                Open a new tab (in the background unless --focus).
  select             Show a tab (alias: show).
  rename             Name a tab, or --clear its name.
  move               Move a tab to another position.
  close              Close a tab and every pane in it.
  close-others       Close every other tab of the workspace.
  duplicate          Open a copy of a tab beside it.
  merge              Merge a tab into the one before it.
  split              Give each pane of a tab its own tab.
  move-to-workspace  Move a tab to another workspace.

See also kelpi pane move-to-tab and kelpi pane move-to-new-tab.
Run \`kelpi tab <subcommand> --help\` for subcommand-specific usage.

`;

export const tabListUsage = `Usage:
  kelpi tab list [--workspace <name-or-id> | --all] [--json] [--no-header]

Lists a workspace's tabs: TAB (its number), ACTIVE (● on the tab on screen),
TITLE (what the tab bar shows), PANES, STATUS (its busiest pane) and ID. With
--json each entry also carries name (null while it is named after its pane),
pane_ids, zoomed and its workspace.

Options:
  --workspace <name-or-id>  This workspace (default: the calling pane's, else the
                            one on screen).
  --all                     Every workspace's tabs, with a WORKSPACE column.
  --json                    Print a JSON array instead of the table.
  --no-header               Omit the table header row.
  -h, --help                Show this help.

Exit codes: 0 on success, non-zero on failure.

`;

export const tabNewUsage = `Usage:
  kelpi tab new [--kind terminal|same|agent|web|scratchpad] [--name <name>]
                [--url <url>] [--at <n> | --end] [--workspace <name-or-id>]
                [--focus] [--json]

Opens a new tab with one pane in it. Without --kind it opens what Settings ▸
Workspaces "A new tab opens" says; "same" opens the kind of the focused pane.
The tab opens in the background unless --focus is given, which shows it.

Options:
  --kind <kind>             terminal, same, agent, web or scratchpad.
  --url <url>               A web tab at this address (implies --kind web; a
                            bare host gets https://, as kelpi web open does).
  --name <name>             Name the tab (default: named after its pane).
  --at <n>                  Put it at position n (1 is first).
  --end                     Put it after the last tab.
  --workspace <name-or-id>  The workspace (default: the calling pane's, else the
                            one on screen).
  --focus                   Show the new tab.
  --json                    Print the structured reply instead of the ack.
  -h, --help                Show this help.

Without --at or --end the tab goes where Settings "New tabs go" says.
Exit codes: 0 on success, non-zero on failure.

`;

export const tabSelectUsage = `Usage:
  kelpi tab select [<tab>] [--workspace <name-or-id>] [--json]
  kelpi tab show [<tab>] [--workspace <name-or-id>] [--json]

Shows a tab in its workspace: it becomes that workspace's tab on screen. It does
not switch workspaces, as pane split --focus does not; a window looking at
another workspace stays where it is.

${TAB_ADDRESSING}

Exit codes: 0 on success, non-zero on failure.

`;

export const tabRenameUsage = `Usage:
  kelpi tab rename <tab> <new-name> [--workspace <name-or-id>] [--json]
  kelpi tab rename <new-name>                 # the calling pane's tab
  kelpi tab rename [<tab>] --clear            # named after its pane again

Names a tab. A tab with no name is named after its focused pane.

${TAB_ADDRESSING}

Exit codes: 0 on success, non-zero on failure.

`;

export const tabMoveUsage = `Usage:
  kelpi tab move [<tab>] --to <n> [--workspace <name-or-id>] [--json]
  kelpi tab move [<tab>] --end [--workspace <name-or-id>] [--json]

Moves a tab to position n (1 is first), or after the last tab.

${TAB_ADDRESSING}

Exit codes: 0 on success, non-zero on failure.

`;

export const tabCloseUsage = `Usage:
  kelpi tab close [<tab>] [--workspace <name-or-id>] [--force|-y] [--json]

Closes a tab and every pane in it (each can be reopened with ⇧⌘T). A
workspace's only tab never closes; delete the workspace instead.

A tab whose panes hold agent sessions (running, waiting for input, or
resumable) is refused with the counts, as kelpi workspace delete is; pass
--force (or -y) to close it anyway. Your own pane is not counted, so an agent
can close its own tab. With --json a refusal prints its counts and exits 1.

${TAB_ADDRESSING}

Exit codes: 0 on success, non-zero on failure.

`;

export const tabCloseOthersUsage = `Usage:
  kelpi tab close-others [<tab>] [--workspace <name-or-id>] [--force|-y] [--json]

Closes every tab of the workspace but this one, with their panes. Refused,
with the counts, when those tabs hold agent sessions; pass --force (or -y) to
close them anyway, as with kelpi tab close.

${TAB_ADDRESSING}

Exit codes: 0 on success, non-zero on failure.

`;

export const tabDuplicateUsage = `Usage:
  kelpi tab duplicate [<tab>] [--workspace <name-or-id>] [--focus] [--json]

Opens a copy of a tab just after it, with the same layout (what each kind of
pane becomes is in workspace-feature.md §12.5). The copy opens in the
background unless --focus is given.

${TAB_ADDRESSING}

Exit codes: 0 on success, non-zero on failure.

`;

export const tabMergeUsage = `Usage:
  kelpi tab merge [<tab>] [--workspace <name-or-id>] [--json]

Merges a tab into the one before it: its panes join that tab's layout. The
first tab has nothing before it to merge into.

${TAB_ADDRESSING}

Exit codes: 0 on success, non-zero on failure.

`;

export const tabSplitUsage = `Usage:
  kelpi tab split [<tab>] [--workspace <name-or-id>] [--json]

Gives each pane of a tab its own tab, in layout order, just after it.

${TAB_ADDRESSING}

Exit codes: 0 on success, non-zero on failure.

`;

export const tabMoveToWorkspaceUsage = `Usage:
  kelpi tab move-to-workspace [<tab>] --to-workspace <name-or-id> [--workspace <name-or-id>] [--focus] [--json]

Moves a tab, with its panes, to another workspace. A workspace's only tab can
move too: the workspace is left with a new empty tab. The move happens in the
background unless --focus is given, which follows it.

${TAB_ADDRESSING}

Exit codes: 0 on success, non-zero on failure.

`;

export const groupUsage = `Usage:
  kelpi group list|create|rename|delete|reorder|sort|set-repo [...]

Subcommands:
  list      List groups, their member workspaces and their repository.
  create    Create a new group.
  rename    Rename a group.
  delete    Delete a group (children promote unless --cascade).
  reorder   Rewrite a group's member order from an explicit id list.
  sort      Sort a group's members by name|last-activity|last-accessed.
  set-repo  Set or clear a group's repository and its worktree switch.

Run \`kelpi group <subcommand> --help\` for subcommand-specific usage.

`;

export const groupCreateUsage = `Usage:
  kelpi group create <name> [--color <color>] [--keep-emoji]

Creates a new, empty workspace group. Use -- before a name that starts
with a dash. A name that starts with an emoji makes it the group's icon:
"🔥 team" is stored as "team" with a 🔥 icon.

Options:
  --color <color>  Group color, e.g. blue.
  --keep-emoji     Keep a leading emoji in the name instead of making it the
                   icon.
  -h, --help       Show this help.

Exit codes: 1 on a usage error, otherwise 0, even when Kelpi is not
running (a warning). Check with kelpi group list.

`;

export const groupRenameUsage = `Usage:
  kelpi group rename <name-or-id> <new-name> [--keep-emoji]

Renames a group. Use -- before a name that starts with a dash. A new name
that starts with an emoji makes it the group's icon, replacing the icon
it had.

Options:
  --keep-emoji     Keep a leading emoji in the name and leave the icon alone.
  -h, --help       Show this help.

Exit codes: 1 on a usage error, otherwise 0, even when no group matches
<name-or-id> or Kelpi is not running (a warning). Check with
kelpi group list.

`;

export const groupDeleteUsage = `Usage:
  kelpi group delete <name-or-id> [--cascade]

Deletes a group. Its workspaces move to the top level, unless --cascade
deletes them too. Use -- before a name that starts with a dash:
kelpi group delete -- --help

Options:
  --cascade        Also delete the group's workspaces, closing their panes.
  -h, --help       Show this help.

Exit codes: 1 on a usage error, otherwise 0, even when no group matches
<name-or-id> or Kelpi is not running (a warning). Check with
kelpi group list.

`;

export const groupSetRepoUsage = `Usage:
  kelpi group set-repo <name-or-id> <path> [--worktree | --no-worktree] [--json]
  kelpi group set-repo <name-or-id> --none [--json]
  kelpi group set-repo <name-or-id> --worktree | --no-worktree [--json]

Sets a group's repository: new workspaces created in the group start with it
associated. <path> may be anywhere inside the repository (a linked worktree
names its main repository); it is registered if it is not already. --none
clears it.

With the worktree switch on, a new workspace in the group also creates a git
worktree branched off the latest origin/<default> (a fetch first; the local
main is never touched). The switch needs a repository, and clearing the
repository turns it off.

Options:
  --none           Clear the group's repository (and its worktree switch).
  --worktree       New workspaces create a worktree from latest main.
  --no-worktree    New workspaces only associate the repository.
  --json           Print the structured reply.
  -h, --help       Show this help.

Exit codes: 0 on success, non-zero on failure.

`;

export const groupReorderUsage = `Usage:
  kelpi group reorder <name-or-id> --order <id1,id2,...> [--json]

Rewrites a group's member order to the given sequence. Each token is a
workspace UUID or a name unique within the group. Members omitted from
--order keep their relative order at the tail; a token that isn't a member
is an error. Changes render live and persist.

Options:
  --order <list>   Comma- or space-separated member ids/names.
  --json           Print the structured reply (incl. resulting order).
  -h, --help       Show this help.

Exit codes: 0 on success, non-zero on failure.

`;

export const groupSortUsage = `Usage:
  kelpi group sort <name-or-id> --by name|last-activity|last-accessed [--desc] [--json]

Sorts a group's members by a known key. Default direction is ascending;
pass --desc for descending (e.g. most-recently-active first). Changes
render live and persist.

Sort keys:
  name             Alphabetical by workspace name (case-insensitive).
  last-activity    Most recent pane activity in the workspace.
  last-accessed    When the workspace was last opened (alias: last-modified).

Options:
  --by <key>       One of the sort keys above.
  --desc           Reverse the sort direction.
  --json           Print the structured reply (incl. resulting order).
  -h, --help       Show this help.

Exit codes: 0 on success, non-zero on failure.

`;

export const layoutUsage = `Usage:
  kelpi layout cycle|select [...]

Subcommands:
  cycle     Switch the calling pane's workspace to the next layout.
  select    Apply a named layout to the calling pane's workspace.

Run \`kelpi layout <subcommand> --help\` for subcommand-specific usage.

`;

export const layoutCycleUsage = `Usage:
  kelpi layout cycle

Switches the calling pane's workspace to the next layout, in the order
even-horizontal, even-vertical, main-horizontal, main-vertical, tiled.

Options:
  -h, --help       Show this help.

Exit codes: 0, even outside a Kelpi pane, where it does nothing.

`;

export const layoutSelectUsage = `Usage:
  kelpi layout select <name>

Applies a layout to the calling pane's workspace.
Valid layouts: even-horizontal, even-vertical, main-horizontal, main-vertical, tiled

Options:
  -h, --help       Show this help.

Exit codes: 0, even for a name that is not a layout (nothing changes) and
outside a Kelpi pane (nothing happens); 1 when <name> is missing in a pane.

`;

export const graftUsage = `Usage:
  kelpi graft start [--workspace <name-or-uuid>] [--repo <name-or-path>]
  kelpi graft stop  [--workspace <name-or-uuid>] [--repo <name-or-path>]
  kelpi graft status [--json]

With no filters, start/stop default to the caller's workspace
(requires KELPI_PANE_ID). Use --repo to target a single
association; use --workspace to scope across every association
in another workspace.

`;

export const webUsage = `Usage:
  kelpi web open      [--private] [--focus] <url>
  kelpi web navigate  [--target <name-or-uuid>] [--workspace <name-or-uuid>] <url>
  kelpi web url       [--target <name-or-uuid>] [--workspace <name-or-uuid>]
  kelpi web back     [--target <name-or-uuid>] [--workspace <name-or-uuid>]
  kelpi web forward  [--target <name-or-uuid>] [--workspace <name-or-uuid>]
  kelpi web reload   [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--hard]
  kelpi web capture  [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--mode meta|text|screenshot]
  kelpi web tabs        [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--json] [--no-header]
  kelpi web tab-new     [<url>] [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--no-focus | --focus]
  kelpi web tab-close   <ref> [--target <name-or-uuid>] [--workspace <name-or-uuid>]
  kelpi web tab-select  <ref> [--target <name-or-uuid>] [--workspace <name-or-uuid>]
  kelpi web console     [--target ...] [--workspace ...] [--since N] [--level log|debug|info|warn|error] [--clear] [--follow] [--json]
  kelpi web inspect     [--target ...] [--workspace ...] [--send-to <pane>] [--submit] [--disarm]
  kelpi web inspect-result [--target ...] [--workspace ...] [--clear] [--json]
  kelpi web private    on|off [--target ...] [--workspace ...]
  kelpi web cookies    list|clear|delete [...]
  kelpi web click   [--target ...] [--workspace ...] <selector> [--double] [--right] [--at x,y] [--json]
  kelpi web type    [--target ...] [--workspace ...] <selector> <text> [--submit] [--no-replace] [--json]
  kelpi web text    [--target ...] [--workspace ...] <selector> [--max-bytes N] [--json]
  kelpi web attr    [--target ...] [--workspace ...] <selector> <attribute> [--json]
  kelpi web count   [--target ...] [--workspace ...] <selector> [--json]
  kelpi web exists  [--target ...] [--workspace ...] <selector>   # exit 0 = yes, 1 = no
  kelpi web dom     [--target ...] [--workspace ...] <selector> [--max-bytes N] [--json]
  kelpi web wait    [--target ...] [--workspace ...] (--selector <sel> | --url-match <sub-or-regex>) [--for visible|hidden|exists|count=N|text=X] [--timeout 10] [--json]
  kelpi web select  [--target ...] [--workspace ...] <selector> <value-or-label> [--json]
  kelpi web scroll  [--target ...] [--workspace ...] <selector> [--top|--bottom|--smooth] [--json]
  kelpi web hover   [--target ...] [--workspace ...] <selector> [--json]
  kelpi web key     [--target ...] [--workspace ...] <key-name> [--selector <sel>] [--json]
  kelpi web exec    [--target ...] [--workspace ...] (--file <path> | <js>) [--timeout S] [--json]

\`web exec\` runs author-supplied JS inside an async wrapper with
$ / $$ / kelpi bound to __kelpiAct.find / __kelpiAct.findAll / __kelpiAct.
A single trailing expression is returned automatically; for
multi-statement scripts, use an explicit \`return\`. \`--timeout\`
bounds how long the CLI waits for a reply (default 30s, since
\`kelpi.wait\` alone can run for 10s).

\`web console --follow\` streams new console lines as they arrive
(one JSON object per line with --json) until Ctrl-C.

\`open\`, \`navigate\`, and \`tab-new\` resolve local file paths: an
explicit path (./x, ../x, /x, ~/x), or a bare name that matches a
file with an extension in the current directory, is converted to
a \`file://\` URL — so \`kelpi web open foo.html\` just works. Bare
hostnames (example.com) and single-label hosts (app, api) stay
URLs; use ./name to force a local path.

When invoked from outside a Kelpi pane, --target must be a UUID
or --workspace <name-or-id> must be passed (label resolution
needs an explicit workspace scope).

For \`click\`, \`type\`, and \`select\`, use \`--\` to terminate options
when the positional payload looks like a flag (e.g. typing the
literal string "--submit" into a search box, or selecting an
option whose value is "--json"):
  kelpi web type css:#i -- --submit
  kelpi web select css:#s -- --json

`;

export const webCookiesUsage = `Usage:
  kelpi web cookies list   [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--json]
  kelpi web cookies clear  [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--domain <d>] [--all]
  kelpi web cookies delete <name> [--domain <d>] [--target <name-or-uuid>] [--workspace <name-or-uuid>]

--all on \`clear\` removes cookies AND caches/local storage/indexed db for
this pane's data store. Without --domain, \`clear\` removes every cookie.

`;

/** Print a stored block through a writer (stdout for help, stderr for errors). */
export function printUsageBlock(block: string, write: Writer): void {
    write(block);
}

/** One installed plugin's `kelpi <name>` verb, as the daemon's `cli-list` action reports it (#391). */
export interface PluginVerbListing {
    readonly name: string;
    readonly summary: string;
    readonly pluginID: string;
    readonly pluginName: string;
    readonly enabled: boolean;
}

/**
 * The `Plugin commands:` block `kelpi --help` appends after `globalUsage`: one `# <plugin name>`
 * line per plugin, then one `  kelpi <name>  <summary>` line per verb, summaries aligned across
 * the block and `(disabled)` after the name of a verb whose plugin is off. Empty when there are
 * no plugin verbs, so the help output is exactly `globalUsage` then. Control characters (C0, DEL,
 * C1) are dropped from plugin names and summaries, so a stray newline or escape cannot break or
 * recolour the block.
 */
export function pluginVerbsUsage(verbs: readonly PluginVerbListing[]): string {
    if (verbs.length === 0) return '';
    const printable = (text: string): string => text.replace(/\t/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
    const sorted = [...verbs].sort(
        (a, b) =>
            a.pluginName.localeCompare(b.pluginName) || a.pluginID.localeCompare(b.pluginID) || a.name.localeCompare(b.name)
    );
    const label = (verb: PluginVerbListing): string => `kelpi ${verb.name}${verb.enabled ? '' : ' (disabled)'}`;
    const width = Math.max(...sorted.map((verb) => label(verb).length));
    const lines = ['Plugin commands:'];
    let plugin: string | undefined;
    for (const verb of sorted) {
        if (verb.pluginID !== plugin) {
            plugin = verb.pluginID;
            lines.push(`  # ${printable(verb.pluginName)}`);
        }
        lines.push(`  ${label(verb).padEnd(width)}  ${printable(verb.summary)}`);
    }
    return `${lines.join('\n')}\n\n`;
}
