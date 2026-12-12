# kelpi CLI: behavioral specification

Source of truth: `packages/cli/src` (entry `packages/cli/src/cli.ts`, one module per command
family under `packages/cli/src/commands/`), the installer under `packages/cli/src/install/`
and the doctor checks under `packages/cli/src/doctor/`. The code comments cite this document
by section number.

This document is a contract. The daemon keeps this exact CLI working unchanged (same wire
protocol, same reply envelopes), and the CLI reproduces every behavior described here: flags,
parsing rules, stdout/stderr text, exit codes, timeouts, and routing heuristics. Where the CLI
keeps a quirk of the pre-port `kelpi` binary on purpose, section 20 records why.

Terminology used throughout:

- "fire-and-forget": the CLI opens a connection, writes one JSON line, closes, and exits 0
  regardless of what the server does. Transport failure does NOT change the exit code
  (still 0), it only prints a `Warning:` to stderr (suppressible, see section 5.6).
- "request/response": the CLI writes one JSON line, then reads until the server closes the
  connection (EOF), decodes the reply, and exits non-zero on any failure.
- "the caller pane": the pane identified by the `KELPI_PANE_ID` environment variable, which
  the app injects into every PTY it spawns.

---

## 1. Scope and role

`kelpi` is a single dependency-free Node bundle, `packages/cli/dist/kelpi.js` (shebang'd and
executable), symlinked into `/usr/local/bin` (or `$KELPI_INSTALL_DIR`) by
`kelpi install-hooks --link` (section 17). It has two jobs:

1. **Agent hook entrypoint** (`kelpi event ...`): Claude Code and Codex CLI lifecycle hooks
   call it on every Stop/Start/Notification/SessionStart/SessionEnd fire. These must be
   silent, fast, and never fail (exit 0 even when the app is not running). Claude Code's
   PermissionRequest hook also calls it, and waits for its answer (section 8.7).
2. **Scripting/orchestration surface**: everything else (`pane`, `workspace`, `group`,
   `layout`, `open`, `md`, `diff`, `document`, `graft`, `web`, `ps`, `plugin`, `doctor`, `install-hooks`). These are used
   by humans and by orchestrator agents (the `kelpi-agentic` skill), and mostly follow
   request/response semantics with meaningful exit codes.

The CLI is not a daemon. Most commands parse arguments, optionally read stdin, send one
socket request, print a result and exit. Offline plugin authoring commands create or inspect
local files. `plugin dev` maintains a watch loop and temporary snapshots for its process
lifetime; its accepted installations and history belong to the daemon.

### 1.1 Build/packaging (current)

- Bundled with esbuild by `pnpm --filter @kelpi/cli build` (`packages/cli/scripts/bundle.mjs`):
  entry `packages/cli/src/main.ts`, platform node, ESM, no external dependencies, a
  `#!/usr/bin/env node` banner and mode 0755, so `dist/kelpi.js` runs from anywhere (a checkout
  with no `node_modules` beside it included).
- `kelpi install-hooks --link` symlinks it into the install directory (section 17). The symlink
  is only a symlink: version identity is compiled in (see 3.1), so a copy would report the same
  version.
- The packaged app ships a launcher named `kelpi` that execs the bundle under the app's own
  Node; `install-hooks` treats a `PATH` entry resolving to that launcher as "this binary"
  (`packages/cli/src/install/self.ts:64`).

---

## 2. Wire protocol basics

- Transport: Unix domain socket at `/tmp/kelpi.sock` (default) or TCP to `127.0.0.1`-bound
  listener (opt-in via `KELPI_SOCKET`, see section 4). A TCP connection first presents the
  daemon's control secret (5.1, wire-protocol.md §1.3).
- Framing: the client sends exactly one JSON object serialized on a single line, terminated
  by `\n`. Field types are native JSON (strings, numbers, booleans, arrays); the top-level
  discriminator key is `"command"`.
- Reply (request/response commands only): the server writes a single newline-terminated
  JSON line and then closes the connection. The client reads until EOF and parses the
  accumulated bytes as one JSON object. Success replies are `{"ok": true, ...}`; failures
  are `{"ok": false, "error": "<message>", ...extra fields...}`.
- Streaming (including `web-console` with `"follow": true`, `plugin watch` and `document watch`): after the first reply line the
  server keeps the connection open and writes one JSON object per line per event until the
  client closes or the server ends the stream.

Example request (as bytes on the wire):

```json
{"command":"pane-close","target":"worker-1","pane_id":"9C2B9A2E-1111-2222-3333-444455556666","workspace":"alpha"}
```

Example success reply:

```json
{"ok":true,"pane_id":"0A1B2C3D-....","label":"worker-1","workspace_name":"alpha"}
```

Example failure reply:

```json
{"ok":false,"error":"no pane matched target 'worker-1'"}
```

---

## 3. Global invocation

```
kelpi <subcommand> [args...]
```

Top-level subcommands: `event`, `pane`, `workspace`, `group`, `tab` (§12a), `layout`, `open`, `md`,
`diff`, `document`, `graft`, `web`, `ps` ([running services](#running-services-kelpi-ps)),
`plugin` ([plugin commands](#plugin-commands)), `doctor`, `install-hooks` (section 17), plus the pseudo-subcommands
`--version`/`version`, `--skill` and `--help`/`-h`/`help` (`packages/cli/src/cli.ts`, the last via
`isHelpToken`, `packages/cli/src/args.ts`).

- No arguments at all: print the global usage block to **stderr**, exit 1.
- `kelpi --version` or `kelpi version`: print `kelpi <version>` to stdout, exit 0.
- `kelpi --skill [<topic>]`: print the agent manual to stdout, exit 0 (section 3.2).
- `kelpi --help` / `-h` / `help`: print the global usage block (note: it is written to
  **stderr**, an existing quirk), exit 0.
- Unknown subcommand: `Unknown command: <x>\n` to stderr, then the usage block, exit 1.

A word that is not a top-level subcommand may be a verb an installed plugin added
([plugin CLI verbs](#plugin-cli-verbs)). Only then does the CLI ask the daemon, so a built-in
subcommand never pays for a round trip; it is unknown only when no plugin declares it, or when
no daemon can be reached. A word that could not be a verb name (the pattern `[a-z][a-z0-9-]*`,
at most 32 characters), such as one starting with `-`, is never sent. `kelpi --help` (and `-h`,
`help`) appends a `Plugin commands:` block when the daemon lists any.

### 3.1 Version resolution

The CLI's identity is compiled in (`packages/cli/src/version.ts:17`): `CLI_VERSION` (kept in
step with `packages/cli/package.json`) and `CLI_BUILD` (`"dev"` for a local build). The
packaging step may override either at runtime through `KELPI_CLI_VERSION` / `KELPI_CLI_BUILD`
(trimmed; empty means no override), so identity can be stamped without a rebuild.
`kelpi --version` prints `kelpi <version>`, never `dev` (only the build falls back to it).

Version, build and the compiled wire `PROTOCOL_VERSION` (from `@kelpi/protocol`) together form
the identity `kelpi doctor`'s `version` check (16.5) compares against the daemon's `ping`
reply.

---

### 3.2 The agent manual (`kelpi --skill`)

`kelpi --skill` prints the bundled `kelpi-agentic` skill's `SKILL.md` without its front matter;
`kelpi --skill <topic>` prints `topics/<topic>.md` from the same directory, byte for byte
(`packages/cli/src/commands/skill.ts`). The directory is found as `install-hooks` finds it
(section 17): `<bundle dir>/skills/kelpi-agentic`, else
`<bundle dir>/../resources/skills/kelpi-agentic`. No daemon and no pane are needed.

- A topic is one word matching `[a-z][a-z0-9-]*`; anything else, or a name with no file, is
  `kelpi --skill: unknown topic "<x>" (topics: <a>, <b>, ...)` on stderr, exit 1.
- More than one argument: `kelpi --skill: takes one topic, got: <args>` on stderr, exit 1.
- `kelpi --skill --help` (`-h`, `help`): a usage block that lists the topics, stdout, exit 0.
- No bundled skill found: `kelpi --skill: this build carries no bundled manual`, exit 1.

`SKILL.md` is the only file `install-hooks` copies into `<claude-dir>/skills/`. It is loaded
whole each time the skill triggers, so it names every command and holds the rules, and the
detail only some tasks need lives in the topics it points at. `packages/cli/src/agent-skill.test.ts`
holds the size budget, the command coverage and the topic list.

## 4. Environment variables

| Variable | Read by | Meaning |
|---|---|---|
| `KELPI_PANE_ID` | almost all commands | UUID of the caller's pane. Injected by the app into every PTY it spawns. Used (a) as the implicit target for caller-scoped commands, (b) to scope label resolution to the caller's workspace, and (c) by `workspace create --nested` as the `parent_pane_id` that names the workspace to nest under (§10.2). |
| `KELPI_SOCKET` | transport selection | Absent/empty or any value not starting with `tcp:` selects the Unix socket at `/tmp/kelpi.sock` (the unix path itself is NOT configurable). `tcp:<host>:<port>` selects TCP. Malformed `tcp:` values (missing port, non-UInt16 port) silently fall back to the Unix socket. The host may not contain a colon (split on the first `:` after the prefix, max 1 split). |
| `KELPI_SOCKET_SECRET` | TCP transport | The daemon's control secret (64 hex characters), presented as the first line of every TCP connection (5.1, wire-protocol.md §1.3). Injected into every pane beside `KELPI_SOCKET`. Trimmed; empty counts as unset. Unset, a loopback route reads `<run dir>/control.secret` instead (`KELPID_RUN_DIR` below); a non-loopback route (a dev container's `tcp:host.docker.internal:<port>`) has no fallback and must set it. Never printed: doctor and the failure text say only where it came from. |
| `KELPI_REPLY_TIMEOUT` | reply reading | Positive integer seconds; overrides the default request/response read timeout of **5 seconds**. Non-integer or <=0 values are ignored. |
| `KELPI_SILENT` | fire-and-forget failure path | If set (to anything), fully suppress the transport-failure `Warning:` stderr lines on fire-and-forget commands. Exit code is unchanged (0). |
| `KELPI_VERBOSE_HOOKS` | `kelpi event ...` only | `kelpi event` auto-suppresses fire-and-forget warnings (hooks fire constantly and would spam terminals when Kelpi is closed). Setting `KELPI_VERBOSE_HOOKS` (to anything) re-enables the warnings for event commands. |
| `HOME` | table rendering, doctor | Used to render `~`-relative cwd in `pane list` and `~`-relative folders in `ps`'s NOTE column, and to resolve `~/.claude` / `~/.codex` in doctor's hooks checks (falls back to the passwd-database home directory when `HOME` is unset). |
| `KELPI_REQUIRE_SOCKET` | transport selection | If set (to anything), the silent Unix fallback above becomes a refusal to dial: a `KELPI_SOCKET` without a well-formed `tcp:` route fails with `requiredSocketUnmet` (request/response commands exit 1; fire-and-forget commands keep their exit-0 warning contract), and `/tmp/kelpi.sock` is never touched. Used by isolated test instances and plugin backends/managed processes to preserve their daemon route. Set it with the printed private socket when developing plugins beside the installed app; see [development](plugin-development.md#start-a-private-instance). |
| `KELPI_PROFILE` | `kelpi event ...` only | The effective profile name the pane's PTY was spawned with (injected by the daemon). Hooks attach it beside `session_id` (the wire `profile` field) so the daemon can resume the session under the same profile (agent-lifecycle.md §6.1). Non-empty only; every other command ignores it. |
| `KELPI_CLI_VERSION` / `KELPI_CLI_BUILD` | `--version`, doctor | Runtime overrides for the compiled-in `CLI_VERSION` / `CLI_BUILD` (3.1), for a packaging step to stamp identity without a rebuild. Trimmed; empty means no override (`packages/cli/src/version.ts:21`). |
| `KELPID_RUN_DIR` | doctor's `process` check, the TCP control secret | Overrides the daemon run dir where the `daemon-v<PROTOCOL_VERSION>.pid` record (16.4) and the `control.secret` file (5.1) are looked up. A leading `~` expands to `$HOME` (`packages/cli/src/rundir.ts`). Under `KELPI_REQUIRE_SOCKET` the secret is read only from an explicit `KELPID_RUN_DIR`, never the default run dir. |
| `XDG_RUNTIME_DIR` | doctor's `process` check, the TCP control secret | On non-macOS platforms only, and only when `KELPID_RUN_DIR` is unset: the run dir is `$XDG_RUNTIME_DIR/kelpid`, else `~/.local/state/kelpid/run` (`packages/cli/src/rundir.ts`). |
| `KELPI_INSTALL_DIR` | `kelpi install-hooks --link` | The symlink destination directory when `--install-dir` is not given; default `/usr/local/bin` (`packages/cli/src/commands/install-hooks.ts:95`). |
| `PATH` | `kelpi install-hooks` | Read to decide whether a `kelpi` on `PATH` resolves to this binary (which selects the bare `kelpi` hook command, 17) and to warn when the link directory is not on `PATH` (`packages/cli/src/commands/install-hooks.ts:96`). |

### 4.1 `requirePaneID()` semantics

Commands whose implicit subject is the caller pane call `requirePaneID()`:

- If `KELPI_PANE_ID` is **unset**: exit **0 silently** (no output at all). This is a
  deliberate design so hooks and scripts run outside Kelpi do nothing rather than fail.
- If set (including set to an empty string), the value is used as-is. (Only some newer code
  paths additionally treat empty-string as absent via an explicit `isEmpty` check; those
  are called out per command below.)

Commands that use `requirePaneID()` (silent exit 0 outside a pane): `event *` (all),
`pane close` (no `--target` form), `pane move` (directional form), `pane move-to-workspace`,
`pane list --current`, `pane capture` (no `--target` form), `layout cycle`, `layout select`
(but not their `--help`, which prints outside a pane too, §12).

Commands that instead print a usage error and exit 1 when neither `KELPI_PANE_ID` nor an
explicit target/workspace is available: `pane split`, `pane create`, `pane name`,
`pane resize`, and all `web` verbs (via the target-scope rule, section 15.1).

---

## 5. Transport layer

### 5.1 Sending (both transports)

1. Serialize payload to JSON (no sorted keys guaranteed on the request side), append `\n`.
2. If serialization fails: exit 1 immediately (practically unreachable).
3. `socket()` + `connect()`. TCP resolves via `getaddrinfo` with `AF_INET` (IPv4 only),
   `SOCK_STREAM` (hostnames like `host.docker.internal` and IP literals both work).
   On TCP, the moment the connect completes, write `{"command":"auth","secret":"<secret>"}\n`
   (wire-protocol.md §1.3) when there is a secret to present; nothing answers it, and the
   request follows in the same flight. The secret is `KELPI_SOCKET_SECRET`, else (a loopback
   host only: `127.0.0.0/8`, `localhost`, `::1`) the run dir's `control.secret`, else none
   (`packages/cli/src/transport.ts` `resolveControlSecret`). Never on the Unix socket.
4. `send()` the entire line.
5. Fire-and-forget: close, done. Request/response: set `SO_RCVTIMEO` (see 5.3), read until
   EOF, close.

### 5.2 Reading replies (`readUntilEOF`)

Loop `read(fd, 4096)`:

- `n > 0`: append, continue.
- `n == 0` (EOF): return accumulated bytes (possibly empty).
- `n < 0` with `EINTR`: retry.
- `n < 0` with `EAGAIN`/`EWOULDBLOCK` (the receive timeout fired): return accumulated
  bytes (treated exactly like an empty reply so callers can print "upgrade required").
- any other errno: return `nil` if nothing was accumulated yet, else the partial buffer.

A `nil` return from the whole send helper means transport failure; an **empty but non-nil**
buffer means "connected, sent, but no reply arrived before close/timeout" and is surfaced
as the `emptyReply` failure category or per-command "may not support this command"
messages.

### 5.3 Read timeouts

- Default: 5 seconds (`KELPI_REPLY_TIMEOUT` overrides globally).
- Per-command overrides (passed as `readTimeoutOverride`):
  - `doctor`'s ping check: 2 seconds.
  - `workspace create --worktree ...`: 120 seconds (worktree add + optional `git fetch`).
  - `graft start` / `graft stop`: at least 120 seconds, or `KELPI_REPLY_TIMEOUT` when that is
    longer (a start makes the first sync pass; a stop waits for the in-flight pass, then
    restores the parent and pops the stash). A slow start or stop that succeeds must not
    read as "no response" (#271). `graft status` keeps the default.
  - `ps`: at least 15 seconds, or `KELPI_REPLY_TIMEOUT` when that is longer (a scan runs four
    host probes, each capped at 3 seconds).
  - `web wait`: `max(ceil(--timeout seconds) + 5, defaultTimeout)`.
  - `web exec`: `max(ceil(--timeout seconds) + 5, defaultTimeout)` with `--timeout`
    defaulting to 30.
- Streaming (`web console --follow`): **no read timeout at all**; the socket blocks
  indefinitely between lines.

### 5.4 Failure classification (`TransportFailure`)

Every send helper resets a module-global `lastTransportFailure = nil` at entry (so chained
sends inside one CLI process, e.g. doctor's ping followed by other checks, or bulk
workspace delete, never surface a stale diagnostic), then stashes a category on failure:

| Category | Trigger |
|---|---|
| `unixSocketMissing(path)` | `connect` errno `ENOENT` (socket file absent) |
| `unixConnectRefused(path)` | `connect` errno `ECONNREFUSED` (stale socket file) |
| `unixConnectFailed(path, errno)` | any other unix `connect` errno |
| `tcpResolveFailed(host)` | `getaddrinfo` failed |
| `tcpConnectFailed(host, port, errno)` | TCP `connect` failed |
| `createSocketFailed(errno)` | `socket(2)` failed (fd exhaustion etc.) |
| `emptyReply(command)` | connected and sent, but `readUntilEOF` returned `nil` (read error before any byte, e.g. ECONNRESET). Note: a genuinely empty (0-byte) reply does NOT set this; it is handled by per-command empty-reply text. `command` is the wire `"command"` value from the payload when available, else the CLI label. |
| `requiredSocketUnmet(raw)` | `KELPI_REQUIRE_SOCKET` is set and the resolved transport is the Unix socket (i.e. `KELPI_SOCKET` is absent or names no well-formed `tcp:` route). Detected at the single connect choke point before `socket(2)` is ever called; `raw` is the `KELPI_SOCKET` value, or absent (`packages/cli/src/transport.ts:205`). |
| `tcpAuthRefused(host, port, source)` | A TCP route answered with the `unauthorized` refusal (wire-protocol.md §1.3) as its first line: the secret was missing or wrong. `source` says where the secret came from: `env`, `file(path)`, or `none(path?)` (the file it looked for, or none for a non-loopback route). Set for request/response and streaming sends; the refusal is never handed to the command as its reply. |

### 5.5 Failure rendering (`printTransportFailure`)

Two lines to stderr:

```
<prefix>: <error line>
Repair: <repair line>
```

`<prefix>` is `Error` for request/response commands, `Warning` for fire-and-forget. If no
category was captured, prints the single line
`"<command>: transport failure (no diagnostic captured).\n"`.

Exact error/repair text per category (with `\(command)` = the CLI-facing label like
`kelpi pane close`, and errno rendered as `errno N: <strerror text>`):

- `unixSocketMissing`:
  - Error: `<command>: cannot reach Kelpi — socket <path> does not exist.`
  - Repair: `Is Kelpi running? Launch the app, then retry. If Kelpi is running but using TCP, set KELPI_SOCKET=tcp:<host>:<port>.`
- `unixConnectRefused`:
  - Error: `<command>: socket <path> exists but connect was refused — Kelpi is not listening (likely stale socket from a previous crash).`
  - Repair: `Restart Kelpi (panes and workspaces are persisted to ~/Library/Application Support/kelpid/kelpi.db so they will be restored). If the file remains after Kelpi quits, remove it with `rm <path>`.`
- `unixConnectFailed`:
  - Error: `<command>: connect to <path> failed (errno N: <msg>).`
  - Repair: `Run `kelpi doctor` for full IPC diagnostics.`
- `tcpResolveFailed`:
  - Error: `<command>: cannot resolve host "<host>" (from KELPI_SOCKET).`
  - Repair: `Check the hostname in KELPI_SOCKET. From a dev container the usual value is `tcp:host.docker.internal:<port>`.`
- `tcpConnectFailed`:
  - Error: `<command>: TCP connect to <host>:<port> failed (errno N: <msg>).`
  - Repair: `Confirm Kelpi has `tcp-port = <port>` set in ~/.config/kelpi/config and is running. If you're tunneling, check the SSH reverse tunnel is up.`
- `createSocketFailed`:
  - Error: `<command>: socket(2) failed (errno N: <msg>).`
  - Repair: `Process-level failure — check for FD exhaustion. Run `kelpi doctor` for diagnostics.`
- `emptyReply`:
  - Error: `<command>: no response from Kelpi for `<wire-command>` (connected, then peer closed before replying).`
  - Repair: `Likely an older Kelpi that doesn't recognise the command, or the app is wedged. Run `kelpi doctor` to confirm. Restart Kelpi if the doctor reports the app pid is responsive but commands hang.`
- `requiredSocketUnmet`:
  - Error: `<command>: KELPI_REQUIRE_SOCKET is set but KELPI_SOCKET names no tcp route (value: "<raw>" | (unset)) — refusing to dial the default socket /tmp/kelpi.sock.` (the raw value is JSON-quoted; `(unset)` when the variable is absent).
  - Repair: `This guard keeps sandboxed harnesses off the live daemon. Point KELPI_SOCKET=tcp:127.0.0.1:<port> at the sandbox daemon, or unset KELPI_REQUIRE_SOCKET for a command aimed at the real instance.`
- `tcpAuthRefused`:
  - Error: `<command>: Kelpi at <host>:<port> refused the connection: missing or wrong control secret.`
  - Repair, by source:
    - env: `KELPI_SOCKET_SECRET is set but is not this daemon's secret. In a Kelpi pane, unset it and kelpi reads the run dir's control.secret; elsewhere, set it to the current contents of the daemon's control.secret (`kelpid status` names the file).`
    - file: `The secret in <path> is not this daemon's. If the daemon uses another run dir, set KELPID_RUN_DIR to it, or KELPI_SOCKET_SECRET to its control.secret (`kelpid status` names the file).`
    - none, with a file looked for: `No control secret to present: KELPI_SOCKET_SECRET is unset and <path> could not be read. Set KELPI_SOCKET_SECRET to the contents of the daemon's control.secret (`kelpid status` names the file), or KELPID_RUN_DIR to its run dir.`
    - none, a non-loopback route: `No control secret to present: set KELPI_SOCKET_SECRET to the contents of the daemon's control.secret (`kelpid status` names the file), or KELPID_RUN_DIR to its run dir.`

  A hook (`kelpi event …`) stays silent unless `KELPI_VERBOSE_HOOKS` is set, and never fails the
  agent, as with any other transport failure. An older CLI that predates the secret prints the
  daemon's own refusal, `<command>: missing or wrong secret on the TCP control route`.

#### Reaching a daemon from a dev container or over a tunnel

A route that is not loopback has no run dir to read, so the caller sets the secret:

```sh
# On the Mac: where the secret is.
kelpid status            # "control secret: <run dir>/control.secret"
# In the container (the same file's contents, 64 hex characters):
export KELPI_SOCKET=tcp:host.docker.internal:<port>
export KELPI_SOCKET_SECRET=<contents of control.secret>
```

Pass it the way the container gets other credentials (a secret mount or an env file kept out of
the image), not baked into an image. An SSH reverse tunnel's far end is `127.0.0.1` there, so it
would look for a run dir on that machine; set `KELPI_SOCKET_SECRET` there too. The secret is
stable across daemon restarts and updates; it changes only if the file is deleted.

### 5.6 Fire-and-forget failure path

On any transport failure a fire-and-forget send calls
`handleFireAndForgetTransportFailure(command)`:

- If warnings are not suppressed (see below), print the failure with the `Warning` prefix.
- **Exit 0** always.

Suppression logic:
- `KELPI_SILENT` set (any value): suppress.
- `kelpi event ...` sets an internal suppress flag unless `KELPI_VERBOSE_HOOKS` is set.

### 5.7 Fire-and-forget command list

`event *` (all six lifecycle verbs; `event permission-request` is request/response, section 8.7), `pane move <direction>`, `pane move-to-workspace`, `workspace move`,
`workspace profile`, `group create`, `group rename`, `group delete`, `layout cycle`,
`layout select`, `open` (markdown route), `md`, `diff`.

Everything else is request/response.

### 5.8 Streaming transport (only `web console --follow`)

- SIGINT handler installed before the loop: closes the active stream fd, then
  `exit(128 + signal)` (i.e. 130 for Ctrl-C).
- Connect and send exactly like a normal request; do NOT set any read timeout.
- Read newline-delimited lines; invoke the line callback with each complete line's raw
  bytes (no trailing newline). Return on EOF or read error (except EINTR retry).
- Connection failures return `false` to the caller (which prints the transport failure
  under the label `kelpi web console --follow` and exits 1).

---

## 6. Reply decoding pipeline and exit codes

Request/response commands share four helpers. Behavior is specified here once:

### 6.1 `readReplyOrExit(payload, command, readTimeoutOverride?) -> bytes`

- Transport failure (`nil`): `printTransportFailure(command)` (Error prefix), exit 1.
- Empty (0-byte) reply: print exactly

  ```
  <command>: no response from Kelpi (upgrade required?)
  Repair: if the running Kelpi is recent, the app may be wedged — try `kelpi doctor` first, then restart Kelpi if needed.
  ```

  to stderr, exit 1.
- Otherwise return bytes.

### 6.2 `parseReplyOrExit(bytes, command) -> object`

- Invalid JSON (or not an object): `"<command>: invalid JSON response\n"` to stderr, exit 1.
- `ok == false`: `"<command>: <error-or-'unknown error'>\n"` to stderr, exit 1.
- Else return parsed object.

### 6.3 `decodeReply` = 6.1 then 6.2. Used by most commands.

### 6.4 `decodeReplyAllowingFailure` (bulk `workspace delete` only)

Like `decodeReply` but a **well-formed `{ok:false}` is returned** instead of exiting, so
the batch loop can record the per-id failure and continue. Transport failure, empty reply,
and invalid JSON stay fatal for the whole batch (exit 1).

### 6.5 Commands with bespoke empty-reply handling

These call the raw send and check `data.isEmpty` themselves before `parseReplyOrExit`:

- `pane send`: empty reply is treated as **success, exit 0, no output** (compatibility with
  pre-request/response servers that acted then closed silently).
- `pane send-key`, `pane resize`, `pane move` (adjacent form), `pane sync *`: empty reply
  prints `kelpi pane <verb>: empty reply (Kelpi version may not support this command)` to
  stderr, exit 1.

### 6.6 Exit code summary

| Code | Meaning |
|---|---|
| 0 | Success. Also: fire-and-forget always (even on transport failure); `requirePaneID` silent exits; `kelpi web exists` when found. |
| 1 | Usage errors, unknown targets/ambiguous labels (`ok:false`), transport failures on request/response commands, invalid JSON replies, `web exists` not found, `web attr` attribute absent, `web cookies delete` zero matches, `pane id` outside a pane, doctor with a FAILed check, any failed delete in a `workspace delete` batch. Also: `kelpi install-hooks` when the Claude Code hook file could not be written, when `--link` cannot resolve the CLI's own path, and (under `--json` only) when `--link` failed; the human path merely warns on a link failure (`packages/cli/src/commands/install-hooks.ts:141`, `:190`). Any uncaught exception: `kelpi: <message>` to stderr, exit 1 (`packages/cli/src/main.ts:29`). |
| 2 | `kelpi doctor <unexpected arg>` only. |
| 128+sig | Streaming loop terminated by signal (SIGINT => 130). |

---

## 7. Argument parsing primitives

There is no general argv framework; parsing is done with four helpers plus per-command
positional logic (`packages/cli/src/args.ts`). Their exact semantics matter because they
interact (order of consumption matters).

### 7.1 `parseFlag(name, args) -> string | null`

- Finds the **first** occurrence of the literal token `name` anywhere in the remaining
  args (flags can appear before or after positionals).
- The value is the token immediately following it, **even if that token starts with `-`**
  (so `--name --json` consumes `--json` as the name value).
- Removes both tokens from args, returns the value.
- If the flag is absent: returns null, args unchanged.
- If the flag is present but is the **last** token (no value): returns null and **leaves
  the flag token in args**, where it later trips the leftover-args rejection as an
  "unknown option".
- Repeatable flags (`workspace label --add a --add b`) are collected by calling
  `parseFlag` in a loop until it returns null.

### 7.2 `popSwitch(name, args) -> bool`

Presence-only boolean flag; removes the first occurrence, returns true; false if absent.
Consumes no value.

### 7.3 `parseOptionalAmountFlag(name, default, args) -> number | null`

For `pane resize --grow [amt]` / `--shrink [amt]`: null when the flag is absent. When
present, consume the next token **only if it parses as a float** (else keep it and use the
default), remove the flag, return the amount.

### 7.4 `extractPositionalTail(args) -> string[]`

POSIX `--` terminator support, used only by `web click`, `web type`, `web select`:
if `--` appears, everything after it is removed from args and returned as raw positionals
that no flag parser will touch (so `kelpi web type css:#i -- --submit` types the literal
string `--submit`). Without `--`, returns `[]`.

### 7.5 `rejectLeftoverArgs(args, command, positionalHint?, usage?)`

Called after a subcommand consumed everything it recognizes. No-op when args is empty.
Otherwise, looking at the first leftover token:

- Starts with `-`: `"<command>: unknown option <tok>\n"` to stderr.
- Otherwise with a hint: `"<command>: unexpected argument '<tok>' — <hint>\n"`.
- Otherwise: `"<command>: unexpected argument '<tok>'\n"`.

Then optionally print the subcommand usage block to stderr, exit 1. Rationale (issue #237):
silent fallthrough is dangerous for verbs whose no-target default is "the calling pane"
(`kelpi pane capture <uuid>` must not silently capture the caller).

Commands wired to `rejectLeftoverArgs`: `pane split`, `pane create`, `pane resize`,
`pane move` (adjacent form), `pane list`, `pane capture`, `workspace list`,
`workspace create`, `workspace label`, `workspace mute`, `workspace rename` (hint `quote a
new name that contains spaces`), `workspace icon` (hint `an icon is one emoji`),
`workspace color` (hint `a workspace has one color`), `ps` (label `kelpi ps`, with its usage),
`group reorder`, `group sort`, `install-hooks` (hint `this
command takes options only`). Several other
commands implement equivalent bespoke checks (`pane close`, `pane name`, `pane send-key`,
`pane sync`, `workspace profile`, `workspace delete`, `group list`, `doctor`); commands
NOT listed here silently ignore extra args (e.g. `diff`, `layout select`, `group create`,
most `web` verbs, `md`/`open` after the first positional).

### 7.6 Help flags

- `-h` / `--help` accepted by: all `pane` subcommands with usage printers (split, create,
  close, name, resize, send, move, capture, list), `pane sync` (also bare `help`),
  `workspace` (group-level and per subcommand), `group` (group-level, plus
  `create`/`rename`/`delete`/`reorder`/`sort`/`set-repo`), `layout` (group-level, also
  `help`, plus `cycle`/`select`, all of them outside a pane too), `web` (group-level, also
  `help`), `web cookies`, `md`, `open`, `graft`, `ps`, `install-hooks`. Help goes to **stdout**,
  exit 0. (Exception: `graft` help goes to stderr and exits 0; the top-level `kelpi --help`
  usage goes to stderr and exits 0.)
- For `group create/rename/delete`, every word after a `--` is a name, even one that looks
  like a flag, so `kelpi group delete -- --help` deletes a group called `--help` (§11.2).
- `event`, `diff`, `pane move-to-workspace`, `pane send-key`, `pane id` have no dedicated
  help flag handling; a `--help` there is either an invalid value error or silently ignored
  per that command's parsing.

---

## 8. `kelpi event` (hook entrypoint)

```
kelpi event stop|start|error|notification|resume|session-start|session-end|permission-request
          [--agent claude|codex] [--message ...] [--title ...] [--body ...]
```

Fire-and-forget, except `permission-request` (section 8.7). `resume` is section 8.8. Warnings auto-suppressed unless
`KELPI_VERBOSE_HOOKS` is set.

Parsing/validation order:

1. Missing event type: usage line to stderr, exit 1.
2. Event type not in `{stop, start, error, notification, resume, session-start, session-end, permission-request}`:
   `Unknown event type: <x>` + `Valid events: ...` to stderr, exit 1.
3. `requirePaneID()`: silently exit 0 when `KELPI_PANE_ID` is unset.
4. Parse `--message`, `--title`, `--body`, `--agent`.
5. `--agent` present but not in `{claude, codex}`:
   `Unknown --agent value: <x> (valid: claude, codex)` to stderr, exit 1 (loud on purpose:
   the error lands in the agent's hook output; a typo would otherwise degrade silently to
   claude server-side).

### 8.1 stdin JSON

If stdin is **not a TTY**, read it to EOF (`fs.readFileSync(0)`, retried up to five times
with a 10 ms wait on `EAGAIN`, since a non-blocking pipe can answer before the writer's first
flush; `packages/cli/src/commands/event.ts:69`) and try to parse it as a JSON object. Claude
Code and Codex both pipe a JSON payload with at least `session_id` to every hook and close the
pipe; a runner that leaves stdin open blocks the CLI. Large payloads are read whole. Parse
failures / empty stdin are silently ignored (`stdinJSON = null`).

### 8.2 Notification title/body composition (only for `eventType == "notification"`)

Precedence: explicit `--title`/`--body` flags always win; the logic below only fills the
gaps.

- `--agent codex` (Codex has no Notification hook; its `PermissionRequest` hook is wired to
  `kelpi event notification --agent codex`):
  - Uses `stdinJSON` or `{}` (works with no stdin at all).
  - title default: `stdin.title` else `"Codex"`.
  - body default: `stdin.message` if present; else if `stdin.tool_name` is a non-empty
    string, `"Approval requested: <tool_name>"`; else `"Waiting for approval"`.
- claude (default), **only when stdin actually carried JSON**:
  - title default: `stdin.title` else `"Claude Code"`.
  - body default: `stdin.message` (may end up absent).
  - A manual no-stdin `kelpi event notification --body x` deliberately omits the title so
    the server renders its neutral "Agent" default.

### 8.3 Sub-agent filtering

If `stdinJSON.agent_id` is a **non-empty string** (Claude Code sets it on hooks fired by
sub-agents; the root agent omits it) AND the event is `stop` or `start`: return without
sending anything (exit 0). Sub-agent lifecycle must not toggle the pane indicator. All
other events pass through regardless of `agent_id`, `resume` included (section 8.8).

### 8.4 `session_id`

`stdinJSON.session_id` (string) is forwarded verbatim when present, on every event type.
Server-side contract notes (implemented in the daemon, not the CLI):
- `session-start` / dual-fire `session_id` binding attaches the id to the pane so restart
  can `claude --resume <id>` / `codex resume <id>`.
- `session-end` clears the pane's tracked session id only when it still matches the ending
  session (issue #178).

### 8.5 `background_tasks` counting (issues #215/#220)

Only for `stop` and `notification` events, and only when `stdinJSON.background_tasks` is
an **array of objects**. This is an observed (undocumented) Claude Code field: a live
snapshot of in-flight `run_in_background` shells and background subagents. Guard
defensively: missing / renamed / wrong-shaped field => count 0 => legacy behavior.

Counting predicate: count an entry **unless** it declares a terminal status. Specifically,
for each entry:

- No `status` key, or `status` is not a string: **count it** (presence implies in-flight).
- `status.toLowerCase()` in the terminal set: skip.

Terminal statuses (exact set):

```
completed, complete, done, success, succeeded,
failed, failure, error, errored,
cancelled, canceled, killed, stopped,
timeout, timed_out, aborted, skipped
```

The count is attached to the payload as `background_tasks` (a JSON **number**) only when
`> 0`, keeping the common path wire-identical to pre-#215 clients.

### 8.6 Event wire payload

```json
{
  "command": "stop",                    // the event type verbatim
  "pane_id": "<KELPI_PANE_ID>",
  "message": "...",                     // --message, else (error only) the StopFailure reason from stdin
  "title": "...",                       // only if resolved (flag or defaulting rules)
  "body": "...",                        // only if resolved
  "session_id": "...",                  // only if stdin carried one
  "profile": "work",                    // only when session_id is present, the event is neither session-end nor resume, and KELPI_PROFILE is non-empty (section 4; event.ts:362)
  "agent": "codex",                     // only if --agent was passed (absent = claude)
  "background_tasks": 2                 // only if count > 0
}
```

Since #387 the payload may also carry hook fields copied from stdin, each only when stdin
carries it as a non-empty string: `notification_type` and `transcript_path` on
`notification`; `last_assistant_message` (capped at 64 KiB of UTF-8 on a code point boundary,
with `"last_assistant_message_truncated": true` only when cut) and `transcript_path` on
`stop`; `transcript_path` on `session-start`; and `tool_name` on `notification --agent codex`
(agent-lifecycle.md §3, wire-protocol.md §6.1).

`error` with no `--message` and a Claude `StopFailure` payload on stdin (`hook_event_name:
"StopFailure"`) sends a `message` built from it (`stopFailureMessage`,
`packages/cli/src/commands/event.ts`): `last_assistant_message`, else `error_details`, else a
readable name for the `error` type (`STOP_FAILURE_LABELS`, which names every type the hooks
reference lists; an unknown one reads `API error: <type>`), cut to 512 bytes of UTF-8 with a
trailing `…` when cut. Any other stdin sends no `message`, so the daemon's default applies.

The command label used for warning attribution is `kelpi event <type>`.

### 8.7 `kelpi event permission-request` (#388)

Claude Code's `PermissionRequest` hook (installed with `"timeout": 5`, section 17). The one
request/reply verb in the family: it asks the daemon for a decision and prints Claude's
decision JSON on stdout (`packages/cli/src/commands/event.ts`, `handlePermissionRequest`).

After steps 1 to 5 of section 8 (so outside Kelpi, with no `KELPI_PANE_ID`, the hook exits
0 at once and sends nothing):

1. `--agent codex`: exit 0 and send nothing (Codex decisions are out of scope; a warning
   only under `KELPI_VERBOSE_HOOKS`).
2. Read stdin as in section 8.1. No stdin, or a `tool_name` that is missing, empty or not a
   string: exit 0 and send nothing.
3. Send this request and read one reply line (`sendJSONAndReadReply`, `timeoutSeconds: 3`):

```json
{
  "command": "permission-request",
  "pane_id": "<KELPI_PANE_ID>",
  "tool_name": "Bash",
  "tool_input": {"command": "mv a b"}, // stdin's object; {} when absent or not an object
  "mcp_server": "linear",              // only when stdin carries it as a non-empty string (MCP tools)
  "cwd": "/work/app",                  // only when non-empty
  "permission_mode": "default",        // only when non-empty
  "session_id": "...",                 // only when non-empty
  "agent_id": "...",                   // #483: only when non-empty (a subagent or teammate)
  "profile": "work"                    // only beside session_id, when KELPI_PROFILE is non-empty
}
```

   `profile` rides beside `session_id` as on the other verbs, since a PermissionRequest may be
   the first hook after a missed SessionStart and its dual-fire binds the session. No `agent`.
   The other stdin fields Claude sends (`transcript_path`,
   `permission_suggestions`, `scratchpad_dir`, `prompt_id`, `effort`, `hook_event_name`) are
   not forwarded.
4. Print according to the reply, then exit 0:

| Reply | stdout |
| :- | :- |
| `{"ok":true,"behavior":"allow"}` | `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` and a newline |
| `{"ok":true,"behavior":"deny","message":"<m>"}` | `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"<m>"}}}` and a newline; `message` omitted when the reply has none or an empty one |
| `{"ok":true,"behavior":"abstain"}`, any other behavior, a reply without `ok:true`, `{"ok":false,"error":...}`, an empty reply, invalid JSON, a transport failure | nothing |

A deny never carries `interrupt`: Claude drops the message and treats it like the user
pressing Escape. The reply's `provider` field is not printed.

Timeouts: the daemon answers within about 2 s; the reply read times out after 3 s of
silence; and a hard guard ends the process with exit 0 and nothing printed 3.5 s after the
verb starts, whatever the transport is doing (a refused pane route alone is retried for 5 s,
section 5). The guard is a `setTimeout` that calls `process.exit(0)`, cleared as soon as a
decision is made, so a fast answer exits at once. Claude keeps a hook running even after the
user answers its prompt, so the CLI bounds its own runtime; the installed 5 s hook timeout is
the backstop.

The guard can only fire once stdin is read (`readStdinJSON` reads it synchronously);
Claude's 5 s hook timeout covers a stdin that never closes.

The wire request and reply are in [wire-protocol.md §6.1.1](wire-protocol.md), and the
provider contract in [plugin-services.md, "Agent permission decisions"](plugin-services.md).

Fail open: a silent exit 0 is "no decision" to Claude, which shows its normal permission
prompt. Every failure therefore ends at the prompt, never at "allow". Transport failures exit
0 through the section 5.6 path; `ok:false`, empty and invalid replies and the guard print a
`Warning:` line to stderr only under `KELPI_VERBOSE_HOOKS`.

### 8.8 `kelpi event resume` (#483)

Run by Claude Code's `PostToolUse` and `PostToolUseFailure` hooks (installed with
`"async": true`) and Codex's `PostToolUse` (installed with `"timeout": 5`, section 17), so it
fires after every tool call. It sends one line and nothing else:

```json
{"command":"resume","pane_id":"<KELPI_PANE_ID>","session_id":"<stdin session_id>","prompt_key":"p1:<16 hex>","agent_id":"<stdin agent_id>","tool_name":"Bash","agent":"codex"}
```

`session_id` only when stdin carried one, `agent` only with `--agent`, `prompt_key` only when
stdin names a tool: `agentPromptKey` over stdin's `agent_id`, `tool_name` and `tool_input` (a
non-object input reads as `{}`, as `permission-request` sends it), so the tool input itself
never travels (`hookPromptKey`, `packages/cli/src/commands/event.ts:122-142`). Beside the key,
`agent_id` (only when stdin has a non-empty one) and `tool_name` (beside `prompt_key` only), for
the daemon's match when the input changed between prompt and result. No `profile` (the
daemon never dual-fires a resume, so it would bind nothing) and none of the #387 hook fields. A
subagent's tool (stdin `agent_id`) still sends, keyed to that subagent. Whether the line changes
anything is the daemon's decision (agent-lifecycle.md §5.11): only when it answers the pane's
last open prompt, which that pane's `permission-request` (or, for Codex, its `notification`)
opened, after a permission or elicitation notification armed it for the same session.

It fails fast: one dial, bounded at 500 ms (`RESUME_CONNECT_MS`), and none of the section 5
pane-route retry that waits up to 5 s for a daemon handoff. It runs after every tool call, and
on Codex synchronously, so waiting out a handoff would stall each one; a lost resume only means
the pane reads "awaiting input" until the turn's Stop, as before.

`notification --agent codex` sends `prompt_key` the same way from its PermissionRequest stdin,
which is the prompt the Codex PostToolUse later answers.

Against a daemon older than the verb the line is an unknown command, which the daemon drops
silently, and the pane keeps the old behavior. The CLI never sends `start` in its place: that
would restart the turn's elapsed clock and background count on every tool call. The usual
`kelpi event` rules hold: exit 0 outside a pane and on any transport failure.

---

## 9. `kelpi pane`

Dispatcher: `kelpi pane <action>`; missing action prints
`Usage: kelpi pane split|create|close|name|send|send-key|move|list|capture|sync|id [...]` to
stderr, exit 1. Unknown action prints `Unknown pane action: <x>` +
`Valid actions: split, create, close, name, send, send-key, move, move-to-workspace, move-to-tab, move-to-new-tab, list, capture, sync, id`,
exit 1.

### 9.0 Target resolution model (server-side contract, referenced everywhere)

- A `target` that parses as a UUID resolves **globally** across all workspaces.
- A `target` that is a label requires a workspace scope: either implicit (the caller's
  workspace via the forwarded `pane_id`) or explicit (`workspace` name-or-id in the
  payload). A bare label with neither is an `ok:false` error (no global fallback).
- `workspace` fields accept a workspace UUID or a case-sensitive name; names must resolve
  uniquely (ambiguous => error).
- The CLI forwards `pane_id` (= `KELPI_PANE_ID`, only when non-empty) alongside `target` on
  most commands purely to enable the implicit workspace scoping.

### 9.1 `kelpi pane id`

Local only, never touches the socket. Prints `KELPI_PANE_ID` and exits 0 when it is set and
non-empty; exits 1 (no output) otherwise.

### 9.2 `kelpi pane split`

```
kelpi pane split [--direction horizontal|vertical] [--path /dir] [--name <label>]
               [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--focus] [--json]
```

- `--help`/`-h`: usage to stdout, exit 0.
- Leftovers rejected (`rejectLeftoverArgs`, usage printed).
- Requires at least one of `--target`, `--workspace`, or a non-empty `KELPI_PANE_ID`;
  otherwise: `kelpi pane split: requires --target <name-or-uuid> or --workspace <name-or-id> when called from outside a Kelpi pane`
  + usage to stderr, exit 1.
- Payload: `{"command":"pane-split", direction?, path?, name?, target?, workspace?, pane_id?, focus?}`
  (pane_id = non-empty `KELPI_PANE_ID`). Direction is forwarded verbatim (server defaults it,
  the CLI performs no validation). `focus` is sent as `true` only with `--focus`; without it
  the key is absent.
- **Background by default (issue #295).** The new pane opens in the background: it joins the
  layout beside its source, and the workspace's focused pane, its focus history and the
  window's keyboard caret stay where they were, so an agent spawning panes never pulls the
  user's typing into the wrong pane. The source pane is not focused either. `--focus` moves
  focus (and the caret) to the new pane, as every split did before #295. The window's own
  gestures (⌘D and the other split commands) still focus the new pane.
- Request/response via the shared pane-mutation printer (9.2.1). The reply carries the
  **newly created** pane's id.

Server semantics (contract): with `--target`, splits that pane; with only `--workspace`,
splits the focused pane of that workspace's tab on screen; with neither, splits the caller
pane. Focus moves only with `focus:true` (see above). Reply includes
`pane_id` (new pane), `workspace_id`, `workspace_name`, `label?`.

Workspace tabs (workspace-feature.md §12): the split happens in the source's own tab. A
`kelpi pane split` without `--focus` from a pane in a background tab adds its pane to that
tab and leaves the user on the tab they are looking at; with `--focus` the window shows that
tab. Under `agent-pane-placement = new-tab` (config-keybindings.md §1.2) a split without
`--focus` opens its pane as the first pane of a new background tab instead, just after the
source's tab, or at the end under `new-tab-position = end` (socket-handlers.md §4.1).

#### 9.2.1 Shared pane-mutation printer (`split`/`create`/`name`)

Decodes via `decodeReply` under the label `kelpi pane <verb>`. Then:

- `--json`: print the reply object minus the `ok` key, compact JSON with **sorted keys**,
  single line.
- Default: one-line ack `"<verb-phrase>: <pane_id>[ (<label>)][ in workspace <name>]"`,
  where verb-phrase is `split pane`, `created pane`, `renamed pane` respectively, and
  `pane_id` falls back to `?` when missing.

### 9.3 `kelpi pane create`

```
kelpi pane create [--path /dir] [--name <label>] [--workspace <name-or-uuid>]
                [--target <name-or-uuid>] [--focus] [--json]
```

Same structure as split (help, leftover rejection, outside-pane guard with message
`requires --workspace <name-or-id> or --target <name-or-uuid> when called from outside a Kelpi pane`).
Payload: `{"command":"pane-create", path?, name?, target?, workspace?, pane_id?, focus?}`.
Printer verb: `created pane`. Like `split`, the new pane opens in the background unless
`--focus` is given (issue #295); the first pane of an empty workspace takes that workspace's
focus either way, since there is no focused pane to keep.

Server semantics (contract): destination workspace precedence is `--target`'s workspace >
`--workspace` (wins over the caller's forwarded pane_id) > caller pane's workspace. Into an
empty workspace, creates the first pane (with the label/path applied); otherwise splits the
caller's pane (or, with `--workspace` alone, that workspace's focused pane), in that pane's
tab or a new one exactly as `split` does. Reply carries the real new pane id.

### 9.4 `kelpi pane close`

```
kelpi pane close [--target <name-or-uuid>] [--workspace <name-or-uuid>]
```

- `--help`/`-h`: dedicated usage to stdout, exit 0.
- After consuming `--target`/`--workspace` (+their values), any remaining token not in
  `{--target, --workspace, --help, -h}` is rejected:
  - starts with `-`: `kelpi pane close: unknown option <tok>`
  - else: `kelpi pane close: unexpected argument '<tok>' — use --target <name-or-uuid> to address a specific pane`
  then usage to stderr, exit 1. **Positional targets are rejected by design** (issue #108:
  a typo'd positional used to silently close the caller).
- `--workspace` without `--target`:
  `kelpi pane close: --workspace requires --target <name-or-uuid>` + usage, exit 1 (a bare
  workspace scope would otherwise fall through to closing the caller).
- With `--target`: payload `{"command":"pane-close","target":..., pane_id?}` (pane_id only
  when `KELPI_PANE_ID` non-empty; used only for label scoping). Works from outside a pane.
- Without `--target`: `requirePaneID()` (silent exit 0 outside a pane); payload
  `{"command":"pane-close","pane_id":...}`.
- `workspace` added to payload when given.
- Request/response via `decodeReply`; success prints
  `pane deleted: <pane_id>[ (<label>)][ in workspace <name>]`.

### 9.5 `kelpi pane name`

```
kelpi pane name <name>
kelpi pane name --target <name-or-uuid> [--workspace <name-or-uuid>] [--json] <name>
```

- Help to stdout, exit 0.
- Consume `--target`, `--workspace`, `--json`. Then any remaining token starting with `-`
  is `unknown option` (usage, exit 1). The remaining non-dash tokens must be exactly one
  non-empty positional (the new label), else
  `kelpi pane name: exactly one <name> argument is required` (usage, exit 1). Consequence:
  a label starting with `-` cannot be set via CLI.
- Requires `--target` or a non-empty `KELPI_PANE_ID`, else
  `kelpi pane name: requires --target <name-or-uuid> when called from outside a Kelpi pane`.
- Payload: `{"command":"pane-name","name":<label>, target?, workspace?, pane_id?}`.
- Printer verb: `renamed pane` (reply includes the resolved `pane_id`).

### 9.6 `kelpi pane resize` (issue #241)

```
kelpi pane resize [--target X] [--workspace Y] (--ratio <0..1> | --grow [amt] | --shrink [amt]) [--json]
```

- Help to stdout, exit 0.
- Exactly one directive of `--ratio` / `--grow` / `--shrink`, else
  `kelpi pane resize: exactly one of --ratio / --grow / --shrink is required` + usage, exit 1.
- Leftovers rejected with hint `size panes with --ratio / --grow / --shrink`.
- Outside-pane guard: needs `--target` or non-empty `KELPI_PANE_ID`
  (`requires --target <name-or-uuid> when called from outside a Kelpi pane`).
- `--ratio` must parse as a float strictly between 0 and 1 (exclusive), else
  `kelpi pane resize: --ratio must be a number between 0 and 1 (exclusive)`, exit 1.
- `--grow [amt]` / `--shrink [amt]`: optional-amount flags, default step 0.05.
- Payload: `{"command":"pane-resize", ratio? , delta?, target?, workspace?, pane_id?}`
  where `delta = +grow` or `-shrink` (only one of ratio/delta present).
- Bespoke empty-reply handling (6.5). `--json` prints reply minus `ok` (compact, sorted).
- Default ack: `resized <pane_id>[ (<label>)][ to NN% of its split][ in workspace <ws>]`
  where NN = `target_share * 100` rounded to 0 decimals (`%.0f%%` formatting).

Server semantics (contract): resolves the target like `pane name`; finds the enclosing
split; translates the requested pane share to the split's stored first-child ratio (a
second-child's share is `1 - ratio`); clamps effective share to `[0.1, 0.9]`; refuses a
sole-leaf pane (no sibling). Reply:
`{ok, pane_id, workspace_id, workspace_name, split_path, ratio, target_share, label?}`.

### 9.7 `kelpi pane send`

```
kelpi pane send [--bare] [--json] [--if-revision <n>] --target <name-or-uuid> [--workspace <name-or-uuid>] <command...>
```

- Help to stdout, exit 0.
- `--target` (or the legacy quiet alias `--to`) is **required**; missing => usage to
  stderr, exit 1.
- Flags parsed first (`--workspace`, `--bare`, `--json`); everything remaining is joined
  with single spaces to form the text. Empty text => usage, exit 1. There is **no `--`
  terminator** here, so a literal `--bare`/`--json` inside the text is consumed as a flag
  (known limitation; keep it for compatibility).
- Payload:

  ```json
  {"command":"pane-send","target":"worker-1","text":"ls -la","bare":false,
   "pane_id":"<caller uuid, only when KELPI_PANE_ID non-empty>","workspace":"alpha"}
  ```

  Note `bare` is always present (boolean).
- `--if-revision <n>` (#390): `n` must parse as a non-negative integer (0 allowed), else
  `kelpi pane send: --if-revision must be a non-negative integer`, exit 1, nothing sent. It is
  parsed after `--target` and before the empty-text check, and sent as `if_revision` (key
  present only when the flag is given). If the pane's screen revision no longer equals `n`
  the daemon replies `{"ok":false,"code":"SCREEN_CHANGED","revision":N}`, nothing is typed, and
  the CLI prints `kelpi pane send: screen changed (revision N)` to stderr with empty stdout
  and exit 1 (also under `--json`). Every other error reply keeps its wording. Unlike
  `--bare`/`--json`, a trailing `--if-revision` with no value does not join the text: it fails
  with the same `must be a non-negative integer` line, exit 1, nothing sent. If the flag was
  given but the ack has no numeric `revision`, or the reply is empty, the daemon predates #390
  and did not check: the CLI keeps the ack and exit 0 and adds
  `kelpi pane send: this Kelpi did not check --if-revision; the text was sent unguarded` on stderr.
- Empty reply => success, exit 0, silent (6.5), apart from the unguarded warning above when
  `--if-revision` was given.
- `--json`: reply minus `ok`, compact sorted (includes `revision` when the guard was given
  and the daemon honoured it).
- Default ack: `sent to <id>` or `sent (bare) to <id>` (using the reply's `bare` field),
  plus optional ` (<label>)` and ` in workspace <ws>`.

Server semantics: writes text to the target PTY; unless `bare`, follows with an Enter
keystroke. Reply includes resolved `pane_id`, `label?`, `workspace_name?`, `bare`.

### 9.8 `kelpi pane send-key`

```
kelpi pane send-key [--if-revision <n>] --target <name-or-uuid> [--workspace <name-or-uuid>] <key>
```

- `--target` required (non-empty), else usage line to stderr, exit 1.
- `--if-revision <n>` (#390) works as on `pane send`: parsed right after the `--target` check and
  before the unknown-option check, non-negative integer else
  `kelpi pane send-key: --if-revision must be a non-negative integer`, exit 1. A stale value
  prints `kelpi pane send-key: screen changed (revision N)` to stderr, exit 1. A flag given
  with no value fails with the same `must be a non-negative integer` line as `pane send`, exit 1.
  An ack without a numeric `revision` keeps its stdout and exit 0 and adds
  `kelpi pane send-key: this Kelpi did not check --if-revision; the key was sent unguarded` on stderr.
- Remaining dash-prefixed tokens => `kelpi pane send-key: unknown option <tok>` + usage,
  exit 1. Exactly one positional key token required, else usage + the valid-key list, on two
  lines: `       <key> is one of: enter, return, tab, escape, esc, space, backspace, up, down, left, right, ctrl-c,`
  then `       shift-tab, pageup, pagedown, or one printable character`.
- The CLI does **not** validate the key name; the server rejects unknown names with a
  structured error before touching the surface.
- Payload: `{"command":"pane-send-key","target":...,"key":<verbatim>, pane_id?, workspace?, if_revision?}`.
- Bespoke empty-reply error (6.5). No `--json`.
- Ack: `sent <key> to <id>[ (<label>)][ in workspace <ws>]` where `<key>` is the reply's
  `key` field, falling back to the input lowercased.

Server semantics (contract): named keystroke delivered outside any bracketed-paste
envelope. Byte-mapped keys (enter/return, tab, escape/esc, space, backspace, ctrl-c) go
through the key-event path with no modifiers and the raw byte as text (ctrl-c => 0x03 so
the PTY line discipline raises SIGINT); arrow keys ship no text so the terminal-mode
translation applies (DECCKM `\eOA` vs `\e[A`). Works without `KELPI_PANE_ID`; UUID targets
global, labels need scope.

### 9.9 `kelpi pane move`

Two forms, auto-detected: the presence of `--target` or any zone flag selects the adjacent
form.

**Directional (fire-and-forget, caller pane):**

```
kelpi pane move [--focus] <left|right|up|down>
```

- `--focus` popped first (either form); `requirePaneID()` (silent exit 0 outside).
- Missing direction => usage to stderr, exit 1. Invalid =>
  `Invalid direction: <x>` + `Valid directions: left, right, up, down`, exit 1.
- Payload: `{"command":"pane-move","pane_id":...,"direction":"left", "focus":true?}`. No reply.

**Adjacent (request/response, issue #241):**

```
kelpi pane move --target X (--above|--below|--left-of|--right-of) Y [--workspace Z] [--focus] [--json]
```

- Zone flags are value-taking flags (the value is the anchor pane Y).
- `--target` missing while a zone flag is present:
  `kelpi pane move: the adjacent form requires --target <name-or-uuid>` + usage, exit 1.
- Exactly one zone flag required:
  `kelpi pane move: exactly one of --above / --below / --left-of / --right-of <anchor> is required`.
- Leftovers rejected with hint
  `dock a pane with --target X --below/--above/--left-of/--right-of Y`.
- Payload: `{"command":"pane-move-adjacent","target":X,"anchor":Y,
  "zone":"above"|"below"|"left-of"|"right-of", workspace?, pane_id?, "focus":true?}`.
- Bespoke empty-reply error. `--json` prints reply minus `ok` (compact sorted).
- Ack: `moved <pane_id>[ (<label>)] <zone> <anchor_id>[ in workspace <ws>]` (ids fall back
  to the input strings).

Server semantics (contract): X resolved like `pane name`; Y must resolve **within X's
workspace**; edges map to drop zones top/bottom/left/right; rejects X == Y, a missing
anchor, or a cross-workspace anchor. Reply:
`{ok, pane_id, anchor_id, zone, workspace_id, workspace_name, label?}`.

**Background by default (issue #295), both forms.** Without `--focus` the move happens in the
background: the workspace's focused pane, its focus history and the window's caret stay where
they were, and the directional form no longer focuses the caller first (it names the pane to
move instead). So an agent can dock a worker it just created (`kelpi pane move --target worker
--right-of coordinator`) without taking the user's keyboard. `--focus` sends `"focus":true`
and the moved pane takes the focus, as every move did before #295. The window's own gestures
(drag-to-dock, the move-pane key bindings) always focus the moved pane.

### 9.10 `kelpi pane move-to-workspace`

```
kelpi pane move-to-workspace --to-workspace <name-or-uuid> [--create] [--focus]
```

- `requirePaneID()` first (silent exit 0 outside a pane).
- `--to-workspace` required, else usage, exit 1.
- Fire-and-forget payload (legacy field names, keep them exactly):

  ```json
  {"command":"pane-move-to-workspace","pane_id":"...","name":"<dest>","text":"true"}
  ```

  `"text":"true"` (a string!) is present only when `--create` was passed.
- **Background by default (issue #298).** Without `--focus` the pane moves in the background:
  the window stays on its workspace and the destination keeps its own focus, unless the moved
  pane is the one the user is typing in (the focused pane of the active workspace), which the
  view follows. `--focus` sends `"focus":true` and the view follows the pane, as before #298.

### 9.11 `kelpi pane list`

```
kelpi pane list [--workspace <name-or-id> | --current] [--json] [--no-header]
```

- Help to stdout, exit 0. Leftovers rejected.
- `--workspace` and `--current` together:
  `pane list: --workspace and --current are mutually exclusive`, exit 1.
- `--current` requires `KELPI_PANE_ID` via `requirePaneID()` (silent exit 0 outside);
  payload gains `"pane_id"` and `"scope":"current"`.
- Payload: `{"command":"pane-list", workspace?, pane_id?, scope?}`.
- Reply contract: `{ok:true, "panes":[ {...}, ... ]}` where each pane object has at least:
  `id` (full pane UUID), `label?`, `type` (`shell|markdown|scratchpad|diff|csv|web`),
  `workspace_name`, `status`, `agent_session_id?` (full UUID), `working_directory`,
  plus `agent?` (last-known agent kind), `background_tasks?`, `group_id?`/`group_name?`
  in the JSON (the table renderer only uses the columns below).
  The daemon's entries (`packages/protocol/src/replies/build.ts:48`, fed by
  `packages/daemon/src/handlers/pane/list.ts:82`) always also carry `workspace_id`,
  `is_focused`, `is_active_workspace`, `created_at` and `last_activity_at` (ISO 8601), and
  optionally `title`, `git_branch` and `file_path` (the file a markdown pane shows). The CLI
  passes the array through unchanged under `--json` (`packages/cli/src/commands/pane.ts:540`),
  and scripts rely on `file_path`, `workspace_id` and `created_at`, so they are contract.
- Workspace tabs (workspace-feature.md §12): the daemon lists every tab's panes, tab by tab,
  so a pane in a background tab is listed (and addressable) like one on screen. Once a
  workspace has two or more tabs its entries also carry `tab_id`, `tab_number` (1-based, the N
  of ⌥⌘N) and `is_active_tab`; with one tab, none of the three. `is_focused` is true only for
  the focused pane of the tab on screen.
- `--json`: print the `panes` **array unwrapped**, compact JSON, sorted keys, exit 0.
- Table rendering (`--no-header` omits the header row):
  - Columns: `ID  LABEL  TYPE  WORKSPACE  STATUS  SESSION  CWD`, with `TAB` after WORKSPACE
    only when some listed pane carries `tab_number` AND the header is shown (so the table is
    unchanged for everyone with one tab per workspace). TAB is the tab's number with `*` on
    the tab on screen (`2*`), or `-` for a pane of a workspace with one tab. Under
    `--no-header` there is never a TAB column: a script that reads fields by position must
    not see STATUS move because someone opened a tab. `--json` is the stable way to read
    tabs.
  - ID prints the **full UUID** (copy-pasteable into `--target`; issue #240).
  - LABEL: `label` or `-`. TYPE: `type` or `-`.
  - SESSION: `-` when `agent_session_id` empty; else truncated as `first8…last4`
    (only when length >= 12, else verbatim; the ellipsis is the single character `…`).
  - CWD: `working_directory` with a leading `$HOME` prefix replaced by `~`.
  - Column widths: max of header (when shown) and data lengths; two-space gutter; last
    column (CWD) unpadded to avoid trailing whitespace.

### 9.12 `kelpi pane capture`

```
kelpi pane capture [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--lines N] [--scrollback] [--settle <ms>] [--json]
```

- Help to stdout, exit 0. Leftovers rejected with hint
  `target panes with --target <name-or-uuid>` (a bare positional UUID must fail loudly,
  never fall back to capturing the caller).
- `--lines` must parse as a positive integer, else
  `kelpi pane capture: --lines must be a positive integer`, exit 1.
- `--settle <ms>` (#390) must parse as a positive integer, else
  `kelpi pane capture: --settle must be a positive integer`, exit 1 (checked after `--lines`).
  The daemon waits until the pane has had no output for that long, giving up after 10 s
  (larger values are clamped), then reads. A flag given with no value fails as
  `kelpi pane capture: unknown option --settle` + usage.
  The CLI's reply timeout grows by the daemon's 10 s settle cap, whatever `--settle` asked for
  (a busy pane is answered only when the cap fires), on top of the usual 5 s or `KELPI_REPLY_TIMEOUT`.
- With `--target`: payload includes `target` and (when `KELPI_PANE_ID` non-empty) `pane_id`
  for label scoping. Without: `requirePaneID()` (silent exit 0 outside) and `pane_id` is
  the subject.
- Payload: `{"command":"pane-capture", target?, pane_id?, workspace?, lines?, scrollback?, settle_ms?}`
  (`scrollback` only present, as `true`, when the switch was given; `lines` and `settle_ms`
  numbers, present only when given).
- Reply: `{ok:true, "text":"...", revision, cursor:{row,col}, alt_screen, settled?}`. On success
  the CLI writes the raw `text` bytes to stdout **without appending a trailing newline**
  (captured output usually ends in one). This is unchanged by `--settle`.
- `--json`: prints the reply minus `ok`, compact and key-sorted (the pane-family shape), so
  `text`, `revision`, `cursor`, `alt_screen`, `settled?` (only with `--settle`), `pane_id`,
  `workspace_id`, `workspace_name`, `label?`. Pass the `revision` to
  `pane send --if-revision` / `pane send-key --if-revision` to refuse the send if the screen
  changed since the capture.
- Server contract: without `--scrollback` reads the visible viewport; with it, the full
  screen+scrollback. Non-terminal panes (markdown/scratchpad/diff) are refused with a
  typed `ok:false` error. `--lines N` limits to the last N lines.

### 9.13 `kelpi pane sync` (issue #121)

```
kelpi pane sync (on|off|toggle|status) [--workspace <name-or-uuid>] [--json]
kelpi pane sync exclude --target <name-or-uuid> [--workspace <name-or-uuid>] [--json]
kelpi pane sync include --target <name-or-uuid> [--workspace <name-or-uuid>] [--json]
```

- Missing mode => usage to stderr, exit 1. `-h|--help|help` => usage to stdout, exit 0.
- `--workspace` and `--json` are parsed **before** the mode switch.
- Modes `on|off|toggle|status`:
  - A stray `--target X` is a hard error:
    `kelpi pane sync <mode>: --target <X> is not valid here (the toggle is workspace-wide). Use `kelpi pane sync exclude --target ...` to opt a pane out.`
    exit 1.
  - Any other leftover: `kelpi pane sync <mode>: unexpected argument '<tok>'`, exit 1.
  - Payload: `{"command":"pane-sync","action":"<mode>", workspace?, pane_id?}`.
- Modes `exclude|include`:
  - `--target` required (non-empty), else usage line, exit 1. Leftovers rejected.
  - Payload: `{"command":"pane-sync-exclude","target":...,"excluded":true|false, workspace?, pane_id?}`
    (`excluded` = mode == exclude).
- Unknown mode: `Unknown sync mode: <x>` + usage, exit 1.
- All forms request/response with bespoke empty-reply error (6.5) under labels
  `kelpi pane sync <mode>`.
- `--json`: reply minus `ok`, compact sorted.
- Default human rendering (from reply fields `active: bool`,
  `synced_pane_ids: string[]`, `excluded: [{id, label?}]`, `workspace_name`):

  ```
  workspace: <name-or-?>
  sync     : on|off
  synced   : N pane[s]            (only when active)
  excluded : lbl1, lbl2           (only when active and non-empty; label falls back to id, then "?")
  ```

Behavioral contract (server): the sync group is workspace-wide over shell panes minus the
excluded set, only "active" when >= 2 qualify. The CLI's `on`/`off`/`toggle` all dispatch
`set-sync-input-active` (`packages/daemon/src/handlers/pane/sync.ts:78-90`), which is
idempotent: it returns the workspace unchanged when the value does not change, and clears
the exclusion set only on an actual on/off transition
(`packages/daemon/src/store/reducers/agent.ts:115-121`). So a repeated `sync on` keeps
existing exclusions, while `toggle` always transitions and therefore always clears them;
an `exclude` staged while sync is off does not survive the next `on`. Scope defaults to
the caller's workspace via `KELPI_PANE_ID`; `--workspace` overrides.

### 9.14 `kelpi pane move-to-tab` (workspace-feature.md §12)

```
kelpi pane move-to-tab <tab> [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--focus] [--json]
kelpi pane move-to-tab <tab> --target X (--above|--below|--left-of|--right-of) Y [--focus]
```

- Moves a pane into another tab of its workspace. `<tab>` is the tab's number, id or title
  (§12a). The pane is `--target`, else the caller; outside a pane with no `--target`:
  `kelpi pane move-to-tab: requires --target <name-or-uuid> when called from outside a Kelpi
  pane`, exit 1, nothing sent. A missing `<tab>`: `kelpi pane move-to-tab: name the tab: a
  number, an id or a title`, exit 1. A blank `<tab>`, `--target`, `--workspace` or edge pane
  (an unset variable) is refused before sending: `kelpi pane move-to-tab: the tab is empty
  (an unset variable?)`. Flags are read from the words before a `--`; after it every word is
  a tab name (`kelpi pane move-to-tab -- -x`).
- One edge flag at most docks the pane beside that pane of the tab (resolved in the pane's
  workspace, and it must be in that tab); without one it lands beside the tab's focused pane.
  Naming the pane's OWN tab with an edge flag moves it beside that pane, as `kelpi pane move
  --target X --below Y` does.
- Request/response: `{"command":"pane-move-to-tab", pane_id?, target?, workspace?, "tab":…,
  anchor?, zone?, focus?}`. Background unless `--focus` (#295).
- Ack: `moved pane <pane-id> to tab <n> (<tab-id>) in workspace <name>`. `--json`: the reply
  without `ok`. An empty reply (an older daemon) is "no response from Kelpi (upgrade
  required?)", exit 1, as for `kelpi tab` (§6).

### 9.15 `kelpi pane move-to-new-tab` (workspace-feature.md §12)

```
kelpi pane move-to-new-tab [--target <name-or-uuid>] [--workspace <name-or-uuid>] [--at <n> | --end] [--focus] [--json]
```

- ⇧⌥⌘T for a script: the pane leaves its tab for a new tab of its own, just after its old
  tab, or at `--at <n>` (1-based) or `--end`. Same subject rules as §9.14. `--at` that is not
  a whole number from 1, or `--at` with `--end`, is refused before anything is sent.
- Request/response: `{"command":"pane-move-to-new-tab", pane_id?, target?, workspace?, index?,
  at_end?, focus?}` (`index` is 0-based on the wire). Refused for a pane alone in its tab:
  `the pane is alone in its tab already`.
- Ack: `moved pane <pane-id> to new tab <n> (<tab-id>) in workspace <name>`.

---

## 10. `kelpi workspace`

Dispatcher: missing action => group usage to stderr, exit 1; `--help|-h|help` => group
usage to stdout, exit 0; unknown action => `Unknown workspace action: <x>` +
`Valid actions: list, create, move, delete, profile, label, mute, rename, icon, color`, exit 1.

### 10.1 `kelpi workspace list`

```
kelpi workspace list [--group <name-or-id>] [--parent <name-or-id>] [--json] [--no-header]
```

- Help to stdout, exit 0. Leftovers rejected.
- Payload: `{"command":"workspace-list", group?, parent?}`. `--parent` lists only the
  workspaces nested under that one (app-state-core.md §2.9); an unknown or ambiguous one is
  an `ok:false` error. An empty or whitespace `--parent` (`--parent "$ME"` with `$ME` unset) is
  refused before anything is sent: `kelpi workspace list: --parent needs a workspace name or id
  (it was empty)`, exit 1. The filtered reply echoes the parent as top-level `parent_id`; when it
  is missing (a daemon that predates nesting, which ignores `parent` and lists everything) the
  CLI prints nothing and exits 1: `kelpi workspace list: the daemon did not apply --parent;
  restart it on this build (its reply was not filtered, so nothing is printed)`.
- Reply: `{ok:true, "workspaces":[...]}` in sidebar order (members of collapsed groups
  included, and each workspace followed by the workspaces nested under it). Each entry (server contract): `id`, `name`, `color`, `pane_count`,
  `is_active`, `created_at`, `last_accessed_at`, `labels` (always present, possibly `[]`),
  `muted` (always present; §10.7), optional `icon` (§10.9; absent for the letter avatar),
  optional `last_activity_at`, optional
  `agent_session_id`, optional
  `group_id`/`group_name` (both absent for top-level; a nested workspace reports its
  parent's group), optional `parent_id`/`parent_name` (both absent unless nested), optional
  `repos` (the repo
  associations: `repo_id`, `repo_name?`, `repo_path?`, `worktree_path`, `branch?`; absent
  when there are none; `--json` only), optional `pull_requests` (the GitHub PRs for those
  branches, workspace-feature.md §11: `number`, `title`, `url`, `state` (`open`, `draft`,
  `merged` or `closed`), `repo_id`, `branch`; open first; absent when there are none;
  `--json` only), optional `tab_count`/`active_tab_id` (workspace-feature.md §12; both
  absent while the workspace has one tab). Timestamps ISO 8601.
- `--group` scoping an unknown/ambiguous group is an `ok:false` error (distinct from an
  empty group => empty list, exit 0).
- `--json`: the array unwrapped, compact, sorted keys.
- Table columns: `ID  NAME  GROUP  PANES  ACTIVE  LABELS`, with `PARENT` after GROUP only
  when some listed workspace is nested, and `TABS` after PANES only when some listed workspace
  has more than one tab and the header is shown (so the table is unchanged for anyone who never
  nests or tabs, and `--no-header` output never gains it: read `tab_count` from `--json`).
  - ID short-form `first8…last4` (>=12 chars only).
  - GROUP: `group_name` or `-`.
  - PARENT: `parent_name` or `-`.
  - TABS: `tab_count`, else `1`.
  - ACTIVE: `●` when `is_active` else `-`.
  - LABELS: comma-joined (no spaces) or `-`.
  - Width computation like pane list; LABELS (last column) unpadded. Note: LABELS does not
    participate in width computation (it is always last).
  - There is deliberately no MUTED column: scripts parse this table, so the flag is in the
    `--json` form only.

### 10.2 `kelpi workspace create`

```
kelpi workspace create [--name "..."] [--path /dir] [--color blue]
                     [--group <name> | --parent <name-or-id> | --nested]
                     [--profile <name>] [--repo <path> | --no-repo] [--muted] [--icon <emoji>]
                     [--keep-emoji] [--focus | --collapse-parent] [--json]
kelpi workspace create --worktree <name> [--branch <name>] [--repo <path>]
                     [--update-main | --no-update-main]
                     [--group <existing> | --parent <name-or-id> | --nested] [--muted]
                     [--icon <emoji>] [--keep-emoji] [--focus | --collapse-parent] [--json]
kelpi workspace create ... --agent claude|codex [--prompt "..." | --prompt-file <path|->] [--send]
```

- **Background by default (issue #307).** Without `--focus` nothing extra is sent and the
  daemon creates the workspace in the background: no window switches to it (the sidebar
  scrolls to the new row and highlights it), and ACTIVE in `workspace list` stays put. A
  follow-up `pane create` / `pane split` must name `--workspace` (or `--target`). `--focus`
  sends `"focus":true` and every window switches to the new workspace, as before #307.

- Nesting (app-state-core.md §2.9): `--parent <name-or-id>` sends `parent`; `--nested` sends
  `parent_pane_id` = `KELPI_PANE_ID`, nesting under the caller's own workspace (an orchestrator
  spawning a worker). Errors before anything is sent, exit 1: `--parent` with `--nested`
  (`workspace create can't take both --parent and --nested`); either with `--group`
  (`workspace create can't take --group with --parent or --nested: a nested workspace follows
  its parent's group`); `--nested` with no `KELPI_PANE_ID` (`workspace create --nested must run
  inside a Kelpi pane (KELPI_PANE_ID is not set); use --parent <name-or-id>`); an empty or
  whitespace `--parent` (`kelpi workspace create: --parent needs a workspace name or id (it was
  empty)`). With
  `--worktree` and no `--repo`, a nested create defers the source repo to the parent's group
  exactly as `--group` does (cwd as `path`). Timeout 30 s, as with `--group`.
- A reply with `parent_lost: true` (the parent was deleted, or nested, while a `--worktree`
  create's git work ran; the workspace was made at the top level) exits 1 with
  `kelpi workspace create: <parent_lost_reason> (workspace <name> (<id>) was created at the top
  level)`. A reply with neither `parent_id` nor `parent_lost` is a daemon that predates nesting,
  and exits 1 with the `restart it on this build` message.
- Nesting confirmation: when `--parent`/`--nested` was passed and the reply has no
  `parent_id` (a daemon that predates nesting created it at the top level), stderr gets
  `kelpi workspace create: the daemon did not nest the workspace; restart it on this build
  (workspace <name> (<id>) was created at the top level)`, exit 1; `--json` prints the reply
  first. The human line says ` nested under <parent_name>` where it would say ` in group <g>`.
- `--collapse-parent` requires `--parent` or `--nested` and background creation. It appends the
  child and preserves the group's visibility. A parent's first child starts it collapsed; later
  children leave it as it is, so a worker never shuts a parent the user opened to watch, and
  never opens one they shut.
  The `--json` reply includes `parent_collapsed` on supporting daemons. Either boolean
  confirms support. If an older daemon confirms nesting with `parent_id` and omits
  `parent_collapsed`, the command warns on stderr and exits 0. The JSON reply keeps the
  field absent and the normal text output still identifies the child.

- Help to stdout, exit 0. Leftovers rejected. `--update-main` with `--no-update-main`, or
  `--repo` with `--no-repo`, => an error line, exit 1, nothing sent. An `--icon` that is not
  one emoji => the §10.9 error (`kelpi workspace create: '<x>' is not a usable icon: give one
  emoji or symbol`), exit 1, nothing sent.
- Agent flags, checked in this order, each => an error line, exit 1, nothing read from stdin and
  nothing sent: `--prompt` with `--prompt-file` => `workspace create can't take both --prompt
  and --prompt-file`; `--prompt`, `--prompt-file` or `--send` without `--agent` =>
  `workspace create can't take <flag> without --agent`; an `--agent` other than `claude` or
  `codex` (case-insensitive) => `kelpi workspace create: unknown agent '<value>' (expected
  claude or codex)`, the daemon's own `unknownStartAgentError` wording, so a typo reads the
  same whichever side refuses it.
- `--prompt-file` is read by the CLI, not the daemon (which may be on another host): a path
  relative to the CLI's cwd, decoded as UTF-8, `-` meaning stdin to EOF (a file named `-` is
  `./-`). Unreadable => `kelpi workspace create: cannot read --prompt-file '<path>': <reason>`
  (stdin: `cannot read the prompt from stdin: <reason>`), exit 1, nothing sent. The text is
  shipped raw: normalizing (which also drops trailing whitespace, such as the newline an editor
  saves at the end of a file, so a prefill and `--send` deliver the same text) and the
  100000-byte limit are the daemon's (wire-protocol.md §6.3), and its refusal is the usual
  `ok:false` line.
- Payload: `{"command":"workspace-create", name?, path?, color?, group?, profile?}` (`path`
  made absolute against the CLI's cwd; `~` is left for the daemon), plus
  `muted: true` only when `--muted` was passed (§10.7), `icon: "emoji:<emoji>"` only when
  `--icon` was passed (§10.9), `repo` whenever `--repo` was passed
  (made absolute the same way), and
  `group_defaults: false` for `--no-repo` (ignore the group's repository for this one).
  When `--worktree` is given, additionally: `worktree`, `branch?`, `update_main: true` for
  `--update-main` or `false` for `--no-update-main` (absent otherwise, so a group whose
  worktree switch is on makes it the default), and the source repo: `--repo` if given; else,
  with `--group` (and no `--no-repo`), no `repo` at all and the CLI's cwd as `path` unless
  `--path` was given, so the daemon's order is the group's repository, then `--path`, then the
  cwd; else (no `--group`) the cwd as `repo`, as it always was.
  With `--agent`, additionally: `start_agent` (the lowercase kind), `agent_prompt` when
  `--prompt` or `--prompt-file` was given (even empty: the daemon then starts the agent and
  nothing more), and `send_prompt` always, `true` for `--send`, else `false`.
- Agent semantics (wire-protocol.md §6.3, agent-lifecycle.md §6.5): the daemon types the
  command its own settings name for the agent (`agent-claude-command` /
  `agent-codex-command`) into the first pane once its shell is ready, with or without
  `--focus` and `--parent`/`--nested` (a background workspace's first pane spawns all the
  same). Without `--send` the prompt is a prefill, as in the New Workspace sheet: pasted
  unsubmitted into the agent's input once the agent is ready. With `--send` it rides on the
  launch line and the agent submits it at once. The reply never waits for the agent, so the
  CLI reports only what the daemon accepted: how the launch went arrives as an `agent-launch`
  frame in Kelpi windows (a prompt that could not be delivered is broadcast to every window,
  since the CLI has no session), never on the control socket. The exit code says nothing about
  the launch.
- Request/response. Read timeout 120 seconds when `--worktree` present (worktree add plus
  optional `git fetch`), 30 seconds with `--repo` or `--group` (a repo association reads
  git), default otherwise.
- `--json`: prints the **full reply including `ok`**, compact, sorted keys.
- `--muted` confirmation: when `--muted` was passed and the reply does not carry
  `muted: true` (a daemon that predates the field drops it and creates the workspace unmuted),
  stderr gets `kelpi workspace create: the daemon did not apply --muted; restart it on this
  build (workspace <name> (<id>) was created unmuted)` and the exit code is 1; `--json` still
  prints the reply first.
- `--icon` confirmation, the same way: when the reply does not carry the `icon` that was sent,
  `kelpi workspace create: the daemon did not apply --icon; restart it on this build
  (workspace <name> (<id>) was created without an icon)`, exit 1; `--json` still prints the
  reply first.
- `--agent` confirmation (the same shape): when `--agent` was passed and the reply has no
  `start_agent` echo, the daemon predates the field and created a plain workspace with no agent,
  so stderr gets `kelpi workspace create: the daemon is too old to start agents; restart it on
  this build (workspace <name> (<id>) was created without an agent)` and the exit code is 1;
  `--json` still prints the reply first. A daemon that dropped both `muted` and
  `start_agent` gets both lines.
- Default output variants (from reply fields; name falls back to the `--name` argument or
  `"Workspace"`, id to `?`):
  - worktree: `created workspace <name> (<id>)[ in group <g>] with worktree <path> on branch <branch>[ off the latest main]`
    (branch falls back to `?`; the suffix when the reply says `update_main: true`).
  - plain: `created workspace <name> (<id>)[ in group <g>][ with repo <repo_path>]` (the
    repo when the reply names one).
  - then, when the reply carries `prompt_file` (the daemon's copy of a non-blank prompt, kept
    for a day), a second line `  prompt file: <path>`, so the text is at hand if a prefill
    falls back with no window attached to show it. `--json` has it as `prompt_file`.

Server contract highlights: `--group` creates the group if missing UNLESS `--worktree` is
present (then the group must already exist; unknown/ambiguous => `ok:false`, avoiding an
orphaned group on worktree-add failure). Ambiguous `--group` name => `ok:false`
"...ambiguous...". `--profile` assigns a workspace profile at creation. `--muted` creates the
workspace muted from its first frame, so a conductor can spawn children that never notify
(it composes with `--worktree`, `--group` and `--profile`). `--icon` likewise gives the
workspace its sidebar icon from its first frame, and a refused icon creates nothing. A `--name`
that starts with an emoji makes it the icon (socket-handlers.md §6.8): `--name "🔥 auth"`
creates `auth` with the icon `emoji:🔥`, and the reply's `workspace_name` and the printed line
say `auth`. `--icon` keeps the name whole, and so does `--keep-emoji` (sent as
`"keep_emoji":true`), which stores the name as given with no icon. The workspace answers to
either spelling afterwards (§10.8). A `--group` that starts with an emoji is looked up as
typed and then under its stored name, so repeating `--group "🔥 team"` reuses the `team` it
made. Worktree path is
`resolvedWorktreeBasePath/<sanitized-name>`; `--branch` defaults to the worktree name.
Without `--update-main` the branch is decided from the refs that exist (graft-git.md §8.3): an
existing local branch is checked out; a name that already names a commit (a tag, a SHA,
`origin/<b>`) is checked out detached at it, and no branch is made; a branch only one remote has
is branched from it (tracking it unless git's `branch.autoSetupMerge` is `false`); anything else is
a new branch off the current HEAD. Git's own error is the one reported, in whatever language git
speaks. `--update-main` fetches the default branch (only that branch, no tags) and branches off
`origin/<default>`; the default branch is the local `origin/HEAD` when it is set, else asked of
the remote (`git ls-remote --symref`), else `main`. A fetch the New Workspace sheet prefetched
under a minute ago is reused, so the CLI create skips it (graft-git.md §8.5.1). Every success reply carries `muted`, and
`icon` when one was set; the worktree reply adds
`worktree_path`, `branch`, `update_main` and `repo_path`.

Group defaults (app-state-core.md §5.5): in a group with a repository (`kelpi group set-repo`,
§11.7), a create with no `--repo` starts with that repository: associated (and the first
pane opened in it, unless `--path`) without `--worktree`, or as the worktree's source with
it. When the group's worktree switch is on, `--worktree <name>` defaults to update main
(`--no-update-main` opts out). The reply's `repo_path` names the repository used. A `--repo`
that is not inside a git repository => `ok:false`, nothing created.

### 10.3 `kelpi workspace move`

```
kelpi workspace move <name-or-id> (--group <name> | --top-level | --parent <name-or-id>) [--index N]
```

- Help to stdout, exit 0. Missing name-or-id => usage to stderr, exit 1.
- None or more than one of `--group`/`--top-level`/`--parent`:
  `workspace move requires --group <name>, --top-level or --parent <name-or-id>` /
  `workspace move takes only one of --group, --top-level and --parent`, exit 1.
- `--parent` (app-state-core.md §2.9) sends the request/response
  `{"command":"workspace-nest","name":<name-or-id>,"parent":<name-or-id>, index?}` instead, and
  prints `nested workspace <name> under <parent>`; a refusal (the parent is nested itself, the
  workspace has nested ones, unknown names) is the reply's error on stderr, exit 1. An empty or
  whitespace `--parent` is refused before anything is sent (`kelpi workspace move: --parent
  needs a workspace name or id (it was empty)`), exit 1.
  `--group` / `--top-level` also take a nested workspace out of its parent.
- `--index` must parse as an integer, else `--index must be an integer`, exit 1.
- Fire-and-forget payload: `{"command":"workspace-move","name":<name-or-id>, group?, index?}`
  where `index` is a native JSON number and `--top-level` is expressed by **omitting**
  `group` entirely. No output on success.
- Server contract: `--group` requires an existing group (unlike create).

### 10.4 `kelpi workspace delete`

```
kelpi workspace delete <name-or-id> [<name-or-id> ...] [--force|-y] [--cascade] [--prune-worktree [--delete-branch]] [--json]
```

- `--cascade` adds `"cascade":true`: the workspaces nested under each target are deleted with
  it (app-state-core.md §2.9); their ids come back as `deleted_children`, copied into the
  `--json` record, and the human line becomes `deleted workspace <name> and N nested
  workspace(s)`. Without it they move up into the deleted workspace's place.
- A later target that an earlier target's cascade already deleted (`kelpi workspace delete boss
  worker --cascade`, with `worker` nested under `boss`) is not a failure: its `workspace not
  found` reply is matched against the earlier replies' `deleted_children` ids and
  `deleted_child_names`, and it prints `workspace worker was already deleted with boss`; its
  `--json` record is `{id, ok: true, deleted_with: "boss"}`.

- Help to stdout, exit 0.
- `--force` and `-y` are popped **unconditionally** (both consumed even when passed
  together); either sets force.
- Remaining args must all be bare name-or-id targets; any dash-prefixed token =>
  `Unknown option for workspace delete: <tok>` + usage line, exit 1.
- `--delete-branch` without `--prune-worktree` => `--delete-branch requires --prune-worktree`
  + usage line, exit 1, nothing sent.
- Exact-duplicate ids deduped preserving first-seen order. Zero targets => usage, exit 1.
- Loop: one `{"command":"workspace-delete","name":<id>,"force":<bool>}` request per id via
  `decodeReplyAllowingFailure` (6.4; transport/empty/invalid-JSON is fatal for the whole
  batch, `ok:false` is recorded and the loop continues). `--prune-worktree` adds
  `"prune_worktrees":true` and `--delete-branch` `"delete_branches":true`; the reply then
  waits for the daemon's git work, so the read timeout is 300 s instead of 5 s.
- Per-id result record (for `--json`): `{"id": <argument as typed>, "ok": bool}` plus on
  success `workspace_id?`, `workspace_name`, `path?`, and when `--prune-worktree`:
  `worktrees` (the reply's entries, wire-protocol.md §6.3), `worktree_pruned: bool` (true
  only when every linked worktree was removed) and `worktree_error?` (every reason one was
  not, `; `-joined, or `workspace <name> has no worktree Kelpi created to prune`); on failure
  `error`, `active_agents?`, `running?`, `waiting?` and `inactive?` (from an agent-panes
  refusal; `active_agents` is their sum).
- `--prune-worktree` covers the worktrees Kelpi created (directly inside the worktree base
  path) that the workspace had a row for or its shell was in; any other worktree is left
  alone and not listed.
- Human output: per success `deleted workspace <name>`; per removed worktree an indented
  `  removed worktree: <path>` (and `  deleted branch: <branch>`), per kept one
  `Warning: worktree <path> not removed: <reason>` and per kept branch
  `Warning: kept branch <branch>: <reason>` to stderr; per failed delete
  `kelpi workspace delete: <error>` to stderr.
- `--json`: single-line compact sorted array of the records (printed at the end).
- Exit 1 if **any** delete failed (prune failures do NOT affect the exit code).

Server contract: refuses to delete the last remaining workspace; refuses (without force) a
workspace with running, waiting-for-input or inactive (idle with a bound session)
agent panes, including parked panes:
`{ok:false,"error":"…has 1 running agent and 1 inactive agent; pass --force…","active_agents":2,"running":1,"waiting":0,"inactive":1}`; ambiguous
names get a distinct "ambiguous" error; success reply carries `workspace_id`,
`workspace_name`, and `path` (a shell pane's current cwd; absent for empty workspaces).

#### 10.4.1 `pruneWorktree(path)` algorithm (CLI-side fallback for an older daemon)

Only when a `--prune-worktree` delete's reply carries no `worktrees` (a daemon that predates
`prune_worktrees`) does the CLI prune the reply's `path` itself:

```
top = run(env git -C <path> rev-parse --show-toplevel)
if top failed: return (false, "not a git worktree, skipped prune: <path>[ (<stderr>)]")
root = trim(top.stdout)
common = run(env git -C <path> rev-parse --path-format=absolute --git-common-dir)
runDir = common ok ? dirname(trim(common.stdout))   # <main>/.git -> <main>
                   : root                            # fallback
rm = run(env git -C <runDir> worktree remove <root>) # NON-forcing on purpose
if rm ok: return (true, "removed worktree: <root>")
return (false, "git worktree remove failed for <root>[: <stderr>]")
```

Non-forcing means git refuses dirty/locked worktrees and the primary checkout; those
become warnings, and the workspace remains deleted regardless. When the deleted workspace
had no panes there is no `path`; message:
`workspace <name> had no panes; no directory to prune`.

Subprocesses are run capturing stdout and stderr concurrently (a sequential drain can
deadlock on >16KB pipe output).

### 10.5 `kelpi workspace profile`

```
kelpi workspace profile <name-or-id> (<profile> | --clear)
```

- Help to stdout, exit 0. Missing name-or-id => usage to stderr, exit 1.
- Exactly one of positional `<profile>` / `--clear`, else
  `workspace profile requires either <profile> or --clear`, exit 1.
- Trailing tokens rejected:
  `workspace profile: unexpected argument(s): <joined>`, exit 1 (a stray word would pin
  the wrong profile/account silently).
- Fire-and-forget payload: `{"command":"workspace-profile","name":<name-or-id>, profile?}`
  where `--clear` omits `profile` entirely (server treats missing/empty as clear).

### 10.6 `kelpi workspace label` (issue #225)

```
kelpi workspace label <name-or-id> (--set v [--set v ...] | --add v [...] | --remove v [...] | --clear) [--json]
```

- Help to stdout, exit 0. Missing name-or-id => usage to stderr, exit 1.
- `--set`/`--add`/`--remove` are repeatable (collected in loops).
- A literal `--style` anywhere =>
  `workspace label: --style is not yet supported; set label colors in Settings ▸ Labels`,
  exit 1 (deliberate pointer; colors are set in the GUI settings).
- Leftovers rejected. Exactly one operation, else
  `workspace label requires exactly one of --set / --add / --remove / --clear`, exit 1.
- Payload:
  `{"command":"workspace-label","name":<name-or-id>,"label_op":"set|add|remove|clear","label_values":[...]}`
  (`clear` ships `[]`).
- Request/response. `--json`: full reply **including `ok`**, compact sorted.
- Default: `"<workspace_name> labels: a, b"` or `"<name> labels: (none)"`
  (workspace name falls back to the input argument).

Server contract: values normalized (trimmed, empties dropped); `set` replaces, `add`
dedup-appends, `remove` drops matches, `clear` empties; each label a `set`/`add`
introduces also gets a gray label preset (existing presets never overwritten);
`remove`/`clear` leave presets intact. Reply
`{ok, workspace_id, workspace_name, labels}` reflects the post-mutation set.

### 10.7 `kelpi workspace mute`

```
kelpi workspace mute <name-or-id> [--off | --toggle] [--json]
```

- Help to stdout, exit 0. Missing name-or-id => usage to stderr, exit 1.
- `--off` together with `--toggle` => `workspace mute can't take both --off and --toggle`,
  exit 1, before anything is sent. Leftovers rejected.
- Payload: `{"command":"workspace-mute","name":<name-or-id>,"muted":true}` by default,
  `"muted":false` with `--off`, and no `muted` at all with `--toggle` (the daemon flips
  the live state).
- Request/response. `--json`: full reply **including `ok`**, compact sorted.
- Default: `"<workspace_name>: notifications muted"` or `"<workspace_name>: notifications
  unmuted"`, from the reply's `muted`, so `--toggle` prints the state it produced.

Server contract: a muted workspace's agents keep their pane status (`kelpi pane list
--json` still reports `waitingForInput`) but raise no desktop notification, sound, dock
bounce or title flash, `error` events included; plugins still observe the events, marked
`muted: true` (agent-lifecycle.md §7.6). The flag persists across a daemon restart and syncs
to every attached client. Unknown or ambiguous workspace => `ok:false` `no workspace matches
'<name>'`, exit non-zero. Reply `{ok, workspace_id, workspace_name, muted}`.

### 10.8 `kelpi workspace rename` (issue #266)

```
kelpi workspace rename <name-or-id> <new-name> [--json]
```

The sidebar's inline rename (⇧⌘R) for the terminal, so an agent whose workspace outgrew its
name can fix it without asking the user.

- Help to stdout, exit 0. A missing `<name-or-id>` or `<new-name>` => usage to stderr, exit 1.
- A dash-prefixed positional => `kelpi workspace rename: unknown option <x>` + usage, exit 1.
  A third positional => `kelpi workspace rename: unexpected argument '<x>'` with the hint to
  quote a new name that contains spaces, exit 1.
- The new name is trimmed; empty or whitespace only =>
  `kelpi workspace rename: the new name cannot be empty`, exit 1, before anything is sent.
- Payload: `{"command":"workspace-rename","name":<name-or-id>,"new_name":<trimmed>}`.
- Request/response (unlike `group rename`, §11.3). `--json`: full reply **including `ok`**,
  compact sorted.
- Default: `renamed workspace <old_name> to <workspace_name> (<workspace_id>)`, or
  `workspace <name> (<workspace_id>) already has that name` when the two are equal.
- Against a daemon that predates the verb: `no response from Kelpi (upgrade required?)`,
  exit 1 (§6.1).

Server contract: `<name-or-id>` resolves strictly (a matching id wins, else a unique
case-sensitive name), as for `workspace delete`, with the same errors: `workspace not found:
<name>` and `workspace name is ambiguous: <name> (use the id)`, both exit 1. The rules are the
sidebar's: trimmed, whitespace only refused (`workspace name cannot be empty`), no length or
character limit, and another workspace's name is allowed (after which that name needs the id).
Renaming to the current name succeeds and writes nothing. The slug is recomputed, the change
persists and it syncs to every attached client. A new name that starts with an emoji hands it
to the icon, as in Figma or Notion: `kelpi workspace rename w1 "🔥 auth refactor"` stores the
name `auth refactor` with the icon `emoji:🔥` (socket-handlers.md §6.8; `workspace create`'s
name does the same unless `--icon` is given). Only a character that draws as an emoji is
lifted: `⌘K palette`, `°C sensor` and `→ staging` are stored whole. `--keep-emoji` (sent as
`"keep_emoji":true`) stores the new name as given and leaves the icon alone, for a script
that keeps a status emoji in front of a name. Reply `{ok, workspace_id, workspace_name,
old_name}`, where `workspace_name` is the new name as stored, so `auth refactor` there.

Every name-or-id argument is tried as typed and then without its leading emoji, so the name a
workspace was created or renamed with still addresses it: after the rename above, both
`auth refactor` and `🔥 auth refactor` find it. A workspace whose stored name really is
`🔥 auth refactor` wins over one named `auth refactor`.

### 10.9 `kelpi workspace icon`

```
kelpi workspace icon <name-or-id> (<emoji> | --clear) [--json]
```

The sidebar's Change Icon / Reset to Letter for the terminal, so a script or an agent can mark
the workspaces it makes. The GUI and the plugin SDK's `workspaces.setIcon` set the same icon
through the WebSocket-only `set-workspace-icon`.

- Help to stdout, exit 0. A missing `<name-or-id>`, or neither `<emoji>` nor `--clear` =>
  usage to stderr, exit 1.
- A dash-prefixed positional => `kelpi workspace icon: unknown option <x>` + usage, exit 1. An
  emoji together with `--clear` => `kelpi workspace icon: can't take both an emoji and --clear`,
  exit 1; any other word beside `--clear` => `kelpi workspace icon: unexpected argument '<x>'`
  with the hint `--clear takes only the workspace`, exit 1. A third positional =>
  `kelpi workspace icon: unexpected argument '<x>'` with the hint `an icon is one emoji`, exit 1.
- The icon is the bare emoji, trimmed, and must pass the daemon's own check (`iconRefusal`):
  exactly one grapheme of at most 16 code points that passes the sidebar emoji sheet's
  heuristic. A ZWJ sequence (`👩‍🍳`), a flag or a skin tone is one icon; letters, two emoji and
  text are not. Empty => `kelpi workspace icon: the icon cannot be empty`; one grapheme past 16
  code points => `kelpi workspace icon: the icon is too long: give one emoji or symbol`;
  anything else refused => `kelpi workspace icon: '<x>' is not a usable icon: give one emoji or
  symbol`; all exit 1, before anything is sent. A literal `emoji:…` or `system:…` value =>
  `kelpi workspace icon: give the bare emoji, without the <prefix>: prefix`, exit 1: the CLI
  adds the `emoji:` prefix itself and sets no SF Symbol.
- Payload: `{"command":"workspace-icon","name":<name-or-id>,"icon":"emoji:<emoji>"}`, with no
  `icon` for `--clear`.
- Request/response. `--json`: full reply **including `ok`**, compact sorted.
- Default: `<workspace_name>: icon set to <emoji>`, or `<workspace_name>: icon cleared`; when
  the reply's `old_icon` equals `icon` (nothing changed), `<workspace_name>: icon is already
  <emoji>`, or `<workspace_name>: already has no icon`.
- Against a daemon that predates the verb: `no response from Kelpi (upgrade required?)`,
  exit 1 (§6.1).

Server contract: `<name-or-id>` resolves strictly, with `workspace rename`'s errors (`workspace
not found: <name>`, `workspace name is ambiguous: <name> (use the id)`), both exit 1. The
daemon validates the icon again, the way the GUI's `set-workspace-icon` does. Setting the icon
the workspace already has succeeds and writes nothing. The change persists and syncs to every
attached client. Reply `{ok, workspace_id, workspace_name, icon, old_icon}`, `icon` being
`"emoji:<emoji>"`, or `null` once cleared, and `old_icon` the icon before, in the same
spelling. Group icons stay a sidebar gesture.

### 10.10 `kelpi workspace color` (issue #393)

```
kelpi workspace color <name-or-id> <color> [--json]
```

The sidebar's and the inspector's color picker for the terminal, so an agent can use a
workspace's color as status (for example, turn it purple once its PR merges). The GUI and the
plugin SDK's `workspaces.setColor` set the same color through the WebSocket-only
`set-bulk-color`.

- Help to stdout, exit 0. A missing `<name-or-id>` or `<color>` => usage to stderr, exit 1.
- A dash-prefixed positional => `kelpi workspace color: unknown option <x>` + usage, exit 1. A
  third positional => `kelpi workspace color: unexpected argument '<x>'` with the hint `a
  workspace has one color`, exit 1.
- The color is trimmed and lowercased and must be one of the ten `WorkspaceColor` values (`red`,
  `orange`, `yellow`, `green`, `blue`, `purple`, `pink`, `gray`, `black`, `white`); anything else
  => `kelpi workspace color: '<x>' is not a workspace color: give one of <the ten>`, exit 1,
  before anything is sent.
- There is no `--clear`: a workspace always has a color (a new one gets a random one). `--clear`,
  `none`, `default` and `clear` => `kelpi workspace color: a workspace always has a color; give
  one of <the ten>`, exit 1.
- Payload: `{"command":"workspace-color","name":<name-or-id>,"color":"<color>"}`.
- Request/response. `--json`: full reply **including `ok`**, compact sorted.
- Default: `<workspace_name>: color set to <color>`; when the reply's `old_color` equals `color`
  (nothing changed), `<workspace_name>: color is already <color>`.
- Against a daemon that predates the verb: `no response from Kelpi (upgrade required?)`,
  exit 1 (§6.1).

Server contract: `<name-or-id>` resolves strictly, with `workspace rename`'s errors (`workspace
not found: <name>`, `workspace name is ambiguous: <name> (use the id)`), both exit 1. The
daemon trims, lowercases and validates the color again, refusing a missing one with
`workspace-color requires color: give one of <the ten>` and `none` / `default` / `clear` with
`a workspace always has a color; give one of <the ten>` (unlike `workspace create --color`,
which drops an unknown color and picks one). Setting the color the workspace already has
succeeds and writes nothing. The change persists and syncs to every attached client. Reply
`{ok, workspace_id, workspace_name, color, old_color}`. Group colors stay a sidebar gesture.

---

## 11. `kelpi group`

Dispatcher: missing action => `Usage: kelpi group list|create|rename|delete|reorder|sort|set-repo [...]`
to stderr, exit 1; `--help|-h|help` => overview (with subcommand one-liners) to stdout,
exit 0; unknown => `Unknown group action: <x>` +
`Valid actions: list, create, rename, delete, reorder, sort, set-repo`, exit 1.

### 11.1 `kelpi group list`

```
kelpi group list [--json] [--no-header]
```

- Leftover args (after the two switches) => usage line, exit 1.
- Payload `{"command":"group-list"}`; reply `{ok, "groups":[...]}` where each group has
  `id`, `name`, `color?`, `workspaces: [{id, name}]` in sidebar order (each member followed by
  the workspaces nested under it, which add `parent_id` / `parent_name`), and, only while the
  group has a default repository (§11.7), `repo: {id, name, path}` and `create_worktree`.
- `--json`: the array unwrapped, compact sorted. Empty => `[]`, exit 0.
- Table: `ID  NAME  COLOR  REPO  WORKSPACES`; ID short-uuid; COLOR falls back `-`; REPO is
  the repository's name, suffixed ` +worktree` when the worktree switch is on, `-` when the
  group has none; WORKSPACES is `name (shortid)` pairs comma-joined (name-less members print
  just the short id; a nested one adds ` under <parent>`), `-` when empty; last column unpadded.

### 11.2 `kelpi group create <name> [--color blue] [--keep-emoji]`

Fire-and-forget `{"command":"group-create","name":..., color?, keep_emoji?}`. Missing name =>
usage, exit 1. A name that starts with an emoji makes it the group's icon (`"🔥 team"` is the
group `team` with a 🔥 icon) unless `--keep-emoji` is given.

`create`, `rename` and `delete` share their argument rules:
- `-h` / `--help` anywhere before a `--` => help to stdout, exit 0, nothing sent.
- Flags (`--color`, `--cascade`, `--keep-emoji`) are read first, from the words before any `--`, so they may
  come before or after the names.
- The names are the words left over, then every word after the `--`, which is a name even
  when it looks like a flag: `kelpi group delete -- --help` deletes a group called `--help`.

### 11.3 `kelpi group rename <name-or-id> <new-name> [--keep-emoji]`

Fire-and-forget `{"command":"group-rename","name":...,"new_name":..., keep_emoji?}`. Missing
either positional => usage, exit 1. Argument rules as §11.2. As for `workspace rename`
(§10.8), a new name that starts with an emoji hands it to the group's icon unless
`--keep-emoji` is given, and `<name-or-id>` is tried as typed and then without its leading
emoji.

### 11.4 `kelpi group delete <name-or-id> [--cascade]`

Fire-and-forget `{"command":"group-delete","name":...,"cascade":<bool>}` (`cascade` a
native JSON boolean, always present). Without cascade the server promotes children to top
level. Argument rules as §11.2.

### 11.5 `kelpi group reorder` (issue #225)

```
kelpi group reorder <name-or-id> --order <id1,id2,...> [--json]
```

- Help to stdout, exit 0. Missing name-or-id => usage to stderr, exit 1.
- `--order` required, else `group reorder requires --order <id1,id2,...>`, exit 1.
- Leftovers rejected. The order string is split on commas **and/or spaces**, empties
  dropped; empty result => `group reorder: --order was empty`, exit 1.
- Payload: `{"command":"group-reorder","name":...,"order":[...]}` (each token a member
  UUID or a name unique within the group).
- Reply `{ok, group_id, group_name, order}` (full member UUIDs, post-reorder). Shared
  renderer: `--json` => full reply incl. `ok`, compact sorted; default =>
  `group <group_name> order: <id1>, <id2>, ...` (group name falls back `?`).
- Server contract: non-member or duplicate token => error, nothing written; omitted
  members keep their relative order at the tail.

### 11.6 `kelpi group sort` (issue #225)

```
kelpi group sort <name-or-id> --by name|last-activity|last-accessed [--desc] [--json]
```

- Help/missing-name handling as reorder. `--by` required, else
  `group sort requires --by name|last-activity|last-accessed`, exit 1 (value forwarded
  verbatim; the server validates keys, including the `last-modified` alias for
  last-accessed).
- Payload: `{"command":"group-sort","name":...,"by":...,"descending":<bool>}`.
- Same reply/renderer as reorder. Sorting is stable server-side, ascending by default.

### 11.7 `kelpi group set-repo` (issue #285)

```
kelpi group set-repo <name-or-id> <path> [--worktree | --no-worktree] [--json]
kelpi group set-repo <name-or-id> --none [--json]
kelpi group set-repo <name-or-id> --worktree | --no-worktree [--json]
```

A group's default repository and its "new workspaces create a worktree from latest main"
switch (app-state-core.md §5.5; §10.2 for what a create in the group then does).

- Help to stdout, exit 0. Missing name-or-id, or none of a path / `--none` / a switch flag
  => usage to stderr, exit 1. A path with `--none`, `--none` with `--worktree`, or both
  switch flags => an error line, exit 1. Leftovers rejected. Nothing is sent on any of these.
- Payload: `{"command":"group-set-repo","name":..., repo?, clear?, create_worktree?}`:
  `repo` is the path made absolute against the CLI's cwd (`~` left for the daemon),
  `clear: true` for `--none`, `create_worktree: true|false` for `--worktree` /
  `--no-worktree` (absent keeps the switch).
- Request/response, read timeout 30 seconds (resolving the path reads git). Reply
  `{ok, group_id, group_name, repo: {id, name, path} | null, create_worktree}`.
- `--json` => full reply incl. `ok`, compact sorted; default => `group <name> repo: <path>`
  (suffixed ` (new workspaces create a worktree from latest main)` when the switch is on) or
  `group <name> repo: none`.
- Server contract: the path may be anywhere inside the repository (a linked worktree names
  its main repository), and is registered if the registry lacks it; outside any repository
  => `ok:false` (`<path> is not inside a git repository`), exit 1. The switch on a group
  with no repository => `ok:false`, exit 1. `--none` also turns the switch off. Removing the
  repository from the registry (Settings > Repositories) clears the group's repository.

---

## 12. `kelpi layout`

```
kelpi layout cycle
kelpi layout select <name>
```

- Missing action => `Usage: kelpi layout cycle|select <name>`, exit 1.
- `kelpi layout -h|--help|help`, and `-h` / `--help` anywhere after `cycle` or `select` =>
  help to stdout, exit 0, nothing sent. Help is checked before `requirePaneID()`, so it
  prints outside a pane too.
- Otherwise `requirePaneID()` runs before dispatch (silent exit 0 outside a pane), even
  before the action is validated.
- Both lay out the CALLER's tab (workspace-feature.md §12), which need not be the tab on
  screen.
- `cycle`: fire-and-forget `{"command":"layout-cycle","pane_id":...}`.
- `select`: missing name => usage +
  `Valid layouts: even-horizontal, even-vertical, main-horizontal, main-vertical, tiled`,
  exit 1. Fire-and-forget `{"command":"layout-select","pane_id":...,"name":<verbatim>}`
  (no client-side validation of the layout name).
- Unknown action => `Unknown layout action: <x>` + `Valid actions: cycle, select`, exit 1.

---

## 12a. `kelpi tab` (workspace tabs, workspace-feature.md §12)

```
kelpi tab list [--workspace <name-or-id> | --all] [--json] [--no-header]
kelpi tab new [--kind terminal|same|agent|web|scratchpad] [--name <name>] [--url <url-or-path>] [--at <n> | --end] [--workspace <name-or-id>] [--focus] [--json]
kelpi tab select|show [<tab>] [--workspace <name-or-id>] [--json]
kelpi tab rename <tab> <new-name> | <new-name> | [<tab>] --clear   [--workspace <name-or-id>] [--json]
kelpi tab move [<tab>] (--to <n> | --end) [--workspace <name-or-id>] [--json]
kelpi tab close|close-others [<tab>] [--workspace <name-or-id>] [--force|-y] [--json]
kelpi tab duplicate|merge|split [<tab>] [--workspace <name-or-id>] [--json]
kelpi tab duplicate [<tab>] [--focus]
kelpi tab move-to-workspace [<tab>] --to-workspace <name-or-id> [--workspace <name-or-id>] [--focus] [--json]
```

`packages/cli/src/commands/tab.ts`; every verb is request/response over the control-socket tab
verbs (wire-protocol.md §6.10, socket-handlers.md §4.17.1).

- **Dispatcher.** Missing action => one-line usage to stderr, exit 1; `--help|-h|help` => the
  group usage to stdout, exit 0; unknown action => `Unknown tab action: <x>` and the valid
  list, exit 1. `-h`/`--help` anywhere after a subcommand and before a `--` prints its usage,
  exit 0, nothing sent (`hasHelpFlag` stops at `--`, for every command).
- **Addressing.** `<tab>` is a 1-based number (as `tab list` and ⌥⌘1-9 count), a tab id, a
  name the user gave a tab, or the title the bar derives from an unnamed tab's pane; the daemon
  resolves it in that order, each name exactly and then ignoring case, so a user's name always
  wins over a title a program set (a shell's `printf '\e]0;build\a'` cannot hijack
  `kelpi tab close build`), and two tabs matching at the same step are refused. A number in
  range is always the position; past the last tab it is tried as a title. A tab id is found in whichever workspace holds it, with no
  `--workspace`. Without `<tab>` the calling pane's own tab is meant: the CLI sends `pane_id`
  (`KELPI_PANE_ID`) on every verb, and outside a pane a verb that acts on one tab refuses
  before sending: `kelpi tab <verb>: name a tab (a number, id or title) when not in a Kelpi
  pane`, exit 1. A calling pane that no longer exists is refused by the daemon rather than
  read as the workspace on screen. `--workspace` (name or id) picks the workspace; without it,
  the calling pane's, else the one on screen. `--` ends the flags (they are read from the words
  before it), so a name can start with a dash.
- **Blank values are refused** before sending: a blank `<tab>`, `--workspace` or
  `--to-workspace` is an unset variable far more often than a choice, and absent would mean
  the caller's own tab (`kelpi tab close "$T"` would close the caller's tab):
  `kelpi tab <verb>: the tab is empty (an unset variable?)`, exit 1. The daemon refuses the
  same on the wire.
- **Background unless `--focus`** (#295) for `new`, `duplicate` and `move-to-workspace`;
  `select` always shows the tab, and the other verbs change no focus of their own.
- **Positions.** `--at <n>` / `--to <n>` count from 1 and go on the wire as a 0-based
  `index`; `--end` is `at_end`. A position that is not a whole number from 1, `--at` with
  `--end`, or `move` without exactly one of `--to`/`--end`, is refused before sending.
- **`new`**: `--kind` is checked locally (`unknown kind '<x>'; use terminal, same, agent, web,
  scratchpad`); absent, Settings "A new tab opens" decides. `--name` names the tab. `--url`
  opens a web tab at that address and implies `--kind web`; with any other `--kind` it is
  refused before sending (`--url is for a web tab, not --kind <kind>`). It is read as `kelpi
  web open` reads its argument (`localFileURL`, §13): a local path (`./r.html`, `~/x.html`, or a
  bare name of an existing file with an extension) is sent as a `file://` URL, anything else as
  typed, and the daemon adds `https://` to a bare host. Run from a pane, the tab goes just after
  the CALLER's tab (not the one on screen) unless `--at`, `--end` or Settings "New tabs go: at
  the end" say otherwise, and `--kind same` copies the caller's pane. Ack: `created tab <n>
  (<id>) in workspace <name>`.
- **`close`, `close-others`** refuse when the tabs they would end hold agent sessions (running,
  waiting for input or resumable; the calling pane itself is not counted), as `kelpi workspace
  delete` does: `kelpi tab close: tab 2 has 1 running agent; pass --force to close anyway`, exit
  1. `--force` (or `-y`) closes anyway. Under `--json` the refusal prints `{"active_agents":…,
  "error":…,"inactive":…,"running":…,"waiting":…}` on stdout before exiting 1.
- **`rename`**: two positionals are `<tab> <new-name>`; one is the new name of the caller's
  tab; `--clear` takes the tab alone (or none) and sends `clear`. A name that is only digits
  gets a note on stderr (it also reads as a tab number, and a number names a position first).
  Ack: `renamed tab <n> (<id>) in workspace <name> to <new-name>` with the name as stored
  (trimmed), or `tab <n> (<id>) in workspace <name> is named after its pane again` when the
  name was blank.
- **`move-to-workspace`**: `--to-workspace` resolves as `kelpi pane move-to-workspace` does
  (an id, then a name in any case, then a slug).
- **Acks** for the rest: `showing tab <n> (<id>) in workspace <name>`, `moved to tab <n> …`,
  `closed tab <id> in workspace <name> (<k> panes)`, `closed every tab but tab <n> … (<k>
  panes)`, `duplicated as tab <n> …` (the copy), `merged into tab <n> …` (the tab before it),
  `split into tabs <n>, <n+1>, … in workspace <name>`, `moved to tab <n> (<id>) in workspace
  <destination>`.
- **`--json`** prints the reply without `ok`, compact with sorted keys (the pane family's
  shape); `list --json` prints the `tabs` array.
- **`list`** table: `TAB  ACTIVE  TITLE  PANES  STATUS  ID` (ACTIVE `●` or `-`; ID the full
  uuid, unpadded, last), with a leading `WORKSPACE` column under `--all`. `--all` with
  `--workspace` is refused.
- A daemon's `ok:false` prints `kelpi tab <verb>: <error>` to stderr, exit 1; a daemon older than
  these verbs writes nothing: `no response from Kelpi (upgrade required?)`, exit 1 (§6.1).

---

## 13. `kelpi open`, `kelpi md`, `kelpi diff` (file/URL routing)

### 13.1 Routing tables (exact contents)

```ts
const markdownOpenExtensions = new Set([
  "md", "markdown", "mdown", "mkd", "mkdn", "mdwn", "markdn",
]);

// #324: the protocol's CSV_OPEN_EXTENSIONS, not a copy. These go out as the same `open`
// command as markdown; the daemon picks the csv pane by extension (csv-pane.md §2).
const csvOpenExtensions = new Set(CSV_OPEN_EXTENSIONS); // "csv", "tsv"

// content-panes.md §12: the protocol's IMAGE_OPEN_EXTENSIONS. Also the `open` command; the
// daemon picks the image pane by extension. (Images used to be web extensions.)
const imageOpenExtensions = new Set(IMAGE_OPEN_EXTENSIONS);
// "png", "apng", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp", "ico"

const webOpenExtensions = new Set(["html", "htm", "pdf"]);

// Applies ONLY to the bare dotted-hostname case in `kelpi open`.
// Deliberately excludes TLDs colliding with common file extensions
// (.sh, .ai, .app, .pl, .rs, .so, .cc, .zip, .mov, .md, .pt ...).
const webOpenCommonTLDs = new Set([
  // generic
  "com","org","net","edu","gov","mil","int","info","biz",
  "name","pro","io","co","dev","xyz","tech","online","site",
  "store","blog","cloud","page","wiki","news","email","me",
  // country/regional (low collision; .pt intentionally omitted: PyTorch checkpoints)
  "us","uk","ca","au","nz","de","fr","es","it","nl","se",
  "no","fi","dk","ie","eu","jp","cn","kr","in","br","mx",
  "ru","ch","at","be","za","tv","fm","gg","to","ly",
  "id","sg","hk",
]);
```

### 13.2 `localFileURL(forWebArg arg) -> string | null` (issue #177)

Used by `web open` / `web navigate` / `web tab-new` and (indirectly, as the "is it local?"
oracle) by `kelpi open`. Returns a percent-encoded `file://` URL when the argument denotes a
local path, else null (caller forwards the raw string; the app treats it as URL/host).

```
trimmed = arg.trim()
if trimmed == "": return null
if trimmed contains "://": return null                      # already a full URL
# Opaque scheme without "://" (data:, mailto:, about:, tel:, vscode:, ...):
if trimmed has a ":" AND trimmed[0] is a letter:
    scheme = text before the first ":"
    if every char of scheme is letter|digit|'+'|'-'|'.'
       AND the char right after ":" is NOT a digit:          # digit => host:port, not scheme
        return null

looksLikePath = trimmed starts with "/" | "./" | "../" | "~"
path = trimmed; if starts with "~": expand tilde
absolute = standardize(resolve(path, against cwd))           # file URL

if looksLikePath: return absolute.file URL string            # even if it doesn't exist
# Bare argument: only a file when a REGULAR FILE with a NON-EMPTY EXTENSION exists at
# that name in the cwd. Directories and extensionless names are never files here, so
# dev hostnames like `app` / `web` / `api` that collide with cwd dirs aren't hijacked;
# `./app` forces a local path.
if exists(absolute) AND not directory AND absolute has a path extension:
    return absolute.file URL string
return null
```

The produced string is a standard `file:///...` URL with percent-encoding (spaces etc.).

### 13.3 `webTargetForOpenArg(arg) -> string | null`

The `kelpi open` URL/host detector, the mirror image of `localFileURL`:

```
trimmed = arg.trim(); if "": return null
if localFileURL(trimmed) != null: return null            # explicit paths + existing files stay local
if trimmed contains "://": return trimmed                # real URL (any scheme)

authority = trimmed up to the first "/", "?" or "#"
if authority == "": return null
host = authority; hasPort = false
if host has a ":" whose suffix (after the LAST ":") is non-empty and all digits:
    hasPort = true; host = part before that colon
if host == "": return null
lower = host.lowercase()

if lower == "localhost": return trimmed                  # incl. localhost:port
octets = lower.split "." keeping empties
if 4 octets, all non-empty, each parses as 0..255: return trimmed   # IPv4 literal
if hasPort: return trimmed                               # any host:port is web
labels = lower.split "." keeping empties
if labels.count >= 2 AND all labels non-empty AND labels.last in webOpenCommonTLDs:
    return trimmed                                       # bare dotted host w/ known TLD
return null                                              # bare words, backup.1, notes.txt, foo.museum
```

Note the interaction: `./google.com` is a file (explicit path); an existing local file
`report.pdf` in the cwd stays local even though `.pdf` is a web extension type — it goes
through the file router (which then routes it to a web pane as `file://`).

### 13.4 `kelpi open [--here] [--focus] <path-or-url>`

- `-h|--help|help` as first arg: 5-line help to stdout, exit 0:

  ```
  Usage: kelpi open [--here] [--focus] <path-or-url>
  URLs & hostnames (google.com, https://…, localhost:3000) → web pane.
  Local files route by type: .md/.markdown → markdown pane; .csv/.tsv → table pane;
  images (.png/.jpg/.gif/.webp/.svg/...) → image pane; .html/.htm/.pdf → web pane.
  The new pane opens in the background; --focus moves focus to it.
  ```

- `--here` and `--focus` popped; then exactly one positional required and it must not start
  with `-`, else usage to stderr, exit 1.
- **Background by default (issue #295).** Every route opens its pane in the background: the
  focused pane and the keyboard caret stay put. `--focus` adds `"focus":true` to whichever
  wire command the route sends (`open` or `web-open`) and the new pane takes the focus.
- If `webTargetForOpenArg` returns a URL: if `--here` was given, print
  `kelpi open: --here is ignored for URLs (web panes always open in a new pane)` to stderr;
  then send `web-open` (13.7) and print its ack. Request/response.
- Else, resolve to an absolute standardized path; lowercase the path extension:
  - in `markdownOpenExtensions`, `csvOpenExtensions` or `imageOpenExtensions`: the document
    route (13.6), honoring `--here`. The payload is identical for all three; the daemon opens a
    csv table pane for `.csv`/`.tsv` (issue #324, [csv-pane.md](csv-pane.md) §2), an image
    pane for an image ([content-panes.md](content-panes.md) §12) and a markdown pane
    otherwise.
  - in `webOpenExtensions`: if `--here`, stderr note
    `kelpi open: --here is ignored for web files (web panes always open in a new pane)`;
    send `web-open` with the `file://` absolute URL string.
  - otherwise: multi-line error to stderr, exit 1:

    ```
    kelpi open: don't know how to open '.<ext>' files      (or: ... open files without an extension)
           URLs & hostnames (e.g. google.com) open a web pane;
           Markdown (.md, .markdown) opens a preview pane; CSV (.csv, .tsv) opens a
           table pane; images (.png/.jpg/.gif/.webp/.svg/...) open an image pane;
           .html/.htm/.pdf open a web pane.
           Use `kelpi md <file>` to force a markdown pane, or `kelpi web open <url>`.
    ```

### 13.5 `kelpi md [--here] [--focus] <filepath>`

- Help token as first arg: `Usage: kelpi md [--here] [--focus] <filepath>` to stdout, exit 0.
- `--here` and `--focus` popped; one positional required, must not start with `-`, else
  usage, exit 1. Background by default, as `open` (13.4).
- Always the markdown route (13.6) regardless of extension (the escape hatch for forcing
  markdown on any file). The path is standardized to absolute against cwd.
- Issue #324: because the daemon routes `.csv`/`.tsv` to a table pane, `kelpi md` adds
  `"as":"markdown"` to its payload so a csv still opens as markdown source. A daemon that
  predates the field ignores it and opens markdown anyway; `kelpi open` never sends it.

### 13.6 Markdown route (shared by `md` and `open`)

Fire-and-forget payload:

```json
{"command":"open","path":"/abs/standardized/path.md","pane_id":"<KELPI_PANE_ID if set, even empty>","reuse":true}
```

`reuse` present only with `--here` (reuse the calling pane instead of opening a new one);
`focus` (`true`) present only with `--focus`; `as` (`"markdown"`) present only from `kelpi md`
(13.5). `kelpi open data.csv` sends this same payload and gets a csv table pane. Note this path forwards `KELPI_PANE_ID` even when
it is an empty string (plain `if let`, no isEmpty check).

Without `focus` the preview splits beside the calling pane and the user's focus does not move.
A background `--here` still swaps the calling pane for the preview (that is what `--here`
asks for); the focus stays where it was unless the calling pane itself was the focused one, in
which case the preview inherits it, because focus cannot stay on a pane that was just parked.

### 13.7 `kelpi open`'s web route

Request/response payload `{"command":"web-open","url":<url>, pane_id?, focus?}` (pane_id only when
`KELPI_PANE_ID` non-empty, focus only with `--focus`), decoded via the standard envelope and printed with the basic web
printer under the label/verb `open`: `open ok: <pane_id>[ (<url>)]`.

### 13.8 `kelpi diff [--focus] [<path>]`

Fire-and-forget:

```json
{"command":"diff","repo_path":"<cwd>","target_path":"/abs/path","pane_id":"...","focus":true}
```

- **Background by default (issue #298).** `--focus` is taken out of the arguments before the
  positional (so it is never read as a path) and sends `"focus":true`; without it no `focus`
  is sent and the diff pane opens in the background beside the caller.

- `repo_path` is always the CLI's cwd.
- `target_path` present only when a positional was given; resolved absolute against cwd,
  standardized.
- `pane_id` included whenever `KELPI_PANE_ID` is set (even empty).
- Extra positionals beyond the first are silently ignored. No help flag.

---

## 14. `kelpi graft`

Dispatcher: missing action => `Usage: kelpi graft start|stop|status` to stderr, exit 1;
`-h|--help|help` prints the graft usage block to **stderr** and returns (exit 0);
unknown => `Unknown graft action: <x>` + `Valid actions: start, stop, status`, exit 1.

### 14.1 `kelpi graft start` / `kelpi graft stop`

```
kelpi graft start [--workspace <name-or-uuid>] [--repo <name-or-path>]
kelpi graft stop  [--workspace <name-or-uuid>] [--repo <name-or-path>]
```

- Payload: `{"command":"graft-start"|"graft-stop", workspace?, repo?}`. When **neither**
  filter is given and `KELPI_PANE_ID` is set, `pane_id` is attached (default scope = the
  caller's workspace).
- Request/response (`decodeReply`, label `kelpi graft-start` / `kelpi graft-stop`), with a
  read timeout of at least 120 seconds (§5.3): both run git in the parent repo before replying.
- `start` rendering: for each entry of reply `started: [{association_id, branch, worktree_path}]`
  print `started <branch> (<assoc>) at <path>` (each field falls back `-`); empty =>
  `No associations started.`. A reply `partial_error: string` prints
  `Partial failure: <msg>` to stderr (exit stays 0).
- `stop` rendering: for each id in reply `stopped: string[]` print `stopped <id>`;
  empty => `No active sessions in scope.`. If reply `failed: [{association_id, error}]` is
  non-empty, print `failed <id>: <err>` per entry to stderr and **exit 1**.

### 14.2 `kelpi graft status [--json]`

Payload `{"command":"graft-status"}`. Reply `{ok, sessions:[...]}`.
`--json`: the sessions array unwrapped, compact sorted. Default: per session
`<branch> [<status>] <worktree_path>` (fields fall back `-`), with `: <error>` appended for an
`error` row (a failed sync, or a stop that could not finish and names its stash, #342); empty
=> `No active graft sessions.`.

---

## 15. `kelpi web`

All web verbs are request/response. Dispatcher: missing action => web usage to stderr,
exit 1; `-h|--help|help` => usage to stdout, exit 0; unknown =>
`Unknown web action: <x>` + usage, exit 1.

### 15.1 Target scope rule (`attachWebTargetScope`)

Applied to every verb except `open`. Adds `target?`, `workspace?`, and `pane_id?`
(non-empty `KELPI_PANE_ID`) to the payload, then enforces client-side (before any socket
traffic):

- label target (non-UUID) + no `--workspace` + no origin pane:
  `kelpi web <verb>: --target by label requires --workspace <name-or-id> when called outside a Kelpi pane`, exit 1.
- no target at all + no origin pane:
  `kelpi web <verb>: no --target supplied and KELPI_PANE_ID is not set`, exit 1.

Server-side, no target means "the caller pane" (which must be a web pane, or the verb
errors), a UUID target is global, a label target resolves in the scoped workspace.

### 15.2 Reply envelope handling (`decodeWebReply`)

- Uses `readReplyOrExit` under label `kelpi web <verb>` (so transport/empty-reply behave per
  section 6.1).
- Invalid JSON: `kelpi web <verb>: invalid JSON response`, exit 1.
- With `--json`: the **full reply including `ok` is pretty-printed** (multi-line, sorted
  keys) BEFORE the ok check, so failures still dump their JSON.
- `ok == false`: without `--json`, `kelpi web <verb>: <error>` to stderr; either way exit 1.

### 15.3 `kelpi web open [--private] [--focus] <url>`

- Explicit `--target`/`--workspace` present anywhere => 3-line error, exit 1:

  ```
  kelpi web open: --target / --workspace are not supported (open always creates a new pane).
         Use `kelpi web navigate <url> --target X [--workspace Y]` to redirect an existing pane's active tab,
         or `kelpi web tab-new <url> --target X` to open in a new tab.
  ```

- One positional URL required, non-empty, must not start with `-`
  (`kelpi web open: unexpected option '<x>' (URL must not start with '-')`).
- URL is passed through `localFileURL` first (13.2); the file URL replaces the argument
  when it resolves. Payload: `{"command":"web-open","url":...,
  "private":true?, pane_id?, "focus":true?}`.
- Printed with the basic printer: `open ok: <pane_id>[ (<url>)]`.
- **Background by default (issue #295).** The web pane opens without taking the focus or the
  keyboard caret; a blank page (`about:blank`) does not hand its URL bar the caret either.
  `--focus` sends `"focus":true` and the pane takes the focus as it did before #295. The
  window's globe button and ⌘⇧O always focus the pane they open. Where the pane lands is
  unchanged: it still splits the workspace's focused pane.

### 15.4 `kelpi web navigate <url> [--target X] [--workspace Y]`

Same URL validation and `localFileURL` mapping. Payload
`{"command":"web-navigate","url":...}` + scope. Basic printer: `navigate ok: ...`.

### 15.5 `kelpi web url|back|forward|reload`

- `url`: payload `{"command":"web-url"}` + scope. Prints `<url>\t<title>` when title
  non-empty, else just `<url>`.
- `back`/`forward`: `{"command":"web-back"|"web-forward"}` + scope; basic printer.
- `reload [--hard]`: `{"command":"web-reload", hard:true?}` + scope; basic printer.

### 15.6 `kelpi web capture [--mode meta|text|screenshot|dom|all]`

- The accepted flag set is `--mode meta|text|screenshot` (`CAPTURE_MODES`,
  `packages/cli/src/commands/web.ts:268`). Mode defaults to `meta`. Anything else, including
  `dom` and `all` (which the daemon accepts on the wire, `packages/protocol/src/wire/vocab.ts:108`),
  is refused client-side with
  `kelpi web capture: unknown --mode '<m>' (allowed: meta, text, screenshot)`, exit 1, before
  any socket traffic. There is no `--json`: the flag is silently dropped. This is the flag set
  of the pre-port binary, kept so the CLI stays a drop-in replacement (section 20); the
  integration and compat suites pin the refusal.
- Payload `{"command":"web-capture","mode":...}` + scope.
- Rendering by reply `mode`:
  - `text`: print reply `text` if present.
  - `screenshot`: print reply `path` if present, else `png_base64` (caller pipes to
    `base64 -D`).
  - `meta` (default): `url:    <url>` line, then `title:  <t>` when non-empty, then
    `bytes:  <n>` when `byte_count` present.
  - The renderer still understands a reply `mode` of `dom` (print `html` if present) and
    `all` (dump the whole reply as compact sorted JSON), but no CLI flag reaches them.

### 15.7 Tabs

- `tabs [--json] [--no-header]`: payload `{"command":"web-tabs"}` + scope. Reply
  `{ok, tabs:[{index, active, title, url, id?}]}`. `--json` => tabs array compact sorted.
  Plain: header `IDX  A  TITLE                    URL` (unless `--no-header`), rows via
  format `%-3d  %@  %-24@  %@` with `*` for active (space otherwise) and title clipped at
  >24 chars to 23 + `…`.
- `tab-new [<url>] [--no-focus | --focus]`: url optional (empty string allowed); non-empty urls go
  through `localFileURL`. Payload `{"command":"web-tab-new","url":...,
  "make_active": !noFocus}` + scope. Basic printer. `--no-focus` (older) leaves the new tab
  inactive in its pane; `--focus` (issue #298) adds `"focus":true`, which makes the pane its
  workspace's focused pane, so when that workspace is on screen a blank tab's URL bar takes
  the caret (like `web open --focus`, it does not switch workspaces). Without `--focus` the tab opens in the background and
  the keyboard stays where it is. The two together contradict each other and exit 1
  (`kelpi web tab-new: --focus and --no-focus contradict each other`) before anything is sent.
- `tab-close <ref>` / `tab-select <ref>`: one required positional; payload
  `{"command":"web-tab-close"|"web-tab-select","tab":<ref>}` + scope. Basic printer.

### 15.8 `kelpi web console`

```
kelpi web console [--target ...] [--workspace ...] [--since N] [--level log|debug|info|warn|error]
                [--clear] [--follow] [--json]
```

- `--since` must be an unsigned integer
  (`kelpi web console: --since must be an unsigned integer (got '<x>')`, exit 1).
- `--level` restricted to `log|debug|info|warn|error`
  (`kelpi web console: --level must be one of log|debug|info|warn|error`, exit 1).
- Payload: `{"command":"web-console", since?, level?, clear:true?, follow:true?}` + scope.
- Non-follow: `decodeReply` under `kelpi web console`. Reply
  `{ok, lines:[{seq, level, message}], dropped?, next_since?}`.
  - `--json`: whole reply compact sorted, one line.
  - Plain: `(dropped N lines before this batch — buffer was full)` to **stderr** when
    `dropped > 0`; each line as `[<seq>] <level>: <message>`; then
    `(next_since=N)` to stderr when present.
- `--follow` (streaming, 5.8): the first server line is the catch-up drain in the same
  envelope; if it carries `ok:false` => `kelpi web console: <error>` to stderr, exit 1.
  Plain mode prints the drain like the non-follow case then
  `(following — press Ctrl-C to stop)` to stderr; every subsequent line is a single
  console entry object, printed as `[seq] level: message` (with a
  `(dropped N lines)` stderr notice when a line object carries `dropped > 0`).
  `--json` prints each received object (drain and entries alike) as compact sorted JSON
  lines. Unparseable stream lines are silently skipped. Connection failure => transport
  failure under `kelpi web console --follow`, exit 1.

### 15.9 `kelpi web inspect` / `inspect-result`

- `inspect [--send-to <pane>] [--submit] [--disarm]`: payload
  `{"command":"web-inspect", send_to?, submit:true?, disarm:true?}` + scope. Rendering
  from reply: `armed == false` => `inspect disarmed: <pane_id>`; armed with empty
  `send_to` => `inspect armed: <pane_id> — click an element in the web pane to capture`;
  armed with send_to => `inspect armed: <pane_id> → will paste to <send_to>` plus
  ` (+submit)` when reply `submit` is true.
- `inspect-result [--clear] [--json]`: payload `{"command":"web-inspect-result",
  clear:true?}` + scope. Reply `results: [{selector, url, tag, ...}]`. `--json` => array
  compact sorted. Plain: `(no pending inspect results)` when empty; else per result
  `<tag>  <selector>  (<url>)`.

### 15.10 `kelpi web private on|off`

- Mode required; accepted truthy `on|true|1|yes`, falsy `off|false|0|no`
  (case-insensitive); else `kelpi web private: expected 'on' or 'off' (got '<x>')`, exit 1.
- Payload `{"command":"web-private","private":<bool>}` + scope.
- Print: `private on|off: <pane_id>[ (no change)]` (suffix when reply `changed` false).

### 15.11 `kelpi web cookies`

Sub-dispatcher (missing/unknown action or help mirrors the other groups; help to stdout).

- `list [--json]`: `{"command":"web-cookies-list"}` + scope. `--json` => `cookies` array
  compact sorted. Plain: `(no cookies)` when empty; else header
  `DOMAIN                     NAME                 VALUE` and rows sorted by
  (domain, name), format `%-26@  %-20@  %@` with clipping domain>24 => 23+`…`,
  name>20 => 19+`…`, value>40 => 39+`…`.
- `clear [--domain <d>] [--all]`: `--all` with `--domain` =>
  `kelpi web cookies clear: --all and --domain are mutually exclusive`, exit 1. Payload
  `{"command":"web-cookies-clear", domain?, all:true?}` + scope. Print:
  `cleared all site data` when `--all` or reply `cleared_site_data`; else
  `deleted N cookie[s][ for <domain>]`.
- `delete <name> [--domain <d>]`: name via `--name` flag or first positional; payload
  `{"command":"web-cookies-delete","name":..., domain?}` + scope. Reply `deleted: int`;
  zero => `no cookie matched name '<name>'`, **exit 1**; else
  `deleted N cookie[s] named '<name>'`.

### 15.12 Actuator verbs (`click`, `type`, `select`, `scroll`, `hover`, `key`, `wait`)

Common: `--json` dumps the full pretty reply (15.2); default prints the one-liner below;
`ok:false` => stderr + exit 1.

- `click <selector> [--double] [--right] [--at x,y]`: `--` tail supported. `--at` must be
  two comma-separated numbers (`kelpi web click: --at must be 'x,y' numbers (got '<v>')`).
  Payload `{"command":"web-click","selector":..., double?, right?, at_x?, at_y?}`.
  Print: `clicked` or `clicked: "<text>"` (reply `text` when non-empty).
- `type <selector> <text> [--submit] [--no-replace]`: `--` tail supported; both
  positionals required (text may be empty string? No: selector must be non-empty; text is
  just popped, may be an empty string token). Payload
  `{"command":"web-type","selector":...,"text":..., submit?, replace:false?}`
  (`--no-replace` sends `replace: false`; default omits the key). Print:
  `typed: <reply.value>`.
- `select <selector> <value-or-label>`: `--` tail supported. Payload
  `{"command":"web-select","selector":...,"value_or_label":...}`. Print:
  `selected: <label-or-value>` (label preferred when non-empty).
- `scroll <selector> [--top|--bottom|--smooth]`: `--top` + `--bottom` =>
  `kelpi web scroll: --top and --bottom are mutually exclusive`, exit 1. Payload
  `{"command":"web-scroll","selector":...,"block":"start"|"end"|"center",
  "behavior":"smooth"|"instant"}`. Print: `scrolled`.
- `hover <selector>`: `{"command":"web-hover","selector":...}`. Print: `hovered`.
- `key <key-name> [--selector <sel>]`: `{"command":"web-key","key":..., selector?}`.
  Print: `key: <reply.key>`.
- `wait (--selector <sel> | --url-match <substr-or-regex>) [--for visible|hidden|exists|count=N|text=X] [--timeout S]`:
  exactly one of selector/url-match
  (`kelpi web wait: one of --selector or --url-match is required` /
  `kelpi web wait: --selector and --url-match are mutually exclusive`). `--timeout` must be
  a positive finite number of seconds (rejects `inf`, `1e309`;
  `kelpi web wait: --timeout must be a positive finite number of seconds (got '<x>')`),
  default 10. Payload `{"command":"web-wait","timeout_ms":<int seconds*1000>,
  selector?, url_match?, for?}`. Socket read timeout = `max(ceil(s)+5, default)`.
  Print (only reached when the condition fired; a timeout is an `ok:false` reply):
  `matched <condition> in <waited_ms> ms` (condition falls back `exists`, waited 0).

### 15.13 Read verbs (`text`, `attr`, `count`, `exists`, `dom`)

Wire commands are prefixed `web-q-`: `web-q-text`, `web-q-attr`, `web-q-count`,
`web-q-exists`, `web-q-dom`. All take a required non-empty `<selector>` positional
(plus `<attribute>` for attr). `--max-bytes N` (text, dom) must be a positive integer
(`kelpi web <verb>: --max-bytes must be a positive integer (got '<x>')`).

Default rendering / exit semantics:

- `text`: print reply `text` (possibly empty line).
- `attr`: reply `present: bool` distinguishes absent from empty. Absent => **exit 1**, no
  output. Present => print `value` (may be empty), exit 0.
- `count`: print reply `count` (int, default 0).
- `exists`: no output; exit 0 when reply `found` true, exit 1 otherwise. **The exit-code
  behavior survives `--json`** (JSON dump prints, then exit 1 when not found) so
  until-loops keep working.
- `dom`: print reply `outer_html`.

### 15.14 `kelpi web exec`

```
kelpi web exec [--target X] [--workspace Y] [--timeout S] (--file <path> | <js>) [--json]
```

- `--timeout`: positive finite seconds, default **30** (exec scripts routinely chain
  `kelpi.wait`, which alone defaults to 10s JS-side).
- Script source: `--file <path>` (unreadable =>
  `kelpi web exec: cannot read --file '<path>'`, exit 1) else the first positional; neither
  => usage, exit 1.
- Payload `{"command":"web-exec","script":<source>}` + scope. Note: the CLI does NOT ship
  the timeout on the wire; it only pads its socket read timeout to
  `max(ceil(s)+5, default)`.
- Default rendering of reply `result`:
  - JSON null: print nothing.
  - string: printed raw (unquoted).
  - boolean: `true`/`false`.
  - number: integer-preserving formatting (no trailing `.0` for integers).
  - anything else (object/array): compact sorted JSON (fragments allowed).
- JS-side contract (server subsystem): the script runs inside an async wrapper with
  `$` / `$$` / `kelpi` bound to the actuator helpers; a single trailing expression is
  returned automatically; multi-statement scripts need an explicit `return`.

---

## 16. `kelpi doctor`

```
kelpi doctor [--json]
```

- Any leftover argument: `kelpi doctor: unexpected argument: <x>` +
  `Usage: kelpi doctor [--json]`, exit **2**.
- Runs eight checks in order (`packages/cli/src/commands/doctor.ts:53`): `transport`,
  `socket`/`resolve`, `ping`, `routing` (16.8), `process`, `version`, `hooks`, `codex-hooks`,
  collecting `{name, status, detail, repair?}` records where status is one of
  `PASS | WARN | FAIL | SKIP`. (The `Check N` labels in the headings below predate `routing`,
  which runs fourth, between `ping` and `process`.)
- Exit code: 1 if **any check FAILed**, else 0. WARNs never change the exit code (scripts
  gate on transport/app health, not advisory drift).
- Human output: per check `[STATUS] <name>: <detail>`, plus a second line
  `        → <repair>` for non-PASS checks that carry a repair. Then a blank line and
  either `All checks passed.` or `Summary: N fail(s), M warn(s).`.
- `--json`: `{"ok": <exitCode==0>, "checks":[{"name","status"(lowercased),"detail","repair"?}]}`
  compact on one line.

### 16.1 Check 1: `transport`

Always PASS; detail `Unix socket at /tmp/kelpi.sock (the default; KELPI_SOCKET unset)`,
`Unix socket at /tmp/kelpi.sock (from KELPI_SOCKET)` (the variable is set but named no
well-formed `tcp:` route, so the silent fallback fired), or `TCP <host>:<port> (from KELPI_SOCKET)`
followed by where the control secret comes from: `; control secret from KELPI_SOCKET_SECRET`,
`; control secret from <path>`, or `; no control secret to present`
(`packages/cli/src/doctor/checks.ts:45`). A wrong secret then fails the `ping` check with the
`tcpAuthRefused` text and repair (5.5).

### 16.2 Check 2: `socket` (unix) / `resolve` (tcp)

- Unix: `stat` the socket path. Missing => FAIL,
  detail `Unix socket file <path> does not exist.`,
  repair `Is Kelpi running? Launch the Kelpi app and re-run `kelpi doctor`.`
  Present => PASS `socket file exists`.
- TCP: `getaddrinfo(host)` (no port). Failure => FAIL `cannot resolve host "<host>"`,
  repair `Check the hostname in KELPI_SOCKET. From a dev container use `tcp:host.docker.internal:<port>`.`
  Success => PASS `hostname resolves`.

### 16.3 Check 3: `ping`

Sends `{"command":"ping"}` with a **2 second** read timeout. This is the one check that
exercises the same dispatch path real commands use.

- Transport failure (nil): FAIL with the standard categorized error/repair text rendered
  under the command label `kelpi doctor` (or, with no diagnostic captured,
  detail `kelpi doctor: transport failure (no diagnostic captured).`,
  repair `Re-run with more verbose tooling, or restart Kelpi.`).
- Empty reply: FAIL,
  detail `connected, but Kelpi closed the connection before replying — likely a pre-ping (<v0.26) Kelpi, or the app is wedged.`,
  repair `Rebuild and relaunch Kelpi if you're on a recent main; if `ping` still fails, restart the app.`
- Not JSON or `ok != true`: FAIL `received malformed reply (<n> bytes).`,
  repair `Restart Kelpi. If reproducible, file an issue with the raw bytes.`
- Otherwise PASS `round-trip ok (app pid <pid-or-?>)`, and stash `pid`, `version`, `build`,
  `protocol`, `compat {path, error}` (only when both are strings) and `pane_route` from the
  reply for the routing, process and version checks (`packages/cli/src/doctor/checks.ts:123`).

Ping reply contract (`packages/daemon/src/handlers/app/ping.ts:33`):
`{"ok":true,"version":"<short version>","build":"<build>","pid":<int>,"protocol":<int>}`,
plus optional `tcp {requested, host, bound?, error?}`, `compat {path, error}` (the daemon's
CLI-compat socket is degraded because another Kelpi owns it), `pane_route` (the `KELPI_SOCKET`
value the daemon injects into pane environments) and `persistence {...}`. A reply without
`protocol` came from the legacy Nex app (16.8).

### 16.4 Check 4: `process`

Daemon-aware (`packages/cli/src/doctor/checks.ts:268`).

- TCP transport: SKIP,
  detail `skipped (TCP transport — running Kelpi is on a remote host).`
- Unix: any of the following counts as evidence, gathered in this order:
  1. a **live pid record** `daemon-v<PROTOCOL_VERSION>.pid` in the daemon run dir
     (`KELPID_RUN_DIR`, else `~/Library/Application Support/kelpid/run` on macOS, else
     `$XDG_RUNTIME_DIR/kelpid`, else `~/.local/state/kelpid/run`; `checks.ts:192`), a JSON
     object with a positive `pid` (plus `protocol?`, `version?`), cross-checked with
     `kill(pid, 0)` so a stale record does not count;
  2. a `/bin/ps -axo pid=,command=` row whose command line has a token `kelpid`, ending in
     `/kelpid` or ending in `/kelpid.js` (a bundled daemon runs under `node`, so `comm` alone
     never shows it; the CLI's own pid is excluded; `checks.ts:251`);
  3. a `/bin/ps -axo pid=,comm=` row whose comm **ends with** `Kelpi.app/Contents/MacOS/Kelpi`
     (`checks.ts:236`). (Deliberately `ps`, not `pgrep`: pgrep matching is inconsistent across
     macOS sandbox contexts.)
  - None found: FAIL `no running kelpid or Kelpi.app process found`,
    repair `Start the daemon (`kelpid start`) or launch Kelpi from /Applications, then re-run `kelpi doctor`.`
  - Ping pid known but not among the found pids (sorted ascending): WARN
    `found pids [..], but ping replied from pid N — multiple Kelpi instances?`,
    repair `Quit the stale instances (`kill <pid>`) and keep one running.`
  - Live pid record: PASS `kelpid running (pid N, protocol P)[; Kelpi.app pids: a, b]`.
  - Else PASS `kelpid running (pids: a, b)` when a kelpid process was seen, otherwise
    `Kelpi.app running (pids: a, b)`.

### 16.5 Check 5: `version`

The CLI and the daemon are separate artifacts, so the check compares identities (3.1) rather
than assuming one bundle shipped both (`packages/cli/src/doctor/checks.ts:330`):

- No `version` from ping: SKIP `skipped (ping did not return a version)`.
- Ping `protocol` present and != the CLI's compiled `PROTOCOL_VERSION`: WARN
  `CLI speaks protocol <c>; kelpid <v> speaks protocol <p>.`,
  repair `Protocol drift, not just version drift: rebuild both sides from the same checkout (`pnpm --filter @kelpi/cli build`, `pnpm --filter @kelpi/daemon build`) so they speak the same wire.`
- Same `version` and (when ping sent one) same `build`: PASS `CLI <v> matches kelpid <v>`.
- Otherwise WARN `CLI is <v> (build <b>); kelpid is <w>[ (build <x>)].`,
  repair `Advisory only — the CLI and the daemon are separate artifacts and the wire protocol matches. Rebuild both from one checkout if they are meant to be the same release.`

Neither WARN changes the exit code.

### 16.6 Check 6: `hooks` (Claude Code, local filesystem only)

Expected hook set (kept in lockstep with `kelpi install-hooks`, whose table is
`packages/cli/src/install/spec.ts:45`; the check lives in `packages/cli/src/doctor/hooks.ts:120`;
substring matching over the
accepted CLI spellings — `kelpi`, the pre-rename `nex`, and the entry-file forms `kelpi.js` /
`nex.js` — so absolute paths, a hook that runs `/…/dist/kelpi.js event stop`, and extra flags
all count):

```ts
const expectedHooks: Array<[event: string, command: string]> = [
  ["Stop",             "kelpi event stop"],
  ["Notification",     "kelpi event notification"],
  ["SessionStart",     "kelpi event session-start"],
  ["SessionEnd",       "kelpi event session-end"],
  ["UserPromptSubmit", "kelpi event start"],
  ["PermissionRequest", "kelpi event permission-request"],
  ["PostToolUse",       "kelpi event resume"],     // #483
  ["PostToolUseFailure", "kelpi event resume"],    // #483
  ["StopFailure",       "kelpi event error"],      // a turn that died on an API error
];
const sessionStartSources = ["startup", "resume", "clear", "compact"];
```

An install from before #483 lacks the last two and is drift (WARN, with the usual repair):
without them a pane whose permission prompt was answered reads "awaiting input" until the
turn's `Stop`. Not checked: whether the CLI a hook runs knows `resume`. That would mean running
the configured command; a hook left pointing at an older CLI fails with `Unknown event type:
resume` (exit 1), hidden on Claude's async hooks and a per-call hook error on Codex, and
re-running `kelpi install-hooks` with the current CLI repairs it. A user's own matcher on any kelpi hook is not checked, so the `Notification`
matcher trade-off (section 17) is the user's to weigh.

Procedure (dir = `~/.claude` resolved through `$HOME`, passwd fallback):

1. Try to read and JSON-parse `settings.json` then `settings.local.json` in that order
   (later files take precedence for scalar settings, mirroring Claude Code). Track
   unreadable-but-present files.
2. If neither file exists/parses and none were unreadable:
   - `~/.claude` directory exists: WARN
     `no Claude Code settings in ~/.claude — kelpi hooks are not installed, so agent status and session ids won't track.`
   - No directory: SKIP `skipped (no ~/.claude directory — Claude Code not detected)`
     (machine doesn't run Claude Code; don't nag).
3. Otherwise accumulate `problems`:
   - Unreadable files: `not valid JSON: <names> (Claude Code itself needs these parseable)`.
   - `disableAllHooks`: take the **last file that defines it** (local over user); if true:
     `"disableAllHooks": true is set — every hook (including kelpi's) is disabled, so session ids and agent status won't track`.
   - Missing hooks: for each expected (event, command), gather all groups under
     `hooks.<event>` across all parsed files (casting per element so one malformed entry
     cannot hide a valid sibling); a group "wires" the command when any inner hook object
     has a string `command` **containing** the expected command as a substring. If no
     group wires it: `missing hook(s): Ev → `cmd`, ...`.
   - SessionStart matcher coverage: over the groups wiring `kelpi event session-start`,
     collect each group's `matcher` (string or nil; nil = fires for every source). A
     source is covered when any group's matcher is nil or `matcherCovers(matcher, source)`.
     If any of the four sources is uncovered:
     `SessionStart matcher "<m1>", "<m2>" misses source(s): <list>` plus, when `resume` is
     among them,
     ` — resumed sessions (`claude --continue` / `--resume`) won't bind their session id (issue #181)`.
4. No problems: PASS `all kelpi hooks wired in ~/.claude (checked <files>)`.
   Problems: WARN
   `hook config drift in ~/.claude (checked <files>; project-level settings scopes not checked): <problems joined with "; ">`,
   repair
   `Run the installer (safe to re-run — it merges, dedupes, and normalises kelpi-managed hooks): kelpi install-hooks`
   (`packages/cli/src/doctor/hooks.ts:52`; the installer is the subcommand of section 17, no
   shell script ships).

Drift is always WARN, never FAIL: IPC is healthy; only agent tracking degrades.

#### 16.6.1 `matcherCovers(matcher, source)` (Claude Code's documented matcher semantics)

```
m = matcher.trim()
if m == "" or m == "*": return true
if every scalar of m is in [A-Za-z0-9_- ,|] (incl. space):
    # a |- or ,-separated list of exact strings
    return m.split(on: "|" or ",").map(trim).contains(source)
# otherwise an unanchored regex, JS-style `new RegExp(m).test(source)`
if m fails to compile as a regex: return false     # Claude Code wouldn't fire it either
return regex-search(m, source) matched
```

### 16.7 Check 7: `codex-hooks`

Expected set:

```ts
const expectedCodexHooks = [
  ["Stop",              "kelpi event stop --agent codex"],
  ["PermissionRequest", "kelpi event notification --agent codex"],
  ["SessionStart",      "kelpi event session-start --agent codex"],
  ["UserPromptSubmit",  "kelpi event start --agent codex"],
  ["PostToolUse",       "kelpi event resume --agent codex"],   // #483
];
```

(Codex has no Notification event; PermissionRequest is the "waiting on approval" signal, and
PostToolUse the "approved tool finished" one. Kelpi does not wire a Codex SessionEnd.)

Procedure (dir = `~/.codex`):

- No directory: SKIP `skipped (no ~/.codex directory — Codex CLI not detected)`.
- No `hooks.json`: WARN
  `no hooks.json in ~/.codex — kelpi Codex hooks are not installed, so Codex panes won't track status or session ids (needs Codex CLI ≥ 0.142).`
- Invalid JSON: WARN `~/.codex/hooks.json is not valid JSON (Codex itself needs it parseable).`
- Same substring wiring check over `hooks.<event>` groups. All present: PASS
  `all kelpi Codex hooks wired in ~/.codex/hooks.json (trust state not verifiable — run /hooks inside codex if they don't fire; inline [hooks] in config.toml not checked)`.
  Missing: WARN
  `Codex hook config drift in ~/.codex/hooks.json (inline [hooks] in config.toml not checked): missing hook(s): <list>`.
- Repair for all WARNs (`packages/cli/src/doctor/hooks.ts:54`):
  `Run `kelpi install-hooks`, then run /hooks inside codex once to trust the kelpi hooks.`

Documented limitations: inline `[hooks]` tables in codex's `config.toml` are not parsed
(can false-warn), and hook trust is not inspectable (a wired-but-untrusted hook passes the
check but never fires), hence the `/hooks` step in every repair.

### 16.8 Check: `routing` (runs fourth, between `ping` and `process`)

Where agent events actually go, decided from the fields `ping` stashed
(`packages/cli/src/doctor/checks.ts:157`). It exists because a CLI dialing the default socket
on a machine that also runs the legacy Nex app reaches that app, and every pane event
silently vanishes there.

- Ping produced no pid (it failed): SKIP `no daemon answered ping`.
- The ping reply carried no `protocol` field: WARN
  `the answering daemon is the Swift Nex app (no `protocol` field in its ping reply), not this CLI's own daemon.`,
  repair `Inside Kelpi panes, commands route automatically (the pane env carries KELPI_SOCKET). In plain terminals, unset KELPI_SOCKET to use /tmp/kelpi.sock, or point it at the Kelpi daemon's tcp: endpoint.`
- The reply carried `compat {path, error}` (the daemon answered, but its CLI-compat socket is
  owned by another app): WARN
  `this daemon's CLI-compat socket <path> is degraded: <error>. Plain-terminal `kelpi` commands on the default socket reach a DIFFERENT app; panes are unaffected[ (their injected KELPI_SOCKET is <pane_route>)].`,
  repair `Quit the other Kelpi app to let this daemon reclaim the compat socket (it retries on "Restart Socket Server"), or set KELPI_SOCKET explicitly in plain terminals.`
- Otherwise PASS `compat socket serving; panes carry KELPI_SOCKET=<pane_route>`, or
  `compat socket serving; no pane route reported (older daemon)` when the reply had no
  `pane_route`.

Both WARNs are advisory and never change the exit code.

---

## 17. `install-hooks.sh`

The installer is the `kelpi install-hooks` subcommand
(`packages/cli/src/commands/install-hooks.ts:70`); no shell script ships. It is what doctor's
hook repairs (16.6, 16.7) name. The heading keeps the historical name.

```
kelpi install-hooks [--claude-dir <dir>] [--codex-dir <dir>] [--command <prefix>]
                    [--link [--install-dir <dir>]] [--skill-source <dir>] [--dry-run] [--json]
```

- `-h`/`--help`: usage to stdout, exit 0. Leftover arguments are rejected
  (`rejectLeftoverArgs`, hint `this command takes options only`, usage printed, exit 1).
- Safe to re-run (idempotent by way of the merge in section 18). Directories: `--claude-dir`
  (default `$HOME/.claude`), `--codex-dir` (default `$HOME/.codex`).

Steps, in order:

1. **`--link` (opt-in)** (`packages/cli/src/install/link.ts:62`): symlink this binary to
   `<install-dir>/kelpi`, where install-dir is `--install-dir`, else `$KELPI_INSTALL_DIR`, else
   `/usr/local/bin`. Runs first because linking may be what puts `kelpi` on `PATH`, and the
   hook command is chosen afterwards. "This binary" is `argv[1]` realpath-resolved
   (`packages/cli/src/install/self.ts:50`); unresolvable =>
   `kelpi install-hooks: cannot resolve this CLI's own path, so there is nothing to link.`, exit 1.
   - Already a symlink to this binary: `unchanged` (`  <link> already points at <target>`).
   - Else `mkdir -p`, then unlink + symlink (not `ln -sf`, which onto an existing directory
     symlink would create the link inside it; never a copy). Never uses sudo: a directory that
     cannot be created or is not writable is a failure rendered as
     `Warning: could not install the CLI symlink — <reason>` plus `Repair: run it yourself:` and
     the `sudo mkdir -p <dir> && sudo ln -sfn <target> <link>` command, to stderr.
   - Success prints `  linked <link> -> <target>` (`would link` under `--dry-run`).
   - Install dir not on `PATH`: a `Warning: <dir> is not on this shell's PATH. ...` to stderr
     (hooks run bare `kelpi`, which fails in shells that cannot find it).
2. **Hook command resolution** (`packages/cli/src/install/self.ts:89`): `--command` wins; else
   the bare `kelpi` when a `kelpi` on `PATH` realpath-resolves to this binary or to a sibling
   launcher named `kelpi` beside it, or when step 1 just linked into a directory on `PATH`;
   else this binary's absolute path, shell-quoted when it needs it (bare `kelpi` when the path
   is unknowable). Hooks run in the agent's non-interactive shell, so a bare `kelpi` is only
   written when `PATH` really resolves it.
3. **Claude Code hooks** into `<claude-dir>/settings.json`
   (`packages/cli/src/install/hooks.ts:100`): the eight `expectedHooks` events, each as one
   matcher-less group with one `{"type":"command","command":"<prefix> event <x>"}` hook
   (matcher-less SessionStart fires for all sources: startup/resume/clear/compact), merged per
   section 18. Absent file => created (directory `mkdir -p`'d); existing file => copied to
   `<file>.kelpi-backup` then rewritten, or reported `already up to date` when the merged
   bytes are identical (no write, no backup); not valid JSON => `failed` with
   `<file> is not valid JSON — refusing to overwrite it. Fix or move the file, then re-run.`,
   nothing written. The `PermissionRequest` hook (#388, section 8.7) comes after the original
   five and also carries `"timeout": 5` (seconds); an install from before it gains it on a
   re-run. The two resume hooks (#483, section 8.8), `PostToolUse` and `PostToolUseFailure`,
   come last and carry `"async": true`: they fire on every tool call, and Claude Code runs an
   async hook in the background without waiting on it (an async hook has no `timeout`).
   `StopFailure` (a turn that ended on an API error, which runs instead of `Stop`) comes after
   them, synchronous, as `kelpi event error`; it needs Claude Code 2.1.78 or later.
   **The `Notification` matcher trade-off.** The group is written matcher-less so every
   notification type reaches the daemon, which reads `notification_type` itself
   (agent-lifecycle.md §5.3): `idle_prompt` no longer doubles up with the `Stop` banner or
   raises an acknowledged pane, so no filter is needed. A user who adds a matcher anyway loses,
   for each type left out: `idle_prompt`, the one reminder for a turn whose `Stop` banner was
   suppressed because they were looking; `permission_prompt` or `elicitation_*`, the prompt's
   banner and the arming of `resume`, so an answered prompt reads "awaiting input" until the
   turn ends. A re-run keeps such a matcher when the group holds only kelpi's hook (section 18);
   when it also holds the user's own hooks, kelpi's moves to a new matcher-less group.
4. **Skill install** (`packages/cli/src/install/skill.ts:81`): `SKILL.md` copied to
   `<claude-dir>/skills/kelpi-agentic/SKILL.md` from `--skill-source` (exclusive when given),
   else `<bundle dir>/skills/kelpi-agentic`, else `<bundle dir>/../resources/skills/kelpi-agentic`
   (bundle dir = the directory of the resolved binary). None found => skipped silently;
   identical contents => `  kelpi-agentic skill already up to date (<path>)`; else
   `  installed the kelpi-agentic skill to <path>`. A copy failure is a warning, never fatal.
5. **Codex hooks** into `<codex-dir>/hooks.json`, only when the directory exists (else
   `Skipping Codex CLI hooks (no <dir> — Codex CLI not detected).`): the five
   `expectedCodexHooks` commands (each carrying `--agent codex`; `PostToolUse` → `resume` with
   `"timeout": 5` and NOT `async`, because Codex 0.142 skips an async hook outright), same
   create/merge/backup/unchanged/refuse rules as step 3. A failure is the warning
   `could not write Codex hooks (<reason>). Skipping Codex hooks — the Claude Code hooks above are unaffected.`;
   success adds the trust note, printed as
   `  Note: Codex requires one-time hook trust — run /hooks inside codex to trust the kelpi hooks (repeat whenever hooks.json changes). Requires Codex CLI >= 0.142.`
   When either file's merge replaced (or, under `--dry-run`, would replace) a legacy
   `nex event <verb>` hook (#360), a second note follows, since Nex records no new session ids
   after that:
   ``  Note: This replaces the Nex app's hooks (`nex event ...`), so Nex records no new agent session ids from here on. If its workspaces are not in Kelpi yet, import them now: `kelpi daemon import` (README, "Importing from the legacy macOS app").``
   That file's `--json` outcome then carries `nex_hooks_replaced` (the count).
6. **Output**: progress lines are data and go to stdout
   (`Configuring Claude Code hooks (command: <prefix>)...`, then per file `  created <path>`,
   `  merged into <path>[ (backup: <b>)]`, `  <path> already up to date`,
   `  skipped <path> (<reason>)` or `  FAILED <path>: <reason>`, with `would be` prefixed under
   `--dry-run`); `Warning:` lines go to stderr. `--dry-run` runs everything, writes nothing and
   ends with `Dry run: nothing was written. Re-run without --dry-run to apply.`. `--json` prints
   one compact sorted object `{ok, dry_run, command, claude, codex, skill, warnings, notes, link?}`
   and nothing else.
7. **Exit code** follows the Claude half: the Claude file could not be written =>
   `Error: <reason>` to stderr, exit 1. Under `--json`, `ok` is false and the exit is 1 when
   either the Claude write or `--link` failed; the human path only warns on a link failure.
   Otherwise `Done. Restart any running agent sessions to pick up the new hooks.` and (not
   under `--dry-run`)
   `Inside Kelpi panes, hook routing is automatic; the default /tmp/kelpi.sock only matters for plain terminals.`,
   exit 0.

---

## 18. `merge_hooks.py`

The hook merge is a pure JSON-in/JSON-out port of `merge_hooks.py`
(`mergeHooks`, `packages/cli/src/install/merge.ts:149`), applied by `kelpi install-hooks` to
both Claude's `settings.json` and Codex's `hooks.json` (they share the same three-level
`hooks` shape, so one merger serves both). Output is `JSON.stringify(settings, null, 2)` plus
a trailing newline, byte-identical to the Python's write (`renderHookFile`, `merge.ts:229`). A
settings file that is not valid JSON is refused before the merge
(`packages/cli/src/install/hooks.ts:107`): nothing is written and the outcome is `failed`
(fatal for Claude, a warning for Codex); no exception propagates. The heading keeps the
historical name.

Merge algorithm (preserves unrelated user hooks):

```
base_command(cmd) = cmd.split(" --")[0].strip()
  # the flag-less prefix is the kelpi-managed identity:
  # "kelpi event stop", "kelpi event stop --agent codex", and
  # "/usr/local/bin/kelpi event stop" all share base "kelpi event stop"
  # (via the substring test below); the entry-file form "/.../dist/kelpi.js event stop"
  # and the pre-rename "/Applications/Nex.app/Contents/Helpers/nex event stop" are
  # caught by the structural pattern instead.

settings.setdefault("hooks", {})
for (event, new_groups) in incoming.hooks:
    existing = settings.hooks.setdefault(event, [])
    for new_group in new_groups:                       # {matcher?, hooks:[...]}
        new_bases = extraBases | { base_command(h.command)
                      for h in new_group.hooks
                      if h.type == "command" and h.command }
                    # extraBases = the canonical bare "kelpi event <verb>" bases of the
                    # incoming set (canonicalBases, spec.ts:117), so an install whose
                    # prefix is an absolute path still sweeps a bare install and vice versa
        patterns  = for each base in new_bases ending in "event <verb>":
                      /(^|[\s\/'"])(?:kelpi|nex)(\.[cm]?js)?['"]?\s+event\s+<verb>$/
                    # a token whose basename is kelpi or nex (optionally .js/.mjs/.cjs,
                    # optionally quoted) followed by "event <verb>" at the END of the base
                    # (kelpiInvocationPattern, merge.ts:77)
        is_kelpi_managed(cmd) = cmd != null and (
              any(base in cmd for base in new_bases)              # SUBSTRING containment
           or any(p.test(base_command(cmd)) for p in patterns))   # structural, in UNION
        # 1. Sweep: remove every kelpi-managed command hook from ALL existing groups
        #    of this event (absolute-path variants, flagged variants, and even
        #    composite user commands embedding a kelpi base, e.g.
        #    "notify.sh && kelpi event stop" — removing those is the deliberate
        #    trade-off; keeping them would double-fire, the worse failure).
        for grp in existing: grp.hooks = [h for h in grp.hooks
                                          if not (h.type == "command"
                                                  and is_kelpi_managed(h.command))]
        # 2. Prune groups left empty by the sweep (this is how stale matcher
        #    groups, e.g. pre-v0.19 SessionStart "startup", get migrated away).
        existing = [g for g in existing if g.hooks]
        # 3. Insert: find an existing group whose matcher == new_group.matcher
        #    (null == null counts); extend its hooks, else append new_group.
        #    EXCEPT (#472, opt-in via keepsUserMatcher): when step 1 took kelpi's hook out
        #    of exactly one group, emptied it, and that group's matcher differs from
        #    new_group's, that group is kept through step 2 and is where the hooks go.
```

The structural pattern exists because this CLI may write an absolute path
(`/.../dist/kelpi.js event stop`), whose base is not a substring of the bare
`kelpi event stop` an older installer wrote, and vice versa; `nex` stays in the alternation
so hooks installed before the rename migrate instead of double-firing. The pattern is used in
union with the Python's substring test, never instead of it, so the sweep is always a superset
of what the shell installer did; with a bare `kelpi` prefix the two sets are identical and the
result is byte-for-byte the Python's. Steps 1-3 (sweep, prune empties, insert by matcher) are
unchanged; a group entry that is not an object is left untouched rather than deleted.

Consequences (pinned by `packages/cli/src/install/merge.test.ts` and
`packages/cli/tests/install-hooks.test.ts`):

- Re-running is idempotent (the sweep removes the previous install before re-adding).
- Upgrading a bare `kelpi event stop` to `kelpi event stop --agent codex` replaces rather than
  duplicates (both share the base).
- An entry-file hook (`/.../dist/kelpi.js event stop`) and a pre-rename `nex event stop` are
  swept by an incoming `kelpi event stop`, and a bare `kelpi event stop` is swept by an incoming
  absolute-path install.
- A stale `SessionStart` group with `"matcher": "startup"` collapses into the incoming
  matcher-less group, fixing issue #181 on re-run.
- A user's own matcher on a group holding only kelpi's hook (a `Notification` group filtered
  to `permission_prompt|elicitation_dialog`, say) survives a re-run, in place (#472). The
  installer passes `keepsUserMatcher` (`packages/cli/src/install/spec.ts:107`), which is true
  for every event but `SessionStart`, so the #181 migration above is unchanged. Without the
  option (as the golden tests call it) the merge drops that group like the Python did.
- Non-kelpi hooks in shared groups survive; groups only die when the sweep empties them.

---

## 19. Consolidated wire-command inventory (client -> server)

Fire-and-forget: `stop`, `start`, `error`, `notification`, `resume`, `session-start`,
`session-end` (the event family; command = event name), `pane-move`, `pane-move-to-workspace`,
`workspace-move`, `workspace-profile`, `group-create`, `group-rename`, `group-delete`,
`group-move`, `layout-cycle`, `layout-select`, `open`, `diff`. (`open` carries `path` and the
optional `pane_id`, `reuse`, `focus` and, from `kelpi md` only, `as: "markdown"`, which keeps a
`.csv`/`.tsv` path from opening as a table, issue #324.)

Request/response: `ping`, `pane-split`, `pane-create`, `pane-close`, `pane-name`,
`pane-resize`, `pane-send`, `pane-send-key`, `pane-move-adjacent`, `pane-list`,
`pane-capture`, `pane-sync`, `pane-sync-exclude`, `workspace-list`, `workspace-create`,
`workspace-delete`, `workspace-nest`, `workspace-label`, `workspace-mute`, `workspace-rename`,
`workspace-icon`, `workspace-color`, `group-list`, `group-set-repo`, `group-reorder`, `group-sort`,
`graft-start`, `graft-stop`, `graft-status`, `running-list`, `running-stop`, and the web family: `web-open`, `web-navigate`, `web-url`, `web-back`,
`web-forward`, `web-reload`, `web-capture`, `web-tabs`, `web-tab-new`, `web-tab-close`,
`web-tab-select`, `web-console` (streaming with `follow:true`), `web-inspect`,
`web-inspect-result`, `web-private`, `web-cookies-list`, `web-cookies-clear`,
`web-cookies-delete`, `web-click`, `web-type`, `web-q-text`, `web-q-attr`, `web-q-count`,
`web-q-exists`, `web-q-dom`, `web-select`, `web-scroll`, `web-hover`, `web-key`, `web-exec`,
`web-wait`, and `permission-request` (the one event verb that waits for a reply, section 8.7).

---

## 20. Compatibility rationale

These record quirks preserved on purpose so the pre-port `kelpi` CLI, hook scripts and saved
state keep working; each explains why the code does something that would otherwise look odd.

1. **The daemon speaks this protocol byte-for-byte.** One JSON object per line in;
   one newline-terminated JSON reply then close (EOF is the CLI's end-of-reply signal;
   a connection held open after a non-streaming reply makes every CLI call hang
   until its 5s timeout and report "no response from Kelpi (upgrade required?)"). The
   `web-console follow:true` stream is the single connection the server holds open.
2. **`{ok:false}` replies are well-formed JSON with an `error` string**, on their own
   line, followed by close. The CLI's exit codes and stderr text depend on this envelope.
3. **Fire-and-forget commands get no reply.** Sending one anyway is harmless (the CLI
   never reads on those paths), but the server never blocks on them; the CLI has already
   closed its end.
4. **Preserve legacy field quirks**: `pane-move-to-workspace` uses `"name"` for the
   destination and the string `"text":"true"` for --create; `workspace-profile` clears by
   omitting `profile`; `workspace-move` expresses top-level by omitting `group`;
   `pane-send` always ships a boolean `bare`; `group-delete` ships a native boolean
   `cascade` and `workspace-delete` a native boolean `force`; the web query verbs are
   `web-q-*` on the wire even though the CLI verbs are `text/attr/count/exists/dom`.
5. **Empty-reply compatibility shims**: `pane send` treats a 0-byte reply as success; the
   other bespoke handlers treat it as "server too old". The daemon always replies, which
   makes these dead paths against it, but the CLI keeps them for mixed-version tolerance
   (`packages/cli/src/reply.ts`, `packages/cli/src/commands/pane.ts:68`).
6. **The Unix socket path `/tmp/kelpi.sock` is hardcoded** in the CLI (only the TCP
   alternative is configurable via `KELPI_SOCKET`, `packages/cli/src/transport.ts:36`). The
   daemon binds exactly there so the CLI finds it from plain terminals; inside panes the
   daemon injects a `KELPI_SOCKET` route instead (16.8). The legacy `/tmp/nex.sock` is the
   old app's and is never dialed.
7. **`ping` is a hard requirement**: reply
   `{"ok":true,"version":...,"build":...,"pid":<daemon pid>,"protocol":<int>,...}` within
   2 seconds. It backs doctor, the routing check and version-drift detection. `version` and
   `build` are the daemon's own identity; the CLI compares its compiled identity to them
   (16.5), with `protocol` compared first so a mismatch about the wire is never reported as
   mere version drift.
8. **Doctor's `process` check is daemon-aware** (16.4): a live pid record in the daemon run
   dir, a `kelpid` / `kelpid.js` process, or a `Kelpi.app/Contents/MacOS/Kelpi` process each
   count, so the check passes against a daemon started by `kelpid start` as well as one
   launched by the app. The app comm match is kept beside the daemon evidence, and `ps` rather
   than `pgrep` is used because pgrep matching is inconsistent across macOS sandbox contexts.
   The legacy Nex app's processes are never counted; the `routing` check (16.8) is what
   reports that app answering on the default socket.
9. **Version identity is compiled in** (`packages/cli/src/version.ts`), not resolved from an
   app bundle: `CLI_VERSION` / `CLI_BUILD`, overridable at runtime by `KELPI_CLI_VERSION` /
   `KELPI_CLI_BUILD` so a packaging step can stamp identity without a rebuild. `"dev"` stays
   the unknown build fallback and `kelpi --version` keeps printing `kelpi <version>`.
10. **stdout/stderr discipline matters** (`packages/cli/src/io.ts`): acks and data to stdout;
    usage errors, warnings,
    `Repair:` lines, `(next_since=...)`, `(dropped ...)`, and the follow banner to stderr.
    Scripts pipe stdout (e.g. `pane capture`, `web capture --mode screenshot | base64 -D`),
    so nothing advisory may leak into stdout. `pane capture` writes raw bytes with no
    added trailing newline. `exit(n)` is a throw unwound to `main`, never `process.exit`, so
    a piped stdout is flushed before the process ends.
11. **Parsing quirks kept faithfully** (`packages/cli/src/args.ts`): flags anywhere in argv;
    values consumed even when dash-prefixed; flag-at-end leaves the flag token to be
    rejected as unknown; `--` tail only on `web click|type|select`, `group
    create|rename|delete`, the `tab` verbs and `pane move-to-tab` (and `-h`/`--help` after a
    `--` is a value, not a help request); `pane send` joins all
    leftovers with single spaces (no quoting round-trip: consecutive spaces in the
    original text are collapsed by the shell anyway, but a quoted argument containing
    literal `--json` will be eaten as a flag); labels cannot start with `-`.
12. **The routing tables (13.1) and the two routing functions (13.2, 13.3) are
    user-visible contracts** exercised by muscle memory (`kelpi open google.com`,
    `kelpi web open foo.html`, `./app` to force a path). They live in
    `packages/cli/src/routing.ts` and are covered by table-driven tests
    (`packages/cli/src/routing.test.ts`):
    scheme detection (letter-led colon, non-digit next), `host:port`, IPv4, localhost,
    known-TLD gating, existing-file-with-extension rule, directory/extensionless
    exclusion, tilde expansion.
13. **`background_tasks` is an observed, undocumented Claude Code field.** Keep the
    terminal-status-exclusion counting (8.5) exactly: counting only `"running"` would
    silently re-introduce the flip-to-waiting bug on a Claude Code release that renames
    active states.
14. **The `event` path must never fail or spam**: exit 0 on every transport problem,
    suppress warnings by default (`KELPI_VERBOSE_HOOKS` opt-in), silent exit 0 without
    `KELPI_PANE_ID`. Hooks run on every agent turn on machines where Kelpi may not be running.
15. **`workspace delete --prune-worktree` and `workspace create --worktree` both run git on
    the daemon's host.** Creation is `workspace-create` with `worktree` fields (120s client
    timeout); the prune is `workspace-delete` with `prune_worktrees` (300s), planned from
    the workspace's repo associations (graft-git.md §8.7). The CLI flags and the per-id
    `worktree_pruned` / `worktree_error` fields are unchanged; a CLI talking to a daemon that
    predates `prune_worktrees` still falls back to pruning the reply's `path` locally
    (`pruneWorktree`, §10.4.1).
16. **doctor's hooks checks are CLI-local filesystem reads** (`~/.claude`, `~/.codex`);
    they inspect the machine where the CLI (and thus the agent CLIs) run, which stays
    correct with a remote daemon. They stay CLI-local.
17. **Table renderers** (pane list, workspace list, group list, ps, web tabs, cookies;
    `packages/cli/src/table.ts`) are
    parsed by humans and occasionally by scripts with `--no-header`; they keep column order,
    the `…` short-uuid form, `-` placeholders, the `●` active marker, and full pane UUIDs
    in `pane list` (issue #240).
18. **Timeout envelope**: default 5s (`KELPI_REPLY_TIMEOUT` override), 2s ping, 120s
    worktree create, at least 120s for graft start/stop, at least 15s for `ps`, `wait`/`exec` padded by +5s over
    their logical timeouts, and 35s for one-shot plugin/document requests. `plugin dev`
    installations disable the CLI read timeout so their temporary source remains available
    until the daemon replies. A daemon reply path that can exceed these must be extended in
    both places.
19. **`--json` output shapes differ by family** and scripts depend on them: pane mutation
    verbs and sync strip the `ok` key (compact, sorted); `workspace create`/`label`,
    `group reorder`/`sort` include `ok` (compact, sorted); list verbs unwrap the array;
    `workspace delete` emits a bespoke per-id array; web verbs pretty-print the full
    envelope including `ok` (multi-line). They are not normalized (`packages/cli/src/json.ts`).
20. **Concurrent pipe draining** for subprocesses (doctor's `ps`, prune's git) avoids a
    real deadlock at >16KB of child output; `packages/cli/src/proc.ts` uses
    `child_process.execFile`, which drains stdout and stderr concurrently, and any
    replacement must do the same.

---

## Running services (`kelpi ps`)

```
kelpi ps [--workspace <name-or-id> | --current] [--all] [--json] [--no-header]
```

Source: `packages/cli/src/commands/ps.ts`, with the table in `printServicesTable`
(`packages/cli/src/table.ts`). Lists the dev servers, listening processes and Docker containers
running on the daemon's machine, each under the workspace whose pane started it
(docs/running-services.md). A process stack (pnpm, turbo and the servers under it) is one row,
and so is a compose project. It is a read: nothing changes, and the daemon scans when asked.

- `-h` / `--help` anywhere: usage to stdout, exit 0, nothing sent.
- Leftovers are rejected (§7.5) under the label `kelpi ps`, followed by the usage on stderr:
  `kelpi ps: unknown option <x>` for a dash-prefixed token, else `kelpi ps: unexpected argument
  '<x>'`; exit 1. A trailing `--workspace` with no value is left in args and rejected as an
  unknown option.
- `--workspace` and `--current` together: `kelpi ps: --workspace and --current are mutually
  exclusive`, exit 1, nothing sent.
- `--current` needs `KELPI_PANE_ID`. Outside a pane it exits 0 without asking the daemon,
  printing `[]` with `--json` (so a script's JSON parse still succeeds) and nothing otherwise.
  In a pane the payload gains `"pane_id"` and `"scope":"current"`.
- `--all` adds `"all":true`.
- Payload: `{"command":"running-list", workspace?, pane_id?, scope?, all?}`, each key only when
  its flag was given, so a bare `kelpi ps` sends `{"command":"running-list"}`.
- Request/response, with a read timeout of at least 15 seconds (§5.3).

What is listed (server contract, wire-protocol.md §6.11):

- By default, every workspace's services, plus services in a worktree or repo folder that no
  workspace owns, or in a folder that is gone (category `unattached`: a deleted worktree's
  stack, say).
- `--all` also lists services started outside Kelpi (`outside`) and agents' own local ports
  (`agent`).
- `--workspace` or `--current` lists every service of that one workspace, its agents' own ports
  included, with or without `--all`.

Output:

- Warnings first: each string in the reply's `warnings` (a probe that could not run, such as
  `lsof` missing or Docker timing out) goes to stderr as `kelpi ps: warning: <text>`. Warnings
  never change the exit code, and the rest of the list is still printed, so `--json` on stdout
  stays one parseable array.
- `--json`: the `services` array **unwrapped**, compact, sorted keys, exit 0. Each entry carries
  every key of `RunningServiceEntry` (wire-protocol.md §6.11), so scripts may rely on all of
  them.
- Table (`--no-header` omits the header row), columns `WORKSPACE  SERVICE  PORTS  UP  MEM  CPU
  STARTED BY  NOTE`:
  - WORKSPACE: `workspace_name`; else `(no workspace)` for an `unattached` service, `(outside
    Kelpi)` for an `outside` one, `-` otherwise. Clipped to 24 characters, the last one `…`.
  - SERVICE: `name`, clipped to 32 characters the same way.
  - PORTS: the first four ports, space-separated, then `+N` for the rest; `-` with none.
  - UP: the time from `started_at` to the reply's `scanned_at` (the daemon's clock, which can
    differ from this machine's over the TCP route) in its largest whole unit (`40s`, `12m`,
    `5h`, `11d`); `-` when unknown.
  - MEM: `rss_bytes`, the resident memory of the whole process stack, as `1.4G` (one decimal
    from 1024 MiB up) or `212M` (whole MiB, at least `1M`); for a container or compose project,
    Docker's figure once a Kelpi window has had the daemon ask for it, else `-`.
  - CPU: `cpu_percent`, percent of one core over the last scan interval, as `12%` (`0.3%` under
    one); `-` when the daemon has no baseline (its first scan, or none in the last 2 minutes).
  - STARTED BY: `agent` for an agent's own port; else the `agent` that started it (`claude`,
    `codex`); else `pane (foreground)` or `pane` for a pane's shell (foreground: Ctrl-C in that
    pane stops it); `compose` for a compose project; `-` otherwise.
  - NOTE, joined with `; `: `in <directory>` for a service with no workspace, plus ` (deleted)`
    when that folder is gone; `runs in <directory>` when the folder is not its workspace's own
    (`directory_workspace_id` differs from `workspace_id`); `reachable on network` when any
    port is exposed. A leading `$HOME` in a directory prints as `~`.
  - Column widths: max of header (when shown) and data lengths; two-space gutter. NOTE is last,
    unpadded, and never sets a width; a row with no note ends at STARTED BY, unpadded, so no
    line ends in whitespace.

Exit codes: 0 on success, an empty list and warnings included, and for `--current` outside a
pane (`[]` with `--json`, nothing otherwise). 1 for a usage error, a transport failure, or `ok:false` from the daemon, printed
as `kelpi ps: <error>` (§6.2): `workspace not found: <x>`, `workspace name is ambiguous: <x>
(use the id)`, `no workspace contains the requesting pane`, `running-list failed: <message>`.
Against a daemon that predates the verb: `kelpi ps: no response from Kelpi (upgrade
required?)`, exit 1 (§6.1).

```
$ kelpi ps --all
WORKSPACE        SERVICE                PORTS                   UP   MEM   CPU   STARTED BY         NOTE
checkout         pnpm run dev:prebuilt  3200 3201 3202 3204 +1  11d  1.4G  23%   claude             runs in ~/kelpi/worktrees/shop/feature-flags; reachable on network
notes            pnpm start             4400                    2h   212M  0.3%  pane (foreground)
(no workspace)   shop-400               54721                   9d   -     -     compose            in ~/kelpi/worktrees/shop/old-branch/packages (deleted)
(outside Kelpi)  ollama serve           -                       -    -     -     -                  in /
```

```bash
kelpi ps --workspace feat-x                 # one workspace's services
kelpi ps --current --json                   # the calling pane's workspace, for a script or agent
kelpi ps --current --json | jq -r '.[] | "\(.name)\t\([.ports[].port | tostring] | join(" "))"'
```

### Stopping a service (`kelpi kill`)

```
kelpi kill <:port | id> [<id> ...] [--member <pid-or-container>] [--force] [--yes] [--no-wait] [--json]
```

Sends `running-stop` (wire-protocol.md §6.11.1; docs/running-services.md §6) and prints one line
per service (`packages/cli/src/commands/kill.ts`).

- **Target:** `:3000` or `3000` is a port (1 to 65535): `{"command":"running-stop","port":3000}`.
  Anything else is a service id from `kelpi ps --json`, and several ids may be given:
  `{"ids":[…]}`. A port names the WHOLE service that listens on it (every server of a turbo
  stack, every container of a compose project); the output names its ports. Two ports, or a port
  with ids, is refused before anything is sent: `kelpi kill: give one port, or one or more service
  ids`. No target: `kelpi kill: name a port (:3000) or a service id from \`kelpi ps --json\``.
  Any other dash-prefixed token: `kelpi kill: unknown option <x>`, the usage, exit 1.
- **`--member <pid-or-container>`** (one service only): that process and what runs under it, or
  that container. `--force` → `"force":true`, `--yes` → `"confirmed":true` (needed to stop a
  service started outside Kelpi; an agent asks its user first), `--no-wait` → `"wait_ms":0`.
- **Reply timeout:** 60 s, past the default: the daemon scans, waits up to 5 s for the exits, and
  a Docker stop answers only once the container has stopped.
- **Output**, one line per service:
  - `Stopped apps/web (5 processes; ports 3000 3001).` (`Killed …` with `--force`);
  - `Stopped web with Ctrl-C in its pane; port 5173.` for a pane's foreground job;
  - `Stopped shop-400 (3 containers; port 54721).`;
  - `apps/web: 1 of 5 processes still running after the wait. \`kelpi kill --force <id>\` ends them.`
    (exit 1). The daemon remembers the stop, so `--force` works even after the stack's first
    process has exited and its id no longer appears in `kelpi ps`;
  - with `--no-wait`: `Sent SIGTERM to apps/web (5 processes; …).`;
  - `Left alone: <pids> (not yours to stop).` and `Its port is in use again by <name>: a supervisor
    restarted it.` are appended when they apply.
- **Refused services** go to stderr as `kelpi kill: <error>.` and make the exit 1: not running,
  an agent's own port, Kelpi itself, another user's process. Started outside Kelpi without
  `--yes`: `kelpi kill: <name> was started outside Kelpi (<command>); ask the user before stopping
  it. Once the user agrees, run it again with --yes.`. A refused request (`AMBIGUOUS_PORT`,
  `PORT_NOT_FOUND`, `SCAN_INCOMPLETE`) is `kelpi kill: <error>`, exit 1.
- `--json` prints the results array (`RunningStopResult`) on stdout.

```bash
kelpi kill :3000                            # the dev server on port 3000, the whole stack
kelpi kill process:51513:1794726000 --force # what is left of it, after "still running"
kelpi kill compose:shop-400 --no-wait       # a leftover compose project
```

`kelpi workspace delete --stop-services` also stops the workspace's services (nested ones too with
`--cascade`): `"stop_services":true`, a 30 s reply timeout for the scan before the delete, and
`  stopping N services` under the `deleted workspace` line (`stopping_services` in `--json`).
Against a daemon that predates it, a warning says nothing was stopped.

## Daemon commands (#311)

`kelpi daemon status|start|restart|stop|restart-old-terminals|import` runs the `kelpid` bundled with
this CLI, with the same arguments, environment and terminal, and exits with its code
(`packages/cli/src/commands/daemon.ts`).
The packaged app installs `kelpi` but not `kelpid`, so before this the only way to reach the
daemon's own verbs from a terminal was `…/Resources/node …/Resources/daemon/kelpid.js <verb>`.

- **Which `kelpid`:** `KELPID_ENTRY` when set, else `../daemon/kelpid.js` beside the bundle (the
  packaged `Resources/cli/kelpi.js`), else `../../daemon/dist/kelpid.js` (a source checkout). It
  runs under the Node running the CLI. With none of them present it exits 1 and says where it
  looked: a CLI on another machine (`KELPI_SOCKET=tcp:…`) has no daemon process to signal.
- **Which daemon:** `kelpid`'s own rule, the run dir from `KELPID_RUN_DIR` or the platform
  default. A dev-instance pane carries its instance's `KELPID_RUN_DIR`, so it targets that instance.
- **The packaged app's environment (#360):** when this CLI is the one inside an app bundle
  (`<App>/Contents/Resources/cli/kelpi.js`, judged from its real path) and the `kelpid` it runs is
  that bundle's own (`Resources/daemon/kelpid.js`, so not a `KELPID_ENTRY` elsewhere), it adds what
  the app gives a daemon it starts (`daemonSpawnEnv` in `packages/shell/src/daemon.ts`), each only
  when unset: `KELPID_CLIENT_DIR` (`Resources/client`, if it has an `index.html`),
  `KELPID_HELPERS_DIR` (`Resources/cli`, if the `kelpi` launcher is there) and `KELPID_VERSION`
  (the bundle's `CFBundleShortVersionString`, else `KELPI_CLI_VERSION`, which the launcher exports). A daemon started
  from a terminal then serves the web client, puts `kelpi` on its panes' PATH, and reports the
  app's version, so the next app launch adopts it instead of replacing it as an old daemon.
- **`import`** (#360) runs `kelpid import`, the one-time move from the legacy Nex app (README,
  "Importing from the legacy macOS app"). First it lists processes (`ps -axo pid=,comm=`) and
  warns on stderr when one ends in `.app/Contents/MacOS/Nex`: `Warning: Nex is running (pid
  <pid>). Quit it before starting Kelpi, or each agent session both apps resume runs twice.` The
  import still runs.
- **`restart`** hands running terminals to the next daemon (`docs/terminal-host.md` §10).
- **`stop`** ends every terminal and agent. At a terminal (stdin and stdout both TTYs) it says
  what will end, points at `restart`, and asks `Stop anyway? [y/N]`, with No as the default:

  ```
  This stops kelpid (pid 61173) and ends 42 terminals (3 agent sessions: 1 running, 2 waiting), including the terminal you are typing in.
  To restart it and keep them, run `kelpi daemon restart` (or `kelpid restart`) instead.
  Stop anyway? [y/N]
  ```

  `--force` or `--yes` skips the question. A script (no TTY) is not asked: it gets the same text
  as a `Warning:` on stderr and the stop goes ahead. A daemon with no live terminals stops without
  either. The counts come from `ping`'s `terminals` block; a daemon too old to send one is asked
  about as if it had terminals.
- Before signalling, `stop` and `restart` append who asked to `<run dir>/lifecycle.log` (#314):
  `<time> stop of pid <daemon> requested by pid <pid> (ppid <ppid> <parent>, tty <tty>, pane <id>): kelpid stop [confirmed]`.

## Plugin commands

Source: [plugin.ts](../packages/cli/src/commands/plugin.ts),
[plugin-scaffold.ts](../packages/cli/src/commands/plugin-scaffold.ts), and
[plugin-dev.ts](../packages/cli/src/commands/plugin-dev.ts).
`kelpi plugin` defaults to `list`. `kelpi plugin --help` (also `help` or `-h`) prints the
complete plugin usage to stdout and exits 0. Use this dedicated help for authoring and
revision verbs.

```text
kelpi plugin init <directory> --id <namespaced-id> [--name <title>] [--template pane|sidebar|document|browser]
kelpi plugin validate <directory|file.kelpi-plugin> [--json]
kelpi plugin pack <directory> --out <file.kelpi-plugin> [--json]
kelpi plugin dev <directory> --trust
kelpi plugin list [--json]
kelpi plugin contributions [--json]
kelpi plugin install <directory|file.kelpi-plugin> --trust
kelpi plugin history <plugin-id> [--json]
kelpi plugin rollback <plugin-id> [--revision <sha256>]
kelpi plugin enable|disable|reload|remove|logs <plugin-id>
kelpi plugin open <plugin-id> <view-id> [--workspace <id>] [--pane <id>] [--state <json>] [--focus]
kelpi plugin run <command-id> [--args <json>] [--workspace <id>] [--pane <id>]
kelpi plugin settings <plugin-id> [--key <key> --value <json>]
kelpi plugin services [--json]
kelpi plugin service-call <service-id> <method> [--version <n>] [--provider <id>] [--args <json>]
kelpi plugin service-select <service-id> <provider-id|default> [--version <n>]
kelpi plugin watch
```

Results are JSON by default; `--json` does not select a different renderer. One-shot daemon
replies print their `result` field as JSON with two-space indentation, omitting the outer
`ok` envelope. Ordinary one-shot requests use a 35-second read timeout. Argument, package,
transport and daemon errors exit 1. Extra positional arguments are rejected.

`open` adds the view in the **background** (issue #298): it splits beside the calling pane
(`paneID`, which defaults to `KELPI_PANE_ID` unless `--pane` names another), defaults to that
pane's workspace when `--workspace` is absent, and neither focuses nor reveals it. `--focus`
puts `"focus":true` in the JSON input, and the view takes the focus and is revealed, as before.

### Offline authoring

`init`, `validate` and `pack` operate on the CLI machine without contacting a daemon or
executing plugin code. `init` requires `--id`, defaults the display name to that ID and the
template to `pane`, and refuses an existing destination directory. It returns
`{path, pluginID, viewID}`. Templates and their placements are described in
[plugin development](plugin-development.md#create-and-edit-a-project).

`validate` reports format, ID/name/version, API version, dependencies, content revision,
file count, total bytes and per-file sizes/digests, plus the `kelpi` verbs the plugin
declares under `cli` (`name`, `command`, `summary`; see [plugin CLI verbs](#plugin-cli-verbs)). `pack` requires a source directory and
an unused output path in an existing directory outside that source. Its report adds the
artifact path, archive size and artifact SHA-256. Packing does not install or publish it.
The [package contract](plugins.md#package-format) defines portable path and size limits.

### Daemon operations and version selection

Daemon requests use the `plugin` wire command with `action` and a JSON object encoded in
`text`. Plugin fields use names such as `pluginID`, `viewID`, `workspaceID` and `paneID`.
`install` resolves its source path on the CLI machine and sends that path; the source must
also exist at that path on the daemon machine. It does not upload local files.

Installation requires `--trust`. Paired devices can use installed views and commands, but
install/dev-install, enable/disable/reload/remove, history/rollback and service-provider
selection require the daemon owner. `reload` restarts installed bytes; reinstall or `dev`
copies edits. Reinstalling a healthy, enabled, unchanged revision is a no-op.

`history` reports the selected and retained revisions, original installation times and
compatibility problems. `rollback` selects the most recently selected other revision unless
`--revision` supplies its full 64-character lowercase SHA-256 identity. It can select a
newer retained build as well. The daemon rechecks package bytes, dependencies and saved state
before switching. See [updates and recovery](plugins.md#updates-and-recovery).

`open` creates a view declaring the `pane` placement; its optional state must be a JSON
object. Native document/terminal/browser replacements attach to existing native panes.
`run` invokes a declared command with JSON object arguments. `settings` reads defaults plus
stored overrides; writing requires both `--key` and a JSON `--value`. Service calls default
to version 1 and require a positive integer version; `service-select ... default` clears
the saved provider choice. The [plugin reference](plugins.md) covers API behavior and scope.

### Plugin CLI verbs

Source: [plugin-cli.ts](../packages/cli/src/commands/plugin-cli.ts). A plugin's
`contributes.cli` entry adds a top-level verb that runs one of its commands
([CLI verbs](plugins.md#cli-verbs) covers the manifest, collisions and the command's side):

```text
kelpi <verb> [--json] [argv...]
```

[`examples/plugins/cli-lab`](../examples/plugins/cli-lab) is a runnable example: it adds
`kelpi hello`, which prints hello and the words you pass.
[`examples/plugins/run-suggested`](../examples/plugins/run-suggested) adds
`kelpi run-suggested [--target <pane>] [--print | --yes]`, which prints or runs the command
Claude last suggested in a pane (exit 1 when there is none, 2 on a usage error).

- **Dispatch.** Built-in subcommands are matched first, without contacting the daemon. Any
  other word that passes the verb name rule is sent as one `plugin` request with action `cli` and text
  `{verb, argv, cwd, isTTY, json, paneID?}`: `cwd` is the CLI's working directory, `isTTY`
  whether its stdout is a terminal, and `paneID` the non-empty `KELPI_PANE_ID`. The daemon
  derives the workspace from the pane. The read timeout is 35 seconds, as for `plugin run`.
  The word must pass the manifest's name rule first (`isCliVerbName` in `@kelpi/protocol`: one
  lowercase word of at most 32 characters). When the working directory has been removed, `cwd`
  is a non-empty `PWD`, else the home directory. The daemon gives the plugin command 30 seconds,
  activation included, so a longer verb fails with
  `kelpi <verb>: plugin invocation timed out: command:<id>`, exit 1, before the CLI's own
  35 second read timeout.
- **argv.** Every word after the verb, in order. Every `--json` before a `--` is the CLI's: it
  is removed and sets `json`. The `--` and every word after it reach the plugin unchanged, so
  `kelpi hello -- --json` passes `["--", "--json"]`. `kelpi <verb> --help` is ordinary argv for
  the plugin to answer; the CLI prints no help of its own.
- **Output.** The result is `{text?, json?, exitCode?, stderr?}`. A non-empty `stderr` goes to
  stderr first. Without `--json`, a non-empty `text` goes to stdout with a trailing newline
  added if missing; a result with no `text` prints nothing. With `--json`, stdout gets
  `JSON.stringify(json, null, 2)`, or `{"text": ...}` when the result has no `json`. A result
  over 256 KiB of JSON fails that call alone (`plugin result exceeds the 256 KiB limit`, exit 1).
- **Exit code.** `exitCode` when it is an integer from 0 to 255; 0 when absent; 1 for any
  other value.
- **Unknown.** When no installed plugin declares the verb, the daemon answers
  `unknown kelpi verb: <verb>` and the CLI prints `Unknown command: <verb>` and the usage block
  to stderr, exit 1, exactly as before plugin verbs. A word starting with `-` gets the same
  output without a request. A daemon from before plugin verbs counts as declaring none; the
  CLI adds a line suggesting `kelpi daemon restart`. Any other word that fails the name rule
  (the pattern `[a-z][a-z0-9-]*`, at most 32 characters: so an empty word, uppercase, a space,
  an underscore, a dot or a leading digit all fail) also gets the
  `Unknown command` output without a request. The daemon's reply must be exactly
  `unknown kelpi verb: <verb>`: a plugin's own error that merely starts with
  `unknown kelpi verb` is printed as an error, as below.
- **Errors.** Any other `ok:false` prints `kelpi <verb>: <error>` to stderr and exits 1, for
  example `kelpi hello: plugin acme.hello is disabled`. An empty or malformed reply is the
  usual `no response from Kelpi` or `invalid JSON response`, attributed to `kelpi <verb>`.
- **No reply.** Three cases, told apart by the transport's failure (§5.4):
  - connected, then the socket failed before any byte came back (`emptyReply`): the verb may
    already have run, so the CLI prints `kelpi <verb>: no response from Kelpi`, exit 1;
  - `KELPI_REQUIRE_SOCKET` is set and `KELPI_SOCKET` names no tcp route
    (`requiredSocketUnmet`): the same `Error:`/`Repair:` route diagnostic a built-in prints
    (§5.5), exit 1;
  - no connection at all: the "No daemon" output below.
- **No daemon.** When no daemon can be reached, the word cannot be resolved: the CLI prints
  `Unknown command: <verb>`, then one line saying plugin verbs need a running Kelpi daemon,
  then the usage block, exit 1. Inside a pane the request first waits out the pane-route retry
  (`KELPI_ROUTE_RETRY_MS`), like any built-in command, so a verb run while the daemon restarts
  reaches the new one.
- **Help.** `kelpi --help` prints the usage block, then asks the daemon for `cli-list` and
  appends a block, on stderr like the rest:

  ```text
  Plugin commands:
    # CLI Lab
    kelpi hello  Print hello and the words you pass
  ```

  Verbs are grouped under their plugin's name, sorted, with summaries aligned and
  `(disabled)` after a verb whose plugin is disabled (running it fails as above). There is no
  block when no plugin declares a verb, when no daemon answers, on any error, or when the
  answer takes longer than 2 seconds. That bound is wall clock over the whole lookup, connect
  included, so a peer that stalls or trickles bytes cannot hold help open. This request skips the pane-route retry (unless
  `KELPI_ROUTE_RETRY_MS` is set explicitly), so help answers at once inside a pane with no
  daemon. The exit code stays 0. A bare `kelpi` with no arguments
  prints only the usage block.

There is no standard input and no interactive prompt: a verb that needs a confirmation takes a
flag such as `--yes`.

### Watching and live development

`watch` streams the daemon's initial `{ok, epoch, sequence, state}` envelope and subsequent
`{ok, event}` lines unchanged. Ctrl-C exits 130; a transport failure exits 1. Closing the
connection releases the subscription.

`dev` requires a directory and explicit `--trust`. Run it on the daemon machine: its
temporary snapshots are passed by filesystem path. It checks the daemon's `plugin-dev`
capability, pins its stable identity, and sends that identity with every `dev-install`.
The daemon verifies it before queueing the serialized installation. The initial identity
request uses 35 seconds; each install disables the CLI read deadline to keep its snapshot
available while the daemon finishes.

The watcher polls bounded package reads at a one-second interval. A valid first read at
startup installs immediately; later changes must match on consecutive reads. Installs run one at
a time against captured bytes. The first valid manifest pins the plugin ID. Invalid edits
and failed updates leave the previous working revision available and watching continues;
an unchanged failed revision is not repeatedly retried. Change bytes or restart dev to retry.

Dev output consists of JSON-line events: `watching` includes `path`; `applying` and `applied`
include `pluginID` and `revision`; `invalid` includes `error`; `failed` includes the identity
and error; `stopped` includes the signal. Ctrl-C/SIGTERM stops new polls, waits for an
in-flight install, removes temporary snapshots and leaves the selected revision installed.
The exit codes are 130 and 143 respectively.

Use the [private-instance workflow](plugin-development.md#start-a-private-instance) to test
without replacing installed Kelpi. The [roadmap](plugin-roadmap.md) tracks overall progress,
and the [validation guide](plugin-validation.md) lists feature-specific acceptance checks.
Native document commands are documented in the [document guide](plugin-documents.md#cli),
including the csv table actions (`csv-state`, `rows`, `csv-edit`, `sort`, `find`,
`header-row`; [csv-pane.md](csv-pane.md) §7.3). They all travel as the `plugin` command's
`document` action. The `document` plugin template's view declares `document.markdown`,
`document.scratchpad`, `document.diff` and `document.csv`, and shows a csv table's first rows.
